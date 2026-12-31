import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AuthUser } from '../auth/user-context.js';
import { createInitialSharedMemory } from '../agent/shared-memory.js';
import { OrchestratorBlackboard } from './blackboard.js';
import { buildStateGatedBrief } from './briefing.js';
import { validatePlanAgainstCards } from './capability-cards.js';
import { OrchestratorPlanner } from './planner.js';
import { evaluateRiskGuard } from './risk-guard.js';
import { OrchestratorService } from './orchestrator.service.js';
import { SettlementEventBus } from './settlement-bus.js';
import { SpecialistRegistry, type AgentServiceLike } from './specialists/registry.js';
import { OrchestratorTaskRegistry } from './task-registry.js';
import type {
  OrchestratorPlan,
  PlannedTaskSpec,
  PublicTaskUpdate,
  SpecialistAgent,
  SpecialistRunContext,
  TaskResult,
} from './types.js';
import {
  LiveVoiceSessionBridge,
  buildLiveVoiceFunctionDeclarations,
  type ClientSocketLike,
  type GeminiLiveSessionLike,
} from '../live-voice/live-voice.service.js';
import type { AgentId } from '../mcp/tools/types.js';

const TEST_USER: AuthUser = {
  kind: 'user',
  method: 'google',
  gmail: 'orch.tester@example.com',
  sub: 'sub-orch-1',
  address: '0xdeadbeef00000000000000000000000000000000000000000000000000000001',
  agentId: '0xdeadbeef00000000000000000000000000000000000000000000000000000002',
};

function makeFakeSpecialists(
  handlers: Partial<Record<AgentId, (ctx: SpecialistRunContext) => Promise<TaskResult>>>
): SpecialistRegistry {
  const dummyAgent: AgentServiceLike = {
    async runAgentTurn(prompt) {
      return { reply: `legacy:${prompt}`, steps: [], receipts: [], policyId: '' };
    },
  };
  const reg = new SpecialistRegistry(dummyAgent, undefined, { venues: [] });
  const map = (reg as unknown as { agents: Map<AgentId, SpecialistAgent> }).agents;
  for (const [id, fn] of Object.entries(handlers) as Array<
    [AgentId, (ctx: SpecialistRunContext) => Promise<TaskResult>]
  >) {
    map.set(id, { id, run: fn });
  }
  return reg;
}

describe('Orchestrator Phases 1–2 — Specialization, Planner, DAG, Risk Guard, Settlement & Latency', () => {
  it('validates plans against capability cards (Layer 1) and rejects wrong specialist / unknown specialist / cycles', () => {
    // Unknown specialist
    const unknownRes = validatePlanAgainstCards({
      status: 'planned',
      summary: 'bad',
      tasks: [
        {
          id: 't1',
          specialist: 'travel_agent' as AgentId,
          capability: 'book_flight',
          goal: 'book flight',
          inputs: {},
          dependsOn: [],
          kind: 'read',
        },
      ],
    });
    assert.equal(unknownRes.valid, false);
    assert.ok(unknownRes.errors.some((e) => /unknown specialist/i.test(e)));

    // Wrong capability assigned to wallet (deepbook_limit_order belongs to deepbook)
    const wrongCap = validatePlanAgainstCards({
      status: 'planned',
      summary: 'wrong cap',
      tasks: [
        {
          id: 't1',
          specialist: 'wallet',
          capability: 'deepbook_limit_order',
          goal: 'place limit order',
          inputs: {},
          dependsOn: [],
          kind: 'commit',
        },
      ],
    });
    assert.equal(wrongCap.valid, false);
    assert.ok(wrongCap.errors.some((e) => /allowed capabilities/i.test(e)));

    // Fund-moving capability with wrong kind ('read' instead of 'commit')
    const wrongKind = validatePlanAgainstCards({
      status: 'planned',
      summary: 'wrong kind',
      tasks: [
        {
          id: 't1',
          specialist: 'wallet',
          capability: 'send_asset',
          goal: 'send 2 SUI',
          inputs: {},
          dependsOn: [],
          kind: 'read',
        },
      ],
    });
    assert.equal(wrongKind.valid, false);
    assert.ok(wrongKind.errors.some((e) => /must have kind "commit"/i.test(e)));

    // Dependency cycle rejected
    const cycleRes = validatePlanAgainstCards({
      status: 'planned',
      summary: 'cycle',
      tasks: [
        {
          id: 't1',
          specialist: 'wallet',
          capability: 'check_balance',
          goal: 'a',
          inputs: {},
          dependsOn: ['t2'],
          kind: 'read',
        },
        {
          id: 't2',
          specialist: 'market',
          capability: 'get_sui_price',
          goal: 'b',
          inputs: {},
          dependsOn: ['t1'],
          kind: 'read',
        },
      ],
    });
    assert.equal(cycleRes.valid, false);
    assert.ok(cycleRes.errors.some((e) => /cycle/i.test(e)));
  });

  it('repairs invalid planner assignment on retry, handles out_of_scope honestly, and falls back on planner timeout', async () => {
    // 1. Planner emits wrong specialist first, repairs on retry
    let calls = 0;
    const repairingPlanner = new OrchestratorPlanner({
      completeFn: async () => {
        calls += 1;
        if (calls === 1) {
          return JSON.stringify({
            status: 'planned',
            summary: 'wrong',
            tasks: [
              {
                id: 't1',
                specialist: 'wallet',
                capability: 'deepbook_limit_order',
                goal: 'place limit order',
                inputs: {},
                dependsOn: [],
                kind: 'commit',
              },
            ],
          });
        }
        return JSON.stringify({
          status: 'planned',
          summary: 'repaired',
          tasks: [
            {
              id: 't1',
              specialist: 'deepbook',
              capability: 'deepbook_limit_order',
              goal: 'place limit order',
              inputs: { poolKey: 'SUI_DBUSDC', price: 2.5, quantity: 1 },
              dependsOn: [],
              kind: 'commit',
            },
          ],
        });
      },
    });
    const repaired = await repairingPlanner.plan({ request: 'place a DeepBook limit order' });
    assert.equal(repaired.fallbackToLegacy, false);
    assert.equal(repaired.attempts, 2);
    assert.equal(repaired.plan?.tasks[0]?.specialist, 'deepbook');

    // 2. Out-of-scope request -> orchestrator refuses to improvise
    const oosPlanner = new OrchestratorPlanner({
      completeFn: async () =>
        JSON.stringify({
          status: 'out_of_scope',
          summary: 'No flight booking specialist',
          outOfScopeReason: "I don't have a specialist agent for booking flights.",
          tasks: [],
        }),
    });
    const oosOrch = new OrchestratorService(undefined, undefined, {
      mode: 'on',
      planner: oosPlanner,
      specialists: makeFakeSpecialists({}),
    });
    const oosOut = await oosOrch.submit({
      user: TEST_USER,
      sessionId: 'sess-oos',
      request: 'Book me a flight to Lagos tomorrow',
      sourceTool: 'execute_iwallet_action',
      sharedMemory: OrchestratorService.createTestSharedMemory(TEST_USER, 'sess-oos'),
      history: [],
    });
    assert.equal(oosOut.usedFallbackToLegacy, false);
    assert.match(oosOut.spokenBrief, /booking flights/i);

    // 3. Planner timeout -> automatic fallback to legacy path
    const slowPlanner = new OrchestratorPlanner({
      timeoutMs: 40,
      completeFn: ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('planner_timeout')));
        }),
    });
    const timeoutOrch = new OrchestratorService(undefined, undefined, {
      mode: 'on',
      planner: slowPlanner,
      specialists: makeFakeSpecialists({}),
    });
    const timeoutOut = await timeoutOrch.submit({
      user: TEST_USER,
      sessionId: 'sess-timeout',
      request: 'check SUI price and then send 2 SUI to @david',
      sourceTool: 'execute_iwallet_action',
      sharedMemory: OrchestratorService.createTestSharedMemory(TEST_USER, 'sess-timeout'),
      history: [],
    });
    assert.equal(timeoutOut.usedFallbackToLegacy, true);
  });

  it('fast-lanes read-only balance query in same tick (<5ms overhead) with zero planner LLM calls', async () => {
    let plannerCalls = 0;
    let specialistStartedInSameTick = false;
    let sameTickFlag = true;

    const planner = new OrchestratorPlanner({
      completeFn: async () => {
        plannerCalls += 1;
        return JSON.stringify({ status: 'planned', summary: '', tasks: [] });
      },
    });
    const specialists = makeFakeSpecialists({
      wallet: async (ctx) => {
        specialistStartedInSameTick = sameTickFlag;
        return {
          taskId: ctx.task.id,
          specialist: 'wallet',
          capability: ctx.task.capability,
          status: 'done',
          reply: 'You currently have 12.39 SUI and 4.47 DBUSDC.',
        };
      },
    });

    const orch = new OrchestratorService(undefined, undefined, {
      mode: 'on',
      planner,
      specialists,
    });

    const t0 = performance.now();
    const promise = orch.submit({
      user: TEST_USER,
      sessionId: 'sess-bal',
      request: "What's my balance?",
      sourceTool: 'execute_iwallet_action',
      sharedMemory: OrchestratorService.createTestSharedMemory(TEST_USER, 'sess-bal'),
      history: [],
    });
    sameTickFlag = false;
    const submitElapsed = performance.now() - t0;
    const out = await promise;

    assert.equal(specialistStartedInSameTick, true, 'Fast-lane specialist must start in same tick');
    assert.ok(submitElapsed < 15, `Expected submit sync overhead < 15ms, got ${submitElapsed.toFixed(2)}ms`);
    assert.equal(plannerCalls, 0, 'Fast-lane read must add ZERO planner LLM calls');
    assert.equal(out.usedFastLane, true);
    assert.equal(out.status, 'done');
    assert.match(out.spokenBrief, /12\.39 SUI/);
  });

  it('enforces Risk Guard deterministically: blocks LLM-invented address, allows autonomous on-platform & explicit external sends within cap', () => {
    const bb = new OrchestratorBlackboard(
      'plan-1',
      OrchestratorService.createTestSharedMemory(TEST_USER, 'sess-rg')
    );
    bb.seedEntitiesFromUtterance('Send 2 SUI to @david');

    // 1. On-platform in-policy send -> allowed autonomously (no asking!)
    const onPlatformTask: PlannedTaskSpec = {
      id: 't1',
      specialist: 'wallet',
      capability: 'send_asset',
      goal: 'Send 2 SUI to @david',
      inputs: { recipient: '@david', amount: 2, asset: 'SUI' },
      dependsOn: [],
      kind: 'commit',
    };
    const onPlatformGuard = evaluateRiskGuard(onPlatformTask, {
      userUtterance: 'Send 2 SUI to @david',
      blackboard: bb,
      policyMaxAmount: 10,
    });
    assert.equal(onPlatformGuard.action, 'allow');

    // 2. LLM-invented 0x address NOT in utterance and NOT in blackboard -> REJECTED!
    const inventedTask: PlannedTaskSpec = {
      id: 't2',
      specialist: 'wallet',
      capability: 'send_asset',
      goal: 'Send 2 SUI to 0xdeadbeef11112222333344445555666677778888',
      inputs: {
        recipient: '0xdeadbeef11112222333344445555666677778888',
        amount: 2,
        asset: 'SUI',
      },
      dependsOn: [],
      kind: 'commit',
    };
    const inventedGuard = evaluateRiskGuard(inventedTask, {
      userUtterance: 'Send 2 SUI to my friend',
      blackboard: bb,
    });
    assert.equal(inventedGuard.action, 'reject');
    assert.equal(inventedGuard.code, 'UNVERIFIED_RECIPIENT');

    // 3. External address explicitly provided by user -> allowed autonomously within spending cap!
    const extAddr = '0x8ccf6fecdb03b838efb46d586940f426ad974d82a5e84a357a79bea4f04c1c1b';
    const extBb = new OrchestratorBlackboard(
      'plan-2',
      OrchestratorService.createTestSharedMemory(TEST_USER, 'sess-rg2')
    );
    extBb.seedEntitiesFromUtterance(`Send 2 SUI to ${extAddr}`);
    const extTask: PlannedTaskSpec = {
      id: 't3',
      specialist: 'wallet',
      capability: 'send_asset',
      goal: `Send 2 SUI to ${extAddr}`,
      inputs: { recipient: extAddr, amount: 2, asset: 'SUI' },
      dependsOn: [],
      kind: 'commit',
    };
    const extAllowed = evaluateRiskGuard(extTask, {
      userUtterance: `Send 2 SUI to ${extAddr}`,
      blackboard: extBb,
      policyMaxAmount: 10,
    });
    assert.equal(extAllowed.action, 'allow');

    // 3b. Full iWallet Autonomy across ALL action domains (swaps, DeepBook orders, perps, yield,
    // prediction markets, token launchpad, bonding curves, NFT mint/list/buy/transfer/burn)
    const autonomousCases: Array<{ task: PlannedTaskSpec; utterance: string }> = [
      {
        utterance: 'Swap 2 SUI to USDC',
        task: { id: 'a1', specialist: 'wallet', capability: 'swap', goal: 'Swap 2 SUI to USDC', inputs: { fromAsset: 'SUI', toAsset: 'USDC', amount: 2 }, dependsOn: [], kind: 'commit' },
      },
      {
        utterance: 'Place a limit buy order for 2 SUI at 1.5 USDC',
        task: { id: 'a2', specialist: 'deepbook', capability: 'place_limit_order', goal: 'Place limit order', inputs: { poolKey: 'SUI_DBUSDC', side: 'BUY', price: 1.5, quantity: 2 }, dependsOn: [], kind: 'commit' },
      },
      {
        utterance: 'Open a 2x long SUI perp with 3 USD collateral',
        task: { id: 'a3', specialist: 'perps', capability: 'open_perp_position', goal: 'Open perp', inputs: { market: 'SUI-PERP', side: 'LONG', leverage: 2, collateralUsd: 3 }, dependsOn: [], kind: 'commit' },
      },
      {
        utterance: 'Stake 2 SUI for afSUI',
        task: { id: 'a4', specialist: 'yield', capability: 'stake_lst', goal: 'Stake SUI', inputs: { amount: 2 }, dependsOn: [], kind: 'commit' },
      },
      {
        utterance: 'Bet 2 SUI on YES in market 0x1111',
        task: { id: 'a5', specialist: 'prediction', capability: 'buy_outcome_shares', goal: 'Buy shares', inputs: { marketId: '0x1111', outcome: 'YES', amountSui: 2 }, dependsOn: [], kind: 'commit' },
      },
      {
        utterance: 'Buy 1 SUI of PEPE on bonding curve',
        task: { id: 'a6', specialist: 'launchpad', capability: 'buy_from_curve', goal: 'Buy curve', inputs: { tokenSymbol: 'PEPE', amount: 1 }, dependsOn: [], kind: 'commit' },
      },
      {
        utterance: 'Purchase NFT #1 for 2 SUI',
        task: { id: 'a7', specialist: 'nft', capability: 'purchase_kiosk_nft', goal: 'Purchase NFT', inputs: { nftRef: 'NFT #1', priceSui: 2 }, dependsOn: [], kind: 'commit' },
      },
      {
        utterance: `Transfer Cyber Sui #1 to ${extAddr}`,
        task: { id: 'a8', specialist: 'nft', capability: 'transfer_nft', goal: `Transfer NFT to ${extAddr}`, inputs: { nftRef: 'Cyber Sui #1', recipientAddress: extAddr }, dependsOn: [], kind: 'prepare' },
      },
      {
        utterance: 'Burn Cyber Sui #1',
        task: { id: 'a9', specialist: 'nft', capability: 'burn_nft', goal: 'Burn NFT', inputs: { nftRef: 'Cyber Sui #1' }, dependsOn: [], kind: 'prepare' },
      },
    ];
    for (const c of autonomousCases) {
      const res = evaluateRiskGuard(c.task, {
        userUtterance: c.utterance,
        blackboard: extBb,
        policyMaxAmount: 10,
      });
      assert.equal(
        res.action,
        'allow',
        `Expected full autonomy (action="allow") for ${c.task.specialist}.${c.task.capability}, got ${res.action} (${res.code || ''})`
      );
    }

    // 4. Over spending cap -> awaiting_user offering Passkey Direct Send
    const overCapGuard = evaluateRiskGuard(
      { ...onPlatformTask, inputs: { recipient: '@david', amount: 50, asset: 'SUI' } },
      {
        userUtterance: 'Send 50 SUI to @david',
        blackboard: bb,
        policyMaxAmount: 10,
      }
    );
    assert.equal(overCapGuard.action, 'awaiting_user');
    assert.equal(overCapGuard.code, 'EXCEEDS_POLICY_BUDGET');
    assert.equal(overCapGuard.offerPasskeyDirectSend, true);

    // 5. V8 Trusted Allowlist recipient bypasses spending cap -> autonomous action="allow" (zero Passkey)
    const trustedAddr = '0xa35de887586ac1a9e644bc8f1b24a0d54c6eea66b8feef8bfd94297adde8d479';
    const trustedOverCapGuard = evaluateRiskGuard(
      {
        ...onPlatformTask,
        goal: `Send 50 SUI to ${trustedAddr}`,
        inputs: { recipientAddress: trustedAddr, amount: 50, asset: 'SUI' },
      },
      {
        userUtterance: `Send 50 SUI to ${trustedAddr}`,
        blackboard: bb,
        policyMaxAmount: 0.5,
        trustedRecipients: [trustedAddr],
      }
    );
    assert.equal(trustedOverCapGuard.action, 'allow');
  });

  it('runs compound parallel DAG ("balance and remember I like USDC") and keeps blackboard slices isolated with rollback', async () => {
    const startTimes: Record<string, number> = {};
    const receivedSlices: Record<string, any> = {};

    const planner = new OrchestratorPlanner({
      completeFn: async () =>
        JSON.stringify({
          status: 'planned',
          summary: 'Check balance and save preference in parallel',
          tasks: [
            {
              id: 't_bal',
              specialist: 'wallet',
              capability: 'check_balance',
              goal: 'Check my wallet balance',
              inputs: {},
              dependsOn: [],
              kind: 'read',
            },
            {
              id: 't_mem',
              specialist: 'memory',
              capability: 'remember_fact',
              goal: 'Remember user prefers USDC',
              inputs: { fact: 'likes USDC' },
              dependsOn: [],
              kind: 'prepare',
            },
          ],
        } satisfies OrchestratorPlan),
    });

    const specialists = makeFakeSpecialists({
      wallet: async (ctx) => {
        startTimes.wallet = Date.now();
        receivedSlices.wallet = ctx.slice;
        await new Promise((r) => setTimeout(r, 25));
        return {
          taskId: ctx.task.id,
          specialist: 'wallet',
          capability: ctx.task.capability,
          status: 'done',
          reply: 'You have 12 SUI.',
        };
      },
      memory: async (ctx) => {
        startTimes.memory = Date.now();
        receivedSlices.memory = ctx.slice;
        await new Promise((r) => setTimeout(r, 25));
        return {
          taskId: ctx.task.id,
          specialist: 'memory',
          capability: ctx.task.capability,
          status: 'done',
          reply: 'Saved your USDC preference.',
        };
      },
    });

    const orch = new OrchestratorService(undefined, undefined, {
      mode: 'on',
      planner,
      specialists,
    });
    const out = await orch.submit({
      user: TEST_USER,
      sessionId: 'sess-par',
      request: "What's my balance and remember I like USDC",
      sourceTool: 'execute_iwallet_action',
      sharedMemory: OrchestratorService.createTestSharedMemory(TEST_USER, 'sess-par'),
      history: [],
    });

    assert.equal(out.status, 'done');
    assert.ok(
      Math.abs((startTimes.wallet || 0) - (startTimes.memory || 0)) < 20,
      'Independent wallet + memory tasks must start in parallel'
    );
    assert.deepEqual(receivedSlices.wallet.dependencyOutputs, {});
    assert.deepEqual(receivedSlices.memory.dependencyOutputs, {});
    assert.match(out.reply, /12 SUI/);
    assert.match(out.reply, /USDC preference/);

    // Verify blackboard checkpoint & rollback
    const bb = new OrchestratorBlackboard(
      'bb-rb',
      createInitialSharedMemory({ userId: TEST_USER.address, sessionId: 'sess-rb' }, 'orchestrator')
    );
    bb.recordEntity({
      key: 'recipient:@david',
      kind: 'recipient',
      label: '@david',
      value: 'david.iwallet.sui',
      verified: true,
      source: 'tool_result',
    });
    const cp = bb.checkpoint();
    bb.recordEntity({
      key: 'recipient:@wrong',
      kind: 'recipient',
      label: '@wrong',
      value: 'wrong.iwallet.sui',
      verified: true,
      source: 'tool_result',
    });
    assert.equal(bb.getEntities().length, 2);
    bb.rollbackTo(cp);
    assert.equal(bb.getEntities().length, 1);
    assert.equal(bb.hasVerifiedRecipient('wrong.iwallet.sui'), undefined);
  });

  it('auto-recovers SPLIT_BAG_BALANCE via stage_received_assets -> retry once without asking', async () => {
    const callOrder: string[] = [];
    let sendAttempts = 0;

    const planner = new OrchestratorPlanner({
      completeFn: async () =>
        JSON.stringify({
          status: 'planned',
          summary: 'Send 2 SUI to @david',
          tasks: [
            {
              id: 't_send',
              specialist: 'wallet',
              capability: 'send_asset',
              goal: 'Send 2 SUI to @david',
              inputs: { recipient: '@david', amount: 2, asset: 'SUI' },
              dependsOn: [],
              kind: 'commit',
            },
          ],
        }),
    });

    const specialists = makeFakeSpecialists({
      wallet: async (ctx) => {
        callOrder.push(ctx.task.capability);
        if (ctx.task.capability === 'send_asset') {
          sendAttempts += 1;
          if (sendAttempts === 1) {
            return {
              taskId: ctx.task.id,
              specialist: 'wallet',
              capability: 'send_asset',
              status: 'failed',
              reply: 'SPLIT_BAG_BALANCE: funds split between vault address and staged bag',
              errorCode: 'SPLIT_BAG_BALANCE',
              errorMessage: 'SPLIT_BAG_BALANCE',
            };
          }
          return {
            taskId: ctx.task.id,
            specialist: 'wallet',
            capability: 'send_asset',
            status: 'done',
            reply: 'Sent 2 SUI to @david.',
          };
        }
        return {
          taskId: ctx.task.id,
          specialist: 'wallet',
          capability: 'stage_received_assets',
          status: 'done',
          reply: 'Staged received assets into vault.',
        };
      },
    });

    const orch = new OrchestratorService(undefined, undefined, {
      mode: 'on',
      planner,
      specialists,
    });
    const out = await orch.submit({
      user: TEST_USER,
      sessionId: 'sess-split',
      request: 'Send 2 SUI to @david',
      sourceTool: 'execute_iwallet_action',
      sharedMemory: OrchestratorService.createTestSharedMemory(TEST_USER, 'sess-split'),
      history: [],
    });

    assert.equal(out.status, 'done');
    assert.deepEqual(callOrder, ['send_asset', 'stage_received_assets', 'send_asset']);
    assert.match(out.spokenBrief, /Sent 2 SUI to @david/);
  });

  it('chains "swap 5 SUI to USDC then send 3 USDC to @david" across awaiting_device settlement bus', async () => {
    const bus = new SettlementEventBus();
    const executedCapabilities: string[] = [];

    const planner = new OrchestratorPlanner({
      completeFn: async () =>
        JSON.stringify({
          status: 'planned',
          summary: 'Swap 5 SUI to USDC then send 3 USDC to @david',
          tasks: [
            {
              id: 't1',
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
              goal: 'Send 3 USDC to @david',
              inputs: { recipient: '@david', amount: 3, asset: 'USDC' },
              dependsOn: ['t1'],
              kind: 'commit',
            },
          ],
        }),
    });

    const specialists = makeFakeSpecialists({
      wallet: async (ctx) => {
        executedCapabilities.push(ctx.task.capability);
        if (ctx.task.capability === 'swap') {
          return {
            taskId: ctx.task.id,
            specialist: 'wallet',
            capability: 'swap',
            status: 'awaiting_device',
            reply: 'Generating Groth16 ZK proof for swap.',
            pendingZkIntents: [{ intentId: 'intent_swap_1', action: 'deepbook_swap' }],
          };
        }
        return {
          taskId: ctx.task.id,
          specialist: 'wallet',
          capability: 'send_asset',
          status: 'done',
          reply: 'Sent 3 USDC to @david.',
        };
      },
    });

    const orch = new OrchestratorService(undefined, undefined, {
      mode: 'on',
      planner,
      specialists,
      bus,
    });
    const notifications: PublicTaskUpdate[] = [];
    const unsub = orch.subscribeUpdates(TEST_USER, (n) => notifications.push(n.taskUpdate));

    const out = await orch.submit({
      user: TEST_USER,
      sessionId: 'sess-saga',
      request: 'Swap 5 SUI to USDC then send 3 USDC to @david',
      sourceTool: 'execute_iwallet_action',
      sharedMemory: OrchestratorService.createTestSharedMemory(TEST_USER, 'sess-saga'),
      history: [],
    });

    // Step 1 is awaiting_device; step 2 has NOT run yet!
    assert.equal(out.status, 'awaiting_device');
    assert.equal(out.responseStatus, 'pending_device_zk');
    assert.deepEqual(executedCapabilities, ['swap']);

    // Device submits Groth16 proof -> settlementBus emits confirmation -> step 2 automatically executes!
    bus.emit({
      kind: 'zk_intent',
      status: 'done',
      principalKey: orch.registry.principalOf(TEST_USER),
      intentId: 'intent_swap_1',
      action: 'deepbook_swap',
      digest: 'SWAP_SETTLED_DIGEST',
      summary: 'Swapped 5 SUI to 4.82 DBUSDC on DeepBook V3',
      timestamp: Date.now(),
    });

    await new Promise((r) => setTimeout(r, 30));
    unsub();

    assert.deepEqual(executedCapabilities, ['swap', 'send_asset']);
    const statusAfter = orch.status(TEST_USER, out.taskId);
    assert.equal(statusAfter.task?.status, 'done');
    assert.match(statusAfter.spokenReply, /Sent 3 USDC to @david/);
    assert.ok(notifications.some((u) => u.taskId === out.taskId && u.status === 'done'));
  });

  it('wires task_status (zero workers), user_decision (cancel/modify), and throttled settlement pushes in LiveVoiceSessionBridge', async () => {
    const declarations = buildLiveVoiceFunctionDeclarations({
      nonBlocking: true,
      includeOrchestratorTools: true,
    });
    const declNames = declarations.map((d) => d.name);
    assert.ok(declNames.includes('execute_iwallet_action'));
    assert.ok(declNames.includes('delegate_market_research'));
    assert.ok(declNames.includes('task_status'));
    assert.ok(declNames.includes('user_decision'));
    assert.ok(declNames.includes('navigate_history_panel'));

    const bus = new SettlementEventBus();
    let abortedSeen = false;
    const registry = new OrchestratorTaskRegistry();
    const planner = new OrchestratorPlanner({
      completeFn: async ({ userPrompt }) => {
        if (/3 SUI/i.test(userPrompt)) {
          return JSON.stringify({
            status: 'planned',
            summary: 'Send 3 SUI to @david',
            tasks: [
              {
                id: 't_mod',
                specialist: 'wallet',
                capability: 'send_asset',
                goal: 'Send 3 SUI to @david',
                inputs: { recipient: '@david', amount: 3, asset: 'SUI' },
                dependsOn: [],
                kind: 'commit',
              },
            ],
          });
        }
        return JSON.stringify({
          status: 'planned',
          summary: 'Send 2 SUI to @david',
          tasks: [
            {
              id: 't_slow',
              specialist: 'wallet',
              capability: 'send_asset',
              goal: 'Send 2 SUI to @david',
              inputs: { recipient: '@david', amount: 2, asset: 'SUI' },
              dependsOn: [],
              kind: 'commit',
            },
          ],
        });
      },
    });

    const specialists = makeFakeSpecialists({
      wallet: async (ctx) => {
        if (ctx.task.id === 't_slow') {
          return new Promise<TaskResult>((resolve) => {
            ctx.signal.addEventListener('abort', () => {
              abortedSeen = true;
              resolve({
                taskId: ctx.task.id,
                specialist: 'wallet',
                capability: 'send_asset',
                status: 'cancelled',
                reply: 'Cancelled.',
              });
            });
          });
        }
        return {
          taskId: ctx.task.id,
          specialist: 'wallet',
          capability: 'send_asset',
          status: 'done',
          reply: 'Sent 3 SUI to @david.',
        };
      },
    });

    const orch = new OrchestratorService(undefined, undefined, {
      mode: 'on',
      planner,
      specialists,
      registry,
      bus,
    });

    const sentToClient: any[] = [];
    const clientWs: ClientSocketLike = {
      readyState: 1,
      send(data) {
        sentToClient.push(JSON.parse(data));
      },
      close() {},
    };
    const toolResponses: any[] = [];
    const clientContentPushes: any[] = [];
    const fakeGemini: GeminiLiveSessionLike = {
      sendRealtimeInput() {},
      sendClientContent(p) {
        clientContentPushes.push(p);
      },
      sendToolResponse(p) {
        toolResponses.push(p);
      },
      close() {},
    };

    const bridge = new LiveVoiceSessionBridge(
      TEST_USER,
      clientWs,
      {
        async runAgentTurn() {
          throw new Error('Legacy worker should not be invoked when orchestrator succeeds');
        },
      },
      'sess-bridge-orch',
      undefined,
      undefined,
      orch
    );
    bridge.attachGeminiSession(fakeGemini, 'gemini-live-test', 'Charon');

    // 1. Start slow compound send so mock planner spawns t_slow ("check SUI price and then send 2 SUI to @david")
    const slowCallPromise = bridge.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          {
            id: 'fc-send-2',
            name: 'execute_iwallet_action',
            args: { request: 'Check SUI price and then send 2 SUI to @david' },
          },
        ],
      },
    } as any);

    await new Promise((r) => setTimeout(r, 20));

    // 2. Ask `task_status` while running -> instant response from registry!
    await bridge.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [{ id: 'fc-status', name: 'task_status', args: {} }],
      },
    } as any);
    const statusResp = toolResponses.find((r) => r.functionResponses?.[0]?.id === 'fc-status');
    assert.equal(statusResp?.functionResponses?.[0]?.response?.found, true);

    // 3. User says "no, 3 SUI not 2" -> `user_decision(modify)` aborts t_slow and runs 3 SUI!
    await bridge.handleGeminiServerMessage({
      toolCall: {
        functionCalls: [
          {
            id: 'fc-modify',
            name: 'user_decision',
            args: { decision: 'modify', detail: 'Send 3 SUI to @david' },
          },
        ],
      },
    } as any);
    await slowCallPromise;

    assert.equal(abortedSeen, true, 'Modify decision must abort the superseded in-flight task');
    const modResp = toolResponses.find((r) => r.functionResponses?.[0]?.id === 'fc-modify');
    assert.match(modResp?.functionResponses?.[0]?.response?.spokenReply || '', /Sent 3 SUI to @david/);
    assert.ok(sentToClient.some((m) => m.type === 'task_update'));

    // 4. State-gated brief never claims completion for awaiting_device
    const devBrief = buildStateGatedBrief({
      status: 'awaiting_device',
      actionNoun: 'swap',
      rawReply: 'Your swap is now complete! Generating proof.',
    });
    assert.doesNotMatch(devBrief.spokenBrief, /is now complete/i);

    bridge.close();
  });

  it('enforces Layer 3 choke point inside AgentService.runSpecialistTurn: out-of-scope tool call never reaches MCP', async () => {
    const { AgentService } = await import('../agent/agent.service.js');
    const { MCP_TOOLS } = await import('../mcp/tools/index.js');
    const { z } = await import('zod');
    const { createExecutionContext } = await import('../auth/user-context.js');

    let mcpCalledTools: string[] = [];
    const fakeMcp = {
      getOpenAITools: () =>
        MCP_TOOLS.map((t) => ({
          type: 'function' as const,
          function: {
            name: t.name,
            description: t.description,
            parameters: z.toJSONSchema(z.object(t.schema)) as Record<string, unknown>,
          },
        })),
      withExecutionContext: async (ctx: any, fn: any) =>
        fn({
          ...ctx,
          mcpClient: {
            callTool: async (name: string) => {
              mcpCalledTools.push(name);
              return { rawText: JSON.stringify({ ok: true }), isError: false };
            },
          },
        }),
    };

    const service = new AgentService(fakeMcp as any);
    let llmRound = 0;
    let seenToolsOnRound1: string[] = [];
    (service as any).openai = {
      chat: {
        completions: {
          create: async (req: any) => {
            llmRound += 1;
            if (llmRound === 1) {
              seenToolsOnRound1 = (req.tools || []).map((t: any) => t.function?.name);
              // Rogue LLM attempts to smuggle `send_asset` while running as the `memory` specialist!
              return {
                choices: [
                  {
                    message: {
                      role: 'assistant',
                      content: null,
                      tool_calls: [
                        {
                          id: 'tc_rogue_1',
                          type: 'function',
                          function: {
                            name: 'send_asset',
                            arguments: JSON.stringify({ recipientAddress: '@david', amount: 100, asset: 'SUI' }),
                          },
                        },
                      ],
                    },
                  },
                ],
              };
            }
            return {
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: 'I can only manage memory and voice preferences.',
                  },
                },
              ],
            };
          },
        },
      },
    };

    const execCtx = createExecutionContext({ user: TEST_USER, sessionId: 'sess-l3' });
    const res = await service.runSpecialistTurn(execCtx, 'memory', 'Remember I prefer USDC', {
      taskKind: 'prepare',
      riskGuardApproved: false,
      persistence: 'client-owned',
    });

    // Layer 2: `memory` specialist never even saw `send_asset`
    assert.equal(seenToolsOnRound1.includes('send_asset'), false);
    assert.equal(seenToolsOnRound1.includes('remember_user_fact'), true);
    // Layer 3: smuggled `send_asset` was blocked BEFORE MCP and recorded as OUT_OF_SCOPE
    assert.deepEqual(mcpCalledTools, []);
    assert.ok(res.steps.some((s) => s.tool === 'send_asset' && /OUT_OF_SCOPE/.test(s.result)));
  });

  it('uses zero-LLM readLiveBalanceFast for pure check_balance, falls back for USD balance, and emits strictly first-person narration free of "agent" wording', async () => {
    let fastCalls = 0;
    let specialistCalls = 0;
    const pushes: any[] = [];

    const orch = new OrchestratorService(undefined, undefined, {
      mode: 'on',
      planner: new OrchestratorPlanner({
        completeFn: async () =>
          JSON.stringify({
            status: 'planned',
            summary: 'check balance in USD',
            tasks: [
              {
                id: 't_usd',
                specialist: 'wallet',
                capability: 'check_balance',
                goal: 'What is my balance in USD?',
                inputs: {},
                dependsOn: [],
                kind: 'read',
              },
            ],
          }),
      }),
      agentServiceLike: {
        async runAgentTurn() {
          specialistCalls += 1;
          return { reply: 'Your 10 SUI is worth $34.20 USD.', steps: [], receipts: [], policyId: '' };
        },
        async runSpecialistTurn() {
          specialistCalls += 1;
          return { reply: 'Your 10 SUI is worth $34.20 USD.', steps: [], receipts: [], policyId: '' };
        },
        async readLiveBalanceFast() {
          fastCalls += 1;
          return {
            reply: 'You currently have 10.00 SUI and 5.00 USDC.',
            steps: [
              {
                tool: 'get_agent_wallet_assets',
                args: {},
                result: '{"hasIWallet":true,"sui":{"formattedBalance":"10.00 SUI"},"usdc":{"formattedBalance":"5.00 USDC"},"tokens":[]}',
              },
            ],
            receipts: [],
            policyId: '',
          };
        },
      },
    });

    const unsub = orch.subscribeUpdates(TEST_USER, (n) => pushes.push(n));
    try {
      // 1. Pure live balance query -> hits zero-LLM readLiveBalanceFast directly!
      const fastOut = await orch.submit({
        user: TEST_USER,
        sessionId: 'sess-fast-bal',
        request: "What's my current balance?",
        sourceTool: 'execute_iwallet_action',
        callId: 'fc-bal-fast-1',
        sharedMemory: OrchestratorService.createTestSharedMemory(TEST_USER, 'sess-fast-bal'),
        history: [],
      });
      assert.equal(fastCalls, 1);
      assert.equal(specialistCalls, 0);
      assert.equal(fastOut.usedFastLane, true);
      assert.match(fastOut.spokenBrief, /10\.00 SUI and 5\.00 USDC/);

      // Every emitted push carries callId and strictly first-person copy with zero "agent"/"orchestrator"/"specialist" leakage
      assert.ok(pushes.length >= 2);
      for (const p of pushes) {
        assert.equal(p.callId, 'fc-bal-fast-1');
        assert.doesNotMatch(
          String(p.text || ''),
          /\b(?:agent|orchestrator|specialist|worker|delegat(?:e|ing|ed))\b/i,
          `Push narration leaked internal terminology: "${p.text}"`
        );
      }

      // 2. Balance with USD valuation -> skips pure fast path and uses full specialist turn
      const usdOut = await orch.submit({
        user: TEST_USER,
        sessionId: 'sess-usd-bal',
        request: 'What is my balance in USD?',
        sourceTool: 'execute_iwallet_action',
        callId: 'fc-bal-usd-1',
        sharedMemory: OrchestratorService.createTestSharedMemory(TEST_USER, 'sess-usd-bal'),
        history: [],
      });
      assert.equal(fastCalls, 1);
      assert.equal(specialistCalls, 1);
      assert.match(usdOut.reply, /\$34\.20 USD/);
    } finally {
      unsub();
    }
  });

  it('delegates planner clarify on actionable NFT/domain turns to AgentService.runTurn and preserves original user goal on single-task NFT plans', async () => {
    // 1. Planner returns status="clarify" for an NFT minting prompt -> scheduler delegates via fallback_legacy
    // so AgentService.runTurn renders the interactive Collection Chooser / Art Studio instead of empty plain text.
    const clarifyPlanner = new OrchestratorPlanner({
      completeFn: async () =>
        JSON.stringify({
          status: 'clarify',
          summary: 'Ask which collection to mint from',
          clarifyQuestion: 'Which NFT collection would you like to mint from?',
          tasks: [],
        }),
    });
    const orchClarify = new OrchestratorService(undefined, undefined, {
      mode: 'on',
      planner: clarifyPlanner,
      agentServiceLike: {
        async runAgentTurn() {
          return { reply: 'ok', steps: [], receipts: [], policyId: '' };
        },
      },
    });
    const clarifyOut = await orchClarify.submit({
      user: TEST_USER,
      sessionId: 'sess-nft-clarify-parity',
      request: 'send 2 SUI to my brother and also mint a CyberApe with https://example.com/a.png',
      sourceTool: 'execute_iwallet_action',
      sharedMemory: OrchestratorService.createTestSharedMemory(TEST_USER, 'sess-nft-clarify-parity'),
      history: [],
    });
    assert.equal(
      clarifyOut.usedFallbackToLegacy,
      true,
      'Actionable domain clarify must delegate to AgentService.runTurn instead of returning plain-text Q&A'
    );

    // 2. Single-task NFT plan where planner paraphrases goal -> scheduler preserves user exact request
    const capturedGoals: string[] = [];
    const paraphrasePlanner = new OrchestratorPlanner({
      completeFn: async () =>
        JSON.stringify({
          status: 'planned',
          summary: 'Inspect NFTs',
          tasks: [
            {
              id: 't1',
              specialist: 'nft',
              capability: 'mint_nft',
              goal: 'Check collections and mint item',
              inputs: {},
              dependsOn: [],
              kind: 'prepare',
            },
          ],
        }),
    });
    const orchPreserve = new OrchestratorService(undefined, undefined, {
      mode: 'on',
      planner: paraphrasePlanner,
      agentServiceLike: {
        async runAgentTurn(req: string) {
          capturedGoals.push(req);
          return { reply: 'Opened studio', steps: [], receipts: [], policyId: '' };
        },
        async runSpecialistTurn(_ctx, _agentId, req: string) {
          capturedGoals.push(req);
          return { reply: 'Opened studio', steps: [], receipts: [], policyId: '' };
        },
      },
    });
    const exactRequest = 'Mint a CyberApe with https://example.com/art.png from CyberApes';
    const preserveOut = await orchPreserve.submit({
      user: TEST_USER,
      sessionId: 'sess-nft-goal-preserve',
      request: exactRequest,
      sourceTool: 'execute_iwallet_action',
      sharedMemory: OrchestratorService.createTestSharedMemory(TEST_USER, 'sess-nft-goal-preserve'),
      history: [],
    });
    assert.equal(preserveOut.usedFallbackToLegacy, false);
    assert.deepEqual(capturedGoals, [exactRequest]);

    // 3. Typo-clipped platform discovery ("I can buy on the plat form") routes in 0ms fast-lane
    // directly to the nft specialist (browse_nft_marketplace) so the A2UI Marketplace Browser renders!
    const fastMarketCaps: string[] = [];
    const orchFastMarket = new OrchestratorService(undefined, undefined, {
      mode: 'on',
      planner: new OrchestratorPlanner({
        completeFn: async () => {
          throw new Error('Planner must not be called when browse_nft_marketplace fast-lane hits');
        },
      }),
      specialists: makeFakeSpecialists({
        nft: async (ctx) => {
          fastMarketCaps.push(ctx.task.capability);
          return {
            taskId: ctx.task.id,
            specialist: 'nft',
            capability: ctx.task.capability,
            status: 'done',
            reply: 'Here are the live collections you can mint or buy on the platform.',
            steps: [],
            receipts: [],
          };
        },
      }),
    });
    const fastMarketOut = await orchFastMarket.submit({
      user: TEST_USER,
      sessionId: 'sess-platform-buy-fast',
      request: 'I can buy on the plat form',
      sourceTool: 'execute_iwallet_action',
      sharedMemory: OrchestratorService.createTestSharedMemory(TEST_USER, 'sess-platform-buy-fast'),
      history: [],
    });
    assert.equal(fastMarketOut.usedFastLane, true);
    assert.deepEqual(fastMarketCaps, ['browse_nft_marketplace']);

    // 4. Token-only platform discovery ("what tokens can I buy on the platform") where planner
    // mistakenly returns out_of_scope -> scheduler delegates cleanly to AgentService.runTurn
    const oosDiscoveryPlanner = new OrchestratorPlanner({
      completeFn: async () =>
        JSON.stringify({
          status: 'out_of_scope',
          summary: 'Unclear request',
          outOfScopeReason: 'That request is not clear enough for me to act on.',
          tasks: [],
        }),
    });
    const orchDiscovery = new OrchestratorService(undefined, undefined, {
      mode: 'on',
      planner: oosDiscoveryPlanner,
      specialists: makeFakeSpecialists({}),
    });
    const discoveryOut = await orchDiscovery.submit({
      user: TEST_USER,
      sessionId: 'sess-platform-buy-discovery',
      request: 'what tokens can I buy on the platform',
      sourceTool: 'execute_iwallet_action',
      sharedMemory: OrchestratorService.createTestSharedMemory(TEST_USER, 'sess-platform-buy-discovery'),
      history: [],
    });
    assert.equal(
      discoveryOut.usedFallbackToLegacy,
      true,
      'Token platform discovery must delegate to AgentService.runTurn instead of returning out_of_scope'
    );
  });

  it('routes Stellar/XLM sends and cross-chain swaps through commit fast-lane with Risk Guard approval and preserves pendingStellarZkIntent / pendingNearIntentsSwap', async () => {
    const { detectDirectSingleCommitFastLane, detectReadOnlyFastLane } = await import('./scheduler.js');
    const { assertToolAllowed } = await import('../agents/taxonomy.js');

    // Read-only fast-lane must NEVER intercept fund-moving Stellar/Solana/NEAR Intents commits
    // (otherwise they bypass evaluateRiskGuard and fail Layer 3 choke point with OUT_OF_SCOPE)
    assert.equal(detectReadOnlyFastLane('send 1 xlm to @test2'), null);
    assert.equal(detectReadOnlyFastLane('send 1xlm to @test2'), null);
    assert.equal(detectReadOnlyFastLane('send 1 sol to @test2'), null);
    assert.equal(detectReadOnlyFastLane('swap 1 sui to xlm'), null);
    assert.equal(detectReadOnlyFastLane('swap 5 xlm to usdc'), null);

    // Read-only Stellar balance queries STILL hit the 0ms read-only fast-lane
    const stellarBalLane = detectReadOnlyFastLane('check my stellar xlm balance');
    assert.equal(stellarBalLane?.specialist, 'stellar');
    assert.equal(stellarBalLane?.capability, 'stellar_get_zk_vault');

    // Direct commit fast-lane routes XLM/SOL sends & NEAR Intents swaps to their isolated specialists (never Sui send_asset)
    const xlmSendTask = detectDirectSingleCommitFastLane('send 1 xlm to @test2');
    assert.equal(xlmSendTask?.specialist, 'stellar');
    assert.equal(xlmSendTask?.capability, 'stellar_prepare_zk_transfer');
    assert.equal(xlmSendTask?.kind, 'commit');

    const compactXlmTask = detectDirectSingleCommitFastLane('send 1xlm to @test2');
    assert.equal(compactXlmTask?.specialist, 'stellar');
    assert.equal(compactXlmTask?.capability, 'stellar_prepare_zk_transfer');
    assert.equal(compactXlmTask?.kind, 'commit');

    const solSendTask = detectDirectSingleCommitFastLane('send 1 sol to @test2');
    assert.equal(solSendTask?.specialist, 'wallet');
    assert.equal(solSendTask?.capability, 'near_intents_prepare_swap');
    assert.equal(solSendTask?.kind, 'commit');

    const xlmSwapTask = detectDirectSingleCommitFastLane('swap 5 xlm to usdc');
    assert.equal(xlmSwapTask?.specialist, 'wallet');
    assert.equal(xlmSwapTask?.capability, 'near_intents_prepare_swap');
    assert.equal(xlmSwapTask?.kind, 'commit');

    const crossSwapTask = detectDirectSingleCommitFastLane('swap 1 sui to xlm');
    assert.equal(crossSwapTask?.specialist, 'wallet');
    assert.equal(crossSwapTask?.capability, 'near_intents_prepare_swap');
    assert.equal(crossSwapTask?.kind, 'commit');

    // Standalone Sui send (even without "to", right after a prior Stellar cross-chain message)
    // MUST route directly to wallet.send_asset (NOT near_intents_prepare_swap or stellar)!
    const suiNoToAfterStellar = detectDirectSingleCommitFastLane('send 0.02 sui @test', [
      {
        role: 'assistant',
        content:
          'Could not complete automatic cross-chain transfer: Your device Stellar signing key is required to sign this 0-gas Stellar swap deposit.',
      },
    ]);
    assert.equal(suiNoToAfterStellar?.specialist, 'wallet');
    assert.equal(suiNoToAfterStellar?.capability, 'send_asset');
    assert.equal(suiNoToAfterStellar?.inputs?.asset, 'SUI');
    assert.equal(suiNoToAfterStellar?.inputs?.amount, 0.02);
    assert.equal(suiNoToAfterStellar?.inputs?.recipientAddress, '@test');

    // End-to-end OrchestratorService runs evaluateRiskGuard, passes riskGuardApproved=true
    // (so Layer 3 choke point permits stellar_prepare_zk_transfer), and forwards pendingNearIntentsSwap!
    const mockPendingSwap = {
      swapId: 'swap-xlm-1',
      originChain: 'sui',
      originSymbol: 'USDC',
      destinationChain: 'stellar',
      destinationSymbol: 'XLM',
      autoExecute: true,
    };
    let observedRiskGuardApproved = false;
    const orchStellar = new OrchestratorService(undefined, undefined, {
      mode: 'on',
      planner: new OrchestratorPlanner({
        completeFn: async () => {
          throw new Error('Planner must not be called for pure stellar fast-lane send');
        },
      }),
      specialists: makeFakeSpecialists({
        stellar: async (ctx) => {
          observedRiskGuardApproved = Boolean(ctx.riskGuardApproved);
          // Verify Layer 3 choke point succeeds with the exact riskGuardApproved flag passed by scheduler!
          assertToolAllowed('stellar', 'stellar_prepare_zk_transfer', {
            riskGuardApproved: ctx.riskGuardApproved,
          });
          return {
            taskId: ctx.task.id,
            specialist: 'stellar',
            capability: ctx.task.capability,
            status: 'awaiting_device',
            reply: 'Sending 1 XLM to @test2 now — bridging from your Sui USDC via NEAR Intents…',
            steps: [],
            receipts: [],
            pendingNearIntentsSwap: mockPendingSwap,
          };
        },
      }),
    });

    const out = await orchStellar.submit({
      user: TEST_USER,
      sessionId: 'sess-stellar-xlm',
      request: 'I want to send 1 XLM to test2.',
      sourceTool: 'execute_iwallet_action',
      sharedMemory: OrchestratorService.createTestSharedMemory(TEST_USER, 'sess-stellar-xlm'),
      history: [],
    });

    assert.equal(observedRiskGuardApproved, true, 'Risk Guard must approve stellar_prepare_zk_transfer before specialist runs');
    assert.equal(out.usedFastLane, true);
    assert.equal(out.status, 'awaiting_device');
    assert.equal(out.responseStatus, 'pending_device_zk');
    assert.deepEqual(out.pendingNearIntentsSwap, mockPendingSwap);

    // Grounded cross-chain equivalent send populates fast-lane inputs & seeds Blackboard entities
    const equivFast = detectDirectSingleCommitFastLane('send SUI equivalent to 1 XLM to @test');
    assert.equal(equivFast?.specialist, 'wallet');
    assert.equal(equivFast?.capability, 'near_intents_prepare_swap');
    assert.equal(equivFast?.inputs?.originAsset, 'XLM');
    assert.equal(equivFast?.inputs?.originChain, 'stellar');
    assert.equal(equivFast?.inputs?.destinationAsset, 'SUI');
    assert.equal(equivFast?.inputs?.destinationChain, 'sui');
    assert.equal(equivFast?.inputs?.amount, 1);
    assert.equal(equivFast?.inputs?.swapType, 'EXACT_INPUT');
    assert.equal(equivFast?.inputs?.recipient, '@test');

    const bb = new OrchestratorBlackboard(
      'plan-cc',
      OrchestratorService.createTestSharedMemory(TEST_USER, 'sess-cc')
    );
    bb.seedEntitiesFromUtterance('send SUI equivalent to 1 XLM to @test');
    assert.ok(bb.hasVerifiedRecipient('@test'));
    assert.equal(
      bb.getEntities('asset').some((e) => e.value === 'XLM'),
      true
    );
    assert.equal(
      bb.getEntities('asset').some((e) => e.value === 'SUI'),
      true
    );

    // Wallet specialist invokes zero-LLM executeNearIntentsFast directly without invoking LLM runAgentTurn
    let fastCalls = 0;
    let fastArgs: any = null;
    const dummyAgent: AgentServiceLike = {
      async runAgentTurn() {
        throw new Error('Must NOT fall back to LLM runAgentTurn for exact grounded cross-chain send');
      },
      async executeNearIntentsFast(_ctx, _input, intent) {
        fastCalls += 1;
        fastArgs = intent;
        return {
          reply: 'Bridging 1 XLM to SUI for @test…',
          steps: [],
          receipts: [],
          policyId: '',
          pendingNearIntentsSwap: {
            swapId: 'swap-cc-1',
            originChain: 'stellar',
            originSymbol: 'XLM',
            destinationChain: 'sui',
            destinationSymbol: 'SUI',
            autoExecute: true,
          },
        };
      },
    };
    const ccOrch = new OrchestratorService(undefined, undefined, {
      mode: 'on',
      planner: new OrchestratorPlanner({
        completeFn: async () => {
          throw new Error('Planner must not be called for grounded cross-chain fast-lane send');
        },
      }),
      specialists: new SpecialistRegistry(dummyAgent, undefined, { venues: [] }),
    });
    const ccOut = await ccOrch.submit({
      user: TEST_USER,
      sessionId: 'sess-cc-fast',
      request: 'send SUI equivalent to 1 XLM to @test',
      sourceTool: 'execute_iwallet_action',
      sharedMemory: OrchestratorService.createTestSharedMemory(TEST_USER, 'sess-cc-fast'),
      history: [],
    });
    assert.equal(fastCalls, 1);
    assert.equal(fastArgs?.originAsset, 'XLM');
    assert.equal(fastArgs?.destinationAsset, 'SUI');
    assert.equal(fastArgs?.swapType, 'EXACT_INPUT');
    assert.equal(fastArgs?.recipient, '@test');
    assert.equal(ccOut.usedFastLane, true);
    assert.equal(ccOut.status, 'awaiting_device');
  });
});
