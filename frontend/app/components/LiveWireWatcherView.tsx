'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { backendFetch } from '../lib/backendFetch';
import { getBackendBaseUrl } from '../lib/googleAuth';
import type { SystemAlertSocketPayload } from '../lib/useVaultEventsSocket';
import { useStudioTheme } from '../providers';
import { ShimmerChipRow, ShimmerToggleRows } from './ShimmerSkeleton';
import StellarLogo from './StellarLogo';
import SuiLogo from './SuiLogo';

export type LiveWireWatcherFocus =
  | { kind: 'watcher_alert'; alert: SystemAlertSocketPayload }
  | { kind: 'watchers_hub'; initialChain?: 'sui' | 'stellar' };

interface WatcherRulesSummary {
  watchlistTokens: string[];
  spikeAlertThresholdPct: number;
  dailyBriefEnabled: boolean;
  spikeMonitorEnabled: boolean;
}

interface ScoutReportSummary {
  totalScanned: number;
  passedCount: number;
  rejectedCount: number;
}

export interface LiveWireWatcherViewProps {
  focus: LiveWireWatcherFocus;
  recentAlerts?: SystemAlertSocketPayload[];
  marketAlertsEnabled?: boolean;
  onToggleMarketAlerts?: (next: boolean) => void;
  onSelectFocus: (next: LiveWireWatcherFocus | null) => void;
  onSelectPrompt: (prompt: string) => void;
  onOpenTreasury?: (chain?: 'sui' | 'stellar') => void;
  onOpenFullWatchersSettings?: () => void;
  onCollapse?: () => void;
}

const MD_LINK_RE = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;

function renderSafeMarkdownLine(line: string, linkColor: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  const re = new RegExp(MD_LINK_RE.source, 'g');
  let keyIdx = 0;

  while ((match = re.exec(line)) !== null) {
    if (match.index > lastIdx) {
      nodes.push(line.slice(lastIdx, match.index));
    }
    nodes.push(
      <a
        key={`lw-lnk-${keyIdx++}`}
        href={match[2]}
        target="_blank"
        rel="noreferrer"
        style={{ color: linkColor, textDecoration: 'underline', fontWeight: 600 }}
      >
        {match[1]}
      </a>
    );
    lastIdx = match.index + match[0].length;
  }
  if (lastIdx < line.length) {
    nodes.push(line.slice(lastIdx));
  }
  return nodes;
}

function humanizeRejectReason(code: string, fallbackReason: string): string {
  const upper = String(code || '').toUpperCase();
  if (upper.includes('MINT_AUTHORITY')) return 'Mint authority still live';
  if (upper.includes('FREEZE_AUTHORITY')) return 'Freeze authority still active';
  if (upper.includes('TOKEN_2022') || upper.includes('DELEGATE')) {
    return 'Risky token extension permissions';
  }
  if (upper.includes('ONE_SIDED_SELL_LOCK')) return 'One-sided buys (possible sell lock)';
  if (upper.includes('SPOOFED_RESERVE')) return 'Unusual reserve depth vs volume';
  if (upper.includes('WASH_TRADING')) return 'Too few unique traders';
  if (upper.includes('LOW_LIQUIDITY')) return 'Thin pool liquidity';
  if (upper.includes('LOW_VOLUME')) return 'Low 24h trading volume';
  return fallbackReason || 'Filtered out by safety rules';
}

function CompactSwitch({
  checked,
  disabled,
  label,
  isDark,
  onToggle,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  isDark: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      style={{
        width: 34,
        height: 19,
        borderRadius: 999,
        padding: 2,
        border: 'none',
        cursor: disabled ? 'wait' : 'pointer',
        background: checked ? 'var(--hig-green, #34c759)' : isDark ? '#2a2b34' : '#d4d4d8',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: checked ? 'flex-end' : 'flex-start',
        transition: 'background 160ms ease',
        opacity: disabled ? 0.6 : 1,
        flexShrink: 0,
      }}
    >
      <span
        style={{
          width: 15,
          height: 15,
          borderRadius: '50%',
          background: '#ffffff',
          boxShadow: '0 1px 2px rgba(0, 0, 0, 0.24)',
        }}
      />
    </button>
  );
}

/**
 * In-rail Live Wire Watcher View:
 * Renders either an engaged Watcher Alert detail briefing or the live Watchers Control Hub
 * directly inside the right-side LIVE WIRE rail (without leaving the user's chat session).
 */
export default function LiveWireWatcherView({
  focus,
  recentAlerts = [],
  marketAlertsEnabled = true,
  onToggleMarketAlerts,
  onSelectFocus,
  onSelectPrompt,
  onOpenTreasury,
  onOpenFullWatchersSettings,
  onCollapse,
}: LiveWireWatcherViewProps) {
  const { theme } = useStudioTheme();
  const isDark = theme.isDark;

  const [chain, setChain] = useState<'sui' | 'stellar'>(
    focus.kind === 'watchers_hub'
      ? focus.initialChain || 'sui'
      : focus.alert.chain ||
          (String(focus.alert.source || '').startsWith('stellar_') ? 'stellar' : 'sui')
  );
  const [config, setConfig] = useState<WatcherRulesSummary | null>(null);
  const [latestScout, setLatestScout] = useState<ScoutReportSummary | null>(null);
  const [watchersAnyActive, setWatchersAnyActive] = useState<boolean>(true);
  const [treasuryActive, setTreasuryActive] = useState<boolean>(true);
  const [loading, setLoading] = useState<boolean>(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [newToken, setNewToken] = useState('');
  const [tokenError, setTokenError] = useState<string | null>(null);

  const border = isDark ? 'rgba(255, 255, 255, 0.08)' : '#e8e6df';
  const surfaceBg = isDark ? 'rgba(255, 255, 255, 0.035)' : '#ffffff';
  const subtleBg = isDark ? 'rgba(255, 255, 255, 0.05)' : '#f2f1ec';
  const textPrimary = isDark ? '#f4f4f5' : '#0f1117';
  const textSecondary = isDark ? '#a1a1aa' : '#52525b';
  const textMuted = isDark ? '#71717a' : '#8c93a0';
  const vermilionBg = 'var(--hig-tint-soft)';
  const vermilionText = 'var(--hig-tint)';

  const apiPrefix =
    chain === 'sui'
      ? `${getBackendBaseUrl()}/api/sui/guard`
      : `${getBackendBaseUrl()}/api/stellar`;

  const loadWatcherState = useCallback(async (targetChain: 'sui' | 'stellar') => {
    const prefix =
      targetChain === 'sui'
        ? `${getBackendBaseUrl()}/api/sui/guard`
        : `${getBackendBaseUrl()}/api/stellar`;
    setLoading(true);
    try {
      const res = await fetch(`${prefix}/alerts/feed`, { cache: 'no-store' });
      if (!res.ok) return;
      const json = await res.json();
      setConfig((json?.config as WatcherRulesSummary) || null);
      setLatestScout((json?.latestScoutReport as ScoutReportSummary) || null);
      if (json?.watchers) {
        setWatchersAnyActive(Boolean(json.watchers.anyActive));
        setTreasuryActive(Boolean(json.watchers.treasuryWatcherEnabled));
      }
    } catch {
      // non-fatal
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (focus.kind !== 'watchers_hub') return;
    setConfig(null);
    setLatestScout(null);
    setTokenError(null);
    void loadWatcherState(chain);
  }, [focus.kind, chain, loadWatcherState]);

  useEffect(() => {
    if (focus.kind === 'watchers_hub' && focus.initialChain) {
      setChain(focus.initialChain);
    }
  }, [focus]);

  const handleToggle = async (payload: Record<string, boolean>, key: string) => {
    setBusyKey(key);
    try {
      const res = await backendFetch(`${apiPrefix}/watchers/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) await loadWatcherState(chain);
    } catch {
      // ignore
    } finally {
      setBusyKey(null);
    }
  };

  const handleRunScan = async () => {
    setBusyKey('scan');
    try {
      const res = await backendFetch(`${apiPrefix}/scout/new-pools`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (res.ok) await loadWatcherState(chain);
    } catch {
      // ignore
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddToken = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newToken.trim();
    if (!cleaned) return;
    setBusyKey('add');
    setTokenError(null);
    try {
      const tokens = cleaned
        .split(/[\s,]+/)
        .map((t) => t.trim().replace(/^\$/, ''))
        .filter(Boolean);
      const res = await backendFetch(`${apiPrefix}/watchers/watchlist/add`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tokens }),
      });
      if (!res.ok) {
        setTokenError(
          chain === 'sui'
            ? 'Try SUI, DEEP, CETUS, or WAL.'
            : 'Try XLM, AQUA, SHX, or VELO.'
        );
      } else {
        setNewToken('');
        await loadWatcherState(chain);
      }
    } catch {
      setTokenError('Could not update watchlist.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleRemoveToken = async (token: string) => {
    setBusyKey(`rm:${token}`);
    try {
      const res = await backendFetch(`${apiPrefix}/watchers/watchlist/remove`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      if (res.ok) await loadWatcherState(chain);
    } catch {
      // ignore
    } finally {
      setBusyKey(null);
    }
  };

  // =========================================================================
  // MODE A: Engaged Watcher Alert Briefing inside LIVE WIRE
  // =========================================================================
  if (focus.kind === 'watcher_alert') {
    const alert = focus.alert;
    const isSpike = alert.kind === 'spike_alert';
    const isTreasury = alert.kind === 'treasury_alert';
    const isVault = alert.kind === 'system_notice';
    const alertChain: 'sui' | 'stellar' =
      alert.chain ||
      (String(alert.source || '').startsWith('stellar_') ? 'stellar' : 'sui');
    const badgeLabel = isSpike
      ? `${alertChain.toUpperCase()} · PRICE MOVE`
      : isTreasury
        ? `${alertChain.toUpperCase()} · TREASURY`
        : isVault
          ? `${alertChain.toUpperCase()} · VAULT`
          : `${alertChain.toUpperCase()} · POOL SCOUT`;

    const aiPrompt =
      isSpike && alert.symbol
        ? alertChain === 'sui'
          ? `Why did ${alert.symbol} move on Sui? Include sector moves, DEX order flow, and new Sui pool activity.`
          : `Why did ${alert.symbol} move on Stellar? Include live XLM/Stellar ecosystem CoinGecko metrics and SDEX AMM pool activity.`
        : isTreasury
          ? alertChain === 'stellar'
            ? `Inspect my Stellar Soroban ZK Vault status and spend caps regarding "${alert.title}".`
            : `Review my Sui MultiSig treasury drift alert "${alert.title}" and recommend safe rebalancing options.`
          : `Summarize this ${alertChain === 'sui' ? 'Sui' : 'Stellar'} watcher brief "${alert.title}" and highlight the safest actionable opportunities and risks.`;

    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
        {/* Sticky Top Header */}
        <div
          style={{
            padding: '12px 14px',
            borderBottom: `1px solid ${border}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            onClick={() => onSelectFocus(null)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '4px 8px',
              borderRadius: 7,
              border: `1px solid ${border}`,
              background: 'transparent',
              color: textPrimary,
              fontSize: 11,
              fontWeight: 650,
              cursor: 'pointer',
            }}
          >
            <span>←</span>
            <span>Live Wire</span>
          </button>

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <button
              type="button"
              onClick={() => onSelectFocus({ kind: 'watchers_hub', initialChain: alertChain })}
              style={{
                padding: '4px 8px',
                borderRadius: 7,
                border: `1px solid ${border}`,
                background: subtleBg,
                color: textSecondary,
                fontSize: 10.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Watchers
            </button>
            {onCollapse && (
              <button
                type="button"
                onClick={onCollapse}
                title="Collapse Live Wire (⌘.)"
                aria-label="Collapse Live Wire"
                style={{
                  width: 26,
                  height: 26,
                  borderRadius: 7,
                  border: 'none',
                  background: 'transparent',
                  color: textSecondary,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                }}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.95" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="3" y="4" width="18" height="16" rx="3" />
                  <line x1="15" y1="4" x2="15" y2="20" />
                  <polyline points="9.5 9.5 12 12 9.5 14.5" />
                </svg>
              </button>
            )}
          </div>
        </div>

        {/* Scrollable Briefing Content */}
        <div
          className="iw-live-rail-scroll"
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            padding: '14px 14px 18px',
            display: 'flex',
            flexDirection: 'column',
            gap: 11,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              {alertChain === 'sui' ? (
                <SuiLogo size={13} variant="brand" />
              ) : (
                <StellarLogo size={13} variant="brand" />
              )}
              <span
                style={{
                  fontSize: 9.5,
                  fontWeight: 750,
                  letterSpacing: '0.05em',
                  padding: '2px 7px',
                  borderRadius: 999,
                  background: isSpike || isTreasury ? vermilionBg : subtleBg,
                  color: isSpike || isTreasury ? vermilionText : textPrimary,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                }}
              >
                {badgeLabel}
              </span>
            </div>
            <span
              style={{
                fontSize: 10,
                color: textMuted,
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              }}
            >
              {new Date(alert.createdAt).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
          </div>

          <div
            style={{
              fontSize: 14,
              fontWeight: 700,
              lineHeight: 1.35,
              color: textPrimary,
              letterSpacing: '-0.015em',
            }}
          >
            {alert.title}
          </div>

          {alert.summary && (
            <div style={{ fontSize: 12, lineHeight: 1.52, color: textSecondary }}>
              {alert.summary}
            </div>
          )}

          {alert.body && (
            <div
              style={{
                padding: '10px 11px',
                borderRadius: 11,
                background: surfaceBg,
                border: `1px solid ${border}`,
                fontSize: 11.5,
                lineHeight: 1.56,
                color: textPrimary,
                display: 'flex',
                flexDirection: 'column',
                gap: 5,
              }}
            >
              {alert.body
                .split('\n')
                .map((l) => l.trim())
                .filter(Boolean)
                .map((line, idx) => (
                  <div key={idx}>{renderSafeMarkdownLine(line, vermilionText)}</div>
                ))}
            </div>
          )}

          {Array.isArray(alert.rejectedReasons) && alert.rejectedReasons.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <div
                style={{
                  fontSize: 10,
                  fontWeight: 700,
                  letterSpacing: '0.06em',
                  textTransform: 'uppercase',
                  color: textMuted,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                }}
              >
                Rug Shield Filtered ({alert.rejectedCount ?? alert.rejectedReasons.length})
              </div>
              {alert.rejectedReasons.map((r, idx) => (
                <div
                  key={`${r.poolUrl}-${r.code}-${idx}`}
                  style={{
                    padding: '7px 9px',
                    borderRadius: 9,
                    background: surfaceBg,
                    border: `1px solid ${border}`,
                  }}
                >
                  <a
                    href={r.poolUrl}
                    target="_blank"
                    rel="noreferrer"
                    style={{
                      fontSize: 11.2,
                      fontWeight: 600,
                      color: textMuted,
                      textDecoration: 'line-through',
                    }}
                  >
                    {r.name}
                  </a>
                  <div style={{ fontSize: 10.5, color: textSecondary, marginTop: 2 }}>
                    {humanizeRejectReason(r.code, r.reason)}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Action Buttons */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7, marginTop: 4 }}>
            <button
              type="button"
              onClick={() => onSelectPrompt(aiPrompt)}
              style={{
                width: '100%',
                padding: '9px 12px',
                borderRadius: 10,
                border: 'none',
                background: 'var(--hig-tint)',
                color: 'var(--hig-tint-fg, #ffffff)',
                fontSize: 12,
                fontWeight: 650,
                cursor: 'pointer',
              }}
            >
              {isSpike && alert.symbol ? `Ask AI: Why did ${alert.symbol} move?` : 'Analyze with iWallet AI'}
            </button>

            <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              {isTreasury && onOpenTreasury && (
                <button
                  type="button"
                  onClick={() => onOpenTreasury(alertChain)}
                  style={{
                    flex: 1,
                    padding: '7px 10px',
                    borderRadius: 9,
                    border: `1px solid ${border}`,
                    background: isDark ? '#f4f4f5' : '#0f1117',
                    color: isDark ? '#0b0b0d' : '#ffffff',
                    fontSize: 11.5,
                    fontWeight: 650,
                    cursor: 'pointer',
                  }}
                >
                  Review Proposal
                </button>
              )}
              {alert.primaryUrl && (
                <a
                  href={alert.primaryUrl}
                  target="_blank"
                  rel="noreferrer"
                  style={{
                    flex: 1,
                    padding: '7px 10px',
                    borderRadius: 9,
                    border: `1px solid ${border}`,
                    background: surfaceBg,
                    color: textPrimary,
                    fontSize: 11.5,
                    fontWeight: 600,
                    textAlign: 'center',
                    textDecoration: 'none',
                  }}
                >
                  View Source ↗
                </a>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // MODE B: Compact Live Watchers Control Hub inside LIVE WIRE
  // =========================================================================
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {/* Sticky Top Header */}
      <div
        style={{
          padding: '12px 14px',
          borderBottom: `1px solid ${border}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexShrink: 0,
        }}
      >
        <button
          type="button"
          onClick={() => onSelectFocus(null)}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            padding: '4px 8px',
            borderRadius: 7,
            border: `1px solid ${border}`,
            background: 'transparent',
            color: textPrimary,
            fontSize: 11,
            fontWeight: 650,
            cursor: 'pointer',
          }}
        >
          <span>←</span>
          <span>Live Wire</span>
        </button>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          {onOpenFullWatchersSettings && (
            <button
              type="button"
              onClick={onOpenFullWatchersSettings}
              style={{
                border: 'none',
                background: 'transparent',
                color: vermilionText,
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
                padding: '3px 4px',
              }}
            >
              Settings ↗
            </button>
          )}
          {onCollapse && (
            <button
              type="button"
              onClick={onCollapse}
              title="Collapse Live Wire (⌘.)"
              aria-label="Collapse Live Wire"
              style={{
                width: 26,
                height: 26,
                borderRadius: 7,
                border: 'none',
                background: 'transparent',
                color: textSecondary,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.95" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="18" height="16" rx="3" />
                <line x1="15" y1="4" x2="15" y2="20" />
                <polyline points="9.5 9.5 12 12 9.5 14.5" />
              </svg>
            </button>
          )}
        </div>
      </div>

      {/* Scrollable Watcher Controls */}
      <div
        className="iw-live-rail-scroll"
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: '12px 14px 18px',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div>
          <div style={{ fontSize: 13.5, fontWeight: 700, color: textPrimary, letterSpacing: '-0.015em' }}>
            Live Watchers
          </div>
          <div style={{ fontSize: 11.2, color: textSecondary, marginTop: 2 }}>
            24/7 autonomous price, pool-rug, and treasury monitors.
          </div>
        </div>

        {/* Chain Selector (strictly isolated per chain) */}
        <div
          role="tablist"
          aria-label="Select watcher network"
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 4,
            padding: 3,
            borderRadius: 10,
            background: subtleBg,
          }}
        >
          {(['sui', 'stellar'] as const).map((ch) => {
            const active = chain === ch;
            return (
              <button
                key={ch}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setChain(ch)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  padding: '6px 8px',
                  borderRadius: 7.5,
                  border: 'none',
                  background: active ? (isDark ? '#272731' : '#ffffff') : 'transparent',
                  color: active ? textPrimary : textSecondary,
                  fontSize: 11.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                  boxShadow: active
                    ? isDark
                      ? '0 1px 4px rgba(0,0,0,0.4)'
                      : '0 1px 3px rgba(15,23,42,0.08)'
                    : 'none',
                }}
              >
                {ch === 'sui' ? (
                  <SuiLogo size={12} variant="brand" />
                ) : (
                  <StellarLogo size={12} variant="brand" />
                )}
                <span>{ch === 'sui' ? 'Sui' : 'Stellar'}</span>
              </button>
            );
          })}
        </div>

        {/* Master Status & Toggles */}
        <div
          style={{
            padding: '10px 12px',
            borderRadius: 12,
            background: surfaceBg,
            border: `1px solid ${border}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          {loading && !config ? (
            <ShimmerToggleRows count={3} dark={isDark} dividerColor={border} />
          ) : (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 650, color: textPrimary }}>
                    {chain === 'sui' ? 'Sui' : 'Stellar'} Background Guard
                  </div>
                  <div style={{ fontSize: 10.5, color: watchersAnyActive ? vermilionText : textMuted }}>
                    {watchersAnyActive ? '● Active 24/7' : 'Paused'}
                  </div>
                </div>
                <CompactSwitch
                  checked={watchersAnyActive}
                  disabled={busyKey === 'all'}
                  label="Toggle all watchers"
                  isDark={isDark}
                  onToggle={() => void handleToggle({ enabled: !watchersAnyActive }, 'all')}
                />
              </div>

              <div style={{ height: 1, background: border }} />

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div>
                  <div style={{ fontSize: 11.8, fontWeight: 600, color: textPrimary }}>Price Spike Alerts</div>
                  <div style={{ fontSize: 10.5, color: textMuted }}>
                    Threshold ≥{config?.spikeAlertThresholdPct ?? 8}% move
                  </div>
                </div>
                <CompactSwitch
                  checked={Boolean(config?.spikeMonitorEnabled)}
                  disabled={busyKey === 'spike'}
                  label="Toggle price spike monitor"
                  isDark={isDark}
                  onToggle={() =>
                    void handleToggle({ spikeMonitorEnabled: !config?.spikeMonitorEnabled }, 'spike')
                  }
                />
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div>
                  <div style={{ fontSize: 11.8, fontWeight: 600, color: textPrimary }}>New-Pool Rug Scout</div>
                  <div style={{ fontSize: 10.5, color: textMuted }}>
                    {latestScout
                      ? `${latestScout.passedCount} passed · ${latestScout.rejectedCount} filtered`
                      : 'Screens new pools automatically'}
                  </div>
                </div>
                <CompactSwitch
                  checked={Boolean(config?.dailyBriefEnabled)}
                  disabled={busyKey === 'scout'}
                  label="Toggle new pool scout"
                  isDark={isDark}
                  onToggle={() =>
                    void handleToggle({ poolScoutEnabled: !config?.dailyBriefEnabled }, 'scout')
                  }
                />
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div>
                  <div style={{ fontSize: 11.8, fontWeight: 600, color: textPrimary }}>Treasury Guard</div>
                  <div style={{ fontSize: 10.5, color: textMuted }}>
                    {chain === 'sui'
                      ? 'Sui MultiSig drift'
                      : 'Stellar ZK Vault guard'}
                  </div>
                </div>
                <CompactSwitch
                  checked={treasuryActive}
                  disabled={busyKey === 'treasury'}
                  label="Toggle treasury guard"
                  isDark={isDark}
                  onToggle={() =>
                    void handleToggle({ treasuryWatcherEnabled: !treasuryActive }, 'treasury')
                  }
                />
              </div>

              {onToggleMarketAlerts && (
                <>
                  <div style={{ height: 1, background: border }} />
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <div>
                      <div style={{ fontSize: 11.8, fontWeight: 600, color: textPrimary }}>
                        In-App Alert Popups
                      </div>
                      <div style={{ fontSize: 10.5, color: textMuted }}>Fast-fading toast alerts</div>
                    </div>
                    <CompactSwitch
                      checked={marketAlertsEnabled}
                      label="Toggle in-app alert popups"
                      isDark={isDark}
                      onToggle={() => onToggleMarketAlerts(!marketAlertsEnabled)}
                    />
                  </div>
                </>
              )}

              <button
                type="button"
                disabled={busyKey === 'scan'}
                onClick={() => void handleRunScan()}
                style={{
                  marginTop: 2,
                  width: '100%',
                  padding: '7px 10px',
                  borderRadius: 9,
                  border: `1px solid ${border}`,
                  background: subtleBg,
                  color: textPrimary,
                  fontSize: 11.5,
                  fontWeight: 600,
                  cursor: busyKey === 'scan' ? 'wait' : 'pointer',
                }}
              >
                {busyKey === 'scan'
                  ? 'Scanning pools…'
                  : `Scan ${chain === 'sui' ? 'Sui' : 'Stellar'} Pools Now`}
              </button>
            </>
          )}
        </div>

        {/* Watched Tokens (chain-specific) */}
        <div
          style={{
            padding: '10px 12px',
            borderRadius: 12,
            background: surfaceBg,
            border: `1px solid ${border}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ fontSize: 11.5, fontWeight: 650, color: textPrimary }}>
            {chain === 'sui' ? 'Sui' : 'Stellar'} Watchlist
          </div>
          {loading && !config ? (
            <ShimmerChipRow count={4} />
          ) : (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
              {(config?.watchlistTokens || []).map((tok) => (
                <span
                  key={tok}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '3px 7px',
                    borderRadius: 999,
                    background: subtleBg,
                    border: `1px solid ${border}`,
                    fontSize: 10.5,
                    fontWeight: 600,
                    color: textPrimary,
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  }}
                >
                  <span>${tok}</span>
                  <button
                    type="button"
                    disabled={busyKey === `rm:${tok}`}
                    onClick={() => void handleRemoveToken(tok)}
                    aria-label={`Remove ${tok}`}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: textMuted,
                      cursor: 'pointer',
                      padding: 0,
                      fontSize: 12,
                      lineHeight: 1,
                    }}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          <form onSubmit={(e) => void handleAddToken(e)} style={{ display: 'flex', gap: 5 }}>
            <input
              type="text"
              value={newToken}
              onChange={(e) => setNewToken(e.target.value)}
              placeholder={
                chain === 'sui'
                  ? 'Add SUI, DEEP, WAL…'
                  : 'Add XLM, AQUA, SHX…'
              }
              style={{
                flex: 1,
                minWidth: 0,
                padding: '6px 8px',
                borderRadius: 8,
                border: `1px solid ${border}`,
                background: isDark ? 'rgba(0,0,0,0.28)' : '#ffffff',
                color: textPrimary,
                fontSize: 11.5,
              }}
            />
            <button
              type="submit"
              disabled={busyKey === 'add' || !newToken.trim()}
              style={{
                padding: '6px 10px',
                borderRadius: 8,
                border: 'none',
                background: isDark ? '#f4f4f5' : '#0f1117',
                color: isDark ? '#0b0b0d' : '#ffffff',
                fontSize: 11,
                fontWeight: 650,
                cursor: 'pointer',
              }}
            >
              Add
            </button>
          </form>
          {tokenError && <div style={{ fontSize: 10.5, color: vermilionText }}>{tokenError}</div>}
        </div>

        {/* Recent Watcher Alerts shortcut list */}
        {recentAlerts.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div
              style={{
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: '0.06em',
                textTransform: 'uppercase',
                color: textMuted,
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              }}
            >
              Recent Alerts ({recentAlerts.length})
            </div>
            {recentAlerts.slice(0, 4).map((al) => (
              <button
                key={al.id}
                type="button"
                onClick={() => onSelectFocus({ kind: 'watcher_alert', alert: al })}
                style={{
                  width: '100%',
                  textAlign: 'left',
                  padding: '8px 10px',
                  borderRadius: 10,
                  border: `1px solid ${border}`,
                  background: surfaceBg,
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                }}
              >
                <div style={{ fontSize: 11.5, fontWeight: 650, color: textPrimary, lineHeight: 1.3 }}>
                  {al.title}
                </div>
                <div
                  style={{
                    fontSize: 10.5,
                    color: textSecondary,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {al.summary}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
