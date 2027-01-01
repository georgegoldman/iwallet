import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { LiveServerMessage } from '@google/genai';
import {
  buildGeminiLiveConnectConfig,
  buildGeminiLiveSeedTurns,
  LiveVoiceSessionBridge,
  normalizeVoiceAsrTranscript,
  resolveBestLiveActionRequest,
  type ClientSocketLike,
  type GeminiLiveSessionLike,
} from './live-voice.service.js';
import type { AuthUser } from '../auth/user-context.js';
import { parseSwapInputs } from '../orchestrator/specialists/registry.js';
import { OrchestratorPlanner } from '../orchestrator/planner.js';
import { OrchestratorBlackboard } from '../orchestrator/blackboard.js';
import { createInitialSharedMemory } from '../agent/shared-memory.js';
import {
  buildSmartContextWindow,
  detectReferentialIntent,
} from '../agent/context-window.js';

const TEST_USER: AuthUser = {
  kind: 'user',
  sub: 'user-voice-memory-test',
  gmail: 'memory-tester@iwallet.sui',
  address: '0x1111111111111111111111111111111111111111111111111111111111111111',
  agentId: '0x2222222222222222222222222222222222222222222222222222222222222222',
};

function createMockClientSocket() {
  const sent: Array<Record<string, any>> = [];
  const socket: ClientSocketLike = {
    readyState: 1,
    send(data: string) {
      sent.push(JSON.parse(data));
    },
    close() {},
  };
  return { socket, sent };
}

function createMockGeminiSession() {
  const toolResponses: any[] = [];
  const clientContents: any[] = [];
  const session: GeminiLiveSessionLike = {
    sendRealtimeInput() {},
    sendClientContent(params) {
      clientContents.push(params);
    },
    sendToolResponse(params) {
      toolResponses.push(params);
    },
    close() {},
  };
  return { session, toolResponses, clientContents };
}

describe('Live Voice Multi-Turn Memory & Swap Token Continuity', () => {
  it('merges client_context recentChatTurns idempotently without duplicating or burying newer live turns', async () => {
    const { socket } = createMockClientSocket();
    const { session } = createMockGeminiSession();
    const capturedHistories: Array<Array<{ role: string; content: string }>> = [];

    const bridge = new LiveVoiceSessionBridge(TEST_USER, socket, {
      async runAgentTurn(_req, _tts, opts) {
        capturedHistories.push([...(opts?.history || [])]);
        return {
          reply: 'Prepared swap of 200 LOFI to USDC.',
          steps: [],
          receipts: [],
          policyId: '',
        };
      },
    });

    const longAssistantReply = `Your live vault holds SUI, USDC, and LOFI. ${'Detail '.repeat(75)}end.`;
    bridge.seedConversationHistory(
      [
        { role: 'user', content: 'Check my balance' },
        { role: 'assistant', content: longAssistantReply },
      ],
      { source: 'db' }
    );
    bridge.attachGeminiSession(session, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Aoede');

    // Simulate frontend client_context re-sending 400-char truncated copy of the same turns
    bridge.handleClientMessage(
      JSON.stringify({
        type: 'client_context',
        recentChatTurns: [
          { role: 'user', content: 'Check my balance' },
          { role: 'assistant', content: longAssistantReply.slice(0, 400) },
        ],
      })
    );

    // Live voice Turn 1 runs via tool call
    await bridge.handleGeminiServerMessage({
      serverContent: { inputTranscription: { text: 'I want to swap 200 LOFI to USDC' } },
    } as unknown as LiveServerMessage);
    await bridge.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          {
            id: 'fc-swap-1',
            name: 'execute_iwallet_action',
            args: { request: 'swap 200 LOFI to USDC' },
          },
        ],
      },
    } as unknown as LiveServerMessage);

    // Stale client_context snapshot arrives AFTER Turn 1 completed (simulating React render lag)
    bridge.handleClientMessage(
      JSON.stringify({
        type: 'client_context',
        recentChatTurns: [
          { role: 'user', content: 'Check my balance' },
          { role: 'assistant', content: longAssistantReply.slice(0, 400) },
          { role: 'user', content: 'I want to swap 200 LOFI to USDC' },
        ],
      })
    );

    // Turn 2 runs immediately after — history MUST NOT have duplicates and MUST end with Turn 1's assistant reply
    await bridge.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          {
            id: 'fc-swap-2',
            name: 'execute_iwallet_action',
            args: { request: 'do 300 instead' },
          },
        ],
      },
    } as unknown as LiveServerMessage);

    assert.equal(capturedHistories.length, 2);
    // Before Turn 1: exactly the 2 DB turns (NOT 4 duplicated turns!)
    assert.equal(capturedHistories[0]?.length, 2);
    // Before Turn 2: exactly 4 turns ending with Turn 1's assistant reply (NOT buried behind stale client_context!)
    assert.equal(capturedHistories[1]?.length, 4);
    assert.match(capturedHistories[1]?.[2]?.content || '', /swap 200 LOFI to USDC/i);
    assert.equal(capturedHistories[1]?.[3]?.content, 'Prepared swap of 200 LOFI to USDC.');
  });

  it('preserves explicit spoken tokens when Gemini Live drops them in execute_iwallet_action(request) and repairs swap ASR garbles', async () => {
    // 1. ASR repair on real voice garble ("swa p 2 00 of that too k in two years you see")
    assert.equal(
      normalizeVoiceAsrTranscript('I want to swa p 2 00 of that too k in two years you see.'),
      'I want to swap 200 of that token to USDC.'
    );
    assert.equal(
      normalizeVoiceAsrTranscript('swap 5 00 lo fi to u s d c'),
      'swap 500 LOFI to USDC'
    );

    // 2. Gemini drops `LOFI` from user speech -> speech wins
    assert.equal(
      resolveBestLiveActionRequest('Swap 200 LOFI to USDC', 'swap 200 to USDC'),
      'Swap 200 LOFI to USDC'
    );

    // 3. ASR garbled the token, Gemini audio understood `LOFI` -> Gemini wins
    assert.equal(
      resolveBestLiveActionRequest('I want to swap 200 of that token to USDC', 'swap 200 LOFI to USDC'),
      'swap 200 LOFI to USDC'
    );

    // 4. Complementary cues: speech kept `LOFI`, Gemini heard `to USDC` -> clean merge!
    assert.equal(
      resolveBestLiveActionRequest('swap 200 LOFI', 'swap 200 to USDC'),
      'swap 200 LOFI to USDC'
    );

    // 5. End-to-end inside LiveVoiceSessionBridge
    const { socket } = createMockClientSocket();
    const { session } = createMockGeminiSession();
    const seenRequests: string[] = [];

    const bridge = new LiveVoiceSessionBridge(TEST_USER, socket, {
      async runAgentTurn(req) {
        seenRequests.push(req);
        return { reply: 'Swapped 200 LOFI to USDC.', steps: [], receipts: [], policyId: '' };
      },
    });
    bridge.attachGeminiSession(session, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Aoede');

    await bridge.handleGeminiServerMessage({
      serverContent: { inputTranscription: { text: 'Swap 200 LOFI to USDC' } },
    } as unknown as LiveServerMessage);
    await bridge.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          {
            id: 'fc-dropped-lofi',
            name: 'execute_iwallet_action',
            args: { request: 'swap 200 to USDC' },
          },
        ],
      },
    } as unknown as LiveServerMessage);

    assert.equal(seenRequests[0], 'Swap 200 LOFI to USDC');
  });

  it('preserves prior conversational turn across barge-in interruption and prevents duplicate assistant history on tool turnComplete', async () => {
    const { socket } = createMockClientSocket();
    const { session } = createMockGeminiSession();
    const capturedHistories: Array<Array<{ role: string; content: string }>> = [];

    const bridge = new LiveVoiceSessionBridge(TEST_USER, socket, {
      async runAgentTurn(_req, _tts, opts) {
        capturedHistories.push([...(opts?.history || [])]);
        return { reply: 'Swapped 200 LOFI to USDC.', steps: [], receipts: [], policyId: '' };
      },
    });
    bridge.attachGeminiSession(session, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Aoede');

    // Turn 1 (non-tool clarification): user asks to swap LOFI, Gemini begins asking amount, user interrupts!
    await bridge.handleGeminiServerMessage({
      serverContent: {
        inputTranscription: { text: 'I want to swap LOFI' },
        outputTranscription: { text: 'Sure, how much LOFI would you like to swap and into which token?' },
      },
    } as unknown as LiveServerMessage);
    await bridge.handleGeminiServerMessage({
      serverContent: { interrupted: true },
    } as unknown as LiveServerMessage);

    // Turn 2: user answers immediately after barge-in
    await bridge.handleGeminiServerMessage({
      serverContent: { inputTranscription: { text: '200 to USDC' } },
    } as unknown as LiveServerMessage);
    await bridge.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          {
            id: 'fc-after-barge',
            name: 'execute_iwallet_action',
            args: { request: '200 to USDC' },
          },
        ],
      },
    } as unknown as LiveServerMessage);

    // Gemini speaks the tool reply and closes turnComplete -> must NOT append a second duplicate assistant turn
    await bridge.handleGeminiServerMessage({
      serverContent: {
        outputTranscription: { text: 'All set, your 200 LOFI swap to USDC is underway.' },
        turnComplete: true,
      },
    } as unknown as LiveServerMessage);

    // Turn 3: check history passed to Turn 3 has zero duplicate assistant entries
    await bridge.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          {
            id: 'fc-turn-3',
            name: 'execute_iwallet_action',
            args: { request: 'Check status' },
          },
        ],
      },
    } as unknown as LiveServerMessage);

    // Turn 2 saw Turn 1 intact despite barge-in before turnComplete!
    assert.equal(capturedHistories[0]?.length, 2);
    assert.equal(capturedHistories[0]?.[0]?.content, 'I want to swap LOFI');
    assert.match(capturedHistories[0]?.[1]?.content || '', /how much LOFI/i);

    // Turn 3 sees exactly 4 turns (2 from Turn 1 + 2 from Turn 2), NOT a duplicate 5th assistant echo
    assert.equal(capturedHistories[1]?.length, 4);
    assert.equal(capturedHistories[1]?.[3]?.content, 'Swapped 200 LOFI to USDC.');
  });

  it('does not swallow rapid user follow-up answers repeating a token spoken seconds earlier', async () => {
    const { socket, sent } = createMockClientSocket();
    const { session } = createMockGeminiSession();
    const bridge = new LiveVoiceSessionBridge(TEST_USER, socket, {
      async runAgentTurn() {
        return { reply: 'How much LOFI would you like to swap?', steps: [], receipts: [], policyId: '' };
      },
    });
    bridge.attachGeminiSession(session, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Aoede');

    // Turn 1: user says "Swap LOFI to USDC"
    await bridge.handleGeminiServerMessage({
      serverContent: {
        inputTranscription: { text: 'Swap LOFI to USDC' },
        outputTranscription: { text: 'Which token and how much would you like to swap?' },
        turnComplete: true,
      },
    } as unknown as LiveServerMessage);

    // Turn 2 (within <1s after assistant reply): user repeats substring "LOFI to USDC"
    await bridge.handleGeminiServerMessage({
      serverContent: {
        inputTranscription: { text: 'LOFI to USDC' },
        outputTranscription: { text: 'Got it, how much LOFI?' },
        turnComplete: true,
      },
    } as unknown as LiveServerMessage);

    const finalInputs = sent.filter((m) => m.type === 'input_transcript' && m.final === true);
    assert.equal(finalInputs.length, 2);
    assert.equal(finalInputs[0]?.text, 'Swap LOFI to USDC');
    assert.equal(finalInputs[1]?.text, 'LOFI to USDC');
  });

  it('retains token symbols in neutralized Gemini Live balance seed turns and uses expanded compression thresholds', () => {
    const seeded = buildGeminiLiveSeedTurns([
      { role: 'user', content: 'What is my balance?' },
      { role: 'assistant', content: 'You currently have 12.5 SUI, 10.00 USDC, and 500 LOFI.' },
    ]);
    assert.equal(seeded.length, 2);
    const modelText = seeded[1]?.parts[0]?.text || '';
    assert.match(modelText, /historical balance snapshot/i);
    assert.match(modelText, /LOFI/);
    assert.equal(modelText.includes('500'), false);
    assert.equal(modelText.includes('12.5'), false);

    const cfg = buildGeminiLiveConnectConfig({
      speechLang: 'en-US',
      voiceName: 'Aoede',
      systemInstruction: 'test',
      customVocabulary: [],
      affective: true,
      withTranscriptionHints: false,
      nonBlocking: true,
      tunedVad: true,
      lowLatencyThinking: true,
      includeOrchestratorTools: true,
    });
    assert.equal(cfg.contextWindowCompression.triggerTokens, '28000');
    assert.equal(cfg.contextWindowCompression.slidingWindow.targetTokens, '14000');
  });

  it('resolves omitted swap source/destination tokens from unambiguous recent history without guessing on multi-token balance lists', () => {
    const resolvedFrom = parseSwapInputs({
      task: {
        id: 't1',
        specialist: 'wallet',
        capability: 'swap',
        goal: 'swap 200 of that token to USDC',
        inputs: {},
        dependsOn: [],
        kind: 'commit',
      },
      history: [
        { role: 'user', content: 'I want to swap LOFI' },
        { role: 'assistant', content: 'How much LOFI would you like to swap and into which token?' },
      ],
    });
    assert.deepEqual(
      { fromAsset: resolvedFrom?.fromAsset, toAsset: resolvedFrom?.toAsset, amount: resolvedFrom?.amount },
      { fromAsset: 'LOFI', toAsset: 'USDC', amount: 200 }
    );

    const resolvedTo = parseSwapInputs({
      task: {
        id: 't2',
        specialist: 'wallet',
        capability: 'swap',
        goal: 'swap 200 LOFI',
        inputs: {},
        dependsOn: [],
        kind: 'commit',
      },
      history: [
        { role: 'user', content: 'Can I swap LOFI to USDC?' },
        { role: 'assistant', content: 'Yes! How much LOFI would you like to convert to USDC?' },
      ],
    });
    assert.deepEqual(
      { fromAsset: resolvedTo?.fromAsset, toAsset: resolvedTo?.toAsset, amount: resolvedTo?.amount },
      { fromAsset: 'LOFI', toAsset: 'USDC', amount: 200 }
    );

    // Ambiguous balance reply listing multiple non-USDC tokens -> must NOT guess!
    const ambiguous = parseSwapInputs({
      task: {
        id: 't3',
        specialist: 'wallet',
        capability: 'swap',
        goal: 'swap 200 to USDC',
        inputs: {},
        dependsOn: [],
        kind: 'commit',
      },
      history: [
        { role: 'user', content: 'What is my balance?' },
        { role: 'assistant', content: 'You hold 5.2 SUI, 10 USDC, 200 LOFI, and 50 DEEP.' },
      ],
    });
    assert.equal(ambiguous, null);
  });

  it('gives OrchestratorPlanner 10 turns of 320-char history, seeds Blackboard recent tokens, and triggers referential swap recall in SmartContextWindow', async () => {
    let seenUserPrompt = '';
    const planner = new OrchestratorPlanner({
      completeFn: async ({ userPrompt }) => {
        seenUserPrompt = userPrompt;
        return JSON.stringify({
          status: 'planned',
          summary: 'Swap 200 LOFI to USDC',
          tasks: [
            {
              id: 't1',
              specialist: 'wallet',
              capability: 'swap',
              goal: 'swap 200 LOFI to USDC',
              inputs: { fromAsset: 'LOFI', toAsset: 'USDC', amount: 200 },
              dependsOn: [],
              kind: 'commit',
            },
          ],
        });
      },
    });

    const history = [
      { role: 'user' as const, content: 'I want to swap LOFI to USDC' },
      { role: 'assistant' as const, content: 'Sure, how much LOFI would you like to swap?' },
      { role: 'user' as const, content: 'Wait first what is the BTC price?' },
      { role: 'assistant' as const, content: 'BTC is currently around $95,000.' },
      { role: 'user' as const, content: 'And what is my spending cap?' },
      { role: 'assistant' as const, content: 'Your unified vault USDC spending cap is 1,000 USDC per transaction.' },
      { role: 'user' as const, content: 'Okay cool' },
      { role: 'assistant' as const, content: 'Ready whenever you are.' },
    ];

    const planRes = await planner.plan({
      request: 'Convert 200 of that token to USDC',
      recentHistory: history,
    });
    assert.equal(planRes.fallbackToLegacy, false);
    assert.match(seenUserPrompt, /I want to swap LOFI to USDC/);

    // Blackboard seeds recent tokens from history as unverified memory_fact hints
    const bb = new OrchestratorBlackboard(
      'plan-mem-1',
      createInitialSharedMemory({ userId: TEST_USER.sub, sessionId: 'sess-mem-1' })
    );
    bb.seedEntitiesFromHistory(history);
    const assetEntities = bb.getEntities('asset');
    assert.ok(assetEntities.some((e) => e.value === 'LOFI' && e.verified === false));

    // ContextWindow detects elliptical convert follow-up as referential and tracks LOFI/BTC in sessionDigest
    assert.equal(detectReferentialIntent('I want to convert 200 into USDC right now'), true);
    const longHist = [
      { role: 'user', content: 'I want to swap LOFI to USDC' },
      { role: 'assistant', content: 'Sure, how much LOFI do you want to swap?' },
      ...Array.from({ length: 12 }, (_, i) => [
        { role: 'user', content: `General market check round ${i} for BTC` },
        { role: 'assistant', content: `Checked BTC round ${i}.` },
      ]).flat(),
    ];
    const win = buildSmartContextWindow({
      userInput: 'I want to convert 200 into USDC right now',
      history: longHist,
    });
    assert.equal(win.stats.isReferential, true);
    assert.ok(win.sessionDigest?.includes('BTC'));
    assert.ok(
      win.messages.some((m) => String(m.content).includes('swap LOFI')) ||
        win.sessionDigest?.includes('LOFI')
    );
  });
});
