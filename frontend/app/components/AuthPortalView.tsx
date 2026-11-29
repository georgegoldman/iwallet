'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { VolumetricSmokeBackdrop } from './LandingEnergyMorph';
import IWalletLogo from './IWalletLogo';
import {
  getStoredGoogleSession,
  startGoogleOAuthRedirect,
  type AuthFlowIntent,
} from '../lib/googleAuth';

export default function AuthPortalView({ mode }: { mode: AuthFlowIntent }) {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [isMobile, setIsMobile] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 768 : false
  );

  useEffect(() => {
    const syncViewport = () => setIsMobile(window.innerWidth <= 768);
    syncViewport();
    window.addEventListener('resize', syncViewport);
    return () => window.removeEventListener('resize', syncViewport);
  }, []);

  useEffect(() => {
    const existing = getStoredGoogleSession();
    if (existing) {
      router.replace('/');
      return;
    }
    setCheckingAuth(false);
  }, [router]);

  const handleGoogleAuth = async () => {
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await startGoogleOAuthRedirect(mode);
    } catch (err) {
      setSubmitting(false);
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  if (checkingAuth) {
    return (
      <div
        style={{
          minHeight: '100dvh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#080503',
        }}
      />
    );
  }

  const isSignup = mode === 'signup';

  return (
    <div
      style={{
        minHeight: '100dvh',
        width: '100%',
        position: 'relative',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        color: '#fff7ed',
        backgroundColor: '#160601',
      }}
    >
      {/* Ambient Warm Studio Backdrop (zero blur/WebGL tax on mobile) */}
      <div
        style={
          isMobile
            ? {
                position: 'absolute',
                inset: 0,
                background:
                  'radial-gradient(ellipse 85% 60% at 50% 24%, rgba(214, 78, 16, 0.34) 0%, rgba(44, 14, 4, 0.9) 55%, #0c0402 100%)',
                pointerEvents: 'none',
                zIndex: 0,
              }
            : {
                position: 'absolute',
                inset: '-10%',
                backgroundImage: `url('/no-pressure-bg.jpg')`,
                backgroundSize: 'cover',
                backgroundPosition: 'center center',
                filter: 'blur(54px) saturate(1.15) brightness(0.68)',
                transform: 'scale(1.08)',
                pointerEvents: 'none',
                zIndex: 0,
              }
        }
      />
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background:
            'radial-gradient(circle at 50% 36%, rgba(255, 115, 24, 0.16) 0%, rgba(20, 6, 2, 0.78) 62%, rgba(8, 3, 1, 0.94) 100%)',
          pointerEvents: 'none',
          zIndex: 1,
        }}
      />
      {!isMobile && <VolumetricSmokeBackdrop />}

      {/* Top Navigation */}
      <header
        className="luma-header"
        style={{
          width: '100%',
          maxWidth: 1180,
          margin: '0 auto',
          padding: '22px 28px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          boxSizing: 'border-box',
          position: 'relative',
          zIndex: 20,
          gap: 10,
        }}
      >
        <Link
          href="/"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            textDecoration: 'none',
            background: 'rgba(14, 6, 2, 0.36)',
            border: '1px solid rgba(255, 255, 255, 0.2)',
            color: '#fff7ed',
            padding: '6px 14px 6px 8px',
            borderRadius: 999,
            fontSize: 13,
            fontWeight: 500,
            backdropFilter: isMobile ? 'none' : 'blur(16px)',
            WebkitBackdropFilter: isMobile ? 'none' : 'blur(16px)',
          }}
        >
          <span style={{ opacity: 0.78 }}>←</span>
          <IWalletLogo variant="badge" shape="circle" size={20} />
          <span>iWallet</span>
        </Link>

        <Link
          href={isSignup ? '/login' : '/signup'}
          style={{
            background: 'rgba(255, 255, 255, 0.12)',
            border: '1px solid rgba(255, 255, 255, 0.28)',
            color: '#fff7ed',
            padding: '8px 16px',
            borderRadius: 999,
            fontSize: 12.5,
            fontWeight: 600,
            textDecoration: 'none',
            backdropFilter: isMobile ? 'none' : 'blur(14px)',
          }}
        >
          {isSignup ? 'Log in' : 'Sign up'}
        </Link>
      </header>

      {/* Center Frosted Auth Card */}
      <main
        style={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '12px 16px calc(32px + env(safe-area-inset-bottom, 0px))',
          position: 'relative',
          zIndex: 15,
        }}
      >
        <div
          style={{
            width: '100%',
            maxWidth: 400,
            background: isMobile
              ? 'linear-gradient(180deg, rgba(24, 11, 6, 0.96) 0%, rgba(11, 5, 2, 0.98) 100%)'
              : 'linear-gradient(180deg, rgba(28, 13, 7, 0.84) 0%, rgba(12, 5, 2, 0.92) 100%)',
            border: '1px solid rgba(255, 194, 140, 0.26)',
            borderRadius: 26,
            padding: 'clamp(26px, 6vw, 34px) clamp(20px, 5vw, 28px)',
            boxShadow: isMobile
              ? '0 14px 36px rgba(0, 0, 0, 0.55)'
              : '0 28px 90px rgba(0, 0, 0, 0.65), inset 0 1px 0 rgba(255, 255, 255, 0.12)',
            backdropFilter: isMobile ? 'none' : 'blur(26px)',
            WebkitBackdropFilter: isMobile ? 'none' : 'blur(26px)',
            display: 'flex',
            flexDirection: 'column',
            gap: 22,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
            <IWalletLogo variant="badge" shape="rounded" size={48} title="iWallet" />
            <h1
              style={{
                margin: 0,
                fontSize: 'clamp(23px, 6vw, 28px)',
                fontWeight: 600,
                letterSpacing: '-0.025em',
                color: '#fff7ed',
                lineHeight: 1.2,
                textAlign: 'center',
              }}
            >
              {isSignup ? 'Create your iWallet' : 'Welcome back'}
            </h1>
          </div>

          {errorMsg && (
            <div
              style={{
                background: 'rgba(244, 63, 94, 0.14)',
                border: '1px solid rgba(244, 63, 94, 0.38)',
                borderRadius: 12,
                padding: '10px 12px',
                fontSize: 12,
                color: '#fda4af',
                lineHeight: 1.45,
              }}
            >
              {errorMsg}
            </div>
          )}

          {/* Provider Buttons */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
            <button
              type="button"
              disabled={submitting}
              onClick={handleGoogleAuth}
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 11,
                padding: '13px 18px',
                borderRadius: 14,
                background: submitting ? 'rgba(255, 255, 255, 0.82)' : '#ffffff',
                border: '1px solid rgba(255, 255, 255, 0.95)',
                color: '#111827',
                fontSize: 14,
                fontWeight: 600,
                cursor: submitting ? 'wait' : 'pointer',
                boxShadow: '0 10px 28px rgba(0, 0, 0, 0.32)',
                transition: 'transform 0.14s ease, box-shadow 0.14s ease',
              }}
            >
              <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
                <path
                  fill="#EA4335"
                  d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                />
                <path
                  fill="#4285F4"
                  d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                />
                <path
                  fill="#FBBC05"
                  d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                />
                <path
                  fill="#34A853"
                  d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                />
              </svg>
              <span>
                {submitting
                  ? 'Connecting to Google…'
                  : isSignup
                  ? 'Sign up with Google'
                  : 'Continue with Google'}
              </span>
            </button>

            <button
              type="button"
              disabled
              aria-disabled="true"
              title="Sign in with Apple is coming soon"
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 10,
                padding: '12px 18px',
                borderRadius: 14,
                background: 'rgba(255, 255, 255, 0.05)',
                border: '1px solid rgba(255, 255, 255, 0.13)',
                color: 'rgba(255, 247, 237, 0.48)',
                fontSize: 13.5,
                fontWeight: 600,
                cursor: 'not-allowed',
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z" />
              </svg>
              <span>{isSignup ? 'Sign up with Apple' : 'Continue with Apple'}</span>
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 700,
                  padding: '2px 7px',
                  borderRadius: 999,
                  background: 'rgba(255, 186, 120, 0.14)',
                  border: '1px solid rgba(255, 186, 120, 0.28)',
                  color: '#fed7aa',
                  letterSpacing: '0.04em',
                  textTransform: 'uppercase',
                }}
              >
                Soon
              </span>
            </button>
          </div>

          <div
            style={{
              borderTop: '1px solid rgba(255, 255, 255, 0.1)',
              paddingTop: 14,
              display: 'flex',
              justifyContent: 'center',
              alignItems: 'center',
              textAlign: 'center',
            }}
          >
            <div style={{ fontSize: 13, color: 'rgba(255, 247, 237, 0.72)' }}>
              {isSignup ? 'Already have an account? ' : "Don't have an account? "}
              <Link
                href={isSignup ? '/login' : '/signup'}
                style={{
                  color: '#ffb366',
                  fontWeight: 600,
                  textDecoration: 'none',
                }}
              >
                {isSignup ? 'Log in' : 'Sign up'}
              </Link>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
