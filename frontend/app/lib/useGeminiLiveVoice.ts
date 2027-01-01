'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ensureBackendSessionToken } from './backendFetch';
import { getBackendBaseUrl } from './googleAuth';
import { getOrCreateTabSessionId } from './sessionStore';
import type { ActiveHistoryContextPayload, HistoryFilterTab } from './historyVoiceCommands';
import type { SelectedNftArtworkClient } from './dicebearCatalog';
import {
  formatLiveVoiceUnavailableMessage,
  formatLiveWebSocketFailureMessage,
  isLocalBrowserHost,
  shouldClearWorkerProgressOnTurnComplete,
  shouldDeferThinkingUiState,
  type LiveAgentProgressEvent,
  type LiveStatusDiagnostics,
  type LiveWorkerTraceSummary,
} from './liveVoiceDiagnostics';
import {
  createInitialEchoGateState,
  getEchoGateReleaseDelayMs,
  onAudioSourceEnded,
  onServerAudioChunk,
  onServerInterrupted,
  onServerTurnComplete,
  onUserManualInterrupt,
  shouldDropIncomingServerAudio,
  shouldSuppressMicFrame,
  WORKLET_FRAME_DURATION_MS,
  type EchoGateState,
} from './liveVoiceEchoGuard';
import {
  classifyResumeAudioHealth,
  shouldProbeSocketOnResume,
  WS_HEARTBEAT_INTERVAL_MS,
  WS_PONG_TIMEOUT_MS,
} from './liveVoiceRecovery';
import { LocalBargeInDetector } from './liveVoiceBargeIn';
import {
  computeLiveAiState,
  mutedAfterRestart,
  shouldAutoStopIdle,
} from './liveVoiceMute';
import {
  configureMobileAudioSession,
  syncVoiceMediaSession,
} from './mobileWakeLock';
import type { WakeWordIdentity } from './wakeWordMatcher';

const WORKLET_PROCESSOR_CODE = `
class Pcm16kCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = new Int16Array(1600); // 100ms @ 16kHz
    this._offset = 0;
    this._sumSq = 0;
    this._resampleCarry = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0] || input[0].length === 0) return true;
    const channel = input[0];
    const ratio = sampleRate / 16000;

    if (Math.abs(ratio - 1) < 0.01) {
      for (let i = 0; i < channel.length; i++) {
        const s = Math.max(-1, Math.min(1, channel[i]));
        this._sumSq += s * s;
        this._buffer[this._offset++] = s < 0 ? s * 0x8000 : s * 0x7fff;
        if (this._offset >= this._buffer.length) {
          const out = this._buffer.slice(0);
          const rms = Math.sqrt(this._sumSq / this._buffer.length);
          this.port.postMessage({ pcm: out.buffer, rms }, [out.buffer]);
          this._offset = 0;
          this._sumSq = 0;
        }
      }
    } else {
      let pos = this._resampleCarry;
      while (pos < channel.length) {
        const idx = Math.floor(pos);
        const s = Math.max(-1, Math.min(1, channel[idx] || 0));
        this._sumSq += s * s;
        this._buffer[this._offset++] = s < 0 ? s * 0x8000 : s * 0x7fff;
        if (this._offset >= this._buffer.length) {
          const out = this._buffer.slice(0);
          const rms = Math.sqrt(this._sumSq / this._buffer.length);
          this.port.postMessage({ pcm: out.buffer, rms }, [out.buffer]);
          this._offset = 0;
          this._sumSq = 0;
        }
        pos += ratio;
      }
      this._resampleCarry = pos - channel.length;
    }

    return true;
  }
}
registerProcessor('pcm-16k-capture', Pcm16kCaptureProcessor);
`;

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToInt16Array(b64: string): Int16Array {
  const bin = atob(b64);
  const byteLen = bin.length - (bin.length % 2);
  const bytes = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new Int16Array(bytes.buffer);
}

function resolveLiveWebSocketBaseUrl(): string {
  const httpBase = getBackendBaseUrl().replace(/\/$/, '');
  if (typeof window !== 'undefined') {
    try {
      const u = new URL(httpBase);
      if (
        (u.hostname === 'localhost' || u.hostname === '127.0.0.1') &&
        (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
      ) {
        u.hostname = window.location.hostname;
        return `${u.protocol === 'https:' ? 'wss:' : 'ws:'}//${u.host}`;
      }
    } catch {
      // fallback below
    }
  }
  if (httpBase.startsWith('https://')) {
    return `wss://${httpBase.slice('https://'.length)}`;
  }
  if (httpBase.startsWith('http://')) {
    return `ws://${httpBase.slice('http://'.length)}`;
  }
  return 'ws://localhost:3001';
}

export interface LiveTurnArtifactsPayload {
  artifactId?: string;
  userText: string;
  reply: string;
  steps?: any[];
  receipts?: any[];
  charts?: any[];
  nftArtStudio?: any;
  a2uiSurfaces?: any[];
  workerTrace?: LiveWorkerTraceSummary;
  policyId?: string;
  pendingDeposit?: {
    asset: string;
    amount: string;
    agentName?: string;
    identityId?: string;
  } | null;
  pendingConfirmation?: any | null;
  pendingOwnerSend?: any | null;
  pendingTrustedRecipient?: any | null;
  pendingPolicyBudget?: any | null;
  pendingStellarZkIntent?: any | null;
  pendingNearIntentsSwap?: any | null;
  pendingZkIntents?: any[];
  historyPanel?: any | null;
  selectedHistoryRow?: number | null;
  updatedVoicePersona?: any | null;
}

export interface LiveHistoryNavPayload {
  action: 'select_row' | 'next_row' | 'prev_row' | 'back_to_list' | 'filter_category' | 'close_panel';
  rowNumber?: number;
  category?: HistoryFilterTab;
}

export interface LiveOrchestratorTask {
  taskId: string;
  parentTaskId?: string;
  request: string;
  specialist?: string;
  capability?: string;
  kind: 'read' | 'prepare' | 'commit';
  status: 'queued' | 'running' | 'awaiting_user' | 'awaiting_device' | 'done' | 'failed' | 'cancelled';
  phase?: string;
  progressLabel?: string;
  narrationText?: string;
  spokenBrief?: string;
  awaitingUserReason?: string;
  updatedAt: number;
  cancellable: boolean;
}

export interface UseGeminiLiveVoiceOptions {
  volumePct: number;
  ttsEnabled: boolean;
  /** When true (default), pauses mic upload while AI audio plays + reverb tail to eliminate speaker echo. */
  echoProtectionEnabled?: boolean;
  /** When true (default), detects human speech over speaker playback to trigger local barge-in + 600ms pre-roll. */
  bargeInEnabled?: boolean;
  /** Display name for OS MediaSession lock-screen metadata while live voice is active. */
  agentName?: string | null;
  handsFreeEnabled?: boolean;
  idleTimeoutMs?: number;
  wakeIdentity?: WakeWordIdentity | null;
  activeHistoryContext?: ActiveHistoryContextPayload | null;
  pendingConfirmation?: any | null;
  selectedNftArtwork?: SelectedNftArtworkClient | null;
  stellarOwnerAddress?: string | null;
  stellarDeviceOwnerAddress?: string | null;
  stellarNetwork?: 'testnet' | 'mainnet' | null;
  /** Recent visible text/voice turns from local device chat history to hydrate shared session continuity. */
  recentChatTurns?: Array<{ role: 'user' | 'assistant'; content: string }>;
  onAiStateChange: (state: 'idle' | 'listening' | 'thinking' | 'speaking') => void;
  onStatusText: (text: string) => void;
  onInputTranscript: (text: string, isFinal: boolean) => void;
  onOutputTranscript: (
    text: string,
    isFinal: boolean,
    meta?: { workerPending?: boolean }
  ) => void;
  onTurnArtifacts: (payload: LiveTurnArtifactsPayload) => void;
  onHistoryNav: (payload: LiveHistoryNavPayload) => void;
  onAgentProgress?: (event: LiveAgentProgressEvent) => void;
  onAgentProgressClear?: () => void;
  onTaskUpdate?: (task: LiveOrchestratorTask) => void;
  onTurnCancelled?: (payload: { artifactId?: string; reason?: string }) => void;
  onFlushPendingTranscript?: () => void;
  onTextTurnFallback?: (text: string) => void;
}

const DEFAULT_IDLE_TIMEOUT_MS = 120_000; // 2 minutes of silence -> turn off mic duplex feed
const WS_CONNECT_HANDSHAKE_TIMEOUT_MS = 18_000; // Guard against silent WS hang leaving `isConnecting` stuck true

export function useGeminiLiveVoice(options: UseGeminiLiveVoiceOptions) {
  const [liveAvailable, setLiveAvailable] = useState<boolean | null>(null);
  const [isSessionReady, setIsSessionReady] = useState(false);
  const [isLiveActive, setIsLiveActive] = useState(false);
  const [isStartingMic, setIsStartingMic] = useState(false);
  const [isStandbyWake, setIsStandbyWake] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isRecovering, setIsRecovering] = useState(false);
  const [needsTapToResume, setNeedsTapToResume] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [activeTasks, setActiveTasks] = useState<LiveOrchestratorTask[]>([]);
  // Zero-re-render audio level refs read directly inside the 3D Orb RAF loop (avoids 20-40Hz root re-renders)
  const micLevelRef = useRef<number>(0);
  const outputLevelRef = useRef<number>(0);
  const interactionLevelRef = useRef<number>(0);

  const syncInteractionLevel = useCallback(() => {
    interactionLevelRef.current = Math.max(micLevelRef.current, outputLevelRef.current);
  }, []);

  const optsRef = useRef(options);
  optsRef.current = options;

  const wsRef = useRef<WebSocket | null>(null);
  const connectPromiseRef = useRef<Promise<boolean> | null>(null);
  const abortConnectHandshakeRef = useRef<(() => void) | null>(null);
  const isSessionReadyRef = useRef<boolean>(false);
  const isLiveActiveRef = useRef<boolean>(false);
  const micStreamRef = useRef<MediaStream | null>(null);
  const captureCtxRef = useRef<AudioContext | null>(null);
  const workletNodeRef = useRef<AudioWorkletNode | null>(null);
  const playbackCtxRef = useRef<AudioContext | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const nextPlayTimeRef = useRef<number>(0);
  const isMutedRef = useRef<boolean>(false);
  const userMutedRef = useRef<boolean>(false);
  const mutedSinceMsRef = useRef<number | null>(null);
  const bargeInDetectorRef = useRef<LocalBargeInDetector>(new LocalBargeInDetector());
  const bargeInUntilMsRef = useRef<number>(0);
  const isSpeakingRef = useRef<boolean>(false);
  const isWorkerPendingRef = useRef<boolean>(false);
  const hasPendingUserTranscriptRef = useRef<boolean>(false);
  const speechQuietSinceMsRef = useRef<number | null>(null);
  const localThinkingTriggeredRef = useRef<boolean>(false);
  const speechBurstStartedAtMsRef = useRef<number | null>(null);
  const speechBurstHadVoiceRef = useRef<boolean>(false);
  const postBurstQuietSinceMsRef = useRef<number | null>(null);
  const streamEndFlushedForBurstRef = useRef<boolean>(false);
  const hadTextSyncWhileIdleRef = useRef<boolean>(false);
  const hydratedRecentTurnsSigRef = useRef<string>('');
  const socketReadyAtMsRef = useRef<number>(0);
  const echoGateRef = useRef<EchoGateState>(createInitialEchoGateState());
  const lastSentPlaybackSpeakingRef = useRef<boolean>(false);
  const playbackReleaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pongTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastServerMessageAtRef = useRef<number>(0);
  const userWantedLiveRef = useRef<boolean>(false);
  const needsRecoveryOnVisibleRef = useRef<boolean>(false);
  const recoveringPromiseRef = useRef<Promise<void> | null>(null);
  const recoverLiveSessionRef = useRef<((reason: string) => Promise<void>) | null>(null);
  const lastActivityAtRef = useRef<number>(Date.now());
  const prewarmedRef = useRef<boolean>(false);

  isMutedRef.current = isMuted;
  isSessionReadyRef.current = isSessionReady;
  isLiveActiveRef.current = isLiveActive;

  const backendReachableRef = useRef<boolean>(true);
  const lastStatusDiagRef = useRef<LiveStatusDiagnostics>({
    backendUrl: '',
    reachable: true,
    httpStatus: null,
    reason: null,
    environment: null,
    commitSha: null,
    matchedEnvKeys: null,
  });

  // Check backend Gemini Live availability on mount
  const refreshLiveStatus = useCallback(async (): Promise<boolean> => {
    const backendUrl = getBackendBaseUrl().replace(/\/$/, '');
    try {
      const res = await fetch(`${backendUrl}/api/live-voice/status`, {
        cache: 'no-store',
      });
      if (!res.ok) {
        backendReachableRef.current = false;
        lastStatusDiagRef.current = {
          backendUrl,
          reachable: false,
          httpStatus: res.status,
          reason: null,
          environment: null,
          commitSha: null,
          matchedEnvKeys: null,
        };
        setLiveAvailable(false);
        return false;
      }
      const data = await res.json();
      const avail = Boolean(data?.available);
      backendReachableRef.current = true;
      lastStatusDiagRef.current = {
        backendUrl,
        reachable: true,
        httpStatus: res.status,
        reason:
          typeof data?.reason === 'string'
            ? data.reason
            : avail
              ? null
              : 'MISSING_GEMINI_API_KEY',
        environment: typeof data?.environment === 'string' ? data.environment : null,
        commitSha: typeof data?.commitSha === 'string' ? data.commitSha : null,
        matchedEnvKeys: Array.isArray(data?.matchedEnvKeys)
          ? data.matchedEnvKeys.map((k: unknown) => String(k))
          : null,
      };
      setLiveAvailable(avail);
      return avail;
    } catch {
      backendReachableRef.current = false;
      lastStatusDiagRef.current = {
        backendUrl,
        reachable: false,
        httpStatus: null,
        reason: null,
        environment: null,
        commitSha: null,
        matchedEnvKeys: null,
      };
      setLiveAvailable(false);
      return false;
    }
  }, []);

  useEffect(() => {
    void refreshLiveStatus();
  }, [refreshLiveStatus]);

  const getHardwareOutputLatencyMs = useCallback((): number => {
    const ctx = playbackCtxRef.current;
    if (!ctx) return 0;
    const baseLat =
      typeof ctx.baseLatency === 'number' && Number.isFinite(ctx.baseLatency) ? ctx.baseLatency : 0;
    const outLatRaw = (ctx as AudioContext & { outputLatency?: number }).outputLatency;
    const outLat = typeof outLatRaw === 'number' && Number.isFinite(outLatRaw) ? outLatRaw : 0;
    return (baseLat + outLat) * 1000;
  }, []);

  const clearPlaybackReleaseTimer = useCallback(() => {
    if (playbackReleaseTimerRef.current) {
      clearTimeout(playbackReleaseTimerRef.current);
      playbackReleaseTimerRef.current = null;
    }
  }, []);

  const syncPlaybackStateToServer = useCallback((speaking: boolean) => {
    const echoProtectionEnabled = optsRef.current.echoProtectionEnabled !== false;
    const isAudibleOutput = Boolean(optsRef.current.ttsEnabled && optsRef.current.volumePct > 0);
    const effectiveSpeaking = speaking && echoProtectionEnabled && isAudibleOutput;

    if (effectiveSpeaking === lastSentPlaybackSpeakingRef.current) {
      return;
    }
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      lastSentPlaybackSpeakingRef.current = false;
      return;
    }
    try {
      ws.send(JSON.stringify({ type: 'playback_state', speaking: effectiveSpeaking }));
      lastSentPlaybackSpeakingRef.current = effectiveSpeaking;
    } catch {
      // Ignore transient socket error
    }
  }, []);

  const schedulePlaybackReleaseNotification = useCallback(() => {
    clearPlaybackReleaseTimer();
    const delayMs = getEchoGateReleaseDelayMs(
      echoGateRef.current,
      Date.now(),
      WORKLET_FRAME_DURATION_MS
    );
    if (delayMs === null) return;
    if (delayMs === 0) {
      syncPlaybackStateToServer(false);
      return;
    }
    playbackReleaseTimerRef.current = setTimeout(() => {
      playbackReleaseTimerRef.current = null;
      const remaining = getEchoGateReleaseDelayMs(
        echoGateRef.current,
        Date.now(),
        WORKLET_FRAME_DURATION_MS
      );
      if (remaining === 0) {
        syncPlaybackStateToServer(false);
      } else if (remaining !== null) {
        schedulePlaybackReleaseNotification();
      }
    }, delayMs);
  }, [clearPlaybackReleaseTimer, syncPlaybackStateToServer]);

  // Keep master output GainNode & server echo-gate sync aligned with lumaVolume, ttsEnabled, and echoProtectionEnabled
  useEffect(() => {
    if (gainNodeRef.current && playbackCtxRef.current) {
      const targetGain = options.ttsEnabled
        ? Math.max(0, Math.min(1, options.volumePct / 100))
        : 0;
      gainNodeRef.current.gain.setValueAtTime(targetGain, playbackCtxRef.current.currentTime);
    }
    const echoOn = options.echoProtectionEnabled !== false;
    const audible = Boolean(options.ttsEnabled && options.volumePct > 0);
    if (!echoOn || !audible) {
      clearPlaybackReleaseTimer();
      syncPlaybackStateToServer(false);
    } else if (isSpeakingRef.current) {
      syncPlaybackStateToServer(true);
    }
  }, [
    options.volumePct,
    options.ttsEnabled,
    options.echoProtectionEnabled,
    clearPlaybackReleaseTimer,
    syncPlaybackStateToServer,
  ]);

  const selectedNftArtworkKey = JSON.stringify(options.selectedNftArtwork || null);
  const recentTurnsSlice = Array.isArray(options.recentChatTurns)
    ? options.recentChatTurns.slice(-20)
    : [];
  const recentChatTurnsSig =
    recentTurnsSlice.length === 0
      ? ''
      : `${recentTurnsSlice.length}|${recentTurnsSlice
          .slice(-2)
          .map((t) => `${t.role}:${String(t.content || '').slice(0, 120)}`)
          .join('||')}`;

  // Sync visible History panel, pending confirmation, & inline NFT Art Studio selection whenever they change during a connected session
  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    // Compare tail signature instead of raw `.length` (which froze forever once messages hit the slice cap!),
    // and avoid pushing mid-flight snapshots while an active live voice worker is already writing history server-side.
    const shouldIncludeTurns =
      Boolean(recentChatTurnsSig) &&
      recentChatTurnsSig !== hydratedRecentTurnsSigRef.current &&
      !(isLiveActiveRef.current && isWorkerPendingRef.current);
    if (shouldIncludeTurns) {
      hydratedRecentTurnsSigRef.current = recentChatTurnsSig;
      if (!isLiveActiveRef.current) {
        hadTextSyncWhileIdleRef.current = true;
      }
    }
    try {
      ws.send(
        JSON.stringify({
          type: 'client_context',
          activeHistoryContext: options.activeHistoryContext || null,
          pendingConfirmation: options.pendingConfirmation || null,
          selectedNftArtwork: options.selectedNftArtwork || null,
          stellarOwnerAddress: options.stellarOwnerAddress || null,
          stellarDeviceOwnerAddress: options.stellarDeviceOwnerAddress || null,
          stellarNetwork: options.stellarNetwork || null,
          ...(shouldIncludeTurns ? { recentChatTurns: recentTurnsSlice } : {}),
        })
      );
    } catch {
      // Ignore
    }
  }, [
    isSessionReady,
    isLiveActive,
    options.activeHistoryContext,
    options.pendingConfirmation,
    selectedNftArtworkKey,
    options.stellarOwnerAddress,
    options.stellarDeviceOwnerAddress,
    options.stellarNetwork,
    recentChatTurnsSig,
  ]);

  const ensurePlaybackContext = useCallback(() => {
    if (typeof window === 'undefined') return null;
    if (playbackCtxRef.current && gainNodeRef.current) {
      if (playbackCtxRef.current.state !== 'running') {
        void playbackCtxRef.current.resume().catch(() => {});
      }
      return playbackCtxRef.current;
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    const playbackCtx = new AudioCtx({ sampleRate: 24000 });
    playbackCtx.onstatechange = () => {
      if (playbackCtxRef.current !== playbackCtx || !isLiveActiveRef.current) return;
      const st = playbackCtx.state as string;
      if (st === 'interrupted' || st === 'suspended') {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          needsRecoveryOnVisibleRef.current = true;
        } else {
          void playbackCtx.resume().catch(() => {});
        }
      }
    };
    const gain = playbackCtx.createGain();
    gain.gain.value = optsRef.current.ttsEnabled
      ? Math.max(0, Math.min(1, optsRef.current.volumePct / 100))
      : 0;
    gain.connect(playbackCtx.destination);
    playbackCtxRef.current = playbackCtx;
    gainNodeRef.current = gain;
    return playbackCtx;
  }, []);

  const flushPlaybackQueue = useCallback(() => {
    for (const src of activeSourcesRef.current) {
      try {
        src.onended = null;
        src.stop();
      } catch {
        // Ignore already-stopped nodes
      }
    }
    activeSourcesRef.current.clear();
    nextPlayTimeRef.current = 0;
    isSpeakingRef.current = false;
    outputLevelRef.current = 0;
    syncInteractionLevel();
  }, [syncInteractionLevel]);

  const teardownMicCapturePipeline = useCallback(() => {
    if (workletNodeRef.current) {
      workletNodeRef.current.port.onmessage = null;
      try {
        workletNodeRef.current.disconnect();
      } catch {
        // Ignore
      }
      workletNodeRef.current = null;
    }

    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => {
        t.onended = null;
        t.onmute = null;
        t.onunmute = null;
        t.stop();
      });
      micStreamRef.current = null;
    }

    if (captureCtxRef.current) {
      captureCtxRef.current.onstatechange = null;
      void captureCtxRef.current.close().catch(() => {});
      captureCtxRef.current = null;
    }
  }, []);

  const clearHeartbeatTimers = useCallback(() => {
    if (pingIntervalRef.current) {
      clearInterval(pingIntervalRef.current);
      pingIntervalRef.current = null;
    }
    if (pongTimeoutRef.current) {
      clearTimeout(pongTimeoutRef.current);
      pongTimeoutRef.current = null;
    }
  }, []);

  const teardownSocketPipeline = useCallback(() => {
    clearPlaybackReleaseTimer();
    clearHeartbeatTimers();
    lastSentPlaybackSpeakingRef.current = false;
    lastServerMessageAtRef.current = 0;
    echoGateRef.current = createInitialEchoGateState();

    if (abortConnectHandshakeRef.current) {
      const abortFn = abortConnectHandshakeRef.current;
      abortConnectHandshakeRef.current = null;
      abortFn();
    }

    if (wsRef.current) {
      const ws = wsRef.current;
      wsRef.current = null;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        try {
          ws.close(1000, 'Live session closed');
        } catch {
          // Ignore
        }
      }
    }

    isSessionReadyRef.current = false;
    setIsSessionReady(false);
    setIsConnecting(false);
  }, [clearHeartbeatTimers, clearPlaybackReleaseTimer]);

  const enqueuePcm24kAudio = useCallback(
    (base64Pcm: string) => {
      if (!isLiveActiveRef.current) return;
      const nowMs = Date.now();
      if (shouldDropIncomingServerAudio(echoGateRef.current, nowMs)) {
        return;
      }
      const ctx = ensurePlaybackContext();
      const gain = gainNodeRef.current;
      if (!ctx || !gain) return;
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }

      const int16 = base64ToInt16Array(base64Pcm);
      if (int16.length === 0) return;

      const float32 = new Float32Array(int16.length);
      let sumSq = 0;
      for (let i = 0; i < int16.length; i++) {
        const sample = int16[i]! / 32768;
        float32[i] = sample;
        sumSq += sample * sample;
      }
      const chunkRms = Math.sqrt(sumSq / float32.length);
      outputLevelRef.current = Math.min(1, chunkRms * 3.4);
      if (optsRef.current.echoProtectionEnabled !== false && optsRef.current.ttsEnabled && optsRef.current.volumePct > 0) {
        micLevelRef.current = 0;
      }
      syncInteractionLevel();
      lastActivityAtRef.current = nowMs;

      const audioBuf = ctx.createBuffer(1, float32.length, 24000);
      audioBuf.copyToChannel(float32, 0);

      const src = ctx.createBufferSource();
      src.buffer = audioBuf;
      src.connect(gain);

      const startAt = Math.max(ctx.currentTime + 0.012, nextPlayTimeRef.current);
      nextPlayTimeRef.current = startAt + audioBuf.duration;
      const chunkStartWallMs = nowMs + Math.max(0, (startAt - ctx.currentTime) * 1000);
      const chunkEndWallMs = chunkStartWallMs + audioBuf.duration * 1000;
      bargeInDetectorRef.current.envelope.recordChunk(chunkStartWallMs, chunkEndWallMs, chunkRms);

      activeSourcesRef.current.add(src);
      const remainingPlaybackMs = Math.max(0, (nextPlayTimeRef.current - ctx.currentTime) * 1000);
      const gateRes = onServerAudioChunk(echoGateRef.current, {
        nowMs,
        activeSourcesCount: activeSourcesRef.current.size,
        remainingPlaybackMs,
        hardwareOutputLatencyMs: getHardwareOutputLatencyMs(),
      });
      if (!gateRes.shouldPlayChunk) {
        activeSourcesRef.current.delete(src);
        return;
      }
      echoGateRef.current = gateRes.state;
      clearPlaybackReleaseTimer();
      syncPlaybackStateToServer(true);

      if (!isSpeakingRef.current) {
        isSpeakingRef.current = true;
        optsRef.current.onAiStateChange('speaking');
      }

      src.onended = () => {
        activeSourcesRef.current.delete(src);
        const endedAtMs = Date.now();
        lastActivityAtRef.current = endedAtMs;
        const remainingMs = playbackCtxRef.current
          ? Math.max(0, (nextPlayTimeRef.current - playbackCtxRef.current.currentTime) * 1000)
          : 0;
        echoGateRef.current = onAudioSourceEnded(echoGateRef.current, {
          nowMs: endedAtMs,
          remainingSourcesCount: activeSourcesRef.current.size,
          remainingPlaybackMs: remainingMs,
          hardwareOutputLatencyMs: getHardwareOutputLatencyMs(),
        });

        if (activeSourcesRef.current.size === 0) {
          isSpeakingRef.current = false;
          outputLevelRef.current = 0;
          syncInteractionLevel();
          schedulePlaybackReleaseNotification();
          if (!isLiveActiveRef.current) {
            optsRef.current.onAiStateChange('idle');
            return;
          }
          if (captureCtxRef.current?.state === 'suspended') {
            void captureCtxRef.current.resume().catch(() => {});
          }
          if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
            optsRef.current.onAiStateChange(
              isWorkerPendingRef.current ? 'thinking' : isMutedRef.current ? 'idle' : 'listening'
            );
          }
        }
      };

      src.start(startAt);
    },
    [
      clearPlaybackReleaseTimer,
      ensurePlaybackContext,
      getHardwareOutputLatencyMs,
      schedulePlaybackReleaseNotification,
      syncInteractionLevel,
      syncPlaybackStateToServer,
    ]
  );

  /**
   * Turns OFF the microphone audio feed (stopping all MediaStream tracks & AudioWorklet capture
   * and reverting the 3D Orb back to the Mic icon) while keeping the warm Gemini Live WebSocket
   * ready for the user's next Mic tap. If `closeSocket === true`, closes the WebSocket too.
   */
  const stopLiveSession = useCallback(
    (stopOpts?: {
      enterStandby?: boolean;
      closeSocket?: boolean;
      statusMessage?: string;
      preserveRecoveryIntent?: boolean;
    }) => {
      if (!stopOpts?.preserveRecoveryIntent) {
        userWantedLiveRef.current = false;
        needsRecoveryOnVisibleRef.current = false;
        setNeedsTapToResume(false);
        setIsRecovering(false);
      }

      clearPlaybackReleaseTimer();
      echoGateRef.current = createInitialEchoGateState();
      syncPlaybackStateToServer(false);

      if (wsRef.current?.readyState === WebSocket.OPEN && isLiveActiveRef.current) {
        try {
          wsRef.current.send(JSON.stringify({ type: 'audio_stream_end' }));
        } catch {
          // Ignore
        }
      }

      flushPlaybackQueue();
      teardownMicCapturePipeline();
      configureMobileAudioSession(false);
      syncVoiceMediaSession({ active: false, aiState: 'idle' });

      if (stopOpts?.closeSocket) {
        teardownSocketPipeline();
        if (playbackCtxRef.current) {
          playbackCtxRef.current.onstatechange = null;
          void playbackCtxRef.current.close().catch(() => {});
          playbackCtxRef.current = null;
          gainNodeRef.current = null;
        }
      } else {
        setIsConnecting(false);
      }

      const explicitStop = !stopOpts?.preserveRecoveryIntent;
      userMutedRef.current = mutedAfterRestart({
        userMuted: userMutedRef.current,
        explicitStop,
      });
      if (explicitStop) {
        mutedSinceMsRef.current = null;
      }
      bargeInDetectorRef.current.resetAll();
      bargeInUntilMsRef.current = 0;

      optsRef.current.onFlushPendingTranscript?.();

      isLiveActiveRef.current = false;
      setIsLiveActive(false);
      setIsStartingMic(false);
      setIsStandbyWake(false);
      isMutedRef.current = userMutedRef.current;
      setIsMuted(userMutedRef.current);
      micLevelRef.current = 0;
      outputLevelRef.current = 0;
      interactionLevelRef.current = 0;
      isWorkerPendingRef.current = false;
      hasPendingUserTranscriptRef.current = false;
      speechQuietSinceMsRef.current = null;
      localThinkingTriggeredRef.current = false;
      setActiveTasks([]);
      optsRef.current.onInputTranscript('', false);
      optsRef.current.onAgentProgressClear?.();
      optsRef.current.onAiStateChange('idle');
      optsRef.current.onStatusText(
        stopOpts?.statusMessage || 'Tap the mic button below to speak'
      );
    },
    [
      clearPlaybackReleaseTimer,
      flushPlaybackQueue,
      syncPlaybackStateToServer,
      teardownMicCapturePipeline,
      teardownSocketPipeline,
    ]
  );

  useEffect(() => {
    return () => {
      stopLiveSession({ closeSocket: true });
    };
  }, [stopLiveSession]);

  // Resume suspended AudioContexts on user interaction when duplex voice is active
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const unlock = () => {
      if (!isLiveActiveRef.current) return;
      if (playbackCtxRef.current?.state === 'suspended') {
        void playbackCtxRef.current.resume().catch(() => {});
      }
      if (captureCtxRef.current?.state === 'suspended') {
        void captureCtxRef.current.resume().catch(() => {});
      }
    };
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
    window.addEventListener('touchstart', unlock, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
      window.removeEventListener('touchstart', unlock);
    };
  }, []);

  const sendPingProbe = useCallback(() => {
    const sock = wsRef.current;
    if (!sock || sock.readyState !== WebSocket.OPEN) return false;
    try {
      sock.send(JSON.stringify({ type: 'ping' }));
      if (!pongTimeoutRef.current) {
        pongTimeoutRef.current = setTimeout(() => {
          pongTimeoutRef.current = null;
          const activeSock = wsRef.current;
          if (activeSock && activeSock === sock && activeSock.readyState === WebSocket.OPEN) {
            try {
              activeSock.close(4000, 'Heartbeat pong timeout');
            } catch {
              // Ignore
            }
          }
        }, WS_PONG_TIMEOUT_MS);
      }
      return true;
    } catch {
      return false;
    }
  }, []);

  /**
   * Connects `/ws/live-voice` and waits for `session_ready` WITHOUT touching the user's
   * microphone (`getUserMedia` is NOT called here). While connecting, `isConnecting` is true
   * (Mic icon disabled); once `session_ready` arrives, `isSessionReady` becomes true and
   * `isLiveActive` stays false until the user explicitly hits the Mic button.
   */
  const connectLiveSocket = useCallback(
    async (connectOpts?: { forceReconnect?: boolean; silentErrors?: boolean }): Promise<boolean> => {
      if (
        !connectOpts?.forceReconnect &&
        wsRef.current?.readyState === WebSocket.OPEN &&
        isSessionReadyRef.current
      ) {
        return true;
      }
      if (!connectOpts?.forceReconnect && connectPromiseRef.current) {
        return connectPromiseRef.current;
      }

      if (connectOpts?.forceReconnect) {
        teardownSocketPipeline();
      }

      const runConnect = (async (): Promise<boolean> => {
        const isLocalHost =
          typeof window !== 'undefined' && isLocalBrowserHost(window.location.hostname);
        const avail = liveAvailable ? true : await refreshLiveStatus();
        if (!avail) {
          if (!connectOpts?.silentErrors) {
            setLiveError(formatLiveVoiceUnavailableMessage(lastStatusDiagRef.current, isLocalHost));
          }
          return false;
        }

        const backendOrigin = new URL(getBackendBaseUrl()).origin;
        const token = await ensureBackendSessionToken(backendOrigin);
        if (!token) {
          if (!connectOpts?.silentErrors) {
            setLiveError('Session expired — sign in with Google to start Gemini Live voice.');
          }
          return false;
        }

        if (!connectOpts?.silentErrors) {
          setLiveError(null);
        }
        setIsConnecting(true);
        optsRef.current.onAiStateChange('idle');
        optsRef.current.onStatusText('Connecting Gemini Live voice…');

        try {
          const tabSessionId = getOrCreateTabSessionId();
          const wsQs = new URLSearchParams({ sessionId: tabSessionId });
          if (token) {
            wsQs.set('token', token);
          }
          const wsUrl = `${resolveLiveWebSocketBaseUrl()}/ws/live-voice?${wsQs.toString()}`;
          const ws = new WebSocket(wsUrl);
          wsRef.current = ws;

          let receivedServerError = false;
          const readyOk = await new Promise<boolean>((resolve) => {
            let settled = false;
            let handshakeTimer: ReturnType<typeof setTimeout> | null = null;
            const finish = (ok: boolean) => {
              if (settled) return;
              settled = true;
              if (handshakeTimer) {
                clearTimeout(handshakeTimer);
                handshakeTimer = null;
              }
              if (abortConnectHandshakeRef.current === abortHandshake) {
                abortConnectHandshakeRef.current = null;
              }
              resolve(ok);
            };
            const abortHandshake = () => finish(false);
            abortConnectHandshakeRef.current = abortHandshake;
            handshakeTimer = setTimeout(() => {
              finish(false);
            }, WS_CONNECT_HANDSHAKE_TIMEOUT_MS);

          ws.onmessage = (evt) => {
            lastServerMessageAtRef.current = Date.now();
            if (pongTimeoutRef.current) {
              clearTimeout(pongTimeoutRef.current);
              pongTimeoutRef.current = null;
            }

            let msg: Record<string, any>;
            try {
              msg = JSON.parse(String(evt.data));
            } catch {
              return;
            }

            if (msg.type === 'pong') {
              return;
            }

            if (msg.type === 'session_ready') {
              isSessionReadyRef.current = true;
              socketReadyAtMsRef.current = Date.now();
              setIsSessionReady(true);
              setIsConnecting(false);
              if (!isWorkerPendingRef.current) {
                setActiveTasks([]);
                optsRef.current.onAgentProgressClear?.();
              }

              if (!isLiveActiveRef.current && !userWantedLiveRef.current) {
                optsRef.current.onAiStateChange('idle');
                optsRef.current.onStatusText('Gemini Live ready — tap the mic button to speak');
              }

              const initialTurns = Array.isArray(optsRef.current.recentChatTurns)
                ? optsRef.current.recentChatTurns.slice(-20)
                : [];
              hydratedRecentTurnsSigRef.current =
                initialTurns.length === 0
                  ? ''
                  : `${initialTurns.length}|${initialTurns
                      .slice(-2)
                      .map((t) => `${t.role}:${String(t.content || '').slice(0, 120)}`)
                      .join('||')}`;
              ws.send(
                JSON.stringify({
                  type: 'client_context',
                  activeHistoryContext: optsRef.current.activeHistoryContext || null,
                  pendingConfirmation: optsRef.current.pendingConfirmation || null,
                  selectedNftArtwork: optsRef.current.selectedNftArtwork || null,
                  stellarOwnerAddress: optsRef.current.stellarOwnerAddress || null,
                  stellarDeviceOwnerAddress: optsRef.current.stellarDeviceOwnerAddress || null,
                  stellarNetwork: optsRef.current.stellarNetwork || null,
                  recentChatTurns: initialTurns,
                })
              );

              finish(true);
              return;
            }

            if (msg.type === 'session_resumed' && Array.isArray(msg.missedArtifacts)) {
              lastActivityAtRef.current = Date.now();
              for (const artifact of msg.missedArtifacts) {
                if (artifact && typeof artifact === 'object') {
                  optsRef.current.onTurnArtifacts(artifact as LiveTurnArtifactsPayload);
                }
              }
              return;
            }

            if (msg.type === 'interrupted') {
              if (!isLiveActiveRef.current) return;
              const nowMs = Date.now();
              lastActivityAtRef.current = nowMs;
              isWorkerPendingRef.current = false;
              hasPendingUserTranscriptRef.current = false;
              speechQuietSinceMsRef.current = null;
              localThinkingTriggeredRef.current = false;
              flushPlaybackQueue();
              echoGateRef.current = onServerInterrupted(
                echoGateRef.current,
                nowMs,
                getHardwareOutputLatencyMs()
              );
              schedulePlaybackReleaseNotification();
              optsRef.current.onOutputTranscript('', true);
              optsRef.current.onAgentProgressClear?.();
              optsRef.current.onAiStateChange('listening');
              return;
            }

            if (msg.type === 'audio_chunk' && typeof msg.data === 'string') {
              if (!isLiveActiveRef.current) return;
              lastActivityAtRef.current = Date.now();
              hasPendingUserTranscriptRef.current = false;
              speechQuietSinceMsRef.current = null;
              localThinkingTriggeredRef.current = false;
              speechBurstStartedAtMsRef.current = null;
              speechBurstHadVoiceRef.current = false;
              postBurstQuietSinceMsRef.current = null;
              streamEndFlushedForBurstRef.current = false;
              enqueuePcm24kAudio(msg.data);
              return;
            }

            if (msg.type === 'input_transcript' && typeof msg.text === 'string') {
              if (!isLiveActiveRef.current) return;
              const trimmed = msg.text.trim();
              if (trimmed) {
                lastActivityAtRef.current = Date.now();
                hasPendingUserTranscriptRef.current = true;
                speechQuietSinceMsRef.current = null;
                localThinkingTriggeredRef.current = false;
                speechBurstStartedAtMsRef.current = null;
                speechBurstHadVoiceRef.current = false;
                postBurstQuietSinceMsRef.current = null;
                streamEndFlushedForBurstRef.current = false;
              } else {
                hasPendingUserTranscriptRef.current = false;
                speechQuietSinceMsRef.current = null;
                localThinkingTriggeredRef.current = false;
              }
              optsRef.current.onInputTranscript(msg.text, Boolean(msg.final));
              if (!isSpeakingRef.current && !isWorkerPendingRef.current) {
                optsRef.current.onAiStateChange('listening');
              }
              return;
            }

            if (msg.type === 'output_transcript' && typeof msg.text === 'string') {
              if (!isLiveActiveRef.current) return;
              if (msg.text.trim() && shouldDropIncomingServerAudio(echoGateRef.current, Date.now())) {
                return;
              }
              lastActivityAtRef.current = Date.now();
              hasPendingUserTranscriptRef.current = false;
              speechQuietSinceMsRef.current = null;
              localThinkingTriggeredRef.current = false;
              optsRef.current.onOutputTranscript(msg.text, Boolean(msg.final), {
                workerPending: Boolean(msg.workerPending),
              });
              return;
            }

            if (msg.type === 'agent_progress' && msg.event && typeof msg.event === 'object') {
              if (!isLiveActiveRef.current) return;
              lastActivityAtRef.current = Date.now();
              isWorkerPendingRef.current = true;
              hasPendingUserTranscriptRef.current = false;
              speechQuietSinceMsRef.current = null;
              localThinkingTriggeredRef.current = false;
              optsRef.current.onAgentProgress?.(msg.event as LiveAgentProgressEvent);
              return;
            }

            if (msg.type === 'agent_progress_clear') {
              isWorkerPendingRef.current = false;
              setActiveTasks((prev) => prev.filter((t) => t.status === 'awaiting_user'));
              optsRef.current.onAgentProgressClear?.();
              return;
            }

            if (msg.type === 'task_update' && msg.task && typeof msg.task === 'object') {
              const incoming = msg.task as LiveOrchestratorTask;
              lastActivityAtRef.current = Date.now();
              optsRef.current.onTaskUpdate?.(incoming);
              setActiveTasks((prev) => {
                const isTerminal =
                  incoming.status === 'done' ||
                  incoming.status === 'failed' ||
                  incoming.status === 'cancelled';
                if (isTerminal) {
                  return prev.filter((t) => t.taskId !== incoming.taskId);
                }
                const next = prev.filter((t) => t.taskId !== incoming.taskId);
                next.push(incoming);
                return next.slice(-6);
              });
              return;
            }

            if (msg.type === 'turn_cancelled') {
              isWorkerPendingRef.current = false;
              setActiveTasks([]);
              optsRef.current.onAgentProgressClear?.();
              optsRef.current.onTurnCancelled?.({
                artifactId: typeof msg.artifactId === 'string' ? msg.artifactId : undefined,
                reason: typeof msg.reason === 'string' ? msg.reason : undefined,
              });
              optsRef.current.onStatusText('Cancelled');
              if (!isSpeakingRef.current && isLiveActiveRef.current) {
                optsRef.current.onAiStateChange(
                  computeLiveAiState({
                    isMuted: isMutedRef.current,
                    isSpeaking: false,
                    isWorkerPending: false,
                  })
                );
              }
              return;
            }

            if (msg.type === 'task_cancelled' && Array.isArray(msg.cancelled)) {
              const cancelledIds = new Set(
                (msg.cancelled as Array<{ taskId?: string }>).map((t) => String(t.taskId || ''))
              );
              setActiveTasks((prev) => prev.filter((t) => !cancelledIds.has(t.taskId)));
              if (typeof msg.spokenReply === 'string') {
                optsRef.current.onStatusText(msg.spokenReply);
              }
              return;
            }

            if (msg.type === 'ai_state' && typeof msg.state === 'string') {
              if (!isLiveActiveRef.current) return;
              lastActivityAtRef.current = Date.now();
              hasPendingUserTranscriptRef.current = false;
              speechQuietSinceMsRef.current = null;
              localThinkingTriggeredRef.current = false;
              if (!shouldDeferThinkingUiState(msg.state, isSpeakingRef.current)) {
                optsRef.current.onAiStateChange(msg.state as any);
              }
              if (typeof msg.status === 'string') {
                optsRef.current.onStatusText(msg.status);
              }
              return;
            }

            if (msg.type === 'turn_artifacts') {
              lastActivityAtRef.current = Date.now();
              const hasPendingDevice =
                (Array.isArray(msg.pendingZkIntents) && msg.pendingZkIntents.length > 0) ||
                Boolean(msg.pendingOwnerSend) ||
                Boolean(msg.pendingTrustedRecipient) ||
                Boolean(msg.pendingPolicyBudget) ||
                Boolean(msg.pendingStellarZkIntent) ||
                Boolean(msg.pendingNearIntentsSwap);
              const hasPendingConfirm = Boolean(msg.pendingConfirmation);
              if (!hasPendingDevice && !hasPendingConfirm) {
                setActiveTasks((prev) =>
                  prev.filter(
                    (t) => t.status === 'awaiting_device' || t.status === 'awaiting_user'
                  )
                );
              }
              optsRef.current.onTurnArtifacts(msg as LiveTurnArtifactsPayload);
              return;
            }

            if (msg.type === 'history_nav') {
              optsRef.current.onHistoryNav(msg as LiveHistoryNavPayload);
              return;
            }

            if (msg.type === 'turn_complete') {
              if (!isLiveActiveRef.current) return;
              hasPendingUserTranscriptRef.current = false;
              speechQuietSinceMsRef.current = null;
              localThinkingTriggeredRef.current = false;
              echoGateRef.current = onServerTurnComplete(echoGateRef.current);
              schedulePlaybackReleaseNotification();
              if (shouldClearWorkerProgressOnTurnComplete(msg)) {
                isWorkerPendingRef.current = false;
                optsRef.current.onAgentProgressClear?.();
              }
              if (captureCtxRef.current?.state === 'suspended') {
                void captureCtxRef.current.resume().catch(() => {});
              }
              if (activeSourcesRef.current.size === 0 && !isSpeakingRef.current) {
                optsRef.current.onAiStateChange(
                  isWorkerPendingRef.current ? 'thinking' : isMutedRef.current ? 'idle' : 'listening'
                );
              }
              return;
            }

            if (msg.type === 'status' && typeof msg.text === 'string') {
              optsRef.current.onStatusText(msg.text);
              return;
            }

            if (msg.type === 'text_turn_fallback' && typeof msg.text === 'string') {
              isWorkerPendingRef.current = false;
              optsRef.current.onAgentProgressClear?.();
              optsRef.current.onTextTurnFallback?.(msg.text);
              return;
            }

            if (msg.type === 'error') {
              receivedServerError = true;
              isWorkerPendingRef.current = false;
              optsRef.current.onAgentProgressClear?.();
              const errText = String(msg.message || 'Live voice error');
              if (!connectOpts?.silentErrors || isLiveActiveRef.current) {
                setLiveError(errText);
              }
              if (!settled) {
                finish(false);
              }
            }
          };

          ws.onerror = () => {
            finish(false);
          };

          ws.onclose = () => {
            if (!settled) {
              finish(false);
              return;
            }
            if (isLiveActiveRef.current || userWantedLiveRef.current) {
              const isHidden =
                typeof document !== 'undefined' && document.visibilityState === 'hidden';
              stopLiveSession({
                closeSocket: true,
                preserveRecoveryIntent: true,
                statusMessage: isHidden
                  ? 'Voice paused while screen locked'
                  : 'Connection interrupted — reconnecting voice…',
              });
              if (isHidden) {
                needsRecoveryOnVisibleRef.current = true;
              } else {
                void recoverLiveSessionRef.current?.('socket_closed');
              }
            } else {
              // Warm idle socket expired quietly on upstream server; keep UI calm so next Mic tap reconnects
              isWorkerPendingRef.current = false;
              setActiveTasks([]);
              optsRef.current.onAgentProgressClear?.();
              teardownSocketPipeline();
              optsRef.current.onAiStateChange('idle');
            }
          };
        });

          if (!readyOk) {
            if (!receivedServerError && !connectOpts?.silentErrors) {
              setLiveError((prev) =>
                prev ||
                formatLiveWebSocketFailureMessage({
                  wsBase: resolveLiveWebSocketBaseUrl(),
                  isLocalHost,
                  windowOrigin: typeof window !== 'undefined' ? window.location.origin : null,
                })
              );
            }
            teardownSocketPipeline();
            optsRef.current.onAiStateChange('idle');
            return false;
          }

          clearHeartbeatTimers();
          pingIntervalRef.current = setInterval(() => {
            sendPingProbe();
          }, WS_HEARTBEAT_INTERVAL_MS);

          return true;
        } catch (wsErr) {
          if (!connectOpts?.silentErrors) {
            setLiveError(wsErr instanceof Error ? wsErr.message : 'Unable to connect Gemini Live voice.');
          }
          teardownSocketPipeline();
          optsRef.current.onAiStateChange('idle');
          return false;
        } finally {
          setIsConnecting(false);
        }
      })();

      connectPromiseRef.current = runConnect;
      try {
        return await runConnect;
      } finally {
        if (connectPromiseRef.current === runConnect) {
          connectPromiseRef.current = null;
        }
      }
    },
    [
      clearHeartbeatTimers,
      enqueuePcm24kAudio,
      flushPlaybackQueue,
      getHardwareOutputLatencyMs,
      liveAvailable,
      refreshLiveStatus,
      schedulePlaybackReleaseNotification,
      sendPingProbe,
      stopLiveSession,
      teardownSocketPipeline,
    ]
  );

  /**
   * Starts the real-time 16kHz microphone feed + 3D Duplex Orb experience ONLY when
   * explicitly triggered by the user clicking the Mic button (or automatic foreground resume).
   */
  const startLiveSession = useCallback(
    async (startOpts?: {
      wakePrompt?: string;
      forceReconnect?: boolean;
      silentAutoResume?: boolean;
    }): Promise<boolean> => {
      if (!startOpts?.forceReconnect && isLiveActiveRef.current) {
        return true;
      }

      userWantedLiveRef.current = true;
      needsRecoveryOnVisibleRef.current = false;
      setNeedsTapToResume(false);
      if (!startOpts?.silentAutoResume) {
        setLiveError(null);
      }
      setIsStandbyWake(false);
      setIsStartingMic(true);
      optsRef.current.onAiStateChange('listening');
      optsRef.current.onStatusText(
        startOpts?.silentAutoResume ? 'Resuming Live Duplex Audio…' : 'Starting Live Duplex Audio…'
      );

      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }

      try {
        // Verify backend live-voice availability before prompting for microphone permissions
        const avail = liveAvailable === true ? true : await refreshLiveStatus();
        if (!avail) {
          if (!startOpts?.silentAutoResume) {
            const isLocalHost =
              typeof window !== 'undefined' && isLocalBrowserHost(window.location.hostname);
            setLiveError(formatLiveVoiceUnavailableMessage(lastStatusDiagRef.current, isLocalHost));
          }
          stopLiveSession({
            closeSocket: false,
            preserveRecoveryIntent: Boolean(startOpts?.silentAutoResume),
            statusMessage: startOpts?.silentAutoResume
              ? 'Voice paused — tap Resume when back online'
              : 'Voice mode is currently unavailable',
          });
          if (startOpts?.silentAutoResume) {
            setNeedsTapToResume(true);
          }
          return false;
        }

        configureMobileAudioSession(true);
        ensurePlaybackContext();

        // Prepare mic stream & 16kHz AudioWorklet while ensuring Gemini Live WS is connected.
        // If text chat turns ran while the pre-warmed socket sat idle (or the idle pre-warmed
        // socket is >90s old), force a clean reconnect so Gemini Live loads the latest text
        // history in systemInstruction with a 100% fresh audio VAD state.
        teardownMicCapturePipeline();
        const idlePrewarmAgeMs =
          !isLiveActiveRef.current && socketReadyAtMsRef.current > 0
            ? Date.now() - socketReadyAtMsRef.current
            : 0;
        const shouldRefreshIdleSocket =
          !isLiveActiveRef.current &&
          (hadTextSyncWhileIdleRef.current || idlePrewarmAgeMs > 300_000);
        if (shouldRefreshIdleSocket) {
          hadTextSyncWhileIdleRef.current = false;
        }
        const socketPromise = connectLiveSocket({
          forceReconnect: Boolean(startOpts?.forceReconnect || shouldRefreshIdleSocket),
          silentErrors: Boolean(startOpts?.silentAutoResume),
        });
        const streamPromise = navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            sampleRate: 16000,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });

        let stream: MediaStream;
        let socketOk: boolean;
        try {
          [stream, socketOk] = await Promise.all([streamPromise, socketPromise]);
        } catch (mediaErr) {
          // Still await socketPromise so warm socket + missed artifacts replay even if iOS blocked mic without gesture
          await socketPromise.catch(() => false);
          throw mediaErr;
        }
        if (!socketOk || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
          stream.getTracks().forEach((t) => t.stop());
          stopLiveSession({
            closeSocket: true,
            preserveRecoveryIntent: Boolean(startOpts?.silentAutoResume),
            statusMessage: startOpts?.silentAutoResume
              ? 'Connection paused — tap Resume to reconnect voice'
              : undefined,
          });
          if (startOpts?.silentAutoResume) {
            setNeedsTapToResume(true);
          }
          return false;
        }

        micStreamRef.current = stream;
        const primaryAudioTrack = stream.getAudioTracks()[0];
        if (primaryAudioTrack) {
          primaryAudioTrack.onended = () => {
            if (micStreamRef.current !== stream || !userWantedLiveRef.current) return;
            const isHidden =
              typeof document !== 'undefined' && document.visibilityState === 'hidden';
            if (isHidden) {
              needsRecoveryOnVisibleRef.current = true;
            } else {
              void recoverLiveSessionRef.current?.('mic_track_ended');
            }
          };
          primaryAudioTrack.onmute = () => {
            if (micStreamRef.current !== stream || !userWantedLiveRef.current) return;
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
              needsRecoveryOnVisibleRef.current = true;
            }
          };
        }

        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const captureCtx = new AudioCtx();
        captureCtxRef.current = captureCtx;
        if (captureCtx.state !== 'running') {
          await captureCtx.resume().catch(() => {});
        }
        if (playbackCtxRef.current && playbackCtxRef.current.state !== 'running') {
          await playbackCtxRef.current.resume().catch(() => {});
        }

        // On mobile Safari after unlock, AudioContext may stay suspended/interrupted without a tap gesture
        if (
          startOpts?.silentAutoResume &&
          (captureCtx.state !== 'running' ||
            (playbackCtxRef.current && playbackCtxRef.current.state !== 'running'))
        ) {
          stopLiveSession({
            closeSocket: false,
            preserveRecoveryIntent: true,
            statusMessage: 'Phone unlocked — tap Resume to reconnect microphone',
          });
          setNeedsTapToResume(true);
          return false;
        }

        captureCtx.onstatechange = () => {
          if (captureCtxRef.current !== captureCtx || !isLiveActiveRef.current) return;
          const st = captureCtx.state as string;
          if (st === 'interrupted' || st === 'suspended') {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
              needsRecoveryOnVisibleRef.current = true;
            } else {
              void captureCtx.resume().catch(() => {});
            }
          }
        };

        const blob = new Blob([WORKLET_PROCESSOR_CODE], { type: 'application/javascript' });
        const workletUrl = URL.createObjectURL(blob);
        try {
          await captureCtx.audioWorklet.addModule(workletUrl);
        } finally {
          URL.revokeObjectURL(workletUrl);
        }

        const sourceNode = captureCtx.createMediaStreamSource(stream);
        const workletNode = new AudioWorkletNode(captureCtx, 'pcm-16k-capture');
        const silentSink = captureCtx.createGain();
        silentSink.gain.value = 0;
        sourceNode.connect(workletNode);
        workletNode.connect(silentSink);
        silentSink.connect(captureCtx.destination);
        workletNodeRef.current = workletNode;

        clearPlaybackReleaseTimer();
        echoGateRef.current = createInitialEchoGateState();
        bargeInDetectorRef.current.resetAll();
        bargeInUntilMsRef.current = 0;
        speechBurstStartedAtMsRef.current = null;
        speechBurstHadVoiceRef.current = false;
        postBurstQuietSinceMsRef.current = null;
        streamEndFlushedForBurstRef.current = false;
        syncPlaybackStateToServer(false);
        const startNowMs = Date.now();
        lastActivityAtRef.current = startNowMs;
        const keepMuted = mutedAfterRestart({
          userMuted: userMutedRef.current,
          explicitStop: false,
        });
        if (keepMuted) {
          stream.getAudioTracks().forEach((t) => {
            t.enabled = false;
          });
          if (mutedSinceMsRef.current === null) {
            mutedSinceMsRef.current = startNowMs;
          }
        } else {
          mutedSinceMsRef.current = null;
        }
        isMutedRef.current = keepMuted;
        setIsMuted(keepMuted);
        isLiveActiveRef.current = true;
        setIsLiveActive(true);
        setIsStartingMic(false);
        setIsConnecting(false);
        micLevelRef.current = 0;
        syncInteractionLevel();
        optsRef.current.onAiStateChange(
          computeLiveAiState({
            isMuted: keepMuted,
            isSpeaking: isSpeakingRef.current,
            isWorkerPending: isWorkerPendingRef.current,
          })
        );
        optsRef.current.onStatusText(
          keepMuted
            ? 'Mic muted — the assistant keeps working. Click the orb to unmute.'
            : 'Gemini Live Active — speak naturally anytime (click the orb to mute your mic)'
        );

        workletNode.port.onmessage = (evt: MessageEvent<{ pcm: ArrayBuffer; rms: number }>) => {
          const sock = wsRef.current;
          if (
            !isLiveActiveRef.current ||
            !sock ||
            sock.readyState !== WebSocket.OPEN ||
            isMutedRef.current
          ) {
            micLevelRef.current = 0;
            syncInteractionLevel();
            return;
          }

          const nowMs = Date.now();
          const rmsVal =
            typeof evt.data.rms === 'number' && Number.isFinite(evt.data.rms) ? evt.data.rms : 0;
          const base64 = arrayBufferToBase64(evt.data.pcm);
          const echoProtectionEnabled = optsRef.current.echoProtectionEnabled !== false;
          const bargeInEnabled = optsRef.current.bargeInEnabled !== false;
          const isAudibleOutput = Boolean(optsRef.current.ttsEnabled && optsRef.current.volumePct > 0);
          const bypassForBargeIn = nowMs < bargeInUntilMsRef.current;

          if (
            !bypassForBargeIn &&
            shouldSuppressMicFrame(echoGateRef.current, {
              nowMs,
              echoProtectionEnabled,
              isAudibleOutput,
              frameDurationMs: WORKLET_FRAME_DURATION_MS,
            })
          ) {
            if (bargeInEnabled) {
              bargeInDetectorRef.current.preRoll.push(base64);
              const evalRes = bargeInDetectorRef.current.evaluateFrame({
                nowMs,
                micRms: rmsVal,
                hardwareLatencyMs: getHardwareOutputLatencyMs(),
              });
              if (evalRes.trigger) {
                const preRollFrames = bargeInDetectorRef.current.preRoll.drain();
                bargeInUntilMsRef.current = nowMs + 3000;
                const hwLatencyMs = getHardwareOutputLatencyMs();
                flushPlaybackQueue();
                echoGateRef.current = onUserManualInterrupt(echoGateRef.current, nowMs, hwLatencyMs);
                clearPlaybackReleaseTimer();
                syncPlaybackStateToServer(false);
                lastActivityAtRef.current = nowMs;
                optsRef.current.onOutputTranscript('', true);
                optsRef.current.onAiStateChange('listening');
                optsRef.current.onStatusText('Listening…');
                try {
                  sock.send(JSON.stringify({ type: 'barge_in' }));
                  for (const frame of preRollFrames) {
                    sock.send(JSON.stringify({ type: 'audio_chunk', data: frame }));
                  }
                } catch {
                  // Ignore send errors on closing socket
                }
                micLevelRef.current = Math.max(0, Math.min(1, rmsVal));
                syncInteractionLevel();
                return;
              }
            }
            micLevelRef.current = 0;
            syncInteractionLevel();
            return;
          }

          if (lastSentPlaybackSpeakingRef.current) {
            syncPlaybackStateToServer(false);
          }

          if (rmsVal >= 0.018) {
            lastActivityAtRef.current = nowMs;
            speechQuietSinceMsRef.current = null;
            postBurstQuietSinceMsRef.current = null;
            if (speechBurstStartedAtMsRef.current === null) {
              speechBurstStartedAtMsRef.current = nowMs;
              streamEndFlushedForBurstRef.current = false;
            } else if (nowMs - speechBurstStartedAtMsRef.current >= 250) {
              speechBurstHadVoiceRef.current = true;
            }
            if (localThinkingTriggeredRef.current && !isSpeakingRef.current && !isWorkerPendingRef.current) {
              localThinkingTriggeredRef.current = false;
              optsRef.current.onAiStateChange('listening');
              optsRef.current.onStatusText('Listening…');
            }
          } else if (
            hasPendingUserTranscriptRef.current &&
            !isSpeakingRef.current &&
            !isWorkerPendingRef.current
          ) {
            if (speechQuietSinceMsRef.current === null) {
              speechQuietSinceMsRef.current = nowMs;
            } else if (
              !localThinkingTriggeredRef.current &&
              nowMs - speechQuietSinceMsRef.current >= 450
            ) {
              localThinkingTriggeredRef.current = true;
              optsRef.current.onAiStateChange('thinking');
              optsRef.current.onStatusText('Got it — responding…');
            }
          } else if (
            speechBurstHadVoiceRef.current &&
            !streamEndFlushedForBurstRef.current &&
            !hasPendingUserTranscriptRef.current &&
            !isSpeakingRef.current &&
            !isWorkerPendingRef.current
          ) {
            // Safety flush: if user spoke clearly for >=250ms then paused >=950ms and Gemini's
            // server VAD hasn't emitted any transcript/response yet (e.g. steady laptop fan noise),
            // send a single `audio_stream_end` to flush the buffered audio turn immediately.
            if (postBurstQuietSinceMsRef.current === null) {
              postBurstQuietSinceMsRef.current = nowMs;
            } else if (nowMs - postBurstQuietSinceMsRef.current >= 950) {
              streamEndFlushedForBurstRef.current = true;
              speechBurstStartedAtMsRef.current = null;
              speechBurstHadVoiceRef.current = false;
              postBurstQuietSinceMsRef.current = null;
              try {
                sock.send(JSON.stringify({ type: 'audio_stream_end' }));
              } catch {
                // Ignore send errors on closing socket
              }
            }
          } else if (rmsVal < 0.014 && !speechBurstHadVoiceRef.current) {
            speechBurstStartedAtMsRef.current = null;
          }
          micLevelRef.current = Math.max(0, Math.min(1, rmsVal));
          syncInteractionLevel();
          sock.send(JSON.stringify({ type: 'audio_chunk', data: base64 }));
        };

        if (startOpts?.wakePrompt && wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(
            JSON.stringify({
              type: 'wake_prompt',
              text: startOpts.wakePrompt,
            })
          );
        }

        return true;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        if (startOpts?.silentAutoResume) {
          // Mobile OS (e.g. iOS Safari) often requires a fresh tap gesture after lock screen to reopen mic
          stopLiveSession({
            closeSocket: false,
            preserveRecoveryIntent: true,
            statusMessage: 'Phone unlocked — tap Resume to reconnect microphone',
          });
          setNeedsTapToResume(true);
          return false;
        }
        setLiveError(errMsg);
        stopLiveSession({ closeSocket: false });
        return false;
      }
    },
    [
      clearPlaybackReleaseTimer,
      connectLiveSocket,
      ensurePlaybackContext,
      liveAvailable,
      refreshLiveStatus,
      stopLiveSession,
      syncInteractionLevel,
      syncPlaybackStateToServer,
      teardownMicCapturePipeline,
    ]
  );

  /**
   * Two-phase mobile lock-screen / interruption recovery:
   * 1) Silently probes/reconnects `/ws/live-voice` (replaying any missed backend worker artifacts)
   *    and attempts automatic AudioContext + microphone restoration.
   * 2) If the mobile OS requires a user gesture to unlock audio/mic, sets `needsTapToResume`
   *    while keeping the warm WebSocket ready for one-tap restoration.
   */
  const recoverLiveSession = useCallback(
    async (_reason: string): Promise<void> => {
      if (!userWantedLiveRef.current) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        needsRecoveryOnVisibleRef.current = true;
        return;
      }
      if (recoveringPromiseRef.current) {
        return recoveringPromiseRef.current;
      }

      const run = (async () => {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          setNeedsTapToResume(true);
          optsRef.current.onStatusText('Offline — waiting for network to resume voice');
          return;
        }

        setIsRecovering(true);
        needsRecoveryOnVisibleRef.current = false;
        optsRef.current.onStatusText('Reconnecting live voice…');

        try {
          const socketAction = shouldProbeSocketOnResume({
            nowMs: Date.now(),
            lastServerMessageAtMs: lastServerMessageAtRef.current,
            wsReadyState: wsRef.current?.readyState,
          });

          let socketHealthy = socketAction === 'ok';
          if (socketAction === 'probe') {
            const probeSentAt = Date.now();
            sendPingProbe();
            await new Promise<void>((resolve) => {
              const started = Date.now();
              const check = setInterval(() => {
                if (
                  lastServerMessageAtRef.current >= probeSentAt ||
                  !wsRef.current ||
                  wsRef.current.readyState !== WebSocket.OPEN ||
                  Date.now() - started >= WS_PONG_TIMEOUT_MS
                ) {
                  clearInterval(check);
                  resolve();
                }
              }, 120);
            });
            socketHealthy =
              Boolean(wsRef.current && wsRef.current.readyState === WebSocket.OPEN) &&
              lastServerMessageAtRef.current >= probeSentAt;
          }

          if (!socketHealthy) {
            const reconnected = await connectLiveSocket({
              forceReconnect: true,
              silentErrors: true,
            });
            if (!reconnected) {
              setNeedsTapToResume(true);
              optsRef.current.onStatusText('Voice paused — tap Resume to reconnect');
              return;
            }
          }

          const track = micStreamRef.current?.getAudioTracks?.()[0];
          const audioHealth = classifyResumeAudioHealth({
            captureCtxState: captureCtxRef.current?.state ?? null,
            playbackCtxState: playbackCtxRef.current?.state ?? null,
            micTrackReadyState: track?.readyState ?? null,
            micTrackMuted: track?.muted ?? null,
          });

          if (audioHealth === 'healthy' && isLiveActiveRef.current) {
            setNeedsTapToResume(false);
            lastActivityAtRef.current = Date.now();
            optsRef.current.onAiStateChange(
              isSpeakingRef.current
                ? 'speaking'
                : isWorkerPendingRef.current
                  ? 'thinking'
                  : isMutedRef.current
                    ? 'idle'
                    : 'listening'
            );
            optsRef.current.onStatusText(
              'Gemini Live Active — speak naturally anytime (click Orb to turn mic off)'
            );
            return;
          }

          if (audioHealth === 'needs_context_resume' && isLiveActiveRef.current) {
            await Promise.all([
              captureCtxRef.current?.resume().catch(() => {}),
              playbackCtxRef.current?.resume().catch(() => {}),
            ]);
            const captureOk = captureCtxRef.current?.state === 'running';
            const playbackOk =
              !playbackCtxRef.current || playbackCtxRef.current.state === 'running';
            if (captureOk && playbackOk) {
              setNeedsTapToResume(false);
              lastActivityAtRef.current = Date.now();
              optsRef.current.onAiStateChange(
                isSpeakingRef.current
                  ? 'speaking'
                  : isWorkerPendingRef.current
                    ? 'thinking'
                    : isMutedRef.current
                      ? 'idle'
                      : 'listening'
              );
              optsRef.current.onStatusText(
                'Gemini Live Active — speak naturally anytime (click Orb to turn mic off)'
              );
              return;
            }
          }

          // Re-acquire mic + AudioWorklet pipeline cleanly; falls back to needsTapToResume if OS requires gesture
          await startLiveSession({ forceReconnect: false, silentAutoResume: true });
        } finally {
          setIsRecovering(false);
        }
      })();

      recoveringPromiseRef.current = run;
      try {
        await run;
      } finally {
        if (recoveringPromiseRef.current === run) {
          recoveringPromiseRef.current = null;
        }
      }
    },
    [connectLiveSocket, sendPingProbe, startLiveSession]
  );

  recoverLiveSessionRef.current = recoverLiveSession;

  const resumeAfterInterruption = useCallback(async (): Promise<boolean> => {
    setNeedsTapToResume(false);
    setLiveError(null);
    return startLiveSession({ forceReconnect: false, silentAutoResume: false });
  }, [startLiveSession]);

  // Mobile lifecycle resilience: notify backend when backgrounded/locked, and auto-recover on unlock/online
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    const handleBackgrounded = () => {
      if (!userWantedLiveRef.current && !isLiveActiveRef.current) return;
      needsRecoveryOnVisibleRef.current = true;
      flushPlaybackQueue();
      syncPlaybackStateToServer(false);
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        try {
          wsRef.current.send(JSON.stringify({ type: 'client_backgrounded' }));
        } catch {
          // Ignore
        }
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        handleBackgrounded();
        return;
      }
      if (userWantedLiveRef.current || needsRecoveryOnVisibleRef.current) {
        void recoverLiveSession('visibility_visible');
      }
    };

    const handlePageShow = () => {
      if (document.visibilityState !== 'hidden' && userWantedLiveRef.current) {
        void recoverLiveSession('pageshow');
      }
    };

    const handleOnline = () => {
      if (document.visibilityState !== 'hidden' && userWantedLiveRef.current) {
        void recoverLiveSession('online');
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handleBackgrounded);
    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener('online', handleOnline);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handleBackgrounded);
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('online', handleOnline);
    };
  }, [flushPlaybackQueue, recoverLiveSession, syncPlaybackStateToServer]);

  // 1) Pre-warm ONLY the Gemini Live WebSocket on Studio mount (NO microphone feed started!)
  // While connecting, `isConnecting` is true (Mic icon is disabled). Once `session_ready` arrives,
  // `isSessionReady` is true and `isLiveActive` remains false until the user hits the Mic icon.
  useEffect(() => {
    if (!options.handsFreeEnabled || liveAvailable !== true) return;
    if (prewarmedRef.current || isSessionReady || isConnecting || isLiveActive) return;
    prewarmedRef.current = true;
    void connectLiveSocket({ silentErrors: true });
  }, [options.handsFreeEnabled, liveAvailable, isSessionReady, isConnecting, isLiveActive, connectLiveSocket]);

  // 2) Auto-stop on extended silence (2 min unmuted; paused while muted up to 15-min cap)
  useEffect(() => {
    if (!isLiveActive) return;
    const timeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    const timer = setInterval(() => {
      const nowMs = Date.now();
      if (isSpeakingRef.current || isWorkerPendingRef.current) {
        lastActivityAtRef.current = nowMs;
        return;
      }
      const decision = shouldAutoStopIdle({
        nowMs,
        lastActivityMs: lastActivityAtRef.current,
        timeoutMs,
        isSpeaking: isSpeakingRef.current,
        isWorkerPending: isWorkerPendingRef.current,
        isMuted: isMutedRef.current,
        mutedSinceMs: mutedSinceMsRef.current,
      });
      if (decision.shouldStop) {
        stopLiveSession({
          closeSocket: false,
          statusMessage:
            decision.reason === 'muted_cap'
              ? 'Live voice ended after 15 minutes muted — tap the mic to start again'
              : 'Mic turned off after 2 minutes of silence — tap the mic to speak again',
        });
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [isLiveActive, options.idleTimeoutMs, stopLiveSession]);

  const setMicMuted = useCallback(
    (next: boolean) => {
      isMutedRef.current = next;
      userMutedRef.current = next;
      setIsMuted(next);

      if (micStreamRef.current) {
        micStreamRef.current.getAudioTracks().forEach((track) => {
          track.enabled = !next;
        });
      }

      if (next) {
        mutedSinceMsRef.current = Date.now();
        bargeInDetectorRef.current.resetStreak();
        bargeInDetectorRef.current.preRoll.clear();
        micLevelRef.current = 0;
        syncInteractionLevel();
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          try {
            wsRef.current.send(JSON.stringify({ type: 'audio_stream_end' }));
          } catch {
            // Ignore
          }
        }
        optsRef.current.onStatusText(
          'Mic muted — the assistant keeps working. Click the orb to unmute.'
        );
      } else {
        mutedSinceMsRef.current = null;
        lastActivityAtRef.current = Date.now();
        if (captureCtxRef.current?.state === 'suspended') {
          void captureCtxRef.current.resume().catch(() => {});
        }
        optsRef.current.onStatusText(
          'Gemini Live Active — speak naturally anytime (click the orb to mute your mic)'
        );
      }

      if (isLiveActiveRef.current) {
        optsRef.current.onAiStateChange(
          computeLiveAiState({
            isMuted: next,
            isSpeaking: isSpeakingRef.current,
            isWorkerPending: isWorkerPendingRef.current,
          })
        );
      }
    },
    [syncInteractionLevel]
  );

  const toggleMute = useCallback(() => {
    setMicMuted(!isMutedRef.current);
  }, [setMicMuted]);

  const endLiveSession = useCallback(() => {
    stopLiveSession({
      closeSocket: false,
      statusMessage: 'Live voice ended — tap the mic to start again',
    });
  }, [stopLiveSession]);

  const cancelLiveTurn = useCallback(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      try {
        wsRef.current.send(JSON.stringify({ type: 'cancel_turn' }));
      } catch {
        // Ignore
      }
    }
    isWorkerPendingRef.current = false;
    optsRef.current.onAgentProgressClear?.();
    optsRef.current.onStatusText('Cancelled');
  }, []);

  const interruptPlayback = useCallback(() => {
    if (!isLiveActiveRef.current) return;
    const nowMs = Date.now();
    const hwLatencyMs = getHardwareOutputLatencyMs();
    flushPlaybackQueue();
    echoGateRef.current = onUserManualInterrupt(echoGateRef.current, nowMs, hwLatencyMs);
    clearPlaybackReleaseTimer();
    schedulePlaybackReleaseNotification();
    lastActivityAtRef.current = nowMs;
    optsRef.current.onOutputTranscript('', true);
    if (captureCtxRef.current?.state === 'suspended') {
      void captureCtxRef.current.resume().catch(() => {});
    }
    optsRef.current.onAiStateChange(
      isWorkerPendingRef.current ? 'thinking' : isMutedRef.current ? 'idle' : 'listening'
    );
    optsRef.current.onStatusText('Interrupted — listening now…');
  }, [
    clearPlaybackReleaseTimer,
    flushPlaybackQueue,
    getHardwareOutputLatencyMs,
    schedulePlaybackReleaseNotification,
  ]);

  const reconnectWithUpdatedPersona = useCallback(
    async (previewPrompt?: string): Promise<boolean> => {
      stopLiveSession({ closeSocket: true });
      await new Promise((resolve) => setTimeout(resolve, 90));
      return startLiveSession({
        forceReconnect: true,
        wakePrompt:
          previewPrompt ||
          "[You have just switched to the user's newly configured voice and diction profile. Greet them warmly in one short sentence so they hear your new voice and diction.]",
      });
    },
    [startLiveSession, stopLiveSession]
  );

  // Keep OS MediaSession lock-screen metadata & pause/stop controls synchronized while Live Voice is active
  useEffect(() => {
    syncVoiceMediaSession({
      active: isLiveActive,
      aiState: isSpeakingRef.current
        ? 'speaking'
        : isWorkerPendingRef.current
          ? 'thinking'
          : isLiveActive
            ? 'listening'
            : 'idle',
      agentName: options.agentName,
      onInterrupt: interruptPlayback,
      onStop: () =>
        stopLiveSession({
          closeSocket: false,
          statusMessage: 'Live voice paused from lock screen — tap mic to speak',
        }),
    });
  }, [isLiveActive, options.agentName, interruptPlayback, stopLiveSession]);

  const cancelTask = useCallback((taskId?: string) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'cancel_task',
          ...(taskId ? { taskId } : {}),
        })
      );
    }
    if (taskId) {
      setActiveTasks((prev) => prev.filter((t) => t.taskId !== taskId));
    } else {
      setActiveTasks([]);
    }
  }, []);

  const dismissTask = useCallback((taskId?: string) => {
    if (taskId) {
      setActiveTasks((prev) => prev.filter((t) => t.taskId !== taskId));
    } else {
      setActiveTasks([]);
    }
  }, []);

  /**
   * Sends a typed user message directly into the active Gemini Live session so typing and
   * speech share one real-time conversational brain & voice response.
   * Returns true if dispatched over Live WebSocket, or false to fall back to HTTP `/api/chat`.
   */
  const sendTextTurnToLive = useCallback(
    (text: string): boolean => {
      const clean = String(text || '').trim();
      if (!clean) return false;
      if (
        !isLiveActiveRef.current ||
        !isSessionReadyRef.current ||
        !wsRef.current ||
        wsRef.current.readyState !== WebSocket.OPEN
      ) {
        return false;
      }
      interruptPlayback();
      lastActivityAtRef.current = Date.now();
      try {
        wsRef.current.send(
          JSON.stringify({
            type: 'user_text_turn',
            text: clean,
          })
        );
        return true;
      } catch {
        return false;
      }
    },
    [interruptPlayback]
  );

  /**
   * Silently mirrors a completed HTTP `/api/chat` or Studio card turn into an open Gemini Live
   * session so voice immediately shares full context with typed / button-driven actions.
   */
  const syncTextTurnToLive = useCallback((userText: string, agentReply: string): void => {
    const cleanUser = String(userText || '').trim();
    const cleanReply = String(agentReply || '').trim();
    if (!cleanUser && !cleanReply) return;
    if (!isLiveActiveRef.current) {
      hadTextSyncWhileIdleRef.current = true;
    }
    if (
      !isSessionReadyRef.current ||
      !wsRef.current ||
      wsRef.current.readyState !== WebSocket.OPEN
    ) {
      return;
    }
    try {
      wsRef.current.send(
        JSON.stringify({
          type: 'sync_text_turn',
          userText: cleanUser,
          agentReply: cleanReply,
        })
      );
    } catch {
      // Non-fatal cross-modal sync warning
    }
  }, []);

  /**
   * Marks the idle pre-warmed Live socket dirty when switching conversation threads so the
   * next voice session boots cleanly with the newly selected thread's `recentChatTurns`
   * alongside shared durable account memory.
   */
  const markConversationContextDirty = useCallback((): void => {
    hadTextSyncWhileIdleRef.current = true;
    hydratedRecentTurnsSigRef.current = '';
    if (isLiveActiveRef.current) {
      endLiveSession();
    }
  }, [endLiveSession]);

  return {
    liveAvailable,
    isSessionReady,
    isLiveActive,
    isStartingMic,
    isStandbyWake,
    isConnecting,
    isRecovering,
    needsTapToResume,
    isMuted,
    activeTasks,
    micLevelRef,
    outputLevelRef,
    interactionLevelRef,
    liveError,
    startLiveSession,
    stopLiveSession,
    endLiveSession,
    resumeAfterInterruption,
    interruptPlayback,
    reconnectWithUpdatedPersona,
    setMicMuted,
    toggleMute,
    cancelLiveTurn,
    cancelTask,
    dismissTask,
    sendTextTurnToLive,
    syncTextTurnToLive,
    markConversationContextDirty,
  };
}
