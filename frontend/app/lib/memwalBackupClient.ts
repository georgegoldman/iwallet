'use client';

import { backendFetch } from './backendFetch';
import { getBackendBaseUrl, type PreparedOwnerDirectSend } from './googleAuth';

export type MemWalBackupFrequencyClient = 'off' | 'daily' | 'weekly' | 'monthly';

export interface MemWalBackupConfigClient {
  frequency: MemWalBackupFrequencyClient;
  preferredHourUtc: number;
  paymentAsset: string;
  includeMemory: boolean;
  autoConvertToWal: boolean;
  updatedAtMs: number;
}

export interface MemWalBackupAssetOptionClient {
  symbol: string;
  name: string;
  coinType: string;
  decimals: number;
  availableHuman: number;
  availableRaw: string;
  formattedBalance: string;
  assetPriceUsd: number;
  requiredHuman: number;
  requiredRaw: string;
  walEquivalent: number;
  conversionFeePct: number;
  conversionRoute: string;
  canAfford: boolean;
  isDirectWal: boolean;
}

export interface MemWalBackupEstimateClient {
  totalThreads: number;
  totalMessages: number;
  totalSegments: number;
  memoryItemCount: number;
  compressedBytes: number;
  encodedWalrusBytes: number;
  storageUnitsMb: number;
  retentionEpochs: number;
  walPerMbPerEpoch: number;
  walWriteFeePerMb: number;
  walRequiredPerBackup: number;
  walPriceUsd: number;
  estimatedUsdPerBackup: number;
  recommendedAsset: string;
  options: MemWalBackupAssetOptionClient[];
}

export interface MemWalBackupRunRecordClient {
  id: string;
  createdAtMs: number;
  trigger: 'manual' | 'scheduled';
  status: 'completed' | 'needs_topup' | 'failed';
  walrusStatus: 'committed_walrus' | 'staged_durable' | 'skipped';
  threadsCount: number;
  messagesCount: number;
  memoryItemCount: number;
  compressedBytes: number;
  encodedWalrusBytes: number;
  storageUnitsMb: number;
  retentionEpochs: number;
  walCost: number;
  paidAsset: string;
  paidAmountHuman: string;
  conversionRoute: string;
  txDigest: string | null;
  suiscanUrl: string | null;
  memwalJobIds: string[];
  error?: string | null;
}

export interface MemWalBackupStatusClient {
  config: MemWalBackupConfigClient;
  estimate: MemWalBackupEstimateClient;
  reserve: {
    walCreditsBalance: number;
    estimatedBackupsRemaining: number;
    totalWalSpent: number;
    totalBackupsCompleted: number;
    lastTopUpAtMs: number | null;
    lastTopUpAsset: string | null;
    lastTopUpAmountHuman: string | null;
    lastTopUpTxDigest: string | null;
  };
  schedule: {
    lastBackupAtMs: number | null;
    nextBackupAtMs: number | null;
    lastBackupStatus: 'completed' | 'needs_topup' | 'failed' | 'idle';
    lastBackupError: string | null;
    memwalAccountId: string | null;
    memwalNamespace: string | null;
    settlementTreasuryAddress: string;
  };
  history: MemWalBackupRunRecordClient[];
}

export interface MemWalBackupPaymentQuoteClient {
  mode: 'backup_now' | 'topup_reserve';
  backupCount: number;
  walAmount: number;
  walPriceUsd: number;
  estimatedUsd: number;
  asset: string;
  assetSymbol: string;
  coinType: string;
  decimals: number;
  assetPriceUsd: number;
  paymentAmountHuman: number;
  paymentAmountFormatted: string;
  paymentAmountRaw: string;
  conversionFeePct: number;
  conversionRoute: string;
  isDirectWal: boolean;
}

export function formatBackupBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(mb >= 10 ? 1 : 2)} MB`;
}

export function formatFrequencyLabel(freq: MemWalBackupFrequencyClient): string {
  if (freq === 'daily') return 'Daily';
  if (freq === 'weekly') return 'Weekly';
  if (freq === 'monthly') return 'Monthly';
  return 'Off';
}

export function formatBackupTimestamp(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return 'Never';
  const d = new Date(ms);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const timeStr = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (sameDay) return `Today at ${timeStr}`;
  const tomorrow = new Date(now.getTime() + 86_400_000);
  const isTomorrow =
    d.getFullYear() === tomorrow.getFullYear() &&
    d.getMonth() === tomorrow.getMonth() &&
    d.getDate() === tomorrow.getDate();
  if (isTomorrow) return `Tomorrow at ${timeStr}`;
  const yesterday = new Date(now.getTime() - 86_400_000);
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate();
  if (isYesterday) return `Yesterday at ${timeStr}`;
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ` at ${timeStr}`;
}

export function formatUtcHourLabel(hourUtc: number): string {
  const safe = Math.max(0, Math.min(23, Math.floor(hourUtc || 0)));
  const d = new Date(Date.UTC(2026, 0, 1, safe, 0, 0));
  const local = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return `${local} (${String(safe).padStart(2, '0')}:00 UTC)`;
}

export async function fetchMemWalBackupStatus(): Promise<MemWalBackupStatusClient> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/chat/memwal/backup/status`, {
    method: 'GET',
    cache: 'no-store',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) {
    throw new Error(String(data?.error || `Failed to load MemWal backup status (HTTP ${res.status})`));
  }
  return data as MemWalBackupStatusClient;
}

export async function updateMemWalBackupConfig(patch: {
  frequency?: MemWalBackupFrequencyClient;
  preferredHourUtc?: number;
  paymentAsset?: string;
  includeMemory?: boolean;
}): Promise<MemWalBackupStatusClient> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/chat/memwal/backup/config`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) {
    throw new Error(String(data?.error || `Failed to update backup settings (HTTP ${res.status})`));
  }
  return data as MemWalBackupStatusClient;
}

export async function prepareMemWalBackupPayment(params: {
  asset: string;
  backupCount: number;
  mode: 'backup_now' | 'topup_reserve';
}): Promise<{
  quote: MemWalBackupPaymentQuoteClient;
  preparedSend: PreparedOwnerDirectSend;
}> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/chat/memwal/backup/payment/prepare`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) {
    throw new Error(String(data?.error || `Could not prepare backup payment (HTTP ${res.status})`));
  }
  return {
    quote: data.quote as MemWalBackupPaymentQuoteClient,
    preparedSend: data.preparedSend as PreparedOwnerDirectSend,
  };
}

export async function executeMemWalBackupPayment(params: {
  sendTicket: string;
  txBytesBase64: string;
  passkeySignature: string;
  quote: MemWalBackupPaymentQuoteClient;
}): Promise<{
  txDigest: string;
  suiscanUrl: string | null;
  walCredited: number;
  paidAsset: string;
  paidAmountHuman: string;
  conversionRoute: string;
  backupRun: MemWalBackupRunRecordClient | null;
  status: MemWalBackupStatusClient;
}> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/chat/memwal/backup/payment/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) {
    throw new Error(String(data?.error || `Backup payment failed (HTTP ${res.status})`));
  }
  return data;
}

export async function runMemWalBackupNow(): Promise<
  | { ok: true; run: MemWalBackupRunRecordClient; status: MemWalBackupStatusClient }
  | {
      ok: false;
      needsPayment: true;
      walRequired: number;
      walReserveBalance: number;
      shortfallWal: number;
      status: MemWalBackupStatusClient;
    }
> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/chat/memwal/backup/run-now`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(String(data?.error || `Backup failed (HTTP ${res.status})`));
  }
  return data;
}
