'use client';

import React, { useCallback, useState } from 'react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { SessionStoreProvider, useSessionStoreApi } from './lib/sessionStore';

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
    <QueryClientProvider client={queryClient}>
      <SessionStoreProvider>{children}</SessionStoreProvider>
    </QueryClientProvider>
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
