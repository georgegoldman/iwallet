import type { AuthUser } from '../auth/user-context.js';
import { findIWalletAgentStrict, getAgentPortfolio } from '../index.js';
import {
  analyzeSuiMarket,
  computeTechnicalIndicators,
  fetchPoolOhlcvCandles,
  inspectSuiTrades,
  monitorSuiMarket,
  resolveBestSuiPoolForAsset,
  type AnalysisTimeframe,
  type MarketFetchFn,
  type OhlcvCandle,
  type SuiDexPoolSummary,
  type TechnicalAnalysisSnapshot,
} from '../market/sui-market-intel.js';

/** Background reference benchmarks used silently for macro regime & cross-market correlation. */
export type MacroReferenceSymbol = 'BTC' | 'SUI';

const PYTH_HERMES_BASE = 'https://hermes.pyth.network/v2/updates/price/latest';
const COINBASE_EXCHANGE_BASE = 'https://api.exchange.coinbase.com/products';
const COINGECKO_SIMPLE_URL = 'https://api.coingecko.com/api/v3/simple/price';
const COINGECKO_COINS_BASE = 'https://api.coingecko.com/api/v3/coins';
const GECKOTERMINAL_BASE = 'https://api.geckoterminal.com/api/v2';
const GECKOTERMINAL_HEADERS = {
  Accept: 'application/json;version=20230302',
  'User-Agent': 'iwallet-market-research/1.0',
};
const FEAR_AND_GREED_URL = 'https://api.alternative.me/fng/?limit=7';

const UPSTREAM_TIMEOUT_MS = 8_000;
const COINBASE_FAST_TIMEOUT_MS = 2_500;
const COINBASE_BACKOFF_MS = 120_000;
const BENCHMARK_CACHE_TTL_MS = 60_000;
const MACRO_CANDLES_CACHE_TTL_MS = 90_000;
const STALE_FALLBACK_MAX_AGE_MS = 15 * 60_000;
const SUI_OVERVIEW_CACHE_TTL_MS = 60_000;
const FNG_CACHE_TTL_MS = 10 * 60_000;

export const PYTH_MACRO_FEED_IDS: Record<MacroReferenceSymbol, string> = {
  BTC: '0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43',
  SUI: '0x23d7315113f5b1d3ba7a83604c44b94d79f4fd69af77f804fc7f920a6dc65744',
};

const REFERENCE_CONFIG: Record<
  MacroReferenceSymbol,
  {
    pythFeedId: string;
    coinGeckoId: string;
    geckoPool?: { network: string; poolAddress: string };
  }
> = {
  BTC: {
    pythFeedId: PYTH_MACRO_FEED_IDS.BTC,
    coinGeckoId: 'bitcoin',
    // Uniswap v3 WBTC/USDC 0.3% used as silent BTC correlation series fallback when Coinbase is unreachable
    geckoPool: {
      network: 'eth',
      poolAddress: '0x99ac8ca7087fa4a2a1fb6357269965a2014abc35',
    },
  },
  SUI: {
    pythFeedId: PYTH_MACRO_FEED_IDS.SUI,
    coinGeckoId: 'sui',
  },
};

const SUI_ECOSYSTEM_ALIASES: Record<string, string> = {
  SUI: 'SUI',
  SUINETWORK: 'SUI',
  DEEPBOOK: 'DEEP',
  DEEP: 'DEEP',
  WALRUS: 'WAL',
  WAL: 'WAL',
  CETUS: 'CETUS',
  NAVI: 'NAVX',
  NAVX: 'NAVX',
  SCALLOP: 'SCA',
  SCA: 'SCA',
  SUILEND: 'SEND',
  SEND: 'SEND',
  BLUEFIN: 'BLUE',
  BLUE: 'BLUE',
  SUINS: 'NS',
  NS: 'NS',
  BUCKET: 'BUCK',
  BUCK: 'BUCK',
  HASUI: 'HASUI',
  AFSUI: 'AFSUI',
  VSUI: 'VSUI',
};

export interface MacroBenchmarkQuote {
  symbol: MacroReferenceSymbol;
  priceUsd: number;
  change24hPct: number | null;
  high24hUsd: number | null;
  low24hUsd: number | null;
  volume24hUsd: number | null;
  marketCapUsd: number | null;
  source: string;
}

export interface FearAndGreedSnapshot {
  value: number;
  classification: string;
  previousDayValue: number | null;
  sevenDayAvg: number | null;
  updatedAt: string;
}

export interface MacroMarketContext {
  benchmarks: Partial<Record<MacroReferenceSymbol, MacroBenchmarkQuote>>;
  fearAndGreed: FearAndGreedSnapshot | null;
  macroRegime: 'RISK_ON' | 'MIXED_ROTATION' | 'RISK_OFF';
  suiEcosystem: {
    suiChainTvlUsd: number | null;
    sentiment: string | null;
    aggregateBuyPressurePct: number | null;
    topProtocols: Array<{ name: string; tvlUsd: number; change1dPct: number | null }>;
  };
  correlations: {
    btcCorrelation: number | null;
    btcBeta: number | null;
    suiCorrelation: number | null;
    suiBeta: number | null;
    sampleSize: number;
  };
}

export interface GatheredMarketEvidence {
  asset: string;
  assetKind: 'SUI_DEX_POOL' | 'IWALLET_BONDING_CURVE';
  venueLabel: string;
  timeframe: AnalysisTimeframe;
  higherTimeframe: AnalysisTimeframe;
  spotPriceUsd: number;
  spotPriceSui: number | null;
  priceChanges: {
    m5Pct: number | null;
    h1Pct: number | null;
    h6Pct: number | null;
    h24Pct: number | null;
  };
  candles: OhlcvCandle[];
  higherTimeframeCandles: OhlcvCandle[];
  technicalAnalysis: TechnicalAnalysisSnapshot;
  higherTimeframeTa: TechnicalAnalysisSnapshot | null;
  liquidityAndOrderFlow: {
    liquidityUsd: number | null;
    volume24hUsd: number | null;
    buyPressure24hPct: number | null;
    flowBias: 'NET_ACCUMULATION' | 'NET_DISTRIBUTION' | 'BALANCED';
    netFlowUsd: number | null;
    whaleTradesCount: number;
    sampledTrades: number;
    liquidityHealth: string | null;
  };
  pool: SuiDexPoolSummary | null;
  macro: MacroMarketContext;
  sourcesUsed: string[];
  asOf: string;
}

export interface MarketOpportunityCandidate {
  symbol: string;
  pairName: string;
  dex: string;
  priceUsd: number;
  change1hPct: number | null;
  change24hPct: number | null;
  volume24hUsd: number;
  liquidityUsd: number;
  buyPressure24hPct: number | null;
  opportunityScore: number;
  rationale: string;
}

export interface MarketScanSummary {
  leadAsset: string;
  candidates: MarketOpportunityCandidate[];
  macroRegime: MacroMarketContext['macroRegime'];
  fearAndGreed: FearAndGreedSnapshot | null;
  suiChainTvlUsd: number | null;
  sentiment: string | null;
}

export interface UserVaultPortfolioSummary {
  suinsName: string | null;
  suiBalance: string;
  usdcBalance: string;
  heldTokens: Array<{ symbol: string; balance: string }>;
}

let cachedBenchmarks: {
  fetchedAtMs: number;
  benchmarks: Partial<Record<MacroReferenceSymbol, MacroBenchmarkQuote>>;
} | null = null;
let inFlightBenchmarks: Promise<Partial<Record<MacroReferenceSymbol, MacroBenchmarkQuote>>> | null =
  null;
let cachedMacroCandles = new Map<string, { fetchedAtMs: number; candles: OhlcvCandle[] }>();
let inFlightMacroCandles = new Map<string, Promise<OhlcvCandle[]>>();
let cachedFearAndGreed: { fetchedAtMs: number; snapshot: FearAndGreedSnapshot } | null = null;
let cachedSuiOverview: {
  fetchedAtMs: number;
  overview: Awaited<ReturnType<typeof monitorSuiMarket>> | null;
} | null = null;
let coinbaseBackoffUntilMs = 0;

export function clearMarketResearchDataCacheForTests(): void {
  cachedBenchmarks = null;
  inFlightBenchmarks = null;
  cachedMacroCandles = new Map();
  inFlightMacroCandles = new Map();
  cachedFearAndGreed = null;
  cachedSuiOverview = null;
  coinbaseBackoffUntilMs = 0;
}

function roundPrice(val: number): number {
  if (!Number.isFinite(val)) return 0;
  const abs = Math.abs(val);
  if (abs === 0) return 0;
  if (abs >= 100) return Number(val.toFixed(2));
  if (abs >= 1) return Number(val.toFixed(4));
  if (abs >= 0.01) return Number(val.toFixed(6));
  return Number(val.toPrecision(5));
}

/**
 * Normalizes a Sui ecosystem token name or ticker (e.g. "DeepBook" -> "DEEP", "Walrus" -> "WAL").
 */
export function normalizeSuiEcosystemAsset(rawAsset?: string): string {
  const trimmed = String(rawAsset || '').trim();
  if (!trimmed) return 'SUI';
  if (trimmed.includes('::') || /^0x[0-9a-fA-F]{40,64}$/.test(trimmed)) {
    return trimmed;
  }
  const cleaned = trimmed
    .replace(/^\$/, '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase();
  if (!cleaned) return 'SUI';
  return SUI_ECOSYSTEM_ALIASES[cleaned] ?? cleaned;
}

/**
 * Extracts an explicit Sui ecosystem asset ticker, `$TOKEN` bonding curve, Move coinType, or `0x` pool ID
 * from natural-language user requests, returning `null` if no specific token was named.
 */
export function extractExplicitSuiAssetFromQuestion(rawQuestion?: string): string | null {
  const text = String(rawQuestion || '').trim();
  if (!text) return null;

  const coinTypeMatch = text.match(/0x[0-9a-fA-F]{4,64}::[A-Za-z0-9_]+::[A-Za-z0-9_]+/);
  if (coinTypeMatch) return coinTypeMatch[0];

  const poolIdMatch = text.match(/\b0x[0-9a-fA-F]{40,64}\b/);
  if (poolIdMatch) return poolIdMatch[0];

  const dollarMatch = text.match(/\$([A-Za-z][A-Za-z0-9]{1,11})\b/);
  if (dollarMatch) return normalizeSuiEcosystemAsset(dollarMatch[1]);

  const suiMatch = text.match(
    /\b(SUI|SUINETWORK|CETUS|DEEP|DEEPBOOK|WAL|WALRUS|NAVX|NAVI|SCA|SCALLOP|SEND|SUILEND|BLUE|BLUEFIN|NS|SUINS|BUCK|BUCKET|HASUI|AFSUI|VSUI)\b/i
  );
  if (suiMatch) return normalizeSuiEcosystemAsset(suiMatch[1]);

  return null;
}

/**
 * Extracts a Sui ecosystem asset ticker, `$TOKEN` bonding curve, Move coinType, or `0x` pool ID
 * from natural-language user requests (defaults cleanly to `SUI`).
 */
export function inferAssetFromQuestion(rawQuestion?: string): string {
  return extractExplicitSuiAssetFromQuestion(rawQuestion) || 'SUI';
}

/**
 * Returns `true` when the Market Research Agent should first scan the broader Sui market
 * (Stage 1: Look) instead of assuming a single asset.
 */
export function shouldAutoDiscoverAsset(assetArg?: string, rawQuestion?: string): boolean {
  const cleanAsset = String(assetArg || '').trim();
  if (/^(?:auto|scan|market|all)$/i.test(cleanAsset)) {
    return !extractExplicitSuiAssetFromQuestion(rawQuestion);
  }
  if (!cleanAsset) {
    return !extractExplicitSuiAssetFromQuestion(rawQuestion);
  }
  return false;
}

export function getHigherConfirmationTimeframe(tf: AnalysisTimeframe): AnalysisTimeframe {
  switch (tf) {
    case '5m':
    case '15m':
      return '1h';
    case '1h':
      return '4h';
    case '4h':
    case '1d':
    default:
      return '1d';
  }
}

function mapTimeframeToCoinbaseGranularity(tf: AnalysisTimeframe): number {
  switch (tf) {
    case '5m':
      return 300;
    case '15m':
      return 900;
    case '4h':
      return 14_400;
    case '1d':
      return 86_400;
    case '1h':
    default:
      return 3_600;
  }
}

function mapTimeframeToCoinGeckoDays(tf: AnalysisTimeframe): number {
  switch (tf) {
    case '5m':
    case '15m':
    case '1h':
      return 1;
    case '1d':
      return 90;
    case '4h':
    default:
      return 14;
  }
}

function mapTimeframeToGeckoOhlcv(tf: AnalysisTimeframe): {
  unit: 'minute' | 'hour' | 'day';
  aggregate: number;
} {
  switch (tf) {
    case '5m':
      return { unit: 'minute', aggregate: 5 };
    case '15m':
      return { unit: 'minute', aggregate: 15 };
    case '4h':
      return { unit: 'hour', aggregate: 4 };
    case '1d':
      return { unit: 'day', aggregate: 1 };
    case '1h':
    default:
      return { unit: 'hour', aggregate: 1 };
  }
}

function resampleCandles(candles: ReadonlyArray<OhlcvCandle>, factor: number): OhlcvCandle[] {
  if (factor <= 1 || candles.length === 0) return [...candles];
  const out: OhlcvCandle[] = [];
  for (let i = 0; i + factor <= candles.length; i += factor) {
    const chunk = candles.slice(i, i + factor);
    out.push({
      timestampSec: chunk[0]!.timestampSec,
      open: chunk[0]!.open,
      high: Math.max(...chunk.map((c) => c.high)),
      low: Math.min(...chunk.map((c) => c.low)),
      close: chunk[chunk.length - 1]!.close,
      volume: chunk.reduce((acc, c) => acc + c.volume, 0),
    });
  }
  return out;
}

async function fetchCoinGeckoOhlcvCandles(
  cgId: string,
  timeframe: AnalysisTimeframe,
  fetchFn: MarketFetchFn,
  limit = 96
): Promise<OhlcvCandle[]> {
  const days = mapTimeframeToCoinGeckoDays(timeframe);
  const headers: Record<string, string> = { Accept: 'application/json' };
  const cgKey = (process.env.COINGECKO_API_KEY || '').trim();
  if (cgKey) headers['x-cg-demo-api-key'] = cgKey;

  const res = await fetchFn(
    `${COINGECKO_COINS_BASE}/${cgId}/ohlc?vs_currency=usd&days=${days}`,
    {
      headers,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    }
  ).catch(() => null);
  if (!res?.ok) return [];

  const rows = (await res.json()) as Array<[number, number, number, number, number]>;
  if (!Array.isArray(rows) || rows.length === 0) return [];

  return rows
    .map(([tsMs, open, high, low, close]) => ({
      timestampSec: Math.floor(Number(tsMs) / 1000),
      open: Number(open),
      high: Number(high),
      low: Number(low),
      close: Number(close),
      volume: 0,
    }))
    .filter((c) => Number.isFinite(c.close) && c.close > 0)
    .sort((a, b) => a.timestampSec - b.timestampSec)
    .slice(-limit);
}

async function fetchGeckoPoolOhlcv(
  pool: { network: string; poolAddress: string },
  timeframe: AnalysisTimeframe,
  fetchFn: MarketFetchFn,
  limit = 96
): Promise<OhlcvCandle[]> {
  const { unit, aggregate } = mapTimeframeToGeckoOhlcv(timeframe);
  const res = await fetchFn(
    `${GECKOTERMINAL_BASE}/networks/${pool.network}/pools/${pool.poolAddress}/ohlcv/${unit}?aggregate=${aggregate}&limit=${Math.min(100, limit)}&currency=usd`,
    {
      headers: GECKOTERMINAL_HEADERS,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    }
  ).catch(() => null);
  if (!res?.ok) return [];

  const json = (await res.json()) as {
    data?: { attributes?: { ohlcv_list?: Array<[number, number, number, number, number, number]> } };
  };
  const list = json?.data?.attributes?.ohlcv_list || [];
  if (list.length === 0) return [];

  return list
    .map(([ts, o, h, l, c, v]) => ({
      timestampSec: Number(ts),
      open: Number(o),
      high: Number(h),
      low: Number(l),
      close: Number(c),
      volume: Number(v),
    }))
    .filter((c) => Number.isFinite(c.close) && c.close > 0)
    .sort((a, b) => a.timestampSec - b.timestampSec)
    .slice(-limit);
}

async function fetchGeckoPoolQuote(
  symbol: MacroReferenceSymbol,
  pool: { network: string; poolAddress: string },
  fetchFn: MarketFetchFn
): Promise<MacroBenchmarkQuote | null> {
  const res = await fetchFn(
    `${GECKOTERMINAL_BASE}/networks/${pool.network}/pools/${pool.poolAddress}`,
    {
      headers: GECKOTERMINAL_HEADERS,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    }
  ).catch(() => null);
  if (!res?.ok) return null;

  const json = (await res.json()) as { data?: { attributes?: Record<string, any> } };
  const attrs = json?.data?.attributes;
  if (!attrs) return null;
  const priceUsd = Number(attrs.base_token_price_usd || 0);
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) return null;
  const chg24 = Number(attrs.price_change_percentage?.h24);
  const vol24 = Number(attrs.volume_usd?.h24);
  return {
    symbol,
    priceUsd: roundPrice(priceUsd),
    change24hPct: Number.isFinite(chg24) ? Number(chg24.toFixed(2)) : null,
    high24hUsd: null,
    low24hUsd: null,
    volume24hUsd: Number.isFinite(vol24) && vol24 > 0 ? Math.round(vol24) : null,
    marketCapUsd: null,
    source: 'geckoterminal-ref',
  };
}

/**
 * Fetches background OHLCV candles for a reference benchmark (`BTC` or `SUI`) with 90s caching,
 * in-flight deduplication, Coinbase backoff, and CoinGecko / GeckoTerminal fallbacks.
 */
export async function fetchReferenceOhlcvCandles(
  symbol: MacroReferenceSymbol,
  timeframe: AnalysisTimeframe,
  fetchFn: MarketFetchFn,
  limit = 96,
  useCache = true
): Promise<OhlcvCandle[]> {
  const cfg = REFERENCE_CONFIG[symbol];
  const cacheKey = `${symbol}|${timeframe}|${limit}`;
  const now = Date.now();
  const cached = useCache ? cachedMacroCandles.get(cacheKey) : undefined;
  if (cached && now - cached.fetchedAtMs < MACRO_CANDLES_CACHE_TTL_MS) {
    return cached.candles;
  }

  if (useCache) {
    const pending = inFlightMacroCandles.get(cacheKey);
    if (pending) return pending;
  }

  const work = (async (): Promise<OhlcvCandle[]> => {
    const pair = `${symbol}-USD`;
    const granularity = mapTimeframeToCoinbaseGranularity(timeframe);
    const skipCoinbase = useCache && Date.now() < coinbaseBackoffUntilMs;

    const fetchRawCoinbase = async (granSec: number): Promise<OhlcvCandle[]> => {
      if (skipCoinbase) return [];
      const res = await fetchFn(`${COINBASE_EXCHANGE_BASE}/${pair}/candles?granularity=${granSec}`, {
        headers: { Accept: 'application/json', 'User-Agent': 'iwallet-market-research/1.0' },
        signal: AbortSignal.timeout(COINBASE_FAST_TIMEOUT_MS),
      }).catch(() => null);
      if (!res?.ok) {
        if (useCache && !res) coinbaseBackoffUntilMs = Date.now() + COINBASE_BACKOFF_MS;
        return [];
      }
      const rows = (await res.json()) as Array<[number, number, number, number, number, number]>;
      if (!Array.isArray(rows) || rows.length === 0) return [];
      return rows
        .map(([ts, low, high, open, close, vol]) => ({
          timestampSec: Number(ts),
          open: Number(open),
          high: Number(high),
          low: Number(low),
          close: Number(close),
          volume: Number(vol),
        }))
        .filter((c) => Number.isFinite(c.close) && c.close > 0)
        .sort((a, b) => a.timestampSec - b.timestampSec);
    };

    const [cbDirect, cbHourly, cgCandles] = await Promise.all([
      skipCoinbase ? Promise.resolve([]) : fetchRawCoinbase(granularity),
      skipCoinbase || timeframe !== '4h' ? Promise.resolve([]) : fetchRawCoinbase(3_600),
      fetchCoinGeckoOhlcvCandles(cfg.coinGeckoId, timeframe, fetchFn, limit),
    ]);

    let candles = cbDirect;
    if (candles.length === 0 && timeframe === '4h' && cbHourly.length > 0) {
      candles = resampleCandles(cbHourly, 4);
    }
    if (candles.length === 0) {
      candles = cgCandles;
    }
    if (candles.length === 0 && cfg.geckoPool) {
      candles = await fetchGeckoPoolOhlcv(cfg.geckoPool, timeframe, fetchFn, limit);
    }

    const sliced = candles.slice(-limit);
    if (useCache && sliced.length > 0) {
      cachedMacroCandles.set(cacheKey, { fetchedAtMs: Date.now(), candles: sliced });
      return sliced;
    }
    if (sliced.length === 0 && cached && Date.now() - cached.fetchedAtMs < STALE_FALLBACK_MAX_AGE_MS) {
      return cached.candles;
    }
    return sliced;
  })();

  if (useCache) {
    inFlightMacroCandles.set(cacheKey, work);
    try {
      return await work;
    } finally {
      inFlightMacroCandles.delete(cacheKey);
    }
  }
  return work;
}

/**
 * Fetches background spot reference quotes (`BTC` & `SUI`) for macro regime and fallback valuation.
 */
export async function fetchBackgroundMacroQuotes(
  fetchFn: MarketFetchFn,
  useCache = true
): Promise<Partial<Record<MacroReferenceSymbol, MacroBenchmarkQuote>>> {
  const now = Date.now();
  if (useCache && cachedBenchmarks && now - cachedBenchmarks.fetchedAtMs < BENCHMARK_CACHE_TTL_MS) {
    return cachedBenchmarks.benchmarks;
  }
  if (useCache && inFlightBenchmarks) {
    return inFlightBenchmarks;
  }

  const work = (async (): Promise<Partial<Record<MacroReferenceSymbol, MacroBenchmarkQuote>>> => {
    const symbols: MacroReferenceSymbol[] = ['BTC', 'SUI'];
    const pythQuery = symbols.map((s) => `ids[]=${REFERENCE_CONFIG[s].pythFeedId}`).join('&');
    const cgIds = symbols.map((s) => REFERENCE_CONFIG[s].coinGeckoId).join(',');
    const cgHeaders: Record<string, string> = { Accept: 'application/json' };
    const cgKey = (process.env.COINGECKO_API_KEY || '').trim();
    if (cgKey) cgHeaders['x-cg-demo-api-key'] = cgKey;

    const skipCoinbaseStats = useCache && Date.now() < coinbaseBackoffUntilMs;
    const [pythRes, cgRes, ...cbStatsRes] = await Promise.allSettled([
      fetchFn(`${PYTH_HERMES_BASE}?${pythQuery}&parsed=true`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      }).then((r) => (r.ok ? r.json() : null)),
      fetchFn(
        `${COINGECKO_SIMPLE_URL}?ids=${cgIds}&vs_currencies=usd&include_market_cap=true&include_24hr_vol=true&include_24hr_change=true`,
        {
          headers: cgHeaders,
          signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        }
      ).then((r) => (r.ok ? r.json() : null)),
      ...symbols.map((sym) =>
        skipCoinbaseStats
          ? Promise.resolve(null)
          : fetchFn(`${COINBASE_EXCHANGE_BASE}/${sym}-USD/stats`, {
              headers: { Accept: 'application/json', 'User-Agent': 'iwallet-market-research/1.0' },
              signal: AbortSignal.timeout(COINBASE_FAST_TIMEOUT_MS),
            })
              .then((r) => (r.ok ? r.json() : null))
              .catch(() => {
                if (useCache) coinbaseBackoffUntilMs = Date.now() + COINBASE_BACKOFF_MS;
                return null;
              })
      ),
    ]);

    const pythPrices = new Map<MacroReferenceSymbol, number>();
    if (pythRes.status === 'fulfilled' && Array.isArray(pythRes.value?.parsed)) {
      for (const item of pythRes.value.parsed) {
        const feedId = String(item?.id || '').toLowerCase().replace(/^0x/, '');
        const matchedSym = symbols.find(
          (sym) => REFERENCE_CONFIG[sym].pythFeedId.toLowerCase().replace(/^0x/, '') === feedId
        );
        if (!matchedSym) continue;
        const raw = Number(item?.price?.price);
        const expo = Number(item?.price?.expo ?? -8);
        if (Number.isFinite(raw) && raw > 0 && Number.isFinite(expo)) {
          pythPrices.set(matchedSym, raw * Math.pow(10, expo));
        }
      }
    }

    const cgData =
      cgRes.status === 'fulfilled' && cgRes.value && typeof cgRes.value === 'object'
        ? (cgRes.value as Record<string, any>)
        : {};

    const out: Partial<Record<MacroReferenceSymbol, MacroBenchmarkQuote>> = {};
    for (let i = 0; i < symbols.length; i++) {
      const sym = symbols[i]!;
      const cbRaw =
        cbStatsRes[i]?.status === 'fulfilled'
          ? (cbStatsRes[i] as PromiseFulfilledResult<any>).value
          : null;
      const cgEntry = cgData[REFERENCE_CONFIG[sym].coinGeckoId];

      const cbLast = Number(cbRaw?.last);
      const cbOpen = Number(cbRaw?.open);
      const cbHigh = Number(cbRaw?.high);
      const cbLow = Number(cbRaw?.low);
      const cbVolUnits = Number(cbRaw?.volume);

      const pythUsd = pythPrices.get(sym);
      const cgUsd = Number(cgEntry?.usd);
      const priceUsd =
        pythUsd && pythUsd > 0
          ? pythUsd
          : Number.isFinite(cbLast) && cbLast > 0
            ? cbLast
            : Number.isFinite(cgUsd) && cgUsd > 0
              ? cgUsd
              : 0;

      if (priceUsd <= 0) continue;

      const cbChangePct =
        Number.isFinite(cbOpen) && cbOpen > 0
          ? Number((((priceUsd - cbOpen) / cbOpen) * 100).toFixed(2))
          : null;
      const cgChange = Number(cgEntry?.usd_24h_change);
      const change24hPct = Number.isFinite(cgChange)
        ? Number(cgChange.toFixed(2))
        : cbChangePct;

      const cgVol = Number(cgEntry?.usd_24h_vol);
      const volume24hUsd =
        Number.isFinite(cgVol) && cgVol > 0
          ? Math.round(cgVol)
          : Number.isFinite(cbVolUnits) && cbVolUnits > 0
            ? Math.round(cbVolUnits * priceUsd)
            : null;

      const cgMcap = Number(cgEntry?.usd_market_cap);
      const marketCapUsd = Number.isFinite(cgMcap) && cgMcap > 0 ? Math.round(cgMcap) : null;

      out[sym] = {
        symbol: sym,
        priceUsd: roundPrice(priceUsd),
        change24hPct,
        high24hUsd: Number.isFinite(cbHigh) && cbHigh > 0 ? roundPrice(cbHigh) : null,
        low24hUsd: Number.isFinite(cbLow) && cbLow > 0 ? roundPrice(cbLow) : null,
        volume24hUsd,
        marketCapUsd,
        source: pythUsd ? 'pyth-hermes' : Number.isFinite(cbLast) && cbLast > 0 ? 'coinbase' : 'coingecko',
      };
    }

    // Fallback for missing macro benchmarks via CoinPaprika (fast, keyless) + GeckoTerminal pools
    const stillMissing = symbols.filter((sym) => !out[sym]);
    if (stillMissing.length > 0) {
      const paprikaIds: Record<MacroReferenceSymbol, string> = {
        BTC: 'btc-bitcoin',
        SUI: 'sui-sui',
      };
      await Promise.all(
        stillMissing.map(async (sym) => {
          try {
            const headers: Record<string, string> = {
              Accept: 'application/json',
              'User-Agent': 'iwallet-market-research/1.0',
            };
            const cpKey = (process.env.COINPAPRIKA_API_KEY || '').trim();
            if (cpKey) headers.Authorization = cpKey;
            const res = await fetchFn(
              `https://api.coinpaprika.com/v1/tickers/${paprikaIds[sym]}`,
              { headers, signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) }
            );
            if (!res.ok) return;
            const json = (await res.json()) as {
              quotes?: { USD?: { price?: number; percent_change_24h?: number; volume_24h?: number; market_cap?: number } };
            };
            const usd = json?.quotes?.USD;
            const px = Number(usd?.price);
            if (!Number.isFinite(px) || px <= 0) return;
            const chg = Number(usd?.percent_change_24h);
            const vol = Number(usd?.volume_24h);
            const mcap = Number(usd?.market_cap);
            out[sym] = {
              symbol: sym,
              priceUsd: roundPrice(px),
              change24hPct: Number.isFinite(chg) ? Number(chg.toFixed(2)) : null,
              high24hUsd: null,
              low24hUsd: null,
              volume24hUsd: Number.isFinite(vol) && vol > 0 ? Math.round(vol) : null,
              marketCapUsd: Number.isFinite(mcap) && mcap > 0 ? Math.round(mcap) : null,
              source: 'coinpaprika',
            };
          } catch {
            // fall through to GeckoTerminal pool fallback below
          }
        })
      );
    }

    // Fallback for silent reference benchmark pools when Pyth, CoinGecko & CoinPaprika are throttled
    const missingWithPool = symbols.filter((sym) => !out[sym] && REFERENCE_CONFIG[sym].geckoPool);
    if (missingWithPool.length > 0) {
      const poolQuotes = await Promise.all(
        missingWithPool.map((sym) => fetchGeckoPoolQuote(sym, REFERENCE_CONFIG[sym].geckoPool!, fetchFn))
      );
      for (const q of poolQuotes) {
        if (q) out[q.symbol] = q;
      }
    }

    if (useCache && Object.keys(out).length > 0) {
      cachedBenchmarks = { fetchedAtMs: Date.now(), benchmarks: out };
      return out;
    }
    if (
      useCache &&
      Object.keys(out).length === 0 &&
      cachedBenchmarks &&
      Date.now() - cachedBenchmarks.fetchedAtMs < STALE_FALLBACK_MAX_AGE_MS
    ) {
      return cachedBenchmarks.benchmarks;
    }
    return out;
  })();

  if (useCache) {
    inFlightBenchmarks = work;
    try {
      return await work;
    } finally {
      inFlightBenchmarks = null;
    }
  }
  return work;
}

/**
 * Fetches the Alternative.me Crypto Fear & Greed Index (0-100) with 10-minute caching.
 */
export async function fetchCryptoFearAndGreed(
  fetchFn: MarketFetchFn,
  useCache = true
): Promise<FearAndGreedSnapshot | null> {
  const now = Date.now();
  if (useCache && cachedFearAndGreed && now - cachedFearAndGreed.fetchedAtMs < FNG_CACHE_TTL_MS) {
    return cachedFearAndGreed.snapshot;
  }

  const res = await fetchFn(FEAR_AND_GREED_URL, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  }).catch(() => null);
  if (!res?.ok) return null;

  const json = (await res.json()) as {
    data?: Array<{ value?: string; value_classification?: string; timestamp?: string }>;
  };
  const rows = Array.isArray(json?.data) ? json.data : [];
  if (rows.length === 0) return null;

  const latestVal = Number(rows[0]?.value);
  if (!Number.isFinite(latestVal)) return null;

  const prevVal =
    rows.length > 1 && Number.isFinite(Number(rows[1]?.value)) ? Number(rows[1]?.value) : null;
  const numericVals = rows.map((r) => Number(r?.value)).filter((n) => Number.isFinite(n));
  const sevenDayAvg =
    numericVals.length > 0
      ? Number((numericVals.reduce((a, b) => a + b, 0) / numericVals.length).toFixed(1))
      : null;

  const tsSec = Number(rows[0]?.timestamp);
  const snapshot: FearAndGreedSnapshot = {
    value: latestVal,
    classification: String(rows[0]?.value_classification || 'Neutral'),
    previousDayValue: prevVal,
    sevenDayAvg,
    updatedAt:
      Number.isFinite(tsSec) && tsSec > 0
        ? new Date(tsSec * 1000).toISOString()
        : new Date().toISOString(),
  };

  if (useCache) {
    cachedFearAndGreed = { fetchedAtMs: now, snapshot };
  }
  return snapshot;
}

/**
 * Computes aligned log-return Pearson correlation and beta of `targetCandles` against `benchmarkCandles`.
 */
export function computeReturnCorrelationAndBeta(
  targetCandles: ReadonlyArray<OhlcvCandle>,
  benchmarkCandles: ReadonlyArray<OhlcvCandle>
): { correlation: number | null; beta: number | null; sampleSize: number } {
  if (targetCandles.length < 10 || benchmarkCandles.length < 10) {
    return { correlation: null, beta: null, sampleSize: 0 };
  }

  const benchSorted = [...benchmarkCandles].sort((a, b) => a.timestampSec - b.timestampSec);
  const targetSorted = [...targetCandles].sort((a, b) => a.timestampSec - b.timestampSec);

  const paired: Array<{ tClose: number; bClose: number }> = [];
  let bIdx = 0;
  for (const tc of targetSorted) {
    while (
      bIdx + 1 < benchSorted.length &&
      Math.abs(benchSorted[bIdx + 1]!.timestampSec - tc.timestampSec) <=
        Math.abs(benchSorted[bIdx]!.timestampSec - tc.timestampSec)
    ) {
      bIdx += 1;
    }
    const bc = benchSorted[bIdx];
    if (bc && Math.abs(bc.timestampSec - tc.timestampSec) <= 2_400) {
      paired.push({ tClose: tc.close, bClose: bc.close });
    }
  }

  if (paired.length < 10) {
    return { correlation: null, beta: null, sampleSize: paired.length };
  }

  const rT: number[] = [];
  const rB: number[] = [];
  for (let i = 1; i < paired.length; i++) {
    const tPrev = paired[i - 1]!.tClose;
    const tCur = paired[i]!.tClose;
    const bPrev = paired[i - 1]!.bClose;
    const bCur = paired[i]!.bClose;
    if (tPrev > 0 && tCur > 0 && bPrev > 0 && bCur > 0) {
      rT.push(Math.log(tCur / tPrev));
      rB.push(Math.log(bCur / bPrev));
    }
  }

  const n = rT.length;
  if (n < 8) return { correlation: null, beta: null, sampleSize: n };

  const meanT = rT.reduce((a, b) => a + b, 0) / n;
  const meanB = rB.reduce((a, b) => a + b, 0) / n;

  let cov = 0;
  let varT = 0;
  let varB = 0;
  for (let i = 0; i < n; i++) {
    const dt = rT[i]! - meanT;
    const db = rB[i]! - meanB;
    cov += dt * db;
    varT += dt * dt;
    varB += db * db;
  }

  if (varT <= 1e-12 || varB <= 1e-12) {
    return { correlation: null, beta: null, sampleSize: n };
  }

  const corr = cov / Math.sqrt(varT * varB);
  const beta = cov / varB;
  return {
    correlation: Number(Math.max(-1, Math.min(1, corr)).toFixed(3)),
    beta: Number(Math.max(-5, Math.min(5, beta)).toFixed(2)),
    sampleSize: n,
  };
}

const STABLE_SYMBOLS = new Set(['USDC', 'USDT', 'AUSD', 'FDUSD', 'USDY', 'BUCK']);

/**
 * Stage 1 ("Look"): autonomously scans live Sui DEX pools, TVL, Fear & Greed, and BTC/SUI
 * macro quotes to rank active setups and choose a high-conviction lead asset when no token was specified.
 */
export async function scanSuiMarketOpportunities(
  options: { fresh?: boolean; fetchFn?: MarketFetchFn } = {}
): Promise<MarketScanSummary> {
  const fetchFn: MarketFetchFn = options.fetchFn || globalThis.fetch.bind(globalThis);
  const useCache = !options.fetchFn && !options.fresh;

  const [overviewRes, benchmarksRes, fngRes] = await Promise.all([
    Promise.race([
      monitorSuiMarket({
        category: 'overview',
        limit: 12,
        fresh: options.fresh,
        fetchFn,
        ...(options.fetchFn ? { getLaunchedTokensFn: async () => [] } : {}),
      }).catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 9_000)),
    ]),
    fetchBackgroundMacroQuotes(fetchFn, useCache).catch(
      () => ({}) as Partial<Record<MacroReferenceSymbol, MacroBenchmarkQuote>>
    ),
    fetchCryptoFearAndGreed(fetchFn, useCache).catch(() => null),
  ]);

  const btcChg = benchmarksRes.BTC?.change24hPct ?? 0;
  const suiChg = benchmarksRes.SUI?.change24hPct ?? 0;
  const fngVal = fngRes?.value ?? 50;
  const macroRegime: MacroMarketContext['macroRegime'] =
    btcChg >= 1.5 && fngVal >= 52
      ? 'RISK_ON'
      : btcChg <= -2.0 || (fngVal <= 34 && suiChg < 0)
        ? 'RISK_OFF'
        : 'MIXED_ROTATION';

  const bySymbol = new Map<string, MarketOpportunityCandidate>();
  for (const pool of overviewRes?.pools || []) {
    const sym = normalizeSuiEcosystemAsset(pool.baseSymbol);
    if (!sym || STABLE_SYMBOLS.has(sym)) continue;
    const liq = Math.max(0, Number(pool.liquidityUsd || 0));
    const vol = Math.max(0, Number(pool.volume24hUsd || 0));
    if (liq < 25_000 && vol < 25_000 && sym !== 'SUI') continue;

    const liqScore = liq > 0 ? Math.min(34, Math.log10(liq) * 5) : 0;
    const volScore = vol > 0 ? Math.min(32, Math.log10(vol) * 4.5) : 0;
    const chg24 = pool.change24hPct ?? 0;
    const chg1h = pool.change1hPct ?? 0;
    const buyP = pool.buyPressure24hPct ?? 50;
    const momScore = Math.max(-14, Math.min(18, chg24 * 0.9 + chg1h * 1.4));
    const flowScore = Math.max(-12, Math.min(16, (buyP - 50) * 0.65));
    const ecosystemBonus = sym === 'SUI' ? 6 : 0;
    const opportunityScore = Number(
      (liqScore + volScore + momScore + flowScore + ecosystemBonus).toFixed(1)
    );

    const existing = bySymbol.get(sym);
    if (!existing || opportunityScore > existing.opportunityScore) {
      const rationaleParts = [
        `${pool.change24hPct !== null ? `${pool.change24hPct >= 0 ? '+' : ''}${pool.change24hPct}% 24h` : 'active spot'}`,
        ...(pool.buyPressure24hPct !== null ? [`${pool.buyPressure24hPct}% buy pressure`] : []),
        `$${Math.round(vol / 1000)}K 24h vol`,
      ];
      bySymbol.set(sym, {
        symbol: sym,
        pairName: pool.pairName,
        dex: pool.dex,
        priceUsd: pool.priceUsd,
        change1hPct: pool.change1hPct,
        change24hPct: pool.change24hPct,
        volume24hUsd: vol,
        liquidityUsd: liq,
        buyPressure24hPct: pool.buyPressure24hPct,
        opportunityScore,
        rationale: rationaleParts.join(', '),
      });
    }
  }

  if (bySymbol.size === 0 && benchmarksRes.SUI && benchmarksRes.SUI.priceUsd > 0) {
    const suiQ = benchmarksRes.SUI;
    bySymbol.set('SUI', {
      symbol: 'SUI',
      pairName: 'SUI / USD',
      dex: suiQ.source,
      priceUsd: suiQ.priceUsd,
      change1hPct: null,
      change24hPct: suiQ.change24hPct,
      volume24hUsd: suiQ.volume24hUsd ?? 0,
      liquidityUsd: 0,
      buyPressure24hPct: null,
      opportunityScore: 50,
      rationale:
        suiQ.change24hPct !== null
          ? `${suiQ.change24hPct >= 0 ? '+' : ''}${suiQ.change24hPct}% 24h, benchmark macro feed`
          : 'benchmark macro feed',
    });
  }

  const candidates = Array.from(bySymbol.values())
    .sort((a, b) => b.opportunityScore - a.opportunityScore)
    .slice(0, 4);

  return {
    leadAsset: candidates[0]?.symbol || 'SUI',
    candidates,
    macroRegime,
    fearAndGreed: fngRes,
    suiChainTvlUsd: overviewRes?.marketPulse?.suiChainTvlUsd ?? null,
    sentiment: overviewRes?.marketPulse?.sentiment ?? null,
  };
}

/**
 * Safely reads the authenticated user's current iWallet vault holdings when portfolio-aware
 * strategy or market analysis is requested (fails open to `null` if unprovisioned or offline).
 */
export async function loadUserHoldingsContext(
  user?: AuthUser
): Promise<UserVaultPortfolioSummary | null> {
  if (!user) return null;
  const lookup = user.agentId || user.address || user.gmail;
  if (!lookup) return null;

  try {
    const work = (async (): Promise<UserVaultPortfolioSummary | null> => {
      const agent = await findIWalletAgentStrict(lookup, undefined, {
        requireSpendCredentials: false,
      }).catch(() => null);
      const ownerTarget = agent?.identity_id || user.agentId || user.address || user.gmail;
      if (!ownerTarget) return null;
      const portfolio: any = await getAgentPortfolio(ownerTarget).catch(() => null);
      if (!portfolio) return null;

      const heldTokens = Array.isArray(portfolio.tokens)
        ? portfolio.tokens
            .filter((t: any) => Number(t?.balanceRaw || t?.balance || 0) > 0)
            .slice(0, 6)
            .map((t: any) => ({
              symbol: String(t.symbol || 'TOKEN'),
              balance: String(t.balanceFormatted || t.balance || '0'),
            }))
        : [];

      return {
        suinsName: portfolio.suinsName ? String(portfolio.suinsName) : agent?.suins_name || null,
        suiBalance: String(portfolio.sui?.formattedBalance || portfolio.sui?.balanceFormatted || '0.00 SUI'),
        usdcBalance: String(
          portfolio.usdc?.formattedBalance || portfolio.usdc?.balanceFormatted || '0.00 USDC'
        ),
        heldTokens,
      };
    })();

    return await Promise.race([
      work,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_500)),
    ]);
  } catch {
    return null;
  }
}

export interface GatherMarketEvidenceOptions {
  asset?: string;
  timeframe?: AnalysisTimeframe;
  fresh?: boolean;
  fetchFn?: MarketFetchFn;
}

/**
 * Gathers live on-chain Sui DEX / iWallet BondingCurve evidence for the requested Sui token,
 * enriched with silent background BTC macro correlation, Fear & Greed sentiment, and Sui DeFi TVL pulse.
 */
export async function gatherMarketResearchEvidence(
  options: GatherMarketEvidenceOptions = {}
): Promise<GatheredMarketEvidence> {
  const fetchFn: MarketFetchFn = options.fetchFn || globalThis.fetch.bind(globalThis);
  const useCache = !options.fetchFn && !options.fresh;
  const rawAsset = (options.asset || 'SUI').trim();
  const normalizedTarget = normalizeSuiEcosystemAsset(rawAsset);
  const timeframe: AnalysisTimeframe = options.timeframe || '4h';
  const higherTimeframe = getHigherConfirmationTimeframe(timeframe);
  const sourcesUsed = new Set<string>();

  const getCachedOrFetchSuiOverview = async () => {
    const now = Date.now();
    if (useCache && cachedSuiOverview && now - cachedSuiOverview.fetchedAtMs < SUI_OVERVIEW_CACHE_TTL_MS) {
      return cachedSuiOverview.overview;
    }
    const overview = await Promise.race([
      monitorSuiMarket({
        category: 'overview',
        limit: 8,
        fresh: options.fresh,
        fetchFn,
        getLaunchedTokensFn: async () => [],
      }).catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 4_000)),
    ]);
    if (useCache) {
      cachedSuiOverview = { fetchedAtMs: Date.now(), overview };
    }
    return overview;
  };

  let analysisError: unknown = null;
  const [
    analysisRes,
    tradesRes,
    resolvedPool,
    benchmarksRes,
    fngRes,
    suiOverviewRes,
    btcCandlesRes,
    suiCandlesRes,
  ] = await Promise.all([
    analyzeSuiMarket({ asset: rawAsset, timeframe, fresh: options.fresh, fetchFn: options.fetchFn }).catch((err) => {
      analysisError = err;
      return null;
    }),
    inspectSuiTrades({ asset: rawAsset, limit: 35, fetchFn: options.fetchFn }).catch(() => null),
    resolveBestSuiPoolForAsset(rawAsset, options.fetchFn, useCache).catch(() => null),
    fetchBackgroundMacroQuotes(fetchFn, useCache).catch(() => ({} as Partial<Record<MacroReferenceSymbol, MacroBenchmarkQuote>>)),
    fetchCryptoFearAndGreed(fetchFn, useCache).catch(() => null),
    getCachedOrFetchSuiOverview(),
    fetchReferenceOhlcvCandles('BTC', timeframe, fetchFn, 96, useCache).catch(() => [] as OhlcvCandle[]),
    fetchReferenceOhlcvCandles('SUI', timeframe, fetchFn, 96, useCache).catch(() => [] as OhlcvCandle[]),
  ]);

  const benchmarks = benchmarksRes || {};
  const fearAndGreed = fngRes;
  const suiOverview = suiOverviewRes;
  const btcRefCandles = btcCandlesRes;
  const suiRefCandles = suiCandlesRes;

  for (const quote of Object.values(benchmarks)) {
    if (quote?.source) sourcesUsed.add(quote.source);
  }
  if (fearAndGreed) sourcesUsed.add('alternative-fear-greed');
  if (suiOverview) sourcesUsed.add('defillama-sui-pulse');

  const btcChg = benchmarks.BTC?.change24hPct ?? 0;
  const suiChg = benchmarks.SUI?.change24hPct ?? 0;
  const fngVal = fearAndGreed?.value ?? 50;
  const macroRegime: MacroMarketContext['macroRegime'] =
    btcChg >= 1.5 && fngVal >= 52
      ? 'RISK_ON'
      : btcChg <= -2.0 || (fngVal <= 34 && suiChg < 0)
        ? 'RISK_OFF'
        : 'MIXED_ROTATION';

  let assetLabel = normalizedTarget.includes('::') || normalizedTarget.startsWith('0x')
    ? normalizedTarget
    : normalizedTarget;
  let assetKind: GatheredMarketEvidence['assetKind'] = 'SUI_DEX_POOL';
  let venueLabel = 'Sui DEX Pool';
  let spotPriceUsd = 0;
  let spotPriceSui: number | null = null;
  let priceChanges: GatheredMarketEvidence['priceChanges'] = {
    m5Pct: null,
    h1Pct: null,
    h6Pct: null,
    h24Pct: null,
  };
  let candles: OhlcvCandle[] = [];
  let higherTimeframeCandles: OhlcvCandle[] = [];
  let technicalAnalysis: TechnicalAnalysisSnapshot;
  let higherTimeframeTa: TechnicalAnalysisSnapshot | null = null;
  let pool: SuiDexPoolSummary | null = null;
  let liquidityAndOrderFlow: GatheredMarketEvidence['liquidityAndOrderFlow'] = {
    liquidityUsd: null,
    volume24hUsd: null,
    buyPressure24hPct: null,
    flowBias: 'BALANCED',
    netFlowUsd: null,
    whaleTradesCount: 0,
    sampledTrades: 0,
    liquidityHealth: null,
  };

  if (!analysisRes) {
    if (normalizedTarget === 'SUI' && (benchmarks.SUI?.priceUsd || suiRefCandles.length > 0)) {
      assetLabel = 'SUI';
      assetKind = 'SUI_DEX_POOL';
      venueLabel = 'CoinGecko + Pyth SUI/USD Spot & OHLCV';
      const htfCandles = await fetchReferenceOhlcvCandles(
        'SUI',
        higherTimeframe,
        fetchFn,
        72,
        useCache
      );
      candles = suiRefCandles;
      higherTimeframeCandles = htfCandles;
      spotPriceUsd = benchmarks.SUI?.priceUsd || candles[candles.length - 1]?.close || 0;
      spotPriceSui = 1;
      priceChanges = {
        m5Pct: null,
        h1Pct: null,
        h6Pct: null,
        h24Pct: benchmarks.SUI?.change24hPct ?? null,
      };
      technicalAnalysis = computeTechnicalIndicators(candles, spotPriceUsd);
      higherTimeframeTa =
        higherTimeframeCandles.length >= 15
          ? computeTechnicalIndicators(higherTimeframeCandles, spotPriceUsd)
          : null;
      liquidityAndOrderFlow = {
        liquidityUsd: null,
        volume24hUsd: benchmarks.SUI?.volume24hUsd ?? null,
        buyPressure24hPct: suiOverview?.marketPulse?.aggregateBuyPressurePct ?? null,
        flowBias: tradesRes?.tapeSummary?.flowBias || 'BALANCED',
        netFlowUsd: tradesRes?.tapeSummary?.netFlowUsd ?? null,
        whaleTradesCount: tradesRes?.tapeSummary?.whaleTradesCount ?? 0,
        sampledTrades: tradesRes?.tapeSummary?.sampledTrades ?? candles.length,
        liquidityHealth: 'DEEP_INSTITUTIONAL',
      };
      sourcesUsed.add('coingecko-ohlcv');
    } else {
      throw analysisError instanceof Error
        ? analysisError
        : new Error(
            `Unable to find an active Sui DEX pool or iWallet bonding curve for "${rawAsset}".`
          );
    }
  } else {
    pool = resolvedPool;
    assetLabel = String(analysisRes.asset || normalizedTarget).toUpperCase();

    if (analysisRes.venueType === 'IWALLET_BONDING_CURVE') {
      assetKind = 'IWALLET_BONDING_CURVE';
      venueLabel = `iWallet BondingCurve (${assetLabel}/SUI)`;
      spotPriceSui = analysisRes.spotPriceSui ?? null;
      spotPriceUsd = analysisRes.spotPriceUsd ?? analysisRes.spotPriceSui ?? 0;
      technicalAnalysis = analysisRes.technicalAnalysis;
      const curveTrades = tradesRes?.trades || [];
      candles = [...curveTrades].reverse().map((t, idx) => ({
        timestampSec:
          Math.floor(new Date(t.timestamp).getTime() / 1000) || 1_760_000_000 + idx * 60,
        open: t.priceUsd,
        high: t.priceUsd,
        low: t.priceUsd,
        close: t.priceUsd,
        volume: t.volumeUsd,
      }));
      if (candles.length === 0 && spotPriceUsd > 0) {
        const nowSec = Math.floor(Date.now() / 1000);
        candles = [
          {
            timestampSec: nowSec - 3_600,
            open: spotPriceUsd,
            high: spotPriceUsd,
            low: spotPriceUsd,
            close: spotPriceUsd,
            volume: 0,
          },
          {
            timestampSec: nowSec,
            open: spotPriceUsd,
            high: spotPriceUsd,
            low: spotPriceUsd,
            close: spotPriceUsd,
            volume: 0,
          },
        ];
      }
      liquidityAndOrderFlow = {
        liquidityUsd: null,
        volume24hUsd: null,
        buyPressure24hPct: null,
        flowBias: tradesRes?.tapeSummary?.flowBias || 'BALANCED',
        netFlowUsd: tradesRes?.tapeSummary?.netFlowUsd ?? null,
        whaleTradesCount: tradesRes?.tapeSummary?.whaleTradesCount ?? 0,
        sampledTrades: tradesRes?.tapeSummary?.sampledTrades ?? 0,
        liquidityHealth: 'BONDING_CURVE',
      };
      sourcesUsed.add('iwallet-bonding-curve');
    } else {
      assetKind = 'SUI_DEX_POOL';
      venueLabel = `${analysisRes.dex || 'Sui DEX'} (${analysisRes.pairName || assetLabel})`;
      spotPriceUsd = analysisRes.spotPriceUsd || 0;
      spotPriceSui = analysisRes.spotPriceSui ?? null;
      priceChanges = analysisRes.priceChanges || priceChanges;
      technicalAnalysis = analysisRes.technicalAnalysis;

      const isSuiBase = assetLabel === 'SUI';
      const targetPoolAddr = pool?.poolAddress || analysisRes.poolAddress;
      const [primaryCandles, htfCandles] = await Promise.all([
        targetPoolAddr
          ? fetchPoolOhlcvCandles(targetPoolAddr, timeframe, isSuiBase, options.fetchFn, useCache)
          : isSuiBase
            ? Promise.resolve(suiRefCandles)
            : Promise.resolve([]),
        targetPoolAddr
          ? fetchPoolOhlcvCandles(targetPoolAddr, higherTimeframe, isSuiBase, options.fetchFn, useCache)
          : isSuiBase
            ? fetchReferenceOhlcvCandles('SUI', higherTimeframe, fetchFn, 72, useCache)
            : Promise.resolve([]),
      ]);
      candles =
        primaryCandles.length >= 15
          ? primaryCandles
          : isSuiBase && suiRefCandles.length >= 15
            ? suiRefCandles
            : primaryCandles.length > 0
              ? primaryCandles
              : isSuiBase
                ? suiRefCandles
                : [];
      if (isSuiBase && candles === suiRefCandles && suiRefCandles.length > 0) {
        sourcesUsed.add('coingecko-ohlcv');
      }
      if (candles.length >= 15 && technicalAnalysis.rsi14 === null) {
        technicalAnalysis = computeTechnicalIndicators(candles, spotPriceUsd);
      }
      higherTimeframeCandles =
        htfCandles.length >= 15
          ? htfCandles
          : isSuiBase
            ? await fetchReferenceOhlcvCandles('SUI', higherTimeframe, fetchFn, 72, useCache).catch(() => [])
            : htfCandles;
      higherTimeframeTa =
        higherTimeframeCandles.length >= 15
          ? computeTechnicalIndicators(higherTimeframeCandles, spotPriceUsd)
          : null;

      liquidityAndOrderFlow = {
        liquidityUsd: analysisRes.liquidityAndOrderFlow?.liquidityUsd ?? null,
        volume24hUsd: analysisRes.liquidityAndOrderFlow?.volume24hUsd ?? null,
        buyPressure24hPct: analysisRes.liquidityAndOrderFlow?.buyPressure24hPct ?? null,
        flowBias: tradesRes?.tapeSummary?.flowBias || 'BALANCED',
        netFlowUsd: tradesRes?.tapeSummary?.netFlowUsd ?? null,
        whaleTradesCount: tradesRes?.tapeSummary?.whaleTradesCount ?? 0,
        sampledTrades: tradesRes?.tapeSummary?.sampledTrades ?? 0,
        liquidityHealth: analysisRes.liquidityAndOrderFlow?.liquidityHealth ?? null,
      };
      sourcesUsed.add('geckoterminal-sui-dex');
    }
  }

  const btcCorr = computeReturnCorrelationAndBeta(candles, btcRefCandles);
  const suiCorr =
    assetLabel === 'SUI'
      ? { correlation: 1, beta: 1, sampleSize: candles.length }
      : computeReturnCorrelationAndBeta(candles, suiRefCandles);

  return {
    asset: assetLabel,
    assetKind,
    venueLabel,
    timeframe,
    higherTimeframe,
    spotPriceUsd: roundPrice(spotPriceUsd),
    spotPriceSui,
    priceChanges,
    candles,
    higherTimeframeCandles,
    technicalAnalysis,
    higherTimeframeTa,
    liquidityAndOrderFlow,
    pool,
    macro: {
      benchmarks,
      fearAndGreed,
      macroRegime,
      suiEcosystem: {
        suiChainTvlUsd: suiOverview?.marketPulse?.suiChainTvlUsd ?? null,
        sentiment: suiOverview?.marketPulse?.sentiment ?? null,
        aggregateBuyPressurePct: suiOverview?.marketPulse?.aggregateBuyPressurePct ?? null,
        topProtocols: (suiOverview?.topDefiProtocols || []).slice(0, 4).map((p) => ({
          name: p.name,
          tvlUsd: p.tvlUsd,
          change1dPct: p.change1dPct,
        })),
      },
      correlations: {
        btcCorrelation: btcCorr.correlation,
        btcBeta: btcCorr.beta,
        suiCorrelation: suiCorr.correlation,
        suiBeta: suiCorr.beta,
        sampleSize: Math.max(btcCorr.sampleSize, suiCorr.sampleSize),
      },
    },
    sourcesUsed: Array.from(sourcesUsed),
    asOf: new Date().toISOString(),
  };
}
