'use client';

import { keccak_256 } from '@noble/hashes/sha3.js';
import { Address, Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import { signAccountPasskeyChallenge } from './googleAuth';
import {
  BN254_R,
  DEFAULT_CIRCUIT_WASM_URL,
  DEFAULT_CIRCUIT_ZKEY_URL,
  bytesToHex,
  hexToBytes,
} from './zkClient';
import {
  NEXT_PUBLIC_STELLAR_CHAIN_DOMAIN,
  NEXT_PUBLIC_STELLAR_INTENT_DOMAIN_TAG,
} from '../utils/constants';

const LOCAL_STELLAR_KEY_PREFIX = 'iwallet:stellar:zk_witness:v1:';
const LOCAL_STELLAR_OWNER_PREFIX = 'iwallet:stellar:device_owner:v1:';

export interface LocalStellarZkIdentity {
  ownerAddress: string;
  masterSecret: string;
  wStellar: string;
  identityHashDec: string;
  identityHashHex: string;
  createdAt: string;
}

export interface DeviceStellarOwner {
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

function i128ToLe16(amount: bigint): Uint8Array {
  if (amount < 0n) {
    throw new Error('Stellar amount must be non-negative');
  }
  const out = new Uint8Array(16);
  const view = new DataView(out.buffer);
  view.setBigUint64(0, amount & 0xffffffffffffffffn, true);
  view.setBigUint64(8, (amount >> 64n) & 0xffffffffffffffffn, true);
  return out;
}

/**
 * Wallet-less, zero-friction on-device Stellar owner Ed25519 keypair scoped to the signed-in iWallet user.
 * The secret seed (`S...`) stays strictly in the user's browser (never sent to the backend) and pairs with
 * WebAuthn Passkey verification + Soroban Fee-Bump sponsorship so users pay 0 gas with zero wallet popups.
 */
export function getOrCreateDeviceStellarOwner(userKey: string): DeviceStellarOwner {
  const cleanKey = (userKey || 'default').trim().toLowerCase();
  const storageKey = `${LOCAL_STELLAR_OWNER_PREFIX}${cleanKey}`;
  if (typeof window !== 'undefined') {
    const existing = window.localStorage.getItem(storageKey);
    if (existing) {
      try {
        const parsed = JSON.parse(existing) as { secretKey?: string };
        if (parsed?.secretKey && /^S[A-Z2-7]{55}$/.test(parsed.secretKey)) {
          const kp = Keypair.fromSecret(parsed.secretKey);
          return { ownerAddress: kp.publicKey(), keypair: kp };
        }
      } catch {
        // regenerate cleanly below
      }
    }
  }

  const kp = Keypair.random();
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(
      storageKey,
      JSON.stringify({
        ownerAddress: kp.publicKey(),
        secretKey: kp.secret(),
        createdAt: new Date().toISOString(),
      })
    );
  }
  return { ownerAddress: kp.publicKey(), keypair: kp };
}

/**
 * Signs a prepared Soroban inner Transaction locally on-device with zero wallet popups.
 * The backend wraps the returned XDR in a 0-gas Fee-Bump Transaction.
 */
export function signStellarTxOnDevice(
  keypair: Keypair,
  transactionXdr: string,
  networkPassphrase: string
): string {
  const tx = TransactionBuilder.fromXDR(transactionXdr, networkPassphrase);
  tx.sign(keypair);
  return tx.toXDR();
}

/**
 * Prompts the user's enrolled WebAuthn Passkey using iWallet's discoverable Passkey provider.
 */
export async function verifyStellarActionWithPasskey(params: {
  passkeyPublicKey?: string | null;
  challengeMessage?: string;
}): Promise<boolean> {
  if (typeof window === 'undefined' || !window.PublicKeyCredential) {
    return false;
  }
  const cleanPk = (params.passkeyPublicKey || '').trim();
  if (!cleanPk) {
    return false;
  }
  const msg =
    params.challengeMessage ||
    `iWallet Stellar Vault Authorization (${new Date().toISOString()})`;
  await signAccountPasskeyChallenge(msg, cleanPk);
  return true;
}

/**
 * Generates or loads a device-local domain-separated Stellar ZK witness:
 *   w_stellar = Poseidon(master_secret, NEXT_PUBLIC_STELLAR_CHAIN_DOMAIN)  // domain = 3
 *   identity_hash = Poseidon(w_stellar)
 * Never sent to the backend — only `identityHashHex` is committed on-chain.
 */
export async function getOrCreateLocalStellarZkIdentity(
  ownerAddress: string
): Promise<LocalStellarZkIdentity> {
  const storageKey = `${LOCAL_STELLAR_KEY_PREFIX}${ownerAddress}`;
  if (typeof window !== 'undefined') {
    const existingRaw = window.localStorage.getItem(storageKey);
    if (existingRaw) {
      try {
        const parsed = JSON.parse(existingRaw) as LocalStellarZkIdentity;
        if (parsed?.wStellar && parsed?.identityHashHex) {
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
  const wStellar = poseidon.F.toObject(
    poseidon([masterSecret, NEXT_PUBLIC_STELLAR_CHAIN_DOMAIN])
  ) as bigint;
  const identityHashField = poseidon.F.toObject(poseidon([wStellar])) as bigint;
  const identityHashBe = fieldDecToBe32(identityHashField.toString());

  const record: LocalStellarZkIdentity = {
    ownerAddress,
    masterSecret: masterSecret.toString(),
    wStellar: wStellar.toString(),
    identityHashDec: identityHashField.toString(),
    identityHashHex: '0x' + bytesToHex(identityHashBe),
    createdAt: new Date().toISOString(),
  };

  if (typeof window !== 'undefined') {
    window.localStorage.setItem(storageKey, JSON.stringify(record));
  }
  return record;
}

/**
 * Exact client-side mirror of `stellar-protocol/contracts/vault/src/lib.rs::compute_stellar_intent_hash`:
 *   keccak256(INTENT_DOMAIN_TAG || vault.to_xdr() || token.to_xdr() || nonce_32 || amount_i128_le || recipient.to_xdr())
 *   masked with `digest[0] &= 0x1F` so it fits strictly below BN254_R.
 */
export function computeStellarIntentHashClient(params: {
  vaultContractId: string;
  tokenContractId: string;
  nonce: Uint8Array;
  amountBaseUnits: bigint;
  recipientAddress: string;
  domainTag?: string;
}): Uint8Array {
  const tagStr = params.domainTag || NEXT_PUBLIC_STELLAR_INTENT_DOMAIN_TAG;
  if (!tagStr) {
    throw new Error('NEXT_PUBLIC_STELLAR_INTENT_DOMAIN_TAG is not configured in frontend/.env.local');
  }
  const tagBytes = new TextEncoder().encode(tagStr);
  const vaultXdr = new Uint8Array(Address.fromString(params.vaultContractId).toScVal().toXDR());
  const tokenXdr = new Uint8Array(Address.fromString(params.tokenContractId).toScVal().toXDR());
  const amountLe = i128ToLe16(params.amountBaseUnits);
  const recipientXdr = new Uint8Array(
    Address.fromString(params.recipientAddress).toScVal().toXDR()
  );

  const preimage = new Uint8Array(
    tagBytes.length +
      vaultXdr.length +
      tokenXdr.length +
      params.nonce.length +
      amountLe.length +
      recipientXdr.length
  );
  let off = 0;
  preimage.set(tagBytes, off);
  off += tagBytes.length;
  preimage.set(vaultXdr, off);
  off += vaultXdr.length;
  preimage.set(tokenXdr, off);
  off += tokenXdr.length;
  preimage.set(params.nonce, off);
  off += params.nonce.length;
  preimage.set(amountLe, off);
  off += amountLe.length;
  preimage.set(recipientXdr, off);

  const digest = new Uint8Array(keccak_256(preimage));
  digest[0] &= 0x1f;
  return digest;
}

/**
 * Generates a real BN254 Groth16 proof in the user's browser using snarkjs WASM,
 * verified natively on Soroban via Stellar Protocol 25+ `env.crypto().bn254().pairing_check()`.
 */
export async function proveStellarWithdrawOnDevice(params: {
  ownerAddress: string;
  vaultContractId: string;
  tokenContractId: string;
  recipientAddress: string;
  amountBaseUnits: bigint;
}) {
  const identity = await getOrCreateLocalStellarZkIdentity(params.ownerAddress);
  const nonce = new Uint8Array(32);
  crypto.getRandomValues(nonce);

  const intentHashBe = computeStellarIntentHashClient({
    vaultContractId: params.vaultContractId,
    tokenContractId: params.tokenContractId,
    nonce,
    amountBaseUnits: params.amountBaseUnits,
    recipientAddress: params.recipientAddress,
  });
  const intentField = bytesToBigIntBE(intentHashBe);

  const snarkjs = await import('snarkjs');
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    {
      w: identity.wStellar,
      identity_hash: identity.identityHashDec,
      intent_hash: intentField.toString(),
    },
    DEFAULT_CIRCUIT_WASM_URL,
    DEFAULT_CIRCUIT_ZKEY_URL
  );

  const proofA = new Uint8Array(64);
  proofA.set(fieldDecToBe32(proof.pi_a[0]), 0);
  proofA.set(fieldDecToBe32(proof.pi_a[1]), 32);

  // Soroban Protocol 25+ BN254 G2 layout: x.c1_be || x.c0_be || y.c1_be || y.c0_be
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
