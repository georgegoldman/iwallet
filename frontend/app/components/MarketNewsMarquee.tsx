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
  marketId?: string | null;
  slug?: string | null;
  question?: string | null;
  category?: string | null;
  yesPriceCents?: number | null;
  noPriceCents?: number | null;
  yesPayoutMultiplier?: number | null;
  noPayoutMultiplier?: number | null;
  liquidityUsd?: number | null;
  volume24hUsd?: number | null;
  riskLevel?: 'LOW' | 'MEDIUM' | 'HIGH' | null;
  aiPrompt: string;
  timestamp: string;
}

export interface PolymarketQuickBetRequest {
  marketRef: string;
  question: string;
  outcome: 'YES' | 'NO';
  amountUsd: number;
}

export interface MarketNewsMarqueeProps {
  enabled: boolean;
  /** 'sidebar' = collapsible right rail on desktop; 'bar' = compact top ticker on mobile */
  layout?: 'sidebar' | 'bar';
  isMobile?: boolean;
  /** Keep DOM mounted when disabled so parent slide/collapse animation plays smoothly. */
  keepMountedWhenDisabled?: boolean;
  onSelectPrompt: (prompt: string) => void;
  onPlacePolymarketBet?: (bet: PolymarketQuickBetRequest) => void;
  onDisable?: () => void;
  watcherFocus?: LiveWireWatcherFocus | null;
  recentWatcherAlerts?: SystemAlertSocketPayload[];
  marketAlertsEnabled?: boolean;
  onToggleMarketAlerts?: (next: boolean) => void;
  onChangeWatcherFocus?: (next: LiveWireWatcherFocus | null) => void;
  onOpenTreasury?: (chain?: 'sui' | 'stellar') => void;
  onOpenFullWatchersSettings?: () => void;
}

type FeedFilter = 'all' | 'headline' | 'prediction';

const BET_CATEGORY_PREFS = ['All', 'Sports', 'Stocks', 'Tech', 'Meme', 'Trending', 'Crypto'] as const;
const QUICK_STAKES_USD = [5, 10, 25, 50] as const;

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return 'Live';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'Now';
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  return `${Math.floor(hr / 24)}d`;
}

function formatCompactUsd(v?: number | null): string {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${Math.round(n / 1_000)}K`;
  return `$${Math.round(n)}`;
}

function ChainGlyph({ chain }: { chain: MarketMarqueeItemClient['chain'] }) {
  if (chain === 'sui') return <SuiLogo size={13} variant="brand" />;
  if (chain === 'stellar') return <StellarLogo size={13} variant="brand" />;
  if (chain === 'polymarket') {
    return (
      <span
        aria-hidden="true"
        style={{
          width: 8,
          height: 8,
          borderRadius: '50%',
          background: '#0071e3',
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
        width: 8,
        height: 8,
        borderRadius: '50%',
        background: 'var(--hig-label-tertiary)',
        display: 'inline-block',
        flexShrink: 0,
      }}
    />
  );
}

/**
 * Live News & Polymarket Betting Wire (Apple HIG):
 * Focused strictly on breaking market news and live Polymarket bets with AI analysis
 * and immediate platform-vault bet placement.
 */
export default function MarketNewsMarquee({
  enabled,
  layout = 'sidebar',
  isMobile = false,
  keepMountedWhenDisabled = false,
  onSelectPrompt,
  onPlacePolymarketBet,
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
  const [betCategory, setBetCategory] = useState<string>('All');
  const [paused, setPaused] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [collapseHovered, setCollapseHovered] = useState(false);
  const [selectedItem, setSelectedItem] = useState<MarketMarqueeItemClient | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const [feePct, setFeePct] = useState<number>(1.0);
  const [betSide, setBetSide] = useState<'YES' | 'NO'>('YES');
  const [betStakeStr, setBetStakeStr] = useState<string>('10');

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
          const newsAndBetsOnly = (json.items as MarketMarqueeItemClient[]).filter(
            (it) => it.kind === 'headline' || it.kind === 'prediction'
          );
          setItems(newsAndBetsOnly);
          setLastUpdatedAt(
            new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
          );
          if (newsAndBetsOnly.length === 0) {
            retryTimer = setTimeout(() => void load(), 10_000);
          }
        }
      } catch {
        if (!cancelled) retryTimer = setTimeout(() => void load(), 8_000);
      }
    };

    void load();
    void fetch(`${getBackendBaseUrl()}/api/markets/predictions/fee-config`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((cfg) => {
        if (!cancelled && cfg?.ok && typeof cfg.feePct === 'number' && Number.isFinite(cfg.feePct)) {
          setFeePct(cfg.feePct);
        }
      })
      .catch(() => {});

    const timer = setInterval(() => void load(), 45_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [enabled]);

  useEffect(() => {
    if (!selectedItem) return;
    setBetSide('YES');
    setBetStakeStr('10');
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedItem(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedItem]);

  const filteredItems = useMemo(() => {
    const byKind = filter === 'all' ? items : items.filter((item) => item.kind === filter);
    if (betCategory === 'All' || filter === 'headline') return byKind;
    return byKind.filter(
      (item) =>
        item.kind === 'prediction' &&
        (item.category || '').toLowerCase() === betCategory.toLowerCase()
    );
  }, [items, filter, betCategory]);

  if (!enabled && !watcherFocus && !keepMountedWhenDisabled) return null;

  const railBg = 'var(--hig-glass-material)';
  const barBg = 'var(--iw-glass-bg-strong)';
  const border = 'var(--hig-separator)';
  const cardHoverBg = 'var(--hig-fill-tertiary)';
  const pillTrackBg = 'var(--hig-fill-tertiary)';
  const pillActiveBg = 'var(--hig-surface)';
  const pillActiveColor = 'var(--hig-label)';
  const pillActiveShadow = 'var(--hig-shadow-sm)';
  const textPrimary = 'var(--hig-label)';
  const textSecondary = 'var(--hig-label-secondary)';
  const textMuted = 'var(--hig-label-tertiary)';

  const badgeStyles = (item: MarketMarqueeItemClient) => {
    if (item.kind === 'prediction') {
      const cat = (item.category || item.badge || 'Bet').trim();
      const lc = cat.toLowerCase();
      if (lc === 'sports') {
        return {
          label: 'Sports',
          bg: isDark ? 'rgba(48, 209, 88, 0.16)' : 'rgba(36, 138, 61, 0.10)',
          color: 'var(--hig-green)',
        };
      }
      if (lc === 'stocks' || lc === 'finance') {
        return {
          label: 'Stocks',
          bg: isDark ? 'rgba(10, 132, 255, 0.16)' : 'rgba(0, 113, 227, 0.10)',
          color: isDark ? '#64d2ff' : '#0071e3',
        };
      }
      if (lc === 'tech') {
        return {
          label: 'Tech',
          bg: isDark ? 'rgba(94, 92, 230, 0.20)' : 'rgba(88, 86, 214, 0.11)',
          color: isDark ? '#a5b4fc' : '#5856d6',
        };
      }
      if (lc === 'meme') {
        return {
          label: 'Meme',
          bg: isDark ? 'rgba(255, 159, 10, 0.18)' : 'rgba(178, 80, 0, 0.10)',
          color: 'var(--hig-orange)',
        };
      }
      if (lc === 'trending' || lc === 'culture') {
        return {
          label: 'Trending',
          bg: isDark ? 'rgba(255, 55, 95, 0.18)' : 'rgba(215, 0, 85, 0.10)',
          color: isDark ? '#ff6482' : '#d70055',
        };
      }
      return {
        label: cat && cat.toLowerCase() !== 'polymarket' ? cat : 'Bet',
        bg: isDark ? 'rgba(48, 176, 199, 0.16)' : 'rgba(0, 113, 227, 0.10)',
        color: isDark ? '#64d2ff' : '#0071e3',
      };
    }
    if (item.severity === 'high') {
      return {
        label: 'Breaking',
        bg: isDark ? 'rgba(255, 159, 10, 0.16)' : 'rgba(178, 80, 0, 0.10)',
        color: 'var(--hig-orange)',
      };
    }
    return {
      label: 'News',
      bg: 'var(--hig-fill-secondary)',
      color: 'var(--hig-label-secondary)',
    };
  };

  const renderReaderModal = () => {
    if (!selectedItem || typeof document === 'undefined') return null;
    const bs = badgeStyles(selectedItem);
    const isBet = selectedItem.kind === 'prediction';

    const yesCents = Math.max(
      1,
      Math.min(99, Math.round(selectedItem.yesPriceCents ?? selectedItem.yesProbabilityPct ?? 50))
    );
    const noCents = Math.max(1, Math.min(99, Math.round(selectedItem.noPriceCents ?? 100 - yesCents)));
    const activeCents = betSide === 'YES' ? yesCents : noCents;
    const activeMult = Number((100 / activeCents).toFixed(2));
    const parsedStake = Math.max(1, Number(betStakeStr) || 10);
    const feeUsd = Number(((parsedStake * feePct) / 100).toFixed(2));
    const netUsd = Number(Math.max(0.5, parsedStake - feeUsd).toFixed(2));
    const estShares = Number((netUsd / (activeCents / 100)).toFixed(2));
    const maxPayoutUsd = Number(estShares.toFixed(2));

    const handleQuickPlaceBet = () => {
      const marketRef = selectedItem.slug || selectedItem.marketId || selectedItem.question || selectedItem.title;
      const question = selectedItem.question || selectedItem.title;
      setSelectedItem(null);
      if (onPlacePolymarketBet) {
        onPlacePolymarketBet({
          marketRef,
          question,
          outcome: betSide,
          amountUsd: parsedStake,
        });
      } else {
        onSelectPrompt(`Place a $${parsedStake} ${betSide} bet on "${question}"`);
      }
    };

    return createPortal(
      <div
        role="dialog"
        aria-modal="true"
        aria-label={isBet ? 'Live bet overview' : 'Market news article'}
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
          fontFamily: 'var(--iw-font-sans)',
        }}
      >
        <div
          aria-hidden="true"
          onClick={() => setSelectedItem(null)}
          style={{
            position: 'absolute',
            inset: 0,
            background: isDark ? 'rgba(0, 0, 0, 0.56)' : 'rgba(0, 0, 0, 0.24)',
            backdropFilter: 'blur(16px) saturate(160%)',
            WebkitBackdropFilter: 'blur(16px) saturate(160%)',
          }}
        />
        <div
          style={{
            position: 'relative',
            zIndex: 1,
            width: '100%',
            maxWidth: 508,
            maxHeight: '90dvh',
            overflowY: 'auto',
            borderRadius: 22,
            background: 'var(--hig-surface)',
            border: `1px solid ${border}`,
            boxShadow: 'var(--hig-shadow-sheet)',
            padding: isMobile ? 18 : 24,
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
            color: textPrimary,
          }}
        >
          {/* Meta row */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <ChainGlyph chain={selectedItem.chain} />
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  padding: '3px 9px',
                  borderRadius: 999,
                  background: bs.bg,
                  color: bs.color,
                }}
              >
                {bs.label}
              </span>
              {selectedItem.grade && (
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    padding: '3px 9px',
                    borderRadius: 999,
                    background: 'var(--hig-fill-secondary)',
                    color: textPrimary,
                  }}
                >
                  Grade {selectedItem.grade}
                </span>
              )}
              <span
                style={{
                  fontSize: 12,
                  color: textMuted,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {formatRelativeTime(selectedItem.timestamp)}
              </span>
            </div>

            <button
              type="button"
              onClick={() => setSelectedItem(null)}
              aria-label="Close"
              style={{
                width: 30,
                height: 30,
                borderRadius: 999,
                border: 'none',
                background: 'var(--hig-fill-tertiary)',
                color: textSecondary,
                cursor: 'pointer',
                fontSize: 17,
                lineHeight: 1,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              ×
            </button>
          </div>

          {/* Headline / Question */}
          <h3
            style={{
              margin: 0,
              fontSize: 18,
              fontWeight: 650,
              lineHeight: 1.35,
              letterSpacing: '-0.02em',
              color: textPrimary,
            }}
          >
            {selectedItem.question || selectedItem.title}
          </h3>

          {/* Live Polymarket Odds Chart */}
          {isBet && (
            <PredictionOddsChart
              tokenIds={[selectedItem.clobTokenId || ''].filter(Boolean)}
              labels={['YES', 'NO']}
              fallbackYesPct={yesCents}
              includeNoComplement={true}
              compact={true}
            />
          )}

          {/* Metric summary strip */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: isBet ? 'repeat(3, minmax(0, 1fr))' : 'repeat(2, minmax(0, 1fr))',
              gap: 10,
              padding: '12px 14px',
              borderRadius: 14,
              background: 'var(--hig-surface-secondary)',
              border: `1px solid ${border}`,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <span style={{ fontSize: 11, color: textMuted }}>
                {isBet ? 'Implied Odds' : 'Source'}
              </span>
              <span style={{ fontSize: 14, fontWeight: 650, color: textPrimary }}>
                {selectedItem.metric}
              </span>
            </div>
            {isBet && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <span style={{ fontSize: 11, color: textMuted }}>24h Volume</span>
                <span style={{ fontSize: 14, fontWeight: 650, color: textPrimary }}>
                  {formatCompactUsd(selectedItem.volume24hUsd)}
                </span>
              </div>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 3 }}>
              <span style={{ fontSize: 11, color: textMuted }}>
                {isBet ? '24h Shift' : 'Sentiment'}
              </span>
              <span
                style={{
                  fontSize: 14,
                  fontWeight: 650,
                  color:
                    selectedItem.deltaPositive === true
                      ? 'var(--hig-green)'
                      : selectedItem.deltaPositive === false
                        ? 'var(--hig-red)'
                        : textPrimary,
                }}
              >
                {selectedItem.deltaText || 'Live'}
              </span>
            </div>
          </div>

          {/* Direct Polymarket Bet Ticket (pay straight from iWallet vault with fee transparency) */}
          {isBet ? (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
                padding: 14,
                borderRadius: 16,
                background: 'var(--hig-surface-secondary)',
                border: `1px solid ${border}`,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 12.5, fontWeight: 600, color: textPrimary }}>
                  Quick Bet
                </span>
                <span style={{ fontSize: 11.5, color: textMuted }}>
                  Powered by Polymarket
                </span>
              </div>

              {/* YES / NO Apple Segmented Picker */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: 6,
                  padding: 3,
                  borderRadius: 12,
                  background: pillTrackBg,
                }}
              >
                {(['YES', 'NO'] as const).map((side) => {
                  const active = betSide === side;
                  const cents = side === 'YES' ? yesCents : noCents;
                  const mult = Number((100 / cents).toFixed(2));
                  return (
                    <button
                      key={side}
                      type="button"
                      onClick={() => setBetSide(side)}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 9,
                        border: 'none',
                        cursor: 'pointer',
                        background: active ? pillActiveBg : 'transparent',
                        color: active
                          ? side === 'YES'
                            ? 'var(--hig-green)'
                            : 'var(--hig-red)'
                          : textSecondary,
                        boxShadow: active ? pillActiveShadow : 'none',
                        fontSize: 12.5,
                        fontWeight: 650,
                        fontVariantNumeric: 'tabular-nums',
                        transition: 'all 140ms var(--hig-ease)',
                      }}
                    >
                      {side} · {cents}¢ ({mult}x)
                    </button>
                  );
                })}
              </div>

              {/* Stake amount selector */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                {QUICK_STAKES_USD.map((amt) => {
                  const active = Number(betStakeStr) === amt;
                  return (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => setBetStakeStr(String(amt))}
                      style={{
                        padding: '6px 11px',
                        borderRadius: 999,
                        border: `1px solid ${active ? 'var(--hig-tint)' : border}`,
                        background: active ? 'var(--hig-tint)' : 'var(--hig-surface)',
                        color: active ? 'var(--hig-tint-fg)' : textPrimary,
                        fontSize: 12,
                        fontWeight: 600,
                        fontVariantNumeric: 'tabular-nums',
                        cursor: 'pointer',
                      }}
                    >
                      ${amt}
                    </button>
                  );
                })}
                <div
                  style={{
                    flex: '1 1 88px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '5px 10px',
                    borderRadius: 10,
                    background: 'var(--hig-surface)',
                    border: `1px solid ${border}`,
                  }}
                >
                  <span style={{ fontSize: 12.5, color: textMuted }}>$</span>
                  <input
                    type="number"
                    min={1}
                    max={100000}
                    step="1"
                    value={betStakeStr}
                    onChange={(e) => setBetStakeStr(e.target.value)}
                    aria-label="Stake amount in USD"
                    style={{
                      width: '100%',
                      border: 'none',
                      outline: 'none',
                      background: 'transparent',
                      color: textPrimary,
                      fontSize: 13,
                      fontWeight: 600,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  />
                </div>
              </div>

              {/* Transparent fee cut & payout summary */}
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                  paddingTop: 6,
                  borderTop: `1px solid ${border}`,
                  fontSize: 12,
                  color: textSecondary,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>iWallet Platform Fee ({feePct}%)</span>
                  <span style={{ color: textPrimary, fontWeight: 550 }}>${feeUsd.toFixed(2)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>Net Stake</span>
                  <span style={{ color: textPrimary, fontWeight: 600 }}>${netUsd.toFixed(2)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>
                    Est. Max Payout ({estShares.toFixed(1)} shares · {activeMult}x)
                  </span>
                  <span style={{ color: 'var(--hig-green)', fontWeight: 650 }}>
                    ${maxPayoutUsd.toFixed(2)}
                  </span>
                </div>
              </div>
            </div>
          ) : (
            <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.55, color: textSecondary }}>
              Ask iWallet AI to evaluate this story’s impact and surface related live bets
              with live odds, risk grading, and context-matched charts.
            </p>
          )}

          {/* Actions */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {isBet ? (
              <>
                <button
                  type="button"
                  onClick={handleQuickPlaceBet}
                  style={{
                    flex: '1 1 190px',
                    padding: '11px 16px',
                    borderRadius: 12,
                    border: 'none',
                    background: 'var(--hig-tint)',
                    color: 'var(--hig-tint-fg)',
                    fontSize: 13.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                    boxShadow: 'var(--hig-tint-shadow)',
                  }}
                >
                  Place ${parsedStake} {betSide} Bet
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const prompt = selectedItem.aiPrompt;
                    setSelectedItem(null);
                    onSelectPrompt(prompt);
                  }}
                  style={{
                    padding: '11px 14px',
                    borderRadius: 12,
                    border: `1px solid ${border}`,
                    background: 'var(--hig-surface-secondary)',
                    color: textPrimary,
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Analyze with AI
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const prompt = selectedItem.aiPrompt;
                    setSelectedItem(null);
                    onSelectPrompt(prompt);
                  }}
                  style={{
                    flex: '1 1 190px',
                    padding: '11px 16px',
                    borderRadius: 12,
                    border: 'none',
                    background: 'var(--hig-tint)',
                    color: 'var(--hig-tint-fg)',
                    fontSize: 13.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                    boxShadow: 'var(--hig-tint-shadow)',
                  }}
                >
                  Analyze Impact with AI
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const q = selectedItem.title;
                    setSelectedItem(null);
                    onSelectPrompt(
                      `Show active live bets related to this news headline: "${q}"`
                    );
                  }}
                  style={{
                    padding: '11px 14px',
                    borderRadius: 12,
                    border: `1px solid ${border}`,
                    background: 'var(--hig-surface-secondary)',
                    color: textPrimary,
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Related Bets
                </button>
              </>
            )}

            {selectedItem.url && (
              <a
                href={selectedItem.url}
                target="_blank"
                rel="noreferrer"
                style={{
                  padding: '11px 13px',
                  borderRadius: 12,
                  border: `1px solid ${border}`,
                  background: 'transparent',
                  color: textSecondary,
                  fontSize: 12.5,
                  fontWeight: 600,
                  textDecoration: 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                }}
              >
                {isBet ? 'Polymarket ↗' : 'Source ↗'}
              </a>
            )}
          </div>
        </div>
      </div>,
      document.body
    );
  };

  // =========================================================================
  // DESKTOP: Apple HIG Live News & Polymarket Bets Rail
  // =========================================================================
  if (layout === 'sidebar') {
    const filterTabs: Array<{ id: FeedFilter; label: string }> = [
      { id: 'all', label: 'All' },
      { id: 'headline', label: 'News' },
      { id: 'prediction', label: 'Bets' },
    ];

    return (
      <>
        <aside
          aria-label="Live market news and bets feed"
          style={{
            width: watcherFocus ? 316 : 284,
            minWidth: watcherFocus ? 316 : 284,
            height: '100%',
            background: railBg,
            backdropFilter: 'blur(28px) saturate(180%)',
            WebkitBackdropFilter: 'blur(28px) saturate(180%)',
            border: `1px solid ${border}`,
            borderRadius: 20,
            boxShadow: 'var(--hig-shadow-md)',
            display: 'flex',
            flexDirection: 'column',
            flexShrink: 0,
            position: 'relative',
            zIndex: 2,
            overflow: 'hidden',
            boxSizing: 'border-box',
            fontFamily: 'var(--iw-font-sans)',
            transition: 'width 180ms var(--hig-ease), min-width 180ms var(--hig-ease)',
          }}
        >
          <style>{`
            @keyframes iw-live-pulse {
              0%, 100% { opacity: 1; transform: scale(1); }
              50% { opacity: 0.4; transform: scale(0.92); }
            }
            .iw-live-rail-scroll::-webkit-scrollbar { width: 4px; }
            .iw-live-rail-scroll::-webkit-scrollbar-track { background: transparent; }
            .iw-live-rail-scroll::-webkit-scrollbar-thumb {
              background: var(--hig-fill-secondary);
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
              {/* Sticky Apple HIG Header */}
              <div
                style={{
                  padding: '14px 14px 12px',
                  borderBottom: `1px solid ${border}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 11,
                  flexShrink: 0,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    minWidth: 0,
                  }}
                >
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                    <span
                      aria-hidden="true"
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: '50%',
                        background: 'var(--hig-green)',
                        boxShadow: '0 0 0 3px var(--hig-green-soft)',
                        animation: 'iw-live-pulse 2.2s ease-in-out infinite',
                        flexShrink: 0,
                      }}
                    />
                    <span
                      style={{
                        fontSize: 13.5,
                        fontWeight: 650,
                        letterSpacing: '-0.015em',
                        color: textPrimary,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      Live Wire
                    </span>
                    {lastUpdatedAt && (
                      <span
                        style={{
                          fontSize: 11,
                          color: textMuted,
                          fontVariantNumeric: 'tabular-nums',
                          whiteSpace: 'nowrap',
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
                          'Show top quantitatively graded live bets across Sports, Stocks, Tech, Meme, and Trending with implied odds, risk grades, and Kelly sizing'
                        )
                      }
                      style={{
                        padding: '4px 10px',
                        borderRadius: 999,
                        border: `1px solid ${border}`,
                        background: 'var(--hig-surface-secondary)',
                        color: textPrimary,
                        fontSize: 11.5,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      Explore Bets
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
                          width: 28,
                          height: 28,
                          borderRadius: 8,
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
                          strokeWidth="1.9"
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

                {/* Apple HIG 3-Segment Control: All | News | Bets */}
                <div
                  role="tablist"
                  aria-label="Filter live news and bets"
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                    gap: 3,
                    padding: 3,
                    borderRadius: 10,
                    background: pillTrackBg,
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
                        onClick={() => {
                          setFilter(tab.id);
                          if (tab.id === 'headline') setBetCategory('All');
                        }}
                        style={{
                          padding: '5px 0',
                          borderRadius: 7.5,
                          border: 'none',
                          fontSize: 12,
                          fontWeight: 600,
                          cursor: 'pointer',
                          background: active ? pillActiveBg : 'transparent',
                          color: active ? pillActiveColor : textSecondary,
                          boxShadow: active ? pillActiveShadow : 'none',
                          transition: 'all 150ms var(--hig-ease)',
                        }}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>

                {/* Preferred Bet Category Chips: Sports, Stocks, Tech, Meme, Trending, Crypto */}
                {filter !== 'headline' && (
                  <div
                    role="group"
                    aria-label="Filter bets by category"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 5,
                      overflowX: 'auto',
                      paddingBottom: 2,
                      scrollbarWidth: 'none',
                    }}
                  >
                    {BET_CATEGORY_PREFS.map((cat) => {
                      const active = betCategory === cat;
                      return (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => {
                            setBetCategory(cat);
                            if (cat !== 'All' && filter !== 'prediction') setFilter('prediction');
                          }}
                          style={{
                            padding: '3.5px 9px',
                            borderRadius: 999,
                            border: `1px solid ${active ? 'var(--hig-tint)' : border}`,
                            background: active ? 'var(--hig-tint)' : 'var(--hig-surface-secondary)',
                            color: active ? 'var(--hig-tint-fg)' : textSecondary,
                            fontSize: 11,
                            fontWeight: 600,
                            whiteSpace: 'nowrap',
                            flexShrink: 0,
                            cursor: 'pointer',
                            transition: 'all 130ms var(--hig-ease)',
                          }}
                        >
                          {cat}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Vertical Live Stream */}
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
                  <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 16 }}>
                    {[0, 1, 2, 3, 4].map((i) => (
                      <div
                        key={i}
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 8,
                          paddingBottom: 14,
                          borderBottom: `1px solid ${border}`,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                          <div className="iw-shimmer" style={{ width: 68, height: 12, borderRadius: 6 }} />
                          <div className="iw-shimmer" style={{ width: 32, height: 12, borderRadius: 6 }} />
                        </div>
                        <div className="iw-shimmer" style={{ width: '92%', height: 13, borderRadius: 6 }} />
                        <div className="iw-shimmer" style={{ width: '65%', height: 13, borderRadius: 6 }} />
                      </div>
                    ))}
                  </div>
                ) : filteredItems.length === 0 ? (
                  <div style={{ padding: 24, fontSize: 13, color: textMuted, textAlign: 'center' }}>
                    No updates in this filter yet.
                  </div>
                ) : (
                  filteredItems.map((item) => {
                    const bs = badgeStyles(item);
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
                          padding: '13px 15px',
                          border: 'none',
                          borderBottom: `1px solid ${border}`,
                          background: isHovered ? cardHoverBg : 'transparent',
                          cursor: 'pointer',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 7,
                          transition: 'background-color 140ms var(--hig-ease)',
                        }}
                      >
                        {/* Meta row */}
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 6,
                          }}
                        >
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                            <ChainGlyph chain={item.chain} />
                            <span
                              style={{
                                fontSize: 10.5,
                                fontWeight: 600,
                                padding: '2px 7px',
                                borderRadius: 999,
                                background: bs.bg,
                                color: bs.color,
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {bs.label}
                            </span>
                            {item.grade && (
                              <span
                                style={{
                                  fontSize: 10.5,
                                  fontWeight: 650,
                                  color:
                                    item.grade === 'S' || item.grade === 'A'
                                      ? 'var(--hig-green)'
                                      : textSecondary,
                                }}
                              >
                                {item.grade}
                              </span>
                            )}
                          </div>

                          <span
                            style={{
                              fontSize: 11,
                              color: textMuted,
                              fontVariantNumeric: 'tabular-nums',
                              flexShrink: 0,
                            }}
                          >
                            {formatRelativeTime(item.timestamp)}
                          </span>
                        </div>

                        {/* Title */}
                        <div
                          style={{
                            fontSize: 13,
                            fontWeight: 560,
                            lineHeight: 1.38,
                            letterSpacing: '-0.01em',
                            color: textPrimary,
                            display: '-webkit-box',
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: 'vertical',
                            overflow: 'hidden',
                          }}
                        >
                          {item.title}
                        </div>

                        {/* Bottom metric + delta */}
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
                              gap: 7,
                              fontSize: 12,
                              fontVariantNumeric: 'tabular-nums',
                              minWidth: 0,
                            }}
                          >
                            <span
                              style={{
                                fontWeight: 600,
                                color: textSecondary,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {item.metric}
                            </span>
                            {item.deltaText && (
                              <span
                                style={{
                                  fontWeight: 650,
                                  fontSize: 11.5,
                                  color:
                                    item.deltaPositive === true
                                      ? 'var(--hig-green)'
                                      : item.deltaPositive === false
                                        ? 'var(--hig-red)'
                                        : textMuted,
                                  flexShrink: 0,
                                }}
                              >
                                {item.deltaText}
                              </span>
                            )}
                          </div>

                          <span
                            style={{
                              fontSize: 11.5,
                              fontWeight: 560,
                              color: isHovered ? textPrimary : textMuted,
                              opacity: isHovered ? 1 : 0.72,
                              transition: 'opacity 140ms ease',
                              flexShrink: 0,
                            }}
                          >
                            {item.kind === 'prediction' ? 'Bet →' : 'Read →'}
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
  // MOBILE: Compact Apple HIG Top News & Polymarket Bets Ticker
  // =========================================================================
  return (
    <>
      <div
        role="region"
        aria-label="Live market news and bets ticker"
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        style={{
          width: '100%',
          height: 34,
          background: barBg,
          border: `1px solid ${border}`,
          borderRadius: 12,
          backdropFilter: 'blur(14px)',
          WebkitBackdropFilter: 'blur(14px)',
          display: 'flex',
          alignItems: 'center',
          overflow: 'hidden',
          position: 'relative',
          zIndex: 35,
          flexShrink: 0,
          fontFamily: 'var(--iw-font-sans)',
        }}
      >
        <style>{`
          @keyframes iw-tv-marquee {
            0% { transform: translate3d(0, 0, 0); }
            100% { transform: translate3d(-50%, 0, 0); }
          }
          @keyframes iw-live-pulse {
            0%, 100% { opacity: 1; }
            50% { opacity: 0.4; }
          }
        `}</style>

        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '0 10px',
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
              background: 'var(--hig-green)',
              animation: 'iw-live-pulse 2s ease-in-out infinite',
            }}
          />
          <span style={{ fontSize: 11, fontWeight: 650, color: textPrimary }}>Live</span>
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
                    const bs = badgeStyles(item);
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
                          height: 34,
                          background: 'transparent',
                          border: 'none',
                          borderRight: `1px solid ${border}`,
                          cursor: 'pointer',
                          color: textPrimary,
                          fontSize: 12,
                          whiteSpace: 'nowrap',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        <ChainGlyph chain={item.chain} />
                        <span
                          style={{
                            fontSize: 10,
                            fontWeight: 600,
                            padding: '1.5px 6px',
                            borderRadius: 999,
                            background: bs.bg,
                            color: bs.color,
                          }}
                        >
                          {bs.label}
                        </span>
                        <span style={{ fontWeight: 550, color: textPrimary }}>{item.title}</span>
                        <span style={{ fontWeight: 600, fontSize: 11.5, color: textSecondary }}>
                          {item.metric}
                        </span>
                        {item.deltaText && (
                          <span
                            style={{
                              fontWeight: 650,
                              fontSize: 11,
                              color:
                                item.deltaPositive === true
                                  ? 'var(--hig-green)'
                                  : item.deltaPositive === false
                                    ? 'var(--hig-red)'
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
                'Show top quantitatively graded live bets across Sports, Stocks, Tech, Meme, and Trending with implied odds, risk grades, and Kelly sizing'
              )
            }
            style={{
              padding: '3px 8px',
              borderRadius: 999,
              border: `1px solid ${border}`,
              background: 'var(--hig-surface-secondary)',
              color: textPrimary,
              fontSize: 10.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Bets
          </button>
          {onDisable && (
            <button
              type="button"
              onClick={onDisable}
              title="Hide live ticker"
              aria-label="Hide live ticker"
              style={{
                width: 22,
                height: 22,
                borderRadius: 999,
                border: 'none',
                background: 'transparent',
                color: textMuted,
                cursor: 'pointer',
                fontSize: 14,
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
      {watcherFocus &&
        onChangeWatcherFocus &&
        typeof document !== 'undefined' &&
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
              background: isDark ? 'rgba(0, 0, 0, 0.60)' : 'rgba(0, 0, 0, 0.28)',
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
                background: 'var(--hig-surface)',
                border: `1px solid ${border}`,
                overflow: 'hidden',
                boxShadow: 'var(--hig-shadow-sheet)',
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
