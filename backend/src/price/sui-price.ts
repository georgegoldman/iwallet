export const PYTH_SUI_USD_FEED_ID =
  '0x23d7315113f5b1d3ba7a83604c44b94d79f4fd69af77f804fc7f920a6dc65744';

const PYTH_HERMES_LATEST_URL = `https://hermes.pyth.network/v2/updates/price/latest?ids[]=${PYTH_SUI_USD_FEED_ID}&parsed=true`;
const COINBASE_SUI_STATS_URL = 'https://api.exchange.coinbase.com/products/SUI-USD/stats';
const BINANCE_SUI_TICKER_URL = 'https://api.binance.com/api/v3/ticker/24hr?symbol=SUIUSDT';
const COINGECKO_SIMPLE_PRICE_BASE = 'https://api.coingecko.com/api/v3/simple/price';
const COINPAPRIKA_SUI_URL = 'https://api.coinpaprika.com/v1/tickers/sui-sui';
const MEXC_SUI_TICKER_URL = 'https://api.mexc.com/api/v3/ticker/24hr?symbol=SUIUSDT';
const GATEIO_SUI_TICKER_URL = 'https://api.gateio.ws/api/v4/spot/tickers?currency_pair=SUI_USDT';
const COINMARKETCAP_SUI_URL =
  'https://pro-api.coinmarketcap.com/v2/cryptocurrency/quotes/latest?slug=sui&convert=USD';
const COINSTATS_SUI_URL = 'https://openapiv1.coinstats.app/coins/sui';
const MESSARI_SUI_URL = 'https://data.messari.io/api/v1/assets/sui/metrics/market-data';
const DEFILLAMA_SUI_PRICE_URL = 'https://coins.llama.fi/prices/current/coingecko:sui';
const GECKOTERMINAL_SUI_PRICE_URL =
  'https://api.geckoterminal.com/api/v2/simple/networks/sui-network/token_price/0x0000000000000000000000000000000000000000000000000000000000000002%3A%3Asui%3A%3ASUI?include_24hr_vol=true&include_24hr_price_change=true&include_market_cap=true';
const OPEN_ER_USD_RATES_URL = 'https://open.er-api.com/v6/latest/USD';

const DEFAULT_SPOT_CACHE_TTL_MS = 10_000;
const DEFAULT_FX_CACHE_TTL_MS = 60_000;
const FAST_ORACLE_TIMEOUT_MS = 3_500;
const UPSTREAM_TIMEOUT_MS = 8_000;
const ENRICHMENT_GRACE_MS = 1_500;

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

export type SuiPricePrimarySource =
  | 'pyth-hermes'
  | 'coinbase'
  | 'coingecko'
  | 'coinpaprika'
  | 'binance'
  | 'mexc'
  | 'gateio'
  | 'coinmarketcap'
  | 'coinstats'
  | 'messari'
  | 'defillama'
  | 'geckoterminal';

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
  source: SuiPricePrimarySource | 'cache';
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

interface DefiLlamaSuiResult {
  priceUsd: number;
  timestampMs: number | null;
}

interface GeckoTerminalSuiResult {
  priceUsd: number;
  change24hPct: number | null;
  volume24hUsd: number | null;
  marketCapUsd: number | null;
}

interface GenericMarketOracleResult {
  source:
    | 'coinpaprika'
    | 'binance'
    | 'mexc'
    | 'gateio'
    | 'coinmarketcap'
    | 'coinstats'
    | 'messari';
  priceUsd: number;
  change24hPct: number | null;
  high24hUsd: number | null;
  low24hUsd: number | null;
  open24hUsd: number | null;
  volume24hSui: number | null;
  volume24hUsd: number | null;
  marketCapUsd: number | null;
  asOfMs: number | null;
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
  primarySource: SuiPricePrimarySource;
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
    signal: AbortSignal.timeout(FAST_ORACLE_TIMEOUT_MS),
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
    signal: AbortSignal.timeout(FAST_ORACLE_TIMEOUT_MS),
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

async function fetchDefiLlamaSui(fetchFn: PriceFetchFn): Promise<DefiLlamaSuiResult> {
  const res = await fetchFn(DEFILLAMA_SUI_PRICE_URL, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`DeFiLlama HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    coins?: Record<string, { price?: number | string; timestamp?: number }>;
  };
  const entry = data?.coins?.['coingecko:sui'];
  const priceUsd = Number(entry?.price);
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) {
    throw new Error('Invalid DeFiLlama SUI payload');
  }
  const tsSec = Number(entry?.timestamp);
  return {
    priceUsd,
    timestampMs: Number.isFinite(tsSec) && tsSec > 0 ? tsSec * 1000 : null,
  };
}

async function fetchGeckoTerminalSui(fetchFn: PriceFetchFn): Promise<GeckoTerminalSuiResult> {
  const res = await fetchFn(GECKOTERMINAL_SUI_PRICE_URL, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`GeckoTerminal HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    data?: {
      attributes?: {
        token_prices?: Record<string, string | number>;
        h24_price_change_percentage?: Record<string, string | number>;
        h24_volume_usd?: Record<string, string | number>;
        market_cap_usd?: Record<string, string | number>;
      };
    };
  };
  const attrs = data?.data?.attributes;
  const priceMap = attrs?.token_prices || {};
  const firstKey = Object.keys(priceMap)[0];
  const priceUsd = firstKey ? Number(priceMap[firstKey]) : NaN;
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) {
    throw new Error('Invalid GeckoTerminal SUI payload');
  }
  const toPos = (v: unknown): number | null => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const changeRaw = firstKey ? Number(attrs?.h24_price_change_percentage?.[firstKey]) : NaN;
  return {
    priceUsd,
    change24hPct: Number.isFinite(changeRaw) ? Number(changeRaw.toFixed(2)) : null,
    volume24hUsd: firstKey ? toPos(attrs?.h24_volume_usd?.[firstKey]) : null,
    marketCapUsd: firstKey ? toPos(attrs?.market_cap_usd?.[firstKey]) : null,
  };
}

function toPosNum(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function toFinitePct(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? Number(n.toFixed(2)) : null;
}

async function fetchCoinPaprikaSui(fetchFn: PriceFetchFn): Promise<GenericMarketOracleResult> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'iwallet-sui-agent/1.0',
  };
  const key = (process.env.COINPAPRIKA_API_KEY || '').trim();
  if (key) headers.Authorization = key;
  const res = await fetchFn(COINPAPRIKA_SUI_URL, {
    headers,
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`CoinPaprika HTTP ${res.status}`);
  const data = (await res.json()) as {
    last_updated?: string;
    quotes?: {
      USD?: {
        price?: number;
        volume_24h?: number;
        market_cap?: number;
        percent_change_24h?: number;
      };
    };
  };
  const usd = data?.quotes?.USD;
  const priceUsd = toPosNum(usd?.price);
  if (!priceUsd) throw new Error('Invalid CoinPaprika SUI payload');
  const parsedTs = data?.last_updated ? Date.parse(data.last_updated) : NaN;
  return {
    source: 'coinpaprika',
    priceUsd,
    change24hPct: toFinitePct(usd?.percent_change_24h),
    high24hUsd: null,
    low24hUsd: null,
    open24hUsd: null,
    volume24hSui: null,
    volume24hUsd: toPosNum(usd?.volume_24h),
    marketCapUsd: toPosNum(usd?.market_cap),
    asOfMs: Number.isFinite(parsedTs) && parsedTs > 0 ? parsedTs : null,
  };
}

async function fetchBinanceSui(fetchFn: PriceFetchFn): Promise<GenericMarketOracleResult> {
  const res = await fetchFn(BINANCE_SUI_TICKER_URL, {
    headers: { Accept: 'application/json', 'User-Agent': 'iwallet-sui-agent/1.0' },
    signal: AbortSignal.timeout(FAST_ORACLE_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Binance HTTP ${res.status}`);
  const d = (await res.json()) as Record<string, unknown>;
  const priceUsd = toPosNum(d?.lastPrice);
  if (!priceUsd) throw new Error('Invalid Binance SUI payload');
  return {
    source: 'binance',
    priceUsd,
    change24hPct: toFinitePct(d?.priceChangePercent),
    high24hUsd: toPosNum(d?.highPrice),
    low24hUsd: toPosNum(d?.lowPrice),
    open24hUsd: toPosNum(d?.openPrice),
    volume24hSui: toPosNum(d?.volume),
    volume24hUsd: toPosNum(d?.quoteVolume),
    marketCapUsd: null,
    asOfMs: null,
  };
}

async function fetchMexcSui(fetchFn: PriceFetchFn): Promise<GenericMarketOracleResult> {
  const res = await fetchFn(MEXC_SUI_TICKER_URL, {
    headers: { Accept: 'application/json', 'User-Agent': 'iwallet-sui-agent/1.0' },
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`MEXC HTTP ${res.status}`);
  const d = (await res.json()) as Record<string, unknown>;
  const priceUsd = toPosNum(d?.lastPrice);
  if (!priceUsd) throw new Error('Invalid MEXC SUI payload');
  const rawPctRatio = Number(d?.priceChangePercent);
  // MEXC /api/v3/ticker/24hr returns decimal ratio (e.g. 0.0204 => +2.04%)
  const change24hPct = Number.isFinite(rawPctRatio)
    ? Number((Math.abs(rawPctRatio) <= 1.5 ? rawPctRatio * 100 : rawPctRatio).toFixed(2))
    : null;
  return {
    source: 'mexc',
    priceUsd,
    change24hPct,
    high24hUsd: toPosNum(d?.highPrice),
    low24hUsd: toPosNum(d?.lowPrice),
    open24hUsd: toPosNum(d?.openPrice),
    volume24hSui: toPosNum(d?.volume),
    volume24hUsd: toPosNum(d?.quoteVolume),
    marketCapUsd: null,
    asOfMs: null,
  };
}

async function fetchGateIoSui(fetchFn: PriceFetchFn): Promise<GenericMarketOracleResult> {
  const res = await fetchFn(GATEIO_SUI_TICKER_URL, {
    headers: { Accept: 'application/json', 'User-Agent': 'iwallet-sui-agent/1.0' },
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Gate.io HTTP ${res.status}`);
  const arr = (await res.json()) as Array<Record<string, unknown>>;
  const d = Array.isArray(arr) ? arr[0] : null;
  const priceUsd = toPosNum(d?.last);
  if (!priceUsd) throw new Error('Invalid Gate.io SUI payload');
  return {
    source: 'gateio',
    priceUsd,
    change24hPct: toFinitePct(d?.change_percentage),
    high24hUsd: toPosNum(d?.high_24h),
    low24hUsd: toPosNum(d?.low_24h),
    open24hUsd: null,
    volume24hSui: toPosNum(d?.base_volume),
    volume24hUsd: toPosNum(d?.quote_volume),
    marketCapUsd: null,
    asOfMs: null,
  };
}

async function fetchCoinMarketCapSui(fetchFn: PriceFetchFn): Promise<GenericMarketOracleResult> {
  const key = (process.env.COINMARKETCAP_API_KEY || '').trim();
  if (!key) throw new Error('COINMARKETCAP_API_KEY not configured');
  const res = await fetchFn(COINMARKETCAP_SUI_URL, {
    headers: { Accept: 'application/json', 'X-CMC_PRO_API_KEY': key },
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`CoinMarketCap HTTP ${res.status}`);
  const body = (await res.json()) as {
    data?: Record<string, { quote?: { USD?: Record<string, unknown> } } | Array<{ quote?: { USD?: Record<string, unknown> } }>>;
  };
  const firstEntry = body?.data ? Object.values(body.data)[0] : null;
  const coinObj = Array.isArray(firstEntry) ? firstEntry[0] : firstEntry;
  const usd = coinObj?.quote?.USD;
  const priceUsd = toPosNum(usd?.price);
  if (!priceUsd) throw new Error('Invalid CoinMarketCap SUI payload');
  const parsedTs = typeof usd?.last_updated === 'string' ? Date.parse(usd.last_updated) : NaN;
  return {
    source: 'coinmarketcap',
    priceUsd,
    change24hPct: toFinitePct(usd?.percent_change_24h),
    high24hUsd: null,
    low24hUsd: null,
    open24hUsd: null,
    volume24hSui: null,
    volume24hUsd: toPosNum(usd?.volume_24h),
    marketCapUsd: toPosNum(usd?.market_cap),
    asOfMs: Number.isFinite(parsedTs) && parsedTs > 0 ? parsedTs : null,
  };
}

async function fetchCoinStatsSui(fetchFn: PriceFetchFn): Promise<GenericMarketOracleResult> {
  const key = (process.env.COINSTATS_API_KEY || '').trim();
  if (!key) throw new Error('COINSTATS_API_KEY not configured');
  const res = await fetchFn(COINSTATS_SUI_URL, {
    headers: { Accept: 'application/json', 'X-API-KEY': key },
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`CoinStats HTTP ${res.status}`);
  const d = (await res.json()) as Record<string, unknown>;
  const priceUsd = toPosNum(d?.price);
  if (!priceUsd) throw new Error('Invalid CoinStats SUI payload');
  return {
    source: 'coinstats',
    priceUsd,
    change24hPct: toFinitePct(d?.priceChange1d),
    high24hUsd: null,
    low24hUsd: null,
    open24hUsd: null,
    volume24hSui: null,
    volume24hUsd: toPosNum(d?.volume),
    marketCapUsd: toPosNum(d?.marketCap),
    asOfMs: null,
  };
}

async function fetchMessariSui(fetchFn: PriceFetchFn): Promise<GenericMarketOracleResult> {
  const key = (process.env.MESSARI_API_KEY || '').trim();
  if (!key) throw new Error('MESSARI_API_KEY not configured');
  const res = await fetchFn(MESSARI_SUI_URL, {
    headers: { Accept: 'application/json', 'x-messari-api-key': key },
    signal: AbortSignal.timeout(FAST_ORACLE_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Messari HTTP ${res.status}`);
  const body = (await res.json()) as { data?: { market_data?: Record<string, any> } };
  const md = body?.data?.market_data;
  const priceUsd = toPosNum(md?.price_usd);
  if (!priceUsd) throw new Error('Invalid Messari SUI payload');
  return {
    source: 'messari',
    priceUsd,
    change24hPct: toFinitePct(md?.percent_change_usd_last_24_hours),
    high24hUsd: toPosNum(md?.ohlcv_last_24_hour?.high),
    low24hUsd: toPosNum(md?.ohlcv_last_24_hour?.low),
    open24hUsd: toPosNum(md?.ohlcv_last_24_hour?.open),
    volume24hSui: null,
    volume24hUsd: toPosNum(md?.volume_last_24_hours),
    marketCapUsd: null,
    asOfMs: null,
  };
}

/**
 * Awaits parallel oracle promises, returning early once at least one valid price resolves
 * and `graceMs` elapses for sibling enrichment — preventing any hung/blocked exchange from
 * delaying live price lookups.
 */
async function settleOraclesWithGrace<T extends readonly Promise<any>[]>(
  promises: T,
  hasValidPrice: (idx: number, val: any) => boolean,
  graceMs: number
): Promise<Array<PromiseSettledResult<any>>> {
  if (graceMs <= 0) {
    return Promise.allSettled(promises);
  }
  return new Promise((resolve) => {
    const results: Array<PromiseSettledResult<any>> = promises.map(() => ({
      status: 'rejected' as const,
      reason: new Error('Oracle still pending after fast-winner grace window'),
    }));
    let settledCount = 0;
    let graceTimer: NodeJS.Timeout | null = null;
    let finished = false;

    const finish = () => {
      if (finished) return;
      finished = true;
      if (graceTimer) clearTimeout(graceTimer);
      resolve(results);
    };

    promises.forEach((p, idx) => {
      p.then(
        (value) => {
          results[idx] = { status: 'fulfilled', value };
          settledCount += 1;
          if (settledCount === promises.length) {
            finish();
          } else if (!graceTimer && hasValidPrice(idx, value)) {
            graceTimer = setTimeout(finish, graceMs);
            graceTimer.unref?.();
          }
        },
        (reason) => {
          results[idx] = { status: 'rejected', reason };
          settledCount += 1;
          if (settledCount === promises.length) {
            finish();
          }
        }
      );
    });
  });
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

  const optionalKeyedTasks: Array<Promise<GenericMarketOracleResult>> = [];
  if ((process.env.COINMARKETCAP_API_KEY || '').trim()) {
    optionalKeyedTasks.push(fetchCoinMarketCapSui(fetchFn));
  }
  if ((process.env.COINSTATS_API_KEY || '').trim()) {
    optionalKeyedTasks.push(fetchCoinStatsSui(fetchFn));
  }
  if ((process.env.MESSARI_API_KEY || '').trim()) {
    optionalKeyedTasks.push(fetchMessariSui(fetchFn));
  }

  const allOraclePromises = [
    fetchPythSuiUsd(fetchFn),
    fetchCoinbaseSuiStats(fetchFn),
    fetchCoinGeckoSui(fetchFn, currency),
    fetchCoinPaprikaSui(fetchFn),
    fetchBinanceSui(fetchFn),
    fetchMexcSui(fetchFn),
    fetchGateIoSui(fetchFn),
    fetchDefiLlamaSui(fetchFn),
    fetchGeckoTerminalSui(fetchFn),
    ...optionalKeyedTasks,
  ] as const;

  const settled = await settleOraclesWithGrace(
    allOraclePromises,
    (idx, val) => {
      if (!val || typeof val !== 'object') return false;
      if (idx === 1) return Boolean(val.lastUsd && val.lastUsd > 0);
      return Boolean(val.priceUsd && val.priceUsd > 0);
    },
    useGlobalCache ? ENRICHMENT_GRACE_MS : 0
  );

  const [pythRes, cbRes, cgRes, paprikaRes, binanceRes, mexcRes, gateRes, llamaRes, gtRes, ...keyedRes] =
    settled;

  const pyth: PythQuoteResult | null = pythRes?.status === 'fulfilled' ? pythRes.value : null;
  const cb: CoinbaseStatsResult | null = cbRes?.status === 'fulfilled' ? cbRes.value : null;
  const cg: CoinGeckoResult | null = cgRes?.status === 'fulfilled' ? cgRes.value : null;
  const paprika: GenericMarketOracleResult | null =
    paprikaRes?.status === 'fulfilled' ? paprikaRes.value : null;
  const binance: GenericMarketOracleResult | null =
    binanceRes?.status === 'fulfilled' ? binanceRes.value : null;
  const mexc: GenericMarketOracleResult | null =
    mexcRes?.status === 'fulfilled' ? mexcRes.value : null;
  const gate: GenericMarketOracleResult | null =
    gateRes?.status === 'fulfilled' ? gateRes.value : null;
  const llama: DefiLlamaSuiResult | null = llamaRes?.status === 'fulfilled' ? llamaRes.value : null;
  const gt: GeckoTerminalSuiResult | null = gtRes?.status === 'fulfilled' ? gtRes.value : null;
  const keyedOracles: GenericMarketOracleResult[] = keyedRes
    .filter((r): r is PromiseFulfilledResult<GenericMarketOracleResult> => r?.status === 'fulfilled')
    .map((r) => r.value);

  const genericOracles = [paprika, binance, mexc, gate, ...keyedOracles].filter(
    (o): o is GenericMarketOracleResult => Boolean(o && o.priceUsd > 0)
  );

  const sourcesUsed: string[] = [];
  if (pyth) sourcesUsed.push('pyth-hermes');
  if (cb) sourcesUsed.push('coinbase');
  if (cg) sourcesUsed.push('coingecko');
  for (const o of genericOracles) sourcesUsed.push(o.source);
  if (llama) sourcesUsed.push('defillama');
  if (gt) sourcesUsed.push('geckoterminal');

  const firstGeneric = genericOracles[0] ?? null;
  const priceUsd =
    pyth?.priceUsd ??
    cb?.lastUsd ??
    cg?.priceUsd ??
    firstGeneric?.priceUsd ??
    llama?.priceUsd ??
    gt?.priceUsd ??
    null;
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
    const reasons = settled
      .filter((r): r is PromiseRejectedResult => r?.status === 'rejected')
      .slice(0, 5)
      .map((r) => (r.reason instanceof Error ? r.reason.message : String(r.reason)))
      .join('; ');
    throw new Error(`Unable to fetch real-time SUI market price from upstream oracles (${reasons})`);
  }

  const primarySource: SuiPricePrimarySource = pyth
    ? 'pyth-hermes'
    : cb?.lastUsd
      ? 'coinbase'
      : cg?.priceUsd
        ? 'coingecko'
        : firstGeneric
          ? firstGeneric.source
          : llama?.priceUsd
            ? 'defillama'
            : 'geckoterminal';

  const derivedCbChangePct =
    cb?.open24hUsd && cb.open24hUsd > 0
      ? Number((((priceUsd - cb.open24hUsd) / cb.open24hUsd) * 100).toFixed(2))
      : null;
  const genericWithChange = genericOracles.find((o) => o.change24hPct !== null);
  const genericWithHighLow = genericOracles.find((o) => o.high24hUsd !== null || o.low24hUsd !== null);
  const genericWithOpen = genericOracles.find((o) => o.open24hUsd !== null);
  const genericWithVolSui = genericOracles.find((o) => o.volume24hSui !== null);
  const genericWithVolUsd = genericOracles.find((o) => o.volume24hUsd !== null);
  const genericWithMcap = genericOracles.find((o) => o.marketCapUsd !== null);
  const genericWithTs = genericOracles.find((o) => o.asOfMs !== null);

  const change24hPct =
    cg?.change24hPct ?? genericWithChange?.change24hPct ?? gt?.change24hPct ?? derivedCbChangePct;
  const volume24hUsd =
    cg?.volume24hUsd ??
    genericWithVolUsd?.volume24hUsd ??
    gt?.volume24hUsd ??
    (cb?.volume24hSui ? cb.volume24hSui * priceUsd : null);

  const asOfMs =
    pyth?.publishTimeMs || cg?.lastUpdatedMs || genericWithTs?.asOfMs || llama?.timestampMs || nowMs;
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
    high24hUsd: cb?.high24hUsd ?? genericWithHighLow?.high24hUsd ?? null,
    low24hUsd: cb?.low24hUsd ?? genericWithHighLow?.low24hUsd ?? null,
    open24hUsd: cb?.open24hUsd ?? genericWithOpen?.open24hUsd ?? null,
    volume24hSui: cb?.volume24hSui ?? genericWithVolSui?.volume24hSui ?? null,
    volume24hUsd,
    marketCapUsd: cg?.marketCapUsd ?? genericWithMcap?.marketCapUsd ?? gt?.marketCapUsd ?? null,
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
