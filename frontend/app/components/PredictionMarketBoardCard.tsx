'use client';

import React, { useMemo, useState } from 'react';
import { useStudioTheme } from '../providers';
import type { A2UIActionDescriptor } from '../lib/a2ui';
import PredictionOddsChart, { type OddsHistoryPayloadClient } from './PredictionOddsChart';

export interface PredictionOutcomeRow {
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
  venue: 'polymarket' | 'sui' | 'stellar' | 'solana';
  chainLabel: string;
  question: string;
  category: string;
  tags: string[];
  imageUrl: string | null;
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
  resolutionSource: string | null;
  isMultiOutcome: boolean;
  outcomes: PredictionOutcomeRow[];
  clobTokenId?: string | null;
  noClobTokenId?: string | null;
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
      favoredSide: 'YES' | 'NO' | 'BALANCED';
    };
    aiAnalysis: {
      headlineVerdict: string;
      thesis: string;
      riskSummary: string;
      executionChains: string[];
    };
  };
}

export interface PredictionMarketBoardData {
  kind: 'prediction_market_board';
  title: string;
  subtitle?: string;
  category?: string;
  topCategories?: string[];
  markets: GradedPredictionMarketClient[];
  featuredMarketId?: string;
  initialOddsHistory?: OddsHistoryPayloadClient | null;
  relatedNewsHeadlines?: Array<{ title: string; source: string; url: string; impact: string }>;
  polymarketFeeBps?: number;
  polymarketFeePct?: number;
  asOf?: string;
}

export interface PredictionMarketBoardCardProps {
  board: PredictionMarketBoardData;
  isMobile?: boolean;
  busyAction?: string | null;
  onDispatchAction: (action: A2UIActionDescriptor) => void;
}

const STAKE_PRESETS_USD = [5, 10, 25, 50] as const;

function formatUsdCompact(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '$0';
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${Math.round(n / 1_000)}K`;
  return `$${Math.round(n)}`;
}

/**
 * Apple HIG Polymarket Betting Intelligence Board (A2UI Widget):
 * - Clean Light & Dark native Apple aesthetic (`--hig-*` tokens, SF Pro typography, tabular-nums)
 * - Live Polymarket implied odds, 6-factor risk grading, Half-Kelly sizing & related news
 * - Direct Polymarket bet checkout paid straight from the user's iWallet vault with transparent fee cut
 */
export default function PredictionMarketBoardCard({
  board,
  isMobile = false,
  busyAction = null,
  onDispatchAction,
}: PredictionMarketBoardCardProps) {
  const { theme } = useStudioTheme();
  const isDark = theme.isDark;
  const markets = useMemo(
    () => (Array.isArray(board.markets) ? board.markets : []),
    [board.markets]
  );

  const feePct =
    typeof board.polymarketFeePct === 'number' && Number.isFinite(board.polymarketFeePct)
      ? board.polymarketFeePct
      : typeof board.polymarketFeeBps === 'number' && Number.isFinite(board.polymarketFeeBps)
        ? Number((board.polymarketFeeBps / 100).toFixed(2))
        : 1.0;

  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [expandedId, setExpandedId] = useState<string | null>(
    board.featuredMarketId || (markets.length === 1 ? markets[0]!.id : null)
  );
  const [selectedOutcomeByMarket, setSelectedOutcomeByMarket] = useState<Record<string, string>>(
    {}
  );
  const [stakeByMarket, setStakeByMarket] = useState<Record<string, string>>({});

  const categories = useMemo(() => {
    const preferred = ['Sports', 'Stocks', 'Tech', 'Meme', 'Trending', 'Crypto', 'Politics'];
    const present = new Set<string>();
    for (const m of markets) {
      if (m.category) present.add(m.category);
    }
    const ordered = [
      'All',
      ...preferred.filter((c) => present.has(c)),
      ...Array.from(present).filter((c) => !preferred.includes(c)),
    ];
    return ordered.slice(0, 8);
  }, [markets]);

  const visibleMarkets = useMemo(() => {
    if (selectedCategory === 'All') return markets;
    return markets.filter((m) => m.category === selectedCategory);
  }, [markets, selectedCategory]);

  const gradeBadgeStyle = (grade: string, risk: string) => {
    if (grade === 'S' || grade === 'A' || risk === 'LOW') {
      return {
        bg: 'var(--hig-green-soft)',
        color: 'var(--hig-green)',
        border: 'var(--hig-green-border)',
      };
    }
    if (risk === 'HIGH' || grade === 'D') {
      return {
        bg: isDark ? 'rgba(248, 113, 113, 0.14)' : 'rgba(215, 0, 21, 0.09)',
        color: 'var(--hig-red)',
        border: isDark ? 'rgba(248, 113, 113, 0.30)' : 'rgba(215, 0, 21, 0.24)',
      };
    }
    return {
      bg: 'var(--hig-fill-tertiary)',
      color: 'var(--hig-label-secondary)',
      border: 'var(--hig-separator)',
    };
  };

  if (markets.length === 0) {
    return (
      <div
        style={{
          padding: 18,
          borderRadius: 16,
          background: 'var(--hig-surface)',
          border: '1px solid var(--hig-separator)',
          color: 'var(--hig-label-secondary)',
          fontSize: 13,
          fontFamily: 'var(--iw-font-sans)',
        }}
      >
        No live bets matched your filter right now.
      </div>
    );
  }

  return (
    <div
      data-a2ui-widget="PredictionMarketBoard"
      style={{
        width: '100%',
        maxWidth: 680,
        boxSizing: 'border-box',
        borderRadius: 18,
        background: 'var(--hig-surface)',
        border: '1px solid var(--hig-separator)',
        boxShadow: 'var(--hig-shadow-sm)',
        padding: isMobile ? 14 : 18,
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
        fontFamily: 'var(--iw-font-sans)',
        color: 'var(--hig-label)',
      }}
    >
      {/* Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ minWidth: 0, flex: '1 1 240px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <h3
              style={{
                margin: 0,
                fontSize: isMobile ? 15.5 : 16.5,
                fontWeight: 650,
                letterSpacing: '-0.02em',
                color: 'var(--hig-label)',
              }}
            >
              {board.title || 'Live Betting Markets'}
            </h3>
            <span
              style={{
                fontSize: 11,
                fontWeight: 600,
                padding: '2.5px 9px',
                borderRadius: 999,
                background: isDark ? 'rgba(10, 132, 255, 0.16)' : 'rgba(0, 113, 227, 0.10)',
                color: isDark ? '#64d2ff' : '#0071e3',
              }}
            >
              Powered by Polymarket · {feePct}% fee
            </span>
          </div>
          {board.subtitle && (
            <p
              style={{
                margin: '4px 0 0',
                fontSize: 12.5,
                color: 'var(--hig-label-secondary)',
                lineHeight: 1.45,
              }}
            >
              {board.subtitle}
            </p>
          )}
        </div>

        <span
          style={{
            fontSize: 11.5,
            fontWeight: 550,
            color: 'var(--hig-label-tertiary)',
            fontVariantNumeric: 'tabular-nums',
            whiteSpace: 'nowrap',
          }}
        >
          {visibleMarkets.length} {visibleMarkets.length === 1 ? 'market' : 'markets'}
        </span>
      </div>

      {/* Category Filter Pills (only when multiple categories exist) */}
      {categories.length > 2 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {categories.map((cat) => {
            const active = selectedCategory === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat)}
                style={{
                  padding: '5px 11px',
                  borderRadius: 999,
                  border: `1px solid ${active ? 'var(--hig-tint)' : 'var(--hig-separator)'}`,
                  background: active ? 'var(--hig-tint)' : 'var(--hig-surface-secondary)',
                  color: active ? 'var(--hig-tint-fg)' : 'var(--hig-label-secondary)',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                  transition: 'all 140ms var(--hig-ease)',
                }}
              >
                {cat}
              </button>
            );
          })}
        </div>
      )}

      {/* Market Cards */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {visibleMarkets.map((m) => {
          const isExpanded = expandedId === m.id || visibleMarkets.length === 1;
          const isMulti = m.isMultiOutcome && Array.isArray(m.outcomes) && m.outcomes.length >= 2;
          const defaultOutcome = isMulti ? m.outcomes[0]!.label : 'YES';
          const selectedOutcome = selectedOutcomeByMarket[m.id] || defaultOutcome;
          const stakeStr = stakeByMarket[m.id] ?? '10';
          const parsedStake = Math.max(1, Number(stakeStr) || 10);

          // Resolve live price in cents for chosen outcome
          const matchedOutcomeRow = isMulti
            ? m.outcomes.find((o) => o.label === selectedOutcome) || m.outcomes[0]
            : null;
          const chosenPriceCents = matchedOutcomeRow
            ? Math.max(1, Math.min(99, Math.round(matchedOutcomeRow.priceCents || matchedOutcomeRow.probabilityPct)))
            : selectedOutcome === 'NO'
              ? Math.max(1, Math.min(99, Math.round(m.noPriceCents || m.noProbabilityPct)))
              : Math.max(1, Math.min(99, Math.round(m.yesPriceCents || m.yesProbabilityPct)));

          const chosenMult = Number((100 / chosenPriceCents).toFixed(2));
          const feeUsd = Number(((parsedStake * feePct) / 100).toFixed(2));
          const netUsd = Number(Math.max(0.5, parsedStake - feeUsd).toFixed(2));
          const estShares = Number((netUsd / (chosenPriceCents / 100)).toFixed(2));
          const maxPayout = Number(estShares.toFixed(2));
          const gStyle = gradeBadgeStyle(m.grading.grade, m.grading.riskLevel);
          const isBetBusy = busyAction === 'prediction.place_bet';

          const factorRows = [
            { label: 'Liquidity', val: m.grading.factors.liquidityDepth },
            { label: 'Momentum', val: m.grading.factors.momentumVelocity },
            { label: 'Asymmetry', val: m.grading.factors.asymmetricPayoff },
            { label: 'Timing', val: m.grading.factors.timeUrgency },
            { label: 'Spread', val: m.grading.factors.spreadEfficiency },
            { label: 'Clarity', val: m.grading.factors.clarityAndRisk },
          ];

          return (
            <div
              key={m.id}
              style={{
                borderRadius: 16,
                background: 'var(--hig-surface-secondary)',
                border: '1px solid var(--hig-separator)',
                padding: isMobile ? 13 : 16,
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              {/* Top Meta & Question */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 650,
                        padding: '2.5px 8px',
                        borderRadius: 999,
                        background: gStyle.bg,
                        color: gStyle.color,
                        border: `1px solid ${gStyle.border}`,
                      }}
                    >
                      Grade {m.grading.grade} · {m.grading.overallScore}/100
                    </span>
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 550,
                        padding: '2.5px 8px',
                        borderRadius: 999,
                        background: 'var(--hig-surface)',
                        color: 'var(--hig-label-secondary)',
                        border: '1px solid var(--hig-separator)',
                      }}
                    >
                      {m.category}
                    </span>
                    <span
                      style={{
                        fontSize: 11,
                        color: 'var(--hig-label-tertiary)',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {m.timeLeftLabel}
                    </span>
                  </div>

                  <div
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 10,
                      fontSize: 11.5,
                      color: 'var(--hig-label-secondary)',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    <span>Vol {formatUsdCompact(m.volume24hUsd)}</span>
                    <span>Liq {formatUsdCompact(m.liquidityUsd)}</span>
                    {m.change24hPct !== null && (
                      <span
                        style={{
                          fontWeight: 650,
                          color: m.change24hPct >= 0 ? 'var(--hig-green)' : 'var(--hig-red)',
                        }}
                      >
                        {m.change24hPct >= 0 ? '+' : ''}
                        {m.change24hPct.toFixed(1)}%
                      </span>
                    )}
                  </div>
                </div>

                <div
                  style={{
                    fontSize: isMobile ? 14.5 : 15,
                    fontWeight: 650,
                    lineHeight: 1.38,
                    letterSpacing: '-0.015em',
                    color: 'var(--hig-label)',
                  }}
                >
                  {m.question}
                </div>
              </div>

              {/* Clean Implied Probability Bar (Binary) or Multi-Outcome Selector */}
              {isMulti ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {m.outcomes.slice(0, 4).map((o) => {
                    const active = selectedOutcome === o.label;
                    return (
                      <button
                        key={o.label}
                        type="button"
                        onClick={() =>
                          setSelectedOutcomeByMarket((prev) => ({ ...prev, [m.id]: o.label }))
                        }
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 10,
                          padding: '9px 12px',
                          borderRadius: 12,
                          border: `1px solid ${active ? 'var(--hig-tint)' : 'var(--hig-separator)'}`,
                          background: active ? 'var(--hig-surface)' : 'transparent',
                          boxShadow: active ? 'var(--hig-shadow-sm)' : 'none',
                          cursor: 'pointer',
                          textAlign: 'left',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--hig-label)' }}>
                          {o.label}
                        </span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                          <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--hig-green)' }}>
                            {o.probabilityPct}%
                          </span>
                          <span style={{ fontSize: 11.5, color: 'var(--hig-label-tertiary)' }}>
                            {o.priceCents}¢ · {o.payoutMultiplier}x
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {/* Probability Meter */}
                  <div
                    style={{
                      width: '100%',
                      height: 6,
                      borderRadius: 999,
                      background: isDark ? 'rgba(248, 113, 113, 0.25)' : 'rgba(215, 0, 21, 0.14)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${Math.max(3, Math.min(97, m.yesProbabilityPct))}%`,
                        height: '100%',
                        borderRadius: 999,
                        background: 'var(--hig-green)',
                        transition: 'width 240ms var(--hig-ease)',
                      }}
                    />
                  </div>

                  {/* YES / NO Apple Segmented Choice */}
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '1fr 1fr',
                      gap: 6,
                      padding: 3,
                      borderRadius: 12,
                      background: 'var(--hig-fill-tertiary)',
                    }}
                  >
                    {(['YES', 'NO'] as const).map((side) => {
                      const active = selectedOutcome === side;
                      const cents = side === 'YES' ? m.yesPriceCents : m.noPriceCents;
                      const mult =
                        side === 'YES'
                          ? m.grading.kelly.yesPayoutMultiplier
                          : m.grading.kelly.noPayoutMultiplier;
                      return (
                        <button
                          key={side}
                          type="button"
                          onClick={() =>
                            setSelectedOutcomeByMarket((prev) => ({ ...prev, [m.id]: side }))
                          }
                          style={{
                            padding: '8px 10px',
                            borderRadius: 9,
                            border: 'none',
                            background: active ? 'var(--hig-surface)' : 'transparent',
                            boxShadow: active ? 'var(--hig-shadow-sm)' : 'none',
                            color: active
                              ? side === 'YES'
                                ? 'var(--hig-green)'
                                : 'var(--hig-red)'
                              : 'var(--hig-label-secondary)',
                            fontSize: 12.5,
                            fontWeight: 650,
                            fontVariantNumeric: 'tabular-nums',
                            cursor: 'pointer',
                            transition: 'all 140ms var(--hig-ease)',
                          }}
                        >
                          {side} · {cents}¢ ({mult}x)
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Direct Polymarket Stake & Platform Fee Checkout Box */}
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                  padding: 12,
                  borderRadius: 14,
                  background: 'var(--hig-surface)',
                  border: '1px solid var(--hig-separator)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  {STAKE_PRESETS_USD.map((amt) => {
                    const active = Number(stakeStr) === amt;
                    return (
                      <button
                        key={amt}
                        type="button"
                        onClick={() =>
                          setStakeByMarket((prev) => ({ ...prev, [m.id]: String(amt) }))
                        }
                        style={{
                          padding: '5px 10px',
                          borderRadius: 999,
                          border: `1px solid ${active ? 'var(--hig-tint)' : 'var(--hig-separator)'}`,
                          background: active ? 'var(--hig-tint)' : 'var(--hig-surface-secondary)',
                          color: active ? 'var(--hig-tint-fg)' : 'var(--hig-label)',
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
                      flex: '1 1 82px',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '4px 10px',
                      borderRadius: 10,
                      background: 'var(--hig-surface-secondary)',
                      border: '1px solid var(--hig-separator)',
                    }}
                  >
                    <span style={{ fontSize: 12, color: 'var(--hig-label-tertiary)' }}>$</span>
                    <input
                      type="number"
                      min={1}
                      max={100000}
                      step="1"
                      value={stakeStr}
                      onChange={(e) =>
                        setStakeByMarket((prev) => ({ ...prev, [m.id]: e.target.value }))
                      }
                      aria-label={`Stake USD for ${m.question}`}
                      style={{
                        width: '100%',
                        border: 'none',
                        outline: 'none',
                        background: 'transparent',
                        color: 'var(--hig-label)',
                        fontSize: 12.5,
                        fontWeight: 600,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    />
                  </div>
                </div>

                {/* Transparent Breakdown: Gross Stake, iWallet Cut, Net to Polymarket, Max Payout */}
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 10,
                    flexWrap: 'wrap',
                    fontSize: 11.5,
                    color: 'var(--hig-label-secondary)',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  <span>
                    Net Stake: <strong style={{ color: 'var(--hig-label)' }}>${netUsd.toFixed(2)}</strong>
                    {' · '}iWallet Fee ({feePct}%): <strong style={{ color: 'var(--hig-label)' }}>${feeUsd.toFixed(2)}</strong>
                  </span>
                  <span>
                    Est. Payout:{' '}
                    <strong style={{ color: 'var(--hig-green)' }}>
                      ${maxPayout.toFixed(2)} ({chosenMult}x)
                    </strong>
                  </span>
                </div>

                {/* Action Row */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    disabled={Boolean(busyAction)}
                    onClick={() =>
                      onDispatchAction({
                        name: 'prediction.place_bet',
                        payload: {
                          marketRef: m.slug || m.id || m.question,
                          marketId: m.id,
                          slug: m.slug,
                          question: m.question,
                          outcome: selectedOutcome,
                          amountUsd: parsedStake,
                          fundingChain: 'auto',
                        },
                      })
                    }
                    style={{
                      flex: '1 1 190px',
                      padding: '10px 16px',
                      borderRadius: 12,
                      border: 'none',
                      background: 'var(--hig-tint)',
                      color: 'var(--hig-tint-fg)',
                      fontSize: 13,
                      fontWeight: 600,
                      cursor: busyAction ? 'not-allowed' : 'pointer',
                      opacity: busyAction && !isBetBusy ? 0.55 : 1,
                      boxShadow: 'var(--hig-tint-shadow)',
                    }}
                  >
                    {isBetBusy
                      ? 'Preparing Bet Ticket…'
                      : `Place $${parsedStake} ${selectedOutcome} Bet`}
                  </button>

                  <button
                    type="button"
                    disabled={Boolean(busyAction)}
                    onClick={() =>
                      onDispatchAction({
                        name: 'market.ask_ai',
                        payload: {
                          prompt: `Run a deep AI analysis with context-matched charts, 6-factor risk grading, related news, and Kelly sizing for bet "${m.question}".`,
                        },
                      })
                    }
                    style={{
                      padding: '10px 13px',
                      borderRadius: 12,
                      border: '1px solid var(--hig-separator)',
                      background: 'var(--hig-surface-secondary)',
                      color: 'var(--hig-label)',
                      fontSize: 12.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Analyze with AI
                  </button>

                  {visibleMarkets.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setExpandedId((prev) => (prev === m.id ? null : m.id))}
                      style={{
                        padding: '10px 11px',
                        borderRadius: 12,
                        border: '1px solid var(--hig-separator)',
                        background: 'transparent',
                        color: 'var(--hig-label-secondary)',
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      {isExpanded ? 'Less' : 'Details'}
                    </button>
                  )}
                </div>
              </div>

              {/* Expanded Quantitative Analysis + Odds History + Related News */}
              {isExpanded && (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 12,
                    paddingTop: 10,
                    borderTop: '1px solid var(--hig-separator)',
                  }}
                >
                  <PredictionOddsChart
                    tokenIds={
                      isMulti
                        ? m.outcomes
                            .slice(0, 3)
                            .map((o) => o.clobTokenId || '')
                            .filter(Boolean)
                        : [m.clobTokenId || ''].filter(Boolean)
                    }
                    labels={isMulti ? m.outcomes.slice(0, 3).map((o) => o.label) : ['YES', 'NO']}
                    fallbackYesPct={m.yesProbabilityPct}
                    fallbackChange24hPct={m.change24hPct}
                    includeNoComplement={!isMulti}
                    initialData={
                      board.featuredMarketId === m.id ? board.initialOddsHistory || null : null
                    }
                    compact={true}
                  />

                  {/* 6-Factor Quantitative Breakdown */}
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: isMobile ? 'repeat(2, minmax(0, 1fr))' : 'repeat(3, minmax(0, 1fr))',
                      gap: 8,
                    }}
                  >
                    {factorRows.map((f) => (
                      <div
                        key={f.label}
                        style={{
                          padding: '8px 10px',
                          borderRadius: 10,
                          background: 'var(--hig-surface)',
                          border: '1px solid var(--hig-separator)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 5,
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
                          <span style={{ color: 'var(--hig-label-secondary)' }}>{f.label}</span>
                          <span style={{ fontWeight: 650, color: 'var(--hig-label)' }}>{f.val}</span>
                        </div>
                        <div
                          style={{
                            width: '100%',
                            height: 4,
                            borderRadius: 999,
                            background: 'var(--hig-fill-tertiary)',
                            overflow: 'hidden',
                          }}
                        >
                          <div
                            style={{
                              width: `${Math.max(4, Math.min(100, f.val))}%`,
                              height: '100%',
                              borderRadius: 999,
                              background: f.val >= 70 ? 'var(--hig-green)' : '#0071e3',
                            }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* AI Thesis & Half-Kelly Sizing */}
                  <div
                    style={{
                      padding: '10px 12px',
                      borderRadius: 12,
                      background: 'var(--hig-surface)',
                      border: '1px solid var(--hig-separator)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 5,
                      fontSize: 12.5,
                      lineHeight: 1.5,
                      color: 'var(--hig-label-secondary)',
                    }}
                  >
                    <div style={{ fontWeight: 600, color: 'var(--hig-label)' }}>
                      {m.grading.aiAnalysis.headlineVerdict}
                    </div>
                    <div>{m.grading.aiAnalysis.thesis}</div>
                    <div style={{ fontSize: 12, color: 'var(--hig-label-tertiary)', fontVariantNumeric: 'tabular-nums' }}>
                      Half-Kelly sizing: {m.grading.kelly.suggestedHalfKellyPct}% of bankroll (max{' '}
                      {m.grading.kelly.recommendedMaxStakePct}%) · {m.grading.riskLevel} Risk
                    </div>
                  </div>

                  {/* Related News */}
                  {Array.isArray(board.relatedNewsHeadlines) &&
                    board.relatedNewsHeadlines.length > 0 &&
                    board.featuredMarketId === m.id && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--hig-label-secondary)' }}>
                          Related Breaking News
                        </span>
                        {board.relatedNewsHeadlines.map((n, idx) => (
                          <a
                            key={idx}
                            href={n.url}
                            target="_blank"
                            rel="noreferrer"
                            style={{
                              padding: '8px 11px',
                              borderRadius: 10,
                              background: 'var(--hig-surface)',
                              border: '1px solid var(--hig-separator)',
                              textDecoration: 'none',
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: 10,
                              fontSize: 12,
                              color: 'var(--hig-label)',
                            }}
                          >
                            <span style={{ fontWeight: 520 }}>{n.title}</span>
                            <span style={{ fontSize: 11, color: 'var(--hig-label-tertiary)', flexShrink: 0 }}>
                              {n.source} ↗
                            </span>
                          </a>
                        ))}
                      </div>
                    )}

                  {m.url && (
                    <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                      <a
                        href={m.url}
                        target="_blank"
                        rel="noreferrer"
                        style={{
                          fontSize: 12,
                          fontWeight: 600,
                          color: '#0071e3',
                          textDecoration: 'none',
                        }}
                      >
                        Verify on Polymarket ↗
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
  );
}
