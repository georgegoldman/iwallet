import data from "../tools/deepbook/schema.json" with { type: "json" };
import OpenAI from "openai";
import { Transaction } from "@mysten/sui/transactions";
import type { AgentConfig } from "../types/agent.ts";
import { executeAndFormat, isTxBuilder } from "./execution_registry.ts";
import { jsonClient } from "../lib/sui_client.ts";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { emitAgentEvent } from "../socket.ts";
import { MemWal } from "@mysten-incubation/memwal";

console.log(
  "Looking for prompt at:",
  resolve(import.meta.dirname, "./prompts/system.md"),
);

// ── load prompt template from .md file ──
const PROMPT_TEMPLATE = readFileSync(
  resolve(import.meta.dirname, "./prompts/system.md"),
  "utf-8",
);

// simple {{var}} replacement
function fillPrompt(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => vars[key] ?? "");
}

const tool_list = data.map((func) => ({
  type: "function" as const,
  function: func,
}));

const MODEL_IDS: Record<string, string> = {
  kimi: "moonshotai/kimi-k2.6",
  qwen: "qwen/qwen2.5-coder-32b-instruct",
  claude: "moonshotai/kimi-k2.6",
};

const TOOLS_BY_TYPE: Record<string, any[]> = {
  deepbook: tool_list,
  wallet_ops: tool_list,
  policy: tool_list,
};

const MAX_ITERATIONS_PER_TASK = 10;

const kimi = new OpenAI({
  apiKey: process.env.NVIDIA_API_KEY,
  baseURL: "https://integrate.api.nvidia.com/v1",
});

export async function processTasks(
  originalPrompt: string,
  taskList: any[],
  iWalletId: string,
  agent: AgentConfig,
) {
  if (!taskList?.length) return [];

  const modelId = MODEL_IDS[agent.model] ?? MODEL_IDS.kimi;
  const tools = TOOLS_BY_TYPE[agent.type] ?? tool_list;

  const executionResults: any[] = [];
  let conversationContext: any[] = [];

  // ── derive relayer address from PK so {{walletAddress}} is always filled ──
  const relayerAddress = (() => {
    try {
      const pk = process.env.PK;
      if (!pk) return "";
      return Ed25519Keypair.fromSecretKey(pk).toSuiAddress();
    } catch {
      return "";
    }
  })();

  // ── build system prompt from .md template ──
  const systemPrompt = fillPrompt(PROMPT_TEMPLATE, {
    agentName: agent.name,
    agentType: agent.type,
    iWalletId,
    walletAddress: relayerAddress,
    config:
      agent.config && Object.keys(agent.config).length
        ? JSON.stringify(agent.config)
        : "none",
  });

  // ── one shared PTB for the whole run ──
  const tx = new Transaction();
  let txStaged = false;

  for (let i = 0; i < taskList.length; i++) {
    const currentTask = taskList[i];
    console.log(
      `\n⚙️ Processing Task [${i + 1}/${taskList.length}]: ${currentTask.task_description}`,
    );
    emitAgentEvent(iWalletId, {
      type: "status",
      message: `Task ${i + 1}/${taskList.length}: ${currentTask.task_description}`,
    });

    let taskComplete = false;
    let taskToolCalls: any[] = [];
    let taskToolResults: any[] = [];
    let iterations = 0;

    while (!taskComplete) {
      // ── loop guard: prevent infinite tool-calling ──
      if (++iterations > MAX_ITERATIONS_PER_TASK) {
        console.warn(
          `⚠️ Task ${i + 1} hit max iterations (${MAX_ITERATIONS_PER_TASK}) — forcing completion`,
        );
        emitAgentEvent(iWalletId, {
          type: "status",
          message: `Task ${i + 1} timed out after ${MAX_ITERATIONS_PER_TASK} steps`,
        });
        executionResults.push({
          task: currentTask,
          status: "MAX_ITERATIONS",
          iterations,
        });
        taskComplete = true;
        break;
      }

      const messages = [
        {
          role: "system",
          content: systemPrompt,
        },
        {
          role: "user",
          content: `Original goal: "${originalPrompt}"\n\nCurrent task to execute: "${currentTask.task_description}"\n\nExtracted data from planner: ${JSON.stringify(currentTask.extracted_data ?? {})}`,
        },
        ...conversationContext,
        ...taskToolCalls,
        ...taskToolResults,
      ];

      let response;
      let retries = 0;
      while (true) {
        try {
          response = await kimi.chat.completions.create({
            model: modelId,
            messages,
            tools,
            tool_choice: "auto",
          });
          break;
        } catch (err: any) {
          if (err.status === 429 && retries < 3) {
            retries++;
            console.warn(`⚠️ Rate limited by NVIDIA API (429). Retrying in 2s (Attempt ${retries}/3)...`);
            emitAgentEvent(iWalletId, {
              type: "status",
              message: `Waiting for API rate limits (Retry ${retries}/3)…`,
            });
            await new Promise((r) => setTimeout(r, 2000));
          } else {
            throw err;
          }
        }
      }

      const message = response.choices[0].message;

      // ── no tool calls → task is done ──
      if (!message.tool_calls || message.tool_calls.length === 0) {
        console.log(`💬 [${agent.model}] Task complete:`, message.content);
        if (message.content) {
          emitAgentEvent(iWalletId, {
            type: "status",
            message: message.content,
          });
        }
        executionResults.push({
          task: currentTask,
          status: "COMPLETE",
          content: message.content,
        });
        taskComplete = true;
        continue;
      }

      // ── execute each tool call, feeding errors back to Kimi so it can self-correct ──
      for (const toolCall of message.tool_calls) {
        const args = JSON.parse(toolCall.function.arguments);
        console.log(
          `✅ [${agent.model}] Selected Tool: ${toolCall.function.name}`,
        );
        emitAgentEvent(iWalletId, {
          type: "tool",
          name: toolCall.function.name,
        });
        console.log(`📥 Arguments:`, toolCall.function.arguments);

        let raw: any;
        let readable: string;

        try {
          ({ raw, readable } = await executeAndFormat(
            toolCall.function.name,
            args,
            tx,
            iWalletId,
          ));
          if (isTxBuilder(toolCall.function.name)) txStaged = true;
        } catch (err: any) {
          // Don't throw — feed the error back so Kimi can retry with fixed args
          raw = { error: err.message, hint: "Fix the arguments and retry." };
          readable = `Tool failed: ${err.message}`;
          console.error(
            `❌ Tool ${toolCall.function.name} failed:`,
            err.message,
          );
        }

        emitAgentEvent(iWalletId, {
          type: "result",
          name: toolCall.function.name,
          result: readable,
        });

        console.log(`📤 Raw Result:`, raw);

        executionResults.push({
          task: currentTask,
          status: raw?.error ? "TOOL_ERROR" : "EXECUTED",
          functionName: toolCall.function.name,
          arguments: args,
          result: raw,
          readable,
        });

        // always push both sides so Kimi has the full picture
        taskToolCalls.push({
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: toolCall.id,
              type: "function",
              function: {
                name: toolCall.function.name,
                arguments: toolCall.function.arguments,
              },
            },
          ],
        });

        taskToolResults.push({
          role: "tool",
          tool_call_id: toolCall.id,
          content: JSON.stringify(raw),
        });
      }
    }

    conversationContext.push(...taskToolCalls, ...taskToolResults);
  }

  // ── execute the PTB once, after all tasks are staged ──
  if (txStaged) {
    console.log("🧱 Executing PTB with staged commands…");
    const _pk = process.env.PK;
    if (!_pk)
      throw new Error("PK (relayer key) not set — cannot execute the PTB");
    const _keypair = Ed25519Keypair.fromSecretKey(_pk);
    const exec = await jsonClient.signAndExecuteTransaction({
      transaction: tx,
      signer: _keypair,
      options: { showEffects: true, showObjectChanges: true },
    });
    emitAgentEvent(iWalletId, {
      type: "result",
      name: "transaction",
      result: { digest: exec.digest },
    });
    
    // Remember the executed transaction in MemWal
    try {
      const memwalKey = process.env.MEMWAL_PRIVATE_KEY ?? process.env.MEMWAL_KEY ?? "";
      const memwalAccount = process.env.MEMWAL_ACCOUNT_ID ?? process.env.MEMWAL_ACCOUNT ?? "";
      if (memwalKey && memwalAccount) {
        const memwalClient = MemWal.create({
          key: memwalKey,
          accountId: memwalAccount,
          serverUrl: process.env.MEMWAL_SERVER_URL ?? "https://relayer.memory.walrus.xyz",
          namespace: iWalletId,
        });

        const executedTasks = taskList.map(t => t.task_description).join(", ");
        const text = `Successfully executed transaction for tasks: ${executedTasks}. On-chain tx digest: ${exec.digest}`;
        
        await memwalClient.remember(text);
        console.log(`🧠 [memwal] remembered execution of tx ${exec.digest}`);
      }
    } catch (err: any) {
      console.warn("[memwal] remember failed:", err.message);
    }

    executionResults.push({
      status: "TX_EXECUTED",
      digest: exec.digest,
      effects: exec.effects,
    });
  }

  return executionResults;
}
