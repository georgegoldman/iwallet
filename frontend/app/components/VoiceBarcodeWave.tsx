'use client';

import React, { useEffect, useRef } from 'react';

export interface VoiceBarcodeWaveProps {
  mode: 'listening' | 'speaking';
  width?: number;
  height?: number;
  compact?: boolean;
  onClick?: () => void;
}

// 22-bar barcode width & opacity rhythm matching Screencast From 2026-11-13 15-28-06.webm
const BAR_SPECS: Array<{ w: number; baseAlpha: number }> = [
  { w: 7.0, baseAlpha: 0.94 },
  { w: 3.4, baseAlpha: 0.78 },
  { w: 7.4, baseAlpha: 0.92 },
  { w: 5.0, baseAlpha: 0.80 },
  { w: 7.0, baseAlpha: 0.90 },
  { w: 3.4, baseAlpha: 0.74 },
  { w: 5.4, baseAlpha: 0.78 },
  { w: 3.4, baseAlpha: 0.75 },
  { w: 5.6, baseAlpha: 0.88 },
  { w: 3.4, baseAlpha: 0.76 },
  { w: 5.6, baseAlpha: 0.92 },
  { w: 3.4, baseAlpha: 0.86 },
  { w: 3.6, baseAlpha: 0.95 },
  { w: 5.6, baseAlpha: 0.84 },
  { w: 3.4, baseAlpha: 0.76 },
  { w: 7.0, baseAlpha: 0.92 },
  { w: 5.0, baseAlpha: 0.80 },
  { w: 7.4, baseAlpha: 0.90 },
  { w: 3.4, baseAlpha: 0.75 },
  { w: 7.0, baseAlpha: 0.88 },
  { w: 3.4, baseAlpha: 0.76 },
  { w: 5.4, baseAlpha: 0.86 },
];

interface CrestSpeck {
  x: number;
  y: number;
  vy: number;
  alpha: number;
  life: number;
  maxLife: number;
}

export default function VoiceBarcodeWave({
  mode,
  width = 240,
  height = 110,
  compact = false,
  onClick,
}: VoiceBarcodeWaveProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const modeRef = useRef(mode);
  modeRef.current = mode;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);

    // Optional live microphone Web Audio API analyser when mode === 'listening'
    let audioCtx: AudioContext | null = null;
    let analyser: AnalyserNode | null = null;
    let freqData: Uint8Array | null = null;
    let micStream: MediaStream | null = null;
    let cancelled = false;

    if (
      mode === 'listening' &&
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
            window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
          if (!AudioContextClass) return;
          audioCtx = new AudioContextClass();
          const source = audioCtx.createMediaStreamSource(stream);
          analyser = audioCtx.createAnalyser();
          analyser.fftSize = 64;
          analyser.smoothingTimeConstant = 0.78;
          source.connect(analyser);
          freqData = new Uint8Array(analyser.frequencyBinCount);
        })
        .catch(() => {
          // Smooth procedural wave fallback if mic stream isn't attached
        });
    }

    const barCount = BAR_SPECS.length;
    const currentHeights = new Float32Array(barCount);
    const prevHeights = new Float32Array(barCount);
    const specks: CrestSpeck[] = [];

    let animId = 0;
    let lastTime = performance.now();
    let elapsed = 0;

    const render = (now: number) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      elapsed += dt;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

      // Compute total layout width to center the 22 barcode bars horizontally
      const gap = compact ? 2.4 : 3.2;
      const rawBarWidthSum = BAR_SPECS.reduce((acc, b) => acc + b.w, 0);
      const targetContentWidth = width * (compact ? 0.88 : 0.82);
      const totalGapWidth = gap * (barCount - 1);
      const widthScale = Math.max(0.45, (targetContentWidth - totalGapWidth) / rawBarWidthSum);

      const actualTotalWidth =
        BAR_SPECS.reduce((acc, b) => acc + b.w * widthScale, 0) + totalGapWidth;
      let cursorX = (width - actualTotalWidth) * 0.5;

      const baselineY = height * (compact ? 0.86 : 0.78);
      const maxBarHeight = height * (compact ? 0.68 : 0.56);
      const minBarHeight = maxBarHeight * 0.27;

      // Read live mic energy if available
      let liveMicBoost = 0;
      if (analyser && freqData) {
        analyser.getByteFrequencyData(freqData as Uint8Array<ArrayBuffer>);
        let sum = 0;
        const bins = Math.min(16, freqData.length);
        for (let i = 1; i < bins; i++) sum += freqData[i];
        liveMicBoost = Math.min(1, sum / (bins * 145));
      }

      const activeMode = modeRef.current;
      // Speaking has a slightly brisker syllable cadence; listening flows smoothly and responds to voice
      const speed = activeMode === 'speaking' ? 3.85 : 3.35 + liveMicBoost * 1.4;

      // Syllable / breath envelope so twin-arch and center-crest shapes alternate like the screencast
      const syllableMod =
        activeMode === 'speaking'
          ? 0.82 + 0.18 * Math.sin(elapsed * 5.2) * Math.cos(elapsed * 2.3)
          : 0.86 + 0.14 * Math.sin(elapsed * 3.1) + liveMicBoost * 0.22;

      for (let i = 0; i < barCount; i++) {
        const spec = BAR_SPECS[i];
        const bw = spec.w * widthScale;
        const u = i / (barCount - 1); // 0..1 across the barcode

        // Multi-harmonic wave superposition producing the exact screencast silhouettes:
        // - Frame 00:00: left crest + center-right crest
        // - Frame 00:01: twin rounded arches
        // - Frame 00:02: center peak + outer rises
        const w1 = Math.sin(u * Math.PI * 2.15 - elapsed * speed);
        const w2 = Math.cos(u * Math.PI * 3.1 + elapsed * (speed * 0.72)) * 0.62;
        const w3 = Math.sin(u * Math.PI * 1.35 + elapsed * (speed * 0.44)) * 0.42;

        // Normalize combined wave into 0..1
        let normalized = (w1 + w2 + w3 + 2.04) / 4.08;
        normalized = Math.max(0, Math.min(1, normalized));
        // Smooth S-curve shaping for crisp peaks and smooth valleys
        const shaped = Math.pow(normalized, 1.25) * Math.min(1.08, syllableMod);

        // If live mic frequency bin is active, blend in per-band reactivity
        let micBand = 0;
        if (analyser && freqData) {
          const binIdx = Math.min(
            freqData.length - 1,
            1 + Math.floor(Math.abs(u - 0.5) * 2 * 10)
          );
          micBand = (freqData[binIdx] / 255) * 0.38;
        }

        const targetH = Math.min(
          maxBarHeight * 1.06,
          minBarHeight + (maxBarHeight - minBarHeight) * Math.min(1.05, shaped + micBand)
        );

        const prevH = currentHeights[i] || targetH;
        prevHeights[i] = prevH;
        const nextH = prevH + (targetH - prevH) * Math.min(1, dt * 18);
        currentHeights[i] = nextH;

        // Spawn tiny 2px square crest specks above peaking bars (matching Frame 00:00 & 00:02)
        if (
          !compact &&
          nextH > maxBarHeight * 0.78 &&
          nextH < prevH &&
          specks.length < 6 &&
          Math.random() < 0.08
        ) {
          specks.push({
            x: cursorX + bw * 0.5,
            y: baselineY - nextH - (5 + Math.random() * 6),
            vy: -(6 + Math.random() * 8),
            alpha: 0.78,
            life: 0,
            maxLife: 0.45 + Math.random() * 0.35,
          });
        }

        const heightRatio = (nextH - minBarHeight) / Math.max(1, maxBarHeight - minBarHeight);
        const alpha = Math.min(1, spec.baseAlpha * (0.82 + heightRatio * 0.24));

        // Warm off-white / silver-ivory barcode fill matching the screencast
        ctx.fillStyle = `rgba(236, 234, 228, ${alpha.toFixed(3)})`;
        const barTopY = Math.round((baselineY - nextH) * 2) / 2;
        const barH = Math.max(4, baselineY - barTopY);
        ctx.fillRect(cursorX, barTopY, bw, barH);

        cursorX += bw + gap;
      }

      // Update & draw tiny floating crest pixel specks
      for (let s = specks.length - 1; s >= 0; s--) {
        const sp = specks[s];
        sp.life += dt;
        sp.y += sp.vy * dt;
        if (sp.life >= sp.maxLife) {
          specks.splice(s, 1);
          continue;
        }
        const fade = 1 - sp.life / sp.maxLife;
        ctx.fillStyle = `rgba(236, 234, 228, ${(sp.alpha * fade).toFixed(3)})`;
        ctx.fillRect(Math.round(sp.x), Math.round(sp.y), 2, 2);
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
      if (audioCtx && audioCtx.state !== 'closed') {
        audioCtx.close().catch(() => {});
      }
    };
  }, [mode, width, height, compact]);

  return (
    <div
      onClick={onClick}
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        cursor: onClick ? 'pointer' : 'default',
        userSelect: 'none',
      }}
      title={
        mode === 'listening'
          ? 'Listening to your voice command...'
          : 'Agent replying by voice...'
      }
    >
      <canvas
        ref={canvasRef}
        style={{
          width,
          height,
          display: 'block',
        }}
      />
    </div>
  );
}
