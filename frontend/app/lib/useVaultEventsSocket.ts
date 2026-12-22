'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ensureBackendSessionToken } from './backendFetch';
import { getBackendBaseUrl } from './googleAuth';

export interface VaultBalanceSnapshotPayload {
  hasIWallet: boolean;
  identityId: string;
  agentName: string | null;
  suinsName: string | null;
  owner: string | null;
  userOwnerAddress: string | null;
  identityHashHex: string | null;
  objectType: string | null;
  activePolicy: {
    budgetCapMist: string;
    budgetCapSui: number;
    amountSpentMist: string;
    amountSpentSui: number;
    remainingMist: string;
    allowRecipients: string[];
    expirationMs: number;
    isExpired: boolean;
  } | null;
  sui: {
    symbol: 'SUI';
    coinType: string;
    balanceMist: string;
    stagedMist: string;
    receivingMist: string;
    totalAvailableSui: number;
    balanceSui: number;
    formattedBalance: string;
    coinObjectIds: string[];
  };
  usdc: {
    symbol: 'USDC';
    name: string;
    coinType: string;
    decimals: number;
    balanceRaw: string;
    stagedRaw: string;
    receivingRaw: string;
    balanceHuman: number;
    stagedHuman: number;
    receivingHuman: number;
    balanceFormatted: string;
    formattedBalance: string;
    coinObjectIds: string[];
  };
  tokens: Array<{
    symbol: string;
    name: string;
    coinType: string;
    balanceRaw: string;
    stagedRaw: string;
    receivingRaw: string;
    balanceFormatted: string;
    coinObjectIds: string[];
  }>;
  updatedAt: string;
}

export interface VaultLiveSocketEvent {
  kind: 'BAG_DEPOSIT' | 'BAG_WITHDRAW' | 'POLICY_UPDATED' | 'IDENTITY_CREATED';
  moveEventName:
    | 'VaultDepositEvent'
    | 'AgentExecutionEvent'
    | 'OwnerWithdrawEvent'
    | 'PolicyUpdatedEvent'
    | 'CoinPolicyUpdatedEvent'
    | 'IdentityCreated';
  identityId: string;
  txDigest: string;
  eventIndex: number;
  checkpoint: string | null;
  sender: string | null;
  coinType: string | null;
  symbol: string | null;
  amountRaw: string | null;
  amountFormatted: string | null;
  counterparty: string | null;
  budgetCapRaw: string | null;
  expirationMs: number | null;
  snapshot: VaultBalanceSnapshotPayload | null;
  suiPriceUsd: number | null;
  timestamp: string;
}

export interface SystemAlertSocketPayload {
  id: string;
  chain?: 'sui' | 'solana' | 'stellar';
  source:
    | 'solana_bg_cron'
    | 'solana_ai_agent'
    | 'solana_manual'
    | 'sui_bg_cron'
    | 'sui_ai_agent'
    | 'sui_manual'
    | 'stellar_bg_cron'
    | 'stellar_ai_agent'
    | 'stellar_manual'
    | 'system_bg';
  kind: 'daily_brief' | 'spike_alert' | 'treasury_alert' | 'system_notice';
  severity: 'info' | 'warning' | 'high';
  title: string;
  summary: string;
  body: string;
  createdAt: string;
  symbol?: string;
  change24hPct?: number | null;
  passedCount?: number;
  rejectedCount?: number;
  rejectedReasons?: Array<{
    name: string;
    poolUrl: string;
    code: string;
    reason: string;
  }>;
  primaryUrl?: string | null;
  deliveries?: {
    discord?: { attempted: boolean; ok: boolean; error?: string };
    telegram?: { attempted: boolean; ok: boolean; error?: string };
    wsClients?: number;
  };
}

export interface UseVaultEventsSocketOptions {
  enabled: boolean;
  identityId: string | null;
  onConnected?: (info: { isReconnect: boolean }) => void;
  onSnapshot?: (snapshot: VaultBalanceSnapshotPayload) => void;
  onVaultEvent?: (event: VaultLiveSocketEvent) => void;
  onChatUpdated?: (payload: {
    updatedAt?: string;
    source?: string;
    originSessionId?: string;
  }) => void;
  onSystemAlert?: (alert: SystemAlertSocketPayload) => void;
}

function resolveBackendWebSocketBaseUrl(): string {
  const httpBase = getBackendBaseUrl().replace(/\/$/, '');
  if (httpBase.startsWith('https://')) {
    return `wss://${httpBase.slice('https://'.length)}`;
  }
  if (httpBase.startsWith('http://')) {
    return `ws://${httpBase.slice('http://'.length)}`;
  }
  return 'ws://localhost:3001';
}

export function useVaultEventsSocket(options: UseVaultEventsSocketOptions) {
  const { enabled, identityId } = options;
  const [isConnected, setIsConnected] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const onConnectedRef = useRef(options.onConnected);
  const onSnapshotRef = useRef(options.onSnapshot);
  const onVaultEventRef = useRef(options.onVaultEvent);
  const onChatUpdatedRef = useRef(options.onChatUpdated);
  const onSystemAlertRef = useRef(options.onSystemAlert);
  const latestIdentityRef = useRef<string | null>(identityId);
  const hasConnectedOnceRef = useRef(false);

  onConnectedRef.current = options.onConnected;
  onSnapshotRef.current = options.onSnapshot;
  onVaultEventRef.current = options.onVaultEvent;
  onChatUpdatedRef.current = options.onChatUpdated;
  onSystemAlertRef.current = options.onSystemAlert;
  latestIdentityRef.current = identityId;

  const nudgeVaultStaging = useCallback((overrideIdentityId?: string) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(
      JSON.stringify({
        type: 'nudge_stage',
        identityId: overrideIdentityId || latestIdentityRef.current || undefined,
      })
    );
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !enabled) {
      setIsConnected(false);
      return;
    }

    let disposed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let attempt = 0;

    const clearTimers = () => {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
    };

    const connect = async () => {
      if (disposed) return;
      clearTimers();

      const token = await ensureBackendSessionToken(getBackendBaseUrl()).catch(() => null);
      if (disposed) return;
      if (!token) {
        const waitMs = Math.min(20_000, 3_000 * Math.pow(1.6, attempt++));
        reconnectTimer = setTimeout(() => void connect(), waitMs);
        return;
      }

      const wsBase = resolveBackendWebSocketBaseUrl();
      const qs = new URLSearchParams();
      if (token) {
        qs.set('token', token);
      }
      if (latestIdentityRef.current) {
        qs.set('identityId', latestIdentityRef.current);
      }

      let ws: WebSocket;
      try {
        ws = new WebSocket(`${wsBase}/ws/vault-events?${qs.toString()}`);
      } catch {
        const waitMs = Math.min(20_000, 2_000 * Math.pow(1.6, attempt++));
        reconnectTimer = setTimeout(() => void connect(), waitMs);
        return;
      }
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed) {
          ws.close();
          return;
        }
        attempt = 0;
        const isReconnect = hasConnectedOnceRef.current;
        hasConnectedOnceRef.current = true;
        setIsConnected(true);
        onConnectedRef.current?.({ isReconnect });
        if (latestIdentityRef.current) {
          ws.send(
            JSON.stringify({
              type: 'watch_vault',
              identityId: latestIdentityRef.current,
            })
          );
        }
        pingTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 25_000);
      };

      ws.onmessage = (evt) => {
        if (disposed || typeof evt.data !== 'string') return;
        try {
          const msg = JSON.parse(evt.data);
          if (
            (msg.type === 'vault_connected' || msg.type === 'vault_snapshot') &&
            msg.snapshot &&
            typeof msg.snapshot === 'object'
          ) {
            onSnapshotRef.current?.(msg.snapshot as VaultBalanceSnapshotPayload);
          } else if (msg.type === 'vault_event' && msg.event && typeof msg.event === 'object') {
            const eventPayload = msg.event as VaultLiveSocketEvent;
            if (eventPayload.snapshot) {
              onSnapshotRef.current?.(eventPayload.snapshot);
            }
            onVaultEventRef.current?.(eventPayload);
          } else if (msg.type === 'chat_updated') {
            onChatUpdatedRef.current?.({
              updatedAt: typeof msg.updatedAt === 'string' ? msg.updatedAt : undefined,
              source: typeof msg.source === 'string' ? msg.source : undefined,
              originSessionId:
                typeof msg.originSessionId === 'string' ? msg.originSessionId : undefined,
            });
          } else if (msg.type === 'system_alert' && msg.alert && typeof msg.alert === 'object') {
            const alertPayload = msg.alert as SystemAlertSocketPayload;
            onSystemAlertRef.current?.(alertPayload);
            try {
              window.dispatchEvent(
                new CustomEvent('iwallet:system-alert', { detail: alertPayload })
              );
            } catch {
              // ignore CustomEvent dispatch errors
            }
          }
        } catch {
          // ignore malformed JSON
        }
      };

      ws.onclose = () => {
        setIsConnected(false);
        if (pingTimer) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        if (disposed) return;
        const waitMs = Math.min(20_000, 1_500 * Math.pow(1.7, attempt++));
        reconnectTimer = setTimeout(() => void connect(), waitMs);
      };

      ws.onerror = () => {
        // handled in onclose
      };
    };

    void connect();

    const handleResume = () => {
      if (disposed) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const cur = wsRef.current;
      if (!cur || cur.readyState === WebSocket.CLOSED) {
        attempt = 0;
        void connect();
      } else if (cur.readyState === WebSocket.OPEN && latestIdentityRef.current) {
        cur.send(
          JSON.stringify({
            type: 'nudge_stage',
            identityId: latestIdentityRef.current,
          })
        );
      }
    };

    const handleSessionChanged = () => {
      if (disposed) return;
      const cur = wsRef.current;
      if (!cur || cur.readyState === WebSocket.CLOSED) {
        attempt = 0;
        void connect();
      }
    };

    window.addEventListener('online', handleResume);
    window.addEventListener('iwallet-session-changed', handleSessionChanged);
    document.addEventListener('visibilitychange', handleResume);

    return () => {
      disposed = true;
      window.removeEventListener('online', handleResume);
      window.removeEventListener('iwallet-session-changed', handleSessionChanged);
      document.removeEventListener('visibilitychange', handleResume);
      clearTimers();
      if (wsRef.current) {
        try {
          wsRef.current.close(1000, 'Component unmounted');
        } catch {
          // ignore
        }
        wsRef.current = null;
      }
      setIsConnected(false);
    };
  }, [enabled, identityId]);

  return {
    isConnected,
    nudgeVaultStaging,
  };
}
