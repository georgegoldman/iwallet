'use client';

import React, { useCallback, useMemo, useState } from 'react';
import { useStudioTheme } from '../providers';
import { getBackendBaseUrl } from '../lib/googleAuth';
import { estimateTieredPlatformFee } from '../utils/constants';
import type { A2UIActionDescriptor } from '../lib/a2ui';

export interface LivePerpMarketClient {
  id: string;
  symbol: string;
  baseAsset: string;
  chain: 'sui' | 'solana' | 'hyperliquid';
  protocol: string;
  protocolLabel: string;
  markPriceUsd: number;
  change24hPct: number;
  fundingRate8hPct: number;
  annualizedFundingPct: number;
  fundingBias: 'LONGS_PAY_SHORTS' | 'SHORTS_PAY_LONGS' | 'NEUTRAL';
  openInterestUsd: number;
  volume24hUsd: number;
  maxLeverage: number;
  safeMaxLeverage: number;
  grade: 'S' | 'A' | 'B' | 'C' | 'D';
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
  setupSignal: string;
}

export interface PerpsTradeBoardData {
  kind?: string;
  title?: string;
  subtitle?: string;
  chain?: string;
  markets?: LivePerpMarketClient[];
  rates?: Array<Record<string, any>>;
  asOf?: string;
}

function formatUsd(v: number): string {
  if (!Number.isFinite(v)) return '$0';
  if (v >= 1_000_000_000) return `$${(v / 1_000_000_000).toFixed(2)}B`;
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `$${Math.round(v / 1_000)}K`;
  return `$${v.toFixed(2)}`;
}

function formatMark(v: number): string {
  if (v >= 1000) return `$${v.toLocaleString('en-US', { maximumFractionDigits: 1 })}`;
  if (v >= 1) return `$${v.toFixed(3)}`;
  return `$${v.toPrecision(4)}`;
}

export default function PerpsTradeBoardCard({
  board,
  isMobile = false,
  onDispatchAction,
}: {
  board: PerpsTradeBoardData;
  isMobile?: boolean;
  onDispatchAction: (action: A2UIActionDescriptor) => void;
}) {
  const { theme } = useStudioTheme();
  const isDark = theme.isDark;

  const initialMarkets: LivePerpMarketClient[] = useMemo(() => {
    if (Array.isArray(board.markets) && board.markets.length > 0) return board.markets;
    return (board.rates || []).map((r, i) => ({
      id: `${r.protocol || 'bluefin_perps'}:${r.symbol || 'SUI-PERP'}:${i}`,
      symbol: String(r.symbol || 'SUI-PERP'),
      baseAsset: String(r.symbol || 'SUI-PERP').replace(/-PERP$/i, ''),
      chain: r.chain === 'solana' ? 'solana' : 'sui',
      protocol: String(r.protocol || 'bluefin_perps'),
      protocolLabel: String(r.protocolLabel || r.protocol || 'Bluefin Perps'),
      markPriceUsd: Number(r.markPriceUsd || 1.85),
      change24hPct: Number(r.change24hPct || 0),
      fundingRate8hPct: Number(r.fundingRate8hPct || 0),
      annualizedFundingPct: Number(r.annualizedFundingPct || 0),
      fundingBias: Number(r.fundingRate8hPct || 0) >= 0 ? 'LONGS_PAY_SHORTS' : 'SHORTS_PAY_LONGS',
      openInterestUsd: Number(r.openInterestUsd || 0),
      volume24hUsd: Number(r.volume24hUsd || 0),
      maxLeverage: Number(r.maxAllowedLeverage || 10),
      safeMaxLeverage: Math.min(5, Number(r.maxAllowedLeverage || 5)),
      grade: (r.grade as any) || 'A',
      riskLevel: (r.riskLevel as any) || 'MEDIUM',
      setupSignal: String(r.setupSignal || 'RiskGuard 5x cap active'),
    }));
  }, [board.markets, board.rates]);

  const [markets, setMarkets] = useState<LivePerpMarketClient[]>(initialMarkets);
  const [chainFilter, setChainFilter] = useState<'all' | 'sui' | 'solana'>(
    board.chain === 'sui' || board.chain === 'solana' ? board.chain : 'all'
  );
  const [loading, setLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<string>(initialMarkets[0]?.id || '');
  const [side, setSide] = useState<'LONG' | 'SHORT'>('LONG');
  const [collateralUsd, setCollateralUsd] = useState<string>('50');
  const [leverage, setLeverage] = useState<number>(3);

  const fetchPerps = useCallback(async (nextChain: 'all' | 'sui' | 'solana') => {
    setLoading(true);
    try {
      const res = await fetch(
        `${getBackendBaseUrl()}/api/markets/perps?chain=${encodeURIComponent(nextChain)}&limit=10`,
        { cache: 'no-store' }
      );
      if (!res.ok) return;
      const json = await res.json();
      if (json?.ok && Array.isArray(json.markets)) {
        setMarkets(json.markets);
        if (json.markets[0]) setSelectedId(json.markets[0].id);
      }
    } catch {
      // keep existing
    } finally {
      setLoading(false);
    }
  }, []);

  const selected = markets.find((m) => m.id === selectedId) || markets[0] || null;
  const colNum = Math.max(0, Number(collateralUsd) || 0);
  const notionalUsd = colNum * leverage;
  const mmr = 0.05;
  const distToLiq = Math.max(0, 1 / Math.max(1, leverage) - mmr);
  const liqBufferPct = Number((distToLiq * 100).toFixed(1));
  const estLiqPx = selected
    ? side === 'LONG'
      ? selected.markPriceUsd * (1 - distToLiq)
      : selected.markPriceUsd * (1 + distToLiq)
    : 0;
  const riskGuardBlocked = leverage > 5 || liqBufferPct < 8 || colNum <= 0;

  const border = isDark ? 'rgba(255, 255, 255, 0.09)' : '#e5e7eb';
  const surfaceBg = isDark ? '#111114' : '#ffffff';
  const subSurface = isDark ? '#17171c' : '#f8f9fb';
  const mutedText = isDark ? '#94a3b8' : '#64748b';
  const primaryText = isDark ? '#f4f4f5' : '#0f172a';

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
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: 14.5, fontWeight: 650, color: primaryText }}>
            {board.title || 'Live Multi-Chain Perps & Funding'}
          </div>
          <div style={{ fontSize: 11.5, color: mutedText, marginTop: 2 }}>
            {board.subtitle || 'Sui (Bluefin / Aftermath) & Solana (Drift / Jupiter) · RiskGuard protected'}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 4 }}>
          {(['all', 'sui', 'solana'] as const).map((ch) => {
            const active = chainFilter === ch;
            return (
              <button
                key={ch}
                type="button"
                disabled={loading}
                onClick={() => {
                  setChainFilter(ch);
                  void fetchPerps(ch);
                }}
                style={{
                  padding: '4px 9px',
                  borderRadius: 7,
                  border: `1px solid ${active ? (isDark ? '#52525b' : '#0f172a') : border}`,
                  background: active ? (isDark ? '#272731' : '#0f172a') : 'transparent',
                  color: active ? '#ffffff' : mutedText,
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: loading ? 'wait' : 'pointer',
                  textTransform: 'capitalize',
                }}
              >
                {ch}
              </button>
            );
          })}
        </div>
      </div>

      {/* Live Perp Market Rows */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {markets.slice(0, 6).map((m) => {
          const active = selected?.id === m.id;
          return (
            <button
              key={m.id}
              type="button"
              onClick={() => setSelectedId(m.id)}
              style={{
                width: '100%',
                textAlign: 'left',
                padding: '9px 11px',
                borderRadius: 10,
                border: `1px solid ${active ? (isDark ? 'rgba(56,189,248,0.45)' : '#0f172a') : border}`,
                background: active ? (isDark ? '#1a1a22' : '#f1f5f9') : subSurface,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
                cursor: 'pointer',
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ fontSize: 13, fontWeight: 700, color: primaryText }}>{m.symbol}</span>
                  <span style={{ fontSize: 10.5, color: mutedText }}>{m.protocolLabel}</span>
                  <span
                    style={{
                      fontSize: 10,
                      fontWeight: 700,
                      padding: '1px 6px',
                      borderRadius: 5,
                      background: isDark ? 'var(--hig-green-soft)' : '#ecfdf5',
                      color: isDark ? '#34d399' : '#047857',
                    }}
                  >
                    Grade {m.grade}
                  </span>
                </div>
                <div style={{ fontSize: 11, color: mutedText }}>{m.setupSignal}</div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: primaryText }}>
                    {formatMark(m.markPriceUsd)}
                  </div>
                  <div
                    style={{
                      fontSize: 10.5,
                      color: m.change24hPct >= 0 ? '#10b981' : '#f43f5e',
                      fontWeight: 600,
                    }}
                  >
                    {m.change24hPct >= 0 ? '+' : ''}
                    {m.change24hPct.toFixed(2)}%
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: 11, color: mutedText }}>8h Fund</div>
                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: m.fundingRate8hPct >= 0 ? '#fbbf24' : '#38bdf8',
                    }}
                  >
                    {m.fundingRate8hPct >= 0 ? '+' : ''}
                    {m.fundingRate8hPct.toFixed(4)}%
                  </div>
                </div>
                {!isMobile && m.openInterestUsd > 0 && (
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: 11, color: mutedText }}>OI</div>
                    <div style={{ fontSize: 11, color: primaryText }}>{formatUsd(m.openInterestUsd)}</div>
                  </div>
                )}
              </div>
            </button>
          );
        })}
      </div>

      {/* Deterministic RiskGuard Perp Ticket */}
      {selected && (
        <div
          style={{
            padding: '12px 13px',
            borderRadius: 12,
            background: isDark ? '#0e0e11' : '#f8f9fb',
            border: `1px solid ${border}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <div style={{ display: 'flex', gap: 5 }}>
              {(['LONG', 'SHORT'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setSide(s)}
                  style={{
                    padding: '5px 12px',
                    borderRadius: 7,
                    border: 'none',
                    background:
                      side === s
                        ? s === 'LONG'
                          ? '#059669'
                          : '#e11d48'
                        : isDark
                          ? '#1e1e26'
                          : '#e5e7eb',
                    color: side === s ? '#ffffff' : mutedText,
                    fontSize: 11.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {s} {selected.baseAsset}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <label style={{ fontSize: 11, color: mutedText, display: 'flex', alignItems: 'center', gap: 5 }}>
                Collateral ($)
                <input
                  type="number"
                  min={5}
                  value={collateralUsd}
                  onChange={(e) => setCollateralUsd(e.target.value)}
                  style={{
                    width: 68,
                    padding: '4px 7px',
                    borderRadius: 7,
                    border: `1px solid ${border}`,
                    background: surfaceBg,
                    color: primaryText,
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    fontSize: 11.5,
                  }}
                />
              </label>
              <label style={{ fontSize: 11, color: mutedText, display: 'flex', alignItems: 'center', gap: 6 }}>
                <span>{leverage}x</span>
                <input
                  type="range"
                  min={1}
                  max={10}
                  step={1}
                  value={leverage}
                  onChange={(e) => setLeverage(Number(e.target.value))}
                />
              </label>
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
              fontSize: 11.5,
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              color: mutedText,
            }}
          >
            <span>
              Notional <strong style={{ color: primaryText }}>${notionalUsd.toFixed(0)}</strong>
              {' · '}
              {(() => {
                const feeEst = estimateTieredPlatformFee(notionalUsd, 'perps');
                return `${feeEst.formattedRatePct} fee ($${feeEst.feeUsd.toFixed(4)} · ${feeEst.tierLabel} Tier)`;
              })()}
            </span>
            <span>
              Est. Liq{' '}
              <strong style={{ color: riskGuardBlocked ? '#f43f5e' : '#fbbf24' }}>
                {formatMark(estLiqPx)} ({liqBufferPct}% buffer)
              </strong>
            </span>
            <button
              type="button"
              onClick={() =>
                onDispatchAction({
                  name: 'perps.open_position',
                  payload: {
                    market: selected.symbol,
                    side,
                    collateralUsd: colNum,
                    leverage,
                    protocol: selected.protocol,
                    prompt: `Open a ${leverage}x ${side} position on ${selected.symbol} (${selected.protocolLabel}) with $${colNum} collateral — verify RiskGuard liquidation buffer and execute.`,
                  },
                })
              }
              style={{
                padding: '6px 12px',
                borderRadius: 8,
                border: 'none',
                background: riskGuardBlocked
                  ? isDark
                    ? 'rgba(244, 63, 94, 0.2)'
                    : '#fee2e2'
                  : side === 'LONG'
                    ? '#059669'
                    : '#e11d48',
                color: riskGuardBlocked ? '#f43f5e' : '#ffffff',
                fontSize: 11.5,
                fontWeight: 650,
                cursor: 'pointer',
              }}
            >
              {riskGuardBlocked
                ? `RiskGuard Cap: Max 5x (≥8% buffer)`
                : `${side} ${selected.symbol} (${leverage}x)`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
