'use client';

import { bcs } from '@mysten/sui/bcs';
import { keccak_256 } from '@noble/hashes/sha3.js';
import {
  type DirectZkSecretExportFile,
  type EncryptedZkBackupFile,
  type ParsedZkKeyImport,
  DIRECT_SECRET_CODE_PREFIX,
  ENCRYPTED_BACKUP_CODE_PREFIX,
  parseEncryptedBackupInput,
  parseZkKeyImportInput,
  serializeDirectZkSecretCode,
  serializeEncryptedBackupCode,
  validateDirectZkSecretPayload,
  validateEncryptedBackupPayload,
} from './zkBackupCodec';
import {
  exportSecretFromLocalMachineSigner,
  probeLocalMachineSigner,
  proveIntentWithLocalMachineSigner,
  storeSecretInLocalMachineSigner,
  type LocalMachineSignerStatus,
} from './localSignerClient';

export {
  type DirectZkSecretExportFile,
  type EncryptedZkBackupFile,
  type LocalMachineSignerStatus,
  type ParsedZkKeyImport,
  DIRECT_SECRET_CODE_PREFIX,
  ENCRYPTED_BACKUP_CODE_PREFIX,
  parseEncryptedBackupInput,
  parseZkKeyImportInput,
  probeLocalMachineSigner,
  serializeDirectZkSecretCode,
  serializeEncryptedBackupCode,
  validateDirectZkSecretPayload,
  validateEncryptedBackupPayload,
};

export const BN254_R =
  21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const BN254_Q =
  21888242871839275222246405745257275088696311157297823662689037894645226208583n;
const BN254_Q_HALF = (BN254_Q - 1n) / 2n;

export const DEFAULT_CIRCUIT_WASM_URL = '/circuits/iwallet.wasm';
export const DEFAULT_CIRCUIT_ZKEY_URL = '/circuits/iwallet_final.zkey';
export const DEFAULT_CIRCUIT_VK_URL = '/circuits/verification_key.json';

const IDB_NAME = 'iwallet-zk-vault';
const IDB_VERSION = 1;
const STORE_KEYS = 'keys';
const STORE_VAULTS = 'vaults';
const DEVICE_KEY_ID = 'device-master-key';

export interface LocalZkSecretRecord {
  version: 1;
  zk_secret: string;
  salt: string;
  w: string;
  identityHashHex: string;
  identityHashLeHex: string;
  identityHashDec: string;
  passkeyAddress: string;
  identityId?: string | null;
  vkBytesHex?: string;
  createdAt: string;
}

export interface PendingZkBundleProofRequestClient {
  legIndex: number;
  intentId: string;
  action:
    | 'send_asset'
    | 'launch_and_tunnel'
    | 'buy_from_curve'
    | 'sell_to_curve'
    | 'deepbook_swap'
    | 'deepbook_limit_order'
    | 'prediction_buy_shares'
    | 'nft_vault_object'
    | 'autopilot_session_boot';
  description: string;
  agentName: string;
  identityId: string;
  identityHashHex: string;
  identityHashLeHex: string;
  asset: string;
  coinType: string;
  amountBase: string;
  amountHuman: string;
  recipient: string;
  suinsRecipient?: string | null;
  intentCoinKey?: string | null;
  nonceHex: string;
  intentHashHex: string;
}

export interface PendingZkIntentClient {
  intentId: string;
  intentToken: string;
  action:
    | 'send_asset'
    | 'launch_and_tunnel'
    | 'buy_from_curve'
    | 'sell_to_curve'
    | 'deepbook_swap'
    | 'deepbook_limit_order'
    | 'purchase_kiosk_nft'
    | 'mint_paid_nft'
    | 'nft_gas_share'
    | 'prediction_buy_shares'
    | 'nft_vault_object'
    | 'autopilot_session_boot'
    | 'atomic_ptb_bundle';
  agentName: string;
  identityId: string;
  identityHashHex: string;
  identityHashLeHex: string;
  asset: string;
  coinType: string;
  amountBase: string;
  amountHuman: string;
  recipient: string;
  suinsRecipient?: string | null;
  intentCoinKey?: string | null;
  nonceHex: string;
  intentHashHex: string;
  actionPayload: Record<string, any>;
  createdAt: number;
  expiresAt: number;
  /** Present when `action === 'atomic_ptb_bundle'` (Phase 3 cross-agent atomic PTB). */
  bundleToken?: string;
  bundleSummary?: string;
  legsSummary?: string[];
  proofRequests?: PendingZkBundleProofRequestClient[];
}

function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(u8.byteLength);
  copy.set(u8);
  return copy.buffer;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/^0x/i, '').trim();
  if (clean.length % 2 !== 0) throw new Error('Invalid hex string length');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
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

function fpIsNeg(y: bigint): boolean {
  return y > BN254_Q_HALF;
}

function fp2IsNeg(c0: bigint, c1: bigint): boolean {
  if (c1 === 0n) return fpIsNeg(c0);
  return fpIsNeg(c1);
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

export function verificationKeyToBytesBrowser(vk: Record<string, any>): Uint8Array {
  if (!vk?.vk_alpha_1 || !vk?.vk_beta_2 || !vk?.vk_gamma_2 || !vk?.vk_delta_2 || !Array.isArray(vk?.IC)) {
    throw new Error('Invalid Groth16 verification_key.json format.');
  }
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

export function serializeProofToLEBrowser(proof: {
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

async function loadDynamicZkModule<T>(loader: () => Promise<T>, label: string): Promise<T> {
  try {
    return await loader();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const name = err instanceof Error ? err.name : '';
    if (name === 'ChunkLoadError' || /Loading chunk .* failed|Failed to fetch dynamically imported module/i.test(msg)) {
      throw new Error(
        `App bundle refreshed since this tab opened (${label}). Please refresh the page and click Try again.`
      );
    }
    throw err;
  }
}

let cachedPoseidon: any = null;
async function getBrowserPoseidon() {
  if (!cachedPoseidon) {
    const mod = await loadDynamicZkModule(() => import('circomlibjs'), 'circomlibjs');
    cachedPoseidon = await mod.buildPoseidon();
  }
  return cachedPoseidon;
}

let cachedVkJson: Record<string, any> | null = null;
export async function loadCircuitVerificationKey(customVkJson?: Record<string, any>): Promise<Record<string, any>> {
  if (customVkJson) return customVkJson;
  if (!cachedVkJson) {
    const res = await fetch(DEFAULT_CIRCUIT_VK_URL, { cache: 'force-cache' });
    if (!res.ok) {
      throw new Error('Failed to load local verification_key.json from /circuits/verification_key.json');
    }
    cachedVkJson = (await res.json()) as Record<string, any>;
  }
  return cachedVkJson;
}

/**
 * Generates Poseidon secrets (`zk_secret`, `salt`, `w = Poseidon(zk_secret, salt)`) exclusively on the
 * user's device, plus its public commitment (`identity_hash = Poseidon(w)`) and local serialized VK.
 * NEVER sends `zk_secret`, `salt`, or `w` over the network.
 */
export async function generateClientPoseidonIdentity(params: {
  passkeyAddress: string;
  customVkJson?: Record<string, any>;
}): Promise<{
  record: LocalZkSecretRecord;
  publicCommitment: {
    identityHashHex: string;
    identityHashLeHex: string;
    identityHashDec: string;
    vkBytesHex: string;
  };
}> {
  if (typeof window === 'undefined' || !window.crypto?.getRandomValues) {
    throw new Error('Secure browser CSPRNG (window.crypto.getRandomValues) is required.');
  }

  const poseidon = await getBrowserPoseidon();
  const sBytes = window.crypto.getRandomValues(new Uint8Array(31));
  const saltBytes = window.crypto.getRandomValues(new Uint8Array(31));
  const secretBigInt = bytesToBigIntLE(sBytes) % BN254_R;
  const saltBigInt = bytesToBigIntLE(saltBytes) % BN254_R;

  const wRaw = poseidon([secretBigInt, saltBigInt]);
  const wField = poseidon.F.toObject(wRaw) as bigint;

  const hashRaw = poseidon([wField]);
  const identityHashField = poseidon.F.toObject(hashRaw) as bigint;
  const identityHashLE = fieldToBytes32LE(identityHashField);
  const identityHashLeHex = bytesToHex(identityHashLE);
  const identityHashHex = '0x' + identityHashLeHex;
  const identityHashDec = identityHashField.toString();

  const vkJson = await loadCircuitVerificationKey(params.customVkJson);
  const vkBytesHex = bytesToHex(verificationKeyToBytesBrowser(vkJson));

  const record: LocalZkSecretRecord = {
    version: 1,
    zk_secret: secretBigInt.toString(),
    salt: saltBigInt.toString(),
    w: wField.toString(),
    identityHashHex,
    identityHashLeHex,
    identityHashDec,
    passkeyAddress: params.passkeyAddress.trim().toLowerCase(),
    identityId: null,
    vkBytesHex,
    createdAt: new Date().toISOString(),
  };

  return {
    record,
    publicCommitment: {
      identityHashHex,
      identityHashLeHex,
      identityHashDec,
      vkBytesHex,
    },
  };
}

/**
 * Verifies Poseidon hash derivation for a one-time migrated `(zk_secret, salt)` pair
 * and persists the complete `LocalZkSecretRecord` into hardware/origin-bound WebCrypto IndexedDB.
 */
export async function saveMigratedLocalZkSecret(params: {
  passkeyAddress: string;
  identityId?: string | null;
  identityHashHex?: string | null;
  zk_secret: string;
  salt: string;
  w?: string | null;
}): Promise<LocalZkSecretRecord> {
  const poseidon = await getBrowserPoseidon();
  const secretBigInt = BigInt(params.zk_secret);
  const saltBigInt = BigInt(params.salt);

  const wRaw = poseidon([secretBigInt, saltBigInt]);
  const wField = poseidon.F.toObject(wRaw) as bigint;
  const hashRaw = poseidon([wField]);
  const identityHashField = poseidon.F.toObject(hashRaw) as bigint;
  const identityHashLE = fieldToBytes32LE(identityHashField);
  const identityHashLeHex = bytesToHex(identityHashLE);
  const identityHashHex = '0x' + identityHashLeHex;
  const identityHashDec = identityHashField.toString();

  if (
    params.identityHashHex &&
    params.identityHashHex.trim().toLowerCase() !== identityHashHex.toLowerCase()
  ) {
    throw new Error('Migrated Poseidon secret does not match the active vault identityHashHex.');
  }

  const record: LocalZkSecretRecord = {
    version: 1,
    zk_secret: secretBigInt.toString(),
    salt: saltBigInt.toString(),
    w: wField.toString(),
    identityHashHex,
    identityHashLeHex,
    identityHashDec,
    passkeyAddress: params.passkeyAddress.trim().toLowerCase(),
    identityId: params.identityId ? params.identityId.trim().toLowerCase() : null,
    createdAt: new Date().toISOString(),
  };
  await saveLocalZkSecret(record);
  return record;
}

export function canonicalMoveCoinKeyClient(coinType: string): string {
  const trimmed = String(coinType || '').trim();
  if (!trimmed) return '';
  return trimmed.replace(
    /(^|[<,]\s*)(?:0x)?([0-9a-fA-F]{1,64})::/g,
    (_match, prefix: string, hex: string) => {
      return `${prefix}${hex.toLowerCase().padStart(64, '0')}::`;
    }
  );
}

export function computeIntentHashClient(
  nonce: Uint8Array,
  amount: bigint,
  recipient: string,
  coinTypeOrKey?: string | null
): Uint8Array {
  const amountBytes = bcs.u64().serialize(amount).toBytes();
  const recipientBytes = bcs.Address.serialize(recipient).toBytes();
  const coinKeyBytes =
    coinTypeOrKey && coinTypeOrKey.trim()
      ? new TextEncoder().encode(canonicalMoveCoinKeyClient(coinTypeOrKey))
      : new Uint8Array(0);

  const buf = new Uint8Array(
    nonce.length + amountBytes.length + recipientBytes.length + coinKeyBytes.length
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

// ============================================================================
// INDEXEDDB + WEBCYRPTO LOCAL DEVICE KEY VAULT
// ============================================================================

function openVaultDb(): Promise<IDBDatabase> {
  if (typeof window === 'undefined' || !window.indexedDB || !window.crypto?.subtle) {
    return Promise.reject(
      new Error('Browser IndexedDB + WebCrypto SubtleCrypto are required to store ZK secrets locally.')
    );
  }
  return new Promise((resolve, reject) => {
    const req = window.indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_KEYS)) {
        db.createObjectStore(STORE_KEYS);
      }
      if (!db.objectStoreNames.contains(STORE_VAULTS)) {
        db.createObjectStore(STORE_VAULTS);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open local ZK vault IndexedDB'));
  });
}

function idbGet<T = unknown>(db: IDBDatabase, store: string, key: string): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const req = tx.objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

function idbPut(db: IDBDatabase, store: string, key: string, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function idbAddIfAbsent(
  db: IDBDatabase,
  store: string,
  key: string,
  value: unknown
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    const req = tx.objectStore(store).add(value, key);
    let inserted = true;
    req.onerror = (ev) => {
      if (req.error?.name === 'ConstraintError') {
        inserted = false;
        ev.preventDefault();
        ev.stopPropagation();
      }
    };
    tx.oncomplete = () => resolve(inserted);
    tx.onabort = () => {
      if (!inserted) resolve(false);
      else reject(tx.error || new Error('IndexedDB transaction aborted'));
    };
    tx.onerror = () => {
      if (!inserted) resolve(false);
      else reject(tx.error || new Error('IndexedDB add failed'));
    };
  });
}

let inFlightDeviceAesKeyPromise: Promise<CryptoKey> | null = null;

async function getOrCreateDeviceAesKey(db: IDBDatabase): Promise<CryptoKey> {
  const existing = await idbGet<CryptoKey>(db, STORE_KEYS, DEVICE_KEY_ID);
  if (existing) return existing;
  if (!inFlightDeviceAesKeyPromise) {
    inFlightDeviceAesKeyPromise = (async () => {
      const recheck = await idbGet<CryptoKey>(db, STORE_KEYS, DEVICE_KEY_ID);
      if (recheck) return recheck;
      const key = await window.crypto.subtle.generateKey(
        { name: 'AES-GCM', length: 256 },
        false, // non-extractable hardware/origin-bound CryptoKey
        ['encrypt', 'decrypt']
      );
      const inserted = await idbAddIfAbsent(db, STORE_KEYS, DEVICE_KEY_ID, key);
      if (!inserted) {
        const winner = await idbGet<CryptoKey>(db, STORE_KEYS, DEVICE_KEY_ID);
        if (winner) return winner;
      }
      return key;
    })().finally(() => {
      inFlightDeviceAesKeyPromise = null;
    });
  }
  return inFlightDeviceAesKeyPromise;
}

interface StoredEncryptedRecord {
  ivHex: string;
  ciphertextHex: string;
  identityHashHex: string;
  passkeyAddress: string;
  identityId: string | null;
  updatedAt: string;
}

function normalizeCommitmentHexClient(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const clean = raw.trim().replace(/^0x/i, '').toLowerCase();
  if (!clean) return null;
  return `0x${clean}`;
}

function idbGetAll<T = unknown>(db: IDBDatabase, store: string): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const req = tx.objectStore(store).getAll();
    req.onsuccess = () => resolve((req.result as T[]) || []);
    req.onerror = () => reject(req.error);
  });
}

export async function saveLocalZkSecret(
  record: LocalZkSecretRecord,
  options?: { mirrorToMachineSigner?: boolean }
): Promise<void> {
  const normalizedHash =
    normalizeCommitmentHexClient(record.identityHashHex) || record.identityHashHex.toLowerCase();
  const normalizedRecord: LocalZkSecretRecord = {
    ...record,
    identityHashHex: normalizedHash,
    identityHashLeHex: (record.identityHashLeHex || normalizedHash.replace(/^0x/i, ''))
      .replace(/^0x/i, '')
      .toLowerCase(),
    passkeyAddress: (record.passkeyAddress || '').trim().toLowerCase(),
    identityId: record.identityId ? record.identityId.trim().toLowerCase() : null,
  };

  const db = await openVaultDb();
  try {
    const key = await getOrCreateDeviceAesKey(db);
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(JSON.stringify(normalizedRecord));
    const cipherBuf = await window.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv) },
      key,
      toArrayBuffer(encoded)
    );
    const envelope: StoredEncryptedRecord = {
      ivHex: bytesToHex(iv),
      ciphertextHex: bytesToHex(new Uint8Array(cipherBuf)),
      identityHashHex: normalizedRecord.identityHashHex,
      passkeyAddress: normalizedRecord.passkeyAddress,
      identityId: normalizedRecord.identityId || null,
      updatedAt: new Date().toISOString(),
    };
    await idbPut(db, STORE_VAULTS, `hash:${normalizedRecord.identityHashHex}`, envelope);
    if (normalizedRecord.passkeyAddress) {
      await idbPut(db, STORE_VAULTS, `owner:${normalizedRecord.passkeyAddress}`, envelope);
    }
    if (normalizedRecord.identityId) {
      await idbPut(db, STORE_VAULTS, `id:${normalizedRecord.identityId}`, envelope);
    }
  } finally {
    db.close();
  }

  if (options?.mirrorToMachineSigner !== false) {
    // Best-effort mirror to the OS-level machine vault (~/.iwallet/zk-keys/) if loopback signer is running
    void storeSecretInLocalMachineSigner({
      format: 'iwallet-zk-secret-v1',
      zk_secret: normalizedRecord.zk_secret,
      salt: normalizedRecord.salt,
      w: normalizedRecord.w,
      identityHashHex: normalizedRecord.identityHashHex,
      identityHashLeHex: normalizedRecord.identityHashLeHex,
      identityHashDec: normalizedRecord.identityHashDec,
      passkeyAddress: normalizedRecord.passkeyAddress,
      identityId: normalizedRecord.identityId || null,
      exportedAt: new Date().toISOString(),
    });
  }
}

async function decryptVaultEnvelope(
  key: CryptoKey,
  envelope: StoredEncryptedRecord
): Promise<LocalZkSecretRecord | null> {
  if (!envelope?.ciphertextHex || !envelope?.ivHex) return null;
  try {
    const plainBuf = await window.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(hexToBytes(envelope.ivHex)) },
      key,
      toArrayBuffer(hexToBytes(envelope.ciphertextHex))
    );
    const parsed = JSON.parse(new TextDecoder().decode(plainBuf)) as LocalZkSecretRecord;
    if (!parsed?.zk_secret || !parsed?.salt || !parsed?.identityHashHex) return null;
    return {
      ...parsed,
      identityHashHex:
        normalizeCommitmentHexClient(parsed.identityHashHex) || parsed.identityHashHex.toLowerCase(),
    };
  } catch {
    return null;
  }
}

export async function loadLocalZkSecret(params: {
  identityHashHex?: string | null;
  passkeyAddress?: string | null;
  identityId?: string | null;
}): Promise<LocalZkSecretRecord | null> {
  if (typeof window === 'undefined') return null;
  const db = await openVaultDb().catch(() => null);
  if (!db) return null;
  try {
    const key = await idbGet<CryptoKey>(db, STORE_KEYS, DEVICE_KEY_ID);
    if (!key) return null;

    const expectedHash = normalizeCommitmentHexClient(params.identityHashHex);
    const expectedHashNoPrefix = expectedHash ? expectedHash.replace(/^0x/i, '') : null;

    const candidateKeys = [
      expectedHash ? `hash:${expectedHash}` : '',
      expectedHashNoPrefix ? `hash:${expectedHashNoPrefix}` : '',
      params.identityId ? `id:${params.identityId.trim().toLowerCase()}` : '',
      params.passkeyAddress ? `owner:${params.passkeyAddress.trim().toLowerCase()}` : '',
    ].filter(Boolean);

    const triedCiphertexts = new Set<string>();
    for (const k of candidateKeys) {
      const env = await idbGet<StoredEncryptedRecord>(db, STORE_VAULTS, k);
      if (!env?.ciphertextHex || triedCiphertexts.has(env.ciphertextHex)) continue;
      triedCiphertexts.add(env.ciphertextHex);
      const parsed = await decryptVaultEnvelope(key, env);
      if (!parsed) continue;
      if (!expectedHash || parsed.identityHashHex === expectedHash) {
        return parsed;
      }
    }

    // Fallback scan across all IndexedDB vault records so an overwritten `owner:`/`id:` slot
    // or missing `0x` prefix never hides a valid key stored in this browser origin.
    const allEnvelopes = await idbGetAll<StoredEncryptedRecord>(db, STORE_VAULTS).catch(() => []);
    for (const env of allEnvelopes) {
      if (!env?.ciphertextHex || triedCiphertexts.has(env.ciphertextHex)) continue;
      triedCiphertexts.add(env.ciphertextHex);
      const parsed = await decryptVaultEnvelope(key, env);
      if (!parsed) continue;
      if (!expectedHash || parsed.identityHashHex === expectedHash) {
        return parsed;
      }
    }

    return null;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export interface LocalZkVaultInspection {
  origin: string;
  hasLocalSecret: boolean;
  activeSource: 'both' | 'machine' | 'browser' | 'none';
  identityHashHex: string | null;
  hasMatchingBrowserKey: boolean;
  browserCommitments: string[];
  machineSignerReachable: boolean;
  hasMatchingMachineKey: boolean;
  machineVaultDir: string | null;
  machineCommitments: string[];
}

/**
 * Inspects both the OS-level Machine Vault (`127.0.0.1:4789` -> `~/.iwallet/zk-keys/`)
 * and this browser origin's WebCrypto IndexedDB vault (`iwallet-zk-vault`), returning
 * public commitment availability and key source diagnostics (never exposes raw secrets).
 */
export async function inspectLocalZkVault(params: {
  identityHashHex?: string | null;
  passkeyAddress?: string | null;
  identityId?: string | null;
}): Promise<LocalZkVaultInspection> {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const expectedHash = normalizeCommitmentHexClient(params.identityHashHex);

  const [browserSecret, browserCommitments, machineStatus] = await Promise.all([
    loadLocalZkSecret(params).catch(() => null),
    (async () => {
      if (typeof window === 'undefined') return [] as string[];
      const db = await openVaultDb().catch(() => null);
      if (!db) return [] as string[];
      try {
        const all = await idbGetAll<StoredEncryptedRecord>(db, STORE_VAULTS).catch(() => []);
        const uniq = new Set<string>();
        for (const item of all) {
          const norm = normalizeCommitmentHexClient(item?.identityHashHex);
          if (norm) uniq.add(norm);
        }
        return Array.from(uniq);
      } finally {
        db.close();
      }
    })(),
    probeLocalMachineSigner(expectedHash || params.identityHashHex || null),
  ]);

  const hasMatchingBrowserKey = Boolean(browserSecret?.zk_secret && browserSecret?.w);
  const hasMatchingMachineKey = Boolean(
    machineStatus.reachable &&
      (expectedHash
        ? machineStatus.hasMatchingKey && machineStatus.matchedCommitment === expectedHash
        : machineStatus.hasMatchingKey)
  );
  const activeSource: LocalZkVaultInspection['activeSource'] =
    hasMatchingMachineKey && hasMatchingBrowserKey
      ? 'both'
      : hasMatchingMachineKey
        ? 'machine'
        : hasMatchingBrowserKey
          ? 'browser'
          : 'none';

  return {
    origin,
    hasLocalSecret: hasMatchingMachineKey || hasMatchingBrowserKey,
    activeSource,
    identityHashHex:
      machineStatus.matchedCommitment || browserSecret?.identityHashHex || expectedHash || null,
    hasMatchingBrowserKey,
    browserCommitments,
    machineSignerReachable: machineStatus.reachable,
    hasMatchingMachineKey,
    machineVaultDir: machineStatus.vaultDir,
    machineCommitments: machineStatus.storedCommitments,
  };
}

/**
 * Promotes an existing Browser IndexedDB ZK key into the OS-level Machine Vault (`~/.iwallet/zk-keys/`)
 * via the loopback signer (`127.0.0.1:4789`) so all origins (`localhost:3000`, `iwalletfi.vercel.app`)
 * and browsers on this computer share it automatically.
 */
export async function syncBrowserKeyToMachineVault(params: {
  identityHashHex?: string | null;
  passkeyAddress?: string | null;
  identityId?: string | null;
}): Promise<{ identityHashHex: string; vaultDir: string | null }> {
  const secret = await loadLocalZkSecret(params);
  if (!secret) {
    throw new Error('No browser ZK key found in this origin to sync to the machine vault.');
  }
  const res = await storeSecretInLocalMachineSigner({
    format: 'iwallet-zk-secret-v1',
    zk_secret: secret.zk_secret,
    salt: secret.salt,
    w: secret.w,
    identityHashHex: secret.identityHashHex,
    identityHashLeHex: secret.identityHashLeHex,
    identityHashDec: secret.identityHashDec,
    passkeyAddress: secret.passkeyAddress || params.passkeyAddress || undefined,
    identityId: secret.identityId || params.identityId || null,
    exportedAt: new Date().toISOString(),
  });
  if (!res.stored) {
    throw new Error(
      'Local machine signer (127.0.0.1:4789) is not reachable. Start it on this machine with `pnpm --dir backend run signer` or `./scripts/dev-local.sh`.'
    );
  }
  return { identityHashHex: secret.identityHashHex, vaultDir: res.vaultDir };
}

/**
 * Exports ALL ZK secrets currently stored in this browser origin's IndexedDB vault into the
 * local loopback Machine Signer (`127.0.0.1:4789` -> `~/.iwallet/zk-keys/`). Useful when an
 * older domain now lands on onboarding/re-claim so users can still rescue existing ZK keys.
 */
export async function syncAllBrowserKeysToMachineVault(): Promise<{
  syncedCommitments: string[];
  vaultDir: string | null;
}> {
  if (typeof window === 'undefined') {
    return { syncedCommitments: [], vaultDir: null };
  }
  const db = await openVaultDb().catch(() => null);
  if (!db) {
    throw new Error('Browser IndexedDB vault is not accessible in this window.');
  }
  const uniqueByHash = new Map<string, LocalZkSecretRecord>();
  try {
    const key = await idbGet<CryptoKey>(db, STORE_KEYS, DEVICE_KEY_ID);
    if (!key) {
      throw new Error('No browser ZK keys were found on this website origin.');
    }
    const allEnvelopes = await idbGetAll<StoredEncryptedRecord>(db, STORE_VAULTS).catch(() => []);
    for (const env of allEnvelopes) {
      const parsed = await decryptVaultEnvelope(key, env);
      if (parsed?.identityHashHex && !uniqueByHash.has(parsed.identityHashHex)) {
        uniqueByHash.set(parsed.identityHashHex, parsed);
      }
    }
  } finally {
    db.close();
  }

  if (uniqueByHash.size === 0) {
    throw new Error('No decryptable browser ZK keys were found on this website origin.');
  }

  const syncedCommitments: string[] = [];
  let vaultDir: string | null = null;
  for (const secret of uniqueByHash.values()) {
    const res = await storeSecretInLocalMachineSigner({
      format: 'iwallet-zk-secret-v1',
      zk_secret: secret.zk_secret,
      salt: secret.salt,
      w: secret.w,
      identityHashHex: secret.identityHashHex,
      identityHashLeHex: secret.identityHashLeHex,
      identityHashDec: secret.identityHashDec,
      passkeyAddress: secret.passkeyAddress || undefined,
      identityId: secret.identityId || null,
      exportedAt: new Date().toISOString(),
    });
    if (!res.stored) {
      throw new Error(
        'Local machine signer (127.0.0.1:4789) is not reachable. Start it on this computer with `./scripts/dev-local.sh`.'
      );
    }
    syncedCommitments.push(secret.identityHashHex);
    if (res.vaultDir) vaultDir = res.vaultDir;
  }

  return { syncedCommitments, vaultDir };
}

/**
 * Exports all decryptable ZK secrets currently in this browser origin's IndexedDB vault as
 * downloadable `DirectZkSecretExportFile` objects (works even without the local loopback signer).
 */
export async function exportAllBrowserZkSecrets(): Promise<DirectZkSecretExportFile[]> {
  if (typeof window === 'undefined') return [];
  const db = await openVaultDb().catch(() => null);
  if (!db) return [];
  const uniqueByHash = new Map<string, LocalZkSecretRecord>();
  try {
    const key = await idbGet<CryptoKey>(db, STORE_KEYS, DEVICE_KEY_ID);
    if (!key) return [];
    const allEnvelopes = await idbGetAll<StoredEncryptedRecord>(db, STORE_VAULTS).catch(() => []);
    for (const env of allEnvelopes) {
      const parsed = await decryptVaultEnvelope(key, env);
      if (parsed?.identityHashHex && !uniqueByHash.has(parsed.identityHashHex)) {
        uniqueByHash.set(parsed.identityHashHex, parsed);
      }
    }
  } finally {
    db.close();
  }
  return Array.from(uniqueByHash.values()).map((secret) => ({
    format: 'iwallet-zk-secret-v1' as const,
    zk_secret: secret.zk_secret,
    salt: secret.salt,
    w: secret.w,
    identityHashHex: secret.identityHashHex,
    identityHashLeHex: secret.identityHashLeHex,
    identityHashDec: secret.identityHashDec,
    passkeyAddress: secret.passkeyAddress,
    identityId: secret.identityId || null,
    exportedAt: new Date().toISOString(),
  }));
}

export async function bindLocalZkSecretToIdentityId(params: {
  identityHashHex: string;
  passkeyAddress: string;
  identityId: string;
}): Promise<void> {
  const existing = await loadLocalZkSecret({
    identityHashHex: params.identityHashHex,
    passkeyAddress: params.passkeyAddress,
  });
  if (!existing) return;
  await saveLocalZkSecret({
    ...existing,
    identityId: params.identityId.trim().toLowerCase(),
  });
}

async function deriveBackupAesKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const baseKey = await window.crypto.subtle.importKey(
    'raw',
    toArrayBuffer(new TextEncoder().encode(passphrase)),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return window.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(salt),
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function exportDirectZkSecret(params: {
  passkeyAddress?: string | null;
  identityHashHex?: string | null;
  identityId?: string | null;
}): Promise<DirectZkSecretExportFile> {
  const secret = await loadLocalZkSecret(params);
  if (secret) {
    return validateDirectZkSecretPayload({
      format: 'iwallet-zk-secret-v1',
      zk_secret: secret.zk_secret,
      salt: secret.salt,
      w: secret.w,
      identityHashHex: secret.identityHashHex,
      identityHashLeHex: secret.identityHashLeHex,
      identityHashDec: secret.identityHashDec,
      passkeyAddress: secret.passkeyAddress || params.passkeyAddress || undefined,
      identityId: secret.identityId || params.identityId || null,
      exportedAt: new Date().toISOString(),
    });
  }

  const normalizedHash = normalizeCommitmentHexClient(params.identityHashHex);
  if (normalizedHash) {
    const machineSecret = await exportSecretFromLocalMachineSigner(normalizedHash);
    if (machineSecret) {
      return validateDirectZkSecretPayload({
        ...machineSecret,
        passkeyAddress: machineSecret.passkeyAddress || params.passkeyAddress || undefined,
        identityId: machineSecret.identityId || params.identityId || null,
        exportedAt: new Date().toISOString(),
      });
    }
  }

  throw new Error('No local Poseidon ZK secret found on this device or machine vault to export.');
}

/**
 * Verifies a passwordless exported ZK secret locally via Poseidon (`Poseidon(Poseidon(zk_secret, salt))`),
 * checks that it matches the active vault's on-chain commitment, and saves it into WebCrypto IndexedDB.
 */
export async function importDirectZkSecret(
  secret: DirectZkSecretExportFile,
  options?: {
    expectedIdentityHashHex?: string | null;
    passkeyAddress?: string | null;
    identityId?: string | null;
  }
): Promise<LocalZkSecretRecord> {
  const validated = validateDirectZkSecretPayload(secret);
  const poseidon = await getBrowserPoseidon();
  const secretBigInt = BigInt(validated.zk_secret);
  const saltBigInt = BigInt(validated.salt);

  const wRaw = poseidon([secretBigInt, saltBigInt]);
  const wField = poseidon.F.toObject(wRaw) as bigint;
  const hashRaw = poseidon([wField]);
  const identityHashField = poseidon.F.toObject(hashRaw) as bigint;
  const identityHashLE = fieldToBytes32LE(identityHashField);
  const identityHashLeHex = bytesToHex(identityHashLE);
  const identityHashHex = '0x' + identityHashLeHex;
  const identityHashDec = identityHashField.toString();

  const expectedNormalized = options?.expectedIdentityHashHex?.trim().toLowerCase();
  if (expectedNormalized && identityHashHex.toLowerCase() !== expectedNormalized) {
    throw new Error(
      `ZK secret mismatch: this key belongs to commitment ${identityHashHex.slice(0, 12)}..., not your active vault (${expectedNormalized.slice(0, 12)}...).`
    );
  }

  const record: LocalZkSecretRecord = {
    version: 1,
    zk_secret: secretBigInt.toString(),
    salt: saltBigInt.toString(),
    w: wField.toString(),
    identityHashHex,
    identityHashLeHex,
    identityHashDec,
    passkeyAddress: (options?.passkeyAddress || validated.passkeyAddress || '').trim().toLowerCase(),
    identityId: (options?.identityId || validated.identityId || null)?.trim().toLowerCase() || null,
    createdAt: new Date().toISOString(),
  };
  await saveLocalZkSecret(record);
  return record;
}

export async function exportEncryptedKeyBackup(params: {
  passkeyAddress?: string | null;
  identityHashHex?: string | null;
  identityId?: string | null;
  passphrase: string;
}): Promise<EncryptedZkBackupFile> {
  if (!params.passphrase || params.passphrase.length < 8) {
    throw new Error('Choose a backup passphrase of at least 8 characters.');
  }
  const secret = await loadLocalZkSecret(params);
  if (!secret) {
    throw new Error('No local Poseidon secret found on this device to export.');
  }
  const iterations = 310_000;
  const salt = window.crypto.getRandomValues(new Uint8Array(16));
  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const aesKey = await deriveBackupAesKey(params.passphrase, salt, iterations);
  const aadScope = 'identityHashHex:v1' as const;
  const additionalData = toArrayBuffer(
    new TextEncoder().encode(secret.identityHashHex.trim().toLowerCase())
  );
  const cipherBuf = await window.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData },
    aesKey,
    toArrayBuffer(new TextEncoder().encode(JSON.stringify(secret)))
  );
  return {
    format: 'iwallet-zk-backup-v1',
    passkeyAddress: secret.passkeyAddress,
    identityId: secret.identityId || params.identityId || null,
    identityHashHex: secret.identityHashHex,
    kdf: 'PBKDF2-SHA256',
    iterations,
    saltHex: bytesToHex(salt),
    ivHex: bytesToHex(iv),
    ciphertextHex: bytesToHex(new Uint8Array(cipherBuf)),
    exportedAt: new Date().toISOString(),
    aadScope,
  };
}

export async function importEncryptedKeyBackup(
  backup: EncryptedZkBackupFile,
  passphrase: string,
  options?: { expectedIdentityHashHex?: string | null }
): Promise<LocalZkSecretRecord> {
  const validated = validateEncryptedBackupPayload(backup);
  const expectedNormalized = options?.expectedIdentityHashHex?.trim().toLowerCase();
  if (
    expectedNormalized &&
    validated.identityHashHex.trim().toLowerCase() !== expectedNormalized
  ) {
    throw new Error(
      `Backup identity mismatch: expected ${expectedNormalized}, got ${validated.identityHashHex}.`
    );
  }
  const aesKey = await deriveBackupAesKey(
    passphrase,
    hexToBytes(validated.saltHex),
    Number(validated.iterations || 210_000)
  );
  let plainBuf: ArrayBuffer;
  try {
    const decryptParams: AesGcmParams = {
      name: 'AES-GCM',
      iv: toArrayBuffer(hexToBytes(validated.ivHex)),
      ...(validated.aadScope === 'identityHashHex:v1'
        ? {
            additionalData: toArrayBuffer(
              new TextEncoder().encode(validated.identityHashHex.trim().toLowerCase())
            ),
          }
        : {}),
    };
    plainBuf = await window.crypto.subtle.decrypt(
      decryptParams,
      aesKey,
      toArrayBuffer(hexToBytes(validated.ciphertextHex))
    );
  } catch {
    throw new Error('Incorrect recovery password or corrupted key backup.');
  }
  const record = JSON.parse(new TextDecoder().decode(plainBuf)) as LocalZkSecretRecord;
  if (!record?.zk_secret || !record?.salt || !record?.w || !record?.identityHashHex) {
    throw new Error('Decrypted backup payload is incomplete.');
  }
  if (
    expectedNormalized &&
    record.identityHashHex.trim().toLowerCase() !== expectedNormalized
  ) {
    throw new Error('Decrypted backup secret does not match this vault identity.');
  }
  await saveLocalZkSecret(record);
  return record;
}

// ============================================================================
// ON-DEVICE INTENT VERIFICATION & BN254 GROTH16 WASM PROVING
// ============================================================================

export async function provePendingZkIntentOnDevice(params: {
  intent: PendingZkIntentClient;
  passkeyAddress?: string | null;
  customVkJson?: Record<string, any>;
  /** Optional pre-resolved bundle proving cache to avoid re-probing signer & re-decrypting IndexedDB per leg. */
  sharedContext?: {
    machineProbe?: Awaited<ReturnType<typeof probeLocalMachineSigner>>;
    localSecret?: LocalZkSecretRecord | null;
    vkJson?: Record<string, any>;
    snarkjs?: any;
  };
}): Promise<{
  intentToken: string;
  nonceHex: string;
  proofBytesHex: string;
  publicInputsBytesHex: string;
}> {
  const { intent, sharedContext } = params;
  const nonce = hexToBytes(intent.nonceHex);
  if (nonce.length !== 32) {
    throw new Error('Invalid nonce in pending ZK intent.');
  }

  const amountBase = BigInt(intent.amountBase);
  const intentCoinKey =
    typeof intent.intentCoinKey === 'string' && intent.intentCoinKey.trim()
      ? intent.intentCoinKey.trim()
      : null;
  const computedIntentHash = computeIntentHashClient(
    nonce,
    amountBase,
    intent.recipient,
    intentCoinKey
  );
  const computedIntentHex = '0x' + bytesToHex(computedIntentHash);
  if (computedIntentHex.toLowerCase() !== intent.intentHashHex.toLowerCase()) {
    throw new Error(
      `Security check failed: Server intentHash (${intent.intentHashHex}) does not match local intent hash (${computedIntentHex}).`
    );
  }

  // 1. Prefer the OS-level Machine Vault signer (127.0.0.1:4789 -> ~/.iwallet/zk-keys/) if available
  // so raw zk_secret/salt stay strictly on disk and work across localhost + iwalletfi.vercel.app.
  const machineProbe =
    sharedContext?.machineProbe ?? (await probeLocalMachineSigner(intent.identityHashHex));
  if (sharedContext && !sharedContext.machineProbe) {
    sharedContext.machineProbe = machineProbe;
  }
  if (machineProbe.reachable && machineProbe.hasMatchingKey) {
    const machineProof = await proveIntentWithLocalMachineSigner({
      intentToken: intent.intentToken,
      identityHashHex: intent.identityHashHex,
      nonceHex: intent.nonceHex,
      amountBase: intent.amountBase,
      recipient: intent.recipient,
      intentHashHex: intent.intentHashHex,
      ...(intentCoinKey ? { intentCoinKey } : {}),
    });
    return {
      intentToken: machineProof.intentToken,
      nonceHex: machineProof.nonceHex,
      proofBytesHex: machineProof.proofBytesHex,
      publicInputsBytesHex: machineProof.publicInputsBytesHex,
    };
  }

  // 2. Fallback to browser WebCrypto IndexedDB + client WASM Groth16 proving (mobile & remote browsers)
  const localSecret =
    sharedContext?.localSecret !== undefined
      ? sharedContext.localSecret
      : await loadLocalZkSecret({
          identityHashHex: intent.identityHashHex,
          identityId: intent.identityId,
          passkeyAddress: params.passkeyAddress,
        });
  if (sharedContext && sharedContext.localSecret === undefined) {
    sharedContext.localSecret = localSecret;
  }
  if (!localSecret) {
    throw new Error(
      `NO_LOCAL_ZK_KEY: No ZK key is loaded on this machine or browser for identity ${intent.identityHashHex.slice(0, 12)}... Export your ZK secret from Settings → Security on your original device and import it here — or reset your ZK key with your Passkey in Settings → Security.`
    );
  }

  // Reuse precomputed `(w, identityHashDec)` saved in IndexedDB so proving never needs to
  // download the ~9.3 MB `circomlibjs` chunk; `snarkjs.groth16.fullProve` + `verify` still
  // cryptographically enforce `Poseidon(w) == identity_hash` inside the circuit.
  let wBigInt: bigint;
  let idHashField: bigint;
  if (localSecret.w && localSecret.identityHashDec) {
    wBigInt = BigInt(localSecret.w);
    idHashField = BigInt(localSecret.identityHashDec);
  } else {
    const poseidon = await getBrowserPoseidon();
    wBigInt = localSecret.w
      ? BigInt(localSecret.w)
      : (poseidon.F.toObject(poseidon([BigInt(localSecret.zk_secret), BigInt(localSecret.salt)])) as bigint);
    idHashField = poseidon.F.toObject(poseidon([wBigInt])) as bigint;
  }
  const identityHashLE = fieldToBytes32LE(idHashField);
  const localIdHex = '0x' + bytesToHex(identityHashLE);
  if (localIdHex.toLowerCase() !== intent.identityHashHex.toLowerCase()) {
    throw new Error('Local Poseidon witness commitment does not match this IIdentityV2 object.');
  }

  const intentField = bytesToBigIntLE(computedIntentHash);
  const circuitInput = {
    w: wBigInt.toString(),
    identity_hash: idHashField.toString(),
    intent_hash: intentField.toString(),
  };

  const snarkjs =
    sharedContext?.snarkjs ?? (await loadDynamicZkModule(() => import('snarkjs'), 'snarkjs'));
  if (sharedContext && !sharedContext.snarkjs) {
    sharedContext.snarkjs = snarkjs;
  }
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    circuitInput,
    DEFAULT_CIRCUIT_WASM_URL,
    DEFAULT_CIRCUIT_ZKEY_URL
  );

  const vkJson = sharedContext?.vkJson ?? (await loadCircuitVerificationKey(params.customVkJson));
  if (sharedContext && !sharedContext.vkJson) {
    sharedContext.vkJson = vkJson;
  }
  const isValid = await snarkjs.groth16.verify(vkJson, publicSignals, proof);
  if (!isValid) {
    throw new Error('Client-side Groth16 proof failed local verification_key.json verification.');
  }

  const proofBytes = serializeProofToLEBrowser(proof);
  const publicInputsBytes = new Uint8Array(64);
  publicInputsBytes.set(identityHashLE, 0);
  publicInputsBytes.set(computedIntentHash, 32);

  return {
    intentToken: intent.intentToken,
    nonceHex: intent.nonceHex,
    proofBytesHex: '0x' + bytesToHex(proofBytes),
    publicInputsBytesHex: '0x' + bytesToHex(publicInputsBytes),
  };
}

/**
 * Generates all Groth16 proofs required for a multi-leg atomic cross-agent PTB bundle on-device
 * (Machine Vault 127.0.0.1:4789 or browser WebCrypto IndexedDB) without secrets ever leaving the device.
 */
export async function provePendingZkBundleOnDevice(params: {
  bundle: PendingZkIntentClient;
  passkeyAddress?: string | null;
  customVkJson?: Record<string, any>;
}): Promise<{
  bundleToken: string;
  proofs: Array<{
    legIndex: number;
    nonceHex: string;
    proofBytesHex: string;
    publicInputsBytesHex: string;
  }>;
}> {
  const bundleToken = params.bundle.bundleToken || params.bundle.intentToken;
  const requests = Array.isArray(params.bundle.proofRequests) ? params.bundle.proofRequests : [];
  if (!bundleToken) {
    throw new Error('Missing signed bundleToken on atomic PTB bundle.');
  }

  const proofs: Array<{
    legIndex: number;
    nonceHex: string;
    proofBytesHex: string;
    publicInputsBytesHex: string;
  }> = [];

  const sharedContext: {
    machineProbe?: Awaited<ReturnType<typeof probeLocalMachineSigner>>;
    localSecret?: LocalZkSecretRecord | null;
    vkJson?: Record<string, any>;
    snarkjs?: any;
  } = {};

  for (const req of requests) {
    const legIntent: PendingZkIntentClient = {
      intentId: req.intentId,
      intentToken: bundleToken,
      action: req.action,
      agentName: req.agentName,
      identityId: req.identityId,
      identityHashHex: req.identityHashHex,
      identityHashLeHex: req.identityHashLeHex,
      asset: req.asset,
      coinType: req.coinType,
      amountBase: req.amountBase,
      amountHuman: req.amountHuman,
      recipient: req.recipient,
      suinsRecipient: req.suinsRecipient,
      ...(req.intentCoinKey ? { intentCoinKey: req.intentCoinKey } : {}),
      nonceHex: req.nonceHex,
      intentHashHex: req.intentHashHex,
      actionPayload: {},
      createdAt: params.bundle.createdAt,
      expiresAt: params.bundle.expiresAt,
    };
    const proved = await provePendingZkIntentOnDevice({
      intent: legIntent,
      passkeyAddress: params.passkeyAddress,
      customVkJson: params.customVkJson,
      sharedContext,
    });
    proofs.push({
      legIndex: req.legIndex,
      nonceHex: proved.nonceHex,
      proofBytesHex: proved.proofBytesHex,
      publicInputsBytesHex: proved.publicInputsBytesHex,
    });
  }

  return { bundleToken, proofs };
}
