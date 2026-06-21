import path from "node:path";
import * as crypto from "node:crypto";
import { buildPoseidon } from "circomlibjs";
import * as snarkjs from "snarkjs";
import { keccak_256 } from "@noble/hashes/sha3";
import { getWitnessSecret } from "../lib/db.ts";
import { serializeProofToLE, fieldToBytes32LE } from "../agent/vk.ts";

const CIRCUITS =
  process.env.CIRCUITS_DIR ?? path.join(process.cwd(), "circuits");
const WASM = path.join(CIRCUITS, "iwallet_js/iwallet.wasm");
const ZKEY = path.join(CIRCUITS, "iwallet_final.zkey");

function leToBigInt(b: Uint8Array): bigint {
  let v = 0n;
  for (let i = b.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(b[i]);
  return v;
}

// ── 1. Identity creation (unchanged) ──
export async function generateAgentIdentity(): Promise<{
  secret: string;
  identityHash: Uint8Array;
}> {
  const poseidon = await buildPoseidon();
  const secretBytes = crypto.randomBytes(31);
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

// ── intent hash — mirrors the Move contract exactly ──
function computeIntentHash(
  nonce: Uint8Array,
  amount: bigint,
  recipient: string,
): Uint8Array {
  const amountLE = fieldToBytes32LE(amount).slice(0, 8); // bcs u64 = 8 LE bytes
  const recipient32 = Buffer.from(
    recipient.replace(/^0x/, "").padStart(64, "0"),
    "hex",
  ); // addr = 32 bytes
  const data = Buffer.concat([
    Buffer.from(nonce),
    Buffer.from(amountLE),
    recipient32,
  ]);
  const h = keccak_256(data); // 32 bytes
  h[0] = h[0] & 0x1f; // mask first byte
  h.reverse(); // reverse → LE
  return h;
}

// ── 2. Withdrawal proof — what the agent calls to move funds ──
export async function generateWithdrawProof(opts: {
  identityRef: string; // objectId (or identityHash hex) — to fetch w
  identityHashBytes: Uint8Array; // the stored identity_hash, LE
  nonce: Uint8Array;
  amount: bigint;
  recipient: string;
}): Promise<{
  proofBytes: Uint8Array;
  publicInputsBytes: Uint8Array;
  intentHashBytes: Uint8Array;
}> {
  // …after you build `input`:

  const w = await getWitnessSecret(opts.identityRef);
  const poseidon = await buildPoseidon();
  const identityHashField = poseidon.F.toObject(poseidon([BigInt(w)]));
  const intentHashBytes = computeIntentHash(
    opts.nonce,
    opts.amount,
    opts.recipient,
  );

  const input = {
    w,
    identity_hash: identityHashField.toString(),
    intent_hash: leToBigInt(intentHashBytes).toString(),
  };

  const _p = await buildPoseidon();
  const recomputed = _p.F.toObject(_p([BigInt(w)])).toString();
  console.log("recomputed Poseidon(w):", recomputed);
  console.log("provided identity_hash:", input.identity_hash);
  console.log("match:", recomputed === input.identity_hash);

  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    input,
    WASM,
    ZKEY,
  );

  const publicInputsBytes = Buffer.concat(
    publicSignals.map((s: string) => Buffer.from(fieldToBytes32LE(BigInt(s)))),
  );
  const proofBytes = serializeProofToLE(proof);

  return { proofBytes, publicInputsBytes, intentHashBytes };
}
