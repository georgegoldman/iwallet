import { z } from 'zod';
import { yieldProtocolRouterSingleton } from '../../router/yield-router.service.js';
import {
  asStructuredError,
  asStructuredOk,
  withMcpIdempotency,
} from './envelope.js';
import { defineTool, type McpToolDefinition } from './types.js';

const SERVER = 'yield-lp' as const;

const YIELD_PROTOCOL_ENUM = z.enum([
  'steamm',
  'turbos',
  'momentum',
  'kriya',
  'flowx',
  'magma_ferra',
  'aftermath_lst',
]);

export const YIELD_LP_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'list_yield_opportunities',
    title: 'Discover Sui Yield, LP & LST Staking Opportunities',
    agent: 'yield',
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
      'Lists ranked Sui yield vaults, concentrated/DLMM liquidity pools, and liquid staking opportunities across STEAMM (Suilend), Turbos, Momentum, Kriya, FlowX, Magma/Ferra, and Aftermath afSUI.',
    schema: {
      protocol: YIELD_PROTOCOL_ENUM.optional(),
      asset: z.string().optional().describe('Optional asset filter (e.g., "SUI", "USDC", "DEEP")'),
      riskTier: z.enum(['low', 'medium', 'high']).optional(),
    },
    handler: async (args) => {
      const startedAtMs = Date.now();
      try {
        const res = await yieldProtocolRouterSingleton.listOpportunities(args);
        return asStructuredOk({ server: SERVER, tool: 'list_yield_opportunities', startedAtMs }, res);
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'list_yield_opportunities', startedAtMs }, 'Error listing yield opportunities', err);
      }
    },
  }),

  defineTool({
    name: 'provide_liquidity',
    title: 'Provide Concentrated or DLMM Liquidity on Sui',
    agent: 'yield',
    mcpServer: SERVER,
    risk: 'F',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      'Deploys paired capital from the user IIdentityV2 Bag into a concentrated CLMM or DLMM pool on STEAMM, Turbos, Momentum, Kriya, FlowX, or Magma/Ferra, storing the LP receipt back in the vault.',
    schema: {
      protocol: YIELD_PROTOCOL_ENUM.default('turbos'),
      tokenA: z.string().min(1),
      tokenB: z.string().min(1),
      amountA: z.number().positive(),
      amountB: z.number().positive(),
      rangeLowerPct: z.number().optional(),
      rangeUpperPct: z.number().optional(),
      idempotencyKey: z.string().optional(),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const { payload, replayed } = await withMcpIdempotency({
          user,
          toolName: 'provide_liquidity',
          idempotencyKey: args.idempotencyKey,
          execute: () => yieldProtocolRouterSingleton.provideLiquidity(args) as Promise<Record<string, any>>,
        });
        return asStructuredOk(
          { server: SERVER, tool: 'provide_liquidity', startedAtMs, idempotentReplay: replayed },
          payload
        );
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'provide_liquidity', startedAtMs }, 'Error providing liquidity', err);
      }
    },
  }),

  defineTool({
    name: 'enter_yield_vault',
    title: 'Deposit into Sui Yield Vault',
    agent: 'yield',
    mcpServer: SERVER,
    risk: 'F',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      'Deposits single-sided capital from IIdentityV2 into a dual-yield or auto-compounding vault (STEAMM / Suilend, Kriya) and returns vault share tokens into the Bag.',
    schema: {
      protocol: YIELD_PROTOCOL_ENUM.default('steamm'),
      asset: z.string().min(1),
      amount: z.number().positive(),
      idempotencyKey: z.string().optional(),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const { payload, replayed } = await withMcpIdempotency({
          user,
          toolName: 'enter_yield_vault',
          idempotencyKey: args.idempotencyKey,
          execute: () => yieldProtocolRouterSingleton.enterYieldVault(args) as Promise<Record<string, any>>,
        });
        return asStructuredOk(
          { server: SERVER, tool: 'enter_yield_vault', startedAtMs, idempotentReplay: replayed },
          payload
        );
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'enter_yield_vault', startedAtMs }, 'Error entering yield vault', err);
      }
    },
  }),

  defineTool({
    name: 'stake_lst',
    title: 'Liquid Stake SUI for LST (afSUI / haSUI)',
    agent: 'yield',
    mcpServer: SERVER,
    risk: 'F',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      'Stakes SUI withdrawn from IIdentityV2 into Aftermath Liquid Staking (`afSUI`) or Haedal (`haSUI`) and returns the yield-bearing LST directly to the IIdentityV2 Bag.',
    schema: {
      amountSui: z.number().positive().describe('Amount of SUI to liquid stake'),
      targetLst: z.enum(['afSUI', 'haSUI']).default('afSUI'),
      idempotencyKey: z.string().optional(),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const { payload, replayed } = await withMcpIdempotency({
          user,
          toolName: 'stake_lst',
          idempotencyKey: args.idempotencyKey,
          execute: () => yieldProtocolRouterSingleton.stakeLst(args) as Promise<Record<string, any>>,
        });
        return asStructuredOk(
          { server: SERVER, tool: 'stake_lst', startedAtMs, idempotentReplay: replayed },
          payload
        );
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'stake_lst', startedAtMs }, 'Error staking LST', err);
      }
    },
  }),

  defineTool({
    name: 'claim_rewards',
    title: 'Claim LP & Yield Gauge Rewards',
    agent: 'yield',
    mcpServer: SERVER,
    risk: 'C',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description:
      'Claims accrued LP fees, ve(3,3) gauge emissions, or vault rewards across STEAMM, Turbos, Momentum, Kriya, FlowX, and Magma/Ferra directly into IIdentityV2.',
    schema: {
      protocol: YIELD_PROTOCOL_ENUM.optional(),
    },
    handler: async (args) => {
      const startedAtMs = Date.now();
      try {
        const res = await yieldProtocolRouterSingleton.claimRewards(args);
        return asStructuredOk({ server: SERVER, tool: 'claim_rewards', startedAtMs }, res);
      } catch (err) {
        return asStructuredError({ server: SERVER, tool: 'claim_rewards', startedAtMs }, 'Error claiming yield rewards', err);
      }
    },
  }),
];
