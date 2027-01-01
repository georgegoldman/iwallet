import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Transaction } from '@mysten/sui/transactions';
import {
  buildAtomicTopUpPtbLegs,
  decimalToBaseUnitsBigInt,
  planSuiVaultShortfallTopUp,
  SUI_NATIVE_COIN_TYPE,
  type SuiSpotQuoteFn,
  type SuiVaultHoldingCandidate,
} from './sui-ptb-auto-topup.service.js';
import { prepareOrExecuteAtomicPtbBundle } from '../orchestrator/ptb-assembler.js';
import { NearIntentsService } from '../near-intents/near-intents.service.js';
import { normalizeVoiceAsrTranscript } from '../live-voice/live-voice.service.js';
import { classifyTurnDomains } from '../agent/context-engine.js';
import { classifyMcpError } from '../mcp/tools/envelope.js';
import { unwrapUserActionableToolError } from '../agent/user-error-sanitizer.js';
import {
  detectDirectSingleCommitFastLane,
  pruneRedundantSelfSendAfterSwap,
} from '../orchestrator/scheduler.js';
import { SUI_USDC_MAINNET_TYPE } from '../utils/constants.js';
import { runAsUser, type AuthUser } from '../auth/user-context.js';
import type { BestSpotQuoteResult } from './spot-router.service.js';

const LOFI_COIN_TYPE =
  '0xf22da9a24ad027cccb5f2d496cbe91de953d363513db08a3a734d361c7c17503::LOFI::LOFI';
const RECIPIENT_ADDR = '0x' + 'aa'.repeat(32);
const IDENTITY_ID = '0x' + 'bb'.repeat(32);
const DEPOSIT_ADDR = '0x' + 'cc'.repeat(32);

const TEST_USER: AuthUser = {
  kind: 'user',
  sub: 'user-ptb-topup-test',
  gmail: 'topup@iwallet.sui',
  address: '0x' + '11'.repeat(32),
  agentId: IDENTITY_ID,
};

/**
 * Deterministic mock Sui DEX spot quoter:
 * - 1 USDC = 1.0 SUI
 * - 1 LOFI = 0.005 SUI (200 LOFI = 1.0 SUI)
 * - 1 LOFI = 0.005 USDC (200 LOFI = 1.0 USDC)
 */
const mockSpotQuoteFn: SuiSpotQuoteFn = async ({ fromAsset, toAsset, amount, slippageBps = 150 }) => {
  const numericAmount = Number(amount);
  const fromLower = fromAsset.toLowerCase();
  const toLower = toAsset.toLowerCase();
  const isFromUsdc = fromLower.includes('usdc');
  const isFromLofi = fromLower.includes('lofi');
  const isToSui = toLower.includes('::sui::sui') || toLower === 'sui';
  const isToUsdc = toLower.includes('usdc');

  const fromDec = isFromUsdc ? 6 : 9;
  const toDec = isToUsdc ? 6 : 9;
  const fromSym = isFromUsdc ? 'USDC' : isFromLofi ? 'LOFI' : 'SUI';
  const toSym = isToSui ? 'SUI' : isToUsdc ? 'USDC' : 'LOFI';

  let rate = 1;
  if (isFromUsdc && isToSui) rate = 1.0;
  else if (isFromLofi && isToSui) rate = 0.005;
  else if (isFromLofi && isToUsdc) rate = 0.005;
  else if (!isFromUsdc && !isFromLofi && isToUsdc) rate = 1.0;

  const estOut = numericAmount * rate;
  const minOut = estOut * (1 - slippageBps / 10_000);
  const inputAmountBase = decimalToBaseUnitsBigInt(numericAmount, fromDec).toString();
  const outputAmountBase = decimalToBaseUnitsBigInt(estOut, toDec).toString();

  const bestRoute = {
    protocol: 'cetus' as const,
    backingAdapter: 'cetus_aggregator_sdk',
    executionStrategy: 'single_venue' as const,
    executableOnActiveNetwork: true,
    fromAsset: fromSym,
    toAsset: toSym,
    inputAmount: numericAmount,
    inputAmountBase,
    estimatedOutput: estOut,
    outputAmountBase,
    minOutput: minOut,
    effectivePrice: rate,
    priceImpactBps: 12,
    feeBps: 25,
    routePath: [fromSym, toSym],
    subProtocols: ['Cetus'],
    latencyMs: 5,
    score: estOut,
  };

  return {
    network: 'mainnet',
    fromToken: {
      symbol: fromSym,
      coinType: isFromUsdc ? SUI_USDC_MAINNET_TYPE : isFromLofi ? LOFI_COIN_TYPE : SUI_NATIVE_COIN_TYPE,
      decimals: fromDec,
    },
    toToken: {
      symbol: toSym,
      coinType: isToSui ? SUI_NATIVE_COIN_TYPE : SUI_USDC_MAINNET_TYPE,
      decimals: toDec,
    },
    inputAmount: numericAmount,
    slippageBps,
    bestRoute,
    bestExecutableRoute: bestRoute,
    allRoutes: [bestRoute],
    failedVenues: [],
    comparedAt: new Date().toISOString(),
  } as unknown as BestSpotQuoteResult;
};

describe('Single-PTB Sui Vault Shortfall Auto-TopUp (LOFI / USDC -> SUI + Pay)', () => {
  it('plans full_swap using USDC by default or LOFI when preferred, and shortfall_merge when LOFI alone only covers the shortfall', async () => {
    const requiredSuiRaw = decimalToBaseUnitsBigInt(1.177373, 9);
    const existingSuiRaw = decimalToBaseUnitsBigInt(0.197088, 9);

    const holdingsRich: SuiVaultHoldingCandidate[] = [
      {
        symbol: 'SUI',
        coinType: SUI_NATIVE_COIN_TYPE,
        decimals: 9,
        balanceRaw: existingSuiRaw,
        balanceHuman: 0.197088,
      },
      {
        symbol: 'USDC',
        coinType: SUI_USDC_MAINNET_TYPE,
        decimals: 6,
        balanceRaw: decimalToBaseUnitsBigInt(2.7, 6),
        balanceHuman: 2.7,
      },
      {
        symbol: 'LOFI',
        coinType: LOFI_COIN_TYPE,
        decimals: 9,
        balanceRaw: decimalToBaseUnitsBigInt(500, 9), // worth 2.5 SUI
        balanceHuman: 500,
      },
    ];

    // 1. Default priority picks USDC (full_swap, 1-leg PTB, keeps 0.197088 SUI untouched)
    const defaultPlan = await planSuiVaultShortfallTopUp({
      targetSymbol: 'SUI',
      targetCoinType: SUI_NATIVE_COIN_TYPE,
      targetDecimals: 9,
      requiredTargetRaw: requiredSuiRaw,
      existingTargetRaw: existingSuiRaw,
      vaultHoldings: holdingsRich,
      spotQuoteFn: mockSpotQuoteFn,
    });
    assert.ok(defaultPlan);
    assert.equal(defaultPlan.fundingSymbol, 'USDC');
    assert.equal(defaultPlan.mode, 'full_swap');
    assert.equal(defaultPlan.requiredTargetBaseUnits, requiredSuiRaw.toString());
    assert.ok(defaultPlan.minSwapOutputUi >= 1.177373);

    // 2. User explicitly asks to use LOFI -> prioritizes LOFI!
    const lofiPreferredPlan = await planSuiVaultShortfallTopUp({
      targetSymbol: 'SUI',
      targetCoinType: SUI_NATIVE_COIN_TYPE,
      targetDecimals: 9,
      requiredTargetRaw: requiredSuiRaw,
      existingTargetRaw: existingSuiRaw,
      vaultHoldings: holdingsRich,
      preferredFundingAsset: 'LOFI',
      spotQuoteFn: mockSpotQuoteFn,
    });
    assert.ok(lofiPreferredPlan);
    assert.equal(lofiPreferredPlan.fundingSymbol, 'LOFI');
    assert.equal(lofiPreferredPlan.mode, 'full_swap');
    const lofiFullLegs = buildAtomicTopUpPtbLegs({
      plan: lofiPreferredPlan,
      recipientAddress: RECIPIENT_ADDR,
    });
    assert.equal(lofiFullLegs.length, 1);
    assert.equal(lofiFullLegs[0]?.kind, 'spot_aggregator_swap');
    if (lofiFullLegs[0]?.kind === 'spot_aggregator_swap') {
      assert.equal(lofiFullLegs[0].transferOutputTo?.recipientAddress, RECIPIENT_ADDR);
      assert.equal(lofiFullLegs[0].transferOutputTo?.exactOutputAmountBase, requiredSuiRaw.toString());
    }

    // 3. Tight LOFI balance (210 LOFI = 1.05 SUI) cannot cover full 1.177373 SUI alone,
    //    but DOES cover the 0.980285 SUI shortfall when merged with existing 0.197088 SUI in 1 PTB!
    const holdingsTightLofi: SuiVaultHoldingCandidate[] = [
      holdingsRich[0]!,
      {
        symbol: 'LOFI',
        coinType: LOFI_COIN_TYPE,
        decimals: 9,
        balanceRaw: decimalToBaseUnitsBigInt(210, 9),
        balanceHuman: 210,
      },
    ];
    const mergePlan = await planSuiVaultShortfallTopUp({
      targetSymbol: 'SUI',
      targetCoinType: SUI_NATIVE_COIN_TYPE,
      targetDecimals: 9,
      requiredTargetRaw: requiredSuiRaw,
      existingTargetRaw: existingSuiRaw,
      vaultHoldings: holdingsTightLofi,
      spotQuoteFn: mockSpotQuoteFn,
    });
    assert.ok(mergePlan);
    assert.equal(mergePlan.fundingSymbol, 'LOFI');
    assert.equal(mergePlan.mode, 'shortfall_merge');
    assert.equal(mergePlan.existingTargetUsedBaseUnits, existingSuiRaw.toString());

    const mergeLegs = buildAtomicTopUpPtbLegs({
      plan: mergePlan,
      recipientAddress: RECIPIENT_ADDR,
    });
    assert.equal(mergeLegs.length, 2);
    assert.equal(mergeLegs[0]?.kind, 'spot_aggregator_swap');
    assert.equal(mergeLegs[1]?.kind, 'transfer');
    if (mergeLegs[1]?.kind === 'transfer') {
      assert.equal(mergeLegs[1].mergeSwapOutputTaskId, 'atomic_topup_swap');
      assert.equal(mergeLegs[1].exactTotalAmountBase, requiredSuiRaw.toString());
      assert.equal(mergeLegs[1].amountInBaseUnits, existingSuiRaw.toString());
    }
  });

  it('assembles and executes a 2-leg shortfall_merge (LOFI -> SUI + merge existing 0.197 SUI -> pay exact 1.177 SUI) inside ONE atomic Sui PTB', async () => {
    const requiredSuiRaw = decimalToBaseUnitsBigInt(1.177373, 9);
    const existingSuiRaw = decimalToBaseUnitsBigInt(0.197088, 9);
    const plan = await planSuiVaultShortfallTopUp({
      targetSymbol: 'SUI',
      targetCoinType: SUI_NATIVE_COIN_TYPE,
      targetDecimals: 9,
      requiredTargetRaw: requiredSuiRaw,
      existingTargetRaw: existingSuiRaw,
      vaultHoldings: [
        {
          symbol: 'SUI',
          coinType: SUI_NATIVE_COIN_TYPE,
          decimals: 9,
          balanceRaw: existingSuiRaw,
          balanceHuman: 0.197088,
        },
        {
          symbol: 'LOFI',
          coinType: LOFI_COIN_TYPE,
          decimals: 9,
          balanceRaw: decimalToBaseUnitsBigInt(210, 9),
          balanceHuman: 210,
        },
      ],
      spotQuoteFn: mockSpotQuoteFn,
    });
    assert.ok(plan && plan.mode === 'shortfall_merge');

    const legs = buildAtomicTopUpPtbLegs({
      plan,
      recipientAddress: RECIPIENT_ADDR,
    });

    const withdrawnAssets: string[] = [];
    const transferredTo: string[] = [];
    let sponsorCalls = 0;

    const execRes = await runAsUser(TEST_USER, () =>
      prepareOrExecuteAtomicPtbBundle({
        legs,
        allowSingleLeg: true,
        deps: {
          resolveAgent: async () =>
            ({
              name: 'georgegoldman',
              identity_id: IDENTITY_ID,
              identity_hash_hex: '0x' + '22'.repeat(32),
              custody_mode: 'legacy-server',
            }) as any,
          withVaultLock: async (_id, fn) => fn(),
          spotRouter: {
            getBestSwapQuote: mockSpotQuoteFn,
            appendSpotSwapToTx: async ({ tx }: any) => {
              const outCoin = tx.splitCoins(tx.gas, [tx.pure.u64(1_020_000_000n)])[0];
              return { tx, outputCoin: outCoin };
            },
          } as any,
          buildServerWithdrawal: async (tx: Transaction, p: any) => {
            withdrawnAssets.push(String(p.asset));
            const c = tx.splitCoins(tx.gas, [tx.pure.u64(BigInt(p.amountInBaseUnits || 1n))])[0];
            return {
              withdrawnCoin: c,
              identityId: IDENTITY_ID,
              resolvedCoinType: String(p.asset),
              resolvedBagKey: String(p.asset),
              packageId: '0x' + '99'.repeat(32),
              agent: { name: 'georgegoldman' },
            } as any;
          },
          appendTransfer: (_tx, p) => {
            transferredTo.push(p.recipientAddress);
          },
          appendUnstage: () => {},
          attachTraceLink: () => {},
          simulateTransaction: async () => ({ ok: true, gasUsedMist: 5_000_000n }),
          sponsorAndSign: async () => {
            sponsorCalls += 1;
            return {
              $kind: 'Transaction',
              Transaction: { digest: 'AtomicTopUpDigest111' },
            } as any;
          },
          waitForTransaction: async () => {},
          recordTransaction: async () => true,
        },
      })
    );

    assert.equal(execRes.status, 'CONFIRMED');
    if (execRes.status === 'CONFIRMED') {
      assert.equal(execRes.digest, 'AtomicTopUpDigest111');
    }
    // Single atomic Sui transaction!
    assert.equal(sponsorCalls, 1);
    // Leg 0 withdrew LOFI, Leg 1 withdrew existing SUI — merged & sent to RECIPIENT_ADDR in 1 PTB
    assert.equal(withdrawnAssets.length, 2);
    assert.ok(withdrawnAssets[0]?.toLowerCase().includes('lofi'));
    assert.ok(withdrawnAssets[1]?.toLowerCase().includes('sui'));
    assert.deepEqual(transferredTo, [RECIPIENT_ADDR]);
  });

  it('automatically attaches single-PTB atomicTopUp in NearIntentsService when SUI is 0.197 < 1.177 but vault holds LOFI / USDC', async () => {
    const mockFetch: typeof fetch = (async (url: string | URL) => {
      const s = String(url);
      if (s.includes('/v0/tokens')) {
        return new Response(
          JSON.stringify([
            {
              assetId: 'nep141:sui.omft.near',
              decimals: 9,
              blockchain: 'sui',
              symbol: 'SUI',
              price: 1.0,
              contractAddress: SUI_NATIVE_COIN_TYPE,
            },
            {
              assetId: 'nep141:sui-usdc.omft.near',
              decimals: 6,
              blockchain: 'sui',
              symbol: 'USDC',
              price: 1.0,
              contractAddress: SUI_USDC_MAINNET_TYPE,
            },
            {
              assetId: 'nep245:v2_1.omni.hot.tg:1100_xlm',
              decimals: 7,
              blockchain: 'stellar',
              symbol: 'XLM',
              price: 0.12,
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (s.includes('/v0/quote')) {
        return new Response(
          JSON.stringify({
            correlationId: 'corr-lofi-topup',
            quote: {
              amountIn: '1177373000',
              amountInFormatted: '1.177373',
              amountInUsd: '1.18',
              amountOut: '98000000',
              amountOutFormatted: '9.8',
              amountOutUsd: '1.17',
              minAmountOut: '97000000',
              timeEstimate: 25,
              depositAddress: DEPOSIT_ADDR,
              deadline: new Date(Date.now() + 600_000).toISOString(),
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const svc = new NearIntentsService(mockFetch, {
      suiSpotQuoteFn: mockSpotQuoteFn,
      checkOriginBalanceOnChainFn: async ({ symbol }) => {
        const s = String(symbol || '').toUpperCase();
        if (s === 'LOFI') return { available: 500 };
        if (s === 'USDC') return { available: 2.7 };
        return { available: 0.197088 };
      },
      lookupSuiVaultHoldingsFn: async () => [
        {
          symbol: 'SUI',
          coinType: SUI_NATIVE_COIN_TYPE,
          decimals: 9,
          balanceRaw: decimalToBaseUnitsBigInt(0.197088, 9),
          balanceHuman: 0.197088,
        },
        {
          symbol: 'USDC',
          coinType: SUI_USDC_MAINNET_TYPE,
          decimals: 6,
          balanceRaw: decimalToBaseUnitsBigInt(2.7, 6),
          balanceHuman: 2.7,
        },
        {
          symbol: 'LOFI',
          coinType: LOFI_COIN_TYPE,
          decimals: 9,
          balanceRaw: decimalToBaseUnitsBigInt(500, 9),
          balanceHuman: 500,
        },
      ],
    });

    const quote = await svc.requestQuote({
      originAsset: 'SUI',
      originChain: 'sui',
      destinationAsset: 'XLM',
      destinationChain: 'stellar',
      amount: 1.177373,
      swapType: 'EXACT_INPUT',
      dry: false,
      recipient: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
      refundTo: IDENTITY_ID,
      principalKey: 'user:test',
      user: TEST_USER,
      suiVaultId: IDENTITY_ID,
      preferredFundingAsset: 'LOFI',
    });

    assert.equal(quote.fundingPlan?.rail, 'sui_vault');
    if (quote.fundingPlan?.rail === 'sui_vault') {
      assert.ok(quote.fundingPlan.atomicTopUp, 'Expected atomicTopUp to cover SUI shortfall from LOFI');
      assert.equal(quote.fundingPlan.atomicTopUp?.fundingSymbol, 'LOFI');
      assert.equal(quote.fundingPlan.atomicTopUp?.targetSymbol, 'SUI');
      assert.equal(quote.fundingPlan.depositAddress, DEPOSIT_ADDR);
    }

    // Composed LOFI -> XLM fuses preBridgeSuiSwap directly into fundingPlan.atomicTopUp (1 atomic PTB!)
    const composed = await svc.quoteOrPrepareUnifiedSwap({
      originAsset: 'LOFI',
      originChain: 'sui',
      destinationAsset: 'XLM',
      destinationChain: 'stellar',
      amount: 200,
      dry: false,
      recipient: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
      refundTo: IDENTITY_ID,
      principalKey: 'user:test',
      user: TEST_USER,
      suiVaultId: IDENTITY_ID,
    });
    assert.equal(composed.routeKind, 'composed_dex_near_intents');
    assert.equal(composed.nearIntentsQuote?.fundingPlan?.rail, 'sui_vault');
    if (composed.nearIntentsQuote?.fundingPlan?.rail === 'sui_vault') {
      assert.equal(composed.nearIntentsQuote.fundingPlan.atomicTopUp?.fundingSymbol, 'LOFI');
      assert.equal(composed.nearIntentsQuote.fundingPlan.atomicTopUp?.targetSymbol, 'USDC');
    }
  });

  it('repairs voice ASR garbles for "ex cellen t ac count" and split-bubble "2 00 lit tle fi ve loo king to X L M"', () => {
    const fixed1 = normalizeVoiceAsrTranscript(
      "I want to swa p 2 00 LOFI to XLM and I'm going to pro vide you the ex cellen t ac count so you ju st send it to it."
    );
    assert.match(fixed1, /swap 200 LOFI to XLM/i);
    assert.match(fixed1, /provide you the XLM account so you just send it/i);

    const fixed2 = normalizeVoiceAsrTranscript(
      "2 00 lit tle fi ve loo king to X L M and I'm going to pro vide the ad dress of the X L M where you need it."
    );
    assert.match(fixed2, /^200 LOFI token to XLM/i);
    assert.match(fixed2, /provide the address of the XLM/i);
  });

  it('keeps bare pasted Stellar G... address follow-up on near_intents and surfaces actionable bridge errors clearly', () => {
    const history = [
      { role: 'user' as const, content: 'So I want to swap 200 LOFI to XLM' },
      {
        role: 'assistant' as const,
        content:
          'The address "200littlefive" was not found on iWallet; please provide the Stellar address directly for the swap.',
      },
    ];
    const domains = classifyTurnDomains(
      'GC7HHEO2TX65AQ4COZKB36AYS6FGANYLCU43XLHQCS2MQ2WZZ7JMRMYB',
      history
    );
    assert.deepEqual(Array.from(domains), ['near_intents']);

    // Actionable bridge errors classify as VALIDATION_ERROR and are NEVER masked as generic problem text
    const minErr = classifyMcpError(
      new Error('Amount is too low for bridge, try at least 1.50 USDC')
    );
    assert.equal(minErr.code, 'VALIDATION_ERROR');
    const unwrapped = unwrapUserActionableToolError({
      tool: 'near_intents_prepare_swap',
      result: JSON.stringify({
        ok: false,
        errorCode: minErr.code,
        error: minErr.message,
        _mcp: { tool: 'near_intents_prepare_swap', server: 'wallet-kiosk-launch' },
      }),
    });
    assert.equal(unwrapped.handled, true);
    assert.equal(unwrapped.isInternal, false);
    assert.match(unwrapped.reply || '', /too low for bridge/i);
    assert.doesNotMatch(unwrapped.reply || '', /There was a problem completing your request/i);
  });

  it('fast-paths target-output LOFI->USDC swaps and prunes redundant self-vault send_asset tasks after a swap', async () => {
    const fastTarget = detectDirectSingleCommitFastLane('Convert my LOFI to 5 USDC');
    assert.ok(fastTarget);
    assert.equal(fastTarget?.capability, 'swap');
    assert.equal(fastTarget?.inputs.fromAsset, 'LOFI');
    assert.equal(fastTarget?.inputs.toAsset, 'USDC');
    assert.equal(fastTarget?.inputs.targetAmount, 5);

    const fastSelfVault = detectDirectSingleCommitFastLane(
      'Convert 200 LOFI to USDC into my vault'
    );
    assert.ok(fastSelfVault);
    assert.equal(fastSelfVault?.capability, 'swap');
    assert.equal(fastSelfVault?.inputs.amount, 200);

    const swapTask = {
      id: 't1',
      specialist: 'wallet' as const,
      capability: 'swap',
      goal: 'Convert LOFI to 5 USDC',
      inputs: { fromAsset: 'LOFI', toAsset: 'USDC', targetAmount: 5 },
      dependsOn: [],
      kind: 'commit' as const,
    };
    const selfSendTask = {
      id: 't2',
      specialist: 'wallet' as const,
      capability: 'send_asset',
      goal: 'Send 5 USDC to @georgegoldman',
      inputs: { recipientAddress: '@georgegoldman', asset: 'USDC', amount: 5 },
      dependsOn: ['t1'],
      kind: 'commit' as const,
    };
    const thirdPartySendTask = {
      id: 't3',
      specialist: 'wallet' as const,
      capability: 'send_asset',
      goal: 'Send 5 USDC to @david',
      inputs: { recipientAddress: '@david', asset: 'USDC', amount: 5 },
      dependsOn: ['t1'],
      kind: 'commit' as const,
    };

    // Prunes self-vault handle (@georgegoldman) while preserving third-party recipient (@david)
    const prunedSelf = await pruneRedundantSelfSendAfterSwap([swapTask, selfSendTask], {
      selfVaultId: IDENTITY_ID,
      resolveRecipientFn: async (raw) =>
        raw.toLowerCase().includes('georgegoldman')
          ? { status: 'invalid_address', reason: 'self_vault' }
          : { status: 'platform_exact', targetAddress: RECIPIENT_ADDR },
    });
    assert.equal(prunedSelf.length, 1);
    assert.equal(prunedSelf[0]?.capability, 'swap');

    const keptThirdParty = await pruneRedundantSelfSendAfterSwap([swapTask, thirdPartySendTask], {
      selfVaultId: IDENTITY_ID,
      resolveRecipientFn: async () => ({ status: 'platform_exact', targetAddress: RECIPIENT_ADDR }),
    });
    assert.equal(keptThirdParty.length, 2);
  });
});
