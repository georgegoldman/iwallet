import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { LiveServerMessage } from '@google/genai';
import { requireUser, type AuthUser } from '../auth/user-context.js';
import {
  LiveVoiceSessionBridge,
  type ClientSocketLike,
  type GeminiLiveSessionLike,
} from './live-voice.service.js';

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
  const toolResponses: any[] = [];
  let closed = false;
  const session: GeminiLiveSessionLike = {
    sendRealtimeInput(params) {
      realtimeInputs.push(params);
    },
    sendToolResponse(params) {
      toolResponses.push(params);
    },
    close() {
      closed = true;
    },
  };
  return { session, realtimeInputs, toolResponses, isClosed: () => closed };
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
});
