'use client';

import React, { useEffect, useState } from 'react';
import DocLandingView from './doc/DocLandingView';
import TransactStudioClientLoader from './components/TransactStudioClientLoader';
import { getStoredGoogleSession } from './lib/googleAuth';

export default function RootPage() {
  const [authState, setAuthState] = useState<'checking' | 'authenticated' | 'unauthenticated'>(
    'checking'
  );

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

  // Prevent flash while hydrating localStorage auth state
  if (authState === 'checking') {
    return (
      <div
        style={{
          minHeight: '100dvh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#0a0a0a',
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
            width: 38,
            height: 38,
            borderRadius: '50%',
            border: '2px solid rgba(255, 255, 255, 0.14)',
            borderTopColor: '#ffffff',
            animation: 'iwalletSpinOuter 0.85s linear infinite',
          }}
        />
      </div>
    );
  }

  // Authenticated users render the Studio directly at `/`
  if (authState === 'authenticated') {
    return <TransactStudioClientLoader initialView="hub" />;
  }

  // Unauthenticated home uses the `/doc` interactive experience directly
  return <DocLandingView isHome />;
}
