'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStudioTheme } from '../providers';
import { getBackendBaseUrl } from '../lib/googleAuth';
import SuiLogo from './SuiLogo';
import StellarLogo from './StellarLogo';
import PredictionOddsChart from './PredictionOddsChart';
import LiveWireWatcherView, { type LiveWireWatcherFocus } from './LiveWireWatcherView';
import type { SystemAlertSocketPayload } from '../lib/useVaultEventsSocket';

export interface MarketMarqueeItemClient {
  id: string;
  kind: 'headline' | 'prediction' | 'perp';
  chain: 'sui' | 'stellar' | 'polymarket' | 'global';
  badge: string;
  title: string;
  metric: string;
  deltaText?: string | null;
  deltaPositive?: boolean | null;
  grade?: 'S' | 'A' | 'B' | 'C' | 'D' | null;
  severity: 'info' | 'warning' | 'high';
  url?: string | null;
  clobTokenId?: string | null;
  noClobTokenId?: string | null;
  yesProbabilityPct?: number | null;
  aiPrompt: string;
  timestamp: string;
}

export interface MarketNewsMarqueeProps {
  enabled: boolean;
  /** 'sidebar' = collapsible right rail on desktop; 'bar' = compact TV-news top bar on mobile */
  layout?: 'sidebar' | 'bar';
  isMobile?: boolean;
  /** Keep DOM mounted when disabled so parent slide/collapse animation plays smoothly. */
  keepMountedWhenDisabled?: boolean;
  onSelectPrompt: (prompt: string) => void;
  onDisable?: () => void;
  watcherFocus?: LiveWireWatcherFocus | null;
  recentWatcherAlerts?: SystemAlertSocketPayload[];
  marketAlertsEnabled?: boolean;
  onToggleMarketAlerts?: (next: boolean) => void;
  onChangeWatcherFocus?: (next: LiveWireWatcherFocus | null) => void;
  onOpenTreasury?: (chain?: 'sui' | 'stellar') => void;
  onOpenFullWatchersSettings?: () => void;
}

type FeedFilter = 'all' | 'headline' | 'prediction' | 'perp';

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return 'LIVE';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'NOW';
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  return `${Math.floor(hr / 24)}d`;
}

function ChainGlyph({ chain }: { chain: MarketMarqueeItemClient['chain'] }) {
  if (chain === 'sui') return <SuiLogo size={12} variant="brand" />;
  if (chain === 'stellar') return <StellarLogo size={12} variant="brand" />;
  if (chain === 'polymarket') {
    return (
      <span
        aria-hidden="true"
        style={{
          width: 7,
          height: 7,
          borderRadius: '50%',
          background: '#e57c63',
          display: 'inline-block',
          flexShrink: 0,
        }}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      style={{
        width: 7,
        height: 7,
        borderRadius: '50%',
        background: '#38bdf8',
        display: 'inline-block',
        flexShrink: 0,
      }}
    />
  );
}

/**
 * Live Multi-Chain Market Intelligence Wire:
 * - Desktop (`layout="sidebar"`): sleek, non-foldable left-side live feed rail displaying breaking
 *   headlines, 6-factor graded on-chain bets, and live multi-chain perps with click-to-read/engage modal.
 * - Mobile (`layout="bar"`): minimalist 32px TV-news horizontal scrolling top marquee.
 */
export default function MarketNewsMarquee({
  enabled,
  layout = 'sidebar',
  isMobile = false,
  keepMountedWhenDisabled = false,
  onSelectPrompt,
  onDisable,
  watcherFocus = null,
  recentWatcherAlerts = [],
  marketAlertsEnabled = true,
  onToggleMarketAlerts,
  onChangeWatcherFocus,
  onOpenTreasury,
  onOpenFullWatchersSettings,
}: MarketNewsMarqueeProps) {
  const { theme } = useStudioTheme();
  const isDark = theme.isDark;
  const [items, setItems] = useState<MarketMarqueeItemClient[]>([]);
  const [filter, setFilter] = useState<FeedFilter>('all');
  const [paused, setPaused] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [collapseHovered, setCollapseHovered] = useState(false);
  const [selectedItem, setSelectedItem] = useState<MarketMarqueeItemClient | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const load = async () => {
      try {
        const res = await fetch(`${getBackendBaseUrl()}/api/markets/marquee`, {
          cache: 'no-store',
        });
        if (!res.ok || cancelled) {
          if (!cancelled) retryTimer = setTimeout(() => void load(), 8_000);
          return;
        }
        const json = await res.json();
        if (!cancelled && json?.ok && Array.isArray(json.items)) {
          setItems(json.items);
          setLastUpdatedAt(
            new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
          );
          if (json.items.length === 0) {
            retryTimer = setTimeout(() => void load(), 10_000);
          }
        }
      } catch {
        if (!cancelled) retryTimer = setTimeout(() => void load(), 8_000);
      }
    };

    void load();
    const timer = setInterval(() => void load(), 45_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [enabled]);

  useEffect(() => {
    if (!selectedItem) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedItem(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedItem]);

  const filteredItems = useMemo(() => {
    if (filter === 'all') return items;
    return items.filter((item) => item.kind === filter);
  }, [items, filter]);

  if (!enabled && !watcherFocus && !keepMountedWhenDisabled) return null;

  const railBg = theme.tgGlassBg;
  const barBg = theme.tgGlassBgStrong;
  const border = isDark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(15, 23, 42, 0.08)';
  const cardHoverBg = isDark ? 'rgba(255, 255, 255, 0.065)' : 'rgba(15, 23, 42, 0.045)';
  const pillBg = isDark ? 'rgba(255, 255, 255, 0.075)' : 'rgba(118, 118, 128, 0.12)';
  const pillActiveBg = isDark ? 'rgba(255, 255, 255, 0.15)' : '#ffffff';
  const pillActiveColor = isDark ? '#f3f5f9' : '#1d1d1f';
  const pillActiveShadow = isDark
    ? '0 1px 2px rgba(0, 0, 0, 0.35)'
    : '0 1px 3px rgba(0, 0, 0, 0.08), 0 0.5px 1px rgba(0, 0, 0, 0.04)';
  const textPrimary = isDark ? '#eceef2' : '#0f172a';
  const textSecondary = isDark ? '#a1a8b8' : '#475569';
  const textMuted = isDark ? '#71788a' : '#64748b';

  const badgeColors = (kind: MarketMarqueeItemClient['kind'], severity: string) => {
    if (kind === 'headline') {
      return severity === 'high'
        ? { bg: isDark ? 'rgba(244, 152, 128, 0.16)' : '#ffe5dc', color: isDark ? '#f7b19e' : '#a8442a' }
        : { bg: isDark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(15, 23, 42, 0.065)', color: isDark ? '#e4e4e7' : '#374151' };
    }
    if (kind === 'prediction') {
      return { bg: isDark ? 'rgba(244, 152, 128, 0.14)' : '#ffe7df', color: isDark ? '#f7b19e' : '#a8442a' };
    }
    return { bg: isDark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(15, 23, 42, 0.065)', color: isDark ? '#f4f4f5' : '#111827' };
  };

  const renderReaderModal = () => {
    if (!selectedItem || typeof document === 'undefined') return null;
    const bc = badgeColors(selectedItem.kind, selectedItem.severity);
    const secondaryActionLabel =
      selectedItem.kind === 'prediction'
        ? 'Open All Graded Bets'
        : selectedItem.kind === 'perp'
          ? 'Open Multi-Chain Perps Desk'
          : 'Scan Related Markets';
    const secondaryPrompt =
      selectedItem.kind === 'prediction'
        ? 'Show top quantitatively graded on-chain prediction markets with risk, chances, and Kelly sizing'
        : selectedItem.kind === 'perp'
          ? 'Show live Sui and Stellar perpetual markets, funding rates, and RiskGuard leverage tiers'
          : `How does this headline impact Sui, Stellar, and prediction markets right now? "${selectedItem.title}"`;

    return createPortal(
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Live market detail reader"
        onClick={(e) => {
          if (e.target === e.currentTarget) setSelectedItem(null);
        }}
        style={{
          position: 'fixed',
          inset: 0,
          width: '100vw',
          height: '100dvh',
          zIndex: 99990,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: isMobile ? 16 : 24,
          boxSizing: 'border-box',
        }}
      >
        <div
          aria-hidden="true"
          onClick={() => setSelectedItem(null)}
          style={{
            position: 'absolute',
            inset: 0,
            background: isDark ? 'rgba(6, 7, 10, 0.50)' : 'rgba(15, 23, 42, 0.22)',
            backdropFilter: 'blur(12px) saturate(140%)',
            WebkitBackdropFilter: 'blur(12px) saturate(140%)',
          }}
        />
        <div
          style={{
            position: 'relative',
            zIndex: 1,
            width: '100%',
            maxWidth: 500,
            borderRadius: 22,
            background: isDark ? 'rgba(18, 19, 25, 0.74)' : 'rgba(255, 255, 255, 0.74)',
            backdropFilter: 'blur(34px) saturate(190%)',
            WebkitBackdropFilter: 'blur(34px) saturate(190%)',
            border: `1px solid ${isDark ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.74)'}`,
            boxShadow: isDark
              ? '0 28px 80px rgba(0,0,0,0.68)'
              : '0 24px 64px rgba(15,23,42,0.16)',
            padding: isMobile ? 18 : 22,
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
          {/* Meta row */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
              <ChainGlyph chain={selectedItem.chain} />
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 750,
                  letterSpacing: '0.06em',
                  padding: '2.5px 7px',
                  borderRadius: 6,
                  background: bc.bg,
                  color: bc.color,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                }}
              >
                {selectedItem.badge}
              </span>
              {selectedItem.grade && (
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 750,
                    padding: '2.5px 7px',
                    borderRadius: 6,
                    background: 'var(--hig-tint-soft)',
                    color: isDark ? 'var(--hig-tint)' : 'var(--hig-tint)',
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  }}
                >
                  GRADE {selectedItem.grade}
                </span>
              )}
              <span
                style={{
                  fontSize: 11,
                  color: textMuted,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                }}
              >
                {formatRelativeTime(selectedItem.timestamp)}
              </span>
            </div>

            <button
              type="button"
              onClick={() => setSelectedItem(null)}
              aria-label="Close detail view"
              style={{
                width: 28,
                height: 28,
                borderRadius: 8,
                border: 'none',
                background: 'transparent',
                color: textMuted,
                cursor: 'pointer',
                fontSize: 16,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              ×
            </button>
          </div>

          {/* Full title */}
          <h3
            style={{
              margin: 0,
              fontSize: 16.5,
              fontWeight: 680,
              lineHeight: 1.4,
              letterSpacing: '-0.015em',
              color: textPrimary,
            }}
          >
            {selectedItem.title}
          </h3>

          {/* Inline Polymarket Odds Chart when inspecting a prediction bet */}
          {selectedItem.kind === 'prediction' && (
            <PredictionOddsChart
              tokenIds={[selectedItem.clobTokenId || ''].filter(Boolean)}
              labels={['YES', 'NO']}
              fallbackYesPct={selectedItem.yesProbabilityPct ?? 50}
              includeNoComplement={true}
              compact={true}
            />
          )}

          {/* Live metric bar */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              padding: '10px 13px',
              borderRadius: 12,
              background: isDark ? 'rgba(255,255,255,0.04)' : '#f6f7f9',
              border: `1px solid ${border}`,
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontSize: 10, color: textMuted, letterSpacing: '0.05em' }}>
                {selectedItem.kind === 'prediction'
                  ? 'IMPLIED ODDS'
                  : selectedItem.kind === 'perp'
                    ? 'LIVE MARK'
                    : 'SOURCE'}
              </span>
              <span style={{ fontSize: 14, fontWeight: 700, color: textPrimary }}>
                {selectedItem.metric}
              </span>
            </div>
            {selectedItem.deltaText && (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2 }}>
                <span style={{ fontSize: 10, color: textMuted, letterSpacing: '0.05em' }}>
                  24H MOVE
                </span>
                <span
                  style={{
                    fontSize: 13.5,
                    fontWeight: 700,
                    color:
                      selectedItem.deltaPositive === true
                        ? '#10b981'
                        : selectedItem.deltaPositive === false
                          ? '#f43f5e'
                          : textPrimary,
                  }}
                >
                  {selectedItem.deltaText}
                </span>
              </div>
            )}
          </div>

          <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.5, color: textSecondary }}>
            {selectedItem.kind === 'prediction'
              ? 'Ask iWallet AI for a full 6-factor quantitative breakdown — implied probability vs fair value, liquidity depth, Half-Kelly sizing, and multi-chain execution.'
              : selectedItem.kind === 'perp'
                ? 'Ask iWallet AI to evaluate live funding carry, liquidation buffer, and RiskGuard-capped entry across Sui and Solana venues.'
                : 'Engage iWallet AI to analyze price impact, related pools, and actionable trade or prediction setups triggered by this breaking update.'}
          </p>

          {/* Actions */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 2 }}>
            <button
              type="button"
              onClick={() => {
                const prompt = selectedItem.aiPrompt;
                setSelectedItem(null);
                onSelectPrompt(prompt);
              }}
              style={{
                flex: '1 1 180px',
                padding: '9px 14px',
                borderRadius: 11,
                border: `1px solid ${isDark ? 'rgba(244, 152, 128, 0.32)' : 'rgba(224, 109, 83, 0.24)'}`,
                background: isDark ? 'rgba(244, 152, 128, 0.22)' : '#ffd9cc',
                color: isDark ? '#ffe0d6' : '#6e1e08',
                fontSize: 12.5,
                fontWeight: 650,
                cursor: 'pointer',
                boxShadow: isDark
                  ? '0 4px 12px rgba(0, 0, 0, 0.28)'
                  : '0 3px 10px rgba(224, 109, 83, 0.14)',
              }}
            >
              {selectedItem.kind === 'prediction'
                ? 'Analyze Risk & Place Bet'
                : selectedItem.kind === 'perp'
                  ? 'Analyze & Trade Perp'
                  : 'Analyze Impact in AI Chat'}
            </button>

            <button
              type="button"
              onClick={() => {
                setSelectedItem(null);
                onSelectPrompt(secondaryPrompt);
              }}
              style={{
                padding: '9px 13px',
                borderRadius: 11,
                border: `1px solid ${border}`,
                background: 'transparent',
                color: textPrimary,
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {secondaryActionLabel}
            </button>

            {selectedItem.url && (
              <a
                href={selectedItem.url}
                target="_blank"
                rel="noreferrer"
                style={{
                  padding: '9px 12px',
                  borderRadius: 11,
                  border: `1px solid ${border}`,
                  background: 'transparent',
                  color: textSecondary,
                  fontSize: 12,
                  fontWeight: 600,
                  textDecoration: 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                }}
              >
                Read Source ↗
              </a>
            )}
          </div>
        </div>
      </div>,
      document.body
    );
  };

  // =========================================================================
  // DESKTOP: Permanent Non-Foldable Right Live Intelligence Rail
  // =========================================================================
  if (layout === 'sidebar') {
    const filterTabs: Array<{ id: FeedFilter; label: string }> = [
      { id: 'all', label: 'All' },
      { id: 'headline', label: 'News' },
      { id: 'prediction', label: 'Bets' },
      { id: 'perp', label: 'Perps' },
    ];

    return (
      <>
        <aside
          aria-label="Live market wire, watchers, graded bets, and perpetuals feed"
          style={{
            width: watcherFocus ? 316 : 278,
            minWidth: watcherFocus ? 316 : 278,
            height: '100%',
            background: railBg,
            backdropFilter: 'blur(26px) saturate(175%)',
            WebkitBackdropFilter: 'blur(26px) saturate(175%)',
            border: `1px solid ${theme.tgGlassBorder}`,
            borderRadius: 22,
            boxShadow: theme.tgGlassShadow,
            display: 'flex',
            flexDirection: 'column',
            flexShrink: 0,
            position: 'relative',
            zIndex: 2,
            overflow: 'hidden',
            boxSizing: 'border-box',
            transition: 'width 180ms cubic-bezier(0.22, 1, 0.36, 1), min-width 180ms cubic-bezier(0.22, 1, 0.36, 1)',
          }}
        >
          <style>{`
            @keyframes iw-live-pulse {
              0%, 100% { opacity: 1; transform: scale(1); }
              50% { opacity: 0.35; transform: scale(0.92); }
            }
            .iw-live-rail-scroll::-webkit-scrollbar { width: 4px; }
            .iw-live-rail-scroll::-webkit-scrollbar-track { background: transparent; }
            .iw-live-rail-scroll::-webkit-scrollbar-thumb {
              background: ${isDark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.12)'};
              border-radius: 999px;
            }
          `}</style>

          {watcherFocus && onChangeWatcherFocus ? (
            <LiveWireWatcherView
              focus={watcherFocus}
              recentAlerts={recentWatcherAlerts}
              marketAlertsEnabled={marketAlertsEnabled}
              onToggleMarketAlerts={onToggleMarketAlerts}
              onSelectFocus={onChangeWatcherFocus}
              onSelectPrompt={onSelectPrompt}
              onOpenTreasury={onOpenTreasury}
              onOpenFullWatchersSettings={onOpenFullWatchersSettings}
              onCollapse={onDisable}
            />
          ) : (
            <>
          {/* Sticky Rail Header */}
          <div
            style={{
              padding: '12px 12px 10px',
              borderBottom: `1px solid ${border}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              flexShrink: 0,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, minWidth: 0 }}>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0, overflow: 'hidden' }}>
                <span
                  aria-hidden="true"
                  style={{
                    width: 6.5,
                    height: 6.5,
                    borderRadius: '50%',
                    background: '#ef4444',
                    boxShadow: '0 0 8px rgba(239, 68, 68, 0.55)',
                    animation: 'iw-live-pulse 1.8s ease-in-out infinite',
                    flexShrink: 0,
                  }}
                />
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 750,
                    letterSpacing: '0.07em',
                    color: textPrimary,
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    whiteSpace: 'nowrap',
                  }}
                >
                  LIVE WIRE
                </span>
                {lastUpdatedAt && (
                  <span
                    style={{
                      fontSize: 9.5,
                      color: textMuted,
                      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {lastUpdatedAt}
                  </span>
                )}
              </div>

              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                <button
                  type="button"
                  onClick={() =>
                    onSelectPrompt(
                      'Show top quantitatively graded on-chain prediction markets with risk, chances, and Kelly sizing'
                    )
                  }
                  style={{
                    padding: '3px 6px',
                    borderRadius: 6,
                    border: `1px solid ${border}`,
                    background: 'transparent',
                    color: textSecondary,
                    fontSize: 10.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Bets
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onSelectPrompt(
                      'Show live Sui and Stellar perpetual markets, funding rates, and RiskGuard leverage tiers'
                    )
                  }
                  style={{
                    padding: '3px 6px',
                    borderRadius: 6,
                    border: `1px solid ${border}`,
                    background: 'transparent',
                    color: textSecondary,
                    fontSize: 10.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Perps
                </button>
                {onDisable && (
                  <button
                    type="button"
                    onClick={onDisable}
                    title="Collapse Live Wire (⌘.)"
                    aria-label="Collapse Live Wire"
                    onMouseEnter={() => setCollapseHovered(true)}
                    onMouseLeave={() => setCollapseHovered(false)}
                    style={{
                      width: 26,
                      height: 26,
                      borderRadius: 7,
                      border: 'none',
                      background: collapseHovered ? cardHoverBg : 'transparent',
                      color: collapseHovered ? textPrimary : textSecondary,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                      flexShrink: 0,
                      transition: 'background-color 140ms ease, color 140ms ease',
                    }}
                  >
                    <svg
                      width="15"
                      height="15"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.95"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <rect x="3" y="4" width="18" height="16" rx="3" />
                      <line x1="15" y1="4" x2="15" y2="20" />
                      <polyline points="9.5 9.5 12 12 9.5 14.5" />
                    </svg>
                  </button>
                )}
              </div>
            </div>

            {/* Minimal Filter Segmented Control */}
            <div
              role="tablist"
              aria-label="Filter live market feed"
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                gap: 3,
                padding: 3,
                borderRadius: 9,
                background: pillBg,
              }}
            >
              {filterTabs.map((tab) => {
                const active = filter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setFilter(tab.id)}
                    style={{
                      padding: '4px 0',
                      borderRadius: 6.5,
                      border: 'none',
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: 'pointer',
                      background: active ? pillActiveBg : 'transparent',
                      color: active ? pillActiveColor : textMuted,
                      boxShadow: active ? pillActiveShadow : 'none',
                      transition: 'background 140ms ease, color 140ms ease, box-shadow 140ms ease',
                    }}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Vertical Live Feed Stream */}
          <div
            className="iw-live-rail-scroll"
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            {items.length === 0 ? (
              <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 14 }}>
                {[0, 1, 2, 3, 4, 5].map((i) => (
                  <div
                    key={i}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 7,
                      paddingBottom: 14,
                      borderBottom: `1px solid ${border}`,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <div className="iw-shimmer" style={{ width: 72, height: 11, borderRadius: 5 }} />
                      <div className="iw-shimmer" style={{ width: 38, height: 11, borderRadius: 5 }} />
                    </div>
                    <div className="iw-shimmer" style={{ width: '92%', height: 12, borderRadius: 5 }} />
                    <div className="iw-shimmer" style={{ width: '68%', height: 12, borderRadius: 5 }} />
                  </div>
                ))}
              </div>
            ) : filteredItems.length === 0 ? (
              <div style={{ padding: 18, fontSize: 12, color: textMuted, textAlign: 'center' }}>
                No updates in this filter yet.
              </div>
            ) : (
              filteredItems.map((item) => {
                const bc = badgeColors(item.kind, item.severity);
                const isHovered = hoveredId === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedItem(item)}
                    onMouseEnter={() => setHoveredId(item.id)}
                    onMouseLeave={() => setHoveredId(null)}
                    style={{
                      width: '100%',
                      textAlign: 'left',
                      padding: '11px 14px',
                      border: 'none',
                      borderBottom: `1px solid ${border}`,
                      background: isHovered ? cardHoverBg : 'transparent',
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      transition: 'background 140ms ease',
                    }}
                  >
                    {/* Top micro meta row */}
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                      }}
                    >
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                        <ChainGlyph chain={item.chain} />
                        <span
                          style={{
                            fontSize: 9.5,
                            fontWeight: 750,
                            letterSpacing: '0.05em',
                            padding: '1.5px 5px',
                            borderRadius: 4,
                            background: bc.bg,
                            color: bc.color,
                            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {item.badge}
                        </span>
                        {item.grade && (
                          <span
                            style={{
                              fontSize: 9.5,
                              fontWeight: 750,
                              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                              color:
                                item.grade === 'S' || item.grade === 'A'
                                  ? isDark
                                    ? '#f49b84'
                                    : '#c95e45'
                                  : textSecondary,
                            }}
                          >
                            {item.grade}
                          </span>
                        )}
                      </div>

                      <span
                        style={{
                          fontSize: 10,
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                          color: textMuted,
                          flexShrink: 0,
                        }}
                      >
                        {formatRelativeTime(item.timestamp)}
                      </span>
                    </div>

                    {/* Title (2-line clamp) */}
                    <div
                      style={{
                        fontSize: 12.5,
                        fontWeight: 540,
                        lineHeight: 1.38,
                        color: textPrimary,
                        display: '-webkit-box',
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden',
                      }}
                    >
                      {item.title}
                    </div>

                    {/* Bottom live metric + delta + engage hint */}
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        marginTop: 1,
                      }}
                    >
                      <div
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                          fontSize: 11,
                        }}
                      >
                        <span style={{ fontWeight: 650, color: textSecondary }}>
                          {item.metric}
                        </span>
                        {item.deltaText && (
                          <span
                            style={{
                              fontWeight: 700,
                              fontSize: 10.5,
                              color:
                                item.deltaPositive === true
                                  ? '#10b981'
                                  : item.deltaPositive === false
                                    ? '#f43f5e'
                                    : textMuted,
                            }}
                          >
                            {item.deltaText}
                          </span>
                        )}
                      </div>

                      <span
                        style={{
                          fontSize: 10.5,
                          fontWeight: 600,
                          color: isHovered ? textPrimary : textMuted,
                          opacity: isHovered ? 1 : 0.65,
                          transition: 'opacity 140ms ease',
                        }}
                      >
                        View →
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
            </>
          )}
        </aside>
        {renderReaderModal()}
      </>
    );
  }

  // =========================================================================
  // MOBILE: Compact 32px TV-News Top Scrolling Marquee
  // =========================================================================
  return (
    <>
      <div
        role="region"
        aria-label="Live market headlines, prediction odds, and perps ticker"
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        style={{
          width: '100%',
          height: 32,
          background: barBg,
          borderBottom: `1px solid ${border}`,
          backdropFilter: 'blur(10px)',
          display: 'flex',
          alignItems: 'center',
          overflow: 'hidden',
          position: 'relative',
          zIndex: 35,
          flexShrink: 0,
        }}
      >
        <style>{`
          @keyframes iw-tv-marquee {
            0% { transform: translate3d(0, 0, 0); }
            100% { transform: translate3d(-50%, 0, 0); }
          }
          @keyframes iw-live-pulse {
            0%, 100% { opacity: 1; }
            50% { opacity: 0.35; }
          }
        `}</style>

        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '0 9px',
            height: '100%',
            borderRight: `1px solid ${border}`,
            background: barBg,
            zIndex: 2,
            flexShrink: 0,
          }}
        >
          <span
            aria-hidden="true"
            style={{
              width: 6,
              height: 6,
              borderRadius: '50%',
              background: '#ef4444',
              animation: 'iw-live-pulse 1.8s ease-in-out infinite',
            }}
          />
          <span
            style={{
              fontSize: 10,
              fontWeight: 750,
              letterSpacing: '0.08em',
              color: textPrimary,
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            }}
          >
            LIVE
          </span>
        </div>

        <div
          style={{
            flex: 1,
            overflow: 'hidden',
            position: 'relative',
            height: '100%',
            display: 'flex',
            alignItems: 'center',
          }}
        >
          {items.length === 0 ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, paddingLeft: 12 }}>
              <div className="iw-shimmer" style={{ width: 140, height: 11, borderRadius: 6 }} />
              <div className="iw-shimmer" style={{ width: 110, height: 11, borderRadius: 6 }} />
            </div>
          ) : (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                whiteSpace: 'nowrap',
                willChange: 'transform',
                animation: `iw-tv-marquee ${Math.max(42, items.length * 5.2)}s linear infinite`,
                animationPlayState: paused ? 'paused' : 'running',
              }}
            >
              {[0, 1].map((dup) => (
                <div key={dup} style={{ display: 'inline-flex', alignItems: 'center' }}>
                  {items.map((item) => {
                    const bc = badgeColors(item.kind, item.severity);
                    return (
                      <button
                        key={`${dup}-${item.id}`}
                        type="button"
                        onClick={() => setSelectedItem(item)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '0 13px',
                          height: 32,
                          background: 'transparent',
                          border: 'none',
                          borderRight: `1px solid ${border}`,
                          cursor: 'pointer',
                          color: textPrimary,
                          fontSize: 11.5,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        <ChainGlyph chain={item.chain} />
                        <span
                          style={{
                            fontSize: 9.5,
                            fontWeight: 750,
                            letterSpacing: '0.05em',
                            padding: '1.5px 5px',
                            borderRadius: 4,
                            background: bc.bg,
                            color: bc.color,
                            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                          }}
                        >
                          {item.badge}
                        </span>
                        {item.grade && (
                          <span
                            style={{
                              fontSize: 9.5,
                              fontWeight: 700,
                              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                              color:
                                item.grade === 'S' || item.grade === 'A'
                                  ? isDark
                                    ? '#f49b84'
                                    : '#c95e45'
                                  : textSecondary,
                            }}
                          >
                            [{item.grade}]
                          </span>
                        )}
                        <span style={{ fontWeight: 550, color: textPrimary }}>{item.title}</span>
                        <span
                          style={{
                            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                            fontWeight: 650,
                            fontSize: 11,
                            color: textMuted,
                          }}
                        >
                          {item.metric}
                        </span>
                        {item.deltaText && (
                          <span
                            style={{
                              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                              fontWeight: 700,
                              fontSize: 10.5,
                              color:
                                item.deltaPositive === true
                                  ? '#10b981'
                                  : item.deltaPositive === false
                                    ? '#f43f5e'
                                    : textMuted,
                            }}
                          >
                            {item.deltaText}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </div>

        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: '0 8px',
            height: '100%',
            borderLeft: `1px solid ${border}`,
            background: barBg,
            zIndex: 2,
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            onClick={() =>
              onSelectPrompt(
                'Show top quantitatively graded on-chain prediction markets with risk, chances, and Kelly sizing'
              )
            }
            style={{
              padding: '2px 6px',
              borderRadius: 5,
              border: `1px solid ${border}`,
              background: 'transparent',
              color: textPrimary,
              fontSize: 10,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Bets
          </button>
          <button
            type="button"
            onClick={() =>
              onSelectPrompt(
                'Show live Sui and Stellar perpetual markets, funding rates, and RiskGuard leverage tiers'
              )
            }
            style={{
              padding: '2px 6px',
              borderRadius: 5,
              border: `1px solid ${border}`,
              background: 'transparent',
              color: textPrimary,
              fontSize: 10,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Perps
          </button>
          {onDisable && (
            <button
              type="button"
              onClick={onDisable}
              title="Hide live ticker (re-enable anytime in Settings → Watchers)"
              aria-label="Disable live market ticker"
              style={{
                width: 22,
                height: 22,
                borderRadius: 5,
                border: 'none',
                background: 'transparent',
                color: textMuted,
                cursor: 'pointer',
                fontSize: 13,
                lineHeight: 1,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              ×
            </button>
          )}
        </div>
      </div>
      {renderReaderModal()}
      {watcherFocus && onChangeWatcherFocus && typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Live Wire watcher detail"
            onClick={(e) => {
              if (e.target === e.currentTarget) onChangeWatcherFocus(null);
            }}
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 99990,
              background: isDark ? 'rgba(6, 7, 10, 0.68)' : 'rgba(15, 23, 42, 0.36)',
              backdropFilter: 'blur(18px)',
              WebkitBackdropFilter: 'blur(18px)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 14,
            }}
          >
            <div
              style={{
                width: '100%',
                maxWidth: 420,
                height: 'min(82dvh, 580px)',
                borderRadius: 20,
                background: isDark ? '#121318' : '#ffffff',
                border: `1px solid ${border}`,
                overflow: 'hidden',
                boxShadow: '0 24px 64px rgba(0, 0, 0, 0.45)',
              }}
            >
              <LiveWireWatcherView
                focus={watcherFocus}
                recentAlerts={recentWatcherAlerts}
                marketAlertsEnabled={marketAlertsEnabled}
                onToggleMarketAlerts={onToggleMarketAlerts}
                onSelectFocus={onChangeWatcherFocus}
                onSelectPrompt={(p) => {
                  onChangeWatcherFocus(null);
                  onSelectPrompt(p);
                }}
                onOpenTreasury={(ch) => {
                  onChangeWatcherFocus(null);
                  onOpenTreasury?.(ch);
                }}
                onOpenFullWatchersSettings={() => {
                  onChangeWatcherFocus(null);
                  onOpenFullWatchersSettings?.();
                }}
              />
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
