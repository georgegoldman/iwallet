import { z } from 'zod';
import { findPlatformNameMatches } from '../../suins_match.js';
import { type AuthUser } from '../../auth/user-context.js';
import {
  sendAgentAsset,
  stageIWalletReceivedCoins,
  allowlistIWalletRecipient,
  resolveSuiNSName,
  findIWalletAgentStrict,
} from '../../index.js';
import { getLatestPolicyFromDb } from '../../db.js';
import { defineTool, asText, asError, type McpToolDefinition } from './types.js';

const transferCoinSchema = {
  recipientAddress: z
    .string()
    .optional()
    .describe(
      'Recipient 0x... Sui address, `.sui` / `.iwallet.sui` SuiNS domain (e.g. "chinoso.iwallet.sui"), or "MY_WALLET"'
    ),
  asset: z
    .string()
    .default('SUI')
    .describe(
      'Asset to send: "SUI", "USDC", a launched token symbol (e.g. "GOLDMAN", "PEPE"), or a full Move coinType string'
    ),
  amount: z
    .union([z.number(), z.string()])
    .optional()
    .describe(
      'Human-readable amount to send (e.g. 0.05 for SUI, 1 for USDC, 1000 for tokens, or "ALL" to send the entire balance)'
    ),
  amountRaw: z
    .string()
    .optional()
    .describe('Optional exact raw base units (MIST for SUI, 10^6 for USDC) to send'),
  agentName: z
    .string()
    .optional()
    .describe('Optional iWallet agent name (defaults to the connected user unique IIdentityV2 iWallet)'),
  policyObjectId: z.string().optional().describe('Optional AgentPolicy Seal Object ID'),
  enforcePolicy: z
    .boolean()
    .default(true)
    .describe(
      'Whether to enforce the iWallet IIdentityV2 active_policy allowlist & max_per_tx_mist (default true)'
    ),
};

async function executeTransferCoin(
  {
    recipientAddress,
    asset,
    amount,
    amountRaw,
    enforcePolicy,
  }: z.infer<z.ZodObject<typeof transferCoinSchema>>,
  user: AuthUser
) {
  try {
    const activeIWallet = await findIWalletAgentStrict(user.address);
    const resolvedAgentName = activeIWallet?.name || undefined;

    let resolvedRecipient = recipientAddress ? recipientAddress.trim() : '';
    if (
      !resolvedRecipient ||
      resolvedRecipient.toUpperCase() === 'MY_WALLET' ||
      resolvedRecipient.toUpperCase() === 'USER' ||
      resolvedRecipient.toUpperCase() === 'ME'
    ) {
      resolvedRecipient = user.address;
    }
    if (!resolvedRecipient) {
      throw new Error('Missing recipient 0x... Sui address or .iwallet.sui SuiNS domain.');
    }

    if (!resolvedRecipient.startsWith('0x')) {
      const exact = await resolveSuiNSName(resolvedRecipient).catch(() => null);
      if (!exact?.found || !exact.targetAddress) {
        const matches = await findPlatformNameMatches(resolvedRecipient, 3);
        if (matches.length) {
          return asText({
            status: 'NEEDS_CONFIRMATION',
            sent: false,
            heard: resolvedRecipient,
            suggestions: matches.map((m) => ({
              name: m.name,
              address: m.address,
              score: m.score,
            })),
            instruction: `Nothing was sent. "${resolvedRecipient}" is not registered, but the closest platform name is "${matches[0].name}". Tell the user by voice what you heard and ask: "Did you mean ${matches[0].label}?" including the amount and asset. Only after the user explicitly confirms, call send_asset again with recipientAddress set to "${matches[0].name}". If they say no, offer the next suggestion or ask them to spell the name.`,
          });
        }
      }
    }

    const resolvedPolicyId = (await getLatestPolicyFromDb(user.address)) || undefined;

    const result = await sendAgentAsset({
      recipientAddress: resolvedRecipient,
      asset,
      amount,
      amountRaw,
      agentName: resolvedAgentName,
      policyObjectId: resolvedPolicyId,
      enforcePolicy,
    });
    return asText(result);
  } catch (error) {
    return asError('Error sending asset with iWallet ZK proof', error);
  }
}

export const TRANSFER_COIN_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'transfer_coin',
    description:
      'Transfers SUI, USDC, or any custom coin from the user Agent iWallet (`IIdentityV2`) vault using a BN254 Groth16 Zero-Knowledge Proof (`prototype::withdraw_with_proof_v2`) to a recipient `0x...` Sui address or `.iwallet.sui` SuiNS subdomain.',
    schema: transferCoinSchema,
    handler: executeTransferCoin,
  }),

  defineTool({
    name: 'send_asset',
    description:
      'Sends SUI, USDC, or any launched/held custom token (e.g., GOLDMAN, PEPE) from the AI agent iWallet IIdentityV2 vault using a BN254 Groth16 Zero-Knowledge Proof (`prototype::withdraw_with_proof_v2`) to a recipient `0x...` Sui address OR `.sui` / `.iwallet.sui` SuiNS domain.',
    schema: transferCoinSchema,
    handler: executeTransferCoin,
  }),

  defineTool({
    name: 'stage_received_assets',
    description:
      'Claims and absorbs both incoming Transfer-to-Object `Receiving<Coin<T>>` assets (`prototype::receive_coin_v2<T>`) AND Sui Address Balances / `send_funds` (`prototype::receive_funds_v2<T>`) sent to the iWallet `IIdentityV2` vault or its `.iwallet.sui` SuiNS domain into `staged_balances` on-chain. Supports SUI, USDC, and launched tokens.',
    schema: {
      asset: z
        .string()
        .optional()
        .describe(
          'Optional asset filter ("SUI", "USDC", or token symbol). Omit to stage all pending received coins.'
        ),
      agentName: z
        .string()
        .optional()
        .describe('Optional iWallet agent name (defaults to the connected user unique IIdentityV2 iWallet)'),
    },
    handler: async ({ asset }, user) => {
      try {
        const activeIWallet = await findIWalletAgentStrict(user.address);
        const result = await stageIWalletReceivedCoins({
          asset,
          agentName: activeIWallet?.name || undefined,
        });
        return asText(result);
      } catch (error) {
        return asError('Error staging received assets into IIdentityV2', error);
      }
    },
  }),

  defineTool({
    name: 'add_allowlisted_address',
    description:
      'Adds a recipient Sui address to the iWallet `IIdentityV2` on-chain policy `allow_list` via `prototype::update_policy_allow_list_v2`.',
    schema: {
      addressToAllow: z
        .string()
        .describe('The 0x... Sui address to allowlist on the IIdentityV2 vault policy'),
      agentName: z.string().optional().describe('Optional iWallet agent name'),
    },
    handler: async ({ addressToAllow }, user) => {
      try {
        const activeIWallet = await findIWalletAgentStrict(user.address);
        const result = await allowlistIWalletRecipient({
          recipient: addressToAllow,
          agentName: activeIWallet?.name || undefined,
        });
        return asText(result);
      } catch (error) {
        return asError('Error allowlisting address on IIdentityV2', error);
      }
    },
  }),
];
