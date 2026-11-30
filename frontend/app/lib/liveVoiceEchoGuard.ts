/**
 * Deterministic client-side acoustic echo gate for Gemini Live Web Audio playback.
 *
 * Web Audio playback via `AudioContext.destination` frequently bypasses browser WebRTC AEC
 * (especially on Linux PulseAudio/PipeWire and mobile speakers). This state machine keeps
 * microphone PCM upload suppressed while the AI's audio is streaming/playing through speakers
 * plus hardware output latency, room reverb decay, and the 100ms AudioWorklet capture window.
 */

export const WORKLET_FRAME_DURATION_MS = 100; // 1600 samples @ 16kHz
export const DEFAULT_ECHO_TAIL_COOLDOWN_MS = 550; // Room reverberation decay after final buffer ends
export const INTERRUPT_FLUSH_COOLDOWN_MS = 180; // Fast flush after explicit tap-to-interrupt
export const STREAMING_WATCHDOG_MS = 2500; // Safety ceiling if server drops turn_complete
export const MAX_HARDWARE_OUTPUT_LATENCY_MS = 600;

export interface EchoGateState {
  /** Number of currently scheduled/playing Web Audio AudioBufferSourceNodes */
  activeAudioSources: number;
  /** True from first audio_chunk of a model turn until turn_complete, interrupted, or watchdog */
  modelTurnStreaming: boolean;
  /** Wall-clock timestamp (ms) when the last server audio_chunk arrived */
  lastAudioChunkAtMs: number;
  /** Wall-clock timestamp (ms) until which speaker acoustic bleed may still be in the room */
  gateUntilMs: number;
  /** True after explicit user interrupt while dropping late chunks from the cancelled model turn */
  droppingStaleServerAudio: boolean;
  /** Safety deadline (ms) after which droppingStaleServerAudio auto-clears */
  droppingStaleUntilMs: number;
}

export function createInitialEchoGateState(): EchoGateState {
  return {
    activeAudioSources: 0,
    modelTurnStreaming: false,
    lastAudioChunkAtMs: 0,
    gateUntilMs: 0,
    droppingStaleServerAudio: false,
    droppingStaleUntilMs: 0,
  };
}

export function clampHardwareOutputLatencyMs(rawMs: number | undefined | null): number {
  if (typeof rawMs !== 'number' || !Number.isFinite(rawMs) || rawMs <= 0) {
    return 0;
  }
  return Math.min(MAX_HARDWARE_OUTPUT_LATENCY_MS, Math.round(rawMs));
}

export function shouldDropIncomingServerAudio(state: EchoGateState, nowMs: number): boolean {
  return state.droppingStaleServerAudio && nowMs < state.droppingStaleUntilMs;
}

export function onServerAudioChunk(
  state: EchoGateState,
  params: {
    nowMs: number;
    activeSourcesCount: number;
    remainingPlaybackMs: number;
    hardwareOutputLatencyMs?: number;
    cooldownMs?: number;
  }
): { state: EchoGateState; shouldPlayChunk: boolean } {
  if (shouldDropIncomingServerAudio(state, params.nowMs)) {
    return { state, shouldPlayChunk: false };
  }

  const safeRemaining =
    Number.isFinite(params.remainingPlaybackMs) && params.remainingPlaybackMs > 0
      ? params.remainingPlaybackMs
      : 0;
  const safeLatency = clampHardwareOutputLatencyMs(params.hardwareOutputLatencyMs);
  const cooldownMs = params.cooldownMs ?? DEFAULT_ECHO_TAIL_COOLDOWN_MS;
  const estimatedTailEndMs = params.nowMs + safeRemaining + safeLatency + cooldownMs;

  return {
    shouldPlayChunk: true,
    state: {
      activeAudioSources: Math.max(1, params.activeSourcesCount),
      modelTurnStreaming: true,
      lastAudioChunkAtMs: params.nowMs,
      gateUntilMs: Math.max(state.gateUntilMs, estimatedTailEndMs),
      droppingStaleServerAudio: false,
      droppingStaleUntilMs: 0,
    },
  };
}

export function onAudioSourceEnded(
  state: EchoGateState,
  params: {
    nowMs: number;
    remainingSourcesCount: number;
    remainingPlaybackMs?: number;
    hardwareOutputLatencyMs?: number;
    cooldownMs?: number;
  }
): EchoGateState {
  const remainingSources = Math.max(0, params.remainingSourcesCount);
  const safeLatency = clampHardwareOutputLatencyMs(params.hardwareOutputLatencyMs);
  const cooldownMs = params.cooldownMs ?? DEFAULT_ECHO_TAIL_COOLDOWN_MS;
  const safeRemaining =
    remainingSources > 0 &&
    typeof params.remainingPlaybackMs === 'number' &&
    Number.isFinite(params.remainingPlaybackMs) &&
    params.remainingPlaybackMs > 0
      ? params.remainingPlaybackMs
      : 0;

  const targetGateUntilMs = params.nowMs + safeRemaining + safeLatency + cooldownMs;

  return {
    ...state,
    activeAudioSources: remainingSources,
    gateUntilMs: Math.max(state.gateUntilMs, targetGateUntilMs),
  };
}

export function onServerTurnComplete(state: EchoGateState): EchoGateState {
  // Never shorten gateUntilMs here: turn_complete arrives over WS before local speaker playback finishes.
  return {
    ...state,
    modelTurnStreaming: false,
    droppingStaleServerAudio: false,
    droppingStaleUntilMs: 0,
  };
}

export function onServerInterrupted(
  state: EchoGateState,
  nowMs: number,
  hardwareOutputLatencyMs?: number
): EchoGateState {
  const safeLatency = clampHardwareOutputLatencyMs(hardwareOutputLatencyMs);
  // Reset gateUntilMs because local WebAudio playback was flushed immediately; only hardware decay remains.
  return {
    activeAudioSources: 0,
    modelTurnStreaming: false,
    lastAudioChunkAtMs: state.lastAudioChunkAtMs,
    gateUntilMs: nowMs + safeLatency + INTERRUPT_FLUSH_COOLDOWN_MS,
    droppingStaleServerAudio: false,
    droppingStaleUntilMs: 0,
  };
}

export function onUserManualInterrupt(
  state: EchoGateState,
  nowMs: number,
  hardwareOutputLatencyMs?: number
): EchoGateState {
  const safeLatency = clampHardwareOutputLatencyMs(hardwareOutputLatencyMs);
  const wasServerStreaming =
    state.modelTurnStreaming && nowMs - state.lastAudioChunkAtMs < STREAMING_WATCHDOG_MS;
  return {
    activeAudioSources: 0,
    modelTurnStreaming: false,
    lastAudioChunkAtMs: state.lastAudioChunkAtMs,
    gateUntilMs: nowMs + safeLatency + INTERRUPT_FLUSH_COOLDOWN_MS,
    droppingStaleServerAudio: wasServerStreaming,
    droppingStaleUntilMs: wasServerStreaming ? nowMs + STREAMING_WATCHDOG_MS : 0,
  };
}

export function shouldSuppressMicFrame(
  state: EchoGateState,
  params: {
    nowMs: number;
    echoProtectionEnabled: boolean;
    isAudibleOutput: boolean;
    frameDurationMs?: number;
  }
): boolean {
  if (!params.echoProtectionEnabled || !params.isAudibleOutput) {
    return false;
  }

  if (state.activeAudioSources > 0) {
    return true;
  }

  if (
    state.modelTurnStreaming &&
    params.nowMs - state.lastAudioChunkAtMs < STREAMING_WATCHDOG_MS
  ) {
    return true;
  }

  const frameDurationMs = params.frameDurationMs ?? WORKLET_FRAME_DURATION_MS;
  const frameStartMs = params.nowMs - frameDurationMs;
  if (frameStartMs < state.gateUntilMs) {
    return true;
  }

  return false;
}

/**
 * Computes milliseconds until the echo gate will be fully open (including one full
 * worklet capture window) once active playback has ended, or `null` if audio is still playing.
 */
export function getEchoGateReleaseDelayMs(
  state: EchoGateState,
  nowMs: number,
  frameDurationMs: number = WORKLET_FRAME_DURATION_MS
): number | null {
  if (state.activeAudioSources > 0) {
    return null;
  }
  if (state.modelTurnStreaming && nowMs - state.lastAudioChunkAtMs < STREAMING_WATCHDOG_MS) {
    return Math.max(50, STREAMING_WATCHDOG_MS - (nowMs - state.lastAudioChunkAtMs));
  }
  return Math.max(0, state.gateUntilMs + frameDurationMs - nowMs);
}
