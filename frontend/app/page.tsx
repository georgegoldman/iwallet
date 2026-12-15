'use client';

import React, { useEffect, useState } from 'react';
import DocLandingView from './doc/DocLandingView';
import ThemeBootScreen from './components/ThemeBootScreen';
import TransactStudioClientLoader from './components/TransactStudioClientLoader';
import { getStoredGoogleSession } from './lib/googleAuth';

export default function RootPage() {
  const [authState, setAuthState] = useState<'checking' | 'authenticated' | 'unauthenticated'>(
    () => {
      if (typeof window === 'undefined') return 'checking';
      const hasHashToken = window.location.hash.includes('id_token=');
      const stored = getStoredGoogleSession();
      return stored || hasHashToken ? 'authenticated' : 'unauthenticated';
    }
  );

  useEffect(() => {
    const syncAuth = () => {
      const hasHashToken =
        typeof window !== 'undefined' && window.location.hash.includes('id_token=');
      const stored = getStoredGoogleSession();
      const isAuthed = Boolean(stored || hasHashToken);
      if (typeof document !== 'undefined') {
        document.documentElement.dataset.hasSession = isAuthed ? '1' : '0';
      }
      setAuthState(isAuthed ? 'authenticated' : 'unauthenticated');
    };

    syncAuth();

    window.addEventListener('iwallet-session-changed', syncAuth);
    window.addEventListener('storage', syncAuth);
    return () => {
      window.removeEventListener('iwallet-session-changed', syncAuth);
      window.removeEventListener('storage', syncAuth);
    };
  }, []);

  if (authState === 'checking') {
    return <ThemeBootScreen variant="studio" />;
  }

  // Authenticated users render the Studio directly at `/`
  if (authState === 'authenticated') {
    return <TransactStudioClientLoader initialView="hub" />;
  }

  // Unauthenticated home renders `/doc` landing view directly (never the Studio chat shimmer)
  return <DocLandingView isHome />;
}
