import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import type { AuthUser } from '../auth/user-context.js';
import {
  advanceSharedMemory,
  createInitialSharedMemory,
  rollbackSharedMemory,
  type ImmutableSharedMemoryState,
} from '../agent/shared-memory.js';
import type { AgentSemanticMemory, AgentUserFact } from '../memory/memory.types.js';
import { clearSuiMarketCacheForTests, type OhlcvCandle } from '../market/sui-market-intel.js';
import { clearSuiPriceCacheForTests } from '../price/sui-price.js';
import { executePredictMarketOutlook } from '../mcp/tools/market-research.tool.js';
import {
  clearMarketResearchDataCacheForTests,
  computeReturnCorrelationAndBeta,
  gatherMarketResearchEvidence,
  inferAssetFromQuestion,
  normalizeSuiEcosystemAsset,
  PYTH_MACRO_FEED_IDS,
  shouldAutoDiscoverAsset,
} from './market-data.js';
import {
  computeQuantForecast,
  inferHorizonFromQuestion,
  normalizeForecastHorizon,
} from './quant-forecast.js';
import {
  assembleMarketResearchContextPacket,
  classifyResearchFocus,
  pruneResearchMemoryForBudget,
  shapeResearchEvidenceForLlm,
} from './research-context-engine.js';
import {
  hasOverconfidentCertaintyClaim,
  isFinancialAdviceRefusal,
  MarketResearchAgentService,
  runMarketResearchAgent,
  type AgentProgressEvent,
} from './market-research.service.js';

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeCandles(count = 64, start = 2.0, step = 0.015, stepSec = 14_400): OhlcvCandle[] {
  const out: OhlcvCandle[] = [];
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i / 4) * 0.025;
    const close = Number((start + i * step + wave).toFixed(4));
    const open = Number((close - step * 0.5).toFixed(4));
    const high = Number((Math.max(open, close) + 0.02).toFixed(4));
    const low = Number((Math.min(open, close) - 0.02).toFixed(4));
    out.push({
      timestampSec: 1_760_000_000 + i * stepSec,
      open,
      high,
      low,
      close,
      volume: 120_000 + i * 2_500,
    });
  }
  return out;
}

function createMockResearchFetch(): typeof fetch {
  const btcCandles = makeCandles(64, 92_000, 120, 14_400);
  const suiCandles = makeCandles(64, 2.2, 0.018, 14_400);
  const deepCandles = makeCandles(64, 0.12, 0.0014, 14_400);

  return async (input) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    if (url.includes('hermes.pyth.network')) {
      return jsonRes({
        parsed: [
          {
            id: PYTH_MACRO_FEED_IDS.BTC,
            price: { price: '9850000000000', conf: '50000000', expo: -8, publish_time: 1_760_900_000 },
          },
          {
            id: PYTH_MACRO_FEED_IDS.SUI,
            price: { price: '335000000', conf: '100000', expo: -8, publish_time: 1_760_900_000 },
          },
        ],
      });
    }

    if (url.includes('api.alternative.me/fng')) {
      return jsonRes({
        data: [
          { value: '64', value_classification: 'Greed', timestamp: '1760900000' },
          { value: '59', value_classification: 'Greed', timestamp: '1760813600' },
        ],
      });
    }

    if (url.includes('exchange.coinbase.com/products/BTC-USD/candles')) {
      return jsonRes(
        [...btcCandles].reverse().map((c) => [c.timestampSec, c.low, c.high, c.open, c.close, c.volume])
      );
    }

    if (url.includes('exchange.coinbase.com/products/SUI-USD/candles')) {
      return jsonRes(
        [...suiCandles].reverse().map((c) => [c.timestampSec, c.low, c.high, c.open, c.close, c.volume])
      );
    }

    if (url.includes('exchange.coinbase.com/products/') && url.endsWith('/stats')) {
      if (url.includes('BTC-USD')) {
        return jsonRes({ open: '96000', high: '99100', low: '95400', last: '98500', volume: '18500' });
      }
      return jsonRes({ open: '3.18', high: '3.42', low: '3.12', last: '3.35', volume: '25000000' });
    }

    if (url.includes('api.llama.fi/v2/chains')) {
      return jsonRes([{ name: 'Sui', tvl: 1_920_000_000 }]);
    }

    if (url.includes('api.llama.fi/protocols')) {
      return jsonRes([
        {
          name: 'Suilend',
          slug: 'suilend',
          category: 'Lending',
          chains: ['Sui'],
          chainTvls: { Sui: 640_000_000 },
          change_1d: 4.1,
        },
      ]);
    }

    if (url.includes('/ohlcv/')) {
      const series = url.includes('0xpool_deep') ? deepCandles : suiCandles;
      return jsonRes({
        data: {
          attributes: {
            ohlcv_list: [...series]
              .reverse()
              .map((c) => [c.timestampSec, c.open, c.high, c.low, c.close, c.volume]),
          },
        },
      });
    }

    if (url.includes('/trades')) {
      return jsonRes({
        data: [
          {
            attributes: {
              kind: 'buy',
              volume_in_usd: '6500',
              tx_hash: 'tx_buy_whale_1',
              tx_from_address: '0xaaaa',
              from_token_amount: '6500',
              to_token_amount: '1940',
              price_to_in_usd: '3.35',
              block_timestamp: '2026-11-26T12:00:00Z',
            },
          },
          {
            attributes: {
              kind: 'sell',
              volume_in_usd: '1800',
              tx_hash: 'tx_sell_1',
              tx_from_address: '0xbbbb',
              from_token_amount: '537',
              to_token_amount: '1800',
              price_from_in_usd: '3.35',
              block_timestamp: '2026-11-26T11:55:00Z',
            },
          },
        ],
      });
    }

    if (url.includes('/search/pools') || url.includes('/networks/sui-network/')) {
      if (url.includes('DOGE')) {
        return jsonRes({ data: [] });
      }
      const isDeep = url.includes('DEEP') || url.includes('deep');
      const poolRow = isDeep
        ? {
            attributes: {
              address: '0xpool_deep_usdc_cetus',
              pool_name: 'DEEP / USDC',
              pool_fee_percentage: '0.25',
              base_token_price_usd: '0.185',
              base_token_price_native_currency: '0.0552',
              reserve_in_usd: '4800000',
              price_change_percentage: { m5: '0.8', h1: '2.1', h6: '6.2', h24: '8.4' },
              volume_usd: { h1: '240000', h24: '7200000' },
              transactions: {
                h1: { buys: 145, sells: 85 },
                h24: { buys: 3100, sells: 2100, unique_traders: 890 },
              },
            },
            relationships: {
              base_token: { data: { id: 'sui-network_0xdeeb::deep::DEEP' } },
              quote_token: { data: { id: 'sui-network_0xdba::usdc::USDC' } },
              dex: { data: { id: 'cetus' } },
            },
          }
        : {
            attributes: {
              address: '0xpool_sui_usdc_cetus',
              pool_name: 'SUI / USDC',
              pool_fee_percentage: '0.25',
              base_token_price_usd: '3.35',
              base_token_price_native_currency: '1.0',
              reserve_in_usd: '16500000',
              price_change_percentage: { m5: '0.5', h1: '1.6', h6: '4.1', h24: '5.3' },
              volume_usd: { h1: '950000', h24: '28400000' },
              transactions: {
                h1: { buys: 310, sells: 190 },
                h24: { buys: 7800, sells: 5400, unique_traders: 1920 },
              },
            },
            relationships: {
              base_token: { data: { id: 'sui-network_0x2::sui::SUI' } },
              quote_token: { data: { id: 'sui-network_0xdba::usdc::USDC' } },
              dex: { data: { id: 'cetus' } },
            },
          };
      return jsonRes({ data: [poolRow] });
    }

    return jsonRes({}, 404);
  };
}

describe('Market Prediction & Research Service Agent', () => {
  beforeEach(() => {
    clearSuiMarketCacheForTests();
    clearSuiPriceCacheForTests();
    clearMarketResearchDataCacheForTests();
  });

  it('normalizes Sui ecosystem tickers, extracts Sui assets from natural language, and computes correlation & beta', () => {
    assert.equal(normalizeSuiEcosystemAsset('DeepBook'), 'DEEP');
    assert.equal(normalizeSuiEcosystemAsset('walrus'), 'WAL');
    assert.equal(normalizeSuiEcosystemAsset('cetus'), 'CETUS');
    assert.equal(normalizeSuiEcosystemAsset(''), 'SUI');

    assert.equal(inferAssetFromQuestion('Predict future market movements for $DEEP next week'), 'DEEP');
    assert.equal(inferAssetFromQuestion('With BTC rallying, where is SUI headed this month?'), 'SUI');
    assert.equal(inferAssetFromQuestion('Forecast Walrus outlook for 30d'), 'WAL');
    assert.equal(normalizeForecastHorizon('1m'), '30d');
    assert.equal(inferHorizonFromQuestion('Where is SUI going over the next 24h?'), '24h');

    const base = makeCandles(32, 100, 1.2, 3600);
    const correlated = makeCandles(32, 10, 0.14, 3600);
    const stats = computeReturnCorrelationAndBeta(correlated, base);
    assert.ok(stats.sampleSize >= 25);
    assert.ok(stats.correlation !== null && stats.correlation > 0.7);
    assert.ok(stats.beta !== null && stats.beta > 0);
  });

  it('computes calibrated Bull/Base/Bear scenario cones and projection paths for Sui tokens with silent BTC correlation', async () => {
    const fetchFn = createMockResearchFetch();

    const suiEvidence = await gatherMarketResearchEvidence({
      asset: 'SUI',
      timeframe: '4h',
      fetchFn,
    });
    assert.equal(suiEvidence.asset, 'SUI');
    assert.equal(suiEvidence.assetKind, 'SUI_DEX_POOL');
    assert.equal(suiEvidence.macro.fearAndGreed?.value, 64);
    assert.equal(suiEvidence.macro.macroRegime, 'RISK_ON');
    assert.equal(suiEvidence.liquidityAndOrderFlow.flowBias, 'NET_ACCUMULATION');
    assert.ok(suiEvidence.macro.correlations.btcCorrelation !== null);

    const suiForecast = computeQuantForecast(suiEvidence, '7d');
    const probSum =
      suiForecast.scenarios.bull.probabilityPct +
      suiForecast.scenarios.base.probabilityPct +
      suiForecast.scenarios.bear.probabilityPct;
    assert.equal(probSum, 100);
    assert.ok(suiForecast.confidenceScore >= 28 && suiForecast.confidenceScore <= 82);
    assert.ok(
      suiForecast.scenarios.bull.midpointUsd > suiForecast.scenarios.base.midpointUsd &&
        suiForecast.scenarios.base.midpointUsd > suiForecast.scenarios.bear.midpointUsd
    );
    assert.equal(suiForecast.projectionSeries.basePath.length, 14);
    assert.equal(suiForecast.projectionSeries.bullPath.length, 14);
    assert.equal(suiForecast.projectionSeries.bearPath.length, 14);

    // Secondary Sui ecosystem DEX token (DEEP) inherits background BTC + SUI correlations uniformly
    const deepEvidence = await gatherMarketResearchEvidence({
      asset: 'DEEP',
      timeframe: '1d',
      fetchFn,
    });
    assert.equal(deepEvidence.asset, 'DEEP');
    assert.equal(deepEvidence.assetKind, 'SUI_DEX_POOL');
    assert.ok(deepEvidence.macro.correlations.btcCorrelation !== null);
    const deepForecast = computeQuantForecast(deepEvidence, '30d');
    assert.equal(deepForecast.projectionSeries.basePath.length, 15);
  });

  it('executes full service agent pipeline, gracefully falls back without external LLM keys, and attaches ECharts Forecast Cone', async () => {
    const fetchFn = createMockResearchFetch();
    const service = new MarketResearchAgentService();

    const report = await service.predictMarketOutlook({
      asset: 'SUI',
      horizon: '7d',
      question: 'Predict future market movements for SUI',
      includeChart: true,
      fetchFn,
      newsSearchFn: async () => ({
        summary: 'Sui ecosystem TVL reached new highs led by Suilend and Cetus.',
        headlines: ['Sui ecosystem DeFi TVL rose alongside rising Cetus DEX volumes'],
        sources: [{ title: 'Sui Foundation Blog', url: 'https://blog.sui.io' }],
        grounded: true,
      }),
      llmSynthesizeFn: async () => null, // Force deterministic quant fallback verification
    });

    assert.equal(report.agentId, 'market-research-service-agent');
    assert.equal(report.asset, 'SUI');
    assert.equal(report.horizon, '7d');
    assert.ok(report.executiveSummary.includes('Speculative probabilistic research'));
    assert.equal(report.newsResearch.grounded, true);
    assert.ok(report.catalysts.length > 0);
    assert.ok(report.risks.length > 0);
    assert.ok(report.forecastChart, 'Expected Forecast Cone ECharts spec');
    assert.equal(report.forecastChart?.kind, 'echarts_line_chart');
    assert.equal(report.forecastChart?.metric, 'token_forecast');
    assert.equal(report.forecastChart?.series.length, 4);

    // Verify MCP tool handler wrapper outputs valid JSON report for DEEP
    const mcpResult = await executePredictMarketOutlook(
      { asset: 'DEEP', horizon: '24h', includeChart: true },
      {
        fetchFn,
        includeNewsResearch: false,
        includeLlmSynthesis: false,
      }
    );
    assert.equal(mcpResult.isError, undefined);
    const parsedMcp = JSON.parse(mcpResult.content[0]!.text);
    assert.equal(parsedMcp.asset, 'DEEP');
    assert.equal(parsedMcp.horizon, '24h');
    assert.equal(parsedMcp.forecastChart?.metric, 'token_forecast');

    // Verify non-Sui asset without active Sui pool fails cleanly with an informative Sui-scoped message
    const missingResult = await executePredictMarketOutlook(
      { asset: 'DOGE', horizon: '7d', includeChart: false },
      {
        fetchFn,
        includeNewsResearch: false,
        includeLlmSynthesis: false,
      }
    );
    assert.equal(missingResult.isError, true);
  });

  it('applies Context Engineering: focus scoping, >65% payload compression, L3 trading-rule memory budgeting, and tenant isolation', async () => {
    const fetchFn = createMockResearchFetch();

    // 1. Focus classification mounts macro_correlation & news_catalysts on 30d horizon, plus whale order flow for Sui DEX queries
    const sui30dFocus = classifyResearchFocus({
      question: 'What is the SUI macro outlook for 30d?',
      assetKind: 'SUI_DEX_POOL',
      horizon: '30d',
    });
    assert.equal(sui30dFocus.has('macro_correlation'), true);
    assert.equal(sui30dFocus.has('news_catalysts'), true);

    const suiWhaleFocus = classifyResearchFocus({
      question: 'Predict SUI movement based on whale order flow',
      assetKind: 'SUI_DEX_POOL',
      horizon: '7d',
    });
    assert.equal(suiWhaleFocus.has('order_flow_whales'), true);

    // 2. L3 memory budgeting keeps trading_rule & asset facts while dropping unrelated contacts
    const sampleFacts: AgentUserFact[] = [
      {
        id: 1,
        agentIdentityId: '0x1',
        userKey: '0xuserA',
        category: 'contact',
        factKey: 'contact:brother',
        factValue: '@david (david.iwallet.sui)',
        confidence: 1,
        importance: 5,
        pinned: true,
        source: 'explicit_tool',
        metadata: {},
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 2,
        agentIdentityId: '0x1',
        userKey: '0xuserA',
        category: 'trading_rule',
        factKey: 'trading_rule:max_risk',
        factValue: 'Conservative 2% max risk per SUI trade with tight ATR invalidation',
        confidence: 1,
        importance: 5,
        pinned: true,
        source: 'explicit_tool',
        metadata: {},
        createdAt: '',
        updatedAt: '',
      },
    ];
    const sampleSemantic: AgentSemanticMemory[] = [
      {
        id: 10,
        agentIdentityId: '0x1',
        userKey: '0xuserA',
        memoryType: 'strategy',
        content: 'Prefer taking partial profits near R1 resistance on SUI swings',
        summary: 'Take partial profits near R1 on SUI swings',
        tags: ['sui', 'strategy'],
        importance: 4,
        accessCount: 0,
        createdAt: '',
      },
    ];

    const pruned = pruneResearchMemoryForBudget({
      asset: 'SUI',
      question: 'Predict SUI 7d price movement',
      facts: sampleFacts,
      semanticMemories: sampleSemantic,
    });
    assert.equal(pruned.keptFacts.some((f) => f.factKey === 'contact:brother'), false);
    assert.equal(pruned.keptFacts[0]?.factKey, 'trading_rule:max_risk');
    assert.ok(pruned.promptBlock.length <= 520);
    assert.match(pruned.promptBlock, /<user_trading_profile>/);

    // 3. Observation shaping & Context Packet cuts size by >65% vs raw unshaped evidence JSON
    const evidence = await gatherMarketResearchEvidence({
      asset: 'SUI',
      timeframe: '4h',
      fetchFn,
    });
    const quant = computeQuantForecast(evidence, '7d');
    const rawDumpChars = JSON.stringify({ evidence, quant }).length;
    const shaped = shapeResearchEvidenceForLlm({
      evidence,
      quant,
      news: { summary: '', headlines: [], sources: [], grounded: false },
      focusDomains: suiWhaleFocus,
    });
    const { systemPacket, telemetry } = assembleMarketResearchContextPacket({
      shapedEvidence: shaped,
      focusDomains: suiWhaleFocus,
      userMemoryPromptBlock: pruned.promptBlock,
      memoryFactsUsed: pruned.keptFacts.length,
      semanticMemoriesUsed: pruned.keptSemantic.length,
    });

    assert.ok(
      systemPacket.length < rawDumpChars * 0.35,
      `Expected >65% compression: packet=${systemPacket.length} vs rawDump=${rawDumpChars}`
    );
    assert.ok(
      telemetry.promptOverheadChars <= 300,
      `Expected minimal Context Engineering system overhead <= 300 chars, got ${telemetry.promptOverheadChars}`
    );
    assert.equal(telemetry.memoryFactsUsed, 1);
    assert.equal(telemetry.semanticMemoriesUsed, 1);

    // 4. End-to-end personalized Context Engineering + tenant cache isolation
    const userA: AuthUser = {
      kind: 'user',
      method: 'google',
      gmail: 'alice@example.com',
      sub: 'sub-a',
      address: '0xaaaa',
      agentId: '0xvaultA',
    };
    const userB: AuthUser = {
      kind: 'user',
      method: 'google',
      gmail: 'bob@example.com',
      sub: 'sub-b',
      address: '0xbbbb',
      agentId: '0xvaultB',
    };

    const capturedPackets: string[] = [];
    const service = new MarketResearchAgentService();

    const reportA = await service.predictMarketOutlook({
      asset: 'SUI',
      horizon: '7d',
      user: userA,
      history: [
        { role: 'user', content: 'How is SUI looking today?' },
        { role: 'assistant', content: 'SUI trades at $3.35 with bullish momentum.' },
      ],
      memoryContextOverride: { facts: sampleFacts, semanticMemories: sampleSemantic },
      includeChart: false,
      includeNewsResearch: false,
      fetchFn,
      llmSynthesizeFn: async ({ systemPacket: pkt }) => {
        capturedPackets.push(pkt);
        return null;
      },
    });

    const reportB = await service.predictMarketOutlook({
      asset: 'SUI',
      horizon: '7d',
      user: userB,
      memoryContextOverride: { facts: [], semanticMemories: [] },
      includeChart: false,
      includeNewsResearch: false,
      fetchFn,
      llmSynthesizeFn: async ({ systemPacket: pkt }) => {
        capturedPackets.push(pkt);
        return null;
      },
    });

    assert.equal(capturedPackets.length, 2);
    assert.match(capturedPackets[0]!, /trading_rule:max_risk/);
    assert.match(capturedPackets[0]!, /recent_research_turns/);
    assert.doesNotMatch(capturedPackets[1]!, /trading_rule:max_risk/);
    assert.equal(reportA.contextTelemetry.memoryFactsUsed, 1);
    assert.equal(reportB.contextTelemetry.memoryFactsUsed, 0);
    assert.ok(reportA.researchMethod.includes('context-engineered-packet'));
  });

  it('falls back cleanly to CoinGecko OHLCV for SUI and background BTC correlation when Coinbase & DEX search fail', async () => {
    const cgFallbackFetch: typeof fetch = async (input) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;

      if (
        url.includes('exchange.coinbase.com') ||
        url.includes('geckoterminal.com') ||
        url.includes('hermes.pyth.network') ||
        url.includes('dexscreener.com')
      ) {
        return jsonRes({ error: 'unreachable' }, 503);
      }
      if (url.includes('coingecko.com/api/v3/simple/price')) {
        return jsonRes({
          bitcoin: {
            usd: 61_000,
            usd_24h_change: 3.2,
            usd_24h_vol: 25_000_000_000,
            usd_market_cap: 1_200_000_000_000,
          },
          sui: {
            usd: 0.68,
            usd_24h_change: 5.5,
            usd_24h_vol: 420_000_000,
            usd_market_cap: 2_100_000_000,
          },
        });
      }
      if (url.includes('coingecko.com/api/v3/coins/bitcoin/ohlc')) {
        const rows = makeCandles(30, 58_500, 80, 14_400).map((c) => [
          c.timestampSec * 1000,
          c.open,
          c.high,
          c.low,
          c.close,
        ]);
        return jsonRes(rows);
      }
      if (url.includes('coingecko.com/api/v3/coins/sui/ohlc')) {
        const rows = makeCandles(30, 0.61, 0.0022, 14_400).map((c) => [
          c.timestampSec * 1000,
          c.open,
          c.high,
          c.low,
          c.close,
        ]);
        return jsonRes(rows);
      }
      if (url.includes('api.alternative.me/fng')) {
        return jsonRes({
          data: [{ value: '24', value_classification: 'Extreme Fear', timestamp: '1760900000' }],
        });
      }
      return jsonRes({}, 404);
    };

    const suiFallback = await runMarketResearchAgent({
      asset: 'SUI',
      horizon: '7d',
      includeChart: true,
      includeNewsResearch: false,
      includeLlmSynthesis: false,
      fetchFn: cgFallbackFetch,
    });
    assert.equal(suiFallback.asset, 'SUI');
    assert.equal(suiFallback.spotPriceUsd, 0.68);
    assert.ok(suiFallback.researchMethod.includes('coingecko-ohlcv'));
    assert.equal(suiFallback.macroContext.fearAndGreed?.value, 24);
    assert.ok(suiFallback.macroContext.correlations.btcCorrelation !== null);
    assert.equal(suiFallback.forecastChart?.metric, 'token_forecast');
  });

  it('autonomously scans Sui markets on asset="AUTO", builds strategyPlaybook, and rejects financial-advice refusals', async () => {
    const fetchFn = createMockResearchFetch();
    assert.equal(
      shouldAutoDiscoverAsset('AUTO', 'Look at the market, analyze it, and come up with a prediction'),
      true
    );
    assert.equal(shouldAutoDiscoverAsset(undefined, 'What is the best strategy for DEEP?'), false);
    assert.equal(
      isFinancialAdviceRefusal(
        "While I can't provide specific financial advice or determine the 'best' strategy tailored to you, we can review current market data and trends to help inform your own decisions. Are there particular tokens or market metrics you're interested in analyzing?"
      ),
      true
    );

    const progressEvents: AgentProgressEvent[] = [];
    const service = new MarketResearchAgentService();
    const report = await service.predictMarketOutlook({
      asset: 'AUTO',
      question: "Look at the market, analyze it, and determine the best strategy and prediction",
      includeChart: true,
      includeNewsResearch: false,
      fetchFn,
      onProgress: (evt) => progressEvents.push(evt),
      llmSynthesizeFn: async () => ({
        executiveSummary:
          "While I can't provide specific financial advice or determine the 'best' strategy tailored to you, we can review current market data and trends to help inform your own decisions. Are there particular tokens or market metrics you're interested in analyzing?",
        catalysts: [],
        risks: [],
      }),
    });

    assert.equal(isFinancialAdviceRefusal(report.executiveSummary), false);
    assert.equal(hasOverconfidentCertaintyClaim(report.executiveSummary), false);
    assert.ok(report.observedMarketSignals.length >= 3);
    assert.match(report.executiveSummary, /live market observations/i);
    assert.match(report.executiveSummary, /without claiming certainty/i);
    assert.ok(report.marketScan, 'Expected Stage-1 marketScan summary');
    assert.ok(report.marketScan!.candidates.length >= 1);
    assert.ok(report.strategyPlaybook.summary.length > 20);
    assert.ok(report.strategyPlaybook.invalidationUsd > 0);
    assert.ok(report.researchMethod.includes('sui-market-opportunity-scan'));
    assert.equal(report.forecastChart?.metric, 'token_forecast');
    assert.deepEqual(
      progressEvents.map((e) => `${e.stageId}:${e.status}`),
      [
        'scan:running',
        'scan:done',
        'evidence:running',
        'evidence:done',
        'forecast:running',
        'forecast:done',
      ]
    );

    // Reject overconfident certainty claims ("guaranteed to", "will definitely") cleanly
    assert.equal(
      hasOverconfidentCertaintyClaim('SUI is guaranteed to rally 50% and will definitely break $10.'),
      true
    );
    const nonCertainReport = await runMarketResearchAgent({
      asset: 'SUI',
      horizon: '7d',
      includeChart: false,
      includeNewsResearch: false,
      fetchFn,
      llmSynthesizeFn: async () => ({
        executiveSummary: 'SUI is guaranteed to rally and will definitely hit $10.',
        catalysts: ['100% certain upside'],
        risks: [],
      }),
    });
    assert.equal(hasOverconfidentCertaintyClaim(nonCertainReport.executiveSummary), false);
    assert.match(nonCertainReport.executiveSummary, /Without claiming certainty/i);

    // Verify immutable versioned shared memory integration & prompt overhead budget
    const v1 = createInitialSharedMemory({ userId: '0xalice', sessionId: 'mr-chain' });
    const v2 = advanceSharedMemory(v1, {
      authorAgent: 'wallet-execution-agent',
      summary: 'Loaded vault portfolio balances',
      walletSnapshot: {
        suinsName: 'alice.iwallet.sui',
        suiBalance: '12.5',
        usdcBalance: '40',
        heldTokens: [{ symbol: 'SUI', balance: '12.5' }],
      },
    });
    let capturedPkt = '';
    let returnedMemory: ImmutableSharedMemoryState | null = null;
    const chainedReport = await service.predictMarketOutlook({
      asset: 'SUI',
      horizon: '7d',
      sharedMemory: v2,
      onMemoryAdvance: (nextState) => {
        returnedMemory = nextState;
      },
      includeChart: false,
      includeNewsResearch: false,
      fetchFn,
      llmSynthesizeFn: async ({ systemPacket: pkt }) => {
        capturedPkt = pkt;
        return null;
      },
    });

    assert.ok(chainedReport.contextTelemetry.promptOverheadChars <= 300);
    assert.equal(chainedReport.userHoldings?.suiBalance, '12.5');
    assert.equal(chainedReport.sharedMemoryMeta?.versionTag, 'v3');
    assert.match(capturedPkt, /"shared_memory"|shared_memory:/);
    assert.match(capturedPkt, /"versionTag":"v2"/);
    assert.ok(returnedMemory);
    const v3State: ImmutableSharedMemoryState = returnedMemory!;
    assert.equal(v3State.version, 3);
    assert.strictEqual(v3State.previousState, v2);
    assert.strictEqual(rollbackSharedMemory(v3State, 1), v1);
  });
});
