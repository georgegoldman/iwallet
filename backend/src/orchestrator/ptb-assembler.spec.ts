import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import { Transaction } from '@mysten/sui/transactions';
import { tryBuildAtomicPtbFromToolCalls } from '../agent/agent.service.js';
import { buildReceiptFromStep } from '../agent/receipts.js';
import { DEEPBOOK_TESTNET_COINS, resolveDeepBookSwapRoute } from '../deepbook/deepbook.service.js';
import { executePendingZkBundleOnServer, executePendingZkIntentOnServer } from '../zk/zk-executor.js';
import { OrchestratorBlackboard } from './blackboard.js';
import { OrchestratorService } from './orchestrator.service.js';
import { OrchestratorPlanner } from './planner.js';
import {
  MAX_SUI_PTB_COMMANDS,
  assembleAtomicPtb,
  checkTasksFusibility,
  countEffectivePtbActions,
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

    // 3. Swap -> external send of swapped proceeds -> FUSES into 1 atomic PTB leg with `transferOutputTo`!
    const swapThenSendExact: PlannedTaskSpec[] = [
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
        goal: 'Send 3 USDC from the swap to Alice',
        inputs: { asset: 'USDC', amount: 3, recipientAddress: ALICE_ADDR },
        dependsOn: ['s1'],
        kind: 'commit',
      },
    ];
    const rSwapSendExact = checkTasksFusibility(swapThenSendExact);
    assert.equal(rSwapSendExact.fusible, true);
    if (rSwapSendExact.fusible) {
      assert.equal(rSwapSendExact.legs.length, 1);
      assert.equal(countEffectivePtbActions(rSwapSendExact.legs), 2);
      const swapLeg = rSwapSendExact.legs[0];
      assert.equal(swapLeg?.kind, 'deepbook_swap');
      if (swapLeg?.kind === 'deepbook_swap') {
        assert.equal(swapLeg.returnProceedsToVault, false);
        assert.equal(swapLeg.transferOutputTo?.recipientAddress, ALICE_ADDR);
        assert.equal(swapLeg.transferOutputTo?.exactOutputAmount, 3);
      }
    }

    // 3b. Swap -> send ALL proceeds (no fixed amount) -> FUSES into 1 atomic PTB leg (`exactOutputAmount` undefined)
    const swapThenSendAll: PlannedTaskSpec[] = [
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
        goal: 'Send all USDC proceeds to Alice',
        inputs: { asset: 'USDC', amount: 'all', recipientAddress: ALICE_ADDR },
        dependsOn: ['s1'],
        kind: 'commit',
      },
    ];
    const rSwapSendAll = checkTasksFusibility(swapThenSendAll);
    assert.equal(rSwapSendAll.fusible, true);
    if (rSwapSendAll.fusible && rSwapSendAll.legs[0]?.kind === 'deepbook_swap') {
      assert.equal(rSwapSendAll.legs[0].transferOutputTo?.recipientAddress, ALICE_ADDR);
      assert.equal(rSwapSendAll.legs[0].transferOutputTo?.exactOutputAmount, undefined);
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

  it('fuses heterogeneous Transfer + Prediction + NFT Mint/Transfer/List legs into 1 atomic Sui PTB (up to 1,024 Move commands) and pre-resolves @handles', async () => {
    assert.equal(MAX_SUI_PTB_COMMANDS, 1024);

    const MARKET_ID = '0x' + 'dd'.repeat(32);
    const PRED_PKG = '0x' + 'ee'.repeat(32);
    const bb = makeBlackboard();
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

    // 1. Heterogeneous 4-domain task wave (transfer + prediction bet + NFT mint + NFT transfer) fuses into 1 PTB
    const heteroTasks: PlannedTaskSpec[] = [
      {
        id: 't_send',
        specialist: 'wallet',
        capability: 'send_asset',
        goal: 'Send 1 SUI to @alice',
        inputs: { asset: 'SUI', amount: 1, recipient: '@alice' },
        dependsOn: [],
        kind: 'commit',
      },
      {
        id: 't_bet',
        specialist: 'prediction',
        capability: 'buy_outcome_shares',
        goal: 'Bet 0.5 SUI on outcome 0',
        inputs: { marketId: MARKET_ID, packageId: PRED_PKG, outcomeIndex: 0, amountSui: 0.5 },
        dependsOn: [],
        kind: 'commit',
      },
      {
        id: 't_mint',
        specialist: 'nft',
        capability: 'mint_nft',
        goal: 'Mint 2 NFTs from test2',
        inputs: { collectionRef: 'test2', quantity: 2, name: 'test2' },
        dependsOn: [],
        kind: 'prepare',
      },
      {
        id: 't_nft_send',
        specialist: 'nft',
        capability: 'transfer_nft',
        goal: 'Send test2 #1 to @alice',
        inputs: { nftRef: 'test2 #1', recipient: '@alice' },
        dependsOn: [],
        kind: 'prepare',
      },
    ];
    const fuseRes = checkTasksFusibility(heteroTasks, bb);
    assert.equal(fuseRes.fusible, true);
    if (fuseRes.fusible) {
      assert.deepEqual(
        fuseRes.legs.map((l) => l.kind),
        ['transfer', 'prediction_buy_shares', 'nft_mint', 'nft_transfer']
      );
    }

    // 2. Execute assembled heterogeneous PTB & verify post-confirm callbacks + receipt PTB command metrics
    let nftCallbacksConfirmed = 0;
    const txLog: string[] = [];
    const execDeps: AtomicPtbDeps = {
      resolveAgent: (async () => ({
        name: 'goldman_bot',
        identity_id: IDENTITY_ID,
        identity_hash_hex: IDENTITY_HASH_HEX,
        owner_address: ALICE_ADDR,
        custody_mode: 'server',
      })) as any,
      buildServerWithdrawal: (async (tx: Transaction, p: any) => {
        txLog.push(`withdraw:${p.asset}`);
        const [coin] = tx.moveCall({ target: '0x2::coin::zero', typeArguments: ['0x2::sui::SUI'], arguments: [] });
        return {
          withdrawnCoin: coin,
          agent: { name: 'goldman_bot' },
          identityId: IDENTITY_ID,
          resolvedAsset: { coinType: '0x2::sui::SUI', symbol: 'SUI', decimals: 9 },
          resolvedBagKey: '0x2::sui::SUI',
          packageId: '0x1',
          amountBase: 1_000_000_000n,
        };
      }) as any,
      appendTransfer: ((tx: Transaction, p: any) => {
        txLog.push(`transfer:${p.recipientAddress.slice(0, 6)}`);
        tx.transferObjects([p.withdrawnCoin], tx.pure.address(p.recipientAddress));
      }) as any,
      appendNftLeg: async (tx: Transaction, _user, leg) => {
        txLog.push(`nft:${leg.kind}`);
        tx.moveCall({ target: '0x2::coin::zero', typeArguments: ['0x2::sui::SUI'], arguments: [] });
        return {
          summary: leg.kind === 'nft_mint' ? 'Mint 2x "test2" from test2' : 'Transfer NFT "test2 #1" to @alice',
          identityId: IDENTITY_ID,
          onConfirmed: async () => {
            nftCallbacksConfirmed += 1;
          },
        };
      },
      appendUnstage: (() => {
        txLog.push('unstage');
      }) as any,
      attachTraceLink: (() => {
        txLog.push('trace');
      }) as any,
      simulateTransaction: async () => ({ ok: true }),
      sponsorAndSign: (async () => ({
        $kind: 'Transaction',
        Transaction: { digest: 'HeteroPtbDigest1', effects: { changedObjects: [] }, objectTypes: {} },
      })) as any,
      waitForTransaction: async () => ({}),
      recordTransaction: (async () => ({})) as any,
      withVaultLock: async (_id, fn) => fn(),
    };

    const execOut = await prepareOrExecuteAtomicPtbBundle({
      legs: fuseRes.fusible ? fuseRes.legs : [],
      dryRunBeforeExecute: true,
      deps: execDeps,
    });
    assert.equal(execOut.status, 'CONFIRMED');
    if (execOut.status === 'CONFIRMED') {
      assert.equal(execOut.digest, 'HeteroPtbDigest1');
      assert.equal(execOut.ptbMaxCommands, 1024);
      assert.ok(execOut.ptbCommandCount >= 4, `Expected >= 4 Move commands in PTB, got ${execOut.ptbCommandCount}`);
      assert.equal(nftCallbacksConfirmed, 2);
      assert.deepEqual(txLog, [
        'withdraw:SUI',
        `transfer:${ALICE_ADDR.slice(0, 6)}`,
        'withdraw:SUI',
        'nft:nft_mint',
        'nft:nft_transfer',
        'unstage',
        'trace',
      ]);

      const receipt = buildReceiptFromStep({
        tool: 'execute_atomic_ptb',
        args: { legs: execOut.legs },
        result: JSON.stringify(execOut),
      });
      assert.ok(receipt);
      assert.match(receipt.title, /Atomic Sui PTB \(4 Actions · \d+ Move Calls\)/);
      assert.ok(receipt.metrics.some((m) => m.label === 'PTB Commands' && m.value.includes('/ 1,024')));
    }

    // 3. Scheduler pre-resolves @alice and @bob in parallel before fusing into 1 atomic PTB!
    let preResolvedLegs: PtbLegSpec[] = [];
    const planner = new OrchestratorPlanner({
      completeFn: async () =>
        JSON.stringify({
          status: 'planned',
          summary: 'Send 1 SUI to @alice and 2 SUI to @bob atomically',
          tasks: [
            {
              id: 't1',
              specialist: 'wallet',
              capability: 'send_asset',
              goal: 'Send 1 SUI to @alice',
              inputs: { asset: 'SUI', amount: 1, recipient: '@alice' },
              dependsOn: [],
              kind: 'commit',
            },
            {
              id: 't2',
              specialist: 'wallet',
              capability: 'send_asset',
              goal: 'Send 2 SUI to @bob',
              inputs: { asset: 'SUI', amount: 2, recipient: '@bob' },
              dependsOn: [],
              kind: 'commit',
            },
          ],
        }),
    });
    const registry = new SpecialistRegistry(
      { runAgentTurn: async () => { throw new Error('should not fall back to single tx'); } } as any,
      undefined,
      { venues: [] }
    );
    const scheduler = new OrchestratorScheduler(planner, registry, {
      recipientPreResolver: async (raw) => {
        if (raw.toLowerCase() === '@alice') {
          return { address: ALICE_ADDR, domain: 'alice.iwallet.sui', isExternal: false };
        }
        if (raw.toLowerCase() === '@bob') {
          return { address: BOB_ADDR, domain: 'bob.iwallet.sui', isExternal: false };
        }
        return null;
      },
      ptbBundleExecutor: async (legs, tasks) => {
        preResolvedLegs = legs;
        return {
          taskId: tasks.map((t) => t.id).join('+'),
          specialist: 'wallet',
          capability: 'atomic_ptb_bundle',
          status: 'done',
          reply: `Fused ${legs.length} transfers into 1 PTB`,
        };
      },
    });
    const schedOut = await scheduler.run({
      user: { address: '0x' + '99'.repeat(32) },
      sessionId: 'sess-preresolve',
      request: 'Send 1 SUI to @alice and 2 SUI to @bob',
      sourceTool: 'execute_iwallet_action',
      history: [],
      blackboard: makeBlackboard('Send 1 SUI to @alice and 2 SUI to @bob'),
      policyMaxAmount: 100,
      signal: new AbortController().signal,
    });
    assert.equal(schedOut.status, 'done');
    assert.equal(preResolvedLegs.length, 2);
    assert.equal(schedOut.results[0]?.capability, 'atomic_ptb_bundle');
  });

  it('fuses Swap -> Send Proceeds (both full proceeds and split exact amount) into ONE atomic PTB signed once', async () => {
    const route = resolveDeepBookSwapRoute({ fromAsset: 'SUI', toAsset: 'USDC' });

    const runSwapSendCase = async (exactOutputAmount?: number) => {
      const tx = new Transaction();
      const callLog: string[] = [];
      let zkRecipientBound: string | undefined;

      const deps: AtomicPtbDeps = {
        buildServerWithdrawal: (async (_tx: Transaction, p: any) => {
          zkRecipientBound = p.recipientAddress;
          callLog.push(`withdraw:${p.asset}:${p.recipientAddress?.slice(0, 6) || 'none'}`);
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
          fromAsset: 'SUI',
          toAsset: 'USDC',
          inputAmount: 5,
          estimatedOutput: 9.5,
          minOutputAmount: 9.0,
          midPrice: 1.9,
          slippageBps: 100,
          payWithDeep: false,
        })) as any,
        resolveSwapMarketParams: (async () => ({
          balanceManagerId: BALANCE_MANAGER_ID,
          safeBidBaseQty: 5,
        })) as any,
        appendSwap: ((txRef: Transaction, p: any) => {
          callLog.push(`swap:returnToVault=${Boolean(p.returnProceedsToVault)}`);
          const [realOutputCoin] = txRef.moveCall({
            target: '0x2::coin::zero',
            typeArguments: [route.toMeta.type],
          });
          return {
            outputCoin: realOutputCoin,
            outputMeta: route.toMeta,
            returnedToVault: Boolean(p.returnProceedsToVault),
          };
        }) as any,
        appendTransfer: ((_tx: Transaction, p: any) => {
          callLog.push(`transfer:${p.recipientAddress.slice(0, 6)}`);
        }) as any,
        appendUnstage: ((_tx: Transaction) => {
          callLog.push('unstage');
        }) as any,
        attachTraceLink: ((_tx: Transaction) => {
          callLog.push('trace');
        }) as any,
      };

      const leg: PtbLegSpec = {
        kind: 'deepbook_swap',
        taskId: 'swap-send',
        fromAsset: 'SUI',
        toAsset: 'USDC',
        amount: 5,
        returnProceedsToVault: false,
        transferOutputTo: {
          recipientAddress: ALICE_ADDR,
          recipientSuinsName: 'alice.iwallet.sui',
          ...(exactOutputAmount !== undefined ? { exactOutputAmount } : {}),
        },
      };

      const out = await assembleAtomicPtb(tx, { legs: [leg], deps });
      return { out, callLog, zkRecipientBound, txCommands: tx.getData().commands };
    };

    // Case A: Send ALL swap proceeds directly to Alice (1 ZK withdrawal binding ALICE_ADDR, 0 splitCoins)
    const fullCase = await runSwapSendCase(undefined);
    assert.equal(fullCase.out.withdrawnCount, 1);
    assert.equal(fullCase.zkRecipientBound, ALICE_ADDR);
    assert.deepEqual(fullCase.callLog, [
      `withdraw:${route.fromMeta.type}:${ALICE_ADDR.slice(0, 6)}`,
      'swap:returnToVault=false',
      `transfer:${ALICE_ADDR.slice(0, 6)}`,
      'unstage',
      'trace',
    ]);
    assert.equal(
      fullCase.txCommands.some((c: any) => c.$kind === 'SplitCoins'),
      false
    );

    // Case B: Send exact 3 USDC to Alice and return remaining USDC to vault in the SAME PTB
    const splitCase = await runSwapSendCase(3);
    assert.equal(splitCase.out.withdrawnCount, 1);
    assert.equal(splitCase.zkRecipientBound, ALICE_ADDR);
    assert.equal(
      splitCase.txCommands.some((c: any) => c.$kind === 'SplitCoins'),
      true,
      'Exact-amount Swap+Send must split output coin in-tx'
    );
    assert.equal(
      splitCase.txCommands.some((c: any) => c.$kind === 'TransferObjects'),
      true,
      'Remainder of split swap output must be transferred back to IIdentityV2 vault'
    );

    // Also verify `prepareOrExecuteAtomicPtbBundle` accepts folded 1-leg Swap+Send WITHOUT allowSingleLeg
    const bundlePrep = await prepareOrExecuteAtomicPtbBundle({
      legs: [
        {
          kind: 'deepbook_swap',
          taskId: 'swap-send-bundle',
          fromAsset: 'SUI',
          toAsset: 'USDC',
          amount: 5,
          returnProceedsToVault: false,
          transferOutputTo: { recipientAddress: ALICE_ADDR, recipientSuinsName: 'alice.iwallet.sui' },
        },
      ],
      deps: {
        resolveAgent: (async () => ({
          name: 'goldman_bot',
          identity_id: IDENTITY_ID,
          identity_hash_hex: IDENTITY_HASH_HEX,
          custody_mode: 'user-machine',
          authorized_gmail: 'goldman@example.com',
        })) as any,
        getSwapQuote: (async () => ({
          poolKey: route.poolKey,
          poolAddress: route.pool.address,
          direction: route.direction,
          executionMode: 'DIRECT_SWAP' as const,
          fromAsset: 'SUI',
          toAsset: 'USDC',
          inputAmount: 5,
          estimatedOutput: 9.5,
          minOutputAmount: 9.0,
          midPrice: 1.9,
          slippageBps: 100,
          payWithDeep: false,
        })) as any,
        prepareWithdrawalIntent: (async (p: any) => ({
          agent: { name: 'goldman_bot', identity_hash_hex: IDENTITY_HASH_HEX },
          identityId: IDENTITY_ID,
          idHashLeHex: IDENTITY_HASH_HEX.slice(2),
          resolvedAsset: { symbol: 'SUI', coinType: route.fromMeta.type },
          amountBase: BigInt(p.amountInBaseUnits || 5_000_000_000n),
          amountFormatted: '5 SUI',
          recipient: p.recipientAddress || IDENTITY_ID,
          resolvedSuinsRecipient: p.recipientSuinsName || null,
          nonceHex: '0x' + '12'.repeat(32),
          intentHashHex: '0x' + '34'.repeat(32),
        })) as any,
        tryLoopbackProof: async () => null,
      },
    });
    assert.equal(bundlePrep.status, 'REQUIRES_CLIENT_ZK_PROOF_BUNDLE');
    if (bundlePrep.status === 'REQUIRES_CLIENT_ZK_PROOF_BUNDLE') {
      assert.equal(bundlePrep.pendingZkBundle.proofRequests.length, 1);
      assert.equal(bundlePrep.pendingZkBundle.proofRequests[0]?.recipient, ALICE_ADDR);
      assert.match(bundlePrep.pendingZkBundle.summary, /2 steps/);
    }
  });

  it('prepares and executes ONE single-sign ZK bundle for Transfer + V7 Vault NFT Transfer together', async () => {
    const NFT_ID = '0x' + '55'.repeat(32);
    const legs: PtbLegSpec[] = [
      {
        kind: 'transfer',
        taskId: 't1',
        asset: 'SUI',
        amount: 1,
        recipientAddress: ALICE_ADDR,
        recipientSuinsName: 'alice.iwallet.sui',
      },
      {
        kind: 'nft_transfer',
        taskId: 'n1',
        nftRef: NFT_ID,
        recipientAddress: BOB_ADDR,
        recipientSuinsName: 'bob.iwallet.sui',
      },
    ];

    const prepRes = await prepareOrExecuteAtomicPtbBundle({
      legs,
      deps: {
        resolveAgent: (async () => ({
          name: 'goldman_bot',
          identity_id: IDENTITY_ID,
          identity_hash_hex: IDENTITY_HASH_HEX,
          custody_mode: 'user-machine',
          authorized_gmail: 'goldman@example.com',
        })) as any,
        prepareWithdrawalIntent: (async (p: any) => ({
          agent: { name: 'goldman_bot', identity_hash_hex: IDENTITY_HASH_HEX },
          identityId: IDENTITY_ID,
          idHashLeHex: IDENTITY_HASH_HEX.slice(2),
          resolvedAsset: { symbol: 'SUI', coinType: '0x2::sui::SUI' },
          amountBase: 1_000_000_000n,
          amountFormatted: '1 SUI',
          recipient: p.recipientAddress,
          resolvedSuinsRecipient: p.recipientSuinsName || null,
          nonceHex: '0x' + '10'.repeat(32),
          intentHashHex: '0x' + '20'.repeat(32),
        })) as any,
        lookupNft: (async () => ({
          nft_id: NFT_ID,
          name: 'Cyber Punk #1',
          custody_state: 'WALLET',
        })) as any,
        tryLoopbackProof: async () => null,
      },
    });

    assert.equal(prepRes.status, 'REQUIRES_CLIENT_ZK_PROOF_BUNDLE');
    if (prepRes.status !== 'REQUIRES_CLIENT_ZK_PROOF_BUNDLE') return;

    assert.equal(prepRes.pendingZkBundle.proofRequests.length, 2);
    assert.equal(prepRes.pendingZkBundle.proofRequests[0]?.action, 'send_asset');
    assert.equal(prepRes.pendingZkBundle.proofRequests[0]?.legIndex, 0);
    assert.equal(prepRes.pendingZkBundle.proofRequests[1]?.action, 'nft_vault_object');
    assert.equal(prepRes.pendingZkBundle.proofRequests[1]?.legIndex, 1);
    assert.equal(prepRes.pendingZkBundle.proofRequests[1]?.recipient, BOB_ADDR);

    let forwardedNftProof: any = null;
    const execRes = await prepareOrExecuteAtomicPtbBundle({
      legs,
      clientProofs: prepRes.pendingZkBundle.proofRequests.map((req) => ({
        legIndex: req.legIndex,
        nonceHex: req.nonceHex,
        proofBytesHex: DUMMY_PROOF_HEX,
        publicInputsBytesHex: DUMMY_PUB_HEX,
      })),
      deps: {
        resolveAgent: (async () => ({
          name: 'goldman_bot',
          identity_id: IDENTITY_ID,
          identity_hash_hex: IDENTITY_HASH_HEX,
          custody_mode: 'user-machine',
          authorized_gmail: 'goldman@example.com',
        })) as any,
        assembleWithClientProof: (async (_tx: Transaction, p: any) => ({
          withdrawnCoin: { $kind: 'NestedResult', NestedResult: [0, 0] } as any,
          agent: { name: 'goldman_bot' },
          identityId: IDENTITY_ID,
          resolvedAsset: { coinType: '0x2::sui::SUI', symbol: 'SUI', decimals: 9 },
          resolvedBagKey: '0x2::sui::SUI',
          packageId: '0x1',
          amountBase: 1_000_000_000n,
          recipient: p.recipientAddress,
        })) as any,
        appendTransfer: (() => {}) as any,
        appendNftLeg: async (_tx, _u, leg) => {
          forwardedNftProof = leg.objectProof;
          return {
            summary: `Transfer NFT ${leg.nftRef} to bob.iwallet.sui`,
            identityId: IDENTITY_ID,
            onConfirmed: async () => {},
          };
        },
        appendUnstage: (() => {}) as any,
        attachTraceLink: (() => {}) as any,
        sponsorAndSign: (async () => ({
          Transaction: { digest: 'VaultNftTransferPtb1', effects: { changedObjects: [] }, objectTypes: {} },
        })) as any,
        waitForTransaction: async () => ({}),
        recordTransaction: (async () => ({})) as any,
        withVaultLock: async (_id, fn) => fn(),
      },
    });

    assert.equal(execRes.status, 'CONFIRMED');
    assert.ok(forwardedNftProof, 'V7 objectProof must be forwarded into appendNftLeg');
    assert.equal(forwardedNftProof.nonceHex, prepRes.pendingZkBundle.proofRequests[1]?.nonceHex);
    assert.equal(forwardedNftProof.proofBytesHex, DUMMY_PROOF_HEX);
  });

  it('defers SUI unstage and tracks reservedSuiMist when vault gas reimbursement is active (prevents double-receive)', async () => {
    const tx = new Transaction();
    const unstaged: string[] = [];
    const out = await assembleAtomicPtb(tx, {
      deferSuiUnstageForGasReimbursement: true,
      legs: [
        { kind: 'transfer', taskId: 't1', asset: 'SUI', amount: 1.5, recipientAddress: ALICE_ADDR },
        { kind: 'transfer', taskId: 't2', asset: 'SUI', amount: 2.5, recipientAddress: BOB_ADDR },
      ],
      deps: {
        buildServerWithdrawal: (async (_tx: Transaction, p: any) => ({
          withdrawnCoin: { $kind: 'NestedResult', NestedResult: [0, 0] } as any,
          agent: { name: 'goldman_bot' },
          identityId: IDENTITY_ID,
          resolvedAsset: { coinType: '0x2::sui::SUI', symbol: 'SUI', decimals: 9 },
          resolvedBagKey: '0x2::sui::SUI',
          packageId: '0x1',
          amountBase: BigInt(Math.round(Number(p.amount) * 1e9)),
        })) as any,
        appendTransfer: (() => {}) as any,
        appendUnstage: ((_tx: Transaction, p: any) => {
          unstaged.push(p.coinType);
        }) as any,
        attachTraceLink: (() => {}) as any,
      },
    });

    assert.equal(out.reservedSuiMist, 4_000_000_000n);
    assert.deepEqual(unstaged, [], 'SUI must stay staged until vault gas reimbursement finalizes unstage once');
    assert.equal(out.deferredSuiUnstage?.coinType, '0x2::sui::SUI');
  });

  it('automatically fuses multi-tool LLM rounds into ONE execute_atomic_ptb call via tryBuildAtomicPtbFromToolCalls', () => {
    // 1. Two transfers -> fused
    const multiSendBatch = tryBuildAtomicPtbFromToolCalls([
      {
        id: 'tc-1',
        type: 'function',
        function: {
          name: 'send_asset',
          arguments: JSON.stringify({ asset: 'SUI', amount: 1, recipient: '@alice' }),
        },
      },
      {
        id: 'tc-2',
        type: 'function',
        function: {
          name: 'send_asset',
          arguments: JSON.stringify({ asset: 'SUI', amount: 2, recipient: '@bob' }),
        },
      },
    ]);
    assert.ok(multiSendBatch);
    assert.equal(multiSendBatch.legs.length, 2);
    assert.deepEqual(multiSendBatch.interceptedCallIds, ['tc-1', 'tc-2']);

    // 2. Chained swap_on_deepbook + send_asset of output asset -> folded onto swap leg with sendProceedsTo
    const swapSendBatch = tryBuildAtomicPtbFromToolCalls([
      {
        id: 'tc-swap',
        type: 'function',
        function: {
          name: 'swap_on_deepbook',
          arguments: JSON.stringify({ fromAsset: 'SUI', toAsset: 'USDC', amount: 5 }),
        },
      },
      {
        id: 'tc-send',
        type: 'function',
        function: {
          name: 'send_asset',
          arguments: JSON.stringify({ asset: 'USDC', amount: 'all', recipient: '@alice' }),
        },
      },
    ]);
    assert.ok(swapSendBatch);
    assert.equal(swapSendBatch.legs.length, 1);
    assert.equal(swapSendBatch.legs[0]?.kind, 'deepbook_swap');
    assert.equal(swapSendBatch.legs[0]?.sendProceedsTo, '@alice');
    assert.equal(swapSendBatch.legs[0]?.sendProceedsAmount, undefined);
    assert.deepEqual(swapSendBatch.interceptedCallIds, ['tc-swap', 'tc-send']);

    // 3. Mixed NFT transfer + SUI send -> fused
    const mixedNftBatch = tryBuildAtomicPtbFromToolCalls([
      {
        id: 'tc-nft',
        type: 'function',
        function: {
          name: 'transfer_nft',
          arguments: JSON.stringify({ nftRef: '0x' + '77'.repeat(32), recipient: '@bob' }),
        },
      },
      {
        id: 'tc-sui',
        type: 'function',
        function: {
          name: 'send_asset',
          arguments: JSON.stringify({ asset: 'SUI', amount: 0.5, recipient: '@alice' }),
        },
      },
    ]);
    assert.ok(mixedNftBatch);
    assert.equal(mixedNftBatch.legs.length, 2);
    assert.equal(mixedNftBatch.legs[0]?.kind, 'nft_transfer');
    assert.equal(mixedNftBatch.legs[1]?.kind, 'transfer');

    // 4. Single tool call -> null (no batch needed)
    const singleCall = tryBuildAtomicPtbFromToolCalls([
      {
        id: 'tc-only',
        type: 'function',
        function: {
          name: 'send_asset',
          arguments: JSON.stringify({ asset: 'SUI', amount: 1, recipient: '@alice' }),
        },
      },
    ]);
    assert.equal(singleCall, null);
  });

  it('boots an Autopilot TradingSessionVault in ONE atomic PTB (1 ZK proof binding self-vault -> create_and_fund_session)', async () => {
    const AUTOPILOT_PKG = '0x' + '77'.repeat(32);
    const KEEPER_ADDR = '0x' + '88'.repeat(32);
    const OWNER_ADDR = '0x' + '99'.repeat(32);

    const bootLeg: PtbLegSpec = {
      kind: 'autopilot_session_boot',
      taskId: 'boot-1',
      asset: 'USDC',
      amount: 500,
      riskTier: 'CONSERVATIVE',
      packageId: AUTOPILOT_PKG,
      keeperAddress: KEEPER_ADDR,
      ownerAddress: OWNER_ADDR,
      allowedAssetTypes: ['0x2::sui::SUI', DEEPBOOK_TESTNET_COINS.DBUSDC.type],
      maxSlippageBps: 75,
      durationHours: 168,
    };

    // 1. Counts as 2 logical actions (ZK withdrawal + closed-loop TradingSessionVault boot)
    assert.equal(countEffectivePtbActions([bootLeg]), 2);

    // 2. Under `user-machine` custody without loopback signer -> returns 1 single-sign ZK bundle binding IDENTITY_ID
    const prepRes = await prepareOrExecuteAtomicPtbBundle({
      legs: [bootLeg],
      deps: {
        resolveAgent: (async () => ({
          name: 'goldman_bot',
          identity_id: IDENTITY_ID,
          identity_hash_hex: IDENTITY_HASH_HEX,
          owner_address: OWNER_ADDR,
          custody_mode: 'user-machine',
          authorized_gmail: 'goldman@example.com',
        })) as any,
        prepareWithdrawalIntent: (async (p: any) => ({
          agent: { name: 'goldman_bot', identity_hash_hex: IDENTITY_HASH_HEX },
          identityId: IDENTITY_ID,
          idHashLeHex: IDENTITY_HASH_HEX.slice(2),
          resolvedAsset: { symbol: 'DBUSDC', coinType: DEEPBOOK_TESTNET_COINS.DBUSDC.type },
          amountBase: 500_000_000n,
          amountFormatted: '500 DBUSDC',
          recipient: p.recipientAddress || IDENTITY_ID,
          resolvedSuinsRecipient: null,
          nonceHex: '0x' + 'ab'.repeat(32),
          intentHashHex: '0x' + 'cd'.repeat(32),
        })) as any,
        tryLoopbackProof: async () => null,
      },
    });
    assert.equal(prepRes.status, 'REQUIRES_CLIENT_ZK_PROOF_BUNDLE');
    if (prepRes.status !== 'REQUIRES_CLIENT_ZK_PROOF_BUNDLE') return;
    assert.equal(prepRes.pendingZkBundle.proofRequests.length, 1);
    assert.equal(prepRes.pendingZkBundle.proofRequests[0]?.action, 'autopilot_session_boot');
    assert.equal(prepRes.pendingZkBundle.proofRequests[0]?.recipient, IDENTITY_ID);
    assert.match(prepRes.pendingZkBundle.summary, /2 steps/);

    // 3. Executing with the client proof builds 1 atomic PTB calling `create_and_fund_session` with Sui Clock 0x6
    let capturedMoveTarget = '';
    let capturedTypeArgs: string[] = [];
    const execRes = await prepareOrExecuteAtomicPtbBundle({
      legs: [bootLeg],
      clientProofs: [
        {
          legIndex: 0,
          nonceHex: prepRes.pendingZkBundle.proofRequests[0]!.nonceHex,
          proofBytesHex: DUMMY_PROOF_HEX,
          publicInputsBytesHex: DUMMY_PUB_HEX,
        },
      ],
      deps: {
        resolveAgent: (async () => ({
          name: 'goldman_bot',
          identity_id: IDENTITY_ID,
          identity_hash_hex: IDENTITY_HASH_HEX,
          owner_address: OWNER_ADDR,
          custody_mode: 'user-machine',
          authorized_gmail: 'goldman@example.com',
        })) as any,
        assembleWithClientProof: (async (txRef: Transaction) => {
          const [coinRes] = txRef.moveCall({
            target: '0x2::coin::zero',
            typeArguments: [DEEPBOOK_TESTNET_COINS.DBUSDC.type],
          });
          return {
            withdrawnCoin: coinRes,
            agent: { name: 'goldman_bot', owner_address: OWNER_ADDR },
            identityId: IDENTITY_ID,
            resolvedAsset: {
              coinType: DEEPBOOK_TESTNET_COINS.DBUSDC.type,
              symbol: 'DBUSDC',
              decimals: 6,
            },
            resolvedBagKey: DEEPBOOK_TESTNET_COINS.DBUSDC.type,
            packageId: '0x1',
            amountBase: 500_000_000n,
            recipient: IDENTITY_ID,
          };
        }) as any,
        appendUnstage: (() => {}) as any,
        attachTraceLink: (() => {}) as any,
        sponsorAndSign: (async (txRef: Transaction) => {
          const cmds = txRef.getData().commands;
          const bootCmd: any = cmds.find(
            (c: any) =>
              c.$kind === 'MoveCall' &&
              c.MoveCall?.module === 'trading_session' &&
              c.MoveCall?.function === 'create_and_fund_session'
          );
          if (bootCmd) {
            capturedMoveTarget = `${bootCmd.MoveCall.package}::${bootCmd.MoveCall.module}::${bootCmd.MoveCall.function}`;
            capturedTypeArgs = bootCmd.MoveCall.typeArguments || [];
          }
          return {
            Transaction: { digest: 'AutopilotBootPtb1', effects: { changedObjects: [] }, objectTypes: {} },
          };
        }) as any,
        waitForTransaction: async () => ({}),
        recordTransaction: (async () => ({})) as any,
        withVaultLock: async (_id, fn) => fn(),
      },
    });

    assert.equal(execRes.status, 'CONFIRMED');
    assert.equal(capturedMoveTarget, `${AUTOPILOT_PKG}::trading_session::create_and_fund_session`);
    assert.deepEqual(capturedTypeArgs, [DEEPBOOK_TESTNET_COINS.DBUSDC.type]);
  });
});
