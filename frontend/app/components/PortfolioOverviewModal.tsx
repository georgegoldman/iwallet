'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStudioTheme } from '../providers';
import SolanaLogo from './SolanaLogo';
import StellarLogo from './StellarLogo';
import SuiLogo from './SuiLogo';
import { TokenLogo } from './TokenLogo';

export interface PortfolioAssetRowClient {
  id: string;
  chain: 'sui' | 'stellar' | 'solana' | 'evm' | 'cardano';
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
  solanaTotalUsd: number;
  evmTotalUsd?: number;
  cardanoTotalUsd?: number;
  suiNetworkLabel: string;
  stellarNetworkLabel?: string;
  solanaClusterLabel: string;
  solanaBound?: boolean;
  evmBound?: boolean;
  cardanoBound?: boolean;
  stellarComingSoon?: boolean;
  solanaComingSoon?: boolean;
  stellarTestingAssets?: PortfolioAssetRowClient[];
  stellarTestingTotalUsd?: number;
  solanaTestingAssets?: PortfolioAssetRowClient[];
  solanaTestingTotalUsd?: number;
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
  USDT: 'tether',
  DEEP: 'deepbook-protocol',
  WAL: 'walrus-2',
  JUP: 'jupiter-exchange-solana',
  BONK: 'bonk',
  WIF: 'dogwifcoin',
  JITOSOL: 'jito-staked-sol',
};

let cachedPrices: Record<string, number> = {
  USDC: 1,
  DBUSDC: 1,
  USDT: 1,
};
let cachedPricesAt = 0;

/**
 * Lightweight live USD spot price cache (CoinGecko public simple/price) for computing
 * accurate combined multi-chain USD balances across Sui & Solana.
 */
export function useLiveTokenUsdPrices(enabled = true): Record<string, number> {
  const [prices, setPrices] = useState<Record<string, number>>(cachedPrices);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const load = async () => {
      if (Date.now() - cachedPricesAt < 60_000 && cachedPrices.SUI && cachedPrices.SOL) {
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
        const next: Record<string, number> = { USDC: 1, DBUSDC: 1, USDT: 1 };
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

/**
 * Full-screen blurred Multi-Chain Portfolio Overview Modal (opened from sidebar balance card).
 * Uses a locked modal frame height with an internally scrollable asset list so switching
 * chain filters never shifts or jumps the modal layout.
 */
export default function PortfolioOverviewModal({
  open,
  userDisplayName = 'Account',
  userHandle,
  userAvatarUrl,
  totalUsd,
  suiTotalUsd,
  stellarTotalUsd = 0,
  solanaTotalUsd,
  evmTotalUsd = 0,
  cardanoTotalUsd = 0,
  suiNetworkLabel,
  stellarNetworkLabel = 'Mainnet',
  solanaClusterLabel,
  solanaBound = false,
  evmBound = false,
  cardanoBound = false,
  stellarComingSoon = false,
  solanaComingSoon = false,
  stellarTestingAssets = [],
  stellarTestingTotalUsd = 0,
  solanaTestingAssets = [],
  solanaTestingTotalUsd = 0,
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
  const [chainFilter, setChainFilter] = useState<'all' | 'sui' | 'stellar' | 'solana' | 'evm' | 'cardano'>('all');
  const [showTestingPreview, setShowTestingPreview] = useState<Record<'stellar' | 'solana', boolean>>({
    stellar: false,
    solana: false,
  });
  const [refreshingSpin, setRefreshingSpin] = useState(false);

  useEffect(() => {
    if (!open) {
      setShowTestingPreview({ stellar: false, solana: false });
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

  const activeComingSoonChain: 'stellar' | 'solana' | null =
    chainFilter === 'solana' && solanaComingSoon
      ? 'solana'
      : chainFilter === 'stellar' && stellarComingSoon
        ? 'stellar'
        : null;

  const filteredAssets = useMemo(() => {
    if (activeComingSoonChain) {
      if (!showTestingPreview[activeComingSoonChain]) return [];
      const testBase =
        activeComingSoonChain === 'solana' ? solanaTestingAssets : stellarTestingAssets;
      return [...testBase].sort((a, b) => (b.usdValue ?? 0) - (a.usdValue ?? 0));
    }
    const base =
      chainFilter === 'all' ? assets : assets.filter((a) => a.chain === chainFilter);
    if (
      chainFilter === 'stellar' &&
      base.length === 0 &&
      stellarTestingAssets.length > 0
    ) {
      return [...stellarTestingAssets].sort((a, b) => (b.usdValue ?? 0) - (a.usdValue ?? 0));
    }
    if (
      chainFilter === 'solana' &&
      base.length === 0 &&
      solanaTestingAssets.length > 0
    ) {
      return [...solanaTestingAssets].sort((a, b) => (b.usdValue ?? 0) - (a.usdValue ?? 0));
    }
    return [...base].sort((a, b) => (b.usdValue ?? 0) - (a.usdValue ?? 0));
  }, [
    activeComingSoonChain,
    assets,
    chainFilter,
    showTestingPreview,
    solanaTestingAssets,
    stellarTestingAssets,
  ]);

  if (!open || typeof document === 'undefined') return null;

  const cardBg = 'var(--hig-surface)';
  const cardBorder = 'var(--hig-separator)';
  const subtleBg = 'var(--hig-fill-secondary)';
  const rowBg = 'var(--hig-surface-secondary)';
  const rowBorder = 'var(--hig-separator)';
  const textPrimary = 'var(--hig-label)';
  const textSecondary = 'var(--hig-label-secondary)';
  const activeChipBorder = 'var(--hig-tint-border)';
  const activeChipBg = 'var(--hig-tint-soft)';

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
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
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
          from { opacity: 0; transform: translate3d(0, 10px, 0) scale(0.96); }
          to { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
        }
      `}</style>
      {/* Sibling blurred scrim so the modal card itself achieves genuine liquid-glass refraction */}
      <div
        aria-hidden="true"
        onClick={onClose}
        style={{
          position: 'absolute',
          inset: 0,
          background: isDark ? 'rgba(0, 0, 0, 0.56)' : 'rgba(0, 0, 0, 0.24)',
          backdropFilter: 'blur(16px) saturate(150%)',
          WebkitBackdropFilter: 'blur(16px) saturate(150%)',
        }}
      />
      <div
        style={{
          position: 'relative',
          zIndex: 1,
          width: '100%',
          maxWidth: 520,
          height: isMobile ? 'min(84dvh, 580px)' : 'min(80dvh, 580px)',
          display: 'flex',
          flexDirection: 'column',
          borderRadius: 'var(--hig-radius-xl, 24px)',
          background: cardBg,
          border: `1px solid ${cardBorder}`,
          boxShadow: 'var(--hig-shadow-sheet)',
          overflow: 'hidden',
          color: textPrimary,
          fontFamily: 'var(--iw-font-sans)',
          fontVariantNumeric: 'tabular-nums',
          animation: 'iwGlassModalIn 210ms var(--hig-ease) both',
        }}
      >
        {/* Header (locked height) */}
        <div
          style={{
            flexShrink: 0,
            padding: '16px 20px 13px',
            borderBottom: `1px solid ${rowBorder}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            {userAvatarUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={userAvatarUrl}
                alt={userDisplayName}
                style={{ width: 34, height: 34, borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }}
              />
            ) : (
              <span
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: '50%',
                  background: 'var(--hig-fill-secondary)',
                  color: 'var(--hig-label)',
                  fontSize: 13,
                  fontWeight: 700,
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
              <div style={{ fontSize: 15, fontWeight: 700, color: textPrimary, letterSpacing: '-0.015em' }}>
                {userDisplayName}&apos;s Portfolio
              </div>
              {userHandle && (
                <div
                  style={{
                    fontSize: 11.5,
                    color: textSecondary,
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

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            {onRefresh && (
              <button
                type="button"
                onClick={handleRefreshClick}
                title="Refresh live balances"
                aria-label="Refresh live balances"
                style={{
                  width: 30,
                  height: 30,
                  borderRadius: 9,
                  border: `1px solid ${rowBorder}`,
                  background: 'transparent',
                  color: textSecondary,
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
                  strokeWidth="2"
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
                borderRadius: '50%',
                border: 'none',
                background: 'var(--hig-fill-secondary)',
                color: textSecondary,
                cursor: 'pointer',
                fontSize: 19,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              ×
            </button>
          </div>
        </div>

        {/* Hero Balance & Quick Actions (locked height — never jumps on filter switch) */}
        <div
          style={{
            flexShrink: 0,
            padding: '16px 20px 12px',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
            <div>
              <div style={{ fontSize: 11, fontWeight: 600, color: textSecondary, letterSpacing: '0.04em' }}>
                TOTAL BALANCE
              </div>
              {loading && assets.length === 0 ? (
                <div className="iw-shimmer" style={{ width: 132, height: 32, borderRadius: 8, marginTop: 4 }} />
              ) : (
                <div
                  style={{
                    fontSize: 30,
                    fontWeight: 780,
                    letterSpacing: '-0.03em',
                    lineHeight: 1.12,
                    color: textPrimary,
                    fontVariantNumeric: 'tabular-nums',
                    marginTop: 2,
                  }}
                >
                  {formatUsdBalance(totalUsd)}
                </div>
              )}
            </div>

            <div style={{ display: 'inline-flex', gap: 7, flexWrap: 'wrap' }}>
              {onOpenDeposit && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenDeposit();
                  }}
                  style={{
                    padding: '8px 14px',
                    borderRadius: 10,
                    border: `1px solid ${isDark ? 'rgba(244, 152, 128, 0.32)' : 'rgba(224, 109, 83, 0.24)'}`,
                    background: isDark ? 'rgba(244, 152, 128, 0.22)' : '#ffd9cc',
                    color: isDark ? '#ffe0d6' : '#6e1e08',
                    fontSize: 12.5,
                    fontWeight: 650,
                    cursor: 'pointer',
                    boxShadow: isDark
                      ? '0 4px 12px rgba(0, 0, 0, 0.26)'
                      : '0 3px 10px rgba(224, 109, 83, 0.14)',
                  }}
                >
                  + Deposit
                </button>
              )}
              {onOpenCrossChainSwap && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenCrossChainSwap();
                  }}
                  style={{
                    padding: '8px 12px',
                    borderRadius: 10,
                    border: `1px solid ${rowBorder}`,
                    background: subtleBg,
                    color: textPrimary,
                    fontSize: 12.5,
                    fontWeight: 650,
                    cursor: 'pointer',
                  }}
                >
                  ⇄ Swap
                </button>
              )}
              {onAskAiPortfolio && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onAskAiPortfolio();
                  }}
                  style={{
                    padding: '8px 12px',
                    borderRadius: 10,
                    border: `1px solid ${rowBorder}`,
                    background: 'transparent',
                    color: textPrimary,
                    fontSize: 12.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  AI Breakdown
                </button>
              )}
            </div>
          </div>

          {/* Interactive per-chain summary chips (All Mainnet rails: Sui, Stellar, Solana, EVM, Cardano) */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: isMobile ? 'repeat(2, minmax(0, 1fr))' : 'repeat(3, minmax(0, 1fr))',
              gap: 8,
            }}
          >
            <button
              type="button"
              onClick={() => setChainFilter((prev) => (prev === 'sui' ? 'all' : 'sui'))}
              style={{
                padding: '9px 11px',
                borderRadius: 12,
                background: chainFilter === 'sui' ? activeChipBg : subtleBg,
                border: `1px solid ${chainFilter === 'sui' ? activeChipBorder : 'transparent'}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                cursor: 'pointer',
                textAlign: 'left',
                transition: 'background 150ms ease, border-color 150ms ease',
              }}
            >
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <SuiLogo size={14} variant="brand" />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 11.5, fontWeight: 650, color: textPrimary }}>Sui</div>
                  <div style={{ fontSize: 10, color: textSecondary }}>{suiNetworkLabel}</div>
                </div>
              </div>
              <span
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  fontVariantNumeric: 'tabular-nums',
                  color: textPrimary,
                  flexShrink: 0,
                }}
              >
                {formatUsdBalance(suiTotalUsd)}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setChainFilter((prev) => (prev === 'stellar' ? 'all' : 'stellar'))}
              style={{
                padding: '9px 11px',
                borderRadius: 12,
                background: chainFilter === 'stellar' ? activeChipBg : subtleBg,
                border: `1px solid ${chainFilter === 'stellar' ? activeChipBorder : 'transparent'}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                cursor: 'pointer',
                textAlign: 'left',
                transition: 'background 150ms ease, border-color 150ms ease',
              }}
            >
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <StellarLogo size={14} variant="brand" />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 11.5, fontWeight: 650, color: textPrimary }}>Stellar</div>
                  <div style={{ fontSize: 10, color: textSecondary }}>{stellarNetworkLabel}</div>
                </div>
              </div>
              <span
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  fontVariantNumeric: 'tabular-nums',
                  color: textPrimary,
                  flexShrink: 0,
                }}
              >
                {formatUsdBalance(stellarTotalUsd)}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setChainFilter((prev) => (prev === 'solana' ? 'all' : 'solana'))}
              style={{
                padding: '9px 11px',
                borderRadius: 12,
                background: chainFilter === 'solana' ? activeChipBg : subtleBg,
                border: `1px solid ${chainFilter === 'solana' ? activeChipBorder : 'transparent'}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                cursor: 'pointer',
                textAlign: 'left',
                transition: 'background 150ms ease, border-color 150ms ease',
              }}
            >
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <SolanaLogo width={13} variant="gradient" />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 11.5, fontWeight: 650, color: textPrimary }}>Solana</div>
                  <div style={{ fontSize: 10, color: textSecondary }}>
                    {solanaBound ? solanaClusterLabel : 'Mainnet · $0'}
                  </div>
                </div>
              </div>
              <span
                style={{
                  fontSize: solanaBound ? 12 : 10.5,
                  fontWeight: solanaBound ? 700 : 600,
                  fontVariantNumeric: 'tabular-nums',
                  color: solanaBound ? textPrimary : textSecondary,
                  flexShrink: 0,
                }}
              >
                {solanaBound ? formatUsdBalance(solanaTotalUsd) : 'Not set up'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setChainFilter((prev) => (prev === 'evm' ? 'all' : 'evm'))}
              style={{
                padding: '9px 11px',
                borderRadius: 12,
                background: chainFilter === 'evm' ? activeChipBg : subtleBg,
                border: `1px solid ${chainFilter === 'evm' ? activeChipBorder : 'transparent'}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                cursor: 'pointer',
                textAlign: 'left',
                transition: 'background 150ms ease, border-color 150ms ease',
              }}
            >
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <TokenLogo token="BNB" size={14} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 11.5, fontWeight: 650, color: textPrimary }}>BNB · EVM</div>
                  <div style={{ fontSize: 10, color: textSecondary }}>4 Mainnets</div>
                </div>
              </div>
              <span
                style={{
                  fontSize: evmBound ? 12 : 10.5,
                  fontWeight: evmBound ? 700 : 600,
                  fontVariantNumeric: 'tabular-nums',
                  color: evmBound ? textPrimary : textSecondary,
                  flexShrink: 0,
                }}
              >
                {evmBound ? formatUsdBalance(evmTotalUsd) : 'Not set up'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setChainFilter((prev) => (prev === 'cardano' ? 'all' : 'cardano'))}
              style={{
                padding: '9px 11px',
                borderRadius: 12,
                background: chainFilter === 'cardano' ? activeChipBg : subtleBg,
                border: `1px solid ${chainFilter === 'cardano' ? activeChipBorder : 'transparent'}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                cursor: 'pointer',
                textAlign: 'left',
                transition: 'background 150ms ease, border-color 150ms ease',
              }}
            >
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <TokenLogo token="CARDANO" size={14} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 11.5, fontWeight: 650, color: textPrimary }}>Cardano</div>
                  <div style={{ fontSize: 10, color: textSecondary }}>Mainnet · $0</div>
                </div>
              </div>
              <span
                style={{
                  fontSize: cardanoBound ? 12 : 10.5,
                  fontWeight: cardanoBound ? 700 : 600,
                  fontVariantNumeric: 'tabular-nums',
                  color: cardanoBound ? textPrimary : textSecondary,
                  flexShrink: 0,
                }}
              >
                {cardanoBound ? formatUsdBalance(cardanoTotalUsd) : 'Not set up'}
              </span>
            </button>
          </div>

          {/* Stable Filter Tabs (uniform font-weight eliminates horizontal shift on click) */}
          <div
            role="tablist"
            aria-label="Filter assets by chain"
            style={{
              display: 'inline-flex',
              alignSelf: 'flex-start',
              flexWrap: 'wrap',
              gap: 3,
              padding: 3,
              borderRadius: 10,
              background: subtleBg,
            }}
          >
            {(
              [
                ['all', `All (${assets.length})`],
                ['sui', 'Sui'],
                ['stellar', 'Stellar'],
                ['solana', 'Solana'],
                ['evm', 'EVM'],
                ['cardano', 'Cardano'],
              ] as const
            ).map(([id, label]) => {
              const active = chainFilter === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setChainFilter(id)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '5px 9px',
                    borderRadius: 7.5,
                    border: 'none',
                    outline: 'none',
                    background: active
                      ? isDark
                        ? 'rgba(255, 255, 255, 0.14)'
                        : 'rgba(255, 255, 255, 0.85)'
                      : 'transparent',
                    color: active ? textPrimary : textSecondary,
                    fontSize: 11.5,
                    fontWeight: 600,
                    boxShadow: active
                      ? isDark
                        ? '0 1px 4px rgba(0,0,0,0.4)'
                        : '0 1px 3px rgba(15,23,42,0.08)'
                      : 'none',
                    cursor: 'pointer',
                    transition: 'background 140ms ease, color 140ms ease, box-shadow 140ms ease',
                  }}
                >
                  {id === 'sui' && <SuiLogo size={11} variant="brand" />}
                  {id === 'stellar' && <StellarLogo size={11} variant="brand" />}
                  {id === 'solana' && <SolanaLogo width={11} variant="gradient" />}
                  {id === 'evm' && <TokenLogo token="BNB" size={11} />}
                  {id === 'cardano' && <TokenLogo token="CARDANO" size={11} />}
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Scrollable Asset List (takes remaining locked height — zero modal height jump) */}
        <div
          className="luma-center-scroll"
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            scrollbarGutter: 'stable',
            padding: '2px 20px 14px',
            display: 'flex',
            flexDirection: 'column',
            gap: 7,
          }}
        >
          {activeComingSoonChain && (
            <div
              style={{
                padding: '14px 14px',
                borderRadius: 14,
                background: rowBg,
                border: `1px dashed ${rowBorder}`,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 12.5, fontWeight: 700, color: textPrimary }}>
                  {activeComingSoonChain === 'solana' ? 'Solana' : 'Stellar'} Mainnet — Coming Soon
                </span>
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 650,
                    padding: '2px 7px',
                    borderRadius: 999,
                    background: isDark ? 'rgba(255,255,255,0.1)' : 'rgba(15,23,42,0.08)',
                    color: textSecondary,
                  }}
                >
                  Excluded from Mainnet Total
                </span>
              </div>
              <div style={{ fontSize: 11.5, color: textSecondary, lineHeight: 1.45 }}>
                {activeComingSoonChain === 'solana' ? 'Solana' : 'Stellar'} Mainnet is still in progress on iWallet, so its{' '}
                {activeComingSoonChain === 'solana' ? solanaClusterLabel : stellarNetworkLabel} testing balance is kept separate from your Mainnet total.
              </div>
              {((activeComingSoonChain === 'solana' && solanaTestingAssets.length > 0) ||
                (activeComingSoonChain === 'stellar' && stellarTestingAssets.length > 0)) && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 2 }}>
                  <span style={{ fontSize: 11, color: textSecondary, fontVariantNumeric: 'tabular-nums' }}>
                    {activeComingSoonChain === 'solana' ? solanaClusterLabel : stellarNetworkLabel} testing balance:{' '}
                    <strong style={{ color: textPrimary }}>
                      {formatUsdBalance(
                        activeComingSoonChain === 'solana'
                          ? solanaTestingTotalUsd
                          : stellarTestingTotalUsd
                      )}
                    </strong>
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setShowTestingPreview((prev) => ({
                        ...prev,
                        [activeComingSoonChain]: !prev[activeComingSoonChain],
                      }))
                    }
                    style={{
                      padding: '5px 10px',
                      borderRadius: 8,
                      border: `1px solid ${rowBorder}`,
                      background: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(255,255,255,0.85)',
                      color: textPrimary,
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {showTestingPreview[activeComingSoonChain]
                      ? 'Hide Testing Assets'
                      : `Show ${activeComingSoonChain === 'solana' ? solanaClusterLabel : stellarNetworkLabel} Balance`}
                  </button>
                </div>
              )}
            </div>
          )}

          {filteredAssets.length === 0 ? (
            !activeComingSoonChain && (
              <div
                style={{
                  padding: '24px 16px',
                  textAlign: 'center',
                  fontSize: 12.5,
                  color: textSecondary,
                  borderRadius: 14,
                  border: `1px dashed ${rowBorder}`,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 10,
                }}
              >
                {((chainFilter === 'solana' && !solanaBound) ||
                  (chainFilter === 'evm' && !evmBound) ||
                  (chainFilter === 'cardano' && !cardanoBound)) ? (
                  <>
                    <div>
                      Bind a{' '}
                      <strong style={{ color: textPrimary }}>
                        {chainFilter === 'solana'
                          ? 'Solana'
                          : chainFilter === 'evm'
                            ? 'BNB · EVM'
                            : 'Cardano'}{' '}
                        Mainnet
                      </strong>{' '}
                      address at $0 deployment cost to track live balances here.
                    </div>
                    {onOpenVaultSettings && (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenVaultSettings();
                        }}
                        style={{
                          minHeight: 36,
                          padding: '0 14px',
                          borderRadius: 'var(--hig-radius-pill, 9999px)',
                          border: 'none',
                          background: 'var(--hig-tint)',
                          color: '#ffffff',
                          fontSize: 12.5,
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        Set up in Balances &amp; Limits
                      </button>
                    )}
                  </>
                ) : (
                  <div>
                    No assets detected on this rail yet. Click <strong>+ Deposit</strong> to fund your wallet.
                  </div>
                )}
              </div>
            )
          ) : (
            filteredAssets.map((asset) => (
              <div
                key={asset.id}
                style={{
                  flexShrink: 0,
                  padding: '11px 13px',
                  borderRadius: 13,
                  background: rowBg,
                  border: `1px solid ${rowBorder}`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                  <div
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 10,
                      background: isDark ? 'rgba(255,255,255,0.08)' : '#18181b',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    {asset.chain === 'sui' ? (
                      <SuiLogo size={15} variant="brand" />
                    ) : asset.chain === 'stellar' ? (
                      <StellarLogo size={14} variant="light" />
                    ) : asset.chain === 'evm' ? (
                      <TokenLogo token="BNB" size={15} />
                    ) : asset.chain === 'cardano' ? (
                      <TokenLogo token="CARDANO" size={15} />
                    ) : (
                      <SolanaLogo width={14} variant="gradient" />
                    )}
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13.5, fontWeight: 680, color: textPrimary }}>
                      {asset.symbol}
                    </div>
                    <div
                      style={{
                        fontSize: 11,
                        color: textSecondary,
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
                  <div style={{ fontSize: 13, fontWeight: 700, color: textPrimary }}>
                    {asset.formattedBalance}
                  </div>
                  <div style={{ fontSize: 11, color: textSecondary }}>
                    {asset.usdValue !== null ? formatUsdBalance(asset.usdValue) : '—'}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Footer (locked height) */}
        <div
          style={{
            flexShrink: 0,
            padding: '12px 20px',
            borderTop: `1px solid ${rowBorder}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <span style={{ fontSize: 11, color: textSecondary }}>
            Non-custodial Passkey &amp; ZK Vaults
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
                color: textPrimary,
                fontSize: 12,
                fontWeight: 650,
                cursor: 'pointer',
                padding: '4px 6px',
              }}
            >
              Manage Limits &amp; Policies →
            </button>
          )}
        </div>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}
