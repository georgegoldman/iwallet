'use client';

import {
  useEffect,
  useImperativeHandle,
  useRef,
  forwardRef,
  type MutableRefObject,
} from 'react';
import * as THREE from 'three';

export interface ParticleBridgeHeroHandle {
  triggerPulse: (worldX?: number, worldY?: number) => void;
  restartScatter: () => void;
}

interface ParticleBridgeHeroProps {
  coalesceRef: MutableRefObject<number>;
  scrollProgressRef?: MutableRefObject<{ stage: number; page: number }>;
  startScattered?: boolean;
  onWasmReady?: () => void;
}

interface RustBridgeWasmExports {
  memory: WebAssembly.Memory;
  get_bridge_base_ptr: () => number;
  get_bridge_meta_ptr: () => number;
  get_bridge_pos_ptr: () => number;
  get_bridge_energy_ptr: () => number;
  init_bridge_physics: (count: number, seed: number, startScattered: number) => void;
  step_bridge_physics: (
    count: number,
    time: number,
    dt: number,
    coalesce: number,
    pointerX: number,
    pointerY: number,
    pointerVx: number,
    pointerVy: number,
    pulseAge: number,
    pulseX: number,
    pulseY: number
  ) => void;
}

function createPrng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth capsule SDF returning normalized distance (<= 1 inside silhouette). */
function capsuleNormalizedDist(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  ra: number,
  rb: number
): number {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const lenSq = vx * vx + vy * vy || 1e-6;
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / lenSq));
  const cx = ax + t * vx;
  const cy = ay + t * vy;
  const r = ra + (rb - ra) * t;
  return Math.hypot(px - cx, py - cy) / r;
}

/** Primary diagonal standing ridge (feet rest directly on this luminous crest). */
function primaryRidgeY(x: number): number {
  const rx = Math.max(0, x);
  return -0.20 - 0.155 * x + 0.055 * Math.sin(x * 0.65 + 0.4) - 0.008 * rx * rx;
}

/** Secondary mid-slope curling ridge sweeping smoothly under the figures. */
function midRidgeY(x: number): number {
  const rx = Math.max(0, x - 0.3);
  return -0.44 - 0.15 * x + 0.095 * Math.cos(x * 0.58 - 0.55) - 0.018 * rx * rx;
}

/** Foreground S-curve crest arcing center-right and plunging above the CTA button. */
function foregroundRidgeY(x: number): number {
  const rx = Math.max(0, x - 0.6);
  const lx = Math.max(0, -x - 0.8);
  return (
    -0.76 -
    0.08 * x +
    0.24 * Math.exp(-Math.pow((x - 1.05) / 1.55, 2)) -
    0.068 * rx * rx -
    0.045 * lx * lx
  );
}

/** Far-right background counter-ridge adding distant valley depth. */
function farRightRidgeY(x: number): number {
  return -0.58 + 0.13 * (x - 1.2) + 0.05 * Math.sin(x * 1.4);
}

/** Upper contour of the translucent stippled veil arching from far-left crest to clasped hands. */
function leftVeilTopY(x: number): number {
  if (x <= -0.52) {
    const t = Math.max(0, Math.min(1, (x + 2.75) / 2.23));
    return 0.18 + (0.87 - 0.18) * Math.pow(Math.sin(t * Math.PI * 0.5), 1.15);
  }
  const t = Math.max(0, Math.min(1, (x + 0.52) / 0.485));
  return 0.87 - (0.87 - 0.60) * Math.pow(t, 1.3);
}

/** Smoothly clears the lower-left headline trough so typography rests on pure obsidian. */
function lowerLeftHeadlineFade(x: number, y: number): number {
  if (x > -0.35 || y > -0.42) return 1.0;
  const xFade = Math.max(0, Math.min(1, (x + 2.3) / 1.95));
  const yFade = Math.max(0, Math.min(1, (y + 1.08) / 0.66));
  const keep = Math.max(xFade * 0.72, yFade);
  return keep * keep;
}

/** 3D Dune surface sheet interpolated cleanly from back horizon (v = 0) to foreground sweep (v = 1). */
function sampleDuneSurfaceWorld(
  u: number,
  v: number
): { x: number; y: number; z: number; crest: number } {
  const x = (u - 0.5) * 9.2;
  // Physically ordered perspective: back horizon ridge at z < 0, foreground sweeping waves at z > 0
  const z = -1.35 + v * 2.45;
  const r1 = primaryRidgeY(x);
  const r2 = midRidgeY(x);
  const r3 = foregroundRidgeY(x);

  let y: number;
  if (v < 0.24) {
    const t = v / 0.24;
    y = r1 + (1 - t) * 0.08 - (1 - t) * (1 - t) * 0.16;
  } else if (v < 0.56) {
    const t = (v - 0.24) / 0.32;
    const s = t * t * (3 - 2 * t);
    y = r1 * (1 - s) + r2 * s;
  } else {
    const t = (v - 0.56) / 0.44;
    const s = t * t * (3 - 2 * t);
    y = r2 * (1 - s) + r3 * s;
  }

  const c1 = Math.exp(-Math.pow((v - 0.24) / 0.068, 2));
  const c2 = Math.exp(-Math.pow((v - 0.55) / 0.085, 2));
  const c3 = Math.exp(-Math.pow((v - 0.86) / 0.095, 2));
  const crest = Math.min(1, c1 * 1.0 + c2 * 0.82 + c3 * 0.92);
  y += c1 * 0.045 + c2 * 0.032 + c3 * 0.042;
  return { x, y, z, crest };
}

interface BuiltCloud {
  count: number;
  basePos: Float32Array;
  meta: Float32Array;
  alpha: Float32Array;
  size: Float32Array;
}

function buildBridgePointCloud(): BuiltCloud {
  const MAX = 18800;
  const rand = createPrng(20261119);

  const basePos = new Float32Array(MAX * 3);
  const meta = new Float32Array(MAX * 3);
  const alpha = new Float32Array(MAX);
  const size = new Float32Array(MAX);

  let idx = 0;
  const push = (
    x: number,
    y: number,
    z: number,
    layer: number,
    phase: number,
    aux: number,
    ptAlpha: number,
    ptSize: number
  ) => {
    if (idx >= MAX) return;
    const p3 = idx * 3;
    basePos[p3] = x;
    basePos[p3 + 1] = y;
    basePos[p3 + 2] = z;
    meta[p3] = layer;
    meta[p3 + 1] = phase;
    meta[p3 + 2] = aux;
    alpha[idx] = ptAlpha;
    size[idx] = ptSize;
    idx += 1;
  };

  // 1. Quiet deep-space sky dust (layer 0)
  for (let i = 0; i < 300; i += 1) {
    push(
      (rand() - 0.5) * 9.8,
      -0.05 + rand() * 1.85,
      -1.1 - rand() * 2.8,
      0,
      rand() * Math.PI * 2,
      rand(),
      0.12 + rand() * 0.34,
      0.95 + rand() * 1.25
    );
  }

  // 2. Sweeping 3D Monochrome 4-Ridge Dunes (layer 1)
  // 2a. Continuous stippled dune topography across primary, mid, and foreground waves
  const cols = 165;
  const rows = 84;
  for (let r = 0; r < rows; r += 1) {
    const baseV = r / (rows - 1);
    for (let c = 0; c < cols; c += 1) {
      if (idx >= MAX - 10200) break;
      const u = (c + (rand() - 0.5) * 0.92) / (cols - 1);
      const v = Math.max(0, Math.min(1, baseV + (rand() - 0.5) * 0.013));
      const { x, y, z, crest } = sampleDuneSurfaceWorld(u, v);
      const pocketFade = lowerLeftHeadlineFade(x, y);
      if (pocketFade < 0.04) continue;

      const keepProb = (0.18 + crest * 0.72) * (0.45 + 0.55 * pocketFade);
      if (rand() > keepProb) continue;

      const edgeFade = Math.sin(Math.min(1, Math.max(0, u)) * Math.PI);
      const depthFade = 0.42 + (1 - Math.abs(v - 0.48) * 0.72) * 0.58;
      const a = Math.min(
        0.92,
        (0.14 + crest * 0.68) *
          (0.38 + 0.62 * edgeFade) *
          depthFade *
          pocketFade *
          (0.62 + rand() * 0.48)
      );

      push(
        x,
        y + (rand() - 0.5) * 0.028,
        z + (rand() - 0.5) * 0.045,
        1,
        u * 4.8 + v * 3.1 + rand() * 0.7,
        crest,
        a,
        1.0 + crest * 1.15 + rand() * 0.65
      );
    }
  }

  // 2b. Luminous crisp stipple spine lines along all 3 primary/mid/foreground crests
  const pushRidgeSpine = (
    count: number,
    uMin: number,
    uMax: number,
    zCenter: number,
    evalY: (x: number) => number,
    spreadDown: number,
    brightScale: number
  ) => {
    for (let i = 0; i < count && idx < MAX - 5900; i += 1) {
      const u = uMin + rand() * (uMax - uMin);
      const x = (u - 0.5) * 9.2;
      const spineY = evalY(x);
      // Concentrate strongly on the luminous upper edge, feather softly downward into the slope
      const off = Math.pow(rand(), 2.2) * spreadDown;
      const y = spineY - off + (rand() - 0.5) * 0.018;
      const pocketFade = lowerLeftHeadlineFade(x, y);
      if (pocketFade < 0.05) continue;

      const closeness = 1 - off / Math.max(spreadDown, 0.001);
      const edgeFade = Math.sin(Math.min(1, Math.max(0, u)) * Math.PI);
      const a = Math.min(
        0.96,
        (0.22 + closeness * 0.72) *
          brightScale *
          (0.4 + 0.6 * edgeFade) *
          pocketFade *
          (0.68 + rand() * 0.42)
      );
      push(
        x,
        y,
        zCenter + (rand() - 0.5) * 0.08 + off * 0.45,
        1,
        u * 5.2 + rand() * 1.4,
        Math.min(1, 0.45 + closeness * 0.55),
        a,
        0.95 + closeness * 1.05 + rand() * 0.55
      );
    }
  };

  // Spine 1: bright primary ridge directly beneath both figures' feet
  pushRidgeSpine(2100, 0.01, 0.99, -0.22, primaryRidgeY, 0.24, 1.0);
  // Spine 2: secondary sweeping mid-slope ridge
  pushRidgeSpine(1100, 0.08, 0.99, 0.22, midRidgeY, 0.22, 0.78);
  // Spine 3: bold foreground sweeping crest arching right & down toward CTA
  pushRidgeSpine(1350, 0.16, 0.99, 0.76, foregroundRidgeY, 0.26, 0.92);

  // 2c. Far-right distant counter-ridge behind the main slope (valley relief)
  for (let i = 0; i < 620 && idx < MAX - 5800; i += 1) {
    const t = rand();
    const x = 1.35 + t * 3.25;
    const off = Math.pow(rand(), 2.0) * 0.24;
    const y = farRightRidgeY(x) - off + (rand() - 0.5) * 0.02;
    const closeness = 1 - off / 0.24;
    const fadeIn = Math.min(1, t * 2.2);
    push(
      x,
      y,
      -1.18 + (rand() - 0.5) * 0.12,
      1,
      x * 2.1 + rand() * 1.2,
      0.35 + closeness * 0.5,
      (0.16 + closeness * 0.52) * fadeIn * (0.65 + rand() * 0.45),
      0.95 + closeness * 0.95 + rand() * 0.5
    );
  }

  // 2d. Subtle far-left horizon crest tuft/accent (organic depth on left skyline)
  for (let i = 0; i < 110 && idx < MAX - 5700; i += 1) {
    const ang = rand() * Math.PI * 2;
    const rad = Math.pow(rand(), 0.7);
    const tx = -2.62 + Math.cos(ang) * rad * 0.15;
    const baseY = primaryRidgeY(tx);
    const ty = baseY + Math.abs(Math.sin(ang)) * rad * 0.105;
    push(
      tx,
      ty,
      -0.42 + (rand() - 0.5) * 0.08,
      1,
      rand() * Math.PI * 2,
      0.65,
      0.22 + (1 - rad) * 0.45,
      0.95 + rand() * 0.85
    );
  }

  // 3. Translucent Upper-Left Ridge Veil flowing from far-left over left figure to clasped hands (layer 4)
  for (let i = 0; i < 980 && idx < MAX - 4800; i += 1) {
    const t = rand();
    const x = -2.72 + t * 2.68; // [-2.72, -0.04]
    const yTop = leftVeilTopY(x);
    const yBot = primaryRidgeY(x) + 0.02;
    if (yTop <= yBot + 0.02) continue;

    // Concentrate delicately near the sweeping curved top edge, dissolving softly below
    const bias = Math.pow(rand(), 1.85);
    const y = yTop - bias * (yTop - yBot);
    const edgeRim = 1 - bias;
    const endFade = Math.min(1, t * 4.5) * Math.min(1, (1 - t) * 5.0 + 0.35);
    const a = (0.07 + edgeRim * 0.28) * endFade * (0.6 + rand() * 0.55);

    push(
      x,
      y,
      -0.28 + (rand() - 0.5) * 0.09,
      4,
      x * 2.4 + rand() * 1.5,
      edgeRim,
      a,
      0.9 + edgeRim * 0.55 + rand() * 0.4
    );
  }

  // Helper to sample true 3D volumetric human silhouettes with chiaroscuro rim shading
  const sampleSilhouette3D = (
    layer: 2 | 3,
    targetCount: number,
    centerZ: number,
    bounds: { xMin: number; xMax: number; yMin: number; yMax: number },
    evalShape: (x: number, y: number) => { inside: boolean; density: number; brightness: number }
  ) => {
    let accepted = 0;
    let guard = 0;
    const isRight = layer === 3;
    const spanX = bounds.xMax - bounds.xMin;
    const spanY = bounds.yMax - bounds.yMin;
    while (accepted < targetCount && guard < targetCount * 22 && idx < MAX) {
      guard += 1;
      const sx = bounds.xMin + rand() * spanX;
      const sy = bounds.yMin + rand() * spanY;
      const res = evalShape(sx, sy);
      if (!res.inside) continue;
      if (rand() > res.density) continue;
      accepted += 1;

      const cylAngle = rand() * Math.PI * 2;
      const depthThick = (isRight ? 0.088 : 0.078) * (1.0 - res.brightness * 0.32);
      const sz = centerZ + Math.sin(cylAngle) * depthThick;

      push(
        sx,
        sy,
        sz,
        layer,
        rand() * Math.PI * 2,
        res.brightness,
        Math.min(
          isRight ? 0.98 : 0.68,
          res.brightness * (isRight ? 0.64 + rand() * 0.42 : 0.36 + rand() * 0.36)
        ),
        (isRight ? 1.08 : 1.0) + res.brightness * (isRight ? 0.95 : 0.65) + rand() * 0.55
      );
    }
  };

  // 4. Left Misty Autonomous Agent Silhouette standing at x = -0.44 (closer, natural arm reach!)
  sampleSilhouette3D(
    2,
    1850,
    -0.14,
    { xMin: -0.66, xMax: 0.02, yMin: -0.22, yMax: 0.92 },
    (x, y) => {
      const head = Math.hypot((x + 0.44) / 0.082, (y - 0.76) / 0.104);
      const neck = capsuleNormalizedDist(x, y, -0.44, 0.66, -0.44, 0.59, 0.044, 0.058);
      const shoulders = capsuleNormalizedDist(x, y, -0.50, 0.555, -0.37, 0.555, 0.068, 0.064);
      const torso = capsuleNormalizedDist(x, y, -0.44, 0.54, -0.45, 0.14, 0.13, 0.116);
      const legs = Math.min(
        capsuleNormalizedDist(x, y, -0.49, 0.16, -0.49, -0.18, 0.066, 0.052),
        capsuleNormalizedDist(x, y, -0.40, 0.16, -0.39, -0.18, 0.066, 0.052)
      );
      // Natural slightly bent reaching right arm -> wrist -> cupped hand clasping at (-0.035, 0.595)
      const upperArm = capsuleNormalizedDist(x, y, -0.37, 0.555, -0.22, 0.55, 0.045, 0.035);
      const forearm = capsuleNormalizedDist(x, y, -0.22, 0.55, -0.095, 0.585, 0.034, 0.024);
      const hand = Math.min(
        capsuleNormalizedDist(x, y, -0.095, 0.585, -0.03, 0.595, 0.028, 0.020),
        capsuleNormalizedDist(x, y, -0.075, 0.60, -0.04, 0.618, 0.013, 0.010)
      );
      const d = Math.min(head, neck, shoulders, torso, legs, upperArm, forearm, hand);
      if (d > 1.03) return { inside: false, density: 0, brightness: 0 };

      const isArmOrHand = Math.min(upperArm, forearm, hand) < 1.03;
      const footFade = y < -0.04 ? Math.max(0.22, 1 - (-0.04 - y) / 0.16) : 1.0;
      // Ethereal left-edge rim + brighter reaching forearm/hand
      const rim = d > 0.62 ? 0.2 : 0.0;
      const rightLight = Math.max(0, (x + 0.58) * 0.95);
      const brightness = Math.min(
        0.92,
        Math.max(0.26, (isArmOrHand ? 0.54 : 0.34) + rightLight * 0.32 + rim) * footFade
      );
      const density = isArmOrHand ? 0.95 : Math.max(0.45, 0.72 * footFade);
      return { inside: true, density, brightness };
    }
  );

  // 5. Right Bright Chiaroscuro Guardrail Owner Silhouette standing at x = +0.38
  sampleSilhouette3D(
    3,
    2900,
    -0.07,
    { xMin: -0.08, xMax: 0.68, yMin: -0.28, yMax: 0.90 },
    (x, y) => {
      const head = Math.hypot((x - 0.37) / 0.084, (y - 0.745) / 0.106);
      const neck = capsuleNormalizedDist(x, y, 0.37, 0.645, 0.38, 0.575, 0.046, 0.062);
      const shoulders = capsuleNormalizedDist(x, y, 0.27, 0.545, 0.48, 0.53, 0.068, 0.068);
      const torso = capsuleNormalizedDist(x, y, 0.385, 0.535, 0.40, 0.08, 0.146, 0.122);
      // Solid luminous gathered coat/stance column grounded directly onto the bright ridge at y = -0.25
      const legs = Math.min(
        capsuleNormalizedDist(x, y, 0.355, 0.10, 0.37, -0.255, 0.076, 0.058),
        capsuleNormalizedDist(x, y, 0.44, 0.10, 0.445, -0.255, 0.076, 0.058)
      );
      // Graceful curved reaching left arm -> wrist -> articulated clasped hand meeting at (-0.035, 0.595)
      const reachUpper = capsuleNormalizedDist(x, y, 0.28, 0.54, 0.14, 0.558, 0.046, 0.036);
      const reachForearm = capsuleNormalizedDist(x, y, 0.14, 0.558, 0.015, 0.59, 0.035, 0.025);
      const reachHand = Math.min(
        capsuleNormalizedDist(x, y, 0.015, 0.59, -0.045, 0.596, 0.028, 0.019),
        capsuleNormalizedDist(x, y, -0.005, 0.605, -0.038, 0.62, 0.013, 0.010)
      );
      // Iconic trailing right arm & luminous open hand on the right edge
      const trailUpper = capsuleNormalizedDist(x, y, 0.48, 0.52, 0.55, 0.34, 0.044, 0.035);
      const trailForearm = capsuleNormalizedDist(x, y, 0.55, 0.34, 0.59, 0.19, 0.033, 0.023);
      const trailHand = Math.min(
        capsuleNormalizedDist(x, y, 0.59, 0.19, 0.618, 0.135, 0.024, 0.016),
        capsuleNormalizedDist(x, y, 0.595, 0.175, 0.635, 0.15, 0.013, 0.009)
      );

      const d = Math.min(
        head,
        neck,
        shoulders,
        torso,
        legs,
        reachUpper,
        reachForearm,
        reachHand,
        trailUpper,
        trailForearm,
        trailHand
      );
      if (d > 1.03) return { inside: false, density: 0, brightness: 0 };

      const isReach = Math.min(reachUpper, reachForearm, reachHand) < 1.03;
      const isTrailHand = trailHand < 1.03;
      const isCrown = head < 1.03 && y > 0.71;
      const isRightRim = x > 0.43 && y > 0.05 && d > 0.48;
      const isLowerGlow = y < -0.04;

      // Sculptural chiaroscuro lighting matching _ (3).jpeg
      let brightness = 0.52 + Math.max(0, (x - 0.24) * 0.85) + (d > 0.58 ? 0.16 : 0);
      if (isReach) brightness = Math.max(brightness, 0.78 + (y - 0.52) * 1.4);
      if (isTrailHand) brightness = 0.98;
      if (isCrown) brightness = Math.max(brightness, 0.88);
      if (isRightRim) brightness = Math.max(brightness, 0.92);
      if (isLowerGlow) brightness = Math.max(brightness, 0.80 + (-0.04 - y) * 0.7);
      brightness = Math.min(1.0, brightness);

      const density = isReach || isTrailHand || isCrown ? 0.98 : Math.min(0.96, 0.68 + brightness * 0.28);
      return { inside: true, density, brightness };
    }
  );

  // 6. Delicate micro-sparks strictly around the clasped hands (-0.035, 0.595, -0.08) (layer 5)
  for (let i = 0; i < 85 && idx < MAX; i += 1) {
    const ang = rand() * Math.PI * 2;
    const rad = Math.pow(rand(), 1.65) * 0.032;
    push(
      -0.035 + Math.cos(ang) * rad,
      0.595 + Math.sin(ang) * rad * 0.62,
      -0.08 + Math.sin(ang * 1.3) * rad,
      5,
      rand() * Math.PI * 2,
      rand(),
      0.34 + rand() * 0.54,
      0.95 + rand() * 0.9
    );
  }

  return {
    count: idx,
    basePos: basePos.slice(0, idx * 3),
    meta: meta.slice(0, idx * 3),
    alpha: alpha.slice(0, idx),
    size: size.slice(0, idx),
  };
}

const ParticleBridgeHero = forwardRef<ParticleBridgeHeroHandle, ParticleBridgeHeroProps>(
  function ParticleBridgeHero({ coalesceRef, scrollProgressRef, startScattered = true, onWasmReady }, ref) {
    const mountRef = useRef<HTMLDivElement | null>(null);
    const wasmRef = useRef<RustBridgeWasmExports | null>(null);
    const cloudCountRef = useRef<number>(0);
    const elapsedRef = useRef<number>(0);
    const startScatteredRef = useRef<boolean>(startScattered);
    const pulseRef = useRef<{ startedAt: number; x: number; y: number }>({
      startedAt: -10,
      x: -0.035,
      y: 0.595,
    });

    startScatteredRef.current = startScattered;

    useImperativeHandle(
      ref,
      () => ({
        triggerPulse: (worldX = -0.035, worldY = 0.595) => {
          pulseRef.current = {
            startedAt: elapsedRef.current,
            x: worldX,
            y: worldY,
          };
        },
        restartScatter: () => {
          const w = wasmRef.current;
          if (w && cloudCountRef.current > 0) {
            w.init_bridge_physics(cloudCountRef.current, 20261119, 1);
          }
        },
      }),
      []
    );

    useEffect(() => {
      const container = mountRef.current;
      if (!container) return;

      const cloud = buildBridgePointCloud();
      cloudCountRef.current = cloud.count;

      let renderer: THREE.WebGLRenderer;
      try {
        renderer = new THREE.WebGLRenderer({
          alpha: true,
          antialias: true,
          powerPreference: 'high-performance',
        });
      } catch {
        onWasmReady?.();
        return;
      }

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      renderer.setPixelRatio(dpr);
      renderer.setClearColor(0x000000, 0);

      const width = Math.max(320, container.clientWidth);
      const height = Math.max(220, container.clientHeight);
      renderer.setSize(width, height, false);
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      renderer.domElement.style.display = 'block';
      container.appendChild(renderer.domElement);

      const scene = new THREE.Scene();
      const aspect = width / Math.max(height, 1);
      const camera = new THREE.PerspectiveCamera(40, aspect, 0.1, 30);
      const computeCamZ = (asp: number) => (asp < 1.35 ? 4.85 : asp < 1.85 ? 4.55 : 4.20);
      camera.position.set(0, -0.04, computeCamZ(aspect));

      const geometry = new THREE.BufferGeometry();
      const positions = new Float32Array(cloud.basePos);
      const energies = new Float32Array(cloud.count);
      const posAttr = new THREE.BufferAttribute(positions, 3);
      const energyAttr = new THREE.BufferAttribute(energies, 1);
      posAttr.setUsage(THREE.DynamicDrawUsage);
      energyAttr.setUsage(THREE.DynamicDrawUsage);

      geometry.setAttribute('position', posAttr);
      geometry.setAttribute('aEnergy', energyAttr);
      geometry.setAttribute('aAlpha', new THREE.BufferAttribute(cloud.alpha, 1));
      geometry.setAttribute('aSize', new THREE.BufferAttribute(cloud.size, 1));

      const isDocumentLight = () =>
        typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light';

      const uniforms = {
        uPixelRatio: { value: dpr },
        uScaleFactor: { value: height < 310 ? 0.88 : 1.0 },
        uIsLight: { value: isDocumentLight() ? 1.0 : 0.0 },
      };

      const themeObserver = new MutationObserver(() => {
        uniforms.uIsLight.value = isDocumentLight() ? 1.0 : 0.0;
      });
      if (typeof document !== 'undefined') {
        themeObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['data-theme'],
        });
      }

      const material = new THREE.ShaderMaterial({
        uniforms,
        transparent: true,
        depthWrite: false,
        blending: THREE.NormalBlending,
        vertexShader: `
          attribute float aAlpha;
          attribute float aSize;
          attribute float aEnergy;
          uniform float uPixelRatio;
          uniform float uScaleFactor;
          varying float vAlpha;
          varying float vEnergy;
          void main() {
            vEnergy = aEnergy;
            vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
            float dist = max(1.2, -mvPosition.z);
            gl_PointSize = clamp(
              aSize * uScaleFactor * uPixelRatio * (4.35 / dist) * (1.0 + aEnergy * 0.36),
              1.0,
              15.5
            );
            float depthFade = smoothstep(-8.8, -2.4, mvPosition.z);
            vAlpha = clamp(aAlpha * (0.70 + 0.30 * depthFade) + aEnergy * 0.34, 0.0, 1.0);
            gl_Position = projectionMatrix * mvPosition;
          }
        `,
        fragmentShader: `
          uniform float uIsLight;
          varying float vAlpha;
          varying float vEnergy;
          void main() {
            vec2 c = gl_PointCoord - vec2(0.5);
            float d = length(c);
            if (d > 0.5) discard;
            float core = pow(smoothstep(0.5, 0.14, d), 1.15);
            // Dark mode: luminous silver-white stipple with vermilion ember pulse
            vec3 darkRest = vec3(0.90, 0.91, 0.93);
            vec3 darkPulse = mix(vec3(1.0, 1.0, 1.0), vec3(1.0, 0.52, 0.36), clamp(vEnergy * 0.55, 0.0, 0.42));
            vec3 darkCol = mix(darkRest, darkPulse, clamp(vEnergy * 0.9, 0.0, 1.0));
            // Light mode: gallery-grade charcoal-ink stipple with architectural vermilion pulse
            vec3 lightRest = vec3(0.09, 0.11, 0.16);
            vec3 lightPulse = mix(vec3(0.14, 0.16, 0.22), vec3(0.85, 0.20, 0.04), clamp(vEnergy * 0.72, 0.0, 0.65));
            vec3 lightCol = mix(lightRest, lightPulse, clamp(vEnergy * 0.9, 0.0, 1.0));
            vec3 col = mix(darkCol, lightCol, uIsLight);
            float alphaBoost = mix(1.0, 1.18, uIsLight);
            gl_FragColor = vec4(col, clamp(vAlpha * core * alphaBoost, 0.0, 1.0));
          }
        `,
      });

      const pointsMesh = new THREE.Points(geometry, material);
      scene.add(pointsMesh);

      let isCancelled = false;
      let wasmExports: RustBridgeWasmExports | null = null;
      let cachedBuf: ArrayBuffer | null = null;
      let cachedOutPos: Float32Array | null = null;
      let cachedOutEnergy: Float32Array | null = null;
      let posPtr = 0;
      let energyPtr = 0;

      fetch('/orb_physics.wasm?v=9')
        .then((res) => res.arrayBuffer())
        .then((bytes) => WebAssembly.instantiate(bytes, {}))
        .then((result) => {
          if (isCancelled) return;
          const exports = result.instance.exports as unknown as RustBridgeWasmExports;
          const basePtr = exports.get_bridge_base_ptr();
          const metaPtr = exports.get_bridge_meta_ptr();
          new Float32Array(exports.memory.buffer, basePtr, cloud.count * 3).set(cloud.basePos);
          new Float32Array(exports.memory.buffer, metaPtr, cloud.count * 3).set(cloud.meta);

          exports.init_bridge_physics(
            cloud.count,
            20261119,
            startScatteredRef.current ? 1 : 0
          );

          posPtr = exports.get_bridge_pos_ptr();
          energyPtr = exports.get_bridge_energy_ptr();
          cachedBuf = exports.memory.buffer;
          cachedOutPos = new Float32Array(cachedBuf, posPtr, cloud.count * 3);
          cachedOutEnergy = new Float32Array(cachedBuf, energyPtr, cloud.count);
          wasmExports = exports;
          wasmRef.current = exports;
          onWasmReady?.();
        })
        .catch(() => {
          onWasmReady?.();
        });

      const pointer = {
        active: false,
        worldX: -99,
        worldY: 0,
        targetWorldX: -99,
        targetWorldY: 0,
        ndcX: 0,
        ndcY: 0,
        vx: 0,
        vy: 0,
      };

      const projectClientToWorld = (clientX: number, clientY: number) => {
        const rect = renderer.domElement.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
        const ndcY = -(((clientY - rect.top) / rect.height) * 2 - 1);
        const halfH = Math.tan((40 * Math.PI) / 360) * camera.position.z;
        const halfW = halfH * camera.aspect;
        return {
          ndcX: Math.max(-1, Math.min(1, ndcX)),
          ndcY: Math.max(-1, Math.min(1, ndcY)),
          worldX: ndcX * halfW,
          worldY: ndcY * halfH + camera.position.y,
        };
      };

      const onPointerMove = (e: PointerEvent) => {
        const p = projectClientToWorld(e.clientX, e.clientY);
        if (!p) return;
        pointer.active = true;
        pointer.ndcX = p.ndcX;
        pointer.ndcY = p.ndcY;
        pointer.vx = Math.max(-2.5, Math.min(2.5, (p.worldX - pointer.targetWorldX) * 14));
        pointer.vy = Math.max(-2.5, Math.min(2.5, (p.worldY - pointer.targetWorldY) * 14));
        pointer.targetWorldX = p.worldX;
        pointer.targetWorldY = p.worldY;
        if (pointer.worldX < -50) {
          pointer.worldX = p.worldX;
          pointer.worldY = p.worldY;
        }
      };

      const onPointerLeave = () => {
        pointer.active = false;
        pointer.targetWorldX = -99;
      };

      const onPointerDown = (e: PointerEvent) => {
        const p = projectClientToWorld(e.clientX, e.clientY);
        if (!p) return;
        pulseRef.current = {
          startedAt: elapsedRef.current,
          x: p.worldX,
          y: p.worldY,
        };
      };

      const canvasEl = renderer.domElement;
      canvasEl.addEventListener('pointermove', onPointerMove, { passive: true });
      canvasEl.addEventListener('pointerleave', onPointerLeave, { passive: true });
      canvasEl.addEventListener('pointerdown', onPointerDown, { passive: true });

      const onResize = () => {
        const w = Math.max(320, container.clientWidth);
        const h = Math.max(220, container.clientHeight);
        const asp = w / Math.max(h, 1);
        camera.aspect = asp;
        camera.position.z = computeCamZ(asp);
        camera.updateProjectionMatrix();
        uniforms.uScaleFactor.value = h < 310 ? 0.88 : 1.0;
        renderer.setSize(w, h, false);
      };
      window.addEventListener('resize', onResize);

      const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
      let animId = 0;
      let lastTime = performance.now();

      const animate = (now: number) => {
        if (isCancelled) return;
        const dt = Math.min(0.045, Math.max(0.004, (now - lastTime) / 1000));
        lastTime = now;

        if (!reduceMotion) {
          elapsedRef.current += dt;
        }
        const elapsed = elapsedRef.current;

        if (pointer.active) {
          pointer.worldX += (pointer.targetWorldX - pointer.worldX) * 0.25;
          pointer.worldY += (pointer.targetWorldY - pointer.worldY) * 0.25;
          pointer.vx *= 0.86;
          pointer.vy *= 0.86;
        } else {
          pointer.worldX = -99;
          pointer.vx = 0;
          pointer.vy = 0;
        }

        // Smooth 3D camera parallax sway + continuous scroll-linked cinematic glide over the wave
        const stageScroll = !reduceMotion && scrollProgressRef ? scrollProgressRef.current.stage : 0;
        const pageScroll = !reduceMotion && scrollProgressRef ? scrollProgressRef.current.page : 0;
        const baseZ = computeCamZ(camera.aspect);
        const scrollDriftX = Math.sin(pageScroll * Math.PI * 1.4) * 0.24;
        const scrollLiftY = stageScroll * 0.15 + Math.sin(pageScroll * Math.PI) * 0.05;
        const camTargetX =
          (pointer.active ? pointer.ndcX * 0.2 : Math.sin(elapsed * 0.32) * 0.09) + scrollDriftX;
        const camTargetY =
          -0.04 +
          (pointer.active ? pointer.ndcY * 0.11 : Math.cos(elapsed * 0.28) * 0.045) +
          scrollLiftY;
        const camTargetZ = baseZ - stageScroll * 0.42 + Math.sin(pageScroll * Math.PI) * 0.12;
        camera.position.x += (camTargetX - camera.position.x) * 0.055;
        camera.position.y += (camTargetY - camera.position.y) * 0.055;
        camera.position.z += (camTargetZ - camera.position.z) * 0.055;
        camera.lookAt(0, -0.06 - stageScroll * 0.09, -0.15);

        if (wasmExports) {
          const pulseAge =
            pulseRef.current.startedAt >= 0
              ? elapsed - pulseRef.current.startedAt
              : -1;

          wasmExports.step_bridge_physics(
            cloud.count,
            elapsed,
            dt,
            reduceMotion ? 1.0 : coalesceRef.current,
            pointer.worldX,
            pointer.worldY,
            pointer.vx,
            pointer.vy,
            pulseAge,
            pulseRef.current.x,
            pulseRef.current.y
          );

          const buf = wasmExports.memory.buffer;
          if (!cachedOutPos || !cachedOutEnergy || cachedBuf !== buf) {
            cachedBuf = buf;
            cachedOutPos = new Float32Array(buf, posPtr, cloud.count * 3);
            cachedOutEnergy = new Float32Array(buf, energyPtr, cloud.count);
          }

          (posAttr.array as Float32Array).set(cachedOutPos);
          (energyAttr.array as Float32Array).set(cachedOutEnergy);
          posAttr.needsUpdate = true;
          energyAttr.needsUpdate = true;
        }

        renderer.render(scene, camera);
        if (!reduceMotion || coalesceRef.current < 1) {
          animId = window.requestAnimationFrame(animate);
        }
      };

      const onVisibility = () => {
        if (!document.hidden && animId === 0) {
          lastTime = performance.now();
          animId = window.requestAnimationFrame(animate);
        }
      };
      document.addEventListener('visibilitychange', onVisibility);
      animId = window.requestAnimationFrame(animate);

      return () => {
        isCancelled = true;
        themeObserver.disconnect();
        if (animId) window.cancelAnimationFrame(animId);
        document.removeEventListener('visibilitychange', onVisibility);
        window.removeEventListener('resize', onResize);
        canvasEl.removeEventListener('pointermove', onPointerMove);
        canvasEl.removeEventListener('pointerleave', onPointerLeave);
        canvasEl.removeEventListener('pointerdown', onPointerDown);
        geometry.dispose();
        material.dispose();
        renderer.dispose();
        if (canvasEl.parentNode === container) {
          container.removeChild(canvasEl);
        }
        wasmRef.current = null;
      };
      // Keep single WebGL/WASM simulation instance alive across renders
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    return (
      <div
        style={{
          position: 'relative',
          width: '100%',
          height: 'clamp(300px, 56vw, 680px)',
          overflow: 'hidden',
          touchAction: 'pan-y',
        }}
      >
        <div
          ref={mountRef}
          style={{
            width: '100%',
            height: '100%',
            cursor: 'crosshair',
            touchAction: 'pan-y',
          }}
        />
        {/* Seamless theme-aware edge dissolve */}
        <div
          className="iw-bridge-dissolve"
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            background:
              'linear-gradient(180deg, rgba(10,10,10,0.48) 0%, rgba(10,10,10,0) 16%, rgba(10,10,10,0) 82%, rgba(10,10,10,0.88) 97%, #0a0a0a 100%)',
          }}
        />
      </div>
    );
  }
);

export default ParticleBridgeHero;
