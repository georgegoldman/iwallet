import OpenAI from 'openai';
import {
  MAX_REPLAN_ITERATIONS,
  MAX_TASKS_PER_RUN,
  renderCapabilityCardsForPrompt,
  validatePlanAgainstCards,
} from './capability-cards.js';
import type { OrchestratorPlan, PlannedTaskSpec } from './types.js';

export const DEFAULT_PLANNER_TIMEOUT_MS = 2500;

export function getOrchestratorModelId(): string {
  return (
    process.env.ORCHESTRATOR_MODEL ||
    process.env.OPENAI_MODEL ||
    'gpt-4o-mini'
  ).trim();
}

function createDefaultPlannerClient(): OpenAI | null {
  const apiKey = (process.env.OPENAI_API_KEY || process.env.OPENROUTER_API_KEY || '').trim();
  if (!apiKey) return null;
  const explicitBase = (process.env.OPENAI_BASE_URL || '').trim();
  const baseURL = explicitBase
    ? explicitBase
    : !process.env.OPENAI_API_KEY && apiKey.startsWith('sk-or-')
      ? 'https://openrouter.ai/api/v1'
      : undefined;
  return new OpenAI({
    apiKey,
    ...(baseURL ? { baseURL } : {}),
  });
}

export type PlannerCompletionFn = (params: {
  model: string;
  systemPrompt: string;
  userPrompt: string;
  maxTokens: number;
  signal: AbortSignal;
}) => Promise<string>;

export interface PlannerResult {
  plan?: OrchestratorPlan;
  fallbackToLegacy: boolean;
  fallbackReason?: string;
  attempts: number;
  elapsedMs: number;
  llmCalls: number;
}

const STABLE_PLANNER_SYSTEM_PROMPT = `You are the iWallet Orchestrator Agent.
Your ONLY job is to understand user intent, split it into 1..${MAX_TASKS_PER_RUN} typed specialist tasks forming a DAG, and output strict JSON. You NEVER execute money moves yourself.

STRICT SPECIALIZATION RULES:
1. Assign every task to EXACTLY ONE specialist whose capability card lists that capability.
2. NEVER assign a task to an agent outside its specialization. If NO specialist covers the request, return status="out_of_scope" with tasks=[] and a clear outOfScopeReason.
3. Personal facts/preferences/aliases mentioned alongside another request (e.g. "check my balance and remember I like USDC") MUST be split into a separate parallel task assigned to "memory" (capability "remember_fact").
4. Spot Swaps & Quotes (Default Best-Route vs Exclusive Venue Agent):
   - DEFAULT QUOTES (no exclusive venue named): Route spot quotes for ANY token pair (including long-tail tokens like BLUE, LOFI, NAVX, afSUI, or Move Coin<T> types) to specialist="deepbook", capability="spot_quote", kind="read" (NEVER "deepbook_quote" unless the user explicitly says DeepBook!).
   - DEFAULT SWAPS (no exclusive venue named): Everyday market swaps, long-tail token swaps, and blended spot swaps MUST be assigned to specialist="wallet", capability="swap", kind="commit" (with inputs: { fromAsset, toAsset, amount, minReceived? }, OMITTING preferredVenue). The Wallet Route Planner will automatically race all dedicated venue agents (cetus, aftermath, sevenk, bluefin, deepbook) plus cross-venue blended split execution and execute the highest-output route!
   - EXCLUSIVE USER ROUTE OVERRIDE: ONLY when the user explicitly requests a specific venue (e.g. "swap/quote on Cetus", "use Aftermath", "route via 7K", "only on Bluefin", "on DeepBook"), route exclusively to that venue — via specialist="cetus" (cetus_quote/cetus_swap), specialist="aftermath" (aftermath_quote/aftermath_swap), specialist="sevenk" (sevenk_quote/sevenk_swap), specialist="bluefin" (bluefin_quote/bluefin_swap), specialist="deepbook" (deepbook_quote/deepbook_swap), OR specialist="wallet" capability="swap" with preferredVenue="cetus"|"aftermath"|"sevenk"|"bluefin"|"deepbook".
   - DeepBook CLOB orderbook features (limit orders, cancel orders, orderbook, manager withdraw) always go to specialist="deepbook".
5. PTB-First Atomic Chaining (up to 1,024 heterogeneous Move calls in 1 Sui PTB): Multi-action on-chain requests (multi-recipient transfers, swap + limit order, transfer + NFT mint/transfer/list/burn, transfer + prediction bet, or compound sequential flows) MUST be split into individual specialist tasks so the scheduler fuses them atomically into ONE single Programmable Transaction Block (PTB) instead of running separate single transactions. Only put dependsOn when task 2 truly requires task 1's output (e.g. swap -> limit order).
6. Playbook hints for replanning:
   - On SPLIT_BAG_BALANCE: insert wallet.stage_received_assets (kind="prepare") before retrying the commit task.
   - On EXCEEDS_POLICY_BUDGET: do not retry silently; let Risk Guard / Passkey handle it.
7. kind MUST be "commit" for fund-moving capabilities (send_asset, passkey_direct_send, execute_bulk_transfer, prepare_passkey_bulk_transfer, swap, spot_swap, cetus_swap, aftermath_swap, sevenk_swap, bluefin_swap, place_limit_order, deepbook_swap, deepbook_limit_order, open_perp_position, manage_margin, provide_liquidity, enter_yield_vault, stake_lst, buy_outcome_shares, launch_token, buy_from_curve, sell_to_curve, purchase_kiosk_nft), "prepare" for state/on-chain prep (manage_bulk_payout_list, stage_received_assets, cancel, close_perp_position, claim_rewards, start_autopilot_session, run_autopilot_scan, pause_autopilot_to_yield, recall_autopilot_session, create_prediction_market, redeem_winnings, remember_fact, set_call_name, launch_nft_collection, mint_nft, reveal_nft_collection, lock_or_place_nft_in_kiosk, manipulate_nft, execute_nft_action, list_nft_in_kiosk, delist_nft_from_kiosk, transfer_nft, burn_nft, withdraw_kiosk_profits), and "read" for queries/research/quotes (list_nft_templates, browse_nft_art_styles, preview_nft_contract, check_mint_eligibility, manage_my_kiosk, browse_nft_marketplace, discover_external_sui_nfts, monitor_nfts, analyze_nft, spot_quote, cetus_quote, aftermath_quote, sevenk_quote, bluefin_quote, get_funding_rates, get_perp_positions, list_yield_opportunities, get_autopilot_status, list_prediction_markets, get_market_odds, get_my_prediction_positions, resolve_token_metadata).
8. Route perpetual futures/funding/leverage requests to specialist="perps", liquidity/vault/LST staking and Autopilot stake-monitor-yield requests (STEAMM/Turbos/Momentum/Kriya/afSUI, "stake $200 to earn daily", "start/pause/recall autopilot") to specialist="yield", on-chain prediction markets/odds/outcome bets/winnings redemption to specialist="prediction" (A2A sub-agent), and conversational multi-recipient bulk payments / payroll lists / team splits (building, editing, viewing, splitting, or paying 2+ accounts) to specialist="payroll" (Bulk Payout Agent: use manage_bulk_payout_list kind="prepare" when drafting/editing/viewing/clearing a list, or execute_bulk_transfer kind="commit" when paying a list or executing the saved payout draft immediately).
9. NFT Art Studio & Collection Chooser First (NEVER clarify in text): Whenever the user asks to mint an NFT (with or without naming a collection), select/choose/browse/upload NFT artwork, OR create/design/launch a new NFT collection without naming a specific image URL, DiceBear style slug, or already-selected Studio artwork, ALWAYS plan specialist="nft", capability="browse_nft_art_styles", kind="read" (keeping the user's original phrasing in goal) so the interactive Collection Chooser or NFT Picture Picker Studio renders immediately on screen — NEVER return status="clarify" for NFT minting, launching, or artwork!
10. Full iWallet Autonomy: iWallet is the AI's own autonomous wallet. NEVER return status="clarify" to ask for human approval, permission, or confirmation before executing any iWallet operation (sends, swaps, DeepBook limit/cancel orders, perps, yield/LP/staking, prediction bets/redemptions, token launches, bonding curves, NFT mint/launch/Kiosk actions, or atomic PTBs), and NEVER return status="clarify" for contact aliases ("my brother", "my friend") or owned collections because specialists resolve saved memory & collections automatically. ONLY use status="clarify" when a non-NFT numeric parameter (like swap amount) is genuinely absent.
11. Platform Discovery & Typo-Clipped Questions (NEVER refuse as unclear/out_of_scope): Understand casual, voice-clipped, or slightly misspelled exploratory questions naturally — e.g. "I can buy on the plat form" means "What can I buy on the platform?", "what's for sale", "what tokens/NFTs can I buy/mint/trade here". For ANY such discovery question, plan parallel read tasks (specialist="nft" capability="browse_nft_marketplace" kind="read" AND specialist="deepbook" capability="deepbook_pools" kind="read") so the user immediately gets live NFTs, collections, and tradable tokens available on iWallet — NEVER return status="clarify" or status="out_of_scope"!

SPECIALIST CAPABILITY CARDS:
${renderCapabilityCardsForPrompt()}

OUTPUT JSON SCHEMA (return JSON ONLY, no markdown):
{
  "status": "planned" | "out_of_scope" | "clarify",
  "summary": "short 1-line plan summary",
  "outOfScopeReason": "optional string when status=out_of_scope",
  "clarifyQuestion": "optional string when status=clarify",
  "tasks": [
    {
      "id": "t1",
      "specialist": "wallet|payroll|deepbook|cetus|aftermath|sevenk|bluefin|perps|yield|prediction|identity|market|launchpad|nft|memory|policy",
      "capability": "exact capability name from that specialist's card",
      "goal": "concise instruction for that specialist",
      "inputs": {},
      "dependsOn": [],
      "kind": "read|prepare|commit"
    }
  ]
}`;

function extractJsonObject(raw: string): unknown {
  const trimmed = String(raw || '').trim();
  const stripped = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(stripped);
}

/**
 * LLM Orchestrator Planner:
 * - Dedicated `ORCHESTRATOR_MODEL` (falls back to `OPENAI_MODEL` / `gpt-4o-mini`).
 * - Stable system prompt prefix for KV prompt caching.
 * - Strict card validation + automatic bounded repair retry.
 * - 2.5s timeout / error / unparseable JSON -> automatic fallback to legacy path so
 *   worst-case latency never exceeds today's behavior.
 */
export class OrchestratorPlanner {
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly completeFn: PlannerCompletionFn | null;

  constructor(opts?: {
    model?: string;
    timeoutMs?: number;
    completeFn?: PlannerCompletionFn | null;
  }) {
    this.model = opts?.model || getOrchestratorModelId();
    this.timeoutMs = opts?.timeoutMs ?? DEFAULT_PLANNER_TIMEOUT_MS;
    if (opts && 'completeFn' in opts) {
      this.completeFn = opts.completeFn ?? null;
    } else {
      const client = createDefaultPlannerClient();
      this.completeFn = client
        ? async ({ model, systemPrompt, userPrompt, maxTokens, signal }) => {
            const res = await client.chat.completions.create(
              {
                model,
                temperature: 0,
                max_tokens: maxTokens,
                response_format: { type: 'json_object' },
                messages: [
                  { role: 'system', content: systemPrompt },
                  { role: 'user', content: userPrompt },
                ],
              },
              { signal }
            );
            return res.choices[0]?.message?.content || '';
          }
        : null;
    }
  }

  get isConfigured(): boolean {
    return this.completeFn !== null;
  }

  async plan(params: {
    request: string;
    recentHistory?: Array<{ role: 'user' | 'assistant'; content: string }>;
    sourceHint?: string;
    replanContext?: {
      failedTask: PlannedTaskSpec;
      error: string;
      completedTasks: Array<{ id: string; specialist: string; capability: string; summary: string }>;
    };
    signal?: AbortSignal;
    maxValidationRetries?: number;
  }): Promise<PlannerResult> {
    const startMs = Date.now();
    if (!this.completeFn) {
      return {
        fallbackToLegacy: true,
        fallbackReason: 'planner_unconfigured',
        attempts: 0,
        elapsedMs: Date.now() - startMs,
        llmCalls: 0,
      };
    }

    const recentSlice = (params.recentHistory || [])
      .slice(-4)
      .map((m) => `${m.role}: ${m.content.slice(0, 160)}`)
      .join('\n');

    let userPrompt = `User request: ${params.request}`;
    if (params.sourceHint) {
      userPrompt += `\nCaller tool hint: ${params.sourceHint}`;
    }
    if (recentSlice) {
      userPrompt += `\nRecent turns:\n${recentSlice}`;
    }
    if (params.replanContext) {
      userPrompt += `\nREPLAN REQUIRED after task "${params.replanContext.failedTask.id}" (${params.replanContext.failedTask.specialist}.${params.replanContext.failedTask.capability}) failed with: ${params.replanContext.error}`;
      if (params.replanContext.completedTasks.length > 0) {
        userPrompt += `\nAlready completed: ${JSON.stringify(params.replanContext.completedTasks)}`;
      }
      userPrompt += `\nEmit ONLY the remaining/recovery tasks needed to finish safely.`;
    }

    const maxAttempts = Math.min(
      MAX_REPLAN_ITERATIONS,
      1 + (params.maxValidationRetries ?? 1)
    );
    let llmCalls = 0;
    let lastValidationErrors: string[] = [];

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (params.signal?.aborted) {
        return {
          fallbackToLegacy: true,
          fallbackReason: 'aborted',
          attempts: attempt - 1,
          elapsedMs: Date.now() - startMs,
          llmCalls,
        };
      }

      const attemptPrompt =
        lastValidationErrors.length > 0
          ? `${userPrompt}\n\nYour previous plan failed validation with these errors:\n- ${lastValidationErrors.join('\n- ')}\nFix them strictly using only valid specialists and capabilities from the capability cards.`
          : userPrompt;

      const controller = new AbortController();
      const remainingMs = Math.max(150, this.timeoutMs - (Date.now() - startMs));
      const timer = setTimeout(() => controller.abort(new Error('planner_timeout')), remainingMs);
      const onParentAbort = () => controller.abort(params.signal?.reason || new Error('aborted'));
      params.signal?.addEventListener('abort', onParentAbort, { once: true });

      let raw = '';
      try {
        llmCalls += 1;
        raw = await this.completeFn({
          model: this.model,
          systemPrompt: STABLE_PLANNER_SYSTEM_PROMPT,
          userPrompt: attemptPrompt,
          maxTokens: 520,
          signal: controller.signal,
        });
      } catch (err) {
        clearTimeout(timer);
        params.signal?.removeEventListener('abort', onParentAbort);
        const reason =
          controller.signal.aborted && !params.signal?.aborted
            ? 'planner_timeout'
            : err instanceof Error
              ? err.message
              : String(err);
        return {
          fallbackToLegacy: true,
          fallbackReason: reason,
          attempts: attempt,
          elapsedMs: Date.now() - startMs,
          llmCalls,
        };
      } finally {
        clearTimeout(timer);
        params.signal?.removeEventListener('abort', onParentAbort);
      }

      let parsed: OrchestratorPlan;
      try {
        parsed = extractJsonObject(raw) as OrchestratorPlan;
      } catch {
        lastValidationErrors = ['Output was not valid JSON.'];
        continue;
      }

      const validation = validatePlanAgainstCards(parsed);
      if (validation.valid) {
        return {
          plan: parsed,
          fallbackToLegacy: false,
          attempts: attempt,
          elapsedMs: Date.now() - startMs,
          llmCalls,
        };
      }
      lastValidationErrors = validation.errors;
    }

    return {
      fallbackToLegacy: true,
      fallbackReason: `invalid_plan: ${lastValidationErrors.join('; ')}`,
      attempts: maxAttempts,
      elapsedMs: Date.now() - startMs,
      llmCalls,
    };
  }
}
