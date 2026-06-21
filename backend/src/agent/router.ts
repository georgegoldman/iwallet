// backend/src/agent/router.ts
import OpenAI from "openai";
import { SimplePlannerSchema } from "../utils/router_schema.ts";
import type { RoutingResult } from "../types/agent.ts";
import { emitAgentEvent } from "../socket.ts"; // ←

const openai = new OpenAI({
  apiKey: process.env.GROQ_API_KEY,
  baseURL: "https://api.groq.com/openai/v1",
  timeout: 30000,
  maxRetries: 3,
});

export async function semanticRouter(
  userPrompt: string,
  iWalletId: string, // ← needed to emit to this wallet's room
): Promise<RoutingResult | any> {
  console.log(`🚦 Planning Tasks for: "${userPrompt}"`);
  emitAgentEvent(iWalletId, {
    type: "status",
    message: "Planning your request…",
  });

  const response = await openai.chat.completions.create({
    model: "openai/gpt-oss-120b",
    messages: [
      {
        role: "system",
        content: `You are a problem-based task assigner the primary Task Planner for an autonomous DeFi wallet.
      Your job is to break down the user's intent into a sequential list of logical, actionable steps.

      CRITICAL RULES:
      1. Identify every discrete action the user wants to take.
      2. Sequence them chronologically (e.g., you must create an account before depositing).
      3. Extract any explicitly stated amounts, coin symbols (like SUI, USDC), or addresses into the 'extracted_data' object.
      4. If the message is NOT an actionable DeFi request (e.g. a greeting or small talk), do NOT call the function — just reply briefly in plain text.

      Example:
      User: "Deposit 50 USDC into my balance manager and then place a limit order to buy SUI at 0.5."
      Tasks:
      1. task_description: "Deposit funds into balance manager", extracted_data: { "amount": 50, "coin": "USDC" }
      2. task_description: "Place a limit order to buy", extracted_data: { "target_coin": "SUI", "price": 0.5 }`,
      },
      { role: "user", content: userPrompt },
    ],
    functions: [SimplePlannerSchema],
    function_call: "auto",
    temperature: 0.0,
  });

  const message = response.choices[0].message;
  const args = message.function_call?.arguments;

  // No function call → conversational reply
  if (!args) {
    const reply = message.content ?? "How can I help with your wallet today?";
    console.log("🗣️ No actionable tasks; conversational reply.");
    emitAgentEvent(iWalletId, { type: "reply", content: reply });
    return { tasks: [], reply };
  }

  const routingData = JSON.parse(args) as RoutingResult;
  console.log(
    `📋 Generated ${routingData.tasks.length} tasks for the execution agent.`,
  );
  emitAgentEvent(iWalletId, {
    type: "plan",
    tasks: routingData.tasks.map((t: any) => t.task_description),
  });
  return routingData;
}
