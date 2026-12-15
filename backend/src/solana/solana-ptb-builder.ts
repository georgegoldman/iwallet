import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  Connection,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  type AccountMeta,
  type RpcResponseAndContext,
  type SimulatedTransactionResponse,
} from '@solana/web3.js';
import {
  DEFAULT_SOLANA_PTB_ROUTER_PROGRAM_ID,
  SOLANA_PTB_MAX_STEPS,
  SPL_MEMO_PROGRAM_ID,
  SPL_TOKEN_PROGRAM_ID,
  decodePtbCustomError,
  derivePtbPolicyPda,
  encodeExecutePtbInstructionData,
  extractCustomErrorCodeFromTxErr,
  type EncodedPtbStep,
  type PipeConfig,
} from './solana-ptb-codec.js';

/** Standard Solana V0 / Legacy UDP MTU transaction wire size limit. */
export const MAX_SOLANA_V0_TX_BYTES = 1_232;

/** SIMD-0385 Solana V1 transaction wire size limit (4 KiB). */
export const MAX_SOLANA_V1_TX_BYTES = 4_096;

/** SIMD-0385 version prefix byte (`0x80 | 1`). */
export const SOLANA_V1_VERSION_PREFIX = 0x81;

/** Minimum safe Compute Unit floor for single-router transactions. */
export const MIN_PTB_COMPUTE_UNITS = 5_000;

/** Solana transaction hard maximum Compute Unit limit. */
export const MAX_SOLANA_COMPUTE_UNITS = 1_400_000;

/** Default headroom multiplier on simulated `unitsConsumed` (`ceil(unitsConsumed * 1.1)`). */
export const DEFAULT_CU_BUFFER_MULTIPLIER = 1.1;

export interface PtbStepInput {
  programId: PublicKey | string;
  accounts: ReadonlyArray<{
    pubkey: PublicKey | string;
    isSigner: boolean;
    isWritable: boolean;
  }>;
  data: Uint8Array | Buffer;
  pipeConfig?: PipeConfig | null;
}

export interface PipeBalanceDeltaInput {
  tokenAccount: PublicKey | string;
  dataOffset: number;
  /** Target step index (defaults to the most recently added step). */
  stepIndex?: number;
}

export interface PipeReturnDataInput {
  dataOffset: number;
  length: number;
  /** Target step index (defaults to the most recently added step). */
  stepIndex?: number;
}

export interface CompiledRouterInstruction {
  instruction: TransactionInstruction;
  policyPda: PublicKey;
  routerProgramId: PublicKey;
  remainingAccounts: AccountMeta[];
  encodedSteps: EncodedPtbStep[];
  writableAccounts: PublicKey[];
}

export interface SolanaPtbSimulationMetrics {
  unitsConsumed: number;
  computeUnitLimit: number;
  cuBufferMultiplier: number;
  priorityFeeMicroLamports: number;
  estimatedPriorityFeeLamports: number;
  writableAccountsQueried: number;
  logs: string[];
}

export interface BuiltSolanaPtb {
  /** Active transaction format selected (`v1` 4KB when supported, else `v0` + ALTs). */
  version: 'v1' | 'v0';
  /** Reason V0 fallback was used when `preferV1` was requested. */
  v1FallbackReason?: string;
  /** Standard V0 `VersionedTransaction` (always populated for wallet/RPC compatibility on V0, or mirror on V1). */
  transaction: VersionedTransaction | null;
  /** Final serialized transaction bytes (SIMD-0385 V1 envelope when `version === 'v1'`, else V0 wire bytes). */
  serializedBytes: Uint8Array;
  serializedBase64: string;
  wireByteLength: number;
  maxWireBytes: number;
  lookupTablesUsed: number;
  recentBlockhash: string;
  routerProgramId: string;
  policyPda: string;
  stepCount: number;
  pipedStepCount: number;
  writableAccountCount: number;
  simulation: SolanaPtbSimulationMetrics;
  routerInstruction: TransactionInstruction;
  encodedSteps: EncodedPtbStep[];
}

export interface SolanaPtbRpcLike {
  getLatestBlockhash(commitment?: any): Promise<{ blockhash: string; lastValidBlockHeight?: number }>;
  simulateTransaction(
    transaction: VersionedTransaction,
    config?: any
  ): Promise<RpcResponseAndContext<SimulatedTransactionResponse>>;
  getRecentPrioritizationFees(config?: {
    lockedWritableAccounts?: PublicKey[];
  }): Promise<Array<{ slot: number; prioritizationFee: number }>>;
  getVersion?: () => Promise<{ 'solana-core'?: string; 'feature-set'?: number }>;
  /** Optional custom RPC hook for SIMD-0385 V1 simulation when supported by validator. */
  simulateRawTransactionBase64?: (
    txBase64: string
  ) => Promise<{ err: unknown; unitsConsumed?: number; logs?: string[] }>;
}

export interface BuildSolanaPtbOptions {
  connection: SolanaPtbRpcLike | Connection;
  payer?: PublicKey | string;
  /** Optional Address Lookup Tables used for V0 compression fallback. */
  lookupTables?: AddressLookupTableAccount[];
  /** Optional instructions prepended before `ExecutePtb` (e.g. `InitPolicy` or ATA creation). */
  preInstructions?: TransactionInstruction[];
  /** Optional instructions appended after `ExecutePtb`. */
  postInstructions?: TransactionInstruction[];
  /**
   * Prefer Solana V1 Transactions (4KB wire limit) when supported by the target RPC/cluster.
   * Automatically falls back to V0 `VersionedTransaction` + ALTs when V1 is unsupported.
   * Default: `true`.
   */
  preferV1?: boolean;
  /**
   * Explicit cluster V1 transaction support flag. When omitted, the builder probes RPC version
   * capabilities (`solana-core >= 3.1` / V1 RPC support) and falls back cleanly to V0 + ALTs.
   */
  clusterSupportsV1?: boolean;
  /** Compute Unit headroom multiplier (default `1.1` -> `Math.ceil(unitsConsumed * 1.1)`). */
  cuBufferMultiplier?: number;
  /** Percentile of recent writable-account prioritization fees to bid (default `75`). */
  priorityFeePercentile?: number;
  /** Minimum priority fee floor in microLamports/CU (default `1_000`). */
  minPriorityFeeMicroLamports?: number;
  /** Maximum priority fee safety ceiling in microLamports/CU (default `500_000`). */
  maxPriorityFeeMicroLamports?: number;
  /** Optional pre-fetched blockhash (avoids extra RPC round-trip in batch pipelines). */
  recentBlockhash?: string;
}

/**
 * Structured error thrown when pre-broadcast `simulateTransaction` catches an on-chain revert.
 */
export class SolanaPtbSimulationError extends Error {
  readonly err: unknown;
  readonly customErrorCode: number | null;
  readonly decodedPtbError: ReturnType<typeof decodePtbCustomError>;
  readonly logs: string[];
  readonly unitsConsumed: number;

  constructor(params: {
    err: unknown;
    logs: string[];
    unitsConsumed: number;
  }) {
    const customErrorCode = extractCustomErrorCodeFromTxErr(params.err);
    const decodedPtbError =
      customErrorCode !== null ? decodePtbCustomError(customErrorCode) : null;
    const summary = decodedPtbError
      ? `Solana PTB simulation reverted with ${decodedPtbError.name} (${decodedPtbError.hex}): ${decodedPtbError.description}`
      : `Solana PTB simulation reverted: ${JSON.stringify(params.err)}`;
    super(summary);
    this.name = 'SolanaPtbSimulationError';
    this.err = params.err;
    this.customErrorCode = customErrorCode;
    this.decodedPtbError = decodedPtbError;
    this.logs = params.logs;
    this.unitsConsumed = params.unitsConsumed;
  }
}

function toPubkey(v: PublicKey | string): PublicKey {
  return v instanceof PublicKey ? v : new PublicKey(v);
}

/**
 * Compact-u16 wire encoder matching Solana's `short_vec` format.
 */
export function encodeShortVecLength(len: number): Uint8Array {
  const bytes: number[] = [];
  let rem = len;
  for (;;) {
    let elem = rem & 0x7f;
    rem >>= 7;
    if (rem === 0) {
      bytes.push(elem);
      break;
    }
    elem |= 0x80;
    bytes.push(elem);
  }
  return Uint8Array.from(bytes);
}

/**
 * Serializes an unsigned Solana V1 Transaction wire envelope (SIMD-0385, 4KB limit).
 *
 * Wire layout:
 * - `short_vec<Signature>` (64-byte zeroed placeholders for `numRequiredSignatures`)
 * - `0x81` (V1 version prefix: `0x80 | 1`)
 * - Message header (3 bytes: `numRequiredSignatures`, `numReadonlySignedAccounts`, `numReadonlyUnsignedAccounts`)
 * - `u16 LE` static account key count + `32 * N` account keys (V1 removes ALT indirection overhead for up to 4KB!)
 * - 32-byte `recentBlockhash` (bs58 decoded via PublicKey)
 * - `u16 LE` instruction count + compiled instructions (`programIdIndex: u8`, `short_vec<u8>` accounts, `short_vec<u8>` data)
 */
export function serializeUnsignedSolanaV1Transaction(params: {
  payer: PublicKey;
  instructions: ReadonlyArray<TransactionInstruction>;
  recentBlockhash: string;
}): { bytes: Uint8Array; signatureCount: number; accountKeys: PublicKey[] } {
  // Use TransactionMessage.compileToV0Message() with empty ALTs to get canonical Solana account sorting
  // (writable signers -> readonly signers -> writable non-signers -> readonly non-signers).
  const compiled = new TransactionMessage({
    payerKey: params.payer,
    recentBlockhash: params.recentBlockhash,
    instructions: [...params.instructions],
  }).compileToV0Message([]);

  const sigCount = compiled.header.numRequiredSignatures;
  const sigCountBytes = encodeShortVecLength(sigCount);
  const emptySigs = new Uint8Array(sigCount * 64);

  const headerBytes = Uint8Array.from([
    SOLANA_V1_VERSION_PREFIX,
    compiled.header.numRequiredSignatures,
    compiled.header.numReadonlySignedAccounts,
    compiled.header.numReadonlyUnsignedAccounts,
  ]);

  const staticKeys = compiled.staticAccountKeys;
  const keyCountBytes = Buffer.alloc(2);
  keyCountBytes.writeUInt16LE(staticKeys.length, 0);

  const keyChunks = staticKeys.map((k) => k.toBytes());
  const blockhashBytes = new PublicKey(params.recentBlockhash).toBytes();

  const ixCountBytes = Buffer.alloc(2);
  ixCountBytes.writeUInt16LE(compiled.compiledInstructions.length, 0);

  const ixChunks: Uint8Array[] = [];
  for (const ix of compiled.compiledInstructions) {
    const acctLenBytes = encodeShortVecLength(ix.accountKeyIndexes.length);
    const dataLenBytes = encodeShortVecLength(ix.data.length);
    ixChunks.push(
      Uint8Array.from([ix.programIdIndex]),
      acctLenBytes,
      Uint8Array.from(ix.accountKeyIndexes),
      dataLenBytes,
      ix.data
    );
  }

  const totalLen =
    sigCountBytes.length +
    emptySigs.length +
    headerBytes.length +
    keyCountBytes.length +
    staticKeys.length * 32 +
    blockhashBytes.length +
    ixCountBytes.length +
    ixChunks.reduce((sum, c) => sum + c.length, 0);

  if (totalLen > MAX_SOLANA_V1_TX_BYTES) {
    throw new RangeError(
      `Solana V1 transaction size ${totalLen} exceeds 4KB limit (${MAX_SOLANA_V1_TX_BYTES} bytes)`
    );
  }

  const out = new Uint8Array(totalLen);
  let offset = 0;
  const push = (chunk: Uint8Array) => {
    out.set(chunk, offset);
    offset += chunk.length;
  };
  push(sigCountBytes);
  push(emptySigs);
  push(headerBytes);
  push(keyCountBytes);
  for (const k of keyChunks) push(k);
  push(blockhashBytes);
  push(ixCountBytes);
  for (const c of ixChunks) push(c);

  return { bytes: out, signatureCount: sigCount, accountKeys: staticKeys };
}

/**
 * Computes a robust dynamic priority fee (microLamports / CU) from `getRecentPrioritizationFees`.
 */
export function computeDynamicPriorityFeeMicroLamports(
  samples: ReadonlyArray<{ slot: number; prioritizationFee: number }>,
  options: {
    percentile?: number;
    minMicroLamports?: number;
    maxMicroLamports?: number;
  } = {}
): number {
  const percentile = Math.min(99, Math.max(1, options.percentile ?? 75));
  const minFee = Math.max(0, Math.trunc(options.minMicroLamports ?? 1_000));
  const maxFee = Math.max(minFee, Math.trunc(options.maxMicroLamports ?? 500_000));

  const positiveFees = samples
    .map((s) => Number(s.prioritizationFee))
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);

  if (positiveFees.length === 0) {
    return minFee;
  }

  const rank = Math.min(
    positiveFees.length - 1,
    Math.max(0, Math.ceil((percentile / 100) * positiveFees.length) - 1)
  );
  const selected = Math.ceil(positiveFees[rank]);
  return Math.min(maxFee, Math.max(minFee, selected));
}

/**
 * Extracts all unique writable account PublicKeys across an ordered instruction batch.
 */
export function collectWritableAccounts(
  payer: PublicKey,
  instructions: ReadonlyArray<TransactionInstruction>
): PublicKey[] {
  const seen = new Map<string, PublicKey>();
  seen.set(payer.toBase58(), payer);
  for (const ix of instructions) {
    for (const meta of ix.keys) {
      if (meta.isWritable) {
        const key = meta.pubkey.toBase58();
        if (!seen.has(key)) {
          seen.set(key, meta.pubkey);
        }
      }
    }
  }
  return Array.from(seen.values());
}

/**
 * Probes whether the connected Solana cluster advertises SIMD-0385 V1 transaction support.
 */
async function detectClusterV1Support(
  connection: SolanaPtbRpcLike | Connection,
  explicitOverride?: boolean
): Promise<{ supported: boolean; reason?: string }> {
  if (typeof explicitOverride === 'boolean') {
    return explicitOverride
      ? { supported: true }
      : { supported: false, reason: 'explicitly_disabled_for_cluster' };
  }
  if (typeof connection.getVersion !== 'function') {
    return { supported: false, reason: 'rpc_version_probe_unavailable' };
  }
  try {
    const version = await connection.getVersion();
    const core = String(version?.['solana-core'] || '').trim();
    const match = core.match(/^(\d+)\.(\d+)/);
    if (!match) {
      return { supported: false, reason: `unrecognized_solana_core_version:${core || 'unknown'}` };
    }
    const major = Number(match[1]);
    const minor = Number(match[2]);
    // SIMD-0385 V1 transactions target Agave >= 3.1 + feature gate activation.
    // On current mainnet/devnet validators without simulateRawTransactionBase64 V1 support,
    // safely default to V0 + ALTs unless explicit V1 RPC capability is confirmed.
    if (major > 3 || (major === 3 && minor >= 1)) {
      if (typeof (connection as SolanaPtbRpcLike).simulateRawTransactionBase64 === 'function') {
        return { supported: true };
      }
      return {
        supported: false,
        reason: `cluster_agave_${core}_web3_v1_rpc_fallback_to_v0_alt`,
      };
    }
    return { supported: false, reason: `cluster_core_${core}_below_v1_threshold` };
  } catch {
    return { supported: false, reason: 'rpc_version_probe_failed' };
  }
}

interface InternalStepRecord {
  programId: PublicKey;
  accounts: AccountMeta[];
  data: Uint8Array;
  pipeConfig: PipeConfig | null;
}

/**
 * Fluent Sui-like Programmable Transaction Block (PTB) builder & cost optimizer for Solana.
 *
 * Example:
 * ```ts
 * const built = await new SolanaPtbBuilder({ authority })
 *   .addStep({ programId: dexProgram, accounts: swapAccounts, data: swapData })
 *   .addStep({ programId: SPL_TOKEN_PROGRAM_ID, accounts: transferAccounts, data: transferPlaceholder })
 *   .pipeBalanceDelta({ tokenAccount: intermediateAta, dataOffset: 1 })
 *   .build({ connection, payer, lookupTables });
 * ```
 */
export class SolanaPtbBuilder {
  readonly authority: PublicKey;
  readonly routerProgramId: PublicKey;
  readonly policyPda: PublicKey;

  private readonly steps: InternalStepRecord[] = [];
  private readonly remainingAccounts: AccountMeta[] = [];
  private readonly accountIndexByBase58 = new Map<string, number>();

  constructor(params: {
    authority: PublicKey | string;
    routerProgramId?: PublicKey | string;
  }) {
    this.authority = toPubkey(params.authority);
    this.routerProgramId = toPubkey(
      params.routerProgramId ?? DEFAULT_SOLANA_PTB_ROUTER_PROGRAM_ID
    );
    const [policyPda] = derivePtbPolicyPda(this.authority, this.routerProgramId);
    this.policyPda = policyPda;
  }

  get stepCount(): number {
    return this.steps.length;
  }

  get lastStepIndex(): number {
    return this.steps.length - 1;
  }

  /**
   * Registers an account into `remaining_accounts`, deduplicating by pubkey while escalating
   * `isSigner` / `isWritable` flags (never downgrading a previously registered writable/signer key).
   */
  private registerRemainingAccount(meta: {
    pubkey: PublicKey | string;
    isSigner: boolean;
    isWritable: boolean;
  }): number {
    const pubkey = toPubkey(meta.pubkey);
    const key = pubkey.toBase58();
    const existingIdx = this.accountIndexByBase58.get(key);
    if (existingIdx !== undefined) {
      const existing = this.remainingAccounts[existingIdx];
      existing.isSigner = existing.isSigner || Boolean(meta.isSigner);
      existing.isWritable = existing.isWritable || Boolean(meta.isWritable);
      return existingIdx;
    }
    const idx = this.remainingAccounts.length;
    if (idx > 255) {
      throw new RangeError('Solana PTB remaining_accounts cannot exceed 256 unique accounts');
    }
    this.remainingAccounts.push({
      pubkey,
      isSigner: Boolean(meta.isSigner),
      isWritable: Boolean(meta.isWritable),
    });
    this.accountIndexByBase58.set(key, idx);
    return idx;
  }

  /**
   * Adds an arbitrary program CPI step to this atomic PTB.
   */
  addStep(step: PtbStepInput): this {
    if (this.steps.length >= SOLANA_PTB_MAX_STEPS) {
      throw new RangeError(`Solana PTB cannot exceed ${SOLANA_PTB_MAX_STEPS} steps`);
    }
    const programId = toPubkey(step.programId);
    if (programId.equals(this.routerProgramId)) {
      throw new Error('Self-invocation of the PTB router program is disallowed');
    }
    const accounts: AccountMeta[] = step.accounts.map((a) => ({
      pubkey: toPubkey(a.pubkey),
      isSigner: Boolean(a.isSigner),
      isWritable: Boolean(a.isWritable),
    }));

    this.steps.push({
      programId,
      accounts,
      data: new Uint8Array(step.data),
      pipeConfig: step.pipeConfig ?? null,
    });
    return this;
  }

  /**
   * Convenience wrapper accepting a standard `@solana/web3.js` `TransactionInstruction`.
   */
  addInstruction(ix: TransactionInstruction): this {
    return this.addStep({
      programId: ix.programId,
      accounts: ix.keys,
      data: ix.data,
    });
  }

  /**
   * Adds an SPL Token `Transfer` step. Set `amount = 0n` when chaining `.pipeBalanceDelta(...)`
   * immediately afterward (`dataOffset = 1` overwrites the `u64` amount field at runtime).
   */
  addSplTransferStep(params: {
    source: PublicKey | string;
    destination: PublicKey | string;
    owner?: PublicKey | string;
    amount?: bigint | number;
    tokenProgramId?: PublicKey | string;
  }): this {
    const data = Buffer.alloc(9);
    data.writeUInt8(3, 0); // SPL Token Transfer opcode
    const bi = typeof params.amount === 'bigint' ? params.amount : BigInt(Math.trunc(params.amount ?? 0));
    data.writeBigUInt64LE(bi, 1);
    return this.addStep({
      programId: params.tokenProgramId ?? SPL_TOKEN_PROGRAM_ID,
      accounts: [
        { pubkey: params.source, isSigner: false, isWritable: true },
        { pubkey: params.destination, isSigner: false, isWritable: true },
        { pubkey: params.owner ?? this.authority, isSigner: true, isWritable: false },
      ],
      data,
    });
  }

  /**
   * Adds a native SystemProgram SOL `Transfer` step.
   */
  addSolTransferStep(params: {
    from?: PublicKey | string;
    to: PublicKey | string;
    lamports: bigint | number;
  }): this {
    const ix = SystemProgram.transfer({
      fromPubkey: toPubkey(params.from ?? this.authority),
      toPubkey: toPubkey(params.to),
      lamports: typeof params.lamports === 'bigint' ? params.lamports : Math.trunc(params.lamports),
    });
    return this.addInstruction(ix);
  }

  /**
   * Adds an SPL Memo attestation step inside the same atomic PTB.
   */
  addMemoStep(memo: string, signer?: PublicKey | string): this {
    return this.addStep({
      programId: SPL_MEMO_PROGRAM_ID,
      accounts: [{ pubkey: signer ?? this.authority, isSigner: true, isWritable: false }],
      data: Buffer.from(memo, 'utf8'),
    });
  }

  /**
   * Dynamically pipes `post_balance - pre_balance` of `tokenAccount` from the preceding step
   * into the little-endian `u64` at `dataOffset` of the target step (defaults to latest step).
   */
  pipeBalanceDelta(input: PipeBalanceDeltaInput): this;
  pipeBalanceDelta(
    tokenAccount: PublicKey | string,
    dataOffset: number,
    stepIndex?: number
  ): this;
  pipeBalanceDelta(
    arg1: PipeBalanceDeltaInput | PublicKey | string,
    arg2?: number,
    arg3?: number
  ): this {
    const normalized: PipeBalanceDeltaInput =
      typeof arg1 === 'object' && arg1 !== null && 'tokenAccount' in arg1
        ? arg1
        : { tokenAccount: arg1, dataOffset: arg2 ?? 1, stepIndex: arg3 };

    const targetIdx = normalized.stepIndex ?? this.steps.length - 1;
    if (targetIdx <= 0 || targetIdx >= this.steps.length) {
      throw new RangeError(
        `pipeBalanceDelta requires a valid dependent stepIndex >= 1 (got ${targetIdx})`
      );
    }
    const step = this.steps[targetIdx];
    if (normalized.dataOffset < 0 || normalized.dataOffset + 8 > step.data.length) {
      throw new RangeError(
        `BalanceDelta dataOffset=${normalized.dataOffset} + 8 exceeds step ${targetIdx} data length (${step.data.length})`
      );
    }

    const tokenAccountIndex = this.registerRemainingAccount({
      pubkey: normalized.tokenAccount,
      isSigner: false,
      isWritable: false,
    });

    step.pipeConfig = {
      kind: 'balance_delta',
      tokenAccountIndex,
      dataOffset: normalized.dataOffset,
    };
    return this;
  }

  /**
   * Dynamically pipes `length` bytes from `sol_get_return_data` emitted by the preceding step
   * into `dataOffset` of the target step (defaults to latest step).
   */
  pipeReturnData(input: PipeReturnDataInput): this;
  pipeReturnData(dataOffset: number, length: number, stepIndex?: number): this;
  pipeReturnData(
    arg1: PipeReturnDataInput | number,
    arg2?: number,
    arg3?: number
  ): this {
    const normalized: PipeReturnDataInput =
      typeof arg1 === 'object' && arg1 !== null
        ? arg1
        : { dataOffset: arg1, length: arg2 ?? 8, stepIndex: arg3 };

    const targetIdx = normalized.stepIndex ?? this.steps.length - 1;
    if (targetIdx <= 0 || targetIdx >= this.steps.length) {
      throw new RangeError(
        `pipeReturnData requires a valid dependent stepIndex >= 1 (got ${targetIdx})`
      );
    }
    if (normalized.length <= 0) {
      throw new RangeError('pipeReturnData length must be > 0');
    }
    const step = this.steps[targetIdx];
    if (normalized.dataOffset < 0 || normalized.dataOffset + normalized.length > step.data.length) {
      throw new RangeError(
        `ReturnData slice [${normalized.dataOffset}..${normalized.dataOffset + normalized.length}] exceeds step ${targetIdx} data length (${step.data.length})`
      );
    }

    step.pipeConfig = {
      kind: 'return_data',
      dataOffset: normalized.dataOffset,
      length: normalized.length,
    };
    return this;
  }

  /**
   * Compiles all steps + deduplicated `remaining_accounts` into a single `ExecutePtb` instruction.
   */
  compileRouterInstruction(): CompiledRouterInstruction {
    if (this.steps.length === 0) {
      throw new Error('Cannot compile an empty Solana PTB; call addStep() first');
    }

    // Preserve any BalanceDelta token accounts already registered, then register every step's
    // target program & accounts cleanly with deduplication.
    const encodedSteps: EncodedPtbStep[] = [];
    for (const step of this.steps) {
      const programIdIndex = this.registerRemainingAccount({
        pubkey: step.programId,
        isSigner: false,
        isWritable: false,
      });
      const accountIndices = step.accounts.map((acc) => this.registerRemainingAccount(acc));
      encodedSteps.push({
        programIdIndex,
        accountIndices,
        instructionData: step.data,
        pipeConfig: step.pipeConfig,
      });
    }

    const keys: AccountMeta[] = [
      { pubkey: this.authority, isSigner: true, isWritable: false },
      { pubkey: this.policyPda, isSigner: false, isWritable: false },
      ...this.remainingAccounts.map((m) => ({ ...m })),
    ];

    const data = encodeExecutePtbInstructionData(encodedSteps);
    const instruction = new TransactionInstruction({
      programId: this.routerProgramId,
      keys,
      data,
    });

    const writableAccounts = collectWritableAccounts(this.authority, [instruction]);

    return {
      instruction,
      policyPda: this.policyPda,
      routerProgramId: this.routerProgramId,
      remainingAccounts: this.remainingAccounts.map((m) => ({ ...m })),
      encodedSteps,
      writableAccounts,
    };
  }

  /**
   * Pre-broadcast PTB builder & cost optimizer:
   * 1. Runs `simulateTransaction` off-chain for free to catch reverts & measure exact `unitsConsumed`.
   * 2. Prepends `ComputeBudgetProgram.setComputeUnitLimit({ units: Math.ceil(unitsConsumed * 1.1) })`.
   * 3. Queries `getRecentPrioritizationFees` for all writable accounts in the batch and prepends
   *    `ComputeBudgetProgram.setComputeUnitPrice({ microLamports })`.
   * 4. Serializes as Solana V1 (4KB) where supported, falling back cleanly to V0 `VersionedTransaction` + ALTs.
   */
  async build(options: BuildSolanaPtbOptions): Promise<BuiltSolanaPtb> {
    const connection = options.connection;
    const payer = toPubkey(options.payer ?? this.authority);
    const lookupTables = options.lookupTables ?? [];
    const preInstructions = options.preInstructions ?? [];
    const postInstructions = options.postInstructions ?? [];
    const cuBufferMultiplier = options.cuBufferMultiplier ?? DEFAULT_CU_BUFFER_MULTIPLIER;
    const preferV1 = options.preferV1 !== false;

    const compiled = this.compileRouterInstruction();
    const coreInstructions = [...preInstructions, compiled.instruction, ...postInstructions];
    const recentBlockhash =
      options.recentBlockhash || (await connection.getLatestBlockhash('confirmed')).blockhash;

    // 1. Pre-broadcast dry-run simulation with max CU envelope so reverts fail fast off-chain for free.
    const simInstructions = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: MAX_SOLANA_COMPUTE_UNITS }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }),
      ...coreInstructions,
    ];

    let unitsConsumed = 0;
    let simLogs: string[] = [];

    const v1Support = preferV1
      ? await detectClusterV1Support(connection, options.clusterSupportsV1)
      : { supported: false, reason: 'v1_disabled_by_caller' };

    let useV1 = v1Support.supported;
    let v1FallbackReason = v1Support.reason;

    if (useV1 && typeof (connection as SolanaPtbRpcLike).simulateRawTransactionBase64 === 'function') {
      try {
        const simV1 = serializeUnsignedSolanaV1Transaction({
          payer,
          instructions: simInstructions,
          recentBlockhash,
        });
        const simRes = await (connection as SolanaPtbRpcLike).simulateRawTransactionBase64!(
          Buffer.from(simV1.bytes).toString('base64')
        );
        if (simRes.err) {
          throw new SolanaPtbSimulationError({
            err: simRes.err,
            logs: simRes.logs || [],
            unitsConsumed: simRes.unitsConsumed ?? 0,
          });
        }
        unitsConsumed = simRes.unitsConsumed ?? 0;
        simLogs = simRes.logs || [];
      } catch (err) {
        if (err instanceof SolanaPtbSimulationError) throw err;
        // Fallback cleanly to V0 + ALTs if RPC rejects V1 wire format.
        useV1 = false;
        v1FallbackReason = `v1_simulation_fallback_to_v0:${err instanceof Error ? err.message : String(err)}`;
      }
    }

    if (!useV1 || unitsConsumed === 0) {
      const simV0Message = new TransactionMessage({
        payerKey: payer,
        recentBlockhash,
        instructions: simInstructions,
      }).compileToV0Message(lookupTables);
      const simV0Tx = new VersionedTransaction(simV0Message);

      const simResp = await connection.simulateTransaction(simV0Tx, {
        sigVerify: false,
        replaceRecentBlockhash: true,
        commitment: 'processed',
      });

      const simVal = simResp.value;
      simLogs = simVal.logs || [];
      if (simVal.err) {
        throw new SolanaPtbSimulationError({
          err: simVal.err,
          logs: simLogs,
          unitsConsumed: simVal.unitsConsumed ?? 0,
        });
      }
      unitsConsumed = simVal.unitsConsumed ?? 150_000;
    }

    // 2. Compute exact CU limit: `ceil(unitsConsumed * 1.1)` bounded safely to Solana protocol bounds.
    const rawLimit = Math.ceil(unitsConsumed * cuBufferMultiplier);
    const computeUnitLimit = Math.min(
      MAX_SOLANA_COMPUTE_UNITS,
      Math.max(MIN_PTB_COMPUTE_UNITS, rawLimit)
    );

    // 3. Query dynamic priority fee estimate for every writable account locked by this batch.
    const writableAccounts = collectWritableAccounts(payer, coreInstructions);
    const lockedWritableAccounts = writableAccounts.slice(0, 128);
    let priorityFeeSamples: Array<{ slot: number; prioritizationFee: number }> = [];
    try {
      priorityFeeSamples = await connection.getRecentPrioritizationFees({
        lockedWritableAccounts,
      });
    } catch {
      priorityFeeSamples = [];
    }

    const priorityFeeMicroLamports = computeDynamicPriorityFeeMicroLamports(priorityFeeSamples, {
      percentile: options.priorityFeePercentile,
      minMicroLamports: options.minPriorityFeeMicroLamports,
      maxMicroLamports: options.maxPriorityFeeMicroLamports,
    });

    const estimatedPriorityFeeLamports = Math.ceil(
      (computeUnitLimit * priorityFeeMicroLamports) / 1_000_000
    );

    // 4. Assemble final compute-budget-optimized instruction sequence.
    const finalInstructions = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: computeUnitLimit }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priorityFeeMicroLamports }),
      ...coreInstructions,
    ];

    const pipedStepCount = compiled.encodedSteps.filter((s) => s.pipeConfig !== null).length;
    const simulation: SolanaPtbSimulationMetrics = {
      unitsConsumed,
      computeUnitLimit,
      cuBufferMultiplier,
      priorityFeeMicroLamports,
      estimatedPriorityFeeLamports,
      writableAccountsQueried: lockedWritableAccounts.length,
      logs: simLogs,
    };

    if (useV1) {
      const v1 = serializeUnsignedSolanaV1Transaction({
        payer,
        instructions: finalInstructions,
        recentBlockhash,
      });
      return {
        version: 'v1',
        transaction: null,
        serializedBytes: v1.bytes,
        serializedBase64: Buffer.from(v1.bytes).toString('base64'),
        wireByteLength: v1.bytes.length,
        maxWireBytes: MAX_SOLANA_V1_TX_BYTES,
        lookupTablesUsed: 0,
        recentBlockhash,
        routerProgramId: this.routerProgramId.toBase58(),
        policyPda: this.policyPda.toBase58(),
        stepCount: compiled.encodedSteps.length,
        pipedStepCount,
        writableAccountCount: writableAccounts.length,
        simulation,
        routerInstruction: compiled.instruction,
        encodedSteps: compiled.encodedSteps,
      };
    }

    // Fallback: V0 VersionedTransaction + Address Lookup Tables (ALTs)
    const finalV0Message = new TransactionMessage({
      payerKey: payer,
      recentBlockhash,
      instructions: finalInstructions,
    }).compileToV0Message(lookupTables);
    const finalV0Tx = new VersionedTransaction(finalV0Message);
    const serializedBytes = finalV0Tx.serialize();

    return {
      version: 'v0',
      ...(v1FallbackReason ? { v1FallbackReason } : {}),
      transaction: finalV0Tx,
      serializedBytes,
      serializedBase64: Buffer.from(serializedBytes).toString('base64'),
      wireByteLength: serializedBytes.length,
      maxWireBytes: MAX_SOLANA_V0_TX_BYTES,
      lookupTablesUsed: lookupTables.length,
      recentBlockhash,
      routerProgramId: this.routerProgramId.toBase58(),
      policyPda: this.policyPda.toBase58(),
      stepCount: compiled.encodedSteps.length,
      pipedStepCount,
      writableAccountCount: writableAccounts.length,
      simulation,
      routerInstruction: compiled.instruction,
      encodedSteps: compiled.encodedSteps,
    };
  }
}

/**
 * Factory mirroring Sui's `new Transaction()` / PTB builder ergonomics.
 */
export function createSolanaPtb(params: {
  authority: PublicKey | string;
  routerProgramId?: PublicKey | string;
}): SolanaPtbBuilder {
  return new SolanaPtbBuilder(params);
}
