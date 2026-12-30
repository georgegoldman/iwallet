'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ShimmerListRows, ShimmerStatGrid } from './ShimmerSkeleton';
import {
  signSponsoredPasskeyTransaction,
  type PreparedOwnerDirectSend,
} from '../lib/googleAuth';
import {
  executeMemWalBackupPayment,
  fetchMemWalBackupStatus,
  formatBackupBytes,
  formatBackupTimestamp,
  formatFrequencyLabel,
  formatUtcHourLabel,
  prepareMemWalBackupPayment,
  runMemWalBackupNow,
  updateMemWalBackupConfig,
  type MemWalBackupAssetOptionClient,
  type MemWalBackupFrequencyClient,
  type MemWalBackupPaymentQuoteClient,
  type MemWalBackupStatusClient,
} from '../lib/memwalBackupClient';

interface MemWalBackupPanelProps {
  isOpen: boolean;
  isMobile?: boolean;
  passkeyPublicKey?: string | null;
  onRefreshBalances?: () => void | Promise<void>;
}

const FREQUENCY_OPTIONS: Array<{
  value: MemWalBackupFrequencyClient;
  label: string;
  caption: string;
}> = [
  { value: 'off', label: 'Off', caption: 'Manual only' },
  { value: 'daily', label: 'Daily', caption: 'Every day' },
  { value: 'weekly', label: 'Weekly', caption: 'Once a week' },
  { value: 'monthly', label: 'Monthly', caption: 'Once a month' },
];

const RESERVE_PACK_OPTIONS = [
  { count: 1, label: '1 Backup', sub: 'Single run' },
  { count: 7, label: '7 Backups', sub: '1 week daily' },
  { count: 30, label: '30 Backups', sub: '1 month daily' },
];

const PREFERRED_HOUR_CHOICES = [0, 2, 4, 6, 9, 12, 18, 21, 23];

function formatAssetQty(val: number, decimals: number): string {
  if (!Number.isFinite(val) || val <= 0) return '0';
  const places = Math.min(Math.max(2, decimals), 6);
  return val.toFixed(places).replace(/\.?0+$/, '');
}

export default function MemWalBackupPanel({
  isOpen,
  isMobile = false,
  passkeyPublicKey,
  onRefreshBalances,
}: MemWalBackupPanelProps) {
  const [status, setStatus] = useState<MemWalBackupStatusClient | null>(null);
  const [loading, setLoading] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [selectedAsset, setSelectedAsset] = useState<string>('SUI');
  const [packCount, setPackCount] = useState<number>(7);
  const [pendingPayment, setPendingPayment] = useState<{
    quote: MemWalBackupPaymentQuoteClient;
    preparedSend: PreparedOwnerDirectSend;
  } | null>(null);
  const [banner, setBanner] = useState<{
    kind: 'success' | 'error' | 'info';
    text: string;
    txUrl?: string | null;
  } | null>(null);
  const [showTopUpDrawer, setShowTopUpDrawer] = useState(false);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const next = await fetchMemWalBackupStatus();
      setStatus(next);
      setSelectedAsset((prev) => {
        if (next.config.paymentAsset && next.estimate.options.some((o) => o.symbol === next.config.paymentAsset)) {
          return next.config.paymentAsset;
        }
        if (prev && next.estimate.options.some((o) => o.symbol === prev)) {
          return prev;
        }
        return next.estimate.recommendedAsset || 'SUI';
      });
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not load MemWal backup details.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    void loadStatus();
  }, [isOpen, loadStatus]);

  const activeAssetOption: MemWalBackupAssetOptionClient | null = useMemo(() => {
    if (!status || !status.estimate.options.length) return null;
    return (
      status.estimate.options.find((o) => o.symbol === selectedAsset) ||
      status.estimate.options.find((o) => o.canAfford) ||
      status.estimate.options[0] ||
      null
    );
  }, [status, selectedAsset]);

  const handleConfigChange = async (patch: {
    frequency?: MemWalBackupFrequencyClient;
    preferredHourUtc?: number;
    paymentAsset?: string;
    includeMemory?: boolean;
  }) => {
    setSavingConfig(true);
    setBanner(null);
    setPendingPayment(null);
    try {
      const next = await updateMemWalBackupConfig(patch);
      setStatus(next);
      if (patch.paymentAsset) {
        setSelectedAsset(patch.paymentAsset);
      }
      if (patch.frequency && patch.frequency !== 'off') {
        const hasReserve = next.reserve.estimatedBackupsRemaining >= 1;
        setBanner({
          kind: 'info',
          text: hasReserve
            ? `${formatFrequencyLabel(patch.frequency)} MemWal backup enabled (${next.reserve.estimatedBackupsRemaining} backups funded in your WAL reserve).`
            : `${formatFrequencyLabel(patch.frequency)} backup schedule saved! Fund your WAL backup reserve below with ${next.config.paymentAsset} (or any coin you hold) so automatic backups run hands-free.`,
        });
        if (!hasReserve) {
          setShowTopUpDrawer(true);
        }
      } else if (patch.frequency === 'off') {
        setBanner({
          kind: 'info',
          text: 'Automatic MemWal backups paused. You can still tap Back Up Now anytime.',
        });
      }
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not update backup settings.',
      });
    } finally {
      setSavingConfig(false);
    }
  };

  const handlePreparePayment = async (
    mode: 'backup_now' | 'topup_reserve',
    count: number
  ) => {
    if (!activeAssetOption) {
      setBanner({
        kind: 'error',
        text: 'Add SUI, USDC, or WAL to your wallet first to pay for MemWal storage.',
      });
      return;
    }
    setBusyAction(mode === 'backup_now' ? 'Preparing backup payment…' : 'Preparing WAL reserve top-up…');
    setBanner(null);
    try {
      const prepared = await prepareMemWalBackupPayment({
        asset: activeAssetOption.symbol,
        backupCount: count,
        mode,
      });
      setPendingPayment(prepared);
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not prepare WAL conversion payment.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleBackUpNow = async () => {
    if (!status) return;
    setBanner(null);
    setPendingPayment(null);

    // If user already has WAL credits in reserve, run instant 1-click backup without Passkey popup!
    if (status.reserve.walCreditsBalance + 1e-7 >= status.estimate.walRequiredPerBackup) {
      setBusyAction('Backing up chats to MemWal…');
      try {
        const res = await runMemWalBackupNow();
        if (res.ok) {
          setStatus(res.status);
          setBanner({
            kind: 'success',
            text: `Backup complete! Saved ${res.run.threadsCount} chat${res.run.threadsCount === 1 ? '' : 's'} (${res.run.messagesCount} messages, ${formatBackupBytes(res.run.compressedBytes)}) using ${res.run.walCost} WAL from reserve.`,
          });
          return;
        }
        // Reserve fell slightly short due to growing chat size -> transition smoothly to 1-tap payment
        setStatus(res.status);
      } catch (err) {
        setBanner({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Backup failed.',
        });
        return;
      } finally {
        setBusyAction(null);
      }
    }

    // Reserve empty -> prepare 1-backup pay-with-any-asset Passkey authorization
    await handlePreparePayment('backup_now', 1);
  };

  const handleAuthorizePasskeyPayment = async () => {
    if (!pendingPayment) return;
    if (!passkeyPublicKey) {
      setBanner({
        kind: 'error',
        text: 'Passkey is required to authorize on-chain payment. Recover or enable your Passkey in Security settings first.',
      });
      return;
    }
    setBusyAction(
      pendingPayment.quote.mode === 'backup_now'
        ? 'Confirming with Passkey & backing up to MemWal…'
        : 'Confirming Passkey & converting to WAL credits…'
    );
    setBanner(null);
    try {
      const passkeySignature = await signSponsoredPasskeyTransaction(
        pendingPayment.preparedSend.txBytesBase64,
        passkeyPublicKey
      );
      const res = await executeMemWalBackupPayment({
        sendTicket: pendingPayment.preparedSend.sendTicket,
        txBytesBase64: pendingPayment.preparedSend.txBytesBase64,
        passkeySignature,
        quote: pendingPayment.quote,
      });
      setStatus(res.status);
      setPendingPayment(null);
      setShowTopUpDrawer(false);
      await onRefreshBalances?.();
      if (res.backupRun) {
        setBanner({
          kind: 'success',
          text: `Backup complete! Paid ${res.paidAmountHuman} (auto-converted to ${res.walCredited} WAL) and saved ${res.backupRun.threadsCount} chats (${res.backupRun.messagesCount} messages) to MemWal.`,
          txUrl: res.suiscanUrl,
        });
      } else {
        setBanner({
          kind: 'success',
          text: `Reserve funded! Paid ${res.paidAmountHuman} → credited ${res.walCredited} WAL (${res.status.reserve.estimatedBackupsRemaining} automatic backups ready).`,
          txUrl: res.suiscanUrl,
        });
      }
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Payment confirmation was cancelled or failed.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const packWalTotal = status
    ? Number((status.estimate.walRequiredPerBackup * packCount).toFixed(6))
    : 0;
  const packAssetTotal =
    activeAssetOption && status
      ? activeAssetOption.requiredHuman * packCount
      : 0;
  const packCanAfford =
    activeAssetOption && packAssetTotal > 0
      ? activeAssetOption.availableHuman >= packAssetTotal
      : false;

  return (
    <div
      style={{
        background: 'var(--hig-surface)',
        border: '1px solid var(--hig-separator)',
        borderRadius: 20,
        padding: isMobile ? 16 : 22,
        backdropFilter: 'blur(18px)',
        WebkitBackdropFilter: 'blur(18px)',
        display: 'flex',
        flexDirection: 'column',
        gap: 16,
      }}
    >
      {/* Header Row */}
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 11 }}>
          <div
            style={{
              width: 38,
              height: 38,
              borderRadius: 12,
              background: 'var(--hig-tint-soft)',
              border: '1px solid var(--hig-tint-border)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--hig-tint)',
              flexShrink: 0,
            }}
          >
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z" />
              <polyline points="12 13 12 17" />
              <polyline points="9.5 14.5 12 12 14.5 14.5" />
            </svg>
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 16, fontWeight: 700, color: 'var(--hig-label)' }}>
                MemWal Cloud Backup
              </span>
              {status && (
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 650,
                    padding: '2.5px 8px',
                    borderRadius: 999,
                    background:
                      status.config.frequency !== 'off'
                        ? 'var(--hig-green-soft)'
                        : 'rgba(255, 255, 255, 0.08)',
                    border:
                      status.config.frequency !== 'off'
                        ? '1px solid var(--hig-green-border)'
                        : '1px solid var(--hig-separator)',
                    color: status.config.frequency !== 'off' ? '#6ee7b7' : 'rgba(255, 247, 237, 0.65)',
                  }}
                >
                  {status.config.frequency === 'off'
                    ? 'Manual'
                    : `Auto · ${formatFrequencyLabel(status.config.frequency)}`}
                </span>
              )}
            </div>
            <div style={{ fontSize: 12.2, color: 'var(--hig-label-secondary)', marginTop: 3, lineHeight: 1.45 }}>
              Keep your chats and assistant memory safely backed up to encrypted Walrus storage — just like WhatsApp. Pay with any asset you hold; iWallet converts the exact WAL needed automatically.
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void loadStatus()}
          disabled={loading}
          style={{
            padding: '6px 11px',
            borderRadius: 10,
            border: '1px solid var(--hig-separator)',
            background: 'var(--hig-surface-secondary)',
            color: 'var(--hig-label-secondary)',
            fontSize: 11.5,
            fontWeight: 550,
            cursor: loading ? 'wait' : 'pointer',
          }}
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {/* Status Banner */}
      {banner && (
        <div
          style={{
            padding: '10px 13px',
            borderRadius: 12,
            fontSize: 12.5,
            lineHeight: 1.45,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
            background:
              banner.kind === 'success'
                ? 'var(--hig-green-soft)'
                : banner.kind === 'error'
                  ? 'rgba(244, 63, 94, 0.14)'
                  : 'rgba(251, 146, 60, 0.12)',
            border:
              banner.kind === 'success'
                ? '1px solid var(--hig-green-border)'
                : banner.kind === 'error'
                  ? '1px solid rgba(251, 113, 133, 0.42)'
                  : '1px solid rgba(251, 146, 60, 0.34)',
            color:
              banner.kind === 'success'
                ? '#a7f3d0'
                : banner.kind === 'error'
                  ? '#fecdd3'
                  : '#fed7aa',
          }}
        >
          <span>{banner.text}</span>
          {banner.txUrl && (
            <a
              href={banner.txUrl}
              target="_blank"
              rel="noreferrer"
              style={{
                color: '#ffffff',
                textDecoration: 'underline',
                fontWeight: 600,
                fontSize: 12,
                whiteSpace: 'nowrap',
              }}
            >
              View on Suiscan ↗
            </a>
          )}
        </div>
      )}

      {/* Loading Shimmer */}
      {loading && !status && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <ShimmerStatGrid cols={3} dark isMobile={isMobile} />
          <ShimmerListRows count={2} dark compact label="Loading backup status" />
        </div>
      )}

      {/* WhatsApp-Style Summary Metrics + Primary Back Up Now CTA */}
      {status && (
        <>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: isMobile ? '1fr' : 'repeat(3, minmax(0, 1fr))',
              gap: 10,
            }}
          >
            <div
              style={{
                padding: '12px 14px',
                borderRadius: 14,
                background: 'var(--hig-surface-secondary)',
                border: '1px solid var(--hig-separator)',
              }}
            >
              <div style={{ fontSize: 11, color: 'var(--hig-label-tertiary)', marginBottom: 4 }}>
                Last Backup
              </div>
              <div style={{ fontSize: 13.5, fontWeight: 650, color: 'var(--hig-label)' }}>
                {formatBackupTimestamp(status.schedule.lastBackupAtMs)}
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--hig-label-tertiary)', marginTop: 3 }}>
                {status.estimate.totalThreads} chat{status.estimate.totalThreads === 1 ? '' : 's'} ·{' '}
                {status.estimate.totalMessages.toLocaleString()} msgs ·{' '}
                {formatBackupBytes(status.estimate.compressedBytes)}
              </div>
            </div>

            <div
              style={{
                padding: '12px 14px',
                borderRadius: 14,
                background: 'var(--hig-surface-secondary)',
                border: '1px solid var(--hig-separator)',
              }}
            >
              <div style={{ fontSize: 11, color: 'var(--hig-label-tertiary)', marginBottom: 4 }}>
                Next Scheduled
              </div>
              <div style={{ fontSize: 13.5, fontWeight: 650, color: 'var(--hig-label)' }}>
                {status.config.frequency === 'off'
                  ? 'Off (Manual only)'
                  : formatBackupTimestamp(status.schedule.nextBackupAtMs)}
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--hig-label-tertiary)', marginTop: 3 }}>
                {status.config.frequency === 'off'
                  ? 'Choose Daily, Weekly, or Monthly below'
                  : `${formatFrequencyLabel(status.config.frequency)} · ${status.estimate.retentionEpochs}d Walrus retention`}
              </div>
            </div>

            <div
              style={{
                padding: '12px 14px',
                borderRadius: 14,
                background:
                  status.schedule.lastBackupStatus === 'needs_topup'
                    ? 'rgba(251, 191, 36, 0.1)'
                    : 'rgba(255, 255, 255, 0.04)',
                border:
                  status.schedule.lastBackupStatus === 'needs_topup'
                    ? '1px solid rgba(251, 191, 36, 0.35)'
                    : '1px solid var(--hig-separator)',
              }}
            >
              <div style={{ fontSize: 11, color: 'var(--hig-label-tertiary)', marginBottom: 4 }}>
                WAL Backup Reserve
              </div>
              <div style={{ fontSize: 13.5, fontWeight: 650, color: 'var(--hig-label)' }}>
                {status.reserve.walCreditsBalance.toFixed(4).replace(/\.?0+$/, '')} WAL
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--hig-label-tertiary)', marginTop: 3 }}>
                {status.reserve.estimatedBackupsRemaining > 0
                  ? `~${status.reserve.estimatedBackupsRemaining} automatic backup${status.reserve.estimatedBackupsRemaining === 1 ? '' : 's'} ready`
                  : 'Pay per backup or top up with any coin'}
              </div>
            </div>
          </div>

          {/* Primary Action Row (Back Up Now + Top Up Reserve) */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => void handleBackUpNow()}
              disabled={Boolean(busyAction)}
              style={{
                padding: '10px 18px',
                borderRadius: 12,
                border: 'none',
                background: '#fb3401',
                color: '#ffffff',
                fontSize: 13.5,
                fontWeight: 680,
                cursor: busyAction ? 'wait' : 'pointer',
                opacity: busyAction ? 0.72 : 1,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 7,
              }}
            >
              <span>{busyAction ? busyAction : 'Back Up Now'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setShowTopUpDrawer((v) => !v);
                setPendingPayment(null);
              }}
              disabled={Boolean(busyAction)}
              style={{
                padding: '10px 15px',
                borderRadius: 12,
                border: '1px solid var(--hig-separator)',
                background: showTopUpDrawer
                  ? 'var(--hig-tint-soft)'
                  : 'rgba(255, 255, 255, 0.05)',
                color: 'var(--hig-label)',
                fontSize: 13,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {showTopUpDrawer ? 'Hide Reserve Top-Up' : 'Fund Auto-Backup Reserve'}
            </button>

            <span style={{ fontSize: 12, color: 'var(--hig-label-secondary)' }}>
              Cost per backup:{' '}
              <strong style={{ color: 'var(--hig-label)' }}>
                {status.estimate.walRequiredPerBackup} WAL
              </strong>{' '}
              (~${status.estimate.estimatedUsdPerBackup.toFixed(4)})
              {activeAssetOption && !activeAssetOption.isDirectWal
                ? ` ≈ ${formatAssetQty(activeAssetOption.requiredHuman, activeAssetOption.decimals)} ${activeAssetOption.symbol}`
                : ''}
            </span>
          </div>

          {/* Inline 1-Tap Passkey Payment Confirmation Card */}
          {pendingPayment && (
            <div
              style={{
                padding: '14px 16px',
                borderRadius: 14,
                background: 'rgba(251, 52, 1, 0.1)',
                border: '1px solid var(--hig-tint-border)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--hig-label)' }}>
                Confirm MemWal Storage Payment ({pendingPayment.quote.mode === 'backup_now' ? 'Back Up Now' : `${pendingPayment.quote.backupCount}-Backup Reserve`})
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--hig-label-secondary)', lineHeight: 1.5 }}>
                You pay{' '}
                <strong style={{ color: '#ffffff' }}>
                  {pendingPayment.quote.paymentAmountFormatted}
                </strong>{' '}
                (≈ ${pendingPayment.quote.estimatedUsd.toFixed(4)}) → automatically converted to{' '}
                <strong style={{ color: 'var(--hig-green)' }}>
                  {pendingPayment.quote.walAmount} WAL
                </strong>{' '}
                for Walrus storage. Zero network gas fees — sponsored by iWallet.
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--hig-label-secondary)' }}>
                Route: {pendingPayment.quote.conversionRoute}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => void handleAuthorizePasskeyPayment()}
                  disabled={Boolean(busyAction)}
                  style={{
                    padding: '9px 16px',
                    borderRadius: 11,
                    border: 'none',
                    background: '#10b981',
                    color: '#042f2e',
                    fontSize: 13,
                    fontWeight: 750,
                    cursor: busyAction ? 'wait' : 'pointer',
                  }}
                >
                  {busyAction || 'Approve with Passkey'}
                </button>
                <button
                  type="button"
                  onClick={() => setPendingPayment(null)}
                  disabled={Boolean(busyAction)}
                  style={{
                    padding: '9px 14px',
                    borderRadius: 11,
                    border: '1px solid var(--hig-separator)',
                    background: 'transparent',
                    color: 'var(--hig-label-secondary)',
                    fontSize: 12.5,
                    cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* Reserve Top-Up Drawer (Pre-fund Daily / Weekly / Monthly automatic backups with ANY asset) */}
          {showTopUpDrawer && (
            <div
              style={{
                padding: '14px 16px',
                borderRadius: 14,
                background: 'var(--hig-surface-secondary)',
                border: '1px solid var(--hig-separator)',
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              <div>
                <div style={{ fontSize: 13, fontWeight: 680, color: 'var(--hig-label)' }}>
                  Pre-Fund Automatic Backups (No WAL Required)
                </div>
                <div style={{ fontSize: 12, color: 'var(--hig-label-secondary)', marginTop: 2 }}>
                  Load WAL backup credits once using {activeAssetOption?.symbol || 'SUI'} so your{' '}
                  {status.config.frequency === 'off'
                    ? 'scheduled'
                    : formatFrequencyLabel(status.config.frequency).toLowerCase()}{' '}
                  backups run automatically while you sleep.
                </div>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                  gap: 8,
                }}
              >
                {RESERVE_PACK_OPTIONS.map((pack) => {
                  const active = packCount === pack.count;
                  const packWal = Number(
                    (status.estimate.walRequiredPerBackup * pack.count).toFixed(4)
                  );
                  return (
                    <button
                      key={pack.count}
                      type="button"
                      onClick={() => setPackCount(pack.count)}
                      style={{
                        padding: '10px 10px',
                        borderRadius: 12,
                        border: active
                          ? '1.5px solid #fb3401'
                          : '1px solid var(--hig-separator)',
                        background: active
                          ? 'var(--hig-tint-soft)'
                          : 'rgba(255, 255, 255, 0.03)',
                        color: 'var(--hig-label)',
                        textAlign: 'left',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 2,
                      }}
                    >
                      <span style={{ fontSize: 13, fontWeight: 680 }}>{pack.label}</span>
                      <span style={{ fontSize: 11, color: 'var(--hig-label-secondary)' }}>
                        {pack.sub} · {packWal} WAL
                      </span>
                    </button>
                  );
                })}
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ fontSize: 12.2, color: 'var(--hig-label-secondary)' }}>
                  Total:{' '}
                  <strong style={{ color: '#ffffff' }}>
                    {activeAssetOption
                      ? `${formatAssetQty(packAssetTotal, activeAssetOption.decimals)} ${activeAssetOption.symbol}`
                      : `${packWalTotal} WAL`}
                  </strong>{' '}
                  → <strong style={{ color: 'var(--hig-green)' }}>{packWalTotal} WAL</strong> credits
                </div>
                <button
                  type="button"
                  onClick={() => void handlePreparePayment('topup_reserve', packCount)}
                  disabled={Boolean(busyAction) || !packCanAfford}
                  style={{
                    padding: '9px 15px',
                    borderRadius: 11,
                    border: 'none',
                    background: packCanAfford ? '#fb3401' : 'rgba(255, 255, 255, 0.12)',
                    color: packCanAfford ? '#ffffff' : 'rgba(255, 247, 237, 0.45)',
                    fontSize: 12.5,
                    fontWeight: 680,
                    cursor: packCanAfford ? 'pointer' : 'not-allowed',
                  }}
                >
                  {packCanAfford
                    ? `Convert ${activeAssetOption?.symbol || 'Asset'} & Fund ${packCount} Backups`
                    : `Insufficient ${activeAssetOption?.symbol || 'Balance'}`}
                </button>
              </div>
            </div>
          )}

          {/* WhatsApp-Style Backup Schedule Selector */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 12.5, fontWeight: 650, color: 'var(--hig-label)' }}>
              Auto-Backup Schedule
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: isMobile
                  ? 'repeat(2, minmax(0, 1fr))'
                  : 'repeat(4, minmax(0, 1fr))',
                gap: 8,
              }}
            >
              {FREQUENCY_OPTIONS.map((opt) => {
                const isSelected = status.config.frequency === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={savingConfig}
                    onClick={() => void handleConfigChange({ frequency: opt.value })}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 12,
                      border: isSelected
                        ? '1.5px solid #fb3401'
                        : '1px solid var(--hig-separator)',
                      background: isSelected
                        ? 'var(--hig-tint-soft)'
                        : 'rgba(255, 255, 255, 0.03)',
                      color: 'var(--hig-label)',
                      textAlign: 'left',
                      cursor: savingConfig ? 'wait' : 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 2,
                    }}
                  >
                    <span style={{ fontSize: 13.5, fontWeight: 680 }}>{opt.label}</span>
                    <span style={{ fontSize: 11, color: 'var(--hig-label-tertiary)' }}>
                      {opt.caption}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Preferred Time + Include Assistant Memory Toggle */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
                paddingTop: 2,
              }}
            >
              {status.config.frequency !== 'off' && (
                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 8,
                    fontSize: 12.2,
                    color: 'var(--hig-label-secondary)',
                  }}
                >
                  <span>Backup time:</span>
                  <select
                    value={status.config.preferredHourUtc}
                    disabled={savingConfig}
                    onChange={(e) =>
                      void handleConfigChange({ preferredHourUtc: Number(e.target.value) })
                    }
                    style={{
                      padding: '6px 10px',
                      borderRadius: 9,
                      background: 'var(--hig-fill-tertiary)',
                      border: '1px solid var(--hig-separator)',
                      color: 'var(--hig-label)',
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    {PREFERRED_HOUR_CHOICES.map((h) => (
                      <option key={h} value={h} style={{ background: '#141418', color: 'var(--hig-label)' }}>
                        {formatUtcHourLabel(h)}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 12.2,
                  color: 'var(--hig-label-secondary)',
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={status.config.includeMemory}
                  disabled={savingConfig}
                  onChange={(e) =>
                    void handleConfigChange({ includeMemory: e.target.checked })
                  }
                  style={{ accentColor: '#fb3401', width: 15, height: 15, cursor: 'pointer' }}
                />
                <span>
                  Include Assistant Memory ({status.estimate.memoryItemCount} saved items)
                </span>
              </label>
              <div style={{ fontSize: 11, color: 'var(--hig-label-tertiary)', lineHeight: 1.4 }}>
                On-chain watcher notifications auto-expire after 72 hours and are excluded from backups to save WAL.
              </div>
            </div>
          </div>

          {/* Pay With Any Asset (Auto-Converted to WAL) Selector */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'baseline',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <span style={{ fontSize: 12.5, fontWeight: 650, color: 'var(--hig-label)' }}>
                Pay With Any Asset (Auto-Converted to WAL)
              </span>
              <span style={{ fontSize: 11, color: 'var(--hig-label-tertiary)' }}>
                Est. {status.estimate.storageUnitsMb} MiB encoded · {status.estimate.walRequiredPerBackup} WAL / backup
              </span>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: isMobile
                  ? '1fr'
                  : 'repeat(auto-fill, minmax(175px, 1fr))',
                gap: 8,
              }}
            >
              {status.estimate.options.map((opt) => {
                const isSelected = activeAssetOption?.symbol === opt.symbol;
                return (
                  <button
                    key={opt.coinType}
                    type="button"
                    onClick={() => {
                      setSelectedAsset(opt.symbol);
                      setPendingPayment(null);
                      if (opt.symbol !== status.config.paymentAsset) {
                        void handleConfigChange({ paymentAsset: opt.symbol });
                      }
                    }}
                    style={{
                      padding: '10px 12px',
                      borderRadius: 12,
                      border: isSelected
                        ? '1.5px solid #fb3401'
                        : '1px solid rgba(255, 255, 255, 0.1)',
                      background: isSelected
                        ? 'var(--hig-tint-soft)'
                        : 'rgba(255, 255, 255, 0.03)',
                      color: 'var(--hig-label)',
                      textAlign: 'left',
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 3,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                      }}
                    >
                      <span style={{ fontSize: 13, fontWeight: 700 }}>{opt.symbol}</span>
                      <span
                        style={{
                          fontSize: 10,
                          fontWeight: 650,
                          padding: '1.5px 6px',
                          borderRadius: 999,
                          background: opt.canAfford
                            ? 'var(--hig-green-soft)'
                            : 'rgba(255, 255, 255, 0.07)',
                          color: opt.canAfford ? '#6ee7b7' : 'rgba(255, 247, 237, 0.45)',
                        }}
                      >
                        {opt.isDirectWal ? 'Direct WAL' : opt.canAfford ? 'Auto → WAL' : 'Low bal'}
                      </span>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--hig-label-secondary)', fontWeight: 600 }}>
                      {formatAssetQty(opt.requiredHuman, opt.decimals)} {opt.symbol} / backup
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--hig-label-tertiary)' }}>
                      Balance: {opt.formattedBalance}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Recent Backup History */}
          {status.history.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <div style={{ fontSize: 12.5, fontWeight: 650, color: 'var(--hig-label)' }}>
                Recent Backups
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {status.history.slice(0, 5).map((run) => (
                  <div
                    key={run.id}
                    style={{
                      padding: '9px 12px',
                      borderRadius: 11,
                      background: 'var(--hig-surface-secondary)',
                      border: '1px solid var(--hig-separator)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      flexWrap: 'wrap',
                      fontSize: 12,
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <span style={{ color: 'var(--hig-label)', fontWeight: 600 }}>
                        {run.status === 'completed'
                          ? '✓'
                          : run.status === 'needs_topup'
                            ? '!'
                            : '✕'}{' '}
                        {formatBackupTimestamp(run.createdAtMs)} ·{' '}
                        {run.trigger === 'scheduled' ? 'Scheduled' : 'Manual'}
                      </span>
                      <span style={{ color: 'var(--hig-label-tertiary)', fontSize: 11.2 }}>
                        {run.threadsCount} chats · {run.messagesCount} msgs ·{' '}
                        {formatBackupBytes(run.compressedBytes)} · {run.walCost} WAL ({run.paidAmountHuman})
                      </span>
                    </div>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      <span
                        style={{
                          fontSize: 10.5,
                          padding: '2px 7px',
                          borderRadius: 999,
                          background:
                            run.walrusStatus === 'committed_walrus'
                              ? 'var(--hig-green-soft)'
                              : 'rgba(251, 146, 60, 0.14)',
                          color:
                            run.walrusStatus === 'committed_walrus' ? '#6ee7b7' : '#fdba74',
                        }}
                      >
                        {run.walrusStatus === 'committed_walrus'
                          ? 'MemWal / Walrus'
                          : run.status === 'needs_topup'
                            ? 'Top-up needed'
                            : 'Encrypted Checkpoint'}
                      </span>
                      {run.suiscanUrl && (
                        <a
                          href={run.suiscanUrl}
                          target="_blank"
                          rel="noreferrer"
                          style={{
                            color: '#ff9e7d',
                            fontSize: 11.2,
                            textDecoration: 'underline',
                          }}
                        >
                          Receipt ↗
                        </a>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
