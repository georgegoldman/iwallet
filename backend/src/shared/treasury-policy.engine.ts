export interface SharedTreasuryHolding {
  assetId: string; // Move CoinType on Sui OR SPL mint on Solana
  symbol: string;
  amount: number;
  priceUsd: number | null;
  valueUsd: number;
  allocationPct: number;
  isStablecoin: boolean;
}

export interface SharedTreasuryPolicyRules {
  minStablecoinPct: number;
  maxSingleTokenPct: number;
  monthlyBurnUsd: number;
  minRunwayMonths: number;
  maxTradeImpactBps: number;
}

export interface SharedTreasuryPolicyEval {
  totalValueUsd: number;
  stablecoinValueUsd: number;
  stablecoinPct: number;
  maxSingleAssetPct: number;
  dominantNonStable: SharedTreasuryHolding | null;
  runwayMonths: number | null;
  breaches: string[];
  breachesDetected: boolean;
  recommendedRebalanceUsd: number;
}

export const KNOWN_STABLECOIN_SYMBOLS = new Set([
  'USDC',
  'USDT',
  'DBUSDC',
  'DBUSDT',
  'USDE',
  'PYUSD',
  'BUCK',
  'AUSD',
  'FDUSD',
  'DAI',
  'USDS',
  'WUSDC',
]);

export function isStablecoinSymbol(symbol?: string | null): boolean {
  const clean = String(symbol || '').trim().toUpperCase();
  return KNOWN_STABLECOIN_SYMBOLS.has(clean);
}

/**
 * Shared chain-agnostic treasury risk, stablecoin runway, and breach detector.
 * Consumed by BOTH Sui MultiSig Treasury (`sui_multisig_treasury`) and Solana Squads V4 Treasury (`solana_squads_treasury`).
 */
export function evaluateTreasuryPolicyBreaches(
  holdings: ReadonlyArray<SharedTreasuryHolding>,
  rules: SharedTreasuryPolicyRules
): SharedTreasuryPolicyEval {
  const totalValueUsd = holdings.reduce((acc, h) => acc + Math.max(0, Number(h.valueUsd || 0)), 0);
  const stablecoinValueUsd = holdings
    .filter((h) => h.isStablecoin)
    .reduce((acc, h) => acc + Math.max(0, Number(h.valueUsd || 0)), 0);

  const stablecoinPct = totalValueUsd > 0 ? Number(((stablecoinValueUsd / totalValueUsd) * 100).toFixed(2)) : 0;
  const nonStables = holdings
    .filter((h) => !h.isStablecoin && h.valueUsd > 0)
    .sort((a, b) => b.valueUsd - a.valueUsd);
  const dominantNonStable = nonStables[0] || null;
  const maxSingleAssetPct =
    totalValueUsd > 0 && dominantNonStable
      ? Number(((dominantNonStable.valueUsd / totalValueUsd) * 100).toFixed(2))
      : 0;

  const runwayMonths =
    rules.monthlyBurnUsd > 0
      ? Number((stablecoinValueUsd / rules.monthlyBurnUsd).toFixed(2))
      : null;

  const breaches: string[] = [];
  let targetStableUsd = stablecoinValueUsd;

  if (totalValueUsd > 0 && stablecoinPct < rules.minStablecoinPct) {
    breaches.push(
      `Stablecoin buffer is ${stablecoinPct.toFixed(1)}% ($${Math.round(stablecoinValueUsd).toLocaleString('en-US')}), below ${rules.minStablecoinPct}% policy floor.`
    );
    targetStableUsd = Math.max(targetStableUsd, (rules.minStablecoinPct / 100) * totalValueUsd);
  }

  if (dominantNonStable && maxSingleAssetPct > rules.maxSingleTokenPct) {
    breaches.push(
      `${dominantNonStable.symbol} concentration is ${maxSingleAssetPct.toFixed(1)}%, exceeding ${rules.maxSingleTokenPct}% single-asset cap.`
    );
    const excessUsd = ((maxSingleAssetPct - rules.maxSingleTokenPct) / 100) * totalValueUsd;
    targetStableUsd = Math.max(targetStableUsd, stablecoinValueUsd + excessUsd);
  }

  if (runwayMonths !== null && runwayMonths < rules.minRunwayMonths) {
    breaches.push(
      `Stablecoin runway is ${runwayMonths.toFixed(1)} months (at $${Math.round(rules.monthlyBurnUsd).toLocaleString('en-US')}/mo burn), below ${rules.minRunwayMonths}-month floor.`
    );
    targetStableUsd = Math.max(targetStableUsd, rules.minRunwayMonths * rules.monthlyBurnUsd);
  }

  const maxSellableUsd = dominantNonStable ? dominantNonStable.valueUsd * 0.9 : 0;
  const rawNeedUsd = Math.max(0, targetStableUsd - stablecoinValueUsd);
  const recommendedRebalanceUsd = Number(Math.min(rawNeedUsd, maxSellableUsd).toFixed(2));

  return {
    totalValueUsd: Number(totalValueUsd.toFixed(2)),
    stablecoinValueUsd: Number(stablecoinValueUsd.toFixed(2)),
    stablecoinPct,
    maxSingleAssetPct,
    dominantNonStable,
    runwayMonths,
    breaches,
    breachesDetected: breaches.length > 0,
    recommendedRebalanceUsd,
  };
}

export interface TwapSizingInput {
  sellSymbol: string;
  sellPriceUsd: number;
  rebalanceUsd: number;
  deepestPoolReserveUsd: number;
  maxAllowedImpactBps: number;
}

export interface TwapSizingResult {
  sellTokenAmount: number;
  tradePctOfDeepestPool: number | null;
  estimatedPriceImpactBps: number;
  maxAllowedImpactBps: number;
  maxSafeTrancheUsd: number;
  recommendedTranches: number;
  trancheSizeUsd: number;
  trancheTokenAmount: number;
  executionStrategy: 'SINGLE_SWAP' | 'SPLIT_TWAP';
  rationale: string;
}

/**
 * Shared constant-product / CLMM liquidity-aware TWAP tranche sizing formula.
 * Estimates price impact against deepest on-chain DEX pool reserves and splits large rebalances cleanly.
 */
export function computePoolLiquidityTwapSizing(input: TwapSizingInput): TwapSizingResult {
  const safePrice = input.sellPriceUsd > 0 ? input.sellPriceUsd : 1;
  const rebalanceUsd = Math.max(0, Number(input.rebalanceUsd || 0));
  const reserveUsd = Math.max(0, Number(input.deepestPoolReserveUsd || 0));
  const maxImpactBps = Math.max(10, Math.min(500, Math.round(Number(input.maxAllowedImpactBps || 50))));

  const sellTokenAmount = Number((rebalanceUsd / safePrice).toFixed(6));
  // Effective one-sided depth ≈ reserveUsd / 2; impact ≈ tradeUsd / (reserveUsd / 2) = 2 * tradeUsd / reserveUsd
  const tradePctOfDeepestPool =
    reserveUsd > 0 ? Number(((rebalanceUsd / reserveUsd) * 100).toFixed(3)) : null;
  const estimatedPriceImpactBps =
    reserveUsd > 0 ? Math.round(((2 * rebalanceUsd) / reserveUsd) * 10_000) : 0;

  const maxSafeTrancheUsd =
    reserveUsd > 0
      ? Number(Math.max(100, (reserveUsd * (maxImpactBps / 10_000)) / 2).toFixed(2))
      : rebalanceUsd || 1000;

  const recommendedTranches =
    rebalanceUsd > 0 && estimatedPriceImpactBps > maxImpactBps
      ? Math.max(2, Math.min(12, Math.ceil(rebalanceUsd / maxSafeTrancheUsd)))
      : 1;

  const trancheSizeUsd = Number((rebalanceUsd / recommendedTranches).toFixed(2));
  const trancheTokenAmount = Number((trancheSizeUsd / safePrice).toFixed(6));
  const executionStrategy: 'SINGLE_SWAP' | 'SPLIT_TWAP' =
    recommendedTranches > 1 ? 'SPLIT_TWAP' : 'SINGLE_SWAP';

  const rationale =
    executionStrategy === 'SPLIT_TWAP'
      ? `Rebalancing $${rebalanceUsd.toLocaleString('en-US')} of ${input.sellSymbol} against $${Math.round(reserveUsd).toLocaleString('en-US')} pool depth would incur ~${estimatedPriceImpactBps} bps impact (> ${maxImpactBps} bps cap). Split into ${recommendedTranches} TWAP tranches of $${trancheSizeUsd.toLocaleString('en-US')} (${trancheTokenAmount} ${input.sellSymbol}) each.`
      : `Single-swap execution of $${rebalanceUsd.toLocaleString('en-US')} (${sellTokenAmount} ${input.sellSymbol}) sits within your ${maxImpactBps} bps price-impact cap (~${estimatedPriceImpactBps} bps estimated).`;

  return {
    sellTokenAmount,
    tradePctOfDeepestPool,
    estimatedPriceImpactBps,
    maxAllowedImpactBps: maxImpactBps,
    maxSafeTrancheUsd,
    recommendedTranches,
    trancheSizeUsd,
    trancheTokenAmount,
    executionStrategy,
    rationale,
  };
}
