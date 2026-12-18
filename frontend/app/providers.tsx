'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { normalizeBackendOrigin } from './lib/backendUrl';
import { SessionStoreProvider, useSessionStoreApi } from './lib/sessionStore';
import PwaRegistrar from './components/PwaRegistrar';
import {
  getStudioTheme,
  getSystemStudioThemeMode,
  loadStudioThemePreference,
  resolveStudioThemeMode,
  saveStudioThemePreference,
  type StudioThemeMode,
  type StudioThemePreference,
  type StudioThemeTokens,
} from './lib/studioTheme';

interface StudioThemeContextValue {
  themePreference: StudioThemePreference;
  themeMode: StudioThemeMode;
  theme: StudioThemeTokens;
  setThemePreference: (preference: StudioThemePreference) => void;
  setThemeMode: (mode: StudioThemeMode) => void;
  toggleTheme: () => void;
}

const StudioThemeContext = createContext<StudioThemeContextValue>({
  themePreference: 'system',
  themeMode: 'light',
  theme: getStudioTheme('light'),
  setThemePreference: () => {},
  setThemeMode: () => {},
  toggleTheme: () => {},
});

function applyDocumentTheme(mode: StudioThemeMode, preference?: StudioThemePreference): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.theme = mode;
  if (preference) {
    root.dataset.themePref = preference;
  }
  root.style.colorScheme = mode;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) {
    meta.content = mode === 'dark' ? '#0b0b0d' : '#ffffff';
  }
}

export function StudioThemeProvider({ children }: { children: React.ReactNode }) {
  const [themePreference, setThemePreferenceState] = useState<StudioThemePreference>(() =>
    loadStudioThemePreference()
  );
  const [systemMode, setSystemMode] = useState<StudioThemeMode>(() => getSystemStudioThemeMode());

  const themeMode: StudioThemeMode =
    themePreference === 'system' ? systemMode : themePreference;

  useEffect(() => {
    const initialPref = loadStudioThemePreference();
    const initialSys = getSystemStudioThemeMode();
    setThemePreferenceState(initialPref);
    setSystemMode(initialSys);
    applyDocumentTheme(
      initialPref === 'system' ? initialSys : initialPref,
      initialPref
    );

    const syncSystemTheme = () => {
      const nextSys = getSystemStudioThemeMode();
      setSystemMode(nextSys);
      const curPref = loadStudioThemePreference();
      if (curPref === 'system') {
        applyDocumentTheme(nextSys, 'system');
      }
    };

    const mediaQuery =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;
    const onMediaChange = (e: MediaQueryListEvent) => {
      const nextSys: StudioThemeMode = e.matches ? 'dark' : 'light';
      setSystemMode(nextSys);
      const curPref = loadStudioThemePreference();
      if (curPref === 'system') {
        applyDocumentTheme(nextSys, 'system');
      }
    };
    if (mediaQuery) {
      if (typeof mediaQuery.addEventListener === 'function') {
        mediaQuery.addEventListener('change', onMediaChange);
      } else if (typeof mediaQuery.addListener === 'function') {
        mediaQuery.addListener(onMediaChange);
      }
    }

    const onVisibility = () => {
      if (document.visibilityState === 'visible') syncSystemTheme();
    };
    window.addEventListener('focus', syncSystemTheme);
    document.addEventListener('visibilitychange', onVisibility);

    const onStorage = (e: StorageEvent) => {
      if (e.key === 'iwallet:studio_theme:v1') {
        const nextPref: StudioThemePreference = e.newValue === 'dark' ? 'dark' : 'system';
        setThemePreferenceState(nextPref);
        applyDocumentTheme(resolveStudioThemeMode(nextPref), nextPref);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', syncSystemTheme);
      document.removeEventListener('visibilitychange', onVisibility);
      if (mediaQuery) {
        if (typeof mediaQuery.removeEventListener === 'function') {
          mediaQuery.removeEventListener('change', onMediaChange);
        } else if (typeof mediaQuery.removeListener === 'function') {
          mediaQuery.removeListener(onMediaChange);
        }
      }
    };
  }, []);

  const setThemePreference = useCallback((preference: StudioThemePreference) => {
    const normalized: StudioThemePreference = preference === 'dark' ? 'dark' : 'system';
    setThemePreferenceState(normalized);
    saveStudioThemePreference(normalized);
    const resolved = resolveStudioThemeMode(normalized);
    if (normalized === 'system') {
      setSystemMode(resolved);
    }
    applyDocumentTheme(resolved, normalized);
  }, []);

  const setThemeMode = useCallback(
    (mode: StudioThemeMode) => {
      setThemePreference(mode === 'dark' ? 'dark' : 'system');
    },
    [setThemePreference]
  );

  const toggleTheme = useCallback(() => {
    setThemePreference(themePreference === 'dark' ? 'system' : 'dark');
  }, [setThemePreference, themePreference]);

  const value = useMemo<StudioThemeContextValue>(
    () => ({
      themePreference,
      themeMode,
      theme: getStudioTheme(themeMode),
      setThemePreference,
      setThemeMode,
      toggleTheme,
    }),
    [themePreference, themeMode, setThemePreference, setThemeMode, toggleTheme]
  );

  return <StudioThemeContext.Provider value={value}>{children}</StudioThemeContext.Provider>;
}

export function useStudioTheme(): StudioThemeContextValue {
  return useContext(StudioThemeContext);
}

function ClientErrorReporter() {
  useEffect(() => {
    const sent = new Set<string>();
    const send = (payload: { kind: string; message: string; stack?: string }) => {
      try {
        const msg = String(payload.message || '').trim().slice(0, 400);
        if (!msg) return;
        const sig = `${payload.kind}|${msg}`;
        if (sent.has(sig)) return;
        sent.add(sig);
        if (sent.size > 40) sent.clear();
        const baseUrl =
          normalizeBackendOrigin(process.env.NEXT_PUBLIC_BACKEND_URL) || 'http://localhost:3001';
        const url = `${baseUrl}/api/telemetry/client-error`;
        const body = JSON.stringify({
          kind: payload.kind,
          message: msg,
          stack: payload.stack ? String(payload.stack).slice(0, 1200) : undefined,
          route: typeof window !== 'undefined' ? window.location.pathname : '',
        });
        if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
          // Use CORS-safelisted text/plain so cross-origin sendBeacon (Vercel -> Railway) isn't blocked;
          // backend parses JSON regardless of Content-Type.
          const blob = new Blob([body], { type: 'text/plain;charset=UTF-8' });
          navigator.sendBeacon(url, blob);
        } else {
          void fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body,
            keepalive: true,
          }).catch(() => {});
        }
      } catch {
        // never throw inside an error handler
      }
    };

    const onError = (event: ErrorEvent) => {
      const msg = event.message || event.error?.message || '';
      if (!msg || /ResizeObserver loop/i.test(msg)) return;
      send({
        kind: 'window_error',
        message: msg,
        stack: event.error?.stack || `${event.filename || ''}:${event.lineno || 0}:${event.colno || 0}`,
      });
    };

    const onRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason;
      const msg =
        reason instanceof Error
          ? reason.message
          : typeof reason === 'string'
            ? reason
            : '';
      if (!msg || /AbortError/i.test(msg)) return;
      send({
        kind: 'unhandled_rejection',
        message: msg,
        stack: reason instanceof Error ? reason.stack : undefined,
      });
    };

    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    };
  }, []);
  return null;
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 15_000,
            gcTime: 5 * 60_000,
            retry: 1,
            refetchOnWindowFocus: false,
          },
        },
      })
  );

  return (
    <StudioThemeProvider>
      <QueryClientProvider client={queryClient}>
        <ClientErrorReporter />
        <PwaRegistrar />
        <SessionStoreProvider>{children}</SessionStoreProvider>
      </QueryClientProvider>
    </StudioThemeProvider>
  );
}

/**
 * Atomically cancels in-flight queries, wipes the TanStack Query cache (`queryClient.clear()`),
 * and resets the per-tab Zustand Context store so stale data from a previous user or session
 * can NEVER render across logouts or account/wallet switches.
 */
export function useResetIsolationBoundary(): () => void {
  const queryClient = useQueryClient();
  const sessionStore = useSessionStoreApi();

  return useCallback(() => {
    void queryClient.cancelQueries();
    queryClient.clear();
    sessionStore.getState().resetSessionStore();
  }, [queryClient, sessionStore]);
}
