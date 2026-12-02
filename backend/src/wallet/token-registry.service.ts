import { Injectable } from '@nestjs/common';
import { gasStationClient } from '../gas-station/gas-station.service.js';
import { DEEPBOOK_TESTNET_COINS } from '../deepbook/deepbook.service.js';
import { getAllLaunchedTokens, getLatestLaunchedToken } from '../db.js';

export type SuiNetworkName = 'testnet' | 'mainnet';

export interface ResolvedTokenMetadata {
  coinType: string;
  symbol: string;
  name: string;
  decimals: number;
  iconUrl: string | null;
  verified: boolean;
  network: SuiNetworkName;
  source: 'canonical' | 'launchpad_db' | 'cetus_list' | 'aftermath_list' | 'sui_rpc';
  aliases?: string[];
}

export function getActiveSuiNetwork(): SuiNetworkName {
  const raw = String(process.env.SUI_NETWORK || 'testnet').trim().toLowerCase();
  return raw === 'mainnet' ? 'mainnet' : 'testnet';
}

const CANONICAL_TESTNET_TOKENS: ResolvedTokenMetadata[] = [
  {
    coinType: '0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI',
    symbol: 'SUI',
    name: 'Sui',
    decimals: 9,
    iconUrl: 'https://assets.coingecko.com/coins/images/26375/small/sui_asset.jpeg',
    verified: true,
    network: 'testnet',
    source: 'canonical',
    aliases: ['0x2::sui::SUI'],
  },
  {
    coinType: '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC',
    symbol: 'USDC',
    name: 'USD Coin (Testnet Circle)',
    decimals: 6,
    iconUrl: 'https://assets.coingecko.com/coins/images/6319/small/usdc.png',
    verified: true,
    network: 'testnet',
    source: 'canonical',
  },
  ...Object.entries(DEEPBOOK_TESTNET_COINS)
    .filter(([sym]) => sym !== 'SUI')
    .map(([sym, meta]) => ({
      coinType: meta.type,
      symbol: sym,
      name: `${sym} (DeepBook Testnet)`,
      decimals: meta.decimals,
      iconUrl: null,
      verified: true,
      network: 'testnet' as const,
      source: 'canonical' as const,
    })),
];

const CANONICAL_MAINNET_TOKENS: ResolvedTokenMetadata[] = [
  {
    coinType: '0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI',
    symbol: 'SUI',
    name: 'Sui',
    decimals: 9,
    iconUrl: 'https://assets.coingecko.com/coins/images/26375/small/sui_asset.jpeg',
    verified: true,
    network: 'mainnet',
    source: 'canonical',
    aliases: ['0x2::sui::SUI'],
  },
  {
    coinType: '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC',
    symbol: 'USDC',
    name: 'USD Coin (Native Sui)',
    decimals: 6,
    iconUrl: 'https://assets.coingecko.com/coins/images/6319/small/usdc.png',
    verified: true,
    network: 'mainnet',
    source: 'canonical',
  },
  {
    coinType: '0xdeeb7a4662eec9f2f3def03fb937a663dddaa2e215b8078a284d026b794ff9f7::deep::DEEP',
    symbol: 'DEEP',
    name: 'DeepBook Protocol',
    decimals: 6,
    iconUrl: null,
    verified: true,
    network: 'mainnet',
    source: 'canonical',
  },
  {
    coinType: '0x06864a6f921804860930db6ddbe2e16acdf8504495ea7481637a1c8b9a8fe54b::cetus::CETUS',
    symbol: 'CETUS',
    name: 'Cetus Protocol',
    decimals: 9,
    iconUrl: null,
    verified: true,
    network: 'mainnet',
    source: 'canonical',
  },
  {
    coinType: '0xf325ce1300e8dac124071d3152c5c5ee6174914f8bc2161e88329cf579246efc::afsui::AFSUI',
    symbol: 'afSUI',
    name: 'Aftermath Staked SUI',
    decimals: 9,
    iconUrl: null,
    verified: true,
    network: 'mainnet',
    source: 'canonical',
  },
  {
    coinType: '0xbde4ba4c2e274a60ce15c1cfff9e5c42e41654ac8b6d906a57efa4bd3c29f47d::hasui::HASUI',
    symbol: 'haSUI',
    name: 'Haedal Staked SUI',
    decimals: 9,
    iconUrl: null,
    verified: true,
    network: 'mainnet',
    source: 'canonical',
  },
  {
    coinType: '0x356a26eb9e012a68958082340d4c4116e7f55615cf27affcff209cf0ae544f59::wal::WAL',
    symbol: 'WAL',
    name: 'Walrus',
    decimals: 9,
    iconUrl: null,
    verified: true,
    network: 'mainnet',
    source: 'canonical',
  },
  {
    coinType: '0x375f70cf2ae4c00bf37117d0c15a2c77475e884d772145d7eb89589a0c7f578e::usdt::USDT',
    symbol: 'USDT',
    name: 'Tether USD',
    decimals: 6,
    iconUrl: null,
    verified: true,
    network: 'mainnet',
    source: 'canonical',
  },
];

export function normalizeMoveCoinType(raw: string): string {
  const s = String(raw || '').trim();
  const parts = s.split('::');
  if (parts.length !== 3) return s;
  const addrHex = parts[0]!.replace(/^0x/i, '').toLowerCase();
  if (!/^[0-9a-f]+$/.test(addrHex)) return s;
  const padded = `0x${addrHex.padStart(64, '0')}`;
  return `${padded}::${parts[1]}::${parts[2]}`;
}

export function isMoveCoinTypeString(raw: string): boolean {
  return /^0x[0-9a-fA-F]{1,64}::[A-Za-z_][A-Za-z0-9_]*::[A-Za-z_][A-Za-z0-9_]*$/.test(
    String(raw || '').trim()
  );
}

export interface TokenRegistryDeps {
  fetchRpcCoinMetadata?: (
    coinType: string
  ) => Promise<{ symbol?: string; name?: string; decimals?: number; iconUrl?: string | null } | null>;
  fetchExternalList?: (url: string) => Promise<any>;
  lookupLaunchedToken?: (query: string) => Promise<{
    symbol?: string;
    name?: string;
    coin_type?: string;
    image_url?: string | null;
  } | null>;
  getNetwork?: () => SuiNetworkName;
}

const EXTERNAL_LIST_TTL_MS = 15 * 60_000;

@Injectable()
export class TokenRegistryService {
  private readonly deps: TokenRegistryDeps;
  private externalCache: { network: SuiNetworkName; loadedAt: number; tokens: ResolvedTokenMetadata[] } | null =
    null;

  constructor(deps: TokenRegistryDeps = {}) {
    this.deps = deps;
  }

  getNetwork(): SuiNetworkName {
    return this.deps.getNetwork ? this.deps.getNetwork() : getActiveSuiNetwork();
  }

  listCanonicalTokens(network = this.getNetwork()): ResolvedTokenMetadata[] {
    return network === 'mainnet' ? [...CANONICAL_MAINNET_TOKENS] : [...CANONICAL_TESTNET_TOKENS];
  }

  private async loadExternalVerifiedTokens(network: SuiNetworkName): Promise<ResolvedTokenMetadata[]> {
    if (
      this.externalCache &&
      this.externalCache.network === network &&
      Date.now() - this.externalCache.loadedAt < EXTERNAL_LIST_TTL_MS
    ) {
      return this.externalCache.tokens;
    }

    const tokens: ResolvedTokenMetadata[] = [];
    const fetchJson =
      this.deps.fetchExternalList ||
      (async (url: string) => {
        const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
        if (!res.ok) return null;
        return res.json();
      });

    // Only query external verified token lists when mainnet or custom fetch injected (avoids flaky Testnet URLs)
    if (network === 'mainnet' || this.deps.fetchExternalList) {
      const cetusUrl =
        process.env.CETUS_TOKEN_LIST_URL ||
        'https://api-sui.cetus.zone/v2/sui/coins_info';
      try {
        const payload = await fetchJson(cetusUrl);
        const list = Array.isArray(payload?.data?.list)
          ? payload.data.list
          : Array.isArray(payload?.data)
            ? payload.data
            : Array.isArray(payload)
              ? payload
              : [];
        for (const item of list) {
          const coinType = String(item?.coin_type || item?.coinType || item?.address || '').trim();
          const symbol = String(item?.symbol || '').trim();
          const decimals = Number(item?.decimals);
          if (!isMoveCoinTypeString(coinType) || !symbol || !Number.isFinite(decimals)) continue;
          tokens.push({
            coinType: normalizeMoveCoinType(coinType),
            symbol,
            name: String(item?.name || symbol),
            decimals,
            iconUrl: item?.logo_url || item?.iconUrl || null,
            verified: Boolean(item?.is_verified ?? item?.verified ?? true),
            network,
            source: 'cetus_list',
          });
        }
      } catch {
        // Non-fatal fallback
      }
    }

    this.externalCache = { network, loadedAt: Date.now(), tokens };
    return tokens;
  }

  /**
   * Resolves ANY ticker (`SUI`, `USDC`, `afSUI`, `$GOLDMAN`) or arbitrary Move `Coin<T>`
   * type tag (`0x...::module::COIN`) to verified canonical metadata before building a PTB.
   */
  async resolveTokenMetadata(
    query: string,
    opts?: { network?: SuiNetworkName }
  ): Promise<ResolvedTokenMetadata> {
    const clean = String(query || '').trim();
    if (!clean) {
      throw new Error('Token symbol or Move coinType is required.');
    }
    const network = opts?.network || this.getNetwork();
    const isCoinType = isMoveCoinTypeString(clean);
    const normType = isCoinType ? normalizeMoveCoinType(clean) : null;
    const normSym = clean.replace(/^\$/, '').toUpperCase();

    // 1. Canonical network registry
    const canonical = this.listCanonicalTokens(network);
    for (const item of canonical) {
      if (normType) {
        if (
          normalizeMoveCoinType(item.coinType) === normType ||
          (item.aliases || []).some((a) => normalizeMoveCoinType(a) === normType)
        ) {
          return item;
        }
      } else if (item.symbol.toUpperCase() === normSym) {
        return item;
      }
    }

    // 2. Platform launched tokens in Supabase
    try {
      const launched = this.deps.lookupLaunchedToken
        ? await this.deps.lookupLaunchedToken(clean)
        : isCoinType
          ? (await getAllLaunchedTokens()).find(
              (t: any) =>
                t?.coin_type && normalizeMoveCoinType(t.coin_type) === normType
            ) || null
          : await getLatestLaunchedToken(normSym);
      if (launched?.coin_type) {
        const lAny = launched as any;
        const sym = String(lAny.symbol || lAny.token_symbol || normSym).toUpperCase();
        const nm = String(lAny.name || lAny.token_name || sym);
        return {
          coinType: normalizeMoveCoinType(launched.coin_type),
          symbol: sym,
          name: nm,
          decimals: 6, // iWallet memcoin launchpad standard decimals
          iconUrl: lAny.image_url || null,
          verified: true,
          network,
          source: 'launchpad_db',
        };
      }
    } catch {
      // Continue to external list / RPC
    }

    // 3. Cached Cetus / Aftermath verified token lists
    const externalTokens = await this.loadExternalVerifiedTokens(network);
    for (const item of externalTokens) {
      if (normType && normalizeMoveCoinType(item.coinType) === normType) {
        return item;
      }
      if (!normType && item.symbol.toUpperCase() === normSym) {
        return item;
      }
    }

    // 4. Live Sui RPC `getCoinMetadata` for any arbitrary on-chain Coin<T>
    if (isCoinType && normType) {
      const rpcMeta = this.deps.fetchRpcCoinMetadata
        ? await this.deps.fetchRpcCoinMetadata(normType)
        : await this.fetchSuiRpcCoinMetadata(normType);
      if (rpcMeta) {
        const structFallback = normType.split('::')[2] || 'TOKEN';
        return {
          coinType: normType,
          symbol: String(rpcMeta.symbol || structFallback).toUpperCase(),
          name: String(rpcMeta.name || rpcMeta.symbol || structFallback),
          decimals: Number.isFinite(Number(rpcMeta.decimals)) ? Number(rpcMeta.decimals) : 9,
          iconUrl: rpcMeta.iconUrl ?? null,
          verified: false,
          network,
          source: 'sui_rpc',
        };
      }
    }

    throw new Error(
      `TOKEN_NOT_FOUND: Could not resolve token "${clean}" on Sui ${network}. Pass a known ticker (e.g. SUI, USDC, DEEP, WAL, afSUI) or a full Move type tag (0x...::module::COIN).`
    );
  }

  private async fetchSuiRpcCoinMetadata(
    coinType: string
  ): Promise<{ symbol?: string; name?: string; decimals?: number; iconUrl?: string | null } | null> {
    try {
      const rpcUrl =
        process.env.SUI_RPC_URL ||
        (this.getNetwork() === 'mainnet'
          ? 'https://fullnode.mainnet.sui.io:443'
          : 'https://fullnode.testnet.sui.io:443');
      // Try Sui JSON-RPC `suix_getCoinMetadata` (universal across Sui RPCs)
      const res = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'suix_getCoinMetadata',
          params: [coinType],
        }),
        signal: AbortSignal.timeout(3500),
      });
      if (!res.ok) return null;
      const json: any = await res.json();
      const result = json?.result;
      if (result && typeof result === 'object') {
        return {
          symbol: result.symbol,
          name: result.name,
          decimals: result.decimals,
          iconUrl: result.iconUrl ?? null,
        };
      }
      // Fallback: check gRPC client if available
      if (typeof (gasStationClient as any)?.getCoinMetadata === 'function') {
        const grpcRes = await (gasStationClient as any).getCoinMetadata({ coinType });
        if (grpcRes) return grpcRes;
      }
      return null;
    } catch {
      return null;
    }
  }
}

export const tokenRegistryServiceSingleton = new TokenRegistryService();
