import dns from 'node:dns';
import { normalizeBackendOrigin } from './backendUrl';

dns.setDefaultResultOrder('ipv4first');

export function resolveAuthProxyUpstream(
  env: Record<string, string | undefined> = process.env
): string {
  return (
    normalizeBackendOrigin(env.INTERNAL_BACKEND_URL) ||
    normalizeBackendOrigin(env.NEXT_PUBLIC_BACKEND_URL) ||
    'http://127.0.0.1:3001'
  );
}

export function isRequestHttps(headers: Headers, requestUrl: string): boolean {
  const fwdProto = (headers.get('x-forwarded-proto') || '')
    .split(',')[0]
    ?.trim()
    .toLowerCase();
  if (fwdProto === 'https') return true;
  if (fwdProto === 'http') return false;
  try {
    return new URL(requestUrl).protocol === 'https:';
  } catch {
    return false;
  }
}

export function normalizeSetCookieForClient(rawCookie: string, clientIsHttps: boolean): string {
  const parts = rawCookie
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean);
  const filtered = parts.filter((p) => p.toLowerCase() !== 'secure');
  if (clientIsHttps) {
    filtered.push('Secure');
  }
  return filtered.join('; ');
}

export function isSelfOriginLoop(
  upstreamOrigin: string,
  reqHeaders: Headers,
  requestUrl: string
): boolean {
  try {
    const upstreamHost = new URL(upstreamOrigin).host.toLowerCase();
    const candidateHosts = [
      reqHeaders.get('x-forwarded-host'),
      reqHeaders.get('host'),
      new URL(requestUrl).host,
    ]
      .map((h) =>
        String(h || '')
          .split(',')[0]
          ?.trim()
          .toLowerCase()
      )
      .filter(Boolean);
    return candidateHosts.includes(upstreamHost);
  } catch {
    return true;
  }
}

export interface AuthProxyOptions {
  env?: Record<string, string | undefined>;
  fetchFn?: typeof fetch;
}

export async function proxyAuthRequest(
  req: Request,
  backendPath: string,
  opts: AuthProxyOptions = {}
): Promise<Response> {
  const upstreamOrigin = resolveAuthProxyUpstream(opts.env);
  if (!upstreamOrigin || isSelfOriginLoop(upstreamOrigin, req.headers, req.url)) {
    return new Response(
      JSON.stringify({
        ok: false,
        error:
          'Auth proxy upstream is missing or points to the frontend host. Configure NEXT_PUBLIC_BACKEND_URL or INTERNAL_BACKEND_URL.',
      }),
      {
        status: 500,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
        },
      }
    );
  }

  let search = '';
  try {
    search = new URL(req.url).search;
  } catch {
    search = '';
  }

  const targetUrl = `${upstreamOrigin}${backendPath}${search}`;
  const clientIsHttps = isRequestHttps(req.headers, req.url);
  const forwardHeaders = new Headers();

  const passthroughHeaderNames = [
    'cookie',
    'authorization',
    'x-session-id',
    'content-type',
    'accept',
    'user-agent',
  ];
  for (const name of passthroughHeaderNames) {
    const val = req.headers.get(name);
    if (val) forwardHeaders.set(name, val);
  }

  const forwardedFor = req.headers.get('x-forwarded-for') || req.headers.get('x-real-ip');
  if (forwardedFor) {
    forwardHeaders.set('x-forwarded-for', forwardedFor);
  }
  forwardHeaders.set('x-forwarded-proto', clientIsHttps ? 'https' : 'http');

  const method = (req.method || 'GET').toUpperCase();
  let body: string | undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    const rawBody = await req.text();
    if (rawBody) body = rawBody;
  }

  const fetchImpl = opts.fetchFn || fetch;
  let upstreamRes: Response;
  try {
    upstreamRes = await fetchImpl(targetUrl, {
      method,
      headers: forwardHeaders,
      ...(body !== undefined ? { body } : {}),
      redirect: 'manual',
      cache: 'no-store',
    });
  } catch (err) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: `Authentication service is unreachable (${err instanceof Error ? err.message : String(err)}).`,
      }),
      {
        status: 502,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
        },
      }
    );
  }

  const outHeaders = new Headers();
  const contentType = upstreamRes.headers.get('content-type');
  outHeaders.set('Content-Type', contentType || 'application/json');
  outHeaders.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  outHeaders.set('Vary', 'Cookie, Authorization');

  const rawHeaders = upstreamRes.headers as Headers & { getSetCookie?: () => string[] };
  const setCookies =
    typeof rawHeaders.getSetCookie === 'function'
      ? rawHeaders.getSetCookie()
      : upstreamRes.headers.get('set-cookie')
        ? [upstreamRes.headers.get('set-cookie')!]
        : [];

  for (const cookie of setCookies) {
    if (cookie) {
      outHeaders.append('Set-Cookie', normalizeSetCookieForClient(cookie, clientIsHttps));
    }
  }

  const payloadText = await upstreamRes.text();
  return new Response(payloadText, {
    status: upstreamRes.status,
    headers: outHeaders,
  });
}
