'use client';

import { keccak_256 } from '@noble/hashes/sha3.js';
import { Keypair, PublicKey, Transaction } from '@solana/web3.js';
import {
  BN254_R,
  DEFAULT_CIRCUIT_WASM_URL,
  DEFAULT_CIRCUIT_ZKEY_URL,
  bytesToHex,
  hexToBytes,
} from './zkClient';

export const SOLANA_CHAIN_DOMAIN = 2n; // 1 = Sui, 2 = Solana, 3 = Stellar
const INTENT_DOMAIN_TAG = new TextEncoder().encode('IWALLET_SOLANA_V1');
const LOCAL_SOL_KEY_PREFIX = 'iwallet:solana:zk_witness:v1:';
const LOCAL_SOL_OWNER_PREFIX = 'iwallet:solana:device_owner:v1:';

export interface LocalSolanaZkIdentity {
  ownerAddress: string;
  masterSecret: string;
  wSolana: string;
  identityHashDec: string;
  identityHashHex: string;
  createdAt: string;
}

export interface DeviceSolanaOwner {
  ownerAddress: string;
  keypair: Keypair;
}

let poseidonPromise: Promise<any> | null = null;
async function loadPoseidon() {
  if (!poseidonPromise) {
    poseidonPromise = import('circomlibjs').then((m) => m.buildPoseidon());
  }
  return poseidonPromise;
}

function fieldDecToBe32(decStr: string): Uint8Array {
  const hex = BigInt(decStr).toString(16).padStart(64, '0');
  if (hex.length > 64) {
    throw new Error(`BN254 field element overflow: ${decStr}`);
  }
  return hexToBytes(hex);
}

function bytesToBigIntBE(bytes: Uint8Array): bigint {
  let out = 0n;
  for (const b of bytes) {
    out = (out << 8n) | BigInt(b);
  }
  return out;
}

/**
 * Wallet-less, zero-friction on-device Solana owner keypair scoped to the signed-in iWallet user.
 * The Ed25519 secret key stays strictly on the user's device (never sent to the backend) and is
 * paired with WebAuthn Passkey verification + backend gas sponsorship so users never need Phantom,
 * Solflare, browser extensions, or gas fees.
 */
export function getOrCreateDeviceSolanaOwner(userKey: string): DeviceSolanaOwner {
  const cleanKey = (userKey || 'default').trim().toLowerCase();
  const storageKey = `${LOCAL_SOL_OWNER_PREFIX}${cleanKey}`;
  if (typeof window !== 'undefined') {
    const existing = window.localStorage.getItem(storageKey);
    if (existing) {
      try {
        const parsed = JSON.parse(existing) as { secretKeyBase64?: string };
        if (parsed?.secretKeyBase64) {
          const raw = Uint8Array.from(atob(parsed.secretKeyBase64), (c) => c.charCodeAt(0));
          if (raw.length === 64) {
            const kp = Keypair.fromSecretKey(raw);
            return { ownerAddress: kp.publicKey.toBase58(), keypair: kp };
          }
        }
      } catch {
        // regenerate cleanly below
      }
    }
  }

  const kp = Keypair.generate();
  if (typeof window !== 'undefined') {
    let bin = '';
    for (let i = 0; i < kp.secretKey.length; i++) {
      bin += String.fromCharCode(kp.secretKey[i]!);
    }
    window.localStorage.setItem(
      storageKey,
      JSON.stringify({
        ownerAddress: kp.publicKey.toBase58(),
        secretKeyBase64: btoa(bin),
        createdAt: new Date().toISOString(),
      })
    );
  }
  return { ownerAddress: kp.publicKey.toBase58(), keypair: kp };
}

/**
 * Partial-signs a gas-sponsored Solana Vault transaction locally on-device with zero wallet popups.
 */
export function signSolanaTxOnDevice(keypair: Keypair, transactionBase64: string): string {
  const raw = Uint8Array.from(atob(transactionBase64), (c) => c.charCodeAt(0));
  const tx = Transaction.from(raw);
  tx.partialSign(keypair);
  const serialized = tx.serialize({ requireAllSignatures: false });
  let bin = '';
  for (let i = 0; i < serialized.length; i++) {
    bin += String.fromCharCode(serialized[i]!);
  }
  return btoa(bin);
}

/**
 * Prompts the user's enrolled WebAuthn Passkey (TouchID / FaceID / device PIN) to authorize
 * sensitive Solana Vault owner mutations (activation, limit updates, kill-switch) with zero
 * wallet extension popups. Gracefully returns false when no Passkey is enrolled on this device.
 */
export async function verifySolanaActionWithPasskey(
  credentialIdBase64Url?: string | null
): Promise<boolean> {
  if (
    typeof window === 'undefined' ||
    !credentialIdBase64Url ||
    !window.PublicKeyCredential ||
    !navigator.credentials?.get
  ) {
    return false;
  }
  const norm = credentialIdBase64Url.replace(/-/g, '+').replace(/_/g, '/');
  const pad = norm.length % 4 === 0 ? norm : norm + '='.repeat(4 - (norm.length % 4));
  const rawId = Uint8Array.from(atob(pad), (c) => c.charCodeAt(0));
  const challenge = new Uint8Array(32);
  crypto.getRandomValues(challenge);
  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge,
      allowCredentials: [{ id: rawId, type: 'public-key' }],
      userVerification: 'preferred',
      timeout: 60_000,
    },
  });
  if (!assertion) {
    throw new Error('Passkey verification was cancelled.');
  }
  return true;
}

/**
 * Generates or loads a device-local domain-separated Solana ZK witness:
 *   w_solana = Poseidon(master_secret, 2)
 *   identity_hash = Poseidon(w_solana)
 * Never sent to the backend — only `identityHashHex` is committed on-chain.
 */
export async function getOrCreateLocalSolanaZkIdentity(
  ownerAddress: string
): Promise<LocalSolanaZkIdentity> {
  const storageKey = `${LOCAL_SOL_KEY_PREFIX}${ownerAddress}`;
  if (typeof window !== 'undefined') {
    const existingRaw = window.localStorage.getItem(storageKey);
    if (existingRaw) {
      try {
        const parsed = JSON.parse(existingRaw) as LocalSolanaZkIdentity;
        if (parsed?.wSolana && parsed?.identityHashHex) {
          return parsed;
        }
      } catch {
        // regenerate below
      }
    }
  }

  const poseidon = await loadPoseidon();
  const randomBytes = new Uint8Array(31);
  crypto.getRandomValues(randomBytes);
  const masterSecret = bytesToBigIntBE(randomBytes) % BN254_R;
  const wSolana = poseidon.F.toObject(
    poseidon([masterSecret, SOLANA_CHAIN_DOMAIN])
  ) as bigint;
  const identityHashField = poseidon.F.toObject(poseidon([wSolana])) as bigint;
  const identityHashBe = fieldDecToBe32(identityHashField.toString());

  const record: LocalSolanaZkIdentity = {
    ownerAddress,
    masterSecret: masterSecret.toString(),
    wSolana: wSolana.toString(),
    identityHashDec: identityHashField.toString(),
    identityHashHex: '0x' + bytesToHex(identityHashBe),
    createdAt: new Date().toISOString(),
  };

  if (typeof window !== 'undefined') {
    window.localStorage.setItem(storageKey, JSON.stringify(record));
  }
  return record;
}

export function getStoredSolanaZkIdentity(ownerAddress: string): LocalSolanaZkIdentity | null {
  if (typeof window === 'undefined') return null;
  const raw = window.localStorage.getItem(`${LOCAL_SOL_KEY_PREFIX}${ownerAddress}`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as LocalSolanaZkIdentity;
  } catch {
    return null;
  }
}

export function computeSolanaIntentHashClient(
  vaultPdaBase58: string,
  nonce: Uint8Array,
  amountLamports: bigint,
  recipientBase58: string
): Uint8Array {
  const vaultBytes = new PublicKey(vaultPdaBase58).toBytes();
  const recipientBytes = new PublicKey(recipientBase58).toBytes();
  const amountLe = new Uint8Array(8);
  new DataView(amountLe.buffer).setBigUint64(0, amountLamports, true);

  const preimage = new Uint8Array(
    INTENT_DOMAIN_TAG.length + 32 + 32 + 8 + 32
  );
  let off = 0;
  preimage.set(INTENT_DOMAIN_TAG, off);
  off += INTENT_DOMAIN_TAG.length;
  preimage.set(vaultBytes, off);
  off += 32;
  preimage.set(nonce, off);
  off += 32;
  preimage.set(amountLe, off);
  off += 8;
  preimage.set(recipientBytes, off);

  const digest = new Uint8Array(keccak_256(preimage));
  digest[0] &= 0x1f;
  return digest;
}

/**
 * Generates a real BN254 Groth16 proof in the user's browser using snarkjs WASM
 * bound strictly to `(vaultPda, nonce, amountLamports, recipient)` for `iwallet_sol_vault`.
 */
export async function proveSolanaWithdrawOnDevice(params: {
  ownerAddress: string;
  vaultPda: string;
  recipient: string;
  amountLamports: bigint;
}) {
  const identity = await getOrCreateLocalSolanaZkIdentity(params.ownerAddress);
  const nonce = new Uint8Array(32);
  crypto.getRandomValues(nonce);

  const intentHashBe = computeSolanaIntentHashClient(
    params.vaultPda,
    nonce,
    params.amountLamports,
    params.recipient
  );
  const intentField = bytesToBigIntBE(intentHashBe);

  const snarkjs = await import('snarkjs');
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    {
      w: identity.wSolana,
      identity_hash: identity.identityHashDec,
      intent_hash: intentField.toString(),
    },
    DEFAULT_CIRCUIT_WASM_URL,
    DEFAULT_CIRCUIT_ZKEY_URL
  );

  const proofA = new Uint8Array(64);
  proofA.set(fieldDecToBe32(proof.pi_a[0]), 0);
  proofA.set(fieldDecToBe32(proof.pi_a[1]), 32);

  // groth16-solana G2 layout: x.c1_be || x.c0_be || y.c1_be || y.c0_be
  const proofB = new Uint8Array(128);
  proofB.set(fieldDecToBe32(proof.pi_b[0][1]), 0);
  proofB.set(fieldDecToBe32(proof.pi_b[0][0]), 32);
  proofB.set(fieldDecToBe32(proof.pi_b[1][1]), 64);
  proofB.set(fieldDecToBe32(proof.pi_b[1][0]), 96);

  const proofC = new Uint8Array(64);
  proofC.set(fieldDecToBe32(proof.pi_c[0]), 0);
  proofC.set(fieldDecToBe32(proof.pi_c[1]), 32);

  return {
    nonceHex: bytesToHex(nonce),
    intentHashHex: '0x' + bytesToHex(intentHashBe),
    identityHashHex: identity.identityHashHex,
    proofAHex: bytesToHex(proofA),
    proofBHex: bytesToHex(proofB),
    proofCHex: bytesToHex(proofC),
    publicSignals,
  };
}
