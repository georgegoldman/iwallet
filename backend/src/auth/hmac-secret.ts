import crypto from 'node:crypto';
import { getProtocolObjectId, saveProtocolObjectId } from '../db.js';

let cachedHmacSecret: Promise<Uint8Array> | null = null;

/**
 * Returns the shared HMAC-SHA256 signing key (`SESSION_SECRET` env var or Supabase-persisted secret)
 * used for short-lived ZK intent tokens and account Passkey authorization challenges.
 */
export async function getBackendHmacSecret(): Promise<Uint8Array> {
  if (!cachedHmacSecret) {
    cachedHmacSecret = (async () => {
      const envSecret = (process.env.SESSION_SECRET || '').trim();
      if (envSecret.length >= 32) {
        return new TextEncoder().encode(envSecret);
      }
      try {
        const persisted = (await getProtocolObjectId('backend_jwt_session_secret', '')).trim();
        if (persisted.length >= 32) {
          return new TextEncoder().encode(persisted);
        }
        const generated = crypto.randomBytes(48).toString('hex');
        await saveProtocolObjectId(
          'backend_jwt_session_secret',
          generated,
          'Persisted HMAC secret for backend session and authorization tokens'
        );
        return new TextEncoder().encode(generated);
      } catch {
        return new TextEncoder().encode(crypto.randomBytes(48).toString('hex'));
      }
    })();
  }
  return cachedHmacSecret;
}
