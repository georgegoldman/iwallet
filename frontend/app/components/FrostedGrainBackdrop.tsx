'use client';

import React, { useEffect, useState } from 'react';

export interface FrostedGrainBackdropProps {
  active: boolean;
}

const FRACTAL_GRAIN_SVG_URI = `url("data:image/svg+xml,%3Csvg viewBox='0 0 220 220' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.82' numOctaves='4' stitchTiles='stitch'/%3E%3CfeColorMatrix type='saturate' values='0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='0.95'/%3E%3C/svg%3E")`;

/**
 * Tactile 3-layer Frosted Etched-Glass, Diffused Warm Silhouette & Analog Film-Grain/Dust Backdrop.
 * Cross-fades smoothly into place when a chat or Gemini Live voice conversation is active.
 */
export default function FrostedGrainBackdrop({ active }: FrostedGrainBackdropProps) {
  const [speckleTileUrl, setSpeckleTileUrl] = useState<string>('');

  // Generate a static analog micro-dust & etched-glass fleck tile once on mount (zero RAF overhead)
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const size = 340;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Deterministic LCG PRNG so the analog print flecks look natural and consistent
    let seed = 918273;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    // Fine dark espresso & charcoal dust specks
    for (let i = 0; i < 210; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const r = 0.45 + rand() * 1.15;
      const alpha = 0.08 + rand() * 0.24;
      ctx.fillStyle = `rgba(14, 6, 3, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(x, y, r, r * (0.65 + rand() * 0.7), rand() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }

    // Subtle warm ivory etched-glass micro-flecks
    for (let i = 0; i < 95; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const r = 0.35 + rand() * 0.9;
      const alpha = 0.05 + rand() * 0.16;
      ctx.fillStyle = `rgba(255, 244, 230, ${alpha.toFixed(3)})`;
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
        opacity: active ? 1 : 0,
        transition: 'opacity 0.72s cubic-bezier(0.22, 1, 0.36, 1)',
        willChange: 'opacity',
      }}
    >
      <style>{`
        @keyframes frostedSilhouetteDrift {
          0%, 100% {
            transform: translate3d(0px, 0px, 0) scale(1);
          }
          50% {
            transform: translate3d(14px, -12px, 0) scale(1.045);
          }
        }
      `}</style>

      {/* LAYER 1: Sub-Surface High-Contrast Organic Light & Shadow Forms (Behind the Frosted Glass) */}
      <div
        style={{
          position: 'absolute',
          inset: '-8%',
          background:
            'linear-gradient(180deg, #351508 0%, #240d04 42%, #0b0503 78%, #050201 100%)',
        }}
      >
        {/* Frosted Champagne / Warm Ivory Perimeter Rim Mist (Upper Left & Upper Right) */}
        <div
          style={{
            position: 'absolute',
            top: '-6%',
            left: '-8%',
            width: '54%',
            height: '58%',
            borderRadius: '50%',
            background:
              'radial-gradient(circle, rgba(255, 236, 214, 0.30) 0%, rgba(255, 190, 138, 0.12) 48%, transparent 74%)',
          }}
        />
        <div
          style={{
            position: 'absolute',
            top: '-4%',
            right: '-10%',
            width: '56%',
            height: '62%',
            borderRadius: '50%',
            background:
              'radial-gradient(circle, rgba(255, 234, 210, 0.28) 0%, rgba(255, 172, 108, 0.11) 50%, transparent 75%)',
          }}
        />

        {/* Central Organic Silhouette: Dark Espresso Crown + Sunlit Warm Peach/Terracotta Core */}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            animation: active ? 'frostedSilhouetteDrift 22s ease-in-out infinite' : 'none',
          }}
        >
          {/* Upper Dark Umber Crown */}
          <div
            style={{
              position: 'absolute',
              top: '7%',
              left: '31%',
              width: '38%',
              height: '26%',
              borderRadius: '50%',
              background:
                'radial-gradient(ellipse at center, rgba(12, 4, 2, 0.94) 0%, rgba(26, 9, 4, 0.72) 55%, transparent 82%)',
            }}
          />
          {/* Sunlit Peach / Amber / Terracotta Center Core */}
          <div
            style={{
              position: 'absolute',
              top: '18%',
              left: '24%',
              width: '52%',
              height: '46%',
              borderRadius: '50%',
              background:
                'radial-gradient(ellipse at 46% 38%, rgba(255, 206, 156, 0.72) 0%, rgba(238, 108, 34, 0.62) 38%, rgba(146, 48, 12, 0.42) 68%, transparent 88%)',
            }}
          />
        </div>

        {/* Deep Velvety Obsidian-Charcoal Shadow Grounding the Lower Frame */}
        <div
          style={{
            position: 'absolute',
            left: '-10%',
            right: '-10%',
            bottom: '-6%',
            height: '52%',
            background:
              'radial-gradient(ellipse at 50% 85%, rgba(5, 3, 2, 0.98) 0%, rgba(9, 4, 2, 0.92) 48%, rgba(16, 7, 3, 0.55) 75%, transparent 100%)',
          }}
        />
      </div>

      {/* LAYER 2: Heavy Frosted Etched-Glass Diffusion Plane */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          backdropFilter: 'blur(54px) saturate(118%) contrast(106%)',
          WebkitBackdropFilter: 'blur(54px) saturate(118%) contrast(106%)',
          background:
            'linear-gradient(180deg, rgba(255, 238, 220, 0.08) 0%, rgba(28, 12, 5, 0.22) 48%, rgba(6, 3, 2, 0.76) 100%)',
        }}
      />

      {/* LAYER 3A: Fine Matte Sandblast / Analog Film Grain */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          backgroundImage: FRACTAL_GRAIN_SVG_URI,
          backgroundRepeat: 'repeat',
          backgroundSize: '210px 210px',
          mixBlendMode: 'overlay',
          opacity: 0.34,
        }}
      />

      {/* LAYER 3B: Organic Micro-Dust & Etched Glass Flecks */}
      {speckleTileUrl && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            backgroundImage: `url("${speckleTileUrl}")`,
            backgroundRepeat: 'repeat',
            backgroundSize: '340px 340px',
            opacity: 0.78,
          }}
        />
      )}
    </div>
  );
}
