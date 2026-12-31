'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import IWalletLogo from './IWalletLogo';
import ThemeBootScreen from './ThemeBootScreen';
import LiquidCurveNav from '../doc/LiquidCurveNav';
import { useStudioTheme } from '../providers';
import {
  completeEmailOtpSignIn,
  getStoredGoogleSession,
  requestEmailSignInCode,
  startGoogleOAuthRedirect,
  type AuthFlowIntent,
} from '../lib/googleAuth';

export default function AuthPortalView({ mode }: { mode: AuthFlowIntent }) {
  const router = useRouter();
  const { theme } = useStudioTheme();
  const [submittingProvider, setSubmittingProvider] = useState<'google' | 'email' | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);

  // Personal email OTP flow state
  const [emailInput, setEmailInput] = useState('');
  const [otpStep, setOtpStep] = useState<'enter_email' | 'verify_code'>('enter_email');
  const [challengeId, setChallengeId] = useState<string | undefined>(undefined);
  const [otpCode, setOtpCode] = useState('');
  const [devPreviewCode, setDevPreviewCode] = useState<string | null>(null);
  const [resendCooldownSec, setResendCooldownSec] = useState<number>(0);

  useEffect(() => {
    const existing = getStoredGoogleSession();
    if (existing) {
      router.replace('/');
      return;
    }
    if (typeof window !== 'undefined') {
      const prefill = new URLSearchParams(window.location.search).get('email');
      if (prefill && prefill.includes('@')) {
        setEmailInput(prefill.trim().toLowerCase());
      }
    }
    setCheckingAuth(false);
  }, [router]);

  useEffect(() => {
    if (resendCooldownSec <= 0) return;
    const t = window.setInterval(() => {
      setResendCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(t);
  }, [resendCooldownSec]);

  const handleGoogleAuth = async () => {
    setErrorMsg(null);
    setInfoMsg(null);
    setSubmittingProvider('google');
    try {
      await startGoogleOAuthRedirect(mode);
    } catch (err) {
      setSubmittingProvider(null);
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const sendCodeForCurrentEmail = async () => {
    const clean = emailInput.trim().toLowerCase();
    if (!clean || !clean.includes('@')) {
      setErrorMsg('Please enter a valid personal email address.');
      return;
    }
    setErrorMsg(null);
    setInfoMsg(null);
    setDevPreviewCode(null);
    setSubmittingProvider('email');
    try {
      const started = await requestEmailSignInCode(clean, mode);
      setChallengeId(started.challengeId);
      setOtpCode('');
      setOtpStep('verify_code');
      setResendCooldownSec(30);
      if (started.devCode) {
        setDevPreviewCode(started.devCode);
        setInfoMsg(`Local dev mode: your 6-digit code is ${started.devCode}`);
      } else {
        setInfoMsg(`We sent a 6-digit verification code to ${started.email}. Check your inbox (and spam folder).`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmittingProvider(null);
    }
  };

  const handleSendEmailCode = async (e: React.FormEvent) => {
    e.preventDefault();
    await sendCodeForCurrentEmail();
  };

  const handleVerifyEmailCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = otpCode.replace(/\s+/g, '').trim();
    if (!/^\d{6}$/.test(cleanCode)) {
      setErrorMsg('Enter the 6-digit verification code sent to your email.');
      return;
    }
    setErrorMsg(null);
    setSubmittingProvider('email');
    try {
      await completeEmailOtpSignIn({
        email: emailInput.trim().toLowerCase(),
        code: cleanCode,
        challengeId,
      });
      sessionStorage.removeItem('iwallet_latest_receipt');
      router.replace('/');
    } catch (err) {
      setSubmittingProvider(null);
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  if (checkingAuth) {
    const justSignedOut =
      typeof window !== 'undefined' && window.sessionStorage.getItem('iwallet:signed_out') === '1';
    if (!justSignedOut) {
      return <ThemeBootScreen variant="signout" label="Loading…" />;
    }
  }

  const isSignup = mode === 'signup';
  const busy = submittingProvider !== null;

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
        color: 'var(--hig-label)',
        backgroundColor: 'var(--hig-bg-grouped)',
        backgroundImage: theme.isDark
          ? 'radial-gradient(ellipse 75% 52% at 50% -6%, rgba(148, 163, 184, 0.08), transparent 62%), radial-gradient(ellipse 60% 48% at 92% 96%, rgba(99, 102, 241, 0.07), transparent 58%)'
          : 'radial-gradient(ellipse 75% 48% at 50% -10%, rgba(15, 23, 42, 0.04), transparent 60%)',
        fontFamily: 'var(--iw-font-sans)',
        WebkitFontSmoothing: 'antialiased',
        transition: 'background-color 0.2s ease, color 0.2s ease',
      }}
    >
      <style>{`
        @keyframes iwAuthSpin {
          0% { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }
        .iw-auth-btn-primary {
          background: ${theme.isDark ? '#ffffff' : '#1d1d1f'};
          border: 1px solid transparent;
          color: ${theme.isDark ? '#1d1d1f' : '#ffffff'};
          transition: transform 0.14s var(--hig-ease), opacity 0.16s ease;
        }
        .iw-auth-btn-primary:hover:not(:disabled) {
          opacity: 0.92;
        }
        .iw-auth-btn-primary:active:not(:disabled) {
          transform: scale(0.985);
        }
        .iw-auth-btn-secondary {
          background: var(--hig-surface-secondary);
          border: 1px solid var(--hig-separator);
          color: var(--hig-label);
          transition: transform 0.14s var(--hig-ease), background-color 0.16s ease;
        }
        .iw-auth-btn-secondary:hover:not(:disabled) {
          background: var(--hig-fill-secondary);
        }
        .iw-auth-btn-secondary:active:not(:disabled) {
          transform: scale(0.985);
        }
        .iw-auth-btn-accent {
          background: var(--hig-tint);
          border: 1px solid transparent;
          color: var(--hig-tint-fg, #ffffff);
          box-shadow: var(--hig-tint-shadow, 0 4px 16px rgba(15, 23, 42, 0.16));
          transition: transform 0.14s var(--hig-ease), filter 0.16s ease;
        }
        .iw-auth-btn-accent:hover:not(:disabled) {
          filter: brightness(1.06);
        }
        .iw-auth-btn-accent:active:not(:disabled) {
          transform: scale(0.985);
        }
        .iw-auth-input {
          width: 100%;
          min-height: 46px;
          padding: 11px 14px;
          border-radius: 12px;
          border: 1px solid var(--hig-separator);
          background: var(--hig-surface-secondary);
          color: var(--hig-label);
          font-size: 15px;
          outline: none;
          transition: border-color 0.16s ease, box-shadow 0.16s ease;
        }
        .iw-auth-input:focus {
          border-color: var(--hig-tint);
        }
        .iw-auth-segmented {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 3px;
          padding: 3px;
          border-radius: 12px;
          background: var(--hig-fill-secondary);
        }
        .iw-auth-seg-link {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-height: 36px;
          border-radius: 9px;
          text-decoration: none;
          font-size: 13px;
          font-weight: 600;
          color: var(--hig-label-secondary);
          transition: background 0.18s var(--hig-ease), color 0.18s ease, box-shadow 0.18s ease;
        }
        .iw-auth-seg-link[data-active="true"] {
          background: var(--hig-surface);
          color: var(--hig-label);
          box-shadow: var(--hig-shadow-sm);
        }
      `}</style>

      {/* Consistent Right-Edge Liquid Curve Navigation */}
      <LiquidCurveNav />

      {/* Minimal Top Header */}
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

      {/* Center Architectural Auth Panel */}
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
            maxWidth: 432,
            background: theme.isDark ? 'rgba(26, 30, 40, 0.86)' : 'var(--hig-surface)',
            backdropFilter: theme.isDark ? 'blur(20px) saturate(140%)' : undefined,
            WebkitBackdropFilter: theme.isDark ? 'blur(20px) saturate(140%)' : undefined,
            border: theme.isDark ? '1px solid rgba(255, 255, 255, 0.10)' : '1px solid var(--hig-separator)',
            borderRadius: 24,
            padding: 'clamp(28px, 5vw, 36px) clamp(22px, 5vw, 30px)',
            boxShadow: theme.isDark
              ? '0 24px 64px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.07)'
              : 'var(--hig-shadow-sheet)',
            display: 'flex',
            flexDirection: 'column',
            gap: 20,
          }}
        >
          {/* Apple HIG Segmented Switch for Sign In / Create Account */}
          <div className="iw-auth-segmented" role="tablist" aria-label="Account access mode">
            <Link href="/login" className="iw-auth-seg-link" data-active={!isSignup ? 'true' : 'false'}>
              Sign In
            </Link>
            <Link href="/signup" className="iw-auth-seg-link" data-active={isSignup ? 'true' : 'false'}>
              Create Account
            </Link>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <h1
              style={{
                margin: 0,
                fontSize: 'clamp(26px, 5vw, 30px)',
                fontWeight: 650,
                letterSpacing: '-0.028em',
                color: 'var(--hig-label)',
                lineHeight: 1.15,
              }}
            >
              {isSignup ? 'Create your iWallet' : 'Sign in to iWallet'}
            </h1>
            <p
              style={{
                margin: 0,
                fontSize: 14.5,
                lineHeight: 1.5,
                color: 'var(--hig-label-secondary)',
              }}
            >
              {isSignup
                ? 'Continue with Google or any personal email. We’ll confirm your email with a 6-digit code and send a welcome email.'
                : 'Sign in with Google or any personal email to access your balances and studio.'}
            </p>
          </div>

          {errorMsg && (
            <div
              role="alert"
              style={{
                background: 'rgba(255, 69, 58, 0.1)',
                border: '1px solid rgba(255, 69, 58, 0.34)',
                borderRadius: 12,
                padding: '11px 14px',
                fontSize: 13,
                color: 'var(--hig-red)',
                lineHeight: 1.48,
              }}
            >
              {errorMsg}
            </div>
          )}

          {infoMsg && (
            <div
              role="status"
              style={{
                background: 'var(--hig-green-soft)',
                border: '1px solid var(--hig-green-border)',
                borderRadius: 12,
                padding: '11px 14px',
                fontSize: 13,
                color: 'var(--hig-green)',
                lineHeight: 1.48,
              }}
            >
              {infoMsg}
            </div>
          )}

          {/* OAuth Provider Button (Google — 48px HIG target) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <button
              type="button"
              disabled={busy}
              onClick={handleGoogleAuth}
              className="iw-auth-btn-primary"
              style={{
                width: '100%',
                minHeight: 48,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 10,
                padding: '0 18px',
                borderRadius: 9999,
                fontSize: 15,
                fontWeight: 600,
                letterSpacing: '-0.012em',
                cursor: busy ? 'wait' : 'pointer',
              }}
            >
              <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden="true" style={{ flexShrink: 0 }}>
                <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
              </svg>
              <span>
                {submittingProvider === 'google'
                  ? 'Connecting to Google…'
                  : isSignup
                    ? 'Sign up with Google'
                    : 'Continue with Google'}
              </span>
            </button>
          </div>

          {/* Hairline Divider */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              fontSize: 11,
              fontFamily: 'var(--iw-font-mono)',
              textTransform: 'uppercase',
              letterSpacing: '0.08em',
              color: theme.textMuted,
            }}
          >
            <span style={{ flex: 1, height: 1, background: theme.dividerLine }} />
            <span>or personal email</span>
            <span style={{ flex: 1, height: 1, background: theme.dividerLine }} />
          </div>

          {/* Any Personal Email Passwordless 6-Digit Code Flow */}
          {otpStep === 'enter_email' ? (
            <form
              onSubmit={handleSendEmailCode}
              style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
            >
              <label
                htmlFor="iwallet-email-input"
                style={{ fontSize: 12, fontWeight: 550, color: theme.textSecondary }}
              >
                Personal email (Gmail, Yahoo, Outlook, iCloud, custom)
              </label>
              <input
                id="iwallet-email-input"
                type="email"
                autoComplete="email"
                required
                placeholder="you@domain.com"
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
                disabled={busy}
                className="iw-auth-input"
              />
              <button
                type="submit"
                disabled={busy}
                className="iw-auth-btn-accent"
                style={{
                  width: '100%',
                  minHeight: 48,
                  padding: '0 18px',
                  borderRadius: 9999,
                  fontSize: 15,
                  fontWeight: 600,
                  cursor: busy ? 'wait' : 'pointer',
                }}
              >
                {submittingProvider === 'email'
                  ? 'Sending 6-digit code…'
                  : isSignup
                    ? 'Send 6-digit Confirmation Code'
                    : 'Continue with Email'}
              </button>
              <p
                style={{
                  margin: '2px 0 0',
                  fontSize: 11.5,
                  lineHeight: 1.45,
                  color: theme.textMuted,
                }}
              >
                Works with any email — your Passkey is saved directly on your device (Face ID, Touch ID, Windows Hello, or password manager), not tied to Gmail.
              </p>
            </form>
          ) : (
            <form
              onSubmit={handleVerifyEmailCode}
              style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  fontSize: 12,
                  color: theme.textSecondary,
                }}
              >
                <span>Code sent to <strong>{emailInput}</strong></span>
                <button
                  type="button"
                  onClick={() => {
                    setOtpStep('enter_email');
                    setErrorMsg(null);
                    setInfoMsg(null);
                    setDevPreviewCode(null);
                    setResendCooldownSec(0);
                  }}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: 'var(--hig-tint)',
                    fontSize: 12,
                    fontWeight: 550,
                    cursor: 'pointer',
                    padding: 0,
                  }}
                >
                  Change
                </button>
              </div>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                maxLength={6}
                placeholder={devPreviewCode ? `Enter ${devPreviewCode}` : '6-digit code'}
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
                disabled={busy}
                className="iw-auth-input"
                style={{
                  fontFamily: 'var(--iw-font-mono)',
                  letterSpacing: '0.24em',
                  textAlign: 'center',
                  fontSize: 18,
                  fontWeight: 650,
                }}
              />
              <button
                type="submit"
                disabled={busy || otpCode.length !== 6}
                className="iw-auth-btn-accent"
                style={{
                  width: '100%',
                  minHeight: 48,
                  padding: '0 18px',
                  borderRadius: 9999,
                  fontSize: 15,
                  fontWeight: 600,
                  cursor: busy ? 'wait' : otpCode.length === 6 ? 'pointer' : 'not-allowed',
                  opacity: otpCode.length === 6 ? 1 : 0.6,
                }}
              >
                {submittingProvider === 'email'
                  ? 'Verifying…'
                  : isSignup
                    ? 'Verify & Create Account'
                    : 'Verify & Continue'}
              </button>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  fontSize: 12,
                  color: theme.textMuted,
                }}
              >
                <button
                  type="button"
                  disabled={busy || resendCooldownSec > 0}
                  onClick={() => void sendCodeForCurrentEmail()}
                  style={{
                    background: 'none',
                    border: 'none',
                    padding: 0,
                    color: resendCooldownSec > 0 ? theme.textMuted : 'var(--hig-tint)',
                    fontSize: 12,
                    fontWeight: 550,
                    cursor: resendCooldownSec > 0 || busy ? 'default' : 'pointer',
                  }}
                >
                  {resendCooldownSec > 0
                    ? `Resend code in ${resendCooldownSec}s`
                    : 'Resend 6-digit code'}
                </button>
                {devPreviewCode && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setOtpCode(devPreviewCode)}
                    style={{
                      background: 'var(--hig-fill-secondary)',
                      border: '1px solid var(--hig-separator)',
                      borderRadius: 999,
                      padding: '3px 10px',
                      color: 'var(--hig-label)',
                      fontSize: 11.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Fill {devPreviewCode}
                  </button>
                )}
              </div>
            </form>
          )}

          <div
            style={{
              borderTop: `1px solid ${theme.dividerLine}`,
              paddingTop: 14,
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
                color: 'var(--hig-tint)',
                fontWeight: 550,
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
          <span>iWallet · Nigeria · Stellar · Sui</span>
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
              }}
            >
              <span>@iwalletfi ↗</span>
            </a>
            <Link href="/" className="iw-brand-link" style={{ color: '#7c7c7c', textDecoration: 'none' }}>
              Home ↗
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
