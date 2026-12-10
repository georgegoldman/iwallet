import type { StructuredNewsSentiment } from './news-sentiment.service.js';
import type { GbdtPredictionOutput } from './gbdt-engine.js';
import type { MarketRegimeClass } from './feature-engineering.js';
import type { UserVaultPortfolioSummary } from './market-data.js';
import type { QuantForecastOutput } from './quant-forecast.js';

export type NoviceTradeVerdict =
  | 'GO'
  | 'WAIT_FOR_PULLBACK'
  | 'NO_TRADE_NEWS_SHOCK'
  | 'NO_TRADE_VOL_SHOCK'
  | 'NO_TRADE_BEARISH_TREND'
  | 'NO_TRADE_CHOP'
  | 'NO_TRADE_LOW_EDGE'
  | 'DAILY_LIMIT_REACHED';

export type DailyGoalRealismStatus =
  | 'REALISTIC_DISCIPLINED'
  | 'AMBITIOUS_SELECTIVE'
  | 'UNDERCAPITALIZED_SCALED_DOWN'
  | 'REFERENCE_CAPITAL_USED';

export interface NoviceTradeGuardInput {
  asset: string;
  spotPriceUsd: number;
  quant: QuantForecastOutput;
  newsSentiment?: StructuredNewsSentiment | null;
  mlSignal?: GbdtPredictionOutput | null;
  rsi14?: number | null;
  liquidityUsd?: number | null;
  efficiencyRatio14?: number | null;
  bbPos?: number | null;
  userHoldings?: UserVaultPortfolioSummary | null;
  suiPriceUsd?: number | null;
  explicitBudgetUsd?: number | null;
  dailyTargetUsd?: number;
  dailyMaxLossUsd?: number;
  maxTradesPerDay?: number;
  tradesToday?: number;
  realizedLossTodayUsd?: number;
  roundTripFeePct?: number;
}

export interface NoviceTradePlan {
  verdict: NoviceTradeVerdict;
  verdictTitle: string;
  verdictReason: string;
  capitalProtected: boolean;
  asset: string;
  regime: MarketRegimeClass | string;
  confidenceScore: number;
  dailyGoal: {
    targetUsd: number;
    maxDailyLossUsd: number;
    tradesToday: number;
    maxTradesPerDay: number;
    equityUsd: number;
    equitySource: 'live_vault' | 'user_stated_budget' | 'reference_500_usd';
    requiredDailyPctForTarget: number;
    realismStatus: DailyGoalRealismStatus;
    realismNote: string;
  };
  sizing: {
    suggestedPositionUsd: number;
    suggestedAssetQty: number;
    fundingAsset: 'USDC' | 'SUI';
    fundingAmount: number;
    entryPriceUsd: number;
    pullbackEntryUsd: number;
    takeProfitUsd: number;
    stopLossUsd: number;
    grossRewardPct: number;
    netRewardPct: number;
    riskPct: number;
    estimatedRoundTripFeePct: number;
    netRiskRewardRatio: number;
    expectedNetProfitUsd: number;
    maxLossAtStopUsd: number;
  };
  checks: Array<{
    id: string;
    label: string;
    passed: boolean;
    detail: string;
  }>;
  execution: {
    canExecuteSwapNow: boolean;
    canPlacePullbackLimit: boolean;
    swapArgs?: {
      fromAsset: string;
      toAsset: string;
      amount: number;
    };
    limitOrderArgs?: {
      pool: string;
      side: 'buy';
      price: number;
      quantity: number;
    };
  };
  beginnerGuidance: string;
  disclaimer: string;
}

function roundUsd(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Number(val.toFixed(2));
}

function roundPrice(val: number): number {
  if (!Number.isFinite(val) || val <= 0) return 0;
  if (val >= 1_000) return Number(val.toFixed(2));
  if (val >= 1) return Number(val.toFixed(4));
  if (val >= 0.01) return Number(val.toFixed(5));
  return Number(val.toPrecision(4));
}

function roundQty(val: number): number {
  if (!Number.isFinite(val) || val <= 0) return 0;
  if (val >= 100) return Number(val.toFixed(2));
  if (val >= 1) return Number(val.toFixed(4));
  return Number(val.toFixed(6));
}

/**
 * Extracts an explicit daily USD profit goal from natural-language prompts
 * (e.g. "make $10 daily", "make in $10 daily", "earn $15/day", "target 15 dollars a day", "goal of $20/day").
 */
export function inferDailyTargetUsdFromQuestion(question?: string, defaultTarget = 10): number {
  const text = String(question || '');
  const m = text.match(
    /(?:(?:make|earn|get|generate|target|aim(?:ing)?\s+for)\s+(?:in\s+|me\s+|about\s+|around\s+)?\$\s*(\d+(?:\.\d+)?)\s*(?:\/\s*day|per\s*day|a\s*day|daily|every\s*day)|\$\s*(\d+(?:\.\d+)?)\s*(?:\/\s*day|per\s*day|a\s*day|daily|every\s*day)|(\d+(?:\.\d+)?)\s*(?:usd|dollars?|usdc)\s*(?:\/\s*day|per\s*day|a\s*day|daily|every\s*day)|daily\s*(?:goal|target|profit|return|income)\s*(?:of\s*)?\$?\s*(\d+(?:\.\d+)?))/i
  );
  const raw = Number(m?.[1] || m?.[2] || m?.[3] || m?.[4] || '');
  if (Number.isFinite(raw) && raw >= 0.5 && raw <= 10_000) {
    return Number(raw.toFixed(2));
  }
  return defaultTarget;
}

/**
 * Extracts an explicit trading capital / budget amount from prompts like
 * "I have $200 make in $10 daily", "I have $200 trade a market that will give me good returns",
 * "stake $350", "invest $350", or "trade with 150 dollars" (strictly ignoring daily profit phrases like "$10 daily").
 */
export function inferUserBudgetUsdFromQuestion(question?: string): number | null {
  const text = String(question || '');
  // Remove daily-goal phrases first so "$10 daily" is never mistaken for account capital
  const stripped = text.replace(
    /(?:(?:make|earn|get|generate|target|aim(?:ing)?\s+for)\s+(?:in\s+|me\s+|about\s+|around\s+)?\$\s*\d+(?:\.\d+)?\s*(?:\/\s*day|per\s*day|a\s*day|daily|every\s*day)|\$\s*\d+(?:\.\d+)?\s*(?:\/\s*day|per\s*day|a\s*day|daily|every\s*day)|\d+(?:\.\d+)?\s*(?:usd|dollars?|usdc)\s*(?:\/\s*day|per\s*day|a\s*day|daily|every\s*day)|daily\s*(?:goal|target|profit|return|income)\s*(?:of\s*)?\$?\s*\d+(?:\.\d+)?)/gi,
    ' '
  );
  const m = stripped.match(
    /(?:(?:i\s+have|with|using|budget\s+(?:of\s+)?|stake(?:d|ing)?|commit|deposit|put|invest(?:ing)?|trade\s+(?:with\s+)?|capital\s+(?:of\s+)?|start(?:ing)?\s+with)\s+\$?\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*(?:usd|usdc|dollars?)?|\$\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*(?:to\s+(?:trade|invest|stake|earn)|capital|budget|in\s+(?:liquidity|yield|autopilot)))/i
  );
  const rawStr = (m?.[1] || m?.[2] || '').replace(/,/g, '');
  const val = Number(rawStr);
  if (Number.isFinite(val) && val >= 5 && val <= 10_000_000) {
    return Number(val.toFixed(2));
  }
  return null;
}

function estimateVaultEquity(
  holdings: UserVaultPortfolioSummary | null | undefined,
  suiPriceUsd: number | null | undefined,
  explicitBudgetUsd?: number | null
): {
  equityUsd: number;
  usdcAvailable: number;
  suiAvailable: number;
  source: 'live_vault' | 'user_stated_budget' | 'reference_500_usd';
} {
  const stated =
    typeof explicitBudgetUsd === 'number' && Number.isFinite(explicitBudgetUsd) && explicitBudgetUsd >= 5
      ? roundUsd(explicitBudgetUsd)
      : null;

  if (!holdings) {
    if (stated !== null) {
      return {
        equityUsd: stated,
        usdcAvailable: stated,
        suiAvailable: 0,
        source: 'user_stated_budget',
      };
    }
    return {
      equityUsd: 500,
      usdcAvailable: 500,
      suiAvailable: 0,
      source: 'reference_500_usd',
    };
  }
  const usdc = Math.max(0, Number(holdings.usdcBalance || 0) || 0);
  const sui = Math.max(0, Number(holdings.suiBalance || 0) || 0);
  const suiPx = suiPriceUsd && suiPriceUsd > 0 ? suiPriceUsd : 1.0;
  const total = usdc + sui * suiPx;
  if (total < 1) {
    if (stated !== null) {
      return {
        equityUsd: stated,
        usdcAvailable: stated,
        suiAvailable: 0,
        source: 'user_stated_budget',
      };
    }
    return {
      equityUsd: 500,
      usdcAvailable: 500,
      suiAvailable: 0,
      source: 'reference_500_usd',
    };
  }
  if (stated !== null) {
    // Respect explicit trading budget; if vault holds more, cap working capital to user's stated budget
    const workingCapital = roundUsd(Math.min(stated, total));
    return {
      equityUsd: workingCapital >= 5 ? workingCapital : stated,
      usdcAvailable: roundUsd(Math.min(stated, usdc > 0 ? usdc : stated)),
      suiAvailable: roundQty(sui),
      source: stated <= total ? 'live_vault' : 'user_stated_budget',
    };
  }
  return {
    equityUsd: roundUsd(total),
    usdcAvailable: roundUsd(usdc),
    suiAvailable: roundQty(sui),
    source: 'live_vault',
  };
}

/**
 * Novice-Protective Capital Guard & Position Sizing Engine.
 *
 * Designed specifically for novice traders targeting modest daily gains (e.g. ~$10/day):
 * - NEVER forces a trade just to hit a daily dollar goal.
 * - Enforces hard capital-protection blocks on adverse news shocks, volatility shocks,
 *   bearish trends, low-edge choppy markets, and daily trade/loss limits.
 * - Sizes every approved setup strictly from stop-loss distance, max risk per trade (<=2% equity),
 *   and round-trip swap fee/slippage hurdle (requiring net R:R >= 1.5).
 */
export function evaluateNoviceTradePlan(input: NoviceTradeGuardInput): NoviceTradePlan {
  const asset = input.asset.trim().toUpperCase().replace(/^\$/, '') || 'SUI';
  const spot = Math.max(1e-9, input.spotPriceUsd);
  const dailyTargetUsd = Math.max(1, input.dailyTargetUsd ?? 10);
  const maxTradesPerDay = Math.max(1, Math.min(6, input.maxTradesPerDay ?? 3));
  const tradesToday = Math.max(0, input.tradesToday ?? 0);
  const realizedLossTodayUsd = Math.max(0, input.realizedLossTodayUsd ?? 0);
  const feePct = Math.max(0.1, Math.min(2.0, input.roundTripFeePct ?? 0.35));

  const vaultEst = estimateVaultEquity(
    input.userHoldings,
    input.suiPriceUsd,
    input.explicitBudgetUsd
  );
  const equityUsd = vaultEst.equityUsd;
  const dailyMaxLossUsd = roundUsd(
    input.dailyMaxLossUsd ?? Math.max(3, Math.min(dailyTargetUsd, equityUsd * 0.03))
  );

  const requiredDailyPctForTarget = Number(((dailyTargetUsd / Math.max(1, equityUsd)) * 100).toFixed(2));
  let realismStatus: DailyGoalRealismStatus;
  let realismNote: string;
  if (vaultEst.source === 'reference_500_usd') {
    realismStatus = 'REFERENCE_CAPITAL_USED';
    realismNote = `Sized using a $500 reference account (${requiredDailyPctForTarget}%/day for $${dailyTargetUsd}). Connect or fund your iWallet vault for live account-based sizing.`;
  } else if (requiredDailyPctForTarget > 4.0) {
    realismStatus = 'UNDERCAPITALIZED_SCALED_DOWN';
    realismNote = `Targeting $${dailyTargetUsd}/day on $${equityUsd} requires +${requiredDailyPctForTarget}% daily, which is unsafe for a novice. Position size is automatically capped to protect capital.`;
  } else if (requiredDailyPctForTarget > 1.8) {
    realismStatus = 'AMBITIOUS_SELECTIVE';
    realismNote = `Targeting $${dailyTargetUsd}/day on $${equityUsd} (${requiredDailyPctForTarget}%/day) is only achievable on clean trend setups — skip choppy days to protect capital.`;
  } else {
    realismStatus = 'REALISTIC_DISCIPLINED';
    realismNote = `Targeting $${dailyTargetUsd}/day on $${equityUsd} (${requiredDailyPctForTarget}%/day) fits disciplined 1–2% risk-capped spot swings when setups qualify.`;
  }

  // Determine effective regime (prefer GBDT regime classifier when present)
  const mlRegime: MarketRegimeClass =
    input.mlSignal?.regime ||
    (input.quant.ewmaAnnualizedVolPct >= 145
      ? 'VOL_SHOCK'
      : input.quant.directionalBias === 'BULLISH' || input.quant.directionalBias === 'LEAN_BULLISH'
        ? 'TREND_UP'
        : input.quant.directionalBias === 'BEARISH' || input.quant.directionalBias === 'LEAN_BEARISH'
          ? 'TREND_DOWN'
          : 'CHOP_RANGE');

  // Price levels: Entry, Pullback, Stop-Loss, Take-Profit
  const rawStop =
    input.quant.keyLevels.invalidationUsd > 0 && input.quant.keyLevels.invalidationUsd < spot
      ? input.quant.keyLevels.invalidationUsd
      : spot * 0.965;
  // Clamp stop distance between 1.5% and 6.5% below spot for disciplined spot swing risk
  const minStopPrice = spot * (1 - 0.065);
  const maxStopPrice = spot * (1 - 0.015);
  const stopLossUsd = roundPrice(Math.max(minStopPrice, Math.min(maxStopPrice, rawStop)));
  const riskPct = Number((((spot - stopLossUsd) / spot) * 100).toFixed(2));

  // Take profit combines GBDT P85/P50 upside and quant bull midpoint conservatively
  const quantTarget = Math.max(
    spot * 1.01,
    input.quant.scenarios.bull.midpointUsd || input.quant.scenarios.bull.targetLowUsd
  );
  const mlUpTarget = input.mlSignal
    ? spot * Math.exp(Math.max(0.01, input.mlSignal.predictedLogReturnP85 * 0.78))
    : quantTarget;
  const blendedTp = input.mlSignal ? 0.55 * mlUpTarget + 0.45 * quantTarget : quantTarget;
  const takeProfitUsd = roundPrice(Math.max(spot * (1 + Math.max(0.015, (riskPct / 100) * 1.4)), blendedTp));

  const pullbackEntryUsd = roundPrice(
    input.quant.strategyPlaybook.pullbackZoneUsd > stopLossUsd &&
      input.quant.strategyPlaybook.pullbackZoneUsd < spot
      ? input.quant.strategyPlaybook.pullbackZoneUsd
      : spot * 0.985
  );

  const grossRewardPct = Number((((takeProfitUsd - spot) / spot) * 100).toFixed(2));
  const netRewardPct = Number((grossRewardPct - feePct).toFixed(2));
  const totalRiskWithFeesPct = Math.max(0.5, riskPct + feePct);
  const netRiskRewardRatio = Number(Math.max(0, netRewardPct / totalRiskWithFeesPct).toFixed(2));

  // Risk-based position sizing (never risk > 2% equity or > 50% of daily max loss per trade; max 40% capital in one trade)
  const maxRiskPerTradeUsd = Math.max(1, Math.min(dailyMaxLossUsd * 0.5, equityUsd * 0.02));
  const sizeByRiskUsd = maxRiskPerTradeUsd / (totalRiskWithFeesPct / 100);
  const maxAllocationUsd = equityUsd * 0.4;
  // Also cap position so we don't needlessly oversize beyond 1.5x daily target
  const sizeForDailyTargetUsd =
    netRewardPct > 0.3 ? (dailyTargetUsd * 1.25) / (netRewardPct / 100) : maxAllocationUsd;

  let fundingAsset: 'USDC' | 'SUI' = 'USDC';
  let spendableUsd = vaultEst.usdcAvailable;
  if (vaultEst.source === 'live_vault' && vaultEst.usdcAvailable < 5 && vaultEst.suiAvailable > 0 && asset !== 'SUI') {
    fundingAsset = 'SUI';
    spendableUsd = vaultEst.suiAvailable * (input.suiPriceUsd || 1);
  } else if (vaultEst.source === 'live_vault' && asset === 'SUI' && vaultEst.usdcAvailable < 5) {
    spendableUsd = vaultEst.usdcAvailable;
  }

  const rawPositionUsd = Math.min(sizeByRiskUsd, maxAllocationUsd, sizeForDailyTargetUsd);
  const suggestedPositionUsd = roundUsd(
    vaultEst.source === 'live_vault' && spendableUsd > 0
      ? Math.min(rawPositionUsd, spendableUsd * 0.95)
      : rawPositionUsd
  );
  const suggestedAssetQty = roundQty(suggestedPositionUsd / spot);
  const fundingAmount =
    fundingAsset === 'SUI'
      ? roundQty(suggestedPositionUsd / Math.max(0.01, input.suiPriceUsd || 1))
      : suggestedPositionUsd;
  const expectedNetProfitUsd = roundUsd(suggestedPositionUsd * Math.max(0, netRewardPct / 100));
  const maxLossAtStopUsd = roundUsd(suggestedPositionUsd * (totalRiskWithFeesPct / 100));

  // Evaluate strict safety checklist
  const newsShockClear = !input.newsSentiment?.shockFlag;
  const dailyLimitsClear = tradesToday < maxTradesPerDay && realizedLossTodayUsd < dailyMaxLossUsd;
  const volShockClear = mlRegime !== 'VOL_SHOCK' && input.quant.ewmaAnnualizedVolPct < 145;
  const trendNotBearish =
    mlRegime !== 'TREND_DOWN' &&
    input.quant.directionalBias !== 'BEARISH' &&
    input.quant.directionalBias !== 'LEAN_BEARISH';
  const notPureChop = !(
    mlRegime === 'CHOP_RANGE' &&
    input.quant.directionalBias === 'NEUTRAL' &&
    (input.efficiencyRatio14 === null || input.efficiencyRatio14 === undefined || input.efficiencyRatio14 < 0.24)
  );
  const liquidityHealthy = input.liquidityUsd === null || input.liquidityUsd === undefined || input.liquidityUsd >= 75_000;
  const mlMedianAligned = !input.mlSignal || input.mlSignal.predictedPctP50 >= -0.15;
  const edgeAndRrClear =
    netRewardPct >= 0.75 &&
    netRiskRewardRatio >= 1.5 &&
    input.quant.confidenceScore >= 46 &&
    liquidityHealthy &&
    mlMedianAligned;
  const notOverextended =
    (input.rsi14 === null || input.rsi14 === undefined || input.rsi14 < 68) &&
    (input.bbPos === null || input.bbPos === undefined || input.bbPos < 1.35);

  const checks = [
    {
      id: 'news_shock',
      label: 'News & Exploit Safety',
      passed: newsShockClear,
      detail: newsShockClear
        ? input.newsSentiment
          ? `${input.newsSentiment.sentimentLabel.replace(/_/g, ' ')} (${input.newsSentiment.sentimentScore >= 0 ? '+' : ''}${input.newsSentiment.sentimentScore}), no exploit/depeg shock`
          : 'No adverse news shock detected'
        : input.newsSentiment?.shockReason || 'High-impact adverse news shock active',
    },
    {
      id: 'daily_limits',
      label: 'Daily Discipline Cap',
      passed: dailyLimitsClear,
      detail: `${tradesToday}/${maxTradesPerDay} trades today · $${realizedLossTodayUsd}/$${dailyMaxLossUsd} daily loss budget used`,
    },
    {
      id: 'regime_trend',
      label: 'Market Regime & Trend',
      passed: volShockClear && trendNotBearish && notPureChop,
      detail: `${mlRegime.replace(/_/g, ' ')} · bias ${input.quant.directionalBias.replace(/_/g, ' ')} · ${input.quant.ewmaAnnualizedVolPct}% ann. vol`,
    },
    {
      id: 'edge_rr',
      label: 'Net Edge & Risk/Reward',
      passed: edgeAndRrClear,
      detail: `+${netRewardPct}% net reward vs -${riskPct}% stop (${netRiskRewardRatio}:1 R:R after ${feePct}% fees, confidence ${input.quant.confidenceScore}%)`,
    },
    {
      id: 'entry_timing',
      label: 'Entry Timing (No Chasing)',
      passed: notOverextended,
      detail: notOverextended
        ? `Entry near $${roundPrice(spot)} is not overextended${typeof input.rsi14 === 'number' ? ` (RSI ${input.rsi14})` : ''}`
        : `Price is short-term stretched${typeof input.rsi14 === 'number' ? ` (RSI ${input.rsi14})` : ''} — wait for pullback near $${pullbackEntryUsd}`,
    },
  ];

  // Final verdict resolution (strict priority order)
  let verdict: NoviceTradeVerdict;
  let verdictTitle: string;
  let verdictReason: string;

  if (!newsShockClear) {
    verdict = 'NO_TRADE_NEWS_SHOCK';
    verdictTitle = 'NO TRADE — News Shock Shield Active';
    verdictReason =
      input.newsSentiment?.shockReason ||
      'A high-impact negative catalyst (exploit, depeg, or major unlock) was detected. Protect your capital and stay in stablecoins.';
  } else if (!dailyLimitsClear) {
    verdict = 'DAILY_LIMIT_REACHED';
    verdictTitle = 'NO TRADE — Daily Discipline Cap Reached';
    verdictReason = `You have reached today's safety cap (${tradesToday}/${maxTradesPerDay} trades or $${realizedLossTodayUsd}/$${dailyMaxLossUsd} max daily loss). Step away and protect your account.`;
  } else if (!volShockClear) {
    verdict = 'NO_TRADE_VOL_SHOCK';
    verdictTitle = 'NO TRADE — Volatility Shock Regime';
    verdictReason = `Market volatility is abnormally elevated (${input.quant.ewmaAnnualizedVolPct}% annualized / VOL_SHOCK). Stops get wicked out easily in this state — wait for calm.`;
  } else if (!trendNotBearish) {
    verdict = 'NO_TRADE_BEARISH_TREND';
    verdictTitle = 'NO TRADE — Bearish Downtrend';
    verdictReason = `${asset} is in a bearish structure (${mlRegime.replace(/_/g, ' ')}). Do not buy falling knives just to chase a daily target — wait for structure to reclaim support.`;
  } else if (!notPureChop) {
    verdict = 'NO_TRADE_CHOP';
    verdictTitle = 'NO TRADE — Sideways Chop';
    verdictReason = `${asset} is chopping sideways with weak trend efficiency. Swap fees and fakeouts eat novice accounts in chop — sitting on your hands is the winning play.`;
  } else if (!edgeAndRrClear) {
    verdict = 'NO_TRADE_LOW_EDGE';
    verdictTitle = 'NO TRADE — Edge Below Safety Hurdle';
    verdictReason = !liquidityHealthy
      ? `Pool liquidity ($${Math.round(input.liquidityUsd || 0).toLocaleString('en-US')}) is too thin for safe novice execution.`
      : `Modeled net reward (+${netRewardPct}%) and ${netRiskRewardRatio}:1 R:R do not clear the 1.5:1 novice safety hurdle after ${feePct}% fees.`;
  } else if (!notOverextended) {
    verdict = 'WAIT_FOR_PULLBACK';
    verdictTitle = 'WAIT — Pullback Limit Setup';
    verdictReason = `Trend and edge are constructive, but ${asset} is stretched short-term. Avoid chasing market buys; stage a patient limit bid near $${pullbackEntryUsd} instead.`;
  } else {
    verdict = 'GO';
    verdictTitle = 'GO — Guarded A+ Setup';
    verdictReason = `${asset} clears all 5 novice safety gates (${mlRegime.replace(/_/g, ' ')}, no news shock, ${netRiskRewardRatio}:1 net R:R). Size strictly to $${suggestedPositionUsd} (max stop loss ~$${maxLossAtStopUsd}).`;
  }

  const capitalProtected = verdict !== 'GO' && verdict !== 'WAIT_FOR_PULLBACK';
  const canExecuteSwapNow = verdict === 'GO' && suggestedPositionUsd >= 2;
  const deepBookPoolMap: Record<string, string> = {
    SUI: 'SUI_USDC',
    DEEP: 'DEEP_USDC',
    WAL: 'WAL_USDC',
  };
  const deepBookPool = deepBookPoolMap[asset];
  const canPlacePullbackLimit =
    Boolean(deepBookPool) &&
    (verdict === 'GO' || verdict === 'WAIT_FOR_PULLBACK') &&
    suggestedAssetQty > 0 &&
    suggestedPositionUsd >= 2;

  const beginnerGuidance =
    verdict === 'GO'
      ? `Disciplined plan: buy ~$${suggestedPositionUsd} (${suggestedAssetQty} ${asset}) near $${roundPrice(spot)}, take profit near $${takeProfitUsd} (~+$${expectedNetProfitUsd} net after fees), and cut cleanly if price breaks $${stopLossUsd} (max risk ~$${maxLossAtStopUsd}). Never average down.`
      : verdict === 'WAIT_FOR_PULLBACK'
        ? `Patience pays: avoid chasing at $${roundPrice(spot)}. Place a limit bid near $${pullbackEntryUsd} for ~$${suggestedPositionUsd} with a hard invalidation below $${stopLossUsd}.`
        : `Skipping bad market states is how consistent traders protect their balance. Wait for a verified trend & clean R:R before deploying capital — never force a trade just to hit $${dailyTargetUsd}/day.`;

  return {
    verdict,
    verdictTitle,
    verdictReason,
    capitalProtected,
    asset,
    regime: mlRegime,
    confidenceScore: input.quant.confidenceScore,
    dailyGoal: {
      targetUsd: dailyTargetUsd,
      maxDailyLossUsd: dailyMaxLossUsd,
      tradesToday,
      maxTradesPerDay,
      equityUsd,
      equitySource: vaultEst.source,
      requiredDailyPctForTarget,
      realismStatus,
      realismNote,
    },
    sizing: {
      suggestedPositionUsd,
      suggestedAssetQty,
      fundingAsset,
      fundingAmount,
      entryPriceUsd: roundPrice(spot),
      pullbackEntryUsd,
      takeProfitUsd,
      stopLossUsd,
      grossRewardPct,
      netRewardPct,
      riskPct,
      estimatedRoundTripFeePct: feePct,
      netRiskRewardRatio,
      expectedNetProfitUsd,
      maxLossAtStopUsd,
    },
    checks,
    execution: {
      canExecuteSwapNow,
      canPlacePullbackLimit,
      ...(canExecuteSwapNow
        ? {
            swapArgs: {
              fromAsset: fundingAsset,
              toAsset: asset,
              amount: fundingAmount,
            },
          }
        : {}),
      ...(canPlacePullbackLimit && deepBookPool
        ? {
            limitOrderArgs: {
              pool: deepBookPool,
              side: 'buy' as const,
              price: pullbackEntryUsd,
              quantity: suggestedAssetQty,
            },
          }
        : {}),
    },
    beginnerGuidance,
    disclaimer:
      'Probabilistic risk-managed trade plan — no model or strategy can guarantee daily profits. Always verify sizing before executing.',
  };
}
