'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStudioTheme } from '../providers';
import { ChainIcon, CryptoAssetEmblem } from './CryptoAssetPickerSheet';

export interface PortfolioAssetRowClient {
  id: string;
  chain: 'sui' | 'stellar' | 'evm' | 'cardano';
  networkLabel: string;
  symbol: string;
  name: string;
  balanceNum: number;
  formattedBalance: string;
  usdPrice: number | null;
  usdValue: number | null;
}

export interface PortfolioOverviewModalProps {
  open: boolean;
  userDisplayName?: string;
  userHandle?: string;
  userAvatarUrl?: string | null;
  totalUsd: number;
  suiTotalUsd: number;
  stellarTotalUsd?: number;
  evmTotalUsd?: number;
  cardanoTotalUsd?: number;
  suiNetworkLabel: string;
  stellarNetworkLabel?: string;
  evmBound?: boolean;
  cardanoBound?: boolean;
  stellarComingSoon?: boolean;
  stellarTestingAssets?: PortfolioAssetRowClient[];
  stellarTestingTotalUsd?: number;
  assets: PortfolioAssetRowClient[];
  loading?: boolean;
  isMobile?: boolean;
  onRefresh?: () => void;
  onOpenDeposit?: () => void;
  onOpenCrossChainSwap?: () => void;
  onOpenVaultSettings?: () => void;
  onAskAiPortfolio?: () => void;
  onClose: () => void;
}

const COINGECKO_PRICE_IDS: Record<string, string> = {
  SUI: 'sui',
  XLM: 'stellar',
  SOL: 'solana',
  ADA: 'cardano',
  BNB: 'binancecoin',
  ETH: 'ethereum',
  POL: 'polygon-ecosystem-token',
  ARB: 'arbitrum',
  USDC: 'usd-coin',
  DBUSDC: 'usd-coin',
  YUSDC: 'usd-coin',
  USDT: 'tether',
  DBUSDT: 'tether',
  PYUSD: 'paypal-usd',
  EURC: 'euro-coin',
  DEEP: 'deepbook-protocol',
  WAL: 'walrus-2',
  CETUS: 'cetus-protocol',
  BLUE: 'bluefin',
  NAVX: 'navi-protocol',
  SCA: 'scallop-2',
  NS: 'suins-token',
  BUCK: 'bucket-protocol-buck-stablecoin',
  SEND: 'suilend',
  AFSUI: 'aftermath-staked-sui',
  HASUI: 'haedal-staked-sui',
  VSUI: 'volo-staked-sui',
  AQUA: 'aquarius',
  SHX: 'stronghold-token',
  LOFI: 'lofi-2',
};

let cachedPrices: Record<string, number> = {
  USDC: 1,
  DBUSDC: 1,
  YUSDC: 1,
  USDT: 1,
  DBUSDT: 1,
  PYUSD: 1,
};
let cachedPricesAt = 0;

/**
 * Lightweight live USD spot price cache (CoinGecko public simple/price) for computing
 * accurate combined multi-chain USD balances across Sui & Stellar.
 */
export function useLiveTokenUsdPrices(enabled = true): Record<string, number> {
  const [prices, setPrices] = useState<Record<string, number>>(cachedPrices);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const load = async () => {
      if (Date.now() - cachedPricesAt < 60_000 && cachedPrices.SUI && cachedPrices.XLM) {
        setPrices(cachedPrices);
        return;
      }
      try {
        const ids = Array.from(new Set(Object.values(COINGECKO_PRICE_IDS))).join(',');
        const res = await fetch(
          `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(ids)}&vs_currencies=usd`,
          { cache: 'no-store' }
        );
        if (!res.ok || cancelled) return;
        const json = (await res.json()) as Record<string, { usd?: number }>;
        const next: Record<string, number> = {
          USDC: 1,
          DBUSDC: 1,
          YUSDC: 1,
          USDT: 1,
          DBUSDT: 1,
          PYUSD: 1,
        };
        for (const [sym, cgId] of Object.entries(COINGECKO_PRICE_IDS)) {
          const v = Number(json?.[cgId]?.usd);
          if (Number.isFinite(v) && v > 0) next[sym] = v;
        }
        cachedPrices = next;
        cachedPricesAt = Date.now();
        if (!cancelled) setPrices(next);
      } catch {
        // non-fatal offline fallback
      }
    };
    void load();
    const timer = setInterval(() => void load(), 90_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [enabled]);

  return prices;
}

export function formatUsdBalance(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '$0.00';
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(2)}M`;
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function PortfolioAssetIcon({ asset }: { asset: PortfolioAssetRowClient }) {
  return (
    <CryptoAssetEmblem
      symbol={asset.symbol}
      chain={asset.chain}
      size={36}
      showChainBadge
    />
  );
}

/**
 * Apple HIG Portfolio Overview Modal (Sui & Stellar non-custodial smart vaults).
 * Locked modal frame height with an internally scrollable inset-grouped asset list
 * so switching filters never causes vertical jump.
 */
export default function PortfolioOverviewModal({
  open,
  userDisplayName = 'Account',
  userHandle,
  userAvatarUrl,
  totalUsd,
  suiTotalUsd,
  stellarTotalUsd = 0,
  suiNetworkLabel,
  stellarNetworkLabel = 'Mainnet',
  stellarComingSoon = false,
  stellarTestingAssets = [],
  stellarTestingTotalUsd = 0,
  assets,
  loading = false,
  isMobile = false,
  onRefresh,
  onOpenDeposit,
  onOpenCrossChainSwap,
  onOpenVaultSettings,
  onAskAiPortfolio,
  onClose,
}: PortfolioOverviewModalProps) {
  const { theme } = useStudioTheme();
  const isDark = theme.isDark;
  const [chainFilter, setChainFilter] = useState<'all' | 'sui' | 'stellar'>('all');
  const [showTestingPreview, setShowTestingPreview] = useState(false);
  const [refreshingSpin, setRefreshingSpin] = useState(false);

  useEffect(() => {
    if (!open) {
      setShowTestingPreview(false);
      return;
    }
    if (typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  // Only show iWallet's two native smart vaults: Sui & Stellar
  const vaultAssets = useMemo(
    () => assets.filter((a) => a.chain === 'sui' || a.chain === 'stellar'),
    [assets]
  );

  const displayTotalUsd = useMemo(() => {
    const combined = (Number.isFinite(suiTotalUsd) ? suiTotalUsd : 0) +
      (Number.isFinite(stellarTotalUsd) ? stellarTotalUsd : 0);
    return combined > 0 ? combined : totalUsd;
  }, [suiTotalUsd, stellarTotalUsd, totalUsd]);

  const activeComingSoonStellar = chainFilter === 'stellar' && stellarComingSoon;

  const filteredAssets = useMemo(() => {
    if (activeComingSoonStellar) {
      if (!showTestingPreview) return [];
      return [...stellarTestingAssets].sort((a, b) => (b.usdValue ?? 0) - (a.usdValue ?? 0));
    }
    const base =
      chainFilter === 'all' ? vaultAssets : vaultAssets.filter((a) => a.chain === chainFilter);
    if (chainFilter === 'stellar' && base.length === 0 && stellarTestingAssets.length > 0) {
      return [...stellarTestingAssets].sort((a, b) => (b.usdValue ?? 0) - (a.usdValue ?? 0));
    }
    return [...base].sort((a, b) => (b.usdValue ?? 0) - (a.usdValue ?? 0));
  }, [
    activeComingSoonStellar,
    vaultAssets,
    chainFilter,
    showTestingPreview,
    stellarTestingAssets,
  ]);

  if (!open || typeof document === 'undefined') return null;

  const handleRefreshClick = () => {
    if (!onRefresh) return;
    setRefreshingSpin(true);
    onRefresh();
    window.setTimeout(() => setRefreshingSpin(false), 650);
  };

  const modal = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Portfolio balances and assets"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: 'fixed',
        inset: 0,
        width: '100vw',
        height: '100dvh',
        zIndex: 99992,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: isMobile ? 14 : 24,
        boxSizing: 'border-box',
      }}
    >
      <style>{`
        @keyframes iwPortfolioSpin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
        @keyframes iwGlassModalIn {
          from { opacity: 0; transform: translate3d(0, 10px, 0) scale(0.97); }
          to { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
        }
        .iw-portfolio-vault-card {
          transition: background-color 160ms var(--hig-ease), border-color 160ms var(--hig-ease), transform 140ms var(--hig-ease);
        }
        .iw-portfolio-vault-card:active {
          transform: scale(0.985);
        }
      `}</style>

      {/* Blurred scrim */}
      <div
        aria-hidden="true"
        onClick={onClose}
        style={{
          position: 'absolute',
          inset: 0,
          background: isDark ? 'rgba(0, 0, 0, 0.58)' : 'rgba(0, 0, 0, 0.24)',
          backdropFilter: 'blur(18px) saturate(150%)',
          WebkitBackdropFilter: 'blur(18px) saturate(150%)',
        }}
      />

      {/* Apple HIG Sheet */}
      <div
        style={{
          position: 'relative',
          zIndex: 1,
          width: '100%',
          maxWidth: 500,
          height: isMobile ? 'min(84dvh, 590px)' : 'min(80dvh, 590px)',
          display: 'flex',
          flexDirection: 'column',
          borderRadius: 26,
          background: 'var(--hig-surface)',
          border: '1px solid var(--hig-separator)',
          boxShadow: 'var(--hig-shadow-sheet)',
          overflow: 'hidden',
          color: 'var(--hig-label)',
          fontFamily: 'var(--iw-font-sans)',
          fontVariantNumeric: 'tabular-nums',
          animation: 'iwGlassModalIn 210ms var(--hig-ease) both',
        }}
      >
        {/* Top Bar */}
        <div
          style={{
            flexShrink: 0,
            padding: '16px 20px 14px',
            borderBottom: '1px solid var(--hig-separator)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
            {userAvatarUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={userAvatarUrl}
                alt={userDisplayName}
                referrerPolicy="no-referrer"
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 9999,
                  objectFit: 'cover',
                  flexShrink: 0,
                }}
              />
            ) : (
              <span
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 9999,
                  background: 'var(--hig-fill-secondary)',
                  color: 'var(--hig-label)',
                  fontSize: 14,
                  fontWeight: 650,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                {userDisplayName.charAt(0).toUpperCase()}
              </span>
            )}
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  fontSize: 15.5,
                  fontWeight: 650,
                  color: 'var(--hig-label)',
                  letterSpacing: '-0.02em',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {userDisplayName}&apos;s Portfolio
              </div>
              {userHandle && (
                <div
                  style={{
                    fontSize: 12,
                    color: 'var(--hig-label-secondary)',
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {userHandle}
                </div>
              )}
            </div>
          </div>

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            {onRefresh && (
              <button
                type="button"
                onClick={handleRefreshClick}
                title="Refresh live balances"
                aria-label="Refresh live balances"
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 9999,
                  border: 'none',
                  background: 'var(--hig-fill-secondary)',
                  color: 'var(--hig-label-secondary)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                }}
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.1"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  style={refreshingSpin ? { animation: 'iwPortfolioSpin 650ms linear' } : undefined}
                >
                  <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                  <polyline points="21 3 21 9 15 9" />
                </svg>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close portfolio"
              style={{
                width: 32,
                height: 32,
                borderRadius: 9999,
                border: 'none',
                background: 'var(--hig-fill-secondary)',
                color: 'var(--hig-label-secondary)',
                cursor: 'pointer',
                fontSize: 19,
                lineHeight: 1,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              ×
            </button>
          </div>
        </div>

        {/* Hero Balance, Actions & 2-Vault Summary */}
        <div
          style={{
            flexShrink: 0,
            padding: '18px 20px 14px',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
          {/* Total Balance + Consistent Apple HIG Pill Actions */}
          <div
            style={{
              display: 'flex',
              alignItems: 'flex-end',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 12,
            }}
          >
            <div>
              <div
                style={{
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: 'var(--hig-label-secondary)',
                  letterSpacing: '0.03em',
                  textTransform: 'uppercase',
                }}
              >
                Total Balance
              </div>
              {loading && vaultAssets.length === 0 ? (
                <div
                  className="iw-shimmer"
                  style={{ width: 136, height: 36, borderRadius: 10, marginTop: 4 }}
                />
              ) : (
                <div
                  style={{
                    fontSize: 34,
                    fontWeight: 720,
                    letterSpacing: '-0.035em',
                    lineHeight: 1.08,
                    color: 'var(--hig-label)',
                    fontVariantNumeric: 'tabular-nums',
                    marginTop: 2,
                  }}
                >
                  {formatUsdBalance(displayTotalUsd)}
                </div>
              )}
            </div>

            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
              {onOpenDeposit && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenDeposit();
                  }}
                  className="iw-hig-btn-primary"
                  style={{
                    minHeight: 36,
                    padding: '0 15px',
                    borderRadius: 9999,
                    fontSize: 13,
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    cursor: 'pointer',
                  }}
                >
                  <span>+ Deposit</span>
                </button>
              )}
              {onOpenCrossChainSwap && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenCrossChainSwap();
                  }}
                  className="iw-hig-btn-secondary"
                  style={{
                    minHeight: 36,
                    padding: '0 14px',
                    borderRadius: 9999,
                    fontSize: 13,
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    cursor: 'pointer',
                  }}
                >
                  <span>Swap</span>
                </button>
              )}
              {onAskAiPortfolio && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onAskAiPortfolio();
                  }}
                  className="iw-hig-btn-secondary"
                  style={{
                    minHeight: 36,
                    padding: '0 14px',
                    borderRadius: 9999,
                    fontSize: 13,
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <span>AI Breakdown</span>
                </button>
              )}
            </div>
          </div>

          {/* 2 Native Smart Vault Cards: Sui & Stellar ONLY */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
              gap: 10,
            }}
          >
            <button
              type="button"
              className="iw-portfolio-vault-card"
              onClick={() => setChainFilter((prev) => (prev === 'sui' ? 'all' : 'sui'))}
              style={{
                padding: '12px 14px',
                borderRadius: 16,
                background:
                  chainFilter === 'sui'
                    ? 'var(--hig-surface-secondary)'
                    : 'var(--hig-fill-secondary)',
                border:
                  chainFilter === 'sui'
                    ? '1.5px solid var(--hig-label)'
                    : '1.5px solid transparent',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                <ChainIcon chain="sui" size={28} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 650, color: 'var(--hig-label)' }}>
                    Sui
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--hig-label-secondary)' }}>
                    {suiNetworkLabel}
                  </div>
                </div>
              </div>
              <span
                style={{
                  fontSize: 14,
                  fontWeight: 680,
                  fontVariantNumeric: 'tabular-nums',
                  color: 'var(--hig-label)',
                  flexShrink: 0,
                }}
              >
                {formatUsdBalance(suiTotalUsd)}
              </span>
            </button>

            <button
              type="button"
              className="iw-portfolio-vault-card"
              onClick={() => setChainFilter((prev) => (prev === 'stellar' ? 'all' : 'stellar'))}
              style={{
                padding: '12px 14px',
                borderRadius: 16,
                background:
                  chainFilter === 'stellar'
                    ? 'var(--hig-surface-secondary)'
                    : 'var(--hig-fill-secondary)',
                border:
                  chainFilter === 'stellar'
                    ? '1.5px solid var(--hig-label)'
                    : '1.5px solid transparent',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                <ChainIcon chain="stellar" size={28} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 650, color: 'var(--hig-label)' }}>
                    Stellar
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--hig-label-secondary)' }}>
                    {stellarNetworkLabel}
                  </div>
                </div>
              </div>
              <span
                style={{
                  fontSize: 14,
                  fontWeight: 680,
                  fontVariantNumeric: 'tabular-nums',
                  color: 'var(--hig-label)',
                  flexShrink: 0,
                }}
              >
                {formatUsdBalance(stellarTotalUsd)}
              </span>
            </button>
          </div>

          {/* Apple HIG Segmented Control: All | Sui | Stellar */}
          <div
            role="tablist"
            aria-label="Filter assets by vault"
            className="iw-hig-segmented"
            style={{ alignSelf: 'flex-start' }}
          >
            {(
              [
                ['all', `All (${vaultAssets.length})`],
                ['sui', 'Sui'],
                ['stellar', 'Stellar'],
              ] as const
            ).map(([id, label]) => {
              const active = chainFilter === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className="iw-hig-segmented-item"
                  data-active={active ? 'true' : 'false'}
                  onClick={() => setChainFilter(id)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    minHeight: 30,
                    padding: '0 12px',
                    fontSize: 12.5,
                    cursor: 'pointer',
                  }}
                >
                  {id === 'sui' && <ChainIcon chain="sui" size={14} />}
                  {id === 'stellar' && <ChainIcon chain="stellar" size={14} />}
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Scrollable Apple Inset-Grouped Asset List */}
        <div
          className="luma-center-scroll"
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            scrollbarGutter: 'stable',
            padding: '0 20px 16px',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          {activeComingSoonStellar && (
            <div
              style={{
                padding: '14px 16px',
                borderRadius: 16,
                background: 'var(--hig-surface-secondary)',
                border: '1px solid var(--hig-separator)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <span style={{ fontSize: 13, fontWeight: 650, color: 'var(--hig-label)' }}>
                  Stellar {stellarNetworkLabel} Preview
                </span>
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 600,
                    padding: '2px 8px',
                    borderRadius: 9999,
                    background: 'var(--hig-fill-secondary)',
                    color: 'var(--hig-label-secondary)',
                  }}
                >
                  Excluded from Mainnet Total
                </span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--hig-label-secondary)', lineHeight: 1.45 }}>
                Your {stellarNetworkLabel} balance is kept separate from your Mainnet total.
              </div>
              {stellarTestingAssets.length > 0 && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    marginTop: 2,
                  }}
                >
                  <span style={{ fontSize: 12, color: 'var(--hig-label-secondary)' }}>
                    {stellarNetworkLabel} balance:{' '}
                    <strong style={{ color: 'var(--hig-label)' }}>
                      {formatUsdBalance(stellarTestingTotalUsd)}
                    </strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowTestingPreview((prev) => !prev)}
                    className="iw-hig-btn-secondary"
                    style={{
                      minHeight: 30,
                      padding: '0 12px',
                      borderRadius: 9999,
                      fontSize: 11.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {showTestingPreview ? 'Hide Assets' : `Show ${stellarNetworkLabel}`}
                  </button>
                </div>
              )}
            </div>
          )}

          {filteredAssets.length === 0 ? (
            !activeComingSoonStellar && (
              <div
                style={{
                  padding: '28px 18px',
                  textAlign: 'center',
                  fontSize: 13,
                  color: 'var(--hig-label-secondary)',
                  borderRadius: 16,
                  background: 'var(--hig-surface-secondary)',
                  border: '1px solid var(--hig-separator)',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 10,
                }}
              >
                <div>
                  No assets in this vault yet. Tap <strong style={{ color: 'var(--hig-label)' }}>+ Deposit</strong> to receive funds in USDC or cross-chain crypto.
                </div>
              </div>
            )
          ) : (
            <div
              style={{
                borderRadius: 16,
                background: 'var(--hig-surface-secondary)',
                border: '1px solid var(--hig-separator)',
                overflow: 'hidden',
              }}
            >
              {filteredAssets.map((asset, idx) => (
                <div
                  key={asset.id}
                  style={{
                    position: 'relative',
                    padding: '12px 15px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                  }}
                >
                  {idx > 0 && (
                    <span
                      aria-hidden="true"
                      style={{
                        position: 'absolute',
                        top: 0,
                        left: 60,
                        right: 0,
                        height: 1,
                        background: 'var(--hig-separator)',
                      }}
                    />
                  )}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
                    <PortfolioAssetIcon asset={asset} />
                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 14,
                          fontWeight: 650,
                          color: 'var(--hig-label)',
                          letterSpacing: '-0.01em',
                        }}
                      >
                        {asset.symbol}
                      </div>
                      <div
                        style={{
                          fontSize: 12,
                          color: 'var(--hig-label-secondary)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {asset.name} · {asset.networkLabel}
                      </div>
                    </div>
                  </div>

                  <div
                    style={{
                      textAlign: 'right',
                      fontVariantNumeric: 'tabular-nums',
                      flexShrink: 0,
                    }}
                  >
                    <div
                      style={{
                        fontSize: 13.5,
                        fontWeight: 650,
                        color: 'var(--hig-label)',
                      }}
                    >
                      {asset.formattedBalance}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--hig-label-secondary)' }}>
                      {asset.usdValue !== null ? formatUsdBalance(asset.usdValue) : '—'}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            flexShrink: 0,
            padding: '13px 20px',
            borderTop: '1px solid var(--hig-separator)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <span style={{ fontSize: 12, color: 'var(--hig-label-secondary)' }}>
            Passkey &amp; ZK Smart Vaults
          </span>
          {onOpenVaultSettings && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenVaultSettings();
              }}
              style={{
                border: 'none',
                background: 'transparent',
                color: 'var(--hig-label)',
                fontSize: 12.5,
                fontWeight: 600,
                cursor: 'pointer',
                padding: '4px 2px',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <span>Manage Limits &amp; Policies</span>
              <span aria-hidden="true">→</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}
