import crypto from 'node:crypto';
import { Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { getAuthPrincipalKey, type AuthUser } from '../auth/user-context.js';
import { sendObligationReminderEmail } from '../auth/email-delivery.service.js';
import { getProtocolObjectId, saveProtocolObjectId } from '../db.js';
import { getUserRecordByAddressOrEmail } from '../user_data.js';
import {
  VaultEventListenerService,
  type VaultSystemEvent,
} from '../vault-worker/vault-event-listener.service.js';
import {
  VaultEventsGateway,
  type SystemAlertWsPayload,
} from '../vault-worker/vault-events.gateway.js';
import {
  registerIncomingVaultFundsHandler,
  type IncomingVaultFundsNotice,
} from './bills-bus.js';
import type {
  CreateObligationInput,
  IncomingFundsDraftOutcome,
  ObligationAsset,
  ObligationCadence,
  ObligationChain,
  ObligationDraftSummary,
  ObligationExecutionMode,
  ObligationKind,
  ObligationRecipient,
  ObligationTriggerType,
  ScheduledObligation,
  UpdateObligationInput,
} from './bills.types.js';

const STORAGE_KEY = 'iwallet_scheduled_obligations_v1';
const SCHEDULER_INTERVAL_MS = 60_000;
const APPROX_USD_PRICES: Record<ObligationAsset, number> = {
  USDC: 1,
  USDT: 1,
  SUI: 1.5,
  XLM: 0.2,
};

function normalizeAsset(raw?: string | null): ObligationAsset {
  const s = String(raw || 'USDC').trim().toUpperCase();
  if (s === 'USDT') return 'USDT';
  if (s === 'SUI') return 'SUI';
  if (s === 'XLM') return 'XLM';
  return 'USDC';
}

function normalizeChain(raw?: string | null, asset?: ObligationAsset): ObligationChain {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'stellar' || s === 'xlm') return 'stellar';
  if (s === 'sui') return 'sui';
  return asset === 'XLM' ? 'stellar' : 'sui';
}

function normalizeHexAddress(raw?: string | null): string {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  if (s.startsWith('0x')) {
    return `0x${s.slice(2).padStart(64, '0')}`;
  }
  return s;
}

function roundMoney(n: number): number {
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Number(n.toFixed(4));
}

export function advanceDueDate(
  currentIso: string,
  cadence: ObligationCadence,
  anchorDayOfMonth?: number | null
): string | null {
  const ts = Date.parse(currentIso);
  if (!Number.isFinite(ts)) return null;
  const d = new Date(ts);
  if (cadence === 'once') return null;
  if (cadence === 'daily') {
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString();
  }
  if (cadence === 'weekly') {
    d.setUTCDate(d.getUTCDate() + 7);
    return d.toISOString();
  }
  if (cadence === 'biweekly') {
    d.setUTCDate(d.getUTCDate() + 14);
    return d.toISOString();
  }
  // Monthly: preserve day-of-month anchor (e.g. 31st -> Feb 28/29 -> Mar 31) without drift
  const targetDay =
    anchorDayOfMonth && anchorDayOfMonth >= 1 && anchorDayOfMonth <= 31
      ? anchorDayOfMonth
      : d.getUTCDate();
  const nextMonthIndex = d.getUTCMonth() + 1;
  const nextYear = d.getUTCFullYear() + Math.floor(nextMonthIndex / 12);
  const nextMonth = nextMonthIndex % 12;
  const lastDayOfNextMonth = new Date(Date.UTC(nextYear, nextMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(targetDay, lastDayOfNextMonth);
  const out = new Date(
    Date.UTC(
      nextYear,
      nextMonth,
      clampedDay,
      d.getUTCHours(),
      d.getUTCMinutes(),
      d.getUTCSeconds(),
      d.getUTCMilliseconds()
    )
  );
  return out.toISOString();
}

export function buildObligationExecutionPrompt(ob: ScheduledObligation): string {
  if (ob.recipients.length === 0) {
    return `Check my ${ob.asset} vault balance for my "${ob.title}" draft (${ob.totalAmount} ${ob.asset}).`;
  }
  if (ob.recipients.length === 1) {
    const r = ob.recipients[0]!;
    const chainHint = r.chain === 'stellar' || ob.chain === 'stellar' ? ' on Stellar' : '';
    return `Send ${r.amount} ${r.asset} to ${r.target}${chainHint} for "${ob.title}"`;
  }
  const legs = ob.recipients.map((r) => `${r.target} ${r.amount} ${r.asset}`).join(', ');
  return `Pay ${legs} for "${ob.title}"`;
}

export interface BillsServiceDeps {
  nowFn?: () => number;
  disablePersistence?: boolean;
  disableBackgroundLoop?: boolean;
  vaultGateway?: Pick<VaultEventsGateway, 'sendUserSystemAlert'> | null;
  sendReminderEmailFn?: typeof sendObligationReminderEmail;
}

export let billsServiceSingleton: BillsService | null = null;

@Injectable()
export class BillsService implements OnModuleInit, OnModuleDestroy {
  private readonly obligationsById = new Map<string, ScheduledObligation>();
  private hydrated = false;
  private schedulerTimer: ReturnType<typeof setInterval> | null = null;
  private unsubscribeVaultEvents: (() => void) | null = null;
  private readonly nowFn: () => number;
  private readonly disablePersistence: boolean;
  private readonly disableBackgroundLoop: boolean;
  private readonly vaultGateway: Pick<VaultEventsGateway, 'sendUserSystemAlert'> | null;
  private readonly sendReminderEmailFn: typeof sendObligationReminderEmail;

  constructor(
    @Optional() private readonly vaultListener?: VaultEventListenerService,
    @Optional() vaultGateway?: VaultEventsGateway,
    @Optional() deps?: BillsServiceDeps
  ) {
    this.nowFn = deps?.nowFn ?? (() => Date.now());
    this.disablePersistence = Boolean(deps?.disablePersistence);
    this.disableBackgroundLoop = Boolean(deps?.disableBackgroundLoop);
    this.vaultGateway = deps?.vaultGateway ?? vaultGateway ?? null;
    this.sendReminderEmailFn = deps?.sendReminderEmailFn ?? sendObligationReminderEmail;
    if (!deps) {
      billsServiceSingleton = this;
    }
  }

  onModuleInit(): void {
    registerIncomingVaultFundsHandler((notice) => this.handleIncomingVaultFundsNotice(notice));
    if (this.vaultListener) {
      this.unsubscribeVaultEvents = this.vaultListener.subscribe((evt) =>
        this.handleVaultChainEvent(evt)
      );
    }
    if (!this.disableBackgroundLoop) {
      void this.hydrate().then(() => this.runSchedulerTickNow()).catch(() => {});
      this.schedulerTimer = setInterval(() => {
        void this.runSchedulerTickNow().catch(() => {});
      }, SCHEDULER_INTERVAL_MS);
      this.schedulerTimer.unref?.();
    }
  }

  onModuleDestroy(): void {
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    if (this.unsubscribeVaultEvents) {
      this.unsubscribeVaultEvents();
      this.unsubscribeVaultEvents = null;
    }
    registerIncomingVaultFundsHandler(null);
  }

  private async hydrate(): Promise<void> {
    if (this.hydrated) return;
    this.hydrated = true;
    if (this.disablePersistence) return;
    try {
      const raw = await getProtocolObjectId(STORAGE_KEY, '');
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const row of parsed) {
          if (row && typeof row.id === 'string' && typeof row.ownerKey === 'string') {
            this.obligationsById.set(row.id, row as ScheduledObligation);
          }
        }
      }
    } catch (err) {
      console.warn(
        '[BillsService] Failed to hydrate scheduled obligations:',
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  private async persist(): Promise<void> {
    if (this.disablePersistence) return;
    try {
      const all = Array.from(this.obligationsById.values())
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
        .slice(0, 600);
      await saveProtocolObjectId(
        STORAGE_KEY,
        JSON.stringify(all),
        'Scheduled bills, allowances, student debts, to-get reserves, and team payroll'
      );
    } catch (err) {
      console.warn(
        '[BillsService] Failed to persist scheduled obligations:',
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  private ownerKeyForUser(user: AuthUser): string {
    return getAuthPrincipalKey(user);
  }

  private matchesUserOwnership(ob: ScheduledObligation, user: AuthUser): boolean {
    const key = this.ownerKeyForUser(user);
    if (ob.ownerKey === key) return true;
    const gmail = String(user.gmail || '').trim().toLowerCase();
    if (gmail && ob.ownerGmail && ob.ownerGmail.toLowerCase() === gmail) return true;
    const addr = normalizeHexAddress(user.address);
    if (addr && ob.ownerAddress && normalizeHexAddress(ob.ownerAddress) === addr) return true;
    const agentId = normalizeHexAddress(user.agentId);
    if (agentId && ob.ownerIdentityId && normalizeHexAddress(ob.ownerIdentityId) === agentId) {
      return true;
    }
    return false;
  }

  private matchesIncomingNotice(
    ob: ScheduledObligation,
    notice: IncomingVaultFundsNotice,
    resolvedGmail?: string | null
  ): boolean {
    const noticeGmail = String(notice.recipientGmail || resolvedGmail || '').trim().toLowerCase();
    if (noticeGmail && ob.ownerGmail && ob.ownerGmail.toLowerCase() === noticeGmail) {
      return true;
    }
    const noticeId = normalizeHexAddress(notice.identityId);
    if (noticeId) {
      if (ob.ownerIdentityId && normalizeHexAddress(ob.ownerIdentityId) === noticeId) return true;
      if (ob.ownerAddress && normalizeHexAddress(ob.ownerAddress) === noticeId) return true;
    }
    const noticeAddr = normalizeHexAddress(notice.recipientAddress);
    if (noticeAddr) {
      if (ob.ownerAddress && normalizeHexAddress(ob.ownerAddress) === noticeAddr) return true;
      if (ob.ownerIdentityId && normalizeHexAddress(ob.ownerIdentityId) === noticeAddr) return true;
    }
    return false;
  }

  private computeSummary(items: ScheduledObligation[]): ObligationDraftSummary {
    const now = this.nowFn();
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    const reservedByAsset: Record<string, number> = {};
    let activeCount = 0;
    let draftedCount = 0;
    let dueSoonCount = 0;
    let incomingWatchCount = 0;
    let expiredCount = 0;
    let nextDueObligation: ObligationDraftSummary['nextDueObligation'] = null;
    let nextDueTs = Infinity;

    for (const ob of items) {
      if (ob.status === 'expired') {
        expiredCount += 1;
        continue;
      }
      if (ob.status === 'cancelled' || ob.status === 'paid') continue;
      if (ob.status === 'active' || ob.status === 'drafted' || ob.status === 'due') {
        activeCount += 1;
      }
      if (ob.status === 'drafted' || ob.status === 'due' || ob.reservedAmount > 0) {
        if (ob.reservedAmount > 0) {
          reservedByAsset[ob.asset] = roundMoney((reservedByAsset[ob.asset] || 0) + ob.reservedAmount);
        }
        if (ob.status === 'drafted' || ob.status === 'due') {
          draftedCount += 1;
        }
      }
      if (ob.triggerType === 'on_incoming_funds' && (ob.status === 'active' || ob.status === 'drafted')) {
        incomingWatchCount += 1;
      }
      if (ob.nextDueAt && (ob.status === 'active' || ob.status === 'drafted' || ob.status === 'due')) {
        const ts = Date.parse(ob.nextDueAt);
        if (Number.isFinite(ts)) {
          if (ts <= now + sevenDaysMs) dueSoonCount += 1;
          if (ts < nextDueTs) {
            nextDueTs = ts;
            nextDueObligation = {
              id: ob.id,
              title: ob.title,
              nextDueAt: ob.nextDueAt,
              totalAmount: ob.totalAmount,
              asset: ob.asset,
            };
          }
        }
      }
    }

    let totalReservedUsdApprox = 0;
    for (const [asset, amt] of Object.entries(reservedByAsset)) {
      const px = APPROX_USD_PRICES[asset as ObligationAsset] ?? 1;
      totalReservedUsdApprox += amt * px;
    }

    return {
      totalCount: items.length,
      activeCount,
      draftedCount,
      dueSoonCount,
      incomingWatchCount,
      expiredCount,
      reservedByAsset,
      totalReservedUsdApprox: Number(totalReservedUsdApprox.toFixed(2)),
      nextDueObligation,
    };
  }

  async listObligations(user: AuthUser): Promise<{
    obligations: ScheduledObligation[];
    summary: ObligationDraftSummary;
  }> {
    await this.hydrate();
    await this.evaluateDueAndExpiredForOwner(user);
    const items = Array.from(this.obligationsById.values())
      .filter((ob) => this.matchesUserOwnership(ob, user))
      .sort((a, b) => {
        const rank = (s: ScheduledObligation['status']) =>
          s === 'drafted' || s === 'due'
            ? 0
            : s === 'active'
              ? 1
              : s === 'paused'
                ? 2
                : s === 'paid'
                  ? 3
                  : 4;
        const dr = rank(a.status) - rank(b.status);
        if (dr !== 0) return dr;
        if (a.priority !== b.priority) return a.priority - b.priority;
        return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      });
    return { obligations: items, summary: this.computeSummary(items) };
  }

  async createObligation(user: AuthUser, input: CreateObligationInput): Promise<ScheduledObligation> {
    await this.hydrate();
    const title = String(input.title || '').trim();
    if (!title) {
      throw new Error('Title is required (e.g. "Monthly Electricity Bill" or "Hostel debt to @david").');
    }

    const kind: ObligationKind = input.kind || 'bill';
    const asset = normalizeAsset(input.asset);
    const chain = normalizeChain(input.chain, asset);

    let recipients: ObligationRecipient[] = [];
    if (Array.isArray(input.recipients) && input.recipients.length > 0) {
      recipients = input.recipients
        .map((r) => ({
          target: String(r.target || '').trim(),
          label: r.label ? String(r.label).trim() : null,
          amount: roundMoney(Number(r.amount)),
          asset: normalizeAsset(r.asset || asset),
          chain: normalizeChain(r.chain || chain, normalizeAsset(r.asset || asset)),
        }))
        .filter((r) => r.target && r.amount > 0);
    } else if (input.recipient && String(input.recipient).trim()) {
      const amt = roundMoney(Number(input.amount));
      if (amt <= 0) throw new Error('Amount must be greater than zero.');
      recipients = [
        {
          target: String(input.recipient).trim(),
          label: null,
          amount: amt,
          asset,
          chain,
        },
      ];
    }

    const totalAmount =
      recipients.length > 0
        ? roundMoney(recipients.reduce((sum, r) => sum + r.amount, 0))
        : roundMoney(Number(input.amount));

    if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
      throw new Error('Amount must be greater than zero.');
    }

    if (kind !== 'to_get' && recipients.length === 0) {
      throw new Error(
        'Provide at least one recipient (@handle, .iwallet.sui, or wallet address), or choose "To-Get List" for a self-reserve.'
      );
    }

    const triggerType: ObligationTriggerType =
      input.triggerType ||
      (kind === 'promise' || kind === 'to_get' ? 'on_incoming_funds' : 'scheduled');

    const defaultCadence: ObligationCadence =
      triggerType === 'on_incoming_funds'
        ? 'once'
        : kind === 'allowance'
          ? 'weekly'
          : kind === 'bill' || kind === 'payroll'
            ? 'monthly'
            : 'once';
    const cadence: ObligationCadence = input.cadence || defaultCadence;
    const executionMode: ObligationExecutionMode = input.executionMode || 'auto_draft';

    const nowMs = this.nowFn();
    const nowIso = new Date(nowMs).toISOString();

    let nextDueAt: string | null = null;
    if (triggerType === 'scheduled') {
      if (input.nextDueAt && Number.isFinite(Date.parse(input.nextDueAt))) {
        nextDueAt = new Date(Date.parse(input.nextDueAt)).toISOString();
      } else {
        const d = new Date(nowMs);
        if (cadence === 'daily') d.setUTCDate(d.getUTCDate() + 1);
        else if (cadence === 'weekly') d.setUTCDate(d.getUTCDate() + 7);
        else if (cadence === 'biweekly') d.setUTCDate(d.getUTCDate() + 14);
        else if (cadence === 'monthly') d.setUTCMonth(d.getUTCMonth() + 1);
        else d.setUTCDate(d.getUTCDate() + 1);
        nextDueAt = d.toISOString();
      }
    }

    let expiresAt: string | null = null;
    if (input.expiresAt && Number.isFinite(Date.parse(input.expiresAt))) {
      expiresAt = new Date(Date.parse(input.expiresAt)).toISOString();
    }

    const maxRuns =
      typeof input.maxRuns === 'number' && Number.isFinite(input.maxRuns) && input.maxRuns >= 1
        ? Math.trunc(input.maxRuns)
        : null;

    const remindBeforeHours =
      typeof input.remindBeforeHours === 'number' &&
      Number.isFinite(input.remindBeforeHours) &&
      input.remindBeforeHours >= 0
        ? Math.min(168, Math.trunc(input.remindBeforeHours))
        : 24;

    const defaultPriority =
      kind === 'promise' ? 1 : kind === 'bill' || kind === 'payroll' ? 2 : kind === 'allowance' ? 3 : 4;
    const priority =
      typeof input.priority === 'number' && Number.isFinite(input.priority)
        ? Math.max(1, Math.min(5, Math.trunc(input.priority)))
        : defaultPriority;

    const dayOfMonth = nextDueAt ? new Date(Date.parse(nextDueAt)).getUTCDate() : null;

    const obligation: ScheduledObligation = {
      id: `obl_${crypto.randomBytes(6).toString('hex')}`,
      ownerKey: this.ownerKeyForUser(user),
      ownerGmail: user.gmail ? String(user.gmail).trim().toLowerCase() : null,
      ownerAddress: user.address ? normalizeHexAddress(user.address) : null,
      ownerIdentityId: user.agentId ? normalizeHexAddress(user.agentId) : null,
      kind,
      title,
      notes: input.notes ? String(input.notes).trim() : null,
      triggerType,
      cadence,
      executionMode,
      asset,
      chain,
      totalAmount,
      reservedAmount: 0,
      recipients,
      nextDueAt,
      expiresAt,
      maxRuns,
      remindBeforeHours,
      dayOfMonth,
      priority,
      status: 'active',
      runCount: 0,
      lastRunAt: null,
      lastDraftedAt: null,
      lastReminderAt: null,
      lastTxHash: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      history: [
        {
          at: nowIso,
          event: 'created',
          summary:
            triggerType === 'on_incoming_funds'
              ? `Created ${kind.replace('_', '-')} (${totalAmount} ${asset}) — watches incoming vault funds.`
              : `Scheduled ${cadence} ${kind} (${totalAmount} ${asset})${expiresAt ? ` until ${expiresAt.slice(0, 10)}` : ''}.`,
          amount: totalAmount,
        },
      ],
    };

    // If created with a due date that is already <= now, draft it immediately
    if (
      obligation.triggerType === 'scheduled' &&
      obligation.nextDueAt &&
      Date.parse(obligation.nextDueAt) <= nowMs
    ) {
      this.applyAutoDraft(obligation, obligation.totalAmount, nowIso, 'Due immediately upon creation');
    }

    this.obligationsById.set(obligation.id, obligation);
    await this.persist();
    return obligation;
  }

  private requireOwned(user: AuthUser, id: string): ScheduledObligation {
    const ob = this.obligationsById.get(String(id || '').trim());
    if (!ob || !this.matchesUserOwnership(ob, user)) {
      throw new Error('Scheduled bill or promise not found.');
    }
    return ob;
  }

  async updateObligation(
    user: AuthUser,
    id: string,
    patch: UpdateObligationInput
  ): Promise<ScheduledObligation> {
    await this.hydrate();
    const ob = this.requireOwned(user, id);
    const nowIso = new Date(this.nowFn()).toISOString();

    if (typeof patch.title === 'string' && patch.title.trim()) {
      ob.title = patch.title.trim();
    }
    if (patch.notes !== undefined) {
      ob.notes = patch.notes ? String(patch.notes).trim() : null;
    }
    if (patch.triggerType) ob.triggerType = patch.triggerType;
    if (patch.cadence) ob.cadence = patch.cadence;
    if (patch.executionMode) ob.executionMode = patch.executionMode;
    if (patch.asset) ob.asset = normalizeAsset(patch.asset);
    if (patch.chain) ob.chain = normalizeChain(patch.chain, ob.asset);
    if (Array.isArray(patch.recipients)) {
      const cleaned = patch.recipients
        .map((r) => ({
          target: String(r.target || '').trim(),
          label: r.label ? String(r.label).trim() : null,
          amount: roundMoney(Number(r.amount)),
          asset: normalizeAsset(r.asset || ob.asset),
          chain: normalizeChain(r.chain || ob.chain, normalizeAsset(r.asset || ob.asset)),
        }))
        .filter((r) => r.target && r.amount > 0);
      ob.recipients = cleaned;
      if (cleaned.length > 0) {
        ob.totalAmount = roundMoney(cleaned.reduce((s, r) => s + r.amount, 0));
      }
    } else if (typeof patch.amount === 'number' && Number.isFinite(patch.amount) && patch.amount > 0) {
      ob.totalAmount = roundMoney(patch.amount);
      if (ob.recipients.length === 1) {
        ob.recipients[0]!.amount = ob.totalAmount;
      }
    }
    if (patch.nextDueAt !== undefined) {
      ob.nextDueAt =
        patch.nextDueAt && Number.isFinite(Date.parse(patch.nextDueAt))
          ? new Date(Date.parse(patch.nextDueAt)).toISOString()
          : null;
      ob.dayOfMonth = ob.nextDueAt ? new Date(Date.parse(ob.nextDueAt)).getUTCDate() : ob.dayOfMonth;
    }
    if (patch.expiresAt !== undefined) {
      ob.expiresAt =
        patch.expiresAt && Number.isFinite(Date.parse(patch.expiresAt))
          ? new Date(Date.parse(patch.expiresAt)).toISOString()
          : null;
    }
    if (patch.maxRuns !== undefined) {
      ob.maxRuns =
        typeof patch.maxRuns === 'number' && patch.maxRuns >= 1 ? Math.trunc(patch.maxRuns) : null;
    }
    if (typeof patch.remindBeforeHours === 'number' && Number.isFinite(patch.remindBeforeHours)) {
      ob.remindBeforeHours = Math.max(0, Math.min(168, Math.trunc(patch.remindBeforeHours)));
    }
    if (typeof patch.priority === 'number' && Number.isFinite(patch.priority)) {
      ob.priority = Math.max(1, Math.min(5, Math.trunc(patch.priority)));
    }
    if (patch.status) {
      const prevStatus = ob.status;
      ob.status = patch.status;
      if (patch.status === 'paused' && prevStatus !== 'paused') {
        ob.history.unshift({ at: nowIso, event: 'paused', summary: 'Paused by user.' });
      } else if (patch.status === 'active' && prevStatus === 'paused') {
        ob.history.unshift({ at: nowIso, event: 'resumed', summary: 'Resumed by user.' });
      }
    }

    ob.updatedAt = nowIso;
    ob.history = ob.history.slice(0, 25);
    this.obligationsById.set(ob.id, ob);
    await this.persist();
    return ob;
  }

  async deleteObligation(user: AuthUser, id: string): Promise<{ deleted: boolean; id: string }> {
    await this.hydrate();
    const ob = this.requireOwned(user, id);
    this.obligationsById.delete(ob.id);
    await this.persist();
    return { deleted: true, id: ob.id };
  }

  async draftNow(user: AuthUser, id: string): Promise<ScheduledObligation> {
    await this.hydrate();
    const ob = this.requireOwned(user, id);
    const nowIso = new Date(this.nowFn()).toISOString();
    this.applyAutoDraft(ob, ob.totalAmount, nowIso, 'Funds drafted manually');
    this.obligationsById.set(ob.id, ob);
    await this.persist();
    return ob;
  }

  async markSettled(
    user: AuthUser,
    id: string,
    opts?: { txHash?: string | null; note?: string | null }
  ): Promise<ScheduledObligation> {
    await this.hydrate();
    const ob = this.requireOwned(user, id);
    const nowMs = this.nowFn();
    const nowIso = new Date(nowMs).toISOString();

    ob.runCount += 1;
    ob.lastRunAt = nowIso;
    ob.reservedAmount = 0;
    if (opts?.txHash) ob.lastTxHash = String(opts.txHash).trim();

    ob.history.unshift({
      at: nowIso,
      event: 'settled',
      summary:
        opts?.note ||
        `Settled ${ob.totalAmount} ${ob.asset}${opts?.txHash ? ` (tx ${opts.txHash.slice(0, 10)}…)` : ''}.`,
      amount: ob.totalAmount,
      txHash: opts?.txHash ?? null,
    });

    // Advance recurring schedules or close one-time obligations / expired schedules
    if (ob.triggerType === 'scheduled' && ob.cadence !== 'once') {
      const nextIso = advanceDueDate(ob.nextDueAt || nowIso, ob.cadence, ob.dayOfMonth);
      const reachedMaxRuns = ob.maxRuns !== null && ob.runCount >= ob.maxRuns;
      const pastExpiry =
        Boolean(ob.expiresAt && nextIso && Date.parse(nextIso) > Date.parse(ob.expiresAt)) ||
        Boolean(ob.expiresAt && nowMs >= Date.parse(ob.expiresAt));

      if (reachedMaxRuns || pastExpiry || !nextIso) {
        ob.status = 'expired';
        ob.nextDueAt = null;
        ob.history.unshift({
          at: nowIso,
          event: 'expired',
          summary: reachedMaxRuns
            ? `Completed all ${ob.maxRuns} scheduled runs.`
            : `Schedule reached expiration (${ob.expiresAt?.slice(0, 10) || 'complete'}).`,
        });
      } else {
        ob.status = 'active';
        ob.nextDueAt = nextIso;
        ob.lastReminderAt = null;
      }
    } else {
      ob.status = 'paid';
      ob.nextDueAt = null;
    }

    ob.updatedAt = nowIso;
    ob.history = ob.history.slice(0, 25);
    this.obligationsById.set(ob.id, ob);
    await this.persist();
    return ob;
  }

  private applyAutoDraft(
    ob: ScheduledObligation,
    draftAmount: number,
    nowIso: string,
    reason: string
  ): void {
    const cleanDraft = roundMoney(Math.min(ob.totalAmount, Math.max(0, draftAmount)));
    ob.reservedAmount = roundMoney(Math.min(ob.totalAmount, ob.reservedAmount + cleanDraft));
    ob.status = ob.executionMode === 'auto_draft' ? 'drafted' : 'due';
    ob.lastDraftedAt = nowIso;
    ob.updatedAt = nowIso;
    ob.history.unshift({
      at: nowIso,
      event: ob.executionMode === 'auto_draft' ? 'drafted' : 'reminded',
      summary: `${reason}: ${ob.executionMode === 'auto_draft' ? `drafted ${ob.reservedAmount} ${ob.asset}` : `due reminder (${ob.totalAmount} ${ob.asset})`}.`,
      amount: ob.reservedAmount,
    });
    ob.history = ob.history.slice(0, 25);
  }

  private pushUserAlert(
    ob: ScheduledObligation,
    payload: {
      severity: 'info' | 'warning' | 'high';
      title: string;
      summary: string;
      body: string;
    }
  ): void {
    if (!this.vaultGateway) return;
    const alert: SystemAlertWsPayload = {
      id: `obl-alert-${ob.id}-${Date.now()}`,
      chain: ob.chain,
      source: 'system_bg',
      kind: 'system_notice',
      severity: payload.severity,
      title: payload.title,
      summary: payload.summary,
      body: payload.body,
      createdAt: new Date(this.nowFn()).toISOString(),
      symbol: ob.asset,
      primaryUrl: '/chat?openBills=1',
    };
    this.vaultGateway.sendUserSystemAlert(
      {
        gmail: ob.ownerGmail || null,
        address: ob.ownerAddress || null,
        identityId: ob.ownerIdentityId || ob.ownerAddress || null,
        addresses: [ob.ownerAddress, ob.ownerIdentityId],
      },
      alert
    );
  }

  private async evaluateDueAndExpiredForOwner(user?: AuthUser): Promise<number> {
    const nowMs = this.nowFn();
    const nowIso = new Date(nowMs).toISOString();
    let changed = 0;

    for (const ob of this.obligationsById.values()) {
      if (user && !this.matchesUserOwnership(ob, user)) continue;
      if (ob.status === 'paid' || ob.status === 'cancelled' || ob.status === 'paused' || ob.status === 'expired') {
        continue;
      }

      // 1. Auto-expire schedules past their expiry date (unless already holding an unsettled draft)
      if (ob.expiresAt && nowMs >= Date.parse(ob.expiresAt) && ob.status !== 'drafted') {
        ob.status = 'expired';
        ob.updatedAt = nowIso;
        ob.history.unshift({
          at: nowIso,
          event: 'expired',
          summary: `Expired automatically on ${ob.expiresAt.slice(0, 10)}.`,
        });
        ob.history = ob.history.slice(0, 25);
        changed += 1;
        this.pushUserAlert(ob, {
          severity: 'info',
          title: `Schedule Expired: ${ob.title}`,
          summary: `Your ${ob.cadence} schedule "${ob.title}" (${ob.totalAmount} ${ob.asset}) reached its expiry date and will no longer auto-draft.`,
          body: `Your ${ob.cadence} schedule "${ob.title}" expired cleanly on ${ob.expiresAt.slice(0, 10)}. Renew it anytime in Bills & Promises.`,
        });
        continue;
      }

      if (ob.triggerType !== 'scheduled' || !ob.nextDueAt) continue;
      const dueMs = Date.parse(ob.nextDueAt);
      if (!Number.isFinite(dueMs)) continue;

      // 2. Due right now -> auto-draft funds & alert immediately!
      if (dueMs <= nowMs && ob.status === 'active') {
        this.applyAutoDraft(ob, ob.totalAmount, nowIso, 'Scheduled due date reached');
        changed += 1;
        const actionHint =
          ob.recipients.length > 1
            ? `${ob.recipients.length} payroll recipients ready`
            : ob.recipients.length === 1
              ? `to ${ob.recipients[0]!.target}`
              : 'earmarked in your draft reserve';
        const title =
          ob.executionMode === 'auto_draft'
            ? `Funds Drafted: ${ob.title} (${ob.totalAmount} ${ob.asset})`
            : `Bill Due Now: ${ob.title} (${ob.totalAmount} ${ob.asset})`;
        const summary = `${ob.title} (${ob.totalAmount} ${ob.asset} ${actionHint}) is due today. Open Bills & Promises to pay in one tap.`;
        this.pushUserAlert(ob, {
          severity: 'high',
          title,
          summary,
          body: summary,
        });
        if (ob.ownerGmail) {
          void this.sendReminderEmailFn({
            to: ob.ownerGmail,
            headline: title,
            summary,
            items: [
              {
                title: ob.title,
                amountLabel: `${ob.totalAmount} ${ob.asset}`,
                detail: `${ob.cadence.toUpperCase()} · ${actionHint}`,
              },
            ],
          }).catch(() => {});
        }
        continue;
      }

      // 3. Pre-due reminder window (e.g., 24h before due date)
      const remindLeadMs = ob.remindBeforeHours * 3_600_000;
      const alreadyRemindedThisCycle =
        Boolean(ob.lastReminderAt) &&
        Date.parse(ob.lastReminderAt!) >= dueMs - remindLeadMs - 60_000;

      if (
        ob.status === 'active' &&
        remindLeadMs > 0 &&
        dueMs - nowMs <= remindLeadMs &&
        !alreadyRemindedThisCycle
      ) {
        ob.lastReminderAt = nowIso;
        ob.updatedAt = nowIso;
        ob.history.unshift({
          at: nowIso,
          event: 'reminded',
          summary: `Upcoming reminder sent (${ob.remindBeforeHours}h before due date).`,
          amount: ob.totalAmount,
        });
        ob.history = ob.history.slice(0, 25);
        changed += 1;

        const hrsLeft = Math.max(1, Math.round((dueMs - nowMs) / 3_600_000));
        const title = `Upcoming ${ob.kind}: ${ob.title} in ${hrsLeft}h`;
        const summary = `${ob.totalAmount} ${ob.asset} will ${ob.executionMode === 'auto_draft' ? 'auto-draft' : 'be due'} in ~${hrsLeft}h${ob.expiresAt ? ` (schedule ends ${ob.expiresAt.slice(0, 10)})` : ''}.`;
        this.pushUserAlert(ob, {
          severity: 'warning',
          title,
          summary,
          body: summary,
        });
        if (ob.ownerGmail) {
          void this.sendReminderEmailFn({
            to: ob.ownerGmail,
            headline: title,
            summary,
            items: [
              {
                title: ob.title,
                amountLabel: `${ob.totalAmount} ${ob.asset}`,
                detail: `Due in ~${hrsLeft}h · ${ob.executionMode === 'auto_draft' ? 'Auto-draft enabled' : 'Reminder only'}`,
              },
            ],
          }).catch(() => {});
        }
      }
    }

    if (changed > 0) {
      await this.persist();
    }
    return changed;
  }

  async runSchedulerTickNow(): Promise<{ updatedCount: number }> {
    await this.hydrate();
    const updatedCount = await this.evaluateDueAndExpiredForOwner();
    return { updatedCount };
  }

  private async handleVaultChainEvent(evt: VaultSystemEvent): Promise<void> {
    if (evt.kind !== 'BAG_DEPOSIT') return;
    const rawFmt = String(evt.amountFormatted || '').replace(/[^0-9.]/g, '');
    const amt = Number(rawFmt);
    if (!Number.isFinite(amt) || amt <= 0) return;
    const asset = normalizeAsset(evt.symbol || 'USDC');
    await this.handleIncomingVaultFundsNotice({
      identityId: evt.identityId,
      recipientAddress: evt.identityId,
      chain: 'sui',
      asset,
      amount: amt,
      txHash: evt.txDigest,
      sourceLabel: 'Sui Vault Deposit',
    });
  }

  /**
   * Fires the instant money lands in a user's vault:
   * Automatically drafts funds in priority order across active `on_incoming_funds` promises,
   * student debts, and "to-get" reserves (plus any unfunded due bills), then pushes a crisp
   * real-time alert + email reminder so promises never slip away when money enters.
   */
  async handleIncomingVaultFundsNotice(
    notice: IncomingVaultFundsNotice
  ): Promise<IncomingFundsDraftOutcome> {
    await this.hydrate();
    const incomingAmount = roundMoney(notice.amount);
    const asset = normalizeAsset(notice.asset);
    if (incomingAmount <= 0) {
      return {
        matchedIds: [],
        draftedTotal: 0,
        asset,
        remainingFreeAmount: 0,
        alertSent: false,
        summary: 'No incoming amount to draft.',
      };
    }

    let resolvedGmail = notice.recipientGmail || null;
    if (!resolvedGmail && !this.disablePersistence) {
      const lookupAddr = notice.identityId || notice.recipientAddress || '';
      if (lookupAddr) {
        const rec = await getUserRecordByAddressOrEmail(lookupAddr).catch(() => null);
        resolvedGmail = rec?.gmail_email || null;
      }
    }

    const nowMs = this.nowFn();
    const nowIso = new Date(nowMs).toISOString();

    // Candidates: active on_incoming_funds promises/debts/to-get + any scheduled due/unfunded bills
    const candidates = Array.from(this.obligationsById.values())
      .filter((ob) => {
        if (!this.matchesIncomingNotice(ob, notice, resolvedGmail)) return false;
        if (ob.status === 'paid' || ob.status === 'cancelled' || ob.status === 'paused' || ob.status === 'expired') {
          return false;
        }
        if (ob.expiresAt && nowMs >= Date.parse(ob.expiresAt)) return false;
        if (ob.asset !== asset) return false;
        const needed = roundMoney(ob.totalAmount - ob.reservedAmount);
        if (needed <= 0) return false;
        if (ob.triggerType === 'on_incoming_funds') return true;
        if (ob.status === 'due' || (ob.status === 'drafted' && ob.reservedAmount < ob.totalAmount)) {
          return true;
        }
        return false;
      })
      .sort((a, b) => a.priority - b.priority || Date.parse(a.createdAt) - Date.parse(b.createdAt));

    if (candidates.length === 0) {
      return {
        matchedIds: [],
        draftedTotal: 0,
        asset,
        remainingFreeAmount: incomingAmount,
        alertSent: false,
        summary: 'No pending promises or bills matched this deposit.',
      };
    }

    let remaining = incomingAmount;
    const matched: Array<{ ob: ScheduledObligation; drafted: number }> = [];

    for (const ob of candidates) {
      if (remaining <= 0) break;
      const needed = roundMoney(ob.totalAmount - ob.reservedAmount);
      if (needed <= 0) continue;
      const alloc = ob.executionMode === 'auto_draft' ? roundMoney(Math.min(remaining, needed)) : 0;
      if (alloc > 0) {
        ob.reservedAmount = roundMoney(ob.reservedAmount + alloc);
        remaining = roundMoney(remaining - alloc);
        ob.status = 'drafted';
        ob.lastDraftedAt = nowIso;
      } else {
        ob.status = 'due';
      }
      ob.lastReminderAt = nowIso;
      ob.updatedAt = nowIso;
      ob.history.unshift({
        at: nowIso,
        event: 'incoming_funds_matched',
        summary:
          alloc > 0
            ? `Incoming +${incomingAmount} ${asset}: auto-drafted ${alloc} ${asset} (${ob.reservedAmount}/${ob.totalAmount} ${asset} reserved).`
            : `Incoming +${incomingAmount} ${asset}: reminder triggered for ${ob.totalAmount} ${asset}.`,
        amount: alloc || ob.totalAmount,
        txHash: notice.txHash ?? null,
      });
      ob.history = ob.history.slice(0, 25);
      this.obligationsById.set(ob.id, ob);
      matched.push({ ob, drafted: alloc });
    }

    await this.persist();

    const draftedTotal = roundMoney(matched.reduce((s, m) => s + m.drafted, 0));
    const itemSummaries = matched.map(({ ob, drafted }) => {
      const targetStr = ob.recipients[0]?.target ? ` → ${ob.recipients[0]!.target}` : ' (To-Get Reserve)';
      return `${ob.title}${targetStr}: ${drafted > 0 ? `drafted ${drafted}` : `remind ${ob.totalAmount}`} ${asset}`;
    });
    const headline = `Money landed (+${incomingAmount} ${asset}) — ${matched.length} promise${matched.length > 1 ? 's' : ''} drafted`;
    const summary = `${itemSummaries.join(' · ')}. Free to spend: ${remaining} ${asset}.`;

    const primaryOb = matched[0]!.ob;
    this.pushUserAlert(primaryOb, {
      severity: 'high',
      title: headline,
      summary,
      body: summary,
    });

    const emailTarget = primaryOb.ownerGmail || resolvedGmail;
    if (emailTarget) {
      void this.sendReminderEmailFn({
        to: emailTarget,
        headline,
        summary: `We caught your +${incomingAmount} ${asset} deposit before promises could slip your mind and set aside ${draftedTotal} ${asset} (${remaining} ${asset} left free to spend).`,
        items: matched.map(({ ob, drafted }) => ({
          title: ob.title,
          amountLabel: `${drafted > 0 ? drafted : ob.totalAmount} ${asset}`,
          detail:
            ob.recipients.length > 0
              ? `Pay ${ob.recipients.map((r) => r.target).join(', ')}`
              : 'Earmarked To-Get Reserve',
        })),
        ctaLabel: 'Review & Pay Drafts',
      }).catch(() => {});
    }

    return {
      matchedIds: matched.map((m) => m.ob.id),
      draftedTotal,
      asset,
      remainingFreeAmount: remaining,
      alertSent: true,
      summary,
    };
  }

  /** Allows authenticated user to test incoming-funds auto-drafting for their promises & to-get list. */
  async simulateIncomingFundsForUser(
    user: AuthUser,
    params: { amount: number; asset?: ObligationAsset }
  ): Promise<IncomingFundsDraftOutcome> {
    return this.handleIncomingVaultFundsNotice({
      identityId: user.agentId || null,
      recipientAddress: user.address || null,
      recipientGmail: user.gmail || null,
      chain: params.asset === 'XLM' ? 'stellar' : 'sui',
      asset: normalizeAsset(params.asset || 'USDC'),
      amount: params.amount,
      sourceLabel: 'Incoming Deposit Check',
    });
  }
}
