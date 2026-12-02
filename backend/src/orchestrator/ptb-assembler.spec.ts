import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import { Transaction } from '@mysten/sui/transactions';
import { buildReceiptFromStep } from '../agent/receipts.js';
import { DEEPBOOK_TESTNET_COINS, resolveDeepBookSwapRoute } from '../deepbook/deepbook.service.js';
import { executePendingZkBundleOnServer, executePendingZkIntentOnServer } from '../zk/zk-executor.js';
import { OrchestratorBlackboard } from './blackboard.js';
import { OrchestratorService } from './orchestrator.service.js';
import { OrchestratorPlanner } from './planner.js';
import {
  assembleAtomicPtb,
  checkTasksFusibility,
  dryRunAtomicPtb,
  prepareOrExecuteAtomicPtbBundle,
  type AtomicPtbDeps,
  type PtbLegSpec,
} from './ptb-assembler.js';
import { OrchestratorScheduler } from './scheduler.js';
import { SpecialistRegistry } from './specialists/registry.js';
import { createDeepBookVenueAdapter } from './specialists/venue-adapters.js';
import type { PlannedTaskSpec, SpecialistAgent } from './types.js';

const IDENTITY_ID = '0x' + '11'.repeat(32);
const IDENTITY_HASH_HEX = '0x' + '22'.repeat(32);
const ALICE_ADDR = '0x' + 'aa'.repeat(32);
const BOB_ADDR = '0x' + 'bb'.repeat(32);
const BALANCE_MANAGER_ID = '0x' + 'cc'.repeat(32);
const DUMMY_PROOF_HEX = '0x' + 'ab'.repeat(128);
const DUMMY_PUB_HEX = '0x' + 'cd'.repeat(64);

function makeBlackboard(utterance?: string): OrchestratorBlackboard {
  const user = { address: '0x' + '99'.repeat(32) };
  const bb = new OrchestratorBlackboard(
    'plan-ptb',
    OrchestratorService.createTestSharedMemory(user as any, 'sess-ptb'),
    { serverAuthorizedExternal: true }
  );
  if (utterance) bb.seedEntitiesFromUtterance(utterance);
  return bb;
}

describe('Orchestrator Phase 3 — Atomic Cross-Agent PTB Assembler', () => {
  it('enforces safe-by-construction fusibility rules across multi-send, swap+limit, and swap->send proceeds', () => {
    // 1. Multi-send with known upfront amounts and resolved 0x recipients -> fusible
    const multiSendTasks: PlannedTaskSpec[] = [
      {
        id: 't1',
        specialist: 'wallet',
        capability: 'send_asset',
        goal: 'Send 1 SUI to Alice',
        inputs: { asset: 'SUI', amount: 1, recipientAddress: ALICE_ADDR },
        dependsOn: [],
        kind: 'commit',
      },
      {
        id: 't2',
        specialist: 'wallet',
        capability: 'send_asset',
        goal: 'Send 2 SUI to Bob',
        inputs: { asset: 'SUI', amount: 2, recipientAddress: BOB_ADDR },
        dependsOn: [],
        kind: 'commit',
      },
    ];
    const rMulti = checkTasksFusibility(multiSendTasks);
    assert.equal(rMulti.fusible, true);
    if (rMulti.fusible) {
      assert.equal(rMulti.legs.length, 2);
      assert.equal(rMulti.legs[0]?.kind, 'transfer');
      assert.equal(rMulti.legs[1]?.kind, 'transfer');
    }

    // 2. Swap + dependent Limit Order -> fusible (swap output flows into BalanceManager in-tx)
    const swapAndLimitTasks: PlannedTaskSpec[] = [
      {
        id: 's1',
        specialist: 'wallet',
        capability: 'swap',
        goal: 'Swap 5 SUI to USDC',
        inputs: { fromAsset: 'SUI', toAsset: 'USDC', amount: 5 },
        dependsOn: [],
        kind: 'commit',
      },
      {
        id: 'l1',
        specialist: 'deepbook',
        capability: 'place_limit_order',
        goal: 'Place BUY limit order for 2 SUI at 0.8 DBUSDC',
        inputs: { poolKey: 'SUI_DBUSDC', side: 'BUY', price: 0.8, quantity: 2 },
        dependsOn: ['s1'],
        kind: 'commit',
      },
    ];
    const rSwapLimit = checkTasksFusibility(swapAndLimitTasks);
    assert.equal(rSwapLimit.fusible, true);
    if (rSwapLimit.fusible) {
      assert.equal(rSwapLimit.legs[0]?.kind, 'deepbook_swap');
      assert.equal(rSwapLimit.legs[1]?.kind, 'deepbook_limit_order');
      if (rSwapLimit.legs[0]?.kind === 'deepbook_swap') {
        assert.equal(rSwapLimit.legs[0].returnProceedsToVault, false);
      }
      if (rSwapLimit.legs[1]?.kind === 'deepbook_limit_order') {
        assert.equal(rSwapLimit.legs[1].fundFromPriorSwapTaskId, 's1');
      }
    }

    // 3. Swap -> external send of swapped proceeds -> MUST decline fusion (SEQUENTIAL_SAGA_REQUIRED)
    const swapThenSendProceeds: PlannedTaskSpec[] = [
      {
        id: 's1',
        specialist: 'wallet',
        capability: 'swap',
        goal: 'Swap 5 SUI to USDC',
        inputs: { fromAsset: 'SUI', toAsset: 'USDC', amount: 5 },
        dependsOn: [],
        kind: 'commit',
      },
      {
        id: 't2',
        specialist: 'wallet',
        capability: 'send_asset',
        goal: 'Send the USDC proceeds to Alice',
        inputs: { asset: 'USDC', amount: 3, recipientAddress: ALICE_ADDR },
        dependsOn: ['s1'],
        kind: 'commit',
      },
    ];
    const rSaga = checkTasksFusibility(swapThenSendProceeds);
    assert.equal(rSaga.fusible, false);
    if (!rSaga.fusible) {
      assert.equal(rSaga.reason, 'SEQUENTIAL_SAGA_REQUIRED');
    }

    // 4. Single leg -> SINGLE_LEG
    const rSingle = checkTasksFusibility([multiSendTasks[0]!]);
    assert.equal(rSingle.fusible, false);
    if (!rSingle.fusible) {
      assert.equal(rSingle.reason, 'SINGLE_LEG');
    }

    // 5. Unresolved recipient becomes fusible once resolved on blackboard
    const bb = makeBlackboard();
    const unresolvedTasks: PlannedTaskSpec[] = [
      {
        id: 's1',
        specialist: 'wallet',
        capability: 'swap',
        goal: 'Swap 2 SUI to USDC',
        inputs: { fromAsset: 'SUI', toAsset: 'USDC', amount: 2 },
        dependsOn: [],
        kind: 'commit',
      },
      {
        id: 't2',
        specialist: 'wallet',
        capability: 'send_asset',
        goal: 'Send 1 SUI to @alice',
        inputs: { asset: 'SUI', amount: 1, recipient: '@alice' },
        dependsOn: [],
        kind: 'commit',
      },
    ];
    const beforeResolve = checkTasksFusibility(unresolvedTasks, bb);
    assert.equal(beforeResolve.fusible, false);
    if (!beforeResolve.fusible) assert.equal(beforeResolve.reason, 'UNRESOLVED_RECIPIENT');

    bb.recordEntity({
      key: 'recipient:@alice',
      kind: 'recipient',
      label: '@alice',
      value: ALICE_ADDR,
      domain: 'alice.iwallet.sui',
      verified: true,
      source: 'tool_result',
      isExternal: false,
    });
    const afterResolve = checkTasksFusibility(unresolvedTasks, bb);
    assert.equal(afterResolve.fusible, true);
  });

  it('assembles a multi-send atomic PTB staging each coinType once, deferring unstage, and attaching one trace link', async () => {
    const tx = new Transaction();
    const callLog: string[] = [];
    const skipStagingFlags: boolean[] = [];
    const deferUnstageFlags: boolean[] = [];

    const deps: AtomicPtbDeps = {
      buildServerWithdrawal: (async (_tx: Transaction, p: any) => {
        skipStagingFlags.push(Boolean(p.skipStaging));
        deferUnstageFlags.push(Boolean(p.deferUnstage));
        callLog.push(`withdraw:${p.asset}:${p.amount}:${p.recipientAddress.slice(0, 6)}`);
        return {
          withdrawnCoin: { $kind: 'NestedResult', NestedResult: [0, 0] } as any,
          agent: { name: 'goldman_bot' },
          identityId: IDENTITY_ID,
          resolvedAsset: { coinType: '0x2::sui::SUI', symbol: 'SUI', decimals: 9 },
          resolvedBagKey: '0x2::sui::SUI',
          packageId: '0x1',
          amountBase: BigInt(Math.round(Number(p.amount) * 1e9)),
        };
      }) as any,
      appendTransfer: ((_tx: Transaction, p: any) => {
        callLog.push(`transfer:${p.recipientAddress.slice(0, 6)}`);
      }) as any,
      appendUnstage: ((_tx: Transaction, p: any) => {
        callLog.push(`unstage:${p.coinType}`);
      }) as any,
      attachTraceLink: ((_tx: Transaction, id: any, protocol: string, action: string) => {
        callLog.push(`trace:${protocol}:${action}:${String(id).slice(0, 6)}`);
      }) as any,
    };

    const legs: PtbLegSpec[] = [
      { kind: 'transfer', taskId: 't1', asset: 'SUI', amount: 1, recipientAddress: ALICE_ADDR },
      { kind: 'transfer', taskId: 't2', asset: 'SUI', amount: 2, recipientAddress: BOB_ADDR },
    ];

    const out = await assembleAtomicPtb(tx, { legs, deps });

    assert.equal(out.withdrawnCount, 2);
    assert.deepEqual(skipStagingFlags, [false, true], 'Must stage incoming SUI only once in a multi-leg PTB');
    assert.deepEqual(deferUnstageFlags, [true, true], 'Must defer unstage until after all withdrawals');
    assert.deepEqual(out.unstagedCoinTypes, ['0x2::sui::SUI']);
    assert.deepEqual(callLog, [
      `withdraw:SUI:1:${ALICE_ADDR.slice(0, 6)}`,
      `transfer:${ALICE_ADDR.slice(0, 6)}`,
      `withdraw:SUI:2:${BOB_ADDR.slice(0, 6)}`,
      `transfer:${BOB_ADDR.slice(0, 6)}`,
      'unstage:0x2::sui::SUI',
      `trace:orchestrator:atomic_ptb:${IDENTITY_ID.slice(0, 6)}`,
    ]);
  });

  it('fuses DeepBook swap -> dependent limit order using in-tx swap output coin (1 withdrawal total)', async () => {
    const tx = new Transaction();
    const callLog: string[] = [];
    const fakeOutputCoin = { $kind: 'NestedResult', NestedResult: [7, 1] } as any;
    let limitOrderReceivedCoin: any = null;

    const route = resolveDeepBookSwapRoute({ fromAsset: 'SUI', toAsset: 'USDC' });
    const deps: AtomicPtbDeps = {
      buildServerWithdrawal: (async (_tx: Transaction, p: any) => {
        callLog.push(`withdraw:${p.asset}`);
        return {
          withdrawnCoin: { $kind: 'NestedResult', NestedResult: [0, 0] } as any,
          agent: { name: 'goldman_bot' },
          identityId: IDENTITY_ID,
          resolvedAsset: { coinType: route.fromMeta.type, symbol: 'SUI', decimals: 9 },
          resolvedBagKey: route.fromMeta.type,
          packageId: '0x1',
          amountBase: BigInt(p.amountInBaseUnits || 0),
        };
      }) as any,
      getSwapQuote: (async () => ({
        poolKey: route.poolKey,
        poolAddress: route.pool.address,
        direction: route.direction,
        executionMode: 'DIRECT_SWAP' as const,
        fromAsset: route.fromCoin,
        toAsset: route.toCoin,
        inputAmount: 5,
        estimatedOutput: 4.9,
        minOutput: 4.85,
        effectivePrice: 0.98,
        midPrice: 0.98,
        slippageBps: 100,
        takerFeeRate: 0.001,
        makerFeeRate: 0.0005,
        lotSize: 0.1,
        minSize: 0.1,
        tickSize: 0.001,
        notes: [],
      })) as any,
      resolveSwapMarketParams: (async () => ({ balanceManagerId: undefined, safeBidBaseQty: 0 })) as any,
      appendSwap: ((_tx: Transaction, p: any) => {
        callLog.push(`swap:${p.route.poolKey}:returnToVault=${p.returnProceedsToVault}`);
        return {
          executionMode: 'DIRECT_SWAP' as const,
          outputCoin: fakeOutputCoin,
          outputMeta: route.toMeta,
        };
      }) as any,
      resolveLimitOrderPlan: (async () => ({
        pool: route.pool,
        baseMeta: DEEPBOOK_TESTNET_COINS.SUI,
        quoteMeta: DEEPBOOK_TESTNET_COINS.DBUSDC,
        isBid: true,
        alignedPrice: 0.8,
        alignedQty: 2,
        payWithDeep: false,
        collateralMeta: DEEPBOOK_TESTNET_COINS.DBUSDC,
        requiredCollateral: 1.61,
        agent: { name: 'goldman_bot', identity_id: IDENTITY_ID } as any,
        identityId: IDENTITY_ID,
        balanceManagerId: BALANCE_MANAGER_ID,
        amountBaseUnits: 1_610_000n,
      })) as any,
      appendLimitOrder: ((_tx: Transaction, p: any) => {
        limitOrderReceivedCoin = p.withdrawnCoin;
        callLog.push(`limit_order:${p.pool.poolKey}:${p.isBid ? 'BUY' : 'SELL'}`);
        return { clientOrderId: '12345' };
      }) as any,
      appendUnstage: ((_tx: Transaction, p: any) => {
        callLog.push(`unstage:${p.coinType}`);
      }) as any,
      attachTraceLink: ((_tx: Transaction, _id: any, protocol: string, action: string) => {
        callLog.push(`trace:${protocol}:${action}`);
      }) as any,
    };

    const legs: PtbLegSpec[] = [
      {
        kind: 'deepbook_swap',
        taskId: 's1',
        fromAsset: 'SUI',
        toAsset: 'USDC',
        amount: 5,
        returnProceedsToVault: false,
      },
      {
        kind: 'deepbook_limit_order',
        taskId: 'l1',
        poolKey: 'SUI_DBUSDC',
        side: 'BUY',
        price: 0.8,
        quantity: 2,
        fundFromPriorSwapTaskId: 's1',
      },
    ];

    const out = await assembleAtomicPtb(tx, { legs, deps });
    assert.equal(out.withdrawnCount, 1, 'Limit order consumes in-tx swap output coin without a 2nd withdrawal');
    assert.equal(limitOrderReceivedCoin, fakeOutputCoin);
    assert.deepEqual(callLog, [
      `withdraw:${route.fromMeta.type}`,
      `swap:${route.poolKey}:returnToVault=false`,
      `limit_order:${route.poolKey}:BUY`,
      `unstage:${route.fromMeta.type}`,
      'trace:orchestrator:atomic_ptb',
    ]);
  });

  it('prepares signed multi-proof ZK bundle, rejects invalid/replayed proofs, dry-runs, and executes 1 atomic tx', async () => {
    const nonces = [
      '0x' + crypto.randomBytes(32).toString('hex'),
      '0x' + crypto.randomBytes(32).toString('hex'),
    ];
    let prepIdx = 0;
    let sponsorCalls = 0;
    let dryRunCalls = 0;

    const baseDeps: AtomicPtbDeps = {
      resolveAgent: (async () => ({
        name: 'goldman_bot',
        identity_id: IDENTITY_ID,
        identity_hash_hex: IDENTITY_HASH_HEX,
        custody_mode: 'user-machine',
        owner_address: '0x' + '33'.repeat(32),
        authorized_gmail: 'test@example.com',
      })) as any,
      prepareWithdrawalIntent: (async (p: any) => {
        const nonceHex = nonces[prepIdx++]!;
        return {
          agent: {
            name: 'goldman_bot',
            identity_id: IDENTITY_ID,
            identity_hash_hex: IDENTITY_HASH_HEX,
          },
          identityId: IDENTITY_ID,
          idHashLeHex: IDENTITY_HASH_HEX,
          resolvedAsset: { symbol: 'SUI', coinType: '0x2::sui::SUI', decimals: 9 },
          amountBase: BigInt(Math.round(Number(p.amount) * 1e9)),
          amountFormatted: `${p.amount} SUI`,
          recipient: p.recipientAddress,
          resolvedSuinsRecipient: null,
          nonceHex,
          intentHashHex: '0x' + '44'.repeat(32),
        };
      }) as any,
      tryLoopbackProof: (async () => null) as any,
      assembleWithClientProof: (async (_tx: Transaction, p: any) => ({
        withdrawnCoin: { $kind: 'NestedResult', NestedResult: [0, 0] } as any,
        agent: { name: 'goldman_bot' },
        identityId: IDENTITY_ID,
        resolvedAsset: { coinType: '0x2::sui::SUI', symbol: 'SUI', decimals: 9 },
        resolvedBagKey: '0x2::sui::SUI',
        packageId: '0x1',
        amountBase: BigInt(Math.round(Number(p.amount) * 1e9)),
      })) as any,
      appendTransfer: (() => {}) as any,
      appendUnstage: (() => {}) as any,
      attachTraceLink: (() => {}) as any,
      simulateTransaction: async () => {
        dryRunCalls += 1;
        return { ok: true };
      },
      sponsorAndSign: (async () => {
        sponsorCalls += 1;
        return { $kind: 'Transaction', Transaction: { digest: 'ATOMIC_PTB_DIGEST_001' } };
      }) as any,
      waitForTransaction: async () => {},
      recordTransaction: (async () => {}) as any,
      withVaultLock: async (_k, fn) => fn(),
    };

    const legs: PtbLegSpec[] = [
      { kind: 'transfer', taskId: 't1', asset: 'SUI', amount: 1, recipientAddress: ALICE_ADDR },
      { kind: 'transfer', taskId: 't2', asset: 'SUI', amount: 2, recipientAddress: BOB_ADDR },
    ];

    // 1. Prepare multi-proof bundle under user-machine custody
    const prepared = await prepareOrExecuteAtomicPtbBundle({ legs, deps: baseDeps });
    assert.equal(prepared.status, 'REQUIRES_CLIENT_ZK_PROOF_BUNDLE');
    if (prepared.status !== 'REQUIRES_CLIENT_ZK_PROOF_BUNDLE') throw new Error('Expected bundle');
    assert.equal(prepared.pendingZkBundle.proofRequests.length, 2);
    assert.equal(prepared.pendingZkIntentCompat.action, 'atomic_ptb_bundle');
    assert.equal(prepared.pendingZkIntentCompat.proofRequests.length, 2);

    const bundleToken = prepared.pendingZkBundle.bundleToken;

    // 2. Reject missing proof count
    await assert.rejects(
      () =>
        executePendingZkBundleOnServer({
          bundleToken,
          proofs: [
            {
              legIndex: 0,
              nonceHex: nonces[0]!,
              proofBytesHex: DUMMY_PROOF_HEX,
              publicInputsBytesHex: DUMMY_PUB_HEX,
            },
          ],
          deps: baseDeps,
        }),
      /Proof count mismatch/
    );

    // 3. Reject nonce mismatch
    await assert.rejects(
      () =>
        executePendingZkBundleOnServer({
          bundleToken,
          proofs: [
            {
              legIndex: 0,
              nonceHex: nonces[0]!,
              proofBytesHex: DUMMY_PROOF_HEX,
              publicInputsBytesHex: DUMMY_PUB_HEX,
            },
            {
              legIndex: 1,
              nonceHex: '0x' + 'ff'.repeat(32),
              proofBytesHex: DUMMY_PROOF_HEX,
              publicInputsBytesHex: DUMMY_PUB_HEX,
            },
          ],
          deps: baseDeps,
        }),
      /Nonce mismatch/
    );

    // 4. Dry-run failure aborts BEFORE sponsorAndSign is called!
    await assert.rejects(
      () =>
        executePendingZkBundleOnServer({
          bundleToken,
          proofs: [
            { legIndex: 0, nonceHex: nonces[0]!, proofBytesHex: DUMMY_PROOF_HEX, publicInputsBytesHex: DUMMY_PUB_HEX },
            { legIndex: 1, nonceHex: nonces[1]!, proofBytesHex: DUMMY_PROOF_HEX, publicInputsBytesHex: DUMMY_PUB_HEX },
          ],
          deps: {
            ...baseDeps,
            simulateTransaction: async () => ({ ok: false, error: 'InsufficientCoinBalance' }),
          },
        }),
      /dry-run failed.*InsufficientCoinBalance/i
    );
    assert.equal(sponsorCalls, 0, 'Must NOT submit tx when dry-run fails');

    // 5. Execute via executePendingZkIntentOnServer (accepts bundle!) -> dry-runs & submits 1 atomic tx
    const executed: any = await executePendingZkIntentOnServer({
      bundleToken,
      proofs: [
        { legIndex: 0, nonceHex: nonces[0]!, proofBytesHex: DUMMY_PROOF_HEX, publicInputsBytesHex: DUMMY_PUB_HEX },
        { legIndex: 1, nonceHex: nonces[1]!, proofBytesHex: DUMMY_PROOF_HEX, publicInputsBytesHex: DUMMY_PUB_HEX },
      ],
      deps: baseDeps,
    });
    assert.equal(executed.ok, true);
    assert.equal(executed.action, 'atomic_ptb_bundle');
    assert.equal(executed.result.digest, 'ATOMIC_PTB_DIGEST_001');
    assert.equal(executed.result.dryRunChecked, true);
    assert.equal(dryRunCalls, 1);
    assert.equal(sponsorCalls, 1);

    // Receipt builder handles atomic_ptb_bundle cleanly
    const receipt = buildReceiptFromStep({
      tool: executed.toolName,
      args: executed.toolArgs,
      result: JSON.stringify(executed.result),
    });
    assert.ok(receipt);
    assert.equal(receipt.transactions[0]?.digest, 'ATOMIC_PTB_DIGEST_001');
    assert.equal(receipt.summarySteps.length, 2);

    // 6. Replay protection: redeeming the same bundleToken a second time fails!
    await assert.rejects(
      () =>
        executePendingZkBundleOnServer({
          bundleToken,
          proofs: [
            { legIndex: 0, nonceHex: nonces[0]!, proofBytesHex: DUMMY_PROOF_HEX, publicInputsBytesHex: DUMMY_PUB_HEX },
            { legIndex: 1, nonceHex: nonces[1]!, proofBytesHex: DUMMY_PROOF_HEX, publicInputsBytesHex: DUMMY_PUB_HEX },
          ],
          deps: baseDeps,
        }),
      /ZK_BUNDLE_ALREADY_REDEEMED/
    );
  });

  it('wires DeepBook venue buildSwapFragment and fuses eligible multi-leg waves inside OrchestratorScheduler', async () => {
    // 1. DeepBook venue adapter buildSwapFragment returns typed PtbFragment
    const dbVenue = createDeepBookVenueAdapter();
    assert.equal(typeof dbVenue.buildSwapFragment, 'function');
    const frag = dbVenue.buildSwapFragment!({
      fromAsset: 'SUI',
      toAsset: 'USDC',
      amount: 2.5,
    });
    assert.equal(frag.kind, 'swap');
    assert.equal(frag.agentId, 'deepbook');
    assert.equal(frag.inputAsset, DEEPBOOK_TESTNET_COINS.SUI.type);
    assert.equal(frag.inputAmountBaseUnits, '2500000000');

    // 2. OrchestratorScheduler fuses a 2-leg multi-send wave into 1 atomic bundle call
    let specialistCalls = 0;
    let fusedLegsReceived: PtbLegSpec[] = [];
    const planner = new OrchestratorPlanner({
      completeFn: async () =>
        JSON.stringify({
          status: 'planned',
          summary: 'Send 1 SUI to Alice and 2 SUI to Bob',
          tasks: [
            {
              id: 't1',
              specialist: 'wallet',
              capability: 'send_asset',
              goal: 'Send 1 SUI to Alice',
              inputs: { asset: 'SUI', amount: 1, recipientAddress: ALICE_ADDR, confirmed: true },
              dependsOn: [],
              kind: 'commit',
            },
            {
              id: 't2',
              specialist: 'wallet',
              capability: 'send_asset',
              goal: 'Send 2 SUI to Bob',
              inputs: { asset: 'SUI', amount: 2, recipientAddress: BOB_ADDR, confirmed: true },
              dependsOn: [],
              kind: 'commit',
            },
          ],
        }),
    });

    const walletStub: SpecialistAgent = {
      id: 'wallet',
      run: async (ctx) => {
        specialistCalls += 1;
        return {
          taskId: ctx.task.id,
          specialist: 'wallet',
          capability: ctx.task.capability,
          status: 'done',
          reply: 'ran individually',
        };
      },
    };
    const registry = new SpecialistRegistry(
      { runAgentTurn: async () => { throw new Error('unused'); } } as any,
      undefined,
      { venues: [] }
    );
    (registry as unknown as { agents: Map<string, SpecialistAgent> }).agents.set('wallet', walletStub);

    const scheduler = new OrchestratorScheduler(planner, registry, {
      ptbBundleExecutor: async (legs, tasks) => {
        fusedLegsReceived = legs;
        return {
          taskId: tasks.map((t) => t.id).join('+'),
          specialist: 'wallet',
          capability: 'atomic_ptb_bundle',
          status: 'done',
          reply: `Executed ${legs.length} transfers in 1 atomic PTB.`,
        };
      },
    });

    const reqText = `Send 1 SUI to ${ALICE_ADDR} and 2 SUI to ${BOB_ADDR}`;
    const out = await scheduler.run({
      user: { address: '0x' + '99'.repeat(32) },
      sessionId: 'sess-fuse',
      request: reqText,
      sourceTool: 'execute_iwallet_action',
      history: [],
      blackboard: makeBlackboard(reqText),
      policyMaxAmount: 100,
      signal: new AbortController().signal,
    });

    assert.equal(out.status, 'done');
    assert.equal(specialistCalls, 0, 'Fused wave must run through atomic PTB executor, not separate specialist runs');
    assert.equal(fusedLegsReceived.length, 2);
    assert.equal(out.results[0]?.capability, 'atomic_ptb_bundle');

    // 3. dryRunAtomicPtb returns ok:false cleanly when simulation errors
    const dryFail = await dryRunAtomicPtb(new Transaction(), ALICE_ADDR, {
      simulateTransaction: async () => ({ ok: false, error: 'Simulated move abort' }),
    });
    assert.equal(dryFail.ok, false);
    assert.match(String(dryFail.error), /Simulated move abort/);
  });
});
