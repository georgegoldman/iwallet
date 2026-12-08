import { z } from 'zod';
import {
  bulkTransferServiceSingleton,
  type BulkPayoutItemInput,
  type BulkTransferDeps,
} from '../../bulk-transfer/bulk-transfer.service.js';
import { type AuthUser } from '../../auth/user-context.js';
import { defineTool, asText, asError, type McpToolDefinition } from './types.js';

const bulkPayoutItemSchema = z.object({
  recipient: z
    .string()
    .describe(
      'Destination `@username` (e.g. "@david"), bare platform username ("david"), `.iwallet.sui`, external `.sui` domain, `0x...` Sui address, or saved contact alias (e.g. "my brother")'
    ),
  amount: z
    .union([z.number(), z.string()])
    .optional()
    .describe('Human-readable positive amount to pay this recipient (e.g. 0.5, "1.25")'),
  amountRaw: z.string().optional().describe('Optional exact raw base units (e.g. MIST for SUI)'),
  asset: z
    .string()
    .default('SUI')
    .describe('Asset symbol or Move coinType: "SUI" (default), "USDC", "DBUSDC", "DEEP", "$TOKEN", or Move type'),
  note: z.string().optional().describe('Optional short memo/role note (e.g. "designer", "bonus")'),
});

export const manageBulkPayoutListSchema = {
  action: z
    .enum(['add', 'set', 'update', 'remove', 'split_equal', 'view', 'clear'])
    .describe(
      'Conversational payout list action: "add" (append/merge entries), "set" (replace full list), "update" (change amount/asset/note for one recipient), "remove" (drop recipient(s)), "split_equal" (divide totalAmount equally across recipients), "view" (inspect current list & totals), or "clear" (empty list)'
    ),
  title: z.string().optional().describe('Optional friendly title for this payout batch (e.g. "Team Payroll")'),
  items: z
    .array(bulkPayoutItemSchema)
    .optional()
    .describe('Recipients and amounts for "add" or "set"'),
  totalAmount: z
    .union([z.number(), z.string()])
    .optional()
    .describe('Total amount to divide equally across recipients when action="split_equal"'),
  asset: z
    .string()
    .optional()
    .describe('Asset for action="split_equal" (default "SUI")'),
  recipients: z
    .array(z.string())
    .optional()
    .describe('Recipient list for action="split_equal" (defaults to current draft recipients if omitted)'),
  target: z
    .string()
    .optional()
    .describe('Recipient selector for "update" or "remove" (e.g. "@david", "0x...", or "#2")'),
  targets: z
    .array(z.string())
    .optional()
    .describe('Multiple recipient selectors to remove when action="remove"'),
  newAmount: z
    .union([z.number(), z.string()])
    .optional()
    .describe('Updated human-readable amount when action="update"'),
  newAsset: z.string().optional().describe('Updated asset symbol/coinType when action="update"'),
  newNote: z.string().optional().describe('Updated note when action="update"'),
  mergeDuplicates: z
    .boolean()
    .optional()
    .default(true)
    .describe('When action="add", sum amounts if the same recipient + asset already exists in the draft (default true)'),
};

export const executeBulkTransferSchema = {
  items: z
    .array(bulkPayoutItemSchema)
    .optional()
    .describe(
      'Optional inline list of recipients + amounts for immediate one-shot bulk payment. Omit to execute the user active conversational payout draft built via manage_bulk_payout_list.'
    ),
  splitTotalAmount: z
    .union([z.number(), z.string()])
    .optional()
    .describe('Optional one-shot equal split total amount (paired with splitRecipients)'),
  splitAsset: z
    .string()
    .optional()
    .describe('Asset for one-shot equal split (default "SUI")'),
  splitRecipients: z
    .array(z.string())
    .optional()
    .describe('Recipients for one-shot equal split'),
  clearDraftAfter: z
    .boolean()
    .optional()
    .default(true)
    .describe('Clear the saved conversational draft once executed (default true)'),
};

export const preparePasskeyBulkTransferSchema = {
  items: z
    .array(bulkPayoutItemSchema)
    .optional()
    .describe('Optional inline list of recipients + amounts; omit to prepare Passkey batch payout from the active conversational draft'),
  splitTotalAmount: z
    .union([z.number(), z.string()])
    .optional()
    .describe('Optional equal split total amount (paired with splitRecipients)'),
  splitAsset: z.string().optional().describe('Asset for equal split (default "SUI")'),
  splitRecipients: z.array(z.string()).optional().describe('Recipients for equal split'),
};

export async function runManageBulkPayoutList(
  args: z.infer<z.ZodObject<typeof manageBulkPayoutListSchema>>,
  user: AuthUser,
  deps?: BulkTransferDeps
) {
  try {
    const res = await bulkTransferServiceSingleton.managePayoutList(
      {
        action: args.action,
        title: args.title,
        items: args.items as BulkPayoutItemInput[] | undefined,
        totalAmount: args.totalAmount,
        asset: args.asset,
        recipients: args.recipients,
        target: args.target,
        targets: args.targets,
        newAmount: args.newAmount,
        newAsset: args.newAsset,
        newNote: args.newNote,
        mergeDuplicates: args.mergeDuplicates,
      },
      user,
      deps
    );
    return asText(res);
  } catch (error) {
    return asError('Error managing bulk payout list', error);
  }
}

export async function runExecuteBulkTransfer(
  args: z.infer<z.ZodObject<typeof executeBulkTransferSchema>>,
  user: AuthUser,
  deps?: BulkTransferDeps
) {
  try {
    const res = await bulkTransferServiceSingleton.executeBulkTransfer(
      {
        items: args.items as BulkPayoutItemInput[] | undefined,
        splitTotalAmount: args.splitTotalAmount,
        splitAsset: args.splitAsset,
        splitRecipients: args.splitRecipients,
        clearDraftAfter: args.clearDraftAfter,
      },
      user,
      deps
    );
    return asText(res);
  } catch (error) {
    return asError('Error executing bulk transfer', error);
  }
}

export async function runPreparePasskeyBulkTransfer(
  args: z.infer<z.ZodObject<typeof preparePasskeyBulkTransferSchema>>,
  user: AuthUser,
  deps?: BulkTransferDeps
) {
  try {
    const res = await bulkTransferServiceSingleton.executeBulkTransfer(
      {
        items: args.items as BulkPayoutItemInput[] | undefined,
        splitTotalAmount: args.splitTotalAmount,
        splitAsset: args.splitAsset,
        splitRecipients: args.splitRecipients,
        forcePasskey: true,
      },
      user,
      deps
    );
    return asText(res);
  } catch (error) {
    return asError('Error preparing Passkey bulk transfer', error);
  }
}

export const BULK_TRANSFER_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'manage_bulk_payout_list',
    title: 'Manage Conversational Bulk Payout List',
    agent: 'payroll',
    risk: 'S',
    description:
      'Conversational Bulk Payout Agent draft manager: add, replace (set), edit (update), remove, equally split, inspect (view), or clear a multi-recipient payout list across turns. Resolves every @username, .iwallet.sui, external .sui, 0x... address, and saved contact alias immediately, validates live balances & V8 Trusted Allowlist cap status, and surfaces any typos before paying.',
    schema: manageBulkPayoutListSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    handler: (args, user) => runManageBulkPayoutList(args, user),
  }),

  defineTool({
    name: 'execute_bulk_transfer',
    title: 'Execute Atomic Bulk Payment',
    agent: 'payroll',
    risk: 'F',
    timeoutMs: 90_000,
    description:
      'Atomically executes a multi-recipient bulk payment (SUI, USDC, or mixed Sui tokens) in ONE single Sui Programmable Transaction Block (PTB) — from an inline recipient list, a one-shot equal split, or the user active conversational payout draft. Resolves all recipients, verifies cumulative balances, respects V8 Trusted Allowlist cap exemptions (zero Passkey needed), and automatically prepares a single 1-tap Passkey Direct Batch Send if non-trusted payouts exceed the agent spending cap.',
    schema: executeBulkTransferSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    handler: (args, user) => runExecuteBulkTransfer(args, user),
  }),

  defineTool({
    name: 'prepare_passkey_bulk_transfer',
    title: 'Prepare Uncapped Passkey Bulk Payout',
    agent: 'payroll',
    risk: 'F',
    description:
      'Prepares a single Gas-Station-sponsored atomic Sui PTB calling owner_withdraw_v2 + splitCoins to pay up to 150 recipients (any token/amount, bypassing AI agent spending caps) with ONE WebAuthn Passkey tap.',
    schema: preparePasskeyBulkTransferSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    handler: (args, user) => runPreparePasskeyBulkTransfer(args, user),
  }),
];
