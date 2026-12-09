import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createExecutionContext, type AuthUser } from '../auth/user-context.js';
import {
  verifySignedZkBundleToken,
  verifySignedZkIntentToken,
} from '../zk/zk-intent.js';
import { McpService } from './mcp.service.js';
import { createWalletKioskLaunchMcpServer } from './servers/wallet-kiosk-launch.mcp-server.js';
import { createPredictionMcpServer } from './servers/prediction.mcp-server.js';
import { MCP_TOOLS, MCP_SERVER_DOMAINS, resolveMcpServerDomain } from './tools/index.js';
import { withMcpIdempotency } from './tools/envelope.js';
import { buildScopedWorkerEnv } from './worker/session-runner.js';

const execFileAsync = promisify(execFile);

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
    assert.equal(mcpService.getDomainForTool('manage_bulk_payout_list'), 'wallet-kiosk-launch');
    assert.equal(mcpService.getDomainForTool('execute_bulk_transfer'), 'wallet-kiosk-launch');
    assert.equal(mcpService.getDomainForTool('get_best_swap_quote'), 'spot-perps');
    assert.equal(mcpService.getDomainForTool('swap_on_cetus'), 'spot-perps');
    assert.equal(mcpService.getDomainForTool('swap_on_aftermath'), 'spot-perps');
    assert.equal(mcpService.getDomainForTool('swap_on_7k'), 'spot-perps');
    assert.equal(mcpService.getDomainForTool('swap_on_bluefin'), 'spot-perps');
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

  // 3. session-runner.ts MUST allowlist critical worker env prefixes including SESSION_SECRET
  const runnerSrc = fs.readFileSync(path.resolve(__dirname, './worker/session-runner.ts'), 'utf8');
  for (const prefix of [
    "'SESSION_SECRET'",
    "'NFT_'",
    "'MOVE_'",
    "'PREDICTION_'",
    "'AUTOPILOT_'",
    "'GAS_SPONSOR_'",
    "'BACKEND_PUBLIC_URL'",
    "'FRONTEND_URL'",
    "'TMPDIR'",
  ]) {
    assert.ok(runnerSrc.includes(prefix), `session-runner.ts must preserve ${prefix} in ALLOWED_WORKER_ENV_PREFIXES`);
  }

  // 4. Every registered tool resolves to one of the 4 Layer 4 domain MCP servers
  for (const tool of MCP_TOOLS) {
    const domain = resolveMcpServerDomain(tool);
    assert.ok(MCP_SERVER_DOMAINS.includes(domain));
  }
});

test('Isolated MCP worker subprocess shares parent SESSION_SECRET so ZK intent & bundle tokens verify without signature mismatch', async () => {
  const prevSecret = process.env.SESSION_SECRET;
  const prevUnrelated = process.env.UNRELATED_ARBITRARY_SECRET;
  const runtimeSecret = 'railway-runtime-session-secret-0123456789abcdef0123456789abcdef';

  try {
    process.env.SESSION_SECRET = runtimeSecret;
    process.env.UNRELATED_ARBITRARY_SECRET = 'must-not-leak-to-worker';

    const scoped = buildScopedWorkerEnv('sess-hmac-parity', TEST_USER);
    assert.equal(
      scoped.SESSION_SECRET,
      runtimeSecret,
      'buildScopedWorkerEnv must propagate SESSION_SECRET so worker and parent sign/verify with the exact same HMAC key'
    );
    assert.equal(
      scoped.UNRELATED_ARBITRARY_SECRET,
      undefined,
      'buildScopedWorkerEnv must still filter out non-allowlisted environment variables'
    );

    // Also verify fallback injection when process.env.SESSION_SECRET is unset (DB-backed secret mode)
    delete process.env.SESSION_SECRET;
    const fallbackSecret = 'db-persisted-hmac-secret-fedcba9876543210fedcba9876543210';
    const scopedFallback = buildScopedWorkerEnv('sess-hmac-fallback', TEST_USER, fallbackSecret);
    assert.equal(scopedFallback.SESSION_SECRET, fallbackSecret);

    // End-to-end cross-process signing check: sign inside a child process using scoped worker env,
    // then verify inside the parent process with runtimeSecret.
    process.env.SESSION_SECRET = runtimeSecret;
    const zkIntentPath = path.resolve(__dirname, '../zk/zk-intent.ts');
    const childCode = `
      import { createSignedZkIntentToken, createSignedZkBundleToken } from ${JSON.stringify(zkIntentPath)};
      const intent = await createSignedZkIntentToken({
        sub: 'tester@iwallet.sui',
        action: 'send_asset',
        agentName: 'tester',
        identityId: '0x2222222222222222222222222222222222222222222222222222222222222222',
        identityHashHex: '0x' + 'aa'.repeat(32),
        identityHashLeHex: 'aa'.repeat(32),
        asset: 'SUI',
        coinType: '0x2::sui::SUI',
        amountBase: '10000000000',
        amountHuman: '10 SUI',
        recipient: '0x3333333333333333333333333333333333333333333333333333333333333333',
        suinsRecipient: 'onyedikachi.iwallet.sui',
        nonceHex: '0x' + '11'.repeat(32),
        intentHashHex: '0x' + '22'.repeat(32),
        actionPayload: {},
      });
      const bundle = await createSignedZkBundleToken({
        sub: 'tester@iwallet.sui',
        agentName: 'tester',
        identityId: '0x2222222222222222222222222222222222222222222222222222222222222222',
        identityHashHex: '0x' + 'aa'.repeat(32),
        identityHashLeHex: 'aa'.repeat(32),
        summary: 'Atomic send',
        legsSummary: ['Send 10 SUI'],
        legs: [{ kind: 'transfer', asset: 'SUI', amount: 10 }],
        proofRequests: [],
      });
      process.stdout.write(JSON.stringify({ intentToken: intent.intentToken, bundleToken: bundle.bundleToken }));
    `;
    const { stdout } = await execFileAsync(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', childCode],
      {
        cwd: path.resolve(__dirname, '../..'),
        env: buildScopedWorkerEnv('sess-hmac-e2e', TEST_USER),
      }
    );
    const { intentToken, bundleToken } = JSON.parse(stdout.trim());

    const verifiedIntent = await verifySignedZkIntentToken(intentToken, ['tester@iwallet.sui']);
    assert.equal(verifiedIntent.action, 'send_asset');
    assert.equal(verifiedIntent.amountHuman, '10 SUI');

    const verifiedBundle = await verifySignedZkBundleToken(bundleToken, ['tester@iwallet.sui']);
    assert.equal(verifiedBundle.summary, 'Atomic send');

    // Verify mismatched secret gives a clear actionable error instead of raw jose message
    process.env.SESSION_SECRET = 'different-parent-secret-9999999999999999999999999999999999999999';
    await assert.rejects(
      () => verifySignedZkIntentToken(intentToken, ['tester@iwallet.sui']),
      /signature mismatch/i
    );
  } finally {
    if (prevSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = prevSecret;
    if (prevUnrelated === undefined) delete process.env.UNRELATED_ARBITRARY_SECRET;
    else process.env.UNRELATED_ARBITRARY_SECRET = prevUnrelated;
  }
});
