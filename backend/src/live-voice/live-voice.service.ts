import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { Injectable, OnModuleDestroy } from '@nestjs/common';
import dotenv from 'dotenv';
import {
  GoogleGenAI,
  Modality,
  Type,
  type FunctionCall,
  type LiveServerMessage,
  type Session as GeminiLiveSession,
} from '@google/genai';
import { WebSocketServer, WebSocket } from 'ws';
import { AuthService, extractRequestSessionToken } from '../auth/auth.service.js';
import {
  createExecutionContext,
  runAsUser,
  runWithExecutionContext,
  sanitizeSessionSegment,
  type AgentExecutionContext,
  type AuthUser,
} from '../auth/user-context.js';
import {
  AgentService,
  type ActiveHistoryContextPayload,
  type PendingConfirmationState,
} from '../agent/agent.service.js';
import { sanitizeForSpeech } from '../agent/receipts.js';
import { getUserVoicePersonaFromDb, saveUserVoicePersonaToDb } from '../user_data.js';
import { getVoicePersonaCatalog } from './voice-persona.js';

const DEFAULT_FALLBACK_LIVE_MODELS = [
  'gemini-2.5-flash-native-audio-preview-12-2025',
  'gemini-3.1-flash-live-preview',
  'gemini-2.5-flash-native-audio-preview-09-2025',
];

const MODEL_CACHE_TTL_MS = 10 * 60 * 1000;

export interface GeminiLiveTurnContent {
  role: 'user' | 'model';
  parts: Array<{ text: string }>;
}

export interface GeminiLiveSessionLike {
  sendRealtimeInput(params: {
    audio?: { data: string; mimeType: string };
    audioStreamEnd?: boolean;
    text?: string;
  }): void;
  sendClientContent?(params: {
    turns?: GeminiLiveTurnContent[];
    turnComplete?: boolean;
  }): void;
  sendToolResponse(params: {
    functionResponses: Array<{
      id?: string;
      name?: string;
      response: Record<string, unknown>;
    }>;
  }): void;
  close(): void;
}

/**
 * Formats recent SQL/Studio conversation history into clean alternating Gemini `user` / `model`
 * turns suitable for `session.sendClientContent({ turns, turnComplete: false })` upon connect,
 * giving Gemini Live native multi-turn recall of prior text and voice sessions.
 */
export function buildGeminiLiveSeedTurns(
  history: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>,
  maxTurns = 10
): GeminiLiveTurnContent[] {
  if (!Array.isArray(history) || history.length === 0) return [];
  const merged: GeminiLiveTurnContent[] = [];

  for (const item of history.slice(-Math.max(2, maxTurns * 2))) {
    const raw = String(item?.content || '').trim();
    if (!raw) continue;
    const sanitized = sanitizeForSpeech(raw).slice(0, 320).trim();
    if (!sanitized) continue;
    const role: 'user' | 'model' = item.role === 'user' ? 'user' : 'model';
    const prev = merged[merged.length - 1];
    if (prev && prev.role === role) {
      prev.parts[0] = {
        text: `${prev.parts[0]?.text || ''} ${sanitized}`.trim().slice(0, 360),
      };
    } else {
      merged.push({
        role,
        parts: [{ text: sanitized }],
      });
    }
  }

  // Ensure seeded multi-turn history starts on a `user` turn for strict Gemini turn ordering
  while (merged.length > 0 && merged[0]?.role !== 'user') {
    merged.shift();
  }

  return merged.slice(-maxTurns);
}

export interface ClientSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

const WS_OPEN = 1;

let lastEnvScanMs = 0;
let lastEnvMtimeMs = -1;

function resolveBackendEnvFilePath(): string {
  const cwdEnv = path.resolve(process.cwd(), '.env');
  if (fs.existsSync(cwdEnv)) return cwdEnv;
  const nestedEnv = path.resolve(process.cwd(), 'backend', '.env');
  return nestedEnv;
}

const GEMINI_API_KEY_CANDIDATES = [
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_GEMINI_API_KEY',
  'GOOGLE_AI_API_KEY',
] as const;

const NON_KEY_GEMINI_VARS = new Set(['GEMINI_LIVE_MODEL', 'GEMINI_LIVE_VOICE']);

function normalizeEnvKeyName(rawKey: string): string {
  return String(rawKey || '')
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .trim();
}

function normalizeEnvKeyValue(rawVal?: string): string {
  return String(rawVal || '')
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .trim();
}

/**
 * Inspects an environment record for Gemini API key values (supporting normalized
 * whitespace/quoted names and standard aliases) and returns non-secret matching key names.
 */
export function inspectGeminiEnvVars(
  env: Record<string, string | undefined> = process.env
): { apiKey: string; matchedEnvKeys: string[] } {
  const normalizedValues = new Map<string, string>();
  const matchedKeys = new Set<string>();

  for (const [rawKey, rawVal] of Object.entries(env)) {
    const cleanKey = normalizeEnvKeyName(rawKey);
    if (!cleanKey) continue;
    const cleanVal = normalizeEnvKeyValue(rawVal);

    if (cleanVal && !normalizedValues.has(cleanKey)) {
      normalizedValues.set(cleanKey, cleanVal);
    }

    if (
      !NON_KEY_GEMINI_VARS.has(cleanKey.toUpperCase()) &&
      /(?:gemini|google_api|google_ai)/i.test(cleanKey)
    ) {
      const nameTag = rawKey !== cleanKey ? `${cleanKey} [whitespace/quoted name]` : cleanKey;
      matchedKeys.add(cleanVal ? nameTag : `${nameTag} (empty)`);
    }
  }

  let apiKey = '';
  for (const candidate of GEMINI_API_KEY_CANDIDATES) {
    const found = normalizedValues.get(candidate);
    if (found) {
      apiKey = found;
      break;
    }
  }

  return {
    apiKey,
    matchedEnvKeys: [...matchedKeys].sort(),
  };
}

export function getConfiguredGeminiApiKey(): string {
  const now = Date.now();
  if (now - lastEnvScanMs > 1500) {
    lastEnvScanMs = now;
    try {
      const envPath = resolveBackendEnvFilePath();
      if (fs.existsSync(envPath)) {
        const stat = fs.statSync(envPath);
        if (stat.mtimeMs !== lastEnvMtimeMs) {
          lastEnvMtimeMs = stat.mtimeMs;
          const parsed = dotenv.parse(fs.readFileSync(envPath, 'utf8'));
          const { apiKey: hotKey } = inspectGeminiEnvVars(parsed);
          if (hotKey) {
            process.env.GEMINI_API_KEY = hotKey;
          }
        }
      }
    } catch {
      // Ignore transient file read errors
    }
  }

  return inspectGeminiEnvVars(process.env).apiKey;
}

export function getConfiguredGeminiVoiceName(): string {
  return (process.env.GEMINI_LIVE_VOICE || 'Aoede').trim() || 'Aoede';
}

export interface LiveVoiceStatusPayload {
  ok: true;
  available: boolean;
  reason: 'MISSING_GEMINI_API_KEY' | null;
  environment: string;
  commitSha: string | null;
  matchedEnvKeys: string[];
  voiceName: string;
  modelHint: string;
  catalog: ReturnType<typeof getVoicePersonaCatalog>;
}

/**
 * Builds the non-secret Gemini Live availability & runtime diagnostic payload
 * returned by `GET /api/live-voice/status`.
 */
export function buildLiveVoiceStatusPayload(params: {
  apiKey: string;
  explicitModel?: string;
  voiceName?: string;
  environment?: string;
  commitSha?: string | null;
  matchedEnvKeys?: string[];
}): LiveVoiceStatusPayload {
  const cleanKey = normalizeEnvKeyValue(params.apiKey);
  const explicitModel = (params.explicitModel || '').trim();
  const cleanSha = (params.commitSha || '').trim().slice(0, 7) || null;
  return {
    ok: true,
    available: Boolean(cleanKey),
    reason: cleanKey ? null : 'MISSING_GEMINI_API_KEY',
    environment: (params.environment || 'development').trim() || 'development',
    commitSha: cleanSha,
    matchedEnvKeys: Array.isArray(params.matchedEnvKeys) ? params.matchedEnvKeys : [],
    voiceName: (params.voiceName || '').trim() || 'Aoede',
    modelHint: explicitModel || DEFAULT_FALLBACK_LIVE_MODELS[0]!,
    catalog: getVoicePersonaCatalog(),
  };
}

/**
 * Strips non-Latin script ASR hallucinations (Arabic, Cyrillic, Devanagari, CJK, Hangul, etc.)
 * while preserving natural inter-word spacing on English transcript chunks.
 */
export function sanitizeEnglishTranscript(raw: string): string {
  if (!raw) return '';
  const hadLeadingSpace = /^\s/.test(raw);
  const hadTrailingSpace = /\s$/.test(raw);
  const cleaned = raw.replace(
    /[^\u0009\u000A\u000D\u0020-\u007E\u00A0-\u024F\u2013-\u2026€£¥₦✓↗↙•]/g,
    ''
  );
  if (!/[A-Za-z0-9]/.test(cleaned)) {
    return '';
  }
  let out = cleaned.replace(/[ \t]{2,}/g, ' ').trim();
  if (hadLeadingSpace) out = ` ${out}`;
  if (hadTrailingSpace) out = `${out} `;
  return out;
}

/**
 * Stateful per-connection bridge linking a single authenticated browser WebSocket
 * to an upstream Gemini Live audio session (`@google/genai`) and delegating all
 * wallet/MCP/history/memory tool calls to the OpenAI model in `AgentService`.
 */
export class LiveVoiceSessionBridge {
  private geminiSession: GeminiLiveSessionLike | null = null;
  private isToolCallPending = false;
  private turnHandledToolCall = false;
  private closed = false;
  private conversationHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  private activeHistoryContext: ActiveHistoryContextPayload | null = null;
  private pendingConfirmation: PendingConfirmationState | null = null;
  private pendingInputTranscript = '';
  private pendingOutputTranscript = '';
  private readonly sessionCtx: Readonly<AgentExecutionContext>;

  constructor(
    private readonly user: AuthUser,
    private readonly clientWs: ClientSocketLike,
    private readonly agentService: Pick<AgentService, 'runAgentTurn'> &
      Partial<Pick<AgentService, 'runTurn' | 'ingestLiveVoiceTurn'>>,
    sessionId?: string | null
  ) {
    this.sessionCtx = createExecutionContext({
      user,
      sessionId: sanitizeSessionSegment(sessionId) || `live-${crypto.randomUUID().slice(0, 12)}`,
    });
  }

  seedConversationHistory(
    turns: Array<{ role: 'user' | 'assistant'; content: string }>
  ): void {
    if (!Array.isArray(turns) || turns.length === 0) return;
    for (const t of turns.slice(-30)) {
      const content = String(t?.content || '').trim();
      if (!content) continue;
      const role: 'user' | 'assistant' = t.role === 'user' ? 'user' : 'assistant';
      this.pushHistory(role, content);
    }
  }

  attachGeminiSession(session: GeminiLiveSessionLike, modelUsed: string, voiceName: string): void {
    this.geminiSession = session;
    if (this.conversationHistory.length > 0 && typeof session.sendClientContent === 'function') {
      const geminiTurns = buildGeminiLiveSeedTurns(this.conversationHistory, 10);
      if (geminiTurns.length > 0) {
        try {
          session.sendClientContent({
            turns: geminiTurns,
            turnComplete: false,
          });
        } catch {
          // Non-fatal if preview model ignores initial clientContent seeding
        }
      }
    }
    this.sendToClient({
      type: 'session_ready',
      model: modelUsed,
      voiceName,
    });
  }

  get toolCallInFlight(): boolean {
    return this.isToolCallPending;
  }

  private sendToClient(payload: Record<string, unknown>): void {
    if (this.closed || this.clientWs.readyState !== WS_OPEN) return;
    try {
      this.clientWs.send(JSON.stringify(payload));
    } catch {
      // Ignore transient socket write error on teardown
    }
  }

  /**
   * Handles incoming JSON messages from the browser WebSocket:
   * - `audio_chunk`: 16kHz mono Int16 base64 PCM (gated automatically while a tool call is pending)
   * - `audio_stream_end`: Signals end of mic burst (e.g. user muted)
   * - `client_context`: Syncs visible History panel rows & pending transfer confirmation
   * - `ping`: Heartbeat keepalive
   */
  handleClientMessage(raw: string): void {
    if (this.closed) return;
    let msg: Record<string, any>;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'ping') {
      this.sendToClient({ type: 'pong' });
      return;
    }

    if (msg.type === 'client_context') {
      if ('activeHistoryContext' in msg) {
        this.activeHistoryContext = msg.activeHistoryContext || null;
      }
      if ('pendingConfirmation' in msg) {
        this.pendingConfirmation = msg.pendingConfirmation || null;
      }
      return;
    }

    if (msg.type === 'audio_chunk') {
      // CRITICAL: Gate realtime mic packets while a toolCall is executing to prevent WS 1008 errors
      if (!this.geminiSession || this.isToolCallPending) return;
      const base64 = typeof msg.data === 'string' ? msg.data : '';
      if (!base64) return;
      try {
        this.geminiSession.sendRealtimeInput({
          audio: {
            data: base64,
            mimeType: 'audio/pcm;rate=16000',
          },
        });
      } catch {
        // Ignore if upstream socket is closing
      }
      return;
    }

    if (msg.type === 'wake_prompt' && typeof msg.text === 'string') {
      const wakeText = msg.text.trim();
      if (!wakeText || !this.geminiSession || this.isToolCallPending) return;
      try {
        this.geminiSession.sendRealtimeInput({ text: wakeText });
      } catch {
        // Ignore if upstream socket is closing
      }
      return;
    }

    if (msg.type === 'audio_stream_end') {
      if (!this.geminiSession || this.isToolCallPending) return;
      try {
        this.geminiSession.sendRealtimeInput({ audioStreamEnd: true });
      } catch {
        // Ignore
      }
    }
  }

  /**
   * Processes upstream `LiveServerMessage` frames from Gemini Live:
   * - Streams 24kHz PCM audio chunks & input/output transcriptions down to the browser
   * - Propagates `interrupted` immediately for <10ms barge-in audio cutoff
   * - Executes `execute_iwallet_action` (via OpenAI `AgentService`) & `navigate_history_panel`
   */
  async handleGeminiServerMessage(message: LiveServerMessage): Promise<void> {
    if (this.closed) return;

    const sc = message.serverContent;
    if (sc) {
      if (sc.interrupted) {
        this.pendingOutputTranscript = '';
        this.sendToClient({ type: 'interrupted' });
      }

      const interimIn = sanitizeEnglishTranscript(sc.interimInputTranscription?.text || '');
      if (interimIn.trim()) {
        this.sendToClient({
          type: 'input_transcript',
          text: interimIn.trim(),
          final: false,
        });
      }

      const finalIn = sanitizeEnglishTranscript(sc.inputTranscription?.text || '');
      if (finalIn) {
        if (
          this.pendingInputTranscript &&
          !/\s$/.test(this.pendingInputTranscript) &&
          !/^\s/.test(finalIn)
        ) {
          this.pendingInputTranscript += ` ${finalIn}`;
        } else {
          this.pendingInputTranscript += finalIn;
        }
        this.sendToClient({
          type: 'input_transcript',
          text: this.pendingInputTranscript.trim(),
          final: false,
        });
      }

      const outText = sanitizeEnglishTranscript(sc.outputTranscription?.text || '');
      if (outText) {
        if (
          this.pendingOutputTranscript &&
          !/\s$/.test(this.pendingOutputTranscript) &&
          !/^\s/.test(outText)
        ) {
          this.pendingOutputTranscript += ` ${outText}`;
        } else {
          this.pendingOutputTranscript += outText;
        }
        this.sendToClient({
          type: 'output_transcript',
          text: this.pendingOutputTranscript.trim(),
          final: false,
        });
      }

      if (sc.modelTurn?.parts) {
        for (const part of sc.modelTurn.parts) {
          if (part.inlineData?.data && part.inlineData.mimeType?.startsWith('audio/pcm')) {
            this.sendToClient({
              type: 'audio_chunk',
              data: part.inlineData.data,
              mimeType: part.inlineData.mimeType,
            });
          }
        }
      }

      if (sc.turnComplete) {
        const cleanUser = this.pendingInputTranscript.trim();
        const cleanAgent = this.pendingOutputTranscript.trim();
        if (cleanUser) {
          this.pushHistory('user', cleanUser);
          this.sendToClient({
            type: 'input_transcript',
            text: cleanUser,
            final: true,
          });
        }
        if (cleanAgent) {
          this.pushHistory('assistant', cleanAgent);
          this.sendToClient({
            type: 'output_transcript',
            text: cleanAgent,
            final: true,
          });
        }
        if (!this.turnHandledToolCall && cleanUser && cleanAgent) {
          this.agentService.ingestLiveVoiceTurn?.(this.user, cleanUser, cleanAgent);
        }
        this.turnHandledToolCall = false;
        this.pendingInputTranscript = '';
        this.pendingOutputTranscript = '';
        this.sendToClient({ type: 'turn_complete' });
      }
    }

    if (message.toolCall?.functionCalls && message.toolCall.functionCalls.length > 0) {
      await this.handleFunctionCalls(message.toolCall.functionCalls);
    }
  }

  private pushHistory(role: 'user' | 'assistant', content: string): void {
    if (!content) return;
    this.conversationHistory.push({ role, content: content.slice(0, 1200) });
    if (this.conversationHistory.length > 36) {
      this.conversationHistory = this.conversationHistory.slice(-36);
    }
  }

  private async handleFunctionCalls(calls: FunctionCall[]): Promise<void> {
    if (!this.geminiSession || this.closed) return;

    this.isToolCallPending = true;
    this.sendToClient({
      type: 'ai_state',
      state: 'thinking',
      status: 'Executing action via OpenAI + MCP tools…',
    });

    const functionResponses: Array<{
      id?: string;
      name?: string;
      response: Record<string, unknown>;
    }> = [];

    try {
      for (const fc of calls) {
        const name = fc.name || '';
        const args = (fc.args && typeof fc.args === 'object' ? fc.args : {}) as Record<string, any>;

        if (name === 'navigate_history_panel') {
          const navResult = this.executeHistoryNavigation(args);
          functionResponses.push({
            id: fc.id,
            name,
            response: navResult,
          });
          continue;
        }

        // Default / primary bridge: `execute_iwallet_action` -> OpenAI AgentService + MCP tools
        const requestText = String(
          args.request || args.command || args.query || this.pendingInputTranscript || ''
        ).trim();

        if (!requestText) {
          functionResponses.push({
            id: fc.id,
            name,
            response: {
              status: 'noop',
              spokenReply: 'What action would you like me to run on your iWallet?',
            },
          });
          continue;
        }

        try {
          this.turnHandledToolCall = true;
          const pendingSpokenUser = this.pendingInputTranscript.trim();
          if (pendingSpokenUser) {
            this.sendToClient({
              type: 'input_transcript',
              text: pendingSpokenUser,
              final: true,
            });
            this.pendingInputTranscript = '';
          }
          const turnOpts = {
            history: this.conversationHistory,
            pendingConfirmation: this.pendingConfirmation,
            activeHistoryContext: this.activeHistoryContext,
          };
          const turnRes = await runWithExecutionContext(this.sessionCtx, () =>
            typeof this.agentService.runTurn === 'function'
              ? this.agentService.runTurn(this.sessionCtx, requestText, turnOpts)
              : this.agentService.runAgentTurn(requestText, false, turnOpts)
          );

          this.pendingConfirmation = turnRes.pendingConfirmation || null;
          if (turnRes.historyPanel && Array.isArray(turnRes.historyPanel.transactions)) {
            this.activeHistoryContext = {
              identityId: String(turnRes.historyPanel.identityId || ''),
              handle: turnRes.historyPanel.handle ? String(turnRes.historyPanel.handle) : null,
              suinsName: turnRes.historyPanel.suinsName
                ? String(turnRes.historyPanel.suinsName)
                : null,
              isSelf: Boolean(turnRes.historyPanel.isSelf),
              selectedRowNumber: turnRes.selectedHistoryRow ?? null,
              rows: turnRes.historyPanel.transactions.slice(0, 40).map((r: any) => ({
                rowNumber: Number(r.rowNumber),
                digest: String(r.digest || ''),
                category: String(r.category || 'other'),
                title: String(r.title || ''),
                subtitle: String(r.subtitle || ''),
                amountFormatted: r.amountFormatted ? String(r.amountFormatted) : null,
                timestamp: r.timestamp ? String(r.timestamp) : null,
                counterpartyHandle: r.counterpartyHandle ? String(r.counterpartyHandle) : null,
                spokenDetail: r.spokenDetail ? String(r.spokenDetail) : undefined,
              })),
            };
          } else if (
            typeof turnRes.selectedHistoryRow === 'number' &&
            this.activeHistoryContext
          ) {
            this.activeHistoryContext = {
              ...this.activeHistoryContext,
              selectedRowNumber: turnRes.selectedHistoryRow,
            };
          }

          this.pushHistory('user', requestText);
          this.pushHistory('assistant', turnRes.reply);

          // Immediately stream structured UI artifacts (receipts, ECharts line charts, History rows, confirmations, ZK intents) to browser
          this.sendToClient({
            type: 'turn_artifacts',
            userText: requestText,
            reply: turnRes.reply,
            steps: turnRes.steps,
            receipts: turnRes.receipts,
            ...(Array.isArray(turnRes.charts) && turnRes.charts.length > 0
              ? { charts: turnRes.charts }
              : {}),
            policyId: turnRes.policyId,
            pendingDeposit: turnRes.pendingDeposit,
            pendingConfirmation: turnRes.pendingConfirmation,
            pendingZkIntents: turnRes.pendingZkIntents,
            updatedVoicePersona: turnRes.updatedVoicePersona || null,
            historyPanel: turnRes.historyPanel,
            selectedHistoryRow: turnRes.selectedHistoryRow,
          });

          const cleanSpoken = sanitizeForSpeech(turnRes.reply);
          functionResponses.push({
            id: fc.id,
            name,
            response: {
              status: 'ok',
              spokenReply: cleanSpoken || 'Done. Check your screen for details.',
              instruction:
                'Voice spokenReply naturally and concisely in 1-2 short sentences. Never read out lists of history rows or hex hashes.',
            },
          });
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          functionResponses.push({
            id: fc.id,
            name,
            response: {
              status: 'error',
              spokenReply: `I ran into an error: ${sanitizeForSpeech(errMsg)}`,
            },
          });
        }
      }
    } finally {
      this.isToolCallPending = false;
    }

    if (!this.closed && this.geminiSession && functionResponses.length > 0) {
      try {
        this.geminiSession.sendToolResponse({ functionResponses });
      } catch (err) {
        console.warn('[LiveVoice] sendToolResponse warning:', err);
      }
    }
  }

  private executeHistoryNavigation(args: Record<string, any>): Record<string, unknown> {
    const action = String(args.action || 'select_row').trim();
    const rowNumber = args.rowNumber !== undefined ? Number(args.rowNumber) : undefined;
    const category = args.category ? String(args.category) : undefined;
    const rows = this.activeHistoryContext?.rows || [];

    if (action === 'close_panel') {
      this.activeHistoryContext = null;
      this.sendToClient({ type: 'history_nav', action: 'close_panel' });
      return { status: 'ok', spokenReply: 'Closed history.' };
    }

    if (action === 'back_to_list') {
      if (this.activeHistoryContext) {
        this.activeHistoryContext = { ...this.activeHistoryContext, selectedRowNumber: null };
      }
      this.sendToClient({ type: 'history_nav', action: 'back_to_list' });
      return { status: 'ok', spokenReply: 'Back to all history rows.' };
    }

    if (action === 'filter_category' && category) {
      this.sendToClient({ type: 'history_nav', action: 'filter_category', category });
      return { status: 'ok', spokenReply: `Filtered history rows by ${category}.` };
    }

    if (rows.length === 0) {
      return {
        status: 'no_open_history',
        spokenReply:
          'No history panel is open yet. Call execute_iwallet_action to pull up the user history first.',
      };
    }

    let targetRow = rows[0];
    const currentNum = this.activeHistoryContext?.selectedRowNumber ?? null;

    if (action === 'next_row') {
      const curIdx = currentNum ? rows.findIndex((r) => r.rowNumber === currentNum) : -1;
      targetRow = rows[Math.min(rows.length - 1, curIdx + 1)] || rows[0];
    } else if (action === 'prev_row') {
      const curIdx = currentNum ? rows.findIndex((r) => r.rowNumber === currentNum) : 0;
      targetRow = rows[Math.max(0, curIdx - 1)] || rows[0];
    } else if (rowNumber !== undefined && Number.isFinite(rowNumber)) {
      const found = rows.find((r) => r.rowNumber === rowNumber);
      if (!found) {
        return {
          status: 'out_of_range',
          spokenReply: `Row ${rowNumber} is not in this list—there are ${rows.length} history rows.`,
        };
      }
      targetRow = found;
    }

    if (targetRow && this.activeHistoryContext) {
      this.activeHistoryContext = {
        ...this.activeHistoryContext,
        selectedRowNumber: targetRow.rowNumber,
      };
    }

    this.sendToClient({
      type: 'history_nav',
      action: 'select_row',
      rowNumber: targetRow?.rowNumber ?? 1,
    });

    return {
      status: 'ok',
      spokenReply:
        targetRow?.spokenDetail ||
        `Row ${targetRow?.rowNumber ?? 1}: ${targetRow?.title || 'Opened details on screen.'}`,
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const cleanUser = this.pendingInputTranscript.trim();
    const cleanAgent = this.pendingOutputTranscript.trim();
    if (!this.turnHandledToolCall && cleanUser && cleanAgent) {
      this.agentService.ingestLiveVoiceTurn?.(this.user, cleanUser, cleanAgent);
    }
    this.pendingInputTranscript = '';
    this.pendingOutputTranscript = '';
    if (this.geminiSession) {
      try {
        this.geminiSession.close();
      } catch {
        // Ignore
      }
      this.geminiSession = null;
    }
  }
}

@Injectable()
export class LiveVoiceService implements OnModuleDestroy {
  private wss: WebSocketServer | null = null;
  private readonly activeBridges = new Set<LiveVoiceSessionBridge>();
  private cachedModels: { expiresAt: number; models: string[] } | null = null;

  constructor(
    private readonly auth: AuthService,
    private readonly agent: AgentService
  ) {}

  getStatus(): LiveVoiceStatusPayload {
    const apiKey = getConfiguredGeminiApiKey();
    const { matchedEnvKeys } = inspectGeminiEnvVars(process.env);
    const explicitModel = (process.env.GEMINI_LIVE_MODEL || '').trim();
    const commitSha =
      (
        process.env.RAILWAY_GIT_COMMIT_SHA ||
        process.env.VERCEL_GIT_COMMIT_SHA ||
        process.env.GITHUB_SHA ||
        ''
      )
        .trim()
        .slice(0, 7) || null;
    return buildLiveVoiceStatusPayload({
      apiKey,
      explicitModel,
      voiceName: getConfiguredGeminiVoiceName(),
      environment: process.env.NODE_ENV || 'development',
      commitSha,
      matchedEnvKeys,
    });
  }

  async getUserPersona(user: AuthUser) {
    const persona = await getUserVoicePersonaFromDb(user.address, user.gmail);
    return {
      ok: true,
      persona,
      catalog: getVoicePersonaCatalog(),
    };
  }

  async saveUserPersona(user: AuthUser, update: Record<string, any>) {
    const persona = await saveUserVoicePersonaToDb(user.address, user.gmail, update);
    return {
      ok: true,
      persona,
      catalog: getVoicePersonaCatalog(),
    };
  }

  /**
   * Discovers `bidiGenerateContent`-capable Gemini Live models available to the configured API key,
   * preferring native-audio Flash / Live models so model rotations never break voice streaming.
   */
  async resolveCandidateLiveModels(apiKey: string): Promise<string[]> {
    const explicit = (process.env.GEMINI_LIVE_MODEL || '').trim();
    if (explicit) {
      return [explicit, ...DEFAULT_FALLBACK_LIVE_MODELS.filter((m) => m !== explicit)];
    }
    if (this.cachedModels && this.cachedModels.expiresAt > Date.now()) {
      return this.cachedModels.models;
    }

    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
        { signal: AbortSignal.timeout(4500) }
      );
      if (res.ok) {
        const data = (await res.json()) as {
          models?: Array<{
            name?: string;
            supportedGenerationMethods?: string[];
          }>;
        };
        const bidiModels = (data.models || [])
          .filter(
            (m) =>
              Array.isArray(m.supportedGenerationMethods) &&
              m.supportedGenerationMethods.includes('bidiGenerateContent') &&
              typeof m.name === 'string'
          )
          .map((m) => m.name!.replace(/^models\//, ''));

        if (bidiModels.length > 0) {
          const scoreModel = (id: string): number => {
            const lower = id.toLowerCase();
            if (lower.includes('native-audio') && lower.includes('flash')) return 100;
            if (lower.includes('flash-live')) return 95;
            if (lower.includes('live')) return 90;
            if (lower.includes('audio')) return 80;
            return 50;
          };
          const sorted = [...bidiModels].sort((a, b) => scoreModel(b) - scoreModel(a));
          this.cachedModels = {
            expiresAt: Date.now() + MODEL_CACHE_TTL_MS,
            models: sorted,
          };
          return sorted;
        }
      }
    } catch {
      // Fallback to static model list if discovery request times out
    }

    return DEFAULT_FALLBACK_LIVE_MODELS;
  }

  attachUpgradeHandler(httpServer: HttpServer): void {
    if (this.wss) return;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });

    httpServer.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      void this.handleHttpUpgrade(req, socket, head);
    });
  }

  private async handleHttpUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer
  ): Promise<void> {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url || '/', 'http://localhost');
    } catch {
      return;
    }

    if (parsedUrl.pathname !== '/ws/live-voice') {
      return;
    }

    const headerOrCookieToken =
      extractRequestSessionToken({
        authorization: req.headers.authorization,
        cookie: req.headers.cookie,
      }) || '';
    const token = (parsedUrl.searchParams.get('token') || headerOrCookieToken || '').trim();

    if (!token) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    let user: AuthUser;
    try {
      const verified = await this.auth.verifySession(token);
      user =
        verified.kind === 'user' && !verified.address && verified.gmail
          ? await this.auth.hydrateUnboundUser(verified)
          : verified;
    } catch {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    if (!this.wss) {
      socket.destroy();
      return;
    }

    const clientSessionId = sanitizeSessionSegment(
      parsedUrl.searchParams.get('sessionId') ||
        (typeof req.headers['x-session-id'] === 'string' ? req.headers['x-session-id'] : '')
    );

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      void this.initializeClientLiveSession(ws, user, clientSessionId);
    });
  }

  private async initializeClientLiveSession(
    ws: WebSocket,
    user: AuthUser,
    clientSessionId?: string
  ): Promise<void> {
    const apiKey = getConfiguredGeminiApiKey();
    if (!apiKey) {
      const isProd = process.env.NODE_ENV === 'production';
      ws.send(
        JSON.stringify({
          type: 'error',
          code: 'MISSING_GEMINI_API_KEY',
          message: isProd
            ? 'GEMINI_API_KEY is not active in the live backend server environment yet.'
            : 'GEMINI_API_KEY is not configured in backend/.env yet.',
        })
      );
      ws.close(4400, 'Missing GEMINI_API_KEY');
      return;
    }

    const bridge = new LiveVoiceSessionBridge(user, ws, this.agent, clientSessionId);
    this.activeBridges.add(bridge);

    ws.on('message', (data) => {
      const text = typeof data === 'string' ? data : data.toString('utf8');
      bridge.handleClientMessage(text);
    });

    const cleanup = () => {
      this.activeBridges.delete(bridge);
      bridge.close();
    };
    ws.on('close', cleanup);
    ws.on('error', cleanup);

    try {
      const [persona, candidateModels] = await Promise.all([
        runAsUser(user, () => this.agent.buildLiveVoicePersonaContext(user)),
        this.resolveCandidateLiveModels(apiKey),
      ]);
      bridge.seedConversationHistory(persona.recentHistory || []);

      const voiceName = persona.voiceName || getConfiguredGeminiVoiceName();
      const speechLang = persona.speechLanguageCode || 'en-US';
      const aiAlpha = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: 'v1alpha' } });
      const aiBeta = new GoogleGenAI({ apiKey });

      let connectedSession: GeminiLiveSession | null = null;
      let connectedModel = candidateModels[0] || DEFAULT_FALLBACK_LIVE_MODELS[0]!;
      let lastConnectError: unknown = null;

      const subLabel = persona.suinsName ? persona.suinsName.split('.')[0] : '';
      const customVocabulary = Array.from(
        new Set(
          [
            persona.callName,
            persona.pronunciation,
            subLabel,
            persona.suinsName || '',
            'iWallet',
            'SUI',
            'USDC',
          ]
            .map((v) => String(v || '').trim())
            .filter(Boolean)
        )
      );

      const buildLiveConfig = (affective: boolean, withTranscriptionHints: boolean) => ({
        responseModalities: [Modality.AUDIO],
        ...(affective ? { enableAffectiveDialog: true } : {}),
        speechConfig: {
          languageCode: speechLang,
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName,
            },
          },
        },
        systemInstruction: persona.systemInstruction,
        inputAudioTranscription: withTranscriptionHints
          ? {
              languageCodes: [speechLang],
              ...(customVocabulary.length > 0 ? { customVocabulary } : {}),
            }
          : {},
        outputAudioTranscription: {},
        realtimeInputConfig: {
          automaticActivityDetection: {
            disabled: false,
            silenceDurationMs: 550,
          },
        },
        contextWindowCompression: {
          triggerTokens: '12000',
          slidingWindow: {
            targetTokens: '6000',
          },
        },
        tools: [
          {
            functionDeclarations: [
              {
                name: 'execute_iwallet_action',
                description:
                  'Delegates ANY iWallet operation, balance/address check, real-time SUI market price, interactive Apache ECharts visualization of on-chain data (token price + EMA/Bollinger, multi-token comparison, Sui TVL, DEX CVD, bonding curves, NFT sales, vault activity), Sui DEX/DeFi market monitoring & technical analysis (RSI/MACD/support/resistance), live DEX swap or NFT trade tape inspection, Sui NFT floor/collection analysis, token transfer, @username confirmation ("yes"/"no"), past transaction lookup, bonding curve launch/buy/sell/close, coin staging, or personal memory save/recall/forget to the OpenAI MCP execution engine.',
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    request: {
                      type: Type.STRING,
                      description:
                        'Exact natural-language English command or question from the user (e.g. "plot a line chart of SUI price over 24h", "what is the realtime SUI price?", "send 5 USDC to @david", "what is my balance?", "yes", "remember @david is my brother").',
                    },
                  },
                  required: ['request'],
                },
              },
            ],
          },
        ],
      });

      const liveCallbacks = {
        onmessage: (serverMsg: LiveServerMessage) => {
          void bridge.handleGeminiServerMessage(serverMsg);
        },
        onerror: (errEvt: any) => {
          const msg =
            errEvt?.message ||
            errEvt?.error?.message ||
            'Gemini Live connection error';
          if (ws.readyState === WS_OPEN) {
            ws.send(JSON.stringify({ type: 'error', message: String(msg) }));
          }
        },
        onclose: (closeEvt: any) => {
          if (ws.readyState === WS_OPEN) {
            ws.close(
              1000,
              closeEvt?.reason ? String(closeEvt.reason).slice(0, 100) : 'Live session ended'
            );
          }
          cleanup();
        },
      };

      for (const candidateModel of candidateModels.slice(0, 3)) {
        const attempts: Array<{ client: GoogleGenAI; affective: boolean; hints: boolean }> = [
          { client: aiAlpha, affective: true, hints: true },
          { client: aiAlpha, affective: true, hints: false },
          { client: aiBeta, affective: false, hints: false },
        ];
        for (const attempt of attempts) {
          try {
            connectedSession = await attempt.client.live.connect({
              model: candidateModel,
              config: buildLiveConfig(attempt.affective, attempt.hints),
              callbacks: liveCallbacks,
            });
            connectedModel = candidateModel;
            break;
          } catch (connectErr) {
            lastConnectError = connectErr;
          }
        }
        if (connectedSession) break;
      }

      if (!connectedSession) {
        const msg =
          lastConnectError instanceof Error ? lastConnectError.message : String(lastConnectError);
        if (ws.readyState === WS_OPEN) {
          ws.send(
            JSON.stringify({
              type: 'error',
              code: 'GEMINI_CONNECT_FAILED',
              message: `Unable to connect to Gemini Live: ${msg}`,
            })
          );
          ws.close(1011, 'Gemini Live connect failed');
        }
        cleanup();
        return;
      }

      if (ws.readyState !== WS_OPEN) {
        connectedSession.close();
        cleanup();
        return;
      }

      bridge.attachGeminiSession(
        connectedSession as unknown as GeminiLiveSessionLike,
        connectedModel,
        voiceName
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (ws.readyState === WS_OPEN) {
        ws.send(JSON.stringify({ type: 'error', message: msg }));
        ws.close(1011, 'Live setup error');
      }
      cleanup();
    }
  }

  onModuleDestroy(): void {
    for (const b of this.activeBridges) {
      b.close();
    }
    this.activeBridges.clear();
    if (this.wss) {
      try {
        this.wss.close();
      } catch {
        // Ignore
      }
      this.wss = null;
    }
  }
}
