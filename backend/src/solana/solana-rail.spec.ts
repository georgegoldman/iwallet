import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Keypair, PublicKey } from '@solana/web3.js';
import { CoinGeckoAnalystService } from './coingecko-analyst.service.js';
import { SolanaGuardService } from './solana-guard.service.js';
import { createSolanaCoinGeckoMcpServer } from './solana-coingecko.mcp-server.js';
import {
  assembleAgentContextPacket,
  classifyTurnDomains,
  isDirectWalletBalanceQuery,
  isStandaloneSolanaBase58Address,
  parsePureDeepBookReadFastPath,
  selectScopedToolsForSpecialist,
  selectScopedToolsForTurn,
  selectSolanaSubIntentTools,
  shapeToolObservationForLlm,
  tryDeterministicToolReply,
} from '../agent/context-engine.js';
import { sanitizeForSpeech } from '../agent/receipts.js';
import { pruneMemoryForTurnBudget } from '../agent/context-window.js';
import { normalizeUserVoicePersona } from '../live-voice/voice-persona.js';
import { detectReadOnlyFastLane } from '../orchestrator/scheduler.js';
import {
  advanceSharedMemory,
  createInitialSharedMemory,
  projectSharedMemoryContextSlice,
} from '../agent/shared-memory.js';
import {
  isSkippedActionableLiveVoiceTurn,
  isStalledProcessingPromise,
  isUnverifiedBalanceVoiceTurn,
  normalizeVoiceAsrTranscript,
  resolveStalledRecoveryPrompt,
  resolveStandaloneSolanaAddressFollowup,
} from '../live-voice/live-voice.service.js';
import { MCP_TOOLS } from '../mcp/tools/index.js';
import {
  computeSolanaIntentHash,
  decodeVaultStateAccount,
  deriveSolanaVaultPdas,
  encodeInitVaultIxData,
  encodeWithdrawWithProofIxData,
  VAULT_STATE_LEN,
} from './solana-vault.service.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VECTOR_PATH = path.resolve(
  __dirname,
  '../../../solana-protocol/tests/fixtures/real_groth16_vector.json'
);

test('TypeScript computeSolanaIntentHash matches Rust groth16-solana test vector byte-for-byte', () => {
  const vec = JSON.parse(fs.readFileSync(VECTOR_PATH, 'utf8'));
  const vaultPda = new PublicKey(vec.vault_pda);
  const recipient = new PublicKey(vec.recipient);
  const nonce = Uint8Array.from(vec.nonce);
  const computed = computeSolanaIntentHash(
    vaultPda,
    nonce,
    BigInt(vec.amount_lamports),
    recipient
  );

  assert.deepEqual(Array.from(computed), vec.intent_hash);
  assert.ok(computed[0] <= 0x1f, 'Intent hash MSB must be masked <= 0x1F for BN254 Fr safety');
});

test('Borsh instruction encoders and VaultState decoder match fixed 148-byte Rust layout', () => {
  const programId = Keypair.generate().publicKey;
  const owner = Keypair.generate().publicKey;
  const { vaultPda, vaultBump, treasuryPda, treasuryBump } = deriveSolanaVaultPdas(
    programId,
    owner
  );

  const idHash = new Uint8Array(32).fill(7);
  const initData = encodeInitVaultIxData({
    identityHashBe: idHash,
    maxTxLamports: 250_000_000n,
    dailyCapLamports: 1_000_000_000n,
  });
  assert.equal(initData.length, 49);
  assert.equal(initData[0], 0);

  const withdrawData = encodeWithdrawWithProofIxData({
    amountLamports: 50_000_000n,
    nonce: new Uint8Array(32).fill(1),
    proofA: new Uint8Array(64).fill(2),
    proofB: new Uint8Array(128).fill(3),
    proofC: new Uint8Array(64).fill(4),
  });
  assert.equal(withdrawData.length, 1 + 8 + 32 + 64 + 128 + 64);
  assert.equal(withdrawData[0], 3);

  const raw = Buffer.alloc(VAULT_STATE_LEN);
  Buffer.from('IWSOLV01', 'ascii').copy(raw, 0);
  raw.writeUInt8(1, 8);
  raw.writeUInt8(vaultBump, 9);
  raw.writeUInt8(treasuryBump, 10);
  owner.toBuffer().copy(raw, 11);
  Buffer.from(idHash).copy(raw, 43);
  raw.writeBigUInt64LE(250_000_000n, 75);
  raw.writeBigUInt64LE(1_000_000_000n, 83);
  raw.writeBigUInt64LE(100_000_000n, 91);
  raw.writeBigInt64LE(BigInt(Math.floor(Date.now() / 1000)), 99);
  raw.writeBigUInt64LE(2n, 107);
  raw.writeUInt8(0, 115);

  const decoded = decodeVaultStateAccount(
    raw,
    vaultPda,
    treasuryPda,
    500_000_000,
    180,
    'devnet'
  );
  assert.equal(decoded.owner, owner.toBase58());
  assert.equal(decoded.maxTxSol, 0.25);
  assert.equal(decoded.dailyCapSol, 1);
  assert.equal(decoded.spentTodaySol, 0.1);
  assert.equal(decoded.remainingDailySol, 0.9);
  assert.equal(decoded.txCount, 2);
  assert.equal(decoded.paused, false);
  assert.equal(decoded.treasuryBalanceSol, 0.5);
  assert.equal(decoded.treasuryValueUsd, 90);
});

test('Deterministic SolanaGuard blocks rug token (active mint authority + thin liquidity) and toxic bad quote', async () => {
  const mockCg = {
    resolveSolanaMint: async (q: string) => ({
      mint: q === 'SOL' ? 'So11111111111111111111111111111111111111112' : 'RugMint111111111111111111111111111111111111',
      symbol: q === 'SOL' ? 'SOL' : 'RUGX',
      name: q === 'SOL' ? 'Solana' : 'Rug Token',
      coingeckoCoinId: q === 'SOL' ? 'solana' : null,
      citation: null,
    }),
    resolveKnownSolanaToken: (q: string) =>
      q.includes('So1111') ? { mint: 'So11111111111111111111111111111111111111112', coingeckoId: 'solana', symbol: 'SOL', decimals: 9 } : null,
    fetchSolanaTokenDueDiligence: async () => ({
      mint: 'RugMint111111111111111111111111111111111111',
      name: 'Rug Token',
      symbol: 'RUGX',
      priceUsd: 0.01,
      priceChange24hPct: 120,
      volume24hUsd: 8000,
      fdvUsd: 1_000_000,
      marketCapUsd: 1_000_000,
      totalReserveUsd: 4200,
      gtScore: 21,
      holdersCount: 45,
      top10HolderPct: 82.4,
      mintAuthority: 'AttackerMintAuth11111111111111111111111111',
      freezeAuthority: null,
      websites: [],
      topPools: [],
      topHolders: [],
      ohlcvVolatilityPct24h: 64.5,
      citations: [
        {
          provider: 'CoinGecko API' as const,
          plan: 'analyst-pro' as const,
          endpoint: '/onchain/networks/solana/tokens/RugMint.../info',
          fetchedAt: new Date().toISOString(),
          attributionUrl: 'https://www.coingecko.com/en/api',
        },
      ],
    }),
    getSolanaOnchainTokenPrices: async () => ({
      data: {
        data: {
          attributes: {
            token_prices: {
              So11111111111111111111111111111111111111112: '150',
              RugMint111111111111111111111111111111111111: '0.01',
            },
          },
        },
      },
      citation: {
        provider: 'CoinGecko API' as const,
        plan: 'analyst-pro' as const,
        endpoint: '/onchain/simple/networks/solana/token_price/...',
        fetchedAt: new Date().toISOString(),
        attributionUrl: 'https://www.coingecko.com/en/api',
      },
      cached: false,
    }),
    getSimplePrices: async () => ({
      data: { solana: { usd: 150 } },
      citation: {
        provider: 'CoinGecko API' as const,
        plan: 'analyst-pro' as const,
        endpoint: '/simple/price?ids=solana',
        fetchedAt: new Date().toISOString(),
        attributionUrl: 'https://www.coingecko.com/en/api',
      },
      cached: false,
    }),
  } as unknown as CoinGeckoAnalystService;

  const guard = new SolanaGuardService(mockCg);
  const dd = await guard.runTokenDueDiligence('RUGX');
  assert.equal(dd.verdict, 'BLOCK');
  assert.ok(dd.flags.some((f) => f.code === 'MINT_AUTHORITY_ACTIVE'));
  assert.ok(dd.flags.some((f) => f.code === 'LOW_LIQUIDITY'));
  assert.ok(dd.flags.some((f) => f.code === 'HIGH_WHALE_CONCENTRATION'));

  const tradeCheck = await guard.checkAgentTradePriceSanity({
    inputToken: 'SOL',
    outputToken: 'RUGX',
    amountIn: 1,
    simulatedBadQuotePct: 8,
  });
  assert.equal(tradeCheck.verdict, 'BLOCK');
  assert.equal(tradeCheck.allowed, false);
  assert.equal(tradeCheck.deviationBps, 800);
  assert.ok(tradeCheck.blockedReasons.some((r) => r.includes('PRICE_DEVIATION_TOO_HIGH')));

  // Passing quotedOutputAmount: 0 (LLM default zero) must NOT be treated as a 0-output quote (100% deviation)
  const zeroQuoteCheck = await guard.checkAgentTradePriceSanity({
    inputToken: 'SOL',
    outputToken: 'RUGX',
    amountIn: 1,
    quotedOutputAmount: 0,
  });
  assert.notEqual(zeroQuoteCheck.quoteSource, 'caller-quote');
  assert.notEqual(zeroQuoteCheck.deviationBps, 10_000);
});

test('Standalone iwallet-solana-coingecko-mcp server mounts all 6 Solana+CoinGecko tools cleanly over MCP', async () => {
  const server = createSolanaCoinGeckoMcpServer();
  const client = new Client({ name: 'test-solana-mcp-client', version: '1.0.0' });
  const [cTransport, sTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(sTransport), client.connect(cTransport)]);
  try {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    assert.ok(names.includes('solana_coingecko_due_diligence'));
    assert.ok(names.includes('solana_coingecko_price_guard'));
    assert.ok(names.includes('solana_coingecko_why_moved'));
    assert.ok(names.includes('solana_coingecko_pool_scout'));
    assert.ok(names.includes('solana_treasury_audit'));
    assert.ok(names.includes('solana_get_zk_vault'));
    assert.equal(names.length, 6);

    const resources = await client.listResources();
    assert.ok(resources.resources.some((r) => r.uri === 'solana://iwallet/status'));
  } finally {
    await Promise.allSettled([client.close(), server.close()]);
  }
});

test('Context engineering keeps Solana turns lean (prunes Sui tools) and Sui turns free of Solana bloat', () => {
  const solSwapDomains = classifyTurnDomains(
    'Check price sanity for swapping 1 SOL to JUP with 8% bad quote'
  );
  assert.equal(solSwapDomains.has('solana_rail'), true);
  assert.equal(solSwapDomains.has('deepbook_trade'), false);
  assert.equal(solSwapDomains.has('launchpad_curve'), false);
  assert.equal(solSwapDomains.has('market_intel'), false);

  const openAiCatalog = MCP_TOOLS.map((t) => ({
    type: 'function' as const,
    function: { name: t.name, description: t.description, parameters: { type: 'object', properties: {} } },
  }));
  const scopedSolTools = selectScopedToolsForTurn(openAiCatalog, solSwapDomains);
  assert.ok(scopedSolTools.length <= 7, `Expected <= 7 scoped tools on Solana turn, got ${scopedSolTools.length}`);
  assert.ok(scopedSolTools.some((t) => t.type === 'function' && t.function.name === 'solana_coingecko_price_guard'));
  assert.ok(!scopedSolTools.some((t) => t.type === 'function' && t.function.name === 'execute_spot_swap'));

  // Zero false positives on Sui prompts
  for (const suiPrompt of [
    'Send 5 SUI to Ray',
    'Send 2 SUI to @sol',
    'Why did SUI drop today?',
    'What is my SUI balance?',
  ]) {
    const d = classifyTurnDomains(suiPrompt);
    assert.equal(d.has('solana_rail'), false, `Unexpected solana_rail match on Sui prompt: "${suiPrompt}"`);
  }
});

test('Tool observation shaping shrinks raw CoinGecko payload and shared memory isolates solanaContext cleanly', () => {
  const bigRaw = JSON.stringify({
    ok: true,
    verdict: 'CAUTION',
    riskScore: 25,
    token: {
      mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
      name: 'Jupiter',
      symbol: 'JUP',
      priceUsd: 0.194,
      priceChange24hPct: -0.41,
      totalReserveUsd: 3040140,
      gtScore: 89.6,
      top10HolderPct: 64.7,
      mintAuthority: 'no',
      freezeAuthority: 'no',
      ohlcvVolatilityPct24h: 5.42,
      topPools: Array.from({ length: 5 }, (_, i) => ({
        address: `pool-${i}`,
        name: 'JUP / SOL',
        dex: 'orca',
        reserveUsd: 400000,
        volume24hUsd: 800000,
        buys24h: 5000,
        sells24h: 4500,
      })),
      topHolders: Array.from({ length: 10 }, (_, i) => ({
        rank: i + 1,
        address: `holder-${i}-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`,
        label: 'vault',
        percentage: 6.4,
      })),
    },
    flags: [{ code: 'HIGH_WHALE_CONCENTRATION', severity: 'warning', message: 'Top-10 > 55%' }],
    citations: Array.from({ length: 5 }, (_, i) => ({
      provider: 'CoinGecko API',
      plan: 'analyst-pro',
      endpoint: `/onchain/networks/solana/endpoint-${i}`,
      fetchedAt: new Date().toISOString(),
      attributionUrl: 'https://www.coingecko.com/en/api',
    })),
    attribution: 'Data powered by CoinGecko API (https://www.coingecko.com/en/api)',
  });

  const shaped = shapeToolObservationForLlm('solana_coingecko_due_diligence', bigRaw);
  assert.ok(shaped.length < bigRaw.length * 0.45, `Expected >55% compression (${shaped.length} vs ${bigRaw.length})`);
  assert.ok(shaped.includes('CAUTION'));
  assert.ok(shaped.includes('CoinGecko API'));

  const v1 = createInitialSharedMemory({ userId: 'u1', sessionId: 's1' });
  const suiSlice = projectSharedMemoryContextSlice(v1);
  assert.equal('solanaContext' in (suiSlice || {}), false);

  const v2 = advanceSharedMemory(v1, {
    authorAgent: 'solana-guard-agent',
    summary: 'Audited JUP via CoinGecko',
    solanaContext: {
      vaultPda: 'VaultPda1111111111111111111111111111111111',
      lastToken: 'JUP',
      lastVerdict: 'CAUTION',
      lastSummary: 'JUP $0.194, $3.04M liq, GT 89.6',
    },
  });
  const solSlice = projectSharedMemoryContextSlice(v2) as any;
  assert.equal(solSlice.solanaContext.lastToken, 'JUP');
  assert.equal(solSlice.solanaContext.lastVerdict, 'CAUTION');
  assert.equal(v2.walletSnapshot, null);
});

test('Voice ASR normalization & hallucinated-swap recovery keep Live Voice 100% synced with Solana CoinGecko chat', () => {
  const brokenVoice = 'Che ck pri ce for swa pping one sou l to J P with 8 bad quote.';
  const normalized = normalizeVoiceAsrTranscript(brokenVoice);
  assert.equal(normalized, 'check price for swapping 1 SOL to JUP with 8% bad quote.');
  assert.equal(
    normalizeVoiceAsrTranscript('Check price for swapping one soul to J P with 8 bad quote.'),
    'Check price for swapping 1 SOL to JUP with 8% bad quote.'
  );

  assert.equal(isSkippedActionableLiveVoiceTurn(brokenVoice, ''), true);
  const hallucinatedAgent =
    "I'm checking the live price and setting up the swap for 1 SOL to JUP with 8% slippage tolerance now. The price and swap details have been presented on your screen. Please confirm on the UI.";
  assert.equal(isStalledProcessingPromise(hallucinatedAgent), true);
  assert.equal(
    resolveStalledRecoveryPrompt('', hallucinatedAgent, []),
    'Check price sanity for swapping 1 SOL to JUP with 8% bad quote'
  );

  const domains = classifyTurnDomains(normalized);
  assert.equal(domains.has('solana_rail'), true);
  assert.equal(domains.has('deepbook_trade'), false);

  // Sui DeepBook/Cetus quote fast-path must NEVER hijack Solana price-guard prompts
  assert.equal(parsePureDeepBookReadFastPath(normalized), null);
  assert.equal(
    parsePureDeepBookReadFastPath('Check price sanity for swapping 1 SOL to JUP with 8% bad quote'),
    null
  );
  // Sui quotes still fast-path cleanly
  const suiQuote = parsePureDeepBookReadFastPath('quote 1 SUI to USDC');
  assert.equal(suiQuote?.tool, 'get_best_swap_quote');

  // ASR-mangled Sui balance ("sle eve balance") recovers cleanly while Solana balance stays isolated
  assert.equal(normalizeVoiceAsrTranscript('What is my sle eve balance?'), 'What is my SUI balance?');
  assert.equal(
    isUnverifiedBalanceVoiceTurn('What is my sle eve balance?', "I can't get the live Sui balance right now."),
    true
  );
  assert.equal(isDirectWalletBalanceQuery('What is my Solana balance?'), false);

  // Real-world screencast ASR: "Check price sani ty for swapping two sou ls to bun k with 6 0 bad co at and mar ks 1 de viation."
  const bonkVoice =
    'Check price sani ty for swapping two sou ls to bun k with 6 0 bad co at and mar ks 1 de viation.';
  const bonkNorm = normalizeVoiceAsrTranscript(bonkVoice);
  assert.equal(
    bonkNorm,
    'Check price sanity for swapping 2 SOL to BONK with 6% bad quote and max 1% deviation.'
  );
  assert.deepEqual(Array.from(classifyTurnDomains(bonkNorm)), ['solana_rail']);
  assert.equal(parsePureDeepBookReadFastPath(bonkNorm), null);
});

test('Strict Context Engineering: pure Solana packet < 550 chars, 1-tool sub-intent scoping, 0ms fast-lane, isolated L3 memory', () => {
  const openAiCatalog = MCP_TOOLS.map((t) => ({
    type: 'function' as const,
    function: { name: t.name, description: t.description, parameters: { type: 'object', properties: {} } },
  }));

  const auditPrompt = 'Audit JUP token on Solana for rug risk and liquidity';
  const auditDomains = classifyTurnDomains(auditPrompt);
  const auditPacket = assembleAgentContextPacket({
    agentCallName: 'georgegoldman',
    agentPronunciation: 'george goldman',
    suinsName: 'georgegoldman.iwallet.sui',
    identityId: '0x65922a0e04c696cf7e180ab6845420ea1ce45c137f20d32ce1c0da29a138c12e',
    custodyMode: 'agent-seal',
    parentDomain: 'iwallet.sui',
    voicePersona: normalizeUserVoicePersona({}),
    domains: auditDomains,
    groundedAliases: [],
    memoryPromptBlock: '<memory>facts: contact:brother=@david</memory>',
  });
  assert.ok(auditPacket.length < 550, `Expected pure Solana packet < 550 chars, got ${auditPacket.length}`);
  assert.doesNotMatch(auditPacket, /PTB-First|get_agent_wallet_assets|execute_atomic_ptb|send_asset|contact:brother/);
  assert.match(auditPacket, /CoinGecko API/);

  // 1-tool sub-intent scoping prevents calling solana_treasury_audit on token audits structurally
  const auditTools = selectScopedToolsForTurn(openAiCatalog, auditDomains, auditPrompt);
  assert.deepEqual(
    auditTools.map((t) => (t.type === 'function' ? t.function.name : '')),
    ['solana_coingecko_due_diligence']
  );
  const auditSpecTools = selectScopedToolsForSpecialist(openAiCatalog, 'solana', auditPrompt);
  assert.deepEqual(
    auditSpecTools.map((t) => (t.type === 'function' ? t.function.name : '')),
    ['solana_coingecko_due_diligence']
  );

  // Price guard prompt mounts ONLY solana_coingecko_price_guard and fast-lanes with zero planner LLM
  const pricePrompt = 'Check price sanity for swapping 1 SOL to JUP with 8% bad quote';
  const priceTools = selectScopedToolsForTurn(openAiCatalog, classifyTurnDomains(pricePrompt), pricePrompt);
  assert.deepEqual(
    priceTools.map((t) => (t.type === 'function' ? t.function.name : '')),
    ['solana_coingecko_price_guard']
  );
  const fastLane = detectReadOnlyFastLane(pricePrompt);
  assert.deepEqual(fastLane, {
    specialist: 'solana',
    capability: 'solana_coingecko_price_guard',
    domain: 'solana_rail',
  });

  // Explicit Solana wallet address mounts solana_treasury_audit cleanly
  const treasuryPrompt = 'Audit Solana treasury GGyJc29bJbVwgW3viURq5dC84rznbFZ6Ftej5AdGbqpX';
  const treasuryTools = selectScopedToolsForTurn(
    openAiCatalog,
    classifyTurnDomains(treasuryPrompt),
    treasuryPrompt
  );
  assert.deepEqual(
    treasuryTools.map((t) => (t.type === 'function' ? t.function.name : '')),
    ['solana_treasury_audit']
  );

  // L3 memory isolation: Sui facts never leak into pure Solana token audits
  const mem = pruneMemoryForTurnBudget({
    userInput: auditPrompt,
    domains: auditDomains,
    facts: [
      {
        id: 1,
        agentIdentityId: '0x1',
        userKey: '0x1',
        category: 'contact',
        factKey: 'contact:brother',
        factValue: '@david',
        confidence: 1,
        importance: 5,
        pinned: true,
        source: 'explicit_tool',
        metadata: {},
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ],
  });
  assert.equal(mem.promptBlock, '');
});

test('Token due-diligence memo links every figure (price history, liquidity, holders, security, same-category comparables) to CoinGecko/GeckoTerminal and routes with 1-tool fast-lane', async () => {
  const mockCg = {
    fetchSolanaTokenDueDiligence: async () => ({
      mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
      name: 'Jupiter',
      symbol: 'JUP',
      coingeckoCoinId: 'jupiter-exchange-solana',
      priceUsd: 0.1946,
      priceChange24hPct: 1.62,
      volume24hUsd: 28_500_000,
      fdvUsd: 1_946_000_000,
      marketCapUsd: 520_000_000,
      totalReserveUsd: 3_040_140,
      gtScore: 89.6,
      holdersCount: 742_100,
      top10HolderPct: 64.7,
      mintAuthority: 'no',
      freezeAuthority: 'no',
      websites: ['https://jup.ag'],
      topPools: [
        {
          address: 'C1MgLjobfoLeoSawihuE5z9H5f3N6cA2mU8yR9v1pump',
          name: 'JUP / SOL',
          dex: 'orca',
          reserveUsd: 1_240_000,
          volume24hUsd: 9_800_000,
          priceChange24hPct: 1.5,
          buys24h: 4100,
          sells24h: 3900,
        },
      ],
      topHolders: [],
      ohlcvVolatilityPct24h: 5.4,
      priceHistory: {
        change24hPct: 1.62,
        change7dPct: -4.15,
        change30dPct: 12.8,
        high24hUsd: 0.201,
        low24hUsd: 0.189,
        athUsd: 2.0,
        athChangePct: -90.27,
        ohlcvVolatilityPct24h: 5.4,
      },
      categories: ['Decentralized Exchange (DEX)', 'Solana Ecosystem'],
      categoryComparables: {
        categoryName: 'Decentralized Exchange (DEX)',
        categorySlug: 'decentralized-exchange',
        categoryUrl: 'https://www.coingecko.com/en/categories/decentralized-exchange',
        peers: [
          {
            id: 'raydium',
            symbol: 'RAY',
            name: 'Raydium',
            priceUsd: 1.85,
            marketCapUsd: 530_000_000,
            volume24hUsd: 42_000_000,
            priceChange24hPct: 2.4,
            priceChange7dPct: 6.1,
            url: 'https://www.coingecko.com/en/coins/raydium',
          },
          {
            id: 'orca',
            symbol: 'ORCA',
            name: 'Orca',
            priceUsd: 2.42,
            marketCapUsd: 135_000_000,
            volume24hUsd: 14_000_000,
            priceChange24hPct: -1.1,
            priceChange7dPct: 3.3,
            url: 'https://www.coingecko.com/en/coins/orca',
          },
        ],
      },
      sourceLinks: {
        coinGeckoUrl: 'https://www.coingecko.com/en/coins/jupiter-exchange-solana',
        geckoTerminalTokenUrl:
          'https://www.geckoterminal.com/solana/tokens/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
        topPoolUrl:
          'https://www.geckoterminal.com/solana/pools/C1MgLjobfoLeoSawihuE5z9H5f3N6cA2mU8yR9v1pump',
        categoryUrl: 'https://www.coingecko.com/en/categories/decentralized-exchange',
        coingeckoApiUrl: 'https://www.coingecko.com/en/api',
      },
      citations: [],
    }),
  } as unknown as CoinGeckoAnalystService;

  const guard = new SolanaGuardService(mockCg);
  const report = await guard.runTokenDueDiligence('JUP');
  assert.equal(report.verdict, 'CAUTION');
  assert.match(report.memo, /\[\$0\.1946\]\(https:\/\/www\.coingecko\.com\/en\/coins\/jupiter-exchange-solana\)/);
  assert.match(report.memo, /7d \[-4\.15%\]\(https:\/\/www\.coingecko\.com\/en\/coins\/jupiter-exchange-solana\)/);
  assert.match(report.memo, /30d \[\+12\.80%\]\(https:\/\/www\.coingecko\.com\/en\/coins\/jupiter-exchange-solana\)/);
  assert.match(report.memo, /\[\$3\.04M\]\(https:\/\/www\.geckoterminal\.com\/solana\/pools\/C1MgLjobfoLeoSawihuE5z9H5f3N6cA2mU8yR9v1pump\)/);
  assert.match(report.memo, /\[64\.7%\]\(https:\/\/www\.geckoterminal\.com\/solana\/tokens\/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN\)/);
  assert.match(report.memo, /\[Decentralized Exchange \(DEX\)\]\(https:\/\/www\.coingecko\.com\/en\/categories\/decentralized-exchange\)/);
  assert.match(report.memo, /\[RAY\]\(https:\/\/www\.coingecko\.com\/en\/coins\/raydium\)/);
  assert.match(report.memo, /\[ORCA\]\(https:\/\/www\.coingecko\.com\/en\/coins\/orca\)/);
  assert.match(report.memo, /\[CoinGecko API\]\(https:\/\/www\.coingecko\.com\/en\/api\)/);

  // Full prompt with "price history", "Jupiter", "pools", "same-category comparables" stays pure 1-tool Solana fast-lane
  const memoPrompt =
    'Write a due-diligence memo on Jupiter on Solana with price history, liquidity, holder concentration, security flags, pools, and same-category comparables';
  const memoDomains = classifyTurnDomains(memoPrompt);
  assert.deepEqual(Array.from(memoDomains), ['solana_rail']);

  const openAiCatalog = MCP_TOOLS.map((t) => ({
    type: 'function' as const,
    function: { name: t.name, description: t.description, parameters: { type: 'object', properties: {} } },
  }));
  const memoTools = selectScopedToolsForTurn(openAiCatalog, memoDomains, memoPrompt);
  assert.deepEqual(
    memoTools.map((t) => (t.type === 'function' ? t.function.name : '')),
    ['solana_coingecko_due_diligence']
  );
  assert.deepEqual(detectReadOnlyFastLane(memoPrompt), {
    specialist: 'solana',
    capability: 'solana_coingecko_due_diligence',
    domain: 'solana_rail',
  });

  // Raw SPL mint address (even WITHOUT the word "mint") and even if Gemini Live erroneously
  // invoked `delegate_market_research` MUST route to Solana due-diligence, NEVER Sui market intel!
  const rawMintPrompt =
    'Write a due-diligence memo on DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263 on Solana with price history, liquidity, holders, security flags, and comparables';
  assert.deepEqual(
    selectScopedToolsForTurn(openAiCatalog, classifyTurnDomains(rawMintPrompt), rawMintPrompt).map(
      (t) => (t.type === 'function' ? t.function.name : '')
    ),
    ['solana_coingecko_due_diligence']
  );
  assert.deepEqual(
    detectReadOnlyFastLane(rawMintPrompt, undefined, 'delegate_market_research'),
    {
      specialist: 'solana',
      capability: 'solana_coingecko_due_diligence',
      domain: 'solana_rail',
    }
  );

  // Voice-then-paste flow: user speaks "Write a due-diligence memo on Solana, I will send the address",
  // then pastes ONLY the bare 44-char base58 BONK mint address in Chat.
  const bareBonkMint = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
  assert.equal(isStandaloneSolanaBase58Address(bareBonkMint), true);
  assert.equal(isStandaloneSolanaBase58Address('0x65922a0e04c696cf7e180ab6845420ea1ce45c137f20d32ce1c0da29a138c12e'), false);
  assert.equal(isStandaloneSolanaBase58Address('supercalifragilisticexpialidocious'), false);
  assert.deepEqual(Array.from(classifyTurnDomains(bareBonkMint)), ['solana_rail']);
  assert.equal(isSkippedActionableLiveVoiceTurn(bareBonkMint, ''), true);

  const voiceThenPasteHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [
    {
      role: 'user',
      content:
        'Write a due-diligence memo on Solana with price history, liquidity, holders, security flags, and comparables, I will send you the address',
    },
    { role: 'assistant', content: 'Sure, please share the Solana token address.' },
  ];
  assert.deepEqual(selectSolanaSubIntentTools(bareBonkMint, voiceThenPasteHistory), [
    'solana_coingecko_due_diligence',
  ]);
  assert.deepEqual(
    detectReadOnlyFastLane(bareBonkMint, voiceThenPasteHistory, 'delegate_market_research'),
    {
      specialist: 'solana',
      capability: 'solana_coingecko_due_diligence',
      domain: 'solana_rail',
    }
  );
  const stitched = resolveStandaloneSolanaAddressFollowup(bareBonkMint, voiceThenPasteHistory);
  assert.match(stitched, /DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263/);
  assert.match(stitched, /due-diligence memo/i);

  // Deterministic short-circuit preserves 100% of linked figures on screen without LLM paraphrasing,
  // while sanitizeForSpeech speaks link labels cleanly (NEVER "on Suiscan").
  const detReply = tryDeterministicToolReply(
    [
      {
        tool: 'solana_coingecko_due_diligence',
        args: { token: 'JUP' },
        result: JSON.stringify(report),
      },
    ],
    memoPrompt
  );
  assert.equal(detReply, report.memo);
  const spoken = sanitizeForSpeech(detReply || '');
  assert.doesNotMatch(spoken, /on Suiscan|https?:\/\//i);
  assert.match(spoken, /\$0\.1946/);
  assert.match(spoken, /64\.7%/);

  // Compound 3-part Solana prompt mounts all 3 tools cleanly, and USD resolves to canonical USDC (never a scam $USD mint)
  const compoundPrompt =
    'Explain why BONK moved in the last 24 hours, then write a due-diligence memo with same-category comparables and tell me if swapping 1 SOL to BONK is safe';
  assert.deepEqual(Array.from(classifyTurnDomains(compoundPrompt)), ['solana_rail']);
  const compoundTools = selectSolanaSubIntentTools(compoundPrompt);
  assert.ok(compoundTools.includes('solana_coingecko_why_moved'));
  assert.ok(compoundTools.includes('solana_coingecko_due_diligence'));
  assert.ok(compoundTools.includes('solana_coingecko_price_guard'));
  const cgSvc = new CoinGeckoAnalystService();
  assert.equal(
    cgSvc.resolveKnownSolanaToken('USD')?.mint,
    'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
  );

  // Megafilter pool scout prompt routes strictly to pool_scout and auto-recovers if Gemini Live ever verbally refuses
  const scoutPrompt =
    'Scout new Solana pools with CoinGecko Megafilter requiring at least 100000 dollars liquidity and 50000 dollars volume, then explain which pool has the healthiest buy-to-sell turnover';
  assert.deepEqual(Array.from(classifyTurnDomains(scoutPrompt)), ['solana_rail']);
  assert.deepEqual(selectSolanaSubIntentTools(scoutPrompt), ['solana_coingecko_pool_scout']);
  assert.equal(
    isSkippedActionableLiveVoiceTurn(
      scoutPrompt,
      'I cannot check for news or perform analysis involving Solana and CoinGecko, as those are restricted terms for my tools.'
    ),
    true
  );
});

test('SolanaGuardService: Megafilter pool scout drops spoofed reserves & one-sided sell locks and ranks healthiest turnover pool', async () => {
  const fakeCg = {
    screenSolanaPoolsMegafilter: async () => ({
      usedMegafilter: true,
      citation: {
        endpoint: '/onchain/pools/megafilter',
        url: 'https://www.coingecko.com/en/api',
        fetchedAt: new Date().toISOString(),
        summary: 'mock megafilter',
      },
      pools: [
        {
          poolAddress: 'SpoofReserve1111111111111111111111111111111',
          name: 'MONERO / SOL',
          dex: 'raydium-clmm',
          baseTokenMint: 'FakeMint11111111111111111111111111111111111',
          baseTokenSymbol: 'MONERO',
          quoteTokenSymbol: 'SOL',
          priceUsd: 261.35,
          reserveUsd: 266_229_185_298,
          volume24hUsd: 623_676,
          priceChange24hPct: 0.29,
          buys24h: 116,
          sells24h: 5,
          poolCreatedAt: new Date().toISOString(),
          fdvUsd: 261_000_000_000,
        },
        {
          poolAddress: 'OneSidedTrap1111111111111111111111111111111',
          name: 'LOCKED / SOL',
          dex: 'pumpswap',
          baseTokenMint: 'TrapMint11111111111111111111111111111111111',
          baseTokenSymbol: 'LOCKED',
          quoteTokenSymbol: 'SOL',
          priceUsd: 0.001,
          reserveUsd: 200_000,
          volume24hUsd: 500_000,
          priceChange24hPct: 45,
          buys24h: 240,
          sells24h: 10,
          poolCreatedAt: new Date().toISOString(),
          fdvUsd: 1_000_000,
        },
        {
          poolAddress: 'ThinTxPool111111111111111111111111111111111',
          name: 'UOF / SOL',
          dex: 'pumpswap',
          baseTokenMint: 'ThinMint11111111111111111111111111111111111',
          baseTokenSymbol: 'UOF',
          quoteTokenSymbol: 'SOL',
          priceUsd: 0.71,
          reserveUsd: 1_701_537,
          volume24hUsd: 849_213,
          priceChange24hPct: 120,
          buys24h: 29,
          sells24h: 18,
          poolCreatedAt: new Date().toISOString(),
          fdvUsd: 713_000_000,
        },
        {
          poolAddress: 'HealthyPool11111111111111111111111111111111',
          name: 'MOTES / SOL',
          dex: 'pumpswap',
          baseTokenMint: 'MotesMint1111111111111111111111111111111111',
          baseTokenSymbol: 'MOTES',
          quoteTokenSymbol: 'SOL',
          priceUsd: 0.0000828,
          reserveUsd: 147_658,
          volume24hUsd: 3_721_669,
          priceChange24hPct: 22,
          buys24h: 7826,
          sells24h: 4810,
          poolCreatedAt: new Date().toISOString(),
          fdvUsd: 82_800,
        },
      ],
    }),
  } as unknown as CoinGeckoAnalystService;

  const guard = new SolanaGuardService(fakeCg);
  const report = await guard.scoutNewSolanaPools({
    minReserveUsd: 100_000,
    minVolume24hUsd: 50_000,
    onlyNew: true,
  });

  assert.equal(report.rejectedCount, 2);
  assert.ok(report.rejectedSamples.some((r) => r.name === 'MONERO / SOL' && /Spoofed/i.test(r.reason)));
  assert.ok(report.rejectedSamples.some((r) => r.name === 'LOCKED / SOL' && /one-sided/i.test(r.reason)));
  assert.equal(report.passedCount, 2);
  assert.equal(report.healthiestTurnoverPool?.name, 'MOTES / SOL');
  assert.match(
    report.healthiestTurnoverPool?.poolUrl || '',
    /^https:\/\/www\.geckoterminal\.com\/solana\/pools\/HealthyPool/
  );
  assert.equal(report.healthiestTurnoverPool?.volumeToReserveRatio, 25.2);
});
