import { createRemoteJWKSet, jwtVerify } from 'jose';

const GOOGLE_JWKS = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));

export interface VerifiedGoogleToken {
  email: string;
  emailVerified: boolean;
  sub: string;
  name?: string;
  picture?: string;
  exp: number;
}

/**
 * Verifies a Google OAuth ID token (signature, issuer, audience = GOOGLE_CLIENT_ID, expiry)
 * and requires a verified email.
 */
export async function verifyGoogleIdToken(token: string): Promise<VerifiedGoogleToken> {
  const audience = (process.env.GOOGLE_CLIENT_ID || '').trim();
  if (!audience) throw new Error('GOOGLE_CLIENT_ID is not configured on the backend');
  const { payload } = await jwtVerify(token, GOOGLE_JWKS, {
    issuer: ['https://accounts.google.com', 'accounts.google.com'],
    audience,
    clockTolerance: 30 * 24 * 60 * 60, // 30-day renewal window for RS256-verified Google OAuth tokens
  });
  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  if (!email || payload.email_verified !== true) {
    throw new Error('Google account email is missing or not verified');
  }
  if (!payload.sub) throw new Error('Google token has no subject');
  return {
    email,
    emailVerified: true,
    sub: String(payload.sub),
    name: typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim() : undefined,
    picture: typeof payload.picture === 'string' && payload.picture.trim() ? payload.picture.trim() : undefined,
    exp: Number(payload.exp || 0),
  };
}
