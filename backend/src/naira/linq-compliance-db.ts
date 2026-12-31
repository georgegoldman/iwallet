import crypto from 'node:crypto';
import type { Request } from 'express';
import { sb } from '../supabase.js';
import { readEnv } from '../utils/constants.js';

export type LinqComplianceFlow =
  | 'naira_kyc'
  | 'naira_onramp'
  | 'naira_offramp'
  | 'public_pay'
  | 'ai_tool'
  | 'webhook'
  | 'naira_app';

export interface LinqAuditContext {
  ownerGmail?: string | null;
  ownerAddress?: string | null;
  ownerIdentityId?: string | null;
  sourceFlow?: LinqComplianceFlow;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface LinqKycCustomerRow {
  customer_ref: string;
  first_name: string;
  last_name: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  nin_masked: string | null;
  nin_last4: string | null;
  nin_sha256: string | null;
  kyc_provider: string;
  kyc_status: string;
  verified: boolean;
  verified_at: string | null;
  owner_gmail: string | null;
  owner_address: string | null;
  owner_identity_id: string | null;
  source_flow: string;
  ip_address: string | null;
  user_agent: string | null;
  alias_keys: string[];
  raw_kyc_meta: Record<string, any>;
  created_at: string;
  updated_at: string;
}

export interface LinqMoneyMovementRow {
  order_id: string;
  direction: 'ONRAMP' | 'OFFRAMP';
  customer_ref: string;
  kyc_full_name: string | null;
  kyc_email: string | null;
  kyc_phone: string | null;
  kyc_nin_last4: string | null;
  kyc_nin_sha256: string | null;
  owner_gmail: string | null;
  owner_address: string | null;
  owner_identity_id: string | null;
  invoice_id: string | null;
  invoice_code: string | null;
  recipient_handle: string | null;
  source_rail: string;
  source_identifier: string | null;
  destination_rail: string;
  destination_identifier: string | null;
  chain: string;
  asset_symbol: string;
  amount_crypto: number;
  amount_ngn: number;
  amount_usd_est: number | null;
  exchange_rate_ngn: number;
  provider_fee_ngn: number;
  platform_fee_usd: number;
  platform_fee_ngn: number;
  bank_code: string | null;
  bank_name: string | null;
  bank_account_number: string | null;
  bank_account_name: string | null;
  wallet_address: string | null;
  refund_address: string | null;
  tx_hash: string | null;
  payout_ref: string | null;
  status: string;
  completed: boolean;
  failed: boolean;
  source_flow: string;
  ip_address: string | null;
  user_agent: string | null;
  metadata_json: Record<string, any>;
  created_at: string;
  updated_at: string;
}

export interface UpsertLinqKycCustomerInput extends LinqAuditContext {
  customerRef: string;
  firstName?: string | null;
  lastName?: string | null;
  fullName?: string | null;
  email?: string | null;
  phone?: string | null;
  /** Raw 11-digit NIN — immediately converted to masked + last4 + keyed HMAC-SHA256 and never stored in plaintext. */
  nin?: string | null;
  kycProvider?: string | null;
  kycStatus?: string | null;
  verified?: boolean;
  verifiedAt?: string | null;
  aliasKeys?: string[];
  rawKycMeta?: Record<string, any> | null;
}

export interface UpsertLinqMoneyMovementInput extends LinqAuditContext {
  orderId: string;
  direction: 'ONRAMP' | 'OFFRAMP';
  customerRef: string;
  invoiceId?: string | null;
  invoiceCode?: string | null;
  recipientHandle?: string | null;
  sourceRail: string;
  sourceIdentifier?: string | null;
  destinationRail: string;
  destinationIdentifier?: string | null;
  chain: string;
  assetSymbol: string;
  amountCrypto?: number | null;
  amountNgn?: number | null;
  amountUsdEst?: number | null;
  exchangeRateNgn?: number | null;
  providerFeeNgn?: number | null;
  platformFeeUsd?: number | null;
  platformFeeNgn?: number | null;
  bankCode?: string | null;
  bankName?: string | null;
  bankAccountNumber?: string | null;
  bankAccountName?: string | null;
  walletAddress?: string | null;
  refundAddress?: string | null;
  txHash?: string | null;
  payoutRef?: string | null;
  status: string;
  completed?: boolean;
  failed?: boolean;
  metadata?: Record<string, any> | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

/**
 * Extracts client IP + User-Agent from an Express request for Linq KYC/AML audit logs.
 */
export function extractLinqClientAuditFromRequest(
  req?: Pick<Request, 'headers' | 'ip'> | null
): { ipAddress: string | null; userAgent: string | null } {
  if (!req) return { ipAddress: null, userAgent: null };
  const cfIp =
    typeof req.headers?.['cf-connecting-ip'] === 'string'
      ? req.headers['cf-connecting-ip'].trim()
      : '';
  const xff =
    typeof req.headers?.['x-forwarded-for'] === 'string'
      ? req.headers['x-forwarded-for'].split(',')[0]?.trim() || ''
      : '';
  const rawIp = cfIp || xff || String(req.ip || '').trim();
  const ipAddress = rawIp ? rawIp.slice(0, 96) : null;
  const rawUa =
    typeof req.headers?.['user-agent'] === 'string' ? req.headers['user-agent'].trim() : '';
  const userAgent = rawUa ? rawUa.slice(0, 280) : null;
  return { ipAddress, userAgent };
}

/**
 * Protects a Nigerian 11-digit NIN for AML compliance storage:
 * - `ninMasked`: e.g. `*******8901` (human-readable audit preview)
 * - `ninLast4`: `8901` (quick support/compliance lookup)
 * - `ninSha256`: deterministic HMAC-SHA256 keyed by `SESSION_SECRET` (detects duplicate NINs
 *   across multiple emails/accounts to prevent smurfing without ever storing plaintext NIN).
 */
export function protectLinqNinForCompliance(rawNin?: string | null): {
  ninMasked: string | null;
  ninLast4: string | null;
  ninSha256: string | null;
} {
  const digits = String(rawNin || '').replace(/\D+/g, '');
  if (!/^\d{11}$/.test(digits)) {
    return { ninMasked: null, ninLast4: null, ninSha256: null };
  }
  const ninLast4 = digits.slice(-4);
  const ninMasked = `${'*'.repeat(digits.length - 4)}${ninLast4}`;
  const hmacKey =
    readEnv('LINQ_COMPLIANCE_HMAC_SECRET') ||
    readEnv('SESSION_SECRET') ||
    'iwallet-linq-compliance-v1';
  const ninSha256 = crypto
    .createHmac('sha256', hmacKey)
    .update(`nin:${digits}`)
    .digest('hex');
  return { ninMasked, ninLast4, ninSha256 };
}

function sanitizeKycMeta(raw?: Record<string, any> | null): Record<string, any> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (/nin|bvn|password|secret|token|private/i.test(k)) continue;
    if (v === undefined) continue;
    if (typeof v === 'string' && /^\d{11}$/.test(v.trim())) continue;
    out[k] = v;
  }
  return out;
}

function pickNonEmpty(next?: string | null, prev?: string | null): string | null {
  const clean = String(next ?? '').trim();
  if (clean) return clean;
  const old = String(prev ?? '').trim();
  return old || null;
}

function mergeStringArrays(a?: unknown, b?: unknown): string[] {
  const set = new Set<string>();
  for (const list of [a, b]) {
    if (Array.isArray(list)) {
      for (const item of list) {
        const s = String(item || '').trim().toLowerCase();
        if (s) set.add(s);
      }
    }
  }
  return [...set];
}

export async function getLinqKycCustomerByRef(
  customerRef: string
): Promise<LinqKycCustomerRow | null> {
  const cleanRef = String(customerRef || '').trim();
  if (!cleanRef) return null;
  try {
    const res = await sb
      .from('linq_kyc_customers')
      .select('*')
      .eq('customer_ref', cleanRef)
      .maybeSingle();
    if (res.error || !res.data) return null;
    return res.data as LinqKycCustomerRow;
  } catch {
    return null;
  }
}

export async function listAllLinqKycCustomers(limit = 500): Promise<LinqKycCustomerRow[]> {
  try {
    const res = await sb
      .from('linq_kyc_customers')
      .select('*')
      .order('updated_at', { ascending: false })
      .limit(Math.max(1, Math.min(2000, Math.trunc(limit))));
    if (res.error || !Array.isArray(res.data)) return [];
    return res.data as LinqKycCustomerRow[];
  } catch {
    return [];
  }
}

export async function upsertLinqKycCustomer(
  input: UpsertLinqKycCustomerInput
): Promise<LinqKycCustomerRow | null> {
  const customerRef = String(input.customerRef || '').trim();
  if (!customerRef) return null;

  const nowIso = new Date().toISOString();
  const existing = await getLinqKycCustomerByRef(customerRef);
  const protectedNin = protectLinqNinForCompliance(input.nin);

  const firstName = pickNonEmpty(input.firstName, existing?.first_name) || '';
  const lastName = pickNonEmpty(input.lastName, existing?.last_name) || '';
  const computedFullName =
    pickNonEmpty(input.fullName, `${firstName} ${lastName}`.trim()) ||
    existing?.full_name ||
    '';

  const verified = Boolean(input.verified || existing?.verified);
  const kycStatus = verified
    ? 'verified'
    : String(input.kycStatus || existing?.kyc_status || 'pending')
        .trim()
        .toLowerCase();
  const verifiedAt = verified
    ? input.verifiedAt || existing?.verified_at || nowIso
    : existing?.verified_at || null;

  const row: LinqKycCustomerRow = {
    customer_ref: customerRef,
    first_name: firstName,
    last_name: lastName,
    full_name: computedFullName,
    email: pickNonEmpty(input.email?.toLowerCase(), existing?.email),
    phone: pickNonEmpty(input.phone, existing?.phone),
    nin_masked: protectedNin.ninMasked || existing?.nin_masked || null,
    nin_last4: protectedNin.ninLast4 || existing?.nin_last4 || null,
    nin_sha256: protectedNin.ninSha256 || existing?.nin_sha256 || null,
    kyc_provider: pickNonEmpty(input.kycProvider, existing?.kyc_provider) || 'linq_smile_id',
    kyc_status: kycStatus,
    verified,
    verified_at: verifiedAt,
    owner_gmail: pickNonEmpty(input.ownerGmail?.toLowerCase(), existing?.owner_gmail),
    owner_address: pickNonEmpty(input.ownerAddress, existing?.owner_address),
    owner_identity_id: pickNonEmpty(input.ownerIdentityId, existing?.owner_identity_id),
    source_flow: pickNonEmpty(input.sourceFlow, existing?.source_flow) || 'naira_app',
    ip_address: pickNonEmpty(input.ipAddress, existing?.ip_address),
    user_agent: pickNonEmpty(input.userAgent, existing?.user_agent),
    alias_keys: mergeStringArrays(existing?.alias_keys, input.aliasKeys),
    raw_kyc_meta: {
      ...(existing?.raw_kyc_meta && typeof existing.raw_kyc_meta === 'object'
        ? existing.raw_kyc_meta
        : {}),
      ...sanitizeKycMeta(input.rawKycMeta),
    },
    created_at: existing?.created_at || nowIso,
    updated_at: nowIso,
  };

  try {
    const res = await sb
      .from('linq_kyc_customers')
      .upsert(row, { onConflict: 'customer_ref' });
    if (res.error) {
      console.warn('[LinqComplianceDB] Non-fatal KYC upsert warning:', res.error.message);
      return null;
    }
    return row;
  } catch (err) {
    console.warn(
      '[LinqComplianceDB] Non-fatal KYC upsert exception:',
      err instanceof Error ? err.message : String(err)
    );
    return null;
  }
}

export async function getLinqMoneyMovementByOrderId(
  orderId: string
): Promise<LinqMoneyMovementRow | null> {
  const cleanId = String(orderId || '').trim();
  if (!cleanId) return null;
  try {
    const res = await sb
      .from('linq_money_movements')
      .select('*')
      .eq('order_id', cleanId)
      .maybeSingle();
    if (res.error || !res.data) return null;
    return res.data as LinqMoneyMovementRow;
  } catch {
    return null;
  }
}

export async function upsertLinqMoneyMovement(
  input: UpsertLinqMoneyMovementInput
): Promise<LinqMoneyMovementRow | null> {
  const orderId = String(input.orderId || '').trim();
  const customerRef = String(input.customerRef || '').trim();
  if (!orderId || !customerRef) return null;

  const nowIso = new Date().toISOString();
  const [existing, kyc] = await Promise.all([
    getLinqMoneyMovementByOrderId(orderId),
    getLinqKycCustomerByRef(customerRef),
  ]);

  const toFinite = (val: number | null | undefined, fallback: number): number =>
    typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : fallback;

  const amountCrypto = toFinite(input.amountCrypto, Number(existing?.amount_crypto ?? 0));
  const amountNgn = toFinite(input.amountNgn, Number(existing?.amount_ngn ?? 0));
  const exchangeRateNgn = toFinite(input.exchangeRateNgn, Number(existing?.exchange_rate_ngn ?? 0));
  const amountUsdEst =
    typeof input.amountUsdEst === 'number' && Number.isFinite(input.amountUsdEst) && input.amountUsdEst > 0
      ? Number(input.amountUsdEst.toFixed(4))
      : existing?.amount_usd_est ?? null;

  const row: LinqMoneyMovementRow = {
    order_id: orderId,
    direction: input.direction,
    customer_ref: customerRef,
    kyc_full_name: pickNonEmpty(kyc?.full_name, existing?.kyc_full_name),
    kyc_email: pickNonEmpty(kyc?.email, existing?.kyc_email),
    kyc_phone: pickNonEmpty(kyc?.phone, existing?.kyc_phone),
    kyc_nin_last4: pickNonEmpty(kyc?.nin_last4, existing?.kyc_nin_last4),
    kyc_nin_sha256: pickNonEmpty(kyc?.nin_sha256, existing?.kyc_nin_sha256),
    owner_gmail: pickNonEmpty(
      input.ownerGmail?.toLowerCase(),
      existing?.owner_gmail || kyc?.owner_gmail
    ),
    owner_address: pickNonEmpty(
      input.ownerAddress,
      existing?.owner_address || kyc?.owner_address
    ),
    owner_identity_id: pickNonEmpty(
      input.ownerIdentityId,
      existing?.owner_identity_id || kyc?.owner_identity_id
    ),
    invoice_id: pickNonEmpty(input.invoiceId, existing?.invoice_id),
    invoice_code: pickNonEmpty(input.invoiceCode, existing?.invoice_code),
    recipient_handle: pickNonEmpty(input.recipientHandle, existing?.recipient_handle),
    source_rail: pickNonEmpty(input.sourceRail, existing?.source_rail) || 'unknown',
    source_identifier: pickNonEmpty(input.sourceIdentifier, existing?.source_identifier),
    destination_rail: pickNonEmpty(input.destinationRail, existing?.destination_rail) || 'unknown',
    destination_identifier: pickNonEmpty(
      input.destinationIdentifier,
      existing?.destination_identifier
    ),
    chain: pickNonEmpty(input.chain, existing?.chain) || 'sui',
    asset_symbol: pickNonEmpty(input.assetSymbol, existing?.asset_symbol) || 'USDC',
    amount_crypto: amountCrypto,
    amount_ngn: amountNgn,
    amount_usd_est: amountUsdEst,
    exchange_rate_ngn: exchangeRateNgn,
    provider_fee_ngn: toFinite(input.providerFeeNgn, Number(existing?.provider_fee_ngn ?? 0)),
    platform_fee_usd: toFinite(input.platformFeeUsd, Number(existing?.platform_fee_usd ?? 0)),
    platform_fee_ngn: toFinite(input.platformFeeNgn, Number(existing?.platform_fee_ngn ?? 0)),
    bank_code: pickNonEmpty(input.bankCode, existing?.bank_code),
    bank_name: pickNonEmpty(input.bankName, existing?.bank_name),
    bank_account_number: pickNonEmpty(input.bankAccountNumber, existing?.bank_account_number),
    bank_account_name: pickNonEmpty(input.bankAccountName, existing?.bank_account_name),
    wallet_address: pickNonEmpty(input.walletAddress, existing?.wallet_address),
    refund_address: pickNonEmpty(input.refundAddress, existing?.refund_address),
    tx_hash: pickNonEmpty(input.txHash, existing?.tx_hash),
    payout_ref: pickNonEmpty(input.payoutRef, existing?.payout_ref),
    status: String(input.status || existing?.status || 'initiated').trim(),
    completed: Boolean(input.completed || existing?.completed),
    failed: Boolean(input.failed && !existing?.completed),
    source_flow: pickNonEmpty(input.sourceFlow, existing?.source_flow) || 'naira_app',
    ip_address: pickNonEmpty(input.ipAddress, existing?.ip_address || kyc?.ip_address),
    user_agent: pickNonEmpty(input.userAgent, existing?.user_agent || kyc?.user_agent),
    metadata_json: {
      ...(existing?.metadata_json && typeof existing.metadata_json === 'object'
        ? existing.metadata_json
        : {}),
      ...(input.metadata && typeof input.metadata === 'object' ? input.metadata : {}),
    },
    created_at: existing?.created_at || input.createdAt || nowIso,
    updated_at: input.updatedAt || nowIso,
  };

  try {
    const res = await sb
      .from('linq_money_movements')
      .upsert(row, { onConflict: 'order_id' });
    if (res.error) {
      console.warn('[LinqComplianceDB] Non-fatal movement upsert warning:', res.error.message);
      return null;
    }
    return row;
  } catch (err) {
    console.warn(
      '[LinqComplianceDB] Non-fatal movement upsert exception:',
      err instanceof Error ? err.message : String(err)
    );
    return null;
  }
}
