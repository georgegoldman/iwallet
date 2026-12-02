import { z } from 'zod';
import {
  fetchActivePolicyFromChain,
  findIWalletAgentStrict,
  getAgentPortfolio,
  client,
} from '../../index.js';
import {
  getLatestPolicyFromDb,
  getLatestLaunchedToken,
  getAllLaunchedTokens,
  getAllProtocolObjects,
  savePolicyToDb,
  getTradesForTunnel,
  getRecentAssetTransfers,
  getIWalletAgentsForUser,
} from '../../db.js';
import {
  getUserAgentVoiceIdentity,
  getUserRecordByAddressOrEmail,
  isAgentCallNameAvailable,
  saveUserAgentVoiceIdentity,
} from '../../user_data.js';
import { defineTool, asText, asError, type McpToolDefinition } from './types.js';

export const PROFILE_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'get_saved_objects',
    agent: 'launchpad',
    risk: 'R',
    readOnly: true,
    description:
      'Queries the database for all saved Object IDs (active AgentPolicy Seal, Launchpad Package ID, Cetus Config IDs, and all launched tokens with their BondingCurveTunnel IDs, CoinTypes, TreasuryCaps, and GraduationVault IDs).',
    schema: {
      tokenSymbol: z
        .string()
        .optional()
        .describe('Optional token ticker symbol to filter by (e.g., GOLDMAN)'),
    },
    handler: async ({ tokenSymbol }, user) => {
      const connectedUser = user.address;
      const onChainPolicy = await fetchActivePolicyFromChain(connectedUser || undefined);
      const activePolicyId = onChainPolicy?.policyObjectId || null;
      const protocolObjects = await getAllProtocolObjects();
      const latestToken =
        (await getLatestLaunchedToken(tokenSymbol, connectedUser || undefined)) || null;
      const allTokens = await getAllLaunchedTokens(connectedUser);

      return asText({
        activePolicyObjectId: activePolicyId,
        onChainPolicy,
        protocolObjects,
        latestMatchingToken: latestToken,
        allLaunchedTokens: allTokens,
      });
    },
  }),

  defineTool({
    name: 'get_token_market_feed',
    agent: 'launchpad',
    risk: 'R',
    readOnly: true,
    description:
      'Returns the live multi-agent bonding curve market feed for all launched tokens (or a specific tokenSymbol), including real-time SUI reserves, token supply reserves, spot price, 500 SUI Cetus graduation progress %, trade history, and copy-ready MCP call payloads.',
    schema: {
      tokenSymbol: z
        .string()
        .optional()
        .describe('Optional token ticker symbol to filter by (e.g., GOLDMAN)'),
    },
    handler: async ({ tokenSymbol }, user) => {
      const connectedUser = user.address;
      const tokens = tokenSymbol
        ? [await getLatestLaunchedToken(tokenSymbol, connectedUser || undefined)].filter(Boolean)
        : await getAllLaunchedTokens(connectedUser);
      const feed = await Promise.all(
        tokens.map(async (tok) => {
          if (!tok) return null;
          let reserveSuiMist = '100000000';
          let reserveTokensRaw = '1000000000000000';
          let isGraduated = tok.status === 'GRADUATED_VAULT' || tok.status === 'CETUS_LIVE';

          if (tok.tunnel_object_id) {
            try {
              const obj = await client.getObject({
                objectId: tok.tunnel_object_id,
                include: { json: true },
              });
              const fields = (obj.object?.json as Record<string, any>) || {};
              if (fields.locked_sui !== undefined) {
                reserveSuiMist = String(fields.locked_sui?.value ?? fields.locked_sui);
              }
              if (fields.locked_tokens !== undefined) {
                reserveTokensRaw = String(fields.locked_tokens?.value ?? fields.locked_tokens);
              }
              if (fields.is_graduated !== undefined) {
                isGraduated = Boolean(fields.is_graduated);
              }
            } catch {
              const trades = await getTradesForTunnel(tok.tunnel_object_id);
              const last = trades[trades.length - 1];
              if (last) {
                reserveSuiMist = last.reserve_sui_mist;
                reserveTokensRaw = last.reserve_token_raw;
              }
            }
          }

          const reserveSui = Number(reserveSuiMist) / 1_000_000_000;
          const reserveTokens = Math.max(1e-9, Number(reserveTokensRaw) / 1_000_000_000);
          const spotPriceSui = reserveSui / reserveTokens;
          const marketCapSui = spotPriceSui * 1_000_000;
          const graduationProgressPct = Math.min(100, (reserveSui / 500) * 100);
          const trades = tok.tunnel_object_id ? await getTradesForTunnel(tok.tunnel_object_id) : [];

          return {
            symbol: tok.token_symbol,
            name: tok.token_name,
            status: tok.status,
            coinType: tok.coin_type,
            tunnelObjectId: tok.tunnel_object_id,
            graduationVaultId: tok.graduation_vault_id,
            cetusPoolId: tok.cetus_pool_id,
            reserveSui,
            reserveSuiMist,
            reserveTokens,
            spotPriceSui,
            marketCapSui,
            graduationTargetSui: 500,
            graduationProgressPct: Number(graduationProgressPct.toFixed(4)),
            isGraduated,
            trades,
            agentTradeSpec: {
              mcpBuyTool: 'buy_from_curve',
              mcpBuyArgs: {
                tokenSymbol: tok.token_symbol,
                tunnelObjectId: tok.tunnel_object_id,
                coinType: tok.coin_type,
                suiAmountMist: '50000000',
              },
              mcpSellTool: 'sell_to_curve',
              mcpSellArgs: {
                tokenSymbol: tok.token_symbol,
                tunnelObjectId: tok.tunnel_object_id,
                coinType: tok.coin_type,
              },
            },
          };
        })
      );

      return asText({
        count: feed.filter(Boolean).length,
        tokens: feed.filter(Boolean),
      });
    },
  }),

  defineTool({
    name: 'save_object_id',
    agent: 'launchpad',
    risk: 'S',
    description:
      'Saves or updates an important Sui Object ID in the database (e.g., policy_object_id) so the agent can pull it automatically when needed.',
    schema: {
      key: z
        .string()
        .describe(
          'Key name (e.g. policy_object_id, launchpad_package_id, cetus_global_config_id, cetus_pools_id)'
        ),
      objectId: z.string().describe('The 0x... Sui Object ID to store'),
      description: z.string().optional().describe('Optional description of the object'),
    },
    handler: async ({ key, objectId }, user) => {
      try {
        if (key !== 'policy_object_id' && key !== 'agent_policy_id') {
          throw new Error(
            'Forbidden: protocol-level object IDs are managed by the platform, not by agent tools.'
          );
        }
        const verified = await fetchActivePolicyFromChain(user.address, objectId.trim());
        if (
          !verified ||
          verified.policyObjectId.toLowerCase() !== objectId.trim().toLowerCase()
        ) {
          throw new Error(
            'That policy object was not created by your account, so it cannot be saved.'
          );
        }
        await savePolicyToDb(
          user.address,
          verified.policyObjectId,
          verified.maxSuiExposure,
          verified.txDigest || 'verified_on_chain'
        );
        return asText({ ok: true, key, objectId: verified.policyObjectId });
      } catch (error) {
        return asError('Error saving object ID', error);
      }
    },
  }),

  defineTool({
    name: 'get_wallet_balance',
    agent: 'wallet',
    risk: 'R',
    legacy: true,
    readOnly: true,
    description:
      'Fetches the live on-chain balance of the connected user Agent iWallet (`IIdentityV2`) directly from the Sui blockchain.',
    schema: {
      address: z.string().optional().describe('0x address; defaults to the connected user'),
    },
    handler: async (_args, user) => {
      try {
        const target = user.agentId || user.address || user.gmail;
        if (!target) {
          throw new Error('Sign in with Google first to inspect your wallet balance.');
        }
        const portfolio = await getAgentPortfolio(target);
        return asText({
          hasIWallet: portfolio.hasIWallet,
          identityId: portfolio.identityId,
          iwalletAddress: portfolio.iwalletAddress,
          suinsName: portfolio.suinsName,
          sui: portfolio.sui,
          usdc: portfolio.usdc,
          tokens: portfolio.tokens,
          ...(portfolio.hasIWallet ? {} : { message: portfolio.message }),
        });
      } catch (error) {
        return asError('Error fetching wallet balance', error);
      }
    },
  }),

  defineTool({
    name: 'get_my_profile',
    agent: 'identity',
    risk: 'R',
    readOnly: true,
    description:
      'Returns everything the platform knows about the connected user: Gmail owner identity, Agent iWallet (`IIdentityV2`), `.iwallet.sui` SuiNS subdomain, agent call name and pronunciation, active policy, live on-chain balances and recent transfers.',
    schema: {
      addressOrGmail: z
        .string()
        .optional()
        .describe('0x address or Gmail; defaults to the connected user'),
    },
    handler: async ({ addressOrGmail: _ignored }, user) => {
      try {
        const q = user.address || user.gmail;
        const record =
          (user.address ? await getUserRecordByAddressOrEmail(user.address) : null) ||
          (user.gmail ? await getUserRecordByAddressOrEmail(user.gmail) : null);
        const addr = record?.user_address || user.address;
        const voice = await getUserAgentVoiceIdentity(addr, record?.gmail_email || user.gmail);
        const portfolio = (addr || user.agentId) ? await getAgentPortfolio(user.agentId || addr).catch(() => null) : null;
        return asText({
          userAddress: addr || portfolio?.identityId || '',
          passkeyOwnerAddress: portfolio?.owner || addr || null,
          record: record
            ? {
                gmail: record.gmail_email,
                iwalletAgentName: record.iwallet_agent_name,
                iwalletIdentityId: record.iwallet_identity_id,
                iwalletSuinsName: record.iwallet_suins_name,
                maxBudgetSui: record.max_budget_sui,
              }
            : null,
          agentCallName: voice.callName || null,
          agentPronunciation: voice.pronunciation || null,
          agents: addr ? await getIWalletAgentsForUser(addr) : [],
          activePolicyId: (await getLatestPolicyFromDb(addr)) || null,
          balances: portfolio
            ? {
                identityId: portfolio.identityId,
                suinsName: portfolio.suinsName,
                sui: portfolio.sui,
                usdc: portfolio.usdc,
                tokens: portfolio.tokens,
              }
            : null,
          recentTransfers: await getRecentAssetTransfers(5, addr),
        });
      } catch (error) {
        return asError('Error reading profile', error);
      }
    },
  }),

  defineTool({
    name: 'get_recent_transfers',
    agent: 'wallet',
    risk: 'R',
    legacy: true,
    readOnly: true,
    description:
      'Lists the most recent SUI/USDC/token transfers sent or received by the agent iWallet, optionally filtered by an address or SuiNS identity.',
    schema: {
      limit: z.number().int().min(1).max(50).default(10),
      identityOrAddress: z.string().optional().describe('Optional 0x address or name to filter by'),
    },
    handler: async ({ limit }, user) => {
      try {
        const own = await findIWalletAgentStrict(
          user.agentId || user.address || user.gmail,
          undefined,
          { requireSpendCredentials: false }
        );
        const rows = [
          ...(user.address ? await getRecentAssetTransfers(limit, user.address) : []),
          ...(own?.identity_id ? await getRecentAssetTransfers(limit, own.identity_id) : []),
        ];
        const byId = new Map(rows.map((r) => [r.id, r]));
        return asText([...byId.values()].sort((a, b) => b.id - a.id).slice(0, limit));
      } catch (error) {
        return asError('Error reading transfers', error);
      }
    },
  }),

  defineTool({
    name: 'set_agent_call_name',
    agent: 'identity',
    risk: 'S',
    description:
      'Updates how the user pronounces their unified agent & iWallet name (or claims one if not yet set). Unified names map 1-to-1 with <name>.iwallet.sui.',
    schema: {
      callName: z.string().describe('The unique unified name of the user agent / iWallet'),
      pronunciation: z.string().optional().describe('Optional phonetic spelling, e.g. "Chin-eh-doo"'),
      address: z.string().optional().describe('User 0x address; defaults to the connected user'),
      gmail: z.string().optional().describe('Optional Gmail of the user'),
    },
    handler: async ({ callName, pronunciation }, user) => {
      try {
        const addr = user.address;
        const check = await isAgentCallNameAvailable(callName, addr, user.gmail);
        if (!check.available) return asText({ saved: false, reason: check.reason });
        await saveUserAgentVoiceIdentity(
          addr,
          user.gmail,
          callName,
          pronunciation || callName
        );
        return asText({
          saved: true,
          agentCallName: callName.trim(),
          agentPronunciation: (pronunciation || callName).trim(),
        });
      } catch (error) {
        return asError('Error saving agent call name', error);
      }
    },
  }),

  defineTool({
    name: 'check_agent_call_name_available',
    agent: 'identity',
    risk: 'R',
    readOnly: true,
    description:
      'Checks whether a unified Agent & iWallet name (<name>.iwallet.sui) is free both in database records and on-chain SuiNS Testnet.',
    schema: {
      callName: z.string(),
      address: z.string().optional(),
      gmail: z.string().optional(),
    },
    handler: async ({ callName }, user) => {
      try {
        return asText(await isAgentCallNameAvailable(callName, user.address, user.gmail));
      } catch (error) {
        return asError('Error checking call name', error);
      }
    },
  }),
];
