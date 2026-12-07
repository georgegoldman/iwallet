'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { getBackendBaseUrl } from '../lib/googleAuth';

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
            background: 'rgba(255,255,255,0.03)',
            border: '1px solid rgba(255,255,255,0.08)',
            borderRadius: 12,
            padding: '8px 12px',
          }}
        >
          <div>
            <div style={{ fontSize: 11, color: '#94a3b8' }}>Sui Kiosk & Marketplace Pulse</div>
            <div style={{ fontSize: 13, fontWeight: 700, color: '#f8fafc', marginTop: 2 }}>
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
                  ? '1px solid rgba(52,211,153,0.4)'
                  : '1px solid rgba(255,255,255,0.1)',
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
                background: 'rgba(251, 52, 1, 0.16)',
                border: '1px solid rgba(251, 52, 1, 0.42)',
                color: '#ff8d69',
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
              background: 'rgba(251, 52, 1, 0.12)',
              border: '1px solid rgba(251, 52, 1, 0.38)',
              borderRadius: 12,
              padding: '8px 11px',
              fontSize: 11,
              color: '#ffddd1',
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
                style={{ color: '#ff8d69', marginLeft: 4 }}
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
            border: '1px solid rgba(255,255,255,0.08)',
            borderRadius: 14,
            padding: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 700, color: '#cbd5e1' }}>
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
                      color: '#f8fafc',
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
                    <div style={{ fontSize: 10, color: '#94a3b8' }}>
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
                        background: 'rgba(251, 52, 1, 0.18)',
                        border: '1px solid rgba(251, 52, 1, 0.45)',
                        color: '#ffddd1',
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
                    background: 'rgba(255,255,255,0.04)',
                    border: '1px solid rgba(255,255,255,0.1)',
                    color: '#e2e8f0',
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
            border: '1px solid rgba(255,255,255,0.08)',
            borderRadius: 14,
            padding: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 700, color: '#cbd5e1' }}>
            LIVE KIOSK NFT SALES & LISTINGS TAPE
          </div>
          {events.length === 0 ? (
            <div style={{ fontSize: 11, color: '#64748b', padding: '8px 0' }}>
              {loadingNfts
                ? 'Scanning Sui Mainnet Kiosk checkpoints…'
                : 'No recent paid Kiosk prints in this checkpoint slice. Toggle "All Kiosk Events" to view 0-SUI game items.'}
            </div>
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
                          : 'rgba(251, 52, 1, 0.18)',
                      color: ev.eventKind === 'SALE' ? '#34d399' : '#ff8d69',
                    }}
                  >
                    {ev.eventKind}
                  </span>
                  <span
                    style={{
                      color: '#e2e8f0',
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
                  <span style={{ fontWeight: 600, color: '#f8fafc' }}>
                    {ev.priceSui} SUI
                  </span>
                  {ev.suiscanTxUrl && (
                    <a
                      href={ev.suiscanTxUrl}
                      target="_blank"
                      rel="noreferrer"
                      style={{ color: '#ff8d69', textDecoration: 'none', fontSize: 10 }}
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
          background: 'rgba(255,255,255,0.03)',
          border: '1px solid rgba(255,255,255,0.08)',
          borderRadius: 14,
          padding: '10px 12px',
        }}
      >
        <div>
          <div style={{ fontSize: 10, color: '#64748b' }}>SUI Oracle (Pyth)</div>
          <div style={{ fontSize: 13, fontWeight: 700, color: '#f8fafc', marginTop: 2 }}>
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
          <div style={{ fontSize: 13, fontWeight: 700, color: '#ff8d69', marginTop: 2 }}>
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
                background: isSel ? 'rgba(251, 52, 1, 0.22)' : 'rgba(255,255,255,0.03)',
                border: isSel
                  ? '1px solid rgba(251, 52, 1, 0.56)'
                  : '1px solid rgba(255,255,255,0.08)',
                color: isSel ? '#fff1ec' : '#94a3b8',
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
                background: active ? 'rgba(251, 52, 1, 0.18)' : 'rgba(255,255,255,0.03)',
                border: active
                  ? '1px solid rgba(251, 52, 1, 0.48)'
                  : '1px solid rgba(255,255,255,0.08)',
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
          border: '1px solid rgba(255,255,255,0.08)',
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
          <div style={{ fontSize: 11, color: '#64748b', padding: 8 }}>
            Loading live Sui DEX pools…
          </div>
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
                    ? 'rgba(251, 52, 1, 0.14)'
                    : 'rgba(5,6,10,0.55)',
                  border: isSelected
                    ? '1px solid rgba(251, 52, 1, 0.48)'
                    : '1px solid rgba(255,255,255,0.05)',
                  borderRadius: 10,
                  padding: '6px 9px',
                  cursor: 'pointer',
                  textAlign: 'left',
                  color: '#f8fafc',
                }}
              >
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700 }}>
                    {p.pairName}{' '}
                    <span style={{ fontSize: 10, fontWeight: 400, color: '#64748b' }}>
                      • {p.dex}
                    </span>
                  </div>
                  <div style={{ fontSize: 10, color: '#94a3b8' }}>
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
          background: 'rgba(255,255,255,0.03)',
          border: '1px solid rgba(255,255,255,0.09)',
          borderRadius: 14,
          padding: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: '#f8fafc' }}>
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
                  background: timeframe === tf ? 'rgba(251, 52, 1, 0.24)' : 'rgba(255,255,255,0.04)',
                  border:
                    timeframe === tf
                      ? '1px solid rgba(251, 52, 1, 0.56)'
                      : '1px solid rgba(255,255,255,0.08)',
                  color: timeframe === tf ? '#fff1ec' : '#94a3b8',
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
          <div style={{ fontSize: 11, color: '#64748b' }}>Computing OHLCV indicators…</div>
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
                <div style={{ fontSize: 12, fontWeight: 700, color: '#f8fafc', marginTop: 1 }}>
                  {ta.rsi14 ?? '—'}{' '}
                  <span style={{ fontSize: 9, color: '#94a3b8' }}>{ta.rsiZone}</span>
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
                <div style={{ fontSize: 11, fontWeight: 600, color: '#cbd5e1', marginTop: 1 }}>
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
                  background: 'linear-gradient(135deg, rgba(251, 52, 1, 0.22), rgba(179, 35, 0, 0.24))',
                  border: '1px solid rgba(251, 52, 1, 0.46)',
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
          background: 'linear-gradient(180deg, rgba(251, 52, 1, 0.09), rgba(33, 6, 0, 0.3))',
          border: '1px solid rgba(251, 52, 1, 0.3)',
          borderRadius: 14,
          padding: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12.5, fontWeight: 700, color: '#f8fafc' }}>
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
                    forecastHorizon === h ? 'rgba(251, 52, 1, 0.24)' : 'rgba(255,255,255,0.04)',
                  border:
                    forecastHorizon === h
                      ? '1px solid rgba(251, 52, 1, 0.56)'
                      : '1px solid rgba(255,255,255,0.08)',
                  color: forecastHorizon === h ? '#fff1ec' : '#94a3b8',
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
                background: 'rgba(255,255,255,0.04)',
                border: '1px solid rgba(255,255,255,0.1)',
                color: '#cbd5e1',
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
          <div style={{ fontSize: 11, color: '#94a3b8' }}>
            Running EWMA volatility, BTC correlation &amp; scenario research…
          </div>
        ) : forecastData?.scenarios ? (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
              {(
                [
                  ['BULL', forecastData.scenarios.bull, '#34d399', 'rgba(52,211,153,0.12)'],
                  ['BASE', forecastData.scenarios.base, '#ff8d69', 'rgba(251, 52, 1, 0.12)'],
                  ['BEAR', forecastData.scenarios.bear, '#f87171', 'rgba(248,113,113,0.12)'],
                ] as const
              ).map(([label, sc, color, bg]) => (
                <div
                  key={label}
                  style={{
                    background: bg,
                    border: '1px solid rgba(255,255,255,0.07)',
                    borderRadius: 9,
                    padding: '6px 7px',
                    fontSize: 10,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', color }}>
                    <strong>{label}</strong>
                    <span>{sc.probabilityPct}%</span>
                  </div>
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: '#f8fafc', marginTop: 2 }}>
                    {formatCompactUsd(sc.targetLowUsd)}–{formatCompactUsd(sc.targetHighUsd)}
                  </div>
                  <div style={{ fontSize: 9.5, color: '#cbd5e1' }}>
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
                color: '#cbd5e1',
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
                <div style={{ fontSize: 10, color: '#cbd5e1', lineHeight: 1.45 }}>
                  <strong style={{ color: '#e2e8f0' }}>Market Observations:</strong>{' '}
                  {forecastData.observedMarketSignals.slice(0, 2).join(' ')}
                </div>
              )}

            {forecastData.catalysts?.[0] && (
              <div style={{ fontSize: 10, color: '#94a3b8', lineHeight: 1.4 }}>
                <strong style={{ color: '#cbd5e1' }}>Research Note:</strong> {forecastData.catalysts[0]}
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
                  border: '1px solid rgba(251, 52, 1, 0.55)',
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
          border: '1px solid rgba(255,255,255,0.08)',
          borderRadius: 14,
          padding: 10,
          display: 'flex',
          flexDirection: 'column',
          gap: 5,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 11, fontWeight: 700, color: '#cbd5e1' }}>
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
              <span style={{ color: '#cbd5e1' }}>
                {Number(t.tokenAmount).toLocaleString('en-US', { maximumFractionDigits: 2 })}{' '}
                {t.baseSymbol}
              </span>
              {t.isWhale && <span title="Whale Trade">🐋</span>}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontWeight: 600, color: '#f8fafc' }}>
                {formatCompactUsd(t.volumeUsd)}
              </span>
              {t.suiscanTxUrl && (
                <a
                  href={t.suiscanTxUrl}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: '#ff8d69', textDecoration: 'none', fontSize: 10 }}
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
