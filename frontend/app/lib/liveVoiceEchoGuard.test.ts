import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampHardwareOutputLatencyMs,
  createInitialEchoGateState,
  DEFAULT_ECHO_TAIL_COOLDOWN_MS,
  getEchoGateReleaseDelayMs,
  INTERRUPT_FLUSH_COOLDOWN_MS,
  onAudioSourceEnded,
  onServerAudioChunk,
  onServerInterrupted,
  onServerTurnComplete,
  onUserManualInterrupt,
  shouldDropIncomingServerAudio,
  shouldSuppressMicFrame,
  STREAMING_WATCHDOG_MS,
  WORKLET_FRAME_DURATION_MS,
} from './liveVoiceEchoGuard';

test('suppresses mic frames throughout AI playback, hardware latency, reverb tail, and worklet capture window', () => {
  const t0 = 10_000;
  let state = createInitialEchoGateState();

  assert.equal(
    shouldSuppressMicFrame(state, {
      nowMs: t0,
      echoProtectionEnabled: true,
      isAudibleOutput: true,
    }),
    false
  );

  // Server sends 1200ms audio chunk while hardware output latency is 60ms
  const chunkRes = onServerAudioChunk(state, {
    nowMs: t0,
    activeSourcesCount: 1,
    remainingPlaybackMs: 1200,
    hardwareOutputLatencyMs: 60,
  });
  assert.equal(chunkRes.shouldPlayChunk, true);
  state = chunkRes.state;

  // Mic suppressed immediately during playback
  assert.equal(
    shouldSuppressMicFrame(state, {
      nowMs: t0 + 100,
      echoProtectionEnabled: true,
      isAudibleOutput: true,
    }),
    true
  );

  // Server sends turn_complete early at t0 + 300ms while speakers still have 900ms queued
  state = onServerTurnComplete(state);
  assert.equal(state.modelTurnStreaming, false);
  assert.equal(
    shouldSuppressMicFrame(state, {
      nowMs: t0 + 400,
      echoProtectionEnabled: true,
      isAudibleOutput: true,
    }),
    true
  );

  // Final AudioBufferSourceNode finishes at t0 + 1200ms
  state = onAudioSourceEnded(state, {
    nowMs: t0 + 1200,
    remainingSourcesCount: 0,
    hardwareOutputLatencyMs: 60,
  });

  // Still suppressed during 550ms + 60ms hardware/reverb tail (t0 + 1200 + 610 = t0 + 1810)
  assert.equal(
    shouldSuppressMicFrame(state, {
      nowMs: t0 + 1700,
      echoProtectionEnabled: true,
      isAudibleOutput: true,
    }),
    true
  );

  // At t0 + 1850ms, the 100ms worklet frame started at t0 + 1750ms (< gateUntilMs t0 + 1810ms) -> still suppressed!
  assert.equal(
    shouldSuppressMicFrame(state, {
      nowMs: t0 + 1850,
      echoProtectionEnabled: true,
      isAudibleOutput: true,
    }),
    true
  );

  // Once frame start >= gateUntilMs (t0 + 1810 + 100 = t0 + 1910), mic opens cleanly
  assert.equal(
    shouldSuppressMicFrame(state, {
      nowMs: t0 + 1200 + 60 + DEFAULT_ECHO_TAIL_COOLDOWN_MS + WORKLET_FRAME_DURATION_MS,
      echoProtectionEnabled: true,
      isAudibleOutput: true,
    }),
    false
  );
});

test('keeps mic suppressed across brief network jitter gaps between chunks and recovers via watchdog if turn_complete drops', () => {
  const t0 = 50_000;
  let state = createInitialEchoGateState();

  state = onServerAudioChunk(state, {
    nowMs: t0,
    activeSourcesCount: 1,
    remainingPlaybackMs: 200,
  }).state;

  // Chunk 1 finishes at t0 + 200ms before chunk 2 arrives (turn_complete NOT received yet)
  state = onAudioSourceEnded(state, {
    nowMs: t0 + 200,
    remainingSourcesCount: 0,
  });

  // Even past the 550ms tail (t0 + 950ms), modelTurnStreaming keeps gate closed during slow chunk gap
  assert.equal(
    shouldSuppressMicFrame(state, {
      nowMs: t0 + 950,
      echoProtectionEnabled: true,
      isAudibleOutput: true,
    }),
    true
  );

  // Watchdog prevents permanent mic lock if server drops turn_complete
  assert.equal(
    shouldSuppressMicFrame(state, {
      nowMs: t0 + STREAMING_WATCHDOG_MS + 100,
      echoProtectionEnabled: true,
      isAudibleOutput: true,
    }),
    false
  );
});

test('manual interrupt mid-stream flushes gate quickly and drops stale chunks from cancelled turn until turn_complete', () => {
  const t0 = 80_000;
  let state = createInitialEchoGateState();

  // Model queued 5s of audio and is still streaming
  state = onServerAudioChunk(state, {
    nowMs: t0,
    activeSourcesCount: 1,
    remainingPlaybackMs: 5000,
  }).state;

  // User taps Interrupt at t0 + 400ms
  state = onUserManualInterrupt(state, t0 + 400, 40);
  assert.equal(state.activeAudioSources, 0);
  assert.equal(state.droppingStaleServerAudio, true);
  assert.equal(shouldDropIncomingServerAudio(state, t0 + 450), true);

  // Late audio_chunk from the cancelled turn must be dropped
  const staleRes = onServerAudioChunk(state, {
    nowMs: t0 + 450,
    activeSourcesCount: 1,
    remainingPlaybackMs: 300,
  });
  assert.equal(staleRes.shouldPlayChunk, false);

  // Mic re-opens quickly after hardware latency + INTERRUPT_FLUSH_COOLDOWN_MS + worklet window (not 5s!)
  assert.equal(
    shouldSuppressMicFrame(state, {
      nowMs: t0 + 400 + 40 + INTERRUPT_FLUSH_COOLDOWN_MS + WORKLET_FRAME_DURATION_MS,
      echoProtectionEnabled: true,
      isAudibleOutput: true,
    }),
    false
  );

  // Server acknowledges turn_complete / interrupted -> new turn chunks play normally
  state = onServerTurnComplete(state);
  const freshRes = onServerAudioChunk(state, {
    nowMs: t0 + 1000,
    activeSourcesCount: 1,
    remainingPlaybackMs: 600,
  });
  assert.equal(freshRes.shouldPlayChunk, true);
});

test('manual interrupt AFTER server turn_complete does NOT drop the next turn audio', () => {
  const t0 = 90_000;
  let state = createInitialEchoGateState();

  state = onServerAudioChunk(state, {
    nowMs: t0,
    activeSourcesCount: 1,
    remainingPlaybackMs: 4000,
  }).state;
  // Server finished streaming early while speakers still have 3.5s queued
  state = onServerTurnComplete(state);

  // User interrupts local speaker playback at t0 + 1000ms
  state = onUserManualInterrupt(state, t0 + 1000);
  assert.equal(state.droppingStaleServerAudio, false);

  // Next response chunk arriving right after plays immediately
  const nextTurn = onServerAudioChunk(state, {
    nowMs: t0 + 1500,
    activeSourcesCount: 1,
    remainingPlaybackMs: 800,
  });
  assert.equal(nextTurn.shouldPlayChunk, true);
});

test('respects headphones bypass (echoProtectionEnabled=false), muted output, server interrupt reset, and release delay helper', () => {
  const t0 = 120_000;
  let state = createInitialEchoGateState();
  state = onServerAudioChunk(state, {
    nowMs: t0,
    activeSourcesCount: 1,
    remainingPlaybackMs: 3000,
  }).state;

  assert.equal(getEchoGateReleaseDelayMs(state, t0 + 100), null);

  // Headphones mode bypasses echo gate
  assert.equal(
    shouldSuppressMicFrame(state, {
      nowMs: t0 + 100,
      echoProtectionEnabled: false,
      isAudibleOutput: true,
    }),
    false
  );

  // Muted speaker output bypasses echo gate
  assert.equal(
    shouldSuppressMicFrame(state, {
      nowMs: t0 + 100,
      echoProtectionEnabled: true,
      isAudibleOutput: false,
    }),
    false
  );

  // Server interrupted resets 3s queued gate down to short interrupt flush
  state = onServerInterrupted(state, t0 + 200, 25);
  const releaseDelay = getEchoGateReleaseDelayMs(state, t0 + 200);
  assert.equal(releaseDelay, 25 + INTERRUPT_FLUSH_COOLDOWN_MS + WORKLET_FRAME_DURATION_MS);

  // Clamping helper safety bounds
  assert.equal(clampHardwareOutputLatencyMs(-10), 0);
  assert.equal(clampHardwareOutputLatencyMs(Number.NaN), 0);
  assert.equal(clampHardwareOutputLatencyMs(2500), 600);
  assert.equal(clampHardwareOutputLatencyMs(42.6), 43);
});
