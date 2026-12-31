'use client';

import React, { useMemo, useRef, useState } from 'react';
import { ShimmerListRows } from './ShimmerSkeleton';
import {
  filterHistoryRows,
  type HistoryFilterTab,
  type HistoryPanelData,
  type HistoryRowEntry,
} from '../lib/historyVoiceCommands';
import {
  downloadProfessionalReceipt,
  printProfessionalReceipt,
  type ProfessionalReceiptData,
} from '../lib/professionalReceipt';

export interface HistoryRowsPanelProps {
  panel: HistoryPanelData | null;
  pageMode?: boolean;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  selectedDigest: string | null;
  categoryFilter: HistoryFilterTab;
  searchQuery: string;
  aiState: 'idle' | 'listening' | 'thinking' | 'speaking';
  isLiveActive?: boolean;
  isLiveMuted?: boolean;
  liveTranscript: string;
  voiceStatus: string;
  latestAgentMessage: string;
  onSelectRowSilent: (digest: string | null) => void;
  onCategoryChange: (cat: HistoryFilterTab) => void;
  onSearchChange: (q: string) => void;
  onRefresh: () => void;
  onLoadMore: () => void;
  onLookupTargetUser: (target: string) => void;
  onResetToSelf: () => void;
  onStartVoice: () => void;
  onToggleLiveMute?: () => void;
  onStopLive?: () => void;
  onReadRowAloud: (spokenText: string) => void;
  onClose: () => void;
}

type VisualFilterKey = 'all' | 'receive' | 'send' | 'cash';

function shortHex(val?: string | null): string {
  const clean = (val || '').trim();
  if (clean.length <= 14) return clean;
  return `${clean.slice(0, 6)}…${clean.slice(-4)}`;
}

function maskAccountTail(raw?: string | null): string {
  const digits = String(raw || '').replace(/\D+/g, '');
  if (digits.length >= 4) return `•••• ${digits.slice(-4)}`;
  return String(raw || '').trim();
}

function formatCompactDate(iso?: string | null): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}.${mm}.${yyyy}`;
}

function formatFullTimestamp(iso?: string | null): string {
  if (!iso) return 'Pending timestamp';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
}

function isNairaOrCashRow(row: HistoryRowEntry): boolean {
  return (
    row.protocol === 'naira_linq' ||
    row.action === 'naira_offramp' ||
    row.action === 'naira_onramp' ||
    row.protocol === 'pay_link' ||
    Boolean(row.receiptData?.fiatTotalPaid)
  );
}

function isRowFailed(row: HistoryRowEntry): boolean {
  const raw = String(row.receiptData?.status || row.status || '').toUpperCase();
  if (
    raw === 'PAID' ||
    raw === 'SUCCESS' ||
    raw === 'COMPLETED' ||
    raw === 'SETTLED IN TREASURY' ||
    raw === 'SETTLED'
  ) {
    return false;
  }
  return /REFUND|FAIL|EXPIRE|TIMEOUT|CANCEL/i.test(raw);
}

function resolveStatusChip(row: HistoryRowEntry): {
  label: string;
  bg: string;
  color: string;
} {
  const raw = String(row.receiptData?.status || row.status || 'SUCCESS').toUpperCase();
  if (
    raw === 'PAID' ||
    raw === 'SUCCESS' ||
    raw === 'COMPLETED' ||
    raw === 'SETTLED IN TREASURY' ||
    raw === 'SETTLED'
  ) {
    return {
      label: row.action === 'naira_offramp' ? 'Delivered' : 'Successful',
      bg: 'rgba(16, 185, 129, 0.14)',
      color: '#10b981',
    };
  }
  if (/REFUND|FAIL|EXPIRE|TIMEOUT|CANCEL/i.test(raw)) {
    return {
      label: /REFUND/i.test(raw) ? 'Refunded' : /TIMEOUT|EXPIRE/i.test(raw) ? 'Expired' : 'Failed',
      bg: 'rgba(239, 68, 68, 0.12)',
      color: '#ef4444',
    };
  }
  return {
    label: 'Processing',
    bg: 'rgba(245, 158, 11, 0.14)',
    color: '#d97706',
  };
}

function resolveCardTitle(row: HistoryRowEntry): string {
  const rd = row.receiptData;
  if (row.action === 'naira_offramp') {
    return (
      rd?.virtualAccountName ||
      rd?.payerBankName ||
      row.counterpartyHandle?.split('·')[0]?.trim() ||
      '₦ Naira Cash-Out'
    );
  }
  if (row.action === 'naira_onramp') {
    return rd?.payerBankName || '₦ Naira Bank Deposit';
  }
  if (row.counterpartyHandle && !row.counterpartyHandle.startsWith('0x')) {
    return row.counterpartyHandle;
  }
  return (row.title || 'Vault Transaction')
    .replace(/^₦ Naira Cash-Out ·\s*/i, '')
    .replace(/^₦ Naira Deposit ·\s*/i, '');
}

function resolveCardRailLabel(row: HistoryRowEntry): {
  badgeText: string;
  badgeColor: string;
  badgeBg: string;
  detail: string;
} {
  const rd = row.receiptData;
  if (row.action === 'naira_offramp') {
    const bank = rd?.payerBankName || 'Bank';
    const tail = rd?.virtualAccountNumber ? maskAccountTail(rd.virtualAccountNumber) : '';
    const shortBank = bank.replace(/\s+Digital Services$/i, '');
    return {
      badgeText: '₦',
      badgeColor: '#059669',
      badgeBg: 'rgba(16, 185, 129, 0.14)',
      detail: [shortBank, tail].filter(Boolean).join(' '),
    };
  }
  if (row.action === 'naira_onramp') {
    const chain = (rd?.settlementChain || 'sui').toUpperCase();
    return {
      badgeText: '₦',
      badgeColor: '#059669',
      badgeBg: 'rgba(16, 185, 129, 0.14)',
      detail: `Bank Deposit · ${chain}`,
    };
  }
  if (row.protocol === 'pay_link') {
    return {
      badgeText: '@',
      badgeColor: 'var(--hig-tint)',
      badgeBg: 'var(--hig-tint-soft)',
      detail: row.reference || 'iWallet Pay Link',
    };
  }
  const chainLabel =
    row.protocol === 'stellar'
      ? 'Stellar'
      : row.protocol === 'near_intents'
        ? 'NEAR Intents'
        : 'Sui Vault';
  const tail =
    row.counterpartyAddress && row.counterpartyAddress.startsWith('0x')
      ? `•••• ${row.counterpartyAddress.slice(-4)}`
      : '';
  return {
    badgeText: row.protocol === 'stellar' ? '✦' : '◈',
    badgeColor: '#2563eb',
    badgeBg: 'rgba(37, 99, 235, 0.12)',
    detail: [chainLabel, tail].filter(Boolean).join(' '),
  };
}

function resolveAmountParts(row: HistoryRowEntry): {
  signedText: string;
  secondary?: string;
  isIncoming: boolean;
} {
  const rd = row.receiptData;
  if (row.action === 'naira_offramp' && typeof rd?.fiatTotalPaid === 'number' && rd.fiatTotalPaid > 0) {
    return {
      signedText: `− ₦${rd.fiatTotalPaid.toLocaleString('en-NG', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`,
      secondary: row.amountFormatted || undefined,
      isIncoming: false,
    };
  }
  if (row.action === 'naira_onramp') {
    const rawAmt = (row.amountFormatted || '').replace(/^[+-]\s*/, '');
    return {
      signedText: rawAmt ? `+ ${rawAmt}` : '—',
      secondary:
        typeof rd?.fiatTotalPaid === 'number' && rd.fiatTotalPaid > 0
          ? `₦${rd.fiatTotalPaid.toLocaleString('en-NG', { maximumFractionDigits: 2 })}`
          : undefined,
      isIncoming: true,
    };
  }
  const raw = (row.amountFormatted || '').trim();
  if (!raw) return { signedText: '—', isIncoming: false };
  const isIncoming = row.direction === 'IN' || raw.startsWith('+');
  const clean = raw.replace(/^[+-]\s*/, '');
  return {
    signedText: isIncoming ? `+ ${clean}` : `− ${clean}`,
    isIncoming,
  };
}

function FloatingStatusIcon({ row }: { row: HistoryRowEntry }) {
  const failed = isRowFailed(row);
  const incoming = row.direction === 'IN' || row.category === 'receive';

  if (failed) {
    return (
      <span
        aria-hidden="true"
        style={{
          width: 40,
          height: 40,
          borderRadius: '50%',
          background: 'rgba(239, 68, 68, 0.11)',
          color: '#ef4444',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </span>
    );
  }

  if (incoming) {
    return (
      <span
        aria-hidden="true"
        style={{
          width: 40,
          height: 40,
          borderRadius: '50%',
          background: 'rgba(16, 185, 129, 0.13)',
          color: '#10b981',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 4v11" />
          <polyline points="8 11 12 15 16 11" />
          <path d="M5 18a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2" />
        </svg>
      </span>
    );
  }

  return (
    <span
      aria-hidden="true"
      style={{
        width: 40,
        height: 40,
        borderRadius: '50%',
        background: 'var(--hig-fill-tertiary)',
        color: 'var(--hig-label-secondary)',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 15V4" />
        <polyline points="8 8 12 4 16 8" />
        <path d="M5 18a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2" />
      </svg>
    </span>
  );
}

export default function HistoryRowsPanel({
  panel,
  pageMode = false,
  loading,
  loadingMore,
  error,
  selectedDigest,
  categoryFilter,
  searchQuery,
  onSelectRowSilent,
  onCategoryChange,
  onSearchChange,
  onRefresh,
  onLoadMore,
  onClose,
}: HistoryRowsPanelProps) {
  const [cashOnly, setCashOnly] = useState(false);
  const [showTechDetails, setShowTechDetails] = useState(false);
  const [copiedValue, setCopiedValue] = useState('');
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const allRows = panel?.transactions || [];

  const activeVisualTab: VisualFilterKey = cashOnly
    ? 'cash'
    : categoryFilter === 'receive'
      ? 'receive'
      : categoryFilter === 'send'
        ? 'send'
        : 'all';

  const filteredRows = useMemo(() => {
    const base = filterHistoryRows(allRows, cashOnly ? 'all' : categoryFilter, searchQuery);
    if (!cashOnly) return base;
    return base.filter(isNairaOrCashRow);
  }, [allRows, cashOnly, categoryFilter, searchQuery]);

  const selectedRow = useMemo(
    () => (selectedDigest ? allRows.find((r) => r.digest === selectedDigest) || null : null),
    [allRows, selectedDigest]
  );

  const buildReceiptForRow = (row: HistoryRowEntry): ProfessionalReceiptData => {
    if (row.receiptData) return row.receiptData;
    const rawAmt = String(row.amountFormatted || '').trim().replace(/^[+-]/, '');
    const parts = rawAmt.split(/\s+/);
    return {
      receiptNumber: row.reference || `IW-${row.digest.slice(0, 8).toUpperCase()}`,
      invoiceCode: row.reference || null,
      status: row.status || 'SUCCESS',
      title: resolveCardTitle(row),
      settledAtIso: row.timestamp || new Date().toISOString(),
      recipientHandle: panel?.handle || null,
      recipientDomain: panel?.suinsName || null,
      recipientAddress: panel?.identityId || row.counterpartyAddress || null,
      payerName: row.counterpartyHandle || row.senderHandle || row.sender || null,
      settledAmount: parts[0] || row.amountFormatted || '—',
      settledAsset: parts[1] || '',
      settlementChain: row.protocol === 'naira_linq' ? 'sui' : row.protocol || 'sui',
      paymentRailLabel:
        row.protocol === 'naira_linq'
          ? '₦ Naira Bank Transfer (Linq)'
          : row.protocol === 'pay_link'
            ? 'iWallet Pay Link'
            : `On-Chain (${row.protocol || 'Sui'})`,
      memo: row.summary || null,
      txHash:
        row.digest.startsWith('pay:') ||
        row.digest.startsWith('linq:') ||
        row.digest.startsWith('linq_off:')
          ? null
          : row.digest,
      explorerUrl: row.suiscanUrl && /^https?:\/\//i.test(row.suiscanUrl) ? row.suiscanUrl : null,
      receiptPageUrl: row.receiptUrl || null,
    };
  };

  const handleCopy = (val: string) => {
    if (!val) return;
    navigator.clipboard.writeText(val);
    setCopiedValue(val);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedValue(''), 1600);
  };

  const selectVisualTab = (tab: VisualFilterKey) => {
    if (tab === 'cash') {
      setCashOnly(true);
      onCategoryChange('all');
    } else {
      setCashOnly(false);
      onCategoryChange(tab);
    }
  };

  return (
    <section
      aria-label="My Transactions"
      style={{
        width: '100%',
        height: pageMode ? 'auto' : '100%',
        flex: pageMode ? 'none' : 1,
        minHeight: 0,
        boxSizing: 'border-box',
        background: pageMode ? 'transparent' : 'var(--hig-surface-secondary)',
        color: 'var(--hig-label)',
        display: 'flex',
        flexDirection: 'column',
        overflow: pageMode ? 'visible' : 'hidden',
        textAlign: 'left',
      }}
    >
      {/* Clean Minimalist Header */}
      {pageMode && !selectedRow ? (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '2px 0 14px',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
            <h1
              style={{
                margin: 0,
                fontSize: 24,
                fontWeight: 720,
                letterSpacing: '-0.03em',
                color: 'var(--hig-label)',
              }}
            >
              My Transactions
            </h1>
            {allRows.length > 0 && (
              <span
                style={{
                  fontSize: 13,
                  fontWeight: 600,
                  color: 'var(--hig-label-tertiary)',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {allRows.length}
              </span>
            )}
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={onRefresh}
            aria-label="Refresh transactions"
            title="Refresh"
            style={{
              height: 34,
              padding: '0 13px',
              borderRadius: 9999,
              border: '1px solid var(--hig-separator)',
              background: 'var(--hig-surface)',
              color: 'var(--hig-label-secondary)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 12.5,
              fontWeight: 600,
              boxShadow: '0 1px 4px rgba(0, 0, 0, 0.04)',
              cursor: loading ? 'wait' : 'pointer',
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 12a9 9 0 1 1-2.64-6.36" />
              <polyline points="21 3 21 9 15 9" />
            </svg>
            <span>{loading ? 'Refreshing…' : 'Refresh'}</span>
          </button>
        </div>
      ) : (
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '40px 1fr 40px',
          alignItems: 'center',
          gap: 8,
          padding: pageMode ? '4px 0 14px' : '16px 18px 10px',
          flexShrink: 0,
        }}
      >
        <button
          type="button"
          onClick={() => {
            if (selectedRow) {
              setShowTechDetails(false);
              onSelectRowSilent(null);
            } else {
              onClose();
            }
          }}
          aria-label={selectedRow ? 'Back to My Transactions' : 'Close My Transactions'}
          style={{
            width: 36,
            height: 36,
            borderRadius: '50%',
            border: '1px solid var(--hig-separator)',
            background: 'var(--hig-surface)',
            color: 'var(--hig-label)',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxShadow: '0 2px 8px rgba(0, 0, 0, 0.05)',
            cursor: 'pointer',
          }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="15 18 9 12 15 6" />
          </svg>
        </button>

        <h2
          style={{
            margin: 0,
            textAlign: 'center',
            fontSize: 16.5,
            fontWeight: 680,
            letterSpacing: '-0.02em',
            color: 'var(--hig-label)',
          }}
        >
          {selectedRow ? 'Transaction Receipt' : 'My Transactions'}
        </h2>

        {!selectedRow ? (
          <button
            type="button"
            disabled={loading}
            onClick={onRefresh}
            aria-label="Refresh transactions"
            title="Refresh"
            style={{
              width: 36,
              height: 36,
              borderRadius: '50%',
              border: '1px solid var(--hig-separator)',
              background: 'var(--hig-surface)',
              color: 'var(--hig-label-secondary)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: '0 2px 8px rgba(0, 0, 0, 0.05)',
              cursor: loading ? 'wait' : 'pointer',
              justifySelf: 'end',
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 12a9 9 0 1 1-2.64-6.36" />
              <polyline points="21 3 21 9 15 9" />
            </svg>
          </button>
        ) : (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            style={{
              width: 36,
              height: 36,
              borderRadius: '50%',
              border: '1px solid var(--hig-separator)',
              background: 'var(--hig-surface)',
              color: 'var(--hig-label-secondary)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 18,
              lineHeight: 1,
              boxShadow: '0 2px 8px rgba(0, 0, 0, 0.05)',
              cursor: 'pointer',
              justifySelf: 'end',
            }}
          >
            ×
          </button>
        )}
      </div>
      )}

      {error && (
        <div
          role="alert"
          style={{
            margin: '4px 18px 8px',
            padding: '10px 14px',
            borderRadius: 14,
            background: 'rgba(239, 68, 68, 0.1)',
            border: '1px solid rgba(239, 68, 68, 0.25)',
            color: '#ef4444',
            fontSize: 12.5,
            lineHeight: 1.45,
            flexShrink: 0,
          }}
        >
          {error}
        </div>
      )}

      {loading && allRows.length === 0 ? (
        <div style={{ padding: '16px 18px' }}>
          <ShimmerListRows count={6} />
        </div>
      ) : selectedRow ? (
        /* =========================================================
           RECEIPT DETAIL VIEW
           ========================================================= */
        (() => {
          const rd = selectedRow.receiptData;
          const chip = resolveStatusChip(selectedRow);
          const amt = resolveAmountParts(selectedRow);
          const receiptPayload = buildReceiptForRow(selectedRow);
          const hasExplorer =
            Boolean(selectedRow.suiscanUrl) && /^https?:\/\//i.test(selectedRow.suiscanUrl);
          const hasRealHash =
            Boolean(selectedRow.digest) &&
            !selectedRow.digest.startsWith('pay:') &&
            !selectedRow.digest.startsWith('linq:') &&
            !selectedRow.digest.startsWith('linq_off:');

          const detailPairs: Array<{
            label: string;
            value: string;
            copyValue?: string;
            mono?: boolean;
          }> = [];
          if (rd?.payerBankName) {
            detailPairs.push({ label: 'Bank', value: rd.payerBankName });
          }
          if (rd?.virtualAccountNumber) {
            detailPairs.push({
              label: 'Account Number',
              value: rd.virtualAccountNumber,
              copyValue: rd.virtualAccountNumber,
              mono: true,
            });
          }
          if (rd?.virtualAccountName) {
            detailPairs.push({ label: 'Account Name', value: rd.virtualAccountName });
          }
          if (rd?.settledAmount && rd?.settledAsset) {
            detailPairs.push({
              label: 'Crypto Amount',
              value: `${rd.settledAmount} ${rd.settledAsset}${rd.settlementChain ? ` (${rd.settlementChain.toUpperCase()})` : ''}`,
              mono: true,
            });
          }
          if (typeof rd?.fxRateNgn === 'number' && rd.fxRateNgn > 0) {
            detailPairs.push({
              label: 'Exchange Rate',
              value: `₦${rd.fxRateNgn.toLocaleString('en-NG', { maximumFractionDigits: 2 })}`,
              mono: true,
            });
          }
          if (typeof rd?.iwalletFeeNgn === 'number' && rd.iwalletFeeNgn > 0) {
            detailPairs.push({
              label: 'iWallet Fee',
              value: `₦${rd.iwalletFeeNgn.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${rd.iwalletFeeRatePct ? ` (${rd.iwalletFeeRatePct}%)` : ''}`,
              mono: true,
            });
          }
          if (!rd && selectedRow.counterpartyHandle) {
            detailPairs.push({ label: 'Counterparty', value: selectedRow.counterpartyHandle });
          } else if (!rd && selectedRow.counterpartyAddress) {
            detailPairs.push({
              label: 'Counterparty',
              value: shortHex(selectedRow.counterpartyAddress),
              copyValue: selectedRow.counterpartyAddress,
              mono: true,
            });
          }
          detailPairs.push({ label: 'Rail', value: receiptPayload.paymentRailLabel });
          if (selectedRow.reference) {
            detailPairs.push({
              label: 'Reference',
              value:
                selectedRow.reference.length > 22
                  ? shortHex(selectedRow.reference)
                  : selectedRow.reference,
              copyValue: selectedRow.reference,
              mono: true,
            });
          }
          if (hasRealHash) {
            detailPairs.push({
              label: 'Tx Hash',
              value: shortHex(selectedRow.digest),
              copyValue: selectedRow.digest,
              mono: true,
            });
          }

          return (
            <div
              style={{
                flex: pageMode ? 'none' : 1,
                minHeight: 0,
                overflowY: pageMode ? 'visible' : 'auto',
                padding: pageMode ? '4px 0 24px' : '8px 18px 20px',
                display: 'flex',
                flexDirection: 'column',
                gap: 14,
              }}
            >
              {/* Floating Hero Summary Card */}
              <div
                style={{
                  borderRadius: 20,
                  background: 'var(--hig-surface)',
                  boxShadow: '0 2px 12px rgba(0, 0, 0, 0.04)',
                  padding: '20px 16px 18px',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  textAlign: 'center',
                  gap: 6,
                }}
              >
                <FloatingStatusIcon row={selectedRow} />
                <div
                  style={{
                    fontSize: 27,
                    fontWeight: 750,
                    letterSpacing: '-0.03em',
                    fontVariantNumeric: 'tabular-nums',
                    color: amt.isIncoming ? '#10b981' : 'var(--hig-label)',
                    marginTop: 4,
                  }}
                >
                  {amt.signedText}
                </div>
                {amt.secondary && (
                  <div
                    style={{
                      fontSize: 13,
                      color: 'var(--hig-label-secondary)',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {amt.secondary}
                  </div>
                )}
                <div style={{ fontSize: 14, fontWeight: 620, color: 'var(--hig-label)' }}>
                  {resolveCardTitle(selectedRow)}
                </div>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginTop: 2 }}>
                  <span
                    style={{
                      fontSize: 11.5,
                      fontWeight: 650,
                      padding: '3px 10px',
                      borderRadius: 999,
                      background: chip.bg,
                      color: chip.color,
                    }}
                  >
                    {chip.label}
                  </span>
                  <span style={{ fontSize: 12, color: 'var(--hig-label-tertiary)' }}>
                    {formatFullTimestamp(selectedRow.timestamp)}
                  </span>
                </div>
              </div>

              {/* Floating Details Card */}
              <div
                style={{
                  borderRadius: 18,
                  background: 'var(--hig-surface)',
                  boxShadow: '0 2px 12px rgba(0, 0, 0, 0.04)',
                  overflow: 'hidden',
                }}
              >
                {detailPairs.map((item, idx) => (
                  <div
                    key={item.label}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                      padding: '12px 16px',
                      borderTop: idx === 0 ? 'none' : '1px solid var(--hig-separator)',
                    }}
                  >
                    <span style={{ fontSize: 12.5, color: 'var(--hig-label-secondary)', flexShrink: 0 }}>
                      {item.label}
                    </span>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                      <span
                        style={{
                          fontSize: 13,
                          fontWeight: 600,
                          color: 'var(--hig-label)',
                          fontFamily: item.mono ? 'ui-monospace, SFMono-Regular, Menlo, monospace' : undefined,
                          textAlign: 'right',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {item.value}
                      </span>
                      {item.copyValue && (
                        <button
                          type="button"
                          onClick={() => handleCopy(item.copyValue!)}
                          style={{
                            border: 'none',
                            background: 'var(--hig-fill-tertiary)',
                            color:
                              copiedValue === item.copyValue
                                ? '#10b981'
                                : 'var(--hig-label-secondary)',
                            borderRadius: 999,
                            padding: '3px 8px',
                            fontSize: 11,
                            fontWeight: 600,
                            cursor: 'pointer',
                            flexShrink: 0,
                          }}
                        >
                          {copiedValue === item.copyValue ? 'Copied' : 'Copy'}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {/* Actions */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => printProfessionalReceipt(receiptPayload)}
                    style={{
                      flex: 1,
                      minHeight: 44,
                      borderRadius: 9999,
                      border: 'none',
                      background: 'var(--hig-label)',
                      color: 'var(--hig-surface)',
                      fontSize: 13.5,
                      fontWeight: 640,
                      cursor: 'pointer',
                    }}
                  >
                    Print / Save PDF Receipt
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadProfessionalReceipt(receiptPayload)}
                    style={{
                      minHeight: 44,
                      padding: '0 18px',
                      borderRadius: 9999,
                      border: '1px solid var(--hig-separator)',
                      background: 'var(--hig-surface)',
                      color: 'var(--hig-label)',
                      fontSize: 13.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Download
                  </button>
                </div>

                {hasExplorer && (
                  <a
                    href={selectedRow.suiscanUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      minHeight: 40,
                      borderRadius: 9999,
                      border: '1px solid var(--hig-separator)',
                      background: 'var(--hig-surface)',
                      color: 'var(--hig-label-secondary)',
                      fontSize: 13,
                      fontWeight: 600,
                      textDecoration: 'none',
                    }}
                  >
                    View On-Chain Explorer ↗
                  </a>
                )}
              </div>

              {selectedRow.balanceChanges.length > 0 && (
                <div>
                  <button
                    type="button"
                    onClick={() => setShowTechDetails((prev) => !prev)}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: 'var(--hig-label-tertiary)',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                      padding: '2px 0',
                    }}
                  >
                    {showTechDetails ? 'Hide on-chain breakdown ▴' : 'Show on-chain breakdown ▾'}
                  </button>
                  {showTechDetails && (
                    <div
                      style={{
                        marginTop: 8,
                        borderRadius: 14,
                        background: 'var(--hig-surface)',
                        padding: '10px 14px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                        fontSize: 11.5,
                        color: 'var(--hig-label-secondary)',
                      }}
                    >
                      {selectedRow.balanceChanges.map((bc, idx) => (
                        <div
                          key={`${bc.owner}-${idx}`}
                          style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}
                        >
                          <span style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
                            {bc.ownerHandle || shortHex(bc.owner)}
                          </span>
                          <span
                            style={{
                              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                              fontWeight: 650,
                              color: bc.formattedAmount.startsWith('+')
                                ? '#10b981'
                                : 'var(--hig-label)',
                            }}
                          >
                            {bc.formattedAmount}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })()
      ) : (
        /* =========================================================
           FLOATING CAPSULE FILTER CHIPS + FLOATING WHITE CARDS LIST
           ========================================================= */
        <div
          style={{
            flex: pageMode ? 'none' : 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            overflow: pageMode ? 'visible' : 'hidden',
          }}
        >
          {/* Floating Horizontal Filter Pills (Reference Style: solid ink active, white capsules inactive) */}
          <div
            role="tablist"
            aria-label="Filter transactions"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: pageMode ? '2px 0 14px' : '6px 18px 12px',
              overflowX: 'auto',
              scrollbarWidth: 'none',
              flexShrink: 0,
            }}
          >
            {(
              [
                { id: 'all' as const, label: 'All' },
                { id: 'receive' as const, label: 'Deposit of funds' },
                { id: 'send' as const, label: 'Withdrawal of funds' },
                { id: 'cash' as const, label: '₦ Bank' },
              ]
            ).map((tab) => {
              const active = activeVisualTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => selectVisualTab(tab.id)}
                  style={{
                    border: active ? '1px solid transparent' : '1px solid var(--hig-separator)',
                    borderRadius: 9999,
                    padding: '8px 16px',
                    background: active ? 'var(--hig-label)' : 'var(--hig-surface)',
                    color: active ? 'var(--hig-surface)' : 'var(--hig-label-secondary)',
                    fontSize: 13,
                    fontWeight: active ? 620 : 520,
                    boxShadow: active ? '0 3px 10px rgba(0,0,0,0.12)' : '0 1px 4px rgba(0,0,0,0.04)',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                    transition: 'all 0.16s ease',
                  }}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Floating Individual Transaction Cards */}
          <div
            role="list"
            aria-label="Transactions"
            style={{
              flex: pageMode ? 'none' : 1,
              minHeight: 0,
              overflowY: pageMode ? 'visible' : 'auto',
              padding: pageMode ? '2px 0 28px' : '2px 18px 20px',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            {filteredRows.length === 0 ? (
              <div
                style={{
                  padding: '44px 20px',
                  textAlign: 'center',
                  color: 'var(--hig-label-tertiary)',
                  fontSize: 13.5,
                  lineHeight: 1.55,
                  borderRadius: 18,
                  background: 'var(--hig-surface)',
                }}
              >
                {allRows.length === 0
                  ? 'No transactions yet. Your deposits, transfers, and ₦ Naira bank cash-outs will appear here automatically.'
                  : 'No transactions in this category yet.'}
              </div>
            ) : (
              filteredRows.map((row) => {
                const amt = resolveAmountParts(row);
                const rail = resolveCardRailLabel(row);
                const failed = isRowFailed(row);
                return (
                  <button
                    key={row.digest || row.rowNumber}
                    type="button"
                    role="listitem"
                    onClick={() => {
                      setShowTechDetails(false);
                      onSelectRowSilent(row.digest);
                    }}
                    style={{
                      width: '100%',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                      padding: '13px 15px',
                      borderRadius: 18,
                      border: '1px solid var(--hig-separator)',
                      background: 'var(--hig-surface)',
                      boxShadow: '0 2px 10px rgba(0, 0, 0, 0.035)',
                      color: 'var(--hig-label)',
                      cursor: 'pointer',
                      textAlign: 'left',
                      flexShrink: 0,
                      transition: 'transform 0.14s ease, box-shadow 0.14s ease',
                    }}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.transform = 'translateY(-1px)';
                      e.currentTarget.style.boxShadow = '0 6px 18px rgba(0, 0, 0, 0.07)';
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.transform = 'translateY(0)';
                      e.currentTarget.style.boxShadow = '0 2px 10px rgba(0, 0, 0, 0.035)';
                    }}
                  >
                    {/* Left: Circular Status Icon + Name & Rail Subtitle */}
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 12,
                        minWidth: 0,
                        flex: 1,
                      }}
                    >
                      <FloatingStatusIcon row={row} />
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 3,
                          minWidth: 0,
                          flex: 1,
                        }}
                      >
                        <div
                          style={{
                            fontSize: 14.5,
                            fontWeight: 620,
                            letterSpacing: '-0.015em',
                            color: 'var(--hig-label)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {resolveCardTitle(row)}
                        </div>
                        <div
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            fontSize: 12,
                            color: 'var(--hig-label-secondary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          <span
                            aria-hidden="true"
                            style={{
                              width: 16,
                              height: 16,
                              borderRadius: '50%',
                              background: rail.badgeBg,
                              color: rail.badgeColor,
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              fontSize: 10,
                              fontWeight: 800,
                              flexShrink: 0,
                            }}
                          >
                            {rail.badgeText}
                          </span>
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {rail.detail}
                            {failed ? ' · Refunded' : ''}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Right: Bold Signed Amount + Crisp Date */}
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'flex-end',
                        gap: 3,
                        flexShrink: 0,
                      }}
                    >
                      <span
                        style={{
                          fontSize: 14.5,
                          fontWeight: 700,
                          letterSpacing: '-0.015em',
                          fontVariantNumeric: 'tabular-nums',
                          color: failed
                            ? 'var(--hig-label-tertiary)'
                            : amt.isIncoming
                              ? '#10b981'
                              : 'var(--hig-label)',
                          textDecoration: failed ? 'line-through' : 'none',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {amt.signedText}
                      </span>
                      <span
                        style={{
                          fontSize: 11.5,
                          color: 'var(--hig-label-tertiary)',
                          fontVariantNumeric: 'tabular-nums',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {formatCompactDate(row.timestamp)}
                      </span>
                    </div>
                  </button>
                );
              })
            )}

            {panel?.hasMoreOnChain && panel.nextCursor && (
              <button
                type="button"
                disabled={loadingMore}
                onClick={onLoadMore}
                style={{
                  minHeight: 42,
                  borderRadius: 9999,
                  border: '1px solid var(--hig-separator)',
                  background: 'var(--hig-surface)',
                  color: 'var(--hig-label)',
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: loadingMore ? 'wait' : 'pointer',
                  flexShrink: 0,
                  marginTop: 2,
                }}
              >
                {loadingMore ? 'Loading older transactions…' : 'Load older transactions'}
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
