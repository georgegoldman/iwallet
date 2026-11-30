/**
 * Pure lifecycle & health classification helpers for surviving mobile OS sleep,
 * backgrounding, half-open WebSockets, interrupted AudioContexts, and revoked mic tracks.
 */

export const WS_HEARTBEAT_INTERVAL_MS = 15_000;
export const WS_PONG_TIMEOUT_MS = 3_500;
export const WS_RESUME_STALE_MS = 10_000;
export const WS_READY_STATE_OPEN = 1;

export type ResumeSocketAction = 'ok' | 'probe' | 'reconnect';

export type ResumeAudioHealth = 'healthy' | 'needs_context_resume' | 'needs_mic_reacquire';

/**
 * Decides what action to take on `/ws/live-voice` when the browser tab returns to foreground
 * or network connectivity comes back online.
 */
export function shouldProbeSocketOnResume(params: {
  nowMs: number;
  lastServerMessageAtMs: number;
  wsReadyState: number | null | undefined;
  staleThresholdMs?: number;
}): ResumeSocketAction {
  if (params.wsReadyState !== WS_READY_STATE_OPEN) {
    return 'reconnect';
  }
  const threshold = params.staleThresholdMs ?? WS_RESUME_STALE_MS;
  if (params.lastServerMessageAtMs <= 0 || params.nowMs - params.lastServerMessageAtMs >= threshold) {
    return 'probe';
  }
  return 'ok';
}

/**
 * Evaluates whether the captured microphone track and Web Audio contexts are still live
 * after a mobile device unlocks or returns from an OS audio interruption (e.g. phone call).
 * Note: `MediaStreamTrack.muted` is read-only and controlled solely by the OS/browser (never
 * by our software mute flag), so a hardware-muted track after unlock signals OS revocation.
 */
export function classifyResumeAudioHealth(params: {
  captureCtxState: string | null | undefined;
  playbackCtxState: string | null | undefined;
  micTrackReadyState: string | null | undefined;
  micTrackMuted?: boolean | null;
}): ResumeAudioHealth {
  if (
    params.micTrackReadyState !== 'live' ||
    params.micTrackMuted === true ||
    !params.captureCtxState ||
    params.captureCtxState === 'closed' ||
    params.playbackCtxState === 'closed'
  ) {
    return 'needs_mic_reacquire';
  }

  if (
    params.captureCtxState === 'suspended' ||
    params.captureCtxState === 'interrupted' ||
    params.playbackCtxState === 'suspended' ||
    params.playbackCtxState === 'interrupted'
  ) {
    return 'needs_context_resume';
  }

  return 'healthy';
}

/**
 * Keeps the 2-minute silence auto-shutoff paused while either the AI is actively speaking
 * OR a specialist backend worker (e.g. Market Research / DeepBook) is still executing.
 */
export function shouldPauseIdleShutoff(params: {
  isSpeaking: boolean;
  isWorkerPending: boolean;
}): boolean {
  return Boolean(params.isSpeaking || params.isWorkerPending);
}
