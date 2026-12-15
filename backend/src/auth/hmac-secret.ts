import crypto from 'node:crypto';
import { sb, nowIso } from '../supabase.js';
import { getSessionSecret } from '../utils/constants.js';

const BACKEND_JWT_SECRET_KEY = 'backend_jwt_session_secret';
let cachedHmacSecretString: Promise<string> | null = null;

/**
 * Returns the shared HMAC-SHA256 signing key string (`SESSION_SECRET` env var or race-safe
 * Supabase-persisted secret) used across the parent HTTP server and isolated MCP worker
 * subprocesses for session JWTs, ZK intent/bundle tokens, and Passkey tx tickets.
 */
export async function getBackendHmacSecretString(): Promise<string> {
  const envSecret = getSessionSecret();
  if (envSecret.length >= 32) {
    return envSecret;
  }
  if (!cachedHmacSecretString) {
    cachedHmacSecretString = (async () => {
      try {
        const lookup = await sb
          .from('protocol_objects')
          .select('object_id')
          .eq('key', BACKEND_JWT_SECRET_KEY)
          .maybeSingle();

        if (lookup.error) {
          throw new Error(lookup.error.message);
        }

        const persisted = String(lookup.data?.object_id || '').trim();
        if (persisted.length >= 32) {
          return persisted;
        }

        // Row does not exist yet: insert with ignoreDuplicates so concurrent boots converge
        // on the exact same secret instead of overwriting one another.
        const generated = crypto.randomBytes(48).toString('hex');
        const insertRes = await sb.from('protocol_objects').upsert(
          {
            key: BACKEND_JWT_SECRET_KEY,
            object_id: generated,
            description: 'Persisted HMAC secret for backend session and authorization tokens',
            updated_at: nowIso(),
          },
          { onConflict: 'key', ignoreDuplicates: true }
        );
        if (insertRes.error) {
          throw new Error(insertRes.error.message);
        }

        const recheck = await sb
          .from('protocol_objects')
          .select('object_id')
          .eq('key', BACKEND_JWT_SECRET_KEY)
          .maybeSingle();
        const finalSecret = String(recheck.data?.object_id || generated).trim();
        return finalSecret.length >= 32 ? finalSecret : generated;
      } catch (err) {
        console.warn(
          '[auth] SESSION_SECRET is missing and DB secret lookup failed: using ephemeral process secret.',
          err instanceof Error ? err.message : err
        );
        return crypto.randomBytes(48).toString('hex');
      }
    })();
  }
  return cachedHmacSecretString;
}

/**
 * Returns the shared HMAC-SHA256 signing key bytes (`SESSION_SECRET` env var or Supabase-persisted secret)
 * used for session JWTs, short-lived ZK intent/bundle tokens, and account Passkey authorization challenges.
 */
export async function getBackendHmacSecret(): Promise<Uint8Array> {
  return new TextEncoder().encode(await getBackendHmacSecretString());
}

/** Test-only helper to clear the cached DB fallback secret. */
export function _resetBackendHmacSecretCacheForTests(): void {
  cachedHmacSecretString = null;
}
