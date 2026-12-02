import { z } from 'zod';
import { predictionMarketServiceSingleton } from '../../prediction/prediction.service.js';
import {
  asStructuredError,
  asStructuredOk,
  withMcpIdempotency,
} from './envelope.js';
import { defineTool, type McpToolDefinition } from './types.js';

const SERVER = 'prediction' as const;

export const PREDICTION_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'list_prediction_markets',
    title: 'List On-Chain Sui Prediction Markets',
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
      'Lists open (or resolved) on-chain Sui prediction markets with implied outcome probabilities, decimal odds, total pool depth, volume, and close timestamps.',
    schema: {
      category: z.string().optional().describe('Optional category filter (e.g., "crypto", "macro", "sports", "politics")'),
      search: z.string().optional().describe('Optional keyword search across market questions'),
      includeResolved: z.boolean().default(false).describe('Include resolved markets'),
      limit: z.number().int().min(1).max(50).default(20),
    },
    handler: async (args) => {
      const startedAtMs = Date.now();
      try {
        const res = await predictionMarketServiceSingleton.listMarkets(args);
        return asStructuredOk({ server: SERVER, tool: 'list_prediction_markets', startedAtMs }, res);
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'list_prediction_markets', startedAtMs }, 'Error listing prediction markets', err);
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
        return asStructuredOk({ server: SERVER, tool: 'get_my_prediction_positions', startedAtMs }, res);
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'get_my_prediction_positions', startedAtMs }, 'Error loading prediction positions', err);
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
