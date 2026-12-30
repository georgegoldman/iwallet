'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import ThemeBootScreen from '../../components/ThemeBootScreen';
import {
  completeAppleCookieCallback,
  getStoredGoogleSession,
  processGoogleOAuthCallbackHash,
} from '../../lib/googleAuth';

const GENERIC_SIGN_IN_ERROR =
  "We couldn't complete sign-in right now. Please try again in a moment.";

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
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    async function run() {
      const searchParams = new URLSearchParams(window.location.search || '');
      const provider = (searchParams.get('provider') || '').trim().toLowerCase();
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
        if (!mounted) return;
        router.replace('/login');
        return;
      }

      try {
        await processGoogleOAuthCallbackHash(hash);
        if (!mounted) return;
        sessionStorage.removeItem('iwallet_latest_receipt');
        window.history.replaceState({}, document.title, window.location.pathname);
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

  if (!authError) {
    return <ThemeBootScreen label="Signing you in…" />;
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
        background: 'var(--iw-bg)',
        color: 'var(--iw-text)',
      }}
    >
      <div
        style={{
          maxWidth: 400,
          background: 'var(--iw-surface)',
          border: '1px solid rgba(244, 63, 94, 0.35)',
          borderRadius: 4,
          padding: '24px 22px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          textAlign: 'center',
          gap: 14,
        }}
      >
        <div style={{ fontSize: 15, fontWeight: 700, color: '#e11d48' }}>
          Couldn&apos;t Sign In
        </div>
        <div style={{ fontSize: 12.5, color: 'var(--iw-text-secondary)', lineHeight: 1.5 }}>
          {authError}
        </div>
        <Link
          href="/login"
          style={{
            background: '#111827',
            border: '1px solid #111827',
            color: '#ffffff',
            padding: '10px 20px',
            borderRadius: 2,
            fontSize: 12.5,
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
