import { z } from 'zod';
import {
  compileDynamicToken,
  closeTunnel,
  createRiskPolicy,
  validateAgentTrade,
  initiateGraduation,
  executeGraduation,
  graduateTunnelToVault,
  fetchActivePolicyFromChain,
  CETUS_GLOBAL_CONFIG_ID,
  CETUS_POOLS_ID,
} from '../../index.js';
import { prepareOrExecuteLaunchAndTunnel } from '../../zk/zk-executor.js';
import { getLatestLaunchedToken, getProtocolObjectId } from '../../db.js';
import {
  defineTool,
  asText,
  asError,
  assertOwnsToken,
  type McpToolDefinition,
} from './types.js';

export const LAUNCHPAD_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'compile_dynamic_token',
    agent: 'launchpad',
    risk: 'R',
    description:
      'Compiles a dynamic Sui Move coin module from templates and returns the base64 bytecode modules and dependencies.',
    schema: {
      tokenSymbol: z.string().describe('The ticker symbol of the token (e.g., DOGE, PEPE)'),
      tokenName: z.string().describe('The display name of the token (e.g., Doge Coin)'),
      tokenDesc: z.string().describe('A description of the token'),
      logoUrl: z.string().describe('URL of the token icon/logo'),
    },
    handler: async ({ tokenSymbol, tokenName, tokenDesc, logoUrl }) => {
      try {
        const result = compileDynamicToken(tokenSymbol, tokenName, tokenDesc, logoUrl);
        return asText(result);
      } catch (error) {
        return asError('Error compiling token', error);
      }
    },
  }),

  defineTool({
    name: 'launch_and_tunnel',
    agent: 'launchpad',
    risk: 'F',
    timeoutMs: 180_000,
    description:
      "Compiles and publishes a new dynamic token on Sui Testnet, withdraws the initial SUI seed funding (default 0.1 SUI) from the user iWallet IIdentityV2 shared object using a BN254 Groth16 ZK Proof (`prototype::withdraw_with_proof_v2<0x2::sui::SUI>`), burns the UpgradeCap and TreasuryCap (anti-rug), opens a BondingCurveTunnel, and automatically saves all Object IDs to the database. NOTE: This tool automatically spends against the authenticated user's own AgentPolicy Seal.",
    schema: {
      policyObjectId: z
        .string()
        .optional()
        .describe('Optional IIdentityV2 object ID (automatically pulled from the user iWallet if omitted)'),
      tokenSymbol: z.string().default('PEPE').describe('The ticker symbol of the token (e.g., PEPE)'),
      tokenName: z.string().default('Pepe Coin').describe('The display name of the token (e.g., Pepe Coin)'),
      tokenDesc: z
        .string()
        .default('The most memeable coin on Sui')
        .describe('A description of the token'),
      logoUrl: z
        .string()
        .default('https://example.com/pepe.png')
        .describe('URL of the token icon/logo'),
      fundingAmountSui: z
        .number()
        .default(0.1)
        .describe('Initial SUI funding in SUI to seed the bonding curve (default 0.1 SUI = 100,000,000 MIST)'),
      suiFundingObjectId: z
        .string()
        .optional()
        .describe('Optional specific SUI coin object ID to split funding from'),
    },
    handler: async (
      { tokenSymbol, tokenName, tokenDesc, logoUrl, fundingAmountSui, suiFundingObjectId },
      user
    ) => {
      try {
        const onChainPolicy = await fetchActivePolicyFromChain(user.address || undefined);
        const activePolicyId = onChainPolicy?.policyObjectId || '';
        const result = await prepareOrExecuteLaunchAndTunnel(
          activePolicyId,
          tokenSymbol,
          tokenName,
          tokenDesc,
          logoUrl,
          suiFundingObjectId,
          fundingAmountSui
        );
        return asText(result);
      } catch (error) {
        return asError('Error launching and opening tunnel', error);
      }
    },
  }),

  defineTool({
    name: 'close_tunnel',
    agent: 'launchpad',
    risk: 'C',
    description:
      'Closes an active BondingCurveTunnel state channel on Sui Testnet, settles the final SUI and token balances to the agent address, and reclaims the storage rebate. Automatically pulls tunnelObjectId and coinType from the database if omitted.',
    schema: {
      tokenSymbol: z
        .string()
        .optional()
        .describe('Optional token symbol (e.g., GOLDMAN) to look up tunnelObjectId and coinType'),
      tunnelObjectId: z
        .string()
        .optional()
        .describe('The Sui object ID of the BondingCurveTunnel (auto-pulled if omitted)'),
      coinType: z
        .string()
        .optional()
        .describe('The full Move coin type string (auto-pulled if omitted)'),
    },
    handler: async ({ tokenSymbol, tunnelObjectId, coinType }, user) => {
      try {
        const savedToken = await getLatestLaunchedToken(tokenSymbol);
        const resolvedTunnelId = tunnelObjectId || savedToken?.tunnel_object_id;
        const resolvedCoinType = coinType || savedToken?.coin_type;
        if (!resolvedTunnelId || !resolvedCoinType) {
          throw new Error(
            'No tunnelObjectId or coinType found in DB. Launch a token first or provide tunnelObjectId and coinType.'
          );
        }
        await assertOwnsToken(user, {
          tunnelObjectId: resolvedTunnelId,
          coinType: resolvedCoinType,
        });
        const result = await closeTunnel(resolvedTunnelId, resolvedCoinType);
        return asText(result);
      } catch (error) {
        return asError('Error closing tunnel', error);
      }
    },
  }),

  defineTool({
    name: 'create_risk_policy',
    agent: 'policy',
    risk: 'C',
    description:
      'Creates an on-chain AgentPolicy object on Sui that mathematically caps the AI agent maximum SUI risk exposure and saves the Policy ID to the database.',
    schema: {
      maxExposureMist: z
        .string()
        .default('500000000')
        .describe('Maximum SUI exposure allowed in MIST (default 500_000_000 = 0.5 SUI)'),
    },
    handler: async ({ maxExposureMist }) => {
      try {
        const result = await createRiskPolicy(maxExposureMist);
        return asText(result);
      } catch (error) {
        return asError('Error creating risk policy', error);
      }
    },
  }),

  defineTool({
    name: 'validate_agent_trade',
    agent: 'policy',
    risk: 'R',
    description:
      'Validates a proposed agent trade amount against an on-chain AgentPolicy guardrail. Automatically pulls policyObjectId from the authenticated user if omitted.',
    schema: {
      policyObjectId: z
        .string()
        .optional()
        .describe('The Sui object ID of the AgentPolicy (auto-pulled if omitted)'),
      tradeAmountMist: z
        .string()
        .describe('The trade amount in MIST to validate and record against the policy'),
    },
    handler: async ({ tradeAmountMist }, user) => {
      try {
        const onChainPolicy = await fetchActivePolicyFromChain(user.address || undefined);
        let resolvedPolicyId = onChainPolicy?.policyObjectId || null;
        if (!resolvedPolicyId) {
          const createdPolicy = await createRiskPolicy('500000000');
          resolvedPolicyId = createdPolicy.policyObjectId;
        }
        if (!resolvedPolicyId) {
          throw new Error('No active AgentPolicy found on-chain.');
        }
        const result = await validateAgentTrade(resolvedPolicyId, tradeAmountMist);
        return asText(result);
      } catch (error) {
        return asError('Error validating trade against policy', error);
      }
    },
  }),

  defineTool({
    name: 'initiate_graduation',
    agent: 'launchpad',
    risk: 'C',
    description:
      'Step A of Cetus DEX graduation: Spawns a new Cetus CLMM Pool and traps SUI + token reserves inside an on-chain GraduationVault escrow.',
    schema: {
      tokenSymbol: z
        .string()
        .optional()
        .describe('Optional token symbol to look up coinType from DB'),
      coinType: z
        .string()
        .optional()
        .describe('The full Move coin type string (auto-pulled if omitted)'),
      cetusGlobalConfigId: z
        .string()
        .optional()
        .describe('The Cetus CLMM GlobalConfig shared object ID (auto-pulled if omitted)'),
      cetusPoolsId: z
        .string()
        .optional()
        .describe('The Cetus CLMM Pools factory shared object ID (auto-pulled if omitted)'),
      suiReservesObjectId: z
        .string()
        .describe('The Coin<SUI> object ID holding the SUI liquidity reserves'),
      tokenReservesObjectId: z
        .string()
        .describe('The Coin<T> object ID holding the token liquidity reserves'),
    },
    handler: async (
      {
        tokenSymbol,
        coinType,
        cetusGlobalConfigId,
        cetusPoolsId,
        suiReservesObjectId,
        tokenReservesObjectId,
      },
      user
    ) => {
      try {
        const savedToken = await getLatestLaunchedToken(tokenSymbol);
        const resolvedCoinType = coinType || savedToken?.coin_type;
        if (!resolvedCoinType) {
          throw new Error('No coinType found in DB. Provide coinType or launch a token first.');
        }
        const resolvedGlobalConfig =
          cetusGlobalConfigId ||
          (await getProtocolObjectId('cetus_global_config_id', CETUS_GLOBAL_CONFIG_ID));
        const resolvedPools =
          cetusPoolsId || (await getProtocolObjectId('cetus_pools_id', CETUS_POOLS_ID));

        await assertOwnsToken(user, { coinType: resolvedCoinType });
        const result = await initiateGraduation(
          resolvedCoinType,
          resolvedGlobalConfig,
          resolvedPools,
          suiReservesObjectId,
          tokenReservesObjectId
        );
        return asText(result);
      } catch (error) {
        return asError('Error initiating Cetus graduation', error);
      }
    },
  }),

  defineTool({
    name: 'execute_graduation',
    agent: 'launchpad',
    risk: 'C',
    description:
      'Step B of Cetus DEX graduation: Unpacks the GraduationVault, injects liquidity into the Cetus CLMM Pool via flash-receipt, permanently freezes the Position NFT (anti-rug), and deletes the vault.',
    schema: {
      tokenSymbol: z
        .string()
        .optional()
        .describe('Optional token symbol to look up saved graduation IDs'),
      coinType: z
        .string()
        .optional()
        .describe('The full Move coin type string (auto-pulled if omitted)'),
      cetusGlobalConfigId: z
        .string()
        .optional()
        .describe('The Cetus CLMM GlobalConfig shared object ID (auto-pulled if omitted)'),
      graduationVaultId: z
        .string()
        .optional()
        .describe('The GraduationVault shared object ID created in Step A (auto-pulled if omitted)'),
      cetusPoolId: z
        .string()
        .optional()
        .describe('The newly created Cetus Pool<SUI, T> shared object ID (auto-pulled if omitted)'),
      positionNftId: z.string().describe('The opened Cetus Position NFT object ID'),
    },
    handler: async (
      { tokenSymbol, coinType, cetusGlobalConfigId, graduationVaultId, cetusPoolId, positionNftId },
      user
    ) => {
      try {
        const savedToken = await getLatestLaunchedToken(tokenSymbol);
        const resolvedCoinType = coinType || savedToken?.coin_type;
        const resolvedVaultId = graduationVaultId || savedToken?.graduation_vault_id;
        const resolvedPoolId = cetusPoolId || savedToken?.cetus_pool_id;
        const resolvedGlobalConfig =
          cetusGlobalConfigId ||
          (await getProtocolObjectId('cetus_global_config_id', CETUS_GLOBAL_CONFIG_ID));

        if (!resolvedCoinType || !resolvedVaultId || !resolvedPoolId) {
          throw new Error('Missing coinType, graduationVaultId, or cetusPoolId in DB.');
        }

        await assertOwnsToken(user, { coinType: resolvedCoinType });
        const result = await executeGraduation(
          resolvedCoinType,
          resolvedGlobalConfig,
          resolvedVaultId,
          resolvedPoolId,
          positionNftId
        );
        return asText(result);
      } catch (error) {
        return asError('Error executing Cetus graduation', error);
      }
    },
  }),

  defineTool({
    name: 'graduate_tunnel_to_vault',
    agent: 'launchpad',
    risk: 'C',
    description:
      'Phase 2 Hand-off (Reserve >= 500 SUI): Unpacks a graduated BondingCurveTunnel, creates the Cetus CLMM Pool, and locks 100% of SUI and token reserves into a GraduationVault. Automatically pulls coinType, tunnelObjectId, and Cetus config IDs from the database if omitted.',
    schema: {
      tokenSymbol: z
        .string()
        .optional()
        .describe('Optional token symbol (e.g., GOLDMAN) to auto-pull tunnelObjectId and coinType'),
      coinType: z
        .string()
        .optional()
        .describe('The full Move coin type string (auto-pulled if omitted)'),
      cetusGlobalConfigId: z
        .string()
        .optional()
        .describe('The Cetus CLMM GlobalConfig shared object ID (auto-pulled if omitted)'),
      cetusPoolsId: z
        .string()
        .optional()
        .describe('The Cetus CLMM Pools factory shared object ID (auto-pulled if omitted)'),
      tunnelObjectId: z
        .string()
        .optional()
        .describe('The graduated BondingCurveTunnel shared object ID (auto-pulled if omitted)'),
    },
    handler: async (
      { tokenSymbol, coinType, cetusGlobalConfigId, cetusPoolsId, tunnelObjectId },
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
        const resolvedGlobalConfig =
          cetusGlobalConfigId ||
          (await getProtocolObjectId('cetus_global_config_id', CETUS_GLOBAL_CONFIG_ID));
        const resolvedPools =
          cetusPoolsId || (await getProtocolObjectId('cetus_pools_id', CETUS_POOLS_ID));

        await assertOwnsToken(user, {
          tunnelObjectId: resolvedTunnelId,
          coinType: resolvedCoinType,
        });
        const result = await graduateTunnelToVault(
          resolvedCoinType,
          resolvedGlobalConfig,
          resolvedPools,
          resolvedTunnelId
        );
        return asText(result);
      } catch (error) {
        return asError('Error graduating tunnel to vault', error);
      }
    },
  }),
];
