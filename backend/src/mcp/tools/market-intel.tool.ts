import { z } from 'zod';
import {
  analyzeSuiMarket,
  inspectSuiTrades,
  monitorSuiMarket,
  type AnalysisTimeframe,
  type MarketFetchFn,
  type SuiMarketMonitorCategory,
} from '../../market/sui-market-intel.js';
import {
  analyzeSuiNft,
  inspectSuiNftTrades,
  monitorSuiNfts,
  type SuiNftIntelDeps,
} from '../../market/sui-nft-intel.js';
import type { AuthUser } from '../../auth/user-context.js';
import { defineTool, asText, asError, type McpToolDefinition } from './types.js';

export interface MarketIntelToolDeps {
  fetchFn?: MarketFetchFn;
  nftDeps?: SuiNftIntelDeps;
}

export async function executeMonitorSuiMarket(
  args: {
    category?: SuiMarketMonitorCategory;
    limit?: number;
    currency?: string;
    fresh?: boolean;
  },
  deps?: MarketIntelToolDeps
) {
  try {
    const res = await monitorSuiMarket({
      category: args.category,
      limit: args.limit,
      currency: args.currency,
      fresh: args.fresh,
      fetchFn: deps?.fetchFn,
    });
    return asText(res);
  } catch (error) {
    return asError('Error monitoring Sui market', error);
  }
}

export async function executeAnalyzeSuiMarket(
  args: {
    asset?: string;
    timeframe?: AnalysisTimeframe;
    tradeSizeUsd?: number;
    fresh?: boolean;
  },
  deps?: MarketIntelToolDeps
) {
  try {
    const res = await analyzeSuiMarket({
      asset: args.asset,
      timeframe: args.timeframe,
      tradeSizeUsd: args.tradeSizeUsd,
      fresh: args.fresh,
      fetchFn: deps?.fetchFn,
    });
    return asText(res);
  } catch (error) {
    return asError('Error analyzing Sui market asset', error);
  }
}

export async function executeInspectSuiTrades(
  args: {
    asset?: string;
    side?: 'ALL' | 'BUY' | 'SELL';
    minUsdValue?: number;
    traderAddress?: string;
    limit?: number;
    source?: 'auto' | 'dex' | 'bonding_curve';
  },
  deps?: MarketIntelToolDeps
) {
  try {
    const res = await inspectSuiTrades({
      asset: args.asset,
      side: args.side,
      minUsdValue: args.minUsdValue,
      traderAddress: args.traderAddress,
      limit: args.limit,
      source: args.source,
      fetchFn: deps?.fetchFn,
    });
    return asText(res);
  } catch (error) {
    return asError('Error inspecting Sui trades', error);
  }
}

export async function executeMonitorSuiNfts(
  args: {
    sortBy?: 'volume' | 'floor_asc' | 'floor_desc' | 'activity';
    paidOnly?: boolean;
    limit?: number;
  },
  deps?: MarketIntelToolDeps
) {
  try {
    const res = await monitorSuiNfts({
      sortBy: args.sortBy,
      paidOnly: args.paidOnly,
      limit: args.limit,
      deps: deps?.nftDeps,
    });
    return asText(res);
  } catch (error) {
    return asError('Error monitoring Sui NFT market', error);
  }
}

export async function executeAnalyzeSuiNft(
  args: {
    target?: string;
    walletAddress?: string;
    inspectCallerVaultNfts?: boolean;
  },
  user: AuthUser,
  deps?: MarketIntelToolDeps
) {
  try {
    const effectiveWallet =
      args.walletAddress?.trim() ||
      (args.inspectCallerVaultNfts ? user.agentId || user.address : undefined);
    const res = await analyzeSuiNft({
      target: args.target,
      walletAddress: effectiveWallet,
      deps: deps?.nftDeps,
    });
    return asText(res);
  } catch (error) {
    return asError('Error analyzing Sui NFT', error);
  }
}

export async function executeInspectSuiNftTrades(
  args: {
    collection?: string;
    eventKind?: 'ALL' | 'SALE' | 'LIST' | 'DELIST';
    paidOnly?: boolean;
    minSuiPrice?: number;
    limit?: number;
  },
  deps?: MarketIntelToolDeps
) {
  try {
    const res = await inspectSuiNftTrades({
      collection: args.collection,
      eventKind: args.eventKind,
      paidOnly: args.paidOnly,
      minSuiPrice: args.minSuiPrice,
      limit: args.limit,
      deps: deps?.nftDeps,
    });
    return asText(res);
  } catch (error) {
    return asError('Error inspecting Sui NFT trades and listings', error);
  }
}

export const MARKET_INTEL_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'monitor_sui_market',
    description:
      'Monitors the live Sui ecosystem market: SUI oracle spot quote, Sui Chain DeFi TVL & top Sui DeFi protocols (Suilend, NAVI, Cetus, Scallop, Bluefin, DeepBook), trending Sui DEX pools, top gainers/losers/volume, ecosystem buy/sell breadth sentiment, and active iWallet BondingCurveTunnel tokens.',
    schema: {
      category: z
        .enum([
          'overview',
          'trending',
          'top_volume',
          'gainers',
          'losers',
          'new_pools',
          'defi_tvl',
          'bonding_curves',
        ])
        .default('overview')
        .describe(
          'Market view filter: "overview", "trending", "top_volume", "gainers", "losers", "new_pools", "defi_tvl", or "bonding_curves"'
        ),
      limit: z
        .number()
        .int()
        .min(3)
        .max(25)
        .default(10)
        .describe('Number of Sui DEX pools to return (default 10)'),
      currency: z
        .string()
        .default('USD')
        .describe('Quote currency for SUI spot summary (e.g. "USD", "NGN", "EUR")'),
      fresh: z
        .boolean()
        .default(false)
        .describe('Bypass 20-second market cache for a fresh upstream pull'),
    },
    handler: async (args) => executeMonitorSuiMarket(args),
  }),

  defineTool({
    name: 'analyze_sui_market',
    description:
      'Runs quantitative technical and liquidity analysis on any Sui token, DEX pair, or iWallet BondingCurveTunnel (e.g. "SUI", "CETUS", "DEEP", "WAL", "NAVX", "SCA", "SEND", "BLUE", Move coinType, or 0x pool ID). Computes EMA(9/21), SMA(50), Wilder RSI(14), MACD(12,26,9), Bollinger Bands(20,2), ATR(14) stop-loss levels, VWAP, Pivot Support/Resistance (S1/S2/R1/R2), buy/sell order-flow pressure, slippage impact, and a -100..+100 confluence scorecard.',
    schema: {
      asset: z
        .string()
        .default('SUI')
        .describe(
          'Sui token ticker (e.g. "SUI", "CETUS", "DEEP", "WAL", "SCA", "SEND"), Move coinType ("0x...::mod::SYM"), or 0x DEX pool address'
        ),
      timeframe: z
        .enum(['5m', '15m', '1h', '4h', '1d'])
        .default('1h')
        .describe('OHLCV candlestick timeframe: "5m", "15m", "1h", "4h", or "1d"'),
      tradeSizeUsd: z
        .number()
        .positive()
        .optional()
        .describe('Optional USD swap size to estimate pool price impact / slippage % (default 1000)'),
      fresh: z.boolean().default(false).describe('Force fresh oracle fetch'),
    },
    handler: async (args) => executeAnalyzeSuiMarket(args),
  }),

  defineTool({
    name: 'inspect_sui_trades',
    description:
      'Inspects real-time executed on-chain swaps and whale order flow on Sui DEX pools (Cetus, Turbos, DeepBook, Bluefin, Aftermath) or iWallet BondingCurveTunnels. Returns BUY/SELL counts, Cumulative Volume Delta (netFlowUsd), ACCUMULATION/DISTRIBUTION tape bias, whale trades, top active trader wallets, and Suiscan transaction links.',
    schema: {
      asset: z
        .string()
        .default('SUI')
        .describe('Sui token symbol (e.g. "SUI", "CETUS", "DEEP", "WAL"), Move coinType, or 0x pool ID'),
      side: z
        .enum(['ALL', 'BUY', 'SELL'])
        .default('ALL')
        .describe('Filter by trade direction: "ALL", "BUY", or "SELL"'),
      minUsdValue: z
        .number()
        .nonnegative()
        .optional()
        .describe('Optional minimum USD trade size (e.g. 1000 to filter for whale trades)'),
      traderAddress: z
        .string()
        .optional()
        .describe('Optional 0x... Sui wallet address to filter trades by a specific maker'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(50)
        .default(15)
        .describe('Maximum number of executed trade rows to return (default 15)'),
      source: z
        .enum(['auto', 'dex', 'bonding_curve'])
        .default('auto')
        .describe('Trade venue source: "auto", "dex", or "bonding_curve"'),
    },
    handler: async (args) => executeInspectSuiTrades(args),
  }),

  defineTool({
    name: 'monitor_sui_nfts',
    description:
      'Monitors the Sui NFT market across Sui Kiosk on-chain activity and TradePort (when configured): active Sui NFT collections (SuiFrens, Prime Machin, Rootlets, Fuddies, DeLorean, DoubleUp, SuiNS, etc.), observed lowest floor asks in SUI & USD, recent sale prices, sales/listing velocity, and multi-item Kiosk floor sweeps.',
    schema: {
      sortBy: z
        .enum(['volume', 'floor_asc', 'floor_desc', 'activity'])
        .default('volume')
        .describe('Sort collections by "volume", "floor_asc", "floor_desc", or "activity"'),
      paidOnly: z
        .boolean()
        .default(false)
        .describe('Set true to exclude 0-SUI free mints / transfers from collection counts'),
      limit: z
        .number()
        .int()
        .min(3)
        .max(25)
        .default(10)
        .describe('Number of Sui NFT collections to return (default 10)'),
    },
    handler: async (args) => executeMonitorSuiNfts(args),
  }),

  defineTool({
    name: 'analyze_sui_nft',
    description:
      'Analyzes a Sui NFT collection (by name/slug like "suifrens", "prime-machin", "rootlets", "fuddies", "suins", or Move type "0x...::mod::Name"), a single NFT 0x... object ID (reading on-chain Display metadata, image, creator, and struct traits), OR the NFTs owned by a Sui wallet / @username.',
    schema: {
      target: z
        .string()
        .optional()
        .describe(
          'NFT collection name/slug (e.g. "SuiFrens", "Prime Machin", "Rootlets"), Move struct type ("0x...::mod::Name"), or single NFT 0x... object ID'
        ),
      walletAddress: z
        .string()
        .optional()
        .describe('Optional 0x... Sui address or @username to inspect owned Sui NFTs'),
      inspectCallerVaultNfts: z
        .boolean()
        .default(false)
        .describe('Set true when the user asks what NFTs they hold in their own iWallet'),
    },
    handler: async (args, user) => executeAnalyzeSuiNft(args, user),
  }),

  defineTool({
    name: 'inspect_sui_nft_trades',
    description:
      'Inspects live on-chain Sui NFT sales (`ItemPurchased`), listings (`ItemListed`), delistings (`ItemDelisted`), and multi-NFT floor sweeps across Sui Kiosks, enriched with on-chain Display names, SUI/USD prices, and Suiscan links.',
    schema: {
      collection: z
        .string()
        .optional()
        .describe('Optional collection slug/name (e.g. "suifrens") or Move NFT struct type'),
      eventKind: z
        .enum(['ALL', 'SALE', 'LIST', 'DELIST'])
        .default('ALL')
        .describe('Filter by NFT market event: "ALL", "SALE", "LIST", or "DELIST"'),
      paidOnly: z
        .boolean()
        .default(true)
        .describe('Default true so paid SUI NFT trades & asks surface without 0-price game transfers'),
      minSuiPrice: z
        .number()
        .nonnegative()
        .optional()
        .describe('Optional minimum SUI price filter for high-value / whale NFT sales or listings'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(40)
        .default(15)
        .describe('Maximum number of NFT trade/listing rows to return (default 15)'),
    },
    handler: async (args) => executeInspectSuiNftTrades(args),
  }),
];
