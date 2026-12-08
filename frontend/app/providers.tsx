'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { SessionStoreProvider, useSessionStoreApi } from './lib/sessionStore';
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

    const onStorage = (e: StorageEvent) => {
      if (e.key === 'iwallet:studio_theme:v1') {
        const nextPref: StudioThemePreference =
          e.newValue === 'dark' || e.newValue === 'light' || e.newValue === 'system'
            ? e.newValue
            : 'system';
        setThemePreferenceState(nextPref);
        applyDocumentTheme(resolveStudioThemeMode(nextPref), nextPref);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('storage', onStorage);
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
    setThemePreferenceState(preference);
    saveStudioThemePreference(preference);
    const resolved = resolveStudioThemeMode(preference);
    if (preference === 'system') {
      setSystemMode(resolved);
    }
    applyDocumentTheme(resolved, preference);
  }, []);

  const setThemeMode = useCallback(
    (mode: StudioThemeMode) => {
      setThemePreference(mode);
    },
    [setThemePreference]
  );

  const toggleTheme = useCallback(() => {
    setThemePreference(themeMode === 'light' ? 'dark' : 'light');
  }, [setThemePreference, themeMode]);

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
