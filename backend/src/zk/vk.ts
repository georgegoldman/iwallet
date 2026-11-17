import fs from 'node:fs';

/**
 * BN254 Groth16 Verification Key & Proof Serialization (Arkworks 0.4 Little-Endian format)
 * Used by Sui's native `sui::groth16` BN254 verifier in `prototype.move`.
 */

export const BN254_R =
  21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const BN254_Q =
  21888242871839275222246405745257275088696311157297823662689037894645226208583n;
const BN254_Q_HALF = (BN254_Q - 1n) / 2n;

function fpIsNeg(y: bigint): boolean {
  return y > BN254_Q_HALF;
}

function fp2IsNeg(c0: bigint, c1: bigint): boolean {
  if (c1 === 0n) return fpIsNeg(c0);
  return fpIsNeg(c1);
}

export function fieldToBytes32LE(x: bigint): Uint8Array {
  const out = new Uint8Array(32);
  let v = ((x % BN254_Q) + BN254_Q) % BN254_Q;
  for (let i = 0; i < 32; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

export function bytesToBigIntLE(b: Uint8Array): bigint {
  let v = 0n;
  for (let i = b.length - 1; i >= 0; i--) {
    v = (v << 8n) | BigInt(b[i]);
  }
  return v;
}

function g1Compressed(p: string[]): Uint8Array {
  const x = BigInt(p[0]);
  const y = BigInt(p[1]);
  const out = fieldToBytes32LE(x);
  if (fpIsNeg(y)) out[31] |= 0x80;
  return out;
}

function g2Compressed(p: string[][]): Uint8Array {
  const out = new Uint8Array(64);
  out.set(fieldToBytes32LE(BigInt(p[0][0])), 0);
  out.set(fieldToBytes32LE(BigInt(p[0][1])), 32);
  if (fp2IsNeg(BigInt(p[1][0]), BigInt(p[1][1]))) out[63] |= 0x80;
  return out;
}

function u64LE(n: number): Uint8Array {
  const out = new Uint8Array(8);
  let v = BigInt(n);
  for (let i = 0; i < 8; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

export function verificationKeyToBytes(vkOrPath: string | Record<string, any>): Uint8Array {
  const vk =
    typeof vkOrPath === 'string' ? JSON.parse(fs.readFileSync(vkOrPath, 'utf8')) : vkOrPath;
  const parts: Uint8Array[] = [
    g1Compressed(vk.vk_alpha_1),
    g2Compressed(vk.vk_beta_2),
    g2Compressed(vk.vk_gamma_2),
    g2Compressed(vk.vk_delta_2),
    u64LE(vk.IC.length),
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

export function serializeProofToLE(proof: {
  pi_a: string[];
  pi_b: string[][];
  pi_c: string[];
}): Uint8Array {
  const a = g1Compressed(proof.pi_a);
  const b = g2Compressed(proof.pi_b);
  const c = g1Compressed(proof.pi_c);
  const out = new Uint8Array(128);
  out.set(a, 0);
  out.set(b, 32);
  out.set(c, 96);
  return out;
}
