import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { gradePredictionMarket } from './prediction-intel.service.js';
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
