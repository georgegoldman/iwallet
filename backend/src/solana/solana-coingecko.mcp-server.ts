import '../bootstrap-env.js';
import dns from 'node:dns';
import { pathToFileURL } from 'node:url';
dns.setDefaultResultOrder('ipv4first');

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { CoinGeckoAnalystService } from './coingecko-analyst.service.js';
import { SolanaGuardService } from './solana-guard.service.js';
import { SolanaPtbService, type SolanaPtbLegInput } from './solana-ptb.service.js';
import { SolanaVaultService } from './solana-vault.service.js';
import { SquadsTreasuryService } from './squads-treasury.service.js';

export const SOLANA_COINGECKO_MCP_SERVER_NAME = 'iwallet-solana-coingecko-mcp';

function jsonResult(payload: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
  };
}

function errorResult(label: string, err: unknown) {
  return {
    content: [
      {
        type: 'text' as const,
        text: `${label}: ${err instanceof Error ? err.message : String(err)}`,
      },
    ],
    isError: true,
  };
}

/**
 * Isolated Layer 4 Solana + CoinGecko MCP Server (`iwallet-solana-coingecko-mcp`).
 * Zero entanglement with Sui MCP servers. Run standalone via `pnpm --dir backend run mcp:solana`.
 */
export function createSolanaCoinGeckoMcpServer(): McpServer {
  const coingecko = new CoinGeckoAnalystService();
  const guard = new SolanaGuardService(coingecko);
  const ptb = new SolanaPtbService(coingecko, guard);
  const vault = new SolanaVaultService(coingecko);
  const squads = new SquadsTreasuryService(coingecko, guard);

  const server = new McpServer({
    name: SOLANA_COINGECKO_MCP_SERVER_NAME,
    version: '1.0.0',
  });

  server.registerTool(
    'solana_coingecko_due_diligence',
    {
      title: 'Solana Token Due-Diligence & Rug Shield (Direct CoinGecko API via iWallet MCP)',
      description:
        'Audit any Solana SPL or Token-2022 token/ticker (e.g. SOL, JitoSOL, JUP, BONK, WIF, or long-tail mint) using direct CoinGecko REST API wrapped in iWallet MCP plus Solana RPC Token-2022 extension checks: price history (24h/7d/30d/ATH with daily DEX OHLCV fallback for unlisted mints), DEX liquidity, GT security score, mint/freeze/permanentDelegate/transferHook/transferFee flags, top-10 holders, same-category comparables, source-linked memo, and deterministic ALLOW/CAUTION/BLOCK verdict.',
      inputSchema: {
        token: z.string().describe('Solana token symbol (e.g. SOL, JitoSOL, JUP, BONK, WIF) or base58 SPL/Token-2022 mint'),
        minLiquidityUsd: z.number().optional().describe('Override min DEX reserve USD (default 25000)'),
        maxTop10HolderPct: z.number().optional().describe('Override max top-10 holder % (default 55)'),
      },
    },
    async (args) => {
      try {
        const res = await guard.runTokenDueDiligence(args.token, {
          ...(args.minLiquidityUsd !== undefined ? { minLiquidityUsd: args.minLiquidityUsd } : {}),
          ...(args.maxTop10HolderPct !== undefined
            ? { maxTop10HolderPct: args.maxTop10HolderPct }
            : {}),
        });
        return jsonResult(res);
      } catch (err) {
        return errorResult('solana_coingecko_due_diligence failed', err);
      }
    }
  );

  server.registerTool(
    'solana_coingecko_price_guard',
    {
      title: 'Agent Trade Price-Sanity & Rug Guard (Jupiter vs CoinGecko)',
      description:
        'Compares a live Jupiter swap quote (or caller-supplied quote) against CoinGecko authoritative market prices and runs full output-token rug checks. Deterministically BLOCKS excessive slippage or risky tokens.',
      inputSchema: {
        inputToken: z.string().describe('Input token symbol or SPL mint (e.g. SOL, USDC)'),
        outputToken: z.string().describe('Output token symbol or SPL mint (e.g. JUP, BONK, WIF)'),
        amountIn: z.number().positive().describe('Amount of input token in human units'),
        quotedOutputAmount: z
          .number()
          .optional()
          .describe('Optional external swap quote output amount to validate against CoinGecko'),
        maxPriceDeviationBps: z
          .number()
          .optional()
          .describe('Max allowed negative price deviation vs CoinGecko in bps (default 200 = 2.0%)'),
        simulatedBadQuotePct: z
          .number()
          .optional()
          .describe('Optional stress-test simulation: force a quote X% worse than CoinGecko'),
      },
    },
    async (args) => {
      try {
        const res = await guard.checkAgentTradePriceSanity({
          inputToken: args.inputToken,
          outputToken: args.outputToken,
          amountIn: args.amountIn,
          quotedOutputAmount: args.quotedOutputAmount,
          simulatedBadQuotePct: args.simulatedBadQuotePct,
          policy:
            args.maxPriceDeviationBps !== undefined
              ? { maxPriceDeviationBps: args.maxPriceDeviationBps }
              : undefined,
        });
        return jsonResult(res);
      } catch (err) {
        return errorResult('solana_coingecko_price_guard failed', err);
      }
    }
  );

  server.registerTool(
    'solana_guarded_swap',
    {
      title: 'CoinGecko-Guarded Solana Jupiter Swap (Solana Agent Kit Plugin)',
      description:
        'Executes a Solana Jupiter swap gated by CoinGecko Pre-Execution Price Guard (default 1.5% max spread). Hard-blocks bad quotes or rug tokens before building/signing; builds real Jupiter VersionedTransaction on ALLOW.',
      inputSchema: {
        inputToken: z.string().describe('Input Solana token symbol or SPL mint (e.g. SOL)'),
        outputToken: z.string().describe('Output Solana token symbol or SPL mint (e.g. USDC, JUP)'),
        amountIn: z.number().positive().describe('Amount of input token in human units'),
        userPublicKey: z.string().optional().describe('Optional Solana wallet pubkey for Jupiter swap transaction'),
        maxDeviationPct: z.number().optional().describe('Optional max spread % override (default 1.5%)'),
        simulatedBadQuotePct: z.number().optional().describe('Optional bad-quote simulation % to demonstrate BLOCK'),
        execute: z.boolean().optional().describe('Execute/attest on-chain if guard returns ALLOW'),
      },
    },
    async (args) => {
      try {
        const relayer = vault.getRelayerKeypair();
        return jsonResult(
          await guard.executeGuardedSolanaSwap({
            inputToken: args.inputToken,
            outputToken: args.outputToken,
            amountIn: args.amountIn,
            userPublicKey: args.userPublicKey || relayer?.publicKey.toBase58(),
            simulatedBadQuotePct: args.simulatedBadQuotePct,
            policy:
              typeof args.maxDeviationPct === 'number' && args.maxDeviationPct > 0
                ? { maxPriceDeviationBps: Math.round(args.maxDeviationPct * 100) }
                : undefined,
            cluster: vault.getCluster(),
            execute: Boolean(args.execute),
            connection: vault.getConnection(),
            signerKeypair: relayer,
          })
        );
      } catch (err) {
        return errorResult('solana_guarded_swap failed', err);
      }
    }
  );

  server.registerTool(
    'solana_coingecko_why_moved',
    {
      title: 'Why Did It Move? Grounded Solana Market Explainer',
      description:
        'Explains 24h price action for a Solana token using CoinGecko AI Coin Insights, 24h category sector moves, new-pool activity, DEX pool buy/sell orderflow, volume-to-liquidity turnover, OHLCV volatility, and top gainers/losers, with inline clickable source links.',
      inputSchema: {
        token: z.string().describe('Solana token symbol or SPL mint address'),
      },
    },
    async (args) => {
      try {
        return jsonResult(await guard.explainTokenMove(args.token));
      } catch (err) {
        return errorResult('solana_coingecko_why_moved failed', err);
      }
    }
  );

  server.registerTool(
    'solana_coingecko_pool_scout',
    {
      title: 'Solana New & Trending Pool Scout (CoinGecko Megafilter)',
      description:
        'Screens Solana pools via CoinGecko Analyst Megafilter, checks Solana RPC mint/freeze authority and Token-2022 extensions, inspects CoinGecko recent pool trades for wash-trading, and returns passed pools plus every dropped pool with its exact rejection reason.',
      inputSchema: {
        minReserveUsd: z.number().optional().describe('Minimum pool liquidity USD (default 25000)'),
        minVolume24hUsd: z.number().optional().describe('Minimum 24h volume USD (default 10000)'),
        onlyNew: z.boolean().optional().describe('Prioritize newly created Solana pools'),
        dropActiveMintAuthority: z
          .boolean()
          .optional()
          .describe('Drop pools whose base token still has an active mint authority on Solana RPC (default true)'),
        dropActiveFreezeAuthority: z
          .boolean()
          .optional()
          .describe('Drop pools whose base token still has an active freeze authority (default true)'),
        checkRecentTrades: z
          .boolean()
          .optional()
          .describe('Inspect CoinGecko recent pool trades to detect single-wallet wash-trading (default true)'),
      },
    },
    async (args) => {
      try {
        return jsonResult(await guard.scoutNewSolanaPools(args));
      } catch (err) {
        return errorResult('solana_coingecko_pool_scout failed', err);
      }
    }
  );

  server.registerTool(
    'solana_treasury_audit',
    {
      title: 'Solana Wallet / Vault Treasury Audit',
      description:
        'Reads live SOL and SPL balances from Solana RPC, values all holdings with CoinGecko API, and flags single-token concentration or low stablecoin runway.',
      inputSchema: {
        address: z.string().describe('Solana base58 wallet or Vault Treasury PDA address'),
        cluster: z.enum(['devnet', 'mainnet-beta']).optional(),
      },
    },
    async (args) => {
      try {
        return jsonResult(
          await guard.auditSolanaTreasury(args.address, args.cluster || vault.getCluster())
        );
      } catch (err) {
        return errorResult('solana_treasury_audit failed', err);
      }
    }
  );

  server.registerTool(
    'solana_squads_treasury',
    {
      title: 'Squads V4 Multisig Treasury Rebalance & Liquidity Sizing',
      description:
        'Audits a Squads V4 multisig or Solana treasury via @sqds/multisig + CoinGecko API, sizes rebalance trades against Solana DEX pool reserves, and drafts unsigned Squads V4 vaultTransactionCreate + proposalCreate proposals.',
      inputSchema: {
        targetAddress: z.string().optional().describe('Base58 Squads V4 Multisig PDA or treasury address'),
        cluster: z.enum(['devnet', 'mainnet-beta']).optional(),
        rebalanceUsd: z.number().optional().describe('Optional explicit USD rebalance amount'),
      },
    },
    async (args) => {
      try {
        return jsonResult(
          await squads.auditAndDraftRebalanceProposal({
            targetAddress: args.targetAddress,
            cluster: args.cluster,
            rebalanceUsd: args.rebalanceUsd,
            forceDraft: true,
          })
        );
      } catch (err) {
        return errorResult('solana_squads_treasury failed', err);
      }
    }
  );

  server.registerTool(
    'solana_get_zk_vault',
    {
      title: 'Inspect Solana BN254 Groth16 ZK Vault PDA',
      description:
        'Fetches live on-chain VaultState (owner, Poseidon identity_hash, max per-tx cap, rolling 24h daily cap, paused status, tx count) and Treasury PDA balance priced in USD via CoinGecko.',
      inputSchema: {
        ownerAddress: z.string().describe('Solana owner wallet base58 public key'),
      },
    },
    async (args) => {
      try {
        return jsonResult(await vault.getVaultByOwner(args.ownerAddress));
      } catch (err) {
        return errorResult('solana_get_zk_vault failed', err);
      }
    }
  );

  server.registerTool(
    'solana_execute_atomic_ptb',
    {
      title: 'Solana Atomic Programmable Transaction Block (PTB) Router & Cost Optimizer',
      description:
        'Composes, CoinGecko-guards, simulates, optimizes (ceil(CU * 1.1) + dynamic writable-account priority fees), and builds atomic multi-step Solana PTBs with dynamic BalanceDelta / ReturnData output piping and on-chain Pinocchio PolicyConfig guardrails (V1 4KB or V0 + ALT fallback).',
      inputSchema: {
        action: z
          .enum(['build_and_simulate', 'inspect_policy', 'init_policy', 'update_policy'])
          .optional(),
        authority: z.string().describe('Base58 Solana authority wallet public key'),
        cluster: z.enum(['devnet', 'mainnet-beta']).optional(),
        preferV1: z.boolean().optional(),
        maxSpendCap: z.union([z.string(), z.number()]).optional(),
        paused: z.boolean().optional(),
        whitelistedPrograms: z.array(z.string()).optional(),
        legs: z.array(z.any()).optional(),
      },
    },
    async (args) => {
      try {
        const action = args.action || 'build_and_simulate';
        const cluster = args.cluster === 'mainnet-beta' ? 'mainnet-beta' : 'devnet';
        if (action === 'inspect_policy') {
          return jsonResult(await ptb.inspectPolicy({ authority: args.authority, cluster }));
        }
        if (action === 'init_policy' || action === 'update_policy') {
          return jsonResult(
            await ptb.buildPolicyTransaction({
              action: action === 'init_policy' ? 'init' : 'update',
              authority: args.authority,
              maxSpendCap: args.maxSpendCap ?? '1000000000',
              paused: Boolean(args.paused),
              whitelistedPrograms: args.whitelistedPrograms,
              cluster,
            })
          );
        }
        return jsonResult(
          await ptb.buildAndSimulatePtb({
            authority: args.authority,
            cluster,
            preferV1: args.preferV1,
            legs: (args.legs || []) as SolanaPtbLegInput[],
          })
        );
      } catch (err) {
        return errorResult('solana_execute_atomic_ptb failed', err);
      }
    }
  );

  server.registerResource(
    'solana-rail-status',
    'solana://iwallet/status',
    {
      title: 'iWallet Solana Rail & CoinGecko API Status',
      description: 'Live Solana Devnet program ID, ZK circuit spec, and CoinGecko Analyst API attribution.',
      mimeType: 'application/json',
    },
    async () => ({
      contents: [
        {
          uri: 'solana://iwallet/status',
          mimeType: 'application/json',
          text: JSON.stringify(await vault.getRailStatus(), null, 2),
        },
      ],
    })
  );

  return server;
}

const isDirectEntrypoint =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectEntrypoint) {
  const server = createSolanaCoinGeckoMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[MCP] ${SOLANA_COINGECKO_MCP_SERVER_NAME} running on stdio`);
}
