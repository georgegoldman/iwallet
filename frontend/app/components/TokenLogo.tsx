'use client';

import React, { useState } from 'react';

export type SupportedTokenLogoId =
  | 'NGN'
  | 'XLM'
  | 'USDC_STELLAR'
  | 'SUI'
  | 'USDC_SUI'
  | 'USDT'
  | 'DEEP'
  | 'WAL'
  | 'CETUS'
  | 'BLUE'
  | 'afSUI'
  | 'haSUI'
  | 'vSUI'
  | 'NAVX'
  | 'SCA'
  | 'NS'
  | 'BUCK'
  | 'SEND'
  | 'SOLANA'
  | 'POLYGON'
  | 'BASE'
  | 'BNB'
  | 'ARBITRUM'
  | 'CARDANO'
  | 'ADA';

export interface SupportedChainMeta {
  id: 'XLM' | 'SUI' | 'SOLANA' | 'POLYGON' | 'BASE' | 'BNB' | 'ARBITRUM' | 'CARDANO';
  label: string;
}

/** Supported multi-chain logos gliding across the hero wave & scroll tracks. */
export const SUPPORTED_CHAIN_LOGOS: readonly SupportedChainMeta[] = [
  { id: 'XLM', label: 'Stellar' },
  { id: 'SUI', label: 'Sui' },
  { id: 'SOLANA', label: 'Solana' },
  { id: 'POLYGON', label: 'Polygon' },
  { id: 'BASE', label: 'Base' },
  { id: 'BNB', label: 'BNB Chain' },
  { id: 'ARBITRUM', label: 'Arbitrum' },
  { id: 'CARDANO', label: 'Cardano' },
] as const;

export interface NearIntentsTokenMeta {
  id: 'XLM' | 'USDC_STELLAR' | 'SUI' | 'USDC_SUI';
  symbol: 'XLM' | 'USDC' | 'SUI';
  chain: 'Stellar' | 'Sui';
  label: string;
}

/**
 * Exact Stellar & Sui token catalog live on NEAR Intents 1Click (`1click.chaindefuser.com/v0/tokens`).
 */
export const NEAR_INTENTS_STELLAR_SUI_TOKENS: readonly NearIntentsTokenMeta[] = [
  { id: 'XLM', symbol: 'XLM', chain: 'Stellar', label: 'XLM · Stellar' },
  { id: 'USDC_STELLAR', symbol: 'USDC', chain: 'Stellar', label: 'USDC · Stellar' },
  { id: 'SUI', symbol: 'SUI', chain: 'Sui', label: 'SUI · Sui' },
  { id: 'USDC_SUI', symbol: 'USDC', chain: 'Sui', label: 'USDC · Sui' },
] as const;

const WEB3ICONS =
  'https://cdn.jsdelivr.net/gh/0xa3k5/web3icons@main/packages/core/src/svgs';

const OFFICIAL_ICON_SOURCES: Partial<Record<SupportedTokenLogoId, string[]>> = {
  SUI: [`${WEB3ICONS}/networks/background/sui.svg`, `${WEB3ICONS}/tokens/background/SUI.svg`],
  XLM: [`${WEB3ICONS}/networks/background/stellar.svg`, `${WEB3ICONS}/tokens/background/XLM.svg`],
  USDC_SUI: [`${WEB3ICONS}/tokens/background/USDC.svg`],
  USDC_STELLAR: [`${WEB3ICONS}/tokens/background/USDC.svg`],
  USDT: [`${WEB3ICONS}/tokens/background/USDT.svg`],
  DEEP: [`${WEB3ICONS}/tokens/background/DEEP.svg`, 'https://assets.coingecko.com/coins/images/38087/small/deep.png'],
  WAL: [`${WEB3ICONS}/tokens/background/WAL.svg`, 'https://assets.coingecko.com/coins/images/54016/small/walrus.jpg'],
  CETUS: [`${WEB3ICONS}/tokens/background/CETUS.svg`, 'https://assets.coingecko.com/coins/images/30256/small/cetus.png'],
  BLUE: [`${WEB3ICONS}/tokens/background/BLUE.svg`, 'https://assets.coingecko.com/coins/images/52651/small/bluefin.jpg'],
  afSUI: [`${WEB3ICONS}/tokens/background/AFSUI.svg`],
  haSUI: [`${WEB3ICONS}/tokens/background/HASUI.svg`],
  vSUI: [`${WEB3ICONS}/tokens/background/VSUI.svg`],
  NAVX: [`${WEB3ICONS}/tokens/background/NAVX.svg`, 'https://assets.coingecko.com/coins/images/35052/small/navi.png'],
  SCA: [`${WEB3ICONS}/tokens/background/SCA.svg`, 'https://assets.coingecko.com/coins/images/35568/small/scallop.png'],
  NS: [`${WEB3ICONS}/tokens/background/NS.svg`, 'https://assets.coingecko.com/coins/images/51555/small/suins.jpg'],
  BUCK: [`${WEB3ICONS}/tokens/background/BUCK.svg`],
  SEND: [`${WEB3ICONS}/tokens/background/SEND.svg`],
  SOLANA: [`${WEB3ICONS}/networks/background/solana.svg`],
  POLYGON: [`${WEB3ICONS}/networks/background/polygon.svg`],
  BASE: [`${WEB3ICONS}/networks/background/base.svg`],
  BNB: [`${WEB3ICONS}/networks/background/binance-smart-chain.svg`],
  ARBITRUM: [`${WEB3ICONS}/networks/background/arbitrum-one.svg`],
  CARDANO: [`${WEB3ICONS}/networks/background/cardano.svg`],
  ADA: [`${WEB3ICONS}/networks/background/cardano.svg`],
};

const CHAIN_BADGE_URLS: Record<'Sui' | 'Stellar', string> = {
  Sui: `${WEB3ICONS}/networks/background/sui.svg`,
  Stellar: `${WEB3ICONS}/networks/background/stellar.svg`,
};

function NairaMark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" style={{ flexShrink: 0, display: 'block' }}>
      <circle cx="16" cy="16" r="16" fill="#059669" />
      <path
        d="M11 23V9l10 14V9M8.5 14h15M8.5 18h15"
        fill="none"
        stroke="#FFFFFF"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function OfficialTokenImage({
  sources,
  size,
  fallbackBg,
  fallbackLabel,
  chainBadge,
}: {
  sources: string[];
  size: number;
  fallbackBg: string;
  fallbackLabel: string;
  chainBadge?: 'Sui' | 'Stellar';
}) {
  const [idx, setIdx] = useState(0);
  const activeSrc = idx < sources.length ? sources[idx] : null;
  const badgeSize = Math.max(10, Math.round(size * 0.42));

  return (
    <span
      aria-hidden="true"
      style={{
        position: 'relative',
        display: 'inline-flex',
        width: size,
        height: size,
        flexShrink: 0,
      }}
    >
      <span
        style={{
          width: size,
          height: size,
          borderRadius: '50%',
          overflow: 'hidden',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: fallbackBg,
          color: '#FFFFFF',
          fontSize: Math.max(9, Math.round(size * 0.36)),
          fontWeight: 700,
          lineHeight: 1,
        }}
      >
        {activeSrc ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={activeSrc}
            alt=""
            width={size}
            height={size}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setIdx((n) => n + 1)}
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              display: 'block',
            }}
          />
        ) : (
          fallbackLabel.slice(0, 3)
        )}
      </span>
      {chainBadge && (
        <span
          title={chainBadge}
          style={{
            position: 'absolute',
            right: -2,
            bottom: -2,
            width: badgeSize,
            height: badgeSize,
            borderRadius: '50%',
            border: '1.5px solid var(--hig-surface, #ffffff)',
            overflow: 'hidden',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: chainBadge === 'Sui' ? '#4DA2FF' : '#0F172A',
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={CHAIN_BADGE_URLS[chainBadge]}
            alt=""
            width={badgeSize}
            height={badgeSize}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
          />
        </span>
      )}
    </span>
  );
}

const FALLBACK_BG: Record<SupportedTokenLogoId, string> = {
  NGN: '#059669',
  SUI: '#4DA2FF',
  XLM: '#0F172A',
  USDC_SUI: '#2775CA',
  USDC_STELLAR: '#2775CA',
  USDT: '#26A17B',
  DEEP: '#1E3A8A',
  WAL: '#0F172A',
  CETUS: '#0E7490',
  BLUE: '#1D4ED8',
  afSUI: '#0284C7',
  haSUI: '#0369A1',
  vSUI: '#4338CA',
  NAVX: '#0284C7',
  SCA: '#1E293B',
  NS: '#6D28D9',
  BUCK: '#EA580C',
  SEND: '#18181B',
  SOLANA: '#111116',
  POLYGON: '#8247E5',
  BASE: '#0052FF',
  BNB: '#F0B90B',
  ARBITRUM: '#213147',
  CARDANO: '#0033AD',
  ADA: '#0033AD',
};

export function TokenLogo({
  token,
  size = 24,
}: {
  token: SupportedTokenLogoId;
  size?: number;
}) {
  if (token === 'NGN') {
    return <NairaMark size={size} />;
  }

  const sources = OFFICIAL_ICON_SOURCES[token] || [];
  const chainBadge =
    token === 'USDC_SUI' ? 'Sui' : token === 'USDC_STELLAR' ? 'Stellar' : undefined;
  const fallbackLabel =
    token === 'USDC_SUI' || token === 'USDC_STELLAR'
      ? 'USDC'
      : token === 'SOLANA'
        ? 'SOL'
        : token === 'POLYGON'
          ? 'POL'
          : token === 'ARBITRUM'
            ? 'ARB'
            : token === 'CARDANO'
              ? 'ADA'
              : token;

  return (
    <OfficialTokenImage
      sources={sources}
      size={size}
      fallbackBg={FALLBACK_BG[token] || '#18181B'}
      fallbackLabel={fallbackLabel}
      chainBadge={chainBadge}
    />
  );
}
