'use client';

import { useEffect } from 'react';

/**
 * Registers the financial-grade iWallet PWA service worker (`/sw.js`) silently
 * on HTTPS origins and localhost so browsers enable native "Install iWallet"
 * and iOS/Android standalone home-screen app mode without overlaying banners.
 */
export default function PwaRegistrar() {
  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
    const isLocal =
      window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1';
    if (window.location.protocol !== 'https:' && !isLocal) return;

    const register = () => {
      void navigator.serviceWorker
        .register('/sw.js', { scope: '/', updateViaCache: 'none' })
        .catch(() => {
          // Non-fatal in private browsing or restricted WebViews
        });
    };

    if (document.readyState === 'complete') {
      register();
    } else {
      window.addEventListener('load', register, { once: true });
      return () => window.removeEventListener('load', register);
    }
  }, []);

  return null;
}
