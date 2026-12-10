import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { z } from 'zod';
import { mapA2UIActionToMcpTool } from '../a2ui/a2ui-action.executor.js';
import { buildAutopilotCockpitA2UISurface } from '../a2ui/a2ui-surfaces.builder.js';
import { sanitizeA2UIActionEnvelope, validateA2UISurface } from '../a2ui/a2ui.types.js';
import {
  classifyTurnDomains,
  selectScopedToolsForTurn,
} from '../agent/context-engine.js';
import type { AuthUser } from '../auth/user-context.js';
import {
  inferDailyTargetUsdFromQuestion,
  inferUserBudgetUsdFromQuestion,
} from '../market-research/novice-trade-guard.js';
import { MCP_TOOLS } from '../mcp/tools/index.js';
import { AutopilotService } from './autopilot.service.js';
import { createInMemoryAutopilotStore } from './autopilot.store.js';
import type { SafeHarborVenueQuote, WatchlistAssetEvaluation } from './autopilot.types.js';
import { CIO_CONFIDENCE_THRESHOLD, computeCioAllocationPlan } from './cio-allocator.service.js';
import { evaluatePositionRiskTick, evaluateSessionDrawdown } from './risk-daemon.service.js';
import { computeAccruedSafeHarborYieldUsd, selectSafeHarborVenue } from './safe-harbor-yield.service.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const ALICE: AuthUser = {
  address: '0x1111111111111111111111111111111111111111111111111111111111111111',
  gmail: 'alice@iwallet.sui',
  sub: 'sub-alice',
  kind: 'user',
  method: 'google',
  agentId: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  agentName: 'alice',
};

const BOB: AuthUser = {
  address: '0x2222222222222222222222222222222222222222222222222222222222222222',
  gmail: 'bob@iwallet.sui',
  sub: 'sub-bob',
  kind: 'user',
  method: 'google',
  agentId: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  agentName: 'bob',
};

const MOCK_VENUES: SafeHarborVenueQuote[] = [
  {
    id: 'kriya-usdc-vault',
    protocol: 'kriya',
    protocolLabel: 'Kriya Auto-Compound Vault',
    kind: 'yield_vault',
    pairOrAsset: 'USDC',
    apyPct: 12.0,
    tvlUsd: 15_000_000,
    riskTier: 'low',
    receiptToken: 'kUSDC',
    source: 'defillama_live',
  },
  {
    id: 'steamm-sui-usdc',
    protocol: 'steamm',
    protocolLabel: 'STEAMM (Suilend Dual-Yield AMM)',
    kind: 'yield_vault',
    pairOrAsset: 'SUI / USDC',
    apyPct: 18.6,
    tvlUsd: 42_000_000,
    riskTier: 'medium',
    receiptToken: 'bSUI-bUSDC LP',
    source: 'defillama_live',
  },
];

function makeWatchlistAsset(
  overrides: Partial<WatchlistAssetEvaluation> = {}
): WatchlistAssetEvaluation {
  return {
    symbol: 'SUI',
    spotPriceUsd: 2.0,
    change24hPct: 2.4,
    rsi14: 54,
    ema20: 1.98,
    ema50: 1.92,
    atrPct: 2.1,
    efficiencyRatio14: 0.42,
    liquidityUsd: 4_500_000,
    newsShock: false,
    newsShockReason: null,
    newsSentimentScore: 0.3,
    newsSentimentLabel: 'BULLISH',
    mlRegime: 'TREND_UP',
    mlPredictedP50Pct: 1.2,
    mlPredictedP85Pct: 3.0,
    grossUpsidePct: 1.85,
    roundTripFeePct: 0.35,
    netEdgeAfterFeesPct: 1.5,
    stopLossPct: 2.0,
    netRiskRewardRatio: 0.64,
    suggestedEntryUsd: 2.0,
    suggestedTakeProfitUsd: 2.037,
    suggestedStopLossUsd: 1.96,
    expectedProfitOnSliceUsd: 0.75,
    qualifiesForMicroMargin: true,
    verdict: 'QUALIFIES_MICRO_MARGIN',
    reason: 'Clean positive net edge (+1.50% after fees)',
    confidenceScore: 76,
    ...overrides,
  };
}

function buildFullOpenAITools() {
  return MCP_TOOLS.map((t) => ({
    type: 'function' as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: z.toJSONSchema(z.object(t.schema)) as Record<string, unknown>,
    },
  }));
}

describe('iWallet Autopilot Milestone 2 & 3 — Stake, Safe Harbor Yield & Positive Micro-Margin Monitor', () => {
  it('routes typo/casual capital-and-daily-goal prompts ("i have $200 make in $10 daily") to yield_autopilot and parses capital + target accurately', () => {
    const prompt = 'i have $200 make in $10 daily';
    const domains = classifyTurnDomains(prompt);
    assert.ok(domains.has('yield_autopilot'), 'Expected yield_autopilot domain to match');
    assert.ok(domains.has('market_forecast'), 'Expected market_forecast domain to match');

    assert.equal(inferUserBudgetUsdFromQuestion(prompt), 200);
    assert.equal(inferDailyTargetUsdFromQuestion(prompt, 10), 10);

    const scoped = selectScopedToolsForTurn(buildFullOpenAITools(), domains).map(
      (t: any) => t.function.name
    );
    assert.ok(scoped.includes('get_autopilot_status'));
    assert.ok(scoped.includes('start_autopilot_session'));
    assert.ok(scoped.includes('pause_autopilot_to_yield'));
    assert.ok(scoped.includes('recall_autopilot_session'));
    assert.ok(scoped.includes('list_yield_opportunities'));
  });

  it('enforces Law 1 in CioAllocator: confidence < 0.70, news shock, or zero positive-margin setups force 100% Safe Harbor Yield', () => {
    const shockPlan = computeCioAllocationPlan({
      watchlist: [makeWatchlistAsset({ newsShock: true, qualifiesForMicroMargin: false })],
      riskTier: 'MODERATE',
      safeHarborProtocolLabel: 'Kriya Auto-Compound Vault',
      safeHarborApyPct: 12.0,
    });
    assert.equal(shockPlan.safeHarborPct, 100);
    assert.equal(shockPlan.spotMomentumPct, 0);
    assert.equal(shockPlan.rangeGridPct, 0);
    assert.equal(shockPlan.forcedSafeHarbor, true);
    assert.ok(shockPlan.confidence < CIO_CONFIDENCE_THRESHOLD);

    const noEdgePlan = computeCioAllocationPlan({
      watchlist: [
        makeWatchlistAsset({
          mlRegime: 'CHOP_RANGE',
          netEdgeAfterFeesPct: 0.1,
          qualifiesForMicroMargin: false,
        }),
      ],
      riskTier: 'AGGRESSIVE',
      safeHarborProtocolLabel: 'STEAMM',
      safeHarborApyPct: 18.6,
    });
    assert.equal(noEdgePlan.safeHarborPct, 100);
    assert.equal(noEdgePlan.forcedSafeHarbor, true);

    const cleanTrendPlan = computeCioAllocationPlan({
      watchlist: [
        makeWatchlistAsset({ symbol: 'SUI', netEdgeAfterFeesPct: 1.5, confidenceScore: 80 }),
        makeWatchlistAsset({ symbol: 'DEEP', netEdgeAfterFeesPct: 1.1, confidenceScore: 76 }),
      ],
      riskTier: 'CONSERVATIVE',
      safeHarborProtocolLabel: 'Kriya Auto-Compound Vault',
      safeHarborApyPct: 12.0,
    });
    assert.equal(cleanTrendPlan.forcedSafeHarbor, false);
    assert.ok(cleanTrendPlan.confidence >= CIO_CONFIDENCE_THRESHOLD);
    assert.ok(cleanTrendPlan.safeHarborPct >= 75, 'Conservative tier must keep >=75% in Safe Harbor');
    assert.equal(
      cleanTrendPlan.safeHarborPct + cleanTrendPlan.spotMomentumPct + cleanTrendPlan.rangeGridPct,
      100
    );
  });

  it('evaluates Fast-Loop RiskDaemon: micro-margin profit-lock ratchet, take-profit, hard stop, stagnation, and 24h drawdown breaker', () => {
    const basePos = {
      entry_price_usd: 2.0,
      high_water_mark_usd: 2.0,
      trailing_stop_usd: 1.96,
      hard_stop_usd: 1.96,
      trailing_stop_bps: 120,
      stagnation_deadline: new Date(Date.now() + 6 * 3600_000).toISOString(),
    };
    const baseMeta = {
      allocatedUsd: 50,
      quantity: 25,
      takeProfitUsd: 2.05,
      netTargetPct: 2.15,
      roundTripFeePct: 0.35,
      profitLockArmed: false,
      lastSpotUsd: 2.0,
      unrealizedPnlUsd: 0,
    };

    // 1. Price rises +1.0% (+0.65% net after 0.35% fees) -> arms Micro-Margin Profit Lock strictly above entry+fees!
    const inProfit = evaluatePositionRiskTick({
      position: basePos,
      meta: baseMeta,
      livePriceUsd: 2.02,
    });
    assert.equal(inProfit.action, 'UPDATE_TRAILING_STOP');
    assert.equal(inProfit.profitLockArmed, true);
    assert.ok(inProfit.nextTrailingStopUsd > 2.008, 'Profit-lock stop must sit strictly above breakeven + fees');
    assert.ok(inProfit.unrealizedPnlUsd > 0.3, 'Expected positive cent-level unrealized profit');

    // 2. Price pulls back to profit-lock stop -> closes GREEN and locks positive micro-margin!
    const lockedOut = evaluatePositionRiskTick({
      position: {
        ...basePos,
        high_water_mark_usd: inProfit.nextHighWaterMarkUsd,
        trailing_stop_usd: inProfit.nextTrailingStopUsd,
      },
      meta: { ...baseMeta, profitLockArmed: true },
      livePriceUsd: inProfit.nextTrailingStopUsd - 0.0005,
    });
    assert.equal(lockedOut.action, 'CLOSE_TRAILING_PROFIT_LOCK');
    assert.ok((lockedOut.realizedPnlUsd ?? 0) > 0, 'Profit-lock exit must bank positive net profit');

    // 3. Take-profit hit -> closes immediately
    const tpHit = evaluatePositionRiskTick({
      position: basePos,
      meta: baseMeta,
      livePriceUsd: 2.055,
    });
    assert.equal(tpHit.action, 'CLOSE_TAKE_PROFIT');
    assert.ok((tpHit.realizedPnlUsd ?? 0) > 1.0);

    // 4. Hard stop breached -> cuts loss cleanly
    const slHit = evaluatePositionRiskTick({
      position: basePos,
      meta: baseMeta,
      livePriceUsd: 1.955,
    });
    assert.equal(slHit.action, 'CLOSE_HARD_STOP');
    assert.ok((slHit.realizedPnlUsd ?? 0) < 0);

    // 5. Stagnation timeout -> closes flat position to return capital to Safe Harbor yield
    const stagnant = evaluatePositionRiskTick({
      position: {
        ...basePos,
        stagnation_deadline: new Date(Date.now() - 10_000).toISOString(),
      },
      meta: baseMeta,
      livePriceUsd: 2.001,
    });
    assert.equal(stagnant.action, 'CLOSE_STAGNATION_TIMEOUT');

    // 6. Session drawdown breaker
    const dd = evaluateSessionDrawdown(
      { high_water_equity_usd: 200, max_daily_drawdown_bps: 500 },
      189
    );
    assert.equal(dd.breached, true);
    assert.ok(dd.drawdownBps >= 500);
  });

  it('runs complete Autopilot lifecycle: Proposal -> Stake $200 -> Safe Harbor Yield Accrual -> Positive Micro-Margin Profit -> Pause to Yield -> Recall + User Isolation', async () => {
    let clockMs = Date.UTC(2026, 11, 10, 12, 0, 0);
    let liveSuiPrice = 2.0;
    let mockWatchlist: WatchlistAssetEvaluation[] = [
      makeWatchlistAsset({ symbol: 'SUI', spotPriceUsd: 2.0, suggestedTakeProfitUsd: 2.04, suggestedStopLossUsd: 1.96 }),
    ];

    const store = createInMemoryAutopilotStore();
    const svc = AutopilotService.createWithDeps({
      store,
      nowFn: () => clockMs,
      disableBackgroundTimers: true,
      listVenuesFn: async () => MOCK_VENUES,
      scanWatchlistFn: async () => mockWatchlist,
      fetchSpotPricesFn: async () => ({ SUI: liveSuiPrice }),
    });

    // 1. Proposal before staking ($200 capital, $10/day goal)
    const proposal = await svc.getCockpitOrProposal(ALICE, {
      proposedCapitalUsd: 200,
      dailyTargetUsd: 10,
      riskTier: 'MODERATE',
    });
    assert.equal(proposal.mode, 'proposal');
    assert.equal(proposal.initialDepositUsd, 200);
    assert.equal(proposal.dailyTargetUsd, 10);
    assert.equal(proposal.dailyGoalRealismStatus, 'UNDERCAPITALIZED_SCALED_DOWN');
    assert.ok(proposal.safeHarbor.apyPct >= 10);
    assert.equal(proposal.watchlist.length, 1);

    // Validate A2UI surface for Proposal
    const proposalSurface = buildAutopilotCockpitA2UISurface(proposal);
    assert.ok(validateA2UISurface(proposalSurface), 'AutopilotCockpit proposal surface must pass A2UI validator');

    // 2. Start Session ($200 staked) -> allocates Safe Harbor + opens SUI micro-margin trade
    const started = await svc.startSession(ALICE, {
      amountUsd: 200,
      dailyTargetUsd: 10,
      riskTier: 'MODERATE',
      safeHarborProtocol: 'kriya',
    });
    assert.equal(started.mode, 'active');
    assert.ok(started.sessionId);
    assert.equal(started.openPositions.length, 1);
    assert.equal(started.openPositions[0]!.symbol, 'SUI');
    assert.ok(started.safeHarbor.allocatedUsd >= 100, 'At least 50% must stay earning Safe Harbor yield');

    // 3. Advance clock 24 hours & SUI hits take-profit ($2.045) -> accrues Safe Harbor yield AND banks positive micro-margin profit back into Safe Harbor!
    clockMs += 24 * 3600_000;
    liveSuiPrice = 2.045;
    mockWatchlist = [makeWatchlistAsset({ symbol: 'SUI', qualifiesForMicroMargin: false, mlRegime: 'CHOP_RANGE' })];

    const afterProfit = await svc.runScanNow(ALICE, started.sessionId!);
    assert.equal(afterProfit.openPositions.length, 0, 'TP trade should close and sweep proceeds to Safe Harbor');
    assert.equal(afterProfit.recentClosedPositions.length, 1);
    assert.ok(afterProfit.accruedYieldUsd > 0.03, `Expected 24h Safe Harbor yield > $0.03, got ${afterProfit.accruedYieldUsd}`);
    assert.ok(afterProfit.realizedTradePnlUsd > 0.5, `Expected positive micro-margin trade gain, got ${afterProfit.realizedTradePnlUsd}`);
    assert.ok(afterProfit.currentEquityUsd > 200.5, `Expected compounded equity > $200.50, got ${afterProfit.currentEquityUsd}`);
    assert.equal(afterProfit.safeHarbor.allocationPct, 100, 'All proceeds must sweep back to 100% Safe Harbor when no setup qualifies');

    // 4. Cross-user isolation: BOB cannot pause or recall ALICE's session
    await assert.rejects(
      () => svc.recallSession(BOB, started.sessionId!),
      /Forbidden/i
    );

    // 5. Pause to 100% Yield -> Resume -> Owner Recall
    const paused = await svc.setPausedToYield(ALICE, { sessionId: started.sessionId!, resume: false });
    assert.equal(paused.mode, 'paused_in_yield');

    const resumed = await svc.setPausedToYield(ALICE, { sessionId: started.sessionId!, resume: true });
    assert.equal(resumed.mode, 'active');

    const recalled = await svc.recallSession(ALICE, started.sessionId!);
    assert.equal(recalled.mode, 'recalled');
    assert.ok(recalled.currentEquityUsd > 200.5);
  });

  it('maps all 5 Autopilot A2UI actions deterministically and preserves Zero-Mutating-REST on AutopilotController', () => {
    const startEnv = sanitizeA2UIActionEnvelope({
      surfaceId: 'surf-1',
      actionName: 'autopilot.start',
      context: { amountUsd: 200, dailyTargetUsd: 10, riskTier: 'MODERATE', safeHarborProtocol: 'kriya' },
    });
    assert.ok(startEnv);
    const mappedStart = mapA2UIActionToMcpTool(startEnv!);
    assert.equal(mappedStart?.toolName, 'start_autopilot_session');
    assert.equal(mappedStart?.toolArgs.amountUsd, 200);
    assert.equal(mappedStart?.toolArgs.safeHarborProtocol, 'kriya');

    for (const [actionName, expectedTool] of [
      ['autopilot.scan_now', 'run_autopilot_scan'],
      ['autopilot.pause_to_yield', 'pause_autopilot_to_yield'],
      ['autopilot.resume', 'pause_autopilot_to_yield'],
      ['autopilot.recall', 'recall_autopilot_session'],
    ] as const) {
      const env = sanitizeA2UIActionEnvelope({
        surfaceId: 'surf-1',
        actionName,
        context: { sessionId: 'sess-123' },
      });
      assert.ok(env);
      const mapped = mapA2UIActionToMcpTool(env!);
      assert.equal(mapped?.toolName, expectedTool);
    }

    // Safe Harbor yield math check (1 year at 12% APY on $200 = $24.00)
    const oneYearYield = computeAccruedSafeHarborYieldUsd({
      principalUsd: 200,
      apyPct: 12,
      elapsedMs: 365.25 * 24 * 3600_000,
    });
    assert.ok(Math.abs(oneYearYield - 24) < 0.001);
    assert.equal(selectSafeHarborVenue(MOCK_VENUES, { riskTier: 'CONSERVATIVE' }).protocol, 'kriya');

    // Architectural Guard: AutopilotController MUST NOT expose @Post / @Patch / @Put / @Delete
    const ctrlSrc = fs.readFileSync(path.resolve(__dirname, './autopilot.controller.ts'), 'utf8');
    assert.equal(/@Post\(|@Patch\(|@Put\(|@Delete\(/i.test(ctrlSrc), false);
  });
});
