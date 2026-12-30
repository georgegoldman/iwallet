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

const LEGACY_LOCAL_STELLAR_KEY_PREFIX = 'iwallet:stellar:zk_witness:v1:';
const LEGACY_LOCAL_STELLAR_OWNER_PREFIX = 'iwallet:stellar:device_owner:v1:';

const STELLAR_IDB_NAME = 'iwallet-stellar-vault';
const STELLAR_IDB_VERSION = 1;
const STORE_KEYS = 'keys';
const STORE_SECRETS = 'secrets';
const DEVICE_KEY_ID = 'stellar-device-master-key';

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

export interface EncryptedStellarBackupFile {
  format: 'iwallet-stellar-backup-v1';
  ownerAddress: string;
  identityHashHex: string | null;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  saltHex: string;
  ivHex: string;
  ciphertextHex: string;
  exportedAt: string;
}

const deviceOwnerCache = new Map<string, DeviceStellarOwner>();
const inFlightDeviceOwnerPromises = new Map<string, Promise<DeviceStellarOwner>>();
const zkIdentityCache = new Map<string, LocalStellarZkIdentity>();
const inFlightZkIdentityPromises = new Map<string, Promise<LocalStellarZkIdentity>>();
let inFlightDeviceAesKeyPromise: Promise<CryptoKey> | null = null;

let poseidonPromise: Promise<any> | null = null;
async function loadPoseidon() {
  if (!poseidonPromise) {
    poseidonPromise = import('circomlibjs').then((m) => m.buildPoseidon());
  }
  return poseidonPromise;
}

function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(u8.byteLength);
  copy.set(u8);
  return copy.buffer;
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

function u64ToLe8(value: bigint): Uint8Array {
  if (value < 0n || value > 0xffffffffffffffffn) {
    throw new Error('Stellar u64 deadline out of range');
  }
  const out = new Uint8Array(8);
  const view = new DataView(out.buffer);
  view.setBigUint64(0, value, true);
  return out;
}

// ============================================================================
// NON-EXTRACTABLE WEBCRYPTO AES-256-GCM INDEXEDDB VAULT FOR STELLAR KEYS
// ============================================================================

function openStellarVaultDb(): Promise<IDBDatabase> {
  if (typeof window === 'undefined' || !window.indexedDB || !window.crypto?.subtle) {
    return Promise.reject(
      new Error('Browser IndexedDB + WebCrypto SubtleCrypto are required for Stellar key custody.')
    );
  }
  return new Promise((resolve, reject) => {
    const req = window.indexedDB.open(STELLAR_IDB_NAME, STELLAR_IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_KEYS)) db.createObjectStore(STORE_KEYS);
      if (!db.objectStoreNames.contains(STORE_SECRETS)) db.createObjectStore(STORE_SECRETS);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open Stellar encrypted vault DB'));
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

/** Atomic insert-if-absent via IDBObjectStore.add(); returns false on ConstraintError without overwriting. */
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

function idbGetAllKeys(db: IDBDatabase, store: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const req = tx.objectStore(store).getAllKeys();
    req.onsuccess = () =>
      resolve(
        Array.isArray(req.result) ? req.result.map((k) => String(k)) : []
      );
    req.onerror = () => reject(req.error);
  });
}

async function getOrCreateStellarDeviceKey(db: IDBDatabase): Promise<CryptoKey> {
  const existing = await idbGet<CryptoKey>(db, STORE_KEYS, DEVICE_KEY_ID);
  if (existing) return existing;
  if (!inFlightDeviceAesKeyPromise) {
    inFlightDeviceAesKeyPromise = (async () => {
      const recheck = await idbGet<CryptoKey>(db, STORE_KEYS, DEVICE_KEY_ID);
      if (recheck) return recheck;
      const generated = await window.crypto.subtle.generateKey(
        { name: 'AES-GCM', length: 256 },
        false, // non-extractable origin-bound WebCrypto key
        ['encrypt', 'decrypt']
      );
      const inserted = await idbAddIfAbsent(db, STORE_KEYS, DEVICE_KEY_ID, generated);
      if (!inserted) {
        const winner = await idbGet<CryptoKey>(db, STORE_KEYS, DEVICE_KEY_ID);
        if (winner) return winner;
      }
      return generated;
    })().finally(() => {
      inFlightDeviceAesKeyPromise = null;
    });
  }
  return inFlightDeviceAesKeyPromise;
}

interface EncryptedEnvelope {
  ivHex: string;
  ciphertextHex: string;
  updatedAt: string;
}

async function saveEncryptedSecret<T>(
  slotKey: string,
  value: T,
  opts?: { overwrite?: boolean }
): Promise<boolean> {
  const db = await openStellarVaultDb();
  try {
    const key = await getOrCreateStellarDeviceKey(db);
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(JSON.stringify(value));
    const cipherBuf = await window.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv) },
      key,
      toArrayBuffer(encoded)
    );
    const envelope: EncryptedEnvelope = {
      ivHex: bytesToHex(iv),
      ciphertextHex: bytesToHex(new Uint8Array(cipherBuf)),
      updatedAt: new Date().toISOString(),
    };
    if (opts?.overwrite === false) {
      return await idbAddIfAbsent(db, STORE_SECRETS, slotKey, envelope);
    }
    await idbPut(db, STORE_SECRETS, slotKey, envelope);
    return true;
  } finally {
    db.close();
  }
}

async function loadEncryptedSecret<T>(slotKey: string): Promise<T | null> {
  if (typeof window === 'undefined') return null;
  const db = await openStellarVaultDb().catch(() => null);
  if (!db) return null;
  try {
    const key = await idbGet<CryptoKey>(db, STORE_KEYS, DEVICE_KEY_ID);
    if (!key) return null;
    const env = await idbGet<EncryptedEnvelope>(db, STORE_SECRETS, slotKey);
    if (!env?.ciphertextHex || !env?.ivHex) return null;
    const plainBuf = await window.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(hexToBytes(env.ivHex)) },
      key,
      toArrayBuffer(hexToBytes(env.ciphertextHex))
    );
    return JSON.parse(new TextDecoder().decode(plainBuf)) as T;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

/**
 * Wallet-less, zero-friction on-device Stellar owner Ed25519 keypair scoped to the signed-in iWallet user.
 * The secret seed (`S...`) is encrypted with a non-extractable WebCrypto AES-256-GCM key inside IndexedDB
 * (auto-migrating and erasing any legacy plaintext `localStorage` copy) and NEVER leaves the device.
 */
export async function getOrCreateDeviceStellarOwnerAsync(
  userKey: string
): Promise<DeviceStellarOwner> {
  const cleanKey = (userKey || 'default').trim().toLowerCase();
  const cached = deviceOwnerCache.get(cleanKey);
  if (cached) return cached;

  const existingInFlight = inFlightDeviceOwnerPromises.get(cleanKey);
  if (existingInFlight) return existingInFlight;

  const run = (async (): Promise<DeviceStellarOwner> => {
    const idbSlot = `owner:${cleanKey}`;
    const legacyKey = `${LEGACY_LOCAL_STELLAR_OWNER_PREFIX}${cleanKey}`;

    // 1. Load from encrypted WebCrypto IndexedDB vault
    const fromIdb = await loadEncryptedSecret<{ ownerAddress?: string; secretKey?: string }>(
      idbSlot
    );
    if (fromIdb?.secretKey && /^S[A-Z2-7]{55}$/.test(fromIdb.secretKey)) {
      const kp = Keypair.fromSecret(fromIdb.secretKey);
      const owner: DeviceStellarOwner = { ownerAddress: kp.publicKey(), keypair: kp };
      deviceOwnerCache.set(cleanKey, owner);
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.removeItem(legacyKey);
        } catch {
          // ignore
        }
      }
      return owner;
    }

    // 2. Seamless one-time migration from legacy plaintext localStorage -> encrypted IndexedDB
    if (typeof window !== 'undefined') {
      const existingRaw = window.localStorage.getItem(legacyKey);
      if (existingRaw) {
        try {
          const parsed = JSON.parse(existingRaw) as { secretKey?: string; createdAt?: string };
          if (parsed?.secretKey && /^S[A-Z2-7]{55}$/.test(parsed.secretKey)) {
            const kp = Keypair.fromSecret(parsed.secretKey);
            const payload = {
              ownerAddress: kp.publicKey(),
              secretKey: kp.secret(),
              createdAt: parsed.createdAt || new Date().toISOString(),
            };
            const inserted = await saveEncryptedSecret(idbSlot, payload, { overwrite: false }).catch(
              () => false
            );
            window.localStorage.removeItem(legacyKey);
            if (!inserted) {
              const winner = await loadEncryptedSecret<{ secretKey?: string }>(idbSlot);
              if (winner?.secretKey && /^S[A-Z2-7]{55}$/.test(winner.secretKey)) {
                const winKp = Keypair.fromSecret(winner.secretKey);
                const winOwner: DeviceStellarOwner = {
                  ownerAddress: winKp.publicKey(),
                  keypair: winKp,
                };
                deviceOwnerCache.set(cleanKey, winOwner);
                return winOwner;
              }
            }
            const owner: DeviceStellarOwner = { ownerAddress: kp.publicKey(), keypair: kp };
            deviceOwnerCache.set(cleanKey, owner);
            return owner;
          }
        } catch {
          // regenerate cleanly below
        }
      }
    }

    // 3. Generate fresh Ed25519 keypair and atomically insert-if-absent into IndexedDB
    //    (prevents React StrictMode double-mount or cross-tab races from overwriting an existing key!)
    const kp = Keypair.random();
    const inserted = await saveEncryptedSecret(
      idbSlot,
      {
        ownerAddress: kp.publicKey(),
        secretKey: kp.secret(),
        createdAt: new Date().toISOString(),
      },
      { overwrite: false }
    ).catch(() => false);

    if (!inserted) {
      const winner = await loadEncryptedSecret<{ secretKey?: string }>(idbSlot);
      if (winner?.secretKey && /^S[A-Z2-7]{55}$/.test(winner.secretKey)) {
        const winKp = Keypair.fromSecret(winner.secretKey);
        const winOwner: DeviceStellarOwner = { ownerAddress: winKp.publicKey(), keypair: winKp };
        deviceOwnerCache.set(cleanKey, winOwner);
        return winOwner;
      }
    }

    const owner: DeviceStellarOwner = { ownerAddress: kp.publicKey(), keypair: kp };
    deviceOwnerCache.set(cleanKey, owner);
    return owner;
  })().finally(() => {
    inFlightDeviceOwnerPromises.delete(cleanKey);
  });

  inFlightDeviceOwnerPromises.set(cleanKey, run);
  return run;
}

/**
 * Searches all locally stored Stellar device keys on this browser origin (in-memory cache,
 * every `owner:*` slot in encrypted WebCrypto IndexedDB, and legacy `localStorage` slots)
 * for an Ed25519 keypair matching `expectedOwnerAddress`. If found under another slot key
 * (e.g. from before userKey normalization), aliases it under `aliasUserKey` automatically.
 */
export async function findDeviceStellarOwnerByAddress(
  expectedOwnerAddress: string,
  aliasUserKey?: string | null
): Promise<DeviceStellarOwner | null> {
  const target = String(expectedOwnerAddress || '').trim();
  if (!/^G[A-Z2-7]{55}$/.test(target)) return null;
  const cleanAlias = aliasUserKey ? aliasUserKey.trim().toLowerCase() : '';

  for (const cached of deviceOwnerCache.values()) {
    if (cached.ownerAddress === target) {
      if (cleanAlias) deviceOwnerCache.set(cleanAlias, cached);
      return cached;
    }
  }

  if (typeof window === 'undefined') return null;

  // 1. Scan all encrypted `owner:*` slots in WebCrypto IndexedDB
  const db = await openStellarVaultDb().catch(() => null);
  if (db) {
    try {
      const key = await idbGet<CryptoKey>(db, STORE_KEYS, DEVICE_KEY_ID);
      if (key) {
        const allKeys = await idbGetAllKeys(db, STORE_SECRETS).catch(() => []);
        for (const slot of allKeys) {
          if (!slot.startsWith('owner:')) continue;
          const env = await idbGet<EncryptedEnvelope>(db, STORE_SECRETS, slot).catch(() => undefined);
          if (!env?.ciphertextHex || !env?.ivHex) continue;
          try {
            const plainBuf = await window.crypto.subtle.decrypt(
              { name: 'AES-GCM', iv: toArrayBuffer(hexToBytes(env.ivHex)) },
              key,
              toArrayBuffer(hexToBytes(env.ciphertextHex))
            );
            const parsed = JSON.parse(new TextDecoder().decode(plainBuf)) as {
              ownerAddress?: string;
              secretKey?: string;
            };
            if (parsed?.secretKey && /^S[A-Z2-7]{55}$/.test(parsed.secretKey)) {
              const kp = Keypair.fromSecret(parsed.secretKey);
              if (kp.publicKey() === target) {
                const recovered: DeviceStellarOwner = { ownerAddress: target, keypair: kp };
                if (cleanAlias) {
                  deviceOwnerCache.set(cleanAlias, recovered);
                  await saveEncryptedSecret(`owner:${cleanAlias}`, {
                    ownerAddress: target,
                    secretKey: kp.secret(),
                    createdAt: new Date().toISOString(),
                  }).catch(() => {});
                }
                return recovered;
              }
            }
          } catch {
            // Skip unreadable slot
          }
        }
      }
    } finally {
      db.close();
    }
  }

  // 2. Scan any legacy localStorage Stellar owner slots and migrate if matched
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const storageKey = window.localStorage.key(i);
      if (!storageKey || !storageKey.startsWith(LEGACY_LOCAL_STELLAR_OWNER_PREFIX)) continue;
      const raw = window.localStorage.getItem(storageKey);
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw) as { secretKey?: string; createdAt?: string };
        if (parsed?.secretKey && /^S[A-Z2-7]{55}$/.test(parsed.secretKey)) {
          const kp = Keypair.fromSecret(parsed.secretKey);
          if (kp.publicKey() === target) {
            const recovered: DeviceStellarOwner = { ownerAddress: target, keypair: kp };
            const targetSlot = cleanAlias || storageKey.slice(LEGACY_LOCAL_STELLAR_OWNER_PREFIX.length);
            await saveEncryptedSecret(`owner:${targetSlot}`, {
              ownerAddress: target,
              secretKey: kp.secret(),
              createdAt: parsed.createdAt || new Date().toISOString(),
            }).catch(() => {});
            window.localStorage.removeItem(storageKey);
            if (cleanAlias) deviceOwnerCache.set(cleanAlias, recovered);
            return recovered;
          }
        }
      } catch {
        // ignore malformed legacy entry
      }
    }
  } catch {
    // ignore localStorage access failure
  }

  return null;
}

/**
 * Synchronous accessor returning an already-loaded in-memory Stellar owner keypair if initialized.
 * Prefer `getOrCreateDeviceStellarOwnerAsync` for encrypted IndexedDB hydration.
 */
export function getOrCreateDeviceStellarOwner(userKey: string): DeviceStellarOwner {
  const cleanKey = (userKey || 'default').trim().toLowerCase();
  const cached = deviceOwnerCache.get(cleanKey);
  if (cached) return cached;
  const kp = Keypair.random();
  const owner: DeviceStellarOwner = { ownerAddress: kp.publicKey(), keypair: kp };
  deviceOwnerCache.set(cleanKey, owner);
  void saveEncryptedSecret(
    `owner:${cleanKey}`,
    {
      ownerAddress: kp.publicKey(),
      secretKey: kp.secret(),
      createdAt: new Date().toISOString(),
    },
    { overwrite: false }
  ).catch(() => {});
  return owner;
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
 * Encrypted at rest inside WebCrypto IndexedDB (migrating & erasing any legacy localStorage copy).
 * Never sent to the backend — only `identityHashHex` is committed on-chain.
 */
export async function getOrCreateLocalStellarZkIdentity(
  ownerAddress: string
): Promise<LocalStellarZkIdentity> {
  const cached = zkIdentityCache.get(ownerAddress);
  if (cached) return cached;

  const existingInFlight = inFlightZkIdentityPromises.get(ownerAddress);
  if (existingInFlight) return existingInFlight;

  const run = (async (): Promise<LocalStellarZkIdentity> => {
    const idbSlot = `zk:${ownerAddress}`;
    const legacyKey = `${LEGACY_LOCAL_STELLAR_KEY_PREFIX}${ownerAddress}`;

    // 1. Load from encrypted WebCrypto IndexedDB vault
    const fromIdb = await loadEncryptedSecret<LocalStellarZkIdentity>(idbSlot);
    if (fromIdb?.wStellar && fromIdb?.identityHashHex) {
      zkIdentityCache.set(ownerAddress, fromIdb);
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.removeItem(legacyKey);
        } catch {
          // ignore
        }
      }
      return fromIdb;
    }

    // 2. Transparent one-time migration from legacy plaintext localStorage -> encrypted IndexedDB
    if (typeof window !== 'undefined') {
      const existingRaw = window.localStorage.getItem(legacyKey);
      if (existingRaw) {
        try {
          const parsed = JSON.parse(existingRaw) as LocalStellarZkIdentity;
          if (parsed?.wStellar && parsed?.identityHashHex) {
            await saveEncryptedSecret(idbSlot, parsed, { overwrite: false }).catch(() => false);
            window.localStorage.removeItem(legacyKey);
            const winner = (await loadEncryptedSecret<LocalStellarZkIdentity>(idbSlot)) || parsed;
            zkIdentityCache.set(ownerAddress, winner);
            return winner;
          }
        } catch {
          // regenerate below
        }
      }
    }

    // 3. Fresh CSPRNG Poseidon witness atomically inserted-if-absent into IndexedDB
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

    const inserted = await saveEncryptedSecret(idbSlot, record, { overwrite: false }).catch(
      () => false
    );
    if (!inserted) {
      const winner = await loadEncryptedSecret<LocalStellarZkIdentity>(idbSlot);
      if (winner?.wStellar && winner?.identityHashHex) {
        zkIdentityCache.set(ownerAddress, winner);
        return winner;
      }
    }
    zkIdentityCache.set(ownerAddress, record);
    return record;
  })().finally(() => {
    inFlightZkIdentityPromises.delete(ownerAddress);
  });

  inFlightZkIdentityPromises.set(ownerAddress, run);
  return run;
}

async function deriveStellarBackupKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number
): Promise<CryptoKey> {
  const keyMaterial = await window.crypto.subtle.importKey(
    'raw',
    toArrayBuffer(new TextEncoder().encode(passphrase)),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return window.crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: toArrayBuffer(salt), iterations, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/** Exports a passphrase-encrypted PBKDF2-SHA256 + AES-256-GCM backup of the device's Stellar owner & ZK keys. */
export async function exportEncryptedStellarBackup(params: {
  userKey: string;
  passphrase: string;
}): Promise<EncryptedStellarBackupFile> {
  if (!params.passphrase || params.passphrase.length < 8) {
    throw new Error('Choose a recovery passphrase of at least 8 characters.');
  }
  const owner = await getOrCreateDeviceStellarOwnerAsync(params.userKey);
  const zk = await loadEncryptedSecret<LocalStellarZkIdentity>(`zk:${owner.ownerAddress}`);
  const iterations = 310_000;
  const salt = window.crypto.getRandomValues(new Uint8Array(16));
  const iv = window.crypto.getRandomValues(new Uint8Array(12));
  const aesKey = await deriveStellarBackupKey(params.passphrase, salt, iterations);
  const payload = {
    ownerAddress: owner.ownerAddress,
    secretKey: owner.keypair.secret(),
    zkIdentity: zk || null,
  };
  const cipherBuf = await window.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    aesKey,
    toArrayBuffer(new TextEncoder().encode(JSON.stringify(payload)))
  );
  return {
    format: 'iwallet-stellar-backup-v1',
    ownerAddress: owner.ownerAddress,
    identityHashHex: zk?.identityHashHex || null,
    kdf: 'PBKDF2-SHA256',
    iterations,
    saltHex: bytesToHex(salt),
    ivHex: bytesToHex(iv),
    ciphertextHex: bytesToHex(new Uint8Array(cipherBuf)),
    exportedAt: new Date().toISOString(),
  };
}

/** Restores a passphrase-encrypted Stellar backup directly into the device's encrypted WebCrypto IndexedDB vault. */
export async function importEncryptedStellarBackup(params: {
  backup: EncryptedStellarBackupFile;
  passphrase: string;
  userKey: string;
}): Promise<{ ownerAddress: string; identityHashHex: string | null }> {
  const b = params.backup;
  if (!b || b.format !== 'iwallet-stellar-backup-v1' || !b.saltHex || !b.ivHex || !b.ciphertextHex) {
    throw new Error('Invalid Stellar recovery backup file format.');
  }
  const aesKey = await deriveStellarBackupKey(
    params.passphrase,
    hexToBytes(b.saltHex),
    Number(b.iterations || 310_000)
  );
  let plainBuf: ArrayBuffer;
  try {
    plainBuf = await window.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(hexToBytes(b.ivHex)) },
      aesKey,
      toArrayBuffer(hexToBytes(b.ciphertextHex))
    );
  } catch {
    throw new Error('Incorrect Stellar recovery passphrase or corrupted backup.');
  }
  const decoded = JSON.parse(new TextDecoder().decode(plainBuf)) as {
    ownerAddress?: string;
    secretKey?: string;
    zkIdentity?: LocalStellarZkIdentity | null;
  };
  if (!decoded?.secretKey || !/^S[A-Z2-7]{55}$/.test(decoded.secretKey)) {
    throw new Error('Decrypted Stellar backup is missing a valid secret key.');
  }
  const kp = Keypair.fromSecret(decoded.secretKey);
  const cleanKey = (params.userKey || 'default').trim().toLowerCase();
  await saveEncryptedSecret(`owner:${cleanKey}`, {
    ownerAddress: kp.publicKey(),
    secretKey: kp.secret(),
    createdAt: new Date().toISOString(),
  });
  deviceOwnerCache.set(cleanKey, { ownerAddress: kp.publicKey(), keypair: kp });

  if (decoded.zkIdentity?.wStellar && decoded.zkIdentity?.identityHashHex) {
    await saveEncryptedSecret(`zk:${kp.publicKey()}`, decoded.zkIdentity);
    zkIdentityCache.set(kp.publicKey(), decoded.zkIdentity);
  }
  return {
    ownerAddress: kp.publicKey(),
    identityHashHex: decoded.zkIdentity?.identityHashHex || null,
  };
}

/**
 * Exact client-side mirror of `stellar-protocol/contracts/vault/src/lib.rs::compute_stellar_intent_hash`:
 * - V2 (when `validUntil` is provided):
 *     keccak256("IWALLET_STELLAR_V2" || vault.to_xdr() || token.to_xdr() || nonce_32 || amount_i128_le || recipient.to_xdr() || valid_until_u64_le)
 * - V1 (legacy Testnet when `validUntil` is omitted):
 *     keccak256("IWALLET_STELLAR_V1" || vault.to_xdr() || token.to_xdr() || nonce_32 || amount_i128_le || recipient.to_xdr())
 * Masked with `digest[0] &= 0x1F` so it fits strictly below BN254_R.
 */
export function computeStellarIntentHashClient(params: {
  vaultContractId: string;
  tokenContractId: string;
  nonce: Uint8Array;
  amountBaseUnits: bigint;
  recipientAddress: string;
  validUntil?: bigint | number | null;
  domainTag?: string;
}): Uint8Array {
  const hasDeadline = params.validUntil !== undefined && params.validUntil !== null;
  const tagStr =
    params.domainTag ||
    (hasDeadline ? 'IWALLET_STELLAR_V2' : NEXT_PUBLIC_STELLAR_INTENT_DOMAIN_TAG || 'IWALLET_STELLAR_V1');
  const tagBytes = new TextEncoder().encode(tagStr);
  const vaultXdr = new Uint8Array(Address.fromString(params.vaultContractId).toScVal().toXDR());
  const tokenXdr = new Uint8Array(Address.fromString(params.tokenContractId).toScVal().toXDR());
  const amountLe = i128ToLe16(params.amountBaseUnits);
  const recipientXdr = new Uint8Array(
    Address.fromString(params.recipientAddress).toScVal().toXDR()
  );
  const deadlineLe = hasDeadline ? u64ToLe8(BigInt(params.validUntil!)) : new Uint8Array(0);

  const preimage = new Uint8Array(
    tagBytes.length +
      vaultXdr.length +
      tokenXdr.length +
      params.nonce.length +
      amountLe.length +
      recipientXdr.length +
      deadlineLe.length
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
  off += recipientXdr.length;
  if (deadlineLe.length > 0) {
    preimage.set(deadlineLe, off);
  }

  const digest = new Uint8Array(keccak_256(preimage));
  digest[0] &= 0x1f;
  return digest;
}

/**
 * Generates a real BN254 Groth16 proof in the user's browser using snarkjs WASM,
 * verified natively on Soroban via Stellar Protocol 25+ `env.crypto().bn254().pairing_check()`.
 * Automatically binds a 5-minute `validUntil` deadline on Stellar V2 vaults.
 */
export async function proveStellarWithdrawOnDevice(params: {
  ownerAddress: string;
  vaultContractId: string;
  tokenContractId: string;
  recipientAddress: string;
  amountBaseUnits: bigint;
  vaultVersion?: 'v1' | 'v2';
  validUntil?: number | null;
}) {
  const identity = await getOrCreateLocalStellarZkIdentity(params.ownerAddress);
  const nonce = new Uint8Array(32);
  crypto.getRandomValues(nonce);

  const isV2 = params.vaultVersion === 'v2' || (params.validUntil !== undefined && params.validUntil !== null);
  const validUntil = isV2
    ? Number(params.validUntil ?? Math.floor(Date.now() / 1000) + 300)
    : null;

  const intentHashBe = computeStellarIntentHashClient({
    vaultContractId: params.vaultContractId,
    tokenContractId: params.tokenContractId,
    nonce,
    amountBaseUnits: params.amountBaseUnits,
    recipientAddress: params.recipientAddress,
    validUntil,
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
    validUntil,
    intentHashHex: '0x' + bytesToHex(intentHashBe),
    identityHashHex: identity.identityHashHex,
    proofAHex: bytesToHex(proofA),
    proofBHex: bytesToHex(proofB),
    proofCHex: bytesToHex(proofC),
    publicSignals,
  };
}
