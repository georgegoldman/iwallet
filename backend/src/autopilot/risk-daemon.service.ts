import type {
  AutopilotPositionRow,
  AutopilotSessionRow,
  TradePositionMeta,
} from './autopilot.types.js';

export type RiskTickAction =
  | 'HOLD'
  | 'UPDATE_TRAILING_STOP'
  | 'CLOSE_TAKE_PROFIT'
  | 'CLOSE_TRAILING_PROFIT_LOCK'
  | 'CLOSE_TRAILING_STOP'
  | 'CLOSE_HARD_STOP'
  | 'CLOSE_STAGNATION_TIMEOUT';

export interface PositionRiskEvaluation {
  action: RiskTickAction;
  livePriceUsd: number;
  nextHighWaterMarkUsd: number;
  nextTrailingStopUsd: number;
  profitLockArmed: boolean;
  grossReturnPct: number;
  netReturnPct: number;
  unrealizedPnlUsd: number;
  realizedPnlUsd: number | null;
  reason: string;
}

export interface SessionDrawdownEvaluation {
  breached: boolean;
  drawdownBps: number;
  maxDrawdownBps: number;
  highWaterEquityUsd: number;
  currentEquityUsd: number;
  reason: string;
}

function roundPrice(val: number): number {
  if (!Number.isFinite(val) || val <= 0) return 0;
  if (val >= 1_000) return Number(val.toFixed(2));
  if (val >= 1) return Number(val.toFixed(4));
  if (val >= 0.01) return Number(val.toFixed(5));
  return Number(val.toPrecision(4));
}

function roundUsd(val: number, decimals = 4): number {
  if (!Number.isFinite(val)) return 0;
  return Number(val.toFixed(decimals));
}

/**
 * Pure deterministic Fast-Loop Risk Watchdog (<1ms, zero LLM latency).
 *
 * Enforces five simultaneous protections on every open directional / micro-margin position:
 * 1. Take-Profit Lock: exits immediately once spot clears `takeProfitUsd` and sweeps proceeds to Safe Harbor.
 * 2. Micro-Margin Profit Lock: once net unrealized return clears +0.45% after round-trip fees (even a few cents),
 *    ratchets a tight profit-protecting trailing stop above breakeven so green trades stay green.
 * 3. Hard Stop-Loss: immediately cuts if spot breaks `hard_stop_usd`.
 * 4. Monotonic Trailing High-Water Stop: updates `high_water_mark_usd` and ratchets `trailing_stop_usd` up only.
 * 5. Stagnation Time-Stop: closes flat/stalled positions past `stagnation_deadline` so capital returns to Safe Harbor yield.
 */
export function evaluatePositionRiskTick(params: {
  position: Pick<
    AutopilotPositionRow,
    | 'entry_price_usd'
    | 'high_water_mark_usd'
    | 'trailing_stop_usd'
    | 'hard_stop_usd'
    | 'trailing_stop_bps'
    | 'stagnation_deadline'
  >;
  meta: TradePositionMeta;
  livePriceUsd: number;
  nowMs?: number;
}): PositionRiskEvaluation {
  const nowMs = params.nowMs ?? Date.now();
  const entry = Math.max(1e-9, Number(params.position.entry_price_usd));
  const live = Math.max(1e-9, Number(params.livePriceUsd));
  const prevHwm = Math.max(entry, Number(params.position.high_water_mark_usd || entry));
  const prevTrail = Number(params.position.trailing_stop_usd || 0);
  const hardStop = Number(params.position.hard_stop_usd || entry * 0.97);
  const trailBps = Math.max(30, Math.min(800, Number(params.position.trailing_stop_bps || 120)));
  const allocatedUsd = Math.max(0, Number(params.meta.allocatedUsd || 0));
  const feePct = Math.max(0.05, Math.min(2.0, Number(params.meta.roundTripFeePct ?? 0.35)));
  const takeProfitUsd = Math.max(entry * (1 + (feePct + 0.4) / 100), Number(params.meta.takeProfitUsd || 0));

  const grossReturnPct = Number((((live - entry) / entry) * 100).toFixed(3));
  const netReturnPct = Number((grossReturnPct - feePct).toFixed(3));
  const unrealizedPnlUsd = roundUsd(allocatedUsd * (netReturnPct / 100), 4);

  const nextHighWaterMarkUsd = roundPrice(Math.max(prevHwm, live));
  let profitLockArmed = Boolean(params.meta.profitLockArmed);

  // Compute standard trailing stop from high-water mark
  let candidateTrail = nextHighWaterMarkUsd * (1 - trailBps / 10_000);

  // Micro-Margin Profit Lock: once net profit after fees reaches >= +0.45%,
  // arm a tight floor strictly above fee-adjusted breakeven (+0.15% net minimum lock)
  // so small cent/dollar gains are preserved instead of round-tripping to red.
  const hwmGrossPct = ((nextHighWaterMarkUsd - entry) / entry) * 100;
  const hwmNetPct = hwmGrossPct - feePct;
  if (hwmNetPct >= 0.45) {
    profitLockArmed = true;
    const minNetLockPrice = entry * (1 + (feePct + 0.15) / 100);
    const tightProfitTrail = nextHighWaterMarkUsd * (1 - Math.min(trailBps, 45) / 10_000);
    candidateTrail = Math.max(candidateTrail, minNetLockPrice, tightProfitTrail);
  }

  // Trailing stop ONLY moves up (monotonic ratchet) and never drops below hard stop
  const nextTrailingStopUsd = roundPrice(Math.max(prevTrail, hardStop, candidateTrail));

  // 1. Hard Stop-Loss check
  if (live <= hardStop) {
    return {
      action: 'CLOSE_HARD_STOP',
      livePriceUsd: roundPrice(live),
      nextHighWaterMarkUsd,
      nextTrailingStopUsd,
      profitLockArmed,
      grossReturnPct,
      netReturnPct,
      unrealizedPnlUsd,
      realizedPnlUsd: unrealizedPnlUsd,
      reason: `Hard stop-loss breached at $${roundPrice(live)} (floor $${roundPrice(hardStop)}); sweeping proceeds back to Safe Harbor liquidity.`,
    };
  }

  // 2. Take-Profit target hit
  if (takeProfitUsd > 0 && live >= takeProfitUsd) {
    return {
      action: 'CLOSE_TAKE_PROFIT',
      livePriceUsd: roundPrice(live),
      nextHighWaterMarkUsd,
      nextTrailingStopUsd,
      profitLockArmed: true,
      grossReturnPct,
      netReturnPct,
      unrealizedPnlUsd,
      realizedPnlUsd: unrealizedPnlUsd,
      reason: `Positive margin target hit at $${roundPrice(live)} (+${netReturnPct}% net / ${unrealizedPnlUsd >= 0 ? '+' : ''}$${unrealizedPnlUsd.toFixed(2)}); banking gain into Safe Harbor yield.`,
    };
  }

  // 3. Trailing Stop / Profit-Lock breach
  if (prevTrail > 0 && live <= prevTrail) {
    const isGreenLock = netReturnPct > 0 || profitLockArmed;
    return {
      action: isGreenLock ? 'CLOSE_TRAILING_PROFIT_LOCK' : 'CLOSE_TRAILING_STOP',
      livePriceUsd: roundPrice(live),
      nextHighWaterMarkUsd,
      nextTrailingStopUsd,
      profitLockArmed,
      grossReturnPct,
      netReturnPct,
      unrealizedPnlUsd,
      realizedPnlUsd: unrealizedPnlUsd,
      reason: isGreenLock
        ? `Micro-margin profit lock triggered at $${roundPrice(live)} (${netReturnPct >= 0 ? '+' : ''}${netReturnPct}% net / ${unrealizedPnlUsd >= 0 ? '+' : ''}$${unrealizedPnlUsd.toFixed(2)}); returning capital + profit to Safe Harbor.`
        : `Trailing high-water stop triggered at $${roundPrice(live)} from peak $${nextHighWaterMarkUsd}; rotating back to Safe Harbor yield.`,
    };
  }

  // 4. Stagnation Time-Stop check (don't leave capital dead when it could earn Safe Harbor yield)
  const stagnationMs = Date.parse(params.position.stagnation_deadline);
  if (Number.isFinite(stagnationMs) && nowMs >= stagnationMs && netReturnPct < 0.25) {
    return {
      action: 'CLOSE_STAGNATION_TIMEOUT',
      livePriceUsd: roundPrice(live),
      nextHighWaterMarkUsd,
      nextTrailingStopUsd,
      profitLockArmed,
      grossReturnPct,
      netReturnPct,
      unrealizedPnlUsd,
      realizedPnlUsd: unrealizedPnlUsd,
      reason: `Stagnation time-stop reached with flat net edge (${netReturnPct >= 0 ? '+' : ''}${netReturnPct}%); freeing capital back to Safe Harbor liquidity pool.`,
    };
  }

  // 5. Hold & update trailing HWM/stop if ratcheted
  const ratcheted =
    nextHighWaterMarkUsd > prevHwm ||
    nextTrailingStopUsd > prevTrail ||
    profitLockArmed !== Boolean(params.meta.profitLockArmed);

  return {
    action: ratcheted ? 'UPDATE_TRAILING_STOP' : 'HOLD',
    livePriceUsd: roundPrice(live),
    nextHighWaterMarkUsd,
    nextTrailingStopUsd,
    profitLockArmed,
    grossReturnPct,
    netReturnPct,
    unrealizedPnlUsd,
    realizedPnlUsd: null,
    reason: profitLockArmed
      ? `In profit (${netReturnPct >= 0 ? '+' : ''}${netReturnPct}% net); profit-lock stop raised to $${nextTrailingStopUsd}.`
      : `Monitoring live @ $${roundPrice(live)} (TP $${roundPrice(takeProfitUsd)} · SL $${roundPrice(hardStop)}).`,
  };
}

/**
 * 24-hour Session Drawdown Circuit Breaker.
 * If equity falls by `max_daily_drawdown_bps` below high-water mark, forces `COOLDOWN_24H`
 * and parks 100% of remaining capital into Safe Harbor Yield.
 */
export function evaluateSessionDrawdown(
  session: Pick<AutopilotSessionRow, 'high_water_equity_usd' | 'max_daily_drawdown_bps'>,
  currentEquityUsd: number
): SessionDrawdownEvaluation {
  const hwm = Math.max(1e-6, Number(session.high_water_equity_usd || currentEquityUsd || 1));
  const equity = Math.max(0, Number(currentEquityUsd) || 0);
  const maxDrawdownBps = Math.max(50, Number(session.max_daily_drawdown_bps || 500));
  const drawdownBps = equity >= hwm ? 0 : Math.round(((hwm - equity) / hwm) * 10_000);
  const breached = drawdownBps >= maxDrawdownBps;

  return {
    breached,
    drawdownBps,
    maxDrawdownBps,
    highWaterEquityUsd: roundUsd(hwm, 4),
    currentEquityUsd: roundUsd(equity, 4),
    reason: breached
      ? `Daily drawdown breaker hit (-${(drawdownBps / 100).toFixed(2)}% vs -${(maxDrawdownBps / 100).toFixed(2)}% cap): closing trades and parking 100% in Safe Harbor Yield for 24h cooldown.`
      : `Drawdown healthy (-${(drawdownBps / 100).toFixed(2)}% / -${(maxDrawdownBps / 100).toFixed(2)}% limit).`,
  };
}
