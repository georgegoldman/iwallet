import { z } from 'zod';
import {
  cancelDeepBookOrders,
  getDeepBookOrderBook,
  getDeepBookOrdersAndBalances,
  getDeepBookQuote,
  listDeepBookPools,
  prepareOrExecuteDeepBookLimitOrder,
  prepareOrExecuteDeepBookSwap,
  withdrawDeepBookManagerFunds,
} from '../../deepbook/deepbook.service.js';
import {
  sanitizeSpotRouteForJson,
  spotProtocolRouterSingleton,
} from '../../router/spot-router.service.js';
import { defineTool, asText, asError, type McpToolDefinition } from './types.js';

export const DEEPBOOK_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'get_deepbook_pools',
    agent: 'deepbook',
    risk: 'R',
    readOnly: true,
    description:
      'Lists all supported DeepBook V3 Sui Testnet pools (DEEP_SUI, SUI_DBUSDC, DEEP_DBUSDC, DBUSDT_DBUSDC, WAL_DBUSDC, WAL_SUI, DBTC_DBUSDC), live mid prices, whitelist (zero-fee) status, and supported coin types.',
    schema: {},
    handler: async () => {
      try {
        const result = await listDeepBookPools();
        return asText(result);
      } catch (error) {
        return asError('Error fetching DeepBook pools', error);
      }
    },
  }),

  defineTool({
    name: 'get_deepbook_quote',
    agent: 'deepbook',
    risk: 'R',
    readOnly: true,
    description:
      'DeepBook V3 CLOB ONLY: simulates a DeepBook V3 orderbook quote when the user explicitly requests DeepBook. For everyday swaps, long-tail tokens (BLUE, LOFI, NAVX, etc.), or best-route/blended quotes across Cetus, Aftermath, 7K, and Bluefin, use get_best_swap_quote instead (automatically delegates to spot aggregators if the asset is not listed on DeepBook).',
    schema: {
      fromAsset: z
        .string()
        .default('SUI')
        .describe('Asset to sell/spend (e.g., SUI, DEEP, DBUSDC, USDC, WAL, DBUSDT, DBTC)'),
      toAsset: z
        .string()
        .default('DBUSDC')
        .describe('Asset to receive (e.g., DBUSDC, USDC, SUI, DEEP, WAL, DBUSDT, DBTC)'),
      amount: z
        .number()
        .positive()
        .describe('Human-readable amount of fromAsset to swap'),
      poolKey: z
        .string()
        .optional()
        .describe('Optional DeepBook Testnet pool key (e.g., SUI_DBUSDC, DEEP_SUI)'),
      slippageBps: z
        .number()
        .int()
        .min(10)
        .max(5000)
        .default(100)
        .describe('Slippage tolerance in basis points (default 100 = 1%)'),
      payWithDeep: z
        .boolean()
        .optional()
        .describe('Optional flag to pay non-whitelisted pool fees in DEEP instead of input coin'),
    },
    handler: async ({ fromAsset, toAsset, amount, poolKey, slippageBps, payWithDeep }) => {
      try {
        const result = await getDeepBookQuote({
          fromAsset,
          toAsset,
          amount,
          poolKey,
          slippageBps,
          payWithDeep,
        });
        return asText(result);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        // If the requested asset/pair is not a DeepBook CLOB pair (e.g. long-tail token like LOFI/BLUE/NAVX)
        // and no explicit DeepBook poolKey was locked, delegate cleanly to the unified multi-venue Spot Router.
        if (!poolKey && /unsupported|no\s+(?:supported\s+)?deepbook|not\s+supported|cannot\s+find|no\s+direct\s+pool/i.test(msg)) {
          try {
            const agg = await spotProtocolRouterSingleton.getBestSwapQuote({
              fromAsset,
              toAsset,
              amount,
              slippageBps,
            });
            return asText({
              delegatedToSpotAggregator: true,
              ...agg,
              bestRoute: sanitizeSpotRouteForJson(agg.bestRoute),
              bestExecutableRoute: agg.bestExecutableRoute
                ? sanitizeSpotRouteForJson(agg.bestExecutableRoute)
                : null,
              allRoutes: agg.allRoutes.map(sanitizeSpotRouteForJson),
            });
          } catch (aggErr) {
            return asError('Error quoting swap across Sui DEX venues', aggErr);
          }
        }
        return asError('Error quoting DeepBook swap', error);
      }
    },
  }),

  defineTool({
    name: 'get_deepbook_orderbook',
    agent: 'deepbook',
    risk: 'R',
    readOnly: true,
    description:
      'Reads live DeepBook V3 Testnet Level-2 orderbook bids/asks around mid price, best bid/ask, spread, and pool tick/lot parameters.',
    schema: {
      poolKey: z
        .string()
        .optional()
        .describe('Pool key (e.g., SUI_DBUSDC, DEEP_SUI, WAL_SUI) or pair string like SUI/USDC'),
      baseAsset: z.string().optional().describe('Optional base asset if poolKey is omitted'),
      quoteAsset: z.string().optional().describe('Optional quote asset if poolKey is omitted'),
      ticks: z
        .number()
        .int()
        .min(1)
        .max(50)
        .default(10)
        .describe('Number of price levels from mid price per side (default 10)'),
    },
    handler: async ({ poolKey, baseAsset, quoteAsset, ticks }) => {
      try {
        const result = await getDeepBookOrderBook({
          poolKey,
          baseAsset,
          quoteAsset,
          ticks,
        });
        return asText(result);
      } catch (error) {
        return asError('Error reading DeepBook orderbook', error);
      }
    },
  }),

  defineTool({
    name: 'get_deepbook_orders',
    agent: 'deepbook',
    risk: 'R',
    readOnly: true,
    description:
      "Reads the active user vault's DeepBook V3 BalanceManager balances and open limit orders on Sui Testnet.",
    schema: {
      poolKey: z
        .string()
        .optional()
        .describe('Optional specific poolKey to filter open orders (defaults to all Testnet pools)'),
      baseAsset: z.string().optional().describe('Optional base asset filter'),
      quoteAsset: z.string().optional().describe('Optional quote asset filter'),
    },
    handler: async ({ poolKey, baseAsset, quoteAsset }) => {
      try {
        const result = await getDeepBookOrdersAndBalances({
          poolKey,
          baseAsset,
          quoteAsset,
        });
        return asText(result);
      } catch (error) {
        return asError('Error fetching DeepBook orders & balances', error);
      }
    },
  }),

  defineTool({
    name: 'swap_on_deepbook',
    agent: 'deepbook',
    risk: 'F',
    description:
      'Executes an atomic swap on DeepBook V3 (Sui Testnet CLOB) using the user iWallet (IIdentityV2) and a BN254 Groth16 ZK Proof (or prepares a client ZK proof intent for user-machine custody), depositing swap proceeds right back into IIdentityV2.',
    schema: {
      fromAsset: z
        .string()
        .describe('Asset to swap from (e.g., SUI, DEEP, DBUSDC, USDC, WAL, DBUSDT, DBTC)'),
      toAsset: z
        .string()
        .describe('Asset to swap into (e.g., DBUSDC, USDC, SUI, DEEP, WAL, DBUSDT, DBTC)'),
      amount: z
        .number()
        .positive()
        .describe('Amount of fromAsset to swap in human-readable units (e.g., 1 SUI)'),
      poolKey: z
        .string()
        .optional()
        .describe('Optional explicit DeepBook pool key (e.g., SUI_DBUSDC, DEEP_SUI)'),
      slippageBps: z
        .number()
        .int()
        .min(10)
        .max(5000)
        .default(100)
        .describe('Max slippage in basis points (default 100 = 1%)'),
      payWithDeep: z
        .boolean()
        .optional()
        .describe('Optional flag to pay non-whitelisted pool fees in DEEP'),
    },
    handler: async ({ fromAsset, toAsset, amount, poolKey, slippageBps, payWithDeep }) => {
      try {
        const result = await prepareOrExecuteDeepBookSwap({
          fromAsset,
          toAsset,
          amount,
          poolKey,
          slippageBps,
          payWithDeep,
        });
        return asText(result);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        if (!poolKey && /unsupported|no\s+(?:supported\s+)?deepbook|not\s+supported|cannot\s+find|no\s+direct\s+pool/i.test(msg)) {
          try {
            const aggRes = await spotProtocolRouterSingleton.executeSpotSwap({
              fromAsset,
              toAsset,
              amount,
              slippageBps,
            });
            return asText(aggRes);
          } catch (aggErr) {
            return asError('Error executing swap across Sui DEX venues', aggErr);
          }
        }
        return asError('Error executing DeepBook swap', error);
      }
    },
  }),

  defineTool({
    name: 'place_deepbook_limit_order',
    agent: 'deepbook',
    risk: 'F',
    description:
      "Places a BUY or SELL limit order on DeepBook V3 (Sui Testnet) through the user vault's BalanceManager, funding collateral from IIdentityV2 via BN254 Groth16 ZK proof.",
    schema: {
      poolKey: z
        .string()
        .optional()
        .describe('DeepBook pool key (e.g., SUI_DBUSDC, DEEP_SUI) or pair string'),
      baseAsset: z.string().optional().describe('Base asset if poolKey is omitted (e.g., SUI)'),
      quoteAsset: z
        .string()
        .optional()
        .describe('Quote asset if poolKey is omitted (e.g., DBUSDC, USDC)'),
      side: z
        .enum(['BUY', 'SELL'])
        .describe('"BUY" (bid for baseAsset using quoteAsset) or "SELL" (ask baseAsset for quoteAsset)'),
      price: z.number().positive().describe('Limit price in quoteAsset per 1 baseAsset'),
      quantity: z.number().positive().describe('Order quantity in baseAsset units'),
      orderType: z
        .enum(['NO_RESTRICTION', 'IMMEDIATE_OR_CANCEL', 'FILL_OR_KILL', 'POST_ONLY'])
        .default('NO_RESTRICTION')
        .describe('DeepBook order restriction mode'),
      expirationMs: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('Optional order expiration timestamp in milliseconds'),
      payWithDeep: z
        .boolean()
        .default(false)
        .describe('Set true to pay trading fees in DEEP; defaults to false (pay in pool coin)'),
    },
    handler: async ({
      poolKey,
      baseAsset,
      quoteAsset,
      side,
      price,
      quantity,
      orderType,
      expirationMs,
      payWithDeep,
    }) => {
      try {
        const result = await prepareOrExecuteDeepBookLimitOrder({
          poolKey,
          baseAsset,
          quoteAsset,
          side,
          price,
          quantity,
          orderType,
          expirationMs,
          payWithDeep,
        });
        return asText(result);
      } catch (error) {
        return asError('Error placing DeepBook limit order', error);
      }
    },
  }),

  defineTool({
    name: 'cancel_deepbook_orders',
    agent: 'deepbook',
    risk: 'C',
    description:
      "Cancels one, multiple, or all open DeepBook V3 orders in a pool on the user vault's BalanceManager and settles unlocked funds back into IIdentityV2.",
    schema: {
      poolKey: z.string().optional().describe('DeepBook pool key (e.g., SUI_DBUSDC)'),
      baseAsset: z.string().optional().describe('Base asset if poolKey is omitted'),
      quoteAsset: z.string().optional().describe('Quote asset if poolKey is omitted'),
      orderId: z.string().optional().describe('Specific DeepBook order ID to cancel'),
      orderIds: z
        .array(z.string())
        .optional()
        .describe('Optional list of DeepBook order IDs to cancel (omitting cancels all open orders in pool)'),
      withdrawSettledToVault: z
        .boolean()
        .default(true)
        .describe('Withdraw settled base & quote funds back to IIdentityV2 immediately (default true)'),
    },
    handler: async ({
      poolKey,
      baseAsset,
      quoteAsset,
      orderId,
      orderIds,
      withdrawSettledToVault,
    }) => {
      try {
        const result = await cancelDeepBookOrders({
          poolKey,
          baseAsset,
          quoteAsset,
          orderId,
          orderIds,
          withdrawSettledToVault,
        });
        return asText(result);
      } catch (error) {
        return asError('Error canceling DeepBook orders', error);
      }
    },
  }),

  defineTool({
    name: 'withdraw_deepbook_manager',
    agent: 'deepbook',
    risk: 'C',
    description:
      "Settles filled/canceled DeepBook V3 orders and withdraws available BalanceManager funds directly back into the user's iWallet (IIdentityV2).",
    schema: {
      poolKey: z
        .string()
        .optional()
        .describe('Optional pool key to settle first before withdrawing'),
      assets: z
        .array(z.string())
        .optional()
        .describe('Optional list of assets to withdraw (defaults to all DeepBook Testnet coins)'),
    },
    handler: async ({ poolKey, assets }) => {
      try {
        const result = await withdrawDeepBookManagerFunds({ poolKey, assets });
        return asText(result);
      } catch (error) {
        return asError('Error withdrawing DeepBook BalanceManager funds', error);
      }
    },
  }),
];
