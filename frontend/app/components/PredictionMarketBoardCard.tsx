'use client';

import React, { useCallback, useMemo, useState } from 'react';
import { useStudioTheme } from '../providers';
import { getBackendBaseUrl } from '../lib/googleAuth';
import {
  blockNonDecimalKeyDown,
  DECIMAL_AMOUNT_INPUT_PROPS,
  sanitizeDecimalAmountInput,
} from '../lib/numericInput';
import { estimateTieredPlatformFee } from '../utils/constants';
import type { A2UIActionDescriptor } from '../lib/a2ui';
import PredictionOddsChart, { type OddsHistoryPayloadClient } from './PredictionOddsChart';

export interface GradedOutcomeClient {
  label: string;
  probabilityPct: number;
  priceCents: number;
  noPriceCents: number;
  payoutMultiplier: number;
  noPayoutMultiplier: number;
  change24hPct: number | null;
  volumeUsd: number;
  marketId: string;
  clobTokenId?: string | null;
  noClobTokenId?: string | null;
}

export interface GradedPredictionMarketClient {
  id: string;
  slug: string;
  venue: 'polymarket' | 'sui';
  chainLabel: string;
  question: string;
  category: string;
  tags: string[];
  imageUrl?: string | null;
  url: string;
  yesProbabilityPct: number;
  noProbabilityPct: number;
  yesPriceCents: number;
  noPriceCents: number;
  change24hPct: number | null;
  volume24hUsd: number;
  totalVolumeUsd: number;
  liquidityUsd: number;
  spreadBps: number | null;
  endDate: string | null;
  timeLeftLabel: string;
  resolutionSource?: string | null;
  isMultiOutcome?: boolean;
  clobTokenId?: string | null;
  noClobTokenId?: string | null;
  outcomes: GradedOutcomeClient[];
  grading: {
    grade: 'S' | 'A' | 'B' | 'C' | 'D';
    overallScore: number;
    riskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
    riskFlags: string[];
    factors: {
      liquidityDepth: number;
      momentumVelocity: number;
      asymmetricPayoff: number;
      timeUrgency: number;
      spreadEfficiency: number;
      clarityAndRisk: number;
    };
    kelly: {
      yesPayoutMultiplier: number;
      noPayoutMultiplier: number;
      breakevenYesPct: number;
      breakevenNoPct: number;
      suggestedHalfKellyPct: number;
      recommendedMaxStakePct: number;
    };
    aiAnalysis: {
      headlineVerdict: string;
      chancesSummary: string;
      bullCase: string;
      bearCase: string;
      executionChains: Array<'sui' | 'stellar' | 'polygon'>;
    };
  };
}

export interface PredictionMarketBoardData {
  kind?: string;
  title?: string;
  subtitle?: string;
  search?: string;
  category?: string;
  sortBy?: string;
  topCategories?: string[];
  markets: GradedPredictionMarketClient[];
  featuredMarketId?: string;
  initialOddsHistory?: OddsHistoryPayloadClient | null;
  relatedNewsHeadlines?: Array<{ title: string; source: string; url: string; impact: string }>;
  asOf?: string;
}

function formatCompactUsd(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return '$0';
  if (v >= 1_000_000_000) return `$${(v / 1_000_000_000).toFixed(2)}B`;
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `$${Math.round(v / 1_000)}K`;
  return `$${Math.round(v)}`;
}

function gradePalette(grade: string, isDark: boolean) {
  if (grade === 'S') {
    return {
      bg: isDark ? 'var(--hig-tint-soft)' : 'var(--hig-tint-soft)',
      border: isDark ? 'var(--hig-tint-border)' : 'var(--hig-tint-soft)',
      color: isDark ? 'var(--hig-tint)' : 'var(--hig-tint)',
    };
  }
  if (grade === 'A') {
    return {
      bg: isDark ? 'rgba(255, 255, 255, 0.08)' : '#f3f1eb',
      border: isDark ? 'rgba(255, 255, 255, 0.18)' : '#d9d5ca',
      color: isDark ? '#f4f4f5' : '#111827',
    };
  }
  if (grade === 'B') {
    return {
      bg: isDark ? 'rgba(129, 140, 248, 0.14)' : '#eef2ff',
      border: isDark ? 'rgba(129, 140, 248, 0.32)' : '#c7d2fe',
      color: isDark ? '#a5b4fc' : '#4338ca',
    };
  }
  if (grade === 'C') {
    return {
      bg: isDark ? 'rgba(245, 158, 11, 0.14)' : '#fffbeb',
      border: isDark ? 'rgba(245, 158, 11, 0.32)' : '#fde68a',
      color: isDark ? '#fbbf24' : '#b45309',
    };
  }
  return {
    bg: isDark ? 'rgba(244, 63, 94, 0.14)' : '#fff1f2',
    border: isDark ? 'rgba(244, 63, 94, 0.32)' : '#fecdd3',
    color: isDark ? '#fb7185' : '#be123c',
  };
}

const CATEGORIES = ['All', 'Crypto', 'Finance', 'Politics', 'Sports', 'Tech', 'Culture'] as const;
const SORT_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'grade', label: 'Top Graded' },
  { id: 'volume24h', label: '24h Vol' },
  { id: 'momentum', label: 'Momentum' },
  { id: 'ending_soon', label: 'Ending Soon' },
];

export default function PredictionMarketBoardCard({
  board,
  isMobile = false,
  onDispatchAction,
}: {
  board: PredictionMarketBoardData;
  isMobile?: boolean;
  onDispatchAction: (action: A2UIActionDescriptor) => void;
}) {
  const { theme } = useStudioTheme();
  const isDark = theme.isDark;

  const [markets, setMarkets] = useState<GradedPredictionMarketClient[]>(() =>
    Array.isArray(board.markets) ? board.markets : []
  );
  const [searchText, setSearchText] = useState<string>(board.search || '');
  const [activeCategory, setActiveCategory] = useState<string>(
    board.category && board.category !== 'all' ? board.category : 'All'
  );
  const [sortBy, setSortBy] = useState<string>(board.sortBy || 'grade');
  const [loading, setLoading] = useState(false);

  const [expandedId, setExpandedId] = useState<string | null>(
    () => board.featuredMarketId || (board.markets?.length === 1 ? board.markets[0]!.id : null)
  );
  const [selectedSide, setSelectedSide] = useState<'YES' | 'NO'>('YES');
  const [selectedChain, setSelectedChain] = useState<'sui' | 'polygon'>('sui');
  const [stakeUsd, setStakeUsd] = useState<string>('25');

  const queryLiveMarkets = useCallback(
    async (opts: { q?: string; cat?: string; sort?: string }) => {
      setLoading(true);
      try {
        const params = new URLSearchParams();
        if (opts.q?.trim()) params.set('q', opts.q.trim());
        if (opts.cat && opts.cat !== 'All') params.set('category', opts.cat);
        if (opts.sort) params.set('sortBy', opts.sort);
        params.set('limit', '8');
        const res = await fetch(`${getBackendBaseUrl()}/api/markets/predictions?${params.toString()}`, {
          cache: 'no-store',
        });
        if (!res.ok) return;
        const json = await res.json();
        if (json?.ok && Array.isArray(json.markets)) {
          setMarkets(json.markets);
        }
      } catch {
        // retain current rows cleanly
      } finally {
        setLoading(false);
      }
    },
    []
  );

  const border = isDark ? 'rgba(255, 255, 255, 0.09)' : '#e5e7eb';
  const surfaceBg = isDark ? '#111114' : '#ffffff';
  const subSurface = isDark ? '#17171c' : '#f8f9fb';
  const mutedText = isDark ? '#94a3b8' : '#64748b';
  const primaryText = isDark ? '#f4f4f5' : '#0f172a';

  const stakeNum = useMemo(() => {
    const n = Number(stakeUsd);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }, [stakeUsd]);

  return (
    <div
      style={{
        background: surfaceBg,
        border: `1px solid ${border}`,
        borderRadius: 16,
        padding: isMobile ? 14 : 18,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        width: '100%',
      }}
    >
      {/* Header */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: 'var(--hig-tint)',
                boxShadow: '0 0 8px rgba(16, 185, 129, 0.65)',
              }}
            />
            <span style={{ fontSize: 14.5, fontWeight: 650, color: primaryText, letterSpacing: '-0.01em' }}>
              {board.title || 'Intelligent On-Chain Prediction Markets'}
            </span>
          </div>
          <div style={{ fontSize: 11.5, color: mutedText, marginTop: 2 }}>
            {board.subtitle || 'Live markets graded by liquidity, momentum, payout asymmetry, urgency & risk'}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {SORT_OPTIONS.map((opt) => {
            const active = sortBy === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setSortBy(opt.id);
                  void queryLiveMarkets({ q: searchText, cat: activeCategory, sort: opt.id });
                }}
                style={{
                  padding: '4px 8px',
                  borderRadius: 7,
                  border: `1px solid ${active ? (isDark ? '#3f3f46' : '#cbd5e1') : 'transparent'}`,
                  background: active ? subSurface : 'transparent',
                  color: active ? primaryText : mutedText,
                  fontSize: 11,
                  fontWeight: active ? 600 : 500,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Live Search + Minimal Category Strip */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void queryLiveMarkets({ q: searchText, cat: activeCategory, sort: sortBy });
          }}
          style={{ display: 'flex', gap: 6 }}
        >
          <input
            type="text"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="Search millions of on-chain bets (e.g. Bitcoin, Fed, Elon, NBA, SUI, AI)…"
            style={{
              flex: 1,
              minWidth: 0,
              padding: '7px 11px',
              borderRadius: 9,
              border: `1px solid ${border}`,
              background: subSurface,
              color: primaryText,
              fontSize: 12,
              outline: 'none',
            }}
          />
          <button
            type="submit"
            disabled={loading}
            style={{
              padding: '7px 12px',
              borderRadius: 9,
              border: `1px solid ${border}`,
              background: isDark ? '#27272f' : '#111827',
              color: '#ffffff',
              fontSize: 11.5,
              fontWeight: 600,
              cursor: loading ? 'wait' : 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            {loading ? 'Scanning…' : 'Scan'}
          </button>
        </form>

        <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
          {CATEGORIES.map((cat) => {
            const active = activeCategory.toLowerCase() === cat.toLowerCase();
            return (
              <button
                key={cat}
                type="button"
                onClick={() => {
                  setActiveCategory(cat);
                  void queryLiveMarkets({ q: searchText, cat, sort: sortBy });
                }}
                style={{
                  padding: '3px 9px',
                  borderRadius: 999,
                  border: `1px solid ${active ? (isDark ? 'rgba(255,255,255,0.28)' : '#0f172a') : border}`,
                  background: active ? (isDark ? '#24242c' : '#0f172a') : 'transparent',
                  color: active ? '#ffffff' : mutedText,
                  fontSize: 11,
                  fontWeight: active ? 600 : 500,
                  cursor: 'pointer',
                }}
              >
                {cat}
              </button>
            );
          })}
        </div>
      </div>

      {/* Market Rows */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {loading && markets.length === 0 ? (
          [0, 1, 2].map((i) => (
            <div
              key={i}
              className="iw-shimmer"
              style={{ height: 64, borderRadius: 12, border: `1px solid ${border}` }}
            />
          ))
        ) : markets.length === 0 ? (
          <div style={{ fontSize: 12, color: mutedText, padding: '14px 4px', textAlign: 'center' }}>
            No active on-chain markets matched that filter. Try another keyword or switch to All.
          </div>
        ) : (
          markets.map((m) => {
            const isExpanded = expandedId === m.id;
            const gp = gradePalette(m.grading.grade, isDark);
            const activePriceCents = selectedSide === 'YES' ? m.yesPriceCents : m.noPriceCents;
            const activeMult =
              selectedSide === 'YES'
                ? m.grading.kelly.yesPayoutMultiplier
                : m.grading.kelly.noPayoutMultiplier;
            const estPayoutUsd = stakeNum * activeMult;
            const estProfitUsd = Math.max(0, estPayoutUsd - stakeNum);

            const factorBars = [
              { label: 'Liquidity', score: m.grading.factors.liquidityDepth },
              { label: 'Momentum', score: m.grading.factors.momentumVelocity },
              { label: 'Asymmetry', score: m.grading.factors.asymmetricPayoff },
              { label: 'Urgency', score: m.grading.factors.timeUrgency },
              { label: 'Spread', score: m.grading.factors.spreadEfficiency },
              { label: 'Risk Clarity', score: m.grading.factors.clarityAndRisk },
            ];

            return (
              <div
                key={m.id}
                style={{
                  borderRadius: 12,
                  border: `1px solid ${isExpanded ? (isDark ? 'rgba(56,189,248,0.4)' : '#94a3b8') : border}`,
                  background: subSurface,
                  overflow: 'hidden',
                  transition: 'border-color 0.14s ease',
                }}
              >
                {/* Compact Row */}
                <div
                  style={{
                    padding: '11px 12px',
                    display: 'flex',
                    flexDirection: isMobile ? 'column' : 'row',
                    justifyContent: 'space-between',
                    alignItems: isMobile ? 'stretch' : 'center',
                    gap: 10,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setExpandedId(isExpanded ? null : m.id)}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      textAlign: 'left',
                      background: 'transparent',
                      border: 'none',
                      padding: 0,
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span
                        style={{
                          fontSize: 10.5,
                          fontWeight: 700,
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                          padding: '1px 6px',
                          borderRadius: 5,
                          background: gp.bg,
                          border: `1px solid ${gp.border}`,
                          color: gp.color,
                        }}
                      >
                        Grade {m.grading.grade} · {m.grading.overallScore}
                      </span>
                      <span
                        style={{
                          fontSize: 10,
                          fontWeight: 600,
                          padding: '1px 6px',
                          borderRadius: 999,
                          background:
                            m.grading.riskLevel === 'LOW'
                              ? isDark
                                ? 'var(--hig-green-soft)'
                                : '#ecfdf5'
                              : m.grading.riskLevel === 'MEDIUM'
                                ? isDark
                                  ? 'rgba(245,158,11,0.12)'
                                  : '#fffbeb'
                                : isDark
                                  ? 'rgba(244,63,94,0.12)'
                                  : '#fff1f2',
                          color:
                            m.grading.riskLevel === 'LOW'
                              ? isDark
                                ? '#34d399'
                                : '#047857'
                              : m.grading.riskLevel === 'MEDIUM'
                                ? isDark
                                  ? '#fbbf24'
                                  : '#b45309'
                                : isDark
                                  ? '#fb7185'
                                  : '#be123c',
                        }}
                      >
                        {m.grading.riskLevel} RISK
                      </span>
                      <span style={{ fontSize: 10.5, color: mutedText }}>
                        {m.category} · {m.venue === 'sui' ? 'Sui Native' : 'Polymarket'} · {m.timeLeftLabel}
                      </span>
                    </div>

                    <div
                      style={{
                        fontSize: 13,
                        fontWeight: 600,
                        color: primaryText,
                        lineHeight: 1.35,
                      }}
                    >
                      {m.question}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 11, color: mutedText }}>
                      <span style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', color: primaryText, fontWeight: 600 }}>
                        {m.yesProbabilityPct.toFixed(0)}% chance
                      </span>
                      {m.change24hPct !== null && Math.abs(m.change24hPct) >= 0.5 && (
                        <span
                          style={{
                            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                            color: m.change24hPct >= 0 ? '#10b981' : '#f43f5e',
                            fontWeight: 600,
                          }}
                        >
                          {m.change24hPct >= 0 ? '▲' : '▼'} {Math.abs(m.change24hPct).toFixed(1)}%
                        </span>
                      )}
                      <span>24h {formatCompactUsd(m.volume24hUsd)}</span>
                      <span>Liq {formatCompactUsd(m.liquidityUsd)}</span>
                      <span>Half-Kelly ≤{m.grading.kelly.suggestedHalfKellyPct}%</span>
                    </div>
                  </button>

                  {/* Polymarket-clean Buy Yes / Buy No quick pills */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedSide('YES');
                        setExpandedId(m.id);
                      }}
                      style={{
                        padding: '6px 10px',
                        borderRadius: 8,
                        border: `1px solid ${isDark ? 'rgba(16, 185, 129, 0.35)' : '#a7f3d0'}`,
                        background: isDark ? 'var(--hig-green-soft)' : '#ecfdf5',
                        color: isDark ? '#34d399' : '#047857',
                        fontSize: 11.5,
                        fontWeight: 650,
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                        cursor: 'pointer',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      Yes {m.yesPriceCents}¢
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedSide('NO');
                        setExpandedId(m.id);
                      }}
                      style={{
                        padding: '6px 10px',
                        borderRadius: 8,
                        border: `1px solid ${isDark ? 'rgba(244, 63, 94, 0.35)' : '#fecdd3'}`,
                        background: isDark ? 'rgba(244, 63, 94, 0.12)' : '#fff1f2',
                        color: isDark ? '#fb7185' : '#be123c',
                        fontSize: 11.5,
                        fontWeight: 650,
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                        cursor: 'pointer',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      No {m.noPriceCents}¢
                    </button>
                  </div>
                </div>

                {/* Expanded Intelligence + Live Odds Chart + Multi-Chain Bet Drawer */}
                {isExpanded && (
                  <div
                    style={{
                      padding: '12px 13px',
                      borderTop: `1px solid ${border}`,
                      background: isDark ? '#0e0e11' : '#ffffff',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 11,
                    }}
                  >
                    {/* Live Polymarket-Style Probability Trajectory Chart */}
                    <PredictionOddsChart
                      tokenIds={
                        m.isMultiOutcome && m.outcomes.length > 1
                          ? m.outcomes
                              .slice(0, 3)
                              .map((o) => o.clobTokenId || '')
                              .filter(Boolean)
                          : [m.clobTokenId || ''].filter(Boolean)
                      }
                      labels={
                        m.isMultiOutcome && m.outcomes.length > 1
                          ? m.outcomes.slice(0, 3).map((o) => o.label)
                          : ['YES', 'NO']
                      }
                      fallbackYesPct={m.yesProbabilityPct}
                      fallbackChange24hPct={m.change24hPct}
                      includeNoComplement={!(m.isMultiOutcome && m.outcomes.length > 1)}
                      initialData={
                        board.featuredMarketId === m.id ? (board.initialOddsHistory ?? null) : null
                      }
                    />

                    {/* AI Chances & Risk Breakdown */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <div style={{ fontSize: 12, fontWeight: 600, color: primaryText }}>
                        {m.grading.aiAnalysis.chancesSummary}
                      </div>
                      <div style={{ fontSize: 11.5, color: mutedText, lineHeight: 1.45 }}>
                        <strong style={{ color: isDark ? 'var(--hig-tint)' : 'var(--hig-tint)' }}>Edge:</strong> {m.grading.aiAnalysis.bullCase}
                      </div>
                      <div style={{ fontSize: 11.5, color: mutedText, lineHeight: 1.45 }}>
                        <strong style={{ color: '#f59e0b' }}>Risk:</strong> {m.grading.aiAnalysis.bearCase}
                      </div>
                    </div>

                    {/* 6-Factor Trader Grade Grid */}
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(3, 1fr)',
                        gap: 8,
                      }}
                    >
                      {factorBars.map((f) => (
                        <div key={f.label} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: mutedText }}>
                            <span>{f.label}</span>
                            <span style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', color: primaryText, fontWeight: 600 }}>
                              {f.score}
                            </span>
                          </div>
                          <div style={{ height: 4, borderRadius: 999, background: isDark ? '#23232b' : '#e5e7eb', overflow: 'hidden' }}>
                            <div
                              style={{
                                height: '100%',
                                width: `${Math.max(6, Math.min(100, f.score))}%`,
                                background: f.score >= 75 ? 'var(--hig-tint)' : f.score >= 55 ? (isDark ? '#e4e4e7' : '#111827') : '#94a3b8',
                                borderRadius: 999,
                              }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Multi-Outcome Strip (when event has multiple brackets like tweet ranges / rate cuts) */}
                    {m.isMultiOutcome && m.outcomes.length > 1 && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                        <div style={{ fontSize: 10.5, fontWeight: 600, color: mutedText, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                          Top Outcomes
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                          {m.outcomes.slice(0, 4).map((o) => (
                            <span
                              key={o.marketId + o.label}
                              style={{
                                fontSize: 11,
                                padding: '3px 8px',
                                borderRadius: 7,
                                border: `1px solid ${border}`,
                                background: subSurface,
                                color: primaryText,
                              }}
                            >
                              {o.label}{' '}
                              <strong style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', color: '#10b981' }}>
                                {o.probabilityPct.toFixed(0)}%
                              </strong>
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Multi-Chain Bet Ticket */}
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        padding: '10px 11px',
                        borderRadius: 10,
                        background: subSurface,
                        border: `1px solid ${border}`,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                          <span style={{ fontSize: 11, color: mutedText }}>Chain:</span>
                          {(['sui', 'polygon'] as const).map((ch) => {
                            const active = selectedChain === ch;
                            return (
                              <button
                                key={ch}
                                type="button"
                                onClick={() => setSelectedChain(ch)}
                                style={{
                                  padding: '3px 8px',
                                  borderRadius: 6,
                                  border: `1px solid ${active ? (isDark ? '#52525b' : '#0f172a') : border}`,
                                  background: active ? (isDark ? '#272731' : '#0f172a') : 'transparent',
                                  color: active ? '#ffffff' : mutedText,
                                  fontSize: 10.5,
                                  fontWeight: 600,
                                  cursor: 'pointer',
                                  textTransform: 'capitalize',
                                }}
                              >
                                {ch === 'polygon' ? 'Polymarket' : ch}
                              </button>
                            );
                          })}
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                          {['5', '25', '50', '100'].map((amt) => (
                            <button
                              key={amt}
                              type="button"
                              onClick={() => setStakeUsd(amt)}
                              style={{
                                padding: '3px 7px',
                                borderRadius: 6,
                                border: `1px solid ${stakeUsd === amt ? 'var(--hig-tint)' : border}`,
                                background: stakeUsd === amt ? (isDark ? 'var(--hig-tint-soft)' : 'var(--hig-tint-soft)') : 'transparent',
                                color: stakeUsd === amt ? (isDark ? 'var(--hig-tint)' : 'var(--hig-tint)') : mutedText,
                                fontSize: 10.5,
                                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                                cursor: 'pointer',
                              }}
                            >
                              ${amt}
                            </button>
                          ))}
                          <input
                            {...DECIMAL_AMOUNT_INPUT_PROPS}
                            value={stakeUsd}
                            onKeyDown={blockNonDecimalKeyDown}
                            onChange={(e) => setStakeUsd(sanitizeDecimalAmountInput(e.target.value))}
                            aria-label="Stake USD"
                            style={{
                              width: 64,
                              padding: '3px 7px',
                              borderRadius: 6,
                              border: `1px solid ${border}`,
                              background: isDark ? '#111114' : '#ffffff',
                              color: primaryText,
                              fontSize: 11,
                              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                            }}
                          />
                        </div>
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                        <div style={{ fontSize: 11.5, color: mutedText, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
                          {selectedSide} @ {activePriceCents}¢ · Payout{' '}
                          <strong style={{ color: '#10b981' }}>
                            ${estPayoutUsd.toFixed(2)} (+${estProfitUsd.toFixed(2)} · {activeMult}x)
                          </strong>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <a
                            href={m.url}
                            target="_blank"
                            rel="noreferrer"
                            style={{
                              fontSize: 11,
                              color: mutedText,
                              textDecoration: 'none',
                              padding: '5px 8px',
                              borderRadius: 7,
                              border: `1px solid ${border}`,
                            }}
                          >
                            Source ↗
                          </a>
                          <button
                            type="button"
                            onClick={() =>
                              onDispatchAction({
                                name: 'market.ask_ai',
                                payload: {
                                  prompt: `Give me a complete risk, chances, news catalyst, and Kelly stake sizing analysis for "${m.question}" (currently YES ${m.yesPriceCents}¢ / NO ${m.noPriceCents}¢).`,
                                },
                              })
                            }
                            style={{
                              padding: '5px 10px',
                              borderRadius: 7,
                              border: `1px solid ${border}`,
                              background: 'transparent',
                              color: primaryText,
                              fontSize: 11,
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            AI Deep Analysis
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              onDispatchAction({
                                name: 'prediction.place_bet',
                                payload: {
                                  marketId: m.id,
                                  question: m.question,
                                  side: selectedSide,
                                  priceCents: activePriceCents,
                                  stakeUsd: stakeNum || 10,
                                  chain: selectedChain,
                                  prompt: `Place a $${stakeNum || 10} ${selectedSide} bet on "${m.question}" using ${selectedChain === 'polygon' ? 'Polymarket' : selectedChain.toUpperCase()} — check my risk cap, implied chances (${selectedSide === 'YES' ? m.yesProbabilityPct : m.noProbabilityPct}%), and prepare execution.`,
                                },
                              })
                            }
                            style={{
                              padding: '5px 12px',
                              borderRadius: 7,
                              border: 'none',
                              background: selectedSide === 'YES' ? '#059669' : '#e11d48',
                              color: '#ffffff',
                              fontSize: 11.5,
                              fontWeight: 650,
                              cursor: 'pointer',
                            }}
                          >
                            Bet {selectedSide} (${stakeNum || 10}) on{' '}
                            {selectedChain === 'polygon' ? 'Polymarket' : selectedChain.toUpperCase()}
                          </button>
                          <span
                            style={{
                              fontSize: 10,
                              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                              color: mutedText,
                            }}
                          >
                            {(() => {
                              const predFee = estimateTieredPlatformFee(stakeNum || 10, 'prediction');
                              return `${predFee.formattedRatePct} fee ($${predFee.feeUsd.toFixed(4)} · ${predFee.tierLabel} Tier)`;
                            })()}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Related Breaking News Headlines when analyzing a specific bet */}
      {Array.isArray(board.relatedNewsHeadlines) && board.relatedNewsHeadlines.length > 0 && (
        <div
          style={{
            borderTop: `1px solid ${border}`,
            paddingTop: 10,
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
          }}
        >
          <span style={{ fontSize: 10.5, fontWeight: 650, color: mutedText, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Related Breaking Headlines
          </span>
          {board.relatedNewsHeadlines.slice(0, 3).map((h, idx) => (
            <a
              key={idx}
              href={h.url}
              target="_blank"
              rel="noreferrer"
              style={{
                fontSize: 11.5,
                color: primaryText,
                textDecoration: 'none',
                display: 'flex',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {h.title}
              </span>
              <span style={{ fontSize: 10.5, color: mutedText, flexShrink: 0 }}>{h.source} ↗</span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}
