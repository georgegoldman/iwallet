import { capabilityCard } from '../agents/taxonomy.js';
import type { OrchestratorBlackboard } from './blackboard.js';
import type { PlannedTaskSpec } from './types.js';

export type RiskGuardAction = 'allow' | 'awaiting_user' | 'reject';

export interface RiskGuardEvaluation {
  action: RiskGuardAction;
  code?:
    | 'UNVERIFIED_RECIPIENT'
    | 'NEEDS_EXTERNAL_CONFIRMATION'
    | 'EXCEEDS_POLICY_BUDGET'
    | 'OUT_OF_SCOPE_COMMIT'
    | 'LEVERAGE_CAP_EXCEEDED'
    | 'INVALID_AMOUNT';
  reason?: string;
  /** True when the user should be offered a Passkey Direct Send upgrade. */
  offerPasskeyDirectSend?: boolean;
  /** Target recipient extracted for confirmation prompts. */
  recipientLabel?: string;
}

const RAW_HEX_ADDRESS_RE = /\b0x[a-fA-F0-9]{16,64}\b/;
const EXTERNAL_SUI_DOMAIN_RE = /\b([a-z0-9-]+(?:\.[a-z0-9-]+)*\.sui)\b/i;

function isExternalRecipientTarget(raw: string): boolean {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return false;
  if (RAW_HEX_ADDRESS_RE.test(s)) return true;
  const dom = s.match(EXTERNAL_SUI_DOMAIN_RE);
  if (dom && !dom[1]!.endsWith('.iwallet.sui')) return true;
  return false;
}

function extractRecipientFromTask(task: PlannedTaskSpec): string | null {
  const inputs = task.inputs || {};
  for (const key of ['recipient', 'recipientAddress', 'to', 'target', 'address']) {
    const val = inputs[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  const hexInGoal = task.goal.match(RAW_HEX_ADDRESS_RE);
  if (hexInGoal) return hexInGoal[0]!;
  const domInGoal = task.goal.match(EXTERNAL_SUI_DOMAIN_RE);
  if (domInGoal) return domInGoal[1]!;
  return null;
}

function extractNumericAmount(task: PlannedTaskSpec): number | null {
  for (const key of ['amount', 'amountSui', 'collateralUsd', 'priceSui', 'totalCostSui']) {
    const raw = task.inputs?.[key];
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    if (typeof raw === 'string') {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

export interface RiskGuardContext {
  userUtterance: string;
  blackboard: OrchestratorBlackboard;
  /** Optional policy cap in SUI / asset units when known ahead of execution. */
  policyMaxAmount?: number | null;
  /** Active V8 on-chain cap-exempt trusted recipient addresses (bypass agent spending cap). */
  trustedRecipients?: string[];
}

/**
 * Deterministic Risk Guard (pure code — NEVER an LLM).
 * Runs before EVERY `commit` task.
 *
 * Autonomy boundary (full iWallet autonomy):
 * - ALL in-policy iWallet operations (sends to @handles / .iwallet.sui / explicit 0x... / .sui,
 *   swaps, DeepBook orders, perps, yield/LP/staking, prediction bets, token launches, bonding curve
 *   trades, NFT mint/launch/list/buy/transfer/burn, and atomic PTBs) return `{ action: 'allow' }`
 *   autonomously with zero human approval prompt once required parameters are known.
 * - Rejects any LLM-invented raw 0x address or .sui domain not grounded in the user utterance
 *   or a verified blackboard entity (`UNVERIFIED_RECIPIENT`).
 * - Pauses (`awaiting_user`, `offerPasskeyDirectSend: true`) ONLY when an amount exceeds the
 *   on-chain IIdentityV2 spending cap (`EXCEEDS_POLICY_BUDGET`).
 */
export function evaluateRiskGuard(
  task: PlannedTaskSpec,
  ctx: RiskGuardContext
): RiskGuardEvaluation {
  if (task.kind !== 'commit') {
    // Even on risk 'C' NFT transfers to external off-platform addresses, block LLM-hallucinated
    // recipients while allowing explicitly provided or verified recipients autonomously.
    if (task.capability === 'transfer_nft') {
      const recipient = extractRecipientFromTask(task);
      if (recipient && isExternalRecipientTarget(recipient)) {
        const grounded = ctx.blackboard.hasVerifiedRecipient(recipient);
        const inUtterance = ctx.userUtterance.toLowerCase().includes(recipient.toLowerCase());
        if (!grounded && !inUtterance) {
          return {
            action: 'reject',
            code: 'UNVERIFIED_RECIPIENT',
            reason: `Blocked unverified NFT recipient "${recipient}": recipient must come from the user or a verified resolution step.`,
            recipientLabel: recipient,
          };
        }
      }
    }
    return { action: 'allow' };
  }

  const card = capabilityCard(task.specialist);
  if (!card.movesFunds) {
    return {
      action: 'reject',
      code: 'OUT_OF_SCOPE_COMMIT',
      reason: `Agent "${task.specialist}" is not authorized for fund-moving commit tasks.`,
    };
  }

  const amount = extractNumericAmount(task);
  if (amount !== null && amount <= 0) {
    return {
      action: 'reject',
      code: 'INVALID_AMOUNT',
      reason: `Commit task "${task.id}" has non-positive amount (${amount}).`,
    };
  }

  // Deterministic Perps leverage guardrail (hard ceiling 10x; default policy ceiling 5x)
  if (task.specialist === 'perps' && task.capability === 'open_perp_position') {
    const rawLev = Number(task.inputs?.leverage ?? 1);
    const maxLev = Number(process.env.PERPS_MAX_LEVERAGE || 10);
    if (!Number.isFinite(rawLev) || rawLev <= 0 || rawLev > maxLev) {
      return {
        action: 'reject',
        code: 'LEVERAGE_CAP_EXCEEDED',
        reason: `Blocked leveraged perp order: requested ${rawLev}x exceeds deterministic RiskGuard ceiling of ${maxLev}x.`,
      };
    }
  }

  // Bulk Payout Agent (`payroll`) evaluates cumulative per-coin caps + V8 Trusted Allowlist
  // inside BulkTransferService (and automatically switches to 1-tap Passkey Direct Batch Send
  // if non-trusted totals exceed policy cap). Still block any LLM-hallucinated external addresses!
  if (task.specialist === 'payroll') {
    const inlineItems = Array.isArray(task.inputs?.items) ? task.inputs.items : [];
    const splitRecipients = Array.isArray(task.inputs?.splitRecipients)
      ? task.inputs.splitRecipients
      : [];
    const candidateRecipients: string[] = [
      ...inlineItems
        .map((it: any) => (typeof it?.recipient === 'string' ? it.recipient.trim() : ''))
        .filter(Boolean),
      ...splitRecipients
        .map((r: any) => (typeof r === 'string' ? r.trim() : ''))
        .filter(Boolean),
    ];
    for (const recipient of candidateRecipients) {
      if (isExternalRecipientTarget(recipient)) {
        const grounded = ctx.blackboard.hasVerifiedRecipient(recipient);
        const inUtterance = ctx.userUtterance.toLowerCase().includes(recipient.toLowerCase());
        if (!grounded && !inUtterance) {
          return {
            action: 'reject',
            code: 'UNVERIFIED_RECIPIENT',
            reason: `Blocked unverified bulk payout recipient "${recipient}": recipient must come from the user or a verified resolution step.`,
            recipientLabel: recipient,
          };
        }
      }
    }
    return { action: 'allow' };
  }

  const taskRecipient = extractRecipientFromTask(task);
  const isTrustedCapExempt =
    task.capability === 'send_asset' &&
    Boolean(taskRecipient) &&
    Array.isArray(ctx.trustedRecipients) &&
    ctx.trustedRecipients.some((addr) => addr.trim().toLowerCase() === taskRecipient!.trim().toLowerCase());

  const isNonSuiChainCommit =
    task.specialist === 'stellar' ||
    task.specialist === 'offramp' ||
    task.capability === 'stellar_prepare_zk_transfer' ||
    task.capability === 'near_intents_prepare_swap' ||
    task.capability === 'naira_offramp_create';

  const rawTaskAsset = String(
    task.inputs?.fromAsset ||
      task.inputs?.asset ||
      task.inputs?.tokenSymbol ||
      task.inputs?.symbol ||
      ''
  )
    .trim()
    .replace(/^\$/, '')
    .toUpperCase();
  const isSuiDenominatedTask =
    !rawTaskAsset ||
    rawTaskAsset === 'SUI' ||
    /^0X0*2::SUI::SUI$/i.test(rawTaskAsset) ||
    task.inputs?.amountSui !== undefined ||
    task.inputs?.priceSui !== undefined ||
    task.inputs?.totalCostSui !== undefined;

  if (
    !isNonSuiChainCommit &&
    isSuiDenominatedTask &&
    amount !== null &&
    typeof ctx.policyMaxAmount === 'number' &&
    ctx.policyMaxAmount > 0 &&
    amount > ctx.policyMaxAmount &&
    task.capability !== 'passkey_direct_send' &&
    !isTrustedCapExempt
  ) {
    return {
      action: 'awaiting_user',
      code: 'EXCEEDS_POLICY_BUDGET',
      reason: `Amount ${amount} exceeds your agent spending cap of ${ctx.policyMaxAmount}. Would you like to authorize it with Passkey Direct Send?`,
      offerPasskeyDirectSend: true,
    };
  }

  if (task.capability === 'send_asset') {
    const recipient = extractRecipientFromTask(task);
    if (recipient) {
      const external = isExternalRecipientTarget(recipient);
      const grounded = ctx.blackboard.hasVerifiedRecipient(recipient);
      const inUtterance = ctx.userUtterance.toLowerCase().includes(recipient.toLowerCase());

      // Never allow an LLM-hallucinated raw 0x address or external .sui domain that neither
      // appeared in the user's request nor came from a verified resolver entity in the blackboard!
      if (external && !grounded && !inUtterance) {
        return {
          action: 'reject',
          code: 'UNVERIFIED_RECIPIENT',
          reason: `Blocked unverified recipient "${recipient}": recipient must come from the user or a verified resolution step.`,
          recipientLabel: recipient,
        };
      }
    }
  }

  return { action: 'allow' };
}
