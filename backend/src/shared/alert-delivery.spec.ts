import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  WATCHER_NOTIFICATION_TTL_MS,
  isEphemeralWatcherMemoryEntry,
  isWatcherNotificationExpired,
  pruneExpiredWatcherNotifications,
} from './alert-delivery.engine.js';
import { SuiAlertBriefService } from '../sui-guard/sui-alert-brief.service.js';
import { MemWalBackupService } from '../chat-dag/memwal-backup.service.js';

describe('Watcher Notification 72h Ephemeral TTL & Backup Exclusion', () => {
  it('expires watcher notifications at 72 hours and retains younger entries', () => {
    const now = 1_780_000_000_000;
    const freshIso = new Date(now - (WATCHER_NOTIFICATION_TTL_MS - 60_000)).toISOString();
    const expiredExactIso = new Date(now - WATCHER_NOTIFICATION_TTL_MS).toISOString();
    const expiredOldIso = new Date(now - WATCHER_NOTIFICATION_TTL_MS - 3_600_000).toISOString();

    assert.equal(isWatcherNotificationExpired(freshIso, now), false);
    assert.equal(isWatcherNotificationExpired(expiredExactIso, now), true);
    assert.equal(isWatcherNotificationExpired(expiredOldIso, now), true);

    const pruned = pruneExpiredWatcherNotifications(
      [
        { id: 'fresh', createdAt: freshIso },
        { id: 'exact72h', createdAt: expiredExactIso },
        { id: 'old73h', createdAt: expiredOldIso },
      ],
      now
    );
    assert.deepEqual(
      pruned.map((p) => p.id),
      ['fresh']
    );
  });

  it('prunes watcher alerts older than 72 hours out of SuiAlertBriefService feed memory', async () => {
    const svc = new SuiAlertBriefService();
    const baseMs = Date.now();
    const oldMs = baseMs - WATCHER_NOTIFICATION_TTL_MS - 60_000;

    await svc.pushAlert({
      id: 'sui-spike-OLD-1',
      chain: 'sui',
      kind: 'spike_alert',
      source: 'sui_bg_cron',
      severity: 'high',
      title: 'OLD moved +15% on Sui',
      summary: 'Old spike',
      body: 'Old spike',
      createdAt: new Date(oldMs).toISOString(),
      symbol: 'OLD',
    });

    await svc.pushAlert({
      id: 'sui-spike-SUI-2',
      chain: 'sui',
      kind: 'spike_alert',
      source: 'sui_bg_cron',
      severity: 'warning',
      title: 'SUI moved +9% on Sui',
      summary: 'Fresh spike',
      body: 'Fresh spike',
      createdAt: new Date(baseMs).toISOString(),
      symbol: 'SUI',
    });

    const liveFeed = svc.getFeed(baseMs);
    assert.deepEqual(
      liveFeed.map((f) => f.id),
      ['sui-spike-SUI-2']
    );

    // 72 hours later, the fresh alert also auto-expires from RAM
    const after72h = svc.getFeed(baseMs + WATCHER_NOTIFICATION_TTL_MS + 1_000);
    assert.equal(after72h.length, 0);
  });

  it('excludes ephemeral watcher notifications from MemWal cloud backups while preserving user memory', async () => {
    assert.equal(
      isEphemeralWatcherMemoryEntry({ id: 'sui-spike-NAVX-1', source: 'sui_bg_cron', kind: 'spike_alert' }),
      true
    );
    assert.equal(
      isEphemeralWatcherMemoryEntry({ key: 'stellar-brief-99', kind: 'daily_brief' }),
      true
    );
    assert.equal(
      isEphemeralWatcherMemoryEntry({ key: 'user_preference:debt_reminder', category: 'finance', value: 'Repay Tunde 15k' }),
      false
    );

    const backupSvc = MemWalBackupService.createWithDeps({
      loadUserRecord: async () => null,
      fetchHoldings: async () => [],
      fetchSpotPricesUsd: async () => ({ WAL: 0.4, SUI: 2.0, USDC: 1.0 }),
      fetchMemorySnapshot: async () => ({
        facts: [
          { key: 'debt:tunde', category: 'finance', value: 'Repay Tunde 15,000 NGN' },
          { key: 'sui-spike-CETUS-123', source: 'sui_bg_cron', kind: 'spike_alert', value: 'CETUS +9%' },
        ],
        semanticMemories: [
          { id: 'mem-1', category: 'preference', content: 'Always settle invoices in USDC on Stellar' },
          { id: 'stellar-brief-456', kind: 'daily_brief', source: 'stellar_bg_cron', content: 'Pool scout brief' },
        ],
      }),
    });

    const status = await backupSvc.getBackupStatus({
      address: '0x' + '11'.repeat(32),
      gmail: 'ada@example.com',
      sub: 'ada@example.com',
      kind: 'user',
      method: 'google',
    });

    // Only the 2 real user memory items are counted for backup (the 2 watcher alerts are excluded!)
    assert.equal(status.estimate.memoryItemCount, 2);
  });
});
