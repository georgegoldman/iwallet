import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isSuiSharedObjectVersionConflict,
  withIdentityTxQueue,
} from './identity-tx-queue.js';

test('withIdentityTxQueue enforces strict FIFO sequential order per identityId while allowing different identities in parallel', async () => {
  const order: string[] = [];

  const jobA1 = withIdentityTxQueue(
    '0xIdentityA',
    async () => {
      order.push('A1-start');
      await new Promise((r) => setTimeout(r, 30));
      order.push('A1-end');
      return 'A1';
    },
    'swap'
  );
  const jobA2 = withIdentityTxQueue(
    '0xidentitya',
    async () => {
      order.push('A2-start');
      await new Promise((r) => setTimeout(r, 10));
      order.push('A2-end');
      return 'A2';
    },
    'bet'
  );
  const jobB1 = withIdentityTxQueue(
    '0xIdentityB',
    async () => {
      order.push('B1-start');
      await new Promise((r) => setTimeout(r, 5));
      order.push('B1-end');
      return 'B1';
    },
    'nft'
  );

  const results = await Promise.all([jobA1, jobA2, jobB1]);
  assert.deepEqual(results, ['A1', 'A2', 'B1']);
  assert.ok(
    order.indexOf('A1-end') < order.indexOf('A2-start'),
    `Expected A1 to finish before A2 started, got: ${order.join(', ')}`
  );
});

test('withIdentityTxQueue retries transient Sui shared-object version conflicts and succeeds', async () => {
  let attempts = 0;
  const out = await withIdentityTxQueue(
    '0xConflictVault',
    async () => {
      attempts += 1;
      if (attempts < 2) {
        throw new Error('ObjectVersionUnavailableForConsumption: IIdentityV2 v42 locked');
      }
      return 'confirmed-v43';
    },
    'prediction_bet',
    { maxVersionRetries: 2, retryBackoffMs: 10, sleep: async () => {} }
  );

  assert.equal(out, 'confirmed-v43');
  assert.equal(attempts, 2);
  assert.equal(isSuiSharedObjectVersionConflict(new Error('stale object version')), true);
  assert.equal(isSuiSharedObjectVersionConflict(new Error('InsufficientBalance')), false);
});
