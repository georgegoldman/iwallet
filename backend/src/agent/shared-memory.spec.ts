import assert from 'node:assert/strict';
import test from 'node:test';
import {
  advanceSharedMemory,
  createInitialSharedMemory,
  projectSharedMemoryContextSlice,
  rollbackSharedMemory,
  summarizeSharedMemoryLineage,
} from './shared-memory.js';

const testCtx = {
  userId: '0x111122223333444455556666777788889999aaaabbbbccccddddeeeeffff0000',
  sessionId: 'live-test-session',
};

test('shared memory forms an immutable v1 -> v2 -> v3 snapshot chain with frozen previousState links', () => {
  const v1 = createInitialSharedMemory(testCtx);
  assert.equal(v1.version, 1);
  assert.equal(v1.versionTag, 'v1');
  assert.equal(v1.previousVersion, null);
  assert.equal(v1.previousState, null);
  assert.equal(Object.isFrozen(v1), true);
  assert.equal(Object.isFrozen(v1.executionStack), true);

  const v2 = advanceSharedMemory(v1, {
    authorAgent: 'wallet-execution-agent',
    summary: 'Loaded vault balances for @alice.iwallet.sui',
    walletSnapshot: {
      suinsName: 'alice.iwallet.sui',
      suiBalance: '12.5',
      usdcBalance: '45.0',
      heldTokens: [{ symbol: 'SUI', balance: '12.5' }],
    },
    observations: [
      {
        kind: 'wallet',
        summary: 'Vault holds 12.5 SUI and 45 USDC',
      },
    ],
  });

  assert.equal(v2.version, 2);
  assert.equal(v2.versionTag, 'v2');
  assert.equal(v2.previousVersion, 1);
  assert.strictEqual(v2.previousState, v1);
  assert.notEqual(v2.stateHash, v1.stateHash);
  assert.equal(Object.isFrozen(v2), true);
  assert.equal(Object.isFrozen(v2.walletSnapshot), true);
  assert.equal(Object.isFrozen(v2.walletSnapshot?.heldTokens), true);

  // Strict immutability: advancing to v2 never mutates v1
  assert.equal(v1.version, 1);
  assert.equal(v1.walletSnapshot, null);
  assert.equal(v1.observations.length, 0);

  // Attempting to mutate frozen slices throws in strict mode
  assert.throws(() => {
    (v2 as unknown as { version: number }).version = 99;
  }, TypeError);
  assert.throws(() => {
    (v2.walletSnapshot as unknown as { suiBalance: string }).suiBalance = '999';
  }, TypeError);

  const v3 = advanceSharedMemory(v2, {
    authorAgent: 'market-research-agent',
    summary: 'Evaluated SUI 7d probabilistic forecast',
    latestForecast: {
      asset: 'SUI',
      horizon: '7d',
      spotPriceUsd: 1.82,
      directionalBias: 'BULLISH',
      confidenceScore: 71,
      observedMarketSignals: ['Positive buy pressure (58%) across SUI pools'],
      executiveSummary: 'SUI trades near $1.82 with accumulation flow.',
    },
    observations: [
      {
        kind: 'forecast',
        summary: 'SUI 7d BULLISH (71% conf) at $1.82',
      },
    ],
  });

  assert.equal(v3.version, 3);
  assert.equal(v3.versionTag, 'v3');
  assert.equal(v3.previousVersion, 2);
  assert.strictEqual(v3.previousState, v2);
  assert.strictEqual(v3.previousState?.previousState, v1);

  // Preserves prior wallet snapshot while keeping v2 free of v3 forecast
  assert.equal(v3.walletSnapshot?.suiBalance, '12.5');
  assert.equal(v2.latestForecast, null);
  assert.equal(v2.observations.length, 1);
  assert.equal(v3.observations.length, 2);

  // Rollback walks previousState pointers back accurately
  assert.strictEqual(rollbackSharedMemory(v3, 2), v2);
  assert.strictEqual(rollbackSharedMemory(v3, 1), v1);
  assert.equal(rollbackSharedMemory(v3, 99), null);

  // Lineage & context projection never embed the nested previousState chain
  const lineage = summarizeSharedMemoryLineage(v3);
  assert.deepEqual(lineage.lineage, [
    'v1:gemini-orchestrator',
    'v2:wallet-execution-agent',
    'v3:market-research-agent',
  ]);
  const projected = projectSharedMemoryContextSlice(v3);
  assert.ok(projected);
  assert.equal('previousState' in projected, false);
  assert.equal(projected.versionTag, 'v3');

  // Chain-only LLM projection strips cached walletSnapshot and wallet observations while keeping lineage & forecast
  const chainOnlyProjection = projectSharedMemoryContextSlice(v3, { includeWalletSnapshot: false });
  assert.ok(chainOnlyProjection);
  assert.equal('walletSnapshot' in chainOnlyProjection, false);
  assert.equal(chainOnlyProjection.versionTag, 'v3');
  assert.ok(chainOnlyProjection.latestForecast);
  const obsList = (chainOnlyProjection.recentObservations || []) as Array<{ kind: string }>;
  assert.equal(obsList.some((o) => o.kind === 'wallet'), false);
  assert.equal(obsList.some((o) => o.kind === 'forecast'), true);

  // Explicitly invalidating walletSnapshot via `null` clears cached balances on subsequent version
  const v4 = advanceSharedMemory(v3, {
    authorAgent: 'wallet-execution-agent',
    summary: 'Executed send_asset',
    walletSnapshot: null,
  });
  assert.equal(v4.walletSnapshot, null);
  assert.equal(v3.walletSnapshot?.suiBalance, '12.5');
});
