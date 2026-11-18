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

/** 3D Dune surface sampling aligned cleanly with reference composition. */
function sampleDuneSurfaceWorld(
  u: number,
  depth: number
): { x: number; y: number; z: number; crest: number } {
  const x = (u - 0.5) * 9.0;
  const z = 1.25 - depth * 3.15;
  const slopeY = 0.28 - u * 0.95 - depth * 0.82;
  const primaryWave =
    Math.sin(u * 4.0 - depth * 1.55) * 0.23 +
    Math.cos(u * 6.9 + depth * 2.15) * 0.075;
  const horizonRidge = Math.exp(-Math.pow((depth - 0.19 - 0.1 * Math.cos(u * 3.1)) / 0.105, 2));
  const secondaryRidge = Math.exp(-Math.pow((depth - 0.45 - 0.15 * Math.sin(u * 2.8)) / 0.125, 2));
  const foregroundCrest = Math.exp(-Math.pow((depth - 0.76 + 0.14 * Math.cos(u * 2.4)) / 0.135, 2));
  const crest = Math.min(1, horizonRidge * 0.78 + secondaryRidge * 0.95 + foregroundCrest * 0.88);
  const y = slopeY + primaryWave + horizonRidge * 0.14 + secondaryRidge * 0.16 + foregroundCrest * 0.13;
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
  const MAX = 13200;
  const rand = createPrng(20261118);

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
  for (let i = 0; i < 240; i += 1) {
    push(
      (rand() - 0.5) * 10.2,
      0.15 + rand() * 2.1,
      -0.8 - rand() * 3.0,
      0,
      rand() * Math.PI * 2,
      rand(),
      0.14 + rand() * 0.32,
      1.1 + rand() * 1.4
    );
  }

  // 2. Sweeping 3D Monochrome Dune Ridges (layer 1)
  const cols = 148;
  const rows = 78;
  for (let r = 0; r < rows; r += 1) {
    const baseDepth = r / (rows - 1);
    for (let c = 0; c < cols; c += 1) {
      if (idx >= MAX - 4800) break;
      const u = (c + (rand() - 0.5) * 0.94) / (cols - 1);
      const depth = Math.max(0, Math.min(1, baseDepth + (rand() - 0.5) * 0.014));
      const { x, y, z, crest } = sampleDuneSurfaceWorld(u, depth);
      const keepProb = 0.28 + crest * 0.72;
      if (rand() > keepProb) continue;

      const edgeFade = Math.sin(Math.min(1, Math.max(0, u)) * Math.PI);
      const depthFade = 0.35 + (1 - Math.abs(depth - 0.45) * 0.85) * 0.65;
      const a = Math.min(
        0.9,
        (0.16 + crest * 0.62) * (0.45 + 0.55 * edgeFade) * depthFade * (0.65 + rand() * 0.5)
      );

      push(
        x,
        y + (rand() - 0.5) * 0.032,
        z + (rand() - 0.5) * 0.04,
        1,
        u * 4.5 + depth * 3.2 + rand() * 0.8,
        crest,
        a,
        1.25 + crest * 1.45 + rand() * 0.85
      );
    }
  }

  // Fine mist ribbons sweeping directly along crest peaks
  for (let i = 0; i < 1850; i += 1) {
    if (idx >= MAX - 4400) break;
    const u = rand();
    const band = i % 3;
    const targetDepth = band === 0 ? 0.19 : band === 1 ? 0.45 : 0.76;
    const depth = Math.max(0, Math.min(1, targetDepth + (rand() - 0.5) * 0.075));
    const { x, y, z, crest } = sampleDuneSurfaceWorld(u, depth);
    push(
      x,
      y + (rand() - 0.5) * 0.055,
      z + (rand() - 0.5) * 0.06,
      1,
      u * 5.2 + rand() * 2.0,
      crest,
      (0.22 + crest * 0.52) * (0.45 + rand() * 0.55),
      1.15 + rand() * 1.6
    );
  }

  // Helper to sample true 3D volumetric human silhouettes
  const sampleSilhouette3D = (
    layer: 2 | 3,
    targetCount: number,
    centerZ: number,
    evalShape: (x: number, y: number) => { inside: boolean; rimWeight: number }
  ) => {
    let accepted = 0;
    let guard = 0;
    const isRight = layer === 3;
    while (accepted < targetCount && guard < targetCount * 18 && idx < MAX) {
      guard += 1;
      const sx = -1.45 + rand() * 2.85;
      const sy = -0.42 + rand() * 1.45;
      const res = evalShape(sx, sy);
      if (!res.inside) continue;
      if (rand() > res.rimWeight) continue;
      accepted += 1;

      const cylAngle = rand() * Math.PI * 2;
      const depthThick = 0.095 * (1.0 - res.rimWeight * 0.35);
      const sz = centerZ + Math.sin(cylAngle) * depthThick;
      const footDissolve = sy < -0.14 ? Math.max(0.2, 1.0 - (-0.14 - sy) / 0.22) : 1.0;

      push(
        sx,
        sy,
        sz,
        layer,
        rand() * Math.PI * 2,
        res.rimWeight,
        Math.min(
          isRight ? 0.96 : 0.72,
          res.rimWeight * footDissolve * (isRight ? 0.55 + rand() * 0.45 : 0.34 + rand() * 0.38)
        ),
        (isRight ? 1.45 : 1.28) + rand() * (isRight ? 1.5 : 1.25)
      );
    }
  };

  // Left misty Autonomous Agent silhouette standing near x = -0.68
  sampleSilhouette3D(2, 1500, -0.14, (x, y) => {
    const head = Math.hypot((x + 0.69) / 0.098, (y - 0.72) / 0.118);
    const neck = capsuleNormalizedDist(x, y, -0.68, 0.61, -0.68, 0.55, 0.052, 0.064);
    const torso = capsuleNormalizedDist(x, y, -0.68, 0.53, -0.71, 0.11, 0.145, 0.112);
    const legs = Math.min(
      capsuleNormalizedDist(x, y, -0.75, 0.13, -0.78, -0.31, 0.068, 0.052),
      capsuleNormalizedDist(x, y, -0.65, 0.13, -0.63, -0.31, 0.068, 0.052)
    );
    // Slender upper arm, forearm & articulated open hand clasping at (-0.045, 0.55)
    const arm = Math.min(
      capsuleNormalizedDist(x, y, -0.57, 0.51, -0.35, 0.505, 0.046, 0.036),
      capsuleNormalizedDist(x, y, -0.35, 0.505, -0.14, 0.54, 0.035, 0.024)
    );
    const hand = Math.min(
      capsuleNormalizedDist(x, y, -0.14, 0.54, -0.04, 0.555, 0.032, 0.022),
      capsuleNormalizedDist(x, y, -0.11, 0.555, -0.055, 0.58, 0.014, 0.011)
    );
    const d = Math.min(head, neck, torso, legs, arm, hand);
    if (d > 1.04) return { inside: false, rimWeight: 0 };
    const isHand = Math.min(arm, hand) < 1.04;
    const rim = Math.min(1, (isHand ? 0.56 : 0.36) + (x + 0.82) * 1.35 + (d > 0.62 ? 0.22 : 0));
    return { inside: true, rimWeight: Math.max(0.24, rim) };
  });

  // Right crisp Guardrail Owner silhouette standing near x = +0.58
  sampleSilhouette3D(3, 2500, -0.08, (x, y) => {
    const head = Math.hypot((x - 0.57) / 0.098, (y - 0.69) / 0.118);
    const neck = capsuleNormalizedDist(x, y, 0.58, 0.58, 0.59, 0.51, 0.052, 0.065);
    const torso = capsuleNormalizedDist(x, y, 0.59, 0.50, 0.62, 0.07, 0.142, 0.11);
    const legs = Math.min(
      capsuleNormalizedDist(x, y, 0.57, 0.08, 0.55, -0.35, 0.07, 0.052),
      capsuleNormalizedDist(x, y, 0.67, 0.08, 0.69, -0.35, 0.07, 0.052)
    );
    // Graceful upward-reaching arm -> wrist -> clasped palm & fingers meeting at (-0.045, 0.55)
    const reachingArm = Math.min(
      capsuleNormalizedDist(x, y, 0.49, 0.49, 0.25, 0.52, 0.046, 0.036),
      capsuleNormalizedDist(x, y, 0.25, 0.52, 0.03, 0.545, 0.035, 0.024)
    );
    const reachingHand = Math.min(
      capsuleNormalizedDist(x, y, 0.03, 0.545, -0.055, 0.555, 0.031, 0.021),
      capsuleNormalizedDist(x, y, 0.01, 0.56, -0.04, 0.582, 0.014, 0.011)
    );
    const trailingArm = Math.min(
      capsuleNormalizedDist(x, y, 0.69, 0.47, 0.79, 0.30, 0.040, 0.032),
      capsuleNormalizedDist(x, y, 0.79, 0.30, 0.87, 0.18, 0.029, 0.022)
    );
    const d = Math.min(head, neck, torso, legs, reachingArm, reachingHand, trailingArm);
    if (d > 1.03) return { inside: false, rimWeight: 0 };
    const isHand = Math.min(reachingArm, reachingHand) < 1.03;
    const bright = Math.max(
      isHand ? 0.62 : 0.44,
      Math.min(1, 0.54 + (x - 0.45) * 1.4 + (y - 0.1) * 0.35)
    );
    return { inside: true, rimWeight: bright };
  });

  // 4. Delicate micro-sparks strictly around the clasped hands (no bridge dome over forearms!)
  for (let i = 0; i < 85 && idx < MAX; i += 1) {
    const ang = rand() * Math.PI * 2;
    const rad = Math.pow(rand(), 1.6) * 0.045;
    push(
      -0.045 + Math.cos(ang) * rad,
      0.55 + Math.sin(ang) * rad * 0.65,
      -0.09 + Math.sin(ang * 1.3) * rad,
      4,
      rand() * Math.PI * 2,
      rand(),
      0.32 + rand() * 0.55,
      1.15 + rand() * 1.25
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
  function ParticleBridgeHero({ coalesceRef, startScattered = true, onWasmReady }, ref) {
    const mountRef = useRef<HTMLDivElement | null>(null);
    const wasmRef = useRef<RustBridgeWasmExports | null>(null);
    const cloudCountRef = useRef<number>(0);
    const elapsedRef = useRef<number>(0);
    const startScatteredRef = useRef<boolean>(startScattered);
    const pulseRef = useRef<{ startedAt: number; x: number; y: number }>({
      startedAt: -10,
      x: -0.05,
      y: 0.44,
    });

    startScatteredRef.current = startScattered;

    useImperativeHandle(
      ref,
      () => ({
        triggerPulse: (worldX = -0.05, worldY = 0.44) => {
          pulseRef.current = {
            startedAt: elapsedRef.current,
            x: worldX,
            y: worldY,
          };
        },
        restartScatter: () => {
          const w = wasmRef.current;
          if (w && cloudCountRef.current > 0) {
            w.init_bridge_physics(cloudCountRef.current, 20261118, 1);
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
      const computeCamZ = (asp: number) => (asp < 1.65 ? 5.95 : 5.25);
      camera.position.set(0, 0.08, computeCamZ(aspect));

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

      const uniforms = {
        uPixelRatio: { value: dpr },
        uScaleFactor: { value: height < 310 ? 0.88 : 1.0 },
      };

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
              aSize * uScaleFactor * uPixelRatio * (5.2 / dist) * (1.0 + aEnergy * 0.42),
              1.0,
              22.0
            );
            float depthFade = smoothstep(-9.2, -2.8, mvPosition.z);
            vAlpha = clamp(aAlpha * (0.68 + 0.32 * depthFade) + aEnergy * 0.38, 0.0, 1.0);
            gl_Position = projectionMatrix * mvPosition;
          }
        `,
        fragmentShader: `
          varying float vAlpha;
          varying float vEnergy;
          void main() {
            vec2 c = gl_PointCoord - vec2(0.5);
            float d = length(c);
            if (d > 0.5) discard;
            float core = pow(smoothstep(0.5, 0.05, d), 1.3);
            vec3 col = mix(vec3(0.88, 0.89, 0.92), vec3(1.0, 1.0, 1.0), clamp(vEnergy * 0.85, 0.0, 1.0));
            gl_FragColor = vec4(col, vAlpha * core);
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

      fetch('/orb_physics.wasm?v=8')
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
            20261118,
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

        // Smooth 3D camera parallax sway
        const camTargetX = (pointer.active ? pointer.ndcX * 0.22 : Math.sin(elapsed * 0.32) * 0.1);
        const camTargetY = 0.08 + (pointer.active ? pointer.ndcY * 0.12 : Math.cos(elapsed * 0.28) * 0.05);
        camera.position.x += (camTargetX - camera.position.x) * 0.06;
        camera.position.y += (camTargetY - camera.position.y) * 0.06;
        camera.lookAt(0, 0.05, -0.15);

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
          height: 'clamp(245px, 52vw, 500px)',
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
        {/* Seamless obsidian edge dissolve */}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            background:
              'linear-gradient(180deg, rgba(10,10,10,0.58) 0%, rgba(10,10,10,0) 20%, rgba(10,10,10,0) 76%, rgba(10,10,10,0.92) 97%, #0a0a0a 100%)',
          }}
        />
      </div>
    );
  }
);

export default ParticleBridgeHero;
