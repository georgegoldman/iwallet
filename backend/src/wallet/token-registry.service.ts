import { Injectable } from '@nestjs/common';
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { createResilientSuiGrpcFetch } from '../utils/sui-grpc-fetch.js';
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
  source:
    | 'canonical'
    | 'launchpad_db'
    | 'cetus_list'
    | 'aftermath_list'
    | 'dexscreener_rpc'
    | 'sui_rpc';
  aliases?: string[];
  liquidityUsd?: number;
  primaryDex?: string;
}

export function getActiveSuiNetwork(): SuiNetworkName {
  const raw = String(process.env.SUI_NETWORK || 'testnet').trim().toLowerCase();
  return raw === 'mainnet' ? 'mainnet' : 'testnet';
}

const grpcClientsByNetwork = new Map<SuiNetworkName, SuiGrpcClient>();

export function getSuiGrpcClientForNetwork(network: SuiNetworkName): SuiGrpcClient {
  if (network === 'testnet' && !process.env.SUI_RPC_URL) {
    return gasStationClient;
  }
  const existing = grpcClientsByNetwork.get(network);
  if (existing) return existing;
  const baseUrl =
    network === 'mainnet'
      ? process.env.SUI_MAINNET_RPC_URL ||
        (getActiveSuiNetwork() === 'mainnet' ? process.env.SUI_RPC_URL : undefined) ||
        'https://fullnode.mainnet.sui.io:443'
      : process.env.SUI_RPC_URL || 'https://fullnode.testnet.sui.io:443';
  const client = new SuiGrpcClient({
    baseUrl,
    network,
    fetch: createResilientSuiGrpcFetch(),
  });
  grpcClientsByNetwork.set(network, client);
  return client;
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
    aliases: ['DEEPBOOK'],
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
    aliases: ['WALRUS'],
  },
  {
    coinType: '0x375f70cf2ae4c00bf37117d0c85a2c71545e6ee05c4a5c7d282cd66a4504b068::usdt::USDT',
    symbol: 'USDT',
    name: 'Tether USD (Sui)',
    decimals: 6,
    iconUrl: 'https://assets.coingecko.com/coins/images/325/small/Tether.png',
    verified: true,
    network: 'mainnet',
    source: 'canonical',
    aliases: [
      'SUIUSDT',
      '0xc060006111016b8a020ad5b33834984a437aaa7d3c74c18e09a95d48aceab08c::coin::COIN',
    ],
  },
  {
    coinType: '0xf22da9a24ad027cccb5f2d496cbe91de953d363513db08a3a734d361c7c17503::LOFI::LOFI',
    symbol: 'LOFI',
    name: 'LOFI',
    decimals: 9,
    iconUrl: null,
    verified: true,
    network: 'mainnet',
    source: 'canonical',
  },
  {
    coinType: '0xe1b45a0e641b9955a20aa0ad1c1f4ad86aad8afb07296d4085e349a50e90bdca::blue::BLUE',
    symbol: 'BLUE',
    name: 'Bluefin',
    decimals: 9,
    iconUrl: null,
    verified: true,
    network: 'mainnet',
    source: 'canonical',
  },
  {
    coinType: '0xa99b8952d4f7d947ea77fe0ecdcc9e5fc0bcab2841d6e2a5aa00c3044e5544b5::navx::NAVX',
    symbol: 'NAVX',
    name: 'NAVX Token',
    decimals: 9,
    iconUrl: null,
    verified: true,
    network: 'mainnet',
    source: 'canonical',
    aliases: ['NAVI'],
  },
  {
    coinType: '0x7016aae72cfc67f2fadf55769c0a7dd54291a583b63051a5ed71081cce836ac6::sca::SCA',
    symbol: 'SCA',
    name: 'Scallop',
    decimals: 9,
    iconUrl: null,
    verified: true,
    network: 'mainnet',
    source: 'canonical',
    aliases: ['SCALLOP'],
  },
  {
    coinType: '0x5145494a5f5100e645e4b0aa950fa6b68f614e8c59e17bc5ded3495123a79178::ns::NS',
    symbol: 'NS',
    name: 'SuiNS Token',
    decimals: 6,
    iconUrl: null,
    verified: true,
    network: 'mainnet',
    source: 'canonical',
    aliases: ['SUINS'],
  },
  {
    coinType: '0xce7ff77a83ea0cb6fd39bd8748e2ec89a3f41e8efdc3f4eb123e0ca37b184db2::buck::BUCK',
    symbol: 'BUCK',
    name: 'Bucket USD',
    decimals: 9,
    iconUrl: null,
    verified: true,
    network: 'mainnet',
    source: 'canonical',
    aliases: ['BUCKET'],
  },
  {
    coinType: '0xb45fcfcc2cc07ce0702cc2d229621e046c906ef14d9b25e8e4d25f6e8763fef7::send::SEND',
    symbol: 'SEND',
    name: 'Suilend SEND',
    decimals: 6,
    iconUrl: null,
    verified: true,
    network: 'mainnet',
    source: 'canonical',
    aliases: ['SUILEND'],
  },
  {
    coinType: '0x549e8b69270defbfafd4f94e17ec44cdbdd99820b33bda2278dea3b9a32d3f55::cert::CERT',
    symbol: 'vSUI',
    name: 'Volo Staked SUI',
    decimals: 9,
    iconUrl: null,
    verified: true,
    network: 'mainnet',
    source: 'canonical',
    aliases: ['VSUI'],
  },
  {
    coinType: '0x83556891f4a0f233ce7b05cfe7f957d4020492a34f5405b2cb9377d060bef4bf::spring_sui::SPRING_SUI',
    symbol: 'sSUI',
    name: 'Spring SUI',
    decimals: 9,
    iconUrl: null,
    verified: true,
    network: 'mainnet',
    source: 'canonical',
    aliases: ['SSUI'],
  },
  {
    coinType: '0xf22da9a24ad027cccb5f2d496cbe91de953d363513db08a3a734d361c7c17503::LOFI::LOFI',
    symbol: 'LOFI',
    name: 'LOFI',
    decimals: 9,
    iconUrl: null,
    verified: true,
    network: 'mainnet',
    source: 'canonical',
    aliases: ['LUFY', 'LUFFY', 'LOFY', 'LOWFI'],
  },
  {
    coinType: '0x8993129d72e733985f7f1a00396cbd055bad6f817fee36576ce483c8bbb8b87b::sudeng::SUDENG',
    symbol: 'HIPPO',
    name: 'sudeng',
    decimals: 9,
    iconUrl: null,
    verified: true,
    network: 'mainnet',
    source: 'canonical',
    aliases: ['SUDENG'],
  },
  {
    coinType: '0xfa7ac3951fdca92c5200d468d31a365eb03b2be9936fde615e69f0c1274ad3a0::BLUB::BLUB',
    symbol: 'BLUB',
    name: 'BLUB',
    decimals: 2,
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
    coinType: string,
    network?: SuiNetworkName
  ) => Promise<{ symbol?: string; name?: string; decimals?: number; iconUrl?: string | null } | null>;
  fetchExternalList?: (url: string) => Promise<any>;
  searchDexScreener?: (query: string) => Promise<any>;
  lookupLaunchedToken?: (query: string) => Promise<{
    symbol?: string;
    name?: string;
    coin_type?: string;
    image_url?: string | null;
  } | null>;
  getNetwork?: () => SuiNetworkName;
}

const EXTERNAL_LIST_TTL_MS = 15 * 60_000;
const LONG_TAIL_CACHE_TTL_MS = 15 * 60_000;

@Injectable()
export class TokenRegistryService {
  private readonly deps: TokenRegistryDeps;
  private externalCache: { network: SuiNetworkName; loadedAt: number; tokens: ResolvedTokenMetadata[] } | null =
    null;
  private readonly longTailCache = new Map<
    string,
    { loadedAt: number; token: ResolvedTokenMetadata }
  >();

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
   * Resolves ANY ticker (`SUI`, `USDC`, `BLUE`, `LOFI`, `afSUI`, `$GOLDMAN`) or arbitrary Move `Coin<T>`
   * type tag (`0x...::module::COIN`) to verified canonical metadata before building a PTB.
   */
  async resolveTokenMetadata(
    query: string,
    opts?: { network?: SuiNetworkName; allowLongTailDiscovery?: boolean }
  ): Promise<ResolvedTokenMetadata> {
    const clean = String(query || '').trim();
    if (!clean) {
      throw new Error('Token symbol or Move coinType is required.');
    }
    const network = opts?.network || this.getNetwork();
    const isCoinType = isMoveCoinTypeString(clean);
    const normType = isCoinType ? normalizeMoveCoinType(clean) : null;
    const normSym = clean.replace(/^\$/, '').toUpperCase();

    // 1. Canonical network registry (exact symbol, alias, or coinType)
    const canonical = this.listCanonicalTokens(network);
    for (const item of canonical) {
      if (normType) {
        if (
          normalizeMoveCoinType(item.coinType) === normType ||
          (item.aliases || []).some(
            (a) => isMoveCoinTypeString(a) && normalizeMoveCoinType(a) === normType
          )
        ) {
          return item;
        }
      } else if (
        item.symbol.toUpperCase() === normSym ||
        (item.aliases || []).some((a) => !isMoveCoinTypeString(a) && a.toUpperCase() === normSym)
      ) {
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
      // Continue to external list / long-tail / RPC
    }

    // 3. Cached external verified token lists
    const externalTokens = await this.loadExternalVerifiedTokens(network);
    for (const item of externalTokens) {
      if (normType && normalizeMoveCoinType(item.coinType) === normType) {
        return item;
      }
      if (!normType && item.symbol.toUpperCase() === normSym) {
        return item;
      }
    }

    // 4. Live Sui gRPC / RPC `getCoinMetadata` for any arbitrary on-chain Coin<T>
    if (isCoinType && normType) {
      const rpcMeta = this.deps.fetchRpcCoinMetadata
        ? await this.deps.fetchRpcCoinMetadata(normType, network)
        : await this.fetchSuiRpcCoinMetadata(normType, network);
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

    // 5. Long-tail Sui DEX token discovery (DexScreener Sui pools + on-chain gRPC metadata verification)
    const allowLongTail =
      opts?.allowLongTailDiscovery ?? (network === 'mainnet' || Boolean(this.deps.searchDexScreener));
    if (!isCoinType && allowLongTail && normSym.length >= 2 && normSym.length <= 24) {
      const discovered = await this.discoverLongTailSuiToken(normSym, network);
      if (discovered) {
        return discovered;
      }
    }

    throw new Error(
      `TOKEN_NOT_FOUND: Could not resolve token "${clean}" on Sui ${network}. Pass a known ticker (e.g. SUI, USDC, BLUE, DEEP, WAL, afSUI, NAVX, LOFI) or a full Move type tag (0x...::module::COIN).`
    );
  }

  /**
   * Discovers any long-tail Sui token by ticker via DexScreener Sui liquidity pools,
   * selects the highest-liquidity canonical Sui `Coin<T>` (protecting against micro-cap spoofs),
   * and verifies on-chain `decimals` & `name` via Sui gRPC `getCoinMetadata`.
   */
  private async discoverLongTailSuiToken(
    normSym: string,
    network: SuiNetworkName
  ): Promise<ResolvedTokenMetadata | null> {
    const cacheKey = `${network}:${normSym}`;
    const cached = this.longTailCache.get(cacheKey);
    if (cached && Date.now() - cached.loadedAt < LONG_TAIL_CACHE_TTL_MS) {
      return cached.token;
    }

    try {
      const payload = this.deps.searchDexScreener
        ? await this.deps.searchDexScreener(normSym)
        : await (async () => {
            const url = `https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(normSym)}`;
            const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
            if (!res.ok) return null;
            return res.json();
          })();

      const pairs: any[] = Array.isArray(payload?.pairs) ? payload.pairs : [];
      const byCoinType = new Map<
        string,
        { coinType: string; symbol: string; name: string; totalLiqUsd: number; primaryDex: string }
      >();

      for (const pair of pairs) {
        if (String(pair?.chainId || '').toLowerCase() !== 'sui') continue;
        const liqUsd = Number(pair?.liquidity?.usd || 0);
        const dexId = String(pair?.dexId || '').trim();
        for (const side of [pair?.baseToken, pair?.quoteToken]) {
          if (!side || typeof side !== 'object') continue;
          const sym = String(side.symbol || '').trim().replace(/^\$/, '');
          const addr = String(side.address || '').trim();
          if (!sym || sym.toUpperCase() !== normSym) continue;
          if (!isMoveCoinTypeString(addr)) continue;
          const normAddr = normalizeMoveCoinType(addr);
          const existing = byCoinType.get(normAddr);
          if (!existing) {
            byCoinType.set(normAddr, {
              coinType: normAddr,
              symbol: sym,
              name: String(side.name || sym),
              totalLiqUsd: Number.isFinite(liqUsd) ? liqUsd : 0,
              primaryDex: dexId,
            });
          } else {
            existing.totalLiqUsd += Number.isFinite(liqUsd) ? liqUsd : 0;
          }
        }
      }

      if (byCoinType.size === 0) return null;

      const ranked = [...byCoinType.values()].sort((a, b) => b.totalLiqUsd - a.totalLiqUsd);
      for (const candidate of ranked.slice(0, 3)) {
        const rpcMeta = this.deps.fetchRpcCoinMetadata
          ? await this.deps.fetchRpcCoinMetadata(candidate.coinType, network)
          : await this.fetchSuiRpcCoinMetadata(candidate.coinType, 'mainnet');
        if (!rpcMeta || !Number.isFinite(Number(rpcMeta.decimals))) continue;

        const token: ResolvedTokenMetadata = {
          coinType: candidate.coinType,
          symbol: String(rpcMeta.symbol || candidate.symbol),
          name: String(rpcMeta.name || candidate.name || candidate.symbol),
          decimals: Number(rpcMeta.decimals),
          iconUrl: rpcMeta.iconUrl ?? null,
          verified: candidate.totalLiqUsd >= 50_000,
          network,
          source: 'dexscreener_rpc',
          liquidityUsd: Math.round(candidate.totalLiqUsd),
          primaryDex: candidate.primaryDex || undefined,
        };
        this.longTailCache.set(cacheKey, { loadedAt: Date.now(), token });
        return token;
      }

      return null;
    } catch {
      return null;
    }
  }

  private async fetchSuiRpcCoinMetadata(
    coinType: string,
    network: SuiNetworkName = this.getNetwork()
  ): Promise<{ symbol?: string; name?: string; decimals?: number; iconUrl?: string | null } | null> {
    // 1. Primary: Sui gRPC `core.getCoinMetadata` (works cleanly on both Sui Mainnet & Testnet)
    try {
      const grpcClient = getSuiGrpcClientForNetwork(network);
      if (typeof grpcClient?.core?.getCoinMetadata === 'function') {
        const grpcRes = await grpcClient.core.getCoinMetadata({ coinType });
        const meta = grpcRes?.coinMetadata;
        if (meta && typeof meta === 'object') {
          return {
            symbol: meta.symbol ?? undefined,
            name: meta.name ?? undefined,
            decimals: typeof meta.decimals === 'number' ? meta.decimals : undefined,
            iconUrl: meta.iconUrl ?? null,
          };
        }
      }
    } catch {
      // Fall through to JSON-RPC fallback
    }

    // 2. Fallback: Sui JSON-RPC `suix_getCoinMetadata` (for custom JSON-RPC providers)
    try {
      const rpcUrl =
        network === 'mainnet'
          ? process.env.SUI_MAINNET_RPC_URL ||
            (getActiveSuiNetwork() === 'mainnet' ? process.env.SUI_RPC_URL : undefined) ||
            'https://fullnode.mainnet.sui.io:443'
          : process.env.SUI_RPC_URL || 'https://fullnode.testnet.sui.io:443';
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
      return null;
    } catch {
      return null;
    }
  }
}

export const tokenRegistryServiceSingleton = new TokenRegistryService();
