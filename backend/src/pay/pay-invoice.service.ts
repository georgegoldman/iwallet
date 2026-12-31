import crypto from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { normalizeSuiAddress } from '@mysten/sui/utils';
import { getProtocolObjectId, recordVaultTransaction, saveProtocolObjectId } from '../db.js';
import { getUserRecordByAddressOrEmail } from '../user_data.js';
import { isWatcherNotificationExpired } from '../shared/alert-delivery.engine.js';
import { triggerAutoStageVaultIncoming } from '../vault-worker/auto-stage-bus.js';
import { notifyIncomingVaultFunds } from '../bills/bills-bus.js';
import {
  VaultEventsGateway,
  type SystemAlertWsPayload,
} from '../vault-worker/vault-events.gateway.js';
import {
  resolveCrossChainRecipient,
  type CrossChainId,
  type CrossChainRecipientResolution,
} from '../cross-chain/cross-chain-directory.js';
import {
  CARDANO_EXPLORER_BASE_URL,
  isValidCardanoMainnetAddress,
} from '../cardano/cardano-primitives.js';
import { CardanoRailService } from '../cardano/cardano-rail.service.js';
import {
  EVM_CHAINS,
  isValidEvmAddress,
  toChecksumEvmAddress,
  type EvmChainId,
} from '../evm/evm-chains.js';
import { EvmRailService } from '../evm/evm-rail.service.js';
import {
  LinqOnrampService,
  deriveLinqCustomerRef,
  serializeLinqPlatformFeeSchedule,
  type LinqOnrampAsset,
  type LinqPlatformFeeQuote,
  type LinqPlatformFeeSchedule,
} from '../naira/linq-onramp.service.js';
import {
  NearIntentsService,
  ceilCleanDepositAmount,
  formatNearIntentsChainRefundHint,
  isAddressValidForNearIntentsChain,
  nearIntentsServiceSingleton,
  normalizeNearIntentsChain,
} from '../near-intents/near-intents.service.js';
import {
  getStellarEnvironmentConfig,
  getStellarHorizonUrl,
  getStellarNetwork,
  getSuiNetwork,
  getSuiRpcUrl,
  getSuiUsdcCoinType,
  isValidStellarAccountId,
  readEnv,
  type SuiNetworkId,
} from '../utils/constants.js';

export type PaymentInvoiceStatus =
  | 'open'
  | 'awaiting_payment'
  | 'confirming'
  | 'paid'
  | 'expired'
  | 'cancelled';

export type PaymentSettlementChain =
  | 'sui'
  | 'stellar'
  | 'polygon'
  | 'base'
  | 'bnb'
  | 'arbitrum'
  | 'cardano';

export type PaymentRailKind = PaymentSettlementChain | 'naira' | 'cross_chain';

export type PaymentAssetSymbol =
  | 'USDC'
  | 'SUI'
  | 'XLM'
  | 'USDT'
  | 'SOL'
  | 'POL'
  | 'ETH'
  | 'BNB'
  | 'ARB'
  | 'ADA';

export interface PublicPayEvmRailInfo {
  available: boolean;
  address: string | null;
  chainId: number;
  network: 'mainnet';
  deploymentMode: 'zero_deploy_mainnet';
  supportedAssets: PaymentAssetSymbol[];
}

export interface PublicPayProfile {
  username: string;
  handle: string;
  domain: string;
  onChainVerified: boolean;
  payUrlPath: string;
  rails: {
    sui: {
      available: boolean;
      address: string | null;
      network: string;
      supportedAssets: PaymentAssetSymbol[];
    };
    stellar: {
      available: boolean;
      ownerAddress: string | null;
      vaultAddress: string | null;
      network: string;
      supportedAssets: PaymentAssetSymbol[];
    };
    polygon: PublicPayEvmRailInfo;
    base: PublicPayEvmRailInfo;
    bnb: PublicPayEvmRailInfo;
    arbitrum: PublicPayEvmRailInfo;
    cardano: {
      available: boolean;
      address: string | null;
      network: 'mainnet';
      deploymentMode: 'zero_deploy_mainnet';
      supportedAssets: PaymentAssetSymbol[];
    };
    naira: {
      available: boolean;
      configured: boolean;
      settleOptions: LinqOnrampAsset[];
    };
    crossChain: {
      available: boolean;
      provider: 'near_intents';
    };
  };
}

export interface InvoiceNairaOrder {
  orderId: string;
  customerRef: string;
  asset: LinqOnrampAsset;
  bankName: string;
  accountNumber: string;
  accountName: string;
  amountNgn: number;
  amountCrypto: number;
  rate: number;
  fee: number;
  platformFee?: LinqPlatformFeeQuote;
  expiresAt: string;
  rawStatus: string;
}

export interface InvoiceCrossChainOrder {
  depositAddress: string;
  depositMemo: string | null;
  originAsset: string;
  originChain: string;
  originAmountFormatted: string;
  destinationAsset: string;
  destinationChain: string;
  destinationAmountFormatted: string;
  deadline: string | null;
  rawStatus: string;
  depositedAmountFormatted?: string | null;
  minAmountInFormatted?: string | null;
  refundedAmountFormatted?: string | null;
  refundReason?: string | null;
  intentsExplorerUrl?: string | null;
  phaseLabel?: string | null;
  originTxHash?: string | null;
}

export interface PaymentInvoiceRecord {
  id: string;
  code: string;
  recipientUsername: string;
  recipientHandle: string;
  recipientDomain: string;
  title: string;
  memo: string | null;
  payerName: string | null;
  amount: number;
  asset: PaymentAssetSymbol;
  decimals: number;
  payerCurrency?: string | null;
  payerAmount?: number | null;
  settlementChain: PaymentSettlementChain;
  settlementNetwork: string;
  recipientAddress: string;
  recipientSuiAddress: string | null;
  recipientStellarAddress: string | null;
  recipientSolanaAddress?: string | null;
  recipientEvmAddress?: string | null;
  recipientCardanoAddress?: string | null;
  selectedRail: PaymentRailKind;
  status: PaymentInvoiceStatus;
  autoCloseOnPayment: boolean;
  createdByPrincipal: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  paidAt: string | null;
  txHash: string | null;
  explorerUrl: string | null;
  paidAmount: number | null;
  paidAsset: string | null;
  paidRail: PaymentRailKind | null;
  baselineBalanceRaw: string | null;
  baselineCheckedAtMs: number;
  nairaOrder: InvoiceNairaOrder | null;
  crossChainOrder: InvoiceCrossChainOrder | null;
}

export interface CreatePaymentInvoiceParams {
  recipientUsername: string;
  amount: number;
  /** Optional sender currency (e.g. 'NGN', 'BNB', 'SOL', 'ETH', 'BTC', 'TON', 'NEAR', 'USD'). Converted automatically into recipient's settlement asset. */
  inputCurrency?: string;
  /** Optional sender origin blockchain (e.g. 'ton', 'tron', 'op', 'avax', 'sol') for exact NEAR Intents token price lookup. */
  inputChain?: string;
  /** Optional exact NEAR Intents assetId (e.g. 'nep141:...') for unambiguous multi-chain token pricing. */
  inputAssetId?: string;
  asset?: string;
  settlementChain?: string;
  selectedRail?: PaymentRailKind;
  title?: string;
  memo?: string;
  payerName?: string;
  expiresInMinutes?: number;
  createdByPrincipal?: string | null;
}

export interface PublicPayRatesSnapshot {
  ngnPerUsd: number;
  ngnSource: 'linq' | 'market' | 'fallback';
  usdPrices: Record<string, number>;
  platformFeeSchedule?: LinqPlatformFeeSchedule;
  updatedAt: string;
}

export class PayValidationError extends Error {
  constructor(
    public readonly code:
      | 'invalid_username'
      | 'recipient_not_found'
      | 'invalid_amount'
      | 'unsupported_asset'
      | 'refund_address_required'
      | 'rail_unavailable'
      | 'invoice_not_found'
      | 'invoice_closed'
      | 'unauthorized'
      | 'checkout_failed',
    message: string,
    public readonly statusCode = 400
  ) {
    super(message);
    this.name = 'PayValidationError';
  }
}

export interface PayInvoiceServiceDeps {
  linq?: LinqOnrampService;
  nearIntents?: Pick<NearIntentsService, 'requestQuote' | 'getSwapStatus'> &
    Partial<Pick<NearIntentsService, 'getTokens'>>;
  evmRail?: Pick<EvmRailService, 'fetchTokenBalanceRaw' | 'detectIncomingTransfer'>;
  cardanoRail?: Pick<CardanoRailService, 'fetchAdaBalanceLovelace' | 'detectIncomingAdaTransfer'>;
  fetchFn?: typeof fetch;
  resolveRecipientFn?: (params: {
    rawRecipient: string;
    chain: CrossChainId;
    network?: string;
  }) => Promise<CrossChainRecipientResolution>;
  nowFn?: () => number;
  getRatesFn?: () => Promise<PublicPayRatesSnapshot>;
  disablePersistence?: boolean;
}

const DEFAULT_FALLBACK_NGN_PER_USD = 1550;
const PAY_COINGECKO_IDS: Record<string, string> = {
  SUI: 'sui',
  XLM: 'stellar',
  SOL: 'solana',
  ETH: 'ethereum',
  BNB: 'binancecoin',
  POL: 'polygon-ecosystem-token',
  ARB: 'arbitrum',
  ADA: 'cardano',
  BTC: 'bitcoin',
};
const DEFAULT_FALLBACK_USD_PRICES: Record<string, number> = {
  USDC: 1,
  USDT: 1,
  USD: 1,
  SUI: 1.5,
  XLM: 0.2,
  SOL: 140,
  ETH: 2600,
  BNB: 620,
  POL: 0.35,
  ARB: 0.5,
  ADA: 0.35,
  BTC: 88000,
};

const INVOICES_DB_KEY = 'iwallet_pay_invoices_v1';
const MAX_STORED_INVOICES = 800;
const SUI_USDT_MAINNET_TYPE =
  '0xc060006111016b8a020ad5b33834984a437aaa7d3c74c18e09a95d48aceab08c::coin::COIN';
const SUI_FULL_ADDR_RE = /^0x[0-9a-fA-F]{64}$/;
const USERNAME_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;

const SUPPORTED_ASSET_SET = new Set<PaymentAssetSymbol>([
  'USDC',
  'SUI',
  'XLM',
  'USDT',
  'SOL',
  'POL',
  'ETH',
  'BNB',
  'ARB',
  'ADA',
]);

const CHAIN_SUPPORTED_ASSETS: Record<PaymentSettlementChain, ReadonlyArray<PaymentAssetSymbol>> = {
  sui: ['USDC', 'SUI', 'USDT'],
  stellar: ['USDC', 'XLM'],
  polygon: ['USDC', 'USDT', 'POL'],
  base: ['USDC', 'ETH'],
  bnb: ['USDC', 'USDT', 'BNB'],
  arbitrum: ['USDC', 'USDT', 'ETH', 'ARB'],
  cardano: ['ADA'],
};

const VALID_RAIL_KINDS = new Set<PaymentRailKind>([
  'sui',
  'stellar',
  'polygon',
  'base',
  'bnb',
  'arbitrum',
  'cardano',
  'naira',
  'cross_chain',
]);

function normalizeSettlementChainInput(raw?: string | null): PaymentSettlementChain | null {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'sui') return 'sui';
  if (s === 'stellar' || s === 'xlm') return 'stellar';
  if (s === 'polygon' || s === 'pol' || s === 'matic') return 'polygon';
  if (s === 'base') return 'base';
  if (s === 'bnb' || s === 'bsc' || s === 'bnb chain') return 'bnb';
  if (s === 'arbitrum' || s === 'arb') return 'arbitrum';
  if (s === 'cardano' || s === 'ada') return 'cardano';
  return null;
}

function isEvmSettlementChain(chain: PaymentSettlementChain): chain is EvmChainId {
  return chain === 'polygon' || chain === 'base' || chain === 'bnb' || chain === 'arbitrum';
}

function toNearIntentsChainCode(chain: PaymentSettlementChain): string {
  switch (chain) {
    case 'polygon':
      return 'pol';
    case 'bnb':
      return 'bsc';
    case 'arbitrum':
      return 'arb';
    default:
      return chain;
  }
}

export function normalizePayUsername(raw: string): string {
  let clean = String(raw || '').trim();
  try {
    clean = decodeURIComponent(clean);
  } catch {
    // Keep original if malformed percent-encoding
  }
  clean = clean
    .trim()
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(/\.iwallet\.sui$/i, '')
    .replace(/\.sui$/i, '');
  return clean;
}

export function normalizeSuiFullAddress(raw?: string | null): string | null {
  const clean = String(raw || '').trim();
  if (!/^0x[0-9a-fA-F]{1,64}$/.test(clean)) return null;
  try {
    const norm = normalizeSuiAddress(clean).toLowerCase();
    return SUI_FULL_ADDR_RE.test(norm) ? norm : null;
  } catch {
    return null;
  }
}

function getAssetDecimals(asset: PaymentAssetSymbol, chain: PaymentSettlementChain): number {
  if (chain === 'bnb') return 18; // BNB, Binance-Peg USDC & USDT all use 18 decimals on BSC
  if (chain === 'polygon' || chain === 'base' || chain === 'arbitrum') {
    if (asset === 'USDC' || asset === 'USDT') return 6;
    return 18; // POL, ETH, ARB
  }
  if (chain === 'cardano') return 6; // 1 ADA = 1,000,000 lovelace
  if (asset === 'SUI') return 9;
  if (asset === 'XLM') return 7;
  if (asset === 'USDC' && chain === 'stellar') return 7;
  return 6;
}

function getSuiCoinTypeForAsset(asset: PaymentAssetSymbol, network: SuiNetworkId): string {
  if (asset === 'SUI') return '0x2::sui::SUI';
  if (asset === 'USDT') return readEnv('SUI_USDT_COIN_TYPE', SUI_USDT_MAINNET_TYPE);
  return getSuiUsdcCoinType(network);
}

function normalizeSuiCoinTypeKey(coinType: string): string {
  const parts = String(coinType || '').trim().split('::');
  if (parts.length !== 3) return String(coinType || '').trim().toLowerCase();
  const addr = normalizeSuiFullAddress(parts[0]!) || parts[0]!.toLowerCase();
  return `${addr}::${parts[1]!.toLowerCase()}::${parts[2]!.toLowerCase()}`;
}

function buildExplorerUrl(chain: PaymentSettlementChain, network: string, txHash: string | null): string | null {
  if (!txHash) return null;
  if (chain === 'sui') {
    return `https://suiscan.xyz/${network}/tx/${txHash}`;
  }
  if (chain === 'stellar') {
    const stellarNet = network === 'mainnet' ? 'public' : 'testnet';
    return `https://stellar.expert/explorer/${stellarNet}/tx/${txHash}`;
  }
  if (isEvmSettlementChain(chain)) {
    return `${EVM_CHAINS[chain].explorerBaseUrl}/tx/${txHash}`;
  }
  if (chain === 'cardano') {
    return `${CARDANO_EXPLORER_BASE_URL}/transaction/${txHash}`;
  }
  return null;
}

function decimalAmountToRawBigInt(amount: number, decimals: number): bigint {
  const fixed = amount.toFixed(Math.min(12, Math.max(0, decimals)));
  const [intPart = '0', fracPart = ''] = fixed.split('.');
  const paddedFrac = fracPart.padEnd(decimals, '0').slice(0, decimals);
  return BigInt(`${intPart}${paddedFrac}`);
}

@Injectable()
export class PayInvoiceService {
  private readonly linq: LinqOnrampService;
  private readonly nearIntents: Pick<NearIntentsService, 'requestQuote' | 'getSwapStatus'> &
    Partial<Pick<NearIntentsService, 'getTokens'>>;
  private readonly evmRail: Pick<EvmRailService, 'fetchTokenBalanceRaw' | 'detectIncomingTransfer'>;
  private readonly cardanoRail: Pick<
    CardanoRailService,
    'fetchAdaBalanceLovelace' | 'detectIncomingAdaTransfer'
  >;
  private readonly fetchImpl: typeof fetch;
  private readonly resolveRecipientImpl: (params: {
    rawRecipient: string;
    chain: CrossChainId;
    network?: string;
  }) => Promise<CrossChainRecipientResolution>;
  private readonly nowFn: () => number;
  private readonly getRatesOverride?: () => Promise<PublicPayRatesSnapshot>;
  private readonly disablePersistence: boolean;
  private readonly invoicesById = new Map<string, PaymentInvoiceRecord>();
  private cachedRates: { expiresAtMs: number; snapshot: PublicPayRatesSnapshot } | null = null;
  private hydrated = false;

  constructor(
    @Optional() linqService?: LinqOnrampService,
    @Optional() nearIntentsService?: NearIntentsService,
    @Optional() evmRailService?: EvmRailService,
    @Optional() cardanoRailService?: CardanoRailService,
    @Optional() @Inject('PAY_INVOICE_DEPS') deps?: PayInvoiceServiceDeps,
    @Optional() private readonly vaultGateway?: VaultEventsGateway
  ) {
    this.linq = deps?.linq ?? linqService ?? new LinqOnrampService();
    this.nearIntents = deps?.nearIntents ?? nearIntentsService ?? nearIntentsServiceSingleton;
    this.evmRail = deps?.evmRail ?? evmRailService ?? new EvmRailService();
    this.cardanoRail = deps?.cardanoRail ?? cardanoRailService ?? new CardanoRailService();
    this.fetchImpl = deps?.fetchFn ?? fetch;
    this.resolveRecipientImpl =
      deps?.resolveRecipientFn ??
      ((params) =>
        resolveCrossChainRecipient({
          rawRecipient: params.rawRecipient,
          chain: params.chain,
          network: params.network,
        }));
    this.nowFn = deps?.nowFn ?? (() => Date.now());
    this.getRatesOverride = deps?.getRatesFn;
    this.disablePersistence = Boolean(deps?.disablePersistence);

    if (typeof this.linq.onOrderUpdate === 'function') {
      this.linq.onOrderUpdate((ev) => this.handleLinqWebhookSettlement(ev));
    }
  }

  /**
   * Returns live NGN/USD + multi-chain crypto USD spot prices so senders on `/pay/@username`
   * can enter amounts directly in ₦ Naira or any supported currency (BNB, SOL, ETH, BTC, SUI, XLM, USDC, USDT).
   */
  async getPublicPayRates(): Promise<PublicPayRatesSnapshot> {
    if (this.getRatesOverride) {
      return this.getRatesOverride();
    }
    const now = this.nowFn();
    if (this.cachedRates && this.cachedRates.expiresAtMs > now) {
      return this.cachedRates.snapshot;
    }

    let ngnPerUsd = DEFAULT_FALLBACK_NGN_PER_USD;
    let ngnSource: PublicPayRatesSnapshot['ngnSource'] = 'fallback';
    const usdPrices: Record<string, number> = { ...DEFAULT_FALLBACK_USD_PRICES };

    // 1. Prefer live Linq NGN/USD rate when Linq API key is configured
    if (this.linq.isConfigured()) {
      try {
        const quote = await this.linq.getOnrampRate('sui');
        if (Number.isFinite(quote.ngnPerUsd) && quote.ngnPerUsd > 100) {
          ngnPerUsd = quote.ngnPerUsd;
          ngnSource = 'linq';
        }
      } catch {
        // fall through to public market FX below
      }
    }

    // 2. Fetch live spot USD prices + public USD/NGN fallback in parallel (fast 4s timeout)
    const cgIds = Object.values(PAY_COINGECKO_IDS).join(',');
    const [cgRes, fxRes] = await Promise.all([
      this.fetchImpl(
        `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(
          cgIds
        )},usd-coin&vs_currencies=usd,ngn`,
        { signal: AbortSignal.timeout(4_500) }
      )
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      ngnSource === 'fallback'
        ? this.fetchImpl('https://open.er-api.com/v6/latest/USD', {
            signal: AbortSignal.timeout(4_500),
          })
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null)
        : Promise.resolve(null),
    ]);

    if (cgRes && typeof cgRes === 'object') {
      const obj = cgRes as Record<string, { usd?: number; ngn?: number }>;
      for (const [sym, id] of Object.entries(PAY_COINGECKO_IDS)) {
        const px = Number(obj[id]?.usd);
        if (Number.isFinite(px) && px > 0) {
          usdPrices[sym] = px;
        }
      }
      if (ngnSource === 'fallback') {
        const usdcNgn = Number(obj['usd-coin']?.ngn);
        if (Number.isFinite(usdcNgn) && usdcNgn > 100) {
          ngnPerUsd = Number(usdcNgn.toFixed(2));
          ngnSource = 'market';
        }
      }
    }

    if (ngnSource === 'fallback' && fxRes && typeof fxRes === 'object') {
      const rate = Number((fxRes as { rates?: { NGN?: number } }).rates?.NGN);
      if (Number.isFinite(rate) && rate > 100) {
        ngnPerUsd = Number(rate.toFixed(2));
        ngnSource = 'market';
      }
    }

    const snapshot: PublicPayRatesSnapshot = {
      ngnPerUsd,
      ngnSource,
      usdPrices,
      platformFeeSchedule: serializeLinqPlatformFeeSchedule(),
      updatedAt: new Date(now).toISOString(),
    };
    this.cachedRates = { expiresAtMs: now + 60_000, snapshot };
    return snapshot;
  }

  private async hydrate(): Promise<void> {
    if (this.hydrated || this.disablePersistence) return;
    this.hydrated = true;
    try {
      const raw = await getProtocolObjectId(INVOICES_DB_KEY, '');
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item.id === 'string') {
            this.invoicesById.set(item.id, item as PaymentInvoiceRecord);
          }
        }
      }
    } catch {
      // Non-fatal in fresh/ephemeral environments
    }
  }

  private async persist(): Promise<void> {
    if (this.disablePersistence) return;
    try {
      const list = Array.from(this.invoicesById.values())
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
        .slice(0, MAX_STORED_INVOICES);
      await saveProtocolObjectId(
        INVOICES_DB_KEY,
        JSON.stringify(list),
        'Public @username pay links & auto-closing payment invoices'
      );
    } catch {
      // Non-fatal in read-only or ephemeral test environments
    }
  }

  async resolvePublicProfile(rawUsername: string): Promise<PublicPayProfile | null> {
    const username = normalizePayUsername(rawUsername);
    if (!username || !USERNAME_RE.test(username)) {
      return null;
    }

    const handle = `@${username}`;
    const [suiRes, stellarRes, evmRes, cardanoRes] = await Promise.all([
      this.resolveRecipientImpl({ rawRecipient: handle, chain: 'sui' }).catch(() => null),
      this.resolveRecipientImpl({ rawRecipient: handle, chain: 'stellar' }).catch(() => null),
      this.resolveRecipientImpl({
        rawRecipient: handle,
        chain: 'evm',
        network: 'mainnet',
      }).catch(() => null),
      this.resolveRecipientImpl({
        rawRecipient: handle,
        chain: 'cardano',
        network: 'mainnet',
      }).catch(() => null),
    ]);

    const suiAddress =
      suiRes?.status === 'resolved' ? normalizeSuiFullAddress(suiRes.targetAddress) : null;

    let stellarOwner: string | null = null;
    let stellarVault: string | null = null;
    if (stellarRes?.status === 'resolved') {
      if (stellarRes.ownerAddress && isValidStellarAccountId(stellarRes.ownerAddress)) {
        stellarOwner = stellarRes.ownerAddress;
      } else if (isValidStellarAccountId(stellarRes.targetAddress)) {
        stellarOwner = stellarRes.targetAddress;
      }
      if (stellarRes.targetAddress && stellarRes.targetAddress.startsWith('C')) {
        stellarVault = stellarRes.targetAddress;
      }
    }

    const evmAddress =
      evmRes?.status === 'resolved' && isValidEvmAddress(evmRes.targetAddress)
        ? toChecksumEvmAddress(evmRes.targetAddress)
        : null;
    const cardanoAddress =
      cardanoRes?.status === 'resolved' && isValidCardanoMainnetAddress(cardanoRes.targetAddress)
        ? cardanoRes.targetAddress.toLowerCase()
        : null;

    const anyResolved =
      suiRes?.status === 'resolved' ||
      stellarRes?.status === 'resolved' ||
      evmRes?.status === 'resolved' ||
      cardanoRes?.status === 'resolved';
    if (!anyResolved || (!suiAddress && !stellarOwner && !evmAddress && !cardanoAddress)) {
      return null;
    }

    const domain =
      (suiRes?.status === 'resolved' && suiRes.domain) ||
      (stellarRes?.status === 'resolved' && stellarRes.domain) ||
      (evmRes?.status === 'resolved' && evmRes.domain) ||
      (cardanoRes?.status === 'resolved' && cardanoRes.domain) ||
      `${username}.iwallet.sui`;

    const settleOptions: LinqOnrampAsset[] = [];
    if (suiAddress && SUI_FULL_ADDR_RE.test(suiAddress)) settleOptions.push('sui');
    if (stellarOwner && isValidStellarAccountId(stellarOwner)) {
      settleOptions.push('stellar', 'xlm');
    }

    const makeEvmRail = (chain: EvmChainId): PublicPayEvmRailInfo => ({
      available: Boolean(evmAddress),
      address: evmAddress,
      chainId: EVM_CHAINS[chain].chainId,
      network: 'mainnet',
      deploymentMode: 'zero_deploy_mainnet',
      supportedAssets: evmAddress ? [...CHAIN_SUPPORTED_ASSETS[chain]] : [],
    });

    return {
      username,
      handle,
      domain,
      onChainVerified: true,
      payUrlPath: `/pay/@${username}`,
      rails: {
        sui: {
          available: Boolean(suiAddress),
          address: suiAddress,
          network: getSuiNetwork(),
          supportedAssets: suiAddress ? ['USDC', 'SUI', 'USDT'] : [],
        },
        stellar: {
          available: Boolean(stellarOwner),
          ownerAddress: stellarOwner,
          vaultAddress: stellarVault,
          network: getStellarNetwork(),
          supportedAssets: stellarOwner ? ['USDC', 'XLM'] : [],
        },
        polygon: makeEvmRail('polygon'),
        base: makeEvmRail('base'),
        bnb: makeEvmRail('bnb'),
        arbitrum: makeEvmRail('arbitrum'),
        cardano: {
          available: Boolean(cardanoAddress),
          address: cardanoAddress,
          network: 'mainnet',
          deploymentMode: 'zero_deploy_mainnet',
          supportedAssets: cardanoAddress ? ['ADA'] : [],
        },
        naira: {
          available: settleOptions.length > 0,
          configured: this.linq.isConfigured(),
          settleOptions,
        },
        crossChain: {
          available: Boolean(suiAddress || stellarOwner || evmAddress || cardanoAddress),
          provider: 'near_intents',
        },
      },
    };
  }

  private async fetchSuiBalanceRaw(
    ownerAddress: string,
    asset: PaymentAssetSymbol,
    network: SuiNetworkId
  ): Promise<bigint | null> {
    const rpcUrl = getSuiRpcUrl(network);
    const coinType = getSuiCoinTypeForAsset(asset, network);
    const targetCoinKey = normalizeSuiCoinTypeKey(coinType);

    if (rpcUrl) {
      try {
        const res = await this.fetchImpl(rpcUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'suix_getBalance',
            params: [ownerAddress, coinType],
          }),
          signal: AbortSignal.timeout(8_000),
        });
        if (res.ok) {
          const json = (await res.json()) as {
            result?: { totalBalance?: string };
            error?: { code?: number; message?: string };
          };
          const raw = json?.result?.totalBalance;
          if (typeof raw === 'string' && /^\d+$/.test(raw)) {
            return BigInt(raw);
          }
        }
      } catch {
        // Fall through to Sui GraphQL endpoint
      }
    }

    // Fallback: Official Sui GraphQL endpoint (public fullnodes deprecated JSON-RPC)
    const gqlUrl =
      network === 'mainnet'
        ? 'https://graphql.mainnet.sui.io/graphql'
        : network === 'testnet'
          ? 'https://graphql.testnet.sui.io/graphql'
          : 'https://graphql.devnet.sui.io/graphql';
    try {
      const res = await this.fetchImpl(gqlUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: `query ($owner: SuiAddress!) { address(address: $owner) { balances { nodes { coinType { repr } totalBalance } } } }`,
          variables: { owner: ownerAddress },
        }),
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) return null;
      const json = (await res.json()) as {
        data?: {
          address?: {
            balances?: {
              nodes?: Array<{ coinType?: { repr?: string }; totalBalance?: string }>;
            };
          };
        };
      };
      const nodes = json?.data?.address?.balances?.nodes ?? [];
      for (const node of nodes) {
        if (normalizeSuiCoinTypeKey(node?.coinType?.repr || '') === targetCoinKey) {
          const raw = String(node?.totalBalance || '0');
          return /^\d+$/.test(raw) ? BigInt(raw) : 0n;
        }
      }
      return 0n;
    } catch {
      return null;
    }
  }

  private async fetchStellarBalanceRaw(
    ownerAddress: string,
    asset: PaymentAssetSymbol
  ): Promise<bigint | null> {
    const network = getStellarNetwork();
    const envCfg = getStellarEnvironmentConfig(network);
    const horizonUrl = (envCfg.horizonUrl || getStellarHorizonUrl(network) || '').replace(/\/+$/, '');
    if (!horizonUrl || !isValidStellarAccountId(ownerAddress)) return null;
    try {
      const res = await this.fetchImpl(`${horizonUrl}/accounts/${encodeURIComponent(ownerAddress)}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) return null;
      const json = (await res.json()) as {
        balances?: Array<{
          asset_type?: string;
          asset_code?: string;
          balance?: string;
        }>;
      };
      const balances = Array.isArray(json?.balances) ? json.balances : [];
      const row =
        asset === 'XLM'
          ? balances.find((b) => b.asset_type === 'native')
          : balances.find(
              (b) =>
                b.asset_type !== 'native' &&
                String(b.asset_code || '').toUpperCase() === asset
            );
      if (!row?.balance) return 0n;
      const num = Number(row.balance);
      return Number.isFinite(num) && num >= 0 ? decimalAmountToRawBigInt(num, 7) : null;
    } catch {
      return null;
    }
  }

  async createInvoice(params: CreatePaymentInvoiceParams): Promise<PaymentInvoiceRecord> {
    await this.hydrate();

    const username = normalizePayUsername(params.recipientUsername);
    if (!username || !USERNAME_RE.test(username)) {
      throw new PayValidationError('invalid_username', 'A valid @username handle is required.');
    }

    const profile = await this.resolvePublicProfile(username);
    if (!profile) {
      throw new PayValidationError(
        'recipient_not_found',
        `No verified iWallet account was found for @${username}.`,
        404
      );
    }

    const rawInputAmount = Number(params.amount);
    if (!Number.isFinite(rawInputAmount) || rawInputAmount <= 0 || rawInputAmount > 1_000_000_000) {
      throw new PayValidationError(
        'invalid_amount',
        'Invoice amount must be a positive number.'
      );
    }

    const rawAsset = String(params.asset || 'USDC').trim().toUpperCase() as PaymentAssetSymbol;
    if (!SUPPORTED_ASSET_SET.has(rawAsset)) {
      throw new PayValidationError(
        'unsupported_asset',
        `Unsupported settlement asset "${rawAsset}". Choose USDC, USDT, SUI, XLM, SOL, POL, ETH, BNB, ARB, or ADA.`
      );
    }

    // Support sender-denominated amounts (e.g. ₦50,000 NGN, 0.25 BNB, 1.5 SOL, $100 USD)
    // converting smoothly into exact recipient settlement asset units via live spot rates.
    const inputCurrency = String(params.inputCurrency || '').trim().toUpperCase();
    let amount = rawInputAmount;
    let payerCurrency: string | null = null;
    let payerAmount: number | null = null;

    if (inputCurrency && inputCurrency !== rawAsset) {
      const rates = await this.getPublicPayRates();
      const targetUsdPrice =
        rawAsset === 'USDC' || rawAsset === 'USDT' ? 1 : Number(rates.usdPrices[rawAsset] ?? 0);
      if (!Number.isFinite(targetUsdPrice) || targetUsdPrice <= 0) {
        throw new PayValidationError(
          'unsupported_asset',
          `Live pricing for ${rawAsset} is unavailable right now.`
        );
      }

      let usdValue: number;
      if (inputCurrency === 'NGN') {
        if (!Number.isFinite(rates.ngnPerUsd) || rates.ngnPerUsd <= 0) {
          throw new PayValidationError('checkout_failed', 'Live NGN exchange rate is unavailable.', 503);
        }
        usdValue = rawInputAmount / rates.ngnPerUsd;
      } else if (inputCurrency === 'USD' || inputCurrency === 'USDC' || inputCurrency === 'USDT') {
        usdValue = rawInputAmount;
      } else {
        let inputUsdPrice = Number(rates.usdPrices[inputCurrency] ?? 0);
        if (
          (!Number.isFinite(inputUsdPrice) || inputUsdPrice <= 0) &&
          typeof this.nearIntents.getTokens === 'function'
        ) {
          try {
            const niTokens = await this.nearIntents.getTokens();
            const wantedAssetId = String(params.inputAssetId || '').trim().toLowerCase();
            const wantedChain = normalizeNearIntentsChain(params.inputChain);
            const matched =
              (wantedAssetId
                ? niTokens.find((t) => t.assetId.toLowerCase() === wantedAssetId)
                : undefined) ||
              (wantedChain
                ? niTokens.find(
                    (t) =>
                      t.blockchain === wantedChain &&
                      t.symbol.toUpperCase() === inputCurrency &&
                      typeof t.price === 'number' &&
                      t.price > 0
                  )
                : undefined) ||
              niTokens.find(
                (t) =>
                  t.symbol.toUpperCase() === inputCurrency &&
                  typeof t.price === 'number' &&
                  t.price > 0
              );
            if (matched && typeof matched.price === 'number' && Number.isFinite(matched.price) && matched.price > 0) {
              inputUsdPrice = matched.price;
            }
          } catch {
            // Fall through to validation error if live token catalog is unavailable
          }
        }
        if (!Number.isFinite(inputUsdPrice) || inputUsdPrice <= 0) {
          throw new PayValidationError(
            'unsupported_asset',
            `Unsupported sender currency "${inputCurrency}".`
          );
        }
        usdValue = rawInputAmount * inputUsdPrice;
      }

      amount = Number((usdValue / targetUsdPrice).toFixed(6));
      if (!Number.isFinite(amount) || amount <= 0) {
        throw new PayValidationError(
          'invalid_amount',
          `Entered ${inputCurrency} amount is too small to settle in ${rawAsset}.`
        );
      }
      payerCurrency = inputCurrency;
      payerAmount = Number(rawInputAmount.toFixed(inputCurrency === 'NGN' ? 2 : 6));
    } else if (amount > 10_000_000) {
      throw new PayValidationError(
        'invalid_amount',
        'Invoice amount exceeds maximum single invoice limit.'
      );
    }

    const requestedChain = normalizeSettlementChainInput(params.settlementChain);
    const getChainAddress = (chain: PaymentSettlementChain): string | null => {
      switch (chain) {
        case 'sui':
          return profile.rails.sui.address;
        case 'stellar':
          return profile.rails.stellar.ownerAddress;
        case 'polygon':
          return profile.rails.polygon.address;
        case 'base':
          return profile.rails.base.address;
        case 'bnb':
          return profile.rails.bnb.address;
        case 'arbitrum':
          return profile.rails.arbitrum.address;
        case 'cardano':
          return profile.rails.cardano.address;
      }
    };

    let settlementChain: PaymentSettlementChain | null = null;
    if (rawAsset === 'XLM') {
      settlementChain = 'stellar';
    } else if (rawAsset === 'SUI') {
      settlementChain = 'sui';
    } else if (rawAsset === 'POL') {
      settlementChain = 'polygon';
    } else if (rawAsset === 'BNB') {
      settlementChain = 'bnb';
    } else if (rawAsset === 'ARB') {
      settlementChain = 'arbitrum';
    } else if (rawAsset === 'ADA') {
      settlementChain = 'cardano';
    } else if (rawAsset === 'ETH') {
      settlementChain = requestedChain === 'arbitrum' ? 'arbitrum' : 'base';
    } else if (
      requestedChain &&
      CHAIN_SUPPORTED_ASSETS[requestedChain].includes(rawAsset) &&
      getChainAddress(requestedChain)
    ) {
      settlementChain = requestedChain;
    } else {
      const priority: PaymentSettlementChain[] = [
        'sui',
        'stellar',
        'base',
        'polygon',
        'arbitrum',
        'bnb',
      ];
      settlementChain =
        priority.find(
          (ch) => CHAIN_SUPPORTED_ASSETS[ch].includes(rawAsset) && Boolean(getChainAddress(ch))
        ) ?? null;
    }

    if (!settlementChain) {
      throw new PayValidationError(
        'rail_unavailable',
        `@${username} does not have an active receiving rail for ${rawAsset} yet.`
      );
    }

    if (!CHAIN_SUPPORTED_ASSETS[settlementChain].includes(rawAsset)) {
      throw new PayValidationError(
        'unsupported_asset',
        `${rawAsset} is not supported on ${settlementChain.toUpperCase()}.`
      );
    }

    const recipientAddress = getChainAddress(settlementChain);
    if (!recipientAddress) {
      throw new PayValidationError(
        'rail_unavailable',
        `@${username} has not activated a ${settlementChain.toUpperCase()} receiving address for ${rawAsset}.`
      );
    }

    const settlementNetwork =
      settlementChain === 'sui'
        ? getSuiNetwork()
        : settlementChain === 'stellar'
          ? getStellarNetwork()
          : 'mainnet';
    const decimals = getAssetDecimals(rawAsset, settlementChain);

    const nowMs = this.nowFn();
    const expiresMinutes = Math.max(
      5,
      Math.min(43_200, Math.round(Number(params.expiresInMinutes || 60) || 60))
    );
    const createdAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + expiresMinutes * 60_000).toISOString();

    const id = `inv_${crypto.randomBytes(6).toString('hex')}`;
    const code = `IW-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    let baselineRaw: bigint | null = null;
    if (settlementChain === 'sui') {
      baselineRaw = await this.fetchSuiBalanceRaw(recipientAddress, rawAsset, getSuiNetwork());
    } else if (settlementChain === 'stellar') {
      baselineRaw = await this.fetchStellarBalanceRaw(recipientAddress, rawAsset);
    } else if (isEvmSettlementChain(settlementChain)) {
      baselineRaw = await this.evmRail.fetchTokenBalanceRaw(
        settlementChain,
        recipientAddress,
        rawAsset
      );
    } else if (settlementChain === 'cardano') {
      baselineRaw = await this.cardanoRail.fetchAdaBalanceLovelace(recipientAddress);
    }

    const cleanTitle =
      String(params.title || '').trim().slice(0, 120) || `Payment to ${profile.handle}`;
    const cleanMemo = String(params.memo || '').trim().slice(0, 240) || null;
    const cleanPayerName = String(params.payerName || '').trim().slice(0, 80) || null;
    const selectedRail: PaymentRailKind =
      params.selectedRail && VALID_RAIL_KINDS.has(params.selectedRail)
        ? params.selectedRail
        : settlementChain;

    const invoice: PaymentInvoiceRecord = {
      id,
      code,
      recipientUsername: profile.username,
      recipientHandle: profile.handle,
      recipientDomain: profile.domain,
      title: cleanTitle,
      memo: cleanMemo,
      payerName: cleanPayerName,
      amount: Number(amount.toFixed(6)),
      asset: rawAsset,
      decimals,
      payerCurrency,
      payerAmount,
      settlementChain,
      settlementNetwork,
      recipientAddress,
      recipientSuiAddress: profile.rails.sui.address,
      recipientStellarAddress: profile.rails.stellar.ownerAddress,
      recipientEvmAddress: profile.rails.base.address,
      recipientCardanoAddress: profile.rails.cardano.address,
      selectedRail,
      status: 'open',
      autoCloseOnPayment: true,
      createdByPrincipal: params.createdByPrincipal ?? null,
      createdAt,
      updatedAt: createdAt,
      expiresAt,
      paidAt: null,
      txHash: null,
      explorerUrl: null,
      paidAmount: null,
      paidAsset: null,
      paidRail: null,
      baselineBalanceRaw: baselineRaw !== null ? baselineRaw.toString() : null,
      baselineCheckedAtMs: nowMs,
      nairaOrder: null,
      crossChainOrder: null,
    };

    this.invoicesById.set(invoice.id, invoice);
    await this.persist();
    return invoice;
  }

  async getInvoice(invoiceId: string): Promise<PaymentInvoiceRecord | null> {
    await this.hydrate();
    const cleanId = String(invoiceId || '').trim();
    if (!cleanId) return null;
    return this.invoicesById.get(cleanId) ?? null;
  }

  async listInvoicesForRecipient(rawUsername: string): Promise<PaymentInvoiceRecord[]> {
    await this.hydrate();
    const username = normalizePayUsername(rawUsername);
    if (!username) return [];
    return Array.from(this.invoicesById.values())
      .filter((inv) => inv.recipientUsername === username)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, 50);
  }

  async switchInvoiceRail(
    invoiceId: string,
    opts: { settlementChain: string; asset?: string }
  ): Promise<PaymentInvoiceRecord> {
    await this.hydrate();
    const invoice = this.invoicesById.get(String(invoiceId || '').trim());
    if (!invoice) {
      throw new PayValidationError('invoice_not_found', 'Invoice not found.', 404);
    }
    if (
      invoice.status === 'paid' ||
      invoice.status === 'cancelled' ||
      invoice.status === 'expired' ||
      invoice.status === 'confirming'
    ) {
      throw new PayValidationError(
        'invoice_closed',
        `Invoice ${invoice.code} is already ${invoice.status} and cannot switch chains.`,
        409
      );
    }

    const targetChain = normalizeSettlementChainInput(opts.settlementChain);
    if (!targetChain) {
      throw new PayValidationError(
        'rail_unavailable',
        `Unsupported settlement chain "${opts.settlementChain}".`
      );
    }

    const getInvoiceChainAddress = (inv: PaymentInvoiceRecord, chain: PaymentSettlementChain): string | null => {
      switch (chain) {
        case 'sui':
          return inv.recipientSuiAddress;
        case 'stellar':
          return inv.recipientStellarAddress;
        case 'polygon':
        case 'base':
        case 'bnb':
        case 'arbitrum':
          return inv.recipientEvmAddress ?? null;
        case 'cardano':
          return inv.recipientCardanoAddress ?? null;
      }
    };

    let targetAddress = getInvoiceChainAddress(invoice, targetChain);
    if (!targetAddress) {
      const freshProfile = await this.resolvePublicProfile(invoice.recipientUsername);
      if (freshProfile) {
        invoice.recipientSuiAddress = freshProfile.rails.sui.address;
        invoice.recipientStellarAddress = freshProfile.rails.stellar.ownerAddress;
        invoice.recipientEvmAddress = freshProfile.rails.base.address;
        invoice.recipientCardanoAddress = freshProfile.rails.cardano.address;
        targetAddress = getInvoiceChainAddress(invoice, targetChain);
      }
    }

    if (!targetAddress) {
      throw new PayValidationError(
        'rail_unavailable',
        `@${invoice.recipientUsername} has not activated a ${targetChain.toUpperCase()} receiving address.`
      );
    }

    const requestedAsset = opts.asset
      ? (String(opts.asset).trim().toUpperCase() as PaymentAssetSymbol)
      : null;
    const supportedOnTarget = CHAIN_SUPPORTED_ASSETS[targetChain];
    let targetAsset: PaymentAssetSymbol;
    if (requestedAsset) {
      if (!supportedOnTarget.includes(requestedAsset)) {
        throw new PayValidationError(
          'unsupported_asset',
          `${requestedAsset} is not supported on ${targetChain.toUpperCase()}.`
        );
      }
      targetAsset = requestedAsset;
    } else if (supportedOnTarget.includes(invoice.asset)) {
      targetAsset = invoice.asset;
    } else {
      targetAsset = supportedOnTarget[0]!;
    }

    if (targetChain === invoice.settlementChain && targetAsset === invoice.asset) {
      return invoice;
    }

    // Recompute settlement amount only when switching between differently priced assets
    if (targetAsset !== invoice.asset) {
      const rates = await this.getPublicPayRates();
      const targetUsdPrice =
        targetAsset === 'USDC' || targetAsset === 'USDT'
          ? 1
          : Number(rates.usdPrices[targetAsset] ?? 0);
      if (!Number.isFinite(targetUsdPrice) || targetUsdPrice <= 0) {
        throw new PayValidationError(
          'unsupported_asset',
          `Live pricing for ${targetAsset} is unavailable right now.`
        );
      }
      let usdValue: number;
      if (invoice.payerCurrency && invoice.payerAmount && invoice.payerAmount > 0) {
        if (invoice.payerCurrency === 'NGN') {
          usdValue = invoice.payerAmount / (rates.ngnPerUsd || DEFAULT_FALLBACK_NGN_PER_USD);
        } else if (
          invoice.payerCurrency === 'USD' ||
          invoice.payerCurrency === 'USDC' ||
          invoice.payerCurrency === 'USDT'
        ) {
          usdValue = invoice.payerAmount;
        } else {
          usdValue = invoice.payerAmount * Number(rates.usdPrices[invoice.payerCurrency] ?? 1);
        }
      } else {
        const oldUsdPrice =
          invoice.asset === 'USDC' || invoice.asset === 'USDT'
            ? 1
            : Number(rates.usdPrices[invoice.asset] ?? 1);
        usdValue = invoice.amount * oldUsdPrice;
      }
      const nextAmt = Number((usdValue / targetUsdPrice).toFixed(6));
      if (!Number.isFinite(nextAmt) || nextAmt <= 0) {
        throw new PayValidationError(
          'invalid_amount',
          `Invoice amount is too small to convert to ${targetAsset}.`
        );
      }
      invoice.amount = nextAmt;
    }

    const nextNetwork =
      targetChain === 'sui'
        ? getSuiNetwork()
        : targetChain === 'stellar'
          ? getStellarNetwork()
          : 'mainnet';
    const nextDecimals = getAssetDecimals(targetAsset, targetChain);
    const nowMs = this.nowFn();

    let baselineRaw: bigint | null = null;
    if (targetChain === 'sui') {
      baselineRaw = await this.fetchSuiBalanceRaw(targetAddress, targetAsset, getSuiNetwork());
    } else if (targetChain === 'stellar') {
      baselineRaw = await this.fetchStellarBalanceRaw(targetAddress, targetAsset);
    } else if (isEvmSettlementChain(targetChain)) {
      baselineRaw = await this.evmRail.fetchTokenBalanceRaw(
        targetChain,
        targetAddress,
        targetAsset
      );
    } else if (targetChain === 'cardano') {
      baselineRaw = await this.cardanoRail.fetchAdaBalanceLovelace(targetAddress);
    }

    invoice.settlementChain = targetChain;
    invoice.settlementNetwork = nextNetwork;
    invoice.recipientAddress = targetAddress;
    invoice.asset = targetAsset;
    invoice.decimals = nextDecimals;
    invoice.baselineBalanceRaw = baselineRaw !== null ? baselineRaw.toString() : null;
    invoice.baselineCheckedAtMs = nowMs;
    if (invoice.selectedRail !== 'naira' && invoice.selectedRail !== 'cross_chain') {
      invoice.selectedRail = targetChain;
    }
    invoice.nairaOrder = null;
    invoice.crossChainOrder = null;
    invoice.updatedAt = new Date(nowMs).toISOString();

    this.invoicesById.set(invoice.id, invoice);
    await this.persist();
    return invoice;
  }

  async attachNairaCheckout(
    invoiceId: string,
    opts?: {
      asset?: LinqOnrampAsset;
      customerRef?: string;
      firstName?: string;
      lastName?: string;
      email?: string;
      phone?: string;
      nin?: string;
      ipAddress?: string | null;
      userAgent?: string | null;
    }
  ): Promise<PaymentInvoiceRecord> {
    await this.hydrate();
    const invoice = this.invoicesById.get(String(invoiceId || '').trim());
    if (!invoice) {
      throw new PayValidationError('invoice_not_found', 'Invoice not found.', 404);
    }
    if (invoice.status === 'paid' || invoice.status === 'cancelled' || invoice.status === 'expired') {
      throw new PayValidationError(
        'invoice_closed',
        `Invoice ${invoice.code} is already ${invoice.status}.`,
        409
      );
    }

    // Reuse an unexpired active Naira virtual account if already attached for the same asset
    const desiredLinqAsset: LinqOnrampAsset =
      opts?.asset ||
      (invoice.settlementChain === 'stellar'
        ? invoice.asset === 'XLM'
          ? 'xlm'
          : 'stellar'
        : 'sui');

    const desiredChain: PaymentSettlementChain = desiredLinqAsset === 'sui' ? 'sui' : 'stellar';
    const desiredSymbol: PaymentAssetSymbol = desiredLinqAsset === 'xlm' ? 'XLM' : 'USDC';

    if (
      invoice.nairaOrder &&
      invoice.nairaOrder.asset === desiredLinqAsset &&
      Date.parse(invoice.nairaOrder.expiresAt) > this.nowFn() + 30_000
    ) {
      return invoice;
    }

    // Keep invoice settlement rail synced when payer switches between Sui & Stellar on the Naira tab
    if (invoice.settlementChain !== desiredChain || invoice.asset !== desiredSymbol) {
      await this.switchInvoiceRail(invoice.id, {
        settlementChain: desiredChain,
        asset: desiredSymbol,
      });
    }

    const targetAddress =
      desiredLinqAsset === 'sui'
        ? invoice.recipientSuiAddress
        : invoice.recipientStellarAddress;
    if (!targetAddress) {
      throw new PayValidationError(
        'rail_unavailable',
        `@${invoice.recipientUsername} does not have a compatible ${desiredLinqAsset.toUpperCase()} wallet address for Naira settlement.`
      );
    }

    const cleanEmail = String(opts?.email || '').trim().toLowerCase();
    const cleanNin = String(opts?.nin || '').replace(/\D+/g, '');

    let customerRef =
      String(opts?.customerRef || '').trim() ||
      readEnv('LINQ_PUBLIC_PAY_CUSTOMER_REF') ||
      readEnv('LINQ_DEFAULT_CUSTOMER_REF');

    if (!customerRef && cleanEmail && typeof this.linq.resolveVerifiedCustomerRefForAlias === 'function') {
      customerRef =
        (await this.linq.resolveVerifiedCustomerRefForAlias(`email:${cleanEmail}`)) || '';
    }
    if (!customerRef && typeof this.linq.resolveVerifiedCustomerRefForAlias === 'function') {
      customerRef =
        (await this.linq.resolveVerifiedCustomerRefForAlias(`pay:${invoice.recipientUsername}`)) || '';
    }
    if (!customerRef) {
      customerRef = deriveLinqCustomerRef(cleanEmail || `pay:${invoice.recipientUsername}`);
    }

    if (cleanNin && typeof this.linq.ensureCustomerWithNin === 'function') {
      const kycRef = cleanEmail ? deriveLinqCustomerRef(cleanEmail) : customerRef;
      await this.linq.ensureCustomerWithNin({
        customerRef: kycRef,
        firstName: String(opts?.firstName || '').trim(),
        lastName: String(opts?.lastName || '').trim(),
        email: cleanEmail,
        phone: typeof opts?.phone === 'string' ? opts.phone.trim() : undefined,
        nin: cleanNin,
        aliasKeys: [`pay:${invoice.recipientUsername}`],
        sourceFlow: 'public_pay',
        ipAddress: opts?.ipAddress ?? null,
        userAgent: opts?.userAgent ?? null,
      });
      customerRef = kycRef;
    }

    const order = await this.linq.createB2BOnrampOrder({
      customerRef,
      asset: desiredLinqAsset,
      amountStableCoin: invoice.amount,
      walletAddress: targetAddress,
      currency: 'NGN',
      invoiceId: invoice.id,
      invoiceCode: invoice.code,
      recipientHandle: invoice.recipientHandle,
      sourceFlow: 'public_pay',
      ipAddress: opts?.ipAddress ?? null,
      userAgent: opts?.userAgent ?? null,
    });

    invoice.nairaOrder = {
      orderId: order.orderId,
      customerRef: order.customerRef,
      asset: order.asset,
      bankName: order.bankName,
      accountNumber: order.accountNumber,
      accountName: order.accountName,
      amountNgn: order.amountNgn,
      amountCrypto: order.amountStableCoin,
      rate: order.rate,
      fee: order.fee,
      ...(order.platformFee ? { platformFee: order.platformFee } : {}),
      expiresAt: order.expiresAt,
      rawStatus: order.status,
    };
    invoice.selectedRail = 'naira';
    invoice.status = 'awaiting_payment';
    invoice.updatedAt = new Date(this.nowFn()).toISOString();
    this.invoicesById.set(invoice.id, invoice);
    await this.persist();
    return invoice;
  }

  async attachCrossChainCheckout(
    invoiceId: string,
    opts: { originAsset: string; originChain?: string; refundAddress?: string }
  ): Promise<PaymentInvoiceRecord> {
    await this.hydrate();
    const invoice = this.invoicesById.get(String(invoiceId || '').trim());
    if (!invoice) {
      throw new PayValidationError('invoice_not_found', 'Invoice not found.', 404);
    }
    if (invoice.status === 'paid' || invoice.status === 'cancelled' || invoice.status === 'expired') {
      throw new PayValidationError(
        'invoice_closed',
        `Invoice ${invoice.code} is already ${invoice.status}.`,
        409
      );
    }

    const originAsset = String(opts.originAsset || '').trim();
    if (!originAsset) {
      throw new PayValidationError('unsupported_asset', 'originAsset is required for cross-chain checkout.');
    }

    const inferredOriginChainMap: Record<string, string> = {
      BNB: 'bsc',
      SOL: 'sol',
      ADA: 'cardano',
      BTC: 'btc',
      ETH: 'eth',
      XLM: 'stellar',
      SUI: 'sui',
      POL: 'pol',
      MATIC: 'pol',
      AVAX: 'avax',
      NEAR: 'near',
      TON: 'ton',
      TRX: 'tron',
      XRP: 'xrp',
      DOGE: 'doge',
    };
    const resolvedOriginChain = normalizeNearIntentsChain(
      opts.originChain || inferredOriginChainMap[originAsset.toUpperCase()] || ''
    );
    const explicitRefund = String(opts.refundAddress || '').trim();
    if (
      explicitRefund &&
      resolvedOriginChain &&
      !isAddressValidForNearIntentsChain(resolvedOriginChain, explicitRefund)
    ) {
      const hint = formatNearIntentsChainRefundHint(resolvedOriginChain);
      throw new PayValidationError(
        'refund_address_required',
        `Enter a valid ${hint} refund address, or leave it blank so NEAR Intents handles refunds automatically.`,
        400
      );
    }

    let effectiveRefundTo = explicitRefund;
    if (!effectiveRefundTo && resolvedOriginChain) {
      // Reuse an invoice address ONLY when it belongs to the exact origin chain.
      // For external chains (BNB/SOL/ADA/BTC/ETH/Base/Polygon/Arbitrum), leave `refundTo`
      // undefined so NearIntentsService seamlessly uses `refundType: 'INTENTS'` with a real
      // Ed25519 NEAR implicit account — zero friction for payers.
      const candidates: Array<string | null | undefined> = [];
      if (resolvedOriginChain === 'sui') candidates.push(invoice.recipientSuiAddress);
      if (resolvedOriginChain === 'stellar') candidates.push(invoice.recipientStellarAddress);
      if (resolvedOriginChain === toNearIntentsChainCode(invoice.settlementChain)) {
        candidates.push(invoice.recipientAddress);
      }
      for (const cand of candidates) {
        const clean = String(cand || '').trim();
        if (clean && isAddressValidForNearIntentsChain(resolvedOriginChain, clean)) {
          effectiveRefundTo = clean;
          break;
        }
      }
    }

    const destChainCode = toNearIntentsChainCode(invoice.settlementChain);
    const baseQuoteParams = {
      originAsset,
      originChain: opts.originChain,
      destinationAsset: invoice.asset,
      destinationChain: destChainCode,
      slippageBps: 100,
      recipient: invoice.recipientAddress,
      refundTo: effectiveRefundTo || undefined,
      stellarOwnerAddress: invoice.recipientStellarAddress || undefined,
      principalKey: `public_pay:${invoice.id}`,
    };

    // 1. Dry EXACT_OUTPUT probe discovers exact deposit needed (including bridge & platform charges).
    // 2. Round UP to at most 3 decimal places (e.g. 0.525414 -> 0.526) and lock a FLEX_INPUT quote
    //    so payers send a clean 3-decimal amount with zero dust shortfalls or mistyped 6-decimal digits.
    let quote: Awaited<ReturnType<NearIntentsService['requestQuote']>> | null = null;
    try {
      const dryProbe = await this.nearIntents.requestQuote({
        ...baseQuoteParams,
        amount: invoice.amount,
        swapType: 'EXACT_OUTPUT',
        dry: true,
      });
      const probeInNum = Number(dryProbe?.amountInFormatted || 0);
      if (Number.isFinite(probeInNum) && probeInNum > 0) {
        const cleanDepositStr = ceilCleanDepositAmount(
          probeInNum,
          dryProbe.originToken?.decimals ?? 6
        );
        const flexQuote = await this.nearIntents.requestQuote({
          ...baseQuoteParams,
          amount: cleanDepositStr,
          swapType: 'FLEX_INPUT',
          dry: false,
        });
        if (flexQuote?.depositAddress) {
          quote = flexQuote;
        }
      }
    } catch {
      // Fall back to direct live EXACT_OUTPUT quote if dry/FLEX_INPUT fails
    }

    if (!quote) {
      quote = await this.nearIntents.requestQuote({
        ...baseQuoteParams,
        amount: invoice.amount,
        swapType: 'EXACT_OUTPUT',
        dry: false,
      });
    }

    if (!quote.depositAddress) {
      throw new PayValidationError(
        'checkout_failed',
        'Cross-chain provider did not return a deposit address for this pair.',
        502
      );
    }

    const displayOriginAmount = ceilCleanDepositAmount(
      quote.amountInFormatted,
      quote.originToken?.decimals ?? 6
    );

    invoice.crossChainOrder = {
      depositAddress: quote.depositAddress,
      depositMemo: quote.depositMemo ?? null,
      originAsset: quote.originToken.symbol,
      originChain: quote.originToken.blockchain,
      originAmountFormatted:
        displayOriginAmount !== '0' ? displayOriginAmount : quote.amountInFormatted,
      destinationAsset: quote.destinationToken.symbol,
      destinationChain: quote.destinationToken.blockchain,
      destinationAmountFormatted: quote.amountOutFormatted,
      deadline: quote.deadline ?? null,
      rawStatus: 'PENDING_DEPOSIT',
      intentsExplorerUrl: `https://explorer.near-intents.org/transactions/${encodeURIComponent(quote.depositAddress)}`,
    };
    invoice.selectedRail = 'cross_chain';
    invoice.status = 'awaiting_payment';
    invoice.updatedAt = new Date(this.nowFn()).toISOString();
    this.invoicesById.set(invoice.id, invoice);
    await this.persist();
    return invoice;
  }

  private buildPaidInvoiceNotification(invoice: PaymentInvoiceRecord): SystemAlertWsPayload {
    const paidAmt = invoice.paidAmount ?? invoice.amount;
    const paidAsset = invoice.paidAsset ?? invoice.asset;
    const railLabel =
      invoice.paidRail === 'naira'
        ? '₦ Naira Bank (Linq)'
        : invoice.paidRail === 'cross_chain'
          ? 'Cross-Chain (NEAR Intents)'
          : `${(invoice.paidRail || invoice.settlementChain).toUpperCase()} On-Chain`;
    const ngnDetail =
      invoice.nairaOrder?.amountNgn
        ? ` (₦${Number(invoice.nairaOrder.amountNgn).toLocaleString('en-NG', { maximumFractionDigits: 2 })})`
        : '';
    const payerPart = invoice.payerName ? ` from ${invoice.payerName}` : '';
    const summary = `Received ${paidAmt} ${paidAsset}${ngnDetail}${payerPart} via ${railLabel} · ${invoice.code}.`;
    const chain: 'sui' | 'stellar' =
      invoice.settlementChain === 'stellar' ? 'stellar' : 'sui';
    return {
      id: `pay-received-${invoice.id}`,
      chain,
      source: 'system_bg',
      kind: 'system_notice',
      severity: 'info',
      title: `Payment Received: ${paidAmt} ${paidAsset}`,
      summary,
      body: summary,
      createdAt: invoice.paidAt || invoice.updatedAt || new Date().toISOString(),
      symbol: paidAsset,
      primaryUrl: `/pay/@${invoice.recipientUsername}/${invoice.id}`,
    };
  }

  private async notifyRecipientOfPaidInvoice(invoice: PaymentInvoiceRecord): Promise<void> {
    const alert = this.buildPaidInvoiceNotification(invoice);
    let recipientGmail: string | null = null;
    if (!this.disablePersistence) {
      const rec =
        (invoice.recipientSuiAddress
          ? await getUserRecordByAddressOrEmail(invoice.recipientSuiAddress).catch(() => null)
          : null) ||
        (invoice.recipientAddress
          ? await getUserRecordByAddressOrEmail(invoice.recipientAddress).catch(() => null)
          : null);
      recipientGmail = rec?.gmail_email || null;
    }

    this.vaultGateway?.sendUserSystemAlert(
      {
        gmail: recipientGmail,
        address: invoice.recipientAddress,
        identityId: invoice.recipientSuiAddress || invoice.recipientAddress,
        addresses: [
          invoice.recipientSuiAddress,
          invoice.recipientStellarAddress,
          invoice.recipientSolanaAddress,
          invoice.recipientEvmAddress,
          invoice.recipientCardanoAddress,
          invoice.recipientAddress,
        ],
      },
      alert
    );

    if (!this.disablePersistence) {
      const paidAmt = invoice.paidAmount ?? invoice.amount;
      const paidAsset = invoice.paidAsset ?? invoice.asset;
      void recordVaultTransaction({
        txDigest: invoice.txHash || `pay:${invoice.id}`,
        identityId: invoice.recipientSuiAddress || invoice.recipientAddress,
        userAddress: invoice.recipientAddress || null,
        userGmail: recipientGmail,
        protocol: invoice.paidRail === 'naira' ? 'naira_linq' : 'pay_link',
        action: invoice.paidRail === 'naira' ? 'naira_pay_received' : 'pay_link_received',
        category: 'receive',
        direction: 'IN',
        status: 'SUCCESS',
        assetSymbol: paidAsset,
        amountFormatted: `+${paidAmt} ${paidAsset}`,
        counterpartyHandle: invoice.payerName || invoice.nairaOrder?.bankName || 'Pay Link Payer',
        summary: alert.summary,
        suiscanUrl: invoice.explorerUrl || `/pay/@${invoice.recipientUsername}/${invoice.id}`,
        executedAt: invoice.paidAt || invoice.updatedAt || undefined,
        metadata: {
          invoiceId: invoice.id,
          invoiceCode: invoice.code,
          receiptUrl: `/pay/@${invoice.recipientUsername}/${invoice.id}`,
          paidRail: invoice.paidRail,
          nairaOrder: invoice.nairaOrder ?? null,
          memo: invoice.memo ?? null,
          payerName: invoice.payerName ?? null,
        },
      }).catch(() => {});
    }
  }

  /** Lists ephemeral (<72h) payment-received notifications for a recipient handle. */
  async listRecentPaymentNotifications(username: string): Promise<SystemAlertWsPayload[]> {
    const clean = normalizePayUsername(username);
    if (!clean) return [];
    const invoices = await this.listInvoicesForRecipient(clean);
    const now = this.nowFn();
    return invoices
      .filter(
        (inv) =>
          inv.status === 'paid' &&
          !isWatcherNotificationExpired(inv.paidAt || inv.updatedAt, now)
      )
      .slice(0, 25)
      .map((inv) => this.buildPaidInvoiceNotification(inv));
  }

  private markInvoicePaid(
    invoice: PaymentInvoiceRecord,
    settlement: {
      rail: PaymentRailKind;
      txHash: string | null;
      explorerUrl: string | null;
      paidAmount?: number;
      paidAsset?: string;
    }
  ): PaymentInvoiceRecord {
    const wasPaid = invoice.status === 'paid';
    const nowIso = new Date(this.nowFn()).toISOString();
    invoice.status = 'paid';
    invoice.paidAt = nowIso;
    invoice.updatedAt = nowIso;
    invoice.paidRail = settlement.rail;
    invoice.txHash = settlement.txHash;
    invoice.explorerUrl =
      settlement.explorerUrl ||
      buildExplorerUrl(invoice.settlementChain, invoice.settlementNetwork, settlement.txHash);
    invoice.paidAmount = settlement.paidAmount ?? invoice.amount;
    invoice.paidAsset = settlement.paidAsset ?? invoice.asset;
    this.invoicesById.set(invoice.id, invoice);
    if (!wasPaid) {
      if (invoice.settlementChain === 'sui' && invoice.recipientAddress?.startsWith('0x')) {
        triggerAutoStageVaultIncoming(invoice.recipientAddress, 'pay_invoice_settled', {
          followUpDelayMs: 2_500,
        });
      }
      if (invoice.settlementChain === 'sui' || invoice.settlementChain === 'stellar') {
        const assetNorm = String(invoice.paidAsset ?? invoice.asset).toUpperCase();
        const billAsset: 'USDC' | 'USDT' | 'SUI' | 'XLM' =
          assetNorm === 'USDT' ? 'USDT' : assetNorm === 'SUI' ? 'SUI' : assetNorm === 'XLM' ? 'XLM' : 'USDC';
        notifyIncomingVaultFunds({
          identityId: invoice.recipientSuiAddress || invoice.recipientAddress,
          recipientAddress: invoice.recipientAddress,
          chain: invoice.settlementChain,
          asset: billAsset,
          amount: Number(invoice.paidAmount ?? invoice.amount),
          txHash: invoice.txHash,
          sourceLabel: 'Pay Link Receipt',
        });
      }
      void this.notifyRecipientOfPaidInvoice(invoice).catch(() => {});
    }
    return invoice;
  }

  private async detectDirectSuiSettlement(
    invoice: PaymentInvoiceRecord
  ): Promise<{ txHash: string | null; paidAmount: number } | null> {
    const network = (invoice.settlementNetwork || getSuiNetwork()) as SuiNetworkId;
    const rpcUrl = getSuiRpcUrl(network);
    if (!rpcUrl) return null;

    const targetCoinKey = normalizeSuiCoinTypeKey(getSuiCoinTypeForAsset(invoice.asset, network));
    const expectedRaw = decimalAmountToRawBigInt(invoice.amount, invoice.decimals);
    const minAcceptableRaw = (expectedRaw * 995n) / 1000n;
    const recipientNorm = normalizeSuiFullAddress(invoice.recipientAddress);
    if (!recipientNorm) return null;

    // 1. Check recent incoming transactions with balanceChanges for an exact digest match
    try {
      const res = await this.fetchImpl(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'suix_queryTransactionBlocks',
          params: [
            {
              filter: { ToAddress: recipientNorm },
              options: { showBalanceChanges: true, showEffects: true },
            },
            null,
            10,
            true,
          ],
        }),
        signal: AbortSignal.timeout(8_000),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          result?: {
            data?: Array<{
              digest?: string;
              timestampMs?: string;
              effects?: { status?: { status?: string } };
              balanceChanges?: Array<{
                owner?: { AddressOwner?: string } | string;
                coinType?: string;
                amount?: string;
              }>;
            }>;
          };
        };
        const txs = json?.result?.data ?? [];
        for (const tx of txs) {
          if (tx.effects?.status?.status && tx.effects.status.status !== 'success') continue;
          const tsMs = Number(tx.timestampMs ?? 0);
          if (tsMs > 0 && tsMs < invoice.baselineCheckedAtMs - 5_000) continue;

          const changes = Array.isArray(tx.balanceChanges) ? tx.balanceChanges : [];
          let totalIncomingRaw = 0n;
          for (const ch of changes) {
            const ownerAddr =
              typeof ch.owner === 'string'
                ? normalizeSuiFullAddress(ch.owner)
                : normalizeSuiFullAddress(ch.owner?.AddressOwner);
            if (ownerAddr !== recipientNorm) continue;
            if (normalizeSuiCoinTypeKey(ch.coinType || '') !== targetCoinKey) continue;
            const delta = BigInt(ch.amount || '0');
            if (delta > 0n) totalIncomingRaw += delta;
          }
          if (totalIncomingRaw >= minAcceptableRaw && totalIncomingRaw > 0n) {
            const divisor = 10 ** invoice.decimals;
            return {
              txHash: tx.digest || null,
              paidAmount: Number((Number(totalIncomingRaw) / divisor).toFixed(6)),
            };
          }
        }
      }
    } catch {
      // Fall through to balance delta check
    }

    // 2. Fallback: direct balance delta check against invoice creation snapshot
    if (invoice.baselineBalanceRaw !== null) {
      const currentRaw = await this.fetchSuiBalanceRaw(recipientNorm, invoice.asset, network);
      if (currentRaw !== null) {
        const delta = currentRaw - BigInt(invoice.baselineBalanceRaw);
        if (delta >= minAcceptableRaw && delta > 0n) {
          const divisor = 10 ** invoice.decimals;
          return {
            txHash: null,
            paidAmount: Number((Number(delta) / divisor).toFixed(6)),
          };
        }
      }
    }

    return null;
  }

  private async detectDirectStellarSettlement(
    invoice: PaymentInvoiceRecord
  ): Promise<{ txHash: string | null; paidAmount: number } | null> {
    const network = (invoice.settlementNetwork || getStellarNetwork()) as 'mainnet' | 'testnet';
    const envCfg = getStellarEnvironmentConfig(network);
    const horizonUrl = (envCfg.horizonUrl || getStellarHorizonUrl(network) || '').replace(/\/+$/, '');
    if (!horizonUrl || !isValidStellarAccountId(invoice.recipientAddress)) return null;

    const minAmount = invoice.amount * 0.995;
    const createdMs = Date.parse(invoice.createdAt) - 5_000;

    try {
      const res = await this.fetchImpl(
        `${horizonUrl}/accounts/${encodeURIComponent(invoice.recipientAddress)}/payments?order=desc&limit=15&join=transactions`,
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(8_000),
        }
      );
      if (!res.ok) return null;
      const json = (await res.json()) as {
        _embedded?: {
          records?: Array<{
            type?: string;
            to?: string;
            account?: string;
            amount?: string;
            starting_balance?: string;
            asset_type?: string;
            asset_code?: string;
            created_at?: string;
            transaction_hash?: string;
            transaction_successful?: boolean;
            transaction?: { memo?: string };
          }>;
        };
      };
      const records = json?._embedded?.records ?? [];
      const matches: Array<{ txHash: string; amount: number; memoMatched: boolean }> = [];

      for (const rec of records) {
        if (rec.transaction_successful === false) continue;
        const recMs = Date.parse(rec.created_at || '');
        if (Number.isFinite(recMs) && recMs < createdMs) continue;

        const isPaymentToUs =
          (rec.type === 'payment' && rec.to === invoice.recipientAddress) ||
          (rec.type === 'create_account' && rec.account === invoice.recipientAddress);
        if (!isPaymentToUs) continue;

        const isExpectedAsset =
          invoice.asset === 'XLM'
            ? rec.type === 'create_account' || rec.asset_type === 'native'
            : rec.asset_type !== 'native' &&
              String(rec.asset_code || '').toUpperCase() === invoice.asset;
        if (!isExpectedAsset) continue;

        const paidAmt = Number(rec.type === 'create_account' ? rec.starting_balance : rec.amount);
        if (!Number.isFinite(paidAmt) || paidAmt < minAmount) continue;

        const txMemo = String(rec.transaction?.memo || '').trim().toUpperCase();
        matches.push({
          txHash: String(rec.transaction_hash || ''),
          amount: Number(paidAmt.toFixed(6)),
          memoMatched: txMemo === invoice.code.toUpperCase(),
        });
      }

      if (matches.length > 0) {
        const best = matches.find((m) => m.memoMatched) || matches[0]!;
        return {
          txHash: best.txHash || null,
          paidAmount: best.amount,
        };
      }
    } catch {
      // Non-fatal; retry on next poll
    }

    return null;
  }

  /**
   * Checks all active settlement rails for an invoice and automatically closes it
   * (`status = 'paid'`) as soon as payment confirms on-chain or via Linq / NEAR Intents.
   */
  async checkAndAutoCloseInvoice(invoiceId: string): Promise<{
    invoice: PaymentInvoiceRecord;
    justClosed: boolean;
  }> {
    await this.hydrate();
    const invoice = this.invoicesById.get(String(invoiceId || '').trim());
    if (!invoice) {
      throw new PayValidationError('invoice_not_found', 'Invoice not found.', 404);
    }

    // Paid & cancelled invoices are terminal and immutable
    if (invoice.status === 'paid' || invoice.status === 'cancelled') {
      return { invoice, justClosed: false };
    }

    // 1. Check active Linq Naira rail
    if (invoice.nairaOrder) {
      try {
        const linqStatus = await this.linq.getB2BOnrampStatus({
          customerRef: invoice.nairaOrder.customerRef,
          orderId: invoice.nairaOrder.orderId,
        });
        invoice.nairaOrder.rawStatus = linqStatus.status;
        if (linqStatus.completed) {
          const settleChain: PaymentSettlementChain =
            invoice.nairaOrder.asset === 'sui' ? 'sui' : 'stellar';
          const settleNet = settleChain === 'sui' ? getSuiNetwork() : getStellarNetwork();
          this.markInvoicePaid(invoice, {
            rail: 'naira',
            txHash: linqStatus.txHash || null,
            explorerUrl: buildExplorerUrl(settleChain, settleNet, linqStatus.txHash || null),
            paidAmount: linqStatus.amount || invoice.amount,
            paidAsset: invoice.nairaOrder.asset === 'xlm' ? 'XLM' : 'USDC',
          });
          await this.persist();
          return { invoice, justClosed: true };
        }
        if (
          linqStatus.status === 'fiat received' ||
          linqStatus.status.startsWith('processing:') ||
          linqStatus.status === 'crypto confirmed'
        ) {
          invoice.status = 'confirming';
          invoice.updatedAt = new Date(this.nowFn()).toISOString();
        }
      } catch {
        // Non-fatal: continue checking direct rails
      }
    }

    // 2. Check active NEAR Intents cross-chain rail
    if (invoice.crossChainOrder) {
      try {
        const niStatus = await this.nearIntents.getSwapStatus({
          depositAddress: invoice.crossChainOrder.depositAddress,
          depositMemo: invoice.crossChainOrder.depositMemo,
        });
        invoice.crossChainOrder.rawStatus = niStatus.status;
        invoice.crossChainOrder.depositedAmountFormatted =
          niStatus.depositedAmountFormatted ?? invoice.crossChainOrder.depositedAmountFormatted ?? null;
        invoice.crossChainOrder.minAmountInFormatted =
          niStatus.minAmountInFormatted ?? invoice.crossChainOrder.minAmountInFormatted ?? null;
        invoice.crossChainOrder.refundedAmountFormatted =
          niStatus.refundedAmountFormatted ?? invoice.crossChainOrder.refundedAmountFormatted ?? null;
        invoice.crossChainOrder.refundReason =
          niStatus.refundReason ?? invoice.crossChainOrder.refundReason ?? null;
        invoice.crossChainOrder.intentsExplorerUrl =
          niStatus.intentsExplorerUrl ||
          invoice.crossChainOrder.intentsExplorerUrl ||
          `https://explorer.near-intents.org/transactions/${encodeURIComponent(invoice.crossChainOrder.depositAddress)}`;
        invoice.crossChainOrder.phaseLabel = niStatus.phaseLabel ?? null;
        if (niStatus.originTxHashes?.[0]) {
          invoice.crossChainOrder.originTxHash = niStatus.originTxHashes[0];
        }
        if (niStatus.status === 'SUCCESS') {
          const txHash =
            niStatus.destinationTxHashes?.[0] || niStatus.originTxHashes?.[0] || null;
          this.markInvoicePaid(invoice, {
            rail: 'cross_chain',
            txHash,
            explorerUrl: buildExplorerUrl(
              invoice.settlementChain,
              invoice.settlementNetwork,
              txHash
            ),
            paidAmount: invoice.amount,
            paidAsset: invoice.asset,
          });
          await this.persist();
          return { invoice, justClosed: true };
        }
        if (niStatus.status === 'KNOWN_DEPOSIT_TX' || niStatus.status === 'PROCESSING') {
          invoice.status = 'confirming';
          invoice.updatedAt = new Date(this.nowFn()).toISOString();
        }
      } catch {
        // Non-fatal: continue checking direct rails
      }
    }

    // 3. Check direct on-chain settlement across Sui, Stellar, EVM, and Cardano
    let directHit: { txHash: string | null; paidAmount: number } | null = null;
    if (invoice.settlementChain === 'sui') {
      directHit = await this.detectDirectSuiSettlement(invoice);
    } else if (invoice.settlementChain === 'stellar') {
      directHit = await this.detectDirectStellarSettlement(invoice);
    } else if (isEvmSettlementChain(invoice.settlementChain)) {
      directHit = await this.evmRail.detectIncomingTransfer({
        chain: invoice.settlementChain,
        recipientAddress: invoice.recipientAddress,
        asset: invoice.asset,
        expectedAmount: invoice.amount,
        baselineBalanceRaw: invoice.baselineBalanceRaw,
      });
    } else if (invoice.settlementChain === 'cardano') {
      directHit = await this.cardanoRail.detectIncomingAdaTransfer({
        recipientAddress: invoice.recipientAddress,
        expectedAda: invoice.amount,
        baselineLovelace: invoice.baselineBalanceRaw,
        createdAfterMs: invoice.baselineCheckedAtMs,
      });
    }

    if (directHit) {
      this.markInvoicePaid(invoice, {
        rail: invoice.settlementChain,
        txHash: directHit.txHash,
        explorerUrl: buildExplorerUrl(
          invoice.settlementChain,
          invoice.settlementNetwork,
          directHit.txHash
        ),
        paidAmount: directHit.paidAmount,
        paidAsset: invoice.asset,
      });
      await this.persist();
      return { invoice, justClosed: true };
    }

    // 4. Auto-expire unpaid invoice once past deadline
    if (this.nowFn() > Date.parse(invoice.expiresAt) && invoice.status !== 'confirming') {
      invoice.status = 'expired';
      invoice.updatedAt = new Date(this.nowFn()).toISOString();
      this.invoicesById.set(invoice.id, invoice);
      await this.persist();
      return { invoice, justClosed: false };
    }

    await this.persist();
    return { invoice, justClosed: false };
  }

  /** Instant webhook hook called when Linq delivers `order.completed`. */
  async handleLinqWebhookSettlement(params: {
    orderId: string;
    status: string;
    txHash?: string | null;
    amountStableCoin?: number;
  }): Promise<PaymentInvoiceRecord | null> {
    await this.hydrate();
    const targetOrderId = String(params.orderId || '').trim();
    if (!targetOrderId) return null;

    for (const invoice of this.invoicesById.values()) {
      if (invoice.nairaOrder?.orderId !== targetOrderId) continue;
      invoice.nairaOrder.rawStatus = params.status;
      if (params.status === 'completed' && invoice.status !== 'paid') {
        const settleChain: PaymentSettlementChain =
          invoice.nairaOrder.asset === 'sui' ? 'sui' : 'stellar';
        const settleNet = settleChain === 'sui' ? getSuiNetwork() : getStellarNetwork();
        this.markInvoicePaid(invoice, {
          rail: 'naira',
          txHash: params.txHash || null,
          explorerUrl: buildExplorerUrl(settleChain, settleNet, params.txHash || null),
          paidAmount: params.amountStableCoin || invoice.amount,
          paidAsset: invoice.nairaOrder.asset === 'xlm' ? 'XLM' : 'USDC',
        });
        await this.persist();
        return invoice;
      }
      invoice.updatedAt = new Date(this.nowFn()).toISOString();
      await this.persist();
      return invoice;
    }
    return null;
  }

  async cancelInvoice(
    invoiceId: string,
    caller: { principal?: string | null; username?: string | null }
  ): Promise<PaymentInvoiceRecord> {
    await this.hydrate();
    const invoice = this.invoicesById.get(String(invoiceId || '').trim());
    if (!invoice) {
      throw new PayValidationError('invoice_not_found', 'Invoice not found.', 404);
    }
    const callerUser = caller.username ? normalizePayUsername(caller.username) : '';
    const isOwner =
      (callerUser && callerUser === invoice.recipientUsername) ||
      (caller.principal && invoice.createdByPrincipal && caller.principal === invoice.createdByPrincipal);
    if (!isOwner) {
      throw new PayValidationError(
        'unauthorized',
        'Only the invoice recipient or creator can cancel this invoice.',
        403
      );
    }
    if (invoice.status === 'paid') {
      throw new PayValidationError('invoice_closed', 'Paid invoices cannot be cancelled.', 409);
    }
    invoice.status = 'cancelled';
    invoice.updatedAt = new Date(this.nowFn()).toISOString();
    this.invoicesById.set(invoice.id, invoice);
    await this.persist();
    return invoice;
  }
}
