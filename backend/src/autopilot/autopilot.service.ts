import crypto from 'node:crypto';
import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { AuthUser } from '../auth/user-context.js';
import type { MarketFetchFn } from '../market/sui-market-intel.js';
import type { YieldProtocolId } from '../router/yield-router.service.js';
import { getActiveSuiNetwork } from '../wallet/token-registry.service.js';
import {
  DEFAULT_AUTOPILOT_WATCHLIST,
  DEFAULT_ROUND_TRIP_FEE_PCT,
  MICRO_MARGIN_MIN_NET_PCT_BY_TIER,
  fetchLiveSpotPricesUsd,
  scanAutopilotWatchlist,
} from './feature-engine.service.js';
import { computeCioAllocationPlan } from './cio-allocator.service.js';
import {
  evaluatePositionRiskTick,
  evaluateSessionDrawdown,
} from './risk-daemon.service.js';
import {
  computeAccruedSafeHarborYieldUsd,
  computeProjectedYieldUsd,
  listSafeHarborVenues,
  selectSafeHarborVenue,
} from './safe-harbor-yield.service.js';
import {
  SupabaseAutopilotStore,
  type AutopilotStore,
} from './autopilot.store.js';
import type {
  AutopilotAllocationRow,
  AutopilotCockpitSnapshot,
  AutopilotPositionRow,
  AutopilotPositionView,
  AutopilotRiskTier,
  AutopilotSessionRow,
  SafeHarborMeta,
  SafeHarborVenueQuote,
  StartAutopilotSessionInput,
  TradePositionMeta,
  WatchlistAssetEvaluation,
} from './autopilot.types.js';

const FAST_RISK_INTERVAL_MS = 30_000;
const SLOW_CIO_INTERVAL_MS = 5 * 60_000;
const DEFAULT_KEEPER_ADDRESS =
  '0x000000000000000000000000000000000000000000000000000000000000a070';

const DEFAULT_MAX_DRAWDOWN_BPS_BY_TIER: Record<AutopilotRiskTier, number> = {
  CONSERVATIVE: 300,
  MODERATE: 500,
  AGGRESSIVE: 800,
};

const TRAILING_STOP_BPS_BY_TIER: Record<AutopilotRiskTier, number> = {
  CONSERVATIVE: 90,
  MODERATE: 120,
  AGGRESSIVE: 160,
};

const STAGNATION_HOURS_BY_TIER: Record<AutopilotRiskTier, number> = {
  CONSERVATIVE: 6,
  MODERATE: 8,
  AGGRESSIVE: 12,
};

export interface AutopilotServiceDeps {
  store?: AutopilotStore;
  fetchFn?: MarketFetchFn;
  listVenuesFn?: (opts?: { fresh?: boolean }) => Promise<SafeHarborVenueQuote[]>;
  scanWatchlistFn?: (params: {
    watchlist?: ReadonlyArray<string>;
    riskTier: AutopilotRiskTier;
    activeSliceUsd: number;
    roundTripFeePct?: number;
    fresh?: boolean;
  }) => Promise<WatchlistAssetEvaluation[]>;
  fetchSpotPricesFn?: (
    symbols: ReadonlyArray<string>,
    opts?: { fresh?: boolean }
  ) => Promise<Record<string, number>>;
  nowFn?: () => number;
  disableBackgroundTimers?: boolean;
}

function roundNum(val: number, decimals = 4): number {
  if (!Number.isFinite(val)) return 0;
  return Number(val.toFixed(decimals));
}

function isTestOrWorkerProcess(): boolean {
  return (
    Boolean(process.env.NODE_TEST_CONTEXT) ||
    process.env.IWALLET_DISABLE_TEST_DB_WRITES === '1' ||
    process.env.IWALLET_DISABLE_AUTOPILOT_TIMERS === '1' ||
    process.env.IWALLET_MCP_WORKER === '1'
  );
}

function parseJsonMeta<T>(raw: string | null | undefined): T | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) {
    const idx = trimmed.lastIndexOf('{');
    if (idx < 0) return null;
    try {
      return JSON.parse(trimmed.slice(idx)) as T;
    } catch {
      return null;
    }
  }
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    return null;
  }
}

function stripJsonSuffix(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const idx = raw.indexOf(' ::META::');
  if (idx >= 0) return raw.slice(0, idx).trim();
  if (raw.trim().startsWith('{')) return null;
  return raw.trim();
}

function encodeReasonWithMeta(humanReason: string | null, meta: Record<string, unknown>): string {
  const json = JSON.stringify(meta);
  if (!humanReason || !humanReason.trim()) return json;
  return `${humanReason.trim()} ::META::${json}`;
}

export function resolveAutopilotIdentityKeys(user: AuthUser): {
  primaryIdentityId: string;
  lookupIds: string[];
  ownerAddress: string | null;
} {
  const ids: string[] = [];
  const agentId = String(user.agentId || '').trim();
  const address = String(user.address || '').trim();
  const gmail = String(user.gmail || '').trim().toLowerCase();
  const sub = String(user.sub || '').trim();

  if (agentId) ids.push(agentId);
  if (address) ids.push(address);
  if (gmail) ids.push(`user:${gmail}`);
  if (sub) ids.push(`sub:${sub}`);

  const primaryIdentityId = agentId || address || (gmail ? `user:${gmail}` : `sub:${sub || 'anon'}`);
  return {
    primaryIdentityId,
    lookupIds: Array.from(new Set(ids)),
    ownerAddress: address || null,
  };
}

export function computeDailyGoalRealism(params: {
  capitalUsd: number;
  dailyTargetUsd: number;
  projectedPassiveDailyUsd: number;
  safeHarborLabel: string;
  safeHarborApyPct: number;
}): {
  requiredDailyPct: number;
  realismStatus: 'REALISTIC_DISCIPLINED' | 'AMBITIOUS_SELECTIVE' | 'UNDERCAPITALIZED_SCALED_DOWN';
  realismNote: string;
} {
  const capital = Math.max(1, params.capitalUsd);
  const target = Math.max(0.5, params.dailyTargetUsd);
  const requiredDailyPct = Number(((target / capital) * 100).toFixed(2));
  const passiveStr =
    params.projectedPassiveDailyUsd >= 0.01
      ? `$${params.projectedPassiveDailyUsd.toFixed(2)}/day`
      : `$${params.projectedPassiveDailyUsd.toFixed(4)}/day`;

  if (requiredDailyPct > 4.0) {
    return {
      requiredDailyPct,
      realismStatus: 'UNDERCAPITALIZED_SCALED_DOWN',
      realismNote: `Targeting $${target}/day on $${capital} requires +${requiredDailyPct}% daily — no strategy can guarantee that safely. Instead, Autopilot keeps idle funds earning ~${passiveStr} (${params.safeHarborApyPct}% APY in ${params.safeHarborLabel}) and continuously hunts clean net-positive micro-margin setups (even small cent-to-dollar gains after fees) with strict profit-lock stops.`,
    };
  }
  if (requiredDailyPct > 1.8) {
    return {
      requiredDailyPct,
      realismStatus: 'AMBITIOUS_SELECTIVE',
      realismNote: `Targeting $${target}/day on $${capital} (${requiredDailyPct}%/day) is selective: Autopilot earns ~${passiveStr} passive yield in ${params.safeHarborLabel} while waiting, and deploys a risk-capped slice only when net-positive setups clear fees.`,
    };
  }
  return {
    requiredDailyPct,
    realismStatus: 'REALISTIC_DISCIPLINED',
    realismNote: `Targeting $${target}/day on $${capital} (${requiredDailyPct}%/day) fits disciplined Safe Harbor yield (~${passiveStr} passive base) combined with selective positive micro-margin swings.`,
  };
}

@Injectable()
export class AutopilotService implements OnModuleInit, OnModuleDestroy {
  private readonly store: AutopilotStore;
  private readonly deps: AutopilotServiceDeps;
  private readonly sessionLocks = new Map<string, Promise<unknown>>();
  private readonly lastWatchlistBySession = new Map<string, WatchlistAssetEvaluation[]>();
  private fastTimer: NodeJS.Timeout | null = null;
  private slowTimer: NodeJS.Timeout | null = null;
  private fastIdleBackoffUntilMs = 0;

  constructor() {
    this.deps = {};
    this.store = new SupabaseAutopilotStore();
  }

  static createWithDeps(deps: AutopilotServiceDeps = {}): AutopilotService {
    const svc = Object.create(AutopilotService.prototype) as AutopilotService;
    (svc as any).deps = deps;
    (svc as any).store = deps.store ?? new SupabaseAutopilotStore();
    (svc as any).sessionLocks = new Map();
    (svc as any).lastWatchlistBySession = new Map();
    (svc as any).fastTimer = null;
    (svc as any).slowTimer = null;
    (svc as any).fastIdleBackoffUntilMs = 0;
    return svc;
  }

  private nowMs(): number {
    return this.deps.nowFn ? this.deps.nowFn() : Date.now();
  }

  private async listVenues(fresh = false): Promise<SafeHarborVenueQuote[]> {
    if (this.deps.listVenuesFn) {
      return this.deps.listVenuesFn({ fresh });
    }
    return listSafeHarborVenues({ fresh, fetchFn: this.deps.fetchFn });
  }

  private async scanWatchlist(params: {
    watchlist?: ReadonlyArray<string>;
    riskTier: AutopilotRiskTier;
    activeSliceUsd: number;
    fresh?: boolean;
  }): Promise<WatchlistAssetEvaluation[]> {
    if (this.deps.scanWatchlistFn) {
      return this.deps.scanWatchlistFn({
        ...params,
        roundTripFeePct: DEFAULT_ROUND_TRIP_FEE_PCT,
      });
    }
    return scanAutopilotWatchlist({
      ...params,
      roundTripFeePct: DEFAULT_ROUND_TRIP_FEE_PCT,
      fetchFn: this.deps.fetchFn,
    });
  }

  private async fetchSpotPrices(
    symbols: ReadonlyArray<string>,
    fresh = false
  ): Promise<Record<string, number>> {
    if (this.deps.fetchSpotPricesFn) {
      return this.deps.fetchSpotPricesFn(symbols, { fresh });
    }
    return fetchLiveSpotPricesUsd(symbols, { fresh, fetchFn: this.deps.fetchFn });
  }

  private async withSessionLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.sessionLocks.get(sessionId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((res) => {
      release = res;
    });
    const nextChain = prev.then(() => gate);
    this.sessionLocks.set(sessionId, nextChain);
    try {
      await prev;
      return await fn();
    } finally {
      release();
      if (this.sessionLocks.get(sessionId) === nextChain) {
        this.sessionLocks.delete(sessionId);
      }
    }
  }

  onModuleInit(): void {
    if (this.deps.disableBackgroundTimers || isTestOrWorkerProcess()) {
      return;
    }
    this.fastTimer = setInterval(() => {
      void this.tickAllActiveSessionsFast().catch((err) => {
        console.warn('[Autopilot:FastRisk] tick warning:', err instanceof Error ? err.message : err);
      });
    }, FAST_RISK_INTERVAL_MS);
    this.fastTimer.unref?.();

    this.slowTimer = setInterval(() => {
      void this.tickAllActiveSessionsSlow().catch((err) => {
        console.warn('[Autopilot:SlowCIO] tick warning:', err instanceof Error ? err.message : err);
      });
    }, SLOW_CIO_INTERVAL_MS);
    this.slowTimer.unref?.();

    console.log(
      `[Autopilot] ✅ Shadow/Paper Autonomous Trading Engine online (fast risk=${FAST_RISK_INTERVAL_MS / 1000}s, slow CIO=${SLOW_CIO_INTERVAL_MS / 1000}s)`
    );
  }

  onModuleDestroy(): void {
    if (this.fastTimer) {
      clearInterval(this.fastTimer);
      this.fastTimer = null;
    }
    if (this.slowTimer) {
      clearInterval(this.slowTimer);
      this.slowTimer = null;
    }
  }

  async tickAllActiveSessionsFast(): Promise<void> {
    if (this.fastIdleBackoffUntilMs > this.nowMs()) {
      return;
    }
    const sessions = await this.store.listActiveSessions();
    if (sessions.length === 0) {
      this.fastIdleBackoffUntilMs = this.nowMs() + SLOW_CIO_INTERVAL_MS;
      return;
    }
    this.fastIdleBackoffUntilMs = 0;
    for (const session of sessions) {
      if (Date.parse(session.expires_at) <= this.nowMs()) continue;
      await this.withSessionLock(session.id, async () => {
        await this.accrueSafeHarborAndEvaluateRisk(session, false);
      });
    }
  }

  async tickAllActiveSessionsSlow(): Promise<void> {
    const sessions = await this.store.listActiveSessions();
    for (const session of sessions) {
      if (session.status !== 'ACTIVE') continue;
      if (Date.parse(session.expires_at) <= this.nowMs()) continue;
      await this.withSessionLock(session.id, async () => {
        await this.executeScanCycleUnlocked(session, false);
      });
    }
  }

  /**
   * Builds an actionable Stake & Monitor proposal (or returns live active session snapshot if one exists).
   */
  async getCockpitOrProposal(
    user: AuthUser,
    opts?: {
      proposedCapitalUsd?: number;
      dailyTargetUsd?: number;
      riskTier?: AutopilotRiskTier;
      safeHarborProtocol?: YieldProtocolId;
      fresh?: boolean;
      includeProposalIfNone?: boolean;
    }
  ): Promise<AutopilotCockpitSnapshot> {
    const { primaryIdentityId, lookupIds, ownerAddress } = resolveAutopilotIdentityKeys(user);
    const existing = await this.store.getLatestSessionForIdentity(lookupIds, ownerAddress);

    if (existing && existing.status !== 'RECALLED') {
      return this.withSessionLock(existing.id, async () => {
        const refreshed = await this.store.getSessionById(existing.id);
        const sess = refreshed || existing;
        await this.accrueSafeHarborAndEvaluateRisk(sess, Boolean(opts?.fresh));
        const latestSess = (await this.store.getSessionById(sess.id)) || sess;
        return this.buildCockpitSnapshot(latestSess, {
          refreshWatchlist: Boolean(opts?.fresh),
        });
      });
    }

    // Build an immediate live proposal card so users asking e.g. "i have $200 make $10 daily"
    // see live Safe Harbor yield APYs + live positive micro-margin watchlist scan + 1-click Stake CTA.
    const riskTier: AutopilotRiskTier = opts?.riskTier || 'MODERATE';
    const capitalUsd = Math.max(10, Math.min(1_000_000, Number(opts?.proposedCapitalUsd || 200)));
    const dailyTargetUsd = Math.max(0.5, Math.min(100_000, Number(opts?.dailyTargetUsd || 10)));

    const venues = await this.listVenues(Boolean(opts?.fresh));
    const venue = selectSafeHarborVenue(venues, {
      riskTier,
      preferredProtocol: opts?.safeHarborProtocol,
    });
    const activeSliceEst = roundNum(
      capitalUsd * (riskTier === 'CONSERVATIVE' ? 0.25 : riskTier === 'AGGRESSIVE' ? 0.5 : 0.35),
      2
    );
    const watchlist = await this.scanWatchlist({
      watchlist: DEFAULT_AUTOPILOT_WATCHLIST,
      riskTier,
      activeSliceUsd: activeSliceEst,
      fresh: Boolean(opts?.fresh),
    });

    const cio = computeCioAllocationPlan({
      watchlist,
      riskTier,
      safeHarborProtocolLabel: venue.protocolLabel,
      safeHarborApyPct: venue.apyPct,
    });

    const safeHarborAllocatedUsd = roundNum(capitalUsd * (cio.safeHarborPct / 100), 2);
    const activeAllocatedUsd = roundNum(capitalUsd - safeHarborAllocatedUsd, 2);
    const projectedFullYield = computeProjectedYieldUsd(capitalUsd, venue.apyPct);
    const realism = computeDailyGoalRealism({
      capitalUsd,
      dailyTargetUsd,
      projectedPassiveDailyUsd: projectedFullYield.dailyUsd,
      safeHarborLabel: venue.protocolLabel,
      safeHarborApyPct: venue.apyPct,
    });
    const nowIsoStr = new Date(this.nowMs()).toISOString();

    return {
      kind: 'autopilot_cockpit',
      mode: existing?.status === 'RECALLED' && opts?.includeProposalIfNone === false ? 'recalled' : 'proposal',
      paperTrade: true,
      network: getActiveSuiNetwork(),
      sessionId: null,
      sessionVaultId: null,
      parentIdentityId: primaryIdentityId,
      riskTier,
      initialDepositUsd: capitalUsd,
      currentEquityUsd: capitalUsd,
      highWaterEquityUsd: capitalUsd,
      totalPnlUsd: 0,
      totalPnlPct: 0,
      accruedYieldUsd: 0,
      realizedTradePnlUsd: 0,
      unrealizedTradePnlUsd: 0,
      dailyTargetUsd,
      requiredDailyPct: realism.requiredDailyPct,
      dailyGoalRealismStatus: realism.realismStatus,
      dailyGoalRealismNote: realism.realismNote,
      safeHarbor: {
        protocol: venue.protocol,
        protocolLabel: venue.protocolLabel,
        kind: venue.kind,
        pairOrAsset: venue.pairOrAsset,
        apyPct: venue.apyPct,
        apySource: venue.source,
        allocatedUsd: safeHarborAllocatedUsd,
        allocationPct: cio.safeHarborPct,
        projectedDailyYieldUsd: computeProjectedYieldUsd(safeHarborAllocatedUsd || capitalUsd, venue.apyPct).dailyUsd,
        projectedMonthlyYieldUsd: computeProjectedYieldUsd(safeHarborAllocatedUsd || capitalUsd, venue.apyPct).monthlyUsd,
        accruedYieldUsd: 0,
      },
      availableSafeHarborVenues: venues.slice(0, 6),
      activeTrading: {
        allocatedUsd: activeAllocatedUsd,
        allocationPct: 100 - cio.safeHarborPct,
        openPositionsCount: 0,
        closedTradesCount: 0,
        winningTradesCount: 0,
        microMarginMinNetPct: MICRO_MARGIN_MIN_NET_PCT_BY_TIER[riskTier],
        roundTripFeePct: DEFAULT_ROUND_TRIP_FEE_PCT,
        maxDailyDrawdownPct: DEFAULT_MAX_DRAWDOWN_BPS_BY_TIER[riskTier] / 100,
      },
      cioDecision: {
        regime: cio.regime,
        confidence: cio.confidence,
        safeHarborPct: cio.safeHarborPct,
        spotMomentumPct: cio.spotMomentumPct,
        rangeGridPct: cio.rangeGridPct,
        reasoningSummary: cio.reasoningSummary,
        updatedAt: nowIsoStr,
      },
      openPositions: [],
      recentClosedPositions: [],
      watchlist,
      recentEvents: [
        {
          timestamp: nowIsoStr,
          type: 'allocation',
          summary: `Ready to stake $${capitalUsd.toFixed(2)} into Safe Harbor (${venue.protocolLabel} @ ${venue.apyPct}% APY) + 24/7 micro-margin scanner (${watchlist.length} Sui assets evaluated).`,
        },
      ],
      expiresAt: null,
      lastScanAt: nowIsoStr,
      disclaimer:
        'Shadow/Paper Autopilot mode uses live Sui prices, GBDT signals, news shields, and real yield APYs with zero on-chain funds moved until Mainnet live boot is enabled. No trading or yield strategy can guarantee fixed daily returns.',
    };
  }

  /**
   * Starts a new persisted Autopilot session:
   * 1. Commits user's stake capital (`amountUsd`) into Safe Harbor Yield Protocol immediately.
   * 2. Runs the initial CIO + positive micro-margin scan cycle.
   * 3. Rotates a risk-capped slice into any qualifying positive-margin setup (or stays 100% Safe Harbor yield).
   */
  async startSession(
    user: AuthUser,
    input: StartAutopilotSessionInput
  ): Promise<AutopilotCockpitSnapshot> {
    this.fastIdleBackoffUntilMs = 0;
    const amountUsd = Number(input.amountUsd);
    if (!Number.isFinite(amountUsd) || amountUsd < 10 || amountUsd > 1_000_000) {
      throw new Error('Stake amount must be between $10 and $1,000,000 USD.');
    }
    const riskTier: AutopilotRiskTier = input.riskTier || 'MODERATE';
    const dailyTargetUsd = Math.max(
      0.5,
      Math.min(100_000, Number(input.dailyTargetUsd ?? Math.max(1, roundNum(amountUsd * 0.02, 2))))
    );
    const durationHours = Math.max(1, Math.min(24 * 90, Number(input.durationHours || 24 * 14)));
    const maxSlippageBps = Math.max(10, Math.min(500, Math.floor(Number(input.maxSlippageBps || 100))));
    const maxDailyDrawdownBps = Math.max(
      100,
      Math.min(2500, Math.floor(Number(input.maxDailyDrawdownBps || DEFAULT_MAX_DRAWDOWN_BPS_BY_TIER[riskTier])))
    );
    const watchlistSymbols =
      input.watchlist && input.watchlist.length > 0
        ? input.watchlist.map((s) => s.trim().toUpperCase()).filter(Boolean).slice(0, 6)
        : [...DEFAULT_AUTOPILOT_WATCHLIST];

    const { primaryIdentityId, lookupIds, ownerAddress } = resolveAutopilotIdentityKeys(user);

    // Prevent accidental duplicate active sessions — recall/close prior active shadow session first if replacing,
    // or if an active session exists, neatly update/replace by recalling prior shadow session.
    const prior = await this.store.getLatestSessionForIdentity(lookupIds, ownerAddress);
    if (prior && prior.status !== 'RECALLED') {
      await this.recallSession(user, prior.id);
    }

    const nowMs = this.nowMs();
    const expiresAt = new Date(nowMs + durationHours * 3600_000).toISOString();
    const venues = await this.listVenues(false);
    const venue = selectSafeHarborVenue(venues, {
      riskTier,
      preferredProtocol: input.safeHarborProtocol,
    });

    const keeperAddr =
      (process.env.AUTOPILOT_KEEPER_ADDRESS || '').trim() || DEFAULT_KEEPER_ADDRESS;
    const shadowVaultId = `shadow_vault_${crypto.randomBytes(8).toString('hex')}`;

    const session = await this.store.createSession({
      parentIdentityId: primaryIdentityId,
      sessionVaultId: shadowVaultId,
      keeperAddress: keeperAddr,
      ownerAddress,
      riskTier,
      initialDepositUsd: roundNum(amountUsd, 6),
      highWaterEquityUsd: roundNum(amountUsd, 6),
      maxSlippageBps,
      maxDailyDrawdownBps,
      paperTrade: input.paperTrade !== false,
      status: 'ACTIVE',
      expiresAt,
      bootTxDigest: `shadow_boot_${Date.now().toString(36)}`,
    });

    // Park 100% of staked liquidity into Safe Harbor immediately so zero capital sits idle
    const safeHarborMeta: SafeHarborMeta = {
      protocol: venue.protocol,
      protocolLabel: venue.protocolLabel,
      kind: venue.kind,
      pairOrAsset: venue.pairOrAsset,
      apyPct: venue.apyPct,
      apySource: venue.source,
      dailyTargetUsd,
      allocatedUsd: roundNum(amountUsd, 6),
      lastYieldTickAtMs: nowMs,
      watchlist: watchlistSymbols,
    };

    await this.store.insertPosition({
      sessionId: session.id,
      cartridgeId: 'safe_harbor_yield',
      coinType: `${venue.protocol}:${venue.pairOrAsset}`,
      entryPriceUsd: roundNum(amountUsd, 6),
      highWaterMarkUsd: venue.apyPct,
      trailingStopUsd: dailyTargetUsd,
      hardStopUsd: 0,
      trailingStopBps: 0,
      stagnationDeadline: expiresAt,
      status: 'OPEN',
      exitReason: JSON.stringify(safeHarborMeta),
      realizedPnlUsd: 0,
    });

    // Run initial CIO + positive micro-margin scan cycle immediately
    return this.withSessionLock(session.id, async () => {
      await this.executeScanCycleUnlocked(session, true);
      const updated = (await this.store.getSessionById(session.id)) || session;
      return this.buildCockpitSnapshot(updated, { refreshWatchlist: false });
    });
  }

  /**
   * Triggers an immediate on-demand CIO + positive micro-margin scan and risk watchdog tick.
   */
  async runScanNow(user: AuthUser, sessionId?: string): Promise<AutopilotCockpitSnapshot> {
    const session = await this.requireOwnedSession(user, sessionId);
    return this.withSessionLock(session.id, async () => {
      const latest = (await this.store.getSessionById(session.id)) || session;
      if (latest.status === 'RECALLED') {
        return this.buildCockpitSnapshot(latest, { refreshWatchlist: false });
      }
      if (latest.status === 'ACTIVE') {
        await this.executeScanCycleUnlocked(latest, true);
      } else {
        await this.accrueSafeHarborAndEvaluateRisk(latest, true);
      }
      const after = (await this.store.getSessionById(latest.id)) || latest;
      return this.buildCockpitSnapshot(after, { refreshWatchlist: false });
    });
  }

  /**
   * Pauses directional trading, settles any active trades back into Safe Harbor Yield (100% passive liquidity),
   * or resumes active monitoring when `resume = true`.
   */
  async setPausedToYield(
    user: AuthUser,
    opts: { sessionId?: string; resume?: boolean }
  ): Promise<AutopilotCockpitSnapshot> {
    const session = await this.requireOwnedSession(user, opts.sessionId);
    return this.withSessionLock(session.id, async () => {
      const latest = (await this.store.getSessionById(session.id)) || session;
      if (latest.status === 'RECALLED') {
        throw new Error('This Autopilot session was already recalled to your vault. Start a new session to stake again.');
      }

      if (opts.resume) {
        const resumed = await this.store.updateSession(latest.id, { status: 'ACTIVE' });
        await this.executeScanCycleUnlocked(resumed, true);
        const after = (await this.store.getSessionById(resumed.id)) || resumed;
        return this.buildCockpitSnapshot(after, { refreshWatchlist: false });
      }

      // Close any open directional trades and sweep 100% into Safe Harbor Yield
      await this.closeAllDirectionalPositionsToSafeHarbor(
        latest,
        'Owner paused directional trading — swept 100% of staked funds into Safe Harbor yield.'
      );
      const paused = await this.store.updateSession(latest.id, { status: 'PAUSED_IN_YIELD' });

      const positions = await this.store.listPositions(paused.id);
      const shRow = positions.find((p) => p.cartridge_id === 'safe_harbor_yield');
      const shMeta = parseJsonMeta<SafeHarborMeta>(shRow?.exit_reason);

      await this.store.insertAllocation({
        sessionId: paused.id,
        regime: 'HIGH_VOL_DEFENSIVE',
        confidence: 1.0,
        safeHarborPct: 100,
        spotMomentumPct: 0,
        rangeGridPct: 0,
        reasoningSummary: `Paused directional trading by owner request: 100% of funds parked in ${shMeta?.protocolLabel || 'Safe Harbor Yield'} (${shMeta?.apyPct ?? 11.4}% APY) continuing to earn passive yield.`,
        simulatedOnly: paused.paper_trade,
      });

      return this.buildCockpitSnapshot(paused, { refreshWatchlist: false });
    });
  }

  /**
   * Owner-sovereign kill switch: closes all directional positions, accrues final Safe Harbor yield,
   * and returns 100% of capital + earnings back to the parent `IIdentityV2` vault.
   */
  async recallSession(user: AuthUser, sessionId?: string): Promise<AutopilotCockpitSnapshot> {
    const session = await this.requireOwnedSession(user, sessionId);
    return this.withSessionLock(session.id, async () => {
      const latest = (await this.store.getSessionById(session.id)) || session;
      if (latest.status === 'RECALLED') {
        return this.buildCockpitSnapshot(latest, { refreshWatchlist: false });
      }

      await this.closeAllDirectionalPositionsToSafeHarbor(
        latest,
        'Owner recalled Autopilot session to IIdentityV2 vault.'
      );

      // Final Safe Harbor yield accrual and close safe harbor row
      const positions = await this.store.listPositions(latest.id);
      const shRow = positions.find((p) => p.cartridge_id === 'safe_harbor_yield');
      if (shRow && shRow.status !== 'CLOSED') {
        const meta = this.extractSafeHarborMeta(shRow, latest);
        const nowMs = this.nowMs();
        const deltaYield = computeAccruedSafeHarborYieldUsd({
          principalUsd: meta.allocatedUsd,
          apyPct: meta.apyPct,
          elapsedMs: Math.max(0, nowMs - meta.lastYieldTickAtMs),
        });
        const totalYield = roundNum(Number(shRow.realized_pnl_usd || 0) + deltaYield, 6);
        const finalSafeHarborUsd = roundNum(meta.allocatedUsd + deltaYield, 6);
        const nextMeta: SafeHarborMeta = {
          ...meta,
          allocatedUsd: finalSafeHarborUsd,
          lastYieldTickAtMs: nowMs,
        };
        await this.store.updatePosition(shRow.id, {
          status: 'CLOSED',
          entry_price_usd: finalSafeHarborUsd,
          realized_pnl_usd: totalYield,
          exit_reason: encodeReasonWithMeta('Recalled 100% to parent IIdentityV2 vault.', nextMeta as unknown as Record<string, unknown>),
        });
      }

      const recalled = await this.store.updateSession(latest.id, { status: 'RECALLED' });
      return this.buildCockpitSnapshot(recalled, { refreshWatchlist: false });
    });
  }

  private async requireOwnedSession(
    user: AuthUser,
    sessionId?: string
  ): Promise<AutopilotSessionRow> {
    const { lookupIds, ownerAddress } = resolveAutopilotIdentityKeys(user);
    if (sessionId) {
      const found = await this.store.getSessionById(sessionId);
      if (!found) {
        throw new Error('Autopilot session was not found.');
      }
      const idSet = new Set(lookupIds.map((v) => v.toLowerCase()));
      const ownsById = idSet.has(found.parent_identity_id.toLowerCase());
      const ownsByOwner =
        Boolean(ownerAddress) &&
        Boolean(found.owner_address) &&
        found.owner_address!.toLowerCase() === ownerAddress!.toLowerCase();
      if (!ownsById && !ownsByOwner) {
        throw new Error('Forbidden: you can only manage your own Autopilot session.');
      }
      return found;
    }

    const latest = await this.store.getLatestSessionForIdentity(lookupIds, ownerAddress);
    if (!latest) {
      throw new Error('No active Autopilot session found. Stake capital first to start monitoring.');
    }
    return latest;
  }

  private extractSafeHarborMeta(
    shRow: AutopilotPositionRow | undefined,
    session: AutopilotSessionRow
  ): SafeHarborMeta {
    const parsed = parseJsonMeta<SafeHarborMeta>(shRow?.exit_reason);
    if (parsed && parsed.protocol) {
      return {
        ...parsed,
        allocatedUsd: Number(parsed.allocatedUsd ?? shRow?.entry_price_usd ?? session.initial_deposit_usd),
        apyPct: Number(parsed.apyPct ?? shRow?.high_water_mark_usd ?? 11.4),
        dailyTargetUsd: Number(parsed.dailyTargetUsd ?? shRow?.trailing_stop_usd ?? 10),
        lastYieldTickAtMs: Number(parsed.lastYieldTickAtMs || Date.parse(shRow?.updated_at || session.created_at) || this.nowMs()),
        watchlist:
          Array.isArray(parsed.watchlist) && parsed.watchlist.length > 0
            ? parsed.watchlist
            : [...DEFAULT_AUTOPILOT_WATCHLIST],
      };
    }
    return {
      protocol: 'kriya',
      protocolLabel: 'Kriya Auto-Compound Vault',
      kind: 'yield_vault',
      pairOrAsset: 'USDC',
      apyPct: 11.4,
      apySource: 'canonical_catalog',
      dailyTargetUsd: 10,
      allocatedUsd: session.initial_deposit_usd,
      lastYieldTickAtMs: Date.parse(session.created_at) || this.nowMs(),
      watchlist: [...DEFAULT_AUTOPILOT_WATCHLIST],
    };
  }

  private extractTradeMeta(row: AutopilotPositionRow): TradePositionMeta {
    const parsed = parseJsonMeta<TradePositionMeta>(row.exit_reason);
    if (parsed && Number.isFinite(parsed.allocatedUsd)) {
      return parsed;
    }
    return {
      allocatedUsd: 25,
      quantity: row.entry_price_usd > 0 ? roundNum(25 / row.entry_price_usd, 6) : 0,
      takeProfitUsd: roundNum(row.entry_price_usd * 1.015, 6),
      netTargetPct: 1.15,
      roundTripFeePct: DEFAULT_ROUND_TRIP_FEE_PCT,
      profitLockArmed: false,
      lastSpotUsd: row.high_water_mark_usd || row.entry_price_usd,
      unrealizedPnlUsd: 0,
    };
  }

  /**
   * Fast-loop tick:
   * 1. Accrues continuous Safe Harbor yield up to `nowMs`.
   * 2. Evaluates all OPEN directional positions against live spot prices using `RiskDaemonService`.
   * 3. Closes hit TP / profit-lock / trailing stop / hard stop / stagnation positions and sweeps capital + P&L back to Safe Harbor.
   * 4. Checks 24h drawdown circuit breaker.
   */
  private async accrueSafeHarborAndEvaluateRisk(
    session: AutopilotSessionRow,
    freshPrices: boolean
  ): Promise<{
    safeHarborRow: AutopilotPositionRow | undefined;
    safeHarborMeta: SafeHarborMeta;
    currentEquityUsd: number;
  }> {
    const nowMs = this.nowMs();
    const positions = await this.store.listPositions(session.id);
    const shRow = positions.find((p) => p.cartridge_id === 'safe_harbor_yield');
    let safeHarborMeta = this.extractSafeHarborMeta(shRow, session);
    let safeHarborRow = shRow;
    let totalAccruedYield = Number(shRow?.realized_pnl_usd || 0);

    // 1. Accrue Safe Harbor Yield on currently parked liquidity
    if (shRow && shRow.status === 'OPEN') {
      const elapsedMs = Math.max(0, nowMs - safeHarborMeta.lastYieldTickAtMs);
      const deltaYield = computeAccruedSafeHarborYieldUsd({
        principalUsd: safeHarborMeta.allocatedUsd,
        apyPct: safeHarborMeta.apyPct,
        elapsedMs,
      });
      if (deltaYield > 0 || elapsedMs >= 15_000) {
        totalAccruedYield = roundNum(totalAccruedYield + deltaYield, 6);
        safeHarborMeta = {
          ...safeHarborMeta,
          allocatedUsd: roundNum(safeHarborMeta.allocatedUsd + deltaYield, 6),
          lastYieldTickAtMs: nowMs,
        };
        safeHarborRow = await this.store.updatePosition(shRow.id, {
          entry_price_usd: safeHarborMeta.allocatedUsd,
          realized_pnl_usd: totalAccruedYield,
          exit_reason: JSON.stringify(safeHarborMeta),
        });
      }
    }

    // 2. Fast-loop RiskDaemon evaluation for all OPEN directional trades
    const openTrades = positions.filter(
      (p) => p.cartridge_id !== 'safe_harbor_yield' && p.status === 'OPEN'
    );

    let returnedToSafeHarborUsd = 0;
    let openEquityUsd = 0;

    if (openTrades.length > 0) {
      const symbols = openTrades.map((p) => p.coin_type.toUpperCase());
      const prices = await this.fetchSpotPrices(symbols, freshPrices);

      for (const pos of openTrades) {
        const meta = this.extractTradeMeta(pos);
        const sym = pos.coin_type.toUpperCase();
        const livePrice = prices[sym] || meta.lastSpotUsd || pos.entry_price_usd;
        const evalRes = evaluatePositionRiskTick({
          position: pos,
          meta,
          livePriceUsd: livePrice,
          nowMs,
        });

        const nextMeta: TradePositionMeta = {
          ...meta,
          profitLockArmed: evalRes.profitLockArmed,
          lastSpotUsd: evalRes.livePriceUsd,
          unrealizedPnlUsd: evalRes.unrealizedPnlUsd,
        };

        if (
          evalRes.action === 'CLOSE_TAKE_PROFIT' ||
          evalRes.action === 'CLOSE_TRAILING_PROFIT_LOCK' ||
          evalRes.action === 'CLOSE_TRAILING_STOP' ||
          evalRes.action === 'CLOSE_HARD_STOP' ||
          evalRes.action === 'CLOSE_STAGNATION_TIMEOUT'
        ) {
          const pnl = evalRes.realizedPnlUsd ?? evalRes.unrealizedPnlUsd;
          const proceedsUsd = Math.max(0, roundNum(meta.allocatedUsd + pnl, 6));
          returnedToSafeHarborUsd += proceedsUsd;
          await this.store.updatePosition(pos.id, {
            status: 'CLOSED',
            high_water_mark_usd: evalRes.nextHighWaterMarkUsd,
            trailing_stop_usd: evalRes.nextTrailingStopUsd,
            realized_pnl_usd: roundNum(pnl, 6),
            exit_reason: encodeReasonWithMeta(evalRes.reason, {
              ...nextMeta,
              exitNote: evalRes.action,
            }),
          });
        } else {
          openEquityUsd += Math.max(0, meta.allocatedUsd + evalRes.unrealizedPnlUsd);
          if (
            evalRes.action === 'UPDATE_TRAILING_STOP' ||
            Math.abs(evalRes.livePriceUsd - meta.lastSpotUsd) > 1e-8
          ) {
            await this.store.updatePosition(pos.id, {
              high_water_mark_usd: evalRes.nextHighWaterMarkUsd,
              trailing_stop_usd: evalRes.nextTrailingStopUsd,
              exit_reason: JSON.stringify(nextMeta),
            });
          }
        }
      }
    }

    // Sweep any closed trade proceeds right back into Safe Harbor yield pool
    if (returnedToSafeHarborUsd > 0 && safeHarborRow && safeHarborRow.status === 'OPEN') {
      safeHarborMeta = {
        ...safeHarborMeta,
        allocatedUsd: roundNum(safeHarborMeta.allocatedUsd + returnedToSafeHarborUsd, 6),
        lastYieldTickAtMs: nowMs,
      };
      safeHarborRow = await this.store.updatePosition(safeHarborRow.id, {
        entry_price_usd: safeHarborMeta.allocatedUsd,
        exit_reason: JSON.stringify(safeHarborMeta),
      });
    }

    const currentEquityUsd = roundNum(safeHarborMeta.allocatedUsd + openEquityUsd, 6);

    // 3. Update session High-Water Equity OR enforce 24h Drawdown Circuit Breaker
    if (currentEquityUsd > session.high_water_equity_usd) {
      await this.store.updateSession(session.id, {
        high_water_equity_usd: currentEquityUsd,
      });
    } else if (session.status === 'ACTIVE') {
      const dd = evaluateSessionDrawdown(session, currentEquityUsd);
      if (dd.breached) {
        await this.closeAllDirectionalPositionsToSafeHarbor(session, dd.reason);
        await this.store.updateSession(session.id, { status: 'COOLDOWN_24H' });
        await this.store.insertAllocation({
          sessionId: session.id,
          regime: 'HIGH_VOL_DEFENSIVE',
          confidence: 1.0,
          safeHarborPct: 100,
          spotMomentumPct: 0,
          rangeGridPct: 0,
          reasoningSummary: dd.reason,
          simulatedOnly: session.paper_trade,
        });
      }
    }

    return { safeHarborRow, safeHarborMeta, currentEquityUsd };
  }

  /**
   * Slow-loop CIO + Positive Micro-Margin Scan Cycle:
   * 1. Runs Fast Risk Watchdog + Safe Harbor yield accrual first.
   * 2. Refreshes live Safe Harbor APY.
   * 3. Scans watchlist for clean positive net-after-fee micro-margin setups.
   * 4. Runs `computeCioAllocationPlan` (confidence < 0.70 -> 100% Safe Harbor).
   * 5. Rotates only a risk-capped slice out of Safe Harbor into qualifying setups; leaves the rest earning yield.
   */
  private async executeScanCycleUnlocked(
    session: AutopilotSessionRow,
    fresh: boolean
  ): Promise<void> {
    const { safeHarborRow, safeHarborMeta, currentEquityUsd } =
      await this.accrueSafeHarborAndEvaluateRisk(session, fresh);

    const latestSession = (await this.store.getSessionById(session.id)) || session;
    if (latestSession.status !== 'ACTIVE') return;

    // Refresh live APY if available
    const venues = await this.listVenues(fresh);
    const liveVenue = selectSafeHarborVenue(venues, {
      riskTier: latestSession.risk_tier,
      preferredProtocol: safeHarborMeta.protocol,
    });
    let nextSafeHarborMeta: SafeHarborMeta = {
      ...safeHarborMeta,
      apyPct: liveVenue.apyPct,
      apySource: liveVenue.source,
      protocolLabel: liveVenue.protocolLabel,
    };

    const maxActivePct =
      latestSession.risk_tier === 'CONSERVATIVE'
        ? 25
        : latestSession.risk_tier === 'AGGRESSIVE'
          ? 70
          : 50;
    const perPositionCapUsd = roundNum(
      currentEquityUsd * Math.min(0.35, maxActivePct / 100),
      2
    );

    const watchlist = await this.scanWatchlist({
      watchlist: nextSafeHarborMeta.watchlist,
      riskTier: latestSession.risk_tier,
      activeSliceUsd: Math.max(10, perPositionCapUsd),
      fresh,
    });
    this.lastWatchlistBySession.set(latestSession.id, watchlist);

    const cio = computeCioAllocationPlan({
      watchlist,
      riskTier: latestSession.risk_tier,
      safeHarborProtocolLabel: nextSafeHarborMeta.protocolLabel,
      safeHarborApyPct: nextSafeHarborMeta.apyPct,
    });

    await this.store.insertAllocation({
      sessionId: latestSession.id,
      regime: cio.regime,
      confidence: cio.confidence,
      safeHarborPct: cio.safeHarborPct,
      spotMomentumPct: cio.spotMomentumPct,
      rangeGridPct: cio.rangeGridPct,
      reasoningSummary: cio.reasoningSummary,
      simulatedOnly: latestSession.paper_trade,
    });

    // If CIO forces 100% Safe Harbor (e.g. news shock or HIGH_VOL_DEFENSIVE), keep idle funds in Safe Harbor
    // and only open new trades when CIO approves active allocation.
    const allPositions = await this.store.listPositions(latestSession.id);
    const openTrades = allPositions.filter(
      (p) => p.cartridge_id !== 'safe_harbor_yield' && p.status === 'OPEN'
    );
    const openSymbols = new Set(openTrades.map((p) => p.coin_type.toUpperCase()));
    const currentlyDeployedUsd = openTrades.reduce(
      (acc, p) => acc + this.extractTradeMeta(p).allocatedUsd,
      0
    );

    const targetActiveUsd = roundNum(currentEquityUsd * ((100 - cio.safeHarborPct) / 100), 2);
    let availableActiveBudgetUsd = Math.max(0, roundNum(targetActiveUsd - currentlyDeployedUsd, 2));
    const maxOpenPositions = latestSession.risk_tier === 'CONSERVATIVE' ? 1 : 2;

    if (!cio.forcedSafeHarbor && openTrades.length < maxOpenPositions && availableActiveBudgetUsd >= 5) {
      const picks = watchlist.filter(
        (w) =>
          w.qualifiesForMicroMargin &&
          cio.selectedSymbols.includes(w.symbol) &&
          !openSymbols.has(w.symbol)
      );

      for (const pick of picks) {
        if (openSymbols.size >= maxOpenPositions || availableActiveBudgetUsd < 5) break;
        const sliceUsd = roundNum(
          Math.min(
            availableActiveBudgetUsd,
            perPositionCapUsd,
            Math.max(0, nextSafeHarborMeta.allocatedUsd - currentEquityUsd * 0.25)
          ),
          2
        );
        if (sliceUsd < 5 || pick.spotPriceUsd <= 0) continue;

        const trailBps = TRAILING_STOP_BPS_BY_TIER[latestSession.risk_tier];
        const stagnationMs =
          this.nowMs() + STAGNATION_HOURS_BY_TIER[latestSession.risk_tier] * 3600_000;
        const tradeMeta: TradePositionMeta = {
          allocatedUsd: sliceUsd,
          quantity: roundNum(sliceUsd / pick.spotPriceUsd, 6),
          takeProfitUsd: pick.suggestedTakeProfitUsd,
          netTargetPct: pick.netEdgeAfterFeesPct,
          roundTripFeePct: pick.roundTripFeePct,
          profitLockArmed: false,
          lastSpotUsd: pick.spotPriceUsd,
          unrealizedPnlUsd: 0,
          entryReason: pick.reason,
        };

        await this.store.insertPosition({
          sessionId: latestSession.id,
          cartridgeId: cio.regime === 'RANGING' ? 'range_grid_dca' : 'micro_margin_spot',
          coinType: pick.symbol,
          entryPriceUsd: pick.spotPriceUsd,
          highWaterMarkUsd: pick.spotPriceUsd,
          trailingStopUsd: pick.suggestedStopLossUsd,
          hardStopUsd: pick.suggestedStopLossUsd,
          trailingStopBps: trailBps,
          stagnationDeadline: new Date(stagnationMs).toISOString(),
          status: 'OPEN',
          exitReason: JSON.stringify(tradeMeta),
          realizedPnlUsd: null,
        });

        nextSafeHarborMeta = {
          ...nextSafeHarborMeta,
          allocatedUsd: roundNum(Math.max(0, nextSafeHarborMeta.allocatedUsd - sliceUsd), 6),
          lastYieldTickAtMs: this.nowMs(),
        };
        availableActiveBudgetUsd = roundNum(availableActiveBudgetUsd - sliceUsd, 2);
        openSymbols.add(pick.symbol);
      }
    }

    if (safeHarborRow && safeHarborRow.status === 'OPEN') {
      await this.store.updatePosition(safeHarborRow.id, {
        entry_price_usd: nextSafeHarborMeta.allocatedUsd,
        high_water_mark_usd: nextSafeHarborMeta.apyPct,
        exit_reason: JSON.stringify(nextSafeHarborMeta),
      });
    }
  }

  private async closeAllDirectionalPositionsToSafeHarbor(
    session: AutopilotSessionRow,
    reason: string
  ): Promise<void> {
    const positions = await this.store.listPositions(session.id);
    const shRow = positions.find((p) => p.cartridge_id === 'safe_harbor_yield');
    const openTrades = positions.filter(
      (p) => p.cartridge_id !== 'safe_harbor_yield' && p.status === 'OPEN'
    );
    if (openTrades.length === 0) return;

    const prices = await this.fetchSpotPrices(
      openTrades.map((p) => p.coin_type.toUpperCase()),
      true
    );

    let returnedUsd = 0;
    for (const pos of openTrades) {
      const meta = this.extractTradeMeta(pos);
      const livePx = prices[pos.coin_type.toUpperCase()] || meta.lastSpotUsd || pos.entry_price_usd;
      const grossPct = ((livePx - pos.entry_price_usd) / Math.max(1e-9, pos.entry_price_usd)) * 100;
      const netPct = grossPct - (meta.roundTripFeePct ?? DEFAULT_ROUND_TRIP_FEE_PCT);
      const realizedPnlUsd = roundNum(meta.allocatedUsd * (netPct / 100), 6);
      returnedUsd += Math.max(0, roundNum(meta.allocatedUsd + realizedPnlUsd, 6));

      await this.store.updatePosition(pos.id, {
        status: 'CLOSED',
        realized_pnl_usd: realizedPnlUsd,
        exit_reason: encodeReasonWithMeta(reason, {
          ...meta,
          lastSpotUsd: livePx,
          unrealizedPnlUsd: realizedPnlUsd,
        }),
      });
    }

    if (shRow && shRow.status === 'OPEN' && returnedUsd > 0) {
      const meta = this.extractSafeHarborMeta(shRow, session);
      const nextMeta: SafeHarborMeta = {
        ...meta,
        allocatedUsd: roundNum(meta.allocatedUsd + returnedUsd, 6),
        lastYieldTickAtMs: this.nowMs(),
      };
      await this.store.updatePosition(shRow.id, {
        entry_price_usd: nextMeta.allocatedUsd,
        exit_reason: JSON.stringify(nextMeta),
      });
    }
  }

  private async buildCockpitSnapshot(
    session: AutopilotSessionRow,
    opts: { refreshWatchlist: boolean }
  ): Promise<AutopilotCockpitSnapshot> {
    const [positions, allocations, venues] = await Promise.all([
      this.store.listPositions(session.id),
      this.store.listAllocations(session.id, 8),
      this.listVenues(false),
    ]);

    const shRow = positions.find((p) => p.cartridge_id === 'safe_harbor_yield');
    const shMeta = this.extractSafeHarborMeta(shRow, session);
    const accruedYieldUsd = roundNum(Number(shRow?.realized_pnl_usd || 0), 6);

    const directionalRows = positions.filter((p) => p.cartridge_id !== 'safe_harbor_yield');
    const openRows = directionalRows.filter((p) => p.status === 'OPEN');
    const closedRows = directionalRows.filter((p) => p.status === 'CLOSED');

    const mapPosView = (row: AutopilotPositionRow): AutopilotPositionView => {
      const meta = this.extractTradeMeta(row);
      const curPx = meta.lastSpotUsd || row.entry_price_usd;
      const unrealUsd =
        row.status === 'CLOSED'
          ? Number(row.realized_pnl_usd || 0)
          : Number(meta.unrealizedPnlUsd || 0);
      const unrealPct =
        meta.allocatedUsd > 0 ? roundNum((unrealUsd / meta.allocatedUsd) * 100, 2) : 0;
      return {
        id: row.id,
        cartridgeId: row.cartridge_id,
        symbol: row.coin_type,
        status: row.status,
        allocatedUsd: roundNum(meta.allocatedUsd, 2),
        quantity: roundNum(meta.quantity, 6),
        entryPriceUsd: row.entry_price_usd,
        currentPriceUsd: curPx,
        highWaterMarkUsd: row.high_water_mark_usd,
        takeProfitUsd: meta.takeProfitUsd,
        trailingStopUsd: row.trailing_stop_usd,
        hardStopUsd: row.hard_stop_usd,
        trailingStopBps: row.trailing_stop_bps,
        profitLockArmed: Boolean(meta.profitLockArmed),
        unrealizedPnlUsd: roundNum(unrealUsd, 4),
        unrealizedPnlPct: unrealPct,
        realizedPnlUsd:
          row.realized_pnl_usd === null ? null : roundNum(Number(row.realized_pnl_usd), 4),
        stagnationDeadline: row.stagnation_deadline,
        exitReason: stripJsonSuffix(row.exit_reason),
        openedAt: row.created_at,
        updatedAt: row.updated_at,
      };
    };

    const openPositions = openRows.map(mapPosView);
    const recentClosedPositions = closedRows.slice(0, 8).map(mapPosView);

    const realizedTradePnlUsd = roundNum(
      closedRows.reduce((acc, r) => acc + Number(r.realized_pnl_usd || 0), 0),
      6
    );
    const unrealizedTradePnlUsd = roundNum(
      openPositions.reduce((acc, p) => acc + p.unrealizedPnlUsd, 0),
      6
    );
    const activeAllocatedUsd = roundNum(
      openPositions.reduce((acc, p) => acc + p.allocatedUsd, 0),
      2
    );
    const safeHarborAllocatedUsd = roundNum(shMeta.allocatedUsd, 4);
    const currentEquityUsd = roundNum(
      safeHarborAllocatedUsd + activeAllocatedUsd + unrealizedTradePnlUsd,
      4
    );
    const totalPnlUsd = roundNum(currentEquityUsd - session.initial_deposit_usd, 4);
    const totalPnlPct =
      session.initial_deposit_usd > 0
        ? roundNum((totalPnlUsd / session.initial_deposit_usd) * 100, 3)
        : 0;

    const actualSafeHarborPct =
      currentEquityUsd > 0
        ? Math.max(0, Math.min(100, Math.round((safeHarborAllocatedUsd / currentEquityUsd) * 100)))
        : 100;

    let watchlist = this.lastWatchlistBySession.get(session.id) || [];
    if (opts.refreshWatchlist || watchlist.length === 0) {
      const sliceEst = Math.max(10, roundNum(currentEquityUsd * 0.3, 2));
      watchlist = await this.scanWatchlist({
        watchlist: shMeta.watchlist,
        riskTier: session.risk_tier,
        activeSliceUsd: sliceEst,
        fresh: opts.refreshWatchlist,
      }).catch(() => []);
      if (watchlist.length > 0) {
        this.lastWatchlistBySession.set(session.id, watchlist);
      }
    }

    const latestAlloc: AutopilotAllocationRow | undefined = allocations[0];
    const projectedShYield = computeProjectedYieldUsd(
      safeHarborAllocatedUsd > 0 ? safeHarborAllocatedUsd : session.initial_deposit_usd,
      shMeta.apyPct
    );
    const realism = computeDailyGoalRealism({
      capitalUsd: session.initial_deposit_usd,
      dailyTargetUsd: shMeta.dailyTargetUsd,
      projectedPassiveDailyUsd: computeProjectedYieldUsd(session.initial_deposit_usd, shMeta.apyPct).dailyUsd,
      safeHarborLabel: shMeta.protocolLabel,
      safeHarborApyPct: shMeta.apyPct,
    });

    const recentEvents: AutopilotCockpitSnapshot['recentEvents'] = [];
    for (const a of allocations.slice(0, 4)) {
      recentEvents.push({
        timestamp: a.created_at,
        type: 'allocation',
        summary: a.reasoning_summary,
      });
    }
    for (const c of recentClosedPositions.slice(0, 4)) {
      const pnl = c.realizedPnlUsd ?? 0;
      recentEvents.push({
        timestamp: c.updatedAt,
        type: 'trade_close',
        summary: `Closed ${c.symbol} (${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)}): ${c.exitReason || 'Settled back to Safe Harbor'}`,
      });
    }
    recentEvents.sort((a, b) => b.timestamp.localeCompare(a.timestamp));

    const modeMap: Record<AutopilotSessionRow['status'], AutopilotCockpitSnapshot['mode']> = {
      ACTIVE: 'active',
      PAUSED_IN_YIELD: 'paused_in_yield',
      COOLDOWN_24H: 'cooldown_24h',
      RECALLED: 'recalled',
    };

    return {
      kind: 'autopilot_cockpit',
      mode: modeMap[session.status],
      paperTrade: session.paper_trade,
      network: getActiveSuiNetwork(),
      sessionId: session.id,
      sessionVaultId: session.session_vault_id,
      parentIdentityId: session.parent_identity_id,
      riskTier: session.risk_tier,
      initialDepositUsd: roundNum(session.initial_deposit_usd, 2),
      currentEquityUsd,
      highWaterEquityUsd: roundNum(Math.max(session.high_water_equity_usd, currentEquityUsd), 4),
      totalPnlUsd,
      totalPnlPct,
      accruedYieldUsd,
      realizedTradePnlUsd: roundNum(realizedTradePnlUsd, 4),
      unrealizedTradePnlUsd: roundNum(unrealizedTradePnlUsd, 4),
      dailyTargetUsd: shMeta.dailyTargetUsd,
      requiredDailyPct: realism.requiredDailyPct,
      dailyGoalRealismStatus: realism.realismStatus,
      dailyGoalRealismNote: realism.realismNote,
      safeHarbor: {
        protocol: shMeta.protocol,
        protocolLabel: shMeta.protocolLabel,
        kind: shMeta.kind,
        pairOrAsset: shMeta.pairOrAsset,
        apyPct: shMeta.apyPct,
        apySource: shMeta.apySource,
        allocatedUsd: roundNum(safeHarborAllocatedUsd, 4),
        allocationPct: actualSafeHarborPct,
        projectedDailyYieldUsd: projectedShYield.dailyUsd,
        projectedMonthlyYieldUsd: projectedShYield.monthlyUsd,
        accruedYieldUsd,
      },
      availableSafeHarborVenues: venues.slice(0, 6),
      activeTrading: {
        allocatedUsd: activeAllocatedUsd,
        allocationPct: 100 - actualSafeHarborPct,
        openPositionsCount: openPositions.length,
        closedTradesCount: closedRows.length,
        winningTradesCount: closedRows.filter((r) => Number(r.realized_pnl_usd || 0) > 0).length,
        microMarginMinNetPct: MICRO_MARGIN_MIN_NET_PCT_BY_TIER[session.risk_tier],
        roundTripFeePct: DEFAULT_ROUND_TRIP_FEE_PCT,
        maxDailyDrawdownPct: session.max_daily_drawdown_bps / 100,
      },
      cioDecision: {
        regime: latestAlloc?.regime || 'RANGING',
        confidence: latestAlloc?.confidence ?? 0.55,
        safeHarborPct: latestAlloc?.safe_harbor_pct ?? 100,
        spotMomentumPct: latestAlloc?.spot_momentum_pct ?? 0,
        rangeGridPct: latestAlloc?.range_grid_pct ?? 0,
        reasoningSummary:
          latestAlloc?.reasoning_summary ||
          `Parked in ${shMeta.protocolLabel} (${shMeta.apyPct}% APY) while continuously scanning for clean net-positive setups.`,
        updatedAt: latestAlloc?.created_at || session.updated_at,
      },
      openPositions,
      recentClosedPositions,
      watchlist,
      recentEvents: recentEvents.slice(0, 6),
      expiresAt: session.expires_at,
      lastScanAt: latestAlloc?.created_at || new Date(this.nowMs()).toISOString(),
      disclaimer:
        'Shadow/Paper Autopilot mode tracks live Sui prices, GBDT signals, news shields, and real yield APYs in Supabase. Ready for 1-sign on-chain TradingSessionVault execution when Mainnet venues are enabled.',
    };
  }
}

export const autopilotServiceSingleton = AutopilotService.createWithDeps({
  disableBackgroundTimers: true,
});
