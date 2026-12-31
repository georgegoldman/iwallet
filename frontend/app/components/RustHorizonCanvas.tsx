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

const CHAIN_SPRITE_REVISION = 'chains-v31-silky-vacuum';
const RIBBON_STRIDE = 3; // [x, y, intensity]
const PARTICLE_STRIDE = 7; // [x, y, prev_x, prev_y, size, alpha, tone]

const WEB3ICONS_CDN =
  'https://cdn.jsdelivr.net/gh/0xa3k5/web3icons@main/packages/core/src/svgs';

// Canonical iWallet 'iw' cursive mascot paths (0 0 200 102.4 viewBox, matching IWalletLogo.tsx)
const IWALLET_MARK_BODY_PATH =
  'M90.98 81.18C93.92 78.23 96.06 74.15 98.13 70.53C101.93 63.88 105.68 57.16 109.93 50.79C112.93 46.28 116.76 40.89 122.98 41.85C127.94 42.62 129.62 47.9 129.82 52.25C130.29 62.66 127.77 73.56 129.66 83.8C129.85 83.7 130.12 83.82 130.29 83.7C132.17 82.4 133.65 79.88 135 78.08C138.78 73.02 141.92 67.25 144.47 61.47C145.4 59.38 147.53 56.07 147.79 53.89C148.01 52.08 146.2 49.6 145.71 47.84C144.72 44.32 145.23 40.03 146.9 36.77C150.26 30.2 159.44 28.54 162.67 36.16C164.45 40.38 162.41 45.09 162.05 49.31C167.55 53.88 175.6 53.55 181.32 49.52C183.43 48.04 185.29 45.48 187.66 44.46C191.21 42.94 195.5 44.95 195.96 48.97C196.48 53.52 191.93 56.69 188.7 59.04C178.32 66.6 169.3 66.88 157.79 61.89C155.2 65.57 153.48 70.34 151.43 74.42C148.45 80.36 144.95 86.22 140.46 91.13C137 94.9 132.69 98.89 127.13 98.37C120.74 97.78 118.29 93.89 117.2 88.04C115.63 79.67 117.26 70.84 117.06 62.43C114.46 65.2 112.64 69.46 110.8 72.84C107.41 79.03 103.81 85.26 99.44 90.82C95.89 95.34 91.21 99.32 85.03 98.21C80.11 97.33 78.5 92.93 77.55 88.63C75.99 81.61 77.92 73.87 78.9 66.88C79.18 64.92 79.9 62.88 79.94 60.89C79.95 60.62 79.67 60.4 79.65 60.13C70.42 72.2 63.77 87.15 50.26 95.38C43.76 99.33 34.6 99.93 29.74 93.15C27.62 90.21 26.91 86.16 26.54 82.64C26.12 78.6 27.02 73.08 27.95 69.11C28.24 67.86 28.73 66.52 28.87 65.25C28.9 64.99 28.64 64.76 28.65 64.5C24.49 68.96 18.49 76.11 12.93 78.66C9.43 80.26 4.78 78.51 4.08 74.47C3.14 69 9.79 66.18 13.09 63.06C19.74 56.79 25.02 49.64 30.2 42.15C31.68 40.01 32.81 37.61 34.33 35.49C36.71 32.18 40.59 29.6 44.79 30.98C46.18 31.44 47.21 32.48 47.97 33.69C50.35 37.5 48.84 41.23 47.83 45.2C45.47 54.42 42.02 63.4 40.75 72.88C40.27 76.5 39.32 80.64 41.17 83.94C41.9 84.13 42.32 84.42 43.14 84.32C47.09 83.8 52.67 76.64 55.22 73.72C59.2 69.17 62.56 63.91 65.82 58.84C69.78 52.68 74.04 46.69 77.91 40.46C80.84 35.74 84.49 29.21 91.03 29.82C97.08 30.38 98.01 37.09 97.04 41.86C95.27 50.54 93.64 59.27 92.21 68.01C91.51 72.27 90.28 77.01 90.98 81.18Z';

const IWALLET_MARK_DOT_PATH =
  'M57.09 11.01C57.03 15.34 53.82 20.02 49.68 21.43C44.66 23.15 40.09 20.13 40.18 14.81C40.26 10.2 43.74 5.71 48.21 4.37C53.15 2.9 57.16 5.93 57.09 11.01Z';

// Mascot pushing logical layout (204 x 132):
// Compact forward-leaning 'iw' mascot tucked snugly right behind the legible token coin with short,
// cute cartoon arms & hands braced firmly against the coin's back rim (x = 122)!
const MASCOT_LOGICAL_W = 204;
const MASCOT_LOGICAL_H = 132;
const MASCOT_COIN_X = 158;
const MASCOT_COIN_Y = 74;
const MASCOT_COIN_R = 36;

interface AgentMascotSprite {
  bodyCanvas: HTMLCanvasElement;
  handsCanvas: HTMLCanvasElement;
  fill: string;
  shade: string;
  glowRgb: string;
}

const AGENT_MASCOT_PALETTES: Array<{
  fill: string;
  shade: string;
  blush: string;
  brow: string;
  glowRgb: string;
}> = [
  // Canonical iWallet Vermilion mascot + colorful agent variants
  { fill: '#FB3401', shade: '#C82200', blush: 'rgba(180, 20, 0, 0.34)', brow: '#18181B', glowRgb: '251, 52, 1' },
  { fill: '#2563EB', shade: '#1D4ED8', blush: 'rgba(244, 63, 94, 0.36)', brow: '#0F172A', glowRgb: '56, 189, 248' },
  { fill: '#10B981', shade: '#047857', blush: 'rgba(251, 113, 133, 0.38)', brow: '#064E3B', glowRgb: '16, 185, 129' },
  { fill: '#7C3AED', shade: '#5B21B6', blush: 'rgba(244, 114, 182, 0.40)', brow: '#1E1B4B', glowRgb: '139, 92, 246' },
  { fill: '#F59E0B', shade: '#B45309', blush: 'rgba(239, 68, 68, 0.34)', brow: '#451A03', glowRgb: '245, 158, 11' },
  { fill: '#EC4899', shade: '#BE185D', blush: 'rgba(157, 23, 77, 0.32)', brow: '#500724', glowRgb: '236, 72, 153' },
];

/**
 * Pre-rasterizes the cheeky iWallet ('iw') mascot character in 6 vibrant colors in an active
 * forward-leaning PUSHING pose: split into `bodyCanvas` (leaning body + outstretched pushing arms + face)
 * behind the coin and `handsCanvas` (both 4-finger cartoon hands bracing against the back rim of the coin)
 * so every single token on the wave is visibly pushed forward by an iWallet mascot at 60fps.
 */
function buildAgentMascotSprites(): AgentMascotSprite[] {
  const bodyPath = new Path2D(IWALLET_MARK_BODY_PATH);
  const dotPath = new Path2D(IWALLET_MARK_DOT_PATH);

  return AGENT_MASCOT_PALETTES.map((pal) => {
    // 1. Back layer: forward-leaning 'iw' body + expressive determined/cheeky face + outstretched pushing arms
    const bodyCanvas = document.createElement('canvas');
    bodyCanvas.width = MASCOT_LOGICAL_W;
    bodyCanvas.height = MASCOT_LOGICAL_H;
    const ctx = bodyCanvas.getContext('2d');

    if (ctx) {
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';

      // Short, cute cartoon pushing arms tucked snugly into the back rim of the coin (x ≈ 122)
      // Upper arm bracing against top-back of coin
      ctx.beginPath();
      ctx.moveTo(106, 60);
      ctx.quadraticCurveTo(116, 56, 125, 60);
      ctx.strokeStyle = pal.shade;
      ctx.lineWidth = 12.5;
      ctx.stroke();
      ctx.strokeStyle = pal.fill;
      ctx.lineWidth = 9.0;
      ctx.stroke();

      // Lower arm driving into lower-back of coin
      ctx.beginPath();
      ctx.moveTo(100, 85);
      ctx.quadraticCurveTo(113, 89, 124, 86);
      ctx.strokeStyle = pal.shade;
      ctx.lineWidth = 12.5;
      ctx.stroke();
      ctx.strokeStyle = pal.fill;
      ctx.lineWidth = 9.0;
      ctx.stroke();

      // Compact, refined forward-leaning canonical cursive 'iw' mascot tucked closely behind the coin
      ctx.save();
      ctx.translate(10, 19);
      ctx.rotate(0.18);
      ctx.scale(0.62, 0.62);

      // Cursive 'iw' body + floating 'i' dot
      ctx.strokeStyle = pal.shade;
      ctx.lineWidth = 3.8;
      ctx.stroke(bodyPath);
      ctx.fillStyle = pal.fill;
      ctx.fill(bodyPath);

      ctx.stroke(dotPath);
      ctx.fill(dotPath);

      // --- EXPRESSIVE CHEEKY FACE LOOKING FORWARD AT THE COIN BEING PUSHED ---
      // Rosy blush ovals under eyes
      ctx.fillStyle = pal.blush;
      ctx.beginPath();
      ctx.ellipse(81, 64, 8.2, 4.4, -0.12, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(132, 63, 8.2, 4.4, 0.12, 0, Math.PI * 2);
      ctx.fill();

      // Left eye: big wide white eye focused forward on the coin
      ctx.beginPath();
      ctx.ellipse(91, 47, 11.8, 13.8, -0.04, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 3.0;
      ctx.stroke();

      // Left pupil looking intently forward-right toward the coin
      ctx.beginPath();
      ctx.ellipse(97.5, 48.5, 5.0, 5.8, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#0F172A';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(95.6, 45.6, 1.9, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();

      // Raised expressive eyebrow over left eye
      ctx.beginPath();
      ctx.moveTo(80, 27);
      ctx.quadraticCurveTo(90, 20, 100, 25);
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 4.6;
      ctx.stroke();
      ctx.strokeStyle = pal.brow;
      ctx.lineWidth = 2.7;
      ctx.stroke();

      // Right eye: determined cheeky half-lidded squint
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(111, 46);
      ctx.lineTo(136, 47.5);
      ctx.quadraticCurveTo(136, 58.5, 123.5, 58.5);
      ctx.quadraticCurveTo(111, 58.5, 111, 46);
      ctx.closePath();
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.clip();
      ctx.beginPath();
      ctx.arc(129, 51.5, 4.6, 0, Math.PI * 2);
      ctx.fillStyle = '#0F172A';
      ctx.fill();
      ctx.restore();

      ctx.beginPath();
      ctx.moveTo(110, 46);
      ctx.lineTo(137, 47.5);
      ctx.quadraticCurveTo(136.5, 58.5, 123.5, 58.5);
      ctx.quadraticCurveTo(110.5, 58.5, 110, 46);
      ctx.closePath();
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 3.0;
      ctx.stroke();

      // Angled determined eyebrow over right eye
      ctx.beginPath();
      ctx.moveTo(112, 34);
      ctx.quadraticCurveTo(124, 38.5, 136, 35.5);
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 4.4;
      ctx.stroke();
      ctx.strokeStyle = pal.brow;
      ctx.lineWidth = 2.6;
      ctx.stroke();

      // Cheeky determined smirk + iconic little white fang tooth!
      ctx.beginPath();
      ctx.moveTo(112, 71);
      ctx.lineTo(116.5, 80.5);
      ctx.lineTo(120.5, 69.5);
      ctx.closePath();
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 2.4;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(93, 68);
      ctx.quadraticCurveTo(110, 75.5, 125, 65.5);
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 3.1;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(122.5, 62.5);
      ctx.quadraticCurveTo(126.5, 65.5, 126.5, 69.5);
      ctx.strokeStyle = '#0F172A';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      ctx.restore();
      ctx.restore();
    }

    // 2. Front layer: both 4-finger cartoon hands pressed firmly against the back rim of the coin!
    const handsCanvas = document.createElement('canvas');
    handsCanvas.width = MASCOT_LOGICAL_W;
    handsCanvas.height = MASCOT_LOGICAL_H;
    const hCtx = handsCanvas.getContext('2d');

    if (hCtx) {
      const drawPushingHand = (cx: number, cy: number, rotRad: number) => {
        hCtx.save();
        hCtx.translate(cx, cy);
        hCtx.rotate(rotRad);
        hCtx.lineJoin = 'round';
        hCtx.lineCap = 'round';

        // Cute compact palm heel bracing against the coin rim
        hCtx.beginPath();
        hCtx.ellipse(-1.5, 0, 5.2, 8.2, 0, 0, Math.PI * 2);
        hCtx.fillStyle = pal.fill;
        hCtx.fill();
        hCtx.strokeStyle = pal.shade;
        hCtx.lineWidth = 1.8;
        hCtx.stroke();

        // 4 short rounded fingers pressed snugly onto the coin's back rim
        const fingerYs = [-5.0, -1.7, 1.7, 5.0];
        for (let f = 0; f < fingerYs.length; f += 1) {
          const fy = fingerYs[f]!;
          const fw = f === 1 || f === 2 ? 4.8 : 3.9;
          hCtx.beginPath();
          hCtx.ellipse(2.8, fy, fw, 2.2, 0, 0, Math.PI * 2);
          hCtx.fillStyle = pal.fill;
          hCtx.fill();
          hCtx.strokeStyle = pal.shade;
          hCtx.lineWidth = 1.5;
          hCtx.stroke();
        }
        hCtx.restore();
      };

      // Upper hand bracing top-back rim of coin (MASCOT_COIN_X - MASCOT_COIN_R = 122)
      drawPushingHand(125, 60, -0.32);
      // Lower hand driving into lower-back rim of coin
      drawPushingHand(124, 86, 0.26);
    }

    return {
      bodyCanvas,
      handsCanvas,
      fill: pal.fill,
      shade: pal.shade,
      glowRgb: pal.glowRgb,
    };
  });
}

type ChainSpriteKind =
  | 'STELLAR'
  | 'SUI'
  | 'USDC'
  | 'USDT'
  | 'NGN'
  | 'ETH'
  | 'BTC'
  | 'SOLANA'
  | 'POLYGON'
  | 'BASE'
  | 'BNB'
  | 'ARBITRUM';

interface ChainSprite {
  canvas: HTMLCanvasElement;
  trailRgb: string;
}

const OFFICIAL_SPRITE_SPECS: Array<{
  kind: ChainSpriteKind;
  trailRgb: string;
  fallbackBg: string;
  fallbackLabel: string;
  /** Real-world relative chain settlement speed: Sui/Solana sprint, Stellar/L2s run briskly, ETH/NGN/BTC walk slowly */
  speedFactor: number;
  svgUrl?: string;
}> = [
  {
    kind: 'SUI',
    trailRgb: '77, 162, 255',
    fallbackBg: '#4DA2FF',
    fallbackLabel: 'S',
    speedFactor: 2.35,
    svgUrl: `${WEB3ICONS_CDN}/networks/background/sui.svg`,
  },
  {
    kind: 'STELLAR',
    trailRgb: '100, 116, 139',
    fallbackBg: '#0F172A',
    fallbackLabel: 'X',
    speedFactor: 1.48,
    svgUrl: `${WEB3ICONS_CDN}/networks/background/stellar.svg`,
  },
  {
    kind: 'USDC',
    trailRgb: '39, 117, 202',
    fallbackBg: '#2775CA',
    fallbackLabel: '$',
    speedFactor: 1.42,
    svgUrl: `${WEB3ICONS_CDN}/tokens/background/USDC.svg`,
  },
  {
    kind: 'USDT',
    trailRgb: '38, 161, 123',
    fallbackBg: '#26A17B',
    fallbackLabel: '₮',
    speedFactor: 1.32,
    svgUrl: `${WEB3ICONS_CDN}/tokens/background/USDT.svg`,
  },
  {
    kind: 'NGN',
    trailRgb: '5, 150, 105',
    fallbackBg: '#059669',
    fallbackLabel: '₦',
    speedFactor: 0.48,
  },
  {
    kind: 'ETH',
    trailRgb: '98, 126, 234',
    fallbackBg: '#627EEA',
    fallbackLabel: 'Ξ',
    speedFactor: 0.62,
    svgUrl: `${WEB3ICONS_CDN}/networks/background/ethereum.svg`,
  },
  {
    kind: 'BTC',
    trailRgb: '247, 147, 26',
    fallbackBg: '#F7931A',
    fallbackLabel: '₿',
    speedFactor: 0.34,
    svgUrl: `${WEB3ICONS_CDN}/tokens/background/BTC.svg`,
  },
  {
    kind: 'SOLANA',
    trailRgb: '20, 241, 149',
    fallbackBg: '#111116',
    fallbackLabel: 'S',
    speedFactor: 2.15,
    svgUrl: `${WEB3ICONS_CDN}/networks/background/solana.svg`,
  },
  {
    kind: 'POLYGON',
    trailRgb: '130, 71, 229',
    fallbackBg: '#8247E5',
    fallbackLabel: 'P',
    speedFactor: 1.15,
    svgUrl: `${WEB3ICONS_CDN}/networks/background/polygon.svg`,
  },
  {
    kind: 'BASE',
    trailRgb: '0, 82, 255',
    fallbackBg: '#0052FF',
    fallbackLabel: 'B',
    speedFactor: 1.60,
    svgUrl: `${WEB3ICONS_CDN}/networks/background/base.svg`,
  },
  {
    kind: 'BNB',
    trailRgb: '240, 185, 11',
    fallbackBg: '#F0B90B',
    fallbackLabel: 'B',
    speedFactor: 1.05,
    svgUrl: `${WEB3ICONS_CDN}/networks/background/binance-smart-chain.svg`,
  },
  {
    kind: 'ARBITRUM',
    trailRgb: '40, 160, 240',
    fallbackBg: '#213147',
    fallbackLabel: 'A',
    speedFactor: 1.75,
    svgUrl: `${WEB3ICONS_CDN}/networks/background/arbitrum-one.svg`,
  },
];

/**
 * Pre-rasterizes official international standard icons (`@web3icons/core` full-bleed SVGs
 * plus crisp circular ₦ Naira mark) into Retina 72x72 offscreen canvases for zero-GC 60fps rendering.
 */
function buildChainSprites(): ChainSprite[] {
  return OFFICIAL_SPRITE_SPECS.map((spec) => {
    const size = 72;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d');
    if (!ctx) return { canvas: c, trailRgb: spec.trailRgb };

    const drawCircularFrame = (drawInner: () => void) => {
      ctx.clearRect(0, 0, size, size);
      ctx.save();
      ctx.beginPath();
      ctx.arc(size * 0.5, size * 0.5, size * 0.455, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();
      drawInner();
      ctx.restore();

      // Subtle Apple-style glass rim around each circular emblem
      ctx.save();
      ctx.beginPath();
      ctx.arc(size * 0.5, size * 0.5, size * 0.455, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.42)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    };

    if (spec.kind === 'NGN') {
      // Exact official circular Nigerian Naira mark matching TokenLogo.tsx
      drawCircularFrame(() => {
        ctx.fillStyle = '#059669';
        ctx.fillRect(0, 0, size, size);
        const pad = 4;
        const scale = (size - pad * 2) / 32;
        ctx.save();
        ctx.translate(pad, pad);
        ctx.scale(scale, scale);
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 2.25;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke(new Path2D('M11 23V9l10 14V9M8.5 14h15M8.5 18h15'));
        ctx.restore();
      });
      return { canvas: c, trailRgb: spec.trailRgb };
    }

    // Immediate clean circular placeholder while official @web3icons/core SVG loads (~15-30ms)
    drawCircularFrame(() => {
      ctx.fillStyle = spec.fallbackBg;
      ctx.fillRect(0, 0, size, size);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 28px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(spec.fallbackLabel, size * 0.5, size * 0.52);
    });

    if (spec.svgUrl) {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.decoding = 'async';
      img.onload = () => {
        drawCircularFrame(() => {
          ctx.fillStyle = spec.fallbackBg;
          ctx.fillRect(0, 0, size, size);
          const inset = size * 0.045;
          ctx.drawImage(img, inset, inset, size - inset * 2, size - inset * 2);
        });
      };
      img.src = spec.svgUrl;
    }

    return { canvas: c, trailRgb: spec.trailRgb };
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
    const mascotSprites = buildAgentMascotSprites();

    // Organic bidirectional agentic convoys + solo tokens locked directly ON the 12 silk tracks.
    // - No synchronized batch transforms: every token has its own random starting asset, random target asset
    //   (mixed across Sui, Stellar, USDC, USDT, NGN, ETH, BTC, Solana, Polygon, Base, BNB, Arbitrum),
    //   independent speed, independent direction (+1 or -1), and random pinch offset.
    // - Multi-colored iWallet ('iw') agent mascots ride directly ahead on the track in BOTH directions,
    //   emitting soft sonic call arcs and pulling/calling tokens across chains to depict live agentic movement.
    interface TrackTokenRider {
      ribbonIdx: number;
      dir: 1 | -1;
      frac: number;
      baseSpeed: number; // individual organic pace variance
      currentSpeed: number; // live velocity smoothly adapting to active chain's speedFactor
      beforeIdx: number;
      afterIdx: number;
      morphFrac: number;
      morphProgress: number; // 0 (beforeIdx) -> 1 (afterIdx), advancing at rate strictly proportional to live speed
      radiusBase: number;
      hasAgentMascot: boolean;
      mascotIdx: number;
      agentGap: number; // track distance ahead where the calling 'iw' mascot glides
      callPhase: number; // integrates proportionally to live speed so faster agents pulse faster
    }

    const TRACK_COUNT = 12;
    const TOTAL_SPRITES = chainSprites.length; // 0=SUI, 1=STELLAR, 2..11=all other assets/chains
    const speedForAsset = (baseSpeed: number, idx: number): number =>
      baseSpeed * (OFFICIAL_SPRITE_SPECS[idx]?.speedFactor ?? 1);

    const pickRandomAssetIdx = (excludeIdx?: number): number => {
      // Weighted natural mix: Sui & Stellar appear prominently (~18% each) alongside all other chains & stables (~64%)
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const roll = Math.random();
        let idx: number;
        if (roll < 0.18) idx = 0; // Sui
        else if (roll < 0.36) idx = 1; // Stellar
        else idx = 2 + Math.floor(Math.random() * Math.max(1, TOTAL_SPRITES - 2));
        if (idx !== excludeIdx) return idx;
      }
      return ((excludeIdx ?? 0) + 1) % TOTAL_SPRITES;
    };

    const tokenRiders: TrackTokenRider[] = [];
    // Place walkers strictly on interior/lower ribbons (2..TRACK_COUNT-1) so their bodies and
    // walking feet always stay cleanly inside the top and bottom wave boundary lines.
    for (let r = 2; r < TRACK_COUNT; r += 1) {
      const countForRibbon = r % 3 === 0 ? 3 : 2;
      for (let slot = 0; slot < countForRibbon; slot += 1) {
        const dir: 1 | -1 = (r + slot) % 2 === 0 ? 1 : -1;
        const beforeIdx = pickRandomAssetIdx();
        const afterIdx = pickRandomAssetIdx(beforeIdx);
        const morphFrac = 0.44 + Math.random() * 0.12;
        const frac = ((slot / countForRibbon) + Math.random() * (0.85 / countForRibbon)) % 1;
        const startedPastPinch = dir === 1 ? frac >= morphFrac : frac <= morphFrac;
        // Tight baseline so each mascot's speed unmistakably reflects the chain owning its current token
        const baseSpeed = 0.052 + Math.random() * 0.007;
        const initialSpeed = speedForAsset(baseSpeed, startedPastPinch ? afterIdx : beforeIdx);
        tokenRiders.push({
          ribbonIdx: r,
          dir,
          frac,
          baseSpeed,
          currentSpeed: initialSpeed,
          beforeIdx,
          afterIdx,
          morphFrac,
          morphProgress: startedPastPinch ? 1 : 0,
          radiusBase: 11.6 + Math.random() * 1.4, // crisp legible coin + mascot fitting cleanly inside the wave lines
          hasAgentMascot: true,
          mascotIdx: (r * 2 + slot) % mascotSprites.length,
          agentGap: 0,
          callPhase: Math.random(),
        });
      }
    }

    let disposed = false;
    let rafId = 0;
    let width = 1;
    let height = 1;
    let dpr = 1;

    let targetPx = 0;
    let targetPy = 0;
    let smoothPx = 0;
    let smoothPy = 0;
    // Fine aerodynamic airflow dust/streaks that visibly rush into the center vacuum nozzle on scroll
    const vacuumStreaks = Array.from({ length: 26 }, (_, idx) => ({
      angle: (idx / 26) * Math.PI * 2 + (idx % 3) * 0.08,
      phase: (idx * 0.37) % 1,
      speed: 0.75 + (idx % 5) * 0.18,
      maxDistFactor: 0.24 + (idx % 4) * 0.11,
      toneIdx: idx % 3,
    }));

    let targetScroll = 0;
    let smoothScroll = 0;
    let smoothExit = 0;
    let exitVel = 0;
    let portalShimmer = 0;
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

    const drawWavesAndTokenLogos = (wasm: RustPhysicsExports, dt: number) => {
      ensureViews(wasm);
      if (!ribbonView || !particleView) return;

      waveCtx.clearRect(0, 0, width, height);

      // Anchor the wave tightly inside `[data-iws-wave-pocket]`: driven by an underdamped Hooke's-law
      // elastic spring (matching HomeLandingView) so both wave halves + walking mascots stretch like
      // a live elastic body into the center portal slit and snap back with subtle elastic recoil on scroll-up.
      const runwayEl = document.querySelector<HTMLElement>('[data-iws-portal-runway]');
      const pocketEl = document.querySelector<HTMLElement>('[data-iws-wave-pocket]');
      const scrollY = window.scrollY || 0;
      const runwayTravel = Math.max(380, (runwayEl?.offsetHeight || height * 3.6) - height);
      const rawExit = Math.min(1, Math.max(0, scrollY / (runwayTravel * 0.96)));
      if (dt > 0) {
        const clampedDt = Math.min(0.033, dt);
        // Exact same silky cinema inertia spring (k = 72, damping = 15.5) as HomeLandingView!
        const force = (rawExit - smoothExit) * 72;
        exitVel = (exitVel + force * clampedDt) * Math.exp(-15.5 * clampedDt);
        smoothExit += exitVel * clampedDt;
        if (Math.abs(rawExit - smoothExit) < 0.0004 && Math.abs(exitVel) < 0.0012) {
          smoothExit = rawExit;
          exitVel = 0;
        }
        portalShimmer = (portalShimmer + dt * (1.0 + Math.max(0, smoothExit) * 1.4)) % (Math.PI * 2);
      } else {
        smoothExit = rawExit;
        exitVel = 0;
      }

      const elasticRecoil = smoothExit < 0 ? Math.max(-0.08, smoothExit) : 0;
      const clampedExit = Math.min(1, Math.max(0, smoothExit));
      const exitEased = clampedExit * clampedExit * clampedExit * (clampedExit * (clampedExit * 6 - 15) + 10);
      if (exitEased >= 0.992) {
        return;
      }
      // Smooth velocity-coupled suction tension
      const elasticVelBoost = Math.min(0.32, Math.abs(exitVel) * 0.16);

      // Synchronized portal lifecycle: opens smoothly (0.01 -> 0.20), stays sleek while pulling both
      // wave halves inside (0.20 -> 0.72), and zips shut IN LOCKSTEP with the final wave tip (0.72 -> 0.93)
      // so the portal NEVER lingers alone on an empty screen!
      const openRaw = Math.min(1, Math.max(0, exitEased / 0.20));
      const openEased = openRaw * openRaw * (3 - 2 * openRaw);
      const closeRaw = Math.max(0, Math.min(1, 1 - Math.max(0, (exitEased - 0.70) / 0.24)));
      const closeEased = closeRaw * closeRaw * (3 - 2 * closeRaw);
      const holeAperture = openEased * closeEased;

      const isNarrowViewport = width <= 640;
      const isTabletViewport = width > 640 && width <= 960;
      const baseEntityScale = isNarrowViewport ? 0.72 : isTabletViewport ? 0.88 : 1.0;

      const cx = width * 0.5;
      // KEEP THE SILK WAVE BACKGROUND STANDING while the content (walking mascots, coins, hero words,
      // and ticker pills) gets vacuumed into the center nozzle first (0.04 -> 0.76)!
      // Only AFTER all content is vacuumed clean, the silk wave lines gently feed into the nozzle (0.64 -> 0.90).
      const contentVac = Math.min(1, Math.max(0, (exitEased - 0.02) / 0.78));
      const ribbonFeedRaw = Math.min(1, Math.max(0, (exitEased - 0.58) / 0.32));
      const ribbonSmooth = ribbonFeedRaw * ribbonFeedRaw * (3 - 2 * ribbonFeedRaw);
      const pullAmount = Math.pow(ribbonSmooth, 1.15);
      const waveFade = Math.max(0, 1 - Math.max(0, (exitEased - 0.82) / 0.12));
      const heroVisibility = Math.max(waveFade, holeAperture);

      if (heroVisibility <= 0.01) {
        return;
      }

      let bandCenterY = height * 0.52;
      let halfHeight = height * (isNarrowViewport ? 0.135 : 0.17);
      if (pocketEl) {
        const rect = pocketEl.getBoundingClientRect();
        if (rect.height > 12) {
          bandCenterY = rect.top + rect.height * 0.5;
          const unscaledBase = isNarrowViewport
            ? Math.max(160, Math.min(height * 0.26, 224))
            : Math.max(228, Math.min(height * 0.35, 365));
          halfHeight = unscaledBase * 0.48;
        }
      }

      // Ultra-refined narrow vertical portal slit — sleek and architectural, closing smoothly to a hairline spark
      const HOURGLASS_NECK = 0.21;
      const portalRx = (isNarrowViewport ? 6.5 : 9.5) * holeAperture * (0.22 + 0.78 * closeEased);
      const portalRy = Math.max(1.5, halfHeight * HOURGLASS_NECK * 1.12 * holeAperture);
      // Track live outer span of the receding wave tips so gradients feather cleanly at the moving ends (NO flat cliff!)
      const activeSpanU = Math.max(0.02, 1 - pullAmount);
      const activeHalfW = activeSpanU * (width * 0.5);
      const gradLeft = Math.max(0, cx - activeHalfW);
      const gradRight = Math.min(width, cx + activeHalfW);

      // True directional suction stretch along the funnel (NO zoom-out, NO chopped vertical edges):
      // Points pull acceleratingly inward toward the center portal slit while stretching taut horizontally
      // and tapering cleanly into the portal mouth.
      const projectSandTimer = (nx: number, ny: number): [number, number] => {
        const x2 = nx * nx;
        const midAtX = 0.222 + x2 * 0.434;
        const halfSpreadAtX = 0.242 + x2 * 0.154;
        const tNorm = (ny - midAtX) / halfSpreadAtX; // -1 (top rim) .. +1 (bottom rim)

        const side = nx < 0 ? -1 : 1;
        const uOrig = Math.min(1, Math.abs(nx));

        // Elastic horizontal stretch: inner segments pull in tauter & faster with dynamic scroll tension!
        const rawU = Math.max(0, uOrig - pullAmount * 1.02);
        const stretchExp = 1.18 + elasticVelBoost * 0.45;
        const stretchedU = pullAmount > 0.002 ? Math.pow(rawU / activeSpanU, stretchExp) * activeSpanU : rawU;
        const u = Math.min(activeSpanU, stretchedU);

        // Funnel curve narrows smoothly into the slit AND responds with elastic recoil/pinch
        const flare = Math.pow(Math.sin(Math.min(1, u * 1.18) * (Math.PI * 0.5)), 1.32);
        const neckScale = HOURGLASS_NECK * (1 - pullAmount * 0.36);
        const aperture = neckScale + (1 - neckScale) * flare;

        const x = cx + side * u * (width * 0.5);
        // NO zoom-out on the outer wings! Keep outer wave wings full height while smoothly piping
        // through the narrow funnel throat (`mouthTaper`) straight into the center portal slit.
        const mouthTaper = 1 - holeAperture * 0.58 * (1 - Math.min(1, u / 0.24));
        const recoilScale = 1 - elasticRecoil * 1.4;
        const y = bandCenterY + tNorm * halfHeight * aperture * mouthTaper * recoilScale;
        return [x, y];
      };

      const primaryRgb = isLight ? '24, 24, 27' : '226, 232, 240';
      const suiBlueRgb = isLight ? '37, 99, 235' : '77, 162, 255';
      const emeraldRgb = isLight ? '22, 163, 74' : '48, 209, 88';
      const sandGoldRgb = isLight ? '217, 119, 6' : '245, 158, 11';
      const neutralRgb = isLight ? '100, 116, 139' : '161, 161, 166';

      // 0. Subtle aerodynamic vacuum intake streaks rushing straight into the center nozzle from all directions
      if (holeAperture > 0.02) {
        waveCtx.save();
        waveCtx.lineCap = 'round';
        const maxStreakR = Math.min(width * 0.44, Math.max(240, halfHeight * 2.4));
        for (let si = 0; si < vacuumStreaks.length; si += 1) {
          const st = vacuumStreaks[si]!;
          if (dt > 0) {
            st.phase = (st.phase + dt * st.speed * (0.9 + contentVac * 1.9)) % 1;
          }
          // Inverse-square radial rush: starts far out, accelerates rapidly into the center nozzle!
          const rProgress = 1 - Math.pow(st.phase, 1.75); // 1 (outer) -> 0 (nozzle)
          const tailProgress = Math.min(1, 1 - Math.pow(Math.max(0, st.phase - 0.11), 1.75));
          const rHead = portalRx * 0.8 + rProgress * maxStreakR * st.maxDistFactor;
          const rTail = portalRx * 0.8 + tailProgress * maxStreakR * st.maxDistFactor;
          const streakAlpha = Math.sin(st.phase * Math.PI) * holeAperture * (isLight ? 0.22 : 0.34);
          if (streakAlpha <= 0.01) continue;

          const cosA = Math.cos(st.angle);
          const sinA = Math.sin(st.angle) * 0.72;
          const x1 = cx + cosA * rTail;
          const y1 = bandCenterY + sinA * rTail;
          const x2 = cx + cosA * rHead;
          const y2 = bandCenterY + sinA * rHead;
          const rgb = st.toneIdx === 0 ? suiBlueRgb : st.toneIdx === 1 ? sandGoldRgb : emeraldRgb;
          const sGrad = waveCtx.createLinearGradient(x1, y1, x2, y2);
          sGrad.addColorStop(0, `rgba(${rgb}, 0)`);
          sGrad.addColorStop(1, `rgba(${rgb}, ${streakAlpha.toFixed(3)})`);
          waveCtx.strokeStyle = sGrad;
          waveCtx.lineWidth = 1.1;
          waveCtx.beginPath();
          waveCtx.moveTo(x1, y1);
          waveCtx.lineTo(x2, y2);
          waveCtx.stroke();
        }
        waveCtx.restore();
      }

      // Reusable exact boundary path between the top (r=0) and bottom (r=ribbonCount-1) wave lines
      const traceWaveEnvelope = () => {
        if (ribbonCount < 2) return false;
        const firstOffset = 0;
        const lastOffset = (ribbonCount - 1) * ribbonPoints * RIBBON_STRIDE;
        waveCtx.beginPath();
        const [fx0, fy0] = projectSandTimer(ribbonView![firstOffset]!, ribbonView![firstOffset + 1]!);
        waveCtx.moveTo(fx0, fy0);
        for (let p = 1; p < ribbonPoints; p += 1) {
          const idx = firstOffset + p * RIBBON_STRIDE;
          const [px, py] = projectSandTimer(ribbonView![idx]!, ribbonView![idx + 1]!);
          waveCtx.lineTo(px, py);
        }
        for (let p = ribbonPoints - 1; p >= 0; p -= 1) {
          const idx = lastOffset + p * RIBBON_STRIDE;
          const [px, py] = projectSandTimer(ribbonView![idx]!, ribbonView![idx + 1]!);
          waveCtx.lineTo(px, py);
        }
        waveCtx.closePath();
        return true;
      };

      // 1. Sculpted Hourglass / Sand-Timer Silk Veil Fill + Luminous Pinch Glow
      waveCtx.save();
      waveCtx.globalAlpha = waveFade;
      waveCtx.lineCap = 'round';
      waveCtx.lineJoin = 'round';

      if (traceWaveEnvelope()) {

        // Feather silk veil smoothly to 0 at the moving outer tips (eliminates any chopped vertical edge!)
        const meshGrad = waveCtx.createLinearGradient(gradLeft, bandCenterY, gradRight, bandCenterY);
        if (isLight) {
          meshGrad.addColorStop(0, 'rgba(77, 162, 255, 0)');
          meshGrad.addColorStop(0.18, 'rgba(77, 162, 255, 0.072)');
          meshGrad.addColorStop(0.5, 'rgba(217, 119, 6, 0.105)');
          meshGrad.addColorStop(0.82, 'rgba(22, 163, 74, 0.075)');
          meshGrad.addColorStop(1, 'rgba(22, 163, 74, 0)');
        } else {
          meshGrad.addColorStop(0, 'rgba(77, 162, 255, 0)');
          meshGrad.addColorStop(0.18, 'rgba(77, 162, 255, 0.12)');
          meshGrad.addColorStop(0.5, 'rgba(245, 158, 11, 0.16)');
          meshGrad.addColorStop(0.82, 'rgba(48, 209, 88, 0.12)');
          meshGrad.addColorStop(1, 'rgba(48, 209, 88, 0)');
        }
        waveCtx.fillStyle = meshGrad;
        waveCtx.fill();

        // Soft focal glow right at the hourglass neck — briefly intensifies & tightens like a portal as wave sucks in
        const implodePulse = Math.sin(exitEased * Math.PI);
        const neckRadius = Math.max(22, halfHeight * (0.82 - exitEased * 0.62));
        const neckGlow = waveCtx.createRadialGradient(
          cx,
          bandCenterY,
          4,
          cx,
          bandCenterY,
          neckRadius
        );
        if (isLight) {
          neckGlow.addColorStop(0, `rgba(217, 119, 6, ${(0.14 + implodePulse * 0.18).toFixed(3)})`);
          neckGlow.addColorStop(0.45, `rgba(37, 99, 235, ${(0.06 + implodePulse * 0.08).toFixed(3)})`);
          neckGlow.addColorStop(1, 'rgba(255, 255, 255, 0)');
        } else {
          neckGlow.addColorStop(0, `rgba(245, 158, 11, ${(0.22 + implodePulse * 0.26).toFixed(3)})`);
          neckGlow.addColorStop(0.45, `rgba(77, 162, 255, ${(0.10 + implodePulse * 0.12).toFixed(3)})`);
          neckGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
        }
        waveCtx.fillStyle = neckGlow;
        waveCtx.fillRect(cx - neckRadius, bandCenterY - neckRadius, neckRadius * 2, neckRadius * 2);
      }

      // 2. Render ALL 12 primary hourglass silk ribbons + 11 interpolated harmonics (23 strands)
      for (let r = 0; r < ribbonCount; r += 1) {
        const rNorm = r / Math.max(1, ribbonCount - 1);
        const edgeBoost = r === 0 || r === ribbonCount - 1 ? 1.25 : 1 - Math.abs(rNorm - 0.5) * 0.25;
        const baseOffset = r * ribbonPoints * RIBBON_STRIDE;
        const midIdx = baseOffset + Math.floor(ribbonPoints * 0.5) * RIBBON_STRIDE;
        const crestInt = ribbonView[midIdx + 2] || 0;
        const alphaBase = Math.min(
          0.86,
          (isLight ? 0.32 + crestInt * 0.34 : 0.36 + crestInt * 0.42) * edgeBoost
        );
        if (alphaBase <= 0.01) continue;

        waveCtx.beginPath();
        const [x0, y0] = projectSandTimer(ribbonView[baseOffset]!, ribbonView[baseOffset + 1]!);
        waveCtx.moveTo(x0, y0);
        for (let p = 1; p < ribbonPoints - 1; p += 1) {
          const iCur = baseOffset + p * RIBBON_STRIDE;
          const iNext = baseOffset + (p + 1) * RIBBON_STRIDE;
          const [px1, py1] = projectSandTimer(ribbonView[iCur]!, ribbonView[iCur + 1]!);
          const [px2, py2] = projectSandTimer(ribbonView[iNext]!, ribbonView[iNext + 1]!);
          waveCtx.quadraticCurveTo(px1, py1, (px1 + px2) * 0.5, (py1 + py2) * 0.5);
        }
        const iLast = baseOffset + (ribbonPoints - 1) * RIBBON_STRIDE;
        const [xLast, yLast] = projectSandTimer(ribbonView[iLast]!, ribbonView[iLast + 1]!);
        waveCtx.lineTo(xLast, yLast);

        const isRim = r === 0 || r === ribbonCount - 1;
        const strandRgb = isRim
          ? primaryRgb
          : r === Math.floor(ribbonCount / 2)
            ? sandGoldRgb
            : r % 3 === 0
              ? emeraldRgb
              : r % 3 === 1
                ? suiBlueRgb
                : neutralRgb;
        // Track moving tips [gradLeft .. gradRight] so outer ribbon ends softly feather out during suction (ZERO vertical wall!)
        const tipEdgeAlpha = pullAmount > 0.02 ? 0 : alphaBase * 0.35;
        const grad = waveCtx.createLinearGradient(gradLeft, 0, gradRight, 0);
        grad.addColorStop(0, `rgba(${strandRgb}, ${tipEdgeAlpha.toFixed(3)})`);
        grad.addColorStop(0.14, `rgba(${strandRgb}, ${(alphaBase * 0.85).toFixed(3)})`);
        grad.addColorStop(0.5, `rgba(${strandRgb}, ${Math.min(0.95, alphaBase * 1.15).toFixed(3)})`);
        grad.addColorStop(0.86, `rgba(${strandRgb}, ${(alphaBase * 0.85).toFixed(3)})`);
        grad.addColorStop(1, `rgba(${strandRgb}, ${tipEdgeAlpha.toFixed(3)})`);
        waveCtx.strokeStyle = grad;
        waveCtx.lineWidth = isRim ? 2.15 : r === 1 || r === ribbonCount - 2 ? 1.5 : r % 3 === 0 ? 1.25 : 1.0;
        waveCtx.stroke();

        // Fine silk harmonic halfway between ribbon r and r+1
        if (r < ribbonCount - 1) {
          const nextBase = (r + 1) * ribbonPoints * RIBBON_STRIDE;
          const subAlpha = alphaBase * 0.44;
          waveCtx.beginPath();
          const [sx0, sy0] = projectSandTimer(
            (ribbonView[baseOffset]! + ribbonView[nextBase]!) * 0.5,
            (ribbonView[baseOffset + 1]! + ribbonView[nextBase + 1]!) * 0.5
          );
          waveCtx.moveTo(sx0, sy0);
          for (let p = 1; p < ribbonPoints; p += 2) {
            const iA = baseOffset + p * RIBBON_STRIDE;
            const iB = nextBase + p * RIBBON_STRIDE;
            const [mx, my] = projectSandTimer(
              (ribbonView[iA]! + ribbonView[iB]!) * 0.5,
              (ribbonView[iA + 1]! + ribbonView[iB + 1]!) * 0.5
            );
            waveCtx.lineTo(mx, my);
          }
          const subTipAlpha = pullAmount > 0.02 ? 0 : subAlpha * 0.32;
          const subGrad = waveCtx.createLinearGradient(gradLeft, 0, gradRight, 0);
          subGrad.addColorStop(0, `rgba(${strandRgb}, ${subTipAlpha.toFixed(3)})`);
          subGrad.addColorStop(0.14, `rgba(${strandRgb}, ${(subAlpha * 0.84).toFixed(3)})`);
          subGrad.addColorStop(0.5, `rgba(${strandRgb}, ${subAlpha.toFixed(3)})`);
          subGrad.addColorStop(0.86, `rgba(${strandRgb}, ${(subAlpha * 0.84).toFixed(3)})`);
          subGrad.addColorStop(1, `rgba(${strandRgb}, ${subTipAlpha.toFixed(3)})`);
          waveCtx.strokeStyle = subGrad;
          waveCtx.lineWidth = 0.75;
          waveCtx.stroke();
        }
      }

      // Helper: sample exact sub-pixel (x, y) strictly ON ribbon `rIdx` at normalized track position `f` in [0..1]
      const sampleRibbonTrack = (rIdx: number, f: number): [number, number] => {
        const clampedF = Math.min(1, Math.max(0, f));
        const safeR = Math.min(ribbonCount - 1, Math.max(0, rIdx));
        const base = safeR * ribbonPoints * RIBBON_STRIDE;
        const exactP = clampedF * (ribbonPoints - 1);
        const p0 = Math.min(ribbonPoints - 2, Math.max(0, Math.floor(exactP)));
        const p1 = p0 + 1;
        const t = exactP - p0;
        const i0 = base + p0 * RIBBON_STRIDE;
        const i1 = base + p1 * RIBBON_STRIDE;
        const nx = ribbonView![i0]! + (ribbonView![i1]! - ribbonView![i0]!) * t;
        const ny = ribbonView![i0 + 1]! + (ribbonView![i1 + 1]! - ribbonView![i0 + 1]!) * t;
        return projectSandTimer(nx, ny);
      };

      // 3. Organic bidirectional agentic movement STRICTLY INSIDE the wave envelope:
      //    - Clipped to the exact top/bottom wave rim polygon AND positioned with walking feet
      //      planted directly ON the interior silk ribbons so no mascot or leg ever steps outside the wave.
      //    - Both halves feed cleanly into the sleek center portal slit on scroll.
      waveCtx.save();
      if (waveFade > 0.01 && traceWaveEnvelope()) {
        waveCtx.clip();
      }
      for (let i = 0; i < tokenRiders.length; i += 1) {
        const rider = tokenRiders[i]!;
        if (dt > 0) {
          const beforeSpeed = speedForAsset(rider.baseSpeed, rider.beforeIdx);
          const afterSpeed = speedForAsset(rider.baseSpeed, rider.afterIdx);
          // Smoothly transition straight into the destination chain's exact speed as soon as the token morphs
          const morphEased = rider.morphProgress * rider.morphProgress * (3 - 2 * rider.morphProgress);
          const targetSpeed = beforeSpeed + (afterSpeed - beforeSpeed) * morphEased;
          rider.currentSpeed += (targetSpeed - rider.currentSpeed) * Math.min(1, dt * 10);

          const liveVelocity = rider.currentSpeed;
          rider.frac += rider.dir * liveVelocity * dt;

          // Advance smooth morph progress once reaching morphFrac (responsive even on slow BTC/NGN arrivals)
          const crossedMorphTrigger =
            rider.dir === 1 ? rider.frac >= rider.morphFrac - 0.025 : rider.frac <= rider.morphFrac + 0.025;
          if (crossedMorphTrigger && rider.morphProgress < 1) {
            const changeRatePerSec = Math.max(1.4, liveVelocity * 24);
            rider.morphProgress = Math.min(1, rider.morphProgress + changeRatePerSec * dt);
          }

          // Advance walking leg cadence strictly proportional to the active chain's speed!
          rider.callPhase = (rider.callPhase + liveVelocity * 24 * dt) % 1;

          if (rider.frac > 1 || rider.frac < 0) {
            rider.frac = rider.frac > 1 ? rider.frac - 1 : rider.frac + 1;
            // Fresh independent random pair, direction mix, mascot color, and pinch offset on every cycle
            rider.beforeIdx = pickRandomAssetIdx();
            rider.afterIdx = pickRandomAssetIdx(rider.beforeIdx);
            rider.baseSpeed = 0.052 + Math.random() * 0.007;
            rider.currentSpeed = speedForAsset(rider.baseSpeed, rider.beforeIdx);
            rider.morphFrac = 0.44 + Math.random() * 0.12;
            rider.morphProgress = 0;
            rider.mascotIdx = Math.floor(Math.random() * mascotSprites.length);
            if (Math.random() < 0.35) {
              rider.dir = rider.dir === 1 ? -1 : 1;
            }
          }
        }

        // On narrow mobile viewports (<= 640px), display half the convoys at crisp responsive scale
        // so pushing mascots and tokens stay spacious, legible, and never crowd the pinch!
        if (isNarrowViewport && i % 2 === 1) continue;

        // C2-SMOOTH VACUUM-CLEANER PARTICLE SUCTION ON MASCOTS & COINS (standing silk tracks behind them!):
        // Uses quintic smootherstep so every mascot lifts smoothly off its walking stride with ZERO jerk,
        // accelerates exponentially (1/r²) into the center nozzle, stretches smoothly, and vanishes cleanly inside!
        const origU = Math.abs(rider.frac * 2 - 1); // 0 (center) .. 1 (outer edge)
        const vacStart = 0.015 + origU * 0.44;
        const vacFlight = 0.34 + origU * 0.09;
        const vacU = contentVac > vacStart ? Math.min(1, (contentVac - vacStart) / vacFlight) : 0;

        // Swallowed inside the nozzle!
        if (vacU >= 0.996) continue;

        const vacS = vacU * vacU * vacU * (vacU * (vacU * 6 - 15) + 10);
        const pullProgress = vacU > 0 ? vacS * 0.08 + Math.pow(vacS, 2.05) * 0.92 : 0;
        const visualFrac = rider.frac + (0.5 - rider.frac) * pullProgress;
        const remainU = Math.abs(visualFrac * 2 - 1);

        const [rawX, rawY] = sampleRibbonTrack(rider.ribbonIdx, visualFrac);
        const [, rimTopY] = sampleRibbonTrack(0, visualFrac);
        const [, rimBotY] = sampleRibbonTrack(ribbonCount - 1, visualFrac);
        const waveMinY = Math.min(rimTopY, rimBotY);
        const waveMaxY = Math.max(rimTopY, rimBotY);
        const waveSpanY = Math.max(12, waveMaxY - waveMinY);

        // Stay FULL SIZE until right at the nozzle lip (vacU > 0.68), then pinch smoothly into the slit!
        const mRaw = Math.max(0, Math.min(1, (vacU - 0.68) / 0.32));
        const mSmooth = mRaw * mRaw * mRaw * (mRaw * (mRaw * 6 - 15) + 10);
        const swallowFactor = 1 - mSmooth * 0.88;
        const aRaw = Math.max(0, Math.min(1, (vacU - 0.78) / 0.22));
        const vacAlpha = 1 - aRaw * aRaw * (3 - 2 * aRaw);

        const edgeFade = Math.min(1, Math.min(visualFrac, 1 - visualFrac) * 12);
        const effAlpha = Math.min(1, edgeFade) * waveFade * vacAlpha;
        if (effAlpha <= 0.02 || swallowFactor <= 0.05) continue;

        const responsiveEntityScale = baseEntityScale * (0.28 + 0.72 * swallowFactor);
        // Ensure the full mascot (from top of 'i' dot to bottom of walking shoes = ~2.65 * coinR)
        // ALWAYS fits comfortably inside the top & bottom wave lines even through the center waist.
        const maxFitRadius = Math.max(4.5, (waveSpanY - 4) / 2.68);
        const effectiveRadius = Math.min(rider.radiusBase * responsiveEntityScale, maxFitRadius);
        const spriteTopAboveFeet = effectiveRadius * 2.58;

        // Feet & bottom of coin sit ON the wave track line, clamped strictly inside [waveMinY + height, waveMaxY - 1]
        const groundY = Math.min(waveMaxY - 1.5, Math.max(waveMinY + spriteTopAboveFeet + 1.5, rawY));
        const x = rawX;
        // Shift coin center up by effectiveRadius so BOTH the coin's bottom rim AND the mascot's planted feet
        // walk directly ON TOP of the silk wave line (never dangling underneath the wave!).
        const y = groundY - effectiveRadius;

        const beforeSprite = chainSprites[rider.beforeIdx]!;
        const afterSprite = chainSprites[rider.afterIdx]!;
        const activeSprite = rider.morphProgress >= 0.5 ? afterSprite : beforeSprite;

        // Curved silk wake hugging the ribbon — length scales proportionally with live travel speed
        const tailSteps = 5;
        const tailSpan = Math.min(0.055, Math.max(0.02, rider.currentSpeed * 0.46)) * (1 - exitEased * 0.55);
        const tailEndFrac = Math.min(1, Math.max(0, visualFrac - rider.dir * tailSpan));
        const [tailEndX, tailEndY] = sampleRibbonTrack(rider.ribbonIdx, tailEndFrac);
        const tGrad = waveCtx.createLinearGradient(tailEndX, tailEndY, x, groundY);
        tGrad.addColorStop(0, `rgba(${activeSprite.trailRgb}, 0)`);
        tGrad.addColorStop(1, `rgba(${activeSprite.trailRgb}, ${(effAlpha * 0.58).toFixed(3)})`);
        waveCtx.beginPath();
        waveCtx.moveTo(x, groundY);
        for (let k = 1; k <= tailSteps; k += 1) {
          const kf = Math.min(1, Math.max(0, visualFrac - rider.dir * (tailSpan * (k / tailSteps))));
          const [kx, ky] = sampleRibbonTrack(rider.ribbonIdx, kf);
          waveCtx.lineTo(kx, ky);
        }
        waveCtx.strokeStyle = tGrad;
        waveCtx.lineWidth = 2.0;
        waveCtx.stroke();

        // Smooth velocity-proportional cross-fade morph (0 -> 1) + expanding color ring during change
        const mp = rider.morphProgress;
        const isMorphing = mp > 0.01 && mp < 0.99;
        const morphBell = isMorphing ? Math.sin(mp * Math.PI) : 0;
        const morphScale = 1 - morphBell * 0.18;

        const drawCoinAtOrigin = (coinR: number) => {
          if (!isMorphing) {
            waveCtx.globalAlpha = effAlpha;
            waveCtx.drawImage(activeSprite.canvas, -coinR, -coinR, coinR * 2, coinR * 2);
          } else {
            const outAlpha = (1 - mp) * effAlpha;
            const inAlpha = mp * effAlpha;
            if (outAlpha > 0.02) {
              waveCtx.globalAlpha = outAlpha;
              waveCtx.drawImage(beforeSprite.canvas, -coinR, -coinR, coinR * 2, coinR * 2);
            }
            if (inAlpha > 0.02) {
              waveCtx.globalAlpha = inAlpha;
              waveCtx.drawImage(afterSprite.canvas, -coinR, -coinR, coinR * 2, coinR * 2);
            }
          }
          // Subtle glossy upper-left lens highlight matching the official mascot coin artwork
          waveCtx.globalAlpha = effAlpha * 0.42;
          waveCtx.beginPath();
          waveCtx.arc(0, 0, coinR * 0.84, Math.PI * 1.08, Math.PI * 1.48);
          waveCtx.strokeStyle = '#FFFFFF';
          waveCtx.lineWidth = Math.max(1.3, coinR * 0.12);
          waveCtx.lineCap = 'round';
          waveCtx.stroke();
        };

        if (isMorphing) {
          const flashR = effectiveRadius * (1.06 + mp * 0.95);
          waveCtx.save();
          waveCtx.beginPath();
          waveCtx.arc(x, y, flashR, 0, Math.PI * 2);
          waveCtx.strokeStyle = `rgba(${afterSprite.trailRgb}, ${(morphBell * effAlpha * 0.78).toFixed(3)})`;
          waveCtx.lineWidth = 1.75;
          waveCtx.stroke();
          waveCtx.restore();
        }

        // EVERY token is actively pushed forward along the silk track by a vibrant multi-colored iWallet mascot:
        // forward-leaning body + outstretched pushing arms + physically accurate forward-striding legs!
        const mascot = mascotSprites[rider.mascotIdx % mascotSprites.length]!;
        const aheadFrac = Math.min(1, Math.max(0, visualFrac + rider.dir * 0.012));
        const [ax, ay] = sampleRibbonTrack(rider.ribbonIdx, aheadFrac);
        // True forward slope angle (no double-negation for leftward walkers):
        // Positive dy (downhill ahead) tilts front downward for BOTH dir=+1 and dir=-1!
        const slopeRad = Math.max(
          -0.24,
          Math.min(0.24, Math.atan2(ay - rawY, Math.max(1, Math.abs(ax - rawX))) * 0.38)
        );

        // Normalized chain pace [0..1] (0 = slow BTC/NGN trudge, 1 = fast SUI/SOLANA sprint)
        const paceNorm = Math.min(1, Math.max(0, (rider.currentSpeed - 0.018) / 0.11));

        // Rhythmic pushing heave, stride reach & forward sprint lean scaled by the active chain's speed!
        const walkPhase = rider.callPhase * Math.PI * 2;
        const strideWave = Math.sin(walkPhase);
        const pushSurgeX = strideWave * (0.9 + paceNorm * 1.1) * (effectiveRadius / 12) * rider.dir;
        const pushBobY = -Math.abs(Math.cos(walkPhase)) * (1.1 + paceNorm * 1.1) * (effectiveRadius / 12);
        const sprintLean = paceNorm * 0.095; // leans noticeably further forward on fast chains like Sui/Solana!
        const effortLean = strideWave * 0.032 + sprintLean;

        const unitScale = effectiveRadius / MASCOT_COIN_R;
        const drawW = MASCOT_LOGICAL_W * unitScale;
        const drawH = MASCOT_LOGICAL_H * unitScale;
        const coinOffsetX = MASCOT_COIN_X * unitScale;
        const coinOffsetY = MASCOT_COIN_Y * unitScale;

        // C2-smooth volume-preserving suction stretch as each mascot & coin glides & whooshes into the nozzle
        const speedStretch = vacU > 0 ? Math.sin(vacS * Math.PI) * (0.68 + elasticVelBoost * 0.6) : 0;
        const nearNozzle = vacU > 0 ? Math.max(0, 1 - remainU / 0.36) * 0.30 : 0;
        const suctionStretchX = 1 + speedStretch + nearNozzle;
        const suctionPinchY = 1 / Math.pow(suctionStretchX, 0.72);

        waveCtx.save();
        // Clip each half cleanly AT the center portal slit (x = cx) while sucking so mascots literally
        // slip INSIDE the hole mouth instead of crossing through to the opposite side!
        if (holeAperture > 0.04) {
          waveCtx.beginPath();
          if (visualFrac < 0.5) {
            waveCtx.rect(0, 0, cx + portalRx * 0.35, height);
          } else {
            waveCtx.rect(cx - portalRx * 0.35, 0, width - (cx - portalRx * 0.35), height);
          }
          waveCtx.clip();
        }
        waveCtx.translate(x, y);
        waveCtx.scale(suctionStretchX, suctionPinchY);
        waveCtx.rotate((slopeRad + effortLean) * rider.dir);

        // 1. Back layer: forward-striding animated walking legs + forward-leaning cheeky 'iw' mascot
        // Kinematics proof for forward (+x) walking:
        //   swing = sin(phase), so velocity d(swing)/dt = +cos(phase).
        //   When cos(phase) > 0: foot moves FORWARD -> LIFTED off the ribbon (forward step!).
        //   When cos(phase) <= 0: foot moves BACKWARD -> PLANTED ON the ribbon (pushing the body forward!).
        const strideReach = 11.2 + paceNorm * 6.2; // compact walk on BTC/NGN, athletic long stride on SUI/SOLANA
        const stepLiftMax = 6.2 + paceNorm * 4.2;
        const drawWalkingLeg = (
          hipLogicalX: number,
          hipLogicalY: number,
          legPhase: number,
          isFrontLeg: boolean
        ) => {
          const swing = Math.sin(legPhase); // -1 (back push-off) .. +1 (front strike)
          const forwardSwing = Math.cos(legPhase); // > 0 moving forward (in air), <= 0 pushing back (on ground)
          const lift = Math.max(0, forwardSwing) * stepLiftMax;
          const hx = (hipLogicalX - MASCOT_COIN_X) * unitScale;
          const hy = (hipLogicalY - MASCOT_COIN_Y) * unitScale + pushBobY;

          // Foot sole rests cleanly ON TOP of the wave track baseline (106 + 4 shoe radius = 110 = coin bottom)
          const footLogicalX = hipLogicalX - 2 + swing * strideReach;
          const footLogicalY = 106 - lift;
          const fx = (footLogicalX - MASCOT_COIN_X) * unitScale;
          const fy = (footLogicalY - MASCOT_COIN_Y) * unitScale;

          // Authentic forward-pointing knee joint (always bends toward forward travel +x)
          const kneeBendX = (5.8 + lift * 0.45) * unitScale;
          const kneeBendY = -(1.8 + lift * 0.35) * unitScale;
          const kx = (hx + fx) * 0.5 + kneeBendX;
          const ky = (hy + fy) * 0.5 + kneeBendY;

          waveCtx.save();
          waveCtx.lineCap = 'round';
          waveCtx.lineJoin = 'round';
          waveCtx.shadowBlur = 0;
          waveCtx.globalAlpha = effAlpha * (isFrontLeg ? 1 : 0.88);

          // Leg outline + vibrant fill matching the mascot's cartoon arms
          waveCtx.beginPath();
          waveCtx.moveTo(hx, hy);
          waveCtx.quadraticCurveTo(kx, ky, fx, fy);
          waveCtx.strokeStyle = mascot.shade;
          waveCtx.lineWidth = Math.max(1.6, 8.8 * unitScale);
          waveCtx.stroke();
          waveCtx.strokeStyle = isFrontLeg ? mascot.fill : mascot.shade;
          waveCtx.lineWidth = Math.max(1.1, 5.8 * unitScale);
          waveCtx.stroke();

          // Cute rounded walking sneaker pointing forward (+x) with natural heel-toe roll
          const footTilt =
            forwardSwing > 0.05
              ? -0.18 * forwardSwing
              : swing < -0.2
                ? 0.26 * (-swing - 0.2)
                : 0;
          const shoeX = fx + 4.0 * unitScale;
          const shoeY = fy;
          waveCtx.translate(shoeX, shoeY);
          waveCtx.rotate(footTilt);

          waveCtx.beginPath();
          waveCtx.ellipse(0, 0, Math.max(2.0, 7.2 * unitScale), Math.max(1.3, 4.1 * unitScale), 0, 0, Math.PI * 2);
          waveCtx.fillStyle = isFrontLeg ? mascot.fill : mascot.shade;
          waveCtx.fill();
          waveCtx.strokeStyle = mascot.shade;
          waveCtx.lineWidth = Math.max(0.85, 1.8 * unitScale);
          waveCtx.stroke();

          // Crisp white sneaker sole highlight
          waveCtx.beginPath();
          waveCtx.moveTo(-4.5 * unitScale, 2.2 * unitScale);
          waveCtx.quadraticCurveTo(0, 3.8 * unitScale, 4.8 * unitScale, 2.0 * unitScale);
          waveCtx.strokeStyle = 'rgba(255, 255, 255, 0.86)';
          waveCtx.lineWidth = Math.max(0.75, 1.5 * unitScale);
          waveCtx.stroke();
          waveCtx.restore();
        };

        waveCtx.save();
        if (rider.dir === -1) waveCtx.scale(-1, 1);

        // Back walking leg behind torso (half-cycle offset for authentic alternating stride, firmly planted)
        drawWalkingLeg(52, 85, walkPhase + Math.PI, false);

        // Forward-leaning cheeky 'iw' mascot torso + pushing arms
        waveCtx.save();
        waveCtx.translate(pushSurgeX * rider.dir, pushBobY);
        waveCtx.globalAlpha = effAlpha;
        waveCtx.shadowColor = `rgba(${mascot.glowRgb}, ${isLight ? '0.26' : '0.48'})`;
        waveCtx.shadowBlur = 9;
        waveCtx.shadowOffsetY = 2;
        waveCtx.drawImage(mascot.bodyCanvas, -coinOffsetX, -coinOffsetY, drawW, drawH);

        // Crisp kinetic work-effort / push speed streaks — subtle on slow chains (BTC/NGN), vibrant & long on fast chains (SUI/SOL)!
        if (paceNorm > 0.12) {
          const streakPulse = 0.45 + 0.55 * Math.sin(walkPhase);
          const streakLen = (6 + paceNorm * 28) * unitScale;
          const streakYs = [48, 68, 88];
          waveCtx.shadowBlur = 0;
          waveCtx.lineCap = 'round';
          waveCtx.lineWidth = Math.max(1.0, (1.4 + paceNorm * 1.1) * unitScale);
          for (let s = 0; s < streakYs.length; s += 1) {
            const sy = (streakYs[s]! - MASCOT_COIN_Y) * unitScale;
            const sxRight = (16 - MASCOT_COIN_X - (s === 1 ? 4 : 0)) * unitScale;
            const sxLeft = sxRight - streakLen * (s === 1 ? 1.15 : 0.8);
            waveCtx.globalAlpha = effAlpha * paceNorm * (0.28 + streakPulse * 0.42) * (s === 1 ? 1 : 0.72);
            waveCtx.strokeStyle = `rgba(${mascot.glowRgb}, 0.9)`;
            waveCtx.beginPath();
            waveCtx.moveTo(sxLeft, sy);
            waveCtx.lineTo(sxRight, sy);
            waveCtx.stroke();
          }
        }
        waveCtx.restore();

        // Front walking leg striding in front of lower torso hip (firmly planted on track)
        drawWalkingLeg(70, 88, walkPhase, true);

        waveCtx.restore();

        // 2. Middle layer: crisp, highly legible official international token coin right at (0, 0) ON the track!
        waveCtx.save();
        waveCtx.shadowColor = isLight ? 'rgba(0, 0, 0, 0.22)' : 'rgba(0, 0, 0, 0.65)';
        waveCtx.shadowBlur = 7;
        drawCoinAtOrigin(effectiveRadius * morphScale);
        waveCtx.restore();

        // 3. Front layer: compact mascot's two cartoon hands bracing the back rim of the pushed coin
        waveCtx.save();
        if (rider.dir === -1) waveCtx.scale(-1, 1);
        waveCtx.translate(pushSurgeX * rider.dir * 0.4, pushBobY * 0.4);
        waveCtx.globalAlpha = effAlpha;
        waveCtx.drawImage(mascot.handsCanvas, -coinOffsetX, -coinOffsetY, drawW, drawH);

        // 4. Signature 4-point sparkle star ('✦') bursting cleanly near the push contact point on morph!
        const starPulse = 0.45 + 0.55 * Math.sin(rider.callPhase * Math.PI * 2);
        const starSize = (3.4 + morphBell * 4.6) * (0.75 + starPulse * 0.4) * (unitScale / 0.35);
        const starX = (116 - MASCOT_COIN_X) * unitScale;
        const starY = (36 - MASCOT_COIN_Y) * unitScale;
        waveCtx.globalAlpha = effAlpha * Math.min(1, 0.52 + starPulse * 0.35 + morphBell * 0.48);
        waveCtx.fillStyle = isLight ? `rgba(${mascot.glowRgb}, 0.95)` : '#FFFFFF';
        waveCtx.beginPath();
        waveCtx.moveTo(starX, starY - starSize);
        waveCtx.quadraticCurveTo(starX + starSize * 0.18, starY - starSize * 0.18, starX + starSize, starY);
        waveCtx.quadraticCurveTo(starX + starSize * 0.18, starY + starSize * 0.18, starX, starY + starSize);
        waveCtx.quadraticCurveTo(starX - starSize * 0.18, starY + starSize * 0.18, starX - starSize, starY);
        waveCtx.quadraticCurveTo(starX - starSize * 0.18, starY - starSize * 0.18, starX, starY - starSize);
        waveCtx.closePath();
        waveCtx.fill();
        waveCtx.restore();

        waveCtx.restore();
      }
      waveCtx.restore(); // release wave envelope clip

      waveCtx.restore();

      // 4. Sleek Minimalist Center Portal Slit (optically refined, never lingers alone on empty screen)
      if (holeAperture > 0.02 && portalRy > 1.5) {
        waveCtx.save();
        waveCtx.globalAlpha = Math.min(1, holeAperture * 1.1);

        // Soft feathered depth halo around the sleek narrow slit
        const slitHaloRx = Math.max(12, portalRx * 2.8);
        const slitHaloRy = Math.max(18, portalRy * 1.38);
        const haloGrad = waveCtx.createRadialGradient(cx, bandCenterY, portalRx * 0.3, cx, bandCenterY, slitHaloRy);
        if (isLight) {
          haloGrad.addColorStop(0, 'rgba(15, 23, 42, 0.22)');
          haloGrad.addColorStop(0.45, 'rgba(37, 99, 235, 0.14)');
          haloGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
        } else {
          haloGrad.addColorStop(0, 'rgba(77, 162, 255, 0.30)');
          haloGrad.addColorStop(0.45, 'rgba(245, 158, 11, 0.14)');
          haloGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        }
        waveCtx.fillStyle = haloGrad;
        waveCtx.beginPath();
        waveCtx.ellipse(cx, bandCenterY, slitHaloRx, slitHaloRy, 0, 0, Math.PI * 2);
        waveCtx.fill();

        // Sleek dark narrow portal interior where the stretched hero & wave vanish cleanly inside
        const voidGrad = waveCtx.createRadialGradient(
          cx,
          bandCenterY,
          0,
          cx,
          bandCenterY,
          Math.max(3, portalRy)
        );
        if (isLight) {
          voidGrad.addColorStop(0, '#09090b');
          voidGrad.addColorStop(0.72, 'rgba(24, 24, 27, 0.92)');
          voidGrad.addColorStop(1, 'rgba(39, 39, 42, 0.72)');
        } else {
          voidGrad.addColorStop(0, '#000000');
          voidGrad.addColorStop(0.76, '#060812');
          voidGrad.addColorStop(1, 'rgba(15, 23, 42, 0.85)');
        }
        waveCtx.fillStyle = voidGrad;
        waveCtx.beginPath();
        waveCtx.ellipse(cx, bandCenterY, Math.max(1.2, portalRx), portalRy, 0, 0, Math.PI * 2);
        waveCtx.fill();

        // Ultra-neat precision hairline rim with subtle breathing sheen
        const sheen = 0.6 + 0.32 * Math.sin(portalShimmer);
        const rimGrad = waveCtx.createLinearGradient(
          cx,
          bandCenterY - portalRy,
          cx,
          bandCenterY + portalRy
        );
        rimGrad.addColorStop(0, `rgba(${suiBlueRgb}, ${(0.78 * sheen * holeAperture).toFixed(3)})`);
        rimGrad.addColorStop(0.5, `rgba(${sandGoldRgb}, ${(0.92 * sheen * holeAperture).toFixed(3)})`);
        rimGrad.addColorStop(1, `rgba(${emeraldRgb}, ${(0.78 * sheen * holeAperture).toFixed(3)})`);
        waveCtx.strokeStyle = rimGrad;
        waveCtx.lineWidth = Math.max(1.0, 1.65 * holeAperture);
        waveCtx.beginPath();
        waveCtx.ellipse(cx, bandCenterY, Math.max(1.5, portalRx + 0.6), portalRy + 0.6, 0, 0, Math.PI * 2);
        waveCtx.stroke();

        // Subtle vertical axis hairline extending cleanly above/below the slit as headline & ticker stretch inside
        const axisSpan = portalRy * 1.55;
        const axisGrad = waveCtx.createLinearGradient(cx, bandCenterY - axisSpan, cx, bandCenterY + axisSpan);
        axisGrad.addColorStop(0, `rgba(${suiBlueRgb}, 0)`);
        axisGrad.addColorStop(0.32, `rgba(${suiBlueRgb}, ${(0.28 * holeAperture).toFixed(3)})`);
        axisGrad.addColorStop(0.5, `rgba(${sandGoldRgb}, ${(0.42 * holeAperture).toFixed(3)})`);
        axisGrad.addColorStop(0.68, `rgba(${emeraldRgb}, ${(0.28 * holeAperture).toFixed(3)})`);
        axisGrad.addColorStop(1, `rgba(${emeraldRgb}, 0)`);
        waveCtx.strokeStyle = axisGrad;
        waveCtx.lineWidth = 1;
        waveCtx.beginPath();
        waveCtx.moveTo(cx, bandCenterY - axisSpan);
        waveCtx.lineTo(cx, bandCenterY + axisSpan);
        waveCtx.stroke();

        waveCtx.restore();
      }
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
          drawWavesAndTokenLogos(exp, 0);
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

          // Keep strictly on Stage 0: bidirectional agentic sand-timer wave with multi-colored iw mascots
          exp.step_horizon_engine(elapsed, dt, smoothPx, smoothPy, 0, modeRef.current);
          drawWavesAndTokenLogos(exp, dt);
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
        zIndex: 1,
      }}
    />
  );
}
