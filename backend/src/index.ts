import crypto from "node:crypto";
import { Hono } from "hono";
import { getRequestListener } from "@hono/node-server";
import { cors } from "hono/cors";
import { createServer } from "node:http";
import { initSocket } from "./socket.ts";
import { sponsorAndExecute } from "./sponsor.js";
import { logTradeToMemwal } from "./logger.js";
import {
  addTrade,
  listTrades,
  listTradesByIdentity,
  TradeSchema,
} from "./trades.js";
import { Transaction } from "@mysten/sui/transactions";
import { fromBase64, toBase64 } from "@mysten/sui/utils";
import { SuiGrpcClient } from "@mysten/sui/grpc";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { jsonClient } from "./lib/sui_client.ts";
import { EnokiClient } from "@mysten/enoki";
import dotenv from "dotenv";
import { agent } from "./agent/controller.ts";
import { storeZkSession, getZkSession } from "./lib/zklogin-store.ts";
import { run } from "./lib/db.ts";
import { bootstrap } from "./agent/bootstrap.ts";

dotenv.config();

const client = new SuiGrpcClient({
  network: "testnet",
  baseUrl: "https://fullnode.testnet.sui.io:443",
});

let keypair: Ed25519Keypair | null = null;
function getSponsorKeypair(): Ed25519Keypair {
  if (!keypair) {
    const pk = process.env.SPONSOR_PRIVATE_KEY;
    if (!pk)
      throw new Error(
        "SPONSOR_PRIVATE_KEY not set — gas-station routes disabled",
      );
    keypair = Ed25519Keypair.fromSecretKey(pk);
  }
  return keypair;
}

const enoki = process.env.ENOKI_PRIVATE_API_KEY
  ? new EnokiClient({ apiKey: process.env.ENOKI_PRIVATE_API_KEY })
  : null;
const ENOKI_NETWORK = (process.env.ENOKI_NETWORK ?? "testnet") as
  | "testnet"
  | "mainnet"
  | "devnet";

const app = new Hono();
bootstrap();
const port = Number(process.env.PORT);

app.use("*", cors());

const requireApiKey = async (c: any, next: any) => {
  const apiKey = c.req.header("X-IWALLET-API-KEY");
  if (apiKey !== process.env.API_SECRET) {
    return c.json({ error: "Unauthorized Access" }, 401);
  }
  await next();
};
app.use("/sponsor/*", requireApiKey);
app.use("/agent/*", requireApiKey);

// ── all your existing routes stay exactly the same ──
app.post("/sponsor/setup", async (c: any) => {
  const { txBytes } = await c.req.json();
  let tx = Transaction.from(txBytes);
  const result = await sponsorAndExecute(tx, getSponsorKeypair(), client);
  return c.json({ success: true, digest: result.Transaction });
});

app.post("/agent/execute", async (c) => {
  const { txBytes, receipt } = await c.req.json();
  let tx = Transaction.from(txBytes);
  const result = await sponsorAndExecute(tx, getSponsorKeypair(), client);
  const blobId = await logTradeToMemwal(receipt);
  return c.json({
    digest: result.Transaction,
    walrusBlobId: blobId,
  });
});

app.post("/enoki/sponsor", async (c) => {
  if (!enoki)
    return c.json(
      { error: "Enoki not configured (set ENOKI_PRIVATE_API_KEY)" },
      503,
    );
  const {
    transactionKindBytes,
    sender,
    allowedMoveCallTargets,
    allowedAddresses,
  } = await c.req.json();
  if (!transactionKindBytes || !sender) {
    return c.json(
      { error: "transactionKindBytes and sender are required" },
      400,
    );
  }
  try {
    const resp = await enoki.createSponsoredTransaction({
      network: ENOKI_NETWORK,
      transactionKindBytes,
      sender,
      allowedMoveCallTargets,
      allowedAddresses,
    });
    return c.json(resp);
  } catch (e) {
    return c.json(
      { error: e instanceof Error ? e.message : "sponsor failed" },
      400,
    );
  }
});

app.post("/enoki/execute", async (c) => {
  if (!enoki) return c.json({ error: "Enoki not configured" }, 503);
  const { digest, signature } = await c.req.json();
  if (!digest || !signature)
    return c.json({ error: "digest and signature are required" }, 400);
  try {
    const resp = await enoki.executeSponsoredTransaction({ digest, signature });
    return c.json(resp);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const detail =
      (e as any)?.response?.data ??
      (e as any)?.body ??
      (e as any)?.cause ??
      null;
    console.error("[enoki/execute] ERROR:", msg);
    console.error("[enoki/execute] detail:", JSON.stringify(detail, null, 2));
    console.error("[enoki/execute] digest:", digest);
    console.error(
      "[enoki/execute] sig scheme byte (base64[0]):",
      signature.slice(0, 4),
    );
    return c.json({ error: msg, detail }, 400);
  }
});

app.post("/trades", async (c) => {
  if (c.req.header("X-IWALLET-API-KEY") !== process.env.API_SECRET) {
    return c.json({ error: "Unauthorized Access" }, 401);
  }
  const parsed = TradeSchema.safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: "Invalid trade", issues: parsed.error.issues }, 400);
  }
  return c.json({ ok: true, trade: addTrade(parsed.data) });
});

app.get("/trades", (c) => {
  const limit = Number(c.req.query("limit") ?? 50);
  return c.json({ trades: listTrades(limit) });
});

app.get("/trades/identity/:id", (c) => {
  const limit = Number(c.req.query("limit") ?? 50);
  return c.json({ trades: listTradesByIdentity(c.req.param("id"), limit) });
});

app.get("/health-check", (c) => {
  return c.json({ status: "ok" });
});

app.post("/v1/zklogin/salt", async (c) => {
  const { token } = await c.req.json();
  if (!token) return c.json({ error: "token required" }, 400);
  const [, payloadB64] = (token as string).split(".");
  let sub: string;
  try {
    const payload = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8"),
    );
    sub = payload.sub;
    if (!sub) throw new Error("no sub");
  } catch {
    return c.json({ error: "Invalid JWT" }, 400);
  }
  const secret =
    process.env.ZK_SALT_SECRET ?? process.env.API_SECRET ?? "dev-salt-key";
  const hmac = crypto.createHmac("sha256", secret).update(sub).digest();
  const salt = BigInt("0x" + hmac.slice(0, 16).toString("hex")).toString();
  return c.json({ salt });
});

app.post("/v1/zklogin/proof", async (c) => {
  const body = await c.req.json();
  const upstream = await fetch("https://prover-dev.mystenlabs.com/v1", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await upstream.json();
  if (!upstream.ok) {
    console.error("[zkLogin] prover error:", data);
    return c.json(data, upstream.status as any);
  }
  return c.json(data);
});

app.post("/v1/auth/zklogin/store", async (c) => {
  const body = await c.req.json();
  const {
    jwt,
    ephemeralPrivKey,
    maxEpoch,
    randomness,
    salt,
    address,
    zkProof,
  } = body;
  if (
    !jwt ||
    !ephemeralPrivKey ||
    !maxEpoch ||
    !randomness ||
    !salt ||
    !address ||
    !zkProof
  ) {
    return c.json({ error: "Missing required fields" }, 400);
  }
  const agentId = storeZkSession({
    jwt,
    ephemeralPrivKey,
    maxEpoch,
    randomness,
    salt,
    address,
    zkProof,
    storedAt: Date.now(),
  });
  console.log(`[zkLogin] Session stored for ${address} → agentId=${agentId}`);
  return c.json({ agentId, address });
});

app.get("/v1/auth/zklogin/session/:agentId", requireApiKey, (c) => {
  const session = getZkSession(c.req.param("agentId"));
  if (!session) return c.json({ error: "Session not found or expired" }, 404);
  return c.json(session);
});

app.post("/v1/zklogin/prepare-tx", async (c) => {
  const { txKindBytes, sender } = await c.req.json();
  if (!txKindBytes || !sender) {
    return c.json({ error: "txKindBytes and sender are required" }, 400);
  }
  try {
    const sponsor = getSponsorKeypair();
    const sponsorAddress = sponsor.getPublicKey().toSuiAddress();
    const tx = Transaction.fromKind(txKindBytes);
    tx.setSender(sender);
    tx.setGasOwner(sponsorAddress);
    tx.setGasBudget(10_000_000);
    const txBytes = await tx.build({ client: jsonClient as any });
    return c.json({ txBytes: toBase64(txBytes) });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[zklogin/prepare-tx]", msg);
    return c.json({ error: msg }, 500);
  }
});

app.post("/v1/zklogin/execute-sponsored", async (c) => {
  const { txBytes, userSignature } = await c.req.json();
  if (!txBytes || !userSignature) {
    return c.json({ error: "txBytes and userSignature are required" }, 400);
  }
  try {
    const sponsor = getSponsorKeypair();
    const { signature: sponsorSig } = await sponsor.signTransaction(
      fromBase64(txBytes),
    );
    const result = await jsonClient.executeTransactionBlock({
      transactionBlock: txBytes,
      signature: [userSignature, sponsorSig],
      options: { showObjectChanges: true, showEffects: true },
    });
    console.log("[zklogin/execute-sponsored] digest:", result.digest);
    return c.json(result);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[zklogin/execute-sponsored]", msg);
    return c.json({ error: msg }, 500);
  }
});

app.route("/v1/agent", agent);

// ── CRITICAL FIX: create raw HTTP server so Socket.IO can attach ──
const listener = getRequestListener(app.fetch); // ← .fetch
const httpServer = createServer(listener);

httpServer.listen(port, async () => {
  console.log(`🚀 Gas Station API booting up...`);
  console.log(`📡 Listening on http://localhost:${port}`);
  try {
    await run();
  } catch {
    console.dir();
  }
});

// Attach Socket.IO to the raw HTTP server
initSocket(httpServer);
