import { z } from 'zod';
import {
  resolvePlatformRecipient,
  type PlatformRecipientResolution,
} from '../../suins_match.js';
import { type AuthUser } from '../../auth/user-context.js';
import {
  sendAgentAsset,
  stageIWalletReceivedCoins,
  allowlistIWalletRecipient,
  findIWalletAgentStrict,
} from '../../index.js';
import { getLatestPolicyFromDb } from '../../db.js';
import { resolveAgentMemoryScope } from '../../memory/memory.scope.js';
import { listAgentFactsFromDb } from '../../memory/memory.store.js';
import { extractTargetFromFactValue } from '../../agent/context-engine.js';
import { defineTool, asText, asError, type McpToolDefinition } from './types.js';

export const transferCoinSchema = {
  recipientAddress: z
    .string()
    .optional()
    .describe(
      'Recipient `@username` (e.g. "@david"), bare platform username (e.g. "david"), `.iwallet.sui` / `.sui` SuiNS domain (e.g. "david.iwallet.sui"), `0x...` Sui address, or "MY_WALLET"'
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
  confirmed: z
    .boolean()
    .default(false)
    .describe(
      'Required only when a recipient label is ambiguous / fuzzy-matched ("Did you mean D-A-V-I-D?"). Exact on-chain matches (@david / david.iwallet.sui / 0x...) execute autonomously inside the user Passkey guardrails.'
    ),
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

export interface TransferToolDeps {
  resolveRecipient?: (raw: string) => Promise<PlatformRecipientResolution>;
  lookupContactAlias?: (raw: string, user: AuthUser) => Promise<string | null>;
  sendAssetFn?: typeof sendAgentAsset;
  findAgentFn?: typeof findIWalletAgentStrict;
  getLatestPolicyFn?: typeof getLatestPolicyFromDb;
}

async function resolveContactAliasFromMemoryDb(
  rawRecipient: string,
  user: AuthUser
): Promise<string | null> {
  const normalized = rawRecipient
    .trim()
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(/^(?:my|the|our)\s+/, '')
    .replace(/['’]s\s*(?:wallet|account|address)?$/, '')
    .replace(/[\s-]+/g, '_')
    .trim();
  if (!normalized || normalized.length < 2) return null;

  try {
    const scope = await resolveAgentMemoryScope(user);
    const contacts = await listAgentFactsFromDb(scope, { category: 'contact', limit: 40 });
    for (const f of contacts) {
      const keySlug = (f.factKey.includes(':') ? f.factKey.split(':').slice(1).join(':') : f.factKey)
        .toLowerCase()
        .replace(/^my_/, '')
        .trim();
      if (keySlug === normalized) {
        return extractTargetFromFactValue(f.factValue);
      }
    }
  } catch {
    // Ignore DB/schema lookup errors and fall back to standard on-chain resolution
  }
  return null;
}

export async function executeTransferCoin(
  {
    recipientAddress,
    asset,
    amount,
    amountRaw,
    confirmed,
    enforcePolicy,
  }: z.infer<z.ZodObject<typeof transferCoinSchema>>,
  user: AuthUser,
  deps?: TransferToolDeps
) {
  try {
    const findAgent = deps?.findAgentFn ?? findIWalletAgentStrict;
    const activeIWallet = await findAgent(user.address || user.agentId || user.gmail);
    const resolvedAgentName = activeIWallet?.name || undefined;

    let resolvedRecipient = recipientAddress ? recipientAddress.trim() : '';
    let resolvedSuinsName: string | undefined;

    if (
      !resolvedRecipient ||
      resolvedRecipient.toUpperCase() === 'MY_WALLET' ||
      resolvedRecipient.toUpperCase() === 'USER' ||
      resolvedRecipient.toUpperCase() === 'ME'
    ) {
      resolvedRecipient = user.address || activeIWallet?.owner_address || '';
    }
    if (!resolvedRecipient) {
      throw new Error('Missing recipient @username, .iwallet.sui domain, or 0x... Sui address.');
    }

    if (!resolvedRecipient.startsWith('0x')) {
      const resolveRecip = deps?.resolveRecipient ?? ((raw: string) => resolvePlatformRecipient(raw));
      const aliasLookup =
        deps?.lookupContactAlias ??
        (deps?.resolveRecipient ? undefined : resolveContactAliasFromMemoryDb);

      let resolution = await resolveRecip(resolvedRecipient);
      if (resolution.status !== 'exact_onchain' && aliasLookup) {
        const aliasTarget = await aliasLookup(resolvedRecipient, user);
        if (aliasTarget) {
          if (aliasTarget.startsWith('0x')) {
            resolvedRecipient = aliasTarget;
          } else {
            resolution = await resolveRecip(aliasTarget);
          }
        }
      }

      if (!resolvedRecipient.startsWith('0x')) {
        const amountDisplay =
          amount !== undefined && String(amount).trim() !== ''
            ? String(amount).trim()
            : amountRaw
            ? `${amountRaw} base units`
            : '';
        const assetDisplay = String(asset || 'SUI').toUpperCase();
        const amountPhrase = amountDisplay ? `${amountDisplay} ${assetDisplay}` : assetDisplay;

        if (resolution.status === 'not_found') {
          throw new Error(
            `SUBDOMAIN_NOT_FOUND: Platform user "@${resolution.label || resolvedRecipient}" (${resolution.candidateDomain}) is not registered on-chain on iWallet yet. Nothing was sent and no transaction or ZK proof was prepared. Type @ in the chat composer to view available on-chain users.`
          );
        }

        if (resolution.status === 'fuzzy_onchain') {
          const best = resolution.suggestions[0];
          const spelled = best.spelled;
          return asText({
            status: 'NEEDS_CONFIRMATION',
            sent: false,
            exactMatch: false,
            heard: resolvedRecipient,
            handle: `@${best.label}`,
            domain: best.name,
            targetAddress: best.address,
            spelledLetters: spelled.spelledDash,
            spelledSpeech: spelled.spelledSpeech,
            asset: assetDisplay,
            amount: amountDisplay || undefined,
            suggestions: resolution.suggestions.map((m) => ({
              handle: `@${m.label}`,
              name: m.name,
              spelled: m.spelled.spelledDash,
              address: m.address,
              score: m.score,
            })),
            instruction: `Nothing was sent. "${resolution.candidateDomain}" is not registered on-chain, but the closest on-chain user is "@${best.label}" (${best.name}). Spell the username out letter-by-letter ("${spelled.spelledDash}") and ask: "I couldn't find ${resolution.candidateDomain} on-chain. Did you mean ${spelled.spelledDash} (@${best.label} — ${best.name}) to send ${amountPhrase}?" Wait for explicit confirmation, then call send_asset with recipientAddress="${best.name}" and confirmed=true.`,
          });
        }

        resolvedRecipient = resolution.targetAddress;
        resolvedSuinsName = resolution.domain;
      }
    }

    const getPolicy = deps?.getLatestPolicyFn ?? getLatestPolicyFromDb;
    const resolvedPolicyId =
      (await getPolicy(user.address || activeIWallet?.identity_id || '')) || undefined;

    const sendFn = deps?.sendAssetFn ?? sendAgentAsset;
    const result = await sendFn({
      recipientAddress: resolvedRecipient,
      recipientSuinsName: resolvedSuinsName,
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
      'Transfers SUI, USDC, or any custom coin from the user Agent iWallet (`IIdentityV2`) vault using a BN254 Groth16 Zero-Knowledge Proof (`prototype::withdraw_with_proof_v2`) to an on-chain `@username`, `<name>.iwallet.sui` SuiNS subdomain, or `0x...` Sui address autonomously within the owner Passkey guardrails.',
    schema: transferCoinSchema,
    handler: (args, user) => executeTransferCoin(args, user),
  }),

  defineTool({
    name: 'send_asset',
    description:
      'Sends SUI, USDC, or any launched/held custom token (e.g., GOLDMAN, PEPE) from the AI agent iWallet IIdentityV2 vault using a BN254 Groth16 Zero-Knowledge Proof (`prototype::withdraw_with_proof_v2`) to an on-chain `@username`, bare username (e.g. "david" -> "david.iwallet.sui"), `.sui` / `.iwallet.sui` domain, or `0x...` address autonomously within Passkey spending limits (only pauses on fuzzy typos).',
    schema: transferCoinSchema,
    handler: (args, user) => executeTransferCoin(args, user),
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
        const activeIWallet = await findIWalletAgentStrict(
          user.address || user.agentId || user.gmail
        );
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
        const activeIWallet = await findIWalletAgentStrict(
          user.address || user.agentId || user.gmail
        );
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
