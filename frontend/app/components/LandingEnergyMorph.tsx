'use client';

import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';

interface RustMorphExports {
  memory: WebAssembly.Memory;
  get_base_pos_ptr: () => number;
  get_out_pos_ptr: () => number;
  get_out_norm_ptr: () => number;
  reset_state: (count: number) => void;
  step_energy_morph: (
    count: number,
    time: number,
    dt: number,
    pointerX: number,
    pointerY: number
  ) => void;
}

function isLowPowerMobileDevice(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return true;
    if (window.innerWidth <= 768) return true;
    if (window.matchMedia?.('(pointer: coarse)').matches) return true;
  } catch {
    // ignore
  }
  return false;
}

export function VolumetricSmokeBackdrop() {
  const cloudCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [disabledOnMobile, setDisabledOnMobile] = useState<boolean>(() => isLowPowerMobileDevice());

  useEffect(() => {
    const sync = () => setDisabledOnMobile(isLowPowerMobileDevice());
    sync();
    window.addEventListener('resize', sync);
    return () => window.removeEventListener('resize', sync);
  }, []);

  useEffect(() => {
    if (disabledOnMobile) return;
    const canvas = cloudCanvasRef.current;
    if (!canvas) return;

    const renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: false,
      powerPreference: 'default',
    });

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      48,
      window.innerWidth / Math.max(window.innerHeight, 1),
      0.1,
      100
    );
    camera.position.set(0, 0, 7.5);

    // Soft Cumulus Cloud Puff Shader (pillowy, sunlit warm ivory/peach cloud tops & sunset amber base)
    const createCloudMaterial = (seed: number, opacityScale: number) =>
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: {
          uTime: { value: 0 },
          uSeed: { value: seed },
          uOpacity: { value: opacityScale },
          uGlow: { value: 0 },
        },
        vertexShader: `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          uniform float uTime;
          uniform float uSeed;
          uniform float uOpacity;
          uniform float uGlow;
          varying vec2 vUv;

          float hash(vec2 p) {
            return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
          }

          float noise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            vec2 u = f * f * (3.0 - 2.0 * f);
            return mix(
              mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
              mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
              u.y
            );
          }

          // Smooth billow FBM for fluffy cumulus cloud edges (3 octaves for fast GPU fill)
          float billow(vec2 p) {
            float v = 0.0;
            float a = 0.55;
            for (int i = 0; i < 3; i++) {
              v += a * noise(p);
              p = p * 1.95 + vec2(3.1, 5.7);
              a *= 0.5;
            }
            return v;
          }

          void main() {
            vec2 centered = (vUv - 0.5) * 2.0;
            // Multi-lobe cumulus silhouette (wider horizontally, fluffy rounded top)
            vec2 q = centered;
            q.x *= 0.78;
            q.y *= 1.08;

            float dist = length(q);
            float n = billow(centered * 1.65 + vec2(uSeed * 7.3 + uTime * 0.06, uSeed * 3.9));

            // Soft pillowy cloud mask with zero hard edges
            float cloudShape = smoothstep(1.02, 0.18, dist - (n - 0.5) * 0.42);
            cloudShape = pow(cloudShape, 1.35);

            // Top-lit sunset cloud shading: warm cream-peach top -> soft amber-coral base
            float topLight = clamp((vUv.y - 0.25) * 1.35 + (n - 0.45) * 0.35, 0.0, 1.0);
            vec3 cloudTop  = vec3(1.0, 0.93, 0.86);
            vec3 cloudMid  = vec3(1.0, 0.68, 0.44);
            vec3 cloudBase = vec3(0.86, 0.32, 0.08);

            vec3 col = mix(cloudBase, cloudMid, smoothstep(0.0, 0.55, topLight));
            col = mix(col, cloudTop, smoothstep(0.45, 1.0, topLight));
            col += vec3(1.0, 0.85, 0.65) * uGlow * 0.28;

            float alpha = cloudShape * uOpacity * (0.85 + uGlow * 0.3);
            gl_FragColor = vec4(col, alpha);
          }
        `,
      });

    interface CloudPuff {
      mesh: THREE.Mesh;
      mat: THREE.ShaderMaterial;
      baseX: number;
      baseY: number;
      baseZ: number;
      offsetX: number;
      offsetY: number;
      vx: number;
      vy: number;
      driftSpeed: number;
      bobSpeed: number;
      phase: number;
      glow: number;
    }

    const clouds: CloudPuff[] = [];
    const planeGeo = new THREE.PlaneGeometry(1, 1);

    // Create 12 layered 3D volumetric cloud puffs across left/right sky and lower horizon
    const totalClouds = 12;
    for (let i = 0; i < totalClouds; i++) {
      const layer = i / totalClouds;
      // Place clouds in atmospheric bands: left/right flanks and soft lower cloud bed
      const band = i % 3;
      let baseX = 0;
      let baseY = 0;
      if (band === 0) {
        // Lower cloud bed
        baseX = (Math.random() - 0.5) * 11.0;
        baseY = -2.9 + Math.random() * 1.9;
      } else if (band === 1) {
        // Left sky clouds
        baseX = -5.8 + Math.random() * 4.0;
        baseY = -2.2 + Math.random() * 4.8;
      } else {
        // Right sky clouds
        baseX = 1.8 + Math.random() * 4.0;
        baseY = -2.2 + Math.random() * 4.8;
      }
      const baseZ = -2.5 + layer * 4.2;
      const opacity = band === 0 ? 0.26 + Math.random() * 0.14 : 0.20 + Math.random() * 0.14;
      const mat = createCloudMaterial(i * 1.37 + 0.5, opacity);
      const mesh = new THREE.Mesh(planeGeo, mat);

      const scaleW = 3.2 + Math.random() * 2.8;
      const scaleH = scaleW * (0.58 + Math.random() * 0.18);
      mesh.scale.set(scaleW, scaleH, 1);
      mesh.position.set(baseX, baseY, baseZ);

      scene.add(mesh);
      clouds.push({
        mesh,
        mat,
        baseX,
        baseY,
        baseZ,
        offsetX: 0,
        offsetY: 0,
        vx: 0,
        vy: 0,
        driftSpeed: (0.08 + Math.random() * 0.14) * (i % 2 === 0 ? 1 : -1),
        bobSpeed: 0.4 + Math.random() * 0.5,
        phase: Math.random() * Math.PI * 2,
        glow: 0,
      });
    }

    const pointer = {
      ndcX: 0,
      ndcY: 0,
      worldX: 0,
      worldY: 0,
      prevWorldX: 0,
      prevWorldY: 0,
      velX: 0,
      velY: 0,
      active: false,
    };

    const updatePointer = (clientX: number, clientY: number) => {
      const nx = (clientX / Math.max(window.innerWidth, 1)) * 2 - 1;
      const ny = -(clientY / Math.max(window.innerHeight, 1)) * 2 + 1;
      pointer.ndcX = nx;
      pointer.ndcY = ny;
      const aspect = window.innerWidth / Math.max(window.innerHeight, 1);
      const halfH = Math.tan((48 * Math.PI) / 360) * 7.5;
      const halfW = halfH * aspect;
      const wx = nx * halfW;
      const wy = ny * halfH;
      pointer.velX = wx - pointer.worldX;
      pointer.velY = wy - pointer.worldY;
      pointer.prevWorldX = pointer.worldX;
      pointer.prevWorldY = pointer.worldY;
      pointer.worldX = wx;
      pointer.worldY = wy;
      pointer.active = true;
    };

    const handleMouseMove = (e: MouseEvent) => updatePointer(e.clientX, e.clientY);
    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches[0]) updatePointer(e.touches[0].clientX, e.touches[0].clientY);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('touchmove', handleTouchMove, { passive: true });

    const handleResize = () => {
      const w = window.innerWidth;
      const h = Math.max(window.innerHeight, 1);
      renderer.setSize(w, h);
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.25));
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    handleResize();
    window.addEventListener('resize', handleResize);

    let animId = 0;
    let lastTime = performance.now();
    let elapsed = 0;

    const renderLoop = (now: number) => {
      if (document.hidden) {
        animId = 0;
        return;
      }
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      elapsed += dt;

      // Smooth 3D parallax camera drift with cursor
      camera.position.x += (pointer.ndcX * 0.55 - camera.position.x) * 0.05;
      camera.position.y += (pointer.ndcY * 0.32 - camera.position.y) * 0.05;
      camera.lookAt(0, 0, 0);

      for (let i = 0; i < clouds.length; i++) {
        const c = clouds[i];
        c.mat.uniforms.uTime.value = elapsed;

        // Continuous horizontal breeze + gentle vertical float
        c.baseX += c.driftSpeed * dt;
        if (c.baseX > 7.5) c.baseX = -7.5;
        if (c.baseX < -7.5) c.baseX = 7.5;

        const bobY = Math.sin(elapsed * c.bobSpeed + c.phase) * 0.18;
        const curX = c.baseX + c.offsetX;
        const curY = c.baseY + bobY + c.offsetY;

        // Interactive cloud parting & breeze push around cursor
        if (pointer.active) {
          const dx = curX - pointer.worldX;
          const dy = curY - pointer.worldY;
          const distSq = dx * dx + dy * dy;
          const radius = 2.6;
          if (distSq < radius * radius) {
            const dist = Math.sqrt(distSq) + 0.001;
            const falloff = 1.0 - dist / radius;
            const push = falloff * falloff * 5.2 * dt;
            c.vx += (dx / dist) * push + pointer.velX * falloff * 0.35;
            c.vy += (dy / dist) * push + pointer.velY * falloff * 0.35;
            c.glow = Math.min(1.0, c.glow + falloff * 4.0 * dt);
          }
        }

        // Spring-damper return to natural cloud path
        c.vx += -c.offsetX * 1.8 * dt;
        c.vy += -c.offsetY * 1.8 * dt;
        c.vx *= 0.92;
        c.vy *= 0.92;
        c.offsetX += c.vx;
        c.offsetY += c.vy;
        c.glow *= 0.94;

        c.mat.uniforms.uGlow.value = c.glow;
        c.mesh.position.set(c.baseX + c.offsetX, c.baseY + bobY + c.offsetY, c.baseZ);
      }

      pointer.velX *= 0.8;
      pointer.velY *= 0.8;

      renderer.render(scene, camera);
      animId = requestAnimationFrame(renderLoop);
    };

    const handleVisibility = () => {
      if (!document.hidden && animId === 0) {
        lastTime = performance.now();
        animId = requestAnimationFrame(renderLoop);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    if (!document.hidden) {
      animId = requestAnimationFrame(renderLoop);
    }

    return () => {
      cancelAnimationFrame(animId);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('resize', handleResize);
      planeGeo.dispose();
      clouds.forEach((c) => c.mat.dispose());
      renderer.dispose();
    };
  }, [disabledOnMobile]);

  if (disabledOnMobile) return null;

  return (
    <canvas
      ref={cloudCanvasRef}
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        zIndex: 4,
      }}
    />
  );
}

export default function LandingEnergyMorph({
  size = 250,
  aiState = 'idle',
  audioLevel = 0,
  audioLevelRef: externalAudioLevelRef,
  paused = false,
  onClick,
  interactivePlayful = false,
}: {
  size?: number;
  aiState?: 'idle' | 'listening' | 'thinking' | 'speaking';
  audioLevel?: number;
  audioLevelRef?: React.RefObject<number>;
  paused?: boolean;
  onClick?: () => void;
  interactivePlayful?: boolean;
}) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const aiStateRef = useRef(aiState);
  aiStateRef.current = aiState;
  const audioLevelRef = useRef(audioLevel);
  audioLevelRef.current = audioLevel;
  const externalLevelPropRef = useRef(externalAudioLevelRef);
  externalLevelPropRef.current = externalAudioLevelRef;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const interactivePlayfulRef = useRef(interactivePlayful);
  interactivePlayfulRef.current = interactivePlayful;
  const resumeLoopRef = useRef<(() => void) | null>(null);
  const [isGrabbing, setIsGrabbing] = useState(false);
  const [ripples, setRipples] = useState<Array<{ id: number; combo: number }>>([]);
  const playfulPhysicsRef = useRef({
    impulseEnergy: 0,
    scaleSpring: 0,
    scaleVel: 0,
    spinVelX: 0,
    spinVelY: 0,
    spinVelZ: 0,
    rotOffsetX: 0,
    rotOffsetY: 0,
    rotOffsetZ: 0,
    phaseJump: 0,
    comboCount: 0,
    lastClickAt: 0,
    isDragging: false,
    lastDragX: 0,
    lastDragY: 0,
    dragDistance: 0,
  });

  useEffect(() => {
    if (!interactivePlayful) return;

    const handleWindowMove = (e: PointerEvent) => {
      const p = playfulPhysicsRef.current;
      if (!p.isDragging) return;
      const dx = e.clientX - p.lastDragX;
      const dy = e.clientY - p.lastDragY;
      p.lastDragX = e.clientX;
      p.lastDragY = e.clientY;
      const dist = Math.hypot(dx, dy);
      p.dragDistance += dist;
      p.spinVelY = Math.max(-9, Math.min(9, p.spinVelY + dx * 0.05));
      p.spinVelX = Math.max(-9, Math.min(9, p.spinVelX + dy * 0.05));
      p.impulseEnergy = Math.min(1.45, p.impulseEnergy + dist * 0.011);
    };

    const handleWindowUp = () => {
      const p = playfulPhysicsRef.current;
      if (!p.isDragging) return;
      const wasTap = p.dragDistance < 10;
      p.isDragging = false;
      setIsGrabbing(false);

      if (wasTap) {
        const now = performance.now();
        p.comboCount = now - p.lastClickAt < 920 ? Math.min(6, p.comboCount + 1) : 1;
        p.lastClickAt = now;
        p.impulseEnergy = Math.min(1.75, p.impulseEnergy + 0.68 + p.comboCount * 0.14);
        p.scaleVel += 2.75 + p.comboCount * 0.35;
        p.spinVelY += (Math.random() > 0.5 ? 1 : -1) * (2.3 + p.comboCount * 0.45);
        p.spinVelX += (Math.random() - 0.5) * 2.4;
        p.spinVelZ += (Math.random() - 0.5) * 1.8;
        p.phaseJump += 0.58 + p.comboCount * 0.18;

        const rippleId = Date.now() + Math.random();
        const comboSnap = p.comboCount;
        setRipples((prev) => [...prev.slice(-3), { id: rippleId, combo: comboSnap }]);
        window.setTimeout(() => {
          setRipples((prev) => prev.filter((item) => item.id !== rippleId));
        }, 850);
      }
    };

    window.addEventListener('pointermove', handleWindowMove, { passive: true });
    window.addEventListener('pointerup', handleWindowUp);
    window.addEventListener('pointercancel', handleWindowUp);
    return () => {
      window.removeEventListener('pointermove', handleWindowMove);
      window.removeEventListener('pointerup', handleWindowUp);
      window.removeEventListener('pointercancel', handleWindowUp);
    };
  }, [interactivePlayful]);

  useEffect(() => {
    if (!paused) {
      resumeLoopRef.current?.();
    }
  }, [paused]);

  useEffect(() => {
    const lowPower = isLowPowerMobileDevice();
    if (rendererRef.current) {
      rendererRef.current.setSize(size, size);
      rendererRef.current.setPixelRatio(
        Math.min(window.devicePixelRatio || 1, lowPower ? 1.0 : 1.5)
      );
    }
    if (cameraRef.current) {
      cameraRef.current.position.set(0, 0, size <= 40 ? 3.85 : size <= 56 ? 3.35 : 4.65);
    }
  }, [size]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const lowPower = isLowPowerMobileDevice();
    const isCompactOrb = size <= 56;
    const minFrameMs = lowPower ? 33 : 0; // Cap mobile WebGL orb to 30fps

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 100);
    // Proportion compact inline composer orbs (<=40px) with clean breathing room
    camera.position.set(0, 0, size <= 40 ? 3.85 : isCompactOrb ? 3.35 : 4.65);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({
      antialias: !lowPower && !isCompactOrb,
      alpha: true,
      powerPreference: lowPower ? 'low-power' : 'default',
    });
    rendererRef.current = renderer;
    renderer.setSize(size, size);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, lowPower ? 1.0 : 1.5));
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    // Adaptive sphere tessellation (avoids burning 1,681 vertices inside a 32px button or on mobile)
    const segs = isCompactOrb ? 18 : lowPower ? 24 : 36;
    const geometry = new THREE.SphereGeometry(1.0, segs, segs);
    const posAttr = geometry.attributes.position as THREE.BufferAttribute;
    const vertexCount = posAttr.count;

    const basePositions = new Float32Array(posAttr.array.length);
    basePositions.set(posAttr.array as Float32Array);

    const uniforms = {
      uTime: { value: 0 },
      uEnergy: { value: 0.12 },
      uPointer: { value: new THREE.Vector2(0, 0) },
    };

    // Chromatic Dispersion Shader replicating Screencast From 2026-10-25 17-59-42.webm
    const material = new THREE.ShaderMaterial({
      uniforms,
      transparent: true,
      vertexShader: `
        varying vec3 vNormal;
        varying vec3 vViewPos;
        varying vec3 vLocalPos;

        void main() {
          vNormal = normalize(normalMatrix * normal);
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          vViewPos = -mvPosition.xyz;
          vLocalPos = position;
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform float uEnergy;
        uniform vec2 uPointer;

        varying vec3 vNormal;
        varying vec3 vViewPos;
        varying vec3 vLocalPos;

        void main() {
          vec3 N = normalize(vNormal);
          vec3 V = normalize(vViewPos);

          float ndotv = max(dot(N, V), 0.0);
          float fresnel = pow(1.0 - ndotv, 2.2);
          float outerRim = smoothstep(0.55, 0.96, 1.0 - ndotv);

          vec3 topLeftLight = normalize(vec3(-0.72 + uPointer.x * 0.2, 0.72 + uPointer.y * 0.2, 0.36));
          vec3 bottomRightLight = normalize(vec3(0.45, -0.78, 0.55));
          vec3 topGoldLight = normalize(vec3(-0.35, 0.85, 0.55));

          float tl = max(dot(N, topLeftLight), 0.0);
          float br = max(dot(N, bottomRightLight), 0.0);
          float tg = max(dot(N, topGoldLight), 0.0);

          float phase = mod(uTime * (0.45 + uEnergy * 0.25), 3.0);

          // Palette A: Electric Cobalt-Blue Core + Crimson Top-Left Rim + Ice White Bottom
          vec3 colA = vec3(0.22, 0.34, 0.98);
          colA = mix(colA, vec3(0.88, 0.94, 1.0), pow(br, 1.8) * 0.85);
          colA = mix(colA, vec3(0.06, 0.08, 0.28), outerRim * 0.85);
          colA += vec3(1.0, 0.18, 0.06) * pow(tl, 1.6) * fresnel * (2.4 + uEnergy * 0.8);
          colA += vec3(0.42, 0.56, 1.0) * fresnel * 0.55;

          // Palette B: Fiery Solar Orange-Red Core + Golden Top Ridge + Dark Crimson Edge
          vec3 colB = vec3(0.98, 0.22, 0.03);
          colB = mix(colB, vec3(1.0, 0.85, 0.25), pow(tg, 1.65) * 0.92);
          colB = mix(colB, vec3(0.18, 0.02, 0.04), outerRim * 0.75);
          colB += vec3(1.0, 0.58, 0.14) * fresnel * (1.35 + uEnergy * 0.7);

          // Palette C: Incandescent White-Yellow Core + Violet-Blue Inner Rim + Fiery Orange Halo
          vec3 colC = mix(vec3(1.0, 0.88, 0.22), vec3(1.0, 1.0, 0.98), pow(ndotv, 0.65));
          colC = mix(colC, vec3(0.42, 0.48, 1.0), smoothstep(0.45, 0.82, 1.0 - ndotv) * 0.85);
          colC = mix(colC, vec3(1.0, 0.28, 0.06), smoothstep(0.78, 0.98, 1.0 - ndotv));

          vec3 finalCol;
          if (phase < 1.0) {
            finalCol = mix(colA, colB, smoothstep(0.0, 1.0, phase));
          } else if (phase < 2.0) {
            finalCol = mix(colB, colC, smoothstep(1.0, 2.0, phase));
          } else {
            finalCol = mix(colC, colA, smoothstep(2.0, 3.0, phase));
          }

          gl_FragColor = vec4(finalCol, 0.98);
        }
      `,
    });

    const morphMesh = new THREE.Mesh(geometry, material);
    scene.add(morphMesh);

    let wasmExports: any = null;
    let cachedOutPosPtr = 0;
    let cachedWasmBuffer: ArrayBuffer | null = null;
    let cachedWasmOutPos: Float32Array | null = null;
    let isCancelled = false;

    fetch('/orb_physics.wasm?v=4')
      .then((res) => res.arrayBuffer())
      .then((bytes) => WebAssembly.instantiate(bytes, {}))
      .then((result) => {
        if (isCancelled) return;
        const exports = result.instance.exports as any;
        const basePtr = exports.get_base_pos_ptr();
        const wasmBase = new Float32Array(exports.memory.buffer, basePtr, vertexCount * 3);
        wasmBase.set(basePositions);
        exports.reset_state(vertexCount);
        cachedOutPosPtr = exports.get_out_pos_ptr();
        const wasmBuffer = exports.memory.buffer as ArrayBuffer;
        cachedWasmBuffer = wasmBuffer;
        cachedWasmOutPos = new Float32Array(wasmBuffer, cachedOutPosPtr, vertexCount * 3);
        wasmExports = exports;
      })
      .catch(() => {});

    const pointer = { x: 0, y: 0, targetX: 0, targetY: 0 };
    const trackMouse = !lowPower && !isCompactOrb;
    const onMove = (e: MouseEvent) => {
      if (pausedRef.current || document.hidden) return;
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      const ny = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
      pointer.targetX = Math.max(-1, Math.min(1, nx));
      pointer.targetY = Math.max(-1, Math.min(1, ny));
    };
    if (trackMouse) {
      window.addEventListener('mousemove', onMove, { passive: true });
    }

    let animId = 0;
    let lastTime = performance.now();
    let elapsed = 0;
    let smoothedAudio = 0;

    const animate = (now: number) => {
      if (isCancelled || pausedRef.current || document.hidden) {
        animId = 0;
        return;
      }
      if (minFrameMs > 0 && now - lastTime < minFrameMs) {
        animId = requestAnimationFrame(animate);
        return;
      }
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      elapsed += dt;

      pointer.x += (pointer.targetX - pointer.x) * 0.08;
      pointer.y += (pointer.targetY - pointer.y) * 0.08;

      const liveAudioVal =
        externalLevelPropRef.current && typeof externalLevelPropRef.current.current === 'number'
          ? externalLevelPropRef.current.current
          : audioLevelRef.current;
      const rawAudio = Math.max(0, Math.min(1, Number(liveAudioVal) || 0));
      smoothedAudio += (rawAudio - smoothedAudio) * (rawAudio > smoothedAudio ? 0.34 : 0.14);

      const state = aiStateRef.current;
      let mode = 0;
      let energy = 0.12;
      if (state === 'listening') {
        // Stay calm while quietly listening; surge interactively the instant you speak (`smoothedAudio`)
        const speakingIntoMic = smoothedAudio > 0.025;
        mode = speakingIntoMic ? 1 : 0;
        energy = speakingIntoMic
          ? 0.42 + smoothedAudio * 1.15 + Math.sin(elapsed * 7.5) * 0.16
          : 0.16 + Math.sin(elapsed * 2.8) * 0.05;
      } else if (state === 'thinking') {
        mode = 2;
        energy = 0.58 + Math.sin(elapsed * 9.5) * 0.24;
      } else if (state === 'speaking') {
        mode = 3;
        energy =
          0.66 +
          smoothedAudio * 0.95 +
          Math.sin(elapsed * 8.0) * 0.24 +
          Math.sin(elapsed * 14.0) * 0.15;
      } else {
        mode = 0;
        energy = 0.12 + Math.sin(elapsed * 2.2) * 0.04;
      }

      const p = playfulPhysicsRef.current;
      if (interactivePlayfulRef.current) {
        p.scaleVel += (-p.scaleSpring * 44.0 - p.scaleVel * 6.8) * dt;
        p.scaleSpring += p.scaleVel * dt;
        p.impulseEnergy *= Math.pow(0.18, dt);
        p.rotOffsetX += p.spinVelX * dt;
        p.rotOffsetY += p.spinVelY * dt;
        p.rotOffsetZ += p.spinVelZ * dt;
        p.spinVelX *= Math.pow(0.14, dt);
        p.spinVelY *= Math.pow(0.14, dt);
        p.spinVelZ *= Math.pow(0.14, dt);

        if (state === 'idle' && p.impulseEnergy > 0.04) {
          energy = Math.min(1.85, energy + p.impulseEnergy);
          mode = p.impulseEnergy > 0.55 ? 3 : p.impulseEnergy > 0.2 ? 1 : mode;
        }
      }

      if (wasmExports && wasmExports.step_orb_physics) {
        wasmExports.step_orb_physics(
          vertexCount,
          elapsed + p.phaseJump * 0.4,
          dt,
          energy,
          mode,
          pointer.x,
          pointer.y
        );

        const buf = wasmExports.memory.buffer;
        if (!cachedWasmOutPos || cachedWasmBuffer !== buf) {
          cachedWasmBuffer = buf;
          cachedWasmOutPos = new Float32Array(buf, cachedOutPosPtr, vertexCount * 3);
        }

        (posAttr.array as Float32Array).set(cachedWasmOutPos);
        posAttr.needsUpdate = true;
        if (!isCompactOrb) {
          geometry.computeVertexNormals();
        }
      }

      const activeBoost =
        state === 'speaking' || state === 'thinking'
          ? 0.08 + smoothedAudio * 0.12
          : smoothedAudio * 0.15;
      const baseScale = 1 + activeBoost;
      if (interactivePlayfulRef.current && Math.abs(p.scaleSpring) > 0.001) {
        morphMesh.scale.set(
          baseScale + p.scaleSpring * 0.14,
          baseScale - p.scaleSpring * 0.09,
          baseScale + p.scaleSpring * 0.12
        );
      } else {
        morphMesh.scale.setScalar(baseScale);
      }
      morphMesh.rotation.z =
        Math.sin(elapsed * (0.35 + smoothedAudio * 1.1)) * 0.14 + p.rotOffsetZ;
      morphMesh.rotation.y =
        pointer.x * 0.28 +
        Math.sin(elapsed * (0.5 + smoothedAudio * 1.3)) * (0.14 + activeBoost) +
        p.rotOffsetY;
      morphMesh.rotation.x =
        -pointer.y * 0.24 +
        Math.cos(elapsed * (0.4 + smoothedAudio * 1.1)) * (0.1 + activeBoost * 0.8) +
        p.rotOffsetX;

      uniforms.uTime.value = elapsed + p.phaseJump;
      uniforms.uEnergy.value = energy;
      uniforms.uPointer.value.set(pointer.x, pointer.y);

      renderer.render(scene, camera);
      animId = requestAnimationFrame(animate);
    };

    const startIfActive = () => {
      if (!isCancelled && !pausedRef.current && !document.hidden && animId === 0) {
        lastTime = performance.now();
        animId = requestAnimationFrame(animate);
      }
    };
    resumeLoopRef.current = startIfActive;

    const handleVisibility = () => {
      if (!document.hidden) startIfActive();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    startIfActive();

    return () => {
      isCancelled = true;
      resumeLoopRef.current = null;
      rendererRef.current = null;
      cancelAnimationFrame(animId);
      document.removeEventListener('visibilitychange', handleVisibility);
      if (trackMouse) {
        window.removeEventListener('mousemove', onMove);
      }
      geometry.dispose();
      material.dispose();
      renderer.dispose();
    };
    // Keep WebGL context and WASM instance alive across resize/state updates
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handlePlayfulPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!interactivePlayful) return;
    const p = playfulPhysicsRef.current;
    p.isDragging = true;
    p.lastDragX = e.clientX;
    p.lastDragY = e.clientY;
    p.dragDistance = 0;
    p.scaleVel -= 0.95;
    setIsGrabbing(true);
  };

  return (
    <div
      onClick={onClick}
      onPointerDown={interactivePlayful ? handlePlayfulPointerDown : undefined}
      style={{
        position: 'relative',
        width: size,
        height: size,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        cursor: onClick
          ? 'pointer'
          : interactivePlayful
            ? isGrabbing
              ? 'grabbing'
              : 'grab'
            : 'default',
        touchAction: interactivePlayful ? 'none' : undefined,
        userSelect: 'none',
      }}
      title={onClick ? 'Click to Start Transacting' : undefined}
    >
      {interactivePlayful && (
        <style>{`
          @keyframes iwalletOrbShockwave {
            0% {
              transform: scale(0.58);
              opacity: 0.72;
            }
            100% {
              transform: scale(1.42);
              opacity: 0;
            }
          }
        `}</style>
      )}
      {/* Chromatic Indigo & Fiery Crimson-Orange Outer Aura without expensive CSS blur pass */}
      <div
        style={{
          position: 'absolute',
          inset: '-8%',
          borderRadius: '50%',
          background:
            'radial-gradient(circle, rgba(94, 114, 255, 0.38) 0%, rgba(255, 72, 24, 0.28) 42%, rgba(255, 72, 24, 0.08) 62%, transparent 74%)',
          pointerEvents: 'none',
        }}
      />
      {ripples.map((ripple) => (
        <div
          key={ripple.id}
          style={{
            position: 'absolute',
            inset: '6%',
            borderRadius: '50%',
            border:
              ripple.combo >= 3
                ? '1.5px solid rgba(253, 186, 116, 0.78)'
                : '1.5px solid rgba(147, 197, 253, 0.68)',
            boxShadow:
              ripple.combo >= 3
                ? '0 0 28px rgba(251, 146, 60, 0.45)'
                : '0 0 24px rgba(99, 102, 241, 0.38)',
            animation: 'iwalletOrbShockwave 0.82s cubic-bezier(0.16, 1, 0.3, 1) forwards',
            pointerEvents: 'none',
            zIndex: 1,
          }}
        />
      ))}
      <div ref={mountRef} style={{ width: size, height: size, position: 'relative', zIndex: 2 }} />
    </div>
  );
}
