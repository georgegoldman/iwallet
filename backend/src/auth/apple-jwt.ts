import crypto from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { getAppleClientId } from '../utils/constants.js';
import { verifyNonceMatch } from './google-jwt.js';

const APPLE_JWKS = createRemoteJWKSet(new URL('https://appleid.apple.com/auth/keys'));

export interface VerifiedAppleToken {
  email: string;
  emailVerified: boolean;
  isPrivateEmail: boolean;
  sub: string;
  name?: string;
  nonce?: string;
  tokenFingerprint: string;
  exp: number;
}

function parseAppleBool(val: unknown): boolean {
  return val === true || String(val || '').trim().toLowerCase() === 'true';
}

/**
 * Verifies an Apple Sign-In OIDC `id_token` against Apple's official JWKS
 * (`https://appleid.apple.com/auth/keys`), enforcing issuer, audience (`APPLE_CLIENT_ID`),
 * clock skew, verified email, and constant-time nonce match (raw OR SHA-256 hex).
 */
export async function verifyAppleIdToken(
  token: string,
  expectedNonce?: string,
  optionalDisplayName?: string
): Promise<VerifiedAppleToken> {
  const audience = getAppleClientId();
  if (!audience) {
    throw new Error('APPLE_CLIENT_ID is not configured on the backend');
  }
  const cleanToken = String(token || '').trim();
  const { payload } = await jwtVerify(cleanToken, APPLE_JWKS, {
    issuer: 'https://appleid.apple.com',
    audience,
    clockTolerance: 120,
  });

  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  const emailVerified =
    payload.email_verified === undefined ? Boolean(email) : parseAppleBool(payload.email_verified);
  if (!email || !email.includes('@') || !emailVerified) {
    throw new Error('Apple account email is missing or not verified');
  }
  if (!payload.sub) {
    throw new Error('Apple token has no subject');
  }

  const tokenNonce = typeof payload.nonce === 'string' ? payload.nonce.trim() : undefined;
  if (expectedNonce && expectedNonce.trim()) {
    const cleanExpected = expectedNonce.trim();
    const hashedExpected = crypto.createHash('sha256').update(cleanExpected, 'utf8').digest('hex');
    const matched =
      verifyNonceMatch(tokenNonce, cleanExpected) || verifyNonceMatch(tokenNonce, hashedExpected);
    if (!matched) {
      throw new Error(
        'OAUTH_NONCE_MISMATCH: Apple ID token nonce did not match active auth request.'
      );
    }
  }

  const tokenFingerprint = crypto.createHash('sha256').update(cleanToken, 'utf8').digest('hex');

  return {
    email,
    emailVerified: true,
    isPrivateEmail: parseAppleBool(payload.is_private_email),
    sub: `apple:${String(payload.sub)}`,
    ...(optionalDisplayName && optionalDisplayName.trim()
      ? { name: optionalDisplayName.trim() }
      : {}),
    nonce: tokenNonce,
    tokenFingerprint,
    exp: Number(payload.exp || 0),
  };
}
