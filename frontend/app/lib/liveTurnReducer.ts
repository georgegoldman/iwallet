/**
 * Pure reducers for the live-voice chat transcript.
 *
 * One voice command must always render as exactly ONE user bubble + ONE agent bubble, no matter in
 * which order Gemini's input transcript, the worker's `turn_artifacts`, the spoken output transcript,
 * a session-resume replay, or a server `chat_updated` sync arrive. Turn identity is the worker
 * `artifactId`: the agent bubble id is `${artifactId}:a` and its user bubble id is `${artifactId}:u`
 * (the server persists with the same ids, see `AgentTurnOptions.turnId`).
 */

export interface LiveChatMessage {
  id?: string;
  role: 'user' | 'agent';
  text: string;
  createdAtMs?: number;
  timestamp?: string;
  steps?: any[];
  receipts?: any[];
  charts?: any[];
  nftArtStudio?: any;
  a2uiSurfaces?: any[];
  workerTrace?: any;
  pendingZkIntentId?: string;
  hasPendingAction?: boolean;
  liveExecutionOwned?: boolean;
  fromLiveTool?: boolean;
  animateReveal?: boolean;
  [key: string]: any;
}

export interface TurnArtifactsInput {
  artifactId: string;
  userText?: string;
  reply: string;
  steps?: any[];
  receipts?: any[];
  charts?: any[];
  nftArtStudio?: any;
  a2uiSurfaces?: any[];
  workerTrace?: any;
  pendingZkIntentId?: string;
  hasPendingAction?: boolean;
}

interface ReducerOpts {
  /** Display timestamp (e.g. `2:49 PM`) for newly created bubbles. */
  ts?: string;
  makeId?: () => string;
  /** True when the model utterance arrived while an orchestrated worker is still in flight. */
  workerPending?: boolean;
}

const STABLE_ID_RE = /:(?:u|a)$/;
const BALANCE_TOOLS = new Set(['get_agent_wallet_assets', 'get_wallet_balance']);
const SAME_TURN_USER_LOOKBACK_MS = 120_000;
const REUSE_AGENT_BUBBLE_MS = 60_000;
const LATE_TRANSCRIPT_MS = 15_000;
const DUPLICATE_USER_WINDOW_MS = 10_000;

export const liveTurnUserId = (artifactId: string) => `${artifactId}:u`;
export const liveTurnAgentId = (artifactId: string) => `${artifactId}:a`;

const hasStableId = (m: LiveChatMessage | undefined): boolean =>
  Boolean(m && typeof m.id === 'string' && STABLE_ID_RE.test(m.id));

const norm = (t: unknown): string =>
  String(t ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, ' ')
    .trim();

const hasAuthoritativeTool = (m: LiveChatMessage): boolean =>
  Array.isArray(m.steps) &&
  m.steps.some((s) => {
    const tool = String(s?.tool || '');
    return (
      BALANCE_TOOLS.has(tool) ||
      tool.startsWith('solana_') ||
      tool.startsWith('near_intents_')
    );
  });

function defaultMakeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `msg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/** Spoken user words became final. */
export function applyFinalInputTranscript<T extends LiveChatMessage>(
  prev: T[],
  text: string,
  nowMs: number,
  opts: ReducerOpts = {}
): T[] {
  const clean = String(text || '').trim();
  if (!clean) return prev;

  // Same words already committed for this still-unanswered utterance -> ignore the replay.
  for (let i = prev.length - 1; i >= 0; i--) {
    const m = prev[i]!;
    if (m.role === 'agent') break;
    if (norm(m.text) === norm(clean) && nowMs - (m.createdAtMs ?? 0) <= DUPLICATE_USER_WINDOW_MS) {
      return prev;
    }
    break;
  }

  // The worker already answered (tool call fired before the transcript finalized) and no user bubble
  // precedes that answer: slot the spoken words in BEFORE it so the turn reads user -> agent.
  const last = prev[prev.length - 1];
  const before = prev[prev.length - 2];
  if (
    last &&
    last.role === 'agent' &&
    hasStableId(last) &&
    (!before || before.role !== 'user') &&
    nowMs - (last.createdAtMs ?? 0) <= LATE_TRANSCRIPT_MS
  ) {
    const turn = String(last.id).replace(STABLE_ID_RE, '');
    const beforeMs =
      before && typeof before.createdAtMs === 'number' && Number.isFinite(before.createdAtMs)
        ? before.createdAtMs
        : 0;
    const rawAgentMs = last.createdAtMs ?? nowMs;
    const userMs = Math.max(beforeMs + 1, Math.min(nowMs, rawAgentMs - 1));
    const adjustedAgentMs = Math.max(rawAgentMs, userMs + 1);
    const userMsg = {
      id: liveTurnUserId(turn),
      role: 'user',
      text: clean,
      createdAtMs: userMs,
      ...(opts.ts ? { timestamp: opts.ts } : {}),
    } as unknown as T;
    const adjustedLast =
      adjustedAgentMs !== last.createdAtMs
        ? ({ ...last, createdAtMs: adjustedAgentMs } as T)
        : last;
    return [...prev.slice(0, -1), userMsg, adjustedLast];
  }

  const prevLastMs =
    last && typeof last.createdAtMs === 'number' && Number.isFinite(last.createdAtMs)
      ? last.createdAtMs
      : 0;
  const monotonicMs = Math.max(nowMs, prevLastMs + 1);
  const makeId = opts.makeId ?? defaultMakeId;
  return [
    ...prev,
    {
      id: makeId(),
      role: 'user',
      text: clean,
      createdAtMs: monotonicMs,
      ...(opts.ts ? { timestamp: opts.ts } : {}),
    } as unknown as T,
  ];
}

/** Gemini's spoken reply became final. Never creates a second agent bubble for the same turn. */
export function applyFinalOutputTranscript<T extends LiveChatMessage>(
  prev: T[],
  text: string,
  nowMs: number,
  opts: ReducerOpts = {}
): T[] {
  const finalText = String(text || '').trim();
  if (!finalText) return prev;

  const lastIdx = prev.length - 1;
  const last = prev[lastIdx];

  if (last && last.role === 'agent') {
    const hasReceipts = Array.isArray(last.receipts) && last.receipts.length > 0;
    const hasInteractiveUi =
      (Array.isArray(last.a2uiSurfaces) && last.a2uiSurfaces.length > 0) ||
      Boolean(last.nftArtStudio);
    const sameTurnBubble =
      hasStableId(last) && nowMs - (last.createdAtMs ?? nowMs) <= SAME_TURN_USER_LOOKBACK_MS;

    // Authoritative live-chain balance / Solana / NEAR Intents replies, interactive A2UI/Studio
    // captions, pending action prompts, and client-owned live execution progress/error bubbles
    // stay verbatim and are NEVER overwritten by Gemini Live's shorter spoken summary.
    if (
      (last.liveExecutionOwned ||
        last.hasPendingAction ||
        hasAuthoritativeTool(last) ||
        (hasInteractiveUi && Boolean(last.text?.trim()))) &&
      (last.liveExecutionOwned || last.fromLiveTool || sameTurnBubble)
    ) {
      const updated = [...prev];
      updated[lastIdx] = {
        ...last,
        createdAtMs: last.createdAtMs ?? nowMs,
        fromLiveTool: false,
        animateReveal: false,
      };
      return updated;
    }

    if (hasReceipts && (sameTurnBubble || (opts.ts && last.timestamp === opts.ts))) {
      // Confirmed receipt bubble already represents this turn: skip the redundant spoken echo.
      return prev;
    }

    if (
      !hasReceipts &&
      (last.fromLiveTool ||
        last.pendingZkIntentId ||
        sameTurnBubble ||
        (opts.ts && last.timestamp === opts.ts) ||
        (opts.workerPending &&
          !hasStableId(last) &&
          nowMs - (last.createdAtMs ?? nowMs) <= SAME_TURN_USER_LOOKBACK_MS))
    ) {
      const updated = [...prev];
      updated[lastIdx] = {
        ...last,
        createdAtMs: last.createdAtMs ?? nowMs,
        text: finalText,
        timestamp: last.timestamp || opts.ts,
        fromLiveTool: false,
        animateReveal: false,
      };
      return updated;
    }

    if (!hasStableId(last) && norm(last.text) === norm(finalText) && !hasReceipts) {
      return prev;
    }
  }

  const prevLastMs =
    last && typeof last.createdAtMs === 'number' && Number.isFinite(last.createdAtMs)
      ? last.createdAtMs
      : 0;
  const monotonicMs = Math.max(nowMs, prevLastMs + 1);
  const makeId = opts.makeId ?? defaultMakeId;
  return [
    ...prev,
    {
      id: makeId(),
      role: 'agent',
      text: finalText,
      createdAtMs: monotonicMs,
      ...(opts.ts ? { timestamp: opts.ts } : {}),
      animateReveal: false,
    } as unknown as T,
  ];
}

/** Worker finished (or a resume / refresh replays it): attach it to the ONE bubble of that turn. */
export function applyTurnArtifacts<T extends LiveChatMessage>(
  prev: T[],
  payload: TurnArtifactsInput,
  nowMs: number,
  opts: ReducerOpts = {}
): T[] {
  const artifactId = String(payload.artifactId || '').trim();
  if (!artifactId) return prev;

  const steps = Array.isArray(payload.steps) ? payload.steps : [];
  const receipts = Array.isArray(payload.receipts) ? payload.receipts : [];
  const charts = Array.isArray(payload.charts) ? payload.charts : [];
  const nftArtStudio =
    payload.nftArtStudio && payload.nftArtStudio.kind === 'nft_art_studio'
      ? payload.nftArtStudio
      : undefined;
  const a2uiSurfaces =
    Array.isArray(payload.a2uiSurfaces) && payload.a2uiSurfaces.length > 0
      ? payload.a2uiSurfaces
      : undefined;
  const pendingZkIntentId = payload.pendingZkIntentId || undefined;
  const renderable =
    receipts.length > 0 ||
    charts.length > 0 ||
    Boolean(nftArtStudio) ||
    Boolean(a2uiSurfaces) ||
    Boolean(pendingZkIntentId) ||
    Boolean(payload.hasPendingAction) ||
    steps.length > 0 ||
    Boolean(String(payload.reply || '').trim());
  if (!renderable) return prev;

  const aId = liveTurnAgentId(artifactId);
  const uId = liveTurnUserId(artifactId);
  const list: T[] = [...prev];

  let agentIdx = list.findIndex((m) => m.id === aId);
  if (agentIdx >= 0) {
    // Replay / server row that arrived first: update in place, keep what the user already sees.
    const existing = list[agentIdx]!;
    list[agentIdx] = {
      ...existing,
      id: aId,
      text: existing.liveExecutionOwned || existing.text?.trim() ? existing.text : payload.reply,
      createdAtMs: existing.createdAtMs ?? nowMs,
      steps: steps.length > 0 ? steps : existing.steps,
      receipts: receipts.length > 0 ? receipts : existing.receipts,
      charts: charts.length > 0 ? charts : existing.charts,
      ...(nftArtStudio ? { nftArtStudio } : existing.nftArtStudio ? { nftArtStudio: existing.nftArtStudio } : {}),
      ...(a2uiSurfaces ? { a2uiSurfaces } : existing.a2uiSurfaces ? { a2uiSurfaces: existing.a2uiSurfaces } : {}),
      ...(payload.workerTrace ? { workerTrace: payload.workerTrace } : {}),
      ...(pendingZkIntentId ? { pendingZkIntentId } : {}),
      ...(payload.hasPendingAction ? { hasPendingAction: true } : {}),
      fromLiveTool: true,
    };
  } else {
    const last = list[list.length - 1];
    if (
      last &&
      last.role === 'agent' &&
      !hasStableId(last) &&
      nowMs - (last.createdAtMs ?? nowMs) <= REUSE_AGENT_BUBBLE_MS
    ) {
      // Spoken preamble / early output bubble of this same turn: upgrade it, don't add a second one.
      agentIdx = list.length - 1;
      list[agentIdx] = {
        ...last,
        id: aId,
        text: last.liveExecutionOwned ? last.text : payload.reply || last.text,
        createdAtMs: last.createdAtMs ?? nowMs,
        steps: steps.length > 0 ? steps : last.steps,
        receipts: receipts.length > 0 ? receipts : last.receipts,
        charts: charts.length > 0 ? charts : last.charts,
        ...(nftArtStudio ? { nftArtStudio } : last.nftArtStudio ? { nftArtStudio: last.nftArtStudio } : {}),
        ...(a2uiSurfaces ? { a2uiSurfaces } : last.a2uiSurfaces ? { a2uiSurfaces: last.a2uiSurfaces } : {}),
        ...(payload.workerTrace ? { workerTrace: payload.workerTrace } : {}),
        ...(pendingZkIntentId ? { pendingZkIntentId } : {}),
        ...(payload.hasPendingAction ? { hasPendingAction: true } : {}),
        animateReveal: false,
        fromLiveTool: true,
      };
    } else {
      const prevTailMs =
        last && typeof last.createdAtMs === 'number' && Number.isFinite(last.createdAtMs)
          ? last.createdAtMs
          : 0;
      const monotonicAgentMs = Math.max(nowMs, prevTailMs + 1);
      const makeAgent = {
        id: aId,
        role: 'agent',
        text: payload.reply,
        createdAtMs: monotonicAgentMs,
        ...(opts.ts ? { timestamp: opts.ts } : {}),
        steps,
        ...(receipts.length > 0 ? { receipts } : {}),
        ...(charts.length > 0 ? { charts } : {}),
        ...(nftArtStudio ? { nftArtStudio } : {}),
        ...(a2uiSurfaces ? { a2uiSurfaces } : {}),
        ...(payload.workerTrace ? { workerTrace: payload.workerTrace } : {}),
        ...(pendingZkIntentId ? { pendingZkIntentId } : {}),
        ...(payload.hasPendingAction ? { hasPendingAction: true } : {}),
        animateReveal: true,
        fromLiveTool: true,
      } as unknown as T;
      list.push(makeAgent);
      agentIdx = list.length - 1;
    }
  }

  // --- user bubble of the same turn -------------------------------------------------------------
  const stampedIdx = list.findIndex((m) => m.id === uId);
  if (stampedIdx >= 0) {
    // Server row exists; fold a late local transcript bubble (unstamped, after it) into it.
    const stamped = list[stampedIdx]!;
    for (let k = list.length - 1; k > stampedIdx; k--) {
      const cand = list[k]!;
      if (
        cand.role === 'user' &&
        !hasStableId(cand) &&
        Math.abs((cand.createdAtMs ?? nowMs) - (stamped.createdAtMs ?? nowMs)) <=
          REUSE_AGENT_BUBBLE_MS
      ) {
        list[stampedIdx] = { ...stamped, text: cand.text?.trim() ? cand.text : stamped.text };
        list.splice(k, 1);
        if (k <= agentIdx) agentIdx -= 1;
        break;
      }
    }
    return list;
  }

  const agentTime = list[agentIdx]?.createdAtMs ?? nowMs;
  for (let k = agentIdx - 1; k >= 0; k--) {
    const cand = list[k]!;
    if (cand.role === 'agent') break;
    if (cand.role === 'user' && !hasStableId(cand)) {
      if (agentTime - (cand.createdAtMs ?? agentTime) <= SAME_TURN_USER_LOOKBACK_MS) {
        const userMs = cand.createdAtMs ?? Math.max(1, agentTime - 1);
        list[k] = { ...cand, id: uId, createdAtMs: userMs };
        // Guarantee strict +1ms split-millisecond ordering: user prompt ALWAYS precedes its agent reply
        if (list[agentIdx] && (list[agentIdx]!.createdAtMs ?? 0) <= userMs) {
          list[agentIdx] = { ...list[agentIdx]!, createdAtMs: userMs + 1 };
        }
      }
      break;
    }
  }
  return list;
}
