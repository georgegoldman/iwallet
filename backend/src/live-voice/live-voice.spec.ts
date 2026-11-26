import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { LiveServerMessage } from '@google/genai';
import { requireUser, type AuthUser } from '../auth/user-context.js';
import {
  buildGeminiLiveSeedTurns,
  buildLiveVoiceStatusPayload,
  inspectGeminiEnvVars,
  LiveVoiceSessionBridge,
  sanitizeEnglishTranscript,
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
});
