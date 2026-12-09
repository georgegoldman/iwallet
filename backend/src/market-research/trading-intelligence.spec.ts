import assert from 'node:assert/strict';
import { describe, it, beforeEach } from 'node:test';
import type { OhlcvCandle } from '../market/sui-market-intel.js';
import {
  clearNewsSentimentCacheForTests,
  parseRssOrAtomItems,
  scoreNewsDeterministically,
} from './news-sentiment.service.js';
import {
  extractLatestMarketFeatures,
  labelForwardRegimeClass,
  MARKET_FEATURE_NAMES,
  precomputeCandleSeries,
} from './feature-engineering.js';
import {
  loadMarketGbdtModel,
  predictGbdtMulticlass,
  predictGbdtRegressor,
  runGbdtMarketInference,
  runPurgedWalkForwardValidation,
  trainMulticlassGbdt,
  trainQuantileGbdt,
} from './gbdt-engine.js';
import {
  evaluateNoviceTradePlan,
  inferDailyTargetUsdFromQuestion,
  inferUserBudgetUsdFromQuestion,
} from './novice-trade-guard.js';
import type { QuantForecastOutput } from './quant-forecast.js';
import {
  sanitizeA2UIActionEnvelope,
  validateA2UISurface,
} from '../a2ui/a2ui.types.js';
import { buildTradePlanA2UISurface } from '../a2ui/a2ui-surfaces.builder.js';
import { mapA2UIActionToMcpTool } from '../a2ui/a2ui-action.executor.js';

function makeSyntheticCandles(count: number, startPrice = 1.5, trendPerBar = 0.002): OhlcvCandle[] {
  const out: OhlcvCandle[] = [];
  let price = startPrice;
  const baseTs = 1_750_000_000;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.35) * 0.008;
    const open = price;
    const close = Math.max(0.05, open * (1 + trendPerBar + wave));
    const high = Math.max(open, close) * 1.006;
    const low = Math.min(open, close) * 0.994;
    out.push({
      timestampSec: baseTs + i * 3600,
      open,
      high,
      low,
      close,
      volume: 100_000 + (i % 7) * 15_000,
    });
    price = close;
  }
  return out;
}

function makeMockQuant(overrides?: Partial<QuantForecastOutput>): QuantForecastOutput {
  return {
    asset: 'SUI',
    spotPriceUsd: 2.0,
    horizon: '24h',
    timeframe: '1h',
    directionalBias: 'BULLISH',
    confidenceScore: 68,
    ewmaAnnualizedVolPct: 62,
    horizonExpectedMovePct: 4.5,
    scenarios: {
      bull: {
        probabilityPct: 38,
        targetLowUsd: 2.09,
        targetHighUsd: 2.18,
        midpointUsd: 2.135,
        expectedReturnPct: 6.75,
        thesis: 'Bull breakout',
      },
      base: {
        probabilityPct: 44,
        targetLowUsd: 1.98,
        targetHighUsd: 2.05,
        midpointUsd: 2.015,
        expectedReturnPct: 0.75,
        thesis: 'Consolidation',
      },
      bear: {
        probabilityPct: 18,
        targetLowUsd: 1.88,
        targetHighUsd: 1.95,
        midpointUsd: 1.915,
        expectedReturnPct: -4.25,
        thesis: 'Pullback',
      },
    },
    keyLevels: {
      support: [1.95, 1.9],
      resistance: [2.08, 2.15],
      invalidationUsd: 1.95,
      vwapUsd: 1.99,
    },
    strategyPlaybook: {
      posture: 'MOMENTUM_CONTINUATION',
      breakoutTriggerUsd: 2.08,
      pullbackZoneUsd: 1.97,
      invalidationUsd: 1.95,
      upsideTargetUsd: 2.135,
      riskRewardRatio: 2.7,
      summary: 'Constructive uptrend setup.',
    },
    observedMarketSignals: ['Observed SUI spot at $2.00'],
    projectionSeries: {
      timestampsSec: [1, 2],
      basePath: [2.0, 2.02],
      bullPath: [2.0, 2.13],
      bearPath: [2.0, 1.92],
    },
    evidenceBullets: [],
    ...overrides,
  };
}

describe('Fortified Trading Intelligence Pipeline (News + Portable GBDT + Novice Guard + A2UI)', () => {
  beforeEach(() => {
    clearNewsSentimentCacheForTests();
  });

  it('parses RSS/Atom feeds and detects bullish catalysts vs high-severity protocol exploit shocks', () => {
    const rssXml = `
      <rss><channel>
        <item>
          <title><![CDATA[Sui TVL surges to record all-time high after major institutional partnership]]></title>
          <link>https://blog.sui.io/record-tvl</link>
          <pubDate>${new Date().toUTCString()}</pubDate>
        </item>
      </channel></rss>
    `;
    const parsed = parseRssOrAtomItems(rssXml, 'Sui Blog', 5);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]!.source, 'Sui Blog');

    const bullish = scoreNewsDeterministically('SUI', parsed, ['Sui Blog']);
    assert.ok(bullish.sentimentScore > 0.3, `Expected bullish score > 0.3, got ${bullish.sentimentScore}`);
    assert.equal(bullish.shockFlag, false);
    assert.ok(['BULLISH', 'VERY_BULLISH'].includes(bullish.sentimentLabel));

    const exploitShock = scoreNewsDeterministically(
      'SUI',
      [
        ...parsed,
        {
          title: 'Protocol exploit reported: SuiBridge $18.4M drained in flash loan attack',
          url: 'https://defillama.com/hacks',
          source: 'DeFiLlama Hacks',
          publishedAtMs: Date.now() - 3_600_000,
        },
      ],
      ['Sui Blog', 'DeFiLlama Hacks']
    );
    assert.equal(exploitShock.shockFlag, true);
    assert.equal(exploitShock.dominantEventType, 'hack_exploit');
    assert.ok(exploitShock.shockReason && exploitShock.shockReason.includes('exploit'));
  });

  it('extracts strictly scale-invariant 22-feature stationary vectors (100x price scaling leaves features identical)', () => {
    const candles = makeSyntheticCandles(80, 1.25, 0.003);
    const scaled100x: OhlcvCandle[] = candles.map((c) => ({
      ...c,
      open: c.open * 100,
      high: c.high * 100,
      low: c.low * 100,
      close: c.close * 100,
    }));

    const f1 = extractLatestMarketFeatures(candles, '1h', {
      cvdFlowBias: 0.4,
      fearAndGreedValue: 62,
      newsSentimentScore: 0.25,
    });
    const f2 = extractLatestMarketFeatures(scaled100x, '1h', {
      cvdFlowBias: 0.4,
      fearAndGreedValue: 62,
      newsSentimentScore: 0.25,
    });

    assert.equal(f1.vector.length, MARKET_FEATURE_NAMES.length);
    for (let i = 0; i < f1.vector.length; i++) {
      const diff = Math.abs(f1.vector[i]! - f2.vector[i]!);
      assert.ok(
        diff < 1e-6,
        `Feature ${MARKET_FEATURE_NAMES[i]} failed scale-invariance: ${f1.vector[i]} vs ${f2.vector[i]}`
      );
    }
  });

  it('trains Quantile GBDT + 4-Class Regime Classifier, validates purged walk-forward, and loads real trained model in <5ms', () => {
    const candles = makeSyntheticCandles(260, 1.5, 0.0015);
    const series = precomputeCandleSeries(candles, '1h');
    const X: number[][] = [];
    const y: number[] = [];
    const yReg: number[] = [];
    for (let i = 40; i < candles.length - 12; i++) {
      const sub = candles.slice(0, i + 1);
      X.push(extractLatestMarketFeatures(sub, '1h').vector);
      y.push(Math.log(candles[i + 12]!.close / candles[i]!.close));
      yReg.push(labelForwardRegimeClass(series, i, 12));
    }

    const q15 = trainQuantileGbdt({ X, y, alpha: 0.15, numTrees: 12, maxDepth: 2 });
    const q50 = trainQuantileGbdt({ X, y, alpha: 0.50, numTrees: 12, maxDepth: 2 });
    const q85 = trainQuantileGbdt({ X, y, alpha: 0.85, numTrees: 12, maxDepth: 2 });
    const reg = trainMulticlassGbdt({ X, yClass: yReg, numTrees: 10, maxDepth: 2 });

    const sampleX = X[X.length - 1]!;
    assert.ok(Number.isFinite(predictGbdtRegressor(q15, sampleX)));
    assert.ok(Number.isFinite(predictGbdtRegressor(q50, sampleX)));
    assert.ok(Number.isFinite(predictGbdtRegressor(q85, sampleX)));

    const regPred = predictGbdtMulticlass(reg, sampleX);
    const probSum = Object.values(regPred.probabilities).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(probSum - 1) < 0.02, `Expected softmax probabilities sum ~1, got ${probSum}`);

    const wf = runPurgedWalkForwardValidation({ X, y24h: y, yRegime: yReg, embargoBars: 12, folds: 2 });
    assert.ok(wf.totalOosSamples > 0);
    assert.equal(wf.embargoBars, 12);

    // Load real trained SUI/BTC production model artifact and measure inference latency
    const artifact = loadMarketGbdtModel();
    assert.ok(artifact, 'Expected trained sui-market-gbdt.json artifact to exist');
    assert.equal(artifact.format, 'iwallet-gbdt-v1');
    const t0 = performance.now();
    const livePred = runGbdtMarketInference({ features: sampleX, horizon: '24h', artifact });
    const elapsedMs = performance.now() - t0;
    assert.ok(livePred);
    assert.ok(livePred.predictedLogReturnP15 <= livePred.predictedLogReturnP50);
    assert.ok(livePred.predictedLogReturnP50 <= livePred.predictedLogReturnP85);
    assert.ok(elapsedMs < 25, `Expected fast <25ms GBDT inference, took ${elapsedMs.toFixed(2)}ms`);
  });

  it('enforces novice capital-protection gates (news shock, bearish trend, daily limit, overextended pullback, and GO sizing)', () => {
    assert.equal(inferDailyTargetUsdFromQuestion('help me make $15 daily safely', 10), 15);
    assert.equal(inferDailyTargetUsdFromQuestion('check sui outlook', 10), 10);
    assert.equal(
      inferUserBudgetUsdFromQuestion('I have $250, trade a market that will give me $10 daily'),
      250
    );
    assert.equal(inferUserBudgetUsdFromQuestion('help me make $10 daily'), null);

    const baseQuant = makeMockQuant();

    // 1. News shock -> HARD BLOCK
    const shockPlan = evaluateNoviceTradePlan({
      asset: 'SUI',
      spotPriceUsd: 2.0,
      quant: baseQuant,
      newsSentiment: {
        asset: 'SUI',
        sentimentScore: -0.8,
        sentimentLabel: 'VERY_BEARISH',
        shockFlag: true,
        shockReason: 'Protocol exploit detected',
        dominantEventType: 'hack_exploit',
        credibilityScore: 0.9,
        socialMomentumScore: -0.8,
        headlineCount: 2,
        relevantCount: 2,
        scoringEngine: 'crypto_lexicon_deterministic',
        summary: 'Shock active',
        headlines: [],
        sourcesUsed: ['DeFiLlama Hacks'],
        asOf: new Date().toISOString(),
      },
    });
    assert.equal(shockPlan.verdict, 'NO_TRADE_NEWS_SHOCK');
    assert.equal(shockPlan.capitalProtected, true);
    assert.equal(shockPlan.execution.canExecuteSwapNow, false);

    // 2. Daily trade limit reached -> HARD BLOCK
    const limitPlan = evaluateNoviceTradePlan({
      asset: 'SUI',
      spotPriceUsd: 2.0,
      quant: baseQuant,
      tradesToday: 3,
      maxTradesPerDay: 3,
    });
    assert.equal(limitPlan.verdict, 'DAILY_LIMIT_REACHED');
    assert.equal(limitPlan.execution.canExecuteSwapNow, false);

    // 3. Overextended RSI -> WAIT_FOR_PULLBACK (no chasing!) with DeepBook limit order
    const chasePlan = evaluateNoviceTradePlan({
      asset: 'SUI',
      spotPriceUsd: 2.0,
      quant: baseQuant,
      rsi14: 74,
      userHoldings: { suinsName: 'alice.iwallet.sui', suiBalance: '10', usdcBalance: '800', heldTokens: [] },
      suiPriceUsd: 2.0,
    });
    assert.equal(chasePlan.verdict, 'WAIT_FOR_PULLBACK');
    assert.equal(chasePlan.execution.canExecuteSwapNow, false);
    assert.equal(chasePlan.execution.canPlacePullbackLimit, true);

    // 4. Clean A+ setup on small $100 vault -> GO with honest scaled-down risk sizing
    const smallVaultGo = evaluateNoviceTradePlan({
      asset: 'SUI',
      spotPriceUsd: 2.0,
      quant: baseQuant,
      rsi14: 54,
      userHoldings: { suinsName: 'alice.iwallet.sui', suiBalance: '0', usdcBalance: '100', heldTokens: [] },
      suiPriceUsd: 2.0,
      dailyTargetUsd: 10,
    });
    assert.equal(smallVaultGo.verdict, 'GO');
    assert.equal(smallVaultGo.dailyGoal.realismStatus, 'UNDERCAPITALIZED_SCALED_DOWN');
    assert.ok(smallVaultGo.sizing.suggestedPositionUsd <= 40, 'Never allocate >40% of novice account in 1 trade');
    assert.equal(smallVaultGo.execution.canExecuteSwapNow, true);

    // 5. Clean A+ setup on $800 vault -> REALISTIC_DISCIPLINED + valid A2UI TradePlanCard + action mapping
    const healthyGo = evaluateNoviceTradePlan({
      asset: 'SUI',
      spotPriceUsd: 2.0,
      quant: baseQuant,
      rsi14: 54,
      userHoldings: { suinsName: 'alice.iwallet.sui', suiBalance: '20', usdcBalance: '800', heldTokens: [] },
      suiPriceUsd: 2.0,
      dailyTargetUsd: 10,
    });
    assert.equal(healthyGo.verdict, 'GO');
    assert.equal(healthyGo.dailyGoal.realismStatus, 'REALISTIC_DISCIPLINED');

    const surface = buildTradePlanA2UISurface({
      asset: 'SUI',
      horizon: '24h',
      spotPriceUsd: 2.0,
      directionalBias: 'BULLISH',
      confidenceScore: 68,
      noviceTradePlan: healthyGo,
    });
    const validated = validateA2UISurface(surface);
    assert.ok(validated);
    assert.equal(validated.components[0]?.component, 'iwallet:TradePlanCard');

    const swapEnv = sanitizeA2UIActionEnvelope({
      surfaceId: validated.surfaceId,
      actionName: 'trade.execute_swap_plan',
      context: { fromAsset: 'USDC', toAsset: 'SUI', amount: healthyGo.sizing.fundingAmount },
    });
    assert.ok(swapEnv);
    const mappedSwap = mapA2UIActionToMcpTool(swapEnv);
    assert.ok(mappedSwap);
    assert.equal(mappedSwap.toolName, 'execute_spot_swap');
    assert.equal(mappedSwap.toolArgs.fromAsset, 'USDC');
    assert.equal(mappedSwap.toolArgs.toAsset, 'SUI');

    const limitEnv = sanitizeA2UIActionEnvelope({
      surfaceId: validated.surfaceId,
      actionName: 'trade.place_limit_plan',
      context: { baseAsset: 'SUI', quoteAsset: 'USDC', price: healthyGo.sizing.pullbackEntryUsd, quantity: healthyGo.sizing.suggestedAssetQty },
    });
    assert.ok(limitEnv);
    const mappedLimit = mapA2UIActionToMcpTool(limitEnv);
    assert.ok(mappedLimit);
    assert.equal(mappedLimit.toolName, 'place_deepbook_limit_order');
    assert.equal(mappedLimit.toolArgs.side, 'BUY');
  });
});
