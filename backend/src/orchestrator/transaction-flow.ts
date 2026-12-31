import {
  classifyTurnDomains,
  groundCrossChainIntent,
  parseBrowseNftMarketplaceFastPath,
  parseOpenNftArtStudioFastPath,
  parsePureDeepBookReadFastPath,
  parsePureHistoryFastPath,
  parsePureSuiPriceFastPath,
  selectNearIntentsSubIntentTools,
  selectSchedulerSubIntentCapability,
  selectStellarSubIntentTools,
  type BoundChainRails,
  type GroundedCrossChainIntent,
  type TurnDomain,
} from '../agent/context-engine.js';
import type { SelectedNftArtworkPayload } from '../agent/agent.service.js';
import type { AgentId } from '../mcp/tools/types.js';
import type { PlannedTaskSpec, TaskKind } from './types.js';

export type TaskComplexityTier =
  | 'simple_read'
  | 'direct_single_rail'
  | 'cross_chain_flow'
  | 'multi_vault_flow'
  | 'compound_dag';

export type FlowExecutionStrategy =
  | 'fast_lane_read'
  | 'fast_lane_commit'
  | 'orchestrated_flow'
  | 'planner_dag';

export interface TransactionFlowStage {
  step: number;
  specialist: AgentId;
  capability: string;
  rail: 'sui' | 'stellar' | 'solana' | 'near_intents' | 'multi';
  kind: TaskKind;
  purpose: string;
}

export interface TransactionFlowBlueprint {
  complexity: TaskComplexityTier;
  complexityScore: 1 | 2 | 3 | 4 | 5;
  executionStrategy: FlowExecutionStrategy;
  summary: string;
  boundRails: BoundChainRails;
  groundedCrossChain: GroundedCrossChainIntent | null;
  stages: TransactionFlowStage[];
  /**
   * Ready-to-dispatch DAG tasks when the Orchestrator can determine the exact sub-agent
   * task assignment deterministically without an extra LLM planner call.
   */
  tasks: PlannedTaskSpec[];
}

export interface TransactionFlowSummary {
  complexity: TaskComplexityTier;
  complexityScore: 1 | 2 | 3 | 4 | 5;
  executionStrategy: FlowExecutionStrategy;
  boundRails: BoundChainRails;
  stages: TransactionFlowStage[];
}

const COMPOUND_CONNECTOR_RE =
  /\b(?:and\s+then|then\s+|after\s+that|also\b|remember\b|forget\b|payroll|bulk\s*(?:pay|transfer|send)|split\s+.+\s+(?:between|among|across))\b|(?:\band\b.*\b(?:send|transfer|pay|swap|buy|sell|launch|mint|deposit|withdraw|check|show|remember|forget|plot|chart|predict|forecast)\b)/i;

const MULTI_ACTION_SWAP_AND_SEND_RE =
  /\b(?:swap|convert|exchange)\b.+\b(?:and|then)\b.+\b(?:send|transfer|pay)\b/i;

const MUTATION_VERB_RE =
  /\b(?:send|transfer|pay|tip|wire|withdraw|swap|convert|exchange|bridge|buy|sell|launch|deploy|mint|stake|deposit|recall|pause|cancel|limit\s+order|allowlist|remember|forget)\b/i;

function countActiveBoundRails(rails: BoundChainRails): number {
  return Number(rails.sui) + Number(rails.stellar) + Number(rails.solana);
}

function railForChain(chain?: string): 'sui' | 'stellar' | 'solana' | 'near_intents' {
  const c = String(chain || '').trim().toLowerCase();
  if (c === 'sui') return 'sui';
  if (c === 'stellar') return 'stellar';
  if (c === 'sol' || c === 'solana') return 'solana';
  return 'near_intents';
}

function buildCrossChainTaskInputs(
  grounded: GroundedCrossChainIntent
): Record<string, unknown> {
  return {
    ...(grounded.originAsset ? { originAsset: grounded.originAsset } : {}),
    ...(grounded.originChain ? { originChain: grounded.originChain } : {}),
    ...(grounded.destinationAsset ? { destinationAsset: grounded.destinationAsset } : {}),
    ...(grounded.destinationChain ? { destinationChain: grounded.destinationChain } : {}),
    ...(typeof grounded.amount === 'number' && grounded.amount > 0
      ? { amount: grounded.amount }
      : {}),
    ...(grounded.swapType ? { swapType: grounded.swapType } : {}),
    ...(grounded.recipient ? { recipient: grounded.recipient } : {}),
    ...(grounded.confidence === 'exact' ? { _groundedCrossChain: grounded } : {}),
  };
}

/**
 * Deterministic Orchestrator Task-Complexity & Transaction-Flow Analyzer (<0.2ms, zero LLM cost).
 *
 * Evaluates user intent + multi-chain rail topology (`boundRails`) BEFORE planning or sub-agent
 * dispatch so the Orchestrator controls:
 * 1. Task complexity classification (score 1..5: simple_read -> direct_single_rail ->
 *    cross_chain_flow -> multi_vault_flow -> compound_dag).
 * 2. Transaction flow staging (origin vault inspection -> bridge/complement -> destination delivery).
 * 3. Execution strategy (0ms fast-lane vs deterministic orchestrated flow vs LLM Planner DAG).
 * 4. Compact structured context projection onto Blackboard -> Specialist sub-agent `<scope>`
 *    (replacing prompt bloat with factual structured state).
 */
export function assessTransactionFlowAndComplexity(params: {
  request: string;
  history?: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>;
  boundRails?: BoundChainRails | null;
  sourceTool?: string;
  pendingConfirmation?: unknown;
  selectedNftArtwork?: SelectedNftArtworkPayload | null;
}): TransactionFlowBlueprint {
  const clean = String(params.request || '').trim();
  const boundRails: BoundChainRails = params.boundRails ?? {
    sui: true,
    stellar: false,
    solana: false,
  };
  const domains: Set<TurnDomain> = classifyTurnDomains(clean, params.history);
  const groundedCrossChain = groundCrossChainIntent(clean, { boundRails });
  const isCompoundUtterance =
    !(domains.size === 1 && domains.has('scheduled_payments')) &&
    (COMPOUND_CONNECTOR_RE.test(clean) ||
      MULTI_ACTION_SWAP_AND_SEND_RE.test(clean) ||
      domains.has('bulk_transfer'));
  const activeRailsCount = countActiveBoundRails(boundRails);

  // ---------------------------------------------------------------------------
  // 1. Compound multi-action or multi-domain DAG (Complexity 5)
  // ---------------------------------------------------------------------------
  const isMultiDomainCompound =
    domains.size >= 2 &&
    !(domains.size === 2 && domains.has('chart_viz')) &&
    !(domains.size === 2 && domains.has('wallet_balance') && domains.has('transfer') && !isCompoundUtterance);

  if (isCompoundUtterance || isMultiDomainCompound) {
    const stages: TransactionFlowStage[] = [];
    let step = 1;
    if (domains.has('memory_persona')) {
      stages.push({
        step: step++,
        specialist: 'memory',
        capability: 'remember_fact',
        rail: 'multi',
        kind: 'prepare',
        purpose: 'Persist user fact or contact alias',
      });
    }
    if (domains.has('bulk_transfer')) {
      stages.push({
        step: step++,
        specialist: 'payroll',
        capability: 'execute_bulk_transfer',
        rail: 'sui',
        kind: 'commit',
        purpose: 'Validate recipients and execute atomic multi-recipient batch PTB',
      });
    } else if (groundedCrossChain) {
      stages.push({
        step: step++,
        specialist: 'wallet',
        capability:
          groundedCrossChain.action === 'quote_swap'
            ? 'near_intents_quote_swap'
            : 'near_intents_prepare_swap',
        rail: 'near_intents',
        kind: groundedCrossChain.action === 'quote_swap' ? 'read' : 'commit',
        purpose: `Bridge ${groundedCrossChain.originAsset || 'origin'} (${groundedCrossChain.originChain || 'source'}) -> ${groundedCrossChain.destinationAsset || 'destination'} (${groundedCrossChain.destinationChain || 'target'})${groundedCrossChain.recipient ? ` for ${groundedCrossChain.recipient}` : ''}`,
      });
    } else if (MULTI_ACTION_SWAP_AND_SEND_RE.test(clean)) {
      stages.push(
        {
          step: step++,
          specialist: 'wallet',
          capability: 'swap',
          rail: 'sui',
          kind: 'commit',
          purpose: 'Acquire destination asset on best Sui DEX route (fusable into 1 PTB)',
        },
        {
          step: step++,
          specialist: 'wallet',
          capability: 'send_asset',
          rail: 'sui',
          kind: 'commit',
          purpose: 'Deliver swapped proceeds to recipient in same atomic PTB',
        }
      );
    }

    return {
      complexity: 'compound_dag',
      complexityScore: 5,
      executionStrategy: 'planner_dag',
      summary: `Compound multi-step workflow (${stages.length || domains.size} stages across ${[...domains].join(', ') || 'multi-domain'})`,
      boundRails,
      groundedCrossChain,
      stages,
      tasks: [],
    };
  }

  // ---------------------------------------------------------------------------
  // 2. Cross-chain NEAR Intents flow (Complexity 3 or 4)
  //    Covers:
  //    - Exact equivalent sends ("send SUI equivalent to 1 XLM to @test")
  //    - Source-funded cross-chain sends ("send 0.5 SUI from my XLM to @test")
  //    - Messy voice ASR equivalent sends ("send whatever is equivalent to 1 XLM to test")
  //    - Cross-chain swaps, bridges, quotes, status, and Stellar SDEX swaps
  // ---------------------------------------------------------------------------
  if (domains.size === 1 && domains.has('near_intents')) {
    const capability = selectNearIntentsSubIntentTools(clean, params.history)[0] || 'near_intents_prepare_swap';
    const isCommit = capability === 'near_intents_prepare_swap';

    if (!isCommit) {
      return {
        complexity: 'simple_read',
        complexityScore: 1,
        executionStrategy: 'fast_lane_read',
        summary: `Read-only cross-chain query (${capability})`,
        boundRails,
        groundedCrossChain,
        stages: [
          {
            step: 1,
            specialist: 'wallet',
            capability,
            rail: 'near_intents',
            kind: 'read',
            purpose: 'Fetch live cross-chain NEAR Intents quote, token list, or settlement status',
          },
        ],
        tasks: [],
      };
    }

    const originChain = groundedCrossChain?.originChain || 'origin';
    const destChain = groundedCrossChain?.destinationChain || 'destination';
    const isRecipientDelivery = Boolean(groundedCrossChain?.recipient);
    const stages: TransactionFlowStage[] = [
      {
        step: 1,
        specialist: originChain === 'stellar' ? 'stellar' : 'wallet',
        capability: originChain === 'stellar' ? 'stellar_get_zk_vault' : 'check_balance',
        rail: railForChain(originChain),
        kind: 'read',
        purpose: `Verify spendable ${groundedCrossChain?.originAsset || 'origin'} liquidity on ${originChain} (destination vault may hold 0)`,
      },
      {
        step: 2,
        specialist: 'wallet',
        capability: 'near_intents_prepare_swap',
        rail: 'near_intents',
        kind: 'commit',
        purpose: isRecipientDelivery
          ? `Bridge ${groundedCrossChain?.amount ?? ''} ${groundedCrossChain?.originAsset || ''} (${originChain}) -> ${groundedCrossChain?.destinationAsset || ''} (${destChain}) via NEAR Intents and deliver to ${groundedCrossChain?.recipient}`
          : `Execute cross-chain swap ${groundedCrossChain?.originAsset || ''} (${originChain}) -> ${groundedCrossChain?.destinationAsset || ''} (${destChain})`,
      },
    ];

    const isExact = groundedCrossChain?.confidence === 'exact';
    const taskSpec: PlannedTaskSpec = {
      id: 'flow_near_intents_1',
      specialist: 'wallet',
      capability: 'near_intents_prepare_swap',
      goal: clean,
      inputs: groundedCrossChain ? buildCrossChainTaskInputs(groundedCrossChain) : {},
      dependsOn: [],
      kind: 'commit',
    };

    return {
      complexity: isRecipientDelivery ? 'cross_chain_flow' : 'cross_chain_flow',
      complexityScore: isRecipientDelivery ? 4 : 3,
      executionStrategy: isExact ? 'fast_lane_commit' : 'orchestrated_flow',
      summary: isRecipientDelivery
        ? `Cross-chain ${originChain} -> ${destChain} delivery via NEAR Intents (${groundedCrossChain?.swapType || 'EXACT_INPUT'})`
        : `Cross-chain ${originChain} -> ${destChain} swap via NEAR Intents`,
      boundRails,
      groundedCrossChain,
      stages,
      tasks: [taskSpec],
    };
  }

  // ---------------------------------------------------------------------------
  // 3. Single-rail transfers with potential multi-vault shortfall complement
  //    (Stellar XLM send, Solana SOL/USDC send, or Sui SUI/USDC send)
  // ---------------------------------------------------------------------------
  if (domains.size === 1 && domains.has('stellar_rail')) {
    const cap = selectStellarSubIntentTools(clean)[0] || 'stellar_get_zk_vault';
    if (cap === 'stellar_prepare_zk_transfer') {
      const multiVaultEligible = boundRails.sui;
      return {
        complexity: multiVaultEligible ? 'multi_vault_flow' : 'direct_single_rail',
        complexityScore: multiVaultEligible ? 3 : 2,
        executionStrategy: 'fast_lane_commit',
        summary: multiVaultEligible
          ? 'Stellar transfer with automatic Sui -> Stellar NEAR Intents shortfall complement'
          : 'Direct 0-gas Stellar ZK Vault transfer',
        boundRails,
        groundedCrossChain: null,
        stages: [
          {
            step: 1,
            specialist: 'stellar',
            capability: 'stellar_prepare_zk_transfer',
            rail: 'stellar',
            kind: 'commit',
            purpose: multiVaultEligible
              ? 'Check Stellar AI Vault first; send 0-gas ZK directly if funded or complement shortfall from Sui via NEAR Intents'
              : 'Send directly from Stellar AI Vault via 0-gas Groth16 ZK proof',
          },
        ],
        tasks: [
          {
            id: 'flow_stellar_1',
            specialist: 'stellar',
            capability: 'stellar_prepare_zk_transfer',
            goal: clean,
            inputs: {},
            dependsOn: [],
            kind: 'commit',
          },
        ],
      };
    }
    return {
      complexity: 'simple_read',
      complexityScore: 1,
      executionStrategy: 'fast_lane_read',
      summary: `Read-only Stellar query (${cap})`,
      boundRails,
      groundedCrossChain: null,
      stages: [
        {
          step: 1,
          specialist: 'stellar',
          capability: cap,
          rail: 'stellar',
          kind: 'read',
          purpose: 'Read Stellar ZK vault, history, or market data',
        },
      ],
      tasks: [],
    };
  }

  // ---------------------------------------------------------------------------
  // 3A. Dedicated ₦ Naira Onramp (`onramp`) & Offramp (`offramp`) flows
  //     Prevent fiat-to-crypto NUBAN deposits from ever falling through to Sui transfer flows.
  // ---------------------------------------------------------------------------
  if (domains.size === 1 && domains.has('naira_onramp')) {
    const isStatus =
      /\b(?:status|sta\s*tus|check|track|pending|did\s+(?:it|my)|history|orders?|update(?:\s+(?:in|of|on))?\s+(?:the\s+|my\s+)?(?:transaction|deposit|order|on[- ]?ramp)|what(?:'s|\s+is|\s+was)\s+the\s+update)\b/i.test(
        clean
      );
    const isQuoteOnly =
      /\b(?:rate|quote|how\s+much|price|estimate)\b/i.test(clean) &&
      !/\b(?:deposit|fund|top\s*up|buy|create|generate|open|start|on[- ]?ramp|pay|send)\b/i.test(clean);
    const capability = isStatus
      ? 'naira_onramp_status'
      : isQuoteOnly
        ? 'naira_onramp_quote'
        : 'naira_onramp_create';
    return {
      complexity: 'simple_read',
      complexityScore: 1,
      executionStrategy: 'fast_lane_read',
      summary: `Naira Onramp Agent (${capability})`,
      boundRails,
      groundedCrossChain: null,
      stages: [
        {
          step: 1,
          specialist: 'onramp',
          capability,
          rail: 'multi',
          kind: 'read',
          purpose:
            capability === 'naira_onramp_create'
              ? 'Generate one-time Nigerian NUBAN virtual bank account via Linq delivering into Sui or Stellar vault'
              : capability === 'naira_onramp_quote'
                ? 'Quote live Linq NGN/USD and NGN/XLM onramp exchange rate and progressive fee'
                : 'Check live Linq Naira onramp settlement status',
        },
      ],
      tasks: [],
    };
  }

  // ---------------------------------------------------------------------------
  // 3B. Dedicated Scheduled Payments Agent (`scheduler`) flow
  //     Handles one-time future payments, recurring bills/allowances/payroll,
  //     incoming-funds debts/promises, to-get reserves, and schedule management
  //     with 0 ms planner latency so it NEVER misroutes to immediate `send_asset`.
  // ---------------------------------------------------------------------------
  if (domains.size === 1 && domains.has('scheduled_payments')) {
    const capability = selectSchedulerSubIntentCapability(clean);
    const isRead = capability === 'list_scheduled_obligations';
    const taskSpec: PlannedTaskSpec = {
      id: 'flow_scheduler_1',
      specialist: 'scheduler',
      capability,
      goal: clean,
      inputs: {},
      dependsOn: [],
      kind: isRead ? 'read' : 'prepare',
    };
    return {
      complexity: isRead ? 'simple_read' : 'direct_single_rail',
      complexityScore: isRead ? 1 : 2,
      executionStrategy: isRead ? 'fast_lane_read' : 'orchestrated_flow',
      summary: isRead
        ? 'Read scheduled payments, bills, promises & drafted reserves'
        : `Scheduled Payments Agent (${capability})`,
      boundRails,
      groundedCrossChain: null,
      stages: [
        {
          step: 1,
          specialist: 'scheduler',
          capability,
          rail: 'sui',
          kind: isRead ? 'read' : 'prepare',
          purpose: isRead
            ? 'List active scheduled payments, recurring bills, promises, and drafted reserves'
            : capability === 'manage_scheduled_obligation'
              ? 'Update, pause, resume, draft, settle, or cancel an existing scheduled payment'
              : 'Create and persist a scheduled payment, recurring bill, allowance, payroll, or incoming-funds promise',
        },
      ],
      tasks: [taskSpec],
    };
  }

  // ---------------------------------------------------------------------------
  // 4. Pure single-domain reads (Complexity 1)
  // ---------------------------------------------------------------------------
  if (
    params.sourceTool === 'delegate_market_research' ||
    parseBrowseNftMarketplaceFastPath(clean) ||
    parseOpenNftArtStudioFastPath(clean, params.selectedNftArtwork) ||
    parsePureSuiPriceFastPath(clean) ||
    parsePureHistoryFastPath(clean) ||
    parsePureDeepBookReadFastPath(clean) ||
    (domains.size === 1 && !MUTATION_VERB_RE.test(clean))
  ) {
    return {
      complexity: 'simple_read',
      complexityScore: 1,
      executionStrategy: 'fast_lane_read',
      summary: `Single read-only task (${[...domains][0] || 'query'})`,
      boundRails,
      groundedCrossChain: null,
      stages: [],
      tasks: [],
    };
  }

  // ---------------------------------------------------------------------------
  // 5. Sui transfer / swap (Complexity 2 or 3 when multi-vault complement available)
  // ---------------------------------------------------------------------------
  if (domains.has('transfer') && !params.pendingConfirmation) {
    const multiVaultEligible = activeRailsCount >= 2;
    return {
      complexity: multiVaultEligible ? 'multi_vault_flow' : 'direct_single_rail',
      complexityScore: multiVaultEligible ? 3 : 2,
      executionStrategy: 'planner_dag',
      summary: multiVaultEligible
        ? 'Sui transfer with automatic cross-vault asset check & Stellar/Solana fallback via NEAR Intents'
        : 'Direct Sui vault transfer',
      boundRails,
      groundedCrossChain: null,
      stages: [
        {
          step: 1,
          specialist: 'wallet',
          capability: 'send_asset',
          rail: multiVaultEligible ? 'multi' : 'sui',
          kind: 'commit',
          purpose: multiVaultEligible
            ? 'Check Sui vault first; if insufficient, check bound Stellar/Solana AI vaults or complement shortfall via NEAR Intents'
            : 'Execute Sui transfer within policy caps',
        },
      ],
      tasks: [],
    };
  }

  return {
    complexity: domains.size <= 1 ? 'direct_single_rail' : 'compound_dag',
    complexityScore: domains.size <= 1 ? 2 : 4,
    executionStrategy: 'planner_dag',
    summary: `Orchestrator planned flow (${[...domains].join(', ') || 'general'})`,
    boundRails,
    groundedCrossChain,
    stages: [],
    tasks: [],
  };
}

/**
 * Formats a compact, zero-bloat JSON context slice for the LLM Orchestrator Planner's
 * user prompt (keeping the Planner's system prompt 100% static for KV prompt caching).
 */
export function formatFlowContextForPlanner(flow?: TransactionFlowBlueprint | null): string {
  if (!flow) return '';
  const payload: Record<string, unknown> = {
    complexity: flow.complexity,
    score: flow.complexityScore,
    boundRails: flow.boundRails,
  };
  if (flow.groundedCrossChain) {
    const g = flow.groundedCrossChain;
    payload.crossChainIntent = {
      action: g.action,
      ...(g.originAsset ? { originAsset: g.originAsset } : {}),
      ...(g.originChain ? { originChain: g.originChain } : {}),
      ...(g.destinationAsset ? { destinationAsset: g.destinationAsset } : {}),
      ...(g.destinationChain ? { destinationChain: g.destinationChain } : {}),
      ...(g.amount !== undefined ? { amount: g.amount } : {}),
      ...(g.swapType ? { swapType: g.swapType } : {}),
      ...(g.recipient ? { recipient: g.recipient } : {}),
    };
  }
  if (flow.stages.length > 0) {
    payload.suggestedStages = flow.stages.map((s) => ({
      step: s.step,
      specialist: s.specialist,
      capability: s.capability,
      rail: s.rail,
      kind: s.kind,
    }));
  }
  return `Flow context: ${JSON.stringify(payload)}`;
}

export function summarizeTransactionFlow(
  flow: TransactionFlowBlueprint
): TransactionFlowSummary {
  return {
    complexity: flow.complexity,
    complexityScore: flow.complexityScore,
    executionStrategy: flow.executionStrategy,
    boundRails: flow.boundRails,
    stages: flow.stages,
  };
}
