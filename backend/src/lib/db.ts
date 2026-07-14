import { MongoClient, ServerApiVersion, Db } from "mongodb";
import { MONGODB_URI } from "../utils/platform_constant.ts";
import crypto from "node:crypto";

const KEY = Buffer.from(process.env.WITNESS_ENCRYPTION_KEY!, "hex");

const client = new MongoClient(MONGODB_URI, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

let db: Db;

export async function run() {
  await client.connect();
  await client.db("admin").command({ ping: 1 });
  db = client.db("iwallet");
  console.log("Pinged your deployment. You successfully connected to MongoDB!");
}

export function getDb(): Db {
  if (!db) throw new Error("DB not initialized — call run() first");
  return db;
}

process.on("SIGINT", async () => {
  await client.close();
  process.exit(0);
});

function encrypt(plain: string) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", KEY, iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return {
    ct: ct.toString("hex"),
    iv: iv.toString("hex"),
    tag: cipher.getAuthTag().toString("hex"),
  };
}

function decrypt(enc: { ct: string; iv: string; tag: string }) {
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    KEY,
    Buffer.from(enc.iv, "hex"),
  );
  decipher.setAuthTag(Buffer.from(enc.tag, "hex"));
  return Buffer.concat([
    decipher.update(Buffer.from(enc.ct, "hex")),
    decipher.final(),
  ]).toString("utf8");
}

// ── Identity Hash: deterministic from secret ──
export async function getWitnessIdentityHash(
  iWalletId: string,
): Promise<string> {
  const secret = await getWitnessSecret(iWalletId);
  // Same hash method you used when creating the witness
  return crypto.createHash("sha256").update(secret).digest("hex");
}

// ── store API ──
export async function saveWitness(args: {
  identityHash: string;
  secret: string;
}) {
  await db.collection("witnesses").insertOne({
    identityHash: args.identityHash,
    secret: encrypt(args.secret),
    objectId: null,
    owner: null,
    createdAt: new Date(),
  });
}

export async function updateWitness(args: {
  identityHash: string;
  objectId: string;
  owner: string;
}) {
  await db
    .collection("witnesses")
    .updateOne(
      { identityHash: args.identityHash },
      { $set: { objectId: args.objectId, owner: args.owner } },
    );
}

export async function getWitnessSecret(idOrObject: string): Promise<string> {
  const rec = await db.collection("witnesses").findOne({
    $or: [{ identityHash: idOrObject }, { objectId: idOrObject }, { v2ObjectId: idOrObject }],
  });
  if (!rec) throw new Error("witness not found");
  console.log("rec.secret:", rec.secret); // ← what shape is it?
  const out = decrypt(rec.secret);
  console.log("decrypted:", out); // ← is it the decimal secret?
  return out;
}
