'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { getBackendBaseUrl } from '../lib/googleAuth';
import { useStudioTheme } from '../providers';
import { ShimmerBar, ShimmerListRows, ShimmerStatGrid } from './ShimmerSkeleton';
import SolanaLogo from './SolanaLogo';

interface SquadsPolicyView {
  targetAddress: string;
  cluster: 'devnet' | 'testnet' | 'mainnet-beta';
  vaultIndex: number;
  minStablecoinPct: number;
  maxSingleTokenPct: number;
  monthlyBurnUsd: number;
  minRunwayMonths: number;
  maxTradeImpactBps: number;
  watcherEnabled: boolean;
  watcherIntervalMinutes: number;
  autoDraftProposal: boolean;
}

interface SquadsMetadataView {
  programId: string;
  inputAddress: string;
  multisigPda: string;
  vaultPda: string;
  vaultIndex: number;
  onChainSquadsVerified: boolean;
  threshold: number | null;
  membersCount: number | null;
  timeLockSeconds: number | null;
  currentTransactionIndex: string;
  nextTransactionIndex: string;
  squadsAppUrl: string;
  explorerMultisigUrl: string;
  explorerVaultUrl: string;
}

interface HoldingView {
  mint: string;
  symbol: string;
  amount: number;
  priceUsd: number | null;
  valueUsd: number;
  allocationPct: number;
}

interface TreasuryAuditView {
  address: string;
  cluster: string;
  totalValueUsd: number;
  solBalance: number;
  stablecoinValueUsd: number;
  stablecoinPct: number;
  maxSingleAssetPct: number;
  holdings: HoldingView[];
  alerts: Array<{ severity: 'info' | 'warning' | 'critical'; code: string; message: string }>;
}

interface TradeSizingView {
  sellSymbol: string;
  buySymbol: 'USDC';
  sellTokenAmount: number;
  rebalanceUsd: number;
  deepestPool: {
    name: string;
    dex: string;
    reserveUsd: number;
    volume24hUsd: number;
    poolUrl: string;
  } | null;
  totalSolanaDexLiquidityUsd: number;
  tradePctOfDeepestPool: number | null;
  estimatedPriceImpactBps: number;
  maxAllowedImpactBps: number;
  recommendedTranches: number;
  trancheSizeUsd: number;
  trancheTokenAmount: number;
  executionStrategy: 'SINGLE_SWAP' | 'SPLIT_TWAP';
  priceSanity: {
    verdict: 'ALLOW' | 'BLOCK';
    quoteSource: string;
    expectedUsdcOut: number;
    quotedUsdcOut: number;
    deviationBps: number;
  } | null;
  rationale: string;
}

interface ProposalDraftView {
  id: string;
  createdAt: string;
  source: string;
  transactionPda: string;
  proposalPda: string;
  transactionIndex: string;
  memoText: string;
  instructionNames: string[];
  serializedTxBase64: string;
  policyBreaches: string[];
  tradeSizing: TradeSizingView;
  squads: SquadsMetadataView;
}

interface SquadsStatusPayload {
  policy: SquadsPolicyView;
  lastCheckedAt: string | null;
  squads: SquadsMetadataView | null;
  latestAudit: TreasuryAuditView | null;
  runwayMonths: number | null;
  breachesDetected: boolean;
  latestSizing: TradeSizingView | null;
  draftedProposals: ProposalDraftView[];
}

function fmtUsd(n: number): string {
  if (!Number.isFinite(n)) return '$0';
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${n.toFixed(2)}`;
}

function shortAddr(addr: string): string {
  if (!addr || addr.length <= 14) return addr;
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

function humanizeAlertTitle(code: string): string {
  const upper = String(code || '').toUpperCase();
  if (upper.includes('CONCENTRATION')) return 'Single-token exposure over cap';
  if (upper.includes('STABLECOIN') || upper.includes('RUNWAY')) return 'Stablecoin runway below floor';
  if (upper.includes('EMPTY')) return 'Vault balance empty';
  return 'Policy check notice';
}

export default function SquadsTreasuryTab({
  activeCluster,
  onAskAiInChat,
  isMobile = false,
}: {
  activeCluster?: 'devnet' | 'testnet' | 'mainnet-beta';
  onAskAiInChat?: (prompt: string) => void;
  isMobile?: boolean;
}) {
  const { theme } = useStudioTheme();
  const [status, setStatus] = useState<SquadsStatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [togglingWatcher, setTogglingWatcher] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedProposalIds, setExpandedProposalIds] = useState<Record<string, boolean>>({});
  const [showVaultDetails, setShowVaultDetails] = useState(false);

  const loadStatus = useCallback(() => {
    void fetch(`${getBackendBaseUrl()}/api/solana/squads/status`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (json?.policy) setStatus(json as SquadsStatusPayload);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!activeCluster) return;
    if (status?.policy && status.policy.cluster !== activeCluster) {
      void fetch(`${getBackendBaseUrl()}/api/solana/squads/policy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cluster: activeCluster }),
      })
        .then(() => loadStatus())
        .catch(() => {});
    }
  }, [activeCluster, status?.policy?.cluster, loadStatus]);

  useEffect(() => {
    loadStatus();
    const onWsAlert = () => loadStatus();
    window.addEventListener('iwallet:system-alert', onWsAlert);
    return () => window.removeEventListener('iwallet:system-alert', onWsAlert);
  }, [loadStatus]);

  const cardBg = theme.isDark ? '#121318' : '#ffffff';
  const cardBorder = theme.isDark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(15, 17, 23, 0.10)';
  const ceramicBg = theme.isDark ? '#181a21' : '#f7f6f2';
  const ceramicBorder = theme.isDark ? 'rgba(255, 255, 255, 0.08)' : '#e6e4dc';
  const emeraldBg = theme.isDark ? 'var(--hig-green-soft)' : '#ecfdf5';
  const emeraldBorder = theme.isDark ? 'rgba(16, 185, 129, 0.36)' : 'rgba(16, 185, 129, 0.42)';
  const emeraldText = theme.isDark ? '#6ee7b7' : '#059669';
  const vermilionBg = theme.isDark ? 'var(--hig-tint-soft)' : '#ffefe9';
  const vermilionBorder = theme.isDark ? 'rgba(251, 52, 1, 0.40)' : 'rgba(251, 52, 1, 0.36)';
  const vermilionText = theme.isDark ? '#ff8d69' : '#fb3401';
  const linkColor = theme.isDark ? '#ff8d69' : '#c2410c';

  const handleCopyTx = (id: string, b64: string) => {
    try {
      void navigator.clipboard.writeText(b64);
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleToggleWatcher = async () => {
    if (!status?.policy) return;
    setTogglingWatcher(true);
    try {
      const res = await fetch(`${getBackendBaseUrl()}/api/solana/squads/policy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ watcherEnabled: !status.policy.watcherEnabled }),
      });
      if (res.ok) {
        loadStatus();
      }
    } catch {
      // ignore transient errors
    } finally {
      setTogglingWatcher(false);
    }
  };

  if (loading && !status) {
    return (
      <div
        role="status"
        aria-label="Loading Squads treasury status"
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
            <ShimmerBar width={170} height={16} radius={6} />
            <ShimmerBar width={240} height={11} radius={5} />
          </div>
          <ShimmerBar width={96} height={32} radius={10} />
        </div>
        <ShimmerStatGrid cols={4} isMobile={isMobile} />
        <ShimmerListRows count={3} label="Loading treasury holdings and proposals" />
      </div>
    );
  }

  const policy = status?.policy;
  const squads = status?.squads;
  const audit = status?.latestAudit;
  const sizing = status?.latestSizing;
  const proposals = status?.draftedProposals || [];
  const latestProposal = proposals[0] || null;

  const stablePct = Math.max(0, Math.min(100, audit?.stablecoinPct ?? 0));
  const volatilePct = Math.max(0, Math.min(100, audit ? 100 - stablePct : 0));
  const floorPct = Math.max(0, Math.min(100, policy?.minStablecoinPct ?? 35));
  const capPct = Math.max(0, Math.min(100, policy?.maxSingleTokenPct ?? 65));
  const isStableBelowFloor = Boolean(audit && policy && stablePct < floorPct);
  const isExposureOverCap = Boolean(audit && policy && (audit.maxSingleAssetPct ?? volatilePct) > capPct);
  const hasDrift = Boolean(status?.breachesDetected || isStableBelowFloor || isExposureOverCap);
  const isWatching = Boolean(policy?.watcherEnabled);

  const exposureLabel = (() => {
    if (!audit?.holdings?.length) return 'SOL + JitoSOL EXPOSURE';
    const nonStables = audit.holdings
      .filter((h) => !['USDC', 'USDT', 'PYUSD', 'USDS'].includes(h.symbol.toUpperCase()))
      .slice(0, 2)
      .map((h) => h.symbol);
    return nonStables.length > 0 ? `${nonStables.join(' + ')} EXPOSURE` : 'VOLATILE EXPOSURE';
  })();

  const statusPillBg = !isWatching
    ? ceramicBg
    : hasDrift
      ? vermilionBg
      : emeraldBg;
  const statusPillBorder = !isWatching
    ? ceramicBorder
    : hasDrift
      ? vermilionBorder
      : emeraldBorder;
  const statusPillColor = !isWatching
    ? theme.textSecondary
    : hasDrift
      ? vermilionText
      : emeraldText;
  const statusPillText = !isWatching
    ? '● WATCHER PAUSED'
    : hasDrift
      ? '● DRIFT DETECTED'
      : '● POLICY BALANCED';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, width: '100%' }}>
      {/* Main Elevated Squads Multisig Vault Card (Matches Scene05SquadsBalance) */}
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
              <SolanaLogo width={22} variant="gradient" />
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
                Squads Multisig Vault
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
                {squads?.onChainSquadsVerified
                  ? `${squads.threshold}-OF-${squads.membersCount} MULTISIG`
                  : 'SOL · JitoSOL · USDC POLICY'}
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

        {/* Two Large Live Allocation Readouts */}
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
            {audit && (
              <span style={{ fontSize: 11.5, color: theme.textSecondary }}>
                {fmtUsd(Math.max(0, audit.totalValueUsd - audit.stablecoinValueUsd))} non-stablecoin holdings
              </span>
            )}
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
            {audit && (
              <span style={{ fontSize: 11.5, color: theme.textSecondary }}>
                {fmtUsd(audit.stablecoinValueUsd)} in stables
                {status?.runwayMonths !== null && status?.runwayMonths !== undefined
                  ? ` · ${status.runwayMonths.toFixed(1)} mo runway`
                  : ''}
              </span>
            )}
          </div>
        </div>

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
                background: isStableBelowFloor ? '#fb3401' : '#10b981',
                boxShadow: isStableBelowFloor
                  ? '0 4px 14px rgba(251, 52, 1, 0.28)'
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

        {/* Plain-English Policy Alerts (if any) */}
        {audit && audit.alerts.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {audit.alerts.map((a, idx) => (
              <div
                key={`${a.code}-${idx}`}
                style={{
                  background: a.severity === 'info' ? ceramicBg : vermilionBg,
                  border: `1px solid ${a.severity === 'info' ? ceramicBorder : vermilionBorder}`,
                  borderRadius: 12,
                  padding: '9px 12px',
                  fontSize: 12,
                  color: a.severity === 'info' ? theme.textSecondary : theme.textPrimary,
                  lineHeight: 1.45,
                }}
              >
                <strong style={{ color: a.severity === 'info' ? theme.textPrimary : vermilionText }}>
                  {humanizeAlertTitle(a.code)}:
                </strong>{' '}
                {a.message}
              </div>
            ))}
          </div>
        )}

        {/* Obsidian Proposal Status Bar (Matches Scene05SquadsBalance lines 357-399) */}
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
            {latestProposal
              ? `● SQUADS PROPOSAL DRAFTED: SWAP ${latestProposal.tradeSizing.sellTokenAmount} ${latestProposal.tradeSizing.sellSymbol} → USDC`
              : sizing
                ? `● RECOMMENDED REBALANCE: SWAP ${sizing.sellTokenAmount} ${sizing.sellSymbol} (${fmtUsd(sizing.rebalanceUsd)}) → USDC`
                : '● MONITORING SOL / USDC POOL DEPTH'}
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

        {/* Calm Control Row (Stop/Resume Watcher + Talk to AI + Vault Details toggle) */}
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
                      'Show my current Squads treasury policy so I can set or adjust parameters'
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
                      'Audit my Squads treasury, size the rebalance against CoinGecko pool liquidity, and draft a Squads V4 rebalance proposal'
                    )
                  }
                  style={{
                    padding: '7px 14px',
                    borderRadius: 999,
                    background: '#fb3401',
                    border: '1px solid #fb3401',
                    color: '#ffffff',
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

        {/* Optional Technical Details Drawer (hidden by default for everyday clarity) */}
        {showVaultDetails && (
          <div
            style={{
              background: ceramicBg,
              border: `1px solid ${ceramicBorder}`,
              borderRadius: 14,
              padding: '12px 14px',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              fontSize: 11.5,
              color: theme.textSecondary,
            }}
          >
            {policy && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
                <span>
                  <strong style={{ color: theme.textPrimary }}>Watched vault:</strong>{' '}
                  {shortAddr(policy.targetAddress)} ({policy.cluster})
                </span>
                <span>
                  <strong style={{ color: theme.textPrimary }}>Check interval:</strong>{' '}
                  Every {policy.watcherIntervalMinutes}m
                </span>
                <span>
                  <strong style={{ color: theme.textPrimary }}>Max swap impact:</strong>{' '}
                  {(policy.maxTradeImpactBps / 100).toFixed(2)}%
                </span>
                {policy.monthlyBurnUsd > 0 && (
                  <span>
                    <strong style={{ color: theme.textPrimary }}>Monthly burn:</strong>{' '}
                    {fmtUsd(policy.monthlyBurnUsd)} ({policy.minRunwayMonths}m target)
                  </span>
                )}
              </div>
            )}

            {sizing && (
              <div style={{ lineHeight: 1.45 }}>
                <strong style={{ color: theme.textPrimary }}>Pool-Liquidity Sizing:</strong>{' '}
                {sizing.rationale}{' '}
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

            {squads && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  flexWrap: 'wrap',
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  fontSize: 10.5,
                }}
              >
                <span>
                  Multisig: {shortAddr(squads.multisigPda)} · Vault #{squads.vaultIndex}:{' '}
                  {shortAddr(squads.vaultPda)}
                </span>
                <div style={{ display: 'flex', gap: 10 }}>
                  <a
                    href={squads.explorerVaultUrl}
                    target="_blank"
                    rel="noreferrer"
                    style={{ color: linkColor, fontWeight: 600, textDecoration: 'underline' }}
                  >
                    Solana Explorer ↗
                  </a>
                  <a
                    href={squads.squadsAppUrl}
                    target="_blank"
                    rel="noreferrer"
                    style={{ color: linkColor, fontWeight: 600, textDecoration: 'underline' }}
                  >
                    Squads App ↗
                  </a>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Drafted Proposals List (Clean User View + Expandable Technical Details) */}
      {proposals.length > 0 && (
        <div
          style={{
            background: cardBg,
            border: `1px solid ${cardBorder}`,
            borderRadius: 22,
            padding: isMobile ? 16 : 20,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <div style={{ fontSize: 14, fontWeight: 750, color: theme.textPrimary }}>
              Ready-to-Sign Proposals ({proposals.length})
            </div>
            <span style={{ fontSize: 11, color: theme.textMuted }}>
              Nothing executes until multisig signers approve
            </span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {proposals.slice(0, 5).map((p) => {
              const expanded = Boolean(expandedProposalIds[p.id]);
              return (
                <div
                  key={p.id}
                  style={{
                    background: ceramicBg,
                    border: `1px solid ${ceramicBorder}`,
                    borderRadius: 15,
                    padding: '13px 15px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <div style={{ fontSize: 13.5, fontWeight: 700, color: theme.textPrimary }}>
                      Swap {p.tradeSizing.sellTokenAmount} {p.tradeSizing.sellSymbol} ({fmtUsd(p.tradeSizing.rebalanceUsd)}) → USDC
                    </div>
                    <span
                      style={{
                        fontSize: 10.5,
                        color: theme.textMuted,
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                      }}
                    >
                      Proposal #{p.transactionIndex} · {new Date(p.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>

                  <div style={{ fontSize: 12, color: theme.textSecondary, lineHeight: 1.45 }}>
                    {p.tradeSizing.executionStrategy === 'SINGLE_SWAP'
                      ? 'Sized for a single clean swap'
                      : `Split across ${p.tradeSizing.recommendedTranches} smaller orders`}
                    {' '}with ~{(p.tradeSizing.estimatedPriceImpactBps / 100).toFixed(2)}% estimated price impact
                    {p.tradeSizing.deepestPool ? ` on ${p.tradeSizing.deepestPool.dex}` : ''}.
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <a
                      href={p.squads.squadsAppUrl}
                      target="_blank"
                      rel="noreferrer"
                      style={{
                        padding: '6px 12px',
                        borderRadius: 999,
                        fontSize: 11.5,
                        fontWeight: 700,
                        background: '#0f1117',
                        color: '#ffffff',
                        textDecoration: 'none',
                      }}
                    >
                      Open in Squads App ↗
                    </a>
                    <button
                      type="button"
                      onClick={() => handleCopyTx(p.id, p.serializedTxBase64)}
                      style={{
                        padding: '6px 12px',
                        borderRadius: 999,
                        fontSize: 11.5,
                        fontWeight: 600,
                        cursor: 'pointer',
                        background: cardBg,
                        border: `1px solid ${cardBorder}`,
                        color: theme.textPrimary,
                      }}
                    >
                      {copiedId === p.id ? '✓ Copied Transaction' : 'Copy Signable Transaction'}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedProposalIds((prev) => ({ ...prev, [p.id]: !prev[p.id] }))
                      }
                      style={{
                        padding: '6px 11px',
                        borderRadius: 999,
                        fontSize: 11,
                        fontWeight: 600,
                        cursor: 'pointer',
                        background: 'transparent',
                        border: `1px solid ${cardBorder}`,
                        color: theme.textSecondary,
                      }}
                    >
                      {expanded ? 'Hide Details' : 'Details'}
                    </button>
                  </div>

                  {expanded && (
                    <div
                      style={{
                        marginTop: 2,
                        padding: '10px 12px',
                        borderRadius: 10,
                        background: theme.isDark ? 'var(--hig-surface-secondary)' : '#ffffff',
                        border: `1px solid ${cardBorder}`,
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                        fontSize: 10.5,
                        color: theme.textSecondary,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                        wordBreak: 'break-all',
                      }}
                    >
                      <div>Proposal Account: {p.proposalPda}</div>
                      <div>Transaction Account: {p.transactionPda}</div>
                      <div>Instructions: {p.instructionNames.join(', ')}</div>
                      {p.tradeSizing.priceSanity && (
                        <div>
                          CoinGecko Price Check: {p.tradeSizing.priceSanity.verdict} (
                          {(p.tradeSizing.priceSanity.deviationBps / 100).toFixed(2)}% spread)
                        </div>
                      )}
                      {p.tradeSizing.deepestPool && (
                        <div>
                          Deepest Pool:{' '}
                          <a
                            href={p.tradeSizing.deepestPool.poolUrl}
                            target="_blank"
                            rel="noreferrer"
                            style={{ color: linkColor, textDecoration: 'underline' }}
                          >
                            {p.tradeSizing.deepestPool.name} ({fmtUsd(p.tradeSizing.deepestPool.reserveUsd)}) ↗
                          </a>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Attribution Footer */}
      <div
        style={{
          padding: '0 4px',
          fontSize: 11,
          color: theme.textMuted,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <span>
          Data by{' '}
          <a
            href="https://www.coingecko.com/en/api"
            target="_blank"
            rel="noreferrer"
            style={{ color: linkColor, textDecoration: 'underline' }}
          >
            CoinGecko API
          </a>{' '}
          · Live treasury valuations &amp; pool depth
        </span>
        {status?.lastCheckedAt && (
          <span>Last checked {new Date(status.lastCheckedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
        )}
      </div>
    </div>
  );
}
