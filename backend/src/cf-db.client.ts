/**
 * PostgREST-compatible HTTP client targeting the Cloudflare D1 Worker (`/v1/db/query`,
 * `/v1/db/rpc`, `/v1/storage/*`).
 *
 * Allows every existing backend store (`db.ts`, `user_data.ts`, `autopilot.store.ts`,
 * `chat-dag.store.ts`, `session-registry.ts`, `error-telemetry.ts`, `state-store.ts`,
 * `nft-artwork-storage.service.ts`, etc.) to run 100% on Cloudflare D1 with $0 egress
 * without rewriting every call site.
 *
 * Env:
 *   DB_BACKEND            cloudflare | supabase (defaults to `cloudflare` when CF_DB_WORKER_URL or CF_MEMORY_WORKER_URL is set)
 *   CF_DB_WORKER_URL      Worker base URL (defaults to CF_MEMORY_WORKER_URL)
 *   CF_DB_API_TOKEN       Shared bearer secret (defaults to CF_MEMORY_API_TOKEN)
 *   CF_DB_TIMEOUT_MS      Per-attempt HTTP timeout in ms (default 12000)
 *   CF_DB_MAX_RETRIES     Extra retry attempts on retryable errors (default 2)
 */

export type DbBackend = 'cloudflare' | 'supabase';

export function dbBackend(env: NodeJS.ProcessEnv = process.env): DbBackend {
  const explicit = String(env.DB_BACKEND || '')
    .trim()
    .toLowerCase();
  if (explicit === 'supabase') return 'supabase';
  if (explicit === 'cloudflare') return 'cloudflare';
  const cfUrl = String(env.CF_DB_WORKER_URL || env.CF_MEMORY_WORKER_URL || '').trim();
  return cfUrl ? 'cloudflare' : 'supabase';
}

export type FilterOp =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'like'
  | 'ilike'
  | 'is'
  | 'in'
  | 'contains'
  | 'overlaps'
  | 'not';

export interface FilterClause {
  col: string;
  op: FilterOp;
  value?: unknown;
  innerOp?: FilterOp;
}

export interface OrderClause {
  col: string;
  ascending: boolean;
}

export interface DbError {
  message: string;
  code?: string;
}

export interface DbResult<T = any> {
  data: T | null;
  error: DbError | null;
  count?: number | null;
}

export interface CfDbTransport {
  readonly baseUrl: string;
  post<T>(path: string, body: unknown, retryableMutation?: boolean): Promise<T>;
}

export interface CfDbClientOptions {
  baseUrl: string;
  token: string;
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const sleepReal = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createCfDbTransport(opts: CfDbClientOptions): CfDbTransport {
  const baseUrl = opts.baseUrl.trim().replace(/\/+$/, '');
  const token = opts.token.trim();
  const timeoutMs = Math.max(1000, opts.timeoutMs ?? 12_000);
  const maxRetries = Math.max(0, Math.min(4, opts.maxRetries ?? 2));
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? sleepReal;

  if (!baseUrl) throw new Error('CF_DB_WORKER_URL (or CF_MEMORY_WORKER_URL) is required for DB_BACKEND=cloudflare');
  if (!token) throw new Error('CF_DB_API_TOKEN (or CF_MEMORY_API_TOKEN) is required for DB_BACKEND=cloudflare');

  async function once<T>(path: string, body: unknown): Promise<T> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetchImpl(`${baseUrl}${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body ?? {}),
        signal: ctrl.signal,
      });
    } catch (err) {
      const aborted = err instanceof Error && err.name === 'AbortError';
      const e = new Error(
        aborted
          ? `cf-db ${path} timed out after ${timeoutMs}ms`
          : `cf-db ${path} network error: ${err instanceof Error ? err.message : String(err)}`
      ) as Error & { retryable?: boolean };
      e.retryable = true;
      throw e;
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

    if (res.ok && parsed?.ok) {
      return parsed.data as T;
    }
    const e = new Error(
      parsed?.error || `cf-db ${path} failed (${res.status}): ${text.slice(0, 200) || res.statusText}`
    ) as Error & { retryable?: boolean; status?: number };
    e.status = res.status;
    e.retryable = res.status === 429 || res.status >= 500;
    throw e;
  }

  return {
    baseUrl,
    async post<T>(path: string, body: unknown, allowRetries = true): Promise<T> {
      const retries = allowRetries ? maxRetries : 0;
      let lastErr: unknown;
      for (let attempt = 0; attempt <= retries; attempt += 1) {
        try {
          return await once<T>(path, body);
        } catch (err) {
          lastErr = err;
          const retryable = Boolean((err as { retryable?: boolean })?.retryable);
          if (!retryable || attempt === retries) break;
          await sleep(150 * 2 ** attempt + Math.floor(Math.random() * 100));
        }
      }
      throw lastErr;
    },
  };
}

/**
 * Splits a PostgREST `.or(...)` expression into individual filter clauses, respecting
 * double-quoted strings with `\"` / `\\` escapes and parenthesized lists `(...)`.
 */
export function parsePostgrestOr(expr: string): FilterClause[] {
  const parts: string[] = [];
  let cur = '';
  let inQuotes = false;
  let parenDepth = 0;

  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i]!;
    if (inQuotes) {
      cur += ch;
      if (ch === '\\' && i + 1 < expr.length) {
        cur += expr[i + 1]!;
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      cur += ch;
    } else if (ch === '(') {
      parenDepth += 1;
      cur += ch;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      cur += ch;
    } else if (ch === ',' && parenDepth === 0) {
      if (cur.trim()) parts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());

  const clauses: FilterClause[] = [];
  for (const part of parts) {
    const firstDot = part.indexOf('.');
    if (firstDot <= 0) continue;
    const col = part.slice(0, firstDot).trim();
    let rest = part.slice(firstDot + 1);

    let negated = false;
    if (rest.startsWith('not.')) {
      negated = true;
      rest = rest.slice(4);
    }

    const secondDot = rest.indexOf('.');
    if (secondDot <= 0) continue;
    const rawOp = rest.slice(0, secondDot).trim() as FilterOp;
    const rawVal = rest.slice(secondDot + 1);

    const parsedVal = parsePostgrestOrValue(rawOp, rawVal);
    if (negated) {
      clauses.push({ col, op: 'not', innerOp: rawOp, value: parsedVal });
    } else {
      clauses.push({ col, op: rawOp, value: parsedVal });
    }
  }
  return clauses;
}

function unquotePostgrestString(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    const inner = trimmed.slice(1, -1);
    let out = '';
    for (let i = 0; i < inner.length; i += 1) {
      const ch = inner[i]!;
      if (ch === '\\' && i + 1 < inner.length) {
        out += inner[i + 1]!;
        i += 1;
      } else {
        out += ch;
      }
    }
    return out;
  }
  return trimmed;
}

function parsePostgrestOrValue(op: FilterOp, rawVal: string): unknown {
  if (op === 'is') {
    const lc = rawVal.trim().toLowerCase();
    if (lc === 'null') return null;
    if (lc === 'true') return true;
    if (lc === 'false') return false;
  }
  if (op === 'in') {
    const t = rawVal.trim();
    const inner = t.startsWith('(') && t.endsWith(')') ? t.slice(1, -1) : t;
    if (!inner.trim()) return [];
    // Split comma-separated items respecting quotes
    const items: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < inner.length; i += 1) {
      const ch = inner[i]!;
      if (inQuotes) {
        cur += ch;
        if (ch === '\\' && i + 1 < inner.length) {
          cur += inner[i + 1]!;
          i += 1;
        } else if (ch === '"') {
          inQuotes = false;
        }
      } else if (ch === '"') {
        inQuotes = true;
        cur += ch;
      } else if (ch === ',') {
        items.push(unquotePostgrestString(cur));
        cur = '';
      } else {
        cur += ch;
      }
    }
    items.push(unquotePostgrestString(cur));
    return items;
  }
  return unquotePostgrestString(rawVal);
}

class CfDbQueryBuilder implements PromiseLike<DbResult<any>> {
  private op: 'select' | 'insert' | 'upsert' | 'update' | 'delete' = 'select';
  private columns: string | undefined;
  private countExact = false;
  private head = false;
  private readonly filters: FilterClause[] = [];
  private readonly orGroups: FilterClause[][] = [];
  private readonly orders: OrderClause[] = [];
  private limitVal: number | undefined;
  private offsetVal: number | undefined;
  private rows: Record<string, unknown>[] | undefined;
  private patch: Record<string, unknown> | undefined;
  private onConflictVal: string | undefined;
  private ignoreDuplicatesVal = false;
  private returningCols: string | undefined;
  private singleFlag = false;
  private maybeSingleFlag = false;
  private mutationSet = false;

  constructor(
    private readonly transport: CfDbTransport,
    private readonly table: string
  ) {}

  select(columns = '*', opts?: { count?: 'exact' | 'planned' | 'estimated'; head?: boolean }): this {
    if (this.mutationSet) {
      this.returningCols = columns || '*';
    } else {
      this.op = 'select';
      this.columns = columns || '*';
      if (opts?.count) this.countExact = true;
      if (opts?.head) this.head = true;
    }
    return this;
  }

  insert(values: Record<string, unknown> | Record<string, unknown>[]): this {
    this.op = 'insert';
    this.mutationSet = true;
    this.rows = Array.isArray(values) ? values : [values];
    return this;
  }

  upsert(
    values: Record<string, unknown> | Record<string, unknown>[],
    opts?: { onConflict?: string; ignoreDuplicates?: boolean }
  ): this {
    this.op = 'upsert';
    this.mutationSet = true;
    this.rows = Array.isArray(values) ? values : [values];
    if (opts?.onConflict) this.onConflictVal = opts.onConflict;
    if (opts?.ignoreDuplicates) this.ignoreDuplicatesVal = true;
    return this;
  }

  update(patch: Record<string, unknown>): this {
    this.op = 'update';
    this.mutationSet = true;
    this.patch = patch;
    return this;
  }

  delete(): this {
    this.op = 'delete';
    this.mutationSet = true;
    return this;
  }

  eq(col: string, value: unknown): this {
    this.filters.push({ col, op: 'eq', value });
    return this;
  }

  neq(col: string, value: unknown): this {
    this.filters.push({ col, op: 'neq', value });
    return this;
  }

  gt(col: string, value: unknown): this {
    this.filters.push({ col, op: 'gt', value });
    return this;
  }

  gte(col: string, value: unknown): this {
    this.filters.push({ col, op: 'gte', value });
    return this;
  }

  lt(col: string, value: unknown): this {
    this.filters.push({ col, op: 'lt', value });
    return this;
  }

  lte(col: string, value: unknown): this {
    this.filters.push({ col, op: 'lte', value });
    return this;
  }

  like(col: string, pattern: string): this {
    this.filters.push({ col, op: 'like', value: pattern });
    return this;
  }

  ilike(col: string, pattern: string): this {
    this.filters.push({ col, op: 'ilike', value: pattern });
    return this;
  }

  is(col: string, value: null | boolean): this {
    this.filters.push({ col, op: 'is', value });
    return this;
  }

  in(col: string, values: unknown[]): this {
    this.filters.push({ col, op: 'in', value: values });
    return this;
  }

  contains(col: string, values: unknown[]): this {
    this.filters.push({ col, op: 'contains', value: values });
    return this;
  }

  overlaps(col: string, values: unknown[]): this {
    this.filters.push({ col, op: 'overlaps', value: values });
    return this;
  }

  not(col: string, operator: string, value: unknown): this {
    this.filters.push({ col, op: 'not', innerOp: operator as FilterOp, value });
    return this;
  }

  or(expr: string): this {
    const parsed = parsePostgrestOr(expr);
    if (parsed.length > 0) this.orGroups.push(parsed);
    return this;
  }

  order(col: string, opts?: { ascending?: boolean }): this {
    this.orders.push({ col, ascending: opts?.ascending !== false });
    return this;
  }

  limit(count: number): this {
    this.limitVal = count;
    return this;
  }

  range(from: number, to: number): this {
    const start = Math.max(0, Math.floor(from));
    const end = Math.max(start, Math.floor(to));
    this.offsetVal = start;
    this.limitVal = end - start + 1;
    return this;
  }

  single(): this {
    this.singleFlag = true;
    this.maybeSingleFlag = false;
    return this;
  }

  maybeSingle(): this {
    this.maybeSingleFlag = true;
    this.singleFlag = false;
    return this;
  }

  private async execute(): Promise<DbResult<any>> {
    const payload = {
      table: this.table,
      op: this.op,
      columns: this.columns,
      countExact: this.countExact || undefined,
      head: this.head || undefined,
      filters: this.filters.length > 0 ? this.filters : undefined,
      orGroups: this.orGroups.length > 0 ? this.orGroups : undefined,
      order: this.orders.length > 0 ? this.orders : undefined,
      limit: this.limitVal,
      offset: this.offsetVal,
      rows: this.rows,
      patch: this.patch,
      onConflict: this.onConflictVal,
      ignoreDuplicates: this.ignoreDuplicatesVal || undefined,
      returning: this.returningCols,
      single: this.singleFlag || undefined,
      maybeSingle: this.maybeSingleFlag || undefined,
    };

    const allowRetries = this.op === 'select' || this.op === 'upsert';
    try {
      const res = await this.transport.post<DbResult<any>>('/v1/db/query', payload, allowRetries);
      return {
        data: res?.data ?? null,
        error: res?.error ?? null,
        ...(res?.count !== undefined ? { count: res.count } : {}),
      };
    } catch (err) {
      return {
        data: null,
        error: { message: err instanceof Error ? err.message : String(err) },
      };
    }
  }

  then<TResult1 = DbResult<any>, TResult2 = never>(
    onfulfilled?: ((value: DbResult<any>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }

  catch<TResult = never>(
    onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null
  ): Promise<DbResult<any> | TResult> {
    return this.execute().catch(onrejected);
  }

  finally(onfinally?: (() => void) | null): Promise<DbResult<any>> {
    return this.execute().finally(onfinally);
  }
}

function encodeStoragePath(objectPath: string): string {
  return objectPath
    .replace(/^\/+/, '')
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

export interface CfDbClient {
  from(table: string): CfDbQueryBuilder;
  rpc(fn: string, args?: Record<string, unknown>): Promise<DbResult<any>>;
  storage: {
    getBucket(bucket: string): Promise<DbResult<{ name: string; public: boolean }>>;
    createBucket(
      bucket: string,
      opts?: { public?: boolean; fileSizeLimit?: number; allowedMimeTypes?: string[] }
    ): Promise<DbResult<{ name: string; public: boolean }>>;
    updateBucket(
      bucket: string,
      opts?: { public?: boolean }
    ): Promise<DbResult<{ name: string; public: boolean }>>;
    from(bucket: string): {
      upload(
        path: string,
        body: Buffer | Uint8Array | string,
        opts?: { contentType?: string; cacheControl?: string; upsert?: boolean }
      ): Promise<DbResult<{ path: string }>>;
      getPublicUrl(path: string): { data: { publicUrl: string } };
    };
  };
}

export function createCfDbClient(opts: CfDbClientOptions): CfDbClient {
  const transport = createCfDbTransport(opts);

  return {
    from(table: string) {
      return new CfDbQueryBuilder(transport, table);
    },

    async rpc(fn: string, args: Record<string, unknown> = {}): Promise<DbResult<any>> {
      try {
        const res = await transport.post<DbResult<any>>('/v1/db/rpc', { fn, args }, false);
        return {
          data: res?.data ?? null,
          error: res?.error ?? null,
        };
      } catch (err) {
        return {
          data: null,
          error: { message: err instanceof Error ? err.message : String(err) },
        };
      }
    },

    storage: {
      async getBucket(bucket: string) {
        try {
          const data = await transport.post<{ name: string; public: boolean } | null>(
            '/v1/storage/bucket/get',
            { bucket },
            true
          );
          if (!data) return { data: null, error: { message: 'Bucket not found' } };
          return { data, error: null };
        } catch (err) {
          return { data: null, error: { message: err instanceof Error ? err.message : String(err) } };
        }
      },

      async createBucket(bucket: string, bucketOpts?: { public?: boolean }) {
        try {
          const data = await transport.post<{ name: string; public: boolean }>(
            '/v1/storage/bucket/upsert',
            { bucket, public: bucketOpts?.public !== false },
            true
          );
          return { data, error: null };
        } catch (err) {
          return { data: null, error: { message: err instanceof Error ? err.message : String(err) } };
        }
      },

      async updateBucket(bucket: string, bucketOpts?: { public?: boolean }) {
        try {
          const data = await transport.post<{ name: string; public: boolean }>(
            '/v1/storage/bucket/upsert',
            { bucket, public: bucketOpts?.public !== false },
            true
          );
          return { data, error: null };
        } catch (err) {
          return { data: null, error: { message: err instanceof Error ? err.message : String(err) } };
        }
      },

      from(bucket: string) {
        return {
          async upload(
            objectPath: string,
            body: Buffer | Uint8Array | string,
            uploadOpts?: { contentType?: string; cacheControl?: string; upsert?: boolean }
          ) {
            try {
              const buf =
                typeof body === 'string'
                  ? Buffer.from(body, 'utf8')
                  : Buffer.isBuffer(body)
                    ? body
                    : Buffer.from(body);
              const cacheControl = uploadOpts?.cacheControl
                ? /^\d+$/.test(uploadOpts.cacheControl.trim())
                  ? `public, max-age=${uploadOpts.cacheControl.trim()}, immutable`
                  : uploadOpts.cacheControl.trim()
                : 'public, max-age=31536000, immutable';
              const data = await transport.post<{ bucket: string; path: string }>(
                '/v1/storage/upload',
                {
                  bucket,
                  path: objectPath,
                  contentType: uploadOpts?.contentType || 'application/octet-stream',
                  cacheControl,
                  upsert: Boolean(uploadOpts?.upsert),
                  dataBase64: buf.toString('base64'),
                },
                Boolean(uploadOpts?.upsert)
              );
              return { data: { path: data.path }, error: null };
            } catch (err) {
              return {
                data: null,
                error: { message: err instanceof Error ? err.message : String(err) },
              };
            }
          },

          getPublicUrl(objectPath: string) {
            return {
              data: {
                publicUrl: `${transport.baseUrl}/v1/storage/public/${encodeURIComponent(bucket)}/${encodeStoragePath(objectPath)}`,
              },
            };
          },
        };
      },
    },
  };
}
