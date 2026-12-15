/**
 * Shared Multi-Network CoinGecko / GeckoTerminal On-Chain Client.
 * Parameterized by `network: 'sui-network' | 'solana'` so BOTH Sui and Solana
 * guard, pool-scout, why-moved, and treasury services share one clean, cached HTTP adapter.
 */

import { getCoinGeckoApiKey, getCoinGeckoProApiKey } from '../utils/constants.js';

export type CoinGeckoOnChainNetwork = 'sui-network' | 'solana';

export interface SharedCoinGeckoCitation {
  provider: 'CoinGecko API';
  plan: 'analyst-pro' | 'demo-public';
  endpoint: string;
  fetchedAt: string;
  attributionUrl: string;
  note?: string;
}

export interface SharedOnChainPoolRow {
  address: string;
  name: string;
  dex: string;
  baseTokenAddress: string;
  baseTokenSymbol: string;
  quoteTokenSymbol: string;
  priceUsd: number | null;
  reserveUsd: number;
  volume24hUsd: number;
  priceChange24hPct: number | null;
  buys24h: number;
  sells24h: number;
  txCount24h: number;
  poolCreatedAt: string | null;
  poolUrl: string;
}

export interface SharedRecentTradesSummary {
  totalTrades: number;
  uniqueTradersCount: number;
  buyCount: number;
  sellCount: number;
  buyVolumeUsd: number;
  sellVolumeUsd: number;
}

export interface SharedTokenOverview {
  network: CoinGeckoOnChainNetwork;
  address: string;
  name: string;
  symbol: string;
  decimals: number | null;
  coingeckoCoinId: string | null;
  priceUsd: number | null;
  priceChange24hPct: number | null;
  volume24hUsd: number | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  totalReserveUsd: number | null;
  gtScore: number | null;
  holdersCount: number | null;
  top10HolderPct: number | null;
  websites: string[];
  topPools: SharedOnChainPoolRow[];
  geckoTerminalTokenUrl: string;
  coinGeckoUrl: string | null;
  citations: SharedCoinGeckoCitation[];
}

export interface SharedCategoryMove {
  id: string;
  name: string;
  marketCapChange24hPct: number | null;
  volume24hUsd: number | null;
  marketCapUsd: number | null;
  url: string;
}

const CACHE_TTL_MS = 35_000;

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

function toNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function geckoNetworkSlug(network: CoinGeckoOnChainNetwork): string {
  return network === 'sui-network' ? 'sui-network' : 'solana';
}

export class SharedCoinGeckoOnChainClient {
  private readonly cache = new Map<string, CacheEntry<any>>();

  private getProKey(): string {
    return getCoinGeckoProApiKey();
  }

  private getDemoKey(): string {
    return getCoinGeckoApiKey();
  }

  private getCached<T>(key: string): T | null {
    const hit = this.cache.get(key);
    if (!hit) return null;
    if (Date.now() > hit.expiresAt) {
      this.cache.delete(key);
      return null;
    }
    return hit.value as T;
  }

  private setCached<T>(key: string, value: T, ttlMs = CACHE_TTL_MS): void {
    if (this.cache.size > 300) {
      const oldest = this.cache.keys().next().value;
      if (oldest) this.cache.delete(oldest);
    }
    this.cache.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  async fetchJson(
    path: string,
    opts?: { isOnChain?: boolean; ttlMs?: number }
  ): Promise<{ data: any; citation: SharedCoinGeckoCitation }> {
    const isOnChain = Boolean(opts?.isOnChain);
    const cacheKey = `${isOnChain ? 'onchain' : 'core'}:${path}`;
    const cached = this.getCached<{ data: any; citation: SharedCoinGeckoCitation }>(cacheKey);
    if (cached) return cached;

    const proKey = this.getProKey();
    const demoKey = this.getDemoKey();

    const attempts: Array<{ url: string; headers: Record<string, string>; plan: 'analyst-pro' | 'demo-public' }> = [];
    if (proKey) {
      const base = isOnChain
        ? 'https://pro-api.coingecko.com/api/v3/onchain'
        : 'https://pro-api.coingecko.com/api/v3';
      attempts.push({
        url: `${base}${path}`,
        headers: { accept: 'application/json', 'x-cg-pro-api-key': proKey },
        plan: 'analyst-pro',
      });
    }

    if (isOnChain) {
      attempts.push({
        url: `https://api.geckoterminal.com/api/v2${path}`,
        headers: { accept: 'application/json;version=20230302' },
        plan: 'demo-public',
      });
    } else {
      attempts.push({
        url: `https://api.coingecko.com/api/v3${path}`,
        headers: {
          accept: 'application/json',
          ...(demoKey ? { 'x-cg-demo-api-key': demoKey } : {}),
        },
        plan: 'demo-public',
      });
    }

    let lastErr: Error | null = null;
    for (const attempt of attempts) {
      try {
        const res = await fetch(attempt.url, {
          headers: attempt.headers,
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) {
          lastErr = new Error(`HTTP ${res.status} on ${attempt.url}`);
          continue;
        }
        const json = await res.json();
        const citation: SharedCoinGeckoCitation = {
          provider: 'CoinGecko API',
          plan: attempt.plan,
          endpoint: path,
          fetchedAt: new Date().toISOString(),
          attributionUrl: 'https://www.coingecko.com/en/api',
        };
        const out = { data: json, citation };
        this.setCached(cacheKey, out, opts?.ttlMs ?? CACHE_TTL_MS);
        return out;
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
      }
    }

    throw lastErr || new Error(`CoinGecko request failed for ${path}`);
  }

  parsePoolRow(network: CoinGeckoOnChainNetwork, row: any): SharedOnChainPoolRow {
    const attrs = row?.attributes || {};
    const rel = row?.relationships || {};
    const address = String(attrs.address || String(row?.id || '').split('_').pop() || '').trim();
    const rawDexId = String(rel?.dex?.data?.id || attrs.dex_id || 'dex');
    const dex = rawDexId.replace(/-sui$|-solana$/i, '');
    const rawBaseId = String(rel?.base_token?.data?.id || '');
    const baseTokenAddress = rawBaseId.includes('_') ? rawBaseId.slice(rawBaseId.indexOf('_') + 1) : rawBaseId;
    const name = String(attrs.name || 'Pool').trim();
    const [baseSymRaw, quoteSymRaw] = name.split(/\s*\/\s*/);
    const buys24h = Number(attrs.transactions?.h24?.buys ?? 0);
    const sells24h = Number(attrs.transactions?.h24?.sells ?? 0);
    const txCount24h = buys24h + sells24h;
    const slug = geckoNetworkSlug(network);

    return {
      address,
      name,
      dex,
      baseTokenAddress,
      baseTokenSymbol: (baseSymRaw || name.split(' ')[0] || 'TOKEN').trim().toUpperCase(),
      quoteTokenSymbol: (quoteSymRaw || 'USD').trim().split(' ')[0]!.toUpperCase(),
      priceUsd: toNum(attrs.base_token_price_usd),
      reserveUsd: toNum(attrs.reserve_in_usd) ?? 0,
      volume24hUsd: toNum(attrs.volume_usd?.h24) ?? 0,
      priceChange24hPct: toNum(attrs.price_change_percentage?.h24),
      buys24h,
      sells24h,
      txCount24h,
      poolCreatedAt: typeof attrs.pool_created_at === 'string' ? attrs.pool_created_at : null,
      poolUrl: `https://www.geckoterminal.com/${slug}/pools/${encodeURIComponent(address)}`,
    };
  }

  async fetchTokenOverview(
    network: CoinGeckoOnChainNetwork,
    tokenAddress: string
  ): Promise<SharedTokenOverview> {
    const slug = geckoNetworkSlug(network);
    const encoded = encodeURIComponent(tokenAddress);
    const citations: SharedCoinGeckoCitation[] = [];

    let tokenAttrs: any = {};
    let infoAttrs: any = {};
    let topPools: SharedOnChainPoolRow[] = [];

    const [tokenRes, infoRes, poolsRes] = await Promise.allSettled([
      this.fetchJson(`/networks/${slug}/tokens/${encoded}`, { isOnChain: true }),
      this.fetchJson(`/networks/${slug}/tokens/${encoded}/info`, { isOnChain: true }),
      this.fetchJson(`/networks/${slug}/tokens/${encoded}/pools?page=1`, { isOnChain: true }),
    ]);

    if (tokenRes.status === 'fulfilled') {
      tokenAttrs = tokenRes.value.data?.data?.attributes || {};
      citations.push(tokenRes.value.citation);
    }
    if (infoRes.status === 'fulfilled') {
      infoAttrs = infoRes.value.data?.data?.attributes || {};
      citations.push(infoRes.value.citation);
    }
    if (poolsRes.status === 'fulfilled') {
      const list = Array.isArray(poolsRes.value.data?.data) ? poolsRes.value.data.data : [];
      topPools = list
        .map((r: any) => this.parsePoolRow(network, r))
        .sort((a: SharedOnChainPoolRow, b: SharedOnChainPoolRow) => b.reserveUsd - a.reserveUsd)
        .slice(0, 8);
      citations.push(poolsRes.value.citation);
    }

    const totalReserveFromPools = topPools.reduce((acc, p) => acc + p.reserveUsd, 0);
    const totalVolFromPools = topPools.reduce((acc, p) => acc + p.volume24hUsd, 0);
    const cgId =
      (typeof tokenAttrs.coingecko_coin_id === 'string' && tokenAttrs.coingecko_coin_id) ||
      (typeof infoAttrs.coingecko_coin_id === 'string' && infoAttrs.coingecko_coin_id) ||
      null;

    const top10Pct =
      toNum(infoAttrs.holders?.distribution_percentage?.top_10) ??
      toNum(tokenAttrs.top_10_holder_percentage);

    const websites: string[] = Array.isArray(infoAttrs.websites)
      ? infoAttrs.websites.filter((w: unknown) => typeof w === 'string' && w.startsWith('http'))
      : [];

    return {
      network,
      address: tokenAddress,
      name: String(tokenAttrs.name || infoAttrs.name || tokenAddress.split('::').pop() || 'Token'),
      symbol: String(tokenAttrs.symbol || infoAttrs.symbol || tokenAddress.split('::').pop() || 'TOKEN').toUpperCase(),
      decimals: toNum(tokenAttrs.decimals),
      coingeckoCoinId: cgId,
      priceUsd: toNum(tokenAttrs.price_usd) ?? topPools[0]?.priceUsd ?? null,
      priceChange24hPct: topPools[0]?.priceChange24hPct ?? null,
      volume24hUsd: toNum(tokenAttrs.volume_usd?.h24) ?? (totalVolFromPools > 0 ? totalVolFromPools : null),
      fdvUsd: toNum(tokenAttrs.fdv_usd),
      marketCapUsd: toNum(tokenAttrs.market_cap_usd),
      totalReserveUsd:
        toNum(tokenAttrs.total_reserve_in_usd) ?? (totalReserveFromPools > 0 ? totalReserveFromPools : null),
      gtScore: toNum(infoAttrs.gt_score),
      holdersCount: toNum(infoAttrs.holders?.count),
      top10HolderPct: top10Pct,
      websites,
      topPools,
      geckoTerminalTokenUrl: `https://www.geckoterminal.com/${slug}/tokens/${encoded}`,
      coinGeckoUrl: cgId ? `https://www.coingecko.com/en/coins/${encodeURIComponent(cgId)}` : null,
      citations,
    };
  }

  async fetchNewOrTrendingPools(
    network: CoinGeckoOnChainNetwork,
    opts?: { onlyNew?: boolean; limit?: number }
  ): Promise<{ pools: SharedOnChainPoolRow[]; citation: SharedCoinGeckoCitation }> {
    const slug = geckoNetworkSlug(network);
    const endpoint = opts?.onlyNew
      ? `/networks/${slug}/new_pools?page=1`
      : `/networks/${slug}/trending_pools?page=1`;
    const { data, citation } = await this.fetchJson(endpoint, { isOnChain: true });
    const rows = Array.isArray(data?.data) ? data.data : [];
    const pools = rows
      .slice(0, Math.max(1, Math.min(25, opts?.limit ?? 15)))
      .map((r: any) => this.parsePoolRow(network, r));
    return { pools, citation };
  }

  async fetchPoolRecentTrades(
    network: CoinGeckoOnChainNetwork,
    poolAddress: string
  ): Promise<{ summary: SharedRecentTradesSummary; citation: SharedCoinGeckoCitation }> {
    const slug = geckoNetworkSlug(network);
    const { data, citation } = await this.fetchJson(
      `/networks/${slug}/pools/${encodeURIComponent(poolAddress)}/trades`,
      { isOnChain: true, ttlMs: 20_000 }
    );
    const rows = Array.isArray(data?.data) ? data.data : [];
    const traders = new Set<string>();
    let buyCount = 0;
    let sellCount = 0;
    let buyVolumeUsd = 0;
    let sellVolumeUsd = 0;
    for (const r of rows) {
      const a = r?.attributes || {};
      const trader = String(a.tx_from_address || '').trim();
      if (trader) traders.add(trader);
      const vol = toNum(a.volume_in_usd) ?? 0;
      if (String(a.kind || '').toLowerCase() === 'buy') {
        buyCount += 1;
        buyVolumeUsd += vol;
      } else {
        sellCount += 1;
        sellVolumeUsd += vol;
      }
    }
    return {
      summary: {
        totalTrades: rows.length,
        uniqueTradersCount: traders.size,
        buyCount,
        sellCount,
        buyVolumeUsd: Number(buyVolumeUsd.toFixed(2)),
        sellVolumeUsd: Number(sellVolumeUsd.toFixed(2)),
      },
      citation,
    };
  }

  async fetchCoinGeckoMarketsByIds(
    coinIds: string[]
  ): Promise<{
    rows: Array<{
      id: string;
      symbol: string;
      name: string;
      priceUsd: number | null;
      marketCapUsd: number | null;
      volume24hUsd: number | null;
      change24hPct: number | null;
      change7dPct: number | null;
      change30dPct: number | null;
      high24hUsd: number | null;
      low24hUsd: number | null;
      athUsd: number | null;
      athChangePct: number | null;
      url: string;
    }>;
    citation: SharedCoinGeckoCitation;
  }> {
    const clean = [...new Set(coinIds.map((c) => c.trim().toLowerCase()).filter(Boolean))];
    if (clean.length === 0) {
      return {
        rows: [],
        citation: {
          provider: 'CoinGecko API',
          plan: 'demo-public',
          endpoint: '/coins/markets',
          fetchedAt: new Date().toISOString(),
          attributionUrl: 'https://www.coingecko.com/en/api',
        },
      };
    }
    const path = `/coins/markets?vs_currency=usd&ids=${encodeURIComponent(clean.join(','))}&price_change_percentage=24h,7d,30d`;
    const { data, citation } = await this.fetchJson(path, { isOnChain: false });
    const list = Array.isArray(data) ? data : [];
    return {
      rows: list.map((r: any) => ({
        id: String(r.id || ''),
        symbol: String(r.symbol || '').toUpperCase(),
        name: String(r.name || ''),
        priceUsd: toNum(r.current_price),
        marketCapUsd: toNum(r.market_cap),
        volume24hUsd: toNum(r.total_volume),
        change24hPct: toNum(r.price_change_percentage_24h),
        change7dPct: toNum(r.price_change_percentage_7d_in_currency),
        change30dPct: toNum(r.price_change_percentage_30d_in_currency),
        high24hUsd: toNum(r.high_24h),
        low24hUsd: toNum(r.low_24h),
        athUsd: toNum(r.ath),
        athChangePct: toNum(r.ath_change_percentage),
        url: `https://www.coingecko.com/en/coins/${encodeURIComponent(String(r.id || ''))}`,
      })),
      citation,
    };
  }

  async fetchCategoryMoves(
    matchKeywords?: string[]
  ): Promise<{ categories: SharedCategoryMove[]; citation: SharedCoinGeckoCitation }> {
    const { data, citation } = await this.fetchJson('/coins/categories?order=market_cap_desc', {
      isOnChain: false,
      ttlMs: 120_000,
    });
    const list = Array.isArray(data) ? data : [];
    const keywords = (matchKeywords || []).map((k) => k.toLowerCase());
    const filtered =
      keywords.length > 0
        ? list.filter((c: any) => {
            const hay = `${c.id || ''} ${c.name || ''}`.toLowerCase();
            return keywords.some((k) => hay.includes(k));
          })
        : list;
    const picked = (filtered.length >= 3 ? filtered : list).slice(0, 8);
    return {
      categories: picked.map((c: any) => ({
        id: String(c.id || ''),
        name: String(c.name || ''),
        marketCapChange24hPct: toNum(c.market_cap_change_24h),
        volume24hUsd: toNum(c.volume_24h),
        marketCapUsd: toNum(c.market_cap),
        url: `https://www.coingecko.com/en/categories/${encodeURIComponent(String(c.id || ''))}`,
      })),
      citation,
    };
  }
}

export const sharedCoinGeckoOnChainClient = new SharedCoinGeckoOnChainClient();
