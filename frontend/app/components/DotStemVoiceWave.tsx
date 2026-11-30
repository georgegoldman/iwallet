'use client';

import React, { useEffect, useRef } from 'react';

export interface DotStemVoiceWaveProps {
  active?: boolean;
  /** Optional normalized 0..1 microphone RMS level from Gemini Live AudioWorklet. */
  audioLevel?: number;
  width?: number;
  height?: number;
  onClick?: () => void;
}

// 11 symmetrical vertical stem envelope matching Screencast From 2026-11-19 15-06-07.webm
const STEM_ENVELOPE = [0.34, 0.52, 0.72, 0.88, 0.96, 1.0, 0.96, 0.88, 0.72, 0.52, 0.34];

export default function DotStemVoiceWave({
  active = true,
  audioLevel,
  width = 176,
  height = 54,
  onClick,
}: DotStemVoiceWaveProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const externalLevelRef = useRef<number | undefined>(audioLevel);
  externalLevelRef.current = audioLevel;
  const useExternalAudio = audioLevel !== undefined;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);

    // When Gemini Live is NOT providing `audioLevel`, attach a lightweight Web Audio analyser
    // so browser SpeechRecognition mode also drives the 11 dot-stems from real mic energy.
    let audioCtx: AudioContext | null = null;
    let analyser: AnalyserNode | null = null;
    let freqData: Uint8Array | null = null;
    let micStream: MediaStream | null = null;
    let cancelled = false;

    if (
      active &&
      !useExternalAudio &&
      typeof navigator !== 'undefined' &&
      navigator.mediaDevices?.getUserMedia
    ) {
      navigator.mediaDevices
        .getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        })
        .then((stream) => {
          if (cancelled) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          micStream = stream;
          const AudioContextClass =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
          if (!AudioContextClass) return;
          audioCtx = new AudioContextClass();
          const source = audioCtx.createMediaStreamSource(stream);
          analyser = audioCtx.createAnalyser();
          analyser.fftSize = 64;
          analyser.smoothingTimeConstant = 0.74;
          source.connect(analyser);
          freqData = new Uint8Array(analyser.frequencyBinCount);
        })
        .catch(() => {
          // Graceful organic harmonic fallback if mic analyser is unavailable
        });
    }

    const stemCount = STEM_ENVELOPE.length;
    const smoothedHalfSpans = new Float32Array(stemCount);
    let animId = 0;
    let lastTime = performance.now();
    let elapsed = 0;

    const render = (now: number) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      elapsed += dt;

      if (analyser && freqData) {
        analyser.getByteFrequencyData(freqData as Uint8Array<ArrayBuffer>);
      }

      const cy = height * 0.5;
      const maxHalfSpan = Math.max(8, height * 0.41);
      const dotRadius = Math.max(2.6, Math.min(3.4, height * 0.062));
      const padX = Math.max(12, dotRadius * 3.5);
      const usableW = Math.max(40, width - padX * 2);
      const stepX = stemCount > 1 ? usableW / (stemCount - 1) : 0;

      const extLvl = externalLevelRef.current;
      const isAct = activeRef.current;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

      for (let i = 0; i < stemCount; i++) {
        const env = STEM_ENVELOPE[i]!;
        const centerDist = Math.abs(i - (stemCount - 1) / 2);
        let targetNorm = 0;

        if (isAct) {
          // Organic traveling harmonic carrier so adjacent stems dance naturally
          const waveA = Math.sin(elapsed * 7.8 - centerDist * 0.72) * 0.5 + 0.5;
          const waveB = Math.sin(elapsed * 12.4 + i * 1.15) * 0.5 + 0.5;
          const waveC = Math.cos(elapsed * 4.6 - i * 0.55) * 0.5 + 0.5;
          const organicCarrier = waveA * 0.48 + waveB * 0.34 + waveC * 0.18;

          if (extLvl !== undefined) {
            // Boost subtle human speech RMS into responsive visual movement, keeping gentle idle breathing
            const boostedVoice = Math.min(1, Math.pow(Math.max(0, extLvl) * 5.2, 0.72));
            const floorBreath = 0.12 + organicCarrier * 0.16;
            targetNorm = Math.min(1, floorBreath + boostedVoice * (0.42 + organicCarrier * 0.68)) * env;
          } else if (freqData && freqData.length > 0) {
            const binIdx = Math.min(freqData.length - 1, 1 + Math.floor((i / stemCount) * 14));
            const symBinIdx = Math.min(
              freqData.length - 1,
              1 + Math.floor(((stemCount - 1 - i) / stemCount) * 14)
            );
            const bandEnergy = ((freqData[binIdx] || 0) + (freqData[symBinIdx] || 0)) / (2 * 255);
            const boostedBand = Math.min(1, Math.pow(bandEnergy * 1.85, 0.8));
            const floorBreath = 0.12 + organicCarrier * 0.16;
            targetNorm =
              Math.min(1, floorBreath + boostedBand * (0.45 + organicCarrier * 0.62)) * env;
          } else {
            // Pure procedural live speech cadence fallback
            const syllablePulse =
              0.38 +
              0.42 * Math.max(0, Math.sin(elapsed * 3.7)) +
              0.2 * Math.max(0, Math.cos(elapsed * 6.1));
            targetNorm = Math.min(1, (0.14 + syllablePulse * organicCarrier * 0.92) * env);
          }
        }

        const targetHalf = targetNorm * maxHalfSpan;
        const cur = smoothedHalfSpans[i]!;
        // Fast attack on speech transients, smooth decay between words
        const lerpRate = targetHalf > cur ? Math.min(1, dt * 22) : Math.min(1, dt * 11);
        const nextHalf = cur + (targetHalf - cur) * lerpRate;
        smoothedHalfSpans[i] = nextHalf;

        const x = padX + i * stepX;
        const topY = cy - nextHalf;
        const botY = cy + nextHalf;

        // 1. Vertical luminous stem connecting the two endpoint dots
        if (nextHalf > 1.2) {
          const stemAlpha = Math.min(0.86, 0.36 + (nextHalf / maxHalfSpan) * 0.52);
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(x, topY);
          ctx.lineTo(x, botY);
          ctx.lineWidth = 1.65;
          ctx.lineCap = 'round';
          ctx.strokeStyle = `rgba(255, 255, 255, ${stemAlpha.toFixed(3)})`;
          ctx.shadowColor = 'rgba(255, 255, 255, 0.55)';
          ctx.shadowBlur = 5;
          ctx.stroke();
          ctx.restore();
        }

        // 2. Glowing white endpoint spheres (fuse cleanly into a single glowing pill/dot when quiet)
        ctx.save();
        ctx.fillStyle = '#ffffff';
        ctx.shadowColor = 'rgba(255, 255, 255, 0.95)';
        ctx.shadowBlur = 10;

        if (nextHalf <= 1.35) {
          ctx.beginPath();
          ctx.arc(x, cy, dotRadius, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.arc(x, topY, dotRadius, 0, Math.PI * 2);
          ctx.fill();

          ctx.beginPath();
          ctx.arc(x, botY, dotRadius, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      ctx.restore();
      animId = requestAnimationFrame(render);
    };

    animId = requestAnimationFrame(render);

    return () => {
      cancelled = true;
      cancelAnimationFrame(animId);
      if (micStream) {
        micStream.getTracks().forEach((t) => t.stop());
      }
      if (audioCtx) {
        void audioCtx.close().catch(() => {});
      }
    };
  }, [active, height, useExternalAudio, width]);

  return (
    <canvas
      ref={canvasRef}
      onClick={onClick}
      style={{
        width,
        height,
        display: 'block',
        cursor: onClick ? 'pointer' : 'default',
        flexShrink: 0,
      }}
    />
  );
}
