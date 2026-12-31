import { z } from 'zod';
import {
  BillsService,
  billsServiceSingleton,
  buildObligationExecutionPrompt,
} from '../../bills/bills.service.js';
import { asError, asText, defineTool, type McpToolDefinition } from './types.js';

function getBillsService(): BillsService {
  if (!billsServiceSingleton) {
    // Fallback lazy instance (e.g. inside isolated MCP subprocess) — syncs fresh from D1 on every op.
    return new BillsService(undefined, undefined, { disableBackgroundLoop: true });
  }
  return billsServiceSingleton;
}

const KIND_ENUM = z.enum(['payment', 'reminder', 'bill', 'promise', 'to_get', 'allowance', 'payroll']);
const TRIGGER_ENUM = z.enum(['scheduled', 'on_incoming_funds']);
const CADENCE_ENUM = z.enum(['once', 'daily', 'weekly', 'biweekly', 'monthly']);
const MODE_ENUM = z.enum(['auto_draft', 'remind_only']);
const CHAIN_ENUM = z.enum(['sui', 'stellar']);

function formatScheduleMoment(iso?: string | null): string {
  if (!iso) return 'when incoming funds arrive';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Date(ts).toUTCString().replace(':00 GMT', ' UTC');
}

export const BILLS_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'create_scheduled_obligation',
    title: 'Schedule Any Payment, Transaction Reminder, Bill, Allowance, Payroll, Debt or Reserve',
    agent: 'scheduler',
    risk: 'S',
    description:
      'Schedules ANY payment or transaction the user might forget so the AI reminds them (and optionally auto-drafts funds): one-time or recurring transfers, swaps, buys/sells, staking/yield claims, bridges, Naira cash-outs, NFT mints, limit-order checks, bills (with optional expiry), allowances, payroll, debts/promises, or incoming-funds reserves.',
    schema: {
      kind: KIND_ENUM.default('payment').describe(
        'Type: "payment" (scheduled transfer to a recipient), "reminder" (ANY transaction or wallet action you might forget — swaps, buys/sells, claims, staking, bridges, cash-outs, mints, checks; recipient & amount optional!), "bill" (recurring utility/rent), "promise" (debt owed when money enters), "to_get" (personal reserve when money enters), "allowance", or "payroll"'
      ),
      title: z
        .string()
        .optional()
        .describe(
          'Short clear title, e.g. "Swap 5 SUI to USDC", "Claim staking rewards", "Send 10 USDC to @david", "Cash out to OPay". Auto-generated if omitted.'
        ),
      actionPrompt: z
        .string()
        .optional()
        .describe(
          'Exact transaction command the AI can run when the user taps Run Now on this reminder (e.g. "Swap 5 SUI to USDC", "Claim my staking rewards", "Cash out 50 USDC to my OPay", "Send 10 USDC to @david").'
        ),
      amount: z
        .number()
        .nonnegative()
        .optional()
        .describe('Amount for payments/bills/swaps/reserves (optional for non-amount transaction reminders like claiming rewards or checking orders)'),
      asset: z
        .string()
        .default('USDC')
        .describe('Vault token symbol: USDC, USDT, SUI, XLM, DEEP, WAL, CETUS, etc.'),
      chain: CHAIN_ENUM.optional().describe('Vault chain: sui or stellar (auto-inferred from asset if omitted)'),
      recipient: z
        .string()
        .optional()
        .describe('Single recipient @handle, .iwallet.sui, or wallet address (omit for self-reserve to_get lists)'),
      recipients: z
        .array(
          z.object({
            target: z.string().min(1),
            label: z.string().optional(),
            amount: z.number().positive(),
            asset: z.string().optional(),
            chain: CHAIN_ENUM.optional(),
          })
        )
        .optional()
        .describe('Multi-recipient list for team payroll or split scheduled payments'),
      triggerType: TRIGGER_ENUM.optional().describe(
        'Use "scheduled" for one-time future or calendar recurring payments/bills/allowances/payroll; use "on_incoming_funds" for student debts, promises, and to-get lists that auto-draft when money enters.'
      ),
      cadence: CADENCE_ENUM.optional().describe(
        'Recurrence cadence: once (one-time scheduled payment), daily, weekly, biweekly, or monthly'
      ),
      executionMode: MODE_ENUM.default('auto_draft').describe(
        '"auto_draft" automatically reserves/drafts funds and notifies when due; "remind_only" notifies without earmarking'
      ),
      nextDueAt: z
        .string()
        .optional()
        .describe('Optional ISO-8601 next due timestamp (e.g. "2027-01-25T09:00:00Z")'),
      scheduledFor: z
        .string()
        .optional()
        .describe(
          'Optional human-readable schedule expression parsed against current server time, e.g. "in 15 minutes", "in 2 hours", "tomorrow at 9am", "next friday", "every friday at 10am", "on the 1st"'
        ),
      delayMinutes: z
        .number()
        .positive()
        .optional()
        .describe('Schedule this many minutes from now (e.g. 10 for "in 10 minutes")'),
      delayHours: z
        .number()
        .positive()
        .optional()
        .describe('Schedule this many hours from now (e.g. 2 for "in 2 hours")'),
      delayDays: z
        .number()
        .positive()
        .optional()
        .describe('Schedule this many days from now (e.g. 1 for "tomorrow")'),
      expiresAt: z
        .string()
        .optional()
        .describe('Optional ISO-8601 expiration date when this recurring schedule ends'),
      maxRuns: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe('Optional max number of cycles before expiring automatically'),
      remindBeforeHours: z
        .number()
        .int()
        .min(0)
        .max(168)
        .optional()
        .describe('Hours before due time to remind user (default 24, or 0 for short delays)'),
      notes: z.string().optional(),
    },
    handler: async (args, user) => {
      try {
        const svc = getBillsService();
        const created = await svc.createObligation(user, args);
        const recipientLabel =
          created.recipients.length === 1
            ? ` to ${created.recipients[0]!.target}`
            : created.recipients.length > 1
              ? ` across ${created.recipients.length} recipients`
              : '';
        const amountDetail =
          created.totalAmount > 0 ? `${created.totalAmount} ${created.asset}${recipientLabel}` : recipientLabel.trim();
        const parenDetail = [amountDetail, created.triggerType === 'scheduled' ? created.cadence : null]
          .filter(Boolean)
          .join(', ');
        return asText({
          ok: true,
          created: true,
          obligation: created,
          executionPrompt: buildObligationExecutionPrompt(created),
          summary:
            created.triggerType === 'on_incoming_funds'
              ? `Saved "${created.title}"${amountDetail ? ` (${amountDetail})` : ''} — will ${created.totalAmount > 0 && created.executionMode === 'auto_draft' ? 'auto-draft and remind you' : 'remind you'} the moment money enters your vault.`
              : `Scheduled "${created.title}"${parenDetail ? ` (${parenDetail})` : ''} for ${formatScheduleMoment(created.nextDueAt)}${created.expiresAt ? ` until ${created.expiresAt.slice(0, 10)}` : ''}.`,
        });
      } catch (err) {
        return asError('Error creating scheduled payment or obligation', err);
      }
    },
  }),

  defineTool({
    name: 'list_scheduled_obligations',
    title: 'List Scheduled Payments, Bills, Debts, To-Get Reserves, Allowances & Payroll',
    agent: 'scheduler',
    risk: 'R',
    readOnly: true,
    description:
      'Lists all of the user scheduled one-time & recurring payments, monthly/weekly bills (with expiry dates), incoming-funds student debts & "to-get" reserves, allowances, team payroll schedules, and total funds currently drafted/reserved.',
    schema: {
      filterKind: KIND_ENUM.optional().describe('Optional filter by kind'),
    },
    handler: async (args, user) => {
      try {
        const svc = getBillsService();
        const res = await svc.listObligations(user);
        const filtered = args.filterKind
          ? res.obligations.filter((o) => o.kind === args.filterKind)
          : res.obligations;
        return asText({
          ok: true,
          summary: res.summary,
          obligations: filtered.map((ob) => ({
            ...ob,
            executionPrompt: buildObligationExecutionPrompt(ob),
          })),
        });
      } catch (err) {
        return asError('Error loading scheduled payments and obligations', err);
      }
    },
  }),

  defineTool({
    name: 'manage_scheduled_obligation',
    title: 'Pause, Resume, Update, Draft, Settle, Edit Expiry, or Delete a Scheduled Payment',
    agent: 'scheduler',
    risk: 'S',
    description:
      'Updates an existing scheduled payment, bill, allowance, payroll, debt, or to-get item by ID or title: pause, resume, update (amount/due date/cadence/recipient/title), draft funds now, mark paid/settled, update expiry date, or delete/cancel.',
    schema: {
      idOrTitle: z.string().min(1).describe('Obligation ID (e.g. obl_...) or partial title/recipient match'),
      action: z.enum(['pause', 'resume', 'update', 'draft', 'settle', 'delete', 'update_expiry']),
      title: z.string().optional().describe('New title (for update)'),
      actionPrompt: z.string().optional().describe('New transaction command to run (for update)'),
      amount: z.number().nonnegative().optional().describe('New amount (for update)'),
      asset: z.string().optional().describe('New asset symbol (for update)'),
      recipient: z.string().optional().describe('New recipient @handle or address (for update)'),
      cadence: CADENCE_ENUM.optional().describe('New recurrence cadence (for update)'),
      nextDueAt: z.string().optional().describe('New ISO next due timestamp (for update)'),
      scheduledFor: z.string().optional().describe('New natural schedule time like "tomorrow at 10am" (for update)'),
      delayMinutes: z.number().positive().optional().describe('Reschedule N minutes from now (for update)'),
      delayHours: z.number().positive().optional().describe('Reschedule N hours from now (for update)'),
      delayDays: z.number().positive().optional().describe('Reschedule N days from now (for update)'),
      expiresAt: z.string().optional().describe('New ISO expiry date (for update_expiry or update)'),
      txHash: z.string().optional().describe('Optional transaction hash (for settle)'),
      notes: z.string().optional().describe('Updated notes (for update)'),
    },
    handler: async (args, user) => {
      try {
        const svc = getBillsService();
        const { obligations } = await svc.listObligations(user);
        const needle = String(args.idOrTitle || '').trim().toLowerCase();
        const target =
          obligations.find((o) => o.id.toLowerCase() === needle) ||
          obligations.find((o) => o.title.toLowerCase().includes(needle)) ||
          obligations.find((o) =>
            o.recipients.some((r) => r.target.toLowerCase().includes(needle))
          );
        if (!target) {
          return asText({
            ok: false,
            error: `Could not find a scheduled payment or bill matching "${args.idOrTitle}".`,
          });
        }
        if (args.action === 'delete') {
          await svc.deleteObligation(user, target.id);
          return asText({ ok: true, action: 'deleted', id: target.id, title: target.title });
        }
        if (args.action === 'pause') {
          const updated = await svc.updateObligation(user, target.id, { status: 'paused' });
          return asText({ ok: true, action: 'paused', obligation: updated });
        }
        if (args.action === 'resume') {
          const updated = await svc.updateObligation(user, target.id, { status: 'active' });
          return asText({ ok: true, action: 'resumed', obligation: updated });
        }
        if (args.action === 'draft') {
          const updated = await svc.draftNow(user, target.id);
          return asText({
            ok: true,
            action: 'drafted',
            obligation: updated,
            executionPrompt: buildObligationExecutionPrompt(updated),
          });
        }
        if (args.action === 'settle') {
          const updated = await svc.markSettled(user, target.id, { txHash: args.txHash });
          return asText({ ok: true, action: 'settled', obligation: updated });
        }
        if (args.action === 'update') {
          const updated = await svc.updateObligation(user, target.id, {
            ...(args.title ? { title: args.title } : {}),
            ...(args.actionPrompt !== undefined ? { actionPrompt: args.actionPrompt } : {}),
            ...(args.amount !== undefined ? { amount: args.amount } : {}),
            ...(args.asset ? { asset: args.asset } : {}),
            ...(args.recipient ? { recipient: args.recipient } : {}),
            ...(args.cadence ? { cadence: args.cadence } : {}),
            ...(args.nextDueAt !== undefined ? { nextDueAt: args.nextDueAt } : {}),
            ...(args.scheduledFor !== undefined ? { scheduledFor: args.scheduledFor } : {}),
            ...(args.delayMinutes !== undefined ? { delayMinutes: args.delayMinutes } : {}),
            ...(args.delayHours !== undefined ? { delayHours: args.delayHours } : {}),
            ...(args.delayDays !== undefined ? { delayDays: args.delayDays } : {}),
            ...(args.expiresAt !== undefined ? { expiresAt: args.expiresAt || null } : {}),
            ...(args.notes !== undefined ? { notes: args.notes } : {}),
          });
          return asText({
            ok: true,
            action: 'updated',
            obligation: updated,
            executionPrompt: buildObligationExecutionPrompt(updated),
          });
        }
        const updated = await svc.updateObligation(user, target.id, {
          expiresAt: args.expiresAt || null,
        });
        return asText({ ok: true, action: 'updated_expiry', obligation: updated });
      } catch (err) {
        return asError('Error updating scheduled payment or obligation', err);
      }
    },
  }),
];
