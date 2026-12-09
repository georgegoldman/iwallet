import type { AnalysisTimeframe, OhlcvCandle } from '../market/sui-market-intel.js';

/**
 * Strictly stationary, scale-invariant 22-feature schema shared identically between
 * offline walk-forward GBDT training and live NestJS inference (zero raw prices ->
 * trees extrapolate cleanly to new all-time highs or lows with zero train/serve skew).
 */
export const MARKET_FEATURE_NAMES = [
  'ret_1',
  'ret_3',
  'ret_6',
  'ret_12',
  'ret_24',
  'ewma_vol_ann',
  'vol_ratio_6_24',
  'rsi_14_norm',
  'macd_hist_pct',
  'bb_pos',
  'bb_width_pct',
  'ema_9_21_spread_pct',
  'price_vs_ema50_pct',
  'price_vs_vwap_pct',
  'atr_14_pct',
  'volume_zscore_20',
  'efficiency_ratio_14',
  'btc_ret_6',
  'btc_corr_24',
  'cvd_flow_bias',
  'fng_norm',
  'news_sentiment',
] as const;

export type MarketFeatureName = (typeof MARKET_FEATURE_NAMES)[number];

export type MarketRegimeClass = 'TREND_UP' | 'TREND_DOWN' | 'CHOP_RANGE' | 'VOL_SHOCK';

export const MARKET_REGIME_CLASSES: readonly MarketRegimeClass[] = [
  'TREND_UP',
  'TREND_DOWN',
  'CHOP_RANGE',
  'VOL_SHOCK',
] as const;

export interface ExternalFeatureContext {
  btcCandles?: ReadonlyArray<OhlcvCandle>;
  btcRet6?: number;
  btcCorr24?: number;
  cvdFlowBias?: number; // -1..+1
  fearAndGreedValue?: number | null; // 0..100
  newsSentimentScore?: number; // -1..+1
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(lo, Math.min(hi, v));
}

function safeLogReturn(cur: number, prev: number): number {
  if (!Number.isFinite(cur) || !Number.isFinite(prev) || cur <= 0 || prev <= 0) return 0;
  return clamp(Math.log(cur / prev), -0.5, 0.5);
}

function timeframeHours(tf: AnalysisTimeframe): number {
  switch (tf) {
    case '5m':
      return 5 / 60;
    case '15m':
      return 0.25;
    case '4h':
      return 4;
    case '1d':
      return 24;
    case '1h':
    default:
      return 1;
  }
}

function computeEmaSeries(values: ReadonlyArray<number>, period: number): number[] {
  const n = values.length;
  if (n === 0) return [];
  const k = 2 / (period + 1);
  const out = new Array<number>(n);
  out[0] = values[0]!;
  for (let i = 1; i < n; i++) {
    out[i] = values[i]! * k + out[i - 1]! * (1 - k);
  }
  return out;
}

function computeRsiAt(closes: ReadonlyArray<number>, idx: number, period = 14): number {
  if (idx < 2) return 50;
  const start = Math.max(1, idx - period * 2);
  let avgGain = 0;
  let avgLoss = 0;
  let count = 0;
  for (let i = start; i <= idx; i++) {
    const diff = closes[i]! - closes[i - 1]!;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    if (count < period) {
      avgGain += gain;
      avgLoss += loss;
      count += 1;
      if (count === period) {
        avgGain /= period;
        avgLoss /= period;
      }
    } else {
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
    }
  }
  if (count < period && count > 0) {
    avgGain /= count;
    avgLoss /= count;
  }
  if (avgLoss <= 1e-12) return avgGain > 0 ? 100 : 50;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

function computeRollingStd(values: ReadonlyArray<number>): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  let sq = 0;
  for (const v of values) {
    const d = v - mean;
    sq += d * d;
  }
  return Math.sqrt(sq / values.length);
}

function computePearsonCorr(a: ReadonlyArray<number>, b: ReadonlyArray<number>): number {
  const n = Math.min(a.length, b.length);
  if (n < 5) return 0;
  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < n; i++) {
    sumA += a[i]!;
    sumB += b[i]!;
  }
  const meanA = sumA / n;
  const meanB = sumB / n;
  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i]! - meanA;
    const db = b[i]! - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  const denom = Math.sqrt(denA * denB);
  if (denom <= 1e-12) return 0;
  return clamp(num / denom, -1, 1);
}

export interface PrecomputedCandleSeries {
  candles: OhlcvCandle[];
  closes: number[];
  ema9: number[];
  ema12: number[];
  ema21: number[];
  ema26: number[];
  ema50: number[];
  macdHist: number[];
  logReturns: number[];
  timeframe: AnalysisTimeframe;
}

export function precomputeCandleSeries(
  rawCandles: ReadonlyArray<OhlcvCandle>,
  timeframe: AnalysisTimeframe = '1h'
): PrecomputedCandleSeries {
  const candles = [...rawCandles]
    .filter((c) => Number.isFinite(c.close) && c.close > 0)
    .sort((a, b) => a.timestampSec - b.timestampSec);
  const closes = candles.map((c) => c.close);
  const ema9 = computeEmaSeries(closes, 9);
  const ema12 = computeEmaSeries(closes, 12);
  const ema21 = computeEmaSeries(closes, 21);
  const ema26 = computeEmaSeries(closes, 26);
  const ema50 = computeEmaSeries(closes, 50);
  const macdLine = closes.map((_, i) => (ema12[i] ?? 0) - (ema26[i] ?? 0));
  const macdSignal = computeEmaSeries(macdLine, 9);
  const macdHist = macdLine.map((v, i) => v - (macdSignal[i] ?? 0));
  const logReturns = closes.map((c, i) => (i === 0 ? 0 : safeLogReturn(c, closes[i - 1]!)));

  return {
    candles,
    closes,
    ema9,
    ema12,
    ema21,
    ema26,
    ema50,
    macdHist,
    logReturns,
    timeframe,
  };
}

function alignBtcMetricsAtTimestamp(
  series: PrecomputedCandleSeries,
  idx: number,
  btcSeries?: PrecomputedCandleSeries | null
): { btcRet6: number; btcCorr24: number } {
  if (!btcSeries || btcSeries.candles.length < 8) {
    return { btcRet6: 0, btcCorr24: 0 };
  }
  const targetTs = series.candles[idx]!.timestampSec;
  // Binary search latest BTC bar at or before targetTs (strictly causal — zero lookahead!)
  let lo = 0;
  let hi = btcSeries.candles.length - 1;
  let btcIdx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (btcSeries.candles[mid]!.timestampSec <= targetTs) {
      btcIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (btcIdx < 6) return { btcRet6: 0, btcCorr24: 0 };

  const btcRet6 = safeLogReturn(
    btcSeries.closes[btcIdx]!,
    btcSeries.closes[Math.max(0, btcIdx - 6)]!
  );

  // Align up to 24 recent return pairs
  const len = Math.min(24, idx, btcIdx);
  if (len < 6) return { btcRet6, btcCorr24: 0 };
  const assetRets = series.logReturns.slice(idx - len + 1, idx + 1);
  const btcRets = btcSeries.logReturns.slice(btcIdx - len + 1, btcIdx + 1);
  const btcCorr24 = computePearsonCorr(assetRets, btcRets);

  return { btcRet6, btcCorr24 };
}

/**
 * Extracts the strictly causal, scale-invariant 22-feature vector at bar index `idx`.
 * Multiplying every OHLCV price by any constant `k > 0` yields the EXACT same vector.
 */
export function extractStationaryFeatureVectorAt(
  series: PrecomputedCandleSeries,
  idx: number,
  opts?: {
    btcSeries?: PrecomputedCandleSeries | null;
    btcRet6Override?: number;
    btcCorr24Override?: number;
    cvdFlowBias?: number;
    fearAndGreedValue?: number | null;
    newsSentimentScore?: number;
  }
): number[] {
  const n = series.candles.length;
  if (n === 0 || idx < 0 || idx >= n) {
    return new Array<number>(MARKET_FEATURE_NAMES.length).fill(0);
  }

  const cur = series.candles[idx]!;
  const close = cur.close;

  const ret_1 = idx >= 1 ? safeLogReturn(close, series.closes[idx - 1]!) : 0;
  const ret_3 = idx >= 3 ? safeLogReturn(close, series.closes[idx - 3]!) : ret_1;
  const ret_6 = idx >= 6 ? safeLogReturn(close, series.closes[idx - 6]!) : ret_3;
  const ret_12 = idx >= 12 ? safeLogReturn(close, series.closes[idx - 12]!) : ret_6;
  const ret_24 = idx >= 24 ? safeLogReturn(close, series.closes[idx - 24]!) : ret_12;

  // EWMA volatility over trailing 48 bars
  const volStart = Math.max(1, idx - 47);
  const trailRets = series.logReturns.slice(volStart, idx + 1);
  let ewmaVar =
    trailRets.length > 0
      ? trailRets.reduce((acc, r) => acc + r * r, 0) / trailRets.length
      : 0.0001;
  const lambda = 0.94;
  for (const r of trailRets) {
    ewmaVar = lambda * ewmaVar + (1 - lambda) * r * r;
  }
  const barHours = Math.max(1 / 12, timeframeHours(series.timeframe));
  const ewma_vol_ann = clamp(
    Math.sqrt(Math.max(1e-10, ewmaVar)) / Math.sqrt(barHours) * Math.sqrt(8_760),
    0.1,
    3.0
  );

  // Volatility expansion ratio: 6-bar vs 24-bar realized std
  const std6 = computeRollingStd(series.logReturns.slice(Math.max(1, idx - 5), idx + 1));
  const std24 = computeRollingStd(series.logReturns.slice(Math.max(1, idx - 23), idx + 1));
  const vol_ratio_6_24 = std24 > 1e-8 ? clamp(std6 / std24, 0.2, 4.0) : 1.0;

  // RSI-14 normalized to [-1, +1]
  const rsi14 = computeRsiAt(series.closes, idx, 14);
  const rsi_14_norm = clamp((rsi14 - 50) / 50, -1, 1);

  // MACD histogram as % of close (scale invariant!)
  const macd_hist_pct = clamp(((series.macdHist[idx] ?? 0) / close) * 100, -10, 10);

  // Bollinger Band (20, 2) position & width
  const bbWindow = series.closes.slice(Math.max(0, idx - 19), idx + 1);
  const bbMid = bbWindow.reduce((a, b) => a + b, 0) / bbWindow.length;
  const bbStd = computeRollingStd(bbWindow);
  const bb_pos = bbStd > 1e-10 ? clamp((close - bbMid) / (2 * bbStd), -2.5, 2.5) : 0;
  const bb_width_pct = bbMid > 0 ? clamp((4 * bbStd) / bbMid, 0, 1.0) : 0;

  // Moving-average spreads (pure ratios — scale invariant!)
  const e9 = series.ema9[idx] || close;
  const e21 = series.ema21[idx] || close;
  const e50 = series.ema50[idx] || close;
  const ema_9_21_spread_pct = clamp((e9 - e21) / Math.max(1e-12, e21), -0.3, 0.3);
  const price_vs_ema50_pct = clamp((close - e50) / Math.max(1e-12, e50), -0.5, 0.5);

  // Trailing 24-bar VWAP distance
  let vwapNum = 0;
  let vwapDen = 0;
  for (let i = Math.max(0, idx - 23); i <= idx; i++) {
    const c = series.candles[i]!;
    const tp = (c.high + c.low + c.close) / 3;
    const vol = Math.max(0, c.volume || 0);
    vwapNum += tp * vol;
    vwapDen += vol;
  }
  const vwap = vwapDen > 0 ? vwapNum / vwapDen : close;
  const price_vs_vwap_pct = clamp((close - vwap) / Math.max(1e-12, vwap), -0.4, 0.4);

  // ATR-14 as fraction of close (scale invariant!)
  let trSum = 0;
  let trCnt = 0;
  for (let i = Math.max(1, idx - 13); i <= idx; i++) {
    const c = series.candles[i]!;
    const prevClose = series.closes[i - 1]!;
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - prevClose),
      Math.abs(c.low - prevClose)
    );
    trSum += tr;
    trCnt += 1;
  }
  const atr14 = trCnt > 0 ? trSum / trCnt : Math.max(0, cur.high - cur.low);
  const atr_14_pct = clamp(atr14 / close, 0, 0.5);

  // Log-volume z-score (20-bar)
  const logVols = series.candles
    .slice(Math.max(0, idx - 19), idx + 1)
    .map((c) => Math.log1p(Math.max(0, c.volume || 0)));
  const volMean = logVols.reduce((a, b) => a + b, 0) / Math.max(1, logVols.length);
  const volStd = computeRollingStd(logVols);
  const curLogVol = logVols[logVols.length - 1] ?? 0;
  const volume_zscore_20 = volStd > 1e-6 ? clamp((curLogVol - volMean) / volStd, -3, 3) : 0;

  // Kaufman Efficiency Ratio (14-bar): 1.0 = pure directional trend, 0.0 = pure chop
  const erStart = Math.max(0, idx - 14);
  const netMove = Math.abs(close - series.closes[erStart]!);
  let pathSum = 0;
  for (let i = erStart + 1; i <= idx; i++) {
    pathSum += Math.abs(series.closes[i]! - series.closes[i - 1]!);
  }
  const efficiency_ratio_14 = pathSum > 1e-12 ? clamp(netMove / pathSum, 0, 1) : 0;

  // BTC macro alignment
  const btcAligned = alignBtcMetricsAtTimestamp(series, idx, opts?.btcSeries);
  const btc_ret_6 =
    typeof opts?.btcRet6Override === 'number' && Number.isFinite(opts.btcRet6Override)
      ? clamp(opts.btcRet6Override, -0.5, 0.5)
      : btcAligned.btcRet6;
  const btc_corr_24 =
    typeof opts?.btcCorr24Override === 'number' && Number.isFinite(opts.btcCorr24Override)
      ? clamp(opts.btcCorr24Override, -1, 1)
      : btcAligned.btcCorr24;

  // Order flow proxy: if explicit live CVD bias isn't available during offline OHLCV training,
  // approximate bar-level buying pressure via close location value (CLV) weighted by volume.
  let cvd_flow_bias = 0;
  if (typeof opts?.cvdFlowBias === 'number' && Number.isFinite(opts.cvdFlowBias)) {
    cvd_flow_bias = clamp(opts.cvdFlowBias, -1, 1);
  } else {
    let clvNum = 0;
    let clvDen = 0;
    for (let i = Math.max(0, idx - 5); i <= idx; i++) {
      const c = series.candles[i]!;
      const rng = c.high - c.low;
      const clv = rng > 1e-12 ? (2 * c.close - c.high - c.low) / rng : 0;
      const w = Math.max(1e-6, c.volume || 1);
      clvNum += clv * w;
      clvDen += w;
    }
    cvd_flow_bias = clvDen > 0 ? clamp(clvNum / clvDen, -1, 1) : 0;
  }

  const fng_norm =
    typeof opts?.fearAndGreedValue === 'number' && Number.isFinite(opts.fearAndGreedValue)
      ? clamp((opts.fearAndGreedValue - 50) / 50, -1, 1)
      : 0;

  const news_sentiment =
    typeof opts?.newsSentimentScore === 'number' && Number.isFinite(opts.newsSentimentScore)
      ? clamp(opts.newsSentimentScore, -1, 1)
      : 0;

  return [
    ret_1,
    ret_3,
    ret_6,
    ret_12,
    ret_24,
    ewma_vol_ann,
    vol_ratio_6_24,
    rsi_14_norm,
    macd_hist_pct,
    bb_pos,
    bb_width_pct,
    ema_9_21_spread_pct,
    price_vs_ema50_pct,
    price_vs_vwap_pct,
    atr_14_pct,
    volume_zscore_20,
    efficiency_ratio_14,
    btc_ret_6,
    btc_corr_24,
    cvd_flow_bias,
    fng_norm,
    news_sentiment,
  ];
}

/**
 * Convenience wrapper extracting the latest stationary feature vector from live candles + context.
 */
export function extractLatestMarketFeatures(
  candles: ReadonlyArray<OhlcvCandle>,
  timeframe: AnalysisTimeframe,
  context?: ExternalFeatureContext
): {
  vector: number[];
  named: Record<MarketFeatureName, number>;
  series: PrecomputedCandleSeries;
} {
  const series = precomputeCandleSeries(candles, timeframe);
  const btcSeries =
    context?.btcCandles && context.btcCandles.length >= 8
      ? precomputeCandleSeries(context.btcCandles, timeframe)
      : null;
  const vector = extractStationaryFeatureVectorAt(series, series.candles.length - 1, {
    btcSeries,
    btcRet6Override: context?.btcRet6,
    btcCorr24Override: context?.btcCorr24,
    cvdFlowBias: context?.cvdFlowBias,
    fearAndGreedValue: context?.fearAndGreedValue,
    newsSentimentScore: context?.newsSentimentScore,
  });

  const named = {} as Record<MarketFeatureName, number>;
  for (let i = 0; i < MARKET_FEATURE_NAMES.length; i++) {
    named[MARKET_FEATURE_NAMES[i]!] = Number((vector[i] ?? 0).toFixed(5));
  }
  return { vector, named, series };
}

/**
 * Assigns a ground-truth market regime class over the next `forwardBars` window
 * for supervised regime classification training:
 * - `VOL_SHOCK` (3): forward realized volatility spikes >= 1.85x trailing vol OR extreme range >= 3.2x ATR
 * - `TREND_UP` (0): forward log return >= +0.85 * expectedVol AND directional efficiency >= 0.35
 * - `TREND_DOWN` (1): forward log return <= -0.85 * expectedVol AND directional efficiency >= 0.35
 * - `CHOP_RANGE` (2): sideways / mean-reverting chop
 */
export function labelForwardRegimeClass(
  series: PrecomputedCandleSeries,
  idx: number,
  forwardBars: number
): number {
  const endIdx = Math.min(series.candles.length - 1, idx + forwardBars);
  if (endIdx <= idx + 1) return 2; // CHOP_RANGE

  const startClose = series.closes[idx]!;
  const endClose = series.closes[endIdx]!;
  const fwdRet = safeLogReturn(endClose, startClose);

  const trailRets = series.logReturns.slice(Math.max(1, idx - 23), idx + 1);
  const trailStd = Math.max(0.002, computeRollingStd(trailRets));
  const fwdRets = series.logReturns.slice(idx + 1, endIdx + 1);
  const fwdStd = computeRollingStd(fwdRets);

  let maxHi = startClose;
  let minLo = startClose;
  for (let i = idx + 1; i <= endIdx; i++) {
    const c = series.candles[i]!;
    if (c.high > maxHi) maxHi = c.high;
    if (c.low < minLo) minLo = c.low;
  }
  const fwdRangePct = (maxHi - minLo) / Math.max(1e-12, startClose);
  const expectedMove = trailStd * Math.sqrt(forwardBars);

  if (fwdStd >= trailStd * 1.85 || fwdRangePct >= expectedMove * 3.2) {
    return 3; // VOL_SHOCK
  }
  if (fwdRet >= Math.max(0.014, expectedMove * 0.65)) {
    return 0; // TREND_UP
  }
  if (fwdRet <= -Math.max(0.014, expectedMove * 0.65)) {
    return 1; // TREND_DOWN
  }
  return 2; // CHOP_RANGE
}
