import assert from 'node:assert/strict';
import test from 'node:test';
import { computePtbHash, createAgentDelta } from './agent-delta.js';
import { OrchestratorStateStore, StateCasConflictError } from './state-store.js';

test('OrchestratorStateStore enforces single-writer CAS transitions and binds Sui IIdentity version', async () => {
  let fakeNow = 1_700_000_000_000;
  const store = new OrchestratorStateStore({ inMemoryOnly: true, now: () => fakeNow });

  const v1 = await store.loadOrInit({
    scopeKey: '0xabc123',
    userId: 'user-1',
    sessionId: 'sess-1',
    identityId: '0xabc123',
    suiIdentityVersion: '42',
  });
  assert.equal(v1.memVersion, 1);
  assert.equal(v1.suiIdentityVersion, '42');
  assert.equal(Object.isFrozen(v1.state), true);

  const legs = [{ kind: 'spot_aggregator_swap', fromAsset: 'SUI', toAsset: 'USDC', amount: 5 }];
  const ptbHash = computePtbHash(legs);
  const quoteDelta = createAgentDelta({
    specialist: 'deepbook',
    capability: 'execute_spot_swap',
    baseMemVersion: 1,
    baseSuiIdentityVersion: '42',
    kind: 'prepared_ptb',
    summary: 'Prepared swap 5 SUI -> 8.2 USDC via Cetus Aggregator',
    speakableQuote: 'Ready to swap 5 SUI for about 8.2 USDC. Say confirm to proceed.',
    riskCheck: { allowed: true, estimatedNotionalUsd: 8.2 },
    preparedPtb: {
      ptbHash,
      legs,
      requiresVoiceConfirmation: true,
      ttlMs: 30_000,
    },
    observations: [{ kind: 'execution', summary: 'Quoted 5 SUI -> 8.2 USDC' }],
  });

  // v1 -> v2 commits pending voice-gated action
  const v2 = await store.commitDelta({
    scopeKey: '0xabc123',
    expectedMemVersion: 1,
    delta: quoteDelta,
  });
  assert.equal(v2.memVersion, 2);
  assert.equal(v2.pendingAction?.status, 'pending');
  assert.equal(v2.pendingAction?.ptbHash, ptbHash);

  // Stale writer attempting to commit against memVersion=1 MUST fail with CAS conflict
  await assert.rejects(
    () =>
      store.commitDelta({
        scopeKey: '0xabc123',
        expectedMemVersion: 1,
        delta: quoteDelta,
      }),
    (err: any) => err instanceof StateCasConflictError && err.actualVersion === 2
  );

  // Voice confirmation resolves v2 -> v3
  const { row: v3, action } = await store.resolvePendingAction({
    scopeKey: '0xabc123',
    expectedMemVersion: 2,
    decision: 'confirmed',
    expectedPtbHash: ptbHash,
  });
  assert.equal(v3.memVersion, 3);
  assert.equal(action.status, 'confirmed');

  // On-chain settlement mints v4 locked to new Sui IIdentityV2 version v43
  const settledDelta = createAgentDelta({
    specialist: 'deepbook',
    capability: 'execute_spot_swap',
    baseMemVersion: 3,
    baseSuiIdentityVersion: '42',
    kind: 'executed_tx',
    summary: 'Swapped 5 SUI -> 8.19 USDC',
    riskCheck: { allowed: true },
    settlement: {
      digest: 'DigestSwap42to43',
      newSuiIdentityVersion: '43',
      objectChanges: [{ objectId: '0xabc123', objectType: 'IIdentityV2', changeKind: 'mutated', version: '43' }],
    },
    observations: [{ kind: 'execution', summary: 'Confirmed on Sui digest DigestSwap42to43' }],
  });

  const v4 = await store.commitDelta({
    scopeKey: '0xabc123',
    expectedMemVersion: 3,
    delta: settledDelta,
    pendingAction: null,
  });
  assert.equal(v4.memVersion, 4);
  assert.equal(v4.suiIdentityVersion, '43');
  assert.equal(v4.txDigest, 'DigestSwap42to43');
  assert.equal(store.getHistory('0xabc123').length, 4);

  // Test Voice Confirmation Gate TTL expiry
  const v5 = await store.commitDelta({
    scopeKey: '0xabc123',
    expectedMemVersion: 4,
    delta: createAgentDelta({
      specialist: 'prediction',
      capability: 'buy_outcome_shares',
      baseMemVersion: 4,
      baseSuiIdentityVersion: '43',
      kind: 'prepared_ptb',
      summary: 'Bet 2 SUI on YES',
      riskCheck: { allowed: true },
      preparedPtb: { ptbHash: 'hash-bet', legs: [], requiresVoiceConfirmation: true, ttlMs: 10_000 },
      observations: [],
    }),
  });
  assert.equal(v5.pendingAction?.status, 'pending');
  fakeNow += 15_000;
  await assert.rejects(
    () =>
      store.resolvePendingAction({
        scopeKey: '0xabc123',
        expectedMemVersion: 5,
        decision: 'confirmed',
      }),
    /VOICE_GATE_EXPIRED/
  );
});
