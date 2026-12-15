import './bootstrap-env.js';
import { createClient } from '@supabase/supabase-js';
import { SUPABASE_SECRET_KEY, SUPABASE_URL } from './utils/constants.js';

if (!SUPABASE_URL || !SUPABASE_SECRET_KEY) {
  throw new Error('SUPABASE_URL and SUPABASE_SECRET_KEY must be set in .env');
}

/**
 * Server-side Supabase client. Uses the SECRET key, which bypasses RLS: never expose it to the
 * frontend. Tables are defined in ../supabase/schema.sql.
 */
export const sb = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

type Result<T> = { data: T | null; error: { message: string } | null };

/** Unwraps a Supabase response, throwing on error. */
export function must<T>(res: Result<T>, ctx = 'supabase'): T | null {
  if (res.error) throw new Error(`${ctx}: ${res.error.message}`);
  return res.data;
}

/** Escapes LIKE wildcards so `ilike` behaves as a case-insensitive equality check. */
export const likeEscape = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);

/** PostgREST `.or()` clause: `column ILIKE value` (case-insensitive equals). */
export const ciEq = (column: string, value: string) =>
  `${column}.ilike."${likeEscape(value).replace(/["\\]/g, (c) => `\\${c}`)}"`;

export const nowIso = () => new Date().toISOString();
