import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Injectable } from '@nestjs/common';
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js';
import {
  CIRCUIT_VK_PATH,
  CIRCUIT_WASM_PATH,
  CIRCUIT_ZKEY_PATH,
  getPoseidon,
  keccak_256,
  snarkjs,
} from '../zk/prover.js';
import { CoinGeckoAnalystService } from './coingecko-analyst.service.js';
import { coinGeckoMcpClientSingleton } from '../coingecko-mcp/coingecko-mcp.client.js';
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  SOLANA_DEVNET_USDC_MINT,
  SOLANA_MAINNET_USDC_MINT,
  SPL_TOKEN_2022_PROGRAM_ID,
  SPL_TOKEN_PROGRAM_ID,
  getSolanaCluster,
  getSolanaClusterEnvSuffix,
  getSolanaEnvironmentConfig,
  getSolanaExplorerClusterQuery,
  getSolanaFallbackRpcUrls,
  getSolanaRelayerPrivateKeyRaw,
  getSolanaRpcUrl,
  getSolanaUsdcMint,
  getSolanaVaultProgramId,
  getSolanaFeeTreasuryPublicKey,
  normalizeSolanaCluster,
  type SolanaClusterId,
} from '../utils/constants.js';
import {
  buildPlatformFeeReceipt,
  buildSolanaPlatformFeeTransferIx,
  computePlatformFeeBigInt,
  recordPlatformFeeEvent,
  resolveAssetNotionalUsd,
  type PlatformFeeReceipt,
} from '../fees/platform-fee.js';
import type { AuthUser } from '../auth/user-context.js';
import { resolveCrossChainRecipient } from '../cross-chain/cross-chain-directory.js';

export const SQUADS_V4_MAINNET_PROGRAM_ID = 'SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf';
export const SOLANA_MAINNET_USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';

const VAULT_MAGIC = Buffer.from('IWSOLV01', 'ascii');
const SPL_POLICY_MAGIC = Buffer.from('IWSPLP01', 'ascii');
const VAULT_SEED = Buffer.from('iwallet_vault', 'ascii');
const TREASURY_SEED = Buffer.from('iwallet_treasury', 'ascii');
const NONCE_SEED = Buffer.from('iwallet_nonce', 'ascii');
const SPL_POLICY_SEED = Buffer.from('iwallet_spl_policy', 'ascii');
const INTENT_DOMAIN_TAG = Buffer.from('IWALLET_SOLANA_V1', 'ascii');
const SPL_INTENT_DOMAIN_TAG = Buffer.from('IWALLET_SOLANA_SPL_V1', 'ascii');
export const SOLANA_CHAIN_DOMAIN = 2n; // 1 = Sui, 2 = Solana, 3 = Stellar
export const VAULT_STATE_LEN = 148;
export const SPL_POLICY_STATE_LEN = 107;
const SOLANA_OWNER_BINDINGS_FILE = '/tmp/iwallet-solana-owners.json';

const inMemorySolanaOwnerBindings = new Map<string, string>();

function readSolanaOwnerBindingsFile(): Record<string, string> {
  try {
    if (!fs.existsSync(SOLANA_OWNER_BINDINGS_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(SOLANA_OWNER_BINDINGS_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function bindSolanaOwnerForUser(
  keys: ReadonlyArray<string | null | undefined>,
  ownerAddress: string
): void {
  const cleanOwner = String(ownerAddress || '').trim();
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(cleanOwner)) return;
  const cleanKeys = keys
    .map((k) => String(k || '').trim().toLowerCase())
    .filter((k) => k.length >= 3);
  if (cleanKeys.length === 0) return;

  const disk = readSolanaOwnerBindingsFile();
  let changed = false;
  for (const k of cleanKeys) {
    inMemorySolanaOwnerBindings.set(k, cleanOwner);
    if (disk[k] !== cleanOwner) {
      disk[k] = cleanOwner;
      changed = true;
    }
  }
  if (changed) {
    try {
      fs.writeFileSync(SOLANA_OWNER_BINDINGS_FILE, JSON.stringify(disk, null, 2), 'utf8');
    } catch {
      // non-fatal on read-only fs
    }
  }
}

export function resolveBoundSolanaOwnerForUser(
  keys: ReadonlyArray<string | null | undefined>
): string | null {
  const cleanKeys = keys
    .map((k) => String(k || '').trim().toLowerCase())
    .filter((k) => k.length >= 3);
  for (const k of cleanKeys) {
    const hit = inMemorySolanaOwnerBindings.get(k);
    if (hit) return hit;
  }
  const disk = readSolanaOwnerBindingsFile();
  for (const k of cleanKeys) {
    const hit = disk[k];
    if (hit && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(hit)) {
      inMemorySolanaOwnerBindings.set(k, hit);
      return hit;
    }
  }
  return null;
}

export interface DecodedSplPolicyState {
  exists: boolean;
  policyPda: string;
  mint: string;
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

export interface SolanaVaultTokenBalance {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  amount: number;
  formattedBalance: string;
  valueUsd: number | null;
  isNative?: boolean;
  tokenProgramId?: string;
  splPolicy?: DecodedSplPolicyState | null;
}

export {
  SPL_TOKEN_PROGRAM_ID,
  SPL_TOKEN_2022_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
};

export interface DecodedSolanaVaultState {
  vaultPda: string;
  treasuryPda: string;
  version: number;
  bump: number;
  treasuryBump: number;
  owner: string;
  identityHashHex: string;
  maxTxLamports: string;
  maxTxSol: number;
  dailyCapLamports: string;
  dailyCapSol: number;
  spentTodayLamports: string;
  spentTodaySol: number;
  remainingDailySol: number;
  dayWindowStartTs: number;
  txCount: number;
  paused: boolean;
  lastIntentHashHex: string;
  treasuryBalanceLamports: string;
  treasuryBalanceSol: number;
  treasuryValueUsd: number | null;
  explorerVaultUrl: string;
  explorerTreasuryUrl: string;
}

export interface SerializedSolanaGroth16Proof {
  proofA: Uint8Array; // 64 bytes BE (un-negated; negated on-chain by iwallet_sol_vault)
  proofB: Uint8Array; // 128 bytes BE (c1 || c0 per Fq2 coordinate)
  proofC: Uint8Array; // 64 bytes BE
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

/**
 * Exact byte-for-byte mirror of `solana-protocol/src/lib.rs::compute_solana_intent_hash`:
 *   keccak256("IWALLET_SOLANA_V1" || vault_pda_32 || nonce_32 || amount_u64_le || recipient_32)
 *   masked with `out[0] &= 0x1F` so it is strictly < 2^253 < BN254_R in Big-Endian.
 */
export function computeSolanaIntentHash(
  vaultPda: PublicKey,
  nonce: Uint8Array,
  amountLamports: bigint,
  recipient: PublicKey
): Uint8Array {
  if (nonce.length !== 32) {
    throw new Error(`Solana nonce must be 32 bytes, received ${nonce.length}`);
  }
  const amountLe = Buffer.alloc(8);
  amountLe.writeBigUInt64LE(amountLamports, 0);

  const preimage = Buffer.concat([
    INTENT_DOMAIN_TAG,
    Buffer.from(vaultPda.toBytes()),
    Buffer.from(nonce),
    amountLe,
    Buffer.from(recipient.toBytes()),
  ]);

  const digest = keccak_256(preimage);
  const out = new Uint8Array(digest);
  out[0] &= 0x1f;
  return out;
}

/**
 * Exact byte-for-byte mirror of `solana-protocol/src/lib.rs::compute_solana_spl_intent_hash`:
 *   keccak256("IWALLET_SOLANA_SPL_V1" || vault_pda_32 || mint_32 || nonce_32 || amount_u64_le || destination_token_account_32)
 *   masked with `out[0] &= 0x1F` so it is strictly < 2^253 < BN254_R in Big-Endian.
 */
export function computeSolanaSplIntentHash(
  vaultPda: PublicKey,
  mint: PublicKey,
  nonce: Uint8Array,
  amountBaseUnits: bigint,
  destinationTokenAccount: PublicKey
): Uint8Array {
  if (nonce.length !== 32) {
    throw new Error(`Solana nonce must be 32 bytes, received ${nonce.length}`);
  }
  const amountLe = Buffer.alloc(8);
  amountLe.writeBigUInt64LE(amountBaseUnits, 0);

  const preimage = Buffer.concat([
    SPL_INTENT_DOMAIN_TAG,
    Buffer.from(vaultPda.toBytes()),
    Buffer.from(mint.toBytes()),
    Buffer.from(nonce),
    amountLe,
    Buffer.from(destinationTokenAccount.toBytes()),
  ]);

  const digest = keccak_256(preimage);
  const out = new Uint8Array(digest);
  out[0] &= 0x1f;
  return out;
}

export function deriveAssociatedTokenAddress(
  owner: PublicKey,
  mint: PublicKey,
  tokenProgramId: PublicKey = SPL_TOKEN_PROGRAM_ID
): PublicKey {
  const [ata] = PublicKey.findProgramAddressSync(
    [owner.toBuffer(), tokenProgramId.toBuffer(), mint.toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID
  );
  return ata;
}

export function buildCreateAssociatedTokenAccountIdempotentIx(params: {
  payer: PublicKey;
  associatedToken: PublicKey;
  owner: PublicKey;
  mint: PublicKey;
  tokenProgramId?: PublicKey;
}): TransactionInstruction {
  const tokenProgramId = params.tokenProgramId ?? SPL_TOKEN_PROGRAM_ID;
  return new TransactionInstruction({
    programId: ASSOCIATED_TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: params.payer, isSigner: true, isWritable: true },
      { pubkey: params.associatedToken, isSigner: false, isWritable: true },
      { pubkey: params.owner, isSigner: false, isWritable: false },
      { pubkey: params.mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: tokenProgramId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]), // AssociatedTokenAccountInstruction::CreateIdempotent
  });
}

export function buildSplTransferCheckedIx(params: {
  source: PublicKey;
  mint: PublicKey;
  destination: PublicKey;
  owner: PublicKey;
  amount: bigint;
  decimals: number;
  tokenProgramId?: PublicKey;
}): TransactionInstruction {
  const tokenProgramId = params.tokenProgramId ?? SPL_TOKEN_PROGRAM_ID;
  const data = Buffer.alloc(1 + 8 + 1);
  data.writeUInt8(12, 0); // SPL TokenInstruction::TransferChecked
  data.writeBigUInt64LE(params.amount, 1);
  data.writeUInt8(params.decimals & 0xff, 9);
  return new TransactionInstruction({
    programId: tokenProgramId,
    keys: [
      { pubkey: params.source, isSigner: false, isWritable: true },
      { pubkey: params.mint, isSigner: false, isWritable: false },
      { pubkey: params.destination, isSigner: false, isWritable: true },
      { pubkey: params.owner, isSigner: true, isWritable: false },
    ],
    data,
  });
}

/**
 * Converts a `snarkjs` BN254 Groth16 proof JSON into the exact Big-Endian uncompressed
 * format expected by `groth16-solana 0.3.1` (`iwallet_sol_vault`).
 */
export function serializeSnarkjsProofForSolana(proof: {
  pi_a: string[];
  pi_b: string[][];
  pi_c: string[];
}): SerializedSolanaGroth16Proof {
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

  return { proofA, proofB, proofC };
}

export function deriveSolanaVaultPdas(programId: PublicKey, owner: PublicKey) {
  const [vaultPda, vaultBump] = PublicKey.findProgramAddressSync(
    [VAULT_SEED, owner.toBuffer()],
    programId
  );
  const [treasuryPda, treasuryBump] = PublicKey.findProgramAddressSync(
    [TREASURY_SEED, vaultPda.toBuffer()],
    programId
  );
  return { vaultPda, vaultBump, treasuryPda, treasuryBump };
}

export function deriveSolanaNoncePda(programId: PublicKey, vaultPda: PublicKey, nonce: Uint8Array) {
  const [noncePda, nonceBump] = PublicKey.findProgramAddressSync(
    [NONCE_SEED, vaultPda.toBuffer(), Buffer.from(nonce)],
    programId
  );
  return { noncePda, nonceBump };
}

export function deriveSolanaSplPolicyPda(
  programId: PublicKey,
  vaultPda: PublicKey,
  mint: PublicKey
) {
  const [policyPda, policyBump] = PublicKey.findProgramAddressSync(
    [SPL_POLICY_SEED, vaultPda.toBuffer(), mint.toBuffer()],
    programId
  );
  return { policyPda, policyBump };
}

export function encodeInitVaultIxData(params: {
  identityHashBe: Uint8Array;
  maxTxLamports: bigint;
  dailyCapLamports: bigint;
}): Buffer {
  if (params.identityHashBe.length !== 32) throw new Error('identityHashBe must be 32 bytes');
  const buf = Buffer.alloc(1 + 32 + 8 + 8);
  buf.writeUInt8(0, 0);
  Buffer.from(params.identityHashBe).copy(buf, 1);
  buf.writeBigUInt64LE(params.maxTxLamports, 33);
  buf.writeBigUInt64LE(params.dailyCapLamports, 41);
  return buf;
}

export function encodeUpdatePolicyIxData(params: {
  maxTxLamports: bigint;
  dailyCapLamports: bigint;
  paused: boolean;
}): Buffer {
  const buf = Buffer.alloc(1 + 8 + 8 + 1);
  buf.writeUInt8(1, 0);
  buf.writeBigUInt64LE(params.maxTxLamports, 1);
  buf.writeBigUInt64LE(params.dailyCapLamports, 9);
  buf.writeUInt8(params.paused ? 1 : 0, 17);
  return buf;
}

export function encodeRotateIdentityIxData(newIdentityHashBe: Uint8Array): Buffer {
  if (newIdentityHashBe.length !== 32) throw new Error('newIdentityHashBe must be 32 bytes');
  const buf = Buffer.alloc(1 + 32);
  buf.writeUInt8(2, 0);
  Buffer.from(newIdentityHashBe).copy(buf, 1);
  return buf;
}

export function encodeWithdrawWithProofIxData(params: {
  amountLamports: bigint;
  nonce: Uint8Array;
  proofA: Uint8Array;
  proofB: Uint8Array;
  proofC: Uint8Array;
}): Buffer {
  if (params.nonce.length !== 32) throw new Error('nonce must be 32 bytes');
  if (params.proofA.length !== 64) throw new Error('proofA must be 64 bytes');
  if (params.proofB.length !== 128) throw new Error('proofB must be 128 bytes');
  if (params.proofC.length !== 64) throw new Error('proofC must be 64 bytes');

  const buf = Buffer.alloc(1 + 8 + 32 + 64 + 128 + 64);
  let off = 0;
  buf.writeUInt8(3, off);
  off += 1;
  buf.writeBigUInt64LE(params.amountLamports, off);
  off += 8;
  Buffer.from(params.nonce).copy(buf, off);
  off += 32;
  Buffer.from(params.proofA).copy(buf, off);
  off += 64;
  Buffer.from(params.proofB).copy(buf, off);
  off += 128;
  Buffer.from(params.proofC).copy(buf, off);
  return buf;
}

export function encodeOwnerWithdrawIxData(amountLamports: bigint): Buffer {
  const buf = Buffer.alloc(1 + 8);
  buf.writeUInt8(4, 0);
  buf.writeBigUInt64LE(amountLamports, 1);
  return buf;
}

export function encodeSetSplPolicyIxData(params: {
  maxTxAmount: bigint;
  dailyCapAmount: bigint;
  paused: boolean;
}): Buffer {
  const buf = Buffer.alloc(1 + 8 + 8 + 1);
  buf.writeUInt8(5, 0);
  buf.writeBigUInt64LE(params.maxTxAmount, 1);
  buf.writeBigUInt64LE(params.dailyCapAmount, 9);
  buf.writeUInt8(params.paused ? 1 : 0, 17);
  return buf;
}

export function encodeWithdrawSplWithProofIxData(params: {
  amount: bigint;
  decimals: number;
  nonce: Uint8Array;
  proofA: Uint8Array;
  proofB: Uint8Array;
  proofC: Uint8Array;
}): Buffer {
  if (params.nonce.length !== 32) throw new Error('nonce must be 32 bytes');
  if (params.proofA.length !== 64) throw new Error('proofA must be 64 bytes');
  if (params.proofB.length !== 128) throw new Error('proofB must be 128 bytes');
  if (params.proofC.length !== 64) throw new Error('proofC must be 64 bytes');

  const buf = Buffer.alloc(1 + 8 + 1 + 32 + 64 + 128 + 64);
  let off = 0;
  buf.writeUInt8(6, off);
  off += 1;
  buf.writeBigUInt64LE(params.amount, off);
  off += 8;
  buf.writeUInt8(params.decimals & 0xff, off);
  off += 1;
  Buffer.from(params.nonce).copy(buf, off);
  off += 32;
  Buffer.from(params.proofA).copy(buf, off);
  off += 64;
  Buffer.from(params.proofB).copy(buf, off);
  off += 128;
  Buffer.from(params.proofC).copy(buf, off);
  return buf;
}

export function encodeOwnerWithdrawSplIxData(params: {
  amount: bigint;
  decimals: number;
}): Buffer {
  const buf = Buffer.alloc(1 + 8 + 1);
  buf.writeUInt8(7, 0);
  buf.writeBigUInt64LE(params.amount, 1);
  buf.writeUInt8(params.decimals & 0xff, 9);
  return buf;
}

export function decodeSplPolicyStateAccount(
  data: Uint8Array,
  policyPda: PublicKey,
  decimals: number
): DecodedSplPolicyState {
  const buf = Buffer.from(data);
  if (buf.length < SPL_POLICY_STATE_LEN) {
    throw new Error(`SPL policy account data too small (${buf.length} < ${SPL_POLICY_STATE_LEN})`);
  }
  if (!buf.subarray(0, 8).equals(SPL_POLICY_MAGIC)) {
    throw new Error('Invalid iWallet SPL policy account discriminator');
  }
  const mint = new PublicKey(buf.subarray(42, 74)).toBase58();
  const maxTxBaseUnits = buf.readBigUInt64LE(74);
  const dailyCapBaseUnits = buf.readBigUInt64LE(82);
  const spentTodayBaseUnits = buf.readBigUInt64LE(90);
  const dayWindowStartTs = Number(buf.readBigInt64LE(98));
  const paused = buf.readUInt8(106) !== 0;

  const nowSec = Math.floor(Date.now() / 1000);
  const effectiveSpentToday =
    nowSec - dayWindowStartTs >= 86_400 ? 0n : spentTodayBaseUnits;
  const remainingDaily =
    dailyCapBaseUnits > effectiveSpentToday ? dailyCapBaseUnits - effectiveSpentToday : 0n;
  const scale = 10 ** Math.max(0, Math.min(12, decimals));

  return {
    exists: true,
    policyPda: policyPda.toBase58(),
    mint,
    maxTxBaseUnits: maxTxBaseUnits.toString(),
    maxTx: Number(maxTxBaseUnits) / scale,
    dailyCapBaseUnits: dailyCapBaseUnits.toString(),
    dailyCap: Number(dailyCapBaseUnits) / scale,
    spentTodayBaseUnits: effectiveSpentToday.toString(),
    spentToday: Number(effectiveSpentToday) / scale,
    remainingDaily: Number(remainingDaily) / scale,
    dayWindowStartTs,
    paused,
  };
}

export function decodeVaultStateAccount(
  data: Uint8Array,
  vaultPda: PublicKey,
  treasuryPda: PublicKey,
  treasuryLamports: number,
  solPriceUsd: number | null,
  cluster: SolanaClusterId
): DecodedSolanaVaultState {
  const buf = Buffer.from(data);
  if (buf.length < VAULT_STATE_LEN) {
    throw new Error(`Vault account data too small (${buf.length} < ${VAULT_STATE_LEN})`);
  }
  if (!buf.subarray(0, 8).equals(VAULT_MAGIC)) {
    throw new Error('Invalid iWallet Solana Vault account discriminator');
  }
  const version = buf.readUInt8(8);
  const bump = buf.readUInt8(9);
  const treasuryBump = buf.readUInt8(10);
  const owner = new PublicKey(buf.subarray(11, 43)).toBase58();
  const identityHashHex = '0x' + buf.subarray(43, 75).toString('hex');
  const maxTxLamports = buf.readBigUInt64LE(75);
  const dailyCapLamports = buf.readBigUInt64LE(83);
  const spentTodayLamports = buf.readBigUInt64LE(91);
  const dayWindowStartTs = Number(buf.readBigInt64LE(99));
  const txCount = Number(buf.readBigUInt64LE(107));
  const paused = buf.readUInt8(115) !== 0;
  const lastIntentHashHex = '0x' + buf.subarray(116, 148).toString('hex');

  const nowSec = Math.floor(Date.now() / 1000);
  const effectiveSpentToday =
    nowSec - dayWindowStartTs >= 86_400 ? 0n : spentTodayLamports;
  const remainingDaily =
    dailyCapLamports > effectiveSpentToday ? dailyCapLamports - effectiveSpentToday : 0n;
  const treasuryBalanceSol = treasuryLamports / LAMPORTS_PER_SOL;
  const clusterParam = getSolanaExplorerClusterQuery(cluster);

  return {
    vaultPda: vaultPda.toBase58(),
    treasuryPda: treasuryPda.toBase58(),
    version,
    bump,
    treasuryBump,
    owner,
    identityHashHex,
    maxTxLamports: maxTxLamports.toString(),
    maxTxSol: Number(maxTxLamports) / LAMPORTS_PER_SOL,
    dailyCapLamports: dailyCapLamports.toString(),
    dailyCapSol: Number(dailyCapLamports) / LAMPORTS_PER_SOL,
    spentTodayLamports: effectiveSpentToday.toString(),
    spentTodaySol: Number(effectiveSpentToday) / LAMPORTS_PER_SOL,
    remainingDailySol: Number(remainingDaily) / LAMPORTS_PER_SOL,
    dayWindowStartTs,
    txCount,
    paused,
    lastIntentHashHex,
    treasuryBalanceLamports: String(treasuryLamports),
    treasuryBalanceSol: Number(treasuryBalanceSol.toFixed(6)),
    treasuryValueUsd:
      solPriceUsd !== null ? Number((treasuryBalanceSol * solPriceUsd).toFixed(2)) : null,
    explorerVaultUrl: `https://explorer.solana.com/address/${vaultPda.toBase58()}${clusterParam}`,
    explorerTreasuryUrl: `https://explorer.solana.com/address/${treasuryPda.toBase58()}${clusterParam}`,
  };
}

const DEFAULT_DEVNET_FALLBACK_RPCS = [
  'https://api.devnet.solana.com',
  'https://solana-devnet.drpc.org',
] as const;

const DEFAULT_TESTNET_FALLBACK_RPCS = [
  'https://api.testnet.solana.com',
] as const;

const DEFAULT_MAINNET_FALLBACK_RPCS = [
  'https://api.mainnet-beta.solana.com',
  'https://solana.drpc.org',
] as const;

const SOLANA_RPC_TIMEOUT_MS = 8_000;
const VAULT_SNAPSHOT_CACHE_TTL_MS = 15 * 60_000;
const VAULT_SNAPSHOT_CACHE_MAX_ENTRIES = 500;

export function isTransientSolanaRpcError(err: unknown): boolean {
  const msg = String(
    err instanceof Error
      ? `${err.message} ${(err as any)?.cause?.message || ''} ${(err as any)?.code || ''} ${(err as any)?.cause?.code || ''}`
      : err || ''
  ).toLowerCase();
  return (
    msg.includes('fetch failed') ||
    msg.includes('econnreset') ||
    msg.includes('econnrefused') ||
    msg.includes('etimedout') ||
    msg.includes('enotfound') ||
    msg.includes('eai_again') ||
    msg.includes('socket hang up') ||
    msg.includes('und_err') ||
    msg.includes('aborted') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('network') ||
    msg.includes('429') ||
    msg.includes('too many requests') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('bad gateway') ||
    msg.includes('service unavailable') ||
    msg.includes('failed to get info about account') ||
    msg.includes('failed to get balance') ||
    msg.includes('failed to get recent blockhash')
  );
}

function createTimedSolanaFetch(timeoutMs = SOLANA_RPC_TIMEOUT_MS): typeof fetch {
  return async (input, init) => {
    const timeoutSignal =
      typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(timeoutMs)
        : undefined;
    const signal =
      init?.signal && timeoutSignal && typeof (AbortSignal as any).any === 'function'
        ? (AbortSignal as any).any([init.signal, timeoutSignal])
        : init?.signal ?? timeoutSignal;
    return fetch(input, { ...init, ...(signal ? { signal } : {}) });
  };
}

export interface SolanaVaultByOwnerResult {
  exists: boolean;
  cluster?: SolanaClusterId;
  programConfigured?: boolean;
  programId?: string | null;
  missingEnvKey?: string | null;
  vaultPda: string;
  treasuryPda: string;
  vault: DecodedSolanaVaultState | null;
  tokens: SolanaVaultTokenBalance[];
  rpcDegraded?: boolean;
  stale?: boolean;
  rpcWarning?: string;
}

@Injectable()
export class SolanaVaultService {
  private readonly cachedRelayerByCluster = new Map<SolanaClusterId, Keypair | null>();
  private readonly connectionsByUrl = new Map<string, Connection>();
  private readonly vaultSnapshotCache = new Map<
    string,
    { cachedAtMs: number; snapshot: SolanaVaultByOwnerResult }
  >();

  constructor(private readonly coingecko: CoinGeckoAnalystService) {}

  getCluster(override?: string | null): SolanaClusterId {
    return override ? normalizeSolanaCluster(override, getSolanaCluster()) : getSolanaCluster();
  }

  getRpcUrls(clusterOverride?: SolanaClusterId): string[] {
    const cluster = this.getCluster(clusterOverride);
    const primary = getSolanaRpcUrl(cluster);
    const extras = getSolanaFallbackRpcUrls(cluster).filter((u) => /^https?:\/\//i.test(u));
    const defaults =
      cluster === 'mainnet-beta'
        ? DEFAULT_MAINNET_FALLBACK_RPCS
        : cluster === 'testnet'
          ? DEFAULT_TESTNET_FALLBACK_RPCS
          : DEFAULT_DEVNET_FALLBACK_RPCS;

    const seen = new Set<string>();
    const out: string[] = [];
    for (const url of [primary, ...extras, ...defaults]) {
      if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) continue;
      seen.add(url);
      out.push(url);
    }
    return out;
  }

  getRpcUrl(clusterOverride?: SolanaClusterId): string {
    return this.getRpcUrls(clusterOverride)[0]!;
  }

  getConnection(rpcUrlOrCluster?: string): Connection {
    const isCluster =
      rpcUrlOrCluster === 'devnet' ||
      rpcUrlOrCluster === 'testnet' ||
      rpcUrlOrCluster === 'mainnet-beta';
    const url = (
      isCluster
        ? this.getRpcUrl(rpcUrlOrCluster as SolanaClusterId)
        : rpcUrlOrCluster || this.getRpcUrl()
    ).trim();
    const existing = this.connectionsByUrl.get(url);
    if (existing) return existing;
    const conn = new Connection(url, {
      commitment: 'confirmed',
      disableRetryOnRateLimit: false,
      fetch: createTimedSolanaFetch(SOLANA_RPC_TIMEOUT_MS),
    });
    this.connectionsByUrl.set(url, conn);
    return conn;
  }

  /**
   * Executes a Solana RPC operation with transient-error retries and automatic failover
   * across configured + fallback RPC endpoints so public RPC socket drops never cause HTTP 500s.
   */
  async runWithRpcFailover<T>(
    opLabel: string,
    fn: (connection: Connection, rpcUrl: string) => Promise<T>,
    opts?: { maxRetriesPerEndpoint?: number; baseBackoffMs?: number; cluster?: SolanaClusterId }
  ): Promise<{ value: T; connection: Connection; rpcUrl: string }> {
    const urls = this.getRpcUrls(opts?.cluster);
    const retriesPerEndpoint = Math.max(1, opts?.maxRetriesPerEndpoint ?? 2);
    const baseBackoffMs = Math.max(0, opts?.baseBackoffMs ?? 200);
    let lastError: unknown = null;

    for (let uIdx = 0; uIdx < urls.length; uIdx++) {
      const url = urls[uIdx]!;
      const conn = this.getConnection(url);
      for (let attempt = 0; attempt < retriesPerEndpoint; attempt++) {
        try {
          const value = await fn(conn, url);
          return { value, connection: conn, rpcUrl: url };
        } catch (err) {
          lastError = err;
          if (!isTransientSolanaRpcError(err)) {
            throw err;
          }
          const isLastAttemptOverall =
            uIdx === urls.length - 1 && attempt === retriesPerEndpoint - 1;
          if (!isLastAttemptOverall && baseBackoffMs > 0) {
            await new Promise((r) => setTimeout(r, baseBackoffMs * (attempt + 1)));
          }
        }
      }
    }

    const msg = lastError instanceof Error ? lastError.message : String(lastError || 'Unknown RPC error');
    const wrapped = new Error(`Solana RPC failover exhausted during ${opLabel}: ${msg}`);
    (wrapped as any).cause = lastError;
    throw wrapped;
  }

  private setCachedVaultSnapshot(cacheKey: string, snapshot: SolanaVaultByOwnerResult): void {
    if (this.vaultSnapshotCache.size >= VAULT_SNAPSHOT_CACHE_MAX_ENTRIES) {
      const oldestKey = this.vaultSnapshotCache.keys().next().value;
      if (oldestKey) this.vaultSnapshotCache.delete(oldestKey);
    }
    this.vaultSnapshotCache.set(cacheKey, { cachedAtMs: Date.now(), snapshot });
  }

  private getFreshCachedVaultSnapshot(cacheKey: string): SolanaVaultByOwnerResult | null {
    const entry = this.vaultSnapshotCache.get(cacheKey);
    if (!entry) return null;
    if (Date.now() - entry.cachedAtMs > VAULT_SNAPSHOT_CACHE_TTL_MS) {
      this.vaultSnapshotCache.delete(cacheKey);
      return null;
    }
    return entry.snapshot;
  }

  getProgramId(clusterOverride?: string | null): PublicKey | null {
    const cluster = this.getCluster(clusterOverride);
    return getSolanaVaultProgramId(cluster);
  }

  private requireProgramIdForCluster(cluster: SolanaClusterId): PublicKey {
    const programId = this.getProgramId(cluster);
    if (!programId) {
      const suffix = getSolanaClusterEnvSuffix(cluster);
      throw new Error(
        `SOLANA_VAULT_PROGRAM_ID_${suffix} is not configured for Solana ${cluster}. Set SOLANA_VAULT_PROGRAM_ID_${suffix} in backend/.env.`
      );
    }
    return programId;
  }

  getRelayerKeypair(clusterOverride?: string | null): Keypair | null {
    const cluster = this.getCluster(clusterOverride);
    if (this.cachedRelayerByCluster.has(cluster)) {
      return this.cachedRelayerByCluster.get(cluster) ?? null;
    }
    const raw = getSolanaRelayerPrivateKeyRaw(cluster);
    if (raw) {
      try {
        const arr = JSON.parse(raw) as number[];
        const kp = Keypair.fromSecretKey(Uint8Array.from(arr));
        this.cachedRelayerByCluster.set(cluster, kp);
        return kp;
      } catch {
        try {
          const decoded = Buffer.from(raw, 'base64');
          if (decoded.length === 64) {
            const kp = Keypair.fromSecretKey(Uint8Array.from(decoded));
            this.cachedRelayerByCluster.set(cluster, kp);
            return kp;
          }
        } catch {
          // ignore
        }
      }
    }

    // Fallback to local Solana CLI keypair only for non-mainnet clusters or the configured default cluster (never committed)
    if (cluster !== 'mainnet-beta' || getSolanaCluster() === 'mainnet-beta') {
      const defaultCliPath = path.join(
        process.env.HOME || '',
        '.config/solana/id.json'
      );
      if (defaultCliPath && fs.existsSync(defaultCliPath)) {
        try {
          const arr = JSON.parse(fs.readFileSync(defaultCliPath, 'utf8')) as number[];
          const kp = Keypair.fromSecretKey(Uint8Array.from(arr));
          this.cachedRelayerByCluster.set(cluster, kp);
          return kp;
        } catch {
          // ignore
        }
      }
    }
    this.cachedRelayerByCluster.set(cluster, null);
    return null;
  }

  async getRailStatus(clusterOverride?: string) {
    const cluster = this.getCluster(clusterOverride);
    const envCfg = getSolanaEnvironmentConfig(cluster);
    const programId = this.getProgramId(cluster);
    const relayer = this.getRelayerKeypair(cluster);
    const connection = this.getConnection(cluster);

    let relayerBalanceSol: number | null = null;
    let programDeployed = false;

    if (relayer) {
      try {
        const lamports = await connection.getBalance(relayer.publicKey, 'confirmed');
        relayerBalanceSol = Number((lamports / LAMPORTS_PER_SOL).toFixed(6));
      } catch {
        // ignore rpc hiccup
      }
    }
    if (programId) {
      try {
        const info = await connection.getAccountInfo(programId, 'confirmed');
        programDeployed = Boolean(info?.executable);
      } catch {
        // ignore rpc hiccup
      }
    }

    const clusterParam = getSolanaExplorerClusterQuery(cluster);
    return {
      ok: true,
      rail: 'solana',
      cluster,
      rpcUrl: this.getRpcUrl(cluster),
      programId: programId?.toBase58() || null,
      programConfigured: Boolean(programId),
      programDeployed,
      ptbRouterProgramId: envCfg.ptbRouterProgramId,
      ptbRouterConfigured: envCfg.ptbRouterConfigured,
      usdcMint: envCfg.usdcMint,
      missingEnvKeys: envCfg.missingEnvKeys,
      programExplorerUrl: programId
        ? `https://explorer.solana.com/address/${programId.toBase58()}${clusterParam}`
        : null,
      relayerAddress: relayer?.publicKey.toBase58() || null,
      relayerBalanceSol,
      zkCircuit: {
        curve: 'BN254',
        protocol: 'Groth16',
        verifier: 'groth16-solana 0.3.1 (native Solana alt_bn128 syscalls)',
        domainTag: 'IWALLET_SOLANA_V1',
        chainDomainScalar: SOLANA_CHAIN_DOMAIN.toString(),
        publicInputs: ['identity_hash', 'intent_hash'],
      },
      coingecko: this.coingecko.getPlanStatus(),
      coingeckoMcp: coinGeckoMcpClientSingleton.getStatus(),
    };
  }

  async deriveSolanaIdentityFromMasterWitness(masterW: string | bigint) {
    const poseidon = await getPoseidon();
    const wSolana = poseidon.F.toObject(
      poseidon([BigInt(masterW), SOLANA_CHAIN_DOMAIN])
    ) as bigint;
    const identityHashField = poseidon.F.toObject(poseidon([wSolana])) as bigint;
    const identityHashBe = fieldDecToBe32(identityHashField.toString());
    return {
      wSolana: wSolana.toString(),
      identityHashDec: identityHashField.toString(),
      identityHashBe,
      identityHashHex: '0x' + Buffer.from(identityHashBe).toString('hex'),
    };
  }

  async generateProofForSolanaIntent(params: {
    wSolana: string | bigint;
    vaultPda: string;
    recipient: string;
    amountLamports: bigint;
    nonceHex?: string;
  }) {
    const poseidon = await getPoseidon();
    const wBig = BigInt(params.wSolana);
    const identityHashField = poseidon.F.toObject(poseidon([wBig])) as bigint;
    const identityHashBe = fieldDecToBe32(identityHashField.toString());

    const nonce = params.nonceHex
      ? Uint8Array.from(Buffer.from(params.nonceHex.replace(/^0x/i, ''), 'hex'))
      : Uint8Array.from(crypto.randomBytes(32));

    const vaultPk = new PublicKey(params.vaultPda);
    const recipientPk = new PublicKey(params.recipient);
    const intentHashBe = computeSolanaIntentHash(vaultPk, nonce, params.amountLamports, recipientPk);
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
      throw new Error('Generated Solana Groth16 proof failed local verification.');
    }

    const serialized = serializeSnarkjsProofForSolana(proof);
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

  async generateProofForSolanaSplIntent(params: {
    wSolana: string | bigint;
    vaultPda: string;
    mint: string;
    destinationTokenAccount: string;
    amountBaseUnits: bigint;
    nonceHex?: string;
  }) {
    const poseidon = await getPoseidon();
    const wBig = BigInt(params.wSolana);
    const identityHashField = poseidon.F.toObject(poseidon([wBig])) as bigint;
    const identityHashBe = fieldDecToBe32(identityHashField.toString());

    const nonce = params.nonceHex
      ? Uint8Array.from(Buffer.from(params.nonceHex.replace(/^0x/i, ''), 'hex'))
      : Uint8Array.from(crypto.randomBytes(32));

    const vaultPk = new PublicKey(params.vaultPda);
    const mintPk = new PublicKey(params.mint);
    const destAtaPk = new PublicKey(params.destinationTokenAccount);
    const intentHashBe = computeSolanaSplIntentHash(
      vaultPk,
      mintPk,
      nonce,
      params.amountBaseUnits,
      destAtaPk
    );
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
      throw new Error('Generated Solana SPL Groth16 proof failed local verification.');
    }

    const serialized = serializeSnarkjsProofForSolana(proof);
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

  private async resolveOnChainMintMeta(
    mintPk: PublicKey,
    fallbackDecimals?: number,
    clusterOverride?: string
  ): Promise<{ tokenProgramId: PublicKey; decimals: number }> {
    const cluster = this.getCluster(clusterOverride);
    const connection = this.getConnection(cluster);
    const info = await connection.getParsedAccountInfo(mintPk, 'confirmed');
    const owner = info.value?.owner;
    if (!owner || (!owner.equals(SPL_TOKEN_PROGRAM_ID) && !owner.equals(SPL_TOKEN_2022_PROGRAM_ID))) {
      throw new Error(
        `Mint ${mintPk.toBase58()} is not an active SPL Token or Token-2022 mint on Solana ${cluster}.`
      );
    }
    const parsedDecimals = Number((info.value?.data as any)?.parsed?.info?.decimals);
    const decimals = Number.isInteger(parsedDecimals)
      ? parsedDecimals
      : Number.isInteger(fallbackDecimals)
        ? Number(fallbackDecimals)
        : 6;
    return { tokenProgramId: owner, decimals };
  }

  async getVaultByOwner(
    ownerAddress: string,
    clusterOverride?: string,
    opts?: { requireFreshChain?: boolean }
  ): Promise<SolanaVaultByOwnerResult> {
    const cluster = this.getCluster(clusterOverride);
    const programId = this.getProgramId(cluster);
    const usdcMint = getSolanaUsdcMint(cluster);
    const owner = new PublicKey(ownerAddress);

    if (!programId) {
      const suffix = getSolanaClusterEnvSuffix(cluster);
      const missingEnvKey = `SOLANA_VAULT_PROGRAM_ID_${suffix}`;
      const [ownerLamports, solPriceUsd] = await Promise.all([
        this.runWithRpcFailover(
          'getOwnerBalanceUnconfigured',
          (conn) => conn.getBalance(owner, 'confirmed'),
          { cluster, maxRetriesPerEndpoint: 1 }
        )
          .then((r) => r.value)
          .catch(() => 0),
        this.coingecko
          .getSimplePrices(['solana'], ['usd'])
          .then((r) => Number(r.data?.solana?.usd ?? NaN))
          .catch(() => NaN),
      ]);
      const solBalance = ownerLamports / LAMPORTS_PER_SOL;
      const validSolPrice = Number.isFinite(solPriceUsd) ? solPriceUsd : null;
      return {
        exists: false,
        cluster,
        programConfigured: false,
        programId: null,
        missingEnvKey,
        vaultPda: '',
        treasuryPda: '',
        vault: null,
        tokens: [
          {
            mint: 'So11111111111111111111111111111111111111112',
            symbol: 'SOL',
            name: 'Solana Native',
            decimals: 9,
            amount: Number(solBalance.toFixed(6)),
            formattedBalance: `${solBalance.toFixed(4)} SOL`,
            valueUsd: validSolPrice !== null ? Number((solBalance * validSolPrice).toFixed(2)) : null,
            isNative: true,
          },
          {
            mint: usdcMint,
            symbol: 'USDC',
            name: 'USD Coin (SPL)',
            decimals: 6,
            amount: 0,
            formattedBalance: '0.00 USDC',
            valueUsd: 0,
            tokenProgramId: SPL_TOKEN_PROGRAM_ID.toBase58(),
            splPolicy: null,
          },
        ],
        rpcWarning: `Solana Vault program is not configured for ${cluster} yet. Deploy solana-protocol on ${cluster} and set ${missingEnvKey} in backend/.env.`,
      };
    }

    const { vaultPda, treasuryPda } = deriveSolanaVaultPdas(programId, owner);
    const cacheKey = `${cluster}:${programId.toBase58()}:${owner.toBase58()}`;

    const solPricePromise = this.coingecko
      .getSimplePrices(['solana'], ['usd'])
      .then((r) => Number(r.data?.solana?.usd ?? NaN))
      .catch(() => NaN);

    let vaultAcc: Awaited<ReturnType<Connection['getAccountInfo']>> = null;
    let treasuryLamports = 0;
    let activeConnection: Connection;

    try {
      const core = await this.runWithRpcFailover(
        'getVaultByOwner',
        async (conn) => {
          if (typeof conn.getMultipleAccountsInfo === 'function') {
            const [vAcc, tAcc] = await conn.getMultipleAccountsInfo(
              [vaultPda, treasuryPda],
              'confirmed'
            );
            return {
              vaultAcc: vAcc ?? null,
              treasuryLamports: Number(tAcc?.lamports ?? 0),
            };
          }
          const [vAcc, lamports] = await Promise.all([
            conn.getAccountInfo(vaultPda, 'confirmed'),
            conn.getBalance(treasuryPda, 'confirmed'),
          ]);
          return { vaultAcc: vAcc, treasuryLamports: lamports };
        },
        { cluster }
      );
      vaultAcc = core.value.vaultAcc;
      treasuryLamports = core.value.treasuryLamports;
      activeConnection = core.connection;
    } catch (err) {
      if (!isTransientSolanaRpcError(err)) {
        throw err;
      }
      const errMsg = err instanceof Error ? err.message : String(err);
      console.warn(
        `[SolanaVaultService] Transient Solana RPC outage on getVaultByOwner(${owner.toBase58()} / ${vaultPda.toBase58()}): ${errMsg}`
      );
      if (opts?.requireFreshChain) {
        throw new Error(
          `LIVE_CHAIN_BALANCE_UNAVAILABLE: Could not read live on-chain Solana balance (${errMsg}). Please retry in a moment.`
        );
      }
      const cached = this.getFreshCachedVaultSnapshot(cacheKey);
      if (cached) {
        return {
          ...cached,
          rpcDegraded: true,
          stale: true,
          rpcWarning:
            'Solana RPC is temporarily unreachable; showing your last synced vault snapshot.',
        };
      }
      return {
        exists: false,
        cluster,
        programConfigured: true,
        programId: programId.toBase58(),
        vaultPda: vaultPda.toBase58(),
        treasuryPda: treasuryPda.toBase58(),
        vault: null,
        tokens: [
          {
            mint: 'So11111111111111111111111111111111111111112',
            symbol: 'SOL',
            name: 'Solana Native',
            decimals: 9,
            amount: 0,
            formattedBalance: '0.0000 SOL',
            valueUsd: null,
            isNative: true,
          },
          {
            mint: usdcMint,
            symbol: 'USDC',
            name: 'USD Coin (SPL)',
            decimals: 6,
            amount: 0,
            formattedBalance: '0.00 USDC',
            valueUsd: 0,
            tokenProgramId: SPL_TOKEN_PROGRAM_ID.toBase58(),
            splPolicy: null,
          },
        ],
        rpcDegraded: true,
        rpcWarning: 'Solana RPC is temporarily unreachable. Please retry in a moment.',
      };
    }

    const [solPriceUsd, splAccounts, spl2022Accounts] = await Promise.all([
      solPricePromise,
      activeConnection
        .getParsedTokenAccountsByOwner(treasuryPda, { programId: SPL_TOKEN_PROGRAM_ID })
        .catch(() => ({ value: [] as any[] })),
      activeConnection
        .getParsedTokenAccountsByOwner(treasuryPda, { programId: SPL_TOKEN_2022_PROGRAM_ID })
        .catch(() => ({ value: [] as any[] })),
    ]);

    const solBalance = treasuryLamports / LAMPORTS_PER_SOL;
    const validSolPrice = Number.isFinite(solPriceUsd) ? solPriceUsd : null;

    const splByMint = new Map<
      string,
      { amount: number; decimals: number; tokenProgramId: string }
    >();
    const ingestTokenAccounts = (rows: any[], progId: string) => {
      for (const acc of rows) {
        const info = acc?.account?.data?.parsed?.info;
        const mint = String(info?.mint || '').trim();
        const uiAmount = Number(info?.tokenAmount?.uiAmount ?? 0);
        const decimals = Number(info?.tokenAmount?.decimals ?? 6);
        if (mint && Number.isFinite(uiAmount)) {
          const prev = splByMint.get(mint);
          splByMint.set(mint, {
            amount: (prev?.amount ?? 0) + uiAmount,
            decimals,
            tokenProgramId: prev?.tokenProgramId ?? progId,
          });
        }
      }
    };
    ingestTokenAccounts(splAccounts.value, SPL_TOKEN_PROGRAM_ID.toBase58());
    ingestTokenAccounts(spl2022Accounts.value, SPL_TOKEN_2022_PROGRAM_ID.toBase58());

    const usdcHeld =
      splByMint.get(usdcMint)?.amount ??
      (cluster === 'mainnet-beta'
        ? splByMint.get(SOLANA_MAINNET_USDC_MINT)?.amount
        : splByMint.get(SOLANA_DEVNET_USDC_MINT)?.amount) ??
      0;

    const tokens: SolanaVaultTokenBalance[] = [
      {
        mint: 'So11111111111111111111111111111111111111112',
        symbol: 'SOL',
        name: 'Solana Native',
        decimals: 9,
        amount: Number(solBalance.toFixed(6)),
        formattedBalance: `${solBalance.toFixed(4)} SOL`,
        valueUsd: validSolPrice !== null ? Number((solBalance * validSolPrice).toFixed(2)) : null,
        isNative: true,
      },
      {
        mint: usdcMint,
        symbol: 'USDC',
        name: 'USD Coin (SPL)',
        decimals: 6,
        amount: Number(usdcHeld.toFixed(6)),
        formattedBalance: `${usdcHeld.toFixed(2)} USDC`,
        valueUsd: Number(usdcHeld.toFixed(2)),
        tokenProgramId: SPL_TOKEN_PROGRAM_ID.toBase58(),
        splPolicy: null,
      },
    ];

    for (const [mint, row] of splByMint.entries()) {
      if (
        mint === SOLANA_MAINNET_USDC_MINT ||
        mint === SOLANA_DEVNET_USDC_MINT ||
        row.amount <= 0
      ) {
        continue;
      }
      const known = this.coingecko.resolveKnownSolanaToken(mint);
      const sym = known?.symbol || mint.slice(0, 6);
      tokens.push({
        mint,
        symbol: sym,
        name:
          row.tokenProgramId === SPL_TOKEN_2022_PROGRAM_ID.toBase58()
            ? known
              ? `${known.symbol} (Token-2022)`
              : 'Token-2022'
            : known
              ? `${known.symbol} (SPL)`
              : 'SPL Token',
        decimals: row.decimals,
        amount: Number(row.amount.toFixed(6)),
        formattedBalance: `${row.amount.toFixed(row.amount >= 1 ? 2 : 4)} ${sym}`,
        valueUsd: null,
        tokenProgramId: row.tokenProgramId,
        splPolicy: null,
      });
    }

    // Batch-read on-chain SplPolicyState PDAs for every SPL token row in one RPC round-trip
    const splTokens = tokens.filter((t) => !t.isNative);
    if (splTokens.length > 0) {
      try {
        const policyPdas = splTokens.map(
          (t) => deriveSolanaSplPolicyPda(programId, vaultPda, new PublicKey(t.mint)).policyPda
        );
        const policyAccounts = await activeConnection.getMultipleAccountsInfo(policyPdas, 'confirmed');
        splTokens.forEach((tok, idx) => {
          const acc = policyAccounts[idx];
          const pda = policyPdas[idx]!;
          if (acc?.data && acc.data.length >= SPL_POLICY_STATE_LEN) {
            try {
              tok.splPolicy = decodeSplPolicyStateAccount(acc.data, pda, tok.decimals);
            } catch {
              tok.splPolicy = null;
            }
          } else {
            tok.splPolicy = {
              exists: false,
              policyPda: pda.toBase58(),
              mint: tok.mint,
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
        });
      } catch {
        // non-fatal RPC hiccup
      }
    }

    if (!vaultAcc?.data || vaultAcc.data.length < VAULT_STATE_LEN) {
      const result: SolanaVaultByOwnerResult = {
        exists: false,
        cluster,
        programConfigured: true,
        programId: programId.toBase58(),
        vaultPda: vaultPda.toBase58(),
        treasuryPda: treasuryPda.toBase58(),
        vault: null,
        tokens,
      };
      this.setCachedVaultSnapshot(cacheKey, result);
      return result;
    }

    const decoded = decodeVaultStateAccount(
      vaultAcc.data,
      vaultPda,
      treasuryPda,
      treasuryLamports,
      validSolPrice,
      cluster
    );
    const result: SolanaVaultByOwnerResult = {
      exists: true,
      cluster,
      programConfigured: true,
      programId: programId.toBase58(),
      vaultPda: vaultPda.toBase58(),
      treasuryPda: treasuryPda.toBase58(),
      vault: decoded,
      tokens,
    };
    this.setCachedVaultSnapshot(cacheKey, result);
    return result;
  }

  async buildInitVaultTransaction(params: {
    ownerAddress: string;
    identityHashHex: string;
    maxTxSol: number;
    dailyCapSol: number;
    initialDepositSol?: number;
    sponsored?: boolean;
    cluster?: string;
  }) {
    const cluster = this.getCluster(params.cluster);
    const programId = this.requireProgramIdForCluster(cluster);

    const owner = new PublicKey(params.ownerAddress);
    const { vaultPda, treasuryPda } = deriveSolanaVaultPdas(programId, owner);
    const relayer = this.getRelayerKeypair(cluster);
    const useSponsor = Boolean(params.sponsored && relayer);
    const payer = useSponsor && relayer ? relayer.publicKey : owner;

    const identityHashBe = Uint8Array.from(
      Buffer.from(params.identityHashHex.replace(/^0x/i, ''), 'hex')
    );

    const maxTxLamports = BigInt(Math.max(1, Math.round(params.maxTxSol * LAMPORTS_PER_SOL)));
    const dailyCapLamports = BigInt(Math.max(1, Math.round(params.dailyCapSol * LAMPORTS_PER_SOL)));

    const ix = new TransactionInstruction({
      programId,
      keys: [
        { pubkey: payer, isSigner: true, isWritable: true },
        { pubkey: owner, isSigner: true, isWritable: false },
        { pubkey: vaultPda, isSigner: false, isWritable: true },
        { pubkey: treasuryPda, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: encodeInitVaultIxData({ identityHashBe, maxTxLamports, dailyCapLamports }),
    });

    const tx = new Transaction().add(ix);
    // On Devnet with gas sponsorship, cap starter funding at 0.05 SOL from relayer so users have
    // zero friction and zero faucet hunting while protecting the sponsor wallet from abuse.
    const requestedDeposit = Number(params.initialDepositSol || 0);
    const effectiveDepositSol =
      useSponsor && cluster === 'devnet'
        ? Math.min(Math.max(requestedDeposit, 0), 0.05)
        : useSponsor
          ? 0
          : requestedDeposit;
    if (effectiveDepositSol > 0) {
      tx.add(
        SystemProgram.transfer({
          fromPubkey: payer,
          toPubkey: treasuryPda,
          lamports: Math.round(effectiveDepositSol * LAMPORTS_PER_SOL),
        })
      );
    }

    const connection = this.getConnection(cluster);
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
    tx.recentBlockhash = blockhash;
    tx.feePayer = payer;

    return {
      ok: true,
      cluster,
      programId: programId.toBase58(),
      sponsored: useSponsor,
      feePayer: payer.toBase58(),
      starterDepositSol: effectiveDepositSol,
      vaultPda: vaultPda.toBase58(),
      treasuryPda: treasuryPda.toBase58(),
      blockhash,
      lastValidBlockHeight,
      transactionBase64: tx.serialize({ requireAllSignatures: false }).toString('base64'),
    };
  }

  async buildUpdatePolicyTransaction(params: {
    ownerAddress: string;
    maxTxSol: number;
    dailyCapSol: number;
    paused: boolean;
    sponsored?: boolean;
    cluster?: string;
  }) {
    const cluster = this.getCluster(params.cluster);
    const programId = this.requireProgramIdForCluster(cluster);

    const owner = new PublicKey(params.ownerAddress);
    const relayer = this.getRelayerKeypair(cluster);
    const useSponsor = Boolean(params.sponsored && relayer);
    const feePayer = useSponsor && relayer ? relayer.publicKey : owner;
    const { vaultPda } = deriveSolanaVaultPdas(programId, owner);
    const maxTxLamports = BigInt(Math.max(1, Math.round(params.maxTxSol * LAMPORTS_PER_SOL)));
    const dailyCapLamports = BigInt(Math.max(1, Math.round(params.dailyCapSol * LAMPORTS_PER_SOL)));

    const ix = new TransactionInstruction({
      programId,
      keys: [
        { pubkey: owner, isSigner: true, isWritable: false },
        { pubkey: vaultPda, isSigner: false, isWritable: true },
      ],
      data: encodeUpdatePolicyIxData({ maxTxLamports, dailyCapLamports, paused: params.paused }),
    });

    const connection = this.getConnection(cluster);
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
    const tx = new Transaction().add(ix);
    tx.recentBlockhash = blockhash;
    tx.feePayer = feePayer;

    return {
      ok: true,
      cluster,
      programId: programId.toBase58(),
      sponsored: useSponsor,
      feePayer: feePayer.toBase58(),
      vaultPda: vaultPda.toBase58(),
      blockhash,
      lastValidBlockHeight,
      transactionBase64: tx.serialize({ requireAllSignatures: false }).toString('base64'),
    };
  }

  async buildOwnerWithdrawTransaction(params: {
    ownerAddress: string;
    recipientAddress: string;
    amountSol: number;
    sponsored?: boolean;
    cluster?: string;
  }) {
    const cluster = this.getCluster(params.cluster);
    const programId = this.requireProgramIdForCluster(cluster);

    const owner = new PublicKey(params.ownerAddress);
    const relayer = this.getRelayerKeypair(cluster);
    const useSponsor = Boolean(params.sponsored && relayer);
    const feePayer = useSponsor && relayer ? relayer.publicKey : owner;
    const recipient = new PublicKey(params.recipientAddress);
    const { vaultPda, treasuryPda } = deriveSolanaVaultPdas(programId, owner);
    const amountLamports = BigInt(Math.max(1, Math.round(params.amountSol * LAMPORTS_PER_SOL)));
    const solNotionalUsd = await resolveAssetNotionalUsd({
      symbol: 'SOL',
      amount: Number(amountLamports) / LAMPORTS_PER_SOL,
    });
    const feeCalc = computePlatformFeeBigInt(amountLamports, {
      notionalUsd: solNotionalUsd,
      service: 'solana_vault',
    });
    const feeTreasury = getSolanaFeeTreasuryPublicKey(cluster, relayer?.publicKey ?? null);
    const collectFeeOnChain = Boolean(
      feeCalc.enabled &&
        feeCalc.feeRaw > 0n &&
        feeTreasury &&
        !feeTreasury.equals(recipient) &&
        !feeTreasury.equals(treasuryPda)
    );
    const recipientLamports = collectFeeOnChain ? feeCalc.netRaw : amountLamports;

    const ix = new TransactionInstruction({
      programId,
      keys: [
        { pubkey: owner, isSigner: true, isWritable: false },
        { pubkey: vaultPda, isSigner: false, isWritable: false },
        { pubkey: treasuryPda, isSigner: false, isWritable: true },
        { pubkey: recipient, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: encodeOwnerWithdrawIxData(recipientLamports),
    });

    const connection = this.getConnection(cluster);
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
    const tx = new Transaction().add(ix);
    if (collectFeeOnChain && feeTreasury) {
      tx.add(
        new TransactionInstruction({
          programId,
          keys: [
            { pubkey: owner, isSigner: true, isWritable: false },
            { pubkey: vaultPda, isSigner: false, isWritable: false },
            { pubkey: treasuryPda, isSigner: false, isWritable: true },
            { pubkey: feeTreasury, isSigner: false, isWritable: true },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          ],
          data: encodeOwnerWithdrawIxData(feeCalc.feeRaw),
        })
      );
    }
    tx.recentBlockhash = blockhash;
    tx.feePayer = feePayer;

    const platformFee = buildPlatformFeeReceipt({
      chain: 'solana',
      environment: cluster,
      service: 'solana_vault',
      asset: 'SOL',
      decimals: 9,
      grossAmount: Number(amountLamports) / LAMPORTS_PER_SOL,
      notionalUsd: solNotionalUsd,
      treasuryAddress: feeTreasury ? feeTreasury.toBase58() : null,
      collectedOnChain: collectFeeOnChain,
      reference: recipient.toBase58(),
    });

    return {
      ok: true,
      cluster,
      programId: programId.toBase58(),
      sponsored: useSponsor,
      feePayer: feePayer.toBase58(),
      vaultPda: vaultPda.toBase58(),
      treasuryPda: treasuryPda.toBase58(),
      platformFee,
      blockhash,
      lastValidBlockHeight,
      transactionBase64: tx.serialize({ requireAllSignatures: false }).toString('base64'),
    };
  }

  async buildSetSplPolicyTransaction(params: {
    ownerAddress: string;
    mintAddress: string;
    maxTxUi: number;
    dailyCapUi: number;
    decimals?: number;
    paused: boolean;
    sponsored?: boolean;
    cluster?: string;
  }) {
    const cluster = this.getCluster(params.cluster);
    const programId = this.requireProgramIdForCluster(cluster);

    const owner = new PublicKey(params.ownerAddress);
    const mint = new PublicKey(params.mintAddress);
    const { decimals } = await this.resolveOnChainMintMeta(mint, params.decimals, cluster);
    const relayer = this.getRelayerKeypair(cluster);
    const useSponsor = Boolean(params.sponsored && relayer);
    const payer = useSponsor && relayer ? relayer.publicKey : owner;
    const { vaultPda } = deriveSolanaVaultPdas(programId, owner);
    const { policyPda } = deriveSolanaSplPolicyPda(programId, vaultPda, mint);

    const scale = 10 ** Math.max(0, Math.min(12, decimals));
    const maxTxAmount = BigInt(Math.max(1, Math.round(params.maxTxUi * scale)));
    const dailyCapAmount = BigInt(Math.max(1, Math.round(params.dailyCapUi * scale)));

    const ix = new TransactionInstruction({
      programId,
      keys: [
        { pubkey: payer, isSigner: true, isWritable: true },
        { pubkey: owner, isSigner: true, isWritable: false },
        { pubkey: vaultPda, isSigner: false, isWritable: false },
        { pubkey: mint, isSigner: false, isWritable: false },
        { pubkey: policyPda, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: encodeSetSplPolicyIxData({ maxTxAmount, dailyCapAmount, paused: params.paused }),
    });

    const connection = this.getConnection(cluster);
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
    const tx = new Transaction().add(ix);
    tx.recentBlockhash = blockhash;
    tx.feePayer = payer;

    return {
      ok: true,
      cluster,
      programId: programId.toBase58(),
      sponsored: useSponsor,
      feePayer: payer.toBase58(),
      vaultPda: vaultPda.toBase58(),
      policyPda: policyPda.toBase58(),
      mint: mint.toBase58(),
      decimals,
      blockhash,
      lastValidBlockHeight,
      transactionBase64: tx.serialize({ requireAllSignatures: false }).toString('base64'),
    };
  }

  async buildOwnerWithdrawSplTransaction(params: {
    ownerAddress: string;
    mintAddress: string;
    recipientAddress: string;
    amountUi: number;
    decimals?: number;
    sponsored?: boolean;
    cluster?: string;
  }) {
    const cluster = this.getCluster(params.cluster);
    const programId = this.requireProgramIdForCluster(cluster);

    const owner = new PublicKey(params.ownerAddress);
    const mint = new PublicKey(params.mintAddress);
    const recipient = new PublicKey(params.recipientAddress);
    const { tokenProgramId, decimals } = await this.resolveOnChainMintMeta(
      mint,
      params.decimals,
      cluster
    );
    const relayer = this.getRelayerKeypair(cluster);
    const useSponsor = Boolean(params.sponsored && relayer);
    const feePayer = useSponsor && relayer ? relayer.publicKey : owner;
    const { vaultPda, treasuryPda } = deriveSolanaVaultPdas(programId, owner);
    const sourceAta = deriveAssociatedTokenAddress(treasuryPda, mint, tokenProgramId);
    const destAta = deriveAssociatedTokenAddress(recipient, mint, tokenProgramId);

    const scale = 10 ** Math.max(0, Math.min(12, decimals));
    const amount = BigInt(Math.max(1, Math.round(params.amountUi * scale)));

    const createAtaIx = buildCreateAssociatedTokenAccountIdempotentIx({
      payer: feePayer,
      associatedToken: destAta,
      owner: recipient,
      mint,
      tokenProgramId,
    });

    const withdrawIx = new TransactionInstruction({
      programId,
      keys: [
        { pubkey: owner, isSigner: true, isWritable: false },
        { pubkey: vaultPda, isSigner: false, isWritable: false },
        { pubkey: treasuryPda, isSigner: false, isWritable: false },
        { pubkey: mint, isSigner: false, isWritable: false },
        { pubkey: sourceAta, isSigner: false, isWritable: true },
        { pubkey: destAta, isSigner: false, isWritable: true },
        { pubkey: tokenProgramId, isSigner: false, isWritable: false },
      ],
      data: encodeOwnerWithdrawSplIxData({ amount, decimals }),
    });

    const connection = this.getConnection(cluster);
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
    const tx = new Transaction().add(createAtaIx, withdrawIx);
    tx.recentBlockhash = blockhash;
    tx.feePayer = feePayer;

    return {
      ok: true,
      cluster,
      programId: programId.toBase58(),
      sponsored: useSponsor,
      feePayer: feePayer.toBase58(),
      vaultPda: vaultPda.toBase58(),
      treasuryPda: treasuryPda.toBase58(),
      sourceAta: sourceAta.toBase58(),
      destinationAta: destAta.toBase58(),
      mint: mint.toBase58(),
      decimals,
      tokenProgramId: tokenProgramId.toBase58(),
      blockhash,
      lastValidBlockHeight,
      transactionBase64: tx.serialize({ requireAllSignatures: false }).toString('base64'),
    };
  }

  /**
   * Gas-sponsored relay for owner-signed Solana Vault lifecycle transactions (`InitVault`,
   * `UpdatePolicy`, `OwnerWithdraw`, `SetSplPolicy`, `OwnerWithdrawSpl`) signed locally on the
   * user's device with zero wallet extension and zero on-chain gas fee to the user.
   */
  async relaySponsoredOwnerTransaction(signedTxBase64: string, clusterOverride?: string) {
    const cluster = this.getCluster(clusterOverride);
    const programId = this.requireProgramIdForCluster(cluster);
    const relayer = this.getRelayerKeypair(cluster);
    if (!relayer) {
      throw new Error(`Solana Gas Station relayer keypair not configured for ${cluster}`);
    }

    const tx = Transaction.from(Buffer.from(signedTxBase64, 'base64'));
    if (!tx.feePayer || !tx.feePayer.equals(relayer.publicKey)) {
      throw new Error('Transaction feePayer must match iWallet Gas Sponsor relayer.');
    }
    if (tx.instructions.length === 0 || tx.instructions.length > 2) {
      throw new Error('Invalid sponsored transaction instruction count.');
    }

    const connection = this.getConnection(cluster);
    let initOwner: PublicKey | null = null;
    let expectedInitTreasury: PublicKey | null = null;
    const hasOwnerWithdrawSpl = tx.instructions.some(
      (ix) => ix.programId.equals(programId) && ix.data.length > 0 && ix.data[0] === 7
    );

    for (const ix of tx.instructions) {
      if (ix.programId.equals(programId)) {
        const tag = ix.data.length > 0 ? ix.data[0] : -1;
        if (tag === 0 && ix.keys.length >= 4) {
          initOwner = ix.keys[1]!.pubkey;
          const { vaultPda, treasuryPda } = deriveSolanaVaultPdas(programId, initOwner);
          expectedInitTreasury = treasuryPda;
          const existing = await connection.getAccountInfo(vaultPda, 'confirmed');
          if (existing) {
            throw new Error('Solana ZK Vault already initialized for this owner.');
          }
        }
        continue;
      }

      // Allow idempotent recipient ATA creation paired with OwnerWithdrawSpl (tag 7)
      if (
        hasOwnerWithdrawSpl &&
        ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) &&
        ix.keys.length >= 6 &&
        ix.keys[0]!.pubkey.equals(relayer.publicKey) &&
        ix.data.length === 1 &&
        ix.data[0] === 1
      ) {
        continue;
      }

      // Allow at most a capped 0.05 SOL Devnet starter deposit paired with a fresh InitVault
      if (
        cluster === 'devnet' &&
        ix.programId.equals(SystemProgram.programId) &&
        initOwner &&
        expectedInitTreasury &&
        ix.keys.length >= 2 &&
        ix.keys[0]!.pubkey.equals(relayer.publicKey) &&
        ix.keys[1]!.pubkey.equals(expectedInitTreasury) &&
        ix.data.length === 12 &&
        ix.data.readUInt32LE(0) === 2
      ) {
        const lamports = ix.data.readBigUInt64LE(4);
        if (lamports > 50_000_000n) {
          throw new Error('Devnet starter drip exceeds 0.05 SOL safety cap.');
        }
        continue;
      }

      throw new Error(`Unauthorized instruction program in sponsored relay: ${ix.programId.toBase58()}`);
    }

    tx.partialSign(relayer);
    const sig = await connection.sendRawTransaction(tx.serialize(), {
      skipPreflight: false,
      preflightCommitment: 'confirmed',
    });
    const bh = await connection.getLatestBlockhash('confirmed');
    await connection.confirmTransaction(
      { signature: sig, blockhash: bh.blockhash, lastValidBlockHeight: bh.lastValidBlockHeight },
      'confirmed'
    );

    const clusterParam = getSolanaExplorerClusterQuery(cluster);
    return {
      ok: true,
      cluster,
      programId: programId.toBase58(),
      signature: sig,
      feePayer: relayer.publicKey.toBase58(),
      explorerUrl: `https://explorer.solana.com/tx/${sig}${clusterParam}`,
    };
  }

  /**
   * Gas-sponsored non-custodial Groth16 withdrawal relay:
   * The user's device generated the BN254 Groth16 proof (`proofA`, `proofB`, `proofC`)
   * bound to `(vaultPda, nonce, amountLamports, recipient)`. The backend relayer signs ONLY
   * as feePayer; the Solana program verifies the proof and enforces on-chain spend caps.
   */
  async relayWithdrawWithProof(params: {
    ownerAddress: string;
    recipientAddress: string;
    amountLamports: bigint;
    nonceHex: string;
    proofAHex: string;
    proofBHex: string;
    proofCHex: string;
    cluster?: string;
  }) {
    const cluster = this.getCluster(params.cluster);
    const programId = this.requireProgramIdForCluster(cluster);
    const relayer = this.getRelayerKeypair(cluster);
    if (!relayer) {
      const suffix = getSolanaClusterEnvSuffix(cluster);
      throw new Error(
        `Solana Gas Station relayer keypair not configured for ${cluster} (set SOLANA_RELAYER_PRIVATE_KEY_${suffix} or SOLANA_RELAYER_PRIVATE_KEY)`
      );
    }

    const owner = new PublicKey(params.ownerAddress);
    const recipient = new PublicKey(params.recipientAddress);
    const { vaultPda, treasuryPda } = deriveSolanaVaultPdas(programId, owner);

    const nonce = Uint8Array.from(Buffer.from(params.nonceHex.replace(/^0x/i, ''), 'hex'));
    const proofA = Uint8Array.from(Buffer.from(params.proofAHex.replace(/^0x/i, ''), 'hex'));
    const proofB = Uint8Array.from(Buffer.from(params.proofBHex.replace(/^0x/i, ''), 'hex'));
    const proofC = Uint8Array.from(Buffer.from(params.proofCHex.replace(/^0x/i, ''), 'hex'));
    const { noncePda } = deriveSolanaNoncePda(programId, vaultPda, nonce);

    const ix = new TransactionInstruction({
      programId,
      keys: [
        { pubkey: relayer.publicKey, isSigner: true, isWritable: true },
        { pubkey: vaultPda, isSigner: false, isWritable: true },
        { pubkey: treasuryPda, isSigner: false, isWritable: true },
        { pubkey: recipient, isSigner: false, isWritable: true },
        { pubkey: noncePda, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: encodeWithdrawWithProofIxData({
        amountLamports: params.amountLamports,
        nonce,
        proofA,
        proofB,
        proofC,
      }),
    });

    const connection = this.getConnection(cluster);
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
    const tx = new Transaction().add(ix);
    tx.recentBlockhash = blockhash;
    tx.feePayer = relayer.publicKey;
    tx.sign(relayer);

    const signature = await connection.sendRawTransaction(tx.serialize(), {
      skipPreflight: false,
      preflightCommitment: 'confirmed',
    });
    await connection.confirmTransaction(
      { signature, blockhash, lastValidBlockHeight },
      'confirmed'
    );

    const clusterParam = getSolanaExplorerClusterQuery(cluster);
    const intentHashHex =
      '0x' +
      Buffer.from(computeSolanaIntentHash(vaultPda, nonce, params.amountLamports, recipient)).toString(
        'hex'
      );

    const solWithdrawAmount = Number(params.amountLamports) / LAMPORTS_PER_SOL;
    const solWithdrawNotionalUsd = await resolveAssetNotionalUsd({
      symbol: 'SOL',
      amount: solWithdrawAmount,
    });
    const solWithdrawFee = recordPlatformFeeEvent(
      buildPlatformFeeReceipt({
        chain: 'solana',
        environment: cluster,
        service: 'solana_vault',
        asset: 'SOL',
        decimals: 9,
        grossAmount: solWithdrawAmount,
        notionalUsd: solWithdrawNotionalUsd,
        treasuryAddress: getSolanaFeeTreasuryPublicKey(cluster, relayer.publicKey)?.toBase58() ?? null,
        collectedOnChain: false,
        txDigest: signature,
        reference: recipient.toBase58(),
      })
    );

    return {
      ok: true,
      signature,
      explorerUrl: `https://explorer.solana.com/tx/${signature}${clusterParam}`,
      programId: programId.toBase58(),
      vaultPda: vaultPda.toBase58(),
      treasuryPda: treasuryPda.toBase58(),
      noncePda: noncePda.toBase58(),
      recipient: recipient.toBase58(),
      amountLamports: params.amountLamports.toString(),
      amountSol: Number(params.amountLamports) / LAMPORTS_PER_SOL,
      intentHashHex,
      relayerFeePayer: relayer.publicKey.toBase58(),
      cluster,
      platformFee: solWithdrawFee,
    };
  }

  /**
   * Gas-sponsored non-custodial Groth16 SPL / Token-2022 withdrawal relay:
   * The user's device generated the BN254 Groth16 proof bound to
   * `(vaultPda, mint, nonce, amountBaseUnits, recipientAta)`.
   * Automatically creates the recipient's ATA idempotently (paid by relayer, 0 gas to user),
   * verifies the proof on-chain via Solana `alt_bn128`, enforces per-mint `SplPolicyState`
   * caps, and transfers SPL tokens from `treasuryPda` via `TransferChecked`.
   */
  async relayWithdrawSplWithProof(params: {
    ownerAddress: string;
    mintAddress: string;
    recipientAddress: string;
    amountBaseUnits: bigint;
    decimals?: number;
    nonceHex: string;
    proofAHex: string;
    proofBHex: string;
    proofCHex: string;
    cluster?: string;
  }) {
    const cluster = this.getCluster(params.cluster);
    const programId = this.requireProgramIdForCluster(cluster);
    const relayer = this.getRelayerKeypair(cluster);
    if (!relayer) {
      const suffix = getSolanaClusterEnvSuffix(cluster);
      throw new Error(
        `Solana Gas Station relayer keypair not configured for ${cluster} (set SOLANA_RELAYER_PRIVATE_KEY_${suffix} or SOLANA_RELAYER_PRIVATE_KEY)`
      );
    }

    const owner = new PublicKey(params.ownerAddress);
    const mint = new PublicKey(params.mintAddress);
    const recipient = new PublicKey(params.recipientAddress);
    const { tokenProgramId, decimals } = await this.resolveOnChainMintMeta(
      mint,
      params.decimals,
      cluster
    );

    const { vaultPda, treasuryPda } = deriveSolanaVaultPdas(programId, owner);
    const { policyPda } = deriveSolanaSplPolicyPda(programId, vaultPda, mint);
    const sourceAta = deriveAssociatedTokenAddress(treasuryPda, mint, tokenProgramId);
    const destAta = deriveAssociatedTokenAddress(recipient, mint, tokenProgramId);

    const nonce = Uint8Array.from(Buffer.from(params.nonceHex.replace(/^0x/i, ''), 'hex'));
    const proofA = Uint8Array.from(Buffer.from(params.proofAHex.replace(/^0x/i, ''), 'hex'));
    const proofB = Uint8Array.from(Buffer.from(params.proofBHex.replace(/^0x/i, ''), 'hex'));
    const proofC = Uint8Array.from(Buffer.from(params.proofCHex.replace(/^0x/i, ''), 'hex'));
    const { noncePda } = deriveSolanaNoncePda(programId, vaultPda, nonce);

    const createAtaIx = buildCreateAssociatedTokenAccountIdempotentIx({
      payer: relayer.publicKey,
      associatedToken: destAta,
      owner: recipient,
      mint,
      tokenProgramId,
    });

    const withdrawSplIx = new TransactionInstruction({
      programId,
      keys: [
        { pubkey: relayer.publicKey, isSigner: true, isWritable: true },
        { pubkey: vaultPda, isSigner: false, isWritable: true },
        { pubkey: treasuryPda, isSigner: false, isWritable: false },
        { pubkey: policyPda, isSigner: false, isWritable: true },
        { pubkey: mint, isSigner: false, isWritable: false },
        { pubkey: sourceAta, isSigner: false, isWritable: true },
        { pubkey: destAta, isSigner: false, isWritable: true },
        { pubkey: noncePda, isSigner: false, isWritable: true },
        { pubkey: tokenProgramId, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: encodeWithdrawSplWithProofIxData({
        amount: params.amountBaseUnits,
        decimals,
        nonce,
        proofA,
        proofB,
        proofC,
      }),
    });

    const connection = this.getConnection(cluster);
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
    const tx = new Transaction().add(createAtaIx, withdrawSplIx);
    tx.recentBlockhash = blockhash;
    tx.feePayer = relayer.publicKey;
    tx.sign(relayer);

    const signature = await connection.sendRawTransaction(tx.serialize(), {
      skipPreflight: false,
      preflightCommitment: 'confirmed',
    });
    await connection.confirmTransaction(
      { signature, blockhash, lastValidBlockHeight },
      'confirmed'
    );

    const clusterParam = getSolanaExplorerClusterQuery(cluster);
    const intentHashHex =
      '0x' +
      Buffer.from(
        computeSolanaSplIntentHash(vaultPda, mint, nonce, params.amountBaseUnits, destAta)
      ).toString('hex');
    const scale = 10 ** Math.max(0, Math.min(12, decimals));

    const splGrossAmount = Number(params.amountBaseUnits) / scale;
    const clusterUsdcMint = getSolanaUsdcMint(cluster);
    const splNotionalUsd =
      clusterUsdcMint && mint.toBase58() === clusterUsdcMint ? splGrossAmount : null;
    const splWithdrawFee = recordPlatformFeeEvent(
      buildPlatformFeeReceipt({
        chain: 'solana',
        environment: cluster,
        service: 'solana_vault',
        asset: mint.toBase58(),
        decimals,
        grossAmount: splGrossAmount,
        notionalUsd: splNotionalUsd,
        treasuryAddress: getSolanaFeeTreasuryPublicKey(cluster, relayer.publicKey)?.toBase58() ?? null,
        collectedOnChain: false,
        txDigest: signature,
        reference: recipient.toBase58(),
      })
    );

    return {
      ok: true,
      signature,
      explorerUrl: `https://explorer.solana.com/tx/${signature}${clusterParam}`,
      programId: programId.toBase58(),
      vaultPda: vaultPda.toBase58(),
      treasuryPda: treasuryPda.toBase58(),
      splPolicyPda: policyPda.toBase58(),
      noncePda: noncePda.toBase58(),
      mint: mint.toBase58(),
      tokenProgramId: tokenProgramId.toBase58(),
      recipient: recipient.toBase58(),
      destinationAta: destAta.toBase58(),
      amountBaseUnits: params.amountBaseUnits.toString(),
      amountUi: Number(params.amountBaseUnits) / scale,
      decimals,
      intentHashHex,
      relayerFeePayer: relayer.publicKey.toBase58(),
      cluster,
      platformFee: splWithdrawFee,
    };
  }

  // ===========================================================================
  // $0-Deployment Solana Mainnet Rail (Zero Custom Programs Deployed)
  // Uses native Solana accounts + SPL Token + pre-deployed Squads v4 Mainnet.
  // ===========================================================================

  private resolveZeroDeploySplMint(
    asset: 'USDC' | 'USDT',
    cluster: SolanaClusterId
  ): { mint: PublicKey; decimals: number; symbol: 'USDC' | 'USDT' } {
    if (asset === 'USDT') {
      return {
        mint: new PublicKey(SOLANA_MAINNET_USDT_MINT),
        decimals: 6,
        symbol: 'USDT',
      };
    }
    const usdcMintStr =
      getSolanaUsdcMint(cluster) ||
      (cluster === 'mainnet-beta' ? SOLANA_MAINNET_USDC_MINT : SOLANA_DEVNET_USDC_MINT);
    return {
      mint: new PublicKey(usdcMintStr),
      decimals: 6,
      symbol: 'USDC',
    };
  }

  /**
   * Returns $0-deployment Solana Mainnet status & optional live SOL / USDC / USDT
   * portfolio snapshot without requiring any custom Anchor/Pinocchio program deployment.
   */
  async getZeroDeployStatus(params?: { ownerAddress?: string | null; cluster?: string }) {
    const cluster = normalizeSolanaCluster(params?.cluster, 'mainnet-beta');
    const usdcMint =
      getSolanaUsdcMint(cluster) ||
      (cluster === 'mainnet-beta' ? SOLANA_MAINNET_USDC_MINT : SOLANA_DEVNET_USDC_MINT);
    const usdtMint = SOLANA_MAINNET_USDT_MINT;
    const customProgramId = this.getProgramId(cluster)?.toBase58() ?? null;
    const clusterParam = getSolanaExplorerClusterQuery(cluster);

    const baseStatus = {
      ok: true as const,
      rail: 'solana' as const,
      deploymentMode: 'zero_deploy_mainnet' as const,
      deploymentCostUsd: 0 as const,
      cluster,
      rpcUrl: this.getRpcUrl(cluster),
      customProgramRequired: false,
      customProgramId,
      preDeployedInfrastructure: {
        squadsV4ProgramId: SQUADS_V4_MAINNET_PROGRAM_ID,
        splTokenProgramId: SPL_TOKEN_PROGRAM_ID.toBase58(),
        splToken2022ProgramId: SPL_TOKEN_2022_PROGRAM_ID.toBase58(),
        associatedTokenProgramId: ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(),
      },
      supportedTokens: [
        { symbol: 'SOL', name: 'Solana', decimals: 9, isNative: true, mint: null },
        { symbol: 'USDC', name: 'USD Coin', decimals: 6, isNative: false, mint: usdcMint },
        { symbol: 'USDT', name: 'Tether USD', decimals: 6, isNative: false, mint: usdtMint },
      ],
      explorerBaseUrl: `https://explorer.solana.com${clusterParam ? '' : ''}`,
      clusterQuery: clusterParam,
    };

    const rawOwner = String(params?.ownerAddress || '').trim();
    if (!rawOwner) {
      return { ...baseStatus, portfolio: null };
    }

    let ownerPk: PublicKey;
    try {
      ownerPk = new PublicKey(rawOwner);
    } catch {
      throw new Error('ownerAddress must be a valid base58 Solana public key');
    }

    try {
      const [solRaw, usdcRaw, usdtRaw] = await Promise.all([
        this.fetchZeroDeployBalanceRaw({ ownerAddress: ownerPk.toBase58(), asset: 'SOL', cluster }),
        this.fetchZeroDeployBalanceRaw({ ownerAddress: ownerPk.toBase58(), asset: 'USDC', cluster }),
        this.fetchZeroDeployBalanceRaw({ ownerAddress: ownerPk.toBase58(), asset: 'USDT', cluster }),
      ]);

      return {
        ...baseStatus,
        portfolio: {
          ownerAddress: ownerPk.toBase58(),
          rpcHealthy: solRaw !== null,
          balances: [
            {
              symbol: 'SOL',
              decimals: 9,
              isNative: true,
              mint: null,
              rawBalance: (solRaw ?? 0n).toString(),
              balance: Number((Number(solRaw ?? 0n) / LAMPORTS_PER_SOL).toFixed(6)),
            },
            {
              symbol: 'USDC',
              decimals: 6,
              isNative: false,
              mint: usdcMint,
              rawBalance: (usdcRaw ?? 0n).toString(),
              balance: Number((Number(usdcRaw ?? 0n) / 1e6).toFixed(6)),
            },
            {
              symbol: 'USDT',
              decimals: 6,
              isNative: false,
              mint: usdtMint,
              rawBalance: (usdtRaw ?? 0n).toString(),
              balance: Number((Number(usdtRaw ?? 0n) / 1e6).toFixed(6)),
            },
          ],
        },
      };
    } catch (err) {
      return {
        ...baseStatus,
        portfolio: {
          ownerAddress: ownerPk.toBase58(),
          rpcHealthy: false,
          balances: [],
          error: err instanceof Error ? err.message : String(err),
        },
      };
    }
  }

  /**
   * Fetches raw base-unit balance (lamports for SOL, 6-dec base units for USDC/USDT)
   * directly for a $0-deploy Solana Mainnet account.
   */
  async fetchZeroDeployBalanceRaw(params: {
    ownerAddress: string;
    asset: 'SOL' | 'USDC' | 'USDT';
    cluster?: string;
  }): Promise<bigint | null> {
    const cluster = normalizeSolanaCluster(params.cluster, 'mainnet-beta');
    let ownerPk: PublicKey;
    try {
      ownerPk = new PublicKey(String(params.ownerAddress || '').trim());
    } catch {
      return null;
    }

    try {
      if (params.asset === 'SOL') {
        const { value: lamports } = await this.runWithRpcFailover(
          'zeroDeployGetBalance',
          (conn) => conn.getBalance(ownerPk, 'confirmed'),
          { cluster, maxRetriesPerEndpoint: 1 }
        );
        return BigInt(lamports);
      }

      const { mint } = this.resolveZeroDeploySplMint(params.asset, cluster);
      const ata = deriveAssociatedTokenAddress(ownerPk, mint, SPL_TOKEN_PROGRAM_ID);
      const { value: tokenBal } = await this.runWithRpcFailover(
        'zeroDeployGetTokenAccountBalance',
        async (conn) => {
          try {
            const res = await conn.getTokenAccountBalance(ata, 'confirmed');
            return BigInt(res.value.amount || '0');
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (/could not find account|Invalid param/i.test(msg)) {
              return 0n;
            }
            throw err;
          }
        },
        { cluster, maxRetriesPerEndpoint: 1 }
      );
      return tokenBal;
    } catch {
      return null;
    }
  }

  /**
   * Detects incoming direct SOL, USDC, or USDT settlement on Solana Mainnet for
   * `/pay/@username` auto-closing invoices.
   */
  async detectIncomingZeroDeployDeposit(params: {
    recipientAddress: string;
    asset: 'SOL' | 'USDC' | 'USDT';
    expectedAmount: number;
    baselineBalanceRaw: string | null;
    createdAfterMs?: number;
    cluster?: string;
  }): Promise<{ txHash: string | null; paidAmount: number } | null> {
    const cluster = normalizeSolanaCluster(params.cluster, 'mainnet-beta');
    let recipientPk: PublicKey;
    try {
      recipientPk = new PublicKey(String(params.recipientAddress || '').trim());
    } catch {
      return null;
    }

    const decimals = params.asset === 'SOL' ? 9 : 6;
    const scale = 10 ** decimals;
    const expectedRaw = BigInt(Math.round(params.expectedAmount * scale));
    const minAcceptableRaw = (expectedRaw * 995n) / 1000n;
    const createdAfterSec = params.createdAfterMs ? Math.floor((params.createdAfterMs - 5_000) / 1000) : 0;

    // 1. Check recent signatures on the recipient account (or its ATA for SPL tokens) for exact signature
    try {
      const targetMint =
        params.asset === 'SOL' ? null : this.resolveZeroDeploySplMint(params.asset, cluster).mint;
      const watchPk = targetMint
        ? deriveAssociatedTokenAddress(recipientPk, targetMint, SPL_TOKEN_PROGRAM_ID)
        : recipientPk;

      const { value: sigs, connection } = await this.runWithRpcFailover(
        'zeroDeployGetSignatures',
        (conn) => conn.getSignaturesForAddress(watchPk, { limit: 10 }, 'confirmed'),
        { cluster, maxRetriesPerEndpoint: 1 }
      );

      for (const sigInfo of sigs) {
        if (sigInfo.err) continue;
        if (createdAfterSec > 0 && sigInfo.blockTime && sigInfo.blockTime < createdAfterSec) continue;
        const parsed = await connection
          .getParsedTransaction(sigInfo.signature, {
            commitment: 'confirmed',
            maxSupportedTransactionVersion: 0,
          })
          .catch(() => null);
        if (!parsed?.meta || parsed.meta.err) continue;

        if (params.asset === 'SOL') {
          const keys = parsed.transaction.message.accountKeys;
          const idx = keys.findIndex((k) => k.pubkey.toBase58() === recipientPk.toBase58());
          if (idx >= 0) {
            const pre = BigInt(parsed.meta.preBalances?.[idx] ?? 0);
            const post = BigInt(parsed.meta.postBalances?.[idx] ?? 0);
            const delta = post - pre;
            if (delta >= minAcceptableRaw && delta > 0n) {
              return {
                txHash: sigInfo.signature,
                paidAmount: Number((Number(delta) / scale).toFixed(6)),
              };
            }
          }
        } else if (targetMint) {
          const mintStr = targetMint.toBase58();
          const ownerStr = recipientPk.toBase58();
          const preEntry = (parsed.meta.preTokenBalances || []).find(
            (b) => b.mint === mintStr && b.owner === ownerStr
          );
          const postEntry = (parsed.meta.postTokenBalances || []).find(
            (b) => b.mint === mintStr && b.owner === ownerStr
          );
          const preRaw = BigInt(preEntry?.uiTokenAmount?.amount || '0');
          const postRaw = BigInt(postEntry?.uiTokenAmount?.amount || '0');
          const delta = postRaw - preRaw;
          if (delta >= minAcceptableRaw && delta > 0n) {
            return {
              txHash: sigInfo.signature,
              paidAmount: Number((Number(delta) / scale).toFixed(6)),
            };
          }
        }
      }
    } catch {
      // Fall through to balance-delta fallback
    }

    // 2. Balance-delta fallback against invoice creation baseline
    if (params.baselineBalanceRaw !== null) {
      const currentRaw = await this.fetchZeroDeployBalanceRaw({
        ownerAddress: recipientPk.toBase58(),
        asset: params.asset,
        cluster,
      });
      if (currentRaw !== null) {
        const delta = currentRaw - BigInt(params.baselineBalanceRaw);
        if (delta >= minAcceptableRaw && delta > 0n) {
          return {
            txHash: null,
            paidAmount: Number((Number(delta) / scale).toFixed(6)),
          };
        }
      }
    }

    return null;
  }

  /**
   * Builds an unsigned $0-deployment Solana Mainnet native SOL or SPL (USDC/USDT)
   * transfer transaction with atomic progressive volume-tiered platform fee routing
   * and `@username` recipient resolution. Signed strictly non-custodially on client.
   */
  async prepareZeroDeployTransfer(params: {
    fromAddress: string;
    recipient: string;
    amount: number;
    asset?: 'SOL' | 'USDC' | 'USDT';
    cluster?: string;
    user?: AuthUser | null;
    blockhashOverride?: { blockhash: string; lastValidBlockHeight: number };
  }) {
    const cluster = normalizeSolanaCluster(params.cluster, 'mainnet-beta');
    let fromPubkey: PublicKey;
    try {
      fromPubkey = new PublicKey(String(params.fromAddress || '').trim());
    } catch {
      throw new Error('fromAddress must be a valid base58 Solana public key');
    }

    const amount = Number(params.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error('Transfer amount must be a positive number');
    }

    const asset = String(params.asset || 'SOL').trim().toUpperCase() as 'SOL' | 'USDC' | 'USDT';
    if (asset !== 'SOL' && asset !== 'USDC' && asset !== 'USDT') {
      throw new Error(`Unsupported Solana asset "${asset}". Supported: SOL, USDC, USDT.`);
    }

    const resolved = await resolveCrossChainRecipient({
      rawRecipient: params.recipient,
      chain: 'solana',
      network: cluster,
      user: params.user ?? null,
    });
    if (resolved.status !== 'resolved' && resolved.status !== 'raw_address') {
      throw new Error(resolved.message);
    }

    const recipientPubkey = new PublicKey(resolved.targetAddress);
    const recipientHandle = resolved.status === 'resolved' ? resolved.handle : null;

    const latestBlockhash = params.blockhashOverride
      ? params.blockhashOverride
      : (
          await this.runWithRpcFailover(
            'zeroDeployGetLatestBlockhash',
            (conn) => conn.getLatestBlockhash('confirmed'),
            { cluster }
          )
        ).value;

    const tx = new Transaction();
    tx.recentBlockhash = latestBlockhash.blockhash;
    tx.feePayer = fromPubkey;

    let decimals: number;
    let mintAddress: string | null = null;
    let grossRaw: bigint;
    let netRaw: bigint;
    let platformFee: PlatformFeeReceipt;

    if (asset === 'SOL') {
      decimals = 9;
      grossRaw = BigInt(Math.round(amount * LAMPORTS_PER_SOL));
      const notionalUsd = await resolveAssetNotionalUsd({ symbol: 'SOL', amount });
      const feeRes = buildSolanaPlatformFeeTransferIx({
        fromPubkey,
        grossLamports: grossRaw,
        notionalUsd,
        skipIfRecipientMatches: recipientPubkey,
        cluster,
        service: 'transfer',
        reference: recipientPubkey.toBase58(),
      });
      netRaw = feeRes.netLamports;
      platformFee = feeRes.receipt;

      tx.add(
        SystemProgram.transfer({
          fromPubkey,
          toPubkey: recipientPubkey,
          lamports: Number(netRaw),
        })
      );
      if (feeRes.instruction) {
        tx.add(feeRes.instruction);
      }
    } else {
      const spl = this.resolveZeroDeploySplMint(asset, cluster);
      decimals = spl.decimals;
      mintAddress = spl.mint.toBase58();
      grossRaw = BigInt(Math.round(amount * 10 ** decimals));
      const notionalUsd = amount; // USDC/USDT USD-pegged stablecoins

      const feeCalc = computePlatformFeeBigInt(grossRaw, {
        notionalUsd,
        service: 'transfer',
      });
      const treasuryPubkey = getSolanaFeeTreasuryPublicKey(cluster);
      const isSelfTransfer = Boolean(
        treasuryPubkey &&
          (treasuryPubkey.equals(recipientPubkey) || treasuryPubkey.equals(fromPubkey))
      );
      const collectFeeOnChain = Boolean(
        feeCalc.enabled && feeCalc.feeRaw > 0n && treasuryPubkey && !isSelfTransfer
      );
      const effectiveFeeRaw = collectFeeOnChain ? feeCalc.feeRaw : 0n;
      netRaw = grossRaw - effectiveFeeRaw;

      const sourceAta = deriveAssociatedTokenAddress(fromPubkey, spl.mint, SPL_TOKEN_PROGRAM_ID);
      const destAta = deriveAssociatedTokenAddress(recipientPubkey, spl.mint, SPL_TOKEN_PROGRAM_ID);

      tx.add(
        buildCreateAssociatedTokenAccountIdempotentIx({
          payer: fromPubkey,
          associatedToken: destAta,
          owner: recipientPubkey,
          mint: spl.mint,
          tokenProgramId: SPL_TOKEN_PROGRAM_ID,
        }),
        buildSplTransferCheckedIx({
          source: sourceAta,
          mint: spl.mint,
          destination: destAta,
          owner: fromPubkey,
          amount: netRaw,
          decimals,
          tokenProgramId: SPL_TOKEN_PROGRAM_ID,
        })
      );

      if (collectFeeOnChain && treasuryPubkey) {
        const treasuryAta = deriveAssociatedTokenAddress(
          treasuryPubkey,
          spl.mint,
          SPL_TOKEN_PROGRAM_ID
        );
        tx.add(
          buildCreateAssociatedTokenAccountIdempotentIx({
            payer: fromPubkey,
            associatedToken: treasuryAta,
            owner: treasuryPubkey,
            mint: spl.mint,
            tokenProgramId: SPL_TOKEN_PROGRAM_ID,
          }),
          buildSplTransferCheckedIx({
            source: sourceAta,
            mint: spl.mint,
            destination: treasuryAta,
            owner: fromPubkey,
            amount: effectiveFeeRaw,
            decimals,
            tokenProgramId: SPL_TOKEN_PROGRAM_ID,
          })
        );
      }

      platformFee = buildPlatformFeeReceipt({
        chain: 'solana',
        environment: cluster,
        service: 'transfer',
        asset,
        decimals,
        grossAmount: amount,
        notionalUsd,
        treasuryAddress: treasuryPubkey?.toBase58() ?? null,
        collectedOnChain: collectFeeOnChain,
        reference: recipientPubkey.toBase58(),
      });
    }

    const unsignedTxBase64 = tx
      .serialize({ requireAllSignatures: false, verifySignatures: false })
      .toString('base64');
    const clusterParam = getSolanaExplorerClusterQuery(cluster);
    const scale = 10 ** decimals;

    return {
      ok: true as const,
      deploymentMode: 'zero_deploy_mainnet' as const,
      deploymentCostUsd: 0 as const,
      cluster,
      fromAddress: fromPubkey.toBase58(),
      recipientAddress: recipientPubkey.toBase58(),
      recipientDisplay: resolved.displayLabel,
      recipientHandle,
      asset,
      decimals,
      mint: mintAddress,
      grossAmount: Number((Number(grossRaw) / scale).toFixed(6)),
      netAmount: Number((Number(netRaw) / scale).toFixed(6)),
      grossRaw: grossRaw.toString(),
      netRaw: netRaw.toString(),
      platformFee,
      blockhash: latestBlockhash.blockhash,
      lastValidBlockHeight: latestBlockhash.lastValidBlockHeight,
      unsignedTxBase64,
      explorerBaseUrl: `https://explorer.solana.com`,
      clusterQuery: clusterParam,
    };
  }

  /**
   * Broadcasts a client-signed $0-deployment Solana Mainnet transaction.
   */
  async broadcastZeroDeployTransaction(params: {
    signedTxBase64: string;
    cluster?: string;
    platformFee?: PlatformFeeReceipt | null;
  }) {
    const cluster = normalizeSolanaCluster(params.cluster, 'mainnet-beta');
    const rawB64 = String(params.signedTxBase64 || '').trim();
    if (!rawB64) {
      throw new Error('signedTxBase64 is required');
    }
    const rawBytes = Buffer.from(rawB64, 'base64');
    if (rawBytes.length < 64) {
      throw new Error('signedTxBase64 is not a valid serialized Solana transaction');
    }

    const { value: signature, connection } = await this.runWithRpcFailover(
      'zeroDeploySendRawTransaction',
      (conn) =>
        conn.sendRawTransaction(rawBytes, {
          skipPreflight: false,
          preflightCommitment: 'confirmed',
        }),
      { cluster }
    );

    try {
      await connection.confirmTransaction(signature, 'confirmed');
    } catch {
      // Non-fatal: tx already accepted by RPC with valid signature
    }

    if (params.platformFee) {
      recordPlatformFeeEvent({ ...params.platformFee, txDigest: signature });
    }

    const clusterParam = getSolanaExplorerClusterQuery(cluster);
    return {
      ok: true as const,
      deploymentMode: 'zero_deploy_mainnet' as const,
      cluster,
      signature,
      explorerUrl: `https://explorer.solana.com/tx/${signature}${clusterParam}`,
      solscanUrl: `https://solscan.io/tx/${signature}${clusterParam}`,
    };
  }
}
