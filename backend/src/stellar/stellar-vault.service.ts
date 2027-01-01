import crypto from 'node:crypto';
import fs from 'node:fs';
import { Injectable } from '@nestjs/common';
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  Operation,
  StrKey,
  Transaction,
  TransactionBuilder,
  hash as stellarSha256,
  nativeToScVal,
  rpc as sorobanRpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import {
  CIRCUIT_VK_PATH,
  CIRCUIT_WASM_PATH,
  CIRCUIT_ZKEY_PATH,
  getPoseidon,
  keccak_256,
  snarkjs,
} from '../zk/prover.js';
import { CoinGeckoAnalystService } from '../coingecko/coingecko-analyst.service.js';
import {
  getCoinGeckoApiBaseUrl,
  getCoinGeckoApiKey,
  getCoinGeckoProApiKey,
  getStellarChainDomain,
  getStellarEnvironmentConfig,
  getStellarExplorerBaseUrl,
  getStellarFactoryContractId,
  getStellarFallbackRpcUrls,
  getStellarFeeTreasuryAddress,
  getStellarFriendbotUrl,
  getStellarHorizonUrl,
  getStellarIntentDomainTag,
  getStellarMaxFeeBumpStroops,
  getStellarMaxResourceFeeStroops,
  getStellarNativeTokenSacId,
  getStellarNetwork,
  getStellarNetworkEnvSuffix,
  getStellarNetworkPassphrase,
  getStellarRelayerSecretKey,
  getStellarRpcUrl,
  getStellarUsdcSacId,
  getStellarVaultAbiVersion,
  getStellarVaultWasmHash,
  getStellarWatcherDefaults,
  isStellarMainnetAccountActivationSponsored,
  isValidStellarAccountId,
  isValidStellarContractId,
  normalizeStellarNetwork,
  readEnvNumber,
  type StellarNetworkId,
} from '../utils/constants.js';
import { getProtocolObjectId, saveProtocolObjectId } from '../db.js';
import {
  buildPlatformFeeReceipt,
  recordPlatformFeeEvent,
  resolveAssetNotionalUsd,
} from '../fees/platform-fee.js';
import {
  getHealthySorobanServer,
  withSorobanRpcFailover,
} from './soroban-rpc-pool.js';

export const STELLAR_STROOPS_PER_XLM = 10_000_000;
export const STELLAR_STROOPS_PER_XLM_BIGINT = 10_000_000n;
const DAILY_WINDOW_SECONDS = 86_400;

function getStellarOwnerBindingsFile(): string {
  return getStellarWatcherDefaults().ownerBindingsFilePath;
}

const ALLOWED_FEE_BUMP_VAULT_FNS = new Set([
  'update_vault_policy',
  'set_token_policy',
  'set_paused',
  'owner_withdraw',
  'rotate_identity',
  'propose_owner',
  'accept_owner',
  'cancel_owner_transfer',
]);

const inMemoryStellarOwnerBindings = new Map<string, string>();
const inMemoryStellarDeviceOwnerBindings = new Map<string, string>();

function readStellarOwnerBindingsFile(): Record<string, string> {
  const filePath = getStellarOwnerBindingsFile();
  if (!filePath) return {};
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function bindStellarDeviceOwnerForUser(
  keys: ReadonlyArray<string | null | undefined>,
  deviceOwnerG: string
): void {
  const cleanG = String(deviceOwnerG || '').trim();
  if (!isValidStellarAccountId(cleanG)) return;
  const cleanKeys = keys
    .map((k) => String(k || '').trim().toLowerCase())
    .filter((k) => k.length >= 3);
  if (cleanKeys.length === 0) return;

  const disk = readStellarOwnerBindingsFile();
  let changed = false;
  for (const k of cleanKeys) {
    inMemoryStellarDeviceOwnerBindings.set(k, cleanG);
    const diskKey = `device:${k}`;
    if (disk[diskKey] !== cleanG) {
      disk[diskKey] = cleanG;
      changed = true;
    }
  }
  const filePath = getStellarOwnerBindingsFile();
  if (changed && filePath) {
    try {
      fs.writeFileSync(filePath, JSON.stringify(disk, null, 2), 'utf8');
    } catch {
      // non-fatal on read-only fs
    }
  }
}

export function resolveBoundStellarDeviceOwnerForUser(
  keys: ReadonlyArray<string | null | undefined>
): string | null {
  const cleanKeys = keys
    .map((k) => String(k || '').trim().toLowerCase())
    .filter((k) => k.length >= 3);
  for (const k of cleanKeys) {
    const hit = inMemoryStellarDeviceOwnerBindings.get(k);
    if (hit && isValidStellarAccountId(hit)) return hit;
  }
  const disk = readStellarOwnerBindingsFile();
  for (const k of cleanKeys) {
    const diskHit = disk[`device:${k}`];
    if (diskHit && isValidStellarAccountId(diskHit)) {
      // A warm MCP worker must see switches written by the API process.
      return diskHit;
    }
  }
  const owner = resolveBoundStellarOwnerForUser(cleanKeys);
  if (owner && isValidStellarAccountId(owner)) return owner;
  return null;
}

export function bindStellarOwnerForUser(
  keys: ReadonlyArray<string | null | undefined>,
  ownerAddress: string
): void {
  const cleanOwner = String(ownerAddress || '').trim();
  if (!isValidStellarAccountId(cleanOwner) && !isValidStellarContractId(cleanOwner)) return;
  const cleanKeys = keys
    .map((k) => String(k || '').trim().toLowerCase())
    .filter((k) => k.length >= 3);
  if (cleanKeys.length === 0) return;

  if (isValidStellarAccountId(cleanOwner)) {
    bindStellarDeviceOwnerForUser(cleanKeys, cleanOwner);
  }

  const disk = readStellarOwnerBindingsFile();
  let changed = false;
  for (const k of cleanKeys) {
    inMemoryStellarOwnerBindings.set(k, cleanOwner);
    if (disk[k] !== cleanOwner) {
      disk[k] = cleanOwner;
      changed = true;
    }
  }
  const filePath = getStellarOwnerBindingsFile();
  if (changed && filePath) {
    try {
      fs.writeFileSync(filePath, JSON.stringify(disk, null, 2), 'utf8');
    } catch {
      // non-fatal on read-only fs
    }
  }
}

export function resolveBoundStellarOwnerForUser(
  keys: ReadonlyArray<string | null | undefined>
): string | null {
  const cleanKeys = keys
    .map((k) => String(k || '').trim().toLowerCase())
    .filter((k) => k.length >= 3);
  for (const k of cleanKeys) {
    const hit = inMemoryStellarOwnerBindings.get(k);
    if (hit) return hit;
  }
  const disk = readStellarOwnerBindingsFile();
  for (const k of cleanKeys) {
    const hit = disk[k];
    if (hit && (isValidStellarAccountId(hit) || isValidStellarContractId(hit))) {
      // Do not pin another process's binding for the lifetime of the worker.
      return hit;
    }
  }
  return null;
}

export interface DecodedStellarTokenPolicy {
  exists: boolean;
  tokenContractId: string;
  maxTxBaseUnits: string;
  maxTx: number;
  dailyCapBaseUnits: string;
  dailyCap: number;
  spentTodayBaseUnits: string;
  spentToday: number;
  remainingDaily: number;
  dayWindowStartTs: number;
  paused: boolean;
}

export interface StellarVaultTokenBalance {
  contractId: string;
  symbol: string;
  name: string;
  decimals: number;
  /** Total spendable balance across Soroban ZK Vault (`vaultAmount`) + Classic `G...` landing account (`ownerSpendableAmount`). */
  amount: number;
  /** Balance currently held inside the Soroban ZK Vault (`C...`) contract. */
  vaultAmount?: number;
  /** Spendable balance currently sitting on the Classic Stellar (`G...`) landing account above reserve. */
  ownerSpendableAmount?: number;
  /** Total balance (including Stellar base/subentry reserve) on the Classic Stellar (`G...`) account. */
  ownerTotalAmount?: number;
  formattedBalance: string;
  valueUsd: number | null;
  isNative?: boolean;
  tokenPolicy?: DecodedStellarTokenPolicy | null;
}

export interface DecodedStellarVaultState {
  vaultContractId: string;
  factoryContractId: string;
  version: number;
  owner: string;
  identityHashHex: string;
  nativeTokenSacId: string;
  maxTxStroops: string;
  maxTxXlm: number;
  dailyCapStroops: string;
  dailyCapXlm: number;
  spentTodayStroops: string;
  spentTodayXlm: number;
  remainingDailyXlm: number;
  dayWindowStartTs: number;
  txCount: number;
  paused: boolean;
  lastIntentHashHex: string;
  nativeBalanceStroops: string;
  nativeBalanceXlm: number;
  nativeValueUsd: number | null;
  explorerVaultUrl: string;
  explorerOwnerUrl: string;
}

export interface StellarVaultByOwnerResult {
  exists: boolean;
  network: StellarNetworkId;
  vaultVersion?: 'v1' | 'v2';
  programConfigured: boolean;
  factoryContractId: string | null;
  vaultWasmHash: string | null;
  missingEnvKeys: string[];
  ownerAddress: string;
  vaultContractId: string;
  vault: DecodedStellarVaultState | null;
  ownerAccount?: {
    exists: boolean;
    nativeBalanceXlm: number;
    spendableXlm: number;
    usdcBalance: number;
    subentryCount: number;
  } | null;
  tokens: StellarVaultTokenBalance[];
  explorerVaultUrl: string | null;
  rpcDegraded?: boolean;
  stale?: boolean;
  rpcWarning?: string;
}

function fieldDecToBe32(decStr: string): Uint8Array {
  const hex = BigInt(decStr).toString(16).padStart(64, '0');
  if (hex.length > 64) {
    throw new Error(`BN254 field element overflow: ${decStr}`);
  }
  return Uint8Array.from(Buffer.from(hex, 'hex'));
}

export function bytesToBigIntBE(bytes: Uint8Array): bigint {
  let out = 0n;
  for (const b of bytes) {
    out = (out << 8n) | BigInt(b);
  }
  return out;
}

export function i128ToLe16(amount: bigint): Buffer {
  if (amount < 0n) {
    throw new Error('Stellar transfer amount must be non-negative');
  }
  const buf = Buffer.alloc(16);
  buf.writeBigUInt64LE(amount & 0xffffffffffffffffn, 0);
  buf.writeBigUInt64LE((amount >> 64n) & 0xffffffffffffffffn, 8);
  return buf;
}

export function u64ToLe8(value: bigint): Buffer {
  if (value < 0n || value > 0xffffffffffffffffn) {
    throw new Error('Stellar u64 value out of range');
  }
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(value, 0);
  return buf;
}

/**
 * Deterministically derives the user's unique isolated Soroban ZK Vault contract ID (`C...`)
 * matching `stellar-protocol/contracts/factory/src/lib.rs::predict_vault_address`.
 */
export function deriveStellarVaultContractId(
  factoryContractId: string,
  ownerAccountId: string,
  networkPassphrase: string
): string {
  const ownerXdr = Address.fromString(ownerAccountId).toScVal().toXDR();
  const salt = stellarSha256(ownerXdr);
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: stellarSha256(Buffer.from(networkPassphrase, 'utf8')),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: Address.fromString(factoryContractId).toScAddress(),
          salt,
        })
      ),
    })
  );
  return StrKey.encodeContract(stellarSha256(preimage.toXDR()));
}

/**
 * Exact byte-for-byte mirror of `stellar-protocol/contracts/vault/src/lib.rs::compute_stellar_intent_hash`:
 * - V2 (when `validUntil` is set):
 *     keccak256("IWALLET_STELLAR_V2" || vault.to_xdr() || token.to_xdr() || nonce_32 || amount_i128_le || recipient.to_xdr() || valid_until_u64_le)
 * - V1 (legacy Testnet when `validUntil` is omitted):
 *     keccak256("IWALLET_STELLAR_V1" || vault.to_xdr() || token.to_xdr() || nonce_32 || amount_i128_le || recipient.to_xdr())
 * Masked with `out[0] &= 0x1F` so the 32-byte Big-Endian scalar is strictly < 2^253 < BN254_R.
 */
export function computeStellarIntentHash(params: {
  vaultContractId: string;
  tokenContractId: string;
  nonce: Uint8Array;
  amountBaseUnits: bigint;
  recipientAddress: string;
  validUntil?: bigint | number | null;
  domainTag?: string;
}): Uint8Array {
  if (params.nonce.length !== 32) {
    throw new Error(`Stellar nonce must be 32 bytes, received ${params.nonce.length}`);
  }
  const hasDeadline = params.validUntil !== undefined && params.validUntil !== null;
  const domainTagStr =
    params.domainTag ||
    getStellarIntentDomainTag(undefined, hasDeadline ? 'v2' : 'v1');
  if (!domainTagStr) {
    throw new Error('STELLAR_INTENT_DOMAIN_TAG is not configured in backend/.env');
  }
  const parts: Uint8Array[] = [
    Buffer.from(domainTagStr, 'ascii'),
    Address.fromString(params.vaultContractId).toScVal().toXDR(),
    Address.fromString(params.tokenContractId).toScVal().toXDR(),
    Buffer.from(params.nonce),
    i128ToLe16(params.amountBaseUnits),
    Address.fromString(params.recipientAddress).toScVal().toXDR(),
  ];
  if (hasDeadline) {
    parts.push(u64ToLe8(BigInt(params.validUntil!)));
  }
  const preimage = Buffer.concat(parts);
  const out = Uint8Array.from(keccak_256(preimage));
  out[0] &= 0x1f;
  return out;
}

/**
 * Pure security validator for caller-signed inner Soroban transactions submitted to the
 * 0-gas Fee-Bump relayer. Blocks unauthorized targets, spoofed `create_vault` owner args,
 * arbitrary auth sub-invocations, inflated `fee`, and non-refundable `sorobanData.resourceFee` drains.
 */
export function validateFeeBumpInnerTransaction(params: {
  parsed: Transaction;
  factoryContractId: string;
  networkPassphrase: string;
  allowedExtraAuthContracts?: ReadonlyArray<string>;
  allowedDepositTokenContracts?: ReadonlyArray<string>;
  allowedDepositVaultIds?: ReadonlyArray<string>;
  maxFeeBumpStroops: number;
  maxResourceFeeStroops: number;
}): {
  expectedVaultId: string;
  targetContractId: string;
  fnName: string;
  isCreateVault: boolean;
  isVaultDepositTransfer: boolean;
  depositTargetVaultId?: string;
  innerFeeStroops: number;
  resourceFeeStroops: number;
  feeBumpMaxFeeStroops: number;
} {
  const { parsed, factoryContractId, networkPassphrase } = params;
  if (parsed.operations.length !== 1 || parsed.operations[0]!.type !== 'invokeHostFunction') {
    throw new Error('Fee-bump relayer only sponsors single Soroban iWallet vault operations.');
  }

  const innerFeeStroops = Number(parsed.fee || 0);
  if (!Number.isFinite(innerFeeStroops) || innerFeeStroops <= 0) {
    throw new Error('Invalid inner Stellar transaction fee.');
  }
  if (innerFeeStroops > params.maxFeeBumpStroops) {
    throw new Error(
      `FEE_BUMP_CAP_EXCEEDED: Inner transaction fee (${innerFeeStroops} stroops) exceeds relayer cap (${params.maxFeeBumpStroops} stroops).`
    );
  }

  let resourceFeeStroops = 0;
  try {
    const envXdr = parsed.toEnvelope() as any;
    const envType =
      typeof envXdr?.switch === 'function' ? envXdr.switch().name : envXdr?.type;
    if (envType === 'envelopeTypeTx') {
      const v1 = typeof envXdr.v1 === 'function' ? envXdr.v1() : envXdr.v1;
      const txXdr = typeof v1?.tx === 'function' ? v1.tx() : v1?.tx;
      const ext = typeof txXdr?.ext === 'function' ? txXdr.ext() : txXdr?.ext;
      const sdata =
        typeof ext?.sorobanData === 'function' ? ext.sorobanData() : ext?.sorobanData;
      if (sdata) {
        const rawResFee =
          typeof sdata.resourceFee === 'function' ? sdata.resourceFee() : sdata.resourceFee;
        resourceFeeStroops = Number(rawResFee ?? 0);
      }
    }
  } catch {
    throw new Error('Malformed Soroban transaction envelope.');
  }
  if (!Number.isFinite(resourceFeeStroops) || resourceFeeStroops < 0) {
    throw new Error('Invalid Soroban resourceFee.');
  }
  if (resourceFeeStroops > params.maxResourceFeeStroops) {
    throw new Error(
      `RESOURCE_FEE_CAP_EXCEEDED: Soroban resourceFee (${resourceFeeStroops} stroops) exceeds relayer cap (${params.maxResourceFeeStroops} stroops).`
    );
  }

  const op = parsed.operations[0] as any;
  const hostFn = op?.func;
  const fnType = typeof hostFn?.switch === 'function' ? hostFn.switch().name : hostFn?.type;
  if (fnType !== 'hostFunctionTypeInvokeContract') {
    throw new Error('Fee-bump relayer only sponsors Soroban contract invocations.');
  }
  const invokeArgs =
    typeof hostFn?.invokeContract === 'function'
      ? hostFn.invokeContract()
      : hostFn?.invokeContract;
  const rawContractAddr =
    typeof invokeArgs?.contractAddress === 'function'
      ? invokeArgs.contractAddress()
      : invokeArgs?.contractAddress;
  const rawFnName =
    typeof invokeArgs?.functionName === 'function'
      ? invokeArgs.functionName()
      : invokeArgs?.functionName;
  const targetContractId = Address.fromScAddress(rawContractAddr).toString();
  const fnName =
    typeof rawFnName === 'string'
      ? rawFnName
      : Buffer.isBuffer(rawFnName) || rawFnName instanceof Uint8Array
        ? Buffer.from(rawFnName).toString('utf8')
        : String(rawFnName ?? '');
  const expectedVaultId = deriveStellarVaultContractId(
    factoryContractId,
    parsed.source,
    networkPassphrase
  );

  const allowedDepositTokens = new Set<string>(
    (params.allowedDepositTokenContracts || []).filter(Boolean)
  );
  const allowedDepositTargets = new Set<string>(
    [expectedVaultId, ...(params.allowedDepositVaultIds || [])].filter(Boolean)
  );

  const isCreateVault = targetContractId === factoryContractId && fnName === 'create_vault';
  const isOwnerVaultAction =
    targetContractId === expectedVaultId && ALLOWED_FEE_BUMP_VAULT_FNS.has(fnName);
  const isVaultDepositTransfer =
    fnName === 'transfer' && allowedDepositTokens.has(targetContractId);

  if (!isCreateVault && !isOwnerVaultAction && !isVaultDepositTransfer) {
    throw new Error(
      `Fee-bump relayer rejected unauthorized target ${targetContractId}::${fnName}.`
    );
  }

  // On create_vault, verify arg[0] (owner) strictly matches transaction source account
  if (isCreateVault) {
    const rawArgs: xdr.ScVal[] =
      typeof invokeArgs?.args === 'function' ? invokeArgs.args() : invokeArgs?.args || [];
    if (!Array.isArray(rawArgs) || rawArgs.length < 4) {
      throw new Error('Malformed create_vault arguments.');
    }
    const argOwner = String(scValToNative(rawArgs[0]!) || '').trim();
    if (argOwner !== parsed.source) {
      throw new Error(
        `CREATE_VAULT_OWNER_MISMATCH: create_vault owner (${argOwner}) must match inner tx source (${parsed.source}).`
      );
    }
  }

  // On SAC vault deposit transfer, verify from === parsed.source, to === caller's own C_vault, and amount > 0
  let depositTargetVaultId: string | undefined;
  if (isVaultDepositTransfer) {
    const rawArgs: xdr.ScVal[] =
      typeof invokeArgs?.args === 'function' ? invokeArgs.args() : invokeArgs?.args || [];
    if (!Array.isArray(rawArgs) || rawArgs.length !== 3) {
      throw new Error('Malformed SAC transfer arguments.');
    }
    const argFrom = String(scValToNative(rawArgs[0]!) || '').trim();
    const argTo = String(scValToNative(rawArgs[1]!) || '').trim();
    let argAmount = 0n;
    try {
      argAmount = BigInt(scValToNative(rawArgs[2]!) ?? 0);
    } catch {
      throw new Error('DEPOSIT_AMOUNT_INVALID: SAC transfer amount must be a positive integer.');
    }
    if (argFrom !== parsed.source) {
      throw new Error(
        `DEPOSIT_SOURCE_MISMATCH: SAC transfer source (${argFrom}) must match inner tx source (${parsed.source}).`
      );
    }
    if (!allowedDepositTargets.has(argTo)) {
      throw new Error(
        `DEPOSIT_VAULT_MISMATCH: Fee-bump SAC transfer may only deposit into the owner's own Stellar ZK Vault.`
      );
    }
    if (argAmount <= 0n) {
      throw new Error('DEPOSIT_AMOUNT_INVALID: SAC transfer amount must be greater than zero.');
    }
    depositTargetVaultId = argTo;
  }

  // Inspect Soroban auth entries so no sneaky sub-invocation targets an unauthorized contract
  const allowedContracts = new Set<string>(
    [
      factoryContractId,
      expectedVaultId,
      ...allowedDepositTargets,
      ...(params.allowedExtraAuthContracts || []),
      ...(params.allowedDepositTokenContracts || []),
    ].filter(Boolean)
  );
  const authEntries = Array.isArray(op?.auth) ? op.auth : [];
  const assertInvocationSafe = (inv: any) => {
    if (!inv) return;
    const fn = typeof inv.function === 'function' ? inv.function() : inv.function;
    const sw = typeof fn?.switch === 'function' ? fn.switch().name : fn?.type;
    if (sw === 'sorobanAuthorizedFunctionTypeContractFn') {
      const cfn = typeof fn.contractFn === 'function' ? fn.contractFn() : fn.contractFn;
      const rawAddr =
        typeof cfn?.contractAddress === 'function' ? cfn.contractAddress() : cfn?.contractAddress;
      const authContractId = Address.fromScAddress(rawAddr).toString();
      if (!allowedContracts.has(authContractId)) {
        throw new Error(
          `UNAUTHORIZED_AUTH_ENTRY: Soroban auth entry targets unapproved contract ${authContractId}.`
        );
      }
    }
    const subs =
      typeof inv.subInvocations === 'function' ? inv.subInvocations() : inv.subInvocations;
    if (Array.isArray(subs)) {
      for (const sub of subs) assertInvocationSafe(sub);
    }
  };
  for (const entry of authEntries) {
    const rootInv =
      typeof entry?.rootInvocation === 'function' ? entry.rootInvocation() : entry?.rootInvocation;
    assertInvocationSafe(rootInv);
  }

  const feeBumpMaxFeeStroops = Math.min(
    Math.max(innerFeeStroops + 100_000, 200_000),
    params.maxFeeBumpStroops
  );

  return {
    expectedVaultId,
    targetContractId,
    fnName,
    isCreateVault,
    isVaultDepositTransfer,
    ...(depositTargetVaultId ? { depositTargetVaultId } : {}),
    innerFeeStroops,
    resourceFeeStroops,
    feeBumpMaxFeeStroops,
  };
}

/**
 * Pure anti-drain validator for Classic Stellar Layer-1 SDEX self-swaps between native XLM and
 * official Stellar USDC (bidirectional: XLM <-> USDC, strict-send or strict-receive).
 * Strictly allows ONLY:
 *   [optional changeTrust(official USDC)] + (pathPaymentStrictReceive | pathPaymentStrictSend)
 *   where destination === parsed.source AND {sendAsset, destAsset} === {native XLM, official USDC}.
 */
export function validateClassicSdexSelfSwapTx(params: {
  parsed: Transaction;
  usdcIssuer: string;
  maxFeeBumpStroops: number;
}): {
  innerFeeStroops: number;
  feeBumpMaxFeeStroops: number;
  hasChangeTrust: boolean;
  fromSymbol: 'XLM' | 'USDC';
  toSymbol: 'XLM' | 'USDC';
  amountSummary: string;
} {
  const { parsed, usdcIssuer, maxFeeBumpStroops } = params;
  const ops = parsed.operations || [];
  if (ops.length < 1 || ops.length > 2) {
    throw new Error('SDEX self-swap tx must contain 1 or 2 operations.');
  }
  const innerFeeStroops = Number(parsed.fee || 0);
  if (!Number.isFinite(innerFeeStroops) || innerFeeStroops <= 0) {
    throw new Error('Invalid inner Stellar transaction fee.');
  }
  if (innerFeeStroops > maxFeeBumpStroops) {
    throw new Error(
      `FEE_BUMP_CAP_EXCEEDED: Inner transaction fee (${innerFeeStroops} stroops) exceeds relayer cap (${maxFeeBumpStroops} stroops).`
    );
  }

  const isOfficialUsdc = (asset: any) =>
    Boolean(
      asset &&
        String(asset.code || '').toUpperCase() === 'USDC' &&
        String(asset.issuer || '').toUpperCase() === usdcIssuer.toUpperCase()
    );
  const isNativeXlm = (asset: any) =>
    Boolean(asset && typeof asset.isNative === 'function' && asset.isNative());

  let hasChangeTrust = false;
  let pathOp: any;
  if (ops.length === 2) {
    const trustOp = ops[0] as any;
    if (trustOp?.type !== 'changeTrust') {
      throw new Error(`Rejected unauthorized first operation "${trustOp?.type}".`);
    }
    if (!isOfficialUsdc(trustOp.line)) {
      throw new Error('SDEX changeTrust may only add the official Stellar USDC trustline.');
    }
    hasChangeTrust = true;
    pathOp = ops[1] as any;
  } else {
    pathOp = ops[0] as any;
  }

  if (pathOp?.type !== 'pathPaymentStrictReceive' && pathOp?.type !== 'pathPaymentStrictSend') {
    throw new Error(`Rejected unauthorized Stellar operation "${pathOp?.type}".`);
  }
  if (String(pathOp.destination || '') !== parsed.source) {
    throw new Error(
      'SDEX_DESTINATION_MISMATCH: Self-swap destination must strictly match the signer account.'
    );
  }

  const xlmToUsdc = isNativeXlm(pathOp.sendAsset) && isOfficialUsdc(pathOp.destAsset);
  const usdcToXlm = isOfficialUsdc(pathOp.sendAsset) && isNativeXlm(pathOp.destAsset);
  if (!xlmToUsdc && !usdcToXlm) {
    throw new Error('SDEX self-swap must convert between native XLM and official Stellar USDC.');
  }

  if (pathOp.type === 'pathPaymentStrictReceive') {
    if (!(Number(pathOp.destAmount) > 0) || !(Number(pathOp.sendMax) > 0)) {
      throw new Error('SDEX conversion amounts must be positive.');
    }
  } else {
    if (!(Number(pathOp.sendAmount) > 0) || !(Number(pathOp.destMin) > 0)) {
      throw new Error('SDEX conversion amounts must be positive.');
    }
  }

  const feeBumpMaxFeeStroops = Math.min(
    Math.max(innerFeeStroops + 50_000, 100_000),
    maxFeeBumpStroops
  );
  return {
    innerFeeStroops,
    feeBumpMaxFeeStroops,
    hasChangeTrust,
    fromSymbol: xlmToUsdc ? 'XLM' : 'USDC',
    toSymbol: xlmToUsdc ? 'USDC' : 'XLM',
    amountSummary:
      pathOp.type === 'pathPaymentStrictSend'
        ? `${pathOp.sendAmount} ${xlmToUsdc ? 'XLM' : 'USDC'} -> min ${pathOp.destMin} ${xlmToUsdc ? 'USDC' : 'XLM'}`
        : `max ${pathOp.sendMax} ${xlmToUsdc ? 'XLM' : 'USDC'} -> ${pathOp.destAmount} ${xlmToUsdc ? 'USDC' : 'XLM'}`,
  };
}

/**
 * Pure anti-drain security validator for 0-gas Fee-Bump Classic Stellar XLM -> USDC SDEX
 * self-conversion transactions. Strictly allows ONLY:
 *   [optional changeTrust(official USDC)] + pathPaymentStrictReceive(XLM -> official USDC, destination === source)
 */
export function validateClassicXlmToUsdcConvertTx(params: {
  parsed: Transaction;
  usdcIssuer: string;
  maxFeeBumpStroops: number;
}): {
  innerFeeStroops: number;
  feeBumpMaxFeeStroops: number;
  hasChangeTrust: boolean;
  destAmountUsdc: string;
  sendMaxXlm: string;
} {
  const { parsed, usdcIssuer, maxFeeBumpStroops } = params;
  const ops = parsed.operations || [];
  if (ops.length < 1 || ops.length > 2) {
    throw new Error('SDEX conversion tx must contain 1 or 2 operations.');
  }
  const innerFeeStroops = Number(parsed.fee || 0);
  if (!Number.isFinite(innerFeeStroops) || innerFeeStroops <= 0) {
    throw new Error('Invalid inner Stellar transaction fee.');
  }
  if (innerFeeStroops > maxFeeBumpStroops) {
    throw new Error(
      `FEE_BUMP_CAP_EXCEEDED: Inner transaction fee (${innerFeeStroops} stroops) exceeds relayer cap (${maxFeeBumpStroops} stroops).`
    );
  }

  let hasChangeTrust = false;
  let pathOp: any;
  if (ops.length === 2) {
    const trustOp = ops[0] as any;
    if (trustOp?.type !== 'changeTrust') {
      throw new Error(`Rejected unauthorized first operation "${trustOp?.type}".`);
    }
    const line = trustOp.line;
    if (
      !line ||
      String(line.code || '').toUpperCase() !== 'USDC' ||
      String(line.issuer || '').toUpperCase() !== usdcIssuer.toUpperCase()
    ) {
      throw new Error('SDEX changeTrust may only add the official Stellar USDC trustline.');
    }
    hasChangeTrust = true;
    pathOp = ops[1] as any;
  } else {
    pathOp = ops[0] as any;
  }

  if (pathOp?.type !== 'pathPaymentStrictReceive') {
    throw new Error(`Rejected unauthorized Stellar operation "${pathOp?.type}".`);
  }
  if (String(pathOp.destination || '') !== parsed.source) {
    throw new Error(
      'SDEX_DESTINATION_MISMATCH: Self-conversion destination must strictly match the signer account.'
    );
  }
  const sendAsset = pathOp.sendAsset;
  const destAsset = pathOp.destAsset;
  if (!sendAsset || typeof sendAsset.isNative !== 'function' || !sendAsset.isNative()) {
    throw new Error('SDEX conversion sendAsset must be native XLM.');
  }
  if (
    !destAsset ||
    String(destAsset.code || '').toUpperCase() !== 'USDC' ||
    String(destAsset.issuer || '').toUpperCase() !== usdcIssuer.toUpperCase()
  ) {
    throw new Error('SDEX conversion destAsset must be official Stellar USDC.');
  }
  if (!(Number(pathOp.destAmount) > 0) || !(Number(pathOp.sendMax) > 0)) {
    throw new Error('SDEX conversion amounts must be positive.');
  }

  const feeBumpMaxFeeStroops = Math.min(
    Math.max(innerFeeStroops + 50_000, 100_000),
    maxFeeBumpStroops
  );
  return {
    innerFeeStroops,
    feeBumpMaxFeeStroops,
    hasChangeTrust,
    destAmountUsdc: String(pathOp.destAmount),
    sendMaxXlm: String(pathOp.sendMax),
  };
}

/**
 * Pure anti-drain security validator for 0-gas Fee-Bump Classic Stellar USDC trustline setup.
 * Strictly allows ONLY 1 `changeTrust` operation adding the official Stellar USDC asset
 * (never removing a trustline, never adding arbitrary assets or extra operations).
 */
export function validateClassicAddUsdcTrustlineTx(params: {
  parsed: Transaction;
  usdcIssuer: string;
  maxFeeBumpStroops: number;
}): {
  innerFeeStroops: number;
  feeBumpMaxFeeStroops: number;
} {
  const { parsed, usdcIssuer, maxFeeBumpStroops } = params;
  const ops = parsed.operations || [];
  if (ops.length !== 1) {
    throw new Error('USDC trustline tx must contain exactly 1 operation.');
  }
  const innerFeeStroops = Number(parsed.fee || 0);
  if (!Number.isFinite(innerFeeStroops) || innerFeeStroops <= 0) {
    throw new Error('Invalid inner Stellar transaction fee.');
  }
  if (innerFeeStroops > maxFeeBumpStroops) {
    throw new Error(
      `FEE_BUMP_CAP_EXCEEDED: Inner transaction fee (${innerFeeStroops} stroops) exceeds relayer cap (${maxFeeBumpStroops} stroops).`
    );
  }
  const op = ops[0] as any;
  if (op?.type !== 'changeTrust') {
    throw new Error(`Rejected unauthorized Stellar operation "${op?.type}".`);
  }
  const line = op.line;
  if (
    !line ||
    String(line.code || '').toUpperCase() !== 'USDC' ||
    String(line.issuer || '').toUpperCase() !== usdcIssuer.toUpperCase()
  ) {
    throw new Error('Trustline operation may only add the official Stellar USDC trustline.');
  }
  if (op.limit !== undefined && (!Number.isFinite(Number(op.limit)) || Number(op.limit) <= 0)) {
    throw new Error('Trustline removal (limit 0) is not permitted via gasless setup.');
  }
  const feeBumpMaxFeeStroops = Math.min(
    Math.max(innerFeeStroops + 50_000, 100_000),
    maxFeeBumpStroops
  );
  return {
    innerFeeStroops,
    feeBumpMaxFeeStroops,
  };
}

export function serializeSnarkjsProofForStellar(proof: {
  pi_a: string[];
  pi_b: string[][];
  pi_c: string[];
}) {
  const proofA = new Uint8Array(64);
  proofA.set(fieldDecToBe32(proof.pi_a[0]!), 0);
  proofA.set(fieldDecToBe32(proof.pi_a[1]!), 32);

  // Soroban Protocol 25+ BN254 G2 layout: x.c1_be || x.c0_be || y.c1_be || y.c0_be
  const proofB = new Uint8Array(128);
  proofB.set(fieldDecToBe32(proof.pi_b[0]![1]!), 0);
  proofB.set(fieldDecToBe32(proof.pi_b[0]![0]!), 32);
  proofB.set(fieldDecToBe32(proof.pi_b[1]![1]!), 64);
  proofB.set(fieldDecToBe32(proof.pi_b[1]![0]!), 96);

  const proofC = new Uint8Array(64);
  proofC.set(fieldDecToBe32(proof.pi_c[0]!), 0);
  proofC.set(fieldDecToBe32(proof.pi_c[1]!), 32);

  return { proofA, proofB, proofC };
}

function decodeSorobanPolicyStruct(
  raw: any,
  tokenContractId: string,
  decimals: number
): DecodedStellarTokenPolicy {
  if (!raw || typeof raw !== 'object') {
    return {
      exists: false,
      tokenContractId,
      maxTxBaseUnits: '0',
      maxTx: 0,
      dailyCapBaseUnits: '0',
      dailyCap: 0,
      spentTodayBaseUnits: '0',
      spentToday: 0,
      remainingDaily: 0,
      dayWindowStartTs: 0,
      paused: false,
    };
  }
  const maxTxBase = BigInt(raw.max_tx_amount ?? 0);
  const dailyCapBase = BigInt(raw.daily_cap_amount ?? 0);
  const spentRawBase = BigInt(raw.spent_today_amount ?? 0);
  const windowStart = Number(raw.day_window_start_ts ?? 0);
  const paused = Boolean(raw.paused);
  const nowSec = Math.floor(Date.now() / 1000);
  const effectiveSpent = nowSec - windowStart >= DAILY_WINDOW_SECONDS ? 0n : spentRawBase;
  const remaining = dailyCapBase > effectiveSpent ? dailyCapBase - effectiveSpent : 0n;
  const scale = 10 ** Math.max(0, Math.min(12, decimals));

  return {
    exists: true,
    tokenContractId,
    maxTxBaseUnits: maxTxBase.toString(),
    maxTx: Number(maxTxBase) / scale,
    dailyCapBaseUnits: dailyCapBase.toString(),
    dailyCap: Number(dailyCapBase) / scale,
    spentTodayBaseUnits: effectiveSpent.toString(),
    spentToday: Number(effectiveSpent) / scale,
    remainingDaily: Number(remaining) / scale,
    dayWindowStartTs: windowStart,
    paused,
  };
}

function decodeVaultErrorFromMessage(msg: string): string {
  const m = msg.match(/Error\(Contract,\s*#(\d+)\)/i);
  if (!m) return msg;
  const code = Number(m[1]);
  const map: Record<number, string> = {
    1: 'Stellar vault is already initialized.',
    2: 'Stellar vault is not initialized yet.',
    3: 'Invalid BN254 identity commitment hash.',
    4: 'Invalid spending limits (per-tx cap cannot exceed daily cap).',
    5: 'Transfer amount must be greater than zero.',
    6: 'Stellar vault is currently paused (emergency kill-switch active).',
    7: 'No on-chain spending policy is configured for this token yet.',
    8: 'This token spending policy is currently paused.',
    9: 'Transfer exceeds the on-chain per-transaction spending cap.',
    10: 'Transfer exceeds the on-chain rolling 24-hour daily spending cap.',
    11: 'Replay rejected: this ZK nonce has already been consumed on-chain.',
    12: 'On-chain BN254 Groth16 zero-knowledge proof verification failed.',
    13: 'Arithmetic overflow.',
    14: 'This ZK transfer proof expired before execution. Please sign a fresh transfer.',
    15: 'Recipient address cannot be the same vault contract.',
    16: 'Invalid vault owner address.',
    17: 'No pending owner transfer proposal exists on this vault.',
  };
  return map[code] ? `${map[code]} (VaultError #${code})` : msg;
}

@Injectable()
export class StellarVaultService {
  private readonly cachedRelayerByNetwork = new Map<StellarNetworkId, Keypair | null>();
  private readonly serversByUrl = new Map<string, sorobanRpc.Server>();
  private readonly lastFaucetByVault = new Map<string, number>();

  constructor(private readonly coingecko: CoinGeckoAnalystService) {}

  getNetwork(override?: string | null): StellarNetworkId {
    return override ? normalizeStellarNetwork(override, getStellarNetwork()) : getStellarNetwork();
  }

  getServer(networkOverride?: StellarNetworkId): sorobanRpc.Server {
    const network = this.getNetwork(networkOverride);
    return getHealthySorobanServer(network);
  }

  getRelayerKeypair(networkOverride?: string | null): Keypair | null {
    const network = this.getNetwork(networkOverride);
    if (this.cachedRelayerByNetwork.has(network)) {
      return this.cachedRelayerByNetwork.get(network) ?? null;
    }
    const secret = getStellarRelayerSecretKey(network);
    if (secret && /^S[A-Z2-7]{55}$/.test(secret)) {
      try {
        const kp = Keypair.fromSecret(secret);
        this.cachedRelayerByNetwork.set(network, kp);
        return kp;
      } catch {
        // invalid key
      }
    }
    this.cachedRelayerByNetwork.set(network, null);
    return null;
  }

  private requireConfiguredEnv(network: StellarNetworkId) {
    const envCfg = getStellarEnvironmentConfig(network);
    if (!envCfg.configured || !envCfg.factoryContractId) {
      throw new Error(
        `Stellar ${network} is not fully configured. Missing: ${envCfg.missingEnvKeys.join(', ')}`
      );
    }
    return {
      ...envCfg,
      factoryContractId: envCfg.factoryContractId,
    };
  }

  private async simulateReadOnly(
    _server: sorobanRpc.Server,
    networkPassphrase: string,
    contractId: string,
    method: string,
    args: xdr.ScVal[]
  ): Promise<any | null> {
    const relayer = this.getRelayerKeypair();
    const dummyPub = relayer
      ? relayer.publicKey()
      : Keypair.fromRawEd25519Seed(Buffer.alloc(32, 1)).publicKey();
    const dummySource = new Account(dummyPub, '0');
    const contract = new Contract(contractId);
    const tx = new TransactionBuilder(dummySource, {
      fee: BASE_FEE,
      networkPassphrase,
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(30)
      .build();

    const inferredNet: StellarNetworkId = /test/i.test(networkPassphrase) ? 'testnet' : 'mainnet';
    const sim = await withSorobanRpcFailover(inferredNet, (rpcServer) =>
      rpcServer.simulateTransaction(tx)
    );
    if (sorobanRpc.Api.isSimulationError(sim)) {
      return null;
    }
    const retval = (sim as sorobanRpc.Api.SimulateTransactionSuccessResponse).result?.retval;
    if (!retval) return null;
    return scValToNative(retval);
  }

  private async submitAndConfirm(
    server: sorobanRpc.Server,
    tx: Transaction | ReturnType<typeof TransactionBuilder.buildFeeBumpTransaction>,
    network: StellarNetworkId
  ): Promise<{ txHash: string; explorerUrl: string; ledger: number }> {
    const sendRes = await server.sendTransaction(tx);
    if (sendRes.status === 'ERROR') {
      const errDetail = sendRes.errorResult
        ? String((sendRes.errorResult as any)?.result ?? sendRes.errorResult)
        : 'Soroban RPC rejected transaction';
      throw new Error(`Stellar transaction submission failed: ${errDetail}`);
    }
    const txHash = sendRes.hash;

    for (let i = 0; i < 30; i++) {
      const poll = await server.getTransaction(txHash);
      if (poll.status === sorobanRpc.Api.GetTransactionStatus.SUCCESS) {
        const explorerBase = getStellarExplorerBaseUrl(network);
        return {
          txHash,
          explorerUrl: explorerBase ? `${explorerBase}/tx/${txHash}` : '',
          ledger: poll.ledger,
        };
      }
      if (poll.status === sorobanRpc.Api.GetTransactionStatus.FAILED) {
        throw new Error(`Stellar transaction ${txHash} failed on ledger.`);
      }
      await new Promise((r) => setTimeout(r, 1_000));
    }
    throw new Error(`Timed out waiting for Stellar transaction ${txHash} confirmation.`);
  }

  private async ensureAccountExistsOnLedger(
    ownerAddress: string,
    network: StellarNetworkId,
    callerPrincipalKey?: string | null,
    vaultOwnerForPreFundCheck?: string | null
  ): Promise<{
    exists: boolean;
    createdByRelayer: boolean;
    activationAdvance?: {
      relayerAddress: string;
      amountXlm: number;
      amountBaseUnits: string;
    };
  }> {
    const server = this.getServer(network);
    try {
      await server.getAccount(ownerAddress);
      return { exists: true, createdByRelayer: false };
    } catch {
      // Account does not yet exist on ledger
    }

    // On Testnet, fund/create the owner account automatically via Friendbot (or relayer fallback)
    if (network === 'testnet') {
      const friendbotUrl = getStellarFriendbotUrl(network);
      if (friendbotUrl) {
        try {
          const res = await fetch(
            `${friendbotUrl}?addr=${encodeURIComponent(ownerAddress)}`,
            { signal: AbortSignal.timeout(12_000) }
          );
          if (res.ok) {
            await server.getAccount(ownerAddress);
            return { exists: true, createdByRelayer: false };
          }
        } catch {
          // fall through to relayer createAccount fallback on Testnet
        }
      }
    }

    // Mainnet anti-drain guard: never allow unauthenticated or repeated Mainnet `createAccount` calls.
    // Exception: when the user's own deterministic Soroban Vault (`C_vault`, owned by either their
    // Classic `G...` key OR their CAP-0051 Passkey Smart-Account `C...`) already holds >= 1.5 XLM
    // on-chain, allow a one-time self-reimbursing 1.05 XLM activation advance so the user can
    // deploy/bridge their own funds without external top-up.
    let selfReimbursedFromPreFundedVault = false;
    if (network === 'mainnet') {
      const envCfg = getStellarEnvironmentConfig(network);
      const sponsored = isStellarMainnetAccountActivationSponsored();
      if (!sponsored) {
        let preFundedVaultXlm = 0;
        const effectiveVaultOwner =
          vaultOwnerForPreFundCheck &&
          (isValidStellarAccountId(vaultOwnerForPreFundCheck) ||
            isValidStellarContractId(vaultOwnerForPreFundCheck))
            ? vaultOwnerForPreFundCheck
            : ownerAddress;
        if (
          envCfg.factoryContractId &&
          envCfg.nativeSacId &&
          (isValidStellarAccountId(effectiveVaultOwner) ||
            isValidStellarContractId(effectiveVaultOwner))
        ) {
          const vaultContractId = deriveStellarVaultContractId(
            envCfg.factoryContractId,
            effectiveVaultOwner,
            envCfg.networkPassphrase
          );
          const rawBal = await this.simulateReadOnly(
            server,
            envCfg.networkPassphrase,
            envCfg.nativeSacId,
            'balance',
            [Address.fromString(vaultContractId).toScVal()]
          ).catch(() => null);
          if (rawBal !== null && rawBal !== undefined) {
            preFundedVaultXlm = Number(BigInt(rawBal)) / STELLAR_STROOPS_PER_XLM;
          }
        }
        if (preFundedVaultXlm >= 1.5) {
          selfReimbursedFromPreFundedVault = true;
        } else {
          throw new Error(
            `MAINNET_ACCOUNT_NOT_ACTIVATED: Send at least 1.5 XLM to your Stellar owner address (${ownerAddress}) to activate it on Stellar Mainnet before deploying your vault.`
          );
        }
      }
      const cleanPrincipal = String(callerPrincipalKey || '').trim().toLowerCase();
      if (!cleanPrincipal) {
        throw new Error(
          'AUTH_REQUIRED: Authenticated user session required for one-time Stellar Mainnet account activation.'
        );
      }
      const activationKey = `stellar_mainnet_activated_${cleanPrincipal}`;
      const alreadyActivated = await getProtocolObjectId(activationKey, '').catch(() => '');
      if (alreadyActivated && alreadyActivated !== ownerAddress) {
        throw new Error(
          `MAINNET_ACTIVATION_LIMIT_REACHED: Your account has already used its one-time sponsored Stellar Mainnet activation (${alreadyActivated}). Fund ${ownerAddress} directly with 1.5 XLM.`
        );
      }
    }

    // Relayer-sponsored account activation (1.5 XLM on Testnet, minimal 1.05 XLM on Mainnet)
    const relayer = this.getRelayerKeypair(network);
    if (!relayer) {
      throw new Error(
        `Owner account ${ownerAddress} is not yet activated on Stellar ${network}, and no relayer key is configured.`
      );
    }
    const passphrase = getStellarNetworkPassphrase(network);
    const relayerAcc = await server.getAccount(relayer.publicKey());
    const startingBalance = network === 'mainnet' ? '1.05' : '1.5';
    const createTx = new TransactionBuilder(relayerAcc, {
      fee: '100000',
      networkPassphrase: passphrase,
    })
      .addOperation(
        Operation.createAccount({
          destination: ownerAddress,
          startingBalance,
        })
      )
      .setTimeout(60)
      .build();
    createTx.sign(relayer);
    await this.submitAndConfirm(server, createTx, network);

    if (network === 'mainnet' && callerPrincipalKey) {
      await saveProtocolObjectId(
        `stellar_mainnet_activated_${String(callerPrincipalKey).trim().toLowerCase()}`,
        ownerAddress,
        selfReimbursedFromPreFundedVault
          ? 'One-time self-reimbursing Stellar Mainnet activation from pre-funded vault'
          : 'One-time sponsored Stellar Mainnet owner account activation'
      ).catch(() => {});
    }
    return {
      exists: true,
      createdByRelayer: true,
      ...(selfReimbursedFromPreFundedVault
        ? {
            activationAdvance: {
              relayerAddress: relayer.publicKey(),
              amountXlm: 1.05,
              amountBaseUnits: '10500000',
            },
          }
        : {}),
    };
  }

  private async transferSacFromRelayer(params: {
    tokenContractId: string;
    recipientAddress: string;
    amountBaseUnits: bigint;
    network: StellarNetworkId;
  }): Promise<{ txHash: string; explorerUrl: string }> {
    const relayer = this.getRelayerKeypair(params.network);
    if (!relayer) {
      throw new Error(`No Stellar ${params.network} relayer configured.`);
    }
    const server = this.getServer(params.network);
    const passphrase = getStellarNetworkPassphrase(params.network);
    const relayerAcc = await server.getAccount(relayer.publicKey());
    const sac = new Contract(params.tokenContractId);
    const rawTx = new TransactionBuilder(relayerAcc, {
      fee: BASE_FEE,
      networkPassphrase: passphrase,
    })
      .addOperation(
        sac.call(
          'transfer',
          Address.fromString(relayer.publicKey()).toScVal(),
          Address.fromString(params.recipientAddress).toScVal(),
          nativeToScVal(params.amountBaseUnits, { type: 'i128' })
        )
      )
      .setTimeout(60)
      .build();

    const prepared = await server.prepareTransaction(rawTx);
    prepared.sign(relayer);
    const confirmed = await this.submitAndConfirm(server, prepared, params.network);
    return { txHash: confirmed.txHash, explorerUrl: confirmed.explorerUrl };
  }

  async getRailStatus(networkOverride?: string) {
    const network = this.getNetwork(networkOverride);
    const envCfg = getStellarEnvironmentConfig(network);
    const relayer = this.getRelayerKeypair(network);

    let relayerBalanceXlm: number | null = null;
    let factoryLive = false;
    let protocolVersion: number | null = null;

    if (envCfg.rpcUrl) {
      try {
        const server = this.getServer(network);
        const latest = await server.getLatestLedger();
        const parsedProto = Number(latest.protocolVersion);
        protocolVersion = Number.isFinite(parsedProto) ? parsedProto : null;

        if (relayer && envCfg.nativeSacId && envCfg.networkPassphrase) {
          const bal = await this.simulateReadOnly(
            server,
            envCfg.networkPassphrase,
            envCfg.nativeSacId,
            'balance',
            [Address.fromString(relayer.publicKey()).toScVal()]
          );
          if (bal !== null && bal !== undefined) {
            relayerBalanceXlm = Number((Number(BigInt(bal)) / STELLAR_STROOPS_PER_XLM).toFixed(4));
          }
        }
        if (envCfg.factoryContractId && envCfg.networkPassphrase) {
          const wasmHash = await this.simulateReadOnly(
            server,
            envCfg.networkPassphrase,
            envCfg.factoryContractId,
            'get_vault_wasm_hash',
            []
          );
          factoryLive = Boolean(wasmHash);
        }
      } catch {
        // non-fatal RPC status check
      }
    }

    return {
      ok: true,
      rail: 'stellar',
      network,
      vaultVersion: envCfg.vaultVersion,
      rpcUrl: envCfg.rpcUrl || null,
      fallbackRpcUrls: getStellarFallbackRpcUrls(network),
      explorerBaseUrl: envCfg.explorerBaseUrl || null,
      protocolVersion,
      factoryContractId: envCfg.factoryContractId,
      vaultWasmHash: envCfg.vaultWasmHash,
      passkeyWasmHash: envCfg.passkeyWasmHash,
      passkeyGuardrailEnabled: Boolean(envCfg.passkeyWasmHash),
      factoryConfigured: envCfg.configured,
      factoryLive,
      nativeSacId: envCfg.nativeSacId || null,
      usdcSacId: envCfg.usdcSacId || null,
      missingEnvKeys: envCfg.missingEnvKeys,
      factoryExplorerUrl:
        envCfg.factoryContractId && envCfg.explorerBaseUrl
          ? `${envCfg.explorerBaseUrl}/contract/${envCfg.factoryContractId}`
          : null,
      relayerAddress: relayer?.publicKey() || null,
      relayerBalanceXlm,
      zkCircuit: {
        curve: 'BN254',
        protocol: 'Groth16',
        verifier: 'Stellar Protocol 25+ native Soroban env.crypto().bn254() pairing_check',
        domainTag: getStellarIntentDomainTag(network, envCfg.vaultVersion),
        chainDomainScalar: getStellarChainDomain().toString(),
        publicInputs: ['identity_hash', 'intent_hash'],
      },
    };
  }

  async deriveStellarIdentityFromMasterWitness(masterW: string | bigint) {
    const poseidon = await getPoseidon();
    const chainDomain = getStellarChainDomain();
    const wStellar = poseidon.F.toObject(poseidon([BigInt(masterW), chainDomain])) as bigint;
    const identityHashField = poseidon.F.toObject(poseidon([wStellar])) as bigint;
    const identityHashBe = fieldDecToBe32(identityHashField.toString());
    return {
      wStellar: wStellar.toString(),
      identityHashDec: identityHashField.toString(),
      identityHashBe,
      identityHashHex: '0x' + Buffer.from(identityHashBe).toString('hex'),
    };
  }

  async generateProofForStellarIntent(params: {
    wStellar: string | bigint;
    vaultContractId: string;
    tokenContractId: string;
    recipientAddress: string;
    amountBaseUnits: bigint;
    nonceHex?: string;
    validUntil?: bigint | number | null;
  }) {
    const poseidon = await getPoseidon();
    const wBig = BigInt(params.wStellar);
    const identityHashField = poseidon.F.toObject(poseidon([wBig])) as bigint;
    const identityHashBe = fieldDecToBe32(identityHashField.toString());

    const nonce = params.nonceHex
      ? Uint8Array.from(Buffer.from(params.nonceHex.replace(/^0x/i, ''), 'hex'))
      : Uint8Array.from(crypto.randomBytes(32));

    const intentHashBe = computeStellarIntentHash({
      vaultContractId: params.vaultContractId,
      tokenContractId: params.tokenContractId,
      nonce,
      amountBaseUnits: params.amountBaseUnits,
      recipientAddress: params.recipientAddress,
      validUntil: params.validUntil,
    });
    const intentField = bytesToBigIntBE(intentHashBe);

    const { proof, publicSignals } = await snarkjs.groth16.fullProve(
      {
        w: wBig.toString(),
        identity_hash: identityHashField.toString(),
        intent_hash: intentField.toString(),
      },
      CIRCUIT_WASM_PATH,
      CIRCUIT_ZKEY_PATH
    );

    const vk = JSON.parse(fs.readFileSync(CIRCUIT_VK_PATH, 'utf8'));
    const valid = await snarkjs.groth16.verify(vk, publicSignals, proof);
    if (!valid) {
      throw new Error('Generated Stellar Groth16 proof failed local snarkjs verification.');
    }

    const serialized = serializeSnarkjsProofForStellar(proof);
    return {
      nonceHex: Buffer.from(nonce).toString('hex'),
      nonce,
      identityHashBe,
      identityHashHex: '0x' + Buffer.from(identityHashBe).toString('hex'),
      intentHashBe,
      intentHashHex: '0x' + Buffer.from(intentHashBe).toString('hex'),
      proofA: serialized.proofA,
      proofB: serialized.proofB,
      proofC: serialized.proofC,
      proofAHex: Buffer.from(serialized.proofA).toString('hex'),
      proofBHex: Buffer.from(serialized.proofB).toString('hex'),
      proofCHex: Buffer.from(serialized.proofC).toString('hex'),
      publicSignals,
    };
  }

  async getVaultByOwner(
    ownerAddress: string,
    networkOverride?: string
  ): Promise<StellarVaultByOwnerResult> {
    const network = this.getNetwork(networkOverride);
    const envCfg = getStellarEnvironmentConfig(network);
    const explorerBase = envCfg.explorerBaseUrl;

    if (!envCfg.configured || !envCfg.factoryContractId) {
      return {
        exists: false,
        network,
        vaultVersion: envCfg.vaultVersion,
        programConfigured: false,
        factoryContractId: envCfg.factoryContractId,
        vaultWasmHash: envCfg.vaultWasmHash,
        missingEnvKeys: envCfg.missingEnvKeys,
        ownerAddress,
        vaultContractId: '',
        vault: null,
        tokens: [
          {
            contractId: envCfg.nativeSacId,
            symbol: 'XLM',
            name: 'Stellar Lumens (SAC)',
            decimals: 7,
            amount: 0,
            formattedBalance: '0.0000 XLM',
            valueUsd: null,
            isNative: true,
          },
          ...(envCfg.usdcSacId
            ? [
                {
                  contractId: envCfg.usdcSacId,
                  symbol: 'USDC',
                  name: 'USD Coin (Stellar SAC)',
                  decimals: 7,
                  amount: 0,
                  formattedBalance: '0.00 USDC',
                  valueUsd: 0,
                  tokenPolicy: null,
                },
              ]
            : []),
        ],
        explorerVaultUrl: null,
        rpcWarning: `Stellar ${network} is not configured yet. Missing env keys: ${envCfg.missingEnvKeys.join(', ')}.`,
      };
    }

    const vaultContractId = deriveStellarVaultContractId(
      envCfg.factoryContractId,
      ownerAddress,
      envCfg.networkPassphrase
    );
    const explorerVaultUrl = explorerBase ? `${explorerBase}/contract/${vaultContractId}` : null;
    const explorerOwnerUrl = explorerBase
      ? `${explorerBase}/${isValidStellarContractId(ownerAddress) ? 'contract' : 'account'}/${ownerAddress}`
      : '';

    const xlmPricePromise = this.coingecko
      .getSimplePrices(['stellar'], ['usd'])
      .then((r) => Number(r.data?.stellar?.usd ?? NaN))
      .catch(() => NaN);

    try {
      const server = this.getServer(network);
      const [xlmPriceUsd, rawVaultView, rawUsdcBal, rawUsdcPolicy, horizonOwner] = await Promise.all([
        xlmPricePromise,
        this.simulateReadOnly(server, envCfg.networkPassphrase, vaultContractId, 'get_vault', []),
        envCfg.usdcSacId
          ? this.simulateReadOnly(server, envCfg.networkPassphrase, envCfg.usdcSacId, 'balance', [
              Address.fromString(vaultContractId).toScVal(),
            ])
          : Promise.resolve(null),
        envCfg.usdcSacId
          ? this.simulateReadOnly(
              server,
              envCfg.networkPassphrase,
              vaultContractId,
              'get_token_policy',
              [Address.fromString(envCfg.usdcSacId).toScVal()]
            )
          : Promise.resolve(null),
        isValidStellarAccountId(ownerAddress)
          ? this.getAccountHorizonStatus(ownerAddress, network).catch(() => null)
          : Promise.resolve(null),
      ]);

      const isMainnet = network === 'mainnet';
      const validXlmPrice = isMainnet && Number.isFinite(xlmPriceUsd) ? xlmPriceUsd : null;
      const usdcStroops = rawUsdcBal !== null && rawUsdcBal !== undefined ? BigInt(rawUsdcBal) : 0n;
      const usdcAmount = Number(usdcStroops) / STELLAR_STROOPS_PER_XLM;
      const usdcPolicy = envCfg.usdcSacId
        ? decodeSorobanPolicyStruct(rawUsdcPolicy, envCfg.usdcSacId, 7)
        : null;
      const ownerAccount =
        horizonOwner && typeof horizonOwner.exists === 'boolean'
          ? {
              exists: Boolean(horizonOwner.exists),
              nativeBalanceXlm: Number(Number(horizonOwner.nativeBalanceXlm ?? 0).toFixed(6)),
              spendableXlm: Math.max(0, Number(Number(horizonOwner.spendableXlm ?? 0).toFixed(6))),
              usdcBalance: Math.max(0, Number(Number(horizonOwner.usdcBalance ?? 0).toFixed(6))),
              subentryCount: Number(horizonOwner.subentryCount ?? 0),
            }
          : null;
      const ownerSpendableXlm = ownerAccount?.exists ? ownerAccount.spendableXlm : 0;
      const ownerTotalXlm = ownerAccount?.exists ? ownerAccount.nativeBalanceXlm : 0;
      const ownerUsdcBal = ownerAccount?.exists ? ownerAccount.usdcBalance : 0;
      const horizonExtraAssets = Array.isArray((horizonOwner as any)?.extraAssets)
        ? ((horizonOwner as any).extraAssets as Array<{
            code: string;
            issuer: string;
            balance: number;
          }>)
        : [];

      const buildExtraStellarTokens = (): StellarVaultTokenBalance[] => {
        const extraRows: StellarVaultTokenBalance[] = [];
        let hasUsdtRow = false;
        const STELLAR_KNOWN_NAMES: Record<string, string> = {
          USDT: 'Tether USD (Stellar)',
          AQUA: 'Aquarius (Stellar)',
          SHX: 'Stronghold (Stellar)',
          YUSDC: 'Ultra Stellar yUSDC',
          EURC: 'Euro Coin (Stellar)',
          PYUSD: 'PayPal USD (Stellar)',
        };
        for (const item of horizonExtraAssets) {
          const code = String(item.code || '').trim().toUpperCase();
          const issuer = String(item.issuer || '').trim();
          const bal = Math.max(0, Number(item.balance || 0));
          if (!code || !issuer) continue;
          if (code === 'USDT') hasUsdtRow = true;
          if (bal <= 0 && code !== 'USDT') continue;
          let sacId = `${code}:${issuer}`;
          try {
            sacId = new Asset(item.code, issuer).contractId(envCfg.networkPassphrase);
          } catch {
            // keep canonical code:issuer identifier
          }
          const isUsdStable = code === 'USDT' || code === 'YUSDC' || code === 'PYUSD';
          extraRows.push({
            contractId: sacId,
            symbol: code,
            name: STELLAR_KNOWN_NAMES[code] || `${code} (Stellar)`,
            decimals: 7,
            amount: Number(bal.toFixed(6)),
            vaultAmount: 0,
            ownerSpendableAmount: Number(bal.toFixed(6)),
            ownerTotalAmount: Number(bal.toFixed(6)),
            formattedBalance: `${bal.toFixed(isUsdStable ? 2 : 4)} ${code}`,
            valueUsd: isMainnet && isUsdStable ? Number(bal.toFixed(2)) : null,
          });
        }
        if (!hasUsdtRow) {
          extraRows.unshift({
            contractId: 'stellar:USDT',
            symbol: 'USDT',
            name: 'Tether USD (Stellar)',
            decimals: 7,
            amount: 0,
            vaultAmount: 0,
            ownerSpendableAmount: 0,
            ownerTotalAmount: 0,
            formattedBalance: '0.00 USDT',
            valueUsd: isMainnet ? 0 : null,
          });
        }
        return extraRows;
      };
      const extraStellarTokens = buildExtraStellarTokens();

      if (!rawVaultView || !rawVaultView.config) {
        // Vault not yet deployed; still read live native SAC balance in case user pre-funded C_vault!
        const rawNativeBal = await this.simulateReadOnly(
          server,
          envCfg.networkPassphrase,
          envCfg.nativeSacId,
          'balance',
          [Address.fromString(vaultContractId).toScVal()]
        );
        if (rawNativeBal == null) {
          throw new Error('Could not verify the native Stellar vault balance.');
        }
        const nativeStroops = BigInt(rawNativeBal);
        const nativeXlm = Number(nativeStroops) / STELLAR_STROOPS_PER_XLM;
        // Reflect 100% of live on-chain balance (Soroban Vault C... + Classic Account G...) matching Stellar Expert
        const totalOnChainXlm = Number((nativeXlm + ownerTotalXlm).toFixed(6));
        const totalOnChainUsdc = Number((usdcAmount + ownerUsdcBal).toFixed(6));

        const result: StellarVaultByOwnerResult = {
          exists: false,
          network,
          vaultVersion: envCfg.vaultVersion,
          programConfigured: true,
          factoryContractId: envCfg.factoryContractId,
          vaultWasmHash: envCfg.vaultWasmHash,
          missingEnvKeys: [],
          ownerAddress,
          vaultContractId,
          vault: null,
          ownerAccount,
          tokens: [
            {
              contractId: envCfg.nativeSacId,
              symbol: 'XLM',
              name: 'Stellar Lumens (SAC)',
              decimals: 7,
              amount: totalOnChainXlm,
              vaultAmount: Number(nativeXlm.toFixed(6)),
              ownerSpendableAmount: ownerSpendableXlm,
              ownerTotalAmount: ownerTotalXlm,
              formattedBalance: `${totalOnChainXlm.toFixed(4)} XLM`,
              valueUsd: validXlmPrice !== null ? Number((totalOnChainXlm * validXlmPrice).toFixed(2)) : null,
              isNative: true,
            },
            ...(envCfg.usdcSacId
              ? [
                  {
                    contractId: envCfg.usdcSacId,
                    symbol: 'USDC',
                    name: 'USD Coin (Stellar SAC)',
                    decimals: 7,
                    amount: totalOnChainUsdc,
                    vaultAmount: Number(usdcAmount.toFixed(6)),
                    ownerSpendableAmount: ownerUsdcBal,
                    ownerTotalAmount: ownerUsdcBal,
                    formattedBalance: `${totalOnChainUsdc.toFixed(2)} USDC`,
                    valueUsd: isMainnet ? Number(totalOnChainUsdc.toFixed(2)) : null,
                    tokenPolicy: usdcPolicy,
                  },
                ]
              : []),
            ...extraStellarTokens,
          ],
          explorerVaultUrl,
        };
        return result;
      }

      const cfg = rawVaultView.config;
      const nativePol = decodeSorobanPolicyStruct(
        rawVaultView.native_policy,
        envCfg.nativeSacId,
        7
      );
      const nativeStroops = BigInt(rawVaultView.native_balance ?? 0);
      const nativeXlm = Number(nativeStroops) / STELLAR_STROOPS_PER_XLM;
      const totalOnChainXlm = Number((nativeXlm + ownerTotalXlm).toFixed(6));
      const totalOnChainUsdc = Number((usdcAmount + ownerUsdcBal).toFixed(6));
      const idBytes = cfg.identity_hash instanceof Uint8Array
        ? Buffer.from(cfg.identity_hash)
        : Buffer.from(cfg.identity_hash || []);
      const lastIntentBytes = cfg.last_intent_hash instanceof Uint8Array
        ? Buffer.from(cfg.last_intent_hash)
        : Buffer.from(cfg.last_intent_hash || []);

      const decoded: DecodedStellarVaultState = {
        vaultContractId,
        factoryContractId: envCfg.factoryContractId,
        version: Number(cfg.version ?? 1),
        owner: String(cfg.owner || ownerAddress),
        identityHashHex: '0x' + idBytes.toString('hex'),
        nativeTokenSacId: String(cfg.native_token || envCfg.nativeSacId),
        maxTxStroops: nativePol.maxTxBaseUnits,
        maxTxXlm: nativePol.maxTx,
        dailyCapStroops: nativePol.dailyCapBaseUnits,
        dailyCapXlm: nativePol.dailyCap,
        spentTodayStroops: nativePol.spentTodayBaseUnits,
        spentTodayXlm: nativePol.spentToday,
        remainingDailyXlm: nativePol.remainingDaily,
        dayWindowStartTs: nativePol.dayWindowStartTs,
        txCount: Number(cfg.tx_count ?? 0),
        paused: Boolean(cfg.paused),
        lastIntentHashHex: '0x' + lastIntentBytes.toString('hex'),
        nativeBalanceStroops: nativeStroops.toString(),
        nativeBalanceXlm: Number(nativeXlm.toFixed(6)),
        nativeValueUsd: validXlmPrice !== null ? Number((nativeXlm * validXlmPrice).toFixed(2)) : null,
        explorerVaultUrl: explorerVaultUrl || '',
        explorerOwnerUrl,
      };

      const tokens: StellarVaultTokenBalance[] = [
        {
          contractId: envCfg.nativeSacId,
          symbol: 'XLM',
          name: 'Stellar Lumens (SAC)',
          decimals: 7,
          amount: totalOnChainXlm,
          vaultAmount: Number(nativeXlm.toFixed(6)),
          ownerSpendableAmount: ownerSpendableXlm,
          ownerTotalAmount: ownerTotalXlm,
          formattedBalance: `${totalOnChainXlm.toFixed(4)} XLM`,
          valueUsd: validXlmPrice !== null ? Number((totalOnChainXlm * validXlmPrice).toFixed(2)) : null,
          isNative: true,
          tokenPolicy: nativePol,
        },
        ...(envCfg.usdcSacId
          ? [
              {
                contractId: envCfg.usdcSacId,
                symbol: 'USDC',
                name: 'USD Coin (Stellar SAC)',
                decimals: 7,
                amount: totalOnChainUsdc,
                vaultAmount: Number(usdcAmount.toFixed(6)),
                ownerSpendableAmount: ownerUsdcBal,
                ownerTotalAmount: ownerUsdcBal,
                formattedBalance: `${totalOnChainUsdc.toFixed(2)} USDC`,
                valueUsd: isMainnet ? Number(totalOnChainUsdc.toFixed(2)) : null,
                tokenPolicy: usdcPolicy,
              },
            ]
          : []),
        ...extraStellarTokens,
      ];

      const result: StellarVaultByOwnerResult = {
        exists: true,
        network,
        vaultVersion: Number(cfg.version ?? 1) >= 2 ? 'v2' : 'v1',
        programConfigured: true,
        factoryContractId: envCfg.factoryContractId,
        vaultWasmHash: envCfg.vaultWasmHash,
        missingEnvKeys: [],
        ownerAddress,
        vaultContractId,
        vault: decoded,
        ownerAccount,
        tokens,
        explorerVaultUrl,
      };
      return result;
    } catch (err) {
      // Never serve stored/cached Stellar balances when live RPC is unreachable — chain is the sole source of truth.
      throw err;
    }
  }

  async buildInitVaultTransaction(params: {
    ownerAddress: string;
    identityHashHex: string;
    maxTxXlm: number;
    dailyCapXlm: number;
    network?: string;
    callerPrincipalKey?: string | null;
  }) {
    const network = this.getNetwork(params.network);
    const envCfg = this.requireConfiguredEnv(network);
    const server = this.getServer(network);

    // Ensure the owner's device-local Ed25519 account exists on ledger so Soroban auth & fee-bump succeed
    const ensured = await this.ensureAccountExistsOnLedger(
      params.ownerAddress,
      network,
      params.callerPrincipalKey
    );

    const vaultContractId = deriveStellarVaultContractId(
      envCfg.factoryContractId,
      params.ownerAddress,
      envCfg.networkPassphrase
    );
    const idBuf = Buffer.from(params.identityHashHex.replace(/^0x/i, ''), 'hex');
    if (idBuf.length !== 32) {
      throw new Error('identityHashHex must be a 32-byte hex string');
    }
    const maxTxStroops = BigInt(Math.max(1, Math.round(params.maxTxXlm * STELLAR_STROOPS_PER_XLM)));
    const dailyCapStroops = BigInt(
      Math.max(Number(maxTxStroops), Math.round(params.dailyCapXlm * STELLAR_STROOPS_PER_XLM))
    );

    const ownerAccount = await server.getAccount(params.ownerAddress);
    const factory = new Contract(envCfg.factoryContractId);
    const createVaultOp =
      envCfg.vaultVersion === 'v2'
        ? factory.call(
            'create_vault',
            Address.fromString(params.ownerAddress).toScVal(),
            nativeToScVal(idBuf, { type: 'bytes' }),
            nativeToScVal(maxTxStroops, { type: 'i128' }),
            nativeToScVal(dailyCapStroops, { type: 'i128' })
          )
        : factory.call(
            'create_vault',
            Address.fromString(params.ownerAddress).toScVal(),
            nativeToScVal(idBuf, { type: 'bytes' }),
            Address.fromString(envCfg.nativeSacId).toScVal(),
            nativeToScVal(maxTxStroops, { type: 'i128' }),
            nativeToScVal(dailyCapStroops, { type: 'i128' })
          );

    const rawTx = new TransactionBuilder(ownerAccount, {
      fee: BASE_FEE,
      networkPassphrase: envCfg.networkPassphrase,
    })
      .addOperation(createVaultOp)
      .setTimeout(120)
      .build();

    const prepared = await server.prepareTransaction(rawTx);
    return {
      ok: true,
      network,
      vaultVersion: envCfg.vaultVersion,
      factoryContractId: envCfg.factoryContractId,
      vaultContractId,
      networkPassphrase: envCfg.networkPassphrase,
      feeBumpSponsored: Boolean(this.getRelayerKeypair(network)),
      transactionXdr: prepared.toXDR(),
      ...(ensured.activationAdvance ? { activationAdvance: ensured.activationAdvance } : {}),
    };
  }

  /**
   * Ensures a Classic Stellar `G...` bridge-hopper account exists on-ledger so a live Passkey-owned
   * (`C...`) Stellar ZK Vault holding >= 1.5 XLM can bridge out via NEAR Intents 1Click Memo payments
   * with zero manual user activation (1.05 XLM advance reimbursed immediately from the vault).
   */
  async ensureBridgeHopperAccountOnLedger(params: {
    deviceOwnerG: string;
    vaultOwnerAddress: string;
    network?: string;
    callerPrincipalKey?: string | null;
  }) {
    const network = this.getNetwork(params.network);
    const ensured = await this.ensureAccountExistsOnLedger(
      params.deviceOwnerG,
      network,
      params.callerPrincipalKey,
      params.vaultOwnerAddress
    );
    return {
      ok: true,
      network,
      deviceOwnerG: params.deviceOwnerG,
      alreadyActivated: !ensured.createdByRelayer,
      ...(ensured.activationAdvance ? { activationAdvance: ensured.activationAdvance } : {}),
    };
  }

  async buildUpdateVaultPolicyTransaction(params: {
    ownerAddress: string;
    maxTxXlm: number;
    dailyCapXlm: number;
    paused: boolean;
    network?: string;
  }) {
    const network = this.getNetwork(params.network);
    const envCfg = this.requireConfiguredEnv(network);
    const server = this.getServer(network);

    const vaultContractId = deriveStellarVaultContractId(
      envCfg.factoryContractId,
      params.ownerAddress,
      envCfg.networkPassphrase
    );
    const maxTxStroops = BigInt(Math.max(0, Math.round(params.maxTxXlm * STELLAR_STROOPS_PER_XLM)));
    const dailyCapStroops = BigInt(
      Math.max(Number(maxTxStroops), Math.round(params.dailyCapXlm * STELLAR_STROOPS_PER_XLM))
    );

    const ownerAccount = await server.getAccount(params.ownerAddress);
    const vault = new Contract(vaultContractId);
    const rawTx = new TransactionBuilder(ownerAccount, {
      fee: BASE_FEE,
      networkPassphrase: envCfg.networkPassphrase,
    })
      .addOperation(
        vault.call(
          'update_vault_policy',
          nativeToScVal(maxTxStroops, { type: 'i128' }),
          nativeToScVal(dailyCapStroops, { type: 'i128' }),
          nativeToScVal(Boolean(params.paused), { type: 'bool' })
        )
      )
      .setTimeout(120)
      .build();

    const prepared = await server.prepareTransaction(rawTx);
    return {
      ok: true,
      network,
      vaultContractId,
      networkPassphrase: envCfg.networkPassphrase,
      feeBumpSponsored: Boolean(this.getRelayerKeypair(network)),
      transactionXdr: prepared.toXDR(),
    };
  }

  async buildSetTokenPolicyTransaction(params: {
    ownerAddress: string;
    tokenContractId: string;
    decimals: number;
    maxTxUi: number;
    dailyCapUi: number;
    paused: boolean;
    network?: string;
  }) {
    const network = this.getNetwork(params.network);
    const envCfg = this.requireConfiguredEnv(network);
    const server = this.getServer(network);

    const vaultContractId = deriveStellarVaultContractId(
      envCfg.factoryContractId,
      params.ownerAddress,
      envCfg.networkPassphrase
    );
    const scale = 10 ** Math.max(0, Math.min(12, params.decimals));
    const maxTxBase = BigInt(Math.max(0, Math.round(params.maxTxUi * scale)));
    const dailyCapBase = BigInt(Math.max(Number(maxTxBase), Math.round(params.dailyCapUi * scale)));

    const ownerAccount = await server.getAccount(params.ownerAddress);
    const vault = new Contract(vaultContractId);
    const rawTx = new TransactionBuilder(ownerAccount, {
      fee: BASE_FEE,
      networkPassphrase: envCfg.networkPassphrase,
    })
      .addOperation(
        vault.call(
          'set_token_policy',
          Address.fromString(params.tokenContractId).toScVal(),
          nativeToScVal(maxTxBase, { type: 'i128' }),
          nativeToScVal(dailyCapBase, { type: 'i128' }),
          nativeToScVal(Boolean(params.paused), { type: 'bool' })
        )
      )
      .setTimeout(120)
      .build();

    const prepared = await server.prepareTransaction(rawTx);
    return {
      ok: true,
      network,
      vaultContractId,
      tokenContractId: params.tokenContractId,
      networkPassphrase: envCfg.networkPassphrase,
      feeBumpSponsored: Boolean(this.getRelayerKeypair(network)),
      transactionXdr: prepared.toXDR(),
    };
  }

  async buildOwnerWithdrawTransaction(params: {
    ownerAddress: string;
    tokenContractId: string;
    recipientAddress: string;
    amountBaseUnits: bigint;
    network?: string;
  }) {
    const network = this.getNetwork(params.network);
    const envCfg = this.requireConfiguredEnv(network);
    const server = this.getServer(network);

    const vaultContractId = deriveStellarVaultContractId(
      envCfg.factoryContractId,
      params.ownerAddress,
      envCfg.networkPassphrase
    );
    const ownerAccount = await server.getAccount(params.ownerAddress);
    const vault = new Contract(vaultContractId);
    const rawTx = new TransactionBuilder(ownerAccount, {
      fee: BASE_FEE,
      networkPassphrase: envCfg.networkPassphrase,
    })
      .addOperation(
        vault.call(
          'owner_withdraw',
          Address.fromString(params.tokenContractId).toScVal(),
          Address.fromString(params.recipientAddress).toScVal(),
          nativeToScVal(params.amountBaseUnits, { type: 'i128' })
        )
      )
      .setTimeout(120)
      .build();

    const prepared = await server.prepareTransaction(rawTx);
    return {
      ok: true,
      network,
      vaultContractId,
      networkPassphrase: envCfg.networkPassphrase,
      feeBumpSponsored: Boolean(this.getRelayerKeypair(network)),
      transactionXdr: prepared.toXDR(),
    };
  }

  async buildDepositToVaultTransaction(params: {
    ownerAddress: string;
    vaultOwnerAddress?: string | null;
    tokenContractId: string;
    amountBaseUnits: bigint;
    network?: string;
  }) {
    const network = this.getNetwork(params.network);
    const envCfg = this.requireConfiguredEnv(network);
    const server = this.getServer(network);

    const allowedTokens = new Set([envCfg.nativeSacId, envCfg.usdcSacId].filter(Boolean));
    if (!allowedTokens.has(params.tokenContractId)) {
      throw new Error(
        'Fee-bump vault deposits only support official Stellar XLM SAC and USDC SAC tokens.'
      );
    }
    if (params.amountBaseUnits <= 0n) {
      throw new Error('Deposit amountBaseUnits must be positive.');
    }

    const effectiveVaultOwner =
      params.vaultOwnerAddress &&
      (isValidStellarAccountId(params.vaultOwnerAddress) ||
        isValidStellarContractId(params.vaultOwnerAddress))
        ? params.vaultOwnerAddress.trim()
        : params.ownerAddress;

    const vaultContractId = deriveStellarVaultContractId(
      envCfg.factoryContractId,
      effectiveVaultOwner,
      envCfg.networkPassphrase
    );

    const ownerAccount = await server.getAccount(params.ownerAddress);
    const sac = new Contract(params.tokenContractId);
    const rawTx = new TransactionBuilder(ownerAccount, {
      fee: BASE_FEE,
      networkPassphrase: envCfg.networkPassphrase,
    })
      .addOperation(
        sac.call(
          'transfer',
          Address.fromString(params.ownerAddress).toScVal(),
          Address.fromString(vaultContractId).toScVal(),
          nativeToScVal(params.amountBaseUnits, { type: 'i128' })
        )
      )
      .setTimeout(120)
      .build();

    const prepared = await server.prepareTransaction(rawTx);
    return {
      ok: true,
      network,
      vaultContractId,
      tokenContractId: params.tokenContractId,
      networkPassphrase: envCfg.networkPassphrase,
      feeBumpSponsored: Boolean(this.getRelayerKeypair(network)),
      transactionXdr: prepared.toXDR(),
    };
  }

  async getAccountHorizonStatus(accountId: string, networkOverride?: string) {
    const network = this.getNetwork(networkOverride);
    const envCfg = getStellarEnvironmentConfig(network);
    const horizonUrl = (envCfg.horizonUrl || getStellarHorizonUrl(network) || '').replace(/\/+$/, '');
    if (!isValidStellarAccountId(accountId) || !horizonUrl) {
      return {
        ok: true,
        network,
        accountId,
        exists: false,
        nativeBalanceXlm: 0,
        spendableXlm: 0,
        hasUsdcTrustline: false,
        usdcBalance: 0,
        subentryCount: 0,
      };
    }
    try {
      const res = await fetch(`${horizonUrl}/accounts/${encodeURIComponent(accountId)}`, {
        signal: AbortSignal.timeout(8_000),
      });
      if (res.status === 404) {
        return {
          ok: true,
          network,
          accountId,
          exists: false,
          nativeBalanceXlm: 0,
          spendableXlm: 0,
          hasUsdcTrustline: false,
          usdcBalance: 0,
          subentryCount: 0,
        };
      }
      if (!res.ok) {
        throw new Error(`Horizon HTTP ${res.status}`);
      }
      const data = (await res.json()) as any;
      const subentryCount = Number(data?.subentry_count ?? 0);
      const balances: any[] = Array.isArray(data?.balances) ? data.balances : [];
      const nativeRow = balances.find((b) => b.asset_type === 'native');
      const usdcIssuer = envCfg.usdcIssuer || '';
      const usdcRow = usdcIssuer
        ? balances.find(
            (b) =>
              b.asset_code === 'USDC' &&
              String(b.asset_issuer || '').toUpperCase() === usdcIssuer.toUpperCase()
          )
        : null;
      const nativeBalanceXlm = Number(nativeRow?.balance || 0);
      const baseReserve = 1 + subentryCount * 0.5 + 0.05;
      const spendableXlm = Math.max(0, Number((nativeBalanceXlm - baseReserve).toFixed(7)));
      const extraAssets = balances
        .filter(
          (b) =>
            b &&
            b.asset_type !== 'native' &&
            b.asset_type !== 'liquidity_pool_shares' &&
            typeof b.asset_code === 'string' &&
            typeof b.asset_issuer === 'string' &&
            !(
              usdcIssuer &&
              String(b.asset_code).toUpperCase() === 'USDC' &&
              String(b.asset_issuer).toUpperCase() === usdcIssuer.toUpperCase()
            )
        )
        .map((b) => ({
          code: String(b.asset_code).trim(),
          issuer: String(b.asset_issuer).trim(),
          balance: Number(b.balance || 0),
        }));
      return {
        ok: true,
        network,
        accountId,
        exists: true,
        nativeBalanceXlm,
        spendableXlm,
        hasUsdcTrustline: Boolean(usdcRow),
        usdcBalance: Number(usdcRow?.balance || 0),
        extraAssets,
        subentryCount,
      };
    } catch {
      return {
        ok: true,
        network,
        accountId,
        exists: false,
        nativeBalanceXlm: 0,
        spendableXlm: 0,
        hasUsdcTrustline: false,
        usdcBalance: 0,
        subentryCount: 0,
      };
    }
  }

  /**
   * Builds a 0-gas-eligible 1-op Classic Stellar `Operation.changeTrust` transaction adding
   * the official Stellar USDC trustline to the caller's Classic `G...` account so Soroban
   * USDC SAC withdrawals from `C_vault` can hop through `G_owner` into NEAR Intents.
   */
  async buildAddUsdcTrustlineTransaction(params: {
    ownerAddress: string;
    network?: string;
  }) {
    const network = this.getNetwork(params.network);
    const envCfg = this.requireConfiguredEnv(network);
    const horizonUrl = (envCfg.horizonUrl || getStellarHorizonUrl(network) || '').replace(/\/+$/, '');
    if (!horizonUrl || !envCfg.usdcIssuer) {
      throw new Error(`Stellar ${network} Horizon URL or USDC issuer is not configured.`);
    }

    const accRes = await fetch(`${horizonUrl}/accounts/${encodeURIComponent(params.ownerAddress)}`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!accRes.ok) {
      throw new Error(
        `Stellar account ${params.ownerAddress.slice(0, 6)}… is not activated on Stellar ${network} yet.`
      );
    }
    const accData = (await accRes.json()) as any;
    const balances: any[] = Array.isArray(accData?.balances) ? accData.balances : [];
    const hasUsdcTrustline = balances.some(
      (b) =>
        b.asset_code === 'USDC' &&
        String(b.asset_issuer || '').toUpperCase() === envCfg.usdcIssuer.toUpperCase()
    );
    if (hasUsdcTrustline) {
      return {
        ok: true,
        network,
        networkPassphrase: envCfg.networkPassphrase,
        alreadyHasTrustline: true,
        transactionXdr: null,
      };
    }

    const nativeBal = Number(balances.find((b) => b.asset_type === 'native')?.balance || 0);
    const subentriesAfter = Number(accData?.subentry_count ?? 0) + 1;
    const requiredReserve = 1 + subentriesAfter * 0.5 + 0.05;
    if (nativeBal + 1e-6 < requiredReserve) {
      throw new Error(
        `Stellar account ${params.ownerAddress.slice(0, 6)}… holds ${nativeBal.toFixed(4)} XLM and needs at least ${requiredReserve.toFixed(2)} XLM reserve to establish the official USDC trustline.`
      );
    }

    const usdcAsset = new Asset('USDC', envCfg.usdcIssuer);
    const sourceAcc = new Account(params.ownerAddress, String(accData?.sequence || '0'));
    const tx = new TransactionBuilder(sourceAcc, {
      fee: BASE_FEE,
      networkPassphrase: envCfg.networkPassphrase,
    })
      .addOperation(Operation.changeTrust({ asset: usdcAsset }))
      .setTimeout(180)
      .build();

    return {
      ok: true,
      network,
      networkPassphrase: envCfg.networkPassphrase,
      alreadyHasTrustline: false,
      transactionXdr: tx.toXDR(),
    };
  }

  /**
   * Validates a device-signed 1-op Classic Stellar USDC trustline setup tx, wraps it in a
   * 0-gas Fee-Bump paid by the relayer, and submits to Stellar Horizon.
   */
  async relayClassicAddUsdcTrustlineTx(params: {
    signedTransactionXdr: string;
    network?: string;
  }) {
    const network = this.getNetwork(params.network);
    const envCfg = this.requireConfiguredEnv(network);
    const relayer = this.getRelayerKeypair(network);
    if (!relayer) {
      throw new Error(`No Stellar ${network} fee-bump relayer key configured.`);
    }
    const horizonUrl = (envCfg.horizonUrl || getStellarHorizonUrl(network) || '').replace(/\/+$/, '');
    if (!horizonUrl || !envCfg.usdcIssuer) {
      throw new Error(`Stellar ${network} Horizon URL or USDC issuer is not configured.`);
    }

    const parsed = TransactionBuilder.fromXDR(params.signedTransactionXdr, envCfg.networkPassphrase);
    if (!(parsed instanceof Transaction)) {
      throw new Error('Expected an inner signed Stellar Transaction.');
    }

    const validated = validateClassicAddUsdcTrustlineTx({
      parsed,
      usdcIssuer: envCfg.usdcIssuer,
      maxFeeBumpStroops: getStellarMaxFeeBumpStroops(network),
    });

    const feeBumpTx = TransactionBuilder.buildFeeBumpTransaction(
      relayer.publicKey(),
      String(validated.feeBumpMaxFeeStroops),
      parsed,
      envCfg.networkPassphrase
    );
    feeBumpTx.sign(relayer);

    const form = new URLSearchParams({ tx: feeBumpTx.toXDR() });
    const submitRes = await fetch(`${horizonUrl}/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      signal: AbortSignal.timeout(30_000),
    });
    const submitJson = (await submitRes.json().catch(() => ({}))) as any;
    if (!submitRes.ok || !submitJson?.hash) {
      const detail = submitJson?.extras?.result_codes
        ? JSON.stringify(submitJson.extras.result_codes)
        : submitJson?.detail || `HTTP ${submitRes.status}`;
      throw new Error(`Stellar Horizon rejected USDC trustline setup: ${detail}`);
    }
    const txHash = String(submitJson.hash);
    const explorerBase = getStellarExplorerBaseUrl(network);
    return {
      ok: true,
      network,
      txHash,
      explorerUrl: explorerBase ? `${explorerBase}/tx/${txHash}` : '',
    };
  }

  /**
   * Builds a 0-gas-eligible Classic Stellar SDEX transaction that optionally adds the official
   * USDC trustline (`Operation.changeTrust`) and atomically converts native XLM -> exact desired
   * USDC (`Operation.pathPaymentStrictReceive`) strictly into the caller's own `G...` account.
   */
  async buildConvertXlmToUsdcTransaction(params: {
    ownerAddress: string;
    destinationAmountUsdc: number;
    maxSendXlm?: number | null;
    network?: string;
  }) {
    const network = this.getNetwork(params.network);
    const envCfg = this.requireConfiguredEnv(network);
    const horizonUrl = (envCfg.horizonUrl || getStellarHorizonUrl(network) || '').replace(/\/+$/, '');
    if (!horizonUrl || !envCfg.usdcIssuer) {
      throw new Error(`Stellar ${network} Horizon URL or USDC issuer is not configured.`);
    }
    const destAmountNum = Number(params.destinationAmountUsdc);
    if (!Number.isFinite(destAmountNum) || destAmountNum <= 0) {
      throw new Error('destinationAmountUsdc must be greater than zero.');
    }
    const destAmountStr = destAmountNum.toFixed(7);

    const [accRes, pathRes] = await Promise.all([
      fetch(`${horizonUrl}/accounts/${encodeURIComponent(params.ownerAddress)}`, {
        signal: AbortSignal.timeout(10_000),
      }),
      fetch(
        `${horizonUrl}/paths/strict-receive?source_assets=native&destination_asset_type=credit_alphanum4&destination_asset_code=USDC&destination_asset_issuer=${encodeURIComponent(envCfg.usdcIssuer)}&destination_amount=${encodeURIComponent(destAmountStr)}`,
        { signal: AbortSignal.timeout(10_000) }
      ),
    ]);

    if (!accRes.ok) {
      throw new Error(
        `Stellar account ${params.ownerAddress.slice(0, 6)}… is not activated on Stellar ${network} yet.`
      );
    }
    if (!pathRes.ok) {
      throw new Error(`Could not fetch Stellar SDEX XLM->USDC conversion path (HTTP ${pathRes.status}).`);
    }
    const accData = (await accRes.json()) as any;
    const pathData = (await pathRes.json()) as any;
    const records: any[] = Array.isArray(pathData?._embedded?.records)
      ? pathData._embedded.records
      : [];
    const best = records
      .filter((r) => Number(r?.source_amount) > 0)
      .sort((a, b) => Number(a.source_amount) - Number(b.source_amount))[0];
    if (!best) {
      throw new Error(`No live Stellar SDEX liquidity path found for XLM -> ${destAmountNum} USDC.`);
    }

    const balances: any[] = Array.isArray(accData?.balances) ? accData.balances : [];
    const hasUsdcTrustline = balances.some(
      (b) =>
        b.asset_code === 'USDC' &&
        String(b.asset_issuer || '').toUpperCase() === envCfg.usdcIssuer.toUpperCase()
    );
    const nativeBal = Number(balances.find((b) => b.asset_type === 'native')?.balance || 0);
    const subentriesAfter = Number(accData?.subentry_count ?? 0) + (hasUsdcTrustline ? 0 : 1);
    const maxSpendableAfterReserve = Math.max(0, nativeBal - (1 + subentriesAfter * 0.5 + 0.05));

    const estimatedSendXlm = Number(best.source_amount);
    const desiredMaxXlm =
      params.maxSendXlm && Number(params.maxSendXlm) > estimatedSendXlm
        ? Number(params.maxSendXlm)
        : Number((estimatedSendXlm * 1.06).toFixed(7));
    const sendMaxXlm = Math.min(desiredMaxXlm, Number(maxSpendableAfterReserve.toFixed(7)));
    if (sendMaxXlm < estimatedSendXlm) {
      throw new Error(
        `Insufficient spendable XLM (${maxSpendableAfterReserve.toFixed(4)} XLM after reserve) to convert to ${destAmountNum} USDC (needs ~${estimatedSendXlm.toFixed(4)} XLM).`
      );
    }

    const usdcAsset = new Asset('USDC', envCfg.usdcIssuer);
    const pathAssets: Asset[] = Array.isArray(best.path)
      ? best.path
          .map((p: any) =>
            p.asset_type === 'native'
              ? Asset.native()
              : p.asset_code && p.asset_issuer
                ? new Asset(String(p.asset_code), String(p.asset_issuer))
                : null
          )
          .filter((a: Asset | null): a is Asset => a !== null)
      : [];

    const sourceAcc = new Account(params.ownerAddress, String(accData?.sequence || '0'));
    const builder = new TransactionBuilder(sourceAcc, {
      fee: BASE_FEE,
      networkPassphrase: envCfg.networkPassphrase,
    });
    if (!hasUsdcTrustline) {
      builder.addOperation(Operation.changeTrust({ asset: usdcAsset }));
    }
    builder.addOperation(
      Operation.pathPaymentStrictReceive({
        sendAsset: Asset.native(),
        sendMax: sendMaxXlm.toFixed(7),
        destination: params.ownerAddress,
        destAsset: usdcAsset,
        destAmount: destAmountStr,
        path: pathAssets,
      })
    );
    const tx = builder.setTimeout(180).build();

    return {
      ok: true,
      network,
      networkPassphrase: envCfg.networkPassphrase,
      addedTrustline: !hasUsdcTrustline,
      estimatedSendXlm,
      sendMaxXlm,
      destAmountUsdc: destAmountStr,
      transactionXdr: tx.toXDR(),
    };
  }

  /**
   * Builds an unsigned same-chain Classic Stellar Layer-1 SDEX self-swap transaction
   * (`XLM -> USDC` or `USDC -> XLM`) using Horizon `/paths/strict-send`, automatically adding
   * the official USDC trustline when swapping `XLM -> USDC` without an existing trustline.
   */
  async buildStellarSdexSwapTransaction(params: {
    ownerAddress: string;
    fromSymbol: 'XLM' | 'USDC';
    toSymbol: 'XLM' | 'USDC';
    amountUi: number;
    slippageBps?: number;
    network?: string;
  }) {
    const network = this.getNetwork(params.network);
    const envCfg = this.requireConfiguredEnv(network);
    const horizonUrl = (envCfg.horizonUrl || getStellarHorizonUrl(network) || '').replace(/\/+$/, '');
    if (!horizonUrl || !envCfg.usdcIssuer) {
      throw new Error(`Stellar ${network} Horizon URL or USDC issuer is not configured.`);
    }
    const fromSym = params.fromSymbol.toUpperCase() === 'USDC' ? 'USDC' : 'XLM';
    const toSym = params.toSymbol.toUpperCase() === 'USDC' ? 'USDC' : 'XLM';
    if (fromSym === toSym) {
      throw new Error('Origin and destination Stellar assets must be different.');
    }
    const amtNum = Number(params.amountUi);
    if (!Number.isFinite(amtNum) || amtNum <= 0) {
      throw new Error('amountUi must be greater than zero.');
    }
    const amtStr = amtNum.toFixed(7);
    const slippageBps = Math.max(10, Math.min(2000, Math.trunc(Number(params.slippageBps ?? 100) || 100)));

    const qs = new URLSearchParams({ source_amount: amtStr });
    if (fromSym === 'XLM') {
      qs.set('source_asset_type', 'native');
      qs.set('destination_assets', `USDC:${envCfg.usdcIssuer}`);
    } else {
      qs.set('source_asset_type', 'credit_alphanum4');
      qs.set('source_asset_code', 'USDC');
      qs.set('source_asset_issuer', envCfg.usdcIssuer);
      qs.set('destination_assets', 'native');
    }

    const [accRes, pathRes] = await Promise.all([
      fetch(`${horizonUrl}/accounts/${encodeURIComponent(params.ownerAddress)}`, {
        signal: AbortSignal.timeout(10_000),
      }),
      fetch(`${horizonUrl}/paths/strict-send?${qs.toString()}`, {
        signal: AbortSignal.timeout(10_000),
      }),
    ]);

    if (!accRes.ok) {
      throw new Error(
        `Stellar account ${params.ownerAddress.slice(0, 6)}… is not activated on Stellar ${network} yet.`
      );
    }
    if (!pathRes.ok) {
      throw new Error(`Could not fetch Stellar SDEX ${fromSym}->${toSym} swap path (HTTP ${pathRes.status}).`);
    }
    const accData = (await accRes.json()) as any;
    const pathData = (await pathRes.json()) as any;
    const records: any[] = Array.isArray(pathData?._embedded?.records)
      ? pathData._embedded.records
      : [];
    const best = records
      .filter((r) => Number(r?.destination_amount) > 0)
      .sort((a, b) => Number(b.destination_amount) - Number(a.destination_amount))[0];
    if (!best) {
      throw new Error(`No live Stellar SDEX liquidity path found for ${amtNum} ${fromSym} -> ${toSym}.`);
    }

    const balances: any[] = Array.isArray(accData?.balances) ? accData.balances : [];
    const hasUsdcTrustline = balances.some(
      (b) =>
        b.asset_code === 'USDC' &&
        String(b.asset_issuer || '').toUpperCase() === envCfg.usdcIssuer.toUpperCase()
    );
    const estimatedOut = Number(best.destination_amount);
    const minOut = Math.max(0.0000001, Number((estimatedOut * (1 - slippageBps / 10_000)).toFixed(7)));
    const usdcAsset = new Asset('USDC', envCfg.usdcIssuer);
    const sendAsset = fromSym === 'XLM' ? Asset.native() : usdcAsset;
    const destAsset = toSym === 'XLM' ? Asset.native() : usdcAsset;

    const pathAssets: Asset[] = Array.isArray(best.path)
      ? best.path
          .map((p: any) =>
            p.asset_type === 'native'
              ? Asset.native()
              : p.asset_code && p.asset_issuer
                ? new Asset(String(p.asset_code), String(p.asset_issuer))
                : null
          )
          .filter((a: Asset | null): a is Asset => a !== null)
      : [];

    const sourceAcc = new Account(params.ownerAddress, String(accData?.sequence || '0'));
    const builder = new TransactionBuilder(sourceAcc, {
      fee: BASE_FEE,
      networkPassphrase: envCfg.networkPassphrase,
    });
    if (toSym === 'USDC' && !hasUsdcTrustline) {
      builder.addOperation(Operation.changeTrust({ asset: usdcAsset }));
    }
    builder.addOperation(
      Operation.pathPaymentStrictSend({
        sendAsset,
        sendAmount: amtStr,
        destination: params.ownerAddress,
        destAsset,
        destMin: minOut.toFixed(7),
        path: pathAssets,
      })
    );
    const tx = builder.setTimeout(180).build();

    return {
      ok: true,
      network,
      networkPassphrase: envCfg.networkPassphrase,
      fromSymbol: fromSym,
      toSymbol: toSym,
      amountIn: amtStr,
      estimatedOut: estimatedOut.toFixed(7),
      minOut: minOut.toFixed(7),
      addedTrustline: toSym === 'USDC' && !hasUsdcTrustline,
      transactionXdr: tx.toXDR(),
    };
  }

  /**
   * Validates a device-signed bidirectional Stellar SDEX self-swap (`XLM <-> USDC`), wraps it in
   * a 0-gas Fee-Bump paid by the relayer, and submits to Stellar Horizon.
   */
  async relayClassicSdexSelfSwapTx(params: {
    signedTransactionXdr: string;
    network?: string;
  }) {
    const network = this.getNetwork(params.network);
    const envCfg = this.requireConfiguredEnv(network);
    const relayer = this.getRelayerKeypair(network);
    if (!relayer) {
      throw new Error(`No Stellar ${network} fee-bump relayer key configured.`);
    }
    const horizonUrl = (envCfg.horizonUrl || getStellarHorizonUrl(network) || '').replace(/\/+$/, '');
    if (!horizonUrl || !envCfg.usdcIssuer) {
      throw new Error(`Stellar ${network} Horizon URL or USDC issuer is not configured.`);
    }

    const parsed = TransactionBuilder.fromXDR(params.signedTransactionXdr, envCfg.networkPassphrase);
    if (!(parsed instanceof Transaction)) {
      throw new Error('Expected an inner signed Stellar Transaction.');
    }

    const validated = validateClassicSdexSelfSwapTx({
      parsed,
      usdcIssuer: envCfg.usdcIssuer,
      maxFeeBumpStroops: getStellarMaxFeeBumpStroops(network),
    });

    const feeBumpTx = TransactionBuilder.buildFeeBumpTransaction(
      relayer.publicKey(),
      String(validated.feeBumpMaxFeeStroops),
      parsed,
      envCfg.networkPassphrase
    );
    feeBumpTx.sign(relayer);

    const form = new URLSearchParams({ tx: feeBumpTx.toXDR() });
    const submitRes = await fetch(`${horizonUrl}/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      signal: AbortSignal.timeout(30_000),
    });
    const submitJson = (await submitRes.json().catch(() => ({}))) as any;
    if (!submitRes.ok || !submitJson?.hash) {
      const detail = submitJson?.extras?.result_codes
        ? JSON.stringify(submitJson.extras.result_codes)
        : submitJson?.detail || `HTTP ${submitRes.status}`;
      throw new Error(`Stellar Horizon rejected SDEX self-swap: ${detail}`);
    }
    const txHash = String(submitJson.hash);
    const explorerBase = getStellarExplorerBaseUrl(network);
    return {
      ok: true,
      network,
      txHash,
      explorerUrl: explorerBase ? `${explorerBase}/tx/${txHash}` : '',
      fromSymbol: validated.fromSymbol,
      toSymbol: validated.toSymbol,
      addedTrustline: validated.hasChangeTrust,
    };
  }

  /**
   * Validates a device-signed Classic XLM -> USDC SDEX self-conversion transaction, wraps it in a
   * 0-gas Fee-Bump paid by the relayer, and submits to Stellar Horizon.
   */
  async relayClassicXlmToUsdcConvertTx(params: {
    signedTransactionXdr: string;
    network?: string;
  }) {
    const network = this.getNetwork(params.network);
    const envCfg = this.requireConfiguredEnv(network);
    const relayer = this.getRelayerKeypair(network);
    if (!relayer) {
      throw new Error(`No Stellar ${network} fee-bump relayer key configured.`);
    }
    const horizonUrl = (envCfg.horizonUrl || getStellarHorizonUrl(network) || '').replace(/\/+$/, '');
    if (!horizonUrl || !envCfg.usdcIssuer) {
      throw new Error(`Stellar ${network} Horizon URL or USDC issuer is not configured.`);
    }

    const parsed = TransactionBuilder.fromXDR(params.signedTransactionXdr, envCfg.networkPassphrase);
    if (!(parsed instanceof Transaction)) {
      throw new Error('Expected an inner signed Stellar Transaction.');
    }

    const validated = validateClassicXlmToUsdcConvertTx({
      parsed,
      usdcIssuer: envCfg.usdcIssuer,
      maxFeeBumpStroops: getStellarMaxFeeBumpStroops(network),
    });

    const feeBumpTx = TransactionBuilder.buildFeeBumpTransaction(
      relayer.publicKey(),
      String(validated.feeBumpMaxFeeStroops),
      parsed,
      envCfg.networkPassphrase
    );
    feeBumpTx.sign(relayer);

    const form = new URLSearchParams({ tx: feeBumpTx.toXDR() });
    const submitRes = await fetch(`${horizonUrl}/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      signal: AbortSignal.timeout(30_000),
    });
    const submitJson = (await submitRes.json().catch(() => ({}))) as any;
    if (!submitRes.ok || !submitJson?.hash) {
      const detail = submitJson?.extras?.result_codes
        ? JSON.stringify(submitJson.extras.result_codes)
        : submitJson?.detail || `HTTP ${submitRes.status}`;
      throw new Error(`Stellar Horizon rejected XLM->USDC conversion: ${detail}`);
    }
    const txHash = String(submitJson.hash);
    const explorerBase = getStellarExplorerBaseUrl(network);
    return {
      ok: true,
      network,
      txHash,
      explorerUrl: explorerBase ? `${explorerBase}/tx/${txHash}` : '',
      addedTrustline: validated.hasChangeTrust,
      destAmountUsdc: validated.destAmountUsdc,
    };
  }

  /**
   * Verifies that an owner-signed inner Soroban transaction strictly targets either our configured
   * Vault Factory (`create_vault`), the owner's deterministic isolated Vault contract, or an
   * official SAC deposit strictly into the owner's own Vault, then wraps it in a native Stellar
   * Fee-Bump Transaction paid 100% by the relayer (0 gas paid by user).
   */
  async relayFeeBumpTransaction(params: {
    signedTransactionXdr: string;
    fundStarterDeposit?: boolean;
    allowedDepositVaultIds?: ReadonlyArray<string>;
    network?: string;
  }) {
    const network = this.getNetwork(params.network);
    const envCfg = this.requireConfiguredEnv(network);
    const relayer = this.getRelayerKeypair(network);
    if (!relayer) {
      throw new Error(`No Stellar ${network} fee-bump relayer key configured in backend/.env.`);
    }

    const parsed = TransactionBuilder.fromXDR(params.signedTransactionXdr, envCfg.networkPassphrase);
    if (!(parsed instanceof Transaction)) {
      throw new Error('Expected an inner owner-signed Stellar Transaction (not a FeeBumpTransaction).');
    }

    const sacTokens = [envCfg.nativeSacId, envCfg.usdcSacId].filter(Boolean);
    const validated = validateFeeBumpInnerTransaction({
      parsed,
      factoryContractId: envCfg.factoryContractId,
      networkPassphrase: envCfg.networkPassphrase,
      allowedExtraAuthContracts: sacTokens,
      allowedDepositTokenContracts: sacTokens,
      allowedDepositVaultIds: params.allowedDepositVaultIds,
      maxFeeBumpStroops: getStellarMaxFeeBumpStroops(network),
      maxResourceFeeStroops: getStellarMaxResourceFeeStroops(network),
    });
    const {
      expectedVaultId,
      depositTargetVaultId,
      fnName,
      isCreateVault,
      feeBumpMaxFeeStroops,
    } = validated;
    const resolvedVaultId = depositTargetVaultId || expectedVaultId;

    const server = this.getServer(network);
    const feeBumpTx = TransactionBuilder.buildFeeBumpTransaction(
      relayer.publicKey(),
      String(feeBumpMaxFeeStroops),
      parsed,
      envCfg.networkPassphrase
    );
    feeBumpTx.sign(relayer);

    const confirmed = await this.submitAndConfirm(server, feeBumpTx, network);

    // Optional Testnet starter deposit into the freshly created C_vault so users can immediately test ZK sends
    let starterDepositXlm = 0;
    let starterDepositTxHash: string | null = null;
    const configuredStarterXlm = readEnvNumber('STELLAR_STARTER_DEPOSIT_XLM_TESTNET', 10);
    if (
      isCreateVault &&
      network === 'testnet' &&
      params.fundStarterDeposit !== false &&
      configuredStarterXlm > 0
    ) {
      try {
        const depositStroops = BigInt(Math.round(configuredStarterXlm * STELLAR_STROOPS_PER_XLM));
        const dep = await this.transferSacFromRelayer({
          tokenContractId: envCfg.nativeSacId,
          recipientAddress: expectedVaultId,
          amountBaseUnits: depositStroops,
          network,
        });
        starterDepositXlm = configuredStarterXlm;
        starterDepositTxHash = dep.txHash;
      } catch {
        // non-fatal; vault itself was deployed successfully
      }
    }

    return {
      ok: true,
      network,
      sponsored: true,
      feeBumpPayer: relayer.publicKey(),
      vaultContractId: resolvedVaultId,
      action: fnName,
      txHash: confirmed.txHash,
      explorerUrl: confirmed.explorerUrl,
      ledger: confirmed.ledger,
      starterDepositXlm,
      starterDepositTxHash,
    };
  }

  /**
   * Executes a zero-gas autonomous withdrawal authorized purely by a browser-generated BN254 Groth16 proof.
   * Zero owner signature is required — the Soroban contract verifies the Groth16 pairing, single-use nonce,
   * kill-switch, per-tx cap, and rolling 24h daily cap atomically on-chain.
   */
  async executeZkWithdraw(params: {
    ownerAddress: string;
    tokenContractId?: string;
    recipientAddress: string;
    amountBaseUnits: bigint;
    decimals?: number;
    symbol?: string;
    nonceHex: string;
    validUntil?: number | string | bigint | null;
    proofAHex: string;
    proofBHex: string;
    proofCHex: string;
    network?: string;
  }) {
    const network = this.getNetwork(params.network);
    const envCfg = this.requireConfiguredEnv(network);
    const relayer = this.getRelayerKeypair(network);
    if (!relayer) {
      throw new Error(`No Stellar ${network} relayer key configured in backend/.env.`);
    }

    const tokenContractId = (params.tokenContractId || envCfg.nativeSacId).trim();
    if (!isValidStellarContractId(tokenContractId)) {
      throw new Error('tokenContractId must be a valid Stellar contract address (C...)');
    }
    if (
      !isValidStellarAccountId(params.recipientAddress) &&
      !isValidStellarContractId(params.recipientAddress)
    ) {
      throw new Error('recipientAddress must be a valid Stellar account (G...) or contract (C...)');
    }

    const nonceBuf = Buffer.from(params.nonceHex.replace(/^0x/i, ''), 'hex');
    const proofABuf = Buffer.from(params.proofAHex.replace(/^0x/i, ''), 'hex');
    const proofBBuf = Buffer.from(params.proofBHex.replace(/^0x/i, ''), 'hex');
    const proofCBuf = Buffer.from(params.proofCHex.replace(/^0x/i, ''), 'hex');
    if (nonceBuf.length !== 32) throw new Error('nonceHex must be 32 bytes');
    if (proofABuf.length !== 64) throw new Error('proofAHex must be 64 bytes');
    if (proofBBuf.length !== 128) throw new Error('proofBHex must be 128 bytes');
    if (proofCBuf.length !== 64) throw new Error('proofCHex must be 64 bytes');

    const vaultContractId = deriveStellarVaultContractId(
      envCfg.factoryContractId,
      params.ownerAddress,
      envCfg.networkPassphrase
    );
    const useV2 = envCfg.vaultVersion === 'v2' || (params.validUntil !== undefined && params.validUntil !== null);
    let validUntilBig: bigint | null = null;
    if (useV2) {
      if (params.validUntil === undefined || params.validUntil === null || String(params.validUntil).trim() === '') {
        throw new Error('validUntil Unix timestamp is required for Stellar V2 deadline-bound ZK proofs.');
      }
      validUntilBig = BigInt(params.validUntil);
      const nowSec = BigInt(Math.floor(Date.now() / 1000));
      if (validUntilBig < nowSec - 30n) {
        throw new Error('This Stellar ZK proof has already expired before submission.');
      }
      if (validUntilBig > nowSec + 3600n) {
        throw new Error('Stellar ZK proof validUntil deadline cannot exceed 1 hour from now.');
      }
    }

    const server = this.getServer(network);
    const relayerAcc = await server.getAccount(relayer.publicKey());
    const vault = new Contract(vaultContractId);
    const withdrawOp =
      useV2 && validUntilBig !== null
        ? vault.call(
            'withdraw_with_proof',
            Address.fromString(tokenContractId).toScVal(),
            Address.fromString(params.recipientAddress).toScVal(),
            nativeToScVal(params.amountBaseUnits, { type: 'i128' }),
            nativeToScVal(nonceBuf, { type: 'bytes' }),
            nativeToScVal(validUntilBig, { type: 'u64' }),
            nativeToScVal(proofABuf, { type: 'bytes' }),
            nativeToScVal(proofBBuf, { type: 'bytes' }),
            nativeToScVal(proofCBuf, { type: 'bytes' })
          )
        : vault.call(
            'withdraw_with_proof',
            Address.fromString(tokenContractId).toScVal(),
            Address.fromString(params.recipientAddress).toScVal(),
            nativeToScVal(params.amountBaseUnits, { type: 'i128' }),
            nativeToScVal(nonceBuf, { type: 'bytes' }),
            nativeToScVal(proofABuf, { type: 'bytes' }),
            nativeToScVal(proofBBuf, { type: 'bytes' }),
            nativeToScVal(proofCBuf, { type: 'bytes' })
          );

    const rawTx = new TransactionBuilder(relayerAcc, {
      fee: BASE_FEE,
      networkPassphrase: envCfg.networkPassphrase,
    })
      .addOperation(withdrawOp)
      .setTimeout(120)
      .build();

    let prepared: Transaction;
    try {
      prepared = await server.prepareTransaction(rawTx);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(decodeVaultErrorFromMessage(msg));
    }

    const maxFeeStroops = getStellarMaxFeeBumpStroops(network);
    if (Number(prepared.fee || 0) > maxFeeStroops) {
      throw new Error(
        `FEE_CAP_EXCEEDED: Prepared Stellar ZK withdrawal fee (${prepared.fee} stroops) exceeds relayer ceiling (${maxFeeStroops} stroops).`
      );
    }

    prepared.sign(relayer);
    const confirmed = await this.submitAndConfirm(server, prepared, network);

    const decimals = Number.isInteger(params.decimals) ? Number(params.decimals) : 7;
    const scale = 10 ** Math.max(0, Math.min(12, decimals));
    const amountUi = Number((Number(params.amountBaseUnits) / scale).toFixed(6));
    const symbol = params.symbol || (tokenContractId === envCfg.nativeSacId ? 'XLM' : 'TOKEN');
    const intentHashBe = computeStellarIntentHash({
      vaultContractId,
      tokenContractId,
      nonce: nonceBuf,
      amountBaseUnits: params.amountBaseUnits,
      recipientAddress: params.recipientAddress,
      validUntil: useV2 ? validUntilBig : undefined,
      domainTag: getStellarIntentDomainTag(network, useV2 ? 'v2' : 'v1'),
    });

    const feeTreasury = getStellarFeeTreasuryAddress(network, relayer.publicKey());
    const stellarNotionalUsd = await resolveAssetNotionalUsd({
      symbol,
      amount: amountUi,
    });
    const platformFee = recordPlatformFeeEvent(
      buildPlatformFeeReceipt({
        chain: 'stellar',
        environment: network,
        service: 'stellar_vault',
        asset: symbol,
        decimals,
        grossAmount: amountUi,
        notionalUsd: stellarNotionalUsd,
        treasuryAddress: feeTreasury,
        collectedOnChain: false,
        txDigest: confirmed.txHash,
        reference: params.ownerAddress,
      })
    );

    return {
      ok: true,
      network,
      sponsored: true,
      feePayer: relayer.publicKey(),
      vaultContractId,
      tokenContractId,
      recipientAddress: params.recipientAddress,
      symbol,
      amountBaseUnits: params.amountBaseUnits.toString(),
      amountUi,
      intentHashHex: '0x' + Buffer.from(intentHashBe).toString('hex'),
      txHash: confirmed.txHash,
      explorerUrl: confirmed.explorerUrl,
      ledger: confirmed.ledger,
      platformFee,
    };
  }

  /**
   * Testnet-only faucet top-up transferring XLM from the Friendbot-funded Testnet relayer
   * straight into the user's isolated `C_vault` contract for instant UX testing.
   */
  async fundTestnetVaultFaucet(params: { ownerAddress: string; amountXlm?: number }) {
    const network: StellarNetworkId = 'testnet';
    const envCfg = this.requireConfiguredEnv(network);
    const vaultContractId = deriveStellarVaultContractId(
      envCfg.factoryContractId,
      params.ownerAddress,
      envCfg.networkPassphrase
    );

    const lastTs = this.lastFaucetByVault.get(vaultContractId) || 0;
    const cooldownMs = 15_000;
    if (Date.now() - lastTs < cooldownMs) {
      throw new Error('Please wait a few seconds before requesting another Testnet XLM top-up.');
    }

    const defaultFaucetXlm = readEnvNumber('STELLAR_FAUCET_AMOUNT_XLM_TESTNET', 25);
    const cappedXlm = Math.min(Math.max(Number(params.amountXlm || defaultFaucetXlm), 1), 100);
    const amountStroops = BigInt(Math.round(cappedXlm * STELLAR_STROOPS_PER_XLM));

    const res = await this.transferSacFromRelayer({
      tokenContractId: envCfg.nativeSacId,
      recipientAddress: vaultContractId,
      amountBaseUnits: amountStroops,
      network,
    });
    this.lastFaucetByVault.set(vaultContractId, Date.now());

    return {
      ok: true,
      network,
      vaultContractId,
      amountXlm: cappedXlm,
      txHash: res.txHash,
      explorerUrl: res.explorerUrl,
    };
  }

  /**
   * Fetches recent on-chain Stellar Horizon transactions for the user's owner account
   * and recent Soroban contract events for their isolated C_vault contract.
   */
  async getVaultHistory(
    ownerAddress: string,
    networkOverride?: string,
    limit = 10
  ) {
    const network = this.getNetwork(networkOverride);
    const envCfg = getStellarEnvironmentConfig(network);
    const safeLimit = Math.max(1, Math.min(25, Math.round(Number(limit) || 10)));
    const horizonUrl = getStellarHorizonUrl(network).replace(/\/+$/, '');
    const explorerBase = envCfg.explorerBaseUrl;
    const vaultContractId =
      envCfg.factoryContractId && envCfg.networkPassphrase
        ? deriveStellarVaultContractId(
            envCfg.factoryContractId,
            ownerAddress,
            envCfg.networkPassphrase
          )
        : '';

    const transactions: Array<{
      hash: string;
      ledger: number;
      createdAt: string;
      successful: boolean;
      operationCount: number;
      feeChargedStroops: string;
      sourceAccount: string;
      feeAccount: string;
      isFeeBumped: boolean;
      explorerUrl: string;
    }> = [];

    if (horizonUrl) {
      try {
        const url = `${horizonUrl}/accounts/${encodeURIComponent(ownerAddress)}/transactions?order=desc&limit=${safeLimit}`;
        const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
        if (res.ok) {
          const json = (await res.json()) as any;
          const records = Array.isArray(json?._embedded?.records) ? json._embedded.records : [];
          for (const rec of records) {
            const txHash = String(rec?.hash || '');
            if (!txHash) continue;
            transactions.push({
              hash: txHash,
              ledger: Number(rec?.ledger || 0),
              createdAt: String(rec?.created_at || ''),
              successful: Boolean(rec?.successful),
              operationCount: Number(rec?.operation_count || 0),
              feeChargedStroops: String(rec?.fee_charged || '0'),
              sourceAccount: String(rec?.source_account || ''),
              feeAccount: String(rec?.fee_account || rec?.source_account || ''),
              isFeeBumped: Boolean(rec?.fee_bump_transaction),
              explorerUrl: explorerBase ? `${explorerBase}/tx/${txHash}` : '',
            });
          }
        }
      } catch {
        // non-fatal Horizon lookup failure
      }
    }

    // Also inspect recent Soroban contract events emitted by the user's isolated C_vault
    const vaultEvents: Array<{
      id: string;
      ledger: number;
      ledgerClosedAt: string;
      txHash: string;
      topic: string;
      explorerUrl: string;
    }> = [];

    if (vaultContractId && envCfg.rpcUrl) {
      try {
        const server = this.getServer(network);
        const latest = await server.getLatestLedger();
        const startLedger = Math.max(1, latest.sequence - 10_000);
        const evRes = await server.getEvents({
          startLedger,
          filters: [{ type: 'contract', contractIds: [vaultContractId] }],
          limit: safeLimit,
        });
        for (const ev of (evRes?.events || []).slice(-safeLimit).reverse()) {
          const txHash = String((ev as any)?.txHash || '');
          const topics = Array.isArray(ev.topic)
            ? ev.topic
                .map((t: any) => {
                  try {
                    return String(scValToNative(t));
                  } catch {
                    return '';
                  }
                })
                .filter(Boolean)
            : [];
          vaultEvents.push({
            id: String(ev.id || ''),
            ledger: Number(ev.ledger || 0),
            ledgerClosedAt: String(ev.ledgerClosedAt || ''),
            txHash,
            topic: topics[0] || 'vault_event',
            explorerUrl: txHash && explorerBase ? `${explorerBase}/tx/${txHash}` : '',
          });
        }
      } catch {
        // non-fatal getEvents failure
      }
    }

    return {
      ok: true,
      network,
      ownerAddress,
      vaultContractId: vaultContractId || null,
      explorerVaultUrl:
        vaultContractId && explorerBase ? `${explorerBase}/contract/${vaultContractId}` : null,
      explorerOwnerUrl: explorerBase
        ? `${explorerBase}/${isValidStellarContractId(ownerAddress) ? 'contract' : 'account'}/${ownerAddress}`
        : null,
      transactions,
      vaultEvents,
      totalCount: transactions.length + vaultEvents.length,
    };
  }

  /**
   * Fetches live CoinGecko market intelligence for Stellar Lumens (XLM) and Stellar ecosystem tokens.
   */
  async getStellarMarketOverview(rawToken = 'XLM') {
    const tokenKey = String(rawToken || 'XLM').trim().toLowerCase().replace(/^\$/, '');
    const STELLAR_COINGECKO_IDS: Record<string, { id: string; symbol: string; name: string }> = {
      xlm: { id: 'stellar', symbol: 'XLM', name: 'Stellar Lumens' },
      stellar: { id: 'stellar', symbol: 'XLM', name: 'Stellar Lumens' },
      lumens: { id: 'stellar', symbol: 'XLM', name: 'Stellar Lumens' },
      usdc: { id: 'usd-coin', symbol: 'USDC', name: 'USD Coin (Stellar SAC)' },
      aqua: { id: 'aquarius', symbol: 'AQUA', name: 'Aquarius (Stellar)' },
      aquarius: { id: 'aquarius', symbol: 'AQUA', name: 'Aquarius (Stellar)' },
      shx: { id: 'stronghold-token', symbol: 'SHX', name: 'Stronghold Token (Stellar)' },
      velo: { id: 'velo', symbol: 'VELO', name: 'Velo (Stellar)' },
      yxlm: { id: 'stellar', symbol: 'XLM', name: 'Stellar Lumens' },
    };
    const meta = STELLAR_COINGECKO_IDS[tokenKey] || {
      id: 'stellar',
      symbol: 'XLM',
      name: 'Stellar Lumens',
    };

    const baseUrl = getCoinGeckoApiBaseUrl();
    const proKey = getCoinGeckoProApiKey();
    const demoKey = getCoinGeckoApiKey();
    const headers: Record<string, string> = { accept: 'application/json' };
    if (proKey) headers['x-cg-pro-api-key'] = proKey;
    else if (demoKey) headers['x-cg-demo-api-key'] = demoKey;

    let marketData: Record<string, any> | null = null;
    try {
      const url = `${baseUrl}/coins/${encodeURIComponent(meta.id)}?localization=false&tickers=false&community_data=false&developer_data=false&sparkline=false`;
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
      if (res.ok) {
        const json = (await res.json()) as any;
        marketData = json?.market_data || null;
      }
    } catch {
      // fall back to simple price below
    }

    const simple = await this.coingecko
      .getSimplePrices([meta.id], ['usd'])
      .then((r) => r.data?.[meta.id] || null)
      .catch(() => null);

    const priceUsd =
      Number(marketData?.current_price?.usd ?? simple?.usd ?? NaN);
    const change24hPct = Number(
      marketData?.price_change_percentage_24h ?? simple?.usd_24h_change ?? NaN
    );
    const change7dPct = Number(marketData?.price_change_percentage_7d ?? NaN);
    const change30dPct = Number(marketData?.price_change_percentage_30d ?? NaN);
    const marketCapUsd = Number(marketData?.market_cap?.usd ?? simple?.usd_market_cap ?? NaN);
    const volume24hUsd = Number(marketData?.total_volume?.usd ?? simple?.usd_24h_vol ?? NaN);
    const athUsd = Number(marketData?.ath?.usd ?? NaN);

    return {
      ok: true,
      rail: 'stellar',
      coinId: meta.id,
      symbol: meta.symbol,
      name: meta.name,
      priceUsd: Number.isFinite(priceUsd) ? priceUsd : null,
      change24hPct: Number.isFinite(change24hPct) ? Number(change24hPct.toFixed(2)) : null,
      change7dPct: Number.isFinite(change7dPct) ? Number(change7dPct.toFixed(2)) : null,
      change30dPct: Number.isFinite(change30dPct) ? Number(change30dPct.toFixed(2)) : null,
      marketCapUsd: Number.isFinite(marketCapUsd) ? Math.round(marketCapUsd) : null,
      volume24hUsd: Number.isFinite(volume24hUsd) ? Math.round(volume24hUsd) : null,
      athUsd: Number.isFinite(athUsd) ? athUsd : null,
      coingeckoUrl: getStellarWatcherDefaults().coingeckoWebBaseUrl
        ? `${getStellarWatcherDefaults().coingeckoWebBaseUrl}/${meta.id}`
        : null,
      attribution: 'Data by CoinGecko API',
    };
  }
}
