import crypto from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { getBackendHmacSecret } from '../auth/hmac-secret.js';

const INTENT_ISSUER = 'iwallet-zk-intent';
const BUNDLE_ISSUER = 'iwallet-zk-bundle';
const INTENT_AUDIENCE = 'iwallet-user-prover';
const DEFAULT_INTENT_TTL_SECONDS = 5 * 60;

export type ZkIntentAction =
  | 'send_asset'
  | 'launch_and_tunnel'
  | 'buy_from_curve'
  | 'sell_to_curve'
  | 'deepbook_swap'
  | 'spot_aggregator_swap'
  | 'deepbook_limit_order'
  | 'purchase_kiosk_nft'
  | 'mint_paid_nft'
  | 'nft_gas_share'
  | 'nft_vault_object'
  | 'prediction_buy_shares'
  | 'autopilot_session_boot'
  | 'atomic_ptb_bundle';

export interface PendingZkBundleProofRequest {
  legIndex: number;
  intentId: string;
  action: Exclude<ZkIntentAction, 'atomic_ptb_bundle'>;
  description: string;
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
  /** Canonical Move coin key bound into `intentHashHex` for `iwallet::vault` coin withdrawals (omitted on legacy `prototype` or object proofs). */
  intentCoinKey?: string | null;
  nonceHex: string;
  intentHashHex: string;
}

export interface PendingZkBundlePayload {
  bundleId: string;
  sub: string;
  agentName: string;
  identityId: string;
  identityHashHex: string;
  identityHashLeHex: string;
  summary: string;
  legsSummary: string[];
  /** Serialized PtbLegSpec[] executed atomically once all proofs are supplied. */
  legs: Array<Record<string, any>>;
  /** One proof request per distinct vault withdrawal in this atomic PTB. */
  proofRequests: PendingZkBundleProofRequest[];
  createdAt: number;
  expiresAt: number;
}

export interface SignedPendingZkBundle extends PendingZkBundlePayload {
  bundleToken: string;
}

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
  /** Canonical Move coin key bound into `intentHashHex` for `iwallet::vault` coin withdrawals (omitted on legacy `prototype` or object proofs). */
  intentCoinKey?: string | null;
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
  let payload: Record<string, unknown>;
  try {
    const verified = await jwtVerify(intentToken, secret, {
      issuer: INTENT_ISSUER,
      audience: INTENT_AUDIENCE,
    });
    payload = verified.payload as Record<string, unknown>;
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code === 'ERR_JWT_EXPIRED') {
      throw new Error('ZK intent expired. Re-issue your request to generate a fresh intent.');
    }
    if (code === 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED') {
      throw new Error(
        'ZK intent expired or invalidated (signature mismatch). Dismiss this card and re-issue your request.'
      );
    }
    throw err;
  }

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

const redeemedBundles = new Map<string, number>();

function pruneRedeemedBundles() {
  const now = Date.now();
  for (const [id, exp] of redeemedBundles) {
    if (exp < now) redeemedBundles.delete(id);
  }
  if (redeemedBundles.size > 5000) redeemedBundles.clear();
}

export async function createSignedZkBundleToken(
  payload: Omit<PendingZkBundlePayload, 'bundleId' | 'createdAt' | 'expiresAt'>,
  ttlSeconds: number = DEFAULT_INTENT_TTL_SECONDS
): Promise<SignedPendingZkBundle> {
  const secret = await getIntentHmacSecret();
  const createdAt = Date.now();
  const expiresAt = createdAt + ttlSeconds * 1000;
  const bundleId = crypto.randomUUID();

  const fullPayload: PendingZkBundlePayload = {
    ...payload,
    bundleId,
    createdAt,
    expiresAt,
  };

  const bundleToken = await new SignJWT({ bundle: fullPayload })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(BUNDLE_ISSUER)
    .setAudience(INTENT_AUDIENCE)
    .setSubject(payload.sub)
    .setJti(bundleId)
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(secret);

  return {
    ...fullPayload,
    bundleToken,
  };
}

export async function verifySignedZkBundleToken(
  bundleToken: string,
  expectedCallerKeys: string[]
): Promise<PendingZkBundlePayload> {
  const secret = await getIntentHmacSecret();
  let payload: Record<string, unknown>;
  try {
    const verified = await jwtVerify(bundleToken, secret, {
      issuer: BUNDLE_ISSUER,
      audience: INTENT_AUDIENCE,
    });
    payload = verified.payload as Record<string, unknown>;
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code === 'ERR_JWT_EXPIRED') {
      throw new Error('ZK bundle expired. Re-issue your request to generate a fresh atomic bundle.');
    }
    if (code === 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED') {
      throw new Error(
        'ZK bundle expired or invalidated (signature mismatch). Dismiss this card and re-issue your request.'
      );
    }
    throw err;
  }

  const raw = (payload as { bundle?: PendingZkBundlePayload }).bundle;
  if (
    !raw ||
    !raw.bundleId ||
    !raw.identityId ||
    !Array.isArray(raw.legs) ||
    raw.legs.length === 0 ||
    !Array.isArray(raw.proofRequests)
  ) {
    throw new Error('Malformed ZK bundle token payload.');
  }
  if (raw.expiresAt < Date.now()) {
    throw new Error('ZK bundle expired. Re-issue your request to generate a fresh atomic bundle.');
  }

  const normalizedExpected = expectedCallerKeys
    .map((k) => String(k || '').trim().toLowerCase())
    .filter(Boolean);
  if (
    normalizedExpected.length > 0 &&
    !normalizedExpected.includes(String(raw.sub || '').trim().toLowerCase())
  ) {
    throw new Error('Forbidden: this ZK bundle belongs to a different authenticated user.');
  }

  pruneRedeemedBundles();
  if (redeemedBundles.has(raw.bundleId)) {
    throw new Error('ZK_BUNDLE_ALREADY_REDEEMED: This atomic ZK bundle has already been executed.');
  }

  return raw;
}

export function markZkBundleRedeemed(bundleId: string, expiresAt: number): void {
  pruneRedeemedBundles();
  redeemedBundles.set(bundleId, expiresAt);
}
