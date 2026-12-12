import '../bootstrap-env.js';
import dns from 'node:dns';
import { pathToFileURL } from 'node:url';
dns.setDefaultResultOrder('ipv4first');

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { CoinGeckoAnalystService } from './coingecko-analyst.service.js';
import { SolanaGuardService } from './solana-guard.service.js';
import { SolanaVaultService } from './solana-vault.service.js';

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
  const vault = new SolanaVaultService(coingecko);

  const server = new McpServer({
    name: SOLANA_COINGECKO_MCP_SERVER_NAME,
    version: '1.0.0',
  });

  server.registerTool(
    'solana_coingecko_due_diligence',
    {
      title: 'Solana Token Due-Diligence & Rug Shield (CoinGecko API)',
      description:
        'Audit any Solana SPL token or ticker using CoinGecko Onchain API (price, DEX liquidity, GT security score, mint/freeze authority, top-10 holder concentration, 24h OHLCV volatility) with deterministic ALLOW/CAUTION/BLOCK verdict and endpoint citations.',
      inputSchema: {
        token: z.string().describe('Solana token symbol (e.g. SOL, JUP, BONK, WIF) or base58 SPL mint'),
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
    'solana_coingecko_why_moved',
    {
      title: 'Why Did It Move? Grounded Solana Market Explainer',
      description:
        'Explains 24h price action for a Solana token using CoinGecko spot change, DEX pool buy/sell orderflow, volume-to-liquidity turnover, OHLCV volatility, categories, and Analyst top gainers/losers.',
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
        'Screens Solana pools via CoinGecko Analyst Megafilter and filters out thin liquidity, low activity, and zero-sell honeypots.',
      inputSchema: {
        minReserveUsd: z.number().optional().describe('Minimum pool liquidity USD (default 25000)'),
        minVolume24hUsd: z.number().optional().describe('Minimum 24h volume USD (default 10000)'),
        onlyNew: z.boolean().optional().describe('Prioritize newly created Solana pools'),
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
