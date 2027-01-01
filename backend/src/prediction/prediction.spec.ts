import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  gradePredictionMarket,
  inferCategory,
  predictionIntelServiceSingleton,
  type GradedPredictionMarket,
} from './prediction-intel.service.js';
import {
  calculatePolymarketBetEconomics,
  preparePolymarketBet,
} from './polymarket-bet.service.js';
import { buildReceiptFromStep } from '../agent/receipts.js';
import { sanitizeUserFacingReply } from '../agent/user-error-sanitizer.js';
import { mapA2UIActionToMcpTool } from '../a2ui/a2ui-action.executor.js';
import { sanitizeA2UIActionEnvelope } from '../a2ui/a2ui.types.js';
import {
  buildPredictionMarketBoardA2UISurface,
  buildPerpsTradeBoardA2UISurface,
} from '../a2ui/a2ui-surfaces.builder.js';

describe('PredictionIntel 6-Factor Grading Engine', () => {
  it('grades a deep-liquidity, tight-spread, near-term market as S or A with LOW risk', () => {
    const result = gradePredictionMarket({
      question: 'Will BTC close above $120,000 by Friday?',
      yesProbPct: 42,
      volume24hUsd: 850_000,
      totalVolumeUsd: 4_200_000,
      liquidityUsd: 620_000,
      spreadBps: 40,
      change24hPct: 6.4,
      hoursLeft: 48,
      resolutionSource: 'Binance BTC/USDT 1m close',
      venue: 'polymarket',
    });

    assert.ok(result.grade === 'S' || result.grade === 'A', `Expected S or A, got ${result.grade}`);
    assert.equal(result.riskLevel, 'LOW');
    assert.deepEqual(result.riskFlags, []);
    assert.ok(result.overallScore >= 75);
    assert.equal(result.factors.liquidityDepth, 96);
    assert.equal(result.factors.spreadEfficiency, 96);
    assert.equal(result.kelly.yesPayoutMultiplier, Number((100 / 42).toFixed(2)));
    assert.equal(result.kelly.noPayoutMultiplier, Number((100 / 58).toFixed(2)));
    assert.ok(result.kelly.suggestedHalfKellyPct >= 0.5 && result.kelly.suggestedHalfKellyPct <= 5);
    assert.equal(result.kelly.recommendedMaxStakePct, 5.0);
    assert.ok(result.aiAnalysis.executionChains.includes('sui'));
    assert.ok(result.aiAnalysis.executionChains.includes('stellar'));
  });

  it('flags thin liquidity, wide spread, extreme skew, and long lockup as HIGH risk', () => {
    const result = gradePredictionMarket({
      question: 'Will obscure event happen in 2029?',
      yesProbPct: 97,
      volume24hUsd: 400,
      totalVolumeUsd: 2_500,
      liquidityUsd: 1_800,
      spreadBps: 620,
      change24hPct: 0.1,
      hoursLeft: 24 * 365,
      resolutionSource: null,
      venue: 'polymarket',
    });

    assert.ok(result.grade === 'C' || result.grade === 'D', `Expected C or D, got ${result.grade}`);
    assert.equal(result.riskLevel, 'HIGH');
    assert.ok(result.riskFlags.includes('THIN_LIQUIDITY'));
    assert.ok(result.riskFlags.includes('WIDE_SPREAD'));
    assert.ok(result.riskFlags.includes('EXTREME_ODDS_SKEW'));
    assert.ok(result.riskFlags.includes('LONG_CAPITAL_LOCKUP'));
    assert.equal(result.kelly.recommendedMaxStakePct, 1.5);
  });

  it('computes exact implied payout multipliers and breakevens', () => {
    const result = gradePredictionMarket({
      question: 'Will SUI reach $10 this month?',
      yesProbPct: 25,
      volume24hUsd: 120_000,
      totalVolumeUsd: 600_000,
      liquidityUsd: 180_000,
      spreadBps: 90,
      change24hPct: -3.5,
      hoursLeft: 24 * 10,
      resolutionSource: 'CoinGecko SUI/USD',
      venue: 'sui',
    });

    assert.equal(result.kelly.yesPayoutMultiplier, 4);
    assert.equal(result.kelly.noPayoutMultiplier, 1.33);
    assert.equal(result.kelly.breakevenYesPct, 25);
    assert.equal(result.kelly.breakevenNoPct, 75);
  });
});

describe('Prediction & Perps A2UI Surface Builders', () => {
  it('builds a valid iwallet:PredictionMarketBoard A2UI surface envelope', () => {
    const grading = gradePredictionMarket({
      question: 'Will ETH flip ATH this quarter?',
      yesProbPct: 38,
      volume24hUsd: 300_000,
      totalVolumeUsd: 1_200_000,
      liquidityUsd: 220_000,
      spreadBps: 75,
      change24hPct: 4.2,
      hoursLeft: 24 * 15,
      resolutionSource: 'Coinbase ETH-USD',
      venue: 'polymarket',
    });

    const surface = buildPredictionMarketBoardA2UISurface({
      title: 'Top Graded Prediction Markets',
      subtitle: '6-factor quantitative odds & Kelly analysis',
      markets: [
        {
          id: 'pm-1',
          slug: 'eth-ath-q4',
          venue: 'polymarket',
          chainLabel: 'Polymarket',
          question: 'Will ETH flip ATH this quarter?',
          category: 'Crypto',
          tags: ['Crypto', 'ETH'],
          imageUrl: null,
          url: 'https://polymarket.com/event/eth-ath-q4',
          yesProbabilityPct: 38,
          noProbabilityPct: 62,
          yesPriceCents: 38,
          noPriceCents: 62,
          change24hPct: 4.2,
          volume24hUsd: 300_000,
          totalVolumeUsd: 1_200_000,
          liquidityUsd: 220_000,
          spreadBps: 75,
          endDate: null,
          timeLeftLabel: '15d left',
          resolutionSource: 'Coinbase ETH-USD',
          isMultiOutcome: false,
          outcomes: [],
          grading,
        },
      ],
    });

    assert.equal(surface.version, '1.0');
    assert.equal(surface.kind, 'a2ui_surface');
    assert.ok(surface.surfaceId.startsWith('a2ui-predict-board-'));
    const hasWidget = surface.components.some(
      (c) => c.component === 'iwallet:PredictionMarketBoard'
    );
    assert.equal(hasWidget, true);
  });

  it('builds a valid iwallet:PerpsTradeBoard A2UI surface envelope', () => {
    const surface = buildPerpsTradeBoardA2UISurface({
      title: 'Multi-Chain Perpetuals',
      subtitle: 'Live Sui & Solana funding and RiskGuard tiers',
      markets: [
        {
          id: 'sui-bluefin-SUI-PERP',
          symbol: 'SUI-PERP',
          baseAsset: 'SUI',
          chain: 'sui',
          protocol: 'bluefin_perps',
          protocolLabel: 'Bluefin Perps (Sui)',
          markPriceUsd: 3.45,
          oraclePriceUsd: 3.449,
          change24hPct: 5.2,
          fundingRate1hPct: 0.0012,
          fundingRate8hPct: 0.0096,
          annualizedFundingPct: 10.51,
          fundingBias: 'LONGS_PAY_SHORTS',
          openInterestUsd: 18_500_000,
          volume24hUsd: 42_000_000,
          maxLeverage: 20,
          safeMaxLeverage: 5,
          grade: 'A',
          score: 80,
          riskLevel: 'LOW',
          setupSignal: 'Positive momentum with balanced carry',
        },
      ],
    });

    assert.equal(surface.version, '1.0');
    assert.equal(surface.kind, 'a2ui_surface');
    assert.ok(surface.surfaceId.startsWith('a2ui-perps-board-'));
    const hasWidget = surface.components.some((c) => c.component === 'iwallet:PerpsTradeBoard');
    assert.equal(hasWidget, true);
  });
});

describe('Polymarket Bet Routing, Platform Fee Cut & Context-Driven Bet Charts', () => {
  it('computes exact Polymarket gross stake, platform fee cut, net routed USDC, and max payout', () => {
    const econ = calculatePolymarketBetEconomics({
      stakeUsd: 25,
      priceCents: 55,
      feeBps: 100, // 1.00%
    });
    assert.equal(econ.grossStakeUsd, 25);
    assert.equal(econ.platformFeePct, 1);
    assert.equal(econ.platformFeeUsd, 0.25);
    assert.equal(econ.netStakeUsd, 24.75);
    assert.equal(econ.payoutMultiplier, 1.82);
    assert.equal(econ.estimatedShares, 45);
    assert.equal(econ.maxPayoutUsd, 45);
    assert.equal(econ.estimatedProfitUsd, 20);
  });

  it('prepares a Polymarket bet paid from Sui vault with atomic on-chain platform fee split', async () => {
    const grading = gradePredictionMarket({
      question: 'Heat vs. Thunder',
      yesProbPct: 55,
      volume24hUsd: 420_000,
      totalVolumeUsd: 1_800_000,
      liquidityUsd: 250_000,
      spreadBps: 50,
      change24hPct: 8.5,
      hoursLeft: 24,
      resolutionSource: 'NBA Official Box Score',
      venue: 'polymarket',
    });
    const mockMarket: GradedPredictionMarket = {
      id: 'pm-heat-thunder',
      slug: 'heat-vs-thunder',
      venue: 'polymarket',
      chainLabel: 'Polymarket',
      question: 'Heat vs. Thunder',
      category: 'Sports',
      tags: ['NBA', 'Sports'],
      imageUrl: null,
      url: 'https://polymarket.com/event/heat-vs-thunder',
      yesProbabilityPct: 55,
      noProbabilityPct: 45,
      yesPriceCents: 55,
      noPriceCents: 45,
      change24hPct: 8.5,
      volume24hUsd: 420_000,
      totalVolumeUsd: 1_800_000,
      liquidityUsd: 250_000,
      spreadBps: 50,
      endDate: null,
      timeLeftLabel: '1d left',
      resolutionSource: 'NBA Official Box Score',
      isMultiOutcome: false,
      outcomes: [],
      clobTokenId: 'tok-yes-1',
      noClobTokenId: 'tok-no-1',
      grading,
    };

    const res = await preparePolymarketBet(
      {
        user: {
          address: '0x1111111111111111111111111111111111111111111111111111111111111111',
          gmail: 'bettor@iwallet.sui',
          sub: 'sub-pm-1',
          kind: 'user',
          method: 'google',
          agentId: '0x2222222222222222222222222222222222222222222222222222222222222222',
          agentName: 'bettor',
        },
        marketRef: 'heat-vs-thunder',
        outcome: 'YES',
        amountUsd: 25,
      },
      {
        feeBpsOverride: 100,
        polymarketExecutionAddressOverride: '0x1234567890abcdef1234567890abcdef12345678',
        listMarketsFn: async () => ({ markets: [mockMarket] }),
        getSuiPortfolioFn: async () => ({
          usdc: { balanceHuman: 120 },
          sui: { totalAvailableSui: 5 },
          tokens: [],
        }),
        resolveStellarOwnerFn: async () => null,
        resolveStellarDeviceOwnerFn: async () => null,
        createNearIntentsQuoteFn: async (q) => {
          assert.equal(q.destinationChain, 'pol');
          assert.equal(q.destinationAsset, 'USDC');
          assert.equal(q.amount, '24.75');
          return {
            ok: true,
            dry: false,
            swapId: 'ni-pm-test-1',
            correlationId: 'corr-1',
            depositMode: 'SIMPLE',
            swapType: 'EXACT_OUTPUT',
            originToken: { assetId: 'nep141:sui-usdc', decimals: 6, blockchain: 'sui', symbol: 'USDC', price: 1 },
            destinationToken: { assetId: 'nep141:pol-usdc', decimals: 6, blockchain: 'pol', symbol: 'USDC', price: 1 },
            amountIn: '24750000',
            amountInFormatted: '24.75',
            amountInUsd: '24.75',
            amountOut: '24750000',
            amountOutFormatted: '24.75',
            amountOutUsd: '24.75',
            minAmountOut: '24500000',
            minAmountOutFormatted: '24.5',
            depositAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            depositMemo: null,
            recipientAddress: q.recipient,
            recipientDisplay: 'Polymarket',
            refundTo: '0x2222222222222222222222222222222222222222222222222222222222222222',
            slippageBps: 100,
            timeEstimateSec: 30,
            deadline: new Date(Date.now() + 600_000).toISOString(),
            warnings: [],
            fundingPlan: {
              rail: 'sui_vault',
              network: 'mainnet',
              coinType: '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC',
              symbol: 'USDC',
              decimals: 6,
              depositAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
              amountBaseUnits: '24750000',
              amountFormatted: '24.75',
            },
          } as any;
        },
      }
    );

    assert.equal(res.status, 'REQUIRES_CLIENT_NEAR_INTENTS_SWAP');
    assert.equal(res.polymarketBet.grossStakeUsd, 25);
    assert.equal(res.polymarketBet.platformFeeUsd, 0.25);
    assert.equal(res.polymarketBet.netStakeUsd, 24.75);
    assert.equal(res.polymarketBet.feeCollectionMode, 'sui_ptb_atomic_split');
    assert.equal(res.pendingNearIntentsSwap.fundingPlan.platformFeeService, 'prediction');
    assert.equal(res.pendingNearIntentsSwap.fundingPlan.netDepositBaseUnits, '24750000');
    const grossRaw = BigInt(res.pendingNearIntentsSwap.fundingPlan.amountBaseUnits);
    const feeRaw = BigInt(res.pendingNearIntentsSwap.fundingPlan.platformFeeBaseUnits);
    assert.equal(grossRaw - feeRaw, 24_750_000n);
    assert.ok(feeRaw >= 249_999n && feeRaw <= 250_000n);
    assert.match(res.guidedReply, /Polymarket/i);
    assert.doesNotMatch(res.guidedReply, /polygon\s+usdc/i);
  });

  it('deterministically maps A2UI prediction.place_bet action to place_polymarket_bet MCP tool', () => {
    const env = sanitizeA2UIActionEnvelope({
      renderer_to_agent: {
        version: '1.0',
        kind: 'a2ui_action',
        surfaceId: 'a2ui-predict-board-1',
        actionName: 'prediction.place_bet',
        context: {
          marketRef: 'heat-vs-thunder',
          outcome: 'YES',
          amountUsd: 25,
          fundingChain: 'auto',
        },
      },
    });
    assert.ok(env);
    const mapped = mapA2UIActionToMcpTool(env!);
    assert.ok(mapped);
    assert.equal(mapped!.toolName, 'place_polymarket_bet');
    assert.equal(mapped!.toolArgs.marketRef, 'heat-vs-thunder');
    assert.equal(mapped!.toolArgs.outcome, 'YES');
    assert.equal(mapped!.toolArgs.amountUsd, 25);
  });

  it('builds context-driven Apache ECharts specs for multi-outcome, live binary, and baseline bets', () => {
    const grading = gradePredictionMarket({
      question: 'Who wins the Championship?',
      yesProbPct: 42,
      volume24hUsd: 600_000,
      totalVolumeUsd: 2_500_000,
      liquidityUsd: 300_000,
      spreadBps: 45,
      change24hPct: 5,
      hoursLeft: 72,
      resolutionSource: 'Official League',
      venue: 'polymarket',
    });

    const multiMarket: GradedPredictionMarket = {
      id: 'pm-multi',
      slug: 'championship-winner',
      venue: 'polymarket',
      chainLabel: 'Polymarket',
      question: 'Who wins the Championship?',
      category: 'Sports',
      tags: ['Sports'],
      imageUrl: null,
      url: 'https://polymarket.com/event/championship-winner',
      yesProbabilityPct: 42,
      noProbabilityPct: 58,
      yesPriceCents: 42,
      noPriceCents: 58,
      change24hPct: 5,
      volume24hUsd: 600_000,
      totalVolumeUsd: 2_500_000,
      liquidityUsd: 300_000,
      spreadBps: 45,
      endDate: null,
      timeLeftLabel: '3d left',
      resolutionSource: 'Official League',
      isMultiOutcome: true,
      outcomes: [
        { label: 'Thunder', probabilityPct: 42, priceCents: 42, noPriceCents: 58, payoutMultiplier: 2.38, noPayoutMultiplier: 1.72, change24hPct: 3, volumeUsd: 200_000, marketId: 'm1' },
        { label: 'Celtics', probabilityPct: 31, priceCents: 31, noPriceCents: 69, payoutMultiplier: 3.23, noPayoutMultiplier: 1.45, change24hPct: -1, volumeUsd: 180_000, marketId: 'm2' },
        { label: 'Nuggets', probabilityPct: 18, priceCents: 18, noPriceCents: 82, payoutMultiplier: 5.56, noPayoutMultiplier: 1.22, change24hPct: 2, volumeUsd: 120_000, marketId: 'm3' },
      ],
      grading,
    };

    const liveHistory = {
      ok: true as const,
      interval: '1d' as const,
      source: 'polymarket_v2' as const,
      series: [
        {
          name: 'YES',
          color: '#248a3d',
          latestPct: 42,
          changePct: 5,
          points: [
            { ts: 1, label: '09:00', pct: 37 },
            { ts: 2, label: '12:00', pct: 40 },
            { ts: 3, label: '15:00', pct: 42 },
          ],
        },
      ],
      asOf: new Date().toISOString(),
    };

    // Multi-outcome -> horizontal ranked bar primary (never spaghetti line or random pie!)
    const multiSpec = predictionIntelServiceSingleton.buildPredictionOddsVisualizationSpec(
      multiMarket,
      liveHistory
    );
    assert.equal(multiSpec.chartType, 'bar');
    assert.equal(multiSpec.variant, 'horizontal');
    assert.equal(multiSpec.alternateViews.length, 3);

    // Binary with live Polymarket v2 ticks -> line trajectory primary
    const binaryLiveSpec = predictionIntelServiceSingleton.buildPredictionOddsVisualizationSpec(
      { ...multiMarket, isMultiOutcome: false, outcomes: [] },
      liveHistory
    );
    assert.equal(binaryLiveSpec.chartType, 'line');
    assert.deepEqual(
      binaryLiveSpec.alternateViews.map((v: any) => v.chartType),
      ['line', 'radar', 'bar']
    );

    // Binary without live history -> 6-factor quantitative radar primary (never fake flat line!)
    const binaryBaselineSpec = predictionIntelServiceSingleton.buildPredictionOddsVisualizationSpec(
      { ...multiMarket, isMultiOutcome: false, outcomes: [] },
      { ...liveHistory, source: 'baseline' }
    );
    assert.equal(binaryBaselineSpec.chartType, 'radar');
    assert.deepEqual(
      binaryBaselineSpec.alternateViews.map((v: any) => v.chartType),
      ['radar', 'bar', 'line']
    );
    assert.match(String(binaryLiveSpec.source || ''), /Polymarket/i);
    assert.match(String(binaryBaselineSpec.source || ''), /Polymarket/i);
  });

  it('classifies Sports, Stocks, Tech, Meme, Trending (clout), Crypto & retains Polymarket trust without bridge jargon', async () => {
    assert.equal(inferCategory(['NBA'], 'Nuggets vs. Timberwolves'), 'Sports');
    assert.equal(inferCategory(['Soccer'], 'Leeds United FC vs. Everton FC'), 'Sports');
    assert.equal(inferCategory(['UFC'], 'UFC: Who Will Ilia Topuria Fight Next?'), 'Sports');
    assert.equal(inferCategory(['Earnings'], 'Will Nvidia (NVDA) beat Q4 FY2027 quarterly earnings?'), 'Stocks');
    assert.equal(inferCategory(['Equities'], 'S&P 500 bear market by December?'), 'Stocks');
    assert.equal(inferCategory(['Tech'], 'H100 average rental price in January 2027?'), 'Tech');
    assert.equal(inferCategory(['Finance', 'Tech'], 'Jensen Huang out as NVIDIA CEO again by...?'), 'Tech');
    assert.equal(inferCategory(['Dogecoin'], 'Dogecoin Up or Down today?'), 'Meme');
    assert.equal(inferCategory(['YouTube'], '# of views of next MrBeast video on week 1?'), 'Trending');
    assert.equal(inferCategory(['Pop Culture'], 'Elon Musk # tweets this week?'), 'Trending');
    assert.equal(inferCategory(['Crypto'], 'Will Bitcoin close above $120k?'), 'Crypto');

    // Bet receipt preserves Polymarket trust attribution while hiding Polygon bridge plumbing
    const receipt = buildReceiptFromStep({
      tool: 'place_polymarket_bet',
      args: {},
      result: JSON.stringify({
        ok: true,
        polymarketBet: {
          betId: 'pm-bet-1',
          question: 'Nuggets vs. Timberwolves',
          category: 'Sports',
          outcome: 'YES',
          priceCents: 55,
          payoutMultiplier: 1.82,
          grossStakeUsd: 25,
          platformFeePct: 1,
          platformFeeUsd: 0.25,
          netStakeUsd: 24.75,
          estimatedShares: 45,
          maxPayoutUsd: 45,
          fundingChain: 'sui',
          fundingAsset: 'USDC',
        },
      }),
    });
    assert.ok(receipt);
    assert.ok(receipt!.metrics.some((m) => m.label === 'Venue' && m.value === 'Polymarket'));
    assert.doesNotMatch(JSON.stringify(receipt), /polygon\s+usdc/i);

    const scrubbed = sanitizeUserFacingReply(
      'Placed your $10 YES bet via Polymarket (Polygon USDC).'
    );
    assert.match(scrubbed, /Polymarket/i);
    assert.doesNotMatch(scrubbed, /polygon\s+usdc/i);
  });
});
