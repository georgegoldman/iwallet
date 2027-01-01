import fs from 'node:fs';
import { normalizeSuiAddress } from '@mysten/sui/utils';
import type { Transaction, TransactionObjectArgument } from '@mysten/sui/transactions';
import {
  getCardanoFeeTreasuryAddress,
  getEvmFeeTreasuryAddress,
  getPlatformFeeConfig,
  getStellarFeeTreasuryAddress,
  getSuiFeeTreasuryAddress,
  getSuiNetwork,
  type SuiNetworkId,
} from '../utils/constants.js';

export type PlatformFeeChain = 'sui' | 'stellar' | 'polygon' | 'cardano' | 'hyperliquid';

export type PlatformFeeServiceKind =
  | 'spot_swap'
  | 'transfer'
  | 'bulk_payout'
  | 'perps'
  | 'prediction'
  | 'stellar_vault'
  | 'nft_trade'
  | 'naira_onramp'
  | 'naira_offramp'
  | 'bill_payment'
  | 'other';

export interface PlatformFeeTierResolutionParams {
  notionalUsd?: number | null;
  service?: PlatformFeeServiceKind;
  feePctOverride?: number;
}

export interface ResolvedTieredPlatformFee {
  enabled: boolean;
  tierId: string;
  notionalUsd: number | null;
  feeUsd: number | null;
  effectiveRatePct: number;
  effectiveRateBps: number;
  effectiveRatePpm: bigint;
  cappedAtUsd: number | null;
}

export type PlatformFeeComputeOptions = number | PlatformFeeTierResolutionParams;

export interface PlatformFeeCalculationBigInt {
  enabled: boolean;
  tierId: string;
  notionalUsd: number | null;
  cappedAtUsd: number | null;
  ratePct: number;
  rateBps: number;
  ratePpm: bigint;
  grossRaw: bigint;
  feeRaw: bigint;
  netRaw: bigint;
}

export interface PlatformFeeCalculationFloat {
  enabled: boolean;
  tierId: string;
  notionalUsd: number | null;
  cappedAtUsd: number | null;
  ratePct: number;
  rateBps: number;
  ratePpm: number;
  grossAmount: number;
  feeAmount: number;
  netAmount: number;
}

export interface PlatformFeeReceipt {
  enabled: boolean;
  tierId: string;
  notionalUsd: number | null;
  cappedAtUsd?: number | null;
  ratePct: number;
  rateBps: number;
  ratePpm: number;
  chain: PlatformFeeChain;
  environment?: string;
  service: PlatformFeeServiceKind;
  asset: string;
  decimals: number;
  grossAmount: number;
  feeAmount: number;
  netAmount: number;
  grossRaw: string;
  feeRaw: string;
  netRaw: string;
  treasuryAddress: string | null;
  collectedOnChain: boolean;
  txDigest?: string | null;
  reference?: string | null;
  timestamp: string;
}

const FEE_LEDGER_FILE = '/tmp/iwallet-platform-fees.json';
const MAX_STORED_FEE_EVENTS = 500;
const PPM_DENOMINATOR = 1_000_000n;

const USD_STABLE_SYMBOLS = new Set([
  'USD',
  'USDC',
  'DBUSDC',
  'USDT',
  'DBUSDT',
  'SUIUSDT',
  'BUCK',
  'AUSD',
  'FDUSD',
  'USDY',
  'PYUSD',
  'DAI',
  'USDE',
  'USDS',
]);

const COINGECKO_SYMBOL_IDS: Record<string, string> = {
  SUI: 'sui',
  SOL: 'solana',
  XLM: 'stellar',
  ADA: 'cardano',
  DEEP: 'deepbook',
  WAL: 'walrus-2',
  CETUS: 'cetus-protocol',
  BLUE: 'bluefin',
  NAVX: 'navi-protocol',
  SCA: 'scallop-2',
  NS: 'suins-token',
  SEND: 'suilend',
  AFSUI: 'aftermath-staked-sui',
  HASUI: 'haedal-staked-sui',
  VSUI: 'volo-staked-sui',
  LOFI: 'lofi-2',
  BLUB: 'blub',
  HIPPO: 'sudeng',
  FUD: 'fud-the-pug',
  TURBOS: 'turbos-finance',
  FLOWX: 'flowx-finance',
  ETH: 'ethereum',
  WETH: 'ethereum',
  BTC: 'bitcoin',
  WBTC: 'bitcoin',
  LBTC: 'bitcoin',
  SBTC: 'bitcoin',
  XBTC: 'bitcoin',
  TBTC: 'bitcoin',
  DBTC: 'bitcoin',
  JUP: 'jupiter-exchange-solana',
  BONK: 'bonk',
  WIF: 'dogwifcoin',
};

const NOTIONAL_PRICE_CACHE_TTL_MS = 60_000;
const notionalPriceCache = new Map<string, { priceUsd: number; fetchedAtMs: number }>();

export function isUsdStableAssetSymbol(symbol?: string | null): boolean {
  const clean = String(symbol || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return USD_STABLE_SYMBOLS.has(clean);
}

/**
 * Zero-latency synchronous notional USD estimator for stablecoins or already-known USD prices.
 * Returns `null` when a live USD quote isn't available synchronously (safe Tier-1 fallback).
 */
export function estimateAssetNotionalUsdSync(
  symbol: string,
  amount: number,
  priceUsdHint?: number | null
): number | null {
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (priceUsdHint !== undefined && priceUsdHint !== null && Number.isFinite(priceUsdHint) && priceUsdHint > 0) {
    return Number((amount * priceUsdHint).toFixed(6));
  }
  const clean = String(symbol || '').trim().toUpperCase();
  if (isUsdStableAssetSymbol(clean)) {
    return Number(amount.toFixed(6));
  }
  const cached = notionalPriceCache.get(clean);
  if (cached && Date.now() - cached.fetchedAtMs < NOTIONAL_PRICE_CACHE_TTL_MS) {
    return Number((amount * cached.priceUsd).toFixed(6));
  }
  return null;
}

/**
 * Resolves the live USD unit price for ANY Sui token (stablecoins, majors like BTC/ETH/SUI,
 * Sui ecosystem tokens like LOFI/DEEP/WAL/CETUS, or arbitrary Sui DEX tokens via DexScreener).
 * Returns `null` (fail-closed) when no verified live USD price can be retrieved.
 */
export async function resolveTokenUnitPriceUsdLive(params: {
  symbol: string;
  coinType?: string | null;
  priceUsdHint?: number | null;
  timeoutMs?: number;
}): Promise<number | null> {
  if (
    params.priceUsdHint !== undefined &&
    params.priceUsdHint !== null &&
    Number.isFinite(params.priceUsdHint) &&
    params.priceUsdHint > 0
  ) {
    return params.priceUsdHint;
  }
  const cleanSym = String(params.symbol || '').trim().replace(/^\$/, '').toUpperCase();
  if (isUsdStableAssetSymbol(cleanSym)) {
    return 1;
  }

  const coinTypeClean = String(params.coinType || '').trim();
  const cacheKeys = [
    coinTypeClean ? `ct:${coinTypeClean.toLowerCase()}` : '',
    cleanSym ? `sym:${cleanSym}` : '',
  ].filter(Boolean);
  for (const key of cacheKeys) {
    const cached = notionalPriceCache.get(key);
    if (cached && Date.now() - cached.fetchedAtMs < NOTIONAL_PRICE_CACHE_TTL_MS) {
      return cached.priceUsd;
    }
  }
  if (cleanSym) {
    const legacyCached = notionalPriceCache.get(cleanSym);
    if (legacyCached && Date.now() - legacyCached.fetchedAtMs < NOTIONAL_PRICE_CACHE_TTL_MS) {
      return legacyCached.priceUsd;
    }
  }

  if (process.env.NODE_TEST_CONTEXT) return null;

  const timeoutMs = Math.max(500, Math.min(3_500, params.timeoutMs ?? 2_000));
  const remember = (px: number) => {
    const entry = { priceUsd: px, fetchedAtMs: Date.now() };
    if (cleanSym) {
      notionalPriceCache.set(cleanSym, entry);
      notionalPriceCache.set(`sym:${cleanSym}`, entry);
    }
    if (coinTypeClean) {
      notionalPriceCache.set(`ct:${coinTypeClean.toLowerCase()}`, entry);
    }
  };

  // 1. CoinGecko Simple Price API for known major & Sui ecosystem tokens
  const cgId = COINGECKO_SYMBOL_IDS[cleanSym];
  if (cgId) {
    try {
      const res = await fetch(
        `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(cgId)}&vs_currencies=usd`,
        { signal: AbortSignal.timeout(timeoutMs) }
      );
      if (res.ok) {
        const json = (await res.json()) as Record<string, { usd?: number }>;
        const px = Number(json?.[cgId]?.usd ?? NaN);
        if (Number.isFinite(px) && px > 0) {
          remember(px);
          return px;
        }
      }
    } catch {
      // Fall through to DexScreener
    }
  }

  // 2. Coinbase public spot price fallback for majors (resilient when CoinGecko rate-limits 429)
  const coinbaseSym =
    cleanSym === 'WBTC' || cleanSym === 'LBTC' || cleanSym === 'SBTC' || cleanSym === 'XBTC' || cleanSym === 'TBTC' || cleanSym === 'DBTC'
      ? 'BTC'
      : cleanSym === 'WETH'
        ? 'ETH'
        : cleanSym === 'SUI' || cleanSym === 'BTC' || cleanSym === 'ETH' || cleanSym === 'SOL' || cleanSym === 'XLM' || cleanSym === 'ADA'
          ? cleanSym
          : '';
  if (coinbaseSym) {
    try {
      const res = await fetch(
        `https://api.coinbase.com/v2/prices/${encodeURIComponent(coinbaseSym)}-USD/spot`,
        { signal: AbortSignal.timeout(timeoutMs) }
      );
      if (res.ok) {
        const json = (await res.json()) as { data?: { amount?: string | number } };
        const px = Number(json?.data?.amount ?? NaN);
        if (Number.isFinite(px) && px > 0) {
          remember(px);
          return px;
        }
      }
    } catch {
      // Fall through to DexScreener
    }
  }

  // 3. DexScreener live Sui pool USD price by exact Move Coin<T> type (covers LOFI, meme coins, wrapped BTC, etc.)
  if (coinTypeClean && coinTypeClean.includes('::')) {
    try {
      const res = await fetch(
        `https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(coinTypeClean)}`,
        { signal: AbortSignal.timeout(timeoutMs) }
      );
      if (res.ok) {
        const json = (await res.json()) as {
          pairs?: Array<{
            chainId?: string;
            priceUsd?: string | number;
            liquidity?: { usd?: number };
          }>;
        };
        const suiPairs = (Array.isArray(json?.pairs) ? json.pairs : [])
          .filter(
            (p) =>
              String(p?.chainId || '').toLowerCase() === 'sui' &&
              Number.isFinite(Number(p?.priceUsd)) &&
              Number(p?.priceUsd) > 0
          )
          .sort((a, b) => Number(b?.liquidity?.usd ?? 0) - Number(a?.liquidity?.usd ?? 0));
        const bestPx = Number(suiPairs[0]?.priceUsd ?? NaN);
        if (Number.isFinite(bestPx) && bestPx > 0) {
          remember(bestPx);
          return bestPx;
        }
      }
    } catch {
      // Non-fatal
    }
  }

  // 4. DexScreener Sui symbol search fallback (covers ticker-only calls when CoinGecko is rate-limited)
  if (cleanSym && /^[A-Z0-9]{2,14}$/.test(cleanSym)) {
    try {
      const res = await fetch(
        `https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(`${cleanSym} sui`)}`,
        { signal: AbortSignal.timeout(timeoutMs) }
      );
      if (res.ok) {
        const json = (await res.json()) as {
          pairs?: Array<{
            chainId?: string;
            baseToken?: { symbol?: string };
            priceUsd?: string | number;
            liquidity?: { usd?: number };
          }>;
        };
        const suiPairs = (Array.isArray(json?.pairs) ? json.pairs : [])
          .filter(
            (p) =>
              String(p?.chainId || '').toLowerCase() === 'sui' &&
              String(p?.baseToken?.symbol || '').trim().replace(/^\$/, '').toUpperCase() === cleanSym &&
              Number.isFinite(Number(p?.priceUsd)) &&
              Number(p?.priceUsd) > 0
          )
          .sort((a, b) => Number(b?.liquidity?.usd ?? 0) - Number(a?.liquidity?.usd ?? 0));
        const bestPx = Number(suiPairs[0]?.priceUsd ?? NaN);
        if (Number.isFinite(bestPx) && bestPx > 0) {
          remember(bestPx);
          return bestPx;
        }
      }
    } catch {
      // Non-fatal
    }
  }

  return null;
}

/**
 * Best-effort, fast-timeout cached USD notional lookup for non-stablecoin assets.
 * Never throws and skips external network fetches under `NODE_TEST_CONTEXT` so unit tests
 * stay deterministic and fast; falls back to `null` if unavailable.
 */
export async function resolveAssetNotionalUsd(params: {
  symbol: string;
  coinType?: string | null;
  amount: number;
  priceUsdHint?: number | null;
  timeoutMs?: number;
}): Promise<number | null> {
  const syncEstimate = estimateAssetNotionalUsdSync(
    params.symbol,
    params.amount,
    params.priceUsdHint
  );
  if (syncEstimate !== null) return syncEstimate;
  if (!Number.isFinite(params.amount) || params.amount <= 0) return null;

  const unitPx = await resolveTokenUnitPriceUsdLive({
    symbol: params.symbol,
    coinType: params.coinType,
    priceUsdHint: params.priceUsdHint,
    timeoutMs: params.timeoutMs,
  });
  if (unitPx === null || !Number.isFinite(unitPx) || unitPx <= 0) return null;
  return Number((params.amount * unitPx).toFixed(6));
}

interface StoredFeeLedger {
  events: PlatformFeeReceipt[];
}

function readLedger(): StoredFeeLedger {
  try {
    if (!fs.existsSync(FEE_LEDGER_FILE)) return { events: [] };
    const parsed = JSON.parse(fs.readFileSync(FEE_LEDGER_FILE, 'utf8'));
    return {
      events: Array.isArray(parsed?.events) ? (parsed.events as PlatformFeeReceipt[]) : [],
    };
  } catch {
    return { events: [] };
  }
}

function writeLedger(ledger: StoredFeeLedger): void {
  try {
    fs.writeFileSync(
      FEE_LEDGER_FILE,
      JSON.stringify({ events: ledger.events.slice(-MAX_STORED_FEE_EVENTS) }, null, 2),
      { mode: 0o600 }
    );
  } catch {
    // Non-fatal in read-only or ephemeral test environments
  }
}

function normalizeComputeOptions(
  optsOrOverride?: PlatformFeeComputeOptions
): PlatformFeeTierResolutionParams {
  if (typeof optsOrOverride === 'number') {
    return { feePctOverride: optsOrOverride };
  }
  return optsOrOverride ?? {};
}

/**
 * Pure USD-notional progressive tier resolver (no cliff exploit).
 *
 * 1. Computes progressive `feeUsd` by summing each bracket slice `sliceUsd * tier.ratePct / 100`.
 * 2. Applies optional `IWALLET_PLATFORM_FEE_MAX_USD` hard cap when configured.
 * 3. Derives effective rate `effectiveRatePct = (feeUsd / notionalUsd) * 100` and exact BigInt PPM.
 * 4. Safely falls back to Tier 1 base rate (0.10% / 1,000 ppm) whenever `notionalUsd` is missing or <= 0.
 */
export function resolveTieredPlatformFee(
  params?: PlatformFeeTierResolutionParams
): ResolvedTieredPlatformFee {
  const cfg = getPlatformFeeConfig();
  const safeNotional =
    params?.notionalUsd !== undefined &&
    params?.notionalUsd !== null &&
    Number.isFinite(params.notionalUsd) &&
    params.notionalUsd > 0
      ? params.notionalUsd
      : null;

  // 1. Explicit caller percentage override takes precedence (backward-compatible)
  if (params?.feePctOverride !== undefined && Number.isFinite(params.feePctOverride)) {
    const pct = Number(Math.max(0, Math.min(5, params.feePctOverride)).toFixed(6));
    const ppm = BigInt(Math.round(pct * 10_000));
    const bps = Number((pct * 100).toFixed(4));
    const feeUsd = safeNotional !== null ? Number(((safeNotional * pct) / 100).toFixed(8)) : null;
    return {
      enabled: ppm > 0n,
      tierId: 'custom',
      notionalUsd: safeNotional,
      feeUsd,
      effectiveRatePct: pct,
      effectiveRateBps: bps,
      effectiveRatePpm: ppm,
      cappedAtUsd: null,
    };
  }

  // 2. Globally disabled
  if (!cfg.enabled) {
    return {
      enabled: false,
      tierId: 'disabled',
      notionalUsd: safeNotional,
      feeUsd: safeNotional !== null ? 0 : null,
      effectiveRatePct: 0,
      effectiveRateBps: 0,
      effectiveRatePpm: 0n,
      cappedAtUsd: null,
    };
  }

  // 3. Optional per-service flat rate override (e.g. {"transfer": 0})
  if (
    params?.service &&
    Object.prototype.hasOwnProperty.call(cfg.serviceOverrides, params.service)
  ) {
    const overridePct = cfg.serviceOverrides[params.service]!;
    if (overridePct <= 0) {
      return {
        enabled: false,
        tierId: 'service_override',
        notionalUsd: safeNotional,
        feeUsd: safeNotional !== null ? 0 : null,
        effectiveRatePct: 0,
        effectiveRateBps: 0,
        effectiveRatePpm: 0n,
        cappedAtUsd: null,
      };
    }

    let feeUsd = safeNotional !== null ? (safeNotional * overridePct) / 100 : null;
    let cappedAtUsd: number | null = null;
    let effectiveRatePct = overridePct;
    if (feeUsd !== null && cfg.maxFeeUsd !== null && feeUsd > cfg.maxFeeUsd) {
      feeUsd = cfg.maxFeeUsd;
      cappedAtUsd = cfg.maxFeeUsd;
      effectiveRatePct = (feeUsd / safeNotional!) * 100;
    }
    const roundedPct = Number(effectiveRatePct.toFixed(6));
    const effectiveRatePpm = BigInt(Math.round(effectiveRatePct * 10_000));
    const effectiveRateBps = Number((effectiveRatePct * 100).toFixed(4));
    return {
      enabled: effectiveRatePpm > 0n || (feeUsd !== null && feeUsd > 0),
      tierId: 'service_override',
      notionalUsd: safeNotional,
      feeUsd: feeUsd !== null ? Number(feeUsd.toFixed(8)) : null,
      effectiveRatePct: roundedPct,
      effectiveRateBps,
      effectiveRatePpm,
      cappedAtUsd,
    };
  }

  const tiers = cfg.tiers;
  const fallbackTier = tiers[0];

  // 4. Fallback when USD notional is unavailable or <= 0: use Tier 1 base rate
  if (safeNotional === null || tiers.length === 0) {
    const pct = fallbackTier ? fallbackTier.ratePct : cfg.ratePct;
    const ppm = fallbackTier ? fallbackTier.ratePpm : cfg.ratePpm;
    const bps = fallbackTier ? fallbackTier.rateBps : cfg.rateBps;
    return {
      enabled: ppm > 0n,
      tierId: fallbackTier?.id || 'retail',
      notionalUsd: null,
      feeUsd: null,
      effectiveRatePct: pct,
      effectiveRateBps: bps,
      effectiveRatePpm: ppm,
      cappedAtUsd: null,
    };
  }

  // 5. Progressive marginal summation across contiguous USD brackets
  let rawFeeUsd = 0;
  let activeTierId = fallbackTier!.id;
  for (const tier of tiers) {
    if (safeNotional <= tier.minUsd) break;
    activeTierId = tier.id;
    const upper = tier.maxUsd === null ? safeNotional : Math.min(safeNotional, tier.maxUsd);
    const sliceUsd = Math.max(0, upper - tier.minUsd);
    rawFeeUsd += (sliceUsd * tier.ratePct) / 100;
  }

  let cappedAtUsd: number | null = null;
  if (cfg.maxFeeUsd !== null && rawFeeUsd > cfg.maxFeeUsd) {
    rawFeeUsd = cfg.maxFeeUsd;
    cappedAtUsd = cfg.maxFeeUsd;
  }

  const rawEffectivePct = (rawFeeUsd / safeNotional) * 100;
  const effectiveRatePct = Number(rawEffectivePct.toFixed(6));
  const effectiveRatePpm = BigInt(Math.round(effectiveRatePct * 10_000));
  const effectiveRateBps = Number((effectiveRatePct * 100).toFixed(4));

  return {
    enabled: rawFeeUsd > 0 && (effectiveRatePpm > 0n || cappedAtUsd !== null),
    tierId: activeTierId,
    notionalUsd: safeNotional,
    feeUsd: Number(rawFeeUsd.toFixed(8)),
    effectiveRatePct,
    effectiveRateBps,
    effectiveRatePpm,
    cappedAtUsd,
  };
}

/**
 * Exact integer BigInt platform fee calculation using parts-per-million
 * (`1_000 / 1_000_000` for Tier 1 0.10%, stepping down smoothly by USD notional).
 * Never overcharges on dust: if `grossRaw * effectiveRatePpm < 1_000_000n`, `feeRaw` rounds down to `0n`.
 */
export function computePlatformFeeBigInt(
  grossRaw: bigint,
  optsOrOverride?: PlatformFeeComputeOptions
): PlatformFeeCalculationBigInt {
  const resolved = resolveTieredPlatformFee(normalizeComputeOptions(optsOrOverride));

  if (!resolved.enabled || resolved.effectiveRatePpm <= 0n || grossRaw <= 0n) {
    return {
      enabled: resolved.enabled,
      tierId: resolved.tierId,
      notionalUsd: resolved.notionalUsd,
      cappedAtUsd: resolved.cappedAtUsd,
      ratePct: resolved.effectiveRatePct,
      rateBps: resolved.effectiveRateBps,
      ratePpm: resolved.effectiveRatePpm,
      grossRaw: grossRaw > 0n ? grossRaw : 0n,
      feeRaw: 0n,
      netRaw: grossRaw > 0n ? grossRaw : 0n,
    };
  }

  let feeRaw = (grossRaw * resolved.effectiveRatePpm) / PPM_DENOMINATOR;
  if (feeRaw >= grossRaw) {
    feeRaw = grossRaw > 1n ? grossRaw - 1n : 0n;
  }
  return {
    enabled: true,
    tierId: resolved.tierId,
    notionalUsd: resolved.notionalUsd,
    cappedAtUsd: resolved.cappedAtUsd,
    ratePct: resolved.effectiveRatePct,
    rateBps: resolved.effectiveRateBps,
    ratePpm: resolved.effectiveRatePpm,
    grossRaw,
    feeRaw,
    netRaw: grossRaw - feeRaw,
  };
}

/**
 * Exact BigInt inverse of `computePlatformFeeBigInt`:
 * Given a required `targetNetRaw` (e.g. Linq's exact `0.520000 USDC` = `520_000n` deposit),
 * computes the smallest `grossRaw` such that after `appendSuiPlatformFeeSplit` deducts
 * `feeRaw = (grossRaw * ratePpm) / 1_000_000n`, the recipient receives `netRaw === targetNetRaw`
 * (or at most `+1n` if an exact integer point doesn't exist, NEVER underpaying by even 1 base unit).
 */
export function computeGrossRawForExactNet(
  targetNetRaw: bigint,
  optsOrOverride?: PlatformFeeComputeOptions
): PlatformFeeCalculationBigInt {
  if (targetNetRaw <= 0n) {
    return computePlatformFeeBigInt(0n, optsOrOverride);
  }
  const probe = computePlatformFeeBigInt(targetNetRaw, optsOrOverride);
  if (!probe.enabled || probe.ratePpm <= 0n || probe.ratePpm >= PPM_DENOMINATOR) {
    return probe;
  }

  const denom = PPM_DENOMINATOR - probe.ratePpm;
  let candidate = (targetNetRaw * PPM_DENOMINATOR + (denom - 1n)) / denom;

  // Walk downward if over-shooting, or upward if under-shooting, guaranteeing netRaw >= targetNetRaw
  for (let i = 0; i < 6; i++) {
    const check = computePlatformFeeBigInt(candidate, optsOrOverride);
    if (check.netRaw === targetNetRaw) {
      // Ensure minimal grossRaw yielding exact targetNetRaw
      if (candidate > 1n) {
        const prev = computePlatformFeeBigInt(candidate - 1n, optsOrOverride);
        if (prev.netRaw === targetNetRaw) {
          candidate -= 1n;
          continue;
        }
      }
      return check;
    }
    if (check.netRaw > targetNetRaw) {
      const prev = computePlatformFeeBigInt(candidate - 1n, optsOrOverride);
      if (prev.netRaw >= targetNetRaw) {
        candidate -= 1n;
      } else {
        return check;
      }
    } else {
      candidate += 1n;
    }
  }
  return computePlatformFeeBigInt(candidate, optsOrOverride);
}

/**
 * Floating-point progressive platform fee calculator for USD-denominated or UI/quote paths
 * (perps, Polymarket, quotes, Stellar/SPL receipts).
 */
export function computePlatformFeeFloat(
  grossAmount: number,
  decimals = 6,
  optsOrOverride?: PlatformFeeComputeOptions
): PlatformFeeCalculationFloat {
  const resolved = resolveTieredPlatformFee(normalizeComputeOptions(optsOrOverride));
  const safeGross = Number.isFinite(grossAmount) && grossAmount > 0 ? grossAmount : 0;

  if (!resolved.enabled || safeGross <= 0) {
    return {
      enabled: resolved.enabled,
      tierId: resolved.tierId,
      notionalUsd: resolved.notionalUsd,
      cappedAtUsd: resolved.cappedAtUsd,
      ratePct: resolved.effectiveRatePct,
      rateBps: resolved.effectiveRateBps,
      ratePpm: Number(resolved.effectiveRatePpm),
      grossAmount: safeGross,
      feeAmount: 0,
      netAmount: safeGross,
    };
  }

  const precision = Math.min(12, Math.max(2, decimals + 2));
  const rawFee = (safeGross * resolved.effectiveRatePct) / 100;
  const feeAmount = Number(rawFee.toFixed(precision));
  const netAmount = Number(Math.max(0, safeGross - feeAmount).toFixed(precision));
  return {
    enabled: true,
    tierId: resolved.tierId,
    notionalUsd: resolved.notionalUsd,
    cappedAtUsd: resolved.cappedAtUsd,
    ratePct: resolved.effectiveRatePct,
    rateBps: resolved.effectiveRateBps,
    ratePpm: Number(resolved.effectiveRatePpm),
    grossAmount: safeGross,
    feeAmount,
    netAmount,
  };
}

function safeNormalizeSuiAddr(addr?: string | null): string | null {
  const clean = String(addr || '').trim();
  if (!/^0x[0-9a-fA-F]{16,}$/.test(clean)) return null;
  try {
    return normalizeSuiAddress(clean).toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Atomically splits the effective volume-tiered platform fee (0.10% base -> 0.01% whale)
 * from a Sui `Coin<T>` inside an active Programmable Transaction Block and transfers it
 * to the configured Sui Fee Treasury.
 *
 * Safely no-ops (returns `collectedOnChain: false`) if:
 * - platform fee is disabled (or service override is 0%),
 * - `feeRaw === 0n` (dust amount whose fee rounds below 1 base unit),
 * - no valid Sui treasury address is available,
 * - the recipient equals the fee treasury (never self-charges), or
 * - `tx` is a minimal unit-test mock without `splitCoins`.
 */
export function appendSuiPlatformFeeSplit(
  tx: Transaction,
  params: {
    coin: TransactionObjectArgument;
    grossRaw: bigint;
    notionalUsd?: number | null;
    feePctOverride?: number;
    treasuryAddress?: string | null;
    fallbackTreasuryAddress?: string | null;
    skipIfRecipientMatches?: string | null;
    network?: SuiNetworkId;
    assetSymbol: string;
    decimals: number;
    service: PlatformFeeServiceKind;
    reference?: string | null;
  }
): {
  receipt: PlatformFeeReceipt;
  feeRaw: bigint;
  netRaw: bigint;
  collectedOnChain: boolean;
} {
  const network = params.network ?? getSuiNetwork();
  const calc = computePlatformFeeBigInt(params.grossRaw, {
    notionalUsd: params.notionalUsd,
    service: params.service,
    feePctOverride: params.feePctOverride,
  });
  const resolvedTreasury =
    safeNormalizeSuiAddr(params.treasuryAddress) ||
    safeNormalizeSuiAddr(getSuiFeeTreasuryAddress(network, params.fallbackTreasuryAddress));
  const recipientNorm = safeNormalizeSuiAddr(params.skipIfRecipientMatches);
  const isSelfTransfer = Boolean(resolvedTreasury && recipientNorm && resolvedTreasury === recipientNorm);

  const divisor = 10 ** Math.max(0, Math.min(18, params.decimals));
  let collectedOnChain = false;

  if (
    calc.enabled &&
    calc.feeRaw > 0n &&
    resolvedTreasury &&
    !isSelfTransfer &&
    typeof (tx as any)?.splitCoins === 'function' &&
    typeof (tx as any)?.transferObjects === 'function'
  ) {
    const [feeCoin] = tx.splitCoins(params.coin, [tx.pure.u64(calc.feeRaw)]);
    tx.transferObjects([feeCoin], tx.pure.address(resolvedTreasury));
    collectedOnChain = true;
  }

  const effectiveFeeRaw = collectedOnChain ? calc.feeRaw : 0n;
  const effectiveNetRaw = calc.grossRaw - effectiveFeeRaw;

  const receipt: PlatformFeeReceipt = {
    enabled: calc.enabled,
    tierId: calc.tierId,
    notionalUsd: calc.notionalUsd,
    ...(calc.cappedAtUsd !== null ? { cappedAtUsd: calc.cappedAtUsd } : {}),
    ratePct: calc.ratePct,
    rateBps: calc.rateBps,
    ratePpm: Number(calc.ratePpm),
    chain: 'sui',
    environment: network,
    service: params.service,
    asset: params.assetSymbol.toUpperCase(),
    decimals: params.decimals,
    grossAmount: Number((Number(calc.grossRaw) / divisor).toFixed(Math.min(9, params.decimals + 2))),
    feeAmount: Number((Number(effectiveFeeRaw) / divisor).toFixed(Math.min(9, params.decimals + 2))),
    netAmount: Number((Number(effectiveNetRaw) / divisor).toFixed(Math.min(9, params.decimals + 2))),
    grossRaw: calc.grossRaw.toString(),
    feeRaw: effectiveFeeRaw.toString(),
    netRaw: effectiveNetRaw.toString(),
    treasuryAddress: resolvedTreasury,
    collectedOnChain,
    reference: params.reference ?? null,
    timestamp: new Date().toISOString(),
  };

  return {
    receipt,
    feeRaw: effectiveFeeRaw,
    netRaw: effectiveNetRaw,
    collectedOnChain,
  };
}

/**
 * Builds a structured fee receipt for quoted/off-chain-settled or USD-notional operations
 * (Perps positions, Polymarket cross-chain orders, Stellar vaults, etc.).
 */
export function buildPlatformFeeReceipt(params: {
  chain: PlatformFeeChain;
  environment?: string;
  service: PlatformFeeServiceKind;
  asset: string;
  decimals?: number;
  grossAmount: number;
  notionalUsd?: number | null;
  feePctOverride?: number;
  treasuryAddress?: string | null;
  collectedOnChain?: boolean;
  txDigest?: string | null;
  reference?: string | null;
}): PlatformFeeReceipt {
  const decimals = params.decimals ?? 6;
  const calc = computePlatformFeeFloat(params.grossAmount, decimals, {
    notionalUsd: params.notionalUsd,
    service: params.service,
    feePctOverride: params.feePctOverride,
  });
  const scale = 10 ** Math.min(9, decimals);
  const grossRawBig = BigInt(Math.max(0, Math.round(calc.grossAmount * scale)));
  const bigCalc = computePlatformFeeBigInt(grossRawBig, {
    notionalUsd: params.notionalUsd,
    service: params.service,
    feePctOverride: params.feePctOverride,
  });
  const resolvedTreasury =
    params.treasuryAddress ??
    (params.chain === 'sui'
      ? getSuiFeeTreasuryAddress()
      : params.chain === 'stellar'
        ? getStellarFeeTreasuryAddress()
        : params.chain === 'cardano'
          ? getCardanoFeeTreasuryAddress()
          : getEvmFeeTreasuryAddress());

  return {
    enabled: calc.enabled,
    tierId: calc.tierId,
    notionalUsd: calc.notionalUsd,
    ...(calc.cappedAtUsd !== null ? { cappedAtUsd: calc.cappedAtUsd } : {}),
    ratePct: calc.ratePct,
    rateBps: calc.rateBps,
    ratePpm: calc.ratePpm,
    chain: params.chain,
    environment: params.environment,
    service: params.service,
    asset: params.asset.toUpperCase(),
    decimals,
    grossAmount: calc.grossAmount,
    feeAmount: calc.feeAmount,
    netAmount: calc.netAmount,
    grossRaw: bigCalc.grossRaw.toString(),
    feeRaw: bigCalc.feeRaw.toString(),
    netRaw: bigCalc.netRaw.toString(),
    treasuryAddress: resolvedTreasury,
    collectedOnChain: Boolean(params.collectedOnChain),
    txDigest: params.txDigest ?? null,
    reference: params.reference ?? null,
    timestamp: new Date().toISOString(),
  };
}

export function recordPlatformFeeEvent(
  receipt: PlatformFeeReceipt,
  overrides?: { txDigest?: string | null; collectedOnChain?: boolean }
): PlatformFeeReceipt {
  const finalized: PlatformFeeReceipt = {
    ...receipt,
    ...(overrides?.txDigest !== undefined ? { txDigest: overrides.txDigest } : {}),
    ...(overrides?.collectedOnChain !== undefined
      ? { collectedOnChain: overrides.collectedOnChain }
      : {}),
  };
  if (finalized.feeAmount <= 0 && BigInt(finalized.feeRaw || '0') <= 0n) {
    return finalized;
  }
  const ledger = readLedger();
  ledger.events.push(finalized);
  writeLedger(ledger);
  return finalized;
}

export function getPlatformFeeLedgerSummary(opts?: {
  suiFallbackTreasury?: string | null;
}) {
  const cfg = getPlatformFeeConfig();
  const ledger = readLedger();

  const totalsByChainAsset: Record<
    string,
    { chain: string; asset: string; txCount: number; totalFeeAmount: number; totalGrossVolume: number }
  > = {};
  const totalsByService: Record<string, { service: string; txCount: number }> = {};

  for (const ev of ledger.events) {
    const key = `${ev.chain}:${ev.asset}`;
    if (!totalsByChainAsset[key]) {
      totalsByChainAsset[key] = {
        chain: ev.chain,
        asset: ev.asset,
        txCount: 0,
        totalFeeAmount: 0,
        totalGrossVolume: 0,
      };
    }
    totalsByChainAsset[key]!.txCount += 1;
    totalsByChainAsset[key]!.totalFeeAmount = Number(
      (totalsByChainAsset[key]!.totalFeeAmount + Number(ev.feeAmount || 0)).toFixed(9)
    );
    totalsByChainAsset[key]!.totalGrossVolume = Number(
      (totalsByChainAsset[key]!.totalGrossVolume + Number(ev.grossAmount || 0)).toFixed(6)
    );

    if (!totalsByService[ev.service]) {
      totalsByService[ev.service] = { service: ev.service, txCount: 0 };
    }
    totalsByService[ev.service]!.txCount += 1;
  }

  const serializedTiers = cfg.tiers.map((t) => ({
    id: t.id,
    minUsd: t.minUsd,
    maxUsd: t.maxUsd,
    ratePct: t.ratePct,
    rateBps: t.rateBps,
    ratePpm: Number(t.ratePpm),
  }));
  const topRate = serializedTiers[0]?.ratePct ?? cfg.ratePct;
  const bottomRate = serializedTiers[serializedTiers.length - 1]?.ratePct ?? cfg.ratePct;

  return {
    ok: true,
    schedule: {
      enabled: cfg.enabled,
      mode: 'progressive' as const,
      ratePct: cfg.ratePct,
      rateBps: cfg.rateBps,
      ratePpm: Number(cfg.ratePpm),
      maxFeeUsd: cfg.maxFeeUsd,
      serviceOverrides: cfg.serviceOverrides,
      tiers: serializedTiers,
      label: `Progressive ${topRate}% → ${bottomRate}% volume-tiered fee (all chains)`,
    },
    treasuries: {
      sui: {
        devnet: getSuiFeeTreasuryAddress('devnet', opts?.suiFallbackTreasury),
        testnet: getSuiFeeTreasuryAddress('testnet', opts?.suiFallbackTreasury),
        mainnet: getSuiFeeTreasuryAddress('mainnet', opts?.suiFallbackTreasury),
      },
      stellar: {
        testnet: getStellarFeeTreasuryAddress('testnet'),
        mainnet: getStellarFeeTreasuryAddress('mainnet'),
      },
      evm: getEvmFeeTreasuryAddress(),
      cardano: getCardanoFeeTreasuryAddress(),
    },
    stats: {
      recordedTransactions: ledger.events.length,
      byChainAsset: Object.values(totalsByChainAsset),
      byService: Object.values(totalsByService),
    },
    recentEvents: ledger.events.slice(-25).reverse(),
  };
}
