import { z } from 'zod';
import { getIWalletVaultPortfolio } from '../../iwallet_zk.js';
import { perpsRouterServiceSingleton } from '../../router/perps-router.service.js';
import {
  asStructuredError,
  asStructuredOk,
  withMcpIdempotency,
} from './envelope.js';
import { defineTool, type McpToolDefinition } from './types.js';

const SERVER = 'spot-perps' as const;

export const PERPS_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'get_funding_rates',
    title: 'Get Multi-Chain Perps Funding Rates, Mark Prices & Risk Caps',
    agent: 'perps',
    mcpServer: SERVER,
    risk: 'R',
    readOnly: true,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description:
      'Fetches live real-time perpetual futures mark prices, 24h changes, open interest, 8h & annualized funding rates, trader grades, and RiskGuard leverage/liquidation limits across Sui (Bluefin & Aftermath Perps) and Stellar (Stellar USDC & XLM Perps). IMPORTANT: When the user asks for BOTH Sui and Stellar (or general multi-chain) perps, make ONE single call with chain="all" and OMIT symbol so all live Sui & Stellar markets appear together on one unified Perps Desk.',
    schema: {
      symbol: z.string().optional().describe('Optional perp market filter (e.g., "SUI", "XLM", "BTC", "ETH")'),
      chain: z.enum(['all', 'sui', 'stellar', 'hyperliquid']).default('all').describe('Optional chain filter (all, sui, or stellar)'),
    },
    handler: async ({ symbol, chain }) => {
      const startedAtMs = Date.now();
      try {
        const res = await perpsRouterServiceSingleton.getFundingRates(symbol, chain);
        return asStructuredOk(
          { server: SERVER, tool: 'get_funding_rates', startedAtMs },
          {
            ...res,
            perpsBoard: {
              kind: 'perps_trade_board',
              title: symbol ? `${symbol.toUpperCase()} Sui & Stellar Perps` : 'Live Sui & Stellar Perps',
              subtitle: 'Sui (Bluefin · Aftermath) & Stellar (XLM · USDC) · RiskGuard 5x protected',
              chain: chain || 'all',
              markets: res.liveMarkets || [],
              rates: res.rates,
              asOf: new Date().toISOString(),
            },
          }
        );
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'get_funding_rates', startedAtMs }, 'Error loading perp funding rates', err);
      }
    },
  }),

  defineTool({
    name: 'get_perp_positions',
    title: 'Inspect Open Perpetual Positions',
    agent: 'perps',
    mcpServer: SERVER,
    risk: 'R',
    readOnly: true,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      'Reads open perpetual positions, collateral health, and liquidation buffers across Bluefin & Aftermath Perps for the active IIdentityV2 vault.',
    schema: {},
    handler: async (_args, user) => {
      const startedAtMs = Date.now();
      try {
        const p = await getIWalletVaultPortfolio().catch(() => null);
        const identityId = p?.identityId || user.address || 'unknown';
        const res = await perpsRouterServiceSingleton.getPerpPositions(identityId);
        return asStructuredOk({ server: SERVER, tool: 'get_perp_positions', startedAtMs }, res);
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'get_perp_positions', startedAtMs }, 'Error reading perp positions', err);
      }
    },
  }),

  defineTool({
    name: 'open_perp_position',
    title: 'Open Leveraged Perp Position (Risk-Guarded)',
    agent: 'perps',
    mcpServer: SERVER,
    risk: 'F',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      'Opens a LONG or SHORT perpetual futures position on Sui (Bluefin / Aftermath Perps) or Stellar (Stellar USDC / XLM Perps) after enforcing deterministic leverage caps (default max 5x, hard ceiling 10x) and liquidation margin-health checks.',
    schema: {
      market: z.string().min(2).describe('Perp market symbol (e.g., "SUI-PERP", "XLM-PERP", "BTC-PERP", "ETH-PERP")'),
      side: z.enum(['LONG', 'SHORT']),
      collateralUsd: z.number().positive().describe('Collateral amount in USD / USDC'),
      leverage: z.number().positive().max(10).describe('Leverage multiplier (capped by RiskGuard)'),
      protocol: z.enum(['bluefin_perps', 'aftermath_perps', 'stellar_perps', 'hyperliquid_perps']).default('bluefin_perps'),
      entryPriceUsd: z.number().positive().optional(),
      idempotencyKey: z.string().optional(),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const p = await getIWalletVaultPortfolio().catch(() => null);
        const identityId = p?.identityId || user.address || 'unknown';
        const { payload, replayed } = await withMcpIdempotency({
          user,
          toolName: 'open_perp_position',
          idempotencyKey: args.idempotencyKey,
          execute: () =>
            perpsRouterServiceSingleton.openPerpPosition({
              identityId,
              ...args,
            }) as Promise<Record<string, any>>,
        });
        return asStructuredOk(
          { server: SERVER, tool: 'open_perp_position', startedAtMs, idempotentReplay: replayed },
          payload
        );
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'open_perp_position', startedAtMs }, 'Error opening perp position', err);
      }
    },
  }),

  defineTool({
    name: 'close_perp_position',
    title: 'Close Perpetual Position',
    agent: 'perps',
    mcpServer: SERVER,
    risk: 'C',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description:
      'Closes (or partially reduces) an open Bluefin or Aftermath Perps position and settles PnL collateral back into the user IIdentityV2 Bag.',
    schema: {
      market: z.string().min(2),
      protocol: z.enum(['bluefin_perps', 'aftermath_perps', 'stellar_perps']).default('bluefin_perps'),
      reducePct: z.number().min(1).max(100).default(100),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const p = await getIWalletVaultPortfolio().catch(() => null);
        const identityId = p?.identityId || user.address || 'unknown';
        const res = await perpsRouterServiceSingleton.closePerpPosition({ identityId, ...args });
        return asStructuredOk({ server: SERVER, tool: 'close_perp_position', startedAtMs }, res as any);
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'close_perp_position', startedAtMs }, 'Error closing perp position', err);
      }
    },
  }),

  defineTool({
    name: 'manage_margin',
    title: 'Add or Remove Perp Position Margin',
    agent: 'perps',
    mcpServer: SERVER,
    risk: 'F',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      'Adds collateral from IIdentityV2 or withdraws excess margin back to IIdentityV2 for an active Bluefin or Aftermath Perps position.',
    schema: {
      market: z.string().min(2),
      action: z.enum(['add', 'remove']),
      amountUsd: z.number().positive(),
      protocol: z.enum(['bluefin_perps', 'aftermath_perps', 'stellar_perps']).default('bluefin_perps'),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const p = await getIWalletVaultPortfolio().catch(() => null);
        const identityId = p?.identityId || user.address || 'unknown';
        const res = await perpsRouterServiceSingleton.manageMargin({ identityId, ...args });
        return asStructuredOk({ server: SERVER, tool: 'manage_margin', startedAtMs }, res as any);
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'manage_margin', startedAtMs }, 'Error managing perp margin', err);
      }
    },
  }),
];
