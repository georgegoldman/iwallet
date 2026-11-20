'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ensureBackendSessionToken } from './backendFetch';
import { getBackendBaseUrl } from './googleAuth';
import type { ActiveHistoryContextPayload, HistoryFilterTab } from './historyVoiceCommands';
import {
  extractSubdomainWakeLabel,
  matchSubdomainWakePhrase,
  type WakeWordIdentity,
} from './wakeWordMatcher';

const WORKLET_PROCESSOR_CODE = `
class Pcm16kCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = new Int16Array(1600); // 100ms @ 16kHz
    this._offset = 0;
    this._resampleCarry = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0] || input[0].length === 0) return true;
    const channel = input[0];
    const ratio = sampleRate / 16000;

    let sumSq = 0;
    for (let i = 0; i < channel.length; i++) {
      sumSq += channel[i] * channel[i];
    }
    const rms = Math.sqrt(sumSq / channel.length);

    if (Math.abs(ratio - 1) < 0.01) {
      for (let i = 0; i < channel.length; i++) {
        const s = Math.max(-1, Math.min(1, channel[i]));
        this._buffer[this._offset++] = s < 0 ? s * 0x8000 : s * 0x7fff;
        if (this._offset >= this._buffer.length) {
          const out = this._buffer.slice(0);
          this.port.postMessage({ pcm: out.buffer, rms }, [out.buffer]);
          this._offset = 0;
        }
      }
    } else {
      let pos = this._resampleCarry;
      while (pos < channel.length) {
        const idx = Math.floor(pos);
        const s = Math.max(-1, Math.min(1, channel[idx] || 0));
        this._buffer[this._offset++] = s < 0 ? s * 0x8000 : s * 0x7fff;
        if (this._offset >= this._buffer.length) {
          const out = this._buffer.slice(0);
          this.port.postMessage({ pcm: out.buffer, rms }, [out.buffer]);
          this._offset = 0;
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
  if (httpBase.startsWith('https://')) {
    return `wss://${httpBase.slice('https://'.length)}`;
  }
  if (httpBase.startsWith('http://')) {
    return `ws://${httpBase.slice('http://'.length)}`;
  }
  return 'ws://localhost:3001';
}

export interface LiveTurnArtifactsPayload {
  userText: string;
  reply: string;
  steps?: any[];
  receipts?: any[];
  policyId?: string;
  pendingDeposit?: {
    asset: string;
    amount: string;
    agentName?: string;
    identityId?: string;
  } | null;
  pendingConfirmation?: any | null;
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

export interface UseGeminiLiveVoiceOptions {
  volumePct: number;
  ttsEnabled: boolean;
  handsFreeEnabled?: boolean;
  idleTimeoutMs?: number;
  wakeIdentity?: WakeWordIdentity | null;
  activeHistoryContext?: ActiveHistoryContextPayload | null;
  pendingConfirmation?: any | null;
  onAiStateChange: (state: 'idle' | 'listening' | 'thinking' | 'speaking') => void;
  onStatusText: (text: string) => void;
  onInputTranscript: (text: string, isFinal: boolean) => void;
  onOutputTranscript: (text: string, isFinal: boolean) => void;
  onTurnArtifacts: (payload: LiveTurnArtifactsPayload) => void;
  onHistoryNav: (payload: LiveHistoryNavPayload) => void;
}

const DEFAULT_IDLE_TIMEOUT_MS = 120_000; // 2 minutes of silence -> Standby wake mode

export function useGeminiLiveVoice(options: UseGeminiLiveVoiceOptions) {
  const [liveAvailable, setLiveAvailable] = useState<boolean | null>(null);
  const [isLiveActive, setIsLiveActive] = useState(false);
  const [isStandbyWake, setIsStandbyWake] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [micLevel, setMicLevel] = useState<number | undefined>(undefined);
  const [outputLevel, setOutputLevel] = useState<number>(0);

  const optsRef = useRef(options);
  optsRef.current = options;

  const wsRef = useRef<WebSocket | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const captureCtxRef = useRef<AudioContext | null>(null);
  const workletNodeRef = useRef<AudioWorkletNode | null>(null);
  const playbackCtxRef = useRef<AudioContext | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const nextPlayTimeRef = useRef<number>(0);
  const isMutedRef = useRef<boolean>(false);
  const isSpeakingRef = useRef<boolean>(false);
  const pingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastActivityAtRef = useRef<number>(Date.now());
  const autoStartedRef = useRef<boolean>(false);
  const wakeRecRef = useRef<any>(null);
  const wakeSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  isMutedRef.current = isMuted;

  // Check backend Gemini Live availability on mount
  const refreshLiveStatus = useCallback(async (): Promise<boolean> => {
    try {
      const res = await fetch(`${getBackendBaseUrl()}/api/live-voice/status`, {
        cache: 'no-store',
      });
      if (!res.ok) {
        setLiveAvailable(false);
        return false;
      }
      const data = await res.json();
      const avail = Boolean(data?.available);
      setLiveAvailable(avail);
      return avail;
    } catch {
      setLiveAvailable(false);
      return false;
    }
  }, []);

  useEffect(() => {
    void refreshLiveStatus();
  }, [refreshLiveStatus]);

  // Keep master output GainNode synced with lumaVolume & ttsEnabled
  useEffect(() => {
    if (gainNodeRef.current && playbackCtxRef.current) {
      const targetGain = options.ttsEnabled
        ? Math.max(0, Math.min(1, options.volumePct / 100))
        : 0;
      gainNodeRef.current.gain.setValueAtTime(targetGain, playbackCtxRef.current.currentTime);
    }
  }, [options.volumePct, options.ttsEnabled]);

  // Sync visible History panel & pending confirmation context whenever they change during a Live session
  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(
        JSON.stringify({
          type: 'client_context',
          activeHistoryContext: options.activeHistoryContext || null,
          pendingConfirmation: options.pendingConfirmation || null,
        })
      );
    } catch {
      // Ignore
    }
  }, [isLiveActive, options.activeHistoryContext, options.pendingConfirmation]);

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
    setOutputLevel(0);
  }, []);

  const stopWakeRecognizer = useCallback(() => {
    if (wakeSettleTimerRef.current) {
      clearTimeout(wakeSettleTimerRef.current);
      wakeSettleTimerRef.current = null;
    }
    if (wakeRecRef.current) {
      const rec = wakeRecRef.current;
      wakeRecRef.current = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        // Ignore
      }
    }
  }, []);

  const enqueuePcm24kAudio = useCallback(
    (base64Pcm: string) => {
      const ctx = playbackCtxRef.current;
      const gain = gainNodeRef.current;
      if (!ctx || !gain) return;
      if (ctx.state === 'suspended') {
        void ctx.resume();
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
      setOutputLevel(Math.min(1, chunkRms * 3.4));
      lastActivityAtRef.current = Date.now();

      const audioBuf = ctx.createBuffer(1, float32.length, 24000);
      audioBuf.copyToChannel(float32, 0);

      const src = ctx.createBufferSource();
      src.buffer = audioBuf;
      src.connect(gain);

      const startAt = Math.max(ctx.currentTime + 0.012, nextPlayTimeRef.current);
      nextPlayTimeRef.current = startAt + audioBuf.duration;

      activeSourcesRef.current.add(src);
      if (!isSpeakingRef.current) {
        isSpeakingRef.current = true;
        optsRef.current.onAiStateChange('speaking');
      }

      src.onended = () => {
        activeSourcesRef.current.delete(src);
        lastActivityAtRef.current = Date.now();
        if (activeSourcesRef.current.size === 0) {
          isSpeakingRef.current = false;
          setOutputLevel(0);
          if (captureCtxRef.current?.state === 'suspended') {
            void captureCtxRef.current.resume();
          }
          if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
            optsRef.current.onAiStateChange(isMutedRef.current ? 'idle' : 'listening');
          }
        }
      };

      src.start(startAt);
    },
    []
  );

  const stopLiveSession = useCallback(
    (stopOpts?: { enterStandby?: boolean }) => {
      if (pingIntervalRef.current) {
        clearInterval(pingIntervalRef.current);
        pingIntervalRef.current = null;
      }

      flushPlaybackQueue();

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
        micStreamRef.current.getTracks().forEach((t) => t.stop());
        micStreamRef.current = null;
      }

      if (captureCtxRef.current) {
        void captureCtxRef.current.close().catch(() => {});
        captureCtxRef.current = null;
      }

      if (playbackCtxRef.current) {
        void playbackCtxRef.current.close().catch(() => {});
        playbackCtxRef.current = null;
        gainNodeRef.current = null;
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
            ws.close(1000, 'Live session paused');
          } catch {
            // Ignore
          }
        }
      }

      setIsConnecting(false);
      setIsLiveActive(false);
      setIsMuted(false);
      setMicLevel(undefined);
      setOutputLevel(0);
      optsRef.current.onAiStateChange('idle');

      const shouldStandby =
        stopOpts?.enterStandby !== undefined
          ? stopOpts.enterStandby
          : Boolean(optsRef.current.handsFreeEnabled);
      setIsStandbyWake(shouldStandby);

      const wakeLabel = extractSubdomainWakeLabel(optsRef.current.wakeIdentity);
      optsRef.current.onStatusText(
        shouldStandby && wakeLabel
          ? `Standby — say "${wakeLabel}" to wake`
          : 'Tap the mic button below to start Live Voice'
      );
    },
    [flushPlaybackQueue]
  );

  useEffect(() => {
    return () => {
      stopWakeRecognizer();
      stopLiveSession({ enterStandby: false });
    };
  }, [stopLiveSession, stopWakeRecognizer]);

  // Resume suspended AudioContexts on any user interaction (browser autoplay unlock)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const unlock = () => {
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

  const startLiveSession = useCallback(
    async (startOpts?: { wakePrompt?: string; forceReconnect?: boolean }): Promise<boolean> => {
      if (!startOpts?.forceReconnect && (isLiveActive || isConnecting)) return true;
      stopWakeRecognizer();
      setIsStandbyWake(false);
      setLiveError(null);

      // Always re-check backend status if previously unavailable so newly added GEMINI_API_KEY hot-loads immediately
      const avail = liveAvailable ? true : await refreshLiveStatus();
      if (!avail) {
        setLiveError('Set GEMINI_API_KEY in backend/.env to use Gemini Live voice.');
        return false;
      }

    const backendOrigin = new URL(getBackendBaseUrl()).origin;
    const token = await ensureBackendSessionToken(backendOrigin);
    if (!token) {
      setLiveError('Sign in first to start Gemini Live voice.');
      return false;
    }

    setIsConnecting(true);
    optsRef.current.onAiStateChange('thinking');
    optsRef.current.onStatusText('Connecting Gemini Live voice agent…');

    try {
      // Cancel any legacy browser speechSynthesis before starting native audio
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate: 16000,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      micStreamRef.current = stream;

      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;

      const playbackCtx = new AudioCtx({ sampleRate: 24000 });
      const gain = playbackCtx.createGain();
      gain.gain.value = optsRef.current.ttsEnabled
        ? Math.max(0, Math.min(1, optsRef.current.volumePct / 100))
        : 0;
      gain.connect(playbackCtx.destination);
      playbackCtxRef.current = playbackCtx;
      gainNodeRef.current = gain;

      // Use native OS hardware sample rate (e.g. 48kHz on Linux PipeWire) so createMediaStreamSource
      // never mismatches stream sampleRate; Pcm16kCaptureProcessor downsamples cleanly to 16kHz PCM.
      const captureCtx = new AudioCtx();
      captureCtxRef.current = captureCtx;
      if (captureCtx.state === 'suspended') {
        await captureCtx.resume();
      }
      const blob = new Blob([WORKLET_PROCESSOR_CODE], { type: 'application/javascript' });
      const workletUrl = URL.createObjectURL(blob);
      try {
        await captureCtx.audioWorklet.addModule(workletUrl);
      } finally {
        URL.revokeObjectURL(workletUrl);
      }

      const sourceNode = captureCtx.createMediaStreamSource(stream);
      const workletNode = new AudioWorkletNode(captureCtx, 'pcm-16k-capture');
      // Connect workletNode through a 0-gain sink to destination so Chromium's pull-based
      // Web Audio graph continuously pulls process() frames across unlimited turns!
      const silentSink = captureCtx.createGain();
      silentSink.gain.value = 0;
      sourceNode.connect(workletNode);
      workletNode.connect(silentSink);
      silentSink.connect(captureCtx.destination);
      workletNodeRef.current = workletNode;

      const wsUrl = `${resolveLiveWebSocketBaseUrl()}/ws/live-voice?token=${encodeURIComponent(token)}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      const readyOk = await new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (ok: boolean) => {
          if (settled) return;
          settled = true;
          resolve(ok);
        };

        ws.onmessage = (evt) => {
          let msg: Record<string, any>;
          try {
            msg = JSON.parse(String(evt.data));
          } catch {
            return;
          }

          if (msg.type === 'session_ready') {
            lastActivityAtRef.current = Date.now();
            setIsConnecting(false);
            setIsLiveActive(true);
            setIsStandbyWake(false);
            setMicLevel(0);
            optsRef.current.onAiStateChange('listening');
            optsRef.current.onStatusText('Live Voice Active — speak naturally anytime');

            // Push initial screen context right away
            ws.send(
              JSON.stringify({
                type: 'client_context',
                activeHistoryContext: optsRef.current.activeHistoryContext || null,
                pendingConfirmation: optsRef.current.pendingConfirmation || null,
              })
            );

            if (startOpts?.wakePrompt) {
              ws.send(
                JSON.stringify({
                  type: 'wake_prompt',
                  text: startOpts.wakePrompt,
                })
              );
            }

            finish(true);
            return;
          }

          if (msg.type === 'interrupted') {
            lastActivityAtRef.current = Date.now();
            flushPlaybackQueue();
            optsRef.current.onAiStateChange('listening');
            return;
          }

          if (msg.type === 'audio_chunk' && typeof msg.data === 'string') {
            lastActivityAtRef.current = Date.now();
            enqueuePcm24kAudio(msg.data);
            return;
          }

          if (msg.type === 'input_transcript' && typeof msg.text === 'string') {
            if (msg.text.trim()) {
              lastActivityAtRef.current = Date.now();
            }
            optsRef.current.onInputTranscript(msg.text, Boolean(msg.final));
            if (!isSpeakingRef.current) {
              optsRef.current.onAiStateChange('listening');
            }
            return;
          }

          if (msg.type === 'output_transcript' && typeof msg.text === 'string') {
            lastActivityAtRef.current = Date.now();
            optsRef.current.onOutputTranscript(msg.text, Boolean(msg.final));
            return;
          }

          if (msg.type === 'ai_state' && typeof msg.state === 'string') {
            lastActivityAtRef.current = Date.now();
            optsRef.current.onAiStateChange(msg.state as any);
            if (typeof msg.status === 'string') {
              optsRef.current.onStatusText(msg.status);
            }
            return;
          }

          if (msg.type === 'turn_artifacts') {
            lastActivityAtRef.current = Date.now();
            optsRef.current.onTurnArtifacts(msg as LiveTurnArtifactsPayload);
            return;
          }

          if (msg.type === 'history_nav') {
            optsRef.current.onHistoryNav(msg as LiveHistoryNavPayload);
            return;
          }

          if (msg.type === 'turn_complete') {
            if (captureCtxRef.current?.state === 'suspended') {
              void captureCtxRef.current.resume();
            }
            if (activeSourcesRef.current.size === 0 && !isSpeakingRef.current) {
              optsRef.current.onAiStateChange(isMutedRef.current ? 'idle' : 'listening');
            }
            return;
          }

          if (msg.type === 'error') {
            const errText = String(msg.message || 'Live voice error');
            setLiveError(errText);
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
          } else {
            stopLiveSession();
          }
        };
      });

      if (!readyOk) {
        stopLiveSession();
        return false;
      }

      workletNode.port.onmessage = (evt: MessageEvent<{ pcm: ArrayBuffer; rms: number }>) => {
        const sock = wsRef.current;
        if (!sock || sock.readyState !== WebSocket.OPEN || isMutedRef.current) {
          setMicLevel(0);
          return;
        }
        const rmsVal = typeof evt.data.rms === 'number' && Number.isFinite(evt.data.rms) ? evt.data.rms : 0;
        if (rmsVal >= 0.022) {
          lastActivityAtRef.current = Date.now();
        }
        setMicLevel(Math.max(0, Math.min(1, rmsVal)));
        const base64 = arrayBufferToBase64(evt.data.pcm);
        sock.send(JSON.stringify({ type: 'audio_chunk', data: base64 }));
      };

      pingIntervalRef.current = setInterval(() => {
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: 'ping' }));
        }
      }, 20_000);

      return true;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      setLiveError(errMsg);
      stopLiveSession({ enterStandby: false });
      return false;
    }
  }, [
    enqueuePcm24kAudio,
    flushPlaybackQueue,
    isConnecting,
    isLiveActive,
    liveAvailable,
    refreshLiveStatus,
    stopLiveSession,
    stopWakeRecognizer,
  ]);

  // 1) Hands-free auto-start as soon as the onboarded Studio mounts and GEMINI_API_KEY is available
  useEffect(() => {
    if (!options.handsFreeEnabled || liveAvailable !== true) return;
    if (autoStartedRef.current || isLiveActive || isConnecting) return;
    autoStartedRef.current = true;
    void startLiveSession();
  }, [options.handsFreeEnabled, liveAvailable, isLiveActive, isConnecting, startLiveSession]);

  // 2) Auto-sleep into Standby after 2 minutes (120s) of continuous silence
  useEffect(() => {
    if (!isLiveActive) return;
    const timeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    const timer = setInterval(() => {
      if (isSpeakingRef.current) {
        lastActivityAtRef.current = Date.now();
        return;
      }
      if (Date.now() - lastActivityAtRef.current >= timeoutMs) {
        stopLiveSession({ enterStandby: true });
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [isLiveActive, options.idleTimeoutMs, stopLiveSession]);

  // 3) Zero-cost English (`en-US`) wake-word listener while in Standby: wakes on `<subdomain>`
  useEffect(() => {
    if (!isStandbyWake || !options.handsFreeEnabled || isLiveActive || isConnecting) {
      stopWakeRecognizer();
      return;
    }
    if (typeof window === 'undefined') return;

    const SpeechRecognitionCtor =
      (window as unknown as { SpeechRecognition?: any; webkitSpeechRecognition?: any })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: any }).webkitSpeechRecognition;

    if (!SpeechRecognitionCtor) return;

    let cancelled = false;
    let restartTimer: ReturnType<typeof setTimeout> | null = null;
    let waking = false;

    const triggerWake = (trailingCommand: string, wakeLabel: string) => {
      if (cancelled || waking) return;
      waking = true;
      stopWakeRecognizer();
      if (trailingCommand) {
        optsRef.current.onInputTranscript(`${wakeLabel}, ${trailingCommand}`, true);
        void startLiveSession({ wakePrompt: trailingCommand });
      } else {
        void startLiveSession({
          wakePrompt:
            "[The user just called your name to wake you from standby. Greet them warmly in 2 to 4 English words like 'I'm here, go ahead!' and listen.]",
        });
      }
    };

    const bootRecognizer = () => {
      if (cancelled || waking) return;
      try {
        const rec = new SpeechRecognitionCtor();
        rec.lang = 'en-US';
        rec.continuous = true;
        rec.interimResults = true;
        rec.maxAlternatives = 2;
        wakeRecRef.current = rec;

        rec.onresult = (event: any) => {
          if (cancelled || waking) return;
          let latestText = '';
          let isFinal = false;
          for (let i = event.resultIndex; i < event.results.length; i++) {
            const res = event.results[i];
            if (res?.[0]?.transcript) {
              latestText += ` ${res[0].transcript}`;
              if (res.isFinal) isFinal = true;
            }
          }
          const match = matchSubdomainWakePhrase(latestText, optsRef.current.wakeIdentity);
          if (!match.matched) return;

          if (wakeSettleTimerRef.current) {
            clearTimeout(wakeSettleTimerRef.current);
            wakeSettleTimerRef.current = null;
          }

          if (isFinal) {
            triggerWake(match.trailingCommand, match.wakeLabel);
          } else {
            // Brief 520ms settle window so "George Goldman what's my balance" captures the full sentence
            wakeSettleTimerRef.current = setTimeout(() => {
              triggerWake(match.trailingCommand, match.wakeLabel);
            }, 520);
          }
        };

        rec.onerror = (ev: any) => {
          const code = String(ev?.error || '');
          if (code === 'not-allowed' || code === 'service-not-allowed') {
            cancelled = true;
          }
        };

        rec.onend = () => {
          if (cancelled || waking) return;
          restartTimer = setTimeout(bootRecognizer, 450);
        };

        rec.start();
      } catch {
        if (!cancelled && !waking) {
          restartTimer = setTimeout(bootRecognizer, 1200);
        }
      }
    };

    bootRecognizer();

    return () => {
      cancelled = true;
      if (restartTimer) clearTimeout(restartTimer);
      stopWakeRecognizer();
    };
  }, [
    isStandbyWake,
    options.handsFreeEnabled,
    isLiveActive,
    isConnecting,
    startLiveSession,
    stopWakeRecognizer,
  ]);

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => {
      const next = !prev;
      if (next && wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'audio_stream_end' }));
        if (!isSpeakingRef.current) {
          optsRef.current.onAiStateChange('idle');
        }
      } else if (!next && !isSpeakingRef.current) {
        lastActivityAtRef.current = Date.now();
        optsRef.current.onAiStateChange('listening');
      }
      return next;
    });
  }, []);

  const reconnectWithUpdatedPersona = useCallback(
    async (previewPrompt?: string): Promise<boolean> => {
      stopLiveSession({ enterStandby: false });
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

  const interactionLevel = Math.max(micLevel ?? 0, outputLevel);

  return {
    liveAvailable,
    isLiveActive,
    isStandbyWake,
    isConnecting,
    isMuted,
    micLevel,
    outputLevel,
    interactionLevel,
    liveError,
    startLiveSession,
    stopLiveSession,
    reconnectWithUpdatedPersona,
    toggleMute,
  };
}
