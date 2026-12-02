import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MUTED_SESSION_CAP_MS,
  computeLiveAiState,
  mutedAfterRestart,
  shouldAutoStopIdle,
} from './liveVoiceMute';

test('computeLiveAiState never lets a muted mic hide active assistant speech or worker tasks', () => {
  assert.equal(
    computeLiveAiState({ isMuted: true, isSpeaking: true, isWorkerPending: false }),
    'speaking'
  );
  assert.equal(
    computeLiveAiState({ isMuted: true, isSpeaking: true, isWorkerPending: true }),
    'speaking'
  );
  assert.equal(
    computeLiveAiState({ isMuted: true, isSpeaking: false, isWorkerPending: true }),
    'thinking'
  );
  assert.equal(
    computeLiveAiState({ isMuted: true, isSpeaking: false, isWorkerPending: false }),
    'idle'
  );
  assert.equal(
    computeLiveAiState({ isMuted: false, isSpeaking: false, isWorkerPending: false }),
    'listening'
  );
});

test('shouldAutoStopIdle pauses 2-min shutoff while muted and enforces 15-min muted cap', () => {
  const t0 = 1_000_000;
  const timeoutMs = 120_000;

  // Unmuted: stops at 120s silence
  assert.deepEqual(
    shouldAutoStopIdle({
      nowMs: t0 + 120_000,
      lastActivityMs: t0,
      timeoutMs,
      isSpeaking: false,
      isWorkerPending: false,
      isMuted: false,
      mutedSinceMs: null,
    }),
    { shouldStop: true, reason: 'silence_timeout' }
  );

  // Unmuted speaking or worker pending: never stops
  assert.equal(
    shouldAutoStopIdle({
      nowMs: t0 + 300_000,
      lastActivityMs: t0,
      timeoutMs,
      isSpeaking: true,
      isWorkerPending: false,
      isMuted: false,
      mutedSinceMs: null,
    }).shouldStop,
    false
  );
  assert.equal(
    shouldAutoStopIdle({
      nowMs: t0 + 300_000,
      lastActivityMs: t0,
      timeoutMs,
      isSpeaking: false,
      isWorkerPending: true,
      isMuted: false,
      mutedSinceMs: null,
    }).shouldStop,
    false
  );

  // Muted for 10 minutes: stays alive (does NOT stop at 2 minutes)
  assert.deepEqual(
    shouldAutoStopIdle({
      nowMs: t0 + 10 * 60_000,
      lastActivityMs: t0,
      timeoutMs,
      isSpeaking: false,
      isWorkerPending: false,
      isMuted: true,
      mutedSinceMs: t0,
    }),
    { shouldStop: false, reason: 'none' }
  );

  // Muted for 15+ minutes while idle: stops with muted_cap
  assert.deepEqual(
    shouldAutoStopIdle({
      nowMs: t0 + MUTED_SESSION_CAP_MS,
      lastActivityMs: t0,
      timeoutMs,
      isSpeaking: false,
      isWorkerPending: false,
      isMuted: true,
      mutedSinceMs: t0,
    }),
    { shouldStop: true, reason: 'muted_cap' }
  );

  // Muted for 15+ minutes while assistant is still speaking: waits until done
  assert.equal(
    shouldAutoStopIdle({
      nowMs: t0 + MUTED_SESSION_CAP_MS + 10_000,
      lastActivityMs: t0,
      timeoutMs,
      isSpeaking: true,
      isWorkerPending: false,
      isMuted: true,
      mutedSinceMs: t0,
    }).shouldStop,
    false
  );
});

test('mutedAfterRestart preserves mute across recovery and resets on explicit End', () => {
  assert.equal(mutedAfterRestart({ userMuted: true, explicitStop: false }), true);
  assert.equal(mutedAfterRestart({ userMuted: false, explicitStop: false }), false);
  assert.equal(mutedAfterRestart({ userMuted: true, explicitStop: true }), false);
});
