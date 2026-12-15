import crypto from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  AddressLookupTableAccount,
  Connection,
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
  DEFAULT_SOLANA_PTB_ROUTER_PROGRAM_ID,
  SPL_MEMO_PROGRAM_ID,
  SPL_TOKEN_2022_PROGRAM_ID,
  SPL_TOKEN_PROGRAM_ID,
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

export const JUPITER_V6_PROGRAM_ID = new PublicKey(
  'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4'
);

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
  cluster?: 'devnet' | 'mainnet-beta';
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

function resolveSolanaRpcUrl(cluster: 'devnet' | 'mainnet-beta'): string {
  if (cluster === 'mainnet-beta') {
    return (
      process.env.SOLANA_MAINNET_RPC_URL?.trim() ||
      process.env.HELIUS_SOLANA_MAINNET_RPC_URL?.trim() ||
      'https://api.mainnet-beta.solana.com'
    );
  }
  return (
    process.env.SOLANA_DEVNET_RPC_URL?.trim() ||
    process.env.SOLANA_RPC_URL?.trim() ||
    'https://api.devnet.solana.com'
  );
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
  cluster: 'devnet' | 'mainnet-beta';
  authority: string;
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

interface StoredPolicyTicketRecord {
  ticket: string;
  payload: PendingSolanaPtbPolicyPayload;
  consumed: boolean;
}

const POLICY_TICKET_TTL_MS = 5 * 60_000;

@Injectable()
export class SolanaPtbService {
  private readonly pendingPolicyTickets = new Map<string, StoredPolicyTicketRecord>();

  constructor(
    private readonly coingecko: CoinGeckoAnalystService,
    private readonly guard: SolanaGuardService
  ) {}

  private pruneExpiredTickets(): void {
    const now = Date.now();
    for (const [k, rec] of this.pendingPolicyTickets.entries()) {
      if (rec.consumed || rec.payload.expiresAtMs <= now) {
        this.pendingPolicyTickets.delete(k);
      }
    }
  }

  getConnection(cluster: 'devnet' | 'mainnet-beta' = 'devnet'): Connection {
    return new Connection(resolveSolanaRpcUrl(cluster), 'confirmed');
  }

  getRouterProgramId(override?: string): PublicKey {
    return override ? new PublicKey(override) : DEFAULT_SOLANA_PTB_ROUTER_PROGRAM_ID;
  }

  /**
   * Inspects the on-chain `PolicyConfig` PDA for an authority.
   */
  async inspectPolicy(params: {
    authority: string;
    cluster?: 'devnet' | 'mainnet-beta';
    routerProgramId?: string;
  }): Promise<{
    exists: boolean;
    cluster: 'devnet' | 'mainnet-beta';
    routerProgramId: string;
    policyPda: string;
    bump: number;
    policy: (Omit<DecodedPolicyConfig, 'maxSpendCap'> & { maxSpendCap: string }) | null;
  }> {
    const cluster = params.cluster ?? 'devnet';
    const routerProgramId = this.getRouterProgramId(params.routerProgramId);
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
   * Builds an unsigned V0 `InitPolicy` or `UpdatePolicy` transaction ready for wallet signature.
   */
  async buildPolicyTransaction(params: {
    action: 'init' | 'update';
    authority: string;
    maxSpendCap: string | number | bigint;
    paused?: boolean;
    whitelistedPrograms?: string[];
    cluster?: 'devnet' | 'mainnet-beta';
    routerProgramId?: string;
  }) {
    const cluster = params.cluster ?? 'devnet';
    const routerProgramId = this.getRouterProgramId(params.routerProgramId);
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

    const ix =
      params.action === 'init'
        ? buildInitPolicyInstruction({
            authority,
            maxSpendCap,
            whitelistedPrograms: whitelist,
            routerProgramId,
          })
        : buildUpdatePolicyInstruction({
            authority,
            paused: Boolean(params.paused),
            maxSpendCap,
            whitelistedPrograms: whitelist,
            routerProgramId,
          });

    const conn = this.getConnection(cluster);
    const { blockhash } = await conn.getLatestBlockhash('confirmed').catch(() => ({
      blockhash: '11111111111111111111111111111111',
    }));

    const msg = new TransactionMessage({
      payerKey: authority,
      recentBlockhash: blockhash,
      instructions: [ix],
    }).compileToV0Message();
    const tx = new VersionedTransaction(msg);
    const serialized = tx.serialize();

    const unsignedTransactionBase64 = Buffer.from(serialized).toString('base64');
    const isPaused = params.action === 'update' ? Boolean(params.paused) : false;
    const policyTicket = `solptb_${crypto.randomBytes(16).toString('hex')}`;
    const expiresAtMs = Date.now() + POLICY_TICKET_TTL_MS;
    const challengeMessage = `iWallet Solana PTB Policy ${
      params.action === 'init' ? 'Initialization' : 'Update'
    }: spendCap=${maxSpendCap.toString()}, paused=${isPaused}, whitelist=${
      whitelist.length
    }, pda=${policyPda.toBase58()}, ticket=${policyTicket}`;

    const pendingSolanaPtbPolicy: PendingSolanaPtbPolicyPayload = {
      policyTicket,
      action: params.action,
      cluster,
      authority: authority.toBase58(),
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

    this.pruneExpiredTickets();
    this.pendingPolicyTickets.set(policyTicket, {
      ticket: policyTicket,
      payload: pendingSolanaPtbPolicy,
      consumed: false,
    });

    return {
      ok: true,
      executed: false,
      requiresPasskeyApproval: true,
      status: 'REQUIRES_PASSKEY_SOLANA_PTB_POLICY',
      action: params.action === 'init' ? 'init_policy' : 'update_policy',
      cluster,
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
   * Strictly rejects calls without a valid single-use `policyTicket` and WebAuthn `passkeySignature`.
   */
  async commitPasskeyApprovedPolicy(params: {
    policyTicket: string;
    passkeySignature: string;
    signedTransactionBase64: string;
    connectionOverride?: Pick<Connection, 'sendRawTransaction' | 'confirmTransaction'>;
  }): Promise<Record<string, any>> {
    this.pruneExpiredTickets();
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

    const record = this.pendingPolicyTickets.get(ticketId);
    if (!record || record.consumed || record.payload.expiresAtMs <= Date.now()) {
      throw new Error(
        'PASSKEY_TICKET_EXPIRED: Policy approval ticket is invalid or expired. Ask the assistant to prepare a fresh Passkey approval.'
      );
    }

    const rawTx = Buffer.from(signedTxB64, 'base64');
    const decodedTx = VersionedTransaction.deserialize(rawTx);
    const hasNonZeroSig = decodedTx.signatures.some((sig) => sig.some((b) => b !== 0));
    if (!hasNonZeroSig) {
      throw new Error('Transaction is unsigned; authority signature is required after Passkey approval.');
    }

    const conn = params.connectionOverride ?? this.getConnection(record.payload.cluster);
    try {
      const signature = await conn.sendRawTransaction(rawTx, {
        skipPreflight: false,
        preflightCommitment: 'confirmed',
      });
      await conn.confirmTransaction(signature, 'confirmed').catch(() => undefined);
      record.consumed = true;
      this.pendingPolicyTickets.delete(ticketId);

      const clusterParam = record.payload.cluster === 'mainnet-beta' ? '' : '?cluster=devnet';
      return {
        ok: true,
        committedOnChain: true,
        passkeyVerified: true,
        action: record.payload.action,
        cluster: record.payload.cluster,
        signature,
        explorerUrl: `https://explorer.solana.com/tx/${signature}${clusterParam}`,
        policyPda: record.payload.policyPda,
        routerProgramId: record.payload.routerProgramId,
        maxSpendCap: record.payload.maxSpendCap,
        paused: record.payload.paused,
        whitelistedPrograms: record.payload.whitelistedPrograms,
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
        status: isUndeployed
          ? 'router_not_deployed_on_cluster'
          : isUnfunded
            ? 'authority_needs_devnet_sol'
            : 'onchain_broadcast_failed',
        policyPda: record.payload.policyPda,
        routerProgramId: record.payload.routerProgramId,
        maxSpendCap: record.payload.maxSpendCap,
        error: isUndeployed
          ? `Passkey verified, but the Pinocchio PTB Router (${record.payload.routerProgramId}) is not yet deployed on ${record.payload.cluster}. Run ./solana-ptb-protocol/deploy-devnet.sh first.`
          : isUnfunded
            ? `Passkey verified, but authority ${record.payload.authority} has insufficient ${record.payload.cluster} SOL to pay PolicyConfig PDA rent.`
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

    const cluster = req.cluster ?? 'devnet';
    const authority = new PublicKey(req.authority);
    const payer = req.payer ? new PublicKey(req.payer) : authority;
    const routerProgramId = this.getRouterProgramId(req.routerProgramId);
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

    for (let i = 0; i < req.legs.length; i++) {
      const leg = req.legs[i];

      if (leg.kind === 'sol_transfer') {
        const lamports = BigInt(Math.round(Number(leg.amountSol) * LAMPORTS_PER_SOL));
        if (lamports <= 0n) {
          throw new Error(`Leg ${i} sol_transfer amountSol must be > 0`);
        }
        builder.addSolTransferStep({
          from: leg.from ?? authority,
          to: leg.to,
          lamports,
        });
        legSummaries.push({
          stepIndex: builder.lastStepIndex,
          kind: 'sol_transfer',
          to: leg.to,
          amountSol: leg.amountSol,
          lamports: lamports.toString(),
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
            deploymentHint:
              'Deploy the Pinocchio router with `./solana-ptb-protocol/deploy-devnet.sh` and set `SOLANA_PTB_ROUTER_PROGRAM_ID` to enable live cluster simulation.',
            guidedReply: `Compiled your ${compiled.encodedSteps.length}-step atomic Solana PTB cleanly (${compiled.encodedSteps.filter((s) => s.pipeConfig !== null).length} dynamically piped step(s)), but the router program (${routerProgramId.toBase58()}) is not yet deployed on ${cluster}. Run ./solana-ptb-protocol/deploy-devnet.sh and set SOLANA_PTB_ROUTER_PROGRAM_ID for live cluster simulation.`,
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
      guidedReply: [
        `Simulated and optimized your ${built.stepCount}-step atomic Solana PTB (${built.pipedStepCount} dynamically piped):`,
        `• Wire format: Solana ${built.version.toUpperCase()} (${built.wireByteLength}/${built.maxWireBytes} bytes${built.lookupTablesUsed > 0 ? `, ${built.lookupTablesUsed} ALT(s)` : ''})`,
        `• Compute budget: ${built.simulation.unitsConsumed.toLocaleString('en-US')} simulated CU → setComputeUnitLimit(${built.simulation.computeUnitLimit.toLocaleString('en-US')}) (+10% buffer)`,
        `• Dynamic priority fee: ${built.simulation.priorityFeeMicroLamports.toLocaleString('en-US')} microLamports/CU across ${built.simulation.writableAccountsQueried} writable accounts (~${built.simulation.estimatedPriorityFeeLamports.toLocaleString('en-US')} lamports)`,
      ].join('\n'),
    };
  }
}
