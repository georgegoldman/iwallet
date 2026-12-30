import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import {
  AddressLookupTableAccount,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import { CoinGeckoAnalystService } from './coingecko-analyst.service.js';
import { SolanaGuardService, type GuardPolicy } from './solana-guard.service.js';
import {
  JUPITER_V6_PROGRAM_ID,
  SPL_MEMO_PROGRAM_ID,
  SPL_TOKEN_2022_PROGRAM_ID,
  SPL_TOKEN_PROGRAM_ID,
  getSolanaCluster,
  getSolanaClusterEnvSuffix,
  getSolanaExplorerClusterQuery,
  getSolanaFeeTreasuryPublicKey,
  getSolanaPtbTicketSecret,
  getSolanaRelayerPrivateKeyRaw,
  getSolanaRpcUrl,
  normalizeSolanaCluster,
  requireSolanaPtbRouterProgramId,
  type SolanaClusterId,
} from '../utils/constants.js';
import {
  buildPlatformFeeReceipt,
  buildSolanaPlatformFeeTransferIx,
  estimateAssetNotionalUsdSync,
  resolveAssetNotionalUsd,
  type PlatformFeeReceipt,
} from '../fees/platform-fee.js';
import {
  buildInitPolicyInstruction,
  buildUpdatePolicyInstruction,
  decodePolicyConfig,
  derivePtbPolicyPda,
  type DecodedPolicyConfig,
  type PipeConfig,
} from './solana-ptb-codec.js';
import {
  SolanaPtbBuilder,
  SolanaPtbSimulationError,
  type BuiltSolanaPtb,
  type SolanaPtbRpcLike,
} from './solana-ptb-builder.js';

export { JUPITER_V6_PROGRAM_ID };

export const DEFAULT_WHITELISTED_PTB_PROGRAMS: readonly string[] = [
  SystemProgram.programId.toBase58(),
  SPL_TOKEN_PROGRAM_ID.toBase58(),
  SPL_TOKEN_2022_PROGRAM_ID.toBase58(),
  SPL_MEMO_PROGRAM_ID.toBase58(),
  JUPITER_V6_PROGRAM_ID.toBase58(),
];

export type SolanaPtbLegInput =
  | {
      kind: 'sol_transfer';
      to: string;
      amountSol: number;
      from?: string;
    }
  | {
      kind: 'spl_transfer';
      sourceTokenAccount: string;
      destinationTokenAccount: string;
      amountBaseUnits?: string | number;
      owner?: string;
      tokenProgramId?: string;
      pipeFromPrevious?:
        | { kind: 'balance_delta'; tokenAccount?: string; dataOffset?: number }
        | { kind: 'return_data'; dataOffset?: number; length?: number };
    }
  | {
      kind: 'jupiter_swap';
      inputToken: string;
      outputToken: string;
      amountIn: number;
      slippageBps?: number;
      maxPriceDeviationBps?: number;
      simulatedBadQuotePct?: number;
    }
  | {
      kind: 'memo';
      message: string;
      signer?: string;
    }
  | {
      kind: 'custom_cpi';
      programId: string;
      accounts: Array<{ pubkey: string; isSigner: boolean; isWritable: boolean }>;
      dataBase64: string;
      pipeFromPrevious?:
        | { kind: 'balance_delta'; tokenAccount: string; dataOffset: number }
        | { kind: 'return_data'; dataOffset: number; length: number };
    };

export interface BuildAndSimulateSolanaPtbRequest {
  authority: string;
  payer?: string;
  cluster?: SolanaClusterId;
  routerProgramId?: string;
  preferV1?: boolean;
  clusterSupportsV1?: boolean;
  cuBufferMultiplier?: number;
  priorityFeePercentile?: number;
  legs: SolanaPtbLegInput[];
  /** Optional policy override for CoinGecko swap price-sanity checks on Jupiter legs. */
  guardPolicy?: Partial<GuardPolicy>;
  /** Optional explicit RPC connection override (used in unit tests). */
  connectionOverride?: SolanaPtbRpcLike | Connection;
}

interface JupiterInstructionJson {
  programId: string;
  accounts: Array<{ pubkey: string; isSigner: boolean; isWritable: boolean }>;
  data: string;
}

interface JupiterSwapInstructionsResponse {
  computeBudgetInstructions?: JupiterInstructionJson[];
  setupInstructions?: JupiterInstructionJson[];
  swapInstruction?: JupiterInstructionJson;
  cleanupInstruction?: JupiterInstructionJson | null;
  addressLookupTableAddresses?: string[];
}

function jupiterIxToWeb3(ix: JupiterInstructionJson): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(ix.programId),
    keys: (ix.accounts || []).map((a) => ({
      pubkey: new PublicKey(a.pubkey),
      isSigner: Boolean(a.isSigner),
      isWritable: Boolean(a.isWritable),
    })),
    data: Buffer.from(ix.data, 'base64'),
  });
}

function resolveSolanaRpcUrl(cluster: SolanaClusterId): string {
  return getSolanaRpcUrl(cluster);
}

/**
 * Intelligent Solana Programmable Transaction Block (PTB) orchestrator service:
 * - Composes multi-step workflows (SOL/SPL transfers, CoinGecko-guarded Jupiter swaps, Memos, custom CPIs)
 *   into a single atomic Pinocchio router transaction with dynamic `BalanceDelta` / `ReturnData` piping.
 * - Enforces CoinGecko Pre-Execution Price Guard on swap legs before compiling or simulating.
 * - Runs off-chain `simulateTransaction`, injects `ceil(unitsConsumed * 1.1)` CU limit and dynamic
 *   writable-account priority fees, and emits SIMD-0385 V1 (4KB) with automatic V0 + ALT fallback.
 */
export interface PendingSolanaPtbPolicyPayload {
  policyTicket: string;
  action: 'init' | 'update';
  cluster: SolanaClusterId;
  authority: string;
  feePayer: string;
  sponsored: boolean;
  routerProgramId: string;
  policyPda: string;
  maxSpendCap: string;
  paused: boolean;
  whitelistedPrograms: string[];
  unsignedTransactionBase64: string;
  wireByteLength: number;
  challengeMessage: string;
  expiresAtMs: number;
}

interface SignedPolicyTicketClaims {
  nonce: string;
  action: 'init' | 'update';
  cluster: SolanaClusterId;
  authority: string;
  feePayer: string;
  sponsored: boolean;
  routerProgramId: string;
  policyPda: string;
  maxSpendCap: string;
  paused: boolean;
  whitelistedPrograms: string[];
  expiresAtMs: number;
}

const POLICY_TICKET_TTL_MS = 5 * 60_000;
const FALLBACK_TICKET_SECRET = crypto.randomBytes(32).toString('hex');

function getPolicyTicketHmacSecret(): string {
  return getSolanaPtbTicketSecret(FALLBACK_TICKET_SECRET);
}

function signPolicyTicket(claims: SignedPolicyTicketClaims): string {
  const payloadB64 = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getPolicyTicketHmacSecret())
    .update(payloadB64)
    .digest('base64url');
  return `solptb_${payloadB64}.${sig}`;
}

function verifyPolicyTicket(ticket: string): SignedPolicyTicketClaims | null {
  if (!ticket.startsWith('solptb_')) return null;
  const body = ticket.slice('solptb_'.length);
  const dot = body.lastIndexOf('.');
  if (dot <= 0) return null;
  const payloadB64 = body.slice(0, dot);
  const sig = body.slice(dot + 1);
  const expectedSig = crypto
    .createHmac('sha256', getPolicyTicketHmacSecret())
    .update(payloadB64)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || !parsed.nonce || !parsed.authority) return null;
    return parsed as SignedPolicyTicketClaims;
  } catch {
    return null;
  }
}

@Injectable()
export class SolanaPtbService {
  private readonly consumedTicketNonces = new Map<string, number>();
  private readonly cachedRelayerByCluster = new Map<SolanaClusterId, Keypair | null>();

  constructor(
    private readonly coingecko: CoinGeckoAnalystService,
    private readonly guard: SolanaGuardService
  ) {}

  private pruneConsumedTickets(): void {
    const now = Date.now();
    for (const [nonce, exp] of this.consumedTicketNonces.entries()) {
      if (exp <= now) {
        this.consumedTicketNonces.delete(nonce);
      }
    }
  }

  /**
   * Loads the Solana Gas Station Relayer keypair for 0-SOL Passkey-approved policy sponsorship
   * scoped to the target Solana cluster.
   */
  getRelayerKeypair(clusterOverride?: SolanaClusterId): Keypair | null {
    const cluster = normalizeSolanaCluster(clusterOverride, getSolanaCluster());
    if (this.cachedRelayerByCluster.has(cluster)) {
      return this.cachedRelayerByCluster.get(cluster) ?? null;
    }
    const raw = getSolanaRelayerPrivateKeyRaw(cluster);
    if (raw) {
      try {
        const arr = JSON.parse(raw) as number[];
        if (Array.isArray(arr) && arr.length === 64) {
          const kp = Keypair.fromSecretKey(Uint8Array.from(arr));
          this.cachedRelayerByCluster.set(cluster, kp);
          return kp;
        }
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
    if (cluster !== 'mainnet-beta' || getSolanaCluster() === 'mainnet-beta') {
      const defaultCliPath = path.join(process.env.HOME || '', '.config/solana/id.json');
      if (defaultCliPath && fs.existsSync(defaultCliPath)) {
        try {
          const arr = JSON.parse(fs.readFileSync(defaultCliPath, 'utf8')) as number[];
          if (Array.isArray(arr) && arr.length === 64) {
            const kp = Keypair.fromSecretKey(Uint8Array.from(arr));
            this.cachedRelayerByCluster.set(cluster, kp);
            return kp;
          }
        } catch {
          // ignore
        }
      }
    }
    this.cachedRelayerByCluster.set(cluster, null);
    return null;
  }

  getConnection(cluster: SolanaClusterId = getSolanaCluster()): Connection {
    return new Connection(resolveSolanaRpcUrl(cluster), 'confirmed');
  }

  getRouterProgramId(override?: string, cluster: SolanaClusterId = getSolanaCluster()): PublicKey {
    return requireSolanaPtbRouterProgramId(override, cluster);
  }

  /**
   * Inspects the on-chain `PolicyConfig` PDA for an authority on the requested cluster.
   */
  async inspectPolicy(params: {
    authority: string;
    cluster?: SolanaClusterId;
    routerProgramId?: string;
  }): Promise<{
    exists: boolean;
    cluster: SolanaClusterId;
    routerProgramId: string;
    policyPda: string;
    bump: number;
    policy: (Omit<DecodedPolicyConfig, 'maxSpendCap'> & { maxSpendCap: string }) | null;
  }> {
    const cluster = normalizeSolanaCluster(params.cluster, getSolanaCluster());
    const routerProgramId = this.getRouterProgramId(params.routerProgramId, cluster);
    const authority = new PublicKey(params.authority);
    const [policyPda, bump] = derivePtbPolicyPda(authority, routerProgramId);
    const conn = this.getConnection(cluster);

    const info = await conn.getAccountInfo(policyPda, 'confirmed').catch(() => null);
    if (!info || info.data.length === 0) {
      return {
        exists: false,
        cluster,
        routerProgramId: routerProgramId.toBase58(),
        policyPda: policyPda.toBase58(),
        bump,
        policy: null,
      };
    }

    const decoded = decodePolicyConfig(info.data);
    return {
      exists: true,
      cluster,
      routerProgramId: routerProgramId.toBase58(),
      policyPda: policyPda.toBase58(),
      bump,
      policy: {
        ...decoded,
        maxSpendCap: decoded.maxSpendCap.toString(),
      },
    };
  }

  /**
   * Builds an unsigned V0 `InitPolicy` or `UpdatePolicy` transaction gated by Passkey approval.
   * Auto-detects if PolicyConfig already exists on-chain (`init` -> `update`) and sponsors PDA rent +
   * tx fees via the iWallet Solana Gas Station Relayer so 0-SOL user wallets work seamlessly.
   */
  async buildPolicyTransaction(params: {
    action: 'init' | 'update';
    authority: string;
    maxSpendCap: string | number | bigint;
    paused?: boolean;
    whitelistedPrograms?: string[];
    cluster?: SolanaClusterId;
    routerProgramId?: string;
    sponsored?: boolean;
  }) {
    const cluster = normalizeSolanaCluster(params.cluster, getSolanaCluster());
    const routerProgramId = this.getRouterProgramId(params.routerProgramId, cluster);
    const authority = new PublicKey(params.authority);
    const [policyPda] = derivePtbPolicyPda(authority, routerProgramId);
    const whitelist =
      Array.isArray(params.whitelistedPrograms) && params.whitelistedPrograms.length > 0
        ? params.whitelistedPrograms
        : [...DEFAULT_WHITELISTED_PTB_PROGRAMS];
    const maxSpendCap =
      typeof params.maxSpendCap === 'bigint'
        ? params.maxSpendCap
        : BigInt(String(params.maxSpendCap));

    const conn = this.getConnection(cluster);
    let effectiveAction: 'init' | 'update' = params.action;
    if (effectiveAction === 'init') {
      const existing = await conn.getAccountInfo(policyPda, 'confirmed').catch(() => null);
      if (existing && existing.data.length > 0 && existing.owner.equals(routerProgramId)) {
        effectiveAction = 'update';
      }
    }

    const relayer = params.sponsored === false ? null : this.getRelayerKeypair(cluster);
    const sponsored = Boolean(relayer && !relayer.publicKey.equals(authority));
    const feePayer = sponsored && relayer ? relayer.publicKey : authority;
    const isPaused = effectiveAction === 'update' ? Boolean(params.paused) : false;

    const ix =
      effectiveAction === 'init'
        ? buildInitPolicyInstruction({
            authority,
            payer: feePayer,
            maxSpendCap,
            whitelistedPrograms: whitelist,
            routerProgramId,
          })
        : buildUpdatePolicyInstruction({
            authority,
            paused: isPaused,
            maxSpendCap,
            whitelistedPrograms: whitelist,
            routerProgramId,
          });

    const { blockhash } = await conn.getLatestBlockhash('confirmed').catch(() => ({
      blockhash: '11111111111111111111111111111111',
    }));

    const msg = new TransactionMessage({
      payerKey: feePayer,
      recentBlockhash: blockhash,
      instructions: [ix],
    }).compileToV0Message();
    const tx = new VersionedTransaction(msg);
    const serialized = tx.serialize();

    const unsignedTransactionBase64 = Buffer.from(serialized).toString('base64');
    const expiresAtMs = Date.now() + POLICY_TICKET_TTL_MS;
    const nonce = crypto.randomBytes(12).toString('hex');
    const policyTicket = signPolicyTicket({
      nonce,
      action: effectiveAction,
      cluster,
      authority: authority.toBase58(),
      feePayer: feePayer.toBase58(),
      sponsored,
      routerProgramId: routerProgramId.toBase58(),
      policyPda: policyPda.toBase58(),
      maxSpendCap: maxSpendCap.toString(),
      paused: isPaused,
      whitelistedPrograms: whitelist,
      expiresAtMs,
    });
    const challengeMessage = `iWallet Solana PTB Policy ${
      effectiveAction === 'init' ? 'Initialization' : 'Update'
    }: spendCap=${maxSpendCap.toString()}, paused=${isPaused}, whitelist=${
      whitelist.length
    }, pda=${policyPda.toBase58()}, nonce=${nonce}`;

    const pendingSolanaPtbPolicy: PendingSolanaPtbPolicyPayload = {
      policyTicket,
      action: effectiveAction,
      cluster,
      authority: authority.toBase58(),
      feePayer: feePayer.toBase58(),
      sponsored,
      routerProgramId: routerProgramId.toBase58(),
      policyPda: policyPda.toBase58(),
      maxSpendCap: maxSpendCap.toString(),
      paused: isPaused,
      whitelistedPrograms: whitelist,
      unsignedTransactionBase64,
      wireByteLength: serialized.length,
      challengeMessage,
      expiresAtMs,
    };

    return {
      ok: true,
      executed: false,
      requiresPasskeyApproval: true,
      status: 'REQUIRES_PASSKEY_SOLANA_PTB_POLICY',
      action: effectiveAction === 'init' ? 'init_policy' : 'update_policy',
      cluster,
      sponsored,
      routerProgramId: routerProgramId.toBase58(),
      policyPda: policyPda.toBase58(),
      maxSpendCap: maxSpendCap.toString(),
      paused: isPaused,
      whitelistedPrograms: whitelist,
      unsignedTransactionBase64,
      wireByteLength: serialized.length,
      pendingSolanaPtbPolicy,
      instruction:
        'CRITICAL: The Solana PTB policy / spend cap has NOT been initialized or updated yet. NEVER claim it is complete or initialized. Tell the user in 1 concise sentence that spend-cap and policy changes require Passkey approval and ask them to tap "Authorize with Passkey" on screen.',
    };
  }

  /**
   * Commits a Passkey-approved, authority-signed Solana PTB Policy transaction on-chain.
   * Strictly rejects calls without a valid single-use HMAC `policyTicket` and WebAuthn `passkeySignature`.
   * Co-signs with the iWallet Solana Gas Station Relayer when gas-sponsored (0 SOL required by user).
   */
  async commitPasskeyApprovedPolicy(params: {
    policyTicket: string;
    passkeySignature: string;
    signedTransactionBase64: string;
    connectionOverride?: Pick<Connection, 'sendRawTransaction' | 'confirmTransaction'>;
  }): Promise<Record<string, any>> {
    this.pruneConsumedTickets();
    const ticketId = String(params.policyTicket || '').trim();
    const passkeySig = String(params.passkeySignature || '').trim();
    const signedTxB64 = String(params.signedTransactionBase64 || '').trim();

    if (!ticketId) {
      throw new Error('PASSKEY_TICKET_REQUIRED: Missing policyTicket for Solana PTB policy approval.');
    }
    if (!passkeySig || passkeySig.length < 16) {
      throw new Error(
        'PASSKEY_APPROVAL_REQUIRED: A valid WebAuthn Passkey signature is required before modifying the Solana PTB spend cap or policy.'
      );
    }
    if (!signedTxB64) {
      throw new Error('Missing authority-signed transaction bytes (signedTransactionBase64).');
    }

    const claims = verifyPolicyTicket(ticketId);
    if (
      !claims ||
      claims.expiresAtMs <= Date.now() ||
      this.consumedTicketNonces.has(claims.nonce)
    ) {
      throw new Error(
        'PASSKEY_TICKET_EXPIRED: Policy approval ticket is invalid or expired. Ask the assistant to prepare a fresh Passkey approval.'
      );
    }

    const rawTx = Buffer.from(signedTxB64, 'base64');
    const decodedTx = VersionedTransaction.deserialize(rawTx);

    // Verify authority actually signed its signer slot on the V0 transaction.
    const authorityPk = new PublicKey(claims.authority);
    const numSigners = decodedTx.message.header.numRequiredSignatures;
    const signerKeys = decodedTx.message.staticAccountKeys.slice(0, numSigners);
    const authSignerIdx = signerKeys.findIndex((k) => k.equals(authorityPk));
    if (authSignerIdx < 0) {
      throw new Error('Transaction does not include the policy authority as a required signer.');
    }
    const authSig = decodedTx.signatures[authSignerIdx];
    if (!authSig || !authSig.some((b) => b !== 0)) {
      throw new Error(
        'Transaction is unsigned; authority signature is required after Passkey approval.'
      );
    }

    // If gas-sponsored, co-sign with the iWallet Solana Gas Station Relayer AFTER Passkey + authority checks.
    if (claims.sponsored) {
      const relayer = this.getRelayerKeypair(claims.cluster);
      if (!relayer || relayer.publicKey.toBase58() !== claims.feePayer) {
        throw new Error(
          `Solana Gas Station relayer keypair unavailable to sponsor policy transaction on ${claims.cluster}.`
        );
      }
      decodedTx.sign([relayer]);
    }

    const finalWireBytes = Buffer.from(decodedTx.serialize());
    const conn = params.connectionOverride ?? this.getConnection(claims.cluster);
    try {
      const signature = await conn.sendRawTransaction(finalWireBytes, {
        skipPreflight: false,
        preflightCommitment: 'confirmed',
      });
      await conn.confirmTransaction(signature, 'confirmed').catch(() => undefined);
      this.consumedTicketNonces.set(claims.nonce, claims.expiresAtMs);

      const clusterParam = getSolanaExplorerClusterQuery(claims.cluster);
      return {
        ok: true,
        committedOnChain: true,
        passkeyVerified: true,
        sponsored: claims.sponsored,
        action: claims.action,
        cluster: claims.cluster,
        signature,
        explorerUrl: `https://explorer.solana.com/tx/${signature}${clusterParam}`,
        policyPda: claims.policyPda,
        routerProgramId: claims.routerProgramId,
        maxSpendCap: claims.maxSpendCap,
        paused: claims.paused,
        whitelistedPrograms: claims.whitelistedPrograms,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isUndeployed = /InvalidProgramForExecution|ProgramAccountNotFound|Attempt to load a program that does not exist/i.test(
        msg
      );
      const isUnfunded = /AccountNotFound|Attempt to debit an account|insufficient lamports|InvalidAccountForFee/i.test(
        msg
      );
      return {
        ok: false,
        committedOnChain: false,
        passkeyVerified: true,
        sponsored: claims.sponsored,
        status: isUndeployed
          ? 'router_not_deployed_on_cluster'
          : isUnfunded
            ? 'authority_needs_devnet_sol'
            : 'onchain_broadcast_failed',
        policyPda: claims.policyPda,
        routerProgramId: claims.routerProgramId,
        maxSpendCap: claims.maxSpendCap,
        error: isUndeployed
          ? `Passkey verified, but the Pinocchio PTB Router (${claims.routerProgramId}) is not yet deployed on ${claims.cluster}. Run ./solana-ptb-protocol/deploy-devnet.sh first.`
          : isUnfunded
            ? `Passkey verified, but fee payer ${claims.feePayer} has insufficient ${claims.cluster} SOL to pay PolicyConfig PDA rent.`
            : `Passkey verified, but Solana RPC rejected the policy transaction: ${msg}`,
      };
    }
  }

  /**
   * Composes, CoinGecko-guards, simulates, optimizes CU + priority fees, and builds an atomic Solana PTB.
   */
  async buildAndSimulatePtb(req: BuildAndSimulateSolanaPtbRequest): Promise<Record<string, any>> {
    if (!Array.isArray(req.legs) || req.legs.length === 0) {
      throw new Error('At least one PTB leg is required');
    }

    const cluster = normalizeSolanaCluster(req.cluster, getSolanaCluster());
    const authority = new PublicKey(req.authority);
    const payer = req.payer ? new PublicKey(req.payer) : authority;
    const routerProgramId = this.getRouterProgramId(req.routerProgramId, cluster);
    const connection = req.connectionOverride ?? this.getConnection(cluster);

    const builder = new SolanaPtbBuilder({
      authority,
      routerProgramId,
    });

    const preInstructions: TransactionInstruction[] = [];
    const postInstructions: TransactionInstruction[] = [];
    const lookupTableAddresses = new Set<string>();
    const legSummaries: Array<Record<string, unknown>> = [];
    const priceGuardChecks: Array<Record<string, unknown>> = [];
    const platformFees: PlatformFeeReceipt[] = [];
    const relayerFallbackPubkey = this.getRelayerKeypair(cluster)?.publicKey ?? null;
    const solanaFeeTreasury = getSolanaFeeTreasuryPublicKey(cluster, relayerFallbackPubkey);

    for (let i = 0; i < req.legs.length; i++) {
      const leg = req.legs[i];

      if (leg.kind === 'sol_transfer') {
        const lamports = BigInt(Math.round(Number(leg.amountSol) * LAMPORTS_PER_SOL));
        if (lamports <= 0n) {
          throw new Error(`Leg ${i} sol_transfer amountSol must be > 0`);
        }
        const fromPk = leg.from ? new PublicKey(leg.from) : authority;
        const solNotionalUsd = await resolveAssetNotionalUsd({
          symbol: 'SOL',
          amount: Number(leg.amountSol),
        });
        const feeTransfer = buildSolanaPlatformFeeTransferIx({
          fromPubkey: fromPk,
          grossLamports: lamports,
          notionalUsd: solNotionalUsd,
          treasuryPubkey: solanaFeeTreasury,
          skipIfRecipientMatches: leg.to,
          cluster,
          service: 'solana_ptb',
          reference: `sol_transfer:${leg.to}`,
        });
        if (feeTransfer.instruction && !req.connectionOverride) {
          postInstructions.push(feeTransfer.instruction);
        }
        platformFees.push(feeTransfer.receipt);
        builder.addSolTransferStep({
          from: leg.from ?? authority,
          to: leg.to,
          lamports: feeTransfer.instruction && !req.connectionOverride ? feeTransfer.netLamports : lamports,
        });
        legSummaries.push({
          stepIndex: builder.lastStepIndex,
          kind: 'sol_transfer',
          to: leg.to,
          amountSol: leg.amountSol,
          lamports: lamports.toString(),
          platformFeeLamports: feeTransfer.receipt.feeRaw,
          platformFeeRatePct: feeTransfer.receipt.ratePct,
        });
        continue;
      }

      if (leg.kind === 'spl_transfer') {
        const baseUnits =
          leg.amountBaseUnits !== undefined ? BigInt(String(leg.amountBaseUnits)) : 0n;
        builder.addSplTransferStep({
          source: leg.sourceTokenAccount,
          destination: leg.destinationTokenAccount,
          owner: leg.owner ?? authority,
          amount: leg.pipeFromPrevious ? 0n : baseUnits,
          tokenProgramId: leg.tokenProgramId,
        });

        let pipeSummary: PipeConfig | null = null;
        if (leg.pipeFromPrevious) {
          if (leg.pipeFromPrevious.kind === 'balance_delta') {
            const tokenAcc = leg.pipeFromPrevious.tokenAccount ?? leg.sourceTokenAccount;
            const dataOffset = leg.pipeFromPrevious.dataOffset ?? 1;
            builder.pipeBalanceDelta({ tokenAccount: tokenAcc, dataOffset });
            pipeSummary = {
              kind: 'balance_delta',
              tokenAccountIndex: -1,
              dataOffset,
            };
          } else {
            const dataOffset = leg.pipeFromPrevious.dataOffset ?? 1;
            const length = leg.pipeFromPrevious.length ?? 8;
            builder.pipeReturnData({ dataOffset, length });
            pipeSummary = { kind: 'return_data', dataOffset, length };
          }
        }

        legSummaries.push({
          stepIndex: builder.lastStepIndex,
          kind: 'spl_transfer',
          sourceTokenAccount: leg.sourceTokenAccount,
          destinationTokenAccount: leg.destinationTokenAccount,
          amountBaseUnits: leg.pipeFromPrevious ? 'DYNAMIC_PIPED' : baseUnits.toString(),
          piped: Boolean(pipeSummary),
          pipeKind: leg.pipeFromPrevious?.kind ?? null,
        });
        continue;
      }

      if (leg.kind === 'memo') {
        builder.addMemoStep(leg.message, leg.signer ?? authority);
        legSummaries.push({
          stepIndex: builder.lastStepIndex,
          kind: 'memo',
          message: leg.message,
        });
        continue;
      }

      if (leg.kind === 'custom_cpi') {
        const rawData = Buffer.from(leg.dataBase64, 'base64');
        builder.addStep({
          programId: leg.programId,
          accounts: leg.accounts,
          data: rawData,
        });
        if (leg.pipeFromPrevious) {
          if (leg.pipeFromPrevious.kind === 'balance_delta') {
            builder.pipeBalanceDelta({
              tokenAccount: leg.pipeFromPrevious.tokenAccount,
              dataOffset: leg.pipeFromPrevious.dataOffset,
            });
          } else {
            builder.pipeReturnData({
              dataOffset: leg.pipeFromPrevious.dataOffset,
              length: leg.pipeFromPrevious.length,
            });
          }
        }
        legSummaries.push({
          stepIndex: builder.lastStepIndex,
          kind: 'custom_cpi',
          programId: leg.programId,
          dataBytes: rawData.length,
          piped: Boolean(leg.pipeFromPrevious),
        });
        continue;
      }

      if (leg.kind === 'jupiter_swap') {
        // 1. Always run CoinGecko Pre-Execution Price Guard BEFORE adding any swap step to the PTB!
        const policy: Partial<GuardPolicy> = {
          ...(req.guardPolicy || {}),
          ...(leg.maxPriceDeviationBps ? { maxPriceDeviationBps: leg.maxPriceDeviationBps } : {}),
        };
        const guardRes = await this.guard.checkAgentTradePriceSanity({
          inputToken: leg.inputToken,
          outputToken: leg.outputToken,
          amountIn: leg.amountIn,
          simulatedBadQuotePct: leg.simulatedBadQuotePct,
          policy,
        });
        priceGuardChecks.push({
          legIndex: i,
          pair: `${leg.inputToken} -> ${leg.outputToken}`,
          amountIn: leg.amountIn,
          verdict: guardRes.verdict,
          allowed: guardRes.allowed,
          deviationBps: guardRes.deviationBps,
          blockedReasons: guardRes.blockedReasons,
          citations: guardRes.citations,
        });

        if (!guardRes.allowed || guardRes.verdict === 'BLOCK') {
          return {
            ok: false,
            status: 'blocked_by_price_guard',
            cluster,
            routerProgramId: routerProgramId.toBase58(),
            policyPda: builder.policyPda.toBase58(),
            priceGuardChecks,
            blockedReasons: guardRes.blockedReasons,
            guidedReply: `Blocked atomic Solana PTB before transaction build: CoinGecko Price Guard flagged ${leg.inputToken} -> ${leg.outputToken} as ${guardRes.verdict} (${guardRes.blockedReasons.join('; ')}).`,
          };
        }

        // 2. Reuse verified Jupiter quote (or fetch fresh if caller-quote) for atomic PTB composition.
        const inputMint = guardRes.inputMint;
        const outputMint = guardRes.outputMint;
        const decimals = guardRes.inputSymbol === 'SOL' ? 9 : 6;
        const rawAmountIn = Math.max(1, Math.round(leg.amountIn * 10 ** decimals));
        const slippageBps = leg.slippageBps ?? 100;

        let quoteJson: Record<string, any> | null = guardRes.jupiterQuoteResponse || null;
        if (!quoteJson) {
          const quoteUrl = `https://lite-api.jup.ag/swap/v1/quote?inputMint=${encodeURIComponent(
            inputMint
          )}&outputMint=${encodeURIComponent(outputMint)}&amount=${rawAmountIn}&slippageBps=${slippageBps}`;
          const quoteResp = await fetch(quoteUrl, { signal: AbortSignal.timeout(10_000) });
          if (!quoteResp.ok) {
            throw new Error(`Jupiter quote failed (HTTP ${quoteResp.status})`);
          }
          quoteJson = (await quoteResp.json()) as Record<string, any>;
        }

        const swapIxResp = await fetch('https://lite-api.jup.ag/swap/v1/swap-instructions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            quoteResponse: quoteJson,
            userPublicKey: authority.toBase58(),
            wrapAndUnwrapSol: true,
            dynamicComputeUnitLimit: false,
          }),
          signal: AbortSignal.timeout(12_000),
        });
        if (!swapIxResp.ok) {
          throw new Error(`Jupiter swap-instructions failed (HTTP ${swapIxResp.status})`);
        }
        const swapIxJson = (await swapIxResp.json()) as JupiterSwapInstructionsResponse;
        if (!swapIxJson.swapInstruction) {
          throw new Error('Jupiter returned no swapInstruction for PTB composition');
        }

        for (const setupIx of swapIxJson.setupInstructions || []) {
          preInstructions.push(jupiterIxToWeb3(setupIx));
        }
        builder.addInstruction(jupiterIxToWeb3(swapIxJson.swapInstruction));
        if (swapIxJson.cleanupInstruction) {
          postInstructions.push(jupiterIxToWeb3(swapIxJson.cleanupInstruction));
        }
        for (const altAddr of swapIxJson.addressLookupTableAddresses || []) {
          lookupTableAddresses.add(altAddr);
        }

        const swapNotionalUsd =
          (await resolveAssetNotionalUsd({
            symbol: guardRes.inputSymbol,
            amount: leg.amountIn,
            priceUsdHint: guardRes.coingeckoInputPriceUsd ?? null,
          })) ??
          (guardRes.coingeckoOutputPriceUsd && quoteJson?.outAmount
            ? estimateAssetNotionalUsdSync(
                guardRes.outputSymbol,
                Number(quoteJson.outAmount) / 10 ** (guardRes.outputSymbol === 'SOL' ? 9 : 6),
                guardRes.coingeckoOutputPriceUsd
              )
            : null);

        const swapFeeReceipt = buildPlatformFeeReceipt({
          chain: 'solana',
          environment: cluster,
          service: 'solana_ptb',
          asset: guardRes.inputSymbol,
          decimals,
          grossAmount: leg.amountIn,
          notionalUsd: swapNotionalUsd,
          treasuryAddress: solanaFeeTreasury ? solanaFeeTreasury.toBase58() : null,
          collectedOnChain: false,
          reference: `jupiter_swap:${guardRes.inputSymbol}_${guardRes.outputSymbol}`,
        });
        if (guardRes.inputSymbol === 'SOL' && solanaFeeTreasury && !req.connectionOverride) {
          const solFeeIx = buildSolanaPlatformFeeTransferIx({
            fromPubkey: authority,
            grossLamports: BigInt(rawAmountIn),
            notionalUsd: swapNotionalUsd,
            treasuryPubkey: solanaFeeTreasury,
            cluster,
            service: 'solana_ptb',
            reference: `jupiter_swap:${guardRes.inputSymbol}_${guardRes.outputSymbol}`,
          });
          if (solFeeIx.instruction) {
            postInstructions.push(solFeeIx.instruction);
            swapFeeReceipt.collectedOnChain = true;
          }
        }
        platformFees.push(swapFeeReceipt);

        legSummaries.push({
          stepIndex: builder.lastStepIndex,
          kind: 'jupiter_swap',
          inputToken: guardRes.inputSymbol,
          outputToken: guardRes.outputSymbol,
          amountIn: leg.amountIn,
          estimatedOutRaw: quoteJson?.outAmount ?? null,
          priceGuardVerdict: guardRes.verdict,
          deviationBps: guardRes.deviationBps,
          lookupTablesFetched: (swapIxJson.addressLookupTableAddresses || []).length,
          platformFee: swapFeeReceipt,
        });
      }
    }

    // Resolve any Jupiter Address Lookup Tables for V0 ALT fallback compression.
    const lookupTables: AddressLookupTableAccount[] = [];
    if (lookupTableAddresses.size > 0 && connection instanceof Connection) {
      const altFetches = await Promise.all(
        Array.from(lookupTableAddresses).map((addr) =>
          connection
            .getAddressLookupTable(new PublicKey(addr))
            .then((res) => res.value)
            .catch(() => null)
        )
      );
      for (const alt of altFetches) {
        if (alt) lookupTables.push(alt);
      }
    }

    // Pre-broadcast build + simulation + CU/priority-fee optimization.
    let built: BuiltSolanaPtb;
    try {
      built = await builder.build({
        connection,
        payer,
        lookupTables,
        preInstructions,
        postInstructions,
        preferV1: req.preferV1 !== false,
        clusterSupportsV1: req.clusterSupportsV1,
        cuBufferMultiplier: req.cuBufferMultiplier,
        priorityFeePercentile: req.priorityFeePercentile,
      });
    } catch (err) {
      if (err instanceof SolanaPtbSimulationError) {
        const errJson = JSON.stringify(err.err || '');
        const isUndeployedRouter =
          errJson.includes('InvalidProgramForExecution') ||
          errJson.includes('ProgramAccountNotFound') ||
          err.logs.some((l) => /does not exist|not executable/i.test(l));

        if (isUndeployedRouter) {
          const compiled = builder.compileRouterInstruction();
          const suffix = getSolanaClusterEnvSuffix(cluster);
          return {
            ok: true,
            status: 'compiled_router_not_deployed_on_cluster',
            cluster,
            routerProgramId: routerProgramId.toBase58(),
            policyPda: compiled.policyPda.toBase58(),
            stepCount: compiled.encodedSteps.length,
            pipedStepCount: compiled.encodedSteps.filter((s) => s.pipeConfig !== null).length,
            writableAccountCount: compiled.writableAccounts.length,
            routerInstructionDataBase64: Buffer.from(compiled.instruction.data).toString('base64'),
            legs: legSummaries,
            priceGuardChecks,
            simulationError: err.message,
            deploymentHint: `Deploy the Pinocchio router on ${cluster} and set SOLANA_PTB_ROUTER_PROGRAM_ID_${suffix} in backend/.env to enable live cluster simulation.`,
            guidedReply: `Compiled your ${compiled.encodedSteps.length}-step atomic Solana PTB cleanly (${compiled.encodedSteps.filter((s) => s.pipeConfig !== null).length} dynamically piped step(s)), but the router program (${routerProgramId.toBase58()}) is not yet deployed on ${cluster}. Deploy the router to ${cluster} and set SOLANA_PTB_ROUTER_PROGRAM_ID_${suffix} for live cluster simulation.`,
          };
        }

        return {
          ok: false,
          status: 'simulation_reverted',
          cluster,
          routerProgramId: routerProgramId.toBase58(),
          policyPda: builder.policyPda.toBase58(),
          error: err.message,
          customErrorCode: err.customErrorCode,
          decodedPtbError: err.decodedPtbError,
          unitsConsumed: err.unitsConsumed,
          logs: err.logs.slice(-12),
          legs: legSummaries,
          priceGuardChecks,
          guidedReply: `Pre-broadcast simulation caught a revert off-chain (0 SOL spent): ${err.message}`,
        };
      }
      throw err;
    }

    return {
      ok: true,
      status: 'simulated_and_optimized',
      cluster,
      transactionVersion: built.version,
      ...(built.v1FallbackReason ? { v1FallbackReason: built.v1FallbackReason } : {}),
      wireByteLength: built.wireByteLength,
      maxWireBytes: built.maxWireBytes,
      lookupTablesUsed: built.lookupTablesUsed,
      routerProgramId: built.routerProgramId,
      policyPda: built.policyPda,
      stepCount: built.stepCount,
      pipedStepCount: built.pipedStepCount,
      writableAccountCount: built.writableAccountCount,
      simulation: built.simulation,
      unsignedTransactionBase64: built.serializedBase64,
      legs: legSummaries,
      priceGuardChecks,
      platformFee: platformFees[0] ?? null,
      platformFees,
      guidedReply: [
        `Simulated and optimized your ${built.stepCount}-step atomic Solana PTB (${built.pipedStepCount} dynamically piped):`,
        `• Wire format: Solana ${built.version.toUpperCase()} (${built.wireByteLength}/${built.maxWireBytes} bytes${built.lookupTablesUsed > 0 ? `, ${built.lookupTablesUsed} ALT(s)` : ''})`,
        `• Compute budget: ${built.simulation.unitsConsumed.toLocaleString('en-US')} simulated CU → setComputeUnitLimit(${built.simulation.computeUnitLimit.toLocaleString('en-US')}) (+10% buffer)`,
        `• Dynamic priority fee: ${built.simulation.priorityFeeMicroLamports.toLocaleString('en-US')} microLamports/CU across ${built.simulation.writableAccountsQueried} writable accounts (~${built.simulation.estimatedPriorityFeeLamports.toLocaleString('en-US')} lamports)`,
      ].join('\n'),
    };
  }
}
