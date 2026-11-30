import crypto from 'node:crypto';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import {
  Behavior,
  FunctionResponseScheduling,
  GoogleGenAI,
  Modality,
  StartSensitivity,
  Type,
  type FunctionCall,
  type FunctionDeclaration,
  type LiveServerMessage,
  type Session as GeminiLiveSession,
} from '@google/genai';
import { WebSocketServer, WebSocket } from 'ws';
import { AuthService, extractRequestSessionToken } from '../auth/auth.service.js';
import {
  createExecutionContext,
  getAuthPrincipalKey,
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
import { classifyTurnDomains } from '../agent/context-engine.js';
import { sanitizeForSpeech, type ToolExecutionStep } from '../agent/receipts.js';
import {
  advanceSharedMemory,
  createInitialSharedMemory,
  summarizeSharedMemoryLineage,
  type ImmutableSharedMemoryState,
} from '../agent/shared-memory.js';
import type { EChartsLineChartSpec } from '../market/sui-echarts-line.js';
import {
  isFinancialAdviceRefusal,
  MarketResearchAgentService,
  type AgentProgressEvent,
  type MarketResearchReport,
} from '../market-research/market-research.service.js';
import { getUserVoicePersonaFromDb, saveUserVoicePersonaToDb } from '../user_data.js';
import {
  getConfiguredGeminiApiKey,
  inspectGeminiEnvVars,
  normalizeEnvKeyValue,
} from './gemini-env.js';
import { getVoicePersonaCatalog } from './voice-persona.js';

export { getConfiguredGeminiApiKey, inspectGeminiEnvVars };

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

const PREMATURE_COMPLETION_SENTENCE_RE =
  /\b(?:(?:that|the|your)\s+[^.!?]{0,48}?\b(?:swap|transfer|order|transaction|trade|launch|mint|buy|sell)\b[^.!?]{0,48}?\b(?:is\s+(?:now\s+|fully\s+)?(?:complete|completed|done|finished|confirmed)|has\s+(?:gone\s+through|been\s+(?:completed|confirmed|executed|placed|sent|swapped))|went\s+through)|(?:you(?:'ve|\s+have)|i(?:'ve|\s+have))\s+(?:successfully\s+)?(?:swapped|sent|transferred|placed|executed|completed|bought|sold|minted|launched)\b|successfully\s+(?:swapped|sent|transferred|placed|executed|completed|bought|sold|minted|launched)|all\s+(?:done|set)\s*(?:!|\.|,|$)|(?:is|are)\s+(?:now\s+|fully\s+)?(?:complete|completed|finished)\s*(?:now)?\s*(?:!|\.|,|$))/i;

/**
 * Strips premature completion claims spoken/transcribed by Gemini Live while a non-blocking
 * on-chain worker or device-side Groth16 ZK proof is still in flight, while preserving honest
 * present-tense acknowledgements (e.g., "Sure thing, I'm initiating that swap for you now.").
 */
export function stripPrematureCompletionClaims(text: string): string {
  const trimmed = String(text || '').trim();
  if (!trimmed) return '';
  const sentences = trimmed
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const kept: string[] = [];
  for (const sentence of sentences) {
    if (PREMATURE_COMPLETION_SENTENCE_RE.test(sentence)) {
      break;
    }
    kept.push(sentence);
  }
  return kept.join(' ').trim();
}

export interface ClientSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

const WS_OPEN = 1;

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

function normalizeEchoCompareText(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function echoTokensMatch(candTok: string, outTok: string): boolean {
  if (candTok === outTok) return true;
  if (candTok.length >= 5 && outTok.length >= 5) {
    return outTok.includes(candTok) || candTok.includes(outTok);
  }
  return false;
}

function longestOrderedTokenMatch(candTokens: string[], outTokens: string[]): number {
  const m = candTokens.length;
  const n = outTokens.length;
  if (m === 0 || n === 0) return 0;
  // Cap comparison window for tiny O(m*n) cost even on long replies
  const cappedCand = m > 48 ? candTokens.slice(-48) : candTokens;
  const cappedOut = n > 120 ? outTokens.slice(-120) : outTokens;
  const prev = new Uint16Array(cappedOut.length + 1);
  const curr = new Uint16Array(cappedOut.length + 1);
  for (let i = 1; i <= cappedCand.length; i++) {
    const cTok = cappedCand[i - 1]!;
    for (let j = 1; j <= cappedOut.length; j++) {
      if (echoTokensMatch(cTok, cappedOut[j - 1]!)) {
        curr[j] = prev[j - 1]! + 1;
      } else {
        curr[j] = prev[j]! >= curr[j - 1]! ? prev[j]! : curr[j - 1]!;
      }
    }
    prev.set(curr);
    curr.fill(0);
  }
  return prev[cappedOut.length]!;
}

/**
 * Detects when an incoming Gemini Live `inputTranscription` / `interimInputTranscription`
 * is an acoustic echo of the AI's own current or recently spoken `outputTranscription`.
 * Uses exact phrase containment plus order-preserving LCS matching (since acoustic echo
 * strictly preserves spoken word order) while preserving short confirmations ("yes", "no")
 * and paraphrased user/AI replies.
 */
export function isLikelySelfEchoTranscript(
  candidate: string,
  recentAiOutputs: ReadonlyArray<string>
): boolean {
  const normCand = normalizeEchoCompareText(candidate);
  if (!normCand || normCand.length < 14) return false;
  const candTokens = normCand.split(' ').filter(Boolean);
  if (candTokens.length < 3) return false;

  for (const rawOut of recentAiOutputs) {
    const normOut = normalizeEchoCompareText(rawOut);
    if (!normOut) continue;
    const outTokens = normOut.split(' ').filter(Boolean);
    if (outTokens.length < 3) continue;

    // 1. Exact contiguous phrase containment (>= 3 words and >= 14 chars)
    if (normOut.includes(normCand)) {
      return true;
    }

    // 2. Order-preserving LCS token overlap (>= 4 words, >= 78% tokens in matching order)
    if (candTokens.length >= 4) {
      const lcsLen = longestOrderedTokenMatch(candTokens, outTokens);
      if (lcsLen / Math.min(candTokens.length, 48) >= 0.78) {
        return true;
      }
    }
  }

  return false;
}

const STALLED_PROCESSING_PROMISE_RE =
  /\b(?:please\s+be\s+patient(?:\s+as\s+i\s+process(?:\s+the\s+data)?)?|processing\s+(?:the|your)\s+(?:data|request)|one\s+moment(?:\s+please)?|hold\s+on(?:\s+a\s+moment)?|give\s+me\s+a\s+(?:second|moment)|let\s+me\s+(?:look\s+into|check|analyze|process|pull\s+up)|i(?:'ll|\s+will)\s+(?:check|analyze|look|process|gather)|working\s+on\s+(?:that|it|your\s+request))\b/i;

/**
 * Detects spoken filler/processing-promise replies where Gemini Live stalled
 * and closed `turnComplete` without actually emitting a worker `toolCall`.
 */
export function isStalledProcessingPromise(text?: string | null): boolean {
  const clean = String(text || '').trim();
  if (!clean || clean.length > 220) return false;
  return STALLED_PROCESSING_PROMISE_RE.test(clean);
}

/**
 * Formats a concise, speech-safe 2-4 sentence spoken brief from a specialist
 * `MarketResearchReport` without hex hashes or financial-advice refusal disclaimers.
 */
export function buildSpokenResearchBrief(report: MarketResearchReport): string {
  const rawSummary = String(report.executiveSummary || '').trim();
  if (rawSummary && !isFinancialAdviceRefusal(rawSummary)) {
    return sanitizeForSpeech(rawSummary);
  }
  const { bull, base, bear } = report.scenarios;
  const observationLead =
    Array.isArray(report.observedMarketSignals) && report.observedMarketSignals.length > 0
      ? `From live market observations, ${report.observedMarketSignals[0]} `
      : `Based on live market observations, ${report.asset} trades near $${report.spotPriceUsd}. `;
  const playbook = report.strategyPlaybook?.summary ? ` ${report.strategyPlaybook.summary}` : '';
  const fallback =
    `${observationLead}` +
    `Without claiming certainty on future market behavior, the ${report.horizon} model leans ${report.directionalBias.replace(/_/g, ' ')} (${report.confidenceScore}% confidence): ` +
    `Base scenario (${base.probabilityPct}%) estimates $${base.targetLowUsd} to $${base.targetHighUsd}, Bull (${bull.probabilityPct}%) $${bull.targetLowUsd} to $${bull.targetHighUsd}, and Bear (${bear.probabilityPct}%) $${bear.targetLowUsd} to $${bear.targetHighUsd}.${playbook} ` +
    `These are observation-based probabilistic estimates, not guarantees or financial advice.`;
  return sanitizeForSpeech(fallback);
}

/**
 * Declares the specialist worker agent tools orchestrated by the Gemini Live voice model.
 */
export function buildLiveVoiceFunctionDeclarations(options?: {
  nonBlocking?: boolean;
}): FunctionDeclaration[] {
  const useNonBlocking = options?.nonBlocking !== false;
  const asyncBehavior = useNonBlocking ? { behavior: Behavior.NON_BLOCKING } : {};

  return [
    {
      name: 'delegate_market_research',
      ...asyncBehavior,
      description:
        'Specialist Market Analyst & Probabilistic Prediction Agent. Call for market scans, TA, strategy setups, or probabilistic price predictions from live observations (asset="AUTO" if unnamed).',
      parameters: {
        type: Type.OBJECT,
        properties: {
          request: {
            type: Type.STRING,
            description: 'Market analysis, strategy, or prediction query.',
          },
          asset: {
            type: Type.STRING,
            description: 'Sui token ticker or "AUTO".',
          },
          horizon: {
            type: Type.STRING,
            description: 'Forecast horizon: "24h", "7d", or "30d".',
          },
          includePortfolioContext: {
            type: Type.BOOLEAN,
            description: 'True when user asks relative to their holdings.',
          },
        },
        required: ['request'],
      },
    },
    {
      name: 'execute_iwallet_action',
      ...asyncBehavior,
      description:
        'Specialist iWallet Execution, DeepBook & Memory Agent. Delegates wallet balances/address, DeepBook V3 swaps/quotes/orderbook/limit/cancel orders, spot price, ECharts visualizations, NFTs, transfers, confirmations ("yes"/"no"), history, bonding curves, voice persona, and memory.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          request: {
            type: Type.STRING,
            description: 'Natural-language wallet action or query.',
          },
        },
        required: ['request'],
      },
    },
    {
      name: 'navigate_history_panel',
      description:
        'Navigates an open History panel (select_row, next_row, prev_row, back_to_list, filter_category, close_panel).',
      parameters: {
        type: Type.OBJECT,
        properties: {
          action: {
            type: Type.STRING,
            description:
              'One of: "select_row", "next_row", "prev_row", "back_to_list", "filter_category", "close_panel".',
          },
          rowNumber: {
            type: Type.NUMBER,
            description: '1-based row number to inspect when action is "select_row".',
          },
          category: {
            type: Type.STRING,
            description: 'Category filter tab when action is "filter_category".',
          },
        },
        required: ['action'],
      },
    },
  ];
}

export const LIVE_VOICE_RECOVERY_TTL_MS = 5 * 60 * 1000;
const MAX_RECOVERY_SNAPSHOTS = 64;
const MAX_BUFFERED_ARTIFACTS_PER_SESSION = 6;

export interface LiveVoiceRecoverySnapshot {
  conversationHistory: Array<{ role: 'user' | 'assistant'; content: string }>;
  sharedMemory: ImmutableSharedMemoryState;
  pendingConfirmation: PendingConfirmationState | null;
  activeHistoryContext: ActiveHistoryContextPayload | null;
  missedArtifacts: Array<Record<string, unknown>>;
  updatedAtMs: number;
}

/**
 * Short-lived, strictly principal-scoped session recovery store so in-flight specialist
 * worker turns (`MarketResearchAgentService` / `AgentService`) survive brief mobile
 * screen locks and replay seamlessly when the client WebSocket reconnects.
 */
export class LiveVoiceRecoveryStore {
  private readonly entries = new Map<string, LiveVoiceRecoverySnapshot>();

  constructor(private readonly ttlMs: number = LIVE_VOICE_RECOVERY_TTL_MS) {}

  private buildKey(user: AuthUser, sessionId?: string | null): string | null {
    const principal = getAuthPrincipalKey(user);
    const cleanSession = sanitizeSessionSegment(sessionId);
    if (!principal || !cleanSession) return null;
    return `${principal}::${cleanSession}`;
  }

  prune(nowMs: number = Date.now()): void {
    const cutoff = nowMs - this.ttlMs;
    for (const [k, snap] of this.entries.entries()) {
      if (snap.updatedAtMs < cutoff) {
        this.entries.delete(k);
      }
    }
    while (this.entries.size > MAX_RECOVERY_SNAPSHOTS) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey) break;
      this.entries.delete(oldestKey);
    }
  }

  saveSnapshot(
    user: AuthUser,
    sessionId: string | null | undefined,
    patch: Omit<LiveVoiceRecoverySnapshot, 'missedArtifacts' | 'updatedAtMs'>,
    extraMissedArtifact?: Record<string, unknown>,
    nowMs: number = Date.now()
  ): void {
    const key = this.buildKey(user, sessionId);
    if (!key) return;
    this.prune(nowMs);
    const existing = this.entries.get(key);
    const missedArtifacts = [...(existing?.missedArtifacts || [])];
    if (extraMissedArtifact) {
      missedArtifacts.push(extraMissedArtifact);
    }
    const next: LiveVoiceRecoverySnapshot = {
      conversationHistory: patch.conversationHistory.slice(-36),
      sharedMemory: patch.sharedMemory,
      pendingConfirmation: patch.pendingConfirmation,
      activeHistoryContext: patch.activeHistoryContext,
      missedArtifacts: missedArtifacts.slice(-MAX_BUFFERED_ARTIFACTS_PER_SESSION),
      updatedAtMs: nowMs,
    };
    this.entries.delete(key);
    this.entries.set(key, next);
  }

  consumeSnapshot(
    user: AuthUser,
    sessionId: string | null | undefined,
    nowMs: number = Date.now()
  ): LiveVoiceRecoverySnapshot | null {
    const key = this.buildKey(user, sessionId);
    if (!key) return null;
    this.prune(nowMs);
    const found = this.entries.get(key) || null;
    if (found) {
      this.entries.delete(key);
    }
    return found;
  }

  clear(): void {
    this.entries.clear();
  }
}

/**
 * Stateful per-connection Voice Orchestrator bridge linking an authenticated browser WebSocket
 * to an upstream Gemini Live audio session (`@google/genai`) and routing tool calls across
 * specialist worker agents (`MarketResearchAgentService`, `AgentService` + MCP, and History UI nav).
 */
export class LiveVoiceSessionBridge {
  private geminiSession: GeminiLiveSessionLike | null = null;
  private activeWorkerCount = 0;
  private awaitingClientZkProof = false;
  private turnHandledToolCall = false;
  private closed = false;
  private useNonBlockingTools = true;
  private conversationHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  private activeHistoryContext: ActiveHistoryContextPayload | null = null;
  private pendingConfirmation: PendingConfirmationState | null = null;
  private pendingInputTranscript = '';
  private pendingOutputTranscript = '';
  private clientPlaybackSpeaking = false;
  private clientPlaybackEndedAtMs = 0;
  private lastModelAudioSentAtMs = 0;
  private recentModelOutputs: Array<{ text: string; atMs: number }> = [];
  private pendingReplayArtifacts: Array<Record<string, unknown>> = [];
  private readonly sessionCtx: Readonly<AgentExecutionContext>;
  private sharedMemory: ImmutableSharedMemoryState;

  constructor(
    private readonly user: AuthUser,
    private readonly clientWs: ClientSocketLike,
    private readonly agentService: Pick<AgentService, 'runAgentTurn'> &
      Partial<Pick<AgentService, 'runTurn' | 'ingestLiveVoiceTurn'>>,
    sessionId?: string | null,
    private readonly marketResearch?: Pick<MarketResearchAgentService, 'predictMarketOutlook'>,
    private readonly recoveryStore?: LiveVoiceRecoveryStore
  ) {
    this.sessionCtx = createExecutionContext({
      user,
      sessionId: sanitizeSessionSegment(sessionId) || `live-${crypto.randomUUID().slice(0, 12)}`,
    });
    this.sharedMemory = createInitialSharedMemory(this.sessionCtx, 'gemini-orchestrator');
  }

  get currentSharedMemory(): ImmutableSharedMemoryState {
    return this.sharedMemory;
  }

  setNonBlockingToolsEnabled(enabled: boolean): void {
    this.useNonBlockingTools = enabled;
  }

  hydrateFromRecoverySnapshot(snapshot: LiveVoiceRecoverySnapshot): void {
    this.sharedMemory = snapshot.sharedMemory;
    this.pendingConfirmation = snapshot.pendingConfirmation;
    this.activeHistoryContext = snapshot.activeHistoryContext;
    if (Array.isArray(snapshot.missedArtifacts) && snapshot.missedArtifacts.length > 0) {
      this.pendingReplayArtifacts = [...snapshot.missedArtifacts];
    }
    if (Array.isArray(snapshot.conversationHistory) && snapshot.conversationHistory.length > 0) {
      for (const turn of snapshot.conversationHistory.slice(-30)) {
        const content = String(turn?.content || '').trim();
        if (!content) continue;
        const role: 'user' | 'assistant' = turn.role === 'user' ? 'user' : 'assistant';
        const last = this.conversationHistory[this.conversationHistory.length - 1];
        if (last && last.role === role && last.content === content) continue;
        this.pushHistory(role, content);
      }
    }
  }

  private persistRecoverySnapshot(extraMissedArtifact?: Record<string, unknown>): void {
    if (!this.recoveryStore) return;
    this.recoveryStore.saveSnapshot(
      this.user,
      this.sessionCtx.sessionId,
      {
        conversationHistory: [...this.conversationHistory],
        sharedMemory: this.sharedMemory,
        pendingConfirmation: this.pendingConfirmation,
        activeHistoryContext: this.activeHistoryContext,
      },
      extraMissedArtifact
    );
  }

  seedConversationHistory(
    turns: Array<{ role: 'user' | 'assistant'; content: string }>
  ): void {
    if (!Array.isArray(turns) || turns.length === 0) return;
    for (const t of turns.slice(-30)) {
      const content = String(t?.content || '').trim();
      if (!content) continue;
      const role: 'user' | 'assistant' = t.role === 'user' ? 'user' : 'assistant';
      const last = this.conversationHistory[this.conversationHistory.length - 1];
      if (last && last.role === role && last.content === content) continue;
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
    if (this.pendingReplayArtifacts.length > 0) {
      const replay = [...this.pendingReplayArtifacts];
      this.pendingReplayArtifacts = [];
      this.sendToClient({
        type: 'session_resumed',
        missedArtifacts: replay,
      });
    }
  }

  get toolCallInFlight(): boolean {
    return this.activeWorkerCount > 0;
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

    if (msg.type === 'client_backgrounded') {
      this.clientPlaybackSpeaking = false;
      this.persistRecoverySnapshot();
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

    if (msg.type === 'playback_state') {
      const speaking = Boolean(msg.speaking);
      if (this.clientPlaybackSpeaking && !speaking) {
        this.clientPlaybackEndedAtMs = Date.now();
      }
      this.clientPlaybackSpeaking = speaking;
      return;
    }

    if (msg.type === 'audio_chunk') {
      // CRITICAL: Gate realtime mic packets while a toolCall is executing (1008 prevention)
      // or while client speakers are actively playing AI speech (acoustic echo protection).
      if (!this.geminiSession || this.activeWorkerCount > 0 || this.clientPlaybackSpeaking) return;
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
      if (!wakeText || !this.geminiSession || this.activeWorkerCount > 0) return;
      try {
        this.geminiSession.sendRealtimeInput({ text: wakeText });
      } catch {
        // Ignore if upstream socket is closing
      }
      return;
    }

    if (msg.type === 'audio_stream_end') {
      if (!this.geminiSession || this.activeWorkerCount > 0) return;
      try {
        this.geminiSession.sendRealtimeInput({ audioStreamEnd: true });
      } catch {
        // Ignore
      }
    }
  }

  private recordModelOutputForEchoFilter(text: string, nowMs = Date.now()): void {
    const clean = String(text || '').trim();
    if (!clean) return;
    this.recentModelOutputs.push({ text: clean, atMs: nowMs });
    const cutoff = nowMs - 12_000;
    this.recentModelOutputs = this.recentModelOutputs
      .filter((entry) => entry.atMs >= cutoff)
      .slice(-4);
  }

  private getActiveRecentAiOutputs(nowMs = Date.now()): string[] {
    const cutoff = nowMs - 12_000;
    const out: string[] = [];
    if (this.pendingOutputTranscript.trim()) {
      out.push(this.pendingOutputTranscript.trim());
    }
    for (const entry of this.recentModelOutputs) {
      if (entry.atMs >= cutoff && entry.text) {
        out.push(entry.text);
      }
    }
    return out;
  }

  private isWithinEchoFilterWindow(nowMs = Date.now()): boolean {
    return (
      this.clientPlaybackSpeaking ||
      Boolean(this.pendingOutputTranscript.trim()) ||
      (this.clientPlaybackEndedAtMs > 0 && nowMs - this.clientPlaybackEndedAtMs <= 4500) ||
      (this.lastModelAudioSentAtMs > 0 && nowMs - this.lastModelAudioSentAtMs <= 6000)
    );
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
      const nowMs = Date.now();
      if (sc.interrupted) {
        if (this.pendingOutputTranscript.trim()) {
          this.recordModelOutputForEchoFilter(this.pendingOutputTranscript, nowMs);
        }
        this.pendingOutputTranscript = '';
        this.sendToClient({ type: 'interrupted' });
      }

      const interimIn = sanitizeEnglishTranscript(sc.interimInputTranscription?.text || '');
      if (interimIn.trim()) {
        const echoOutputs = this.isWithinEchoFilterWindow(nowMs)
          ? this.getActiveRecentAiOutputs(nowMs)
          : [];
        if (!isLikelySelfEchoTranscript(interimIn, echoOutputs)) {
          this.sendToClient({
            type: 'input_transcript',
            text: interimIn.trim(),
            final: false,
          });
        }
      }

      const finalIn = sanitizeEnglishTranscript(sc.inputTranscription?.text || '');
      if (finalIn) {
        const nextPending =
          this.pendingInputTranscript &&
          !/\s$/.test(this.pendingInputTranscript) &&
          !/^\s/.test(finalIn)
            ? `${this.pendingInputTranscript} ${finalIn}`
            : `${this.pendingInputTranscript}${finalIn}`;
        const echoOutputs = this.isWithinEchoFilterWindow(nowMs)
          ? this.getActiveRecentAiOutputs(nowMs)
          : [];
        const isEcho =
          echoOutputs.length > 0 &&
          (isLikelySelfEchoTranscript(finalIn, echoOutputs) ||
            isLikelySelfEchoTranscript(nextPending, echoOutputs));

        if (isEcho) {
          if (this.pendingInputTranscript) {
            this.pendingInputTranscript = '';
            this.sendToClient({
              type: 'input_transcript',
              text: '',
              final: false,
            });
          }
        } else {
          this.awaitingClientZkProof = false;
          this.pendingInputTranscript = nextPending;
          this.sendToClient({
            type: 'input_transcript',
            text: this.pendingInputTranscript.trim(),
            final: false,
          });
        }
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
        const safeLiveOut =
          this.activeWorkerCount > 0 || this.awaitingClientZkProof
            ? stripPrematureCompletionClaims(this.pendingOutputTranscript.trim())
            : this.pendingOutputTranscript.trim();
        if (safeLiveOut) {
          this.sendToClient({
            type: 'output_transcript',
            text: safeLiveOut,
            final: false,
          });
        }
      }

      if (sc.modelTurn?.parts) {
        for (const part of sc.modelTurn.parts) {
          if (part.inlineData?.data && part.inlineData.mimeType?.startsWith('audio/pcm')) {
            this.lastModelAudioSentAtMs = nowMs;
            this.sendToClient({
              type: 'audio_chunk',
              data: part.inlineData.data,
              mimeType: part.inlineData.mimeType,
            });
          }
        }
      }

      if (sc.turnComplete) {
        // Only check against PRIOR completed/interrupted model outputs here (never retroactively
        // against `pendingOutputTranscript`, which is the AI's reply to this very user turn).
        const rawUser = this.pendingInputTranscript.trim();
        const priorOutputsAtComplete = this.recentModelOutputs
          .filter((entry) => entry.atMs >= nowMs - 12_000 && entry.text)
          .map((entry) => entry.text);
        const cleanUser =
          rawUser &&
          this.isWithinEchoFilterWindow(nowMs) &&
          isLikelySelfEchoTranscript(rawUser, priorOutputsAtComplete)
            ? ''
            : rawUser;
        const workerPending = this.activeWorkerCount > 0;
        const rawCleanAgent = this.pendingOutputTranscript.trim();
        const cleanAgent =
          workerPending || this.awaitingClientZkProof
            ? stripPrematureCompletionClaims(rawCleanAgent)
            : rawCleanAgent;
        if (rawCleanAgent) {
          this.recordModelOutputForEchoFilter(rawCleanAgent, nowMs);
        }
        const stalledUserPrompt =
          !this.turnHandledToolCall &&
          !workerPending &&
          isStalledProcessingPromise(cleanAgent)
            ? cleanUser ||
              [...this.conversationHistory].reverse().find((m) => m.role === 'user')?.content ||
              ''
            : '';

        if (stalledUserPrompt) {
          if (cleanUser) {
            this.pushHistory('user', cleanUser);
            this.sendToClient({
              type: 'input_transcript',
              text: cleanUser,
              final: true,
            });
          }
          this.pendingInputTranscript = '';
          this.pendingOutputTranscript = '';
          this.turnHandledToolCall = false;
          await this.recoverStalledVoiceTurn(stalledUserPrompt);
          return;
        }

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
        if (!this.turnHandledToolCall && !workerPending && cleanUser && cleanAgent) {
          this.agentService.ingestLiveVoiceTurn?.(this.user, cleanUser, cleanAgent);
        }
        this.turnHandledToolCall = workerPending;
        this.pendingInputTranscript = '';
        this.pendingOutputTranscript = '';
        this.sendToClient({
          type: 'turn_complete',
          ...(workerPending ? { workerPending: true } : {}),
        });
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

  private flushPendingUserSpeech(): string {
    const pendingSpokenUser = this.pendingInputTranscript.trim();
    if (pendingSpokenUser) {
      this.sendToClient({
        type: 'input_transcript',
        text: pendingSpokenUser,
        final: true,
      });
      this.pendingInputTranscript = '';
    }
    return pendingSpokenUser;
  }

  private createProgressForwarder(
    traceCollector?: AgentProgressEvent[]
  ): (event: AgentProgressEvent) => void {
    return (event: AgentProgressEvent) => {
      const enriched: AgentProgressEvent = {
        ...event,
        memoryVersion: event.memoryVersion || this.sharedMemory.versionTag,
      };
      if (traceCollector) {
        const idx = traceCollector.findIndex(
          (s) => s.runId === enriched.runId && s.stageId === enriched.stageId
        );
        if (idx >= 0) {
          traceCollector[idx] = enriched;
        } else {
          traceCollector.push(enriched);
        }
      }
      this.sendToClient({ type: 'agent_progress', event: enriched });
      this.sendToClient({
        type: 'ai_state',
        state: 'thinking',
        status: enriched.label,
      });
    };
  }

  private buildWorkerTraceSummary(traceSteps: ReadonlyArray<AgentProgressEvent>) {
    if (traceSteps.length === 0) return undefined;
    const latest = traceSteps[traceSteps.length - 1]!;
    const lineageSummary = summarizeSharedMemoryLineage(this.sharedMemory);
    return {
      workerLabel: latest.workerLabel,
      elapsedMs: Math.max(...traceSteps.map((s) => s.elapsedMs)),
      stepsCount: traceSteps.length,
      memoryVersion: lineageSummary.versionTag,
      memoryLineage: [...lineageSummary.lineage],
      memoryHash: lineageSummary.stateHash,
      stages: traceSteps.map((s) => ({
        label: s.label,
        ...(s.detail ? { detail: s.detail } : {}),
        status: s.status,
      })),
    };
  }

  private async runDelegatedWalletTurn(
    requestText: string,
    onProgress?: (event: AgentProgressEvent) => void
  ) {
    const inputMemory = this.sharedMemory;
    let advancedByWorker: ImmutableSharedMemoryState | null = null;
    const turnOpts = {
      history: this.conversationHistory,
      pendingConfirmation: this.pendingConfirmation,
      activeHistoryContext: this.activeHistoryContext,
      sharedMemory: inputMemory,
      onMemoryAdvance: (nextState: ImmutableSharedMemoryState) => {
        advancedByWorker = nextState;
        this.sharedMemory = nextState;
      },
      onProgress,
    };
    const turnRes = await runWithExecutionContext(this.sessionCtx, () =>
      typeof this.agentService.runTurn === 'function'
        ? this.agentService.runTurn(this.sessionCtx, requestText, turnOpts)
        : this.agentService.runAgentTurn(requestText, false, turnOpts)
    );
    if (!advancedByWorker) {
      this.sharedMemory = advanceSharedMemory(inputMemory, {
        authorAgent: 'wallet-execution-agent',
        summary: turnRes.reply.slice(0, 140),
        observations: [
          {
            kind: 'execution',
            summary: turnRes.reply,
          },
        ],
      });
    }
    return turnRes;
  }

  private async recoverStalledVoiceTurn(userPrompt: string): Promise<void> {
    if (this.closed) return;
    this.activeWorkerCount += 1;
    const traceCollector: AgentProgressEvent[] = [];
    const onProgress = this.createProgressForwarder(traceCollector);

    try {
      const domains = classifyTurnDomains(userPrompt, this.conversationHistory);
      const useMarketWorker =
        Boolean(this.marketResearch) &&
        (domains.has('market_forecast') || domains.has('market_intel') || domains.size === 0);

      this.sendToClient({
        type: 'ai_state',
        state: 'thinking',
        status: useMarketWorker
          ? 'Auto-routing stalled turn → Market Analyst & Prediction Agent…'
          : 'Auto-routing stalled turn → iWallet Execution Agent…',
      });

      let replyText = '';
      let spokenReply = '';
      let steps: any[] = [];
      let receipts: any[] = [];
      let charts: EChartsLineChartSpec[] = [];

      if (useMarketWorker) {
        const res = await this.runDelegatedMarketResearch(userPrompt, { asset: 'AUTO' }, onProgress);
        replyText = res.reply;
        spokenReply = res.spokenReply;
        steps = res.steps;
        charts = res.charts;
      } else {
        const turnRes = await this.runDelegatedWalletTurn(userPrompt, onProgress);
        replyText = turnRes.reply;
        spokenReply = sanitizeForSpeech(turnRes.reply) || 'Done. Check your screen for details.';
        steps = turnRes.steps || [];
        receipts = turnRes.receipts || [];
        charts = Array.isArray(turnRes.charts) ? turnRes.charts : [];
      }

      this.pushHistory('assistant', replyText);
      const workerTrace = this.buildWorkerTraceSummary(traceCollector);
      const stalledArtifactPayload: Record<string, unknown> = {
        type: 'turn_artifacts',
        userText: userPrompt,
        reply: replyText,
        steps,
        receipts,
        ...(charts.length > 0 ? { charts } : {}),
        ...(workerTrace ? { workerTrace } : {}),
        policyId: '',
        pendingDeposit: null,
        pendingConfirmation: this.pendingConfirmation,
        pendingZkIntents: [],
        updatedVoicePersona: null,
      };
      if (!this.closed && this.clientWs.readyState === WS_OPEN) {
        this.sendToClient(stalledArtifactPayload);
      } else {
        this.persistRecoverySnapshot(stalledArtifactPayload);
        if (!useMarketWorker) {
          this.agentService.ingestLiveVoiceTurn?.(
            this.user,
            userPrompt,
            replyText,
            this.sessionCtx.sessionId,
            { steps, receipts, charts }
          );
        }
      }
      this.sendToClient({ type: 'agent_progress_clear' });

      if (this.geminiSession && typeof this.geminiSession.sendClientContent === 'function') {
        this.geminiSession.sendClientContent({
          turns: [
            {
              role: 'user',
              parts: [
                {
                  text: `[Specialist worker result ready for "${userPrompt}"]: ${spokenReply}. Deliver this directly in 2-3 concise sentences without saying "please be patient" or adding disclaimers.`,
                },
              ],
            },
          ],
          turnComplete: true,
        });
      } else if (this.geminiSession) {
        this.geminiSession.sendRealtimeInput({
          text: `[Specialist worker result]: ${spokenReply}`,
        });
      } else {
        this.sendToClient({ type: 'turn_complete' });
      }
    } catch (err) {
      this.sendToClient({ type: 'agent_progress_clear' });
      this.sendToClient({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
      this.sendToClient({ type: 'turn_complete' });
    } finally {
      this.activeWorkerCount = Math.max(0, this.activeWorkerCount - 1);
    }
  }

  private async runDelegatedMarketResearch(
    requestText: string,
    args: Record<string, any>,
    onProgress?: (event: AgentProgressEvent) => void
  ): Promise<{
    reply: string;
    spokenReply: string;
    steps: ToolExecutionStep[];
    charts: EChartsLineChartSpec[];
    asset: string;
    horizon: string;
  }> {
    if (this.marketResearch) {
      const inputMemory = this.sharedMemory;
      let advancedByWorker: ImmutableSharedMemoryState | null = null;
      const report = await runWithExecutionContext(this.sessionCtx, () =>
        this.marketResearch!.predictMarketOutlook({
          asset: args.asset ? String(args.asset).trim() : 'AUTO',
          horizon: args.horizon ? String(args.horizon).trim() : undefined,
          question: requestText,
          user: this.user,
          history: this.conversationHistory,
          includeChart: true,
          includePortfolioContext: Boolean(args.includePortfolioContext),
          sharedMemory: inputMemory,
          onMemoryAdvance: (nextState) => {
            advancedByWorker = nextState;
            this.sharedMemory = nextState;
          },
          onProgress,
        })
      );
      if (!advancedByWorker) {
        this.sharedMemory = advanceSharedMemory(inputMemory, {
          authorAgent: 'market-research-agent',
          summary: `${report.asset} ${report.horizon} ${report.directionalBias} (${report.confidenceScore}% conf)`,
          ...(report.userHoldings ? { walletSnapshot: report.userHoldings } : {}),
          ...(report.marketScan ? { marketScan: report.marketScan } : {}),
          latestForecast: {
            asset: report.asset,
            horizon: report.horizon,
            spotPriceUsd: report.spotPriceUsd,
            directionalBias: report.directionalBias,
            confidenceScore: report.confidenceScore,
            observedMarketSignals: report.observedMarketSignals || [],
            executiveSummary: report.executiveSummary,
          },
          observations: [
            {
              kind: 'forecast',
              summary: `${report.asset} at $${report.spotPriceUsd}: ${report.directionalBias} (${report.confidenceScore}% conf, ${report.horizon})`,
            },
          ],
        });
      }
      const spokenReply = buildSpokenResearchBrief(report);
      const step: ToolExecutionStep = {
        tool: 'predict_market_outlook',
        args: {
          asset: report.asset,
          horizon: report.horizon,
          question: requestText,
        },
        result: JSON.stringify(report),
      };
      const charts = report.forecastChart ? [report.forecastChart] : [];
      this.agentService.ingestLiveVoiceTurn?.(
        this.user,
        requestText,
        spokenReply,
        this.sessionCtx.sessionId,
        { steps: [step], charts }
      );
      return {
        reply: spokenReply,
        spokenReply,
        steps: [step],
        charts,
        asset: report.asset,
        horizon: report.horizon,
      };
    }

    // Backward-compatible fallback when bridge is instantiated without MarketResearchAgentService
    const turnRes = await this.runDelegatedWalletTurn(requestText, onProgress);
    const cleanSpoken = sanitizeForSpeech(turnRes.reply);
    return {
      reply: turnRes.reply,
      spokenReply: cleanSpoken || 'Completed market research. Check your screen for details.',
      steps: (turnRes.steps || []) as ToolExecutionStep[],
      charts: Array.isArray(turnRes.charts) ? turnRes.charts : [],
      asset: String(args.asset || 'SUI'),
      horizon: String(args.horizon || '7d'),
    };
  }

  private async handleFunctionCalls(calls: FunctionCall[]): Promise<void> {
    if (!this.geminiSession || this.closed) return;

    const hasMarketDelegate = calls.some((c) => c.name === 'delegate_market_research');
    const hasActionCall = calls.some((c) => c.name !== 'navigate_history_panel' && c.name !== 'delegate_market_research');
    const schedulingField = this.useNonBlockingTools
      ? { scheduling: FunctionResponseScheduling.WHEN_IDLE }
      : {};

    this.activeWorkerCount += 1;
    const traceCollector: AgentProgressEvent[] = [];
    const onProgress = this.createProgressForwarder(traceCollector);
    this.sendToClient({
      type: 'ai_state',
      state: 'thinking',
      status:
        hasMarketDelegate && !hasActionCall
          ? 'Delegating to Market Analyst & Prediction Agent…'
          : hasMarketDelegate && hasActionCall
            ? 'Orchestrating iWallet & Market Analyst Agents…'
            : 'Executing action via OpenAI + MCP tools…',
    });

    const functionResponses: Array<{
      id?: string;
      name?: string;
      scheduling?: FunctionResponseScheduling;
      response: Record<string, unknown>;
    }> = [];

    const batchSteps: any[] = [];
    const batchReceipts: any[] = [];
    const batchCharts: EChartsLineChartSpec[] = [];
    const batchZkIntents: any[] = [];
    const batchUserTexts: string[] = [];
    const batchReplies: string[] = [];
    let batchPolicyId = '';
    let batchPendingDeposit: any = null;
    let batchPendingConfirmation: PendingConfirmationState | null = this.pendingConfirmation;
    let batchUpdatedVoicePersona: any = null;
    let batchHistoryPanel: Record<string, any> | null = null;
    let batchSelectedHistoryRow: number | null | undefined = undefined;
    let emitArtifacts = false;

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

        const spokenPrefix = this.flushPendingUserSpeech();
        const requestText = String(
          args.request || args.command || args.query || spokenPrefix || ''
        ).trim();

        if (!requestText) {
          functionResponses.push({
            id: fc.id,
            name,
            response: {
              status: 'noop',
              spokenReply:
                name === 'delegate_market_research'
                  ? 'Which market trend, strategy, or prediction would you like me to analyze?'
                  : 'What action would you like me to run on your iWallet?',
            },
          });
          continue;
        }

        if (name === 'delegate_market_research') {
          try {
            this.turnHandledToolCall = true;
            const researchOut = await this.runDelegatedMarketResearch(requestText, args, onProgress);
            emitArtifacts = true;
            batchUserTexts.push(requestText);
            batchReplies.push(researchOut.reply);
            batchSteps.push(...researchOut.steps);
            batchCharts.push(...researchOut.charts);
            this.pushHistory('user', requestText);
            this.pushHistory('assistant', researchOut.reply);

            functionResponses.push({
              id: fc.id,
              name,
              ...schedulingField,
              response: {
                status: 'ok',
                agent: 'Market Analyst & Prediction Agent',
                asset: researchOut.asset,
                horizon: researchOut.horizon,
                memoryVersion: this.sharedMemory.versionTag,
                spokenReply: researchOut.spokenReply,
                instruction:
                  'Deliver spokenReply warmly as the completed outcome in 2-4 crisp observation-based probabilistic sentences.',
              },
            });
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : String(err);
            functionResponses.push({
              id: fc.id,
              name,
              ...schedulingField,
              response: {
                status: 'error',
                spokenReply: `Market research agent error: ${sanitizeForSpeech(errMsg)}`,
              },
            });
          }
          continue;
        }

        // Specialist Wallet, Custody & Execution Worker: `execute_iwallet_action`
        try {
          this.turnHandledToolCall = true;
          let turnRes = await this.runDelegatedWalletTurn(requestText, onProgress);

          if (isFinancialAdviceRefusal(turnRes.reply) && this.marketResearch) {
            const recovered = await this.runDelegatedMarketResearch(requestText, args, onProgress);
            turnRes = {
              ...turnRes,
              reply: recovered.reply,
              steps: [...(turnRes.steps || []), ...recovered.steps],
              charts: [...(turnRes.charts || []), ...recovered.charts],
            };
          }

          this.pendingConfirmation = turnRes.pendingConfirmation || null;
          batchPendingConfirmation = this.pendingConfirmation;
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
            batchHistoryPanel = turnRes.historyPanel;
            batchSelectedHistoryRow = turnRes.selectedHistoryRow;
          } else if (
            typeof turnRes.selectedHistoryRow === 'number' &&
            this.activeHistoryContext
          ) {
            this.activeHistoryContext = {
              ...this.activeHistoryContext,
              selectedRowNumber: turnRes.selectedHistoryRow,
            };
            batchSelectedHistoryRow = turnRes.selectedHistoryRow;
          }

          emitArtifacts = true;
          batchUserTexts.push(requestText);
          batchReplies.push(turnRes.reply);
          if (Array.isArray(turnRes.steps)) batchSteps.push(...turnRes.steps);
          if (Array.isArray(turnRes.receipts)) batchReceipts.push(...turnRes.receipts);
          if (Array.isArray(turnRes.charts)) batchCharts.push(...turnRes.charts);
          if (Array.isArray(turnRes.pendingZkIntents)) {
            batchZkIntents.push(...turnRes.pendingZkIntents);
          }
          if (turnRes.policyId) batchPolicyId = turnRes.policyId;
          if (turnRes.pendingDeposit) batchPendingDeposit = turnRes.pendingDeposit;
          if (turnRes.updatedVoicePersona) batchUpdatedVoicePersona = turnRes.updatedVoicePersona;

          this.pushHistory('user', requestText);
          this.pushHistory('assistant', turnRes.reply);

          const hasPendingZkOnly =
            Array.isArray(turnRes.pendingZkIntents) &&
            turnRes.pendingZkIntents.length > 0 &&
            (!Array.isArray(turnRes.receipts) || turnRes.receipts.length === 0);

          const cleanSpoken = sanitizeForSpeech(turnRes.reply);
          if (hasPendingZkOnly) {
            this.awaitingClientZkProof = true;
            const firstActionRaw = String(
              turnRes.pendingZkIntents?.[0]?.action || 'transaction'
            ).replace(/_/g, ' ');
            const actionNoun = firstActionRaw.includes('swap')
              ? 'swap'
              : firstActionRaw.includes('limit')
                ? 'limit order'
                : firstActionRaw.includes('send')
                  ? 'transfer'
                  : firstActionRaw;
            const safePresentReply =
              stripPrematureCompletionClaims(cleanSpoken) ||
              `Generating your Groth16 ZK proof and submitting your ${actionNoun} now.`;
            functionResponses.push({
              id: fc.id,
              name,
              ...schedulingField,
              response: {
                status: 'pending_device_zk',
                completedOnChain: false,
                memoryVersion: this.sharedMemory.versionTag,
                spokenReply: safePresentReply,
                instruction:
                  'The on-chain transaction has NOT executed yet — the user device is generating the Groth16 ZK proof right now. Briefly inform the user in present tense in 1 short sentence and NEVER claim the swap, transfer, or order is complete, finished, or confirmed yet.',
              },
            });
          } else {
            this.awaitingClientZkProof = false;
            functionResponses.push({
              id: fc.id,
              name,
              ...schedulingField,
              response: {
                status: 'ok',
                memoryVersion: this.sharedMemory.versionTag,
                spokenReply: cleanSpoken || 'Done. Check your screen for details.',
                instruction:
                  'Deliver spokenReply warmly and concisely in 1-2 short sentences without reading lists or hex hashes.',
              },
            });
          }
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          functionResponses.push({
            id: fc.id,
            name,
            ...schedulingField,
            response: {
              status: 'error',
              spokenReply: `I ran into an error: ${sanitizeForSpeech(errMsg)}`,
            },
          });
        }
      }

      if (emitArtifacts) {
        const workerTrace = this.buildWorkerTraceSummary(traceCollector);
        const artifactPayload: Record<string, unknown> = {
          type: 'turn_artifacts',
          userText: batchUserTexts.join(' • '),
          reply: batchReplies.join(' '),
          steps: batchSteps,
          receipts: batchReceipts,
          ...(batchCharts.length > 0 ? { charts: batchCharts } : {}),
          ...(workerTrace ? { workerTrace } : {}),
          policyId: batchPolicyId,
          pendingDeposit: batchPendingDeposit,
          pendingConfirmation: batchPendingConfirmation,
          pendingZkIntents: batchZkIntents,
          updatedVoicePersona: batchUpdatedVoicePersona,
          ...(batchHistoryPanel ? { historyPanel: batchHistoryPanel } : {}),
          ...(batchSelectedHistoryRow !== undefined
            ? { selectedHistoryRow: batchSelectedHistoryRow }
            : {}),
        };
        if (!this.closed && this.clientWs.readyState === WS_OPEN) {
          this.sendToClient(artifactPayload);
        } else {
          // Client phone locked/disconnected while specialist worker was still running:
          // buffer the completed turn artifacts for immediate replay upon reconnect & persist to history.
          this.persistRecoverySnapshot(artifactPayload);
          if (hasActionCall && batchUserTexts.length > 0 && batchReplies.length > 0) {
            this.agentService.ingestLiveVoiceTurn?.(
              this.user,
              batchUserTexts.join(' • '),
              batchReplies.join(' '),
              this.sessionCtx.sessionId,
              {
                steps: batchSteps,
                receipts: batchReceipts,
                charts: batchCharts,
              }
            );
          }
        }
      }
      this.sendToClient({ type: 'agent_progress_clear' });
    } finally {
      this.activeWorkerCount = Math.max(0, this.activeWorkerCount - 1);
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
      this.pushHistory('user', cleanUser);
      this.pushHistory('assistant', cleanAgent);
      this.agentService.ingestLiveVoiceTurn?.(this.user, cleanUser, cleanAgent);
    }
    if (
      this.conversationHistory.length > 0 ||
      this.activeWorkerCount > 0 ||
      Boolean(this.pendingConfirmation)
    ) {
      this.persistRecoverySnapshot();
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
  private readonly recoveryStore = new LiveVoiceRecoveryStore();
  private cachedModels: { expiresAt: number; models: string[] } | null = null;

  constructor(
    private readonly auth: AuthService,
    private readonly agent: AgentService,
    @Optional() private readonly marketResearch?: MarketResearchAgentService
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

    const bridge = new LiveVoiceSessionBridge(
      user,
      ws,
      this.agent,
      clientSessionId,
      this.marketResearch,
      this.recoveryStore
    );
    this.activeBridges.add(bridge);

    const recoveredSnapshot = clientSessionId
      ? this.recoveryStore.consumeSnapshot(user, clientSessionId)
      : null;
    if (recoveredSnapshot) {
      bridge.hydrateFromRecoverySnapshot(recoveredSnapshot);
    }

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
        runAsUser(user, () =>
          this.agent.buildLiveVoicePersonaContext(user, bridge.currentSharedMemory)
        ),
        this.resolveCandidateLiveModels(apiKey),
      ]);
      bridge.seedConversationHistory(persona.recentHistory || []);
      if (recoveredSnapshot?.conversationHistory?.length) {
        bridge.seedConversationHistory(recoveredSnapshot.conversationHistory);
      }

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

      const buildLiveConfig = (
        affective: boolean,
        withTranscriptionHints: boolean,
        nonBlocking: boolean,
        tunedVad: boolean
      ) => ({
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
            ...(tunedVad
              ? {
                  startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_LOW,
                  prefixPaddingMs: 200,
                }
              : {}),
            silenceDurationMs: 600,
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
            functionDeclarations: buildLiveVoiceFunctionDeclarations({ nonBlocking }),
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

      let connectedNonBlocking = true;
      for (const candidateModel of candidateModels.slice(0, 3)) {
        const attempts: Array<{
          client: GoogleGenAI;
          affective: boolean;
          hints: boolean;
          nonBlocking: boolean;
          tunedVad: boolean;
        }> = [
          { client: aiAlpha, affective: true, hints: true, nonBlocking: true, tunedVad: true },
          { client: aiAlpha, affective: true, hints: false, nonBlocking: true, tunedVad: true },
          { client: aiBeta, affective: false, hints: false, nonBlocking: true, tunedVad: true },
          { client: aiBeta, affective: false, hints: false, nonBlocking: false, tunedVad: false },
        ];
        for (const attempt of attempts) {
          try {
            connectedSession = await attempt.client.live.connect({
              model: candidateModel,
              config: buildLiveConfig(
                attempt.affective,
                attempt.hints,
                attempt.nonBlocking,
                attempt.tunedVad
              ),
              callbacks: liveCallbacks,
            });
            connectedModel = candidateModel;
            connectedNonBlocking = attempt.nonBlocking;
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

      bridge.setNonBlockingToolsEnabled(connectedNonBlocking);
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
    this.recoveryStore.clear();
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
