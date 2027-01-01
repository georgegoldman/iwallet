import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import {
  assembleAgentContextPacket,
  classifyTurnDomains,
  isPureLiveBalanceFastPathEligible,
  selectScopedToolsForTurn,
  shapeToolObservationForLlm,
} from '../agent/context-engine.js';
import type { AuthUser } from '../auth/user-context.js';
import { normalizeUserVoicePersona } from '../live-voice/voice-persona.js';
import { MCP_TOOLS, MCP_TOOLS_BY_NAME } from '../mcp/tools/index.js';
import { executeRenderDataVisualization } from '../mcp/tools/visualization.tool.js';
import {
  buildEChartsVisualizationSpec,
  computeBoxplotSummary,
  recommendChartType,
  sanitizeEChartsJsonValue,
} from './echarts-diagram.engine.js';
import { ECHARTS_DIAGRAM_TYPES, type RenderDataVisualizationInput } from './echarts-diagram.types.js';
import { autoSynthesizeVisualizationsFromSteps } from './auto-visualizer.service.js';

const TEST_USER: AuthUser = {
  address: '0x1111111111111111111111111111111111111111111111111111111111111111',
  gmail: 'tester@iwallet.sui',
  sub: 'sub-viz',
  kind: 'user',
  method: 'google',
  agentId: '0x2222222222222222222222222222222222222222222222222222222222222222',
  agentName: 'tester',
};

test('All 24 Apache ECharts 6 diagram types compile to valid, pure-JSON ECharts 6 options', () => {
  const cases: Array<{
    type: (typeof ECHARTS_DIAGRAM_TYPES)[number];
    input: RenderDataVisualizationInput;
    assertOption: (opt: Record<string, any>) => void;
  }> = [
    {
      type: 'line',
      input: {
        chartType: 'line',
        variant: 'step',
        title: 'Gas Price Step',
        categories: ['Mon', 'Tue', 'Wed', 'Thu'],
        series: [{ name: 'Gas', data: [750, 750, 900, 800] }],
      },
      assertOption: (o) => {
        assert.equal(o.series[0].type, 'line');
        assert.equal(o.series[0].step, 'end');
      },
    },
    {
      type: 'area',
      input: {
        chartType: 'area',
        variant: 'stacked',
        title: 'Stacked Liquidity',
        categories: ['Q1', 'Q2', 'Q3'],
        series: [
          { name: 'Cetus', data: [100, 140, 180] },
          { name: 'DeepBook', data: [60, 90, 130] },
        ],
      },
      assertOption: (o) => {
        assert.equal(o.series[0].type, 'line');
        assert.ok(o.series[0].areaStyle);
        assert.equal(o.series[0].stack, 'total');
      },
    },
    {
      type: 'bar',
      input: {
        chartType: 'bar',
        variant: 'waterfall',
        title: 'Monthly PnL Bridge',
        categories: ['Start', 'Swaps', 'Fees', 'Yield', 'Net'],
        series: [{ name: 'PnL', data: [1000, 350, -45, 120, 1425] }],
      },
      assertOption: (o) => {
        assert.equal(o.series.length, 3);
        assert.equal(o.series[1].type, 'bar');
      },
    },
    {
      type: 'pie',
      input: {
        chartType: 'pie',
        variant: 'rose',
        title: 'Portfolio Breakdown',
        items: [
          { name: 'SUI', value: 520 },
          { name: 'USDC', value: 300 },
          { name: 'DEEP', value: 180 },
        ],
      },
      assertOption: (o) => {
        assert.equal(o.series[0].type, 'pie');
        assert.equal(o.series[0].roseType, 'area');
      },
    },
    {
      type: 'scatter',
      input: {
        chartType: 'scatter',
        variant: 'beeswarm',
        title: 'DEX Execution Latency Swarm',
        scatterSeries: [
          {
            name: 'Cetus',
            data: [
              ['Cetus', 180],
              ['Cetus', 210],
              ['DeepBook', 120],
              ['DeepBook', 135],
            ],
          },
        ],
      },
      assertOption: (o) => {
        assert.equal(o.series[0].type, 'scatter');
        assert.equal(o.xAxis.jitter, 28);
      },
    },
    {
      type: 'candlestick',
      input: {
        chartType: 'candlestick',
        title: 'SOL/USD OHLC',
        ohlc: {
          categories: ['10:00', '11:00', '12:00'],
          candles: [
            [180, 184, 178, 186],
            [184, 182, 181, 187],
            [182, 190, 181, 192],
          ],
          volumes: [1200, 950, 1800],
        },
      },
      assertOption: (o) => {
        assert.equal(o.series[0].type, 'candlestick');
        assert.equal(o.series[1].type, 'bar');
      },
    },
    {
      type: 'radar',
      input: {
        chartType: 'radar',
        title: 'Token Scorecard',
        radarIndicators: [
          { name: 'Liquidity', max: 100 },
          { name: 'Volume', max: 100 },
          { name: 'Security', max: 100 },
          { name: 'Momentum', max: 100 },
        ],
        radarSeries: [
          { name: 'SUI', values: [92, 88, 95, 81] },
          { name: 'DEEP', values: [76, 82, 90, 74] },
        ],
      },
      assertOption: (o) => {
        assert.equal(o.series[0].type, 'radar');
        assert.equal(o.radar.indicator.length, 4);
      },
    },
    {
      type: 'boxplot',
      input: {
        chartType: 'boxplot',
        title: 'Daily Return Spread',
        boxplotGroups: [
          { name: 'SUI', values: [-3.2, -1.1, 0.4, 1.2, 2.0, 3.8, 14.5] },
          { name: 'DEEP', values: [-2.0, -0.5, 0.8, 1.5, 2.4, 3.1] },
        ],
      },
      assertOption: (o) => {
        assert.equal(o.series[0].type, 'boxplot');
        assert.equal(o.series[0].data.length, 2);
        // 14.5 should be detected as a Tukey outlier
        assert.equal(o.series[1].type, 'scatter');
        assert.equal(o.series[1].data.length, 1);
      },
    },
    {
      type: 'heatmap',
      input: {
        chartType: 'heatmap',
        title: 'Hourly Swap Activity',
        heatmap: {
          xLabels: ['00h', '06h', '12h', '18h'],
          yLabels: ['Mon', 'Tue'],
          cells: [
            [0, 0, 5],
            [1, 0, 12],
            [2, 1, 24],
            [3, 1, 18],
          ],
        },
      },
      assertOption: (o) => {
        assert.equal(o.series[0].type, 'heatmap');
        assert.ok(o.visualMap);
      },
    },
    {
      type: 'calendar',
      input: {
        chartType: 'calendar',
        title: 'Daily Vault Activity',
        calendar: {
          range: ['2026-01-01', '2026-03-31'],
          entries: [
            ['2026-01-12', 4],
            ['2026-02-05', 9],
            ['2026-03-19', 2],
          ],
        },
      },
      assertOption: (o) => {
        assert.equal(o.series[0].type, 'heatmap');
        assert.equal(o.series[0].coordinateSystem, 'calendar');
        assert.ok(o.calendar);
      },
    },
    {
      type: 'graph',
      input: {
        chartType: 'graph',
        variant: 'force',
        title: 'Whale Wallet Cluster',
        nodes: [
          { name: 'Vault A', value: 100, category: 'Core' },
          { name: 'Cetus Pool', value: 80, category: 'DEX' },
          { name: 'Vault B', value: 60, category: 'Core' },
        ],
        links: [
          { source: 'Vault A', target: 'Cetus Pool', value: 50 },
          { source: 'Cetus Pool', target: 'Vault B', value: 45 },
        ],
      },
      assertOption: (o) => {
        assert.equal(o.series[0].type, 'graph');
        assert.equal(o.series[0].layout, 'force');
      },
    },
    {
      type: 'lines',
      input: {
        chartType: 'lines',
        title: 'Liquidity Route Vectors',
        lines: [
          { fromName: 'Vault', toName: 'Cetus', coords: [[0, 0], [5, 8]], value: 120 },
          { fromName: 'Cetus', toName: 'DeepBook', coords: [[5, 8], [10, 4]], value: 90 },
        ],
      },
      assertOption: (o) => {
        assert.equal(o.series[0].type, 'lines');
        assert.equal(o.series[0].coordinateSystem, 'cartesian2d');
      },
    },
    {
      type: 'tree',
      input: {
        chartType: 'tree',
        variant: 'radial',
        title: 'iWallet Protocol Tree',
        tree: {
          name: 'iWallet',
          children: [
            { name: 'Sui Rail', children: [{ name: 'DeepBook' }, { name: 'Cetus' }] },
            { name: 'Solana Rail', children: [{ name: 'Jupiter' }, { name: 'Squads' }] },
          ],
        },
      },
      assertOption: (o) => {
        assert.equal(o.series[0].type, 'tree');
        assert.equal(o.series[0].layout, 'radial');
      },
    },
    {
      type: 'treemap',
      input: {
        chartType: 'treemap',
        title: 'Sui DeFi TVL Map',
        tree: {
          name: 'Sui DeFi',
          children: [
            { name: 'Suilend', value: 420 },
            { name: 'NAVI', value: 380 },
            { name: 'Cetus', value: 210 },
          ],
        },
      },
      assertOption: (o) => {
        assert.equal(o.series[0].type, 'treemap');
      },
    },
    {
      type: 'sunburst',
      input: {
        chartType: 'sunburst',
        title: 'Multi-Chain Asset Hierarchy',
        tree: {
          name: 'Holdings',
          children: [
            { name: 'Sui', children: [{ name: 'SUI', value: 500 }, { name: 'DEEP', value: 200 }] },
            { name: 'Solana', children: [{ name: 'SOL', value: 400 }, { name: 'JUP', value: 150 }] },
          ],
        },
      },
      assertOption: (o) => {
        assert.equal(o.series[0].type, 'sunburst');
      },
    },
    {
      type: 'parallel',
      input: {
        chartType: 'parallel',
        title: 'Pool Comparison Parallel Axes',
        parallel: {
          axes: [
            { name: 'APY %', min: 0, max: 50 },
            { name: 'TVL $M', min: 0, max: 100 },
            { name: 'Risk', categories: ['Low', 'Med', 'High'] },
          ],
          series: [
            { name: 'Pools', rows: [[12, 85, 'Low'], [28, 34, 'Med'], [45, 8, 'High']] },
          ],
        },
      },
      assertOption: (o) => {
        assert.equal(o.series[0].type, 'parallel');
        assert.equal(o.parallelAxis.length, 3);
      },
    },
    {
      type: 'sankey',
      input: {
        chartType: 'sankey',
        title: 'Monthly Cashflow',
        links: [
          { source: 'Salary', target: 'iWallet Vault', value: 5000 },
          { source: 'iWallet Vault', target: 'Safe Harbor Yield', value: 2500 },
          { source: 'iWallet Vault', target: 'Team Payroll', value: 1500 },
          { source: 'iWallet Vault', target: 'Liquid USDC', value: 1000 },
        ],
      },
      assertOption: (o) => {
        assert.equal(o.series[0].type, 'sankey');
        assert.equal(o.series[0].links.length, 4);
      },
    },
    {
      type: 'chord',
      input: {
        chartType: 'chord',
        title: 'Cross-Pair Token Swap Flows',
        links: [
          { source: 'SUI', target: 'USDC', value: 420 },
          { source: 'USDC', target: 'DEEP', value: 180 },
          { source: 'DEEP', target: 'SUI', value: 140 },
        ],
      },
      assertOption: (o) => {
        assert.equal(o.series[0].type, 'chord');
        assert.equal(o.series[0].links.length, 3);
      },
    },
    {
      type: 'funnel',
      input: {
        chartType: 'funnel',
        title: 'Swap Conversion Pipeline',
        items: [
          { name: 'Quotes Requested', value: 1000 },
          { name: 'Risk Guard Passed', value: 860 },
          { name: 'ZK Proof Verified', value: 820 },
          { name: 'Settled On-Chain', value: 810 },
        ],
      },
      assertOption: (o) => {
        assert.equal(o.series[0].type, 'funnel');
        assert.equal(o.series[0].data.length, 4);
      },
    },
    {
      type: 'gauge',
      input: {
        chartType: 'gauge',
        variant: 'grade',
        title: 'Rug Risk & Confidence Meter',
        gaugeItems: [
          { name: 'Safety Score', value: 82, min: 0, max: 100, unit: '%' },
          { name: 'Cap Used', value: 35, min: 0, max: 100, unit: '%' },
        ],
      },
      assertOption: (o) => {
        assert.equal(o.series.length, 2);
        assert.equal(o.series[0].type, 'gauge');
      },
    },
    {
      type: 'pictorial_bar',
      input: {
        chartType: 'pictorial_bar',
        variant: 'dotted',
        title: 'Protocol Score Sculpted Bars',
        categories: ['Suilend', 'NAVI', 'Cetus'],
        series: [{ name: 'Score', data: [91, 87, 84] }],
      },
      assertOption: (o) => {
        assert.equal(o.series[0].type, 'pictorialBar');
        assert.equal(o.series[0].symbolRepeat, true);
      },
    },
    {
      type: 'theme_river',
      input: {
        chartType: 'theme_river',
        title: 'DEX Market Share Stream',
        riverData: [
          { date: '2026-01-01', value: 45, theme: 'Cetus' },
          { date: '2026-02-01', value: 52, theme: 'Cetus' },
          { date: '2026-01-01', value: 30, theme: 'DeepBook' },
          { date: '2026-02-01', value: 41, theme: 'DeepBook' },
        ],
      },
      assertOption: (o) => {
        assert.equal(o.series[0].type, 'themeRiver');
        assert.ok(o.singleAxis);
      },
    },
    {
      type: 'matrix',
      input: {
        chartType: 'matrix',
        title: 'Asset Correlation Matrix',
        matrix: {
          xLabels: ['SUI', 'SOL', 'BTC'],
          yLabels: ['SUI', 'SOL', 'BTC'],
          cells: [
            { x: 'SUI', y: 'SUI', value: 1 },
            { x: 'SUI', y: 'SOL', value: 0.78 },
            { x: 'SUI', y: 'BTC', value: 0.64 },
          ],
        },
      },
      assertOption: (o) => {
        assert.ok(o.matrix);
        assert.equal(o.series[0].type, 'heatmap');
        assert.equal(o.series[0].coordinateSystem, 'matrix');
      },
    },
    {
      type: 'combo',
      input: {
        chartType: 'combo',
        title: 'TVL vs APY Combo',
        unit: '% APY',
        secondaryUnit: '$M TVL',
        categories: ['Suilend', 'NAVI', 'Scallop'],
        series: [
          { name: 'APY %', type: 'bar', yAxisIndex: 0, data: [8.5, 7.2, 6.9] },
          { name: 'TVL $M', type: 'line', yAxisIndex: 1, data: [420, 380, 190] },
        ],
      },
      assertOption: (o) => {
        assert.equal(o.series[0].type, 'bar');
        assert.equal(o.series[1].type, 'line');
        assert.equal(Array.isArray(o.yAxis), true);
        assert.equal(o.yAxis.length, 2);
      },
    },
  ];

  // Confirm every single one of the 24 ECHARTS_DIAGRAM_TYPES is covered
  assert.equal(cases.length, ECHARTS_DIAGRAM_TYPES.length);
  assert.deepEqual(
    cases.map((c) => c.type).sort(),
    [...ECHARTS_DIAGRAM_TYPES].sort()
  );

  for (const tc of cases) {
    const spec = buildEChartsVisualizationSpec(tc.input);
    assert.equal(spec.kind, 'echarts_visualization');
    assert.equal(spec.chartType, tc.type);
    assert.ok(spec.chartId.startsWith(`echarts-${tc.type}-`));
    // Must survive strict JSON roundtrip cleanly
    const roundtrip = JSON.parse(JSON.stringify(spec.echartsOption));
    tc.assertOption(roundtrip);
  }
});

test('recommendChartType selects the right Apache ECharts diagram for each conversation automatically', () => {
  assert.equal(
    recommendChartType({
      chartType: 'auto',
      conversationContext: 'Show my portfolio allocation breakdown',
      items: [
        { name: 'SUI', value: 400 },
        { name: 'USDC', value: 300 },
        { name: 'DEEP', value: 100 },
      ],
    }).chartType,
    'pie'
  );

  assert.equal(
    recommendChartType({
      chartType: 'auto',
      conversationContext: 'Visualize my cashflow from salary to vault and payroll',
      links: [
        { source: 'Salary', target: 'Vault', value: 1000 },
        { source: 'Vault', target: 'Payroll', value: 400 },
      ],
    }).chartType,
    'sankey'
  );

  assert.equal(
    recommendChartType({
      chartType: 'auto',
      conversationContext: 'Show bilateral swap chord flows between SUI, USDC, and DEEP',
      links: [{ source: 'SUI', target: 'USDC', value: 200 }],
    }).chartType,
    'chord'
  );

  assert.equal(
    recommendChartType({
      chartType: 'auto',
      conversationContext: 'Show whale wallet cluster network graph',
      links: [{ source: 'W1', target: 'W2', value: 50 }],
    }).chartType,
    'graph'
  );

  assert.equal(
    recommendChartType({
      chartType: 'auto',
      conversationContext: 'Show conversion funnel for swap pipeline',
      items: [
        { name: 'Quotes', value: 100 },
        { name: 'Filled', value: 85 },
      ],
    }).chartType,
    'funnel'
  );

  assert.equal(
    recommendChartType({
      chartType: 'auto',
      conversationContext: 'Show rug risk score gauge meter',
      items: [{ name: 'Risk Score', value: 78 }],
    }).chartType,
    'gauge'
  );

  assert.equal(
    recommendChartType({
      chartType: 'auto',
      conversationContext: 'Show Sui DeFi TVL treemap',
      tree: { name: 'DeFi', children: [{ name: 'Suilend', value: 400 }] },
    }).chartType,
    'treemap'
  );

  assert.equal(
    recommendChartType({
      chartType: 'auto',
      conversationContext: 'Show concentric sunburst of holdings',
      tree: { name: 'Holdings', children: [{ name: 'Sui', value: 400 }] },
    }).chartType,
    'sunburst'
  );

  const summary = computeBoxplotSummary([10, 12, 14, 15, 16, 18, 20, 60]);
  assert.equal(summary.summary.length, 5);
  assert.deepEqual(summary.outliers, [60]);
});

test('Security sanitizer strips prototype pollution, functions, and script markup', () => {
  const dirty = JSON.parse(
    '{"__proto__":{"polluted":true},"title":{"text":"<script>alert(1)</script>Safe"},"nested":{"constructor":"bad","ok":42}}'
  );
  dirty.fn = () => 'nope';
  dirty.renderItem = 'function() { return eval("1"); }';

  const clean = sanitizeEChartsJsonValue(dirty) as Record<string, any>;
  assert.equal(Object.prototype.hasOwnProperty.call(clean, '__proto__'), false);
  assert.equal(clean.fn, undefined);
  assert.equal(clean.renderItem, undefined);
  assert.equal(clean.title.text, 'alert(1)Safe');
  assert.equal(clean.nested.ok, 42);
  assert.equal(Object.prototype.hasOwnProperty.call(clean.nested, 'constructor'), false);
});

test('Live on-chain presets hydrate into valid Apache ECharts 6 specs via executeRenderDataVisualization', async () => {
  // 1. Portfolio Allocation Donut + Alternate Views
  const portRes = await executeRenderDataVisualization(
    { preset: 'portfolio_allocation' },
    TEST_USER,
    {
      findAgentFn: async () => ({ identity_id: TEST_USER.agentId, name: 'tester' } as any),
      getPortfolioFn: async () => ({
        suinsName: 'tester.iwallet.sui',
        sui: { formattedBalance: '100 SUI' },
        usdc: { formattedBalance: '250 USDC' },
        tokens: [{ symbol: 'DEEP', formattedBalance: '500 DEEP', usdValue: 85 }],
      }),
      getSuiPriceFn: async () => ({ priceUsd: 3.2 } as any),
    }
  );
  assert.notEqual(portRes.isError, true);
  const portSpec = JSON.parse(portRes.content[0]!.text);
  assert.equal(portSpec.kind, 'echarts_visualization');
  assert.equal(portSpec.chartType, 'pie');
  assert.equal(portSpec.variant, 'donut');
  assert.equal(portSpec.echartsOption.series[0].data.length, 3);
  assert.ok(Array.isArray(portSpec.alternateViews) && portSpec.alternateViews.length >= 3);

  // 2. DeepBook Orderbook Depth Funnel
  const bookRes = await executeRenderDataVisualization(
    { preset: 'orderbook_funnel', asset: 'SUI' },
    TEST_USER,
    {
      getOrderBookFn: async () => ({
        poolKey: 'SUI_DBUSDC',
        poolAddress: '0xpool',
        baseCoin: 'SUI',
        quoteCoin: 'DBUSDC',
        midPrice: 3.2,
        bestBid: 3.19,
        bestAsk: 3.21,
        spread: 0.02,
        spreadBps: 62.5,
        whitelisted: true,
        bookParams: null,
        tradeParams: null,
        bids: [
          { price: 3.19, quantity: 500 },
          { price: 3.18, quantity: 900 },
        ],
        asks: [
          { price: 3.21, quantity: 450 },
          { price: 3.22, quantity: 800 },
        ],
      }),
    }
  );
  const bookSpec = JSON.parse(bookRes.content[0]!.text);
  assert.equal(bookSpec.chartType, 'funnel');
  assert.equal(bookSpec.echartsOption.series[0].data.length, 4);

  // 3. Vault Activity Calendar Heatmap
  const calRes = await executeRenderDataVisualization(
    { preset: 'vault_activity_calendar' },
    TEST_USER,
    {
      getTransfersFn: async () => [
        { created_at: '2026-12-10T10:00:00Z', amount_human: '5', asset_symbol: 'SUI' },
        { created_at: '2026-12-10T14:00:00Z', amount_human: '2', asset_symbol: 'SUI' },
        { created_at: '2026-12-12T09:00:00Z', amount_human: '10', asset_symbol: 'USDC' },
      ] as any,
    }
  );
  const calSpec = JSON.parse(calRes.content[0]!.text);
  assert.equal(calSpec.chartType, 'calendar');
  assert.equal(calSpec.echartsOption.series[0].coordinateSystem, 'calendar');
});

test('ContextEngine routes all visualization prompts cleanly, supports Solana charts, preserves isolation, and compacts observations', () => {
  // 1. All diagram keywords classify into chart_viz
  for (const prompt of [
    'Show my portfolio breakdown as a donut chart',
    'Draw a sankey diagram of my vault cashflow',
    'Build a radar chart comparing SUI and DEEP',
    'Show a treemap of top Sui DeFi TVL',
    'Plot a calendar heatmap of my transactions',
    'Render a chord diagram of swap pair flows',
    'Create a boxplot of daily return distributions',
    'Show a funnel chart of DeepBook liquidity depth',
    'Show a rug risk gauge meter for BONK on Solana',
    'Build a correlation matrix for SUI, SOL, and BTC',
    'Create a sunburst chart of my multi-chain holdings',
    'Draw a theme river streamgraph of DEX volume share',
    'Plot a beeswarm scatter of execution latencies',
  ]) {
    const domains = classifyTurnDomains(prompt);
    assert.ok(domains.has('chart_viz'), `Expected chart_viz for "${prompt}", got ${JSON.stringify([...domains])}`);
  }

  // 2. Pure balance query must NOT trigger chart_viz, and donut portfolio ask must NOT trigger plain-text balance fast-path
  assert.equal(classifyTurnDomains('check my balance').has('chart_viz'), false);
  assert.equal(isPureLiveBalanceFastPathEligible('check my balance'), true);
  assert.equal(isPureLiveBalanceFastPathEligible('Show my portfolio breakdown as a donut chart'), false);

  // 3. Tool catalog converts cleanly to OpenAI JSON Schema and mounts render_data_visualization on Solana+chart turns
  const fullOpenAiTools = MCP_TOOLS.map((t) => ({
    type: 'function' as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: z.toJSONSchema(z.object(t.schema)) as Record<string, unknown>,
    },
  }));
  const vizToolDef = MCP_TOOLS_BY_NAME.get('render_data_visualization');
  assert.ok(vizToolDef);
  assert.equal(vizToolDef.readOnly, true);
  assert.equal(vizToolDef.risk, 'R');

  const stellarChartPrompt = 'Show a price comparison chart for XLM on Stellar';
  const stellarChartDomains = classifyTurnDomains(stellarChartPrompt);
  assert.equal(stellarChartDomains.has('stellar_rail'), true);
  assert.equal(stellarChartDomains.has('chart_viz'), true);
  const stellarChartTools = selectScopedToolsForTurn(fullOpenAiTools, stellarChartDomains, stellarChartPrompt);
  const stellarChartNames = stellarChartTools.map((t) => (t.type === 'function' ? t.function.name : ''));
  assert.ok(stellarChartNames.includes('render_data_visualization'));
  assert.equal(stellarChartNames.includes('render_onchain_line_chart'), false); // Sui-only tool stays excluded

  // 4. Context packet stays compact and includes Apache ECharts 6 guidance when chart_viz is active
  const persona = normalizeUserVoicePersona({});
  const chartPacket = assembleAgentContextPacket({
    agentCallName: 'iwallet',
    agentPronunciation: 'i wallet',
    suinsName: 'tester.iwallet.sui',
    identityId: TEST_USER.agentId!,
    custodyMode: 'agent-seal',
    parentDomain: 'iwallet.sui',
    voicePersona: persona,
    domains: classifyTurnDomains('Show a sankey diagram of my cashflow'),
    groundedAliases: [],
    memoryPromptBlock: '',
  });
  assert.match(chartPacket, /render_data_visualization/);
  assert.match(chartPacket, /Apache ECharts 6/);

  // 5. Observation shaping strips giant echartsOption & alternateViews (<650 chars)
  const hugeVizRaw = JSON.stringify({
    kind: 'echarts_visualization',
    chartId: 'echarts-sankey-1234',
    chartType: 'sankey',
    variant: 'default',
    title: 'Vault Cashflow',
    subtitle: 'Recent Corridors',
    unit: 'USD',
    source: 'iWallet Ledger',
    summaryStats: [{ label: 'LINKS', value: '12' }],
    echartsOption: { giantPayload: 'x'.repeat(8000) },
    alternateViews: [{ id: 'chord:default', label: 'CHORD', option: { giantAlt: 'y'.repeat(5000) } }],
  });
  const shaped = shapeToolObservationForLlm('render_data_visualization', hugeVizRaw);
  assert.ok(shaped.length < 650, `Expected shaped viz observation <650 chars, got ${shaped.length}`);
  assert.equal(shaped.includes('giantPayload'), false);
  assert.equal(shaped.includes('giantAlt'), false);
  assert.equal(shaped.includes('echarts_visualization'), true);
});

test('autoSynthesizeVisualizationsFromSteps autonomously creates comprehensive multi-view ECharts 6 diagrams without explicit chart requests', () => {
  // 1. Multi-asset wallet query ("How is my wallet looking?") -> auto Donut + Rose/Treemap/Bar
  const walletCharts = autoSynthesizeVisualizationsFromSteps(
    [
      {
        tool: 'get_agent_wallet_assets',
        args: {},
        result: JSON.stringify({
          suinsName: 'tester.iwallet.sui',
          sui: { formattedBalance: '100 SUI', usdValue: 320 },
          usdc: { formattedBalance: '250 USDC' },
          tokens: [{ symbol: 'DEEP', formattedBalance: '1000 DEEP', usdValue: 180 }],
        }),
      },
    ],
    [],
    'How is my wallet looking?'
  );
  assert.equal(walletCharts.length, 1);
  assert.equal(walletCharts[0]!.chartType, 'pie');
  assert.equal(walletCharts[0]!.variant, 'donut');
  assert.ok((walletCharts[0]!.alternateViews?.length || 0) >= 3);

  // Single-asset balance or explicit address query stays clean (0 charts)
  assert.equal(
    autoSynthesizeVisualizationsFromSteps(
      [
        {
          tool: 'get_agent_wallet_assets',
          args: {},
          result: JSON.stringify({
            sui: { formattedBalance: '10 SUI' },
            usdc: { formattedBalance: '0 USDC' },
            tokens: [],
          }),
        },
      ],
      [],
      'What is my balance?'
    ).length,
    0
  );
  assert.equal(
    autoSynthesizeVisualizationsFromSteps(
      [
        {
          tool: 'get_agent_wallet_assets',
          args: {},
          result: JSON.stringify({
            sui: { formattedBalance: '10 SUI', usdValue: 32 },
            usdc: { formattedBalance: '50 USDC' },
            tokens: [],
          }),
        },
      ],
      [],
      'What is my deposit address?'
    ).length,
    0
  );

  // 2. Natural "How is the Sui DeFi market looking?" -> multi-perspective Treemap + Movers + Bubble + Sunburst
  const marketCharts = autoSynthesizeVisualizationsFromSteps(
    [
      {
        tool: 'monitor_sui_market',
        args: { category: 'defi_tvl' },
        result: JSON.stringify({
          category: 'defi_tvl',
          marketPulse: { sentiment: 'BULLISH', suiChainTvlUsd: 1_900_000_000 },
          topDefiProtocols: [
            { name: 'Suilend', category: 'Lending', tvlUsd: 520_000_000 },
            { name: 'NAVI', category: 'Lending', tvlUsd: 430_000_000 },
            { name: 'Cetus', category: 'DEX', tvlUsd: 260_000_000 },
          ],
          pools: [
            { pairName: 'SUI/USDC', dex: 'cetus', baseSymbol: 'SUI', liquidityUsd: 18_000_000, volume24hUsd: 35_000_000, change24hPct: 5.4 },
            { pairName: 'DEEP/SUI', dex: 'deepbook', baseSymbol: 'DEEP', liquidityUsd: 8_000_000, volume24hUsd: 14_000_000, change24hPct: -2.1 },
            { pairName: 'WAL/SUI', dex: 'cetus', baseSymbol: 'WAL', liquidityUsd: 5_000_000, volume24hUsd: 9_000_000, change24hPct: 11.2 },
          ],
        }),
      },
    ],
    [],
    'How is the Sui DeFi market looking?'
  );
  assert.equal(marketCharts.length, 1);
  assert.equal(marketCharts[0]!.chartType, 'treemap');
  const marketViewLabels = (marketCharts[0]!.alternateViews || []).map((v) => v.label);
  assert.ok(marketViewLabels.includes('TVL MAP'));
  assert.ok(marketViewLabels.includes('24H MOVERS'));
  assert.ok(marketViewLabels.includes('LIQ vs VOL'));
  assert.ok(marketViewLabels.includes('SUNBURST'));

  // 3. Natural "Analyze SUI" -> Factor Radar + Signal Gauges + Slippage Curve
  const taCharts = autoSynthesizeVisualizationsFromSteps(
    [
      {
        tool: 'analyze_sui_market',
        args: { asset: 'SUI' },
        result: JSON.stringify({
          asset: 'SUI',
          dex: 'cetus',
          timeframe: '1h',
          spotPriceUsd: 3.42,
          technicalAnalysis: { trendAlignment: 'BULLISH_STACK', rsi14: 61, confluenceScore: 48 },
          liquidityAndOrderFlow: { liquidityUsd: 18_000_000, volumeToLiquidityRatio: 1.8, buyPressure24hPct: 59 },
          slippageEstimates: [
            { tradeSizeUsd: 100, estimatedPriceImpactPct: 0.05 },
            { tradeSizeUsd: 1000, estimatedPriceImpactPct: 0.14 },
            { tradeSizeUsd: 5000, estimatedPriceImpactPct: 0.42 },
          ],
        }),
      },
    ],
    [],
    'Analyze SUI'
  );
  assert.equal(taCharts.length, 1);
  assert.equal(taCharts[0]!.chartType, 'radar');
  assert.deepEqual(
    (taCharts[0]!.alternateViews || []).map((v) => v.label),
    ['FACTOR RADAR', 'SIGNAL GAUGES', 'SLIPPAGE CURVE']
  );

  // 4. Natural "Check DEEP due diligence on Sui" -> Risk Gauges + Audit Radar + Top Pools + Holders + Comparables
  const ddCharts = autoSynthesizeVisualizationsFromSteps(
    [
      {
        tool: 'sui_token_due_diligence',
        args: { query: 'DEEP' },
        result: JSON.stringify({
          ok: true,
          verdict: 'ALLOW',
          riskScore: 18,
          token: {
            symbol: 'DEEP',
            priceUsd: 0.14,
            priceChange24hPct: 7.5,
            totalReserveUsd: 14_000_000,
            volume24hUsd: 82_000_000,
            gtScore: 86,
            top10HolderPct: 24,
            ohlcvVolatilityPct24h: 12,
            topPools: [
              { dex: 'cetus', name: 'DEEP/SUI', reserveUsd: 9_000_000, volume24hUsd: 52_000_000, buys24h: 4000, sells24h: 3200 },
              { dex: 'deepbook', name: 'DEEP/USDC', reserveUsd: 5_000_000, volume24hUsd: 30_000_000, buys24h: 2400, sells24h: 2100 },
            ],
            topHolders: [
              { rank: 1, address: 'AAA111', label: 'Binance', percentage: 11.4 },
              { rank: 2, address: 'BBB222', label: 'Cetus Vault', percentage: 6.2 },
            ],
            categoryComparables: {
              peers: [
                { symbol: 'WAL', priceChange24hPct: 4.1 },
                { symbol: 'CETUS', priceChange24hPct: -1.8 },
              ],
            },
          },
        }),
      },
    ],
    [],
    'Check DEEP due diligence on Sui'
  );
  assert.equal(ddCharts.length, 1);
  assert.equal(ddCharts[0]!.chartType, 'gauge');
  assert.deepEqual(
    (ddCharts[0]!.alternateViews || []).map((v) => v.label),
    ['RISK GAUGES', 'AUDIT RADAR', 'TOP POOLS', 'HOLDERS', 'COMPARABLES']
  );

  // 5. Natural "Check price sanity for swapping 1 SUI to DEEP" -> Spread Gauge + Benchmark vs Quote Bar
  const guardCharts = autoSynthesizeVisualizationsFromSteps(
    [
      {
        tool: 'sui_price_guard',
        args: { inputToken: 'SUI', outputToken: 'DEEP', amountIn: 1 },
        result: JSON.stringify({
          ok: true,
          verdict: 'BLOCK',
          inputSymbol: 'SUI',
          outputSymbol: 'DEEP',
          expectedOutputAtCoingecko: 185.2,
          quotedOutputAmount: 170.4,
          quoteSource: 'Cetus',
          deviationBps: -800,
          maxAllowedDeviationBps: 150,
        }),
      },
    ],
    [],
    'Check price sanity for swapping 1 SUI to DEEP with 8% bad quote'
  );
  assert.equal(guardCharts.length, 1);
  assert.equal(guardCharts[0]!.chartType, 'gauge');
  assert.deepEqual(
    (guardCharts[0]!.alternateViews || []).map((v) => v.label),
    ['SPREAD GAUGE', 'BENCHMARK vs QUOTE']
  );

  // 6. Multi-token analyze_sui_market steps fuse into a single comparative multi-asset chart
  const multiTaCharts = autoSynthesizeVisualizationsFromSteps(
    [
      {
        tool: 'analyze_sui_market',
        args: { asset: 'SUI' },
        result: JSON.stringify({
          asset: 'SUI',
          spotPriceUsd: 3.4,
          priceChange24hPct: 4.5,
          technicalAnalysis: { rsi14: 61, trendAlignment: 'BULLISH_STACK', confluenceScore: 42 },
          liquidityAndOrderFlow: { buyPressure24hPct: 62, liquidityUsd: 4_500_000, volumeToLiquidityRatio: 1.4 },
        }),
      },
      {
        tool: 'analyze_sui_market',
        args: { asset: 'DEEP' },
        result: JSON.stringify({
          asset: 'DEEP',
          spotPriceUsd: 0.18,
          priceChange24hPct: -2.1,
          technicalAnalysis: { rsi14: 44, trendAlignment: 'CONSOLIDATING', confluenceScore: 10 },
          liquidityAndOrderFlow: { buyPressure24hPct: 48, liquidityUsd: 1_800_000, volumeToLiquidityRatio: 0.9 },
        }),
      },
    ],
    [],
    'Compare SUI and DEEP DEX technicals'
  );
  assert.equal(multiTaCharts.length, 1);
  assert.match(multiTaCharts[0]!.title, /SUI \/ DEEP/);
  assert.deepEqual(
    (multiTaCharts[0]!.alternateViews || []).map((v) => v.label),
    ['24H CHANGE %', 'FACTOR RADAR', 'LIQUIDITY ($M)']
  );

  // 7. get_funding_rates populates real annualized APR, 8h bps, and Open Interest bars from PerpMarketRate fields
  const perpsFundingCharts = autoSynthesizeVisualizationsFromSteps(
    [
      {
        tool: 'get_funding_rates',
        args: { symbol: 'ETH-PERP', chain: 'all' },
        result: JSON.stringify({
          network: 'mainnet',
          chain: 'all',
          rates: [
            {
              protocol: 'bluefin_perps',
              protocolLabel: 'Bluefin Perps (Sui)',
              chain: 'sui',
              symbol: 'ETH-PERP',
              markPriceUsd: 1540.3,
              fundingRate8hPct: 0.008,
              annualizedFundingPct: 8.76,
              openInterestUsd: 1_040_660_980,
            },
            {
              protocol: 'jupiter_perps',
              protocolLabel: 'Jupiter Perps (Solana)',
              chain: 'solana',
              symbol: 'ETH-PERP',
              markPriceUsd: 1540.3,
              fundingRate8hPct: 0.008,
              annualizedFundingPct: 8.76,
              openInterestUsd: 1_040_660_980,
            },
          ],
        }),
      },
    ],
    [],
    'Show live perps funding, risk analysis, and liquidation levels for ETH-PERP on sui.'
  );
  assert.equal(perpsFundingCharts.length, 1);
  assert.equal(perpsFundingCharts[0]!.source, 'Multi-Chain Perps Router');
  const primarySeriesData = (perpsFundingCharts[0]!.echartsOption?.series?.[0]?.data || []) as any[];
  const numericValues = primarySeriesData.map((d) =>
    typeof d === 'number' ? d : Number(d?.value ?? 0)
  );
  assert.ok(
    numericValues.length === 2 && numericValues.every((v) => Math.abs(v - 8.76) < 0.01),
    `Expected non-zero 8.76% annualized funding bars, got: ${JSON.stringify(numericValues)}`
  );
  assert.deepEqual(
    (perpsFundingCharts[0]!.alternateViews || []).map((v) => v.label),
    ['ANNUALIZED APR', '8H RATE (BPS)', 'OPEN INTEREST']
  );

  // 8. Restraint: zero duplicates when an explicit chart already exists, and zero spam on simple sends
  assert.equal(
    autoSynthesizeVisualizationsFromSteps(
      [{ tool: 'analyze_sui_market', args: {}, result: JSON.stringify({ asset: 'SUI', technicalAnalysis: { rsi14: 55 } }) }],
      [taCharts[0]!],
      'Analyze SUI'
    ).length,
    0
  );
  assert.equal(
    autoSynthesizeVisualizationsFromSteps(
      [{ tool: 'send_asset', args: { amount: 2, asset: 'SUI' }, result: JSON.stringify({ status: 'CONFIRMED', digest: 'abc' }) }],
      [],
      'Send 2 SUI to @david'
    ).length,
    0
  );
});

test('recommendChartType is strictly context-driven and never picks random pie charts for odds, scores, or comparisons', () => {
  // 1. Binary prediction bet odds must use bar (never pie/donut)
  const binaryOdds = recommendChartType({
    chartType: 'auto',
    conversationContext: 'Compare YES and NO implied odds for Heat vs Thunder bet on Polymarket',
    unit: '%',
    items: [
      { name: 'YES', value: 55 },
      { name: 'NO', value: 45 },
    ],
  });
  assert.equal(binaryOdds.chartType, 'bar');

  // 2. Multi-outcome contenders must use horizontal bar (never pie)
  const multiOutcome = recommendChartType({
    chartType: 'auto',
    conversationContext: 'Show multi-outcome championship betting probabilities',
    unit: '%',
    items: [
      { name: 'Oklahoma City Thunder', value: 42 },
      { name: 'Boston Celtics', value: 31 },
      { name: 'Denver Nuggets', value: 18 },
      { name: 'New York Knicks', value: 9 },
    ],
  });
  assert.equal(multiOutcome.chartType, 'bar');
  assert.equal(multiOutcome.variant, 'horizontal');

  // 3. 6-factor quantitative grading breakdown must use radar
  const sixFactor = recommendChartType({
    chartType: 'auto',
    conversationContext: 'Show 6-factor risk profile grading factors for this Polymarket bet',
    items: [
      { name: 'Liquidity', value: 92 },
      { name: 'Momentum', value: 78 },
      { name: 'Asymmetry', value: 84 },
      { name: 'Timing', value: 71 },
      { name: 'Spread', value: 90 },
      { name: 'Clarity', value: 95 },
    ],
  });
  assert.equal(sixFactor.chartType, 'radar');

  // 4. Non-time categorical series comparisons must default to bar (never connecting unrelated categories with a line)
  const categoricalCompare = recommendChartType({
    chartType: 'auto',
    conversationContext: 'Compare Polymarket markets on volume and liquidity',
    categories: ['Heat vs Thunder', 'BTC > $120K', 'Fed Rate Cut'],
    series: [
      { name: 'Liquidity ($K)', data: [250, 620, 480] },
      { name: '24h Volume ($K)', data: [420, 850, 510] },
    ],
  });
  assert.equal(categoricalCompare.chartType, 'bar');

  // 5. Real time-series labels must select line
  const timeSeries = recommendChartType({
    chartType: 'auto',
    conversationContext: 'Odds movement over the last 24 hours',
    categories: ['06:00', '10:00', '14:00', '18:00', 'Now'],
    series: [{ name: 'YES %', data: [42, 46, 51, 53, 55] }],
  });
  assert.equal(timeSeries.chartType, 'line');

  // 6. Generic unlabeled small positive items default to bar (not random pie)
  const genericCompare = recommendChartType({
    chartType: 'auto',
    title: 'Metric Comparison',
    items: [
      { name: 'Alpha', value: 12 },
      { name: 'Beta', value: 18 },
      { name: 'Gamma', value: 9 },
    ],
  });
  assert.equal(genericCompare.chartType, 'bar');
});
