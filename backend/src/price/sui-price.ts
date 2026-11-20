export const PYTH_SUI_USD_FEED_ID =
  '0x23d7315113f5b1d3ba7a83604c44b94d79f4fd69af77f804fc7f920a6dc65744';

const PYTH_HERMES_LATEST_URL = `https://hermes.pyth.network/v2/updates/price/latest?ids[]=${PYTH_SUI_USD_FEED_ID}&parsed=true`;
const COINBASE_SUI_STATS_URL = 'https://api.exchange.coinbase.com/products/SUI-USD/stats';
const COINGECKO_SIMPLE_PRICE_BASE = 'https://api.coingecko.com/api/v3/simple/price';
const OPEN_ER_USD_RATES_URL = 'https://open.er-api.com/v6/latest/USD';

const DEFAULT_SPOT_CACHE_TTL_MS = 10_000;
const DEFAULT_FX_CACHE_TTL_MS = 60_000;
const UPSTREAM_TIMEOUT_MS = 3_500;

export type PriceFetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface SuiPriceConversionSummary {
  direction: 'SUI_TO_FIAT' | 'FIAT_TO_SUI';
  suiAmount: number;
  suiAmountMist: string;
  fiatAmount: number;
  currency: string;
  formattedSuiAmount: string;
  formattedFiatAmount: string;
}

export interface RealtimeSuiPriceQuote {
  symbol: 'SUI';
  currency: string;
  price: number;
  priceUsd: number;
  formattedPrice: string;
  formattedPriceUsd: string;
  fxRateFromUsd: number;
  change24hPct: number | null;
  high24hUsd: number | null;
  low24hUsd: number | null;
  open24hUsd: number | null;
  volume24hSui: number | null;
  volume24hUsd: number | null;
  marketCapUsd: number | null;
  confidenceUsd: number | null;
  emaPriceUsd: number | null;
  source: 'pyth-hermes' | 'coinbase' | 'coingecko' | 'cache';
  sourcesUsed: string[];
  cached: boolean;
  stale: boolean;
  asOf: string;
  suiToFiatConversion?: SuiPriceConversionSummary;
  fiatToSuiConversion?: SuiPriceConversionSummary;
}

export interface FetchRealtimeSuiPriceOptions {
  currency?: string;
  suiAmount?: number;
  fiatAmount?: number;
  fresh?: boolean;
  cacheTtlMs?: number;
  fetchFn?: PriceFetchFn;
  nowFn?: () => number;
}

interface PythQuoteResult {
  priceUsd: number;
  confidenceUsd: number | null;
  emaPriceUsd: number | null;
  publishTimeMs: number | null;
}

interface CoinbaseStatsResult {
  lastUsd: number | null;
  open24hUsd: number | null;
  high24hUsd: number | null;
  low24hUsd: number | null;
  volume24hSui: number | null;
}

interface CoinGeckoResult {
  priceUsd: number | null;
  priceTargetCurrency: number | null;
  change24hPct: number | null;
  volume24hUsd: number | null;
  marketCapUsd: number | null;
  lastUpdatedMs: number | null;
}

interface CachedBaseQuote {
  fetchedAtMs: number;
  priceUsd: number;
  change24hPct: number | null;
  high24hUsd: number | null;
  low24hUsd: number | null;
  open24hUsd: number | null;
  volume24hSui: number | null;
  volume24hUsd: number | null;
  marketCapUsd: number | null;
  confidenceUsd: number | null;
  emaPriceUsd: number | null;
  primarySource: 'pyth-hermes' | 'coinbase' | 'coingecko';
  sourcesUsed: string[];
  asOfIso: string;
  directFiatPrices: Map<string, number>;
}

let cachedSpotQuote: CachedBaseQuote | null = null;
let cachedFxRates: { fetchedAtMs: number; rates: Record<string, number> } | null = null;

const CURRENCY_ALIASES: Record<string, string> = {
  $: 'USD',
  DOLLAR: 'USD',
  DOLLARS: 'USD',
  USDOLLAR: 'USD',
  USDC: 'USD',
  USDT: 'USD',
  NAIRA: 'NGN',
  '₦': 'NGN',
  EURO: 'EUR',
  EUROS: 'EUR',
  '€': 'EUR',
  POUND: 'GBP',
  POUNDS: 'GBP',
  STERLING: 'GBP',
  '£': 'GBP',
  YEN: 'JPY',
  '¥': 'JPY',
  CEDI: 'GHS',
  CEDIS: 'GHS',
  SHILLING: 'KES',
  SHILLINGS: 'KES',
  RUPEE: 'INR',
  RUPEES: 'INR',
  RAND: 'ZAR',
};

export function normalizeQuoteCurrency(raw?: string | null): string {
  const cleaned = String(raw || 'USD')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
  if (!cleaned) return 'USD';
  if (CURRENCY_ALIASES[cleaned]) return CURRENCY_ALIASES[cleaned]!;
  if (/^[A-Z]{3,4}$/.test(cleaned)) return cleaned;
  return 'USD';
}

export function formatFiatValue(amount: number, currency: string): string {
  if (!Number.isFinite(amount)) return `0.00 ${currency}`;
  const abs = Math.abs(amount);
  const maxFrac = abs > 0 && abs < 1 ? 4 : abs < 10 ? 4 : 2;
  const minFrac = 2;
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: minFrac,
      maximumFractionDigits: maxFrac,
    }).format(amount);
  } catch {
    return `${amount.toLocaleString('en-US', {
      minimumFractionDigits: minFrac,
      maximumFractionDigits: maxFrac,
    })} ${currency}`;
  }
}

export function clearSuiPriceCacheForTests(): void {
  cachedSpotQuote = null;
  cachedFxRates = null;
}

async function fetchPythSuiUsd(fetchFn: PriceFetchFn): Promise<PythQuoteResult> {
  const res = await fetchFn(PYTH_HERMES_LATEST_URL, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`Pyth Hermes HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    parsed?: Array<{
      id?: string;
      price?: { price?: string | number; expo?: number; conf?: string | number; publish_time?: number };
      ema_price?: { price?: string | number; expo?: number };
    }>;
  };
  const entry = data?.parsed?.[0];
  const rawPrice = Number(entry?.price?.price);
  const expo = Number(entry?.price?.expo ?? -8);
  if (!Number.isFinite(rawPrice) || rawPrice <= 0 || !Number.isFinite(expo)) {
    throw new Error('Invalid Pyth SUI/USD payload');
  }
  const scale = Math.pow(10, expo);
  const priceUsd = rawPrice * scale;
  const rawConf = Number(entry?.price?.conf);
  const confidenceUsd = Number.isFinite(rawConf) && rawConf >= 0 ? rawConf * scale : null;

  const rawEma = Number(entry?.ema_price?.price);
  const emaExpo = Number(entry?.ema_price?.expo ?? expo);
  const emaPriceUsd =
    Number.isFinite(rawEma) && rawEma > 0 ? rawEma * Math.pow(10, emaExpo) : null;
  const pubSec = Number(entry?.price?.publish_time);
  const publishTimeMs = Number.isFinite(pubSec) && pubSec > 0 ? pubSec * 1000 : null;

  return {
    priceUsd,
    confidenceUsd,
    emaPriceUsd,
    publishTimeMs,
  };
}

async function fetchCoinbaseSuiStats(fetchFn: PriceFetchFn): Promise<CoinbaseStatsResult> {
  const res = await fetchFn(COINBASE_SUI_STATS_URL, {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'iwallet-sui-agent/1.0',
    },
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`Coinbase Exchange HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    open?: string | number;
    high?: string | number;
    low?: string | number;
    last?: string | number;
    volume?: string | number;
  };
  const toPosNum = (v: unknown): number | null => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const lastUsd = toPosNum(data?.last);
  const open24hUsd = toPosNum(data?.open);
  const high24hUsd = toPosNum(data?.high);
  const low24hUsd = toPosNum(data?.low);
  const volume24hSui = toPosNum(data?.volume);
  if (!lastUsd && !open24hUsd && !high24hUsd) {
    throw new Error('Empty Coinbase SUI-USD stats');
  }
  return { lastUsd, open24hUsd, high24hUsd, low24hUsd, volume24hSui };
}

async function fetchCoinGeckoSui(
  fetchFn: PriceFetchFn,
  targetCurrency: string
): Promise<CoinGeckoResult> {
  const lowerTarget = targetCurrency.toLowerCase();
  const vsList = lowerTarget === 'usd' ? 'usd' : `usd,${encodeURIComponent(lowerTarget)}`;
  const url = `${COINGECKO_SIMPLE_PRICE_BASE}?ids=sui&vs_currencies=${vsList}&include_market_cap=true&include_24hr_vol=true&include_24hr_change=true&include_last_updated_at=true`;
  const apiKey = (process.env.COINGECKO_API_KEY || '').trim();
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (apiKey) {
    headers['x-cg-demo-api-key'] = apiKey;
  }
  const res = await fetchFn(url, {
    headers,
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`CoinGecko HTTP ${res.status}`);
  }
  const data = (await res.json()) as { sui?: Record<string, number> };
  const sui = data?.sui;
  if (!sui || typeof sui !== 'object') {
    throw new Error('Invalid CoinGecko SUI payload');
  }
  const toPos = (v: unknown): number | null => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const changeRaw = Number(sui.usd_24h_change);
  const updatedSec = Number(sui.last_updated_at);
  return {
    priceUsd: toPos(sui.usd),
    priceTargetCurrency: lowerTarget === 'usd' ? toPos(sui.usd) : toPos(sui[lowerTarget]),
    change24hPct: Number.isFinite(changeRaw) ? Number(changeRaw.toFixed(2)) : null,
    volume24hUsd: toPos(sui.usd_24h_vol),
    marketCapUsd: toPos(sui.usd_market_cap),
    lastUpdatedMs: Number.isFinite(updatedSec) && updatedSec > 0 ? updatedSec * 1000 : null,
  };
}

async function resolveUsdFxRate(
  targetCurrency: string,
  fetchFn: PriceFetchFn,
  nowMs: number,
  useGlobalCache: boolean
): Promise<number> {
  if (targetCurrency === 'USD') return 1;
  if (
    useGlobalCache &&
    cachedFxRates &&
    nowMs - cachedFxRates.fetchedAtMs < DEFAULT_FX_CACHE_TTL_MS &&
    Number.isFinite(cachedFxRates.rates[targetCurrency]) &&
    cachedFxRates.rates[targetCurrency]! > 0
  ) {
    return cachedFxRates.rates[targetCurrency]!;
  }

  const res = await fetchFn(OPEN_ER_USD_RATES_URL, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`FX rate lookup HTTP ${res.status} for ${targetCurrency}`);
  }
  const data = (await res.json()) as { rates?: Record<string, number> };
  const rates = data?.rates || {};
  if (useGlobalCache && Object.keys(rates).length > 0) {
    cachedFxRates = { fetchedAtMs: nowMs, rates };
  }
  const rate = Number(rates[targetCurrency]);
  if (!Number.isFinite(rate) || rate <= 0) {
    throw new Error(`Unsupported quote currency "${targetCurrency}"`);
  }
  return rate;
}

function buildQuoteOutput(params: {
  base: CachedBaseQuote;
  currency: string;
  priceInCurrency: number;
  fxRateFromUsd: number;
  cached: boolean;
  stale: boolean;
  suiAmount?: number;
  fiatAmount?: number;
}): RealtimeSuiPriceQuote {
  const { base, currency, priceInCurrency, fxRateFromUsd, cached, stale } = params;
  const cleanPrice = Number(priceInCurrency.toFixed(priceInCurrency < 1 ? 6 : 4));
  const cleanPriceUsd = Number(base.priceUsd.toFixed(base.priceUsd < 1 ? 6 : 4));

  let suiToFiatConversion: SuiPriceConversionSummary | undefined;
  if (params.suiAmount !== undefined && Number.isFinite(params.suiAmount) && params.suiAmount > 0) {
    const suiAmt = Number(params.suiAmount);
    const fiatVal = suiAmt * priceInCurrency;
    const mist = BigInt(Math.round(suiAmt * 1_000_000_000)).toString();
    suiToFiatConversion = {
      direction: 'SUI_TO_FIAT',
      suiAmount: suiAmt,
      suiAmountMist: mist,
      fiatAmount: Number(fiatVal.toFixed(4)),
      currency,
      formattedSuiAmount: `${suiAmt.toLocaleString('en-US', {
        minimumFractionDigits: 0,
        maximumFractionDigits: 6,
      })} SUI`,
      formattedFiatAmount: formatFiatValue(fiatVal, currency),
    };
  }

  let fiatToSuiConversion: SuiPriceConversionSummary | undefined;
  if (
    params.fiatAmount !== undefined &&
    Number.isFinite(params.fiatAmount) &&
    params.fiatAmount > 0 &&
    priceInCurrency > 0
  ) {
    const fiatAmt = Number(params.fiatAmount);
    const suiEqRaw = fiatAmt / priceInCurrency;
    const mistBig = BigInt(Math.max(1, Math.round(suiEqRaw * 1_000_000_000)));
    const suiEq = Number(mistBig) / 1_000_000_000;
    fiatToSuiConversion = {
      direction: 'FIAT_TO_SUI',
      suiAmount: Number(suiEq.toFixed(6)),
      suiAmountMist: mistBig.toString(),
      fiatAmount: fiatAmt,
      currency,
      formattedSuiAmount: `${suiEq.toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 6,
      })} SUI`,
      formattedFiatAmount: formatFiatValue(fiatAmt, currency),
    };
  }

  return {
    symbol: 'SUI',
    currency,
    price: cleanPrice,
    priceUsd: cleanPriceUsd,
    formattedPrice: formatFiatValue(priceInCurrency, currency),
    formattedPriceUsd: formatFiatValue(base.priceUsd, 'USD'),
    fxRateFromUsd: Number(fxRateFromUsd.toFixed(6)),
    change24hPct: base.change24hPct,
    high24hUsd: base.high24hUsd !== null ? Number(base.high24hUsd.toFixed(4)) : null,
    low24hUsd: base.low24hUsd !== null ? Number(base.low24hUsd.toFixed(4)) : null,
    open24hUsd: base.open24hUsd !== null ? Number(base.open24hUsd.toFixed(4)) : null,
    volume24hSui: base.volume24hSui !== null ? Number(base.volume24hSui.toFixed(2)) : null,
    volume24hUsd: base.volume24hUsd !== null ? Math.round(base.volume24hUsd) : null,
    marketCapUsd: base.marketCapUsd !== null ? Math.round(base.marketCapUsd) : null,
    confidenceUsd: base.confidenceUsd !== null ? Number(base.confidenceUsd.toFixed(6)) : null,
    emaPriceUsd: base.emaPriceUsd !== null ? Number(base.emaPriceUsd.toFixed(4)) : null,
    source: base.primarySource,
    sourcesUsed: base.sourcesUsed,
    cached,
    stale,
    asOf: base.asOfIso,
    ...(suiToFiatConversion ? { suiToFiatConversion } : {}),
    ...(fiatToSuiConversion ? { fiatToSuiConversion } : {}),
  };
}

/**
 * Fetches the real-time SUI market price across Pyth Network Hermes v2 (`SUI/USD`),
 * Coinbase Exchange (`SUI-USD` 24h stats), and CoinGecko / Open ER-API (market cap & multi-fiat).
 */
export async function fetchRealtimeSuiPrice(
  options: FetchRealtimeSuiPriceOptions = {}
): Promise<RealtimeSuiPriceQuote> {
  const fetchFn: PriceFetchFn = options.fetchFn || globalThis.fetch.bind(globalThis);
  const nowMs = options.nowFn ? options.nowFn() : Date.now();
  const useGlobalCache = !options.fetchFn;
  const ttlMs = options.cacheTtlMs ?? DEFAULT_SPOT_CACHE_TTL_MS;
  const currency = normalizeQuoteCurrency(options.currency);

  if (
    !options.fresh &&
    useGlobalCache &&
    cachedSpotQuote &&
    nowMs - cachedSpotQuote.fetchedAtMs < ttlMs
  ) {
    const directFiat =
      currency === 'USD' ? cachedSpotQuote.priceUsd : cachedSpotQuote.directFiatPrices.get(currency);
    if (directFiat && directFiat > 0) {
      const fx = currency === 'USD' ? 1 : directFiat / cachedSpotQuote.priceUsd;
      return buildQuoteOutput({
        base: cachedSpotQuote,
        currency,
        priceInCurrency: directFiat,
        fxRateFromUsd: fx,
        cached: true,
        stale: false,
        suiAmount: options.suiAmount,
        fiatAmount: options.fiatAmount,
      });
    }
    try {
      const fx = await resolveUsdFxRate(currency, fetchFn, nowMs, useGlobalCache);
      const converted = cachedSpotQuote.priceUsd * fx;
      cachedSpotQuote.directFiatPrices.set(currency, converted);
      return buildQuoteOutput({
        base: cachedSpotQuote,
        currency,
        priceInCurrency: converted,
        fxRateFromUsd: fx,
        cached: true,
        stale: false,
        suiAmount: options.suiAmount,
        fiatAmount: options.fiatAmount,
      });
    } catch {
      // Fall through to full upstream fetch
    }
  }

  const [pythRes, cbRes, cgRes] = await Promise.allSettled([
    fetchPythSuiUsd(fetchFn),
    fetchCoinbaseSuiStats(fetchFn),
    fetchCoinGeckoSui(fetchFn, currency),
  ]);

  const pyth = pythRes.status === 'fulfilled' ? pythRes.value : null;
  const cb = cbRes.status === 'fulfilled' ? cbRes.value : null;
  const cg = cgRes.status === 'fulfilled' ? cgRes.value : null;

  const sourcesUsed: string[] = [];
  if (pyth) sourcesUsed.push('pyth-hermes');
  if (cb) sourcesUsed.push('coinbase');
  if (cg) sourcesUsed.push('coingecko');

  const priceUsd = pyth?.priceUsd ?? cb?.lastUsd ?? cg?.priceUsd ?? null;
  if (!priceUsd || priceUsd <= 0) {
    if (useGlobalCache && cachedSpotQuote) {
      const fallbackFx =
        currency === 'USD'
          ? 1
          : (cachedSpotQuote.directFiatPrices.get(currency) || cachedSpotQuote.priceUsd) /
            cachedSpotQuote.priceUsd;
      return buildQuoteOutput({
        base: cachedSpotQuote,
        currency,
        priceInCurrency: cachedSpotQuote.priceUsd * fallbackFx,
        fxRateFromUsd: fallbackFx,
        cached: true,
        stale: true,
        suiAmount: options.suiAmount,
        fiatAmount: options.fiatAmount,
      });
    }
    const reasons = [pythRes, cbRes, cgRes]
      .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      .map((r) => (r.reason instanceof Error ? r.reason.message : String(r.reason)))
      .join('; ');
    throw new Error(`Unable to fetch real-time SUI market price from upstream oracles (${reasons})`);
  }

  const primarySource: 'pyth-hermes' | 'coinbase' | 'coingecko' = pyth
    ? 'pyth-hermes'
    : cb?.lastUsd
      ? 'coinbase'
      : 'coingecko';

  const derivedCbChangePct =
    cb?.open24hUsd && cb.open24hUsd > 0
      ? Number((((priceUsd - cb.open24hUsd) / cb.open24hUsd) * 100).toFixed(2))
      : null;
  const change24hPct = cg?.change24hPct ?? derivedCbChangePct;
  const volume24hUsd =
    cg?.volume24hUsd ?? (cb?.volume24hSui ? cb.volume24hSui * priceUsd : null);

  const asOfMs = pyth?.publishTimeMs || cg?.lastUpdatedMs || nowMs;
  const directFiatPrices = new Map<string, number>([['USD', priceUsd]]);
  if (currency !== 'USD' && cg?.priceTargetCurrency && cg.priceUsd && cg.priceUsd > 0) {
    // Preserve CoinGecko's implied FX ratio applied to our authoritative spot USD price
    const impliedFx = cg.priceTargetCurrency / cg.priceUsd;
    directFiatPrices.set(currency, priceUsd * impliedFx);
  }

  const baseQuote: CachedBaseQuote = {
    fetchedAtMs: nowMs,
    priceUsd,
    change24hPct,
    high24hUsd: cb?.high24hUsd ?? null,
    low24hUsd: cb?.low24hUsd ?? null,
    open24hUsd: cb?.open24hUsd ?? null,
    volume24hSui: cb?.volume24hSui ?? null,
    volume24hUsd,
    marketCapUsd: cg?.marketCapUsd ?? null,
    confidenceUsd: pyth?.confidenceUsd ?? null,
    emaPriceUsd: pyth?.emaPriceUsd ?? null,
    primarySource,
    sourcesUsed,
    asOfIso: new Date(asOfMs).toISOString(),
    directFiatPrices,
  };

  if (useGlobalCache) {
    cachedSpotQuote = baseQuote;
  }

  let priceInCurrency = priceUsd;
  let fxRateFromUsd = 1;
  if (currency !== 'USD') {
    const cgConverted = directFiatPrices.get(currency);
    if (cgConverted && cgConverted > 0) {
      priceInCurrency = cgConverted;
      fxRateFromUsd = cgConverted / priceUsd;
    } else {
      fxRateFromUsd = await resolveUsdFxRate(currency, fetchFn, nowMs, useGlobalCache);
      priceInCurrency = priceUsd * fxRateFromUsd;
      baseQuote.directFiatPrices.set(currency, priceInCurrency);
      if (!baseQuote.sourcesUsed.includes('open-er-fx')) {
        baseQuote.sourcesUsed.push('open-er-fx');
      }
    }
  }

  return buildQuoteOutput({
    base: baseQuote,
    currency,
    priceInCurrency,
    fxRateFromUsd,
    cached: false,
    stale: false,
    suiAmount: options.suiAmount,
    fiatAmount: options.fiatAmount,
  });
}
