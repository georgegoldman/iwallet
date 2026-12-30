import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@solana/web3.js';
import {
  appendSuiPlatformFeeSplit,
  buildPlatformFeeReceipt,
  buildSolanaPlatformFeeTransferIx,
  computePlatformFeeBigInt,
  computePlatformFeeFloat,
  getPlatformFeeLedgerSummary,
  resolveTieredPlatformFee,
} from './platform-fee.js';
import { PlatformFeeController } from './platform-fee.controller.js';

const FEE_ENV_KEYS = [
  'IWALLET_PLATFORM_FEE_ENABLED',
  'IWALLET_PLATFORM_FEE_PCT',
  'IWALLET_PLATFORM_FEE_TIERS_JSON',
  'IWALLET_PLATFORM_FEE_MAX_USD',
  'IWALLET_PLATFORM_FEE_SERVICE_OVERRIDES_JSON',
] as const;

const ORIGINAL_ENV: Record<string, string | undefined> = Object.fromEntries(
  FEE_ENV_KEYS.map((k) => [k, process.env[k]])
);

function resetFeeEnv() {
  for (const k of FEE_ENV_KEYS) {
    if (ORIGINAL_ENV[k] === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = ORIGINAL_ENV[k];
    }
  }
}

describe('USD-Notional Volume-Tiered Multi-Chain Platform Fee Engine', () => {
  afterEach(() => {
    resetFeeEnv();
  });

  it('computes exact progressive Nigeria-tuned tier boundaries ($250 / $2.5k / $25k)', () => {
    delete process.env.IWALLET_PLATFORM_FEE_TIERS_JSON;
    delete process.env.IWALLET_PLATFORM_FEE_PCT;
    delete process.env.IWALLET_PLATFORM_FEE_MAX_USD;
    delete process.env.IWALLET_PLATFORM_FEE_SERVICE_OVERRIDES_JSON;

    const cases = [
      { usd: 100, tierId: 'retail', feeUsd: 0.1, effPct: 0.1, ppm: 1_000n },
      { usd: 250, tierId: 'retail', feeUsd: 0.25, effPct: 0.1, ppm: 1_000n },
      { usd: 1_000, tierId: 'active', feeUsd: 0.625, effPct: 0.0625, ppm: 625n },
      { usd: 2_500, tierId: 'active', feeUsd: 1.375, effPct: 0.055, ppm: 550n },
      { usd: 10_000, tierId: 'pro', feeUsd: 2.875, effPct: 0.02875, ppm: 288n },
      { usd: 25_000, tierId: 'pro', feeUsd: 5.875, effPct: 0.0235, ppm: 235n },
      { usd: 100_000, tierId: 'whale', feeUsd: 13.375, effPct: 0.013375, ppm: 134n },
      { usd: 250_000, tierId: 'whale', feeUsd: 28.375, effPct: 0.01135, ppm: 114n },
    ];

    for (const c of cases) {
      const r = resolveTieredPlatformFee({ notionalUsd: c.usd });
      assert.equal(r.enabled, true);
      assert.equal(r.tierId, c.tierId, `tierId mismatch at $${c.usd}`);
      assert.ok(
        Math.abs((r.feeUsd ?? 0) - c.feeUsd) < 1e-6,
        `feeUsd mismatch at $${c.usd}: got ${r.feeUsd}, expected ${c.feeUsd}`
      );
      assert.ok(
        Math.abs(r.effectiveRatePct - c.effPct) < 1e-6,
        `effectiveRatePct mismatch at $${c.usd}: got ${r.effectiveRatePct}, expected ${c.effPct}`
      );
      assert.equal(r.effectiveRatePpm, c.ppm, `ppm mismatch at $${c.usd}`);
    }
  });

  it('supports custom IWALLET_PLATFORM_FEE_TIERS_JSON ($1k / $10k / $100k schedule)', () => {
    process.env.IWALLET_PLATFORM_FEE_TIERS_JSON = JSON.stringify([
      { id: 'retail', minUsd: 0, maxUsd: 1_000, ratePct: 0.1 },
      { id: 'active', minUsd: 1_000, maxUsd: 10_000, ratePct: 0.05 },
      { id: 'pro', minUsd: 10_000, maxUsd: 100_000, ratePct: 0.02 },
      { id: 'whale', minUsd: 100_000, maxUsd: null, ratePct: 0.01 },
    ]);

    const checks = [
      { usd: 500, tierId: 'retail', effPct: 0.1, feeUsd: 0.5 },
      { usd: 1_000, tierId: 'retail', effPct: 0.1, feeUsd: 1.0 },
      { usd: 5_000, tierId: 'active', effPct: 0.06, feeUsd: 3.0 },
      { usd: 10_000, tierId: 'active', effPct: 0.055, feeUsd: 5.5 },
      { usd: 50_000, tierId: 'pro', effPct: 0.027, feeUsd: 13.5 },
      { usd: 250_000, tierId: 'whale', effPct: 0.0154, feeUsd: 38.5 },
    ];

    for (const c of checks) {
      const r = resolveTieredPlatformFee({ notionalUsd: c.usd });
      assert.equal(r.tierId, c.tierId);
      assert.ok(Math.abs((r.feeUsd ?? 0) - c.feeUsd) < 1e-6);
      assert.ok(Math.abs(r.effectiveRatePct - c.effPct) < 1e-6);
    }

    // Verify monotonicity across $1k / $10k / $100k cliffs
    const customPairs: Array<[number, number]> = [
      [999.99, 1_000.01],
      [9_999.99, 10_000.01],
      [99_999.99, 100_000.01],
    ];
    for (const [a, b] of customPairs) {
      const ra = resolveTieredPlatformFee({ notionalUsd: a });
      const rb = resolveTieredPlatformFee({ notionalUsd: b });
      assert.ok((rb.feeUsd ?? 0) >= (ra.feeUsd ?? 0), `feeUsd dropped from $${a} to $${b}`);
      assert.ok(
        rb.effectiveRatePct <= ra.effectiveRatePct,
        `effectiveRatePct rose from $${a} to $${b}`
      );
    }
  });

  it('enforces progressive monotonicity across default bracket boundaries (no cliff exploit)', () => {
    delete process.env.IWALLET_PLATFORM_FEE_TIERS_JSON;
    const pairs: Array<[number, number]> = [
      [249.99, 250.01],
      [2_499.99, 2_500.01],
      [24_999.99, 25_000.01],
      [25_000.01, 500_000],
    ];

    for (const [usdA, usdB] of pairs) {
      const ra = resolveTieredPlatformFee({ notionalUsd: usdA });
      const rb = resolveTieredPlatformFee({ notionalUsd: usdB });
      assert.ok(
        (rb.feeUsd ?? 0) >= (ra.feeUsd ?? 0),
        `feeUsd must not decrease from $${usdA} (${ra.feeUsd}) to $${usdB} (${rb.feeUsd})`
      );
      assert.ok(
        rb.effectiveRatePct <= ra.effectiveRatePct,
        `effectiveRatePct must not increase from $${usdA} (${ra.effectiveRatePct}) to $${usdB} (${rb.effectiveRatePct})`
      );
    }
  });

  it('falls back cleanly to Tier 1 (0.10% / 1,000 ppm) when notionalUsd is missing or <= 0', () => {
    delete process.env.IWALLET_PLATFORM_FEE_TIERS_JSON;
    delete process.env.IWALLET_PLATFORM_FEE_PCT;

    for (const input of [undefined, null, 0, -50, Number.NaN]) {
      const r = resolveTieredPlatformFee({ notionalUsd: input });
      assert.equal(r.enabled, true);
      assert.equal(r.tierId, 'retail');
      assert.equal(r.notionalUsd, null);
      assert.equal(r.effectiveRatePct, 0.1);
      assert.equal(r.effectiveRateBps, 10);
      assert.equal(r.effectiveRatePpm, 1_000n);
    }

    // 100 SUI without USD price -> 0.10% = 0.1 SUI (100_000_000 MIST)
    const fallbackSui = computePlatformFeeBigInt(100_000_000_000n);
    assert.equal(fallbackSui.tierId, 'retail');
    assert.equal(fallbackSui.ratePct, 0.1);
    assert.equal(fallbackSui.ratePpm, 1_000n);
    assert.equal(fallbackSui.feeRaw, 100_000_000n);
    assert.equal(fallbackSui.netRaw, 99_900_000_000n);

    // Backward-compatible numeric override still honored
    const customOverride = computePlatformFeeBigInt(100_000_000_000n, 0.25);
    assert.equal(customOverride.tierId, 'custom');
    assert.equal(customOverride.ratePct, 0.25);
    assert.equal(customOverride.ratePpm, 2_500n);
    assert.equal(customOverride.feeRaw, 250_000_000n);
  });

  it('supports optional max fee USD hard cap and per-service overrides', () => {
    process.env.IWALLET_PLATFORM_FEE_MAX_USD = '10';
    process.env.IWALLET_PLATFORM_FEE_SERVICE_OVERRIDES_JSON = JSON.stringify({
      transfer: 0,
    });

    const capped = resolveTieredPlatformFee({ notionalUsd: 250_000, service: 'spot_swap' });
    assert.equal(capped.feeUsd, 10);
    assert.equal(capped.cappedAtUsd, 10);
    assert.equal(capped.effectiveRatePct, 0.004);
    assert.equal(capped.effectiveRatePpm, 40n);

    const freeTransfer = resolveTieredPlatformFee({ notionalUsd: 500, service: 'transfer' });
    assert.equal(freeTransfer.enabled, false);
    assert.equal(freeTransfer.tierId, 'service_override');
    assert.equal(freeTransfer.effectiveRatePct, 0);
    assert.equal(freeTransfer.effectiveRatePpm, 0n);

    const freeBig = computePlatformFeeBigInt(1_000_000_000n, {
      notionalUsd: 500,
      service: 'transfer',
    });
    assert.equal(freeBig.feeRaw, 0n);
    assert.equal(freeBig.netRaw, 1_000_000_000n);
  });

  it('protects dust amounts and computes exact BigInt & float tiered fees', () => {
    delete process.env.IWALLET_PLATFORM_FEE_TIERS_JSON;

    // 2,500 USDC (6 dec) -> Active tier effective 0.055% (550 ppm) = $1.375 (1_375_000 base units)
    const usdc2500 = computePlatformFeeBigInt(2_500_000_000n, { notionalUsd: 2_500 });
    assert.equal(usdc2500.tierId, 'active');
    assert.equal(usdc2500.ratePct, 0.055);
    assert.equal(usdc2500.ratePpm, 550n);
    assert.equal(usdc2500.feeRaw, 1_375_000n);
    assert.equal(usdc2500.netRaw, 2_498_625_000n);

    // Dust (< 1,000 raw units at 1,000 ppm) safely rounds down to 0 so dust never reverts
    const dust = computePlatformFeeBigInt(500n);
    assert.equal(dust.feeRaw, 0n);
    assert.equal(dust.netRaw, 500n);

    // Floating calculator matches progressive tier math
    const floatRes = computePlatformFeeFloat(25_000, 6, { notionalUsd: 25_000 });
    assert.equal(floatRes.tierId, 'pro');
    assert.equal(floatRes.ratePct, 0.0235);
    assert.equal(floatRes.feeAmount, 5.875);
    assert.equal(floatRes.netAmount, 24_994.125);
  });

  it('atomically splits tiered fee inside a Sui PTB and skips self-transfers to treasury', () => {
    delete process.env.IWALLET_PLATFORM_FEE_TIERS_JSON;
    const treasury = '0x' + 'aa'.repeat(32);
    const otherRecipient = '0x' + 'bb'.repeat(32);
    const calls: string[] = [];
    const mockTx: any = {
      pure: {
        u64: (v: bigint) => ({ u64: v }),
        address: (a: string) => ({ address: a }),
      },
      splitCoins: (_coin: unknown, amounts: unknown[]) => {
        calls.push(
          `split:${JSON.stringify(amounts, (_k, val) => (typeof val === 'bigint' ? val.toString() : val))}`
        );
        return ['fee_coin_handle'];
      },
      transferObjects: (objs: unknown[], addr: unknown) => {
        calls.push(`transfer:${JSON.stringify({ objs, addr })}`);
      },
    };

    // 2,500 USDC -> 0.055% (550 ppm) = 1_375_000 base units ($1.375)
    const collected = appendSuiPlatformFeeSplit(mockTx, {
      coin: 'withdrawn_coin' as any,
      grossRaw: 2_500_000_000n,
      notionalUsd: 2_500,
      treasuryAddress: treasury,
      skipIfRecipientMatches: otherRecipient,
      assetSymbol: 'USDC',
      decimals: 6,
      service: 'spot_swap',
    });
    assert.equal(collected.collectedOnChain, true);
    assert.equal(collected.feeRaw, 1_375_000n);
    assert.equal(collected.netRaw, 2_498_625_000n);
    assert.equal(collected.receipt.tierId, 'active');
    assert.equal(collected.receipt.notionalUsd, 2_500);
    assert.equal(calls.length, 2);

    // Self-transfer to treasury should skip charging a fee
    calls.length = 0;
    const skipped = appendSuiPlatformFeeSplit(mockTx, {
      coin: 'withdrawn_coin' as any,
      grossRaw: 10_000_000_000n,
      notionalUsd: 20,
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

  it('builds an atomic Solana SystemProgram fee transfer instruction with tiered rates', () => {
    delete process.env.IWALLET_PLATFORM_FEE_TIERS_JSON;
    const sender = Keypair.generate().publicKey;
    const recipient = Keypair.generate().publicKey;
    const treasury = Keypair.generate().publicKey;

    // 10 SOL (~$1,000 notional -> active tier 0.0625% = 625 ppm -> 6_250_000 lamports)
    const built = buildSolanaPlatformFeeTransferIx({
      fromPubkey: sender,
      grossLamports: 10_000_000_000n,
      notionalUsd: 1_000,
      treasuryPubkey: treasury,
      skipIfRecipientMatches: recipient,
      cluster: 'devnet',
      service: 'solana_ptb',
    });
    assert.ok(built.instruction !== null);
    assert.equal(built.feeLamports, 6_250_000n);
    assert.equal(built.netLamports, 9_993_750_000n);
    assert.equal(built.receipt.collectedOnChain, true);
    assert.equal(built.receipt.tierId, 'active');
    assert.equal(built.receipt.notionalUsd, 1_000);
    assert.equal(built.receipt.treasuryAddress, treasury.toBase58());

    // Self-transfer to treasury skips instruction
    const self = buildSolanaPlatformFeeTransferIx({
      fromPubkey: treasury,
      grossLamports: 10_000_000_000n,
      notionalUsd: 1_000,
      treasuryPubkey: treasury,
      cluster: 'devnet',
      service: 'solana_ptb',
    });
    assert.equal(self.instruction, null);
    assert.equal(self.feeLamports, 0n);
  });

  it('exposes progressive tier schedule on GET /api/platform/fees and matches quote to BigInt math', () => {
    delete process.env.IWALLET_PLATFORM_FEE_TIERS_JSON;
    const controller = new PlatformFeeController();

    const summary = controller.getScheduleAndRevenue();
    assert.equal(summary.ok, true);
    assert.equal(summary.schedule.mode, 'progressive');
    assert.equal(summary.schedule.tiers.length, 4);
    assert.equal(summary.schedule.tiers[0]!.id, 'retail');
    assert.equal(summary.schedule.tiers[0]!.ratePct, 0.1);
    assert.equal(summary.schedule.tiers[3]!.id, 'whale');
    assert.equal(summary.schedule.tiers[3]!.ratePct, 0.01);
    assert.ok('stellar' in summary.treasuries);

    // Quote for Stellar XLM with notionalUsd = $2,500 matches computePlatformFeeBigInt identically
    const stellarQuote = controller.quoteFee('10000', 'stellar', undefined, undefined, 'stellar_vault', '2500');
    assert.equal(stellarQuote.ok, true);
    assert.equal(stellarQuote.quote.chain, 'stellar');
    assert.equal(stellarQuote.quote.asset, 'XLM');
    assert.equal(stellarQuote.quote.decimals, 7);
    assert.equal(stellarQuote.quote.tierId, 'active');
    assert.equal(stellarQuote.quote.notionalUsd, 2_500);
    assert.equal(stellarQuote.quote.ratePct, 0.055);

    const bigMatch = computePlatformFeeBigInt(BigInt(stellarQuote.quote.grossRaw), {
      notionalUsd: 2_500,
      service: 'stellar_vault',
    });
    assert.equal(stellarQuote.quote.feeRaw, bigMatch.feeRaw.toString());
    assert.equal(stellarQuote.quote.netRaw, bigMatch.netRaw.toString());

    // Verify receipt formatting with explicit notionalUsd
    const receipt = buildPlatformFeeReceipt({
      chain: 'polygon',
      service: 'prediction',
      asset: 'USDC',
      decimals: 6,
      grossAmount: 250,
      notionalUsd: 250,
      collectedOnChain: false,
    });
    assert.equal(receipt.tierId, 'retail');
    assert.equal(receipt.ratePct, 0.1);
    assert.equal(receipt.rateBps, 10);
    assert.equal(receipt.feeAmount, 0.25);
    assert.equal(receipt.netAmount, 249.75);

    const directSummary = getPlatformFeeLedgerSummary();
    assert.equal(directSummary.schedule.mode, 'progressive');
  });
});
