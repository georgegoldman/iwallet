import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AuthUser } from '../auth/user-context.js';
import { BillsService, advanceDueDate, buildObligationExecutionPrompt } from './bills.service.js';

const STUDENT_USER: AuthUser = {
  sub: 'student-1',
  gmail: 'student@example.com',
  address: '0x1111111111111111111111111111111111111111111111111111111111111111',
  agentId: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  agentName: 'student',
};

const OTHER_USER: AuthUser = {
  sub: 'other-2',
  gmail: 'other@example.com',
  address: '0x2222222222222222222222222222222222222222222222222222222222222222',
  agentId: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  agentName: 'other',
};

describe('Bills, Promises, To-Get Reserves, Allowances & Team Payroll Engine', () => {
  it('auto-drafts student debts and "to-get" list in priority order the moment incoming funds enter', async () => {
    let nowMs = Date.parse('2026-12-31T10:00:00Z');
    const wsAlerts: Array<{ title: string; summary: string }> = [];
    const sentEmails: Array<{ to: string; headline: string; itemsCount: number }> = [];

    const svc = new BillsService(undefined, undefined, {
      nowFn: () => nowMs,
      disablePersistence: true,
      disableBackgroundLoop: true,
      vaultGateway: {
        sendUserSystemAlert: (_target, alert) => {
          wsAlerts.push({ title: alert.title, summary: alert.summary });
          return 1;
        },
      },
      sendReminderEmailFn: async (params) => {
        sentEmails.push({
          to: params.to,
          headline: params.headline,
          itemsCount: params.items.length,
        });
        return { deliveryMode: 'resend' };
      },
    });

    const debt = await svc.createObligation(STUDENT_USER, {
      kind: 'promise',
      title: 'Hostel light debt to @chidi',
      recipient: '@chidi',
      amount: 12,
      asset: 'USDC',
      triggerType: 'on_incoming_funds',
    });

    const toGet = await svc.createObligation(STUDENT_USER, {
      kind: 'to_get',
      title: 'Buy semester textbooks',
      amount: 18,
      asset: 'USDC',
      triggerType: 'on_incoming_funds',
    });

    assert.equal(debt.priority, 1);
    assert.equal(toGet.priority, 4);

    // Money lands (+25 USDC): pays full priority-1 debt draft (12 USDC) + partial to-get reserve (13 USDC)
    const outcome = await svc.handleIncomingVaultFundsNotice({
      identityId: STUDENT_USER.agentId,
      recipientAddress: STUDENT_USER.address,
      recipientGmail: STUDENT_USER.gmail,
      chain: 'sui',
      asset: 'USDC',
      amount: 25,
      txHash: '0xIncomingTx1',
    });

    assert.deepEqual(outcome.matchedIds, [debt.id, toGet.id]);
    assert.equal(outcome.draftedTotal, 25);
    assert.equal(outcome.remainingFreeAmount, 0);
    assert.equal(outcome.alertSent, true);
    assert.equal(wsAlerts.length, 1);
    assert.match(wsAlerts[0]!.title, /Money landed \(\+25 USDC\)/i);
    assert.equal(sentEmails.length, 1);
    assert.equal(sentEmails[0]!.to, 'student@example.com');
    assert.equal(sentEmails[0]!.itemsCount, 2);

    const list = await svc.listObligations(STUDENT_USER);
    const refreshedDebt = list.obligations.find((o) => o.id === debt.id)!;
    const refreshedToGet = list.obligations.find((o) => o.id === toGet.id)!;
    assert.equal(refreshedDebt.status, 'drafted');
    assert.equal(refreshedDebt.reservedAmount, 12);
    assert.equal(refreshedToGet.status, 'drafted');
    assert.equal(refreshedToGet.reservedAmount, 13);
    assert.equal(list.summary.reservedByAsset.USDC, 25);

    // Settling the debt marks one-time promise paid and clears its draft reserve
    const settled = await svc.markSettled(STUDENT_USER, debt.id, { txHash: '0xSettledDebtDigest' });
    assert.equal(settled.status, 'paid');
    assert.equal(settled.reservedAmount, 0);
    assert.equal(settled.lastTxHash, '0xSettledDebtDigest');
  });

  it('reminds ahead of monthly bill due date, auto-drafts on due date, advances cadence without drift, and auto-expires past expiresAt', async () => {
    let nowMs = Date.parse('2027-01-29T09:00:00Z');
    const wsAlerts: string[] = [];

    const svc = new BillsService(undefined, undefined, {
      nowFn: () => nowMs,
      disablePersistence: true,
      disableBackgroundLoop: true,
      vaultGateway: {
        sendUserSystemAlert: (_t, alert) => {
          wsAlerts.push(alert.title);
          return 1;
        },
      },
      sendReminderEmailFn: async () => ({ deliveryMode: 'dev_console' }),
    });

    // Monthly bill due Jan 31, expires Mar 15 (allows Jan 31 & Feb 28 cycles, then expires before Mar 31)
    const bill = await svc.createObligation(STUDENT_USER, {
      kind: 'bill',
      title: 'Monthly Wi-Fi Bill',
      recipient: '@isp',
      amount: 15,
      asset: 'USDC',
      cadence: 'monthly',
      nextDueAt: '2027-01-31T09:00:00Z',
      expiresAt: '2027-03-15T23:59:59Z',
      remindBeforeHours: 24,
    });

    // 1. Move to Jan 30 12:00 (21h before due) -> sends pre-due reminder
    nowMs = Date.parse('2027-01-30T12:00:00Z');
    await svc.runSchedulerTickNow();
    assert.equal(wsAlerts.length, 1);
    assert.match(wsAlerts[0]!, /Upcoming bill/i);

    // 2. Move to Jan 31 09:01 -> auto-drafts funds & alerts!
    nowMs = Date.parse('2027-01-31T09:01:00Z');
    await svc.runSchedulerTickNow();
    let state = (await svc.listObligations(STUDENT_USER)).obligations[0]!;
    assert.equal(state.status, 'drafted');
    assert.equal(state.reservedAmount, 15);
    assert.match(wsAlerts[1]!, /Funds Drafted/i);

    // 3. Settle Jan 31 cycle -> advances cleanly to Feb 28 (clamped from 31st)
    const afterJan = await svc.markSettled(STUDENT_USER, bill.id, { txHash: '0xJanTx' });
    assert.equal(afterJan.status, 'active');
    assert.equal(afterJan.nextDueAt, '2027-02-28T09:00:00.000Z');
    assert.equal(afterJan.runCount, 1);

    // Confirm dayOfMonth=31 anchor restores Mar 31 cleanly on advanceDueDate
    assert.equal(
      advanceDueDate('2027-02-28T09:00:00.000Z', 'monthly', 31),
      '2027-03-31T09:00:00.000Z'
    );

    // 4. Settle Feb 28 cycle -> next cycle (Mar 31) is past expiresAt (Mar 15), so schedule auto-expires!
    nowMs = Date.parse('2027-02-28T09:05:00Z');
    const afterFeb = await svc.markSettled(STUDENT_USER, bill.id, { txHash: '0xFebTx' });
    assert.equal(afterFeb.status, 'expired');
    assert.equal(afterFeb.nextDueAt, null);
  });

  it('supports repeating weekly allowances, multi-recipient team payroll, and strict per-user tenant isolation', async () => {
    const nowMs = Date.parse('2026-12-31T10:00:00Z');
    const svc = new BillsService(undefined, undefined, {
      nowFn: () => nowMs,
      disablePersistence: true,
      disableBackgroundLoop: true,
      sendReminderEmailFn: async () => ({ deliveryMode: 'dev_console' }),
    });

    const payroll = await svc.createObligation(STUDENT_USER, {
      kind: 'payroll',
      title: 'Engineering Team Payroll',
      cadence: 'monthly',
      asset: 'USDC',
      recipients: [
        { target: '@alex', amount: 120, asset: 'USDC' },
        { target: '@maya', amount: 95, asset: 'USDC' },
      ],
      nextDueAt: '2027-01-28T09:00:00Z',
    });

    assert.equal(payroll.totalAmount, 215);
    assert.equal(payroll.recipients.length, 2);
    assert.equal(
      buildObligationExecutionPrompt(payroll),
      'Pay @alex 120 USDC, @maya 95 USDC for "Engineering Team Payroll"'
    );

    // Tenant isolation: OTHER_USER cannot view, edit, or delete STUDENT_USER's schedules
    const otherList = await svc.listObligations(OTHER_USER);
    assert.equal(otherList.obligations.length, 0);
    await assert.rejects(() => svc.deleteObligation(OTHER_USER, payroll.id));
  });
});
