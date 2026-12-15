import type { SharedGuardVerdict } from './price-guard.engine.js';

export interface SharedRiskFlag {
  code: string;
  severity: 'info' | 'warning' | 'critical';
  message: string;
  metric?: string;
}

export interface ChainSecurityFlagInput extends SharedRiskFlag {
  /** Risk points to add to the 0..100 composite risk score */
  penaltyPoints: number;
  /** If true, forces an automatic BLOCK verdict regardless of score */
  hardBlock?: boolean;
}

export interface TokenRiskScoringPolicy {
  minLiquidityUsd: number;
  maxTop10HolderPct: number;
  minGtScore: number;
  maxVolatility24hPct: number;
}

export const DEFAULT_SHARED_RISK_POLICY: TokenRiskScoringPolicy = {
  minLiquidityUsd: 25_000,
  maxTop10HolderPct: 55,
  minGtScore: 45,
  maxVolatility24hPct: 45,
};

export interface TokenRiskEvaluationInput {
  priceUsd: number | null;
  totalReserveUsd: number | null;
  gtScore: number | null;
  top10HolderPct: number | null;
  ohlcvVolatilityPct24h: number | null;
  /** Chain-specific on-chain security flags (e.g. Sui TreasuryCap/UpgradeCap vs Solana Mint/Freeze/Token-2022). */
  chainFlags?: ReadonlyArray<ChainSecurityFlagInput>;
  policy?: Partial<TokenRiskScoringPolicy>;
}

export interface TokenRiskEvaluationOutput {
  verdict: SharedGuardVerdict;
  riskScore: number; // 0 (safest) to 100 (highest risk)
  flags: SharedRiskFlag[];
  policyApplied: TokenRiskScoringPolicy;
}

/**
 * Shared chain-agnostic quantitative token risk scorer.
 * Combines chain-unique on-chain contract/authority checks with universal market microstructure risk signals.
 */
export function evaluateSharedTokenRisk(input: TokenRiskEvaluationInput): TokenRiskEvaluationOutput {
  const policy: TokenRiskScoringPolicy = {
    ...DEFAULT_SHARED_RISK_POLICY,
    ...(input.policy || {}),
  };

  let score = 0;
  let forceBlock = false;
  const flags: SharedRiskFlag[] = [];

  for (const cf of input.chainFlags || []) {
    flags.push({
      code: cf.code,
      severity: cf.severity,
      message: cf.message,
      ...(cf.metric ? { metric: cf.metric } : {}),
    });
    score += Math.max(0, Number(cf.penaltyPoints || 0));
    if (cf.hardBlock) forceBlock = true;
  }

  if (input.priceUsd === null || !Number.isFinite(input.priceUsd) || input.priceUsd <= 0) {
    flags.push({
      code: 'NO_MARKET_PRICE',
      severity: 'critical',
      message: 'No active CoinGecko / DEX market price found for this token.',
    });
    score += 35;
  }

  if (input.totalReserveUsd !== null && Number.isFinite(input.totalReserveUsd)) {
    if (input.totalReserveUsd < policy.minLiquidityUsd) {
      const severity = input.totalReserveUsd < policy.minLiquidityUsd * 0.25 ? 'critical' : 'warning';
      flags.push({
        code: 'LOW_LIQUIDITY',
        severity,
        message: `Aggregate DEX pool liquidity ($${Math.round(input.totalReserveUsd).toLocaleString('en-US')}) is below policy minimum ($${Math.round(policy.minLiquidityUsd).toLocaleString('en-US')}).`,
        metric: `$${Math.round(input.totalReserveUsd).toLocaleString('en-US')}`,
      });
      score += severity === 'critical' ? 30 : 18;
    }
  } else {
    flags.push({
      code: 'DATA_INCOMPLETE',
      severity: 'info',
      message: 'Pool liquidity depth could not be fully verified.',
    });
    score += 8;
  }

  if (input.top10HolderPct !== null && Number.isFinite(input.top10HolderPct)) {
    if (input.top10HolderPct > policy.maxTop10HolderPct) {
      const severity = input.top10HolderPct >= 75 ? 'critical' : 'warning';
      flags.push({
        code: 'HIGH_WHALE_CONCENTRATION',
        severity,
        message: `Top-10 holders control ${input.top10HolderPct.toFixed(1)}% of supply (policy limit ${policy.maxTop10HolderPct}%).`,
        metric: `${input.top10HolderPct.toFixed(1)}%`,
      });
      score += severity === 'critical' ? 28 : 16;
    }
  }

  if (input.gtScore !== null && Number.isFinite(input.gtScore)) {
    if (input.gtScore < policy.minGtScore) {
      const severity = input.gtScore < 25 ? 'critical' : 'warning';
      flags.push({
        code: 'LOW_GT_SECURITY_SCORE',
        severity,
        message: `GeckoTerminal security score is ${input.gtScore.toFixed(0)}/100 (below ${policy.minGtScore}/100 threshold).`,
        metric: `${input.gtScore.toFixed(0)}/100`,
      });
      score += severity === 'critical' ? 25 : 14;
    }
  }

  if (input.ohlcvVolatilityPct24h !== null && Number.isFinite(input.ohlcvVolatilityPct24h)) {
    if (input.ohlcvVolatilityPct24h > policy.maxVolatility24hPct) {
      flags.push({
        code: 'EXTREME_VOLATILITY',
        severity: 'warning',
        message: `24h intraday volatility range is ${input.ohlcvVolatilityPct24h.toFixed(1)}% (above ${policy.maxVolatility24hPct}% threshold).`,
        metric: `${input.ohlcvVolatilityPct24h.toFixed(1)}%`,
      });
      score += 12;
    }
  }

  const riskScore = Math.max(0, Math.min(100, Math.round(score)));
  const hasCritical = flags.some((f) => f.severity === 'critical');
  let verdict: SharedGuardVerdict = 'ALLOW';
  if (forceBlock || riskScore >= 65 || (hasCritical && riskScore >= 45)) {
    verdict = 'BLOCK';
  } else if (riskScore >= 30 || flags.some((f) => f.severity === 'warning')) {
    verdict = 'CAUTION';
  }

  return {
    verdict,
    riskScore,
    flags,
    policyApplied: policy,
  };
}

export interface SharedPoolMicrostructureRules {
  minReserveUsd: number;
  minVolume24hUsd: number;
  minTx24h: number;
  checkRecentTrades: boolean;
  minUniqueRecentTraders: number;
}

export interface SharedPoolCandidateInput {
  reserveUsd: number;
  volume24hUsd: number;
  txCount24h: number;
  buys24h: number;
  sells24h: number;
  recentTrades?: {
    totalTrades: number;
    uniqueTradersCount: number;
    buyCount: number;
    sellCount: number;
  } | null;
}

export interface PoolRejectionReason {
  code: string;
  reason: string;
}

/**
 * Shared chain-agnostic DEX pool wash-trading, honeypot sell-lock, and liquidity screening engine.
 * Used identically by BOTH Sui Pool Scout (`sui-network`) and Solana Pool Scout (`solana`).
 */
export function screenPoolMicrostructure(
  pool: SharedPoolCandidateInput,
  rules: SharedPoolMicrostructureRules
): PoolRejectionReason[] {
  const reasons: PoolRejectionReason[] = [];

  if (pool.reserveUsd < rules.minReserveUsd) {
    reasons.push({
      code: 'LOW_LIQUIDITY',
      reason: `Liquidity $${Math.round(pool.reserveUsd).toLocaleString('en-US')} < $${Math.round(rules.minReserveUsd).toLocaleString('en-US')} minimum.`,
    });
  }

  if (pool.volume24hUsd < rules.minVolume24hUsd) {
    reasons.push({
      code: 'LOW_VOLUME',
      reason: `24h volume $${Math.round(pool.volume24hUsd).toLocaleString('en-US')} < $${Math.round(rules.minVolume24hUsd).toLocaleString('en-US')} minimum.`,
    });
  }

  if (pool.txCount24h < rules.minTx24h) {
    reasons.push({
      code: 'LOW_TX_COUNT',
      reason: `24h transactions (${pool.txCount24h}) < ${rules.minTx24h} minimum.`,
    });
  }

  // Honeypot / sell-lock heuristic: >= 15 buys and zero sells
  if (pool.buys24h >= 15 && pool.sells24h === 0) {
    reasons.push({
      code: 'ONE_SIDED_SELL_LOCK',
      reason: `One-sided order flow (${pool.buys24h} buys / 0 sells) indicates potential sell lock or honeypot.`,
    });
  }

  // Spoofed/dead reserve heuristic: very high stated reserve (> $250K) with near-zero organic turnover (< 0.2%)
  if (pool.reserveUsd >= 250_000 && pool.volume24hUsd > 0 && pool.volume24hUsd / pool.reserveUsd < 0.002) {
    reasons.push({
      code: 'SPOOFED_RESERVE',
      reason: `Reserve $${Math.round(pool.reserveUsd).toLocaleString('en-US')} has <0.2% 24h turnover ($${Math.round(pool.volume24hUsd).toLocaleString('en-US')}).`,
    });
  }

  // Wash-trading check via recent unique traders
  if (rules.checkRecentTrades && pool.recentTrades && pool.recentTrades.totalTrades >= 6) {
    if (pool.recentTrades.uniqueTradersCount < rules.minUniqueRecentTraders) {
      reasons.push({
        code: 'WASH_TRADING',
        reason: `Only ${pool.recentTrades.uniqueTradersCount} unique traders across ${pool.recentTrades.totalTrades} recent trades (min ${rules.minUniqueRecentTraders}).`,
      });
    }
    if (pool.recentTrades.buyCount >= 12 && pool.recentTrades.sellCount === 0) {
      reasons.push({
        code: 'ONE_SIDED_SELL_LOCK',
        reason: `Recent trade tape is 100% buys (${pool.recentTrades.buyCount} buys / 0 sells).`,
      });
    }
  }

  return reasons;
}
