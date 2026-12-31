'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { StudioThemeTokens } from '../lib/studioTheme';

export interface AnonLiveHudProps {
  aiState: 'idle' | 'listening' | 'thinking' | 'speaking';
  isStartingMic: boolean;
  isLiveMuted: boolean;
  audioLevel: number;
  audioLevelRef?: React.RefObject<number>;
  paused?: boolean;
  isMobile?: boolean;
  theme: StudioThemeTokens;
  canTapInterrupt: boolean;
  onInterruptSpeaking?: () => void;
  onToggleMute?: () => void;
  onStartVoice: () => void;
  onEndVoice?: () => void;
}

/**
 * Minimalist, architectural optical HUD for Gemini Live voice sessions,
 * inspired by the monochrome precision instrumentation of Andrew Niccol's *Anon*.
 * Replaces consumer plasma/marble orbs with a 60fps symmetric hairline
 * acoustic spectrum, monospace telemetry readout, and integrated tactile controls.
 */
export default function AnonLiveHud({
  aiState,
  isStartingMic,
  isLiveMuted,
  audioLevel,
  audioLevelRef,
  paused = false,
  isMobile = false,
  theme,
  canTapInterrupt,
  onInterruptSpeaking,
  onToggleMute,
  onStartVoice,
  onEndVoice,
}: AnonLiveHudProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const smoothLevelRef = useRef<number>(0);
  const [statusHovered, setStatusHovered] = useState(false);
  const [endHovered, setEndHovered] = useState(false);

  const canvasW = isMobile ? 34 : 46;
  const canvasH = 20;
  const barCount = isMobile ? 7 : 11;

  // Keep latest props available inside the rAF loop without restarting it on every level tick
  const stateRef = useRef({
    aiState,
    isStartingMic,
    isLiveMuted,
    audioLevel,
    isDark: theme.isDark,
    paused,
  });
  stateRef.current = {
    aiState,
    isStartingMic,
    isLiveMuted,
    audioLevel,
    isDark: theme.isDark,
    paused,
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(canvasW * dpr);
    canvas.height = Math.round(canvasH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let rafId = 0;
    let active = true;

    const drawFrame = (nowMs: number) => {
      if (!active) return;
      const st = stateRef.current;
      const rawLevel =
        typeof audioLevelRef?.current === 'number'
          ? audioLevelRef.current
          : st.audioLevel || 0;
      const clamped = Math.max(0, Math.min(1, rawLevel));
      // Smooth envelope attack/release
      const alpha = clamped > smoothLevelRef.current ? 0.34 : 0.16;
      smoothLevelRef.current += (clamped - smoothLevelRef.current) * alpha;
      const lvl = smoothLevelRef.current;

      ctx.clearRect(0, 0, canvasW, canvasH);

      const t = nowMs * 0.001;
      const midY = canvasH / 2;
      const inkPrimary = st.isDark ? '#f4f4f5' : '#111827';
      const inkMuted = st.isDark ? 'rgba(244, 244, 245, 0.24)' : 'rgba(17, 24, 39, 0.2)';
      const inkHairline = st.isDark ? 'rgba(244, 244, 245, 0.14)' : 'rgba(17, 24, 39, 0.12)';
      const accent = st.isDark ? '#f3f5f9' : '#18181b';

      // Precision horizontal datum hairline
      ctx.fillStyle = inkHairline;
      ctx.fillRect(1, Math.round(midY) - 0.5, canvasW - 2, 1);

      const padX = 3;
      const usableW = canvasW - padX * 2;
      const step = barCount > 1 ? usableW / (barCount - 1) : 0;
      const barW = 1.5;
      const centerIdx = (barCount - 1) / 2;

      for (let i = 0; i < barCount; i += 1) {
        const x = padX + i * step - barW / 2;
        const normDist = centerIdx > 0 ? Math.abs(i - centerIdx) / centerIdx : 0;
        const windowEnv = Math.pow(Math.cos(normDist * (Math.PI / 2)), 1.15);

        let halfH = 1;
        let color = inkPrimary;

        if (st.isLiveMuted && st.aiState !== 'speaking' && st.aiState !== 'thinking') {
          halfH = i === Math.round(centerIdx) ? 1.5 : 1;
          color = inkMuted;
        } else if (st.isStartingMic) {
          // Deliberate left-to-right optical scan sweep
          const scanPos = ((t * 1.45) % 1) * (barCount + 2) - 1;
          const dist = Math.abs(i - scanPos);
          const scanAmp = Math.max(0, 1 - dist * 0.55);
          halfH = 1.2 + scanAmp * 5.2;
          color = scanAmp > 0.58 ? accent : inkPrimary;
        } else if (st.aiState === 'thinking') {
          // Precision phase-locked optical cadence
          const wave = 0.5 + 0.5 * Math.sin(t * 4.4 - i * 0.62);
          halfH = 1.3 + wave * 4.6 * (0.45 + 0.55 * windowEnv);
          color = wave > 0.86 ? accent : inkPrimary;
        } else if (st.aiState === 'speaking') {
          // Fluid dual-harmonic vocal envelope
          const baseEnergy = Math.max(0.22, Math.min(1, lvl * 1.65 + 0.16));
          const h1 = Math.sin(t * 9.2 + i * 0.85);
          const h2 = Math.cos(t * 5.6 - i * 0.55);
          const harmonic = 0.35 + 0.65 * Math.abs(h1 * 0.65 + h2 * 0.35);
          halfH = Math.min(8.5, 1.4 + baseEnergy * harmonic * 7.6 * windowEnv);
          color = i === Math.round(centerIdx) && baseEnergy > 0.42 ? accent : inkPrimary;
        } else {
          // Active listening: crisp voice-reactive symmetric spectrum
          const idleBreath = 0.12 + 0.08 * Math.sin(t * 2.4 + i * 0.48);
          const voiceEnergy = Math.min(1, lvl * 2.1);
          const waveMod = 0.42 + 0.58 * Math.abs(Math.sin(t * 7.8 + i * 0.92));
          const amp = idleBreath * windowEnv + voiceEnergy * waveMod * windowEnv;
          halfH = Math.min(8.5, 1.1 + amp * 7.8);
          color =
            i === Math.round(centerIdx) && voiceEnergy > 0.14
              ? accent
              : st.isLiveMuted
                ? inkMuted
                : inkPrimary;
        }

        const totalH = Math.max(2, halfH * 2);
        ctx.fillStyle = color;
        ctx.fillRect(x, midY - totalH / 2, barW, totalH);
      }

      if (!st.paused && !reducedMotion) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    rafId = window.requestAnimationFrame(drawFrame);
    return () => {
      active = false;
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [audioLevelRef, barCount, canvasH, canvasW, paused]);

  const telemetryLabel = isStartingMic
    ? 'SYNC'
    : isLiveMuted
      ? aiState === 'speaking'
        ? isMobile
          ? 'MUTED'
          : 'MUTED · SPEAK'
        : aiState === 'thinking'
          ? isMobile
            ? 'PROC'
            : 'MUTED · PROC'
          : 'MUTED'
      : aiState === 'speaking'
        ? canTapInterrupt && statusHovered && !isMobile
          ? 'INTERRUPT'
          : isMobile
            ? canTapInterrupt
              ? 'STOP'
              : 'SPEAK'
            : 'SPEAKING'
        : aiState === 'thinking'
          ? isMobile
            ? 'PROC'
            : 'PROCESSING'
          : 'LIVE';

  const isActiveSignal =
    !isStartingMic && (!isLiveMuted || aiState === 'speaking' || aiState === 'thinking');

  const pipColor = isStartingMic
    ? theme.textSecondary
    : isLiveMuted && aiState !== 'speaking' && aiState !== 'thinking'
      ? theme.textMuted
      : 'var(--hig-tint)';

  const hudBg = theme.isDark ? '#121216' : '#f7f8fa';
  const hudBorder = theme.isDark
    ? isActiveSignal
      ? 'rgba(255, 255, 255, 0.22)'
      : 'rgba(255, 255, 255, 0.13)'
    : isActiveSignal
      ? '#cbd5e1'
      : '#e2e5eb';
  const dividerColor = theme.isDark ? 'rgba(255, 255, 255, 0.1)' : '#e5e7eb';

  return (
    <div
      role="group"
      aria-label="Live voice controls"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        height: 36,
        borderRadius: 10,
        background: hudBg,
        border: `1px solid ${hudBorder}`,
        overflow: 'hidden',
        flexShrink: 0,
        transition: 'border-color 0.18s ease, background-color 0.18s ease',
      }}
    >
      {/* Segment 1: Precision Optical Waveform + Monospace Telemetry */}
      <button
        type="button"
        onClick={() => {
          if (canTapInterrupt && onInterruptSpeaking) {
            onInterruptSpeaking();
            return;
          }
          if (onToggleMute) {
            onToggleMute();
            return;
          }
          onStartVoice();
        }}
        onMouseEnter={() => setStatusHovered(true)}
        onMouseLeave={() => setStatusHovered(false)}
        title={
          canTapInterrupt
            ? 'Click to interrupt assistant and speak now'
            : isLiveMuted
              ? 'Microphone muted — click to unmute'
              : 'Live voice active — click to mute microphone'
        }
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: isMobile ? 6 : 8,
          height: '100%',
          padding: isMobile ? '0 8px 0 9px' : '0 10px 0 11px',
          background:
            statusHovered
              ? theme.isDark
                ? 'rgba(255, 255, 255, 0.045)'
                : 'rgba(17, 24, 39, 0.04)'
              : 'transparent',
          border: 'none',
          color: theme.textPrimary,
          cursor: 'pointer',
          whiteSpace: 'nowrap',
          transition: 'background-color 0.14s ease',
        }}
      >
        <span
          aria-hidden="true"
          style={{
            width: 5,
            height: 5,
            borderRadius: 1,
            background: pipColor,
            flexShrink: 0,
            opacity: isLiveMuted && aiState !== 'speaking' ? 0.55 : 1,
            animation:
              isStartingMic || aiState === 'thinking'
                ? 'spatialPulseDot 1.3s ease-in-out infinite'
                : undefined,
          }}
        />
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          style={{
            width: canvasW,
            height: canvasH,
            display: 'block',
            flexShrink: 0,
          }}
        />
        <span
          style={{
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
            fontSize: 10,
            fontWeight: 600,
            letterSpacing: '0.09em',
            color:
              isLiveMuted && aiState !== 'speaking' && aiState !== 'thinking'
                ? theme.textMuted
                : theme.textPrimary,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {telemetryLabel}
        </span>
      </button>

      {/* Hairline divider */}
      <span
        aria-hidden="true"
        style={{ width: 1, height: 18, background: dividerColor, flexShrink: 0 }}
      />

      {/* Segment 2: Tactile Mic Mute / Unmute */}
      <button
        type="button"
        aria-pressed={isLiveMuted}
        aria-label={isLiveMuted ? 'Unmute microphone' : 'Mute microphone'}
        title={isLiveMuted ? 'Unmute microphone' : 'Mute microphone'}
        onClick={() => {
          if (onToggleMute) {
            onToggleMute();
          } else {
            onStartVoice();
          }
        }}
        style={{
          width: 34,
          height: '100%',
          padding: 0,
          border: 'none',
          background: isLiveMuted
            ? theme.isDark
              ? 'rgba(255, 255, 255, 0.06)'
              : 'rgba(17, 24, 39, 0.06)'
            : 'transparent',
          color: isLiveMuted
            ? theme.isDark
              ? 'var(--hig-tint)'
              : '#c2410c'
            : theme.textPrimary,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer',
          flexShrink: 0,
          transition: 'background-color 0.14s ease, color 0.14s ease',
        }}
      >
        {isLiveMuted ? (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="2" y1="2" x2="22" y2="22" />
            <path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2" />
            <path d="M5 10v2a7 7 0 0 0 12 5" />
            <path d="M15 9.34V5a3 3 0 0 0-5.68-1.33" />
            <path d="M9 9v3a3 3 0 0 0 5.12 2.12" />
            <line x1="12" y1="19" x2="12" y2="22" />
          </svg>
        ) : (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
            <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
            <line x1="12" y1="19" x2="12" y2="22" />
          </svg>
        )}
      </button>

      {/* Segment 3: Tactile Stop / End Voice Link */}
      {onEndVoice && (
        <>
          <span
            aria-hidden="true"
            style={{ width: 1, height: 18, background: dividerColor, flexShrink: 0 }}
          />
          <button
            type="button"
            onClick={onEndVoice}
            onMouseEnter={() => setEndHovered(true)}
            onMouseLeave={() => setEndHovered(false)}
            aria-label="End live voice session"
            title="End live voice session and release microphone"
            style={{
              height: '100%',
              padding: isMobile ? '0 10px' : '0 11px',
              border: 'none',
              background: endHovered
                ? theme.isDark
                  ? 'rgba(239, 68, 68, 0.14)'
                  : 'rgba(220, 38, 38, 0.08)'
                : 'transparent',
              color: endHovered
                ? theme.isDark
                  ? '#f87171'
                  : '#dc2626'
                : theme.textSecondary,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              cursor: 'pointer',
              flexShrink: 0,
              transition: 'background-color 0.14s ease, color 0.14s ease',
            }}
          >
            <span
              aria-hidden="true"
              style={{
                width: 8,
                height: 8,
                borderRadius: 1.5,
                background: 'currentColor',
                display: 'inline-block',
              }}
            />
            {!isMobile && (
              <span
                style={{
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                  fontSize: 10,
                  fontWeight: 600,
                  letterSpacing: '0.09em',
                }}
              >
                END
              </span>
            )}
          </button>
        </>
      )}
    </div>
  );
}
