import OpenAI from 'openai';
import {
  MAX_REPLAN_ITERATIONS,
  MAX_TASKS_PER_RUN,
  renderCapabilityCardsForPrompt,
  validatePlanAgainstCards,
} from './capability-cards.js';
import {
  formatFlowContextForPlanner,
  type TransactionFlowBlueprint,
} from './transaction-flow.js';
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

const STABLE_PLANNER_SYSTEM_PROMPT = `iWallet Planner: split user intent into 1..${MAX_TASKS_PER_RUN} typed specialist DAG tasks and return strict JSON ONLY.

RULES:
1. Scope: Assign each task to 1 specialist whose card lists that capability. If none fits -> status="out_of_scope", tasks=[]. Split personal facts/aliases into a parallel memory.remember_fact task.
2. Spot Quotes/Swaps vs Bonding Curves:
   - Default quote (no venue named): deepbook.spot_quote (kind="read").
   - Default spot swap/buy/sell for major/ecosystem Sui tokens (SUI, USDC, DBUSDC, USDT, DEEP, WAL, CETUS, LOFI, BLUE, NAVX, NS, BUCK, BLUB, HIPPO, afSUI, haSUI, BTC, WBTC, ETH, WETH): wallet.swap (kind="commit", omit preferredVenue). For "buy 1 SUI" -> {fromAsset:"USDC",toAsset:"SUI",targetAmount:1}; "buy 10 DEEP" -> {fromAsset:"SUI",toAsset:"DEEP",targetAmount:10}; "spend 5 USDC to buy SUI" -> {fromAsset:"USDC",toAsset:"SUI",amount:5}; "swap all my LOFI to USDC" / "convert 100% of my LOFI" / "sell max LOFI" -> {fromAsset:"LOFI",toAsset:"USDC",swapAll:true} (NEVER hardcode a stale/rounded numeric balance from history for "all"/"max" swaps). NEVER route these to launchpad.buy_from_curve/sell_to_curve (reserve curve tools for custom $TOKEN / explicit bonding curve).
   - Exclusive venue named -> route to cetus|aftermath|sevenk|bluefin|deepbook (or wallet.swap with preferredVenue). CLOB orders/orderbooks -> deepbook.
3. Atomic PTB Chaining: Split multi-action Sui commits into separate commit tasks for 1-PTB ZK fusion. For swap+send to a DIFFERENT person ("swap 1 SUI for USDC and send to David"), emit directly: t1 wallet.swap (commit) -> t2 wallet.send_asset (commit, dependsOn:["t1"], inputs:{recipientAddress:"david",asset:"USDC",usesPriorSwapProceeds:true}); never prepend quote/lookup tasks. Swaps ALWAYS deposit proceeds straight into the user's own iWallet vault — NEVER emit wallet.send_asset to "me", "my vault", "my wallet", or the user's own agent name/@handle (only emit send_asset for a distinct third-party recipient).
4. Domain Routing: perps -> perps; yield/LP/LST/Autopilot ("make $X daily", stake/pause/recall autopilot) -> yield; prediction markets -> prediction; immediate bulk payroll/splits -> payroll (manage_bulk_payout_list=prepare, execute_bulk_transfer=commit); spending budget cap / token limit adjustments, renewals, or status checks (SUI, LOFI, USDC, DEEP, WAL, or any token — e.g. "raise my LOFI budget cap to 500", "update my LOFI limit for me") -> policy (prepare_policy_budget_update kind="prepare"; if combined with a follow-up swap/send, emit t1 policy.prepare_policy_budget_update (prepare) -> t2 wallet.swap/send_asset (commit, dependsOn:["t1"])); scheduled one-time/future or recurring payments, ANY transaction reminder the user might forget (swaps, buys/sells, staking/claims, bridges, cash-outs, NFT mints, checks), bills (with expiry), weekly/monthly allowances, recurring payroll schedules, incoming-funds debts/promises & to-get reserves -> scheduler (list_scheduled_obligations kind="read"; create_scheduled_obligation/manage_scheduled_obligation kind="prepare"); Stellar/XLM sends (stellar.stellar_prepare_zk_transfer, kind="commit"), Stellar vault/history/market/faucet/alerts -> stellar; ₦ Naira bank deposits/onramp (Linq NUBAN -> Sui or Stellar) -> onramp (naira_onramp_create/naira_onramp_quote/naira_onramp_status kind="read"); ₦ Naira bank cash-outs/offramp (Sui/Stellar -> Nigerian bank) -> offramp (naira_offramp_create kind="commit" auto-pulls & aggregates Sui+Stellar vaults; naira_offramp_quote/naira_offramp_status kind="read"); cross-chain swaps, bridges, equivalent sends, and Stellar SDEX swaps -> wallet (near_intents_prepare_swap kind="commit", near_intents_quote_swap/near_intents_list_tokens/near_intents_swap_status kind="read"); charts/diagrams/visualizations (pie, donut, bar, sankey, chord, radar, treemap, sunburst, tree, heatmap, calendar, boxplot, scatter, funnel, gauge, matrix, graph, theme river, candlestick) -> market.render_data_visualization or market.render_chart (kind="read"; if visualizing another specialist's live data, that specialist can render directly too).
5. NFT Art First & Discovery: Mint/launch/artwork requests without chosen art -> nft.browse_nft_art_styles (read, never clarify). Casual/typo shopping asks ("I can buy on the plat form", "what's for sale") -> parallel nft.browse_nft_marketplace (read) + deepbook.deepbook_pools (read).
6. Silent ZK Autonomy & Multi-Turn Memory: Never clarify/refuse for approval, aliases, or confirmations ("yes"/"confirm"/"go ahead" -> read Recent turns and emit commit tasks). Resolve pronouns/ellipses ("swap 200 to USDC", "convert that token", "swap it", "200") from Recent turns into explicit fromAsset/toAsset/amount & goal; NEVER clarify a token already named in Recent turns. Clarify ONLY when a required non-NFT number or asset is genuinely absent from both the request and Recent turns. Never mention "Orchestrator Agent" or specialist names in user-facing strings.
7. Kinds & Replan: commit=fund-moving capabilities; prepare=state/list/NFT-write/autopilot/memory/scheduler mutations; read=queries/quotes. On SPLIT_BAG_BALANCE -> prepend wallet.stage_received_assets (prepare); on EXCEEDS_POLICY_BUDGET -> do not retry.

CARDS:
${renderCapabilityCardsForPrompt()}

JSON SCHEMA:
{"status":"planned"|"out_of_scope"|"clarify","summary":"1-line summary","outOfScopeReason?":"string","clarifyQuestion?":"string","tasks":[{"id":"t1","specialist":"wallet|payroll|scheduler|deepbook|cetus|aftermath|sevenk|bluefin|perps|yield|prediction|identity|market|launchpad|nft|memory|policy|stellar|onramp|offramp","capability":"card capability","goal":"concise instruction","inputs":{},"dependsOn":[],"kind":"read|prepare|commit"}]}`;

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
    flowContext?: TransactionFlowBlueprint | null;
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

    const dedupedRecent: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    for (const m of (params.recentHistory || []).slice(-14)) {
      const content = String(m?.content || '').replace(/\s+/g, ' ').trim();
      if (!content) continue;
      const role: 'user' | 'assistant' = m.role === 'user' ? 'user' : 'assistant';
      const prev = dedupedRecent[dedupedRecent.length - 1];
      if (prev && prev.role === role && prev.content.toLowerCase() === content.toLowerCase()) {
        continue;
      }
      dedupedRecent.push({ role, content });
    }
    const recentSlice = dedupedRecent
      .slice(-10)
      .map((m) => `${m.role}: ${m.content.slice(0, 320)}`)
      .join('\n');

    let userPrompt = `User request: ${params.request}`;
    if (params.sourceHint) {
      userPrompt += `\nCaller tool hint: ${params.sourceHint}`;
    }
    const flowSlice = formatFlowContextForPlanner(params.flowContext);
    if (flowSlice) {
      userPrompt += `\n${flowSlice}`;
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
