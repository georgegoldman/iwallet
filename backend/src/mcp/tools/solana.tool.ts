import { z } from 'zod';
import { currentExecutionContext } from '../../auth/user-context.js';
import { CoinGeckoAnalystService } from '../../solana/coingecko-analyst.service.js';
import { SolanaGuardService } from '../../solana/solana-guard.service.js';
import {
  SolanaVaultService,
  resolveBoundSolanaOwnerForUser,
} from '../../solana/solana-vault.service.js';
import { asError, asText, defineTool, type McpToolDefinition } from './types.js';

function resolveActiveUserSolanaOwner(): string | null {
  const ctx = currentExecutionContext();
  const user = ctx?.user;
  if (!user) return null;
  return resolveBoundSolanaOwnerForUser([
    user.gmail,
    user.address,
    user.agentId,
    user.sub,
    ctx.vaultId,
  ]);
}

let cachedServices: {
  coingecko: CoinGeckoAnalystService;
  guard: SolanaGuardService;
  vault: SolanaVaultService;
} | null = null;

function getSolanaServices() {
  if (!cachedServices) {
    const coingecko = new CoinGeckoAnalystService();
    const guard = new SolanaGuardService(coingecko);
    const vault = new SolanaVaultService(coingecko);
    cachedServices = { coingecko, guard, vault };
  }
  return cachedServices;
}

/**
 * Isolated Solana Rail + CoinGecko Analyst MCP Tools (`agent: 'solana'`, `mcpServer: 'solana-coingecko'`).
 * Zero Sui entanglement: every call delegates exclusively to `backend/src/solana/*`.
 */
export const SOLANA_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'solana_coingecko_due_diligence',
    title: 'Solana Token Due-Diligence & Rug Shield (CoinGecko API)',
    agent: 'solana',
    mcpServer: 'solana-coingecko',
    risk: 'R',
    readOnly: true,
    description:
      'Due-diligence & rug-shield agent for any Solana SPL token or ticker (e.g. SOL, JUP, BONK, WIF, RAY, ORCA, or mint address) via CoinGecko Analyst API: gathers price history (24h/7d/30d/ATH), Solana DEX pool liquidity, top-10 holder concentration, GeckoTerminal security score & mint/freeze flags, and same-category comparables, returning a short source-linked memo where every figure links to the CoinGecko/GeckoTerminal data behind it plus a deterministic ALLOW/CAUTION/BLOCK verdict.',
    schema: {
      token: z.string().describe('Solana token symbol (e.g. SOL, JUP, BONK, WIF) or base58 SPL mint address'),
      minLiquidityUsd: z.number().optional().describe('Override min Solana DEX liquidity USD (default 25000)'),
      maxTop10HolderPct: z.number().optional().describe('Override max top-10 holder percentage (default 55)'),
    },
    handler: async (args) => {
      try {
        const { guard } = getSolanaServices();
        const res = await guard.runTokenDueDiligence(args.token, {
          ...(typeof args.minLiquidityUsd === 'number' && args.minLiquidityUsd > 0
            ? { minLiquidityUsd: args.minLiquidityUsd }
            : {}),
          ...(typeof args.maxTop10HolderPct === 'number' &&
          args.maxTop10HolderPct > 0 &&
          args.maxTop10HolderPct <= 100
            ? { maxTop10HolderPct: args.maxTop10HolderPct }
            : {}),
        });
        return asText(res);
      } catch (err) {
        return asError('solana_coingecko_due_diligence failed', err);
      }
    },
  }),

  defineTool({
    name: 'solana_coingecko_price_guard',
    title: 'Solana Trade Price-Sanity & Rug Guard (Jupiter vs CoinGecko)',
    agent: 'solana',
    mcpServer: 'solana-coingecko',
    risk: 'R',
    readOnly: true,
    description:
      'Deterministic price-sanity and rug-shield check for Solana agent trades: compares a live Jupiter quote (or simulated/external quote) against CoinGecko market price and blocks trades with excessive slippage or critical rug risks.',
    schema: {
      inputToken: z.string().describe('Input token symbol or SPL mint (e.g. SOL, USDC)'),
      outputToken: z.string().describe('Output token symbol or SPL mint (e.g. JUP, BONK, WIF)'),
      amountIn: z.number().positive().describe('Amount of input token in human units'),
      quotedOutputAmount: z
        .number()
        .optional()
        .describe('Omit to fetch a live Jupiter quote automatically; only set a positive number for an external quote'),
      maxPriceDeviationBps: z.number().optional().describe('Max negative deviation vs CoinGecko in bps (default 200 = 2.0%)'),
      simulatedBadQuotePct: z.number().optional().describe('Optional stress test: simulate a quote X% worse than CoinGecko'),
    },
    handler: async (args) => {
      try {
        const { guard } = getSolanaServices();
        const res = await guard.checkAgentTradePriceSanity({
          inputToken: args.inputToken,
          outputToken: args.outputToken,
          amountIn: args.amountIn,
          quotedOutputAmount:
            typeof args.quotedOutputAmount === 'number' && args.quotedOutputAmount > 0
              ? args.quotedOutputAmount
              : undefined,
          simulatedBadQuotePct:
            typeof args.simulatedBadQuotePct === 'number' && args.simulatedBadQuotePct > 0
              ? args.simulatedBadQuotePct
              : undefined,
          policy:
            typeof args.maxPriceDeviationBps === 'number' && args.maxPriceDeviationBps > 0
              ? { maxPriceDeviationBps: args.maxPriceDeviationBps }
              : undefined,
        });
        return asText(res);
      } catch (err) {
        return asError('solana_coingecko_price_guard failed', err);
      }
    },
  }),

  defineTool({
    name: 'solana_coingecko_why_moved',
    title: 'Why Did It Move? Grounded Solana Explainer (CoinGecko API)',
    agent: 'solana',
    mcpServer: 'solana-coingecko',
    risk: 'R',
    readOnly: true,
    description:
      'Explain why a Solana token moved over the last 24h using CoinGecko spot change, DEX pool buy/sell counts, volume-to-liquidity turnover, OHLCV volatility, categories, and Analyst Top Gainers/Losers.',
    schema: {
      token: z.string().describe('Solana token ticker or SPL mint address'),
    },
    handler: async (args) => {
      try {
        const { guard } = getSolanaServices();
        return asText(await guard.explainTokenMove(args.token));
      } catch (err) {
        return asError('solana_coingecko_why_moved failed', err);
      }
    },
  }),

  defineTool({
    name: 'solana_coingecko_pool_scout',
    title: 'Solana Pool Scout (CoinGecko Analyst Megafilter)',
    agent: 'solana',
    mcpServer: 'solana-coingecko',
    risk: 'R',
    readOnly: true,
    description:
      'Screen Solana DEX pools via CoinGecko Analyst Megafilter and automatically filter out thin liquidity, low tx activity, and zero-sell honeypots.',
    schema: {
      minReserveUsd: z.number().optional().describe('Minimum pool reserve USD (default 25000)'),
      minVolume24hUsd: z.number().optional().describe('Minimum 24h pool volume USD (default 10000)'),
      onlyNew: z.boolean().optional().describe('Set true to prioritize newly launched Solana pools'),
    },
    handler: async (args) => {
      try {
        const { guard } = getSolanaServices();
        return asText(
          await guard.scoutNewSolanaPools({
            ...(typeof args.minReserveUsd === 'number' && args.minReserveUsd > 0
              ? { minReserveUsd: args.minReserveUsd }
              : {}),
            ...(typeof args.minVolume24hUsd === 'number' && args.minVolume24hUsd > 0
              ? { minVolume24hUsd: args.minVolume24hUsd }
              : {}),
            ...(typeof args.onlyNew === 'boolean' ? { onlyNew: args.onlyNew } : {}),
          })
        );
      } catch (err) {
        return asError('solana_coingecko_pool_scout failed', err);
      }
    },
  }),

  defineTool({
    name: 'solana_treasury_audit',
    title: 'Solana Wallet / Vault Treasury Audit',
    agent: 'solana',
    mcpServer: 'solana-coingecko',
    risk: 'R',
    readOnly: true,
    description:
      'ONLY call when the user explicitly asks to audit a Solana wallet or treasury balance (NEVER call for token audits and NEVER pass a 0x Sui address). Omit address to inspect the signed-in user Solana vault automatically.',
    schema: {
      address: z.string().optional().describe('Base58 Solana wallet or Treasury PDA address (omit to inspect current user Solana vault; NEVER pass a 0x Sui address)'),
      cluster: z.enum(['devnet', 'mainnet-beta']).optional().describe('Solana cluster (default devnet)'),
    },
    handler: async (args) => {
      try {
        let cleanAddr = String(args.address || '').trim();
        const { guard, vault } = getSolanaServices();
        if (!cleanAddr) {
          const boundOwner = resolveActiveUserSolanaOwner();
          if (boundOwner) {
            const v = await vault.getVaultByOwner(boundOwner);
            cleanAddr = v.exists ? v.treasuryPda : boundOwner;
          }
        }
        if (!cleanAddr || cleanAddr.startsWith('0x') || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(cleanAddr)) {
          return asError(
            'solana_treasury_audit requires a base58 Solana address (not a 0x Sui address)',
            'Your Solana vault is initializing, or share a base58 Solana address.'
          );
        }
        return asText(
          await guard.auditSolanaTreasury(cleanAddr, args.cluster || vault.getCluster())
        );
      } catch (err) {
        return asError('solana_treasury_audit failed', err);
      }
    },
  }),

  defineTool({
    name: 'solana_get_zk_vault',
    title: 'Inspect Solana BN254 Groth16 ZK Vault PDA & Live SOL Balance',
    agent: 'solana',
    mcpServer: 'solana-coingecko',
    risk: 'R',
    readOnly: true,
    description:
      'Inspect the user Solana ZK Vault live SOL balance, CoinGecko USD value, per-tx/daily spending limits, and verified Groth16 proof count. Omit ownerAddress to inspect the signed-in user Solana vault automatically (NEVER pass a 0x Sui address).',
    schema: {
      ownerAddress: z.string().optional().describe('Base58 Solana owner public key (omit to use signed-in user Solana vault; NEVER pass a 0x Sui address)'),
    },
    handler: async (args) => {
      try {
        const raw = String(args.ownerAddress || '').trim();
        const cleanAddr = raw && !raw.startsWith('0x') ? raw : resolveActiveUserSolanaOwner() || '';
        if (!cleanAddr || cleanAddr.startsWith('0x') || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(cleanAddr)) {
          return asError(
            'solana_get_zk_vault requires a base58 Solana owner address (not a 0x Sui address)',
            'Open Settings -> Balances & Limits to finish auto-provisioning your Solana Vault, or provide a base58 Solana address.'
          );
        }
        const { vault } = getSolanaServices();
        return asText(await vault.getVaultByOwner(cleanAddr));
      } catch (err) {
        return asError('solana_get_zk_vault failed', err);
      }
    },
  }),
];
