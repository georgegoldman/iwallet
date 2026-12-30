'use client';

import React from 'react';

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

function SuiDropMark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <circle cx="16" cy="16" r="16" fill="#4DA2FF" />
      <path
        d="M16 6.2c-.35 0-.68.18-.88.48l-4.95 7.45a6.85 6.85 0 0 0-1.15 3.82c0 3.86 3.12 7 6.98 7s6.98-3.14 6.98-7a6.85 6.85 0 0 0-1.15-3.82l-4.95-7.45a1.05 1.05 0 0 0-.88-.48zm-3.25 11.75c0-1.18.42-2.25 1.12-3.08.35-.41.97-.36 1.24.1 1.02 1.72 2.48 2.66 4.46 3.04.58.11.86.79.52 1.28a4.75 4.75 0 0 1-3.98 2.13c-1.86 0-3.36-1.56-3.36-3.47z"
        fill="#FFFFFF"
      />
    </svg>
  );
}

function StellarLumenMark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <circle cx="16" cy="16" r="16" fill="#0F172A" />
      <circle cx="16" cy="16" r="15.2" fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="1" />
      <path
        d="M10.4 18.2a6.1 6.1 0 0 1 8.85-7.22l1.82-.93a7.95 7.95 0 0 0-12.56 8.23l-2.06 1.05v2.05l17.9-9.12v-2.06l-13.95 7.1z"
        fill="#FFFFFF"
      />
      <path
        d="M25.55 10.65l-17.9 9.12v2.06l3.27-1.67a7.95 7.95 0 0 0 12.58-7.44l2.05-1.04v-1.03zm-3.92 3.16a6.1 6.1 0 0 1-8.87 7.21l8.87-4.52v-2.69z"
        fill="#FFFFFF"
      />
    </svg>
  );
}

function UsdcCoinMark({
  size = 24,
  chainBadge,
}: {
  size?: number;
  chainBadge?: 'Stellar' | 'Sui';
}) {
  return (
    <span
      style={{
        position: 'relative',
        display: 'inline-flex',
        width: size,
        height: size,
        flexShrink: 0,
      }}
    >
      <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
        <circle cx="16" cy="16" r="16" fill="#2775CA" />
        <path
          d="M12.6 8.4a8.2 8.2 0 0 0 0 15.2M19.4 8.4a8.2 8.2 0 0 1 0 15.2"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth="1.9"
          strokeLinecap="round"
        />
        <path
          d="M16 9.6v12.8M18.6 13.1c0-1.15-1.15-1.95-2.6-1.95s-2.55.8-2.55 1.9c0 1.25 1.15 1.72 2.65 2.02 1.55.3 2.6.82 2.6 2.13 0 1.22-1.15 2.05-2.7 2.05-1.6 0-2.7-.82-2.7-2.02"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth="1.85"
          strokeLinecap="round"
        />
      </svg>
      {chainBadge && (
        <span
          title={`USDC on ${chainBadge}`}
          style={{
            position: 'absolute',
            right: -2,
            bottom: -2,
            width: Math.max(9, Math.round(size * 0.44)),
            height: Math.max(9, Math.round(size * 0.44)),
            borderRadius: '50%',
            border: '1.3px solid #0b0d12',
            overflow: 'hidden',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: chainBadge === 'Sui' ? '#4DA2FF' : '#0F172A',
          }}
        >
          {chainBadge === 'Sui' ? (
            <svg width="65%" height="65%" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M8 1.5l3.6 5.6a4.5 4.5 0 1 1-7.2 0L8 1.5z" fill="#FFFFFF" />
            </svg>
          ) : (
            <svg width="72%" height="72%" viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="8" cy="8" r="3.6" fill="none" stroke="#FFFFFF" strokeWidth="1.4" />
              <line x1="2.5" y1="11" x2="13.5" y2="5" stroke="#FFFFFF" strokeWidth="1.4" />
            </svg>
          )}
        </span>
      )}
    </span>
  );
}

function NairaMark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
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

function UsdtMark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <circle cx="16" cy="16" r="16" fill="#26A17B" />
      <path
        d="M9.5 9.8h13v2.6h-5.1v2.2c3.3.18 5.9.86 5.9 1.66s-2.6 1.48-5.9 1.66v5.28h-2.8v-5.28c-3.3-.18-5.9-.86-5.9-1.66s2.6-1.48 5.9-1.66v-2.2H9.5V9.8z"
        fill="#FFFFFF"
      />
    </svg>
  );
}

export function TokenLogo({
  token,
  size = 24,
}: {
  token: SupportedTokenLogoId;
  size?: number;
}) {
  switch (token) {
    case 'SUI':
      return <SuiDropMark size={size} />;
    case 'XLM':
      return <StellarLumenMark size={size} />;
    case 'USDC_SUI':
      return <UsdcCoinMark size={size} chainBadge="Sui" />;
    case 'USDC_STELLAR':
      return <UsdcCoinMark size={size} chainBadge="Stellar" />;
    case 'NGN':
      return <NairaMark size={size} />;
    case 'USDT':
      return <UsdtMark size={size} />;
    case 'DEEP':
      // DeepBook layered orderbook depth chevrons
      return (
        <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
          <circle cx="16" cy="16" r="16" fill="#1E3A8A" />
          <path d="M9 12.5L16 8.5L23 12.5L16 16.5Z" fill="#60A5FA" />
          <path
            d="M9 17L16 21L23 17M9 21L16 25L23 21"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'WAL':
      // Walrus mint/obsidian geometric emblem
      return (
        <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
          <circle cx="16" cy="16" r="16" fill="#0F172A" />
          <path
            d="M8.5 11.5l3.2 10.5L16 14l4.3 8 3.2-10.5"
            fill="none"
            stroke="#99EFE4"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'CETUS':
      // Cetus cyan ocean fin crest
      return (
        <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
          <circle cx="16" cy="16" r="16" fill="#0E7490" />
          <path
            d="M22.5 12.2a7.2 7.2 0 1 0 0 7.6"
            fill="none"
            stroke="#67E8F9"
            strokeWidth="2.8"
            strokeLinecap="round"
          />
          <circle cx="17.5" cy="16" r="2.2" fill="#FFFFFF" />
        </svg>
      );
    case 'BLUE':
      // Bluefin sharp dorsal wave blade
      return (
        <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
          <circle cx="16" cy="16" r="16" fill="#1D4ED8" />
          <path d="M10 22c1.2-7.2 5.4-12 12.5-13.2-2.2 4.4-2.8 8.4-1.5 13.2H10z" fill="#FFFFFF" />
        </svg>
      );
    case 'afSUI':
      // Aftermath staked drop + ascending prism
      return (
        <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
          <circle cx="16" cy="16" r="16" fill="#0284C7" />
          <path
            d="M16 7.5l6.8 14.5h-3.4l-3.4-7.4-3.4 7.4H9.2L16 7.5z"
            fill="#FFFFFF"
          />
          <circle cx="16" cy="21" r="2" fill="#BAE6FD" />
        </svg>
      );
    case 'haSUI':
      // Haedal liquid wave emblem
      return (
        <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
          <circle cx="16" cy="16" r="16" fill="#0369A1" />
          <path
            d="M10.5 10v12M21.5 10v12M10.5 16c2-2 3.5-2 5.5 0s3.5 2 5.5 0"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'vSUI':
      // Volo crisp V-wing prism
      return (
        <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
          <circle cx="16" cy="16" r="16" fill="#4338CA" />
          <path
            d="M9.5 10.5L16 23l6.5-12.5h-3.2L16 17.2l-3.3-6.7H9.5z"
            fill="#FFFFFF"
          />
        </svg>
      );
    case 'NAVX':
      // NAVI Protocol compass needle
      return (
        <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
          <circle cx="16" cy="16" r="16" fill="#0284C7" />
          <path d="M16 7l3.2 9L16 25l-3.2-9L16 7z" fill="#FFFFFF" />
          <path d="M7 16l9-3.2L25 16l-9 3.2L7 16z" fill="#BAE6FD" opacity="0.8" />
        </svg>
      );
    case 'SCA':
      // Scallop radial shell fan
      return (
        <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
          <circle cx="16" cy="16" r="16" fill="#1E293B" />
          <path
            d="M8.5 19.5a7.5 7.5 0 0 1 15 0H8.5z"
            fill="#60A5FA"
          />
          <path
            d="M16 12v7.5M12.5 13l2 6.5M19.5 13l-2 6.5"
            stroke="#0F172A"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'NS':
      // SuiNS domain badge
      return (
        <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
          <circle cx="16" cy="16" r="16" fill="#6D28D9" />
          <path
            d="M10.5 22V10l11 12V10"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="21.5" cy="21" r="2" fill="#DDD6FE" />
        </svg>
      );
    case 'BUCK':
      // Bucket stablecoin emblem
      return (
        <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
          <circle cx="16" cy="16" r="16" fill="#EA580C" />
          <path
            d="M10.5 11.5h11l-1.6 11h-7.8l-1.6-11z"
            fill="#FFFFFF"
          />
          <path
            d="M12.5 11.5a3.5 3.5 0 0 1 7 0"
            fill="none"
            stroke="#FED7AA"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'SEND':
      // Suilend / SEND crisp paper-plane arrow
      return (
        <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
          <circle cx="16" cy="16" r="16" fill="#FB3401" />
          <path
            d="M8.5 15.8l14.5-6-5.2 14.5-2.6-5.6-6.7-2.9z"
            fill="#FFFFFF"
          />
        </svg>
      );
    case 'SOLANA':
      return (
        <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
          <defs>
            <linearGradient id="iwSolGrad" x1="8" y1="24" x2="24" y2="8" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#9945FF" />
              <stop offset="55%" stopColor="#43B4CA" />
              <stop offset="100%" stopColor="#14F195" />
            </linearGradient>
          </defs>
          <circle cx="16" cy="16" r="16" fill="#111116" />
          <path d="M9.0 12.0 L11.4 9.5 L23.0 9.5 L20.6 12.0 Z" fill="url(#iwSolGrad)" />
          <path d="M9.0 14.8 L20.6 14.8 L23.0 17.3 L11.4 17.3 Z" fill="url(#iwSolGrad)" />
          <path d="M9.0 22.5 L11.4 20.0 L23.0 20.0 L20.6 22.5 Z" fill="url(#iwSolGrad)" />
        </svg>
      );
    case 'POLYGON':
      return (
        <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
          <circle cx="16" cy="16" r="16" fill="#8247E5" />
          <path
            d="M14.1 13.3 L11.2 11.6 L8.3 13.3 L8.3 16.7 L11.2 18.4 L14.1 16.7 L17.9 14.4 L20.8 12.7 L23.7 14.4 L23.7 17.8 L20.8 19.5 L17.9 17.8"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="2.35"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'BASE':
      return (
        <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
          <circle cx="16" cy="16" r="16" fill="#0052FF" />
          <circle cx="16" cy="16" r="8.6" fill="#FFFFFF" />
          <rect x="7.1" y="14.8" width="9.2" height="2.4" fill="#0052FF" />
        </svg>
      );
    case 'BNB':
      return (
        <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
          <circle cx="16" cy="16" r="16" fill="#F0B90B" />
          <path d="M16 7.4 L20.6 12.0 L18.7 13.9 L16 11.2 L13.3 13.9 L11.4 12.0 Z" fill="#FFFFFF" />
          <path d="M16 24.6 L20.6 20.0 L18.7 18.1 L16 20.8 L13.3 18.1 L11.4 20.0 Z" fill="#FFFFFF" />
          <path d="M16 13.6 L18.4 16 L16 18.4 L13.6 16 Z" fill="#FFFFFF" />
          <path d="M9.6 13.6 L12.0 16 L9.6 18.4 L7.2 16 Z" fill="#FFFFFF" />
          <path d="M22.4 13.6 L24.8 16 L22.4 18.4 L20.0 16 Z" fill="#FFFFFF" />
        </svg>
      );
    case 'ARBITRUM':
      return (
        <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
          <circle cx="16" cy="16" r="16" fill="#213147" />
          <path
            d="M16 6.8 L23.8 11.3 L23.8 20.7 L16 25.2 L8.2 20.7 L8.2 11.3 Z"
            fill="none"
            stroke="#96BEDC"
            strokeWidth="1.45"
            strokeLinejoin="round"
          />
          <path d="M11.3 20.3 L14.9 11.1 L17.3 11.1 L13.7 20.3 Z" fill="#FFFFFF" />
          <path d="M16.1 16.5 L18.2 11.1 L20.3 11.1 L17.4 18.7 L18.5 21.1 L16.2 21.1 Z" fill="#12AAFF" />
          <path d="M18.9 17.0 L20.7 12.6 L22.0 15.4 L20.1 20.1 Z" fill="#12AAFF" />
        </svg>
      );
    case 'CARDANO':
    case 'ADA':
      // Official Cardano concentric 6-fold radial starburst dots on #0033AD
      return (
        <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
          <circle cx="16" cy="16" r="16" fill="#0033AD" />
          {/* Inner hexagon ring (6 large dots) */}
          <circle cx="16" cy="12" r="1.55" fill="#FFFFFF" />
          <circle cx="19.46" cy="14" r="1.55" fill="#FFFFFF" />
          <circle cx="19.46" cy="18" r="1.55" fill="#FFFFFF" />
          <circle cx="16" cy="20" r="1.55" fill="#FFFFFF" />
          <circle cx="12.54" cy="18" r="1.55" fill="#FFFFFF" />
          <circle cx="12.54" cy="14" r="1.55" fill="#FFFFFF" />
          {/* Mid radial ring (6 medium dots) */}
          <circle cx="16" cy="8.2" r="1.05" fill="#FFFFFF" />
          <circle cx="22.75" cy="12.1" r="1.05" fill="#FFFFFF" />
          <circle cx="22.75" cy="19.9" r="1.05" fill="#FFFFFF" />
          <circle cx="16" cy="23.8" r="1.05" fill="#FFFFFF" />
          <circle cx="9.25" cy="19.9" r="1.05" fill="#FFFFFF" />
          <circle cx="9.25" cy="12.1" r="1.05" fill="#FFFFFF" />
          {/* Outer offset ring (6 fine dots) */}
          <circle cx="20.4" cy="9.4" r="0.82" fill="#FFFFFF" opacity="0.92" />
          <circle cx="24.2" cy="16" r="0.82" fill="#FFFFFF" opacity="0.92" />
          <circle cx="20.4" cy="22.6" r="0.82" fill="#FFFFFF" opacity="0.92" />
          <circle cx="11.6" cy="22.6" r="0.82" fill="#FFFFFF" opacity="0.92" />
          <circle cx="7.8" cy="16" r="0.82" fill="#FFFFFF" opacity="0.92" />
          <circle cx="11.6" cy="9.4" r="0.82" fill="#FFFFFF" opacity="0.92" />
        </svg>
      );
  }
}
