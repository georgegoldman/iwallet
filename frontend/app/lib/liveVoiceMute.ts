/**
 * Pure mute policy helpers for Gemini Live duplex voice sessions.
 * Clicking the live orb mutes ONLY the user's mic — playback, worker execution,
 * progress UI, and recovery intent all keep running uninterrupted.
 */

export const MUTED_SESSION_CAP_MS = 15 * 60_000; // 15 minutes muted safety cap

export type LiveAiState = 'idle' | 'listening' | 'thinking' | 'speaking';

/**
 * Computes the visual AI state without letting a muted mic hide active speech or worker tasks.
 */
export function computeLiveAiState(params: {
  isMuted: boolean;
  isSpeaking: boolean;
  isWorkerPending: boolean;
}): LiveAiState {
  if (params.isSpeaking) return 'speaking';
  if (params.isWorkerPending) return 'thinking';
  if (params.isMuted) return 'idle';
  return 'listening';
}

export interface AutoStopIdleInput {
  nowMs: number;
  lastActivityMs: number;
  timeoutMs: number;
  isSpeaking: boolean;
  isWorkerPending: boolean;
  isMuted: boolean;
  mutedSinceMs: number | null;
  mutedCapMs?: number;
}

export interface AutoStopIdleResult {
  shouldStop: boolean;
  reason: 'none' | 'silence_timeout' | 'muted_cap';
}

/**
 * Decides whether the idle timer should stop the live session.
 * - Unmuted: stops after `timeoutMs` (default 2 min) of silence unless speaking or worker pending.
 * - Muted: pauses the 2-minute silence timer and only stops after `MUTED_SESSION_CAP_MS` (15 min)
 *   (and never while the assistant is speaking or a worker is running).
 */
export function shouldAutoStopIdle(input: AutoStopIdleInput): AutoStopIdleResult {
  if (input.isSpeaking || input.isWorkerPending) {
    return { shouldStop: false, reason: 'none' };
  }

  if (input.isMuted) {
    const cap = input.mutedCapMs ?? MUTED_SESSION_CAP_MS;
    const mutedStart = input.mutedSinceMs ?? input.lastActivityMs;
    if (input.nowMs - mutedStart >= cap) {
      return { shouldStop: true, reason: 'muted_cap' };
    }
    return { shouldStop: false, reason: 'none' };
  }

  if (input.nowMs - input.lastActivityMs >= input.timeoutMs) {
    return { shouldStop: true, reason: 'silence_timeout' };
  }
  return { shouldStop: false, reason: 'none' };
}

/**
 * Preserves the user's mute state across reconnect/phone-lock recovery; resets only on explicit End.
 */
export function mutedAfterRestart(params: {
  userMuted: boolean;
  explicitStop: boolean;
}): boolean {
  if (params.explicitStop) return false;
  return Boolean(params.userMuted);
}
