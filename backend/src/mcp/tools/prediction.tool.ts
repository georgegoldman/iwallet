import { z } from 'zod';
import { predictionMarketServiceSingleton } from '../../prediction/prediction.service.js';
import { predictionIntelServiceSingleton } from '../../prediction/prediction-intel.service.js';
import {
  listPolymarketBetsForPrincipal,
  preparePolymarketBet,
} from '../../prediction/polymarket-bet.service.js';
import { getAuthPrincipalKey } from '../../auth/user-context.js';
import { getPolymarketPlatformFeeBps, getPolymarketPlatformFeePct } from '../../utils/constants.js';
import {
  asStructuredError,
  asStructuredOk,
  withMcpIdempotency,
} from './envelope.js';
import { asText, defineTool, type McpToolDefinition } from './types.js';

const SERVER = 'prediction' as const;

export const PREDICTION_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'list_prediction_markets',
    title: 'Scan & Grade On-Chain Prediction Markets (Polymarket + Sui)',
    agent: 'prediction',
    mcpServer: SERVER,
    risk: 'R',
    readOnly: true,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description:
      'Pulls live active on-chain prediction markets across Polymarket and Sui Move native markets, quantitatively graded (S/A/B/C/D) on liquidity depth, 24h smart-money momentum, asymmetric payout, catalyst urgency, spread efficiency, risk level, and Half-Kelly stake sizing. Always call this when the user asks about bets, prediction markets, odds, Polymarket, or on-chain wagers.',
    schema: {
      category: z
        .string()
        .optional()
        .describe('Optional category filter (e.g., "crypto", "finance", "politics", "sports", "tech", "culture")'),
      search: z.string().optional().describe('Optional keyword search across millions of on-chain markets (e.g., "bitcoin", "fed", "elon", "nba", "sui")'),
      venue: z.enum(['all', 'polymarket', 'sui', 'solana']).default('all').describe('Optional venue filter'),
      sortBy: z
        .enum(['grade', 'volume24h', 'volume', 'liquidity', 'ending_soon', 'momentum'])
        .default('grade')
        .describe('Sort order (default "grade" ranks best risk-adjusted opportunities first)'),
      includeResolved: z.boolean().default(false).describe('Include resolved Sui native markets'),
      limit: z.number().int().min(1).max(20).default(8),
    },
    handler: async (args) => {
      const startedAtMs = Date.now();
      try {
        const intel = await predictionIntelServiceSingleton.listGradedPredictionMarkets({
          category: args.category,
          search: args.search,
          venue: args.venue === 'all' ? 'polymarket' : args.venue,
          sortBy: args.sortBy,
          limit: args.limit,
        });
        const suiNative = args.includeResolved
          ? await predictionMarketServiceSingleton.listMarkets(args).catch(() => null)
          : null;
        const feeBps = getPolymarketPlatformFeeBps();
        const feePct = getPolymarketPlatformFeePct();
        return asStructuredOk(
          { server: SERVER, tool: 'list_prediction_markets', startedAtMs },
          {
            ...intel,
            polymarketFeeBps: feeBps,
            polymarketFeePct: feePct,
            predictionBoard: {
              kind: 'prediction_market_board',
              title: args.search
                ? `Polymarket Bets · "${args.search}"`
                : args.category && args.category !== 'all'
                  ? `Top ${args.category} Polymarket Bets`
                  : 'Polymarket Betting Markets',
              subtitle: `Scanned ${intel.totalScanned} active Polymarket markets · Pay directly from your iWallet vault (${feePct}% platform fee)`,
              search: intel.search,
              category: intel.category,
              sortBy: intel.sortBy,
              topCategories: intel.topCategories,
              markets: intel.markets,
              polymarketFeeBps: feeBps,
              polymarketFeePct: feePct,
              asOf: intel.asOf,
            },
            ...(suiNative ? { suiNative } : {}),
          }
        );
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'list_prediction_markets', startedAtMs }, 'Error listing prediction markets', err);
      }
    },
  }),

  defineTool({
    name: 'analyze_prediction_market',
    title: 'Deep Risk, Chances & Kelly Analysis for an On-Chain Bet',
    agent: 'prediction',
    mcpServer: SERVER,
    risk: 'R',
    readOnly: true,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description:
      'Runs deep quantitative risk, implied chances, payout multiplier, Half-Kelly stake sizing, 6-factor trader grade, breaking-news correlation, and multi-chain execution guidance for a specific on-chain prediction market.',
    schema: {
      marketRef: z.string().min(1).describe('Market question, topic, slug, or ID to analyze'),
    },
    handler: async ({ marketRef }) => {
      const startedAtMs = Date.now();
      try {
        const analyzed = await predictionIntelServiceSingleton.analyzePredictionMarket(marketRef);
        if (!analyzed) {
          return asStructuredOk(
            { server: SERVER, tool: 'analyze_prediction_market', startedAtMs },
            {
              found: false,
              marketRef,
              market: null,
              message: `No active Polymarket or Sui prediction market currently matches "${marketRef}".`,
              guidance:
                'This appears to be a breaking news headline or general market event rather than a listed prediction bet. Use monitor_sui_market, predict_market_outlook, sui_why_moved, or get_agent_wallet_assets to analyze how it impacts the market and the user’s trades.',
            }
          );
        }
        const feeBps = getPolymarketPlatformFeeBps();
        const feePct = getPolymarketPlatformFeePct();
        return asStructuredOk(
          { server: SERVER, tool: 'analyze_prediction_market', startedAtMs },
          {
            ...analyzed,
            polymarketFeeBps: feeBps,
            polymarketFeePct: feePct,
            predictionBoard: {
              kind: 'prediction_market_board',
              title: `Bet Intelligence · Grade ${analyzed.market.grading.grade}`,
              subtitle: analyzed.market.grading.aiAnalysis.headlineVerdict,
              search: marketRef,
              category: analyzed.market.category,
              sortBy: 'grade',
              topCategories: [analyzed.market.category],
              markets: [analyzed.market],
              featuredMarketId: analyzed.market.id,
              initialOddsHistory: analyzed.oddsHistory,
              relatedNewsHeadlines: analyzed.relatedNewsHeadlines,
              polymarketFeeBps: feeBps,
              polymarketFeePct: feePct,
              asOf: new Date().toISOString(),
            },
            oddsChart: analyzed.oddsChart,
          }
        );
      } catch (err) {
        return asStructuredError(
          { server: SERVER, tool: 'analyze_prediction_market', startedAtMs },
          'Error analyzing prediction market',
          err
        );
      }
    },
  }),

  defineTool({
    name: 'get_market_odds',
    title: 'Get Prediction Market Odds & Share Preview',
    agent: 'prediction',
    mcpServer: SERVER,
    risk: 'R',
    readOnly: true,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      'Inspects live implied probabilities, decimal odds, pool liquidity depth, and estimated shares for a sample stake on a specific Sui prediction market.',
    schema: {
      marketRef: z.string().min(1).describe('Market 0x object ID or question search string'),
      sampleStakeSui: z.number().positive().default(1).describe('Sample stake in SUI to simulate shares out'),
    },
    handler: async ({ marketRef, sampleStakeSui }) => {
      const startedAtMs = Date.now();
      try {
        const res = await predictionMarketServiceSingleton.getMarketOdds(marketRef, sampleStakeSui);
        return asStructuredOk({ server: SERVER, tool: 'get_market_odds', startedAtMs }, res);
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'get_market_odds', startedAtMs }, 'Error loading market odds', err);
      }
    },
  }),

  defineTool({
    name: 'get_my_prediction_positions',
    title: 'Inspect My Prediction Market Positions',
    agent: 'prediction',
    mcpServer: SERVER,
    risk: 'R',
    readOnly: true,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      'Lists the authenticated user active (or redeemed) prediction market outcome share positions held in their IIdentityV2 vault.',
    schema: {
      includeRedeemed: z.boolean().default(false),
    },
    handler: async ({ includeRedeemed }, user) => {
      const startedAtMs = Date.now();
      try {
        const res = await predictionMarketServiceSingleton.getMyPositions(user, includeRedeemed);
        const polymarketBets = listPolymarketBetsForPrincipal(getAuthPrincipalKey(user), 20);
        return asStructuredOk(
          { server: SERVER, tool: 'get_my_prediction_positions', startedAtMs },
          { ...res, polymarketBets }
        );
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'get_my_prediction_positions', startedAtMs }, 'Error loading prediction positions', err);
      }
    },
  }),

  defineTool({
    name: 'place_polymarket_bet',
    title: 'Place Polymarket Bet Directly from iWallet Vault',
    agent: 'prediction',
    mcpServer: SERVER,
    risk: 'F',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      'Routes a live Polymarket prediction bet (YES, NO, or named contender) directly from the user’s iWallet Sui or Stellar vault via NEAR Intents Polygon USDC settlement, transparently calculating and collecting iWallet’s platform fee cut on-chain and preparing a 1-tap bet payment checkout on screen.',
    schema: {
      marketRef: z
        .string()
        .min(1)
        .describe('Polymarket market ID, slug, or question (e.g. "Heat vs. Thunder" or slug)'),
      outcome: z
        .string()
        .default('YES')
        .describe('Chosen side or outcome contender: "YES", "NO", or multi-outcome label'),
      amountUsd: z
        .number()
        .min(1)
        .max(100_000)
        .describe('Total gross stake in USD paid from the user’s iWallet vault (includes iWallet fee cut)'),
      fundingChain: z
        .enum(['auto', 'sui', 'stellar'])
        .default('auto')
        .describe('Vault rail to pay from ("auto" picks the best funded vault automatically)'),
      fundingAsset: z
        .string()
        .optional()
        .describe('Optional preferred funding token (e.g. "USDC", "SUI", "XLM", "LOFI")'),
      polygonAddress: z
        .string()
        .optional()
        .describe('Optional 0x... Polygon address override for Polymarket settlement'),
      slippageBps: z.number().int().min(50).max(300).default(100).optional(),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const prepared = await preparePolymarketBet({
          user,
          marketRef: args.marketRef,
          outcome: args.outcome,
          amountUsd: args.amountUsd,
          fundingChain: args.fundingChain,
          fundingAsset: args.fundingAsset,
          polygonAddress: args.polygonAddress,
          slippageBps: args.slippageBps,
        });
        return asText(prepared);
      } catch (err) {
        return asStructuredError(
          { server: SERVER, tool: 'place_polymarket_bet', startedAtMs },
          'Error preparing Polymarket bet',
          err
        );
      }
    },
  }),

  defineTool({
    name: 'create_prediction_market',
    title: 'Create On-Chain Prediction Market',
    agent: 'prediction',
    mcpServer: SERVER,
    risk: 'C',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      'Creates a new on-chain Sui Move 2024 PredictionMarket (2–8 outcomes, configurable fee bps and close deadline).',
    schema: {
      question: z.string().min(5).describe('Clear yes/no or multi-outcome market question'),
      category: z.string().default('crypto').describe('Market category (crypto, macro, sports, politics, tech)'),
      outcomes: z.array(z.string()).min(2).max(8).default(['YES', 'NO']).describe('Outcome labels'),
      feeBps: z.number().int().min(0).max(500).default(100).describe('Protocol fee in bps (0-500, default 100 = 1%)'),
      closeTimeMs: z.number().int().positive().optional().describe('Market close timestamp in epoch ms'),
      idempotencyKey: z.string().optional(),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const { payload, replayed } = await withMcpIdempotency({
          user,
          toolName: 'create_prediction_market',
          idempotencyKey: args.idempotencyKey,
          execute: () => predictionMarketServiceSingleton.createMarket(user, args),
        });
        return asStructuredOk(
          { server: SERVER, tool: 'create_prediction_market', startedAtMs, idempotentReplay: replayed },
          payload
        );
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'create_prediction_market', startedAtMs }, 'Error creating prediction market', err);
      }
    },
  }),

  defineTool({
    name: 'buy_outcome_shares',
    title: 'Buy Prediction Market Outcome Shares (ZK Atomic)',
    agent: 'prediction',
    mcpServer: SERVER,
    risk: 'F',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      'Atomically withdraws SUI collateral from the user IIdentityV2 vault via BN254 Groth16 ZK proof, buys outcome shares on a Sui prediction market with slippage protection, and stores the OutcomePosition receipt.',
    schema: {
      marketRef: z.string().min(1).describe('Market 0x ID or question substring'),
      outcome: z.union([z.string(), z.number().int().min(0)]).describe('Outcome label (e.g., "YES", "NO") or 0-based index'),
      amountSui: z.number().positive().describe('Stake collateral in SUI'),
      slippageBps: z.number().int().min(10).max(2000).default(200).describe('Max share slippage tolerance in bps (default 200 = 2%)'),
      idempotencyKey: z.string().optional(),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const { payload, replayed } = await withMcpIdempotency({
          user,
          toolName: 'buy_outcome_shares',
          idempotencyKey: args.idempotencyKey,
          execute: () => predictionMarketServiceSingleton.prepareOrExecuteBuyShares(user, args),
        });
        return asStructuredOk(
          { server: SERVER, tool: 'buy_outcome_shares', startedAtMs, idempotentReplay: replayed },
          payload
        );
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'buy_outcome_shares', startedAtMs }, 'Error buying prediction shares', err);
      }
    },
  }),

  defineTool({
    name: 'redeem_winnings',
    title: 'Redeem Winning Prediction Market Shares',
    agent: 'prediction',
    mcpServer: SERVER,
    risk: 'C',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description:
      'Burns a winning OutcomePosition on a resolved Sui prediction market and deposits the SUI payout directly back into the user IIdentityV2 Bag vault.',
    schema: {
      positionId: z.string().min(1).describe('0x object ID of the winning OutcomePosition to redeem'),
    },
    handler: async ({ positionId }, user) => {
      const startedAtMs = Date.now();
      try {
        const res = await predictionMarketServiceSingleton.redeemWinnings(user, positionId);
        return asStructuredOk({ server: SERVER, tool: 'redeem_winnings', startedAtMs }, res);
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'redeem_winnings', startedAtMs }, 'Error redeeming prediction winnings', err);
      }
    },
  }),
];
