import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createExecutionContext, runWithExecutionContext, type AuthUser } from '../auth/user-context.js';
import { AgentController } from '../agent/agent.controller.js';
import {
  assessTransactionFlowAndComplexity,
  formatFlowContextForPlanner,
} from './transaction-flow.js';
import { OrchestratorPlanner } from './planner.js';
import { OrchestratorService } from './orchestrator.service.js';
import { SpecialistRegistry, type AgentServiceLike } from './specialists/registry.js';
import type { AgentId } from '../mcp/tools/types.js';
import type { SpecialistAgent, SpecialistRunContext, TaskResult } from './types.js';

const TEST_USER: AuthUser = {
  kind: 'user',
  method: 'google',
  gmail: 'flow.tester@example.com',
  sub: 'sub-flow-1',
  address: '0xdeadbeef00000000000000000000000000000000000000000000000000000011',
  agentId: '0xdeadbeef00000000000000000000000000000000000000000000000000000012',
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

describe('Orchestrator Transaction Flow, Task Complexity & Sub-Agent Control', () => {
  it('classifies task complexity tiers (1..5) and builds ordered transaction flow stages without prompt bloat', () => {
    const multiRails = { sui: true, stellar: true, solana: false };
    const suiOnlyRails = { sui: true, stellar: false, solana: false };

    // Tier 1: Simple Read
    const readFlow = assessTransactionFlowAndComplexity({
      request: 'What is my balance?',
      boundRails: multiRails,
    });
    assert.equal(readFlow.complexity, 'simple_read');
    assert.equal(readFlow.complexityScore, 1);
    assert.equal(readFlow.executionStrategy, 'fast_lane_read');

    const quoteFlow = assessTransactionFlowAndComplexity({
      request: 'quote 2 XLM to SUI',
      boundRails: multiRails,
    });
    assert.equal(quoteFlow.complexity, 'simple_read');
    assert.equal(quoteFlow.complexityScore, 1);
    assert.equal(quoteFlow.executionStrategy, 'fast_lane_read');

    // Tier 2 vs Tier 3: Direct Single-Rail vs Multi-Vault Shortfall Complement
    const singleRailSend = assessTransactionFlowAndComplexity({
      request: 'send 0.5 SUI to @test',
      boundRails: suiOnlyRails,
    });
    assert.equal(singleRailSend.complexity, 'direct_single_rail');
    assert.equal(singleRailSend.complexityScore, 2);

    const multiVaultSend = assessTransactionFlowAndComplexity({
      request: 'send 0.5 SUI to @test',
      boundRails: multiRails,
    });
    assert.equal(multiVaultSend.complexity, 'multi_vault_flow');
    assert.equal(multiVaultSend.complexityScore, 3);
    assert.equal(multiVaultSend.stages[0]?.rail, 'multi');

    const stellarComplementSend = assessTransactionFlowAndComplexity({
      request: 'send 1 XLM to @test2',
      boundRails: multiRails,
    });
    assert.equal(stellarComplementSend.complexity, 'multi_vault_flow');
    assert.equal(stellarComplementSend.complexityScore, 3);
    assert.equal(stellarComplementSend.executionStrategy, 'fast_lane_commit');
    assert.equal(stellarComplementSend.tasks[0]?.specialist, 'stellar');

    // Tier 4: Exact Cross-Chain Equivalent Send
    const exactCc = assessTransactionFlowAndComplexity({
      request: 'send SUI equivalent to 1 XLM to @test',
      boundRails: multiRails,
    });
    assert.equal(exactCc.complexity, 'cross_chain_flow');
    assert.equal(exactCc.complexityScore, 4);
    assert.equal(exactCc.executionStrategy, 'fast_lane_commit');
    assert.equal(exactCc.stages.length, 2);
    assert.equal(exactCc.stages[0]?.rail, 'stellar');
    assert.equal(exactCc.stages[1]?.rail, 'near_intents');
    assert.equal(exactCc.tasks[0]?.specialist, 'wallet');
    assert.equal(exactCc.tasks[0]?.capability, 'near_intents_prepare_swap');
    assert.equal(exactCc.tasks[0]?.inputs?.originAsset, 'XLM');
    assert.equal(exactCc.tasks[0]?.inputs?.destinationAsset, 'SUI');
    assert.equal(exactCc.tasks[0]?.inputs?.swapType, 'EXACT_INPUT');
    assert.equal(exactCc.tasks[0]?.inputs?.recipient, '@test');

    // Tier 4 (Inferred / Messy Voice ASR): Orchestrated flow without blind planner clarification
    const messyCc = assessTransactionFlowAndComplexity({
      request:
        'How mu ch ex cellen t jo in is to send or or how much I see come ba ck okay send wha tever I want to see the re is equi vale nt to 1 XLM to test.',
      boundRails: multiRails,
    });
    assert.equal(messyCc.complexity, 'cross_chain_flow');
    assert.equal(messyCc.complexityScore, 4);
    assert.equal(messyCc.executionStrategy, 'orchestrated_flow');
    assert.equal(messyCc.tasks[0]?.specialist, 'wallet');
    assert.equal(messyCc.tasks[0]?.capability, 'near_intents_prepare_swap');
    assert.equal(messyCc.tasks[0]?.inputs?.originAsset, 'XLM');
    assert.equal(messyCc.tasks[0]?.inputs?.destinationAsset, 'SUI');
    assert.equal(messyCc.tasks[0]?.inputs?.recipient, '@test');

    // Tier 5: Compound Multi-Specialist DAG
    const compoundFlow = assessTransactionFlowAndComplexity({
      request: 'Remember @test is my brother and send SUI equivalent to 1 XLM to @test',
      boundRails: multiRails,
    });
    assert.equal(compoundFlow.complexity, 'compound_dag');
    assert.equal(compoundFlow.complexityScore, 5);
    assert.equal(compoundFlow.executionStrategy, 'planner_dag');
    assert.ok(compoundFlow.stages.some((s) => s.specialist === 'memory'));
    assert.ok(compoundFlow.stages.some((s) => s.capability === 'near_intents_prepare_swap'));

    const plannerSlice = formatFlowContextForPlanner(compoundFlow);
    assert.match(plannerSlice, /^Flow context: \{/);
    assert.match(plannerSlice, /"complexity":"compound_dag"/);
    assert.match(plannerSlice, /"originAsset":"XLM"/);
    assert.match(plannerSlice, /"destinationAsset":"SUI"/);
  });

  it('propagates Blackboard transactionFlow slice to controlled sub-agents and feeds structured flowContext to Planner on compound DAGs', async () => {
    // 1. Messy ASR cross-chain send goes through orchestrated_flow -> Blackboard slice -> controlled wallet sub-agent (0 planner calls)
    let observedSlice: any = null;
    const orchInferred = new OrchestratorService(undefined, undefined, {
      mode: 'on',
      planner: new OrchestratorPlanner({
        completeFn: async () => {
          throw new Error('Planner must not be called for deterministic orchestrated_flow');
        },
      }),
      specialists: makeFakeSpecialists({
        wallet: async (ctx) => {
          observedSlice = ctx.slice;
          return {
            taskId: ctx.task.id,
            specialist: 'wallet',
            capability: ctx.task.capability,
            status: 'awaiting_device',
            reply: 'Bridging 1 XLM to SUI for @test…',
            pendingNearIntentsSwap: { swapId: 'swap-asr-1', autoExecute: true },
          };
        },
      }),
    });

    const asrOut = await orchInferred.submit({
      user: TEST_USER,
      sessionId: 'sess-asr-flow',
      request: 'okay send wha tever is equi vale nt to 1 XLM to test.',
      sourceTool: 'execute_iwallet_action',
      sharedMemory: OrchestratorService.createTestSharedMemory(TEST_USER, 'sess-asr-flow'),
      history: [],
    });

    assert.equal(asrOut.status, 'awaiting_device');
    assert.equal(asrOut.flowBlueprint?.complexity, 'cross_chain_flow');
    assert.equal(asrOut.flowBlueprint?.complexityScore, 4);
    assert.equal(observedSlice?.transactionFlow?.complexity, 'cross_chain_flow');
    assert.equal(observedSlice?.transactionFlow?.stages?.length, 2);

    // 2. Compound turn feeds structured Flow context into Planner's userPrompt while keeping systemPrompt static
    let capturedUserPrompt = '';
    const compoundPlanner = new OrchestratorPlanner({
      completeFn: async ({ userPrompt }) => {
        capturedUserPrompt = userPrompt;
        return JSON.stringify({
          status: 'planned',
          summary: 'Remember alias and send cross-chain equivalent',
          tasks: [
            {
              id: 't1',
              specialist: 'memory',
              capability: 'remember_fact',
              goal: 'Remember @test is my brother',
              inputs: { factKey: 'contact:brother', factValue: '@test' },
              dependsOn: [],
              kind: 'prepare',
            },
            {
              id: 't2',
              specialist: 'wallet',
              capability: 'near_intents_prepare_swap',
              goal: 'Send SUI equivalent to 1 XLM to @test',
              inputs: {
                originAsset: 'XLM',
                originChain: 'stellar',
                destinationAsset: 'SUI',
                destinationChain: 'sui',
                amount: 1,
                swapType: 'EXACT_INPUT',
                recipient: '@test',
              },
              dependsOn: [],
              kind: 'commit',
            },
          ],
        });
      },
    });

    const executedSubAgents: string[] = [];
    const orchCompound = new OrchestratorService(undefined, undefined, {
      mode: 'on',
      planner: compoundPlanner,
      specialists: makeFakeSpecialists({
        memory: async (ctx) => {
          executedSubAgents.push(`memory:${ctx.task.capability}`);
          return {
            taskId: ctx.task.id,
            specialist: 'memory',
            capability: ctx.task.capability,
            status: 'done',
            reply: 'Saved @test as your brother.',
          };
        },
        wallet: async (ctx) => {
          executedSubAgents.push(`wallet:${ctx.task.capability}`);
          return {
            taskId: ctx.task.id,
            specialist: 'wallet',
            capability: ctx.task.capability,
            status: 'awaiting_device',
            reply: 'Bridging 1 XLM to SUI for @test…',
            pendingNearIntentsSwap: { swapId: 'swap-comp-1', autoExecute: true },
          };
        },
      }),
    });

    const compOut = await orchCompound.submit({
      user: TEST_USER,
      sessionId: 'sess-compound-flow',
      request: 'Remember @test is my brother and send SUI equivalent to 1 XLM to @test',
      sourceTool: 'execute_iwallet_action',
      sharedMemory: OrchestratorService.createTestSharedMemory(TEST_USER, 'sess-compound-flow'),
      history: [],
    });

    assert.match(capturedUserPrompt, /Flow context: \{/);
    assert.match(capturedUserPrompt, /"complexity":"compound_dag"/);
    assert.match(capturedUserPrompt, /"originAsset":"XLM"/);
    assert.equal(compOut.flowBlueprint?.complexity, 'compound_dag');
    assert.equal(compOut.flowBlueprint?.complexityScore, 5);
    assert.equal(executedSubAgents.includes('memory:remember_fact'), true);
    assert.equal(executedSubAgents.includes('wallet:near_intents_prepare_swap'), true);
    assert.equal(compOut.pendingNearIntentsSwap?.swapId, 'swap-comp-1');
  });

  it('routes /api/chat through OrchestratorService with complexity telemetry and falls back cleanly on pending confirmations', async () => {
    let legacyCalls = 0;
    let persistedCalls = 0;
    let hasPending = false;

    const fakeAgent: any = {
      async hasActivePendingConfirmation() {
        return hasPending;
      },
      async recordOrchestratedChatTurn() {
        persistedCalls += 1;
      },
      async runTurn(_ctx: any, msg: string) {
        legacyCalls += 1;
        return {
          reply: `legacy:${msg}`,
          steps: [],
          receipts: [],
          policyId: '',
        };
      },
    };

    const orch = new OrchestratorService(undefined, undefined, {
      mode: 'on',
      planner: new OrchestratorPlanner({
        completeFn: async () => {
          throw new Error('Should fast-lane grounded cross-chain send');
        },
      }),
      specialists: makeFakeSpecialists({
        wallet: async (ctx) => ({
          taskId: ctx.task.id,
          specialist: 'wallet',
          capability: ctx.task.capability,
          status: 'awaiting_device',
          reply: 'Bridging 1 XLM to SUI for @test via NEAR Intents…',
          pendingNearIntentsSwap: { swapId: 'chat-swap-1', autoExecute: true },
        }),
      }),
    });

    const controller = new AgentController(fakeAgent, orch);
    const execCtx = createExecutionContext({ user: TEST_USER, sessionId: 'chat-sess-1' });

    // 1. Normal chat turn routes through Orchestrator -> controlled wallet specialist
    const chatRes = await runWithExecutionContext(execCtx, () =>
      controller.chat({ message: 'send SUI equivalent to 1 XLM to @test' })
    );
    assert.equal(legacyCalls, 0);
    assert.equal(persistedCalls, 1);
    assert.equal(chatRes.pendingNearIntentsSwap?.swapId, 'chat-swap-1');
    assert.equal(chatRes.orchestration?.complexity, 'cross_chain_flow');
    assert.equal(chatRes.orchestration?.complexityScore, 4);
    assert.equal(chatRes.orchestration?.stages?.length, 2);

    // 2. When a server pending confirmation is active ("yes"), bypasses orchestrator to deterministic handler
    hasPending = true;
    const confirmRes = await runWithExecutionContext(execCtx, () =>
      controller.chat({ message: 'yes' })
    );
    assert.equal(legacyCalls, 1);
    assert.equal(confirmRes.reply, 'legacy:yes');
  });
});
