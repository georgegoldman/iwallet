import type {
  AutopilotRegime,
  AutopilotRiskTier,
  CioAllocationPlan,
  WatchlistAssetEvaluation,
} from './autopilot.types.js';

export const CIO_CONFIDENCE_THRESHOLD = 0.7;

const TIER_ALLOCATION_CAPS: Record<
  AutopilotRiskTier,
  { minSafeHarborPct: number; maxActivePct: number; rangeShareOfActive: number }
> = {
  CONSERVATIVE: { minSafeHarborPct: 75, maxActivePct: 25, rangeShareOfActive: 0.4 },
  MODERATE: { minSafeHarborPct: 50, maxActivePct: 50, rangeShareOfActive: 0.3 },
  AGGRESSIVE: { minSafeHarborPct: 30, maxActivePct: 70, rangeShareOfActive: 0.25 },
};

/**
 * Deterministic Slow-Loop CIO Regime Classifier & Capital Allocator.
 *
 * Implements Law 1 from `docs/AUTOPILOT_ARCHITECTURE.md`:
 * - Evaluates deterministic indicators, GBDT regime/quantiles, and news-shock shields across the watchlist.
 * - ANY confidence < 0.70, HIGH_VOL_DEFENSIVE regime, or zero qualifying positive-margin setups
 *   deterministically forces `100% Safe Harbor Yield` (`safeHarborPct = 100, spotMomentumPct = 0, rangeGridPct = 0`).
 * - Even when clean positive micro-margin setups qualify, ALWAYS retains a minimum Safe Harbor liquidity base
 *   (30%–75% depending on risk tier) so capital continuously earns passive protocol yield.
 */
export function computeCioAllocationPlan(params: {
  watchlist: ReadonlyArray<WatchlistAssetEvaluation>;
  riskTier: AutopilotRiskTier;
  safeHarborProtocolLabel: string;
  safeHarborApyPct: number;
}): CioAllocationPlan {
  const list = params.watchlist;
  if (!list.length) {
    return {
      regime: 'HIGH_VOL_DEFENSIVE',
      confidence: 0.45,
      safeHarborPct: 100,
      spotMomentumPct: 0,
      rangeGridPct: 0,
      reasoningSummary: `No live watchlist signals available — parking 100% of staked liquidity in ${params.safeHarborProtocolLabel} (${params.safeHarborApyPct}% APY) until clean setups appear.`,
      selectedSymbols: [],
      forcedSafeHarbor: true,
    };
  }

  const anyNewsShock = list.some((a) => a.newsShock);
  const volShockCount = list.filter((a) => a.mlRegime === 'VOL_SHOCK' || (a.atrPct ?? 0) >= 6.5).length;
  const bearishCount = list.filter((a) => a.mlRegime === 'TREND_DOWN').length;
  const bullishCount = list.filter((a) => a.mlRegime === 'TREND_UP').length;

  const qualifying = list
    .filter((a) => a.qualifiesForMicroMargin)
    .sort((a, b) => b.netEdgeAfterFeesPct - a.netEdgeAfterFeesPct);

  let regime: AutopilotRegime;
  if (anyNewsShock || volShockCount >= Math.ceil(list.length / 2) || bearishCount > list.length / 2) {
    regime = 'HIGH_VOL_DEFENSIVE';
  } else if (bullishCount >= Math.max(1, Math.ceil(list.length * 0.4)) && qualifying.length > 0) {
    regime = 'TREND_UP';
  } else {
    regime = 'RANGING';
  }

  // Compute deterministic confidence in [0.35, 0.96]
  let confidence = 0.52;
  if (regime === 'HIGH_VOL_DEFENSIVE') {
    confidence = anyNewsShock ? 0.42 : 0.54;
  } else if (qualifying.length > 0) {
    const top = qualifying[0]!;
    const avgQualConf =
      qualifying.reduce((acc, item) => acc + item.confidenceScore, 0) / qualifying.length;
    const edgeBonus = Math.min(0.18, top.netEdgeAfterFeesPct * 0.08);
    const regimeBonus = regime === 'TREND_UP' ? 0.14 : 0.08;
    confidence = Math.max(0.45, Math.min(0.95, avgQualConf / 100 * 0.65 + regimeBonus + edgeBonus + 0.15));
  } else {
    confidence = 0.56;
  }
  confidence = Number(confidence.toFixed(3));

  // Hard Law 1 Gate: confidence < 0.70 OR defensive regime OR zero qualifying positive-margin setups -> 100% Safe Harbor
  if (
    regime === 'HIGH_VOL_DEFENSIVE' ||
    confidence < CIO_CONFIDENCE_THRESHOLD ||
    qualifying.length === 0
  ) {
    const topReason = anyNewsShock
      ? 'adverse news shock detected'
      : regime === 'HIGH_VOL_DEFENSIVE'
        ? 'elevated volatility / bearish market structure'
        : qualifying.length === 0
          ? 'no asset currently clears net positive margin after swap fees'
          : `CIO confidence (${Math.round(confidence * 100)}%) below 70% threshold`;

    return {
      regime,
      confidence,
      safeHarborPct: 100,
      spotMomentumPct: 0,
      rangeGridPct: 0,
      reasoningSummary: `Capital-protection rule active (${topReason}). Keeping 100% staked liquidity earning ${params.safeHarborApyPct}% APY in ${params.safeHarborProtocolLabel} while scanning every cycle for clean net-positive setups.`,
      selectedSymbols: [],
      forcedSafeHarbor: true,
    };
  }

  const tierCaps = TIER_ALLOCATION_CAPS[params.riskTier];
  // Scale active slice proportionally to how many clean setups qualified (1 setup uses ~65% of maxActivePct)
  const breadthFactor = qualifying.length >= 2 ? 1.0 : 0.7;
  const activePct = Math.max(
    15,
    Math.min(tierCaps.maxActivePct, Math.round(tierCaps.maxActivePct * breadthFactor))
  );
  const safeHarborPct = Math.max(tierCaps.minSafeHarborPct, 100 - activePct);
  const actualActivePct = 100 - safeHarborPct;

  const rangeGridPct =
    regime === 'RANGING'
      ? Math.round(actualActivePct * Math.max(0.45, tierCaps.rangeShareOfActive))
      : Math.round(actualActivePct * tierCaps.rangeShareOfActive);
  const spotMomentumPct = Math.max(0, actualActivePct - rangeGridPct);

  const selected = qualifying.slice(0, params.riskTier === 'CONSERVATIVE' ? 1 : 2);
  const picksLabel = selected
    .map((s) => `${s.symbol} (+${s.netEdgeAfterFeesPct.toFixed(2)}% net)`)
    .join(', ');

  return {
    regime,
    confidence,
    safeHarborPct,
    spotMomentumPct,
    rangeGridPct,
    reasoningSummary: `${regime.replace(/_/g, ' ')} regime (${Math.round(confidence * 100)}% confidence): deploying ${actualActivePct}% into positive micro-margin setup(s) ${picksLabel} with tight profit-lock trailing stops, while ${safeHarborPct}% stays parked in ${params.safeHarborProtocolLabel} (${params.safeHarborApyPct}% APY).`,
    selectedSymbols: selected.map((s) => s.symbol),
    forcedSafeHarbor: false,
  };
}
