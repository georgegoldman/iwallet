import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  Connection,
  Keypair,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import * as multisig from '@sqds/multisig';
import {
  CoinGeckoAnalystService,
  computeDexOhlcvHistoryFallback,
  parseSolanaMintRpcSecurity,
} from './coingecko-analyst.service.js';
import {
  DEFAULT_SOLANA_GUARD_POLICY,
  SolanaGuardService,
  buildSourceLinkedDueDiligenceMemo,
} from './solana-guard.service.js';
import {
  createIWalletCoinGeckoPriceGuardPlugin,
  useSolanaAgentKitPlugin,
  type SolanaAgentKitLike,
} from './solana-agent-kit-plugin.js';
import {
  SolanaAlertBriefService,
  normalizeWatchlistToken,
} from './solana-alert-brief.service.js';
import { SquadsTreasuryService } from './squads-treasury.service.js';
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
  buildWorkerIntentKey,
  isSkippedActionableLiveVoiceTurn,
  isStalledProcessingPromise,
  isUnverifiedBalanceVoiceTurn,
  normalizeVoiceAsrTranscript,
  resolveStalledRecoveryPrompt,
  resolveStandaloneSolanaAddressFollowup,
} from '../live-voice/live-voice.service.js';
import { MCP_TOOLS } from '../mcp/tools/index.js';
import { ALLOWED_WORKER_ENV_PREFIXES } from '../mcp/worker/session-runner.js';
import {
  computeSolanaIntentHash,
  computeSolanaSplIntentHash,
  decodeSplPolicyStateAccount,
  decodeVaultStateAccount,
  deriveAssociatedTokenAddress,
  deriveSolanaSplPolicyPda,
  deriveSolanaVaultPdas,
  encodeInitVaultIxData,
  encodeOwnerWithdrawSplIxData,
  encodeSetSplPolicyIxData,
  encodeWithdrawSplWithProofIxData,
  encodeWithdrawWithProofIxData,
  isTransientSolanaRpcError,
  SolanaVaultService,
  SPL_POLICY_STATE_LEN,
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

test('Standalone iwallet-solana-coingecko-mcp server mounts all 8 Solana+CoinGecko tools cleanly over MCP', async () => {
  const server = createSolanaCoinGeckoMcpServer();
  const client = new Client({ name: 'test-solana-mcp-client', version: '1.0.0' });
  const [cTransport, sTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(sTransport), client.connect(cTransport)]);
  try {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    assert.ok(names.includes('solana_coingecko_due_diligence'));
    assert.ok(names.includes('solana_coingecko_price_guard'));
    assert.ok(names.includes('solana_guarded_swap'));
    assert.ok(names.includes('solana_coingecko_why_moved'));
    assert.ok(names.includes('solana_coingecko_pool_scout'));
    assert.ok(names.includes('solana_treasury_audit'));
    assert.ok(names.includes('solana_squads_treasury'));
    assert.ok(names.includes('solana_get_zk_vault'));
    assert.ok(names.includes('solana_execute_atomic_ptb'));
    assert.equal(names.length, 9);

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
  assert.ok(scopedSolTools.length <= 10, `Expected <= 10 scoped tools on Solana turn, got ${scopedSolTools.length}`);
  assert.ok(scopedSolTools.some((t) => t.type === 'function' && t.function.name === 'solana_coingecko_price_guard'));
  assert.ok(!scopedSolTools.some((t) => t.type === 'function' && t.function.name === 'execute_spot_swap'));

  // Solana atomic PTB prompts route strictly to solana_execute_atomic_ptb without Sui bleed
  const solPtbPrompt =
    'Build an atomic Solana PTB that swaps 1 SOL to USDC and pipes the output via BalanceDelta into a transfer';
  const solPtbDomains = classifyTurnDomains(solPtbPrompt);
  assert.deepEqual(Array.from(solPtbDomains), ['solana_rail']);
  const solPtbTools = selectScopedToolsForTurn(openAiCatalog, solPtbDomains, solPtbPrompt);
  assert.deepEqual(
    solPtbTools.map((t) => (t.type === 'function' ? t.function.name : '')),
    ['solana_execute_atomic_ptb']
  );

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

test('TypeScript SPL Groth16 intent hash, SplPolicyState decoder, and Borsh encoders match Rust byte-for-byte', () => {
  const vault = new PublicKey(Uint8Array.from(Array(32).fill(1)));
  const mint = new PublicKey(Uint8Array.from(Array(32).fill(2)));
  const nonce = Uint8Array.from(Array(32).fill(3));
  const destAta = new PublicKey(Uint8Array.from(Array(32).fill(4)));

  const splHash = computeSolanaSplIntentHash(vault, mint, nonce, 1_500_000n, destAta);
  assert.equal(
    Buffer.from(splHash).toString('hex'),
    '05e70193eb0120b25f81d7c95aa5b9adf059e7662806be670cb02f71ced8e175'
  );
  assert.ok(splHash[0]! <= 0x1f);

  const setPolicyIx = encodeSetSplPolicyIxData({
    maxTxAmount: 25_000_000n,
    dailyCapAmount: 100_000_000n,
    paused: false,
  });
  assert.equal(setPolicyIx.length, 18);
  assert.equal(setPolicyIx.readUInt8(0), 5);
  assert.equal(setPolicyIx.readBigUInt64LE(1), 25_000_000n);
  assert.equal(setPolicyIx.readBigUInt64LE(9), 100_000_000n);
  assert.equal(setPolicyIx.readUInt8(17), 0);

  const withdrawSplIx = encodeWithdrawSplWithProofIxData({
    amount: 5_000_000n,
    decimals: 6,
    nonce,
    proofA: new Uint8Array(64).fill(0x11),
    proofB: new Uint8Array(128).fill(0x22),
    proofC: new Uint8Array(64).fill(0x33),
  });
  assert.equal(withdrawSplIx.length, 298);
  assert.equal(withdrawSplIx.readUInt8(0), 6);
  assert.equal(withdrawSplIx.readBigUInt64LE(1), 5_000_000n);
  assert.equal(withdrawSplIx.readUInt8(9), 6);

  const ownerSplIx = encodeOwnerWithdrawSplIxData({ amount: 12_345_678n, decimals: 6 });
  assert.equal(ownerSplIx.length, 10);
  assert.equal(ownerSplIx.readUInt8(0), 7);
  assert.equal(ownerSplIx.readBigUInt64LE(1), 12_345_678n);
  assert.equal(ownerSplIx.readUInt8(9), 6);

  // SplPolicyState 107-byte decoder round-trip
  const programId = new PublicKey('DQjPrzkoJbRr1PWsyRNVHkiGZ7VJYfUnaRNpCt2HLmSP');
  const { policyPda, policyBump } = deriveSolanaSplPolicyPda(programId, vault, mint);
  const rawPolicy = Buffer.alloc(SPL_POLICY_STATE_LEN);
  Buffer.from('IWSPLP01', 'ascii').copy(rawPolicy, 0);
  rawPolicy.writeUInt8(1, 8);
  rawPolicy.writeUInt8(policyBump, 9);
  Buffer.from(vault.toBytes()).copy(rawPolicy, 10);
  Buffer.from(mint.toBytes()).copy(rawPolicy, 42);
  rawPolicy.writeBigUInt64LE(25_000_000n, 74);
  rawPolicy.writeBigUInt64LE(100_000_000n, 82);
  rawPolicy.writeBigUInt64LE(15_000_000n, 90);
  rawPolicy.writeBigInt64LE(BigInt(Math.floor(Date.now() / 1000)), 98);
  rawPolicy.writeUInt8(0, 106);

  const decoded = decodeSplPolicyStateAccount(rawPolicy, policyPda, 6);
  assert.equal(decoded.exists, true);
  assert.equal(decoded.mint, mint.toBase58());
  assert.equal(decoded.maxTx, 25);
  assert.equal(decoded.dailyCap, 100);
  assert.equal(decoded.spentToday, 15);
  assert.equal(decoded.remainingDaily, 85);
  assert.equal(decoded.paused, false);

  // Deterministic ATA derivation smoke test
  const ata = deriveAssociatedTokenAddress(vault, mint);
  assert.ok(ata.toBase58().length >= 32);
});

test('JitoSOL known mint, 7d/30d DEX OHLCV fallback for unlisted mints, and Token-2022 RPC security flags', async () => {
  const cg = new CoinGeckoAnalystService();

  // 1. JitoSOL resolves by ticker or mint and classifies cleanly to solana_rail
  const byTicker = cg.resolveKnownSolanaToken('JitoSOL');
  const byDollar = cg.resolveKnownSolanaToken('$jitosol');
  const byMint = cg.resolveKnownSolanaToken('J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn');
  assert.equal(byTicker?.mint, 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn');
  assert.equal(byTicker?.coingeckoId, 'jito-staked-sol');
  assert.equal(byTicker?.decimals, 9);
  assert.deepEqual(byDollar, byTicker);
  assert.deepEqual(byMint, byTicker);
  assert.deepEqual(
    Array.from(classifyTurnDomains('Write a due-diligence memo on JitoSOL')),
    ['solana_rail']
  );

  // 2. 7d / 30d DEX OHLCV fallback for unlisted long-tail mints
  const baseTs = 1_795_000_000;
  const candles31 = Array.from({ length: 31 }, (_, i) => {
    // day 0 = $1.00, day 23 (7d ago) = $1.25, day 30 (now) = $1.50
    const price = i === 0 ? 1.0 : i === 23 ? 1.25 : i === 30 ? 1.5 : 1.1;
    return [baseTs + i * 86_400, price, price * 1.1, price * 0.9, price, 50_000];
  });
  const hist31 = computeDexOhlcvHistoryFallback(candles31, 1.5);
  assert.equal(hist31.change7dPct, 20); // (1.5 - 1.25) / 1.25 = +20%
  assert.equal(hist31.change30dPct, 50); // (1.5 - 1.0) / 1.0 = +50%
  assert.equal(hist31.dexHistoryDays, 31);
  assert.ok((hist31.dexHigh30dUsd || 0) >= 1.65);

  // Young 10-day pool computes 7d cleanly without fabricating 30d
  const candles10 = candles31.slice(-10);
  const hist10 = computeDexOhlcvHistoryFallback(candles10, 1.5);
  assert.equal(hist10.change7dPct, 20);
  assert.equal(hist10.change30dPct, null);

  // 3. Token-2022 RPC security parser detects dangerous extensions deterministically
  const riskyMint = 'Risky2022Mint1111111111111111111111111111111';
  const parsed2022 = parseSolanaMintRpcSecurity(riskyMint, {
    owner: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
    data: {
      parsed: {
        info: {
          decimals: 6,
          mintAuthority: null,
          freezeAuthority: null,
          extensions: [
            { extension: 'permanentDelegate', state: { delegate: 'De1egate1111111111111111111111111111111111' } },
            { extension: 'transferHook', state: { programId: 'HookProg1111111111111111111111111111111111' } },
            {
              extension: 'transferFeeConfig',
              state: {
                newerTransferFee: { transferFeeBasisPoints: 800 },
                olderTransferFee: { transferFeeBasisPoints: 500 },
              },
            },
            { extension: 'defaultAccountState', state: { state: 'frozen' } },
          ],
        },
      },
    },
  });
  assert.equal(parsed2022.checkedOnChain, true);
  assert.equal(parsed2022.isToken2022, true);
  assert.equal(parsed2022.transferFeeBps, 800);
  assert.equal(parsed2022.defaultAccountState, 'frozen');
  assert.ok(parsed2022.permanentDelegate);
  assert.ok(parsed2022.transferHookProgramId);

  const fakeCg = {
    fetchSolanaTokenDueDiligence: async () => ({
      mint: riskyMint,
      name: 'Trap2022',
      symbol: 'TRAP',
      decimals: 6,
      coingeckoCoinId: null,
      priceUsd: 0.05,
      priceChange24hPct: 12.4,
      volume24hUsd: 250_000,
      fdvUsd: 5_000_000,
      marketCapUsd: null,
      totalReserveUsd: 180_000,
      gtScore: 72,
      holdersCount: 1400,
      top10HolderPct: 32,
      mintAuthority: 'renounced',
      freezeAuthority: 'renounced',
      websites: [],
      topPools: [
        {
          address: 'PoolTrap11111111111111111111111111111111111',
          name: 'TRAP / SOL',
          dex: 'raydium',
          reserveUsd: 180_000,
          volume24hUsd: 250_000,
          priceChange24hPct: 12.4,
          buys24h: 320,
          sells24h: 210,
        },
      ],
      topHolders: [],
      ohlcvVolatilityPct24h: 18.2,
      priceHistory: {
        change24hPct: 12.4,
        change7dPct: hist31.change7dPct,
        change30dPct: hist31.change30dPct,
        high24hUsd: 0.055,
        low24hUsd: 0.046,
        athUsd: null,
        athChangePct: null,
        ohlcvVolatilityPct24h: 18.2,
        dexHigh30dUsd: 0.08,
        dexLow30dUsd: 0.03,
        dexHistoryDays: 31,
        historySource: 'dex_ohlcv_fallback' as const,
      },
      onChainSecurity: parsed2022,
      categories: [],
      categoryComparables: null,
      sourceLinks: {
        coinGeckoUrl: null,
        geckoTerminalTokenUrl: `https://www.geckoterminal.com/solana/tokens/${riskyMint}`,
        topPoolUrl: 'https://www.geckoterminal.com/solana/pools/PoolTrap11111111111111111111111111111111111',
        categoryUrl: null,
        coingeckoApiUrl: 'https://www.coingecko.com/en/api',
      },
      citations: [],
    }),
  } as unknown as CoinGeckoAnalystService;

  const guard = new SolanaGuardService(fakeCg);
  const report = await guard.runTokenDueDiligence(riskyMint);
  assert.equal(report.verdict, 'BLOCK');
  assert.ok(report.flags.some((f) => f.code === 'TOKEN_2022_PERMANENT_DELEGATE'));
  assert.ok(report.flags.some((f) => f.code === 'TOKEN_2022_TRANSFER_HOOK'));
  assert.ok(report.flags.some((f) => f.code === 'TOKEN_2022_TRANSFER_FEE' && f.severity === 'critical'));
  assert.ok(report.flags.some((f) => f.code === 'TOKEN_2022_DEFAULT_FROZEN'));

  const memo = buildSourceLinkedDueDiligenceMemo(report.token, report.verdict, report.riskScore, report.flags);
  assert.match(memo, /7d DEX \[\+20\.00%\]\(https:\/\/www\.geckoterminal\.com\/solana\/pools\/PoolTrap/);
  assert.match(memo, /30d DEX \[\+50\.00%\]\(https:\/\/www\.geckoterminal\.com\/solana\/pools\/PoolTrap/);
  assert.match(memo, /Token-2022 \(permanent delegate, transfer hook, transfer fee 8\.00%, default frozen\)/);

  // 4. Worker env allowlist propagates SOLANA_ / COINGECKO_ / JUPITER_ into isolated MCP subprocesses
  assert.ok(ALLOWED_WORKER_ENV_PREFIXES.includes('SOLANA_'));
  assert.ok(ALLOWED_WORKER_ENV_PREFIXES.includes('COINGECKO_'));
  assert.ok(ALLOWED_WORKER_ENV_PREFIXES.includes('JUPITER_'));

  // 5. Missing/unverified RPC authority NEVER lies as "renounced" and missing pool reserve emits DATA_INCOMPLETE (not LOW_LIQUIDITY)
  const unverifiedCg = {
    fetchSolanaTokenDueDiligence: async () => ({
      mint: riskyMint,
      name: 'UnverifiedToken',
      symbol: 'UNV',
      decimals: 6,
      coingeckoCoinId: null,
      priceUsd: 1.0,
      priceChange24hPct: 0.1,
      volume24hUsd: 100_000,
      fdvUsd: null,
      marketCapUsd: 1_000_000,
      totalReserveUsd: null,
      gtScore: 70,
      holdersCount: 500,
      top10HolderPct: 30,
      mintAuthority: null,
      freezeAuthority: null,
      websites: [],
      topPools: [],
      topHolders: [],
      ohlcvVolatilityPct24h: null,
      onChainSecurity: null,
      categories: [],
      categoryComparables: null,
      citations: [],
    }),
  } as unknown as CoinGeckoAnalystService;
  const unvReport = await new SolanaGuardService(unverifiedCg).runTokenDueDiligence(riskyMint);
  assert.ok(unvReport.flags.some((f) => f.code === 'DATA_INCOMPLETE'));
  assert.ok(!unvReport.flags.some((f) => f.code === 'LOW_LIQUIDITY'));
  assert.match(unvReport.memo, /mint authority \[unverified\]/);
  assert.match(unvReport.memo, /freeze authority \[unverified\]/);
  assert.doesNotMatch(unvReport.memo, /mint authority \[renounced\]/);
});

test('Why-Moved includes CoinGecko AI Coin Insights, 24h Category Moves, New-Pool Activity & inline links; Pool Scout drops live mint authority & wash trades', async () => {
  const fakeCg = {
    fetchSolanaTokenDueDiligence: async () => ({
      mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
      name: 'Bonk',
      symbol: 'BONK',
      decimals: 5,
      coingeckoCoinId: 'bonk',
      priceUsd: 0.000018,
      priceChange24hPct: 14.5,
      volume24hUsd: 8_500_000,
      fdvUsd: 1_600_000_000,
      marketCapUsd: 1_300_000_000,
      totalReserveUsd: 4_200_000,
      gtScore: 91,
      holdersCount: 1_026_000,
      top10HolderPct: 38,
      mintAuthority: 'renounced',
      freezeAuthority: 'renounced',
      websites: [],
      topPools: [
        {
          address: 'BonkTopPool11111111111111111111111111111111',
          name: 'BONK / SOL',
          dex: 'raydium',
          reserveUsd: 2_500_000,
          volume24hUsd: 4_000_000,
          priceChange24hPct: 14.5,
          buys24h: 4200,
          sells24h: 2100,
          poolCreatedAt: new Date().toISOString(),
        },
      ],
      topHolders: [],
      ohlcvVolatilityPct24h: 16.4,
      categories: ['Meme', 'Solana Ecosystem'],
      sourceLinks: {
        coinGeckoUrl: 'https://www.coingecko.com/en/coins/bonk',
        geckoTerminalTokenUrl: 'https://www.geckoterminal.com/solana/tokens/DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
        topPoolUrl: 'https://www.geckoterminal.com/solana/pools/BonkTopPool11111111111111111111111111111111',
        categoryUrl: 'https://www.coingecko.com/en/categories/meme-token',
        coingeckoApiUrl: 'https://www.coingecko.com/en/api',
      },
      citations: [],
    }),
    getTrendingSolanaPools: async () => ({
      pools: [],
      citation: { provider: 'CoinGecko API', plan: 'analyst-pro', endpoint: '/trending', fetchedAt: '', attributionUrl: '' },
    }),
    getNewSolanaPools: async () => ({
      pools: [
        {
          poolAddress: 'NewBonkPool11111111111111111111111111111111',
          name: 'BONK / USDC',
          dex: 'orca',
          baseTokenMint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
          baseTokenSymbol: 'BONK',
          quoteTokenSymbol: 'USDC',
          priceUsd: 0.000018,
          reserveUsd: 150_000,
          volume24hUsd: 420_000,
          priceChange24hPct: 14.5,
          buys24h: 500,
          sells24h: 200,
          poolCreatedAt: new Date().toISOString(),
          fdvUsd: 1_600_000_000,
        },
      ],
      citation: { provider: 'CoinGecko API', plan: 'analyst-pro', endpoint: '/new_pools', fetchedAt: '', attributionUrl: '' },
    }),
    getTopGainersLosers: async () => null,
    getCoinInsights: async () => ({
      insights: [
        {
          title: 'BONK Surpasses 1 Million Holders on Solana',
          description: 'Holder count crossed 1.026M on Solana.',
          postedAt: '2026-12-12T10:00:00Z',
          relatedCoinIds: ['bonk'],
          url: 'https://www.coingecko.com/en/coins/bonk',
        },
      ],
      citation: { provider: 'CoinGecko API', plan: 'analyst-pro', endpoint: '/insights?coin_id=bonk', fetchedAt: '', attributionUrl: '' },
    }),
    getCategoriesMarketData: async () => ({
      categories: [
        {
          id: 'meme-token',
          name: 'Meme',
          marketCapChange24hPct: 5.42,
          volume24hUsd: 9_000_000_000,
          marketCapUsd: 60_000_000_000,
          url: 'https://www.coingecko.com/en/categories/meme-token',
        },
      ],
      citation: { provider: 'CoinGecko API', plan: 'analyst-pro', endpoint: '/coins/categories', fetchedAt: '', attributionUrl: '' },
    }),
    screenSolanaPoolsMegafilter: async () => ({
      usedMegafilter: true,
      citation: { provider: 'CoinGecko API', plan: 'analyst-pro', endpoint: '/megafilter', fetchedAt: '', attributionUrl: '' },
      pools: [
        {
          poolAddress: 'LiveMintPool1111111111111111111111111111111',
          name: 'MINTLIVE / SOL',
          dex: 'raydium',
          baseTokenMint: 'LiveMint11111111111111111111111111111111111',
          baseTokenSymbol: 'MINTLIVE',
          quoteTokenSymbol: 'SOL',
          priceUsd: 0.02,
          reserveUsd: 120_000,
          volume24hUsd: 240_000,
          priceChange24hPct: 12,
          buys24h: 300,
          sells24h: 210,
          poolCreatedAt: new Date().toISOString(),
          fdvUsd: 2_000_000,
        },
        {
          poolAddress: 'WashTradePool111111111111111111111111111111',
          name: 'WASH / SOL',
          dex: 'pumpswap',
          baseTokenMint: 'WashMint11111111111111111111111111111111111',
          baseTokenSymbol: 'WASH',
          quoteTokenSymbol: 'SOL',
          priceUsd: 0.01,
          reserveUsd: 140_000,
          volume24hUsd: 400_000,
          priceChange24hPct: 18,
          buys24h: 500,
          sells24h: 400,
          poolCreatedAt: new Date().toISOString(),
          fdvUsd: 1_000_000,
        },
        {
          poolAddress: 'CleanOrgPool1111111111111111111111111111111',
          name: 'CLEAN / SOL',
          dex: 'orca',
          baseTokenMint: 'CleanMint1111111111111111111111111111111111',
          baseTokenSymbol: 'CLEAN',
          quoteTokenSymbol: 'SOL',
          priceUsd: 0.05,
          reserveUsd: 220_000,
          volume24hUsd: 660_000,
          priceChange24hPct: 9,
          buys24h: 800,
          sells24h: 600,
          poolCreatedAt: new Date().toISOString(),
          fdvUsd: 5_000_000,
        },
      ],
    }),
    inspectSolanaMintsBatchOnChainSecurity: async () =>
      new Map([
        [
          'LiveMint11111111111111111111111111111111111',
          parseSolanaMintRpcSecurity('LiveMint11111111111111111111111111111111111', {
            owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
            data: { parsed: { info: { decimals: 6, mintAuthority: 'BadMinter1111111111111111111111111111111111', freezeAuthority: null } } },
          }),
        ],
        [
          'WashMint11111111111111111111111111111111111',
          parseSolanaMintRpcSecurity('WashMint11111111111111111111111111111111111', {
            owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
            data: { parsed: { info: { decimals: 6, mintAuthority: null, freezeAuthority: null } } },
          }),
        ],
        [
          'CleanMint1111111111111111111111111111111111',
          parseSolanaMintRpcSecurity('CleanMint1111111111111111111111111111111111', {
            owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
            data: { parsed: { info: { decimals: 6, mintAuthority: null, freezeAuthority: null } } },
          }),
        ],
      ]),
    getPoolRecentTrades: async (addr: string) => ({
      poolAddress: addr,
      tradeCount: 25,
      buys: 15,
      sells: 10,
      buyVolumeUsd: 20_000,
      sellVolumeUsd: 12_000,
      uniqueTradersCount: addr.startsWith('WashTradePool') ? 2 : 19,
      anomalousCount: 0,
      largestTradeUsd: 3_500,
      latestTradeAt: new Date().toISOString(),
      citation: { provider: 'CoinGecko API', plan: 'analyst-pro', endpoint: `/pools/${addr}/trades`, fetchedAt: '', attributionUrl: '' },
    }),
    getSolanaTokenSecurityInfo: async () => null,
    resolveKnownSolanaToken: (q: string) => new CoinGeckoAnalystService().resolveKnownSolanaToken(q),
    getSimplePrices: async () => ({
      data: { bonk: { usd: 0.000018, usd_24h_change: 14.5 } },
      citation: { provider: 'CoinGecko API', plan: 'analyst-pro', endpoint: '/simple/price', fetchedAt: '', attributionUrl: '' },
      cached: false,
    }),
  } as unknown as CoinGeckoAnalystService;

  const guard = new SolanaGuardService(fakeCg);

  // 1. Why-Moved includes AI Coin Insights, Category 24h Move, New-Pool Activity, and clickable inline links
  const why = await guard.explainTokenMove('BONK');
  assert.equal(why.coinInsights.length, 1);
  assert.equal(why.categoryMoves.length, 1);
  assert.equal(why.categoryMoves[0]?.marketCapChange24hPct, 5.42);
  assert.equal(why.newPoolActivity.detected, true);
  assert.match(why.memo, /BONK Surpasses 1 Million Holders/);
  assert.match(why.memo, /\[Meme \(\+5\.42% 24h\)\]\(https:\/\/www\.coingecko\.com\/en\/categories\/meme-token\)/);
  assert.match(why.memo, /new Solana pools launched/);
  assert.match(why.memo, /https:\/\/www\.geckoterminal\.com\/solana\/pools\//);

  // 2. Pool Scout drops live mint authority AND wash-trading concentration while passing organic renounced pool
  const scout = await guard.scoutNewSolanaPools({ minReserveUsd: 50_000, minVolume24hUsd: 25_000 });
  assert.equal(scout.passedCount, 1);
  assert.equal(scout.passedPools[0]?.name, 'CLEAN / SOL');
  assert.equal(scout.passedPools[0]?.recentTrades?.uniqueTradersCount, 19);
  assert.equal(scout.rejectedCount, 2);
  assert.ok(scout.rejectedSamples.some((r) => r.code === 'MINT_AUTHORITY_ACTIVE' && r.name === 'MINTLIVE / SOL'));
  assert.ok(scout.rejectedSamples.some((r) => r.code === 'WASH_TRADING' && r.name === 'WASH / SOL'));
  assert.match(scout.brief, /Dropped Pools & Reasons/);

  // 3. Alert & Brief service validates webhook SSRF safely, triggers proactive spike alert, and emits live WS notification frame
  const wsFrames: any[] = [];
  const fakeGateway = {
    broadcastSystemAlert: (alert: any) => {
      wsFrames.push(alert);
      return 2;
    },
  } as any;
  const alerts = new SolanaAlertBriefService(fakeCg, guard, fakeGateway);
  assert.throws(() => alerts.updateConfig({ discordWebhookUrl: 'https://evil.example.com/hook' }), /Discord webhook URL/);
  const spikeRes = await alerts.checkWatchlistSpikes({
    watchlist: ['BONK'],
    thresholdPct: 10,
    postToChannels: false,
    source: 'solana_bg_cron',
  });
  assert.equal(spikeRes.triggeredAlerts.length, 1);
  assert.equal(spikeRes.triggeredAlerts[0]?.symbol, 'BONK');
  assert.equal(spikeRes.triggeredAlerts[0]?.deliveries.wsClients, 2);
  assert.equal(wsFrames.length, 1);
  assert.equal(wsFrames[0]?.source, 'solana_bg_cron');
  assert.equal(wsFrames[0]?.kind, 'spike_alert');
  assert.match(wsFrames[0]?.title, /BONK/);
  assert.ok(wsFrames[0]?.primaryUrl?.startsWith('https://'));
  assert.ok(alerts.getFeed().length >= 1);

  // 4. Context-engine sub-intent tool routing keeps Why-Moved and Pool-Scout isolated on rich prompts
  assert.deepEqual(
    selectSolanaSubIntentTools(
      'Why did JUP move today? Include AI coin insights, category moves, and new pool activity.'
    ),
    ['solana_coingecko_why_moved']
  );
  assert.deepEqual(
    selectSolanaSubIntentTools(
      'Scout new Solana pools and drop pools with live mint authority or wash trading'
    ),
    ['solana_coingecko_pool_scout']
  );
  const compound = selectSolanaSubIntentTools(
    'Explain why BONK moved in the last 24 hours, then write a due-diligence memo with same-category comparables and tell me if swapping 1 SOL to BONK is safe'
  );
  assert.ok(compound.includes('solana_coingecko_why_moved'));
  assert.ok(compound.includes('solana_coingecko_due_diligence'));
  assert.ok(compound.includes('solana_coingecko_price_guard'));
  assert.deepEqual(
    selectSolanaSubIntentTools(
      'Update my Solana pool scout rules to minimum $100k liquidity and run every 6 hours'
    ),
    ['solana_manage_alerts']
  );
  assert.deepEqual(
    selectSolanaSubIntentTools('Check my Solana watchlist for spikes right now'),
    ['solana_manage_alerts']
  );
});

test('SquadsTreasuryService: @sqds/multisig V4 rebalance proposal drafting, CoinGecko pool-liquidity TWAP sizing, saved policy & WS alert', async () => {
  const demoOwner = Keypair.generate().publicKey.toBase58();
  const fakeCg = {
    fetchSolanaTokenDueDiligence: async () => ({
      mint: 'So11111111111111111111111111111111111111112',
      symbol: 'SOL',
      name: 'Solana',
      priceUsd: 100,
      totalReserveUsd: 400_000,
      topPools: [
        {
          address: 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE',
          name: 'SOL / USDC',
          dex: 'orca',
          reserveUsd: 200_000,
          volume24hUsd: 1_500_000,
          priceChange24hPct: 2.1,
          buys24h: 2000,
          sells24h: 1800,
          poolCreatedAt: null,
        },
      ],
      citations: [
        {
          provider: 'CoinGecko API',
          plan: 'analyst-pro',
          endpoint: '/onchain/networks/solana/tokens/SOL',
          fetchedAt: new Date().toISOString(),
          attributionUrl: 'https://www.coingecko.com/en/api',
        },
      ],
    }),
  } as unknown as CoinGeckoAnalystService;

  const fakeGuard = {
    auditSolanaTreasury: async (address: string) => ({
      ok: true,
      address,
      cluster: 'devnet' as const,
      totalValueUsd: 50_000,
      solBalance: 500,
      solValueUsd: 50_000,
      stablecoinValueUsd: 0,
      stablecoinPct: 0,
      maxSingleAssetPct: 100,
      holdings: [
        {
          mint: 'So11111111111111111111111111111111111111112',
          symbol: 'SOL',
          amount: 500,
          priceUsd: 100,
          valueUsd: 50_000,
          allocationPct: 100,
        },
      ],
      alerts: [
        {
          severity: 'warning' as const,
          code: 'CONCENTRATION_BREACH',
          message: 'SOL represents 100% of treasury value (above 65% policy threshold).',
        },
        {
          severity: 'warning' as const,
          code: 'LOW_STABLECOIN_RUNWAY',
          message: 'Stablecoin buffer is 0% (below 20% policy floor).',
        },
      ],
      citations: [],
      attribution: 'Treasury valuations powered by CoinGecko API',
    }),
    checkAgentTradePriceSanity: async () => ({
      ok: true,
      verdict: 'ALLOW' as const,
      allowed: true,
      quoteSource: 'jupiter-live',
      expectedOutputAtCoingecko: 2000,
      quotedOutputAmount: 1995,
      deviationBps: 25,
      citations: [],
    }),
  } as unknown as SolanaGuardService;

  const wsAlerts: any[] = [];
  const fakeGateway = {
    broadcastSystemAlert: (a: any) => {
      wsAlerts.push(a);
      return 1;
    },
  } as any;

  const squadsSvc = new SquadsTreasuryService(fakeCg, fakeGuard, undefined, fakeGateway);
  squadsSvc.updatePolicy({
    targetAddress: demoOwner,
    minStablecoinPct: 25,
    maxSingleTokenPct: 60,
    maxTradeImpactBps: 50,
    monthlyBurnUsd: 5_000,
    minRunwayMonths: 6,
  });

  // 1. Rebalance of $30,000 against $200,000 Orca pool (est impact = 750 bps > 50 bps max)
  //    MUST automatically split into multi-tranche TWAP and build a valid @sqds/multisig VersionedTransaction
  const res = await squadsSvc.auditAndDraftRebalanceProposal({
    targetAddress: demoOwner,
    cluster: 'devnet',
    source: 'solana_ai_agent',
    notify: true,
  });

  assert.equal(res.ok, true);
  assert.ok(res.breaches.length >= 2);
  assert.ok(res.tradeSizing);
  assert.equal(res.tradeSizing.sellSymbol, 'SOL');
  assert.equal(res.tradeSizing.executionStrategy, 'SPLIT_TWAP');
  assert.ok(res.tradeSizing.recommendedTranches > 1, 'Large trade vs $200k pool must split into TWAP tranches');
  assert.equal(res.tradeSizing.deepestPool?.dex, 'orca');
  assert.ok(res.proposalDraft);
  assert.deepEqual(res.proposalDraft.instructionNames, [
    'squads_v4::vaultTransactionCreate',
    'squads_v4::proposalCreate',
  ]);

  // Verify the serialized base64 payload deserializes into a real Solana VersionedTransaction invoking Squads V4 PROGRAM_ID
  const rawBytes = Buffer.from(res.proposalDraft.serializedTxBase64, 'base64');
  const vtx = VersionedTransaction.deserialize(rawBytes);
  assert.equal(vtx.message.compiledInstructions.length, 2);
  const progKeys = vtx.message.staticAccountKeys.map((k) => k.toBase58());
  assert.ok(
    progKeys.includes(multisig.PROGRAM_ID.toBase58()),
    'Unsigned VersionedTransaction must invoke canonical Squads V4 program ID'
  );

  // Verify live WS notification frame fired
  assert.equal(wsAlerts.length, 1);
  assert.equal(wsAlerts[0]?.kind, 'treasury_alert');
  assert.equal(wsAlerts[0]?.source, 'solana_ai_agent');

  // Verify sub-intent routing for Squads Treasury prompts
  assert.deepEqual(
    selectSolanaSubIntentTools(
      'Audit my Squads treasury, size the rebalance against CoinGecko pool liquidity, and draft a Squads V4 rebalance proposal'
    ),
    ['solana_squads_treasury']
  );
  assert.deepEqual(
    selectSolanaSubIntentTools('Show my current Squads treasury policy so I can set parameters'),
    ['solana_squads_treasury']
  );
  assert.deepEqual(
    selectSolanaSubIntentTools('Stop all watchers'),
    ['solana_manage_alerts']
  );
  assert.deepEqual(
    selectSolanaSubIntentTools('Resume all background watchers'),
    ['solana_manage_alerts']
  );
});

test('Watcher monitored-item add/remove (tokens, voice aliases, clear) and Voice+Chat 1-tool routing', () => {
  // 1. Voice-friendly alias normalization
  assert.equal(normalizeWatchlistToken('$bonk'), 'BONK');
  assert.equal(normalizeWatchlistToken('Jupiter'), 'JUP');
  assert.equal(normalizeWatchlistToken('dogwifhat'), 'WIF');
  assert.equal(normalizeWatchlistToken('jito sol'), 'JitoSOL');
  assert.equal(
    normalizeWatchlistToken('DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'),
    'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'
  );

  // 2. Service add/remove/clear behavior without snapping back to defaults on empty
  const fakeCg = {} as CoinGeckoAnalystService;
  const fakeGuard = {} as SolanaGuardService;
  const alerts = new SolanaAlertBriefService(fakeCg, fakeGuard);
  assert.deepEqual(alerts.getPublicConfig().watchlistTokens, ['SOL', 'JUP', 'BONK', 'WIF', 'JitoSOL']);

  const added = alerts.addWatchlistItems(['raydium', 'PYTH', 'SOL']);
  assert.deepEqual(added.added, ['RAY', 'PYTH']);
  assert.deepEqual(added.alreadyWatched, ['SOL']);
  assert.deepEqual(added.watchlistTokens, ['SOL', 'JUP', 'BONK', 'WIF', 'JitoSOL', 'RAY', 'PYTH']);

  // Remove using spoken full names ("Jupiter", "dogwifhat", "jito sol") and ticker ("$bonk")
  const removed = alerts.removeWatchlistItems(['Jupiter', 'dogwifhat', '$bonk', 'jito sol', 'NOTHERE']);
  assert.deepEqual(removed.removed, ['JUP', 'BONK', 'WIF', 'JitoSOL']);
  assert.deepEqual(removed.notFound, ['NOTHERE']);
  assert.deepEqual(removed.watchlistTokens, ['SOL', 'RAY', 'PYTH']);

  // Removing remaining items cleanly empties the list (no silent revert to default 5)
  const emptied = alerts.removeWatchlistItems(['SOL', 'RAY', 'PYTH']);
  assert.deepEqual(emptied.watchlistTokens, []);
  assert.deepEqual(alerts.getPublicConfig().watchlistTokens, []);

  // 3. Natural chat & voice prompts route cleanly to solana_manage_alerts and Live Voice executes mutating turns
  const prompts = [
    'Remove BONK from my watchlist',
    'Stop watching WIF',
    'Add RAY and PYTH to my watchlist',
    'What is the watcher monitoring right now?',
    'Remove pool scout from my watchers',
    'Stop watching new pools',
  ];
  for (const p of prompts) {
    const domains = classifyTurnDomains(p);
    assert.equal(domains.has('solana_rail'), true, `Expected solana_rail for "${p}"`);
    assert.deepEqual(
      selectSolanaSubIntentTools(p),
      ['solana_manage_alerts'],
      `Expected 1-tool solana_manage_alerts for "${p}"`
    );
    assert.equal(
      isSkippedActionableLiveVoiceTurn(p, ''),
      true,
      `Expected Live Voice actionable detection for "${p}"`
    );
  }

  // Mutating watchlist edits must never be served from read-only worker cache
  assert.equal(
    buildWorkerIntentKey('wallet', 'Remove BONK from my watchlist').isReadOnlyCacheable,
    false
  );
  assert.equal(
    buildWorkerIntentKey('wallet', 'Add RAY to my watchlist').isReadOnlyCacheable,
    false
  );
});

test('Solana Agent Kit v2 Plugin: default 1.5% editable spread guard, hard BLOCK before signing, and real Jupiter tx execution on ALLOW', async () => {
  assert.equal(DEFAULT_SOLANA_GUARD_POLICY.maxPriceDeviationBps, 150);

  const solMint = 'So11111111111111111111111111111111111111112';
  const usdcMint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const walletKp = Keypair.generate();

  // Build a real serialized Solana VersionedTransaction representing Jupiter's /swap/v1/swap output
  const memoIx = new TransactionInstruction({
    programId: new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),
    keys: [{ pubkey: walletKp.publicKey, isSigner: true, isWritable: false }],
    data: Buffer.from('jupiter-guarded-swap-vtx', 'utf8'),
  });
  const sampleVtx = new VersionedTransaction(
    new TransactionMessage({
      payerKey: walletKp.publicKey,
      recentBlockhash: Keypair.generate().publicKey.toBase58(),
      instructions: [memoIx],
    }).compileToV0Message()
  );
  const sampleSwapTxBase64 = Buffer.from(sampleVtx.serialize()).toString('base64');

  const fakeCg = {
    resolveSolanaMint: async (q: string) =>
      q.toUpperCase() === 'SOL'
        ? { mint: solMint, symbol: 'SOL', coingeckoCoinId: 'solana', citation: null }
        : { mint: usdcMint, symbol: 'USDC', coingeckoCoinId: 'usd-coin', citation: null },
    resolveKnownSolanaToken: (m: string) =>
      m === solMint
        ? { mint: solMint, symbol: 'SOL', decimals: 9, coingeckoId: 'solana' }
        : { mint: usdcMint, symbol: 'USDC', decimals: 6, coingeckoId: 'usd-coin' },
    fetchSolanaTokenDueDiligence: async () => ({
      mint: usdcMint,
      symbol: 'USDC',
      name: 'USD Coin',
      decimals: 6,
      coingeckoCoinId: 'usd-coin',
      priceUsd: 1.0,
      marketCapUsd: 65_000_000_000,
      fdvUsd: 65_000_000_000,
      volume24hUsd: 4_000_000_000,
      priceChange24hPct: 0.01,
      priceChange7dPct: 0,
      priceChange30dPct: 0,
      athUsd: 1.01,
      athChangePct: -1,
      totalReserveUsd: 150_000_000,
      holdersCount: 2_500_000,
      top10HolderPct: 22,
      gtScore: 95,
      mintAuthority: 'renounced',
      freezeAuthority: 'renounced',
      topPools: [],
      ohlcvSummary: null,
      categoryComparables: null,
      citations: [],
    }),
    getSolanaOnchainTokenPrices: async () => ({
      data: {
        data: {
          attributes: {
            token_prices: { [solMint]: '200', [usdcMint]: '1' },
          },
        },
      },
      citation: { source: 'CoinGecko API', endpoint: '/simple/networks/solana/token_price', url: 'https://www.coingecko.com/en/api' },
    }),
  } as unknown as CoinGeckoAnalystService;

  const guard = new SolanaGuardService(fakeCg);
  // Mock checkAgentTradePriceSanity to supply a deterministic Jupiter quoteResponse when not simulating bad quote
  const origCheck = guard.checkAgentTradePriceSanity.bind(guard);
  guard.checkAgentTradePriceSanity = async (p) => {
    const res = await origCheck({
      ...p,
      ...(p.simulatedBadQuotePct ? {} : { quotedOutputAmount: p.amountIn * 199.2 }), // -0.40% (within 1.5%)
    });
    if (!p.simulatedBadQuotePct) {
      res.quoteSource = 'jupiter-live';
      res.jupiterQuoteResponse = {
        inputMint: solMint,
        outputMint: usdcMint,
        inAmount: String(Math.round(p.amountIn * 1e9)),
        outAmount: String(Math.round(p.amountIn * 199.2 * 1e6)),
      };
    }
    return res;
  };

  let signCalls = 0;
  let sendCalls = 0;
  const mockAgent: SolanaAgentKitLike = {
    connection: {
      sendRawTransaction: async () => {
        sendCalls += 1;
        return '5FakeMainnetGuardedSwapSig11111111111111111111111111111111111111111111111111';
      },
      confirmTransaction: async () => ({ value: { err: null } }),
    } as unknown as Connection,
    wallet: {
      publicKey: walletKp.publicKey,
      signTransaction: async <T extends VersionedTransaction>(tx: T): Promise<T> => {
        signCalls += 1;
        tx.sign([walletKp]);
        return tx;
      },
    },
  };

  const plugin = createIWalletCoinGeckoPriceGuardPlugin({
    guardService: guard,
    coingeckoService: fakeCg,
    defaultCluster: 'mainnet-beta',
    jupiterSwapBuilder: async () => sampleSwapTxBase64,
  });
  useSolanaAgentKitPlugin(mockAgent, plugin);

  assert.equal(mockAgent.actions?.length, 4);
  assert.ok(mockAgent.actions?.some((a) => a.name === 'EXECUTE_GUARDED_SWAP'));

  // 1. Default policy is 1.5% (150 bps) and can be updated dynamically via plugin
  const initPolicy = await mockAgent.methods!.getPriceGuardPolicy();
  assert.equal(initPolicy.maxPriceDeviationBps, 150);
  const tightened = await mockAgent.methods!.setPriceGuardPolicy({ maxDeviationPct: 1.0 });
  assert.equal(tightened.maxPriceDeviationBps, 100);

  // 2. Bad quote (-6.8%) MUST hard-block BEFORE building, signing, or sending any tx
  const blocked = await mockAgent.methods!.guardedSwap({
    inputToken: 'SOL',
    outputToken: 'USDC',
    amountIn: 10,
    simulatedBadQuotePct: 6.8,
  });
  assert.equal(blocked.verdict, 'BLOCK');
  assert.equal(blocked.executed, false);
  assert.equal(blocked.executionStatus, 'BLOCKED_BY_COINGECKO_GUARD');
  assert.equal(blocked.swapTransactionBase64, null);
  assert.equal(signCalls, 0, 'Blocked trade MUST NEVER invoke wallet.signTransaction');
  assert.equal(sendCalls, 0, 'Blocked trade MUST NEVER broadcast');

  // 3. Safe quote (-0.40% within 1.0% policy) MUST build, sign, and execute via Solana Agent Kit wallet
  const allowed = await mockAgent.methods!.guardedSwap({
    inputToken: 'SOL',
    outputToken: 'USDC',
    amountIn: 1,
  });
  assert.equal(allowed.verdict, 'ALLOW');
  assert.equal(allowed.executed, true);
  assert.equal(allowed.executionStatus, 'EXECUTED_ON_SOLANA_MAINNET');
  assert.equal(signCalls, 1);
  assert.equal(sendCalls, 1);
  assert.ok(allowed.explorerUrl?.includes('explorer.solana.com/tx/'));

  // 4. Voice + Chat routing for policy edits and guarded swaps
  assert.deepEqual(
    selectSolanaSubIntentTools('Set my Solana max spread tolerance to 1%'),
    ['solana_coingecko_price_guard']
  );
  assert.deepEqual(
    selectSolanaSubIntentTools('Execute guarded swap 1 SOL to USDC on Solana'),
    ['solana_coingecko_price_guard']
  );
  assert.equal(
    isSkippedActionableLiveVoiceTurn('Set my Solana max spread tolerance to 1%', ''),
    true
  );
  assert.equal(
    buildWorkerIntentKey('wallet', 'Set my Solana max spread tolerance to 1%').isReadOnlyCacheable,
    false
  );
});

test('SolanaVaultService.getVaultByOwner fails over on transient TypeError: fetch failed and returns graceful degraded snapshot instead of HTTP 500', async () => {
  const prevProgramId = process.env.SOLANA_VAULT_PROGRAM_ID;
  const prevRpcUrls = process.env.SOLANA_DEVNET_RPC_URLS;
  const prevCluster = process.env.SOLANA_CLUSTER;
  try {
    process.env.SOLANA_CLUSTER = 'devnet';
    process.env.SOLANA_VAULT_PROGRAM_ID = 'DQjPrzkoJbRr1PWsyRNVHkiGZ7VJYfUnaRNpCt2HLmSP';
    process.env.SOLANA_DEVNET_RPC_URLS = 'https://rpc-primary.invalid,https://rpc-fallback.invalid';

    const ownerAddr = 'EhLj2nFG3jFU5AwTCs66RzUE5hT9gQ8ghADPQYL72xtj';
    assert.equal(
      isTransientSolanaRpcError(
        new Error(
          'failed to get info about account CLoBDoQsDaYsTCFAf3KgrbtSVn5csqEyJjNibdKavppm: TypeError: fetch failed'
        )
      ),
      true
    );

    const mockCg = {
      getSimplePrices: async () => ({ data: { solana: { usd: 190 } } }),
      resolveKnownSolanaToken: () => null,
    } as unknown as CoinGeckoAnalystService;

    const svc = new SolanaVaultService(mockCg);
    (svc as any).getRpcUrls = () => ['https://rpc-primary.invalid', 'https://rpc-fallback.invalid'];

    // 1. Primary RPC fails with exact screenshot error -> automatic failover to secondary RPC succeeds cleanly!
    const attemptedUrls: string[] = [];
    (svc as any).getConnection = (url?: string) => {
      const target = url || 'https://rpc-primary.invalid';
      return {
        getMultipleAccountsInfo: async () => {
          attemptedUrls.push(target);
          if (target.includes('primary')) {
            throw new Error(
              'failed to get info about account CLoBDoQsDaYsTCFAf3KgrbtSVn5csqEyJjNibdKavppm: TypeError: fetch failed'
            );
          }
          // Secondary RPC succeeds: unfunded vault with 0.25 SOL in treasury
          return [null, { lamports: 250_000_000 }];
        },
        getParsedTokenAccountsByOwner: async () => ({ value: [] }),
      } as unknown as Connection;
    };

    const recovered = await svc.getVaultByOwner(ownerAddr);
    assert.equal(recovered.exists, false);
    assert.equal(recovered.rpcDegraded, undefined);
    assert.equal(recovered.tokens[0]?.symbol, 'SOL');
    assert.equal(recovered.tokens[0]?.amount, 0.25);
    assert.ok(attemptedUrls.some((u) => u.includes('primary')));
    assert.ok(attemptedUrls.some((u) => u.includes('fallback')));

    // 2. Now BOTH RPCs fail -> returns cached last-known-good snapshot with rpcDegraded=true & stale=true (zero HTTP 500!)
    (svc as any).getConnection = () =>
      ({
        getMultipleAccountsInfo: async () => {
          throw new Error(
            'failed to get info about account CLoBDoQsDaYsTCFAf3KgrbtSVn5csqEyJjNibdKavppm: TypeError: fetch failed'
          );
        },
      }) as unknown as Connection;

    const staleFallback = await svc.getVaultByOwner(ownerAddr);
    assert.equal(staleFallback.rpcDegraded, true);
    assert.equal(staleFallback.stale, true);
    assert.equal(staleFallback.tokens[0]?.amount, 0.25);
    assert.match(staleFallback.rpcWarning || '', /temporarily unreachable/i);

    // 3. Cold owner (no prior cache) when ALL RPCs fail -> returns clean degraded payload instead of throwing HTTP 500
    const coldOwner = Keypair.generate().publicKey.toBase58();
    const coldDegraded = await svc.getVaultByOwner(coldOwner);
    assert.equal(coldDegraded.exists, false);
    assert.equal(coldDegraded.vault, null);
    assert.equal(coldDegraded.rpcDegraded, true);
    assert.equal(coldDegraded.tokens.length, 2);
  } finally {
    if (prevProgramId === undefined) delete process.env.SOLANA_VAULT_PROGRAM_ID;
    else process.env.SOLANA_VAULT_PROGRAM_ID = prevProgramId;
    if (prevRpcUrls === undefined) delete process.env.SOLANA_DEVNET_RPC_URLS;
    else process.env.SOLANA_DEVNET_RPC_URLS = prevRpcUrls;
    if (prevCluster === undefined) delete process.env.SOLANA_CLUSTER;
    else process.env.SOLANA_CLUSTER = prevCluster;
  }
});

test('SolanaVaultService.getVaultByOwner returns unconfigured cluster snapshot without leaking Devnet program ID onto Mainnet', async () => {
  const prevCluster = process.env.SOLANA_CLUSTER;
  const prevVault = process.env.SOLANA_VAULT_PROGRAM_ID;
  const prevVaultMain = process.env.SOLANA_VAULT_PROGRAM_ID_MAINNET;
  try {
    process.env.SOLANA_CLUSTER = 'devnet';
    process.env.SOLANA_VAULT_PROGRAM_ID = 'DQjPrzkoJbRr1PWsyRNVHkiGZ7VJYfUnaRNpCt2HLmSP';
    delete process.env.SOLANA_VAULT_PROGRAM_ID_MAINNET;

    const mockCg = {
      getSimplePrices: async () => ({ data: { solana: { usd: 190 } } }),
      resolveKnownSolanaToken: () => null,
    } as unknown as CoinGeckoAnalystService;

    const svc = new SolanaVaultService(mockCg);
    (svc as any).getConnection = () =>
      ({
        getBalance: async () => 500_000_000,
      }) as unknown as Connection;

    const ownerAddr = 'EhLj2nFG3jFU5AwTCs66RzUE5hT9gQ8ghADPQYL72xtj';
    const mainnetSnap = await svc.getVaultByOwner(ownerAddr, 'mainnet-beta');
    assert.equal(mainnetSnap.exists, false);
    assert.equal(mainnetSnap.cluster, 'mainnet-beta');
    assert.equal(mainnetSnap.programConfigured, false);
    assert.equal(mainnetSnap.programId, null);
    assert.equal(mainnetSnap.missingEnvKey, 'SOLANA_VAULT_PROGRAM_ID_MAINNET');
    assert.equal(mainnetSnap.tokens[0]?.amount, 0.5);
    assert.equal(mainnetSnap.tokens[1]?.mint, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
    assert.match(mainnetSnap.rpcWarning || '', /SOLANA_VAULT_PROGRAM_ID_MAINNET/);

    await assert.rejects(
      () =>
        svc.buildUpdatePolicyTransaction({
          ownerAddress: ownerAddr,
          maxTxSol: 0.1,
          dailyCapSol: 0.5,
          paused: false,
          cluster: 'mainnet-beta',
        }),
      /SOLANA_VAULT_PROGRAM_ID_MAINNET/
    );
  } finally {
    if (prevCluster === undefined) delete process.env.SOLANA_CLUSTER;
    else process.env.SOLANA_CLUSTER = prevCluster;
    if (prevVault === undefined) delete process.env.SOLANA_VAULT_PROGRAM_ID;
    else process.env.SOLANA_VAULT_PROGRAM_ID = prevVault;
    if (prevVaultMain === undefined) delete process.env.SOLANA_VAULT_PROGRAM_ID_MAINNET;
    else process.env.SOLANA_VAULT_PROGRAM_ID_MAINNET = prevVaultMain;
  }
});
