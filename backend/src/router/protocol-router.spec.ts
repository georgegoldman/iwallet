import assert from 'node:assert/strict';
import test from 'node:test';
import { SpotProtocolRouterService } from './spot-router.service.js';
import { evaluatePerpRiskGuardrails, PerpsRouterService } from './perps-router.service.js';
import { YieldProtocolRouterService } from './yield-router.service.js';

test('SpotProtocolRouterService races DeepBook V3, Cetus Aggregator, and Aftermath and selects best output', async () => {
  const router = new SpotProtocolRouterService({
    getNetwork: () => 'mainnet',
    quoteDeepBook: (async () => ({
      poolKey: 'SUI_USDC',
      fromAsset: 'SUI',
      toAsset: 'USDC',
      inputAmount: 10,
      estimatedOutput: 18.4,
      minOutput: 18.2,
      takerFeeRate: 0.001,
      executionMode: 'DIRECT_SWAP',
      direction: 'BASE_TO_QUOTE',
    })) as any,
    fetchJson: async (url) => {
      if (url.includes('cetus')) {
        return { data: { amount_out: '18750000', price_impact_bps: 12 } }; // 18.75 USDC
      }
      if (url.includes('aftermath')) {
        return { coinOut: { amount: '18600000' }, spotPriceImpactBps: 14 }; // 18.60 USDC
      }
      return null;
    },
  });

  const res = await router.getBestSwapQuote({ fromAsset: 'SUI', toAsset: 'USDC', amount: 10 });
  assert.equal(res.comparedVenues, 3);
  assert.equal(res.bestRoute.protocol, 'cetus_aggregator');
  assert.equal(res.bestRoute.estimatedOutput, 18.75);
});

test('PerpsRouterService enforces deterministic leverage cap & liquidation margin health guardrails', async () => {
  const overLev = evaluatePerpRiskGuardrails({
    side: 'LONG',
    collateralUsd: 100,
    leverage: 15,
    entryPriceUsd: 2.0,
  });
  assert.equal(overLev.allowed, false);
  assert.equal(overLev.code, 'LEVERAGE_CAP_EXCEEDED');

  const unsafeMargin = evaluatePerpRiskGuardrails({
    side: 'LONG',
    collateralUsd: 100,
    leverage: 10,
    entryPriceUsd: 2.0,
    userMaxLeverage: 10,
    maintenanceMarginRatio: 0.05,
  });
  assert.equal(unsafeMargin.allowed, false);
  assert.equal(unsafeMargin.code, 'MARGIN_HEALTH_VIOLATION');

  const safe = evaluatePerpRiskGuardrails({
    side: 'LONG',
    collateralUsd: 100,
    leverage: 3,
    entryPriceUsd: 2.0,
  });
  assert.equal(safe.allowed, true);
  assert.equal(safe.notionalUsd, 300);
  assert.ok(safe.liquidationBufferPct > 20);

  // Honest Testnet availability guard
  const perps = new PerpsRouterService({ getNetwork: () => 'testnet' });
  await assert.rejects(
    () =>
      perps.openPerpPosition({
        identityId: '0xvault',
        market: 'SUI-PERP',
        side: 'LONG',
        collateralUsd: 50,
        leverage: 3,
      }),
    /TESTNET_VENUE_UNAVAILABLE/
  );
});

test('YieldProtocolRouterService ranks Sui yield/LP/LST opportunities and enforces honest Testnet guard', async () => {
  const yieldRouter = new YieldProtocolRouterService({ getNetwork: () => 'testnet' });
  const list = await yieldRouter.listOpportunities({ asset: 'SUI' });
  assert.ok(list.count >= 4);
  assert.ok(list.opportunities[0]!.estimatedApyPct >= list.opportunities[list.count - 1]!.estimatedApyPct);

  await assert.rejects(
    () => yieldRouter.stakeLst({ amountSui: 5, targetLst: 'afSUI' }),
    /TESTNET_VENUE_UNAVAILABLE/
  );
});
