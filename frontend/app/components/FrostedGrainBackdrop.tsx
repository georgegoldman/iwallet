'use client';

import React, { useEffect, useState } from 'react';

export interface FrostedGrainBackdropProps {
  active: boolean;
}

/**
 * Lightweight pre-diffused Warm Obsidian/Terracotta & Analog Film-Grain Backdrop.
 * Uses pre-softened static radial gradients + a single once-per-mount canvas grain/dust tile
 * with zero full-viewport `backdrop-filter: blur(...)`, zero live SVG `<feTurbulence>`,
 * and zero continuous CSS transform animations underneath blur passes.
 */
const FrostedGrainBackdrop = React.memo(function FrostedGrainBackdrop({
  active,
}: FrostedGrainBackdropProps) {
  const [speckleTileUrl, setSpeckleTileUrl] = useState<string>('');

  // Generate a single static analog film-grain + etched micro-dust tile once on mount (zero RAF overhead)
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Deterministic LCG PRNG so the analog print grain & flecks look crisp and consistent
    let seed = 918273;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    // Subtle matte sandblast / film grain baked into raw pixels (replaces expensive live SVG feTurbulence)
    const imgData = ctx.createImageData(size, size);
    const data = imgData.data;
    for (let i = 0; i < data.length; i += 4) {
      const n = rand();
      const bright = n > 0.5 ? 255 : 18;
      const alpha = Math.floor(Math.abs(n - 0.5) * 28);
      data[i] = bright;
      data[i + 1] = bright;
      data[i + 2] = bright;
      data[i + 3] = alpha;
    }
    ctx.putImageData(imgData, 0, 0);

    // Fine charcoal dust specks
    for (let i = 0; i < 150; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const r = 0.45 + rand() * 1.1;
      const alpha = 0.08 + rand() * 0.2;
      ctx.fillStyle = `rgba(6, 6, 6, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(x, y, r, r * (0.65 + rand() * 0.7), rand() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }

    // Subtle monochrome etched-glass micro-flecks
    for (let i = 0; i < 72; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const r = 0.35 + rand() * 0.85;
      const alpha = 0.04 + rand() * 0.1;
      ctx.fillStyle = `rgba(245, 245, 245, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    setSpeckleTileUrl(canvas.toDataURL('image/png'));
  }, []);

  return (
    <div
      aria-hidden="true"
      style={{
        position: 'absolute',
        inset: 0,
        zIndex: 2,
        pointerEvents: 'none',
        overflow: 'hidden',
        contain: 'strict',
        opacity: active ? 1 : 0,
        visibility: active ? 'visible' : 'hidden',
        transition: active
          ? 'opacity 0.55s cubic-bezier(0.22, 1, 0.36, 1), visibility 0s linear 0s'
          : 'opacity 0.42s cubic-bezier(0.22, 1, 0.36, 1), visibility 0s linear 0.42s',
      }}
    >
      {/* LAYER 1: Pre-Diffused Monochrome Obsidian Editorial Canvas (matching Home & Docs) */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background: [
            'radial-gradient(ellipse 68% 48% at 50% 24%, rgba(255, 255, 255, 0.055) 0%, rgba(255, 255, 255, 0.02) 42%, transparent 78%)',
            'radial-gradient(ellipse 92% 54% at 50% 96%, rgba(5, 5, 5, 0.96) 0%, rgba(10, 10, 10, 0.82) 52%, transparent 100%)',
            'linear-gradient(180deg, #111111 0%, #0a0a0a 46%, #080808 82%, #050505 100%)',
          ].join(', '),
        }}
      />

      {/* LAYER 2: Baked Static Analog Film Grain & Micro-Dust Tile */}
      {speckleTileUrl && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            backgroundImage: `url("${speckleTileUrl}")`,
            backgroundRepeat: 'repeat',
            backgroundSize: '256px 256px',
            opacity: 0.72,
          }}
        />
      )}
    </div>
  );
});

export default FrostedGrainBackdrop;
