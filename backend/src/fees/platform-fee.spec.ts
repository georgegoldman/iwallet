import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@solana/web3.js';
import {
  appendSuiPlatformFeeSplit,
  buildPlatformFeeReceipt,
  buildSolanaPlatformFeeTransferIx,
  computePlatformFeeBigInt,
  computePlatformFeeFloat,
} from './platform-fee.js';

describe('Universal 0.001% Multi-Chain Platform Service Fee Engine', () => {
  it('computes exact 0.001% (10 ppm / 0.1 bps) BigInt fees across SUI, SOL, and USDC', () => {
    // 100 SUI = 100_000_000_000 MIST -> 0.001% = 1_000_000 MIST (0.001 SUI)
    const sui = computePlatformFeeBigInt(100_000_000_000n, 0.001);
    assert.equal(sui.ratePct, 0.001);
    assert.equal(sui.rateBps, 0.1);
    assert.equal(sui.ratePpm, 10n);
    assert.equal(sui.feeRaw, 1_000_000n);
    assert.equal(sui.netRaw, 99_999_000_000n);

    // 10,000 USDC (6 dec) = 10_000_000_000 -> 0.001% = 100_000 ($0.10)
    const usdc = computePlatformFeeBigInt(10_000_000_000n, 0.001);
    assert.equal(usdc.feeRaw, 100_000n);
    assert.equal(usdc.netRaw, 9_999_900_000n);

    // Dust (< 100,000 raw units) safely rounds down to 0 so dust transfers never revert
    const dust = computePlatformFeeBigInt(50_000n, 0.001);
    assert.equal(dust.feeRaw, 0n);
    assert.equal(dust.netRaw, 50_000n);
  });

  it('computes exact 0.001% floating fees for perps and cross-chain markets', () => {
    const res = computePlatformFeeFloat(100_000, 6, 0.001);
    assert.equal(res.feeAmount, 1);
    assert.equal(res.netAmount, 99_999);

    const small = computePlatformFeeFloat(250, 6, 0.001);
    assert.equal(small.feeAmount, 0.0025);
    assert.equal(small.netAmount, 249.9975);
  });

  it('atomically splits 0.001% inside a Sui PTB and skips self-transfers to treasury', () => {
    const treasury = '0x' + 'aa'.repeat(32);
    const otherRecipient = '0x' + 'bb'.repeat(32);
    const calls: string[] = [];
    const mockTx: any = {
      pure: {
        u64: (v: bigint) => ({ u64: v }),
        address: (a: string) => ({ address: a }),
      },
      splitCoins: (_coin: unknown, amounts: unknown[]) => {
        calls.push(`split:${JSON.stringify(amounts, (_k, val) => (typeof val === 'bigint' ? val.toString() : val))}`);
        return ['fee_coin_handle'];
      },
      transferObjects: (objs: unknown[], addr: unknown) => {
        calls.push(`transfer:${JSON.stringify({ objs, addr })}`);
      },
    };

    const collected = appendSuiPlatformFeeSplit(mockTx, {
      coin: 'withdrawn_coin' as any,
      grossRaw: 10_000_000_000n, // 10 SUI -> 0.0001 SUI (100_000 MIST)
      treasuryAddress: treasury,
      skipIfRecipientMatches: otherRecipient,
      assetSymbol: 'SUI',
      decimals: 9,
      service: 'spot_swap',
    });
    assert.equal(collected.collectedOnChain, true);
    assert.equal(collected.feeRaw, 100_000n);
    assert.equal(collected.netRaw, 9_999_900_000n);
    assert.equal(calls.length, 2);

    // Self-transfer to treasury should skip charging a fee
    calls.length = 0;
    const skipped = appendSuiPlatformFeeSplit(mockTx, {
      coin: 'withdrawn_coin' as any,
      grossRaw: 10_000_000_000n,
      treasuryAddress: treasury,
      skipIfRecipientMatches: treasury,
      assetSymbol: 'SUI',
      decimals: 9,
      service: 'transfer',
    });
    assert.equal(skipped.collectedOnChain, false);
    assert.equal(skipped.feeRaw, 0n);
    assert.equal(calls.length, 0);
  });

  it('builds an atomic Solana SystemProgram fee transfer instruction at 0.001%', () => {
    const sender = Keypair.generate().publicKey;
    const recipient = Keypair.generate().publicKey;
    const treasury = Keypair.generate().publicKey;

    const built = buildSolanaPlatformFeeTransferIx({
      fromPubkey: sender,
      grossLamports: 10_000_000_000n, // 10 SOL -> 100_000 lamports (0.0001 SOL)
      treasuryPubkey: treasury,
      skipIfRecipientMatches: recipient,
      cluster: 'devnet',
      service: 'solana_ptb',
    });
    assert.ok(built.instruction !== null);
    assert.equal(built.feeLamports, 100_000n);
    assert.equal(built.netLamports, 9_999_900_000n);
    assert.equal(built.receipt.collectedOnChain, true);
    assert.equal(built.receipt.treasuryAddress, treasury.toBase58());

    // Self-transfer to treasury skips instruction
    const self = buildSolanaPlatformFeeTransferIx({
      fromPubkey: treasury,
      grossLamports: 10_000_000_000n,
      treasuryPubkey: treasury,
      cluster: 'devnet',
      service: 'solana_ptb',
    });
    assert.equal(self.instruction, null);
    assert.equal(self.feeLamports, 0n);
  });

  it('formats structured multi-chain fee receipts cleanly', () => {
    const r = buildPlatformFeeReceipt({
      chain: 'polygon',
      service: 'prediction',
      asset: 'USDC',
      decimals: 6,
      grossAmount: 500,
      collectedOnChain: false,
    });
    assert.equal(r.ratePct, 0.001);
    assert.equal(r.rateBps, 0.1);
    assert.equal(r.feeAmount, 0.005);
    assert.equal(r.netAmount, 499.995);
  });
});
