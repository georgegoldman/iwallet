'use client';

import React, { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import {
  getStoredGoogleSession,
  processGoogleOAuthCallbackHash,
} from '../../lib/googleAuth';

export default function AuthCallbackPage() {
  const router = useRouter();

  useEffect(() => {
    let mounted = true;
    async function run() {
      const hash = window.location.hash || '';
      if (!hash.includes('id_token=')) {
        if (!mounted) return;
        router.replace('/');
        return;
      }

      try {
        const res = await processGoogleOAuthCallbackHash(hash);
        if (!mounted) return;
        if (res.receipt) {
          sessionStorage.setItem('iwallet_latest_receipt', JSON.stringify(res.receipt));
        }
        window.history.replaceState({}, document.title, window.location.pathname);
        router.replace('/');
      } catch {
        if (!mounted) return;
        // Preserve any valid existing localStorage session; only return to root
        void getStoredGoogleSession();
        router.replace('/');
      }
    }
    run();
    return () => {
      mounted = false;
    };
  }, [router]);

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
            border: '2.5px solid rgba(255, 148, 41, 0.14)',
            borderTopColor: '#ff9429',
            borderRightColor: 'rgba(255, 196, 112, 0.75)',
            animation: 'iwalletSpinOuter 0.9s cubic-bezier(0.5, 0.15, 0.5, 0.85) infinite',
            boxShadow: '0 0 28px rgba(255, 148, 41, 0.32)',
          }}
        />
        <div
          style={{
            position: 'absolute',
            inset: 11,
            borderRadius: '50%',
            border: '2px solid rgba(255, 255, 255, 0.08)',
            borderBottomColor: '#ffc470',
            animation: 'iwalletSpinInner 1.35s linear infinite',
          }}
        />
        <div
          style={{
            width: 12,
            height: 12,
            borderRadius: '50%',
            background: 'radial-gradient(circle, #fff7ed 0%, #ff9429 70%, transparent 100%)',
            boxShadow: '0 0 18px #ff9429',
            animation: 'iwalletCorePulse 1.2s ease-in-out infinite',
          }}
        />
      </div>
    </div>
  );
}
