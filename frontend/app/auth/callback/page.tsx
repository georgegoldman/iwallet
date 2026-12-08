'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import ThemeBootScreen from '../../components/ThemeBootScreen';
import {
  getStoredGoogleSession,
  processGoogleOAuthCallbackHash,
} from '../../lib/googleAuth';

export default function AuthCallbackPage() {
  const router = useRouter();
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    async function run() {
      const hash = window.location.hash || '';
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
        setAuthError(
          err instanceof Error
            ? err.message
            : 'Authentication verification failed. Please sign in again.'
        );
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
          borderRadius: 14,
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
            borderRadius: 10,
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
