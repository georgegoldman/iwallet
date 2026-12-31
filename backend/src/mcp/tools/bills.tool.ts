import { z } from 'zod';
import {
  BillsService,
  billsServiceSingleton,
  buildObligationExecutionPrompt,
} from '../../bills/bills.service.js';
import { asError, asText, defineTool, type McpToolDefinition } from './types.js';

function getBillsService(): BillsService {
  if (!billsServiceSingleton) {
    // Fallback lazy instance (e.g. inside isolated MCP subprocess)
    return new BillsService(undefined, undefined, { disableBackgroundLoop: true });
  }
  return billsServiceSingleton;
}

const KIND_ENUM = z.enum(['bill', 'promise', 'to_get', 'allowance', 'payroll']);
const TRIGGER_ENUM = z.enum(['scheduled', 'on_incoming_funds']);
const CADENCE_ENUM = z.enum(['once', 'daily', 'weekly', 'biweekly', 'monthly']);
const MODE_ENUM = z.enum(['auto_draft', 'remind_only']);
const ASSET_ENUM = z.enum(['USDC', 'USDT', 'SUI', 'XLM']);
const CHAIN_ENUM = z.enum(['sui', 'stellar']);

export const BILLS_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'create_scheduled_obligation',
    title: 'Schedule Bill, Allowance, Payroll, Student Debt or To-Get Reserve',
    agent: 'wallet',
    risk: 'S',
    description:
      'Creates a scheduled recurring payment (monthly/weekly bill, allowance, or multi-recipient team payroll with an optional expiry date) OR an incoming-funds promise / debt / "to-get" list item that automatically drafts out funds and alerts the user the exact moment money enters their vault.',
    schema: {
      kind: KIND_ENUM.describe(
        'Type: "bill" (monthly/weekly utility/rent), "promise" (debt owed to someone when money enters), "to_get" (personal shopping/textbooks reserve when money enters), "allowance" (recurring stipend), or "payroll" (multi-recipient team payout)'
      ),
      title: z
        .string()
        .min(1)
        .describe('Short clear title, e.g. "Monthly Electricity Bill", "Owe @david for textbooks", "Weekly Allowance", "Team Payroll"'),
      amount: z
        .number()
        .positive()
        .optional()
        .describe('Total amount for single-recipient bills/debts or to-get reserves'),
      asset: ASSET_ENUM.default('USDC').describe('Vault asset: USDC, USDT, SUI, or XLM'),
      chain: CHAIN_ENUM.optional().describe('Vault chain: sui or stellar'),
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
            asset: ASSET_ENUM.optional(),
            chain: CHAIN_ENUM.optional(),
          })
        )
        .optional()
        .describe('Multi-recipient list for team payroll or split bills'),
      triggerType: TRIGGER_ENUM.optional().describe(
        'Use "on_incoming_funds" for student debts, promises, and to-get lists that should auto-draft the instant money enters; use "scheduled" for calendar recurring bills/allowances/payroll.'
      ),
      cadence: CADENCE_ENUM.optional().describe(
        'Recurrence cadence: once, daily, weekly, biweekly, or monthly'
      ),
      executionMode: MODE_ENUM.default('auto_draft').describe(
        '"auto_draft" automatically reserves/drafts funds and reminds; "remind_only" only notifies without earmarking'
      ),
      nextDueAt: z
        .string()
        .optional()
        .describe('Optional ISO-8601 next due date (e.g. "2027-01-25T09:00:00Z")'),
      expiresAt: z
        .string()
        .optional()
        .describe('Optional ISO-8601 expiration date when this monthly/weekly bill schedule ends'),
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
        .describe('Hours before due date to remind user (default 24)'),
      notes: z.string().optional(),
    },
    handler: async (args, user) => {
      try {
        const svc = getBillsService();
        const created = await svc.createObligation(user, args);
        return asText({
          ok: true,
          created: true,
          obligation: created,
          executionPrompt: buildObligationExecutionPrompt(created),
          summary:
            created.triggerType === 'on_incoming_funds'
              ? `Saved "${created.title}" (${created.totalAmount} ${created.asset}) — will auto-draft and alert you the moment money enters your vault.`
              : `Scheduled "${created.title}" (${created.totalAmount} ${created.asset}, ${created.cadence})${created.expiresAt ? ` until ${created.expiresAt.slice(0, 10)}` : ''}.`,
        });
      } catch (err) {
        return asError('Error creating scheduled bill or promise', err);
      }
    },
  }),

  defineTool({
    name: 'list_scheduled_obligations',
    title: 'List Scheduled Bills, Debts, To-Get Reserves, Allowances & Payroll',
    agent: 'wallet',
    risk: 'R',
    readOnly: true,
    description:
      'Lists all of the user scheduled monthly/weekly bills (with expiry dates), incoming-funds student debts & "to-get" lists, allowances, team payroll schedules, and total funds currently drafted/reserved.',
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
        return asError('Error loading scheduled bills and promises', err);
      }
    },
  }),

  defineTool({
    name: 'manage_scheduled_obligation',
    title: 'Pause, Resume, Draft, Settle, Edit Expiry, or Delete a Bill or Promise',
    agent: 'wallet',
    risk: 'S',
    description:
      'Updates an existing scheduled bill, allowance, payroll, debt, or to-get item by ID or title: pause, resume, draft funds now, mark paid/done, update expiry date, or delete.',
    schema: {
      idOrTitle: z.string().min(1).describe('Obligation ID (e.g. obl_...) or partial title match'),
      action: z.enum(['pause', 'resume', 'draft', 'settle', 'delete', 'update_expiry']),
      expiresAt: z.string().optional().describe('New ISO expiry date (for update_expiry)'),
      txHash: z.string().optional().describe('Optional transaction hash (for settle)'),
    },
    handler: async (args, user) => {
      try {
        const svc = getBillsService();
        const { obligations } = await svc.listObligations(user);
        const needle = String(args.idOrTitle || '').trim().toLowerCase();
        const target =
          obligations.find((o) => o.id.toLowerCase() === needle) ||
          obligations.find((o) => o.title.toLowerCase().includes(needle));
        if (!target) {
          return asText({
            ok: false,
            error: `Could not find a scheduled bill or promise matching "${args.idOrTitle}".`,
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
        const updated = await svc.updateObligation(user, target.id, {
          expiresAt: args.expiresAt || null,
        });
        return asText({ ok: true, action: 'updated_expiry', obligation: updated });
      } catch (err) {
        return asError('Error updating scheduled bill or promise', err);
      }
    },
  }),
];
