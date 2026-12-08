'use client';

import React, { useEffect, useState } from 'react';
import DocLandingView from './doc/DocLandingView';
import TransactStudioClientLoader from './components/TransactStudioClientLoader';
import ThemeBootScreen from './components/ThemeBootScreen';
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
    return <ThemeBootScreen />;
  }

  // Authenticated users render the Studio directly at `/`
  if (authState === 'authenticated') {
    return <TransactStudioClientLoader initialView="hub" />;
  }

  // Unauthenticated home uses the `/doc` interactive experience directly
  return <DocLandingView isHome />;
}
