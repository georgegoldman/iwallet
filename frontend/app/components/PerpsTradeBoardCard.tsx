'use client';

import React, { useCallback, useMemo, useState } from 'react';
import { getBackendBaseUrl } from '../lib/googleAuth';
import {
  blockNonDecimalKeyDown,
  DECIMAL_AMOUNT_INPUT_PROPS,
  sanitizeDecimalAmountInput,
} from '../lib/numericInput';
import { estimateTieredPlatformFee } from '../utils/constants';
import type { A2UIActionDescriptor } from '../lib/a2ui';
import { ChainIcon, CryptoAssetEmblem } from './CryptoAssetPickerSheet';

export interface LivePerpMarketClient {
  id: string;
  symbol: string;
  baseAsset: string;
  chain: 'sui' | 'stellar' | 'hyperliquid';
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
  if (!Number.isFinite(v) || v <= 0) return '$0.00';
  if (v >= 1000) return `$${v.toLocaleString('en-US', { maximumFractionDigits: 1 })}`;
  if (v >= 1) return `$${v.toFixed(3)}`;
  return `$${v.toPrecision(4)}`;
}

const LEVERAGE_PRESETS = [1, 2, 3, 5] as const;

export default function PerpsTradeBoardCard({
  board,
  isMobile = false,
  onDispatchAction,
}: {
  board: PerpsTradeBoardData;
  isMobile?: boolean;
  onDispatchAction: (action: A2UIActionDescriptor) => void;
}) {
  const initialMarkets: LivePerpMarketClient[] = useMemo(() => {
    if (Array.isArray(board.markets) && board.markets.length > 0) return board.markets;
    return (board.rates || []).map((r, i) => ({
      id: `${r.protocol || 'bluefin_perps'}:${r.symbol || 'SUI-PERP'}:${i}`,
      symbol: String(r.symbol || 'SUI-PERP'),
      baseAsset: String(r.symbol || 'SUI-PERP').replace(/-PERP$/i, ''),
      chain: r.chain === 'stellar' || r.protocol === 'stellar_perps' ? 'stellar' : 'sui',
      protocol: String(r.protocol || 'bluefin_perps'),
      protocolLabel: String(r.protocolLabel || r.protocol || 'Bluefin Perps · Sui'),
      markPriceUsd: Number(r.markPriceUsd || 1.85),
      change24hPct: Number(r.change24hPct || 0),
      fundingRate8hPct: Number(r.fundingRate8hPct || 0),
      annualizedFundingPct: Number(r.annualizedFundingPct || 0),
      fundingBias: Number(r.fundingRate8hPct || 0) >= 0 ? 'LONGS_PAY_SHORTS' : 'SHORTS_PAY_LONGS',
      openInterestUsd: Number(r.openInterestUsd || 0),
      volume24hUsd: Number(r.volume24hUsd || 0),
      maxLeverage: Number(r.maxAllowedLeverage || 10),
      safeMaxLeverage: Math.min(5, Number(r.maxAllowedLeverage || 5)),
      grade: (r.grade as LivePerpMarketClient['grade']) || 'A',
      riskLevel: (r.riskLevel as LivePerpMarketClient['riskLevel']) || 'MEDIUM',
      setupSignal: String(r.setupSignal || 'RiskGuard 5x cap active'),
    }));
  }, [board.markets, board.rates]);

  const [markets, setMarkets] = useState<LivePerpMarketClient[]>(initialMarkets);
  const [chainFilter, setChainFilter] = useState<'all' | 'sui' | 'stellar'>(
    board.chain === 'sui' ? 'sui' : board.chain === 'stellar' ? 'stellar' : 'all'
  );
  const [loading, setLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<string>(initialMarkets[0]?.id || '');
  const [side, setSide] = useState<'LONG' | 'SHORT'>('LONG');
  const [collateralUsd, setCollateralUsd] = useState<string>('50');
  const [leverage, setLeverage] = useState<number>(3);

  const fetchPerps = useCallback(async (nextChain: 'all' | 'sui' | 'stellar') => {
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
      // keep existing markets
    } finally {
      setLoading(false);
    }
  }, []);

  const visibleMarkets = useMemo(() => markets.slice(0, 6), [markets]);
  const selected = visibleMarkets.find((m) => m.id === selectedId) || visibleMarkets[0] || null;
  const colNum = Math.max(0, Number(collateralUsd) || 0);
  const notionalUsd = colNum * leverage;
  const feeEst = useMemo(() => estimateTieredPlatformFee(notionalUsd, 'perps'), [notionalUsd]);
  const mmr = 0.05;
  const distToLiq = Math.max(0, 1 / Math.max(1, leverage) - mmr);
  const liqBufferPct = Number((distToLiq * 100).toFixed(1));
  const estLiqPx = selected
    ? side === 'LONG'
      ? selected.markPriceUsd * (1 - distToLiq)
      : selected.markPriceUsd * (1 + distToLiq)
    : 0;
  const riskGuardBlocked = leverage > 5 || liqBufferPct < 8 || colNum <= 0;

  return (
    <div
      style={{
        background: 'var(--hig-surface)',
        border: '1px solid var(--hig-separator)',
        borderRadius: 20,
        padding: isMobile ? 14 : 18,
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
        width: '100%',
        maxWidth: '100%',
        boxSizing: 'border-box',
        overflow: 'hidden',
        fontFamily: 'var(--iw-font-sans)',
        fontVariantNumeric: 'tabular-nums',
        color: 'var(--hig-label)',
        boxShadow: 'var(--hig-shadow-sm)',
      }}
    >
      {/* Header + Apple HIG Segmented Chain Switcher */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div
            style={{
              fontSize: 16,
              fontWeight: 650,
              letterSpacing: '-0.02em',
              color: 'var(--hig-label)',
            }}
          >
            {board.title || 'Live Sui & Stellar Perps'}
          </div>
          <div style={{ fontSize: 12, color: 'var(--hig-label-secondary)', marginTop: 2 }}>
            {board.subtitle || 'Sui (Bluefin · Aftermath) & Stellar (XLM · USDC) · RiskGuard 5x'}
          </div>
        </div>

        <div role="tablist" aria-label="Perps chain filter" className="iw-hig-segmented">
          {(['all', 'sui', 'stellar'] as const).map((ch) => {
            const active = chainFilter === ch;
            return (
              <button
                key={ch}
                type="button"
                role="tab"
                aria-selected={active}
                className="iw-hig-segmented-item"
                data-active={active ? 'true' : 'false'}
                disabled={loading}
                onClick={() => {
                  setChainFilter(ch);
                  void fetchPerps(ch);
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  minHeight: 30,
                  padding: '0 11px',
                  fontSize: 12,
                  cursor: loading ? 'wait' : 'pointer',
                  textTransform: 'capitalize',
                }}
              >
                {ch === 'sui' && <ChainIcon chain="sui" size={14} />}
                {ch === 'stellar' && <ChainIcon chain="stellar" size={14} />}
                <span>{ch}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Apple HIG Inset-Grouped Live Perp Markets List */}
      <div
        style={{
          borderRadius: 16,
          background: 'var(--hig-surface-secondary)',
          border: '1px solid var(--hig-separator)',
          overflow: 'hidden',
          opacity: loading ? 0.65 : 1,
          transition: 'opacity 160ms ease',
        }}
      >
        {visibleMarkets.map((m, idx) => {
          const active = selected?.id === m.id;
          const isStellar = m.chain === 'stellar';
          return (
            <button
              key={m.id}
              type="button"
              onClick={() => setSelectedId(m.id)}
              style={{
                position: 'relative',
                width: '100%',
                textAlign: 'left',
                padding: isMobile ? '11px 12px' : '11px 14px',
                border: 'none',
                background: active ? 'var(--hig-surface)' : 'transparent',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 10,
                flexWrap: 'wrap',
                cursor: 'pointer',
                transition: 'background-color 150ms var(--hig-ease)',
              }}
            >
              {idx > 0 && (
                <span
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 52,
                    right: 0,
                    height: 1,
                    background: 'var(--hig-separator)',
                  }}
                />
              )}
              {active && (
                <span
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    top: 8,
                    bottom: 8,
                    left: 4,
                    width: 3,
                    borderRadius: 9999,
                    background: 'var(--hig-label)',
                  }}
                />
              )}

              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
                <CryptoAssetEmblem
                  symbol={m.baseAsset}
                  chain={isStellar ? 'stellar' : 'sui'}
                  size={30}
                  showChainBadge
                />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span
                      style={{
                        fontSize: 13.5,
                        fontWeight: 650,
                        letterSpacing: '-0.01em',
                        color: 'var(--hig-label)',
                      }}
                    >
                      {m.symbol}
                    </span>
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 550,
                        padding: '1.5px 7px',
                        borderRadius: 9999,
                        background: 'var(--hig-fill-secondary)',
                        color: 'var(--hig-label-secondary)',
                      }}
                    >
                      {isStellar ? 'Stellar · USDC' : m.protocolLabel}
                    </span>
                    <span
                      style={{
                        fontSize: 10.5,
                        fontWeight: 650,
                        padding: '1.5px 7px',
                        borderRadius: 9999,
                        background: 'var(--hig-green-soft)',
                        color: 'var(--hig-green)',
                      }}
                    >
                      Grade {m.grade}
                    </span>
                  </div>
                  <div
                    style={{
                      fontSize: 11.5,
                      color: 'var(--hig-label-secondary)',
                      marginTop: 2,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: isMobile ? 'normal' : 'nowrap',
                    }}
                  >
                    {m.setupSignal}
                  </div>
                </div>
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: isMobile ? 12 : 16,
                  fontVariantNumeric: 'tabular-nums',
                  flexShrink: 0,
                }}
              >
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: 13.5, fontWeight: 650, color: 'var(--hig-label)' }}>
                    {formatMark(m.markPriceUsd)}
                  </div>
                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: m.change24hPct >= 0 ? 'var(--hig-green)' : 'var(--hig-red)',
                    }}
                  >
                    {m.change24hPct >= 0 ? '+' : ''}
                    {m.change24hPct.toFixed(2)}%
                  </div>
                </div>

                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: 10.5, color: 'var(--hig-label-tertiary)' }}>8h Fund</div>
                  <div
                    style={{
                      fontSize: 11.5,
                      fontWeight: 600,
                      color: 'var(--hig-label-secondary)',
                    }}
                  >
                    {m.fundingRate8hPct >= 0 ? '+' : ''}
                    {m.fundingRate8hPct.toFixed(4)}%
                  </div>
                </div>

                {!isMobile && m.openInterestUsd > 0 && (
                  <div style={{ textAlign: 'right', minWidth: 54 }}>
                    <div style={{ fontSize: 10.5, color: 'var(--hig-label-tertiary)' }}>OI</div>
                    <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--hig-label)' }}>
                      {formatUsd(m.openInterestUsd)}
                    </div>
                  </div>
                )}
              </div>
            </button>
          );
        })}
      </div>

      {/* Apple HIG RiskGuard Order Ticket */}
      {selected && (
        <div
          style={{
            padding: 14,
            borderRadius: 16,
            background: 'var(--hig-surface-secondary)',
            border: '1px solid var(--hig-separator)',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          {/* Side Switcher + Collateral & Leverage Controls */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 10,
            }}
          >
            <div className="iw-hig-segmented" role="group" aria-label="Position side">
              {(['LONG', 'SHORT'] as const).map((s) => {
                const active = side === s;
                return (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setSide(s)}
                    style={{
                      minHeight: 32,
                      padding: '0 14px',
                      borderRadius: 9,
                      border: 'none',
                      background: active
                        ? s === 'LONG'
                          ? 'var(--hig-green-btn, #248a3d)'
                          : '#dc2626'
                        : 'transparent',
                      color: active ? '#ffffff' : 'var(--hig-label-secondary)',
                      fontSize: 12.5,
                      fontWeight: 650,
                      cursor: 'pointer',
                      transition: 'background-color 160ms var(--hig-ease), color 160ms ease',
                    }}
                  >
                    {s === 'LONG' ? 'Long' : 'Short'} {selected.baseAsset}
                  </button>
                );
              })}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <label
                style={{
                  fontSize: 12,
                  fontWeight: 550,
                  color: 'var(--hig-label-secondary)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <span>Collateral</span>
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                    padding: '0 10px',
                    minHeight: 34,
                    borderRadius: 10,
                    border: '1px solid var(--hig-separator)',
                    background: 'var(--hig-surface)',
                  }}
                >
                  <span style={{ color: 'var(--hig-label-secondary)', fontSize: 12 }}>$</span>
                  <input
                    {...DECIMAL_AMOUNT_INPUT_PROPS}
                    value={collateralUsd}
                    onKeyDown={blockNonDecimalKeyDown}
                    onChange={(e) => setCollateralUsd(sanitizeDecimalAmountInput(e.target.value))}
                    style={{
                      width: 60,
                      border: 'none',
                      outline: 'none',
                      background: 'transparent',
                      color: 'var(--hig-label)',
                      fontSize: 13,
                      fontWeight: 650,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  />
                </span>
              </label>

              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                {LEVERAGE_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className="iw-hig-chip"
                    data-active={leverage === preset ? 'true' : 'false'}
                    onClick={() => setLeverage(preset)}
                    style={{
                      minHeight: 30,
                      padding: '0 10px',
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    {preset}x
                  </button>
                ))}
                <input
                  type="range"
                  aria-label="Leverage multiplier"
                  min={1}
                  max={10}
                  step={1}
                  value={leverage}
                  onChange={(e) => setLeverage(Number(e.target.value))}
                  style={{ width: 64, accentColor: 'var(--hig-label)' }}
                />
                <span
                  style={{
                    minWidth: 26,
                    textAlign: 'right',
                    fontSize: 12.5,
                    fontWeight: 680,
                    color: leverage > 5 ? 'var(--hig-red)' : 'var(--hig-label)',
                  }}
                >
                  {leverage}x
                </span>
              </div>
            </div>
          </div>

          {/* 3-Column Hairline RiskGuard Metrics Strip */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: isMobile ? '1fr' : 'repeat(3, minmax(0, 1fr))',
              gap: 8,
              padding: '10px 12px',
              borderRadius: 12,
              background: 'var(--hig-surface)',
              border: '1px solid var(--hig-separator)',
              fontSize: 12,
            }}
          >
            <div>
              <div style={{ fontSize: 10.5, color: 'var(--hig-label-tertiary)' }}>Notional</div>
              <div style={{ fontWeight: 650, color: 'var(--hig-label)', marginTop: 2 }}>
                ${notionalUsd.toFixed(0)} · {selected.chain === 'stellar' ? 'Stellar USDC' : 'Sui USDC'}
              </div>
            </div>
            <div>
              <div style={{ fontSize: 10.5, color: 'var(--hig-label-tertiary)' }}>Service Fee</div>
              <div style={{ fontWeight: 600, color: 'var(--hig-label)', marginTop: 2 }}>
                {feeEst.formattedRatePct} (${feeEst.feeUsd.toFixed(4)})
              </div>
            </div>
            <div>
              <div style={{ fontSize: 10.5, color: 'var(--hig-label-tertiary)' }}>Est. Liquidation</div>
              <div
                style={{
                  fontWeight: 650,
                  color: riskGuardBlocked ? 'var(--hig-red)' : 'var(--hig-label)',
                  marginTop: 2,
                }}
              >
                {formatMark(estLiqPx)} ({liqBufferPct}% buffer)
              </div>
            </div>
          </div>

          {/* Full-Capsule Apple HIG Execution CTA */}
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
              width: '100%',
              minHeight: 44,
              padding: '0 18px',
              borderRadius: 9999,
              border: riskGuardBlocked ? '1px solid rgba(255, 69, 58, 0.32)' : 'none',
              background: riskGuardBlocked
                ? 'rgba(255, 69, 58, 0.12)'
                : side === 'LONG'
                  ? 'var(--hig-green-btn, #248a3d)'
                  : '#dc2626',
              color: riskGuardBlocked ? 'var(--hig-red)' : '#ffffff',
              fontSize: 14,
              fontWeight: 650,
              letterSpacing: '-0.01em',
              cursor: 'pointer',
              transition: 'transform 140ms var(--hig-ease), filter 160ms ease',
            }}
          >
            {riskGuardBlocked
              ? 'RiskGuard Cap: Max 5x Leverage (≥8% Liquidation Buffer)'
              : `${side === 'LONG' ? 'Long' : 'Short'} ${selected.symbol} · ${leverage}x on ${selected.chain === 'stellar' ? 'Stellar' : 'Sui'}`}
          </button>
        </div>
      )}
    </div>
  );
}
