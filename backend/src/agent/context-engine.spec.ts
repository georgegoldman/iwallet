import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import {
  assembleAgentContextPacket,
  assembleLiveVoiceContextPacket,
  classifyTurnDomains,
  detectCrossChainFundingClarification,
  groundCrossChainIntent,
  groundEntitiesFromMemory,
  isCrossChainClarificationFollowup,
  isDirectWalletBalanceQuery,
  isPlatformBuyDiscoveryQuery,
  isPureLiveBalanceFastPathEligible,
  parseBrowseNftMarketplaceFastPath,
  resolveCrossChainFundingFromContext,
  selectNearIntentsSubIntentTools,
  selectSchedulerSubIntentCapability,
  selectScopedToolsForTurn,
  shapeToolObservationForLlm,
  tryDeterministicToolReply,
} from './context-engine.js';
import {
  detectDirectSingleCommitFastLane,
  detectReadOnlyFastLane,
} from '../orchestrator/scheduler.js';
import { assessTransactionFlowAndComplexity } from '../orchestrator/transaction-flow.js';
import {
  buildSmartContextWindow,
  compactIntraTurnToolMessages,
  pruneMemoryForTurnBudget,
} from './context-window.js';
import { normalizeUserVoicePersona } from '../live-voice/voice-persona.js';
import { sanitizeSelectedNftArtwork } from './agent.service.js';
import { advanceSharedMemory, createInitialSharedMemory } from './shared-memory.js';
import { MCP_TOOLS } from '../mcp/tools/index.js';
import { classifyMcpError } from '../mcp/tools/envelope.js';
import { executeTransferCoin } from '../mcp/tools/transfer-coin.tool.js';
import { resolvePlatformRecipient } from '../suins_match.js';
import type { AgentUserFact } from '../memory/memory.types.js';
import type { AuthUser } from '../auth/user-context.js';

function buildFullOpenAIToolCatalog() {
  return MCP_TOOLS.map((t) => ({
    type: 'function' as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: z.toJSONSchema(z.object(t.schema)) as Record<string, unknown>,
    },
  }));
}

describe('ContextEngine — Context Engineering vs Prompt Engineering', () => {
  it('reduces system prompt payload by >75% and mounts situational slices strictly on demand', () => {
    const persona = normalizeUserVoicePersona({
      gender: 'masculine',
      voiceName: 'Charon',
      dictionStyle: 'articulate_executive',
      accentLocale: 'en-GB',
    });

    const balanceDomains = classifyTurnDomains('What is my SUI balance?');
    assert.equal(balanceDomains.has('wallet_balance'), true);
    assert.equal(balanceDomains.has('launchpad_curve'), false);

    const balancePacket = assembleAgentContextPacket({
      agentCallName: 'georgegoldman',
      agentPronunciation: 'george goldman',
      suinsName: 'georgegoldman.iwallet.sui',
      identityId: '0x65922a0e04c696cf7e180ab6845420ea1ce45c137f20d32ce1c0da29a138c12e',
      custodyMode: 'agent-seal',
      parentDomain: 'iwallet.sui',
      voicePersona: persona,
      domains: balanceDomains,
      groundedAliases: [],
      memoryPromptBlock: '',
      latestToken: {
        token_symbol: 'PEPE',
        tunnel_object_id: '0x9999999999999999999999999999999999999999999999999999999999999999',
        status: 'ACTIVE_TUNNEL',
      },
    });

    // Legacy monolithic prompt was ~5,800 chars; Context Packet is < 1,350 chars (>76% reduction)
    assert.ok(
      balancePacket.length < 1350,
      `Expected compact Context Packet < 1350 chars, got ${balancePacket.length}`
    );
    assert.match(balancePacket, /Charon \(masculine/);
    assert.match(balancePacket, /georgegoldman\.iwallet\.sui/);
    // Token slice must NOT be mounted on a pure balance turn!
    assert.doesNotMatch(balancePacket, /active_token/);
    assert.doesNotMatch(balancePacket, /PEPE/);

    // When user asks a launchpad/curve question, active_token slice mounts dynamically
    const curveDomains = classifyTurnDomains('Buy 0.1 SUI on the bonding curve');
    assert.equal(curveDomains.has('launchpad_curve'), true);
    const curvePacket = assembleAgentContextPacket({
      agentCallName: 'georgegoldman',
      agentPronunciation: 'george goldman',
      suinsName: 'georgegoldman.iwallet.sui',
      identityId: '0x65922a0e04c696cf7e180ab6845420ea1ce45c137f20d32ce1c0da29a138c12e',
      custodyMode: 'agent-seal',
      parentDomain: 'iwallet.sui',
      voicePersona: persona,
      domains: curveDomains,
      groundedAliases: [],
      memoryPromptBlock: '',
      latestToken: {
        token_symbol: 'PEPE',
        tunnel_object_id: '0x9999',
        status: 'ACTIVE_TUNNEL',
      },
    });
    assert.match(curvePacket, /active_token/);
    assert.match(curvePacket, /PEPE/);

    // LiveVoice packet is also compact, defines Orchestrator pattern, and preserves recent_turns + shared_memory
    const v1 = createInitialSharedMemory({ userId: '0x1', sessionId: 's1' });
    const v2 = advanceSharedMemory(v1, {
      authorAgent: 'wallet-execution-agent',
      summary: 'Loaded SUI balance',
      walletSnapshot: {
        suinsName: 'georgegoldman.iwallet.sui',
        suiBalance: '18.5',
        usdcBalance: '12.0',
        heldTokens: [],
      },
    });
    const livePacket = assembleLiveVoiceContextPacket({
      callName: 'georgegoldman',
      pronunciation: 'george goldman',
      suinsName: 'georgegoldman.iwallet.sui',
      voicePersona: persona,
      memoryPromptBlock: '',
      recentHistory: [{ role: 'user', content: 'Send 1 SUI to @david' }],
      sharedMemory: v2,
    });
    assert.ok(livePacket.length < 2200, `Expected livePacket < 2200 chars, got ${livePacket.length}`);
    assert.match(livePacket, /live voice assistant/i);
    assert.doesNotMatch(livePacket, /Voice Orchestrator|Workers:/i);
    assert.match(livePacket, /NEVER say "agent"/i);
    assert.match(livePacket, /delegate_market_research/);
    assert.match(livePacket, /execute_iwallet_action/);
    assert.match(livePacket, /shared_memory/);
    assert.match(livePacket, /"versionTag":"v2"/);
    assert.match(livePacket, /<recent_turns>/);
  });

  it('scopes OpenAI tool schemas by >75% per turn, eliminates duplicate aliases, and merges compound intents', () => {
    const fullTools = buildFullOpenAIToolCatalog();
    const fullJsonChars = JSON.stringify(fullTools).length;
    assert.ok(fullTools.length >= 20);

    // 1. Single-domain balance query -> only canonical wallet_balance tools + remember_user_fact
    const balDomains = classifyTurnDomains('check my balance');
    const balTools = selectScopedToolsForTurn(fullTools, balDomains);
    const balNames = balTools.map((t) => (t.type === 'function' ? t.function.name : ''));

    assert.equal(balNames.includes('get_agent_wallet_assets'), true);
    assert.equal(balNames.includes('get_wallet_balance'), false); // duplicate eliminated
    assert.equal(balNames.includes('transfer_coin'), false); // duplicate eliminated
    assert.ok(balTools.length <= 5, `Expected <= 5 tools for balance check, got ${balTools.length}`);

    const scopedJsonChars = JSON.stringify(balTools).length;
    assert.ok(
      scopedJsonChars < fullJsonChars * 0.25,
      `Expected >75% schema reduction: scoped=${scopedJsonChars} vs full=${fullJsonChars}`
    );

    // 2. Compound turn ("Remember @david is my brother and send him 5 USDC") -> mounts both memory & transfer
    const compoundDomains = classifyTurnDomains('Remember @david is my brother and send him 5 USDC');
    assert.equal(compoundDomains.has('memory_persona'), true);
    assert.equal(compoundDomains.has('transfer'), true);
    const compoundTools = selectScopedToolsForTurn(fullTools, compoundDomains);
    const compoundNames = compoundTools.map((t) => (t.type === 'function' ? t.function.name : ''));
    assert.equal(compoundNames.includes('remember_user_fact'), true);
    assert.equal(compoundNames.includes('send_asset'), true);
    assert.equal(compoundNames.includes('transfer_coin'), false);

    // 3. Short follow-up inherits domain from immediate prior history
    const followUpDomains = classifyTurnDomains('what about PEPE?', [
      { role: 'user', content: 'Check the bonding curve market price for GOLDMAN' },
      { role: 'assistant', content: 'GOLDMAN spot price is 0.0002 SUI.' },
    ]);
    assert.equal(followUpDomains.has('launchpad_curve'), true);

    // 4. Predictive / strategy / future market movement / macro research queries mount predict_market_outlook & anti-refusal directive
    for (const q of [
      'Predicting future market movements is speculative, and it is best to conduct your own research',
      'Predict where SUI is headed next week',
      'What is your SUI and DEEP outlook with Fear & Greed over the next 30d?',
      "What is the best strategy tailored to me right now?",
      'Look at the market, analyze it, and come up with a prediction',
      'What should I buy or trade today?',
    ]) {
      const fDomains = classifyTurnDomains(q);
      assert.equal(fDomains.has('market_forecast'), true, `Expected market_forecast for "${q}"`);
      const fTools = selectScopedToolsForTurn(fullTools, fDomains);
      assert.equal(
        fTools.some((t) => t.type === 'function' && t.function.name === 'predict_market_outlook'),
        true
      );
    }

    const persona = normalizeUserVoicePersona({
      gender: 'masculine',
      voiceName: 'Charon',
      dictionStyle: 'articulate_executive',
      accentLocale: 'en-GB',
    });

    const forecastPacket = assembleAgentContextPacket({
      agentCallName: 'georgegoldman',
      agentPronunciation: 'george goldman',
      suinsName: 'georgegoldman.iwallet.sui',
      identityId: '0x65922a0e04c696cf7e180ab6845420ea1ce45c137f20d32ce1c0da29a138c12e',
      custodyMode: 'agent-seal',
      parentDomain: 'iwallet.sui',
      voicePersona: persona,
      domains: classifyTurnDomains('Predict SUI price movement over 7 days'),
      groundedAliases: [],
      memoryPromptBlock: '',
    });
    assert.match(forecastPacket, /predict_market_outlook/);
    assert.match(forecastPacket, /observedMarketSignals/);
    assert.ok(forecastPacket.length < 1350);
  });

  it('grounds contact aliases from SQL facts and executes "my brother" -> @david transfers in 1 shot', async () => {
    const sampleFacts: AgentUserFact[] = [
      {
        id: 1,
        agentIdentityId: '0x6592',
        userKey: '0xc85c',
        category: 'contact',
        factKey: 'contact:brother',
        factValue: '@david (david.iwallet.sui)',
        confidence: 1,
        importance: 5,
        pinned: true,
        source: 'explicit_tool',
        metadata: {},
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];

    const grounded = groundEntitiesFromMemory('Please send 2 SUI to my brother right now', sampleFacts);
    assert.equal(grounded.length, 1);
    assert.equal(grounded[0]?.alias, 'brother');
    assert.equal(grounded[0]?.target, 'david.iwallet.sui');

    // Verify executeTransferCoin resolves "my brother" deterministically even if LLM passes "my brother" verbatim
    const DAVID_VAULT = '0x62bbd216e05a20730f7e855b5d9ae7d699353b89632991f8cf0a439b935609d5';
    const testUser: AuthUser = {
      kind: 'user',
      method: 'google',
      gmail: 'georgegoldmanjohn.o@gmail.com',
      sub: 'sub-1',
      address: '0xc85c90080ea3eccc713304952ba152bd802f70ba5e4cd95201205a91bf4a2668',
      agentId: '0x65922a0e04c696cf7e180ab6845420ea1ce45c137f20d32ce1c0da29a138c12e',
    };

    let sentToAddress = '';
    let sentToSuins = '';
    const res = await executeTransferCoin(
      {
        recipientAddress: 'my brother',
        asset: 'SUI',
        amount: 2,
        confirmed: false,
        enforcePolicy: true,
      },
      testUser,
      {
        findAgentFn: async () => ({ name: 'georgegoldman' } as any),
        getLatestPolicyFn: async () => testUser.agentId!,
        lookupContactAlias: async (raw) =>
          /brother/i.test(raw) ? 'david.iwallet.sui' : null,
        resolveRecipient: (raw) =>
          resolvePlatformRecipient(raw, {
            resolveFn: async (domain) =>
              domain === 'david.iwallet.sui'
                ? {
                    found: true,
                    name: 'david.iwallet.sui',
                    targetAddress: DAVID_VAULT,
                    isIWalletVault: true,
                  }
                : { found: false, name: domain, targetAddress: null, isIWalletVault: false },
            entriesOverride: [
              {
                label: 'david',
                name: 'david.iwallet.sui',
                address: DAVID_VAULT,
                aliases: [],
                source: 'suins_onchain_events',
              },
            ],
          }),
        sendAssetFn: async (params) => {
          sentToAddress = params.recipientAddress;
          sentToSuins = params.recipientSuinsName || '';
          return {
            digest: 'ALIAS_TX_DIGEST_123',
            amountFormatted: '2.00 SUI',
            recipientSuinsName: params.recipientSuinsName,
          } as any;
        },
      }
    );

    assert.equal(res.isError, undefined);
    assert.equal(sentToAddress, DAVID_VAULT);
    assert.equal(sentToSuins, 'david.iwallet.sui');
  });

  it('shapes tool observations to eliminate 66-char 0x hash leakage and short-circuits NEEDS_CONFIRMATION', () => {
    const rawPortfolio = JSON.stringify({
      identityId: '0x65922a0e04c696cf7e180ab6845420ea1ce45c137f20d32ce1c0da29a138c12e',
      iwalletAddress: '0x65922a0e04c696cf7e180ab6845420ea1ce45c137f20d32ce1c0da29a138c12e',
      identityHashHex: '0x5ffb000000000000000000000000000000000000000000000000000000007e24',
      owner: '0xc85c90080ea3eccc713304952ba152bd802f70ba5e4cd95201205a91bf4a2668',
      suinsName: 'georgegoldman.iwallet.sui',
      sui: { formattedBalance: '15.00 SUI' },
      usdc: { formattedBalance: '0.00 USDC' },
      tokens: [],
    });

    // Normal balance check -> zero 0x hex strings exposed to LLM
    const shapedBal = shapeToolObservationForLlm(
      'get_agent_wallet_assets',
      rawPortfolio,
      false,
      'What is my balance?'
    );
    assert.doesNotMatch(shapedBal, /0x[a-f0-9]{10,}/i);
    assert.match(shapedBal, /15\.00 SUI/);
    assert.match(shapedBal, /georgegoldman\.iwallet\.sui/);

    // Explicit vault address query -> includes truncated 0x6592…c12e, never full 66-char hash
    const shapedAddr = shapeToolObservationForLlm(
      'get_agent_wallet_assets',
      rawPortfolio,
      false,
      'What is my 0x vault address?'
    );
    assert.match(shapedAddr, /0x6592…c12e/);
    assert.doesNotMatch(shapedAddr, /0x[a-f0-9]{20,}/i);

    // Deterministic short-circuit for NEEDS_CONFIRMATION skips redundant 2nd OpenAI roundtrip
    const shortCircuit = tryDeterministicToolReply([
      {
        tool: 'send_asset',
        args: { recipientAddress: 'davd', amount: 5, asset: 'SUI' },
        result: JSON.stringify({
          status: 'NEEDS_CONFIRMATION',
          heard: 'davd',
          handle: '@david',
          domain: 'david.iwallet.sui',
          spelledLetters: 'D-A-V-I-D',
          amount: '5',
          asset: 'SUI',
        }),
      },
    ]);
    assert.ok(shortCircuit);
    assert.match(shortCircuit!, /D-A-V-I-D/);
    assert.match(shortCircuit!, /david\.iwallet\.sui/);

    // Compact observation shaping for predict_market_outlook strips bulky forecastChart.echartsOption
    const shapedForecast = shapeToolObservationForLlm(
      'predict_market_outlook',
      JSON.stringify({
        agentId: 'market-research-service-agent',
        asset: 'SUI',
        horizon: '7d',
        timeframe: '4h',
        spotPriceUsd: 3.35,
        directionalBias: 'LEAN_BULLISH',
        confidenceScore: 71,
        ewmaAnnualizedVolPct: 68.4,
        executiveSummary: 'SUI holds bullish confluence.',
        scenarios: {
          bull: { probabilityPct: 35, targetLowUsd: 3.6, targetHighUsd: 4.1 },
          base: { probabilityPct: 45, targetLowUsd: 3.25, targetHighUsd: 3.55 },
          bear: { probabilityPct: 20, targetLowUsd: 2.8, targetHighUsd: 3.15 },
        },
        keyLevels: { support: [3.12], resistance: [3.62], invalidationUsd: 3.05 },
        observedMarketSignals: ['Observed SUI spot at $3.35 (+5.3% 24h) on Cetus.'],
        strategyPlaybook: {
          posture: 'MOMENTUM_CONTINUATION',
          breakoutTriggerUsd: 3.62,
          pullbackZoneUsd: 3.12,
          invalidationUsd: 3.05,
        },
        forecastChart: {
          kind: 'echarts_line_chart',
          echartsOption: { hugePayload: 'x'.repeat(2000) },
        },
        disclaimer: 'Speculative probabilistic research.',
      })
    );
    assert.equal(shapedForecast.includes('hugePayload'), false);
    assert.equal(shapedForecast.includes('"uiChartRendered":true'), true);
    assert.equal(shapedForecast.includes('LEAN_BULLISH'), true);
    assert.equal(shapedForecast.includes('MOMENTUM_CONTINUATION'), true);
    assert.equal(shapedForecast.includes('Observed SUI spot at $3.35'), true);
  });

  it('adapts context window size: tiny L1 on standalone queries vs deep L2 salience recall 24 turns back', () => {
    const longHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [
      { role: 'user', content: 'Send 3.5 USDC to @david for lunch' },
      { role: 'assistant', content: 'Sent 3.50 USDC to david.iwallet.sui.' },
    ];
    // Add 22 unrelated turns in between (exceeding the old naive .slice(-10) window!)
    for (let i = 1; i <= 11; i++) {
      longHistory.push({
        role: 'user',
        content: `Check bonding curve market reserves for PEPE round ${i}`,
      });
      longHistory.push({
        role: 'assistant',
        content: `Bought PEPE on BondingCurveTunnel in round ${i}.`,
      });
    }

    // 1. Standalone balance query -> tiny L1 window (<= 3 msgs, <= 280 tokens), zero L2 bloat
    const standaloneWin = buildSmartContextWindow({
      userInput: 'What is my balance?',
      history: longHistory,
    });
    assert.equal(standaloneWin.stats.isReferential, false);
    assert.ok(standaloneWin.messages.length <= 3);
    assert.equal(standaloneWin.stats.l2Count, 0);
    assert.ok(standaloneWin.stats.estimatedTokens <= 280);
    assert.ok(standaloneWin.sessionDigest?.includes('@david'));

    // 2. Deep referential query 24 turns later -> pulls turn #0 & #1 (@david 3.5 USDC) into L2!
    const deepReferentialWin = buildSmartContextWindow({
      userInput: 'Send the same amount to @david again',
      history: longHistory,
    });
    assert.equal(deepReferentialWin.stats.isReferential, true);
    assert.ok(deepReferentialWin.stats.l2Count >= 1);
    assert.ok(
      deepReferentialWin.messages.some((m) => String(m.content).includes('3.5 USDC to @david')),
      'Expected L2 salience picker to recall the @david transfer from 24 turns earlier!'
    );
    assert.ok(deepReferentialWin.stats.estimatedTokens <= 720);
  });

  it('scrubs transient Error bubbles, deduplicates consecutive turns, and compacts multi-round tool calls', () => {
    const noisyHistory = [
      { role: 'user', content: 'check balance' },
      { role: 'assistant', content: 'Error: Network request failed' },
      { role: 'assistant', content: 'Error: MCP session subprocess exited prematurely' },
      { role: 'user', content: 'check balance' },
      { role: 'assistant', content: 'You hold 15.00 SUI.' },
    ];

    const win = buildSmartContextWindow({
      userInput: 'Thanks, what about USDC?',
      history: noisyHistory,
    });
    // Both transient Error bubbles stripped AND consecutive duplicate "check balance" collapsed
    assert.equal(win.stats.scrubbedTurnCount, 2);
    assert.equal(
      win.messages.some((m) => String(m.content).startsWith('Error:')),
      false
    );

    // Intra-turn tool compaction shrinks older round tool blobs while preserving latest round intact
    const loopMessages: any[] = [
      { role: 'tool', tool_call_id: 'tc-1', content: 'A'.repeat(500) },
      { role: 'tool', tool_call_id: 'tc-2', content: 'B'.repeat(500) },
    ];
    compactIntraTurnToolMessages(loopMessages, 1);
    assert.ok(loopMessages[0].content.length < 260);
    assert.match(loopMessages[0].content, /\[earlier step compacted\]/);
    assert.equal(loopMessages[1].content.length, 500);
  });

  it('budgets L3 SQL facts & pgvector memories dynamically per turn domain without touching DB rows', () => {
    const facts: AgentUserFact[] = [
      {
        id: 1,
        agentIdentityId: '0x1',
        userKey: '0x2',
        category: 'contact',
        factKey: 'contact:brother',
        factValue: '@david (david.iwallet.sui)',
        confidence: 1,
        importance: 5,
        pinned: true,
        source: 'explicit',
        metadata: {},
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 2,
        agentIdentityId: '0x1',
        userKey: '0x2',
        category: 'bookmark',
        factKey: 'bookmark:old_pool',
        factValue: 'Cetus pool 0xabc',
        confidence: 1,
        importance: 2,
        pinned: true,
        source: 'explicit',
        metadata: {},
        createdAt: '',
        updatedAt: '',
      },
    ];

    // Pure balance check drops low-importance unrelated bookmark
    const balDomains = classifyTurnDomains('check my balance');
    const balMem = pruneMemoryForTurnBudget({
      userInput: 'check my balance',
      domains: balDomains,
      facts,
      semanticMemories: [],
    });
    assert.equal(balMem.keptFacts.some((f) => f.factKey === 'bookmark:old_pool'), false);

    // Transfer to brother keeps contact:brother at top relevance
    const txDomains = classifyTurnDomains('send 1 SUI to my brother');
    const txMem = pruneMemoryForTurnBudget({
      userInput: 'send 1 SUI to my brother',
      domains: txDomains,
      facts,
      semanticMemories: [],
    });
    assert.equal(txMem.keptFacts[0]?.factKey, 'contact:brother');
    assert.match(txMem.promptBlock, /contact:brother=@david/);
  });

  it('routes DeepBook V3 swaps, quotes, orderbooks, and limit orders via deepbook_trade domain', () => {
    const fullTools = buildFullOpenAIToolCatalog();
    const swapDomains = classifyTurnDomains('Swap 1 SUI for USDC on DeepBook');
    assert.equal(swapDomains.has('deepbook_trade'), true);

    const swapTools = selectScopedToolsForTurn(fullTools, swapDomains);
    const swapNames = swapTools.map((t) => (t.type === 'function' ? t.function.name : ''));
    assert.equal(swapNames.includes('swap_on_deepbook'), true);
    assert.equal(swapNames.includes('get_deepbook_quote'), true);
    assert.equal(swapNames.includes('get_deepbook_orderbook'), true);
    assert.equal(swapNames.includes('place_deepbook_limit_order'), true);
    assert.equal(swapNames.includes('cancel_deepbook_orders'), true);
    assert.equal(swapNames.includes('withdraw_deepbook_manager'), true);

    const bookDomains = classifyTurnDomains('Show me the SUI/DBUSDC orderbook and place a limit order');
    assert.equal(bookDomains.has('deepbook_trade'), true);
  });

  it('enforces chain-only balances across all tokens (SUI, USDC, DBUSDC, launched coins) with zero cached snapshot leakage', () => {
    // 1. Direct balance query detector matches balance questions and excludes mutations/fiat valuation
    assert.equal(isDirectWalletBalanceQuery('What is my balance?'), true);
    assert.equal(isDirectWalletBalanceQuery('How much DBUSDC do I have?'), true);
    assert.equal(isDirectWalletBalanceQuery('What tokens are in my vault?'), true);
    assert.equal(isDirectWalletBalanceQuery('Send 2 SUI to @david'), false);
    assert.equal(isDirectWalletBalanceQuery('Swap 1 SUI for DBUSDC'), false);
    assert.equal(isDirectWalletBalanceQuery('What is my balance worth in USD?'), false);

    // 2. Context packets NEVER mount cached walletSnapshot balances or wallet observations
    const persona = normalizeUserVoicePersona({
      gender: 'masculine',
      voiceName: 'Charon',
      dictionStyle: 'articulate_executive',
      accentLocale: 'en-GB',
    });
    const v1 = createInitialSharedMemory({ userId: '0xuserA', sessionId: 'sess-bal-1' });
    const v2 = advanceSharedMemory(v1, {
      authorAgent: 'wallet-execution-agent',
      summary: 'Loaded stale wallet snapshot',
      walletSnapshot: {
        suinsName: 'alice.iwallet.sui',
        suiBalance: '15.00',
        usdcBalance: '0.00',
        heldTokens: [{ symbol: 'DBUSDC', balance: '4.473872 DBUSDC' }],
      },
      observations: [
        { kind: 'wallet', summary: 'Loaded wallet balances: 15.00 SUI, 0.00 USDC' },
        { kind: 'execution', summary: 'Executed get_agent_wallet_assets' },
      ],
    });

    const agentPacket = assembleAgentContextPacket({
      agentCallName: 'alice',
      agentPronunciation: 'alice',
      suinsName: 'alice.iwallet.sui',
      identityId: '0xaaaa',
      custodyMode: 'user-machine',
      parentDomain: 'iwallet.sui',
      voicePersona: persona,
      domains: classifyTurnDomains('What is my balance?'),
      groundedAliases: [],
      memoryPromptBlock: '',
      sharedMemory: v2,
    });
    assert.equal(agentPacket.includes('walletSnapshot'), false);
    assert.equal(agentPacket.includes('15.00'), false);
    assert.match(agentPacket, /get_agent_wallet_assets/);

    const livePacket = assembleLiveVoiceContextPacket({
      callName: 'alice',
      pronunciation: 'alice',
      suinsName: 'alice.iwallet.sui',
      voicePersona: persona,
      memoryPromptBlock: '',
      recentHistory: [{ role: 'user', content: 'check balance' }],
      sharedMemory: v2,
    });
    assert.ok(livePacket.length < 2200, `Expected livePacket < 2200 chars, got ${livePacket.length}`);
    assert.equal(livePacket.includes('walletSnapshot'), false);
    assert.equal(livePacket.includes('15.00'), false);

    // 3. Multi-token + launched memecoin observation shaping & deterministic reply report every token verbatim
    const multiTokenResult = JSON.stringify({
      hasIWallet: true,
      suinsName: 'alice.iwallet.sui',
      identityId: '0xaaaa111122223333444455556666777788889999000011112222333344445555',
      sui: { formattedBalance: '12.39675 SUI', balanceSui: 12.39675 },
      usdc: { formattedBalance: '0.00 USDC', balanceHuman: 0 },
      tokens: [
        {
          symbol: 'DBUSDC',
          coinType: '0xf715::DBUSDC::DBUSDC',
          balanceRaw: '4473872',
          balanceHuman: 4.473872,
          balanceFormatted: '4.473872 DBUSDC',
        },
        {
          symbol: 'PEPE',
          coinType: '0x9abc::pepe::PEPE',
          balanceRaw: '250000000000000',
          balanceHuman: 250000,
          balanceFormatted: '250,000.00 PEPE',
        },
      ],
    });

    const shaped = JSON.parse(
      shapeToolObservationForLlm('get_agent_wallet_assets', multiTokenResult, false, 'What is my balance?')
    );
    assert.deepEqual(shaped.allBalances, [
      '12.39675 SUI',
      '0.00 USDC',
      '4.473872 DBUSDC',
      '250,000.00 PEPE',
    ]);

    const deterministic = tryDeterministicToolReply(
      [{ tool: 'get_agent_wallet_assets', args: {}, result: multiTokenResult }],
      'What is my balance?'
    );
    assert.equal(
      deterministic,
      'You currently have 12.39675 SUI, 0.00 USDC, 4.473872 DBUSDC, and 250,000.00 PEPE.'
    );

    // Compound query asking for 0x address bypasses deterministic balance short-circuit so LLM includes address
    assert.equal(
      tryDeterministicToolReply(
        [{ tool: 'get_agent_wallet_assets', args: {}, result: multiTokenResult }],
        'What is my balance and vault address?'
      ),
      null
    );

    // 4. Zero-LLM live balance fast-path eligibility strictly admits pure reads and rejects valuations/metadata/mutations
    assert.equal(isPureLiveBalanceFastPathEligible("What's my current balance?"), true);
    assert.equal(isPureLiveBalanceFastPathEligible('How much SUI do I have?'), true);
    assert.equal(isPureLiveBalanceFastPathEligible('Check my wallet balances'), true);
    assert.equal(isPureLiveBalanceFastPathEligible('What is my balance in USD?'), false);
    assert.equal(isPureLiveBalanceFastPathEligible('What is my balance and vault address?'), false);
    assert.equal(isPureLiveBalanceFastPathEligible('Check my balance and send 1 SUI to @david'), false);
  });

  it('injects silently synced selected_nft_artwork (DiceBear or custom uploads) into the autonomous NFT context packet', () => {
    const dicebearArt = sanitizeSelectedNftArtwork({
      mode: 'dicebear',
      collectionName: 'Car Racing Lagos',
      dicebearStyle: 'voxel-art',
      dicebearSeedPrefix: 'car-racing-lagos',
      dicebearPaletteId: 'obsidian_violet',
      dicebearBackground: '0f172a,1e1b4b',
      dicebearFormat: 'svg',
      dicebearAnimated: true,
    });
    assert.ok(dicebearArt);

    const dicebearPacket = assembleAgentContextPacket({
      agentCallName: 'Goldman',
      agentPronunciation: 'Goldman',
      suinsName: 'georgegoldman.iwallet.sui',
      identityId: '0x6592',
      custodyMode: 'agent-seal',
      parentDomain: 'iwallet.sui',
      voicePersona: normalizeUserVoicePersona(null),
      domains: new Set(['nft']),
      groundedAliases: [],
      memoryPromptBlock: '',
      selectedNftArtwork: dicebearArt,
    });
    assert.match(dicebearPacket, /selected_nft_artwork:/);
    assert.match(dicebearPacket, /"dicebearStyle":"voxel-art"/);
    assert.match(dicebearPacket, /without reopening browse_nft_art_styles/i);

    const uploadArt = sanitizeSelectedNftArtwork({
      mode: 'upload',
      collectionName: 'Car Racing Lagos',
      customImageUrls: [
        'https://cdn.example.com/car-1.png',
        'javascript:alert(1)',
        'https://cdn.example.com/car-2.png',
      ],
    });
    assert.deepEqual(uploadArt?.customImageUrls, [
      'https://cdn.example.com/car-1.png',
      'https://cdn.example.com/car-2.png',
    ]);
  });

  it('classifies casual/typo platform shopping queries ("I can buy on the plat form") with NFT marketplace and spot discovery tools', () => {
    const prompts = [
      'I can buy on the plat form',
      'what can I buy on the platform?',
      "what's for sale on the marketplace",
      'what tokens or NFTs can I buy here',
    ];
    const catalog = buildFullOpenAIToolCatalog();
    for (const p of prompts) {
      assert.equal(isPlatformBuyDiscoveryQuery(p), true, `Expected discovery match for "${p}"`);
      const domains = classifyTurnDomains(p);
      assert.ok(domains.has('nft'), `Expected nft domain for "${p}"`);
      assert.ok(domains.has('deepbook_trade'), `Expected deepbook_trade domain for "${p}"`);
      assert.ok(domains.has('market_intel'), `Expected market_intel domain for "${p}"`);
      const scoped = selectScopedToolsForTurn(catalog, domains).map((t: any) => t.function.name);
      assert.ok(scoped.includes('browse_nft_marketplace'), `Expected browse_nft_marketplace for "${p}"`);
      assert.ok(scoped.includes('get_deepbook_pools'), `Expected get_deepbook_pools for "${p}"`);
      assert.ok(scoped.includes('monitor_sui_market'), `Expected monitor_sui_market for "${p}"`);
    }

    assert.equal(isPlatformBuyDiscoveryQuery('Book me a flight to Lagos tomorrow'), false);
    assert.equal(isPlatformBuyDiscoveryQuery('Send 1 SUI to @david'), false);

    // Marketplace Browser fast-path fires on platform buy / for-sale / open collection browse queries
    for (const q of [
      'I can buy on the plat form',
      'what can I buy on the platform?',
      "what's for sale",
      'show me collections I can buy or mint',
      'browse NFT marketplace',
      'what NFTs are available to buy on the platform',
    ]) {
      assert.ok(parseBrowseNftMarketplaceFastPath(q), `Expected Marketplace Browser fast-path for "${q}"`);
    }
    // Never hijacks specific token swaps, direct numeric buys, or forecast strategy questions
    for (const nonMarket of [
      'what tokens can I swap on Cetus?',
      'buy 5 DEEP',
      'what should I buy or trade today?',
      'Send 1 SUI to @david',
      'launch a new NFT collection called Lagos',
    ]) {
      assert.equal(
        parseBrowseNftMarketplaceFastPath(nonMarket),
        null,
        `Must NOT hijack "${nonMarket}" with Marketplace Browser fast-path`
      );
    }
  });

  it('routes breaking-news headline impact queries with wallet + market tools and never maps MARKET_NOT_FOUND to INTERNAL_ERROR', () => {
    const prompt =
      'Analyze how this headline impacts the market and my trades: "Protocol exploit reported: Kai Finance (Sui) $448,000 drained"';
    const domains = classifyTurnDomains(prompt);
    assert.ok(domains.has('wallet_balance'), 'Expected wallet_balance for "my trades"');
    assert.ok(domains.has('market_intel'), 'Expected market_intel for exploit headline');
    assert.ok(domains.has('market_forecast'), 'Expected market_forecast for headline impact');

    assert.equal(classifyMcpError(new Error('MARKET_NOT_FOUND')).code, 'NOT_FOUND');
    assert.equal(
      classifyMcpError(new Error('No active market matched: MARKET_NOT_FOUND')).code,
      'NOT_FOUND'
    );
  });

  it('routes Stellar/XLM sends (even mentioning Sui funding) to stellar_rail and Stellar/cross-chain swaps to near_intents', () => {
    const catalog = buildFullOpenAIToolCatalog();

    for (const sendPrompt of [
      'send 1 xlm to @test2',
      'send 1xlm to @test2',
      'I want to send one X L M to test two.',
      'send 1 xlm from my sui balance to @test2',
      'send 5 xlm to GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
    ]) {
      const domains = classifyTurnDomains(sendPrompt);
      assert.deepEqual([...domains], ['stellar_rail'], `Expected pure stellar_rail for "${sendPrompt}"`);
      const tools = selectScopedToolsForTurn(catalog, domains, sendPrompt).map(
        (t: any) => t.function.name
      );
      assert.ok(
        tools.includes('stellar_prepare_zk_transfer'),
        `Expected stellar_prepare_zk_transfer for "${sendPrompt}"`
      );
      assert.equal(
        tools.includes('send_asset'),
        false,
        `Must NOT mount Sui send_asset for "${sendPrompt}"`
      );
    }

    for (const swapPrompt of ['swap 5 xlm to usdc', 'swap 1 sui to xlm', 'swap 5xlm to usdc']) {
      const domains = classifyTurnDomains(swapPrompt);
      assert.deepEqual([...domains], ['near_intents'], `Expected pure near_intents for "${swapPrompt}"`);
      const tools = selectScopedToolsForTurn(catalog, domains, swapPrompt).map(
        (t: any) => t.function.name
      );
      assert.ok(
        tools.includes('near_intents_prepare_swap'),
        `Expected near_intents_prepare_swap for "${swapPrompt}"`
      );
    }

    const persona = normalizeUserVoicePersona({
      gender: 'feminine',
      voiceName: 'Aoede',
      dictionStyle: 'natural',
      accentLocale: 'en-US',
    });
    const livePrompt = assembleLiveVoiceContextPacket({
      callName: 'iWallet',
      pronunciation: 'iWallet',
      suinsName: 'test.iwallet.sui',
      voicePersona: persona,
      memoryPromptBlock: '',
      recentHistory: [],
    });
    assert.match(livePrompt, /Stellar\/XLM/i);
    assert.match(livePrompt, /NEAR Intents/i);
  });

  it('normalizes spoken XLM/handle ASR transcripts and strips Gemini Live emotion metadata tags', async () => {
    const {
      normalizeVoiceAsrTranscript,
      sanitizeEnglishTranscript,
      stripAffectiveEmotionMetadata,
    } = await import('../live-voice/live-voice.service.js');
    const { stripInternalToolNames } = await import('../orchestrator/briefing.js');

    assert.equal(
      normalizeVoiceAsrTranscript('I want to send one X L M to test two.'),
      'I want to send 1 XLM to test2.'
    );
    assert.equal(
      normalizeVoiceAsrTranscript('send 1xlm to @test2'),
      'send 1 XLM to @test2'
    );
    assert.equal(
      normalizeVoiceAsrTranscript('transfer two point five X L M to alice three'),
      'transfer 2.5 XLM to alice3'
    );

    const leaked =
      'emotion_user calmemotion_model disappointment\nThere was a problem completing your request.';
    assert.equal(
      sanitizeEnglishTranscript(leaked).trim(),
      'There was a problem completing your request.'
    );
    assert.equal(
      stripAffectiveEmotionMetadata('emotion_user neutral emotion_model helpful Sending 1 XLM now.').trim(),
      'Sending 1 XLM now.'
    );
    assert.equal(
      stripInternalToolNames('emotion_user calmemotion_model disappointment Sending 1 XLM now.'),
      'Sending 1 XLM now.'
    );
    // Must not touch ordinary English sentences containing "emotion"
    assert.equal(
      sanitizeEnglishTranscript('Keep your emotion calm while trading.'),
      'Keep your emotion calm while trading.'
    );
  });

  it('grounds cross-chain intents structurally, scopes NEAR Intents to 1 sub-intent tool, and keeps Context Packets ultra-compact without prompt bloat', () => {
    const catalog = buildFullOpenAIToolCatalog();

    // 1. Exact equivalent-value send ("send SUI equivalent to 1 XLM to @test")
    const suiFromXlm = groundCrossChainIntent('send SUI equivalent to 1 XLM to @test');
    assert.deepEqual(suiFromXlm, {
      action: 'prepare_swap',
      kind: 'equivalent_send',
      originAsset: 'XLM',
      originChain: 'stellar',
      destinationAsset: 'SUI',
      destinationChain: 'sui',
      amount: 1,
      swapType: 'EXACT_INPUT',
      recipient: '@test',
      confidence: 'exact',
    });

    // 2. "worth of" phrasing & Stellar -> Solana equivalent send
    const worthOf = groundCrossChainIntent('send 1 XLM worth of SUI to @test');
    assert.equal(worthOf?.confidence, 'exact');
    assert.equal(worthOf?.originAsset, 'XLM');
    assert.equal(worthOf?.destinationAsset, 'SUI');
    assert.equal(worthOf?.swapType, 'EXACT_INPUT');
    assert.equal(worthOf?.recipient, '@test');

    const solFromXlm = groundCrossChainIntent('send SOL equivalent to 2 XLM to @test');
    assert.equal(solFromXlm?.confidence, 'exact');
    assert.equal(solFromXlm?.originAsset, 'XLM');
    assert.equal(solFromXlm?.originChain, 'stellar');
    assert.equal(solFromXlm?.destinationAsset, 'SOL');
    assert.equal(solFromXlm?.destinationChain, 'sol');
    assert.equal(solFromXlm?.amount, 2);
    assert.equal(solFromXlm?.swapType, 'EXACT_INPUT');
    assert.equal(solFromXlm?.recipient, '@test');

    // 3. EXACT_OUTPUT source-funded send ("send 0.5 SUI from my XLM to @test")
    const fundedSend = groundCrossChainIntent('send 0.5 SUI from my XLM to @test');
    assert.equal(fundedSend?.confidence, 'exact');
    assert.equal(fundedSend?.originAsset, 'XLM');
    assert.equal(fundedSend?.originChain, 'stellar');
    assert.equal(fundedSend?.destinationAsset, 'SUI');
    assert.equal(fundedSend?.destinationChain, 'sui');
    assert.equal(fundedSend?.amount, 0.5);
    assert.equal(fundedSend?.swapType, 'EXACT_OUTPUT');
    assert.equal(fundedSend?.recipient, '@test');

    // 4. Messy voice ASR Turn 1 without explicit destination asset ("...send wha tever ... equi vale nt to 1 XLM to test.")
    const messyAsr = groundCrossChainIntent(
      'How mu ch ex cellen t jo in is to send or or how much I see come ba ck okay send wha tever I want to see the re is equi vale nt to 1 XLM to test.'
    );
    assert.equal(messyAsr?.action, 'prepare_swap');
    assert.equal(messyAsr?.originAsset, 'XLM');
    assert.equal(messyAsr?.originChain, 'stellar');
    assert.equal(messyAsr?.destinationAsset, 'SUI');
    assert.equal(messyAsr?.destinationChain, 'sui');
    assert.equal(messyAsr?.amount, 1);
    assert.equal(messyAsr?.swapType, 'EXACT_INPUT');
    assert.equal(messyAsr?.recipient, '@test');
    assert.equal(messyAsr?.confidence, 'inferred');
    assert.deepEqual(
      [...classifyTurnDomains('okay send wha tever is equi vale nt to 1 XLM to test.')],
      ['near_intents']
    );

    // 5. Memory alias substitution + compound turn protection
    const aliasSend = groundCrossChainIntent('send SUI equivalent to 1 XLM to my brother', {
      groundedAliases: [
        { alias: 'brother', category: 'contact', target: 'david.iwallet.sui', rawValue: '@david' },
      ],
    });
    assert.equal(aliasSend?.recipient, 'david.iwallet.sui');

    const compoundSend = groundCrossChainIntent(
      'Remember @test is my friend and send SUI equivalent to 1 XLM to @test'
    );
    assert.equal(compoundSend?.confidence, 'inferred');

    // 6. Preserves standalone Stellar XLM send funded by Sui balance on stellar_rail
    assert.equal(groundCrossChainIntent('send 1 XLM from my Sui balance to @test2'), null);
    assert.deepEqual(
      [...classifyTurnDomains('send 1 XLM from my Sui balance to @test2')],
      ['stellar_rail']
    );

    // 7. Swap pair without recipient never treats dest token symbol as a recipient
    const swapNoRecip = groundCrossChainIntent('swap 5 XLM to BONK');
    assert.equal(swapNoRecip?.originAsset, 'XLM');
    assert.equal(swapNoRecip?.destinationAsset, 'BONK');
    assert.equal(swapNoRecip?.recipient, undefined);

    // 8. Sub-intent tool scoping mounts strictly 1 exact NEAR Intents tool (zero schema bloat)
    assert.deepEqual(
      selectNearIntentsSubIntentTools('send SUI equivalent to 1 XLM to @test'),
      ['near_intents_prepare_swap']
    );
    assert.deepEqual(
      selectNearIntentsSubIntentTools('quote 2 XLM to SUI'),
      ['near_intents_quote_swap']
    );
    assert.deepEqual(
      selectNearIntentsSubIntentTools('check my bridge status'),
      ['near_intents_swap_status']
    );
    assert.deepEqual(
      selectNearIntentsSubIntentTools('which cross-chain tokens are supported?'),
      ['near_intents_list_tokens']
    );

    const niDomains = classifyTurnDomains('send SUI equivalent to 1 XLM to @test');
    const niTools = selectScopedToolsForTurn(
      catalog,
      niDomains,
      'send SUI equivalent to 1 XLM to @test'
    ).map((t: any) => t.function.name);
    assert.deepEqual(niTools, ['near_intents_prepare_swap']);

    // 9. Context Packet for pure cross-chain turn is ultra-compact (<750 chars), mounts structured
    //    `bound_rails` + `cross_chain_intent` JSON, and strips Sui-only prompt noise!
    const persona = normalizeUserVoicePersona({
      gender: 'masculine',
      voiceName: 'Charon',
      dictionStyle: 'natural',
      accentLocale: 'en-US',
    });
    const niPacket = assembleAgentContextPacket({
      agentCallName: 'test2',
      agentPronunciation: 'test2',
      suinsName: 'test2.iwallet.sui',
      identityId: '0x371866c23e9b73d8548dd6783575557a2711da4fa2d017c27ce70835ef612598',
      custodyMode: 'user-machine',
      parentDomain: 'iwallet.sui',
      voicePersona: persona,
      domains: niDomains,
      groundedAliases: [],
      memoryPromptBlock: '',
      boundRails: { sui: true, stellar: true, solana: false },
      groundedCrossChainIntent: suiFromXlm,
    });
    assert.ok(
      niPacket.length < 750,
      `Expected ultra-compact cross-chain Context Packet < 750 chars, got ${niPacket.length}`
    );
    assert.match(niPacket, /bound_rails: \{"sui":true,"stellar":true,"solana":false\}/);
    assert.match(niPacket, /cross_chain_intent:/);
    assert.match(niPacket, /"originAsset":"XLM"/);
    assert.match(niPacket, /"destinationAsset":"SUI"/);
    assert.match(niPacket, /"swapType":"EXACT_INPUT"/);
    assert.doesNotMatch(niPacket, /execute_atomic_ptb|get_agent_wallet_assets|remember_user_fact/);
  });

  it('asks for amount, source token, and preferred destination vault (Sui vs Stellar) before quoting incomplete external-chain funding, and executes cleanly on follow-up replies', () => {
    const persona = normalizeUserVoicePersona({
      gender: 'masculine',
      voiceName: 'Charon',
      dictionStyle: 'natural',
      accentLocale: 'en-US',
    });

    // 1. Exact voice ASR regression: "Hi Uh , I want to form my wal let with some from Ethereum."
    const turn1 = 'Hi Uh , I want to form my wal let with some from Ethereum.';
    const turn1Domains = classifyTurnDomains(turn1);
    assert.deepEqual([...turn1Domains], ['near_intents']);
    const turn1Clarif = detectCrossChainFundingClarification(turn1);
    assert.ok(turn1Clarif, 'Expected clarification when amount, token, and destination vault are missing');
    assert.equal(turn1Clarif.originChain, 'eth');
    assert.deepEqual(turn1Clarif.missing, ['originToken', 'amount', 'destinationVault']);

    const clarifPacket = assembleAgentContextPacket({
      agentCallName: 'CASPIANKEYES',
      agentPronunciation: 'Caspian Keyes',
      suinsName: 'caspian.iwallet.sui',
      identityId: '0x377300000000000000000000000000000000000000000000000000000057ed05',
      custodyMode: 'user-machine',
      parentDomain: 'iwallet.sui',
      voicePersona: persona,
      domains: turn1Domains,
      groundedAliases: [],
      memoryPromptBlock: '',
      boundRails: { sui: true, stellar: true, solana: false },
      crossChainClarification: turn1Clarif,
    });
    assert.match(clarifPacket, /CLARIFICATION REQUIRED/i);
    assert.match(clarifPacket, /Sui vault|Stellar vault/i);
    assert.match(clarifPacket, /NEVER invent or default an amount/i);

    // 2. Amount + token given, destination vault still missing -> ask ONLY for Sui vs Stellar vault
    const missingVault = detectCrossChainFundingClarification(
      'I want to fund my wallet with 50 USDC from Ethereum'
    );
    assert.ok(missingVault);
    assert.equal(missingVault.amount, 50);
    assert.equal(missingVault.originAsset, 'USDC');
    assert.deepEqual(missingVault.missing, ['destinationVault']);

    const missingVaultBtc = detectCrossChainFundingClarification('Deposit 0.01 BTC into my wallet');
    assert.ok(missingVaultBtc);
    assert.equal(missingVaultBtc.originChain, 'btc');
    assert.equal(missingVaultBtc.originAsset, 'BTC');
    assert.equal(missingVaultBtc.amount, 0.01);
    assert.deepEqual(missingVaultBtc.missing, ['destinationVault']);

    // 3. Destination vault given, amount + token missing -> ask ONLY for token & amount
    const missingAmount = detectCrossChainFundingClarification(
      'I want to fund my Stellar vault from Ethereum'
    );
    assert.ok(missingAmount);
    assert.equal(missingAmount.destinationChain, 'stellar');
    assert.deepEqual(missingAmount.missing, ['originToken', 'amount']);

    // 4. Paying @username without amount asks for token & amount
    const missingPayAmount = detectCrossChainFundingClarification('Pay @test from Ethereum');
    assert.ok(missingPayAmount);
    assert.equal(missingPayAmount.recipient, '@test');
    assert.deepEqual(missingPayAmount.missing, ['originToken', 'amount']);

    // 5. Multi-turn follow-up: user replies "50 USDC to my Stellar vault" -> stays on near_intents & resolves!
    const historyAfterTurn1: Array<{ role: 'user' | 'assistant'; content: string }> = [
      { role: 'user', content: turn1 },
      {
        role: 'assistant',
        content:
          'Sure! Which token and how much would you like to send from Ethereum (for example ETH or USDC), and which destination vault do you prefer — your Sui vault or your Stellar vault?',
      },
    ];
    const replyStellar = '50 USDC to my Stellar vault';
    assert.equal(isCrossChainClarificationFollowup(replyStellar, historyAfterTurn1), true);
    assert.deepEqual([...classifyTurnDomains(replyStellar, historyAfterTurn1)], ['near_intents']);
    assert.equal(detectCrossChainFundingClarification(replyStellar, historyAfterTurn1), null);
    const resolvedStellar = resolveCrossChainFundingFromContext(replyStellar, historyAfterTurn1);
    assert.equal(resolvedStellar?.originChain, 'eth');
    assert.equal(resolvedStellar?.originAsset, 'USDC');
    assert.equal(resolvedStellar?.amount, 50);
    assert.equal(resolvedStellar?.destinationChain, 'stellar');
    assert.equal(resolvedStellar?.destinationAsset, 'USDC');

    // 6. Multi-turn follow-up to Sui vault ("0.05 ETH to my Sui vault" and "... in SUI")
    const replySui = '0.05 ETH to my Sui vault';
    assert.equal(isCrossChainClarificationFollowup(replySui, historyAfterTurn1), true);
    assert.deepEqual([...classifyTurnDomains(replySui, historyAfterTurn1)], ['near_intents']);
    assert.equal(detectCrossChainFundingClarification(replySui, historyAfterTurn1), null);
    const resolvedSui = resolveCrossChainFundingFromContext(replySui, historyAfterTurn1);
    assert.equal(resolvedSui?.originChain, 'eth');
    assert.equal(resolvedSui?.originAsset, 'ETH');
    assert.equal(resolvedSui?.amount, 0.05);
    assert.equal(resolvedSui?.destinationChain, 'sui');
    assert.equal(resolvedSui?.destinationAsset, 'USDC');

    const resolvedSuiToken = resolveCrossChainFundingFromContext(
      '0.05 ETH to my Sui vault in SUI',
      historyAfterTurn1
    );
    assert.equal(resolvedSuiToken?.originAsset, 'ETH');
    assert.equal(resolvedSuiToken?.destinationChain, 'sui');
    assert.equal(resolvedSuiToken?.destinationAsset, 'SUI');

    // 7. 3-turn progressive clarification: Turn 2 gives amount+token only, Turn 3 gives vault
    const turn2Half = '50 USDC';
    assert.deepEqual([...classifyTurnDomains(turn2Half, historyAfterTurn1)], ['near_intents']);
    const turn2Clarif = detectCrossChainFundingClarification(turn2Half, historyAfterTurn1);
    assert.ok(turn2Clarif);
    assert.deepEqual(turn2Clarif.missing, ['destinationVault']);

    const historyAfterTurn2: Array<{ role: 'user' | 'assistant'; content: string }> = [
      ...historyAfterTurn1,
      { role: 'user', content: turn2Half },
      {
        role: 'assistant',
        content:
          'Got it — 50 USDC from Ethereum. Which destination vault would you prefer: your Sui vault or your Stellar vault?',
      },
    ];
    const turn3Vault = 'Stellar';
    assert.equal(isCrossChainClarificationFollowup(turn3Vault, historyAfterTurn2), true);
    assert.deepEqual([...classifyTurnDomains(turn3Vault, historyAfterTurn2)], ['near_intents']);
    assert.equal(detectCrossChainFundingClarification(turn3Vault, historyAfterTurn2), null);
    const resolvedTurn3 = resolveCrossChainFundingFromContext(turn3Vault, historyAfterTurn2);
    assert.equal(resolvedTurn3?.originChain, 'eth');
    assert.equal(resolvedTurn3?.originAsset, 'USDC');
    assert.equal(resolvedTurn3?.amount, 50);
    assert.equal(resolvedTurn3?.destinationChain, 'stellar');

    // 8. Unrelated Turn 2 pivot is NEVER hijacked back into near_intents
    assert.equal(
      isCrossChainClarificationFollowup('Actually never mind, send 1 XLM to @test2', historyAfterTurn1),
      false
    );
    const pivotDomains = classifyTurnDomains(
      'Actually never mind, send 1 XLM to @test2',
      historyAfterTurn1
    );
    assert.equal(pivotDomains.has('stellar_rail'), true);
    assert.equal(pivotDomains.has('near_intents'), false);
    assert.equal(
      isCrossChainClarificationFollowup('Check my balance', historyAfterTurn1),
      false
    );

    // 9. Complete single-turn external & internal cross-chain requests execute immediately (null clarification)
    const completeRequests = [
      'Fund my Sui vault with 0.1 BNB',
      'Deposit 50 USDC from Ethereum into my Stellar vault',
      'Deposit 0.05 ETH into my Sui vault for USDC',
      'Send 50 USDC on Ethereum to @test',
      'Swap 5 XLM to SUI',
      'Bridge 2 SUI to XLM',
      'Send SUI equivalent to 1 XLM to @test',
      'What cross-chain tokens are supported on NEAR Intents?',
      'Check my cross-chain bridge status',
    ];
    for (const req of completeRequests) {
      assert.equal(
        detectCrossChainFundingClarification(req),
        null,
        `Expected NO clarification for complete request: "${req}"`
      );
    }
  });

  it('routes all scheduled payment requests to the dedicated Scheduled Payments Agent (never immediate wallet.send_asset)', () => {
    const schedulePrompts = [
      'Schedule a payment of 10 USDC to @david tomorrow at 9am',
      'Send 5 SUI to @chidi in 15 minutes',
      'Pay @mary 20 USDC every Friday',
      'Schedule 10 XLM to @alex on the 1st of every month',
      'Remind me to pay @chidi 12 USDC when money enters',
      'Add semester textbooks 18 USDC to my to-get list',
      'Remind me to swap 5 SUI to USDC tomorrow at 9am',
      'Remind me to claim my staking rewards next Friday',
      "Don't let me forget to cash out 50 USDC to my OPay when money lands",
      'Swap 10 SUI to USDC in 2 hours',
      'Set a reminder to bridge 20 XLM to Sui tonight',
    ];
    for (const prompt of schedulePrompts) {
      const domains = classifyTurnDomains(prompt);
      assert.deepEqual(
        [...domains],
        ['scheduled_payments'],
        `Expected ["scheduled_payments"] for "${prompt}", got ${JSON.stringify([...domains])}`
      );
      assert.equal(selectSchedulerSubIntentCapability(prompt), 'create_scheduled_obligation');
      const flow = assessTransactionFlowAndComplexity({ request: prompt });
      assert.equal(flow.stages[0]?.specialist, 'scheduler');
      assert.equal(flow.stages[0]?.capability, 'create_scheduled_obligation');
      const fastTask = detectDirectSingleCommitFastLane(prompt);
      assert.equal(fastTask?.specialist, 'scheduler');
      assert.equal(fastTask?.capability, 'create_scheduled_obligation');
      assert.equal(fastTask?.kind, 'prepare');
    }

    // Listing scheduled payments routes to read-only fast-lane on `scheduler`
    const listPrompt = 'Show my scheduled payments and bills';
    assert.deepEqual([...classifyTurnDomains(listPrompt)], ['scheduled_payments']);
    assert.equal(selectSchedulerSubIntentCapability(listPrompt), 'list_scheduled_obligations');
    const readFast = detectReadOnlyFastLane(listPrompt);
    assert.equal(readFast?.specialist, 'scheduler');
    assert.equal(readFast?.capability, 'list_scheduled_obligations');

    // Managing/pausing/canceling routes to manage_scheduled_obligation on `scheduler`
    const pausePrompt = 'Pause my monthly electricity bill';
    assert.deepEqual([...classifyTurnDomains(pausePrompt)], ['scheduled_payments']);
    assert.equal(selectSchedulerSubIntentCapability(pausePrompt), 'manage_scheduled_obligation');
    const pauseTask = detectDirectSingleCommitFastLane(pausePrompt);
    assert.equal(pauseTask?.specialist, 'scheduler');
    assert.equal(pauseTask?.capability, 'manage_scheduled_obligation');

    // Immediate send still routes cleanly to immediate wallet.send_asset
    const immediateSend = 'Send 2 SUI to @david';
    assert.equal(classifyTurnDomains(immediateSend).has('transfer'), true);
    assert.equal(classifyTurnDomains(immediateSend).has('scheduled_payments'), false);
    const immediateFast = detectDirectSingleCommitFastLane(immediateSend);
    assert.equal(immediateFast?.specialist, 'wallet');
    assert.equal(immediateFast?.capability, 'send_asset');

    // Context packet mounts current_utc_time + Scheduled Payments Agent directive on scheduled turns
    const persona = normalizeUserVoicePersona({
      gender: 'masculine',
      voiceName: 'Charon',
      dictionStyle: 'articulate_executive',
      accentLocale: 'en-GB',
    });
    const schedPacket = assembleAgentContextPacket({
      agentCallName: 'georgegoldman',
      agentPronunciation: 'george goldman',
      suinsName: 'georgegoldman.iwallet.sui',
      identityId: '0x65922a0e04c696cf7e180ab6845420ea1ce45c137f20d32ce1c0da29a138c12e',
      custodyMode: 'agent-seal',
      parentDomain: 'iwallet.sui',
      voicePersona: persona,
      domains: classifyTurnDomains('Schedule 10 USDC to @david tomorrow at 9am'),
      groundedAliases: [],
      memoryPromptBlock: '',
    });
    assert.match(schedPacket, /current_utc_time/);
    assert.match(schedPacket, /Scheduled Payments & Transaction Reminders Agent/);
  });
});
