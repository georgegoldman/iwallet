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

    // In local dev mode, unregister any previously installed SW & clear stale PWA caches
    // so Next.js dev unhashed `/_next/static/` chunks are never served stale across refreshes.
    if (process.env.NODE_ENV !== 'production' && isLocal) {
      void navigator.serviceWorker
        .getRegistrations()
        .then((regs) => Promise.all(regs.map((r) => r.unregister())))
        .catch(() => {});
      if ('caches' in window) {
        void caches
          .keys()
          .then((keys) =>
            Promise.all(
              keys.filter((k) => k.startsWith('iwallet-pwa-')).map((k) => caches.delete(k))
            )
          )
          .catch(() => {});
      }
      return;
    }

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
