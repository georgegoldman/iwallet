import { getAllLaunchedTokens, getLatestLaunchedToken, getTradesForTunnel } from '../db.js';
import { fetchRealtimeSuiPrice, type PriceFetchFn } from '../price/sui-price.js';
import { SUI_EXPLORER_BASE_URL } from '../utils/constants.js';

export type MarketFetchFn = PriceFetchFn;

const GECKOTERMINAL_BASE = 'https://api.geckoterminal.com/api/v2';
const GECKOTERMINAL_HEADERS = {
  Accept: 'application/json;version=20230302',
  'User-Agent': 'iwallet-sui-market-intel/1.0',
};
const DEXSCREENER_SEARCH_URL = 'https://api.dexscreener.com/latest/dex/search';
const DEFILLAMA_CHAINS_URL = 'https://api.llama.fi/v2/chains';
const DEFILLAMA_PROTOCOLS_URL = 'https://api.llama.fi/protocols';
const COINBASE_SUI_CANDLES_URL = 'https://api.exchange.coinbase.com/products/SUI-USD/candles';

const UPSTREAM_TIMEOUT_MS = 7_500;
const COINBASE_FAST_TIMEOUT_MS = 2_500;
const DB_FALLBACK_TIMEOUT_MS = 3_000;
const POOL_CACHE_TTL_MS = 20_000;
const POOL_OHLCV_CACHE_TTL_MS = 60_000;
const TVL_CACHE_TTL_MS = 60_000;
const DEFAULT_MARKET_FETCH: MarketFetchFn = (url, init) => globalThis.fetch(url, init);

export const KNOWN_SUI_ECOSYSTEM_TOKENS: Record<
  string,
  { symbol: string; name: string; coinType: string; searchQuery: string }
> = {
  SUI: {
    symbol: 'SUI',
    name: 'Sui Network',
    coinType: '0x2::sui::SUI',
    searchQuery: 'SUI USDC',
  },
  CETUS: {
    symbol: 'CETUS',
    name: 'Cetus Protocol',
    coinType: '0x6864a6f921804860930db6ddbe2e16acdf8504495ea7481637a1c8b9a8fe54b::cetus::CETUS',
    searchQuery: 'CETUS SUI',
  },
  DEEP: {
    symbol: 'DEEP',
    name: 'DeepBook Protocol',
    coinType: '0xdeeb7a4662eec9f2f3def03fb937a663dddaa2e215b8078a284d026b7946c270::deep::DEEP',
    searchQuery: 'DEEP SUI',
  },
  WAL: {
    symbol: 'WAL',
    name: 'Walrus Protocol',
    coinType: '0x356a26eb9e012a68958082340d4c4116e7f55615cf27affcff209cf0ae544f59::wal::WAL',
    searchQuery: 'WAL USDC',
  },
  NAVX: {
    symbol: 'NAVX',
    name: 'NAVI Protocol',
    coinType: '0xa99b8952d4f7d947ea77fe0ecdcc9e5fc0bcab2841d6e2a5aa00c3044e5544b5::navx::NAVX',
    searchQuery: 'NAVX SUI',
  },
  SCA: {
    symbol: 'SCA',
    name: 'Scallop',
    coinType: '0x7016aae72cfc67f2fadf55769c0a7dd54291a583b63051a5ed71081cce836ac6::sca::SCA',
    searchQuery: 'SCA SUI',
  },
  SEND: {
    symbol: 'SEND',
    name: 'Suilend',
    coinType: '0xb45fcfcc2cc07ce0702cc2d229621e046c906ef14d9b25e8e4d25f6e8763fef7::send::SEND',
    searchQuery: 'SEND SUI',
  },
  BLUE: {
    symbol: 'BLUE',
    name: 'Bluefin',
    coinType: '0xe1b45a0e641b9955a20aa0ad1c1f4ad86aad8afb07296d4085e349a50e90bdca::blue::BLUE',
    searchQuery: 'BLUE USDC',
  },
  NS: {
    symbol: 'NS',
    name: 'SuiNS Token',
    coinType: '0x5145494a5f5100e645e4b0aa950fa6b68f614e8c59e17bc5ded3495123a79178::ns::NS',
    searchQuery: 'NS SUI',
  },
  USDC: {
    symbol: 'USDC',
    name: 'USD Coin (Sui)',
    coinType: '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC',
    searchQuery: 'SUI USDC',
  },
};

export interface OhlcvCandle {
  timestampSec: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface SuiDexPoolSummary {
  poolAddress: string;
  pairName: string;
  dex: string;
  feePct: number | null;
  baseSymbol: string;
  baseCoinType: string | null;
  quoteSymbol: string;
  quoteCoinType: string | null;
  priceUsd: number;
  priceSui: number | null;
  change5mPct: number | null;
  change1hPct: number | null;
  change6hPct: number | null;
  change24hPct: number | null;
  volume1hUsd: number;
  volume24hUsd: number;
  liquidityUsd: number;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  buys1h: number;
  sells1h: number;
  buys24h: number;
  sells24h: number;
  uniqueTraders24h: number | null;
  buyPressure24hPct: number | null;
  suiscanPoolUrl: string;
}

export interface SuiDefiProtocolSummary {
  name: string;
  slug: string;
  category: string;
  tvlUsd: number;
  change1dPct: number | null;
  change7dPct: number | null;
  url: string | null;
}

export interface TechnicalAnalysisSnapshot {
  candleCount: number;
  latestClose: number;
  ema9: number | null;
  ema21: number | null;
  sma50: number | null;
  trendAlignment: 'BULLISH_STACK' | 'BEARISH_STACK' | 'CONSOLIDATING';
  rsi14: number | null;
  rsiZone: 'OVERBOUGHT' | 'BULLISH' | 'NEUTRAL' | 'BEARISH' | 'OVERSOLD';
  macd: {
    macd: number;
    signal: number;
    histogram: number;
    state: 'BULLISH_CROSS' | 'BEARISH_CROSS' | 'BULLISH_MOMENTUM' | 'BEARISH_MOMENTUM';
  } | null;
  bollingerBands: {
    upper: number;
    middle: number;
    lower: number;
    percentB: number;
    bandwidthPct: number;
    isSqueeze: boolean;
  } | null;
  atr14: {
    atr: number;
    atrPct: number;
    suggestedLongStop: number;
    suggestedShortStop: number;
  } | null;
  vwap: number | null;
  pivots: {
    pivot: number;
    support1: number;
    support2: number;
    resistance1: number;
    resistance2: number;
  } | null;
  regime:
    | 'STRONG_UPTREND'
    | 'UPTREND'
    | 'RANGING_SQUEEZE'
    | 'RANGING'
    | 'DOWNTREND'
    | 'STRONG_DOWNTREND';
  confluenceScore: number;
  signalBias: 'BULLISH' | 'LEAN_BULLISH' | 'NEUTRAL' | 'LEAN_BEARISH' | 'BEARISH';
  bullishFactors: string[];
  riskFactors: string[];
}

export interface SuiExecutedTradeItem {
  txDigest: string;
  suiscanTxUrl: string;
  checkpoint: number | null;
  timestamp: string;
  side: 'BUY' | 'SELL';
  traderAddress: string;
  baseSymbol: string;
  quoteSymbol: string;
  tokenAmount: number;
  quoteAmount: number;
  priceUsd: number;
  volumeUsd: number;
  isWhale: boolean;
  venue: string;
}

let cachedPoolsMap = new Map<string, { fetchedAtMs: number; pools: SuiDexPoolSummary[] }>();
let cachedPoolByAsset = new Map<string, { fetchedAtMs: number; pool: SuiDexPoolSummary | null }>();
let inFlightPoolByAsset = new Map<string, Promise<SuiDexPoolSummary | null>>();
let cachedPoolOhlcv = new Map<string, { fetchedAtMs: number; candles: OhlcvCandle[] }>();
let inFlightPoolOhlcv = new Map<string, Promise<OhlcvCandle[]>>();
let cachedDefiTvl: {
  fetchedAtMs: number;
  suiTvlUsd: number | null;
  topProtocols: SuiDefiProtocolSummary[];
} | null = null;

export function clearSuiMarketCacheForTests(): void {
  cachedPoolsMap = new Map();
  cachedPoolByAsset = new Map();
  inFlightPoolByAsset = new Map();
  cachedPoolOhlcv = new Map();
  inFlightPoolOhlcv = new Map();
  cachedDefiTvl = null;
}

async function withTimeoutFallback<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([
    promise.catch(() => fallback),
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);
}

function roundSig(val: number, decimals = 6): number {
  if (!Number.isFinite(val)) return 0;
  const abs = Math.abs(val);
  if (abs === 0) return 0;
  if (abs >= 100) return Number(val.toFixed(2));
  if (abs >= 1) return Number(val.toFixed(4));
  if (abs >= 0.01) return Number(val.toFixed(6));
  return Number(val.toPrecision(decimals));
}

function toFiniteOrNull(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

// ============================================================================
// PURE-TYPESCRIPT QUANTITATIVE TECHNICAL ANALYSIS INDICATORS
// ============================================================================

export function computeSma(values: ReadonlyArray<number>, period: number): number | null {
  if (period <= 0 || values.length < period) return null;
  const slice = values.slice(values.length - period);
  const sum = slice.reduce((acc, v) => acc + v, 0);
  return sum / period;
}

export function computeEmaSeries(values: ReadonlyArray<number>, period: number): number[] {
  if (period <= 0 || values.length < period) return [];
  const k = 2 / (period + 1);
  let ema = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  const out: number[] = [ema];
  for (let i = period; i < values.length; i++) {
    ema = values[i]! * k + ema * (1 - k);
    out.push(ema);
  }
  return out;
}

export function computeWilderRsi(closes: ReadonlyArray<number>, period = 14): number | null {
  if (closes.length < period + 1) return null;
  let avgGain = 0;
  let avgLoss = 0;

  for (let i = 1; i <= period; i++) {
    const delta = closes[i]! - closes[i - 1]!;
    if (delta >= 0) avgGain += delta;
    else avgLoss += Math.abs(delta);
  }
  avgGain /= period;
  avgLoss /= period;

  for (let i = period + 1; i < closes.length; i++) {
    const delta = closes[i]! - closes[i - 1]!;
    const gain = delta > 0 ? delta : 0;
    const loss = delta < 0 ? Math.abs(delta) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }

  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return Number((100 - 100 / (1 + rs)).toFixed(2));
}

export function computeMacd(
  closes: ReadonlyArray<number>,
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9
): TechnicalAnalysisSnapshot['macd'] {
  if (closes.length < slowPeriod + signalPeriod) return null;
  const fastEma = computeEmaSeries(closes, fastPeriod);
  const slowEma = computeEmaSeries(closes, slowPeriod);
  const offset = slowPeriod - fastPeriod;
  const macdLine: number[] = [];
  for (let i = 0; i < slowEma.length; i++) {
    macdLine.push(fastEma[i + offset]! - slowEma[i]!);
  }
  const signalSeries = computeEmaSeries(macdLine, signalPeriod);
  if (signalSeries.length === 0) return null;

  const curMacd = macdLine[macdLine.length - 1]!;
  const curSig = signalSeries[signalSeries.length - 1]!;
  const curHist = curMacd - curSig;

  const prevMacd = macdLine.length >= 2 ? macdLine[macdLine.length - 2]! : curMacd;
  const prevSig = signalSeries.length >= 2 ? signalSeries[signalSeries.length - 2]! : curSig;
  const prevHist = prevMacd - prevSig;

  let state: NonNullable<TechnicalAnalysisSnapshot['macd']>['state'];
  if (prevHist <= 0 && curHist > 0) {
    state = 'BULLISH_CROSS';
  } else if (prevHist >= 0 && curHist < 0) {
    state = 'BEARISH_CROSS';
  } else if (curHist >= 0) {
    state = 'BULLISH_MOMENTUM';
  } else {
    state = 'BEARISH_MOMENTUM';
  }

  return {
    macd: roundSig(curMacd),
    signal: roundSig(curSig),
    histogram: roundSig(curHist),
    state,
  };
}

export function computeBollingerBands(
  closes: ReadonlyArray<number>,
  period = 20,
  stdDevMult = 2
): TechnicalAnalysisSnapshot['bollingerBands'] {
  if (closes.length < period) return null;
  const window = closes.slice(closes.length - period);
  const middle = window.reduce((a, b) => a + b, 0) / period;
  const variance = window.reduce((acc, v) => acc + Math.pow(v - middle, 2), 0) / period;
  const stdDev = Math.sqrt(variance);
  const upper = middle + stdDevMult * stdDev;
  const lower = Math.max(0, middle - stdDevMult * stdDev);
  const latest = closes[closes.length - 1]!;
  const bandRange = upper - lower;
  const percentB = bandRange > 0 ? Number(((latest - lower) / bandRange).toFixed(3)) : 0.5;
  const bandwidthPct = middle > 0 ? Number(((bandRange / middle) * 100).toFixed(2)) : 0;

  return {
    upper: roundSig(upper),
    middle: roundSig(middle),
    lower: roundSig(lower),
    percentB,
    bandwidthPct,
    isSqueeze: bandwidthPct > 0 && bandwidthPct < 6.0,
  };
}

export function computeAtr(
  candles: ReadonlyArray<OhlcvCandle>,
  period = 14
): TechnicalAnalysisSnapshot['atr14'] {
  if (candles.length < period + 1) return null;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i]!;
    const prevClose = candles[i - 1]!.close;
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prevClose),
      Math.abs(cur.low - prevClose)
    );
    trs.push(tr);
  }
  let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]!) / period;
  }
  const latestClose = candles[candles.length - 1]!.close;
  const atrPct = latestClose > 0 ? Number(((atr / latestClose) * 100).toFixed(2)) : 0;
  return {
    atr: roundSig(atr),
    atrPct,
    suggestedLongStop: roundSig(Math.max(0, latestClose - 1.5 * atr)),
    suggestedShortStop: roundSig(latestClose + 1.5 * atr),
  };
}

export function computeVwap(candles: ReadonlyArray<OhlcvCandle>): number | null {
  if (candles.length === 0) return null;
  let pvSum = 0;
  let volSum = 0;
  for (const c of candles) {
    const typical = (c.high + c.low + c.close) / 3;
    const v = c.volume > 0 ? c.volume : 0;
    pvSum += typical * v;
    volSum += v;
  }
  if (volSum <= 0) return null;
  return roundSig(pvSum / volSum);
}

export function computePivotLevels(
  candles: ReadonlyArray<OhlcvCandle>
): TechnicalAnalysisSnapshot['pivots'] {
  if (candles.length < 2) return null;
  const lookback = candles.slice(Math.max(0, candles.length - 24));
  const high = Math.max(...lookback.map((c) => c.high));
  const low = Math.min(...lookback.map((c) => c.low));
  const close = lookback[lookback.length - 1]!.close;
  const pivot = (high + low + close) / 3;
  const support1 = 2 * pivot - high;
  const resistance1 = 2 * pivot - low;
  const support2 = pivot - (high - low);
  const resistance2 = pivot + (high - low);

  return {
    pivot: roundSig(pivot),
    support1: roundSig(Math.max(0, support1)),
    support2: roundSig(Math.max(0, support2)),
    resistance1: roundSig(resistance1),
    resistance2: roundSig(resistance2),
  };
}

export function estimatePoolPriceImpactPct(
  tradeUsd: number,
  liquidityUsd: number,
  feePct = 0.25
): number {
  if (!Number.isFinite(tradeUsd) || tradeUsd <= 0) return 0;
  if (!Number.isFinite(liquidityUsd) || liquidityUsd <= 0) return 100;
  // In a balanced two-sided pool, single-side reserve is ~liquidityUsd / 2
  const sideReserveUsd = Math.max(1, liquidityUsd / 2);
  const rawImpact = (tradeUsd / (sideReserveUsd + tradeUsd)) * 100;
  return Number(Math.min(99.99, rawImpact + (feePct || 0)).toFixed(3));
}

export function computeTechnicalIndicators(
  candlesInput: ReadonlyArray<OhlcvCandle>,
  overrideSpotPrice?: number
): TechnicalAnalysisSnapshot {
  const candles = [...candlesInput].sort((a, b) => a.timestampSec - b.timestampSec);
  const closes = candles.map((c) => c.close);
  const latestClose =
    overrideSpotPrice && overrideSpotPrice > 0
      ? overrideSpotPrice
      : closes[closes.length - 1] || 0;

  const ema9Series = computeEmaSeries(closes, 9);
  const ema21Series = computeEmaSeries(closes, 21);
  const ema9 = ema9Series.length > 0 ? roundSig(ema9Series[ema9Series.length - 1]!) : null;
  const ema21 = ema21Series.length > 0 ? roundSig(ema21Series[ema21Series.length - 1]!) : null;
  const sma50Raw = computeSma(closes, 50);
  const sma50 = sma50Raw !== null ? roundSig(sma50Raw) : null;

  let trendAlignment: TechnicalAnalysisSnapshot['trendAlignment'] = 'CONSOLIDATING';
  if (ema9 !== null && ema21 !== null) {
    if (latestClose >= ema9 && ema9 > ema21) trendAlignment = 'BULLISH_STACK';
    else if (latestClose <= ema9 && ema9 < ema21) trendAlignment = 'BEARISH_STACK';
  }

  const rsi14 = computeWilderRsi(closes, 14);
  const rsiZone: TechnicalAnalysisSnapshot['rsiZone'] =
    rsi14 === null
      ? 'NEUTRAL'
      : rsi14 >= 70
        ? 'OVERBOUGHT'
        : rsi14 >= 56
          ? 'BULLISH'
          : rsi14 <= 30
            ? 'OVERSOLD'
            : rsi14 <= 44
              ? 'BEARISH'
              : 'NEUTRAL';

  const macd = computeMacd(closes, 12, 26, 9);
  const bollingerBands = computeBollingerBands(closes, 20, 2);
  const atr14 = computeAtr(candles, 14);
  const vwap = computeVwap(candles);
  const pivots = computePivotLevels(candles);

  let score = 0;
  const bullishFactors: string[] = [];
  const riskFactors: string[] = [];

  if (trendAlignment === 'BULLISH_STACK') {
    score += 30;
    bullishFactors.push('Price trading above rising EMA(9) > EMA(21) trend stack');
  } else if (trendAlignment === 'BEARISH_STACK') {
    score -= 30;
    riskFactors.push('Price trading below declining EMA(9) < EMA(21) stack');
  }

  if (sma50 !== null) {
    if (latestClose > sma50) {
      score += 15;
      bullishFactors.push(`Holding above SMA(50) macro baseline (${sma50})`);
    } else {
      score -= 15;
      riskFactors.push(`Trading below SMA(50) baseline (${sma50})`);
    }
  }

  if (vwap !== null) {
    if (latestClose >= vwap) {
      score += 15;
      bullishFactors.push(`Spot above session VWAP (${vwap}) — buyers in control`);
    } else {
      score -= 15;
      riskFactors.push(`Spot below session VWAP (${vwap}) — supply overhead`);
    }
  }

  if (macd) {
    if (macd.state === 'BULLISH_CROSS') {
      score += 25;
      bullishFactors.push('Fresh MACD(12,26,9) bullish signal crossover');
    } else if (macd.state === 'BULLISH_MOMENTUM') {
      score += 15;
      bullishFactors.push('Positive MACD histogram momentum');
    } else if (macd.state === 'BEARISH_CROSS') {
      score -= 25;
      riskFactors.push('Fresh MACD(12,26,9) bearish crossover');
    } else {
      score -= 15;
      riskFactors.push('Negative MACD histogram momentum');
    }
  }

  if (rsi14 !== null) {
    if (rsi14 >= 72) {
      score -= 10;
      riskFactors.push(`RSI(14) at ${rsi14} (overbought extension — watch pullback risk)`);
    } else if (rsi14 <= 28) {
      score += 10;
      bullishFactors.push(`RSI(14) at ${rsi14} (oversold mean-reversion zone)`);
    } else if (rsi14 >= 55) {
      score += 15;
      bullishFactors.push(`Healthy bullish RSI(14) momentum (${rsi14})`);
    } else if (rsi14 <= 45) {
      score -= 15;
      riskFactors.push(`Weak RSI(14) momentum (${rsi14})`);
    }
  }

  if (bollingerBands?.isSqueeze) {
    bullishFactors.push(
      `Bollinger Band volatility squeeze (${bollingerBands.bandwidthPct}% width) — expansion setup`
    );
  }

  const clampedScore = Math.max(-100, Math.min(100, score));
  const regime: TechnicalAnalysisSnapshot['regime'] =
    clampedScore >= 55
      ? 'STRONG_UPTREND'
      : clampedScore >= 20
        ? 'UPTREND'
        : clampedScore <= -55
          ? 'STRONG_DOWNTREND'
          : clampedScore <= -20
            ? 'DOWNTREND'
            : bollingerBands?.isSqueeze
              ? 'RANGING_SQUEEZE'
              : 'RANGING';

  const signalBias: TechnicalAnalysisSnapshot['signalBias'] =
    clampedScore >= 45
      ? 'BULLISH'
      : clampedScore >= 15
        ? 'LEAN_BULLISH'
        : clampedScore <= -45
          ? 'BEARISH'
          : clampedScore <= -15
            ? 'LEAN_BEARISH'
            : 'NEUTRAL';

  return {
    candleCount: candles.length,
    latestClose: roundSig(latestClose),
    ema9,
    ema21,
    sma50,
    trendAlignment,
    rsi14,
    rsiZone,
    macd,
    bollingerBands,
    atr14,
    vwap,
    pivots,
    regime,
    confluenceScore: clampedScore,
    signalBias,
    bullishFactors,
    riskFactors,
  };
}

// ============================================================================
// UPSTREAM SUI DEX & DEFI ADAPTERS (GeckoTerminal + DexScreener + DeFiLlama)
// ============================================================================

function parseGeckoTerminalPool(item: Record<string, any>): SuiDexPoolSummary | null {
  const attrs = item?.attributes;
  if (!attrs || typeof attrs !== 'object') return null;
  const poolAddress = String(attrs.address || '').trim();
  if (!poolAddress.startsWith('0x')) return null;

  const rawName = String(attrs.pool_name || attrs.name || '').trim();
  const [rawBase = 'TOKEN', rawQuoteRest = 'SUI'] = rawName.split('/').map((s: string) => s.trim());
  const quoteSymbol = rawQuoteRest.split(/\s+/)[0] || 'SUI';
  const baseSymbol = rawBase.split(/\s+/)[0] || 'TOKEN';

  const baseRelId = String(item?.relationships?.base_token?.data?.id || '');
  const quoteRelId = String(item?.relationships?.quote_token?.data?.id || '');
  const dexId = String(item?.relationships?.dex?.data?.id || 'sui-dex');

  const stripPrefix = (id: string) =>
    id.startsWith('sui-network_') ? id.slice('sui-network_'.length) : id || null;

  const priceUsd = Number(attrs.base_token_price_usd || 0);
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) return null;

  const priceSui = toFiniteOrNull(attrs.base_token_price_native_currency);
  const feePct = toFiniteOrNull(attrs.pool_fee_percentage);
  const pct = attrs.price_change_percentage || {};
  const vol = attrs.volume_usd || {};
  const txs = attrs.transactions || {};

  const buys24h = Number(txs?.h24?.buys || 0);
  const sells24h = Number(txs?.h24?.sells || 0);
  const total24hTxs = buys24h + sells24h;

  return {
    poolAddress,
    pairName: `${baseSymbol}/${quoteSymbol}`,
    dex: dexId,
    feePct,
    baseSymbol,
    baseCoinType: stripPrefix(baseRelId),
    quoteSymbol,
    quoteCoinType: stripPrefix(quoteRelId),
    priceUsd: roundSig(priceUsd),
    priceSui: priceSui !== null ? roundSig(priceSui) : null,
    change5mPct: toFiniteOrNull(pct.m5),
    change1hPct: toFiniteOrNull(pct.h1),
    change6hPct: toFiniteOrNull(pct.h6),
    change24hPct: toFiniteOrNull(pct.h24),
    volume1hUsd: Number(Number(vol.h1 || 0).toFixed(2)),
    volume24hUsd: Number(Number(vol.h24 || 0).toFixed(2)),
    liquidityUsd: Number(Number(attrs.reserve_in_usd || 0).toFixed(2)),
    fdvUsd: toFiniteOrNull(attrs.fdv_usd),
    marketCapUsd: toFiniteOrNull(attrs.market_cap_usd),
    buys1h: Number(txs?.h1?.buys || 0),
    sells1h: Number(txs?.h1?.sells || 0),
    buys24h,
    sells24h,
    uniqueTraders24h:
      txs?.h24?.unique_traders !== undefined ? Number(txs.h24.unique_traders) : null,
    buyPressure24hPct:
      total24hTxs > 0 ? Number(((buys24h / total24hTxs) * 100).toFixed(1)) : null,
    suiscanPoolUrl: `https://suiscan.xyz/mainnet/object/${poolAddress}`,
  };
}

function parseDexScreenerPair(pair: Record<string, any>): SuiDexPoolSummary | null {
  if (String(pair?.chainId || '').toLowerCase() !== 'sui') return null;
  const poolAddress = String(pair?.pairAddress || '').trim();
  const priceUsd = Number(pair?.priceUsd || 0);
  if (!poolAddress || !Number.isFinite(priceUsd) || priceUsd <= 0) return null;

  const baseSymbol = String(pair?.baseToken?.symbol || 'TOKEN').trim();
  const quoteSymbol = String(pair?.quoteToken?.symbol || 'SUI').trim();
  const buys24h = Number(pair?.txns?.h24?.buys || 0);
  const sells24h = Number(pair?.txns?.h24?.sells || 0);
  const totalTxs = buys24h + sells24h;

  return {
    poolAddress,
    pairName: `${baseSymbol}/${quoteSymbol}`,
    dex: String(pair?.dexId || 'sui-dex'),
    feePct: null,
    baseSymbol,
    baseCoinType: pair?.baseToken?.address ? String(pair.baseToken.address) : null,
    quoteSymbol,
    quoteCoinType: pair?.quoteToken?.address ? String(pair.quoteToken.address) : null,
    priceUsd: roundSig(priceUsd),
    priceSui: toFiniteOrNull(pair?.priceNative),
    change5mPct: toFiniteOrNull(pair?.priceChange?.m5),
    change1hPct: toFiniteOrNull(pair?.priceChange?.h1),
    change6hPct: toFiniteOrNull(pair?.priceChange?.h6),
    change24hPct: toFiniteOrNull(pair?.priceChange?.h24),
    volume1hUsd: Number(Number(pair?.volume?.h1 || 0).toFixed(2)),
    volume24hUsd: Number(Number(pair?.volume?.h24 || 0).toFixed(2)),
    liquidityUsd: Number(Number(pair?.liquidity?.usd || 0).toFixed(2)),
    fdvUsd: toFiniteOrNull(pair?.fdv),
    marketCapUsd: toFiniteOrNull(pair?.marketCap),
    buys1h: Number(pair?.txns?.h1?.buys || 0),
    sells1h: Number(pair?.txns?.h1?.sells || 0),
    buys24h,
    sells24h,
    uniqueTraders24h: null,
    buyPressure24hPct: totalTxs > 0 ? Number(((buys24h / totalTxs) * 100).toFixed(1)) : null,
    suiscanPoolUrl: `https://suiscan.xyz/mainnet/object/${poolAddress}`,
  };
}

async function fetchGeckoTerminalPoolsEndpoint(
  path: string,
  fetchFn: MarketFetchFn,
  useCache: boolean
): Promise<SuiDexPoolSummary[]> {
  const now = Date.now();
  const cached = useCache ? cachedPoolsMap.get(path) : undefined;
  if (cached && now - cached.fetchedAtMs < POOL_CACHE_TTL_MS) {
    return cached.pools;
  }

  const res = await fetchFn(`${GECKOTERMINAL_BASE}${path}`, {
    headers: GECKOTERMINAL_HEADERS,
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`GeckoTerminal HTTP ${res.status}`);
  }
  const json = (await res.json()) as { data?: Array<Record<string, any>> };
  const pools = (json?.data || [])
    .map(parseGeckoTerminalPool)
    .filter((p): p is SuiDexPoolSummary => Boolean(p));

  if (useCache && pools.length > 0) {
    cachedPoolsMap.set(path, { fetchedAtMs: now, pools });
  }
  return pools;
}

async function searchSuiDexPoolsFallback(
  query: string,
  fetchFn: MarketFetchFn
): Promise<SuiDexPoolSummary[]> {
  const res = await fetchFn(`${DEXSCREENER_SEARCH_URL}?q=${encodeURIComponent(query)}`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`DexScreener HTTP ${res.status}`);
  }
  const json = (await res.json()) as { pairs?: Array<Record<string, any>> };
  return (json?.pairs || [])
    .map(parseDexScreenerPair)
    .filter((p): p is SuiDexPoolSummary => Boolean(p));
}

async function fetchSuiDefiTvlSummary(
  fetchFn: MarketFetchFn,
  useCache: boolean
): Promise<{ suiTvlUsd: number | null; topProtocols: SuiDefiProtocolSummary[] }> {
  const now = Date.now();
  if (useCache && cachedDefiTvl && now - cachedDefiTvl.fetchedAtMs < TVL_CACHE_TTL_MS) {
    return {
      suiTvlUsd: cachedDefiTvl.suiTvlUsd,
      topProtocols: cachedDefiTvl.topProtocols,
    };
  }

  const [chainsRes, protocolsRes] = await Promise.allSettled([
    fetchFn(DEFILLAMA_CHAINS_URL, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    }).then((r) => (r.ok ? r.json() : null)),
    fetchFn(DEFILLAMA_PROTOCOLS_URL, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    }).then((r) => (r.ok ? r.json() : null)),
  ]);

  let suiTvlUsd: number | null = null;
  if (chainsRes.status === 'fulfilled' && Array.isArray(chainsRes.value)) {
    const suiRow = chainsRes.value.find(
      (c: any) => String(c?.name || '').toLowerCase() === 'sui'
    );
    if (suiRow && Number.isFinite(Number(suiRow.tvl))) {
      suiTvlUsd = Math.round(Number(suiRow.tvl));
    }
  }

  const topProtocols: SuiDefiProtocolSummary[] = [];
  if (protocolsRes.status === 'fulfilled' && Array.isArray(protocolsRes.value)) {
    const suiProtos = protocolsRes.value
      .filter(
        (p: any) =>
          Array.isArray(p?.chains) &&
          p.chains.some((c: string) => String(c).toLowerCase() === 'sui') &&
          String(p?.category || '').toLowerCase() !== 'cex'
      )
      .map((p: any) => {
        const suiSpecificTvl = Number(p?.chainTvls?.Sui ?? p?.tvl ?? 0);
        return {
          name: String(p.name || 'Protocol'),
          slug: String(p.slug || ''),
          category: String(p.category || 'DeFi'),
          tvlUsd: Math.round(suiSpecificTvl),
          change1dPct:
            p.change_1d !== undefined && p.change_1d !== null
              ? Number(Number(p.change_1d).toFixed(2))
              : null,
          change7dPct:
            p.change_7d !== undefined && p.change_7d !== null
              ? Number(Number(p.change_7d).toFixed(2))
              : null,
          url: p.url ? String(p.url) : null,
        };
      })
      .filter((p: SuiDefiProtocolSummary) => p.tvlUsd > 100_000)
      .sort((a: SuiDefiProtocolSummary, b: SuiDefiProtocolSummary) => b.tvlUsd - a.tvlUsd)
      .slice(0, 8);

    topProtocols.push(...suiProtos);
  }

  if (useCache && (suiTvlUsd !== null || topProtocols.length > 0)) {
    cachedDefiTvl = { fetchedAtMs: now, suiTvlUsd, topProtocols };
  }

  return { suiTvlUsd, topProtocols };
}

export type SuiMarketMonitorCategory =
  | 'overview'
  | 'trending'
  | 'top_volume'
  | 'gainers'
  | 'losers'
  | 'new_pools'
  | 'defi_tvl'
  | 'bonding_curves';

export interface MonitorSuiMarketOptions {
  category?: SuiMarketMonitorCategory;
  limit?: number;
  currency?: string;
  fresh?: boolean;
  fetchFn?: MarketFetchFn;
  getLaunchedTokensFn?: typeof getAllLaunchedTokens;
}

export async function monitorSuiMarket(options: MonitorSuiMarketOptions = {}) {
  const fetchFn: MarketFetchFn = options.fetchFn || globalThis.fetch.bind(globalThis);
  const useCache = !options.fetchFn && !options.fresh;
  const category: SuiMarketMonitorCategory = options.category || 'overview';
  const limit = Math.max(3, Math.min(25, options.limit ?? 12));
  const getLaunchedFn = options.getLaunchedTokensFn || getAllLaunchedTokens;

  const [suiQuoteRes, trendingRes, topPoolsRes, newPoolsRes, defiRes, launchedRes] =
    await Promise.allSettled([
      fetchRealtimeSuiPrice({
        currency: options.currency || 'USD',
        fresh: options.fresh,
        fetchFn,
      }),
      fetchGeckoTerminalPoolsEndpoint('/networks/sui-network/trending_pools?page=1', fetchFn, useCache),
      fetchGeckoTerminalPoolsEndpoint('/networks/sui-network/pools?page=1', fetchFn, useCache),
      category === 'new_pools'
        ? fetchGeckoTerminalPoolsEndpoint('/networks/sui-network/new_pools?page=1', fetchFn, useCache)
        : Promise.resolve([] as SuiDexPoolSummary[]),
      fetchSuiDefiTvlSummary(fetchFn, useCache),
      getLaunchedFn().catch(() => []),
    ]);

  const suiQuote = suiQuoteRes.status === 'fulfilled' ? suiQuoteRes.value : null;
  let allPools: SuiDexPoolSummary[] = [];

  const seenAddrs = new Set<string>();
  const addPools = (list: SuiDexPoolSummary[]) => {
    for (const p of list) {
      const k = p.poolAddress.toLowerCase();
      if (!seenAddrs.has(k)) {
        seenAddrs.add(k);
        allPools.push(p);
      }
    }
  };

  if (category === 'new_pools' && newPoolsRes.status === 'fulfilled') {
    addPools(newPoolsRes.value);
  }
  if (trendingRes.status === 'fulfilled') addPools(trendingRes.value);
  if (topPoolsRes.status === 'fulfilled') addPools(topPoolsRes.value);

  // Fallback to DexScreener if GeckoTerminal failed or rate-limited
  if (allPools.length === 0) {
    const dsFallback = await searchSuiDexPoolsFallback('SUI USDC CETUS DEEP WAL', fetchFn).catch(
      () => []
    );
    addPools(dsFallback);
  }

  let selectedPools = [...allPools];
  if (category === 'top_volume') {
    selectedPools.sort((a, b) => b.volume24hUsd - a.volume24hUsd);
  } else if (category === 'gainers') {
    selectedPools = selectedPools
      .filter((p) => p.liquidityUsd >= 5_000 && (p.change24hPct ?? -999) > -999)
      .sort((a, b) => (b.change24hPct ?? -999) - (a.change24hPct ?? -999));
  } else if (category === 'losers') {
    selectedPools = selectedPools
      .filter((p) => p.liquidityUsd >= 5_000 && (p.change24hPct ?? 999) < 999)
      .sort((a, b) => (a.change24hPct ?? 999) - (b.change24hPct ?? 999));
  }

  const advancers = allPools.filter((p) => (p.change24hPct ?? 0) > 0).length;
  const decliners = allPools.filter((p) => (p.change24hPct ?? 0) < 0).length;
  const totalBuys24h = allPools.reduce((s, p) => s + p.buys24h, 0);
  const totalSells24h = allPools.reduce((s, p) => s + p.sells24h, 0);
  const totalSwaps = totalBuys24h + totalSells24h;
  const aggregateBuyPressurePct =
    totalSwaps > 0 ? Number(((totalBuys24h / totalSwaps) * 100).toFixed(1)) : 50;
  const sampled24hDexVolumeUsd = Math.round(allPools.reduce((s, p) => s + p.volume24hUsd, 0));

  const breadthRatio = advancers + decliners > 0 ? advancers / (advancers + decliners) : 0.5;
  const sentiment =
    breadthRatio >= 0.62 && aggregateBuyPressurePct >= 53
      ? 'RISK_ON_BULLISH'
      : breadthRatio >= 0.48
        ? 'CONSTRUCTIVE'
        : breadthRatio <= 0.35 && aggregateBuyPressurePct < 48
          ? 'DEFENSIVE_BEARISH'
          : 'NEUTRAL_CHOP';

  const suiUsd = suiQuote?.priceUsd ?? 0;
  const launchedRows = launchedRes.status === 'fulfilled' ? launchedRes.value : [];
  const bondingCurves = launchedRows.slice(0, 10).map((tok) => {
    const isGraduated = tok.status === 'GRADUATED_VAULT' || tok.status === 'CETUS_LIVE';
    return {
      symbol: tok.token_symbol,
      name: tok.token_name,
      coinType: tok.coin_type,
      tunnelObjectId: tok.tunnel_object_id,
      status: tok.status,
      isGraduated,
      cetusPoolId: tok.cetus_pool_id,
      createdAt: tok.created_at,
    };
  });

  const defi =
    defiRes.status === 'fulfilled' ? defiRes.value : { suiTvlUsd: null, topProtocols: [] };

  return {
    category,
    asOf: new Date().toISOString(),
    suiSpot: suiQuote
      ? {
          priceUsd: suiQuote.priceUsd,
          priceInCurrency: suiQuote.price,
          currency: suiQuote.currency,
          formattedPrice: suiQuote.formattedPrice,
          change24hPct: suiQuote.change24hPct,
          high24hUsd: suiQuote.high24hUsd,
          low24hUsd: suiQuote.low24hUsd,
          volume24hUsd: suiQuote.volume24hUsd,
          marketCapUsd: suiQuote.marketCapUsd,
          source: suiQuote.source,
        }
      : null,
    marketPulse: {
      sentiment,
      advancers,
      decliners,
      aggregateBuyPressurePct,
      sampledPoolsCount: allPools.length,
      sampled24hDexVolumeUsd,
      suiChainTvlUsd: defi.suiTvlUsd,
      suiSpotUsd: suiUsd || null,
    },
    pools: selectedPools.slice(0, limit),
    topDefiProtocols: defi.topProtocols,
    bondingCurves,
  };
}

// ============================================================================
// RESOLVE POOL + FETCH OHLCV + ANALYZE SUI ASSET
// ============================================================================

export async function resolveBestSuiPoolForAsset(
  rawAsset: string,
  fetchFn: MarketFetchFn = DEFAULT_MARKET_FETCH,
  useCache = fetchFn === DEFAULT_MARKET_FETCH
): Promise<SuiDexPoolSummary | null> {
  const cleaned = rawAsset.trim().replace(/^\$/, '');
  const upper = cleaned.toUpperCase();
  const cacheKey = upper || 'SUI';

  if (useCache) {
    const cached = cachedPoolByAsset.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAtMs < POOL_CACHE_TTL_MS) {
      return cached.pool;
    }
    const pending = inFlightPoolByAsset.get(cacheKey);
    if (pending) return pending;
  }

  const work = (async (): Promise<SuiDexPoolSummary | null> => {
    // Case 1: Direct 0x... pool address (66 chars without `::`)
    if (/^0x[0-9a-fA-F]{40,64}$/.test(cleaned) && !cleaned.includes('::')) {
      const res = await fetchFn(
        `${GECKOTERMINAL_BASE}/networks/sui-network/pools/${cleaned}`,
        {
          headers: GECKOTERMINAL_HEADERS,
          signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        }
      ).catch(() => null);
      if (res?.ok) {
        const json = (await res.json()) as { data?: Record<string, any> };
        const parsed = json?.data ? parseGeckoTerminalPool(json.data) : null;
        if (parsed) {
          if (useCache) cachedPoolByAsset.set(cacheKey, { fetchedAtMs: Date.now(), pool: parsed });
          return parsed;
        }
      }
    }

    const known = KNOWN_SUI_ECOSYSTEM_TOKENS[upper];
    const searchQuery = known
      ? known.searchQuery
      : cleaned.includes('::')
        ? cleaned.split('::').pop() || cleaned
        : cleaned;

    let candidates: SuiDexPoolSummary[] = [];
    const searchRes = await fetchFn(
      `${GECKOTERMINAL_BASE}/search/pools?query=${encodeURIComponent(searchQuery)}&network=sui-network&page=1`,
      {
        headers: GECKOTERMINAL_HEADERS,
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      }
    ).catch(() => null);

    if (searchRes?.ok) {
      const json = (await searchRes.json()) as { data?: Array<Record<string, any>> };
      candidates = (json?.data || [])
        .map(parseGeckoTerminalPool)
        .filter((p): p is SuiDexPoolSummary => Boolean(p));
    }

    if (candidates.length === 0) {
      candidates = await searchSuiDexPoolsFallback(`${searchQuery} SUI`, fetchFn).catch(() => []);
    }

    if (candidates.length === 0) return null;

    const targetSymUpper = (
      known?.symbol || (cleaned.includes('::') ? cleaned.split('::').pop()! : cleaned)
    ).toUpperCase();
    const exactBase = candidates.filter((p) => p.baseSymbol.toUpperCase() === targetSymUpper);
    const poolSet = exactBase.length > 0 ? exactBase : candidates;

    // Rank by liquidity + 24h volume so we always analyze the deepest, cleanest primary pool
    poolSet.sort((a, b) => b.liquidityUsd + b.volume24hUsd - (a.liquidityUsd + a.volume24hUsd));
    const best = poolSet[0] || null;
    if (useCache && best) {
      cachedPoolByAsset.set(cacheKey, { fetchedAtMs: Date.now(), pool: best });
    }
    return best;
  })();

  if (useCache) {
    inFlightPoolByAsset.set(cacheKey, work);
    try {
      return await work;
    } finally {
      inFlightPoolByAsset.delete(cacheKey);
    }
  }
  return work;
}

export type AnalysisTimeframe = '5m' | '15m' | '1h' | '4h' | '1d';

function mapTimeframeToGeckoOhlcv(tf: AnalysisTimeframe): {
  unit: 'minute' | 'hour' | 'day';
  aggregate: number;
  cbGranularity: number;
} {
  switch (tf) {
    case '5m':
      return { unit: 'minute', aggregate: 5, cbGranularity: 300 };
    case '15m':
      return { unit: 'minute', aggregate: 15, cbGranularity: 900 };
    case '4h':
      return { unit: 'hour', aggregate: 4, cbGranularity: 14400 };
    case '1d':
      return { unit: 'day', aggregate: 1, cbGranularity: 86400 };
    case '1h':
    default:
      return { unit: 'hour', aggregate: 1, cbGranularity: 3600 };
  }
}

export async function fetchPoolOhlcvCandles(
  poolAddress: string,
  timeframe: AnalysisTimeframe,
  isSuiBase: boolean,
  fetchFn: MarketFetchFn = DEFAULT_MARKET_FETCH,
  useCache = fetchFn === DEFAULT_MARKET_FETCH
): Promise<OhlcvCandle[]> {
  const cacheKey = `${poolAddress}|${timeframe}|${isSuiBase}`;
  if (useCache) {
    const cached = cachedPoolOhlcv.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAtMs < POOL_OHLCV_CACHE_TTL_MS) {
      return cached.candles;
    }
    const pending = inFlightPoolOhlcv.get(cacheKey);
    if (pending) return pending;
  }

  const work = (async (): Promise<OhlcvCandle[]> => {
    const { unit, aggregate, cbGranularity } = mapTimeframeToGeckoOhlcv(timeframe);
    const gtUrl = `${GECKOTERMINAL_BASE}/networks/sui-network/pools/${poolAddress}/ohlcv/${unit}?aggregate=${aggregate}&limit=80&currency=usd`;
    const res = await fetchFn(gtUrl, {
      headers: GECKOTERMINAL_HEADERS,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    }).catch(() => null);

    if (res?.ok) {
      const json = (await res.json()) as {
        data?: { attributes?: { ohlcv_list?: Array<[number, number, number, number, number, number]> } };
      };
      const list = json?.data?.attributes?.ohlcv_list || [];
      if (list.length > 0) {
        const candles = list
          .map(([ts, o, h, l, c, v]) => ({
            timestampSec: Number(ts),
            open: Number(o),
            high: Number(h),
            low: Number(l),
            close: Number(c),
            volume: Number(v),
          }))
          .filter((c) => Number.isFinite(c.close) && c.close > 0)
          .sort((a, b) => a.timestampSec - b.timestampSec);
        if (useCache && candles.length > 0) {
          cachedPoolOhlcv.set(cacheKey, { fetchedAtMs: Date.now(), candles });
        }
        return candles;
      }
    }

    // Fallback for SUI/USD candles via Coinbase Exchange if GeckoTerminal OHLCV was rate-limited
    if (isSuiBase) {
      const cbRes = await fetchFn(`${COINBASE_SUI_CANDLES_URL}?granularity=${cbGranularity}`, {
        headers: { Accept: 'application/json', 'User-Agent': 'iwallet-sui-market-intel/1.0' },
        signal: AbortSignal.timeout(COINBASE_FAST_TIMEOUT_MS),
      }).catch(() => null);
      if (cbRes?.ok) {
        const rows = (await cbRes.json()) as Array<[number, number, number, number, number, number]>;
        if (Array.isArray(rows) && rows.length > 0) {
          const candles = rows
            .slice(0, 80)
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
          if (useCache && candles.length > 0) {
            cachedPoolOhlcv.set(cacheKey, { fetchedAtMs: Date.now(), candles });
          }
          return candles;
        }
      }
    }

    return [];
  })();

  if (useCache) {
    inFlightPoolOhlcv.set(cacheKey, work);
    try {
      return await work;
    } finally {
      inFlightPoolOhlcv.delete(cacheKey);
    }
  }
  return work;
}

export interface AnalyzeSuiMarketOptions {
  asset?: string;
  timeframe?: AnalysisTimeframe;
  tradeSizeUsd?: number;
  fresh?: boolean;
  fetchFn?: MarketFetchFn;
  getLatestTokenFn?: typeof getLatestLaunchedToken;
  getTunnelTradesFn?: typeof getTradesForTunnel;
}

export async function analyzeSuiMarket(options: AnalyzeSuiMarketOptions = {}) {
  const fetchFn: MarketFetchFn = options.fetchFn || DEFAULT_MARKET_FETCH;
  const useCache = !options.fresh && fetchFn === DEFAULT_MARKET_FETCH;
  const rawAsset = (options.asset || 'SUI').trim();
  const timeframe: AnalysisTimeframe = options.timeframe || '1h';
  const customTradeUsd =
    options.tradeSizeUsd && Number.isFinite(options.tradeSizeUsd) && options.tradeSizeUsd > 0
      ? options.tradeSizeUsd
      : 1_000;

  const [pool, suiSpot] = await Promise.all([
    resolveBestSuiPoolForAsset(rawAsset, fetchFn, useCache),
    fetchRealtimeSuiPrice({ currency: 'USD', fresh: options.fresh, fetchFn }).catch(() => null),
  ]);

  // If no public DEX pool matched, check if `rawAsset` is an active iWallet Launchpad BondingCurveTunnel!
  if (!pool) {
    const getTokFn = options.getLatestTokenFn || getLatestLaunchedToken;
    const getTradesFn = options.getTunnelTradesFn || getTradesForTunnel;
    const localToken = options.getLatestTokenFn
      ? await getTokFn(rawAsset.replace(/^\$/, '')).catch(() => undefined)
      : await withTimeoutFallback(
          getTokFn(rawAsset.replace(/^\$/, '')),
          DB_FALLBACK_TIMEOUT_MS,
          undefined
        );
    if (localToken && localToken.tunnel_object_id) {
      const trades = options.getTunnelTradesFn
        ? await getTradesFn(localToken.tunnel_object_id).catch(() => [])
        : await withTimeoutFallback(
            getTradesFn(localToken.tunnel_object_id),
            DB_FALLBACK_TIMEOUT_MS,
            []
          );
      const last = trades[trades.length - 1];
      const reserveSui = Number(last?.reserve_sui_mist || '100000000') / 1e9;
      const reserveTokens = Math.max(1e-9, Number(last?.reserve_token_raw || '1000000000000000') / 1e9);
      const spotSui = reserveSui / reserveTokens;
      const suiUsd = suiSpot?.priceUsd || 0;
      const spotUsd = suiUsd > 0 ? spotSui * suiUsd : spotSui;

      const curveCandles: OhlcvCandle[] = trades.map((t, idx) => {
        const px = suiUsd > 0 ? t.price_sui * suiUsd : t.price_sui;
        const tsSec = Math.floor(new Date(t.created_at).getTime() / 1000) || 1_760_000_000 + idx * 60;
        const volUsd = (Number(t.sui_amount_mist || '0') / 1e9) * (suiUsd || 1);
        return { timestampSec: tsSec, open: px, high: px, low: px, close: px, volume: volUsd };
      });

      const ta = computeTechnicalIndicators(curveCandles, spotUsd);
      return {
        venueType: 'IWALLET_BONDING_CURVE' as const,
        asset: localToken.token_symbol,
        name: localToken.token_name,
        coinType: localToken.coin_type,
        tunnelObjectId: localToken.tunnel_object_id,
        timeframe,
        spotPriceSui: roundSig(spotSui),
        spotPriceUsd: suiUsd > 0 ? roundSig(spotUsd) : null,
        reserveSui: roundSig(reserveSui),
        reserveTokens: roundSig(reserveTokens),
        graduationProgressPct: Number(Math.min(100, (reserveSui / 500) * 100).toFixed(2)),
        technicalAnalysis: ta,
        slippageEstimates: [10, 50, 250].map((suiIn) => ({
          tradeSizeSui: suiIn,
          estimatedTokensOut: Number(((reserveTokens * suiIn) / (reserveSui + suiIn)).toFixed(2)),
          priceImpactPct: Number(((suiIn / (reserveSui + suiIn)) * 100).toFixed(2)),
        })),
        asOf: new Date().toISOString(),
      };
    }

    throw new Error(
      `Could not find an active Sui DEX pool or iWallet BondingCurveTunnel matching "${rawAsset}". Provide a Sui ticker (e.g. SUI, CETUS, DEEP, WAL, SCA, SEND), Move coinType, or 0x pool address.`
    );
  }

  const isSuiBase = pool.baseSymbol.toUpperCase() === 'SUI';
  const effectiveSpotUsd =
    isSuiBase && suiSpot?.priceUsd ? suiSpot.priceUsd : pool.priceUsd;

  const candles = await fetchPoolOhlcvCandles(
    pool.poolAddress,
    timeframe,
    isSuiBase,
    fetchFn,
    useCache
  );
  const ta = computeTechnicalIndicators(candles, effectiveSpotUsd);

  const feePct = pool.feePct ?? 0.25;
  const tradeSizes = Array.from(new Set([100, 1_000, 5_000, Math.round(customTradeUsd)])).sort(
    (a, b) => a - b
  );
  const slippageEstimates = tradeSizes.map((usd) => ({
    tradeSizeUsd: usd,
    estimatedPriceImpactPct: estimatePoolPriceImpactPct(usd, pool.liquidityUsd, feePct),
  }));

  const volumeToLiquidityRatio =
    pool.liquidityUsd > 0
      ? Number((pool.volume24hUsd / pool.liquidityUsd).toFixed(3))
      : 0;

  return {
    venueType: 'SUI_DEX_POOL' as const,
    asset: pool.baseSymbol,
    pairName: pool.pairName,
    dex: pool.dex,
    poolAddress: pool.poolAddress,
    suiscanPoolUrl: pool.suiscanPoolUrl,
    baseCoinType: pool.baseCoinType,
    timeframe,
    spotPriceUsd: roundSig(effectiveSpotUsd),
    spotPriceSui: pool.priceSui,
    priceChanges: {
      m5Pct: pool.change5mPct,
      h1Pct: pool.change1hPct,
      h6Pct: pool.change6hPct,
      h24Pct: pool.change24hPct,
    },
    liquidityAndOrderFlow: {
      liquidityUsd: pool.liquidityUsd,
      volume1hUsd: pool.volume1hUsd,
      volume24hUsd: pool.volume24hUsd,
      volumeToLiquidityRatio,
      fdvUsd: pool.fdvUsd,
      marketCapUsd: pool.marketCapUsd,
      buys1h: pool.buys1h,
      sells1h: pool.sells1h,
      buys24h: pool.buys24h,
      sells24h: pool.sells24h,
      buyPressure24hPct: pool.buyPressure24hPct,
      uniqueTraders24h: pool.uniqueTraders24h,
      liquidityHealth:
        pool.liquidityUsd >= 250_000
          ? 'DEEP_INSTITUTIONAL'
          : pool.liquidityUsd >= 50_000
            ? 'MODERATE_TRADABLE'
            : 'THIN_HIGH_SLIPPAGE',
    },
    technicalAnalysis: ta,
    slippageEstimates,
    asOf: new Date().toISOString(),
  };
}

// ============================================================================
// LIVE ON-CHAIN SUI DEX & BONDING CURVE TRADE TAPE / WHALE FLOW INSPECTOR
// ============================================================================

export interface InspectSuiTradesOptions {
  asset?: string;
  side?: 'ALL' | 'BUY' | 'SELL';
  minUsdValue?: number;
  traderAddress?: string;
  limit?: number;
  source?: 'auto' | 'dex' | 'bonding_curve';
  whaleThresholdUsd?: number;
  fetchFn?: MarketFetchFn;
  getLatestTokenFn?: typeof getLatestLaunchedToken;
  getTunnelTradesFn?: typeof getTradesForTunnel;
}

export async function inspectSuiTrades(options: InspectSuiTradesOptions = {}) {
  const fetchFn: MarketFetchFn = options.fetchFn || DEFAULT_MARKET_FETCH;
  const useCache = fetchFn === DEFAULT_MARKET_FETCH;
  const rawAsset = (options.asset || 'SUI').trim();
  const sideFilter = options.side || 'ALL';
  const minUsd = options.minUsdValue && options.minUsdValue > 0 ? options.minUsdValue : 0;
  const traderFilter = (options.traderAddress || '').trim().toLowerCase();
  const limit = Math.max(1, Math.min(50, options.limit ?? 20));
  const whaleThresholdUsd = options.whaleThresholdUsd ?? 1_000;
  const sourceMode = options.source || 'auto';

  let trades: SuiExecutedTradeItem[] = [];
  let resolvedPool: SuiDexPoolSummary | null = null;
  let venueLabel = 'Sui DEX';

  if (sourceMode !== 'bonding_curve') {
    resolvedPool = await resolveBestSuiPoolForAsset(rawAsset, fetchFn, useCache);
    if (resolvedPool) {
      venueLabel = `${resolvedPool.dex} (${resolvedPool.pairName})`;
      const res = await fetchFn(
        `${GECKOTERMINAL_BASE}/networks/sui-network/pools/${resolvedPool.poolAddress}/trades`,
        {
          headers: GECKOTERMINAL_HEADERS,
          signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
        }
      ).catch(() => null);

      if (res?.ok) {
        const json = (await res.json()) as { data?: Array<Record<string, any>> };
        for (const row of json?.data || []) {
          const a = row?.attributes;
          if (!a) continue;
          const kind = String(a.kind || '').toLowerCase();
          const side: 'BUY' | 'SELL' = kind === 'sell' ? 'SELL' : 'BUY';
          const volumeUsd = Number(Number(a.volume_in_usd || 0).toFixed(2));
          const txDigest = String(a.tx_hash || '').trim();
          const traderAddress = String(a.tx_from_address || '').trim();
          const fromAmt = Number(a.from_token_amount || 0);
          const toAmt = Number(a.to_token_amount || 0);
          const tokenAmount = side === 'BUY' ? toAmt : fromAmt;
          const quoteAmount = side === 'BUY' ? fromAmt : toAmt;
          const priceUsd =
            side === 'BUY'
              ? Number(a.price_to_in_usd || resolvedPool.priceUsd || 0)
              : Number(a.price_from_in_usd || resolvedPool.priceUsd || 0);

          trades.push({
            txDigest,
            suiscanTxUrl: txDigest ? `https://suiscan.xyz/mainnet/tx/${txDigest}` : '',
            checkpoint: typeof a.block_number === 'number' ? a.block_number : null,
            timestamp: String(a.block_timestamp || new Date().toISOString()),
            side,
            traderAddress,
            baseSymbol: resolvedPool.baseSymbol,
            quoteSymbol: resolvedPool.quoteSymbol,
            tokenAmount: roundSig(tokenAmount),
            quoteAmount: roundSig(quoteAmount),
            priceUsd: roundSig(priceUsd),
            volumeUsd,
            isWhale: volumeUsd >= whaleThresholdUsd,
            venue: resolvedPool.dex,
          });
        }
      }
    }
  }

  // Check local iWallet BondingCurveTunnel trades only when no public DEX pool matched (or explicitly requested)
  if ((!resolvedPool && trades.length === 0) || sourceMode === 'bonding_curve') {
    const getTokFn = options.getLatestTokenFn || getLatestLaunchedToken;
    const getTradesFn = options.getTunnelTradesFn || getTradesForTunnel;
    const suiSpot = await fetchRealtimeSuiPrice({ currency: 'USD', fetchFn }).catch(() => null);
    const suiUsd = suiSpot?.priceUsd || 0;
    const localTok = options.getLatestTokenFn
      ? await getTokFn(rawAsset.replace(/^\$/, '')).catch(() => undefined)
      : await withTimeoutFallback(
          getTokFn(rawAsset.replace(/^\$/, '')),
          DB_FALLBACK_TIMEOUT_MS,
          undefined
        );

    if (localTok?.tunnel_object_id) {
      venueLabel = `iWallet BondingCurve (${localTok.token_symbol}/SUI)`;
      const curveTrades = options.getTunnelTradesFn
        ? await getTradesFn(localTok.tunnel_object_id).catch(() => [])
        : await withTimeoutFallback(
            getTradesFn(localTok.tunnel_object_id),
            DB_FALLBACK_TIMEOUT_MS,
            []
          );
      for (const ct of [...curveTrades].reverse()) {
        if (ct.side === 'SEED') continue;
        const suiAmt = Number(ct.sui_amount_mist || '0') / 1e9;
        const tokAmt = Number(ct.token_amount_raw || '0') / 1e9;
        const volUsd = Number((suiAmt * (suiUsd || 1)).toFixed(2));
        const pxUsd = suiUsd > 0 ? ct.price_sui * suiUsd : ct.price_sui;
        const digest = ct.tx_digest || '';

        trades.push({
          txDigest: digest,
          suiscanTxUrl: digest ? `${SUI_EXPLORER_BASE_URL}/tx/${digest}` : '',
          checkpoint: null,
          timestamp: ct.created_at,
          side: ct.side === 'SELL' ? 'SELL' : 'BUY',
          traderAddress: ct.trader,
          baseSymbol: localTok.token_symbol,
          quoteSymbol: 'SUI',
          tokenAmount: roundSig(tokAmt),
          quoteAmount: roundSig(suiAmt),
          priceUsd: roundSig(pxUsd),
          volumeUsd: volUsd,
          isWhale: volUsd >= whaleThresholdUsd,
          venue: 'iwallet-bonding-curve',
        });
      }
    }
  }

  // Compute full-window order-flow statistics BEFORE applying display `limit`, after side/minUsd/wallet filters
  const filtered = trades.filter((t) => {
    if (sideFilter !== 'ALL' && t.side !== sideFilter) return false;
    if (minUsd > 0 && t.volumeUsd < minUsd) return false;
    if (traderFilter && t.traderAddress.toLowerCase() !== traderFilter) return false;
    return true;
  });

  let buyCount = 0;
  let sellCount = 0;
  let buyVolumeUsd = 0;
  let sellVolumeUsd = 0;
  let whaleTradesCount = 0;
  let largestTrade: SuiExecutedTradeItem | null = null;

  const byTrader = new Map<
    string,
    { traderAddress: string; tradeCount: number; buyUsd: number; sellUsd: number }
  >();

  for (const t of filtered) {
    if (t.side === 'BUY') {
      buyCount += 1;
      buyVolumeUsd += t.volumeUsd;
    } else {
      sellCount += 1;
      sellVolumeUsd += t.volumeUsd;
    }
    if (t.isWhale) whaleTradesCount += 1;
    if (!largestTrade || t.volumeUsd > largestTrade.volumeUsd) {
      largestTrade = t;
    }
    if (t.traderAddress) {
      const k = t.traderAddress.toLowerCase();
      const prev = byTrader.get(k) || {
        traderAddress: t.traderAddress,
        tradeCount: 0,
        buyUsd: 0,
        sellUsd: 0,
      };
      prev.tradeCount += 1;
      if (t.side === 'BUY') prev.buyUsd += t.volumeUsd;
      else prev.sellUsd += t.volumeUsd;
      byTrader.set(k, prev);
    }
  }

  const netFlowUsd = Number((buyVolumeUsd - sellVolumeUsd).toFixed(2));
  const totalVol = buyVolumeUsd + sellVolumeUsd;
  const flowBias: 'NET_ACCUMULATION' | 'NET_DISTRIBUTION' | 'BALANCED' =
    totalVol <= 0
      ? 'BALANCED'
      : netFlowUsd / totalVol >= 0.12
        ? 'NET_ACCUMULATION'
        : netFlowUsd / totalVol <= -0.12
          ? 'NET_DISTRIBUTION'
          : 'BALANCED';

  const topTraders = Array.from(byTrader.values())
    .map((w) => ({
      traderAddress: w.traderAddress,
      tradeCount: w.tradeCount,
      buyVolumeUsd: Number(w.buyUsd.toFixed(2)),
      sellVolumeUsd: Number(w.sellUsd.toFixed(2)),
      netUsd: Number((w.buyUsd - w.sellUsd).toFixed(2)),
      suiscanAccountUrl: `https://suiscan.xyz/mainnet/account/${w.traderAddress}`,
    }))
    .sort((a, b) => b.buyVolumeUsd + b.sellVolumeUsd - (a.buyVolumeUsd + a.sellVolumeUsd))
    .slice(0, 5);

  return {
    asset: resolvedPool?.baseSymbol || rawAsset.toUpperCase(),
    venue: venueLabel,
    poolAddress: resolvedPool?.poolAddress || null,
    filtersApplied: {
      side: sideFilter,
      minUsdValue: minUsd,
      traderAddress: traderFilter || null,
      limit,
    },
    tapeSummary: {
      sampledTrades: filtered.length,
      buyCount,
      sellCount,
      buyVolumeUsd: Number(buyVolumeUsd.toFixed(2)),
      sellVolumeUsd: Number(sellVolumeUsd.toFixed(2)),
      netFlowUsd,
      flowBias,
      averageTradeUsd:
        filtered.length > 0 ? Number((totalVol / filtered.length).toFixed(2)) : 0,
      whaleThresholdUsd,
      whaleTradesCount,
      largestTrade,
    },
    topTraders,
    trades: filtered.slice(0, limit),
    asOf: new Date().toISOString(),
  };
}
