import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  Behavior,
  FunctionResponseScheduling,
  type LiveServerMessage,
} from '@google/genai';
import { requireUser, type AuthUser } from '../auth/user-context.js';
import {
  buildFriendlyWorkerStatus,
  buildGeminiLiveConnectConfig,
  buildGeminiLiveSeedTurns,
  buildLiveVoiceFunctionDeclarations,
  buildLiveVoiceStatusPayload,
  buildWorkerIntentKey,
  classifyInterjection,
  inspectGeminiEnvVars,
  isLikelySelfEchoTranscript,
  isSkippedActionableLiveVoiceTurn,
  isStalledProcessingPromise,
  resolveStalledRecoveryPrompt,
  isUnverifiedBalanceVoiceTurn,
  LiveVoiceRecoveryStore,
  LiveVoiceSessionBridge,
  matchesDeterministicFastPath,
  sanitizeEnglishTranscript,
  stripPrematureCompletionClaims,
  type ClientSocketLike,
  type GeminiLiveSessionLike,
} from './live-voice.service.js';
import { parseOpenNftArtStudioFastPath } from '../agent/context-engine.js';
import {
  buildVoiceDictionPromptDirective,
  normalizeUserVoicePersona,
} from './voice-persona.js';
import { mergeChatMessagesJson, mergePreferencesJson } from '../user_data.js';

function createMockClientSocket() {
  const sent: Array<Record<string, any>> = [];
  const socket: ClientSocketLike & { closedCode?: number } = {
    readyState: 1,
    send(data: string) {
      sent.push(JSON.parse(data));
    },
    close(code?: number) {
      this.closedCode = code;
    },
  };
  return { socket, sent };
}

function createMockGeminiSession() {
  const realtimeInputs: any[] = [];
  const clientContents: any[] = [];
  const toolResponses: any[] = [];
  let closed = false;
  const session: GeminiLiveSessionLike = {
    sendRealtimeInput(params) {
      realtimeInputs.push(params);
    },
    sendClientContent(params) {
      clientContents.push(params);
    },
    sendToolResponse(params) {
      toolResponses.push(params);
    },
    close() {
      closed = true;
    },
  };
  return { session, realtimeInputs, clientContents, toolResponses, isClosed: () => closed };
}

const TEST_USER: AuthUser = {
  kind: 'user',
  method: 'google',
  gmail: 'chinedu@example.com',
  sub: 'sub-123',
  address: '0x1111111111111111111111111111111111111111111111111111111111111111',
  agentId: '0x2222222222222222222222222222222222222222222222222222222222222222',
  agentName: 'chinedu',
};

describe('LiveVoiceSessionBridge (Gemini Live <-> OpenAI Tool Brain)', () => {
  it('gates 16kHz mic PCM chunks during OpenAI tool execution (1008 prevention) and forwards turn_artifacts + sanitized spokenReply', async () => {
    const { socket, sent } = createMockClientSocket();
    const { session, realtimeInputs, toolResponses } = createMockGeminiSession();

    let resolveToolTurn!: (val: any) => void;
    const toolTurnPromise = new Promise<any>((res) => {
      resolveToolTurn = res;
    });

    let capturedCallerGmail = '';
    const mockAgentService = {
      async runAgentTurn(userInput: string) {
        capturedCallerGmail = requireUser().gmail || '';
        assert.equal(userInput, 'pull up my history');
        return toolTurnPromise;
      },
    };

    const bridge = new LiveVoiceSessionBridge(TEST_USER, socket, mockAgentService as any);
    bridge.setNonBlockingToolsEnabled(false); // Blocking-tool fallback exercises WS 1008 gating
    bridge.attachGeminiSession(session, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Aoede');

    // Before tool call: audio chunk forwards normally
    bridge.handleClientMessage(JSON.stringify({ type: 'audio_chunk', data: 'AAA=' }));
    assert.equal(realtimeInputs.length, 1);
    assert.equal(realtimeInputs[0].audio.mimeType, 'audio/pcm;rate=16000');

    // Trigger Gemini Live toolCall -> OpenAI AgentService
    const handlingPromise = bridge.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          {
            id: 'fc-1',
            name: 'execute_iwallet_action',
            args: { request: 'pull up my history' },
          },
        ],
      },
    } as unknown as LiveServerMessage);

    assert.equal(bridge.toolCallInFlight, true);

    // While tool call is in flight, mic PCM chunks MUST be gated so WS 1008 never happens
    bridge.handleClientMessage(JSON.stringify({ type: 'audio_chunk', data: 'BBB=' }));
    assert.equal(realtimeInputs.length, 1);

    // Complete the OpenAI turn with a historyPanel & 0x address in text
    resolveToolTurn({
      reply:
        "I've pulled up your 2 history rows on screen (0x2222222222222222222222222222222222222222222222222222222222222222).",
      steps: [],
      receipts: [],
      policyId: '',
      pendingDeposit: null,
      pendingConfirmation: null,
      pendingZkIntents: [],
      historyPanel: {
        identityId: TEST_USER.agentId,
        isSelf: true,
        handle: '@chinedu',
        suinsName: 'chinedu.iwallet.sui',
        transactions: [
          {
            rowNumber: 1,
            digest: 'tx1',
            category: 'send',
            title: 'Sent 5 USDC → @david',
            subtitle: 'Groth16 ZK Proof',
            amountFormatted: '-5 USDC',
            spokenDetail: 'Row 1: Sent 5 USDC to @david.',
          },
        ],
      },
      selectedHistoryRow: null,
    });

    await handlingPromise;
    assert.equal(bridge.toolCallInFlight, false);
    assert.equal(capturedCallerGmail, 'chinedu@example.com');

    // Verify turn_artifacts was pushed immediately to browser socket
    const artifactMsg = sent.find((m) => m.type === 'turn_artifacts');
    assert.ok(artifactMsg, 'Expected turn_artifacts sent to browser');
    assert.equal(artifactMsg.historyPanel.handle, '@chinedu');

    // Verify sanitized speech response was returned to Gemini Live via sendToolResponse
    assert.equal(toolResponses.length, 1);
    const fnResp = toolResponses[0].functionResponses[0];
    assert.equal(fnResp.id, 'fc-1');
    assert.equal(/0x[0-9a-f]{16,}/i.test(fnResp.response.spokenReply), false);

    // After tool call finishes, mic PCM forwarding resumes
    bridge.handleClientMessage(JSON.stringify({ type: 'audio_chunk', data: 'CCC=' }));
    assert.equal(realtimeInputs.length, 2);
  });

  it('navigates open History panel rows deterministically and forwards 24kHz audio + barge-in interruption', async () => {
    const { socket, sent } = createMockClientSocket();
    const { session, toolResponses } = createMockGeminiSession();
    const bridge = new LiveVoiceSessionBridge(TEST_USER, socket, {
      async runAgentTurn() {
        throw new Error('Should not invoke OpenAI for direct navigate_history_panel');
      },
    } as any);
    bridge.attachGeminiSession(session, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Aoede');

    // Browser syncs open History Panel context
    bridge.handleClientMessage(
      JSON.stringify({
        type: 'client_context',
        activeHistoryContext: {
          identityId: TEST_USER.agentId,
          handle: '@chinedu',
          suinsName: 'chinedu.iwallet.sui',
          isSelf: true,
          selectedRowNumber: null,
          rows: [
            {
              rowNumber: 1,
              digest: 'd1',
              title: 'Sent 5 USDC → @david',
              spokenDetail: 'Row 1: Sent 5 USDC to @david.',
            },
            {
              rowNumber: 2,
              digest: 'd2',
              title: 'Received 10 SUI ← @alice',
              spokenDetail: 'Row 2: Received 10 SUI from @alice.',
            },
          ],
        },
      })
    );

    // Gemini Live calls navigate_history_panel({ action: 'select_row', rowNumber: 2 })
    await bridge.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          {
            id: 'nav-1',
            name: 'navigate_history_panel',
            args: { action: 'select_row', rowNumber: 2 },
          },
        ],
      },
    } as unknown as LiveServerMessage);

    const navMsg = sent.find((m) => m.type === 'history_nav');
    assert.deepEqual(navMsg, { type: 'history_nav', action: 'select_row', rowNumber: 2 });
    assert.equal(
      toolResponses[0].functionResponses[0].response.spokenReply,
      'Row 2: Received 10 SUI from @alice.'
    );

    // Stream 24kHz PCM audio chunk + barge-in interrupted signal
    await bridge.handleGeminiServerMessage({
      serverContent: {
        modelTurn: {
          parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'PCM24K==' } }],
        },
      },
    } as unknown as LiveServerMessage);

    await bridge.handleGeminiServerMessage({
      serverContent: { interrupted: true },
    } as unknown as LiveServerMessage);

    assert.ok(sent.some((m) => m.type === 'audio_chunk' && m.data === 'PCM24K=='));
    assert.ok(sent.some((m) => m.type === 'interrupted'));
  });

  it('enforces English-only transcripts, forwards hands-free wake_prompt, and ingests direct voice turns into memory', async () => {
    assert.equal(sanitizeEnglishTranscript('هي هي هي اه زين او هيدين'), '');
    assert.equal(sanitizeEnglishTranscript('مرحبا check my @david 5 USDC balance'), 'check my @david 5 USDC balance');

    const { socket, sent } = createMockClientSocket();
    const { session, realtimeInputs } = createMockGeminiSession();
    const ingested: Array<{ u: string; a: string }> = [];

    const bridge = new LiveVoiceSessionBridge(TEST_USER, socket, {
      async runAgentTurn() {
        throw new Error('should not call tool on direct conversational turn');
      },
      ingestLiveVoiceTurn(_user, u, a) {
        ingested.push({ u, a });
      },
    });
    bridge.attachGeminiSession(session, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Aoede');

    // Hands-free wake prompt forwards text directly to Gemini Live
    bridge.handleClientMessage(
      JSON.stringify({ type: 'wake_prompt', text: 'What is my SUI balance?' })
    );
    assert.equal(realtimeInputs.length, 1);
    assert.deepEqual(realtimeInputs[0], { text: 'What is my SUI balance?' });

    // Non-English ASR hallucination chunk is dropped cleanly
    await bridge.handleGeminiServerMessage({
      serverContent: {
        inputTranscription: { text: 'هي هي هي' },
      },
    } as unknown as LiveServerMessage);
    assert.equal(sent.filter((m) => m.type === 'input_transcript').length, 0);

    // Valid English chunks accumulate and persist to memory on turnComplete
    await bridge.handleGeminiServerMessage({
      serverContent: {
        inputTranscription: { text: 'My brother is @david' },
        outputTranscription: { text: "Got it, I'll remember David is your brother!" },
        turnComplete: true,
      },
    } as unknown as LiveServerMessage);

    assert.equal(ingested.length, 1);
    assert.deepEqual(ingested[0], {
      u: 'My brother is @david',
      a: "Got it, I'll remember David is your brother!",
    });
  });

  it('normalizes masculine & feminine voices, diction styles, English accents, and custom persona notes', () => {
    const masc = normalizeUserVoicePersona({
      gender: 'masculine',
      dictionStyle: 'articulate_executive',
      accentLocale: 'en-GB',
      customPersona: 'Address me as Chief and keep market updates crisp.',
    });
    assert.equal(masc.voiceName, 'Charon');
    assert.equal(masc.gender, 'masculine');
    assert.equal(masc.dictionStyle, 'articulate_executive');
    assert.equal(masc.accentLocale, 'en-GB');
    assert.equal(masc.speechLanguageCode, 'en-GB');

    const prompt = buildVoiceDictionPromptDirective(masc);
    assert.ok(prompt.includes('Charon (masculine'));
    assert.ok(prompt.includes('crisp executive diction'));
    assert.ok(prompt.includes('British English'));
    assert.ok(prompt.includes('Address me as Chief'));

    const explicitOrus = normalizeUserVoicePersona({ voiceName: 'orus', accentLocale: 'en-NG' });
    assert.equal(explicitOrus.voiceName, 'Orus');
    assert.equal(explicitOrus.gender, 'masculine');
    assert.equal(explicitOrus.accentLocale, 'en-NG');
    assert.equal(explicitOrus.speechLanguageCode, 'en-US');
  });

  it('never loses SQL chat_messages_json or Passkey preferences_json on empty/partial updates', () => {
    const existingMessages = JSON.stringify([
      { role: 'user', text: 'check balance' },
      { role: 'agent', text: 'You hold 15.00 SUI.' },
      { role: 'user', text: 'yes' },
      { role: 'agent', text: 'Confirmed transfer.' },
    ]);

    // 1. Empty [] from a client reload race must NEVER wipe existing SQL messages
    const afterEmpty = JSON.parse(mergeChatMessagesJson(existingMessages, '[]') || '[]');
    assert.equal(afterEmpty.length, 4);
    assert.equal(afterEmpty[1].text, 'You hold 15.00 SUI.');

    // 2. Backfilled timestamps + brand-new turns merge cleanly without duplicating or dropping repeated "yes"
    const incomingUpdate = JSON.stringify([
      { role: 'user', text: 'check balance', timestamp: '11:40 PM' },
      { role: 'agent', text: 'You hold 15.00 SUI.', timestamp: '11:40 PM' },
      { role: 'user', text: 'yes', timestamp: '11:42 PM' },
      { role: 'agent', text: 'Confirmed transfer.', timestamp: '11:42 PM' },
      { role: 'user', text: 'yes', timestamp: '11:50 PM' },
      { role: 'agent', text: 'Switched to Charon masculine voice.', timestamp: '11:50 PM' },
    ]);
    const merged = JSON.parse(mergeChatMessagesJson(existingMessages, incomingUpdate) || '[]');
    assert.equal(merged.length, 6);
    assert.equal(merged[0].timestamp, '11:40 PM');
    assert.equal(merged[4].text, 'yes');
    assert.equal(merged[4].timestamp, '11:50 PM');
    assert.equal(merged[5].text, 'Switched to Charon masculine voice.');

    // 3. Deep-merging preferences_json preserves Passkey fields & voicePersona reciprocally
    const existingPrefs = JSON.stringify({
      passkeyAddress: '0xc85c',
      passkeyPublicKey: 'pk_base64',
      passkeyCredentialId: 'cred_1',
      custodyMode: 'agent-seal',
    });
    const withVoice = JSON.parse(
      mergePreferencesJson(
        existingPrefs,
        JSON.stringify({ voicePersona: { gender: 'masculine', voiceName: 'Charon' } })
      ) || '{}'
    );
    assert.equal(withVoice.passkeyPublicKey, 'pk_base64');
    assert.equal(withVoice.custodyMode, 'agent-seal');
    assert.equal(withVoice.voicePersona.voiceName, 'Charon');

    const withOtherPref = JSON.parse(
      mergePreferencesJson(JSON.stringify(withVoice), JSON.stringify({ suinsNftId: '0xnft' })) || '{}'
    );
    assert.equal(withOtherPref.passkeyPublicKey, 'pk_base64');
    assert.equal(withOtherPref.voicePersona.voiceName, 'Charon');
    assert.equal(withOtherPref.suinsNftId, '0xnft');
  });

  it('seeds recent SQL conversation history across voice reconnects and flushes pending turns on close', async () => {
    const { socket } = createMockClientSocket();
    const { session } = createMockGeminiSession();
    let capturedHistory: Array<{ role: string; content: string }> = [];
    const flushedTurns: Array<{ u: string; a: string }> = [];

    const bridge = new LiveVoiceSessionBridge(TEST_USER, socket, {
      async runAgentTurn(_input, _tts, opts) {
        capturedHistory = [...(opts?.history || [])];
        return {
          reply: 'Your brother is @david.',
          steps: [],
          receipts: [],
          policyId: '',
        };
      },
      ingestLiveVoiceTurn(_user, u, a) {
        flushedTurns.push({ u, a });
      },
    });

    bridge.seedConversationHistory([
      { role: 'user', content: 'Remember @david is my brother' },
      { role: 'assistant', content: 'Saved @david as your brother.' },
    ]);
    bridge.attachGeminiSession(session, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Charon');

    await bridge.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          { id: 'fc-hist', name: 'execute_iwallet_action', args: { request: 'Who is my brother?' } },
        ],
      },
    } as unknown as LiveServerMessage);

    assert.equal(capturedHistory.length, 2);
    assert.equal(capturedHistory[0]?.content, 'Remember @david is my brother');

    // Reset tool flag via turnComplete, then start a new spoken turn and close mid-turn (simulating reconnect)
    await bridge.handleGeminiServerMessage({
      serverContent: { turnComplete: true },
    } as unknown as LiveServerMessage);

    await bridge.handleGeminiServerMessage({
      serverContent: {
        inputTranscription: { text: 'My favorite token is SUI' },
        outputTranscription: { text: 'Noted, SUI is your favorite token!' },
      },
    } as unknown as LiveServerMessage);

    bridge.close();
    assert.equal(flushedTurns.length, 1);
    assert.deepEqual(flushedTurns[0], {
      u: 'My favorite token is SUI',
      a: 'Noted, SUI is your favorite token!',
    });
  });

  it('seeds native multi-turn Gemini Live sendClientContent turns on connect with clean user->model ordering', () => {
    const formatted = buildGeminiLiveSeedTurns([
      { role: 'assistant', content: 'Leading orphan assistant message should be trimmed.' },
      { role: 'user', content: 'Check DEEP and SUI prices in NGN' },
      {
        role: 'assistant',
        content:
          'SUI is 5,800 NGN and vault 0x2222222222222222222222222222222222222222222222222222222222222222 is ready.',
      },
      { role: 'user', content: 'Also remember @david gets weekly USDC.' },
      { role: 'assistant', content: 'Saved @david weekly USDC preference.' },
    ]);

    assert.equal(formatted.length, 4);
    assert.equal(formatted[0]?.role, 'user');
    assert.equal(formatted[1]?.role, 'model');
    assert.equal(/0x[0-9a-f]{16,}/i.test(formatted[1]?.parts[0]?.text || ''), false);

    const { socket, sent } = createMockClientSocket();
    const { session, clientContents } = createMockGeminiSession();
    const bridge = new LiveVoiceSessionBridge(TEST_USER, socket, {
      async runAgentTurn() {
        return { reply: 'ok', steps: [], receipts: [], policyId: '' };
      },
    });

    bridge.seedConversationHistory([
      { role: 'user', content: 'Analyze CETUS and DEEP' },
      { role: 'assistant', content: 'CETUS RSI is 61 and DEEP is accumulating.' },
    ]);
    bridge.attachGeminiSession(session, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Charon');

    assert.equal(clientContents.length, 1);
    assert.equal(clientContents[0]?.turnComplete, false);
    assert.equal(clientContents[0]?.turns?.length, 2);
    assert.equal(clientContents[0]?.turns?.[0]?.role, 'user');
    assert.equal(clientContents[0]?.turns?.[1]?.role, 'model');
    assert.ok(sent.some((m) => m.type === 'session_ready'));
  });

  it('reports non-secret status diagnostics for missing vs configured GEMINI_API_KEY', () => {
    const missing = buildLiveVoiceStatusPayload({
      apiKey: '   ',
      environment: 'production',
      commitSha: '8fbbf1612345',
    });
    assert.equal(missing.ok, true);
    assert.equal(missing.available, false);
    assert.equal(missing.reason, 'MISSING_GEMINI_API_KEY');
    assert.equal(missing.environment, 'production');
    assert.equal(missing.commitSha, '8fbbf16');

    const ready = buildLiveVoiceStatusPayload({
      apiKey: 'AIzaSyFakeKeyForUnitTestOnly123456',
      explicitModel: 'gemini-3.1-flash-live-preview',
      voiceName: 'Charon',
      environment: 'production',
      commitSha: '8fbbf16',
    });
    assert.equal(ready.ok, true);
    assert.equal(ready.available, true);
    assert.equal(ready.reason, null);
    assert.equal(ready.modelHint, 'gemini-3.1-flash-live-preview');
    assert.equal(ready.voiceName, 'Charon');
    assert.equal(JSON.stringify(ready).includes('AIzaSy'), false);

    const normalized = inspectGeminiEnvVars({
      ' GEMINI_API_KEY ': ' "AIzaSyTrimmedAndUnquoted123" ',
      GEMINI_LIVE_VOICE: 'Aoede',
      OPENROUTER_API_KEY: 'sk-or-unrelated',
    });
    assert.equal(normalized.apiKey, 'AIzaSyTrimmedAndUnquoted123');
    assert.deepEqual(normalized.matchedEnvKeys, ['GEMINI_API_KEY [whitespace/quoted name]']);

    const aliased = inspectGeminiEnvVars({
      GOOGLE_GEMINI_API_KEY: 'AIzaSyAliasKey456',
      GEMINI_API_KEY: '   ',
    });
    assert.equal(aliased.apiKey, 'AIzaSyAliasKey456');
    assert.deepEqual(aliased.matchedEnvKeys, ['GEMINI_API_KEY (empty)', 'GOOGLE_GEMINI_API_KEY']);
  });

  it('orchestrates delegate_market_research directly to MarketResearchAgentService and supports multi-worker turns', async () => {
    const declarations = buildLiveVoiceFunctionDeclarations();
    const names = declarations.map((d) => d.name);
    assert.deepEqual(names, [
      'delegate_market_research',
      'execute_iwallet_action',
      'navigate_history_panel',
    ]);
    assert.equal(declarations[0]?.behavior, Behavior.NON_BLOCKING);
    assert.equal(declarations[1]?.behavior, Behavior.NON_BLOCKING);
    assert.equal(declarations[2]?.behavior, undefined);

    const blockingFallback = buildLiveVoiceFunctionDeclarations({ nonBlocking: false });
    assert.equal(blockingFallback[0]?.behavior, undefined);
    assert.equal(blockingFallback[1]?.behavior, undefined);

    const { socket, sent } = createMockClientSocket();
    const { session, toolResponses } = createMockGeminiSession();
    let agentTurnCalls = 0;
    const seenResearchInputMemory: string[] = [];
    const ingested: Array<{ u: string; a: string; chartsLen: number }> = [];

    const mockMarketResearch = {
      async predictMarketOutlook(opts: any) {
        seenResearchInputMemory.push(opts.sharedMemory?.versionTag || 'none');
        assert.equal(opts.asset, 'AUTO');
        assert.match(String(opts.question), /best strategy/i);
        opts.onProgress?.({
          runId: 'mr-test-1',
          worker: 'market-research-agent',
          workerLabel: 'Market Analyst & Prediction Agent',
          stageId: 'scan',
          label: 'Scanned 4 Sui pools → Lead: DEEP',
          detail: 'DEEP, SUI, CETUS, WAL',
          status: 'done',
          startedAtMs: Date.now() - 120,
          elapsedMs: 120,
        });
        return {
          agentId: 'market-research-service-agent' as const,
          agentName: 'iWallet Quantitative Market Research & Forecast Agent',
          asset: 'DEEP',
          assetKind: 'SUI_DEX_POOL' as const,
          venueLabel: 'Cetus (DEEP / USDC)',
          timeframe: '4h' as const,
          horizon: '7d' as const,
          asOf: new Date().toISOString(),
          spotPriceUsd: 0.185,
          spotPriceSui: 0.055,
          priceChanges: { m5Pct: 0.5, h1Pct: 1.8, h6Pct: 4.2, h24Pct: 8.4 },
          directionalBias: 'LEAN_BULLISH' as const,
          confidenceScore: 73,
          ewmaAnnualizedVolPct: 74.2,
          horizonExpectedMovePct: 11.4,
          executiveSummary:
            'DEEP leads Sui DEX momentum at $0.185 with a LEAN BULLISH 7d outlook (73% confidence). Base case (46%) targets $0.178-$0.198, Bull case (34%) targets $0.205-$0.235, invalidation at $0.165.',
          scenarios: {
            bull: {
              probabilityPct: 34,
              targetLowUsd: 0.205,
              targetHighUsd: 0.235,
              midpointUsd: 0.22,
              expectedReturnPct: 18.9,
              thesis: 'Break above $0.198 on rising CVD.',
            },
            base: {
              probabilityPct: 46,
              targetLowUsd: 0.178,
              targetHighUsd: 0.198,
              midpointUsd: 0.188,
              expectedReturnPct: 1.6,
              thesis: 'Consolidation above S1 support.',
            },
            bear: {
              probabilityPct: 20,
              targetLowUsd: 0.148,
              targetHighUsd: 0.17,
              midpointUsd: 0.159,
              expectedReturnPct: -14.1,
              thesis: 'Loss of $0.165 invalidation.',
            },
          },
          keyLevels: { support: [0.172], resistance: [0.198], invalidationUsd: 0.165, vwapUsd: 0.181 },
          observedMarketSignals: [
            'Observed DEEP spot at $0.185 (+8.4% 24h) on Cetus (DEEP / USDC).',
            '4H technicals read UPTREND (+42/100), RSI(14) 61, MACD BULLISH MOMENTUM.',
          ],
          strategyPlaybook: {
            posture: 'MOMENTUM_CONTINUATION' as const,
            breakoutTriggerUsd: 0.198,
            pullbackZoneUsd: 0.172,
            invalidationUsd: 0.165,
            upsideTargetUsd: 0.22,
            riskRewardRatio: 1.75,
            summary:
              'Observed uptrend structure shows buyer support near $0.172 and resistance near $0.198, invalidated below $0.165 (not guaranteed).',
          },
          technicalSummary: {
            confluenceScore: 42,
            regime: 'UPTREND',
            signalBias: 'LEAN_BULLISH',
            rsi14: 61,
            macdState: 'BULLISH_MOMENTUM',
            trendAlignment: 'BULLISH_STACK',
            bbSqueeze: false,
            higherTimeframeBias: 'BULLISH',
          },
          liquidityAndOrderFlow: {
            liquidityUsd: 4_800_000,
            volume24hUsd: 7_200_000,
            buyPressure24hPct: 62,
            flowBias: 'NET_ACCUMULATION' as const,
            netFlowUsd: 320_000,
            whaleTradesCount: 3,
            sampledTrades: 20,
            liquidityHealth: 'HEALTHY',
          },
          macroContext: {
            macroRegime: 'RISK_ON' as const,
            btcQuote: null,
            suiQuote: null,
            fearAndGreed: null,
            correlations: {
              btcCorrelation: 0.68,
              btcBeta: 1.25,
              suiCorrelation: 0.84,
              suiBeta: 1.32,
              sampleSize: 40,
            },
            suiChainTvlUsd: 1_920_000_000,
          },
          catalysts: ['Rising Cetus DEX volume'],
          risks: ['Loss of $0.165'],
          newsResearch: { summary: 'Active Sui DEX rotation', headlines: [], sources: [], grounded: false },
          researchMethod: ['sui-market-opportunity-scan'],
          contextTelemetry: {
            focusDomains: ['scenario_targets'],
            mountedSlices: ['asset_snapshot'],
            packetChars: 420,
            estimatedTokens: 110,
            memoryFactsUsed: 0,
            semanticMemoriesUsed: 0,
            l2TurnsUsed: 0,
          },
          disclaimer: 'Speculative research — not financial advice.',
          forecastChart: {
            kind: 'echarts_line_chart' as const,
            chartId: 'chart-deep-forecast',
            title: 'DEEP/USD 7D Forecast Cone',
            subtitle: 'LEAN_BULLISH',
            metric: 'token_forecast' as const,
            variant: 'smoothed' as const,
            timeframe: '4h' as const,
            unit: 'USD',
            xAxisCategories: ['t0', 't1'],
            series: [{ name: 'Base', data: [0.185, 0.192], color: '#38bdf8' }],
            stats: { latest: 0.192, first: 0.185, min: 0.185, max: 0.192, changePct: 3.78, pointsCount: 2, source: 'test' },
            echartsOption: {},
            generatedAt: new Date().toISOString(),
          },
        };
      },
    };

    const bridge = new LiveVoiceSessionBridge(
      TEST_USER,
      socket,
      {
        async runAgentTurn() {
          agentTurnCalls += 1;
          return { reply: 'You hold 15.00 SUI.', steps: [], receipts: [], policyId: '' };
        },
        ingestLiveVoiceTurn(_u, u, a, _sid, artifacts) {
          ingested.push({ u, a, chartsLen: artifacts?.charts?.length || 0 });
        },
      },
      'sess-orch-1',
      mockMarketResearch as any
    );
    bridge.attachGeminiSession(session, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Charon');

    // 1. Direct specialist delegation bypasses OpenAI AgentService completely
    await bridge.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          {
            id: 'fc-market-1',
            name: 'delegate_market_research',
            args: {
              request: 'Look at the market, analyze it, and tell me the best strategy and prediction',
              asset: 'AUTO',
              horizon: '7d',
            },
          },
        ],
      },
    } as unknown as LiveServerMessage);

    assert.equal(agentTurnCalls, 0);
    assert.equal(ingested.length, 1);
    assert.equal(ingested[0]?.chartsLen, 1);
    const firstArtifacts = sent.find((m) => m.type === 'turn_artifacts');
    assert.ok(firstArtifacts, 'Expected turn_artifacts with Forecast Cone chart');
    assert.equal(firstArtifacts.charts.length, 1);
    assert.equal(firstArtifacts.charts[0].metric, 'token_forecast');
    assert.ok(firstArtifacts.workerTrace, 'Expected workerTrace telemetry on turn_artifacts');
    assert.equal(firstArtifacts.workerTrace.stepsCount, 1);
    assert.ok(sent.some((m) => m.type === 'agent_progress' && m.event?.stageId === 'scan'));
    assert.ok(sent.some((m) => m.type === 'agent_progress_clear'));
    assert.equal(toolResponses.length, 1);
    assert.equal(toolResponses[0].functionResponses[0].response.agent, undefined);
    assert.equal(toolResponses[0].functionResponses[0].response.asset, 'DEEP');
    assert.match(toolResponses[0].functionResponses[0].response.spokenReply, /DEEP leads Sui DEX momentum/);

    // 4. Stalled spoken filler ("Please be patient as I process the data.") without a toolCall auto-recovers!
    assert.equal(isStalledProcessingPromise('Please be patient as I process the data.'), true);
    assert.equal(isStalledProcessingPromise('SUI trades at $3.35 with bullish momentum.'), false);
    const { socket: stallSock, sent: stallSent } = createMockClientSocket();
    const { session: stallSession, clientContents: stallContents } = createMockGeminiSession();
    const stallBridge = new LiveVoiceSessionBridge(
      TEST_USER,
      stallSock,
      {
        async runAgentTurn() {
          throw new Error('should auto-route market turn directly to MarketResearchAgentService');
        },
      },
      'sess-stall-1',
      mockMarketResearch as any
    );
    stallBridge.attachGeminiSession(stallSession, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Charon');

    await stallBridge.handleGeminiServerMessage({
      serverContent: {
        inputTranscription: { text: 'Look at the market and tell me the best strategy right now' },
        outputTranscription: { text: 'Please be patient as I process the data.' },
        turnComplete: true,
      },
    } as unknown as LiveServerMessage);

    assert.ok(stallSent.some((m) => m.type === 'agent_progress'));
    const recoveredArtifact = stallSent.find((m) => m.type === 'turn_artifacts');
    assert.ok(recoveredArtifact, 'Expected stalled turn to auto-dispatch MarketResearchAgentService');
    assert.equal(recoveredArtifact.charts.length, 1);
    assert.equal(stallContents.length, 1);
    assert.match(stallContents[0].turns[0].parts[0].text, /DEEP leads Sui DEX momentum/);

    // 2. Multi-worker batch in one turn merges artifacts cleanly + recovers if execute_iwallet_action refused
    const { socket: batchSock, sent: batchSent } = createMockClientSocket();
    const { session: batchSession, toolResponses: batchResponses } = createMockGeminiSession();
    const batchBridge = new LiveVoiceSessionBridge(
      TEST_USER,
      batchSock,
      {
        async runAgentTurn(req) {
          if (/refuse/i.test(req)) {
            return {
              reply:
                "While I can't provide specific financial advice or determine the 'best' strategy tailored to you, we can review current market data.",
              steps: [],
              receipts: [],
              policyId: '',
            };
          }
          return { reply: 'You hold 15.00 SUI.', steps: [{ tool: 'get_agent_wallet_assets', args: {}, result: '{}' }], receipts: [], policyId: '' };
        },
      },
      'sess-orch-2',
      mockMarketResearch as any
    );
    batchBridge.attachGeminiSession(batchSession, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Charon');

    await batchBridge.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          { id: 'fc-bal', name: 'execute_iwallet_action', args: { request: 'check my balance' } },
          {
            id: 'fc-res',
            name: 'delegate_market_research',
            args: { request: 'best strategy and prediction', asset: 'AUTO' },
          },
        ],
      },
    } as unknown as LiveServerMessage);

    assert.equal(batchResponses.length, 1);
    assert.equal(batchResponses[0].functionResponses.length, 2);
    assert.equal(batchResponses[0].functionResponses[0].response.memoryVersion, 'v2');
    assert.equal(batchResponses[0].functionResponses[1].response.memoryVersion, 'v3');
    assert.equal(seenResearchInputMemory[seenResearchInputMemory.length - 1], 'v2');
    assert.equal(batchBridge.currentSharedMemory.version, 3);
    assert.equal(batchBridge.currentSharedMemory.previousState?.version, 2);
    assert.equal(batchBridge.currentSharedMemory.previousState?.previousState?.version, 1);
    const mergedArtifactMsgs = batchSent.filter((m) => m.type === 'turn_artifacts');
    assert.equal(mergedArtifactMsgs.length, 1);
    assert.equal(mergedArtifactMsgs[0].charts.length, 1);
    assert.equal(mergedArtifactMsgs[0].steps.length, 2);
    assert.equal(mergedArtifactMsgs[0].workerTrace.memoryVersion, 'v3');
    assert.deepEqual(mergedArtifactMsgs[0].workerTrace.memoryLineage, [
      'v1:gemini-orchestrator',
      'v2:wallet-execution-agent',
      'v3:market-research-agent',
    ]);

    // 3. Even if execute_iwallet_action ever returned a refusal, LiveVoiceSessionBridge recovers via MarketResearchAgentService
    await batchBridge.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          {
            id: 'fc-recover',
            name: 'execute_iwallet_action',
            args: { request: 'refuse best strategy query' },
          },
        ],
      },
    } as unknown as LiveServerMessage);
    assert.equal(batchResponses.length, 2);
    assert.match(batchResponses[1].functionResponses[0].response.spokenReply, /DEEP leads Sui DEX momentum/);
    assert.equal(batchBridge.currentSharedMemory.version, 5);
  });

  it('lets assist-buddy finish handoff speech uninterrupted during non-blocking worker offload and schedules outcome WHEN_IDLE', async () => {
    const { socket, sent } = createMockClientSocket();
    const { session, toolResponses } = createMockGeminiSession();

    let resolveResearch!: (val: any) => void;
    const researchPromise = new Promise<any>((res) => {
      resolveResearch = res;
    });

    const mockMarketResearch = {
      async predictMarketOutlook(opts: any) {
        opts.onProgress?.({
          runId: 'mr-async-1',
          worker: 'market-research-agent',
          workerLabel: 'Market Analyst & Prediction Agent',
          stageId: 'scan',
          label: 'Scanning live Sui DEX pools…',
          status: 'running',
          startedAtMs: Date.now(),
          elapsedMs: 12,
        });
        return researchPromise;
      },
    };

    const bridge = new LiveVoiceSessionBridge(
      TEST_USER,
      socket,
      {
        async runAgentTurn() {
          throw new Error('should not fall back for active non-blocking worker');
        },
      },
      'sess-buddy-1',
      mockMarketResearch as any
    );
    bridge.attachGeminiSession(session, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Aoede');

    // Gemini starts speaking before AND after invoking delegate_market_research
    await bridge.handleGeminiServerMessage({
      serverContent: {
        outputTranscription: { text: "I've passed that to our" },
      },
    } as unknown as LiveServerMessage);

    // Offload happens while Gemini is still talking (fire-and-forget as in Gemini Live WS onmessage)
    const workerHandling = bridge.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          {
            id: 'fc-async-1',
            name: 'delegate_market_research',
            args: { request: 'Analyze the Sui market and predict next move', asset: 'AUTO' },
          },
        ],
      },
    } as unknown as LiveServerMessage);

    assert.equal(bridge.toolCallInFlight, true);

    // Rest of handoff audio & transcript arrive while background worker runs
    await bridge.handleGeminiServerMessage({
      serverContent: {
        outputTranscription: { text: 'Market Analyst Agent to scan Sui liquidity right now.' },
        modelTurn: {
          parts: [{ inlineData: { data: 'AQID', mimeType: 'audio/pcm;rate=24000' } }],
        },
        turnComplete: true,
      },
    } as unknown as LiveServerMessage);

    const handoffAudio = sent.find((m) => m.type === 'audio_chunk' && m.data === 'AQID');
    assert.ok(handoffAudio, 'Expected 24kHz handoff audio chunk to stream without interruption');

    const finalHandoffTranscript = sent.find(
      (m) => m.type === 'output_transcript' && m.final === true
    );
    assert.equal(
      finalHandoffTranscript?.text,
      "I've passed that to our Market Analyst Agent to scan Sui liquidity right now."
    );

    const midWorkerTurnComplete = sent.find((m) => m.type === 'turn_complete');
    assert.equal(midWorkerTurnComplete?.workerPending, true);
    assert.equal(
      sent.some((m) => m.type === 'agent_progress_clear'),
      false,
      'Must NOT clear Worker Activity Card while background worker is still running'
    );

    // Resolve background worker and verify WHEN_IDLE scheduling & artifact completion
    resolveResearch({
      agentId: 'market-research-service-agent' as const,
      agentName: 'iWallet Quantitative Market Research & Forecast Agent',
      asset: 'SUI',
      assetKind: 'SUI_DEX_POOL' as const,
      venueLabel: 'Cetus (SUI / USDC)',
      timeframe: '4h' as const,
      horizon: '7d' as const,
      asOf: new Date().toISOString(),
      spotPriceUsd: 3.42,
      spotPriceSui: 1,
      priceChanges: { m5Pct: 0.2, h1Pct: 1.1, h6Pct: 2.5, h24Pct: 6.1 },
      directionalBias: 'LEAN_BULLISH' as const,
      confidenceScore: 74,
      ewmaAnnualizedVolPct: 58,
      horizonExpectedMovePct: 11,
      executiveSummary:
        'Based on live market observations, SUI trades near $3.42 with balanced accumulation.',
      scenarios: {
        bull: { label: 'Bull', probabilityPct: 35, targetLowUsd: 3.6, targetHighUsd: 3.9, targetMidUsd: 3.75, expectedReturnPct: 9.6, thesis: 'Upside.' },
        base: { label: 'Base', probabilityPct: 45, targetLowUsd: 3.3, targetHighUsd: 3.55, targetMidUsd: 3.42, expectedReturnPct: 0, thesis: 'Range.' },
        bear: { label: 'Bear', probabilityPct: 20, targetLowUsd: 3.05, targetHighUsd: 3.25, targetMidUsd: 3.15, expectedReturnPct: -7.9, thesis: 'Pullback.' },
      },
      keyLevels: { support: [3.2], resistance: [3.65], invalidationUsd: 3.05, vwapUsd: 3.38 },
      strategyPlaybook: {
        posture: 'TREND_CONTINUATION_WATCH',
        summary: 'Conditional support near $3.20; invalidation below $3.05.',
        pullbackZoneUsd: [3.25, 3.35] as [number, number],
        breakoutTriggerUsd: 3.65,
        invalidationUsd: 3.05,
        upsideTargetUsd: 3.9,
        riskRewardRatio: 1.6,
        portfolioNote: null,
      },
      observedMarketSignals: ['SUI 24h change +6.1% with positive DEX flow'],
      technicalSummary: { confluenceScore: 68, regime: 'TRENDING_UP', signalBias: 'LEAN_BULLISH', rsi14: 59, macdState: 'BULLISH', trendAlignment: 'ALIGNED_BULLISH', bbSqueeze: false, higherTimeframeBias: 'BULLISH' },
      liquidityAndOrderFlow: { liquidityUsd: 12000000, volume24hUsd: 24000000, buyPressure24hPct: 57, flowBias: 'NET_ACCUMULATION', netFlowUsd: 900000, whaleTradesCount: 5, sampledTrades: 50, liquidityHealth: 'DEEP' },
      macroContext: { macroRegime: 'MIXED_ROTATION', btcQuote: null, suiQuote: null, fearAndGreed: null, correlations: { btcCorrelation: 0.65, btcBeta: 1.2, suiCorrelation: 1, suiBeta: 1, sampleSize: 40 }, suiChainTvlUsd: 400000000 },
      catalysts: ['Spot accumulation'],
      risks: ['BTC volatility'],
      newsResearch: { summary: 'Live data', headlines: [], sources: [], grounded: false },
      researchMethod: ['geckoterminal-sui-dex'],
      contextTelemetry: { focusDomains: ['scenario_targets'], mountedSlices: ['asset_snapshot'], promptOverheadChars: 240, packetChars: 900, estimatedTokens: 225, memoryFactsUsed: 0, semanticMemoriesUsed: 0, l2TurnsUsed: 0 },
      disclaimer: 'Probabilistic observation only.',
    });

    await workerHandling;
    assert.equal(bridge.toolCallInFlight, false);
    assert.ok(sent.some((m) => m.type === 'agent_progress_clear'));
    assert.equal(toolResponses.length, 1);
    const resp = toolResponses[0].functionResponses[0];
    assert.equal(resp.scheduling, FunctionResponseScheduling.WHEN_IDLE);
    assert.match(resp.response.spokenReply, /Based on live market observations/);
  });

  it('strips premature completion claims while a swap worker is in flight and sends pending_device_zk status', async () => {
    assert.equal(
      stripPrematureCompletionClaims(
        "Sure thing, I'm initiating that swap for you now. Just a moment while that goes through. Okay, that swap is complete. You've successfully swapped 5 SUI for USDC."
      ),
      "Sure thing, I'm initiating that swap for you now. Just a moment while that goes through."
    );
    assert.equal(stripPrematureCompletionClaims('The swap is fully complete now.'), '');
    assert.equal(
      stripPrematureCompletionClaims(
        "I've passed that to our Market Analyst Agent to scan Sui liquidity right now."
      ),
      "I've passed that to our Market Analyst Agent to scan Sui liquidity right now."
    );

    const { socket, sent } = createMockClientSocket();
    const { session, toolResponses } = createMockGeminiSession();

    let resolveSwapTurn!: (val: any) => void;
    const swapTurnPromise = new Promise<any>((res) => {
      resolveSwapTurn = res;
    });

    const bridge = new LiveVoiceSessionBridge(
      TEST_USER,
      socket,
      {
        async runAgentTurn() {
          return swapTurnPromise;
        },
      },
      'sess-zk-swap-1'
    );
    bridge.attachGeminiSession(session, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Aoede');

    // Start non-blocking DeepBook swap worker
    const workerHandling = bridge.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          {
            id: 'fc-swap-1',
            name: 'execute_iwallet_action',
            args: { request: 'Swap 5 SUI for USDC' },
          },
        ],
      },
    } as unknown as LiveServerMessage);

    // Gemini Live prematurely claims swap completion before tool returns
    await bridge.handleGeminiServerMessage({
      serverContent: {
        outputTranscription: {
          text: "Sure thing, I'm initiating that swap for you now. Okay, that swap is complete. You've successfully swapped 5 SUI for USDC.",
        },
        turnComplete: true,
      },
    } as unknown as LiveServerMessage);

    const emittedFinal = sent.find((m) => m.type === 'output_transcript' && m.final === true);
    assert.equal(emittedFinal?.text, "Sure thing, I'm initiating that swap for you now.");

    // Worker finishes preparation and returns REQUIRES_CLIENT_ZK_PROOF (no digest yet)
    resolveSwapTurn({
      reply: 'The swap is fully complete now.',
      steps: [{ tool: 'swap_on_deepbook', args: { amount: 5 }, result: '{"status":"REQUIRES_CLIENT_ZK_PROOF"}' }],
      receipts: [],
      pendingZkIntents: [
        {
          intentId: 'intent-swap-1',
          action: 'deepbook_swap',
          amountHuman: '5',
          asset: 'SUI',
        },
      ],
    });

    await workerHandling;
    assert.equal(toolResponses.length, 1);
    const fnResp = toolResponses[0].functionResponses[0]?.response;
    assert.equal(fnResp.status, 'pending_device_zk');
    assert.equal(fnResp.completedOnChain, false);
    assert.doesNotMatch(String(fnResp.spokenReply || ''), /\bcomplete\b/i);
    assert.match(String(fnResp.spokenReply || ''), /ZK proof|submitting/i);
  });

  it('gates audio_chunk during client playback_state speaking=true and filters self-echo transcripts without blocking real user follow-ups', async () => {
    const aiReply = 'You currently hold 12.5 SUI and 40 USDC in your iWallet.';

    // Direct helper checks: catch verbatim & ASR-drifted AI echoes
    assert.equal(
      isLikelySelfEchoTranscript('currently hold 12.5 SUI and 40 USDC', [aiReply]),
      true
    );
    assert.equal(
      isLikelySelfEchoTranscript('you currently hold 12 5 sui and 40 usdc in your wallet', [aiReply]),
      true
    );
    // Preserve short confirmations and legitimate user follow-ups
    assert.equal(isLikelySelfEchoTranscript('yes', [aiReply]), false);
    assert.equal(isLikelySelfEchoTranscript('no stop', [aiReply]), false);
    assert.equal(
      isLikelySelfEchoTranscript('Send 5 USDC from my iWallet to David', [aiReply]),
      false
    );
    assert.equal(
      isLikelySelfEchoTranscript('Swap 10 SUI for USDC in my iWallet', [aiReply]),
      false
    );
    // Order-preserving LCS ensures paraphrased AI confirmations never trigger false positives
    assert.equal(
      isLikelySelfEchoTranscript('My brother is @david', [
        "Got it, I'll remember David is your brother!",
      ]),
      false
    );

    const { socket, sent } = createMockClientSocket();
    const { session, realtimeInputs } = createMockGeminiSession();
    const ingested: Array<{ u: string; a: string }> = [];

    const bridge = new LiveVoiceSessionBridge(TEST_USER, socket, {
      async runAgentTurn() {
        throw new Error('unexpected tool call');
      },
      ingestLiveVoiceTurn(_user, u, a) {
        ingested.push({ u, a });
      },
    });
    bridge.attachGeminiSession(session, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Aoede');

    // Before playback starts, mic PCM forwards normally
    bridge.handleClientMessage(JSON.stringify({ type: 'audio_chunk', data: 'BEFORE==' }));
    assert.equal(realtimeInputs.length, 1);

    // Client signals speakers are actively playing AI speech -> drop in-flight mic PCM
    bridge.handleClientMessage(JSON.stringify({ type: 'playback_state', speaking: true }));
    bridge.handleClientMessage(JSON.stringify({ type: 'audio_chunk', data: 'DURING_ECHO==' }));
    assert.equal(realtimeInputs.length, 1);

    // AI speaks output while a genuine delayed user prompt arrives -> must NOT be dropped
    await bridge.handleGeminiServerMessage({
      serverContent: {
        inputTranscription: { text: 'Tell me about my wallet setup' },
        outputTranscription: { text: aiReply },
        modelTurn: {
          parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'OUTPCM==' } }],
        },
        turnComplete: true,
      },
    } as unknown as LiveServerMessage);

    assert.ok(
      sent.some((m) => m.type === 'input_transcript' && m.final === true && m.text === 'Tell me about my wallet setup')
    );
    assert.equal(ingested.length, 1);

    // Now simulate residual AI voice leaking into interim + chunked inputTranscription
    const beforeEchoCount = sent.length;
    await bridge.handleGeminiServerMessage({
      serverContent: {
        interimInputTranscription: { text: 'currently hold 12.5 SUI and 40 USDC' },
      },
    } as unknown as LiveServerMessage);
    assert.equal(
      sent.slice(beforeEchoCount).filter((m) => m.type === 'input_transcript' && m.text).length,
      0
    );

    // Chunked echo builds up past 3 words -> partial prefix gets cleared and is never finalized or ingested
    await bridge.handleGeminiServerMessage({
      serverContent: {
        inputTranscription: { text: 'You currently' },
      },
    } as unknown as LiveServerMessage);
    await bridge.handleGeminiServerMessage({
      serverContent: {
        inputTranscription: { text: 'hold 12.5 SUI and 40 USDC in your wallet' },
        turnComplete: true,
      },
    } as unknown as LiveServerMessage);

    assert.equal(
      sent
        .slice(beforeEchoCount)
        .filter((m) => m.type === 'input_transcript' && m.final === true).length,
      0
    );
    assert.equal(ingested.length, 1);

    // Client signals playback + reverb cooldown ended -> mic PCM forwarding resumes immediately
    bridge.handleClientMessage(JSON.stringify({ type: 'playback_state', speaking: false }));
    bridge.handleClientMessage(JSON.stringify({ type: 'audio_chunk', data: 'AFTER==' }));
    assert.equal(realtimeInputs.length, 2);
  });

  it('preserves in-flight worker turn_artifacts across mobile lock disconnect and replays them on reconnect with strict tenant isolation', async () => {
    const recoveryStore = new LiveVoiceRecoveryStore(60_000);
    const { socket: sock1 } = createMockClientSocket();
    const { session: gem1 } = createMockGeminiSession();
    const ingested: Array<{ u: string; a: string }> = [];

    let resolveWorker!: (val: any) => void;
    const workerPromise = new Promise<any>((res) => {
      resolveWorker = res;
    });

    const bridge1 = new LiveVoiceSessionBridge(
      TEST_USER,
      sock1,
      {
        async runAgentTurn() {
          return workerPromise;
        },
        ingestLiveVoiceTurn(_user, u, a) {
          ingested.push({ u, a });
        },
      },
      'mobile-tab-1',
      undefined,
      recoveryStore
    );
    bridge1.attachGeminiSession(gem1, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Aoede');

    // Start an async wallet action worker
    const turnHandling = bridge1.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          {
            id: 'fc-lock-1',
            name: 'execute_iwallet_action',
            args: { request: 'Send 5 USDC to @david' },
          },
        ],
      },
    } as unknown as LiveServerMessage);

    // User manually locks phone mid-worker -> client signals backgrounded & WS closes
    bridge1.handleClientMessage(JSON.stringify({ type: 'client_backgrounded' }));
    bridge1.close();

    // Specialist worker finishes while phone is locked
    resolveWorker({
      reply: 'Ready to send 5 USDC to @david. Say yes to confirm.',
      steps: [{ tool: 'send_asset', args: { amount: 5 }, result: '{"requiresConfirmation":true}' }],
      receipts: [],
      pendingConfirmation: {
        domain: 'transfer',
        summary: 'Send 5 USDC to @david',
      },
      pendingZkIntents: [],
    });
    await turnHandling;

    // Persisted to cross-device history even while socket was closed
    assert.equal(ingested.length, 1);
    assert.equal(ingested[0]?.u, 'Send 5 USDC to @david');

    // Strict tenant isolation: another principal MUST NOT consume TEST_USER's snapshot
    const otherUser: AuthUser = {
      ...TEST_USER,
      gmail: 'other@example.com',
      sub: 'sub-999',
      address: '0x9999999999999999999999999999999999999999999999999999999999999999',
    };
    assert.equal(recoveryStore.consumeSnapshot(otherUser, 'mobile-tab-1'), null);

    // Phone unlocks and reconnects with same user + sessionId
    const recovered = recoveryStore.consumeSnapshot(TEST_USER, 'mobile-tab-1');
    assert.ok(recovered, 'Expected recovery snapshot for same user + sessionId');
    assert.equal(recovered.missedArtifacts.length, 1);
    assert.equal(recovered.missedArtifacts[0]?.reply, 'Ready to send 5 USDC to @david. Say yes to confirm.');
    assert.equal((recovered.pendingConfirmation as any)?.domain, 'transfer');

    // Consuming is one-shot so subsequent reconnects never duplicate artifacts
    assert.equal(recoveryStore.consumeSnapshot(TEST_USER, 'mobile-tab-1'), null);

    const { socket: sock2, sent: sent2 } = createMockClientSocket();
    const { session: gem2, clientContents: seeded2 } = createMockGeminiSession();
    const bridge2 = new LiveVoiceSessionBridge(
      TEST_USER,
      sock2,
      {
        async runAgentTurn() {
          throw new Error('unexpected');
        },
      },
      'mobile-tab-1',
      undefined,
      recoveryStore
    );
    bridge2.hydrateFromRecoverySnapshot(recovered);
    bridge2.attachGeminiSession(gem2, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Aoede');

    // Gemini Live gets seeded with recovered conversation turn AND browser receives session_resumed replay
    assert.ok(seeded2.length > 0);
    const resumedMsg = sent2.find((m) => m.type === 'session_resumed');
    assert.ok(resumedMsg, 'Expected session_resumed replay frame');
    assert.equal(resumedMsg.missedArtifacts.length, 1);
    assert.equal(resumedMsg.missedArtifacts[0].userText, 'Send 5 USDC to @david');

    // TTL pruning drops expired snapshots cleanly
    const shortStore = new LiveVoiceRecoveryStore(1000);
    shortStore.saveSnapshot(
      TEST_USER,
      'mobile-tab-exp',
      {
        conversationHistory: [],
        sharedMemory: bridge2.currentSharedMemory,
        pendingConfirmation: null,
        activeHistoryContext: null,
      },
      { type: 'turn_artifacts', reply: 'expired' },
      10_000
    );
    assert.equal(shortStore.consumeSnapshot(TEST_USER, 'mobile-tab-exp', 12_000), null);
  });

  it('neutralizes historical balance quotes in seed turns and auto-recovers unverified voice balance replies via live chain tool', async () => {
    // 1. Seed turns neutralize historical balance snapshots so Gemini Live cannot echo stale numbers
    const seeded = buildGeminiLiveSeedTurns([
      { role: 'user', content: 'What is my balance?' },
      { role: 'assistant', content: 'You currently have 15.00 SUI and 0.00 USDC.' },
      { role: 'user', content: 'Send 1 SUI to @david' },
      { role: 'assistant', content: 'Sent 1.00 SUI to david.iwallet.sui.' },
    ]);
    assert.equal(seeded.length, 4);
    assert.equal(seeded[1]?.parts[0]?.text.includes('15.00'), false);
    assert.match(seeded[1]?.parts[0]?.text || '', /historical balance snapshot/i);
    // Actual transaction confirmation turns remain intact
    assert.match(seeded[3]?.parts[0]?.text || '', /Sent 1\.00 SUI/);

    assert.equal(isUnverifiedBalanceVoiceTurn('What is my balance?', 'You currently have 15.00 SUI.'), true);
    assert.equal(isUnverifiedBalanceVoiceTurn('Remember @david is my brother', 'Saved!'), false);

    // 2. When Gemini Live answers a balance question WITHOUT calling execute_iwallet_action,
    // LiveVoiceSessionBridge refuses to persist stale text and immediately fetches live chain balances
    const { socket, sent } = createMockClientSocket();
    const { session, clientContents } = createMockGeminiSession();
    const ingested: Array<{ u: string; a: string }> = [];
    let liveToolCalls = 0;

    const bridge = new LiveVoiceSessionBridge(TEST_USER, socket, {
      async runAgentTurn(req) {
        liveToolCalls += 1;
        assert.equal(req, 'What is my balance?');
        return {
          reply: 'You currently have 12.39675 SUI, 0.00 USDC, 4.473872 DBUSDC, and 250,000.00 PEPE.',
          steps: [
            {
              tool: 'get_agent_wallet_assets',
              args: {},
              result: JSON.stringify({
                hasIWallet: true,
                sui: { formattedBalance: '12.39675 SUI' },
                usdc: { formattedBalance: '0.00 USDC' },
                tokens: [
                  { symbol: 'DBUSDC', balanceRaw: '4473872', balanceFormatted: '4.473872 DBUSDC' },
                  { symbol: 'PEPE', balanceRaw: '250000000000000', balanceFormatted: '250,000.00 PEPE' },
                ],
              }),
            },
          ],
          receipts: [],
          policyId: '',
        };
      },
      ingestLiveVoiceTurn(_user, u, a) {
        ingested.push({ u, a });
      },
    });
    bridge.attachGeminiSession(session, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Charon');

    await bridge.handleGeminiServerMessage({
      serverContent: {
        inputTranscription: { text: 'What is my balance?' },
        outputTranscription: { text: 'You currently have 15.00 SUI and 0.00 USDC.' },
        turnComplete: true,
      },
    } as unknown as LiveServerMessage);

    assert.equal(liveToolCalls, 1, 'Expected automatic live on-chain balance recovery');
    // Stale 15.00 SUI reply must NEVER be persisted to memory/DB!
    assert.equal(
      ingested.some((t) => t.a.includes('15.00')),
      false,
      'Stale unverified balance text must not be persisted'
    );
    const artifact = sent.find((m) => m.type === 'turn_artifacts');
    assert.ok(artifact, 'Expected authoritative live turn_artifacts pushed to browser');
    assert.match(artifact.reply, /12\.39675 SUI/);
    assert.match(artifact.reply, /4\.473872 DBUSDC/);
    assert.match(artifact.reply, /250,000\.00 PEPE/);
    assert.equal(clientContents.length, 1);
    assert.match(clientContents[0].turns[0].parts[0].text, /12\.39675 SUI/);
    assert.match(clientContents[0].turns[0].parts[0].text, /4\.473872 DBUSDC/);
    assert.match(clientContents[0].turns[0].parts[0].text, /250,000\.00 PEPE/);
    assert.match(clientContents[0].turns[0].parts[0].text, /Do NOT call execute_iwallet_action/i);
  });

  it('coalesces overlapping turnComplete recovery + toolCall and duplicate balance toolCalls into a single worker run and single turn_artifacts bubble', async () => {
    assert.deepEqual(buildWorkerIntentKey('wallet', 'What is my live balance?'), {
      key: 'wallet:live_balance',
      isReadOnlyCacheable: true,
    });
    assert.deepEqual(buildWorkerIntentKey('wallet', 'check my current balances'), {
      key: 'wallet:live_balance',
      isReadOnlyCacheable: true,
    });
    assert.equal(buildWorkerIntentKey('wallet', 'send 1 SUI to @david').isReadOnlyCacheable, false);

    // Scenario A: turnComplete (unverified balance recovery) fires at t=0, followed 25ms later by
    // Gemini Live's async toolCall execute_iwallet_action for the same balance check
    const { socket, sent } = createMockClientSocket();
    const { session, toolResponses, clientContents } = createMockGeminiSession();
    let runCount = 0;
    let resolveBalance!: (val: any) => void;

    const bridge = new LiveVoiceSessionBridge(TEST_USER, socket, {
      async runAgentTurn() {
        runCount += 1;
        return new Promise((resolve) => {
          resolveBalance = resolve;
        });
      },
    });
    bridge.attachGeminiSession(session, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Charon');

    const recoveryPromise = bridge.handleGeminiServerMessage({
      serverContent: {
        inputTranscription: { text: 'What is my balance?' },
        outputTranscription: { text: 'Let me check.' },
        turnComplete: true,
      },
    } as unknown as LiveServerMessage);

    // Overlapping toolCall arrives while recovery run is still in flight
    const overlappingToolCallPromise = bridge.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          {
            id: 'fc-overlap-1',
            name: 'execute_iwallet_action',
            args: { request: 'check my live balances' },
          },
        ],
      },
    } as unknown as LiveServerMessage);

    // Duplicate replay of the exact same fc.id must be ignored completely
    await bridge.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          {
            id: 'fc-overlap-1',
            name: 'execute_iwallet_action',
            args: { request: 'check my live balances' },
          },
        ],
      },
    } as unknown as LiveServerMessage);

    assert.equal(runCount, 1, 'Overlapping recovery + toolCall must coalesce into exactly 1 worker run');

    resolveBalance({
      reply: 'You currently have 12.39675 SUI, 0.00 USDC, and 4.473872 DBUSDC.',
      steps: [{ tool: 'get_agent_wallet_assets', args: {}, result: '{}' }],
      receipts: [],
      policyId: '',
    });

    await Promise.all([recoveryPromise, overlappingToolCallPromise]);

    const artifacts = sent.filter((m) => m.type === 'turn_artifacts');
    assert.equal(artifacts.length, 1, 'Expected exactly ONE turn_artifacts bubble sent to UI');
    assert.ok(typeof artifacts[0]?.artifactId === 'string' && artifacts[0].artifactId.startsWith('art_'));
    assert.equal(bridge.currentSharedMemory.version, 2, 'Memory must advance cleanly once (v1 -> v2)');
    assert.equal(clientContents.length, 1);
    // Gemini MUST still receive a valid sendToolResponse for fc-overlap-1 (no 1008 protocol hang)
    assert.equal(toolResponses.length, 1);
    assert.equal(toolResponses[0].functionResponses[0].id, 'fc-overlap-1');
    assert.equal(toolResponses[0].functionResponses[0].response.deduplicated, true);
    assert.match(toolResponses[0].functionResponses[0].response.spokenReply, /12\.39675 SUI/);

    // Scenario B: Re-entrant balance toolCall immediately after completion (within 8s cooldown)
    // is served from read-only cache without re-running agent or emitting a second bubble
    await bridge.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          {
            id: 'fc-reentrant-2',
            name: 'execute_iwallet_action',
            args: { request: 'get current wallet balances' },
          },
        ],
      },
    } as unknown as LiveServerMessage);

    assert.equal(runCount, 1, 'Re-entrant balance call within cooldown must reuse cached live result');
    assert.equal(sent.filter((m) => m.type === 'turn_artifacts').length, 1);
    assert.equal(toolResponses.length, 2);
    assert.equal(toolResponses[1].functionResponses[0].id, 'fc-reentrant-2');
    assert.equal(toolResponses[1].functionResponses[0].response.deduplicated, true);
  });

  it('lets the live browser own a tool turn (zero server writes) and persists once with stable ids only when the socket is closed', async () => {
    const turnReply = {
      reply: 'You currently have 12.39675 SUI, 0.00 USDC, and 4.473872 DBUSDC.',
      steps: [{ tool: 'get_agent_wallet_assets', args: {}, result: '{}' }],
      receipts: [],
      policyId: '',
    };

    // Case 1: client socket stays open -> browser is the single writer
    {
      const { socket, sent } = createMockClientSocket();
      const { session } = createMockGeminiSession();
      const seenOpts: any[] = [];
      const ingested: any[] = [];
      const bridge = new LiveVoiceSessionBridge(TEST_USER, socket, {
        async runAgentTurn(_msg: string, _tts: boolean, opts: any) {
          seenOpts.push(opts);
          return turnReply as any;
        },
        ingestLiveVoiceTurn(...args: any[]) {
          ingested.push(args);
        },
      } as any);
      bridge.attachGeminiSession(session, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Charon');
      await bridge.handleGeminiServerMessage({
        toolCall: {
          functionCalls: [{ id: 'fc-own-1', name: 'execute_iwallet_action', args: { request: 'check my balance' } }],
        },
      } as unknown as LiveServerMessage);

      const artifact = sent.find((m) => m.type === 'turn_artifacts');
      assert.ok(artifact?.artifactId);
      assert.equal(seenOpts[0]?.persistence, 'client-owned');
      assert.equal(seenOpts[0]?.turnId, artifact!.artifactId, 'server turn id must equal the artifact id the browser stamps on its bubbles');
      assert.equal(ingested.length, 0, 'open socket => server must not persist a second copy');
    }

    // Case 2: client socket is gone when the worker finishes -> server persists exactly once with stable ids
    {
      const { socket } = createMockClientSocket();
      const { session } = createMockGeminiSession();
      const ingested: any[] = [];
      const bridge = new LiveVoiceSessionBridge(TEST_USER, socket, {
        async runAgentTurn() {
          (socket as { readyState: number }).readyState = 3; // phone locked / tab closed mid-turn
          return turnReply as any;
        },
        ingestLiveVoiceTurn(...args: any[]) {
          ingested.push(args);
        },
      } as any);
      bridge.attachGeminiSession(session, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Charon');
      await bridge.handleGeminiServerMessage({
        toolCall: {
          functionCalls: [{ id: 'fc-own-2', name: 'execute_iwallet_action', args: { request: 'check my balance' } }],
        },
      } as unknown as LiveServerMessage);

      assert.equal(ingested.length, 1, 'closed socket => exactly one server-side persist');
      assert.match(String(ingested[0][4]?.turnId || ''), /^art_/);
    }
  });

  it('commits interim-only user transcripts on turnComplete and emits user bubble before toolCall without duplicates', async () => {
    // 1. interimInputTranscription without inputTranscription -> emits final user bubble on turnComplete
    {
      const { socket, sent } = createMockClientSocket();
      const { session } = createMockGeminiSession();
      const bridge = new LiveVoiceSessionBridge(TEST_USER, socket, {
        async runAgentTurn() {
          return { reply: 'ok', steps: [], receipts: [], policyId: '' };
        },
      } as any);
      bridge.attachGeminiSession(session, 'gemini-live', 'Charon');

      await bridge.handleGeminiServerMessage({
        serverContent: {
          interimInputTranscription: { text: 'Hello how are you doing' },
        },
      } as unknown as LiveServerMessage);
      await bridge.handleGeminiServerMessage({
        serverContent: {
          outputTranscription: { text: 'Doing well!' },
          turnComplete: true,
        },
      } as unknown as LiveServerMessage);

      const finalInputs = sent.filter((m) => m.type === 'input_transcript' && m.final === true);
      assert.equal(finalInputs.length, 1);
      assert.equal(finalInputs[0]?.text, 'Hello how are you doing');
    }

    // 2. toolCall fires before inputTranscription -> emits user bubble once from requestText, deduplicates late inputTranscription
    {
      const { socket, sent } = createMockClientSocket();
      const { session } = createMockGeminiSession();
      const bridge = new LiveVoiceSessionBridge(TEST_USER, socket, {
        async runAgentTurn() {
          return { reply: 'You have 12 SUI.', steps: [], receipts: [], policyId: '' };
        },
      } as any);
      bridge.attachGeminiSession(session, 'gemini-live', 'Charon');

      await bridge.handleGeminiServerMessage({
        toolCall: {
          functionCalls: [
            { id: 'fc-ut-1', name: 'execute_iwallet_action', args: { request: 'check my balance' } },
          ],
        },
      } as unknown as LiveServerMessage);

      // Late inputTranscription arrives right after with the same text
      await bridge.handleGeminiServerMessage({
        serverContent: {
          inputTranscription: { text: 'check my balance' },
          turnComplete: true,
        },
      } as unknown as LiveServerMessage);

      const finalInputs = sent.filter((m) => m.type === 'input_transcript' && m.final === true);
      assert.equal(finalInputs.length, 1, 'Late matching inputTranscription must not duplicate user bubble');
      assert.equal(finalInputs[0]?.text, 'check my balance');
    }
  });

  it('forwards audio_chunk & audio_stream_end during non-blocking workers, honors barge_in, toolCallCancellation, supersede, and classifyInterjection', async () => {
    // classifyInterjection table
    assert.equal(classifyInterjection('no'), 'cancel');
    assert.equal(classifyInterjection('wait a second'), 'cancel');
    assert.equal(classifyInterjection('actually make it one'), 'cancel');
    assert.equal(classifyInterjection('stop'), 'cancel');
    assert.equal(classifyInterjection('yes go ahead'), 'confirm');
    assert.equal(classifyInterjection('go ahead'), 'confirm');
    assert.equal(classifyInterjection("what's my balance"), 'other');

    // Non-blocking worker allows mic audio + audio_stream_end + barge_in overrides playback_state
    const { socket, sent } = createMockClientSocket();
    const { session, realtimeInputs, toolResponses } = createMockGeminiSession();

    const capturedSignals: Array<{ req: string; signal?: AbortSignal }> = [];
    const executedSubmissions: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r;
    });

    const mockAgent = {
      async runTurn(_ctx: any, userInput: string, opts: any) {
        capturedSignals.push({ req: userInput, signal: opts?.signal });
        if (userInput.includes('2 SUI')) {
          await new Promise<void>((resolve, reject) => {
            opts?.signal?.addEventListener('abort', () => {
              const err = new Error('cancelled');
              err.name = 'AbortError';
              reject(err);
            });
            void firstGate.then(resolve);
          });
        }
        if (opts?.signal?.aborted) {
          const err = new Error('cancelled');
          err.name = 'AbortError';
          throw err;
        }
        executedSubmissions.push(userInput);
        return { reply: `Done: ${userInput}`, steps: [], receipts: [], policyId: '' };
      },
      async runAgentTurn() {
        return { reply: 'ok', steps: [], receipts: [], policyId: '' };
      },
    };

    const bridge = new LiveVoiceSessionBridge(TEST_USER, socket, mockAgent as any);
    bridge.setNonBlockingToolsEnabled(true);
    bridge.setCancelWindowMs(0);
    bridge.attachGeminiSession(session, 'gemini-live', 'Charon');

    // Start first mutating worker ("send 2 SUI to @david")
    const firstPromise = bridge.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          { id: 'fc-send-2', name: 'execute_iwallet_action', args: { request: 'send 2 SUI to @david' } },
        ],
      },
    } as unknown as LiveServerMessage);

    await new Promise((r) => setTimeout(r, 10));

    // Under NON_BLOCKING, audio_chunk & audio_stream_end MUST flow while worker runs!
    bridge.handleClientMessage(JSON.stringify({ type: 'audio_chunk', data: 'NB1=' }));
    bridge.handleClientMessage(JSON.stringify({ type: 'audio_stream_end' }));
    assert.equal(realtimeInputs.length, 2);
    assert.equal(realtimeInputs[1]?.audioStreamEnd, true);

    // playback_state=true gates audio until barge_in opens it immediately
    bridge.handleClientMessage(JSON.stringify({ type: 'playback_state', speaking: true }));
    bridge.handleClientMessage(JSON.stringify({ type: 'audio_chunk', data: 'BLOCKED=' }));
    assert.equal(realtimeInputs.length, 2);

    bridge.handleClientMessage(JSON.stringify({ type: 'barge_in' }));
    bridge.handleClientMessage(JSON.stringify({ type: 'audio_chunk', data: 'BARGE1=' }));
    assert.equal(realtimeInputs.length, 3);

    // Supersede: new mutating call ("send 1 SUI to @david") aborts the in-flight 2 SUI send!
    const secondPromise = bridge.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          { id: 'fc-send-1', name: 'execute_iwallet_action', args: { request: 'send 1 SUI to @david' } },
        ],
      },
    } as unknown as LiveServerMessage);

    await Promise.all([firstPromise, secondPromise]);
    releaseFirst();

    assert.equal(capturedSignals[0]?.signal?.aborted, true, 'First mutating send must be aborted on supersede');
    assert.deepEqual(executedSubmissions, ['send 1 SUI to @david']);
    assert.ok(sent.some((m) => m.type === 'turn_cancelled'));
    assert.equal(
      toolResponses.some((r) => r.functionResponses?.some((f: any) => f.id === 'fc-send-2')),
      false,
      'Cancelled toolCall must not emit sendToolResponse'
    );
    assert.equal(
      toolResponses.some((r) => r.functionResponses?.some((f: any) => f.id === 'fc-send-1')),
      true
    );

    // toolCallCancellation aborts a pending call cleanly
    const { socket: sock2, sent: sent2 } = createMockClientSocket();
    const { session: sess2, toolResponses: resps2 } = createMockGeminiSession();
    const pendingMockAgent = {
      async runTurn(_ctx: any, _userInput: string, opts: any) {
        return new Promise((_resolve, reject) => {
          opts?.signal?.addEventListener('abort', () => {
            const err = new Error('cancelled');
            err.name = 'AbortError';
            reject(err);
          });
        });
      },
      async runAgentTurn() {
        return { reply: 'ok', steps: [], receipts: [], policyId: '' };
      },
    };
    const bridge2 = new LiveVoiceSessionBridge(TEST_USER, sock2, pendingMockAgent as any);
    bridge2.attachGeminiSession(sess2, 'gemini-live', 'Charon');

    const pCancel = bridge2.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          { id: 'fc-tcc-1', name: 'execute_iwallet_action', args: { request: 'send 2 SUI to @david' } },
        ],
      },
    } as unknown as LiveServerMessage);
    await new Promise((r) => setTimeout(r, 10));
    await bridge2.handleGeminiServerMessage({
      toolCallCancellation: { ids: ['fc-tcc-1'] },
    } as unknown as LiveServerMessage);
    await pCancel;

    assert.ok(sent2.some((m) => m.type === 'turn_cancelled' && m.reason === 'user_interrupt'));
    assert.equal(sent2.some((m) => m.type === 'turn_artifacts'), false);
    assert.equal(resps2.length, 0);
  });

  it('enforces 3s voice cancel window in AgentService (stop aborts, yes releases early, autonomous sends use window)', async () => {
    const { AgentService, TurnCancelledError, willExecuteWithoutPreview } = await import(
      '../agent/agent.service.js'
    );
    const { createExecutionContext } = await import('../auth/user-context.js');

    assert.equal(willExecuteWithoutPreview('send_asset', { recipientAddress: '@david', amount: 1 }), true);
    assert.equal(willExecuteWithoutPreview('swap_on_deepbook', { fromAsset: 'SUI', toAsset: 'USDC', amount: 1 }), true);
    assert.equal(
      willExecuteWithoutPreview('send_asset', {
        recipientAddress: '0x8ccf6fecdb03b838efb46d586940f426ad974d82a5e84a357a79bea4f04c1c1b',
        amount: 1,
      }),
      true
    );
    assert.equal(willExecuteWithoutPreview('send_asset', { recipientAddress: 'alice.sui', amount: 1 }), true);
    assert.equal(willExecuteWithoutPreview('get_agent_wallet_assets', {}), false);

    let mcpCalls = 0;
    const fakeMcp = {
      getOpenAITools: () => [
        {
          type: 'function' as const,
          function: { name: 'send_asset', description: 'send', parameters: { type: 'object', properties: {} } },
        },
      ],
      withExecutionContext: async (ctx: any, fn: any) =>
        fn({
          ...ctx,
          mcpClient: {
            callTool: async () => {
              mcpCalls += 1;
              return { rawText: JSON.stringify({ status: 'success', digest: 'D1' }), isError: false };
            },
          },
        }),
    };

    const service = new AgentService(fakeMcp as any);
    let round = 0;
    (service as any).openai = {
      chat: {
        completions: {
          create: async () => {
            round += 1;
            if (round % 2 === 1) {
              return {
                choices: [
                  {
                    message: {
                      role: 'assistant',
                      content: null,
                      tool_calls: [
                        {
                          id: `tc-${round}`,
                          type: 'function',
                          function: {
                            name: 'send_asset',
                            arguments: JSON.stringify({ recipientAddress: '@david', amount: 1, asset: 'SUI' }),
                          },
                        },
                      ],
                    },
                  },
                ],
              };
            }
            return { choices: [{ message: { role: 'assistant', content: 'Sent 1 SUI to @david.' } }] };
          },
        },
      },
    };

    // 1. Abort during cancel window -> throws TurnCancelledError, MCP NEVER called
    const abortCtrl = new AbortController();
    const progressEvents: any[] = [];
    const ctx1 = createExecutionContext({ user: TEST_USER, sessionId: 'sess-cw-1' });
    await assert.rejects(
      () =>
        service.runTurn(ctx1, 'Send 1 SUI to @david', {
          signal: abortCtrl.signal,
          cancelWindow: { ms: 2000 },
          onProgress: (ev) => {
            progressEvents.push(ev);
            if (ev.cancellable) {
              setTimeout(() => abortCtrl.abort(), 5);
            }
          },
          persistence: 'client-owned',
        }),
      (err: unknown) => err instanceof TurnCancelledError
    );
    assert.equal(mcpCalls, 0);
    assert.ok(progressEvents.some((e) => e.cancellable === true));

    // 2. Early release via releaseSignal ("yes") -> executes immediately without waiting 2000ms
    round = 0;
    const releaseCtrl = new AbortController();
    let windowEnteredAt = 0;
    const ctx2 = createExecutionContext({ user: TEST_USER, sessionId: 'sess-cw-2' });
    const res = await service.runTurn(ctx2, 'Send 1 SUI to @david', {
      cancelWindow: { ms: 2000, releaseSignal: releaseCtrl.signal },
      onProgress: (ev) => {
        if (ev.cancellable) {
          windowEnteredAt = Date.now();
          setTimeout(() => releaseCtrl.abort(), 10);
        }
      },
      persistence: 'client-owned',
    });
    assert.ok(windowEnteredAt > 0, 'Expected cancel window progress event');
    assert.ok(Date.now() - windowEnteredAt < 1000, 'releaseSignal must release cancel window early');
    assert.equal(mcpCalls, 1);
    assert.match(res.reply, /Sent 1 SUI/);
  });

  it('builds low-latency Gemini Live connect config (thinkingBudget=0, silence=450ms) and keeps tool declarations & friendly statuses free of "agent" wording', () => {
    const primaryCfg = buildGeminiLiveConnectConfig({
      speechLang: 'en-US',
      voiceName: 'Aoede',
      systemInstruction: 'Test system prompt',
      customVocabulary: ['iWallet', 'SUI'],
      affective: true,
      withTranscriptionHints: true,
      nonBlocking: true,
      tunedVad: true,
      lowLatencyThinking: true,
      includeOrchestratorTools: true,
    });
    assert.deepEqual(primaryCfg.thinkingConfig, { thinkingBudget: 0 });
    assert.equal(primaryCfg.realtimeInputConfig.automaticActivityDetection.silenceDurationMs, 450);
    assert.equal(
      primaryCfg.realtimeInputConfig.automaticActivityDetection.startOfSpeechSensitivity,
      'START_SENSITIVITY_HIGH'
    );
    assert.equal(
      primaryCfg.realtimeInputConfig.automaticActivityDetection.endOfSpeechSensitivity,
      'END_SENSITIVITY_HIGH'
    );

    // Ensure sync_text_turn updates history without injecting mid-session sendClientContent(turnComplete:false)
    // which stalls Gemini 2.5 Native Audio VAD after text-chat turns.
    const { socket: syncSock } = createMockClientSocket();
    const { session: syncSession, clientContents: syncClientContents } = createMockGeminiSession();
    const syncBridge = new LiveVoiceSessionBridge(TEST_USER, syncSock, {
      async runAgentTurn() {
        return { reply: 'ok', steps: [], receipts: [], policyId: '' };
      },
    });
    syncBridge.attachGeminiSession(syncSession, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Aoede');
    syncBridge.handleClientMessage(
      JSON.stringify({
        type: 'sync_text_turn',
        userText: 'what is my balance?',
        agentReply: 'You currently have 2.00 SUI and 0.00 USDC.',
      })
    );
    assert.equal(
      syncClientContents.length,
      0,
      'sync_text_turn must NOT send mid-session sendClientContent(turnComplete:false) into Gemini Live audio stream'
    );
    syncBridge.close();

    const fallbackCfg = buildGeminiLiveConnectConfig({
      speechLang: 'en-US',
      voiceName: 'Aoede',
      systemInstruction: 'Test system prompt',
      customVocabulary: [],
      affective: false,
      withTranscriptionHints: false,
      nonBlocking: true,
      tunedVad: false,
      lowLatencyThinking: false,
      includeOrchestratorTools: true,
    });
    assert.equal('thinkingConfig' in fallbackCfg, false);
    assert.equal(fallbackCfg.realtimeInputConfig.automaticActivityDetection.silenceDurationMs, 600);

    const decls = buildLiveVoiceFunctionDeclarations({
      nonBlocking: true,
      includeOrchestratorTools: true,
    });
    for (const d of decls) {
      assert.doesNotMatch(
        String(d.description || ''),
        /\b(?:agent|orchestrator|specialist|worker)\b/i,
        `Tool description "${d.name}" must not expose internal agent terminology`
      );
    }

    const balStatus = buildFriendlyWorkerStatus([
      { id: '1', name: 'execute_iwallet_action', args: { request: "What's my current balance?" } },
    ]);
    assert.match(balStatus, /^I'm checking your live Sui vault balances/i);
    assert.doesNotMatch(balStatus, /\b(?:agent|orchestrator|specialist|worker|OpenAI|MCP)\b/i);
  });

  it('speculatively pre-fetches pure live balance during inputTranscription for near-zero tool wait and invalidates on mutations', async () => {
    const { socket, sent } = createMockClientSocket();
    const { session, toolResponses } = createMockGeminiSession();
    let fastBalanceCalls = 0;
    let legacyCalls = 0;

    const bridge = new LiveVoiceSessionBridge(
      TEST_USER,
      socket,
      {
        async runAgentTurn() {
          legacyCalls += 1;
          return {
            reply: 'Sent 1 SUI to @david.',
            steps: [{ tool: 'send_asset', args: {}, result: '{"digest":"TX1"}' }],
            receipts: [],
            policyId: '',
          };
        },
        async readLiveBalanceFast() {
          fastBalanceCalls += 1;
          return {
            reply: 'You currently have 9.50 SUI and 4.00 USDC.',
            steps: [
              {
                tool: 'get_agent_wallet_assets',
                args: {},
                result: JSON.stringify({
                  hasIWallet: true,
                  sui: { formattedBalance: '9.50 SUI' },
                  usdc: { formattedBalance: '4.00 USDC' },
                  tokens: [],
                }),
              },
            ],
            receipts: [],
            policyId: '',
          };
        },
      },
      'sess-spec-bal'
    );
    bridge.attachGeminiSession(session, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Aoede');

    // 1. Live transcription arrives while user finishes asking for balance -> triggers 1 speculative read
    await bridge.handleGeminiServerMessage({
      serverContent: {
        inputTranscription: { text: "What's my current balance?" },
      },
    } as unknown as LiveServerMessage);
    assert.equal(fastBalanceCalls, 1, 'Expected speculative balance read to kick off immediately');

    // 2. Gemini's toolCall arrives shortly after -> reuses fresh speculative read (0 extra calls!)
    await bridge.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          {
            id: 'fc-spec-1',
            name: 'execute_iwallet_action',
            args: { request: "What's my current balance?" },
          },
        ],
      },
    } as unknown as LiveServerMessage);
    assert.equal(fastBalanceCalls, 1, 'Expected toolCall to consume in-flight speculative balance without re-running');
    assert.equal(legacyCalls, 0);
    assert.equal(toolResponses.length, 1);
    assert.match(toolResponses[0].functionResponses[0].response.spokenReply, /9\.50 SUI and 4\.00 USDC/);
    assert.equal(toolResponses[0].functionResponses[0].willContinue, undefined);
    assert.ok(sent.some((m) => m.type === 'turn_artifacts'));

    // 3. Mutating request never triggers speculative balance fetch
    await bridge.handleGeminiServerMessage({
      serverContent: {
        inputTranscription: { text: 'Send 1 SUI to @david' },
      },
    } as unknown as LiveServerMessage);
    assert.equal(fastBalanceCalls, 1);
  });

  it('streams natural first-person orchestration updates via willContinue: true on silent toolCall & high-priority pushes, closing with willContinue: false', async () => {
    const { OrchestratorService } = await import('../orchestrator/orchestrator.service.js');
    const { OrchestratorPlanner } = await import('../orchestrator/planner.js');

    const { socket, sent } = createMockClientSocket();
    const { session, toolResponses } = createMockGeminiSession();

    let finishSpecialist!: (val: any) => void;
    const orch = new OrchestratorService(undefined, undefined, {
      mode: 'on',
      planner: new OrchestratorPlanner({
        completeFn: async () =>
          JSON.stringify({
            status: 'planned',
            summary: 'swap 5 SUI to USDC then send 3 USDC to @david',
            tasks: [
              {
                id: 't1',
                specialist: 'wallet',
                capability: 'send_asset',
                goal: 'Send 3 USDC to @david',
                inputs: { recipientAddress: '@david', amount: 3, asset: 'USDC' },
                dependsOn: [],
                kind: 'commit',
              },
              {
                id: 't2',
                specialist: 'wallet',
                capability: 'view_history',
                goal: 'Show history',
                inputs: {},
                dependsOn: ['t1'],
                kind: 'read',
              },
            ],
          }),
      }),
      agentServiceLike: {
        async runAgentTurn() {
          return new Promise((resolve) => {
            finishSpecialist = resolve;
          });
        },
        async runSpecialistTurn(_ctx, _id, _goal, opts) {
          opts.onProgress?.({
            runId: 'r1',
            worker: 'wallet-execution-agent',
            workerLabel: 'iWallet',
            stageId: 'cancel_window:send_asset:1',
            label: 'Sending 3 USDC to @david in 3s — say "stop" to cancel',
            status: 'running',
            cancellable: true,
            startedAtMs: Date.now(),
            elapsedMs: 10,
          });
          return new Promise((resolve) => {
            finishSpecialist = resolve;
          });
        },
      },
    });

    const bridge = new LiveVoiceSessionBridge(
      TEST_USER,
      socket,
      {
        async runAgentTurn() {
          throw new Error('Should route through OrchestratorService');
        },
      },
      'sess-stream-orch',
      undefined,
      undefined,
      orch
    );
    bridge.setNarrationTimings({ silentWatchdogMs: 30, pacedCheckinMs: 5000, streamingEnabled: true });
    bridge.attachGeminiSession(session, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Aoede');

    // Gemini emits a SILENT toolCall (0 audio chunks)
    const callPromise = bridge.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          {
            id: 'fc-orch-stream-1',
            name: 'execute_iwallet_action',
            args: { request: 'Swap 5 SUI to USDC then send 3 USDC to @david' },
          },
        ],
      },
    } as unknown as LiveServerMessage);

    await new Promise((r) => setTimeout(r, 60));

    // Must have streamed immediate first-person updates (plan_ready / cancel_window) with willContinue: true
    const interimResponses = toolResponses.filter(
      (r) => r.functionResponses?.[0]?.willContinue === true
    );
    assert.ok(interimResponses.length >= 1, 'Expected at least one willContinue: true orchestration update');
    for (const r of interimResponses) {
      const fn = r.functionResponses[0];
      assert.equal(fn.id, 'fc-orch-stream-1');
      assert.equal(fn.scheduling, FunctionResponseScheduling.WHEN_IDLE);
      assert.equal(fn.response.status, 'in_progress');
      assert.match(String(fn.response.statusUpdate || ''), /^I'm\b/i);
      assert.doesNotMatch(
        String(fn.response.statusUpdate || ''),
        /\b(?:agent|orchestrator|specialist|worker|delegat(?:e|ing|ed))\b/i
      );
    }

    // Complete both sequential steps
    finishSpecialist({
      reply: 'Sent 3 USDC to @david.',
      steps: [],
      receipts: [],
      policyId: '',
    });
    await new Promise((r) => setTimeout(r, 20));
    finishSpecialist({
      reply: 'Opened history.',
      steps: [],
      receipts: [],
      policyId: '',
    });
    await callPromise;

    // Final toolResponse must close the generator with willContinue: false
    const finalResp = toolResponses[toolResponses.length - 1]?.functionResponses?.[0];
    assert.equal(finalResp?.id, 'fc-orch-stream-1');
    assert.equal(finalResp?.willContinue, false);
    assert.equal(finalResp?.response?.status, 'ok');
    assert.ok(sent.some((m) => m.type === 'task_update' && typeof m.task?.narrationText === 'string'));
    bridge.close();
  });

  it('triggers silent-tool watchdog when Gemini stays silent and skips it when Gemini already spoke audio', async () => {
    // Case A: Gemini stays silent -> 25ms watchdog nudges Gemini via willContinue: true
    const mockA = createMockClientSocket();
    const gemA = createMockGeminiSession();
    let resolveA!: (val: any) => void;
    const bridgeA = new LiveVoiceSessionBridge(
      TEST_USER,
      mockA.socket,
      {
        async runAgentTurn() {
          return new Promise((res) => {
            resolveA = res;
          });
        },
      },
      'sess-watchdog-silent'
    );
    bridgeA.setNarrationTimings({ silentWatchdogMs: 25, pacedCheckinMs: 5000, streamingEnabled: true });
    bridgeA.attachGeminiSession(gemA.session, 'gemini-live-test', 'Aoede');

    try {
      const pA = bridgeA.handleGeminiServerMessage({
        toolCall: {
          functionCalls: [
            { id: 'fc-wd-1', name: 'execute_iwallet_action', args: { request: 'Show my history' } },
          ],
        },
      } as unknown as LiveServerMessage);

      await new Promise((r) => setTimeout(r, 55));
      assert.equal(gemA.toolResponses.length, 1, 'Expected silent-tool watchdog to fire');
      assert.equal(gemA.toolResponses[0].functionResponses[0].willContinue, true);
      assert.match(
        gemA.toolResponses[0].functionResponses[0].response.statusUpdate,
        /I'm (?:scanning your recent Sui transactions|pulling up your recent on-chain Sui history)/i
      );

      resolveA({ reply: 'Loaded your recent history.', steps: [], receipts: [], policyId: '' });
      await pA;
      assert.equal(gemA.toolResponses[gemA.toolResponses.length - 1].functionResponses[0].willContinue, false);
    } finally {
      bridgeA.close();
    }

    // Case B: Gemini already spoke an audio acknowledgement -> watchdog does NOT fire!
    const mockB = createMockClientSocket();
    const gemB = createMockGeminiSession();
    let resolveB!: (val: any) => void;
    const bridgeB = new LiveVoiceSessionBridge(
      TEST_USER,
      mockB.socket,
      {
        async runAgentTurn() {
          return new Promise((res) => {
            resolveB = res;
          });
        },
      },
      'sess-watchdog-spoken'
    );
    bridgeB.setNarrationTimings({ silentWatchdogMs: 25, pacedCheckinMs: 5000, streamingEnabled: true });
    bridgeB.attachGeminiSession(gemB.session, 'gemini-live-test', 'Aoede');

    // Gemini speaks audio ack right as it calls the tool
    await bridgeB.handleGeminiServerMessage({
      serverContent: {
        modelTurn: {
          parts: [{ inlineData: { data: 'AQID', mimeType: 'audio/pcm;rate=24000' } }],
        },
      },
    } as unknown as LiveServerMessage);

    const pB = bridgeB.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          { id: 'fc-wd-2', name: 'execute_iwallet_action', args: { request: 'Show my history' } },
        ],
      },
    } as unknown as LiveServerMessage);

    await new Promise((r) => setTimeout(r, 55));
    assert.equal(gemB.toolResponses.length, 0, 'Watchdog must stay quiet when Gemini already spoke');

    resolveB({ reply: 'Loaded your recent history.', steps: [], receipts: [], policyId: '' });
    await pB;
    assert.equal(gemB.toolResponses.length, 1);
    assert.equal(gemB.toolResponses[0].functionResponses[0].willContinue, undefined);
    bridgeB.close();
  });

  it('maintains full text/live parity for NFT minting: recovers text-only live replies, preserves exact utterances against paraphrasing, and renders A2UI immediately on user_text_turn', async () => {
    // 1. Colloquial voice/text mint phrasing hits the NFT Studio / Collection Chooser fast path,
    // while passive chat and coin minting stay properly scoped.
    assert.ok(parseOpenNftArtStudioFastPath('I want to mint'));
    assert.ok(parseOpenNftArtStudioFastPath('I want to mint an NFT'));
    assert.ok(parseOpenNftArtStudioFastPath("Let's mint from CyberApes"));
    assert.equal(parseOpenNftArtStudioFastPath('mint a coin called PEPE'), null);

    assert.equal(isSkippedActionableLiveVoiceTurn('I want to mint', 'Which collection?'), true);
    assert.equal(isSkippedActionableLiveVoiceTurn('Show me a SUI chart', 'Sure!'), true);
    assert.equal(isSkippedActionableLiveVoiceTurn('My brother is @david', 'Got it!'), false);
    assert.equal(isSkippedActionableLiveVoiceTurn('Hello there', 'Hi!'), false);
    assert.equal(matchesDeterministicFastPath('I want to mint an NFT'), true);
    assert.equal(matchesDeterministicFastPath('list my owned NFT collections'), false);

    const mockChooserSurface = {
      version: '1.0',
      kind: 'a2ui_surface',
      surfaceId: 'nft_collection_chooser_1',
      catalogId: 'iwallet.v1',
      presentation: 'inline',
      deterministic: true,
      rootId: 'root',
      components: [{ id: 'root', component: 'iwallet:NftCollectionChooser', props: { collections: [] } }],
      dataModel: {},
    };

    // 2. Voice mint turn where Gemini Live replies ONLY with plain text (no toolCall):
    // bridge MUST recover via AgentService (NOT MarketResearch), clear interim text, and push A2UI turn_artifacts!
    const { socket: sock1, sent: sent1 } = createMockClientSocket();
    const { session: sess1, clientContents: cc1 } = createMockGeminiSession();
    let marketResearchCalls = 0;
    const executedPrompts: string[] = [];

    const bridge1 = new LiveVoiceSessionBridge(
      TEST_USER,
      sock1,
      {
        async runAgentTurn(req: string) {
          executedPrompts.push(req);
          return {
            reply: 'Select a collection below to mint from, or create a new collection.',
            steps: [{ tool: 'list_nft_collections', args: { scope: 'owned' }, result: '{"ok":true}' }],
            receipts: [],
            a2uiSurfaces: [mockChooserSurface as any],
            policyId: '',
          };
        },
      },
      'sess-mint-parity-1',
      {
        async predictMarketOutlook() {
          marketResearchCalls += 1;
          throw new Error('MarketResearch must NOT intercept NFT minting!');
        },
      }
    );
    bridge1.attachGeminiSession(sess1, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Aoede');

    await bridge1.handleGeminiServerMessage({
      serverContent: {
        inputTranscription: { text: 'I want to mint' },
        outputTranscription: { text: 'Sure! Which collection would you like to mint from?' },
        turnComplete: true,
      },
    } as unknown as LiveServerMessage);

    assert.equal(marketResearchCalls, 0);
    assert.deepEqual(executedPrompts, ['I want to mint']);
    const clearOut = sent1.find((m) => m.type === 'output_transcript' && m.text === '' && m.final === false);
    assert.ok(clearOut, 'Expected interim conversational output to be cleared before showing UI card');
    const mintArtifact = sent1.find((m) => m.type === 'turn_artifacts');
    assert.ok(mintArtifact, 'Expected turn_artifacts with interactive A2UI Collection Chooser');
    assert.equal(mintArtifact.a2uiSurfaces?.length, 1);
    assert.equal(mintArtifact.a2uiSurfaces[0].surfaceId, 'nft_collection_chooser_1');
    assert.equal(cc1.length, 1);
    assert.match(cc1[0].turns[0].parts[0].text, /Interactive UI is now visible on screen/i);
    bridge1.close();

    // 3. Paraphrase preservation: user says "I want to mint an NFT" and Gemini passes a paraphrased
    // tool request ("list my owned NFT collections") -> bridge preserves the exact fast-path utterance
    // and marks uiRenderedOnScreen=true on the tool response!
    const { socket: sock2, sent: sent2 } = createMockClientSocket();
    const { session: sess2, toolResponses: tr2 } = createMockGeminiSession();
    const seenToolRequests: string[] = [];

    const bridge2 = new LiveVoiceSessionBridge(
      TEST_USER,
      sock2,
      {
        async runAgentTurn(req: string) {
          seenToolRequests.push(req);
          return {
            reply: 'Select a collection below to mint from, or create a new collection.',
            steps: [{ tool: 'list_nft_collections', args: { scope: 'owned' }, result: '{"ok":true}' }],
            receipts: [],
            a2uiSurfaces: [mockChooserSurface as any],
            policyId: '',
          };
        },
      },
      'sess-mint-parity-2'
    );
    bridge2.attachGeminiSession(sess2, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Aoede');

    await bridge2.handleGeminiServerMessage({
      serverContent: {
        inputTranscription: { text: 'I want to mint an NFT' },
      },
    } as unknown as LiveServerMessage);

    await bridge2.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          {
            id: 'fc-mint-para-1',
            name: 'execute_iwallet_action',
            args: { request: 'list my owned NFT collections' },
          },
        ],
      },
    } as unknown as LiveServerMessage);

    assert.deepEqual(seenToolRequests, ['I want to mint an NFT']);
    assert.equal(tr2[0]?.functionResponses?.[0]?.response?.uiRenderedOnScreen, true);
    assert.ok(sent2.some((m) => m.type === 'turn_artifacts' && m.a2uiSurfaces?.length === 1));
    bridge2.close();

    // 4. Typed `user_text_turn` while Live is active executes actionable minting directly
    // (rendering A2UI immediately with zero duplicate user transcript bubble) and lets Gemini speak.
    const { socket: sock3, sent: sent3 } = createMockClientSocket();
    const { session: sess3, clientContents: cc3 } = createMockGeminiSession();
    const typedRuns: string[] = [];

    const bridge3 = new LiveVoiceSessionBridge(
      TEST_USER,
      sock3,
      {
        async runAgentTurn(req: string) {
          typedRuns.push(req);
          return {
            reply: 'Select a collection below to mint from, or create a new collection.',
            steps: [{ tool: 'list_nft_collections', args: { scope: 'owned' }, result: '{"ok":true}' }],
            receipts: [],
            a2uiSurfaces: [mockChooserSurface as any],
            policyId: '',
          };
        },
      },
      'sess-mint-parity-3'
    );
    bridge3.attachGeminiSession(sess3, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Aoede');

    bridge3.handleClientMessage(JSON.stringify({ type: 'user_text_turn', text: 'I want to mint an NFT' }));
    await new Promise((r) => setTimeout(r, 30));

    assert.deepEqual(typedRuns, ['I want to mint an NFT']);
    assert.equal(
      sent3.filter((m) => m.type === 'input_transcript' && m.final === true).length,
      0,
      'Typed user_text_turn must not duplicate the browser typed user bubble'
    );
    assert.ok(sent3.some((m) => m.type === 'turn_artifacts' && m.a2uiSurfaces?.length === 1));
    assert.equal(cc3.length, 1);
    assert.match(cc3[0].turns[0].parts[0].text, /Interactive UI is now visible on screen/i);
    bridge3.close();
  });

  it('recovers when Gemini Live hallucinates opening NFT collection chooser/marketplace without calling a tool, and fast-paths "I can buy on the plat form"', async () => {
    // 1. Platform buy / marketplace queries trigger deterministic fast-path in Live Voice too
    assert.equal(matchesDeterministicFastPath('I can buy on the plat form'), true);
    assert.equal(matchesDeterministicFastPath('what can I buy on the platform?'), true);
    assert.equal(isSkippedActionableLiveVoiceTurn('I can buy on the plat form', 'Sure!'), true);

    // 2. Hallucinated UI-opening promise is detected by isStalledProcessingPromise
    const hallucinated =
      "Oh, I'm sorry to hear that. Let me try opening it again. I'm calling the interactive NFT collection chooser and minting studio now.";
    assert.equal(isStalledProcessingPromise(hallucinated), true);

    // 3. When user complained "nothing opened" after asking "what can I buy on the platform",
    // resolveStalledRecoveryPrompt resolves back to the actionable marketplace prompt!
    const resolved = resolveStalledRecoveryPrompt(
      'nothing opened on my screen',
      hallucinated,
      [
        { role: 'user', content: 'what can I buy on the platform' },
        { role: 'assistant', content: 'Let me show you the collections.' },
      ]
    );
    assert.equal(resolved, 'what can I buy on the platform');

    // 4. End-to-end LiveVoiceSessionBridge recovery pushes A2UI turn_artifacts to screen!
    const mockMarketSurface = {
      version: '1.0',
      kind: 'a2ui_surface',
      surfaceId: 'a2ui-nft-market-test',
      catalogId: 'iwallet.v1',
      presentation: 'inline',
      deterministic: true,
      rootId: 'marketplace',
      components: [{ id: 'marketplace', component: 'iwallet:NftMarketplaceBrowser', props: { listings: [], collections: [] } }],
      dataModel: {},
    };
    const { socket, sent } = createMockClientSocket();
    const { session, clientContents } = createMockGeminiSession();
    const ranPrompts: string[] = [];
    const bridge = new LiveVoiceSessionBridge(
      TEST_USER,
      socket,
      {
        async runAgentTurn(req: string) {
          ranPrompts.push(req);
          return {
            reply: 'There are 8 collections open to mint on the platform right now.',
            steps: [{ tool: 'browse_nft_marketplace', args: { limit: 24 }, result: '{"ok":true}' }],
            receipts: [],
            a2uiSurfaces: [mockMarketSurface as any],
            policyId: '',
          };
        },
      },
      'sess-hallucinated-a2ui-recovery'
    );
    bridge.attachGeminiSession(session, 'gemini-2.5-flash-native-audio-preview-12-2025', 'Charon');

    // Simulate user saying "I don't see anything" and Gemini Live replying with the exact hallucinated promise without any toolCall
    await bridge.handleGeminiServerMessage({
      serverContent: {
        inputTranscription: { text: "I don't see anything" },
        outputTranscription: { text: hallucinated },
        turnComplete: true,
      },
    } as any);

    assert.equal(ranPrompts.length, 1);
    assert.equal(ranPrompts[0], 'mint an NFT');
    assert.ok(
      sent.some((m) => m.type === 'turn_artifacts' && m.a2uiSurfaces?.length === 1),
      'Recovered voice turn must push a2uiSurfaces to the browser!'
    );
    assert.equal(clientContents.length, 1);
    assert.match(clientContents[0].turns[0].parts[0].text, /Interactive UI is now visible on screen/i);
    bridge.close();
  });
});
