import { z } from 'zod';
import { fetchActivePolicyFromChain } from '../../index.js';
import {
  prepareOrExecuteBuyFromCurve,
  prepareOrExecuteSellToCurve,
} from '../../zk/zk-executor.js';
import { getLatestLaunchedToken } from '../../db.js';
import { defineTool, asText, asError, type McpToolDefinition } from './types.js';

export const SWAP_COIN_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'swap_coin',
    description:
      'Swaps coins (BUY token with SUI or SELL token for SUI) on the BondingCurveTunnel using the user Agent iWallet (`IIdentityV2`) and a BN254 Groth16 ZK Proof (`prototype::withdraw_with_proof_v2`).',
    schema: {
      side: z
        .enum(['BUY', 'SELL'])
        .default('BUY')
        .describe('"BUY" to swap SUI -> token, or "SELL" to swap token -> SUI'),
      tokenSymbol: z
        .string()
        .optional()
        .describe('Token symbol (e.g., GOLDMAN, PEPE) to swap'),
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
      { side, tokenSymbol, amountSui, suiAmountMist, tokenAmount, tunnelObjectId, coinType },
      user
    ) => {
      try {
        const savedToken = await getLatestLaunchedToken(tokenSymbol);
        const resolvedTunnelId = tunnelObjectId || savedToken?.tunnel_object_id;
        const resolvedCoinType = coinType || savedToken?.coin_type;
        if (!resolvedTunnelId || !resolvedCoinType) {
          throw new Error(
            'No tunnelObjectId or coinType found in DB. Launch a token first or provide them.'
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
