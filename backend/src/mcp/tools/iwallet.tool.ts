import { z } from 'zod';
import {
  extractSpokenLabel,
  findPlatformNameMatches,
  listOnChainPlatformUsers,
  spellOutUsername,
} from '../../suins_match.js';
import { PLATFORM_SUINS_PARENT_DOMAIN } from '../../iwallet_zk.js';
import { fetchIWalletOnChainHistory } from '../../account/onchain-history.js';
import {
  IWALLET_PACKAGE_ID,
  getAgentPortfolio,
  stageIWalletReceivedCoins,
  provisionNewIWalletAgent,
  registerSuiNSForIWallet,
  resolveSuiNSName,
  findIWalletAgentStrict,
} from '../../index.js';
import { defineTool, asText, asError, type McpToolDefinition } from './types.js';

export const IWALLET_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'get_agent_wallet_assets',
    agent: 'wallet',
    risk: 'R',
    readOnly: true,
    description:
      `Inspects the user unique iWallet IIdentityV2 shared object (\`${IWALLET_PACKAGE_ID}::prototype\`) to check the iWallet address (\`iwalletAddress\` / \`identityId\`), Passkey owner (\`owner\`), \`.iwallet.sui\` SuiNS subdomain, and all live on-chain balances held inside the iWallet (\`staged_balances: bag::Bag\` for SUI, USDC, and all launched/custom tokens), Poseidon identity hash, and recent transfers.`,
    schema: {
      ownerAddress: z
        .string()
        .optional()
        .describe(
          'Optional IIdentityV2 shared object ID or agent name (defaults to the active user unique iWallet IIdentityV2 vault)'
        ),
    },
    handler: async (_args, user) => {
      try {
        const activeIWallet = await findIWalletAgentStrict(
          user.agentId || user.address || user.gmail,
          undefined,
          { requireSpendCredentials: false }
        );
        const resolvedOwner = activeIWallet?.identity_id || user.agentId || user.address || user.gmail;
        const portfolio = await getAgentPortfolio(resolvedOwner);
        return asText(portfolio);
      } catch (error) {
        return asError('Error fetching agent wallet assets', error);
      }
    },
  }),

  defineTool({
    name: 'register_iwallet_suins',
    agent: 'identity',
    risk: 'C',
    description:
      'Connects and registers a SuiNS `.iwallet.sui` subdomain on Sui Testnet pointing `targetAddress` directly to the agent iWallet `IIdentityV2` shared object ID so the user can fund their iWallet from their Slush wallet simply by sending SUI, USDC, or any token to the SuiNS name.',
    schema: {
      suinsName: z
        .string()
        .optional()
        .describe(
          'Optional desired SuiNS name (e.g. "goldman.iwallet.sui" or omitted to auto-derive from the iWallet agent name)'
        ),
      agentName: z
        .string()
        .optional()
        .describe('Optional iWallet agent name (defaults to the connected user unique IIdentityV2 iWallet)'),
    },
    handler: async ({ suinsName }, user) => {
      try {
        const activeIWallet = await findIWalletAgentStrict(user.address || user.gmail);
        const result = await registerSuiNSForIWallet({
          suinsName,
          agentName: activeIWallet?.name || undefined,
          userAddress: user.address || undefined,
        });
        return asText(result);
      } catch (error) {
        return asError('Error connecting iWallet to SuiNS', error);
      }
    },
  }),

  defineTool({
    name: 'resolve_suins_name',
    agent: 'identity',
    risk: 'R',
    readOnly: true,
    description:
      'Resolves any `.sui` or `.iwallet.sui` SuiNS domain or subname on Sui Testnet to its target `0x...` address and checks whether that address is an `IIdentityV2` iWallet shared vault.',
    schema: {
      suinsName: z
        .string()
        .describe(
          'The SuiNS domain or subname to resolve (e.g. "goldman.iwallet.sui" or "chinoso.iwallet.sui")'
        ),
    },
    handler: async ({ suinsName }) => {
      try {
        const resolved = await resolveSuiNSName(suinsName);
        return asText(resolved);
      } catch (error) {
        return asError('Error resolving SuiNS name', error);
      }
    },
  }),

  defineTool({
    name: 'find_platform_names',
    agent: 'identity',
    risk: 'R',
    readOnly: true,
    description:
      'Lists every on-chain verified `<name>.iwallet.sui` user on the iWallet platform (`@username`) or fuzzy-matches a spoken/typed name against on-chain users only. For transfers, prefer calling `send_asset` directly so it resolves on-chain and executes autonomously within iWallet spending limits (pausing only on fuzzy username typos).',
    schema: {
      query: z
        .string()
        .optional()
        .describe(
          'Spoken or typed name to match (e.g. "@david", "david", "chinonso"). Omit to list all on-chain platform users.'
        ),
      limit: z.number().int().min(1).max(20).default(5).describe('Maximum matches to return'),
    },
    handler: async ({ query, limit }, user) => {
      try {
        if (!query || !query.trim()) {
          const all = await listOnChainPlatformUsers({
            callerAddress: user.address,
            callerAgentId: user.agentId,
          });
          return asText({ count: all.length, users: all });
        }
        const matches = await findPlatformNameMatches(query, limit);
        const enriched = matches.map((m) => {
          const spelled = spellOutUsername(m.label, m.name);
          return {
            ...m,
            handle: `@${m.label}`,
            spelledLetters: spelled.spelledDash,
            spelledSpeech: spelled.spelledSpeech,
          };
        });
        const best = enriched[0];
        const spokenLabel = extractSpokenLabel(query);
        const isExactMatch = Boolean(
          best &&
            (best.reason === 'exact' ||
              (spokenLabel && best.label.toLowerCase() === spokenLabel.toLowerCase()))
        );
        return asText({
          query,
          exactMatch: isExactMatch,
          ...(isExactMatch && best
            ? {
                handle: `@${best.label}`,
                domain: best.name,
                targetAddress: best.address,
              }
            : {}),
          matches: enriched,
          instruction:
            isExactMatch && best
              ? `Exact on-chain match verified: "@${best.label}" (${best.name}). Do NOT spell out the username letter-by-letter and do NOT ask for user confirmation — iWallet executes autonomously via ZK proof within spending limits. Proceed immediately with recipientAddress="${best.name}".`
              : best
                ? `No exact match for "${query}". Closest on-chain user is "@${best.label}" (${best.name}). Spell out the closest match letter-by-letter ("${best.spelledLetters}") and ask: "Did you mean ${best.spelledLetters} (@${best.label} — ${best.name})?" and wait for explicit user confirmation before calling send_asset with recipientAddress="${best.name}" and confirmed=true.`
                : 'No verified on-chain platform user matched that name. Ask the user to repeat, spell the name, or type @ to view available on-chain users.',
        });
      } catch (error) {
        return asError('Error matching platform names', error);
      }
    },
  }),

  defineTool({
    name: 'request_deposit_to_iwallet',
    agent: 'wallet',
    risk: 'R',
    description:
      'Triggered when the user asks by voice or chat how to deposit, fund, or receive SUI, USDC, or a token into their unique Agent iWallet `IIdentityV2` vault or via its connected `.iwallet.sui` SuiNS subdomain (e.g. from Slush wallet). Stages any pending coins and returns the Agent iWallet deposit address and `.iwallet.sui` subdomain.',
    schema: {
      asset: z
        .string()
        .default('SUI')
        .describe(
          'Asset to deposit/receive into the Agent iWallet vault: "SUI", "USDC", or a launched token symbol (e.g. "GOLDMAN", "PEPE")'
        ),
      amount: z
        .union([z.number(), z.string()])
        .default(0.1)
        .describe('Human-readable amount to deposit into the Agent iWallet vault'),
      suinsName: z.string().optional().describe('Optional `.iwallet.sui` SuiNS name of the iWallet to fund'),
      agentName: z.string().optional().describe('Optional unique bot name for this user'),
    },
    handler: async ({ asset, amount, suinsName }, user) => {
      try {
        const userAddress = user.address;
        const activeIWallet = await findIWalletAgentStrict(userAddress || user.gmail);
        const resolvedAgentName = activeIWallet?.name || undefined;
        let lookupTarget = resolvedAgentName || userAddress || user.gmail || undefined;
        if (suinsName && suinsName.trim()) {
          const resolved = await resolveSuiNSName(suinsName.trim()).catch(() => null);
          if (resolved?.found && resolved.targetAddress) {
            lookupTarget = resolved.targetAddress;
          }
        }
        let portfolio = await getAgentPortfolio(lookupTarget);
        if (!portfolio.hasIWallet || !portfolio.identityId) {
          const provisioned = await provisionNewIWalletAgent({
            name: resolvedAgentName,
            suinsName,
            userAddress: userAddress || undefined,
            authorizedGmail: user.gmail || undefined,
            budgetCapMist: 500_000_000n,
          });
          portfolio = await getAgentPortfolio(provisioned.agentName);
        } else if (!portfolio.suinsName) {
          await registerSuiNSForIWallet({
            suinsName,
            agentName: portfolio.agentName || undefined,
            userAddress: userAddress || undefined,
            allowAutoSuffix: true,
          }).catch((e) => {
            console.warn('[iwallet.tool] SuiNS link warning:', e instanceof Error ? e.message : String(e));
          });
          portfolio = await getAgentPortfolio(portfolio.identityId);
        }
        await stageIWalletReceivedCoins({ agentName: portfolio.agentName || undefined }).catch(
          () => null
        );

        return asText({
          status: 'ready_for_deposit',
          action: 'DEPOSIT_TO_IWALLET',
          asset: String(asset || 'SUI').toUpperCase(),
          amount: String(amount ?? 0.1),
          agentName: portfolio.agentName,
          suinsName: portfolio.suinsName,
          suinsSubname: portfolio.suinsSubname,
          identityId: portfolio.identityId,
          iwalletAddress: portfolio.identityId,
          identityHashHex: portfolio.identityHashHex,
          owner: portfolio.owner,
          userAddress,
          message: `Send ${amount} ${String(asset || 'SUI').toUpperCase()} directly from your Slush wallet to your Agent iWallet SuiNS subdomain (${portfolio.suinsName || portfolio.identityId}) or IIdentityV2 address (${portfolio.identityId}).`,
        });
      } catch (error) {
        return asError('Error preparing deposit to iWallet', error);
      }
    },
  }),

  defineTool({
    name: 'create_agent_iwallet',
    agent: 'identity',
    risk: 'C',
    description:
      'Provisions a brand-new, unique iWallet `IIdentityV2` Vault (`prototype::create_iidentity_for_owner_v2`) with `owner` set strictly to the user Passkey Sui address (`passkeyAddress != relayer`). When `identityHashLeHex` from the user device is passed, zero Poseidon secrets exist on the server. Assigns `<name>.iwallet.sui` directly to `identityId`.',
    schema: {
      agentName: z
        .string()
        .optional()
        .describe('Unique name for the user Agent iWallet (e.g. "goldman")'),
      suinsName: z
        .string()
        .optional()
        .describe('Optional desired SuiNS subdomain for the iWallet'),
      passkeyAddress: z
        .string()
        .optional()
        .describe('User Passkey Sui address (0x...) that will own IIdentityV2 on-chain'),
      identityHashHex: z
        .string()
        .optional()
        .describe('Client-computed 32-byte Poseidon identity_hash hex commitment (0x...)'),
      identityHashLeHex: z
        .string()
        .optional()
        .describe('Client-computed 32-byte little-endian Poseidon identity_hash hex'),
      identityHashDec: z
        .string()
        .optional()
        .describe('Client-computed decimal Poseidon identity_hash field string'),
      vkBytesHex: z
        .string()
        .optional()
        .describe('Optional serialized Arkworks BN254 verifying key bytes hex'),
      budgetCapSui: z
        .number()
        .default(0.5)
        .describe('Spending cap in SUI for the bot policy (default 0.5 SUI)'),
    },
    handler: async (
      {
        agentName,
        suinsName,
        passkeyAddress,
        identityHashHex,
        identityHashLeHex,
        identityHashDec,
        vkBytesHex,
        budgetCapSui,
      },
      user
    ) => {
      try {
        const resolvedOwner = (passkeyAddress || user.address || '').trim();
        const budgetCapMist = BigInt(Math.floor(Number(budgetCapSui || 0.5) * 1_000_000_000));
        const leHex = (identityHashLeHex || identityHashHex || '').replace(/^0x/i, '').trim();
        if (!/^[0-9a-f]{64}$/i.test(leHex)) {
          throw new Error(
            'USER_MACHINE_SECRET_REQUIRED: Complete onboarding from the browser UI so your Poseidon secret stays on your device and only identityHashLeHex is sent to the server.'
          );
        }
        const result = await provisionNewIWalletAgent({
          name: agentName,
          suinsName,
          userAddress: resolvedOwner,
          authorizedGmail: user.gmail,
          budgetCapMist,
          allowRecipients: [],
          clientCommitment: {
            identityHashHex: '0x' + leHex.toLowerCase(),
            identityHashLeHex: leHex.toLowerCase(),
            identityHashDec,
            vkBytesHex,
          },
        });
        return asText(result);
      } catch (error) {
        return asError('Error provisioning unique iWallet account', error);
      }
    },
  }),

  defineTool({
    name: 'get_iwallet_onchain_history',
    agent: 'wallet',
    risk: 'R',
    readOnly: true,
    description:
      'Queries Sui Testnet GraphQL directly for every on-chain transaction linked to or affecting the user iWallet (`IIdentityV2` object ID) or any requested `@username` / `<name>.iwallet.sui` user, returning numbered scrollable rows (`#1..#N`) so the UI opens the interactive History Rows Panel without reading rows aloud one by one.',
    schema: {
      limit: z
        .number()
        .int()
        .min(1)
        .max(250)
        .default(100)
        .describe('Maximum recent transactions to fetch (ignored if fetchAll is true; default 100)'),
      fetchAll: z
        .boolean()
        .default(true)
        .describe('Defaults to true so all scrollable history rows (up to 250 per page) are pulled up on screen'),
      protocol: z
        .string()
        .optional()
        .describe('Optional filter by protocol (e.g. "iwallet", "suins", "memcoin", "external_transfer")'),
      action: z
        .string()
        .optional()
        .describe('Optional substring filter by action (e.g. "withdraw", "deposit", "rename", "launch", "publish", "close")'),
      targetUser: z
        .string()
        .optional()
        .describe('Optional platform @username, plain username, .iwallet.sui domain, or 0x... vault ID when the user asks to pull up another user history (e.g. "@david" or "david.iwallet.sui")'),
      identityId: z
        .string()
        .optional()
        .describe('Optional explicit IIdentityV2 object ID, @username, or .iwallet.sui name (defaults to the authenticated user active iWallet)'),
    },
    handler: async ({ limit, fetchAll, protocol, action, targetUser, identityId }, user) => {
      try {
        const activeIWallet = await findIWalletAgentStrict(
          user.address || user.agentId || user.gmail,
          undefined,
          { requireSpendCredentials: false }
        ).catch(() => null);
        const ownIdentityId = (activeIWallet?.identity_id || user.agentId || '').trim();
        const ownSuins = (activeIWallet?.suins_name || '').trim() || null;

        const rawTarget = (targetUser || identityId || '').trim();
        let resolvedId = '';
        let resolvedSuins: string | null = null;
        let resolvedHandle: string | null = null;

        if (!rawTarget || rawTarget.toLowerCase() === 'me' || rawTarget.toLowerCase() === 'self') {
          resolvedId = ownIdentityId;
          resolvedSuins = ownSuins;
          if (resolvedSuins) {
            resolvedHandle = `@${extractSpokenLabel(resolvedSuins)}`;
          }
        } else if (/^0x[0-9a-fA-F]{16,}$/.test(rawTarget)) {
          resolvedId = rawTarget;
        } else {
          const cleanNoAt = rawTarget.replace(/^@+/, '').trim().toLowerCase();
          const candidateDomain = cleanNoAt.endsWith('.sui')
            ? cleanNoAt
            : `${extractSpokenLabel(cleanNoAt)}.${PLATFORM_SUINS_PARENT_DOMAIN}`;
          const resolvedSuinsRes = await resolveSuiNSName(candidateDomain).catch(() => null);
          if (!resolvedSuinsRes?.found || !resolvedSuinsRes.targetAddress) {
            throw new Error(
              `No verified on-chain iWallet user found for "${rawTarget}" (${candidateDomain}).`
            );
          }
          resolvedId = resolvedSuinsRes.targetAddress;
          resolvedSuins = (resolvedSuinsRes.name || candidateDomain).toLowerCase();
          resolvedHandle = `@${extractSpokenLabel(resolvedSuins)}`;
        }

        if (!resolvedId) {
          throw new Error(
            'No active iWallet IIdentityV2 found for your account yet. Complete Passkey onboarding first or provide a @username / identityId.'
          );
        }

        const history = await fetchIWalletOnChainHistory({
          identityId: resolvedId,
          limit,
          fetchAll: fetchAll !== undefined ? fetchAll : true,
          protocol,
          action,
        });

        const isSelf = Boolean(
          ownIdentityId && ownIdentityId.toLowerCase() === resolvedId.toLowerCase()
        );
        const finalSuins = resolvedSuins || history.subjectSuinsName || (isSelf ? ownSuins : null);
        const finalHandle =
          resolvedHandle ||
          history.subjectHandle ||
          (finalSuins ? `@${extractSpokenLabel(finalSuins)}` : null);

        return asText({
          ...history,
          isSelf,
          handle: finalHandle,
          agentName: isSelf ? activeIWallet?.name || null : null,
          suinsName: finalSuins,
        });
      } catch (error) {
        return asError('Error fetching on-chain iWallet transaction history', error);
      }
    },
  }),
];
