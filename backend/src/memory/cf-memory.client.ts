/**
 * Typed HTTP client for the Cloudflare `memory-worker` (D1 + Vectorize) that now backs agent memory
 * (`agent_user_facts`, `agent_semantic_memories`) and the chat search index (`chat_search_index`).
 *
 * Env:
 *   MEMORY_STORE_BACKEND   cloudflare | supabase   (default: cloudflare when CF_MEMORY_WORKER_URL is set)
 *   CF_MEMORY_WORKER_URL   https://iwallet-memory-worker.<account>.workers.dev
 *   CF_MEMORY_API_TOKEN    shared bearer secret (== worker secret MEMORY_API_TOKEN)
 *   CF_MEMORY_TIMEOUT_MS   per-attempt timeout (default 8000)
 *   CF_MEMORY_MAX_RETRIES  extra attempts on network errors / 429 / 5xx (default 2)
 */

export type MemoryStoreBackend = 'cloudflare' | 'supabase';

export function memoryStoreBackend(env: NodeJS.ProcessEnv = process.env): MemoryStoreBackend {
  const explicit = String(env.MEMORY_STORE_BACKEND || '')
    .trim()
    .toLowerCase();
  if (explicit === 'supabase') return 'supabase';
  if (explicit === 'cloudflare') return 'cloudflare';
  return String(env.CF_MEMORY_WORKER_URL || '').trim() ? 'cloudflare' : 'supabase';
}

export class CfMemoryError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly retryable: boolean
  ) {
    super(message);
    this.name = 'CfMemoryError';
  }
}

export interface CfMemoryClientOptions {
  baseUrl: string;
  token: string;
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
  /** Injectable for tests; defaults to a real timer. */
  sleep?: (ms: number) => Promise<void>;
}

const sleepReal = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class CfMemoryClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(opts: CfMemoryClientOptions) {
    this.baseUrl = opts.baseUrl.trim().replace(/\/+$/, '');
    this.token = opts.token.trim();
    this.timeoutMs = Math.max(500, opts.timeoutMs ?? 8000);
    this.maxRetries = Math.max(0, Math.min(5, opts.maxRetries ?? 2));
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleep = opts.sleep ?? sleepReal;
    if (!this.baseUrl) throw new Error('CF_MEMORY_WORKER_URL is required for MEMORY_STORE_BACKEND=cloudflare');
    if (!this.token) throw new Error('CF_MEMORY_API_TOKEN is required for MEMORY_STORE_BACKEND=cloudflare');
  }

  /** POST `path` with a JSON body; resolves with the worker's `data` payload. */
  async post<T>(path: string, body: unknown = {}): Promise<T> {
    let lastErr: CfMemoryError | null = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      try {
        return await this.once<T>(path, body);
      } catch (err) {
        const e = err instanceof CfMemoryError ? err : new CfMemoryError(String(err), null, true);
        lastErr = e;
        if (!e.retryable || attempt === this.maxRetries) break;
        await this.sleep(150 * 2 ** attempt + Math.floor(Math.random() * 100));
      }
    }
    throw lastErr!;
  }

  private async once<T>(path: string, body: unknown): Promise<T> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.token}` },
        body: JSON.stringify(body ?? {}),
        signal: ctrl.signal,
      });
    } catch (err) {
      const aborted = err instanceof Error && err.name === 'AbortError';
      throw new CfMemoryError(
        aborted ? `memory-worker ${path} timed out after ${this.timeoutMs}ms` : `memory-worker ${path} network error: ${err instanceof Error ? err.message : String(err)}`,
        null,
        true
      );
    } finally {
      clearTimeout(timer);
    }

    const text = await res.text();
    let parsed: { ok?: boolean; data?: T; error?: string } | null = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (res.ok && parsed?.ok) return parsed.data as T;
    const retryable = res.status === 429 || res.status >= 500;
    throw new CfMemoryError(
      `memory-worker ${path} failed (${res.status}): ${parsed?.error || text.slice(0, 200) || res.statusText}`,
      res.status,
      retryable
    );
  }
}

let shared: CfMemoryClient | null = null;
let sharedKey = '';

/** Lazily-built singleton configured from env (rebuilt if the env values change). */
export function getCfMemoryClient(env: NodeJS.ProcessEnv = process.env): CfMemoryClient {
  const baseUrl = String(env.CF_MEMORY_WORKER_URL || '').trim();
  const token = String(env.CF_MEMORY_API_TOKEN || '').trim();
  const key = `${baseUrl}|${token}|${env.CF_MEMORY_TIMEOUT_MS || ''}|${env.CF_MEMORY_MAX_RETRIES || ''}`;
  if (!shared || sharedKey !== key) {
    shared = new CfMemoryClient({
      baseUrl,
      token,
      timeoutMs: Number(env.CF_MEMORY_TIMEOUT_MS) || undefined,
      maxRetries: env.CF_MEMORY_MAX_RETRIES === undefined || env.CF_MEMORY_MAX_RETRIES === '' ? undefined : Number(env.CF_MEMORY_MAX_RETRIES),
    });
    sharedKey = key;
  }
  return shared;
}
