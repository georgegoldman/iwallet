import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeProgressivePlatformFee,
  formatFeeRatePct,
} from './platformFeeMath';

test('computeProgressivePlatformFee matches iWallet marginal USD tiers smoothly without rate cliffs', () => {
  // Tier 1 (retail): $100 @ 0.10% = $0.10 -> ₦152.68 at ₦1,526.8/USD
  const retail = computeProgressivePlatformFee({
    notionalUsd: 100,
    ngnPerUsd: 1526.8,
  });
  assert.equal(retail.tierId, 'retail');
  assert.equal(retail.ratePct, 0.1);
  assert.equal(retail.feeUsd, 0.1);
  assert.equal(retail.feeNgn, 152.68);

  // Tier 2 (active): $500 = $250*0.10% ($0.25) + $250*0.05% ($0.125) = $0.375 (0.075% effective)
  const active = computeProgressivePlatformFee({
    notionalUsd: 500,
    ngnPerUsd: 1526.8,
  });
  assert.equal(active.tierId, 'active');
  assert.equal(active.ratePct, 0.075);
  assert.equal(active.feeUsd, 0.375);
  assert.equal(active.feeNgn, 572.55);

  // Tier 3 (pro): $25,000 = $0.25 + $1.125 + $4.50 = $5.875 (0.0235% effective)
  const pro = computeProgressivePlatformFee({
    notionalUsd: 25_000,
    ngnPerUsd: 1500,
  });
  assert.equal(pro.tierId, 'pro');
  assert.equal(pro.ratePct, 0.0235);
  assert.equal(pro.feeUsd, 5.875);
  assert.equal(pro.feeNgn, 8812.5);

  // Tier 4 (whale): $100,000 = $5.875 + $7.50 = $13.375 (0.0134% rounded to 4 decimals)
  const whale = computeProgressivePlatformFee({
    notionalUsd: 100_000,
    ngnPerUsd: 1500,
  });
  assert.equal(whale.tierId, 'whale');
  assert.equal(whale.feeUsd, 13.375);
  assert.equal(formatFeeRatePct(whale.ratePct), '0.0134%');
  assert.equal(formatFeeRatePct(0.1), '0.1%');
});
