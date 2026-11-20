import crypto from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';

const GOOGLE_JWKS = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));

export interface VerifiedGoogleToken {
  email: string;
  emailVerified: boolean;
  sub: string;
  name?: string;
  picture?: string;
  nonce?: string;
  tokenFingerprint: string;
  exp: number;
}

/**
 * Constant-time comparison between the OIDC `nonce` embedded in the Google ID token
 * and the client-submitted `expectedNonce` from the single-use OAuth state transaction.
 */
export function verifyNonceMatch(actualNonce: string | undefined, expectedNonce: string): boolean {
  const cleanExpected = String(expectedNonce || '').trim();
  const cleanActual = String(actualNonce || '').trim();
  if (!cleanExpected || !cleanActual) return false;
  const bufA = Buffer.from(cleanActual, 'utf8');
  const bufB = Buffer.from(cleanExpected, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Verifies a Google OAuth ID token (RS256 JWKS signature, issuer, audience = GOOGLE_CLIENT_ID,
 * strict 120s RFC 7519 clock skew, verified email, and cryptographic OIDC nonce when provided).
 */
export async function verifyGoogleIdToken(
  token: string,
  expectedNonce?: string
): Promise<VerifiedGoogleToken> {
  const audience = (process.env.GOOGLE_CLIENT_ID || '').trim();
  if (!audience) throw new Error('GOOGLE_CLIENT_ID is not configured on the backend');
  const cleanToken = (token || '').trim();
  const { payload } = await jwtVerify(cleanToken, GOOGLE_JWKS, {
    issuer: ['https://accounts.google.com', 'accounts.google.com'],
    audience,
    clockTolerance: 120, // Strict 2-minute RFC 7519 clock skew tolerance
  });
  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  if (!email || payload.email_verified !== true) {
    throw new Error('Google account email is missing or not verified');
  }
  if (!payload.sub) throw new Error('Google token has no subject');

  const tokenNonce = typeof payload.nonce === 'string' ? payload.nonce.trim() : undefined;
  if (expectedNonce && expectedNonce.trim()) {
    if (!verifyNonceMatch(tokenNonce, expectedNonce)) {
      throw new Error('OAUTH_NONCE_MISMATCH: Google ID token nonce did not match active auth request.');
    }
  }

  const tokenFingerprint = crypto.createHash('sha256').update(cleanToken, 'utf8').digest('hex');

  return {
    email,
    emailVerified: true,
    sub: String(payload.sub),
    name: typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim() : undefined,
    picture:
      typeof payload.picture === 'string' && payload.picture.trim()
        ? payload.picture.trim()
        : undefined,
    nonce: tokenNonce,
    tokenFingerprint,
    exp: Number(payload.exp || 0),
  };
}
