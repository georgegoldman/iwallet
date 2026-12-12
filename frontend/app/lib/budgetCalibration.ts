/**
 * Piecewise-linear calibration scale utilities for the vertical Spending Budget fader.
 * Gives comfortable resolution at small caps (0.1 -> 0.5 -> 1 -> 2 -> 5 -> 10 SUI)
 * while cleanly extending up to 100+ SUI (and dynamically adapting to higher vault balances).
 */

export const BASE_CALIBRATION_TICKS = [0.1, 0.5, 1, 2, 5, 10, 25, 50, 100] as const;
const EXTENDED_TOP_TICKS = [250, 500, 1000, 2500, 5000, 10000] as const;

const SOL_BASE_TICKS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10] as const;
const SOL_EXTENDED_TICKS = [25, 50, 100, 250, 500, 1000] as const;

const STABLE_BASE_TICKS = [1, 5, 10, 25, 50, 100, 250, 500, 1000] as const;
const STABLE_EXTENDED_TICKS = [2500, 5000, 10000, 25000, 50000, 100000] as const;

const TOKEN_BASE_TICKS = [10, 50, 100, 250, 500, 1000, 2500, 5000, 10000] as const;
const TOKEN_EXTENDED_TICKS = [25000, 50000, 100000, 500000, 1000000, 5000000, 10000000] as const;

export interface CalibrationScale {
  ticks: number[];
  minSui: number;
  maxSui: number;
  floorSui: number;
  initialDraft: number;
}

/** Builds calibrated SUI scale ticks and upward floor (`currentCapSui`). */
export function buildCalibrationScale(
  currentCapSui: number,
  vaultSuiBalance = 0
): CalibrationScale {
  return buildCoinCalibrationScale({
    symbol: 'SUI',
    currentCap: currentCapSui,
    hasDedicatedPolicy: true,
    vaultBalance: vaultSuiBalance,
  });
}

/**
 * Builds calibrated piecewise ticks for any coin (`SUI`, `USDC`, `DEEP`, or custom/launched tokens).
 * When `hasDedicatedPolicy` is false (first-time setup on a non-SUI coin), floor starts at the scale minimum
 * instead of locking to an unrelated SUI fallback.
 */
export function buildCoinCalibrationScale(params: {
  symbol: string;
  currentCap: number;
  hasDedicatedPolicy: boolean;
  vaultBalance?: number;
  allowDecrease?: boolean;
}): CalibrationScale {
  const sym = (params.symbol || 'SUI').trim().toUpperCase();
  const isSui = sym === 'SUI';
  const isSol = sym === 'SOL';
  const isStableLike = sym === 'USDC' || sym === 'DBUSDC' || sym === 'USDT' || sym === 'DEEP';

  const cleanCurrent =
    Number.isFinite(params.currentCap) && params.currentCap > 0 ? params.currentCap : 0;
  const cleanVault =
    Number.isFinite(params.vaultBalance) && (params.vaultBalance ?? 0) > 0
      ? (params.vaultBalance as number)
      : 0;

  const baseTicks: readonly number[] = isSui
    ? BASE_CALIBRATION_TICKS
    : isSol
    ? SOL_BASE_TICKS
    : isStableLike
    ? STABLE_BASE_TICKS
    : TOKEN_BASE_TICKS;
  const extTicks: readonly number[] = isSui
    ? EXTENDED_TOP_TICKS
    : isSol
    ? SOL_EXTENDED_TICKS
    : isStableLike
    ? STABLE_EXTENDED_TICKS
    : TOKEN_EXTENDED_TICKS;

  const targetPeak = Math.max(
    baseTicks[baseTicks.length - 1],
    cleanCurrent * 2,
    cleanVault * 1.25
  );

  const ticks: number[] = [...baseTicks];
  for (const top of extTicks) {
    if (ticks[ticks.length - 1] >= targetPeak) break;
    ticks.push(top);
  }

  // Keep custom token rulers readable (~9-11 ticks) if extended far into millions
  if (!isSui && ticks.length > 11) {
    const minKeep = params.hasDedicatedPolicy && cleanCurrent > 0 ? cleanCurrent : ticks[0];
    while (ticks.length > 11 && ticks[1] <= minKeep) {
      ticks.shift();
    }
  }

  const minSui = ticks[0];
  const maxSui = ticks[ticks.length - 1];
  const effectiveCurrent = params.hasDedicatedPolicy || isSui ? cleanCurrent : 0;
  const floorSui = params.allowDecrease
    ? minSui
    : effectiveCurrent > minSui
      ? Math.min(maxSui, Number(effectiveCurrent.toFixed(4)))
      : minSui;

  const initialDraft =
    params.hasDedicatedPolicy || isSui
      ? floorSui
      : clampBudgetIncrease(
          cleanVault > minSui
            ? snapCoinBudgetStep(Math.min(maxSui, cleanVault), minSui)
            : ticks[Math.min(2, ticks.length - 1)],
          floorSui,
          maxSui
        );

  return {
    ticks,
    minSui,
    maxSui,
    floorSui,
    initialDraft,
  };
}

/** Rounds a raw calibration value to clean calibrated increments based on magnitude. */
export function snapCoinBudgetStep(val: number, minTick = 0.1): number {
  if (!Number.isFinite(val) || val <= minTick) return minTick;
  let step = 0.05;
  if (val < 0.1 && minTick < 0.1) step = 0.01;
  else if (val >= 100000) step = 1000;
  else if (val >= 10000) step = 100;
  else if (val >= 1000) step = 25;
  else if (val >= 100) step = 5;
  else if (val >= 25) step = 1;
  else if (val >= 5) step = 0.5;
  else if (val >= 1) step = 0.1;
  return Number((Math.round(val / step) * step).toFixed(4));
}

/** Rounds a raw SUI fader value to clean calibrated increments based on magnitude. */
export function snapBudgetStep(val: number): number {
  return snapCoinBudgetStep(val, 0.1);
}

/** Clamps a user-entered or dragged value to `[floorSui, maxSui]` for budget increases. */
export function clampBudgetIncrease(val: number, floorSui: number, maxSui: number): number {
  if (!Number.isFinite(val)) return floorSui;
  const clamped = Math.max(floorSui, Math.min(maxSui, val));
  return Number(clamped.toFixed(4));
}

/** Maps a SUI budget value onto normalized `[0, 1]` fader height across piecewise ticks. */
export function valueToCalibrationRatio(value: number, ticks: readonly number[]): number {
  if (ticks.length < 2) return 0;
  const min = ticks[0];
  const max = ticks[ticks.length - 1];
  if (!Number.isFinite(value) || value <= min) return 0;
  if (value >= max) return 1;

  const segments = ticks.length - 1;
  for (let i = 0; i < segments; i++) {
    const a = ticks[i];
    const b = ticks[i + 1];
    if (value <= b) {
      const local = b > a ? (value - a) / (b - a) : 0;
      return (i + local) / segments;
    }
  }
  return 1;
}

/** Maps a normalized `[0, 1]` fader height back to a snapped, floor-clamped coin budget value. */
export function calibrationRatioToValue(
  ratio: number,
  ticks: readonly number[],
  floorVal: number
): number {
  if (ticks.length < 2) return floorVal;
  const clampedRatio = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  const segments = ticks.length - 1;
  const scaled = clampedRatio * segments;
  const idx = Math.min(segments - 1, Math.floor(scaled));
  const local = scaled - idx;
  const raw = ticks[idx] + local * (ticks[idx + 1] - ticks[idx]);
  const snapped = snapCoinBudgetStep(raw, ticks[0]);
  return clampBudgetIncrease(snapped, floorVal, ticks[ticks.length - 1]);
}

export function formatCalibrationTickLabel(val: number): string {
  if (val >= 1_000_000) {
    return `${(val / 1_000_000).toFixed(val % 1_000_000 === 0 ? 0 : 1)}M`;
  }
  if (val >= 1000) return `${(val / 1000).toFixed(val % 1000 === 0 ? 0 : 1)}k`;
  if (Number.isInteger(val)) return String(val);
  if (val < 1) {
    const fixed2 = val.toFixed(2);
    return fixed2.endsWith('0') ? val.toFixed(1) : fixed2;
  }
  return val.toFixed(1);
}
