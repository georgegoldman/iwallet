import data from "../tools/deepbook/schema.json" with { type: "json" };
import OpenAI from "openai";
import { Transaction } from "@mysten/sui/transactions";
import type { AgentConfig } from "../types/agent.ts";
import { executeAndFormat, isTxBuilder } from "./execution_registry.ts";
import { grpcClient, jsonClient } from "../lib/sui_client.ts";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { emitAgentEvent } from "../socket.ts";

console.log(
  "Looking for prompt at:",
  resolve(import.meta.dirname, "./prompts/system.md"),
);

// ── load prompt template from .md file ──
const __dirname = dirname(fileURLToPath(import.meta.url));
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

const kimi = new OpenAI({
  apiKey: process.env.NVIDIA_API_KEY,
  baseURL: "https://integrate.api.nvidia.com/v1",
});

export async function processTasks(
  originalPrompt: string,
  taskList: any[],
  iWalletId: string,
  // walletAddress: string,
  agent: AgentConfig,
) {
  if (!taskList?.length) return [];

  const modelId = MODEL_IDS[agent.model] ?? MODEL_IDS.kimi;
  const tools = TOOLS_BY_TYPE[agent.type] ?? tool_list;

  const executionResults: any[] = [];
  let conversationContext: any[] = [];

  // ── build system prompt from .md template ──
  const systemPrompt = fillPrompt(PROMPT_TEMPLATE, {
    agentName: agent.name,
    agentType: agent.type,
    iWalletId,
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

    while (!taskComplete) {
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

      const response = await kimi.chat.completions.create({
        model: modelId,
        messages,
        tools,
        tool_choice: "auto",
      });

      const message = response.choices[0].message;

      if (!message.tool_calls || message.tool_calls.length === 0) {
        console.log(`💬 [${agent.model}] Task complete:`, message.content);
        if (message.content)
          emitAgentEvent(iWalletId, {
            type: "reply",
            content: message.content,
          });
        executionResults.push({
          task: currentTask,
          status: "COMPLETE",
          content: message.content,
        });
        taskComplete = true;
        continue;
      }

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

        // ── Registry Pattern: execute + format ──
        const { raw, readable } = await executeAndFormat(
          toolCall.function.name,
          args,
          tx,
          iWalletId,
        );

        if (isTxBuilder(toolCall.function.name)) txStaged = true;

        // Emit clean readable string to the UI
        emitAgentEvent(iWalletId, {
          type: "result",
          name: toolCall.function.name,
          result: readable,
        });

        console.log(`📤 Raw Result:`, raw);

        executionResults.push({
          task: currentTask,
          status: "EXECUTED",
          functionName: toolCall.function.name,
          arguments: args,
          result: raw,
          readable,
        });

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

  // ── execute the PTB once, if anything was staged ──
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
    executionResults.push({
      status: "TX_EXECUTED",
      digest: exec.digest,
      effects: exec.effects,
    });
  }

  return executionResults;
}
