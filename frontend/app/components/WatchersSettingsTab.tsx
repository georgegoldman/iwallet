'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { backendFetch } from '../lib/backendFetch';
import { getBackendBaseUrl } from '../lib/googleAuth';
import { useStudioTheme } from '../providers';
import { ShimmerChipRow, ShimmerToggleRows } from './ShimmerSkeleton';
import SolanaLogo from './SolanaLogo';
import StellarLogo from './StellarLogo';
import SuiLogo from './SuiLogo';

export interface WatchersSettingsTabProps {
  onAskAiInChat?: (prompt: string) => void;
  onOpenTreasury?: (chain?: 'sui' | 'solana' | 'stellar') => void;
  marketAlertsEnabled?: boolean;
  onToggleMarketAlerts?: (next: boolean) => void;
  isMobile?: boolean;
}

interface WatcherRulesSummary {
  rules: {
    minReserveUsd: number;
    minVolume24hUsd: number;
    dropActiveMintAuthority: boolean;
    checkRecentTrades: boolean;
  };
  watchlistTokens: string[];
  spikeAlertThresholdPct: number;
  dailyBriefEnabled: boolean;
  dailyBriefIntervalMinutes: number;
  spikeMonitorEnabled: boolean;
  hasDiscordWebhook: boolean;
  hasTelegramConfig: boolean;
}

interface ScoutPoolRow {
  name: string;
  dex: string;
  poolUrl: string;
  reserveUsd: number;
  volume24hUsd: number;
  tokenSecurity?: {
    mintAuthorityRenounced: boolean | null;
    freezeAuthorityRenounced: boolean | null;
  };
}

interface ScoutRejectedRow {
  name: string;
  poolUrl: string;
  code: string;
  reason: string;
}

interface ScoutReportSummary {
  totalScanned: number;
  passedCount: number;
  rejectedCount: number;
  passedPools: ScoutPoolRow[];
  rejectedPools?: ScoutRejectedRow[];
}

function fmtCompactUsd(n: number): string {
  if (!Number.isFinite(n)) return '$0';
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${Math.round(n / 1_000)}K`;
  return `$${Math.round(n)}`;
}

function fmtInterval(minutes: number): string {
  if (minutes >= 1440) return 'Daily';
  if (minutes >= 60) return `Every ${Math.round(minutes / 60)}h`;
  return `Every ${minutes}m`;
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

function ToggleSwitch({
  checked,
  disabled,
  label,
  onToggle,
  isDark,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onToggle: () => void;
  isDark: boolean;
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
        width: 40,
        height: 22,
        borderRadius: 999,
        padding: 2,
        border: 'none',
        cursor: disabled ? 'wait' : 'pointer',
        background: checked
          ? '#fb3401'
          : isDark
            ? '#2a2b34'
            : '#d1d5db',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: checked ? 'flex-end' : 'flex-start',
        transition: 'background 180ms ease',
        opacity: disabled ? 0.6 : 1,
        flexShrink: 0,
      }}
    >
      <span
        style={{
          width: 18,
          height: 18,
          borderRadius: '50%',
          background: '#ffffff',
          boxShadow: '0 1px 3px var(--hig-surface-secondary)',
          transition: 'transform 180ms ease',
        }}
      />
    </button>
  );
}

export default function WatchersSettingsTab({
  onAskAiInChat,
  onOpenTreasury,
  marketAlertsEnabled = true,
  onToggleMarketAlerts,
  isMobile = false,
}: WatchersSettingsTabProps) {
  const { theme } = useStudioTheme();
  const [chain, setChain] = useState<'sui' | 'solana' | 'stellar'>('sui');
  const [config, setConfig] = useState<WatcherRulesSummary | null>(null);
  const [latestScout, setLatestScout] = useState<ScoutReportSummary | null>(null);
  const [watchersAnyActive, setWatchersAnyActive] = useState<boolean>(true);
  const [treasuryWatcherActive, setTreasuryWatcherActive] = useState<boolean>(true);
  const [loading, setLoading] = useState<boolean>(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [newTokenInput, setNewTokenInput] = useState<string>('');
  const [addError, setAddError] = useState<string | null>(null);
  const [screeningExpanded, setScreeningExpanded] = useState<boolean>(false);

  const apiPrefix =
    chain === 'sui'
      ? `${getBackendBaseUrl()}/api/sui/guard`
      : chain === 'solana'
        ? `${getBackendBaseUrl()}/api/solana`
        : `${getBackendBaseUrl()}/api/stellar`;
  const chainLabel = chain === 'sui' ? 'Sui' : chain === 'solana' ? 'Solana' : 'Stellar';

  const activeChainRef = React.useRef<'sui' | 'solana' | 'stellar'>(chain);
  activeChainRef.current = chain;

  const loadState = useCallback(async (targetChain: 'sui' | 'solana' | 'stellar' = chain) => {
    const prefix =
      targetChain === 'sui'
        ? `${getBackendBaseUrl()}/api/sui/guard`
        : targetChain === 'solana'
          ? `${getBackendBaseUrl()}/api/solana`
          : `${getBackendBaseUrl()}/api/stellar`;
    setLoading(true);
    try {
      const res = await fetch(`${prefix}/alerts/feed`);
      if (!res.ok) {
        if (activeChainRef.current === targetChain) {
          setConfig(null);
          setLatestScout(null);
        }
        return;
      }
      const json = await res.json();
      if (activeChainRef.current !== targetChain) return;
      setConfig((json?.config as WatcherRulesSummary) || null);
      setLatestScout((json?.latestScoutReport as ScoutReportSummary) || null);
      if (json?.watchers) {
        setWatchersAnyActive(Boolean(json.watchers.anyActive));
        setTreasuryWatcherActive(Boolean(json.watchers.treasuryWatcherEnabled));
      }
    } catch {
      if (activeChainRef.current === targetChain) {
        setConfig(null);
        setLatestScout(null);
      }
    } finally {
      if (activeChainRef.current === targetChain) {
        setLoading(false);
      }
    }
  }, [chain]);

  useEffect(() => {
    // Clear previous chain's state immediately so Solana tokens never appear on Sui (or vice versa)
    setConfig(null);
    setLatestScout(null);
    setAddError(null);
    setScreeningExpanded(false);
    void loadState(chain);
  }, [chain, loadState]);

  const handleToggleAll = async () => {
    setBusyKey('all');
    try {
      const res = await backendFetch(`${apiPrefix}/watchers/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !watchersAnyActive }),
      });
      if (res.ok) await loadState();
    } catch {
      // ignore
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleSingle = async (
    which: 'poolScoutEnabled' | 'spikeMonitorEnabled' | 'treasuryWatcherEnabled',
    nextEnabled: boolean
  ) => {
    setBusyKey(which);
    try {
      const res = await backendFetch(`${apiPrefix}/watchers/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [which]: nextEnabled }),
      });
      if (res.ok) await loadState();
    } catch {
      // ignore
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddToken = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newTokenInput.trim();
    if (!cleaned) return;
    setBusyKey('add-token');
    setAddError(null);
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
        setAddError(
          chain === 'sui'
            ? 'Could not add token. Try a Sui symbol like DEEP, CETUS, or Move coinType.'
            : chain === 'solana'
              ? 'Could not add token. Try a symbol like SOL or a Solana mint.'
              : 'Could not add token. Try a Stellar symbol like XLM, AQUA, SHX, or a C... SAC contract.'
        );
      } else {
        setNewTokenInput('');
        const json = await res.json().catch(() => null);
        if (json?.config) {
          setConfig(json.config as WatcherRulesSummary);
        } else {
          await loadState();
        }
      }
    } catch {
      setAddError('Could not reach watcher service.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleRemoveToken = async (token: string) => {
    setBusyKey(`tok:${token}`);
    try {
      const res = await backendFetch(`${apiPrefix}/watchers/watchlist/remove`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      if (res.ok) {
        const json = await res.json().catch(() => null);
        if (json?.config) {
          setConfig(json.config as WatcherRulesSummary);
        } else {
          await loadState();
        }
      }
    } catch {
      // ignore
    } finally {
      setBusyKey(null);
    }
  };

  const handleDisconnectChannel = async (channel: 'discord' | 'telegram') => {
    setBusyKey(`ch:${channel}`);
    try {
      const res = await backendFetch(`${apiPrefix}/scout/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          channel === 'discord' ? { clearDiscordWebhook: true } : { clearTelegramConfig: true }
        ),
      });
      if (res.ok) await loadState();
    } catch {
      // ignore
    } finally {
      setBusyKey(null);
    }
  };

  const surfaceBg = theme.isDark ? '#111114' : '#ffffff';
  const surfaceBorder = theme.isDark ? '#24242b' : '#e5e7eb';
  const rowDivider = theme.isDark ? '#222229' : '#eceef2';
  const subtleBg = theme.isDark ? '#18181f' : '#f8f9fb';
  const subtleBorder = theme.isDark ? '#272730' : '#e5e7eb';

  const cardStyle: React.CSSProperties = {
    background: surfaceBg,
    border: `1px solid ${surfaceBorder}`,
    borderRadius: 16,
    padding: isMobile ? 18 : 24,
    display: 'flex',
    flexDirection: 'column',
    gap: 16,
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Minimalist Sui | Solana | Stellar Segmented Switcher */}
      <div
        role="tablist"
        aria-label="Select blockchain rail"
        style={{
          display: 'inline-flex',
          alignSelf: 'flex-start',
          padding: 3,
          borderRadius: 11,
          background: subtleBg,
          border: `1px solid ${subtleBorder}`,
          gap: 3,
        }}
      >
        {(['sui', 'solana', 'stellar'] as const).map((id) => {
          const active = chain === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setChain(id)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '6px 14px',
                borderRadius: 8,
                border: 'none',
                fontSize: 12.5,
                fontWeight: active ? 650 : 500,
                cursor: 'pointer',
                background: active ? surfaceBg : 'transparent',
                color: active ? theme.textPrimary : theme.textMuted,
                boxShadow: active
                  ? theme.isDark
                    ? '0 1px 4px var(--hig-surface-secondary)'
                    : '0 1px 3px rgba(15,23,42,0.08)'
                  : 'none',
              }}
            >
              {id === 'sui' ? (
                <SuiLogo size={13} variant="brand" />
              ) : id === 'solana' ? (
                <SolanaLogo width={13} variant="gradient" />
              ) : (
                <StellarLogo size={13} variant="brand" />
              )}
              <span>{id === 'sui' ? 'Sui' : id === 'solana' ? 'Solana' : 'Stellar'}</span>
            </button>
          );
        })}
      </div>

      {/* Section 1: Background Watchers */}
      <section aria-label="Always Watching" style={cardStyle}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 12,
            paddingBottom: 14,
            borderBottom: `1px solid ${rowDivider}`,
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span
                style={{
                  fontSize: 15.5,
                  fontWeight: 650,
                  letterSpacing: '-0.01em',
                  color: theme.textPrimary,
                }}
              >
                Always Watching
              </span>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  fontSize: 11,
                  fontWeight: 550,
                  padding: '2px 9px',
                  borderRadius: 999,
                  background: subtleBg,
                  border: `1px solid ${subtleBorder}`,
                  color: theme.textSecondary,
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    background: watchersAnyActive ? '#fb3401' : theme.textMuted,
                  }}
                />
                {watchersAnyActive ? 'Active' : 'Paused'}
              </span>
            </div>
            <div style={{ fontSize: 12.5, color: theme.textMuted, marginTop: 3 }}>
              Quiet background monitors. You can also manage these anytime by telling the assistant in chat or voice.
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              disabled={busyKey === 'all' || loading}
              onClick={() => void handleToggleAll()}
              style={{
                padding: '7px 13px',
                borderRadius: 10,
                fontSize: 12,
                fontWeight: 600,
                cursor: busyKey === 'all' ? 'wait' : 'pointer',
                background: subtleBg,
                border: `1px solid ${subtleBorder}`,
                color: theme.textPrimary,
              }}
            >
              {busyKey === 'all'
                ? 'Updating…'
                : watchersAnyActive
                  ? 'Pause all'
                  : 'Resume all'}
            </button>
            {onAskAiInChat && (
              <button
                type="button"
                onClick={() =>
                  onAskAiInChat(
                    `Show my current ${chainLabel} pool scout rules, watched tokens, and alert thresholds so I can adjust them`
                  )
                }
                style={{
                  padding: '7px 13px',
                  borderRadius: 10,
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                  background: theme.isDark ? '#f4f4f5' : '#0f1117',
                  border: '1px solid transparent',
                  color: theme.isDark ? '#0f1117' : '#ffffff',
                }}
              >
                Adjust in chat
              </button>
            )}
          </div>
        </div>

        {loading ? (
          <ShimmerToggleRows count={3} dividerColor={rowDivider} />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {/* Row 1: New-Pool Scout */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 14,
                padding: '12px 0',
                borderBottom: `1px solid ${rowDivider}`,
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13.5, fontWeight: 600, color: theme.textPrimary }}>
                  New-Pool Scout
                </div>
                <div style={{ fontSize: 12, color: theme.textMuted, marginTop: 2 }}>
                  {config
                    ? `${fmtInterval(config.dailyBriefIntervalMinutes)} · >=${fmtCompactUsd(config.rules.minReserveUsd)} liquidity · >=${fmtCompactUsd(config.rules.minVolume24hUsd)} 24h vol`
                    : `Screens new ${chainLabel} pools against safety & liquidity rules`}
                </div>
              </div>
              <ToggleSwitch
                checked={Boolean(config?.dailyBriefEnabled)}
                disabled={busyKey === 'poolScoutEnabled'}
                label="Toggle New-Pool Scout"
                isDark={theme.isDark}
                onToggle={() =>
                  void handleToggleSingle('poolScoutEnabled', !config?.dailyBriefEnabled)
                }
              />
            </div>

            {/* Row 2: Price Move Alerts */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 14,
                padding: '12px 0',
                borderBottom: `1px solid ${rowDivider}`,
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13.5, fontWeight: 600, color: theme.textPrimary }}>
                  Price Move Alerts
                </div>
                <div style={{ fontSize: 12, color: theme.textMuted, marginTop: 2 }}>
                  {config
                    ? `Alerts when any watched token moves ±${config.spikeAlertThresholdPct}% in 24h`
                    : 'Notifies on sharp 24h price swings with CoinGecko context'}
                </div>
              </div>
              <ToggleSwitch
                checked={Boolean(config?.spikeMonitorEnabled)}
                disabled={busyKey === 'spikeMonitorEnabled'}
                label="Toggle Price Move Alerts"
                isDark={theme.isDark}
                onToggle={() =>
                  void handleToggleSingle('spikeMonitorEnabled', !config?.spikeMonitorEnabled)
                }
              />
            </div>

            {/* Row 3: Squads Treasury */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 14,
                padding: '12px 0 2px',
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 13.5, fontWeight: 600, color: theme.textPrimary }}>
                    {chain === 'sui'
                      ? 'Sui MultiSig Treasury Monitor'
                      : chain === 'solana'
                        ? 'Squads Treasury Monitor'
                        : 'Stellar ZK Vault Monitor'}
                  </span>
                  {onOpenTreasury && (
                    <button
                      type="button"
                      onClick={() => onOpenTreasury(chain)}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        padding: 0,
                        fontSize: 11.5,
                        fontWeight: 550,
                        color: theme.textMuted,
                        textDecoration: 'underline',
                        cursor: 'pointer',
                      }}
                    >
                      {chain === 'stellar' ? 'Vault Limits →' : 'Policy →'}
                    </button>
                  )}
                </div>
                <div style={{ fontSize: 12, color: theme.textMuted, marginTop: 2 }}>
                  {chain === 'stellar'
                    ? 'Monitors your isolated Soroban ZK Vault balance, pause status, and daily spend cap.'
                    : 'Monitors multisig stablecoin buffer, runway, and single-asset concentration.'}
                </div>
              </div>
              <ToggleSwitch
                checked={treasuryWatcherActive}
                disabled={busyKey === 'treasuryWatcherEnabled'}
                label={`Toggle ${chain === 'sui' ? 'Sui MultiSig Treasury' : chain === 'solana' ? 'Squads Treasury' : 'Stellar ZK Vault'} Monitor`}
                isDark={theme.isDark}
                onToggle={() =>
                  void handleToggleSingle('treasuryWatcherEnabled', !treasuryWatcherActive)
                }
              />
            </div>
          </div>
        )}
      </section>

      {/* Section 2: Watched Tokens */}
      <section aria-label="Watched tokens" style={cardStyle}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 10,
            paddingBottom: 12,
            borderBottom: `1px solid ${rowDivider}`,
          }}
        >
          <div>
            <div style={{ fontSize: 15, fontWeight: 650, letterSpacing: '-0.01em', color: theme.textPrimary }}>
              Watched Tokens
            </div>
            <div style={{ fontSize: 12, color: theme.textMuted, marginTop: 2 }}>
              Tokens monitored for price spikes. Add a symbol below or say &ldquo;
              {chain === 'sui' ? 'Watch DEEP' : chain === 'solana' ? 'Watch PYTH' : 'Watch AQUA'}
              &rdquo; in chat.
            </div>
          </div>
        </div>

        {loading ? (
          <ShimmerChipRow count={5} />
        ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7 }}>
          {config?.watchlistTokens && config.watchlistTokens.length > 0 ? (
            config.watchlistTokens.map((tok) => (
              <span
                key={tok}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '5px 10px 5px 12px',
                  borderRadius: 999,
                  fontSize: 12,
                  fontWeight: 600,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  background: subtleBg,
                  border: `1px solid ${subtleBorder}`,
                  color: theme.textPrimary,
                }}
              >
                <span>{tok}</span>
                <button
                  type="button"
                  disabled={busyKey === `tok:${tok}`}
                  onClick={() => void handleRemoveToken(tok)}
                  aria-label={`Remove ${tok}`}
                  style={{
                    width: 16,
                    height: 16,
                    borderRadius: '50%',
                    border: 'none',
                    background: 'transparent',
                    color: theme.textMuted,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: 0,
                    fontSize: 13,
                    lineHeight: 1,
                  }}
                >
                  ×
                </button>
              </span>
            ))
          ) : (
            <span style={{ fontSize: 12.5, color: theme.textMuted }}>
              No tokens currently watched.
            </span>
          )}
        </div>
        )}

        <form
          onSubmit={(e) => void handleAddToken(e)}
          style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}
        >
          <input
            type="text"
            value={newTokenInput}
            onChange={(e) => {
              setNewTokenInput(e.target.value);
              if (addError) setAddError(null);
            }}
            placeholder={
              chain === 'sui'
                ? 'Add Sui symbol or Move coinType (e.g. SCA, BLUE)'
                : chain === 'solana'
                  ? 'Add Solana symbol or mint (e.g. PYTH, RAY)'
                  : 'Add Stellar symbol or C... SAC contract (e.g. AQUA, SHX, VELO)'
            }
            style={{
              flex: '1 1 200px',
              minWidth: 0,
              padding: '8px 12px',
              borderRadius: 10,
              fontSize: 12.5,
              background: subtleBg,
              border: `1px solid ${subtleBorder}`,
              color: theme.textPrimary,
              outline: 'none',
            }}
          />
          <button
            type="submit"
            disabled={!newTokenInput.trim() || busyKey === 'add-token'}
            style={{
              padding: '8px 14px',
              borderRadius: 10,
              fontSize: 12.5,
              fontWeight: 600,
              cursor: !newTokenInput.trim() || busyKey === 'add-token' ? 'default' : 'pointer',
              background: theme.isDark ? '#24252e' : '#0f1117',
              border: '1px solid transparent',
              color: '#ffffff',
              opacity: !newTokenInput.trim() ? 0.45 : 1,
            }}
          >
            {busyKey === 'add-token' ? 'Adding…' : 'Add'}
          </button>
        </form>
        {addError && (
          <div style={{ fontSize: 11.5, color: '#ef4444' }}>{addError}</div>
        )}
      </section>

      {/* Section 3: Delivery Channels */}
      <section aria-label="Alert delivery" style={cardStyle}>
        <div style={{ paddingBottom: 12, borderBottom: `1px solid ${rowDivider}` }}>
          <div style={{ fontSize: 15, fontWeight: 650, letterSpacing: '-0.01em', color: theme.textPrimary }}>
            Delivery Channels
          </div>
          <div style={{ fontSize: 12, color: theme.textMuted, marginTop: 2 }}>
            Where background watcher alerts are delivered.
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 14,
              padding: '10px 0',
              borderBottom: `1px solid ${rowDivider}`,
            }}
          >
            <div>
              <div style={{ fontSize: 13, fontWeight: 600, color: theme.textPrimary }}>
                In-App Alert Popups
              </div>
              <div style={{ fontSize: 11.8, color: theme.textMuted }}>
                Fades smoothly after ~2s and archives in the header bell.
              </div>
            </div>
            {onToggleMarketAlerts ? (
              <ToggleSwitch
                checked={marketAlertsEnabled}
                label="Toggle In-App Alert Popups"
                isDark={theme.isDark}
                onToggle={() => onToggleMarketAlerts(!marketAlertsEnabled)}
              />
            ) : (
              <span style={{ fontSize: 11.5, fontWeight: 600, color: '#fb3401' }}>Active</span>
            )}
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '10px 0',
              borderBottom: `1px solid ${rowDivider}`,
            }}
          >
            <div>
              <div style={{ fontSize: 13, fontWeight: 600, color: theme.textPrimary }}>Telegram</div>
              <div style={{ fontSize: 11.8, color: theme.textMuted }}>
                {config?.hasTelegramConfig ? 'Connected' : 'Not configured'}
              </div>
            </div>
            {config?.hasTelegramConfig ? (
              <button
                type="button"
                disabled={busyKey === 'ch:telegram'}
                onClick={() => void handleDisconnectChannel('telegram')}
                style={{
                  padding: '5px 10px',
                  borderRadius: 8,
                  fontSize: 11.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                  background: subtleBg,
                  border: `1px solid ${subtleBorder}`,
                  color: theme.textSecondary,
                }}
              >
                Disconnect
              </button>
            ) : onAskAiInChat ? (
              <button
                type="button"
                onClick={() => onAskAiInChat(`Connect Telegram alerts for my ${chainLabel} watchers`)}
                style={{
                  padding: '5px 10px',
                  borderRadius: 8,
                  fontSize: 11.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                  background: 'transparent',
                  border: `1px solid ${subtleBorder}`,
                  color: theme.textSecondary,
                }}
              >
                Set up in chat
              </button>
            ) : null}
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '10px 0 2px',
            }}
          >
            <div>
              <div style={{ fontSize: 13, fontWeight: 600, color: theme.textPrimary }}>Discord</div>
              <div style={{ fontSize: 11.8, color: theme.textMuted }}>
                {config?.hasDiscordWebhook ? 'Connected' : 'Not configured'}
              </div>
            </div>
            {config?.hasDiscordWebhook ? (
              <button
                type="button"
                disabled={busyKey === 'ch:discord'}
                onClick={() => void handleDisconnectChannel('discord')}
                style={{
                  padding: '5px 10px',
                  borderRadius: 8,
                  fontSize: 11.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                  background: subtleBg,
                  border: `1px solid ${subtleBorder}`,
                  color: theme.textSecondary,
                }}
              >
                Disconnect
              </button>
            ) : onAskAiInChat ? (
              <button
                type="button"
                onClick={() => onAskAiInChat(`Connect a Discord webhook for my ${chainLabel} watcher alerts`)}
                style={{
                  padding: '5px 10px',
                  borderRadius: 8,
                  fontSize: 11.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                  background: 'transparent',
                  border: `1px solid ${subtleBorder}`,
                  color: theme.textSecondary,
                }}
              >
                Set up in chat
              </button>
            ) : null}
          </div>
        </div>
      </section>

      {/* Optional Collapsible Latest Screening Log */}
      {latestScout && (latestScout.passedPools.length > 0 || (latestScout.rejectedPools?.length ?? 0) > 0) && (
        <section aria-label="Latest pool screening" style={cardStyle}>
          <button
            type="button"
            onClick={() => setScreeningExpanded((v) => !v)}
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              background: 'transparent',
              border: 'none',
              padding: 0,
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            <div>
              <div style={{ fontSize: 14, fontWeight: 650, color: theme.textPrimary }}>
                Latest Pool Screening
              </div>
              <div style={{ fontSize: 12, color: theme.textMuted, marginTop: 2 }}>
                {latestScout.passedCount} passed · {latestScout.rejectedCount} filtered out
              </div>
            </div>
            <span style={{ fontSize: 12, fontWeight: 600, color: theme.textSecondary }}>
              {screeningExpanded ? 'Hide' : 'Show'}
            </span>
          </button>

          {screeningExpanded && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 4 }}>
              {latestScout.passedPools.slice(0, 4).map((pool, idx) => (
                <a
                  key={`pass-${pool.poolUrl}-${idx}`}
                  href={pool.poolUrl}
                  target="_blank"
                  rel="noreferrer"
                  style={{
                    padding: '10px 12px',
                    borderRadius: 11,
                    background: subtleBg,
                    border: `1px solid ${subtleBorder}`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    textDecoration: 'none',
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 600, color: theme.textPrimary }}>
                      {pool.name} · {pool.dex}
                    </div>
                    <div style={{ fontSize: 11.5, color: theme.textMuted }}>
                      {fmtCompactUsd(pool.reserveUsd)} liquidity · {fmtCompactUsd(pool.volume24hUsd)} 24h vol
                    </div>
                  </div>
                  <span style={{ fontSize: 11, fontWeight: 650, color: '#fb3401', flexShrink: 0 }}>
                    Passed ↗
                  </span>
                </a>
              ))}
              {(latestScout.rejectedPools || []).slice(0, 4).map((pool, idx) => (
                <div
                  key={`rej-${pool.poolUrl}-${idx}`}
                  style={{
                    padding: '9px 12px',
                    borderRadius: 11,
                    background: subtleBg,
                    border: `1px solid ${subtleBorder}`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    opacity: 0.72,
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 12,
                        fontWeight: 600,
                        color: theme.textMuted,
                        textDecoration: 'line-through',
                      }}
                    >
                      {pool.name}
                    </div>
                    <div style={{ fontSize: 11, color: theme.textMuted }}>
                      {humanizeRejectReason(pool.code, pool.reason)}
                    </div>
                  </div>
                  <span style={{ fontSize: 10.5, fontWeight: 600, color: theme.textMuted, flexShrink: 0 }}>
                    Dropped
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
