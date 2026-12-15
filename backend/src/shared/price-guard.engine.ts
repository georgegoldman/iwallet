import fs from 'node:fs';

export type SharedGuardVerdict = 'ALLOW' | 'CAUTION' | 'BLOCK';

export const DEFAULT_MAX_PRICE_DEVIATION_BPS = 150; // 1.5%
export const MIN_SPREAD_PCT = 0.1;
export const MAX_SPREAD_PCT = 15;

function isTestProcess(): boolean {
  return (
    Boolean(process.env.NODE_TEST_CONTEXT) ||
    process.argv.some((a) => a === '--test' || a.endsWith('.spec.ts'))
  );
}

export function clampSpreadPct(rawPct: number): number {
  if (!Number.isFinite(rawPct)) return DEFAULT_MAX_PRICE_DEVIATION_BPS / 100;
  return Math.max(MIN_SPREAD_PCT, Math.min(MAX_SPREAD_PCT, Number(rawPct.toFixed(2))));
}

export function spreadPctToBps(rawPct: number): number {
  return Math.round(clampSpreadPct(rawPct) * 100);
}

export function bpsToSpreadPct(bps: number): number {
  if (!Number.isFinite(bps) || bps <= 0) return DEFAULT_MAX_PRICE_DEVIATION_BPS / 100;
  return Number((bps / 100).toFixed(2));
}

export function loadPersistedMaxDeviationBps(
  filePath: string,
  fallbackBps = DEFAULT_MAX_PRICE_DEVIATION_BPS
): number {
  if (isTestProcess()) return fallbackBps;
  try {
    if (!fs.existsSync(filePath)) return fallbackBps;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const bps = Number(raw?.maxPriceDeviationBps);
    if (Number.isFinite(bps) && bps >= MIN_SPREAD_PCT * 100 && bps <= MAX_SPREAD_PCT * 100) {
      return Math.round(bps);
    }
  } catch {
    // ignore corrupted local policy cache
  }
  return fallbackBps;
}

export function savePersistedMaxDeviationBps(filePath: string, bps: number): void {
  if (isTestProcess()) return;
  try {
    fs.writeFileSync(
      filePath,
      JSON.stringify({ maxPriceDeviationBps: Math.round(bps), updatedAt: new Date().toISOString() }, null, 2),
      'utf8'
    );
  } catch {
    // non-fatal local persistence failure
  }
}

export interface PriceSanityEvalInput {
  inputSymbol: string;
  outputSymbol: string;
  amountIn: number;
  inputPriceUsd: number | null;
  outputPriceUsd: number | null;
  quotedOutputAmount: number | null;
  quoteSource: string;
  maxAllowedDeviationBps?: number;
  /** Optional severe security risk flags from token due diligence that should force BLOCK. */
  severeRiskFlags?: ReadonlyArray<{ code: string; message: string }>;
}

export interface PriceSanityEvalResult {
  verdict: SharedGuardVerdict;
  allowed: boolean;
  expectedOutputAtBenchmark: number | null;
  quotedOutputAmount: number | null;
  deviationBps: number | null;
  deviationPct: number | null;
  maxAllowedDeviationBps: number;
  maxAllowedDeviationPct: number;
  quoteSource: string;
  reasons: string[];
}

/**
 * Shared chain-agnostic pre-execution price-sanity evaluator.
 * Compares any DEX/aggregator swap quote (Sui Cetus/Aftermath/7K/Bluefin/DeepBook OR Solana Jupiter/Raydium)
 * against a live CoinGecko fair-value benchmark and enforces hard BLOCK above the configured spread cap.
 */
export function evaluateTradePriceSanity(input: PriceSanityEvalInput): PriceSanityEvalResult {
  const maxBps =
    typeof input.maxAllowedDeviationBps === 'number' && Number.isFinite(input.maxAllowedDeviationBps)
      ? Math.max(10, Math.min(1500, Math.round(input.maxAllowedDeviationBps)))
      : DEFAULT_MAX_PRICE_DEVIATION_BPS;
  const maxPct = bpsToSpreadPct(maxBps);
  const reasons: string[] = [];

  const severe = Array.isArray(input.severeRiskFlags) ? input.severeRiskFlags : [];
  for (const f of severe) {
    reasons.push(`CRITICAL_SECURITY_FLAG (${f.code}): ${f.message}`);
  }

  const hasFairValue =
    typeof input.inputPriceUsd === 'number' &&
    input.inputPriceUsd > 0 &&
    typeof input.outputPriceUsd === 'number' &&
    input.outputPriceUsd > 0 &&
    Number.isFinite(input.amountIn) &&
    input.amountIn > 0;

  const expectedOutputAtBenchmark = hasFairValue
    ? Number(((input.amountIn * input.inputPriceUsd!) / input.outputPriceUsd!).toFixed(8))
    : null;

  const quotedOutputAmount =
    typeof input.quotedOutputAmount === 'number' &&
    Number.isFinite(input.quotedOutputAmount) &&
    input.quotedOutputAmount > 0
      ? Number(input.quotedOutputAmount.toFixed(8))
      : null;

  if (expectedOutputAtBenchmark === null || quotedOutputAmount === null) {
    if (expectedOutputAtBenchmark === null) {
      reasons.push(`Live CoinGecko fair-value price unavailable for ${input.inputSymbol}/${input.outputSymbol}.`);
    }
    if (quotedOutputAmount === null) {
      reasons.push(`Executable quote unavailable from ${input.quoteSource}.`);
    }
    const verdict: SharedGuardVerdict = severe.length > 0 ? 'BLOCK' : 'CAUTION';
    return {
      verdict,
      allowed: verdict !== 'BLOCK',
      expectedOutputAtBenchmark,
      quotedOutputAmount,
      deviationBps: null,
      deviationPct: null,
      maxAllowedDeviationBps: maxBps,
      maxAllowedDeviationPct: maxPct,
      quoteSource: input.quoteSource,
      reasons,
    };
  }

  // Negative deviation means quoted output is WORSE than CoinGecko fair value (bad quote / slippage / sandwich)
  const rawDeviationRatio = (quotedOutputAmount - expectedOutputAtBenchmark) / expectedOutputAtBenchmark;
  const deviationBps = Math.round(rawDeviationRatio * 10_000);
  const deviationPct = Number((rawDeviationRatio * 100).toFixed(2));
  const unfavorableBps = deviationBps < 0 ? Math.abs(deviationBps) : 0;

  let verdict: SharedGuardVerdict = 'ALLOW';
  if (severe.length > 0) {
    verdict = 'BLOCK';
  } else if (unfavorableBps > maxBps) {
    verdict = 'BLOCK';
    reasons.push(
      `Quoted ${input.quoteSource} output (${quotedOutputAmount} ${input.outputSymbol}) is ${Math.abs(deviationPct).toFixed(2)}% (${unfavorableBps} bps) below CoinGecko fair value (${expectedOutputAtBenchmark} ${input.outputSymbol}), exceeding your ${maxPct}% (${maxBps} bps) spread cap.`
    );
  } else if (unfavorableBps >= Math.round(maxBps * 0.7)) {
    verdict = 'CAUTION';
    reasons.push(
      `Quoted ${input.quoteSource} spread is ${Math.abs(deviationPct).toFixed(2)}% (${unfavorableBps} bps), approaching your ${maxPct}% cap.`
    );
  } else {
    reasons.push(
      `${input.quoteSource} quote (${quotedOutputAmount} ${input.outputSymbol}) aligns within ${Math.abs(deviationPct).toFixed(2)}% of CoinGecko fair value (${expectedOutputAtBenchmark} ${input.outputSymbol}) — inside your ${maxPct}% guard.`
    );
  }

  return {
    verdict,
    allowed: verdict !== 'BLOCK',
    expectedOutputAtBenchmark,
    quotedOutputAmount,
    deviationBps,
    deviationPct,
    maxAllowedDeviationBps: maxBps,
    maxAllowedDeviationPct: maxPct,
    quoteSource: input.quoteSource,
    reasons,
  };
}
