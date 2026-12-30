import http from 'node:http';
import https from 'node:https';

export interface ResilientSuiGrpcFetchOptions {
  /** Idle socket timeout per unary RPC attempt in ms (default 12_000). */
  unaryIdleTimeoutMs?: number;
  /** Hard end-to-end deadline per unary RPC attempt in ms (default 20_000). */
  unaryTotalTimeoutMs?: number;
  /** Max concurrent keep-alive sockets per client pool (default 32). */
  maxSockets?: number;
}

function normalizeHeaders(raw?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  if (raw instanceof Headers) {
    raw.forEach((v, k) => {
      out[k] = v;
    });
  } else if (Array.isArray(raw)) {
    for (const [k, v] of raw) {
      out[k] = v;
    }
  } else {
    for (const [k, v] of Object.entries(raw)) {
      if (v !== undefined) out[k] = String(v);
    }
  }
  return out;
}

async function normalizeBody(body?: BodyInit | null): Promise<Buffer | null> {
  if (body === undefined || body === null) return null;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) {
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  }
  if (typeof (body as Blob).arrayBuffer === 'function') {
    const ab = await (body as Blob).arrayBuffer();
    return Buffer.from(ab);
  }
  return Buffer.from(String(body), 'utf8');
}

/**
 * Self-healing HTTP/1.1 keep-alive `fetch` implementation for `@mysten/sui`'s `SuiGrpcClient`.
 *
 * Why this exists:
 * Node's global `fetch` (`undici`) multiplexes all `SuiGrpcClient` unary RPCs AND `VaultWorker`
 * long-lived `SubscriptionService` streams over a shared HTTP/2 connection with no per-RPC timeout.
 * On Wi-Fi / mobile hotspot NAT drops (half-open TCP sockets with non-zero `Send-Q`), that single
 * shared connection stalls for 5-15 minutes, freezing every login (`GET /api/user-account`) and
 * directory lookup (`GET /api/platform-users`).
 *
 * This transport:
 * 1. Isolates streaming `SubscriptionService` calls onto dedicated unpooled TCP sockets with TCP keep-alive.
 * 2. Enforces strict idle & total timeouts on every unary RPC so no HTTP request can hang indefinitely.
 * 3. Destroys & recreates the unary keep-alive `https.Agent` pool immediately on any socket timeout or
 *    transport error, and transparently retries read-only unary RPCs once on a fresh TCP connection.
 */
export function createResilientSuiGrpcFetch(
  options: ResilientSuiGrpcFetchOptions = {}
): typeof fetch {
  const unaryIdleTimeoutMs = Math.max(2_000, options.unaryIdleTimeoutMs ?? 12_000);
  const unaryTotalTimeoutMs = Math.max(unaryIdleTimeoutMs, options.unaryTotalTimeoutMs ?? 20_000);
  const maxSockets = Math.max(4, options.maxSockets ?? 32);

  const makeHttpsAgent = () =>
    new https.Agent({
      keepAlive: true,
      keepAliveMsecs: 10_000,
      maxSockets,
      timeout: unaryIdleTimeoutMs,
    });
  const makeHttpAgent = () =>
    new http.Agent({
      keepAlive: true,
      keepAliveMsecs: 10_000,
      maxSockets,
      timeout: unaryIdleTimeoutMs,
    });

  let httpsAgent = makeHttpsAgent();
  let httpAgent = makeHttpAgent();
  let lastPoolResetAt = 0;

  const resetPools = () => {
    const now = Date.now();
    // Avoid stampeding pool recreation if 10 parallel RPCs time out at the exact same millisecond
    if (now - lastPoolResetAt < 1_000) return;
    lastPoolResetAt = now;
    const oldHttps = httpsAgent;
    const oldHttp = httpAgent;
    httpsAgent = makeHttpsAgent();
    httpAgent = makeHttpAgent();
    try {
      oldHttps.destroy();
    } catch {
      // ignore
    }
    try {
      oldHttp.destroy();
    } catch {
      // ignore
    }
  };

  const executeOnce = (
    url: URL,
    method: string,
    headers: Record<string, string>,
    bodyBuf: Buffer | null,
    callerSignal: AbortSignal | null | undefined,
    isStream: boolean
  ): Promise<Response> =>
    new Promise((resolve, reject) => {
      if (callerSignal?.aborted) {
        reject(callerSignal.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        return;
      }

      const isHttps = url.protocol === 'https:';
      const mod = isHttps ? https : http;
      const requestHeaders: Record<string, string> = { ...headers };
      if (bodyBuf !== null && !Object.keys(requestHeaders).some((k) => k.toLowerCase() === 'content-length')) {
        requestHeaders['content-length'] = String(bodyBuf.byteLength);
      }

      let settled = false;
      let totalTimer: ReturnType<typeof setTimeout> | null = null;
      const clearTimers = () => {
        if (totalTimer) {
          clearTimeout(totalTimer);
          totalTimer = null;
        }
      };

      const failOnce = (err: unknown) => {
        clearTimers();
        if (settled) return;
        settled = true;
        reject(err);
      };

      const req = mod.request(
        url,
        {
          method,
          headers: requestHeaders,
          // Isolate streaming subscriptions on dedicated sockets so they never share or wedge the unary pool
          agent: isStream ? false : isHttps ? httpsAgent : httpAgent,
        },
        (res) => {
          if (settled) {
            res.destroy();
            return;
          }
          const respHeaders = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (Array.isArray(v)) {
              for (const item of v) respHeaders.append(k, item);
            } else if (v !== undefined) {
              respHeaders.set(k, v);
            }
          }

          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              res.on('data', (chunk: Buffer | Uint8Array) => {
                try {
                  controller.enqueue(
                    chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk)
                  );
                } catch {
                  // stream already closed
                }
              });
              res.on('end', () => {
                clearTimers();
                try {
                  controller.close();
                } catch {
                  // ignore
                }
              });
              res.on('error', (err) => {
                clearTimers();
                try {
                  controller.error(err);
                } catch {
                  // ignore
                }
              });
              res.on('close', () => {
                clearTimers();
              });
            },
            cancel() {
              clearTimers();
              res.destroy();
              req.destroy();
            },
          });

          settled = true;
          resolve(
            new Response(stream, {
              status: res.statusCode || 500,
              statusText: res.statusMessage || '',
              headers: respHeaders,
            })
          );
        }
      );

      req.on('socket', (socket) => {
        try {
          socket.setKeepAlive(true, 10_000);
        } catch {
          // ignore
        }
      });

      const onAbort = () => {
        const err =
          callerSignal?.reason ?? Object.assign(new Error('Request aborted'), { name: 'AbortError' });
        req.destroy(err instanceof Error ? err : new Error(String(err)));
        failOnce(err);
      };
      if (callerSignal) {
        callerSignal.addEventListener('abort', onAbort, { once: true });
        req.on('close', () => callerSignal.removeEventListener('abort', onAbort));
      }

      if (!isStream) {
        req.setTimeout(unaryIdleTimeoutMs, () => {
          const timeoutErr = Object.assign(
            new Error(`Sui gRPC socket timed out after ${unaryIdleTimeoutMs}ms`),
            { name: 'TimeoutError', code: 'ETIMEDOUT' }
          );
          req.destroy(timeoutErr);
          failOnce(timeoutErr);
        });
        totalTimer = setTimeout(() => {
          const deadlineErr = Object.assign(
            new Error(`Sui gRPC deadline exceeded after ${unaryTotalTimeoutMs}ms`),
            { name: 'TimeoutError', code: 'ETIMEDOUT' }
          );
          req.destroy(deadlineErr);
          failOnce(deadlineErr);
        }, unaryTotalTimeoutMs);
        totalTimer.unref?.();
      }

      req.on('error', (err) => {
        failOnce(err);
      });

      if (bodyBuf && bodyBuf.byteLength > 0) {
        req.write(bodyBuf);
      }
      req.end();
    });

  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const url = new URL(urlStr);
    const method = (init?.method || (input instanceof Request ? input.method : 'POST')).toUpperCase();
    const headers = normalizeHeaders(
      init?.headers ?? (input instanceof Request ? input.headers : undefined)
    );
    const bodyBuf = await normalizeBody(
      init?.body ?? (input instanceof Request && input.body ? await input.arrayBuffer() : null)
    );
    const callerSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);

    const isStream = /SubscriptionService|Subscribe(?:Events|Transactions|Checkpoints)/i.test(
      url.pathname
    );
    const isMutation = /ExecuteTransaction/i.test(url.pathname);

    try {
      return await executeOnce(url, method, headers, bodyBuf, callerSignal, isStream);
    } catch (err) {
      if (isStream || callerSignal?.aborted) {
        throw err;
      }
      // Reset the stale keep-alive socket pool immediately so no further RPCs wedge behind a dead NAT socket
      resetPools();
      if (isMutation) {
        throw err;
      }
      return await executeOnce(url, method, headers, bodyBuf, callerSignal, false);
    }
  }) as typeof fetch;
}
