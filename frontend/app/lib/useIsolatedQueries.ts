'use client';

import { useQuery } from '@tanstack/react-query';
import { backendFetch } from './backendFetch';
import {
  fetchAccountHoldings,
  getBackendBaseUrl,
  verifyIIdentityOnChain,
} from './googleAuth';

/**
 * Canonical TanStack Query key factory ensuring EVERY async query is strictly partitioned
 * by `[domain, userId, sessionId, ...extra]` so stale data from another user or session
 * can never collide or leak across renders.
 */
export const isolatedQueryKeys = {
  agentSession: (userId: string | null, sessionId: string) =>
    ['agent-session', userId || 'anon', sessionId] as const,
  walletBalance: (userId: string | null, sessionId: string, vaultId?: string | null) =>
    ['wallet-balance', userId || 'anon', sessionId, vaultId || 'none'] as const,
  agentPortfolio: (userId: string | null, sessionId: string, vaultId?: string | null) =>
    ['agent-portfolio', userId || 'anon', sessionId, vaultId || 'none'] as const,
  vaultPolicies: (userId: string | null, sessionId: string, vaultId?: string | null) =>
    ['vault-policies', userId || 'anon', sessionId, vaultId || 'none'] as const,
  userRecords: (userId: string | null, sessionId: string, vaultId?: string | null) =>
    ['user-records', userId || 'anon', sessionId, vaultId || 'none'] as const,
  voicePersona: (userId: string | null, sessionId: string) =>
    ['voice-persona', userId || 'anon', sessionId] as const,
};

export function useIsolatedWalletBalanceQuery(
  userId: string | null,
  sessionId: string,
  vaultId?: string | null
) {
  return useQuery({
    queryKey: isolatedQueryKeys.walletBalance(userId, sessionId, vaultId),
    enabled: Boolean(userId && sessionId && vaultId && vaultId.startsWith('0x')),
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    queryFn: async () => {
      if (!vaultId) return null;
      return verifyIIdentityOnChain(vaultId, { force: true });
    },
  });
}

export function useIsolatedAgentPortfolioQuery(
  userId: string | null,
  sessionId: string,
  vaultId?: string | null
) {
  return useQuery({
    queryKey: isolatedQueryKeys.agentPortfolio(userId, sessionId, vaultId),
    enabled: Boolean(userId && sessionId && vaultId && vaultId.startsWith('0x')),
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const qs = vaultId ? `?address=${encodeURIComponent(vaultId)}` : '';
      const res = await backendFetch(`${getBackendBaseUrl()}/api/agent-portfolio${qs}`, {
        cache: 'no-store',
      });
      if (!res.ok) return null;
      const data = await res.json();
      return data?.ok ? data : null;
    },
  });
}

export function useIsolatedVaultPoliciesQuery(
  userId: string | null,
  sessionId: string,
  vaultId?: string | null,
  enabledExtra = true
) {
  return useQuery({
    queryKey: isolatedQueryKeys.vaultPolicies(userId, sessionId, vaultId),
    enabled: Boolean(userId && sessionId && vaultId && enabledExtra),
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    queryFn: async () => fetchAccountHoldings(),
  });
}

export function useIsolatedVoicePersonaQuery(userId: string | null, sessionId: string) {
  return useQuery({
    queryKey: isolatedQueryKeys.voicePersona(userId, sessionId),
    enabled: Boolean(userId && sessionId),
    staleTime: 0,
    refetchOnMount: 'always',
    queryFn: async () => {
      const res = await backendFetch(`${getBackendBaseUrl()}/api/live-voice/persona`, {
        cache: 'no-store',
      });
      if (!res.ok) return null;
      const data = await res.json();
      if (!data?.ok) return null;
      return {
        persona: data.persona || null,
        voiceSettings: data.voiceSettings || null,
      };
    },
  });
}
