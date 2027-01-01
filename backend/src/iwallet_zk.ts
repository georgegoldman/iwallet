import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Transaction } from '@mysten/sui/transactions';
import { normalizeSuiAddress } from '@mysten/sui/utils';
import { bcs } from '@mysten/sui/bcs';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { PasskeyPublicKey } from '@mysten/sui/keypairs/passkey';
import { client } from './index.js';
import {
  appendGasStationSuiFunding,
  computeVaultGasShareMist,
  estimateSponsoredGasBudgetMist,
  gasStationKeypair as agentKeypair,
  gasStationAddress as agentAddress,
  sponsorAndSignTransaction,
  ZK_GAS_SHARE_WITHDRAW_OVERHEAD_MIST,
} from './gas-station/gas-station.service.js';
import { currentUser, requireUser, type AuthUser } from './auth/user-context.js';
import { withIdentityTxQueue } from './iwallet/identity-tx-queue.js';
import {
  registerVaultAutoStageFallbackRunner,
  triggerAutoStageVaultIncoming,
} from './vault-worker/auto-stage-bus.js';
import {
  appendSuiPlatformFeeSplit,
  recordPlatformFeeEvent,
  resolveAssetNotionalUsd,
  type PlatformFeeReceipt,
  type PlatformFeeServiceKind,
} from './fees/platform-fee.js';
import {
  BN254_R,
  CIRCUIT_DIR,
  CIRCUIT_VK_PATH,
  CIRCUIT_WASM_PATH,
  CIRCUIT_ZKEY_PATH,
  bytesToBigIntLE,
  canonicalMoveCoinKey,
  computeIntentHash,
  fieldToBytes32LE,
  generateGroth16Proof,
  generatePoseidonIdentity,
  getPoseidon,
  isSealEnabled,
  keccak_256,
  sealDecryptCredentials,
  sealEncryptCredentials,
  serializeProofToLE,
  snarkjs,
  verificationKeyToBytes,
  createSignedZkIntentToken,
  type SealedBlob,
  type ZkIntentAction,
  type SignedPendingZkIntent,
} from './zk/index.js';
import {
  getAllLaunchedTokens,
  getLatestLaunchedToken,
  recordAssetTransfer,
  recordAssetTransferIfMissing,
  recordVaultTransaction,
  getProtocolObjectId,
  saveProtocolObjectId,
  saveIWalletUserAgentToDb,
  getIWalletAgentsForUser,
  getLatestIWalletAgentForUser,
  getIWalletAgentByNameOrId,
  type IWalletUserAgentRecord,
} from './db.js';
import {
  IWALLET_PACKAGE_ID_ENV,
  IWALLET_STRUCT_PACKAGE_ID_ENV,
  SUINS_PARENT_NFT_ID,
  SUI_ACTIVE_USDC_TYPE,
  SUI_EXPLORER_BASE_URL,
  SUI_NETWORK,
  SUI_SUINS_EXPLORER_URL,
  SUI_USDC_MAINNET_TYPE,
  SUI_USDC_TESTNET_TYPE,
  isCleanIWalletVaultAbi,
} from './utils/constants.js';
import {
  getReservedSuinsSubname,
  getReservedSuinsSubnameForUser,
  getUserRecordByAddressOrEmail,
  isAgentCallNameAvailable,
  isCallerReservedSuinsOwner,
  listReservedSuinsSubnamesForUser,
  markReservedSuinsSubnameClaimed,
  normalizeUnifiedNameLabel,
  saveUserRecordToDb,
  type ReservedSuinsSubnameRow,
} from './user_data.js';

export {
  BN254_R,
  CIRCUIT_DIR,
  CIRCUIT_VK_PATH,
  CIRCUIT_WASM_PATH,
  CIRCUIT_ZKEY_PATH,
  bytesToBigIntLE,
  canonicalMoveCoinKey,
  computeIntentHash,
  fieldToBytes32LE,
  generateGroth16Proof,
  generatePoseidonIdentity,
  serializeProofToLE,
  verificationKeyToBytes,
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const IWALLET_SITE_DIR = path.resolve(__dirname, '../..');
const localRequire = createRequire(import.meta.url);

const YAML = localRequire('yaml') as {
  parse: (str: string) => any;
  stringify: (obj: any, opts?: any) => string;
};
const { suins, SuinsTransaction } = localRequire('@mysten/suins') as {
  suins: () => any;
  SuinsTransaction: new (suinsClient: any, tx: Transaction) => any;
};

let cachedSuinsClient: any = null;
export function getSuinsExtendedClient(): any {
  if (!cachedSuinsClient) {
    cachedSuinsClient = (client as any).$extend(suins());
  }
  return cachedSuinsClient;
}
export function newSuinsTransaction(tx: Transaction) {
  const suinsClient = getSuinsExtendedClient();
  return new SuinsTransaction(suinsClient.suins, tx);
}
export const PLATFORM_SUINS_PARENT_DOMAIN = (
  process.env.SUINS_PARENT_DOMAIN || 'iwallet.sui'
)
  .trim()
  .toLowerCase();
export const DEFAULT_IWALLET_SUINS_PARENT_NFT_ID = SUINS_PARENT_NFT_ID;

// ============================================================================
// IWALLET-SITE CONSTANTS & CONTRACT ADDRESSES (from backend/.env via utils/constants.ts)
// ============================================================================

export const IWALLET_PACKAGE_ID = (() => {
  const id = IWALLET_PACKAGE_ID_ENV;
  if (!id) {
    throw new Error('IWALLET_PACKAGE_ID is missing from backend/.env');
  }
  return id;
})();

// Original package ID defining the runtime struct type `<ORIG_PKG>::prototype::IIdentityV2` for compatible upgrades
export const IWALLET_STRUCT_PACKAGE_ID =
  IWALLET_STRUCT_PACKAGE_ID_ENV || IWALLET_PACKAGE_ID;

const LEGACY_PRE_V4_PACKAGE_IDS = new Set([
  '0x534f3baa38daa6ea4865d5f0ae33cd36d6a3a23cebb7e4b604c633112f2acd0d', // v1 original-id
  '0x26bb78becec6c563b3e4ce375bb306da4c275996adb884f705223582cbab2c3e', // v3 published-at (no v6 fns)
]);

/**
 * True when the deployed `IWALLET_PACKAGE_ID` includes Move v4 (`return_coin_to_vault_v6`,
 * `unstage_to_vault_address_v6`, `rotate_identity_hash_v6`).
 */
export function isIWalletV4PackageConfigured(): boolean {
  const explicit = (process.env.IWALLET_V4_ENABLED || '').trim().toLowerCase();
  if (explicit === 'true' || explicit === '1') return true;
  if (explicit === 'false' || explicit === '0') return false;
  return !LEGACY_PRE_V4_PACKAGE_IDS.has(IWALLET_PACKAGE_ID.toLowerCase());
}

/**
 * True when targeting the clean production `iwallet::vault::Vault` Move ABI
 * (canonical Bag keys, coin-bound Groth16 intent_hash, enforced 24h daily_limit, pause_policy).
 */
export function isCleanVaultAbi(): boolean {
  return isCleanIWalletVaultAbi(SUI_NETWORK);
}

/**
 * Settles a returned `Coin<T>` directly onto the `Vault` / `IIdentityV2` object's own Sui address
 * (`AddressOwner(identityId)`) so balances and transaction Balance Changes appear natively
 * on Suiscan while staying 100% under Transfer-to-Object custody.
 */
export function appendReturnCoinToVaultAddress(
  tx: Transaction,
  identityId: string,
  coinType: string,
  coinArg: ReturnType<Transaction['moveCall']>[number],
  packageId: string = IWALLET_PACKAGE_ID
): void {
  if (isCleanVaultAbi()) {
    tx.moveCall({
      target: `${packageId}::vault::return_coin_to_vault`,
      typeArguments: [coinType],
      arguments: [tx.object(identityId), coinArg],
    });
    return;
  }
  if (isIWalletV4PackageConfigured()) {
    tx.moveCall({
      target: `${packageId}::prototype::return_coin_to_vault_v6`,
      typeArguments: [coinType],
      arguments: [tx.object(identityId), coinArg],
    });
    return;
  }
  tx.transferObjects([coinArg], tx.pure.address(identityId));
}

/**
 * Surfaces leftover staged balance from `staged_balances` back to `AddressOwner(identityId)`
 * inside an atomic PTB.
 */
export function appendUnstageToVaultAddress(
  tx: Transaction,
  params: {
    identityId: string;
    coinType: string;
    bagKey: string;
    packageId?: string;
    force?: boolean;
  }
): void {
  // Keep leftover change safely inside `staged_balances` when automatic incoming staging is active.
  // Unstaging leftovers onto `AddressOwner(identityId)` causes `VaultEventListenerService` to
  // immediately restage the user's own leftover change back into `staged_balances` (wasting gas
  // and emitting false "Vault Deposit Received" notifications). Only unstage when explicitly forced.
  if (!params.force && String(process.env.IWALLET_UNSTAGE_LEFTOVERS || '').trim().toLowerCase() !== 'true') {
    return;
  }
  const packageId = params.packageId || IWALLET_PACKAGE_ID;
  if (isCleanVaultAbi()) {
    tx.moveCall({
      target: `${packageId}::vault::unstage_to_vault_address`,
      typeArguments: [params.coinType],
      arguments: [tx.object(params.identityId)],
    });
    return;
  }
  if (!isIWalletV4PackageConfigured()) return;
  tx.moveCall({
    target: `${packageId}::prototype::unstage_to_vault_address_v6`,
    typeArguments: [params.coinType],
    arguments: [tx.object(params.identityId), tx.pure.string(params.bagKey)],
  });
}

/**
 * Derives the exact deterministic 64-bit little-endian tag from a Sui Object ID matching
 * Move's `object_id_tag(obj_id: ID): u64`.
 */
export function computeObjectIdTagV7(objectId: string): bigint {
  const clean = String(objectId || '')
    .trim()
    .replace(/^0x/i, '')
    .padStart(64, '0');
  const bytes = Uint8Array.from(Buffer.from(clean.slice(0, 16), 'hex'));
  let tag = 0n;
  for (let i = 0; i < 8; i += 1) {
    tag |= BigInt(bytes[i]!) << BigInt(i * 8);
  }
  return tag;
}

/**
 * Settles any `T: key + store` object (NFT, accessory, capability) directly onto the vault's
 * own Sui address (`AddressOwner(identityId)`).
 */
export function appendReturnObjectToVaultV7(
  tx: Transaction,
  identityId: string,
  objectType: string,
  objArg: ReturnType<Transaction['moveCall']>[number],
  packageId: string = IWALLET_PACKAGE_ID
): void {
  if (isCleanVaultAbi()) {
    tx.moveCall({
      target: `${packageId}::vault::return_object_to_vault`,
      typeArguments: [objectType],
      arguments: [tx.object(identityId), objArg],
    });
    return;
  }
  if (isIWalletV4PackageConfigured()) {
    tx.moveCall({
      target: `${packageId}::prototype::return_object_to_vault_v7`,
      typeArguments: [objectType],
      arguments: [tx.object(identityId), objArg],
    });
    return;
  }
  tx.transferObjects([objArg], tx.pure.address(identityId));
}

/**
 * Appends `withdraw_object_with_proof<T>` (or legacy `withdraw_object_with_proof_v7<T>`) to a PTB.
 */
export function appendWithdrawObjectWithProofV7(
  tx: Transaction,
  params: {
    identityId: string;
    objectType: string;
    objectRef: { objectId: string; version: string; digest: string };
    recipientAddress: string;
    proof: LocalMachineDirectProof;
    packageId?: string;
  }
) {
  const pkg = params.packageId || IWALLET_PACKAGE_ID;
  const proofBytes = Uint8Array.from(
    Buffer.from(String(params.proof.proofBytesHex).replace(/^0x/i, ''), 'hex')
  );
  const publicInputsBytes = Uint8Array.from(
    Buffer.from(String(params.proof.publicInputsBytesHex).replace(/^0x/i, ''), 'hex')
  );
  const nonce = Uint8Array.from(
    Buffer.from(String(params.proof.nonceHex).replace(/^0x/i, ''), 'hex')
  );
  const [obj] = tx.moveCall({
    target: isCleanVaultAbi()
      ? `${pkg}::vault::withdraw_object_with_proof`
      : `${pkg}::prototype::withdraw_object_with_proof_v7`,
    typeArguments: [params.objectType],
    arguments: [
      tx.object(params.identityId),
      tx.pure.vector('u8', Array.from(proofBytes)),
      tx.pure.vector('u8', Array.from(publicInputsBytes)),
      tx.pure.vector('u8', Array.from(nonce)),
      tx.receivingRef({
        objectId: params.objectRef.objectId,
        version: params.objectRef.version,
        digest: params.objectRef.digest,
      }),
      tx.pure.address(normalizeSuiAddress(params.recipientAddress)),
      tx.object('0x6'),
    ],
  });
  return obj;
}

/**
 * Appends `transfer_object_with_proof<T>` (or legacy `transfer_object_with_proof_v7<T>`) to a PTB.
 */
export function appendTransferObjectWithProofV7(
  tx: Transaction,
  params: {
    identityId: string;
    objectType: string;
    objectRef: { objectId: string; version: string; digest: string };
    recipientAddress: string;
    proof: LocalMachineDirectProof;
    packageId?: string;
  }
): void {
  const pkg = params.packageId || IWALLET_PACKAGE_ID;
  const proofBytes = Uint8Array.from(
    Buffer.from(String(params.proof.proofBytesHex).replace(/^0x/i, ''), 'hex')
  );
  const publicInputsBytes = Uint8Array.from(
    Buffer.from(String(params.proof.publicInputsBytesHex).replace(/^0x/i, ''), 'hex')
  );
  const nonce = Uint8Array.from(
    Buffer.from(String(params.proof.nonceHex).replace(/^0x/i, ''), 'hex')
  );
  tx.moveCall({
    target: isCleanVaultAbi()
      ? `${pkg}::vault::transfer_object_with_proof`
      : `${pkg}::prototype::transfer_object_with_proof_v7`,
    typeArguments: [params.objectType],
    arguments: [
      tx.object(params.identityId),
      tx.pure.vector('u8', Array.from(proofBytes)),
      tx.pure.vector('u8', Array.from(publicInputsBytes)),
      tx.pure.vector('u8', Array.from(nonce)),
      tx.receivingRef({
        objectId: params.objectRef.objectId,
        version: params.objectRef.version,
        digest: params.objectRef.digest,
      }),
      tx.pure.address(normalizeSuiAddress(params.recipientAddress)),
      tx.object('0x6'),
    ],
  });
}

/**
 * Composable PTB fragment for `send_asset`: transfers an already-withdrawn `Coin<T>` to `recipientAddress`.
 * Legacy `withdrawWithIWalletZkProof` and the Phase 3 Atomic PTB Assembler both share this builder.
 */
export function appendTransferFragment(
  tx: Transaction,
  params: {
    withdrawnCoin: ReturnType<Transaction['moveCall']>[number];
    recipientAddress: string;
  }
): void {
  tx.transferObjects([params.withdrawnCoin], tx.pure.address(params.recipientAddress));
}

export function isMatchingIWalletObjectType(objectType?: string | null): boolean {
  if (!objectType) return false;
  const lower = objectType.toLowerCase();
  const pkg = IWALLET_PACKAGE_ID.toLowerCase();
  const structPkg = IWALLET_STRUCT_PACKAGE_ID.toLowerCase();
  return (
    lower === `${pkg}::vault::vault` ||
    lower === `${structPkg}::vault::vault` ||
    lower === `${pkg}::prototype::iidentityv2` ||
    lower === `${structPkg}::prototype::iidentityv2`
  );
}

/**
 * Appends `link_transaction` (or legacy `link_transaction_v2`) to a PTB so sponsored or cross-protocol
 * transactions remain cryptographically linked and queryable on-chain via `affectedObject: identityId`.
 */
export function attachIWalletTraceLink(
  tx: Transaction,
  identityId: string | null | undefined,
  protocol: string,
  action: string,
  reference: string = ''
): void {
  const cleanId = (identityId || '').trim();
  if (!/^0x[0-9a-fA-F]{16,}$/.test(cleanId)) return;
  tx.moveCall({
    target: isCleanVaultAbi()
      ? `${IWALLET_PACKAGE_ID}::vault::link_transaction`
      : `${IWALLET_PACKAGE_ID}::prototype::link_transaction_v2`,
    arguments: [
      tx.object(cleanId),
      tx.pure.string(protocol),
      tx.pure.string(action),
      tx.pure.string(reference),
    ],
  });
}

export const SUI_COIN_TYPE = '0x2::sui::SUI';
export const USDC_TESTNET_TYPE = SUI_USDC_TESTNET_TYPE;
export const USDC_MAINNET_TYPE = SUI_USDC_MAINNET_TYPE;
export const ACTIVE_USDC_TYPE = SUI_ACTIVE_USDC_TYPE;
export const USDC_DISPLAY_NAME = SUI_NETWORK === 'mainnet' ? 'USD Coin' : 'USD Coin (Testnet)';
export const DEEP_MAINNET_TYPE =
  '0xdeeb7a4662eec9f2f3def03fb937a663dddaa2e215b8078a284d026b7946c270::deep::DEEP';
export const WAL_MAINNET_TYPE =
  '0x356a26eb9e012a68958082340d4c4116e7f55615cf27affcff209cf0ae544f59::wal::WAL';
export const USDT_MAINNET_TYPE =
  '0x375f70cf2ae4c00bf37117d0c85a2c71545e6ee05c4a5c7d282cd66a4504b068::usdt::USDT';
export const DEEP_TESTNET_TYPE =
  '0x36dbef866a1d62bf7328989a10fb2f07d769f4ee587c0de4a0a256e57e0a58a8::deep::DEEP';
export const DBUSDC_TESTNET_TYPE =
  '0xf7152c05930480cd740d7311b5b8b45c6f488e3a53a11c3f74a6fac36a52e0d7::DBUSDC::DBUSDC';
export const DBUSDT_TESTNET_TYPE =
  '0xf7152c05930480cd740d7311b5b8b45c6f488e3a53a11c3f74a6fac36a52e0d7::DBUSDT::DBUSDT';
export const WAL_TESTNET_TYPE =
  '0x9ef7676a9f81937a52ae4b2af8d511a28a0b080477c0c2db40b0ab8882240d76::wal::WAL';
export const DBTC_TESTNET_TYPE =
  '0x6502dae813dbe5e42643c119a6450a518481f03063febc7e20238e43b6ea9e86::dbtc::DBTC';

export const DEFAULT_IWALLET_AGENT = process.env.IWALLET_AGENT_NAME || 'goldman_bot';

// ============================================================================
// AES-256-GCM CONFIG MANAGER (~/.iwallet/config.yml)
// ============================================================================

export interface EncryptedField {
  ciphertext: string;
  iv: string;
  tag: string;
}

export interface AgentPolicyConfig {
  budget_cap: string;
  daily_limit?: string;
  allow_recipients: string[];
  expiration_ms: number;
}

export type WalletCustodyMode = 'user-machine' | 'agent-seal' | 'local-cli' | 'legacy-server';

export function isPasskeyManagedCustodyMode(mode?: string | null): boolean {
  return mode === 'user-machine' || mode === 'agent-seal';
}

export interface StoredIWalletAgent {
  name: string;
  owner_address?: string;
  authorized_gmail?: string;
  identity_id?: string;
  identity_hash: string;
  identity_hash_hex: string;
  identity_hash_le: string;
  kdf_salt: string;
  encrypted_zk_secret: EncryptedField;
  encrypted_salt: EncryptedField;
  encrypted_w?: EncryptedField;
  /** Seal-encrypted {zk_secret, salt, w}; populated in agent-seal / legacy-server mode. */
  sealed_credentials?: SealedBlob;
  /** 'agent-seal' = Passkey owns vault & guardrails, Mysten Seal runs MCP proofs; 'user-machine' = device-only WASM. */
  custody_mode?: WalletCustodyMode;
  policy?: AgentPolicyConfig;
  coin_type?: string;
  package_id?: string;
  network?: string;
  suins_name?: string;
  suins_subname?: string;
  suins_nft_id?: string;
  created_at: string;
  updated_at?: string;
}

export interface IWalletConfigFile {
  version: string;
  agents: Record<string, StoredIWalletAgent>;
}

const DEFAULT_CONFIG_FILE = path.join(os.homedir(), '.iwallet', 'config.yml');

export function getConfigPath(): string {
  return process.env.IWALLET_CONFIG_PATH || DEFAULT_CONFIG_FILE;
}

export function getMasterPassword(override?: string): string {
  return (
    override ||
    process.env.IWALLET_MASTER_PASSWORD ||
    process.env.MASTER_PASSWORD ||
    'iwallet-local-master-secret'
  );
}

function deriveKey(password: string, salt: Buffer): Buffer {
  return crypto.pbkdf2Sync(password, salt, 100_000, 32, 'sha256');
}

export function encryptData(
  plaintext: string,
  password: string,
  saltHex?: string
): { encrypted: EncryptedField; kdfSalt: string } {
  const salt = saltHex ? Buffer.from(saltHex, 'hex') : crypto.randomBytes(16);
  const key = deriveKey(password, salt);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    encrypted: {
      ciphertext: ciphertext.toString('hex'),
      iv: iv.toString('hex'),
      tag: tag.toString('hex'),
    },
    kdfSalt: salt.toString('hex'),
  };
}

export function decryptData(enc: EncryptedField, password: string, kdfSaltHex: string): string {
  const candidates = Array.from(
    new Set([
      password,
      process.env.IWALLET_MASTER_PASSWORD || '',
      process.env.MASTER_PASSWORD || '',
      'iwallet-local-master-secret',
      'iwallet-master-password',
      'password123',
      'test1234',
      'admin123',
      '',
    ])
  );
  const salt = Buffer.from(kdfSaltHex, 'hex');
  const iv = Buffer.from(enc.iv, 'hex');
  const tag = Buffer.from(enc.tag, 'hex');
  const ciphertext = Buffer.from(enc.ciphertext, 'hex');

  let lastErr: unknown;
  for (const pwd of candidates) {
    try {
      const key = deriveKey(pwd, salt);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      return plaintext.toString('utf8');
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

export function loadIWalletConfig(filePath?: string): IWalletConfigFile {
  const p = filePath || getConfigPath();
  if (!fs.existsSync(p)) {
    return { version: '1.0', agents: {} };
  }
  const raw = fs.readFileSync(p, 'utf8');
  const parsed = YAML.parse(raw);
  return {
    version: parsed?.version || '1.0',
    agents: parsed?.agents || {},
  };
}

export function saveIWalletAgent(agent: StoredIWalletAgent, filePath?: string): void {
  const p = filePath || getConfigPath();
  const dir = path.dirname(p);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const cfg = loadIWalletConfig(p);
  cfg.agents[agent.name] = {
    ...cfg.agents[agent.name],
    ...agent,
    updated_at: new Date().toISOString(),
  };
  fs.writeFileSync(p, YAML.stringify(cfg, { indent: 2 }), { mode: 0o600 });
}

export function removeLocalIWalletAgent(nameOrIdentityId: string, filePath?: string): boolean {
  const p = filePath || getConfigPath();
  if (!fs.existsSync(p)) return false;
  const target = nameOrIdentityId.trim().toLowerCase();
  if (!target) return false;
  const cfg = loadIWalletConfig(p);
  let removed = false;
  for (const [k, v] of Object.entries(cfg.agents)) {
    if (
      k.toLowerCase() === target ||
      v?.name?.toLowerCase() === target ||
      v?.identity_id?.toLowerCase() === target
    ) {
      delete cfg.agents[k];
      removed = true;
    }
  }
  if (removed) {
    fs.writeFileSync(p, YAML.stringify(cfg, { indent: 2 }), { mode: 0o600 });
  }
  return removed;
}

export function listIWalletAgents(filePath?: string): StoredIWalletAgent[] {
  return Object.values(loadIWalletConfig(filePath).agents);
}

export function deriveDefaultBotNameForUser(userAddress: string): string {
  const clean = userAddress.trim().toLowerCase().replace(/^0x/, '');
  return `iwallet_${clean.slice(0, 6)}_${clean.slice(-4)}`;
}

export function deriveDefaultSuiNSLabelForAgent(agentNameOrAddress: string): string {
  const { label } = normalizeUnifiedNameLabel(agentNameOrAddress, PLATFORM_SUINS_PARENT_DOMAIN);
  if (label.length >= 1) return label;
  return 'user';
}

export function hydrateAgentFromDbRecord(
  rec: IWalletUserAgentRecord,
  localFallback?: StoredIWalletAgent | null
): StoredIWalletAgent | null {
  if (!rec || !rec.identity_id) return localFallback || null;
  let sealed: SealedBlob | undefined =
    rec.sealed_credentials_json === null ? undefined : localFallback?.sealed_credentials;
  if (rec.sealed_credentials_json) {
    try {
      const parsed = JSON.parse(rec.sealed_credentials_json);
      if (parsed && parsed.ciphertext && parsed.id_hex && parsed.package_id && parsed.policy_object_id) {
        sealed = parsed as SealedBlob;
      }
    } catch {
      // ignore invalid JSON
    }
  }
  const parseEnc = (raw?: string | null, fallback?: EncryptedField): EncryptedField => {
    if (raw) {
      try {
        const p = JSON.parse(raw);
        if (p && typeof p.ciphertext === 'string') return p as EncryptedField;
      } catch {
        // ignore
      }
    }
    return fallback || { ciphertext: '', iv: '', tag: '' };
  };
  let allowRecipients: string[] = localFallback?.policy?.allow_recipients || [];
  if (rec.allow_recipients_json) {
    try {
      const parsed = JSON.parse(rec.allow_recipients_json);
      if (Array.isArray(parsed)) allowRecipients = parsed;
    } catch {
      // ignore
    }
  }
  const idHashHex = rec.identity_hash_hex || localFallback?.identity_hash_hex || '';
  const idHashLe =
    rec.identity_hash_le ||
    localFallback?.identity_hash_le ||
    idHashHex.replace(/^0x/i, '');

  const encZkSecret = parseEnc(rec.encrypted_zk_secret_json, localFallback?.encrypted_zk_secret);
  const encSalt = parseEnc(rec.encrypted_salt_json, localFallback?.encrypted_salt);
  const encW = parseEnc(rec.encrypted_w_json, localFallback?.encrypted_w);
  const kdfSalt = rec.kdf_salt || localFallback?.kdf_salt || '';
  const ownerLower = (rec.user_address || localFallback?.owner_address || '').trim().toLowerCase();
  const hasPasskeyOwner =
    /^0x[0-9a-f]{64}$/.test(ownerLower) && ownerLower !== agentAddress.toLowerCase();
  const custodyMode: WalletCustodyMode = sealed?.ciphertext
    ? hasPasskeyOwner
      ? 'agent-seal'
      : 'legacy-server'
    : kdfSalt && encZkSecret?.ciphertext
    ? 'local-cli'
    : 'user-machine';

  return {
    name: rec.agent_name,
    owner_address: rec.user_address || localFallback?.owner_address,
    authorized_gmail: rec.authorized_gmail || localFallback?.authorized_gmail || undefined,
    identity_id: rec.identity_id,
    identity_hash: rec.identity_hash_dec || localFallback?.identity_hash || '',
    identity_hash_hex: idHashHex,
    identity_hash_le: idHashLe,
    kdf_salt: kdfSalt,
    encrypted_zk_secret: encZkSecret,
    encrypted_salt: encSalt,
    encrypted_w: encW,
    ...(sealed ? { sealed_credentials: sealed } : {}),
    custody_mode: custodyMode,
    policy: {
      budget_cap: rec.budget_cap_mist || localFallback?.policy?.budget_cap || '500000000',
      daily_limit: rec.budget_cap_mist || localFallback?.policy?.daily_limit || '500000000',
      allow_recipients: allowRecipients,
      expiration_ms: Number(rec.expiration_ms || localFallback?.policy?.expiration_ms || Date.now() + 86400000),
    },
    coin_type: localFallback?.coin_type || SUI_COIN_TYPE,
    package_id: localFallback?.package_id || IWALLET_PACKAGE_ID,
    network: localFallback?.network || SUI_NETWORK,
    suins_name: rec.suins_name || localFallback?.suins_name || undefined,
    suins_subname: rec.suins_name || localFallback?.suins_subname || undefined,
    suins_nft_id: localFallback?.suins_nft_id,
    created_at: rec.created_at || localFallback?.created_at || new Date().toISOString(),
  };
}

export function getAgentCustodyMode(agent?: StoredIWalletAgent | null): WalletCustodyMode {
  if (!agent) return 'user-machine';
  if (agent.custody_mode) return agent.custody_mode;
  if (agent.sealed_credentials?.ciphertext) {
    const ownerLower = (agent.owner_address || '').trim().toLowerCase();
    const hasPasskeyOwner =
      /^0x[0-9a-f]{64}$/.test(ownerLower) && ownerLower !== agentAddress.toLowerCase();
    return hasPasskeyOwner ? 'agent-seal' : 'legacy-server';
  }
  if (agent.kdf_salt && agent.encrypted_zk_secret?.ciphertext) return 'local-cli';
  return 'user-machine';
}

export function hasValidLocalZkCredentials(
  agent?: StoredIWalletAgent | null,
  masterPassword?: string
): boolean {
  if (!agent || !agent.identity_id) return false;
  // User-machine custodial vaults store NO secret on the backend — on-chain identity_id + commitment is valid.
  if (getAgentCustodyMode(agent) === 'user-machine') {
    return Boolean(agent.identity_hash_hex || agent.identity_hash_le);
  }
  if (agent.sealed_credentials?.ciphertext) {
    // Seal ciphertexts can only be opened asynchronously via key servers; presence is enough here.
    return true;
  }
  if (!agent.kdf_salt || !agent.encrypted_zk_secret?.ciphertext) {
    return false;
  }
  try {
    const pass = getMasterPassword(masterPassword);
    const zk = decryptData(agent.encrypted_zk_secret, pass, agent.kdf_salt);
    const salt = decryptData(agent.encrypted_salt, pass, agent.kdf_salt);
    return Boolean(zk && salt);
  } catch {
    return false;
  }
}

/**
 * Strictly looks up the StoredIWalletAgent(s) owned by a specific user (by address, identityId, or Gmail).
 * NEVER falls back to another user's iWallet or goldman_bot, and requires valid Seal or local ZK credentials.
 */
export async function getOwnedIWalletAgentsForUser(
  userOrGmail: string,
  filePath?: string,
  opts?: { requireSpendCredentials?: boolean }
): Promise<StoredIWalletAgent[]> {
  const requireCreds = opts?.requireSpendCredentials !== false;
  if (!userOrGmail || !userOrGmail.trim()) return [];
  const queryLower = userOrGmail.trim().toLowerCase();
  const cfg = loadIWalletConfig(filePath);
  const allLocal = Object.values(cfg.agents);
  const dbRows = await getIWalletAgentsForUser(queryLower);
  const callerGmail = currentUser()?.gmail?.toLowerCase();
  const extraDbRows =
    callerGmail && callerGmail !== queryLower ? await getIWalletAgentsForUser(callerGmail) : [];
  const mergedDbRows = [...dbRows, ...extraDbRows];

  const byIdentityMap = new Map<string, StoredIWalletAgent>();

  for (const row of mergedDbRows) {
    const localMatch = allLocal.find(
      (a) =>
        (a.identity_id && a.identity_id.toLowerCase() === row.identity_id.toLowerCase()) ||
        a.name.toLowerCase() === row.agent_name.toLowerCase()
    );
    const hydrated = hydrateAgentFromDbRecord(row, localMatch);
    if (
      hydrated &&
      hydrated.identity_id &&
      (!requireCreds || hasValidLocalZkCredentials(hydrated))
    ) {
      byIdentityMap.set(hydrated.identity_id.toLowerCase(), hydrated);
    }
  }

  const dbNames = new Set(mergedDbRows.map((r) => r.agent_name.toLowerCase()));
  const dbIds = new Set(mergedDbRows.map((r) => r.identity_id.toLowerCase()));
  const derivedDefault1 = queryLower.startsWith('0x')
    ? deriveDefaultBotNameForUser(queryLower).toLowerCase()
    : '';
  const cleanHex = queryLower.replace(/^0x/, '');
  const derivedDefault2 = queryLower.startsWith('0x')
    ? `bot_${cleanHex.slice(0, 6)}_${cleanHex.slice(-4)}`
    : '';

  for (const a of allLocal) {
    if (!a.identity_id || (requireCreds && !hasValidLocalZkCredentials(a))) continue;
    const matchesOwner =
      (a.owner_address && a.owner_address.toLowerCase() === queryLower) ||
      (a.identity_id && a.identity_id.toLowerCase() === queryLower) ||
      (a.authorized_gmail && a.authorized_gmail.toLowerCase() === queryLower) ||
      (callerGmail && a.authorized_gmail && a.authorized_gmail.toLowerCase() === callerGmail) ||
      dbNames.has(a.name.toLowerCase()) ||
      dbIds.has(a.identity_id.toLowerCase()) ||
      (!a.owner_address &&
        derivedDefault1 &&
        (a.name.toLowerCase() === derivedDefault1 || a.name.toLowerCase() === derivedDefault2));

    if (matchesOwner && !byIdentityMap.has(a.identity_id.toLowerCase())) {
      byIdentityMap.set(a.identity_id.toLowerCase(), a);
    }
  }

  return Array.from(byIdentityMap.values());
}

/** True when the stored iWallet agent belongs to `addressOrGmail` (DB registry or config owner). */
async function isAgentOwnedBy(agent: StoredIWalletAgent, address: string): Promise<boolean> {
  const addr = (address || '').trim().toLowerCase();
  const caller = currentUser();
  const callerGmail = caller?.gmail?.toLowerCase();
  const callerAgentId = caller?.agentId?.toLowerCase();
  if (addr && agent.owner_address && agent.owner_address.toLowerCase() === addr) return true;
  if (addr && agent.identity_id && agent.identity_id.toLowerCase() === addr) return true;
  if (callerAgentId && agent.identity_id && agent.identity_id.toLowerCase() === callerAgentId) {
    return true;
  }
  if (callerGmail && agent.authorized_gmail && agent.authorized_gmail.toLowerCase() === callerGmail) {
    return true;
  }
  const rows = addr ? await getIWalletAgentsForUser(addr) : [];
  const gmailRows = callerGmail ? await getIWalletAgentsForUser(callerGmail) : [];
  return [...rows, ...gmailRows].some(
    (r) =>
      r.agent_name.toLowerCase() === agent.name.toLowerCase() ||
      (!!agent.identity_id && r.identity_id.toLowerCase() === agent.identity_id.toLowerCase())
  );
}

/**
 * Resolves an iWallet for the AUTHENTICATED caller only. There is no global "current user":
 * without a request identity this returns null, and an agent owned by someone else is never returned.
 */
export async function findIWalletAgentStrict(
  agentNameOrAddress?: string,
  filePath?: string,
  opts?: { requireSpendCredentials?: boolean }
): Promise<StoredIWalletAgent | null> {
  const user = currentUser();
  if (!user) return null;
  const effectiveCaller = user.agentId || user.address || user.gmail || '';
  const found = await findIWalletAgentStrictInner(
    agentNameOrAddress,
    filePath,
    effectiveCaller,
    opts
  );
  if (!found) return null;
  return (await isAgentOwnedBy(found, user.address || user.agentId || '')) ? found : null;
}

async function findIWalletAgentStrictInner(
  agentNameOrAddress: string | undefined,
  filePath: string | undefined,
  connectedUser: string,
  opts?: { requireSpendCredentials?: boolean }
): Promise<StoredIWalletAgent | null> {
  const requireCreds = opts?.requireSpendCredentials !== false;
  const cfg = loadIWalletConfig(filePath);
  const all = Object.values(cfg.agents);
  const explicitArg = (agentNameOrAddress || '').trim();
  const callerGmail = currentUser()?.gmail?.toLowerCase();

  // 1. If an explicit 0x... value was passed:
  if (explicitArg.startsWith('0x')) {
    const dbById = await getIWalletAgentByNameOrId(explicitArg);
    const byIdentityId = all.find(
      (a) => a.identity_id && a.identity_id.toLowerCase() === explicitArg.toLowerCase()
    );
    if (dbById && dbById.identity_id.toLowerCase() === explicitArg.toLowerCase()) {
      const hydrated = hydrateAgentFromDbRecord(dbById, byIdentityId);
      if (hydrated && (!requireCreds || hasValidLocalZkCredentials(hydrated))) return hydrated;
    }
    if (byIdentityId) {
      return byIdentityId;
    }

    const owned = await getOwnedIWalletAgentsForUser(explicitArg, filePath, opts);
    if (owned.length === 0) return null;

    const perUserActive = (await getProtocolObjectId(
      `active_iwallet_agent_${explicitArg.toLowerCase()}`,
      ''
    )).trim();
    if (perUserActive) {
      const matchActive = owned.find((a) => a.name.toLowerCase() === perUserActive.toLowerCase());
      if (matchActive) return matchActive;
    }

    const latestDb =
      (await getLatestIWalletAgentForUser(explicitArg)) ||
      (callerGmail ? await getLatestIWalletAgentForUser(callerGmail) : undefined);
    if (latestDb) {
      const matchDb = owned.find(
        (a) =>
          a.name.toLowerCase() === latestDb.agent_name.toLowerCase() ||
          a.identity_id?.toLowerCase() === latestDb.identity_id.toLowerCase()
      );
      if (matchDb) return matchDb;
    }

    return owned[0];
  }

  // 2. If an explicit agent name, SuiNS name, or Gmail (non-0x) was passed:
  if (explicitArg) {
    const cleanArg = explicitArg.toLowerCase().replace(/^@/, '');
    const dbRow =
      (await getIWalletAgentByNameOrId(cleanArg)) ||
      (cleanArg.includes('@') ? await getLatestIWalletAgentForUser(cleanArg) : undefined);
    const directLocal =
      cfg.agents[explicitArg] ||
      all.find(
        (a) =>
          a.name.toLowerCase() === cleanArg ||
          a.suins_name?.toLowerCase() === cleanArg ||
          a.suins_subname?.toLowerCase() === cleanArg ||
          a.authorized_gmail?.toLowerCase() === cleanArg
      );
    const direct = dbRow ? hydrateAgentFromDbRecord(dbRow, directLocal) : directLocal;
    if (direct && direct.identity_id) {
      if (!(await isAgentOwnedBy(direct, connectedUser))) {
        if (connectedUser && connectedUser !== explicitArg) {
          const userOwn = await findIWalletAgentStrictInner(
            connectedUser,
            filePath,
            connectedUser,
            opts
          );
          if (userOwn) return userOwn;
        }
        return null;
      }
      return direct;
    }
    if (connectedUser && connectedUser !== explicitArg) {
      const userOwn = await findIWalletAgentStrictInner(
        connectedUser,
        filePath,
        connectedUser,
        opts
      );
      if (userOwn) return userOwn;
    }
    return null;
  }

  // 3. No explicit argument passed — strictly resolve ONLY the authenticated caller's iWallet!
  if (connectedUser) {
    return findIWalletAgentStrictInner(connectedUser, filePath, connectedUser, opts);
  }
  if (callerGmail) {
    return findIWalletAgentStrictInner(callerGmail, filePath, callerGmail, opts);
  }

  return null;
}

export async function resolveIWalletAgent(
  agentName?: string,
  filePath?: string
): Promise<StoredIWalletAgent> {
  const user = requireUser();
  const strict = await findIWalletAgentStrict(agentName, filePath);
  if (strict) return strict;

  // NEVER fall back to another user's iWallet (or a default/shared bot).
  throw new Error(
    `Authenticated user (${user.gmail || user.address}) does not have an Agent iWallet (IIdentityV2) yet${
      agentName && !agentName.trim().startsWith('0x') ? ` named '${agentName.trim()}'` : ''
    }. Complete onboarding to provision your Agent iWallet and .iwallet.sui subdomain first.`
  );
}

export async function decryptIWalletCredentials(
  agentName?: string,
  masterPassword?: string,
  filePath?: string
) {
  const agent = await resolveIWalletAgent(agentName, filePath);
  if (getAgentCustodyMode(agent) === 'user-machine') {
    throw new Error(
      'CLIENT_ZK_PROOF_REQUIRED: This iWallet uses user-machine Poseidon custody. The Poseidon secret lives exclusively on the user device and cannot be decrypted by the backend.'
    );
  }
  if (agent.sealed_credentials?.ciphertext) {
    const { zk_secret, salt, w } = await sealDecryptCredentials(agent.sealed_credentials);
    return { zk_secret, salt, w, agent };
  }
  const pass = getMasterPassword(masterPassword);
  const zk_secret = decryptData(agent.encrypted_zk_secret, pass, agent.kdf_salt);
  const salt = decryptData(agent.encrypted_salt, pass, agent.kdf_salt);
  const w = agent.encrypted_w ? decryptData(agent.encrypted_w, pass, agent.kdf_salt) : '';

  // Auto-upgrade legacy unsealed agents to Seal encryption and persist to DB mapped to the user!
  if (isSealEnabled() && agent.identity_id && zk_secret && salt) {
    try {
      const sealed = await sealEncryptCredentials({ zk_secret, salt, w });
      agent.sealed_credentials = sealed;
      saveIWalletAgent(agent, filePath);
      await saveIWalletUserAgentToDb({
        userAddress: agent.owner_address || agent.identity_id,
        agentName: agent.name,
        identityId: agent.identity_id,
        identityHashHex: agent.identity_hash_hex,
        identityHashDec: agent.identity_hash,
        identityHashLe: agent.identity_hash_le,
        budgetCapMist: agent.policy?.budget_cap || '500000000',
        suinsName: agent.suins_name,
        authorizedGmail: agent.authorized_gmail,
        sealedCredentialsJson: JSON.stringify(sealed),
      });
    } catch {
      // non-fatal if Seal auto-upgrade fails offline
    }
  }

  return { zk_secret, salt, w, agent };
}

/**
 * On-Chain iWallet (`IIdentityV2`) Source-of-Truth Discovery & Verification:
 * Queries the Sui blockchain directly for `${IWALLET_PACKAGE_ID}::prototype::create_iidentity_for_owner_v2`
 * transactions and verifies the live `IIdentityV2` object on-chain using the package version's object type.
 */
export async function fetchOnChainIWalletForAddress(
  agentNameOrAddress?: string,
  filePath?: string,
  opts?: { requireSpendCredentials?: boolean }
): Promise<{
  identityId: string;
  name: string;
  owner: string;
  userOwnerAddress: string;
  identityHashHex: string;
  objectType: string;
  stagedBagId: string;
  stagedBagSize: number;
  activePolicy: {
    budgetCapMist: string;
    budgetCapSui: number;
    amountSpentMist: string;
    amountSpentSui: number;
    remainingMist: string;
    dailyLimitMist?: string;
    dailyLimitSui?: number;
    spentTodayMist?: string;
    spentTodaySui?: number;
    lastResetTimestampMs?: number;
    paused?: boolean;
    allowRecipients: string[];
    expirationMs: number;
    isExpired: boolean;
  } | null;
  storedAgent: StoredIWalletAgent | null;
} | null> {
  const caller = currentUser();
  const rawArg = (
    agentNameOrAddress?.trim() ||
    caller?.agentId ||
    caller?.address ||
    caller?.gmail ||
    ''
  ).trim();
  if (!rawArg) return null;

  const cfg = loadIWalletConfig(filePath);
  const allLocal = Object.values(cfg.agents);

  const parseIWalletObject = async (objectId: string) => {
    if (!objectId || !objectId.startsWith('0x')) return null;
    try {
      const objRes = await client.getObject({
        objectId,
        include: { json: true },
      });
      const obj = objRes.object;
      if (!obj || !isMatchingIWalletObjectType(obj.type)) {
        return null;
      }
      const jsonObj = (obj.json as Record<string, any>) || {};
      const onChainName = String(jsonObj.name || '');
      const onChainOwner = String(jsonObj.owner || '');
      let identityHashHex = '';
      if (typeof jsonObj.identity_hash === 'string') {
        identityHashHex = '0x' + Buffer.from(jsonObj.identity_hash, 'base64').toString('hex');
      } else if (Array.isArray(jsonObj.identity_hash)) {
        identityHashHex = '0x' + Buffer.from(jsonObj.identity_hash).toString('hex');
      }

      const rawBagId =
        jsonObj.staged_balances?.id?.id ||
        jsonObj.staged_balances?.fields?.id?.id ||
        jsonObj.staged_balances?.id ||
        '';
      const stagedBagId = typeof rawBagId === 'string' && rawBagId.startsWith('0x') ? rawBagId : '';
      const rawBagSize =
        jsonObj.staged_balances?.size ??
        jsonObj.staged_balances?.fields?.size ??
        0;
      const stagedBagSize = Number(rawBagSize || 0);

      let activePolicy: {
        budgetCapMist: string;
        budgetCapSui: number;
        amountSpentMist: string;
        amountSpentSui: number;
        remainingMist: string;
        dailyLimitMist?: string;
        dailyLimitSui?: number;
        spentTodayMist?: string;
        spentTodaySui?: number;
        lastResetTimestampMs?: number;
        paused?: boolean;
        allowRecipients: string[];
        expirationMs: number;
        isExpired: boolean;
      } | null = null;

      const p = jsonObj.active_policy?.fields || jsonObj.active_policy;
      if (p && p.budget_cap !== undefined) {
        const cap = BigInt(p.budget_cap || 0);
        const spent = BigInt(p.amount_spent || 0);
        const dailyCap = BigInt(p.daily_limit || 0);
        const spentToday = BigInt(p.spent_today || 0);
        const lastResetMs = Number(p.last_reset_timestamp || 0);
        const expMs = Number(p.expiration_ms || 0);
        activePolicy = {
          budgetCapMist: cap.toString(),
          budgetCapSui: Number(cap) / 1e9,
          amountSpentMist: spent.toString(),
          amountSpentSui: Number(spent) / 1e9,
          remainingMist: (cap > spent ? cap - spent : 0n).toString(),
          ...(p.daily_limit !== undefined
            ? {
                dailyLimitMist: dailyCap.toString(),
                dailyLimitSui: Number(dailyCap) / 1e9,
                spentTodayMist: spentToday.toString(),
                spentTodaySui: Number(spentToday) / 1e9,
                lastResetTimestampMs: lastResetMs,
              }
            : {}),
          ...(p.paused !== undefined ? { paused: Boolean(p.paused) } : {}),
          allowRecipients: Array.isArray(p.allow_recipients) ? p.allow_recipients : [],
          expirationMs: expMs,
          isExpired: expMs > 0 && Date.now() > expMs,
        };
      }

      const storedAgent =
        allLocal.find(
          (a) => a.identity_id && a.identity_id.toLowerCase() === obj.objectId.toLowerCase()
        ) ||
        allLocal.find(
          (a) => !a.identity_id && a.name.toLowerCase() === onChainName.toLowerCase()
        ) ||
        null;

      return {
        identityId: obj.objectId,
        name: onChainName,
        owner: onChainOwner,
        identityHashHex: identityHashHex || storedAgent?.identity_hash_hex || '',
        objectType: obj.type,
        stagedBagId,
        stagedBagSize,
        activePolicy,
        storedAgent,
      };
    } catch {
      return null;
    }
  };

  // Case A: Explicit non-0x agent name or Gmail passed
  if (!rawArg.startsWith('0x')) {
    const ownedByGmail = await getOwnedIWalletAgentsForUser(rawArg, filePath, opts);
    for (const candidate of ownedByGmail) {
      if (candidate?.identity_id) {
        const parsed = await parseIWalletObject(candidate.identity_id);
        if (parsed) {
          return {
            ...parsed,
            userOwnerAddress: candidate.owner_address || parsed.owner,
          };
        }
      }
    }
    const localCandidate =
      cfg.agents[rawArg] ||
      allLocal.find((a) => a.name.toLowerCase() === rawArg.toLowerCase());
    if (localCandidate?.identity_id) {
      const parsed = await parseIWalletObject(localCandidate.identity_id);
      if (parsed) {
        return {
          ...parsed,
          userOwnerAddress: localCandidate.owner_address || parsed.owner,
        };
      }
    }
  }

  // Case B: 0x... address passed — first check known local identity_id or owner_address mapping to avoid unnecessary RPC calls
  if (rawArg.startsWith('0x')) {
    const byIdentityId = allLocal.find(
      (a) => a.identity_id && a.identity_id.toLowerCase() === rawArg.toLowerCase()
    );
    if (byIdentityId?.identity_id) {
      const verified = await parseIWalletObject(byIdentityId.identity_id);
      if (verified) {
        return {
          ...verified,
          userOwnerAddress: byIdentityId.owner_address || verified.owner,
        };
      }
    }

    const localOwnedList = await getOwnedIWalletAgentsForUser(rawArg, filePath, opts);
    for (const candidate of localOwnedList) {
      if (candidate?.identity_id) {
        const verified = await parseIWalletObject(candidate.identity_id);
        if (verified) {
          return {
            ...verified,
            userOwnerAddress: rawArg,
          };
        }
      }
    }

    const directAsVault = await parseIWalletObject(rawArg);
    if (directAsVault) {
      return {
        ...directAsVault,
        userOwnerAddress: directAsVault.storedAgent?.owner_address || directAsVault.owner,
      };
    }
  }

  // Fallback: query the Sui chain directly by package version & object type
  const cleanUser = rawArg.toLowerCase();
  const addrClean = cleanUser.replace(/^0x/, '');
  const addrTag = `${addrClean.slice(0, 6)}_${addrClean.slice(-4)}`;
  const derivedName = deriveDefaultBotNameForUser(cleanUser).toLowerCase();

  try {
    const createTargets = isCleanVaultAbi()
      ? [`${IWALLET_PACKAGE_ID}::vault::create_vault`]
      : [
          `${IWALLET_PACKAGE_ID}::prototype::create_iidentity_for_owner_v8`,
          `${IWALLET_PACKAGE_ID}::prototype::create_iidentity_for_owner_v2`,
        ];
    const listResponses = await Promise.all(
      createTargets.map((fn) =>
        (client as any)
          .listTransactions({
            filter: { function: fn },
            limit: 50,
            include: { transaction: true, effects: true, objectTypes: true },
          })
          .catch(() => ({ transactions: [] }))
      )
    );

    const txs = listResponses.flatMap((r: any) => [...(r.transactions || [])].reverse());
    for (const item of txs) {
      const tx = (item as any).Transaction || item;
      if (!tx?.status?.success) continue;
      const types = (tx.objectTypes as Record<string, string>) || {};

      for (const ch of tx.effects?.changedObjects || []) {
        if (ch.idOperation === 'Created' && isMatchingIWalletObjectType(types[ch.objectId])) {
          const parsed = await parseIWalletObject(ch.objectId);
          if (!parsed) continue;

          // Never match legacy shared `goldman_bot` to a connected user wallet
          if (parsed.name.toLowerCase() === 'goldman_bot' && rawArg.startsWith('0x')) {
            continue;
          }

          const nameLower = parsed.name.toLowerCase();
          const matchesByNameTag =
            nameLower === derivedName ||
            nameLower.endsWith(`_${addrTag}`) ||
            (!rawArg.startsWith('0x') && nameLower === rawArg.toLowerCase());
          const matchesByOnChainOwner =
            rawArg.startsWith('0x') &&
            parsed.owner.toLowerCase() === cleanUser &&
            cleanUser !== agentAddress.toLowerCase();
          const matchesByLocalOwner =
            rawArg.startsWith('0x') &&
            parsed.storedAgent?.owner_address?.toLowerCase() === cleanUser;

          if (
            (matchesByNameTag || matchesByOnChainOwner || matchesByLocalOwner) &&
            (opts?.requireSpendCredentials === false || hasValidLocalZkCredentials(parsed.storedAgent))
          ) {
            return {
              ...parsed,
              userOwnerAddress: rawArg.startsWith('0x') ? rawArg : parsed.owner,
            };
          }
        }
      }
    }
  } catch {
    // Ignore if listTransactions is unsupported on gRPC client
  }

  return null;
}

// ============================================================================
// POSEIDON + GROTH16 ZERO-KNOWLEDGE PROVER (imported & re-exported from ./zk/index.js)
// ============================================================================

/**
 * Authenticates an iWallet AGENT by its on-chain identity (no secrets leave the agent):
 * the agent proves, with the same Groth16 circuit used for withdrawals, that it knows the `w` behind the
 * `identity_hash` stored in its `IIdentityV2` object, bound to a server-issued one-time challenge
 * (intent = keccak(nonce || amount=0 || recipient=agentId)). Returns the verified on-chain agent.
 */
export async function verifyAgentAuthProof(params: {
  agentId: string;
  nonceHex: string;
  proof: unknown;
  publicSignals: unknown;
}): Promise<{ agentId: string; agentName: string; ownerAddress: string }> {
  const agentId = String(params.agentId || '').trim().toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(agentId)) throw new Error('agentId must be a 0x... IIdentityV2 object id');
  const nonce = Uint8Array.from(Buffer.from(String(params.nonceHex || '').replace(/^0x/, ''), 'hex'));
  if (nonce.length !== 32) throw new Error('Invalid challenge nonce');
  const signals = Array.isArray(params.publicSignals) ? params.publicSignals.map((x) => String(x)) : [];
  if (signals.length !== 2) throw new Error('publicSignals must be [identity_hash, intent_hash]');

  // 1. The identity hash being proven must be the one registered in the agent's on-chain IIdentityV2 object
  const onChain = await fetchOnChainIWalletForAddress(agentId);
  if (!onChain || onChain.identityId.toLowerCase() !== agentId || !onChain.identityHashHex) {
    throw new Error('No IIdentityV2 agent found on-chain for that agentId');
  }
  const onChainIdentityField = bytesToBigIntLE(
    Uint8Array.from(Buffer.from(onChain.identityHashHex.replace(/^0x/, ''), 'hex'))
  );
  if (BigInt(signals[0]) !== onChainIdentityField) {
    throw new Error('Proof is for a different identity than the on-chain agent');
  }

  // 2. The intent must be exactly this challenge (one-time nonce, amount 0, recipient = agentId)
  const expectedIntent = bytesToBigIntLE(computeIntentHash(nonce, 0n, agentId));
  if (BigInt(signals[1]) !== expectedIntent) {
    throw new Error('Proof is not bound to the issued challenge');
  }

  // 3. The Groth16 proof itself must verify against the circuit verification key
  const vkJson = JSON.parse(fs.readFileSync(CIRCUIT_VK_PATH, 'utf-8'));
  const ok = await snarkjs.groth16.verify(vkJson, signals, params.proof as any);
  if (!ok) throw new Error('ZK_GROTH16_PROOF_INVALID');

  return {
    agentId,
    agentName: onChain.name,
    ownerAddress: (onChain.userOwnerAddress || onChain.owner || '').toLowerCase(),
  };
}

// ============================================================================
// COIN TYPE & DECIMAL RESOLUTION (SUI, USDC, DEEP, & LAUNCHED TOKENS)
// ============================================================================

const coinMetadataCache = new Map<
  string,
  { symbol: string; name: string; coinType: string; decimals: number }
>();

let launchedTokensFallbackCache: {
  expiresAt: number;
  tokens: Awaited<ReturnType<typeof getAllLaunchedTokens>>;
} | null = null;

async function getCachedLaunchedTokensForMetadata() {
  const now = Date.now();
  if (launchedTokensFallbackCache && launchedTokensFallbackCache.expiresAt > now) {
    return launchedTokensFallbackCache.tokens;
  }
  const tokens = await getAllLaunchedTokens().catch(() => []);
  launchedTokensFallbackCache = {
    expiresAt: now + 60_000,
    tokens,
  };
  return tokens;
}

function formatCoinTypePreservingCase(rawCoinType: string): string {
  const clean = rawCoinType.trim();
  const parts = clean.split('::');
  if (parts.length !== 3) return clean;
  const rawAddr = parts[0].toLowerCase().replace(/^0x0*/, '');
  return `0x${rawAddr || '0'}::${parts[1]}::${parts[2]}`;
}

export async function resolveIWalletCoinType(assetOrCoinType?: string): Promise<{
  symbol: string;
  name: string;
  coinType: string;
  decimals: number;
}> {
  const inputRaw = String(assetOrCoinType || 'SUI').trim();
  const raw =
    !inputRaw.startsWith('0x') && inputRaw.includes('::') ? `0x${inputRaw}` : inputRaw;
  const upper = raw.toUpperCase();
  const canon = raw.includes('::') ? canonicalCoinTypeKey(raw) : '';

  if (
    upper === 'SUI' ||
    canon === canonicalCoinTypeKey(SUI_COIN_TYPE)
  ) {
    return { symbol: 'SUI', name: 'Sui Network', coinType: SUI_COIN_TYPE, decimals: 9 };
  }

  if (
    upper === 'USDC' ||
    canon === canonicalCoinTypeKey(USDC_TESTNET_TYPE) ||
    canon === canonicalCoinTypeKey(USDC_MAINNET_TYPE)
  ) {
    return { symbol: 'USDC', name: USDC_DISPLAY_NAME, coinType: ACTIVE_USDC_TYPE, decimals: 6 };
  }

  if (
    upper === 'USDT' ||
    upper === 'SUIUSDT' ||
    canon === canonicalCoinTypeKey(USDT_MAINNET_TYPE) ||
    canon ===
      canonicalCoinTypeKey(
        '0xc060006111016b8a020ad5b33834984a437aaa7d3c74c18e09a95d48aceab08c::coin::COIN'
      )
  ) {
    if (SUI_NETWORK === 'mainnet') {
      const resolvedUsdtType =
        canon ===
        canonicalCoinTypeKey(
          '0xc060006111016b8a020ad5b33834984a437aaa7d3c74c18e09a95d48aceab08c::coin::COIN'
        )
          ? '0xc060006111016b8a020ad5b33834984a437aaa7d3c74c18e09a95d48aceab08c::coin::COIN'
          : USDT_MAINNET_TYPE;
      return { symbol: 'USDT', name: 'Tether USD', coinType: resolvedUsdtType, decimals: 6 };
    }
    return {
      symbol: 'DBUSDT',
      name: 'DeepBook USDT (Testnet)',
      coinType: DBUSDT_TESTNET_TYPE,
      decimals: 6,
    };
  }

  if (upper === 'DBUSDC' || canon === canonicalCoinTypeKey(DBUSDC_TESTNET_TYPE)) {
    return {
      symbol: 'DBUSDC',
      name: 'DeepBook USD Coin (Testnet)',
      coinType: DBUSDC_TESTNET_TYPE,
      decimals: 6,
    };
  }

  if (upper === 'DBUSDT' || canon === canonicalCoinTypeKey(DBUSDT_TESTNET_TYPE)) {
    return {
      symbol: 'DBUSDT',
      name: 'DeepBook USDT (Testnet)',
      coinType: DBUSDT_TESTNET_TYPE,
      decimals: 6,
    };
  }

  if (
    upper === 'WAL' ||
    canon === canonicalCoinTypeKey(WAL_TESTNET_TYPE) ||
    canon === canonicalCoinTypeKey(WAL_MAINNET_TYPE)
  ) {
    return {
      symbol: 'WAL',
      name: SUI_NETWORK === 'mainnet' ? 'Walrus' : 'Walrus (Testnet)',
      coinType: SUI_NETWORK === 'mainnet' ? WAL_MAINNET_TYPE : WAL_TESTNET_TYPE,
      decimals: 9,
    };
  }

  if (upper === 'DBTC' || canon === canonicalCoinTypeKey(DBTC_TESTNET_TYPE)) {
    return {
      symbol: 'DBTC',
      name: 'DeepBook BTC (Testnet)',
      coinType: DBTC_TESTNET_TYPE,
      decimals: 8,
    };
  }

  if (
    upper === 'DEEP' ||
    canon === canonicalCoinTypeKey(DEEP_TESTNET_TYPE) ||
    canon === canonicalCoinTypeKey(DEEP_MAINNET_TYPE)
  ) {
    return {
      symbol: 'DEEP',
      name: 'DeepBook Token',
      coinType: SUI_NETWORK === 'mainnet' ? DEEP_MAINNET_TYPE : DEEP_TESTNET_TYPE,
      decimals: 6,
    };
  }

  let lookupCoinType = raw;
  let dbFallbackToken: { token_symbol: string; token_name: string; coin_type: string } | null = null;
  if (!raw.includes('::')) {
    const saved = await getLatestLaunchedToken(raw);
    if (saved && saved.coin_type) {
      lookupCoinType = saved.coin_type;
      dbFallbackToken = saved;
    } else {
      // Resolve canonical Sui ecosystem tickers (LOFI, CETUS, BLUE, BTC, WBTC, LBTC, ETH, NAVX, etc.)
      // via TokenRegistryService so policy reads, USD valuation, and swaps always get exact Move coinType + decimals.
      try {
        const { tokenRegistryServiceSingleton } = await import('./wallet/token-registry.service.js');
        const regMeta = await tokenRegistryServiceSingleton
          .resolveTokenMetadata(raw, {
            network: SUI_NETWORK === 'mainnet' ? 'mainnet' : 'testnet',
            allowLongTailDiscovery: false,
          })
          .catch(() => null);
        if (regMeta?.coinType && regMeta.coinType.includes('::')) {
          return {
            symbol: regMeta.symbol || upper,
            name: regMeta.name || `${regMeta.symbol || upper} Token`,
            coinType: regMeta.coinType,
            decimals: Number.isFinite(regMeta.decimals) ? regMeta.decimals : 9,
          };
        }
      } catch {
        // Fall through to metadata lookup below
      }
    }
  }

  const normalizedType = formatCoinTypePreservingCase(lookupCoinType);
  const effectiveCanon = normalizedType.includes('::')
    ? canonicalCoinTypeKey(normalizedType)
    : canon;

  if (effectiveCanon && coinMetadataCache.has(effectiveCanon)) {
    return coinMetadataCache.get(effectiveCanon)!;
  }

  const sym = (normalizedType.split('::').pop() || 'TOKEN').toUpperCase();
  let metaDecimals = normalizedType.toLowerCase().includes('::usdc::') ? 6 : 9;
  let metaSymbol = sym;
  let metaName = `${sym} Token`;
  let foundOnChainMeta = false;

  // Chain-first metadata lookup for ALL non-hardcoded coins (including launched coins in staged_balances Bag)
  if (normalizedType.includes('::')) {
    const onChainMeta = await (client as any)
      .getCoinMetadata?.({ coinType: normalizedType })
      .catch(() => null);
    const md = onChainMeta?.coinMetadata;
    if (md && typeof md.decimals === 'number') {
      metaDecimals = md.decimals;
      if (md.symbol) metaSymbol = String(md.symbol).trim() || metaSymbol;
      if (md.name) metaName = String(md.name).trim() || metaName;
      foundOnChainMeta = true;
    }
  }

  // Fallback to launched_tokens DB metadata only when on-chain RPC metadata is unavailable
  if (!foundOnChainMeta) {
    const savedByType =
      dbFallbackToken ||
      (await getCachedLaunchedTokensForMetadata()).find(
        (t) => canonicalCoinTypeKey(t.coin_type) === effectiveCanon
      );
    if (savedByType) {
      metaSymbol = savedByType.token_symbol || metaSymbol;
      metaName = savedByType.token_name || metaName;
      metaDecimals = 9;
    }
  }

  const resolved = {
    symbol: metaSymbol,
    name: metaName,
    coinType: normalizedType,
    decimals: metaDecimals,
  };
  if (effectiveCanon && foundOnChainMeta) {
    coinMetadataCache.set(effectiveCanon, resolved);
  }
  return resolved;
}

// ============================================================================
// ON-CHAIN IIDENTITY_V2 VAULT READS, STAGING (RECEIVE), & ZK WITHDRAWAL (SEND)
// ============================================================================

/**
 * Cross-process per-vault async FIFO mutex keyed by canonical lowercase `identityId`.
 * Delegates to Layer 5 `withIdentityTxQueue` so parent-process staging, in-process calls,
 * and forked MCP worker subprocesses NEVER race on `IIdentityV2` shared-object versions.
 */
export async function withVaultMutationLock<T>(
  identityId: string,
  fn: () => Promise<T>,
  label = 'vault_mutation'
): Promise<T> {
  return withIdentityTxQueue(identityId, fn, label);
}

export interface VaultLocalStagedNotification {
  identityId: string;
  agentName: string | null;
  digests: string[];
  stagedCoins: Array<{
    symbol: string;
    coinType: string;
    bagKey: string;
    objectId: string;
    balanceRaw: string;
    amountFormatted: string;
    source: 'coin_object' | 'address_balance';
  }>;
}

type VaultStagingNotificationHook = (payload: VaultLocalStagedNotification) => void | Promise<void>;
const vaultStagingHooks = new Set<VaultStagingNotificationHook>();

export function registerVaultStagingNotificationHook(
  hook: VaultStagingNotificationHook
): () => void {
  vaultStagingHooks.add(hook);
  return () => {
    vaultStagingHooks.delete(hook);
  };
}

/**
 * Returns all distinct `bagKey` strings stored in `staged_balances: bag::Bag`
 * whose canonical coin type matches `targetCoinType` (handling 0-padded vs stripped
 * package addresses and `type_name::with_defining_ids` keys without `0x`).
 */
export function resolveVaultBagKeysForCoin(
  bagEntries: ReadonlyArray<{ bagKey: string; coinType: string }>,
  targetCoinType: string
): string[] {
  const targetCanon = canonicalCoinTypeKey(
    !targetCoinType.startsWith('0x') && targetCoinType.includes('::')
      ? `0x${targetCoinType}`
      : targetCoinType
  );
  if (!targetCanon) return [];

  const matched: string[] = [];
  const seen = new Set<string>();
  for (const entry of bagEntries) {
    const entryCoinRaw =
      !entry.coinType.startsWith('0x') && entry.coinType.includes('::')
        ? `0x${entry.coinType}`
        : entry.coinType;
    const entryBagRaw =
      !entry.bagKey.startsWith('0x') && entry.bagKey.includes('::')
        ? `0x${entry.bagKey}`
        : entry.bagKey;
    if (
      canonicalCoinTypeKey(entryCoinRaw) === targetCanon ||
      canonicalCoinTypeKey(entryBagRaw) === targetCanon
    ) {
      if (entry.bagKey && !seen.has(entry.bagKey)) {
        seen.add(entry.bagKey);
        matched.push(entry.bagKey);
      }
    }
  }
  return matched;
}

/**
 * Reads staged_balances<T> inside an IIdentityV2 shared object using Sui simulateTransaction
 */
export async function readStagedBalanceMist(
  identityId: string,
  coinType: string,
  packageId: string = IWALLET_PACKAGE_ID,
  bagKey?: string
): Promise<bigint> {
  try {
    const tx = new Transaction();
    tx.setSender(agentAddress);
    if (isCleanVaultAbi()) {
      tx.moveCall({
        target: `${packageId}::vault::staged_balance`,
        typeArguments: [coinType],
        arguments: [tx.object(identityId)],
      });
    } else {
      tx.moveCall({
        target: `${packageId}::prototype::staged_balance_v2`,
        typeArguments: [coinType],
        arguments: [tx.object(identityId), tx.pure.string(bagKey || coinType)],
      });
    }
    const sim = await client.simulateTransaction({
      transaction: tx,
      include: { commandResults: true },
    });
    const retBytes = sim.commandResults?.[0]?.returnValues?.[0]?.bcs;
    if (retBytes) {
      return BigInt(bcs.u64().parse(retBytes));
    }
  } catch {
    // Key not in staged_balances bag yet -> 0n
  }
  return 0n;
}

/**
 * Reads ALL staged_balances<T> bag entries in a SINGLE Sui `simulateTransaction` PTB call
 * (`prototype::staged_balance_v2` returns 0 when absent without aborting).
 * Falls back gracefully to per-key `readStagedBalanceMist` only if the batched simulation fails.
 */
export async function readBatchedStagedBalancesMist(
  identityId: string,
  entries: ReadonlyArray<{ bagKey: string; coinType: string }>,
  packageId: string = IWALLET_PACKAGE_ID,
  fallbackReadFn: (id: string, ct: string, pkg: string, key?: string) => Promise<bigint> = readStagedBalanceMist
): Promise<Map<string, bigint>> {
  const result = new Map<string, bigint>();
  if (!identityId || entries.length === 0) return result;

  // Deduplicate by exact bagKey while preserving valid Move coinType formatting
  const uniqueEntries: Array<{ bagKey: string; coinType: string }> = [];
  const seenKeys = new Set<string>();
  for (const entry of entries) {
    const bagKey = String(entry?.bagKey || '').trim();
    const rawType = String(entry?.coinType || '').trim();
    if (!bagKey || !rawType.includes('::') || seenKeys.has(bagKey)) continue;
    seenKeys.add(bagKey);
    const formattedType = formatCoinTypePreservingCase(
      rawType.startsWith('0x') ? rawType : `0x${rawType}`
    );
    uniqueEntries.push({ bagKey, coinType: formattedType });
  }
  if (uniqueEntries.length === 0) return result;

  try {
    const tx = new Transaction();
    tx.setSender(agentAddress);
    const idArg = tx.object(identityId);
    for (const item of uniqueEntries) {
      if (isCleanVaultAbi()) {
        tx.moveCall({
          target: `${packageId}::vault::staged_balance`,
          typeArguments: [item.coinType],
          arguments: [idArg],
        });
      } else {
        tx.moveCall({
          target: `${packageId}::prototype::staged_balance_v2`,
          typeArguments: [item.coinType],
          arguments: [idArg, tx.pure.string(item.bagKey)],
        });
      }
    }
    const sim = await client.simulateTransaction({
      transaction: tx,
      include: { commandResults: true },
    });
    const cmdResults = sim.commandResults;
    if (Array.isArray(cmdResults) && cmdResults.length === uniqueEntries.length) {
      let allDecoded = true;
      for (let i = 0; i < uniqueEntries.length; i++) {
        const retBytes = cmdResults[i]?.returnValues?.[0]?.bcs;
        if (retBytes) {
          result.set(uniqueEntries[i]!.bagKey, BigInt(bcs.u64().parse(retBytes)));
        } else {
          allDecoded = false;
          break;
        }
      }
      if (allDecoded) {
        return result;
      }
      result.clear();
    }
  } catch {
    // Fall back below if any single type argument failed in the batched PTB
  }

  const perKey = await Promise.all(
    uniqueEntries.map(async (item) => ({
      bagKey: item.bagKey,
      bal: await fallbackReadFn(identityId, item.coinType, packageId, item.bagKey),
    }))
  );
  for (const item of perKey) {
    result.set(item.bagKey, item.bal);
  }
  return result;
}

/**
 * Reads and sums staged balance across all canonically matching `bagKey`s in `staged_balances`,
 * returning both the total base-unit balance and the authoritative `primaryBagKey` to pass into
 * `receive_coin_v2`, `receive_funds_v2`, or `withdraw_with_proof_v2`.
 */
export async function readCanonicalStagedBalanceMist(
  identityId: string,
  coinType: string,
  packageId: string = IWALLET_PACKAGE_ID,
  bagEntries?: ReadonlyArray<{ bagKey: string; coinType: string }>,
  readFn: (id: string, ct: string, pkg: string, key?: string) => Promise<bigint> = readStagedBalanceMist
): Promise<{
  totalStagedMist: bigint;
  primaryBagKey: string;
  perKeyBalances: Array<{ bagKey: string; balanceMist: bigint }>;
}> {
  const defaultKey = formatCoinTypePreservingCase(
    !coinType.startsWith('0x') && coinType.includes('::') ? `0x${coinType}` : coinType
  );
  if (!identityId) {
    return { totalStagedMist: 0n, primaryBagKey: defaultKey, perKeyBalances: [] };
  }

  if (bagEntries) {
    const matchedKeys = resolveVaultBagKeysForCoin(bagEntries, defaultKey);
    if (matchedKeys.length === 0) {
      return { totalStagedMist: 0n, primaryBagKey: defaultKey, perKeyBalances: [] };
    }
    const perKeyBalances = await Promise.all(
      matchedKeys.map(async (bagKey) => ({
        bagKey,
        balanceMist: await readFn(identityId, defaultKey, packageId, bagKey),
      }))
    );
    let totalStagedMist = 0n;
    let bestKey = matchedKeys[0]!;
    let bestBal = -1n;
    for (const item of perKeyBalances) {
      totalStagedMist += item.balanceMist;
      if (item.balanceMist > bestBal) {
        bestBal = item.balanceMist;
        bestKey = item.bagKey;
      }
    }
    return { totalStagedMist, primaryBagKey: bestKey, perKeyBalances };
  }

  const singleBal = await readFn(identityId, defaultKey, packageId, defaultKey);
  return {
    totalStagedMist: singleBal,
    primaryBagKey: defaultKey,
    perKeyBalances: [{ bagKey: defaultKey, balanceMist: singleBal }],
  };
}

/**
 * Lists all `(bagKey, coinType)` pairs inside an `IIdentityV2.staged_balances` Bag,
 * decoding Sui gRPC `0x1::string::String` BCS dynamic field names (`df.name.bcs`).
 */
export async function listStagedBalanceBagEntries(
  stagedBagId: string
): Promise<Array<{ bagKey: string; coinType: string }>> {
  if (!stagedBagId) return [];
  const entries: Array<{ bagKey: string; coinType: string }> = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const bagRes = await (client as any)
      .listDynamicFields?.({ parentId: stagedBagId, cursor })
      .catch(() => null);
    for (const df of bagRes?.dynamicFields || []) {
      let keyStr = '';
      if (
        df?.name?.bcs instanceof Uint8Array &&
        String(df?.name?.type || '').endsWith('::string::String')
      ) {
        try {
          keyStr = bcs.string().parse(df.name.bcs);
        } catch {
          keyStr = '';
        }
      } else if (typeof df?.name?.json === 'string') {
        keyStr = df.name.json;
      } else if (typeof df?.name?.value === 'string') {
        keyStr = df.name.value;
      }
      const match =
        typeof df?.valueType === 'string' ? df.valueType.match(/Balance<([^>]+)>/) : null;
      const coinType = (match?.[1] || (keyStr.includes('::') ? keyStr : '')).trim();
      const bagKey = (keyStr || coinType).trim();
      if (coinType && coinType.includes('::') && bagKey) {
        entries.push({ bagKey, coinType });
      }
    }
    if (!bagRes?.hasNextPage || !bagRes?.cursor) break;
    cursor = bagRes.cursor;
  }
  return entries;
}

export interface OnChainCoinPolicy {
  coinType: string;
  symbol: string;
  name: string;
  decimals: number;
  budgetCapRaw: string;
  budgetCapHuman: number;
  amountSpentRaw: string;
  amountSpentHuman: number;
  remainingRaw: string;
  remainingHuman: number;
  expirationMs: number;
  isExpired: boolean;
}

const COIN_POLICY_KEY_BCS = bcs.struct('CoinPolicyKey', {
  coin_type: bcs.string(),
});

const COIN_POLICY_CAP_BCS = bcs.struct('CoinPolicyCap', {
  budget_cap: bcs.u64(),
  amount_spent: bcs.u64(),
  expiration_ms: bcs.u64(),
});

const VAULT_COIN_POLICY_CAP_BCS = bcs.struct('VaultCoinPolicyCap', {
  budget_cap: bcs.u64(),
  amount_spent: bcs.u64(),
  daily_limit: bcs.u64(),
  spent_today: bcs.u64(),
  last_reset_timestamp: bcs.u64(),
  expiration_ms: bcs.u64(),
});

export function formatPolicyAmountHuman(raw: bigint, decimals: number): string {
  const div = Math.pow(10, Math.max(0, decimals));
  return (Number(raw) / div).toFixed(Math.min(6, Math.max(2, decimals))).replace(/\.?0+$/, '') || '0';
}

function buildOnChainCoinPolicySummary(params: {
  meta: { symbol: string; name: string; coinType: string; decimals: number };
  budgetCapRaw: bigint;
  amountSpentRaw: bigint;
  expirationMs: number;
}): OnChainCoinPolicy {
  const div = Math.pow(10, params.meta.decimals);
  const remainingRaw =
    params.budgetCapRaw > params.amountSpentRaw
      ? params.budgetCapRaw - params.amountSpentRaw
      : 0n;
  return {
    coinType: params.meta.coinType,
    symbol: params.meta.symbol,
    name: params.meta.name,
    decimals: params.meta.decimals,
    budgetCapRaw: params.budgetCapRaw.toString(),
    budgetCapHuman: Number(params.budgetCapRaw) / div,
    amountSpentRaw: params.amountSpentRaw.toString(),
    amountSpentHuman: Number(params.amountSpentRaw) / div,
    remainingRaw: remainingRaw.toString(),
    remainingHuman: Number(remainingRaw) / div,
    expirationMs: params.expirationMs,
    isExpired: params.expirationMs > 0 && Date.now() > params.expirationMs,
  };
}

/**
 * Decodes `vault::coin_policy<T>` (7-tuple: exists, budget_cap, amount_spent, daily_limit,
 * spent_today, last_reset_timestamp, expiration_ms) or legacy `prototype::coin_policy_v3<T>`
 * (4-tuple: exists, budget_cap, amount_spent, expiration_ms) from Sui simulation returnValues.
 */
export function decodeVaultCoinPolicyReturnValues(
  rets: Array<{ bcs?: Uint8Array | null } | null | undefined> | null | undefined,
  cleanAbi: boolean
): { budgetCapRaw: bigint; amountSpentRaw: bigint; expirationMs: number } | null {
  if (!rets || !rets[0]?.bcs) return null;
  if (cleanAbi && rets.length >= 6) {
    const exists = bcs.bool().parse(rets[0].bcs);
    if (!exists) return null;
    const budgetCapRaw = BigInt(bcs.u64().parse(rets[1]!.bcs!));
    const amountSpentRaw = BigInt(bcs.u64().parse(rets[2]!.bcs!));
    // `vault::coin_policy` returns 7 values: [5] is `last_reset_timestamp`, [6] is `expiration_ms`!
    const expBcs = rets.length >= 7 && rets[6]?.bcs ? rets[6].bcs : rets[5]?.bcs;
    const expirationMs = expBcs ? Number(bcs.u64().parse(expBcs)) : 0;
    return { budgetCapRaw, amountSpentRaw, expirationMs };
  }
  if (!cleanAbi && rets.length >= 4) {
    const exists = bcs.bool().parse(rets[0].bcs);
    if (!exists) return null;
    const budgetCapRaw = BigInt(bcs.u64().parse(rets[1]!.bcs!));
    const amountSpentRaw = BigInt(bcs.u64().parse(rets[2]!.bcs!));
    const expirationMs = Number(bcs.u64().parse(rets[3]!.bcs!));
    return { budgetCapRaw, amountSpentRaw, expirationMs };
  }
  return null;
}

/**
 * Reads the dedicated per-coin `CoinPolicyCap` dynamic field attached to `IIdentityV2`
 * via `vault::coin_policy<T>` / `prototype::coin_policy_v3<T>`. Returns `null` when no dedicated cap has been set.
 */
export async function readCoinPolicyOnChain(
  identityId: string,
  coinType: string,
  packageId: string = IWALLET_PACKAGE_ID
): Promise<OnChainCoinPolicy | null> {
  if (!identityId || !coinType) return null;
  const meta = await resolveIWalletCoinType(coinType);
  try {
    const tx = new Transaction();
    tx.setSender(agentAddress);
    const cleanAbi = isCleanVaultAbi();
    tx.moveCall({
      target: cleanAbi
        ? `${packageId}::vault::coin_policy`
        : `${packageId}::prototype::coin_policy_v3`,
      typeArguments: [meta.coinType],
      arguments: [tx.object(identityId)],
    });
    const sim = await client.simulateTransaction({
      transaction: tx,
      include: { commandResults: true },
    });
    const rets = sim.commandResults?.[0]?.returnValues;
    const decoded = decodeVaultCoinPolicyReturnValues(rets, cleanAbi);
    if (decoded) {
      return buildOnChainCoinPolicySummary({
        meta,
        budgetCapRaw: decoded.budgetCapRaw,
        amountSpentRaw: decoded.amountSpentRaw,
        expirationMs: decoded.expirationMs,
      });
    }
    if (rets && rets[0]?.bcs && !bcs.bool().parse(rets[0].bcs)) {
      return null;
    }
  } catch {
    // Fallback to dynamic-field scan below when packageId or RPC differs
  }
  const all = await listAllCoinPoliciesOnChain(identityId);
  const canon = canonicalCoinTypeKey(meta.coinType);
  return all.find((p) => canonicalCoinTypeKey(p.coinType) === canon) || null;
}

/**
 * Lists all dedicated per-coin `CoinPolicyCap` dynamic fields stored on an `IIdentityV2` UID.
 */
export async function listAllCoinPoliciesOnChain(
  identityId: string
): Promise<OnChainCoinPolicy[]> {
  if (!identityId) return [];
  const results: OnChainCoinPolicy[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const res = await (client as any)
      .listDynamicFields?.({ parentId: identityId, cursor })
      .catch(() => null);
    const entries = (res?.dynamicFields || []).filter((df: any) => {
      const vt = String(df?.valueType || '');
      return vt.endsWith('::vault::CoinPolicyCap') || vt.endsWith('::prototype::CoinPolicyCap');
    });

    const parsed = await Promise.all(
      entries.map(async (df: any) => {
        try {
          let rawKey = '';
          if (df?.name?.bcs instanceof Uint8Array) {
            const decodedKey = COIN_POLICY_KEY_BCS.parse(df.name.bcs);
            rawKey = String(decodedKey?.coin_type || '').trim();
          }
          if (!rawKey) return null;

          const dfDetail = await (client as any)
            .getDynamicField?.({ parentId: identityId, name: df.name })
            .catch(() => null);
          const valBcs = dfDetail?.dynamicField?.value?.bcs;
          if (!(valBcs instanceof Uint8Array)) return null;

          const isVaultCap = String(df?.valueType || '').endsWith('::vault::CoinPolicyCap');
          const decodedCap = isVaultCap
            ? VAULT_COIN_POLICY_CAP_BCS.parse(valBcs)
            : COIN_POLICY_CAP_BCS.parse(valBcs);
          const meta = await resolveIWalletCoinType(
            rawKey.startsWith('0x') ? rawKey : `0x${rawKey}`
          );
          return buildOnChainCoinPolicySummary({
            meta,
            budgetCapRaw: BigInt(decodedCap.budget_cap),
            amountSpentRaw: BigInt(decodedCap.amount_spent),
            expirationMs: Number(decodedCap.expiration_ms),
          });
        } catch {
          return null;
        }
      })
    );

    for (const item of parsed) {
      if (item) results.push(item);
    }
    if (!res?.hasNextPage || !res?.cursor) break;
    cursor = res.cursor;
  }
  return results;
}

export interface OnChainTrustedRecipient {
  recipient: string;
  expirationMs: number;
  isExpired: boolean;
  isGasStation: boolean;
}

const TRUSTED_RECIPIENT_KEY_BCS = bcs.struct('TrustedRecipientKey', {
  recipient: bcs.fixedArray(32, bcs.u8()),
});

const TRUSTED_RECIPIENT_ENTRY_BCS = bcs.struct('TrustedRecipientEntry', {
  expiration_ms: bcs.u64(),
});

/**
 * Lists all V8 cap-exempt `TrustedRecipientEntry` dynamic fields attached to an `IIdentityV2` UID.
 * Transfers to any active (non-expired) trusted recipient bypass the agent spending cap on-chain
 * while still requiring a valid BN254 Groth16 ZK proof and an active un-revoked master policy.
 */
export async function listTrustedRecipientsOnChain(
  identityId: string
): Promise<OnChainTrustedRecipient[]> {
  if (!identityId) return [];
  const results: OnChainTrustedRecipient[] = [];
  const seen = new Set<string>();
  const nowMs = Date.now();
  const gasStationLower = agentAddress.toLowerCase();
  let cursor: string | undefined;

  for (let page = 0; page < 10; page++) {
    const res = await (client as any)
      .listDynamicFields?.({ parentId: identityId, cursor })
      .catch(() => null);
    const entries = (res?.dynamicFields || []).filter((df: any) => {
      const vt = String(df?.valueType || '');
      return (
        vt.endsWith('::vault::TrustedRecipientEntry') ||
        vt.endsWith('::prototype::TrustedRecipientEntry')
      );
    });

    const parsed = await Promise.all(
      entries.map(async (df: any) => {
        try {
          let recipientAddr = '';
          if (df?.name?.bcs instanceof Uint8Array) {
            const decodedKey = TRUSTED_RECIPIENT_KEY_BCS.parse(df.name.bcs);
            if (Array.isArray(decodedKey?.recipient) && decodedKey.recipient.length === 32) {
              recipientAddr = normalizeSuiAddress(
                '0x' + Buffer.from(decodedKey.recipient).toString('hex')
              ).toLowerCase();
            }
          }
          if (!recipientAddr) return null;

          let expirationMs = 0;
          const dfDetail = await (client as any)
            .getDynamicField?.({ parentId: identityId, name: df.name })
            .catch(() => null);
          const valBcs = dfDetail?.dynamicField?.value?.bcs;
          if (valBcs instanceof Uint8Array) {
            const decodedEntry = TRUSTED_RECIPIENT_ENTRY_BCS.parse(valBcs);
            expirationMs = Number(decodedEntry?.expiration_ms || 0);
          }

          return {
            recipient: recipientAddr,
            expirationMs,
            isExpired: expirationMs > 0 && nowMs > expirationMs,
            isGasStation: recipientAddr === gasStationLower,
          } satisfies OnChainTrustedRecipient;
        } catch {
          return null;
        }
      })
    );

    for (const item of parsed) {
      if (item && !seen.has(item.recipient)) {
        seen.add(item.recipient);
        results.push(item);
      }
    }
    if (!res?.hasNextPage || !res?.cursor) break;
    cursor = res.cursor;
  }

  return results;
}

/**
 * Checks whether `recipient` is on `identityId`'s active V8 cap-exempt Trusted Allowlist.
 * Uses `prototype::is_trusted_recipient_v8` on-chain simulation with a dynamic-field fallback
 * (returning `false` safely on pre-V8 deployments).
 */
export async function isTrustedRecipientOnChain(
  identityId: string,
  recipient: string,
  packageId: string = IWALLET_PACKAGE_ID
): Promise<boolean> {
  if (!identityId || !recipient) return false;
  let normalized = '';
  try {
    normalized = normalizeSuiAddress(recipient).toLowerCase();
  } catch {
    return false;
  }

  try {
    const tx = new Transaction();
    tx.setSender(agentAddress);
    tx.moveCall({
      target: isCleanVaultAbi()
        ? `${packageId}::vault::is_trusted_recipient`
        : `${packageId}::prototype::is_trusted_recipient_v8`,
      arguments: [tx.object(identityId), tx.pure.address(normalized), tx.object('0x6')],
    });
    const sim = await client.simulateTransaction({
      transaction: tx,
      include: { commandResults: true },
    });
    const retBytes = sim.commandResults?.[0]?.returnValues?.[0]?.bcs;
    if (retBytes) {
      return Boolean(bcs.bool().parse(retBytes));
    }
  } catch {
    // Fallback to dynamic-field scan (safe on pre-V8 or transient simulation issues)
  }

  try {
    const all = await listTrustedRecipientsOnChain(identityId);
    return all.some((t) => !t.isExpired && t.recipient.toLowerCase() === normalized);
  } catch {
    return false;
  }
}

export function formatExceedsVaultUsdcCapMessage(params: {
  symbol: string;
  decimals: number;
  amountBase: bigint;
  txUsdValue: number;
  usdcCapHuman: number;
  needsOnChainSync?: boolean;
}): string {
  const { symbol, decimals, amountBase, txUsdValue, usdcCapHuman, needsOnChainSync } = params;
  const reqHuman = formatPolicyAmountHuman(amountBase, decimals);
  const usdFmt = txUsdValue.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const capFmt = usdcCapHuman.toLocaleString('en-US', {
    minimumFractionDigits: usdcCapHuman >= 100 ? 0 : 2,
    maximumFractionDigits: 2,
  });
  if (needsOnChainSync) {
    return (
      `EXCEEDS_POLICY_BUDGET: Requested ${reqHuman} ${symbol} (~$${usdFmt} USD) is within your ${capFmt} USDC vault spending cap, ` +
      `but your vault needs a 1-tap Passkey refresh of your ${capFmt} USDC Spending Budget to activate all-token coverage on-chain. ` +
      `Tap Authorize with Passkey right here, or open your Profile to refresh your USDC Spending Budget.`
    );
  }
  return (
    `EXCEEDS_POLICY_BUDGET: Requested ${reqHuman} ${symbol} (~$${usdFmt} USD) exceeds your ${capFmt} USDC vault spending cap. ` +
    `You can raise your Vault USDC Spending Cap right here with Passkey, or open your Profile to raise your USDC Spending Budget with Passkey.`
  );
}

/**
 * Cryptographic per-transaction (non-cumulative) Vault-Wide USDC Spending Cap check.
 *
 * When a vault has an on-chain Passkey-signed `CoinPolicyCap<USDC>`, ANY token held in that
 * vault (BTC, SUI, LOFI, DEEP, WAL, USDC, etc.) is checked against that single USDC cap by its
 * live USD value:
 * - `txUsdValue > usdcCapHuman` -> HARD BLOCK (`EXCEEDS_POLICY_BUDGET`), transaction will not fly.
 * - `txUsdValue <= usdcCapHuman` -> ALLOWED (if `isTrusted` on-chain for self-vault swaps, runs
 *   immediately; if untrusted recipient whose raw on-chain cap is too low, surfaces a 1-tap
 *   Passkey sync prompt).
 * - `txUsdValue === null` (fail-closed) -> returns `'fallback_per_coin'` so unpriced tokens never
 *   bypass guardrails as `$0`.
 */
export function evaluateVaultUsdcPolicyGate(params: {
  symbol: string;
  decimals: number;
  amountBase: bigint;
  txUsdValue: number | null;
  usdcPolicy: { budgetCapHuman: number; isExpired: boolean } | null;
  isTrustedOnChain: boolean;
  isSelfVaultSwap: boolean;
  isGasStationRecipient: boolean;
  isGasStationSuiTopUp: boolean;
  coinPolicy?: { budgetCapRaw: string; amountSpentRaw: string; isExpired: boolean } | null;
  masterPolicy?: { budgetCapMist: string; amountSpentMist: string; isExpired: boolean } | null;
}): { decision: 'allow' | 'fallback_per_coin' | 'deny'; errorMessage?: string } {
  const {
    symbol,
    decimals,
    amountBase,
    txUsdValue,
    usdcPolicy,
    isTrustedOnChain,
    isSelfVaultSwap,
    isGasStationRecipient,
    isGasStationSuiTopUp,
    coinPolicy,
    masterPolicy,
  } = params;

  // Tiny internal gas-station SUI reimbursement (<= 0.1 SUI) and explicitly trusted personal
  // recipients (non-self, non-gas-station) remain cap-exempt as designed.
  if (isGasStationSuiTopUp && amountBase <= 100_000_000n) {
    return { decision: 'allow' };
  }
  if (isTrustedOnChain && !isSelfVaultSwap && !isGasStationRecipient) {
    return { decision: 'allow' };
  }

  if (!usdcPolicy || !(usdcPolicy.budgetCapHuman > 0)) {
    return { decision: 'fallback_per_coin' };
  }

  if (usdcPolicy.isExpired) {
    return {
      decision: 'deny',
      errorMessage:
        'POLICY_EXPIRED: Your Vault USDC spending cap has expired. You can renew your Vault USDC Spending Cap right here with Passkey, or open your Profile to renew your USDC Spending Budget with Passkey.',
    };
  }

  // Fail-closed: if live USD valuation is unavailable for an obscure/unlisted coin, fall back to per-coin cap.
  if (txUsdValue === null || !Number.isFinite(txUsdValue) || txUsdValue < 0) {
    return { decision: 'fallback_per_coin' };
  }

  // Strict per-transaction (non-cumulative) USD-value assertion against the on-chain Passkey-signed USDC cap.
  if (txUsdValue > usdcPolicy.budgetCapHuman + 1e-6) {
    return {
      decision: 'deny',
      errorMessage: formatExceedsVaultUsdcCapMessage({
        symbol,
        decimals,
        amountBase,
        txUsdValue,
        usdcCapHuman: usdcPolicy.budgetCapHuman,
      }),
    };
  }

  // Value is within the Vault USDC Cap!
  // If on-chain recipient is trusted (e.g. self-vault swap after 1-tap Vault USDC Cap setup),
  // Move skips raw-unit comparison while still enforcing Groth16 ZK proof + nonce + !paused + !expired.
  if (isTrustedOnChain) {
    return { decision: 'allow' };
  }

  // Non-trusted recipient: verify existing v1 on-chain Move raw-unit cap won't abort unexpectedly.
  if (coinPolicy && !coinPolicy.isExpired) {
    const capRaw = BigInt(coinPolicy.budgetCapRaw || '0');
    const spentRaw = BigInt(coinPolicy.amountSpentRaw || '0');
    if (spentRaw + amountBase <= capRaw) {
      return { decision: 'allow' };
    }
    return {
      decision: 'deny',
      errorMessage: formatExceedsVaultUsdcCapMessage({
        symbol,
        decimals,
        amountBase,
        txUsdValue,
        usdcCapHuman: usdcPolicy.budgetCapHuman,
        needsOnChainSync: true,
      }),
    };
  }
  if (masterPolicy && !masterPolicy.isExpired) {
    const capMist = BigInt(masterPolicy.budgetCapMist || '0');
    const spentMist = BigInt(masterPolicy.amountSpentMist || '0');
    if (spentMist + amountBase <= capMist) {
      return { decision: 'allow' };
    }
  }

  return {
    decision: 'deny',
    errorMessage: formatExceedsVaultUsdcCapMessage({
      symbol,
      decimals,
      amountBase,
      txUsdValue,
      usdcCapHuman: usdcPolicy.budgetCapHuman,
      needsOnChainSync: true,
    }),
  };
}

export function formatExceedsPolicyBudgetMessage(params: {
  symbol: string;
  decimals: number;
  amountBase: bigint;
  budgetCapRaw: bigint;
  amountSpentRaw: bigint;
  hasDedicatedPolicy: boolean;
  txUsdValue?: number | null;
}): string {
  const { symbol, decimals, amountBase, budgetCapRaw, amountSpentRaw, hasDedicatedPolicy, txUsdValue } = params;
  const remainingRaw = budgetCapRaw > amountSpentRaw ? budgetCapRaw - amountSpentRaw : 0n;
  const reqHuman = formatPolicyAmountHuman(amountBase, decimals);

  if (hasDedicatedPolicy || symbol === 'SUI') {
    const remHuman = formatPolicyAmountHuman(remainingRaw, decimals);
    const capHuman = formatPolicyAmountHuman(budgetCapRaw, decimals);
    const scope = symbol === 'SUI' && !hasDedicatedPolicy ? 'policy' : `${symbol} policy`;
    const action = symbol === 'SUI' ? 'raise your Spending Budget' : `raise your ${symbol} Spending Budget`;
    return (
      `EXCEEDS_POLICY_BUDGET: Requested ${reqHuman} ${symbol} exceeds remaining ${scope} budget cap ` +
      `(${remHuman} ${symbol} remaining of ${capHuman} ${symbol} cap). ` +
      `You can adjust your ${symbol} Spending Budget right here with Passkey, or open your Profile to ${action} with Passkey.`
    );
  }

  const capHuman = formatPolicyAmountHuman(budgetCapRaw, 9);
  if (typeof txUsdValue === 'number' && Number.isFinite(txUsdValue) && txUsdValue > 0) {
    const usdFmt = txUsdValue.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    return (
      `EXCEEDS_POLICY_BUDGET: Requested ${reqHuman} ${symbol} (~$${usdFmt} USD) needs a one-time on-chain Vault USDC Spending Cap activation ` +
      `(your vault is still on the initial ${capHuman} SUI raw-unit onboarding limit, so Sui Move blocks ${symbol} until a Vault USDC Cap is signed once). ` +
      `Tap Authorize with Passkey to activate your 50 USDC all-token cap on-chain — any token transaction under that USDC value will then go through automatically.`
    );
  }

  const remHuman = formatPolicyAmountHuman(remainingRaw, 9);
  return (
    `EXCEEDS_POLICY_BUDGET: Requested ${reqHuman} ${symbol} (${amountBase.toString()} raw units) ` +
    `exceeds the default fallback budget cap (${remHuman} of ${capHuman} MIST units). ` +
    `You can set a dedicated ${symbol} Spending Budget right here with Passkey, or open your Profile, select ${symbol}, and set a dedicated ${symbol} Spending Budget with Passkey.`
  );
}

export interface IncomingOwnerBalanceSummary {
  coinType: string;
  canonicalKey: string;
  totalBalance: bigint;
  coinBalance: bigint;
  addressBalance: bigint;
}

export interface IncomingAssetSources {
  coinObjects: Array<{ objectId: string; version: string; digest: string; balance: string }>;
  coinObjectsMist: bigint;
  addressBalanceMist: bigint;
  totalIncomingMist: bigint;
}

/**
 * Normalizes a Move coin type for map lookups (`0x0000...0002::sui::SUI` -> `0x2::sui::sui`).
 */
export function canonicalCoinTypeKey(coinType?: string | null): string {
  const clean = (coinType || '').trim();
  const parts = clean.split('::');
  if (parts.length !== 3) return clean.toLowerCase();
  const rawPkg = parts[0].toLowerCase().replace(/^0x0*/, '');
  const normPkg = `0x${rawPkg || '0'}`;
  return `${normPkg}::${parts[1].toLowerCase()}::${parts[2].toLowerCase()}`;
}

/**
 * Lists all incoming coin balances owned directly by an address / `IIdentityV2` object ID,
 * normalizing across Sui gRPC (`balance`, `coinBalance`, `addressBalance`) shapes.
 */
export async function listAllOwnerIncomingBalances(
  ownerId: string
): Promise<IncomingOwnerBalanceSummary[]> {
  if (!ownerId) return [];
  const out: IncomingOwnerBalanceSummary[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const res = await (client as any)
      .listBalances?.({ owner: ownerId, cursor })
      .catch(() => null);
    for (const b of res?.balances || []) {
      const coinType = String(b?.coinType || '').trim();
      if (!coinType) continue;
      const totalBalance = BigInt(b?.balance ?? b?.totalBalance ?? b?.coinBalance ?? '0');
      const coinBalance = BigInt(b?.coinBalance ?? '0');
      const addressBalance =
        b?.addressBalance !== undefined && b?.addressBalance !== null
          ? BigInt(b.addressBalance)
          : totalBalance > coinBalance
            ? totalBalance - coinBalance
            : 0n;
      out.push({
        coinType,
        canonicalKey: canonicalCoinTypeKey(coinType),
        totalBalance,
        coinBalance,
        addressBalance,
      });
    }
    if (!res?.hasNextPage || !res?.cursor) break;
    cursor = res.cursor;
  }
  return out;
}

/**
 * Collects both legacy `Receiving<Coin<T>>` objects (`listCoins`) and Sui Address Balances
 * (`FundsAccumulator` / `send_funds` -> `addressBalance`) for a single coin type on `identityId`.
 */
export async function collectIncomingAssetSources(
  identityId: string,
  coinType: string,
  preFetchedBalances?: Map<string, IncomingOwnerBalanceSummary>
): Promise<IncomingAssetSources> {
  const coinObjects: Array<{ objectId: string; version: string; digest: string; balance: string }> = [];
  let coinObjectsMist = 0n;

  let balMap = preFetchedBalances;
  if (!balMap) {
    const allBals = await listAllOwnerIncomingBalances(identityId);
    balMap = new Map(allBals.map((b) => [b.canonicalKey, b]));
  }
  const balEntry = balMap.get(canonicalCoinTypeKey(coinType));
  const addressBalanceMist = balEntry && balEntry.addressBalance > 0n ? balEntry.addressBalance : 0n;

  // Skip `listCoins` RPC pagination when pre-fetched `listBalances` already confirms 0 Coin<T> balance
  const skipListCoins = Boolean(
    preFetchedBalances &&
      (balEntry ? balEntry.coinBalance === 0n : preFetchedBalances.size > 0)
  );

  if (!skipListCoins) {
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const res = await client
        .listCoins({ owner: identityId, coinType, cursor })
        .catch(() => ({ objects: [] as any[], hasNextPage: false, cursor: undefined }));
      for (const c of res.objects || []) {
        const bal = BigInt(c.balance || '0');
        if (bal > 0n && c.objectId && c.version && c.digest) {
          coinObjectsMist += bal;
          coinObjects.push({
            objectId: String(c.objectId),
            version: String(c.version),
            digest: String(c.digest),
            balance: bal.toString(),
          });
        }
      }
      if (!res.hasNextPage || !res.cursor) break;
      cursor = res.cursor;
    }
  }

  return {
    coinObjects,
    coinObjectsMist,
    addressBalanceMist,
    totalIncomingMist: coinObjectsMist + addressBalanceMist,
  };
}

/**
 * Appends `receive_coin_v2` (for Transfer-to-Object coins) and `receive_funds_v2` (for
 * `send_funds` Address Balances) into a PTB to stage incoming funds into `IIdentityV2.staged_balances`.
 */
export function appendStageAssetCalls(
  tx: Transaction,
  params: {
    identityId: string;
    coinType: string;
    bagKey?: string;
    coinObjects: Array<{ objectId: string; version: string; digest: string }>;
    addressBalanceMist: bigint;
    packageId?: string;
  }
): number {
  const pkg = params.packageId || IWALLET_PACKAGE_ID;
  const key = params.bagKey || params.coinType;
  const cleanAbi = isCleanVaultAbi();
  let calls = 0;

  for (const c of params.coinObjects) {
    tx.moveCall(
      cleanAbi
        ? {
            target: `${pkg}::vault::receive_coin`,
            typeArguments: [params.coinType],
            arguments: [
              tx.object(params.identityId),
              tx.receivingRef({
                objectId: c.objectId,
                version: c.version,
                digest: c.digest,
              }),
            ],
          }
        : {
            target: `${pkg}::prototype::receive_coin_v2`,
            typeArguments: [params.coinType],
            arguments: [
              tx.object(params.identityId),
              tx.pure.string(key),
              tx.receivingRef({
                objectId: c.objectId,
                version: c.version,
                digest: c.digest,
              }),
            ],
          }
    );
    calls += 1;
  }

  if (params.addressBalanceMist > 0n) {
    tx.moveCall(
      cleanAbi
        ? {
            target: `${pkg}::vault::receive_funds`,
            typeArguments: [params.coinType],
            arguments: [tx.object(params.identityId), tx.pure.u64(params.addressBalanceMist)],
          }
        : {
            target: `${pkg}::prototype::receive_funds_v2`,
            typeArguments: [params.coinType],
            arguments: [
              tx.object(params.identityId),
              tx.pure.string(key),
              tx.pure.u64(params.addressBalanceMist),
            ],
          }
    );
    calls += 1;
  }

  return calls;
}

/**
 * Inspects the iWallet IIdentityV2 shared vault on Sui Testnet:
 * - Returns identity_id, identity_hash, owner, active_policy (budget cap, spent, allowlist, expiry)
 * - Returns both Staged Balances (in the IIdentityV2 bag) AND Incoming Transfer-to-Object Coins (`Receiving<Coin<T>>`)
 *   for SUI, USDC, and all launched tokens!
 */
export async function getIWalletVaultPortfolio(requestedAgentNameOrAddress?: string) {
  const caller = requireUser();
  // Only ever serve the caller's own vault: ignore any other agent name / address / identity id.
  let agentNameOrAddress: string | undefined =
    caller.agentId || caller.address || caller.gmail || '';
  const requested = (requestedAgentNameOrAddress || '').trim();
  if (
    requested &&
    requested.toLowerCase() !== (caller.address || '').toLowerCase() &&
    requested.toLowerCase() !== (caller.agentId || '').toLowerCase()
  ) {
    const own = await findIWalletAgentStrict(requested, undefined, {
      requireSpendCredentials: false,
    });
    if (own) agentNameOrAddress = requested;
  }
  const connectedUser = caller.address || caller.agentId || '';

  // Check on-chain first using the package version and object type (`::prototype::IIdentityV2`)
  const onChainIWallet = await fetchOnChainIWalletForAddress(
    agentNameOrAddress || connectedUser || caller.gmail,
    undefined,
    { requireSpendCredentials: false }
  );
  const strictAgent = onChainIWallet?.storedAgent || null;

  // If the authenticated user does NOT have their own unique iWallet on-chain yet,
  // DO NOT fall back to goldman_bot or another user's iWallet!
  if (!onChainIWallet) {
    const suggestedName = connectedUser.startsWith('0x')
      ? deriveDefaultBotNameForUser(connectedUser)
      : 'iwallet_agent';

    return {
      hasIWallet: false,
      agentName: null as string | null,
      suggestedAgentName: suggestedName,
      suinsName: null as string | null,
      suinsSubname: null as string | null,
      suinsUrl: '',
      iwalletAddress: '' as string,
      agentAddress: '' as string,
      userOwnerAddress: connectedUser,
      identityId: '' as string,
      identityHashHex: '' as string,
      packageId: IWALLET_PACKAGE_ID,
      owner: connectedUser,
      relayerAddress: agentAddress,
      suiscanVaultUrl: '',
      suiscanAccountUrl: '',
      activePolicy: null,
      message: `Your account does not have an Agent iWallet (IIdentityV2) yet. Complete Passkey onboarding to create your non-custodial iWallet.`,
      sui: {
        symbol: 'SUI',
        coinType: SUI_COIN_TYPE,
        balanceMist: '0',
        stagedMist: '0',
        receivingMist: '0',
        totalAvailableSui: 0,
        balanceSui: 0,
        formattedBalance: '0.00 SUI',
        coinObjectIds: [] as string[],
      },
      usdc: {
        symbol: 'USDC',
        name: USDC_DISPLAY_NAME,
        coinType: ACTIVE_USDC_TYPE,
        decimals: 6,
        balanceRaw: '0',
        stagedRaw: '0',
        receivingRaw: '0',
        balanceHuman: 0,
        stagedHuman: 0,
        receivingHuman: 0,
        balanceFormatted: '0.00 USDC',
        formattedBalance: '0.00 USDC',
        coinObjectIds: [] as string[],
      },
      tokens: [] as Array<{
        symbol: string;
        name: string;
        coinType: string;
        decimals: number;
        balanceRaw: string;
        stagedRaw: string;
        receivingRaw: string;
        balanceHuman: number;
        balanceFormatted: string;
        formattedBalance: string;
        coinObjectIds: string[];
      }>,
      userAgents: [] as Array<{
        name: string;
        ownerAddress: string | null;
        identityId: string | null;
        identityHashHex: string;
        budgetCap: string;
        allowRecipients: string[];
      }>,
      allAgents: [] as Array<{
        name: string;
        ownerAddress: string | null;
        identityId: string | null;
        identityHashHex: string;
        budgetCap: string;
        allowRecipients: string[];
      }>,
    };
  }

  const agent =
    strictAgent ||
    (onChainIWallet
      ? {
          name: onChainIWallet.name,
          owner_address: onChainIWallet.userOwnerAddress,
          identity_id: onChainIWallet.identityId,
          identity_hash: '',
          identity_hash_hex: onChainIWallet.identityHashHex,
          identity_hash_le: '',
          kdf_salt: '',
          encrypted_zk_secret: { ciphertext: '', iv: '', tag: '' },
          encrypted_salt: { ciphertext: '', iv: '', tag: '' },
          package_id: IWALLET_PACKAGE_ID,
        }
      : (await resolveIWalletAgent(agentNameOrAddress)));
  const vaultObjectId = onChainIWallet?.identityId || agent.identity_id || '';
  const identityId = vaultObjectId || agentAddress;
  const packageId = IWALLET_PACKAGE_ID;
  const effectiveConnectedUser = connectedUser || agent.owner_address || agentAddress;

  let onChainOwner = onChainIWallet?.owner || agentAddress;
  let activePolicy = onChainIWallet?.activePolicy || null;
  let stagedBagId = onChainIWallet?.stagedBagId || '';
  let stagedBagSize = onChainIWallet ? onChainIWallet.stagedBagSize : -1;

  if (!onChainIWallet && vaultObjectId) {
    const objRes = await client
      .getObject({ objectId: vaultObjectId, include: { json: true } })
      .catch(() => null);
    if (objRes?.object?.json) {
      const jsonObj = (objRes.object.json as Record<string, any>) || {};
      if (jsonObj.owner) onChainOwner = String(jsonObj.owner);
      const rawBagId =
        jsonObj.staged_balances?.id?.id ||
        jsonObj.staged_balances?.fields?.id?.id ||
        jsonObj.staged_balances?.id;
      if (typeof rawBagId === 'string' && rawBagId.startsWith('0x')) {
        stagedBagId = rawBagId;
      }
      const rawBagSize =
        jsonObj.staged_balances?.size ??
        jsonObj.staged_balances?.fields?.size ??
        0;
      stagedBagSize = Number(rawBagSize || 0);
      const p = jsonObj.active_policy?.fields || jsonObj.active_policy;
      if (p && p.budget_cap !== undefined) {
        const cap = BigInt(p.budget_cap || 0);
        const spent = BigInt(p.amount_spent || 0);
        const expMs = Number(p.expiration_ms || 0);
        activePolicy = {
          budgetCapMist: cap.toString(),
          budgetCapSui: Number(cap) / 1e9,
          amountSpentMist: spent.toString(),
          amountSpentSui: Number(spent) / 1e9,
          remainingMist: (cap > spent ? cap - spent : 0n).toString(),
          allowRecipients: Array.isArray(p.allow_recipients) ? p.allow_recipients : [],
          expirationMs: expMs,
          isExpired: expMs > 0 && Date.now() > expMs,
        };
      }
    } else {
      stagedBagSize = 0;
    }
  }

  const [bagEntries, incomingBalances] = await Promise.all([
    vaultObjectId && stagedBagId && stagedBagSize !== 0
      ? listStagedBalanceBagEntries(stagedBagId)
      : Promise.resolve([]),
    vaultObjectId ? listAllOwnerIncomingBalances(vaultObjectId) : Promise.resolve([]),
  ]);
  const incomingBalMap = new Map(incomingBalances.map((b) => [b.canonicalKey, b]));

  const resolvedBagSnapshot =
    stagedBagSize > 0 && bagEntries.length === 0 ? undefined : bagEntries;

  // Read all staged Bag balances in ONE batched simulateTransaction RPC when bag entries are known
  const batchedBagBalances =
    vaultObjectId && stagedBagSize !== 0 && bagEntries.length > 0
      ? await readBatchedStagedBalancesMist(vaultObjectId, bagEntries, packageId)
      : null;

  const batchedReadFn = batchedBagBalances
    ? async (_id: string, _ct: string, _pkg: string, key?: string): Promise<bigint> => {
        if (key && batchedBagBalances.has(key)) {
          return batchedBagBalances.get(key)!;
        }
        return readStagedBalanceMist(_id, _ct, _pkg, key);
      }
    : readStagedBalanceMist;

  // Helper to check total balance (staged in IIdentityV2 bag + incoming Coin<T> objects + Address Balances) in parallel
  async function getAssetHolding(coinType: string, symbol: string, name: string, decimals: number) {
    let stagedRaw = 0n;
    let receivingRaw = 0n;
    const receivingObjectIds: string[] = [];

    if (vaultObjectId) {
      const [stagedRes, incomingSrc] = await Promise.all([
        stagedBagSize === 0
          ? Promise.resolve({ totalStagedMist: 0n, primaryBagKey: coinType, perKeyBalances: [] })
          : readCanonicalStagedBalanceMist(
              vaultObjectId,
              coinType,
              packageId,
              resolvedBagSnapshot,
              batchedReadFn
            ),
        collectIncomingAssetSources(vaultObjectId, coinType, incomingBalMap),
      ]);
      stagedRaw = stagedRes.totalStagedMist;
      receivingRaw = incomingSrc.totalIncomingMist;
      for (const c of incomingSrc.coinObjects) {
        receivingObjectIds.push(c.objectId);
      }
    }

    const totalRaw = stagedRaw + receivingRaw;
    const divisor = Math.pow(10, decimals);
    const totalHuman = Number(totalRaw) / divisor;
    const stagedHuman = Number(stagedRaw) / divisor;
    const receivingHuman = Number(receivingRaw) / divisor;
    const formatted = `${totalHuman.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 6,
    })} ${symbol}`;

    return {
      symbol,
      name,
      coinType,
      decimals,
      balanceRaw: totalRaw.toString(),
      stagedRaw: stagedRaw.toString(),
      receivingRaw: receivingRaw.toString(),
      balanceHuman: totalHuman,
      stagedHuman,
      receivingHuman,
      balanceFormatted: formatted,
      formattedBalance: formatted,
      coinObjectIds: receivingObjectIds,
    };
  }

  // Dynamically collect all unique non-standard token types held inside IIdentityV2
  const seenTypes = new Set<string>([
    canonicalCoinTypeKey(SUI_COIN_TYPE),
    canonicalCoinTypeKey(USDC_TESTNET_TYPE),
    canonicalCoinTypeKey(USDC_MAINNET_TYPE),
  ]);
  const rawCandidateTypes: string[] = [];
  const registerRawCandidateType = (rawType?: string) => {
    if (!rawType || !rawType.includes('::')) return;
    const clean = rawType.startsWith('0x') ? rawType.trim() : `0x${rawType.trim()}`;
    const canon = canonicalCoinTypeKey(clean);
    if (!canon || seenTypes.has(canon)) return;
    seenTypes.add(canon);
    rawCandidateTypes.push(clean);
  };

  if (vaultObjectId) {
    for (const entry of bagEntries) {
      registerRawCandidateType(entry.coinType);
    }
    for (const b of incomingBalances) {
      if (b.coinType) registerRawCandidateType(b.coinType);
    }
  }

  // Run SUI, USDC, and custom token metadata resolution in parallel
  const [suiHolding, usdcHolding, candidateTokens] = await Promise.all([
    getAssetHolding(SUI_COIN_TYPE, 'SUI', 'Sui Network', 9),
    getAssetHolding(ACTIVE_USDC_TYPE, 'USDC', USDC_DISPLAY_NAME, 6),
    Promise.all(
      rawCandidateTypes.map(async (clean) => {
        const meta = await resolveIWalletCoinType(clean);
        return {
          coinType: meta.coinType,
          symbol: meta.symbol,
          name: meta.name,
          decimals: meta.decimals,
        };
      })
    ),
  ]);

  const tokenHoldings: Array<{
    symbol: string;
    name: string;
    coinType: string;
    decimals: number;
    balanceRaw: string;
    stagedRaw: string;
    receivingRaw: string;
    balanceHuman: number;
    balanceFormatted: string;
    formattedBalance: string;
    coinObjectIds: string[];
  }> = [];

  if (BigInt(usdcHolding.balanceRaw) > 0n) {
    tokenHoldings.push({
      symbol: 'USDC',
      name: 'USD Coin (iWallet Vault)',
      coinType: ACTIVE_USDC_TYPE,
      decimals: usdcHolding.decimals,
      balanceRaw: usdcHolding.balanceRaw,
      stagedRaw: usdcHolding.stagedRaw,
      receivingRaw: usdcHolding.receivingRaw,
      balanceHuman: usdcHolding.balanceHuman,
      balanceFormatted: usdcHolding.balanceFormatted,
      formattedBalance: usdcHolding.formattedBalance,
      coinObjectIds: usdcHolding.coinObjectIds,
    });
  }

  // Strictly query ONLY the user's IIdentityV2 shared object (staged_balances Bag + incoming Receiving<Coin<T>>)
  const customTokenResults = await Promise.all(
    candidateTokens.map(async (tok) => {
      const h = await getAssetHolding(tok.coinType, tok.symbol, tok.name, tok.decimals);
      const totalRaw = BigInt(h.balanceRaw);
      if (totalRaw <= 0n) return null;
      return {
        symbol: tok.symbol,
        name: tok.name,
        coinType: tok.coinType,
        decimals: tok.decimals,
        balanceRaw: h.balanceRaw,
        stagedRaw: h.stagedRaw,
        receivingRaw: h.receivingRaw,
        balanceHuman: h.balanceHuman,
        balanceFormatted: h.balanceFormatted,
        formattedBalance: h.formattedBalance,
        coinObjectIds: h.coinObjectIds,
      };
    })
  );

  for (const item of customTokenResults) {
    if (item) tokenHoldings.push(item);
  }

  // Automatically stage any incoming Receiving<Coin<T>> or Address Balances in the background
  // whenever a vault portfolio read spots un-staged deposits (0 gas when empty).
  if (
    vaultObjectId &&
    (BigInt(suiHolding.receivingRaw || '0') > 0n ||
      BigInt(usdcHolding.receivingRaw || '0') > 0n ||
      tokenHoldings.some((t) => BigInt(t.receivingRaw || '0') > 0n))
  ) {
    triggerAutoStageVaultIncoming(vaultObjectId, 'portfolio_read', {
      agentName: agent.name,
    });
  }

  const agentRecord = agent as StoredIWalletAgent;

  // Run trailing metadata DB lookups in parallel instead of sequentially
  const [userOwnedAgents, dbAgentRow, userRec, storedSuinsNftId] = await Promise.all([
    effectiveConnectedUser.startsWith('0x')
      ? getOwnedIWalletAgentsForUser(effectiveConnectedUser, undefined, {
          requireSpendCredentials: false,
        })
      : caller.gmail
        ? getOwnedIWalletAgentsForUser(caller.gmail, undefined, {
            requireSpendCredentials: false,
          })
        : Promise.resolve([]),
    getIWalletAgentByNameOrId(identityId).then((row) => row || getIWalletAgentByNameOrId(agent.name)),
    (caller.gmail ? getUserRecordByAddressOrEmail(caller.gmail) : Promise.resolve(null)).then(
      (rec) => rec || (onChainOwner ? getUserRecordByAddressOrEmail(onChainOwner) : null)
    ),
    agentRecord.suins_nft_id
      ? Promise.resolve(agentRecord.suins_nft_id)
      : getProtocolObjectId(`iwallet_suins_nft_${agent.name}`, '').then((v) => v || null),
  ]);

  // Total available SUI inside the user's iWallet Vault (staged + receiving)
  const totalAvailableSuiMist = BigInt(suiHolding.balanceRaw);
  const totalAvailableSui = Number(totalAvailableSuiMist) / 1e9;

  const rawAgentSuins =
    agentRecord.suins_name ||
    dbAgentRow?.suins_name ||
    userRec?.iwallet_suins_name ||
    null;
  const suinsName =
    rawAgentSuins && rawAgentSuins.toLowerCase().endsWith(`.${PLATFORM_SUINS_PARENT_DOMAIN}`)
      ? rawAgentSuins.toLowerCase()
      : null;
  const suinsSubname = suinsName;
  const authorizedGmail =
    agentRecord.authorized_gmail ||
    dbAgentRow?.authorized_gmail ||
    userRec?.gmail_email ||
    currentUser()?.gmail ||
    null;
  const boundOwner =
    (onChainOwner && onChainOwner.toLowerCase() !== agentAddress.toLowerCase()
      ? onChainOwner
      : null) ||
    agent.owner_address ||
    dbAgentRow?.user_address ||
    userRec?.user_address ||
    effectiveConnectedUser ||
    onChainOwner;

  const custodyMode = getAgentCustodyMode(agentRecord);

  return {
    hasIWallet: true,
    agentName: agent.name,
    suggestedAgentName: agent.name,
    custodyMode,
    requiresClientZkProof: custodyMode === 'user-machine',
    suinsName,
    suinsSubname,
    suinsNftId: storedSuinsNftId,
    suinsExplorerUrl: storedSuinsNftId
      ? `${SUI_EXPLORER_BASE_URL}/object/${storedSuinsNftId}`
      : suinsName
      ? `${SUI_SUINS_EXPLORER_URL}/domain/${suinsName.replace(/\.sui$/i, '')}`
      : '',
    suinsUrl: suinsName ? `${SUI_SUINS_EXPLORER_URL}/domain/${suinsName.replace(/\.sui$/i, '')}` : '',
    authorizedGmail,
    fundingRuleNote: `Agent iWallet (${suinsName || agent.name}: ${identityId}) accepts incoming SUI, USDC, and token transfers directly to ${suinsName || identityId} from your Slush wallet or any Sui wallet.`,
    iwalletAddress: identityId,
    agentAddress: identityId,
    userOwnerAddress: boundOwner,
    passkeyOwnerAddress: boundOwner,
    identityId,
    identityHashHex: agent.identity_hash_hex,
    packageId,
    owner: onChainOwner,
    relayerAddress: agentAddress,
    suiscanVaultUrl: `${SUI_EXPLORER_BASE_URL}/object/${identityId}`,
    suiscanAccountUrl: `${SUI_EXPLORER_BASE_URL}/account/${identityId}`,
    activePolicy,
    sui: {
      symbol: 'SUI',
      coinType: SUI_COIN_TYPE,
      balanceMist: suiHolding.balanceRaw,
      stagedMist: suiHolding.stagedRaw,
      receivingMist: suiHolding.receivingRaw,
      totalAvailableSui,
      balanceSui: suiHolding.balanceHuman,
      formattedBalance: suiHolding.balanceFormatted,
      coinObjectIds: suiHolding.coinObjectIds,
    },
    usdc: usdcHolding,
    tokens: tokenHoldings,
    userAgents: userOwnedAgents.map((a) => ({
      name: a.name,
      ownerAddress: a.owner_address || null,
      authorizedGmail: a.authorized_gmail || authorizedGmail,
      identityId: a.identity_id || null,
      identityHashHex: a.identity_hash_hex,
      suinsName: a.suins_name || null,
      suinsSubname: a.suins_subname || null,
      budgetCap: a.policy?.budget_cap || '0',
      allowRecipients: a.policy?.allow_recipients || [],
    })),
    allAgents: userOwnedAgents.map((a) => ({
      name: a.name,
      ownerAddress: a.owner_address || null,
      authorizedGmail: a.authorized_gmail || authorizedGmail,
      identityId: a.identity_id || null,
      identityHashHex: a.identity_hash_hex,
      suinsName: a.suins_name || null,
      suinsSubname: a.suins_subname || null,
      budgetCap: a.policy?.budget_cap || '0',
      allowRecipients: a.policy?.allow_recipients || [],
    })),
  };
}

export interface LiveVaultExactAssetBalance {
  agentName: string;
  identityId: string;
  symbol: string;
  coinType: string;
  decimals: number;
  availableRaw: bigint;
  stagedRaw: bigint;
  receivingRaw: bigint;
  amountHuman: number;
}

/**
 * Reads the exact on-chain raw integer balance (`stagedRaw + receivingRaw`) for a single asset
 * inside the active user's `IIdentityV2` vault using canonical Move coinType matching.
 * Used for `"swap all"` / `"convert max"` so 100% swaps never suffer `.toFixed()` or float64
 * rounding overshoot (`INSUFFICIENT_IWALLET_BALANCE` by 1..N dust units).
 */
export async function resolveLiveVaultExactBalanceForAsset(
  assetOrCoinType: string,
  requestedAgentName?: string
): Promise<LiveVaultExactAssetBalance> {
  const agent = await resolveIWalletAgent(requestedAgentName);
  if (!agent.identity_id) {
    throw new Error(`Agent '${agent.name}' has no active IIdentityV2 vault object.`);
  }
  const portfolio = await getIWalletVaultPortfolio(agent.name);
  const inputRaw = String(assetOrCoinType || 'SUI').trim();
  const inputUpper = inputRaw.replace(/^\$/, '').toUpperCase();
  const inputCanon = inputRaw.includes('::') ? canonicalCoinTypeKey(inputRaw) : '';

  if (inputUpper === 'SUI' || (inputCanon && inputCanon === canonicalCoinTypeKey(SUI_COIN_TYPE))) {
    const stagedRaw = BigInt(portfolio.sui.stagedMist || '0');
    const receivingRaw = BigInt(portfolio.sui.receivingMist || '0');
    const availableRaw = stagedRaw + receivingRaw;
    return {
      agentName: agent.name,
      identityId: agent.identity_id,
      symbol: 'SUI',
      coinType: SUI_COIN_TYPE,
      decimals: 9,
      availableRaw,
      stagedRaw,
      receivingRaw,
      amountHuman: Number(availableRaw) / 1e9,
    };
  }

  if (
    inputUpper === 'USDC' ||
    (inputCanon &&
      (inputCanon === canonicalCoinTypeKey(USDC_TESTNET_TYPE) ||
        inputCanon === canonicalCoinTypeKey(USDC_MAINNET_TYPE)))
  ) {
    const stagedRaw = BigInt(portfolio.usdc.stagedRaw || '0');
    const receivingRaw = BigInt(portfolio.usdc.receivingRaw || '0');
    const availableRaw = stagedRaw + receivingRaw;
    return {
      agentName: agent.name,
      identityId: agent.identity_id,
      symbol: 'USDC',
      coinType: ACTIVE_USDC_TYPE,
      decimals: 6,
      availableRaw,
      stagedRaw,
      receivingRaw,
      amountHuman: Number(availableRaw) / 1e6,
    };
  }

  // Match directly against discovered vault holdings first (exact canonical coinType OR symbol)
  const matchedHolding = portfolio.tokens.find((t) => {
    if (inputCanon && canonicalCoinTypeKey(t.coinType) === inputCanon) return true;
    const sym = String(t.symbol || '').trim().replace(/^\$/, '').toUpperCase();
    return Boolean(sym && sym === inputUpper);
  });
  if (matchedHolding) {
    const stagedRaw = BigInt(matchedHolding.stagedRaw || '0');
    const receivingRaw = BigInt(matchedHolding.receivingRaw || '0');
    const availableRaw = stagedRaw + receivingRaw;
    const decimals = Number.isFinite(matchedHolding.decimals) ? matchedHolding.decimals : 9;
    return {
      agentName: agent.name,
      identityId: agent.identity_id,
      symbol: matchedHolding.symbol || inputUpper,
      coinType: matchedHolding.coinType,
      decimals,
      availableRaw,
      stagedRaw,
      receivingRaw,
      amountHuman: Number(availableRaw) / Math.pow(10, decimals),
    };
  }

  // Fallback: resolve canonical coinType metadata and inspect live Bag + incoming coins directly
  const resolved = await resolveIWalletCoinType(inputRaw);
  const resolvedKey = canonicalCoinTypeKey(resolved.coinType);
  const secondMatch = portfolio.tokens.find(
    (t) => canonicalCoinTypeKey(t.coinType) === resolvedKey
  );
  if (secondMatch) {
    const stagedRaw = BigInt(secondMatch.stagedRaw || '0');
    const receivingRaw = BigInt(secondMatch.receivingRaw || '0');
    const availableRaw = stagedRaw + receivingRaw;
    return {
      agentName: agent.name,
      identityId: agent.identity_id,
      symbol: secondMatch.symbol || resolved.symbol,
      coinType: secondMatch.coinType,
      decimals: resolved.decimals,
      availableRaw,
      stagedRaw,
      receivingRaw,
      amountHuman: Number(availableRaw) / Math.pow(10, resolved.decimals),
    };
  }

  const [stagedRes, incomingSrc] = await Promise.all([
    readCanonicalStagedBalanceMist(agent.identity_id, resolved.coinType, IWALLET_PACKAGE_ID),
    collectIncomingAssetSources(agent.identity_id, resolved.coinType),
  ]);
  const stagedRaw = stagedRes.totalStagedMist;
  const receivingRaw = incomingSrc.totalIncomingMist;
  const availableRaw = stagedRaw + receivingRaw;
  return {
    agentName: agent.name,
    identityId: agent.identity_id,
    symbol: resolved.symbol,
    coinType: resolved.coinType,
    decimals: resolved.decimals,
    availableRaw,
    stagedRaw,
    receivingRaw,
    amountHuman: Number(availableRaw) / Math.pow(10, resolved.decimals),
  };
}

export interface FastLiveVaultBalanceToken {
  symbol: string;
  name: string;
  coinType: string;
  decimals: number;
  balanceRaw: string;
  stagedRaw: string;
  receivingRaw: string;
  balanceHuman: number;
  balanceFormatted: string;
  formattedBalance: string;
}

export interface FastLiveVaultBalanceSnapshot {
  hasIWallet: boolean;
  identityId: string;
  iwalletAddress: string;
  suinsName: string | null;
  message?: string;
  sui: {
    symbol: 'SUI';
    coinType: string;
    balanceMist: string;
    stagedMist: string;
    receivingMist: string;
    totalAvailableSui: number;
    balanceSui: number;
    formattedBalance: string;
  };
  usdc: {
    symbol: 'USDC';
    name: string;
    coinType: string;
    decimals: number;
    balanceRaw: string;
    stagedRaw: string;
    receivingRaw: string;
    balanceHuman: number;
    stagedHuman: number;
    receivingHuman: number;
    balanceFormatted: string;
    formattedBalance: string;
  };
  tokens: FastLiveVaultBalanceToken[];
}

/**
 * Ultra-fast, strictly chain-authoritative live balance reader for direct balance queries.
 * - Zero OpenAI calls, zero unused DB lookups (transfers, owned agents, policy rows).
 * - Uses 1 `getObject` + 1 parallel `(listDynamicFields, listBalances)` + 1 batched
 *   `simulateTransaction` across ALL staged bag entries in parallel with coin metadata lookup.
 */
export async function getLiveVaultBalancesFast(
  explicitCaller?: AuthUser
): Promise<FastLiveVaultBalanceSnapshot> {
  const caller = explicitCaller || requireUser();
  const packageId = IWALLET_PACKAGE_ID;

  let vaultObjectId = '';
  let stagedBagId = '';
  let stagedBagSize = -1;
  let suinsName: string | null = null;

  // Fast direct object read when JWT session already carries the verified 0x IIdentityV2 vault ID
  const directCandidateId = String(caller.agentId || '').trim();
  if (/^0x[0-9a-fA-F]{16,}$/.test(directCandidateId)) {
    const objRes = await client
      .getObject({ objectId: directCandidateId, include: { json: true } })
      .catch(() => null);
    const obj = objRes?.object;
    if (obj && isMatchingIWalletObjectType(obj.type)) {
      const jsonObj = (obj.json as Record<string, any>) || {};
      const onChainOwner = String(jsonObj.owner || '').trim().toLowerCase();
      const callerAddr = String(caller.address || '').trim().toLowerCase();
      const ownerMatches = !callerAddr || !onChainOwner || onChainOwner === callerAddr;
      if (ownerMatches) {
        vaultObjectId = obj.objectId;
        const rawBagId =
          jsonObj.staged_balances?.id?.id ||
          jsonObj.staged_balances?.fields?.id?.id ||
          jsonObj.staged_balances?.id ||
          '';
        stagedBagId = typeof rawBagId === 'string' && rawBagId.startsWith('0x') ? rawBagId : '';
        const rawBagSize =
          jsonObj.staged_balances?.size ??
          jsonObj.staged_balances?.fields?.size ??
          0;
        stagedBagSize = Number(rawBagSize || 0);
      }
    }
  }

  // Fallback to full on-chain vault lookup if session didn't carry a verified 0x vault ID
  if (!vaultObjectId) {
    const onChain = await fetchOnChainIWalletForAddress(
      caller.agentId || caller.address || caller.gmail,
      undefined,
      { requireSpendCredentials: false }
    );
    if (!onChain?.identityId) {
      return {
        hasIWallet: false,
        identityId: '',
        iwalletAddress: '',
        suinsName: null,
        message: "You don't have an active iWallet vault yet. Complete Passkey onboarding to create your non-custodial iWallet.",
        sui: {
          symbol: 'SUI',
          coinType: SUI_COIN_TYPE,
          balanceMist: '0',
          stagedMist: '0',
          receivingMist: '0',
          totalAvailableSui: 0,
          balanceSui: 0,
          formattedBalance: '0.00 SUI',
        },
        usdc: {
          symbol: 'USDC',
          name: USDC_DISPLAY_NAME,
          coinType: ACTIVE_USDC_TYPE,
          decimals: 6,
          balanceRaw: '0',
          stagedRaw: '0',
          receivingRaw: '0',
          balanceHuman: 0,
          stagedHuman: 0,
          receivingHuman: 0,
          balanceFormatted: '0.00 USDC',
          formattedBalance: '0.00 USDC',
        },
        tokens: [],
      };
    }
    vaultObjectId = onChain.identityId;
    stagedBagId = onChain.stagedBagId || '';
    stagedBagSize = onChain.stagedBagSize;
    suinsName = onChain.storedAgent?.suins_name || null;
  }

  // Round-trip 2: list staged Bag keys and all incoming balances (Coins + Address Balances) in parallel
  const [bagEntries, incomingBalances] = await Promise.all([
    stagedBagId && stagedBagSize !== 0
      ? listStagedBalanceBagEntries(stagedBagId)
      : Promise.resolve([]),
    listAllOwnerIncomingBalances(vaultObjectId),
  ]);

  const incomingBalMap = new Map(incomingBalances.map((b) => [b.canonicalKey, b]));

  // Collect all unique non-standard token coinTypes before Round-trip 3
  const suiCanon = canonicalCoinTypeKey(SUI_COIN_TYPE);
  const usdcTestCanon = canonicalCoinTypeKey(USDC_TESTNET_TYPE);
  const usdcMainCanon = canonicalCoinTypeKey(USDC_MAINNET_TYPE);
  const seenTypes = new Set<string>([suiCanon, usdcTestCanon, usdcMainCanon]);
  const rawCandidateTypes: string[] = [];
  const registerType = (rawType?: string) => {
    if (!rawType || !rawType.includes('::')) return;
    const clean = rawType.startsWith('0x') ? rawType.trim() : `0x${rawType.trim()}`;
    const canon = canonicalCoinTypeKey(clean);
    if (!canon || seenTypes.has(canon)) return;
    seenTypes.add(canon);
    rawCandidateTypes.push(clean);
  };
  for (const entry of bagEntries) registerType(entry.coinType);
  for (const inc of incomingBalances) registerType(inc.coinType);

  // If stagedBagSize > 0 but listDynamicFields returned empty, probe SUI + USDC + USDT in the single batched sim
  const entriesToSim =
    bagEntries.length > 0
      ? bagEntries
      : stagedBagSize > 0
        ? [
            { bagKey: SUI_COIN_TYPE, coinType: SUI_COIN_TYPE },
            { bagKey: ACTIVE_USDC_TYPE, coinType: ACTIVE_USDC_TYPE },
            ...(SUI_NETWORK === 'mainnet'
              ? [{ bagKey: USDT_MAINNET_TYPE, coinType: USDT_MAINNET_TYPE }]
              : []),
          ]
        : [];

  // Round-trip 3: ONE batched simulateTransaction for ALL staged balances + parallel coin metadata resolution
  const [batchedStaged, candidateMeta] = await Promise.all([
    entriesToSim.length > 0
      ? readBatchedStagedBalancesMist(vaultObjectId, entriesToSim, packageId)
      : Promise.resolve(new Map<string, bigint>()),
    Promise.all(rawCandidateTypes.map((ct) => resolveIWalletCoinType(ct))),
  ]);

  // Sum staged balances by canonical coinType key
  const stagedByCanon = new Map<string, bigint>();
  for (const entry of entriesToSim) {
    const rawAmt = batchedStaged.get(entry.bagKey) ?? 0n;
    if (rawAmt <= 0n) continue;
    const cleanType = entry.coinType.startsWith('0x') ? entry.coinType : `0x${entry.coinType}`;
    const canon = canonicalCoinTypeKey(cleanType);
    if (!canon) continue;
    stagedByCanon.set(canon, (stagedByCanon.get(canon) ?? 0n) + rawAmt);
  }

  const buildHolding = (coinType: string, symbol: string, name: string, decimals: number) => {
    const canon = canonicalCoinTypeKey(coinType);
    const stagedRaw = stagedByCanon.get(canon) ?? 0n;
    const receivingRaw = incomingBalMap.get(canon)?.totalBalance ?? 0n;
    const totalRaw = stagedRaw + receivingRaw;
    const divisor = Math.pow(10, decimals);
    const totalHuman = Number(totalRaw) / divisor;
    const stagedHuman = Number(stagedRaw) / divisor;
    const receivingHuman = Number(receivingRaw) / divisor;
    const formatted = `${totalHuman.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 6,
    })} ${symbol}`;
    return {
      symbol,
      name,
      coinType,
      decimals,
      totalRaw,
      stagedRaw: stagedRaw.toString(),
      receivingRaw: receivingRaw.toString(),
      balanceRaw: totalRaw.toString(),
      balanceHuman: totalHuman,
      stagedHuman,
      receivingHuman,
      balanceFormatted: formatted,
      formattedBalance: formatted,
    };
  };

  const suiH = buildHolding(SUI_COIN_TYPE, 'SUI', 'Sui Network', 9);
  const usdcH = buildHolding(ACTIVE_USDC_TYPE, 'USDC', USDC_DISPLAY_NAME, 6);

  const tokens: FastLiveVaultBalanceToken[] = [];
  if (usdcH.totalRaw > 0n) {
    tokens.push({
      symbol: 'USDC',
      name: 'USD Coin (iWallet Vault)',
      coinType: ACTIVE_USDC_TYPE,
      decimals: usdcH.decimals,
      balanceRaw: usdcH.balanceRaw,
      stagedRaw: usdcH.stagedRaw,
      receivingRaw: usdcH.receivingRaw,
      balanceHuman: usdcH.balanceHuman,
      balanceFormatted: usdcH.balanceFormatted,
      formattedBalance: usdcH.formattedBalance,
    });
  }

  for (const meta of candidateMeta) {
    const h = buildHolding(meta.coinType, meta.symbol, meta.name, meta.decimals);
    if (h.totalRaw <= 0n) continue;
    tokens.push({
      symbol: meta.symbol,
      name: meta.name,
      coinType: meta.coinType,
      decimals: meta.decimals,
      balanceRaw: h.balanceRaw,
      stagedRaw: h.stagedRaw,
      receivingRaw: h.receivingRaw,
      balanceHuman: h.balanceHuman,
      balanceFormatted: h.balanceFormatted,
      formattedBalance: h.formattedBalance,
    });
  }

  // Automatically stage any incoming Receiving<Coin<T>> or Address Balances spotted during
  // fast live balance reads (chat / voice / studio header) so deposits credit with 0 user effort.
  if (
    vaultObjectId &&
    (BigInt(suiH.receivingRaw || '0') > 0n ||
      BigInt(usdcH.receivingRaw || '0') > 0n ||
      tokens.some((t) => BigInt(t.receivingRaw || '0') > 0n))
  ) {
    triggerAutoStageVaultIncoming(vaultObjectId, 'fast_balance_read');
  }

  return {
    hasIWallet: true,
    identityId: vaultObjectId,
    iwalletAddress: vaultObjectId,
    suinsName,
    sui: {
      symbol: 'SUI',
      coinType: SUI_COIN_TYPE,
      balanceMist: suiH.balanceRaw,
      stagedMist: suiH.stagedRaw,
      receivingMist: suiH.receivingRaw,
      totalAvailableSui: suiH.balanceHuman,
      balanceSui: suiH.balanceHuman,
      formattedBalance: suiH.formattedBalance,
    },
    usdc: {
      symbol: 'USDC',
      name: USDC_DISPLAY_NAME,
      coinType: ACTIVE_USDC_TYPE,
      decimals: usdcH.decimals,
      balanceRaw: usdcH.balanceRaw,
      stagedRaw: usdcH.stagedRaw,
      receivingRaw: usdcH.receivingRaw,
      balanceHuman: usdcH.balanceHuman,
      stagedHuman: usdcH.stagedHuman,
      receivingHuman: usdcH.receivingHuman,
      balanceFormatted: usdcH.balanceFormatted,
      formattedBalance: usdcH.formattedBalance,
    },
    tokens,
  };
}

export const MAX_STAGE_CALLS_PER_PTB = 25;

export interface StageVaultIncomingDeps {
  listIncomingBalancesFn?: (ownerId: string) => Promise<IncomingOwnerBalanceSummary[]>;
  collectSourcesFn?: (
    identityId: string,
    coinType: string,
    preFetchedBalances?: Map<string, IncomingOwnerBalanceSummary>
  ) => Promise<IncomingAssetSources>;
  resolveCoinMetaFn?: (assetOrCoinType?: string) => Promise<{
    symbol: string;
    name: string;
    coinType: string;
    decimals: number;
  }>;
  fetchBagEntriesFn?: (identityId: string) => Promise<Array<{ bagKey: string; coinType: string }>>;
  executeTxFn?: (tx: Transaction) => Promise<{ digest: string }>;
  recordTransferFn?: (params: Parameters<typeof recordAssetTransfer>[0]) => Promise<unknown>;
}

/**
 * Standalone, context-free staging engine that sweeps any un-staged `Receiving<Coin<T>>`
 * objects (`receive_coin_v2`) and Sui `send_funds` Address Balances (`receive_funds_v2`)
 * owned by `identityId` into `IIdentityV2.staged_balances: bag::Bag`.
 *
 * - Spends **zero gas** whenever `listAllOwnerIncomingBalances(identityId)` has no positive balance.
 * - Serializes with any concurrent vault operation on `identityId` via `withVaultMutationLock`.
 * - Reuses existing canonical `bagKey`s in `staged_balances` so coins never split across 0-padded keys.
 * - Batches Move calls into chunks of `<= 25` calls per PTB to stay well inside Sui PTB limits.
 */
export async function stageVaultIncomingAssetsByIdentityId(
  identityId: string,
  options?: {
    agentName?: string | null;
    asset?: string;
    funderAddress?: string | null;
    maxCallsPerTx?: number;
    deps?: StageVaultIncomingDeps;
  }
) {
  const cleanId = (identityId || '').trim();
  if (!cleanId.startsWith('0x')) {
    throw new Error(`Invalid IIdentityV2 object ID: "${identityId}"`);
  }

  return withVaultMutationLock(cleanId, async () => {
    const deps = options?.deps;
    const listIncomingFn = deps?.listIncomingBalancesFn || listAllOwnerIncomingBalances;
    const collectFn = deps?.collectSourcesFn || collectIncomingAssetSources;
    const resolveMetaFn = deps?.resolveCoinMetaFn || resolveIWalletCoinType;
    const recordFn = deps?.recordTransferFn || recordAssetTransferIfMissing;
    const maxCallsPerTx = Math.max(1, options?.maxCallsPerTx ?? MAX_STAGE_CALLS_PER_PTB);
    const packageId = IWALLET_PACKAGE_ID;

    const incomingBalances = await listIncomingFn(cleanId);
    const positiveIncoming = incomingBalances.filter(
      (b) => b.totalBalance > 0n || b.coinBalance > 0n || b.addressBalance > 0n
    );

    // Zero-gas idle fast-exit when no un-staged coins or address balances exist on-chain
    if (positiveIncoming.length === 0 && !options?.asset) {
      return {
        status: 'no_pending_coins' as const,
        action: 'noop' as const,
        agentName: options?.agentName || null,
        identityId: cleanId,
        digest: null as string | null,
        digests: [] as string[],
        explorerUrl: '',
        message:
          'All coins and Address Balances in the IIdentityV2 vault are already staged in staged_balances.',
        stagedCoins: [] as Array<{
          symbol: string;
          coinType: string;
          bagKey: string;
          objectId: string;
          balanceRaw: string;
          amountFormatted: string;
          source: 'coin_object' | 'address_balance';
        }>,
      };
    }

    const incomingBalMap = new Map(incomingBalances.map((b) => [b.canonicalKey, b]));

    let targets: Array<{ symbol: string; name: string; coinType: string; decimals: number }> = [];
    if (options?.asset) {
      targets = [await resolveMetaFn(options.asset)];
    } else {
      const targetMap = new Map<
        string,
        { symbol: string; name: string; coinType: string; decimals: number }
      >();
      for (const b of positiveIncoming) {
        if (!b.coinType) continue;
        const meta = await resolveMetaFn(b.coinType);
        targetMap.set(canonicalCoinTypeKey(meta.coinType), meta);
      }
      targets = Array.from(targetMap.values());
    }

    const bagEntries = deps?.fetchBagEntriesFn
      ? await deps.fetchBagEntriesFn(cleanId)
      : await (async () => {
          const objRes = await client
            .getObject({ objectId: cleanId, include: { json: true } })
            .catch(() => null);
          const jsonObj = (objRes?.object?.json as Record<string, any>) || {};
          const rawBagId =
            jsonObj.staged_balances?.id?.id ||
            jsonObj.staged_balances?.fields?.id?.id ||
            jsonObj.staged_balances?.id ||
            '';
          const bagSize = Number(
            jsonObj.staged_balances?.size ?? jsonObj.staged_balances?.fields?.size ?? 0
          );
          if (typeof rawBagId === 'string' && rawBagId.startsWith('0x') && bagSize > 0) {
            return listStagedBalanceBagEntries(rawBagId);
          }
          return [];
        })();

    type StageOperation = {
      symbol: string;
      coinType: string;
      bagKey: string;
      objectId: string;
      balanceRaw: string;
      amountFormatted: string;
      source: 'coin_object' | 'address_balance';
      appendToTx: (tx: Transaction) => void;
    };

    const operations: StageOperation[] = [];

    for (const t of targets) {
      try {
        const src = await collectFn(cleanId, t.coinType, incomingBalMap);
        if (src.coinObjects.length === 0 && src.addressBalanceMist <= 0n) continue;

        const existingKeys = resolveVaultBagKeysForCoin(bagEntries, t.coinType);
        let chosenBagKey = existingKeys[0] || t.coinType;
        if (existingKeys.length > 1) {
          const canonRes = await readCanonicalStagedBalanceMist(
            cleanId,
            t.coinType,
            packageId,
            bagEntries
          ).catch(() => null);
          if (canonRes?.primaryBagKey) {
            chosenBagKey = canonRes.primaryBagKey;
          }
        }
        const div = Math.pow(10, t.decimals || (t.symbol === 'USDC' ? 6 : 9));
        const fmt = (raw: bigint) =>
          `${(Number(raw) / div).toLocaleString('en-US', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 6,
          })} ${t.symbol}`;

        for (const c of src.coinObjects) {
          operations.push({
            symbol: t.symbol,
            coinType: t.coinType,
            bagKey: chosenBagKey,
            objectId: c.objectId,
            balanceRaw: c.balance,
            amountFormatted: fmt(BigInt(c.balance)),
            source: 'coin_object',
            appendToTx: (tx) => {
              appendStageAssetCalls(tx, {
                identityId: cleanId,
                coinType: t.coinType,
                bagKey: chosenBagKey,
                coinObjects: [c],
                addressBalanceMist: 0n,
                packageId,
              });
            },
          });
        }

        if (src.addressBalanceMist > 0n) {
          operations.push({
            symbol: t.symbol,
            coinType: t.coinType,
            bagKey: chosenBagKey,
            objectId: `address-balance:${cleanId}`,
            balanceRaw: src.addressBalanceMist.toString(),
            amountFormatted: fmt(src.addressBalanceMist),
            source: 'address_balance',
            appendToTx: (tx) => {
              appendStageAssetCalls(tx, {
                identityId: cleanId,
                coinType: t.coinType,
                bagKey: chosenBagKey,
                coinObjects: [],
                addressBalanceMist: src.addressBalanceMist,
                packageId,
              });
            },
          });
        }
      } catch {
        // ignore transient coin inspection failure on single coinType
      }
    }

    if (operations.length === 0) {
      return {
        status: 'no_pending_coins' as const,
        action: 'noop' as const,
        agentName: options?.agentName || null,
        identityId: cleanId,
        digest: null as string | null,
        digests: [] as string[],
        explorerUrl: '',
        message:
          'All coins and Address Balances in the IIdentityV2 vault are already staged in staged_balances.',
        stagedCoins: [] as Array<{
          symbol: string;
          coinType: string;
          bagKey: string;
          objectId: string;
          balanceRaw: string;
          amountFormatted: string;
          source: 'coin_object' | 'address_balance';
        }>,
      };
    }

    const executeBatch =
      deps?.executeTxFn ||
      (async (tx: Transaction) => {
        const res = await sponsorAndSignTransaction(tx, {
          include: { effects: true },
        });
        if (res.$kind === 'FailedTransaction') {
          throw new Error(
            `Staging received coins failed: ${res.FailedTransaction.status.error?.message}`
          );
        }
        await client.waitForTransaction({ result: res });
        return { digest: res.Transaction.digest };
      });

    const digests: string[] = [];
    const stagedCoins: Array<{
      symbol: string;
      coinType: string;
      bagKey: string;
      objectId: string;
      balanceRaw: string;
      amountFormatted: string;
      source: 'coin_object' | 'address_balance';
    }> = [];

    for (let idx = 0; idx < operations.length; idx += maxCallsPerTx) {
      const chunk = operations.slice(idx, idx + maxCallsPerTx);
      const tx = new Transaction();
      for (const op of chunk) {
        op.appendToTx(tx);
      }
      const { digest } = await executeBatch(tx);
      digests.push(digest);

      // Aggregate per coinType inside the batch so `recordAssetTransferIfMissing` records a clean sum per coin
      const perCoinTotals = new Map<
        string,
        { symbol: string; coinType: string; rawSum: bigint; decimals: number }
      >();
      for (const op of chunk) {
        stagedCoins.push({
          symbol: op.symbol,
          coinType: op.coinType,
          bagKey: op.bagKey,
          objectId: op.objectId,
          balanceRaw: op.balanceRaw,
          amountFormatted: op.amountFormatted,
          source: op.source,
        });
        const meta = await resolveMetaFn(op.coinType);
        const key = canonicalCoinTypeKey(op.coinType);
        const prev = perCoinTotals.get(key);
        perCoinTotals.set(key, {
          symbol: op.symbol,
          coinType: op.coinType,
          rawSum: (prev?.rawSum ?? 0n) + BigInt(op.balanceRaw),
          decimals: meta.decimals,
        });
      }

      for (const summary of perCoinTotals.values()) {
        const div = Math.pow(10, summary.decimals || (summary.symbol === 'USDC' ? 6 : 9));
        const formatted = `${(Number(summary.rawSum) / div).toLocaleString('en-US', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 6,
        })} ${summary.symbol}`;
        await recordFn({
          direction: 'RECEIVE',
          assetSymbol: summary.symbol,
          coinType: summary.coinType,
          amountFormatted: formatted,
          amountRaw: summary.rawSum,
          senderAddress: options?.funderAddress || 'external-sui-wallet',
          recipientAddress: cleanId,
          txDigest: digest,
          policyObjectId: cleanId,
        });
        if (!deps?.recordTransferFn) {
          await recordVaultTransaction({
            txDigest: digest,
            identityId: cleanId,
            userAddress: options?.funderAddress?.startsWith('0x') ? options.funderAddress : null,
            protocol: 'iwallet',
            action: 'receive',
            category: 'transfer',
            direction: 'IN',
            assetSymbol: summary.symbol,
            coinType: summary.coinType,
            amountRaw: summary.rawSum,
            amountFormatted: formatted,
            counterpartyAddress: options?.funderAddress || 'external-sui-wallet',
            summary: `Received ${formatted} into iWallet vault`,
            metadata: { agentName: options?.agentName || null, source: 'stageVaultIncomingAssetsByIdentityId' },
          });
        }
      }
    }

    const primaryDigest = digests[digests.length - 1]!;
    const notifyPayload: VaultLocalStagedNotification = {
      identityId: cleanId,
      agentName: options?.agentName || null,
      digests,
      stagedCoins,
    };
    for (const hook of vaultStagingHooks) {
      Promise.resolve(hook(notifyPayload)).catch(() => {});
    }

    return {
      status: 'success' as const,
      action: stagedCoins.some((s) => s.source === 'address_balance')
        ? ('receive_funds_v2' as const)
        : ('receive_coin_v2' as const),
      agentName: options?.agentName || null,
      identityId: cleanId,
      digest: primaryDigest,
      digests,
      explorerUrl: `${SUI_EXPLORER_BASE_URL}/tx/${primaryDigest}`,
      stagedCoins,
    };
  });
}

registerVaultAutoStageFallbackRunner((identityId, opts) =>
  stageVaultIncomingAssetsByIdentityId(identityId, {
    agentName: opts?.agentName ?? null,
  })
);

export interface PublicVaultBalanceSnapshot {
  hasIWallet: boolean;
  identityId: string;
  agentName: string | null;
  suinsName: string | null;
  owner: string | null;
  userOwnerAddress: string | null;
  identityHashHex: string | null;
  objectType: string | null;
  activePolicy: {
    budgetCapMist: string;
    budgetCapSui: number;
    amountSpentMist: string;
    amountSpentSui: number;
    remainingMist: string;
    dailyLimitMist?: string;
    dailyLimitSui?: number;
    spentTodayMist?: string;
    spentTodaySui?: number;
    lastResetTimestampMs?: number;
    paused?: boolean;
    allowRecipients: string[];
    expirationMs: number;
    isExpired: boolean;
  } | null;
  sui: {
    symbol: 'SUI';
    coinType: string;
    balanceMist: string;
    stagedMist: string;
    receivingMist: string;
    totalAvailableSui: number;
    balanceSui: number;
    formattedBalance: string;
    coinObjectIds: string[];
  };
  usdc: {
    symbol: 'USDC';
    name: string;
    coinType: string;
    decimals: number;
    balanceRaw: string;
    stagedRaw: string;
    receivingRaw: string;
    balanceHuman: number;
    stagedHuman: number;
    receivingHuman: number;
    balanceFormatted: string;
    formattedBalance: string;
    coinObjectIds: string[];
  };
  tokens: Array<{
    symbol: string;
    name: string;
    coinType: string;
    decimals: number;
    balanceRaw: string;
    stagedRaw: string;
    receivingRaw: string;
    balanceHuman: number;
    balanceFormatted: string;
    formattedBalance: string;
    coinObjectIds: string[];
  }>;
  updatedAt: string;
}

/**
 * Context-free vault balance snapshot reader (`readPublicVaultBalanceSnapshot(identityId)`)
 * that inspects an on-chain `IIdentityV2` object without requiring `requireUser()`.
 * Used by the background Sui Move event listener and `/ws/vault-events` socket pushes.
 */
export async function readPublicVaultBalanceSnapshot(
  identityId: string
): Promise<PublicVaultBalanceSnapshot | null> {
  const cleanId = (identityId || '').trim();
  if (!cleanId.startsWith('0x')) return null;

  const onChain = await fetchOnChainIWalletForAddress(cleanId).catch(() => null);
  if (!onChain?.identityId) return null;

  const targetId = onChain.identityId;
  const packageId = IWALLET_PACKAGE_ID;
  const stagedBagId = onChain.stagedBagId || '';
  const stagedBagSize = onChain.stagedBagSize;

  const [bagEntries, incomingBalances, dbAgentRow] = await Promise.all([
    stagedBagId && stagedBagSize > 0
      ? listStagedBalanceBagEntries(stagedBagId)
      : Promise.resolve([]),
    listAllOwnerIncomingBalances(targetId),
    getIWalletAgentByNameOrId(targetId).catch(() => undefined),
  ]);
  const incomingBalMap = new Map(incomingBalances.map((b) => [b.canonicalKey, b]));
  const resolvedBagSnapshot =
    stagedBagSize > 0 && bagEntries.length === 0 ? undefined : bagEntries;

  const readHolding = async (coinType: string, symbol: string, name: string, decimals: number) => {
    const [stagedRes, incomingSrc] = await Promise.all([
      stagedBagSize === 0
        ? Promise.resolve({ totalStagedMist: 0n, primaryBagKey: coinType, perKeyBalances: [] })
        : readCanonicalStagedBalanceMist(targetId, coinType, packageId, resolvedBagSnapshot),
      collectIncomingAssetSources(targetId, coinType, incomingBalMap),
    ]);
    const stagedRaw = stagedRes.totalStagedMist;
    const receivingRaw = incomingSrc.totalIncomingMist;
    const totalRaw = stagedRaw + receivingRaw;
    const divisor = Math.pow(10, decimals);
    const totalHuman = Number(totalRaw) / divisor;
    const stagedHuman = Number(stagedRaw) / divisor;
    const receivingHuman = Number(receivingRaw) / divisor;
    const fmt = `${totalHuman.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 6,
    })} ${symbol}`;
    return {
      symbol,
      name,
      coinType,
      decimals,
      balanceRaw: totalRaw.toString(),
      stagedRaw: stagedRaw.toString(),
      receivingRaw: receivingRaw.toString(),
      balanceHuman: totalHuman,
      stagedHuman,
      receivingHuman,
      balanceFormatted: fmt,
      formattedBalance: fmt,
      coinObjectIds: incomingSrc.coinObjects.map((c) => c.objectId),
    };
  };

  const [suiHolding, usdcHolding] = await Promise.all([
    readHolding(SUI_COIN_TYPE, 'SUI', 'Sui Network', 9),
    readHolding(ACTIVE_USDC_TYPE, 'USDC', USDC_DISPLAY_NAME, 6),
  ]);

  const seenTypes = new Set<string>([
    canonicalCoinTypeKey(SUI_COIN_TYPE),
    canonicalCoinTypeKey(USDC_TESTNET_TYPE),
    canonicalCoinTypeKey(USDC_MAINNET_TYPE),
  ]);
  const candidateTokens: Array<{ coinType: string; symbol: string; name: string; decimals: number }> =
    [];
  const addCandidate = async (rawType?: string) => {
    if (!rawType || !rawType.includes('::')) return;
    const clean = rawType.startsWith('0x') ? rawType.trim() : `0x${rawType.trim()}`;
    const canon = canonicalCoinTypeKey(clean);
    if (!canon || seenTypes.has(canon)) return;
    seenTypes.add(canon);
    const meta = await resolveIWalletCoinType(clean);
    candidateTokens.push(meta);
  };

  for (const e of bagEntries) await addCandidate(e.coinType);
  for (const b of incomingBalances) await addCandidate(b.coinType);

  const tokens: PublicVaultBalanceSnapshot['tokens'] = [];
  if (BigInt(usdcHolding.balanceRaw) > 0n) {
    tokens.push({
      symbol: 'USDC',
      name: 'USD Coin (iWallet Vault)',
      coinType: ACTIVE_USDC_TYPE,
      decimals: usdcHolding.decimals,
      balanceRaw: usdcHolding.balanceRaw,
      stagedRaw: usdcHolding.stagedRaw,
      receivingRaw: usdcHolding.receivingRaw,
      balanceHuman: usdcHolding.balanceHuman,
      balanceFormatted: usdcHolding.balanceFormatted,
      formattedBalance: usdcHolding.formattedBalance,
      coinObjectIds: usdcHolding.coinObjectIds,
    });
  }

  const customResults = await Promise.all(
    candidateTokens.map(async (tok) => {
      const h = await readHolding(tok.coinType, tok.symbol, tok.name, tok.decimals);
      if (BigInt(h.balanceRaw) <= 0n) return null;
      return {
        symbol: tok.symbol,
        name: tok.name,
        coinType: tok.coinType,
        decimals: tok.decimals,
        balanceRaw: h.balanceRaw,
        stagedRaw: h.stagedRaw,
        receivingRaw: h.receivingRaw,
        balanceHuman: h.balanceHuman,
        balanceFormatted: h.balanceFormatted,
        formattedBalance: h.formattedBalance,
        coinObjectIds: h.coinObjectIds,
      };
    })
  );
  for (const r of customResults) {
    if (r) tokens.push(r);
  }

  const rawSuins =
    onChain.storedAgent?.suins_name || dbAgentRow?.suins_name || null;
  const suinsName =
    rawSuins && rawSuins.toLowerCase().endsWith(`.${PLATFORM_SUINS_PARENT_DOMAIN}`)
      ? rawSuins.toLowerCase()
      : null;

  return {
    hasIWallet: true,
    identityId: targetId,
    agentName: onChain.name || dbAgentRow?.agent_name || null,
    suinsName,
    owner: onChain.owner || null,
    userOwnerAddress: onChain.userOwnerAddress || dbAgentRow?.user_address || onChain.owner || null,
    identityHashHex: onChain.identityHashHex || dbAgentRow?.identity_hash_hex || null,
    objectType: onChain.objectType || null,
    activePolicy: onChain.activePolicy || null,
    sui: {
      symbol: 'SUI',
      coinType: SUI_COIN_TYPE,
      balanceMist: suiHolding.balanceRaw,
      stagedMist: suiHolding.stagedRaw,
      receivingMist: suiHolding.receivingRaw,
      totalAvailableSui: suiHolding.balanceHuman,
      balanceSui: suiHolding.balanceHuman,
      formattedBalance: suiHolding.balanceFormatted,
      coinObjectIds: suiHolding.coinObjectIds,
    },
    usdc: {
      symbol: 'USDC',
      name: usdcHolding.name,
      coinType: ACTIVE_USDC_TYPE,
      decimals: 6,
      balanceRaw: usdcHolding.balanceRaw,
      stagedRaw: usdcHolding.stagedRaw,
      receivingRaw: usdcHolding.receivingRaw,
      balanceHuman: usdcHolding.balanceHuman,
      stagedHuman: usdcHolding.stagedHuman,
      receivingHuman: usdcHolding.receivingHuman,
      balanceFormatted: usdcHolding.balanceFormatted,
      formattedBalance: usdcHolding.formattedBalance,
      coinObjectIds: usdcHolding.coinObjectIds,
    },
    tokens,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Explicitly claims and stages any incoming Transfer-to-Object `Receiving<Coin<T>>` coins
 * (`prototype::receive_coin_v2<T>`) AND Sui `send_funds` Address Balances (`prototype::receive_funds_v2<T>`)
 * sent to the IIdentityV2 vault into `identity.staged_balances`.
 */
export async function stageIWalletReceivedCoins(params?: {
  agentName?: string;
  asset?: string;
  funderAddress?: string;
}) {
  const agent = await resolveIWalletAgent(params?.agentName);
  if (!agent.identity_id) {
    throw new Error(`Agent '${agent.name}' has no on-chain IIdentityV2 object ID.`);
  }
  const staged = await stageVaultIncomingAssetsByIdentityId(agent.identity_id, {
    agentName: agent.name,
    asset: params?.asset,
    funderAddress: params?.funderAddress || agent.owner_address || 'external-sui-wallet',
  });

  if (staged.status === 'no_pending_coins') {
    return {
      status: 'no_pending_coins',
      agentName: agent.name,
      identityId: agent.identity_id,
      message: staged.message,
      stagedCoins: [],
    };
  }

  return {
    status: 'success',
    action: staged.action,
    agentName: agent.name,
    identityId: agent.identity_id,
    digest: staged.digest!,
    digests: staged.digests,
    explorerUrl: staged.explorerUrl,
    stagedCoins: staged.stagedCoins,
  };
}

/**
 * Adds a recipient address to the IIdentityV2 on-chain policy allowlist (`prototype::update_policy_allow_list_v2`)
 */
export async function allowlistIWalletRecipient(params: {
  recipient: string;
  agentName?: string;
}) {
  const agent = await resolveIWalletAgent(params.agentName);
  if (!agent.identity_id) {
    throw new Error(`Agent '${agent.name}' has no on-chain IIdentityV2 registered.`);
  }
  const recipient = params.recipient.trim();
  const packageId = IWALLET_PACKAGE_ID;

  const tx = new Transaction();
  if (isCleanVaultAbi()) {
    tx.moveCall({
      target: `${packageId}::vault::add_allow_recipient`,
      arguments: [tx.object(agent.identity_id), tx.pure.address(recipient)],
    });
  } else {
    tx.moveCall({
      target: `${packageId}::prototype::update_policy_allow_list_v2`,
      arguments: [tx.pure.address(recipient), tx.object(agent.identity_id)],
    });
  }

  const res = await sponsorAndSignTransaction(tx, {
    include: { effects: true },
  });

  if (res.$kind === 'FailedTransaction') {
    throw new Error(
      `Failed to allowlist recipient on IIdentityV2: ${res.FailedTransaction.status.error?.message}`
    );
  }

  await client.waitForTransaction({ result: res });
  const digest = res.Transaction.digest;

  if (!agent.policy) {
    agent.policy = { budget_cap: '500000000', allow_recipients: [], expiration_ms: Date.now() + 86400000 };
  }
  if (!agent.policy.allow_recipients.includes(recipient)) {
    agent.policy.allow_recipients.push(recipient);
  }
  saveIWalletAgent(agent);

  await recordVaultTransaction({
    txDigest: digest,
    identityId: agent.identity_id,
    userAddress: agent.owner_address || currentUser()?.address || null,
    userGmail: agent.authorized_gmail || currentUser()?.gmail || null,
    protocol: 'policy',
    action: 'allowlist',
    category: 'policy',
    direction: 'SELF',
    counterpartyAddress: recipient,
    summary: `Allowlisted recipient ${recipient.slice(0, 10)}... on iWallet policy`,
    metadata: { agentName: agent.name, recipient },
  });

  return {
    status: 'success',
    action: 'add_allowlisted_address',
    agent: agent.name,
    identityId: agent.identity_id,
    recipient,
    digest,
    explorerUrl: `${SUI_EXPLORER_BASE_URL}/tx/${digest}`,
    allowRecipients: agent.policy.allow_recipients,
  };
}

/**
 * Executes the exact Authenticated Agent Architecture pipeline:
 * 1. `if transaction requires funds` -> Determine required `amountBase`
 * 2. `zk groth` -> Generate BN254 Groth16 ZK-SNARK proof binding `(w, identity_hash, intent_hash(nonce, amount, recipient))`
 * 3. `if valid` -> Verify Groth16 proof off-chain against `verification_key.json` (plus on-chain `groth16::verify_groth16_proof`)
 * 4. `check balance on iwallet` -> Query `IIdentityV2` shared object (`staged_balances` + authorized `Receiving<Coin<T>>`)
 * 5. `if sufficient` -> Assert `availableInVaultRaw >= amountBase`
 * 6. `pull funds for txn from iwallet` -> Append `prototype::withdraw_with_proof_v2<T>` to pull `withdrawnCoin: Coin<T>`
 */
export interface ZkWithdrawalPrefetchContext {
  agent?: StoredIWalletAgent;
  portfolio?: Awaited<ReturnType<typeof getIWalletVaultPortfolio>>;
  /** `null` indicates we already checked the identity object and found an empty/unreadable staged bag. */
  bagEntries?: Array<{ bagKey: string; coinType: string }> | null;
  resolvedAssets: Map<string, Awaited<ReturnType<typeof resolveIWalletCoinType>>>;
  stagedBalances: Map<
    string,
    { primaryBagKey: string | null; perKeyBalances: Array<{ bagKey: string; balanceMist: bigint }> }
  >;
  coinPolicies: Map<string, Awaited<ReturnType<typeof readCoinPolicyOnChain>>>;
  trustedRecipients: Map<string, boolean>;
}

export function createZkWithdrawalPrefetchContext(
  agent?: StoredIWalletAgent
): ZkWithdrawalPrefetchContext {
  return {
    ...(agent ? { agent } : {}),
    resolvedAssets: new Map(),
    stagedBalances: new Map(),
    coinPolicies: new Map(),
    trustedRecipients: new Map(),
  };
}

/**
 * Pre-warms shared on-chain vault state (portfolio, staged bag entries, coin policies,
 * and V8 trusted-recipient allowlist checks) in parallel so N-leg atomic PTB bundles
 * pay ~1 parallel RPC wave instead of N x 10 serial Sui gRPC round-trips.
 */
export async function prewarmZkWithdrawalPrefetchContext(
  prefetch: ZkWithdrawalPrefetchContext,
  params: {
    agentName?: string;
    assets?: string[];
    recipients?: string[];
  }
): Promise<ZkWithdrawalPrefetchContext> {
  const agent = prefetch.agent ?? (await resolveIWalletAgent(params.agentName));
  prefetch.agent = agent;
  const identityId = String(agent.identity_id || '').trim();
  if (!identityId) return prefetch;
  const packageId = IWALLET_PACKAGE_ID;

  const uniqueAssets = Array.from(
    new Set(
      (params.assets || [])
        .map((a) => String(a || '').trim())
        .filter(Boolean)
    )
  );
  const uniqueRecipients = Array.from(
    new Set(
      (params.recipients || [])
        .map((r) => String(r || '').trim())
        .filter((r) => r.startsWith('0x') && r.length >= 10)
        .map((r) => r.toLowerCase())
    )
  );

  const tasks: Promise<unknown>[] = [];

  if (!prefetch.portfolio) {
    tasks.push(
      getIWalletVaultPortfolio(agent.name)
        .then((p) => {
          prefetch.portfolio = p;
        })
        .catch(() => {})
    );
  }

  if (prefetch.bagEntries === undefined) {
    tasks.push(
      (async () => {
        try {
          const objRes = await client
            .getObject({ objectId: identityId, include: { json: true } })
            .catch(() => null);
          const jsonObj = (objRes?.object?.json as Record<string, any>) || {};
          const rawBagId =
            jsonObj.staged_balances?.id?.id ||
            jsonObj.staged_balances?.fields?.id?.id ||
            jsonObj.staged_balances?.id ||
            '';
          const bagSize = Number(
            jsonObj.staged_balances?.size ?? jsonObj.staged_balances?.fields?.size ?? 0
          );
          if (typeof rawBagId === 'string' && rawBagId.startsWith('0x') && bagSize > 0) {
            prefetch.bagEntries = await listStagedBalanceBagEntries(rawBagId);
          } else {
            prefetch.bagEntries = null;
          }
        } catch {
          prefetch.bagEntries = null;
        }
      })()
    );
  }

  for (const rawAsset of uniqueAssets) {
    const assetKey = rawAsset.toLowerCase();
    if (!prefetch.resolvedAssets.has(assetKey)) {
      tasks.push(
        resolveIWalletCoinType(rawAsset)
          .then((meta) => {
            prefetch.resolvedAssets.set(assetKey, meta);
            prefetch.resolvedAssets.set(meta.coinType.toLowerCase(), meta);
          })
          .catch(() => {})
      );
    }
  }

  for (const recLower of uniqueRecipients) {
    if (!prefetch.trustedRecipients.has(recLower)) {
      tasks.push(
        isTrustedRecipientOnChain(identityId, recLower, packageId)
          .then((trusted) => {
            prefetch.trustedRecipients.set(recLower, trusted);
          })
          .catch(() => {})
      );
    }
  }

  await Promise.all(tasks);

  // Follow-up wave (parallel): read unique coin policies + canonical staged bag keys
  const followUps: Promise<unknown>[] = [];
  const resolvedCoinTypes = Array.from(
    new Set(Array.from(prefetch.resolvedAssets.values()).map((m) => m.coinType))
  );
  for (const coinType of resolvedCoinTypes) {
    const ctKey = coinType.toLowerCase();
    if (!prefetch.coinPolicies.has(ctKey)) {
      followUps.push(
        readCoinPolicyOnChain(identityId, coinType, packageId)
          .then((cp) => {
            prefetch.coinPolicies.set(ctKey, cp);
          })
          .catch(() => {})
      );
    }
    if (
      Array.isArray(prefetch.bagEntries) &&
      prefetch.bagEntries.length > 0 &&
      !prefetch.stagedBalances.has(ctKey)
    ) {
      followUps.push(
        readCanonicalStagedBalanceMist(identityId, coinType, packageId, prefetch.bagEntries)
          .then((canon) => {
            prefetch.stagedBalances.set(ctKey, canon);
          })
          .catch(() => {})
      );
    }
  }
  if (followUps.length > 0) {
    await Promise.all(followUps);
  }

  return prefetch;
}

async function resolveZkWithdrawalContext(params: {
  agentName?: string;
  asset?: string;
  amount?: number | string;
  amountInBaseUnits?: number | string | bigint;
  recipientAddress?: string;
  recipientSuinsName?: string;
  autoAllowlist?: boolean;
  notionalUsdHint?: number | null;
  prefetchedContext?: ZkWithdrawalPrefetchContext;
}) {
  const prefetch = params.prefetchedContext;
  const agent = prefetch?.agent ?? (await resolveIWalletAgent(params.agentName));
  if (prefetch && !prefetch.agent) {
    prefetch.agent = agent;
  }
  if (!agent.identity_id) {
    throw new Error(`Agent '${agent.name}' has no on-chain IIdentityV2 object ID registered`);
  }

  let recipient = (params.recipientAddress || agent.identity_id).trim();
  let resolvedSuinsRecipient: string | null = params.recipientSuinsName?.trim() || null;
  if (recipient && (!recipient.startsWith('0x') || recipient.toLowerCase().endsWith('.sui'))) {
    const resolved = await resolveSuiNSName(recipient);
    if (!resolved.found || !resolved.targetAddress) {
      throw new Error(
        `SuiNS subname "${resolved.name}" is not registered or has no target address on Sui Testnet.`
      );
    }
    resolvedSuinsRecipient = resolved.name;
    recipient = resolved.targetAddress;
  }
  if (!recipient.startsWith('0x') || recipient.length < 10) {
    throw new Error(`Invalid recipient Sui address: "${recipient}"`);
  }

  const assetInput = params.asset || agent.coin_type || 'SUI';
  const assetInputKey = String(assetInput).trim().toLowerCase();
  let resolvedAsset = prefetch?.resolvedAssets.get(assetInputKey);
  if (!resolvedAsset) {
    resolvedAsset = await resolveIWalletCoinType(assetInput);
    if (prefetch) {
      prefetch.resolvedAssets.set(assetInputKey, resolvedAsset);
      prefetch.resolvedAssets.set(resolvedAsset.coinType.toLowerCase(), resolvedAsset);
    }
  }
  const divisor = Math.pow(10, resolvedAsset.decimals);
  const packageId = IWALLET_PACKAGE_ID;
  const idHashLeHex = (
    agent.identity_hash_le ||
    (agent.identity_hash_hex || '').replace(/^0x/i, '')
  ).trim();
  const idHashLE = Uint8Array.from(Buffer.from(idHashLeHex, 'hex'));
  if (idHashLE.length !== 32) {
    throw new Error(`Agent '${agent.name}' is missing a valid 32-byte identity_hash_le commitment.`);
  }

  let explicitAmountBase: bigint | null = null;
  if (
    params.amountInBaseUnits !== undefined &&
    params.amountInBaseUnits !== null &&
    String(params.amountInBaseUnits).trim() !== '' &&
    String(params.amountInBaseUnits).trim().toUpperCase() !== 'ALL'
  ) {
    explicitAmountBase = BigInt(String(params.amountInBaseUnits).trim());
  } else if (
    params.amount !== undefined &&
    params.amount !== null &&
    String(params.amount).trim() !== '' &&
    String(params.amount).trim().toUpperCase() !== 'ALL'
  ) {
    const humanVal = Number(params.amount);
    if (isNaN(humanVal) || humanVal <= 0) {
      throw new Error(`Invalid amount: ${params.amount}`);
    }
    explicitAmountBase = BigInt(Math.floor(humanVal * divisor));
  }

  const fetchVaultBalanceAndPolicy = async () => {
    const portfolio = prefetch?.portfolio ?? (await getIWalletVaultPortfolio(agent.name));
    if (prefetch && !prefetch.portfolio) {
      prefetch.portfolio = portfolio;
    }
    const policy = portfolio.activePolicy;
    const targetHolding =
      resolvedAsset.symbol === 'SUI'
        ? {
            totalRaw: BigInt(portfolio.sui.balanceMist),
            stagedRaw: BigInt(portfolio.sui.stagedMist),
            receivingRaw: BigInt(portfolio.sui.receivingMist),
          }
        : resolvedAsset.symbol === 'USDC'
        ? {
            totalRaw: BigInt(portfolio.usdc.balanceRaw),
            stagedRaw: BigInt(portfolio.usdc.stagedRaw),
            receivingRaw: BigInt(portfolio.usdc.receivingRaw),
          }
        : await (async () => {
            const targetKey = canonicalCoinTypeKey(resolvedAsset.coinType);
            const found = portfolio.tokens.find(
              (t) =>
                canonicalCoinTypeKey(t.coinType) === targetKey ||
                t.coinType.toLowerCase() === resolvedAsset.coinType.toLowerCase()
            );
            if (found) {
              return {
                totalRaw: BigInt(found.balanceRaw || '0'),
                stagedRaw: BigInt(found.stagedRaw || '0'),
                receivingRaw: BigInt(found.receivingRaw || '0'),
              };
            }
            const [stagedRes, incomingSrc] = await Promise.all([
              readCanonicalStagedBalanceMist(agent.identity_id!, resolvedAsset.coinType, packageId),
              collectIncomingAssetSources(agent.identity_id!, resolvedAsset.coinType),
            ]);
            const staged = stagedRes.totalStagedMist;
            const rec = incomingSrc.totalIncomingMist;
            return {
              totalRaw: staged + rec,
              stagedRaw: staged,
              receivingRaw: rec,
            };
          })();
    return { portfolio, policy, targetHolding };
  };

  let amountBase: bigint;
  let preFetchedVault: Awaited<ReturnType<typeof fetchVaultBalanceAndPolicy>> | null = null;

  if (explicitAmountBase !== null) {
    amountBase = explicitAmountBase;
  } else {
    preFetchedVault = await fetchVaultBalanceAndPolicy();
    amountBase = preFetchedVault.targetHolding.stagedRaw + preFetchedVault.targetHolding.receivingRaw;
  }

  if (amountBase <= 0n) {
    throw new Error(
      `INSUFFICIENT_IWALLET_BALANCE: Your iWallet vault (${agent.name}: ${agent.identity_id}) currently holds 0 ${resolvedAsset.symbol}. Please fund your iWallet from your Slush wallet or another Sui wallet first.`
    );
  }

  const { portfolio, policy, targetHolding } =
    preFetchedVault || (await fetchVaultBalanceAndPolicy());
  const availableInVaultRaw = targetHolding.stagedRaw + targetHolding.receivingRaw;
  const availHuman = (Number(availableInVaultRaw) / divisor).toFixed(4).replace(/\.?0+$/, '');
  const reqHuman = (Number(amountBase) / divisor).toFixed(4).replace(/\.?0+$/, '');

  if (availableInVaultRaw < amountBase) {
    throw new Error(
      `INSUFFICIENT_IWALLET_BALANCE: Your iWallet vault (${agent.name}: ${agent.identity_id}) currently holds ${availHuman} ${resolvedAsset.symbol}, which is not enough to pull ${reqHuman} ${resolvedAsset.symbol} for this transaction. Send SUI/USDC to ${portfolio.suinsName || agent.identity_id} from your Slush wallet first.`
    );
  }

  const isOwnerRelayer = portfolio.owner.toLowerCase() === agentAddress.toLowerCase();
  const needsPolicyUpdate =
    isOwnerRelayer &&
    params.autoAllowlist !== false &&
    Boolean(policy) &&
    ((policy!.allowRecipients.length > 0 &&
      !policy!.allowRecipients.some((a) => a.toLowerCase() === recipient.toLowerCase())) ||
      BigInt(policy!.amountSpentMist) + amountBase > BigInt(policy!.budgetCapMist) ||
      policy!.isExpired);

  if (!isOwnerRelayer && policy) {
    if ((policy as any).revoked) {
      throw new Error('POLICY_REVOKED: The active iWallet AgentPolicy has been revoked by the Passkey owner.');
    }
    const recLower = recipient.toLowerCase();
    const isSelfVaultSwap = recLower === agent.identity_id!.toLowerCase();
    const isGasStationRecipient = recLower === agentAddress.toLowerCase();
    const isSuiAsset = canonicalCoinTypeKey(resolvedAsset.coinType) === canonicalCoinTypeKey(SUI_COIN_TYPE);
    const isGasStationSuiTopUp = isGasStationRecipient && isSuiAsset;

    let isTrusted = prefetch?.trustedRecipients.get(recLower);
    if (isTrusted === undefined) {
      isTrusted = await isTrustedRecipientOnChain(agent.identity_id!, recipient, packageId);
      prefetch?.trustedRecipients.set(recLower, isTrusted);
    }

    if (policy.isExpired) {
      throw new Error('POLICY_EXPIRED: The active iWallet AgentPolicy has expired.');
    }

    // Read vault-wide on-chain USDC spending cap (`CoinPolicyCap<USDC>`) + asset's own coin policy
    const ctKey = resolvedAsset.coinType.toLowerCase();
    const usdcCtKey = ACTIVE_USDC_TYPE.toLowerCase();
    const isUsdcAsset = canonicalCoinTypeKey(resolvedAsset.coinType) === canonicalCoinTypeKey(ACTIVE_USDC_TYPE);

    let coinPolicy = prefetch?.coinPolicies.has(ctKey)
      ? prefetch.coinPolicies.get(ctKey)
      : undefined;
    let usdcPolicy = prefetch?.coinPolicies.has(usdcCtKey)
      ? prefetch.coinPolicies.get(usdcCtKey)
      : undefined;

    const policyFetches: Array<Promise<void>> = [];
    if (!prefetch?.coinPolicies.has(ctKey)) {
      policyFetches.push(
        readCoinPolicyOnChain(agent.identity_id!, resolvedAsset.coinType, packageId).then((cp) => {
          coinPolicy = cp;
          prefetch?.coinPolicies.set(ctKey, cp);
        })
      );
    }
    if (!isUsdcAsset && !prefetch?.coinPolicies.has(usdcCtKey)) {
      policyFetches.push(
        readCoinPolicyOnChain(agent.identity_id!, ACTIVE_USDC_TYPE, packageId).then((cp) => {
          usdcPolicy = cp;
          prefetch?.coinPolicies.set(usdcCtKey, cp);
        })
      );
    }
    if (policyFetches.length > 0) {
      await Promise.all(policyFetches);
    }
    if (isUsdcAsset) {
      usdcPolicy = coinPolicy;
    }

    // Evaluate Unified Vault-Wide USDC Spending Cap (per-transaction cryptographic USD check)
    let txUsdValue: number | null = null;
    if (
      usdcPolicy &&
      !usdcPolicy.isExpired &&
      !(isGasStationSuiTopUp && amountBase <= 100_000_000n) &&
      !(isTrusted && !isSelfVaultSwap && !isGasStationRecipient)
    ) {
      if (
        params.notionalUsdHint !== undefined &&
        params.notionalUsdHint !== null &&
        Number.isFinite(params.notionalUsdHint) &&
        params.notionalUsdHint > 0
      ) {
        txUsdValue = params.notionalUsdHint;
      } else {
        txUsdValue = await resolveAssetNotionalUsd({
          symbol: resolvedAsset.symbol,
          coinType: resolvedAsset.coinType,
          amount: Number(amountBase) / divisor,
        }).catch(() => null);
      }
    }

    const usdcGate = evaluateVaultUsdcPolicyGate({
      symbol: resolvedAsset.symbol,
      decimals: resolvedAsset.decimals,
      amountBase,
      txUsdValue,
      usdcPolicy: usdcPolicy
        ? { budgetCapHuman: usdcPolicy.budgetCapHuman, isExpired: usdcPolicy.isExpired }
        : null,
      isTrustedOnChain: Boolean(isTrusted),
      isSelfVaultSwap,
      isGasStationRecipient,
      isGasStationSuiTopUp,
      coinPolicy,
      masterPolicy: policy,
    });

    if (usdcGate.decision === 'deny') {
      throw new Error(usdcGate.errorMessage || 'EXCEEDS_POLICY_BUDGET: Transaction exceeds vault USDC spending cap.');
    }

    if (usdcGate.decision === 'fallback_per_coin') {
      if (isTrusted) {
        // V8 Trusted Recipient Allowlist: bypasses agent spending cap & restrictive allow_recipients
        // so the AI executes autonomously via BN254 Groth16 ZK proof with zero Passkey validation.
      } else {
        if (coinPolicy) {
          if (coinPolicy.isExpired) {
            throw new Error(
              `POLICY_EXPIRED: The ${resolvedAsset.symbol} spending policy has expired. You can renew your ${resolvedAsset.symbol} Spending Budget right here with Passkey, or open your Profile to renew your ${resolvedAsset.symbol} Spending Budget with Passkey.`
            );
          }
          const capRaw = BigInt(coinPolicy.budgetCapRaw || '0');
          const spentRaw = BigInt(coinPolicy.amountSpentRaw || '0');
          if (spentRaw + amountBase > capRaw) {
            throw new Error(
              formatExceedsPolicyBudgetMessage({
                symbol: resolvedAsset.symbol,
                decimals: resolvedAsset.decimals,
                amountBase,
                budgetCapRaw: capRaw,
                amountSpentRaw: spentRaw,
                hasDedicatedPolicy: true,
              })
            );
          }
        } else {
          const capMist = BigInt(policy.budgetCapMist || '0');
          const spentMist = BigInt(policy.amountSpentMist || '0');
          if (spentMist + amountBase > capMist) {
            let fallbackUsdVal = txUsdValue;
            if (fallbackUsdVal === null && !isSuiAsset) {
              if (
                params.notionalUsdHint !== undefined &&
                params.notionalUsdHint !== null &&
                Number.isFinite(params.notionalUsdHint) &&
                params.notionalUsdHint > 0
              ) {
                fallbackUsdVal = params.notionalUsdHint;
              } else {
                fallbackUsdVal = await resolveAssetNotionalUsd({
                  symbol: resolvedAsset.symbol,
                  coinType: resolvedAsset.coinType,
                  amount: Number(amountBase) / divisor,
                }).catch(() => null);
              }
            }
            throw new Error(
              formatExceedsPolicyBudgetMessage({
                symbol: resolvedAsset.symbol,
                decimals: resolvedAsset.decimals,
                amountBase,
                budgetCapRaw: capMist,
                amountSpentRaw: spentMist,
                hasDedicatedPolicy: false,
                txUsdValue: fallbackUsdVal,
              })
            );
          }
        }
        if (
          policy.allowRecipients.length > 0 &&
          !policy.allowRecipients.some((a) => a.toLowerCase() === recipient.toLowerCase())
        ) {
          throw new Error(
            `RECIPIENT_NOT_ALLOWLISTED: Recipient ${recipient} is not in the Passkey owner's allowlist.`
          );
        }
      }
    } else if (
      !isTrusted &&
      policy.allowRecipients.length > 0 &&
      !policy.allowRecipients.some((a) => a.toLowerCase() === recipient.toLowerCase())
    ) {
      throw new Error(
        `RECIPIENT_NOT_ALLOWLISTED: Recipient ${recipient} is not in the Passkey owner's allowlist.`
      );
    }
  }

  // Resolve exact `bagKey` stored in `staged_balances: bag::Bag` for `resolvedAsset.coinType`
  let resolvedBagKey = resolvedAsset.coinType;
  let perKeyBalances: Array<{ bagKey: string; balanceMist: bigint }> = [];
  try {
    const ctKey = resolvedAsset.coinType.toLowerCase();
    const cachedStaged = prefetch?.stagedBalances.get(ctKey);
    if (cachedStaged) {
      if (cachedStaged.primaryBagKey) {
        resolvedBagKey = cachedStaged.primaryBagKey;
      }
      perKeyBalances = cachedStaged.perKeyBalances;
    } else {
      let entries = prefetch?.bagEntries;
      if (entries === undefined) {
        const objRes = await client
          .getObject({ objectId: agent.identity_id, include: { json: true } })
          .catch(() => null);
        const jsonObj = (objRes?.object?.json as Record<string, any>) || {};
        const rawBagId =
          jsonObj.staged_balances?.id?.id ||
          jsonObj.staged_balances?.fields?.id?.id ||
          jsonObj.staged_balances?.id ||
          '';
        const bagSize = Number(
          jsonObj.staged_balances?.size ?? jsonObj.staged_balances?.fields?.size ?? 0
        );
        if (typeof rawBagId === 'string' && rawBagId.startsWith('0x') && bagSize > 0) {
          entries = await listStagedBalanceBagEntries(rawBagId);
        } else {
          entries = null;
        }
        if (prefetch) {
          prefetch.bagEntries = entries;
        }
      }
      if (Array.isArray(entries) && entries.length > 0) {
        const canonRes = await readCanonicalStagedBalanceMist(
          agent.identity_id,
          resolvedAsset.coinType,
          packageId,
          entries
        );
        prefetch?.stagedBalances.set(ctKey, canonRes);
        if (canonRes.primaryBagKey) {
          resolvedBagKey = canonRes.primaryBagKey;
        }
        perKeyBalances = canonRes.perKeyBalances;
      }
    }
  } catch {
    // fallback to resolvedAsset.coinType
  }

  // Handle split staged_balances Bag slots (e.g. `0x2::sui::SUI` + `0x000…002::sui::SUI`)
  const secondarySplitKeys = perKeyBalances.filter(
    (k) => k.bagKey !== resolvedBagKey && k.balanceMist > 0n
  );
  if (secondarySplitKeys.length > 0) {
    const primarySlotMist =
      perKeyBalances.find((k) => k.bagKey === resolvedBagKey)?.balanceMist ?? 0n;
    const singleTxMaxRaw = primarySlotMist + targetHolding.receivingRaw;
    if (amountBase > singleTxMaxRaw) {
      if (isIWalletV4PackageConfigured()) {
        // On Move v4+, permissionlessly unstage secondary split keys back to AddressOwner(identityId)
        // so `appendStageAndWithdrawCalls` stages them into `resolvedBagKey` before `withdraw_with_proof_v2`.
        const unstageTx = new Transaction();
        for (const secondary of secondarySplitKeys) {
          unstageTx.moveCall(
            isCleanVaultAbi()
              ? {
                  target: `${packageId}::vault::unstage_to_vault_address`,
                  typeArguments: [resolvedAsset.coinType],
                  arguments: [unstageTx.object(agent.identity_id)],
                }
              : {
                  target: `${packageId}::prototype::unstage_to_vault_address_v6`,
                  typeArguments: [resolvedAsset.coinType],
                  arguments: [unstageTx.object(agent.identity_id), unstageTx.pure.string(secondary.bagKey)],
                }
          );
        }
        const unstageRes = await sponsorAndSignTransaction(unstageTx, {
          include: { effects: true },
        });
        if (unstageRes.$kind === 'FailedTransaction') {
          throw new Error(
            `SPLIT_BAG_CONSOLIDATION_FAILED: Failed to consolidate split ${resolvedAsset.symbol} Bag slots: ${unstageRes.FailedTransaction.status.error?.message}`
          );
        }
        await client.waitForTransaction({ result: unstageRes });
      } else {
        const fmtAmt = (raw: bigint) =>
          (Number(raw) / divisor).toLocaleString('en-US', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 6,
          });
        const slotSummary = perKeyBalances
          .filter((k) => k.balanceMist > 0n)
          .map((k) => `${fmtAmt(k.balanceMist)} ${resolvedAsset.symbol} (${k.bagKey})`)
          .join(' + ');
        throw new Error(
          `SPLIT_BAG_BALANCE: Your iWallet vault holds ${availHuman} ${resolvedAsset.symbol} total across ${perKeyBalances.length} staged_balances Bag slots [${slotSummary}], so a single Move v3 withdrawal can pull at most ${fmtAmt(singleTxMaxRaw)} ${resolvedAsset.symbol} right now (requested ${reqHuman} ${resolvedAsset.symbol}). Withdraw up to ${fmtAmt(singleTxMaxRaw)} ${resolvedAsset.symbol} per transaction or sweep via Settings.`
        );
      }
    }
  }

  return {
    agent,
    identityId: agent.identity_id,
    recipient,
    resolvedSuinsRecipient,
    resolvedAsset,
    resolvedBagKey,
    perKeyBalances,
    divisor,
    packageId,
    idHashLE,
    idHashLeHex,
    amountBase,
    portfolio,
    policy,
    targetHolding,
    availHuman,
    reqHuman,
    isOwnerRelayer,
    needsPolicyUpdate,
  };
}

async function appendStageAndWithdrawCalls(
  tx: Transaction,
  ctx: Awaited<ReturnType<typeof resolveZkWithdrawalContext>>,
  proofData: {
    proofBytes: Uint8Array;
    publicInputsBytes: Uint8Array;
    nonce: Uint8Array;
    intentHashBytes: Uint8Array;
  },
  autoAllowlist?: boolean,
  ptbOpts?: {
    skipStaging?: boolean;
    deferUnstage?: boolean;
  }
) {
  const {
    agent,
    identityId,
    recipient,
    resolvedAsset,
    resolvedBagKey,
    packageId,
    amountBase,
    policy,
    targetHolding,
    availHuman,
    reqHuman,
    isOwnerRelayer,
  } = ctx;

  if (isOwnerRelayer && autoAllowlist !== false && policy) {
    const isAllowed =
      policy.allowRecipients.length === 0 ||
      policy.allowRecipients.some((a) => a.toLowerCase() === recipient.toLowerCase());
    const needsBudget = BigInt(policy.amountSpentMist) + amountBase > BigInt(policy.budgetCapMist);
    const needsExpiry = policy.isExpired;

    if (!isAllowed || needsBudget || needsExpiry) {
      const newCap = needsBudget
        ? BigInt(policy.amountSpentMist) + amountBase + 500_000_000n
        : BigInt(policy.budgetCapMist);
      const newExp = needsExpiry ? BigInt(Date.now() + 7 * 86400 * 1000) : BigInt(policy.expirationMs);

      const optAddr = !isAllowed
        ? tx.moveCall({
            target: '0x1::option::some',
            typeArguments: ['address'],
            arguments: [tx.pure.address(recipient)],
          })
        : tx.moveCall({
            target: '0x1::option::none',
            typeArguments: ['address'],
            arguments: [],
          });
      const optExp = tx.moveCall({
        target: '0x1::option::some',
        typeArguments: ['u64'],
        arguments: [tx.pure.u64(newExp)],
      });
      const optCap = tx.moveCall({
        target: '0x1::option::some',
        typeArguments: ['u64'],
        arguments: [tx.pure.u64(newCap)],
      });

      if (isCleanVaultAbi()) {
        const optDaily = tx.moveCall({
          target: '0x1::option::none',
          typeArguments: ['u64'],
          arguments: [],
        });
        tx.moveCall({
          target: `${packageId}::vault::update_policy`,
          arguments: [tx.object(identityId), optAddr, optExp, optCap, optDaily],
        });
      } else {
        tx.moveCall({
          target: `${packageId}::prototype::update_policy_allow_list_v5`,
          arguments: [optAddr, optExp, optCap, tx.object(identityId)],
        });
      }
    }
  }

  // Stage any pending Receiving<Coin<T>> objects AND send_funds Address Balances into staged_balances
  // (Skipped for subsequent legs of the same coinType inside a multi-leg atomic PTB to prevent double-receiving.)
  if (!ptbOpts?.skipStaging) {
    try {
      const incomingSrc = await collectIncomingAssetSources(identityId, resolvedAsset.coinType);
      appendStageAssetCalls(tx, {
        identityId,
        coinType: resolvedAsset.coinType,
        bagKey: resolvedBagKey,
        coinObjects: incomingSrc.coinObjects,
        addressBalanceMist: incomingSrc.addressBalanceMist,
        packageId,
      });
    } catch {
      // ignore if no pending incoming assets
    }
  }

  const optSentCoin = tx.moveCall({
    target: '0x1::option::none',
    typeArguments: [`0x2::transfer::Receiving<0x2::coin::Coin<${resolvedAsset.coinType}>>`],
  });

  const [withdrawnCoin] = tx.moveCall(
    isCleanVaultAbi()
      ? {
          target: `${packageId}::vault::withdraw_with_proof`,
          typeArguments: [resolvedAsset.coinType],
          arguments: [
            tx.object(identityId),
            tx.pure.vector('u8', Array.from(proofData.proofBytes)),
            tx.pure.vector('u8', Array.from(proofData.publicInputsBytes)),
            tx.pure.vector('u8', Array.from(proofData.nonce)),
            tx.pure.u64(amountBase),
            optSentCoin,
            tx.pure.address(recipient),
            tx.object('0x6'),
          ],
        }
      : {
          target: `${packageId}::prototype::withdraw_with_proof_v2`,
          typeArguments: [resolvedAsset.coinType],
          arguments: [
            tx.object(identityId),
            tx.pure.vector('u8', Array.from(proofData.proofBytes)),
            tx.pure.vector('u8', Array.from(proofData.publicInputsBytes)),
            tx.pure.vector('u8', Array.from(proofData.nonce)),
            tx.pure.u64(amountBase),
            optSentCoin,
            tx.pure.address(recipient),
            tx.pure.string(resolvedBagKey),
            tx.object('0x6'),
          ],
        }
  );

  // On Move v4+, immediately surface leftover change from `staged_balances` back to
  // `AddressOwner(identityId)` in the same atomic PTB so Suiscan Balance Changes show the exact net delta.
  // Multi-leg atomic PTBs pass `deferUnstage: true` and call `appendUnstageToVaultAddress` once after all legs.
  if (!ptbOpts?.deferUnstage) {
    appendUnstageToVaultAddress(tx, {
      identityId,
      coinType: resolvedAsset.coinType,
      bagKey: resolvedBagKey,
      packageId,
    });
  }

  const zkPipelineStages = [
    `Transaction requires funds: ${reqHuman} ${resolvedAsset.symbol}`,
    `ZK Groth16 proof verified on-device (intentHash: 0x${Buffer.from(proofData.intentHashBytes).toString('hex').slice(0, 12)}...)`,
    `Checked balance on iWallet (${identityId.slice(0, 8)}...): ${availHuman} ${resolvedAsset.symbol} available (Sufficient ✓)`,
    `Pulled ${reqHuman} ${resolvedAsset.symbol} from iWallet Shared Object via withdraw_with_proof_v2`,
  ];

  return {
    withdrawnCoin,
    agent,
    identityId,
    resolvedAsset,
    resolvedBagKey,
    packageId,
    amountBase,
    divisor: ctx.divisor,
    nonce: proofData.nonce,
    intentHashBytes: proofData.intentHashBytes,
    targetHolding,
    zkPipelineStages,
  };
}

/**
 * Prepares an unsigned BN254 Groth16 spend intent when the user's Poseidon secret (`zk_secret`, `salt`, `w`)
 * lives on the user's machine (`custody_mode === 'user-machine'`). The server never touches secrets.
 */
export async function prepareIWalletZkWithdrawalIntent(params: {
  agentName?: string;
  asset?: string;
  amount?: number | string;
  amountInBaseUnits?: number | string | bigint;
  recipientAddress?: string;
  recipientSuinsName?: string;
  autoAllowlist?: boolean;
  notionalUsdHint?: number | null;
  prefetchedContext?: ZkWithdrawalPrefetchContext;
}) {
  const ctx = await resolveZkWithdrawalContext(params);
  const nonce = crypto.randomBytes(32);
  const intentCoinKey = isCleanVaultAbi()
    ? canonicalMoveCoinKey(ctx.resolvedAsset.coinType)
    : null;
  const intentHashBytes = computeIntentHash(nonce, ctx.amountBase, ctx.recipient, intentCoinKey);

  return {
    ...ctx,
    intentCoinKey,
    nonceHex: '0x' + Buffer.from(nonce).toString('hex'),
    intentHashHex: '0x' + Buffer.from(intentHashBytes).toString('hex'),
    amountFormatted: `${ctx.reqHuman} ${ctx.resolvedAsset.symbol}`,
  };
}

/**
 * Verifies a Groth16 proof generated on the user's machine against the prepared intent parameters
 * and appends `withdraw_with_proof_v2<T>` into `tx`.
 */
export async function assembleIWalletZkWithdrawalWithClientProof(
  tx: Transaction,
  params: {
    agentName?: string;
    asset?: string;
    amount?: number | string;
    amountInBaseUnits?: number | string | bigint;
    recipientAddress?: string;
    autoAllowlist?: boolean;
    notionalUsdHint?: number | null;
    skipStaging?: boolean;
    deferUnstage?: boolean;
    prefetchedContext?: ZkWithdrawalPrefetchContext;
    nonceHex: string;
    proofBytesHex: string;
    publicInputsBytesHex: string;
  }
) {
  const ctx = await resolveZkWithdrawalContext(params);
  const nonce = Uint8Array.from(Buffer.from(String(params.nonceHex).replace(/^0x/i, ''), 'hex'));
  const proofBytes = Uint8Array.from(
    Buffer.from(String(params.proofBytesHex).replace(/^0x/i, ''), 'hex')
  );
  const publicInputsBytes = Uint8Array.from(
    Buffer.from(String(params.publicInputsBytesHex).replace(/^0x/i, ''), 'hex')
  );

  if (nonce.length !== 32) throw new Error('Invalid nonceHex: expected 32 bytes.');
  if (proofBytes.length !== 128) throw new Error('Invalid proofBytesHex: expected 128 bytes.');
  if (publicInputsBytes.length !== 64) {
    throw new Error('Invalid publicInputsBytesHex: expected 64 bytes (identity_hash || intent_hash).');
  }

  const intentCoinKey = isCleanVaultAbi()
    ? canonicalMoveCoinKey(ctx.resolvedAsset.coinType)
    : null;
  const intentHashBytes = computeIntentHash(nonce, ctx.amountBase, ctx.recipient, intentCoinKey);
  const expectedPub = new Uint8Array(64);
  expectedPub.set(ctx.idHashLE, 0);
  expectedPub.set(intentHashBytes, 32);

  if (!Buffer.from(publicInputsBytes).equals(Buffer.from(expectedPub))) {
    throw new Error(
      'EIntentMismatch: Submitted Groth16 public inputs do not match this iWallet identity_hash and intent_hash.'
    );
  }

  return appendStageAndWithdrawCalls(
    tx,
    ctx,
    { proofBytes, publicInputsBytes, nonce, intentHashBytes },
    params.autoAllowlist,
    { skipStaging: params.skipStaging, deferUnstage: params.deferUnstage }
  );
}

/**
 * Executes the exact Authenticated Agent Architecture pipeline for local-CLI / legacy server agents.
 * Throws `CLIENT_ZK_PROOF_REQUIRED` if the agent uses `user-machine` custody.
 */
export async function buildIWalletZkWithdrawalInTx(
  tx: Transaction,
  params: {
    agentName?: string;
    asset?: string;
    amount?: number | string; // human-readable or 'ALL'
    amountInBaseUnits?: number | string | bigint;
    recipientAddress?: string;
    autoAllowlist?: boolean;
    notionalUsdHint?: number | null;
    skipStaging?: boolean;
    deferUnstage?: boolean;
    prefetchedContext?: ZkWithdrawalPrefetchContext;
  }
) {
  const ctx = await resolveZkWithdrawalContext(params);
  if (getAgentCustodyMode(ctx.agent) === 'user-machine') {
    throw new Error(
      'CLIENT_ZK_PROOF_REQUIRED: This iWallet uses user-machine Poseidon custody. Generate the Groth16 proof on the user device.'
    );
  }

  const { zk_secret, salt, w } = await decryptIWalletCredentials(ctx.agent.name);
  console.error(
    `\n🔐 [iWallet ZK:${ctx.agent.name}] Generating & Verifying BN254 Groth16 proof (${ctx.reqHuman} ${ctx.resolvedAsset.symbol})...`
  );
  const { proofBytes, publicInputsBytes, nonce, intentHashBytes, verified } =
    await generateGroth16Proof({
      zk_secret,
      salt,
      w,
      identityHashLE: ctx.idHashLE,
      amount: ctx.amountBase,
      recipient: ctx.recipient,
      coinType: isCleanVaultAbi() ? ctx.resolvedAsset.coinType : null,
    });
  if (!verified) {
    throw new Error('ZK_GROTH16_PROOF_INVALID: Groth16 proof failed validation.');
  }

  return appendStageAndWithdrawCalls(
    tx,
    ctx,
    { proofBytes, publicInputsBytes, nonce, intentHashBytes },
    params.autoAllowlist,
    { skipStaging: params.skipStaging, deferUnstage: params.deferUnstage }
  );
}

export interface LocalMachineDirectProof {
  nonceHex: string;
  proofBytesHex: string;
  publicInputsBytesHex: string;
}

export function resolveLoopbackMachineSignerUrl(override?: string): string | null {
  if ((process.env.IWALLET_LOCAL_SIGNER_ENABLED || '').trim().toLowerCase() === 'false') {
    return null;
  }
  const raw = (override || process.env.IWALLET_LOCAL_SIGNER_URL || 'http://127.0.0.1:4789')
    .trim()
    .replace(/\/+$/, '');
  if (!raw) return null;
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && host !== '[::1]') {
      return null;
    }
    if (u.protocol !== 'http:') return null;
    return u.origin;
  } catch {
    return null;
  }
}

const LOOPBACK_UNREACHABLE_NEGATIVE_TTL_MS = 5_000;
const loopbackUnreachableUntilByOrigin = new Map<string, number>();

/**
 * Fast, side-effect-free reachability & key-presence check against the loopback Machine Vault signer.
 * Uses a short 5s negative cache when the default loopback origin is unreachable so repeated checks
 * inside multi-leg bundles or gas-reimbursement hooks cost 0ms instead of stacking failed probes or RPCs.
 */
export async function checkLoopbackMachineSignerKey(
  identityHashHex: string,
  signerUrlOverride?: string
): Promise<boolean> {
  const signerUrl = resolveLoopbackMachineSignerUrl(signerUrlOverride);
  if (!signerUrl || !identityHashHex) return false;

  const useNegativeCache = !signerUrlOverride;
  if (useNegativeCache) {
    const blockedUntil = loopbackUnreachableUntilByOrigin.get(signerUrl) || 0;
    if (blockedUntil > Date.now()) {
      return false;
    }
  }

  try {
    const statusRes = await fetch(
      `${signerUrl}/keys/status?identityHashHex=${encodeURIComponent(identityHashHex)}`,
      { method: 'GET', signal: AbortSignal.timeout(450) }
    );
    if (useNegativeCache) loopbackUnreachableUntilByOrigin.delete(signerUrl);
    if (!statusRes.ok) return false;
    const statusJson = (await statusRes.json().catch(() => null)) as Record<string, any> | null;
    return Boolean(statusJson?.ok && statusJson?.available);
  } catch {
    if (useNegativeCache) {
      loopbackUnreachableUntilByOrigin.set(
        signerUrl,
        Date.now() + LOOPBACK_UNREACHABLE_NEGATIVE_TTL_MS
      );
    }
    return false;
  }
}

/**
 * Calls the machine-local loopback signer (`127.0.0.1:4789`) to autonomously generate a BN254
 * Groth16 proof from `~/.iwallet/zk-keys/` without raw secrets ever entering backend memory.
 * Returns `null` silently if the loopback signer is not running or does not hold that key.
 */
export async function requestProofFromLoopbackMachineSigner(
  intent: {
    identityHashHex: string;
    nonceHex: string;
    amountBase: string;
    recipient: string;
    intentHashHex: string;
    intentCoinKey?: string | null;
  },
  signerUrlOverride?: string
): Promise<LocalMachineDirectProof | null> {
  const signerUrl = resolveLoopbackMachineSignerUrl(signerUrlOverride);
  if (!signerUrl) return null;

  const hasKey = await checkLoopbackMachineSignerKey(intent.identityHashHex, signerUrlOverride);
  if (!hasKey) return null;

  try {
    const proveRes = await fetch(`${signerUrl}/prove`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        intent: {
          intentToken: 'local-machine-direct',
          ...intent,
        },
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!proveRes.ok) return null;
    const proveJson = (await proveRes.json().catch(() => null)) as Record<string, any> | null;
    if (
      !proveJson?.ok ||
      typeof proveJson.proofBytesHex !== 'string' ||
      typeof proveJson.publicInputsBytesHex !== 'string' ||
      typeof proveJson.nonceHex !== 'string'
    ) {
      return null;
    }
    return {
      nonceHex: proveJson.nonceHex,
      proofBytesHex: proveJson.proofBytesHex,
      publicInputsBytesHex: proveJson.publicInputsBytesHex,
    };
  } catch {
    return null;
  }
}

/**
 * Prepares an unsigned spend intent and tries to prove it autonomously via the machine-local
 * loopback signer (`127.0.0.1:4789`). Returns a verified `LocalMachineDirectProof` if available,
 * or `null` when running on a remote cloud host (e.g. Railway) that must delegate to the client.
 */
export async function tryProveIntentViaLocalMachineSigner(params: {
  agentName?: string;
  asset?: string;
  amount?: number | string;
  amountInBaseUnits?: number | string | bigint;
  recipientAddress?: string;
  recipientSuinsName?: string;
  autoAllowlist?: boolean;
  notionalUsdHint?: number | null;
  signerUrlOverride?: string;
  prefetchedContext?: ZkWithdrawalPrefetchContext;
}): Promise<LocalMachineDirectProof | null> {
  if (!resolveLoopbackMachineSignerUrl(params.signerUrlOverride)) return null;
  // Fast-fail BEFORE running 10+ Sui RPCs in prepareIWalletZkWithdrawalIntent when loopback signer is offline
  const cachedAgent =
    params.prefetchedContext?.agent ?? (await resolveIWalletAgent(params.agentName).catch(() => null));
  if (cachedAgent?.identity_hash_hex) {
    const available = await checkLoopbackMachineSignerKey(
      cachedAgent.identity_hash_hex,
      params.signerUrlOverride
    );
    if (!available) return null;
  }
  const prep = await prepareIWalletZkWithdrawalIntent({
    agentName: params.agentName,
    asset: params.asset,
    amount: params.amount,
    amountInBaseUnits: params.amountInBaseUnits,
    recipientAddress: params.recipientAddress,
    recipientSuinsName: params.recipientSuinsName,
    autoAllowlist: params.autoAllowlist,
    notionalUsdHint: params.notionalUsdHint,
    prefetchedContext: params.prefetchedContext,
  });
  return requestProofFromLoopbackMachineSigner(
    {
      identityHashHex: prep.agent.identity_hash_hex,
      nonceHex: prep.nonceHex,
      amountBase: prep.amountBase.toString(),
      recipient: prep.recipient,
      intentHashHex: prep.intentHashHex,
      ...(prep.intentCoinKey ? { intentCoinKey: prep.intentCoinKey } : {}),
    },
    params.signerUrlOverride
  );
}

export async function prepareZkIntentForAction(params: {
  action: ZkIntentAction;
  agentName?: string;
  asset?: string;
  amount?: number | string;
  amountInBaseUnits?: number | string | bigint;
  recipientAddress?: string;
  recipientSuinsName?: string;
  autoAllowlist?: boolean;
  notionalUsdHint?: number | null;
  actionPayload?: Record<string, any>;
}): Promise<{
  status: 'REQUIRES_CLIENT_ZK_PROOF';
  custodyMode: 'user-machine';
  pendingZkIntent: SignedPendingZkIntent;
  message: string;
}> {
  const prep = await prepareIWalletZkWithdrawalIntent({
    agentName: params.agentName,
    asset: params.asset,
    amount: params.amount,
    amountInBaseUnits: params.amountInBaseUnits,
    recipientAddress: params.recipientAddress,
    recipientSuinsName: params.recipientSuinsName,
    autoAllowlist: params.autoAllowlist,
    notionalUsdHint: params.notionalUsdHint,
  });

  const caller = currentUser();
  const subKey = (
    caller?.gmail ||
    caller?.address ||
    prep.agent.authorized_gmail ||
    prep.agent.owner_address ||
    prep.identityId
  )
    .trim()
    .toLowerCase();

  const pendingZkIntent = await createSignedZkIntentToken({
    sub: subKey,
    action: params.action,
    agentName: prep.agent.name,
    identityId: prep.identityId,
    identityHashHex: prep.agent.identity_hash_hex,
    identityHashLeHex: prep.idHashLeHex,
    asset: prep.resolvedAsset.symbol,
    coinType: prep.resolvedAsset.coinType,
    amountBase: prep.amountBase.toString(),
    amountHuman: prep.amountFormatted,
    recipient: prep.recipient,
    suinsRecipient: prep.resolvedSuinsRecipient,
    ...(prep.intentCoinKey ? { intentCoinKey: prep.intentCoinKey } : {}),
    nonceHex: prep.nonceHex,
    intentHashHex: prep.intentHashHex,
    actionPayload: params.actionPayload || {},
  });

  return {
    status: 'REQUIRES_CLIENT_ZK_PROOF',
    custodyMode: 'user-machine',
    pendingZkIntent,
    message: "I'm working on that for you right now — just a moment.",
  };
}

/**
 * Resolves a BN254 Groth16 ZK proof for extracting a V7 `IIdentityV2`-owned object
 * (`AddressOwner(identityId)`) using `computeObjectIdTagV7(objectId)` as the bound `u64` intent tag.
 * Works across client-submitted proofs, local loopback signer (`127.0.0.1:4789`), Mysten Seal,
 * and remote browser WebCrypto ZK vaults (`REQUIRES_CLIENT_ZK_PROOF`).
 */
export async function resolveOrPrepareVaultObjectProofV7(params: {
  agentName: string;
  objectId: string;
  objectLabel?: string;
  recipientAddress: string;
  actionPayload?: Record<string, any>;
  clientProof?: LocalMachineDirectProof;
}): Promise<
  | { ok: true; proof: LocalMachineDirectProof; identityId: string }
  | {
      ok: false;
      status: 'REQUIRES_CLIENT_ZK_PROOF';
      custodyMode: 'user-machine';
      pendingZkIntent: SignedPendingZkIntent;
      message: string;
    }
> {
  const agent = await resolveIWalletAgent(params.agentName);
  const identityId = String(agent.identity_id || '').trim();
  if (!identityId) {
    throw new Error(`Agent '${agent.name}' does not have a provisioned on-chain IIdentityV2 vault.`);
  }
  const idHashLeHex = (
    agent.identity_hash_le ||
    (agent.identity_hash_hex || '').replace(/^0x/i, '')
  ).trim();
  const idHashLE = Uint8Array.from(Buffer.from(idHashLeHex, 'hex'));
  if (idHashLE.length !== 32) {
    throw new Error(`Agent '${agent.name}' is missing a valid 32-byte identity_hash_le commitment.`);
  }
  const normalizedRecipient = normalizeSuiAddress(params.recipientAddress);
  const amountBase = computeObjectIdTagV7(params.objectId);

  if (params.clientProof) {
    const nonce = Uint8Array.from(
      Buffer.from(String(params.clientProof.nonceHex).replace(/^0x/i, ''), 'hex')
    );
    const proofBytes = Uint8Array.from(
      Buffer.from(String(params.clientProof.proofBytesHex).replace(/^0x/i, ''), 'hex')
    );
    const publicInputsBytes = Uint8Array.from(
      Buffer.from(String(params.clientProof.publicInputsBytesHex).replace(/^0x/i, ''), 'hex')
    );
    if (nonce.length !== 32 || proofBytes.length !== 128 || publicInputsBytes.length !== 64) {
      throw new Error('Invalid Groth16 object withdrawal proof lengths.');
    }
    const intentHashBytes = computeIntentHash(nonce, amountBase, normalizedRecipient);
    const expectedPub = new Uint8Array(64);
    expectedPub.set(idHashLE, 0);
    expectedPub.set(intentHashBytes, 32);
    if (!Buffer.from(publicInputsBytes).equals(Buffer.from(expectedPub))) {
      throw new Error(
        'EIntentMismatch: Submitted Groth16 public inputs do not match this NFT object ID and recipient.'
      );
    }
    return { ok: true, proof: params.clientProof, identityId };
  }

  if (getAgentCustodyMode(agent) === 'user-machine') {
    const nonce = crypto.randomBytes(32);
    const intentHashBytes = computeIntentHash(nonce, amountBase, normalizedRecipient);
    const nonceHex = `0x${Buffer.from(nonce).toString('hex')}`;
    const intentHashHex = `0x${Buffer.from(intentHashBytes).toString('hex')}`;

    const localProof = await requestProofFromLoopbackMachineSigner({
      identityHashHex: agent.identity_hash_hex,
      nonceHex,
      amountBase: amountBase.toString(),
      recipient: normalizedRecipient,
      intentHashHex,
    });
    if (localProof) {
      return { ok: true, proof: localProof, identityId };
    }

    const caller = currentUser();
    const subKey = (
      caller?.gmail ||
      caller?.address ||
      agent.authorized_gmail ||
      agent.owner_address ||
      identityId
    )
      .trim()
      .toLowerCase();
    const pendingZkIntent = await createSignedZkIntentToken({
      sub: subKey,
      action: 'nft_vault_object',
      agentName: agent.name,
      identityId,
      identityHashHex: agent.identity_hash_hex,
      identityHashLeHex: idHashLeHex,
      asset: 'NFT',
      coinType: params.objectId,
      amountBase: amountBase.toString(),
      amountHuman: params.objectLabel || '1 NFT',
      recipient: normalizedRecipient,
      suinsRecipient: null,
      nonceHex,
      intentHashHex,
      actionPayload: params.actionPayload || {},
    });
    return {
      ok: false,
      status: 'REQUIRES_CLIENT_ZK_PROOF',
      custodyMode: 'user-machine',
      pendingZkIntent,
      message: "I'm updating your NFT right now — just a moment.",
    };
  }

  // Autonomous Mysten Seal or legacy local custody
  const { zk_secret, salt, w } = await decryptIWalletCredentials(agent.name);
  const { proofBytes, publicInputsBytes, nonce, verified } = await generateGroth16Proof({
    zk_secret,
    salt,
    w,
    identityHashLE: idHashLE,
    amount: amountBase,
    recipient: normalizedRecipient,
  });
  if (!verified) {
    throw new Error('ZK_GROTH16_PROOF_INVALID: Groth16 proof failed validation.');
  }
  return {
    ok: true,
    proof: {
      nonceHex: `0x${Buffer.from(nonce).toString('hex')}`,
      proofBytesHex: `0x${Buffer.from(proofBytes).toString('hex')}`,
      publicInputsBytesHex: `0x${Buffer.from(publicInputsBytes).toString('hex')}`,
    },
    identityId,
  };
}

/**
 * Self-sustaining Gas Station reimbursement for funded iWallets:
 * Measures the PTB's gas cost, checks whether the user's `IIdentityV2` vault holds enough remaining
 * SUI (after subtracting `reservedSuiMist` already spent in this PTB), and — whenever funded and
 * an autonomous prover (local loopback signer `:4789`, Mysten Seal, or local key) is available —
 * appends `withdraw_with_proof_v2<SUI>` + `0x2::coin::send_funds` into the SAME atomic PTB so
 * the Gas Station is reimbursed in real time instead of draining on funded wallets.
 *
 * Brand-new / empty iWallets (0 SUI) transparently stay sponsored by the Gas Station.
 */
export async function tryAppendVaultGasReimbursementToTx(
  tx: Transaction,
  params: {
    agentName?: string;
    identityId: string;
    /** SUI (in MIST) already withdrawn/spent from the vault earlier in this same PTB. */
    reservedSuiMist?: bigint;
    /** True if an earlier leg in `tx` staged SUI into `staged_balances` with `deferUnstage: true`. */
    alreadyStagedSuiInTx?: boolean;
    /** Bag key used when `alreadyStagedSuiInTx` is true (defaults to `0x2::sui::SUI`). */
    stagedSuiBagKey?: string;
    /** Optional pre-fetched vault SUI balance (MIST) to avoid an extra RPC round-trip. */
    vaultSuiBalanceMist?: bigint;
    actionLabel?: string;
  }
): Promise<{
  reimbursedMist: bigint;
  estimatedGasMist: bigint;
  recommendedBudgetMist?: bigint;
}> {
  const finalizeDeferredUnstageIfNeeded = () => {
    if (params.alreadyStagedSuiInTx) {
      appendUnstageToVaultAddress(tx, {
        identityId: params.identityId,
        coinType: SUI_COIN_TYPE,
        bagKey: params.stagedSuiBagKey || SUI_COIN_TYPE,
      });
    }
  };

  if (
    process.env.NODE_ENV === 'test' ||
    (process.env.IWALLET_AUTO_VAULT_GAS || '').trim().toLowerCase() === 'false'
  ) {
    finalizeDeferredUnstageIfNeeded();
    return { reimbursedMist: 0n, estimatedGasMist: 0n };
  }

  // Fast-exit BEFORE running gas simulation + vault portfolio RPCs when this user-machine vault
  // cannot sign a background gas reimbursement proof (e.g. browser user without loopback signer).
  let preResolvedAgent: StoredIWalletAgent | null = null;
  try {
    preResolvedAgent = await resolveIWalletAgent(params.agentName);
    if (getAgentCustodyMode(preResolvedAgent) === 'user-machine') {
      const canProveGasLocally = await checkLoopbackMachineSignerKey(
        preResolvedAgent.identity_hash_hex
      );
      if (!canProveGasLocally) {
        finalizeDeferredUnstageIfNeeded();
        return { reimbursedMist: 0n, estimatedGasMist: 0n };
      }
    }
  } catch {
    finalizeDeferredUnstageIfNeeded();
    return { reimbursedMist: 0n, estimatedGasMist: 0n };
  }

  let estimate: { estimatedMist: bigint; budgetMist: bigint; availableMist: bigint } | null = null;
  try {
    estimate = await estimateSponsoredGasBudgetMist(tx);
  } catch {
    finalizeDeferredUnstageIfNeeded();
    return { reimbursedMist: 0n, estimatedGasMist: 0n };
  }

  let vaultSuiMist = params.vaultSuiBalanceMist;
  if (vaultSuiMist === undefined) {
    try {
      const portfolio = await getIWalletVaultPortfolio(params.agentName);
      vaultSuiMist = BigInt(portfolio.sui.balanceMist || '0');
    } catch {
      finalizeDeferredUnstageIfNeeded();
      return { reimbursedMist: 0n, estimatedGasMist: estimate.estimatedMist };
    }
  }

  const reserved = params.reservedSuiMist && params.reservedSuiMist > 0n ? params.reservedSuiMist : 0n;
  const remainingVaultSui = vaultSuiMist > reserved ? vaultSuiMist - reserved : 0n;

  const share = computeVaultGasShareMist({
    estimatedMist: estimate.estimatedMist,
    vaultSuiBalanceMist: remainingVaultSui,
  });

  if (share.vaultShareMist <= 0n || remainingVaultSui < share.vaultShareMist) {
    finalizeDeferredUnstageIfNeeded();
    return { reimbursedMist: 0n, estimatedGasMist: estimate.estimatedMist };
  }

  try {
    const agent = preResolvedAgent ?? (await resolveIWalletAgent(params.agentName));
    const custodyMode = getAgentCustodyMode(agent);
    let gasProof: LocalMachineDirectProof | undefined;

    if (custodyMode === 'user-machine') {
      const localProof = await tryProveIntentViaLocalMachineSigner({
        agentName: agent.name,
        asset: 'SUI',
        amountInBaseUnits: share.vaultShareMist,
        recipientAddress: agentAddress,
      });
      if (!localProof) {
        // Remote browser user without loopback signer: don't force a second confirmation prompt
        finalizeDeferredUnstageIfNeeded();
        return { reimbursedMist: 0n, estimatedGasMist: estimate.estimatedMist };
      }
      gasProof = localProof;
    }

    const zkRes = gasProof
      ? await assembleIWalletZkWithdrawalWithClientProof(tx, {
          agentName: agent.name,
          asset: 'SUI',
          amountInBaseUnits: share.vaultShareMist,
          recipientAddress: agentAddress,
          skipStaging: Boolean(params.alreadyStagedSuiInTx),
          deferUnstage: false,
          ...gasProof,
        })
      : await buildIWalletZkWithdrawalInTx(tx, {
          agentName: agent.name,
          asset: 'SUI',
          amountInBaseUnits: share.vaultShareMist,
          recipientAddress: agentAddress,
          skipStaging: Boolean(params.alreadyStagedSuiInTx),
          deferUnstage: false,
        });

    appendGasStationSuiFunding(tx, zkRes.withdrawnCoin);
    const recommendedBudgetMist = estimate.budgetMist + ZK_GAS_SHARE_WITHDRAW_OVERHEAD_MIST * 2n;
    console.log(
      `[VaultGas] ${params.actionLabel || 'tx'}: reimbursed ${(Number(share.vaultShareMist) / 1e9).toFixed(4)} SUI from vault ${params.identityId.slice(0, 10)}... -> Gas Station in same PTB`
    );
    return {
      reimbursedMist: share.vaultShareMist,
      estimatedGasMist: estimate.estimatedMist,
      recommendedBudgetMist,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(
      `[VaultGas] Skipped auto gas reimbursement for ${params.actionLabel || 'tx'} (falling back to Gas Station): ${msg}`
    );
    finalizeDeferredUnstageIfNeeded();
    return { reimbursedMist: 0n, estimatedGasMist: estimate.estimatedMist };
  }
}

/**
 * Core iWallet ZK-SNARK Withdrawal / Send Asset (`prototype::withdraw_with_proof_v2<T>`):
 * - For `user-machine` custodial vaults without `clientProof`: prepares & returns a signed PendingZkIntent
 *   so the browser/user device computes the Groth16 proof locally without secrets ever leaving the user's machine.
 * - With `clientProof` (or local CLI custody): stages pending `Receiving<Coin<T>>`, calls `withdraw_with_proof_v2<T>`,
 *   and transfers `Coin<T>` to `recipient` sponsored by the Gas Station (`SUI_PRIVATE_KEY`).
 */
export async function withdrawWithIWalletZkProof(params: {
  recipientAddress: string;
  recipientSuinsName?: string;
  asset?: string; // 'SUI', 'USDC', or launched token symbol/coinType
  amount?: number | string; // human-readable (e.g. 0.05 SUI, 2 USDC)
  amountInBaseUnits?: number | string | bigint; // exact base units (MIST or micro-USDC)
  agentName?: string;
  autoAllowlist?: boolean;
  platformFeeService?: PlatformFeeServiceKind;
  platformFeePctOverride?: number;
  clientProof?: {
    nonceHex: string;
    proofBytesHex: string;
    publicInputsBytesHex: string;
  };
}) {
  let recipient = String(params.recipientAddress || '').trim();
  let resolvedSuinsRecipient: string | null = params.recipientSuinsName?.trim() || null;

  // Support sending funds from iWallet directly to a .iwallet.sui, explicit external .sui, or @name!
  if (recipient && (!recipient.startsWith('0x') || recipient.toLowerCase().endsWith('.sui'))) {
    const cleanLower = recipient.toLowerCase();
    const isExplicitExternalSui =
      !recipient.startsWith('@') &&
      cleanLower.endsWith('.sui') &&
      !cleanLower.endsWith(`.${PLATFORM_SUINS_PARENT_DOMAIN}`);
    const resolved = isExplicitExternalSui
      ? await resolveExternalSuiNSName(recipient)
      : await resolveSuiNSName(recipient);
    if (!resolved.found || !resolved.targetAddress) {
      throw new Error(
        isExplicitExternalSui
          ? `EXTERNAL_SUINS_NOT_FOUND: External SuiNS domain "${resolved.name}" is not registered or has no target address on Sui Testnet.`
          : `SuiNS domain "${resolved.name}" is not registered or has no target address on Sui Testnet.`
      );
    }
    resolvedSuinsRecipient = resolved.name;
    recipient = resolved.targetAddress;
  }

  recipient = normalizeAndValidateSuiAddress(recipient);

  const resolvedAmount =
    params.amount ??
    (params.amountInBaseUnits === undefined
      ? await resolvedAssetDefaultAmount(params.asset)
      : undefined);

  const agent = await resolveIWalletAgent(params.agentName);
  if (agent.identity_id && recipient.toLowerCase() === agent.identity_id.toLowerCase()) {
    throw new Error(
      'INVALID_RECIPIENT_ADDRESS: Recipient cannot be your own iWallet vault address.'
    );
  }
  let effectiveClientProof = params.clientProof;
  if (!effectiveClientProof && getAgentCustodyMode(agent) === 'user-machine') {
    const localMachineProof = await tryProveIntentViaLocalMachineSigner({
      agentName: agent.name,
      asset: params.asset,
      amount: resolvedAmount,
      amountInBaseUnits: params.amountInBaseUnits,
      recipientAddress: recipient,
      recipientSuinsName: resolvedSuinsRecipient || undefined,
      autoAllowlist: params.autoAllowlist,
    });
    if (localMachineProof) {
      effectiveClientProof = localMachineProof;
    } else {
      return prepareZkIntentForAction({
        action: 'send_asset',
        agentName: agent.name,
        asset: params.asset,
        amount: resolvedAmount,
        amountInBaseUnits: params.amountInBaseUnits,
        recipientAddress: recipient,
        recipientSuinsName: resolvedSuinsRecipient || undefined,
        autoAllowlist: params.autoAllowlist,
        actionPayload: {
          recipientAddress: recipient,
          recipientSuinsName: resolvedSuinsRecipient,
          ...(params.platformFeeService ? { platformFeeService: params.platformFeeService } : {}),
          ...(params.platformFeePctOverride !== undefined
            ? { platformFeePctOverride: params.platformFeePctOverride }
            : {}),
        },
      });
    }
  }

  return withVaultMutationLock(agent.identity_id || agent.name, async () => {
    const tx = new Transaction();
    const isLikelySuiTransfer =
      !params.asset ||
      /^sui$/i.test(String(params.asset).trim()) ||
      /^0x0*2::sui::SUI$/i.test(String(params.asset).trim());
    const isLikelyGasTopUp =
      isLikelySuiTransfer && recipient.toLowerCase() === agentAddress.toLowerCase();
    const deferPrimaryUnstage = isLikelySuiTransfer && !isLikelyGasTopUp;
    const withdrawArgs = {
      agentName: agent.name,
      asset: params.asset,
      amount: resolvedAmount,
      amountInBaseUnits: params.amountInBaseUnits,
      recipientAddress: recipient,
      recipientSuinsName: resolvedSuinsRecipient || undefined,
      autoAllowlist: params.autoAllowlist,
      deferUnstage: deferPrimaryUnstage,
    };
    const {
      withdrawnCoin,
      identityId,
      resolvedAsset,
      resolvedBagKey,
      amountBase,
      divisor,
      nonce,
      intentHashBytes,
      targetHolding,
    } = effectiveClientProof
      ? await assembleIWalletZkWithdrawalWithClientProof(tx, {
          ...withdrawArgs,
          ...effectiveClientProof,
        })
      : await buildIWalletZkWithdrawalInTx(tx, withdrawArgs);

    const isSuiAsset = /^0x0*2::sui::SUI$/i.test(resolvedAsset.coinType);
    const isGasStationSuiTopUp =
      recipient.toLowerCase() === agentAddress.toLowerCase() && isSuiAsset;
    let platformFeeReceipt: PlatformFeeReceipt | null = null;
    if (isGasStationSuiTopUp) {
      appendGasStationSuiFunding(tx, withdrawnCoin);
    } else {
      const transferNotionalUsd = await resolveAssetNotionalUsd({
        symbol: resolvedAsset.symbol,
        coinType: resolvedAsset.coinType,
        amount: Number(amountBase) / divisor,
      });
      const feeSplit = appendSuiPlatformFeeSplit(tx, {
        coin: withdrawnCoin,
        grossRaw: amountBase,
        notionalUsd: transferNotionalUsd,
        fallbackTreasuryAddress: agentAddress,
        skipIfRecipientMatches: recipient,
        assetSymbol: resolvedAsset.symbol,
        decimals: resolvedAsset.decimals,
        service: params.platformFeeService ?? 'transfer',
        ...(params.platformFeePctOverride !== undefined
          ? { feePctOverride: params.platformFeePctOverride }
          : {}),
        reference: resolvedSuinsRecipient || recipient,
      });
      platformFeeReceipt = feeSplit.receipt;
      appendTransferFragment(tx, { withdrawnCoin, recipientAddress: recipient });
    }

    let gasBudgetOverride: bigint | undefined;
    if (!isGasStationSuiTopUp) {
      const reimb = await tryAppendVaultGasReimbursementToTx(tx, {
        agentName: agent.name,
        identityId,
        reservedSuiMist: isSuiAsset ? amountBase : 0n,
        alreadyStagedSuiInTx: deferPrimaryUnstage && isSuiAsset,
        stagedSuiBagKey: resolvedBagKey,
        vaultSuiBalanceMist: isSuiAsset ? targetHolding.totalRaw : undefined,
        actionLabel: 'send_asset',
      });
      gasBudgetOverride = reimb.recommendedBudgetMist;
    }

    const res = await sponsorAndSignTransaction(tx, {
      include: {
        effects: true,
        events: true,
      },
      ...(gasBudgetOverride ? { gasBudgetMist: gasBudgetOverride } : {}),
    });

    if (res.$kind === 'FailedTransaction') {
      throw new Error(
        `iWallet ZK withdrawal failed on-chain: ${res.FailedTransaction.status.error?.message} (Vault available: ${targetHolding.totalRaw} base units)`
      );
    }

    await client.waitForTransaction({ result: res });
    const digest = res.Transaction.digest;
    const explorerUrl = `${SUI_EXPLORER_BASE_URL}/tx/${digest}`;
    const humanFormatted = `${(Number(amountBase) / divisor).toFixed(4).replace(/\.?0+$/, '')} ${resolvedAsset.symbol}`;

    await recordAssetTransferIfMissing({
      direction: 'SEND',
      assetSymbol: resolvedAsset.symbol,
      coinType: resolvedAsset.coinType,
      amountFormatted: humanFormatted,
      amountRaw: amountBase,
      senderAddress: identityId,
      recipientAddress: recipient,
      txDigest: digest,
      policyObjectId: identityId,
    });

    await recordVaultTransaction({
      txDigest: digest,
      identityId,
      userAddress: agent.owner_address || currentUser()?.address || null,
      userGmail: agent.authorized_gmail || currentUser()?.gmail || null,
      protocol: 'iwallet',
      action: 'send',
      category: 'transfer',
      direction: 'OUT',
      assetSymbol: resolvedAsset.symbol,
      coinType: resolvedAsset.coinType,
      amountRaw: amountBase,
      amountFormatted: humanFormatted,
      counterpartyAddress: recipient,
      counterpartyHandle: resolvedSuinsRecipient,
      summary: `Sent ${humanFormatted} to ${resolvedSuinsRecipient || `${recipient.slice(0, 10)}...`}`,
      metadata: {
        agentName: agent.name,
        suinsName: agent.suins_name || null,
        nonceHex: '0x' + Buffer.from(nonce).toString('hex'),
      },
    });

    if (platformFeeReceipt) {
      platformFeeReceipt = recordPlatformFeeEvent(platformFeeReceipt, { txDigest: digest });
    }

    return {
      status: 'success' as const,
      action: 'withdraw_with_proof_v2',
      agent: agent.name,
      suinsName: agent.suins_name || null,
      identityId,
      identityHashHex: agent.identity_hash_hex,
      intentHashHex: '0x' + Buffer.from(intentHashBytes).toString('hex'),
      nonceHex: '0x' + Buffer.from(nonce).toString('hex'),
      digest,
      explorerUrl,
      suiscanUrl: explorerUrl,
      direction: 'SEND' as const,
      assetSymbol: resolvedAsset.symbol,
      coinType: resolvedAsset.coinType,
      amount: Number(amountBase),
      amountRaw: amountBase.toString(),
      amountFormatted: humanFormatted,
      senderAddress: identityId,
      recipientAddress: recipient,
      recipientSuinsName: resolvedSuinsRecipient,
      recipient,
      policyObjectId: identityId,
      ...(platformFeeReceipt ? { platformFee: platformFeeReceipt } : {}),
    };
  });
}

async function resolvedAssetDefaultAmount(asset?: string): Promise<number> {
  const sym = (await resolveIWalletCoinType(asset || 'SUI')).symbol;
  return sym === 'USDC' ? 1 : 0.01;
}

// ============================================================================
// SUINS INTEGRATION FOR IIDENTITYV2 IWALLET SHARED VAULTS
// ============================================================================

export function normalizeSuiNSDomainInput(rawName: string): string {
  const clean = rawName
    .trim()
    .toLowerCase()
    .replace(/^@/, '')
    .replace(/_/g, '-');
  if (clean.endsWith('.sui')) return clean;
  if (clean.endsWith('.iwallet')) return `${clean}.sui`;
  if (!clean.includes('.')) {
    return `${clean}.${PLATFORM_SUINS_PARENT_DOMAIN}`;
  }
  return `${clean}.sui`;
}

/**
 * Distinguishes an unregistered SuiNS domain on Sui Testnet (`not_found`) from a live record
 * (`found`) or an RPC/network outage (`rpc_error`) so availability checks fail closed.
 */
export async function inspectSuiNSRecordOnChainStrict(domain: string): Promise<{
  status: 'found' | 'not_found' | 'rpc_error';
  name: string;
  targetAddress: string | null;
  nftId: string | null;
  expirationTimestampMs: number | null;
  isUnexpiredNodeNft: boolean;
  isIWalletVault: boolean;
  ownerAddress: string | null;
  error?: string;
}> {
  const suinsClient = getSuinsExtendedClient();
  const normalized = domain.trim().toLowerCase();
  const isNotFoundErr = (err: unknown): boolean => {
    const anyErr = err as any;
    const msg = String(anyErr?.message || err || '').toLowerCase();
    return (
      anyErr?.code === 'notExists' ||
      anyErr?.cause?.code === 5 ||
      msg.includes('not found') ||
      msg.includes('not registered') ||
      msg.includes('does not exist')
    );
  };

  let record: any = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      record = await suinsClient.suins.getNameRecord(normalized);
      break;
    } catch (err) {
      if (isNotFoundErr(err)) {
        record = null;
        break;
      }
      if (attempt === 1) {
        return {
          status: 'rpc_error',
          name: normalized,
          targetAddress: null,
          nftId: null,
          expirationTimestampMs: null,
          isUnexpiredNodeNft: false,
          isIWalletVault: false,
          ownerAddress: null,
          error: err instanceof Error ? err.message : String(err),
        };
      }
      await new Promise((r) => setTimeout(r, 150));
    }
  }

  if (!record) {
    return {
      status: 'not_found',
      name: normalized,
      targetAddress: null,
      nftId: null,
      expirationTimestampMs: null,
      isUnexpiredNodeNft: false,
      isIWalletVault: false,
      ownerAddress: null,
    };
  }

  const targetAddress = record.targetAddress ? String(record.targetAddress).trim() : null;
  const nftId = record.nftId ? String(record.nftId).trim() : null;
  const expirationTimestampMs = record.expirationTimestampMs
    ? Number(record.expirationTimestampMs)
    : null;
  const isUnexpiredNodeNft = Boolean(
    nftId && expirationTimestampMs && expirationTimestampMs > Date.now()
  );

  let isIWalletVault = false;
  let ownerAddress: string | null = null;
  if (targetAddress && targetAddress.startsWith('0x') && !/^0x0+$/.test(targetAddress)) {
    const objRes = await client
      .getObject({ objectId: targetAddress, include: { json: true } })
      .catch(() => null);
    if (objRes?.object && isMatchingIWalletObjectType(objRes.object.type)) {
      isIWalletVault = true;
      const jsonObj = (objRes.object.json as Record<string, any>) || {};
      ownerAddress = typeof jsonObj.owner === 'string' ? jsonObj.owner : null;
    }
  }

  return {
    status: 'found',
    name: record.name || normalized,
    targetAddress,
    nftId,
    expirationTimestampMs,
    isUnexpiredNodeNft,
    isIWalletVault,
    ownerAddress,
  };
}

/**
 * Resolves a `.iwallet.sui` SuiNS subdomain on Sui Testnet to its target `0x...` address
 * and checks whether that target address is an `IIdentityV2` iWallet shared vault.
 *
 * By default (`allowExternalSuiFallback = false`), bare names ("Michael"), `@handles` ("@michael"),
 * and `.sui` names ("michael.sui") strictly check `<label>.iwallet.sui` ONLY and NEVER fall back
 * to unrelated public `<label>.sui` domains. Pass `{ allowExternalSuiFallback: true }` only when
 * sweeping assets out of a closing vault to an external `.sui` wallet.
 */
export async function resolveSuiNSName(
  rawName: string,
  options?: { allowExternalSuiFallback?: boolean }
): Promise<{
  found: boolean;
  name: string;
  targetAddress: string | null;
  nftId: string | null;
  expirationTimestampMs: number | null;
  isIWalletVault: boolean;
  agentName: string | null;
  identityId: string | null;
  ownerAddress: string | null;
}> {
  const suinsClient = getSuinsExtendedClient();
  const allowExternalSuiFallback = Boolean(options?.allowExternalSuiFallback);
  const cleaned = rawName.trim().toLowerCase().replace(/^@+/, '').replace(/_/g, '-');
  const suffix = `.${PLATFORM_SUINS_PARENT_DOMAIN}`;
  let normalized: string;
  let subCandidate: string;
  if (cleaned.endsWith(suffix)) {
    normalized = cleaned;
    subCandidate = cleaned;
  } else if (cleaned.endsWith('.sui') && !cleaned.slice(0, -4).includes('.')) {
    const label = deriveDefaultSuiNSLabelForAgent(cleaned);
    normalized = `${label}${suffix}`;
    subCandidate = allowExternalSuiFallback ? `${label}.sui` : normalized;
  } else if (!cleaned.includes('.')) {
    const label = deriveDefaultSuiNSLabelForAgent(cleaned);
    normalized = `${label}${suffix}`;
    subCandidate = allowExternalSuiFallback ? `${label}.sui` : normalized;
  } else if (allowExternalSuiFallback) {
    normalized = normalizeSuiNSDomainInput(cleaned);
    subCandidate = `${deriveDefaultSuiNSLabelForAgent(cleaned)}${suffix}`;
  } else {
    const label = deriveDefaultSuiNSLabelForAgent(cleaned);
    normalized = `${label}${suffix}`;
    subCandidate = normalized;
  }

  let record: any = null;
  let resolvedDomainName = normalized;

  const getRecordSafe = async (domain: string): Promise<any> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await suinsClient.suins.getNameRecord(domain);
      } catch (err) {
        if (attempt === 1) throw err;
        await new Promise((r) => setTimeout(r, 150));
      }
    }
    return null;
  };

  try {
    record = await getRecordSafe(normalized);
  } catch {
    record = null;
  }

  // If not found under `normalized` and `subCandidate` (`<username>.iwallet.sui`) differs, try `<username>.iwallet.sui`
  if ((!record || !record.targetAddress) && subCandidate !== normalized) {
    try {
      const subRec = await getRecordSafe(subCandidate);
      if (subRec && subRec.targetAddress) {
        record = subRec;
        resolvedDomainName = subCandidate;
      }
    } catch {
      // ignore
    }
  }

  if (!record || !record.targetAddress) {
    return {
      found: false,
      name: resolvedDomainName,
      targetAddress: null,
      nftId: record?.nftId || null,
      expirationTimestampMs: record?.expirationTimestampMs || null,
      isIWalletVault: false,
      agentName: null,
      identityId: null,
      ownerAddress: null,
    };
  }

  const targetAddr = String(record.targetAddress).trim();
  let isIWalletVault = false;
  let vaultAgentName: string | null = null;
  let vaultOwner: string | null = null;
  let resolvedIdentityId: string | null = null;

  const objRes = await client
    .getObject({ objectId: targetAddr, include: { json: true } })
    .catch(() => null);
  if (objRes?.object && isMatchingIWalletObjectType(objRes.object.type)) {
    isIWalletVault = true;
    resolvedIdentityId = objRes.object.objectId || targetAddr;
    const jsonObj = (objRes.object.json as Record<string, any>) || {};
    vaultAgentName = typeof jsonObj.name === 'string' ? jsonObj.name : null;
    vaultOwner = typeof jsonObj.owner === 'string' ? jsonObj.owner : null;
  }

  return {
    found: true,
    name: record.name || resolvedDomainName,
    targetAddress: targetAddr,
    nftId: record.nftId || null,
    expirationTimestampMs: record.expirationTimestampMs || null,
    isIWalletVault,
    agentName: vaultAgentName,
    identityId: resolvedIdentityId,
    ownerAddress: vaultOwner,
  };
}

/**
 * Normalizes and strictly validates a Sui `0x...` address (16..64 hex characters left-padded to
 * 64 hex via `normalizeSuiAddress`), rejecting malformed hex and the zero address.
 */
export function normalizeAndValidateSuiAddress(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!/^0x[0-9a-f]{16,64}$/i.test(trimmed)) {
    throw new Error(
      `INVALID_RECIPIENT_ADDRESS: "${trimmed || '(empty)'}" is not a valid 0x Sui address (expected 64 hex characters after 0x).`
    );
  }
  const normalized = normalizeSuiAddress(trimmed.toLowerCase()).toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(normalized) || /^0x0+$/.test(normalized)) {
    throw new Error('INVALID_RECIPIENT_ADDRESS: Recipient cannot be the zero Sui address.');
  }
  return normalized;
}

/**
 * Checks on Sui Testnet whether a validated `0x...` address is an on-platform `IIdentityV2` vault
 * or an external Sui wallet/account.
 */
export async function inspectSuiAddressOnChain(rawAddress: string): Promise<{
  address: string;
  isIWalletVault: boolean;
  agentName: string | null;
  identityId: string | null;
  ownerAddress: string | null;
}> {
  const address = normalizeAndValidateSuiAddress(rawAddress);
  const objRes = await client
    .getObject({ objectId: address, include: { json: true } })
    .catch(() => null);
  if (objRes?.object && isMatchingIWalletObjectType(objRes.object.type)) {
    const jsonObj = (objRes.object.json as Record<string, any>) || {};
    return {
      address,
      isIWalletVault: true,
      agentName: typeof jsonObj.name === 'string' ? jsonObj.name : null,
      identityId: (objRes.object.objectId || address).toLowerCase(),
      ownerAddress: typeof jsonObj.owner === 'string' ? jsonObj.owner.toLowerCase() : null,
    };
  }
  return {
    address,
    isIWalletVault: false,
    agentName: null,
    identityId: null,
    ownerAddress: null,
  };
}

/**
 * Resolves an explicit external public `.sui` SuiNS domain (e.g. `alice.sui`, NOT `.iwallet.sui`
 * and NOT a bare `@handle`) directly on Sui Testnet without rewriting it to `.iwallet.sui`.
 */
export async function resolveExternalSuiNSName(rawDomain: string): Promise<{
  found: boolean;
  name: string;
  targetAddress: string | null;
  nftId: string | null;
  expirationTimestampMs: number | null;
  isIWalletVault: boolean;
  agentName: string | null;
  identityId: string | null;
  ownerAddress: string | null;
}> {
  const trimmed = String(rawDomain || '').trim();
  const cleaned = trimmed.toLowerCase();
  const platformSuffix = `.${PLATFORM_SUINS_PARENT_DOMAIN}`;
  if (
    !cleaned ||
    trimmed.startsWith('@') ||
    !cleaned.endsWith('.sui') ||
    cleaned.endsWith(platformSuffix) ||
    !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.sui$/.test(cleaned)
  ) {
    return {
      found: false,
      name: cleaned,
      targetAddress: null,
      nftId: null,
      expirationTimestampMs: null,
      isIWalletVault: false,
      agentName: null,
      identityId: null,
      ownerAddress: null,
    };
  }

  const suinsClient = getSuinsExtendedClient();
  let record: any = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      record = await suinsClient.suins.getNameRecord(cleaned);
      break;
    } catch {
      if (attempt === 0) await new Promise((r) => setTimeout(r, 150));
    }
  }

  if (!record || !record.targetAddress) {
    return {
      found: false,
      name: cleaned,
      targetAddress: null,
      nftId: record?.nftId || null,
      expirationTimestampMs: record?.expirationTimestampMs || null,
      isIWalletVault: false,
      agentName: null,
      identityId: null,
      ownerAddress: null,
    };
  }

  let targetAddr: string;
  try {
    targetAddr = normalizeAndValidateSuiAddress(String(record.targetAddress));
  } catch {
    return {
      found: false,
      name: record.name || cleaned,
      targetAddress: null,
      nftId: record?.nftId || null,
      expirationTimestampMs: record?.expirationTimestampMs || null,
      isIWalletVault: false,
      agentName: null,
      identityId: null,
      ownerAddress: null,
    };
  }

  const inspected = await inspectSuiAddressOnChain(targetAddr).catch(() => ({
    address: targetAddr,
    isIWalletVault: false,
    agentName: null,
    identityId: null,
    ownerAddress: null,
  }));

  return {
    found: true,
    name: String(record.name || cleaned).toLowerCase(),
    targetAddress: targetAddr,
    nftId: record.nftId || null,
    expirationTimestampMs: record.expirationTimestampMs || null,
    isIWalletVault: inspected.isIWalletVault,
    agentName: inspected.agentName,
    identityId: inspected.identityId,
    ownerAddress: inspected.ownerAddress,
  };
}

/**
 * Ensures the platform parent SuiNS domain (`SUINS_PARENT_DOMAIN`, default `iwallet.sui`)
 * is resolved on Sui Testnet and actually owned by `agentAddress` (SUI_PRIVATE_KEY Gas Station).
 */
export async function ensurePlatformParentSuiNS(): Promise<{
  domain: string;
  parentNftId: string;
  expirationTimestampMs: number;
  digest?: string;
}> {
  const suinsClient = getSuinsExtendedClient();
  let parentNftId = '';
  let expMs = Date.now() + 31536000000;

  try {
    const existingRec = await suinsClient.suins.getNameRecord(PLATFORM_SUINS_PARENT_DOMAIN);
    if (existingRec?.nftId) {
      parentNftId = existingRec.nftId;
      expMs = Number(existingRec.expirationTimestampMs || expMs);
    }
  } catch {
    // Fallback to env/DB below
  }

  if (!parentNftId) {
    parentNftId = (
      DEFAULT_IWALLET_SUINS_PARENT_NFT_ID ||
      (await getProtocolObjectId('iwallet_suins_parent_nft_id', ''))
    ).trim();
  }

  if (!parentNftId || !parentNftId.startsWith('0x')) {
    throw new Error(
      `Parent SuiNS domain ${PLATFORM_SUINS_PARENT_DOMAIN} NFT ID is missing. Configure SUINS_PARENT_NFT_ID in backend/.env.`
    );
  }

  const obj = await client.getObject({ objectId: parentNftId, include: { json: true } }).catch(() => null);
  if (!obj?.object) {
    throw new Error(
      `Parent SuiNS domain ${PLATFORM_SUINS_PARENT_DOMAIN} NFT (${parentNftId}) not found on Sui Testnet.`
    );
  }

  const rawOwner = (obj.object as any).owner;
  const ownerAddr = String(rawOwner?.AddressOwner || rawOwner?.address || '').trim().toLowerCase();
  if (!ownerAddr || ownerAddr !== agentAddress.toLowerCase()) {
    throw new Error(
      `SUINS_PARENT_NOT_OWNED: Parent domain "${PLATFORM_SUINS_PARENT_DOMAIN}" (${parentNftId}) is owned on-chain by ${ownerAddr || 'unknown'}, not Gas Station SUI_PRIVATE_KEY (${agentAddress}).`
    );
  }

  const jsonObj = (obj.object.json as Record<string, any>) || {};
  const finalExpMs = Number(
    jsonObj.expiration_timestamp_ms || jsonObj.fields?.expiration_timestamp_ms || expMs
  );

  await saveProtocolObjectId(
    'iwallet_suins_parent_nft_id',
    parentNftId,
    `SuinsRegistration NFT for ${PLATFORM_SUINS_PARENT_DOMAIN}`
  );

  return {
    domain: PLATFORM_SUINS_PARENT_DOMAIN,
    parentNftId,
    expirationTimestampMs: finalExpMs,
  };
}

export async function findOwnedSubdomainWrapperId(domainName: string): Promise<string | null> {
  const suinsClient = getSuinsExtendedClient();
  const subType = `${suinsClient.suins.config.packageIdV1}::subdomain_registration::SubDomainRegistration`;
  const wanted = domainName.trim().toLowerCase();
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const owned = await client
      .listOwnedObjects({
        owner: agentAddress,
        type: subType,
        cursor,
        include: { json: true },
      })
      .catch(() => ({ objects: [] as any[], hasNextPage: false, cursor: undefined }));
    for (const o of owned.objects || []) {
      const jsonObj = (o.json as Record<string, any>) || {};
      const nftObj = jsonObj.nft?.fields || jsonObj.nft || jsonObj;
      const dName = String(nftObj.domain_name || '').trim().toLowerCase();
      if (dName === wanted) {
        return o.objectId;
      }
    }
    if (!owned.hasNextPage || !owned.cursor) break;
    cursor = owned.cursor;
  }
  return null;
}

/**
 * Connects an agent's `IIdentityV2` shared object (`identityId`) to SuiNS on Sui Testnet:
 * - Creates/updates a leaf subdomain under `PLATFORM_SUINS_PARENT_DOMAIN` (`<agent>.iwallet.sui`)
 *   whose `targetAddress` points directly to the `IIdentityV2` shared object ID (`identityId`).
 * - Leaf subdomains require no separate unburnable NFT and can always be removed/reassigned
 *   on-chain by `agentAddress` (Gas Station, parent owner of `iwallet.sui`).
 */
export async function registerSuiNSForIWallet(params?: {
  suinsName?: string;
  agentName?: string;
  userAddress?: string;
  allowAutoSuffix?: boolean;
  agentRecord?: StoredIWalletAgent;
  persistAfterVerify?: boolean;
  rebindPreviousVaultId?: string;
  rebindPreviousOwnerAddress?: string;
}) {
  const suinsClient = getSuinsExtendedClient();
  const caller = currentUser();
  const connectedUser = caller?.address || params?.userAddress || '';
  const agent =
    params?.agentRecord || (await resolveIWalletAgent(params?.agentName || connectedUser || undefined));
  if (!agent.identity_id) {
    throw new Error(`iWallet agent "${agent.name}" does not have an on-chain IIdentityV2 object ID.`);
  }
  const identityId = agent.identity_id;

  const rawRequested = (params?.suinsName || agent.suins_name || agent.name).trim();
  const baseLabel = deriveDefaultSuiNSLabelForAgent(rawRequested);

  // Enforce Testnet -> Mainnet subdomain reservation table so reserved handles cannot be
  // claimed by another user via direct API calls, while original owners can mint them on Mainnet.
  const reservation = await getReservedSuinsSubname(baseLabel);
  let reservedForCaller = false;
  if (reservation) {
    const ownerCheck = isCallerReservedSuinsOwner(reservation, {
      userAddress: connectedUser || agent.owner_address,
      gmail: caller?.gmail || agent.authorized_gmail,
    });
    if (!ownerCheck) {
      throw new Error(
        `SUINS_NAME_RESERVED: "${baseLabel}.${PLATFORM_SUINS_PARENT_DOMAIN}" is reserved for an existing early user migrating to Sui Mainnet. Choose another unique name.`
      );
    }
    reservedForCaller = true;
  }

  // Ensure platform parent domain (`iwallet.sui`) exists and is owned by `gasStationAddress`
  const parentInfo = await ensurePlatformParentSuiNS();
  let label = baseLabel;
  let subDomain = `${label}.${PLATFORM_SUINS_PARENT_DOMAIN}`;
  let existingSub = await resolveSuiNSName(subDomain).catch(() => null);
  let ownedWrapperId = await findOwnedSubdomainWrapperId(subDomain).catch(() => null);

  let subAlreadyLinked =
    Boolean(existingSub?.found) &&
    existingSub?.targetAddress?.toLowerCase() === identityId.toLowerCase();

  // Enforce strict 1-to-1 subdomain uniqueness unless unclaimed zero-address leaf, owned by Gas Station,
  // or pointing to another IIdentityV2 owned by the same user (vault rotation / verified reserved domain re-bind).
  const ZERO_SUI_ADDR = '0x' + '0'.repeat(64);
  const callerAddrLower = connectedUser.trim().toLowerCase();
  const rebindPrevVaultLower = (params?.rebindPreviousVaultId || '').trim().toLowerCase();
  const rebindPrevOwnerLower = (params?.rebindPreviousOwnerAddress || '').trim().toLowerCase();
  const ownedBySameUserVault = Boolean(
    existingSub?.isIWalletVault &&
      (reservedForCaller ||
        (callerAddrLower && existingSub?.ownerAddress?.toLowerCase() === callerAddrLower) ||
        (rebindPrevVaultLower && existingSub?.targetAddress?.toLowerCase() === rebindPrevVaultLower) ||
        (rebindPrevOwnerLower && existingSub?.ownerAddress?.toLowerCase() === rebindPrevOwnerLower))
  );
  if (existingSub?.found && !subAlreadyLinked && !ownedWrapperId) {
    const isLeaf =
      !existingSub.nftId ||
      existingSub.nftId.toLowerCase() === parentInfo.parentNftId.toLowerCase() ||
      !existingSub.expirationTimestampMs ||
      Number(existingSub.expirationTimestampMs) === 0;
    const isZeroTargetLeaf =
      isLeaf &&
      (!existingSub.targetAddress || existingSub.targetAddress.toLowerCase() === ZERO_SUI_ADDR);
    if (!isZeroTargetLeaf && !(isLeaf && ownedBySameUserVault)) {
      if (!params?.allowAutoSuffix) {
        throw new Error(
          `SUINS_NAME_TAKEN: "${subDomain}" is already registered on Sui Testnet pointing to ${existingSub.targetAddress}. Choose another unique name.`
        );
      }
      label = `${baseLabel}-${identityId.slice(2, 6)}`;
      subDomain = `${label}.${PLATFORM_SUINS_PARENT_DOMAIN}`;
      existingSub = await resolveSuiNSName(subDomain).catch(() => null);
      ownedWrapperId = await findOwnedSubdomainWrapperId(subDomain).catch(() => null);
      subAlreadyLinked =
        Boolean(existingSub?.found) &&
        existingSub?.targetAddress?.toLowerCase() === identityId.toLowerCase();
      if (existingSub?.found && !subAlreadyLinked && !ownedWrapperId) {
        throw new Error(
          `SUINS_NAME_TAKEN: "${subDomain}" is also registered on Sui Testnet. Please choose a different unique name.`
        );
      }
    }
  }

  let txDigest = '';
  let registeredNftId = ownedWrapperId || '';

  if (!subAlreadyLinked) {
    const tx = new Transaction();
    const suinsTx = new SuinsTransaction(suinsClient.suins, tx);

    if (ownedWrapperId) {
      suinsTx.setTargetAddress({
        nft: ownedWrapperId,
        address: identityId,
        isSubname: true,
      });
    } else {
      if (existingSub?.found) {
        suinsTx.removeLeafSubName({
          parentNft: parentInfo.parentNftId,
          name: subDomain,
        });
      }
      suinsTx.createLeafSubName({
        parentNft: parentInfo.parentNftId,
        name: subDomain,
        targetAddress: identityId,
      });
    }

    attachIWalletTraceLink(tx, identityId, 'suins', 'register_subdomain', subDomain);

    const res = await sponsorAndSignTransaction(tx, {
      include: { effects: true, objectTypes: true },
    });
    if (res.$kind === 'FailedTransaction') {
      throw new Error(
        `SuiNS subdomain registration failed on-chain: ${res.FailedTransaction.status.error?.message}`
      );
    }
    await client.waitForTransaction({ result: res });
    txDigest = res.Transaction.digest;

    const objectTypes = res.Transaction.objectTypes || {};
    for (const change of res.Transaction.effects.changedObjects || []) {
      const t = objectTypes[change.objectId] || '';
      if (change.idOperation === 'Created' && t.toLowerCase().includes('subdomainregistration')) {
        registeredNftId = change.objectId;
      }
    }
  }

  if (!registeredNftId && ownedWrapperId) {
    registeredNftId = ownedWrapperId;
  }

  const activeSuinsName = subDomain;
  // Strictly confirm on-chain resolution before persisting any username metadata
  const verifiedSub = await resolveSuiNSName(activeSuinsName).catch(() => null);
  if (
    !verifiedSub?.found ||
    !verifiedSub.targetAddress ||
    verifiedSub.targetAddress.toLowerCase() !== identityId.toLowerCase()
  ) {
    throw new Error(
      `SUINS_ONCHAIN_VERIFICATION_FAILED: "${activeSuinsName}" could not be verified on-chain pointing to IIdentityV2 (${identityId}).`
    );
  }

  if (registeredNftId) {
    await saveProtocolObjectId(
      `iwallet_suins_nft_${agent.name}`,
      registeredNftId,
      `SubDomainRegistration NFT for ${activeSuinsName}`
    );
  }
  if (txDigest) {
    await saveProtocolObjectId(
      `iwallet_suins_tx_${agent.name}`,
      txDigest,
      `SuiNS registration tx for ${activeSuinsName}`
    );
    await recordVaultTransaction({
      txDigest,
      identityId,
      userAddress: agent.owner_address || connectedUser || null,
      userGmail: agent.authorized_gmail || caller?.gmail || null,
      protocol: 'suins',
      action: 'register_suins',
      category: 'identity',
      direction: 'SELF',
      counterpartyHandle: activeSuinsName,
      summary: `Registered SuiNS subdomain ${activeSuinsName} -> ${identityId.slice(0, 10)}...`,
      metadata: { agentName: agent.name, suinsName: activeSuinsName, nftId: registeredNftId || null },
    });
  }

  if (params?.persistAfterVerify !== false) {
    const updatedAgent: StoredIWalletAgent = {
      ...agent,
      suins_name: activeSuinsName,
      suins_subname: subDomain,
      suins_nft_id: registeredNftId || agent.suins_nft_id,
    };
    saveIWalletAgent(updatedAgent);

    await saveIWalletUserAgentToDb({
      userAddress: agent.owner_address || connectedUser || agentAddress,
      agentName: agent.name,
      identityId,
      identityHashHex: agent.identity_hash_hex,
      budgetCapMist: agent.policy?.budget_cap || '500000000',
      suinsName: activeSuinsName,
      txDigest: txDigest || undefined,
    });
  }

  const { invalidatePlatformUsersCache } = await import('./suins_match.js');
  invalidatePlatformUsersCache();

  if (SUI_NETWORK === 'mainnet' && reservation) {
    await markReservedSuinsSubnameClaimed({
      label,
      txDigest: txDigest || null,
      targetAddress: identityId,
    });
  }

  const suiNetLabel = SUI_NETWORK === 'mainnet' ? 'Sui Mainnet' : 'Sui Testnet';
  const explorerUrl = registeredNftId
    ? `${SUI_EXPLORER_BASE_URL}/object/${registeredNftId}`
    : txDigest
    ? `${SUI_EXPLORER_BASE_URL}/tx/${txDigest}`
    : `${SUI_EXPLORER_BASE_URL}/object/${identityId}`;

  return {
    status: 'success' as const,
    action: 'register_iwallet_suins',
    agentName: agent.name,
    identityId,
    iwalletAddress: identityId,
    suinsName: activeSuinsName,
    suinsSubname: subDomain,
    nftId: registeredNftId || null,
    targetAddress: identityId,
    digest: txDigest || parentInfo?.digest || '',
    explorerUrl,
    suiscanUrl: explorerUrl,
    suiscanTxUrl: txDigest ? `${SUI_EXPLORER_BASE_URL}/tx/${txDigest}` : null,
    alreadyLinked: !txDigest,
    message: `Connected iWallet (${identityId}) to SuiNS subdomain "${activeSuinsName}" on ${suiNetLabel}. You can now fund your iWallet simply by sending SUI, USDC, or any token to "${activeSuinsName}"!`,
  };
}

/**
 * Provisions a new on-chain IIdentityV2 vault (`prototype::create_iidentity_for_owner_v2`)
 * whose non-custodial `owner` is strictly set to the user's Passkey Sui address (`userAddress`).
 * When `clientCommitment` is provided (user-machine Poseidon custody), NO secrets leave the user's device;
 * only public `{ identityHashLE, identityHashHex, vkBytesHex }` are received by the backend.
 */
export async function provisionNewIWalletAgent(options: {
  name?: string;
  suinsName?: string;
  agentCallName?: string;
  agentPronunciation?: string;
  allowAutoSuffix?: boolean;
  userAddress?: string;
  authorizedGmail?: string;
  budgetCapMist?: string | number | bigint;
  allowRecipients?: string[];
  /** V8 default-seeded cap-exempt trusted addresses (defaults to `[gasStationAddress]`, removable anytime by Passkey owner). */
  trustedRecipients?: string[];
  seedDefaultTrustedRecipients?: boolean;
  expirationHours?: number;
  forceNew?: boolean;
  allowVerifiedPasskeyRebind?: boolean;
  rebindPreviousVaultId?: string;
  rebindPreviousOwnerAddress?: string;
  clientCommitment?: {
    identityHashHex: string;
    identityHashDec?: string;
    identityHashLeHex: string;
    vkBytesHex?: string;
  };
  sealedCredentials?: SealedBlob | null;
}) {
  const caller = requireUser();
  const ZERO_ADDR = '0x' + '0'.repeat(64);
  const requestedOwner = (options.userAddress || caller.address || '').trim().toLowerCase();

  if (
    !options.allowVerifiedPasskeyRebind &&
    caller.address &&
    caller.address.startsWith('0x') &&
    requestedOwner &&
    requestedOwner !== caller.address.toLowerCase() &&
    requestedOwner !== (caller.agentId || '').toLowerCase()
  ) {
    throw new Error('Forbidden: you can only provision an Agent iWallet for your own authenticated account.');
  }
  if (options.authorizedGmail && caller.gmail && options.authorizedGmail.trim().toLowerCase() !== caller.gmail) {
    throw new Error('Forbidden: authorizedGmail must match your authenticated Google account.');
  }

  const userOwner = requestedOwner;
  if (
    !/^0x[0-9a-f]{64}$/.test(userOwner) ||
    userOwner === ZERO_ADDR ||
    userOwner === agentAddress.toLowerCase()
  ) {
    throw new Error(
      'PASSKEY_OWNER_REQUIRED: Create your Passkey profile first so your Passkey Sui address (not the agent/relayer) is assigned as IIdentityV2.owner on-chain.'
    );
  }

  const cleanGmail = (options.authorizedGmail || caller.gmail || '').trim().toLowerCase() || undefined;
  const requestedSuins = (options.suinsName || '').trim().toLowerCase() || undefined;
  const suffix = `.${PLATFORM_SUINS_PARENT_DOMAIN}`;

  // If no custom name was requested and not rotating (`forceNew`), check existing vault unless upgrading from legacy server custody
  if (!options.name?.trim() && !options.forceNew) {
    const existingOnChain =
      (await fetchOnChainIWalletForAddress(userOwner)) ||
      (cleanGmail ? await fetchOnChainIWalletForAddress(cleanGmail) : null);
    const matchesClientCommitment =
      !options.clientCommitment ||
      (existingOnChain?.identityHashHex || '').toLowerCase() ===
        options.clientCommitment.identityHashHex.toLowerCase();
    const existingCustody = getAgentCustodyMode(existingOnChain?.storedAgent);

    if (
      existingOnChain &&
      existingOnChain.identityId &&
      existingOnChain.owner?.toLowerCase() === userOwner &&
      matchesClientCommitment &&
      (!options.clientCommitment || isPasskeyManagedCustodyMode(existingCustody))
    ) {
      const suinsRes = await registerSuiNSForIWallet({
        suinsName: requestedSuins || existingOnChain.storedAgent?.suins_name || existingOnChain.name,
        agentName: existingOnChain.name,
        userAddress: userOwner,
        allowAutoSuffix: Boolean(options.allowAutoSuffix),
      });
      const storedSuins = existingOnChain.storedAgent?.suins_name?.endsWith(suffix)
        ? existingOnChain.storedAgent.suins_name
        : null;
      const suinsName = suinsRes.suinsName || storedSuins || null;

      const effectiveOwner =
        existingOnChain.owner && existingOnChain.owner.toLowerCase() !== agentAddress.toLowerCase()
          ? existingOnChain.owner.toLowerCase()
          : userOwner;

      if (existingOnChain.storedAgent) {
        saveIWalletAgent({
          ...existingOnChain.storedAgent,
          owner_address: effectiveOwner,
          authorized_gmail: cleanGmail || existingOnChain.storedAgent.authorized_gmail,
          ...(options.sealedCredentials
            ? {
                sealed_credentials: options.sealedCredentials,
                custody_mode: 'agent-seal' as WalletCustodyMode,
              }
            : {}),
          suins_name: suinsName || undefined,
          suins_subname: suinsName || undefined,
          suins_nft_id: suinsRes.nftId || existingOnChain.storedAgent.suins_nft_id,
        });
      }

      await saveIWalletUserAgentToDb({
        userAddress: effectiveOwner,
        agentName: existingOnChain.name,
        identityId: existingOnChain.identityId,
        identityHashHex: existingOnChain.identityHashHex,
        identityHashDec: existingOnChain.storedAgent?.identity_hash || null,
        identityHashLe: existingOnChain.storedAgent?.identity_hash_le || null,
        budgetCapMist: existingOnChain.activePolicy?.budgetCapMist || '500000000',
        suinsName,
        authorizedGmail: cleanGmail,
        agentCallName: options.agentCallName,
        agentPronunciation: options.agentPronunciation,
        ...(options.sealedCredentials
          ? { sealedCredentialsJson: JSON.stringify(options.sealedCredentials) }
          : {}),
      });
      await saveProtocolObjectId(
        `active_iwallet_agent_${effectiveOwner}`,
        existingOnChain.name,
        `Active unique iWallet for ${effectiveOwner}`
      );
      return {
        agentName: existingOnChain.name,
        suinsName,
        suinsSubname: suinsRes.suinsSubname || suinsName || null,
        suinsNftId: suinsRes.nftId || null,
        suinsDigest: suinsRes.digest || '',
        custodyMode: options.sealedCredentials?.ciphertext ? 'agent-seal' : existingCustody,
        userAddress: effectiveOwner,
        owner: effectiveOwner,
        authorizedGmail: cleanGmail || null,
        identityId: existingOnChain.identityId,
        identityHashHex: existingOnChain.identityHashHex,
        createDigest: suinsRes.digest || '',
        policyDigest: '',
        budgetCapMist: existingOnChain.activePolicy?.budgetCapMist || '500000000',
        allowRecipients: existingOnChain.activePolicy?.allowRecipients || [],
        expirationMs: existingOnChain.activePolicy?.expirationMs || Date.now() + 365 * 86400 * 1000,
        alreadyExisted: true,
      };
    }
  }

  const unifiedBase = (options.name || requestedSuins || options.agentCallName || '').trim();
  const rawName = (unifiedBase ? deriveDefaultSuiNSLabelForAgent(unifiedBase) : deriveDefaultBotNameForUser(userOwner)).trim();
  let name = rawName.replace(/[^a-zA-Z0-9_-]/g, '_').toLowerCase();
  const addrClean = userOwner.replace(/^0x/, '');
  const addrTag = `${addrClean.slice(0, 6)}_${addrClean.slice(-4)}`;
  if (!name.endsWith(`_${addrTag}`)) {
    name = `${name}_${addrTag}`;
  }

  const cfgAgents = loadIWalletConfig().agents;
  const existing = cfgAgents[name];

  if (existing && existing.identity_id && hasValidLocalZkCredentials(existing)) {
    const isSameOwner =
      (existing.owner_address && existing.owner_address.toLowerCase() === userOwner) ||
      (cleanGmail && existing.authorized_gmail && existing.authorized_gmail.toLowerCase() === cleanGmail);
    const existingCustody = getAgentCustodyMode(existing);
    const matchesClientCommitment =
      !options.clientCommitment ||
      (existing.identity_hash_hex || '').toLowerCase() ===
        options.clientCommitment.identityHashHex.toLowerCase();

    if (
      isSameOwner &&
      !options.forceNew &&
      matchesClientCommitment &&
      (!options.clientCommitment || isPasskeyManagedCustodyMode(existingCustody))
    ) {
      const suinsRes = await registerSuiNSForIWallet({
        suinsName: requestedSuins || existing.suins_name || existing.name,
        agentName: existing.name,
        userAddress: userOwner,
        allowAutoSuffix: Boolean(options.allowAutoSuffix),
      });
      const storedSuins = existing.suins_name?.endsWith(suffix) ? existing.suins_name : null;
      const suinsName = suinsRes.suinsName || storedSuins || null;

      saveIWalletAgent({
        ...existing,
        owner_address: userOwner,
        authorized_gmail: cleanGmail || existing.authorized_gmail,
        suins_name: suinsName || undefined,
        suins_subname: suinsName || undefined,
        suins_nft_id: suinsRes.nftId || existing.suins_nft_id,
      });

      await saveIWalletUserAgentToDb({
        userAddress: userOwner,
        agentName: existing.name,
        identityId: existing.identity_id,
        identityHashHex: existing.identity_hash_hex,
        identityHashDec: existing.identity_hash,
        identityHashLe: existing.identity_hash_le,
        budgetCapMist: existing.policy?.budget_cap || '500000000',
        suinsName,
        authorizedGmail: cleanGmail || existing.authorized_gmail,
        agentCallName: options.agentCallName,
        agentPronunciation: options.agentPronunciation,
      });
      await saveProtocolObjectId(
        `active_iwallet_agent_${userOwner}`,
        existing.name,
        `Active unique iWallet for ${userOwner}`
      );
      return {
        agentName: existing.name,
        suinsName,
        suinsSubname: suinsRes.suinsSubname || suinsName || null,
        suinsNftId: suinsRes.nftId || null,
        suinsDigest: suinsRes.digest || '',
        custodyMode: existingCustody,
        userAddress: userOwner,
        owner: userOwner,
        authorizedGmail: cleanGmail || existing.authorized_gmail || null,
        identityId: existing.identity_id,
        identityHashHex: existing.identity_hash_hex,
        createDigest: suinsRes.digest || '',
        policyDigest: '',
        budgetCapMist: existing.policy?.budget_cap || '500000000',
        allowRecipients: existing.policy?.allow_recipients || [],
        expirationMs: existing.policy?.expiration_ms || Date.now() + 365 * 86400 * 1000,
        alreadyExisted: true,
      };
    } else {
      name = `${name}_${Date.now().toString(36).slice(-4)}`;
    }
  }

  // Fail-fast on SuiNS name collisions BEFORE minting a new IIdentityV2 on-chain (fail-closed)
  if (!options.allowAutoSuffix) {
    const preLabel = deriveDefaultSuiNSLabelForAgent(requestedSuins || options.agentCallName || name);
    const preSubDomain = `${preLabel}.${PLATFORM_SUINS_PARENT_DOMAIN}`;
    const preState = await inspectSuiNSRecordOnChainStrict(preSubDomain);
    if (preState.status === 'rpc_error') {
      throw new Error(
        `Unable to verify "${preSubDomain}" availability on Sui Testnet right now. Please retry in a moment.`
      );
    }
    const preTargetLower = (preState.targetAddress || '').trim().toLowerCase();
    const preHasTarget = Boolean(preTargetLower && preTargetLower !== ZERO_ADDR);
    const preOwnedByCaller = Boolean(
      preHasTarget &&
        preState.isIWalletVault &&
        preState.ownerAddress?.toLowerCase() === userOwner.toLowerCase()
    );
    if (preState.status === 'found' && !preOwnedByCaller) {
      if (preHasTarget) {
        throw new Error(
          `SUINS_NAME_TAKEN: "${preSubDomain}" is already registered on Sui Testnet. Please choose another unique name.`
        );
      }
      if (preState.isUnexpiredNodeNft) {
        const ownedWrapperId = await findOwnedSubdomainWrapperId(preSubDomain).catch(() => null);
        if (!ownedWrapperId) {
          throw new Error(
            `SUINS_NAME_TAKEN: "${preSubDomain}" holds an active node NFT on Sui Testnet. Please choose another unique name.`
          );
        }
      }
    }
  }

  const budgetCap = BigInt(options.budgetCapMist || 500_000_000n);
  const allowRecipients = (options.allowRecipients || []).filter((r) => /^0x[0-9a-fA-F]{64}$/.test(r));
  const expirationMs = Date.now() + (options.expirationHours || 24 * 365) * 3600 * 1000;

  const emptyField: EncryptedField = { ciphertext: '', iv: '', tag: '' };
  let identityHashDec = '';
  let identityHashHex = '';
  let identityHashLE: Uint8Array;
  let kdfSalt = '';
  let encSecret: { encrypted: EncryptedField; kdfSalt: string } = { encrypted: emptyField, kdfSalt: '' };
  let encSalt: { encrypted: EncryptedField } = { encrypted: emptyField };
  let encW: { encrypted: EncryptedField } = { encrypted: emptyField };
  let custodyMode: WalletCustodyMode = 'local-cli';

  if (options.clientCommitment) {
    // Passkey-owned vault: uses Mysten Seal autonomous MCP proving when sealedCredentials provided, else user-machine
    const leClean = options.clientCommitment.identityHashLeHex.replace(/^0x/i, '').trim();
    identityHashLE = Uint8Array.from(Buffer.from(leClean, 'hex'));
    if (identityHashLE.length !== 32) {
      throw new Error('Invalid client identityHashLeHex: expected 32-byte Poseidon hash in little-endian hex.');
    }
    identityHashHex = '0x' + Buffer.from(identityHashLE).toString('hex');
    identityHashDec = String(options.clientCommitment.identityHashDec || '');
    custodyMode = options.sealedCredentials?.ciphertext ? 'agent-seal' : 'user-machine';
  } else {
    // Local CLI/headless fallback (only when secrets intentionally live on the host CLI machine)
    const generated = await generatePoseidonIdentity();
    const masterPassword = getMasterPassword();
    encSecret = encryptData(generated.zk_secret, masterPassword);
    encSalt = encryptData(generated.salt, masterPassword, encSecret.kdfSalt);
    encW = encryptData(generated.w, masterPassword, encSecret.kdfSalt);
    kdfSalt = encSecret.kdfSalt;
    identityHashDec = generated.identityHashDec;
    identityHashHex = generated.identityHashHex;
    identityHashLE = generated.identityHashLE;
    custodyMode = 'local-cli';
  }

  let vkBytes: Uint8Array;
  if (options.clientCommitment?.vkBytesHex) {
    vkBytes = Uint8Array.from(
      Buffer.from(options.clientCommitment.vkBytesHex.replace(/^0x/i, ''), 'hex')
    );
    if (vkBytes.length < 200) {
      throw new Error('Invalid client vkBytesHex: expected Arkworks compressed BN254 verifying key bytes.');
    }
  } else {
    vkBytes = verificationKeyToBytes(CIRCUIT_VK_PATH);
  }

  // Atomic Gas-Station-sponsored Move call creating IIdentityV2 with owner = userOwner (Passkey),
  // active AgentPolicy + public identity_hash & pvk, and optional V8 default-seeded trusted recipients
  // (e.g. Gas Station, removable anytime by the Passkey owner).
  const seededTrustedRecipients = Array.from(
    new Set(
      [
        ...(options.seedDefaultTrustedRecipients !== false ? [agentAddress] : []),
        ...(Array.isArray(options.trustedRecipients) ? options.trustedRecipients : []),
      ]
        .map((a) => {
          try {
            const norm = normalizeSuiAddress(String(a || '').trim()).toLowerCase();
            return norm !== ZERO_ADDR ? norm : '';
          } catch {
            return '';
          }
        })
        .filter(Boolean)
    )
  );

  let res1: Awaited<ReturnType<typeof sponsorAndSignTransaction>>;
  if (isCleanVaultAbi()) {
    const tx1 = new Transaction();
    tx1.moveCall({
      target: `${IWALLET_PACKAGE_ID}::vault::create_vault`,
      arguments: [
        tx1.pure.string(name),
        tx1.pure.address(userOwner),
        tx1.pure.vector('u8', Array.from(identityHashLE)),
        tx1.pure.vector('u8', Array.from(vkBytes)),
        tx1.pure.u64(budgetCap),
        tx1.pure.u64(budgetCap), // 24h rolling daily_limit defaults to budgetCap
        tx1.pure.vector('address', allowRecipients),
        tx1.pure.vector('address', seededTrustedRecipients),
        tx1.pure.u64(BigInt(expirationMs)),
      ],
    });
    res1 = await sponsorAndSignTransaction(tx1, {
      include: { effects: true, objectTypes: true },
    });
    if (res1.$kind === 'FailedTransaction') {
      throw new Error(
        `vault::create_vault failed: ${res1.FailedTransaction.status.error?.message}`
      );
    }
  } else {
    try {
      const tx1 = new Transaction();
      tx1.moveCall({
        target: `${IWALLET_PACKAGE_ID}::prototype::create_iidentity_for_owner_v8`,
        arguments: [
          tx1.pure.string(name),
          tx1.pure.address(userOwner),
          tx1.pure.vector('u8', Array.from(identityHashLE)),
          tx1.pure.vector('u8', Array.from(vkBytes)),
          tx1.pure.u64(budgetCap),
          tx1.pure.vector('address', allowRecipients),
          tx1.pure.vector('address', seededTrustedRecipients),
          tx1.pure.u64(BigInt(expirationMs)),
        ],
      });
      res1 = await sponsorAndSignTransaction(tx1, {
        include: { effects: true, objectTypes: true },
      });
      if (res1.$kind === 'FailedTransaction') {
        throw new Error(
          `create_iidentity_for_owner_v8 failed: ${res1.FailedTransaction.status.error?.message}`
        );
      }
    } catch (v8Err: any) {
      const errMsg = String(v8Err?.message || v8Err || '');
      if (!/FunctionNotFound|could not find function|create_iidentity_for_owner_v8|LINKER_ERROR/i.test(errMsg)) {
        throw v8Err;
      }
      const tx1Fallback = new Transaction();
      tx1Fallback.moveCall({
        target: `${IWALLET_PACKAGE_ID}::prototype::create_iidentity_for_owner_v2`,
        arguments: [
          tx1Fallback.pure.string(name),
          tx1Fallback.pure.address(userOwner),
          tx1Fallback.pure.vector('u8', Array.from(identityHashLE)),
          tx1Fallback.pure.vector('u8', Array.from(vkBytes)),
          tx1Fallback.pure.u64(budgetCap),
          tx1Fallback.pure.vector('address', allowRecipients),
          tx1Fallback.pure.u64(BigInt(expirationMs)),
        ],
      });
      res1 = await sponsorAndSignTransaction(tx1Fallback, {
        include: { effects: true, objectTypes: true },
      });
      if (res1.$kind === 'FailedTransaction') {
        throw new Error(
          `create_iidentity_for_owner_v2 failed: ${res1.FailedTransaction.status.error?.message}`
        );
      }
    }
  }
  await client.waitForTransaction({ result: res1 });

  let identityId: string | undefined;
  const objectTypes = res1.Transaction.objectTypes || {};
  for (const change of res1.Transaction.effects.changedObjects) {
    const t = objectTypes[change.objectId];
    if (
      change.idOperation === 'Created' &&
      (t?.includes('::vault::Vault') || t?.includes('::prototype::IIdentityV2'))
    ) {
      identityId = change.objectId;
    }
  }
  if (!identityId) {
    throw new Error('Failed to extract created IIdentityV2 object ID');
  }

  const identityHashLeHex = Buffer.from(identityHashLE).toString('hex');

  const stored: StoredIWalletAgent = {
    name,
    owner_address: userOwner,
    authorized_gmail: cleanGmail,
    identity_id: identityId,
    identity_hash: identityHashDec,
    identity_hash_hex: identityHashHex,
    identity_hash_le: identityHashLeHex,
    kdf_salt: kdfSalt,
    encrypted_zk_secret: encSecret.encrypted,
    encrypted_salt: encSalt.encrypted,
    encrypted_w: encW.encrypted,
    ...(options.sealedCredentials ? { sealed_credentials: options.sealedCredentials } : {}),
    custody_mode: custodyMode,
    policy: {
      budget_cap: budgetCap.toString(),
      daily_limit: budgetCap.toString(),
      allow_recipients: allowRecipients,
      expiration_ms: expirationMs,
    },
    coin_type: SUI_COIN_TYPE,
    package_id: IWALLET_PACKAGE_ID,
    network: SUI_NETWORK,
    created_at: new Date().toISOString(),
  };

  // Register & verify SuiNS leaf subdomain `<label>.iwallet.sui` on-chain BEFORE saving any username
  const suinsRes = await registerSuiNSForIWallet({
    suinsName: requestedSuins || options.agentCallName || options.suinsName || name,
    agentName: name,
    userAddress: userOwner,
    allowAutoSuffix: Boolean(options.allowAutoSuffix),
    agentRecord: stored,
    persistAfterVerify: false,
    rebindPreviousVaultId: options.rebindPreviousVaultId,
    rebindPreviousOwnerAddress: options.rebindPreviousOwnerAddress,
  });
  const suinsName = suinsRes.suinsName || null;
  if (!suinsName) {
    throw new Error('SUINS_ONCHAIN_REQUIRED: Username must exist on-chain before saving.');
  }

  stored.suins_name = suinsName;
  stored.suins_subname = suinsName;
  stored.suins_nft_id = suinsRes.nftId || undefined;
  saveIWalletAgent(stored);

  await saveIWalletUserAgentToDb({
    userAddress: userOwner,
    agentName: name,
    identityId,
    identityHashHex,
    identityHashDec,
    identityHashLe: identityHashLeHex,
    budgetCapMist: budgetCap.toString(),
    suinsName,
    authorizedGmail: cleanGmail,
    agentCallName: options.agentCallName,
    agentPronunciation: options.agentPronunciation,
    sealedCredentialsJson: options.sealedCredentials
      ? JSON.stringify(options.sealedCredentials)
      : null,
    kdfSalt: kdfSalt || null,
    encryptedZkSecretJson: null,
    encryptedSaltJson: null,
    encryptedWJson: null,
    allowRecipientsJson: JSON.stringify(allowRecipients),
    expirationMs,
    txDigest: res1.Transaction.digest,
  });
  await saveProtocolObjectId(
    `active_iwallet_agent_${userOwner}`,
    name,
    `Active unique iWallet for ${userOwner}`
  );

  await recordVaultTransaction({
    txDigest: res1.Transaction.digest,
    identityId,
    userAddress: userOwner,
    userGmail: cleanGmail || null,
    protocol: 'iwallet',
    action: 'create_vault',
    category: 'account',
    direction: 'SELF',
    counterpartyHandle: suinsName,
    summary: `Created iWallet vault ${suinsName || name} (${identityId.slice(0, 10)}...)`,
    metadata: {
      agentName: name,
      suinsName,
      custodyMode,
      budgetCapMist: budgetCap.toString(),
    },
  });

  return {
    agentName: name,
    suinsName,
    suinsSubname: suinsRes.suinsSubname || suinsName || null,
    suinsNftId: suinsRes.nftId || null,
    suinsDigest: suinsRes.digest || '',
    custodyMode,
    userAddress: userOwner,
    owner: userOwner,
    authorizedGmail: cleanGmail || null,
    identityId,
    identityHashHex,
    createDigest: res1.Transaction.digest,
    policyDigest: res1.Transaction.digest,
    budgetCapMist: budgetCap.toString(),
    allowRecipients,
    expirationMs,
    alreadyExisted: false,
  };
}

/**
 * Verifies that `passkeyPublicKey` (base64 compressed 33-byte Secp256r1) derives `passkeyAddress`
 * under Sui's Passkey signature scheme and that a non-empty WebAuthn `passkeyCredentialId` is present.
 */
export function isVerifiedPasskeyBinding(params: {
  passkeyAddress?: string | null;
  passkeyPublicKey?: string | null;
  passkeyCredentialId?: string | null;
}): boolean {
  const addr = String(params.passkeyAddress || '').trim().toLowerCase();
  const pub = String(params.passkeyPublicKey || '').trim();
  const credId = String(params.passkeyCredentialId || '').trim();
  if (!/^0x[0-9a-f]{64}$/.test(addr) || !pub || !credId) return false;
  if (addr === agentAddress.toLowerCase()) return false;
  try {
    return new PasskeyPublicKey(pub).toSuiAddress().toLowerCase() === addr;
  } catch {
    return false;
  }
}

/**
 * Authenticates & provisions Google + Passkey User (`POST /api/onboard-user`):
 * 1. User authenticates via Google OAuth (`gmail`).
 * 2. User creates Passkey profile (`passkeyAddress` = `IIdentityV2.owner`) and Poseidon secret ON THEIR DEVICE.
 * 3. Client sends ONLY public `{ passkeyAddress, passkeyPublicKey, passkeyCredentialId, identityHashHex, identityHashLeHex, vkBytesHex }`.
 * 4. Gas Station (`SUI_PRIVATE_KEY`) deploys `IIdentityV2` & registers `<name>.iwallet.sui` -> `identityId`.
 */
export async function onboardGooglePasskeyUser(params: {
  gmail: string;
  passkeyAddress: string;
  passkeyPublicKey?: string;
  passkeyCredentialId?: string;
  passkeyRpId?: string;
  identityHashHex?: string;
  identityHashDec?: string;
  identityHashLeHex?: string;
  vkBytesHex?: string;
  sealMode?: 'agent-seal' | 'user-machine';
  sealDelegation?: {
    zkSecret?: string;
    zk_secret?: string;
    salt?: string;
    w?: string;
  } | null;
  forceNew?: boolean;
  allowVerifiedPasskeyRebind?: boolean;
  rebindPreviousVaultId?: string;
  rebindPreviousOwnerAddress?: string;
  suinsName?: string;
  agentName?: string;
  agentCallName?: string;
  agentPronunciation?: string;
  budgetCapMist?: string | number | bigint;
}) {
  const caller = requireUser();
  if (!caller.gmail) {
    throw new Error('Authentication is required to onboard an account.');
  }
  const cleanGmail = caller.gmail.trim().toLowerCase();
  if (params.gmail && String(params.gmail).trim().toLowerCase() !== cleanGmail) {
    throw new Error('Forbidden: you can only onboard your own authenticated account.');
  }

  const wantsSeal = params.sealMode === 'agent-seal' || Boolean(params.sealDelegation);
  if (
    !wantsSeal &&
    ((params as any).zkSecret || (params as any).zk_secret || (params as any).w || (params as any).salt)
  ) {
    throw new Error(
      'USER_MACHINE_SECRET_VIOLATION: Never send zk_secret, salt, or w to the backend. Generate and keep them locally on the user machine.'
    );
  }

  const ZERO_ADDR = '0x' + '0'.repeat(64);
  const cleanPasskeyAddress = String(params.passkeyAddress || '').trim().toLowerCase();
  if (
    !/^0x[0-9a-f]{64}$/.test(cleanPasskeyAddress) ||
    cleanPasskeyAddress === ZERO_ADDR ||
    cleanPasskeyAddress === agentAddress.toLowerCase()
  ) {
    throw new Error(
      'Invalid Passkey owner address: create your Passkey profile so IIdentityV2.owner is set exclusively to your Passkey address.'
    );
  }
  if (
    !isVerifiedPasskeyBinding({
      passkeyAddress: cleanPasskeyAddress,
      passkeyPublicKey: params.passkeyPublicKey,
      passkeyCredentialId: params.passkeyCredentialId,
    })
  ) {
    throw new Error(
      'PASSKEY_VERIFICATION_REQUIRED: A valid WebAuthn Passkey public key and credential ID matching passkeyAddress are required.'
    );
  }

  let idHashLeHex = String(params.identityHashLeHex || params.identityHashHex || '')
    .replace(/^0x/i, '')
    .trim();
  let identityHashDec = params.identityHashDec;
  let sealedCredentials: SealedBlob | null = null;

  if (wantsSeal) {
    if (!isSealEnabled()) {
      throw new Error(
        'SEAL_NOT_CONFIGURED: Autonomous Mysten Seal custody requires SEAL_POLICY_PACKAGE_ID and SEAL_POLICY_OBJECT_ID.'
      );
    }
    const delSecret = String(
      params.sealDelegation?.zkSecret ||
        params.sealDelegation?.zk_secret ||
        (params as any).zkSecret ||
        (params as any).zk_secret ||
        ''
    ).trim();
    const delSalt = String(params.sealDelegation?.salt || (params as any).salt || '').trim();
    const generated =
      delSecret && delSalt
        ? await generatePoseidonIdentity(delSecret, delSalt)
        : await generatePoseidonIdentity();

    if (/^[0-9a-f]{64}$/i.test(idHashLeHex)) {
      if (generated.identityHashHex.toLowerCase() !== `0x${idHashLeHex.toLowerCase()}`) {
        throw new Error(
          'SEAL_COMMITMENT_MISMATCH: Provided Seal delegation secret does not match identityHashHex.'
        );
      }
    } else {
      idHashLeHex = generated.identityHashHex.replace(/^0x/i, '');
      identityHashDec = generated.identityHashDec;
    }

    sealedCredentials = await sealEncryptCredentials({
      zk_secret: generated.zk_secret,
      salt: generated.salt,
      w: generated.w,
    });
  }

  if (!/^[0-9a-f]{64}$/i.test(idHashLeHex)) {
    throw new Error(
      'USER_MACHINE_SECRET_REQUIRED: Generate your Poseidon secret locally on your device and send only its public 32-byte identityHashHex commitment.'
    );
  }
  const idHashHex = '0x' + idHashLeHex.toLowerCase();

  // Prevent hijacking another user's existing Gmail <-> Passkey binding
  const existingUserRec = await getUserRecordByAddressOrEmail(cleanGmail);
  if (
    existingUserRec?.user_address &&
    existingUserRec.user_address.toLowerCase() !== cleanPasskeyAddress &&
    existingUserRec.iwallet_identity_id &&
    !params.forceNew
  ) {
    // Allow if no on-chain IIdentityV2 is actually owned by that old record; otherwise keep existing Passkey owner
    const existingChain = await fetchOnChainIWalletForAddress(existingUserRec.iwallet_identity_id).catch(() => null);
    if (
      existingChain?.owner &&
      existingChain.owner.toLowerCase() !== agentAddress.toLowerCase() &&
      existingChain.owner.toLowerCase() !== cleanPasskeyAddress
    ) {
      throw new Error(
        `This Google account already owns on-chain IIdentityV2 (${existingChain.identityId}) under Passkey address ${existingChain.owner}.`
      );
    }
  }

  const rawUnifiedInput = (params.agentCallName || params.suinsName || params.agentName || '').trim();
  const { cleanName: cleanUnifiedCallName, label: unifiedLabel } = normalizeUnifiedNameLabel(
    rawUnifiedInput,
    PLATFORM_SUINS_PARENT_DOMAIN
  );
  if (!cleanUnifiedCallName || unifiedLabel.length < 3) {
    throw new Error(
      'UNIFIED_NAME_INVALID: Please choose a unique Agent & iWallet name with at least 3 letters or numbers (e.g. Chinedu).'
    );
  }
  const cleanPronunciation = (params.agentPronunciation || cleanUnifiedCallName).trim();
  const nameCheck = await isAgentCallNameAvailable(cleanUnifiedCallName, cleanPasskeyAddress, cleanGmail);
  if (!nameCheck.available) {
    throw new Error(nameCheck.reason || `The name "${cleanUnifiedCallName}" is already taken.`);
  }

  const provisioned = await provisionNewIWalletAgent({
    name: params.agentName || unifiedLabel,
    suinsName: unifiedLabel,
    agentCallName: cleanUnifiedCallName,
    agentPronunciation: cleanPronunciation,
    allowAutoSuffix: false,
    userAddress: cleanPasskeyAddress,
    authorizedGmail: cleanGmail,
    budgetCapMist: params.budgetCapMist || 500_000_000n,
    allowRecipients: [],
    forceNew: params.forceNew,
    allowVerifiedPasskeyRebind: params.allowVerifiedPasskeyRebind,
    rebindPreviousVaultId: params.rebindPreviousVaultId,
    rebindPreviousOwnerAddress: params.rebindPreviousOwnerAddress,
    clientCommitment: {
      identityHashHex: idHashHex,
      identityHashDec,
      identityHashLeHex: idHashLeHex,
      vkBytesHex: params.vkBytesHex,
    },
    sealedCredentials,
  });

  const finalCustodyMode: WalletCustodyMode =
    provisioned.custodyMode || (sealedCredentials ? 'agent-seal' : 'user-machine');
  const requiresClientZkProof = finalCustodyMode === 'user-machine';

  await saveUserRecordToDb({
    userAddress: cleanPasskeyAddress,
    gmailEmail: cleanGmail,
    authMode: 'google-passkey',
    replaceCanonicalAddress: Boolean(params.allowVerifiedPasskeyRebind),
    iwalletAgentName: provisioned.agentName,
    iwalletIdentityId: provisioned.identityId,
    iwalletSuinsName: provisioned.suinsName,
    agentCallName: cleanUnifiedCallName,
    agentPronunciation: cleanPronunciation,
    activePolicyId: provisioned.identityId,
    maxBudgetSui: (Number(provisioned.budgetCapMist) / 1e9).toString(),
    gasStationTxDigest: provisioned.suinsDigest || provisioned.createDigest,
    preferencesJson: JSON.stringify({
      passkeyAddress: cleanPasskeyAddress,
      passkeyPublicKey: params.passkeyPublicKey || null,
      passkeyCredentialId: params.passkeyCredentialId || null,
      ...(params.passkeyRpId ? { passkeyRpId: params.passkeyRpId } : {}),
      custodyMode: finalCustodyMode,
      suinsNftId: provisioned.suinsNftId || null,
      suinsTxDigest: provisioned.suinsDigest || null,
    }),
  });

  return {
    status: 'success' as const,
    authProvider:
      finalCustodyMode === 'agent-seal'
        ? 'Google OAuth + Passkey Owner (Guardrails) + Mysten Seal Autonomous MCP -> IIdentityV2'
        : 'Google OAuth + Passkey Owner + User-Machine Poseidon ZK -> IIdentityV2',
    custodyMode: finalCustodyMode,
    requiresClientZkProof,
    gmail: cleanGmail,
    passkeyAddress: cleanPasskeyAddress,
    owner: provisioned.owner || cleanPasskeyAddress,
    gasStationSponsorAddress: agentAddress,
    gasStationTxDigest: provisioned.suinsDigest || provisioned.createDigest,
    iwalletAgentName: provisioned.agentName,
    iwalletIdentityId: provisioned.identityId,
    iwalletIdentityHashHex: provisioned.identityHashHex,
    iwalletSuinsName: provisioned.suinsName,
    iwalletSuinsSubname: provisioned.suinsSubname,
    iwalletSuinsNftId: provisioned.suinsNftId || null,
    suinsTxDigest: provisioned.suinsDigest || null,
    agentCallName: cleanUnifiedCallName,
    agentPronunciation: cleanPronunciation,
    createDigest: provisioned.createDigest,
    policyDigest: provisioned.policyDigest,
    onChainVerified: true,
    fundingRuleNote: `Send SUI, USDC, or tokens directly to ${provisioned.suinsName || provisioned.identityId} from your Slush wallet or any Sui wallet.`,
    fundingRestriction: `Send SUI, USDC, or tokens directly to ${provisioned.suinsName || provisioned.identityId} from your Slush wallet or any Sui wallet.`,
  };
}


/**
 * Clears any cached Seal ciphertext from local `~/.iwallet/config.yml` for an agent and sets
 * `custody_mode = 'user-machine'` when migrating a vault off Mysten Seal to device-only AES.
 */
export function clearLocalAgentSealedCredentials(nameOrId: string): boolean {
  const target = String(nameOrId || '').trim();
  if (!target) return false;
  const configPath = getConfigPath();
  if (!fs.existsSync(configPath)) return false;

  const cfg = loadIWalletConfig(configPath);
  if (!cfg?.agents || typeof cfg.agents !== 'object') return false;

  const targetLower = target.toLowerCase();
  let modified = false;
  for (const [key, agent] of Object.entries(cfg.agents)) {
    if (!agent) continue;
    const matches =
      key.toLowerCase() === targetLower ||
      String(agent.name || '').trim().toLowerCase() === targetLower ||
      String(agent.identity_id || '').trim().toLowerCase() === targetLower ||
      String(agent.identity_hash_hex || '').trim().toLowerCase() === targetLower;
    if (!matches) continue;
    if (agent.sealed_credentials || agent.custody_mode === 'agent-seal') {
      delete agent.sealed_credentials;
      agent.custody_mode = 'user-machine';
      agent.updated_at = new Date().toISOString();
      modified = true;
    }
  }

  if (modified) {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, YAML.stringify(cfg), 'utf8');
  }
  return modified;
}

export interface AutoMigratedReservedMainnetAccount {
  gmail: string;
  passkeyAddress: string;
  passkeyPublicKey: string;
  passkeyCredentialId: string;
  identityId: string;
  agentName: string;
  suinsName: string;
  suinsNftId: string | null;
  identityHashHex: string;
  callName: string;
  pronunciation: string;
  budgetCapMist: string;
  createDigest: string;
  suinsDigest: string;
  adoptedExistingOnChain: boolean;
}

export interface AutoMigrateReservedMainnetDeps {
  network?: string;
  getReservation?: typeof getReservedSuinsSubnameForUser;
  listReservations?: typeof listReservedSuinsSubnamesForUser;
  getExistingAgents?: typeof getIWalletAgentsForUser;
  inspectSuins?: typeof inspectSuiNSRecordOnChainStrict;
  fetchOnChainVault?: typeof fetchOnChainIWalletForAddress;
  mintVault?: (params: {
    agentName: string;
    ownerAddress: string;
    identityHashLE: Uint8Array;
    vkBytes: Uint8Array;
    budgetCap: bigint;
    expirationMs: number;
  }) => Promise<{ identityId: string; digest: string }>;
  registerSuins?: (params: {
    subLabel: string;
    agentName: string;
    ownerAddress: string;
    stored: StoredIWalletAgent;
  }) => Promise<{ suinsName: string; nftId: string | null; digest: string }>;
  saveLocalAgent?: typeof saveIWalletAgent;
  saveDbAgent?: typeof saveIWalletUserAgentToDb;
  saveProtocolObj?: typeof saveProtocolObjectId;
  saveUserRec?: typeof saveUserRecordToDb;
  recordVaultTx?: typeof recordVaultTransaction;
  markClaimed?: typeof markReservedSuinsSubnameClaimed;
  invalidatePlatformCache?: () => Promise<void>;
  loadVkBytes?: () => Uint8Array;
}

const reservedAutoMigrationInFlight = new Map<
  string,
  Promise<AutoMigratedReservedMainnetAccount | null>
>();

async function runDefaultMainnetVaultMint(params: {
  agentName: string;
  ownerAddress: string;
  identityHashLE: Uint8Array;
  vkBytes: Uint8Array;
  budgetCap: bigint;
  expirationMs: number;
}): Promise<{ identityId: string; digest: string }> {
  const tx = new Transaction();
  if (isCleanVaultAbi()) {
    tx.moveCall({
      target: `${IWALLET_PACKAGE_ID}::vault::create_vault`,
      arguments: [
        tx.pure.string(params.agentName),
        tx.pure.address(params.ownerAddress),
        tx.pure.vector('u8', Array.from(params.identityHashLE)),
        tx.pure.vector('u8', Array.from(params.vkBytes)),
        tx.pure.u64(params.budgetCap),
        tx.pure.u64(params.budgetCap),
        tx.pure.vector('address', []),
        tx.pure.vector('address', [agentAddress]),
        tx.pure.u64(BigInt(params.expirationMs)),
      ],
    });
  } else {
    tx.moveCall({
      target: `${IWALLET_PACKAGE_ID}::prototype::create_iidentity_for_owner_v8`,
      arguments: [
        tx.pure.string(params.agentName),
        tx.pure.address(params.ownerAddress),
        tx.pure.vector('u8', Array.from(params.identityHashLE)),
        tx.pure.vector('u8', Array.from(params.vkBytes)),
        tx.pure.u64(params.budgetCap),
        tx.pure.vector('address', []),
        tx.pure.vector('address', [agentAddress]),
        tx.pure.u64(BigInt(params.expirationMs)),
      ],
    });
  }

  const res = await sponsorAndSignTransaction(tx, {
    include: { effects: true, objectTypes: true },
  });
  if (res.$kind === 'FailedTransaction') {
    throw new Error(
      `Reserved Mainnet vault creation failed: ${res.FailedTransaction.status.error?.message || 'unknown error'}`
    );
  }
  await client.waitForTransaction({ result: res });

  let identityId: string | undefined;
  const objectTypes = res.Transaction.objectTypes || {};
  for (const change of res.Transaction.effects.changedObjects || []) {
    const t = objectTypes[change.objectId];
    if (
      change.idOperation === 'Created' &&
      (t?.includes('::vault::Vault') || t?.includes('::prototype::IIdentityV2'))
    ) {
      identityId = change.objectId;
      break;
    }
  }
  if (!identityId) {
    throw new Error('Failed to extract newly created Mainnet Vault object ID.');
  }
  return { identityId: identityId.toLowerCase(), digest: res.Transaction.digest };
}

/**
 * Automatically migrates a reserved early Testnet user to Sui Mainnet on their first Mainnet
 * Google sign-in / account load — ZERO onboarding modal required:
 * 1. Verifies the user matches an unclaimed `suins_reserved_subnames` row with valid public
 *    Passkey + Poseidon commitment metadata (never secrets).
 * 2. Checks on-chain `inspectSuiNSRecordOnChainStrict(<subname>.iwallet.sui)` first:
 *    - If already live on Mainnet pointing to a `Vault` owned by the user's Passkey address
 *      (e.g. minted on localhost and later accessed on Production), adopts it without creating
 *      a duplicate vault.
 *    - Otherwise, sponsors `vault::create_vault` (`owner = Passkey`, `identity_hash = existing
 *      Poseidon commitment`) and registers `<subname>.iwallet.sui` leaf subdomain on Mainnet.
 * 3. Hydrates `iwallet_user_agents` + `user_records` and marks `mainnet_claimed_at` so a user
 *    who intentionally deletes their agent later is never auto-recreated.
 */
export async function autoMigrateReservedTestnetUserToMainnet(
  params: { gmail?: string | null },
  deps?: AutoMigrateReservedMainnetDeps
): Promise<AutoMigratedReservedMainnetAccount | null> {
  const activeNetwork = deps?.network ?? SUI_NETWORK;
  if (activeNetwork !== 'mainnet') return null;
  const cleanGmail = String(params?.gmail || '').trim().toLowerCase();
  if (!cleanGmail || !cleanGmail.includes('@')) return null;

  const existingPromise = reservedAutoMigrationInFlight.get(cleanGmail);
  if (existingPromise) {
    return existingPromise;
  }

  const run = (async (): Promise<AutoMigratedReservedMainnetAccount | null> => {
    const listReservations =
      deps?.listReservations ??
      (deps?.getReservation
        ? async (q: { gmail?: string | null; userAddress?: string | null; includeClaimed?: boolean }) => {
            const one = await deps.getReservation!(q);
            return one ? [one] : [];
          }
        : listReservedSuinsSubnamesForUser);
    const getExistingAgents = deps?.getExistingAgents ?? getIWalletAgentsForUser;
    const inspectSuins = deps?.inspectSuins ?? inspectSuiNSRecordOnChainStrict;
    const fetchOnChainVault = deps?.fetchOnChainVault ?? fetchOnChainIWalletForAddress;
    const mintVault = deps?.mintVault ?? runDefaultMainnetVaultMint;
    const saveLocalAgent = deps?.saveLocalAgent ?? saveIWalletAgent;
    const saveDbAgent = deps?.saveDbAgent ?? saveIWalletUserAgentToDb;
    const saveProtocolObj = deps?.saveProtocolObj ?? saveProtocolObjectId;
    const saveUserRec = deps?.saveUserRec ?? saveUserRecordToDb;
    const recordVaultTx = deps?.recordVaultTx ?? recordVaultTransaction;
    const markClaimed = deps?.markClaimed ?? markReservedSuinsSubnameClaimed;
    const loadVkBytes = deps?.loadVkBytes ?? (() => verificationKeyToBytes(CIRCUIT_VK_PATH));
    const invalidatePlatformCache =
      deps?.invalidatePlatformCache ??
      (async () => {
        const { invalidatePlatformUsersCache } = await import('./suins_match.js');
        invalidatePlatformUsersCache();
      });

    const allReservations: ReservedSuinsSubnameRow[] = await listReservations({
      gmail: cleanGmail,
      includeClaimed: true,
    });
    if (allReservations.length === 0 || allReservations.some((r) => Boolean(r.mainnet_claimed_at))) {
      return null;
    }

    type ValidReservedCandidate = {
      reservation: ReservedSuinsSubnameRow;
      subLabel: string;
      subDomain: string;
      passkeyAddress: string;
      passkeyPublicKey: string;
      passkeyCredentialId: string;
      idHashLeHex: string;
      idHashHex: string;
      idHashDec: string;
      callName: string;
      pronunciation: string;
      defaultAgentName: string;
    };

    const validCandidates: ValidReservedCandidate[] = [];
    for (const r of allReservations) {
      const subLabel = String(r.subname || '')
        .trim()
        .toLowerCase()
        .replace(/\.iwallet\.sui$/i, '')
        .replace(/\.sui$/i, '');
      const passkeyAddress = String(r.reserved_for_address || '').trim().toLowerCase();
      const passkeyPublicKey = String(r.reserved_passkey_pubkey || '').trim();
      const passkeyCredentialId = String(r.reserved_passkey_cred_id || '').trim();
      const idHashLeHex = String(r.reserved_identity_hash_le || r.reserved_identity_hash_hex || '')
        .replace(/^0x/i, '')
        .trim()
        .toLowerCase();
      const idHashDec = String(r.reserved_identity_hash_dec || '').trim();

      if (
        !subLabel ||
        subLabel.length < 3 ||
        !/^[0-9a-f]{64}$/.test(idHashLeHex) ||
        !isVerifiedPasskeyBinding({
          passkeyAddress,
          passkeyPublicKey,
          passkeyCredentialId,
        })
      ) {
        continue;
      }
      const callName = String(r.reserved_call_name || subLabel).trim() || subLabel;
      const pronunciation = String(r.reserved_pronunciation || callName).trim() || callName;
      const addrClean = passkeyAddress.replace(/^0x/, '');
      validCandidates.push({
        reservation: r,
        subLabel,
        subDomain: `${subLabel}.${PLATFORM_SUINS_PARENT_DOMAIN}`,
        passkeyAddress,
        passkeyPublicKey,
        passkeyCredentialId,
        idHashLeHex,
        idHashHex: `0x${idHashLeHex}`,
        idHashDec,
        callName,
        pronunciation,
        defaultAgentName: `${subLabel}_${addrClean.slice(0, 6)}_${addrClean.slice(-4)}`,
      });
    }

    if (validCandidates.length === 0) {
      return null;
    }

    const defaultBudgetCapMist = 500_000_000n;
    const defaultExpirationMs = Date.now() + 365 * 24 * 3600 * 1000;

    // Re-check if a verified live Mainnet vault is already present in DB for this user
    const existingRows = await getExistingAgents(cleanGmail).catch(() => []);
    for (const row of existingRows) {
      if (!row?.identity_id) continue;
      const live = await fetchOnChainVault(row.identity_id, undefined, {
        requireSpendCredentials: false,
      }).catch(() => null);
      const matchedCandidate = live?.owner
        ? validCandidates.find(
            (c) =>
              c.passkeyAddress === live.owner.toLowerCase() &&
              (!row.suins_name || row.suins_name.toLowerCase() === c.subDomain)
          ) || validCandidates.find((c) => c.passkeyAddress === live.owner.toLowerCase())
        : undefined;
      if (live?.identityId && matchedCandidate) {
        await markClaimed({
          label: matchedCandidate.subLabel,
          txDigest: row.tx_digest || null,
          targetAddress: live.identityId.toLowerCase(),
        });
        return {
          gmail: cleanGmail,
          passkeyAddress: matchedCandidate.passkeyAddress,
          passkeyPublicKey: matchedCandidate.passkeyPublicKey,
          passkeyCredentialId: matchedCandidate.passkeyCredentialId,
          identityId: live.identityId.toLowerCase(),
          agentName: live.name || row.agent_name || matchedCandidate.defaultAgentName,
          suinsName: row.suins_name || matchedCandidate.subDomain,
          suinsNftId: null,
          identityHashHex: live.identityHashHex || matchedCandidate.idHashHex,
          callName: row.agent_call_name || matchedCandidate.callName,
          pronunciation: row.agent_pronunciation || matchedCandidate.pronunciation,
          budgetCapMist:
            live.activePolicy?.budgetCapMist ||
            row.budget_cap_mist ||
            defaultBudgetCapMist.toString(),
          createDigest: row.tx_digest || '',
          suinsDigest: '',
          adoptedExistingOnChain: true,
        };
      }
    }

    // Check live Sui Mainnet SuiNS registry across ALL reserved handles for this user first.
    // If ANY of their reserved subdomains (e.g. `goldman.iwallet.sui` when holding both `goldman`
    // and `georgegoldman`) already points to a live Mainnet Vault owned by their Passkey address,
    // adopt that live Vault cleanly without minting a duplicate!
    const inspectedList = await Promise.all(
      validCandidates.map(async (candidate) => ({
        candidate,
        chainState: await inspectSuins(candidate.subDomain),
      }))
    );

    const existingOwnedOnChain = inspectedList.find(
      ({ candidate, chainState }) =>
        chainState.status === 'found' &&
        Boolean(chainState.targetAddress) &&
        chainState.isIWalletVault &&
        chainState.ownerAddress?.trim().toLowerCase() === candidate.passkeyAddress
    );

    const selectedEntry =
      existingOwnedOnChain ||
      inspectedList.find(({ chainState }) => chainState.status === 'not_found') ||
      inspectedList[0]!;

    const {
      subLabel,
      subDomain,
      passkeyAddress,
      passkeyPublicKey,
      passkeyCredentialId,
      idHashLeHex,
      idHashHex,
      idHashDec,
      callName,
      pronunciation,
      defaultAgentName,
    } = selectedEntry.candidate;
    const chainState = selectedEntry.chainState;

    if (chainState.status === 'rpc_error') {
      return null;
    }

    let identityId = '';
    let agentName = defaultAgentName;
    let finalIdentityHashHex = idHashHex;
    let suinsNftId: string | null = null;
    let createDigest = '';
    let suinsDigest = '';
    let budgetCapMistStr = defaultBudgetCapMist.toString();
    let expirationMs = defaultExpirationMs;
    let adoptedExistingOnChain = false;

    const emptyField: EncryptedField = { ciphertext: '', iv: '', tag: '' };

    if (chainState.status === 'found' && chainState.targetAddress) {
      const targetLower = chainState.targetAddress.trim().toLowerCase();
      if (
        chainState.isIWalletVault &&
        chainState.ownerAddress?.trim().toLowerCase() === passkeyAddress
      ) {
        const liveVault = await fetchOnChainVault(targetLower, undefined, {
          requireSpendCredentials: false,
        }).catch(() => null);
        if (!liveVault?.identityId || liveVault.owner?.toLowerCase() !== passkeyAddress) {
          return null;
        }
        identityId = liveVault.identityId.toLowerCase();
        agentName = liveVault.name || defaultAgentName;
        finalIdentityHashHex = (liveVault.identityHashHex || idHashHex).toLowerCase();
        suinsNftId = chainState.nftId || null;
        budgetCapMistStr = liveVault.activePolicy?.budgetCapMist || budgetCapMistStr;
        expirationMs = liveVault.activePolicy?.expirationMs || expirationMs;
        adoptedExistingOnChain = true;
      } else {
        // Subdomain points to an unrelated address/owner on Mainnet — never overwrite!
        console.warn(
          `[iwallet] Skipping reserved auto-migration for ${subDomain}: already owned on-chain by ${chainState.ownerAddress || chainState.targetAddress}.`
        );
        return null;
      }
    } else {
      // Mint fresh Mainnet Vault owned by the user's Passkey + same public Poseidon commitment
      const identityHashLE = Uint8Array.from(Buffer.from(idHashLeHex, 'hex'));
      const vkBytes = loadVkBytes();
      const minted = await mintVault({
        agentName,
        ownerAddress: passkeyAddress,
        identityHashLE,
        vkBytes,
        budgetCap: defaultBudgetCapMist,
        expirationMs,
      });
      identityId = minted.identityId.toLowerCase();
      createDigest = minted.digest;

      const preStored: StoredIWalletAgent = {
        name: agentName,
        owner_address: passkeyAddress,
        authorized_gmail: cleanGmail,
        identity_id: identityId,
        identity_hash: idHashDec,
        identity_hash_hex: finalIdentityHashHex,
        identity_hash_le: idHashLeHex,
        kdf_salt: '',
        encrypted_zk_secret: emptyField,
        encrypted_salt: emptyField,
        encrypted_w: emptyField,
        custody_mode: 'user-machine',
        policy: {
          budget_cap: budgetCapMistStr,
          daily_limit: budgetCapMistStr,
          allow_recipients: [],
          expiration_ms: expirationMs,
        },
        coin_type: SUI_COIN_TYPE,
        package_id: IWALLET_PACKAGE_ID,
        network: activeNetwork,
        created_at: new Date().toISOString(),
      };

      const registerSuinsFn =
        deps?.registerSuins ??
        (async (r: {
          subLabel: string;
          agentName: string;
          ownerAddress: string;
          stored: StoredIWalletAgent;
        }) => {
          const out = await registerSuiNSForIWallet({
            suinsName: r.subLabel,
            agentName: r.agentName,
            userAddress: r.ownerAddress,
            allowAutoSuffix: false,
            agentRecord: r.stored,
            persistAfterVerify: false,
          });
          return {
            suinsName: out.suinsName || subDomain,
            nftId: out.nftId || null,
            digest: out.digest || '',
          };
        });

      const suinsRes = await registerSuinsFn({
        subLabel,
        agentName,
        ownerAddress: passkeyAddress,
        stored: preStored,
      });
      suinsNftId = suinsRes.nftId;
      suinsDigest = suinsRes.digest;

      await recordVaultTx({
        txDigest: createDigest,
        identityId,
        userAddress: passkeyAddress,
        userGmail: cleanGmail,
        protocol: 'iwallet',
        action: 'create_vault',
        category: 'account',
        direction: 'SELF',
        counterpartyHandle: subDomain,
        summary: `Auto-migrated Testnet reservation ${subDomain} -> Mainnet vault (${identityId.slice(0, 10)}...)`,
        metadata: {
          agentName,
          suinsName: subDomain,
          custodyMode: 'user-machine',
          budgetCapMist: budgetCapMistStr,
          migratedFromTestnet: true,
        },
      }).catch(() => {});
    }

    const finalStored: StoredIWalletAgent = {
      name: agentName,
      owner_address: passkeyAddress,
      authorized_gmail: cleanGmail,
      identity_id: identityId,
      identity_hash: idHashDec,
      identity_hash_hex: finalIdentityHashHex,
      identity_hash_le: finalIdentityHashHex.replace(/^0x/i, ''),
      kdf_salt: '',
      encrypted_zk_secret: emptyField,
      encrypted_salt: emptyField,
      encrypted_w: emptyField,
      custody_mode: 'user-machine',
      policy: {
        budget_cap: budgetCapMistStr,
        daily_limit: budgetCapMistStr,
        allow_recipients: [],
        expiration_ms: expirationMs,
      },
      coin_type: SUI_COIN_TYPE,
      package_id: IWALLET_PACKAGE_ID,
      network: activeNetwork,
      suins_name: subDomain,
      suins_subname: subDomain,
      suins_nft_id: suinsNftId || undefined,
      created_at: new Date().toISOString(),
    };
    saveLocalAgent(finalStored);

    await saveDbAgent({
      userAddress: passkeyAddress,
      agentName,
      identityId,
      identityHashHex: finalIdentityHashHex,
      identityHashDec: idHashDec || null,
      identityHashLe: finalIdentityHashHex.replace(/^0x/i, ''),
      budgetCapMist: budgetCapMistStr,
      suinsName: subDomain,
      authorizedGmail: cleanGmail,
      agentCallName: callName,
      agentPronunciation: pronunciation,
      sealedCredentialsJson: null,
      kdfSalt: null,
      encryptedZkSecretJson: null,
      encryptedSaltJson: null,
      encryptedWJson: null,
      allowRecipientsJson: '[]',
      expirationMs,
      txDigest: createDigest || suinsDigest || undefined,
    });

    await saveProtocolObj(
      `active_iwallet_agent_${passkeyAddress}`,
      agentName,
      `Active unique iWallet for ${passkeyAddress}`
    ).catch(() => {});

    await saveUserRec({
      userAddress: passkeyAddress,
      gmailEmail: cleanGmail,
      authMode: 'google-passkey',
      iwalletAgentName: agentName,
      iwalletIdentityId: identityId,
      iwalletSuinsName: subDomain,
      agentCallName: callName,
      agentPronunciation: pronunciation,
      activePolicyId: identityId,
      maxBudgetSui: (Number(budgetCapMistStr) / 1e9).toString(),
      gasStationTxDigest: suinsDigest || createDigest || undefined,
      preferencesJson: JSON.stringify({
        passkeyAddress,
        passkeyPublicKey,
        passkeyCredentialId,
        custodyMode: 'user-machine',
        suinsNftId: suinsNftId || null,
        suinsTxDigest: suinsDigest || null,
        migratedFromTestnet: true,
        migratedFromTestnetAt: new Date().toISOString(),
      }),
    });

    await markClaimed({
      label: subLabel,
      txDigest: suinsDigest || createDigest || null,
      targetAddress: identityId,
    });

    await invalidatePlatformCache().catch(() => {});

    return {
      gmail: cleanGmail,
      passkeyAddress,
      passkeyPublicKey,
      passkeyCredentialId,
      identityId,
      agentName,
      suinsName: subDomain,
      suinsNftId,
      identityHashHex: finalIdentityHashHex,
      callName,
      pronunciation,
      budgetCapMist: budgetCapMistStr,
      createDigest,
      suinsDigest,
      adoptedExistingOnChain,
    };
  })();

  reservedAutoMigrationInFlight.set(cleanGmail, run);
  try {
    return await run;
  } finally {
    if (reservedAutoMigrationInFlight.get(cleanGmail) === run) {
      reservedAutoMigrationInFlight.delete(cleanGmail);
    }
  }
}
