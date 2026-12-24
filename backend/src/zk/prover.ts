import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { bcs } from '@mysten/sui/bcs';
import {
  BN254_R,
  bytesToBigIntLE,
  fieldToBytes32LE,
  serializeProofToLE,
  verificationKeyToBytes,
} from './vk.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const localRequire = createRequire(import.meta.url);

const { buildPoseidon } = localRequire('circomlibjs') as {
  buildPoseidon: () => Promise<any>;
};
export const snarkjs = localRequire('snarkjs') as {
  groth16: {
    fullProve: (
      input: Record<string, string>,
      wasmPath: string,
      zkeyPath: string,
    ) => Promise<{
      proof: { pi_a: string[]; pi_b: string[][]; pi_c: string[] };
      publicSignals: string[];
    }>;
    verify: (
      vkJson: any,
      publicSignals: string[],
      proof: { pi_a: string[]; pi_b: string[][]; pi_c: string[] },
    ) => Promise<boolean>;
  };
};
export const { keccak_256 } = localRequire('@noble/hashes/sha3') as {
  keccak_256: (data: Uint8Array) => Uint8Array;
};

/**
 * Resolve circuit paths inside `ts_openrouter_agent/backend/circuits`.
 */
const BACKEND_ROOT = path.resolve(__dirname, '../..');
export const CIRCUIT_DIR = path.resolve(
  process.env.IWALLET_CIRCUITS_DIR || path.join(BACKEND_ROOT, 'circuits'),
);
export const CIRCUIT_WASM_PATH = path.join(CIRCUIT_DIR, 'iwallet_js/iwallet.wasm');
export const CIRCUIT_ZKEY_PATH = path.join(CIRCUIT_DIR, 'iwallet_final.zkey');
export const CIRCUIT_VK_PATH = path.join(CIRCUIT_DIR, 'verification_key.json');

let poseidonInstance: any = null;
export async function getPoseidon() {
  if (!poseidonInstance) {
    poseidonInstance = await buildPoseidon();
  }
  return poseidonInstance;
}

export async function generatePoseidonIdentity(customSecret?: string, customSalt?: string) {
  const poseidon = await getPoseidon();
  const secretBigInt = customSecret
    ? BigInt(customSecret)
    : bytesToBigIntLE(crypto.randomBytes(31)) % BN254_R;
  const saltBigInt = customSalt
    ? BigInt(customSalt)
    : bytesToBigIntLE(crypto.randomBytes(31)) % BN254_R;

  const wRaw = poseidon([secretBigInt, saltBigInt]);
  const wField = poseidon.F.toObject(wRaw) as bigint;

  const hashRaw = poseidon([wField]);
  const identityHashField = poseidon.F.toObject(hashRaw) as bigint;

  const identityHashLE = fieldToBytes32LE(identityHashField);
  const identityHashHex = '0x' + Buffer.from(identityHashLE).toString('hex');

  return {
    zk_secret: secretBigInt.toString(),
    salt: saltBigInt.toString(),
    w: wField.toString(),
    identityHashDec: identityHashField.toString(),
    identityHashLE,
    identityHashHex,
  };
}

/**
 * Formats any Sui Move type string to match `std::type_name::with_defining_ids<T>()` byte-for-byte:
 * 64-char zero-padded lowercase hex package IDs WITHOUT a leading `0x`, preserving module & struct casing.
 * Example: `0x2::sui::SUI` -> `0000000000000000000000000000000000000000000000000000000000000002::sui::SUI`.
 */
export function canonicalMoveCoinKey(coinType: string): string {
  const trimmed = String(coinType || '').trim();
  if (!trimmed) return '';
  return trimmed.replace(
    /(^|[<,]\s*)(?:0x)?([0-9a-fA-F]{1,64})::/g,
    (_match, prefix: string, hex: string) => {
      return `${prefix}${hex.toLowerCase().padStart(64, '0')}::`;
    }
  );
}

/**
 * Intent hash computation — mirrors `iwallet::vault::withdraw_with_proof` (when `coinTypeOrKey`
 * is provided) or legacy `iwallet::prototype::withdraw_with_proof_v2` / object proofs (when omitted):
 *   1. keccak256(nonce || bcs(amount: u64) || bcs(recipient: address) [|| utf8(canonical_coin_key<T>())])
 *   2. mask byte[0] &= 0x1F (caps scalar < 2^253 < BN254_R)
 *   3. reverse 32 bytes to Little-Endian for Arkworks / sui::groth16
 */
export function computeIntentHash(
  nonce: Uint8Array,
  amount: bigint,
  recipient: string,
  coinTypeOrKey?: string | null,
): Uint8Array {
  const amountBytes = bcs.u64().serialize(amount).toBytes();
  const recipientBytes = bcs.Address.serialize(recipient).toBytes();
  const coinKeyBytes =
    coinTypeOrKey && coinTypeOrKey.trim()
      ? new TextEncoder().encode(canonicalMoveCoinKey(coinTypeOrKey))
      : new Uint8Array(0);

  const buf = new Uint8Array(
    nonce.length + amountBytes.length + recipientBytes.length + coinKeyBytes.length,
  );
  buf.set(nonce, 0);
  buf.set(amountBytes, nonce.length);
  buf.set(recipientBytes, nonce.length + amountBytes.length);
  if (coinKeyBytes.length > 0) {
    buf.set(coinKeyBytes, nonce.length + amountBytes.length + recipientBytes.length);
  }

  const h = keccak_256(buf);
  h[0] = h[0] & 0x1f;
  h.reverse();
  return h;
}

export async function generateGroth16Proof(opts: {
  w?: string | bigint;
  zk_secret?: string | bigint;
  salt?: string | bigint;
  identityHashLE: Uint8Array;
  nonce?: Uint8Array;
  amount: bigint;
  recipient: string;
  coinType?: string | null;
}) {
  const nonce = opts.nonce ?? crypto.randomBytes(32);
  const poseidon = await getPoseidon();

  let wBigInt: bigint;
  if (opts.w) {
    wBigInt = BigInt(opts.w);
  } else if (opts.zk_secret && opts.salt) {
    const wRaw = poseidon([BigInt(opts.zk_secret), BigInt(opts.salt)]);
    wBigInt = poseidon.F.toObject(wRaw) as bigint;
  } else {
    throw new Error('Must provide w or (zk_secret, salt) for Groth16 proof generation');
  }

  const idHashRaw = poseidon([wBigInt]);
  const identityHashField = poseidon.F.toObject(idHashRaw) as bigint;

  const intentHashBytes = computeIntentHash(nonce, opts.amount, opts.recipient, opts.coinType);
  const intentField = bytesToBigIntLE(intentHashBytes);

  const circuitInput = {
    w: wBigInt.toString(),
    identity_hash: identityHashField.toString(),
    intent_hash: intentField.toString(),
  };

  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    circuitInput,
    CIRCUIT_WASM_PATH,
    CIRCUIT_ZKEY_PATH,
  );

  // Verify the Groth16 proof off-chain against verification_key.json
  const vkJson = JSON.parse(fs.readFileSync(CIRCUIT_VK_PATH, 'utf-8'));
  const isValid = await snarkjs.groth16.verify(vkJson, publicSignals, proof);
  if (!isValid) {
    throw new Error(
      'ZK_GROTH16_PROOF_INVALID: Generated Groth16 ZK proof failed verification against verification_key.json.',
    );
  }

  const proofBytes = serializeProofToLE(proof);
  const publicInputsBytes = new Uint8Array(64);
  publicInputsBytes.set(opts.identityHashLE, 0);
  publicInputsBytes.set(intentHashBytes, 32);

  return {
    proofBytes,
    publicInputsBytes,
    intentHashBytes,
    nonce,
    publicSignals,
    proof,
    verified: true,
  };
}

export function getCircuitVerificationKeyBytes(): Uint8Array {
  return verificationKeyToBytes(CIRCUIT_VK_PATH);
}
