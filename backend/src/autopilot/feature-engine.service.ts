import {
  resolveBestSuiPoolForAsset,
  type MarketFetchFn,
} from '../market/sui-market-intel.js';
import {
  extractLatestMarketFeatures,
} from '../market-research/feature-engineering.js';
import { runGbdtMarketInference } from '../market-research/gbdt-engine.js';
import {
  gatherMarketResearchEvidence,
  PYTH_MACRO_FEED_IDS,
} from '../market-research/market-data.js';
import { gatherStructuredNewsSentiment } from '../market-research/news-sentiment.service.js';
import { computeQuantForecast } from '../market-research/quant-forecast.js';
import type {
  AutopilotRiskTier,
  WatchlistAssetEvaluation,
} from './autopilot.types.js';

export const DEFAULT_AUTOPILOT_WATCHLIST = ['SUI', 'DEEP', 'WAL', 'CETUS'] as const;
export const DEFAULT_ROUND_TRIP_FEE_PCT = 0.35;
export const MICRO_MARGIN_MIN_NET_PCT_BY_TIER: Record<AutopilotRiskTier, number> = {
  CONSERVATIVE: 0.75,
  MODERATE: 0.5,
  AGGRESSIVE: 0.4,
};

const PYTH_HERMES_LATEST_URL = 'https://hermes.pyth.network/v2/updates/price/latest';
const FAST_PRICE_CACHE_TTL_MS = 12_000;
const FAST_PRICE_TIMEOUT_MS = 2_800;

interface CachedPrice {
  priceUsd: number;
  fetchedAtMs: number;
}

const spotPriceCache = new Map<string, CachedPrice>();

function roundPrice(val: number): number {
  if (!Number.isFinite(val) || val <= 0) return 0;
  if (val >= 1_000) return Number(val.toFixed(2));
  if (val >= 1) return Number(val.toFixed(4));
  if (val >= 0.01) return Number(val.toFixed(5));
  return Number(val.toPrecision(4));
}

function roundNum(val: number, decimals = 2): number {
  if (!Number.isFinite(val)) return 0;
  return Number(val.toFixed(decimals));
}

/**
 * Fast-loop live USD price lookup (<400ms via Pyth Hermes for SUI/BTC + GeckoTerminal/DexScreener for Sui tokens).
 */
export async function fetchLiveSpotPricesUsd(
  symbols: ReadonlyArray<string>,
  opts?: { fetchFn?: MarketFetchFn; fresh?: boolean }
): Promise<Record<string, number>> {
  const unique = Array.from(
    new Set(symbols.map((s) => String(s || '').trim().toUpperCase()).filter(Boolean))
  );
  const out: Record<string, number> = {};
  const now = Date.now();
  const missing: string[] = [];

  for (const sym of unique) {
    if (sym === 'USDC' || sym === 'USDT' || sym === 'BUCK') {
      out[sym] = 1.0;
      continue;
    }
    const cached = spotPriceCache.get(sym);
    if (!opts?.fresh && !opts?.fetchFn && cached && now - cached.fetchedAtMs < FAST_PRICE_CACHE_TTL_MS) {
      out[sym] = cached.priceUsd;
    } else {
      missing.push(sym);
    }
  }

  if (missing.length === 0) return out;

  const fetchImpl = opts?.fetchFn ?? (typeof fetch === 'function' ? fetch : undefined);

  // 1. Pyth Hermes fast-path for SUI and BTC
  const pythTargets = missing.filter(
    (s): s is 'SUI' | 'BTC' => s === 'SUI' || s === 'BTC'
  );
  if (fetchImpl && pythTargets.length > 0) {
    try {
      const qs = pythTargets
        .map((s) => `ids[]=${encodeURIComponent(PYTH_MACRO_FEED_IDS[s])}`)
        .join('&');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FAST_PRICE_TIMEOUT_MS);
      const res = await fetchImpl(`${PYTH_HERMES_LATEST_URL}?${qs}`, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));
      if (res.ok) {
        const json: any = await res.json();
        const parsedList: any[] = Array.isArray(json?.parsed) ? json.parsed : [];
        for (const item of parsedList) {
          const id = `0x${String(item?.id || '').replace(/^0x/i, '').toLowerCase()}`;
          const matchedSym = pythTargets.find(
            (s) => PYTH_MACRO_FEED_IDS[s].toLowerCase() === id
          );
          const rawPx = Number(item?.price?.price);
          const expo = Number(item?.price?.expo);
          if (matchedSym && Number.isFinite(rawPx) && Number.isFinite(expo)) {
            const px = rawPx * Math.pow(10, expo);
            if (px > 0) {
              out[matchedSym] = roundPrice(px);
              if (!opts?.fetchFn) {
                spotPriceCache.set(matchedSym, { priceUsd: out[matchedSym]!, fetchedAtMs: now });
              }
            }
          }
        }
      }
    } catch {
      // Fall through to DEX pool resolver below
    }
  }

  // 2. Sui DEX pool lookup for remaining assets (DEEP, WAL, CETUS, fallback SUI)
  const stillMissing = missing.filter((s) => !(out[s] && out[s]! > 0));
  await Promise.all(
    stillMissing.map(async (sym) => {
      try {
        const pool = await resolveBestSuiPoolForAsset(
          sym,
          opts?.fetchFn,
          !opts?.fresh && !opts?.fetchFn
        );
        if (pool && pool.priceUsd > 0) {
          out[sym] = roundPrice(pool.priceUsd);
          if (!opts?.fetchFn) {
            spotPriceCache.set(sym, { priceUsd: out[sym]!, fetchedAtMs: now });
          }
        }
      } catch {
        // Ignore single symbol failure
      }
    })
  );

  return out;
}

/**
 * Evaluates a single Sui asset for a clean, positive net-after-fee micro-margin opportunity.
 * Designed so small, high-probability positive margins (even cents/dollars above fees) qualify
 * when market structure and news catalysts are clean, while choppy/bearish/news-shock states stay in Safe Harbor.
 */
export async function evaluateWatchlistAsset(params: {
  symbol: string;
  riskTier: AutopilotRiskTier;
  activeSliceUsd: number;
  roundTripFeePct?: number;
  fresh?: boolean;
  fetchFn?: MarketFetchFn;
}): Promise<WatchlistAssetEvaluation | null> {
  const symbol = String(params.symbol || 'SUI').trim().toUpperCase();
  const feePct = Math.max(0.1, Math.min(1.5, params.roundTripFeePct ?? DEFAULT_ROUND_TRIP_FEE_PCT));
  const minNetPct = MICRO_MARGIN_MIN_NET_PCT_BY_TIER[params.riskTier];

  try {
    const [evidence, sentiment] = await Promise.all([
      gatherMarketResearchEvidence({
        asset: symbol,
        timeframe: '1h',
        fresh: params.fresh,
        fetchFn: params.fetchFn,
      }),
      gatherStructuredNewsSentiment({
        asset: symbol,
        useLlmScoring: false,
        fresh: params.fresh,
        fetchFn: params.fetchFn,
      }).catch(() => null),
    ]);

    const spot = Math.max(1e-9, evidence.spotPriceUsd);
    const cvdBias =
      evidence.liquidityAndOrderFlow.flowBias === 'NET_ACCUMULATION'
        ? 0.6
        : evidence.liquidityAndOrderFlow.flowBias === 'NET_DISTRIBUTION'
          ? -0.6
          : 0;
    const extracted = extractLatestMarketFeatures(evidence.candles, evidence.timeframe, {
      btcCorr24: evidence.macro.correlations.btcCorrelation ?? undefined,
      cvdFlowBias: cvdBias,
      fearAndGreedValue: evidence.macro.fearAndGreed?.value ?? null,
      newsSentimentScore: sentiment?.sentimentScore ?? 0,
    });

    const mlSignal = runGbdtMarketInference({
      features: extracted.vector,
      horizon: '24h',
    });

    const quant = computeQuantForecast(evidence, '24h', {
      newsSentiment: sentiment,
      mlSignal,
    });

    const mlRegime =
      mlSignal?.regime ||
      (quant.ewmaAnnualizedVolPct >= 145
        ? 'VOL_SHOCK'
        : quant.directionalBias === 'BULLISH' || quant.directionalBias === 'LEAN_BULLISH'
          ? 'TREND_UP'
          : quant.directionalBias === 'BEARISH' || quant.directionalBias === 'LEAN_BEARISH'
            ? 'TREND_DOWN'
            : 'CHOP_RANGE');

    const rsi14 = evidence.technicalAnalysis.rsi14 ?? null;
    const ema20 = evidence.technicalAnalysis.ema21 ?? null;
    const ema50 = evidence.technicalAnalysis.sma50 ?? null;
    const atrPct = evidence.technicalAnalysis.atr14?.atrPct ?? null;
    const efficiencyRatio14 = extracted.named.efficiency_ratio_14 ?? null;
    const liquidityUsd = evidence.liquidityAndOrderFlow.liquidityUsd ?? null;

    // Conservative micro-margin target: aim for achievable short-horizon net gains (+0.5% to +3.5%)
    const quantUpsidePct =
      quant.scenarios.bull.midpointUsd > spot
        ? ((quant.scenarios.bull.midpointUsd - spot) / spot) * 100
        : quant.horizonExpectedMovePct > 0
          ? quant.horizonExpectedMovePct * 0.65
          : 0.6;
    const mlP85Pct =
      mlSignal && Number.isFinite(mlSignal.predictedPctP85) ? mlSignal.predictedPctP85 : quantUpsidePct;
    const mlP50Pct =
      mlSignal && Number.isFinite(mlSignal.predictedPctP50) ? mlSignal.predictedPctP50 : null;

    // Micro-margin realistic upside takes 55% of blended short-term target, capped tightly for fast profit-taking
    const rawUpsidePct = Math.max(0.1, Math.min(4.2, 0.55 * Math.max(0, mlP85Pct) + 0.45 * Math.max(0, quantUpsidePct)));
    const grossUpsidePct = roundNum(rawUpsidePct * 0.65, 2);
    const netEdgeAfterFeesPct = roundNum(grossUpsidePct - feePct, 2);

    // Tight stop-loss derived from ATR / invalidation (1.2%–3.5%)
    const atrStopPct = atrPct && atrPct > 0 ? Math.min(3.5, Math.max(1.2, atrPct * 1.15)) : 2.0;
    const stopLossPct = roundNum(atrStopPct, 2);
    const netRiskRewardRatio = roundNum(
      Math.max(0, netEdgeAfterFeesPct / Math.max(0.5, stopLossPct + feePct)),
      2
    );

    const suggestedTakeProfitUsd = roundPrice(spot * (1 + grossUpsidePct / 100));
    const suggestedStopLossUsd = roundPrice(spot * (1 - stopLossPct / 100));
    const expectedProfitOnSliceUsd = roundNum(
      Math.max(0, params.activeSliceUsd * (Math.max(0, netEdgeAfterFeesPct) / 100)),
      2
    );

    const newsShock = Boolean(sentiment?.shockFlag);
    const liquidityOk = liquidityUsd === null || liquidityUsd >= 50_000;
    const notVolShock = mlRegime !== 'VOL_SHOCK' && quant.ewmaAnnualizedVolPct < 145;
    const notBearish =
      mlRegime !== 'TREND_DOWN' &&
      quant.directionalBias !== 'BEARISH' &&
      quant.directionalBias !== 'LEAN_BEARISH';
    const notOverbought = rsi14 === null || rsi14 < 68;
    const mlNotNegative = mlP50Pct === null || mlP50Pct >= -0.2;
    const clearsMinNet = netEdgeAfterFeesPct >= minNetPct;
    const clearsRr = netRiskRewardRatio >= (params.riskTier === 'AGGRESSIVE' ? 0.45 : 0.6);

    const qualifies =
      !newsShock &&
      liquidityOk &&
      notVolShock &&
      notBearish &&
      notOverbought &&
      mlNotNegative &&
      clearsMinNet &&
      clearsRr &&
      quant.confidenceScore >= 44;

    let reason = '';
    if (newsShock) {
      reason = sentiment?.shockReason || 'News shock shield active — staying in Safe Harbor';
    } else if (!notVolShock) {
      reason = `Volatility shock (${quant.ewmaAnnualizedVolPct}% ann. vol) — staying in Safe Harbor`;
    } else if (!notBearish) {
      reason = `Bearish structure (${mlRegime.replace(/_/g, ' ')}) — avoiding falling knife`;
    } else if (!liquidityOk) {
      reason = 'Pool liquidity below $50k safety floor';
    } else if (!notOverbought) {
      reason = `Short-term stretched (RSI ${rsi14}) — waiting for pullback`;
    } else if (!clearsMinNet || !clearsRr || !mlNotNegative) {
      reason = `Net edge after ${feePct}% fees (+${netEdgeAfterFeesPct}%) below +${minNetPct}% micro-margin hurdle`;
    } else {
      reason = `Clean positive net edge (+${netEdgeAfterFeesPct}% after fees, est. +$${expectedProfitOnSliceUsd.toFixed(2)} on $${roundNum(params.activeSliceUsd, 0)} slice)`;
    }

    return {
      symbol,
      spotPriceUsd: roundPrice(spot),
      change24hPct: evidence.priceChanges.h24Pct ?? null,
      rsi14,
      ema20,
      ema50,
      atrPct,
      efficiencyRatio14,
      liquidityUsd,
      newsShock,
      newsShockReason: sentiment?.shockReason ?? null,
      newsSentimentScore: sentiment?.sentimentScore ?? 0,
      newsSentimentLabel: sentiment?.sentimentLabel ?? 'NEUTRAL',
      mlRegime,
      mlPredictedP50Pct: mlP50Pct !== null ? roundNum(mlP50Pct, 2) : null,
      mlPredictedP85Pct: mlSignal ? roundNum(mlSignal.predictedPctP85, 2) : null,
      grossUpsidePct,
      roundTripFeePct: feePct,
      netEdgeAfterFeesPct,
      stopLossPct,
      netRiskRewardRatio,
      suggestedEntryUsd: roundPrice(spot),
      suggestedTakeProfitUsd,
      suggestedStopLossUsd,
      expectedProfitOnSliceUsd,
      qualifiesForMicroMargin: qualifies,
      verdict: qualifies ? 'QUALIFIES_MICRO_MARGIN' : 'HOLD_SAFE_HARBOR',
      reason,
      confidenceScore: quant.confidenceScore,
    };
  } catch {
    return null;
  }
}

/**
 * Scans all watchlist symbols in parallel with bounded failure isolation.
 */
export async function scanAutopilotWatchlist(params: {
  watchlist?: ReadonlyArray<string>;
  riskTier: AutopilotRiskTier;
  activeSliceUsd: number;
  roundTripFeePct?: number;
  fresh?: boolean;
  fetchFn?: MarketFetchFn;
}): Promise<WatchlistAssetEvaluation[]> {
  const symbols = (
    params.watchlist && params.watchlist.length > 0
      ? params.watchlist
      : [...DEFAULT_AUTOPILOT_WATCHLIST]
  )
    .map((s) => String(s || '').trim().toUpperCase())
    .filter(Boolean)
    .slice(0, 6);

  const settled = await Promise.all(
    symbols.map((symbol) =>
      evaluateWatchlistAsset({
        symbol,
        riskTier: params.riskTier,
        activeSliceUsd: params.activeSliceUsd,
        roundTripFeePct: params.roundTripFeePct,
        fresh: params.fresh,
        fetchFn: params.fetchFn,
      })
    )
  );

  return settled
    .filter((x): x is WatchlistAssetEvaluation => Boolean(x))
    .sort((a, b) => {
      if (a.qualifiesForMicroMargin !== b.qualifiesForMicroMargin) {
        return a.qualifiesForMicroMargin ? -1 : 1;
      }
      return b.netEdgeAfterFeesPct - a.netEdgeAfterFeesPct;
    });
}
