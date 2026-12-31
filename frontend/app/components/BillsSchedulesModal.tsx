'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStudioTheme } from '../providers';
import { backendFetch } from '../lib/backendFetch';
import { getBackendBaseUrl } from '../lib/googleAuth';
import {
  blockNonDecimalKeyDown,
  DECIMAL_AMOUNT_INPUT_PROPS,
  sanitizeDecimalAmountInput,
} from '../lib/numericInput';
import { CryptoAssetEmblem } from './CryptoAssetPickerSheet';

export type ObligationKindClient =
  | 'payment'
  | 'reminder'
  | 'bill'
  | 'promise'
  | 'to_get'
  | 'allowance'
  | 'payroll';
export type ObligationTriggerTypeClient = 'scheduled' | 'on_incoming_funds';
export type ObligationCadenceClient = 'once' | 'daily' | 'weekly' | 'biweekly' | 'monthly';
export type ObligationExecutionModeClient = 'auto_draft' | 'remind_only';
export type ObligationAssetClient = 'USDC' | 'USDT' | 'SUI' | 'XLM' | (string & {});

export interface ObligationRecipientClient {
  target: string;
  label?: string | null;
  amount: number;
  asset: ObligationAssetClient;
  chain?: 'sui' | 'stellar';
}

export interface ScheduledObligationClient {
  id: string;
  kind: ObligationKindClient;
  title: string;
  actionPrompt?: string | null;
  notes?: string | null;
  triggerType: ObligationTriggerTypeClient;
  cadence: ObligationCadenceClient;
  executionMode: ObligationExecutionModeClient;
  asset: ObligationAssetClient;
  chain: 'sui' | 'stellar';
  totalAmount: number;
  reservedAmount: number;
  recipients: ObligationRecipientClient[];
  nextDueAt: string | null;
  expiresAt: string | null;
  maxRuns: number | null;
  remindBeforeHours: number;
  priority: number;
  status: 'active' | 'drafted' | 'due' | 'paid' | 'paused' | 'expired' | 'cancelled';
  runCount: number;
  lastRunAt: string | null;
  lastDraftedAt: string | null;
  lastReminderAt: string | null;
  lastTxHash: string | null;
  createdAt: string;
  updatedAt: string;
  executionPrompt?: string;
}

export interface ObligationDraftSummaryClient {
  totalCount: number;
  activeCount: number;
  draftedCount: number;
  dueSoonCount: number;
  incomingWatchCount: number;
  expiredCount: number;
  reservedByAsset: Record<string, number>;
  totalReservedUsdApprox: number;
  nextDueObligation: {
    id: string;
    title: string;
    nextDueAt: string;
    totalAmount: number;
    asset: ObligationAssetClient;
  } | null;
}

export interface BillsSchedulesModalProps {
  open: boolean;
  onClose: () => void;
  totalPortfolioUsd?: number;
  onExecuteInChat: (prompt: string) => void;
  onSummaryChange?: (summary: ObligationDraftSummaryClient) => void;
}

type FilterTab = 'all' | 'bills' | 'promises' | 'to_get';

const ASSET_CHOICES: Array<{
  key: string;
  asset: ObligationAssetClient;
  chain: 'sui' | 'stellar';
  label: string;
}> = [
  { key: 'sui:USDC', asset: 'USDC', chain: 'sui', label: 'USDC · Sui' },
  { key: 'sui:USDT', asset: 'USDT', chain: 'sui', label: 'USDT · Sui' },
  { key: 'sui:SUI', asset: 'SUI', chain: 'sui', label: 'SUI · Sui' },
  { key: 'stellar:USDC', asset: 'USDC', chain: 'stellar', label: 'USDC · Stellar' },
  { key: 'stellar:XLM', asset: 'XLM', chain: 'stellar', label: 'XLM · Stellar' },
];

const PRESET_TEMPLATES: Array<{
  id: ObligationKindClient;
  label: string;
  hint: string;
  triggerType: ObligationTriggerTypeClient;
  cadence: ObligationCadenceClient;
  placeholderTitle: string;
}> = [
  {
    id: 'payment',
    label: 'Scheduled Pay',
    hint: 'One-time or recurring payment to someone at any date & time',
    triggerType: 'scheduled',
    cadence: 'once',
    placeholderTitle: 'Scheduled payment to @david',
  },
  {
    id: 'reminder',
    label: 'Tx Reminder',
    hint: 'Any payment or transaction you might forget (swap, stake, claim, bridge, cash-out)',
    triggerType: 'scheduled',
    cadence: 'once',
    placeholderTitle: 'Swap 5 SUI to USDC or claim staking rewards',
  },
  {
    id: 'bill',
    label: 'Monthly Bill',
    hint: 'Auto-drafts on due date until expiry',
    triggerType: 'scheduled',
    cadence: 'monthly',
    placeholderTitle: 'Monthly Rent or Electricity Bill',
  },
  {
    id: 'promise',
    label: 'Debt / Promise',
    hint: 'Drafts the instant money enters',
    triggerType: 'on_incoming_funds',
    cadence: 'once',
    placeholderTitle: 'Pay back @chidi for hostel light',
  },
  {
    id: 'to_get',
    label: 'To-Get List',
    hint: 'Reserves funds when money drops',
    triggerType: 'on_incoming_funds',
    cadence: 'once',
    placeholderTitle: 'Buy semester textbooks & groceries',
  },
  {
    id: 'allowance',
    label: 'Weekly Allowance',
    hint: 'Repeating weekly stipend',
    triggerType: 'scheduled',
    cadence: 'weekly',
    placeholderTitle: 'Weekly Family Allowance',
  },
  {
    id: 'payroll',
    label: 'Team Payroll',
    hint: 'Multi-recipient repeating payout',
    triggerType: 'scheduled',
    cadence: 'monthly',
    placeholderTitle: 'Monthly Team Payroll',
  },
];

function formatShortDate(iso?: string | null): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '—';
  const d = new Date(ts);
  const datePart = d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const timePart = d.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });
  return `${datePart} · ${timePart}`;
}

function defaultDateTimeInput(daysAhead: number): string {
  const d = new Date(Date.now() + daysAhead * 86_400_000);
  d.setMinutes(0, 0, 0);
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

export default function BillsSchedulesModal({
  open,
  onClose,
  totalPortfolioUsd = 0,
  onExecuteInChat,
  onSummaryChange,
}: BillsSchedulesModalProps) {
  const { theme } = useStudioTheme();
  const isDark = theme.isDark;

  const [obligations, setObligations] = useState<ScheduledObligationClient[]>([]);
  const [summary, setSummary] = useState<ObligationDraftSummaryClient | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);
  const [filterTab, setFilterTab] = useState<FilterTab>('all');
  const [busyId, setBusyId] = useState<string | null>(null);

  // Create form state
  const [creatingMode, setCreatingMode] = useState(false);
  const [kind, setKind] = useState<ObligationKindClient>('payment');
  const [title, setTitle] = useState('');
  const [actionPromptInput, setActionPromptInput] = useState('');
  const [assetKey, setAssetKey] = useState('sui:USDC');
  const [amountInput, setAmountInput] = useState('');
  const [recipientInput, setRecipientInput] = useState('');
  const [payrollRows, setPayrollRows] = useState<Array<{ target: string; amount: string }>>([
    { target: '', amount: '' },
    { target: '', amount: '' },
  ]);
  const [triggerType, setTriggerType] = useState<ObligationTriggerTypeClient>('scheduled');
  const [cadence, setCadence] = useState<ObligationCadenceClient>('once');
  const [executionMode, setExecutionMode] = useState<ObligationExecutionModeClient>('auto_draft');
  const [dueDateStr, setDueDateStr] = useState(() => defaultDateTimeInput(1));
  const [expiresDateStr, setExpiresDateStr] = useState('');
  const [notesInput, setNotesInput] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const selectedAssetChoice =
    ASSET_CHOICES.find((c) => c.key === assetKey) || ASSET_CHOICES[0]!;

  const loadBills = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await backendFetch(`${getBackendBaseUrl()}/api/bills`, {
        cache: 'no-store',
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok) {
        throw new Error(json?.error || 'Could not load scheduled bills & promises.');
      }
      setObligations(Array.isArray(json.obligations) ? json.obligations : []);
      if (json.summary) {
        setSummary(json.summary);
        onSummaryChange?.(json.summary);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach bills service.');
    } finally {
      setLoading(false);
    }
  }, [onSummaryChange]);

  useEffect(() => {
    if (!open) return;
    setBannerMsg(null);
    void loadBills();
  }, [open, loadBills]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const applyPreset = (presetKind: ObligationKindClient) => {
    const preset = PRESET_TEMPLATES.find((p) => p.id === presetKind) || PRESET_TEMPLATES[0]!;
    setKind(preset.id);
    setTriggerType(preset.triggerType);
    setCadence(preset.cadence);
    setExecutionMode(preset.id === 'reminder' ? 'remind_only' : 'auto_draft');
    if (preset.id === 'payment' || preset.id === 'reminder') {
      setDueDateStr(defaultDateTimeInput(1));
    } else if (preset.id === 'bill') {
      setDueDateStr(defaultDateTimeInput(30));
    } else if (preset.id === 'allowance') {
      setDueDateStr(defaultDateTimeInput(7));
    } else if (preset.id === 'payroll') {
      setDueDateStr(defaultDateTimeInput(30));
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const cleanTitle = title.trim();
      if (!cleanTitle) throw new Error('Enter a title for this bill, promise, or reserve.');

      const payload: Record<string, unknown> = {
        kind,
        title: cleanTitle,
        actionPrompt: actionPromptInput.trim() || undefined,
        notes: notesInput.trim() || undefined,
        triggerType,
        cadence: triggerType === 'on_incoming_funds' ? 'once' : cadence,
        executionMode,
        asset: selectedAssetChoice.asset,
        chain: selectedAssetChoice.chain,
        ...(triggerType === 'scheduled' && dueDateStr
          ? {
              nextDueAt: new Date(
                dueDateStr.includes('T') ? dueDateStr : `${dueDateStr}T09:00:00Z`
              ).toISOString(),
            }
          : {}),
        ...(expiresDateStr
          ? { expiresAt: new Date(`${expiresDateStr}T23:59:59Z`).toISOString() }
          : {}),
      };

      if (kind === 'payroll') {
        const cleanRows = payrollRows
          .map((r) => ({
            target: r.target.trim(),
            amount: Number(r.amount),
            asset: selectedAssetChoice.asset,
            chain: selectedAssetChoice.chain,
          }))
          .filter((r) => r.target && Number.isFinite(r.amount) && r.amount > 0);
        if (cleanRows.length === 0) {
          throw new Error('Add at least one payroll recipient with a valid amount.');
        }
        payload.recipients = cleanRows;
      } else if (kind === 'reminder') {
        const amt = amountInput.trim() ? Number(amountInput) : 0;
        if (amountInput.trim() && (!Number.isFinite(amt) || amt < 0)) {
          throw new Error('Enter a valid amount or leave blank.');
        }
        if (amt > 0) payload.amount = amt;
        if (recipientInput.trim()) payload.recipient = recipientInput.trim();
      } else {
        const amt = Number(amountInput);
        if (!Number.isFinite(amt) || amt <= 0) {
          throw new Error('Enter a valid amount greater than 0.');
        }
        payload.amount = amt;
        if (kind !== 'to_get') {
          if (!recipientInput.trim()) {
            throw new Error('Enter a recipient (@handle, .iwallet.sui, or wallet address).');
          }
          payload.recipient = recipientInput.trim();
        }
      }

      const res = await backendFetch(`${getBackendBaseUrl()}/api/bills`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok) {
        throw new Error(json?.error || json?.message || 'Could not save schedule.');
      }

      setTitle('');
      setActionPromptInput('');
      setAmountInput('');
      setRecipientInput('');
      setNotesInput('');
      setExpiresDateStr('');
      setPayrollRows([
        { target: '', amount: '' },
        { target: '', amount: '' },
      ]);
      setCreatingMode(false);
      setBannerMsg(
        triggerType === 'on_incoming_funds'
          ? `Saved "${cleanTitle}" — funds will auto-draft & alert you the moment money enters.`
          : `Scheduled "${cleanTitle}"${expiresDateStr ? ` (expires ${expiresDateStr})` : ''}.`
      );
      await loadBills();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save schedule.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAction = async (
    ob: ScheduledObligationClient,
    action: 'draft' | 'settle' | 'pause' | 'resume' | 'delete'
  ) => {
    setBusyId(ob.id);
    setError(null);
    try {
      const base = getBackendBaseUrl();
      if (action === 'delete') {
        await backendFetch(`${base}/api/bills/${encodeURIComponent(ob.id)}`, { method: 'DELETE' });
      } else if (action === 'draft') {
        await backendFetch(`${base}/api/bills/${encodeURIComponent(ob.id)}/draft`, { method: 'POST' });
      } else if (action === 'settle') {
        await backendFetch(`${base}/api/bills/${encodeURIComponent(ob.id)}/settle`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
      } else {
        await backendFetch(`${base}/api/bills/${encodeURIComponent(ob.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: action === 'pause' ? 'paused' : 'active' }),
        });
      }
      await loadBills();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusyId(null);
    }
  };

  const handleSimulateIncoming = async () => {
    const firstWatch = obligations.find(
      (o) => o.triggerType === 'on_incoming_funds' && (o.status === 'active' || o.status === 'drafted')
    );
    const asset = firstWatch?.asset || 'USDC';
    const testAmt = Math.max(25, Math.ceil((firstWatch?.totalAmount || 20) * 1.5));
    setBusyId('__incoming_test__');
    setError(null);
    try {
      const res = await backendFetch(`${getBackendBaseUrl()}/api/bills/incoming-check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: testAmt, asset }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.ok) {
        if (Array.isArray(json.obligations)) setObligations(json.obligations);
        if (json.summary) {
          setSummary(json.summary);
          onSummaryChange?.(json.summary);
        }
        setBannerMsg(json.outcome?.summary || 'Incoming deposit check completed.');
      }
    } catch {
      setError('Could not run incoming-funds draft check.');
    } finally {
      setBusyId(null);
    }
  };

  const filteredObligations = useMemo(() => {
    if (filterTab === 'all') return obligations;
    if (filterTab === 'bills') {
      return obligations.filter(
        (o) =>
          o.kind === 'payment' ||
          o.kind === 'reminder' ||
          o.kind === 'bill' ||
          o.kind === 'allowance' ||
          o.kind === 'payroll'
      );
    }
    if (filterTab === 'promises') {
      return obligations.filter((o) => o.kind === 'promise');
    }
    return obligations.filter((o) => o.kind === 'to_get');
  }, [obligations, filterTab]);

  if (!open || typeof document === 'undefined') return null;

  const reservedUsd = summary?.totalReservedUsdApprox ?? 0;
  const freeToSpendUsd = Math.max(0, totalPortfolioUsd - reservedUsd);
  const activeTemplate = PRESET_TEMPLATES.find((p) => p.id === kind) || PRESET_TEMPLATES[0]!;

  const fieldStyle: React.CSSProperties = {
    width: '100%',
    minHeight: 40,
    padding: '0 12px',
    borderRadius: 11,
    border: '1px solid var(--hig-separator)',
    background: 'var(--hig-surface)',
    color: 'var(--hig-label)',
    fontSize: 14,
    fontWeight: 520,
    boxSizing: 'border-box',
    outline: 'none',
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Bills, Promises and Scheduled Payments"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 99990,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        background: isDark ? 'rgba(0, 0, 0, 0.56)' : 'rgba(15, 23, 42, 0.28)',
        backdropFilter: 'blur(18px) saturate(160%)',
        WebkitBackdropFilter: 'blur(18px) saturate(160%)',
        boxSizing: 'border-box',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 640,
          maxHeight: '88dvh',
          display: 'flex',
          flexDirection: 'column',
          borderRadius: 24,
          background: isDark ? 'rgba(22, 26, 35, 0.96)' : 'rgba(255, 255, 255, 0.97)',
          border: '1px solid var(--hig-separator)',
          boxShadow: isDark
            ? '0 28px 80px rgba(0, 0, 0, 0.65)'
            : '0 24px 72px rgba(15, 23, 42, 0.18)',
          overflow: 'hidden',
        }}
      >
        {/* Apple HIG Sheet Header */}
        <div
          style={{
            padding: '18px 20px 14px',
            borderBottom: '1px solid var(--hig-separator)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexShrink: 0,
          }}
        >
          <div style={{ minWidth: 0 }}>
            <h2
              style={{
                margin: 0,
                fontSize: 18,
                fontWeight: 700,
                letterSpacing: '-0.02em',
                color: 'var(--hig-label)',
              }}
            >
              Schedules &amp; Reminders
            </h2>
            <p
              style={{
                margin: '2px 0 0',
                fontSize: 12.5,
                color: 'var(--hig-label-secondary)',
              }}
            >
              Schedule any payment, transaction reminder, bill, payroll, debt, or deposit trigger so you never forget.
            </p>
          </div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            <button
              type="button"
              onClick={() => {
                setCreatingMode((v) => !v);
                setError(null);
              }}
              className="iw-hig-btn-primary"
              style={{
                height: 34,
                padding: '0 14px',
                borderRadius: 9999,
                fontSize: 13,
                fontWeight: 620,
                cursor: 'pointer',
              }}
            >
              {creatingMode ? 'Cancel' : '+ New'}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Bills and Promises"
              style={{
                width: 34,
                height: 34,
                borderRadius: '50%',
                border: 'none',
                background: 'var(--hig-fill-tertiary)',
                color: 'var(--hig-label-secondary)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                fontSize: 16,
              }}
            >
              ✕
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            padding: '16px 20px 20px',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
          {/* Summary KPI Row */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
              gap: 10,
            }}
          >
            <div
              style={{
                padding: '12px 14px',
                borderRadius: 16,
                background: 'var(--hig-fill-tertiary)',
                border: '1px solid var(--hig-separator)',
              }}
            >
              <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--hig-label-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Drafted Reserve
              </div>
              <div style={{ fontSize: 20, fontWeight: 720, letterSpacing: '-0.02em', color: 'var(--hig-label)', marginTop: 3, fontVariantNumeric: 'tabular-nums' }}>
                ${reservedUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </div>
              <div style={{ fontSize: 11, color: 'var(--hig-label-tertiary)', marginTop: 2 }}>
                ${freeToSpendUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} free
              </div>
            </div>

            <div
              style={{
                padding: '12px 14px',
                borderRadius: 16,
                background: 'var(--hig-fill-tertiary)',
                border: '1px solid var(--hig-separator)',
              }}
            >
              <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--hig-label-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Ready / Due
              </div>
              <div style={{ fontSize: 20, fontWeight: 720, letterSpacing: '-0.02em', color: 'var(--hig-label)', marginTop: 3, fontVariantNumeric: 'tabular-nums' }}>
                {summary?.draftedCount ?? 0}
              </div>
              <div style={{ fontSize: 11, color: 'var(--hig-label-tertiary)', marginTop: 2 }}>
                {summary?.dueSoonCount ?? 0} due in 7d
              </div>
            </div>

            <div
              style={{
                padding: '12px 14px',
                borderRadius: 16,
                background: 'var(--hig-fill-tertiary)',
                border: '1px solid var(--hig-separator)',
              }}
            >
              <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--hig-label-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Watch Deposits
              </div>
              <div style={{ fontSize: 20, fontWeight: 720, letterSpacing: '-0.02em', color: 'var(--hig-label)', marginTop: 3, fontVariantNumeric: 'tabular-nums' }}>
                {summary?.incomingWatchCount ?? 0}
              </div>
              <div style={{ fontSize: 11, color: 'var(--hig-label-tertiary)', marginTop: 2 }}>
                Debts &amp; To-Get
              </div>
            </div>
          </div>

          {bannerMsg && (
            <div
              style={{
                padding: '10px 14px',
                borderRadius: 13,
                background: 'rgba(16, 185, 129, 0.12)',
                border: '1px solid rgba(16, 185, 129, 0.30)',
                color: isDark ? '#6ee7b7' : '#047857',
                fontSize: 12.5,
                fontWeight: 560,
                lineHeight: 1.45,
              }}
            >
              {bannerMsg}
            </div>
          )}

          {error && (
            <div
              role="alert"
              style={{
                padding: '10px 14px',
                borderRadius: 13,
                background: 'rgba(239, 68, 68, 0.10)',
                border: '1px solid rgba(239, 68, 68, 0.30)',
                color: '#ef4444',
                fontSize: 12.5,
                fontWeight: 560,
              }}
            >
              {error}
            </div>
          )}

          {/* Create Schedule / Promise Form */}
          {creatingMode && (
            <form
              onSubmit={handleCreate}
              style={{
                padding: 16,
                borderRadius: 18,
                background: 'var(--hig-surface-secondary)',
                border: '1px solid var(--hig-separator)',
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              {/* 5 Quick Type Chips */}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {PRESET_TEMPLATES.map((p) => {
                  const active = kind === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => applyPreset(p.id)}
                      style={{
                        padding: '6px 11px',
                        borderRadius: 9999,
                        border: active
                          ? '1px solid var(--hig-tint)'
                          : '1px solid var(--hig-separator)',
                        background: active ? 'var(--hig-tint)' : 'var(--hig-surface)',
                        color: active ? 'var(--hig-tint-fg, #ffffff)' : 'var(--hig-label)',
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>
              <div style={{ fontSize: 12, color: 'var(--hig-label-secondary)' }}>
                {activeTemplate.hint}
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--hig-label-secondary)', marginBottom: 4 }}>
                  Name
                </label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={activeTemplate.placeholderTitle}
                  style={fieldStyle}
                />
              </div>

              {/* Vault Asset & Chain Picker */}
              <div>
                <span style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--hig-label-secondary)', marginBottom: 5 }}>
                  Vault Asset
                </span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {ASSET_CHOICES.map((c) => {
                    const active = assetKey === c.key;
                    return (
                      <button
                        key={c.key}
                        type="button"
                        onClick={() => setAssetKey(c.key)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '5px 10px',
                          borderRadius: 9999,
                          border: active
                            ? '1px solid var(--hig-tint)'
                            : '1px solid var(--hig-separator)',
                          background: active ? 'var(--hig-fill-secondary)' : 'var(--hig-surface)',
                          color: 'var(--hig-label)',
                          fontSize: 12,
                          fontWeight: active ? 650 : 540,
                          cursor: 'pointer',
                        }}
                      >
                        <CryptoAssetEmblem symbol={c.asset} chain={c.chain} size={16} showChainBadge={false} />
                        <span>{c.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Recipient(s) & Amount */}
              {kind === 'payroll' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--hig-label-secondary)' }}>
                      Team Recipients ({selectedAssetChoice.asset})
                    </span>
                    <button
                      type="button"
                      onClick={() => setPayrollRows((prev) => [...prev, { target: '', amount: '' }])}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: 'var(--hig-label)',
                        fontSize: 12,
                        fontWeight: 650,
                        cursor: 'pointer',
                      }}
                    >
                      + Add Member
                    </button>
                  </div>
                  {payrollRows.map((row, idx) => (
                    <div key={idx} style={{ display: 'grid', gridTemplateColumns: '1.5fr 1fr auto', gap: 6 }}>
                      <input
                        type="text"
                        value={row.target}
                        onChange={(e) =>
                          setPayrollRows((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, target: e.target.value } : r))
                          )
                        }
                        placeholder="@teammate or 0x..."
                        style={fieldStyle}
                      />
                      <input
                        {...DECIMAL_AMOUNT_INPUT_PROPS}
                        value={row.amount}
                        onKeyDown={blockNonDecimalKeyDown}
                        onChange={(e) =>
                          setPayrollRows((prev) =>
                            prev.map((r, i) =>
                              i === idx ? { ...r, amount: sanitizeDecimalAmountInput(e.target.value) } : r
                            )
                          )
                        }
                        placeholder="Amount"
                        style={fieldStyle}
                      />
                      {payrollRows.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setPayrollRows((prev) => prev.filter((_, i) => i !== idx))}
                          aria-label="Remove row"
                          style={{
                            width: 36,
                            borderRadius: 10,
                            border: '1px solid var(--hig-separator)',
                            background: 'var(--hig-surface)',
                            color: 'var(--hig-label-secondary)',
                            cursor: 'pointer',
                          }}
                        >
                          ✕
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: kind === 'to_get' ? '1fr' : '1.4fr 1fr',
                    gap: 8,
                  }}
                >
                  {kind !== 'to_get' && (
                    <div>
                      <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--hig-label-secondary)', marginBottom: 4 }}>
                        Recipient {kind === 'reminder' ? '(Optional)' : ''}
                      </label>
                      <input
                        type="text"
                        required={kind !== 'reminder'}
                        value={recipientInput}
                        onChange={(e) => setRecipientInput(e.target.value)}
                        placeholder="@handle, .iwallet.sui, or address"
                        style={fieldStyle}
                      />
                    </div>
                  )}
                  <div>
                    <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--hig-label-secondary)', marginBottom: 4 }}>
                      Amount ({selectedAssetChoice.asset}){kind === 'reminder' ? ' (Optional)' : ''}
                    </label>
                    <input
                      {...DECIMAL_AMOUNT_INPUT_PROPS}
                      required={kind !== 'reminder'}
                      value={amountInput}
                      onKeyDown={blockNonDecimalKeyDown}
                      onChange={(e) => setAmountInput(sanitizeDecimalAmountInput(e.target.value))}
                      placeholder={kind === 'reminder' ? 'Optional' : '15'}
                      style={fieldStyle}
                    />
                  </div>
                </div>
              )}

              {kind === 'reminder' && (
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--hig-label-secondary)', marginBottom: 4 }}>
                    Transaction / Action to Run (Optional)
                  </label>
                  <input
                    type="text"
                    value={actionPromptInput}
                    onChange={(e) => setActionPromptInput(e.target.value)}
                    placeholder="e.g. Swap 5 SUI to USDC · Claim staking rewards · Cash out 50 USDC to OPay"
                    style={fieldStyle}
                  />
                </div>
              )}

              {/* Trigger Mode + Cadence + Expiry Date */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div>
                  <span style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--hig-label-secondary)', marginBottom: 4 }}>
                    When to Trigger
                  </span>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '1fr 1fr',
                      gap: 4,
                      padding: 3,
                      borderRadius: 11,
                      background: 'var(--hig-fill-tertiary)',
                    }}
                  >
                    {(
                      [
                        { id: 'scheduled', label: 'Calendar' },
                        { id: 'on_incoming_funds', label: 'Money Enters' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setTriggerType(opt.id)}
                        style={{
                          minHeight: 32,
                          borderRadius: 8,
                          border: 'none',
                          background: triggerType === opt.id ? 'var(--hig-surface)' : 'transparent',
                          color: 'var(--hig-label)',
                          fontSize: 12,
                          fontWeight: triggerType === opt.id ? 640 : 520,
                          cursor: 'pointer',
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <span style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--hig-label-secondary)', marginBottom: 4 }}>
                    Action Mode
                  </span>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '1fr 1fr',
                      gap: 4,
                      padding: 3,
                      borderRadius: 11,
                      background: 'var(--hig-fill-tertiary)',
                    }}
                  >
                    {(
                      [
                        { id: 'auto_draft', label: 'Auto-Draft' },
                        { id: 'remind_only', label: 'Remind Only' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setExecutionMode(opt.id)}
                        style={{
                          minHeight: 32,
                          borderRadius: 8,
                          border: 'none',
                          background: executionMode === opt.id ? 'var(--hig-surface)' : 'transparent',
                          color: 'var(--hig-label)',
                          fontSize: 12,
                          fontWeight: executionMode === opt.id ? 640 : 520,
                          cursor: 'pointer',
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {triggerType === 'scheduled' && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
                  <div>
                    <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--hig-label-secondary)', marginBottom: 4 }}>
                      Repeat
                    </label>
                    <select
                      value={cadence}
                      onChange={(e) => setCadence(e.target.value as ObligationCadenceClient)}
                      style={fieldStyle}
                    >
                      <option value="monthly">Monthly</option>
                      <option value="weekly">Weekly</option>
                      <option value="biweekly">Every 2 Weeks</option>
                      <option value="daily">Daily</option>
                      <option value="once">One-Time</option>
                    </select>
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--hig-label-secondary)', marginBottom: 4 }}>
                      Next Due Date &amp; Time
                    </label>
                    <input
                      type="datetime-local"
                      value={dueDateStr}
                      onChange={(e) => setDueDateStr(e.target.value)}
                      style={fieldStyle}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--hig-label-secondary)', marginBottom: 4 }}>
                      Expires On (Optional)
                    </label>
                    <input
                      type="date"
                      value={expiresDateStr}
                      onChange={(e) => setExpiresDateStr(e.target.value)}
                      style={fieldStyle}
                    />
                  </div>
                </div>
              )}

              <div>
                <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--hig-label-secondary)', marginBottom: 4 }}>
                  Note / Bill Details (Optional)
                </label>
                <input
                  type="text"
                  value={notesInput}
                  onChange={(e) => setNotesInput(e.target.value)}
                  placeholder="Account ref, meter number, or why you promised this"
                  style={fieldStyle}
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="iw-hig-btn-primary"
                style={{
                  minHeight: 44,
                  borderRadius: 9999,
                  fontSize: 14,
                  fontWeight: 640,
                  cursor: 'pointer',
                }}
              >
                {submitting
                  ? 'Saving…'
                  : triggerType === 'on_incoming_funds'
                    ? 'Save & Watch Incoming Funds'
                    : 'Save Recurring Schedule'}
              </button>
            </form>
          )}

          {/* Filter Segmented Control */}
          <div
            role="tablist"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
              gap: 4,
              padding: 4,
              borderRadius: 12,
              background: 'var(--hig-fill-tertiary)',
            }}
          >
            {(
              [
                { id: 'all', label: `All (${obligations.length})` },
                { id: 'bills', label: 'Scheduled' },
                { id: 'promises', label: 'Debts' },
                { id: 'to_get', label: 'To-Get' },
              ] as const
            ).map((t) => {
              const active = filterTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setFilterTab(t.id)}
                  style={{
                    minHeight: 32,
                    borderRadius: 9,
                    border: 'none',
                    background: active ? 'var(--hig-surface)' : 'transparent',
                    color: active ? 'var(--hig-label)' : 'var(--hig-label-secondary)',
                    fontSize: 12,
                    fontWeight: active ? 640 : 520,
                    cursor: 'pointer',
                    boxShadow: active ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
                  }}
                >
                  {t.label}
                </button>
              );
            })}
          </div>

          {/* Obligation List */}
          {loading && obligations.length === 0 ? (
            <div style={{ padding: '32px 12px', textAlign: 'center', fontSize: 13, color: 'var(--hig-label-secondary)' }}>
              Loading your bills &amp; promises…
            </div>
          ) : filteredObligations.length === 0 ? (
            <div
              style={{
                padding: '28px 18px',
                borderRadius: 18,
                border: '1px dashed var(--hig-separator)',
                textAlign: 'center',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <div style={{ fontSize: 14.5, fontWeight: 650, color: 'var(--hig-label)' }}>
                No scheduled bills or promises yet
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--hig-label-secondary)', maxWidth: 400, lineHeight: 1.5 }}>
                Add monthly bills (with expiry dates), weekly allowances, team payroll, or student debts &amp; to-get reserves — or just say it in Voice/Chat.
              </div>
              <button
                type="button"
                onClick={() => setCreatingMode(true)}
                className="iw-hig-btn-primary"
                style={{
                  marginTop: 4,
                  height: 36,
                  padding: '0 16px',
                  borderRadius: 9999,
                  fontSize: 13,
                  fontWeight: 620,
                  cursor: 'pointer',
                }}
              >
                + Add First Bill or Promise
              </button>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {filteredObligations.map((ob) => {
                const isBusy = busyId === ob.id;
                const statusBadge =
                  ob.status === 'drafted'
                    ? { label: `Drafted · ${ob.reservedAmount} ${ob.asset}`, bg: 'rgba(16, 185, 129, 0.14)', color: isDark ? '#6ee7b7' : '#047857' }
                    : ob.status === 'due'
                      ? { label: 'Due Now', bg: 'rgba(245, 158, 11, 0.16)', color: isDark ? '#fcd34d' : '#b45309' }
                      : ob.status === 'paid'
                        ? { label: 'Settled ✓', bg: 'var(--hig-fill-tertiary)', color: 'var(--hig-label-secondary)' }
                        : ob.status === 'expired'
                          ? { label: 'Expired', bg: 'var(--hig-fill-tertiary)', color: 'var(--hig-label-tertiary)' }
                          : ob.status === 'paused'
                            ? { label: 'Paused', bg: 'var(--hig-fill-tertiary)', color: 'var(--hig-label-tertiary)' }
                            : ob.triggerType === 'on_incoming_funds'
                              ? { label: 'Watches Deposits', bg: 'rgba(59, 130, 246, 0.13)', color: isDark ? '#93c5fd' : '#1d4ed8' }
                              : { label: `${ob.cadence[0]!.toUpperCase()}${ob.cadence.slice(1)}`, bg: 'var(--hig-fill-tertiary)', color: 'var(--hig-label-secondary)' };

                const recipientLine =
                  ob.recipients.length === 0
                    ? ob.kind === 'reminder'
                      ? ob.actionPrompt || 'Transaction Reminder'
                      : 'Self-Reserve · To-Get List'
                    : ob.recipients.length === 1
                      ? `To ${ob.recipients[0]!.target}`
                      : `${ob.recipients.length} recipients: ${ob.recipients.map((r) => r.target).join(', ')}`;

                return (
                  <div
                    key={ob.id}
                    style={{
                      padding: '13px 15px',
                      borderRadius: 16,
                      background: 'var(--hig-surface-secondary)',
                      border: '1px solid var(--hig-separator)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                        <CryptoAssetEmblem symbol={ob.asset} chain={ob.chain} size={30} />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 14, fontWeight: 660, color: 'var(--hig-label)', lineHeight: 1.25 }}>
                            {ob.title}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--hig-label-secondary)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {recipientLine}
                          </div>
                        </div>
                      </div>
                      <div style={{ textAlign: 'right', flexShrink: 0 }}>
                        <div style={{ fontSize: 15, fontWeight: 720, color: 'var(--hig-label)', fontVariantNumeric: 'tabular-nums' }}>
                          {ob.totalAmount > 0 ? `${ob.totalAmount} ${ob.asset}` : 'Reminder'}
                        </div>
                        <span
                          style={{
                            display: 'inline-block',
                            marginTop: 3,
                            padding: '2px 8px',
                            borderRadius: 9999,
                            background: statusBadge.bg,
                            color: statusBadge.color,
                            fontSize: 11,
                            fontWeight: 640,
                          }}
                        >
                          {statusBadge.label}
                        </span>
                      </div>
                    </div>

                    {/* Schedule metadata row */}
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, fontSize: 11.5, color: 'var(--hig-label-tertiary)' }}>
                      {ob.triggerType === 'scheduled' && ob.nextDueAt && (
                        <span>Next due: <strong style={{ color: 'var(--hig-label-secondary)' }}>{formatShortDate(ob.nextDueAt)}</strong></span>
                      )}
                      {ob.expiresAt && (
                        <span>Expires: <strong style={{ color: 'var(--hig-label-secondary)' }}>{formatShortDate(ob.expiresAt)}</strong></span>
                      )}
                      <span>{ob.executionMode === 'auto_draft' ? 'Auto-drafts funds' : 'Remind only'}</span>
                      {ob.runCount > 0 && <span>Paid {ob.runCount}×</span>}
                    </div>

                    {ob.notes && (
                      <div style={{ fontSize: 12, color: 'var(--hig-label-secondary)', lineHeight: 1.4 }}>
                        {ob.notes}
                      </div>
                    )}

                    {/* Action buttons */}
                    {ob.status !== 'paid' && ob.status !== 'expired' && ob.status !== 'cancelled' && (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, paddingTop: 4 }}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          {ob.recipients.length > 0 || ob.kind === 'reminder' ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                onClose();
                                onExecuteInChat(
                                  ob.executionPrompt ||
                                    ob.actionPrompt ||
                                    (ob.recipients.length > 0
                                      ? `Send ${ob.totalAmount} ${ob.asset} to ${ob.recipients[0]!.target} for "${ob.title}"`
                                      : ob.title)
                                );
                              }}
                              className="iw-hig-btn-primary"
                              style={{
                                height: 30,
                                padding: '0 12px',
                                borderRadius: 9999,
                                fontSize: 12,
                                fontWeight: 620,
                                cursor: 'pointer',
                              }}
                            >
                              {ob.recipients.length > 0 ? 'Pay Now →' : 'Run Now →'}
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleAction(ob, 'settle')}
                              className="iw-hig-btn-primary"
                              style={{
                                height: 30,
                                padding: '0 12px',
                                borderRadius: 9999,
                                fontSize: 12,
                                fontWeight: 620,
                                cursor: 'pointer',
                              }}
                            >
                              Mark Bought ✓
                            </button>
                          )}

                          {ob.status === 'active' && ob.totalAmount > 0 && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleAction(ob, 'draft')}
                              style={{
                                height: 30,
                                padding: '0 10px',
                                borderRadius: 9999,
                                border: '1px solid var(--hig-separator)',
                                background: 'var(--hig-surface)',
                                color: 'var(--hig-label)',
                                fontSize: 12,
                                fontWeight: 580,
                                cursor: 'pointer',
                              }}
                            >
                              Draft Now
                            </button>
                          )}

                          {(ob.recipients.length > 0 || ob.kind === 'reminder') && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleAction(ob, 'settle')}
                              style={{
                                height: 30,
                                padding: '0 10px',
                                borderRadius: 9999,
                                border: '1px solid var(--hig-separator)',
                                background: 'var(--hig-surface)',
                                color: 'var(--hig-label-secondary)',
                                fontSize: 12,
                                fontWeight: 560,
                                cursor: 'pointer',
                              }}
                            >
                              {ob.recipients.length > 0 ? 'Mark Paid' : 'Mark Done'}
                            </button>
                          )}
                        </div>

                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleAction(ob, ob.status === 'paused' ? 'resume' : 'pause')}
                            style={{
                              height: 28,
                              padding: '0 9px',
                              borderRadius: 9999,
                              border: 'none',
                              background: 'transparent',
                              color: 'var(--hig-label-secondary)',
                              fontSize: 12,
                              fontWeight: 580,
                              cursor: 'pointer',
                            }}
                          >
                            {ob.status === 'paused' ? 'Resume' : 'Pause'}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleAction(ob, 'delete')}
                            style={{
                              height: 28,
                              padding: '0 9px',
                              borderRadius: 9999,
                              border: 'none',
                              background: 'transparent',
                              color: '#ef4444',
                              fontSize: 12,
                              fontWeight: 580,
                              cursor: 'pointer',
                            }}
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer Bar */}
        <div
          style={{
            padding: '12px 20px',
            borderTop: '1px solid var(--hig-separator)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
            flexShrink: 0,
          }}
        >
          <span style={{ fontSize: 11.5, color: 'var(--hig-label-tertiary)' }}>
            Non-custodial drafts · Voice &amp; Chat synced (`/bills`)
          </span>
          {(summary?.incomingWatchCount ?? 0) > 0 && (
            <button
              type="button"
              disabled={busyId === '__incoming_test__'}
              onClick={() => void handleSimulateIncoming()}
              style={{
                height: 30,
                padding: '0 11px',
                borderRadius: 9999,
                border: '1px solid var(--hig-separator)',
                background: 'var(--hig-surface)',
                color: 'var(--hig-label)',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {busyId === '__incoming_test__' ? 'Drafting…' : 'Simulate Incoming Deposit'}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
