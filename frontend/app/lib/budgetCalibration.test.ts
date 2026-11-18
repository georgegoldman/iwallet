import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCalibrationScale,
  buildCoinCalibrationScale,
  calibrationRatioToValue,
  clampBudgetIncrease,
  formatCalibrationTickLabel,
  valueToCalibrationRatio,
} from './budgetCalibration.ts';

describe('Spending Budget Calibration Scale', () => {
  it('uses base ticks up to 100 SUI and respects currentCap floor', () => {
    const scale = buildCalibrationScale(0.5, 12);
    assert.deepEqual(scale.ticks, [0.1, 0.5, 1, 2, 5, 10, 25, 50, 100]);
    assert.equal(scale.floorSui, 0.5);
    assert.equal(scale.maxSui, 100);
  });

  it('extends top scale dynamically when vault SUI balance exceeds 100', () => {
    const scale = buildCalibrationScale(5, 220);
    assert.equal(scale.floorSui, 5);
    assert.equal(scale.maxSui, 500);
    assert.ok(scale.ticks.includes(250));
    assert.ok(scale.ticks.includes(500));
  });

  it('maps calibration ticks monotonically between [0, 1] and SUI values', () => {
    const scale = buildCalibrationScale(0.5, 10);
    let prevRatio = -1;
    for (const tick of scale.ticks) {
      const r = valueToCalibrationRatio(tick, scale.ticks);
      assert.ok(r > prevRatio, `Expected monotonic ratio for ${tick}`);
      prevRatio = r;
      if (tick >= scale.floorSui) {
        const roundTrip = calibrationRatioToValue(r, scale.ticks, scale.floorSui);
        assert.equal(roundTrip, tick);
      }
    }
  });

  it('clamps downward drags to current cap floor so fader only increases or renews', () => {
    const scale = buildCalibrationScale(5, 20);
    assert.equal(calibrationRatioToValue(0, scale.ticks, scale.floorSui), 5);
    assert.equal(calibrationRatioToValue(0.1, scale.ticks, scale.floorSui), 5);
    assert.equal(clampBudgetIncrease(1.25, scale.floorSui, scale.maxSui), 5);
    assert.equal(clampBudgetIncrease(12.5, scale.floorSui, scale.maxSui), 12.5);
  });

  it('formats tick labels cleanly', () => {
    assert.equal(formatCalibrationTickLabel(0.1), '0.1');
    assert.equal(formatCalibrationTickLabel(5), '5');
    assert.equal(formatCalibrationTickLabel(100), '100');
    assert.equal(formatCalibrationTickLabel(2500), '2.5k');
    assert.equal(formatCalibrationTickLabel(1_000_000), '1M');
  });

  it('builds per-coin scales for USDC and custom launched tokens with adaptive floors', () => {
    const usdcUnset = buildCoinCalibrationScale({
      symbol: 'USDC',
      currentCap: 0,
      hasDedicatedPolicy: false,
      vaultBalance: 45,
    });
    assert.equal(usdcUnset.minSui, 1);
    assert.equal(usdcUnset.floorSui, 1);
    assert.equal(usdcUnset.initialDraft, 45);
    assert.ok(usdcUnset.ticks.includes(1000));

    const usdcSet = buildCoinCalibrationScale({
      symbol: 'USDC',
      currentCap: 50,
      hasDedicatedPolicy: true,
      vaultBalance: 45,
    });
    assert.equal(usdcSet.floorSui, 50);

    const tokenScale = buildCoinCalibrationScale({
      symbol: 'GOLDMAN',
      currentCap: 0,
      hasDedicatedPolicy: false,
      vaultBalance: 12000,
    });
    assert.ok(tokenScale.maxSui >= 25000);
    assert.equal(tokenScale.floorSui, tokenScale.minSui);
  });
});
