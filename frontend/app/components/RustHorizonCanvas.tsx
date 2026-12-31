'use client';

import React, { useEffect, useRef } from 'react';

interface RustPhysicsExports {
  memory: WebAssembly.Memory;
  get_horizon_ribbon_ptr: () => number;
  get_horizon_particle_ptr: () => number;
  get_horizon_ribbon_count: () => number;
  get_horizon_ribbon_points: () => number;
  get_horizon_particle_count: () => number;
  init_horizon_engine: (seed: number) => void;
  trigger_horizon_pulse: (mode: number) => void;
  step_horizon_engine: (
    time: number,
    dt: number,
    pointerX: number,
    pointerY: number,
    scrollP: number,
    mode: number
  ) => void;
}

export interface RustHorizonCanvasProps {
  mode?: number;
  pulseSeq?: number;
}

const CHAIN_SPRITE_REVISION = 'chains-v7';
const RIBBON_STRIDE = 3; // [x, y, intensity]
const PARTICLE_STRIDE = 7; // [x, y, prev_x, prev_y, size, alpha, tone]

type ChainSpriteKind =
  | 'STELLAR'
  | 'SUI'
  | 'SOLANA'
  | 'POLYGON'
  | 'BASE'
  | 'BNB'
  | 'ARBITRUM';

interface ChainSprite {
  canvas: HTMLCanvasElement;
  trailRgb: string;
}

/**
 * Pre-rasterizes the 7 supported chain logos (`Stellar`, `Sui`, `Solana`, `Polygon`,
 * `Base`, `BNB`, `Arbitrum`) into Retina 72x72 offscreen canvases once at mount for zero-GC 60fps rendering.
 */
function buildChainSprites(): ChainSprite[] {
  const kinds: Array<{ kind: ChainSpriteKind; trailRgb: string }> = [
    { kind: 'STELLAR', trailRgb: '100, 116, 139' },
    { kind: 'SUI', trailRgb: '77, 162, 255' },
    { kind: 'SOLANA', trailRgb: '20, 241, 149' },
    { kind: 'POLYGON', trailRgb: '130, 71, 229' },
    { kind: 'BASE', trailRgb: '0, 82, 255' },
    { kind: 'BNB', trailRgb: '240, 185, 11' },
    { kind: 'ARBITRUM', trailRgb: '40, 160, 240' },
  ];

  return kinds.map(({ kind, trailRgb }) => {
    const size = 72;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d');
    if (!ctx) return { canvas: c, trailRgb };

    const pad = 4;
    const scale = (size - pad * 2) / 32;
    ctx.save();
    ctx.translate(pad, pad);
    ctx.scale(scale, scale);

    if (kind === 'SUI') {
      ctx.beginPath();
      ctx.arc(16, 16, 15.5, 0, Math.PI * 2);
      ctx.fillStyle = '#4DA2FF';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.42)';
      ctx.lineWidth = 1;
      ctx.stroke();

      const drop = new Path2D(
        'M16 6.2c-.35 0-.68.18-.88.48l-4.95 7.45a6.85 6.85 0 0 0-1.15 3.82c0 3.86 3.12 7 6.98 7s6.98-3.14 6.98-7a6.85 6.85 0 0 0-1.15-3.82l-4.95-7.45a1.05 1.05 0 0 0-.88-.48zm-3.25 11.75c0-1.18.42-2.25 1.12-3.08.35-.41.97-.36 1.24.1 1.02 1.72 2.48 2.66 4.46 3.04.58.11.86.79.52 1.28a4.75 4.75 0 0 1-3.98 2.13c-1.86 0-3.36-1.56-3.36-3.47z'
      );
      ctx.fillStyle = '#FFFFFF';
      ctx.fill(drop);
    } else if (kind === 'STELLAR') {
      ctx.beginPath();
      ctx.arc(16, 16, 15.5, 0, Math.PI * 2);
      ctx.fillStyle = '#0F172A';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.4)';
      ctx.lineWidth = 1.1;
      ctx.stroke();

      const p1 = new Path2D(
        'M10.4 18.2a6.1 6.1 0 0 1 8.85-7.22l1.82-.93a7.95 7.95 0 0 0-12.56 8.23l-2.06 1.05v2.05l17.9-9.12v-2.06l-13.95 7.1z'
      );
      const p2 = new Path2D(
        'M25.55 10.65l-17.9 9.12v2.06l3.27-1.67a7.95 7.95 0 0 0 12.58-7.44l2.05-1.04v-1.03zm-3.92 3.16a6.1 6.1 0 0 1-8.87 7.21l8.87-4.52v-2.69z'
      );
      ctx.fillStyle = '#FFFFFF';
      ctx.fill(p1);
      ctx.fill(p2);
    } else if (kind === 'SOLANA') {
      ctx.beginPath();
      ctx.arc(16, 16, 15.5, 0, Math.PI * 2);
      ctx.fillStyle = '#111116';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.34)';
      ctx.lineWidth = 1;
      ctx.stroke();

      const solGrad = ctx.createLinearGradient(8, 24, 24, 8);
      solGrad.addColorStop(0, '#9945FF');
      solGrad.addColorStop(0.55, '#43B4CA');
      solGrad.addColorStop(1, '#14F195');
      ctx.fillStyle = solGrad;
      ctx.fill(new Path2D('M9.0 12.0 L11.4 9.5 L23.0 9.5 L20.6 12.0 Z'));
      ctx.fill(new Path2D('M9.0 14.8 L20.6 14.8 L23.0 17.3 L11.4 17.3 Z'));
      ctx.fill(new Path2D('M9.0 22.5 L11.4 20.0 L23.0 20.0 L20.6 22.5 Z'));
    } else if (kind === 'POLYGON') {
      ctx.beginPath();
      ctx.arc(16, 16, 15.5, 0, Math.PI * 2);
      ctx.fillStyle = '#8247E5';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.4)';
      ctx.lineWidth = 1;
      ctx.stroke();

      const poly = new Path2D(
        'M14.1 13.3 L11.2 11.6 L8.3 13.3 L8.3 16.7 L11.2 18.4 L14.1 16.7 L17.9 14.4 L20.8 12.7 L23.7 14.4 L23.7 17.8 L20.8 19.5 L17.9 17.8'
      );
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2.35;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke(poly);
    } else if (kind === 'BASE') {
      ctx.beginPath();
      ctx.arc(16, 16, 15.5, 0, Math.PI * 2);
      ctx.fillStyle = '#0052FF';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.42)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Official Base white disc with left-center royal-blue cutout bar
      ctx.beginPath();
      ctx.arc(16, 16, 8.6, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.fillStyle = '#0052FF';
      ctx.fillRect(7.1, 14.8, 9.2, 2.4);
    } else if (kind === 'BNB') {
      ctx.beginPath();
      ctx.arc(16, 16, 15.5, 0, Math.PI * 2);
      ctx.fillStyle = '#F0B90B';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.42)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = '#FFFFFF';
      ctx.fill(new Path2D('M16 7.4 L20.6 12.0 L18.7 13.9 L16 11.2 L13.3 13.9 L11.4 12.0 Z'));
      ctx.fill(new Path2D('M16 24.6 L20.6 20.0 L18.7 18.1 L16 20.8 L13.3 18.1 L11.4 20.0 Z'));
      ctx.fill(new Path2D('M16 13.6 L18.4 16 L16 18.4 L13.6 16 Z'));
      ctx.fill(new Path2D('M9.6 13.6 L12.0 16 L9.6 18.4 L7.2 16 Z'));
      ctx.fill(new Path2D('M22.4 13.6 L24.8 16 L22.4 18.4 L20.0 16 Z'));
    } else if (kind === 'ARBITRUM') {
      ctx.beginPath();
      ctx.arc(16, 16, 15.5, 0, Math.PI * 2);
      ctx.fillStyle = '#213147';
      ctx.fill();
      ctx.strokeStyle = 'rgba(150, 190, 220, 0.55)';
      ctx.lineWidth = 1.1;
      ctx.stroke();

      // Arbitrum hexagonal shield outline
      ctx.strokeStyle = '#96BEDC';
      ctx.lineWidth = 1.45;
      ctx.lineJoin = 'round';
      ctx.stroke(new Path2D('M16 6.8 L23.8 11.3 L23.8 20.7 L16 25.2 L8.2 20.7 L8.2 11.3 Z'));

      // White left A-arch + signature Arbitrum sky-blue slashes
      ctx.fillStyle = '#FFFFFF';
      ctx.fill(new Path2D('M11.3 20.3 L14.9 11.1 L17.3 11.1 L13.7 20.3 Z'));
      ctx.fillStyle = '#12AAFF';
      ctx.fill(new Path2D('M16.1 16.5 L18.2 11.1 L20.3 11.1 L17.4 18.7 L18.5 21.1 L16.2 21.1 Z'));
      ctx.fill(new Path2D('M18.9 17.0 L20.7 12.6 L22.0 15.4 L20.1 20.1 Z'));
    }

    ctx.restore();
    return { canvas: c, trailRgb };
  });
}

/**
 * Clean, minimalist 60fps Rust/WASM rightward-flowing orbital wave canvas
 * with the 7 supported chain logos (`Stellar`, `Sui`, `Solana`, `Polygon`,
 * `Base`, `BNB`, `Arbitrum`) gliding left-to-right along the wave arcs.
 */
export default function RustHorizonCanvas({
  mode = 0,
  pulseSeq = 0,
}: RustHorizonCanvasProps) {
  const waveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const wasmRef = useRef<RustPhysicsExports | null>(null);
  const modeRef = useRef<number>(mode);
  const lastPulseSeqRef = useRef<number>(pulseSeq);

  modeRef.current = mode;

  useEffect(() => {
    if (pulseSeq !== lastPulseSeqRef.current) {
      lastPulseSeqRef.current = pulseSeq;
      wasmRef.current?.trigger_horizon_pulse(modeRef.current);
    }
  }, [pulseSeq]);

  useEffect(() => {
    const waveCanvas = waveCanvasRef.current;
    if (!waveCanvas) return;

    const waveCtx = waveCanvas.getContext('2d', { alpha: true });
    if (!waveCtx) return;

    const chainSprites = buildChainSprites();

    let disposed = false;
    let rafId = 0;
    let width = 1;
    let height = 1;
    let dpr = 1;

    let targetPx = 0;
    let targetPy = 0;
    let smoothPx = 0;
    let smoothPy = 0;
    let targetScroll = 0;
    let smoothScroll = 0;
    let isLight = document.documentElement.dataset.theme === 'light';

    const reducedMotion =
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

    const resize = () => {
      width = Math.max(1, window.innerWidth);
      height = Math.max(1, window.innerHeight);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      waveCanvas.width = Math.round(width * dpr);
      waveCanvas.height = Math.round(height * dpr);
      waveCanvas.style.width = `${width}px`;
      waveCanvas.style.height = `${height}px`;
      waveCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const onPointerMove = (e: PointerEvent) => {
      targetPx = (e.clientX / Math.max(1, width)) * 2 - 1;
      targetPy = (e.clientY / Math.max(1, height)) * 2 - 1;
    };
    const onPointerLeave = () => {
      targetPx = 0;
      targetPy = 0;
    };
    const onScroll = () => {
      const y = window.scrollY || 0;
      const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      targetScroll = Math.min(1, Math.max(0, y / maxScroll));
    };

    const themeObserver = new MutationObserver(() => {
      isLight = document.documentElement.dataset.theme === 'light';
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });

    resize();
    onScroll();
    window.addEventListener('resize', resize, { passive: true });
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerleave', onPointerLeave, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });

    let ribbonCount = 12;
    let ribbonPoints = 80;
    let particleCount = 420;
    let ribbonPtr = 0;
    let particlePtr = 0;
    let cachedBuf: ArrayBuffer | null = null;
    let ribbonView: Float32Array | null = null;
    let particleView: Float32Array | null = null;

    const ensureViews = (wasm: RustPhysicsExports) => {
      if (cachedBuf !== wasm.memory.buffer || !ribbonView || !particleView) {
        cachedBuf = wasm.memory.buffer;
        ribbonView = new Float32Array(
          cachedBuf,
          ribbonPtr,
          ribbonCount * ribbonPoints * RIBBON_STRIDE
        );
        particleView = new Float32Array(
          cachedBuf,
          particlePtr,
          particleCount * PARTICLE_STRIDE
        );
      }
    };

    const drawWavesAndTokenLogos = (wasm: RustPhysicsExports) => {
      ensureViews(wasm);
      if (!ribbonView || !particleView) return;

      waveCtx.clearRect(0, 0, width, height);

      // Anchor the wave tightly inside `[data-iws-wave-pocket]` between "moving." and the ticker dock,
      // and animate it out in lockstep with the main hero section as the user scrolls past the ticker.
      const heroEl = document.querySelector<HTMLElement>('[data-iws-hero]');
      const pocketEl = document.querySelector<HTMLElement>('[data-iws-wave-pocket]');
      const scrollY = window.scrollY || 0;
      const heroH = Math.max(420, heroEl?.offsetHeight || 620);
      const exitRaw = Math.min(1, Math.max(0, (scrollY - 36) / Math.max(240, heroH * 0.62)));
      const exitEased = exitRaw * exitRaw * (3 - 2 * exitRaw);
      const heroVisibility = Math.max(0, 1 - Math.pow(exitEased, 1.15));

      if (heroVisibility <= 0.01) {
        return;
      }

      const cx = width * 0.5;
      const scaleX = width * 0.5;

      let cy = height * 0.44;
      let scaleY = height * 0.22;
      if (pocketEl) {
        const rect = pocketEl.getBoundingClientRect();
        if (rect.height > 40) {
          const padTop = Math.min(18, rect.height * 0.1);
          const padBot = Math.min(18, rect.height * 0.1);
          const span = Math.max(96, rect.height - padTop - padBot);
          // Stage-0 ribbons span roughly [-0.05 .. +0.92] in normalized Y
          cy = rect.top + padTop + span * 0.08;
          scaleY = span * 0.92;
        }
      }

      const primaryRgb = isLight ? '24, 24, 27' : '226, 232, 240';
      const emeraldRgb = isLight ? '36, 138, 61' : '48, 209, 88';
      const neutralRgb = isLight ? '110, 110, 115' : '161, 161, 166';

      // 1. Crisp, clean Rust orbital wave curves
      waveCtx.save();
      waveCtx.globalAlpha = heroVisibility;
      waveCtx.lineCap = 'round';
      waveCtx.lineJoin = 'round';

      for (let r = 0; r < ribbonCount; r += 2) {
        const rNorm = r / Math.max(1, ribbonCount - 1);
        const baseOffset = r * ribbonPoints * RIBBON_STRIDE;
        const midIdx = baseOffset + Math.floor(ribbonPoints * 0.5) * RIBBON_STRIDE;
        const crestInt = ribbonView[midIdx + 2] || 0;
        const alphaBase = isLight
          ? (0.34 + crestInt * 0.36) * (1 - rNorm * 0.28)
          : (0.36 + crestInt * 0.46) * (1 - rNorm * 0.28);
        if (alphaBase <= 0.01) continue;

        waveCtx.beginPath();
        waveCtx.moveTo(
          cx + ribbonView[baseOffset]! * scaleX,
          cy + ribbonView[baseOffset + 1]! * scaleY
        );
        for (let p = 1; p < ribbonPoints - 1; p += 1) {
          const iCur = baseOffset + p * RIBBON_STRIDE;
          const iNext = baseOffset + (p + 1) * RIBBON_STRIDE;
          const px1 = cx + ribbonView[iCur]! * scaleX;
          const py1 = cy + ribbonView[iCur + 1]! * scaleY;
          const px2 = cx + ribbonView[iNext]! * scaleX;
          const py2 = cy + ribbonView[iNext + 1]! * scaleY;
          waveCtx.quadraticCurveTo(px1, py1, (px1 + px2) * 0.5, (py1 + py2) * 0.5);
        }
        const iLast = baseOffset + (ribbonPoints - 1) * RIBBON_STRIDE;
        waveCtx.lineTo(cx + ribbonView[iLast]! * scaleX, cy + ribbonView[iLast + 1]! * scaleY);

        const strandRgb = r === 0 ? primaryRgb : r % 4 === 0 ? emeraldRgb : neutralRgb;
        const grad = waveCtx.createLinearGradient(0, 0, width, 0);
        grad.addColorStop(0, `rgba(${strandRgb}, 0)`);
        grad.addColorStop(0.12, `rgba(${strandRgb}, ${(alphaBase * 0.78).toFixed(3)})`);
        grad.addColorStop(0.5, `rgba(${strandRgb}, ${alphaBase.toFixed(3)})`);
        grad.addColorStop(0.88, `rgba(${strandRgb}, ${(alphaBase * 0.78).toFixed(3)})`);
        grad.addColorStop(1, `rgba(${strandRgb}, 0)`);
        waveCtx.strokeStyle = grad;
        waveCtx.lineWidth = r === 0 ? 2.1 : r === 4 ? 1.6 : 1.25;
        waveCtx.stroke();
      }

      // 2. Supported chain logos (Stellar, Sui, Solana, Polygon, Base, BNB, Arbitrum) gliding rightward
      const ribbonRiderCount = Math.min(280, particleCount);
      for (let i = 0; i < ribbonRiderCount; i += 13) {
        const o = i * PARTICLE_STRIDE;
        const alpha = particleView[o + 5]!;
        if (alpha <= 0.08) continue;

        const x = cx + particleView[o]! * scaleX;
        const y = cy + particleView[o + 1]! * scaleY;
        const prevX = cx + particleView[o + 2]! * scaleX;
        const prevY = cy + particleView[o + 3]! * scaleY;
        const size = particleView[o + 4]!;

        const effAlpha = Math.min(1, Math.max(0.76, alpha * 1.45)) * heroVisibility;
        if (effAlpha <= 0.04) continue;

        const spriteIdx = Math.floor(i / 13) % chainSprites.length;
        const sprite = chainSprites[spriteIdx]!;

        const dx = x - prevX;
        const dy = y - prevY;
        const segLenSq = dx * dx + dy * dy;
        if (segLenSq > 0.02 && segLenSq < 6400) {
          const trailScale = 18;
          const tailX = x - dx * trailScale;
          const tailY = y - dy * trailScale;
          const tGrad = waveCtx.createLinearGradient(tailX, tailY, x, y);
          tGrad.addColorStop(0, `rgba(${sprite.trailRgb}, 0)`);
          tGrad.addColorStop(1, `rgba(${sprite.trailRgb}, ${(effAlpha * 0.78).toFixed(3)})`);
          waveCtx.beginPath();
          waveCtx.moveTo(tailX, tailY);
          waveCtx.lineTo(x, y);
          waveCtx.strokeStyle = tGrad;
          waveCtx.lineWidth = 2.4;
          waveCtx.stroke();
        }

        const radius = 12.5 + Math.min(3.5, size * 0.9);
        waveCtx.save();
        waveCtx.globalAlpha = effAlpha;
        waveCtx.shadowColor = isLight ? 'rgba(0, 0, 0, 0.14)' : 'rgba(0, 0, 0, 0.58)';
        waveCtx.shadowBlur = 8;
        waveCtx.shadowOffsetY = 2;
        waveCtx.drawImage(sprite.canvas, x - radius, y - radius, radius * 2, radius * 2);
        waveCtx.restore();
      }

      waveCtx.restore();
    };

    const bootWasm = async () => {
      try {
        const res = await fetch('/orb_physics.wasm?v=14', { cache: 'force-cache' });
        if (!res.ok || disposed) return;
        let instance: WebAssembly.Instance;
        if (typeof WebAssembly.instantiateStreaming === 'function') {
          try {
            instance = (await WebAssembly.instantiateStreaming(res.clone(), {})).instance;
          } catch {
            instance = (await WebAssembly.instantiate(await res.arrayBuffer(), {})).instance;
          }
        } else {
          instance = (await WebAssembly.instantiate(await res.arrayBuffer(), {})).instance;
        }
        if (disposed) return;
        const exp = instance.exports as unknown as RustPhysicsExports;
        if (typeof exp.step_horizon_engine !== 'function') return;

        exp.init_horizon_engine(20261229);
        wasmRef.current = exp;
        ribbonCount = exp.get_horizon_ribbon_count();
        ribbonPoints = exp.get_horizon_ribbon_points();
        particleCount = exp.get_horizon_particle_count();
        ribbonPtr = exp.get_horizon_ribbon_ptr();
        particlePtr = exp.get_horizon_particle_ptr();

        if (reducedMotion) {
          exp.step_horizon_engine(2.2, 0.016, 0, 0, 0, modeRef.current);
          drawWavesAndTokenLogos(exp);
          return;
        }

        const startTs = performance.now();
        let lastTs = startTs;

        const tick = (now: number) => {
          if (disposed) return;
          rafId = window.requestAnimationFrame(tick);
          if (document.visibilityState === 'hidden') {
            lastTs = now;
            return;
          }

          const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
          lastTs = now;
          const elapsed = (now - startTs) / 1000;

          const kPtr = 1 - Math.exp(-dt * 7.5);
          smoothPx += (targetPx - smoothPx) * kPtr;
          smoothPy += (targetPy - smoothPy) * kPtr;

          const kScr = 1 - Math.exp(-dt * 6.5);
          smoothScroll += (targetScroll - smoothScroll) * kScr;

          // Keep strictly on Stage 0: clean rightward-moving wave arcs with gliding token logos
          exp.step_horizon_engine(elapsed, dt, smoothPx, smoothPy, 0, modeRef.current);
          drawWavesAndTokenLogos(exp);
        };

        rafId = window.requestAnimationFrame(tick);
      } catch {
        // Non-fatal: page remains crisp even if WASM fails to load
      }
    };
    void bootWasm();

    return () => {
      disposed = true;
      wasmRef.current = null;
      if (rafId) window.cancelAnimationFrame(rafId);
      themeObserver.disconnect();
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerleave', onPointerLeave);
      window.removeEventListener('scroll', onScroll);
    };
  }, [CHAIN_SPRITE_REVISION]);

  return (
    <canvas
      ref={waveCanvasRef}
      aria-hidden="true"
      style={{
        position: 'fixed',
        inset: 0,
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        zIndex: 0,
      }}
    />
  );
}
