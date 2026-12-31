'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getBackendBaseUrl } from '../lib/googleAuth';
import { getCrossChainDisplayLabel } from '../lib/crossChainRefund';
import type { SupportedTokenLogoId } from './TokenLogo';

export interface SupportedCryptoOption {
  /** Stable selection key, e.g. `sui:USDC`, `sol:SOL`, or `eth:USDC:<assetId>` when disambiguated */
  id: string;
  /** Exact NEAR Intents assetId (e.g. `nep141:...`) when hydrated from live catalog */
  assetId?: string;
  symbol: string;
  chain: string;
  chainLabel: string;
  priceUsd: number | null;
  decimals: number;
  contractAddress?: string | null;
  coingeckoId?: string | null;
  /** Official CoinGecko CDN image URL hydrated from backend `/api/near-intents/unified-tokens`. */
  iconUrl?: string | null;
  /** True when token is a Sui ecosystem/meme asset (e.g. LOFI, DEEP, WAL, BLUB) routed via Sui DEX. */
  viaDexFallback?: boolean;
  logoId?: SupportedTokenLogoId;
}

interface RawNearIntentsToken {
  assetId?: string;
  decimals?: number;
  blockchain?: string;
  symbol?: string;
  price?: number | null;
  contractAddress?: string | null;
  coingeckoId?: string | null;
  iconUrl?: string | null;
  viaDexFallback?: boolean;
}

const WEB3ICONS_CDN_BASE =
  'https://cdn.jsdelivr.net/gh/0xa3k5/web3icons@main/packages/core/src/svgs';
const CRYPTOICONS_CDN_BASE =
  'https://cdn.jsdelivr.net/npm/cryptocurrency-icons@0.18.1/svg/color';

/**
 * Verified official international SVG icon URLs for all 39 NEAR Intents blockchains
 * (sourced from `@web3icons/core` full-bleed `background` & `branded` SVGs).
 */
const OFFICIAL_CHAIN_ICON_URLS: Record<string, string> = {
  sui: `${WEB3ICONS_CDN_BASE}/networks/background/sui.svg`,
  stellar: `${WEB3ICONS_CDN_BASE}/networks/background/stellar.svg`,
  sol: `${WEB3ICONS_CDN_BASE}/networks/background/solana.svg`,
  solana: `${WEB3ICONS_CDN_BASE}/networks/background/solana.svg`,
  eth: `${WEB3ICONS_CDN_BASE}/networks/background/ethereum.svg`,
  ethereum: `${WEB3ICONS_CDN_BASE}/networks/background/ethereum.svg`,
  base: `${WEB3ICONS_CDN_BASE}/networks/background/base.svg`,
  arb: `${WEB3ICONS_CDN_BASE}/networks/background/arbitrum-one.svg`,
  arbitrum: `${WEB3ICONS_CDN_BASE}/networks/background/arbitrum-one.svg`,
  pol: `${WEB3ICONS_CDN_BASE}/networks/background/polygon.svg`,
  polygon: `${WEB3ICONS_CDN_BASE}/networks/background/polygon.svg`,
  bsc: `${WEB3ICONS_CDN_BASE}/networks/background/binance-smart-chain.svg`,
  bnb: `${WEB3ICONS_CDN_BASE}/networks/background/binance-smart-chain.svg`,
  btc: `${WEB3ICONS_CDN_BASE}/networks/background/bitcoin.svg`,
  bitcoin: `${WEB3ICONS_CDN_BASE}/networks/background/bitcoin.svg`,
  cardano: `${WEB3ICONS_CDN_BASE}/networks/background/cardano.svg`,
  ada: `${WEB3ICONS_CDN_BASE}/networks/background/cardano.svg`,
  op: `${WEB3ICONS_CDN_BASE}/networks/background/optimism.svg`,
  optimism: `${WEB3ICONS_CDN_BASE}/networks/background/optimism.svg`,
  avax: `${WEB3ICONS_CDN_BASE}/networks/background/avalanche.svg`,
  avalanche: `${WEB3ICONS_CDN_BASE}/networks/background/avalanche.svg`,
  near: `${WEB3ICONS_CDN_BASE}/networks/background/near-protocol.svg`,
  ton: `${WEB3ICONS_CDN_BASE}/networks/background/ton.svg`,
  tron: `${WEB3ICONS_CDN_BASE}/networks/background/tron.svg`,
  trx: `${WEB3ICONS_CDN_BASE}/networks/background/tron.svg`,
  xrp: `${WEB3ICONS_CDN_BASE}/networks/background/xrp.svg`,
  doge: `${WEB3ICONS_CDN_BASE}/tokens/background/DOGE.svg`,
  aptos: `${WEB3ICONS_CDN_BASE}/networks/background/aptos.svg`,
  ltc: `${WEB3ICONS_CDN_BASE}/networks/background/litecoin.svg`,
  bch: `${WEB3ICONS_CDN_BASE}/tokens/background/BCH.svg`,
  zec: `${WEB3ICONS_CDN_BASE}/tokens/background/ZEC.svg`,
  dash: `${WEB3ICONS_CDN_BASE}/tokens/background/DASH.svg`,
  starknet: `${WEB3ICONS_CDN_BASE}/networks/background/starknet.svg`,
  gnosis: `${WEB3ICONS_CDN_BASE}/networks/background/gnosis.svg`,
  scroll: `${WEB3ICONS_CDN_BASE}/networks/background/scroll.svg`,
  bera: `${WEB3ICONS_CDN_BASE}/networks/background/berachain.svg`,
  monad: `${WEB3ICONS_CDN_BASE}/networks/background/monad.svg`,
  xlayer: `${WEB3ICONS_CDN_BASE}/networks/background/x-layer.svg`,
  abs: `${WEB3ICONS_CDN_BASE}/networks/background/abstract.svg`,
  hypercore: `${WEB3ICONS_CDN_BASE}/networks/background/hyper-evm.svg`,
  movement: `${WEB3ICONS_CDN_BASE}/networks/background/movement.svg`,
  aleo: `${WEB3ICONS_CDN_BASE}/tokens/background/ALEO.svg`,
  fogo: `${WEB3ICONS_CDN_BASE}/tokens/background/FOGO.svg`,
  adi: `${WEB3ICONS_CDN_BASE}/tokens/background/ADI.svg`,
  plasma: `${WEB3ICONS_CDN_BASE}/networks/background/plasma.svg`,
  hood: `${WEB3ICONS_CDN_BASE}/networks/branded/robinhood.svg`,
};

/** Canonical symbol aliases so wrapped/bridged variants resolve cleanly to their standard logo. */
const TOKEN_SYMBOL_ALIAS: Record<string, string> = {
  WETH: 'ETH',
  WNEAR: 'NEAR',
  STNEAR: 'NEAR',
  WBTC: 'BTC',
  XBTC: 'BTC',
  'BTC(OMNI)': 'BTC',
  USDT0: 'USDT',
  NRUSDT: 'USDT',
  'NEAR-AUSDT0': 'USDT',
  'USDC.E': 'USDC',
  LAUSDC: 'USDC',
  MWUSDC: 'USDC',
  SUSDC: 'USDC',
  SPARKUSDC: 'USDC',
  STEAKUSDC: 'USDC',
  USDCX: 'USDC',
  XDAI: 'DAI',
  MATIC: 'POL',
  '$WIF': 'WIF',
};

/** Curated priority order for networks in the Apple HIG Network Filter Rail. */
const PRIORITY_CHAIN_ORDER: readonly string[] = [
  'sui',
  'stellar',
  'sol',
  'eth',
  'base',
  'arb',
  'pol',
  'bsc',
  'btc',
  'cardano',
  'op',
  'avax',
  'near',
  'ton',
  'tron',
  'xrp',
  'doge',
  'aptos',
  'ltc',
  'bch',
  'zec',
  'starknet',
  'gnosis',
  'scroll',
  'bera',
  'monad',
  'xlayer',
  'abs',
  'hypercore',
  'movement',
  'dash',
  'aleo',
];

/** Curated popular pairs shown first in the "Popular" section when no chain filter is active. */
const POPULAR_PAIR_KEYS: readonly string[] = [
  'sol:SOL',
  'sol:USDC',
  'eth:ETH',
  'eth:USDC',
  'btc:BTC',
  'base:USDC',
  'arb:USDC',
  'pol:USDC',
  'bsc:BNB',
  'bsc:USDC',
  'cardano:ADA',
  'ton:TON',
  'tron:USDT',
  'tron:TRX',
  'xrp:XRP',
  'near:NEAR',
  'near:wNEAR',
  'avax:AVAX',
  'doge:DOGE',
  'op:USDC',
  'aptos:APT',
  'sui:USDC',
  'sui:SUI',
  'sui:LOFI',
  'sui:DEEP',
  'sui:WAL',
  'stellar:USDC',
  'stellar:XLM',
  'stellar:AQUA',
  'stellar:SHX',
];

/** Instant built-in catalog so the UI never flickers while `/api/near-intents/tokens` hydrates. */
export const FALLBACK_CRYPTO_OPTIONS: readonly SupportedCryptoOption[] = [
  { id: 'sui:USDC', symbol: 'USDC', chain: 'sui', chainLabel: 'Sui', priceUsd: 1, decimals: 6, logoId: 'USDC_SUI' },
  { id: 'sui:SUI', symbol: 'SUI', chain: 'sui', chainLabel: 'Sui', priceUsd: 1.5, decimals: 9, logoId: 'SUI' },
  { id: 'sui:USDT', symbol: 'USDT', chain: 'sui', chainLabel: 'Sui', priceUsd: 1, decimals: 6, logoId: 'USDT' },
  { id: 'stellar:USDC', symbol: 'USDC', chain: 'stellar', chainLabel: 'Stellar', priceUsd: 1, decimals: 7, logoId: 'USDC_STELLAR' },
  { id: 'stellar:XLM', symbol: 'XLM', chain: 'stellar', chainLabel: 'Stellar', priceUsd: 0.2, decimals: 7, logoId: 'XLM' },
  { id: 'sol:SOL', symbol: 'SOL', chain: 'sol', chainLabel: 'Solana', priceUsd: 140, decimals: 9, logoId: 'SOLANA' },
  { id: 'sol:USDC', symbol: 'USDC', chain: 'sol', chainLabel: 'Solana', priceUsd: 1, decimals: 6 },
  { id: 'eth:ETH', symbol: 'ETH', chain: 'eth', chainLabel: 'Ethereum', priceUsd: 2600, decimals: 18 },
  { id: 'eth:USDC', symbol: 'USDC', chain: 'eth', chainLabel: 'Ethereum', priceUsd: 1, decimals: 6 },
  { id: 'btc:BTC', symbol: 'BTC', chain: 'btc', chainLabel: 'Bitcoin', priceUsd: 88000, decimals: 8 },
  { id: 'base:USDC', symbol: 'USDC', chain: 'base', chainLabel: 'Base', priceUsd: 1, decimals: 6 },
  { id: 'arb:USDC', symbol: 'USDC', chain: 'arb', chainLabel: 'Arbitrum', priceUsd: 1, decimals: 6 },
  { id: 'pol:USDC', symbol: 'USDC', chain: 'pol', chainLabel: 'Polygon', priceUsd: 1, decimals: 6 },
  { id: 'bsc:BNB', symbol: 'BNB', chain: 'bsc', chainLabel: 'BNB Chain', priceUsd: 620, decimals: 18, logoId: 'BNB' },
  { id: 'bsc:USDC', symbol: 'USDC', chain: 'bsc', chainLabel: 'BNB Chain', priceUsd: 1, decimals: 18 },
  { id: 'cardano:ADA', symbol: 'ADA', chain: 'cardano', chainLabel: 'Cardano', priceUsd: 0.35, decimals: 6, logoId: 'CARDANO' },
];

const CHAIN_ACCENT_COLORS: Record<string, string> = {
  sui: '#4DA2FF',
  stellar: '#1E293B',
  sol: '#9945FF',
  eth: '#627EEA',
  base: '#0052FF',
  arb: '#28A0F0',
  pol: '#8247E5',
  bsc: '#F0B90B',
  btc: '#F7931A',
  cardano: '#0033AD',
  op: '#FF0420',
  avax: '#E84142',
  near: '#00C08B',
  ton: '#0098EA',
  tron: '#EF0027',
  xrp: '#23292F',
  doge: '#C2A633',
  aptos: '#141619',
  ltc: '#345D9D',
  bch: '#0AC18E',
  zec: '#F4B728',
  starknet: '#29296E',
  gnosis: '#04795B',
  scroll: '#EBC28E',
  bera: '#814625',
  monad: '#836EF9',
  xlayer: '#111111',
  abs: '#00D26A',
  hypercore: '#50D2C1',
  movement: '#FFDA34',
  dash: '#008CE7',
  aleo: '#00C0F9',
};

export function getChainAccentColor(chain: string): string {
  const c = String(chain || '').trim().toLowerCase();
  if (CHAIN_ACCENT_COLORS[c]) return CHAIN_ACCENT_COLORS[c]!;
  let hash = 0;
  for (let i = 0; i < c.length; i += 1) {
    hash = (hash * 31 + c.charCodeAt(i)) | 0;
  }
  const palette = ['#0A84FF', '#30D158', '#BF5AF2', '#FF9F0A', '#64D2FF', '#FF375F', '#5E5CE6'];
  return palette[Math.abs(hash) % palette.length]!;
}

export function resolveSupportedTokenLogoId(
  symbol: string,
  chain: string
): SupportedTokenLogoId | undefined {
  const s = String(symbol || '').trim().toUpperCase();
  const c = String(chain || '').trim().toLowerCase();
  if (s === 'USDC' && c === 'sui') return 'USDC_SUI';
  if (s === 'USDC' && c === 'stellar') return 'USDC_STELLAR';
  if (s === 'SUI' && c === 'sui') return 'SUI';
  if (s === 'XLM' && c === 'stellar') return 'XLM';
  if (s === 'USDT') return 'USDT';
  if (s === 'SOL' && c === 'sol') return 'SOLANA';
  if (s === 'BNB' && c === 'bsc') return 'BNB';
  if ((s === 'ADA' && c === 'cardano') || s === 'CARDANO') return 'CARDANO';
  if (s === 'POL' && c === 'pol') return 'POLYGON';
  if (s === 'ARB' && c === 'arb') return 'ARBITRUM';
  return undefined;
}

/** Build ordered list of standard international icon URLs for a crypto token. */
function getTokenIconCandidates(
  symbol: string,
  chain: string,
  iconUrl?: string | null
): string[] {
  const rawSym = String(symbol || '').trim().toUpperCase();
  const stripped = rawSym.replace(/\(DEPRECATED\)$/i, '').trim();
  const canon = (TOKEN_SYMBOL_ALIAS[stripped] || stripped).replace(/^\$/, '');
  const cleanFile = canon.replace(/[^A-Z0-9_-]/g, '');
  const chainKey = String(chain || '').trim().toLowerCase();

  const candidates: string[] = [];

  // Native chain assets like MON (Monad) or BERA (Berachain) match their official network logo cleanly
  if (canon === 'MON' && OFFICIAL_CHAIN_ICON_URLS.monad) {
    candidates.push(OFFICIAL_CHAIN_ICON_URLS.monad);
  } else if (canon === 'BERA' && OFFICIAL_CHAIN_ICON_URLS.bera) {
    candidates.push(OFFICIAL_CHAIN_ICON_URLS.bera);
  } else if (canon === 'HYPE' && OFFICIAL_CHAIN_ICON_URLS.hypercore) {
    candidates.push(OFFICIAL_CHAIN_ICON_URLS.hypercore);
  }

  // 1. Official international vector SVG from `@web3icons/core` (full-bleed circular-ready)
  if (cleanFile) {
    candidates.push(`${WEB3ICONS_CDN_BASE}/tokens/background/${encodeURIComponent(cleanFile)}.svg`);
  }

  // 2. Official CoinGecko CDN image (hydrated from live `/api/near-intents/tokens` for all 219+ tokens)
  if (iconUrl && /^https:\/\//i.test(iconUrl)) {
    candidates.push(iconUrl);
  }

  // 3. Official `@web3icons/core` branded SVG fallback (for icons without background variant)
  if (cleanFile) {
    candidates.push(`${WEB3ICONS_CDN_BASE}/tokens/branded/${encodeURIComponent(cleanFile)}.svg`);
  }

  // 4. International `cryptocurrency-icons` vector fallback
  if (cleanFile) {
    candidates.push(`${CRYPTOICONS_CDN_BASE}/${encodeURIComponent(cleanFile.toLowerCase())}.svg`);
  }

  // 5. If token symbol equals its native chain name, reuse the chain's official SVG
  const chainUrl = OFFICIAL_CHAIN_ICON_URLS[chainKey];
  if (chainUrl && (canon === chainKey.toUpperCase() || canon === 'ETH' && chainKey === 'eth')) {
    candidates.push(chainUrl);
  }

  return Array.from(new Set(candidates));
}

/** Crisp circular official international blockchain icon (36/39 networks covered with official SVGs). */
export function ChainIcon({
  chain,
  size = 18,
}: {
  chain: string;
  size?: number;
}) {
  const c = String(chain || '').trim().toLowerCase();
  const url = OFFICIAL_CHAIN_ICON_URLS[c] || null;
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [url]);

  if (url && !failed) {
    return (
      <span
        aria-hidden="true"
        style={{
          width: size,
          height: size,
          borderRadius: '50%',
          overflow: 'hidden',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
          background: getChainAccentColor(c),
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={url}
          alt=""
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            display: 'block',
          }}
        />
      </span>
    );
  }

  const label = getCrossChainDisplayLabel(c);
  const initial = label.slice(0, 1).toUpperCase() || '?';
  return (
    <span
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        borderRadius: '50%',
        background: getChainAccentColor(c),
        color: '#FFFFFF',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: Math.max(8, Math.round(size * 0.52)),
        fontWeight: 750,
        lineHeight: 1,
        flexShrink: 0,
      }}
    >
      {initial}
    </span>
  );
}

/**
 * Official international standard crypto emblem with crisp circular chain corner badge
 * (Coinbase / Phantom / MetaMask / Apple Wallet style).
 * Automatically cascades through `@web3icons/core` SVG -> CoinGecko official image ->
 * `cryptocurrency-icons` SVG -> styled monogram (never shows a broken image).
 */
export function CryptoAssetEmblem({
  symbol,
  chain,
  size = 32,
  iconUrl,
  showChainBadge = true,
}: {
  symbol: string;
  chain: string;
  size?: number;
  iconUrl?: string | null;
  logoId?: SupportedTokenLogoId;
  showChainBadge?: boolean;
}) {
  const sym = String(symbol || '').trim().toUpperCase();
  const c = String(chain || '').trim().toLowerCase();
  const chainColor = getChainAccentColor(c);

  const candidates = useMemo(
    () => getTokenIconCandidates(sym, c, iconUrl),
    [sym, c, iconUrl]
  );
  const candidatesKey = candidates.join('|');
  const [candIdx, setCandIdx] = useState(0);

  useEffect(() => {
    setCandIdx(0);
  }, [candidatesKey]);

  const activeUrl = candIdx < candidates.length ? candidates[candIdx] : null;

  // Show the official circular network corner badge on multi-chain tokens (USDC, USDT, ETH on L2s, etc.)
  // while keeping pure native single-chain assets (e.g. BTC on Bitcoin, SUI on Sui, SOL on Solana) clean.
  const isNativeOnHomeChain =
    (sym === 'BTC' && c === 'btc') ||
    (sym === 'ETH' && c === 'eth') ||
    (sym === 'SOL' && c === 'sol') ||
    (sym === 'SUI' && c === 'sui') ||
    (sym === 'XLM' && c === 'stellar') ||
    (sym === 'BNB' && c === 'bsc') ||
    (sym === 'ADA' && c === 'cardano') ||
    (sym === 'POL' && c === 'pol') ||
    (sym === 'TON' && c === 'ton') ||
    (sym === 'TRX' && c === 'tron') ||
    (sym === 'XRP' && c === 'xrp') ||
    (sym === 'DOGE' && c === 'doge') ||
    ((sym === 'NEAR' || sym === 'WNEAR') && c === 'near') ||
    (sym === 'AVAX' && c === 'avax') ||
    (sym === 'APT' && c === 'aptos') ||
    (sym === 'LTC' && c === 'ltc') ||
    (sym === 'BCH' && c === 'bch') ||
    (sym === 'ZEC' && c === 'zec') ||
    (sym === 'DASH' && c === 'dash') ||
    (sym === 'STRK' && c === 'starknet') ||
    (sym === 'BERA' && c === 'bera') ||
    (sym === 'MON' && c === 'monad') ||
    (sym === 'MOVE' && c === 'movement') ||
    (sym === 'ALEO' && c === 'aleo');

  const shouldShowCornerBadge = showChainBadge && size >= 24 && !isNativeOnHomeChain;
  const badgeSize = Math.max(13, Math.round(size * 0.44));

  const initials = sym.replace(/[^A-Z0-9]/g, '').slice(0, 3) || '?';
  const fontSize = Math.max(9, Math.round(size * (initials.length >= 3 ? 0.31 : 0.37)));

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
      {activeUrl ? (
        <span
          style={{
            width: size,
            height: size,
            borderRadius: '50%',
            overflow: 'hidden',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'var(--hig-fill-tertiary, rgba(120, 120, 128, 0.14))',
            boxShadow: 'inset 0 0 0 0.5px rgba(0, 0, 0, 0.08)',
            flexShrink: 0,
          }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={activeUrl}
            alt=""
            width={size}
            height={size}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setCandIdx((i) => i + 1)}
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              display: 'block',
            }}
          />
        </span>
      ) : (
        <span
          aria-hidden="true"
          style={{
            width: size,
            height: size,
            borderRadius: '50%',
            background: `linear-gradient(145deg, ${chainColor}, ${chainColor}cc)`,
            color: '#FFFFFF',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize,
            fontWeight: 720,
            letterSpacing: '-0.03em',
            boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.18)',
            flexShrink: 0,
          }}
        >
          {initials}
        </span>
      )}

      {shouldShowCornerBadge && (
        <span
          aria-hidden="true"
          title={getCrossChainDisplayLabel(c)}
          style={{
            position: 'absolute',
            right: -2,
            bottom: -2,
            width: badgeSize,
            height: badgeSize,
            borderRadius: '50%',
            border: '1.75px solid var(--hig-surface, #ffffff)',
            background: 'var(--hig-surface, #ffffff)',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            overflow: 'hidden',
            boxShadow: '0 1px 3px rgba(0, 0, 0, 0.22)',
          }}
        >
          <ChainIcon chain={c} size={Math.max(10, badgeSize - 3)} />
        </span>
      )}
    </span>
  );
}

/** Shared module-level cache so multiple views share one `/api/near-intents/tokens` fetch. */
let cachedCatalog: SupportedCryptoOption[] | null = null;
let cachedCatalogFetchedAt = 0;
let inflightCatalogPromise: Promise<SupportedCryptoOption[]> | null = null;
const CATALOG_TTL_MS = 120_000;

function mergeLiveTokensWithFallback(rawTokens: RawNearIntentsToken[]): SupportedCryptoOption[] {
  const byKey = new Map<string, SupportedCryptoOption>();
  const pairCounts = new Map<string, number>();

  for (const t of rawTokens) {
    const chain = String(t.blockchain || '').trim().toLowerCase();
    const symbol = String(t.symbol || '').trim();
    if (!chain || !symbol) continue;
    const baseKey = `${chain}:${symbol.toUpperCase()}`;
    pairCounts.set(baseKey, (pairCounts.get(baseKey) || 0) + 1);
  }

  for (const t of rawTokens) {
    const chain = String(t.blockchain || '').trim().toLowerCase();
    const symbol = String(t.symbol || '').trim();
    const assetId = String(t.assetId || '').trim();
    if (!chain || !symbol) continue;

    const symUpper = symbol.toUpperCase();
    const baseKey = `${chain}:${symUpper}`;
    const isDuplicateSymbolOnChain = (pairCounts.get(baseKey) || 0) > 1;
    const id = isDuplicateSymbolOnChain && assetId ? `${baseKey}:${assetId}` : baseKey;
    const priceNum =
      typeof t.price === 'number' && Number.isFinite(t.price) && t.price > 0 ? t.price : null;

    byKey.set(id, {
      id,
      assetId: assetId || undefined,
      symbol,
      chain,
      chainLabel: getCrossChainDisplayLabel(chain),
      priceUsd: priceNum,
      decimals: Number.isFinite(Number(t.decimals)) ? Number(t.decimals) : 6,
      contractAddress: t.contractAddress || null,
      coingeckoId: t.coingeckoId || null,
      iconUrl: t.iconUrl || null,
      viaDexFallback: Boolean(t.viaDexFallback),
      logoId: resolveSupportedTokenLogoId(symbol, chain),
    });
  }

  // Ensure direct Sui/Stellar vault defaults always exist even if temporarily omitted upstream
  for (const fb of FALLBACK_CRYPTO_OPTIONS) {
    const existing = byKey.get(fb.id);
    if (!existing) {
      byKey.set(fb.id, { ...fb });
    } else if (!existing.logoId && fb.logoId) {
      existing.logoId = fb.logoId;
    }
  }

  return Array.from(byKey.values());
}

async function fetchLiveCryptoCatalog(): Promise<SupportedCryptoOption[]> {
  const now = Date.now();
  if (cachedCatalog && now - cachedCatalogFetchedAt < CATALOG_TTL_MS) {
    return cachedCatalog;
  }
  if (inflightCatalogPromise) return inflightCatalogPromise;

  inflightCatalogPromise = (async () => {
    try {
      const base = getBackendBaseUrl();
      let res = await fetch(`${base}/api/near-intents/unified-tokens`, { cache: 'no-store' });
      if (!res.ok) {
        res = await fetch(`${base}/api/near-intents/tokens`, { cache: 'no-store' });
      }
      if (!res.ok) return cachedCatalog || [...FALLBACK_CRYPTO_OPTIONS];
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        tokens?: RawNearIntentsToken[];
      } | null;
      if (json?.ok && Array.isArray(json.tokens) && json.tokens.length > 0) {
        const merged = mergeLiveTokensWithFallback(json.tokens);
        cachedCatalog = merged;
        cachedCatalogFetchedAt = Date.now();
        return merged;
      }
      return cachedCatalog || [...FALLBACK_CRYPTO_OPTIONS];
    } catch {
      return cachedCatalog || [...FALLBACK_CRYPTO_OPTIONS];
    } finally {
      inflightCatalogPromise = null;
    }
  })();

  return inflightCatalogPromise;
}

export function useSupportedCryptoCatalog(): {
  tokens: SupportedCryptoOption[];
  chainCount: number;
  loading: boolean;
} {
  const [tokens, setTokens] = useState<SupportedCryptoOption[]>(
    () => cachedCatalog || [...FALLBACK_CRYPTO_OPTIONS]
  );
  const [loading, setLoading] = useState<boolean>(() => !cachedCatalog);

  useEffect(() => {
    let active = true;
    void fetchLiveCryptoCatalog().then((items) => {
      if (!active) return;
      setTokens(items);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, []);

  const chainCount = useMemo(() => {
    const set = new Set<string>();
    for (const t of tokens) set.add(t.chain);
    return set.size;
  }, [tokens]);

  return { tokens, chainCount, loading };
}

function formatSpotPrice(price: number | null): string | null {
  if (price === null || !Number.isFinite(price) || price <= 0) return null;
  if (price >= 1000) {
    return `$${price.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
  }
  if (price >= 1) {
    return `$${price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (price >= 0.01) {
    return `$${price.toFixed(4)}`;
  }
  return `$${price.toPrecision(3)}`;
}

export interface CryptoAssetPickerSheetProps {
  open: boolean;
  onClose: () => void;
  options: readonly SupportedCryptoOption[];
  selectedId: string;
  onSelect: (option: SupportedCryptoOption) => void;
  /** Optional set of option IDs that settle directly into the recipient's vault (0% bridge). */
  directOptionIds?: ReadonlySet<string>;
  title?: string;
  subtitle?: string;
  /** Optional custom price lookup map (`SYMBOL` -> USD) for fallback when a token has no live price. */
  fallbackUsdPrices?: Record<string, number>;
}

/**
 * Mature Apple HIG All-Chain & Asset Selector Sheet:
 * - Mobile (`<= 600px`): Native iOS bottom sheet with grabber handle, safe-area inset & 16px search bar
 * - Desktop (`> 600px`): Centered macOS/iPadOS liquid-glass modal sheet
 * - Covers all 39+ NEAR Intents chains & 235+ tokens with official standard icons, instant search & network rail
 */
export function CryptoAssetPickerSheet({
  open,
  onClose,
  options,
  selectedId,
  onSelect,
  directOptionIds,
  title = 'Select Currency',
  subtitle,
  fallbackUsdPrices,
}: CryptoAssetPickerSheetProps) {
  const [mounted, setMounted] = useState(false);
  const [search, setSearch] = useState('');
  const [chainFilter, setChainFilter] = useState<string>('all');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) return;
    setSearch('');
    setChainFilter('all');
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  const normalizedQuery = search.trim().toLowerCase();
  const includeDeprecated = normalizedQuery.includes('deprecated');

  const visibleBaseOptions = useMemo(
    () =>
      includeDeprecated
        ? options
        : options.filter((opt) => !/\(deprecated\)/i.test(opt.symbol)),
    [options, includeDeprecated]
  );

  const networkList = useMemo(() => {
    const counts = new Map<string, number>();
    for (const opt of visibleBaseOptions) {
      counts.set(opt.chain, (counts.get(opt.chain) || 0) + 1);
    }
    const orderIdx = new Map(PRIORITY_CHAIN_ORDER.map((c, i) => [c, i]));
    return Array.from(counts.entries())
      .map(([chain, count]) => ({
        chain,
        label: getCrossChainDisplayLabel(chain),
        count,
        rank: orderIdx.has(chain) ? orderIdx.get(chain)! : 999,
      }))
      .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.label.localeCompare(b.label)));
  }, [visibleBaseOptions]);

  const filteredOptions = useMemo(() => {
    const chainRank = new Map(PRIORITY_CHAIN_ORDER.map((c, i) => [c, i]));
    const popRank = new Map(POPULAR_PAIR_KEYS.map((k, i) => [k.toUpperCase(), i]));

    const matches = visibleBaseOptions.filter((opt) => {
      if (chainFilter !== 'all' && opt.chain !== chainFilter) return false;
      if (!normalizedQuery) return true;
      const hay = `${opt.symbol} ${opt.chain} ${opt.chainLabel} ${opt.contractAddress || ''}`.toLowerCase();
      return hay.includes(normalizedQuery);
    });

    return matches.sort((a, b) => {
      if (normalizedQuery) {
        const aExact = a.symbol.toLowerCase() === normalizedQuery ? 0 : 1;
        const bExact = b.symbol.toLowerCase() === normalizedQuery ? 0 : 1;
        if (aExact !== bExact) return aExact - bExact;
        const aChainExact =
          a.chain.toLowerCase() === normalizedQuery || a.chainLabel.toLowerCase() === normalizedQuery
            ? 0
            : 1;
        const bChainExact =
          b.chain.toLowerCase() === normalizedQuery || b.chainLabel.toLowerCase() === normalizedQuery
            ? 0
            : 1;
        if (aChainExact !== bChainExact) return aChainExact - bChainExact;
      }

      const aPop = popRank.get(`${a.chain}:${a.symbol}`.toUpperCase()) ?? 999;
      const bPop = popRank.get(`${b.chain}:${b.symbol}`.toUpperCase()) ?? 999;
      if (aPop !== bPop) return aPop - bPop;

      const aChain = chainRank.get(a.chain) ?? 999;
      const bChain = chainRank.get(b.chain) ?? 999;
      if (aChain !== bChain) return aChain - bChain;

      return a.symbol.localeCompare(b.symbol);
    });
  }, [visibleBaseOptions, chainFilter, normalizedQuery]);

  const sections = useMemo(() => {
    if (normalizedQuery || chainFilter !== 'all') {
      const label =
        chainFilter !== 'all'
          ? `${getCrossChainDisplayLabel(chainFilter)} · ${filteredOptions.length} ${filteredOptions.length === 1 ? 'asset' : 'assets'}`
          : `Results · ${filteredOptions.length}`;
      return [{ id: 'filtered', title: label, items: filteredOptions }];
    }

    const directItems: SupportedCryptoOption[] = [];
    const popularItems: SupportedCryptoOption[] = [];
    const allOtherItems: SupportedCryptoOption[] = [];
    const popSet = new Set(POPULAR_PAIR_KEYS.map((k) => k.toUpperCase()));
    const seenIds = new Set<string>();

    if (directOptionIds && directOptionIds.size > 0) {
      for (const opt of filteredOptions) {
        if (directOptionIds.has(opt.id)) {
          directItems.push(opt);
          seenIds.add(opt.id);
        }
      }
    }

    for (const opt of filteredOptions) {
      if (seenIds.has(opt.id)) continue;
      if (popSet.has(`${opt.chain}:${opt.symbol}`.toUpperCase())) {
        popularItems.push(opt);
        seenIds.add(opt.id);
      }
    }

    for (const opt of filteredOptions) {
      if (seenIds.has(opt.id)) continue;
      allOtherItems.push(opt);
    }

    const out: Array<{ id: string; title: string; items: SupportedCryptoOption[] }> = [];
    if (directItems.length > 0) {
      out.push({ id: 'direct', title: 'Direct to Vault · Zero Bridge', items: directItems });
    }
    if (popularItems.length > 0) {
      out.push({ id: 'popular', title: 'Popular Across Chains', items: popularItems });
    }
    if (allOtherItems.length > 0) {
      out.push({
        id: 'all',
        title: `All Supported Assets (${allOtherItems.length})`,
        items: allOtherItems,
      });
    }
    return out;
  }, [filteredOptions, normalizedQuery, chainFilter, directOptionIds]);

  if (!open || !mounted) return null;

  const computedSubtitle =
    subtitle || `${networkList.length} networks · ${visibleBaseOptions.length} assets`;

  const content = (
    <div
      className="iwcap-scrim"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <style>{`
        .iwcap-scrim,
        .iwcap-scrim *,
        .iwcap-scrim *::before,
        .iwcap-scrim *::after {
          box-sizing: border-box;
        }
        .iwcap-scrim {
          position: fixed;
          inset: 0;
          z-index: 1200;
          background: rgba(0, 0, 0, 0.56);
          backdrop-filter: blur(10px);
          -webkit-backdrop-filter: blur(10px);
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 16px;
          animation: iwcapFadeIn 180ms ease-out;
          font-family: var(--iw-font-sans, -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
          -webkit-font-smoothing: antialiased;
        }
        @keyframes iwcapFadeIn {
          from { opacity: 0; }
          to { opacity: 1; }
        }
        .iwcap-sheet {
          width: min(472px, 100%);
          height: min(640px, 82dvh);
          max-height: 86dvh;
          display: flex;
          flex-direction: column;
          border-radius: 22px;
          background: var(--hig-surface, #1c1c1e);
          border: 1px solid var(--hig-separator, rgba(84, 84, 88, 0.5));
          box-shadow: 0 28px 80px rgba(0, 0, 0, 0.45), 0 2px 10px rgba(0, 0, 0, 0.16);
          color: var(--hig-label, #f5f5f7);
          overflow: hidden;
          animation: iwcapModalIn 220ms cubic-bezier(0.32, 0.72, 0, 1);
        }
        @keyframes iwcapModalIn {
          from { opacity: 0; transform: translateY(10px) scale(0.985); }
          to { opacity: 1; transform: translateY(0) scale(1); }
        }
        .iwcap-grabber-wrap {
          display: none;
          justify-content: center;
          padding: 8px 0 2px;
          flex-shrink: 0;
        }
        .iwcap-grabber {
          width: 36px;
          height: 4.5px;
          border-radius: 9999px;
          background: var(--hig-fill-secondary, rgba(142, 142, 147, 0.45));
        }
        .iwcap-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          padding: 16px 18px 10px;
          flex-shrink: 0;
        }
        .iwcap-title {
          margin: 0;
          font-size: 17px;
          font-weight: 660;
          letter-spacing: -0.022em;
          color: var(--hig-label, #f5f5f7);
          line-height: 1.2;
        }
        .iwcap-sub {
          margin-top: 2px;
          font-size: 12px;
          font-weight: 500;
          color: var(--hig-label-secondary, #a1a1a6);
        }
        .iwcap-close {
          width: 32px;
          height: 32px;
          border-radius: 9999px;
          border: none;
          background: var(--hig-fill-secondary, rgba(118, 118, 128, 0.24));
          color: var(--hig-label-secondary, #a1a1a6);
          display: inline-flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          flex-shrink: 0;
          transition: background 140ms ease, color 140ms ease, transform 120ms ease;
        }
        .iwcap-close:hover {
          background: var(--hig-fill-primary, rgba(118, 118, 128, 0.34));
          color: var(--hig-label, #f5f5f7);
        }
        .iwcap-close:active {
          transform: scale(0.93);
        }
        .iwcap-search-wrap {
          padding: 0 16px 10px;
          flex-shrink: 0;
        }
        .iwcap-search-box {
          display: flex;
          align-items: center;
          gap: 8px;
          min-height: 40px;
          padding: 0 12px;
          border-radius: 12px;
          background: var(--hig-surface-secondary, #2c2c2e);
          border: 1px solid var(--hig-separator, rgba(84, 84, 88, 0.4));
          transition: border-color 150ms ease, box-shadow 150ms ease;
        }
        .iwcap-search-box:focus-within {
          border-color: var(--hig-separator-opaque, rgba(142, 142, 147, 0.55));
          box-shadow: 0 0 0 3px var(--hig-fill-tertiary, rgba(118, 118, 128, 0.14));
        }
        .iwcap-search-input {
          flex: 1;
          min-width: 0;
          border: none;
          outline: none;
          background: transparent;
          color: var(--hig-label, #f5f5f7);
          font-family: inherit;
          font-size: 14.5px;
          font-weight: 480;
        }
        .iwcap-search-input::-webkit-search-decoration,
        .iwcap-search-input::-webkit-search-cancel-button,
        .iwcap-search-input::-webkit-search-results-button,
        .iwcap-search-input::-webkit-search-results-decoration {
          -webkit-appearance: none;
          appearance: none;
          display: none;
        }
        .iwcap-search-input::placeholder {
          color: var(--hig-label-tertiary, #8e8e93);
        }
        .iwcap-search-clear {
          width: 20px;
          height: 20px;
          border-radius: 9999px;
          border: none;
          background: var(--hig-fill-secondary, rgba(142, 142, 147, 0.3));
          color: var(--hig-label, #f5f5f7);
          display: inline-flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          padding: 0;
          flex-shrink: 0;
        }
        .iwcap-rail {
          display: flex;
          align-items: center;
          gap: 6px;
          padding: 2px 16px 12px;
          overflow-x: auto;
          overflow-y: hidden;
          flex-shrink: 0;
          scrollbar-width: none;
          -webkit-overflow-scrolling: touch;
          border-bottom: 1px solid var(--hig-separator, rgba(84, 84, 88, 0.38));
        }
        .iwcap-rail::-webkit-scrollbar {
          display: none;
        }
        .iwcap-chain-pill {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          min-height: 34px;
          padding: 0 11px 0 8px;
          border-radius: 9999px;
          border: 1px solid transparent;
          background: var(--hig-fill-tertiary, rgba(118, 118, 128, 0.16));
          color: var(--hig-label-secondary, #a1a1a6);
          font-family: inherit;
          font-size: 12.5px;
          font-weight: 560;
          white-space: nowrap;
          flex-shrink: 0;
          cursor: pointer;
          transition: background 140ms ease, color 140ms ease, border-color 140ms ease, transform 120ms ease;
        }
        .iwcap-chain-pill[data-all="true"] {
          padding: 0 12px;
        }
        .iwcap-chain-pill:hover {
          background: var(--hig-fill-secondary, rgba(118, 118, 128, 0.26));
          color: var(--hig-label, #f5f5f7);
        }
        .iwcap-chain-pill:active {
          transform: scale(0.96);
        }
        .iwcap-chain-pill[data-active="true"] {
          background: var(--hig-tint-soft, rgba(24, 24, 27, 0.08));
          border-color: var(--hig-tint-border, rgba(24, 24, 27, 0.24));
          color: var(--hig-label, #f5f5f7);
          font-weight: 640;
        }
        .iwcap-list-scroll {
          flex: 1;
          min-height: 0;
          overflow-y: auto;
          overscroll-behavior: contain;
          padding: 12px 16px calc(16px + env(safe-area-inset-bottom, 0px));
          display: flex;
          flex-direction: column;
          gap: 14px;
        }
        .iwcap-section-title {
          font-size: 11.5px;
          font-weight: 640;
          text-transform: uppercase;
          letter-spacing: 0.04em;
          color: var(--hig-label-tertiary, #8e8e93);
          padding: 0 4px 6px;
        }
        .iwcap-group {
          border-radius: 15px;
          background: var(--hig-surface-secondary, #2c2c2e);
          border: 1px solid var(--hig-separator, rgba(84, 84, 88, 0.4));
          overflow: hidden;
        }
        .iwcap-row {
          width: 100%;
          min-height: 56px;
          padding: 9px 13px;
          border: none;
          border-bottom: 1px solid var(--hig-separator, rgba(84, 84, 88, 0.36));
          background: transparent;
          color: var(--hig-label, #f5f5f7);
          font-family: inherit;
          text-align: left;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          cursor: pointer;
          transition: background 120ms ease;
        }
        .iwcap-row:last-child {
          border-bottom: none;
        }
        .iwcap-row:hover {
          background: var(--hig-fill-tertiary, rgba(118, 118, 128, 0.14));
        }
        .iwcap-row[data-selected="true"] {
          background: var(--hig-tint-soft, rgba(24, 24, 27, 0.08));
        }
        .iwcap-row-left {
          display: flex;
          align-items: center;
          gap: 11px;
          min-width: 0;
          flex: 1;
        }
        .iwcap-row-text {
          min-width: 0;
          flex: 1;
        }
        .iwcap-row-sym-line {
          display: flex;
          align-items: center;
          gap: 6px;
          min-width: 0;
        }
        .iwcap-row-sym {
          font-size: 14.5px;
          font-weight: 640;
          letter-spacing: -0.015em;
          color: var(--hig-label, #f5f5f7);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .iwcap-direct-tag {
          font-size: 10.5px;
          font-weight: 640;
          padding: 1.5px 6px;
          border-radius: 9999px;
          background: var(--hig-green-soft, rgba(48, 209, 88, 0.16));
          color: var(--hig-green, #30d158);
          white-space: nowrap;
          flex-shrink: 0;
        }
        .iwcap-row-chain {
          font-size: 12px;
          color: var(--hig-label-secondary, #a1a1a6);
          margin-top: 1px;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .iwcap-row-right {
          display: flex;
          align-items: center;
          gap: 8px;
          flex-shrink: 0;
        }
        .iwcap-row-price {
          font-family: var(--iw-font-mono, ui-monospace, SFMono-Regular, monospace);
          font-size: 12.5px;
          font-weight: 560;
          color: var(--hig-label-secondary, #a1a1a6);
          font-variant-numeric: tabular-nums;
          white-space: nowrap;
        }
        .iwcap-empty {
          padding: 36px 20px;
          text-align: center;
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 10px;
          color: var(--hig-label-secondary, #a1a1a6);
          font-size: 13.5px;
        }
        .iwcap-empty-btn {
          min-height: 36px;
          padding: 0 16px;
          border-radius: 9999px;
          border: 1px solid var(--hig-separator, rgba(84, 84, 88, 0.5));
          background: var(--hig-surface-secondary, #2c2c2e);
          color: var(--hig-label, #f5f5f7);
          font-family: inherit;
          font-size: 13px;
          font-weight: 600;
          cursor: pointer;
        }
        @media (max-width: 600px) {
          .iwcap-scrim {
            align-items: flex-end;
            padding: 0;
          }
          .iwcap-sheet {
            width: 100%;
            height: 84dvh;
            max-height: 88dvh;
            border-radius: 24px 24px 0 0;
            border-bottom: none;
            animation: iwcapSheetUp 260ms cubic-bezier(0.32, 0.72, 0, 1);
          }
          @keyframes iwcapSheetUp {
            from { transform: translateY(100%); }
            to { transform: translateY(0); }
          }
          .iwcap-grabber-wrap {
            display: flex;
          }
          .iwcap-header {
            padding: 6px 16px 10px;
          }
          .iwcap-close {
            width: 34px;
            height: 34px;
          }
          .iwcap-search-box {
            min-height: 44px;
          }
          .iwcap-search-input {
            font-size: 16px;
          }
          .iwcap-chain-pill {
            min-height: 36px;
            padding: 0 12px 0 9px;
            font-size: 13px;
          }
          .iwcap-row {
            min-height: 58px;
          }
        }
        @media (prefers-reduced-motion: reduce) {
          .iwcap-scrim,
          .iwcap-sheet {
            animation: none !important;
          }
        }
      `}</style>

      <div
        className="iwcap-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="iwcap-grabber-wrap" aria-hidden="true">
          <div className="iwcap-grabber" />
        </div>

        <div className="iwcap-header">
          <div style={{ minWidth: 0 }}>
            <h2 className="iwcap-title">{title}</h2>
            <div className="iwcap-sub">{computedSubtitle}</div>
          </div>
          <button
            type="button"
            className="iwcap-close"
            onClick={onClose}
            aria-label="Close currency picker"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="iwcap-search-wrap">
          <div className="iwcap-search-box">
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="var(--hig-label-tertiary, #8e8e93)"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              style={{ flexShrink: 0 }}
            >
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
            <input
              ref={searchInputRef}
              type="search"
              className="iwcap-search-input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search token or network (SOL, TON, Base…)"
              aria-label="Search token or network"
              autoComplete="off"
              spellCheck={false}
            />
            {search && (
              <button
                type="button"
                className="iwcap-search-clear"
                onClick={() => {
                  setSearch('');
                  searchInputRef.current?.focus();
                }}
                aria-label="Clear search"
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
                  <path d="M18 6 6 18M6 6l12 12" />
                </svg>
              </button>
            )}
          </div>
        </div>

        <div className="iwcap-rail" role="tablist" aria-label="Filter by network">
          <button
            type="button"
            role="tab"
            aria-selected={chainFilter === 'all'}
            className="iwcap-chain-pill"
            data-all="true"
            data-active={chainFilter === 'all' ? 'true' : 'false'}
            onClick={() => setChainFilter('all')}
          >
            All Networks
          </button>
          {networkList.map((net) => {
            const active = chainFilter === net.chain;
            return (
              <button
                key={net.chain}
                type="button"
                role="tab"
                aria-selected={active}
                className="iwcap-chain-pill"
                data-active={active ? 'true' : 'false'}
                onClick={() => setChainFilter(net.chain)}
              >
                <ChainIcon chain={net.chain} size={18} />
                <span>{net.label}</span>
              </button>
            );
          })}
        </div>

        <div className="iwcap-list-scroll">
          {filteredOptions.length === 0 ? (
            <div className="iwcap-empty">
              <div>No matching currencies found.</div>
              <button
                type="button"
                className="iwcap-empty-btn"
                onClick={() => {
                  setSearch('');
                  setChainFilter('all');
                }}
              >
                Show all {visibleBaseOptions.length} currencies
              </button>
            </div>
          ) : (
            sections.map((sec) => (
              <div key={sec.id}>
                <div className="iwcap-section-title">{sec.title}</div>
                <div className="iwcap-group" role="listbox" aria-label={sec.title}>
                  {sec.items.map((opt) => {
                    const isSelected = opt.id === selectedId;
                    const isDirect = Boolean(directOptionIds?.has(opt.id));
                    const effectivePrice =
                      opt.priceUsd ??
                      (fallbackUsdPrices ? fallbackUsdPrices[opt.symbol.toUpperCase()] ?? null : null);
                    const priceLabel = formatSpotPrice(effectivePrice);

                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        className="iwcap-row"
                        data-selected={isSelected ? 'true' : 'false'}
                        onClick={() => {
                          onSelect(opt);
                          onClose();
                        }}
                      >
                        <div className="iwcap-row-left">
                          <CryptoAssetEmblem
                            symbol={opt.symbol}
                            chain={opt.chain}
                            iconUrl={opt.iconUrl}
                            size={34}
                          />
                          <div className="iwcap-row-text">
                            <div className="iwcap-row-sym-line">
                              <span className="iwcap-row-sym">{opt.symbol}</span>
                              {isDirect && <span className="iwcap-direct-tag">Direct</span>}
                              {!isDirect && opt.viaDexFallback && (
                                <span
                                  style={{
                                    fontSize: 10.5,
                                    fontWeight: 620,
                                    padding: '1.5px 6px',
                                    borderRadius: 9999,
                                    background: 'var(--hig-tint-soft, rgba(24, 24, 27, 0.08))',
                                    color: 'var(--hig-tint, #18181b)',
                                    whiteSpace: 'nowrap',
                                    flexShrink: 0,
                                  }}
                                >
                                  {opt.chain === 'stellar' ? 'Stellar SDEX' : 'Sui DEX'}
                                </span>
                              )}
                            </div>
                            <div className="iwcap-row-chain">{opt.chainLabel}</div>
                          </div>
                        </div>

                        <div className="iwcap-row-right">
                          {priceLabel && <span className="iwcap-row-price">{priceLabel}</span>}
                          {isSelected && (
                            <svg
                              width="16"
                              height="16"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="var(--hig-tint, #18181b)"
                              strokeWidth="2.8"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              <polyline points="20 6 9 17 4 12" />
                            </svg>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );

  return createPortal(content, document.body);
}

export interface DestinationVaultOption {
  key: string;
  asset: string;
  chain: string;
  label: string;
  chainLabel: string;
  logoId: SupportedTokenLogoId;
}

/**
 * Compact Apple HIG Sheet for choosing the recipient's destination vault & asset (Sui / Stellar).
 */
export function DestinationVaultPickerSheet({
  open,
  onClose,
  recipientHandle,
  options,
  selectedKey,
  onSelect,
}: {
  open: boolean;
  onClose: () => void;
  recipientHandle: string;
  options: readonly DestinationVaultOption[];
  selectedKey: string;
  onSelect: (key: string) => void;
}) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  const grouped = useMemo(() => {
    const sui = options.filter((o) => o.chain === 'sui');
    const stellar = options.filter((o) => o.chain === 'stellar');
    const other = options.filter((o) => o.chain !== 'sui' && o.chain !== 'stellar');
    const out: Array<{ title: string; items: DestinationVaultOption[] }> = [];
    if (sui.length > 0) out.push({ title: 'Sui Vault', items: sui });
    if (stellar.length > 0) out.push({ title: 'Stellar Vault', items: stellar });
    if (other.length > 0) out.push({ title: 'Other Vaults', items: other });
    return out;
  }, [options]);

  if (!open || !mounted) return null;

  return createPortal(
    <div
      className="iwcap-scrim"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <style>{`
        .iwcap-scrim,
        .iwcap-scrim *,
        .iwcap-scrim *::before,
        .iwcap-scrim *::after {
          box-sizing: border-box;
        }
        .iwcap-scrim {
          position: fixed;
          inset: 0;
          z-index: 1200;
          background: rgba(0, 0, 0, 0.56);
          backdrop-filter: blur(10px);
          -webkit-backdrop-filter: blur(10px);
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 16px;
          font-family: var(--iw-font-sans, -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
        }
        .iwcap-vault-sheet {
          width: min(420px, 100%);
          max-height: 80dvh;
          display: flex;
          flex-direction: column;
          border-radius: 22px;
          background: var(--hig-surface, #1c1c1e);
          border: 1px solid var(--hig-separator, rgba(84, 84, 88, 0.5));
          box-shadow: 0 28px 80px rgba(0, 0, 0, 0.45);
          color: var(--hig-label, #f5f5f7);
          overflow: hidden;
        }
        @media (max-width: 600px) {
          .iwcap-scrim {
            align-items: flex-end;
            padding: 0;
          }
          .iwcap-vault-sheet {
            width: 100%;
            border-radius: 24px 24px 0 0;
            border-bottom: none;
          }
        }
      `}</style>
      <div
        className="iwcap-vault-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Destination Vault"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'center',
            padding: '8px 0 2px',
          }}
          aria-hidden="true"
        >
          <div
            style={{
              width: 36,
              height: 4.5,
              borderRadius: 9999,
              background: 'var(--hig-fill-secondary, rgba(142, 142, 147, 0.45))',
            }}
          />
        </div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '10px 18px 12px',
            borderBottom: '1px solid var(--hig-separator, rgba(84, 84, 88, 0.36))',
          }}
        >
          <div>
            <h2 style={{ margin: 0, fontSize: 17, fontWeight: 660, letterSpacing: '-0.02em' }}>
              Destination Vault
            </h2>
            <div style={{ fontSize: 12, color: 'var(--hig-label-secondary, #a1a1a6)', marginTop: 2 }}>
              Choose where {recipientHandle} receives funds
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close destination vault picker"
            style={{
              width: 32,
              height: 32,
              borderRadius: 9999,
              border: 'none',
              background: 'var(--hig-fill-secondary, rgba(118, 118, 128, 0.24))',
              color: 'var(--hig-label-secondary, #a1a1a6)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div
          style={{
            padding: '14px 16px calc(18px + env(safe-area-inset-bottom, 0px))',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
            overflowY: 'auto',
          }}
        >
          {grouped.map((g) => (
            <div key={g.title}>
              <div
                style={{
                  fontSize: 11.5,
                  fontWeight: 640,
                  textTransform: 'uppercase',
                  letterSpacing: '0.04em',
                  color: 'var(--hig-label-tertiary, #8e8e93)',
                  padding: '0 4px 6px',
                }}
              >
                {g.title}
              </div>
              <div
                style={{
                  borderRadius: 15,
                  background: 'var(--hig-surface-secondary, #2c2c2e)',
                  border: '1px solid var(--hig-separator, rgba(84, 84, 88, 0.4))',
                  overflow: 'hidden',
                }}
              >
                {g.items.map((opt, idx) => {
                  const selected = opt.key === selectedKey;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => {
                        onSelect(opt.key);
                        onClose();
                      }}
                      style={{
                        width: '100%',
                        minHeight: 54,
                        padding: '9px 14px',
                        border: 'none',
                        borderTop: idx > 0 ? '1px solid var(--hig-separator, rgba(84, 84, 88, 0.36))' : 'none',
                        background: selected ? 'var(--hig-tint-soft, rgba(24, 24, 27, 0.08))' : 'transparent',
                        color: 'var(--hig-label, #f5f5f7)',
                        fontFamily: 'inherit',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 12,
                        cursor: 'pointer',
                        textAlign: 'left',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
                        <CryptoAssetEmblem
                          symbol={opt.asset}
                          chain={opt.chain}
                          size={34}
                        />
                        <div>
                          <div style={{ fontSize: 14.5, fontWeight: 640, letterSpacing: '-0.015em' }}>
                            {opt.label}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--hig-label-secondary, #a1a1a6)' }}>
                            {opt.chainLabel} Vault
                          </div>
                        </div>
                      </div>
                      {selected && (
                        <svg
                          width="16"
                          height="16"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="var(--hig-tint, #18181b)"
                          strokeWidth="2.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body
  );
}
