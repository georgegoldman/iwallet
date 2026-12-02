import { z } from 'zod';
import { fetchActivePolicyFromChain } from '../../index.js';
import {
  prepareOrExecuteBuyFromCurve,
  prepareOrExecuteSellToCurve,
} from '../../zk/zk-executor.js';
import { prepareOrExecuteDeepBookSwap } from '../../deepbook/deepbook.service.js';
import { getLatestLaunchedToken } from '../../db.js';
import { defineTool, asText, asError, type McpToolDefinition } from './types.js';

const DEEPBOOK_KNOWN_SYMBOLS = new Set([
  'SUI',
  'DEEP',
  'USDC',
  'DBUSDC',
  'USDT',
  'DBUSDT',
  'WAL',
  'BTC',
  'WBTC',
  'XBTC',
  'DBTC',
]);

export const SWAP_COIN_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'swap_coin',
    agent: 'wallet',
    risk: 'F',
    legacy: true,
    legacyCompound: true,
    description:
      'Swaps coins on DeepBook V3 (SUI, DEEP, DBUSDC/USDC, WAL, DBUSDT, DBTC) OR BondingCurveTunnel tokens using the user Agent iWallet (IIdentityV2) and a BN254 Groth16 ZK Proof.',
    schema: {
      side: z
        .enum(['BUY', 'SELL'])
        .default('BUY')
        .describe('"BUY" to swap SUI -> token, or "SELL" to swap token -> SUI (bonding curve mode)'),
      fromAsset: z
        .string()
        .optional()
        .describe('Source asset for DeepBook V3 swap (e.g., SUI, DEEP, DBUSDC, USDC, WAL)'),
      toAsset: z
        .string()
        .optional()
        .describe('Destination asset for DeepBook V3 swap (e.g., DBUSDC, USDC, SUI, DEEP, WAL)'),
      amount: z
        .number()
        .positive()
        .optional()
        .describe('Human-readable amount of fromAsset for DeepBook V3 swap'),
      poolKey: z
        .string()
        .optional()
        .describe('Optional DeepBook Testnet poolKey (e.g., SUI_DBUSDC, DEEP_SUI)'),
      slippageBps: z
        .number()
        .int()
        .min(10)
        .max(5000)
        .optional()
        .describe('Optional DeepBook slippage tolerance in basis points (default 100 = 1%)'),
      tokenSymbol: z
        .string()
        .optional()
        .describe('Token symbol (e.g., GOLDMAN, PEPE, or DEEP/USDC) to swap'),
      amountSui: z
        .number()
        .optional()
        .describe('Amount of SUI to spend when side="BUY" (default 0.05 SUI)'),
      suiAmountMist: z
        .string()
        .optional()
        .describe('Optional SUI amount in MIST when side="BUY"'),
      tokenAmount: z
        .string()
        .optional()
        .describe('Optional token amount or "ALL" when side="SELL"'),
      tunnelObjectId: z.string().optional().describe('Optional BondingCurveTunnel ID'),
      coinType: z.string().optional().describe('Optional Move coinType string'),
    },
    handler: async (
      {
        side,
        fromAsset,
        toAsset,
        amount,
        poolKey,
        slippageBps,
        tokenSymbol,
        amountSui,
        suiAmountMist,
        tokenAmount,
        tunnelObjectId,
        coinType,
      },
      user
    ) => {
      try {
        const cleanSym = (tokenSymbol || '').replace(/^\$/, '').trim().toUpperCase();
        if (fromAsset && toAsset) {
          const fallbackAmt =
            amount ??
            amountSui ??
            (suiAmountMist ? Number(suiAmountMist) / 1e9 : undefined) ??
            (tokenAmount && !isNaN(Number(tokenAmount)) ? Number(tokenAmount) : undefined);
          if (!fallbackAmt || fallbackAmt <= 0) {
            throw new Error('Specify a positive swap amount for DeepBook.');
          }
          const result = await prepareOrExecuteDeepBookSwap({
            fromAsset,
            toAsset,
            amount: fallbackAmt,
            poolKey,
            slippageBps,
          });
          return asText(result);
        }

        const savedToken = await getLatestLaunchedToken(tokenSymbol);
        const resolvedTunnelId = tunnelObjectId || savedToken?.tunnel_object_id;
        const resolvedCoinType = coinType || savedToken?.coin_type;

        if (!resolvedTunnelId && cleanSym && DEEPBOOK_KNOWN_SYMBOLS.has(cleanSym)) {
          const isSell = String(side).toUpperCase() === 'SELL';
          const dbFrom = isSell ? cleanSym : 'SUI';
          const dbTo = isSell ? 'SUI' : cleanSym;
          const dbAmt = isSell
            ? Number(tokenAmount && !isNaN(Number(tokenAmount)) ? tokenAmount : amount ?? amountSui ?? 1)
            : Number(
                amount ??
                  amountSui ??
                  (suiAmountMist ? Number(suiAmountMist) / 1e9 : 0.05)
              );
          const result = await prepareOrExecuteDeepBookSwap({
            fromAsset: dbFrom,
            toAsset: dbTo,
            amount: dbAmt,
            poolKey,
            slippageBps,
          });
          return asText(result);
        }

        if (!resolvedTunnelId || !resolvedCoinType) {
          throw new Error(
            'No BondingCurveTunnel found and pair did not specify a DeepBook Testnet asset (use swap_on_deepbook for DeepBook pools like SUI_DBUSDC, DEEP_SUI, WAL_SUI).'
          );
        }

        if (String(side).toUpperCase() === 'SELL') {
          const result = await prepareOrExecuteSellToCurve(resolvedTunnelId, resolvedCoinType, tokenAmount);
          return asText(result);
        }

        const onChainPolicy = await fetchActivePolicyFromChain(user.address || undefined);
        const activePolicyId = onChainPolicy?.policyObjectId || '';
        const mist =
          suiAmountMist ||
          String(Math.floor(Number(amountSui ?? 0.05) * 1_000_000_000));
        const result = await prepareOrExecuteBuyFromCurve(
          activePolicyId,
          resolvedTunnelId,
          resolvedCoinType,
          mist
        );
        return asText(result);
      } catch (error) {
        return asError('Error swapping coin', error);
      }
    },
  }),

  defineTool({
    name: 'buy_from_curve',
    agent: 'launchpad',
    risk: 'F',
    description:
      'Phase 1 (Reserve < 500 SUI): Buys tokens from a BondingCurveTunnel using constant-product pricing (x * y = k), withdrawing SUI directly from the user iWallet IIdentityV2 shared object via BN254 Groth16 ZK Proof (`prototype::withdraw_with_proof_v2<0x2::sui::SUI>`) and staging the bought tokens into `IIdentityV2.staged_balances: bag::Bag`. Automatically pulls tunnelObjectId and coinType from the database if omitted.',
    schema: {
      tokenSymbol: z
        .string()
        .optional()
        .describe('Optional token symbol (e.g., GOLDMAN) to auto-pull tunnelObjectId and coinType'),
      policyObjectId: z
        .string()
        .optional()
        .describe('Optional user IIdentityV2 object ID (auto-pulled if omitted)'),
      tunnelObjectId: z
        .string()
        .optional()
        .describe('The BondingCurveTunnel shared object ID (auto-pulled if omitted)'),
      coinType: z
        .string()
        .optional()
        .describe('The full Move coin type string (auto-pulled if omitted)'),
      suiAmountMist: z
        .string()
        .default('50000000')
        .describe('Amount of SUI to spend in MIST (default 50_000_000 = 0.05 SUI)'),
      suiPaymentObjectId: z
        .string()
        .optional()
        .describe('Optional SUI coin object ID to split payment from'),
    },
    handler: async (
      { tokenSymbol, tunnelObjectId, coinType, suiAmountMist, suiPaymentObjectId },
      user
    ) => {
      try {
        const onChainPolicy = await fetchActivePolicyFromChain(user.address || undefined);
        const activePolicyId = onChainPolicy?.policyObjectId || '';
        const savedToken = await getLatestLaunchedToken(tokenSymbol);
        const resolvedTunnelId = tunnelObjectId || savedToken?.tunnel_object_id;
        const resolvedCoinType = coinType || savedToken?.coin_type;
        if (!resolvedTunnelId || !resolvedCoinType) {
          throw new Error(
            'No tunnelObjectId or coinType found in DB. Launch a token first or provide them.'
          );
        }
        const result = await prepareOrExecuteBuyFromCurve(
          activePolicyId,
          resolvedTunnelId,
          resolvedCoinType,
          suiAmountMist,
          suiPaymentObjectId
        );
        return asText(result);
      } catch (error) {
        return asError('Error buying from curve', error);
      }
    },
  }),

  defineTool({
    name: 'sell_to_curve',
    agent: 'launchpad',
    risk: 'F',
    description:
      'Phase 1 (Reserve < 500 SUI): Sells tokens back to a BondingCurveTunnel for SUI using constant-product pricing (x * y = k), withdrawing the tokens directly from the user iWallet IIdentityV2 `staged_balances: bag::Bag` via BN254 Groth16 ZK Proof (`prototype::withdraw_with_proof_v2<T>`) and staging the SUI payout back into `IIdentityV2.staged_balances: bag::Bag`. Automatically pulls tunnelObjectId and coinType from the database if omitted.',
    schema: {
      tokenSymbol: z
        .string()
        .optional()
        .describe('Optional token symbol (e.g., GOLDMAN) to auto-pull IDs from DB'),
      tunnelObjectId: z
        .string()
        .optional()
        .describe('The BondingCurveTunnel shared object ID (auto-pulled if omitted)'),
      coinType: z
        .string()
        .optional()
        .describe('The full Move coin type string (auto-pulled if omitted)'),
      tokenCoinObjectId: z
        .string()
        .optional()
        .describe('Optional token amount (or "ALL" to sell full held balance in IIdentityV2)'),
    },
    handler: async ({ tokenSymbol, tunnelObjectId, coinType, tokenCoinObjectId }) => {
      try {
        const savedToken = await getLatestLaunchedToken(tokenSymbol);
        const resolvedTunnelId = tunnelObjectId || savedToken?.tunnel_object_id;
        const resolvedCoinType = coinType || savedToken?.coin_type;
        if (!resolvedTunnelId || !resolvedCoinType) {
          throw new Error(
            'Missing tunnelObjectId or coinType in DB. Launch or specify a token first.'
          );
        }
        const result = await prepareOrExecuteSellToCurve(
          resolvedTunnelId,
          resolvedCoinType,
          tokenCoinObjectId
        );
        return asText(result);
      } catch (error) {
        return asError('Error selling to curve', error);
      }
    },
  }),
];
