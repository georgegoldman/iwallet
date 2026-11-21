import assert from 'node:assert/strict';
import test from 'node:test';
import type OpenAI from 'openai';
import {
  classifyTurnDomains,
  selectScopedToolsForTurn,
  shapeToolObservationForLlm,
} from '../agent/context-engine.js';
import { clearSuiMarketCacheForTests } from './sui-market-intel.js';
import {
  buildApacheEChartsOption,
  buildOnChainEChartsLineSpec,
} from './sui-echarts-line.js';

test('buildApacheEChartsOption constructs valid Apache ECharts candlestick + volume and line/area/step options', () => {
  const baseSpec = {
    xAxisCategories: ['10:00', '11:00', '12:00', '13:00'],
    ohlcData: [
      [2.1, 2.18, 2.08, 2.21],
      [2.18, 2.14, 2.11, 2.2],
      [2.14, 2.26, 2.13, 2.29],
      [2.26, 2.31, 2.24, 2.35],
    ] as Array<[number, number, number, number]>,
    volumeData: [
      { value: 120_000, direction: 1 as const },
      { value: 95_000, direction: -1 as const },
      { value: 185_000, direction: 1 as const },
      { value: 210_000, direction: 1 as const },
    ],
    series: [
      {
        name: 'SUI Price (USD)',
        data: [2.18, 2.14, 2.26, 2.31],
        color: '#34d399',
        smooth: true,
        area: true,
        showMinMaxMarks: true,
      },
      {
        name: 'EMA 9',
        data: [null, 2.16, 2.21, 2.26],
        color: '#ff9429',
        smooth: true,
        area: false,
      },
    ],
    markLines: [{ label: 'R1 ($2.34)', yValue: 2.34, color: '#f43f5e' }],
    unit: 'USD',
  };

  // 1. Candlestick + Volume dual-grid mode (#chart-type-candlestick)
  const candleOpt = buildApacheEChartsOption({
    ...baseSpec,
    variant: 'candlestick',
    candlestickName: 'SUI/USD',
  });
  assert.equal(Array.isArray(candleOpt.grid), true);
  assert.equal((candleOpt.grid as any[]).length, 2);
  assert.equal(Array.isArray(candleOpt.xAxis), true);
  assert.equal((candleOpt.xAxis as any[]).length, 2);
  assert.equal(Array.isArray(candleOpt.yAxis), true);
  assert.equal((candleOpt.yAxis as any[]).length, 2);
  assert.equal(Array.isArray(candleOpt.series), true);
  assert.equal((candleOpt.series as any[])[0].type, 'candlestick');
  assert.deepEqual((candleOpt.series as any[])[0].data[0], [2.1, 2.18, 2.08, 2.21]);
  assert.equal((candleOpt.series as any[])[1].type, 'line');
  assert.equal((candleOpt.series as any[])[1].name, 'EMA 9');
  assert.equal((candleOpt.series as any[])[2].type, 'bar');
  assert.equal((candleOpt.series as any[])[2].name, 'Volume');
  assert.deepEqual((candleOpt.dataZoom as any[])[0].xAxisIndex, [0, 1]);

  // 2. Area line mode (#chart-type-line)
  const areaOpt = buildApacheEChartsOption({
    ...baseSpec,
    variant: 'area',
  });
  assert.equal((areaOpt.xAxis as any).type, 'category');
  assert.deepEqual((areaOpt.xAxis as any).data, ['10:00', '11:00', '12:00', '13:00']);
  assert.equal((areaOpt.series as any[])[0].type, 'line');
  assert.equal(Boolean((areaOpt.series as any[])[0].areaStyle), true);
  assert.equal(Boolean((areaOpt.series as any[])[0].markPoint), true);
  assert.equal(Boolean((areaOpt.series as any[])[0].markLine), true);

  // 3. Step line mode
  const stepOpt = buildApacheEChartsOption({
    ...baseSpec,
    variant: 'step',
  });
  assert.equal((stepOpt.series as any[])[0].step, 'end');
  assert.equal((stepOpt.series as any[])[0].smooth, false);
});

test('buildOnChainEChartsLineSpec builds token_price candlestick + EMA/Bollinger, Sui TVL, and bonding curve specs deterministically', async () => {
  clearSuiMarketCacheForTests();

  const mockFetch: typeof fetch = async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (url.includes('llama.fi/v2/historicalChainTvl/Sui')) {
      const points = Array.from({ length: 20 }, (_, i) => ({
        date: 1_760_000_000 + i * 86_400,
        tvl: 1_850_000_000 + i * 25_000_000,
      }));
      return new Response(JSON.stringify(points), { status: 200 });
    }

    if (
      !url.includes('/ohlcv/') &&
      (url.includes('/search/pools') || url.includes('/networks/sui-network/pools'))
    ) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'sui-network_0xpool_cetus_sui_usdc',
              attributes: {
                address: '0xpool_cetus_sui_usdc',
                name: 'SUI / USDC 0.05%',
                base_token_price_usd: '2.48',
                quote_token_price_usd: '1.00',
                reserve_in_usd: '18500000',
                volume_usd: { h1: '1400000', h24: '32000000' },
                price_change_percentage: { m5: '0.4', h1: '1.8', h6: '3.2', h24: '6.5' },
                transactions: {
                  h1: { buys: 420, sells: 310 },
                  h24: { buys: 8400, sells: 6900, buyers: 2100, sellers: 1850 },
                },
              },
              relationships: {
                dex: { data: { id: 'cetus' } },
                base_token: { data: { id: 'sui-network_0x2::sui::SUI' } },
                quote_token: { data: { id: 'sui-network_0xdba::usdc::USDC' } },
              },
            },
          ],
        }),
        { status: 200 }
      );
    }

    if (url.includes('/ohlcv/')) {
      // GeckoTerminal OHLCV format: [timestampSec, open, high, low, close, volume] descending
      const ohlcvList = Array.from({ length: 28 }, (_, idx) => {
        const chronologicalIdx = 27 - idx;
        const ts = 1_760_000_000 + chronologicalIdx * 3600;
        const open = Number((2.1 + chronologicalIdx * 0.015).toFixed(4));
        const close = Number((open + (chronologicalIdx % 3 === 0 ? -0.01 : 0.022)).toFixed(4));
        const high = Number((Math.max(open, close) + 0.018).toFixed(4));
        const low = Number((Math.min(open, close) - 0.014).toFixed(4));
        const vol = 150_000 + chronologicalIdx * 8_000;
        return [ts, open, high, low, close, vol];
      });
      return new Response(
        JSON.stringify({
          data: {
            attributes: {
              ohlcv_list: ohlcvList,
            },
          },
        }),
        { status: 200 }
      );
    }

    // Fallback spot price mock
    return new Response(
      JSON.stringify({
        sui: {
          usd: 2.48,
          usd_24h_change: 6.5,
          usd_24h_vol: 540_000_000,
          usd_market_cap: 8_200_000_000,
        },
      }),
      { status: 200 }
    );
  };

  // 1. Default token_price -> Stippled Terrain HUD (`stipple_terrain`) with full OHLC + Volume + EMA/Bollinger
  const candleSpec = await buildOnChainEChartsLineSpec({
    metric: 'token_price',
    asset: 'SUI',
    timeframe: '1h',
    points: 24,
    fetchFn: mockFetch,
  });

  assert.equal(candleSpec.kind, 'echarts_line_chart');
  assert.equal(candleSpec.metric, 'token_price');
  assert.equal(candleSpec.variant, 'stipple_terrain');
  assert.equal(candleSpec.xAxisCategories.length, 24);
  assert.equal(candleSpec.ohlcData?.length, 24);
  assert.equal(candleSpec.volumeData?.length, 24);

  // Verify explicit variant: 'candlestick' still builds candlestick series cleanly
  const explicitCandleSpec = await buildOnChainEChartsLineSpec({
    metric: 'token_price',
    asset: 'SUI',
    timeframe: '1h',
    variant: 'candlestick',
    points: 24,
    fetchFn: mockFetch,
  });
  assert.equal(explicitCandleSpec.variant, 'candlestick');
  assert.equal((explicitCandleSpec.echartsOption.series as any[])[0].type, 'candlestick');

  // Verify exact Apache ECharts [open, close, low, high] invariants on every candle
  for (const [open, close, low, high] of candleSpec.ohlcData!) {
    assert.ok(low <= Math.min(open, close), `Expected low (${low}) <= min(open, close)`);
    assert.ok(high >= Math.max(open, close), `Expected high (${high}) >= max(open, close)`);
  }

  // Verify aligned EMA 9 and EMA 21 overlays match xAxisCategories length
  const ema9Series = candleSpec.series.find((s) => s.name === 'EMA 9');
  const ema21Series = candleSpec.series.find((s) => s.name === 'EMA 21');
  assert.ok(ema9Series, 'Expected EMA 9 series overlay');
  assert.ok(ema21Series, 'Expected EMA 21 series overlay');
  assert.equal(ema9Series.data.length, 24);
  assert.equal(ema21Series.data.length, 24);
  assert.equal(ema9Series.data[0], null);
  assert.equal(typeof ema9Series.data[23], 'number');
  assert.equal(typeof ema21Series.data[23], 'number');
  assert.ok(candleSpec.markLines.length >= 2, 'Expected Bollinger / Pivot markLines');

  // 2. Sui DeFi TVL -> Area line chart
  const tvlSpec = await buildOnChainEChartsLineSpec({
    metric: 'sui_tvl',
    variant: 'area',
    points: 14,
    fetchFn: mockFetch,
  });

  assert.equal(tvlSpec.kind, 'echarts_line_chart');
  assert.equal(tvlSpec.metric, 'sui_tvl');
  assert.equal(tvlSpec.variant, 'area');
  assert.equal(tvlSpec.xAxisCategories.length, 14);
  assert.equal(tvlSpec.series[0]!.data.length, 14);

  // 3. Bonding curve -> Smoothed & Candlestick-capable spec
  const curveSpec = await buildOnChainEChartsLineSpec({
    metric: 'bonding_curve',
    asset: 'IWAL',
    variant: 'smoothed',
    points: 16,
    getLatestTokenFn: async () => ({
      token_symbol: 'IWAL',
      token_name: 'iWallet Protocol Token',
      coin_type: '0xabc::iwal::IWAL',
      package_id: '0xabc',
      treasury_cap_id: '0xcap',
      tunnel_object_id: '0xtunnel_iwal',
      creator_address: '0x111',
      status: 'ACTIVE_TUNNEL',
    }),
    getTunnelTradesFn: async () => [],
  });

  assert.equal(curveSpec.kind, 'echarts_line_chart');
  assert.equal(curveSpec.metric, 'bonding_curve');
  assert.equal(curveSpec.variant, 'smoothed');
  assert.equal(curveSpec.series[0]!.smooth, true);
  assert.ok(curveSpec.xAxisCategories.length >= 8);
  assert.equal(curveSpec.ohlcData?.length, curveSpec.xAxisCategories.length);
});

test('ContextEngine routes candlestick & line chart prompts to render_onchain_line_chart and compacts LLM observations', () => {
  for (const prompt of [
    'Show me a candlestick chart of SUI',
    'Plot 15m candles for CETUS',
    'Can you render an OHLCV chart for DEEP?',
    'Plot an ECharts line chart of Sui TVL over 30d',
  ]) {
    const domains = classifyTurnDomains(prompt);
    assert.ok(
      domains.has('chart_viz'),
      `Expected chart_viz domain for "${prompt}", got ${JSON.stringify([...domains])}`
    );
  }

  const mockTools: OpenAI.Chat.ChatCompletionTool[] = [
    {
      type: 'function',
      function: {
        name: 'get_agent_wallet_assets',
        description: 'Balance',
        parameters: { type: 'object', properties: {} },
      },
    },
    {
      type: 'function',
      function: {
        name: 'get_sui_price',
        description: 'Price',
        parameters: { type: 'object', properties: {} },
      },
    },
    {
      type: 'function',
      function: {
        name: 'render_onchain_line_chart',
        description: 'Chart',
        parameters: { type: 'object', properties: {} },
      },
    },
  ];

  const scoped = selectScopedToolsForTurn(
    mockTools,
    classifyTurnDomains('Show me a candlestick chart of SUI')
  );
  assert.ok(
    scoped.some((t) => t.type === 'function' && t.function.name === 'render_onchain_line_chart'),
    'Expected render_onchain_line_chart to be selected for chart_viz domain'
  );

  // Balance-only prompts must NOT pull chart_viz tools
  const balanceDomains = classifyTurnDomains('check my balance');
  assert.equal(balanceDomains.has('chart_viz'), false);

  const hugeRawObservation = JSON.stringify({
    kind: 'echarts_line_chart',
    chartId: 'chart-99',
    title: 'SUI/USD (1h)',
    subtitle: 'SUI / USDC on CETUS • 48 candles',
    metric: 'token_price',
    variant: 'candlestick',
    timeframe: '1h',
    unit: 'USD',
    xAxisCategories: Array.from({ length: 60 }, (_, i) => `T-${i}`),
    ohlcData: Array.from({ length: 60 }, () => [2.1, 2.2, 2.05, 2.25]),
    volumeData: Array.from({ length: 60 }, () => ({ value: 120000, direction: 1 })),
    series: [{ name: 'SUI Price (USD)', data: Array.from({ length: 60 }, (_, i) => 2 + i * 0.01) }],
    stats: {
      latest: 2.59,
      first: 2.0,
      min: 2.0,
      max: 2.59,
      changePct: 4.5,
      pointsCount: 60,
      source: 'CETUS',
    },
    echartsOption: { hugePayload: 'x'.repeat(5000) },
  });

  const shaped = shapeToolObservationForLlm('render_onchain_line_chart', hugeRawObservation);
  assert.ok(
    shaped.length < 650,
    `Expected shaped observation to strip giant echartsOption & ohlcData (<650 chars), got ${shaped.length}`
  );
  assert.equal(shaped.includes('hugePayload'), false);
  assert.equal(shaped.includes('echarts_line_chart'), true);
  assert.equal(shaped.includes('candlestick'), true);
});
