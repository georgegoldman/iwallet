'use client';

import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { getBackendBaseUrl } from '../lib/googleAuth';
import {
  getDiceBearPalette,
  type DiceBearStyleSlug,
  type ExpressionAnimationPresetId,
} from '../lib/dicebearCatalog';

interface AvatarWasmExports {
  memory: WebAssembly.Memory;
  avatar_get_grid_x: () => number;
  avatar_get_grid_y: () => number;
  avatar_get_pos_ptr: () => number;
  avatar_get_norm_ptr: () => number;
  avatar_get_uv_ptr: () => number;
  avatar_get_state_ptr: () => number;
  avatar_reset: () => void;
  avatar_step: (
    time: number,
    dt: number,
    presetId: number,
    speed: number,
    frameCount: number,
    pointerX: number,
    pointerY: number
  ) => void;
}

let cachedAvatarWasmPromise: Promise<AvatarWasmExports | null> | null = null;

function loadAvatarWasm(): Promise<AvatarWasmExports | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (cachedAvatarWasmPromise) return cachedAvatarWasmPromise;

  cachedAvatarWasmPromise = (async () => {
    try {
      let instance: WebAssembly.Instance;
      const resp = await fetch('/orb_physics.wasm', { cache: 'no-cache' });
      if (!resp.ok) return null;
      if (WebAssembly.instantiateStreaming) {
        try {
          const streamed = await WebAssembly.instantiateStreaming(resp.clone(), {});
          instance = streamed.instance;
        } catch {
          const bytes = await resp.arrayBuffer();
          const compiled = await WebAssembly.instantiate(bytes, {});
          instance = compiled.instance;
        }
      } else {
        const bytes = await resp.arrayBuffer();
        const compiled = await WebAssembly.instantiate(bytes, {});
        instance = compiled.instance;
      }
      const exp = instance.exports as unknown as Partial<AvatarWasmExports>;
      if (
        !exp.memory ||
        typeof exp.avatar_step !== 'function' ||
        typeof exp.avatar_get_pos_ptr !== 'function' ||
        typeof exp.avatar_get_norm_ptr !== 'function' ||
        typeof exp.avatar_get_state_ptr !== 'function'
      ) {
        return null;
      }
      return exp as AvatarWasmExports;
    } catch {
      return null;
    }
  })();

  return cachedAvatarWasmPromise;
}

const PRESET_TO_ID: Record<string, number> = {
  idle: 0,
  wink_smile: 1,
  blink_chill: 2,
  talk_sing: 3,
  surprised_laugh: 4,
  love_struck: 5,
  cool_vibe: 6,
  mood_swing: 7,
  custom: 8,
};

function presetIdFromProps(
  preset?: ExpressionAnimationPresetId | null,
  hasCustomFrames?: boolean
): number {
  if (hasCustomFrames) return PRESET_TO_ID.custom!;
  if (!preset) return PRESET_TO_ID.idle!;
  return PRESET_TO_ID[preset] ?? PRESET_TO_ID.wink_smile!;
}

// Cache rasterized 512x512 frame canvases so flipping presets/cards feels instant
const frameCanvasCache = new Map<string, HTMLCanvasElement>();

async function loadSvgUrlToCanvas(url: string): Promise<HTMLCanvasElement> {
  const cached = frameCanvasCache.get(url);
  if (cached) return cached;

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.crossOrigin = 'anonymous';
    el.decoding = 'async';
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error(`Failed to load avatar texture: ${url}`));
    el.src = url;
  });

  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(img, 0, 0, size, size);
  }

  frameCanvasCache.set(url, canvas);
  if (frameCanvasCache.size > 96) {
    const oldest = frameCanvasCache.keys().next().value;
    if (oldest) frameCanvasCache.delete(oldest);
  }
  return canvas;
}

export interface NftAvatar3DCanvasProps {
  styleSlug: DiceBearStyleSlug;
  seed: string;
  paletteId?: string;
  preset?: ExpressionAnimationPresetId | null;
  speed?: number;
  customFrames?: Array<Record<string, string>>;
  fallbackImageUrl: string;
  alt: string;
  showEngineBadge?: boolean;
}

export default function NftAvatar3DCanvas({
  styleSlug,
  seed,
  paletteId,
  preset = null,
  speed = 1,
  customFrames,
  fallbackImageUrl,
  alt,
  showEngineBadge = true,
}: NftAvatar3DCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [ready, setReady] = useState(false);
  const [wasmActive, setWasmActive] = useState(false);

  // Refs synced into the 60fps loop without re-creating the WebGL context on speed/preset tweaks
  const presetIdRef = useRef<number>(presetIdFromProps(preset, Boolean(customFrames?.length)));
  const speedRef = useRef<number>(speed);
  const pointerRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const texturesRef = useRef<THREE.CanvasTexture[]>([]);
  const materialRef = useRef<THREE.ShaderMaterial | null>(null);

  const hasCustom = Boolean(customFrames && customFrames.length >= 2);
  const customFramesKey = hasCustom ? JSON.stringify(customFrames) : '';

  useEffect(() => {
    presetIdRef.current = presetIdFromProps(preset, hasCustom);
  }, [preset, hasCustom]);

  useEffect(() => {
    speedRef.current = Number.isFinite(speed) ? Math.max(0.4, Math.min(2.5, speed)) : 1;
  }, [speed]);

  // Load real DiceBear 11.x expression frames into crisp GPU CanvasTextures whenever style/seed/preset/palette changes
  useEffect(() => {
    let cancelled = false;
    const palette = getDiceBearPalette(paletteId);
    const backendBase = getBackendBaseUrl().replace(/\/$/, '');
    const qs = new URLSearchParams();
    qs.set('seed', seed);
    if (preset) qs.set('preset', preset);
    if (hasCustom && customFramesKey) qs.set('frames', customFramesKey);
    if (palette.backgroundColor && palette.backgroundColor !== 'transparent') {
      const hexes = palette.backgroundColor
        .split(',')
        .map((h) => h.trim().replace(/^#/, ''))
        .filter((h) => /^[0-9a-fA-F]{6}$/.test(h));
      for (const h of hexes) qs.append('backgroundColor', h);
      if (hexes.length >= 2) qs.set('backgroundColorFill', palette.backgroundFill);
    }

    const manifestUrl = `${backendBase}/api/nft-studio/art/dicebear-expression-frames/${encodeURIComponent(
      styleSlug
    )}?${qs.toString()}`;

    (async () => {
      try {
        const res = await fetch(manifestUrl);
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled || !Array.isArray(data?.frames) || data.frames.length === 0) return;

        const fullUrls: string[] = data.frames.map((f: any) =>
          String(f.url || '').startsWith('http') ? String(f.url) : `${backendBase}${f.url}`
        );
        const canvases = await Promise.all(fullUrls.map((u) => loadSvgUrlToCanvas(u)));
        if (cancelled) return;

        const nextTextures = canvases.map((c) => {
          const tex = new THREE.CanvasTexture(c);
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.minFilter = THREE.LinearMipmapLinearFilter;
          tex.magFilter = THREE.LinearFilter;
          tex.generateMipmaps = true;
          tex.anisotropy = 4;
          tex.needsUpdate = true;
          return tex;
        });

        const prevTextures = texturesRef.current;
        texturesRef.current = nextTextures;

        if (materialRef.current && nextTextures[0]) {
          materialRef.current.uniforms.uTexA.value = nextTextures[0];
          materialRef.current.uniforms.uTexB.value = nextTextures[1] || nextTextures[0];
          materialRef.current.uniforms.uMorphT.value = 0;
        }
        setReady(true);

        // Dispose replaced GPU textures cleanly
        for (const oldTex of prevTextures) {
          oldTex.dispose();
        }
      } catch {
        // Fallback <img> stays cleanly visible underneath
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [styleSlug, seed, paletteId, preset, hasCustom, customFramesKey]);

  // Boot Three.js WebGL renderer + Rust-WASM 60fps sculpted 3D facial rig loop once per mount
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    let disposed = false;
    let rafId = 0;
    let renderer: THREE.WebGLRenderer | null = null;
    let geometry: THREE.BufferGeometry | null = null;
    let material: THREE.ShaderMaterial | null = null;
    let placeholderTex: THREE.DataTexture | null = null;
    let ro: ResizeObserver | null = null;

    // Track pointer smoothly relative to the avatar canvas for Memoji-style head gaze follow
    const onPointerMove = (e: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      const nx = Math.max(-1, Math.min(1, (e.clientX - cx) / Math.max(rect.width * 0.9, 180)));
      const ny = Math.max(-1, Math.min(1, -(e.clientY - cy) / Math.max(rect.height * 0.9, 180)));
      pointerRef.current.x = nx;
      pointerRef.current.y = ny;
    };
    const onPointerLeave = () => {
      pointerRef.current.x = 0;
      pointerRef.current.y = 0;
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerleave', onPointerLeave, { passive: true });

    (async () => {
      const wasm = await loadAvatarWasm();
      if (disposed) return;

      try {
        renderer = new THREE.WebGLRenderer({
          canvas,
          alpha: true,
          antialias: true,
          powerPreference: 'high-performance',
        });
      } catch {
        return;
      }

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      renderer.setPixelRatio(dpr);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.setClearColor(0x000000, 0);

      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 20);
      camera.position.set(0, 0, 3.22);

      const gridX = wasm ? wasm.avatar_get_grid_x() : 33;
      const gridY = wasm ? wasm.avatar_get_grid_y() : 33;
      const vertCount = gridX * gridY;

      if (wasm) {
        wasm.avatar_reset();
        setWasmActive(true);
      }

      // Build 33x33 indexed mesh geometry driven directly by Rust-WASM linear memory
      geometry = new THREE.BufferGeometry();
      const posArr = new Float32Array(vertCount * 3);
      const normArr = new Float32Array(vertCount * 3);
      const uvArr = new Float32Array(vertCount * 2);

      for (let iy = 0; iy < gridY; iy += 1) {
        const v = iy / (gridY - 1);
        for (let ix = 0; ix < gridX; ix += 1) {
          const u = ix / (gridX - 1);
          const idx = iy * gridX + ix;
          posArr[idx * 3] = u * 2 - 1;
          posArr[idx * 3 + 1] = v * 2 - 1;
          posArr[idx * 3 + 2] = 0;
          normArr[idx * 3] = 0;
          normArr[idx * 3 + 1] = 0;
          normArr[idx * 3 + 2] = 1;
          uvArr[idx * 2] = u;
          uvArr[idx * 2 + 1] = v;
        }
      }

      const indices: number[] = [];
      for (let iy = 0; iy < gridY - 1; iy += 1) {
        for (let ix = 0; ix < gridX - 1; ix += 1) {
          const a = iy * gridX + ix;
          const b = a + 1;
          const d = a + gridX;
          const c = d + 1;
          indices.push(a, b, c, a, c, d);
        }
      }

      const posAttr = new THREE.BufferAttribute(posArr, 3);
      posAttr.setUsage(THREE.DynamicDrawUsage);
      const normAttr = new THREE.BufferAttribute(normArr, 3);
      normAttr.setUsage(THREE.DynamicDrawUsage);

      geometry.setAttribute('position', posAttr);
      geometry.setAttribute('normal', normAttr);
      geometry.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
      geometry.setIndex(indices);

      placeholderTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
      placeholderTex.needsUpdate = true;

      // Silky Memoji-grade GLSL Dual-Texture Fluid Morph + Volumetric Studio Rim Shader
      material = new THREE.ShaderMaterial({
        transparent: true,
        uniforms: {
          uTexA: { value: texturesRef.current[0] || placeholderTex },
          uTexB: { value: texturesRef.current[1] || texturesRef.current[0] || placeholderTex },
          uMorphT: { value: 0.0 },
          uSpecShift: { value: new THREE.Vector2(0, 0) },
          uEnergy: { value: 0.0 },
        },
        vertexShader: `
          varying vec2 vUv;
          varying vec3 vNormalView;
          varying vec3 vViewPos;
          void main() {
            vUv = uv;
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            vViewPos = -mvPos.xyz;
            vNormalView = normalize(normalMatrix * normal);
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: `
          uniform sampler2D uTexA;
          uniform sampler2D uTexB;
          uniform float uMorphT;
          uniform vec2 uSpecShift;
          uniform float uEnergy;
          varying vec2 vUv;
          varying vec3 vNormalView;
          varying vec3 vViewPos;

          void main() {
            // Subtle organic elastic flow warp peaking mid-transition so expression morphs feel fluid
            float mid = sin(clamp(uMorphT, 0.0, 1.0) * 3.14159265);
            vec2 centerDelta = vUv - vec2(0.5, 0.48);
            float faceMask = exp(-dot(centerDelta * vec2(2.2, 2.0), centerDelta * vec2(2.2, 2.0)));
            vec2 warpA = vUv - vec2(0.0, mid * 0.008 * faceMask);
            vec2 warpB = vUv + vec2(0.0, (1.0 - uMorphT) * mid * 0.008 * faceMask);

            vec4 colA = texture2D(uTexA, clamp(warpA, 0.001, 0.999));
            vec4 colB = texture2D(uTexB, clamp(warpB, 0.001, 0.999));
            float smoothT = smoothstep(0.0, 1.0, uMorphT);
            vec4 baseCol = mix(colA, colB, smoothT);

            // Soft Memoji-style 3D studio lighting driven by Rust-WASM live sculpted normals
            vec3 N = normalize(vNormalView);
            vec3 V = normalize(vViewPos);
            vec3 L = normalize(vec3(-0.32 + uSpecShift.x * 0.28, 0.48 + uSpecShift.y * 0.22, 1.0));
            vec3 H = normalize(L + V);

            float ndotl = max(dot(N, L), 0.0);
            float diffuse = 0.92 + 0.13 * ndotl;
            float spec = pow(max(dot(N, H), 0.0), 26.0) * (0.11 + 0.04 * uEnergy) * faceMask;
            float rim = pow(1.0 - max(dot(N, V), 0.0), 3.2) * 0.14 * faceMask;

            vec3 lit = baseCol.rgb * diffuse + vec3(1.0, 0.98, 0.95) * spec + vec3(0.88, 0.93, 1.0) * rim;
            gl_FragColor = vec4(lit, baseCol.a);
          }
        `,
      });
      materialRef.current = material;

      const mesh = new THREE.Mesh(geometry, material);
      const avatarGroup = new THREE.Group();
      avatarGroup.add(mesh);
      // Slight overscan ensures convex 3D rotations fill the portrait frame cleanly without empty edge gaps
      avatarGroup.scale.set(1.13, 1.13, 1.0);
      scene.add(avatarGroup);

      const syncSize = () => {
        if (!renderer || !container) return;
        const w = Math.max(1, container.clientWidth);
        const h = Math.max(1, container.clientHeight);
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      };
      syncSize();

      ro = new ResizeObserver(syncSize);
      ro.observe(container);

      let lastMs = performance.now();
      let elapsedSec = 0;

      const renderFrame = (nowMs: number) => {
        if (disposed || !renderer || !material) return;
        rafId = requestAnimationFrame(renderFrame);

        const dt = Math.min(0.04, Math.max(0.001, (nowMs - lastMs) / 1000));
        lastMs = nowMs;
        elapsedSec += dt;

        const textures = texturesRef.current;
        const frameCount = Math.max(1, textures.length);

        if (wasm) {
          wasm.avatar_step(
            elapsedSec,
            dt,
            presetIdRef.current,
            speedRef.current,
            frameCount,
            pointerRef.current.x,
            pointerRef.current.y
          );

          const memBuf = wasm.memory.buffer;
          const wasmPos = new Float32Array(memBuf, wasm.avatar_get_pos_ptr(), vertCount * 3);
          const wasmNorm = new Float32Array(memBuf, wasm.avatar_get_norm_ptr(), vertCount * 3);
          const state = new Float32Array(memBuf, wasm.avatar_get_state_ptr(), 16);

          posArr.set(wasmPos);
          normArr.set(wasmNorm);
          posAttr.needsUpdate = true;
          normAttr.needsUpdate = true;

          // Apply critically-damped 3D head orientation & organic breathing pose
          avatarGroup.rotation.x = state[0]!;
          avatarGroup.rotation.y = state[1]!;
          avatarGroup.rotation.z = state[2]!;
          avatarGroup.position.x = state[3]!;
          avatarGroup.position.y = state[4]!;
          const s = 1.13 * (state[5] || 1);
          avatarGroup.scale.set(s, s, 1.0);

          const idxA = Math.max(0, Math.min(frameCount - 1, Math.round(state[6]!)));
          const idxB = Math.max(0, Math.min(frameCount - 1, Math.round(state[7]!)));
          const morphT = state[8]!;

          if (textures[idxA]) material.uniforms.uTexA.value = textures[idxA];
          if (textures[idxB]) material.uniforms.uTexB.value = textures[idxB];
          material.uniforms.uMorphT.value = frameCount > 1 ? morphT : 0.0;
          material.uniforms.uSpecShift.value.set(state[13]!, state[14]!);
          material.uniforms.uEnergy.value = state[15]!;
        } else {
          // Graceful pure-JS fallback if WASM fails to load
          const t = elapsedSec * speedRef.current;
          avatarGroup.rotation.y = Math.sin(t * 0.9) * 0.09 + pointerRef.current.x * 0.16;
          avatarGroup.rotation.x = Math.cos(t * 0.8) * 0.05 - pointerRef.current.y * 0.12;
          if (textures.length > 0) {
            const p = ((t / 3.0) % 1) * textures.length;
            const a = Math.floor(p) % textures.length;
            const b = (a + 1) % textures.length;
            material.uniforms.uTexA.value = textures[a];
            material.uniforms.uTexB.value = textures[b];
            material.uniforms.uMorphT.value = Math.max(0, (p - Math.floor(p) - 0.65) / 0.35);
          }
        }

        renderer.render(scene, camera);
      };

      rafId = requestAnimationFrame(renderFrame);
    })();

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerleave', onPointerLeave);
      materialRef.current = null;
      for (const tex of texturesRef.current) {
        tex.dispose();
      }
      texturesRef.current = [];
      placeholderTex?.dispose();
      geometry?.dispose();
      material?.dispose();
      renderer?.dispose();
    };
  }, []);

  return (
    <div
      ref={containerRef}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
      }}
    >
      {/* Crisp instant fallback while WebGL textures warm up */}
      <img
        src={fallbackImageUrl}
        alt={alt}
        draggable={false}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          display: 'block',
          opacity: ready ? 0 : 1,
          transition: 'opacity 220ms ease',
        }}
      />

      {/* Silky 60fps Rust-WASM + Three.js WebGL 3D Facial Expression Canvas */}
      <canvas
        ref={canvasRef}
        aria-label={alt}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          display: 'block',
          opacity: ready ? 1 : 0,
          transition: 'opacity 240ms ease',
        }}
      />

      {showEngineBadge && ready && wasmActive && (
        <span
          style={{
            position: 'absolute',
            bottom: 10,
            left: 10,
            fontSize: 9.5,
            fontWeight: 800,
            fontFamily: 'monospace',
            padding: '2.5px 8px',
            borderRadius: 999,
            background: 'rgba(6, 10, 22, 0.72)',
            border: '1px solid rgba(232, 121, 249, 0.5)',
            color: '#f5d0fe',
            backdropFilter: 'blur(8px)',
            pointerEvents: 'none',
          }}
        >
          ⚡ 3D WASM · 60fps
        </span>
      )}
    </div>
  );
}
