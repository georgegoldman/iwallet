import crypto from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { getBackendHmacSecret } from '../auth/hmac-secret.js';

const INTENT_ISSUER = 'iwallet-zk-intent';
const INTENT_AUDIENCE = 'iwallet-user-prover';
const DEFAULT_INTENT_TTL_SECONDS = 5 * 60;

export type ZkIntentAction =
  | 'send_asset'
  | 'launch_and_tunnel'
  | 'buy_from_curve'
  | 'sell_to_curve'
  | 'deepbook_swap'
  | 'deepbook_limit_order';

export interface PendingZkIntentPayload {
  intentId: string;
  sub: string;
  action: ZkIntentAction;
  agentName: string;
  identityId: string;
  identityHashHex: string;
  identityHashLeHex: string;
  asset: string;
  coinType: string;
  amountBase: string;
  amountHuman: string;
  recipient: string;
  suinsRecipient?: string | null;
  nonceHex: string;
  intentHashHex: string;
  actionPayload: Record<string, any>;
  createdAt: number;
  expiresAt: number;
}

export interface SignedPendingZkIntent extends PendingZkIntentPayload {
  intentToken: string;
}

const getIntentHmacSecret = getBackendHmacSecret;
const redeemedIntents = new Map<string, number>();

function pruneRedeemed() {
  const now = Date.now();
  for (const [id, exp] of redeemedIntents) {
    if (exp < now) redeemedIntents.delete(id);
  }
  if (redeemedIntents.size > 5000) redeemedIntents.clear();
}

export async function createSignedZkIntentToken(
  payload: Omit<PendingZkIntentPayload, 'intentId' | 'createdAt' | 'expiresAt'>,
  ttlSeconds: number = DEFAULT_INTENT_TTL_SECONDS
): Promise<SignedPendingZkIntent> {
  const secret = await getIntentHmacSecret();
  const createdAt = Date.now();
  const expiresAt = createdAt + ttlSeconds * 1000;
  const intentId = crypto.randomUUID();

  const fullPayload: PendingZkIntentPayload = {
    ...payload,
    intentId,
    createdAt,
    expiresAt,
  };

  const intentToken = await new SignJWT({ intent: fullPayload })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(INTENT_ISSUER)
    .setAudience(INTENT_AUDIENCE)
    .setSubject(payload.sub)
    .setJti(intentId)
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(secret);

  return {
    ...fullPayload,
    intentToken,
  };
}

export async function verifySignedZkIntentToken(
  intentToken: string,
  expectedCallerKeys: string[]
): Promise<PendingZkIntentPayload> {
  const secret = await getIntentHmacSecret();
  const { payload } = await jwtVerify(intentToken, secret, {
    issuer: INTENT_ISSUER,
    audience: INTENT_AUDIENCE,
  });

  const raw = (payload as { intent?: PendingZkIntentPayload }).intent;
  if (!raw || !raw.intentId || !raw.identityId || !raw.nonceHex || !raw.intentHashHex) {
    throw new Error('Malformed ZK intent token payload.');
  }
  if (raw.expiresAt < Date.now()) {
    throw new Error('ZK intent expired. Re-issue your request to generate a fresh intent.');
  }

  const normalizedExpected = expectedCallerKeys
    .map((k) => String(k || '').trim().toLowerCase())
    .filter(Boolean);
  if (
    normalizedExpected.length > 0 &&
    !normalizedExpected.includes(String(raw.sub || '').trim().toLowerCase())
  ) {
    throw new Error('Forbidden: this ZK intent belongs to a different authenticated user.');
  }

  pruneRedeemed();
  if (redeemedIntents.has(raw.intentId)) {
    throw new Error('ZK_INTENT_ALREADY_REDEEMED: This ZK intent has already been executed.');
  }

  return raw;
}

export function markZkIntentRedeemed(intentId: string, expiresAt: number): void {
  pruneRedeemed();
  redeemedIntents.set(intentId, expiresAt);
}
