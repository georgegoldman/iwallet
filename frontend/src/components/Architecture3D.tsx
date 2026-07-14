"use client";

import React, { useRef, useMemo } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { OrbitControls, Float, QuadraticBezierLine, Sphere, Html } from "@react-three/drei";
import * as THREE from "three";

// Custom animated particle moving along a quadratic bezier curve
function AnimatedParticle({ start, end, mid, color = "#E4FF33", speed = 0.5, delay = 0 }: { start: [number,number,number]; end: [number,number,number]; mid: [number,number,number]; color?: string; speed?: number; delay?: number }) {
  const ref = useRef<THREE.Mesh>(null);
  
  const curve = useMemo(() => {
    return new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(...start),
      new THREE.Vector3(...mid),
      new THREE.Vector3(...end)
    );
  }, [start, mid, end]);

  useFrame((state) => {
    if (!ref.current) return;
    const t = ((state.clock.elapsedTime * speed) + delay) % 1;
    const position = curve.getPoint(t);
    ref.current.position.copy(position);
  });

  return (
    <mesh ref={ref}>
      <sphereGeometry args={[0.08, 16, 16]} />
      <meshBasicMaterial color={color} toneMapped={false} />
    </mesh>
  );
}

// 3D Node Component
function FlowNode({ position, title, subtitle, color = "#222222", glow = false }: { position: [number,number,number]; title: string; subtitle?: string; color?: string; glow?: boolean }) {
  return (
    <Float floatIntensity={2} speed={2}>
      <group position={position}>
        {/* Core node object */}
        <mesh>
          <boxGeometry args={[1.8, 1.2, 0.4]} />
          <meshStandardMaterial color={color} roughness={0.1} metalness={0.8} />
        </mesh>
        
        {/* Optional Glow */}
        {glow && (
          <mesh position={[0, 0, -0.2]}>
            <planeGeometry args={[3, 2]} />
            <meshBasicMaterial color="#E4FF33" transparent opacity={0.15} />
          </mesh>
        )}

        {/* HTML Label overlay mapped to 3D */}
        <Html transform center distanceFactor={10} position={[0, 0, 0.25]}>
          <div className="flex flex-col items-center justify-center pointer-events-none select-none text-center">
            <div className="text-white font-bold text-[14px] px-2 py-1 bg-black/50 rounded-md backdrop-blur-md border border-white/10">
              {title}
            </div>
            {subtitle && (
              <div className="text-gray-300 text-[8px] mt-1 whitespace-nowrap bg-black/80 px-2 py-0.5 rounded-full">
                {subtitle}
              </div>
            )}
          </div>
        </Html>
      </group>
    </Float>
  );
}

function Connection({ start, end, mid, color = "rgba(255,255,255,0.2)" }: { start: [number,number,number]; end: [number,number,number]; mid: [number,number,number]; color?: string }) {
  return (
    <QuadraticBezierLine
      start={start}
      end={end}
      mid={mid}
      color={color}
      lineWidth={1.5}
      dashed={false}
    />
  );
}

function Scene() {
  // Define Node Positions [x, y, z]
  const nodes: Record<string, [number, number, number]> = {
    wallet: [-5, 3, 0],
    coins: [0, 4.5, 0],
    secret: [3, 4, 0],
    agent: [5, 1, 0],
    browser: [0, 1.5, 0],
    zkBox: [0, -2, 0], // combined ZK Prover & Policy
    backend: [4, -4, 0],
    contract: [-5, -1.5, 0],
  };

  // Define lines and particle paths
  const paths: { start: [number, number, number], mid: [number, number, number], end: [number, number, number], color: string }[] = [
    { start: nodes.wallet, mid: [-2.5, 4.5, 0], end: nodes.coins, color: "#E4FF33" },
    { start: nodes.coins, mid: [2, 4.5, 0], end: nodes.agent, color: "#aaa" }, // abstracting slightly to match flow
    { start: nodes.secret, mid: [1.5, 2.5, 0], end: nodes.browser, color: "#ff4444" },
    { start: nodes.agent, mid: [2.5, 1.5, 0], end: nodes.browser, color: "#4488ff" },
    { start: nodes.browser, mid: [0, 0, 0], end: nodes.zkBox, color: "#fff" },
    { start: nodes.backend, mid: [0, -4, 0], end: nodes.zkBox, color: "#aaa" },
    { start: nodes.zkBox, mid: [-5, -2, 0], end: nodes.contract, color: "#E4FF33" },
    { start: nodes.contract, mid: [-5, 1, 0], end: nodes.wallet, color: "#44ff44" },
  ];

  return (
    <>
      <ambientLight intensity={0.5} />
      <pointLight position={[10, 10, 10]} intensity={1} color="#E4FF33" />
      <pointLight position={[-10, -10, -10]} intensity={0.5} color="#4488ff" />
      
      {/* Nodes */}
      <FlowNode position={nodes.wallet} title="User Wallet" subtitle="Funds Agent" color="#111" />
      <FlowNode position={nodes.coins} title="Liquidity" subtitle="" color="#E4FF33" glow />
      <FlowNode position={nodes.secret} title="Secret Key" subtitle="Local Only" color="#881111" />
      <FlowNode position={nodes.agent} title="iWallet Agent" subtitle="3x Redundancy" color="#113355" />
      <FlowNode position={nodes.browser} title="Browser" subtitle="Agent Execution" color="#222" />
      <FlowNode position={nodes.zkBox} title="ZK Prover & Policy" subtitle="Validates Action" color="#111" glow />
      <FlowNode position={nodes.backend} title="Backend" subtitle="Adds Policy" color="#222" />
      <FlowNode position={nodes.contract} title="Sui Contract" subtitle="Approves Funds" color="#114411" />

      {/* Connections & Particles */}
      {paths.map((p, i) => (
        <group key={i}>
          <Connection start={p.start} mid={p.mid} end={p.end} color="rgba(255,255,255,0.15)" />
          {/* Send multiple particles along each path */}
          <AnimatedParticle start={p.start} mid={p.mid} end={p.end} color={p.color} speed={0.4} delay={0} />
          <AnimatedParticle start={p.start} mid={p.mid} end={p.end} color={p.color} speed={0.4} delay={0.5} />
        </group>
      ))}

      {/* Camera Controls */}
      <OrbitControls 
        enableZoom={false} 
        enablePan={false}
        autoRotate 
        autoRotateSpeed={0.5} 
        maxPolarAngle={Math.PI / 1.8}
        minPolarAngle={Math.PI / 2.2}
        maxAzimuthAngle={Math.PI / 6}
        minAzimuthAngle={-Math.PI / 6}
      />
    </>
  );
}

export default function Architecture3D() {
  return (
    <div className="w-full h-[600px] md:h-[800px] relative rounded-[32px] overflow-hidden border border-white/10 bg-[#0A0A0A] shadow-[0_0_100px_rgba(228,255,51,0.05)]">
      <Canvas camera={{ position: [0, 0, 12], fov: 45 }}>
        <Scene />
      </Canvas>
      
      {/* Overlay to tell users they can interact */}
      <div className="absolute bottom-6 left-1/2 -translate-x-1/2 text-gray-500 text-sm tracking-widest uppercase pointer-events-none flex items-center gap-2">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M5 15l7-7 7 7"/>
        </svg>
        Drag to Interact
      </div>
    </div>
  );
}
