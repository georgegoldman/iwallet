import assert from 'node:assert/strict';
import test from 'node:test';
import { Transaction } from '@mysten/sui/transactions';
import {
  SpotProtocolRouterService,
  normalizeSpotProtocolId,
  splitBaseAmountByWeights,
} from './spot-router.service.js';
import { evaluatePerpRiskGuardrails, PerpsRouterService } from './perps-router.service.js';
import { YieldProtocolRouterService } from './yield-router.service.js';
import { buildReceiptFromStep } from '../agent/receipts.js';
import {
  parsePureDeepBookReadFastPath,
  tryDeterministicToolReply,
} from '../agent/context-engine.js';
import { TokenRegistryService } from '../wallet/token-registry.service.js';

test('SpotProtocolRouterService races Cetus, Aftermath, 7K, Bluefin Spot, and DeepBook V3 and selects best output', async () => {
  const router = new SpotProtocolRouterService({
    getNetwork: () => 'mainnet',
    getDeepBookQuoteFn: (async () => ({
      poolKey: 'SUI_USDC',
      fromAsset: 'SUI',
      toAsset: 'USDC',
      inputAmount: 10,
      estimatedOutput: 18.4,
      minOutput: 18.2,
      effectivePrice: 1.84,
      takerFeeRate: 0.001,
      executionMode: 'DIRECT_SWAP',
      direction: 'BASE_TO_QUOTE',
    })) as any,
    quoteCetusFn: async (req) => ({
      protocol: 'cetus_aggregator',
      backingAdapter: 'cetus_sdk_v3',
      network: req.network,
      estimatedOutputBase: 18_750_000n, // 18.75 USDC
      priceImpactBps: 12,
      feeBps: 25,
      routePath: ['CETUS:SUI->USDC'],
      subProtocols: ['CETUS'],
      sdkPayload: { kind: 'cetus', network: req.network, routerData: { mock: 'cetus' } as any },
    }),
    quoteAftermathFn: async (req) => ({
      protocol: 'aftermath_router',
      backingAdapter: 'aftermath_sdk',
      network: req.network,
      estimatedOutputBase: 18_600_000n, // 18.60 USDC
      priceImpactBps: 14,
      feeBps: 25,
      routePath: ['Aftermath:SUI->USDC'],
      subProtocols: ['Aftermath'],
      sdkPayload: { kind: 'aftermath', network: req.network, completeRoute: { mock: 'af' } as any },
    }),
    quoteSevenKFn: async (req) => ({
      protocol: 'sevenk_aggregator',
      backingAdapter: 'bluefin7k_sdk',
      network: 'mainnet',
      estimatedOutputBase: 18_820_000n, // 18.82 USDC
      priceImpactBps: 9,
      feeBps: 0,
      routePath: ['cetus:SUI->USDC', 'bluefin:SUI->USDC'],
      subProtocols: ['cetus', 'bluefin'],
      sdkPayload: { kind: 'sevenk', network: 'mainnet', quoteResponse: { mock: '7k' } as any },
    }),
    quoteBluefinFn: async (req) => ({
      protocol: 'bluefin_spot',
      backingAdapter: 'bluefin7k_sdk',
      network: 'mainnet',
      estimatedOutputBase: 18_910_000n, // 18.91 USDC (winner!)
      priceImpactBps: 6,
      feeBps: 5,
      routePath: ['bluefin:SUI->USDC'],
      subProtocols: ['bluefin'],
      sdkPayload: { kind: 'sevenk', network: 'mainnet', quoteResponse: { mock: 'bluefin' } as any },
    }),
  });

  const res = await router.getBestSwapQuote({
    fromAsset: 'SUI',
    toAsset: 'USDC',
    amount: 10,
    allowBlendedSplit: false,
  });
  assert.equal(res.comparedVenues, 5);
  assert.equal(res.bestRoute.protocol, 'bluefin_spot');
  assert.equal(res.bestRoute.estimatedOutput, 18.91);
  assert.equal(res.bestExecutableRoute?.protocol, 'bluefin_spot');

  // Explicit preferredProtocol override works for every venue alias
  assert.equal(normalizeSpotProtocolId('7k'), 'sevenk_aggregator');
  assert.equal(normalizeSpotProtocolId('bluefin'), 'bluefin_spot');
  assert.equal(normalizeSpotProtocolId('cetus'), 'cetus_aggregator');
  assert.equal(normalizeSpotProtocolId('aftermath'), 'aftermath_router');
  assert.equal(normalizeSpotProtocolId('split'), 'blended');

  const forced7k = await router.getBestSwapQuote({
    fromAsset: 'SUI',
    toAsset: 'USDC',
    amount: 10,
    preferredProtocol: '7k',
  });
  assert.equal(forced7k.bestRoute.protocol, 'sevenk_aggregator');
  assert.equal(forced7k.bestRoute.estimatedOutput, 18.82);
});

test('SpotProtocolRouterService selects blended multi-venue split when splitting reduces price impact and composes 1 atomic PTB', async () => {
  // Simulate concave liquidity curve on both Cetus and Aftermath:
  // Full 100 SUI on single venue incurs slippage (180 USDC on Cetus, 179 USDC on Aftermath),
  // whereas 50 SUI on Cetus (94 USDC) + 50 SUI on Aftermath (93.5 USDC) = 187.5 USDC (+416 bps)!
  const curvedOutput = (amountBase: bigint, baseRateUsdcPerSui: number): bigint => {
    const sui = Number(amountBase) / 1e9;
    const impactFactor = Math.max(0.75, 1 - sui * 0.0012);
    return BigInt(Math.round(sui * baseRateUsdcPerSui * impactFactor * 1e6));
  };

  const appendedVenues: Array<{ kind: string; txMutated: boolean }> = [];

  const router = new SpotProtocolRouterService({
    getNetwork: () => 'mainnet',
    getDeepBookQuoteFn: (async () => {
      throw new Error('No direct DeepBook pool for test');
    }) as any,
    quoteCetusFn: async (req) => ({
      protocol: 'cetus_aggregator',
      backingAdapter: 'cetus_sdk_v3',
      network: req.network,
      estimatedOutputBase: curvedOutput(req.amountBase, 2.0),
      priceImpactBps: Number(req.amountBase / 10_000_000_000n) * 12,
      feeBps: 25,
      routePath: ['CETUS:SUI->USDC'],
      subProtocols: ['CETUS'],
      sdkPayload: { kind: 'cetus', network: req.network, routerData: { mock: 'cetus' } as any },
    }),
    quoteAftermathFn: async (req) => ({
      protocol: 'aftermath_router',
      backingAdapter: 'aftermath_sdk',
      network: req.network,
      estimatedOutputBase: curvedOutput(req.amountBase, 1.99),
      priceImpactBps: Number(req.amountBase / 10_000_000_000n) * 12,
      feeBps: 25,
      routePath: ['Aftermath:SUI->USDC'],
      subProtocols: ['Aftermath'],
      sdkPayload: { kind: 'aftermath', network: req.network, completeRoute: { mock: 'af' } as any },
    }),
    quoteSevenKFn: async () => null,
    quoteBluefinFn: async () => null,
    appendVenueSwapFn: async (params) => {
      // Simulate Aftermath returning a fresh cloned Transaction while Cetus mutates in place
      appendedVenues.push({
        kind: params.sdkPayload.kind,
        txMutated: params.sdkPayload.kind !== 'aftermath',
      });
      const outCoin = params.tx.moveCall({
        target: '0x2::coin::zero',
        typeArguments: ['0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC'],
        arguments: [],
      });
      return { tx: params.tx, outputCoin: outCoin };
    },
  });

  const quoted = await router.getBestSwapQuote({
    fromAsset: 'SUI',
    toAsset: 'USDC',
    amount: 100,
    allowBlendedSplit: true,
  });

  assert.equal(quoted.bestRoute.protocol, 'blended');
  assert.equal(quoted.bestRoute.executionStrategy, 'blended_split');
  assert.equal(quoted.blendedEvaluation?.selected, true);
  assert.ok((quoted.bestRoute.blendedImprovementBps ?? 0) > 100);
  assert.equal(quoted.bestRoute.blendedLegs?.length, 2);

  // Verify exact bigint weight splitting leaves zero dust
  const splitParts = splitBaseAmountByWeights(100_000_000_003n, [70, 30]);
  assert.equal(splitParts[0]! + splitParts[1]!, 100_000_000_003n);

  // Compose into ONE single atomic Sui PTB and verify Aftermath runs BEFORE Cetus + SplitCoins & MergeCoins exist
  const tx = new Transaction();
  const fakeInput = tx.moveCall({
    target: '0x2::coin::zero',
    typeArguments: ['0x2::sui::SUI'],
    arguments: [],
  });
  const built = await router.appendSpotSwapToTx({
    tx,
    route: quoted.bestRoute,
    withdrawnCoin: fakeInput,
    walletAddress: '0x0000000000000000000000000000000000000000000000000000000000000001',
    slippageBps: 100,
  });

  assert.ok(built.outputCoin);
  assert.equal(appendedVenues.length, 2);
  assert.equal(appendedVenues[0]!.kind, 'aftermath', 'Aftermath leg must run first before in-place venues');
  assert.equal(appendedVenues[1]!.kind, 'cetus');

  const commands = (built.tx.getData() as any).commands as Array<Record<string, any>>;
  assert.ok(commands.some((c) => c.$kind === 'SplitCoins'), 'Blended atomic PTB must split input coin');
  assert.ok(commands.some((c) => c.$kind === 'MergeCoins'), 'Blended atomic PTB must merge leg output coins');
});

test('SpotProtocolRouterService resolves long-tail tokens and handles Testnet vs Mainnet execution honesty', async () => {
  const customMeme =
    '0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc::pepesui::PEPESUI';
  const registry = new TokenRegistryService({
    getNetwork: () => 'testnet',
    lookupLaunchedToken: async () => null,
    fetchExternalList: async () => null,
    searchDexScreener: async (q) =>
      q === 'PEPESUI'
        ? {
            pairs: [
              {
                chainId: 'sui',
                dexId: 'cetus',
                liquidity: { usd: 88_000 },
                baseToken: { address: customMeme, symbol: 'PEPESUI', name: 'Pepe Sui' },
              },
            ],
          }
        : { pairs: [] },
    fetchRpcCoinMetadata: async (coinType) =>
      coinType === customMeme
        ? { symbol: 'PEPESUI', name: 'Pepe Sui', decimals: 9, iconUrl: null }
        : null,
  });

  const router = new SpotProtocolRouterService({
    tokenRegistry: registry,
    getNetwork: () => 'testnet',
    getDeepBookQuoteFn: (async () => {
      throw new Error('No testnet pool');
    }) as any,
    quoteCetusFn: async (req) =>
      req.network === 'mainnet'
        ? {
            protocol: 'cetus_aggregator',
            backingAdapter: 'cetus_sdk_v3',
            network: 'mainnet',
            estimatedOutputBase: 42_000_000_000_000n,
            priceImpactBps: 45,
            feeBps: 25,
            routePath: ['CETUS:SUI->PEPESUI'],
            subProtocols: ['CETUS'],
            sdkPayload: { kind: 'cetus', network: 'mainnet', routerData: {} as any },
          }
        : null,
    quoteAftermathFn: async () => null,
    quoteSevenKFn: async () => null,
    quoteBluefinFn: async () => null,
  });

  // Live Mainnet market quote for long-tail token works even while active network is testnet
  const quote = await router.getBestSwapQuote({ fromAsset: 'SUI', toAsset: 'PEPESUI', amount: 5 });
  assert.equal(quote.quoteNetwork, 'mainnet');
  assert.equal(quote.toToken.coinType, customMeme);
  assert.equal(quote.bestRoute.protocol, 'cetus_aggregator');
  assert.equal(quote.bestRoute.executableOnActiveNetwork, false);

  // Attempting to execute a mainnet-only long-tail swap on testnet reports honest TESTNET_VENUE_UNAVAILABLE
  await assert.rejects(
    () => router.executeSpotSwap({ fromAsset: 'SUI', toAsset: 'PEPESUI', amount: 5 }),
    /TESTNET_VENUE_UNAVAILABLE/
  );
});

test('buildReceiptFromStep builds rich SWAP receipts for single-venue and blended spot swaps', () => {
  const blendedReceipt = buildReceiptFromStep({
    tool: 'execute_spot_swap',
    args: { fromAsset: 'SUI', toAsset: 'USDC', amount: 100 },
    result: JSON.stringify({
      status: 'CONFIRMED',
      digest: 'DigestBlended12345',
      network: 'mainnet',
      executedProtocol: 'blended',
      executionStrategy: 'blended_split',
      fromAsset: 'SUI',
      toAsset: 'USDC',
      inputAmount: 100,
      estimatedOutput: 187.5,
      priceImpactBps: 18,
      venuesCompared: 4,
      blendedImprovementBps: 35,
      blendedLegs: [
        { protocol: 'cetus_aggregator', weightPct: 60, estimatedOutput: 112.5 },
        { protocol: 'bluefin_spot', weightPct: 40, estimatedOutput: 75.0 },
      ],
      identityId: '0xvault123',
    }),
  });

  assert.ok(blendedReceipt);
  assert.equal(blendedReceipt.type, 'SWAP');
  assert.match(blendedReceipt.title, /Blended Multi-Venue Split/);
  assert.ok(blendedReceipt.metrics.some((m) => m.label === 'Blended Gain' && m.value.includes('+35 bps')));
  assert.ok(blendedReceipt.metrics.some((m) => m.label === 'Venue' && m.value.includes('60% Cetus Aggregator + 40% Bluefin Spot')));
  assert.equal(blendedReceipt.transactions[0]?.suiscanUrl, 'https://suiscan.xyz/mainnet/tx/DigestBlended12345');
});

test('parsePureDeepBookReadFastPath routes general/long-tail quotes to get_best_swap_quote and respects exclusive venue requests', () => {
  const lofi = parsePureDeepBookReadFastPath('Quote 5 SUI to LOFI');
  assert.deepEqual(lofi, {
    tool: 'get_best_swap_quote',
    args: { fromAsset: 'SUI', toAsset: 'LOFI', amount: 5 },
  });

  const blue = parsePureDeepBookReadFastPath('Get the best quote for 10 SUI to BLUE');
  assert.deepEqual(blue, {
    tool: 'get_best_swap_quote',
    args: { fromAsset: 'SUI', toAsset: 'BLUE', amount: 10 },
  });

  // Swapping INTO token CETUS without saying "on Cetus" races ALL venues
  const cetusToken = parsePureDeepBookReadFastPath('Quote 10 SUI to CETUS');
  assert.deepEqual(cetusToken, {
    tool: 'get_best_swap_quote',
    args: { fromAsset: 'SUI', toAsset: 'CETUS', amount: 10 },
  });

  // Exclusive Bluefin request locks preferredProtocol='bluefin_spot'
  const bluefinOnly = parsePureDeepBookReadFastPath('Quote 10 SUI to USDC exclusively on Bluefin');
  assert.deepEqual(bluefinOnly, {
    tool: 'get_best_swap_quote',
    args: { fromAsset: 'SUI', toAsset: 'USDC', amount: 10, preferredProtocol: 'bluefin_spot' },
  });

  // Explicit DeepBook request routes to get_deepbook_quote
  const dbOnly = parsePureDeepBookReadFastPath('Quote 10 SUI to USDC on DeepBook');
  assert.deepEqual(dbOnly, {
    tool: 'get_deepbook_quote',
    args: { fromAsset: 'SUI', toAsset: 'USDC', amount: 10 },
  });

  // Deterministic reply formats blended split + compared venues cleanly
  const reply = tryDeterministicToolReply(
    [
      {
        tool: 'get_best_swap_quote',
        args: { fromAsset: 'SUI', toAsset: 'BLUE', amount: 10 },
        result: JSON.stringify({
          quoteNetwork: 'mainnet',
          inputAmount: 10,
          fromToken: { symbol: 'SUI' },
          toToken: { symbol: 'BLUE' },
          bestRoute: {
            protocol: 'blended',
            estimatedOutput: 1484.7,
            minOutput: 1469.85,
            executableOnActiveNetwork: false,
            blendedImprovementBps: 3,
            blendedLegs: [
              { protocol: 'cetus_aggregator', weightPct: 70 },
              { protocol: 'aftermath_router', weightPct: 30 },
            ],
          },
          allRoutes: [
            { protocol: 'blended', estimatedOutput: 1484.7 },
            { protocol: 'cetus_aggregator', estimatedOutput: 1484.22 },
            { protocol: 'aftermath_router', estimatedOutput: 1481.62 },
            { protocol: 'bluefin_spot', estimatedOutput: 1481.58 },
          ],
        }),
      },
    ],
    'Get the best quote for 10 SUI to BLUE'
  );
  assert.ok(reply);
  assert.match(reply, /Blended Split \(70% Cetus Aggregator \+ 30% Aftermath Router, \+3 bps/);
  assert.match(reply, /Compared:/);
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

test('SpotProtocolRouterService optimizes gas & low-fee DEX routing within tight <=5 bps output bands', async () => {
  const router = new SpotProtocolRouterService({
    getNetwork: () => 'mainnet',
    getDeepBookQuoteFn: (async () => ({
      poolKey: 'SUI_USDC',
      fromAsset: 'SUI',
      toAsset: 'USDC',
      inputAmount: 10,
      estimatedOutput: 18.80, // 1-hop direct CLOB (low gas + 5 bps fee)
      minOutput: 18.6,
      effectivePrice: 1.88,
      takerFeeRate: 0.0005,
      executionMode: 'DIRECT_SWAP',
      direction: 'BASE_TO_QUOTE',
    })) as any,
    quoteCetusFn: async (req) => ({
      protocol: 'cetus_aggregator',
      backingAdapter: 'cetus_sdk_v3',
      network: req.network,
      estimatedOutputBase: 18_803_000n, // +1.6 bps gross, but 4 heavy hops & 35 bps fee!
      priceImpactBps: 18,
      feeBps: 35,
      routePath: ['POOL1', 'POOL2', 'POOL3', 'POOL4'],
      subProtocols: ['cetus', 'turbos', 'kriya', 'flowx'],
      sdkPayload: { kind: 'cetus', network: req.network, routerData: { mock: 'cetus-4hop' } as any },
    }),
    quoteAftermathFn: async () => null,
    quoteSevenKFn: async () => null,
    quoteBluefinFn: async () => null,
  });

  const res = await router.getBestSwapQuote({
    fromAsset: 'SUI',
    toAsset: 'USDC',
    amount: 10,
    allowBlendedSplit: false,
  });
  assert.equal(res.bestRoute.protocol, 'deepbook_v3');
  assert.equal(res.bestRoute.gasOptimization?.quickLowFeeDirect, true);
  assert.equal(res.bestRoute.gasOptimization?.hopCount, 1);
  assert.ok(
    (res.gasOptimizationSummary?.estimatedGasSavingsPct ?? 0) >= 50,
    `Expected >=50% gas savings vs 4-hop route, got ${res.gasOptimizationSummary?.estimatedGasSavingsPct}%`
  );
});
