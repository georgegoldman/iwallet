'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import IWalletLogo from './IWalletLogo';
import ThemeBootScreen from './ThemeBootScreen';
import LiquidCurveNav from '../doc/LiquidCurveNav';
import { useStudioTheme } from '../providers';
import {
  getStoredGoogleSession,
  startGoogleOAuthRedirect,
  type AuthFlowIntent,
} from '../lib/googleAuth';

export default function AuthPortalView({ mode }: { mode: AuthFlowIntent }) {
  const router = useRouter();
  const { theme } = useStudioTheme();
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);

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
    return <ThemeBootScreen variant="auth" />;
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
        color: theme.textPrimary,
        backgroundColor: theme.canvasBg,
        transition: 'background-color 0.2s ease, color 0.2s ease',
      }}
    >
      <style>{`
        @keyframes iwAuthSpin {
          0% { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }
        .iw-google-cta {
          background: ${theme.isDark ? 'var(--iw-p50, #ffefe9)' : '#111827'};
          border: 1px solid ${theme.isDark ? 'rgba(255, 239, 233, 0.14)' : '#111827'};
          color: ${theme.isDark ? '#111111' : '#ffffff'};
        }
        .iw-google-cta:hover:not(:disabled) {
          background: ${theme.isDark ? 'var(--iw-p75, #ffd6c7)' : '#1f2937'};
          border-color: ${theme.isDark ? 'var(--iw-p100, #ffa88c)' : '#1f2937'};
        }
        .iw-google-cta:active:not(:disabled) {
          background: ${theme.isDark ? 'var(--iw-p100, #ffa88c)' : '#030712'};
          border-color: ${theme.isDark ? 'var(--iw-p200, #ff6d42)' : '#030712'};
        }
        .iw-google-cta:disabled {
          opacity: 0.7;
        }
      `}</style>
      {theme.isDark && (
        <>
          <div
            aria-hidden="true"
            style={{
              position: 'fixed',
              inset: 0,
              pointerEvents: 'none',
              opacity: 0.04,
              backgroundImage: 'radial-gradient(rgba(255, 255, 255, 0.7) 0.55px, transparent 0.55px)',
              backgroundSize: '3px 3px',
              zIndex: 1,
            }}
          />
          <div
            aria-hidden="true"
            style={{
              position: 'absolute',
              inset: 0,
              background:
                'radial-gradient(ellipse 68% 50% at 50% 34%, rgba(255, 255, 255, 0.04) 0%, rgba(16, 16, 16, 0.38) 55%, #0b0b0d 100%)',
              pointerEvents: 'none',
              zIndex: 0,
            }}
          />
        </>
      )}

      {/* Consistent Right-Edge Liquid Curve Navigation */}
      <LiquidCurveNav />

      {/* Minimal Editorial Top Header (right edge stays uncluttered for mobile ≡ / desktop curve nav) */}
      <header
        style={{
          width: '100%',
          maxWidth: 1060,
          margin: '0 auto',
          padding: 'calc(16px + env(safe-area-inset-top, 0px)) 64px 0 20px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          boxSizing: 'border-box',
          position: 'relative',
          zIndex: 20,
          gap: 12,
        }}
      >
        <Link
          href="/"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 10,
            minHeight: 36,
            textDecoration: 'none',
            color: theme.textPrimary,
            fontSize: 13,
            fontWeight: 600,
            letterSpacing: '-0.01em',
          }}
        >
          <span style={{ color: theme.textMuted }}>←</span>
          <IWalletLogo variant="mark" size={14} />
          <span>iWallet</span>
        </Link>
      </header>

      {/* Center Editorial Auth Panel */}
      <main
        style={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '24px 20px calc(44px + env(safe-area-inset-bottom, 0px))',
          position: 'relative',
          zIndex: 15,
        }}
      >
        <div
          style={{
            width: '100%',
            maxWidth: 420,
            background: theme.composerBg,
            border: `1px solid ${theme.composerBorder}`,
            borderRadius: 20,
            padding: 'clamp(30px, 6vw, 42px) clamp(24px, 5vw, 36px)',
            boxShadow: theme.composerShadow,
            display: 'flex',
            flexDirection: 'column',
            gap: 24,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 600,
                letterSpacing: '0.12em',
                textTransform: 'uppercase',
                color: theme.textMuted,
              }}
            >
              {isSignup ? 'Sui Testnet · Onboarding' : 'Sui Testnet · Access'}
            </span>
            <h1
              style={{
                margin: 0,
                fontFamily: "'Newsreader', Georgia, 'Times New Roman', serif",
                fontSize: 'clamp(28px, 6vw, 34px)',
                fontWeight: 400,
                letterSpacing: '-0.02em',
                color: theme.textPrimary,
                lineHeight: 1.18,
              }}
            >
              {isSignup ? 'Create your iWallet' : 'Welcome back'}
            </h1>
            <p
              style={{
                margin: 0,
                fontSize: 13.5,
                lineHeight: 1.6,
                color: theme.textSecondary,
              }}
            >
              {isSignup
                ? 'Connect with Google to claim your @username.iwallet.sui vault and Passkey guardrails.'
                : 'Sign in with Google to resume your voice studio, balances, and on-chain history.'}
            </p>
          </div>

          {errorMsg && (
            <div
              style={{
                background: theme.isDark ? 'rgba(244, 63, 94, 0.1)' : '#fff1f2',
                border: theme.isDark ? '1px solid rgba(244, 63, 94, 0.35)' : '1px solid #fecdd3',
                borderRadius: 10,
                padding: '10px 12px',
                fontSize: 12.5,
                color: theme.isDark ? '#fda4af' : '#be123c',
                lineHeight: 1.5,
              }}
            >
              {errorMsg}
            </div>
          )}

          {/* Provider Buttons */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <button
              type="button"
              disabled={submitting}
              onClick={handleGoogleAuth}
              className="iw-google-cta"
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 11,
                padding: '13px 18px',
                borderRadius: 12,
                fontSize: 13.5,
                fontWeight: 600,
                letterSpacing: '-0.01em',
                cursor: submitting ? 'wait' : 'pointer',
                transition: 'background 0.16s ease, border-color 0.16s ease, transform 0.16s ease, box-shadow 0.16s ease',
              }}
            >
              {submitting ? (
                <span
                  aria-hidden="true"
                  style={{
                    width: 17,
                    height: 17,
                    borderRadius: '50%',
                    border: '2px solid rgba(212, 43, 0, 0.22)',
                    borderTopColor: '#d42b00',
                    display: 'inline-block',
                    animation: 'iwAuthSpin 0.8s linear infinite',
                    flexShrink: 0,
                  }}
                />
              ) : (
                <svg width="17" height="17" viewBox="0 0 48 48" aria-hidden="true" style={{ flexShrink: 0 }}>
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
              )}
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
                borderRadius: 12,
                background: theme.sidebarBg,
                border: `1px solid ${theme.composerBorder}`,
                color: theme.textMuted,
                fontSize: 13,
                fontWeight: 500,
                cursor: 'not-allowed',
              }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z" />
              </svg>
              <span>{isSignup ? 'Sign up with Apple' : 'Continue with Apple'}</span>
              <span
                style={{
                  fontSize: 9.5,
                  fontWeight: 600,
                  padding: '2px 6px',
                  borderRadius: 6,
                  background: theme.sidebarHoverBg,
                  border: `1px solid ${theme.composerBorder}`,
                  color: theme.textMuted,
                  letterSpacing: '0.08em',
                  textTransform: 'uppercase',
                }}
              >
                Soon
              </span>
            </button>
          </div>

          <div
            style={{
              borderTop: `1px solid ${theme.dividerLine}`,
              paddingTop: 16,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontSize: 12.5,
              color: theme.textSecondary,
            }}
          >
            <span>{isSignup ? 'Already have an account?' : "Don't have an account?"}</span>
            <Link
              href={isSignup ? '/login' : '/signup'}
              className="iw-brand-link"
              style={{
                color: 'var(--iw-p200, #ff6d42)',
                fontWeight: 500,
                textDecoration: 'none',
              }}
            >
              {isSignup ? 'Log in' : 'Sign up'}
            </Link>
          </div>
        </div>
      </main>

      {/* Minimal Editorial Hairline Footer */}
      <footer
        style={{
          width: '100%',
          maxWidth: 1060,
          margin: '0 auto',
          padding: '0 28px 24px',
          position: 'relative',
          zIndex: 10,
        }}
      >
        <div
          style={{
            borderTop: `1px solid ${theme.dividerLine}`,
            paddingTop: 16,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: 10.5,
            letterSpacing: '0.08em',
            textTransform: 'uppercase',
            color: theme.textMuted,
          }}
        >
          <span>iWallet · Autonomous Sui Finance</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 18 }}>
            <a
              href="https://x.com/iwalletfi"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Follow iWallet on X (@iwalletfi)"
              className="iw-brand-link"
              style={{
                color: '#7c7c7c',
                textDecoration: 'none',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                transition: 'color 0.15s ease',
              }}
            >
              <svg
                width="11"
                height="11"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
              >
                <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
              </svg>
              <span>@iwalletfi ↗</span>
            </a>
            <Link href="/" className="iw-brand-link" style={{ color: '#7c7c7c', textDecoration: 'none', transition: 'color 0.15s ease' }}>
              Home ↗
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
