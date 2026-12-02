export interface LiveAgentProgressEvent {
  runId: string;
  worker: 'market-research-agent' | 'wallet-execution-agent';
  workerLabel: string;
  stageId: string;
  label: string;
  detail?: string;
  status: 'running' | 'done' | 'error';
  cancellable?: boolean;
  memoryVersion?: string;
  startedAtMs: number;
  elapsedMs: number;
}

export interface LiveWorkerProgressRun {
  workerLabel: string;
  memoryVersion?: string;
  startedAtMs: number;
  steps: LiveAgentProgressEvent[];
}

export interface LiveWorkerTraceSummary {
  workerLabel: string;
  elapsedMs: number;
  stepsCount: number;
  memoryVersion?: string;
  memoryLineage?: string[];
  memoryHash?: string;
  stages: Array<{
    label: string;
    detail?: string;
    status: 'running' | 'done' | 'error';
  }>;
}

/**
 * Merges incoming real-time backend worker milestone events into the active UI progress run.
 */
export function reduceLiveWorkerProgressRun(
  prev: LiveWorkerProgressRun | null,
  event: LiveAgentProgressEvent
): LiveWorkerProgressRun {
  if (!prev) {
    return {
      workerLabel: event.workerLabel,
      ...(event.memoryVersion ? { memoryVersion: event.memoryVersion } : {}),
      startedAtMs: event.startedAtMs || Date.now(),
      steps: [event],
    };
  }
  const steps = [...prev.steps];
  const existingIdx = steps.findIndex(
    (s) => s.runId === event.runId && s.stageId === event.stageId
  );
  if (existingIdx >= 0) {
    steps[existingIdx] = event;
  } else {
    steps.push(event);
  }
  const memoryVersion = event.memoryVersion || prev.memoryVersion;
  return {
    workerLabel: event.workerLabel || prev.workerLabel,
    ...(memoryVersion ? { memoryVersion } : {}),
    startedAtMs: prev.startedAtMs,
    steps,
  };
}

/**
 * Avoids overwriting `'speaking'` with `'thinking'` while Gemini's handoff speech audio
 * continues playing through the Web Audio queue.
 */
export function shouldDeferThinkingUiState(
  nextState: string,
  isAudioPlaying: boolean
): boolean {
  return nextState === 'thinking' && isAudioPlaying;
}

/**
 * Keeps the Worker Activity Card visible across a mid-task `turn_complete` when the
 * backend indicates background worker tasks are still in flight.
 */
export function shouldClearWorkerProgressOnTurnComplete(msg: {
  workerPending?: boolean;
}): boolean {
  return !msg.workerPending;
}

export interface LiveStatusDiagnostics {
  backendUrl: string;
  reachable: boolean;
  httpStatus: number | null;
  reason: string | null;
  environment: string | null;
  commitSha: string | null;
  matchedEnvKeys?: string[] | null;
}

/** Returns true when running on a local loopback hostname. */
export function isLocalBrowserHost(hostname?: string | null): boolean {
  const h = String(hostname || '').trim().toLowerCase();
  return h === 'localhost' || h === '127.0.0.1';
}

/**
 * Formats an actionable, environment-appropriate diagnostic message when
 * `/api/live-voice/status` is unreachable or reports `available: false`.
 */
export function formatLiveVoiceUnavailableMessage(
  diag: LiveStatusDiagnostics,
  isLocalHost: boolean
): string {
  const originLabel = diag.backendUrl || 'backend';
  if (!diag.reachable) {
    if (diag.httpStatus === 404) {
      return isLocalHost
        ? 'Backend (:3001) does not expose /api/live-voice/status (404) — restart or update backend.'
        : `Live backend (${originLabel}) returned 404 for /api/live-voice/status — verify Railway is deploying the dev branch.`;
    }
    if (isLocalHost) {
      return 'Backend (:3001) is starting or offline — start backend to use Gemini Live voice.';
    }
    return diag.httpStatus
      ? `Live voice backend (${originLabel}) returned HTTP ${diag.httpStatus}.`
      : `Cannot reach live voice backend (${originLabel}) — check Railway status and CORS.`;
  }

  const shaNote = diag.commitSha ? ` [build ${diag.commitSha}]` : '';
  if (isLocalHost && diag.environment !== 'production') {
    return 'Set GEMINI_API_KEY in backend/.env to use Gemini Live voice.';
  }
  const keys = Array.isArray(diag.matchedEnvKeys) ? diag.matchedEnvKeys : null;
  const envDetail =
    keys === null
      ? ''
      : keys.length === 0
        ? ' (0 GEMINI* variables found in active container — check Railway service, production environment, or pending Apply/Deploy).'
        : ` (container keys found: ${keys.join(', ')} — verify GEMINI_API_KEY name and non-empty value).`;
  return `Gemini Live unavailable: active backend (${originLabel}${shaNote}) reports GEMINI_API_KEY is unset.${envDetail}`;
}

/**
 * Formats a diagnostic message when the `/ws/live-voice` WebSocket handshake
 * fails before `session_ready` without a server error frame.
 */
export function formatLiveWebSocketFailureMessage(params: {
  wsBase: string;
  isLocalHost: boolean;
  windowOrigin?: string | null;
}): string {
  const wsEndpoint = `${params.wsBase.replace(/\/$/, '')}/ws/live-voice`;
  let matchesFrontendOrigin = false;
  if (!params.isLocalHost && params.windowOrigin) {
    try {
      const winUrl = new URL(params.windowOrigin);
      const wsUrl = new URL(wsEndpoint);
      matchesFrontendOrigin = winUrl.host.toLowerCase() === wsUrl.host.toLowerCase();
    } catch {
      matchesFrontendOrigin = false;
    }
  }
  if (matchesFrontendOrigin) {
    return `Live WebSocket (${wsEndpoint}) failed — set NEXT_PUBLIC_BACKEND_URL on Vercel to your https:// Railway backend URL.`;
  }
  return `Unable to establish Gemini Live WebSocket (${wsEndpoint}).`;
}
