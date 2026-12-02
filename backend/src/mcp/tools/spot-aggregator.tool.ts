import { z } from 'zod';
import { spotProtocolRouterSingleton } from '../../router/spot-router.service.js';
import {
  asStructuredError,
  asStructuredOk,
  withMcpIdempotency,
} from './envelope.js';
import { defineTool, type McpToolDefinition } from './types.js';

const SERVER = 'spot-perps' as const;

export const SPOT_AGGREGATOR_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'get_best_swap_quote',
    title: 'Get Best Spot Swap Quote Across Sui Aggregators',
    agent: 'deepbook',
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
      'Races live spot swap quotes across DeepBook V3 CLOB, Cetus Aggregator (Turbos/Magma/Ferra/FlowX), and Aftermath Router using Dynamic Coin<T> resolution and returns the best execution route.',
    schema: {
      fromAsset: z.string().min(1).describe('Source token symbol or Move Coin<T> type (e.g., SUI, USDC, DEEP, WAL)'),
      toAsset: z.string().min(1).describe('Destination token symbol or Move Coin<T> type'),
      amount: z.number().positive().describe('Human-readable amount of fromAsset to swap'),
      slippageBps: z.number().int().min(10).max(5000).default(100),
      preferredProtocol: z
        .enum(['deepbook_v3', 'cetus_aggregator', 'aftermath_router', 'flowx'])
        .optional(),
      poolKey: z.string().optional(),
    },
    handler: async (args) => {
      const startedAtMs = Date.now();
      try {
        const res = await spotProtocolRouterSingleton.getBestSwapQuote(args);
        return asStructuredOk({ server: SERVER, tool: 'get_best_swap_quote', startedAtMs }, res);
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'get_best_swap_quote', startedAtMs }, 'Error quoting best spot swap', err);
      }
    },
  }),

  defineTool({
    name: 'execute_spot_swap',
    title: 'Execute Best-Route Atomic Spot Swap',
    agent: 'deepbook',
    mcpServer: SERVER,
    risk: 'F',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      'Executes an atomic best-route spot swap from the user IIdentityV2 Bag vault via the Unified Spot Router (DeepBook V3 / Cetus Aggregator / Aftermath / FlowX), depositing output proceeds right back into IIdentityV2.',
    schema: {
      fromAsset: z.string().min(1),
      toAsset: z.string().min(1),
      amount: z.number().positive(),
      slippageBps: z.number().int().min(10).max(5000).default(100),
      preferredProtocol: z
        .enum(['deepbook_v3', 'cetus_aggregator', 'aftermath_router', 'flowx'])
        .optional(),
      poolKey: z.string().optional(),
      payWithDeep: z.boolean().optional(),
      idempotencyKey: z.string().optional(),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const { payload, replayed } = await withMcpIdempotency({
          user,
          toolName: 'execute_spot_swap',
          idempotencyKey: args.idempotencyKey,
          execute: () => spotProtocolRouterSingleton.executeSpotSwap(args),
        });
        return asStructuredOk(
          { server: SERVER, tool: 'execute_spot_swap', startedAtMs, idempotentReplay: replayed },
          payload
        );
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'execute_spot_swap', startedAtMs }, 'Error executing spot swap', err);
      }
    },
  }),

  defineTool({
    name: 'place_limit_order',
    title: 'Place DeepBook V3 CLOB Limit Order',
    agent: 'deepbook',
    mcpServer: SERVER,
    risk: 'F',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      'Places an on-chain limit order directly on the DeepBook V3 CLOB using collateral withdrawn from the user IIdentityV2 vault via BN254 Groth16 ZK proof.',
    schema: {
      poolKey: z.string().optional(),
      baseAsset: z.string().optional(),
      quoteAsset: z.string().optional(),
      side: z.enum(['BUY', 'SELL']),
      price: z.number().positive(),
      quantity: z.number().positive(),
      orderType: z
        .enum(['NO_RESTRICTION', 'IMMEDIATE_OR_CANCEL', 'FILL_OR_KILL', 'POST_ONLY'])
        .default('NO_RESTRICTION'),
      expirationMs: z.number().int().positive().optional(),
      payWithDeep: z.boolean().optional(),
      idempotencyKey: z.string().optional(),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const { payload, replayed } = await withMcpIdempotency({
          user,
          toolName: 'place_limit_order',
          idempotencyKey: args.idempotencyKey,
          execute: async () => (await spotProtocolRouterSingleton.placeLimitOrder(args)) as Record<string, any>,
        });
        return asStructuredOk(
          { server: SERVER, tool: 'place_limit_order', startedAtMs, idempotentReplay: replayed },
          payload
        );
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'place_limit_order', startedAtMs }, 'Error placing limit order', err);
      }
    },
  }),
];
