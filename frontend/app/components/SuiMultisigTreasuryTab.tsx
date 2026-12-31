'use client';

import React, { useCallback, useEffect, useState } from 'react';
import AppleOptionPicker from './AppleOptionPicker';
import { getBackendBaseUrl } from '../lib/googleAuth';
import {
  blockNonDecimalKeyDown,
  blockNonIntegerKeyDown,
  DECIMAL_AMOUNT_INPUT_PROPS,
  INTEGER_AMOUNT_INPUT_PROPS,
  sanitizeDecimalAmountInput,
  sanitizeIntegerInput,
} from '../lib/numericInput';
import { useStudioTheme } from '../providers';
import { ShimmerBar, ShimmerListRows, ShimmerStatGrid } from './ShimmerSkeleton';
import SuiLogo from './SuiLogo';

export interface SuiMultisigTreasuryTabProps {
  activeNetwork?: 'devnet' | 'testnet' | 'mainnet';
  onAskAiInChat?: (prompt: string) => void;
  isMobile?: boolean;
}

interface SuiMultisigPolicyView {
  targetAddress: string;
  network: 'devnet' | 'testnet' | 'mainnet';
  threshold: number;
  signers: Array<{ label: string; weight: number; scheme?: string }>;
  minStablecoinPct: number;
  maxSingleTokenPct: number;
  monthlyBurnUsd: number;
  minRunwayMonths: number;
  maxTradeImpactBps: number;
  watcherEnabled: boolean;
  watcherIntervalMinutes: number;
  autoDraftProposal: boolean;
}

interface SuiMultisigMetaView {
  inputAddress: string;
  derivedMultisigAddress: string | null;
  addressMatchesSigners: boolean | null;
  threshold: number;
  totalWeight: number;
  signersCount: number;
  network: 'devnet' | 'testnet' | 'mainnet';
  explorerUrl: string;
}

interface SuiTreasuryStatusPayload {
  policy: SuiMultisigPolicyView;
  lastCheckedAt: string | null;
  multisig: SuiMultisigMetaView;
  latestAudit: {
    address: string;
    network: string;
    totalValueUsd: number;
    suiBalance: number;
    stablecoinValueUsd: number;
    stablecoinPct: number;
    maxSingleAssetPct: number;
    holdings: Array<{
      coinType: string;
      symbol: string;
      amount: number;
      priceUsd: number | null;
      valueUsd: number;
      allocationPct: number;
      isStablecoin: boolean;
    }>;
    alerts?: Array<{ severity: 'info' | 'warning' | 'critical'; code: string; message: string }>;
  } | null;
  runwayMonths: number | null;
  breachesDetected: boolean;
  breaches: string[];
  latestSizing: {
    sellSymbol: string;
    sellTokenAmount: number;
    rebalanceUsd: number;
    deepestPool?: {
      name: string;
      dex: string;
      reserveUsd: number;
      poolUrl: string;
    } | null;
    estimatedPriceImpactBps: number;
    maxAllowedImpactBps: number;
    recommendedTranches: number;
    trancheSizeUsd: number;
    executionStrategy: 'SINGLE_SWAP' | 'SPLIT_TWAP';
    rationale: string;
  } | null;
  draftedProposals: Array<{
    id: string;
    createdAt: string;
    unsignedPtbBase64: string;
    summaryMemo: string;
    policyBreaches: string[];
    tradeSizing?: {
      sellSymbol: string;
      sellTokenAmount: number;
      rebalanceUsd: number;
      executionStrategy: 'SINGLE_SWAP' | 'SPLIT_TWAP';
      recommendedTranches: number;
      estimatedPriceImpactBps: number;
    };
  }>;
}

function fmtUsd(val: number): string {
  if (!Number.isFinite(val)) return '$0';
  if (val >= 1_000_000) return `$${(val / 1_000_000).toFixed(2)}M`;
  if (val >= 1_000) return `$${(val / 1_000).toFixed(1)}K`;
  return `$${val.toFixed(2)}`;
}

function shortAddr(addr?: string | null): string {
  const s = String(addr || '').trim();
  if (!s) return 'Not configured';
  if (s.length <= 16) return s;
  return `${s.slice(0, 8)}…${s.slice(-6)}`;
}

export default function SuiMultisigTreasuryTab({
  activeNetwork,
  onAskAiInChat,
  isMobile = false,
}: SuiMultisigTreasuryTabProps) {
  const { theme } = useStudioTheme();
  const [status, setStatus] = useState<SuiTreasuryStatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [togglingWatcher, setTogglingWatcher] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showVaultDetails, setShowVaultDetails] = useState(false);
  const [expandedProposalIds, setExpandedProposalIds] = useState<Record<string, boolean>>({});

  // Editable policy fields (neatly tucked inside the Vault Details drawer)
  const [targetAddress, setTargetAddress] = useState('');
  const [network, setNetwork] = useState<'devnet' | 'testnet' | 'mainnet'>(activeNetwork || 'testnet');
  const [threshold, setThreshold] = useState('2');
  const [minStablecoinPct, setMinStablecoinPct] = useState('25');
  const [maxSingleTokenPct, setMaxSingleTokenPct] = useState('65');
  const [monthlyBurnUsd, setMonthlyBurnUsd] = useState('10000');
  const [minRunwayMonths, setMinRunwayMonths] = useState('6');
  const [maxTradeImpactBps, setMaxTradeImpactBps] = useState('50');

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch(`${getBackendBaseUrl()}/api/sui/guard/treasury/status`);
      if (!res.ok) return;
      const json = (await res.json()) as SuiTreasuryStatusPayload;
      setStatus(json);
      if (json?.policy) {
        setTargetAddress(json.policy.targetAddress || '');
        setNetwork(json.policy.network || 'testnet');
        setThreshold(String(json.policy.threshold ?? 2));
        setMinStablecoinPct(String(json.policy.minStablecoinPct ?? 25));
        setMaxSingleTokenPct(String(json.policy.maxSingleTokenPct ?? 65));
        setMonthlyBurnUsd(String(json.policy.monthlyBurnUsd ?? 10000));
        setMinRunwayMonths(String(json.policy.minRunwayMonths ?? 6));
        setMaxTradeImpactBps(String(json.policy.maxTradeImpactBps ?? 50));
      }
    } catch {
      // ignore transient errors
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    if (!activeNetwork) return;
    setNetwork(activeNetwork);
    if (status?.policy && status.policy.network !== activeNetwork) {
      void fetch(`${getBackendBaseUrl()}/api/sui/guard/treasury/policy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ network: activeNetwork }),
      })
        .then(() => loadStatus())
        .catch(() => {});
    }
  }, [activeNetwork, status?.policy?.network, loadStatus]);

  const handleToggleWatcher = async () => {
    if (!status?.policy) return;
    setTogglingWatcher(true);
    try {
      const res = await fetch(`${getBackendBaseUrl()}/api/sui/guard/watchers/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ treasuryWatcherEnabled: !status.policy.watcherEnabled }),
      });
      if (res.ok) await loadStatus();
    } catch {
      // ignore
    } finally {
      setTogglingWatcher(false);
    }
  };

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyAction('save');
    setFeedback(null);
    try {
      const res = await fetch(`${getBackendBaseUrl()}/api/sui/guard/treasury/policy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetAddress: targetAddress.trim(),
          network,
          threshold: Number(threshold) || 2,
          minStablecoinPct: Number(minStablecoinPct) || 25,
          maxSingleTokenPct: Number(maxSingleTokenPct) || 65,
          monthlyBurnUsd: Number(monthlyBurnUsd) || 0,
          minRunwayMonths: Number(minRunwayMonths) || 6,
          maxTradeImpactBps: Number(maxTradeImpactBps) || 50,
        }),
      });
      if (res.ok) {
        setFeedback('Sui MultiSig policy updated.');
        await loadStatus();
      } else {
        setFeedback('Could not update policy.');
      }
    } catch {
      setFeedback('Could not reach Sui Treasury service.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleAuditNow = async () => {
    setBusyAction('check');
    setFeedback(null);
    try {
      const res = await fetch(`${getBackendBaseUrl()}/api/sui/guard/treasury/check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address: targetAddress.trim() || undefined }),
      });
      const json = await res.json().catch(() => null);
      if (json?.ok === false && json?.error) {
        setFeedback(json.error);
        setShowVaultDetails(true);
      } else if (res.ok) {
        setFeedback(
          json?.breachesDetected
            ? `${json.breaches?.length || 1} policy breach(es) detected.`
            : 'Sui MultiSig treasury is balanced within policy.'
        );
        await loadStatus();
      }
    } catch {
      setFeedback('Could not reach Sui RPC.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } catch {
      // ignore
    }
  };

  const cardBg = theme.isDark ? '#14151a' : '#ffffff';
  const cardBorder = theme.isDark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(15, 17, 23, 0.10)';
  const ceramicBg = theme.isDark ? '#1b1d24' : '#f7f6f2';
  const ceramicBorder = theme.isDark ? 'rgba(255, 255, 255, 0.08)' : '#e6e4dc';
  const emeraldBg = theme.isDark ? 'var(--hig-green-soft)' : '#ecfdf5';
  const emeraldBorder = theme.isDark ? 'rgba(16, 185, 129, 0.36)' : 'rgba(16, 185, 129, 0.44)';
  const emeraldText = theme.isDark ? '#6ee7b7' : '#059669';
  const vermilionBg = theme.isDark ? 'var(--hig-tint-soft)' : 'var(--hig-tint-soft)';
  const vermilionBorder = theme.isDark ? 'var(--hig-tint-border)' : 'var(--hig-tint-soft)';
  const vermilionText = theme.isDark ? 'var(--hig-tint)' : 'var(--hig-tint)';
  const linkColor = theme.isDark ? 'var(--hig-tint)' : '#c2410c';

  if (loading && !status) {
    return (
      <div
        role="status"
        aria-label="Loading Sui MultiSig treasury"
        style={{
          background: cardBg,
          border: `1px solid ${cardBorder}`,
          borderRadius: 24,
          padding: 24,
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7, flex: 1 }}>
            <ShimmerBar width={185} height={17} radius={6} />
            <ShimmerBar width={230} height={11} radius={5} />
          </div>
          <ShimmerBar width={118} height={28} radius={999} />
        </div>
        <ShimmerStatGrid cols={2} isMobile={isMobile} />
        <ShimmerBar height={16} radius={999} />
        <ShimmerListRows count={2} label="Loading Sui MultiSig treasury policy" />
      </div>
    );
  }

  const policy = status?.policy;
  const multisig = status?.multisig;
  const audit = status?.latestAudit;
  const sizing = status?.latestSizing;
  const proposals = status?.draftedProposals || [];
  const latestProposal = proposals[0] || null;

  const stablePct = Math.max(0, Math.min(100, audit?.stablecoinPct ?? 0));
  const volatilePct = Math.max(0, Math.min(100, audit ? 100 - stablePct : 0));
  const floorPct = Math.max(0, Math.min(100, policy?.minStablecoinPct ?? 25));
  const capPct = Math.max(0, Math.min(100, policy?.maxSingleTokenPct ?? 65));
  const isStableBelowFloor = Boolean(audit && policy && stablePct < floorPct);
  const isExposureOverCap = Boolean(audit && policy && (audit.maxSingleAssetPct ?? volatilePct) > capPct);
  const hasDrift = Boolean(status?.breachesDetected || isStableBelowFloor || isExposureOverCap);
  const isWatching = Boolean(policy?.watcherEnabled);

  const exposureLabel = (() => {
    if (!audit?.holdings?.length) return 'SUI + DEEP EXPOSURE';
    const nonStables = audit.holdings
      .filter((h) => !h.isStablecoin)
      .slice(0, 2)
      .map((h) => h.symbol);
    return nonStables.length > 0 ? `${nonStables.join(' + ')} EXPOSURE` : 'VOLATILE EXPOSURE';
  })();

  const statusPillBg = !isWatching ? ceramicBg : hasDrift ? vermilionBg : emeraldBg;
  const statusPillBorder = !isWatching ? ceramicBorder : hasDrift ? vermilionBorder : emeraldBorder;
  const statusPillColor = !isWatching ? theme.textSecondary : hasDrift ? vermilionText : emeraldText;
  const statusPillText = !isWatching
    ? '● WATCHER PAUSED'
    : hasDrift
      ? '● DRIFT DETECTED'
      : '● POLICY BALANCED';

  const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '7px 10px',
    borderRadius: 9,
    fontSize: 12,
    background: theme.isDark ? '#14151a' : '#ffffff',
    border: `1px solid ${cardBorder}`,
    color: theme.textPrimary,
    outline: 'none',
    boxSizing: 'border-box',
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, width: '100%' }}>
      {/* Main Elevated Sui MultiSig Vault Card — exact editorial parity with SquadsTreasuryTab */}
      <div
        style={{
          background: cardBg,
          border: `1.5px solid ${hasDrift && isWatching ? vermilionBorder : cardBorder}`,
          borderRadius: 24,
          padding: isMobile ? 18 : 24,
          boxShadow: theme.isDark
            ? '0 20px 56px var(--hig-surface-secondary)'
            : '0 20px 52px rgba(15, 17, 23, 0.06), 0 4px 14px rgba(15, 17, 23, 0.03)',
          display: 'flex',
          flexDirection: 'column',
          gap: 18,
        }}
      >
        {/* Header Row */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
            paddingBottom: 14,
            borderBottom: `1px solid ${cardBorder}`,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div
              style={{
                width: 42,
                height: 42,
                borderRadius: 12,
                background: '#0f1117',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <SuiLogo size={22} variant="brand" />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span
                style={{
                  fontSize: isMobile ? 17 : 19,
                  fontWeight: 800,
                  letterSpacing: '-0.025em',
                  color: theme.textPrimary,
                }}
              >
                Sui MultiSig Vault
              </span>
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  letterSpacing: '0.07em',
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  color: theme.textMuted,
                }}
              >
                {audit ? `${fmtUsd(audit.totalValueUsd)} TRACKED · ` : ''}
                {multisig
                  ? `${multisig.threshold}-OF-${multisig.totalWeight} MULTISIG · ${multisig.network.toUpperCase()}`
                  : 'SUI · DEEP · USDC POLICY'}
              </span>
            </div>
          </div>

          <div
            style={{
              padding: '6px 13px',
              borderRadius: 999,
              background: statusPillBg,
              border: `1px solid ${statusPillBorder}`,
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              fontSize: 11,
              fontWeight: 700,
              letterSpacing: '0.07em',
              color: statusPillColor,
              whiteSpace: 'nowrap',
            }}
          >
            {statusPillText}
          </div>
        </div>

        {/* Two Large Live Allocation Readouts (or Shimmer while auditing) */}
        {busyAction === 'check' ? (
          <ShimmerStatGrid cols={2} isMobile={isMobile} />
        ) : (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr',
              gap: 14,
            }}
          >
            {/* Volatile Exposure Tile */}
            <div
              style={{
                padding: isMobile ? '16px 18px' : '18px 20px',
                borderRadius: 18,
                background: ceramicBg,
                border: `1px solid ${ceramicBorder}`,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <span
                style={{
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  fontSize: 10.5,
                  fontWeight: 700,
                  letterSpacing: '0.09em',
                  color: theme.textMuted,
                }}
              >
                {exposureLabel}
              </span>
              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 10 }}>
                <span
                  style={{
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    fontSize: isMobile ? 34 : 38,
                    fontWeight: 800,
                    fontVariantNumeric: 'tabular-nums',
                    letterSpacing: '-0.04em',
                    color: theme.textPrimary,
                    lineHeight: 1.05,
                  }}
                >
                  {audit ? `${Math.round(audit.maxSingleAssetPct)}%` : '--'}
                </span>
                <span
                  style={{
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    fontSize: 11,
                    fontWeight: 700,
                    color: isExposureOverCap ? vermilionText : theme.textMuted,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {isExposureOverCap ? `OVER ${capPct}% CAP` : `MAX ${capPct}% CAP`}
                </span>
              </div>
              <span style={{ fontSize: 11.5, color: theme.textSecondary }}>
                {audit
                  ? `${fmtUsd(Math.max(0, audit.totalValueUsd - audit.stablecoinValueUsd))} non-stablecoin holdings`
                  : policy?.targetAddress
                    ? 'Ready to audit on Sui RPC'
                    : 'Set a Sui 0x MultiSig address in Vault Details or Chat'}
              </span>
            </div>

            {/* Stablecoin Runway Tile */}
            <div
              style={{
                padding: isMobile ? '16px 18px' : '18px 20px',
                borderRadius: 18,
                background: isStableBelowFloor ? vermilionBg : emeraldBg,
                border: `1.5px solid ${isStableBelowFloor ? vermilionBorder : emeraldBorder}`,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <span
                style={{
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  fontSize: 10.5,
                  fontWeight: 700,
                  letterSpacing: '0.09em',
                  color: isStableBelowFloor ? vermilionText : emeraldText,
                }}
              >
                USDC STABLECOIN RUNWAY
              </span>
              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 10 }}>
                <span
                  style={{
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    fontSize: isMobile ? 34 : 38,
                    fontWeight: 800,
                    fontVariantNumeric: 'tabular-nums',
                    letterSpacing: '-0.04em',
                    color: theme.textPrimary,
                    lineHeight: 1.05,
                  }}
                >
                  {audit ? `${Math.round(stablePct)}%` : '--'}
                </span>
                <span
                  style={{
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    fontSize: 11,
                    fontWeight: 700,
                    color: isStableBelowFloor ? vermilionText : emeraldText,
                    whiteSpace: 'nowrap',
                  }}
                >
                  FLOOR {floorPct}%
                </span>
              </div>
              <span style={{ fontSize: 11.5, color: theme.textSecondary }}>
                {audit
                  ? `${fmtUsd(audit.stablecoinValueUsd)} in stables${
                      status?.runwayMonths !== null && status?.runwayMonths !== undefined
                        ? ` · ${status.runwayMonths.toFixed(1)} mo runway`
                        : ''
                    }`
                  : `Target ${policy?.minRunwayMonths ?? 6} mo runway at ${fmtUsd(policy?.monthlyBurnUsd ?? 10000)}/mo`}
              </span>
            </div>
          </div>
        )}

        {/* Horizontal Runway Allocation Bar + Policy Floor Pin */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div
            style={{
              position: 'relative',
              height: 16,
              borderRadius: 999,
              background: theme.isDark ? '#24262f' : '#eceae3',
              overflow: 'visible',
              display: 'flex',
            }}
          >
            <div
              style={{
                width: `${Math.max(stablePct > 0 ? 4 : 2, Math.min(100, stablePct))}%`,
                height: '100%',
                borderRadius: 999,
                background: isStableBelowFloor ? 'var(--hig-tint)' : '#10b981',
                boxShadow: isStableBelowFloor
                  ? '0 4px 14px var(--hig-tint-soft)'
                  : '0 4px 14px rgba(16, 185, 129, 0.28)',
                transition: 'width 0.35s ease',
              }}
            />
            <div
              aria-hidden="true"
              style={{
                position: 'absolute',
                left: `${floorPct}%`,
                top: -5,
                bottom: -5,
                width: 3,
                borderRadius: 2,
                background: theme.isDark ? '#f4f4f5' : '#0f1117',
              }}
            />
          </div>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              fontSize: 10.5,
              fontWeight: 600,
              color: theme.textMuted,
            }}
          >
            <span>0%</span>
            <span style={{ color: theme.textPrimary }}>▲ {floorPct}% POLICY FLOOR</span>
            <span>100%</span>
          </div>
        </div>

        {/* Plain-English Policy Breaches (if any) */}
        {status?.breaches && status.breaches.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {status.breaches.map((msg, idx) => (
              <div
                key={idx}
                style={{
                  background: vermilionBg,
                  border: `1px solid ${vermilionBorder}`,
                  borderRadius: 12,
                  padding: '9px 12px',
                  fontSize: 12,
                  color: theme.textPrimary,
                  lineHeight: 1.45,
                }}
              >
                <strong style={{ color: vermilionText }}>Policy Breach:</strong> {msg}
              </div>
            ))}
          </div>
        )}

        {/* Obsidian Proposal Status Bar */}
        <div
          style={{
            padding: isMobile ? '14px 16px' : '15px 18px',
            borderRadius: 16,
            background: latestProposal ? '#0f1117' : ceramicBg,
            border: `1px solid ${latestProposal ? '#0f1117' : ceramicBorder}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <span
            style={{
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              fontSize: isMobile ? 11.5 : 12.5,
              fontWeight: 700,
              letterSpacing: '0.04em',
              color: latestProposal ? '#ffffff' : theme.textPrimary,
            }}
          >
            {latestProposal?.tradeSizing
              ? `● SUI MULTISIG PTB DRAFTED: SWAP ${latestProposal.tradeSizing.sellTokenAmount} ${latestProposal.tradeSizing.sellSymbol} → USDC`
              : latestProposal
                ? `● SUI MULTISIG PTB DRAFTED (${multisig?.threshold ?? 2}-OF-${multisig?.totalWeight ?? 3})`
                : sizing
                  ? `● RECOMMENDED REBALANCE: SWAP ${sizing.sellTokenAmount} ${sizing.sellSymbol} (${fmtUsd(sizing.rebalanceUsd)}) → USDC`
                  : '● MONITORING SUI / USDC CETUS & DEEPBOOK DEPTH'}
          </span>
          <span
            style={{
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              fontSize: 10.5,
              fontWeight: 700,
              letterSpacing: '0.07em',
              color: latestProposal ? '#10b981' : isWatching ? vermilionText : theme.textMuted,
              whiteSpace: 'nowrap',
            }}
          >
            {latestProposal
              ? 'POOL-LIQUIDITY SIZED · READY TO SIGN'
              : isWatching
                ? 'WATCHING RUNWAY'
                : 'WATCHER PAUSED'}
          </span>
        </div>

        {/* Calm Control Row */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {policy && (
              <button
                type="button"
                disabled={togglingWatcher}
                onClick={() => void handleToggleWatcher()}
                style={{
                  padding: '7px 13px',
                  borderRadius: 999,
                  background: isWatching ? vermilionBg : emeraldBg,
                  border: `1px solid ${isWatching ? vermilionBorder : emeraldBorder}`,
                  color: isWatching ? vermilionText : emeraldText,
                  fontSize: 11.5,
                  fontWeight: 700,
                  cursor: togglingWatcher ? 'wait' : 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                {togglingWatcher ? 'Updating…' : isWatching ? 'Stop Watcher' : 'Resume Watcher'}
              </button>
            )}

            {onAskAiInChat && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    onAskAiInChat(
                      'Show my current Sui MultiSig treasury policy so I can set or adjust parameters'
                    )
                  }
                  style={{
                    padding: '7px 13px',
                    borderRadius: 999,
                    background: ceramicBg,
                    border: `1px solid ${ceramicBorder}`,
                    color: theme.textPrimary,
                    fontSize: 11.5,
                    fontWeight: 650,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  Adjust Policy with AI
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onAskAiInChat(
                      'Audit my Sui MultiSig treasury, size the rebalance against Cetus and DeepBook pool liquidity, and draft an unsigned Sui MultiSig rebalance PTB'
                    )
                  }
                  style={{
                    padding: '7px 14px',
                    borderRadius: 999,
                    background: 'var(--hig-tint)',
                    border: '1px solid var(--hig-tint-border)',
                    color: 'var(--hig-tint-fg, #ffffff)',
                    fontSize: 11.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  Draft Rebalance with AI →
                </button>
              </>
            )}
          </div>

          <button
            type="button"
            onClick={() => setShowVaultDetails((v) => !v)}
            style={{
              padding: '5px 10px',
              borderRadius: 999,
              background: 'transparent',
              border: `1px solid ${cardBorder}`,
              color: theme.textSecondary,
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {showVaultDetails ? 'Hide Vault Details' : 'Vault Details'}
          </button>
        </div>

        {feedback && (
          <div style={{ fontSize: 11.5, color: theme.textSecondary }}>{feedback}</div>
        )}

        {/* Collapsible Vault Details & Policy Drawer (hidden by default so page stays ultra-slick) */}
        {showVaultDetails && (
          <div
            style={{
              background: ceramicBg,
              border: `1px solid ${ceramicBorder}`,
              borderRadius: 14,
              padding: '14px 16px',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              fontSize: 11.5,
              color: theme.textSecondary,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <span style={{ fontFamily: 'ui-monospace, monospace', fontSize: 11 }}>
                Watched vault: <strong style={{ color: theme.textPrimary }}>{shortAddr(policy?.targetAddress)}</strong>{' '}
                ({policy?.network || 'mainnet'})
              </span>
              {multisig?.explorerUrl && policy?.targetAddress && (
                <a
                  href={multisig.explorerUrl}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: linkColor, fontWeight: 600, textDecoration: 'underline' }}
                >
                  Suiscan ↗
                </a>
              )}
            </div>

            {sizing && (
              <div style={{ lineHeight: 1.45 }}>
                <strong style={{ color: theme.textPrimary }}>Pool-Liquidity Sizing:</strong> {sizing.rationale}{' '}
                {sizing.deepestPool && (
                  <a
                    href={sizing.deepestPool.poolUrl}
                    target="_blank"
                    rel="noreferrer"
                    style={{ color: linkColor, fontWeight: 600, textDecoration: 'underline' }}
                  >
                    {sizing.deepestPool.name} ({fmtUsd(sizing.deepestPool.reserveUsd)}) ↗
                  </a>
                )}
              </div>
            )}

            <form onSubmit={(e) => void handleSavePolicy(e)} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '2fr 1fr', gap: 8 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 10.5, fontWeight: 600 }}>Sui MultiSig 0x Address</span>
                  <input
                    type="text"
                    value={targetAddress}
                    onChange={(e) => setTargetAddress(e.target.value)}
                    placeholder="0x..."
                    style={inputStyle}
                  />
                </label>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 10.5, fontWeight: 600 }}>Network</span>
                  <AppleOptionPicker
                    title="Select Sui Network"
                    ariaLabel="Sui network"
                    value={network}
                    onChange={(val) => setNetwork(val as 'devnet' | 'testnet' | 'mainnet')}
                    options={[
                      { value: 'mainnet', label: 'Sui Mainnet' },
                      { value: 'testnet', label: 'Sui Testnet' },
                      { value: 'devnet', label: 'Sui Devnet' },
                    ]}
                  />
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr 1fr' : 'repeat(3, 1fr)', gap: 8 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <span style={{ fontSize: 10, fontWeight: 600 }}>Threshold (k)</span>
                  <input {...INTEGER_AMOUNT_INPUT_PROPS} value={threshold} onKeyDown={blockNonIntegerKeyDown} onChange={(e) => setThreshold(sanitizeIntegerInput(e.target.value))} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <span style={{ fontSize: 10, fontWeight: 600 }}>Min Stables (%)</span>
                  <input {...INTEGER_AMOUNT_INPUT_PROPS} value={minStablecoinPct} onKeyDown={blockNonIntegerKeyDown} onChange={(e) => setMinStablecoinPct(sanitizeIntegerInput(e.target.value))} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <span style={{ fontSize: 10, fontWeight: 600 }}>Max Asset (%)</span>
                  <input {...INTEGER_AMOUNT_INPUT_PROPS} value={maxSingleTokenPct} onKeyDown={blockNonIntegerKeyDown} onChange={(e) => setMaxSingleTokenPct(sanitizeIntegerInput(e.target.value))} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <span style={{ fontSize: 10, fontWeight: 600 }}>Monthly Burn ($)</span>
                  <input {...DECIMAL_AMOUNT_INPUT_PROPS} value={monthlyBurnUsd} onKeyDown={blockNonDecimalKeyDown} onChange={(e) => setMonthlyBurnUsd(sanitizeDecimalAmountInput(e.target.value))} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <span style={{ fontSize: 10, fontWeight: 600 }}>Min Runway (mo)</span>
                  <input {...INTEGER_AMOUNT_INPUT_PROPS} value={minRunwayMonths} onKeyDown={blockNonIntegerKeyDown} onChange={(e) => setMinRunwayMonths(sanitizeIntegerInput(e.target.value))} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <span style={{ fontSize: 10, fontWeight: 600 }}>Max Impact (bps)</span>
                  <input {...INTEGER_AMOUNT_INPUT_PROPS} value={maxTradeImpactBps} onKeyDown={blockNonIntegerKeyDown} onChange={(e) => setMaxTradeImpactBps(sanitizeIntegerInput(e.target.value))} style={inputStyle} />
                </label>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleAuditNow()}
                  style={{
                    padding: '6px 12px',
                    borderRadius: 999,
                    fontSize: 11,
                    fontWeight: 650,
                    cursor: 'pointer',
                    background: 'transparent',
                    border: `1px solid ${cardBorder}`,
                    color: theme.textPrimary,
                  }}
                >
                  {busyAction === 'check' ? 'Auditing…' : 'Audit Now'}
                </button>
                <button
                  type="submit"
                  disabled={busyAction !== null}
                  style={{
                    padding: '6px 13px',
                    borderRadius: 999,
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                    background: theme.isDark ? '#f4f4f5' : '#0f1117',
                    border: 'none',
                    color: theme.isDark ? '#0f1117' : '#ffffff',
                  }}
                >
                  {busyAction === 'save' ? 'Saving…' : 'Save Policy'}
                </button>
              </div>
            </form>
          </div>
        )}
      </div>

      {/* Drafted Proposals List (Clean Editorial Cards + Copy PTB) */}
      {proposals.length > 0 && (
        <div
          style={{
            background: cardBg,
            border: `1px solid ${cardBorder}`,
            borderRadius: 20,
            padding: isMobile ? 16 : 20,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 14, fontWeight: 750, color: theme.textPrimary }}>
              Drafted Sui MultiSig Proposals ({proposals.length})
            </span>
            <span style={{ fontSize: 11, color: theme.textMuted, fontFamily: 'ui-monospace, monospace' }}>
              UNSIGNED PTB · CO-SIGN READY
            </span>
          </div>

          {proposals.slice(0, 5).map((p) => {
            const expanded = Boolean(expandedProposalIds[p.id]);
            return (
              <div
                key={p.id}
                style={{
                  background: ceramicBg,
                  border: `1px solid ${ceramicBorder}`,
                  borderRadius: 14,
                  padding: '12px 14px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <span style={{ fontSize: 12.5, fontWeight: 650, color: theme.textPrimary, lineHeight: 1.4 }}>
                      {p.summaryMemo}
                    </span>
                    <span style={{ fontSize: 10.5, color: theme.textMuted, fontFamily: 'ui-monospace, monospace' }}>
                      {new Date(p.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                    <button
                      type="button"
                      onClick={() => void handleCopy(p.id, p.unsignedPtbBase64)}
                      style={{
                        padding: '5px 10px',
                        borderRadius: 999,
                        fontSize: 11,
                        fontWeight: 650,
                        cursor: 'pointer',
                        background: theme.isDark ? '#262830' : '#0f1117',
                        border: 'none',
                        color: '#ffffff',
                      }}
                    >
                      {copiedId === p.id ? 'Copied' : 'Copy PTB'}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedProposalIds((prev) => ({ ...prev, [p.id]: !prev[p.id] }))
                      }
                      style={{
                        padding: '5px 9px',
                        borderRadius: 999,
                        fontSize: 11,
                        fontWeight: 600,
                        cursor: 'pointer',
                        background: 'transparent',
                        border: `1px solid ${cardBorder}`,
                        color: theme.textSecondary,
                      }}
                    >
                      {expanded ? 'Hide' : 'Details'}
                    </button>
                  </div>
                </div>
                {expanded && (
                  <div
                    style={{
                      padding: '8px 10px',
                      borderRadius: 10,
                      background: theme.isDark ? 'var(--hig-surface-secondary)' : '#ffffff',
                      border: `1px solid ${cardBorder}`,
                      fontFamily: 'ui-monospace, monospace',
                      fontSize: 10.5,
                      color: theme.textSecondary,
                      wordBreak: 'break-all',
                    }}
                  >
                    {p.unsignedPtbBase64}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
