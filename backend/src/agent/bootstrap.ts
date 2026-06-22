// src/agent/bootstrap.ts
// Single entry point — call this once at server startup
// Wires: market watcher → scheduler → orchestrator → PTB execution

import { startMarketWatcher, setAlertHandler } from "./market_watcher.ts";
import { setJobExecutor, enqueueJob } from "./scheduler.ts";
import { semanticRouter } from "./router.ts";
import { processTasks } from "./orchestrator.ts";
import { midPrice } from "../tools/deepbook/schema_function.ts";
import type { AgentConfig } from "../types/agent.ts";
import type { ScheduledJob } from "./scheduler.ts";
import type { PriceAlert } from "./market_watcher.ts";

const DEFAULT_AGENT: AgentConfig = {
  name: "kimi_wallet_ops",
  model: "kimi",
  type: "deepbook",
  config: {},
};

const TESTNET_WATCHABLE_POOLS = [
  "SUI_DBUSDC",
  "DEEP_SUI",
  "DEEP_DBUSDC",
  "WAL_SUI",
  "WAL_DBUSDC",
];

export function bootstrap() {
  console.log("🚀 [Bootstrap] Starting iWallet autonomous trading system…");

  // 1. Wire the job executor — this is what actually runs a strategy prompt
  setJobExecutor(async (job: ScheduledJob) => {
    console.log(`⚙️ [Bootstrap] Executing job ${job.id}: "${job.prompt}"`);
    const routing = await semanticRouter(job.prompt, job.iWalletId);
    if (!routing.tasks?.length) {
      console.log(`[Bootstrap] No tasks generated for job ${job.id}`);
      return { status: "no_tasks" };
    }
    return processTasks(
      job.prompt,
      routing.tasks,
      job.iWalletId,
      DEFAULT_AGENT,
    );
  });

  // 2. Wire the alert handler — when a price alert fires, enqueue a job
  setAlertHandler(async (alert: PriceAlert) => {
    console.log(
      `🔔 [Bootstrap] Alert ${alert.id} fired — enqueueing strategy: "${alert.strategy}"`,
    );
    enqueueJob(alert.iWalletId, alert.strategy, alert.id);
  });

  // 3. Start the market watcher — uses DeepBook midPrice as the price feed
  startMarketWatcher(async (poolKey: string) => {
    // Guard: only fetch prices for pools that exist on testnet
    if (!TESTNET_WATCHABLE_POOLS.includes(poolKey)) {
      throw new Error(`Pool ${poolKey} is not available on testnet`);
    }
    const price = await midPrice(poolKey);
    return typeof price === "number" ? price : parseFloat(price);
  }, 10_000);

  console.log(
    "✅ [Bootstrap] System ready — watcher active, scheduler listening",
  );
}
