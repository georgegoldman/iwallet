'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import IWalletLogo from '../components/IWalletLogo';
import { getStoredGoogleSession } from '../lib/googleAuth';
import LiquidCurveNav from './LiquidCurveNav';
import ParticleBridgeHero, { type ParticleBridgeHeroHandle } from './ParticleBridgeHero';

interface MatrixColumn {
  heading: string;
  links: Array<{ label: string; href: string }>;
}

interface DocMotionStageProps {
  matrixColumns: MatrixColumn[];
  isHome?: boolean;
  children: React.ReactNode;
}

export default function DocMotionStage({ matrixColumns, isHome = false, children }: DocMotionStageProps) {
  const heroRef = useRef<ParticleBridgeHeroHandle | null>(null);
  const coalesceRef = useRef<number>(0);
  const wasmReadyRef = useRef<boolean>(false);

  const [progress, setProgress] = useState(0);
  const [counterDismissed, setCounterDismissed] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [preloaderMounted, setPreloaderMounted] = useState(true);
  const [cycleId, setCycleId] = useState(0);
  const [isAuthenticated, setIsAuthenticated] = useState(false);

  useEffect(() => {
    const syncAuth = () => {
      setIsAuthenticated(Boolean(getStoredGoogleSession()));
    };
    syncAuth();
    window.addEventListener('iwallet-session-changed', syncAuth);
    window.addEventListener('storage', syncAuth);
    return () => {
      window.removeEventListener('iwallet-session-changed', syncAuth);
      window.removeEventListener('storage', syncAuth);
    };
  }, []);

  const handleWasmReady = useCallback(() => {
    wasmReadyRef.current = true;
  }, []);

  const replayIntro = useCallback(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      heroRef.current?.triggerPulse(-0.035, 0.595);
      return;
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
    coalesceRef.current = 0;
    setProgress(0);
    setCounterDismissed(false);
    setRevealed(false);
    setPreloaderMounted(true);
    heroRef.current?.restartScatter();
    setCycleId((c) => c + 1);
  }, []);

  useEffect(() => {
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (reduceMotion) {
      coalesceRef.current = 1;
      setProgress(100);
      setCounterDismissed(true);
      setRevealed(true);
      setPreloaderMounted(false);
      return;
    }

    let cancelled = false;
    const steps: Array<{ target: number; delayMs: number }> = [
      { target: 20, delayMs: 70 },
      { target: 44, delayMs: 130 },
      { target: 70, delayMs: 150 },
      { target: 90, delayMs: 150 },
      { target: 100, delayMs: 160 },
    ];

    let stepIdx = 0;
    let wasmHoldTicks = 0;
    let timerId: number | null = null;
    let rafCoalesceId = 0;
    let currentTargetProgress = 0;

    const tickCoalesce = () => {
      if (cancelled) return;
      const desired = currentTargetProgress / 100;
      const diff = desired - coalesceRef.current;
      coalesceRef.current += diff >= 0 ? Math.min(diff, Math.max(diff * 0.24, 0.03)) : diff * 0.24;
      if (Math.abs(desired - coalesceRef.current) < 0.004) {
        coalesceRef.current = desired;
      }
      if (!cancelled) {
        rafCoalesceId = window.requestAnimationFrame(tickCoalesce);
      }
    };
    rafCoalesceId = window.requestAnimationFrame(tickCoalesce);

    const runStep = () => {
      if (cancelled) return;
      if (stepIdx >= steps.length) return;
      const next = steps[stepIdx];
      // Hold at 86 until WASM buffer is instantiated (capped cleanly at ~1.5s)
      if (next.target === 100 && !wasmReadyRef.current && stepIdx > 0 && wasmHoldTicks < 25) {
        wasmHoldTicks += 1;
        timerId = window.setTimeout(runStep, 60);
        return;
      }

      currentTargetProgress = next.target;
      setProgress(next.target);
      stepIdx += 1;

      if (next.target >= 100) {
        coalesceRef.current = 1;
        window.setTimeout(() => {
          if (cancelled) return;
          setCounterDismissed(true);
          setRevealed(true);
        }, 110);
        window.setTimeout(() => {
          if (!cancelled) setPreloaderMounted(false);
        }, 680);
        return;
      }

      timerId = window.setTimeout(runStep, next.delayMs);
    };

    timerId = window.setTimeout(runStep, 60);

    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
      if (rafCoalesceId) window.cancelAnimationFrame(rafCoalesceId);
    };
  }, [cycleId]);

  const revealStyle: React.CSSProperties = {
    opacity: revealed ? 1 : 0,
    filter: revealed ? 'blur(0px)' : 'blur(10px)',
    transform: revealed ? 'translateY(0px) scale(1)' : 'translateY(10px) scale(1.015)',
    transition:
      'opacity 0.85s cubic-bezier(0.2, 0.6, 0.15, 1), filter 0.85s cubic-bezier(0.2, 0.6, 0.15, 1), transform 0.85s cubic-bezier(0.2, 0.6, 0.15, 1)',
  };

  return (
    <>
      {/* vovavindar.com signature top-edge travelling progress indicator */}
      {preloaderMounted && (
        <div
          className="doc-preloader"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress}
          aria-label="Loading iWallet interactive scene"
        >
          <div
            className="doc-preloader-track"
            style={{
              opacity: counterDismissed ? 0 : 1,
              filter: counterDismissed ? 'blur(8px)' : 'blur(0px)',
              transform: counterDismissed ? 'translateY(-26px)' : 'translateY(0px)',
              transition:
                'opacity 0.52s cubic-bezier(0.2, 0.6, 0.15, 1), filter 0.52s cubic-bezier(0.2, 0.6, 0.15, 1), transform 0.52s cubic-bezier(0.2, 0.6, 0.15, 1)',
            }}
          >
            <div className="doc-preloader-runner">
              <p
                className="doc-preloader-digits"
                aria-hidden="true"
                style={{
                  marginLeft: `calc(${progress}% - 3ch)`,
                  opacity: progress > 0 ? 0.96 : 0.7,
                }}
              >
                {progress}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Iconic Right-Edge Liquid Curve Nav (Desktop) / Top-Right Clean Full-Screen Nav (Mobile) */}
      {!isAuthenticated && <LiquidCurveNav />}

      {/* Minimal Header */}
      <header className="doc-topbar" style={{ opacity: revealed ? 1 : 0.35, transition: 'opacity 0.7s ease' }}>
        <Link href="/" className="doc-brand">
          <IWalletLogo variant="mark" size={14} />
          <span>iWallet</span>
        </Link>
        {isAuthenticated && !isHome ? (
          <Link href="/" className="doc-back-link">
            ← Back to Studio
          </Link>
        ) : null}
      </header>

      {/* Three.js + Rust WASM 3D Particle Physics Canvas */}
      <ParticleBridgeHero
        ref={heroRef}
        coalesceRef={coalesceRef}
        startScattered
        onWasmReady={handleWasmReady}
      />

      {/* Editorial Split Headline + 4-Column Index Matrix */}
      <div className="doc-container" style={revealStyle}>
        <div className="doc-hero-split">
          <h1 className="doc-hero-headline">
            One <strong>intelligent wallet</strong>
            <br />
            for transfers, trading,
            <br />
            and autonomous finance
          </h1>
          <Link href={isAuthenticated ? '/' : '/login'} className="doc-primary-cta">
            Open iWallet Studio
          </Link>
        </div>

        <nav className="doc-matrix" aria-label="Documentation Index">
          {matrixColumns.map((col) => (
            <div key={col.heading}>
              <h2 className="doc-matrix-heading">{col.heading}</h2>
              <ul className="doc-matrix-list">
                {col.links.map((item) => (
                  <li key={`${col.heading}-${item.label}`}>
                    <a href={item.href} className="doc-matrix-link">
                      {item.label}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>

        <div className="doc-hairline-footer">
          <span>iWallet Intelligent Wallet · Sui Testnet</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 18 }}>
            <button
              type="button"
              onClick={replayIntro}
              style={{
                background: 'none',
                border: 'none',
                padding: 0,
                font: 'inherit',
                letterSpacing: 'inherit',
                textTransform: 'inherit',
                color: '#7c7c7c',
                cursor: 'pointer',
              }}
            >
              Replay motion ↻
            </button>
            <a href="#voice-chat">Explore capabilities ↓</a>
          </div>
        </div>
      </div>

      {/* Server-rendered manual sections below */}
      <div
        style={{
          opacity: revealed ? 1 : 0,
          transition: 'opacity 0.9s cubic-bezier(0.2, 0.6, 0.15, 1) 0.12s',
        }}
      >
        {children}
      </div>
    </>
  );
}
