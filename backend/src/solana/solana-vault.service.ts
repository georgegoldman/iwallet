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

const VAULT_MAGIC = Buffer.from('IWSOLV01', 'ascii');
const VAULT_SEED = Buffer.from('iwallet_vault', 'ascii');
const TREASURY_SEED = Buffer.from('iwallet_treasury', 'ascii');
const NONCE_SEED = Buffer.from('iwallet_nonce', 'ascii');
const INTENT_DOMAIN_TAG = Buffer.from('IWALLET_SOLANA_V1', 'ascii');
export const SOLANA_CHAIN_DOMAIN = 2n; // 1 = Sui, 2 = Solana, 3 = Stellar
export const VAULT_STATE_LEN = 148;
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

export interface SolanaVaultTokenBalance {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  amount: number;
  formattedBalance: string;
  valueUsd: number | null;
  isNative?: boolean;
}

const SPL_TOKEN_PROGRAM_ID = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const SOLANA_MAINNET_USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const SOLANA_DEVNET_USDC_MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';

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

export function decodeVaultStateAccount(
  data: Uint8Array,
  vaultPda: PublicKey,
  treasuryPda: PublicKey,
  treasuryLamports: number,
  solPriceUsd: number | null,
  cluster: 'devnet' | 'mainnet-beta'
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
  const clusterParam = cluster === 'devnet' ? '?cluster=devnet' : '';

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

@Injectable()
export class SolanaVaultService {
  private cachedRelayer: Keypair | null = null;

  constructor(private readonly coingecko: CoinGeckoAnalystService) {}

  getCluster(): 'devnet' | 'mainnet-beta' {
    return (process.env.SOLANA_CLUSTER || 'devnet').trim() === 'mainnet-beta'
      ? 'mainnet-beta'
      : 'devnet';
  }

  getRpcUrl(): string {
    const cluster = this.getCluster();
    if (cluster === 'mainnet-beta') {
      return (process.env.SOLANA_MAINNET_RPC_URL || 'https://api.mainnet-beta.solana.com').trim();
    }
    return (process.env.SOLANA_DEVNET_RPC_URL || 'https://api.devnet.solana.com').trim();
  }

  getConnection(): Connection {
    return new Connection(this.getRpcUrl(), 'confirmed');
  }

  getProgramId(): PublicKey | null {
    const raw = (process.env.SOLANA_VAULT_PROGRAM_ID || '').trim();
    if (!raw) return null;
    try {
      return new PublicKey(raw);
    } catch {
      return null;
    }
  }

  getRelayerKeypair(): Keypair | null {
    if (this.cachedRelayer) return this.cachedRelayer;
    const raw = (process.env.SOLANA_RELAYER_PRIVATE_KEY || '').trim();
    if (raw) {
      try {
        const arr = JSON.parse(raw) as number[];
        this.cachedRelayer = Keypair.fromSecretKey(Uint8Array.from(arr));
        return this.cachedRelayer;
      } catch {
        try {
          const decoded = Buffer.from(raw, 'base64');
          if (decoded.length === 64) {
            this.cachedRelayer = Keypair.fromSecretKey(Uint8Array.from(decoded));
            return this.cachedRelayer;
          }
        } catch {
          // ignore
        }
      }
    }

    // Fallback to local Solana CLI devnet keypair if present (never committed)
    const defaultCliPath = path.join(
      process.env.HOME || '',
      '.config/solana/id.json'
    );
    if (defaultCliPath && fs.existsSync(defaultCliPath)) {
      try {
        const arr = JSON.parse(fs.readFileSync(defaultCliPath, 'utf8')) as number[];
        this.cachedRelayer = Keypair.fromSecretKey(Uint8Array.from(arr));
        return this.cachedRelayer;
      } catch {
        // ignore
      }
    }
    return null;
  }

  async getRailStatus() {
    const cluster = this.getCluster();
    const programId = this.getProgramId();
    const relayer = this.getRelayerKeypair();
    const connection = this.getConnection();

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

    const clusterParam = cluster === 'devnet' ? '?cluster=devnet' : '';
    return {
      ok: true,
      rail: 'solana',
      cluster,
      rpcUrl: this.getRpcUrl(),
      programId: programId?.toBase58() || null,
      programDeployed,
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

  async getVaultByOwner(ownerAddress: string): Promise<{
    exists: boolean;
    vaultPda: string;
    treasuryPda: string;
    vault: DecodedSolanaVaultState | null;
    tokens: SolanaVaultTokenBalance[];
  }> {
    const programId = this.getProgramId();
    if (!programId) {
      throw new Error('SOLANA_VAULT_PROGRAM_ID is not configured in backend/.env');
    }
    const owner = new PublicKey(ownerAddress);
    const { vaultPda, treasuryPda } = deriveSolanaVaultPdas(programId, owner);
    const connection = this.getConnection();
    const cluster = this.getCluster();

    const [vaultAcc, treasuryLamports, solPriceUsd, splAccounts] = await Promise.all([
      connection.getAccountInfo(vaultPda, 'confirmed'),
      connection.getBalance(treasuryPda, 'confirmed'),
      this.coingecko
        .getSimplePrices(['solana'], ['usd'])
        .then((r) => Number(r.data?.solana?.usd ?? NaN))
        .catch(() => NaN),
      connection
        .getParsedTokenAccountsByOwner(treasuryPda, { programId: SPL_TOKEN_PROGRAM_ID })
        .catch(() => ({ value: [] as any[] })),
    ]);

    const solBalance = treasuryLamports / LAMPORTS_PER_SOL;
    const validSolPrice = Number.isFinite(solPriceUsd) ? solPriceUsd : null;
    const usdcMint = cluster === 'mainnet-beta' ? SOLANA_MAINNET_USDC_MINT : SOLANA_DEVNET_USDC_MINT;

    const splByMint = new Map<string, { amount: number; decimals: number }>();
    for (const acc of splAccounts.value) {
      const info = acc?.account?.data?.parsed?.info;
      const mint = String(info?.mint || '').trim();
      const uiAmount = Number(info?.tokenAmount?.uiAmount ?? 0);
      const decimals = Number(info?.tokenAmount?.decimals ?? 6);
      if (mint && Number.isFinite(uiAmount)) {
        const prev = splByMint.get(mint);
        splByMint.set(mint, {
          amount: (prev?.amount ?? 0) + uiAmount,
          decimals,
        });
      }
    }

    const usdcHeld =
      splByMint.get(usdcMint)?.amount ??
      splByMint.get(SOLANA_MAINNET_USDC_MINT)?.amount ??
      splByMint.get(SOLANA_DEVNET_USDC_MINT)?.amount ??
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
        name: known ? `${known.symbol} (SPL)` : 'SPL Token',
        decimals: row.decimals,
        amount: Number(row.amount.toFixed(6)),
        formattedBalance: `${row.amount.toFixed(row.amount >= 1 ? 2 : 4)} ${sym}`,
        valueUsd: null,
      });
    }

    if (!vaultAcc?.data || vaultAcc.data.length < VAULT_STATE_LEN) {
      return {
        exists: false,
        vaultPda: vaultPda.toBase58(),
        treasuryPda: treasuryPda.toBase58(),
        vault: null,
        tokens,
      };
    }

    const decoded = decodeVaultStateAccount(
      vaultAcc.data,
      vaultPda,
      treasuryPda,
      treasuryLamports,
      validSolPrice,
      cluster
    );
    return {
      exists: true,
      vaultPda: vaultPda.toBase58(),
      treasuryPda: treasuryPda.toBase58(),
      vault: decoded,
      tokens,
    };
  }

  async buildInitVaultTransaction(params: {
    ownerAddress: string;
    identityHashHex: string;
    maxTxSol: number;
    dailyCapSol: number;
    initialDepositSol?: number;
    sponsored?: boolean;
  }) {
    const programId = this.getProgramId();
    if (!programId) throw new Error('SOLANA_VAULT_PROGRAM_ID is not configured');

    const owner = new PublicKey(params.ownerAddress);
    const { vaultPda, treasuryPda } = deriveSolanaVaultPdas(programId, owner);
    const relayer = this.getRelayerKeypair();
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
      useSponsor && this.getCluster() === 'devnet'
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

    const connection = this.getConnection();
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
    tx.recentBlockhash = blockhash;
    tx.feePayer = payer;

    return {
      ok: true,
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
  }) {
    const programId = this.getProgramId();
    if (!programId) throw new Error('SOLANA_VAULT_PROGRAM_ID is not configured');

    const owner = new PublicKey(params.ownerAddress);
    const relayer = this.getRelayerKeypair();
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

    const connection = this.getConnection();
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
    const tx = new Transaction().add(ix);
    tx.recentBlockhash = blockhash;
    tx.feePayer = feePayer;

    return {
      ok: true,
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
  }) {
    const programId = this.getProgramId();
    if (!programId) throw new Error('SOLANA_VAULT_PROGRAM_ID is not configured');

    const owner = new PublicKey(params.ownerAddress);
    const relayer = this.getRelayerKeypair();
    const useSponsor = Boolean(params.sponsored && relayer);
    const feePayer = useSponsor && relayer ? relayer.publicKey : owner;
    const recipient = new PublicKey(params.recipientAddress);
    const { vaultPda, treasuryPda } = deriveSolanaVaultPdas(programId, owner);
    const amountLamports = BigInt(Math.max(1, Math.round(params.amountSol * LAMPORTS_PER_SOL)));

    const ix = new TransactionInstruction({
      programId,
      keys: [
        { pubkey: owner, isSigner: true, isWritable: false },
        { pubkey: vaultPda, isSigner: false, isWritable: false },
        { pubkey: treasuryPda, isSigner: false, isWritable: true },
        { pubkey: recipient, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: encodeOwnerWithdrawIxData(amountLamports),
    });

    const connection = this.getConnection();
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
    const tx = new Transaction().add(ix);
    tx.recentBlockhash = blockhash;
    tx.feePayer = feePayer;

    return {
      ok: true,
      sponsored: useSponsor,
      feePayer: feePayer.toBase58(),
      vaultPda: vaultPda.toBase58(),
      treasuryPda: treasuryPda.toBase58(),
      blockhash,
      lastValidBlockHeight,
      transactionBase64: tx.serialize({ requireAllSignatures: false }).toString('base64'),
    };
  }

  /**
   * Gas-sponsored relay for owner-signed Solana Vault lifecycle transactions (`InitVault`,
   * `UpdatePolicy`, `OwnerWithdraw`) signed locally on the user's device with zero wallet extension
   * and zero on-chain gas fee to the user. Strictly validates every instruction before co-signing.
   */
  async relaySponsoredOwnerTransaction(signedTxBase64: string) {
    const programId = this.getProgramId();
    if (!programId) throw new Error('SOLANA_VAULT_PROGRAM_ID is not configured');
    const relayer = this.getRelayerKeypair();
    if (!relayer) {
      throw new Error('Solana Gas Station relayer keypair not configured');
    }

    const tx = Transaction.from(Buffer.from(signedTxBase64, 'base64'));
    if (!tx.feePayer || !tx.feePayer.equals(relayer.publicKey)) {
      throw new Error('Transaction feePayer must match iWallet Gas Sponsor relayer.');
    }
    if (tx.instructions.length === 0 || tx.instructions.length > 2) {
      throw new Error('Invalid sponsored transaction instruction count.');
    }

    const connection = this.getConnection();
    let initOwner: PublicKey | null = null;
    let expectedInitTreasury: PublicKey | null = null;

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

      // Allow at most a capped 0.05 SOL Devnet starter deposit paired with a fresh InitVault
      if (
        this.getCluster() === 'devnet' &&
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

    const cluster = this.getCluster();
    const clusterParam = cluster === 'devnet' ? '?cluster=devnet' : '';
    return {
      ok: true,
      cluster,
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
  }) {
    const programId = this.getProgramId();
    if (!programId) throw new Error('SOLANA_VAULT_PROGRAM_ID is not configured');
    const relayer = this.getRelayerKeypair();
    if (!relayer) {
      throw new Error(
        'Solana Gas Station relayer keypair not configured (set SOLANA_RELAYER_PRIVATE_KEY or ~/.config/solana/id.json)'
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

    const connection = this.getConnection();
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

    const cluster = this.getCluster();
    const clusterParam = cluster === 'devnet' ? '?cluster=devnet' : '';
    const intentHashHex =
      '0x' +
      Buffer.from(computeSolanaIntentHash(vaultPda, nonce, params.amountLamports, recipient)).toString(
        'hex'
      );

    return {
      ok: true,
      signature,
      explorerUrl: `https://explorer.solana.com/tx/${signature}${clusterParam}`,
      vaultPda: vaultPda.toBase58(),
      treasuryPda: treasuryPda.toBase58(),
      noncePda: noncePda.toBase58(),
      recipient: recipient.toBase58(),
      amountLamports: params.amountLamports.toString(),
      amountSol: Number(params.amountLamports) / LAMPORTS_PER_SOL,
      intentHashHex,
      relayerFeePayer: relayer.publicKey.toBase58(),
      cluster,
    };
  }
}
