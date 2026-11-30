import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  Behavior,
  FunctionResponseScheduling,
  type LiveServerMessage,
} from '@google/genai';
import { requireUser, type AuthUser } from '../auth/user-context.js';
import {
  buildGeminiLiveSeedTurns,
  buildLiveVoiceFunctionDeclarations,
  buildLiveVoiceStatusPayload,
  inspectGeminiEnvVars,
  isLikelySelfEchoTranscript,
  isStalledProcessingPromise,
  LiveVoiceRecoveryStore,
  LiveVoiceSessionBridge,
  sanitizeEnglishTranscript,
  stripPrematureCompletionClaims,
  type ClientSocketLike,
  type GeminiLiveSessionLike,
} from './live-voice.service.js';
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
    assert.equal(toolResponses[0].functionResponses[0].response.agent, 'Market Analyst & Prediction Agent');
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
        inputTranscription: { text: 'Check my current balance' },
        outputTranscription: { text: aiReply },
        modelTurn: {
          parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'OUTPCM==' } }],
        },
        turnComplete: true,
      },
    } as unknown as LiveServerMessage);

    assert.ok(
      sent.some((m) => m.type === 'input_transcript' && m.final === true && m.text === 'Check my current balance')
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
});
