import crypto from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  getLatestIWalletAgentForUser,
  getProtocolObjectId,
  recordVaultTransaction,
  saveProtocolObjectId,
} from '../db.js';
import {
  buildPlatformFeeReceipt,
  computeGrossRawForExactNet,
  recordPlatformFeeEvent,
  resolveTieredPlatformFee,
} from '../fees/platform-fee.js';
import { isWatcherNotificationExpired } from '../shared/alert-delivery.engine.js';
import { triggerAutoStageVaultIncoming } from '../vault-worker/auto-stage-bus.js';
import {
  VaultEventsGateway,
  type SystemAlertWsPayload,
} from '../vault-worker/vault-events.gateway.js';
import {
  getLinqApiBaseUrl,
  getLinqApiKey,
  getLinqDefaultCurrency,
  getStellarNetwork,
  getSuiNetwork,
} from '../utils/constants.js';
import {
  LinqOnrampService,
  LinqValidationError,
  linqOnrampServiceSingleton,
  validateLinqWalletAddress,
} from './linq-onramp.service.js';
import {
  upsertLinqMoneyMovement,
  type LinqComplianceFlow,
} from './linq-compliance-db.js';

export type LinqOfframpChain = 'sui' | 'stellar';
export type LinqOfframpCoin = 'usdc' | 'xlm';

export interface NigerianBankEntry {
  code: string;
  name: string;
  shortName: string;
}

/** CBN-standard Nigerian commercial & digital banks supported by NIBSS / Linq bank payouts. */
export const NIGERIAN_BANKS: readonly NigerianBankEntry[] = Object.freeze([
  { code: '044', name: 'Access Bank', shortName: 'Access' },
  { code: '058', name: 'Guaranty Trust Bank', shortName: 'GTBank' },
  { code: '033', name: 'United Bank for Africa', shortName: 'UBA' },
  { code: '057', name: 'Zenith Bank', shortName: 'Zenith' },
  { code: '011', name: 'First Bank of Nigeria', shortName: 'First Bank' },
  { code: '100004', name: 'OPay Digital Services', shortName: 'OPay' },
  { code: '100033', name: 'PalmPay', shortName: 'PalmPay' },
  { code: '090267', name: 'Kuda Microfinance Bank', shortName: 'Kuda' },
  { code: '090405', name: 'Moniepoint Microfinance Bank', shortName: 'Moniepoint' },
  { code: '070', name: 'Fidelity Bank', shortName: 'Fidelity' },
  { code: '214', name: 'First City Monument Bank', shortName: 'FCMB' },
  { code: '035', name: 'Wema Bank', shortName: 'Wema' },
  { code: '221', name: 'Stanbic IBTC Bank', shortName: 'Stanbic IBTC' },
  { code: '232', name: 'Sterling Bank', shortName: 'Sterling' },
  { code: '032', name: 'Union Bank of Nigeria', shortName: 'Union Bank' },
  { code: '050', name: 'Ecobank Nigeria', shortName: 'Ecobank' },
  { code: '076', name: 'Polaris Bank', shortName: 'Polaris' },
  { code: '082', name: 'Keystone Bank', shortName: 'Keystone' },
  { code: '215', name: 'Unity Bank', shortName: 'Unity Bank' },
  { code: '101', name: 'Providus Bank', shortName: 'Providus' },
  { code: '102', name: 'Titan Trust Bank', shortName: 'Titan Trust' },
  { code: '00103', name: 'Globus Bank', shortName: 'Globus' },
  { code: '301', name: 'Jaiz Bank', shortName: 'Jaiz Bank' },
  { code: '566', name: 'VFD Microfinance Bank', shortName: 'VFD' },
  { code: '565', name: 'Carbon', shortName: 'Carbon' },
  { code: '51318', name: 'FairMoney Microfinance Bank', shortName: 'FairMoney' },
  { code: '100', name: 'SunTrust Bank', shortName: 'SunTrust' },
  { code: '030', name: 'Heritage Bank', shortName: 'Heritage' },
]);

export interface LinqOfframpPlatformFee {
  enabled: boolean;
  tierId: string;
  ratePct: number;
  rateBps: number;
  notionalUsd: number;
  feeAsset: number;
  feeUsd: number;
  feeNgn: number;
  treasuryAddress: string | null;
}

export interface LinqOfframpQuote {
  chain: LinqOfframpChain;
  coin: LinqOfframpCoin;
  receiveSymbol: 'USDC' | 'XLM';
  currency: 'NGN';
  amountNGN: number;
  estimatedCryptoAmount: number;
  rateNgnPerAsset: number;
  ngnPerUsd: number;
  xlmUsdPrice?: number;
  platformFee: LinqOfframpPlatformFee;
  fetchedAt: string;
}

export interface CreateLinqB2BOfframpParams {
  customerRef: string;
  amountNGN: number;
  chain: LinqOfframpChain;
  coin: LinqOfframpCoin;
  bankAccount: string;
  bankCode: string;
  bankName: string;
  accountName?: string;
  refundAddress: string;
  currency?: 'NGN';
  idempotencyKey?: string;
  allowDuplicate?: boolean;
  ownerGmail?: string | null;
  ownerName?: string | null;
  ownerAddress?: string | null;
  ownerIdentityId?: string | null;
  sourceFlow?: LinqComplianceFlow;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface LinqB2BOfframpOrder {
  id: string;
  customerRef: string;
  chain: LinqOfframpChain;
  coin: LinqOfframpCoin;
  /** Empty string "" for native XLM, "USDC:GA5ZSE..." for Stellar USDC, or Move CoinType for Sui USDC. */
  coinType: string;
  walletAddress: string;
  amountStableCoin: number;
  amountNGN: number;
  rate: number;
  currency: 'NGN';
  bankAccount: string;
  bankCode: string;
  bankName: string;
  accountName: string;
  refundAddress: string;
  idempotencyKey: string;
  /** SEP-7 payment URI for Stellar deposits (omits asset_code/asset_issuer for native XLM per Linq spec). */
  sep7Uri?: string | null;
  /** Exact gross vault pull amount (including on-chain progressive fee) so Linq receives exact `amountStableCoin` net. */
  grossVaultAmount?: number;
  grossVaultAmountRaw?: string;
  platformFee?: LinqOfframpPlatformFee;
  platformFeeRecorded?: boolean;
  treasuryNotificationSent?: boolean;
  settledNotificationSent?: boolean;
  failureNotificationSent?: boolean;
  ownerGmail?: string | null;
  ownerAddress?: string | null;
  ownerIdentityId?: string | null;
  status: string;
  terminal: boolean;
  completed: boolean;
  failed: boolean;
  depositTxHash?: string | null;
  payoutRef?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LinqOfframpStatusResult {
  id: string;
  status: string;
  terminal: boolean;
  completed: boolean;
  failed: boolean;
  amountNGN: number;
  amountStableCoin: number;
  walletAddress: string;
  chain: LinqOfframpChain;
  coin: LinqOfframpCoin;
  bankName: string;
  bankAccount: string;
  accountName: string;
  depositTxHash?: string | null;
  payoutRef?: string | null;
}

export interface LinqOfframpServiceDeps {
  fetchFn?: typeof fetch;
  getBaseUrl?: () => string;
  getApiKey?: () => string;
  onrampService?: Pick<LinqOnrampService, 'getOnrampRate'>;
  disablePersistence?: boolean;
}

const OFFRAMP_ORDERS_DB_KEY = 'linq_b2b_offramp_orders_v1';
const MAX_STORED_OFFRAMP_ORDERS = 500;
const OFFRAMP_COMPLETED_STATUSES = new Set([
  'completed',
  'settled in treasury',
  'settled',
  'paid',
  'payout completed',
  'success',
]);
const OFFRAMP_TERMINAL_STATUSES = new Set([
  ...OFFRAMP_COMPLETED_STATUSES,
  'failed',
  'expired',
  'refunded',
  'crypto refunded',
  'cancelled',
]);
const OFFRAMP_FAILED_STATUSES = new Set([
  'failed',
  'expired',
  'refunded',
  'crypto refunded',
  'cancelled',
]);

export function normalizeOfframpPair(
  rawChain: string,
  rawCoin: string
): { chain: LinqOfframpChain; coin: LinqOfframpCoin } {
  const ch = String(rawChain || '').trim().toLowerCase();
  const c = String(rawCoin || '').trim().toLowerCase();
  const chain: LinqOfframpChain = ch === 'stellar' || ch === 'xlm' ? 'stellar' : 'sui';
  if (chain === 'sui') {
    if (c && c !== 'usdc' && c !== 'sui_usdc') {
      throw new LinqValidationError(
        'unsupported_chain',
        `Sui offramp currently supports USDC only (got "${rawCoin}"). Choose Stellar for native XLM or USDC.`
      );
    }
    return { chain: 'sui', coin: 'usdc' };
  }
  const coin: LinqOfframpCoin = c === 'xlm' || c === 'native_xlm' || c === 'lumens' ? 'xlm' : 'usdc';
  return { chain: 'stellar', coin };
}

export function classifyOfframpStatus(rawStatus: string): {
  status: string;
  terminal: boolean;
  completed: boolean;
  failed: boolean;
} {
  const status = String(rawStatus || '').trim().toLowerCase();
  const completed =
    OFFRAMP_COMPLETED_STATUSES.has(status) ||
    /\bsettled\s+in\s+treasury\b/i.test(status);
  const failed =
    !completed &&
    (OFFRAMP_FAILED_STATUSES.has(status) ||
      /\b(?:timeout|timed\s*out|expired|refunded|refund|failed|cancelled|canceled|rejected)\b/i.test(
        status
      ));
  const terminal = completed || failed || OFFRAMP_TERMINAL_STATUSES.has(status);
  return {
    status: status || 'initiated',
    terminal,
    completed,
    failed,
  };
}

/**
 * Builds a SEP-7 Stellar payment URI strictly per Linq's XLM vs USDC spec:
 * - Native XLM (`coin === 'xlm'`): OMITS `asset_code` and `asset_issuer` completely.
 * - Stellar USDC (`coin === 'usdc'`): Includes `asset_code=USDC` and `asset_issuer` parsed from `coinType`.
 */
export function buildStellarOfframpSep7Uri(params: {
  walletAddress: string;
  amount: number;
  coin: LinqOfframpCoin;
  coinType?: string | null;
}): string {
  const dest = encodeURIComponent(params.walletAddress);
  const amt = encodeURIComponent(String(params.amount));
  if (params.coin === 'xlm') {
    return `web+stellar:pay?destination=${dest}&amount=${amt}`;
  }
  const parts = String(params.coinType || '').split(':');
  const code = encodeURIComponent(parts[0] || 'USDC');
  const issuer = parts[1] ? `&asset_issuer=${encodeURIComponent(parts[1])}` : '';
  return `web+stellar:pay?destination=${dest}&amount=${amt}&asset_code=${code}${issuer}`;
}

export function computeOfframpPlatformFee(params: {
  chain: LinqOfframpChain;
  coin: LinqOfframpCoin;
  amountStableCoin: number;
  amountNGN: number;
  ngnPerUsd: number;
}): LinqOfframpPlatformFee {
  const amtCrypto =
    Number.isFinite(params.amountStableCoin) && params.amountStableCoin > 0
      ? params.amountStableCoin
      : 0;
  const amtNgn = Number.isFinite(params.amountNGN) && params.amountNGN > 0 ? params.amountNGN : 0;
  const notionalUsd =
    params.coin === 'usdc'
      ? Number(amtCrypto.toFixed(6))
      : params.ngnPerUsd > 0
        ? Number((amtNgn / params.ngnPerUsd).toFixed(6))
        : 0;

  const resolved = resolveTieredPlatformFee({
    notionalUsd,
    service: 'naira_offramp',
  });
  const receipt = buildPlatformFeeReceipt({
    chain: params.chain,
    environment: params.chain === 'sui' ? getSuiNetwork() : getStellarNetwork(),
    service: 'naira_offramp',
    asset: params.coin === 'xlm' ? 'XLM' : 'USDC',
    decimals: params.coin === 'xlm' ? 7 : 6,
    grossAmount: amtCrypto,
    notionalUsd,
    collectedOnChain: false,
  });

  const feeUsd = resolved.enabled && resolved.feeUsd !== null ? resolved.feeUsd : 0;
  const feeNgn =
    resolved.enabled && amtNgn > 0
      ? Number(((amtNgn * resolved.effectiveRatePct) / 100).toFixed(2))
      : 0;

  return {
    enabled: resolved.enabled,
    tierId: resolved.tierId,
    ratePct: resolved.effectiveRatePct,
    rateBps: resolved.effectiveRateBps,
    notionalUsd,
    feeAsset: resolved.enabled ? receipt.feeAmount : 0,
    feeUsd,
    feeNgn,
    treasuryAddress: receipt.treasuryAddress,
  };
}

export function resolveBankNameByCode(code: string, fallbackName?: string): string {
  const cleanCode = String(code || '').trim();
  const hit = NIGERIAN_BANKS.find((b) => b.code === cleanCode);
  return hit?.name || String(fallbackName || '').trim() || `Bank (${cleanCode})`;
}

/**
 * Resolves the Nigerian bank account holder name automatically without prompting the user:
 * 1. Explicit accountName if supplied (e.g. paying a third party)
 * 2. Prior offramp order for the exact same (bankCode, bankAccount)
 * 3. Verified Linq KYC legal name (firstName + lastName)
 * 4. Authenticated user profile name (Google / Email / DB UserRecord)
 * 5. Clean title-cased fallback from handle or email prefix
 */
export async function resolveOfframpAccountName(params: {
  explicitAccountName?: string | null;
  customerRef: string;
  bankCode?: string | null;
  bankAccount?: string | null;
  ownerGmail?: string | null;
  ownerName?: string | null;
  ownerHandle?: string | null;
  priorOrders?: ReadonlyArray<LinqB2BOfframpOrder>;
}): Promise<string> {
  const explicit = String(params.explicitAccountName || '').replace(/\s+/g, ' ').trim();
  if (explicit && !/^(?:unknown|none|n\/a|auto|default|self|me|my\s+name)$/i.test(explicit)) {
    return explicit;
  }

  const cleanAcct = String(params.bankAccount || '').replace(/\D+/g, '');
  if (cleanAcct && Array.isArray(params.priorOrders)) {
    const exactPrior = params.priorOrders.find(
      (o) =>
        o.bankAccount === cleanAcct &&
        (!params.bankCode || o.bankCode === params.bankCode) &&
        Boolean(o.accountName && o.accountName.trim())
    );
    if (exactPrior?.accountName) return exactPrior.accountName.trim();
  }

  const verifiedKycName = await linqOnrampServiceSingleton
    .getVerifiedCustomerName(params.customerRef, params.ownerGmail)
    .catch(() => null);
  if (verifiedKycName) return verifiedKycName;

  const sessionName = String(params.ownerName || '').replace(/\s+/g, ' ').trim();
  if (sessionName) return sessionName;

  if (params.ownerGmail) {
    const rec = await getLatestIWalletAgentForUser(params.ownerGmail).catch(() => null);
    const dbName = String(
      (rec as any)?.google_name ||
        (rec as any)?.display_name ||
        rec?.agent_call_name ||
        rec?.agent_name ||
        ''
    )
      .replace(/\s+/g, ' ')
      .trim();
    if (dbName) return dbName;
  }

  const handleSeed = String(params.ownerHandle || '')
    .replace(/\.iwallet\.sui$/i, '')
    .replace(/^@+/, '')
    .trim();
  const emailSeed = String(params.ownerGmail || '')
    .split('@')[0]
    ?.replace(/[._-]+/g, ' ')
    .trim();
  const rawSeed = handleSeed || emailSeed || 'iWallet User';
  return rawSeed
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

@Injectable()
export class LinqOfframpService {
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrlFn: () => string;
  private readonly apiKeyFn: () => string;
  private readonly onrampSvc: Pick<LinqOnrampService, 'getOnrampRate'>;
  private readonly disablePersistence: boolean;
  private vaultGateway?: VaultEventsGateway;
  private readonly ordersById = new Map<string, LinqB2BOfframpOrder>();
  private readonly activePollTimers = new Map<string, ReturnType<typeof setInterval>>();
  private hydrated = false;

  constructor(
    @Optional() @Inject('LINQ_OFFRAMP_DEPS') deps: LinqOfframpServiceDeps = {},
    @Optional() vaultGateway?: VaultEventsGateway
  ) {
    this.fetchImpl = deps.fetchFn ?? fetch;
    this.baseUrlFn = deps.getBaseUrl ?? getLinqApiBaseUrl;
    this.apiKeyFn = deps.getApiKey ?? getLinqApiKey;
    this.onrampSvc = deps.onrampService ?? linqOnrampServiceSingleton;
    this.disablePersistence = Boolean(deps.disablePersistence);
    this.vaultGateway = vaultGateway;
  }

  attachVaultGateway(gw?: VaultEventsGateway): void {
    if (gw) this.vaultGateway = gw;
  }

  isConfigured(): boolean {
    return Boolean(this.apiKeyFn().trim());
  }

  listNigerianBanks(): readonly NigerianBankEntry[] {
    return NIGERIAN_BANKS;
  }

  private requireApiKey(): string {
    const key = this.apiKeyFn().trim();
    if (!key) {
      throw new LinqValidationError(
        'linq_not_configured',
        'LINQ_API_KEY is not configured in backend/.env yet.',
        503
      );
    }
    return key;
  }

  /**
   * Always merges fresh persisted offramp orders from storage so orders created inside
   * isolated MCP tool subprocesses (`naira_offramp_create`) are immediately visible to the
   * main NestJS API (`naira_offramp_status`, `/api/naira/offramp/*`, and background pollers).
   */
  private async ensureHydrated(): Promise<void> {
    if (this.disablePersistence) {
      this.hydrated = true;
      return;
    }
    this.hydrated = true;
    try {
      const raw = await getProtocolObjectId(OFFRAMP_ORDERS_DB_KEY, '');
      if (!raw) return;
      const parsed = JSON.parse(raw) as LinqB2BOfframpOrder[];
      if (Array.isArray(parsed)) {
        const nowMs = Date.now();
        let upgradedAny = false;
        for (const item of parsed) {
          if (!item?.id) continue;
          const reclass = classifyOfframpStatus(item.status || '');
          if (reclass.completed && !item.completed) {
            item.completed = true;
            item.terminal = true;
            item.failed = false;
            upgradedAny = true;
          }
          const existing = this.ordersById.get(item.id);
          if (!existing) {
            this.ordersById.set(item.id, item);
          } else {
            const itemUpdated = item.updatedAt || '';
            const existingUpdated = existing.updatedAt || '';
            const winner =
              itemUpdated > existingUpdated || (item.terminal && !existing.terminal)
                ? {
                    ...existing,
                    ...item,
                    depositTxHash: item.depositTxHash || existing.depositTxHash || null,
                    settledNotificationSent: Boolean(
                      item.settledNotificationSent || existing.settledNotificationSent
                    ),
                    failureNotificationSent: Boolean(
                      item.failureNotificationSent || existing.failureNotificationSent
                    ),
                    treasuryNotificationSent: Boolean(
                      item.treasuryNotificationSent || existing.treasuryNotificationSent
                    ),
                  }
                : {
                    ...item,
                    ...existing,
                    depositTxHash: existing.depositTxHash || item.depositTxHash || null,
                    settledNotificationSent: Boolean(
                      existing.settledNotificationSent || item.settledNotificationSent
                    ),
                    failureNotificationSent: Boolean(
                      existing.failureNotificationSent || item.failureNotificationSent
                    ),
                    treasuryNotificationSent: Boolean(
                      existing.treasuryNotificationSent || item.treasuryNotificationSent
                    ),
                  };
            this.ordersById.set(item.id, winner);
          }
          const current = this.ordersById.get(item.id)!;
          const ageMs = nowMs - Date.parse(current.createdAt || '');
          if (!current.terminal && Number.isFinite(ageMs) && ageMs >= 0 && ageMs < 2 * 60 * 60_000) {
            this.scheduleBackgroundOrderPoll(current.id);
          }
        }
        if (upgradedAny) {
          void this.persist();
        }
      }
    } catch {
      // Non-fatal on cold DB
    }
  }

  private async persist(): Promise<void> {
    if (this.disablePersistence) return;
    const all = [...this.ordersById.values()]
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
      .slice(0, MAX_STORED_OFFRAMP_ORDERS);
    try {
      await saveProtocolObjectId(
        OFFRAMP_ORDERS_DB_KEY,
        JSON.stringify(all),
        'Persisted Linq B2B Naira offramp orders'
      );
    } catch {
      // Non-fatal
    }
  }

  /**
   * Checks Stellar USDC trustline via `GET /b2b/stellar/trustline?address=...`.
   * Per Linq spec: ONLY called for `chain === 'stellar' && coin === 'usdc'`.
   * Native XLM orders skip this check completely.
   */
  async checkStellarUsdcTrustline(refundAddress: string): Promise<{ checked: boolean; hasTrustline: boolean }> {
    const apiKey = this.requireApiKey();
    const qs = new URLSearchParams({ address: refundAddress });
    try {
      const res = await this.fetchImpl(`${this.baseUrlFn()}/b2b/stellar/trustline?${qs.toString()}`, {
        method: 'GET',
        headers: { 'X-API-Key': apiKey, Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        return { checked: false, hasTrustline: true };
      }
      const json = (await res.json().catch(() => null)) as Record<string, any> | null;
      const hasTrustline = Boolean(
        json?.hasTrustline ?? json?.has_trustline ?? json?.valid ?? json?.ok ?? true
      );
      return { checked: true, hasTrustline };
    } catch {
      return { checked: false, hasTrustline: true };
    }
  }

  /** Estimates live NGN -> crypto deposit amount & progressive iWallet fee before locking an offramp order. */
  async getOfframpQuote(params: {
    chain: string;
    coin: string;
    amountNGN: number;
  }): Promise<LinqOfframpQuote> {
    const { chain, coin } = normalizeOfframpPair(params.chain, params.coin);
    const amountNGN = Number(params.amountNGN);
    if (!Number.isFinite(amountNGN) || amountNGN <= 0) {
      throw new LinqValidationError('invalid_amount', 'amountNGN must be a positive Naira amount.');
    }

    const linqAsset = chain === 'sui' ? 'sui' : coin === 'xlm' ? 'xlm' : 'stellar';
    const rateQuote = await this.onrampSvc.getOnrampRate(linqAsset);
    const estimatedCryptoAmount = Number(
      (amountNGN / rateQuote.rateNgnPerAsset).toFixed(coin === 'xlm' ? 4 : 6)
    );
    const platformFee = computeOfframpPlatformFee({
      chain,
      coin,
      amountStableCoin: estimatedCryptoAmount,
      amountNGN,
      ngnPerUsd: rateQuote.ngnPerUsd,
    });

    return {
      chain,
      coin,
      receiveSymbol: coin === 'xlm' ? 'XLM' : 'USDC',
      currency: 'NGN',
      amountNGN,
      estimatedCryptoAmount,
      rateNgnPerAsset: rateQuote.rateNgnPerAsset,
      ngnPerUsd: rateQuote.ngnPerUsd,
      ...(rateQuote.xlmUsdPrice !== undefined ? { xlmUsdPrice: rateQuote.xlmUsdPrice } : {}),
      platformFee,
      fetchedAt: new Date().toISOString(),
    };
  }

  /** Creates a live Linq B2B Offramp order (`POST /b2b/offramp`) paying out NGN to a Nigerian bank account. */
  async createB2BOfframpOrder(params: CreateLinqB2BOfframpParams): Promise<LinqB2BOfframpOrder> {
    const customerRef = String(params.customerRef || '').trim();
    if (!customerRef) {
      throw new LinqValidationError('missing_customer_ref', 'customerRef is required.');
    }

    const { chain, coin } = normalizeOfframpPair(params.chain, params.coin);
    const amountNGN = Number(Number(params.amountNGN).toFixed(2));
    if (!Number.isFinite(amountNGN) || amountNGN < 500) {
      throw new LinqValidationError(
        'invalid_amount',
        'Please enter a cash-out amount of at least ₦500.'
      );
    }

    const bankAccount = String(params.bankAccount || '').replace(/\D+/g, '');
    if (!/^\d{10}$/.test(bankAccount)) {
      throw new LinqValidationError(
        'invalid_amount',
        'Enter a valid 10-digit Nigerian NUBAN bank account number.'
      );
    }
    const bankCode = String(params.bankCode || '').trim();
    if (!bankCode) {
      throw new LinqValidationError('invalid_amount', 'Please select your Nigerian bank.');
    }
    const bankName = resolveBankNameByCode(bankCode, params.bankName);
    await this.ensureHydrated();
    const priorForCustomer = [...this.ordersById.values()].filter(
      (o) => o.customerRef === customerRef
    );

    // Duplicate-order protection: prevent accidental double cash-outs when an identical
    // non-terminal order for the same bank account & amount was just created or funded.
    if (!params.allowDuplicate && !String(params.idempotencyKey || '').trim()) {
      const recentMatch = this.findRecentMatchingActiveOrderSync({
        customerRef,
        bankCode,
        bankAccount,
        amountNGN,
        maxAgeMs: 10 * 60_000,
      });
      if (recentMatch) {
        const ageMs = Date.now() - Date.parse(recentMatch.createdAt || '');
        const alreadyFunded =
          Boolean(recentMatch.depositTxHash) || recentMatch.status !== 'initiated';
        if (alreadyFunded && ageMs < 3 * 60_000) {
          throw new LinqValidationError(
            'duplicate_offramp_in_progress',
            `A cash-out of ₦${recentMatch.amountNGN.toLocaleString('en-NG')} to ${recentMatch.bankName} (${recentMatch.bankAccount}) is already in progress (status: ${recentMatch.status}, order ${recentMatch.id.slice(0, 8)}). Wait for it to settle before sending another identical payout.`,
            409
          );
        }
        if (
          !alreadyFunded &&
          ageMs < 2 * 60_000 &&
          recentMatch.chain === chain &&
          recentMatch.coin === coin
        ) {
          if (!this.disablePersistence) {
            this.scheduleBackgroundOrderPoll(recentMatch.id);
          }
          return recentMatch;
        }
      }
    }

    const accountName = await resolveOfframpAccountName({
      explicitAccountName: params.accountName,
      customerRef,
      bankCode,
      bankAccount,
      ownerGmail: params.ownerGmail,
      ownerName: params.ownerName,
      priorOrders: priorForCustomer,
    });

    const linqAsset = chain === 'sui' ? 'sui' : coin === 'xlm' ? 'xlm' : 'stellar';
    const refundAddress = validateLinqWalletAddress(linqAsset, params.refundAddress);

    // Per Linq spec: Stellar USDC requires refundAddress trustline verification; XLM skips it completely.
    if (chain === 'stellar' && coin === 'usdc') {
      const tl = await this.checkStellarUsdcTrustline(refundAddress);
      if (tl.checked && !tl.hasTrustline) {
        throw new LinqValidationError(
          'invalid_wallet_address',
          'Your Stellar refund address does not have a USDC trustline yet. Choose native XLM (no trustline required) or activate Stellar USDC first.'
        );
      }
    }

    const apiKey = this.requireApiKey();
    const idempotencyKey =
      String(params.idempotencyKey || '').trim() ||
      `iw_off_${chain}_${coin}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

    const payload = {
      amountNGN,
      chain,
      coin,
      bankAccount,
      bankCode,
      bankName,
      accountName,
      currency: params.currency || getLinqDefaultCurrency() || 'NGN',
      refundAddress,
      customerRef,
      idempotencyKey,
    };

    const res = await this.fetchImpl(`${this.baseUrlFn()}/b2b/offramp`, {
      method: 'POST',
      headers: {
        'X-API-Key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20_000),
    });

    const json = (await res.json().catch(() => null)) as Record<string, any> | null;
    const orderId = String(json?.id || json?.orderId || '').trim();
    if (!res.ok || !orderId) {
      const code = String(json?.code || '');
      const msg = String(json?.message || json?.error || `Linq offramp failed (${res.status})`);
      if (
        code === 'customer_not_found' ||
        code === 'kyc_required' ||
        /unknown\s+customerref|create\s+the\s+customer\s+first|b2b\/customers|verify.*nin|kyc\s+(?:is\s+)?required|not\s+verified/i.test(
          msg
        )
      ) {
        throw new LinqValidationError(
          'kyc_required',
          'One-time Nigerian NIN verification is required by Linq before cashing out to a Nigerian bank account.',
          428
        );
      }
      throw new Error(msg);
    }

    const walletAddress = String(json?.walletAddress || '').trim();
    // Per Linq spec: coinType is "" (empty string) for native XLM — never treat empty coinType as an error!
    const coinType = coin === 'xlm' ? '' : String(json?.coinType || '');
    const amountStableCoin = Number(json?.amountStableCoin ?? json?.amountCrypto ?? 0);
    const returnedAmountNgn = Number(json?.amountNGN ?? json?.amountNgn ?? amountNGN);
    const rate = Number(json?.rate ?? (amountStableCoin > 0 ? returnedAmountNgn / amountStableCoin : 0));

    let ngnPerUsd = coin === 'usdc' && rate > 0 ? rate : 1525;
    if (coin === 'xlm') {
      try {
        const q = await this.onrampSvc.getOnrampRate('sui');
        if (q.ngnPerUsd > 100) ngnPerUsd = q.ngnPerUsd;
      } catch {
        // fallback ok
      }
    }

    const platformFee = computeOfframpPlatformFee({
      chain,
      coin,
      amountStableCoin,
      amountNGN: returnedAmountNgn,
      ngnPerUsd,
    });

    // For Sui USDC, compute exact gross vault withdrawal so after iWallet's on-chain
    // progressive fee split (`appendSuiPlatformFeeSplit`), Linq receives EXACTLY `amountStableCoin` net!
    let grossVaultAmount = amountStableCoin;
    let grossVaultAmountRaw: string | undefined;
    if (chain === 'sui' && amountStableCoin > 0) {
      const targetNetRaw = BigInt(Math.max(1, Math.round(amountStableCoin * 1_000_000)));
      const grossCalc = computeGrossRawForExactNet(targetNetRaw, {
        notionalUsd: amountStableCoin,
        service: 'transfer',
      });
      grossVaultAmountRaw = grossCalc.grossRaw.toString();
      grossVaultAmount = Number((Number(grossCalc.grossRaw) / 1_000_000).toFixed(6));
    }

    const classified = classifyOfframpStatus(String(json?.status || 'initiated'));
    const sep7Uri =
      chain === 'stellar' && walletAddress
        ? buildStellarOfframpSep7Uri({
            walletAddress,
            amount: amountStableCoin,
            coin,
            coinType,
          })
        : null;

    const nowIso = new Date().toISOString();
    const order: LinqB2BOfframpOrder = {
      id: orderId,
      customerRef,
      chain,
      coin,
      coinType,
      walletAddress,
      amountStableCoin,
      grossVaultAmount,
      ...(grossVaultAmountRaw ? { grossVaultAmountRaw } : {}),
      amountNGN: returnedAmountNgn,
      rate,
      currency: 'NGN',
      bankAccount,
      bankCode,
      bankName,
      accountName,
      refundAddress,
      idempotencyKey,
      sep7Uri,
      platformFee,
      ownerGmail: params.ownerGmail ?? null,
      ownerAddress: params.ownerAddress ?? null,
      ownerIdentityId: params.ownerIdentityId ?? null,
      status: classified.status,
      terminal: classified.terminal,
      completed: classified.completed,
      failed: classified.failed,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    await this.ensureHydrated();
    this.ordersById.set(order.id, order);
    await this.persist();
    if (!this.disablePersistence) {
      await upsertLinqMoneyMovement({
        orderId: order.id,
        direction: 'OFFRAMP',
        customerRef: order.customerRef,
        ownerGmail: order.ownerGmail ?? null,
        ownerAddress: order.ownerAddress ?? null,
        ownerIdentityId: order.ownerIdentityId ?? null,
        sourceRail: order.chain === 'sui' ? 'sui_vault' : 'stellar_vault',
        sourceIdentifier: order.ownerIdentityId || order.refundAddress || order.ownerAddress || null,
        destinationRail: 'ngn_bank_account',
        destinationIdentifier:
          [order.bankName, order.bankAccount, order.accountName].filter(Boolean).join(' · ') ||
          null,
        chain: order.chain,
        assetSymbol: order.coin === 'xlm' ? 'XLM' : 'USDC',
        amountCrypto: order.amountStableCoin,
        amountNgn: order.amountNGN,
        amountUsdEst: order.platformFee?.notionalUsd ?? null,
        exchangeRateNgn: order.rate,
        platformFeeUsd: order.platformFee?.feeUsd ?? 0,
        platformFeeNgn: order.platformFee?.feeNgn ?? 0,
        bankCode: order.bankCode,
        bankName: order.bankName,
        bankAccountNumber: order.bankAccount,
        bankAccountName: order.accountName,
        walletAddress: order.walletAddress,
        refundAddress: order.refundAddress,
        status: order.status,
        completed: order.completed,
        failed: order.failed,
        sourceFlow: params.sourceFlow || 'naira_offramp',
        ipAddress: params.ipAddress ?? null,
        userAgent: params.userAgent ?? null,
        metadata: {
          coin: order.coin,
          grossVaultAmount: order.grossVaultAmount ?? order.amountStableCoin,
          idempotencyKey: order.idempotencyKey,
        },
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
      });
    }
    if (!order.terminal && !this.disablePersistence) {
      this.scheduleBackgroundOrderPoll(order.id);
    }
    return order;
  }

  /**
   * Automatically polls Linq `GET /b2b/status?id=...` every 15s (up to 45 min) until terminal,
   * ensuring private WS payout/refund notifications fire immediately even on localhost without webhooks.
   */
  private scheduleBackgroundOrderPoll(orderId: string): void {
    if (this.activePollTimers.has(orderId) || this.disablePersistence) return;
    let attempts = 0;
    const maxAttempts = 180; // 180 * 15s = 45 minutes
    const timer = setInterval(() => {
      attempts += 1;
      void this.getB2BOfframpStatus(orderId)
        .then((res) => {
          if (res.terminal || attempts >= maxAttempts) {
            this.stopBackgroundOrderPoll(orderId);
          }
        })
        .catch(() => {
          if (attempts >= maxAttempts) {
            this.stopBackgroundOrderPoll(orderId);
          }
        });
    }, 15_000);
    if (typeof (timer as any).unref === 'function') {
      (timer as any).unref();
    }
    this.activePollTimers.set(orderId, timer);
  }

  private notifyTreasuryProcessingOfframp(order: LinqB2BOfframpOrder): void {
    if (order.treasuryNotificationSent) return;
    order.treasuryNotificationSent = true;
    const ngnLabel = `₦${Number(order.amountNGN || 0).toLocaleString('en-NG', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
    const symbol = order.coin === 'xlm' ? 'XLM' : 'USDC';
    const summary = `Linq confirmed your ${order.amountStableCoin} ${symbol} deposit (${order.status}) and queued the ${ngnLabel} bank payout to ${order.bankName} (${order.bankAccount}).`;
    this.vaultGateway?.sendUserSystemAlert(
      {
        gmail: order.ownerGmail,
        address: order.ownerAddress || order.refundAddress,
        identityId: order.ownerIdentityId || (order.chain === 'sui' ? order.refundAddress : null),
        addresses: [order.refundAddress, order.ownerAddress, order.ownerIdentityId],
      },
      {
        id: `naira-offramp-processing-${order.id}`,
        chain: order.chain,
        source: 'system_bg',
        kind: 'system_notice',
        severity: 'info',
        title: `Cash-Out Queued for Bank Payout: ${ngnLabel}`,
        summary,
        body: summary,
        createdAt: order.updatedAt || new Date().toISOString(),
        symbol,
        primaryUrl:
          order.depositTxHash && order.chain === 'sui'
            ? `https://suiscan.xyz/${getSuiNetwork()}/tx/${order.depositTxHash}`
            : null,
      }
    );
  }

  private findRecentMatchingActiveOrderSync(params: {
    customerRef: string;
    bankCode: string;
    bankAccount: string;
    amountNGN: number;
    maxAgeMs: number;
  }): LinqB2BOfframpOrder | null {
    const nowMs = Date.now();
    const acctClean = String(params.bankAccount || '').replace(/\D+/g, '');
    const candidates = [...this.ordersById.values()]
      .filter((o) => {
        if (o.customerRef !== params.customerRef) return false;
        if (o.terminal) return false;
        if (o.bankAccount !== acctClean || o.bankCode !== params.bankCode) return false;
        if (Math.abs(Number(o.amountNGN || 0) - params.amountNGN) > 15) return false;
        const createdMs = Date.parse(o.createdAt || '');
        if (!Number.isFinite(createdMs) || nowMs - createdMs > params.maxAgeMs) return false;
        return true;
      })
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    return candidates[0] ?? null;
  }

  async findRecentActiveMatchingOrder(params: {
    customerRef: string;
    bankCode: string;
    bankAccount: string;
    amountNGN: number;
    maxAgeMs?: number;
  }): Promise<LinqB2BOfframpOrder | null> {
    await this.ensureHydrated();
    return this.findRecentMatchingActiveOrderSync({
      ...params,
      maxAgeMs: params.maxAgeMs ?? 10 * 60_000,
    });
  }

  private stopBackgroundOrderPoll(orderId: string): void {
    const existing = this.activePollTimers.get(orderId);
    if (existing) {
      clearInterval(existing);
      this.activePollTimers.delete(orderId);
    }
  }

  private notifyFailedOrRefundedOfframp(order: LinqB2BOfframpOrder): void {
    if (order.failureNotificationSent) return;
    order.failureNotificationSent = true;
    const isRefund = /refund/i.test(order.status);
    if (isRefund && order.chain === 'sui') {
      const targetVaultId = order.ownerIdentityId || order.refundAddress;
      triggerAutoStageVaultIncoming(targetVaultId, 'linq_naira_offramp_refund', {
        followUpDelayMs: 2_500,
      });
    }
    const ngnLabel = `₦${Number(order.amountNGN || 0).toLocaleString('en-NG', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
    const symbol = order.coin === 'xlm' ? 'XLM' : 'USDC';
    const summary = isRefund
      ? `Your ${ngnLabel} cash-out to ${order.bankName} (${order.bankAccount}) was refunded by Linq back to your ${order.chain === 'sui' ? 'Sui' : 'Stellar'} vault (${order.amountStableCoin} ${symbol}).`
      : `Your ${ngnLabel} cash-out to ${order.bankName} (${order.bankAccount}) ended with status "${order.status}".`;
    this.vaultGateway?.sendUserSystemAlert(
      {
        gmail: order.ownerGmail,
        address: order.ownerAddress || order.refundAddress,
        identityId: order.ownerIdentityId || (order.chain === 'sui' ? order.refundAddress : null),
        addresses: [order.refundAddress, order.ownerAddress, order.ownerIdentityId],
      },
      {
        id: `naira-offramp-${order.id}`,
        chain: order.chain,
        source: 'system_bg',
        kind: 'system_notice',
        severity: isRefund ? 'warning' : 'high',
        title: isRefund ? `Cash-Out Refunded: ${ngnLabel}` : `Cash-Out Failed: ${ngnLabel}`,
        summary,
        body: summary,
        createdAt: order.updatedAt || new Date().toISOString(),
        symbol,
        primaryUrl: null,
      }
    );
  }

  private buildOfframpCompletedNotification(order: LinqB2BOfframpOrder): SystemAlertWsPayload {
    const ngnLabel = `₦${Number(order.amountNGN || 0).toLocaleString('en-NG', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
    const symbol = order.coin === 'xlm' ? 'XLM' : 'USDC';
    const recipientPart = order.accountName
      ? `${order.bankName} (${order.bankAccount} · ${order.accountName})`
      : `${order.bankName} (${order.bankAccount})`;
    const summary = `All set! ${ngnLabel} has been delivered to ${recipientPart} from ${order.amountStableCoin} ${symbol}. Thank you for using iWallet — your official receipt is saved in Transaction History.`;
    const explorerUrl = order.depositTxHash
      ? order.chain === 'sui'
        ? `https://suiscan.xyz/${getSuiNetwork()}/tx/${order.depositTxHash}`
        : `https://stellar.expert/explorer/${getStellarNetwork() === 'mainnet' ? 'public' : 'testnet'}/tx/${order.depositTxHash}`
      : null;
    return {
      id: `naira-offramp-${order.id}`,
      chain: order.chain,
      source: 'system_bg',
      kind: 'system_notice',
      severity: 'info',
      title: `${ngnLabel} Delivered to ${order.bankName}`,
      summary,
      body: summary,
      createdAt: order.updatedAt || new Date().toISOString(),
      symbol,
      primaryUrl: explorerUrl,
    };
  }

  private notifyAndRecordCompletedOfframp(order: LinqB2BOfframpOrder, txHash?: string): void {
    if (!order.platformFeeRecorded && order.platformFee?.enabled && order.platformFee.feeAsset > 0) {
      const receipt = buildPlatformFeeReceipt({
        chain: order.chain,
        environment: order.chain === 'sui' ? getSuiNetwork() : getStellarNetwork(),
        service: 'naira_offramp',
        asset: order.coin === 'xlm' ? 'XLM' : 'USDC',
        decimals: order.coin === 'xlm' ? 7 : 6,
        grossAmount: order.amountStableCoin,
        notionalUsd: order.platformFee.notionalUsd,
        treasuryAddress: order.platformFee.treasuryAddress,
        collectedOnChain: order.chain === 'sui',
        txDigest: txHash || order.depositTxHash || order.id,
        reference: `linq_offramp:${order.id}`,
      });
      recordPlatformFeeEvent(receipt, {
        txDigest: txHash || order.depositTxHash || order.id,
        collectedOnChain: order.chain === 'sui',
      });
      order.platformFeeRecorded = true;
    }

    if (order.settledNotificationSent) return;
    order.settledNotificationSent = true;

    const alert = this.buildOfframpCompletedNotification(order);
    this.vaultGateway?.sendUserSystemAlert(
      {
        gmail: order.ownerGmail,
        address: order.ownerAddress || order.refundAddress,
        identityId: order.ownerIdentityId || (order.chain === 'sui' ? order.refundAddress : null),
        addresses: [order.refundAddress, order.ownerAddress, order.ownerIdentityId],
      },
      alert
    );

    if (!this.disablePersistence) {
      const symbol = order.coin === 'xlm' ? 'XLM' : 'USDC';
      void recordVaultTransaction({
        txDigest: txHash || order.depositTxHash || `linq_off:${order.id}`,
        identityId: order.ownerIdentityId || order.refundAddress || order.customerRef,
        userAddress: order.ownerAddress || order.refundAddress || null,
        userGmail: order.ownerGmail || null,
        protocol: 'naira_linq',
        action: 'naira_offramp',
        category: 'send',
        direction: 'OUT',
        status: 'SUCCESS',
        assetSymbol: symbol,
        amountFormatted: `-${order.amountStableCoin} ${symbol}`,
        counterpartyHandle: `${order.bankName} · ${order.bankAccount}`,
        summary: alert.summary,
        suiscanUrl: alert.primaryUrl || null,
        executedAt: order.updatedAt || new Date().toISOString(),
        metadata: {
          orderId: order.id,
          amountNGN: order.amountNGN,
          bankName: order.bankName,
          bankCode: order.bankCode,
          bankAccount: order.bankAccount,
          accountName: order.accountName,
          rate: order.rate,
          platformFee: order.platformFee ?? null,
          chain: order.chain,
          coin: order.coin,
        },
      }).catch(() => {});
    }
  }

  /** Polls `GET /b2b/status?id=...` per Linq B2B offramp spec. */
  async getB2BOfframpStatus(orderId: string): Promise<LinqOfframpStatusResult> {
    const cleanId = String(orderId || '').trim();
    if (!cleanId) {
      throw new LinqValidationError('missing_customer_ref', 'orderId is required.');
    }
    const apiKey = this.requireApiKey();
    const qs = new URLSearchParams({ id: cleanId });
    const res = await this.fetchImpl(`${this.baseUrlFn()}/b2b/status?${qs.toString()}`, {
      method: 'GET',
      headers: { 'X-API-Key': apiKey, Accept: 'application/json' },
      signal: AbortSignal.timeout(12_000),
    });
    const json = (await res.json().catch(() => null)) as Record<string, any> | null;
    if (!res.ok || !json) {
      throw new Error(
        String(json?.message || json?.error || `Linq offramp status failed (${res.status})`)
      );
    }

    const classified = classifyOfframpStatus(String(json.status || ''));
    await this.ensureHydrated();
    const existing = this.ordersById.get(cleanId);
    if (existing) {
      existing.status = classified.status;
      existing.terminal = classified.terminal;
      existing.completed = classified.completed;
      existing.failed = classified.failed;
      if (json.txHash || json.depositTxHash || json.depositDigest) {
        existing.depositTxHash = String(json.txHash || json.depositTxHash || json.depositDigest);
      }
      if (json.payoutRef || json.reference) {
        existing.payoutRef = String(json.payoutRef || json.reference);
      }
      if (classified.completed) {
        this.stopBackgroundOrderPoll(cleanId);
        this.notifyAndRecordCompletedOfframp(existing, existing.depositTxHash || undefined);
      } else if (classified.failed) {
        this.stopBackgroundOrderPoll(cleanId);
        this.notifyFailedOrRefundedOfframp(existing);
      } else if (/processing|queue|confirm/i.test(classified.status)) {
        this.notifyTreasuryProcessingOfframp(existing);
      }
      existing.updatedAt = new Date().toISOString();
      await this.persist();
      if (!this.disablePersistence) {
        await upsertLinqMoneyMovement({
          orderId: existing.id,
          direction: 'OFFRAMP',
          customerRef: existing.customerRef,
          ownerGmail: existing.ownerGmail ?? null,
          ownerAddress: existing.ownerAddress ?? null,
          ownerIdentityId: existing.ownerIdentityId ?? null,
          sourceRail: existing.chain === 'sui' ? 'sui_vault' : 'stellar_vault',
          sourceIdentifier:
            existing.ownerIdentityId || existing.refundAddress || existing.ownerAddress || null,
          destinationRail: 'ngn_bank_account',
          destinationIdentifier:
            [existing.bankName, existing.bankAccount, existing.accountName]
              .filter(Boolean)
              .join(' · ') || null,
          chain: existing.chain,
          assetSymbol: existing.coin === 'xlm' ? 'XLM' : 'USDC',
          amountCrypto: existing.amountStableCoin,
          amountNgn: existing.amountNGN,
          exchangeRateNgn: existing.rate,
          bankCode: existing.bankCode,
          bankName: existing.bankName,
          bankAccountNumber: existing.bankAccount,
          bankAccountName: existing.accountName,
          walletAddress: existing.walletAddress,
          refundAddress: existing.refundAddress,
          txHash: existing.depositTxHash || null,
          payoutRef: existing.payoutRef || null,
          status: existing.status,
          completed: existing.completed,
          failed: existing.failed,
          updatedAt: existing.updatedAt,
        });
      }
    }

    return {
      id: cleanId,
      status: classified.status,
      terminal: classified.terminal,
      completed: classified.completed,
      failed: classified.failed,
      amountNGN: Number(json.amountNGN ?? json.amountNgn ?? existing?.amountNGN ?? 0),
      amountStableCoin: Number(json.amountStableCoin ?? existing?.amountStableCoin ?? 0),
      walletAddress: String(json.walletAddress || existing?.walletAddress || ''),
      chain: (existing?.chain || (json.chain === 'stellar' ? 'stellar' : 'sui')) as LinqOfframpChain,
      coin: (existing?.coin || (json.coin === 'xlm' ? 'xlm' : 'usdc')) as LinqOfframpCoin,
      bankName: existing?.bankName || String(json.bankName || ''),
      bankAccount: existing?.bankAccount || String(json.bankAccount || ''),
      accountName: existing?.accountName || String(json.accountName || ''),
      depositTxHash: existing?.depositTxHash ?? (json.txHash ? String(json.txHash) : null),
      payoutRef: existing?.payoutRef ?? (json.payoutRef ? String(json.payoutRef) : null),
    };
  }

  /** Attaches the on-chain deposit txHash once the user sends crypto from their Sui/Stellar vault. */
  async recordOfframpDepositTx(orderId: string, txHash: string): Promise<LinqB2BOfframpOrder | null> {
    await this.ensureHydrated();
    const existing = this.ordersById.get(String(orderId || '').trim());
    if (!existing) return null;
    existing.depositTxHash = String(txHash || '').trim() || existing.depositTxHash;
    if (existing.status === 'initiated') {
      existing.status = 'processing';
    }
    existing.updatedAt = new Date().toISOString();
    await this.persist();
    if (!this.disablePersistence) {
      await upsertLinqMoneyMovement({
        orderId: existing.id,
        direction: 'OFFRAMP',
        customerRef: existing.customerRef,
        sourceRail: existing.chain === 'sui' ? 'sui_vault' : 'stellar_vault',
        destinationRail: 'ngn_bank_account',
        chain: existing.chain,
        assetSymbol: existing.coin === 'xlm' ? 'XLM' : 'USDC',
        txHash: existing.depositTxHash || null,
        status: existing.status,
        completed: existing.completed,
        failed: existing.failed,
        updatedAt: existing.updatedAt,
      });
    }
    if (!existing.terminal && !this.disablePersistence) {
      this.scheduleBackgroundOrderPoll(existing.id);
    }
    return existing;
  }

  async listOrdersForCustomer(customerRef: string): Promise<LinqB2BOfframpOrder[]> {
    await this.ensureHydrated();
    return [...this.ordersById.values()]
      .filter((o) => o.customerRef === customerRef)
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  }

  async hasOrder(orderId: string): Promise<boolean> {
    await this.ensureHydrated();
    return this.ordersById.has(String(orderId || '').trim());
  }

  /** Processes signed Linq offramp webhooks (`order.processing`, `order.completed`, `order.failed`). */
  async handleOfframpWebhookPayload(payload: Record<string, any>): Promise<boolean> {
    const orderId = String(payload?.id || payload?.orderId || '').trim();
    if (!orderId) return false;
    await this.ensureHydrated();
    const existing = this.ordersById.get(orderId);
    if (!existing) return false;

    const event = String(payload?.event || '').trim().toLowerCase();
    const rawStatus =
      String(payload?.status || '').trim() ||
      (event === 'order.completed'
        ? 'completed'
        : event === 'order.processing'
          ? 'processing'
          : event === 'order.failed'
            ? 'failed'
            : existing.status);
    const classified = classifyOfframpStatus(rawStatus);
    existing.status = classified.status;
    existing.terminal = classified.terminal;
    existing.completed = classified.completed;
    existing.failed = classified.failed;
    if (payload?.txHash) existing.depositTxHash = String(payload.txHash);
    if (payload?.payoutRef || payload?.reference) {
      existing.payoutRef = String(payload.payoutRef || payload.reference);
    }
    existing.updatedAt = new Date().toISOString();
    if (classified.completed) {
      this.stopBackgroundOrderPoll(orderId);
      this.notifyAndRecordCompletedOfframp(existing, existing.depositTxHash || undefined);
    } else if (classified.failed) {
      this.stopBackgroundOrderPoll(orderId);
      this.notifyFailedOrRefundedOfframp(existing);
    }
    await this.persist();
    if (!this.disablePersistence) {
      await upsertLinqMoneyMovement({
        orderId: existing.id,
        direction: 'OFFRAMP',
        customerRef: existing.customerRef,
        sourceRail: existing.chain === 'sui' ? 'sui_vault' : 'stellar_vault',
        destinationRail: 'ngn_bank_account',
        chain: existing.chain,
        assetSymbol: existing.coin === 'xlm' ? 'XLM' : 'USDC',
        txHash: existing.depositTxHash || null,
        payoutRef: existing.payoutRef || null,
        status: existing.status,
        completed: existing.completed,
        failed: existing.failed,
        sourceFlow: 'webhook',
        metadata: { webhookEvent: event || null },
        updatedAt: existing.updatedAt,
      });
    }
    return true;
  }

  /** Lists ephemeral (<72h) completed bank payout notifications for a customerRef. */
  async listRecentNotificationsForCustomer(customerRef: string): Promise<SystemAlertWsPayload[]> {
    const orders = await this.listOrdersForCustomer(customerRef);
    const now = Date.now();
    return orders
      .filter(
        (o) =>
          o.completed && !isWatcherNotificationExpired(o.updatedAt || o.createdAt, now)
      )
      .slice(0, 20)
      .map((o) => this.buildOfframpCompletedNotification(o));
  }
}

export const linqOfframpServiceSingleton = new LinqOfframpService();
