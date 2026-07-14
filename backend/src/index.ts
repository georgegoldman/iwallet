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
import { run, getDb } from "./lib/db.ts";
import { bootstrap } from "./agent/bootstrap.ts";
import { migrate } from "./migration/controller.ts";
import { Resend } from "resend";

dotenv.config();

const resend = new Resend(process.env.RESEND_API_KEY);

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

app.get("/health-check", (c) => {
  return c.json({ status: "ok" });
});

app.post("/waitlist", async (c) => {
  try {
    const { email } = await c.req.json();
    if (!email) return c.json({ error: "Email is required" }, 400);

    const db = getDb();
    const existing = await db.collection("waitlist").findOne({ email });
    if (existing) {
      return c.json({ error: "Email already registered" }, 400);
    }

    await db.collection("waitlist").insertOne({ email, createdAt: new Date() });

    if (process.env.RESEND_API_KEY) {
      const { data, error } = await resend.emails.send({
        from: "iWallet <onboarding@resend.dev>",
        to: email,
        subject: "Welcome to the iWallet Waitlist!",
        html: "<p>Thank you for joining the iWallet waitlist. We will notify you when we are ready for launch.</p>",
      });
      if (error) {
        console.error("Resend Delivery Failed:", error);
        return c.json({ error: error.message || "Resend Delivery Failed" }, 500);
      } else {
        console.log("Resend Email Sent:", data);
      }
    }

    return c.json({ success: true });
  } catch (err: any) {
    console.error("Waitlist error:", err);
    return c.json({ error: "Internal server error" }, 500);
  }
});

app.route("/v1/agent", agent);
app.route("/api", migrate);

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
