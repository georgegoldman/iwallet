// src/agent/strategy_advisor.ts
// LLM-powered strategy advisor — drafts a trading plan for non-traders
// based on their goal, risk tolerance, and current market conditions

import OpenAI from "openai";
import { emitAgentEvent } from "../socket.ts";
import { registerAlert } from "./market_watcher.ts";
import { enqueueJob } from "./scheduler.ts";
import type { AlertCondition } from "./market_watcher.ts";

const openai = new OpenAI({
  apiKey: process.env.GROQ_API_KEY,
  baseURL: "https://api.groq.com/openai/v1",
  timeout: 30000,
});

export type RiskLevel = "conservative" | "moderate" | "aggressive";

export interface StrategyRequest {
  iWalletId: string;
  userGoal: string; // "I want to grow my USDC" / "buy some SUI cheap"
  riskLevel: RiskLevel;
  availableCoins: string[]; // ["USDC", "SUI"] — what the user holds
  marketSnapshot: MarketSnapshot;
}

export interface MarketSnapshot {
  prices: Record<string, number>; // { "SUI_USDC": 3.24, "DEEP_SUI": 0.042 }
  timestamp: number;
}

export interface StrategyPlan {
  summary: string; // plain-English explanation for the user
  alerts: AlertSpec[]; // price conditions to watch
  immediateActions: string[]; // prompts to execute right now
}

export interface AlertSpec {
  poolKey: string;
  condition: AlertCondition;
  targetPrice: number;
  action: string; // prompt to fire when triggered
  maxTriggers: number;
  expiresInHours?: number;
}

const STRATEGY_SCHEMA = {
  name: "draft_strategy",
  description: "Draft a trading strategy as a structured plan",
  parameters: {
    type: "object",
    properties: {
      summary: {
        type: "string",
        description:
          "Plain English explanation of the strategy for a non-trader. Max 3 sentences.",
      },
      immediateActions: {
        type: "array",
        description:
          "List of actions to execute RIGHT NOW without waiting for a price condition.",
        items: {
          type: "string",
          description:
            "A natural language trading instruction e.g. 'buy 2 USDC worth of SUI on SUI_USDC pool using a market order'",
        },
      },
      alerts: {
        type: "array",
        description:
          "Price conditions to watch. Each triggers an action when the condition is met.",
        items: {
          type: "object",
          properties: {
            poolKey: { type: "string", description: "e.g. SUI_USDC" },
            condition: {
              type: "string",
              enum: ["above", "below", "cross_up", "cross_down"],
            },
            targetPrice: { type: "number", description: "The price threshold" },
            action: {
              type: "string",
              description:
                "Natural language instruction to execute when triggered",
            },
            maxTriggers: {
              type: "number",
              description:
                "How many times to trigger. 1 = one-shot, 3 = DCA 3 times",
            },
            expiresInHours: {
              type: "number",
              description:
                "How long to watch before giving up. Omit for no expiry.",
            },
          },
          required: [
            "poolKey",
            "condition",
            "targetPrice",
            "action",
            "maxTriggers",
          ],
        },
      },
    },
    required: ["summary", "immediateActions", "alerts"],
  },
};

export async function buildStrategy(
  req: StrategyRequest,
): Promise<StrategyPlan> {
  const { iWalletId, userGoal, riskLevel, availableCoins, marketSnapshot } =
    req;

  const normalizedCoins = availableCoins.map((c) =>
    c === "USDC" ? "DBUSDC" : c,
  );

  const priceLines = Object.entries(marketSnapshot.prices)
    .map(([pool, price]) => `  - ${pool}: ${price}`)
    .join("\n");

  emitAgentEvent(iWalletId, {
    type: "status",
    message: "Analyzing market and drafting your strategy…",
  });

  const response = await openai.chat.completions.create({
    model: "openai/gpt-oss-120b",
    temperature: 0.2,
    messages: [
      {
        role: "system",
        content: `You are an expert DeFi trading strategist for the Sui DeepBook exchange.
        You are advising a NON-TRADER who has no trading experience. Your job is to:
        1. Analyze the current market prices
        2. Understand their goal and risk tolerance
        3. Draft a clear, safe strategy they don't need to think about

        KNOWN TESTNET POOLS (use ONLY these pool keys — never invent others):
        - SUI_DBUSDC:    buy/sell SUI priced in DBUSDC. isBid=true = buying SUI, isBid=false = selling SUI.
        - DEEP_SUI:      buy/sell DEEP priced in SUI.   isBid=true = buying DEEP.
        - DEEP_DBUSDC:   buy/sell DEEP priced in DBUSDC.
        - WAL_SUI:       buy/sell WAL priced in SUI.
        - WAL_DBUSDC:    buy/sell WAL priced in DBUSDC.
        - DBTC_DBUSDC:   buy/sell DBTC priced in DBUSDC.
        - DBUSDT_DBUSDC: buy/sell DBUSDT priced in DBUSDC.

        IMPORTANT COIN MAPPINGS (testnet):
        - User says "USDC" → use DBUSDC (testnet mock stablecoin, same value)
        - There is NO SUI_USDC pool on testnet — always use SUI_DBUSDC instead
        - DBUSDC = DBUSDT = stablecoin ≈ $1

        RISK GUIDELINES:
        - conservative:
            * small amounts (≤20% of balance per trade)
            * limit orders only — never market orders
            * tight price targets (1-3% away from current price)
            * short expiry (expiresInHours: 24)
            * maxTriggers: 1 (one-shot, no repeats)
        - moderate:
            * medium amounts (≤40% of balance per trade)
            * mix of limit and market orders
            * wider price range (3-8% from current price)
            * expiresInHours: 72
            * maxTriggers: 2-3 (light DCA)
        - aggressive:
            * larger amounts (up to 60% of balance)
            * market orders acceptable for immediate execution
            * wider targets (5-15% from current price)
            * expiresInHours: 168 (1 week)
            * maxTriggers: 3-5 (full DCA)

        STRATEGY RULES:
        - NEVER risk more than the user's available balance
        - For "buy cheap" / "buy on dip" goals:
            * Set a BELOW condition — buy when price drops to target
            * Target = current price minus (risk% based on risk level)
            * action = "buy X DBUSDC worth of SUI on SUI_DBUSDC pool using a limit order"
        - For "grow stablecoin" / "earn yield" goals:
            * Sell SUI into strength: ABOVE condition at +3-5% from current
            * Buy back on dip: BELOW condition at -3-5% from current
            * This is a simple swing trade loop
        - For "just buy now" goals:
            * Put it in immediateActions as a market order
            * action = "buy X DBUSDC worth of SUI on SUI_DBUSDC pool using a market order"
        - DCA (dollar cost averaging) is the safest strategy for non-traders:
            * Split the amount across 2-3 triggers at different price levels
            * e.g. buy at -2%, buy more at -5%, buy more at -8%
        - Always explain in plain English in the summary — zero jargon
        - immediateActions: only populate if current price is already at a good entry point
        - Keep alerts simple: 1-3 alerts maximum — do not overwhelm a non-trader
        - action strings must be natural language that your trading agent can execute directly
          e.g. "buy 5 DBUSDC worth of SUI on SUI_DBUSDC pool using a limit order at price 0.65"`,
      },
      {
        role: "user",
        content: `User goal: "${userGoal}"
Risk tolerance: ${riskLevel}
Coins they hold: ${normalizedCoins.join(", ")}

Current market prices:
${priceLines}

Draft the best strategy for this user.`,
      },
    ],
    functions: [STRATEGY_SCHEMA],
    function_call: { name: "draft_strategy" },
  });

  const args = response.choices[0].message.function_call?.arguments;
  if (!args) throw new Error("Strategy advisor returned no plan");

  const plan: StrategyPlan = JSON.parse(args);

  console.log(
    `🧠 [Strategy Advisor] Plan drafted for ${iWalletId}:`,
    plan.summary,
  );

  // Emit the plan summary to the user immediately
  emitAgentEvent(iWalletId, {
    type: "strategy",
    summary: plan.summary,
    alertCount: plan.alerts.length,
    immediateActions: plan.immediateActions,
  });

  return plan;
}

// Register the plan's alerts and queue immediate actions
export async function activateStrategy(
  iWalletId: string,
  plan: StrategyPlan,
): Promise<{ alertIds: string[]; jobIds: string[] }> {
  const alertIds: string[] = [];
  const jobIds: string[] = [];

  // Queue immediate actions
  for (const action of plan.immediateActions) {
    const jobId = enqueueJob(iWalletId, action);
    jobIds.push(jobId);
    console.log(`⚡ [Strategy] Immediate action queued: "${action}"`);
  }

  // Register price alerts
  for (const spec of plan.alerts) {
    const expiresAt = spec.expiresInHours
      ? Date.now() + spec.expiresInHours * 60 * 60 * 1000
      : undefined;

    const alertId = registerAlert({
      id: crypto.randomUUID(),
      iWalletId,
      poolKey: spec.poolKey,
      condition: spec.condition,
      targetPrice: spec.targetPrice,
      strategy: spec.action,
      maxTriggers: spec.maxTriggers,
      expiresAt,
      triggerCount: 0,
    });
    alertIds.push(alertId);

    console.log(
      `📡 [Strategy] Alert registered: ${spec.poolKey} ${spec.condition} ${spec.targetPrice} → "${spec.action}"`,
    );
  }

  emitAgentEvent(iWalletId, {
    type: "strategy_active",
    alertIds,
    jobIds,
    message: `Strategy active: watching ${alertIds.length} price condition(s)`,
  });

  return { alertIds, jobIds };
}
