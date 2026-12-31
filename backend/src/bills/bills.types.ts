export type ObligationKind =
  | 'payment'
  | 'reminder'
  | 'bill'
  | 'promise'
  | 'to_get'
  | 'allowance'
  | 'payroll';

export type ObligationTriggerType = 'scheduled' | 'on_incoming_funds';

export type ObligationCadence = 'once' | 'daily' | 'weekly' | 'biweekly' | 'monthly';

export type ObligationExecutionMode = 'auto_draft' | 'remind_only';

export type ObligationStatus =
  | 'active'
  | 'drafted'
  | 'due'
  | 'paid'
  | 'paused'
  | 'expired'
  | 'cancelled';

export type ObligationAsset = 'USDC' | 'USDT' | 'SUI' | 'XLM' | (string & {});

export type ObligationChain = 'sui' | 'stellar';

export interface ObligationRecipient {
  /** Platform @handle, .iwallet.sui, 0x... Sui address, or G... Stellar address. */
  target: string;
  label?: string | null;
  amount: number;
  asset: ObligationAsset;
  chain?: ObligationChain;
}

export interface ObligationHistoryEntry {
  at: string;
  event:
    | 'created'
    | 'drafted'
    | 'reminded'
    | 'settled'
    | 'paused'
    | 'resumed'
    | 'expired'
    | 'incoming_funds_matched';
  summary: string;
  amount?: number | null;
  txHash?: string | null;
}

export interface ScheduledObligation {
  id: string;
  ownerKey: string;
  ownerGmail?: string | null;
  ownerAddress?: string | null;
  ownerIdentityId?: string | null;
  kind: ObligationKind;
  title: string;
  /** Optional executable chat/voice transaction command to run when user acts on this reminder (e.g. "Swap 5 SUI to USDC"). */
  actionPrompt?: string | null;
  notes?: string | null;
  triggerType: ObligationTriggerType;
  cadence: ObligationCadence;
  executionMode: ObligationExecutionMode;
  asset: ObligationAsset;
  chain: ObligationChain;
  totalAmount: number;
  /** Amount currently earmarked / drafted out of the user's vault balance for this obligation. */
  reservedAmount: number;
  /** Empty for self-reserve "to-get" list items; 1 entry for bills/debts/allowances; N entries for payroll. */
  recipients: ObligationRecipient[];
  /** Next scheduled due timestamp (ISO) for `scheduled` obligations. */
  nextDueAt: string | null;
  /** Optional schedule expiration timestamp (ISO) — stops drafting & auto-expires after this date. */
  expiresAt: string | null;
  /** Optional max number of cycles before auto-expiring. */
  maxRuns: number | null;
  /** Hours before `nextDueAt` to send a heads-up reminder (default 24). */
  remindBeforeHours: number;
  /** Day-of-month anchor (1-31) preserved across monthly advances without drift. */
  dayOfMonth?: number | null;
  /** Priority (1 = highest, e.g. urgent debts & rent drafted first when funds land). */
  priority: number;
  status: ObligationStatus;
  runCount: number;
  lastRunAt: string | null;
  lastDraftedAt: string | null;
  lastReminderAt: string | null;
  lastTxHash: string | null;
  createdAt: string;
  updatedAt: string;
  history: ObligationHistoryEntry[];
}

export interface CreateObligationInput {
  kind?: ObligationKind;
  title?: string;
  actionPrompt?: string | null;
  notes?: string | null;
  triggerType?: ObligationTriggerType;
  cadence?: ObligationCadence;
  executionMode?: ObligationExecutionMode;
  asset?: ObligationAsset;
  chain?: ObligationChain;
  amount?: number;
  recipient?: string | null;
  recipients?: Array<{
    target: string;
    label?: string | null;
    amount: number;
    asset?: ObligationAsset;
    chain?: ObligationChain;
  }>;
  nextDueAt?: string | null;
  /** Human-friendly relative/natural schedule time (e.g. "tomorrow at 9am", "in 15 minutes", "next friday"). */
  scheduledFor?: string | null;
  delayMinutes?: number;
  delayHours?: number;
  delayDays?: number;
  expiresAt?: string | null;
  maxRuns?: number | null;
  remindBeforeHours?: number;
  priority?: number;
}

export interface UpdateObligationInput {
  title?: string;
  actionPrompt?: string | null;
  notes?: string | null;
  triggerType?: ObligationTriggerType;
  cadence?: ObligationCadence;
  executionMode?: ObligationExecutionMode;
  asset?: ObligationAsset;
  chain?: ObligationChain;
  amount?: number;
  recipient?: string | null;
  recipients?: Array<{
    target: string;
    label?: string | null;
    amount: number;
    asset?: ObligationAsset;
    chain?: ObligationChain;
  }>;
  nextDueAt?: string | null;
  scheduledFor?: string | null;
  delayMinutes?: number;
  delayHours?: number;
  delayDays?: number;
  expiresAt?: string | null;
  maxRuns?: number | null;
  remindBeforeHours?: number;
  priority?: number;
  status?: 'active' | 'paused' | 'cancelled';
}

export interface ObligationDraftSummary {
  totalCount: number;
  activeCount: number;
  draftedCount: number;
  dueSoonCount: number;
  incomingWatchCount: number;
  expiredCount: number;
  reservedByAsset: Record<string, number>;
  totalReservedUsdApprox: number;
  nextDueObligation: {
    id: string;
    title: string;
    nextDueAt: string;
    totalAmount: number;
    asset: ObligationAsset;
  } | null;
}

export interface IncomingFundsDraftOutcome {
  matchedIds: string[];
  draftedTotal: number;
  asset: ObligationAsset;
  remainingFreeAmount: number;
  alertSent: boolean;
  summary: string;
}
