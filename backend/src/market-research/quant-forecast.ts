import type { AnalysisTimeframe, OhlcvCandle } from '../market/sui-market-intel.js';
import type { GatheredMarketEvidence } from './market-data.js';
import type { StructuredNewsSentiment } from './news-sentiment.service.js';
import type { GbdtPredictionOutput } from './gbdt-engine.js';

export interface QuantIntelligenceInputs {
  newsSentiment?: StructuredNewsSentiment | null;
  mlSignal?: GbdtPredictionOutput | null;
}

export type ForecastHorizon = '24h' | '7d' | '30d';

export interface ScenarioProjection {
  probabilityPct: number;
  targetLowUsd: number;
  targetHighUsd: number;
  midpointUsd: number;
  expectedReturnPct: number;
  thesis: string;
}

export interface StrategyScenarioPlaybook {
  posture: 'MOMENTUM_CONTINUATION' | 'RANGE_MEAN_REVERSION' | 'DEFENSIVE_CAPITAL_PRESERVATION';
  breakoutTriggerUsd: number;
  pullbackZoneUsd: number;
  invalidationUsd: number;
  upsideTargetUsd: number;
  riskRewardRatio: number;
  summary: string;
}

export interface QuantForecastOutput {
  asset: string;
  spotPriceUsd: number;
  horizon: ForecastHorizon;
  timeframe: AnalysisTimeframe;
  directionalBias: 'BULLISH' | 'LEAN_BULLISH' | 'NEUTRAL' | 'LEAN_BEARISH' | 'BEARISH';
  confidenceScore: number;
  ewmaAnnualizedVolPct: number;
  horizonExpectedMovePct: number;
  scenarios: {
    bull: ScenarioProjection;
    base: ScenarioProjection;
    bear: ScenarioProjection;
  };
  keyLevels: {
    support: number[];
    resistance: number[];
    invalidationUsd: number;
    vwapUsd: number | null;
  };
  strategyPlaybook: StrategyScenarioPlaybook;
  observedMarketSignals: string[];
  projectionSeries: {
    timestampsSec: number[];
    basePath: number[];
    bullPath: number[];
    bearPath: number[];
  };
  evidenceBullets: string[];
}

function roundTarget(val: number): number {
  if (!Number.isFinite(val) || val <= 0) return 0;
  if (val >= 1_000) return Number(val.toFixed(2));
  if (val >= 1) return Number(val.toFixed(4));
  if (val >= 0.01) return Number(val.toFixed(5));
  return Number(val.toPrecision(4));
}

export function normalizeForecastHorizon(raw?: string): ForecastHorizon {
  const s = String(raw || '').trim().toLowerCase();
  if (s === '24h' || s === '1d' || s === 'day' || s === 'today' || s === 'short') return '24h';
  if (s === '30d' || s === '1m' || s === 'month' || s === 'long') return '30d';
  return '7d';
}

export function inferHorizonFromQuestion(rawQuestion?: string): ForecastHorizon {
  const text = String(rawQuestion || '').toLowerCase();
  if (/\b(?:24\s*h|today|tonight|tomorrow|next\s+day|intraday|short[\s-]term)\b/.test(text)) {
    return '24h';
  }
  if (/\b(?:30\s*d|month|monthly|quarter|q[1-4]|long[\s-]term|year)\b/.test(text)) {
    return '30d';
  }
  return '7d';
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

function horizonConfig(horizon: ForecastHorizon): {
  totalHours: number;
  steps: number;
  stepSec: number;
} {
  switch (horizon) {
    case '24h':
      return { totalHours: 24, steps: 12, stepSec: 2 * 3600 };
    case '30d':
      return { totalHours: 24 * 30, steps: 15, stepSec: 48 * 3600 };
    case '7d':
    default:
      return { totalHours: 24 * 7, steps: 14, stepSec: 12 * 3600 };
  }
}

/**
 * Computes RiskMetrics EWMA per-bar log-return volatility (lambda = 0.94),
 * converted to hourly and annualized volatility percentages.
 */
export function computeEwmaVolatility(
  candles: ReadonlyArray<OhlcvCandle>,
  tf: AnalysisTimeframe
): { hourlySigma: number; annualizedVolPct: number } {
  const barHours = Math.max(1 / 12, timeframeHours(tf));
  if (candles.length < 4) {
    // Conservative crypto baseline fallback when candle history is sparse (e.g. brand new bonding curve)
    const fallbackAnnualPct = 75;
    return {
      hourlySigma: fallbackAnnualPct / 100 / Math.sqrt(8_760),
      annualizedVolPct: fallbackAnnualPct,
    };
  }

  const sorted = [...candles].sort((a, b) => a.timestampSec - b.timestampSec);
  const returns: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!.close;
    const cur = sorted[i]!.close;
    if (prev > 0 && cur > 0) {
      const r = Math.max(-0.35, Math.min(0.35, Math.log(cur / prev)));
      returns.push(r);
    }
  }

  if (returns.length < 2) {
    const fallbackAnnualPct = 70;
    return {
      hourlySigma: fallbackAnnualPct / 100 / Math.sqrt(8_760),
      annualizedVolPct: fallbackAnnualPct,
    };
  }

  const lambda = 0.94;
  let variance =
    returns.reduce((acc, r) => acc + r * r, 0) / Math.max(1, returns.length);
  for (const r of returns) {
    variance = lambda * variance + (1 - lambda) * r * r;
  }

  const barSigma = Math.sqrt(Math.max(1e-8, variance));
  const hourlySigmaRaw = barSigma / Math.sqrt(barHours);
  const annualPctRaw = hourlySigmaRaw * Math.sqrt(8_760) * 100;
  const boundedAnnualPct = Math.max(18, Math.min(210, Number(annualPctRaw.toFixed(1))));

  return {
    hourlySigma: boundedAnnualPct / 100 / Math.sqrt(8_760),
    annualizedVolPct: boundedAnnualPct,
  };
}

/**
 * Generates deterministic multi-horizon quantitative forecasts, calibrated Bull/Base/Bear
 * probabilities, invalidation thresholds, and forward price paths from market evidence.
 */
export function computeQuantForecast(
  evidence: GatheredMarketEvidence,
  requestedHorizon?: ForecastHorizon,
  intelligence?: QuantIntelligenceInputs
): QuantForecastOutput {
  const horizon: ForecastHorizon = requestedHorizon || '7d';
  const spot = Math.max(1e-9, evidence.spotPriceUsd);
  const ta = evidence.technicalAnalysis;
  const htfTa = evidence.higherTimeframeTa;
  const newsSentiment = intelligence?.newsSentiment ?? null;
  const mlSignal = intelligence?.mlSignal ?? null;
  const { totalHours, steps, stepSec } = horizonConfig(horizon);

  // 1. Volatility calibration (EWMA log-return volatility blended with ATR% and GBDT quantile dispersion)
  const ewma = computeEwmaVolatility(evidence.candles, evidence.timeframe);
  let horizonSigma = ewma.hourlySigma * Math.sqrt(totalHours);
  if (ta.atr14?.atrPct && ta.atr14.atrPct > 0) {
    const barHours = Math.max(1 / 12, timeframeHours(evidence.timeframe));
    const atrSigmaH = (ta.atr14.atrPct / 100) * Math.sqrt(totalHours / barHours) * 0.72;
    horizonSigma = 0.65 * horizonSigma + 0.35 * atrSigmaH;
  }
  if (mlSignal) {
    // P85 - P15 corresponds to ~2.07 sigma on a normal-like distribution
    const mlSpread = Math.max(0.02, mlSignal.predictedLogReturnP85 - mlSignal.predictedLogReturnP15);
    const mlSigma = mlSpread / 2.07;
    horizonSigma = 0.6 * horizonSigma + 0.4 * mlSigma;
  }
  horizonSigma = Math.max(0.015, Math.min(0.65, horizonSigma));

  // 2. Composite directional signal score (-1..+1) from TA, HTF, CVD flow, macro, News Sentiment, and GBDT
  let compositeSignal = (ta.confluenceScore || 0) / 100; // -1..+1

  if (htfTa) {
    compositeSignal = 0.65 * compositeSignal + 0.35 * ((htfTa.confluenceScore || 0) / 100);
  }

  if (evidence.liquidityAndOrderFlow.flowBias === 'NET_ACCUMULATION') {
    compositeSignal += 0.16;
  } else if (evidence.liquidityAndOrderFlow.flowBias === 'NET_DISTRIBUTION') {
    compositeSignal -= 0.16;
  }

  if (evidence.macro.macroRegime === 'RISK_ON') compositeSignal += 0.12;
  else if (evidence.macro.macroRegime === 'RISK_OFF') compositeSignal -= 0.14;

  // Structured News & Catalyst Sentiment Layer
  if (newsSentiment && newsSentiment.headlineCount > 0) {
    compositeSignal += newsSentiment.sentimentScore * 0.16 * newsSentiment.credibilityScore;
    if (newsSentiment.shockFlag) {
      compositeSignal = Math.min(compositeSignal - 0.28, -0.35);
    }
  }

  // Portable Walk-Forward GBDT Regime + Quantile Median + Empirical Historical Analogs Layer
  if (mlSignal) {
    const mlDirNormalized = Math.max(
      -0.6,
      Math.min(0.6, mlSignal.predictedLogReturnP50 / Math.max(0.02, horizonSigma * 0.6))
    );
    compositeSignal = compositeSignal * 0.72 + mlDirNormalized * 0.28;
    if (mlSignal.regime === 'TREND_UP') compositeSignal += 0.08;
    else if (mlSignal.regime === 'TREND_DOWN') compositeSignal -= 0.12;
    else if (mlSignal.regime === 'VOL_SHOCK') compositeSignal *= 0.6;

    if (mlSignal.analogs.sampleCount >= 8) {
      if (mlSignal.analogs.analogBias === 'BULLISH') compositeSignal += 0.07;
      else if (mlSignal.analogs.analogBias === 'BEARISH') compositeSignal -= 0.07;
    }
  }

  // Contrarian mean-reversion damping at extreme RSI or extreme Fear & Greed
  if (ta.rsi14 !== null) {
    if (ta.rsi14 >= 75) compositeSignal -= 0.14;
    else if (ta.rsi14 <= 25) compositeSignal += 0.14;
  }
  const fng = evidence.macro.fearAndGreed?.value;
  if (typeof fng === 'number') {
    if (fng >= 82) compositeSignal -= 0.08;
    else if (fng <= 20) compositeSignal += 0.08;
  }

  compositeSignal = Math.max(-0.95, Math.min(0.95, compositeSignal));

  // 3. Conservative drift projection (blending heuristic drift with GBDT median quantile, capped at +/- 0.48 * horizonSigma)
  const rawHeuristicDrift = compositeSignal * 0.42 * horizonSigma;
  const blendedDrift = mlSignal
    ? 0.58 * rawHeuristicDrift + 0.42 * mlSignal.predictedLogReturnP50
    : rawHeuristicDrift;
  const driftLogReturn = Math.max(
    -0.48 * horizonSigma,
    Math.min(0.48 * horizonSigma, blendedDrift)
  );

  // 4. Scenario Ranges
  const bullLow = roundTarget(spot * Math.exp(driftLogReturn + 0.38 * horizonSigma));
  const bullHigh = roundTarget(spot * Math.exp(driftLogReturn + 1.22 * horizonSigma));
  const baseLow = roundTarget(spot * Math.exp(driftLogReturn - 0.32 * horizonSigma));
  const baseHigh = roundTarget(spot * Math.exp(driftLogReturn + 0.32 * horizonSigma));
  const bearLow = roundTarget(spot * Math.exp(driftLogReturn - 1.22 * horizonSigma));
  const bearHigh = roundTarget(spot * Math.exp(driftLogReturn - 0.38 * horizonSigma));

  const bullMid = roundTarget((bullLow + bullHigh) / 2);
  const baseMid = roundTarget((baseLow + baseHigh) / 2);
  const bearMid = roundTarget((bearLow + bearHigh) / 2);

  // 5. Calibrated Probabilities (sum strictly to 100%, never overconfident)
  const directionalStrength = Math.abs(compositeSignal);
  const basePct = Math.round(Math.max(40, Math.min(54, 52 - directionalStrength * 12)));
  const remaining = 100 - basePct;
  const skew = Math.round(compositeSignal * (remaining * 0.48));
  const bullPct = Math.max(12, Math.min(55, Math.round(remaining / 2) + skew));
  const bearPct = Math.max(12, 100 - basePct - bullPct);
  const adjustedBasePct = 100 - bullPct - bearPct;

  const directionalBias: QuantForecastOutput['directionalBias'] =
    compositeSignal >= 0.35
      ? 'BULLISH'
      : compositeSignal >= 0.12
        ? 'LEAN_BULLISH'
        : compositeSignal <= -0.35
          ? 'BEARISH'
          : compositeSignal <= -0.12
            ? 'LEAN_BEARISH'
            : 'NEUTRAL';

  // Confidence reflects data completeness + alignment between primary TA, HTF TA, and order flow
  let dataQualityPts = 32;
  if (evidence.candles.length >= 30) dataQualityPts += 14;
  if (htfTa) dataQualityPts += 10;
  if (evidence.liquidityAndOrderFlow.sampledTrades >= 5) dataQualityPts += 8;
  if (evidence.macro.correlations.btcCorrelation !== null) dataQualityPts += 6;
  const agreementBonus =
    htfTa && Math.sign(ta.confluenceScore || 0) === Math.sign(htfTa.confluenceScore || 0)
      ? 8
      : -4;
  const confidenceScore = Math.max(
    28,
    Math.min(82, Math.round(dataQualityPts + directionalStrength * 14 + agreementBonus))
  );

  // 6. Support, Resistance, and Thesis Invalidation Levels
  const rawSupports = [
    ta.pivots?.support1,
    ta.pivots?.support2,
    ta.bollingerBands?.lower,
    ta.vwap && ta.vwap < spot ? ta.vwap : null,
    roundTarget(spot * Math.exp(-0.75 * horizonSigma)),
  ].filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0 && v < spot);

  const support = Array.from(new Set(rawSupports.map((v) => roundTarget(v))))
    .sort((a, b) => b - a)
    .slice(0, 3);
  if (support.length === 0) support.push(roundTarget(spot * (1 - 0.5 * horizonSigma)));

  const rawResistances = [
    ta.pivots?.resistance1,
    ta.pivots?.resistance2,
    ta.bollingerBands?.upper,
    ta.vwap && ta.vwap > spot ? ta.vwap : null,
    roundTarget(spot * Math.exp(0.75 * horizonSigma)),
  ].filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > spot);

  const resistance = Array.from(new Set(rawResistances.map((v) => roundTarget(v))))
    .sort((a, b) => a - b)
    .slice(0, 3);
  if (resistance.length === 0) resistance.push(roundTarget(spot * (1 + 0.5 * horizonSigma)));

  const invalidationUsd =
    directionalBias.includes('BULL')
      ? roundTarget(
          ta.atr14?.suggestedLongStop && ta.atr14.suggestedLongStop < spot
            ? ta.atr14.suggestedLongStop
            : support[0]!
        )
      : directionalBias.includes('BEAR')
        ? roundTarget(
            ta.atr14?.suggestedShortStop && ta.atr14.suggestedShortStop > spot
              ? ta.atr14.suggestedShortStop
              : resistance[0]!
          )
        : roundTarget(support[0]!);

  // 7. Forward Projection Cones (anchored smoothly at spot at t=0, fanning out as sqrt(t))
  const lastTs =
    evidence.candles[evidence.candles.length - 1]?.timestampSec || Math.floor(Date.now() / 1000);
  const timestampsSec: number[] = [];
  const basePath: number[] = [];
  const bullPath: number[] = [];
  const bearPath: number[] = [];

  for (let i = 1; i <= steps; i++) {
    const frac = i / steps;
    const sqrtFrac = Math.sqrt(frac);
    timestampsSec.push(lastTs + i * stepSec);
    basePath.push(roundTarget(spot * Math.exp(driftLogReturn * frac)));
    bullPath.push(
      roundTarget(spot * Math.exp(driftLogReturn * frac + 0.85 * horizonSigma * sqrtFrac))
    );
    bearPath.push(
      roundTarget(spot * Math.exp(driftLogReturn * frac - 0.85 * horizonSigma * sqrtFrac))
    );
  }

  const pctFromSpot = (target: number) => Number((((target - spot) / spot) * 100).toFixed(2));
  const posture: StrategyScenarioPlaybook['posture'] =
    directionalBias.includes('BEAR') ||
    (evidence.macro.macroRegime === 'RISK_OFF' && ta.confluenceScore < 0)
      ? 'DEFENSIVE_CAPITAL_PRESERVATION'
      : directionalBias.includes('BULL') || ta.regime.includes('UPTREND')
        ? 'MOMENTUM_CONTINUATION'
        : 'RANGE_MEAN_REVERSION';

  const breakoutTriggerUsd = resistance[0]!;
  const pullbackZoneUsd = support[0]!;
  const upsideTargetUsd = bullMid;
  const downsideRisk = Math.max(spot * 0.005, Math.abs(spot - invalidationUsd));
  const upsideReward = Math.max(0, upsideTargetUsd - spot);
  const riskRewardRatio = Number(Math.max(0.2, Math.min(8, upsideReward / downsideRisk)).toFixed(2));

  const strategyPlaybook: StrategyScenarioPlaybook = {
    posture,
    breakoutTriggerUsd,
    pullbackZoneUsd,
    invalidationUsd,
    upsideTargetUsd,
    riskRewardRatio,
    summary:
      posture === 'DEFENSIVE_CAPITAL_PRESERVATION'
        ? `Observed bearish/risk-off structure keeps momentum capped below $${breakoutTriggerUsd}; downside risk stays elevated unless price reclaims $${breakoutTriggerUsd}, with structural invalidation observed at $${invalidationUsd} (outcome not certain).`
        : posture === 'MOMENTUM_CONTINUATION'
          ? `Observed uptrend structure shows buyer support near $${pullbackZoneUsd} and resistance near $${breakoutTriggerUsd}; a sustained break above $${breakoutTriggerUsd} aligns with a modeled $${upsideTargetUsd} bull midpoint (~${riskRewardRatio}:1 modeled R/R), invalidated below $${invalidationUsd} (not guaranteed).`
          : `Observed range-bound behavior holds between $${pullbackZoneUsd} support and $${breakoutTriggerUsd} resistance; directional conviction remains uncertain unless either boundary breaks (invalidation $${invalidationUsd}).`,
  };

  const observedMarketSignals: string[] = [
    `Observed ${evidence.asset} spot at $${roundTarget(spot)}${evidence.priceChanges.h24Pct !== null ? ` (${evidence.priceChanges.h24Pct >= 0 ? '+' : ''}${evidence.priceChanges.h24Pct}% 24h)` : ''} on ${evidence.venueLabel}.`,
    `${evidence.timeframe.toUpperCase()} technicals read ${ta.regime.replace(/_/g, ' ')} (${ta.confluenceScore >= 0 ? '+' : ''}${ta.confluenceScore}/100)${ta.rsi14 !== null ? `, RSI(14) ${ta.rsi14}` : ''}${ta.macd ? `, MACD ${ta.macd.state.replace(/_/g, ' ')}` : ''}.`,
    `Observed on-chain order flow reads ${evidence.liquidityAndOrderFlow.flowBias.replace(/_/g, ' ')}${evidence.liquidityAndOrderFlow.buyPressure24hPct !== null ? ` (${evidence.liquidityAndOrderFlow.buyPressure24hPct}% buy pressure)` : ''}.`,
    `Macro backdrop: ${evidence.macro.macroRegime.replace(/_/g, ' ')}${evidence.macro.fearAndGreed ? `, Fear & Greed ${evidence.macro.fearAndGreed.value} (${evidence.macro.fearAndGreed.classification})` : ''}${evidence.macro.correlations.btcCorrelation !== null ? `, BTC correlation ${evidence.macro.correlations.btcCorrelation}` : ''}.`,
    ...(newsSentiment && newsSentiment.headlineCount > 0
      ? [
          `News & Catalyst Sentiment: ${newsSentiment.sentimentLabel.replace(/_/g, ' ')} (${newsSentiment.sentimentScore >= 0 ? '+' : ''}${newsSentiment.sentimentScore}, ${newsSentiment.dominantEventType.replace(/_/g, ' ')})${newsSentiment.shockFlag ? ' — ADVERSE SHOCK ACTIVE' : ''}.`,
        ]
      : []),
    ...(mlSignal
      ? [
          `Walk-Forward GBDT Pattern Model: ${mlSignal.regime.replace(/_/g, ' ')} regime, ${horizon} P15/P50/P85 [${mlSignal.predictedPctP15}% / ${mlSignal.predictedPctP50 >= 0 ? '+' : ''}${mlSignal.predictedPctP50}% / +${mlSignal.predictedPctP85}%]${mlSignal.analogs.sampleCount >= 5 ? ` (${mlSignal.analogs.sampleCount} historical analogs: ${mlSignal.analogs.winRatePct}% 24h positive)` : ''}.`,
        ]
      : []),
  ];

  const evidenceBullets: string[] = [
    `${evidence.timeframe.toUpperCase()} technical confluence is ${ta.confluenceScore >= 0 ? '+' : ''}${ta.confluenceScore}/100 (${ta.regime.replace(/_/g, ' ')})${ta.rsi14 !== null ? `, RSI(14) at ${ta.rsi14}` : ''}.`,
    ...(htfTa
      ? [
          `${evidence.higherTimeframe.toUpperCase()} higher-timeframe confirmation reads ${htfTa.signalBias} (${htfTa.confluenceScore >= 0 ? '+' : ''}${htfTa.confluenceScore}/100).`,
        ]
      : []),
    `Realized EWMA annualized volatility is ${ewma.annualizedVolPct}%, implying a ±${Number((horizonSigma * 100).toFixed(1))}% 1σ ${horizon} move.`,
    ...(evidence.liquidityAndOrderFlow.netFlowUsd !== null
      ? [
          `On-chain flow bias is ${evidence.liquidityAndOrderFlow.flowBias} (net ${evidence.liquidityAndOrderFlow.netFlowUsd >= 0 ? '+' : ''}$${evidence.liquidityAndOrderFlow.netFlowUsd.toLocaleString('en-US')}, ${evidence.liquidityAndOrderFlow.whaleTradesCount} whale print(s)).`,
        ]
      : []),
    ...(evidence.macro.correlations.btcCorrelation !== null
      ? [
          `Macro regime is ${evidence.macro.macroRegime} with BTC return correlation ${evidence.macro.correlations.btcCorrelation} (beta ${evidence.macro.correlations.btcBeta ?? 'n/a'})${evidence.macro.fearAndGreed ? ` and Fear & Greed at ${evidence.macro.fearAndGreed.value} (${evidence.macro.fearAndGreed.classification})` : ''}.`,
        ]
      : []),
  ];

  return {
    asset: evidence.asset,
    spotPriceUsd: roundTarget(spot),
    horizon,
    timeframe: evidence.timeframe,
    directionalBias,
    confidenceScore,
    ewmaAnnualizedVolPct: ewma.annualizedVolPct,
    horizonExpectedMovePct: Number((horizonSigma * 100).toFixed(2)),
    scenarios: {
      bull: {
        probabilityPct: bullPct,
        targetLowUsd: bullLow,
        targetHighUsd: bullHigh,
        midpointUsd: bullMid,
        expectedReturnPct: pctFromSpot(bullMid),
        thesis: `Break and hold above $${resistance[0]} on expanding buy-side CVD and constructive BTC macro flow.`,
      },
      base: {
        probabilityPct: adjustedBasePct,
        targetLowUsd: baseLow,
        targetHighUsd: baseHigh,
        midpointUsd: baseMid,
        expectedReturnPct: pctFromSpot(baseMid),
        thesis: `Volatility-bound consolidation between $${support[0]} support and $${resistance[0]} resistance.`,
      },
      bear: {
        probabilityPct: bearPct,
        targetLowUsd: bearLow,
        targetHighUsd: bearHigh,
        midpointUsd: bearMid,
        expectedReturnPct: pctFromSpot(bearMid),
        thesis: `Loss of $${support[0]} support or risk-off BTC drawdown triggering a move toward $${bearLow}.`,
      },
    },
    keyLevels: {
      support,
      resistance,
      invalidationUsd,
      vwapUsd: ta.vwap ?? null,
    },
    strategyPlaybook,
    observedMarketSignals,
    projectionSeries: {
      timestampsSec,
      basePath,
      bullPath,
      bearPath,
    },
    evidenceBullets,
  };
}
