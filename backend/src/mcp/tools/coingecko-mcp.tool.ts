import { z } from 'zod';
import {
  coinGeckoMcpClientSingleton,
  type CoinGeckoMcpClientService,
} from '../../coingecko-mcp/coingecko-mcp.client.js';
import { asError, asText, defineTool, type McpToolDefinition } from './types.js';

export interface CoinGeckoMcpToolDeps {
  client?: CoinGeckoMcpClientService;
}

export const COINGECKO_MCP_QUERY_TYPES = [
  'global_market',
  'compare_prices',
  'top_coins',
  'trending',
  'coin_history',
  'coin_ohlc',
  'categories',
  'exchanges',
] as const;

export type CoinGeckoMcpQueryType = (typeof COINGECKO_MCP_QUERY_TYPES)[number];

const COINGECKO_ID_ALIASES: Record<string, string> = {
  btc: 'bitcoin',
  bitcoin: 'bitcoin',
  xbt: 'bitcoin',
  eth: 'ethereum',
  ether: 'ethereum',
  ethereum: 'ethereum',
  sol: 'solana',
  solana: 'solana',
  sui: 'sui',
  usdt: 'tether',
  tether: 'tether',
  usdc: 'usd-coin',
  'usd-coin': 'usd-coin',
  bnb: 'binancecoin',
  binance: 'binancecoin',
  xrp: 'ripple',
  ripple: 'ripple',
  ada: 'cardano',
  cardano: 'cardano',
  doge: 'dogecoin',
  dogecoin: 'dogecoin',
  trx: 'tron',
  tron: 'tron',
  ton: 'the-open-network',
  toncoin: 'the-open-network',
  avax: 'avalanche-2',
  avalanche: 'avalanche-2',
  link: 'chainlink',
  chainlink: 'chainlink',
  dot: 'polkadot',
  polkadot: 'polkadot',
  ltc: 'litecoin',
  litecoin: 'litecoin',
  bch: 'bitcoin-cash',
  'bitcoin cash': 'bitcoin-cash',
  shib: 'shiba-inu',
  shiba: 'shiba-inu',
  pepe: 'pepe',
  arb: 'arbitrum',
  arbitrum: 'arbitrum',
  op: 'optimism',
  optimism: 'optimism',
  matic: 'polygon-ecosystem-token',
  pol: 'polygon-ecosystem-token',
  polygon: 'polygon-ecosystem-token',
  uni: 'uniswap',
  uniswap: 'uniswap',
  aave: 'aave',
  near: 'near',
  apt: 'aptos',
  aptos: 'aptos',
  sei: 'sei-network',
  tia: 'celestia',
  celestia: 'celestia',
  inj: 'injective-protocol',
  injective: 'injective-protocol',
  tao: 'bittensor',
  bittensor: 'bittensor',
  hype: 'hyperliquid',
  hyperliquid: 'hyperliquid',
  jup: 'jupiter-exchange-solana',
  jupiter: 'jupiter-exchange-solana',
  bonk: 'bonk',
  wif: 'dogwifcoin',
  dogwifhat: 'dogwifcoin',
  deep: 'deep',
  deepbook: 'deep',
  wal: 'walrus-2',
  walrus: 'walrus-2',
  render: 'render-token',
  rndr: 'render-token',
  fet: 'fetch-ai',
  xlm: 'stellar',
  stellar: 'stellar',
  hbar: 'hedera-hashgraph',
  hedera: 'hedera-hashgraph',
  kas: 'kaspa',
  kaspa: 'kaspa',
  stx: 'blockstack',
  stacks: 'blockstack',
  atom: 'cosmos',
  cosmos: 'cosmos',
  icp: 'internet-computer',
  fil: 'filecoin',
  filecoin: 'filecoin',
  wld: 'worldcoin-wld',
  worldcoin: 'worldcoin-wld',
  ena: 'ethena',
  ethena: 'ethena',
  ondo: 'ondo-finance',
  pendle: 'pendle',
  pyth: 'pyth-network',
  jto: 'jito-governance-token',
  jito: 'jito-governance-token',
  ray: 'raydium',
  raydium: 'raydium',
};

const VALID_OHLC_DAYS = [1, 7, 14, 30, 90, 180, 365] as const;

export function normalizeCoinGeckoIds(raw?: string | string[]): string[] {
  const parts = Array.isArray(raw)
    ? raw
    : String(raw || '')
        .split(/[\s,;|/]+/)
        .map((s) => s.trim());

  const out: string[] = [];
  const seen = new Set<string>();
  for (const rawPart of parts) {
    const cleaned = String(rawPart || '')
      .trim()
      .replace(/^\$/, '')
      .toLowerCase();
    if (!cleaned) continue;
    const mapped = COINGECKO_ID_ALIASES[cleaned] || cleaned.replace(/\s+/g, '-');
    if (mapped && !seen.has(mapped)) {
      seen.add(mapped);
      out.push(mapped);
    }
  }
  return out;
}

function normalizeOhlcDays(raw?: number | string): string {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return '7';
  let nearest: number = VALID_OHLC_DAYS[0];
  let bestDiff = Math.abs(n - nearest);
  for (const d of VALID_OHLC_DAYS) {
    const diff = Math.abs(n - d);
    if (diff < bestDiff) {
      bestDiff = diff;
      nearest = d;
    }
  }
  return String(nearest);
}

/**
 * Deterministic compiler from structured `queryType` presets into live-verified
 * CoinGecko Official MCP SDK TypeScript code (zero TypeScript diagnostic failures).
 */
export function compileCoinGeckoPresetCode(args: {
  queryType: CoinGeckoMcpQueryType;
  ids?: string | string[];
  vsCurrency?: string;
  days?: number | string;
  limit?: number;
}): { code: string; resolvedIntent: string } {
  const vsCurrency = String(args.vsCurrency || 'usd')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '') || 'usd';
  const limit = Math.max(1, Math.min(50, Math.round(Number(args.limit || 12))));
  const normalizedIds = normalizeCoinGeckoIds(args.ids);

  switch (args.queryType) {
    case 'global_market':
      return {
        code: 'async function run(client) { return await client.global.get(); }',
        resolvedIntent: 'Global crypto market cap, volume, and dominance breakdown',
      };

    case 'compare_prices': {
      const idsList =
        normalizedIds.length > 0 ? normalizedIds.slice(0, 25) : ['bitcoin', 'ethereum', 'solana', 'sui'];
      const idsCsv = idsList.join(',');
      return {
        code: `async function run(client) {
  const markets = await client.coins.markets.get({
    vs_currency: ${JSON.stringify(vsCurrency)},
    ids: ${JSON.stringify(idsCsv)},
    order: "market_cap_desc",
    per_page: ${Math.max(10, idsList.length)},
    page: 1,
    price_change_percentage: "1h,24h,7d",
  });
  if (Array.isArray(markets) && markets.length > 0) return markets;
  return await client.simple.price.get({
    ids: ${JSON.stringify(idsCsv)},
    vs_currencies: ${JSON.stringify(vsCurrency)},
    include_24hr_change: true,
    include_market_cap: true,
    include_24hr_vol: true,
  });
}`,
        resolvedIntent: `Compare live market metrics for ${idsCsv}`,
      };
    }

    case 'top_coins':
      return {
        code: `async function run(client) {
  return await client.coins.markets.get({
    vs_currency: ${JSON.stringify(vsCurrency)},
    order: "market_cap_desc",
    per_page: ${limit},
    page: 1,
    price_change_percentage: "1h,24h,7d",
  });
}`,
        resolvedIntent: `Top ${limit} cryptocurrencies by market cap`,
      };

    case 'trending':
      return {
        code: 'async function run(client) { return await client.search.trending.get(); }',
        resolvedIntent: 'Trending coins, NFTs, and categories on CoinGecko right now',
      };

    case 'coin_history': {
      const coinId = normalizedIds[0] || 'bitcoin';
      const daysNum = Number(args.days);
      const days =
        String(args.days || '').trim().toLowerCase() === 'max'
          ? 'max'
          : Number.isFinite(daysNum) && daysNum > 0
            ? String(Math.min(365, Math.round(daysNum)))
            : '7';
      return {
        code: `async function run(client) {
  return await client.coins.marketChart.get(${JSON.stringify(coinId)}, {
    vs_currency: ${JSON.stringify(vsCurrency)},
    days: ${JSON.stringify(days)},
  });
}`,
        resolvedIntent: `${coinId} ${days}d historical price & volume chart`,
      };
    }

    case 'coin_ohlc': {
      const coinId = normalizedIds[0] || 'bitcoin';
      const days = normalizeOhlcDays(args.days ?? 7);
      return {
        code: `async function run(client) {
  return await client.coins.ohlc.get(${JSON.stringify(coinId)}, {
    vs_currency: ${JSON.stringify(vsCurrency)},
    days: ${JSON.stringify(days)},
  });
}`,
        resolvedIntent: `${coinId} ${days}d OHLC candlestick data`,
      };
    }

    case 'categories':
      return {
        code: 'async function run(client) { return await client.coins.categories.get({ order: "market_cap_desc" }); }',
        resolvedIntent: 'Top crypto market categories by market cap and 24h change',
      };

    case 'exchanges':
      return {
        code: `async function run(client) { return await client.exchanges.get({ per_page: ${limit}, page: 1 }); }`,
        resolvedIntent: `Top ${limit} crypto exchanges by trust score and 24h BTC volume`,
      };
  }
}

/**
 * Auto-repairs the most common LLM CoinGecko SDK method typos before hitting remote MCP
 * (e.g. `client.coins.global()` or `client.global()` -> `client.global.get()`).
 */
export function repairCommonCoinGeckoSdkTypos(code: string): string {
  return String(code || '')
    .replace(/\bclient\.coins\.global\s*\(/g, 'client.global.get(')
    .replace(/\bclient\.global\s*\(/g, 'client.global.get(')
    .replace(/\bclient\.simple\.price\s*\(/g, 'client.simple.price.get(')
    .replace(/\bclient\.coins\.markets\s*\(/g, 'client.coins.markets.get(')
    .replace(/\bclient\.search\.trending\s*\(/g, 'client.search.trending.get(')
    .replace(/\bclient\.coins\.marketChart\s*\(/g, 'client.coins.marketChart.get(')
    .replace(/\bclient\.coins\.ohlc\s*\(/g, 'client.coins.ohlc.get(')
    .replace(/\bclient\.coins\.categories\.getList\s*\(/g, 'client.coins.categories.get(')
    .replace(/\bclient\.coins\.categories\s*\(/g, 'client.coins.categories.get(')
    .replace(/\bclient\.exchanges\.getList\s*\(/g, 'client.exchanges.get(')
    .replace(/\bclient\.exchanges\s*\(/g, 'client.exchanges.get(');
}

const VERIFIED_SDK_CHEATSHEET = [
  'client.global.get()',
  'client.coins.markets.get({ vs_currency: "usd", ids: "bitcoin,ethereum,solana,sui", order: "market_cap_desc", per_page: 10, page: 1, price_change_percentage: "1h,24h,7d" })',
  'client.simple.price.get({ ids: "bitcoin,ethereum,solana,sui", vs_currencies: "usd", include_24hr_change: true, include_market_cap: true, include_24hr_vol: true })',
  'client.search.trending.get()',
  'client.coins.marketChart.get("bitcoin", { vs_currency: "usd", days: "7" })',
  'client.coins.ohlc.get("bitcoin", { vs_currency: "usd", days: "7" })',
  'client.coins.categories.get({ order: "market_cap_desc" })',
  'client.exchanges.get({ per_page: 10, page: 1 })',
];

export async function executeCoinGeckoMcpSearchDocs(
  args: {
    query: string;
    language?: 'typescript' | 'javascript' | 'http' | 'python';
    detail?: 'default' | 'verbose';
  },
  deps?: CoinGeckoMcpToolDeps
) {
  try {
    const client = deps?.client ?? coinGeckoMcpClientSingleton;
    const res = await client.searchDocs({
      query: args.query,
      language: args.language || 'typescript',
      detail: args.detail,
    });
    return asText(res);
  } catch (error) {
    return asError('Error querying CoinGecko Official MCP docs', error);
  }
}

export async function executeCoinGeckoMcpRun(
  args: {
    queryType?: CoinGeckoMcpQueryType;
    ids?: string | string[];
    vsCurrency?: string;
    days?: number | string;
    limit?: number;
    code?: string;
    intent?: string;
    upstreamTool?: string;
    upstreamArgs?: Record<string, unknown>;
  },
  deps?: CoinGeckoMcpToolDeps
) {
  try {
    const client = deps?.client ?? coinGeckoMcpClientSingleton;
    if (args.upstreamTool && args.upstreamTool.trim()) {
      const res = await client.callUpstreamTool(
        args.upstreamTool.trim(),
        args.upstreamArgs && typeof args.upstreamArgs === 'object' ? args.upstreamArgs : {}
      );
      return asText(res);
    }

    let cleanCode = '';
    let resolvedIntent = args.intent;
    if (args.queryType) {
      const compiled = compileCoinGeckoPresetCode({
        queryType: args.queryType,
        ids: args.ids,
        vsCurrency: args.vsCurrency,
        days: args.days,
        limit: args.limit,
      });
      cleanCode = compiled.code;
      resolvedIntent = args.intent || compiled.resolvedIntent;
    } else {
      cleanCode = repairCommonCoinGeckoSdkTypos(String(args.code || '').trim());
    }

    if (!cleanCode) {
      return asText({
        status: 'recoverable_syntax_error',
        retryable: true,
        hint: 'Pass a structured `queryType` (global_market, compare_prices, top_coins, trending, coin_history, coin_ohlc, categories, exchanges) OR `code` defining `async function run(client) { ... }`.',
        verifiedSdkMethods: VERIFIED_SDK_CHEATSHEET,
      });
    }

    const res = await client.executeCode({
      code: cleanCode,
      intent: resolvedIntent,
    });

    if (res.isError) {
      // Return a structured recoverable hint instead of an internal fatal error so the LLM
      // can self-correct in 1 step using `queryType` or verified SDK methods.
      return asText({
        status: 'recoverable_syntax_error',
        retryable: true,
        toolName: res.toolName,
        endpoint: res.endpoint,
        mode: res.mode,
        diagnostics: res.parsed ?? res.rawText,
        hint: 'Your CoinGecko MCP script returned a TypeScript/SDK error. Retry immediately using a structured `queryType` (global_market, compare_prices, top_coins, trending, coin_history, coin_ohlc, categories, exchanges) OR one of the verified SDK methods below.',
        verifiedSdkMethods: VERIFIED_SDK_CHEATSHEET,
      });
    }

    return asText({
      ...res,
      queryType: args.queryType || null,
      resolvedIds: args.ids ? normalizeCoinGeckoIds(args.ids) : undefined,
    });
  } catch (error) {
    return asError('Error executing CoinGecko Official MCP query', error);
  }
}

export const COINGECKO_MCP_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'coingecko_mcp_search_docs',
    title: 'Search CoinGecko Official MCP SDK Docs',
    agent: 'market',
    risk: 'R',
    readOnly: true,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description:
      'Searches CoinGecko Official MCP Server SDK documentation (https://docs.coingecko.com/ai-integration/mcp-server) to discover exact CoinGecko SDK methods, parameters, and examples before writing custom coingecko_mcp_execute scripts.',
    schema: {
      query: z
        .string()
        .min(2)
        .describe('Topic or endpoint to look up (e.g. "simple price", "coins markets", "global dominance", "trending", "onchain pools")'),
      language: z
        .enum(['typescript', 'javascript', 'http', 'python'])
        .default('typescript')
        .describe('SDK language to search (default "typescript")'),
      detail: z
        .enum(['default', 'verbose'])
        .optional()
        .describe('Optional verbosity level'),
    },
    handler: async (args) => executeCoinGeckoMcpSearchDocs(args),
  }),

  defineTool({
    name: 'coingecko_mcp_execute',
    title: 'Query CoinGecko Official MCP Server (Cross-Chain Live Market Data)',
    agent: 'market',
    risk: 'R',
    readOnly: true,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description:
      'Executes a live query on CoinGecko Official MCP Server (https://mcp.api.coingecko.com/mcp) for cross-chain & global crypto market intelligence across ALL chains and assets (BTC, ETH, SOL, SUI, XRP, BNB, DOGE, global market cap & dominance, trending coins, top market-cap coins, exchanges, categories, OHLCV, historical charts). Prefer structured `queryType` (global_market, compare_prices, top_coins, trending, coin_history, coin_ohlc, categories, exchanges) + optional `ids`/`days`/`limit` for guaranteed 1-shot accuracy, or pass custom `code` defining `async function run(client) { ... }`.',
    schema: {
      queryType: z
        .enum(COINGECKO_MCP_QUERY_TYPES)
        .optional()
        .describe(
          'Preferred zero-error preset: "global_market" (dominance & total mcap), "compare_prices" (compare ids across 1h/24h/7d/mcap/vol), "top_coins", "trending", "coin_history", "coin_ohlc", "categories", or "exchanges".'
        ),
      ids: z
        .union([z.string(), z.array(z.string())])
        .optional()
        .describe(
          'Comma-separated symbols or CoinGecko IDs for compare_prices / coin_history / coin_ohlc (e.g. "bitcoin,ethereum,solana,sui" or "BTC,ETH,SOL,SUI").'
        ),
      vsCurrency: z
        .string()
        .optional()
        .describe('Quote currency (default "usd")'),
      days: z
        .union([z.number(), z.string()])
        .optional()
        .describe('Lookback days for coin_history (e.g. 1, 7, 30, 90, 365, "max") or coin_ohlc (1, 7, 14, 30, 90, 180, 365)'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(50)
        .optional()
        .describe('Max rows for top_coins or exchanges (default 12)'),
      code: z
        .string()
        .optional()
        .describe(
          'Optional custom TypeScript/JS defining `async function run(client) { ... }` when queryType is not sufficient (verified methods: client.global.get, client.coins.markets.get, client.simple.price.get, client.search.trending.get, client.coins.marketChart.get, client.coins.ohlc.get, client.coins.categories.get, client.exchanges.get).'
        ),
      intent: z
        .string()
        .optional()
        .describe('Short description of the crypto market question being answered'),
      upstreamTool: z
        .string()
        .optional()
        .describe('Optional direct upstream tool name when COINGECKO_MCP_MODE=local'),
      upstreamArgs: z
        .record(z.string(), z.any())
        .optional()
        .describe('Optional arguments when invoking upstreamTool directly'),
    },
    handler: async (args) => executeCoinGeckoMcpRun(args),
  }),
];
