'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import LandingEnergyMorph, { VolumetricSmokeBackdrop } from './components/LandingEnergyMorph';
import TransactStudioClientLoader from './components/TransactStudioClientLoader';
import { getStoredGoogleSession } from './lib/googleAuth';

export default function RootPage() {
  const [isMobile, setIsMobile] = useState(false);
  const [authState, setAuthState] = useState<'checking' | 'authenticated' | 'unauthenticated'>(
    'checking'
  );

  useEffect(() => {
    const checkViewport = () => {
      setIsMobile(window.innerWidth <= 640);
    };
    checkViewport();
    window.addEventListener('resize', checkViewport);
    return () => window.removeEventListener('resize', checkViewport);
  }, []);

  useEffect(() => {
    const syncAuth = () => {
      const hasHashToken =
        typeof window !== 'undefined' && window.location.hash.includes('id_token=');
      const stored = getStoredGoogleSession();
      setAuthState(stored || hasHashToken ? 'authenticated' : 'unauthenticated');
    };

    syncAuth();

    window.addEventListener('iwallet-session-changed', syncAuth);
    window.addEventListener('storage', syncAuth);
    return () => {
      window.removeEventListener('iwallet-session-changed', syncAuth);
      window.removeEventListener('storage', syncAuth);
    };
  }, []);

  // Prevent landing-page flash while hydrating localStorage auth state
  if (authState === 'checking') {
    return (
      <div
        style={{
          minHeight: '100dvh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#080503',
        }}
      >
        <style>{`
          @keyframes iwalletSpinOuter {
            0% { transform: rotate(0deg); }
            100% { transform: rotate(360deg); }
          }
        `}</style>
        <div
          style={{
            width: 44,
            height: 44,
            borderRadius: '50%',
            border: '2.5px solid rgba(255, 148, 41, 0.18)',
            borderTopColor: '#ff9429',
            animation: 'iwalletSpinOuter 0.9s linear infinite',
          }}
        />
      </div>
    );
  }

  // Authenticated users render the Studio directly at `/` (never `/transact` or unauthenticated page)
  if (authState === 'authenticated') {
    return <TransactStudioClientLoader initialView="hub" />;
  }

  return (
    <div
      style={{
        minHeight: '100dvh',
        height: '100dvh',
        width: '100%',
        position: 'relative',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        color: '#ffffff',
        backgroundColor: '#9e2a00',
        userSelect: 'none',
      }}
    >
      {/* LAYER 1: Seamless Widescreen Ambient Studio Color Extension */}
      <div
        style={{
          position: 'absolute',
          inset: '-10%',
          backgroundImage: `url('/no-pressure-bg.jpg')`,
          backgroundSize: 'cover',
          backgroundPosition: 'center center',
          filter: 'blur(52px) saturate(1.18) brightness(0.92)',
          transform: 'scale(1.08)',
          pointerEvents: 'none',
          zIndex: 0,
        }}
      />

      {/* Warm Studio Vignette to unify widescreen edges */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background:
            'radial-gradient(circle at 50% 42%, rgba(218, 68, 4, 0.08) 0%, rgba(138, 32, 2, 0.35) 58%, rgba(28, 6, 1, 0.72) 100%)',
          pointerEvents: 'none',
          zIndex: 1,
        }}
      />

      {/* LAYER 2: Full-Height Uncropped Portrait Silhouette */}
      <div
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          left: '50%',
          transform: 'translateX(-50%)',
          height: '100vh',
          width: 'min(100vw, 82vh)',
          backgroundImage: `url('/no-pressure-bg.jpg')`,
          backgroundSize: 'cover',
          backgroundPosition: 'center top',
          backgroundRepeat: 'no-repeat',
          maskImage:
            'linear-gradient(90deg, transparent 0%, rgba(0,0,0,0.65) 8%, #000000 20%, #000000 80%, rgba(0,0,0,0.65) 92%, transparent 100%)',
          WebkitMaskImage:
            'linear-gradient(90deg, transparent 0%, rgba(0,0,0,0.65) 8%, #000000 20%, #000000 80%, rgba(0,0,0,0.65) 92%, transparent 100%)',
          pointerEvents: 'none',
          zIndex: 2,
        }}
      />

      {/* Subtle Bottom Shadow Gradient for Crisp Typography & 3D Contrast */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background:
            'linear-gradient(180deg, rgba(24, 5, 0, 0.12) 0%, rgba(24, 5, 0, 0.04) 38%, rgba(20, 4, 0, 0.42) 74%, rgba(14, 3, 0, 0.68) 100%)',
          pointerEvents: 'none',
          zIndex: 3,
        }}
      />

      {/* LAYER 3: Real-time WebGL Volumetric Swirling Smoke Environment */}
      <VolumetricSmokeBackdrop />

      {/* LAYER 4: Balanced Desktop & Mobile Header */}
      <header
        className="luma-header"
        style={{
          width: '100%',
          maxWidth: 1240,
          margin: '0 auto',
          padding: '24px 36px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          boxSizing: 'border-box',
          position: 'relative',
          zIndex: 20,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            cursor: 'default',
            background: 'rgba(255, 255, 255, 0.13)',
            border: '1px solid rgba(255, 255, 255, 0.28)',
            padding: '8px 16px',
            borderRadius: 999,
            backdropFilter: 'blur(18px)',
            WebkitBackdropFilter: 'blur(18px)',
            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.18)',
          }}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ color: '#fff7ed' }}
          >
            <path d="M12 2L2 7l10 5 10-5-10-5z" />
            <path d="M2 17l10 5 10-5" />
            <path d="M2 12l10 5 10-5" />
          </svg>
          <span style={{ fontWeight: 600, fontSize: 15, letterSpacing: '-0.02em', color: '#fff7ed' }}>
            iWallet
          </span>
        </div>

        <div
          className="luma-header-actions"
          style={{ display: 'flex', alignItems: 'center', gap: isMobile ? 8 : 10 }}
        >
          <Link
            href="/doc"
            className="luma-docs-pill"
            style={{
              background: 'rgba(15, 23, 42, 0.24)',
              border: '1px solid rgba(255, 255, 255, 0.22)',
              color: '#fff7ed',
              padding: isMobile ? '9px 13px' : '10px 16px',
              borderRadius: 999,
              fontSize: 13,
              fontWeight: 500,
              textDecoration: 'none',
              backdropFilter: 'blur(18px)',
              WebkitBackdropFilter: 'blur(18px)',
              transition: 'border-color 0.16s ease, background 0.16s ease',
            }}
          >
            Docs
          </Link>
          <Link
            href="/login"
            style={{
              background: 'rgba(255, 255, 255, 0.12)',
              border: '1px solid rgba(255, 255, 255, 0.28)',
              color: '#fff7ed',
              padding: isMobile ? '8px 13px' : '10px 18px',
              borderRadius: 999,
              fontSize: isMobile ? 12 : 13,
              fontWeight: 500,
              textDecoration: 'none',
              whiteSpace: 'nowrap',
              backdropFilter: 'blur(18px)',
              WebkitBackdropFilter: 'blur(18px)',
              boxShadow: '0 8px 20px rgba(0, 0, 0, 0.18)',
              transition: 'background 0.16s ease, border-color 0.16s ease',
            }}
          >
            Log in
          </Link>
          <Link
            href="/signup"
            className="luma-start-btn"
            style={{
              background: 'rgba(255, 247, 237, 0.94)',
              border: '1px solid rgba(255, 255, 255, 0.85)',
              color: '#1c0902',
              padding: isMobile ? '8px 14px' : '10px 20px',
              borderRadius: 999,
              fontSize: isMobile ? 12 : 13,
              fontWeight: 600,
              textDecoration: 'none',
              whiteSpace: 'nowrap',
              boxShadow: '0 8px 24px rgba(0, 0, 0, 0.28)',
              transition: 'transform 0.15s ease, box-shadow 0.15s ease',
            }}
          >
            Sign up
          </Link>
        </div>
      </header>

      {/* LAYER 5: Editorial Composition Positioned Over the Lower Portrait Silhouette */}
      <main
        className="luma-landing-main"
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'flex-end',
          alignItems: 'center',
          width: '100%',
          maxWidth: 500,
          margin: '0 auto',
          padding: '0 28px 34px',
          boxSizing: 'border-box',
          position: 'relative',
          zIndex: 10,
        }}
      >
        <div style={{ width: '100%', textAlign: 'left' }}>
          <h1
            style={{
              margin: 0,
              fontSize: 'clamp(25px, 6vw, 40px)',
              fontWeight: 400,
              letterSpacing: '-0.025em',
              lineHeight: 1.15,
              color: '#ffffff',
              textShadow: '0 4px 28px rgba(25, 4, 0, 0.55)',
            }}
          >
            Take a deep breath... let the agent handle the transaction
          </h1>

          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              marginTop: 12,
            }}
          >
            <LandingEnergyMorph size={isMobile ? 185 : 230} interactivePlayful />
          </div>
        </div>
      </main>
    </div>
  );
}
