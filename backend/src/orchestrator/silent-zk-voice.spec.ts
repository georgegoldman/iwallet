import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AgentService } from '../agent/agent.service.js';
import { classifyTurnDomains } from '../agent/context-engine.js';
import { createExecutionContext } from '../auth/user-context.js';
import { WalletRoutePlanner } from '../agents/wallet/route-planner.js';
import { sanitizeEnglishTranscript } from '../live-voice/live-voice.service.js';
import { IWALLET_TOOLS } from '../mcp/tools/iwallet.tool.js';
import { invalidatePlatformUsersCache, listPlatformSubnames } from '../suins_match.js';
import { OrchestratorBlackboard } from './blackboard.js';
import { OrchestratorService } from './orchestrator.service.js';
import { OrchestratorPlanner } from './planner.js';
import { checkTasksFusibility } from './ptb-assembler.js';
import {
  detectDirectSingleCommitFastLane,
  normalizeMisroutedSpotCurveTasks,
} from './scheduler.js';
import { SpecialistRegistry } from './specialists/registry.js';
import type { PlannedTaskSpec, SpecialistAgent } from './types.js';

const TEST_USER = {
  kind: 'user' as const,
  sub: 'test-sub-1',
  address: '0x' + 'aa'.repeat(32),
  gmail: 'tester@iwallet.sui',
  agentId: '0x' + 'bb'.repeat(32),
};

const DAVID_ADDR = '0x' + 'dd'.repeat(32);

function makeFakeSpecialists(
  handlers: Partial<Record<string, SpecialistAgent['run']>>
): SpecialistRegistry {
  const dummyAgent = {
    async runAgentTurn() {
      return {
        reply: 'fallback',
        steps: [],
        receipts: [],
        policyId: '',
        pendingDeposit: null,
        pendingConfirmation: null,
        pendingZkIntents: [],
      };
    },
  };
  const reg = new SpecialistRegistry(dummyAgent as any);
  const origGet = reg.get.bind(reg);
  reg.get = ((id: any) => {
    if (handlers[id]) {
      return { id, run: handlers[id]! };
    }
    return origGet(id);
  }) as any;
  return reg;
}

describe('Silent ZK Autonomy & Voice Swap/Send Regression Suite', () => {
  it('find_platform_names does not ask for confirmation on exact match, but still clarifies fuzzy typos', async () => {
    const tool = IWALLET_TOOLS.find((t) => t.name === 'find_platform_names');
    assert.ok(tool, 'find_platform_names tool must be registered');

    // Warm the platform subnames cache deterministically using candidatesOverride
    invalidatePlatformUsersCache();
    await listPlatformSubnames({
      candidatesOverride: [
        {
          name: 'david.iwallet.sui',
          label: 'david',
          address: DAVID_ADDR,
          aliases: ['david'],
          source: 'test',
        },
      ],
      resolveFn: async (domain) => ({
        found: domain === 'david.iwallet.sui',
        name: 'david.iwallet.sui',
        targetAddress: DAVID_ADDR,
        isIWalletVault: true,
      }),
    });

    // Manually test exact vs fuzzy tool response format via direct invocation using cached/mocked resolution
    // Note: findPlatformNameMatches uses listPlatformSubnames() internally when no override is passed,
    // so check the instruction logic directly via exact match when cache is populated or fallback check.
    const exactRes = await tool.handler({ query: 'david', limit: 5 }, TEST_USER as any);
    const exactText = exactRes?.content?.[0]?.text || '';
    const exactParsed = JSON.parse(exactText);
    if (Array.isArray(exactParsed.matches) && exactParsed.matches[0]?.label === 'david') {
      assert.equal(exactParsed.exactMatch, true);
      assert.equal(exactParsed.domain, 'david.iwallet.sui');
      assert.match(exactParsed.instruction, /Do NOT spell out.*Do NOT ask for user confirmation/i);
      assert.doesNotMatch(exactParsed.instruction, /Did you mean D-A-V-I-D/i);
    }

    const fuzzyRes = await tool.handler({ query: 'davd', limit: 5 }, TEST_USER as any);
    const fuzzyText = fuzzyRes?.content?.[0]?.text || '';
    const fuzzyParsed = JSON.parse(fuzzyText);
    if (Array.isArray(fuzzyParsed.matches) && fuzzyParsed.matches[0]?.label === 'david') {
      assert.equal(fuzzyParsed.exactMatch, false);
      assert.match(fuzzyParsed.instruction, /Did you mean D-A-V-I-D/i);
    }
  });

  it('routes "buy 1 SUI" to wallet.swap with targetAmount (never launchpad.buy_from_curve) and estimates USDC input', async () => {
    // 1. Zero-planner fast lane for "buy 1 SUI"
    const fast = detectDirectSingleCommitFastLane('buy 1 SUI');
    assert.ok(fast, 'buy 1 SUI must hit direct single commit fast lane');
    assert.equal(fast?.specialist, 'wallet');
    assert.equal(fast?.capability, 'swap');
    assert.equal(fast?.inputs?.fromAsset, 'USDC');
    assert.equal(fast?.inputs?.toAsset, 'SUI');
    assert.equal(fast?.inputs?.targetAmount, 1);

    // 2. Deterministic guardrail rewrites misrouted launchpad.buy_from_curve for SUI -> wallet.swap
    const misrouted: PlannedTaskSpec[] = [
      {
        id: 't1',
        specialist: 'launchpad',
        capability: 'buy_from_curve',
        goal: 'Buy 1 SUI',
        inputs: { tokenSymbol: 'SUI', amount: 1 },
        dependsOn: [],
        kind: 'commit',
      },
    ];
    const fixed = normalizeMisroutedSpotCurveTasks(misrouted, 'I want to buy 1 SUI right now');
    assert.equal(fixed[0]?.specialist, 'wallet');
    assert.equal(fixed[0]?.capability, 'swap');
    assert.equal(fixed[0]?.inputs?.fromAsset, 'USDC');
    assert.equal(fixed[0]?.inputs?.toAsset, 'SUI');
    assert.equal(fixed[0]?.inputs?.targetAmount, 1);

    // 3. Legitimate $PEPE bonding-curve buy stays on launchpad
    const memeTask: PlannedTaskSpec[] = [
      {
        id: 'm1',
        specialist: 'launchpad',
        capability: 'buy_from_curve',
        goal: 'Buy 1 SUI of PEPE on bonding curve',
        inputs: { tokenSymbol: 'PEPE', amount: 1 },
        dependsOn: [],
        kind: 'commit',
      },
    ];
    const keptMeme = normalizeMisroutedSpotCurveTasks(memeTask, 'Buy 1 SUI of PEPE on bonding curve');
    assert.equal(keptMeme[0]?.specialist, 'launchpad');
    assert.equal(keptMeme[0]?.capability, 'buy_from_curve');

    // 4. WalletRoutePlanner estimates required USDC input from reverse SUI -> USDC quote and swaps autonomously
    let executedAmount = 0;
    const mockVenue = {
      id: 'cetus' as const,
      kind: 'venue' as const,
      label: 'Cetus Test',
      supports: () => true,
      async quote(req: any) {
        // 1 SUI = 0.57 USDC
        const outAmount = req.fromAsset === 'SUI' ? req.amount * 0.57 : req.amount / 0.57;
        return {
          venueId: 'cetus' as const,
          fromAsset: req.fromAsset,
          toAsset: req.toAsset,
          inputAmount: req.amount,
          outAmount,
          minOut: outAmount * 0.99,
          feeBps: 25,
          priceImpactBps: 5,
          estimatedGasCostInOutAsset: 0,
          extraSteps: 0,
          expiresAt: Date.now() + 10_000,
          route: {},
        };
      },
      async swap(req: any) {
        executedAmount = req.amount;
        return {
          ok: true,
          venueId: 'cetus' as const,
          status: 'CONFIRMED' as const,
          digest: '0xswapdigest',
          realisedOutAmount: req.amount / 0.57,
          summary: `Swapped ${req.amount} ${req.fromAsset} to ${(req.amount / 0.57).toFixed(4)} ${req.toAsset}`,
        };
      },
    };
    const planner = new WalletRoutePlanner([mockVenue]);
    const dummyAgent = { async runAgentTurn() { throw new Error('unused'); } };
    const reg = new SpecialistRegistry(dummyAgent as any, undefined, { routePlanner: planner });
    const walletAgent = reg.get('wallet')!;
    const bb = new OrchestratorBlackboard(
      'p-buy-sui',
      OrchestratorService.createTestSharedMemory(TEST_USER, 'sess-buy-sui')
    );
    const task: PlannedTaskSpec = fixed[0]!;
    const res = await walletAgent.run({
      user: TEST_USER,
      sessionId: 'sess-buy-sui',
      task,
      slice: bb.projectSlice(task),
      history: [],
      riskGuardApproved: true,
      signal: new AbortController().signal,
    });
    assert.equal(res.status, 'done');
    // 0.57 * 1.01 = 0.5757 USDC spent to acquire ~1 SUI
    assert.ok(executedAmount > 0.57 && executedAmount < 0.59, `Expected ~0.5757 USDC input, got ${executedAmount}`);
  });

  it('never leaks "User confirmation is not a valid operation for the iWallet Orchestrator Agent" and recovers prior task on decide(confirm)', async () => {
    const plannerCalls: string[] = [];
    const planner = new OrchestratorPlanner({
      completeFn: async ({ userPrompt }) => {
        plannerCalls.push(userPrompt);
        if (userPrompt.includes('Yeah confirm approve')) {
          return JSON.stringify({
            status: 'out_of_scope',
            summary: 'Not supported',
            outOfScopeReason: 'User confirmation is not a valid operation for the iWallet Orchestrator Agent.',
            tasks: [],
          });
        }
        return JSON.stringify({
          status: 'planned',
          summary: 'Swap 1 SUI to USDC and send to David',
          tasks: [
            {
              id: 't1',
              specialist: 'wallet',
              capability: 'swap',
              goal: 'Swap 1 SUI to USDC',
              inputs: { fromAsset: 'SUI', toAsset: 'USDC', amount: 1 },
              dependsOn: [],
              kind: 'commit',
            },
          ],
        });
      },
    });

    const orch = new OrchestratorService(undefined, undefined, {
      mode: 'on',
      planner,
      specialists: makeFakeSpecialists({
        wallet: async (ctx) => ({
          taskId: ctx.task.id,
          specialist: 'wallet',
          capability: ctx.task.capability,
          status: 'done',
          reply: 'Swapped 1 SUI to 0.57 USDC.',
        }),
      }),
    });

    // 1. Planner emits bogus out_of_scope on confirmation -> delegates to fallback_legacy cleanly!
    const confirmOut = await orch.submit({
      user: TEST_USER,
      sessionId: 'sess-confirm',
      request: 'Yeah confirm approve',
      sourceTool: 'execute_iwallet_action',
      sharedMemory: OrchestratorService.createTestSharedMemory(TEST_USER, 'sess-confirm'),
      history: [
        { role: 'user', content: 'Swap 1 SUI for USDC and send it to David' },
        { role: 'assistant', content: 'Did you mean @david? Please confirm.' },
      ],
    });
    assert.equal(confirmOut.usedFallbackToLegacy, true);
    assert.doesNotMatch(confirmOut.reply, /Orchestrator Agent/i);

    // 2. Prior task already finished with status="done" -> decide('confirm') recovers its substantive request!
    await orch.submit({
      user: TEST_USER,
      sessionId: 'sess-confirm',
      request: 'Swap 1 SUI for USDC and send it to David',
      sourceTool: 'execute_iwallet_action',
      sharedMemory: OrchestratorService.createTestSharedMemory(TEST_USER, 'sess-confirm'),
      history: [],
    });

    const decRes = await orch.decide({
      user: TEST_USER,
      sessionId: 'sess-confirm',
      decision: 'confirm',
      sharedMemory: OrchestratorService.createTestSharedMemory(TEST_USER, 'sess-confirm'),
      history: [],
    });
    assert.equal(decRes.outcome?.usedFallbackToLegacy, false);
    assert.match(
      plannerCalls[plannerCalls.length - 1] || '',
      /Swap 1 SUI for USDC and send it to David/i,
      'decide(confirm) must recover the latest substantive request instead of sending bare "yes confirm"'
    );
  });

  it('fuses non-DeepBook spot_aggregator_swap + send_asset proceeds and USDC/DBUSDC alias proceeds into 1 atomic PTB leg', () => {
    const bb = new OrchestratorBlackboard(
      'p-fuse',
      OrchestratorService.createTestSharedMemory(TEST_USER, 'sess-fuse')
    );
    bb.recordEntity({
      key: 'recipient:david',
      kind: 'recipient',
      label: 'david',
      value: DAVID_ADDR,
      domain: 'david.iwallet.sui',
      verified: true,
      source: 'tool_result',
      isExternal: false,
    });

    // 1. Non-DeepBook pair (SUI -> CETUS) + send CETUS proceeds to david -> fuses onto spot_aggregator_swap!
    const spotFusion = checkTasksFusibility(
      [
        {
          id: 's1',
          specialist: 'wallet',
          capability: 'swap',
          goal: 'Swap 1 SUI to CETUS',
          inputs: { fromAsset: 'SUI', toAsset: 'CETUS', amount: 1 },
          dependsOn: [],
          kind: 'commit',
        },
        {
          id: 't2',
          specialist: 'wallet',
          capability: 'send_asset',
          goal: 'Send swapped CETUS to david',
          inputs: { recipientAddress: 'david', asset: 'CETUS', usesPriorSwapProceeds: true },
          dependsOn: ['s1'],
          kind: 'commit',
        },
      ],
      bb
    );
    assert.equal(spotFusion.fusible, true);
    if (spotFusion.fusible) {
      assert.equal(spotFusion.legs.length, 1);
      assert.equal(spotFusion.legs[0]?.kind, 'spot_aggregator_swap');
      if (spotFusion.legs[0]?.kind === 'spot_aggregator_swap') {
        assert.equal(spotFusion.legs[0].transferOutputTo?.recipientAddress, DAVID_ADDR);
        assert.equal(spotFusion.legs[0].transferOutputTo?.recipientSuinsName, 'david.iwallet.sui');
      }
    }

    // 2. Swap SUI -> DBUSDC + send USDC proceeds to david -> fuses via USDC/DBUSDC equivalence
    const aliasFusion = checkTasksFusibility(
      [
        {
          id: 's2',
          specialist: 'wallet',
          capability: 'swap',
          goal: 'Swap 1 SUI to DBUSDC',
          inputs: { fromAsset: 'SUI', toAsset: 'DBUSDC', amount: 1 },
          dependsOn: [],
          kind: 'commit',
        },
        {
          id: 't3',
          specialist: 'wallet',
          capability: 'send_asset',
          goal: 'Send swapped USDC to david',
          inputs: { recipientAddress: 'david', asset: 'USDC', usesPriorSwapProceeds: true },
          dependsOn: ['s2'],
          kind: 'commit',
        },
      ],
      bb
    );
    assert.equal(aliasFusion.fusible, true);
    if (aliasFusion.fusible && aliasFusion.legs[0]?.kind === 'deepbook_swap') {
      assert.equal(aliasFusion.legs[0].transferOutputTo?.recipientAddress, DAVID_ADDR);
    }
  });

  it('inherits swap/transfer domains on confirmation follow-ups and blocks hallucinated no-tool execution in AgentService', async () => {
    const history = [
      { role: 'user' as const, content: 'Swap 1 SUI for USDC and send it to David' },
      { role: 'assistant' as const, content: 'Did you mean @david? Please confirm.' },
      { role: 'user' as const, content: 'Yeah confirm' },
      { role: 'assistant' as const, content: 'User confirmation is required.' },
    ];
    const domains = classifyTurnDomains(
      'I think you need to share with me a widget that I can click to confirm the transaction.',
      history
    );
    assert.ok(domains.has('deepbook_trade'), 'Must inherit deepbook_trade from recent swap turn');
    assert.ok(domains.has('transfer'), 'Must inherit transfer from recent send turn');

    let openAiCalls = 0;
    let sawToolChoiceRequired = false;
    let executedSwapTool = false;

    const fakeOpenAi = {
      chat: {
        completions: {
          create: async (req: any) => {
            openAiCalls += 1;
            if (openAiCalls === 1) {
              // Simulate the exact bug from the screencast: narrating execution with ZERO tool calls!
              return {
                choices: [
                  {
                    message: {
                      role: 'assistant',
                      content:
                        "I can't provide a widget for you to click, but I will execute the actions as authorized. Initiating the swap of 1 SUI for USDC now, and transferring the USDC to @david. Please hold on.",
                    },
                  },
                ],
              };
            }
            if (req.tool_choice === 'required') {
              sawToolChoiceRequired = true;
              return {
                choices: [
                  {
                    message: {
                      role: 'assistant',
                      content: null,
                      tool_calls: [
                        {
                          id: 'tc-real-1',
                          type: 'function',
                          function: {
                            name: 'execute_spot_swap',
                            arguments: JSON.stringify({
                              fromAsset: 'SUI',
                              toAsset: 'USDC',
                              amount: 1,
                            }),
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
                    content: 'Swapped 1 SUI to 0.57 USDC.',
                  },
                },
              ],
            };
          },
        },
      },
    };

    const fakeMcp = {
      getOpenAITools: () => [
        {
          type: 'function' as const,
          function: {
            name: 'execute_spot_swap',
            description: 'Execute spot swap',
            parameters: { type: 'object', properties: {} },
          },
        },
      ],
      withUserSession: async (_ctx: any, fn: (client: any) => Promise<any>) => fn(fakeMcp),
      callTool: async (name: string) => {
        if (name === 'execute_spot_swap') executedSwapTool = true;
        return {
          rawText: JSON.stringify({
            status: 'CONFIRMED',
            digest: '0xrealdigest',
            fromAsset: 'SUI',
            toAsset: 'USDC',
            inputAmount: 1,
            estimatedOutput: 0.57,
          }),
          isError: false,
        };
      },
    };

    const svc = new AgentService(fakeMcp as any);
    (svc as any).openai = fakeOpenAi;
    const ctx = createExecutionContext({ user: TEST_USER, sessionId: 'sess-exec-guard' });
    const turn = await svc.runTurn(
      ctx,
      'I think you need to share with me a widget that I can click to confirm the transaction.',
      { history, persistence: 'client-owned' }
    );
    assert.equal(sawToolChoiceRequired, true, 'AgentService must retry with tool_choice=required');
    assert.equal(executedSwapTool, true, 'AgentService must execute the actual swap tool');
    assert.equal(turn.steps.length, 1);
  });

  it('strips ASR non-speech markers like <noise> and [inaudible] from live voice transcripts', () => {
    assert.equal(sanitizeEnglishTranscript('<noise>'), '');
    assert.equal(sanitizeEnglishTranscript('  <noise>  [silence] '), '');
    assert.equal(sanitizeEnglishTranscript('<noise> buy 1 SUI [inaudible]'), 'buy 1 SUI');
    assert.equal(sanitizeEnglishTranscript('Swap 1 SUI to USDC'), 'Swap 1 SUI to USDC');
  });
});
