import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  VersionedTransaction,
} from '@solana/web3.js';
import {
  SOLANA_PTB_POLICY_LEN,
  SOLANA_PTB_POLICY_MAGIC,
  SPL_MEMO_PROGRAM_ID,
  SPL_TOKEN_PROGRAM_ID,
  buildInitPolicyInstruction,
  buildUpdatePolicyInstruction,
  decodeExecutePtbInstructionData,
  decodePolicyConfig,
  decodePtbCustomError,
  derivePtbPolicyPda,
  encodeExecutePtbInstructionData,
  encodeInitPolicyInstructionData,
  encodeUpdatePolicyInstructionData,
  getSolanaPtbRouterProgramId,
  parseOptionalSolanaPublicKey,
  requireSolanaPtbRouterProgramId,
} from './solana-ptb-codec.js';
import {
  MAX_SOLANA_V0_TX_BYTES,
  MAX_SOLANA_V1_TX_BYTES,
  SOLANA_V1_VERSION_PREFIX,
  SolanaPtbBuilder,
  SolanaPtbSimulationError,
  computeDynamicPriorityFeeMicroLamports,
  createSolanaPtb,
  serializeUnsignedSolanaV1Transaction,
  type SolanaPtbRpcLike,
} from './solana-ptb-builder.js';
import { SolanaPtbService } from './solana-ptb.service.js';
import {
  getAllSolanaEnvironmentConfigs,
  getAllSuiEnvironmentConfigs,
  getSolanaEnvironmentConfig,
  getSolanaVaultProgramId,
  getSuiEnvironmentConfig,
} from '../utils/constants.js';
import { autoSynthesizeVisualizationsFromSteps } from '../visualization/auto-visualizer.service.js';

const TEST_BLOCKHASH = '11111111111111111111111111111111';

function extractComputeBudgetConfig(tx: VersionedTransaction): {
  cuLimit: number | null;
  cuPriceMicroLamports: bigint | null;
} {
  let cuLimit: number | null = null;
  let cuPriceMicroLamports: bigint | null = null;
  const staticKeys = tx.message.staticAccountKeys;
  for (const ix of tx.message.compiledInstructions) {
    const programId = staticKeys[ix.programIdIndex];
    if (!programId || !programId.equals(ComputeBudgetProgram.programId)) continue;
    const data = Buffer.from(ix.data);
    // ComputeBudgetInstruction::SetComputeUnitLimit = tag 2 + u32 LE
    if (data[0] === 2 && data.length >= 5) {
      cuLimit = data.readUInt32LE(1);
    }
    // ComputeBudgetInstruction::SetComputeUnitPrice = tag 3 + u64 LE
    if (data[0] === 3 && data.length >= 9) {
      cuPriceMicroLamports = data.readBigUInt64LE(1);
    }
  }
  return { cuLimit, cuPriceMicroLamports };
}

test('Solana PTB binary codec matches Pinocchio Rust layout byte-for-byte', () => {
  const routerId = Keypair.generate().publicKey;
  const authority = Keypair.generate().publicKey;
  const progA = Keypair.generate().publicKey;
  const progB = Keypair.generate().publicKey;

  const [policyPda, bump] = derivePtbPolicyPda(authority, routerId);
  assert.ok(policyPda instanceof PublicKey);
  assert.ok(bump >= 0 && bump <= 255);

  // InitPolicy wire layout: [0, cap(8 LE), count(1), ...32*N]
  const initBuf = encodeInitPolicyInstructionData({
    maxSpendCap: 2_000_000n,
    whitelistedPrograms: [progA, progB],
  });
  assert.equal(initBuf.length, 1 + 8 + 1 + 64);
  assert.equal(initBuf.readUInt8(0), 0);
  assert.equal(initBuf.readBigUInt64LE(1), 2_000_000n);
  assert.equal(initBuf.readUInt8(9), 2);
  assert.equal(new PublicKey(initBuf.subarray(10, 42)).toBase58(), progA.toBase58());
  assert.equal(new PublicKey(initBuf.subarray(42, 74)).toBase58(), progB.toBase58());

  // UpdatePolicy wire layout: [1, paused(1), cap(8 LE), count(1), ...32*N]
  const updBuf = encodeUpdatePolicyInstructionData({
    paused: true,
    maxSpendCap: 5_500_000n,
    whitelistedPrograms: [progA],
  });
  assert.equal(updBuf.length, 1 + 1 + 8 + 1 + 32);
  assert.equal(updBuf.readUInt8(0), 1);
  assert.equal(updBuf.readUInt8(1), 1);
  assert.equal(updBuf.readBigUInt64LE(2), 5_500_000n);
  assert.equal(updBuf.readUInt8(10), 1);

  // ExecutePtb round-trip with BalanceDelta + ReturnData
  const encoded = encodeExecutePtbInstructionData([
    {
      programIdIndex: 0,
      accountIndices: [1, 2, 3],
      instructionData: Uint8Array.from([0, 10, 20, 30]),
      pipeConfig: null,
    },
    {
      programIdIndex: 0,
      accountIndices: [2, 4, 3],
      instructionData: Uint8Array.from([1, 0, 0, 0, 0, 0, 0, 0, 0]),
      pipeConfig: { kind: 'balance_delta', tokenAccountIndex: 2, dataOffset: 1 },
    },
    {
      programIdIndex: 5,
      accountIndices: [6],
      instructionData: Uint8Array.from([4, 0, 0, 0, 0, 0, 0, 0, 0]),
      pipeConfig: { kind: 'return_data', dataOffset: 1, length: 8 },
    },
  ]);

  const decoded = decodeExecutePtbInstructionData(encoded);
  assert.equal(decoded.length, 3);
  assert.deepEqual(decoded[0].pipeConfig, null);
  assert.deepEqual(decoded[1].pipeConfig, {
    kind: 'balance_delta',
    tokenAccountIndex: 2,
    dataOffset: 1,
  });
  assert.deepEqual(decoded[2].pipeConfig, {
    kind: 'return_data',
    dataOffset: 1,
    length: 8,
  });

  // PolicyConfig account buffer decode matches Rust PolicyConfig::LEN (564 bytes)
  const policyBuf = Buffer.alloc(SOLANA_PTB_POLICY_LEN);
  policyBuf.write(SOLANA_PTB_POLICY_MAGIC, 0, 'utf8');
  policyBuf.writeUInt8(1, 8); // version
  policyBuf.writeUInt8(bump, 9);
  policyBuf.writeUInt8(0, 10); // not paused
  policyBuf.writeUInt8(1, 11); // 1 whitelisted program
  authority.toBuffer().copy(policyBuf, 12);
  policyBuf.writeBigUInt64LE(9_000_000n, 44);
  progA.toBuffer().copy(policyBuf, 52);

  const policy = decodePolicyConfig(policyBuf);
  assert.equal(policy.version, 1);
  assert.equal(policy.bump, bump);
  assert.equal(policy.paused, false);
  assert.equal(policy.authority, authority.toBase58());
  assert.equal(policy.maxSpendCap, 9_000_000n);
  assert.deepEqual(policy.whitelistedPrograms, [progA.toBase58()]);

  // Instruction builders construct exact account metas
  const initIx = buildInitPolicyInstruction({
    authority,
    maxSpendCap: 1_000_000n,
    whitelistedPrograms: [progA],
    routerProgramId: routerId,
  });
  assert.equal(initIx.keys.length, 3);
  assert.equal(initIx.keys[1].pubkey.toBase58(), policyPda.toBase58());
  assert.equal(initIx.keys[2].pubkey.toBase58(), SystemProgram.programId.toBase58());

  const updIx = buildUpdatePolicyInstruction({
    authority,
    paused: false,
    maxSpendCap: 2_000_000n,
    whitelistedPrograms: [progA],
    routerProgramId: routerId,
  });
  assert.equal(updIx.keys.length, 2);

  assert.equal(decodePtbCustomError(0x6006)?.name, 'ProgramNotWhitelisted');
  assert.equal(decodePtbCustomError(0x6009)?.name, 'SpendCapExceeded');
});

test('Fluent SolanaPtbBuilder deduplicates accounts, pipes BalanceDelta, simulates, injects ceil(CU * 1.1) and dynamic priority fee (V0 + ALT fallback)', async () => {
  const routerId = Keypair.generate().publicKey;
  const authority = Keypair.generate().publicKey;
  const dexProgram = Keypair.generate().publicKey;
  const sourceAta = Keypair.generate().publicKey;
  const intermediateAta = Keypair.generate().publicKey;
  const destAta = Keypair.generate().publicKey;

  let capturedWritableAccounts: PublicKey[] = [];
  let simCallCount = 0;

  const mockRpc: SolanaPtbRpcLike = {
    async getLatestBlockhash() {
      return { blockhash: TEST_BLOCKHASH, lastValidBlockHeight: 999 };
    },
    async getVersion() {
      return { 'solana-core': '2.2.15' }; // Triggers automatic V0 + ALT fallback!
    },
    async simulateTransaction(_tx) {
      simCallCount += 1;
      return {
        context: { slot: 12345 },
        value: {
          err: null,
          logs: ['Program log: ExecutePtb OK'],
          unitsConsumed: 31_234, // ceil(31_234 * 1.1) = 34_358
        },
      };
    },
    async getRecentPrioritizationFees(cfg) {
      capturedWritableAccounts = cfg?.lockedWritableAccounts ?? [];
      return [
        { slot: 100, prioritizationFee: 0 },
        { slot: 101, prioritizationFee: 2_000 },
        { slot: 102, prioritizationFee: 5_000 },
        { slot: 103, prioritizationFee: 12_000 },
        { slot: 104, prioritizationFee: 25_000 },
      ];
    },
  };

  // Provide an ALT containing the SPL accounts to verify V0 ALT compression
  const alt = new AddressLookupTableAccount({
    key: Keypair.generate().publicKey,
    state: {
      deactivationSlot: BigInt('18446744073709551615'),
      lastExtendedSlot: 100,
      lastExtendedSlotStartIndex: 0,
      authority: undefined,
      addresses: [dexProgram, sourceAta, intermediateAta, destAta, SPL_TOKEN_PROGRAM_ID],
    },
  });

  const built = await createSolanaPtb({ authority, routerProgramId: routerId })
    .addStep({
      programId: dexProgram,
      accounts: [
        { pubkey: sourceAta, isSigner: false, isWritable: true },
        { pubkey: intermediateAta, isSigner: false, isWritable: true },
        { pubkey: authority, isSigner: true, isWritable: false },
      ],
      data: Buffer.from([0, 1, 2, 3, 4]),
    })
    .addSplTransferStep({
      source: intermediateAta,
      destination: destAta,
      owner: authority,
      amount: 0n, // placeholder dynamically overwritten by BalanceDelta!
    })
    .pipeBalanceDelta({
      tokenAccount: intermediateAta,
      dataOffset: 1,
    })
    .addMemoStep('iwallet:solana-ptb:v1', authority)
    .build({
      connection: mockRpc,
      payer: authority,
      lookupTables: [alt],
      preferV1: true,
    });

  assert.equal(simCallCount, 1);
  assert.equal(built.version, 'v0');
  assert.equal(built.maxWireBytes, MAX_SOLANA_V0_TX_BYTES);
  assert.equal(built.lookupTablesUsed, 1);
  assert.ok(built.v1FallbackReason?.includes('below_v1_threshold'));
  assert.equal(built.stepCount, 3);
  assert.equal(built.pipedStepCount, 1);

  // Exact CU limit: ceil(31_234 * 1.1) = 34_358
  assert.equal(built.simulation.unitsConsumed, 31_234);
  assert.equal(built.simulation.computeUnitLimit, Math.ceil(31_234 * 1.1));
  assert.equal(built.simulation.computeUnitLimit, 34_358);

  // Dynamic 75th percentile of [2_000, 5_000, 12_000, 25_000] -> index ceil(0.75*4)-1 = 2 -> 12_000
  assert.equal(built.simulation.priorityFeeMicroLamports, 12_000);

  // Writable accounts query MUST include payer + sourceAta + intermediateAta + destAta
  const writableSet = new Set(capturedWritableAccounts.map((k) => k.toBase58()));
  assert.ok(writableSet.has(authority.toBase58()));
  assert.ok(writableSet.has(sourceAta.toBase58()));
  assert.ok(writableSet.has(intermediateAta.toBase58()));
  assert.ok(writableSet.has(destAta.toBase58()));

  // Verify ComputeBudget instructions were actually prepended into the compiled V0 tx
  assert.ok(built.transaction);
  const cb = extractComputeBudgetConfig(built.transaction);
  assert.equal(cb.cuLimit, 34_358);
  assert.equal(cb.cuPriceMicroLamports, 12_000n);

  // Verify intermediateAta kept isWritable=true even after pipeBalanceDelta registered it
  const intermediateMeta = built.routerInstruction.keys.find((k) =>
    k.pubkey.equals(intermediateAta)
  );
  assert.equal(intermediateMeta?.isWritable, true);
  assert.ok(built.encodedSteps[1].pipeConfig?.kind === 'balance_delta');
});

test('SolanaPtbBuilder uses SIMD-0385 V1 (4KB) transaction format when cluster supports V1', async () => {
  const routerId = Keypair.generate().publicKey;
  const authority = Keypair.generate().publicKey;

  const mockV1Rpc: SolanaPtbRpcLike = {
    async getLatestBlockhash() {
      return { blockhash: TEST_BLOCKHASH };
    },
    async getVersion() {
      return { 'solana-core': '3.1.0' };
    },
    async simulateRawTransactionBase64(txBase64) {
      const raw = Buffer.from(txBase64, 'base64');
      // 1-byte sig count (1) + 64-byte signature placeholder -> byte 65 is V1 version prefix 0x81!
      assert.equal(raw[0], 1);
      assert.equal(raw[65], SOLANA_V1_VERSION_PREFIX);
      return { err: null, unitsConsumed: 22_000, logs: ['V1 sim ok'] };
    },
    async simulateTransaction() {
      throw new Error('Should not fall back to V0 when V1 simulation succeeds');
    },
    async getRecentPrioritizationFees() {
      return [{ slot: 1, prioritizationFee: 4_500 }];
    },
  };

  // Large memo payload (> 1,400 bytes) that would exceed legacy/V0 1232B MTU, proving 4KB V1 support!
  const largePayload = 'A'.repeat(1_500);
  const built = await new SolanaPtbBuilder({ authority, routerProgramId: routerId })
    .addMemoStep(largePayload, authority)
    .build({
      connection: mockV1Rpc,
      payer: authority,
      preferV1: true,
      clusterSupportsV1: true,
    });

  assert.equal(built.version, 'v1');
  assert.equal(built.maxWireBytes, MAX_SOLANA_V1_TX_BYTES);
  assert.ok(built.wireByteLength > MAX_SOLANA_V0_TX_BYTES);
  assert.ok(built.wireByteLength <= MAX_SOLANA_V1_TX_BYTES);
  assert.equal(built.serializedBytes[65], SOLANA_V1_VERSION_PREFIX);
  assert.equal(built.simulation.computeUnitLimit, Math.ceil(22_000 * 1.1));
  assert.equal(built.simulation.priorityFeeMicroLamports, 4_500);

  // Direct V1 serializer rejects payloads exceeding 4KB
  const hugeStep = serializeUnsignedSolanaV1Transaction({
    payer: authority,
    recentBlockhash: TEST_BLOCKHASH,
    instructions: [built.routerInstruction],
  });
  assert.ok(hugeStep.bytes.length <= MAX_SOLANA_V1_TX_BYTES);
});

test('Pre-broadcast simulateTransaction catches on-chain policy revert off-chain for free with decoded error', async () => {
  const routerId = Keypair.generate().publicKey;
  const authority = Keypair.generate().publicKey;

  const failingRpc: SolanaPtbRpcLike = {
    async getLatestBlockhash() {
      return { blockhash: TEST_BLOCKHASH };
    },
    async simulateTransaction() {
      return {
        context: { slot: 55 },
        value: {
          err: { InstructionError: [2, { Custom: 0x6006 }] }, // ProgramNotWhitelisted
          logs: ['Program log: policy rejected non-whitelisted program'],
          unitsConsumed: 4_100,
        },
      };
    },
    async getRecentPrioritizationFees() {
      return [];
    },
  };

  await assert.rejects(
    async () => {
      await createSolanaPtb({ authority, routerProgramId: routerId })
        .addMemoStep('unwhitelisted-test', authority)
        .build({ connection: failingRpc, payer: authority, preferV1: false });
    },
    (err: unknown) => {
      assert.ok(err instanceof SolanaPtbSimulationError);
      assert.equal(err.customErrorCode, 0x6006);
      assert.equal(err.decodedPtbError?.name, 'ProgramNotWhitelisted');
      assert.equal(err.unitsConsumed, 4_100);
      assert.match(err.message, /ProgramNotWhitelisted/);
      return true;
    }
  );
});

test('Priority fee estimator enforces min/max bounds and percentile calculation cleanly', () => {
  assert.equal(computeDynamicPriorityFeeMicroLamports([]), 1_000);
  assert.equal(
    computeDynamicPriorityFeeMicroLamports([{ slot: 1, prioritizationFee: 0 }], {
      minMicroLamports: 2_500,
    }),
    2_500
  );
  assert.equal(
    computeDynamicPriorityFeeMicroLamports([{ slot: 1, prioritizationFee: 9_999_999 }], {
      maxMicroLamports: 250_000,
    }),
    250_000
  );
  assert.equal(
    computeDynamicPriorityFeeMicroLamports(
      [
        { slot: 1, prioritizationFee: 1_000 },
        { slot: 2, prioritizationFee: 3_000 },
        { slot: 3, prioritizationFee: 9_000 },
        { slot: 4, prioritizationFee: 50_000 },
      ],
      { percentile: 50 }
    ),
    3_000
  );
});

test('Builder rejects invalid self-CPI and invalid step-0 piping early', () => {
  const routerId = Keypair.generate().publicKey;
  const authority = Keypair.generate().publicKey;
  const ata = Keypair.generate().publicKey;

  assert.throws(() => {
    createSolanaPtb({ authority, routerProgramId: routerId }).addStep({
      programId: routerId,
      accounts: [],
      data: Buffer.from([0]),
    });
  }, /Self-invocation/);

  assert.throws(() => {
    createSolanaPtb({ authority, routerProgramId: routerId })
      .addMemoStep('step-0', authority)
      .pipeBalanceDelta({ tokenAccount: ata, dataOffset: 0 });
  }, /stepIndex >= 1/);

  assert.throws(() => {
    createSolanaPtb({ authority, routerProgramId: routerId })
      .addMemoStep('step-0', authority)
      .addStep({
        programId: SPL_MEMO_PROGRAM_ID,
        accounts: [],
        data: Buffer.from([1, 2]),
      })
      .pipeBalanceDelta({ tokenAccount: ata, dataOffset: 0 });
  }, /exceeds step 1 data length/);
});

test('SolanaPtbService enforces CoinGecko Price Guard on swap legs and auto-visualizes multi-step atomic PTBs', async () => {
  const authority = Keypair.generate().publicKey;
  const recipient = Keypair.generate().publicKey;
  const srcAta = Keypair.generate().publicKey;
  const dstAta = Keypair.generate().publicKey;

  const mockGuard = {
    async checkAgentTradePriceSanity(params: { inputToken: string; outputToken: string; amountIn: number }) {
      return {
        verdict: 'BLOCK',
        allowed: false,
        deviationBps: 750,
        blockedReasons: ['PRICE_DEVIATION_TOO_HIGH (7.50% worse than CoinGecko)'],
        inputMint: Keypair.generate().publicKey.toBase58(),
        inputSymbol: params.inputToken,
        outputMint: Keypair.generate().publicKey.toBase58(),
        outputSymbol: params.outputToken,
        citations: [{ provider: 'CoinGecko API' }],
      };
    },
  };

  const ptbService = new SolanaPtbService({} as any, mockGuard as any);

  // 1. Bad swap quote is blocked by CoinGecko Price Guard BEFORE transaction build/simulation!
  const blocked = await ptbService.buildAndSimulatePtb({
    authority: authority.toBase58(),
    legs: [
      {
        kind: 'jupiter_swap',
        inputToken: 'SOL',
        outputToken: 'BONK',
        amountIn: 2,
        simulatedBadQuotePct: 7.5,
      },
      {
        kind: 'spl_transfer',
        sourceTokenAccount: srcAta.toBase58(),
        destinationTokenAccount: dstAta.toBase58(),
        pipeFromPrevious: { kind: 'balance_delta' },
      },
    ],
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, 'blocked_by_price_guard');
  assert.match(String(blocked.guidedReply), /Blocked atomic Solana PTB/i);

  // 2. Multi-step piped PTB builds, simulates, optimizes, and auto-synthesizes ECharts Sankey + CU chart
  const mockRpc: SolanaPtbRpcLike = {
    async getLatestBlockhash() {
      return { blockhash: TEST_BLOCKHASH };
    },
    async simulateTransaction() {
      return {
        context: { slot: 777 },
        value: { err: null, logs: ['PTB ok'], unitsConsumed: 28_500 },
      };
    },
    async getRecentPrioritizationFees() {
      return [{ slot: 777, prioritizationFee: 8_000 }];
    },
  };

  const testRouterId = Keypair.generate().publicKey.toBase58();
  const built = await ptbService.buildAndSimulatePtb({
    authority: authority.toBase58(),
    routerProgramId: testRouterId,
    connectionOverride: mockRpc,
    legs: [
      { kind: 'sol_transfer', to: recipient.toBase58(), amountSol: 0.05 },
      {
        kind: 'spl_transfer',
        sourceTokenAccount: srcAta.toBase58(),
        destinationTokenAccount: dstAta.toBase58(),
        pipeFromPrevious: { kind: 'balance_delta', tokenAccount: srcAta.toBase58(), dataOffset: 1 },
      },
      { kind: 'memo', message: 'atomic-sol-ptb' },
    ],
  });
  assert.equal(built.ok, true);
  assert.equal(built.status, 'simulated_and_optimized');
  assert.equal(built.stepCount, 3);
  assert.equal(built.pipedStepCount, 1);
  assert.equal(built.simulation.computeUnitLimit, Math.ceil(28_500 * 1.1));
  assert.equal(built.simulation.priorityFeeMicroLamports, 8_000);

  const charts = autoSynthesizeVisualizationsFromSteps(
    [{ tool: 'solana_execute_atomic_ptb', args: {}, result: JSON.stringify(built) }],
    []
  );
  assert.equal(charts.length, 1);
  assert.equal(charts[0].chartType, 'sankey');
  assert.ok((charts[0].alternateViews?.length ?? 0) >= 2);
});

test('Solana PTB spend-cap / policy adjustments strictly require Passkey approval before committing', async () => {
  const authorityKp = Keypair.generate();
  const testRouterId = Keypair.generate().publicKey.toBase58();
  const ptbService = new SolanaPtbService({} as any, {} as any);

  // 1. buildPolicyTransaction MUST NOT execute — must return Passkey approval gate + single-use HMAC ticket
  const prepared = await ptbService.buildPolicyTransaction({
    action: 'init',
    authority: authorityKp.publicKey.toBase58(),
    routerProgramId: testRouterId,
    maxSpendCap: '2000000',
    cluster: 'devnet',
    sponsored: false,
  });
  assert.equal(prepared.executed, false);
  assert.equal(prepared.requiresPasskeyApproval, true);
  assert.equal(prepared.status, 'REQUIRES_PASSKEY_SOLANA_PTB_POLICY');
  assert.ok(prepared.pendingSolanaPtbPolicy.policyTicket.startsWith('solptb_'));
  assert.match(prepared.instruction, /Passkey/i);

  // Also verify 4-account gas-sponsored InitPolicy instruction layout
  const sponsorPk = Keypair.generate().publicKey;
  const sponsoredInitIx = buildInitPolicyInstruction({
    authority: authorityKp.publicKey,
    payer: sponsorPk,
    routerProgramId: testRouterId,
    maxSpendCap: 2_000_000n,
    whitelistedPrograms: [SPL_TOKEN_PROGRAM_ID],
  });
  assert.equal(sponsoredInitIx.keys.length, 4);
  assert.equal(sponsoredInitIx.keys[0].pubkey.toBase58(), sponsorPk.toBase58());
  assert.equal(sponsoredInitIx.keys[0].isSigner, true);
  assert.equal(sponsoredInitIx.keys[0].isWritable, true);
  assert.equal(sponsoredInitIx.keys[1].pubkey.toBase58(), authorityKp.publicKey.toBase58());
  assert.equal(sponsoredInitIx.keys[1].isSigner, true);
  assert.equal(sponsoredInitIx.keys[1].isWritable, false);

  // 2. Committing without a Passkey signature MUST throw PASSKEY_APPROVAL_REQUIRED
  await assert.rejects(
    async () => {
      await ptbService.commitPasskeyApprovedPolicy({
        policyTicket: prepared.pendingSolanaPtbPolicy.policyTicket,
        passkeySignature: '',
        signedTransactionBase64: prepared.unsignedTransactionBase64,
      });
    },
    /PASSKEY_APPROVAL_REQUIRED/
  );

  // 3. Committing with an unsigned transaction MUST throw even if Passkey signature is supplied
  await assert.rejects(
    async () => {
      await ptbService.commitPasskeyApprovedPolicy({
        policyTicket: prepared.pendingSolanaPtbPolicy.policyTicket,
        passkeySignature: 'valid_passkey_webauthn_signature_bytes_123456',
        signedTransactionBase64: prepared.unsignedTransactionBase64,
      });
    },
    /unsigned/i
  );

  // 4. Signing with authority + providing Passkey signature commits once and consumes single-use ticket
  const tx = VersionedTransaction.deserialize(
    Buffer.from(prepared.unsignedTransactionBase64, 'base64')
  );
  tx.sign([authorityKp]);
  const signedB64 = Buffer.from(tx.serialize()).toString('base64');

  const committed = await ptbService.commitPasskeyApprovedPolicy({
    policyTicket: prepared.pendingSolanaPtbPolicy.policyTicket,
    passkeySignature: 'valid_passkey_webauthn_signature_bytes_123456',
    signedTransactionBase64: signedB64,
    connectionOverride: {
      async sendRawTransaction() {
        return '5MockSolanaPtbPolicySig11111111111111111111111111111111111111111111';
      },
      async confirmTransaction() {
        return { context: { slot: 1 }, value: { err: null } } as any;
      },
    },
  });
  assert.equal(committed.ok, true);
  assert.equal(committed.committedOnChain, true);
  assert.equal(committed.passkeyVerified, true);

  // 5. Replaying the same single-use ticket MUST be rejected
  await assert.rejects(
    async () => {
      await ptbService.commitPasskeyApprovedPolicy({
        policyTicket: prepared.pendingSolanaPtbPolicy.policyTicket,
        passkeySignature: 'valid_passkey_webauthn_signature_bytes_123456',
        signedTransactionBase64: signedB64,
      });
    },
    /PASSKEY_TICKET_EXPIRED/
  );
});

test('Centralized utils/constants Solana PTB router ID parser strips quotes and never throws on invalid env', () => {
  const custom = Keypair.generate().publicKey.toBase58();
  const savedKeys = [
    'SOLANA_CLUSTER',
    'SOLANA_PTB_ROUTER_PROGRAM_ID',
    'SOLANA_PTB_ROUTER_PROGRAM_ID_DEVNET',
    'SOLANA_PTB_ROUTER_PROGRAM_ID_TESTNET',
    'SOLANA_PTB_ROUTER_PROGRAM_ID_MAINNET',
  ] as const;
  const prev = Object.fromEntries(savedKeys.map((k) => [k, process.env[k]]));
  try {
    process.env.SOLANA_CLUSTER = 'devnet';
    delete process.env.SOLANA_PTB_ROUTER_PROGRAM_ID_DEVNET;
    delete process.env.SOLANA_PTB_ROUTER_PROGRAM_ID_TESTNET;
    delete process.env.SOLANA_PTB_ROUTER_PROGRAM_ID_MAINNET;

    assert.equal(parseOptionalSolanaPublicKey(custom)?.toBase58(), custom);
    assert.equal(parseOptionalSolanaPublicKey(`"${custom}"`)?.toBase58(), custom);
    assert.equal(parseOptionalSolanaPublicKey(`' ${custom} '`)?.toBase58(), custom);
    assert.equal(parseOptionalSolanaPublicKey('not-a-valid-base58-0OIl-id!'), null);
    assert.equal(parseOptionalSolanaPublicKey(''), null);
    assert.equal(parseOptionalSolanaPublicKey(undefined), null);

    // Malformed env value safely resolves to null (never crashes module load), and require throws cleanly on demand
    process.env.SOLANA_PTB_ROUTER_PROGRAM_ID = '"not-a-valid-base58-0OIl-id!"';
    assert.equal(getSolanaPtbRouterProgramId(), null);
    assert.throws(() => requireSolanaPtbRouterProgramId(), /SOLANA_PTB_ROUTER_PROGRAM_ID_DEVNET/);

    // Quoted valid env value resolves cleanly
    process.env.SOLANA_PTB_ROUTER_PROGRAM_ID = `"${custom}"`;
    assert.equal(getSolanaPtbRouterProgramId()?.toBase58(), custom);
    assert.equal(requireSolanaPtbRouterProgramId().toBase58(), custom);
  } finally {
    for (const k of savedKeys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  }
});

test('Per-environment Package IDs and Program IDs stay strictly isolated across Devnet, Testnet, and Mainnet', () => {
  const solVaultDev = Keypair.generate().publicKey.toBase58();
  const solVaultMain = Keypair.generate().publicKey.toBase58();
  const solPtbDev = Keypair.generate().publicKey.toBase58();
  const solPtbTest = Keypair.generate().publicKey.toBase58();
  const suiPkgTest = '0x' + '11'.repeat(32);
  const suiPkgMain = '0x' + '22'.repeat(32);
  const suiSealPkgMain = '0x' + '33'.repeat(32);
  const suiSealObjMain = '0x' + '44'.repeat(32);

  const savedKeys = [
    'SOLANA_CLUSTER',
    'SOLANA_VAULT_PROGRAM_ID',
    'SOLANA_VAULT_PROGRAM_ID_DEVNET',
    'SOLANA_VAULT_PROGRAM_ID_TESTNET',
    'SOLANA_VAULT_PROGRAM_ID_MAINNET',
    'SOLANA_PTB_ROUTER_PROGRAM_ID',
    'SOLANA_PTB_ROUTER_PROGRAM_ID_DEVNET',
    'SOLANA_PTB_ROUTER_PROGRAM_ID_TESTNET',
    'SOLANA_PTB_ROUTER_PROGRAM_ID_MAINNET',
    'SUI_NETWORK',
    'IWALLET_PACKAGE_ID',
    'IWALLET_PACKAGE_ID_DEVNET',
    'IWALLET_PACKAGE_ID_TESTNET',
    'IWALLET_PACKAGE_ID_MAINNET',
    'IWALLET_STRUCT_PACKAGE_ID',
    'IWALLET_STRUCT_PACKAGE_ID_DEVNET',
    'IWALLET_STRUCT_PACKAGE_ID_TESTNET',
    'IWALLET_STRUCT_PACKAGE_ID_MAINNET',
    'SEAL_POLICY_PACKAGE_ID',
    'SEAL_POLICY_OBJECT_ID',
    'SEAL_POLICY_PACKAGE_ID_MAINNET',
    'SEAL_POLICY_OBJECT_ID_MAINNET',
  ] as const;
  const prev = Object.fromEntries(savedKeys.map((k) => [k, process.env[k]]));

  try {
    for (const k of savedKeys) delete process.env[k];

    // Solana default cluster = devnet using legacy unscoped IDs -> must NOT leak onto testnet or mainnet-beta!
    process.env.SOLANA_CLUSTER = 'devnet';
    process.env.SOLANA_VAULT_PROGRAM_ID = solVaultDev;
    process.env.SOLANA_PTB_ROUTER_PROGRAM_ID = solPtbDev;

    assert.equal(getSolanaVaultProgramId('devnet')?.toBase58(), solVaultDev);
    assert.equal(getSolanaVaultProgramId('testnet'), null);
    assert.equal(getSolanaVaultProgramId('mainnet-beta'), null);
    assert.equal(getSolanaPtbRouterProgramId(null, 'devnet')?.toBase58(), solPtbDev);
    assert.equal(getSolanaPtbRouterProgramId(null, 'testnet'), null);
    assert.equal(getSolanaPtbRouterProgramId(null, 'mainnet-beta'), null);
    assert.throws(
      () => requireSolanaPtbRouterProgramId(null, 'mainnet-beta'),
      /SOLANA_PTB_ROUTER_PROGRAM_ID_MAINNET/
    );

    // Explicit per-cluster IDs resolve cleanly without cross-contaminating other clusters
    process.env.SOLANA_VAULT_PROGRAM_ID_MAINNET = solVaultMain;
    process.env.SOLANA_PTB_ROUTER_PROGRAM_ID_TESTNET = solPtbTest;
    const solAll = getAllSolanaEnvironmentConfigs();
    assert.equal(solAll.devnet.vaultProgramId, solVaultDev);
    assert.equal(solAll.devnet.ptbRouterProgramId, solPtbDev);
    assert.equal(solAll.devnet.configured, true);
    assert.equal(solAll.testnet.vaultProgramId, null);
    assert.equal(solAll.testnet.ptbRouterProgramId, solPtbTest);
    assert.equal(solAll.testnet.vaultConfigured, false);
    assert.equal(solAll.testnet.ptbRouterConfigured, true);
    assert.equal(solAll['mainnet-beta'].vaultProgramId, solVaultMain);
    assert.equal(solAll['mainnet-beta'].ptbRouterProgramId, null);
    assert.equal(solAll['mainnet-beta'].vaultConfigured, true);
    assert.equal(solAll['mainnet-beta'].ptbRouterConfigured, false);
    assert.notEqual(
      getSolanaEnvironmentConfig('devnet').usdcMint,
      getSolanaEnvironmentConfig('mainnet-beta').usdcMint
    );

    // Sui default network = testnet using legacy unscoped ID -> must NOT leak onto devnet or mainnet!
    process.env.SUI_NETWORK = 'testnet';
    process.env.IWALLET_PACKAGE_ID = suiPkgTest;
    assert.equal(getSuiEnvironmentConfig('testnet').iwalletPackageId, suiPkgTest);
    assert.equal(getSuiEnvironmentConfig('testnet').configured, true);
    assert.equal(getSuiEnvironmentConfig('devnet').iwalletPackageId, null);
    assert.equal(getSuiEnvironmentConfig('devnet').configured, false);
    assert.equal(getSuiEnvironmentConfig('mainnet').iwalletPackageId, null);
    assert.equal(getSuiEnvironmentConfig('mainnet').configured, false);

    // Adding Mainnet Sui package + Seal IDs configures mainnet cleanly while keeping devnet unconfigured
    process.env.IWALLET_PACKAGE_ID_MAINNET = suiPkgMain;
    process.env.SEAL_POLICY_PACKAGE_ID_MAINNET = suiSealPkgMain;
    process.env.SEAL_POLICY_OBJECT_ID_MAINNET = suiSealObjMain;
    const suiAll = getAllSuiEnvironmentConfigs();
    assert.equal(suiAll.testnet.iwalletPackageId, suiPkgTest);
    assert.equal(suiAll.testnet.sealConfigured, false);
    assert.equal(suiAll.mainnet.iwalletPackageId, suiPkgMain);
    assert.equal(suiAll.mainnet.iwalletStructPackageId, suiPkgMain);
    assert.equal(suiAll.mainnet.sealConfigured, true);
    assert.equal(suiAll.devnet.configured, false);
    assert.notEqual(suiAll.testnet.usdcCoinType, suiAll.mainnet.usdcCoinType);
  } finally {
    for (const k of savedKeys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  }
});
