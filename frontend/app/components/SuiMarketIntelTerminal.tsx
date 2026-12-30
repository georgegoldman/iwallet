'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { getBackendBaseUrl } from '../lib/googleAuth';
import { ShimmerListRows, ShimmerStatGrid } from './ShimmerSkeleton';

interface SuiMarketIntelTerminalProps {
  mode: 'tokens' | 'nfts';
  onAskCopilot?: (prompt: string) => void;
}

function shortHex(addr?: string | null): string {
  if (!addr) return '';
  return addr.length > 12 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr;
}

function formatCompactUsd(val?: number | null): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  if (val >= 1_000_000_000) return `$${(val / 1_000_000_000).toFixed(2)}B`;
  if (val >= 1_000_000) return `$${(val / 1_000_000).toFixed(2)}M`;
  if (val >= 1_000) return `$${(val / 1_000).toFixed(1)}K`;
  if (val >= 1) return `$${val.toFixed(2)}`;
  if (val >= 0.01) return `$${val.toFixed(4)}`;
  return `$${val.toPrecision(4)}`;
}

export default function SuiMarketIntelTerminal({
  mode,
  onAskCopilot,
}: SuiMarketIntelTerminalProps) {
  // Token / DEX state
  const [marketCategory, setMarketCategory] = useState<
    'trending' | 'top_volume' | 'gainers' | 'losers'
  >('trending');
  const [marketOverview, setMarketOverview] = useState<any | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);

  const [selectedAsset, setSelectedAsset] = useState<string>('SUI');
  const [timeframe, setTimeframe] = useState<'15m' | '1h' | '4h' | '1d'>('1h');
  const [analysisData, setAnalysisData] = useState<any | null>(null);
  const [tradesData, setTradesData] = useState<any | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Market Research & Forecast Service Agent state
  const [forecastHorizon, setForecastHorizon] = useState<'24h' | '7d' | '30d'>('7d');
  const [forecastData, setForecastData] = useState<any | null>(null);
  const [loadingForecast, setLoadingForecast] = useState(false);

  // NFT state
  const [nftOverview, setNftOverview] = useState<any | null>(null);
  const [nftTrades, setNftTrades] = useState<any | null>(null);
  const [loadingNfts, setLoadingNfts] = useState(false);
  const [nftPaidOnly, setNftPaidOnly] = useState(true);

  const fetchTokenOverview = useCallback(async (cat: string) => {
    setLoadingOverview(true);
    try {
      const res = await fetch(
        `${getBackendBaseUrl()}/api/sui-market/overview?category=${encodeURIComponent(cat)}&limit=8`,
        { cache: 'no-store' }
      );
      if (res.ok) {
        setMarketOverview(await res.json());
      }
    } catch {
      // ignore offline
    } finally {
      setLoadingOverview(false);
    }
  }, []);

  const fetchTokenAnalysisAndTrades = useCallback(async (asset: string, tf: string) => {
    setLoadingDetail(true);
    try {
      const [aRes, tRes] = await Promise.all([
        fetch(
          `${getBackendBaseUrl()}/api/sui-market/analyze?asset=${encodeURIComponent(asset)}&timeframe=${encodeURIComponent(tf)}`,
          { cache: 'no-store' }
        ).catch(() => null),
        fetch(
          `${getBackendBaseUrl()}/api/sui-market/trades?asset=${encodeURIComponent(asset)}&limit=10`,
          { cache: 'no-store' }
        ).catch(() => null),
      ]);
      if (aRes?.ok) setAnalysisData(await aRes.json());
      if (tRes?.ok) setTradesData(await tRes.json());
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  const fetchMarketForecast = useCallback(async (asset: string, horizon: '24h' | '7d' | '30d') => {
    setLoadingForecast(true);
    try {
      const res = await fetch(
        `${getBackendBaseUrl()}/api/sui-market/forecast?asset=${encodeURIComponent(asset)}&horizon=${encodeURIComponent(horizon)}`,
        { cache: 'no-store' }
      ).catch(() => null);
      if (res?.ok) {
        setForecastData(await res.json());
      }
    } finally {
      setLoadingForecast(false);
    }
  }, []);

  const fetchNftPulse = useCallback(async (paid: boolean) => {
    setLoadingNfts(true);
    try {
      const [ovRes, trRes] = await Promise.all([
        fetch(
          `${getBackendBaseUrl()}/api/sui-nft/overview?paidOnly=${paid ? 'true' : 'false'}&limit=8`,
          { cache: 'no-store' }
        ).catch(() => null),
        fetch(
          `${getBackendBaseUrl()}/api/sui-nft/trades?paidOnly=${paid ? 'true' : 'false'}&limit=10`,
          { cache: 'no-store' }
        ).catch(() => null),
      ]);
      if (ovRes?.ok) setNftOverview(await ovRes.json());
      if (trRes?.ok) setNftTrades(await trRes.json());
    } finally {
      setLoadingNfts(false);
    }
  }, []);

  useEffect(() => {
    if (mode === 'tokens') {
      void fetchTokenOverview(marketCategory);
    } else {
      void fetchNftPulse(nftPaidOnly);
    }
  }, [mode, marketCategory, nftPaidOnly, fetchTokenOverview, fetchNftPulse]);

  useEffect(() => {
    if (mode === 'tokens' && selectedAsset) {
      void fetchTokenAnalysisAndTrades(selectedAsset, timeframe);
    }
  }, [mode, selectedAsset, timeframe, fetchTokenAnalysisAndTrades]);

  useEffect(() => {
    if (mode === 'tokens' && selectedAsset) {
      void fetchMarketForecast(selectedAsset, forecastHorizon);
    }
  }, [mode, selectedAsset, forecastHorizon, fetchMarketForecast]);

  if (mode === 'nfts') {
    const collections = nftOverview?.collections || [];
    const curated = nftOverview?.curatedSpotlight || [];
    const events = nftTrades?.events || [];
    const sweeps = nftTrades?.sweeps || [];

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {/* Header Bar */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            background: 'var(--hig-surface-secondary)',
            border: '1px solid var(--hig-separator)',
            borderRadius: 12,
            padding: '8px 12px',
          }}
        >
          <div>
            <div style={{ fontSize: 11, color: 'var(--hig-label-tertiary)' }}>Sui Kiosk & Marketplace Pulse</div>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--hig-label)', marginTop: 2 }}>
              {nftTrades?.tapeSummary?.salesCount ?? 0} Sales •{' '}
              {(nftTrades?.tapeSummary?.salesVolumeSui ?? 0).toFixed(2)} SUI Vol
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              onClick={() => setNftPaidOnly((p) => !p)}
              style={{
                background: nftPaidOnly ? 'rgba(52,211,153,0.16)' : 'rgba(255,255,255,0.05)',
                border: nftPaidOnly
                  ? '1px solid var(--hig-green-border)'
                  : '1px solid var(--hig-separator)',
                color: nftPaidOnly ? '#34d399' : '#94a3b8',
                fontSize: 10,
                fontWeight: 600,
                borderRadius: 999,
                padding: '4px 9px',
                cursor: 'pointer',
              }}
            >
              {nftPaidOnly ? '✓ Paid Trades Only' : 'All Kiosk Events'}
            </button>
            <button
              type="button"
              onClick={() => void fetchNftPulse(nftPaidOnly)}
              style={{
                background: 'var(--hig-tint-soft)',
                border: '1px solid var(--hig-tint-border)',
                color: 'var(--hig-tint)',
                fontSize: 10,
                fontWeight: 600,
                borderRadius: 999,
                padding: '4px 9px',
                cursor: 'pointer',
              }}
            >
              {loadingNfts ? '…' : '↻'}
            </button>
          </div>
        </div>

        {/* Sweeps Alert Banner */}
        {sweeps.length > 0 && (
          <div
            style={{
              background: 'var(--hig-tint-soft)',
              border: '1px solid var(--hig-tint-border)',
              borderRadius: 12,
              padding: '8px 11px',
              fontSize: 11,
              color: 'var(--hig-tint)',
            }}
          >
            ⚡ <strong>Floor Sweep Detected:</strong> {sweeps[0].itemsSwept}x{' '}
            {sweeps[0].collectionTitle} swept for {sweeps[0].totalSweepSui} SUI by{' '}
            {shortHex(sweeps[0].buyerAddress)}{' '}
            {sweeps[0].suiscanTxUrl && (
              <a
                href={sweeps[0].suiscanTxUrl}
                target="_blank"
                rel="noreferrer"
                style={{ color: 'var(--hig-tint)', marginLeft: 4 }}
              >
                Tx ↗
              </a>
            )}
          </div>
        )}

        {/* Active On-Chain Collections */}
        <div
          style={{
            background: 'rgba(255,255,255,0.025)',
            border: '1px solid var(--hig-separator)',
            borderRadius: 14,
            padding: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--hig-label-secondary)' }}>
            ACTIVE SUI NFT COLLECTIONS
          </div>
          {collections.length > 0 ? (
            collections.slice(0, 6).map((c: any, idx: number) => (
              <div
                key={`${c.slug}-${idx}`}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '6px 8px',
                  borderRadius: 10,
                  background: 'rgba(5,6,10,0.55)',
                  border: '1px solid rgba(255,255,255,0.05)',
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      color: 'var(--hig-label)',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      maxWidth: 210,
                    }}
                  >
                    {c.title}
                  </div>
                  <div style={{ fontSize: 10, color: '#64748b' }}>
                    {c.salesCount} sales • {c.listingsCount} listed
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: '#34d399' }}>
                      {c.lowestAskSui !== null
                        ? `Ask ${c.lowestAskSui} SUI`
                        : c.lastSaleSui !== null
                          ? `Last ${c.lastSaleSui} SUI`
                          : 'Active'}
                    </div>
                    <div style={{ fontSize: 10, color: 'var(--hig-label-tertiary)' }}>
                      Vol {Number(c.observedVolumeSui || 0).toFixed(2)} SUI
                    </div>
                  </div>
                  {onAskCopilot && (
                    <button
                      type="button"
                      onClick={() =>
                        onAskCopilot(
                          `Analyze the ${c.nftType || c.title} Sui NFT collection floor, spread, and recent Kiosk trades`
                        )
                      }
                      style={{
                        background: 'var(--hig-tint-soft)',
                        border: '1px solid var(--hig-tint-border)',
                        color: 'var(--hig-tint)',
                        borderRadius: 8,
                        padding: '4px 7px',
                        fontSize: 10,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      AI ↗
                    </button>
                  )}
                </div>
              </div>
            ))
          ) : (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {curated.map((c: any) => (
                <button
                  key={c.slug}
                  type="button"
                  onClick={() =>
                    onAskCopilot?.(`Analyze the ${c.title} NFT collection on Sui`)
                  }
                  style={{
                    background: 'var(--hig-surface-secondary)',
                    border: '1px solid var(--hig-separator)',
                    color: 'var(--hig-label)',
                    borderRadius: 999,
                    padding: '4px 10px',
                    fontSize: 11,
                    cursor: 'pointer',
                  }}
                >
                  {c.title}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Live NFT Sales & Listings Tape */}
        <div
          style={{
            background: 'rgba(255,255,255,0.025)',
            border: '1px solid var(--hig-separator)',
            borderRadius: 14,
            padding: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--hig-label-secondary)' }}>
            LIVE KIOSK NFT SALES & LISTINGS TAPE
          </div>
          {events.length === 0 ? (
            loadingNfts ? (
              <ShimmerListRows count={4} dark compact label="Loading Kiosk NFT events" />
            ) : (
              <div style={{ fontSize: 11, color: '#64748b', padding: '8px 0' }}>
                No recent paid Kiosk prints in this checkpoint slice. Toggle &ldquo;All Kiosk Events&rdquo; to view 0-SUI game items.
              </div>
            )
          ) : (
            events.slice(0, 7).map((ev: any, idx: number) => (
              <div
                key={`${ev.txDigest}-${ev.eventIndex}-${idx}`}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  fontSize: 11,
                  padding: '5px 8px',
                  borderRadius: 8,
                  background: 'rgba(5,6,10,0.5)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <span
                    style={{
                      fontSize: 9,
                      fontWeight: 700,
                      padding: '2px 6px',
                      borderRadius: 999,
                      background:
                        ev.eventKind === 'SALE'
                          ? 'rgba(52,211,153,0.18)'
                          : 'var(--hig-tint-soft)',
                      color: ev.eventKind === 'SALE' ? '#34d399' : '#ff8d69',
                    }}
                  >
                    {ev.eventKind}
                  </span>
                  <span
                    style={{
                      color: 'var(--hig-label)',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      maxWidth: 165,
                    }}
                  >
                    {ev.nftName || ev.collectionTitle}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontWeight: 600, color: 'var(--hig-label)' }}>
                    {ev.priceSui} SUI
                  </span>
                  {ev.suiscanTxUrl && (
                    <a
                      href={ev.suiscanTxUrl}
                      target="_blank"
                      rel="noreferrer"
                      style={{ color: 'var(--hig-tint)', textDecoration: 'none', fontSize: 10 }}
                    >
                      ↗
                    </a>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    );
  }

  // TOKENS & DEX MODE
  const pools = marketOverview?.pools || [];
  const suiSpot = marketOverview?.suiSpot;
  const pulse = marketOverview?.marketPulse;
  const ta = analysisData?.technicalAnalysis;
  const flow = tradesData?.tapeSummary;
  const recentSwaps = tradesData?.trades || [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* Macro SUI Oracle + Sui TVL Banner */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr 1fr',
          gap: 8,
          background: 'var(--hig-surface-secondary)',
          border: '1px solid var(--hig-separator)',
          borderRadius: 14,
          padding: '10px 12px',
        }}
      >
        <div>
          <div style={{ fontSize: 10, color: '#64748b' }}>SUI Oracle (Pyth)</div>
          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--hig-label)', marginTop: 2 }}>
            {suiSpot?.formattedPrice || '—'}
            {typeof suiSpot?.change24hPct === 'number' && (
              <span
                style={{
                  marginLeft: 5,
                  fontSize: 10,
                  color: suiSpot.change24hPct >= 0 ? '#34d399' : '#f87171',
                }}
              >
                {suiSpot.change24hPct >= 0 ? '+' : ''}
                {suiSpot.change24hPct}%
              </span>
            )}
          </div>
        </div>
        <div>
          <div style={{ fontSize: 10, color: '#64748b' }}>Sui Chain TVL</div>
          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--hig-tint)', marginTop: 2 }}>
            {formatCompactUsd(pulse?.suiChainTvlUsd)}
          </div>
        </div>
        <div>
          <div style={{ fontSize: 10, color: '#64748b' }}>24h Buy Flow</div>
          <div
            style={{
              fontSize: 13,
              fontWeight: 700,
              color: (pulse?.aggregateBuyPressurePct ?? 50) >= 50 ? '#34d399' : '#f87171',
              marginTop: 2,
            }}
          >
            {pulse?.aggregateBuyPressurePct ?? 50}% Buys
          </div>
        </div>
      </div>

      {/* Sui Ecosystem Quick Asset Pills */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 10, color: '#64748b', fontWeight: 600 }}>SUI ASSET:</span>
        {(['SUI', 'DEEP', 'CETUS', 'WAL', 'NAVX', 'SCA'] as const).map((sym) => {
          const isSel = selectedAsset.toUpperCase() === sym;
          return (
            <button
              key={sym}
              type="button"
              onClick={() => setSelectedAsset(sym)}
              style={{
                background: isSel ? 'var(--hig-tint-soft)' : 'rgba(255,255,255,0.03)',
                border: isSel
                  ? '1px solid var(--hig-tint-border)'
                  : '1px solid var(--hig-separator)',
                color: isSel ? 'var(--hig-label)' : 'var(--hig-label-secondary)',
                borderRadius: 999,
                padding: '3px 9px',
                fontSize: 10,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {sym}
            </button>
          );
        })}
      </div>

      {/* Category Filter Pills */}
      <div style={{ display: 'flex', gap: 6 }}>
        {(
          [
            ['trending', '🔥 Trending'],
            ['top_volume', '📊 Volume'],
            ['gainers', '🚀 Gainers'],
            ['losers', '📉 Pullbacks'],
          ] as const
        ).map(([key, label]) => {
          const active = marketCategory === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => setMarketCategory(key)}
              style={{
                flex: 1,
                background: active ? 'var(--hig-tint-soft)' : 'rgba(255,255,255,0.03)',
                border: active
                  ? '1px solid var(--hig-tint-border)'
                  : '1px solid var(--hig-separator)',
                color: active ? '#ffddd1' : '#94a3b8',
                borderRadius: 999,
                padding: '5px 8px',
                fontSize: 10,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {label}
            </button>
          );
        })}
      </div>

      {/* Interactive Sui DEX Pools List */}
      <div
        style={{
          background: 'rgba(255,255,255,0.025)',
          border: '1px solid var(--hig-separator)',
          borderRadius: 14,
          padding: 10,
          display: 'flex',
          flexDirection: 'column',
          gap: 5,
          maxHeight: 175,
          overflowY: 'auto',
        }}
      >
        {loadingOverview && pools.length === 0 ? (
          <ShimmerListRows count={5} dark compact label="Loading live Sui DEX pools" />
        ) : (
          pools.slice(0, 7).map((p: any) => {
            const isSelected = selectedAsset.toUpperCase() === String(p.baseSymbol).toUpperCase();
            const chg = p.change24hPct ?? 0;
            return (
              <button
                key={p.poolAddress}
                type="button"
                onClick={() => setSelectedAsset(p.baseSymbol)}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  background: isSelected
                    ? 'var(--hig-tint-soft)'
                    : 'rgba(5,6,10,0.55)',
                  border: isSelected
                    ? '1px solid var(--hig-tint-border)'
                    : '1px solid rgba(255,255,255,0.05)',
                  borderRadius: 10,
                  padding: '6px 9px',
                  cursor: 'pointer',
                  textAlign: 'left',
                  color: 'var(--hig-label)',
                }}
              >
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700 }}>
                    {p.pairName}{' '}
                    <span style={{ fontSize: 10, fontWeight: 400, color: '#64748b' }}>
                      • {p.dex}
                    </span>
                  </div>
                  <div style={{ fontSize: 10, color: 'var(--hig-label-tertiary)' }}>
                    Vol {formatCompactUsd(p.volume24hUsd)} • TVL {formatCompactUsd(p.liquidityUsd)}
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: 12, fontWeight: 600 }}>
                    {formatCompactUsd(p.priceUsd)}
                  </div>
                  <div
                    style={{
                      fontSize: 10,
                      fontWeight: 600,
                      color: chg >= 0 ? '#34d399' : '#f87171',
                    }}
                  >
                    {chg >= 0 ? '+' : ''}
                    {Number(chg).toFixed(2)}%
                  </div>
                </div>
              </button>
            );
          })
        )}
      </div>

      {/* Selected Asset Quant TA Card (Sui DEX & BondingCurve tokens) */}
      <div
        style={{
          background: 'var(--hig-surface-secondary)',
          border: '1px solid var(--hig-separator)',
          borderRadius: 14,
          padding: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--hig-label)' }}>
              {selectedAsset.toUpperCase()} Quant TA
            </span>
            {ta?.signalBias && (
              <span
                style={{
                  fontSize: 9,
                  fontWeight: 700,
                  padding: '2px 7px',
                  borderRadius: 999,
                  background: ta.signalBias.includes('BULL')
                    ? 'rgba(52,211,153,0.18)'
                    : ta.signalBias.includes('BEAR')
                      ? 'rgba(248,113,113,0.18)'
                      : 'rgba(148,163,184,0.18)',
                  color: ta.signalBias.includes('BULL')
                    ? '#34d399'
                    : ta.signalBias.includes('BEAR')
                      ? '#f87171'
                      : '#cbd5e1',
                }}
              >
                {ta.signalBias} ({ta.confluenceScore > 0 ? `+${ta.confluenceScore}` : ta.confluenceScore})
              </span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 4 }}>
            {(['15m', '1h', '4h', '1d'] as const).map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => setTimeframe(tf)}
                style={{
                  background: timeframe === tf ? 'var(--hig-tint-soft)' : 'rgba(255,255,255,0.04)',
                  border:
                    timeframe === tf
                      ? '1px solid var(--hig-tint-border)'
                      : '1px solid var(--hig-separator)',
                  color: timeframe === tf ? 'var(--hig-label)' : 'var(--hig-label-secondary)',
                  borderRadius: 6,
                  padding: '2px 6px',
                  fontSize: 10,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {tf}
              </button>
            ))}
          </div>
        </div>

        {loadingDetail && !ta ? (
          <ShimmerStatGrid cols={3} dark />
        ) : ta ? (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
              <div
                style={{
                  background: 'rgba(5,6,10,0.6)',
                  borderRadius: 8,
                  padding: '6px 8px',
                  fontSize: 10,
                }}
              >
                <div style={{ color: '#64748b' }}>RSI(14)</div>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--hig-label)', marginTop: 1 }}>
                  {ta.rsi14 ?? '—'}{' '}
                  <span style={{ fontSize: 9, color: 'var(--hig-label-tertiary)' }}>{ta.rsiZone}</span>
                </div>
              </div>
              <div
                style={{
                  background: 'rgba(5,6,10,0.6)',
                  borderRadius: 8,
                  padding: '6px 8px',
                  fontSize: 10,
                }}
              >
                <div style={{ color: '#64748b' }}>MACD</div>
                <div
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    color: (ta.macd?.histogram ?? 0) >= 0 ? '#34d399' : '#f87171',
                    marginTop: 1,
                  }}
                >
                  {ta.macd ? ta.macd.state.replace('_', ' ') : '—'}
                </div>
              </div>
              <div
                style={{
                  background: 'rgba(5,6,10,0.6)',
                  borderRadius: 8,
                  padding: '6px 8px',
                  fontSize: 10,
                }}
              >
                <div style={{ color: '#64748b' }}>S1 / R1 Pivots</div>
                <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--hig-label-secondary)', marginTop: 1 }}>
                  {ta.pivots
                    ? `${formatCompactUsd(ta.pivots.support1)} / ${formatCompactUsd(ta.pivots.resistance1)}`
                    : '—'}
                </div>
              </div>
            </div>
            {onAskCopilot && (
              <button
                type="button"
                onClick={() =>
                  onAskCopilot(
                    `Analyze ${selectedAsset} on the ${timeframe} chart and inspect recent whale trades`
                  )
                }
                style={{
                  background: 'linear-gradient(135deg, var(--hig-tint-soft), rgba(179, 35, 0, 0.24))',
                  border: '1px solid var(--hig-tint-border)',
                  color: '#fff1ec',
                  borderRadius: 9,
                  padding: '6px 10px',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                ✦ Deep-Dive {selectedAsset} in AI Co-Pilot
              </button>
            )}
          </>
        ) : null}
      </div>

      {/* Specialist AI Forecast & Market Research Service Agent Card */}
      <div
        style={{
          background: 'linear-gradient(180deg, var(--hig-tint-soft), rgba(33, 6, 0, 0.3))',
          border: '1px solid var(--hig-tint-border)',
          borderRadius: 14,
          padding: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--hig-label)' }}>
              ✦ {selectedAsset.toUpperCase()} Forecast Agent
            </span>
            {forecastData?.directionalBias && (
              <span
                style={{
                  fontSize: 9,
                  fontWeight: 700,
                  padding: '2px 7px',
                  borderRadius: 999,
                  background: forecastData.directionalBias.includes('BULL')
                    ? 'rgba(52,211,153,0.18)'
                    : forecastData.directionalBias.includes('BEAR')
                      ? 'rgba(248,113,113,0.18)'
                      : 'rgba(148,163,184,0.18)',
                  color: forecastData.directionalBias.includes('BULL')
                    ? '#34d399'
                    : forecastData.directionalBias.includes('BEAR')
                      ? '#f87171'
                      : '#cbd5e1',
                }}
              >
                {forecastData.directionalBias.replace(/_/g, ' ')} • {forecastData.confidenceScore}% CONF
              </span>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {(['24h', '7d', '30d'] as const).map((h) => (
              <button
                key={h}
                type="button"
                onClick={() => setForecastHorizon(h)}
                style={{
                  background:
                    forecastHorizon === h ? 'var(--hig-tint-soft)' : 'rgba(255,255,255,0.04)',
                  border:
                    forecastHorizon === h
                      ? '1px solid var(--hig-tint-border)'
                      : '1px solid var(--hig-separator)',
                  color: forecastHorizon === h ? 'var(--hig-label)' : 'var(--hig-label-secondary)',
                  borderRadius: 6,
                  padding: '2px 6px',
                  fontSize: 10,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {h}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void fetchMarketForecast(selectedAsset, forecastHorizon)}
              title="Refresh Forecast"
              style={{
                background: 'var(--hig-surface-secondary)',
                border: '1px solid var(--hig-separator)',
                color: 'var(--hig-label-secondary)',
                borderRadius: 6,
                padding: '2px 6px',
                fontSize: 10,
                cursor: 'pointer',
              }}
            >
              {loadingForecast ? '…' : '↻'}
            </button>
          </div>
        </div>

        {loadingForecast && !forecastData ? (
          <ShimmerStatGrid cols={3} dark />
        ) : forecastData?.scenarios ? (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
              {(
                [
                  ['BULL', forecastData.scenarios.bull, '#34d399', 'rgba(52,211,153,0.12)'],
                  ['BASE', forecastData.scenarios.base, '#ff8d69', 'var(--hig-tint-soft)'],
                  ['BEAR', forecastData.scenarios.bear, '#f87171', 'rgba(248,113,113,0.12)'],
                ] as const
              ).map(([label, sc, color, bg]) => (
                <div
                  key={label}
                  style={{
                    background: bg,
                    border: '1px solid var(--hig-separator)',
                    borderRadius: 9,
                    padding: '6px 7px',
                    fontSize: 10,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', color }}>
                    <strong>{label}</strong>
                    <span>{sc.probabilityPct}%</span>
                  </div>
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--hig-label)', marginTop: 2 }}>
                    {formatCompactUsd(sc.targetLowUsd)}–{formatCompactUsd(sc.targetHighUsd)}
                  </div>
                  <div style={{ fontSize: 9.5, color: 'var(--hig-label-secondary)' }}>
                    {sc.expectedReturnPct >= 0 ? '+' : ''}
                    {sc.expectedReturnPct}% est.
                  </div>
                </div>
              ))}
            </div>

            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 6,
                fontSize: 10,
                color: 'var(--hig-label-secondary)',
                background: 'rgba(5,6,10,0.5)',
                borderRadius: 8,
                padding: '5px 8px',
              }}
            >
              <span>
                Invalidation:{' '}
                <strong style={{ color: '#fb7185' }}>
                  {formatCompactUsd(forecastData.keyLevels?.invalidationUsd)}
                </strong>
              </span>
              <span>
                F&amp;G:{' '}
                <strong>
                  {forecastData.macroContext?.fearAndGreed
                    ? `${forecastData.macroContext.fearAndGreed.value} (${forecastData.macroContext.fearAndGreed.classification})`
                    : '—'}
                </strong>
              </span>
              <span>
                BTC ρ:{' '}
                <strong>{forecastData.macroContext?.correlations?.btcCorrelation ?? '—'}</strong>
              </span>
            </div>

            {Array.isArray(forecastData.observedMarketSignals) &&
              forecastData.observedMarketSignals.length > 0 && (
                <div style={{ fontSize: 10, color: 'var(--hig-label-secondary)', lineHeight: 1.45 }}>
                  <strong style={{ color: 'var(--hig-label)' }}>Market Observations:</strong>{' '}
                  {forecastData.observedMarketSignals.slice(0, 2).join(' ')}
                </div>
              )}

            {forecastData.catalysts?.[0] && (
              <div style={{ fontSize: 10, color: 'var(--hig-label-tertiary)', lineHeight: 1.4 }}>
                <strong style={{ color: 'var(--hig-label-secondary)' }}>Research Note:</strong> {forecastData.catalysts[0]}
              </div>
            )}

            <div style={{ fontSize: 9, color: '#64748b' }}>
              Observation-based probabilistic estimate — future market behavior is uncertain, not guaranteed or financial advice.
            </div>

            {onAskCopilot && (
              <button
                type="button"
                onClick={() =>
                  onAskCopilot(
                    `Predict future market movements for ${selectedAsset} over ${forecastHorizon} with full research, Bull/Base/Bear scenarios, and Forecast Cone chart`
                  )
                }
                style={{
                  background: 'linear-gradient(135deg, rgba(251, 52, 1, 0.28), rgba(179, 35, 0, 0.26))',
                  border: '1px solid var(--hig-tint-border)',
                  color: '#fff1ec',
                  borderRadius: 9,
                  padding: '6px 10px',
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                ✦ Deep-Dive {selectedAsset.toUpperCase()} Forecast Cone in Co-Pilot
              </button>
            )}
          </>
        ) : null}
      </div>

      {/* Live Executed Swap Tape (Sui DEX & BondingCurve tokens) */}
      <div
        style={{
          background: 'rgba(255,255,255,0.025)',
          border: '1px solid var(--hig-separator)',
          borderRadius: 14,
          padding: 10,
          display: 'flex',
          flexDirection: 'column',
          gap: 5,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--hig-label-secondary)' }}>
            LIVE {selectedAsset.toUpperCase()} TRADE TAPE
          </span>
          {flow && (
            <span
              style={{
                fontSize: 10,
                fontWeight: 600,
                color: flow.netFlowUsd >= 0 ? '#34d399' : '#f87171',
              }}
            >
              Net {flow.netFlowUsd >= 0 ? '+' : ''}
              {formatCompactUsd(flow.netFlowUsd)} ({flow.flowBias.replace('NET_', '')})
            </span>
          )}
        </div>
        {recentSwaps.slice(0, 6).map((t: any, idx: number) => (
          <div
            key={`${t.txDigest}-${idx}`}
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontSize: 11,
              padding: '4px 7px',
              borderRadius: 7,
              background: 'rgba(5,6,10,0.5)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span
                style={{
                  fontSize: 9,
                  fontWeight: 700,
                  padding: '1px 5px',
                  borderRadius: 999,
                  background:
                    t.side === 'BUY' ? 'rgba(52,211,153,0.18)' : 'rgba(248,113,113,0.18)',
                  color: t.side === 'BUY' ? '#34d399' : '#f87171',
                }}
              >
                {t.side}
              </span>
              <span style={{ color: 'var(--hig-label-secondary)' }}>
                {Number(t.tokenAmount).toLocaleString('en-US', { maximumFractionDigits: 2 })}{' '}
                {t.baseSymbol}
              </span>
              {t.isWhale && <span title="Whale Trade">🐋</span>}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontWeight: 600, color: 'var(--hig-label)' }}>
                {formatCompactUsd(t.volumeUsd)}
              </span>
              {t.suiscanTxUrl && (
                <a
                  href={t.suiscanTxUrl}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: 'var(--hig-tint)', textDecoration: 'none', fontSize: 10 }}
                >
                  ↗
                </a>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
