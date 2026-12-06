'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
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
        background: '#0a0a0a',
        color: '#f5f5f5',
      }}
    >
      <style>{`
        @keyframes iwalletSpinOuter {
          0% { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }
        @keyframes iwalletSpinInner {
          0% { transform: rotate(360deg) scale(0.92); opacity: 0.65; }
          50% { transform: rotate(180deg) scale(1.06); opacity: 1; }
          100% { transform: rotate(0deg) scale(0.92); opacity: 0.65; }
        }
        @keyframes iwalletCorePulse {
          0%, 100% { transform: scale(0.85); opacity: 0.7; }
          50% { transform: scale(1.15); opacity: 1; }
        }
      `}</style>

      {authError ? (
        <div
          style={{
            maxWidth: 400,
            background: '#0e0e0e',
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
          <div style={{ fontSize: 15, fontWeight: 700, color: '#fda4af' }}>
            Couldn&apos;t Sign In
          </div>
          <div style={{ fontSize: 12.5, color: '#a3a3a3', lineHeight: 1.5 }}>
            {authError}
          </div>
          <Link
            href="/login"
            style={{
              background: '#ffffff',
              color: '#0a0a0a',
              padding: '10px 20px',
              borderRadius: 2,
              fontSize: 12.5,
              fontWeight: 500,
              textDecoration: 'none',
            }}
          >
            Back to Log in
          </Link>
        </div>
      ) : (
        <div
          style={{
            position: 'relative',
            width: 68,
            height: 68,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <div
            style={{
              position: 'absolute',
              inset: 0,
              borderRadius: '50%',
              border: '2px solid rgba(255, 255, 255, 0.14)',
              borderTopColor: '#ffffff',
              borderRightColor: 'rgba(255, 255, 255, 0.55)',
              animation: 'iwalletSpinOuter 0.9s cubic-bezier(0.5, 0.15, 0.5, 0.85) infinite',
              boxShadow: '0 0 24px rgba(255, 255, 255, 0.12)',
            }}
          />
          <div
            style={{
              position: 'absolute',
              inset: 11,
              borderRadius: '50%',
              border: '1.5px solid rgba(255, 255, 255, 0.08)',
              borderBottomColor: 'rgba(255, 255, 255, 0.7)',
              animation: 'iwalletSpinInner 1.35s linear infinite',
            }}
          />
          <div
            style={{
              width: 10,
              height: 10,
              borderRadius: '50%',
              background: 'radial-gradient(circle, #ffffff 0%, rgba(255,255,255,0.5) 70%, transparent 100%)',
              boxShadow: '0 0 14px rgba(255, 255, 255, 0.65)',
              animation: 'iwalletCorePulse 1.2s ease-in-out infinite',
            }}
          />
        </div>
      )}
    </div>
  );
}
