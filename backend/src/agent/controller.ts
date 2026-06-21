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

export const agent = new Hono();
const agentService = new AgentService();

agent.post("/create", async (c) => {
  const body = await c.req.json();
  const { name, sender } = body;
  const result: any = await agentService.buildCreateAgentTx(name, sender);
  return c.json({ message: "Agent created successfully", result });
});

agent.post("/create-agent-name", async (c) => {
  const body = await c.req.json();
  const { name, identityAddress, sender } = body;
  const result: any = await agentService.createAgentName(name, identityAddress);
  if (result?.message?.includes("Name record already exists")) {
    return c.json({ message: result?.message }, 400);
  }
  return c.json({ message: "Agent name created successfully", result });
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
  const { prompt, iWalletId, identityHash } = await c.req.json();
  const result = await agentService.executeAgentPrompt(
    prompt,
    iWalletId,
    identityHash,
  );
  return c.json(result);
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

// Add to your controller.ts
agent.get("/:id", async (c) => {
  const id = c.req.param("id");
  const rec = await agentService
    ._db()
    .collection("witnesses")
    .findOne({ objectId: id });
  return c.json({ agent: rec?.agent ?? null });
});
