import dotenv from "dotenv";
import { Transaction } from "@mysten/sui/transactions";

import {
  PACKAGE_ID,
  SUIN_PARENT_NFT_ID,
  VK_BYTES_HEX,
} from "../utils/platform_constant.ts";
import { createLeafSubname, getNameRecord } from "../suins.ts";

import { verificationKeyToBytes } from "./vk.ts";
import { generateAgentIdentity } from "../utils/zk.ts";
import * as path from "node:path";
import { jsonClient } from "../lib/sui_client.ts";
import { toBase64 } from "@mysten/sui/utils";
import { getDb, saveWitness, updateWitness } from "../lib/db.ts";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import type { AgentConfig } from "../types/agent.ts";
import { processTasks } from "./orchestrator.ts";
import { semanticRouter } from "./router.ts";
import type { Db } from "mongodb";

const platformKeypair = Ed25519Keypair.fromSecretKey(process.env.PK!);

dotenv.config();

export class AgentService {
  packageId: string = PACKAGE_ID;

  _db(): Db {
    return getDb();
  }

  async buildCreateAgentTx(name: string, sender: string) {
    try {
      console.log(`🤖 Building Agent creation PTB for: ${name}...`);
      const { secret, identityHash } = await generateAgentIdentity();
      console.log(`🔑 WARNING: Save this Agent Secret! -> ${secret}`);

      const vkPath = path.resolve(
        process.cwd(),
        "../circuits/verification_key.json",
      );
      const vkBytes = verificationKeyToBytes(vkPath);

      const createTX = new Transaction();
      createTX.moveCall({
        package: this.packageId,
        module: "prototype",
        function: "create_iidentity",
        typeArguments: ["0x2::sui::SUI"],
        arguments: [
          createTX.pure.string(name),
          createTX.pure.vector("u8", identityHash),
          createTX.pure.vector("u8", vkBytes),
        ],
      });

      createTX.setSender(sender);
      const bytes = await createTX.build({ client: jsonClient });
      const createTxBytes = toBase64(bytes);

      return {
        createIIdentityByte: createTxBytes,
      };
    } catch (e) {
      console.error("❌ Failed to build agent tx:", e);
      throw e;
    }
  }

  async createAgentName(name: string, identityAddress: string) {
    const nameExist = await this.getNameRecord(name);
    if (nameExist) {
      return { message: "Name record already exists" };
    }
    const reformedName = name.endsWith("iwallet.sui")
      ? name
      : `${name}.iwallet.sui`;

    const suinsTx = new Transaction();
    await createLeafSubname(
      reformedName,
      SUIN_PARENT_NFT_ID,
      identityAddress,
      suinsTx,
    );
    suinsTx.setSender(platformKeypair.toSuiAddress());
    const res = await jsonClient.signAndExecuteTransaction({
      signer: platformKeypair,
      transaction: suinsTx,
    });

    return { name: reformedName, digest: res.digest };
  }

  async getNameRecord(name: string) {
    const reformedName = name.endsWith(".iwallet.sui")
      ? name
      : `${name}.iwallet.sui`;
    try {
      return await getNameRecord(reformedName);
    } catch (error: any) {
      if (error?.message?.includes("does not exist")) {
        return null;
      }
      throw new Error("Failed to get name record: " + error);
    }
  }

  async generateAgentIdentity() {
    const { secret, identityHash } = await generateAgentIdentity();
    const identityHashHex = Buffer.from(identityHash).toString("hex");
    await saveWitness({ identityHash: identityHashHex, secret });
    return { identityHash: identityHashHex };
  }

  async identityLink(identityHash: string, objectId: string, owner: string) {
    await updateWitness({ identityHash, objectId, owner });
    return { success: true };
  }

  async linkAgent(b: { objectId: string; agent: AgentConfig }) {
    await this._db()
      .collection("witnesses")
      .updateOne({ objectId: b.objectId }, { $set: { agent: b.agent } });
  }

  async executeAgentPrompt(
    prompt: string,
    iWalletId: string,
    identityHash: string,
  ) {
    const rec = await this._db().collection("witnesses").findOne({
      objectId: iWalletId,
    });

    if (!rec?.agent) throw new Error("No agent linked to this iWallet");
    if (rec.agent.status !== "active") throw new Error("Agent is paused");

    const taskResult = await semanticRouter(prompt, iWalletId);

    if (!taskResult.tasks?.length) {
      return {
        message: taskResult.reply ?? "How can I help with your wallet?",
        execution_plan: [],
        results: [],
        requires_confirmation: false,
      };
    }

    // The iWallet OBJECT holds the funds — query coins owned by this objectId
    // const walletAddress = rec.objectId as string;
    if (!iWalletId) throw new Error("iWallet has no objectId");

    const rawResults = await processTasks(
      prompt,
      taskResult.tasks,
      iWalletId,
      // walletAddress, // ← iWallet object ID (the actual coin holder)
      rec.agent,
    );

    const execution_plan = rawResults
      .filter((r: any) => r.functionName)
      .map((r: any) => r.functionName);

    const txExecuted = rawResults.find((r: any) => r.status === "TX_EXECUTED");

    const results = rawResults.map((r: any) => ({
      agent: rec.agent.model ?? "kimi",
      status:
        r.status === "COMPLETE" || r.status === "TX_EXECUTED"
          ? ("success" as const)
          : ("error" as const),
      result:
        r.status === "TX_EXECUTED"
          ? `Transaction executed: ${r.digest}`
          : r.status === "COMPLETE"
            ? r.content
            : (r.result ?? r.content ?? "Executed"),
    }));

    const message = this.buildSummary(prompt, rawResults, txExecuted);

    return {
      message,
      execution_plan,
      results,
      requires_confirmation: false,
    };
  }

  private buildSummary(
    prompt: string,
    rawResults: any[],
    txExecuted?: any,
  ): string {
    const tools = rawResults.filter((r: any) => r.status === "EXECUTED");

    if (txExecuted) {
      return `Done. Transaction submitted: ${txExecuted.digest.slice(0, 16)}…`;
    }

    if (tools.length > 0) {
      const last = tools[tools.length - 1];
      if (last.result?.status === "staged_in_ptb") {
        return `Staged ${last.functionName} in the transaction block.`;
      }
      return `Completed ${tools.length} step(s) successfully.`;
    }

    const completed = rawResults.find((r: any) => r.status === "COMPLETE");
    if (completed?.content) {
      return completed.content;
    }

    return "Request processed.";
  }
}
