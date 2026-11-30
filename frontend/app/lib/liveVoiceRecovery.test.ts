import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyResumeAudioHealth,
  shouldPauseIdleShutoff,
  shouldProbeSocketOnResume,
  WS_READY_STATE_OPEN,
  WS_RESUME_STALE_MS,
} from './liveVoiceRecovery';

test('shouldProbeSocketOnResume distinguishes live, stale-zombie, and closed sockets', () => {
  const now = 50_000;

  assert.equal(
    shouldProbeSocketOnResume({
      nowMs: now,
      lastServerMessageAtMs: now - 2_000,
      wsReadyState: WS_READY_STATE_OPEN,
    }),
    'ok'
  );

  assert.equal(
    shouldProbeSocketOnResume({
      nowMs: now,
      lastServerMessageAtMs: now - WS_RESUME_STALE_MS - 500,
      wsReadyState: WS_READY_STATE_OPEN,
    }),
    'probe'
  );

  assert.equal(
    shouldProbeSocketOnResume({
      nowMs: now,
      lastServerMessageAtMs: now - 1_000,
      wsReadyState: 3, // CLOSED
    }),
    'reconnect'
  );

  assert.equal(
    shouldProbeSocketOnResume({
      nowMs: now,
      lastServerMessageAtMs: now - 1_000,
      wsReadyState: null,
    }),
    'reconnect'
  );
});

test('classifyResumeAudioHealth detects revoked tracks, iOS interrupted AudioContexts, and healthy pipelines', () => {
  assert.equal(
    classifyResumeAudioHealth({
      captureCtxState: 'running',
      playbackCtxState: 'running',
      micTrackReadyState: 'live',
      micTrackMuted: false,
    }),
    'healthy'
  );

  assert.equal(
    classifyResumeAudioHealth({
      captureCtxState: 'interrupted',
      playbackCtxState: 'running',
      micTrackReadyState: 'live',
      micTrackMuted: false,
    }),
    'needs_context_resume'
  );

  assert.equal(
    classifyResumeAudioHealth({
      captureCtxState: 'running',
      playbackCtxState: 'suspended',
      micTrackReadyState: 'live',
      micTrackMuted: false,
    }),
    'needs_context_resume'
  );

  assert.equal(
    classifyResumeAudioHealth({
      captureCtxState: 'running',
      playbackCtxState: 'running',
      micTrackReadyState: 'ended',
      micTrackMuted: false,
    }),
    'needs_mic_reacquire'
  );

  assert.equal(
    classifyResumeAudioHealth({
      captureCtxState: 'running',
      playbackCtxState: 'running',
      micTrackReadyState: 'live',
      micTrackMuted: true,
    }),
    'needs_mic_reacquire'
  );

  assert.equal(
    classifyResumeAudioHealth({
      captureCtxState: 'closed',
      playbackCtxState: 'running',
      micTrackReadyState: 'live',
      micTrackMuted: false,
    }),
    'needs_mic_reacquire'
  );
});

test('shouldPauseIdleShutoff protects active speaking and in-flight worker execution', () => {
  assert.equal(shouldPauseIdleShutoff({ isSpeaking: false, isWorkerPending: false }), false);
  assert.equal(shouldPauseIdleShutoff({ isSpeaking: true, isWorkerPending: false }), true);
  assert.equal(shouldPauseIdleShutoff({ isSpeaking: false, isWorkerPending: true }), true);
});
