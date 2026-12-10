import { z } from 'zod';
import { autopilotServiceSingleton } from '../../autopilot/autopilot.service.js';
import {
  inferDailyTargetUsdFromQuestion,
  inferUserBudgetUsdFromQuestion,
} from '../../market-research/novice-trade-guard.js';
import {
  asStructuredError,
  asStructuredOk,
  withMcpIdempotency,
} from './envelope.js';
import { defineTool, type McpToolDefinition } from './types.js';

const SERVER = 'yield-lp' as const;

const RISK_TIER_ENUM = z.enum(['CONSERVATIVE', 'MODERATE', 'AGGRESSIVE']);
const YIELD_PROTOCOL_ENUM = z.enum([
  'steamm',
  'turbos',
  'momentum',
  'kriya',
  'flowx',
  'magma_ferra',
  'aftermath_lst',
]);

export const AUTOPILOT_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'get_autopilot_status',
    title: 'Inspect Autopilot Stake, Safe Harbor Yield & Positive-Margin Monitor',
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
      'Inspects the user active Autopilot trading & Safe Harbor liquidity session (live equity, accrued yield, CIO regime, open/closed micro-margin trades, and watchlist scan) OR generates a tailored interactive Stake & Activate Autopilot proposal card when the user asks to invest/stake capital or target daily returns (e.g. "I have $200 make $10 daily").',
    schema: {
      proposedCapitalUsd: z
        .number()
        .positive()
        .optional()
        .describe('Optional stated capital budget in USD (e.g. 200) for proposal sizing'),
      dailyTargetUsd: z
        .number()
        .positive()
        .optional()
        .describe('Optional daily USD profit target (e.g. 10)'),
      riskTier: RISK_TIER_ENUM.optional(),
      safeHarborProtocol: YIELD_PROTOCOL_ENUM.optional(),
      question: z
        .string()
        .optional()
        .describe('Optional original user prompt to auto-extract capital & daily target'),
      fresh: z.boolean().optional().describe('Force fresh live watchlist & APY refresh'),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const inferredBudget =
          args.proposedCapitalUsd ??
          (args.question ? inferUserBudgetUsdFromQuestion(args.question) ?? undefined : undefined);
        const inferredDaily =
          args.dailyTargetUsd ??
          (args.question ? inferDailyTargetUsdFromQuestion(args.question, 10) : undefined);

        const cockpit = await autopilotServiceSingleton.getCockpitOrProposal(user, {
          proposedCapitalUsd: inferredBudget,
          dailyTargetUsd: inferredDaily,
          riskTier: args.riskTier,
          safeHarborProtocol: args.safeHarborProtocol,
          fresh: Boolean(args.fresh),
        });
        return asStructuredOk(
          { server: SERVER, tool: 'get_autopilot_status', startedAtMs },
          { cockpit }
        );
      } catch (err) {
        return asStructuredError(
          { server: SERVER, tool: 'get_autopilot_status', startedAtMs },
          'Error loading Autopilot status',
          err
        );
      }
    },
  }),

  defineTool({
    name: 'start_autopilot_session',
    title: 'Stake Capital into Autopilot (Safe Harbor Yield + 24/7 Micro-Margin Monitor)',
    agent: 'yield',
    mcpServer: SERVER,
    risk: 'S',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    description:
      'Commits a user capital stake into a persisted Shadow/Paper Autopilot session: parks liquidity immediately in a Sui Safe Harbor yield protocol (earning continuous passive APY) and monitors liquid Sui pairs 24/7 for clean positive net-after-fee micro-margin setups with automatic profit-lock trailing stops and hard stops.',
    schema: {
      amountUsd: z
        .number()
        .min(10)
        .max(1_000_000)
        .describe('Capital amount in USD to stake into Autopilot (e.g. 200)'),
      dailyTargetUsd: z
        .number()
        .min(0.5)
        .max(100_000)
        .optional()
        .describe('Optional daily profit goal in USD (e.g. 10)'),
      riskTier: RISK_TIER_ENUM.default('MODERATE'),
      safeHarborProtocol: YIELD_PROTOCOL_ENUM.optional().describe(
        'Preferred Safe Harbor liquidity/yield venue (defaults to best venue for risk tier)'
      ),
      durationHours: z
        .number()
        .min(1)
        .max(24 * 90)
        .optional()
        .describe('Session duration in hours (default 336 = 14 days)'),
      maxSlippageBps: z.number().int().min(10).max(500).optional(),
      maxDailyDrawdownBps: z.number().int().min(100).max(2500).optional(),
      watchlist: z.array(z.string().min(1)).max(6).optional(),
      idempotencyKey: z.string().optional(),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const { payload, replayed } = await withMcpIdempotency({
          user,
          toolName: 'start_autopilot_session',
          idempotencyKey: args.idempotencyKey,
          execute: async () => {
            const cockpit = await autopilotServiceSingleton.startSession(user, {
              amountUsd: args.amountUsd,
              dailyTargetUsd: args.dailyTargetUsd,
              riskTier: args.riskTier,
              safeHarborProtocol: args.safeHarborProtocol,
              durationHours: args.durationHours,
              maxSlippageBps: args.maxSlippageBps,
              maxDailyDrawdownBps: args.maxDailyDrawdownBps,
              watchlist: args.watchlist,
              paperTrade: true,
            });
            return { status: 'started', cockpit };
          },
        });
        return asStructuredOk(
          { server: SERVER, tool: 'start_autopilot_session', startedAtMs, idempotentReplay: replayed },
          payload
        );
      } catch (err) {
        return asStructuredError(
          { server: SERVER, tool: 'start_autopilot_session', startedAtMs },
          'Error starting Autopilot session',
          err
        );
      }
    },
  }),

  defineTool({
    name: 'run_autopilot_scan',
    title: 'Run Live Autopilot Margin Scan & Risk Check',
    agent: 'yield',
    mcpServer: SERVER,
    risk: 'S',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    description:
      'Triggers an immediate CIO regime classification, positive micro-margin watchlist scan, Safe Harbor yield accrual update, and RiskDaemon stop/profit-lock evaluation for the active Autopilot session.',
    schema: {
      sessionId: z.string().optional().describe('Optional Autopilot session UUID'),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const cockpit = await autopilotServiceSingleton.runScanNow(user, args.sessionId);
        return asStructuredOk(
          { server: SERVER, tool: 'run_autopilot_scan', startedAtMs },
          { status: 'scanned', cockpit }
        );
      } catch (err) {
        return asStructuredError(
          { server: SERVER, tool: 'run_autopilot_scan', startedAtMs },
          'Error running Autopilot scan',
          err
        );
      }
    },
  }),

  defineTool({
    name: 'pause_autopilot_to_yield',
    title: 'Pause Directional Trading to 100% Safe Harbor Yield (or Resume)',
    agent: 'yield',
    mcpServer: SERVER,
    risk: 'S',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      'Pauses active directional micro-margin trading by closing any open trades and parking 100% of staked liquidity in the Safe Harbor yield protocol (or resumes active monitoring when action="resume").',
    schema: {
      action: z.enum(['pause', 'resume']).default('pause'),
      sessionId: z.string().optional(),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const cockpit = await autopilotServiceSingleton.setPausedToYield(user, {
          sessionId: args.sessionId,
          resume: args.action === 'resume',
        });
        return asStructuredOk(
          { server: SERVER, tool: 'pause_autopilot_to_yield', startedAtMs },
          {
            status: args.action === 'resume' ? 'resumed' : 'paused_in_yield',
            cockpit,
          }
        );
      } catch (err) {
        return asStructuredError(
          { server: SERVER, tool: 'pause_autopilot_to_yield', startedAtMs },
          'Error updating Autopilot pause state',
          err
        );
      }
    },
  }),

  defineTool({
    name: 'recall_autopilot_session',
    title: 'Recall 100% of Autopilot Funds Back to IIdentityV2 Vault',
    agent: 'yield',
    mcpServer: SERVER,
    risk: 'S',
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      'Owner-sovereign kill switch: closes all open Autopilot positions, settles final Safe Harbor yield + realized P&L, marks the session RECALLED, and returns 100% of capital back to the parent IIdentityV2 vault.',
    schema: {
      sessionId: z.string().optional(),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const cockpit = await autopilotServiceSingleton.recallSession(user, args.sessionId);
        return asStructuredOk(
          { server: SERVER, tool: 'recall_autopilot_session', startedAtMs },
          { status: 'recalled', cockpit }
        );
      } catch (err) {
        return asStructuredError(
          { server: SERVER, tool: 'recall_autopilot_session', startedAtMs },
          'Error recalling Autopilot session',
          err
        );
      }
    },
  }),
];
