import { Hono } from "hono";
import { AgentService } from "./service.ts";
// import { semanticRouter } from "./router.ts";
// import { runKimiWalletOps } from "./workers/kimi_wallet_ops.ts";
// import { runClaudeDeepbook } from "./workers/claude_deepbook.ts";
// import { runQwenPolicyGuardian } from "./workers/qwen_policy.ts";
import { processTasks } from "./orchestrator.ts";
import { semanticRouter } from "./router.ts";
import { generateAgentIdentity } from "../utils/zk.ts";
import { saveWitness } from "../lib/db.ts";
import { buildStrategy, activateStrategy } from "./strategy_advisor.ts";
import { getAlertsForWallet, cancelAlert } from "./market_watcher.ts";
import { getJobsForWallet, cancelJob } from "./scheduler.ts";
import { midPrice } from "../tools/deepbook/schema_function.ts";
import { MemWal } from "@mysten-incubation/memwal";

export const agent = new Hono();
const agentService = new AgentService();

agent.post("/create", async (c) => {
  const body = await c.req.json();
  const { name, sender } = body;
  const result: any = await agentService.buildCreateAgentTx(name, sender);
  return c.json({ message: "Agent created successfully", result });
});

agent.post("/create-agent-name", async (c) => {
  try {
    const body = await c.req.json();
    const { name, identityAddress, sender } = body;

    if (!name || !identityAddress) {
      return c.json({ error: "name and identityAddress are required" }, 400);
    }

    const result: any = await agentService.createAgentName(
      name,
      identityAddress,
    );

    if (result?.message?.includes("Name record already exists")) {
      return c.json({ error: result.message }, 400);
    }

    return c.json({ message: "Agent name created successfully", result });
  } catch (err: any) {
    const message = err?.message ?? "Internal server error";

    // Map known errors to user-friendly messages
    if (message.includes("Invalid SuiNS name")) {
      return c.json(
        {
          error:
            "Invalid agent name. Use only lowercase letters, numbers and hyphens (e.g. my-agent).",
        },
        400,
      );
    }

    if (message.includes("Name record already exists")) {
      return c.json(
        {
          error: "That name is already taken. Please choose a different one.",
        },
        400,
      );
    }

    if (message.includes("Insufficient")) {
      return c.json(
        {
          error: "Insufficient SUI balance to register this name.",
        },
        402,
      );
    }

    console.error("[create-agent-name] error:", message);
    return c.json({ error: message }, 500);
  }
});

agent.get("/get_name_record/:name", async (c) => {
  const name = c.req.param("name");
  const result = await agentService.getNameRecord(name);
  if (!result) {
    return c.json(
      {
        message: "Name record not found",
      },
      404,
    );
  }
  return c.json({ message: "Name record retrieved successfully", result });
});

agent.post("/execute", async (c) => {
  try {
    const { prompt, iWalletId, identityHash } = await c.req.json();
    const result = await agentService.executeAgentPrompt(
      prompt,
      iWalletId,
      identityHash,
    );
    return c.json(result);
  } catch (error: any) {
    console.error("[execute] error:", error);
    return c.json({ error: error.message || "Internal server error" }, 500);
  }
});

// ── new: non-trader asks for a strategy ──
agent.post("/strategy/plan", async (c) => {
  const {
    iWalletId,
    userGoal,
    riskLevel = "moderate",
    availableCoins = ["SUI", "USDC"],
  } = await c.req.json();

  if (!iWalletId || !userGoal)
    return c.json({ error: "iWalletId and userGoal are required" }, 400);

  // fetch live prices for the advisor
  const pools = ["SUI_DBUSDC", "DEEP_SUI", "WAL_SUI"];
  const prices: Record<string, number> = {};
  await Promise.all(
    pools.map(async (pool) => {
      try {
        prices[pool] = await midPrice(pool);
      } catch {}
    }),
  );

  const plan = await buildStrategy({
    iWalletId,
    userGoal,
    riskLevel,
    availableCoins,
    marketSnapshot: { prices, timestamp: Date.now() },
  });

  const { alertIds, jobIds } = await activateStrategy(iWalletId, plan);
  return c.json({
    summary: plan.summary,
    alertIds,
    jobIds,
    alerts: plan.alerts,
  });
});

// ── new: list alerts for a wallet ──
agent.get("/strategy/alerts/:iWalletId", (c) => {
  const alerts = getAlertsForWallet(c.req.param("iWalletId"));
  return c.json({ alerts });
});

// ── new: cancel an alert ──
agent.delete("/strategy/alerts/:alertId", (c) => {
  return c.json({ cancelled: cancelAlert(c.req.param("alertId")) });
});

// ── new: list jobs for a wallet ──
agent.get("/strategy/jobs/:iWalletId", (c) => {
  return c.json({ jobs: getJobsForWallet(c.req.param("iWalletId")) });
});

// ── new: cancel a pending job ──
agent.delete("/strategy/jobs/:jobId", (c) => {
  return c.json({ cancelled: cancelJob(c.req.param("jobId")) });
});

// ── new: get agent memory via MemWal ──
agent.get("/memory/:iWalletId", async (c) => {
  const iWalletId = c.req.param("iWalletId");
  const query = c.req.query("q") || "defi operations and transactions";
  
  try {
    const memwalKey = process.env.MEMWAL_PRIVATE_KEY ?? process.env.MEMWAL_KEY ?? "";
    const memwalAccount = process.env.MEMWAL_ACCOUNT_ID ?? process.env.MEMWAL_ACCOUNT ?? "";
    
    if (!memwalKey || !memwalAccount) {
      return c.json({ error: "MemWal is not configured on the server." }, 500);
    }
    
    const memwalClient = MemWal.create({
      key: memwalKey,
      accountId: memwalAccount,
      serverUrl: process.env.MEMWAL_SERVER_URL ?? "https://relayer.memory.walrus.xyz",
      namespace: iWalletId,
    });
    
    const result = await memwalClient.recall({
      query,
      limit: 20,
      namespace: iWalletId
    });
    
    return c.json({ memories: result.results || [] });
  } catch (err: any) {
    console.error("[memwal] memory recall failed:", err.message);
    return c.json({ error: err.message }, 500);
  }
});

agent.post("/generate-identity", async (c) => {
  const result = await agentService.generateAgentIdentity();
  return c.json(result);
});

agent.patch("/identity-link", async (c) => {
  const body = await c.req.json();
  const { identityHash, objectId, owner } = body;
  const result = await agentService.identityLink(identityHash, objectId, owner);
  return c.json(result);
});

agent.patch("/link-agent", async (c) => {
  const body = await c.req.json();
  const { objectId, agent } = body;
  const result = await agentService.linkAgent({ objectId, agent });
  return c.json(result);
});

agent.get("/owned-by/:owner", async (c) => {
  const owner = c.req.param("owner");
  const records = await agentService._db().collection("witnesses").find({ owner }).toArray();
  const objectIds = records.flatMap(r => [r.objectId, r.v2ObjectId]).filter(Boolean);
  return c.json({ objectIds });
});

// Add to your controller.ts
agent.get("/:id", async (c) => {
  const id = c.req.param("id");
  const rec = await agentService
    ._db()
    .collection("witnesses")
    .findOne({
      $or: [{ objectId: id }, { v2ObjectId: id }],
    });
  return c.json({ agent: rec?.agent ?? null });
});

agent.post("/batch", async (c) => {
  const { ids } = await c.req.json();
  if (!Array.isArray(ids)) return c.json({ agents: {} });

  const records = await agentService
    ._db()
    .collection("witnesses")
    .find({
      $or: [{ objectId: { $in: ids } }, { v2ObjectId: { $in: ids } }],
    })
    .toArray();

  const agents: Record<string, any> = {};
  for (const rec of records) {
    if (rec.agent) {
      if (rec.objectId) agents[rec.objectId] = rec.agent;
      if (rec.v2ObjectId) agents[rec.v2ObjectId] = rec.agent;
    }
  }
  return c.json({ agents });
});
