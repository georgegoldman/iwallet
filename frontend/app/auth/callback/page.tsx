'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import IWalletLogo from '../../components/IWalletLogo';
import ThemeBootScreen from '../../components/ThemeBootScreen';
import { useStudioTheme } from '../../providers';
import {
  completeAppleCookieCallback,
  completeEmailOtpSignIn,
  getStoredGoogleSession,
  processGoogleOAuthCallbackHash,
  requestEmailSignInCode,
} from '../../lib/googleAuth';

const PENDING_GOOGLE_EMAIL_OTP_KEY = 'iwallet:pending_google_email_otp';

const GENERIC_SIGN_IN_ERROR =
  "We couldn't complete sign-in right now. Please try again in a moment.";

interface PendingGoogleEmailVerification {
  challengeId: string;
  email: string;
  name?: string;
  picture?: string;
  expiresInSeconds: number;
  deliveryMode: 'resend' | 'brevo' | 'dev_console';
  devCode?: string;
}

/**
 * Allowlist-first UI guard so internal backend errors, function names, vendor/quota messages,
 * or stack details can never be displayed on the public sign-in screen.
 */
function toSafeSignInErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message.trim() : '';
  if (!raw) return GENERIC_SIGN_IN_ERROR;

  if (/cancelled or denied/i.test(raw)) {
    return 'Sign-in was cancelled. Please try again when ready.';
  }
  if (/already been used|already exchanged/i.test(raw)) {
    return 'This sign-in link has already been used. Please sign in again.';
  }
  if (/session expired|did not match|expired/i.test(raw)) {
    return 'Your sign-in session expired. Please try signing in again.';
  }
  if (/too many sign-in attempts|slow down/i.test(raw)) {
    return 'Too many sign-in attempts. Please wait a minute and try again.';
  }
  if (/could not verify your .*email/i.test(raw)) {
    return 'We could not verify your account email. Please try again.';
  }
  if (/email delivery is not configured/i.test(raw)) {
    return 'Email verification delivery is temporarily unavailable. Please try again shortly.';
  }
  if (/sender domain is not verified/i.test(raw)) {
    return raw;
  }
  if (/restore your apple sign-in session/i.test(raw)) {
    return 'We could not finish Apple sign-in. Please try again.';
  }
  if (/temporarily unable to complete sign-in|temporarily unavailable/i.test(raw)) {
    return GENERIC_SIGN_IN_ERROR;
  }

  return GENERIC_SIGN_IN_ERROR;
}

export default function AuthCallbackPage() {
  const router = useRouter();
  const { theme } = useStudioTheme();
  const [authError, setAuthError] = useState<string | null>(null);
  const [pendingVerification, setPendingVerification] =
    useState<PendingGoogleEmailVerification | null>(null);
  const [otpCode, setOtpCode] = useState('');
  const [otpError, setOtpError] = useState<string | null>(null);
  const [otpInfo, setOtpInfo] = useState<string | null>(null);
  const [submittingOtp, setSubmittingOtp] = useState(false);
  const [resendingOtp, setResendingOtp] = useState(false);
  const [resendCooldownSec, setResendCooldownSec] = useState(0);

  useEffect(() => {
    if (resendCooldownSec <= 0) return;
    const t = window.setInterval(() => {
      setResendCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(t);
  }, [resendCooldownSec]);

  useEffect(() => {
    let mounted = true;
    async function run() {
      const searchParams = new URLSearchParams(window.location.search || '');
      const provider = (searchParams.get('provider') || '').trim().toLowerCase();
      const verifyRedirect = searchParams.get('verify') === '1';
      const hash = window.location.hash || '';

      if (provider === 'apple') {
        try {
          await completeAppleCookieCallback();
          if (!mounted) return;
          sessionStorage.removeItem('iwallet_latest_receipt');
          window.history.replaceState({}, document.title, window.location.pathname);
          router.replace('/');
        } catch (err) {
          if (!mounted) return;
          setAuthError(toSafeSignInErrorMessage(err));
        }
        return;
      }

      if (!hash.includes('id_token=') && !hash.includes('error=')) {
        // Hydrate pending Google signup email verification if redirected from `/`
        try {
          const savedRaw = sessionStorage.getItem(PENDING_GOOGLE_EMAIL_OTP_KEY);
          if (savedRaw) {
            const parsed = JSON.parse(savedRaw) as PendingGoogleEmailVerification;
            if (parsed?.challengeId && parsed?.email) {
              if (!mounted) return;
              setPendingVerification(parsed);
              setResendCooldownSec(30);
              setOtpInfo(
                parsed.devCode
                  ? `Local dev mode: your 6-digit code is ${parsed.devCode}`
                  : `We sent a 6-digit confirmation code to ${parsed.email}. Check your inbox (and spam folder).`
              );
              if (verifyRedirect) {
                window.history.replaceState({}, document.title, window.location.pathname);
              }
              return;
            }
          }
        } catch {
          // ignore malformed sessionStorage payload
        }
        if (!mounted) return;
        router.replace('/login');
        return;
      }

      try {
        const res = await processGoogleOAuthCallbackHash(hash);
        if (!mounted) return;
        window.history.replaceState({}, document.title, window.location.pathname);

        if (res.requiresEmailVerification) {
          const pending: PendingGoogleEmailVerification = {
            challengeId: res.challengeId,
            email: res.email,
            name: res.name,
            picture: res.picture,
            expiresInSeconds: res.expiresInSeconds,
            deliveryMode: res.deliveryMode,
            devCode: res.devCode,
          };
          try {
            sessionStorage.setItem(PENDING_GOOGLE_EMAIL_OTP_KEY, JSON.stringify(pending));
          } catch {
            // ignore storage errors
          }
          setPendingVerification(pending);
          setResendCooldownSec(30);
          setOtpInfo(
            pending.devCode
              ? `Local dev mode: your 6-digit code is ${pending.devCode}`
              : `We sent a 6-digit confirmation code to ${pending.email}. Check your inbox (and spam folder).`
          );
          return;
        }

        try {
          sessionStorage.removeItem(PENDING_GOOGLE_EMAIL_OTP_KEY);
        } catch {
          // ignore
        }
        sessionStorage.removeItem('iwallet_latest_receipt');
        router.replace('/');
      } catch (err) {
        if (!mounted) return;
        window.history.replaceState({}, document.title, window.location.pathname);
        const existing = getStoredGoogleSession();
        if (existing) {
          router.replace('/');
          return;
        }
        setAuthError(toSafeSignInErrorMessage(err));
      }
    }
    void run();
    return () => {
      mounted = false;
    };
  }, [router]);

  const handleVerifyCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingVerification) return;
    const cleanCode = otpCode.replace(/\s+/g, '').trim();
    if (!/^\d{6}$/.test(cleanCode)) {
      setOtpError('Enter the 6-digit verification code sent to your email.');
      return;
    }
    setOtpError(null);
    setSubmittingOtp(true);
    try {
      await completeEmailOtpSignIn({
        email: pendingVerification.email,
        code: cleanCode,
        challengeId: pendingVerification.challengeId,
      });
      try {
        sessionStorage.removeItem(PENDING_GOOGLE_EMAIL_OTP_KEY);
      } catch {
        // ignore
      }
      sessionStorage.removeItem('iwallet_latest_receipt');
      router.replace('/');
    } catch (err) {
      setSubmittingOtp(false);
      setOtpError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleResendCode = async () => {
    if (!pendingVerification || resendingOtp || resendCooldownSec > 0) return;
    setOtpError(null);
    setResendingOtp(true);
    try {
      const started = await requestEmailSignInCode(pendingVerification.email, 'signup');
      const nextPending: PendingGoogleEmailVerification = {
        ...pendingVerification,
        challengeId: started.challengeId,
        expiresInSeconds: started.expiresInSeconds,
        deliveryMode: started.deliveryMode,
        devCode: started.devCode,
      };
      setPendingVerification(nextPending);
      try {
        sessionStorage.setItem(PENDING_GOOGLE_EMAIL_OTP_KEY, JSON.stringify(nextPending));
      } catch {
        // ignore
      }
      setOtpCode('');
      setResendCooldownSec(30);
      setOtpInfo(
        started.devCode
          ? `Local dev mode: your new 6-digit code is ${started.devCode}`
          : `Sent a fresh 6-digit confirmation code to ${started.email}.`
      );
    } catch (err) {
      setOtpError(err instanceof Error ? err.message : String(err));
    } finally {
      setResendingOtp(false);
    }
  };

  if (!authError && !pendingVerification) {
    return <ThemeBootScreen label="Signing you in…" />;
  }

  if (pendingVerification) {
    const busy = submittingOtp || resendingOtp;
    const initials = (pendingVerification.name || pendingVerification.email)
      .trim()
      .slice(0, 2)
      .toUpperCase();

    return (
      <div
        style={{
          minHeight: '100dvh',
          width: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          backgroundColor: 'var(--hig-bg-grouped)',
          color: 'var(--hig-label)',
          fontFamily: 'var(--iw-font-sans)',
          WebkitFontSmoothing: 'antialiased',
        }}
      >
        <header
          style={{
            width: '100%',
            maxWidth: 1060,
            margin: '0 auto',
            padding: 'calc(16px + env(safe-area-inset-top, 0px)) 20px 0',
            display: 'flex',
            alignItems: 'center',
            boxSizing: 'border-box',
          }}
        >
          <Link
            href="/signup"
            onClick={() => {
              try {
                sessionStorage.removeItem(PENDING_GOOGLE_EMAIL_OTP_KEY);
              } catch {
                // ignore
              }
            }}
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

        <main
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px 20px calc(44px + env(safe-area-inset-bottom, 0px))',
          }}
        >
          <div
            style={{
              width: '100%',
              maxWidth: 432,
              background: theme.isDark ? 'rgba(26, 30, 40, 0.88)' : 'var(--hig-surface)',
              backdropFilter: theme.isDark ? 'blur(20px) saturate(140%)' : undefined,
              WebkitBackdropFilter: theme.isDark ? 'blur(20px) saturate(140%)' : undefined,
              border: theme.isDark
                ? '1px solid rgba(255, 255, 255, 0.10)'
                : '1px solid var(--hig-separator)',
              borderRadius: 24,
              padding: 'clamp(28px, 5vw, 36px) clamp(22px, 5vw, 30px)',
              boxShadow: theme.isDark
                ? '0 24px 64px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.07)'
                : 'var(--hig-shadow-sheet)',
              display: 'flex',
              flexDirection: 'column',
              gap: 18,
            }}
          >
            {/* Verified Google Identity Pill */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                padding: '10px 12px',
                borderRadius: 16,
                background: 'var(--hig-surface-secondary)',
                border: '1px solid var(--hig-separator)',
              }}
            >
              {pendingVerification.picture ? (
                <img
                  src={pendingVerification.picture}
                  alt={pendingVerification.name || pendingVerification.email}
                  referrerPolicy="no-referrer"
                  style={{
                    width: 36,
                    height: 36,
                    borderRadius: 9999,
                    objectFit: 'cover',
                    flexShrink: 0,
                  }}
                />
              ) : (
                <div
                  style={{
                    width: 36,
                    height: 36,
                    borderRadius: 9999,
                    background: 'var(--hig-fill-secondary)',
                    color: 'var(--hig-label)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 13,
                    fontWeight: 650,
                    flexShrink: 0,
                  }}
                >
                  {initials}
                </div>
              )}
              <div style={{ minWidth: 0, flex: 1 }}>
                {pendingVerification.name && (
                  <div
                    style={{
                      fontSize: 14,
                      fontWeight: 600,
                      color: 'var(--hig-label)',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {pendingVerification.name}
                  </div>
                )}
                <div
                  style={{
                    fontSize: 12.5,
                    color: 'var(--hig-label-secondary)',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {pendingVerification.email}
                </div>
              </div>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  padding: '4px 9px',
                  borderRadius: 9999,
                  background: 'var(--hig-fill-secondary)',
                  color: 'var(--hig-label-secondary)',
                  flexShrink: 0,
                }}
              >
                Google
              </span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <h1
                style={{
                  margin: 0,
                  fontSize: 'clamp(24px, 5vw, 28px)',
                  fontWeight: 650,
                  letterSpacing: '-0.026em',
                  color: 'var(--hig-label)',
                  lineHeight: 1.15,
                }}
              >
                Confirm your email
              </h1>
              <p
                style={{
                  margin: 0,
                  fontSize: 14,
                  lineHeight: 1.5,
                  color: 'var(--hig-label-secondary)',
                }}
              >
                Enter the 6-digit code sent to <strong>{pendingVerification.email}</strong> to
                finish creating your iWallet account.
              </p>
            </div>

            {otpError && (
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
                {otpError}
              </div>
            )}

            {otpInfo && (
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
                {otpInfo}
              </div>
            )}

            <form
              onSubmit={handleVerifyCode}
              style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
            >
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                maxLength={6}
                placeholder={
                  pendingVerification.devCode
                    ? `Enter ${pendingVerification.devCode}`
                    : '6-digit code'
                }
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
                disabled={busy}
                style={{
                  width: '100%',
                  minHeight: 50,
                  padding: '11px 14px',
                  borderRadius: 14,
                  border: '1px solid var(--hig-separator)',
                  background: 'var(--hig-surface-secondary)',
                  color: 'var(--hig-label)',
                  fontFamily: 'var(--iw-font-mono)',
                  letterSpacing: '0.26em',
                  textAlign: 'center',
                  fontSize: 20,
                  fontWeight: 650,
                  outline: 'none',
                  boxSizing: 'border-box',
                }}
              />

              <button
                type="submit"
                disabled={busy || otpCode.length !== 6}
                className="iw-hig-btn-primary"
                style={{
                  width: '100%',
                  minHeight: 48,
                  padding: '0 18px',
                  borderRadius: 9999,
                  fontSize: 15,
                  fontWeight: 600,
                  cursor: busy ? 'wait' : otpCode.length === 6 ? 'pointer' : 'not-allowed',
                  opacity: otpCode.length === 6 ? 1 : 0.55,
                }}
              >
                {submittingOtp ? 'Confirming…' : 'Verify & Create Account'}
              </button>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  fontSize: 12.5,
                  color: 'var(--hig-label-secondary)',
                  paddingTop: 2,
                }}
              >
                <button
                  type="button"
                  disabled={busy || resendCooldownSec > 0}
                  onClick={() => void handleResendCode()}
                  style={{
                    background: 'none',
                    border: 'none',
                    padding: 0,
                    color:
                      resendCooldownSec > 0 ? 'var(--hig-label-tertiary)' : 'var(--hig-label)',
                    fontSize: 12.5,
                    fontWeight: 600,
                    cursor: resendCooldownSec > 0 || busy ? 'default' : 'pointer',
                  }}
                >
                  {resendingOtp
                    ? 'Sending…'
                    : resendCooldownSec > 0
                      ? `Resend code in ${resendCooldownSec}s`
                      : 'Resend 6-digit code'}
                </button>

                {pendingVerification.devCode && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setOtpCode(pendingVerification.devCode || '')}
                    style={{
                      background: 'var(--hig-fill-secondary)',
                      border: '1px solid var(--hig-separator)',
                      borderRadius: 9999,
                      padding: '4px 11px',
                      color: 'var(--hig-label)',
                      fontSize: 11.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Fill {pendingVerification.devCode}
                  </button>
                )}
              </div>
            </form>

            <div
              style={{
                borderTop: '1px solid var(--hig-separator)',
                paddingTop: 14,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                fontSize: 12.5,
                color: 'var(--hig-label-secondary)',
              }}
            >
              <span>Wrong email?</span>
              <Link
                href="/signup"
                onClick={() => {
                  try {
                    sessionStorage.removeItem(PENDING_GOOGLE_EMAIL_OTP_KEY);
                  } catch {
                    // ignore
                  }
                }}
                style={{
                  color: 'var(--hig-label)',
                  fontWeight: 600,
                  textDecoration: 'none',
                }}
              >
                Use another account
              </Link>
            </div>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div
      style={{
        minHeight: '100dvh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 18,
        padding: 24,
        background: 'var(--hig-bg-grouped)',
        color: 'var(--hig-label)',
        fontFamily: 'var(--iw-font-sans)',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 400,
          background: 'var(--hig-surface)',
          border: '1px solid rgba(255, 69, 58, 0.3)',
          borderRadius: 24,
          padding: '28px 24px',
          boxShadow: 'var(--hig-shadow-sheet)',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          textAlign: 'center',
          gap: 14,
        }}
      >
        <div style={{ fontSize: 17, fontWeight: 650, color: 'var(--hig-red)' }}>
          Couldn&apos;t Sign In
        </div>
        <div style={{ fontSize: 13.5, color: 'var(--hig-label-secondary)', lineHeight: 1.5 }}>
          {authError}
        </div>
        <Link
          href="/login"
          className="iw-hig-btn-primary"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            minHeight: 44,
            padding: '0 22px',
            borderRadius: 9999,
            fontSize: 14,
            fontWeight: 600,
            textDecoration: 'none',
          }}
        >
          Back to Log in
        </Link>
      </div>
    </div>
  );
}
