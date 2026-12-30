'use client';

import React, { useEffect, useState } from 'react';
import HomeLandingView from './components/HomeLandingView';
import TransactStudioClientLoader from './components/TransactStudioClientLoader';
import { getStoredGoogleSession } from './lib/googleAuth';

export default function RootPage() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);

  useEffect(() => {
    const syncAuth = () => {
      const hasHashToken =
        typeof window !== 'undefined' && window.location.hash.includes('id_token=');
      const stored = getStoredGoogleSession();
      const isAuthed = Boolean(stored || hasHashToken);
      if (typeof document !== 'undefined') {
        document.documentElement.dataset.hasSession = isAuthed ? '1' : '0';
      }
      setIsAuthenticated(isAuthed);
    };

    syncAuth();

    window.addEventListener('iwallet-session-changed', syncAuth);
    window.addEventListener('storage', syncAuth);
    return () => {
      window.removeEventListener('iwallet-session-changed', syncAuth);
      window.removeEventListener('storage', syncAuth);
    };
  }, []);

  // Authenticated users render the Studio directly at `/`
  if (isAuthenticated) {
    return <TransactStudioClientLoader initialView="hub" />;
  }

  // Unauthenticated visitors render HomeLandingView immediately with zero chat shimmer flash
  // (logged-in sessions are pre-paint hidden by `html[data-has-session="1"] .iws-home-gate`)
  return (
    <div className="iws-home-gate">
      <HomeLandingView />
    </div>
  );
}
