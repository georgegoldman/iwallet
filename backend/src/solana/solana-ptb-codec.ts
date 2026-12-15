import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';
import {
  SOLANA_PTB_ROUTER_PROGRAM_ID,
  SPL_MEMO_PROGRAM_ID,
  SPL_TOKEN_2022_PROGRAM_ID,
  SPL_TOKEN_PROGRAM_ID,
  getSolanaPtbRouterProgramId,
  parseOptionalSolanaPublicKey,
  requireSolanaPtbRouterProgramId,
} from '../utils/constants.js';

export {
  SOLANA_PTB_ROUTER_PROGRAM_ID,
  SPL_MEMO_PROGRAM_ID,
  SPL_TOKEN_2022_PROGRAM_ID,
  SPL_TOKEN_PROGRAM_ID,
  getSolanaPtbRouterProgramId,
  parseOptionalSolanaPublicKey,
  requireSolanaPtbRouterProgramId,
};

/**
 * PDA seed prefix matching `solana-ptb-protocol/router/src/state.rs`.
 */
export const SOLANA_PTB_POLICY_SEED = 'ptb_policy';

/**
 * 8-byte PolicyConfig magic header matching `router/src/state.rs`.
 */
export const SOLANA_PTB_POLICY_MAGIC = 'IWPTBP01';

export const SOLANA_PTB_POLICY_VERSION = 1;
export const SOLANA_PTB_POLICY_LEN = 564;
export const SOLANA_PTB_MAX_WHITELISTED_PROGRAMS = 16;
export const SOLANA_PTB_MAX_STEPS = 16;
export const SOLANA_PTB_MAX_STEP_ACCOUNTS = 64;
export const SOLANA_PTB_MAX_STEP_DATA_LEN = 3_800;

/**
 * Default Solana PTB Router program ID resolved from `.env` (`SOLANA_PTB_ROUTER_PROGRAM_ID`) via `utils/constants.ts`.
 * `null` when unset so importing the codec never crashes startup.
 */
export const DEFAULT_SOLANA_PTB_ROUTER_PROGRAM_ID: PublicKey | null =
  SOLANA_PTB_ROUTER_PROGRAM_ID;

/**
 * Router instruction discriminators matching `router/src/instruction.rs`.
 */
export const PTB_IX_DISCRIMINATOR = {
  INIT_POLICY: 0,
  UPDATE_POLICY: 1,
  EXECUTE_PTB: 2,
} as const;

/**
 * PipeConfig wire tags matching `router/src/instruction.rs`.
 */
export const PTB_PIPE_TAG = {
  NONE: 0,
  BALANCE_DELTA: 1,
  RETURN_DATA: 2,
} as const;

/**
 * Deterministic router error catalog mirroring `router/src/error.rs` (`0x6000..=0x6014`).
 */
export const SOLANA_PTB_ERROR_CODES: Record<number, { name: string; description: string }> = {
  0x6000: { name: 'InvalidInstruction', description: 'Malformed or truncated router instruction payload' },
  0x6001: { name: 'InvalidPolicyPda', description: 'PolicyConfig PDA does not match [b"ptb_policy", authority]' },
  0x6002: { name: 'PolicyAlreadyInitialized', description: 'PolicyConfig PDA is already initialized' },
  0x6003: { name: 'InvalidPolicyAccount', description: 'Invalid PolicyConfig account owner, length, or magic header' },
  0x6004: { name: 'PolicyPaused', description: 'PTB execution blocked: PolicyConfig is currently paused' },
  0x6005: { name: 'Unauthorized', description: 'Missing or mismatched authority signature' },
  0x6006: { name: 'ProgramNotWhitelisted', description: 'Step targets a program ID not whitelisted in PolicyConfig' },
  0x6007: { name: 'ProgramNotExecutable', description: 'Target program account is not executable' },
  0x6008: { name: 'SelfInvocationNotAllowed', description: 'Re-entrant self-CPI to the PTB router is forbidden' },
  0x6009: { name: 'SpendCapExceeded', description: 'Piped delta or cumulative authority outflow exceeded max_spend_cap' },
  0x600a: { name: 'InvalidAccountIndex', description: 'Step references an out-of-bounds remaining_accounts index' },
  0x600b: { name: 'InvalidPipeConfig', description: 'Invalid PipeConfig (e.g. step 0 pipe or zero-length return data)' },
  0x600c: { name: 'InvalidTokenAccount', description: 'BalanceDelta target is not a valid SPL Token or Token-2022 account' },
  0x600d: { name: 'BalanceDeltaUnderflow', description: 'Post-step SPL token balance was lower than pre-step snapshot' },
  0x600e: { name: 'ReturnDataMissing', description: 'Previous step did not emit sufficient sol_set_return_data bytes' },
  0x600f: { name: 'PipeOffsetOutOfBounds', description: 'data_offset + patch length exceeds step instruction_data length' },
  0x6010: { name: 'TooManySteps', description: 'PTB exceeds maximum of 16 sequential steps' },
  0x6011: { name: 'TooManyWhitelistedPrograms', description: 'Policy exceeds maximum of 16 whitelisted programs' },
  0x6012: { name: 'TooManyStepAccounts', description: 'Step exceeds maximum of 64 forwarded accounts' },
  0x6013: { name: 'InstructionDataTooLarge', description: 'Step instruction_data exceeds 3,800 byte limit' },
  0x6014: { name: 'InvalidSystemProgram', description: 'Expected System Program (11111111111111111111111111111111)' },
};

export type PipeConfig =
  | {
      kind: 'balance_delta';
      tokenAccountIndex: number;
      dataOffset: number;
    }
  | {
      kind: 'return_data';
      dataOffset: number;
      length: number;
    };

export interface EncodedPtbStep {
  programIdIndex: number;
  accountIndices: number[];
  instructionData: Uint8Array;
  pipeConfig: PipeConfig | null;
}

export interface DecodedPolicyConfig {
  version: number;
  bump: number;
  paused: boolean;
  authority: string;
  maxSpendCap: bigint;
  whitelistedPrograms: string[];
}

function toPublicKey(input: PublicKey | string): PublicKey {
  return input instanceof PublicKey ? input : new PublicKey(input);
}

function writeU64LE(buf: Buffer, value: bigint | number, offset: number): void {
  const bi = typeof value === 'bigint' ? value : BigInt(Math.trunc(value));
  if (bi < 0n || bi > 0xffff_ffff_ffff_ffffn) {
    throw new RangeError(`u64 out of range: ${bi.toString()}`);
  }
  buf.writeBigUInt64LE(bi, offset);
}

/**
 * Derives the deterministic PolicyConfig PDA `[b"ptb_policy", authority]`.
 */
export function derivePtbPolicyPda(
  authority: PublicKey | string,
  routerProgramId?: PublicKey | string
): [PublicKey, number] {
  const authPk = toPublicKey(authority);
  const progPk = requireSolanaPtbRouterProgramId(routerProgramId);
  return PublicKey.findProgramAddressSync(
    [Buffer.from(SOLANA_PTB_POLICY_SEED, 'utf8'), authPk.toBuffer()],
    progPk
  );
}

/**
 * Encodes `RouterInstruction::InitPolicy` (byte-for-byte identical to Rust `router/src/instruction.rs`).
 */
export function encodeInitPolicyInstructionData(params: {
  maxSpendCap: bigint | number;
  whitelistedPrograms: ReadonlyArray<PublicKey | string>;
}): Buffer {
  if (params.whitelistedPrograms.length > SOLANA_PTB_MAX_WHITELISTED_PROGRAMS) {
    throw new RangeError(
      `whitelistedPrograms cannot exceed ${SOLANA_PTB_MAX_WHITELISTED_PROGRAMS}`
    );
  }
  const totalLen = 1 + 8 + 1 + params.whitelistedPrograms.length * 32;
  const buf = Buffer.alloc(totalLen);
  buf.writeUInt8(PTB_IX_DISCRIMINATOR.INIT_POLICY, 0);
  writeU64LE(buf, params.maxSpendCap, 1);
  buf.writeUInt8(params.whitelistedPrograms.length, 9);
  let offset = 10;
  for (const prog of params.whitelistedPrograms) {
    toPublicKey(prog).toBuffer().copy(buf, offset);
    offset += 32;
  }
  return buf;
}

/**
 * Encodes `RouterInstruction::UpdatePolicy` (byte-for-byte identical to Rust `router/src/instruction.rs`).
 */
export function encodeUpdatePolicyInstructionData(params: {
  paused: boolean;
  maxSpendCap: bigint | number;
  whitelistedPrograms: ReadonlyArray<PublicKey | string>;
}): Buffer {
  if (params.whitelistedPrograms.length > SOLANA_PTB_MAX_WHITELISTED_PROGRAMS) {
    throw new RangeError(
      `whitelistedPrograms cannot exceed ${SOLANA_PTB_MAX_WHITELISTED_PROGRAMS}`
    );
  }
  const totalLen = 1 + 1 + 8 + 1 + params.whitelistedPrograms.length * 32;
  const buf = Buffer.alloc(totalLen);
  buf.writeUInt8(PTB_IX_DISCRIMINATOR.UPDATE_POLICY, 0);
  buf.writeUInt8(params.paused ? 1 : 0, 1);
  writeU64LE(buf, params.maxSpendCap, 2);
  buf.writeUInt8(params.whitelistedPrograms.length, 10);
  let offset = 11;
  for (const prog of params.whitelistedPrograms) {
    toPublicKey(prog).toBuffer().copy(buf, offset);
    offset += 32;
  }
  return buf;
}

/**
 * Encodes `RouterInstruction::ExecutePtb` (byte-for-byte identical to Rust `router/src/instruction.rs`).
 */
export function encodeExecutePtbInstructionData(steps: ReadonlyArray<EncodedPtbStep>): Buffer {
  if (steps.length === 0) {
    throw new Error('ExecutePtb requires at least 1 step');
  }
  if (steps.length > SOLANA_PTB_MAX_STEPS) {
    throw new RangeError(`ExecutePtb supports at most ${SOLANA_PTB_MAX_STEPS} steps`);
  }

  const chunks: Buffer[] = [Buffer.from([PTB_IX_DISCRIMINATOR.EXECUTE_PTB, steps.length])];

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (step.programIdIndex < 0 || step.programIdIndex > 255) {
      throw new RangeError(`Step ${i} programIdIndex out of u8 range`);
    }
    if (step.accountIndices.length > SOLANA_PTB_MAX_STEP_ACCOUNTS) {
      throw new RangeError(`Step ${i} exceeds max ${SOLANA_PTB_MAX_STEP_ACCOUNTS} accounts`);
    }
    if (step.instructionData.length > SOLANA_PTB_MAX_STEP_DATA_LEN) {
      throw new RangeError(
        `Step ${i} instructionData exceeds max ${SOLANA_PTB_MAX_STEP_DATA_LEN} bytes`
      );
    }

    const header = Buffer.alloc(2 + step.accountIndices.length + 2);
    header.writeUInt8(step.programIdIndex, 0);
    header.writeUInt8(step.accountIndices.length, 1);
    for (let j = 0; j < step.accountIndices.length; j++) {
      const idx = step.accountIndices[j];
      if (idx < 0 || idx > 255) {
        throw new RangeError(`Step ${i} accountIndices[${j}] out of u8 range`);
      }
      header.writeUInt8(idx, 2 + j);
    }
    header.writeUInt16LE(step.instructionData.length, 2 + step.accountIndices.length);
    chunks.push(header);
    chunks.push(Buffer.from(step.instructionData));

    if (!step.pipeConfig) {
      chunks.push(Buffer.from([PTB_PIPE_TAG.NONE]));
    } else if (step.pipeConfig.kind === 'balance_delta') {
      const pipeBuf = Buffer.alloc(4);
      pipeBuf.writeUInt8(PTB_PIPE_TAG.BALANCE_DELTA, 0);
      pipeBuf.writeUInt8(step.pipeConfig.tokenAccountIndex, 1);
      pipeBuf.writeUInt16LE(step.pipeConfig.dataOffset, 2);
      chunks.push(pipeBuf);
    } else if (step.pipeConfig.kind === 'return_data') {
      const pipeBuf = Buffer.alloc(5);
      pipeBuf.writeUInt8(PTB_PIPE_TAG.RETURN_DATA, 0);
      pipeBuf.writeUInt16LE(step.pipeConfig.dataOffset, 1);
      pipeBuf.writeUInt16LE(step.pipeConfig.length, 3);
      chunks.push(pipeBuf);
    } else {
      throw new Error(`Unsupported pipeConfig on step ${i}`);
    }
  }

  return Buffer.concat(chunks);
}

/**
 * Decodes `RouterInstruction::ExecutePtb` wire bytes (useful for inspection & round-trip verification).
 */
export function decodeExecutePtbInstructionData(raw: Uint8Array): EncodedPtbStep[] {
  const buf = Buffer.from(raw);
  let pos = 0;
  const need = (n: number) => {
    if (pos + n > buf.length) throw new Error('Unexpected EOF decoding ExecutePtb');
  };
  need(2);
  const disc = buf.readUInt8(pos++);
  if (disc !== PTB_IX_DISCRIMINATOR.EXECUTE_PTB) {
    throw new Error(`Expected ExecutePtb discriminator 2, got ${disc}`);
  }
  const stepCount = buf.readUInt8(pos++);
  const steps: EncodedPtbStep[] = [];

  for (let i = 0; i < stepCount; i++) {
    need(2);
    const programIdIndex = buf.readUInt8(pos++);
    const acctLen = buf.readUInt8(pos++);
    need(acctLen + 2);
    const accountIndices: number[] = [];
    for (let j = 0; j < acctLen; j++) {
      accountIndices.push(buf.readUInt8(pos++));
    }
    const dataLen = buf.readUInt16LE(pos);
    pos += 2;
    need(dataLen + 1);
    const instructionData = new Uint8Array(buf.subarray(pos, pos + dataLen));
    pos += dataLen;
    const pipeTag = buf.readUInt8(pos++);

    let pipeConfig: PipeConfig | null = null;
    if (pipeTag === PTB_PIPE_TAG.BALANCE_DELTA) {
      need(3);
      const tokenAccountIndex = buf.readUInt8(pos++);
      const dataOffset = buf.readUInt16LE(pos);
      pos += 2;
      pipeConfig = { kind: 'balance_delta', tokenAccountIndex, dataOffset };
    } else if (pipeTag === PTB_PIPE_TAG.RETURN_DATA) {
      need(4);
      const dataOffset = buf.readUInt16LE(pos);
      pos += 2;
      const length = buf.readUInt16LE(pos);
      pos += 2;
      pipeConfig = { kind: 'return_data', dataOffset, length };
    } else if (pipeTag !== PTB_PIPE_TAG.NONE) {
      throw new Error(`Invalid pipeTag ${pipeTag}`);
    }

    steps.push({ programIdIndex, accountIndices, instructionData, pipeConfig });
  }

  if (pos !== buf.length) {
    throw new Error(`Trailing ${buf.length - pos} bytes in ExecutePtb payload`);
  }
  return steps;
}

/**
 * Decodes an on-chain 564-byte `PolicyConfig` PDA account buffer.
 */
export function decodePolicyConfig(raw: Uint8Array): DecodedPolicyConfig {
  const buf = Buffer.from(raw);
  if (buf.length < SOLANA_PTB_POLICY_LEN) {
    throw new Error(`PolicyConfig buffer too small: ${buf.length} < ${SOLANA_PTB_POLICY_LEN}`);
  }
  const magic = buf.subarray(0, 8).toString('utf8');
  if (magic !== SOLANA_PTB_POLICY_MAGIC) {
    throw new Error(`Invalid PolicyConfig magic: "${magic}"`);
  }
  const version = buf.readUInt8(8);
  const bump = buf.readUInt8(9);
  const paused = buf.readUInt8(10) === 1;
  const whitelistedCount = buf.readUInt8(11);
  if (whitelistedCount > SOLANA_PTB_MAX_WHITELISTED_PROGRAMS) {
    throw new Error(`Corrupt PolicyConfig whitelistedCount: ${whitelistedCount}`);
  }
  const authority = new PublicKey(buf.subarray(12, 44)).toBase58();
  const maxSpendCap = buf.readBigUInt64LE(44);
  const whitelistedPrograms: string[] = [];
  let offset = 52;
  for (let i = 0; i < whitelistedCount; i++) {
    whitelistedPrograms.push(new PublicKey(buf.subarray(offset, offset + 32)).toBase58());
    offset += 32;
  }
  return {
    version,
    bump,
    paused,
    authority,
    maxSpendCap,
    whitelistedPrograms,
  };
}

/**
 * Resolves a custom Pinocchio PTB Router error code (`0x6000..=0x6014`) to its name and explanation.
 */
export function decodePtbCustomError(
  code: number
): { code: number; hex: string; name: string; description: string } | null {
  const entry = SOLANA_PTB_ERROR_CODES[code];
  if (!entry) return null;
  return {
    code,
    hex: `0x${code.toString(16)}`,
    name: entry.name,
    description: entry.description,
  };
}

/**
 * Extracts a custom program error code from a Solana `TransactionError` object if present.
 */
export function extractCustomErrorCodeFromTxErr(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const ixErr = (err as { InstructionError?: unknown }).InstructionError;
  if (!Array.isArray(ixErr) || ixErr.length < 2) return null;
  const detail = ixErr[1];
  if (detail && typeof detail === 'object' && 'Custom' in detail) {
    const code = Number((detail as { Custom: unknown }).Custom);
    return Number.isFinite(code) ? code : null;
  }
  return null;
}

/**
 * Builds a ready-to-sign `InitPolicy` `TransactionInstruction`.
 * When `payer` is supplied and distinct from `authority`, emits the 4-account gas-sponsored layout
 * (`[payer(signer, writable), authority(signer), policyPda(writable), systemProgram]`) so a 0-SOL
 * user authority can initialize its on-chain PolicyConfig PDA with relayer-sponsored rent.
 */
export function buildInitPolicyInstruction(params: {
  authority: PublicKey | string;
  payer?: PublicKey | string;
  maxSpendCap: bigint | number;
  whitelistedPrograms: ReadonlyArray<PublicKey | string>;
  routerProgramId?: PublicKey | string;
}): TransactionInstruction {
  const authority = toPublicKey(params.authority);
  const payer = params.payer ? toPublicKey(params.payer) : authority;
  const routerProgramId = requireSolanaPtbRouterProgramId(params.routerProgramId);
  const [policyPda] = derivePtbPolicyPda(authority, routerProgramId);
  const isSponsored = !payer.equals(authority);
  return new TransactionInstruction({
    programId: routerProgramId,
    keys: isSponsored
      ? [
          { pubkey: payer, isSigner: true, isWritable: true },
          { pubkey: authority, isSigner: true, isWritable: false },
          { pubkey: policyPda, isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ]
      : [
          { pubkey: authority, isSigner: true, isWritable: true },
          { pubkey: policyPda, isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
    data: encodeInitPolicyInstructionData({
      maxSpendCap: params.maxSpendCap,
      whitelistedPrograms: params.whitelistedPrograms,
    }),
  });
}

/**
 * Builds a ready-to-sign `UpdatePolicy` `TransactionInstruction`.
 */
export function buildUpdatePolicyInstruction(params: {
  authority: PublicKey | string;
  paused: boolean;
  maxSpendCap: bigint | number;
  whitelistedPrograms: ReadonlyArray<PublicKey | string>;
  routerProgramId?: PublicKey | string;
}): TransactionInstruction {
  const authority = toPublicKey(params.authority);
  const routerProgramId = requireSolanaPtbRouterProgramId(params.routerProgramId);
  const [policyPda] = derivePtbPolicyPda(authority, routerProgramId);
  return new TransactionInstruction({
    programId: routerProgramId,
    keys: [
      { pubkey: authority, isSigner: true, isWritable: false },
      { pubkey: policyPda, isSigner: false, isWritable: true },
    ],
    data: encodeUpdatePolicyInstructionData({
      paused: params.paused,
      maxSpendCap: params.maxSpendCap,
      whitelistedPrograms: params.whitelistedPrograms,
    }),
  });
}
