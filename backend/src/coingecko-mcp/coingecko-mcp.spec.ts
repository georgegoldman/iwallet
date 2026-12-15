import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import {
  classifyTurnDomains,
  selectScopedToolsForTurn,
  shapeToolObservationForLlm,
} from '../agent/context-engine.js';
import { MCP_TOOLS, MCP_TOOLS_BY_NAME } from '../mcp/tools/index.js';
import {
  COINGECKO_MCP_QUERY_TYPES,
  compileCoinGeckoPresetCode,
  executeCoinGeckoMcpRun,
  executeCoinGeckoMcpSearchDocs,
  normalizeCoinGeckoIds,
  repairCommonCoinGeckoSdkTypos,
} from '../mcp/tools/coingecko-mcp.tool.js';
import { autoSynthesizeVisualizationsFromSteps } from '../visualization/auto-visualizer.service.js';
import { CoinGeckoMcpClientService } from './coingecko-mcp.client.js';

test('CoinGeckoMcpClientService connects lazily, executes upstream tools, reconnects on drop, and reports status', async () => {
  let connectCount = 0;
  let callCount = 0;

  const clientSvc = new CoinGeckoMcpClientService({
    enabled: true,
    mode: 'remote',
    url: 'https://mcp.api.coingecko.com/mcp',
    connectOverride: async () => {
      connectCount += 1;
      return {
        transportKind: 'streamable-http',
        endpoint: 'https://mcp.api.coingecko.com/mcp',
        client: {
          listTools: async () => ({
            tools: [
              { name: 'execute', description: 'Run CoinGecko SDK JS', inputSchema: { type: 'object' } },
              { name: 'search_docs', description: 'Search SDK docs', inputSchema: { type: 'object' } },
            ],
          }),
          callTool: async (params: any) => {
            callCount += 1;
            // Simulate a dropped session on call #2 to verify automatic reconnect retry!
            if (callCount === 2) {
              throw new Error('Session expired');
            }
            if (params.name === 'search_docs') {
              return {
                content: [{ type: 'text', text: JSON.stringify({ matches: ['client.simple.price.get'] }) }],
              };
            }
            return {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    result: {
                      bitcoin: { usd: 88500, usd_24h_change: 2.4 },
                      ethereum: { usd: 3120, usd_24h_change: -1.1 },
                      solana: { usd: 195, usd_24h_change: 4.8 },
                      sui: { usd: 3.45, usd_24h_change: 6.2 },
                    },
                  }),
                },
              ],
            };
          },
          close: async () => {},
        } as any,
      };
    },
  });

  // 1. Docs search via MCP tool wrapper
  const docsRes = await executeCoinGeckoMcpSearchDocs(
    { query: 'simple price', language: 'typescript' },
    { client: clientSvc }
  );
  assert.notEqual(docsRes.isError, true);
  const docsParsed = JSON.parse(docsRes.content[0]!.text);
  assert.equal(docsParsed.ok, true);
  assert.equal(docsParsed.toolName, 'search_docs');
  assert.equal(connectCount, 1);

  // 2. Execute call hits simulated session drop on call #2, reconnects cleanly, succeeds on call #3!
  const execRes = await executeCoinGeckoMcpRun(
    {
      intent: 'Compare BTC, ETH, SOL, SUI prices',
      code: 'async function run(client) { return await client.simple.price.get({ ids: "bitcoin,ethereum,solana,sui", vs_currencies: "usd", include_24hr_change: true }); }',
    },
    { client: clientSvc }
  );
  assert.notEqual(execRes.isError, true);
  const execParsed = JSON.parse(execRes.content[0]!.text);
  assert.equal(execParsed.ok, true);
  assert.equal(connectCount, 2, 'Should reconnect automatically once after transient session drop');
  assert.equal(execParsed.parsed.result.bitcoin.usd, 88500);

  const status = clientSvc.getStatus();
  assert.equal(status.connected, true);
  assert.equal(status.transport, 'streamable-http');
  assert.deepEqual(status.upstreamTools, ['execute', 'search_docs']);

  await clientSvc.close();
  assert.equal(clientSvc.getStatus().connected, false);
});

test('CoinGecko Official MCP tools are registered read-only, routed properly by ContextEngine, and auto-visualized in Apache ECharts 6', () => {
  const execDef = MCP_TOOLS_BY_NAME.get('coingecko_mcp_execute');
  const docsDef = MCP_TOOLS_BY_NAME.get('coingecko_mcp_search_docs');
  assert.ok(execDef && docsDef);
  assert.equal(execDef.readOnly, true);
  assert.equal(execDef.risk, 'R');
  assert.equal(docsDef.readOnly, true);
  assert.equal(docsDef.risk, 'R');

  const fullTools = MCP_TOOLS.map((t) => ({
    type: 'function' as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: z.toJSONSchema(z.object(t.schema)) as Record<string, unknown>,
    },
  }));

  // 1. Cross-chain & global crypto prompts mount coingecko_mcp_execute + render_data_visualization
  for (const prompt of [
    'How are Bitcoin, Ethereum, and global crypto market dominance doing today?',
    'Use CoinGecko MCP to check trending coins right now',
    'Compare BTC, ETH, SOL, and SUI 24h performance',
  ]) {
    const domains = classifyTurnDomains(prompt);
    const scoped = selectScopedToolsForTurn(fullTools, domains, prompt);
    const names = scoped.map((t) => (t.type === 'function' ? t.function.name : ''));
    assert.ok(
      names.includes('coingecko_mcp_execute'),
      `Expected coingecko_mcp_execute for "${prompt}", got ${JSON.stringify(names)}`
    );
  }

  // 2. Auto-visualization from CoinGecko MCP global dominance + price map
  const domCharts = autoSynthesizeVisualizationsFromSteps(
    [
      {
        tool: 'coingecko_mcp_execute',
        args: { intent: 'Global market dominance' },
        result: JSON.stringify({
          ok: true,
          parsed: {
            result: {
              data: {
                market_cap_percentage: { btc: 54.8, eth: 16.4, usdt: 5.9, sol: 3.6, bnb: 3.1 },
              },
            },
          },
        }),
      },
    ],
    [],
    'How is global crypto dominance looking?'
  );
  assert.equal(domCharts.length, 1);
  assert.equal(domCharts[0]!.chartType, 'pie');
  assert.deepEqual(
    (domCharts[0]!.alternateViews || []).map((v) => v.label),
    ['DOMINANCE', 'TREEMAP']
  );

  // 3. Auto-visualization from CoinGecko MCP multi-coin prices map
  const priceCharts = autoSynthesizeVisualizationsFromSteps(
    [
      {
        tool: 'coingecko_mcp_execute',
        args: {},
        result: JSON.stringify({
          ok: true,
          parsed: {
            result: {
              prices: {
                bitcoin: { usd: 88500, usd_24h_change: 2.4 },
                ethereum: { usd: 3120, usd_24h_change: -1.1 },
                solana: { usd: 195, usd_24h_change: 4.8 },
                sui: { usd: 3.45, usd_24h_change: 6.2 },
              },
            },
          },
        }),
      },
    ],
    [],
    'Compare BTC, ETH, SOL, and SUI'
  );
  assert.equal(priceCharts.length, 1);
  assert.equal(priceCharts[0]!.chartType, 'bar');
  assert.deepEqual(
    (priceCharts[0]!.alternateViews || []).map((v) => v.label),
    ['24H CHANGE %', 'SPOT USD']
  );

  // 4. Observation shaping caps oversized CoinGecko MCP payloads cleanly
  const hugeRaw = JSON.stringify({
    ok: true,
    toolName: 'execute',
    endpoint: 'https://mcp.api.coingecko.com/mcp',
    mode: 'remote',
    parsed: { result: 'x'.repeat(8000) },
  });
  const shaped = shapeToolObservationForLlm('coingecko_mcp_execute', hugeRaw);
  assert.ok(shaped.length < 3200, `Expected clipped observation <3200 chars, got ${shaped.length}`);
  assert.equal(shaped.includes('[truncated]'), true);
});

test('CoinGecko MCP structured queryType presets, typo auto-repair, recoverable syntax hints, and cross-chain routing isolation', async () => {
  // 1. Canonical ID normalization
  assert.deepEqual(normalizeCoinGeckoIds('BTC, Ethereum, SOL, SUI'), [
    'bitcoin',
    'ethereum',
    'solana',
    'sui',
  ]);
  assert.deepEqual(normalizeCoinGeckoIds(['$AVAX', 'MATIC', 'JUP', 'DEEP']), [
    'avalanche-2',
    'polygon-ecosystem-token',
    'jupiter-exchange-solana',
    'deep',
  ]);

  // 2. All 8 structured queryType presets compile to verified SDK calls
  for (const qt of COINGECKO_MCP_QUERY_TYPES) {
    const { code } = compileCoinGeckoPresetCode({
      queryType: qt,
      ids: 'BTC,ETH,SOL,SUI',
      days: 14,
      limit: 10,
    });
    assert.ok(code.includes('async function run(client)'), `Preset ${qt} must wrap run(client)`);
    assert.ok(code.includes('.get('), `Preset ${qt} must invoke verified .get() SDK method`);
  }

  // 3. Common LLM SDK typos auto-repair before execution
  assert.equal(
    repairCommonCoinGeckoSdkTypos('async function run(client) { return await client.coins.global(); }'),
    'async function run(client) { return await client.global.get(); }'
  );
  assert.equal(
    repairCommonCoinGeckoSdkTypos('async function run(client) { return await client.global(); }'),
    'async function run(client) { return await client.global.get(); }'
  );

  // 4. Upstream TypeScript diagnostic returns recoverable_syntax_error (NOT fatal INTERNAL_ERROR)
  let executedCode = '';
  const diagClient = new CoinGeckoMcpClientService({
    enabled: true,
    connectOverride: async () => ({
      transportKind: 'streamable-http',
      endpoint: 'https://mcp.api.coingecko.com/mcp',
      client: {
        listTools: async () => ({ tools: [{ name: 'execute' }] }),
        callTool: async (params: any) => {
          executedCode = String(params.arguments?.code || '');
          if (executedCode.includes('badMethod')) {
            return {
              isError: true,
              content: [{ type: 'text', text: JSON.stringify({ diagnostics: ['Property badMethod does not exist'] }) }],
            };
          }
          return {
            content: [{ type: 'text', text: JSON.stringify({ result: { data: { market_cap_percentage: { btc: 55, eth: 15 } } } }) }],
          };
        },
        close: async () => {},
      } as any,
    }),
  });

  const diagRes = await executeCoinGeckoMcpRun(
    { code: 'async function run(client) { return await client.badMethod(); }' },
    { client: diagClient }
  );
  assert.notEqual(diagRes.isError, true);
  const diagParsed = JSON.parse(diagRes.content[0]!.text);
  assert.equal(diagParsed.status, 'recoverable_syntax_error');
  assert.equal(diagParsed.retryable, true);
  assert.ok(Array.isArray(diagParsed.verifiedSdkMethods) && diagParsed.verifiedSdkMethods.length >= 6);
  // Auto-visualizer ignores recoverable syntax errors
  assert.equal(
    autoSynthesizeVisualizationsFromSteps(
      [{ tool: 'coingecko_mcp_execute', args: {}, result: diagRes.content[0]!.text }],
      []
    ).length,
    0
  );

  // Preset global_market executes verified client.global.get() cleanly
  const presetRes = await executeCoinGeckoMcpRun({ queryType: 'global_market' }, { client: diagClient });
  const presetParsed = JSON.parse(presetRes.content[0]!.text);
  assert.equal(presetParsed.ok, true);
  assert.equal(presetParsed.queryType, 'global_market');
  assert.ok(executedCode.includes('client.global.get()'));
  await diagClient.close();

  // 5. Cross-chain & global CoinGecko prompts NEVER mount analyze_sui_market or solana_coingecko_due_diligence
  const fullTools = MCP_TOOLS.map((t) => ({
    type: 'function' as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: z.toJSONSchema(z.object(t.schema)) as Record<string, unknown>,
    },
  }));
  for (const prompt of [
    'How is global crypto market dominance looking today?',
    'Compare Bitcoin, Ethereum, Solana, and SUI over the last 24 hours',
    'What coins are trending on CoinGecko right now?',
  ]) {
    const domains = classifyTurnDomains(prompt);
    const scoped = selectScopedToolsForTurn(fullTools, domains, prompt).map((t) =>
      t.type === 'function' ? t.function.name : ''
    );
    assert.ok(scoped.includes('coingecko_mcp_execute'), `Missing coingecko_mcp_execute for "${prompt}"`);
    assert.equal(
      scoped.includes('analyze_sui_market'),
      false,
      `Must NOT mount analyze_sui_market for cross-chain prompt "${prompt}", got ${JSON.stringify(scoped)}`
    );
    assert.equal(
      scoped.includes('solana_coingecko_due_diligence'),
      false,
      `Must NOT mount solana_coingecko_due_diligence for global prompt "${prompt}", got ${JSON.stringify(scoped)}`
    );
  }

  // 6. Rich coins.markets.get multi-horizon auto-visualization
  const multiHorizonCharts = autoSynthesizeVisualizationsFromSteps(
    [
      {
        tool: 'coingecko_mcp_execute',
        args: { queryType: 'compare_prices', ids: 'bitcoin,ethereum,solana,sui' },
        result: JSON.stringify({
          ok: true,
          queryType: 'compare_prices',
          parsed: {
            result: [
              {
                id: 'bitcoin',
                symbol: 'btc',
                name: 'Bitcoin',
                current_price: 88500,
                market_cap: 1750000000000,
                total_volume: 35000000000,
                price_change_percentage_1h_in_currency: 0.4,
                price_change_percentage_24h: 2.4,
                price_change_percentage_7d_in_currency: 6.1,
              },
              {
                id: 'ethereum',
                symbol: 'eth',
                name: 'Ethereum',
                current_price: 3120,
                market_cap: 375000000000,
                total_volume: 18000000000,
                price_change_percentage_1h_in_currency: -0.2,
                price_change_percentage_24h: -1.1,
                price_change_percentage_7d_in_currency: 1.5,
              },
              {
                id: 'solana',
                symbol: 'sol',
                name: 'Solana',
                current_price: 195,
                market_cap: 92000000000,
                total_volume: 4200000000,
                price_change_percentage_1h_in_currency: 0.8,
                price_change_percentage_24h: 4.8,
                price_change_percentage_7d_in_currency: 11.2,
              },
              {
                id: 'sui',
                symbol: 'sui',
                name: 'Sui',
                current_price: 3.45,
                market_cap: 10500000000,
                total_volume: 950000000,
                price_change_percentage_1h_in_currency: 1.1,
                price_change_percentage_24h: 6.2,
                price_change_percentage_7d_in_currency: 14.8,
              },
            ],
          },
        }),
      },
    ],
    [],
    'Compare Bitcoin, Ethereum, Solana, and SUI over the last 24 hours'
  );
  assert.equal(multiHorizonCharts.length, 1);
  assert.deepEqual(
    (multiHorizonCharts[0]!.alternateViews || []).map((v) => v.label),
    ['24H MOVERS', '1H / 24H / 7D', 'MCAP ($B)', 'MCAP vs VOL']
  );
  assert.match(multiHorizonCharts[0]!.title, /BTC \/ ETH \/ SOL \/ SUI/);
});
