import {
  allCapabilityCards,
  capabilityCard,
  type AgentCapabilityCard,
} from '../agents/taxonomy.js';
import { REGISTERED_AGENT_IDS, type AgentId } from '../mcp/tools/types.js';
import type { OrchestratorPlan, PlannedTaskSpec } from './types.js';

export const MAX_TASKS_PER_RUN = 6;
export const MAX_REPLAN_ITERATIONS = 3;

const VALID_AGENT_SET = new Set<string>(REGISTERED_AGENT_IDS);

const FUND_MOVING_CAPABILITIES = new Set<string>([
  'send_asset',
  'passkey_direct_send',
  'atomic_ptb',
  'swap',
  'spot_swap',
  'cetus_swap',
  'aftermath_swap',
  'sevenk_swap',
  'bluefin_swap',
  'place_limit_order',
  'deepbook_swap',
  'deepbook_limit_order',
  'open_perp_position',
  'manage_margin',
  'provide_liquidity',
  'enter_yield_vault',
  'stake_lst',
  'buy_outcome_shares',
  'place_polymarket_bet',
  'launch_token',
  'buy_from_curve',
  'sell_to_curve',
  'purchase_kiosk_nft',
  'stellar_prepare_zk_transfer',
  'near_intents_prepare_swap',
  'naira_offramp_create',
  'vtu_buy_airtime',
  'vtu_buy_data',
  'vtu_pay_utility_bill',
]);

export interface PlanValidationResult {
  valid: boolean;
  errors: string[];
}

/**
 * Generates a stable, compact capability-card catalog for the LLM Orchestrator Planner's
 * system prompt (kept deterministic so upstream prompt caching hits on every request).
 */
export function renderCapabilityCardsForPrompt(
  cards: readonly AgentCapabilityCard[] = allCapabilityCards()
): string {
  return cards
    .map((card) => {
      const caps = card.capabilities.join(', ');
      const compound = card.compoundCapabilities?.length
        ? ` | compound: ${card.compoundCapabilities.join(', ')}`
        : '';
      return `- ${card.id} (${card.kind}, moves_funds=${card.movesFunds}): ${card.specialization} | capabilities: [${caps}]${compound}`;
    })
    .join('\n');
}

/**
 * Layer 1 Specialization Enforcement (Assignment Validation).
 * Deterministically rejects any orchestrator plan that:
 * - names an unknown specialist
 * - assigns a capability not listed on that specialist's capability card
 * - exceeds MAX_TASKS_PER_RUN
 * - contains unknown or cyclic `dependsOn` references
 * - assigns a fund-moving capability with a non-'commit' kind (or to a non-fund-moving agent)
 */
export function validatePlanAgainstCards(plan: OrchestratorPlan): PlanValidationResult {
  const errors: string[] = [];

  if (!plan || typeof plan !== 'object') {
    return { valid: false, errors: ['Plan must be an object.'] };
  }

  if (plan.status === 'out_of_scope' || plan.status === 'clarify') {
    if (Array.isArray(plan.tasks) && plan.tasks.length > 0) {
      errors.push(`Plan with status "${plan.status}" must have an empty tasks array.`);
    }
    return { valid: errors.length === 0, errors };
  }

  if (plan.status !== 'planned') {
    errors.push(`Unknown plan status "${String((plan as any).status)}".`);
    return { valid: false, errors };
  }

  if (!Array.isArray(plan.tasks) || plan.tasks.length === 0) {
    errors.push('Planned status must include at least 1 task.');
    return { valid: false, errors };
  }

  if (plan.tasks.length > MAX_TASKS_PER_RUN) {
    errors.push(`Plan has ${plan.tasks.length} tasks, exceeding cap of ${MAX_TASKS_PER_RUN}.`);
  }

  const seenIds = new Set<string>();
  for (const task of plan.tasks) {
    validateSingleTask(task, seenIds, errors);
  }

  // Check dependency references exist
  for (const task of plan.tasks) {
    for (const dep of task.dependsOn || []) {
      if (!seenIds.has(dep)) {
        errors.push(`Task "${task.id}" depends on unknown task "${dep}".`);
      }
      if (dep === task.id) {
        errors.push(`Task "${task.id}" cannot depend on itself.`);
      }
    }
  }

  // Cycle detection via Kahn's algorithm
  if (errors.length === 0 && hasDependencyCycle(plan.tasks)) {
    errors.push('Task DAG contains a dependency cycle.');
  }

  return { valid: errors.length === 0, errors };
}

function validateSingleTask(
  task: PlannedTaskSpec,
  seenIds: Set<string>,
  errors: string[]
): void {
  if (!task || typeof task !== 'object') {
    errors.push('Task entry is not an object.');
    return;
  }
  const id = String(task.id || '').trim();
  if (!id) {
    errors.push('Task is missing an id.');
  } else if (seenIds.has(id)) {
    errors.push(`Duplicate task id "${id}".`);
  } else {
    seenIds.add(id);
  }

  if (!VALID_AGENT_SET.has(task.specialist)) {
    errors.push(`Task "${id}" references unknown specialist "${String(task.specialist)}".`);
    return;
  }

  const card = capabilityCard(task.specialist as AgentId);
  if (!card.capabilities.includes(task.capability)) {
    errors.push(
      `Task "${id}" assigns capability "${task.capability}" to "${task.specialist}", whose allowed capabilities are [${card.capabilities.join(', ')}].`
    );
  }

  if (!['read', 'prepare', 'commit'].includes(task.kind)) {
    errors.push(`Task "${id}" has invalid kind "${String(task.kind)}".`);
  }

  if (FUND_MOVING_CAPABILITIES.has(task.capability)) {
    if (!card.movesFunds) {
      errors.push(
        `Task "${id}" assigns fund-moving capability "${task.capability}" to non-fund-moving agent "${task.specialist}".`
      );
    }
    if (task.kind !== 'commit') {
      errors.push(
        `Task "${id}" uses fund-moving capability "${task.capability}" and must have kind "commit", got "${task.kind}".`
      );
    }
  }
}

function hasDependencyCycle(tasks: readonly PlannedTaskSpec[]): boolean {
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const t of tasks) {
    inDegree.set(t.id, (t.dependsOn || []).length);
    for (const dep of t.dependsOn || []) {
      const list = adj.get(dep) || [];
      list.push(t.id);
      adj.set(dep, list);
    }
  }
  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }
  let visited = 0;
  while (queue.length > 0) {
    const cur = queue.shift()!;
    visited += 1;
    for (const next of adj.get(cur) || []) {
      const nextDeg = (inDegree.get(next) || 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }
  return visited !== tasks.length;
}
