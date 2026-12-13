import { Injectable } from '@nestjs/common';

export interface CoinGeckoCitation {
  provider: 'CoinGecko API';
  plan: 'analyst-pro' | 'demo-public';
  endpoint: string;
  fetchedAt: string;
  attributionUrl: string;
  note?: string;
}

export interface CoinGeckoResponse<T> {
  data: T;
  citation: CoinGeckoCitation;
  cached: boolean;
}

export interface TokenPriceHistorySnapshot {
  change24hPct: number | null;
  change7dPct: number | null;
  change30dPct: number | null;
  high24hUsd: number | null;
  low24hUsd: number | null;
  athUsd: number | null;
  athChangePct: number | null;
  ohlcvVolatilityPct24h: number | null;
}

export interface CategoryComparablePeer {
  id: string;
  symbol: string;
  name: string;
  priceUsd: number | null;
  marketCapUsd: number | null;
  volume24hUsd: number | null;
  priceChange24hPct: number | null;
  priceChange7dPct: number | null;
  url: string;
}

export interface CategoryComparablesData {
  categoryName: string;
  categorySlug: string;
  categoryUrl: string;
  peers: CategoryComparablePeer[];
}

export interface TokenSourceLinks {
  coinGeckoUrl: string | null;
  geckoTerminalTokenUrl: string;
  topPoolUrl: string | null;
  categoryUrl: string | null;
  coingeckoApiUrl: string;
}

export interface SolanaTokenDueDiligenceData {
  mint: string;
  name: string;
  symbol: string;
  decimals?: number | null;
  imageUrl?: string | null;
  coingeckoCoinId?: string | null;
  priceUsd: number | null;
  priceChange24hPct: number | null;
  volume24hUsd: number | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  totalReserveUsd: number | null;
  gtScore: number | null;
  holdersCount: number | null;
  top10HolderPct: number | null;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  websites: string[];
  topPools: Array<{
    address: string;
    name: string;
    dex: string;
    reserveUsd: number;
    volume24hUsd: number;
    priceChange24hPct: number | null;
    buys24h: number;
    sells24h: number;
  }>;
  topHolders: Array<{
    rank: number;
    address: string;
    label?: string | null;
    percentage: number;
  }>;
  ohlcvVolatilityPct24h: number | null;
  priceHistory?: TokenPriceHistorySnapshot;
  categories?: string[];
  categoryComparables?: CategoryComparablesData | null;
  sourceLinks?: TokenSourceLinks;
  citations: CoinGeckoCitation[];
}

export interface ScreenedSolanaPool {
  poolAddress: string;
  name: string;
  dex: string;
  baseTokenMint: string;
  baseTokenSymbol: string;
  quoteTokenSymbol: string;
  priceUsd: number | null;
  reserveUsd: number;
  volume24hUsd: number;
  priceChange24hPct: number | null;
  buys24h: number;
  sells24h: number;
  poolCreatedAt: string | null;
  fdvUsd: number | null;
}

interface CacheEntry {
  expiresAt: number;
  value: unknown;
  citation: CoinGeckoCitation;
}

const KNOWN_SOLANA_MINTS: Record<string, { mint: string; coingeckoId: string; symbol: string; decimals: number }> = {
  SOL: {
    mint: 'So11111111111111111111111111111111111111112',
    coingeckoId: 'solana',
    symbol: 'SOL',
    decimals: 9,
  },
  WSOL: {
    mint: 'So11111111111111111111111111111111111111112',
    coingeckoId: 'solana',
    symbol: 'SOL',
    decimals: 9,
  },
  USDC: {
    mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    coingeckoId: 'usd-coin',
    symbol: 'USDC',
    decimals: 6,
  },
  USD: {
    mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    coingeckoId: 'usd-coin',
    symbol: 'USDC',
    decimals: 6,
  },
  USDT: {
    mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
    coingeckoId: 'tether',
    symbol: 'USDT',
    decimals: 6,
  },
  JUP: {
    mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    coingeckoId: 'jupiter-exchange-solana',
    symbol: 'JUP',
    decimals: 6,
  },
  BONK: {
    mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
    coingeckoId: 'bonk',
    symbol: 'BONK',
    decimals: 5,
  },
  WIF: {
    mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
    coingeckoId: 'dogwifcoin',
    symbol: 'WIF',
    decimals: 6,
  },
  RAY: {
    mint: '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R',
    coingeckoId: 'raydium',
    symbol: 'RAY',
    decimals: 6,
  },
  PYTH: {
    mint: 'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3',
    coingeckoId: 'pyth-network',
    symbol: 'PYTH',
    decimals: 6,
  },
  JITO: {
    mint: 'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL',
    coingeckoId: 'jito-governance-token',
    symbol: 'JTO',
    decimals: 9,
  },
  JTO: {
    mint: 'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL',
    coingeckoId: 'jito-governance-token',
    symbol: 'JTO',
    decimals: 9,
  },
  ORCA: {
    mint: 'orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE',
    coingeckoId: 'orca',
    symbol: 'ORCA',
    decimals: 6,
  },
  POPCAT: {
    mint: '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr',
    coingeckoId: 'popcat',
    symbol: 'POPCAT',
    decimals: 9,
  },
};

const NON_COMPARABLE_CATEGORY_RE =
  /(?:portfolio|holdings|ventures|capital|launchpool|launchpad|made in|gmci|coinbase 50|index|ftx|alameda|ecosystem\s+fund|governance\s+only)/i;
const PREFERRED_COMPARABLE_CATEGORY_RE =
  /(?:decentralized exchange|dex\b|aggregator|solana meme|meme|liquid staking|oracle|lending|perpetuals|stablecoin|layer 1|smart contract|defi|decentralized finance|solana ecosystem)/i;

const COINGECKO_ATTRIBUTION_URL = 'https://www.coingecko.com/en/api';
const REQUEST_TIMEOUT_MS = 12_000;

function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

@Injectable()
export class CoinGeckoAnalystService {
  private readonly cache = new Map<string, CacheEntry>();

  getPlanStatus() {
    const proKey = (process.env.COINGECKO_PRO_API_KEY || '').trim();
    const demoKey = (process.env.COINGECKO_API_KEY || '').trim();
    const baseUrl = proKey
      ? (process.env.COINGECKO_API_BASE_URL || 'https://pro-api.coingecko.com/api/v3').replace(/\/+$/, '')
      : 'https://api.coingecko.com/api/v3';
    return {
      plan: proKey ? ('analyst-pro' as const) : ('demo-public' as const),
      hasProKey: Boolean(proKey),
      hasDemoKey: Boolean(demoKey),
      baseUrl,
      attribution: 'Market & Solana onchain data powered by CoinGecko API',
      attributionUrl: COINGECKO_ATTRIBUTION_URL,
    };
  }

  resolveKnownSolanaToken(query: string) {
    const clean = query.trim();
    const upper = clean.toUpperCase().replace(/^\$/, '');
    if (KNOWN_SOLANA_MINTS[upper]) {
      return KNOWN_SOLANA_MINTS[upper];
    }
    const byMint = Object.values(KNOWN_SOLANA_MINTS).find((t) => t.mint === clean);
    return byMint ?? null;
  }

  private async request<T>(
    endpointPath: string,
    query: Record<string, string | number | boolean | undefined> = {},
    ttlMs = 20_000,
    note?: string
  ): Promise<CoinGeckoResponse<T>> {
    const proKey = (process.env.COINGECKO_PRO_API_KEY || '').trim();
    const demoKey = (process.env.COINGECKO_API_KEY || '').trim();
    const plan: 'analyst-pro' | 'demo-public' = proKey ? 'analyst-pro' : 'demo-public';
    const baseUrl = proKey
      ? (process.env.COINGECKO_API_BASE_URL || 'https://pro-api.coingecko.com/api/v3').replace(/\/+$/, '')
      : 'https://api.coingecko.com/api/v3';

    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== '') params.set(k, String(v));
    }
    const qs = params.toString();
    const normalizedPath = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;
    const fullEndpoint = qs ? `${normalizedPath}?${qs}` : normalizedPath;
    const cacheKey = `${plan}:${fullEndpoint}`;

    const now = Date.now();
    const hit = this.cache.get(cacheKey);
    if (hit && hit.expiresAt > now) {
      return {
        data: hit.value as T,
        citation: hit.citation,
        cached: true,
      };
    }

    const headers: Record<string, string> = { Accept: 'application/json' };
    if (proKey) {
      headers['x-cg-pro-api-key'] = proKey;
    } else if (demoKey) {
      headers['x-cg-demo-api-key'] = demoKey;
    }

    // CoinGecko Analyst Pro key serves /onchain/* natively on pro-api.coingecko.com.
    // Without a Pro key, route /onchain/* to CoinGecko's public GeckoTerminal v2 endpoint
    // (identical JSON:API schema) so public testing never hits unauthenticated 429s.
    const usePublicOnchainMirror = !proKey && normalizedPath.startsWith('/onchain/');
    const url = usePublicOnchainMirror
      ? `https://api.geckoterminal.com/api/v2${normalizedPath.replace(/^\/onchain/, '')}${qs ? `?${qs}` : ''}`
      : `${baseUrl}${fullEndpoint}`;

    const res = await fetch(url, {
      headers: usePublicOnchainMirror ? { Accept: 'application/json' } : headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!res.ok) {
      const bodySnippet = (await res.text().catch(() => '')).slice(0, 240);
      throw new Error(`CoinGecko API ${res.status} on ${normalizedPath}: ${bodySnippet || res.statusText}`);
    }

    const data = (await res.json()) as T;
    const citation: CoinGeckoCitation = {
      provider: 'CoinGecko API',
      plan,
      endpoint: fullEndpoint,
      fetchedAt: new Date().toISOString(),
      attributionUrl: COINGECKO_ATTRIBUTION_URL,
      ...(note ? { note } : {}),
    };

    if (ttlMs > 0) {
      this.cache.set(cacheKey, { expiresAt: now + ttlMs, value: data, citation });
    }
    return { data, citation, cached: false };
  }

  async ping(): Promise<CoinGeckoResponse<{ gecko_says?: string }>> {
    return this.request('/ping', {}, 15_000, 'CoinGecko API connectivity check');
  }

  async getSimplePrices(
    coinIds: string[],
    vsCurrencies = ['usd']
  ): Promise<CoinGeckoResponse<Record<string, Record<string, number>>>> {
    return this.request(
      '/simple/price',
      {
        ids: coinIds.join(','),
        vs_currencies: vsCurrencies.join(','),
        include_market_cap: true,
        include_24hr_vol: true,
        include_24hr_change: true,
        include_last_updated_at: true,
      },
      15_000,
      'CoinGecko Simple Price spot benchmark'
    );
  }

  async getSolanaOnchainTokenPrices(
    mintAddresses: string[]
  ): Promise<
    CoinGeckoResponse<{
      data?: {
        attributes?: {
          token_prices?: Record<string, string | null>;
          h24_volume_usd?: Record<string, string | null>;
          h24_price_change_percentage?: Record<string, string | null>;
          market_cap_usd?: Record<string, string | null>;
        };
      };
    }>
  > {
    const unique = Array.from(new Set(mintAddresses.map((m) => m.trim()).filter(Boolean)));
    if (unique.length === 0) {
      return {
        data: { data: { attributes: { token_prices: {} } } },
        citation: {
          provider: 'CoinGecko API',
          plan: this.getPlanStatus().plan,
          endpoint: '/onchain/simple/networks/solana/token_price',
          fetchedAt: new Date().toISOString(),
          attributionUrl: COINGECKO_ATTRIBUTION_URL,
        },
        cached: false,
      };
    }
    const joined = unique.map((a) => encodeURIComponent(a)).join(',');
    return this.request(
      `/onchain/simple/networks/solana/token_price/${joined}`,
      {
        include_market_cap: true,
        include_24hr_vol: true,
        include_24hr_price_change: true,
      },
      15_000,
      'CoinGecko Solana onchain DEX token prices'
    );
  }

  async resolveSolanaMint(query: string): Promise<{
    mint: string;
    symbol: string;
    name: string;
    coingeckoCoinId: string | null;
    citation: CoinGeckoCitation | null;
  }> {
    const clean = query.trim();
    const known = this.resolveKnownSolanaToken(clean);
    if (known) {
      return {
        mint: known.mint,
        symbol: known.symbol,
        name: known.symbol,
        coingeckoCoinId: known.coingeckoId,
        citation: null,
      };
    }
    // Base58 Solana mint address heuristic (32..44 chars)
    if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(clean)) {
      return {
        mint: clean,
        symbol: clean.slice(0, 6),
        name: clean,
        coingeckoCoinId: null,
        citation: null,
      };
    }

    // Search Solana pools on CoinGecko Onchain API
    const searchRes = await this.request<{
      data?: Array<{
        attributes?: { name?: string };
        relationships?: { base_token?: { data?: { id?: string } } };
      }>;
      included?: Array<{
        id?: string;
        type?: string;
        attributes?: {
          address?: string;
          symbol?: string;
          name?: string;
          coingecko_coin_id?: string | null;
        };
      }>;
    }>(
      '/onchain/search/pools',
      { query: clean, network: 'solana', include: 'base_token', page: 1 },
      60_000,
      'CoinGecko Solana pool & token search'
    );

    const includedTokens = (searchRes.data?.included || []).filter((i) => i.type === 'token');
    const upper = clean.toUpperCase();
    const exact =
      includedTokens.find((t) => (t.attributes?.symbol || '').toUpperCase() === upper) ||
      includedTokens[0];

    if (exact?.attributes?.address) {
      return {
        mint: exact.attributes.address,
        symbol: exact.attributes.symbol || upper,
        name: exact.attributes.name || exact.attributes.symbol || clean,
        coingeckoCoinId: exact.attributes.coingecko_coin_id ?? null,
        citation: searchRes.citation,
      };
    }

    const firstPool = searchRes.data?.data?.[0];
    const baseTokenId = firstPool?.relationships?.base_token?.data?.id || '';
    const mintFromId = baseTokenId.startsWith('solana_') ? baseTokenId.slice('solana_'.length) : '';
    if (mintFromId) {
      return {
        mint: mintFromId,
        symbol: upper,
        name: firstPool?.attributes?.name || clean,
        coingeckoCoinId: null,
        citation: searchRes.citation,
      };
    }

    throw new Error(`Could not resolve Solana token "${query}" via CoinGecko Onchain Search.`);
  }

  async fetchSolanaTokenDueDiligence(queryOrMint: string): Promise<SolanaTokenDueDiligenceData> {
    const resolved = await this.resolveSolanaMint(queryOrMint);
    const mint = resolved.mint;
    const citations: CoinGeckoCitation[] = [];
    if (resolved.citation) citations.push(resolved.citation);

    const [tokenOverviewRes, tokenInfoRes, poolsRes, holdersRes, preCoinDetailsRes] =
      await Promise.allSettled([
        this.request<any>(
          `/onchain/networks/solana/tokens/${encodeURIComponent(mint)}`,
          { include: 'top_pools' },
          20_000,
          'CoinGecko Solana token market & pool overview'
        ),
        this.request<any>(
          `/onchain/networks/solana/tokens/${encodeURIComponent(mint)}/info`,
          {},
          60_000,
          'CoinGecko Solana token security, GT score, and holder metadata'
        ),
        this.request<any>(
          `/onchain/networks/solana/tokens/${encodeURIComponent(mint)}/pools`,
          { sort: 'h24_volume_usd_desc', page: 1 },
          20_000,
          'CoinGecko Solana token DEX pools & liquidity'
        ),
        this.request<any>(
          `/onchain/networks/solana/tokens/${encodeURIComponent(mint)}/top_holders`,
          { holders: 10 },
          60_000,
          'CoinGecko Solana top-10 token holder concentration'
        ),
        resolved.coingeckoCoinId
          ? this.getCoinDetails(resolved.coingeckoCoinId)
          : Promise.resolve(null),
      ]);

    const overviewAttr =
      tokenOverviewRes.status === 'fulfilled'
        ? (() => {
            citations.push(tokenOverviewRes.value.citation);
            return tokenOverviewRes.value.data?.data?.attributes || {};
          })()
        : {};

    const infoAttr =
      tokenInfoRes.status === 'fulfilled'
        ? (() => {
            citations.push(tokenInfoRes.value.citation);
            return tokenInfoRes.value.data?.data?.attributes || {};
          })()
        : {};

    const rawPools: any[] =
      poolsRes.status === 'fulfilled'
        ? (() => {
            citations.push(poolsRes.value.citation);
            return Array.isArray(poolsRes.value.data?.data) ? poolsRes.value.data.data : [];
          })()
        : [];

    const topPools = rawPools.slice(0, 5).map((p: any) => {
      const a = p?.attributes || {};
      const dexId = p?.relationships?.dex?.data?.id || 'solana-dex';
      return {
        address: String(a.address || p?.id || '').replace(/^solana_/, ''),
        name: String(a.name || 'Solana Pool'),
        dex: String(dexId),
        reserveUsd: toNum(a.reserve_in_usd) ?? 0,
        volume24hUsd: toNum(a.volume_usd?.h24) ?? 0,
        priceChange24hPct: toNum(a.price_change_percentage?.h24),
        buys24h: Number(a.transactions?.h24?.buys ?? 0),
        sells24h: Number(a.transactions?.h24?.sells ?? 0),
      };
    });

    const rawHolders: any[] =
      holdersRes.status === 'fulfilled'
        ? (() => {
            citations.push(holdersRes.value.citation);
            const attrs = holdersRes.value.data?.data?.attributes;
            if (Array.isArray(attrs?.holders)) return attrs.holders;
            if (Array.isArray(holdersRes.value.data?.data)) return holdersRes.value.data.data;
            return [];
          })()
        : [];

    const topHolders = rawHolders.slice(0, 10).map((h: any, idx: number) => ({
      rank: Number(h?.rank ?? idx + 1),
      address: String(h?.address || h?.attributes?.address || ''),
      label: h?.label ?? h?.attributes?.label ?? null,
      percentage: toNum(h?.percentage ?? h?.attributes?.percentage) ?? 0,
    }));

    // Optional OHLCV volatility check on the deepest pool
    let ohlcvVolatilityPct24h: number | null = null;
    let ohlcvHigh24hUsd: number | null = null;
    let ohlcvLow24hUsd: number | null = null;
    const primaryPool = topPools[0];

    const coinId =
      infoAttr.coingecko_coin_id ||
      overviewAttr.coingecko_coin_id ||
      resolved.coingeckoCoinId ||
      null;

    // Fetch 24h hourly OHLCV + CoinGecko coin profile (if not already fetched in parallel) concurrently
    const needLazyCoinDetails =
      Boolean(coinId) &&
      (!resolved.coingeckoCoinId || coinId !== resolved.coingeckoCoinId);

    const [ohlcvSettled, lazyCoinDetailsSettled] = await Promise.allSettled([
      primaryPool?.address
        ? this.request<any>(
            `/onchain/networks/solana/pools/${encodeURIComponent(primaryPool.address)}/ohlcv/hour`,
            { aggregate: 1, limit: 24 },
            30_000,
            'CoinGecko Solana pool 24h hourly OHLCV volatility'
          )
        : Promise.resolve(null),
      needLazyCoinDetails && coinId ? this.getCoinDetails(coinId) : Promise.resolve(null),
    ]);

    if (ohlcvSettled.status === 'fulfilled' && ohlcvSettled.value) {
      citations.push(ohlcvSettled.value.citation);
      const list: number[][] = ohlcvSettled.value.data?.data?.attributes?.ohlcv_list || [];
      if (list.length >= 2) {
        let high = -Infinity;
        let low = Infinity;
        for (const row of list) {
          const h = Number(row[2]);
          const l = Number(row[3]);
          if (Number.isFinite(h) && h > high) high = h;
          if (Number.isFinite(l) && l > 0 && l < low) low = l;
        }
        if (high > low && low > 0 && Number.isFinite(low)) {
          ohlcvHigh24hUsd = high;
          ohlcvLow24hUsd = low;
          ohlcvVolatilityPct24h = Number((((high - low) / low) * 100).toFixed(2));
        }
      }
    }

    const coinDetailsResponse =
      lazyCoinDetailsSettled.status === 'fulfilled' && lazyCoinDetailsSettled.value
        ? lazyCoinDetailsSettled.value
        : preCoinDetailsRes.status === 'fulfilled' && preCoinDetailsRes.value
          ? preCoinDetailsRes.value
          : null;

    if (coinDetailsResponse) {
      citations.push(coinDetailsResponse.citation);
    }
    const coinMarketData = coinDetailsResponse?.data?.market_data || {};
    const categories: string[] = Array.isArray(coinDetailsResponse?.data?.categories)
      ? coinDetailsResponse.data.categories
          .filter((c: unknown): c is string => typeof c === 'string' && c.trim().length > 0)
          .slice(0, 8)
      : [];

    // Prefer CoinGecko global market_data 24h change when coin profile exists so 24h/7d/30d stay consistent
    let priceUsd = toNum(overviewAttr.price_usd) ?? toNum(coinMarketData.current_price?.usd);
    let priceChange24hPct =
      toNum(coinMarketData.price_change_percentage_24h) ??
      toNum(overviewAttr.price_change_percentage?.h24) ??
      primaryPool?.priceChange24hPct ??
      null;
    let volume24hUsd = toNum(overviewAttr.volume_usd?.h24) ?? toNum(coinMarketData.total_volume?.usd);
    let marketCapUsd = toNum(overviewAttr.market_cap_usd) ?? toNum(coinMarketData.market_cap?.usd);
    const fdvUsd = toNum(overviewAttr.fdv_usd) ?? toNum(coinMarketData.fully_diluted_valuation?.usd);

    if ((priceUsd === null || priceChange24hPct === null) && coinId) {
      try {
        const simple = await this.getSimplePrices([coinId], ['usd']);
        citations.push(simple.citation);
        const row = simple.data?.[coinId];
        if (row) {
          if (priceUsd === null) priceUsd = toNum(row.usd);
          if (priceChange24hPct === null) priceChange24hPct = toNum(row.usd_24h_change);
          if (volume24hUsd === null) volume24hUsd = toNum(row.usd_24h_vol);
          if (marketCapUsd === null) marketCapUsd = toNum(row.usd_market_cap);
        }
      } catch {
        // Ignore fallback error
      }
    }

    const symbol = String(
      infoAttr.symbol || overviewAttr.symbol || resolved.symbol || 'UNKNOWN'
    ).toUpperCase();

    // Fetch same-category comparables from CoinGecko categories + /coins/markets
    let categoryComparables: CategoryComparablesData | null = null;
    if (categories.length > 0) {
      const compRes = await this.getCategoryComparables(categories, coinId, symbol);
      if (compRes) {
        categoryComparables = compRes.comparables;
        citations.push(...compRes.citations);
      }
    }

    const priceHistory: TokenPriceHistorySnapshot = {
      change24hPct: priceChange24hPct,
      change7dPct: toNum(coinMarketData.price_change_percentage_7d),
      change30dPct: toNum(coinMarketData.price_change_percentage_30d),
      high24hUsd: toNum(coinMarketData.high_24h?.usd) ?? ohlcvHigh24hUsd,
      low24hUsd: toNum(coinMarketData.low_24h?.usd) ?? ohlcvLow24hUsd,
      athUsd: toNum(coinMarketData.ath?.usd),
      athChangePct: toNum(coinMarketData.ath_change_percentage?.usd),
      ohlcvVolatilityPct24h,
    };

    const sourceLinks: TokenSourceLinks = {
      coinGeckoUrl: coinId ? `https://www.coingecko.com/en/coins/${encodeURIComponent(coinId)}` : null,
      geckoTerminalTokenUrl: `https://www.geckoterminal.com/solana/tokens/${encodeURIComponent(mint)}`,
      topPoolUrl: primaryPool?.address
        ? `https://www.geckoterminal.com/solana/pools/${encodeURIComponent(primaryPool.address)}`
        : null,
      categoryUrl: categoryComparables?.categoryUrl ?? null,
      coingeckoApiUrl: COINGECKO_ATTRIBUTION_URL,
    };

    const holderDist = infoAttr.holders?.distribution_percentage || {};
    const top10FromInfo = toNum(holderDist.top_10);
    const top10FromList =
      topHolders.length > 0
        ? Number(topHolders.reduce((acc, h) => acc + h.percentage, 0).toFixed(2))
        : null;

    const totalReserveUsd =
      toNum(overviewAttr.total_reserve_in_usd) ??
      (topPools.length > 0
        ? Number(topPools.reduce((sum, p) => sum + p.reserveUsd, 0).toFixed(2))
        : null);

    const decimals =
      toNum(overviewAttr.decimals) ??
      toNum(infoAttr.decimals) ??
      this.resolveKnownSolanaToken(mint)?.decimals ??
      null;

    return {
      mint,
      name: String(infoAttr.name || overviewAttr.name || resolved.name || mint),
      symbol,
      decimals,
      imageUrl: infoAttr.image_url || overviewAttr.image_url || null,
      coingeckoCoinId: coinId,
      priceUsd,
      priceChange24hPct,
      volume24hUsd,
      fdvUsd,
      marketCapUsd,
      totalReserveUsd,
      gtScore: toNum(infoAttr.gt_score),
      holdersCount: toNum(infoAttr.holders?.count),
      top10HolderPct: top10FromInfo ?? top10FromList,
      mintAuthority: infoAttr.mint_authority ?? null,
      freezeAuthority: infoAttr.freeze_authority ?? null,
      websites: Array.isArray(infoAttr.websites) ? infoAttr.websites.slice(0, 3) : [],
      topPools,
      topHolders,
      ohlcvVolatilityPct24h,
      priceHistory,
      categories,
      categoryComparables,
      sourceLinks,
      citations,
    };
  }

  async getTrendingSolanaPools(duration: '5m' | '1h' | '6h' | '24h' = '24h'): Promise<{
    pools: ScreenedSolanaPool[];
    citation: CoinGeckoCitation;
  }> {
    const res = await this.request<any>(
      '/onchain/networks/solana/trending_pools',
      { duration, include: 'base_token,quote_token,dex', page: 1 },
      30_000,
      'CoinGecko Solana trending DEX pools'
    );
    return {
      pools: this.parsePoolList(res.data),
      citation: res.citation,
    };
  }

  async screenSolanaPoolsMegafilter(opts: {
    minReserveUsd?: number;
    minVolume24hUsd?: number;
    minTx24h?: number;
    sort?: string;
    onlyNew?: boolean;
  } = {}): Promise<{
    pools: ScreenedSolanaPool[];
    citation: CoinGeckoCitation;
    usedMegafilter: boolean;
  }> {
    const isPro = this.getPlanStatus().hasProKey;
    if (isPro) {
      try {
        const res = await this.request<any>(
          '/onchain/pools/megafilter',
          {
            networks: 'solana',
            sort: opts.sort || (opts.onlyNew ? 'pool_created_at_desc' : 'h24_volume_usd_desc'),
            reserve_in_usd_min: opts.minReserveUsd ?? 25_000,
            h24_volume_usd_min: opts.minVolume24hUsd ?? 10_000,
            tx_count_min: opts.minTx24h ?? 50,
            include: 'base_token,quote_token,dex',
            page: 1,
          },
          30_000,
          'CoinGecko Analyst Megafilter on Solana'
        );
        return {
          pools: this.parsePoolList(res.data),
          citation: res.citation,
          usedMegafilter: true,
        };
      } catch {
        // Fallback to new_pools / trending_pools if Megafilter not enabled on key
      }
    }

    const endpoint = opts.onlyNew
      ? '/onchain/networks/solana/new_pools'
      : '/onchain/networks/solana/trending_pools';
    const res = await this.request<any>(
      endpoint,
      { include: 'base_token,quote_token,dex', page: 1 },
      30_000,
      `CoinGecko Solana ${opts.onlyNew ? 'new' : 'trending'} pools`
    );
    return {
      pools: this.parsePoolList(res.data),
      citation: res.citation,
      usedMegafilter: false,
    };
  }

  async getTopGainersLosers(): Promise<CoinGeckoResponse<{ top_gainers?: any[]; top_losers?: any[] }> | null> {
    if (!this.getPlanStatus().hasProKey) return null;
    try {
      return await this.request(
        '/coins/top_gainers_losers',
        { vs_currency: 'usd', duration: '24h', top_coins: 300 },
        60_000,
        'CoinGecko Analyst 24h Top Gainers & Losers'
      );
    } catch {
      return null;
    }
  }

  async getCoinDetails(coinId: string): Promise<CoinGeckoResponse<any> | null> {
    try {
      return await this.request(
        `/coins/${encodeURIComponent(coinId)}`,
        {
          localization: false,
          tickers: false,
          market_data: true,
          community_data: false,
          developer_data: false,
          sparkline: false,
        },
        60_000,
        'CoinGecko Coin Market & Category Profile'
      );
    } catch {
      return null;
    }
  }

  async getCategoriesList(): Promise<
    CoinGeckoResponse<Array<{ category_id: string; name: string }>> | null
  > {
    try {
      return await this.request<Array<{ category_id: string; name: string }>>(
        '/coins/categories/list',
        {},
        3_600_000, // 1h TTL: category IDs rarely change
        'CoinGecko Categories Directory'
      );
    } catch {
      return null;
    }
  }

  async getCategoryComparables(
    categoryNames: string[],
    excludeCoinId?: string | null,
    excludeSymbol?: string | null
  ): Promise<{ comparables: CategoryComparablesData; citations: CoinGeckoCitation[] } | null> {
    if (!Array.isArray(categoryNames) || categoryNames.length === 0) return null;
    try {
      const catListRes = await this.getCategoriesList();
      if (!catListRes || !Array.isArray(catListRes.data)) return null;

      const byLowerName = new Map<string, { category_id: string; name: string }>();
      for (const entry of catListRes.data) {
        if (entry?.category_id && entry?.name) {
          byLowerName.set(entry.name.trim().toLowerCase(), entry);
        }
      }

      const candidates = categoryNames
        .map((n) => byLowerName.get(n.trim().toLowerCase()))
        .filter((e): e is { category_id: string; name: string } => Boolean(e));

      if (candidates.length === 0) return null;

      // Prefer specific DeFi/DEX/Meme/L1/Solana categories over generic investor portfolio tags
      const chosen =
        candidates.find(
          (c) =>
            !NON_COMPARABLE_CATEGORY_RE.test(c.name) &&
            PREFERRED_COMPARABLE_CATEGORY_RE.test(c.name) &&
            !/^solana ecosystem$/i.test(c.name)
        ) ||
        candidates.find(
          (c) => !NON_COMPARABLE_CATEGORY_RE.test(c.name) && PREFERRED_COMPARABLE_CATEGORY_RE.test(c.name)
        ) ||
        candidates.find((c) => !NON_COMPARABLE_CATEGORY_RE.test(c.name)) ||
        candidates[0];

      const marketsRes = await this.request<any[]>(
        '/coins/markets',
        {
          vs_currency: 'usd',
          category: chosen.category_id,
          order: 'market_cap_desc',
          per_page: 8,
          page: 1,
          sparkline: false,
          price_change_percentage: '24h,7d',
        },
        60_000,
        `CoinGecko same-category comparables (${chosen.name})`
      );

      const excludeIdLower = (excludeCoinId || '').toLowerCase();
      const excludeSymLower = (excludeSymbol || '').toLowerCase();
      const rows = Array.isArray(marketsRes.data) ? marketsRes.data : [];

      const peers: CategoryComparablePeer[] = rows
        .filter((c: any) => {
          const id = String(c?.id || '').toLowerCase();
          const sym = String(c?.symbol || '').toLowerCase();
          return id && id !== excludeIdLower && sym !== excludeSymLower;
        })
        .slice(0, 3)
        .map((c: any) => ({
          id: String(c.id),
          symbol: String(c.symbol || '').toUpperCase(),
          name: String(c.name || c.id),
          priceUsd: toNum(c.current_price),
          marketCapUsd: toNum(c.market_cap),
          volume24hUsd: toNum(c.total_volume),
          priceChange24hPct: toNum(c.price_change_percentage_24h),
          priceChange7dPct: toNum(c.price_change_percentage_7d_in_currency),
          url: `https://www.coingecko.com/en/coins/${encodeURIComponent(String(c.id))}`,
        }));

      if (peers.length === 0) return null;

      return {
        comparables: {
          categoryName: chosen.name,
          categorySlug: chosen.category_id,
          categoryUrl: `https://www.coingecko.com/en/categories/${encodeURIComponent(chosen.category_id)}`,
          peers,
        },
        citations: [catListRes.citation, marketsRes.citation],
      };
    } catch {
      return null;
    }
  }

  private parsePoolList(payload: any): ScreenedSolanaPool[] {
    const rows: any[] = Array.isArray(payload?.data) ? payload.data : [];
    const included: any[] = Array.isArray(payload?.included) ? payload.included : [];
    const byId = new Map<string, any>();
    for (const item of included) {
      if (item?.id) byId.set(item.id, item);
    }

    return rows.map((p: any) => {
      const a = p?.attributes || {};
      const baseId = p?.relationships?.base_token?.data?.id || '';
      const quoteId = p?.relationships?.quote_token?.data?.id || '';
      const dexId = p?.relationships?.dex?.data?.id || 'solana-dex';
      const baseToken = byId.get(baseId)?.attributes || {};
      const quoteToken = byId.get(quoteId)?.attributes || {};
      const baseMint =
        baseToken.address ||
        (baseId.startsWith('solana_') ? baseId.slice('solana_'.length) : baseId);
      const nameStr = String(a.name || '');
      const [symA, symB] = nameStr.split('/').map((s: string) => s.trim());

      return {
        poolAddress: String(a.address || p?.id || '').replace(/^solana_/, ''),
        name: nameStr || `${baseToken.symbol || 'TOKEN'} / ${quoteToken.symbol || 'SOL'}`,
        dex: String(dexId),
        baseTokenMint: String(baseMint || ''),
        baseTokenSymbol: String(baseToken.symbol || symA || 'TOKEN').toUpperCase(),
        quoteTokenSymbol: String(quoteToken.symbol || symB || 'SOL').toUpperCase(),
        priceUsd: toNum(a.base_token_price_usd),
        reserveUsd: toNum(a.reserve_in_usd) ?? 0,
        volume24hUsd: toNum(a.volume_usd?.h24) ?? 0,
        priceChange24hPct: toNum(a.price_change_percentage?.h24),
        buys24h: Number(a.transactions?.h24?.buys ?? 0),
        sells24h: Number(a.transactions?.h24?.sells ?? 0),
        poolCreatedAt: a.pool_created_at || null,
        fdvUsd: toNum(a.fdv_usd),
      };
    });
  }
}
