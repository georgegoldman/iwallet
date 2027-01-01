import { z } from 'zod';
import {
  sanitizeSpotRouteForJson,
  spotProtocolRouterSingleton,
} from '../../router/spot-router.service.js';
import {
  asStructuredError,
  asStructuredOk,
  withMcpIdempotency,
} from './envelope.js';
import { defineTool, type McpToolDefinition } from './types.js';

const SERVER = 'spot-perps' as const;

const SPOT_PROTOCOL_ENUM = [
  'cetus_aggregator',
  'aftermath_router',
  'sevenk_aggregator',
  'bluefin_spot',
  'deepbook_v3',
  'blended',
  'flowx',
] as const;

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
      'Races live spot swap quotes across Cetus Aggregator, Aftermath Router, 7K Meta-Aggregator, Bluefin Spot CLMM, and DeepBook V3 — plus automatic cross-venue blended split evaluation — for everyday market swaps, long-tail Sui tokens (tickers or full 0x...::module::COIN Move types), and best blended spot execution.',
    schema: {
      fromAsset: z
        .string()
        .min(1)
        .describe('Source token symbol (e.g., SUI, USDC, BLUE, DEEP, WAL, afSUI, NAVX, LOFI) or Move Coin<T> type'),
      toAsset: z
        .string()
        .min(1)
        .describe('Destination token symbol (including long-tail Sui tokens) or Move Coin<T> type'),
      amount: z.number().positive().describe('Human-readable amount of fromAsset to swap'),
      slippageBps: z.number().int().min(10).max(5000).default(100),
      preferredProtocol: z
        .enum(SPOT_PROTOCOL_ENUM)
        .optional()
        .describe(
          'Optional venue override: cetus_aggregator, aftermath_router, sevenk_aggregator, bluefin_spot, deepbook_v3, blended, or flowx'
        ),
      allowBlendedSplit: z
        .boolean()
        .optional()
        .describe('Evaluate cross-venue blended split execution across top venues when it improves net output (default true)'),
      poolKey: z.string().optional(),
    },
    handler: async (args) => {
      const startedAtMs = Date.now();
      try {
        const res = await spotProtocolRouterSingleton.getBestSwapQuote(args);
        const cleanPayload = {
          ...res,
          bestRoute: sanitizeSpotRouteForJson(res.bestRoute),
          bestExecutableRoute: res.bestExecutableRoute
            ? sanitizeSpotRouteForJson(res.bestExecutableRoute)
            : null,
          allRoutes: res.allRoutes.map(sanitizeSpotRouteForJson),
        };
        return asStructuredOk({ server: SERVER, tool: 'get_best_swap_quote', startedAtMs }, cleanPayload);
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'get_best_swap_quote', startedAtMs }, 'Error quoting best spot swap', err);
      }
    },
  }),

  defineTool({
    name: 'execute_spot_swap',
    title: 'Execute Best-Route or Blended Atomic Spot Swap',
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
      'Executes an atomic best-route or cross-venue blended split spot swap from the user IIdentityV2 Bag vault via Cetus Aggregator, Aftermath Router, 7K Meta-Aggregator, Bluefin Spot CLMM, and DeepBook V3 in ONE Sui PTB, settling output coins right back into IIdentityV2. Use this for everyday market swaps, long-tail tokens, and best blended spot execution.',
    schema: {
      fromAsset: z.string().min(1).describe('Source token symbol or Move Coin<T> type'),
      toAsset: z.string().min(1).describe('Destination token symbol (including long-tail Sui tokens) or Move Coin<T> type'),
      amount: z
        .union([z.number().positive(), z.enum(['ALL', 'MAX', 'all', 'max'])])
        .optional()
        .describe('Human-readable input amount, or "ALL"/"MAX" to swap 100% of the held balance'),
      swapAll: z
        .boolean()
        .optional()
        .describe('Set true to swap 100% of the exact live vault balance of fromAsset (zero rounding error)'),
      slippageBps: z.number().int().min(10).max(5000).default(100),
      preferredProtocol: z
        .enum(SPOT_PROTOCOL_ENUM)
        .optional()
        .describe(
          'Optional venue override: cetus_aggregator, aftermath_router, sevenk_aggregator, bluefin_spot, deepbook_v3, blended, or flowx'
        ),
      allowBlendedSplit: z
        .boolean()
        .optional()
        .describe('Allow automatic cross-venue blended split execution in ONE atomic PTB when it improves output (default true)'),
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

  // ---------------------------------------------------------------------------
  // Dedicated Specialist Agent Tools: Cetus, Aftermath, 7K, and Bluefin
  // (Each venue has its own registered AgentId; invoked directly when the user
  // exclusively asks for that route, or raced in parallel by WalletRoutePlanner.)
  // ---------------------------------------------------------------------------

  defineTool({
    name: 'quote_cetus_swap',
    title: 'Quote Spot Swap on Cetus Aggregator Agent',
    agent: 'cetus',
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
      'Cetus Swap Agent: fetches a live spot swap quote exclusively from Cetus Aggregator V3 (Cetus CLMM/DLMM + Cetus-aggregated Sui liquidity) for everyday swaps or long-tail tokens.',
    schema: {
      fromAsset: z.string().min(1).describe('Source token symbol or Move Coin<T> type'),
      toAsset: z.string().min(1).describe('Destination token symbol or Move Coin<T> type'),
      amount: z.number().positive().describe('Human-readable input amount'),
      slippageBps: z.number().int().min(10).max(5000).default(100),
    },
    handler: async (args) => {
      const startedAtMs = Date.now();
      try {
        const res = await spotProtocolRouterSingleton.getBestSwapQuote({
          fromAsset: args.fromAsset,
          toAsset: args.toAsset,
          amount: args.amount,
          slippageBps: args.slippageBps,
          preferredProtocol: 'cetus_aggregator',
          allowBlendedSplit: false,
        });
        return asStructuredOk(
          { server: SERVER, tool: 'quote_cetus_swap', startedAtMs },
          {
            ...res,
            bestRoute: sanitizeSpotRouteForJson(res.bestRoute),
            bestExecutableRoute: res.bestExecutableRoute
              ? sanitizeSpotRouteForJson(res.bestExecutableRoute)
              : null,
            allRoutes: res.allRoutes.map(sanitizeSpotRouteForJson),
          }
        );
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'quote_cetus_swap', startedAtMs }, 'Error quoting Cetus swap', err);
      }
    },
  }),

  defineTool({
    name: 'swap_on_cetus',
    title: 'Execute Spot Swap on Cetus Aggregator Agent',
    agent: 'cetus',
    mcpServer: SERVER,
    risk: 'F',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      'Cetus Swap Agent: executes an atomic ZK-verified spot swap exclusively via Cetus Aggregator V3 from IIdentityV2 and deposits output coins back into IIdentityV2. Use ONLY when the user explicitly requests Cetus or after best-route racing picks Cetus.',
    schema: {
      fromAsset: z.string().min(1),
      toAsset: z.string().min(1),
      amount: z.union([z.number().positive(), z.enum(['ALL', 'MAX', 'all', 'max'])]).optional(),
      swapAll: z.boolean().optional(),
      slippageBps: z.number().int().min(10).max(5000).default(100),
      idempotencyKey: z.string().optional(),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const { payload, replayed } = await withMcpIdempotency({
          user,
          toolName: 'swap_on_cetus',
          idempotencyKey: args.idempotencyKey,
          execute: () =>
            spotProtocolRouterSingleton.executeSpotSwap({
              fromAsset: args.fromAsset,
              toAsset: args.toAsset,
              amount: args.amount,
              swapAll: args.swapAll,
              slippageBps: args.slippageBps,
              preferredProtocol: 'cetus_aggregator',
              allowBlendedSplit: false,
            }),
        });
        return asStructuredOk(
          { server: SERVER, tool: 'swap_on_cetus', startedAtMs, idempotentReplay: replayed },
          payload
        );
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'swap_on_cetus', startedAtMs }, 'Error executing Cetus swap', err);
      }
    },
  }),

  defineTool({
    name: 'quote_aftermath_swap',
    title: 'Quote Spot Swap on Aftermath Router Agent',
    agent: 'aftermath',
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
      'Aftermath Swap Agent: fetches a live spot swap quote exclusively from Aftermath Smart Router (Aftermath AMM + multi-hop Sui DEX routing) for everyday swaps or long-tail tokens.',
    schema: {
      fromAsset: z.string().min(1).describe('Source token symbol or Move Coin<T> type'),
      toAsset: z.string().min(1).describe('Destination token symbol or Move Coin<T> type'),
      amount: z.number().positive().describe('Human-readable input amount'),
      slippageBps: z.number().int().min(10).max(5000).default(100),
    },
    handler: async (args) => {
      const startedAtMs = Date.now();
      try {
        const res = await spotProtocolRouterSingleton.getBestSwapQuote({
          fromAsset: args.fromAsset,
          toAsset: args.toAsset,
          amount: args.amount,
          slippageBps: args.slippageBps,
          preferredProtocol: 'aftermath_router',
          allowBlendedSplit: false,
        });
        return asStructuredOk(
          { server: SERVER, tool: 'quote_aftermath_swap', startedAtMs },
          {
            ...res,
            bestRoute: sanitizeSpotRouteForJson(res.bestRoute),
            bestExecutableRoute: res.bestExecutableRoute
              ? sanitizeSpotRouteForJson(res.bestExecutableRoute)
              : null,
            allRoutes: res.allRoutes.map(sanitizeSpotRouteForJson),
          }
        );
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'quote_aftermath_swap', startedAtMs }, 'Error quoting Aftermath swap', err);
      }
    },
  }),

  defineTool({
    name: 'swap_on_aftermath',
    title: 'Execute Spot Swap on Aftermath Router Agent',
    agent: 'aftermath',
    mcpServer: SERVER,
    risk: 'F',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      'Aftermath Swap Agent: executes an atomic ZK-verified spot swap exclusively via Aftermath Smart Router from IIdentityV2 and settles output coins back into IIdentityV2. Use ONLY when the user explicitly requests Aftermath or after best-route racing picks Aftermath.',
    schema: {
      fromAsset: z.string().min(1),
      toAsset: z.string().min(1),
      amount: z.union([z.number().positive(), z.enum(['ALL', 'MAX', 'all', 'max'])]).optional(),
      swapAll: z.boolean().optional(),
      slippageBps: z.number().int().min(10).max(5000).default(100),
      idempotencyKey: z.string().optional(),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const { payload, replayed } = await withMcpIdempotency({
          user,
          toolName: 'swap_on_aftermath',
          idempotencyKey: args.idempotencyKey,
          execute: () =>
            spotProtocolRouterSingleton.executeSpotSwap({
              fromAsset: args.fromAsset,
              toAsset: args.toAsset,
              amount: args.amount,
              swapAll: args.swapAll,
              slippageBps: args.slippageBps,
              preferredProtocol: 'aftermath_router',
              allowBlendedSplit: false,
            }),
        });
        return asStructuredOk(
          { server: SERVER, tool: 'swap_on_aftermath', startedAtMs, idempotentReplay: replayed },
          payload
        );
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'swap_on_aftermath', startedAtMs }, 'Error executing Aftermath swap', err);
      }
    },
  }),

  defineTool({
    name: 'quote_7k_swap',
    title: 'Quote Spot Swap on 7K Aggregator Agent',
    agent: 'sevenk',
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
      '7K Aggregator Agent: fetches a live spot swap quote exclusively from the 7K Meta-Aggregator across Sui DEX liquidity for everyday swaps or long-tail tokens.',
    schema: {
      fromAsset: z.string().min(1).describe('Source token symbol or Move Coin<T> type'),
      toAsset: z.string().min(1).describe('Destination token symbol or Move Coin<T> type'),
      amount: z.number().positive().describe('Human-readable input amount'),
      slippageBps: z.number().int().min(10).max(5000).default(100),
    },
    handler: async (args) => {
      const startedAtMs = Date.now();
      try {
        const res = await spotProtocolRouterSingleton.getBestSwapQuote({
          fromAsset: args.fromAsset,
          toAsset: args.toAsset,
          amount: args.amount,
          slippageBps: args.slippageBps,
          preferredProtocol: 'sevenk_aggregator',
          allowBlendedSplit: false,
        });
        return asStructuredOk(
          { server: SERVER, tool: 'quote_7k_swap', startedAtMs },
          {
            ...res,
            bestRoute: sanitizeSpotRouteForJson(res.bestRoute),
            bestExecutableRoute: res.bestExecutableRoute
              ? sanitizeSpotRouteForJson(res.bestExecutableRoute)
              : null,
            allRoutes: res.allRoutes.map(sanitizeSpotRouteForJson),
          }
        );
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'quote_7k_swap', startedAtMs }, 'Error quoting 7K swap', err);
      }
    },
  }),

  defineTool({
    name: 'swap_on_7k',
    title: 'Execute Spot Swap on 7K Aggregator Agent',
    agent: 'sevenk',
    mcpServer: SERVER,
    risk: 'F',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      '7K Aggregator Agent: executes an atomic ZK-verified spot swap exclusively via 7K Meta-Aggregator from IIdentityV2 and settles output coins back into IIdentityV2. Use ONLY when the user explicitly requests 7K or after best-route racing picks 7K.',
    schema: {
      fromAsset: z.string().min(1),
      toAsset: z.string().min(1),
      amount: z.union([z.number().positive(), z.enum(['ALL', 'MAX', 'all', 'max'])]).optional(),
      swapAll: z.boolean().optional(),
      slippageBps: z.number().int().min(10).max(5000).default(100),
      idempotencyKey: z.string().optional(),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const { payload, replayed } = await withMcpIdempotency({
          user,
          toolName: 'swap_on_7k',
          idempotencyKey: args.idempotencyKey,
          execute: () =>
            spotProtocolRouterSingleton.executeSpotSwap({
              fromAsset: args.fromAsset,
              toAsset: args.toAsset,
              amount: args.amount,
              swapAll: args.swapAll,
              slippageBps: args.slippageBps,
              preferredProtocol: 'sevenk_aggregator',
              allowBlendedSplit: false,
            }),
        });
        return asStructuredOk(
          { server: SERVER, tool: 'swap_on_7k', startedAtMs, idempotentReplay: replayed },
          payload
        );
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'swap_on_7k', startedAtMs }, 'Error executing 7K swap', err);
      }
    },
  }),

  defineTool({
    name: 'quote_bluefin_swap',
    title: 'Quote Spot Swap on Bluefin Spot Agent',
    agent: 'bluefin',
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
      'Bluefin Spot Agent: fetches a live spot swap quote exclusively from Bluefin Spot CLMM liquidity pools on Sui for everyday swaps or long-tail Bluefin pairs.',
    schema: {
      fromAsset: z.string().min(1).describe('Source token symbol or Move Coin<T> type'),
      toAsset: z.string().min(1).describe('Destination token symbol or Move Coin<T> type'),
      amount: z.number().positive().describe('Human-readable input amount'),
      slippageBps: z.number().int().min(10).max(5000).default(100),
    },
    handler: async (args) => {
      const startedAtMs = Date.now();
      try {
        const res = await spotProtocolRouterSingleton.getBestSwapQuote({
          fromAsset: args.fromAsset,
          toAsset: args.toAsset,
          amount: args.amount,
          slippageBps: args.slippageBps,
          preferredProtocol: 'bluefin_spot',
          allowBlendedSplit: false,
        });
        return asStructuredOk(
          { server: SERVER, tool: 'quote_bluefin_swap', startedAtMs },
          {
            ...res,
            bestRoute: sanitizeSpotRouteForJson(res.bestRoute),
            bestExecutableRoute: res.bestExecutableRoute
              ? sanitizeSpotRouteForJson(res.bestExecutableRoute)
              : null,
            allRoutes: res.allRoutes.map(sanitizeSpotRouteForJson),
          }
        );
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'quote_bluefin_swap', startedAtMs }, 'Error quoting Bluefin Spot swap', err);
      }
    },
  }),

  defineTool({
    name: 'swap_on_bluefin',
    title: 'Execute Spot Swap on Bluefin Spot Agent',
    agent: 'bluefin',
    mcpServer: SERVER,
    risk: 'F',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      'Bluefin Spot Agent: executes an atomic ZK-verified spot swap exclusively via Bluefin Spot CLMM from IIdentityV2 and settles output coins back into IIdentityV2. Use ONLY when the user explicitly requests Bluefin or after best-route racing picks Bluefin.',
    schema: {
      fromAsset: z.string().min(1),
      toAsset: z.string().min(1),
      amount: z.union([z.number().positive(), z.enum(['ALL', 'MAX', 'all', 'max'])]).optional(),
      swapAll: z.boolean().optional(),
      slippageBps: z.number().int().min(10).max(5000).default(100),
      idempotencyKey: z.string().optional(),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const { payload, replayed } = await withMcpIdempotency({
          user,
          toolName: 'swap_on_bluefin',
          idempotencyKey: args.idempotencyKey,
          execute: () =>
            spotProtocolRouterSingleton.executeSpotSwap({
              fromAsset: args.fromAsset,
              toAsset: args.toAsset,
              amount: args.amount,
              swapAll: args.swapAll,
              slippageBps: args.slippageBps,
              preferredProtocol: 'bluefin_spot',
              allowBlendedSplit: false,
            }),
        });
        return asStructuredOk(
          { server: SERVER, tool: 'swap_on_bluefin', startedAtMs, idempotentReplay: replayed },
          payload
        );
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'swap_on_bluefin', startedAtMs }, 'Error executing Bluefin Spot swap', err);
      }
    },
  }),
];
