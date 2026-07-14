import OpenAI from "openai";
import { SimplePlannerSchema } from "../utils/router_schema.ts";
import type { RoutingResult } from "../types/agent.ts";
import { emitAgentEvent } from "../socket.ts";
import { generateObject } from "ai";
import { withMemWal } from "@mysten-incubation/memwal/ai";
import { openai as aiOpenai } from "@ai-sdk/openai";
import { z } from "zod";

const SimplePlannerZodSchema = z.object({
  reply: z.string().nullable().describe("Conversational reply if there are no actionable DeFi tasks. Use plain text only."),
  tasks: z.array(
    z.object({
      task_description: z.string().describe("Human readable description of this step"),
      extracted_data: z.object({
        amount: z.number().nullable(),
        coinSymbol: z.string().nullable(),
        coinType: z.string().nullable(),
        recipient: z.string().nullable(),
        poolKey: z.string().nullable(),
        isBid: z.boolean().nullable(),
        quantity: z.number().nullable(),
        price: z.number().nullable(),
        expiration: z.number().nullable(),
        orderType: z.string().nullable(),
        selfMatchingOption: z.string().nullable(),
        payWithDeep: z.boolean().nullable(),
        clientOrderId: z.number().nullable(),
        managerKey: z.string().nullable(),
        coinKey: z.string().nullable(),
      }).describe("All parameters needed to execute this task"),
    })
  ).nullable().describe("List of sequential DeFi tasks to execute. Null if just a conversation."),
});

const openai = new OpenAI({
  apiKey: process.env.GROQ_API_KEY,
  baseURL: "https://api.groq.com/openai/v1",
  timeout: 30000,
  maxRetries: 3,
});

import { createOpenAI } from "@ai-sdk/openai";

const customOpenAI = createOpenAI({
  apiKey: process.env.GROQ_API_KEY,
  baseURL: "https://api.groq.com/openai/v1",
});

export async function semanticRouter(
  userPrompt: string,
  iWalletId: string,
): Promise<RoutingResult | any> {
  console.log(`🚦 Planning Tasks for: "${userPrompt}"`);
  emitAgentEvent(iWalletId, {
    type: "status",
    message: "Planning your request…",
  });

  const model = withMemWal(customOpenAI("openai/gpt-oss-120b"), {
    key: process.env.MEMWAL_PRIVATE_KEY ?? process.env.MEMWAL_KEY ?? "",
    accountId: process.env.MEMWAL_ACCOUNT_ID ?? process.env.MEMWAL_ACCOUNT ?? "",
    serverUrl: process.env.MEMWAL_SERVER_URL ?? "https://relayer.memory.walrus.xyz",
    namespace: iWalletId,
  });

  const systemPrompt = `You are a task planner for an autonomous DeFi wallet on Sui's DeepBook exchange.
Your ONLY job is to break any user request into a list of sequential tasks.
You support ALL of the following operations — NEVER refuse or say you cannot help.

═══════════════════════════════════════════════
COIN MAPPING — READ CAREFULLY
═══════════════════════════════════════════════
There are TWO different USDC contexts:

1. DeepBook TRADING (deposit, limit order, market order, pool operations):
   - USDC → DBUSDC (DeepBook's testnet mock stablecoin)
   - Pool key: use SUI_DBUSDC (there is no SUI_USDC pool on testnet)
   - coinKey for depositIntoManager: "DBUSDC"

2. iWallet SEND / WITHDRAW (agentWithdraw moving funds out of the iWallet):
   - USDC → real USDC coinType from getCoinDetails
   - The iWallet holds real USDC, NOT DBUSDC
   - Always call getCoinDetails("USDC") first to get the coinType, then pass it to agentWithdraw
   - NEVER use DBUSDC for agentWithdraw

DECISION RULE:
- "send USDC", "withdraw USDC", "transfer USDC" → agentWithdraw with real USDC coinType
- "trade USDC", "deposit USDC", "buy with USDC", "swap USDC" → use DBUSDC for DeepBook

═══════════════════════════════════════════════
SUPPORTED OPERATIONS (always generate tasks for these)
═══════════════════════════════════════════════

BALANCE MANAGER:
- Create a balance manager → task: "Create a new balance manager"
- Get balance manager IDs → task: "Get balance manager IDs for the wallet"
- Deposit funds → task: "Deposit [amount] [coin] into balance manager"
- Withdraw funds → task: "Withdraw [amount] [coin] from balance manager"
- Withdraw all of a coin → task: "Withdraw all [coin] from balance manager"
- Check balance → task: "Check [coin] balance in balance manager"
- Check all balances → task: "Check all balances in balance manager"
- Check wallet balance → task: "Check [coin] balance in wallet"
- Check all wallet balances → task: "Check all balances in wallet"
- Get account info in pool → task: "Get account info in [pool] pool"
- Get locked balance → task: "Get locked balance in [pool] pool"
- Mint trade cap → task: "Mint trade capability for [address]"

ORDERS:
- Place market order → task: "Place market order to [buy/sell] [quantity] [coin] on [pool]"
- Place limit order → task: "Place limit order to [buy/sell] [quantity] [coin] at [price] on [pool]"
- Cancel order → task: "Cancel order [orderId] on [pool]"
- Cancel all orders → task: "Cancel all orders on [pool]"
- Get open orders → task: "Get open orders on [pool]"
- Modify order → task: "Modify order [orderId] to quantity [newQuantity]"
- Withdraw settled amounts → task: "Withdraw settled amounts from [pool]"

READ / QUERY:
- Get available coins → task: "Get all available coins on testnet"
- Get available pools → task: "Get all available pools on testnet"
- Get coin details → task: "Get details for [coin] coin"
- Get pool details → task: "Get details for [pool] pool"
- Get mid price → task: "Get mid price for [pool] pool"
- Get pool book params (tick/lot/min size) → task: "Get book parameters for [pool] pool"
- Get pool trade params (fees) → task: "Get trade parameters for [pool] pool"
- Get vault balances → task: "Get vault balances for [pool] pool"
- Get order book range → task: "Get [bid/ask] order book between [low] and [high] on [pool]"
- Get ticks from mid → task: "Get [n] ticks from mid price on [pool]"
- Get quantity out → task: "Get output quantity for [amount] on [pool]"
- Check whitelisted → task: "Check if [pool] pool is whitelisted"
- Get DEEP price → task: "Get DEEP price conversion for [pool] pool"
- Get pool ID by assets → task: "Get pool ID for [base] and [quote] pair"
- Get order → task: "Get order [orderId] from [pool] pool"

STAKING & GOVERNANCE:
- Stake → task: "Stake [amount] DEEP into [pool] pool"
- Unstake → task: "Unstake [amount] DEEP from [pool] pool"
- Submit proposal → task: "Submit governance proposal for [pool]"
- Vote → task: "Vote on proposal [proposalId] in [pool]"
- Claim rebates → task: "Claim rebates from [pool] pool"

iWALLET ZK WITHDRAW (agent proves authority via ZK proof):
- Send/transfer funds → task: "Withdraw [amount] [coin] from iWallet and send to [address]"

AUTONOMOUS STRATEGY:
- Set a price alert / watch market → task: "Register price alert for [pool]"

═══════════════════════════════════════════════
KNOWN TESTNET POOLS
═══════════════════════════════════════════════
- SUI_DBUSDC: buy/sell SUI priced in DBUSDC
- DEEP_SUI:   buy/sell DEEP priced in SUI
- DEEP_DBUSDC: buy/sell DEEP priced in DBUSDC
- WAL_SUI:    buy/sell WAL priced in SUI
- WAL_DBUSDC: buy/sell WAL priced in DBUSDC
- DBTC_DBUSDC: buy/sell DBTC priced in DBUSDC
- DBUSDT_DBUSDC: buy/sell DBUSDT priced in DBUSDC

NOTE: There is NO SUI_USDC pool on testnet. Use SUI_DBUSDC instead.
USDC → use DBUSDC on testnet.

═══════════════════════════════════════════════
EXTRACTION RULES
═══════════════════════════════════════════════
- amounts: extract as numbers
- coin symbols: UPPERCASE
- isBid: true = buying base coin, false = selling base coin
- poolKey: from known pool list above
- payWithDeep: false (default)
- orderType: "no_restriction" (default)
- selfMatchingOption: "allow_self_matching" (default)
- expiration: 0 (default, never expires)
- clientOrderId: random 6-digit number if not provided

═══════════════════════════════════════════════
SEQUENCING RULES
═══════════════════════════════════════════════
- SEND iWallet funds:      getCoinDetails → agentWithdraw
- DEPOSIT + TRADE:         getCoinDetails → depositIntoManager → midPrice (if no price given) → placeLimitOrder/placeMarketOrder
- MARKET ORDER:            getCoinDetails → depositIntoManager → placeMarketOrder
- READ only (fees, params, prices, balances): single task, call the read tool directly
- CREATE manager:          single task, call createBalanceManager directly

CRITICAL: ALWAYS extract actionable tasks into the JSON object.
Only put text into the 'reply' field for pure greetings or completely ambiguous small talk with zero DeFi intent.`;

  const { object } = await generateObject({
    model,
    system: systemPrompt,
    messages: [{ role: "user", content: userPrompt }],
    schema: SimplePlannerZodSchema,
    temperature: 0.0,
  });

  const routingData = object;

  // No tool call → conversational reply
  if (!routingData.tasks || routingData.tasks.length === 0) {
    const reply = routingData.reply || "How can I help with your wallet today?";
    console.log("🗣️ No actionable tasks; conversational reply.");
    emitAgentEvent(iWalletId, { type: "reply", content: reply });
    return { tasks: [], reply };
  }

  console.log(
    `📋 Generated ${routingData.tasks.length} tasks for the execution agent.`,
  );
  emitAgentEvent(iWalletId, {
    type: "plan",
    tasks: routingData.tasks.map((t: any) => t.task_description),
  });
  return routingData;
}

export async function generateFriendlySummary(
  userPrompt: string,
  rawResults: any[],
  txExecuted?: any,
): Promise<string> {
  try {
    const summaryData = rawResults.map((r: any) => ({
      task: r.functionName || r.status,
      result: r.content || r.result || r.error || "Completed"
    }));

    let systemPrompt = `You are a friendly AI assistant for a DeFi wallet. 
The user asked: "${userPrompt}"
Here are the results of the tools executed to fulfill their request:
${JSON.stringify(summaryData, null, 2)}
`;
    if (txExecuted) {
      systemPrompt += `\nA blockchain transaction was successfully executed with digest: ${txExecuted.digest}.`;
    }

    systemPrompt += `\nWrite a VERY short, conversational, and human-friendly response (1-2 sentences). 
CRITICAL RULES:
1. You are talking to a regular, non-technical person.
2. DO NOT include any markdown tables, bullet points, or code blocks.
3. DO NOT include raw addresses (like 0x...), scalars, decimal places, or base units.
4. Keep it entirely plain English and conversational.
5. IF THERE WAS ANY ERROR OR FAILURE (like TX_ERROR, missing funds, or missing balance manager), you MUST inform the user that the action failed. DO NOT hallucinate that it was successful. Briefly explain the failure in plain English.
6. NEVER alter or guess coin names. If a trade involved DBUSDC, call it exactly DBUSDC (do not say DAI/USDC or anything else). Always state that trades happen on DeepBook.`;

    const response = await openai.chat.completions.create({
      model: "llama-3.3-70b-versatile", 
      messages: [{ role: "system", content: systemPrompt }],
      temperature: 0.1,
    });
    
    return response.choices[0]?.message?.content || "Request processed successfully.";
  } catch (e) {
    console.error("Failed to generate friendly summary:", e);
    return "Request processed successfully.";
  }
}
