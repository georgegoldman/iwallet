import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createExecutionContext, type AuthUser } from '../auth/user-context.js';
import { McpService } from './mcp.service.js';
import { createWalletKioskLaunchMcpServer } from './servers/wallet-kiosk-launch.mcp-server.js';
import { createPredictionMcpServer } from './servers/prediction.mcp-server.js';
import { MCP_TOOLS, MCP_SERVER_DOMAINS, resolveMcpServerDomain } from './tools/index.js';
import { withMcpIdempotency } from './tools/envelope.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const TEST_USER: AuthUser = {
  address: '0x1111111111111111111111111111111111111111111111111111111111111111',
  gmail: 'tester@iwallet.sui',
  sub: 'sub-tester',
  kind: 'user',
  method: 'google',
  agentId: '0x2222222222222222222222222222222222222222222222222222222222222222',
  agentName: 'tester',
};

test('Federated McpService mounts all 4 Layer 4 domain MCP servers with zero duplicates and routes read tools over InMemoryTransport', async () => {
  const mcpService = new McpService();
  await mcpService.onModuleInit();

  try {
    const summary = mcpService.getServersSummary();
    assert.equal(summary.length, MCP_SERVER_DOMAINS.length);

    for (const domain of MCP_SERVER_DOMAINS) {
      const entry = summary.find((s) => s.domain === domain);
      assert.ok(entry, `Expected mounted domain MCP server "${domain}"`);
      assert.ok(entry.toolCount > 0, `Expected domain MCP server "${domain}" to register >=1 tool`);
    }

    assert.equal(mcpService.getTools().length, MCP_TOOLS.length);
    assert.equal(mcpService.getDomainForTool('list_nft_templates'), 'wallet-kiosk-launch');
    assert.equal(mcpService.getDomainForTool('resolve_token_metadata'), 'wallet-kiosk-launch');
    assert.equal(mcpService.getDomainForTool('get_best_swap_quote'), 'spot-perps');
    assert.equal(mcpService.getDomainForTool('open_perp_position'), 'spot-perps');
    assert.equal(mcpService.getDomainForTool('list_yield_opportunities'), 'yield-lp');
    assert.equal(mcpService.getDomainForTool('buy_outcome_shares'), 'prediction');

    // Execute read-only tools across all 4 federated servers directly via MCP protocol
    const ctx = createExecutionContext({ user: TEST_USER, sessionId: 'fed-spec' });
    await mcpService.withExecutionContext(ctx, async (scoped) => {
      const tplRes = await scoped.mcpClient!.callTool('list_nft_templates', {});
      assert.equal(tplRes.isError, false);
      assert.equal(tplRes.mcpServer, 'wallet-kiosk-launch');
      assert.equal(tplRes.parsed.ok, true);
      assert.equal(tplRes.parsed.templates.length, 6);

      const artRes = await scoped.mcpClient!.callTool('browse_nft_art_styles', {
        templateKind: 'event_ticket',
        collectionName: 'Lagos Tech Fest',
      });
      assert.equal(artRes.isError, false);
      assert.equal(artRes.mcpServer, 'wallet-kiosk-launch');
      assert.equal(artRes.parsed.ok, true);
      assert.equal(artRes.parsed.kind, 'nft_art_studio');
      assert.equal(artRes.parsed.dicebearVersion, '11.x');
      assert.equal(artRes.parsed.totalCategories, 7);
      assert.equal(artRes.parsed.totalStyles, 69);
      assert.equal(artRes.parsed.animatedCount, 22);

      const tokRes = await scoped.mcpClient!.callTool('resolve_token_metadata', { query: 'SUI' });
      assert.equal(tokRes.isError, false);
      assert.equal(tokRes.parsed.token.symbol, 'SUI');
      assert.equal(tokRes.parsed.token.decimals, 9);

      const perpRes = await scoped.mcpClient!.callTool('get_funding_rates', { symbol: 'SUI' });
      assert.equal(perpRes.isError, false);
      assert.equal(perpRes.mcpServer, 'spot-perps');
      assert.ok(perpRes.parsed.rates.length >= 2);

      const yieldRes = await scoped.mcpClient!.callTool('list_yield_opportunities', { asset: 'SUI' });
      assert.equal(yieldRes.isError, false);
      assert.equal(yieldRes.mcpServer, 'yield-lp');
      assert.ok(yieldRes.parsed.opportunities.length >= 4);

      const predRes = await scoped.mcpClient!.callTool('list_prediction_markets', {});
      assert.equal(predRes.isError, false);
      assert.equal(predRes.mcpServer, 'prediction');
      assert.equal(predRes.parsed.ok, true);
    });

    // Verify resources across federated servers
    const resourcesByDomain = await mcpService.listResources();
    const nftResources = resourcesByDomain.find((r) => r.domain === 'wallet-kiosk-launch')?.resources || [];
    assert.ok(nftResources.some((r: any) => r.uri === 'nft://templates'));
    assert.ok(nftResources.some((r: any) => r.uri === 'nft://art/dicebear-styles'));
    assert.ok(nftResources.some((r: any) => r.uri === 'wallet://tokens/registry'));

    const readRes = await mcpService.readResource('wallet-kiosk-launch', 'nft://templates');
    const text = (readRes.contents?.[0] as any)?.text || '';
    const parsed = JSON.parse(text);
    assert.equal(parsed.templates.length, 6);
  } finally {
    await mcpService.onModuleDestroy();
  }
});

test('Standalone Wallet/Kiosk/Launch & Prediction MCP servers expose ToolAnnotations, Resources, and Prompts', async () => {
  const wServer = createWalletKioskLaunchMcpServer(TEST_USER);
  const wClient = new Client({ name: 'test-w-client', version: '1.0.0' });
  const [wt1, wt2] = InMemoryTransport.createLinkedPair();

  const pServer = createPredictionMcpServer(TEST_USER);
  const pClient = new Client({ name: 'test-p-client', version: '1.0.0' });
  const [pt1, pt2] = InMemoryTransport.createLinkedPair();

  try {
    await Promise.all([
      wServer.connect(wt2),
      wClient.connect(wt1),
      pServer.connect(pt2),
      pClient.connect(pt1),
    ]);

    const wTools = await wClient.listTools();
    const burnTool = wTools.tools.find((t) => t.name === 'burn_nft');
    assert.ok(burnTool);
    assert.equal((burnTool as any).annotations?.destructiveHint, true);

    const tplTool = wTools.tools.find((t) => t.name === 'list_nft_templates');
    assert.ok(tplTool);
    assert.equal((tplTool as any).annotations?.readOnlyHint, true);

    const wPrompts = await wClient.listPrompts();
    assert.ok(wPrompts.prompts.some((p) => p.name === 'design_nft_contract'));
    assert.ok(wPrompts.prompts.some((p) => p.name === 'kiosk_listing_strategy'));

    const pPrompts = await pClient.listPrompts();
    assert.ok(pPrompts.prompts.some((p) => p.name === 'evaluate_prediction_bet'));
  } finally {
    await Promise.allSettled([wClient.close(), wServer.close(), pClient.close(), pServer.close()]);
  }
});

test('withMcpIdempotency deduplicates repeated mutating tool retries with same idempotencyKey', async () => {
  let execCount = 0;
  const runOnce = () =>
    withMcpIdempotency({
      user: TEST_USER,
      toolName: 'launch_nft_collection',
      idempotencyKey: 'dedupe-key-42',
      execute: async () => {
        execCount += 1;
        return { status: 'launched', digest: 'DigestOnce' };
      },
    });

  const first = await runOnce();
  const second = await runOnce();
  assert.equal(execCount, 1);
  assert.equal(first.replayed, false);
  assert.equal(second.replayed, true);
  assert.equal(second.payload.digest, 'DigestOnce');
});

test('Zero-Mutating-REST & Strict MCP-Only Architectural Boundary Guards', () => {
  // 1. NftController MUST have ZERO mutating NFT/Kiosk/Contract REST routes!
  // Only binary custom image hosting (`@Post('art/upload')`) is permitted for browser uploads.
  const nftControllerSrc = fs.readFileSync(
    path.resolve(__dirname, '../nft/nft.controller.ts'),
    'utf8'
  );
  assert.equal(/@Patch\(|@Put\(|@Delete\(/i.test(nftControllerSrc), false, 'NftController must not expose PATCH/PUT/DELETE REST routes');
  const postMatches = [...nftControllerSrc.matchAll(/@Post\(\s*['"]([^'"]*)['"]\s*\)/gi)].map((m) => m[1]);
  assert.deepEqual(
    postMatches,
    ['art/upload'],
    'Only binary artwork hosting (@Post("art/upload")) is allowed on NftController'
  );

  // 2. AgentService and OrchestratorService MUST NOT directly import nftKioskServiceSingleton or predictionMarketServiceSingleton
  for (const rel of ['../agent/agent.service.ts', '../orchestrator/orchestrator.service.ts']) {
    const src = fs.readFileSync(path.resolve(__dirname, rel), 'utf8');
    assert.equal(src.includes('nftKioskServiceSingleton'), false, `${rel} must invoke NFT tools strictly via MCP`);
    assert.equal(src.includes('predictionMarketServiceSingleton'), false, `${rel} must invoke Prediction tools strictly via MCP`);
  }

  // 3. session-runner.ts MUST allowlist NFT_, MOVE_, PREDICTION_, TMPDIR for isolated workers
  const runnerSrc = fs.readFileSync(path.resolve(__dirname, './worker/session-runner.ts'), 'utf8');
  for (const prefix of ["'NFT_'", "'MOVE_'", "'PREDICTION_'", "'TMPDIR'"]) {
    assert.ok(runnerSrc.includes(prefix), `session-runner.ts must preserve ${prefix} in ALLOWED_WORKER_ENV_PREFIXES`);
  }

  // 4. Every registered tool resolves to one of the 4 Layer 4 domain MCP servers
  for (const tool of MCP_TOOLS) {
    const domain = resolveMcpServerDomain(tool);
    assert.ok(MCP_SERVER_DOMAINS.includes(domain));
  }
});
