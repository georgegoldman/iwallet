import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AuthUser } from '../auth/user-context.js';
import { mergePreferencesJson, type UserRecord } from '../user_data.js';
import { MemWalBackupService } from './memwal-backup.service.js';
import {
  buildBackupPaymentOptions,
  computeNextBackupAtMs,
  computeWalStorageRequirement,
  type BackupHoldingInput,
  type StoredMemWalBackupPrefs,
} from './memwal-backup.types.js';
import { MemWalChatSyncService } from './memwal-chat-sync.service.js';

const TEST_USER: AuthUser = {
  address: '0x111122223333444455556666777788889999aaaabbbbccccddddeeeeffff0001',
  gmail: 'backup.tester@gmail.com',
  sub: 'sub-backup-tester',
  kind: 'user',
  method: 'google',
  agentId: '0x2222222222222222222222222222222222222222222222222222222222222222',
  agentName: 'backuptester',
};

describe('WhatsApp-style MemWal Cloud Backup (Daily/Weekly/Monthly + Pay-With-Any-Asset WAL Conversion)', () => {
  it('computes realistic Walrus WAL storage cost scaling with payload size and retention schedule', () => {
    const smallDaily = computeWalStorageRequirement({
      compressedBytes: 40 * 1024,
      frequency: 'daily',
      walPriceUsd: 0.4,
    });
    const largeDaily = computeWalStorageRequirement({
      compressedBytes: 2 * 1024 * 1024,
      frequency: 'daily',
      walPriceUsd: 0.4,
    });
    const smallMonthly = computeWalStorageRequirement({
      compressedBytes: 40 * 1024,
      frequency: 'monthly',
      walPriceUsd: 0.4,
    });

    assert.equal(smallDaily.storageUnitsMb, 1);
    assert.equal(smallDaily.retentionEpochs, 30);
    assert.ok(smallDaily.walRequiredPerBackup >= 0.005);
    assert.ok(
      largeDaily.walRequiredPerBackup > smallDaily.walRequiredPerBackup * 5,
      'Larger backups must require proportionally more WAL'
    );
    assert.ok(
      smallMonthly.walRequiredPerBackup > smallDaily.walRequiredPerBackup,
      'Monthly 180-epoch retention requires more WAL than 30-epoch daily retention'
    );
  });

  it('quotes pay-with-any-asset WAL conversion when user holds zero WAL (only SUI & USDC)', () => {
    const holdings: BackupHoldingInput[] = [
      {
        coinType: '0x2::sui::SUI',
        symbol: 'SUI',
        name: 'Sui',
        decimals: 9,
        totalRaw: '5000000000', // 5 SUI
        formattedBalance: '5 SUI',
      },
      {
        coinType: '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC',
        symbol: 'USDC',
        name: 'USD Coin',
        decimals: 6,
        totalRaw: '12500000', // 12.5 USDC
        formattedBalance: '12.5 USDC',
      },
    ];

    const { options, recommendedAsset } = buildBackupPaymentOptions({
      walNeeded: 0.05,
      walPriceUsd: 0.4, // $0.02 worth of WAL
      holdings,
      livePricesUsd: { WAL: 0.4, SUI: 2.0, USDC: 1.0 },
    });

    assert.equal(recommendedAsset, 'USDC', 'Should recommend affordable stablecoin when user has no WAL');
    const suiOpt = options.find((o) => o.symbol === 'SUI');
    const usdcOpt = options.find((o) => o.symbol === 'USDC');
    assert.ok(suiOpt && usdcOpt);
    assert.equal(suiOpt.isDirectWal, false);
    assert.equal(suiOpt.canAfford, true);
    assert.ok(suiOpt.conversionRoute.includes('SUI → WAL'));
    // 0.05 WAL * $0.40 = $0.02 * 1.005 / $2.00 = 0.01005 SUI
    assert.ok(suiOpt.requiredHuman >= 0.01 && suiOpt.requiredHuman <= 0.011);
    assert.ok(usdcOpt.requiredHuman >= 0.02 && usdcOpt.requiredHuman <= 0.021);
  });

  it('computes next scheduled timestamp accurately for daily, weekly, monthly, and off', () => {
    const now = Date.UTC(2026, 11, 10, 15, 0, 0); // Dec 10, 2026 15:00 UTC
    assert.equal(computeNextBackupAtMs('off', 2, now), null);

    const nextDaily = computeNextBackupAtMs('daily', 2, now)!;
    assert.equal(new Date(nextDaily).toISOString(), '2026-12-11T02:00:00.000Z');

    const nextWeekly = computeNextBackupAtMs('weekly', 2, now)!;
    assert.equal(new Date(nextWeekly).toISOString(), '2026-12-17T02:00:00.000Z');

    const nextMonthly = computeNextBackupAtMs('monthly', 2, now)!;
    assert.equal(new Date(nextMonthly).toISOString(), '2027-01-10T02:00:00.000Z');
  });

  it('runs end-to-end backup with SUI->WAL conversion, reserve top-up in USDC, and automated daily sweep', async () => {
    const syncSvc = MemWalChatSyncService.createForTest();
    // Push 2 sample chat threads into MemWal durable store so storage metrics are non-zero
    await syncSvc.pushSegments({
      roomKey: TEST_USER.address,
      userAddress: TEST_USER.address,
      userGmail: TEST_USER.gmail,
      segments: [
        {
          segmentId: 'seg_main_1',
          roomKey: TEST_USER.address,
          minClock: 1,
          maxClock: 2,
          createdAtMs: Date.now() - 3600_000,
          nodes: [
            { nodeId: 'm1', role: 'user', contentText: 'Hello main thread', createdAtMs: Date.now() - 3600_000 },
            { nodeId: 'm2', role: 'agent', contentText: 'Hi there!', createdAtMs: Date.now() - 3595_000 },
          ],
          edges: [],
        },
        {
          segmentId: 'seg_thread_1',
          roomKey: `${TEST_USER.address}::thread::conv_daily_test`,
          minClock: 1,
          maxClock: 2,
          createdAtMs: Date.now() - 1800_000,
          nodes: [
            { nodeId: 't1', role: 'user', contentText: 'Back up my chats daily', createdAtMs: Date.now() - 1800_000 },
            { nodeId: 't2', role: 'agent', contentText: 'Done!', createdAtMs: Date.now() - 1795_000 },
          ],
          edges: [],
        },
      ],
    });

    let storedRecord: UserRecord = {
      user_address: TEST_USER.address,
      gmail_email: TEST_USER.gmail!,
      auth_mode: 'google-passkey',
      iwallet_agent_name: TEST_USER.agentName!,
      iwallet_identity_id: TEST_USER.agentId!,
      iwallet_suins_name: 'backuptester.iwallet.sui',
      agent_call_name: null,
      agent_pronunciation: null,
      active_policy_id: null,
      max_budget_sui: null,
      gas_station_tx_digest: null,
      chat_messages_json: null,
      latest_receipt_json: null,
      preferences_json: JSON.stringify({
        chatConversations: [
          { id: 'main', title: 'Main Chat', messageCount: 2, createdAtMs: Date.now() - 3600_000, updatedAtMs: Date.now() - 3595_000 },
          { id: 'conv_daily_test', title: 'Backup Chat', messageCount: 2, createdAtMs: Date.now() - 1800_000, updatedAtMs: Date.now() - 1795_000 },
        ],
      }),
      updated_at: new Date().toISOString(),
    };

    const holdings: BackupHoldingInput[] = [
      {
        coinType: '0x2::sui::SUI',
        symbol: 'SUI',
        name: 'Sui',
        decimals: 9,
        totalRaw: '10000000000', // 10 SUI (zero WAL!)
        formattedBalance: '10 SUI',
      },
      {
        coinType: '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC',
        symbol: 'USDC',
        name: 'USD Coin',
        decimals: 6,
        totalRaw: '25000000', // 25 USDC
        formattedBalance: '25 USDC',
      },
    ];

    let preparedRecipient = '';
    let txCounter = 0;

    const backupSvc = MemWalBackupService.createWithDeps({
      memwalSync: syncSvc,
      treasuryAddress: '0x9999999999999999999999999999999999999999999999999999999999999999',
      loadUserRecord: async () => storedRecord,
      listScheduledRecords: async () => [storedRecord],
      saveBackupPrefs: async ({ prefs }) => {
        const cur = JSON.parse(storedRecord.preferences_json || '{}');
        storedRecord = {
          ...storedRecord,
          preferences_json: JSON.stringify({ ...cur, memwalBackup: prefs }),
        };
      },
      fetchHoldings: async () => holdings,
      fetchSpotPricesUsd: async () => ({ WAL: 0.4, SUI: 2.0, USDC: 1.0 }),
      fetchMemorySnapshot: async () => ({
        facts: [{ key: 'favorite_token', value: 'SUI' }],
        semanticMemories: [{ text: 'User prefers conservative risk' }],
      }),
      prepareOwnerSend: async (p) => {
        preparedRecipient = p.recipientAddress;
        return {
          sendTicket: `ticket_${++txCounter}`,
          txBytesBase64: 'AQIDBA==',
          recipientAddress: p.recipientAddress,
          recipientDisplay: 'MemWal WAL Treasury',
          recipientDomain: null,
          recipientType: 'external_address',
          isExternal: true,
          coinType: p.asset || '0x2::sui::SUI',
          symbol: p.asset?.includes('usdc') ? 'USDC' : 'SUI',
          decimals: p.asset?.includes('usdc') ? 6 : 9,
          amountRaw: p.amountRaw || '1000000',
          amountFormatted: p.asset?.includes('usdc') ? '0.05 USDC' : '0.004 SUI',
          availableRaw: '10000000000',
          availableFormatted: '10 SUI',
          expiresAtMs: Date.now() + 300_000,
        } as any;
      },
      executeOwnerSend: async (p) => ({
        digest: `DigestBackupTx_${p.sendTicket}`,
        recipientAddress: preparedRecipient,
        recipientDisplay: 'MemWal WAL Treasury',
        recipientDomain: null,
        recipientType: 'external_address',
        isExternal: true,
        coinType: '0x2::sui::SUI',
        symbol: p.sendTicket === 'ticket_2' ? 'USDC' : 'SUI',
        amountRaw: '3500000',
        amountFormatted: p.sendTicket === 'ticket_2' ? '0.048 USDC' : '0.0035 SUI',
      } as any),
    });

    // 1. User configures Daily backup paying with SUI (no WAL held!)
    const cfgStatus = await backupSvc.updateBackupConfig(TEST_USER, {
      frequency: 'daily',
      preferredHourUtc: 2,
      paymentAsset: 'SUI',
      includeMemory: true,
    });
    assert.equal(cfgStatus.config.frequency, 'daily');
    assert.equal(cfgStatus.config.paymentAsset, 'SUI');
    assert.equal(cfgStatus.estimate.totalThreads, 2);
    assert.equal(cfgStatus.estimate.totalMessages, 4);
    assert.equal(cfgStatus.estimate.memoryItemCount, 2);
    assert.ok(cfgStatus.schedule.nextBackupAtMs && cfgStatus.schedule.nextBackupAtMs > Date.now());

    // 2. Trying to run from empty reserve signals `needsPayment: true`
    const dryRun = await backupSvc.runManualBackupFromReserve(TEST_USER);
    assert.equal(dryRun.ok, false);
    if (!dryRun.ok) {
      assert.equal(dryRun.needsPayment, true);
      assert.ok(dryRun.shortfallWal > 0);
    }

    // 3. Prepare & execute 1-backup payment in SUI -> auto-converted to WAL + immediately commits to MemWal!
    const preparedNow = await backupSvc.prepareBackupPayment(TEST_USER, {
      asset: 'SUI',
      backupCount: 1,
      mode: 'backup_now',
    });
    assert.equal(preparedNow.quote.assetSymbol, 'SUI');
    assert.equal(preparedNow.quote.isDirectWal, false);
    assert.ok(preparedNow.quote.conversionRoute.includes('SUI → WAL'));
    assert.equal(
      preparedRecipient,
      '0x9999999999999999999999999999999999999999999999999999999999999999'
    );

    const execNow = await backupSvc.executeBackupPayment(TEST_USER, {
      sendTicket: preparedNow.preparedSend.sendTicket,
      txBytesBase64: preparedNow.preparedSend.txBytesBase64,
      passkeySignature: 'fake-passkey-sig',
      quote: preparedNow.quote,
    });
    assert.equal(execNow.txDigest, 'DigestBackupTx_ticket_1');
    assert.ok(execNow.backupRun);
    assert.equal(execNow.backupRun!.status, 'completed');
    assert.equal(execNow.backupRun!.walrusStatus, 'committed_walrus');
    assert.equal(execNow.backupRun!.paidAsset, 'SUI');
    assert.equal(execNow.backupRun!.threadsCount, 2);
    assert.equal(execNow.backupRun!.messagesCount, 4);
    assert.equal(execNow.backupRun!.memoryItemCount, 2);
    assert.equal(execNow.status.reserve.totalBackupsCompleted, 1);

    // 4. Pre-fund reserve with 2 backups paid in USDC -> then trigger automated daily scheduled sweep!
    const preparedTopUp = await backupSvc.prepareBackupPayment(TEST_USER, {
      asset: 'USDC',
      backupCount: 2,
      mode: 'topup_reserve',
    });
    assert.equal(preparedTopUp.quote.assetSymbol, 'USDC');
    const execTopUp = await backupSvc.executeBackupPayment(TEST_USER, {
      sendTicket: preparedTopUp.preparedSend.sendTicket,
      txBytesBase64: preparedTopUp.preparedSend.txBytesBase64,
      passkeySignature: 'fake-passkey-sig-2',
      quote: preparedTopUp.quote,
    });
    assert.equal(execTopUp.backupRun, null);
    assert.equal(execTopUp.status.reserve.estimatedBackupsRemaining, 2);

    // Advance time past `nextBackupAtMs` and run scheduled daily sweep
    const dueTimeMs = (execTopUp.status.schedule.nextBackupAtMs || Date.now()) + 60_000;
    const sweep1 = await backupSvc.runScheduledSweep(dueTimeMs);
    assert.equal(sweep1.completed, 1);
    assert.equal(sweep1.needsTopUp, 0);

    const afterSweep1 = await backupSvc.getBackupStatus(TEST_USER);
    assert.equal(afterSweep1.reserve.totalBackupsCompleted, 2);
    assert.equal(afterSweep1.reserve.estimatedBackupsRemaining, 1);
    assert.equal(afterSweep1.history[0]?.trigger, 'scheduled');
    assert.equal(afterSweep1.history[0]?.walrusStatus, 'committed_walrus');

    // Run 2nd scheduled sweep (consumes last credit), then 3rd scheduled sweep -> cleanly reports needs_topup
    const dueTime2 = (afterSweep1.schedule.nextBackupAtMs || dueTimeMs) + 60_000;
    const sweep2 = await backupSvc.runScheduledSweep(dueTime2);
    assert.equal(sweep2.completed, 1);

    const afterSweep2 = await backupSvc.getBackupStatus(TEST_USER);
    const dueTime3 = (afterSweep2.schedule.nextBackupAtMs || dueTime2) + 60_000;
    const sweep3 = await backupSvc.runScheduledSweep(dueTime3);
    assert.equal(sweep3.completed, 0);
    assert.equal(sweep3.needsTopUp, 1);

    const afterSweep3 = await backupSvc.getBackupStatus(TEST_USER);
    assert.equal(afterSweep3.schedule.lastBackupStatus, 'needs_topup');
    assert.ok(afterSweep3.schedule.lastBackupError?.includes('WAL'));
  });

  it('mergePreferencesJson preserves memwalBackup reserve and history across unrelated preference saves', () => {
    const existing = JSON.stringify({
      memwalBackup: {
        version: 1,
        config: { frequency: 'daily', preferredHourUtc: 2, paymentAsset: 'SUI', includeMemory: true, autoConvertToWal: true, updatedAtMs: 100 },
        reserve: { walCreditsBalance: 1.5, totalWalSpent: 0.2, totalBackupsCompleted: 5, lastTopUpAtMs: 100, lastTopUpAsset: 'USDC', lastTopUpAmountHuman: '0.6 USDC', lastTopUpTxDigest: '0xabc' },
        history: [{ id: 'bkp_1', status: 'completed' } as any],
      } satisfies Partial<StoredMemWalBackupPrefs>,
    });

    const mergedRaw = mergePreferencesJson(
      existing,
      JSON.stringify({ voicePersona: { voiceName: 'Aoede' } })
    );
    const merged = JSON.parse(mergedRaw || '{}');
    assert.equal(merged.memwalBackup.config.frequency, 'daily');
    assert.equal(merged.memwalBackup.reserve.walCreditsBalance, 1.5);
    assert.equal(merged.memwalBackup.history.length, 1);
    assert.equal(merged.voicePersona.voiceName, 'Aoede');
  });
});
