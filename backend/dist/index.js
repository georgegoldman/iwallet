var __defProp = Object.defineProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// src/index.ts
import crypto6 from "crypto";
import { Hono as Hono2 } from "hono";
import { getRequestListener } from "@hono/node-server";
import { cors } from "hono/cors";
import { createServer } from "http";

// src/socket.ts
import { Server } from "socket.io";
var io = null;
function initSocket(server) {
  io = new Server(server, {
    cors: { origin: "*" }
    // or your frontend origin, e.g. "http://localhost:3000"
  });
  io.on("connection", (socket) => {
    socket.on("join", (room) => socket.join(room));
  });
  return io;
}
function emitAgentEvent(room, ev) {
  io?.to(room).emit("agent:event", ev);
}

// src/sponsor.ts
import "@mysten/sui/grpc";
import "@mysten/sui/transactions";
import "@mysten/sui/keypairs/ed25519";
import "@mysten/sui/cryptography";
async function sponsorAndExecute(tx, signer, client4) {
  return await signer.signAndExecuteTransaction({
    transaction: tx,
    client: client4
  });
}

// src/logger.ts
import { MemWal } from "@mysten-incubation/memwal";
var client = null;
function getClient() {
  const KEY2 = process.env.MEMWAL_KEY;
  const ACCOUNT = process.env.MEMWAL_ACCOUNT_ID;
  const SERVER = process.env.MEMWAL_SERVER_URL ?? "https://relayer.staging.memwal.ai";
  const NAMESPACE = process.env.MEMWAL_NAMESPACE ?? "iwallet-agent";
  if (!KEY2 || !ACCOUNT) {
    console.warn("[MemWal] Missing MEMWAL_KEY or MEMWAL_ACCOUNT_ID in .env");
    return null;
  }
  if (!client) {
    client = MemWal.create({
      key: KEY2,
      accountId: ACCOUNT,
      serverUrl: SERVER,
      namespace: NAMESPACE
    });
  }
  return client;
}
async function logTradeToMemwal(receipt) {
  const c = getClient();
  if (!c) return false;
  console.log(`[MemWal] Sealing memory for Tx: ${receipt.sui_tx_digest}...`);
  const sportContext = receipt.metadata ? `${receipt.metadata.home} vs ${receipt.metadata.away} (${receipt.metadata.sport}) at odds ${receipt.metadata.odds}` : `Market ${receipt.target}`;
  const memoryText = `AGENT_ID: ${receipt.agent_id} | ACTION: Placed ${receipt.action_type.toUpperCase()} on ${sportContext}. STAKE: ${receipt.amount} SUI. REASONING: ${receipt.rationale} ON_CHAIN_DIGEST: ${receipt.sui_tx_digest} | TIMESTAMP: ${receipt.timestamp}`;
  try {
    await c.remember(memoryText);
    console.log(`[MemWal] Audit trail successfully sealed in agent memory.`);
    return true;
  } catch (error) {
    console.error(
      "[MemWal] Error connecting to MemWal storage:",
      error.message
    );
    return false;
  }
}

// src/trades.ts
import { z } from "zod";
var TradeSchema = z.object({
  identityId: z.string(),
  agentName: z.string().optional(),
  owner: z.string().optional(),
  pool: z.string(),
  side: z.enum(["ask", "bid"]),
  price: z.number(),
  quantity: z.number(),
  amountMist: z.string().optional(),
  midPrice: z.number().nullable().optional(),
  withdrawDigest: z.string().optional(),
  orderDigest: z.string().optional(),
  status: z.enum(["success", "rejected", "failed"]),
  /** Contract abort code / human reason when not success (e.g. EBudgetExceeded). */
  reason: z.string().optional(),
  rationale: z.string().optional(),
  memoriesUsed: z.number().optional()
});
var MAX = 200;
var buffer = [];
function addTrade(input) {
  const rec = {
    ...input,
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    ts: Date.now()
  };
  buffer.unshift(rec);
  if (buffer.length > MAX) buffer.length = MAX;
  return rec;
}
function listTrades(limit = 50) {
  return buffer.slice(0, Math.max(0, Math.min(limit, MAX)));
}
function listTradesByIdentity(identityId, limit = 50) {
  return buffer.filter((t) => t.identityId === identityId).slice(0, limit);
}

// src/index.ts
import { Transaction as Transaction7 } from "@mysten/sui/transactions";
import { fromBase64, toBase64 as toBase642 } from "@mysten/sui/utils";
import { SuiGrpcClient as SuiGrpcClient3 } from "@mysten/sui/grpc";
import { Ed25519Keypair as Ed25519Keypair8 } from "@mysten/sui/keypairs/ed25519";

// src/lib/sui_client.ts
import { SuiJsonRpcClient } from "@mysten/sui/jsonRpc";
import { SuiGrpcClient as SuiGrpcClient2 } from "@mysten/sui/grpc";
import { suins } from "@mysten/suins";
import { deepbook } from "@mysten/deepbook-v3";
import { Ed25519Keypair as Ed25519Keypair2 } from "@mysten/sui/keypairs/ed25519";
import dotenv from "dotenv";
dotenv.config();
var _pk = process.env.PK;
var _keypair = _pk ? Ed25519Keypair2.fromSecretKey(_pk) : null;
var _agentAddress = _keypair ? _keypair.getPublicKey().toSuiAddress().toString() : "0x0000000000000000000000000000000000000000000000000000000000000000";
var jsonClient = new SuiJsonRpcClient({
  url: "https://fullnode.testnet.sui.io:443",
  network: "testnet"
}).$extend(suins());
var grpcClient = new SuiGrpcClient2({
  network: "testnet",
  baseUrl: "https://fullnode.testnet.sui.io:443"
}).$extend(
  deepbook({
    address: _agentAddress,
    balanceManagers: {}
  })
);

// src/index.ts
import { EnokiClient } from "@mysten/enoki";
import dotenv6 from "dotenv";

// src/agent/controller.ts
import { Hono } from "hono";

// src/agent/service.ts
import dotenv5 from "dotenv";
import { Transaction as Transaction6 } from "@mysten/sui/transactions";

// src/utils/platform_constant.ts
import dotenv2 from "dotenv";
dotenv2.config();
var SUIN_PARENT_NFT_ID = process.env.SUINS_ADDRESS;
var PACKAGE_ID = process.env.PACKAGE_ID;
var MONGODB_URI = process.env.MONGODB_URI;

// src/suins.ts
import "@mysten/sui/transactions";
import { SuinsTransaction as SuinsTransaction2 } from "@mysten/suins";
import { Ed25519Keypair as Ed25519Keypair3 } from "@mysten/sui/keypairs/ed25519";
import dotenv3 from "dotenv";
dotenv3.config();
var _keypair2 = process.env.PK ? Ed25519Keypair3.fromSecretKey(process.env.PK) : null;
async function createLeafSubname(name, parentNftId, targetAddress, transaction) {
  const suinsTransaction = new SuinsTransaction2(jsonClient.suins, transaction);
  const normalizedName = name.endsWith(".iwallet.sui") ? name : name + ".iwallet.sui";
  suinsTransaction.createLeafSubName({
    parentNft: parentNftId,
    name: normalizedName,
    targetAddress
  });
  return transaction;
}
async function getNameRecord(name) {
  try {
    const nameRecord = await jsonClient.suins.getNameRecord(name);
    return nameRecord;
  } catch (error) {
    throw new Error("Failed to get name record: " + error);
  }
}

// src/agent/vk.ts
import { readFileSync } from "fs";
var Q = 21888242871839275222246405745257275088696311157297823662689037894645226208583n;
var Q_HALF = (Q - 1n) / 2n;
function fpIsNeg(y) {
  return y > Q_HALF;
}
function fp2IsNeg(c0, c1) {
  if (c1 === 0n) return fpIsNeg(c0);
  return fpIsNeg(c1);
}
function fieldToBytes32LE(x) {
  const out = new Uint8Array(32);
  let v = (x % Q + Q) % Q;
  for (let i = 0; i < 32; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}
function g1Compressed(p) {
  const x = BigInt(p[0]);
  const y = BigInt(p[1]);
  const out = fieldToBytes32LE(x);
  if (fpIsNeg(y)) out[31] |= 128;
  return out;
}
function g2Compressed(p) {
  const out = new Uint8Array(64);
  out.set(fieldToBytes32LE(BigInt(p[0][0])), 0);
  out.set(fieldToBytes32LE(BigInt(p[0][1])), 32);
  if (fp2IsNeg(BigInt(p[1][0]), BigInt(p[1][1]))) out[63] |= 128;
  return out;
}
function u64LE(n) {
  const out = new Uint8Array(8);
  let v = BigInt(n);
  for (let i = 0; i < 8; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}
function verificationKeyToBytes(vkJsonPath) {
  const vk = JSON.parse(readFileSync(vkJsonPath, "utf8"));
  if (vk.protocol !== "groth16" || vk.curve !== "bn128") {
    throw new Error(
      `[vk] expected groth16/bn128, got ${vk.protocol}/${vk.curve}`
    );
  }
  const parts = [
    g1Compressed(vk.vk_alpha_1),
    g2Compressed(vk.vk_beta_2),
    g2Compressed(vk.vk_gamma_2),
    g2Compressed(vk.vk_delta_2),
    u64LE(vk.IC.length)
  ];
  for (const ic of vk.IC) parts.push(g1Compressed(ic));
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}
function serializeProofToLE(proof) {
  const a = g1Compressed(proof.pi_a);
  const b = g2Compressed(proof.pi_b);
  const c = g1Compressed(proof.pi_c);
  const out = new Uint8Array(128);
  out.set(a, 0);
  out.set(b, 32);
  out.set(c, 96);
  return out;
}

// src/utils/zk.ts
import path from "path";
import * as crypto3 from "crypto";
import { buildPoseidon } from "circomlibjs";
import * as snarkjs from "snarkjs";

// ../../../node_modules/@noble/hashes/esm/_u64.js
var U32_MASK64 = /* @__PURE__ */ BigInt(2 ** 32 - 1);
var _32n = /* @__PURE__ */ BigInt(32);
function fromBig(n, le = false) {
  if (le)
    return { h: Number(n & U32_MASK64), l: Number(n >> _32n & U32_MASK64) };
  return { h: Number(n >> _32n & U32_MASK64) | 0, l: Number(n & U32_MASK64) | 0 };
}
function split(lst, le = false) {
  const len = lst.length;
  let Ah = new Uint32Array(len);
  let Al = new Uint32Array(len);
  for (let i = 0; i < len; i++) {
    const { h, l } = fromBig(lst[i], le);
    [Ah[i], Al[i]] = [h, l];
  }
  return [Ah, Al];
}
var rotlSH = (h, l, s) => h << s | l >>> 32 - s;
var rotlSL = (h, l, s) => l << s | h >>> 32 - s;
var rotlBH = (h, l, s) => l << s - 32 | h >>> 64 - s;
var rotlBL = (h, l, s) => h << s - 32 | l >>> 64 - s;

// ../../../node_modules/@noble/hashes/esm/utils.js
function isBytes(a) {
  return a instanceof Uint8Array || ArrayBuffer.isView(a) && a.constructor.name === "Uint8Array";
}
function anumber(n) {
  if (!Number.isSafeInteger(n) || n < 0)
    throw new Error("positive integer expected, got " + n);
}
function abytes(b, ...lengths) {
  if (!isBytes(b))
    throw new Error("Uint8Array expected");
  if (lengths.length > 0 && !lengths.includes(b.length))
    throw new Error("Uint8Array expected of length " + lengths + ", got length=" + b.length);
}
function aexists(instance, checkFinished = true) {
  if (instance.destroyed)
    throw new Error("Hash instance has been destroyed");
  if (checkFinished && instance.finished)
    throw new Error("Hash#digest() has already been called");
}
function aoutput(out, instance) {
  abytes(out);
  const min = instance.outputLen;
  if (out.length < min) {
    throw new Error("digestInto() expects output buffer of length at least " + min);
  }
}
function u32(arr) {
  return new Uint32Array(arr.buffer, arr.byteOffset, Math.floor(arr.byteLength / 4));
}
function clean(...arrays) {
  for (let i = 0; i < arrays.length; i++) {
    arrays[i].fill(0);
  }
}
var isLE = /* @__PURE__ */ (() => new Uint8Array(new Uint32Array([287454020]).buffer)[0] === 68)();
function byteSwap(word) {
  return word << 24 & 4278190080 | word << 8 & 16711680 | word >>> 8 & 65280 | word >>> 24 & 255;
}
function byteSwap32(arr) {
  for (let i = 0; i < arr.length; i++) {
    arr[i] = byteSwap(arr[i]);
  }
  return arr;
}
var swap32IfBE = isLE ? (u) => u : byteSwap32;
function utf8ToBytes(str) {
  if (typeof str !== "string")
    throw new Error("string expected");
  return new Uint8Array(new TextEncoder().encode(str));
}
function toBytes(data) {
  if (typeof data === "string")
    data = utf8ToBytes(data);
  abytes(data);
  return data;
}
var Hash = class {
};
function createHasher(hashCons) {
  const hashC = (msg) => hashCons().update(toBytes(msg)).digest();
  const tmp = hashCons();
  hashC.outputLen = tmp.outputLen;
  hashC.blockLen = tmp.blockLen;
  hashC.create = () => hashCons();
  return hashC;
}

// ../../../node_modules/@noble/hashes/esm/sha3.js
var _0n = BigInt(0);
var _1n = BigInt(1);
var _2n = BigInt(2);
var _7n = BigInt(7);
var _256n = BigInt(256);
var _0x71n = BigInt(113);
var SHA3_PI = [];
var SHA3_ROTL = [];
var _SHA3_IOTA = [];
for (let round = 0, R = _1n, x = 1, y = 0; round < 24; round++) {
  [x, y] = [y, (2 * x + 3 * y) % 5];
  SHA3_PI.push(2 * (5 * y + x));
  SHA3_ROTL.push((round + 1) * (round + 2) / 2 % 64);
  let t = _0n;
  for (let j = 0; j < 7; j++) {
    R = (R << _1n ^ (R >> _7n) * _0x71n) % _256n;
    if (R & _2n)
      t ^= _1n << (_1n << /* @__PURE__ */ BigInt(j)) - _1n;
  }
  _SHA3_IOTA.push(t);
}
var IOTAS = split(_SHA3_IOTA, true);
var SHA3_IOTA_H = IOTAS[0];
var SHA3_IOTA_L = IOTAS[1];
var rotlH = (h, l, s) => s > 32 ? rotlBH(h, l, s) : rotlSH(h, l, s);
var rotlL = (h, l, s) => s > 32 ? rotlBL(h, l, s) : rotlSL(h, l, s);
function keccakP(s, rounds = 24) {
  const B = new Uint32Array(5 * 2);
  for (let round = 24 - rounds; round < 24; round++) {
    for (let x = 0; x < 10; x++)
      B[x] = s[x] ^ s[x + 10] ^ s[x + 20] ^ s[x + 30] ^ s[x + 40];
    for (let x = 0; x < 10; x += 2) {
      const idx1 = (x + 8) % 10;
      const idx0 = (x + 2) % 10;
      const B0 = B[idx0];
      const B1 = B[idx0 + 1];
      const Th = rotlH(B0, B1, 1) ^ B[idx1];
      const Tl = rotlL(B0, B1, 1) ^ B[idx1 + 1];
      for (let y = 0; y < 50; y += 10) {
        s[x + y] ^= Th;
        s[x + y + 1] ^= Tl;
      }
    }
    let curH = s[2];
    let curL = s[3];
    for (let t = 0; t < 24; t++) {
      const shift = SHA3_ROTL[t];
      const Th = rotlH(curH, curL, shift);
      const Tl = rotlL(curH, curL, shift);
      const PI = SHA3_PI[t];
      curH = s[PI];
      curL = s[PI + 1];
      s[PI] = Th;
      s[PI + 1] = Tl;
    }
    for (let y = 0; y < 50; y += 10) {
      for (let x = 0; x < 10; x++)
        B[x] = s[y + x];
      for (let x = 0; x < 10; x++)
        s[y + x] ^= ~B[(x + 2) % 10] & B[(x + 4) % 10];
    }
    s[0] ^= SHA3_IOTA_H[round];
    s[1] ^= SHA3_IOTA_L[round];
  }
  clean(B);
}
var Keccak = class _Keccak extends Hash {
  // NOTE: we accept arguments in bytes instead of bits here.
  constructor(blockLen, suffix, outputLen, enableXOF = false, rounds = 24) {
    super();
    this.pos = 0;
    this.posOut = 0;
    this.finished = false;
    this.destroyed = false;
    this.enableXOF = false;
    this.blockLen = blockLen;
    this.suffix = suffix;
    this.outputLen = outputLen;
    this.enableXOF = enableXOF;
    this.rounds = rounds;
    anumber(outputLen);
    if (!(0 < blockLen && blockLen < 200))
      throw new Error("only keccak-f1600 function is supported");
    this.state = new Uint8Array(200);
    this.state32 = u32(this.state);
  }
  clone() {
    return this._cloneInto();
  }
  keccak() {
    swap32IfBE(this.state32);
    keccakP(this.state32, this.rounds);
    swap32IfBE(this.state32);
    this.posOut = 0;
    this.pos = 0;
  }
  update(data) {
    aexists(this);
    data = toBytes(data);
    abytes(data);
    const { blockLen, state } = this;
    const len = data.length;
    for (let pos = 0; pos < len; ) {
      const take = Math.min(blockLen - this.pos, len - pos);
      for (let i = 0; i < take; i++)
        state[this.pos++] ^= data[pos++];
      if (this.pos === blockLen)
        this.keccak();
    }
    return this;
  }
  finish() {
    if (this.finished)
      return;
    this.finished = true;
    const { state, suffix, pos, blockLen } = this;
    state[pos] ^= suffix;
    if ((suffix & 128) !== 0 && pos === blockLen - 1)
      this.keccak();
    state[blockLen - 1] ^= 128;
    this.keccak();
  }
  writeInto(out) {
    aexists(this, false);
    abytes(out);
    this.finish();
    const bufferOut = this.state;
    const { blockLen } = this;
    for (let pos = 0, len = out.length; pos < len; ) {
      if (this.posOut >= blockLen)
        this.keccak();
      const take = Math.min(blockLen - this.posOut, len - pos);
      out.set(bufferOut.subarray(this.posOut, this.posOut + take), pos);
      this.posOut += take;
      pos += take;
    }
    return out;
  }
  xofInto(out) {
    if (!this.enableXOF)
      throw new Error("XOF is not possible for this instance");
    return this.writeInto(out);
  }
  xof(bytes) {
    anumber(bytes);
    return this.xofInto(new Uint8Array(bytes));
  }
  digestInto(out) {
    aoutput(out, this);
    if (this.finished)
      throw new Error("digest() was already called");
    this.writeInto(out);
    this.destroy();
    return out;
  }
  digest() {
    return this.digestInto(new Uint8Array(this.outputLen));
  }
  destroy() {
    this.destroyed = true;
    clean(this.state);
  }
  _cloneInto(to) {
    const { blockLen, suffix, outputLen, rounds, enableXOF } = this;
    to || (to = new _Keccak(blockLen, suffix, outputLen, enableXOF, rounds));
    to.state32.set(this.state32);
    to.pos = this.pos;
    to.posOut = this.posOut;
    to.finished = this.finished;
    to.rounds = rounds;
    to.suffix = suffix;
    to.outputLen = outputLen;
    to.enableXOF = enableXOF;
    to.destroyed = this.destroyed;
    return to;
  }
};
var gen = (suffix, blockLen, outputLen) => createHasher(() => new Keccak(blockLen, suffix, outputLen));
var keccak_256 = /* @__PURE__ */ (() => gen(1, 136, 256 / 8))();

// src/lib/db.ts
import { MongoClient, ServerApiVersion } from "mongodb";
import crypto2 from "crypto";
var KEY = Buffer.from(process.env.WITNESS_ENCRYPTION_KEY, "hex");
var client2 = new MongoClient(MONGODB_URI, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true
  }
});
var db;
async function run() {
  await client2.connect();
  await client2.db("admin").command({ ping: 1 });
  db = client2.db("iwallet");
  console.log("Pinged your deployment. You successfully connected to MongoDB!");
}
function getDb() {
  if (!db) throw new Error("DB not initialized \u2014 call run() first");
  return db;
}
process.on("SIGINT", async () => {
  await client2.close();
  process.exit(0);
});
function encrypt(plain) {
  const iv = crypto2.randomBytes(12);
  const cipher = crypto2.createCipheriv("aes-256-gcm", KEY, iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return {
    ct: ct.toString("hex"),
    iv: iv.toString("hex"),
    tag: cipher.getAuthTag().toString("hex")
  };
}
function decrypt(enc) {
  const decipher = crypto2.createDecipheriv(
    "aes-256-gcm",
    KEY,
    Buffer.from(enc.iv, "hex")
  );
  decipher.setAuthTag(Buffer.from(enc.tag, "hex"));
  return Buffer.concat([
    decipher.update(Buffer.from(enc.ct, "hex")),
    decipher.final()
  ]).toString("utf8");
}
async function getWitnessIdentityHash(iWalletId) {
  const secret = await getWitnessSecret(iWalletId);
  return crypto2.createHash("sha256").update(secret).digest("hex");
}
async function saveWitness(args) {
  await db.collection("witnesses").insertOne({
    identityHash: args.identityHash,
    secret: encrypt(args.secret),
    objectId: null,
    owner: null,
    createdAt: /* @__PURE__ */ new Date()
  });
}
async function updateWitness(args) {
  await db.collection("witnesses").updateOne(
    { identityHash: args.identityHash },
    { $set: { objectId: args.objectId, owner: args.owner } }
  );
}
async function getWitnessSecret(idOrObject) {
  const rec = await db.collection("witnesses").findOne({
    $or: [{ identityHash: idOrObject }, { objectId: idOrObject }]
  });
  if (!rec) throw new Error("witness not found");
  console.log("rec.secret:", rec.secret);
  const out = decrypt(rec.secret);
  console.log("decrypted:", out);
  return out;
}

// src/utils/zk.ts
var CIRCUITS = process.env.CIRCUITS_DIR ?? path.join(process.cwd(), "circuits");
var WASM = path.join(CIRCUITS, "iwallet_js/iwallet.wasm");
var ZKEY = path.join(CIRCUITS, "iwallet_final.zkey");
function leToBigInt(b) {
  let v = 0n;
  for (let i = b.length - 1; i >= 0; i--) v = v << 8n | BigInt(b[i]);
  return v;
}
async function generateAgentIdentity() {
  const poseidon = await buildPoseidon();
  const secretBytes = crypto3.randomBytes(31);
  const secretBigInt = BigInt("0x" + secretBytes.toString("hex"));
  const hash = poseidon([secretBigInt]);
  const hashBigInt = poseidon.F.toObject(hash);
  const identityHash = new Uint8Array(32);
  let temp = hashBigInt;
  for (let i = 0; i < 32; i++) {
    identityHash[i] = Number(temp & 0xffn);
    temp >>= 8n;
  }
  return { secret: secretBigInt.toString(), identityHash };
}
function computeIntentHash(nonce, amount, recipient) {
  const amountLE = fieldToBytes32LE(amount).slice(0, 8);
  const recipient32 = Buffer.from(
    recipient.replace(/^0x/, "").padStart(64, "0"),
    "hex"
  );
  const data = Buffer.concat([
    Buffer.from(nonce),
    Buffer.from(amountLE),
    recipient32
  ]);
  const h = keccak_256(data);
  h[0] = h[0] & 31;
  h.reverse();
  return h;
}
async function generateWithdrawProof(opts) {
  const w = await getWitnessSecret(opts.identityRef);
  const poseidon = await buildPoseidon();
  const identityHashField = poseidon.F.toObject(poseidon([BigInt(w)]));
  const intentHashBytes = computeIntentHash(
    opts.nonce,
    opts.amount,
    opts.recipient
  );
  const input = {
    w,
    identity_hash: identityHashField.toString(),
    intent_hash: leToBigInt(intentHashBytes).toString()
  };
  const _p = await buildPoseidon();
  const recomputed = _p.F.toObject(_p([BigInt(w)])).toString();
  console.log("recomputed Poseidon(w):", recomputed);
  console.log("provided identity_hash:", input.identity_hash);
  console.log("match:", recomputed === input.identity_hash);
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    input,
    WASM,
    ZKEY
  );
  const publicInputsBytes = Buffer.concat(
    publicSignals.map((s) => Buffer.from(fieldToBytes32LE(BigInt(s))))
  );
  const proofBytes = serializeProofToLE(proof);
  return { proofBytes, publicInputsBytes, intentHashBytes };
}

// src/agent/service.ts
import * as path2 from "path";
import { toBase64 } from "@mysten/sui/utils";
import { Ed25519Keypair as Ed25519Keypair7 } from "@mysten/sui/keypairs/ed25519";

// src/tools/deepbook/schema.json
var schema_default = [
  {
    type: "function",
    name: "createBalanceManager",
    description: "Creates a new balance manager with the specified owner address. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        address: {
          type: "string",
          description: "The Sui wallet address of the owner for the new balance manager."
        }
      },
      required: ["address"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "depositIntoManager",
    description: "Deposits funds into a balance manager. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        managerKey: {
          type: "string",
          description: "The balance manager key to deposit into."
        },
        coinKey: {
          type: "string",
          description: "The coin key of the token to deposit."
        },
        amount: {
          type: "number",
          description: "The amount of tokens to deposit."
        }
      },
      required: ["managerKey", "coinKey", "amount"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "withdrawFund",
    description: "Withdraws funds from a balance manager. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        managerKey: {
          type: "string",
          description: "The balance manager key to withdraw from."
        },
        coinKey: {
          type: "string",
          description: "The coin key of the token to withdraw."
        },
        amount: {
          type: "number",
          description: "The amount to withdraw."
        }
      },
      required: ["managerKey", "coinKey", "amount"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "withdrawAllDeep",
    description: "Withdraws all funds of a specific coin type from a balance manager. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        managerKey: {
          type: "string",
          description: "The balance manager key."
        },
        coinKey: {
          type: "string",
          description: "The coin key to withdraw all of."
        }
      },
      required: ["managerKey", "coinKey"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "mintAndUseTradeCap",
    description: "Creates a trade capability for delegated trading on DeepBook.",
    parameters: {
      type: "object",
      properties: {
        managerKey: {
          type: "string",
          description: "The balance manager key."
        },
        traderAddress: {
          type: "string",
          description: "The trader's address to delegate to."
        }
      },
      required: ["managerKey", "traderAddress"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "mintDepositCap",
    description: "Mints a deposit capability for a balance manager. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        managerKey: {
          type: "string",
          description: "The balance manager key to mint the deposit cap for."
        },
        recipient: {
          type: "string",
          description: "The recipient address for the deposit cap."
        }
      },
      required: ["managerKey", "recipient"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "account",
    description: "Retrieves account information for a BalanceManager in a specific pool.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key to query."
        },
        balanceManagerKey: {
          type: "string",
          description: "The balance manager key defined in the SDK."
        }
      },
      required: ["poolKey", "balanceManagerKey"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "accountOpenOrders",
    description: "Retrieves open order IDs for a balance manager in a specific pool.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key to query."
        },
        managerKey: {
          type: "string",
          description: "The balance manager key to query."
        }
      },
      required: ["poolKey", "managerKey"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "checkManagerBalance",
    description: "Checks the balance of a specific coin in a balance manager.",
    parameters: {
      type: "object",
      properties: {
        managerKey: {
          type: "string",
          description: "The balance manager key to query."
        },
        coinKey: {
          type: "string",
          description: "The coin key to check the balance of."
        }
      },
      required: ["managerKey", "coinKey"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "getOrder",
    description: "Retrieves information for a specific order.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key to query."
        },
        orderId: {
          type: "string",
          description: "The order ID to query."
        }
      },
      required: ["poolKey", "orderId"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "getQuantityOut",
    description: "Retrieves the output quantities for a given base or quote quantity.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key to query."
        },
        baseQuantity: {
          type: "number",
          description: "The base quantity to convert. Set to 0 if using quote quantity."
        },
        quoteQuantity: {
          type: "number",
          description: "The quote quantity to convert. Set to 0 if using base quantity."
        }
      },
      required: ["poolKey", "baseQuantity", "quoteQuantity"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "getLevel2Range",
    description: "Retrieves level 2 order book data within a price range.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key to query."
        },
        priceLow: {
          type: "number",
          description: "The lower bound of the price range."
        },
        priceHigh: {
          type: "number",
          description: "The upper bound of the price range."
        },
        isBid: {
          type: "boolean",
          description: "If true, gets bid orders; otherwise gets ask orders."
        }
      },
      required: ["poolKey", "priceLow", "priceHigh", "isBid"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "getLevel2TicksFromMid",
    description: "Retrieves level 2 order book ticks from the mid-price.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key to query."
        },
        ticks: {
          type: "number",
          description: "The number of ticks from mid-price."
        }
      },
      required: ["poolKey", "ticks"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "lockedBalance",
    description: "Retrieves the locked balance of a BalanceManager in a pool.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key to query."
        },
        balanceManagerKey: {
          type: "string",
          description: "The balance manager key."
        }
      },
      required: ["poolKey", "balanceManagerKey"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "poolTradeParams",
    description: "Retrieves trade parameters for a pool (takerFee, makerFee, stakeRequired).",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key to query."
        }
      },
      required: ["poolKey"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "vaultBalances",
    description: "Retrieves vault balances for a pool.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key to query."
        }
      },
      required: ["poolKey"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "getPoolIdByAssets",
    description: "Retrieves the pool ID for given base and quote asset types.",
    parameters: {
      type: "object",
      properties: {
        baseType: {
          type: "string",
          description: "The base asset type."
        },
        quoteType: {
          type: "string",
          description: "The quote asset type."
        }
      },
      required: ["baseType", "quoteType"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "midPrice",
    description: "Retrieves the mid-price for a pool.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key to query."
        }
      },
      required: ["poolKey"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "whitelisted",
    description: "Checks if a pool is whitelisted.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key to query."
        }
      },
      required: ["poolKey"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "poolBookParams",
    description: "Retrieves book parameters for a pool (tick size, lot size, min size).",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key to query."
        }
      },
      required: ["poolKey"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "getOrders",
    description: "Retrieves multiple orders from a pool.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key to query."
        },
        orderIds: {
          type: "array",
          items: {
            type: "string"
          },
          description: "Array of order IDs to retrieve."
        }
      },
      required: ["poolKey", "orderIds"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "getPoolDeepPrice",
    description: "Retrieves the DEEP price conversion for a pool.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key to query."
        }
      },
      required: ["poolKey"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "addDeepPricePoint",
    description: "Adds a DEEP price point for a target pool using a reference pool. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        targetPoolKey: {
          type: "string",
          description: "The target pool key."
        },
        referencePoolKey: {
          type: "string",
          description: "The reference pool key."
        }
      },
      required: ["targetPoolKey", "referencePoolKey"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "updatePoolAllowedVersions",
    description: "Updates allowed package versions for a pool. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key to update."
        }
      },
      required: ["poolKey"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "createPermissionlessPool",
    description: "Creates a new permissionless pool. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        baseCoinKey: {
          type: "string",
          description: "The base coin key."
        },
        quoteCoinKey: {
          type: "string",
          description: "The quote coin key."
        },
        tickSize: {
          type: "number",
          description: "The tick size."
        },
        lotSize: {
          type: "number",
          description: "The lot size."
        },
        minSize: {
          type: "number",
          description: "The minimum order size."
        },
        deepCoin: {
          type: "string",
          description: "Optional DEEP token payment argument."
        }
      },
      required: [
        "baseCoinKey",
        "quoteCoinKey",
        "tickSize",
        "lotSize",
        "minSize"
      ],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "getBalanceManagerIds",
    description: "Retrieves all balance manager IDs for a specific owner address.",
    parameters: {
      type: "object",
      properties: {
        owner: {
          type: "string",
          description: "The owner address."
        }
      },
      required: ["owner"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "mintReferral",
    description: "Creates a new referral for a pool with a specified fee multiplier. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key."
        },
        multiplier: {
          type: "number",
          description: "The referral multiplier (e.g., 0.1 for 10%)."
        }
      },
      required: ["poolKey", "multiplier"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "updateReferralMultiplier",
    description: "Updates the multiplier for an existing referral. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key."
        },
        referral: {
          type: "string",
          description: "The referral ID."
        },
        multiplier: {
          type: "number",
          description: "The new referral multiplier (e.g., 0.1 for 10%)."
        }
      },
      required: ["poolKey", "referral", "multiplier"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "claimReferralRewards",
    description: "Claims accumulated referral fees. Returns baseRewards, quoteRewards, and deepRewards. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key."
        },
        referral: {
          type: "string",
          description: "The referral ID."
        }
      },
      required: ["poolKey", "referral"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "getReferralBalances",
    description: "Retrieves referral balances for a given pool and referral.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key."
        },
        referral: {
          type: "string",
          description: "The referral ID."
        }
      },
      required: ["poolKey", "referral"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "placeLimitOrder",
    description: "Places a limit order on DeepBook. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key (e.g., SUI_USDC)."
        },
        balanceManagerKey: {
          type: "string",
          description: "The balance manager key."
        },
        clientOrderId: {
          type: "string",
          description: "A unique client order ID. Generate a UUID if not provided by the user."
        },
        price: {
          type: "number",
          description: "The limit price of the order. Use midPrice if the user wants market price."
        },
        quantity: {
          type: "number",
          description: "The quantity to buy or sell."
        },
        isBid: {
          type: "boolean",
          description: "True for a buy order (bid), false for a sell order (ask)."
        },
        expiration: {
          type: "number",
          description: "Expiration timestamp. Default to 24 hours from now if not specified."
        },
        orderType: {
          type: "string",
          enum: [
            "NO_RESTRICTION",
            "IMMEDIATE_OR_CANCEL",
            "FILL_OR_KILL",
            "POST_ONLY"
          ],
          description: "The order type. Default to NO_RESTRICTION if not specified."
        },
        selfMatchingOption: {
          type: "string",
          enum: ["SELF_MATCHING_ALLOWED", "CANCEL_TAKER", "CANCEL_MAKER"],
          description: "Self-matching behavior. Default to SELF_MATCHING_ALLOWED if not specified."
        },
        payWithDeep: {
          type: "boolean",
          description: "Whether to pay fees with DEEP. Default to true if not specified."
        }
      },
      required: [
        "poolKey",
        "balanceManagerKey",
        "clientOrderId",
        "price",
        "quantity",
        "isBid",
        "expiration",
        "orderType",
        "selfMatchingOption",
        "payWithDeep"
      ],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "placeMarketOrder",
    description: "Places a market order on DeepBook. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key."
        },
        balanceManagerKey: {
          type: "string",
          description: "The balance manager key."
        },
        clientOrderId: {
          type: "string",
          description: "A unique client order ID. Generate a UUID if not provided."
        },
        quantity: {
          type: "number",
          description: "The quantity to buy or sell."
        },
        isBid: {
          type: "boolean",
          description: "True for a buy order, false for a sell order."
        },
        selfMatchingOption: {
          type: "string",
          enum: ["SELF_MATCHING_ALLOWED", "CANCEL_TAKER", "CANCEL_MAKER"],
          description: "Self-matching behavior. Default to SELF_MATCHING_ALLOWED."
        },
        payWithDeep: {
          type: "boolean",
          description: "Whether to pay fees with DEEP. Default to true."
        }
      },
      required: [
        "poolKey",
        "balanceManagerKey",
        "clientOrderId",
        "quantity",
        "isBid",
        "selfMatchingOption",
        "payWithDeep"
      ],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "cancelOrder",
    description: "Cancels an existing order. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key."
        },
        balanceManagerKey: {
          type: "string",
          description: "The balance manager key."
        },
        orderId: {
          type: "string",
          description: "The order ID to cancel."
        }
      },
      required: ["poolKey", "balanceManagerKey", "orderId"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "cancelOrders",
    description: "Cancels multiple orders atomically. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key."
        },
        balanceManagerKey: {
          type: "string",
          description: "The balance manager key."
        },
        orderIds: {
          type: "array",
          items: {
            type: "string"
          },
          description: "Array of order IDs to cancel."
        }
      },
      required: ["poolKey", "balanceManagerKey", "orderIds"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "cancelAllOrders",
    description: "Cancels all orders for a balance manager in a pool. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key."
        },
        balanceManagerKey: {
          type: "string",
          description: "The balance manager key."
        }
      },
      required: ["poolKey", "balanceManagerKey"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "modifyOrder",
    description: "Modifies an existing order by changing its quantity. The new quantity must be less than the original and more than the filled quantity. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key."
        },
        balanceManagerKey: {
          type: "string",
          description: "The balance manager key."
        },
        orderId: {
          type: "string",
          description: "The order ID to modify."
        },
        newQuantity: {
          type: "number",
          description: "The new quantity for the order."
        }
      },
      required: ["poolKey", "balanceManagerKey", "orderId", "newQuantity"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "withdrawSettledAmounts",
    description: "Withdraws all settled amounts for a balance manager in a specific pool. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key."
        },
        balanceManagerKey: {
          type: "string",
          description: "The balance manager key."
        }
      },
      required: ["poolKey", "balanceManagerKey"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "withdrawSettledAmountsPermissionless",
    description: "Withdraws settled amounts permissionlessly for any balance manager. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key."
        },
        balanceManagerKey: {
          type: "string",
          description: "The balance manager key."
        }
      },
      required: ["poolKey", "balanceManagerKey"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "borrowBaseAsset",
    description: "Borrows a base asset from a pool. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key."
        },
        borrowAmount: {
          type: "number",
          description: "The amount to borrow."
        }
      },
      required: ["poolKey", "borrowAmount"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "returnBaseAsset",
    description: "Returns the base asset to a pool. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key."
        },
        borrowAmount: {
          type: "number",
          description: "The amount to return."
        },
        baseCoinInput: {
          type: "object",
          description: "The base coin object to return.",
          properties: {}
        },
        flashLoan: {
          type: "object",
          description: "The flash loan object to settle.",
          properties: {}
        }
      },
      required: ["poolKey", "borrowAmount", "baseCoinInput", "flashLoan"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "borrowQuoteAsset",
    description: "Borrows a quote asset from a pool. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key."
        },
        borrowAmount: {
          type: "number",
          description: "The amount to borrow."
        }
      },
      required: ["poolKey", "borrowAmount"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "returnQuoteAsset",
    description: "Returns a quote asset to a pool. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key."
        },
        borrowAmount: {
          type: "number",
          description: "The amount to return."
        },
        quoteCoinInput: {
          type: "object",
          description: "The quote coin object to return.",
          properties: {}
        },
        flashLoan: {
          type: "object",
          description: "The flash loan object to settle.",
          properties: {}
        }
      },
      required: ["poolKey", "borrowAmount", "quoteCoinInput", "flashLoan"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "swapExactBaseForQuote",
    description: "Swaps an exact base amount for quote amount. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key."
        },
        amount: {
          type: "number",
          description: "The base amount to swap."
        },
        deepAmount: {
          type: "number",
          description: "The DEEP amount for fees."
        },
        minOut: {
          type: "number",
          description: "The minimum quote amount to receive."
        },
        deepCoin: {
          type: "object",
          description: "The DEEP coin object.",
          properties: {}
        },
        baseCoin: {
          type: "object",
          description: "The base coin object.",
          properties: {}
        },
        quoteCoin: {
          type: "object",
          description: "The quote coin object.",
          properties: {}
        }
      },
      required: [
        "poolKey",
        "amount",
        "deepAmount",
        "minOut",
        "deepCoin",
        "baseCoin",
        "quoteCoin"
      ],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "swapExactQuoteForBase",
    description: "Swaps an exact quote amount for base amount. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key."
        },
        amount: {
          type: "number",
          description: "The quote amount to swap."
        },
        deepAmount: {
          type: "number",
          description: "The DEEP amount for fees."
        },
        minOut: {
          type: "number",
          description: "The minimum base amount to receive."
        },
        deepCoin: {
          type: "object",
          description: "The DEEP coin object.",
          properties: {}
        },
        baseCoin: {
          type: "object",
          description: "The base coin object.",
          properties: {}
        },
        quoteCoin: {
          type: "object",
          description: "The quote coin object.",
          properties: {}
        }
      },
      required: [
        "poolKey",
        "amount",
        "deepAmount",
        "minOut",
        "deepCoin",
        "baseCoin",
        "quoteCoin"
      ],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "swapExactQuantity",
    description: "Swaps an exact quantity in either direction without using a balance manager. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key."
        },
        amount: {
          type: "number",
          description: "The amount to swap."
        },
        deepAmount: {
          type: "number",
          description: "The DEEP amount for fees."
        },
        minOut: {
          type: "number",
          description: "The minimum output amount to receive."
        },
        isBaseToCoin: {
          type: "boolean",
          description: "True for base to quote, false for quote to base."
        },
        baseCoin: {
          type: "object",
          description: "Optional base coin input.",
          properties: {}
        },
        quoteCoin: {
          type: "object",
          description: "Optional quote coin input.",
          properties: {}
        },
        deepCoin: {
          type: "object",
          description: "Optional DEEP coin input.",
          properties: {}
        }
      },
      required: ["poolKey", "amount", "deepAmount", "minOut", "isBaseToCoin"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "swapExactQuantityWithManager",
    description: "Swaps an exact quantity using a balance manager. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key."
        },
        balanceManagerKey: {
          type: "string",
          description: "The balance manager key."
        },
        amount: {
          type: "number",
          description: "The amount to swap."
        },
        minOut: {
          type: "number",
          description: "The minimum output amount to receive."
        },
        isBaseToCoin: {
          type: "boolean",
          description: "True for base to quote, false for quote to base."
        },
        tradeCap: {
          type: "string",
          description: "Optional trade capability string."
        },
        depositCap: {
          type: "string",
          description: "Optional deposit capability string."
        },
        withdrawCap: {
          type: "string",
          description: "Optional withdraw capability string."
        },
        baseCoin: {
          type: "object",
          description: "Optional base coin input.",
          properties: {}
        },
        quoteCoin: {
          type: "object",
          description: "Optional quote coin input.",
          properties: {}
        }
      },
      required: [
        "poolKey",
        "balanceManagerKey",
        "amount",
        "minOut",
        "isBaseToCoin"
      ],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "stake",
    description: "Stakes an amount into a specific pool. Returns a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key to stake into."
        },
        balanceManager: {
          type: "string",
          description: "The balance manager key."
        },
        stakeAmount: {
          type: "number",
          description: "The amount to stake."
        }
      },
      required: ["poolKey", "balanceManager", "stakeAmount"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "unstake",
    description: "Unstakes from a particular pool. Returns a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key."
        },
        balanceManager: {
          type: "string",
          description: "The balance manager key."
        },
        stakeAmount: {
          type: "number",
          description: "The amount to unstake."
        }
      },
      required: ["poolKey", "balanceManager", "stakeAmount"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "submitProposal",
    description: "Submits a governance proposal for a specific pool. Returns a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The target pool key."
        },
        balanceManagerKey: {
          type: "string",
          description: "The balance manager key submitting the proposal."
        },
        takerFee: {
          type: "number",
          description: "The proposed taker fee."
        },
        makerFee: {
          type: "number",
          description: "The proposed maker fee."
        },
        stakeRequired: {
          type: "number",
          description: "The proposed minimum stake required."
        }
      },
      required: [
        "poolKey",
        "balanceManagerKey",
        "takerFee",
        "makerFee",
        "stakeRequired"
      ],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "vote",
    description: "Votes on a governance proposal. Returns a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key."
        },
        balanceManagerKey: {
          type: "string",
          description: "The balance manager key."
        },
        proposal_id: {
          type: "string",
          description: "The proposal ID to vote on."
        }
      },
      required: ["poolKey", "balanceManagerKey", "proposal_id"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "claimRebates",
    description: "Claims maker/taker rebates for a balance manager in a pool. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key."
        },
        balanceManagerKey: {
          type: "string",
          description: "The balance manager key."
        }
      },
      required: ["poolKey", "balanceManagerKey"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "getAvailableCoins",
    description: "Retrieves all supported coin symbols on the specified network.",
    parameters: {
      type: "object",
      properties: {
        network: {
          type: "string",
          enum: ["testnet", "mainnet"],
          description: "The network to query."
        }
      },
      required: ["network"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "getCoinDetails",
    description: "Retrieves on-chain details for a specific coin symbol.",
    parameters: {
      type: "object",
      properties: {
        coinSymbol: {
          type: "string",
          description: "The coin symbol (e.g., SUI, USDC)."
        },
        network: {
          type: "string",
          enum: ["testnet", "mainnet"],
          description: "The network to query."
        }
      },
      required: ["coinSymbol", "network"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "getAvailablePools",
    description: "Retrieves all supported DeepBook trading pool keys.",
    parameters: {
      type: "object",
      properties: {
        network: {
          type: "string",
          enum: ["testnet", "mainnet"],
          description: "The network to query."
        }
      },
      required: ["network"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "getPoolDetails",
    description: "Retrieves on-chain details for a specific pool key.",
    parameters: {
      type: "object",
      properties: {
        poolKey: {
          type: "string",
          description: "The pool key (e.g., DEEP_SUI)."
        },
        network: {
          type: "string",
          enum: ["testnet", "mainnet"],
          description: "The network to query."
        }
      },
      required: ["poolKey", "network"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "send",
    description: "Sends or transfers a specified amount of a coin asset to a recipient address on Sui. Splits the coin object and transfers it. Returns a function that takes a Transaction object.",
    parameters: {
      type: "object",
      properties: {
        assetObjectId: {
          type: "string",
          description: "The object ID of the coin to send (e.g., a SUI or USDC coin object ID)."
        },
        amount: {
          type: "number",
          description: "The amount to send in the coin's base unit (e.g., MIST for SUI)."
        },
        address: {
          type: "string",
          description: "The recipient's Sui wallet address."
        }
      },
      required: ["assetObjectId", "amount", "address"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "getWalletCoins",
    description: "Retrieves all coin objects owned by a specific wallet address for a given coin type. Use this BEFORE calling send to obtain the assetObjectId.",
    parameters: {
      type: "object",
      properties: {
        coinSymbol: {
          type: "string",
          description: "The coin symbol to query (e.g., 'USDC', 'SUI', 'DEEP')."
        },
        walletAddress: {
          type: "string",
          description: "The Sui wallet address to query coins for."
        }
      },
      required: ["coinSymbol", "walletAddress"],
      additionalProperties: false
    },
    strict: true
  },
  {
    type: "function",
    name: "agentWithdraw",
    description: "Withdraw funds FROM this iWallet and send them to a recipient using a zero-knowledge proof of the agent's authority. ALWAYS use this (NOT 'send') to move the iWallet's own funds \u2014 the agent has no private key and proves authority via ZK.",
    parameters: {
      type: "object",
      properties: {
        amount: {
          type: "number",
          description: "Amount in base units (MIST for SUI)."
        },
        address: {
          type: "string",
          description: "Recipient Sui address."
        },
        coinType: {
          type: "string",
          description: "this is the type of coin that is to be sent"
        }
      },
      required: ["amount", "address"],
      additionalProperties: false
    },
    strict: true
  }
];

// src/agent/orchestrator.ts
import OpenAI from "openai";
import { Transaction as Transaction5 } from "@mysten/sui/transactions";

// src/agent/execution_registry_raw.ts
import "@mysten/sui/transactions";
import { Ed25519Keypair as Ed25519Keypair5 } from "@mysten/sui/keypairs/ed25519";

// src/tools/deepbook/schema_function.ts
var schema_function_exports = {};
__export(schema_function_exports, {
  account: () => account,
  accountOpenOrders: () => accountOpenOrders,
  addDeepPricePoint: () => addDeepPricePoint,
  agentWithdraw: () => agentWithdraw,
  borrowBaseAsset: () => borrowBaseAsset,
  borrowQuoteAsset: () => borrowQuoteAsset,
  cancelAllOrders: () => cancelAllOrders,
  cancelOrder: () => cancelOrder,
  cancelOrders: () => cancelOrders,
  checkManagerBalance: () => checkManagerBalance,
  claimRebates: () => claimRebates,
  claimReferralRewards: () => claimReferralRewards,
  createBalanceManager: () => createBalanceManager,
  createPermissionlessPool: () => createPermissionlessPool,
  depositIntoManager: () => depositIntoManager,
  getAvailableCoins: () => getAvailableCoins,
  getAvailablePools: () => getAvailablePools,
  getBalanceManagerIds: () => getBalanceManagerIds,
  getCoinDetails: () => getCoinDetails,
  getLevel2Range: () => getLevel2Range,
  getLevel2TicksFromMid: () => getLevel2TicksFromMid,
  getOrder: () => getOrder,
  getOrders: () => getOrders,
  getPoolDeepPrice: () => getPoolDeepPrice,
  getPoolDetails: () => getPoolDetails,
  getPoolIdByAssets: () => getPoolIdByAssets,
  getQuantityOut: () => getQuantityOut,
  getReferralBalances: () => getReferralBalances,
  getWalletCoins: () => getWalletCoins,
  lockedBalance: () => lockedBalance,
  midPrice: () => midPrice,
  mintAndUseTradeCap: () => mintAndUseTradeCap,
  mintDepositCap: () => mintDepositCap,
  mintRefferal: () => mintRefferal,
  modifyOrder: () => modifyOrder,
  placeLimitOrder: () => placeLimitOrder,
  placeMarketOrder: () => placeMarketOrder,
  poolBookParams: () => poolBookParams,
  poolTradeParams: () => poolTradeParams,
  returnBaseAsset: () => returnBaseAsset,
  returnQuoteAsset: () => returnQuoteAsset,
  send: () => send,
  stake: () => stake,
  submitProposal: () => submitProposal,
  swapExactBaseForQuote: () => swapExactBaseForQuote,
  swapExactQuantity: () => swapExactQuantity,
  swapExactQuantityWithManager: () => swapExactQuantityWithManager,
  swapExactQuoteForBase: () => swapExactQuoteForBase,
  unstake: () => unstake,
  updatePoolAllowedVersions: () => updatePoolAllowedVersions,
  updateReferralMultiplier: () => updateReferralMultiplier,
  vaultBalances: () => vaultBalances,
  vote: () => vote,
  whitelisted: () => whitelisted,
  withdrawAllDeep: () => withdrawAllDeep,
  withdrawFund: () => withdrawFund,
  withdrawSettledAmounts: () => withdrawSettledAmounts,
  withdrawSettledAmountsPermissionless: () => withdrawSettledAmountsPermissionless
});
import "@mysten/sui/transactions";
import { Ed25519Keypair as Ed25519Keypair4 } from "@mysten/sui/keypairs/ed25519";
import dotenv4 from "dotenv";

// src/utils/constants.ts
var testnetCoins = {
  DEEP: {
    address: `0x36dbef866a1d62bf7328989a10fb2f07d769f4ee587c0de4a0a256e57e0a58a8`,
    type: `0x36dbef866a1d62bf7328989a10fb2f07d769f4ee587c0de4a0a256e57e0a58a8::deep::DEEP`,
    scalar: 1e6,
    feed: "0x99137a18354efa7fb6840889d059fdb04c46a6ce21be97ab60d9ad93e91ac758",
    // DEEP uses HFT feed on testnet
    currencyId: "0xbf1b77e244f649c736a44898585cc8ac939fbb0bbdf1d8d2a183978cc312e613",
    priceInfoObjectId: "0x3d52fffa2cd9e54b39bb36d282bdda560b15b8b4fdf4766a3c58499ef172bafc"
  },
  SUI: {
    address: `0x0000000000000000000000000000000000000000000000000000000000000002`,
    type: `0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI`,
    scalar: 1e9,
    feed: "0x50c67b3fd225db8912a424dd4baed60ffdde625ed2feaaf283724f9608fea266",
    currencyId: "0xf256d3fb6a50eaa748d94335b34f2982fbc3b63ceec78cafaa29ebc9ebaf2bbc",
    priceInfoObjectId: "0x1ebb295c789cc42b3b2a1606482cd1c7124076a0f5676718501fda8c7fd075a0"
  },
  USDC: {
    address: `0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29`,
    type: `0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC`,
    scalar: 1e6
  },
  DBUSDC: {
    address: `0xf7152c05930480cd740d7311b5b8b45c6f488e3a53a11c3f74a6fac36a52e0d7`,
    type: `0xf7152c05930480cd740d7311b5b8b45c6f488e3a53a11c3f74a6fac36a52e0d7::DBUSDC::DBUSDC`,
    scalar: 1e6,
    feed: "0x41f3625971ca2ed2263e78573fe5ce23e13d2558ed3f2e47ab0f84fb9e7ae722",
    currencyId: "0x509db0f9283c9ee4fdc5b99028a439d3639f49e9709e3d7a6de14b3bfdb0c784",
    priceInfoObjectId: "0x9c4dd4008297ffa5e480684b8100ec21cc934405ed9a25d4e4d7b6259aad9c81"
  },
  DBTC: {
    address: `0x6502dae813dbe5e42643c119a6450a518481f03063febc7e20238e43b6ea9e86`,
    type: `0x6502dae813dbe5e42643c119a6450a518481f03063febc7e20238e43b6ea9e86::dbtc::DBTC`,
    scalar: 1e8,
    feed: "0xf9c0172ba10dfa4d19088d94f5bf61d3b54d5bd7483a322a982e1373ee8ea31b",
    currencyId: "0x3ef2afa2126704bf721b9c8495d94288f6bd090fc454fe3e1613eb765a8a348f",
    priceInfoObjectId: "0x72431a238277695d3f31e4425225a4462674ee6cceeea9d66447b210755fffba"
  },
  DBUSDT: {
    address: `0xf7152c05930480cd740d7311b5b8b45c6f488e3a53a11c3f74a6fac36a52e0d7`,
    type: `0xf7152c05930480cd740d7311b5b8b45c6f488e3a53a11c3f74a6fac36a52e0d7::DBUSDT::DBUSDT`,
    scalar: 1e6
  },
  WAL: {
    address: `0x9ef7676a9f81937a52ae4b2af8d511a28a0b080477c0c2db40b0ab8882240d76`,
    type: `0x9ef7676a9f81937a52ae4b2af8d511a28a0b080477c0c2db40b0ab8882240d76::wal::WAL`,
    scalar: 1e9
  }
};
var testnetPools = {
  DEEP_SUI: {
    address: `0x48c95963e9eac37a316b7ae04a0deb761bcdcc2b67912374d6036e7f0e9bae9f`,
    baseCoin: "DEEP",
    quoteCoin: "SUI"
  },
  SUI_DBUSDC: {
    address: `0x1c19362ca52b8ffd7a33cee805a67d40f31e6ba303753fd3a4cfdfacea7163a5`,
    baseCoin: "SUI",
    quoteCoin: "DBUSDC"
  },
  DEEP_DBUSDC: {
    address: `0xe86b991f8632217505fd859445f9803967ac84a9d4a1219065bf191fcb74b622`,
    baseCoin: "DEEP",
    quoteCoin: "DBUSDC"
  },
  DBUSDT_DBUSDC: {
    address: `0x83970bb02e3636efdff8c141ab06af5e3c9a22e2f74d7f02a9c3430d0d10c1ca`,
    baseCoin: "DBUSDT",
    quoteCoin: "DBUSDC"
  },
  WAL_DBUSDC: {
    address: `0xeb524b6aea0ec4b494878582e0b78924208339d360b62aec4a8ecd4031520dbb`,
    baseCoin: "WAL",
    quoteCoin: "DBUSDC"
  },
  WAL_SUI: {
    address: `0x8c1c1b186c4fddab1ebd53e0895a36c1d1b3b9a77cd34e607bef49a38af0150a`,
    baseCoin: "WAL",
    quoteCoin: "SUI"
  },
  DBTC_DBUSDC: {
    address: `0x0dce0aa771074eb83d1f4a29d48be8248d4d2190976a5241f66b43ec18fa34de`,
    baseCoin: "DBTC",
    quoteCoin: "DBUSDC"
  }
};

// src/tools/deepbook/schema_function.ts
import crypto4 from "crypto";
dotenv4.config();
var NETWORK = process.env.SUI_NETWORK ?? "testnet";
var IWALLET_PACKAGE = process.env.PACKAGE_ID;
var CLOCK = "0x6";
async function createBalanceManager(address, tx) {
  const [manager] = tx.add(
    grpcClient.deepbook.balanceManager.createBalanceManagerWithOwner(address)
  );
  tx.transferObjects([manager], tx.pure.address(address));
  return tx;
}
async function depositIntoManager(managerKey, coinKey, amount, tx) {
  tx.add(
    grpcClient.deepbook.balanceManager.depositIntoManager(
      managerKey,
      coinKey,
      amount
    )
  );
  return tx;
}
async function withdrawFund(managerKey, coinKey, amount, tx) {
  const keypair2 = process.env.PK ? Ed25519Keypair4.fromSecretKey(process.env.PK) : null;
  tx.add(
    grpcClient.deepbook.balanceManager.withdrawFromManager(
      managerKey,
      coinKey,
      amount,
      keypair2.getPublicKey().toString()
    )
  );
  return tx;
}
async function withdrawAllDeep(managerKey, coinKey, tx) {
  const keypair2 = process.env.PK ? Ed25519Keypair4.fromSecretKey(process.env.PK) : null;
  tx.add(
    grpcClient.deepbook.balanceManager.withdrawAllFromManager(
      managerKey,
      coinKey,
      keypair2.getPublicKey().toString()
    )
  );
  return tx;
}
async function mintAndUseTradeCap(managerKey, traderAddress, tx) {
  const tradeCap = tx.add(
    grpcClient.deepbook.balanceManager.mintTradeCap(managerKey)
  );
  tx.transferObjects([tradeCap], traderAddress);
  return tx;
}
async function mintDepositCap(managerKey, recipient, tx) {
  const depositCap = tx.add(
    grpcClient.deepbook.balanceManager.mintDepositCap(managerKey)
  );
  tx.transferObjects([depositCap], recipient);
  return tx;
}
async function account(poolKey, balanceManagerKey) {
  return await grpcClient.deepbook.account(poolKey, balanceManagerKey);
}
async function accountOpenOrders(poolKey, managerKey) {
  return await grpcClient.deepbook.accountOpenOrders(poolKey, managerKey);
}
async function checkManagerBalance(managerKey, coinKey) {
  return await grpcClient.deepbook.checkManagerBalance(managerKey, coinKey);
}
async function getOrder(poolKey, orderId) {
  return await grpcClient.deepbook.getOrder(poolKey, orderId);
}
async function getQuantityOut(poolKey, baseQuantity, quoteQuantity) {
  return await grpcClient.deepbook.getQuantityOut(
    poolKey,
    baseQuantity,
    quoteQuantity
  );
}
async function getLevel2Range(poolKey, priceLow, priceHigh, isBid) {
  return await grpcClient.deepbook.getLevel2Range(
    poolKey,
    priceLow,
    priceHigh,
    isBid
  );
}
async function getLevel2TicksFromMid(poolKey, ticks) {
  return await grpcClient.deepbook.getLevel2TicksFromMid(poolKey, ticks);
}
async function lockedBalance(poolKey, balanceManagerKey) {
  return await grpcClient.deepbook.lockedBalance(poolKey, balanceManagerKey);
}
async function poolTradeParams(poolKey) {
  return await grpcClient.deepbook.poolTradeParams(poolKey);
}
async function vaultBalances(poolKey) {
  return await grpcClient.deepbook.vaultBalances(poolKey);
}
async function getPoolIdByAssets(baseType, quoteType) {
  return await grpcClient.deepbook.getPoolIdByAssets(baseType, quoteType);
}
async function midPrice(poolKey) {
  return await grpcClient.deepbook.midPrice(poolKey);
}
async function whitelisted(poolKey) {
  return await grpcClient.deepbook.whitelisted(poolKey);
}
async function poolBookParams(poolKey) {
  return await grpcClient.deepbook.poolBookParams(poolKey);
}
async function getOrders(poolKey, orderIds) {
  return await grpcClient.deepbook.getOrders(poolKey, orderIds);
}
async function getPoolDeepPrice(poolKey) {
  return await grpcClient.deepbook.getPoolDeepPrice(poolKey);
}
function addDeepPricePoint(targetPoolKey, referencePoolKey) {
  return grpcClient.deepbook.deepBook.addDeepPricePoint(
    targetPoolKey,
    referencePoolKey
  );
}
function updatePoolAllowedVersions(poolKey) {
  return grpcClient.deepbook.deepBook.updatePoolAllowedVersions(poolKey);
}
function createPermissionlessPool(baseCoinKey, quoteCoinKey, tickSize, lotSize, minSize, deepCoin) {
  return grpcClient.deepbook.deepBook.createPermissionlessPool({
    baseCoinKey,
    quoteCoinKey,
    tickSize,
    lotSize,
    minSize,
    deepCoin
  });
}
function getBalanceManagerIds(owner) {
  return grpcClient.deepbook.deepBook.getBalanceManagerIds(owner);
}
function mintRefferal(poolKey, multiplier) {
  return grpcClient.deepbook.deepBook.mintReferral(poolKey, multiplier);
}
function updateReferralMultiplier(poolKey, referral, multiplier) {
  return grpcClient.deepbook.deepBook.updatePoolReferralMultiplier(
    poolKey,
    referral,
    multiplier
  );
}
function claimReferralRewards(poolKey, referral) {
  return grpcClient.deepbook.deepBook.claimPoolReferralRewards(
    poolKey,
    referral
  );
}
function getReferralBalances(poolKey, referral) {
  return grpcClient.deepbook.deepBook.getPoolReferralBalances(
    poolKey,
    referral
  );
}
function placeLimitOrder(poolKey, balanceManagerKey, clientOrderId, price, quantity, isBid, expiration, orderType, selfMatchingOption, payWithDeep) {
  return grpcClient.deepbook.deepBook.placeLimitOrder({
    poolKey,
    balanceManagerKey,
    clientOrderId,
    price,
    quantity,
    isBid,
    expiration,
    orderType,
    selfMatchingOption,
    payWithDeep
  });
}
function placeMarketOrder(poolKey, balanceManagerKey, clientOrderId, quantity, isBid, selfMatchingOption, payWithDeep) {
  return grpcClient.deepbook.deepBook.placeMarketOrder({
    poolKey,
    balanceManagerKey,
    clientOrderId,
    quantity,
    isBid,
    selfMatchingOption,
    payWithDeep
  });
}
function cancelOrder(poolKey, balanceManagerKey, orderId) {
  return grpcClient.deepbook.deepBook.cancelOrder(
    poolKey,
    balanceManagerKey,
    orderId
  );
}
function cancelOrders(poolKey, balanceManagerKey, orderIds) {
  return grpcClient.deepbook.deepBook.cancelOrders(
    poolKey,
    balanceManagerKey,
    orderIds
  );
}
function cancelAllOrders(poolKey, balanceManagerKey) {
  return grpcClient.deepbook.deepBook.cancelAllOrders(
    poolKey,
    balanceManagerKey
  );
}
function modifyOrder(poolKey, balanceManagerKey, orderId, newQuantity) {
  return grpcClient.deepbook.deepBook.modifyOrder(
    poolKey,
    balanceManagerKey,
    orderId,
    newQuantity
  );
}
function withdrawSettledAmounts(poolKey, balanceManagerKey) {
  return grpcClient.deepbook.deepBook.withdrawSettledAmounts(
    poolKey,
    balanceManagerKey
  );
}
function withdrawSettledAmountsPermissionless(poolKey, balanceManagerKey) {
  return grpcClient.deepbook.deepBook.withdrawSettledAmountsPermissionless(
    poolKey,
    balanceManagerKey
  );
}
function borrowBaseAsset(poolKey, borrowAmount) {
  return grpcClient.deepbook.flashLoans.borrowBaseAsset(poolKey, borrowAmount);
}
function returnBaseAsset(poolKey, borrowAmount, baseCoinInput, flashLoanId) {
  return grpcClient.deepbook.flashLoans.returnBaseAsset(
    poolKey,
    borrowAmount,
    baseCoinInput,
    flashLoanId
  );
}
function borrowQuoteAsset(poolKey, borrowAmount) {
  return grpcClient.deepbook.flashLoans.borrowQuoteAsset(poolKey, borrowAmount);
}
function returnQuoteAsset(poolKey, borrowAmount, quoteCoinInput, flashLoanId) {
  return grpcClient.deepbook.flashLoans.returnQuoteAsset(
    poolKey,
    borrowAmount,
    quoteCoinInput,
    flashLoanId
  );
}
function swapExactBaseForQuote(poolKey, amount, deepAmount, minOut, deepCoin, baseCoin, quoteCoin) {
  return grpcClient.deepbook.deepBook.swapExactBaseForQuote({
    poolKey,
    amount,
    deepAmount,
    minOut,
    deepCoin,
    baseCoin,
    quoteCoin
  });
}
function swapExactQuoteForBase(poolKey, amount, deepAmount, minOut, deepCoin, baseCoin, quoteCoin) {
  return grpcClient.deepbook.deepBook.swapExactQuoteForBase({
    poolKey,
    amount,
    deepAmount,
    minOut,
    deepCoin,
    baseCoin,
    quoteCoin
  });
}
function swapExactQuantity(poolKey, amount, deepAmount, minOut, isBaseToCoin, baseCoin, quoteCoin, deepCoin) {
  return grpcClient.deepbook.deepBook.swapExactQuantity({
    poolKey,
    amount,
    deepAmount,
    minOut,
    isBaseToCoin,
    baseCoin,
    quoteCoin,
    deepCoin
  });
}
function swapExactQuantityWithManager(poolKey, balanceManagerKey, amount, minOut, isBaseToCoin, tradeCap, depositCap, withdrawCap, baseCoin, quoteCoin) {
  return grpcClient.deepbook.deepBook.swapExactQuantityWithManager({
    poolKey,
    balanceManagerKey,
    amount,
    minOut,
    isBaseToCoin,
    tradeCap,
    depositCap,
    withdrawCap,
    baseCoin,
    quoteCoin
  });
}
function stake(poolKey, balanceManager, stakeAmount) {
  return grpcClient.deepbook.governance.stake(
    poolKey,
    balanceManager,
    stakeAmount
  );
}
function unstake(poolKey, balanceManager, stakeAmount) {
  return grpcClient.deepbook.governance.stake(
    poolKey,
    balanceManager,
    stakeAmount
  );
}
function submitProposal(poolKey, balanceManagerKey, takerFee, makerFee, stakeRequired) {
  return grpcClient.deepbook.governance.submitProposal({
    poolKey,
    balanceManagerKey,
    takerFee,
    makerFee,
    stakeRequired
  });
}
function vote(poolKey, balanceManagerKey, proposal_id) {
  return grpcClient.deepbook.governance.vote(
    poolKey,
    balanceManagerKey,
    proposal_id
  );
}
function claimRebates(poolKey, balanceManagerKey) {
  return grpcClient.deepbook.deepBook.claimRebates(poolKey, balanceManagerKey);
}
async function getAvailableCoins(_network) {
  return Object.keys(testnetCoins);
}
async function getCoinDetails(coinSymbol, _network) {
  const coins = testnetCoins;
  if (!coins[coinSymbol]) {
    throw new Error(`Coin ${coinSymbol} is not supported on ${NETWORK}.`);
  }
  return coins[coinSymbol];
}
async function getAvailablePools(network) {
  const pools = network === "testnet" ? testnetPools : testnetPools;
  return Object.keys(pools);
}
async function getPoolDetails(poolKey, _network) {
  const pools = NETWORK === "testnet" ? testnetPools : testnetPools;
  if (!pools[poolKey]) {
    throw new Error(`Pool ${poolKey} is not supported on ${NETWORK}.`);
  }
  return pools[poolKey];
}
async function send(tx, assetObjectId, amount, address) {
  const [asset] = tx.splitCoins(tx.object(assetObjectId), [
    tx.pure.u64(amount)
  ]);
  tx.transferObjects([asset], tx.pure.address(address));
  return tx;
}
async function getWalletCoins(coinSymbol, walletAddress) {
  const coinInfo = await getCoinDetails(coinSymbol, NETWORK);
  const coinType = coinInfo.type;
  const coins = await jsonClient.getCoins({
    owner: walletAddress,
    coinType
  });
  return coins.data.map((c) => ({
    coinObjectId: c.coinObjectId,
    balance: c.balance,
    coinType: c.coinType
  }));
}
async function agentWithdraw(tx, iWalletId, amount, address, coinType) {
  const identityHashHex = await getWitnessIdentityHash(iWalletId);
  const identityHashBytes = Uint8Array.from(
    Buffer.from(identityHashHex, "hex")
  );
  const nonce = crypto4.randomBytes(32);
  const { proofBytes, publicInputsBytes } = await generateWithdrawProof({
    identityRef: iWalletId,
    identityHashBytes,
    nonce,
    amount: BigInt(amount),
    recipient: address
  });
  const key = coinType;
  const { data: ownedObjects } = await jsonClient.getOwnedObjects({
    owner: iWalletId,
    filter: {
      StructType: `0x2::coin::Coin<${coinType}>`
    },
    options: { showOwner: true }
  });
  if (ownedObjects.length === 0) {
    throw new Error(`no receivable ${coinType} coin on the iWallet object`);
  }
  for (const obj of ownedObjects) {
    if (!obj.data) continue;
    const receiving = tx.receivingRef({
      objectId: obj.data.objectId,
      version: obj.data.version,
      digest: obj.data.digest
    });
    tx.moveCall({
      target: `${IWALLET_PACKAGE}::prototype::receive_and_stage`,
      typeArguments: [coinType],
      arguments: [tx.object(iWalletId), tx.pure.string(key), receiving]
    });
  }
  const [coin] = tx.moveCall({
    target: `${IWALLET_PACKAGE}::prototype::withdraw_with_proof`,
    typeArguments: [coinType],
    arguments: [
      tx.object(iWalletId),
      tx.pure.vector("u8", Array.from(proofBytes)),
      tx.pure.vector("u8", Array.from(publicInputsBytes)),
      tx.pure.vector("u8", Array.from(nonce)),
      tx.pure.u64(BigInt(amount)),
      tx.moveCall({
        target: "0x1::option::none",
        typeArguments: [
          `0x2::transfer::Receiving<0x2::coin::Coin<${coinType}>>`
        ]
      }),
      tx.pure.address(address),
      tx.pure.string(key),
      tx.object(CLOCK)
    ]
  });
  tx.transferObjects([coin], tx.pure.address(address));
  return tx;
}

// src/agent/execution_registry_raw.ts
function getRelayerAddress() {
  const pk = process.env.PK;
  if (!pk) throw new Error("PK (relayer key) not set in environment");
  return Ed25519Keypair5.fromSecretKey(pk).toSuiAddress();
}
var TX_BUILDERS = /* @__PURE__ */ new Set([
  "createBalanceManager",
  "depositIntoManager",
  "withdrawFund",
  "withdrawAllDeep",
  "mintAndUseTradeCap",
  "mintDepositCap",
  "addDeepPricePoint",
  "updatePoolAllowedVersions",
  "createPermissionlessPool",
  "mintRefferal",
  "updateReferralMultiplier",
  "claimReferralRewards",
  "placeLimitOrder",
  "placeMarketOrder",
  "cancelOrder",
  "cancelOrders",
  "cancelAllOrders",
  "modifyOrder",
  "withdrawSettledAmounts",
  "withdrawSettledAmountsPermissionless",
  "borrowBaseAsset",
  "returnBaseAsset",
  "borrowQuoteAsset",
  "returnQuoteAsset",
  "swapExactBaseForQuote",
  "swapExactQuoteForBase",
  "swapExactQuantity",
  "swapExactQuantityWithManager",
  "stake",
  "unstake",
  "submitProposal",
  "vote",
  "claimRebates",
  "send",
  "agentWithdraw"
]);
var parameterOrderMap = {
  // Balance Manager
  // __RELAYER__ ensures the manager is always transferred to the signer —
  // the agent never needs to know or pass an address here.
  createBalanceManager: ["__IWALLET_ID__", "__TX__"],
  depositIntoManager: ["managerKey", "coinKey", "amount", "__TX__"],
  withdrawFund: ["managerKey", "coinKey", "amount", "__TX__"],
  withdrawAllDeep: ["managerKey", "coinKey", "__TX__"],
  mintAndUseTradeCap: ["managerKey", "traderAddress", "__TX__"],
  mintDepositCap: ["managerKey", "recipient", "__TX__"],
  // Account & Queries
  account: ["poolKey", "balanceManagerKey"],
  accountOpenOrders: ["poolKey", "managerKey"],
  checkManagerBalance: ["managerKey", "coinKey"],
  getOrder: ["poolKey", "orderId"],
  getQuantityOut: ["poolKey", "baseQuantity", "quoteQuantity"],
  getLevel2Range: ["poolKey", "priceLow", "priceHigh", "isBid"],
  getLevel2TicksFromMid: ["poolKey", "ticks"],
  lockedBalance: ["poolKey", "balanceManagerKey"],
  poolTradeParams: ["poolKey"],
  vaultBalances: ["poolKey"],
  getPoolIdByAssets: ["baseType", "quoteType"],
  midPrice: ["poolKey"],
  whitelisted: ["poolKey"],
  poolBookParams: ["poolKey"],
  getOrders: ["poolKey", "orderIds"],
  getPoolDeepPrice: ["poolKey"],
  getBalanceManagerIds: ["owner"],
  getAvailableCoins: ["network"],
  getCoinDetails: ["coinSymbol", "network"],
  getAvailablePools: ["network"],
  getPoolDetails: ["poolKey", "network"],
  getWalletCoins: ["coinSymbol", "walletAddress"],
  // Config & Referrals
  addDeepPricePoint: ["targetPoolKey", "referencePoolKey"],
  updatePoolAllowedVersions: ["poolKey"],
  createPermissionlessPool: [
    "baseCoinKey",
    "quoteCoinKey",
    "tickSize",
    "lotSize",
    "minSize",
    "deepCoin"
  ],
  mintRefferal: ["poolKey", "multiplier"],
  updateReferralMultiplier: ["poolKey", "referral", "multiplier"],
  claimReferralRewards: ["poolKey", "referral"],
  getReferralBalances: ["poolKey", "referral"],
  // DeepBook Trading
  placeLimitOrder: [
    "poolKey",
    "balanceManagerKey",
    "clientOrderId",
    "price",
    "quantity",
    "isBid",
    "expiration",
    "orderType",
    "selfMatchingOption",
    "payWithDeep",
    "__TX__"
  ],
  placeMarketOrder: [
    "poolKey",
    "balanceManagerKey",
    "clientOrderId",
    "quantity",
    "isBid",
    "selfMatchingOption",
    "payWithDeep",
    "__TX__"
  ],
  cancelOrder: ["poolKey", "balanceManagerKey", "orderId", "__TX__"],
  cancelOrders: ["poolKey", "balanceManagerKey", "orderIds", "__TX__"],
  cancelAllOrders: ["poolKey", "balanceManagerKey", "__TX__"],
  modifyOrder: [
    "poolKey",
    "balanceManagerKey",
    "orderId",
    "newQuantity",
    "__TX__"
  ],
  withdrawSettledAmounts: ["poolKey", "balanceManagerKey", "__TX__"],
  withdrawSettledAmountsPermissionless: [
    "poolKey",
    "balanceManagerKey",
    "__TX__"
  ],
  // Flash Loans
  borrowBaseAsset: ["poolKey", "borrowAmount"],
  returnBaseAsset: ["poolKey", "borrowAmount", "baseCoinInput", "flashLoanId"],
  borrowQuoteAsset: ["poolKey", "borrowAmount"],
  returnQuoteAsset: [
    "poolKey",
    "borrowAmount",
    "quoteCoinInput",
    "flashLoanId"
  ],
  // Swaps
  swapExactBaseForQuote: [
    "poolKey",
    "amount",
    "deepAmount",
    "minOut",
    "deepCoin",
    "baseCoin",
    "quoteCoin"
  ],
  swapExactQuoteForBase: [
    "poolKey",
    "amount",
    "deepAmount",
    "minOut",
    "deepCoin",
    "baseCoin",
    "quoteCoin"
  ],
  swapExactQuantity: [
    "poolKey",
    "amount",
    "deepAmount",
    "minOut",
    "isBaseToCoin",
    "baseCoin",
    "quoteCoin",
    "deepCoin"
  ],
  swapExactQuantityWithManager: [
    "poolKey",
    "balanceManagerKey",
    "amount",
    "minOut",
    "isBaseToCoin",
    "tradeCap",
    "depositCap",
    "withdrawCap",
    "baseCoin",
    "quoteCoin"
  ],
  // Governance
  stake: ["poolKey", "balanceManager", "stakeAmount", "__TX__"],
  unstake: ["poolKey", "balanceManager", "stakeAmount", "__TX__"],
  submitProposal: [
    "poolKey",
    "balanceManagerKey",
    "takerFee",
    "makerFee",
    "stakeRequired",
    "__TX__"
  ],
  vote: ["poolKey", "balanceManagerKey", "proposal_id", "__TX__"],
  claimRebates: ["poolKey", "balanceManagerKey", "__TX__"],
  // Core Sui
  send: ["__TX__", "assetObjectId", "amount", "address"],
  agentWithdraw: ["__TX__", "__IWALLET_ID__", "amount", "address", "coinType"]
};
function isTxBuilder(name) {
  return TX_BUILDERS.has(name);
}
async function executeDefiFunction(functionName, args, tx, iWalletId) {
  const targetFunction = schema_function_exports[functionName];
  if (typeof targetFunction !== "function") {
    throw new Error(
      `\u274C "${functionName}" does not exist in the registry module`
    );
  }
  const exactParamSequence = parameterOrderMap[functionName];
  if (!exactParamSequence) {
    throw new Error(`\u274C "${functionName}" has no defined parameter order`);
  }
  const positionalArgs = exactParamSequence.map((paramKey) => {
    if (paramKey === "__TX__") {
      if (!tx)
        throw new Error(
          `\u274C "${functionName}" requires a transaction block but none was provided.`
        );
      return tx;
    }
    if (paramKey === "__IWALLET_ID__") {
      if (!iWalletId)
        throw new Error(
          `\u274C "${functionName}" requires iWalletId but none was provided.`
        );
      return iWalletId;
    }
    if (paramKey === "__RELAYER__") {
      return getRelayerAddress();
    }
    return args[paramKey];
  });
  console.log(
    `\u{1F680} Invoking actions.${functionName}(${exactParamSequence.map((key, idx) => {
      if (key === "__TX__") return "tx";
      if (key === "__IWALLET_ID__") return "iWalletId";
      if (key === "__RELAYER__") return "relayerAddress";
      const val = positionalArgs[idx];
      return typeof val === "object" ? JSON.stringify(val) : String(val);
    }).join(", ")})`
  );
  const out = await Reflect.apply(targetFunction, null, positionalArgs);
  return TX_BUILDERS.has(functionName) ? {
    status: "staged_in_ptb",
    note: `${functionName} successfully added to the transaction block.`
  } : out;
}

// src/agent/execution_registry.ts
var getBuilderLabel = (defaultMsg) => (r) => r?.status === "staged_in_ptb" ? r.note : defaultMsg;
var ToolRegistry = {
  // ── Wallet & Coin Operations ──
  getAvailableCoins: {
    execute: executeDefiFunction,
    label: (r) => `Found ${Array.isArray(r) ? r.length : 0} available coins.`
  },
  getCoinDetails: {
    execute: executeDefiFunction,
    label: (r) => `Fetched details for ${r?.type?.split("::")[2] || "coin"}.`
  },
  getWalletCoins: {
    execute: executeDefiFunction,
    label: () => `Wallet balances updated.`
  },
  send: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Sent funds to recipient.`)
  },
  agentWithdraw: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`ZKP withdrawal staged.`)
  },
  // ── DeepBook Trading ──
  placeLimitOrder: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Limit order submitted.`)
  },
  placeMarketOrder: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Market order executed.`)
  },
  getOrder: {
    execute: executeDefiFunction,
    label: (r) => r ? `Order status: ${r.status}` : "Order not found."
  },
  getOrders: {
    execute: executeDefiFunction,
    label: (r) => `Retrieved ${Array.isArray(r) ? r.length : 0} orders.`
  },
  cancelOrder: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Order cancelled.`)
  },
  cancelOrders: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Multiple orders cancelled.`)
  },
  cancelAllOrders: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`All orders cancelled.`)
  },
  modifyOrder: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Order modified.`)
  },
  accountOpenOrders: {
    execute: executeDefiFunction,
    label: (r) => `Found ${Array.isArray(r) ? r.length : 0} open orders.`
  },
  withdrawSettledAmounts: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Settled amounts withdrawn.`)
  },
  withdrawSettledAmountsPermissionless: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Permissionless settled amounts withdrawn.`)
  },
  // ── Swaps ──
  swapExactBaseForQuote: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Swapped base for quote.`)
  },
  swapExactQuoteForBase: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Swapped quote for base.`)
  },
  swapExactQuantity: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Exact quantity swap staged.`)
  },
  swapExactQuantityWithManager: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Manager swap staged.`)
  },
  // ── Balance Manager & Caps ──
  createBalanceManager: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Balance manager created.`)
  },
  depositIntoManager: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Funds deposited into manager.`)
  },
  withdrawFund: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Funds withdrawn from manager.`)
  },
  withdrawAllDeep: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`All DEEP tokens withdrawn.`)
  },
  checkManagerBalance: {
    execute: executeDefiFunction,
    label: (r) => `Manager balance: ${r?.balance || 0} ${r?.coinType || ""}.`
  },
  getBalanceManagerIds: {
    execute: executeDefiFunction,
    label: (r) => `Found ${Array.isArray(r) ? r.length : 0} balance managers.`
  },
  mintAndUseTradeCap: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Trade capability minted and applied.`)
  },
  mintDepositCap: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Deposit capability minted.`)
  },
  // ── Pool Operations & Config ──
  getAvailablePools: {
    execute: executeDefiFunction,
    label: (r) => `Found ${Array.isArray(r) ? r.length : 0} available pools.`
  },
  getPoolDetails: {
    execute: executeDefiFunction,
    label: (r) => `Pool details retrieved for ${r?.poolId?.slice(0, 8) || "pool"}...`
  },
  getPoolIdByAssets: {
    execute: executeDefiFunction,
    label: (r) => `Pool ID resolved: ${r?.slice(0, 8) || "unknown"}...`
  },
  getPoolDeepPrice: {
    execute: executeDefiFunction,
    label: () => `Pool DEEP price retrieved.`
  },
  createPermissionlessPool: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Permissionless pool creation staged.`)
  },
  updatePoolAllowedVersions: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Pool allowed versions updated.`)
  },
  addDeepPricePoint: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`DEEP price point added.`)
  },
  poolTradeParams: {
    execute: executeDefiFunction,
    label: () => `Pool trade parameters retrieved.`
  },
  poolBookParams: {
    execute: executeDefiFunction,
    label: () => `Pool book parameters retrieved.`
  },
  // ── Price & Market Data ──
  midPrice: {
    execute: executeDefiFunction,
    label: (r) => `Mid price: ${r || "retrieved"}.`
  },
  getLevel2Range: {
    execute: executeDefiFunction,
    label: () => `Level 2 range data retrieved.`
  },
  getLevel2TicksFromMid: {
    execute: executeDefiFunction,
    label: () => `Level 2 ticks from mid retrieved.`
  },
  getQuantityOut: {
    execute: executeDefiFunction,
    label: () => `Output quantity calculated.`
  },
  // ── Flash Loans ──
  borrowBaseAsset: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Borrow base asset staged.`)
  },
  returnBaseAsset: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Return base asset staged.`)
  },
  borrowQuoteAsset: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Borrow quote asset staged.`)
  },
  returnQuoteAsset: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Return quote asset staged.`)
  },
  // ── Staking & Governance ──
  stake: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Stake action staged.`)
  },
  unstake: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Unstake action staged.`)
  },
  lockedBalance: {
    execute: executeDefiFunction,
    label: () => `Locked balance retrieved.`
  },
  submitProposal: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Proposal submission staged.`)
  },
  vote: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Vote cast staged.`)
  },
  claimRebates: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Claim rebates staged.`)
  },
  // ── Referrals ──
  mintRefferal: {
    // Spelled matching the exact wrapper export
    execute: executeDefiFunction,
    label: getBuilderLabel(`Referral minted.`)
  },
  updateReferralMultiplier: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Referral multiplier updated.`)
  },
  claimReferralRewards: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Referral rewards claimed.`)
  },
  getReferralBalances: {
    execute: executeDefiFunction,
    label: () => `Referral balances retrieved.`
  },
  // ── Utility ──
  account: {
    execute: executeDefiFunction,
    label: () => `Account details retrieved.`
  },
  vaultBalances: {
    execute: executeDefiFunction,
    label: () => `Vault balances retrieved.`
  },
  whitelisted: {
    execute: executeDefiFunction,
    label: (r) => `Whitelist status: ${r ? "Yes" : "No"}.`
  }
};
async function executeAndFormat(name, args, tx, iWalletId) {
  const tool = ToolRegistry[name];
  if (!tool) {
    const result2 = await executeDefiFunction(name, args, tx, iWalletId);
    const isPtbStaged = result2?.status === "staged_in_ptb";
    return {
      raw: result2,
      readable: isPtbStaged ? result2.note : `Executed ${name}.`
    };
  }
  const result = await tool.execute(name, args, tx, iWalletId);
  return { raw: result, readable: tool.label(result) };
}

// src/agent/orchestrator.ts
import { Ed25519Keypair as Ed25519Keypair6 } from "@mysten/sui/keypairs/ed25519";
import { readFileSync as readFileSync2 } from "fs";
import { resolve } from "path";
import "url";
console.log(
  "Looking for prompt at:",
  resolve(import.meta.dirname, "./prompts/system.md")
);
var PROMPT_TEMPLATE = readFileSync2(
  resolve(import.meta.dirname, "./prompts/system.md"),
  "utf-8"
);
function fillPrompt(template, vars) {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => vars[key] ?? "");
}
var tool_list = schema_default.map((func) => ({
  type: "function",
  function: func
}));
var MODEL_IDS = {
  kimi: "moonshotai/kimi-k2.6",
  qwen: "qwen/qwen2.5-coder-32b-instruct",
  claude: "moonshotai/kimi-k2.6"
};
var TOOLS_BY_TYPE = {
  deepbook: tool_list,
  wallet_ops: tool_list,
  policy: tool_list
};
var MAX_ITERATIONS_PER_TASK = 10;
var kimi = new OpenAI({
  apiKey: process.env.NVIDIA_API_KEY,
  baseURL: "https://integrate.api.nvidia.com/v1"
});
async function processTasks(originalPrompt, taskList, iWalletId, agent2) {
  if (!taskList?.length) return [];
  const modelId = MODEL_IDS[agent2.model] ?? MODEL_IDS.kimi;
  const tools = TOOLS_BY_TYPE[agent2.type] ?? tool_list;
  const executionResults = [];
  let conversationContext = [];
  const relayerAddress = (() => {
    try {
      const pk = process.env.PK;
      if (!pk) return "";
      return Ed25519Keypair6.fromSecretKey(pk).toSuiAddress();
    } catch {
      return "";
    }
  })();
  const systemPrompt = fillPrompt(PROMPT_TEMPLATE, {
    agentName: agent2.name,
    agentType: agent2.type,
    iWalletId,
    walletAddress: relayerAddress,
    config: agent2.config && Object.keys(agent2.config).length ? JSON.stringify(agent2.config) : "none"
  });
  const tx = new Transaction5();
  let txStaged = false;
  for (let i = 0; i < taskList.length; i++) {
    const currentTask = taskList[i];
    console.log(
      `
\u2699\uFE0F Processing Task [${i + 1}/${taskList.length}]: ${currentTask.task_description}`
    );
    emitAgentEvent(iWalletId, {
      type: "status",
      message: `Task ${i + 1}/${taskList.length}: ${currentTask.task_description}`
    });
    let taskComplete = false;
    let taskToolCalls = [];
    let taskToolResults = [];
    let iterations = 0;
    while (!taskComplete) {
      if (++iterations > MAX_ITERATIONS_PER_TASK) {
        console.warn(
          `\u26A0\uFE0F Task ${i + 1} hit max iterations (${MAX_ITERATIONS_PER_TASK}) \u2014 forcing completion`
        );
        emitAgentEvent(iWalletId, {
          type: "status",
          message: `Task ${i + 1} timed out after ${MAX_ITERATIONS_PER_TASK} steps`
        });
        executionResults.push({
          task: currentTask,
          status: "MAX_ITERATIONS",
          iterations
        });
        taskComplete = true;
        break;
      }
      const messages = [
        {
          role: "system",
          content: systemPrompt
        },
        {
          role: "user",
          content: `Original goal: "${originalPrompt}"

Current task to execute: "${currentTask.task_description}"

Extracted data from planner: ${JSON.stringify(currentTask.extracted_data ?? {})}`
        },
        ...conversationContext,
        ...taskToolCalls,
        ...taskToolResults
      ];
      const response = await kimi.chat.completions.create({
        model: modelId,
        messages,
        tools,
        tool_choice: "auto"
      });
      const message = response.choices[0].message;
      if (!message.tool_calls || message.tool_calls.length === 0) {
        console.log(`\u{1F4AC} [${agent2.model}] Task complete:`, message.content);
        if (message.content) {
          emitAgentEvent(iWalletId, {
            type: "reply",
            content: message.content
          });
        }
        executionResults.push({
          task: currentTask,
          status: "COMPLETE",
          content: message.content
        });
        taskComplete = true;
        continue;
      }
      for (const toolCall of message.tool_calls) {
        const args = JSON.parse(toolCall.function.arguments);
        console.log(
          `\u2705 [${agent2.model}] Selected Tool: ${toolCall.function.name}`
        );
        emitAgentEvent(iWalletId, {
          type: "tool",
          name: toolCall.function.name
        });
        console.log(`\u{1F4E5} Arguments:`, toolCall.function.arguments);
        let raw;
        let readable;
        try {
          ({ raw, readable } = await executeAndFormat(
            toolCall.function.name,
            args,
            tx,
            iWalletId
          ));
          if (isTxBuilder(toolCall.function.name)) txStaged = true;
        } catch (err) {
          raw = { error: err.message, hint: "Fix the arguments and retry." };
          readable = `Tool failed: ${err.message}`;
          console.error(
            `\u274C Tool ${toolCall.function.name} failed:`,
            err.message
          );
        }
        emitAgentEvent(iWalletId, {
          type: "result",
          name: toolCall.function.name,
          result: readable
        });
        console.log(`\u{1F4E4} Raw Result:`, raw);
        executionResults.push({
          task: currentTask,
          status: raw?.error ? "TOOL_ERROR" : "EXECUTED",
          functionName: toolCall.function.name,
          arguments: args,
          result: raw,
          readable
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
                arguments: toolCall.function.arguments
              }
            }
          ]
        });
        taskToolResults.push({
          role: "tool",
          tool_call_id: toolCall.id,
          content: JSON.stringify(raw)
        });
      }
    }
    conversationContext.push(...taskToolCalls, ...taskToolResults);
  }
  if (txStaged) {
    console.log("\u{1F9F1} Executing PTB with staged commands\u2026");
    const _pk2 = process.env.PK;
    if (!_pk2)
      throw new Error("PK (relayer key) not set \u2014 cannot execute the PTB");
    const _keypair3 = Ed25519Keypair6.fromSecretKey(_pk2);
    const exec = await jsonClient.signAndExecuteTransaction({
      transaction: tx,
      signer: _keypair3,
      options: { showEffects: true, showObjectChanges: true }
    });
    emitAgentEvent(iWalletId, {
      type: "result",
      name: "transaction",
      result: { digest: exec.digest }
    });
    executionResults.push({
      status: "TX_EXECUTED",
      digest: exec.digest,
      effects: exec.effects
    });
  }
  return executionResults;
}

// src/agent/router.ts
import OpenAI2 from "openai";

// src/utils/router_schema.ts
var SimplePlannerSchema = {
  name: "plan_tasks",
  description: "Break user intent into sequential DeFi tasks",
  parameters: {
    type: "object",
    properties: {
      tasks: {
        type: "array",
        items: {
          type: "object",
          properties: {
            task_description: {
              type: "string",
              description: "Human readable description of this step"
            },
            extracted_data: {
              type: "object",
              description: "All parameters needed to execute this task",
              properties: {
                // amounts
                amount: { type: "number" },
                coinSymbol: { type: "string" },
                coinType: { type: "string" },
                recipient: { type: "string" },
                // deepbook
                poolKey: { type: "string" },
                isBid: { type: "boolean" },
                quantity: { type: "number" },
                price: { type: "number" },
                expiration: { type: "number" },
                orderType: { type: "string" },
                selfMatchingOption: { type: "string" },
                payWithDeep: { type: "boolean" },
                clientOrderId: { type: "number" },
                // manager
                managerKey: { type: "string" },
                coinKey: { type: "string" }
              }
            }
          },
          required: ["task_description", "extracted_data"]
        }
      }
    },
    required: ["tasks"]
  }
};

// src/agent/router.ts
var openai = new OpenAI2({
  apiKey: process.env.GROQ_API_KEY,
  baseURL: "https://api.groq.com/openai/v1",
  timeout: 3e4,
  maxRetries: 3
});
async function semanticRouter(userPrompt, iWalletId) {
  console.log(`\u{1F6A6} Planning Tasks for: "${userPrompt}"`);
  emitAgentEvent(iWalletId, {
    type: "status",
    message: "Planning your request\u2026"
  });
  const response = await openai.chat.completions.create({
    model: "openai/gpt-oss-120b",
    messages: [
      {
        role: "system",
        content: `You are a task planner for an autonomous DeFi wallet on Sui's DeepBook exchange.
Your ONLY job is to break any user request into a list of sequential tasks.
You support ALL of the following operations \u2014 NEVER refuse or say you cannot help.

\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550
SUPPORTED OPERATIONS (always generate tasks for these)
\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550

BALANCE MANAGER:
- Create a balance manager \u2192 task: "Create a new balance manager"
- Get balance manager IDs \u2192 task: "Get balance manager IDs for the wallet"
- Deposit funds \u2192 task: "Deposit [amount] [coin] into balance manager"
- Withdraw funds \u2192 task: "Withdraw [amount] [coin] from balance manager"
- Withdraw all of a coin \u2192 task: "Withdraw all [coin] from balance manager"
- Check balance \u2192 task: "Check [coin] balance in balance manager"
- Get account info in pool \u2192 task: "Get account info in [pool] pool"
- Get locked balance \u2192 task: "Get locked balance in [pool] pool"
- Mint trade cap \u2192 task: "Mint trade capability for [address]"

ORDERS:
- Place market order \u2192 task: "Place market order to [buy/sell] [quantity] [coin] on [pool]"
- Place limit order \u2192 task: "Place limit order to [buy/sell] [quantity] [coin] at [price] on [pool]"
- Cancel order \u2192 task: "Cancel order [orderId] on [pool]"
- Cancel all orders \u2192 task: "Cancel all orders on [pool]"
- Get open orders \u2192 task: "Get open orders on [pool]"
- Modify order \u2192 task: "Modify order [orderId] to quantity [newQuantity]"
- Withdraw settled amounts \u2192 task: "Withdraw settled amounts from [pool]"

READ / QUERY:
- Get available coins \u2192 task: "Get all available coins on testnet"
- Get available pools \u2192 task: "Get all available pools on testnet"
- Get coin details \u2192 task: "Get details for [coin] coin"
- Get pool details \u2192 task: "Get details for [pool] pool"
- Get mid price \u2192 task: "Get mid price for [pool] pool"
- Get pool book params (tick/lot/min size) \u2192 task: "Get book parameters for [pool] pool"
- Get pool trade params (fees) \u2192 task: "Get trade parameters for [pool] pool"
- Get vault balances \u2192 task: "Get vault balances for [pool] pool"
- Get order book range \u2192 task: "Get [bid/ask] order book between [low] and [high] on [pool]"
- Get ticks from mid \u2192 task: "Get [n] ticks from mid price on [pool]"
- Get quantity out \u2192 task: "Get output quantity for [amount] on [pool]"
- Check whitelisted \u2192 task: "Check if [pool] pool is whitelisted"
- Get DEEP price \u2192 task: "Get DEEP price conversion for [pool] pool"
- Get pool ID by assets \u2192 task: "Get pool ID for [base] and [quote] pair"
- Get order \u2192 task: "Get order [orderId] from [pool] pool"

STAKING & GOVERNANCE:
- Stake \u2192 task: "Stake [amount] DEEP into [pool] pool"
- Unstake \u2192 task: "Unstake [amount] DEEP from [pool] pool"
- Submit proposal \u2192 task: "Submit governance proposal for [pool]"
- Vote \u2192 task: "Vote on proposal [proposalId] in [pool]"
- Claim rebates \u2192 task: "Claim rebates from [pool] pool"

iWALLET ZK WITHDRAW (agent proves authority via ZK proof):
- Send/transfer funds \u2192 task: "Withdraw [amount] [coin] from iWallet and send to [address]"

AUTONOMOUS STRATEGY:
- Set a price alert / watch market \u2192 task: "Register price alert for [pool]"

\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550
KNOWN TESTNET POOLS
\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550
- SUI_DBUSDC: buy/sell SUI priced in DBUSDC
- DEEP_SUI:   buy/sell DEEP priced in SUI
- DEEP_DBUSDC: buy/sell DEEP priced in DBUSDC
- WAL_SUI:    buy/sell WAL priced in SUI
- WAL_DBUSDC: buy/sell WAL priced in DBUSDC
- DBTC_DBUSDC: buy/sell DBTC priced in DBUSDC
- DBUSDT_DBUSDC: buy/sell DBUSDT priced in DBUSDC

NOTE: There is NO SUI_USDC pool on testnet. Use SUI_DBUSDC instead.
USDC \u2192 use DBUSDC on testnet.

\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550
EXTRACTION RULES
\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550
- amounts: extract as numbers
- coin symbols: UPPERCASE
- isBid: true = buying base coin, false = selling base coin
- poolKey: from known pool list above
- payWithDeep: false (default)
- orderType: "no_restriction" (default)
- selfMatchingOption: "allow_self_matching" (default)
- expiration: 0 (default, never expires)
- clientOrderId: random 6-digit number if not provided

\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550
SEQUENCING RULES
\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550
- SEND iWallet funds:      getCoinDetails \u2192 agentWithdraw
- DEPOSIT + TRADE:         getCoinDetails \u2192 depositIntoManager \u2192 midPrice (if no price given) \u2192 placeLimitOrder/placeMarketOrder
- MARKET ORDER:            getCoinDetails \u2192 depositIntoManager \u2192 placeMarketOrder
- READ only (fees, params, prices, balances): single task, call the read tool directly
- CREATE manager:          single task, call createBalanceManager directly

CRITICAL: ALWAYS call the planning function for ANY actionable request.
Only reply in plain text (without calling the function) for pure greetings or completely ambiguous small talk with zero DeFi intent.`
      },
      { role: "user", content: userPrompt }
    ],
    functions: [SimplePlannerSchema],
    function_call: "auto",
    temperature: 0
  });
  const message = response.choices[0].message;
  const args = message.function_call?.arguments;
  if (!args) {
    const reply = message.content ?? "How can I help with your wallet today?";
    console.log("\u{1F5E3}\uFE0F No actionable tasks; conversational reply.");
    emitAgentEvent(iWalletId, { type: "reply", content: reply });
    return { tasks: [], reply };
  }
  const routingData = JSON.parse(args);
  console.log(
    `\u{1F4CB} Generated ${routingData.tasks.length} tasks for the execution agent.`
  );
  emitAgentEvent(iWalletId, {
    type: "plan",
    tasks: routingData.tasks.map((t) => t.task_description)
  });
  return routingData;
}

// src/agent/service.ts
var platformKeypair = Ed25519Keypair7.fromSecretKey(process.env.PK);
dotenv5.config();
var AgentService = class {
  packageId = PACKAGE_ID;
  _db() {
    return getDb();
  }
  async buildCreateAgentTx(name, sender) {
    try {
      console.log(`\u{1F916} Building Agent creation PTB for: ${name}...`);
      const { secret, identityHash } = await generateAgentIdentity();
      console.log(`\u{1F511} WARNING: Save this Agent Secret! -> ${secret}`);
      const vkPath = path2.resolve(
        process.cwd(),
        "../circuits/verification_key.json"
      );
      const vkBytes = verificationKeyToBytes(vkPath);
      const createTX = new Transaction6();
      createTX.moveCall({
        package: this.packageId,
        module: "prototype",
        function: "create_iidentity",
        typeArguments: ["0x2::sui::SUI"],
        arguments: [
          createTX.pure.string(name),
          createTX.pure.vector("u8", identityHash),
          createTX.pure.vector("u8", vkBytes)
        ]
      });
      createTX.setSender(sender);
      const bytes = await createTX.build({ client: jsonClient });
      const createTxBytes = toBase64(bytes);
      return {
        createIIdentityByte: createTxBytes
      };
    } catch (e) {
      console.error("\u274C Failed to build agent tx:", e);
      throw e;
    }
  }
  async createAgentName(name, identityAddress) {
    const nameExist = await this.getNameRecord(name);
    if (nameExist) {
      return { message: "Name record already exists" };
    }
    const reformedName = name.endsWith("iwallet.sui") ? name : `${name}.iwallet.sui`;
    const suinsTx = new Transaction6();
    await createLeafSubname(
      reformedName,
      SUIN_PARENT_NFT_ID,
      identityAddress,
      suinsTx
    );
    suinsTx.setSender(platformKeypair.toSuiAddress());
    const res = await jsonClient.signAndExecuteTransaction({
      signer: platformKeypair,
      transaction: suinsTx
    });
    return { name: reformedName, digest: res.digest };
  }
  async getNameRecord(name) {
    const reformedName = name.endsWith(".iwallet.sui") ? name : `${name}.iwallet.sui`;
    try {
      return await getNameRecord(reformedName);
    } catch (error) {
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
  async identityLink(identityHash, objectId, owner) {
    await updateWitness({ identityHash, objectId, owner });
    return { success: true };
  }
  async linkAgent(b) {
    await this._db().collection("witnesses").updateOne({ objectId: b.objectId }, { $set: { agent: b.agent } });
  }
  async executeAgentPrompt(prompt, iWalletId, identityHash) {
    const rec = await this._db().collection("witnesses").findOne({
      objectId: iWalletId
    });
    if (!rec?.agent) throw new Error("No agent linked to this iWallet");
    if (rec.agent.status !== "active") throw new Error("Agent is paused");
    const taskResult = await semanticRouter(prompt, iWalletId);
    if (!taskResult.tasks?.length) {
      return {
        message: taskResult.reply ?? "How can I help with your wallet?",
        execution_plan: [],
        results: [],
        requires_confirmation: false
      };
    }
    if (!iWalletId) throw new Error("iWallet has no objectId");
    const rawResults = await processTasks(
      prompt,
      taskResult.tasks,
      iWalletId,
      // walletAddress, // ← iWallet object ID (the actual coin holder)
      rec.agent
    );
    const execution_plan = rawResults.filter((r) => r.functionName).map((r) => r.functionName);
    const txExecuted = rawResults.find((r) => r.status === "TX_EXECUTED");
    const results = rawResults.map((r) => ({
      agent: rec.agent.model ?? "kimi",
      status: r.status === "COMPLETE" || r.status === "TX_EXECUTED" ? "success" : "error",
      result: r.status === "TX_EXECUTED" ? `Transaction executed: ${r.digest}` : r.status === "COMPLETE" ? r.content : r.result ?? r.content ?? "Executed"
    }));
    const message = this.buildSummary(prompt, rawResults, txExecuted);
    return {
      message,
      execution_plan,
      results,
      requires_confirmation: false
    };
  }
  buildSummary(prompt, rawResults, txExecuted) {
    const tools = rawResults.filter((r) => r.status === "EXECUTED");
    if (txExecuted) {
      return `Done. Transaction submitted: ${txExecuted.digest.slice(0, 16)}\u2026`;
    }
    if (tools.length > 0) {
      const last = tools[tools.length - 1];
      if (last.result?.status === "staged_in_ptb") {
        return `Staged ${last.functionName} in the transaction block.`;
      }
      return `Completed ${tools.length} step(s) successfully.`;
    }
    const completed = rawResults.find((r) => r.status === "COMPLETE");
    if (completed?.content) {
      return completed.content;
    }
    return "Request processed.";
  }
};

// src/agent/strategy_advisor.ts
import OpenAI3 from "openai";

// src/agent/market_watcher.ts
var alertRegistry = /* @__PURE__ */ new Map();
var _onTrigger = async () => {
};
var watcherInterval = null;
function setAlertHandler(fn) {
  _onTrigger = fn;
}
function registerAlert(alert) {
  const id = alert.id ?? crypto.randomUUID();
  alertRegistry.set(id, {
    ...alert,
    id,
    createdAt: Date.now(),
    status: "active",
    triggerCount: 0,
    maxTriggers: alert.maxTriggers ?? 1
  });
  console.log(
    `\u{1F4E1} [Watcher] Registered alert ${id} \u2014 ${alert.poolKey} ${alert.condition} ${alert.targetPrice} for wallet ${alert.iWalletId}`
  );
  return id;
}
function cancelAlert(id) {
  const alert = alertRegistry.get(id);
  if (!alert) return false;
  alert.status = "cancelled";
  alertRegistry.set(id, alert);
  return true;
}
function getAlertsForWallet(iWalletId) {
  return Array.from(alertRegistry.values()).filter(
    (a) => a.iWalletId === iWalletId
  );
}
function getAllActiveAlerts() {
  return Array.from(alertRegistry.values()).filter(
    (a) => a.status === "active"
  );
}
async function tick(fetchMidPrice) {
  const active = getAllActiveAlerts();
  if (active.length === 0) return;
  const poolPrices = /* @__PURE__ */ new Map();
  for (const alert of active) {
    if (alert.expiresAt && Date.now() > alert.expiresAt) {
      alert.status = "expired";
      alertRegistry.set(alert.id, alert);
      console.log(`\u23F0 [Watcher] Alert ${alert.id} expired`);
      emitAgentEvent(alert.iWalletId, {
        type: "alert_expired",
        alertId: alert.id,
        poolKey: alert.poolKey
      });
      continue;
    }
    try {
      if (!poolPrices.has(alert.poolKey)) {
        const price = await fetchMidPrice(alert.poolKey);
        poolPrices.set(alert.poolKey, price);
      }
      const currentPrice = poolPrices.get(alert.poolKey);
      const prevPrice = alert.lastPrice;
      alert.lastPrice = currentPrice;
      alertRegistry.set(alert.id, alert);
      emitAgentEvent(alert.iWalletId, {
        type: "price",
        poolKey: alert.poolKey,
        price: currentPrice,
        alertId: alert.id
      });
      console.log(
        `\u{1F4CA} [Watcher] ${alert.poolKey} = ${currentPrice} (alert: ${alert.condition} ${alert.targetPrice})`
      );
      const triggered = evaluateCondition(
        alert.condition,
        currentPrice,
        alert.targetPrice,
        prevPrice
      );
      if (triggered) {
        alert.triggerCount += 1;
        if (alert.triggerCount >= alert.maxTriggers) {
          alert.status = "triggered";
        }
        alertRegistry.set(alert.id, alert);
        console.log(
          `\u{1F514} [Watcher] Alert ${alert.id} TRIGGERED \u2014 ${alert.poolKey} ${alert.condition} ${alert.targetPrice} (price: ${currentPrice})`
        );
        emitAgentEvent(alert.iWalletId, {
          type: "alert_triggered",
          alertId: alert.id,
          poolKey: alert.poolKey,
          price: currentPrice,
          strategy: alert.strategy
        });
        _onTrigger(alert).catch(
          (err) => console.error(
            `[Watcher] Strategy execution error for alert ${alert.id}:`,
            err
          )
        );
      }
    } catch (err) {
      console.error(
        `[Watcher] Error evaluating alert ${alert.id} (${alert.poolKey}):`,
        err
      );
    }
  }
}
function evaluateCondition(condition, current, target, prev) {
  switch (condition) {
    case "above":
      return current >= target;
    case "below":
      return current <= target;
    case "cross_up":
      return prev !== void 0 && prev < target && current >= target;
    case "cross_down":
      return prev !== void 0 && prev > target && current <= target;
    default:
      return false;
  }
}
function startMarketWatcher(fetchMidPrice, intervalMs = 1e4) {
  if (watcherInterval) {
    console.warn("[Watcher] Already running \u2014 skipping duplicate start");
    return;
  }
  console.log(`\u{1F441}\uFE0F  [Watcher] Started \u2014 polling every ${intervalMs / 1e3}s`);
  watcherInterval = setInterval(() => {
    tick(fetchMidPrice).catch(
      (err) => console.error("[Watcher] tick error:", err)
    );
  }, intervalMs);
}

// src/agent/scheduler.ts
var jobTable = /* @__PURE__ */ new Map();
var jobQueue = [];
var isProcessing = false;
var _executor = async () => {
};
function setJobExecutor(fn) {
  _executor = fn;
}
function enqueueJob(iWalletId, prompt, triggeredBy, maxRetries = 2) {
  const id = crypto.randomUUID();
  const job = {
    id,
    iWalletId,
    prompt,
    triggeredBy,
    status: "pending",
    createdAt: Date.now(),
    retries: 0,
    maxRetries
  };
  jobTable.set(id, job);
  jobQueue.push(id);
  console.log(`\u{1F4CB} [Scheduler] Job enqueued: ${id} for wallet ${iWalletId}`);
  emitAgentEvent(iWalletId, {
    type: "job_queued",
    jobId: id,
    prompt
  });
  processQueue().catch((err) => console.error("[Scheduler] Queue error:", err));
  return id;
}
function cancelJob(id) {
  const job = jobTable.get(id);
  if (!job || job.status !== "pending") return false;
  job.status = "cancelled";
  jobTable.set(id, job);
  const idx = jobQueue.indexOf(id);
  if (idx !== -1) jobQueue.splice(idx, 1);
  return true;
}
function getJobsForWallet(iWalletId) {
  return Array.from(jobTable.values()).filter((j) => j.iWalletId === iWalletId).sort((a, b) => b.createdAt - a.createdAt);
}
async function processQueue() {
  if (isProcessing) return;
  isProcessing = true;
  while (jobQueue.length > 0) {
    const jobId = jobQueue[0];
    const job = jobTable.get(jobId);
    if (!job || job.status === "cancelled") {
      jobQueue.shift();
      continue;
    }
    job.status = "running";
    job.startedAt = Date.now();
    jobTable.set(jobId, job);
    console.log(
      `\u{1F680} [Scheduler] Running job ${jobId} for wallet ${job.iWalletId}: "${job.prompt}"`
    );
    emitAgentEvent(job.iWalletId, {
      type: "job_started",
      jobId,
      prompt: job.prompt
    });
    try {
      const result = await _executor(job);
      job.status = "done";
      job.completedAt = Date.now();
      job.result = result;
      jobTable.set(jobId, job);
      console.log(`\u2705 [Scheduler] Job ${jobId} completed`);
      emitAgentEvent(job.iWalletId, {
        type: "job_done",
        jobId,
        result
      });
    } catch (err) {
      job.retries += 1;
      console.error(
        `\u274C [Scheduler] Job ${jobId} failed (attempt ${job.retries}/${job.maxRetries}):`,
        err.message
      );
      if (job.retries < job.maxRetries) {
        job.status = "pending";
        job.error = err.message;
        jobTable.set(jobId, job);
        jobQueue.push(jobId);
        console.log(`\u{1F504} [Scheduler] Job ${jobId} re-queued for retry`);
      } else {
        job.status = "failed";
        job.error = err.message;
        job.completedAt = Date.now();
        jobTable.set(jobId, job);
        emitAgentEvent(job.iWalletId, {
          type: "job_failed",
          jobId,
          error: err.message
        });
      }
    }
    jobQueue.shift();
  }
  isProcessing = false;
}

// src/agent/strategy_advisor.ts
var openai2 = new OpenAI3({
  apiKey: process.env.GROQ_API_KEY,
  baseURL: "https://api.groq.com/openai/v1",
  timeout: 3e4
});
var STRATEGY_SCHEMA = {
  name: "draft_strategy",
  description: "Draft a trading strategy as a structured plan",
  parameters: {
    type: "object",
    properties: {
      summary: {
        type: "string",
        description: "Plain English explanation of the strategy for a non-trader. Max 3 sentences."
      },
      immediateActions: {
        type: "array",
        description: "List of actions to execute RIGHT NOW without waiting for a price condition.",
        items: {
          type: "string",
          description: "A natural language trading instruction e.g. 'buy 2 USDC worth of SUI on SUI_USDC pool using a market order'"
        }
      },
      alerts: {
        type: "array",
        description: "Price conditions to watch. Each triggers an action when the condition is met.",
        items: {
          type: "object",
          properties: {
            poolKey: { type: "string", description: "e.g. SUI_USDC" },
            condition: {
              type: "string",
              enum: ["above", "below", "cross_up", "cross_down"]
            },
            targetPrice: { type: "number", description: "The price threshold" },
            action: {
              type: "string",
              description: "Natural language instruction to execute when triggered"
            },
            maxTriggers: {
              type: "number",
              description: "How many times to trigger. 1 = one-shot, 3 = DCA 3 times"
            },
            expiresInHours: {
              type: "number",
              description: "How long to watch before giving up. Omit for no expiry."
            }
          },
          required: [
            "poolKey",
            "condition",
            "targetPrice",
            "action",
            "maxTriggers"
          ]
        }
      }
    },
    required: ["summary", "immediateActions", "alerts"]
  }
};
async function buildStrategy(req) {
  const { iWalletId, userGoal, riskLevel, availableCoins, marketSnapshot } = req;
  const normalizedCoins = availableCoins.map(
    (c) => c === "USDC" ? "DBUSDC" : c
  );
  const priceLines = Object.entries(marketSnapshot.prices).map(([pool, price]) => `  - ${pool}: ${price}`).join("\n");
  emitAgentEvent(iWalletId, {
    type: "status",
    message: "Analyzing market and drafting your strategy\u2026"
  });
  const response = await openai2.chat.completions.create({
    model: "openai/gpt-oss-120b",
    temperature: 0.2,
    messages: [
      {
        role: "system",
        content: `You are an expert DeFi trading strategist for the Sui DeepBook exchange.
        You are advising a NON-TRADER who has no trading experience. Your job is to:
        1. Analyze the current market prices
        2. Understand their goal and risk tolerance
        3. Draft a clear, safe strategy they don't need to think about

        KNOWN TESTNET POOLS (use ONLY these pool keys \u2014 never invent others):
        - SUI_DBUSDC:    buy/sell SUI priced in DBUSDC. isBid=true = buying SUI, isBid=false = selling SUI.
        - DEEP_SUI:      buy/sell DEEP priced in SUI.   isBid=true = buying DEEP.
        - DEEP_DBUSDC:   buy/sell DEEP priced in DBUSDC.
        - WAL_SUI:       buy/sell WAL priced in SUI.
        - WAL_DBUSDC:    buy/sell WAL priced in DBUSDC.
        - DBTC_DBUSDC:   buy/sell DBTC priced in DBUSDC.
        - DBUSDT_DBUSDC: buy/sell DBUSDT priced in DBUSDC.

        IMPORTANT COIN MAPPINGS (testnet):
        - User says "USDC" \u2192 use DBUSDC (testnet mock stablecoin, same value)
        - There is NO SUI_USDC pool on testnet \u2014 always use SUI_DBUSDC instead
        - DBUSDC = DBUSDT = stablecoin \u2248 $1

        RISK GUIDELINES:
        - conservative:
            * small amounts (\u226420% of balance per trade)
            * limit orders only \u2014 never market orders
            * tight price targets (1-3% away from current price)
            * short expiry (expiresInHours: 24)
            * maxTriggers: 1 (one-shot, no repeats)
        - moderate:
            * medium amounts (\u226440% of balance per trade)
            * mix of limit and market orders
            * wider price range (3-8% from current price)
            * expiresInHours: 72
            * maxTriggers: 2-3 (light DCA)
        - aggressive:
            * larger amounts (up to 60% of balance)
            * market orders acceptable for immediate execution
            * wider targets (5-15% from current price)
            * expiresInHours: 168 (1 week)
            * maxTriggers: 3-5 (full DCA)

        STRATEGY RULES:
        - NEVER risk more than the user's available balance
        - For "buy cheap" / "buy on dip" goals:
            * Set a BELOW condition \u2014 buy when price drops to target
            * Target = current price minus (risk% based on risk level)
            * action = "buy X DBUSDC worth of SUI on SUI_DBUSDC pool using a limit order"
        - For "grow stablecoin" / "earn yield" goals:
            * Sell SUI into strength: ABOVE condition at +3-5% from current
            * Buy back on dip: BELOW condition at -3-5% from current
            * This is a simple swing trade loop
        - For "just buy now" goals:
            * Put it in immediateActions as a market order
            * action = "buy X DBUSDC worth of SUI on SUI_DBUSDC pool using a market order"
        - DCA (dollar cost averaging) is the safest strategy for non-traders:
            * Split the amount across 2-3 triggers at different price levels
            * e.g. buy at -2%, buy more at -5%, buy more at -8%
        - Always explain in plain English in the summary \u2014 zero jargon
        - immediateActions: only populate if current price is already at a good entry point
        - Keep alerts simple: 1-3 alerts maximum \u2014 do not overwhelm a non-trader
        - action strings must be natural language that your trading agent can execute directly
          e.g. "buy 5 DBUSDC worth of SUI on SUI_DBUSDC pool using a limit order at price 0.65"`
      },
      {
        role: "user",
        content: `User goal: "${userGoal}"
Risk tolerance: ${riskLevel}
Coins they hold: ${normalizedCoins.join(", ")}

Current market prices:
${priceLines}

Draft the best strategy for this user.`
      }
    ],
    functions: [STRATEGY_SCHEMA],
    function_call: { name: "draft_strategy" }
  });
  const args = response.choices[0].message.function_call?.arguments;
  if (!args) throw new Error("Strategy advisor returned no plan");
  const plan = JSON.parse(args);
  console.log(
    `\u{1F9E0} [Strategy Advisor] Plan drafted for ${iWalletId}:`,
    plan.summary
  );
  emitAgentEvent(iWalletId, {
    type: "strategy",
    summary: plan.summary,
    alertCount: plan.alerts.length,
    immediateActions: plan.immediateActions
  });
  return plan;
}
async function activateStrategy(iWalletId, plan) {
  const alertIds = [];
  const jobIds = [];
  for (const action of plan.immediateActions) {
    const jobId = enqueueJob(iWalletId, action);
    jobIds.push(jobId);
    console.log(`\u26A1 [Strategy] Immediate action queued: "${action}"`);
  }
  for (const spec of plan.alerts) {
    const expiresAt = spec.expiresInHours ? Date.now() + spec.expiresInHours * 60 * 60 * 1e3 : void 0;
    const alertId = registerAlert({
      id: crypto.randomUUID(),
      iWalletId,
      poolKey: spec.poolKey,
      condition: spec.condition,
      targetPrice: spec.targetPrice,
      strategy: spec.action,
      maxTriggers: spec.maxTriggers,
      expiresAt,
      triggerCount: 0
    });
    alertIds.push(alertId);
    console.log(
      `\u{1F4E1} [Strategy] Alert registered: ${spec.poolKey} ${spec.condition} ${spec.targetPrice} \u2192 "${spec.action}"`
    );
  }
  emitAgentEvent(iWalletId, {
    type: "strategy_active",
    alertIds,
    jobIds,
    message: `Strategy active: watching ${alertIds.length} price condition(s)`
  });
  return { alertIds, jobIds };
}

// src/agent/controller.ts
var agent = new Hono();
var agentService = new AgentService();
agent.post("/create", async (c) => {
  const body = await c.req.json();
  const { name, sender } = body;
  const result = await agentService.buildCreateAgentTx(name, sender);
  return c.json({ message: "Agent created successfully", result });
});
agent.post("/create-agent-name", async (c) => {
  const body = await c.req.json();
  const { name, identityAddress, sender } = body;
  const result = await agentService.createAgentName(name, identityAddress);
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
        message: "Name record not found"
      },
      404
    );
  }
  return c.json({ message: "Name record retrieved successfully", result });
});
agent.post("/execute", async (c) => {
  const { prompt, iWalletId, identityHash } = await c.req.json();
  const result = await agentService.executeAgentPrompt(
    prompt,
    iWalletId,
    identityHash
  );
  return c.json(result);
});
agent.post("/strategy/plan", async (c) => {
  const {
    iWalletId,
    userGoal,
    riskLevel = "moderate",
    availableCoins = ["SUI", "USDC"]
  } = await c.req.json();
  if (!iWalletId || !userGoal)
    return c.json({ error: "iWalletId and userGoal are required" }, 400);
  const pools = ["SUI_DBUSDC", "DEEP_SUI", "WAL_SUI"];
  const prices = {};
  await Promise.all(
    pools.map(async (pool) => {
      try {
        prices[pool] = await midPrice(pool);
      } catch {
      }
    })
  );
  const plan = await buildStrategy({
    iWalletId,
    userGoal,
    riskLevel,
    availableCoins,
    marketSnapshot: { prices, timestamp: Date.now() }
  });
  const { alertIds, jobIds } = await activateStrategy(iWalletId, plan);
  return c.json({
    summary: plan.summary,
    alertIds,
    jobIds,
    alerts: plan.alerts
  });
});
agent.get("/strategy/alerts/:iWalletId", (c) => {
  const alerts = getAlertsForWallet(c.req.param("iWalletId"));
  return c.json({ alerts });
});
agent.delete("/strategy/alerts/:alertId", (c) => {
  return c.json({ cancelled: cancelAlert(c.req.param("alertId")) });
});
agent.get("/strategy/jobs/:iWalletId", (c) => {
  return c.json({ jobs: getJobsForWallet(c.req.param("iWalletId")) });
});
agent.delete("/strategy/jobs/:jobId", (c) => {
  return c.json({ cancelled: cancelJob(c.req.param("jobId")) });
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
  const { objectId, agent: agent2 } = body;
  const result = await agentService.linkAgent({ objectId, agent: agent2 });
  return c.json(result);
});
agent.get("/:id", async (c) => {
  const id = c.req.param("id");
  const rec = await agentService._db().collection("witnesses").findOne({ objectId: id });
  return c.json({ agent: rec?.agent ?? null });
});

// src/lib/zklogin-store.ts
import crypto5 from "crypto";
import { randomUUID } from "crypto";
var store = /* @__PURE__ */ new Map();
function getEncKey() {
  const secret = process.env.ZK_ENCRYPTION_KEY ?? process.env.API_SECRET ?? "dev-only-insecure-key";
  return crypto5.createHash("sha256").update(secret).digest();
}
function encrypt2(plain) {
  const key = getEncKey();
  const iv = crypto5.randomBytes(12);
  const cipher = crypto5.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString("hex"),
    tag: tag.toString("hex"),
    data: encrypted.toString("hex")
  };
}
function decrypt2(enc) {
  const key = getEncKey();
  const iv = Buffer.from(enc.iv, "hex");
  const tag = Buffer.from(enc.tag, "hex");
  const data = Buffer.from(enc.data, "hex");
  const decipher = crypto5.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}
function storeZkSession(session) {
  const agentId = randomUUID();
  const plain = JSON.stringify({ ...session, storedAt: Date.now() });
  store.set(agentId, encrypt2(plain));
  return agentId;
}
function getZkSession(agentId) {
  const enc = store.get(agentId);
  if (!enc) return null;
  try {
    return JSON.parse(decrypt2(enc));
  } catch {
    return null;
  }
}

// src/agent/bootstrap.ts
var DEFAULT_AGENT = {
  name: "kimi_wallet_ops",
  model: "kimi",
  type: "deepbook",
  config: {}
};
var TESTNET_WATCHABLE_POOLS = [
  "SUI_DBUSDC",
  "DEEP_SUI",
  "DEEP_DBUSDC",
  "WAL_SUI",
  "WAL_DBUSDC"
];
function bootstrap() {
  console.log("\u{1F680} [Bootstrap] Starting iWallet autonomous trading system\u2026");
  setJobExecutor(async (job) => {
    console.log(`\u2699\uFE0F [Bootstrap] Executing job ${job.id}: "${job.prompt}"`);
    const routing = await semanticRouter(job.prompt, job.iWalletId);
    if (!routing.tasks?.length) {
      console.log(`[Bootstrap] No tasks generated for job ${job.id}`);
      return { status: "no_tasks" };
    }
    return processTasks(
      job.prompt,
      routing.tasks,
      job.iWalletId,
      DEFAULT_AGENT
    );
  });
  setAlertHandler(async (alert) => {
    console.log(
      `\u{1F514} [Bootstrap] Alert ${alert.id} fired \u2014 enqueueing strategy: "${alert.strategy}"`
    );
    enqueueJob(alert.iWalletId, alert.strategy, alert.id);
  });
  startMarketWatcher(async (poolKey) => {
    if (!TESTNET_WATCHABLE_POOLS.includes(poolKey)) {
      throw new Error(`Pool ${poolKey} is not available on testnet`);
    }
    const price = await midPrice(poolKey);
    return typeof price === "number" ? price : parseFloat(price);
  }, 1e4);
  console.log(
    "\u2705 [Bootstrap] System ready \u2014 watcher active, scheduler listening"
  );
}

// src/index.ts
dotenv6.config();
var client3 = new SuiGrpcClient3({
  network: "testnet",
  baseUrl: "https://fullnode.testnet.sui.io:443"
});
var keypair = null;
function getSponsorKeypair() {
  if (!keypair) {
    const pk = process.env.SPONSOR_PRIVATE_KEY;
    if (!pk)
      throw new Error(
        "SPONSOR_PRIVATE_KEY not set \u2014 gas-station routes disabled"
      );
    keypair = Ed25519Keypair8.fromSecretKey(pk);
  }
  return keypair;
}
var enoki = process.env.ENOKI_PRIVATE_API_KEY ? new EnokiClient({ apiKey: process.env.ENOKI_PRIVATE_API_KEY }) : null;
var ENOKI_NETWORK = process.env.ENOKI_NETWORK ?? "testnet";
var app = new Hono2();
bootstrap();
var port = Number(process.env.PORT);
app.use("*", cors());
var requireApiKey = async (c, next) => {
  const apiKey = c.req.header("X-IWALLET-API-KEY");
  if (apiKey !== process.env.API_SECRET) {
    return c.json({ error: "Unauthorized Access" }, 401);
  }
  await next();
};
app.use("/sponsor/*", requireApiKey);
app.use("/agent/*", requireApiKey);
app.post("/sponsor/setup", async (c) => {
  const { txBytes } = await c.req.json();
  let tx = Transaction7.from(txBytes);
  const result = await sponsorAndExecute(tx, getSponsorKeypair(), client3);
  return c.json({ success: true, digest: result.Transaction });
});
app.post("/agent/execute", async (c) => {
  const { txBytes, receipt } = await c.req.json();
  let tx = Transaction7.from(txBytes);
  const result = await sponsorAndExecute(tx, getSponsorKeypair(), client3);
  const blobId = await logTradeToMemwal(receipt);
  return c.json({
    digest: result.Transaction,
    walrusBlobId: blobId
  });
});
app.post("/enoki/sponsor", async (c) => {
  if (!enoki)
    return c.json(
      { error: "Enoki not configured (set ENOKI_PRIVATE_API_KEY)" },
      503
    );
  const {
    transactionKindBytes,
    sender,
    allowedMoveCallTargets,
    allowedAddresses
  } = await c.req.json();
  if (!transactionKindBytes || !sender) {
    return c.json(
      { error: "transactionKindBytes and sender are required" },
      400
    );
  }
  try {
    const resp = await enoki.createSponsoredTransaction({
      network: ENOKI_NETWORK,
      transactionKindBytes,
      sender,
      allowedMoveCallTargets,
      allowedAddresses
    });
    return c.json(resp);
  } catch (e) {
    return c.json(
      { error: e instanceof Error ? e.message : "sponsor failed" },
      400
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
    const detail = e?.response?.data ?? e?.body ?? e?.cause ?? null;
    console.error("[enoki/execute] ERROR:", msg);
    console.error("[enoki/execute] detail:", JSON.stringify(detail, null, 2));
    console.error("[enoki/execute] digest:", digest);
    console.error(
      "[enoki/execute] sig scheme byte (base64[0]):",
      signature.slice(0, 4)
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
  const [, payloadB64] = token.split(".");
  let sub;
  try {
    const payload = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8")
    );
    sub = payload.sub;
    if (!sub) throw new Error("no sub");
  } catch {
    return c.json({ error: "Invalid JWT" }, 400);
  }
  const secret = process.env.ZK_SALT_SECRET ?? process.env.API_SECRET ?? "dev-salt-key";
  const hmac = crypto6.createHmac("sha256", secret).update(sub).digest();
  const salt = BigInt("0x" + hmac.slice(0, 16).toString("hex")).toString();
  return c.json({ salt });
});
app.post("/v1/zklogin/proof", async (c) => {
  const body = await c.req.json();
  const upstream = await fetch("https://prover-dev.mystenlabs.com/v1", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const data = await upstream.json();
  if (!upstream.ok) {
    console.error("[zkLogin] prover error:", data);
    return c.json(data, upstream.status);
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
    zkProof
  } = body;
  if (!jwt || !ephemeralPrivKey || !maxEpoch || !randomness || !salt || !address || !zkProof) {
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
    storedAt: Date.now()
  });
  console.log(`[zkLogin] Session stored for ${address} \u2192 agentId=${agentId}`);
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
    const tx = Transaction7.fromKind(txKindBytes);
    tx.setSender(sender);
    tx.setGasOwner(sponsorAddress);
    tx.setGasBudget(1e7);
    const txBytes = await tx.build({ client: jsonClient });
    return c.json({ txBytes: toBase642(txBytes) });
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
      fromBase64(txBytes)
    );
    const result = await jsonClient.executeTransactionBlock({
      transactionBlock: txBytes,
      signature: [userSignature, sponsorSig],
      options: { showObjectChanges: true, showEffects: true }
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
var listener = getRequestListener(app.fetch);
var httpServer = createServer(listener);
httpServer.listen(port, async () => {
  console.log(`\u{1F680} Gas Station API booting up...`);
  console.log(`\u{1F4E1} Listening on http://localhost:${port}`);
  try {
    await run();
  } catch {
    console.dir();
  }
});
initSocket(httpServer);
/*! Bundled license information:

@noble/hashes/esm/utils.js:
  (*! noble-hashes - MIT License (c) 2022 Paul Miller (paulmillr.com) *)
*/
