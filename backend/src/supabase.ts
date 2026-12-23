import './bootstrap-env.js';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createCfDbClient, dbBackend, type CfDbClient } from './cf-db.client.js';
import { SUPABASE_SECRET_KEY, SUPABASE_URL } from './utils/constants.js';

function createDbClient(): SupabaseClient | CfDbClient {
  if (dbBackend() === 'cloudflare') {
    const baseUrl = String(process.env.CF_DB_WORKER_URL || process.env.CF_MEMORY_WORKER_URL || '').trim();
    const token = String(process.env.CF_DB_API_TOKEN || process.env.CF_MEMORY_API_TOKEN || '').trim();
    if (!baseUrl || !token) {
      throw new Error(
        'CF_DB_WORKER_URL/CF_MEMORY_WORKER_URL and CF_DB_API_TOKEN/CF_MEMORY_API_TOKEN must be set when DB_BACKEND=cloudflare'
      );
    }
    return createCfDbClient({
      baseUrl,
      token,
      timeoutMs: Number(process.env.CF_DB_TIMEOUT_MS) || undefined,
      maxRetries:
        process.env.CF_DB_MAX_RETRIES === undefined || process.env.CF_DB_MAX_RETRIES === ''
          ? undefined
          : Number(process.env.CF_DB_MAX_RETRIES),
    });
  }

  if (!SUPABASE_URL || !SUPABASE_SECRET_KEY) {
    throw new Error('SUPABASE_URL and SUPABASE_SECRET_KEY must be set in .env when DB_BACKEND=supabase');
  }
  return createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/**
 * Server-side database client.
 *
 * Defaults to **Cloudflare D1** (`CF_DB_WORKER_URL` / `CF_MEMORY_WORKER_URL`, $0 egress)
 * whenever configured, with optional `DB_BACKEND=supabase` rollback to Supabase Postgres.
 */
export const sb = createDbClient() as SupabaseClient;

type Result<T> = { data: T | null; error: { message: string } | null };

/** Unwraps a database response, throwing on error. */
export function must<T>(res: Result<T>, ctx = 'db'): T | null {
  if (res.error) throw new Error(`${ctx}: ${res.error.message}`);
  return res.data;
}

/** Escapes LIKE wildcards so `ilike` behaves as a case-insensitive equality check. */
export const likeEscape = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);

/** PostgREST `.or()` clause: `column ILIKE value` (case-insensitive equals). */
export const ciEq = (column: string, value: string) =>
  `${column}.ilike."${likeEscape(value).replace(/["\\]/g, (c) => `\\${c}`)}"`;

export const nowIso = () => new Date().toISOString();
