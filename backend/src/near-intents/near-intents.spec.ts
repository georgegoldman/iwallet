import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Account,
  Asset,
  BASE_FEE,
  Keypair as StellarKeypair,
  Memo,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import {
  NearIntentsService,
  baseUnitsToFormatted,
  decimalToBaseUnits,
  isAddressValidForNearIntentsChain,
  normalizeNearIntentsChain,
} from './near-intents.service.js';
import { classifyTurnDomains, shapeToolObservationForLlm } from '../agent/context-engine.js';
import { MCP_TOOLS } from '../mcp/tools/index.js';

const MOCK_TOKENS = [
  {
    assetId: 'nep141:sui.omft.near',
    decimals: 9,
    blockchain: 'sui',
    symbol: 'SUI',
    price: 0.56,
  },
  {
    assetId: 'nep141:sui-c1b81ecaf27933252d31a963bc5e9458f13c18ce.omft.near',
    decimals: 6,
    blockchain: 'sui',
    symbol: 'USDC',
    price: 1.0,
    contractAddress:
      '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC',
  },
  {
    assetId: 'nep245:v2_1.omni.hot.tg:1100_111bzQBB5v7AhLyPMDwS8uJgQV24KaAPXtwyVWu2KXbbfQU6NXRCz',
    decimals: 7,
    blockchain: 'stellar',
    symbol: 'XLM',
    price: 0.114,
  },
  {
    assetId: 'nep245:v2_1.omni.hot.tg:1100_111bzQBB65GxAPAVoxqmMcgYo5oS3txhqs1Uh1cgahKQUeTUq1TJu',
    decimals: 7,
    blockchain: 'stellar',
    symbol: 'USDC',
    price: 1.0,
    contractAddress: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
  },
  {
    assetId: 'nep141:sol.omft.near',
    decimals: 9,
    blockchain: 'sol',
    symbol: 'SOL',
    price: 58.7,
  },
];

const SUI_VAULT = '0x7d91c743ceda07031ef9598c2f957b7e6207a4fabba2d2f708c1b97d7aa6e0d4';
const STELLAR_USER_KP = StellarKeypair.random();
const STELLAR_USER_G = STELLAR_USER_KP.publicKey();
const STELLAR_BRIDGE_G = StellarKeypair.random().publicKey();

test('NEAR Intents decimals, chain aliases, and per-chain address validation', () => {
  assert.equal(decimalToBaseUnits('10.5', 9), '10500000000');
  assert.equal(decimalToBaseUnits(50, 7), '500000000');
  assert.equal(baseUnitsToFormatted('494596023', 7), '49.459602');
  assert.equal(normalizeNearIntentsChain('Solana'), 'sol');
  assert.equal(normalizeNearIntentsChain('XLM'), 'stellar');
  assert.equal(normalizeNearIntentsChain('Ethereum'), 'eth');

  assert.equal(isAddressValidForNearIntentsChain('sui', SUI_VAULT), true);
  assert.equal(isAddressValidForNearIntentsChain('stellar', STELLAR_USER_G), true);
  // 1Click requires Classic G... addresses on Stellar (C... Soroban contracts are rejected)
  assert.equal(
    isAddressValidForNearIntentsChain(
      'stellar',
      'CAGLU6HPLJCRIZN2NGBSDXZUJO4PCV24G52M7BSSY7PF7LCY6DGLHBQE'
    ),
    false
  );
  assert.equal(
    isAddressValidForNearIntentsChain('base', '0x1111111111111111111111111111111111111111'),
    true
  );
});

test('NearIntentsService quotes SUI -> XLM (SIMPLE), blocks missing Stellar USDC trustline, and quotes XLM -> SUI (MEMO)', async () => {
  const seenQuoteBodies: any[] = [];
  const mockFetch: typeof fetch = (async (input: any, init?: any) => {
    const url = String(input);
    if (url.endsWith('/v0/tokens')) {
      return new Response(JSON.stringify(MOCK_TOKENS), { status: 200 });
    }
    if (url.includes('/accounts/' + STELLAR_USER_G)) {
      return new Response(
        JSON.stringify({
          account_id: STELLAR_USER_G,
          sequence: '100',
          subentry_count: 0,
          balances: [{ asset_type: 'native', balance: '12.0000000' }],
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/v0/quote')) {
      const body = JSON.parse(String(init?.body || '{}'));
      seenQuoteBodies.push(body);
      const isStellarOrigin = body.originAsset.includes('1100_');
      return new Response(
        JSON.stringify({
          correlationId: 'corr-test-1',
          signature: 'ed25519:sigtest',
          quote: {
            amountIn: body.amount,
            amountInFormatted: isStellarOrigin ? '50.0' : '10.0',
            amountInUsd: '5.65',
            amountOut: isStellarOrigin ? '10001269406' : '494596023',
            amountOutFormatted: isStellarOrigin ? '10.001269' : '49.459602',
            amountOutUsd: '5.62',
            minAmountOut: isStellarOrigin ? '9901256711' : '489650062',
            timeEstimate: 42,
            deadline: '2026-12-26T22:12:09.003Z',
            ...(body.dry
              ? {}
              : isStellarOrigin
                ? { depositAddress: STELLAR_BRIDGE_G, depositMemo: '308295335' }
                : {
                    depositAddress:
                      '0xdce2879ec45c54717c06f1d0d306d0b238e408caf6575863f840c0f77842662d',
                  }),
          },
        }),
        { status: 201 }
      );
    }
    return new Response('{}', { status: 404 });
  }) as any;

  const svc = new NearIntentsService(mockFetch);

  // 1. Live quote SUI -> XLM produces sui_vault funding plan with depositMode SIMPLE
  const suiToXlm = await svc.requestQuote({
    originAsset: 'SUI',
    originChain: 'sui',
    destinationAsset: 'XLM',
    destinationChain: 'stellar',
    amount: 10,
    dry: false,
    recipient: STELLAR_USER_G,
    refundTo: SUI_VAULT,
    principalKey: 'gmail:test@example.com',
  });
  assert.equal(suiToXlm.depositMode, 'SIMPLE');
  assert.equal(suiToXlm.fundingPlan?.rail, 'sui_vault');
  assert.equal(seenQuoteBodies[0].depositMode, 'SIMPLE');

  // 2. SUI -> Stellar USDC rejects cleanly before quoting when destination G... has no USDC trustline
  await assert.rejects(
    () =>
      svc.requestQuote({
        originAsset: 'SUI',
        originChain: 'sui',
        destinationAsset: 'USDC',
        destinationChain: 'stellar',
        amount: 10,
        dry: true,
        recipient: STELLAR_USER_G,
        refundTo: SUI_VAULT,
        principalKey: 'gmail:test@example.com',
      }),
    /USDC trustline/i
  );

  // 3. Live quote XLM -> SUI uses depositMode MEMO and builds stellar_memo_payment plan
  //    User G... only has 12 XLM (10.95 spendable) < 50 XLM -> needsVaultWithdrawFirst === true!
  const xlmToSui = await svc.requestQuote({
    originAsset: 'XLM',
    originChain: 'stellar',
    destinationAsset: 'SUI',
    destinationChain: 'sui',
    amount: 50,
    dry: false,
    recipient: SUI_VAULT,
    refundTo: STELLAR_USER_G,
    principalKey: 'gmail:test@example.com',
  });
  assert.equal(xlmToSui.depositMode, 'MEMO');
  assert.equal(xlmToSui.depositMemo, '308295335');
  assert.equal(xlmToSui.fundingPlan?.rail, 'stellar_memo_payment');
  if (xlmToSui.fundingPlan?.rail === 'stellar_memo_payment') {
    assert.equal(xlmToSui.fundingPlan.memoType, 'id');
    assert.equal(xlmToSui.fundingPlan.needsVaultWithdrawFirst, true);
  }

  // 4. Anti-drain security: relayStellarDepositTx rejects mismatched destination or wrong memo
  const passphrase = 'Public Global Stellar Network ; September 2015';
  const badDestTx = new TransactionBuilder(new Account(STELLAR_USER_G, '100'), {
    fee: BASE_FEE,
    networkPassphrase: passphrase,
  })
    .addOperation(
      Operation.payment({
        destination: StellarKeypair.random().publicKey(),
        asset: Asset.native(),
        amount: '50.0000000',
      })
    )
    .addMemo(Memo.id('308295335'))
    .setTimeout(60)
    .build();
  badDestTx.sign(STELLAR_USER_KP);

  await assert.rejects(
    () =>
      svc.relayStellarDepositTx({
        depositAddress: STELLAR_BRIDGE_G,
        signedTransactionXdr: badDestTx.toXDR(),
        principalKey: 'gmail:test@example.com',
      }),
    /destination does not match/i
  );

  const badMemoTx = new TransactionBuilder(new Account(STELLAR_USER_G, '100'), {
    fee: BASE_FEE,
    networkPassphrase: passphrase,
  })
    .addOperation(
      Operation.payment({
        destination: STELLAR_BRIDGE_G,
        asset: Asset.native(),
        amount: '50.0000000',
      })
    )
    .addMemo(Memo.id('999999999'))
    .setTimeout(60)
    .build();
  badMemoTx.sign(STELLAR_USER_KP);

  await assert.rejects(
    () =>
      svc.relayStellarDepositTx({
        depositAddress: STELLAR_BRIDGE_G,
        signedTransactionXdr: badMemoTx.toXDR(),
        principalKey: 'gmail:test@example.com',
      }),
    /memo does not match/i
  );
});

test('Turn router routes cross-chain swaps strictly to near_intents without breaking single-chain DEX swaps', () => {
  for (const prompt of [
    'Swap 10 SUI to XLM',
    'Swap 50 XLM to SUI',
    'Bridge 5 USDC from Sui to Stellar',
    'Swap 20 SUI to SOL via NEAR Intents',
    'Convert 10 SUI to Base USDC',
    'What chains does NEAR Intents support?',
  ]) {
    const domains = classifyTurnDomains(prompt);
    assert.deepEqual(Array.from(domains), ['near_intents'], `Expected near_intents for "${prompt}"`);
  }

  // Single-chain Sui swap must stay on deepbook_trade (NOT near_intents)
  const suiSwap = classifyTurnDomains('Swap 5 SUI to USDC');
  assert.ok(!suiSwap.has('near_intents'));
  assert.ok(suiSwap.has('deepbook_trade'));

  // Single-chain Solana swap must stay on solana_rail (NOT near_intents)
  const solSwap = classifyTurnDomains('Swap 1 SOL to JUP');
  assert.ok(!solSwap.has('near_intents'));
  assert.ok(solSwap.has('solana_rail'));

  // Regression: a brand-new `send 1 xlm to @test2` after a prior turn mentioning NEAR Intents + charts
  // MUST route cleanly to `stellar_rail` (NOT get hijacked by stale `near_intents` / `chart_viz` history!)
  const sendAfterPriorNearIntents = classifyTurnDomains('send 1 xlm to @test2', [
    {
      role: 'assistant',
      content:
        'I set up an automatic NEAR Intents route from your Sui USDC with a donut chart of your holdings.',
    },
  ]);
  assert.deepEqual(Array.from(sendAfterPriorNearIntents), ['stellar_rail']);

  // Regression: `send 0.02 sui @test` right after a failed Stellar cross-chain transfer message
  // MUST route cleanly to Sui `transfer` (so `send_asset` handles Sui + Stellar->Sui auto-bridge),
  // NOT get hijacked by stale `near_intents` / `stellar_rail` history into a bogus "SUI on Stellar" swap!
  const suiSendAfterStellarError = classifyTurnDomains('send 0.02 sui @test', [
    {
      role: 'assistant',
      content:
        'Could not complete automatic cross-chain transfer: Your device Stellar signing key is required to sign this 0-gas Stellar swap deposit.',
    },
  ]);
  assert.ok(suiSendAfterStellarError.has('transfer'));
  assert.ok(!suiSendAfterStellarError.has('near_intents'));
  assert.ok(!suiSendAfterStellarError.has('stellar_rail'));

  // Short confirmation right after a NEAR Intents quote still stays on `near_intents`
  const confirmAfterNearIntents = classifyTurnDomains('confirm', [
    { role: 'user', content: 'Swap 10 SUI to XLM' },
    { role: 'assistant', content: 'NEAR Intents 1Click Quote ready — say confirm.' },
  ]);
  assert.deepEqual(Array.from(confirmAfterNearIntents), ['near_intents']);

  // All 4 NEAR Intents MCP tools registered cleanly
  const names = new Set(MCP_TOOLS.map((t) => t.name));
  for (const expected of [
    'near_intents_list_tokens',
    'near_intents_quote_swap',
    'near_intents_prepare_swap',
    'near_intents_swap_status',
  ]) {
    assert.ok(names.has(expected), `Missing MCP tool ${expected}`);
  }
});

test('NearIntentsService supports EXACT_OUTPUT quotes and plans auto-bridge from Sui USDC/SUI into Stellar ZK Vault -> destination vault', async () => {
  const SENDER_G = StellarKeypair.random().publicKey();
  const SENDER_VAULT_C = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
  const DAVID_VAULT_C = 'CAGLU6HPLJCRIZN2NGBSDXZUJO4PCV24G52M7BSSY7PF7LCY6DGLHBQE';
  const NATIVE_SAC = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA';

  let horizonMode: 'unactivated' | 'low_xlm' | 'funded_xlm' = 'unactivated';
  const quoteBodies: any[] = [];

  const mockFetch: typeof fetch = (async (input: any, init?: any) => {
    const url = String(input);
    if (url.endsWith('/v0/tokens')) {
      return new Response(JSON.stringify(MOCK_TOKENS), { status: 200 });
    }
    if (url.includes('/accounts/' + SENDER_G)) {
      if (horizonMode === 'unactivated') {
        return new Response('{}', { status: 404 });
      }
      const bal = horizonMode === 'low_xlm' ? '1.2000000' : '2.5000000';
      return new Response(
        JSON.stringify({
          account_id: SENDER_G,
          sequence: '10',
          subentry_count: 0,
          balances: [{ asset_type: 'native', balance: bal }],
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/v0/quote')) {
      const body = JSON.parse(String(init?.body || '{}'));
      quoteBodies.push(body);
      assert.equal(body.swapType, 'EXACT_OUTPUT');
      const isSuiOrigin = body.originAsset === 'nep141:sui.omft.near';
      const outStroops = BigInt(body.amount);
      const outXlm = Number(outStroops) / 1e7;
      // Mock rate: 1 XLM = 0.125 USDC, 1 SUI = 0.60 USDC
      const inHuman = isSuiOrigin ? (outXlm * 0.125) / 0.6 : outXlm * 0.125;
      const inDec = isSuiOrigin ? 9 : 6;
      const inBase = BigInt(Math.ceil(inHuman * 10 ** inDec)).toString();
      return new Response(
        JSON.stringify({
          correlationId: 'corr-auto-bridge',
          signature: 'ed25519:sig',
          quote: {
            amountIn: inBase,
            amountInFormatted: inHuman.toFixed(6),
            amountInUsd: (outXlm * 0.125).toFixed(4),
            amountOut: body.amount,
            amountOutFormatted: outXlm.toString(),
            amountOutUsd: (outXlm * 0.12).toFixed(4),
            minAmountOut: body.amount,
            timeEstimate: 42,
            deadline: '2026-12-26T22:12:09.003Z',
            ...(body.dry
              ? {}
              : {
                  depositAddress:
                    '0xdce2879ec45c54717c06f1d0d306d0b238e408caf6575863f840c0f77842662d',
                }),
          },
        }),
        { status: 201 }
      );
    }
    return new Response('{}', { status: 404 });
  }) as any;

  const svc = new NearIntentsService(mockFetch);

  // Case A: Unactivated Stellar G... + user holds 5 USDC on Sui -> auto-bridges 2.15 XLM (1.15 reserve + 1.0 send) from Sui USDC
  horizonMode = 'unactivated';
  const planA = await svc.planStellarAutoBridgeFromSui({
    principalKey: 'gmail:alice@example.com',
    suiVaultId: SUI_VAULT,
    suiUsdcBalance: 5,
    suiNativeBalance: 0,
    vaultOwnerAddress: SENDER_G,
    bridgeLandingAddressG: SENDER_G,
    vaultContractId: SENDER_VAULT_C,
    vaultExists: false,
    existingVaultBalance: 0,
    tokenContractId: NATIVE_SAC,
    symbol: 'XLM',
    decimals: 7,
    tokenPolicyExists: true,
    transferAmountUi: 1,
    finalRecipientAddress: DAVID_VAULT_C,
    finalRecipientHandle: '@david',
    finalRecipientDomain: 'david.iwallet.sui',
    finalRecipientDisplay: '@david (CAGLU6…GLHBQE)',
  });
  assert.equal(planA.kind, 'near_intents_auto_bridge');
  if (planA.kind === 'near_intents_auto_bridge') {
    assert.equal(planA.quote.swapType, 'EXACT_OUTPUT');
    assert.equal(planA.quote.originToken.symbol, 'USDC');
    assert.equal(planA.quote.originToken.blockchain, 'sui');
    assert.equal(planA.quote.amountOut, '21500000'); // 2.15 XLM in stroops
    assert.equal(planA.quote.fundingPlan?.rail, 'sui_vault');
    assert.ok(planA.postBridgeStellarSend);
    assert.equal(planA.postBridgeStellarSend.needsAccountActivation, true);
    assert.equal(planA.postBridgeStellarSend.activationReserveXlm, 1.15);
    assert.equal(planA.postBridgeStellarSend.needsVaultInit, true);
    assert.equal(planA.postBridgeStellarSend.depositToVaultAmountUi, 1);
    assert.equal(planA.postBridgeStellarSend.transferAmountUi, 1);
    assert.equal(planA.postBridgeStellarSend.finalRecipientAddress, DAVID_VAULT_C);
    assert.equal(planA.pendingNearIntentsSwap.autoExecute, true);
    assert.equal(planA.pendingNearIntentsSwap.isExternalRecipient, false);
    assert.match(planA.guidedReply, /Sending 1 XLM to @david now/i);
    assert.doesNotMatch(planA.guidedReply, /Passkey|Tap "/i);

    // Verify context-engine shapes stellar_prepare_zk_transfer's REQUIRES_CLIENT_NEAR_INTENTS_SWAP cleanly
    const shaped = JSON.parse(
      shapeToolObservationForLlm(
        'stellar_prepare_zk_transfer',
        JSON.stringify({
          status: 'REQUIRES_CLIENT_NEAR_INTENTS_SWAP',
          executed: false,
          pendingNearIntentsSwap: planA.pendingNearIntentsSwap,
          guidedReply: planA.guidedReply,
        }),
        false
      )
    );
    assert.equal(shaped.status, 'REQUIRES_CLIENT_NEAR_INTENTS_SWAP');
    assert.ok(shaped.pendingNearIntentsSwap?.postBridgeStellarSend);
    assert.match(shaped.instruction, /NEVER tell the user to go to Settings/i);
    assert.match(shaped.instruction, /NEVER write an upfront breakdown/i);
    assert.match(shaped.instruction, /NEVER ask them to tap Passkey/i);
  }

  // Case B: External off-platform recipient (no @handle) + activated Stellar G... with low balance (1.2 XLM -> 0.05 spendable) + 0 USDC / 10 SUI -> falls back to Sui SUI, requires Passkey approval (autoExecute=false)
  horizonMode = 'low_xlm';
  const planB = await svc.planStellarAutoBridgeFromSui({
    principalKey: 'gmail:alice@example.com',
    suiVaultId: SUI_VAULT,
    suiUsdcBalance: 0,
    suiNativeBalance: 10,
    vaultOwnerAddress: SENDER_G,
    bridgeLandingAddressG: SENDER_G,
    vaultContractId: SENDER_VAULT_C,
    vaultExists: true,
    existingVaultBalance: 0,
    tokenContractId: NATIVE_SAC,
    symbol: 'XLM',
    decimals: 7,
    tokenPolicyExists: true,
    transferAmountUi: 1,
    finalRecipientAddress: DAVID_VAULT_C,
    finalRecipientDisplay: 'CAGLU6…GLHBQE',
  });
  assert.equal(planB.kind, 'near_intents_auto_bridge');
  if (planB.kind === 'near_intents_auto_bridge') {
    assert.equal(planB.quote.originToken.symbol, 'SUI');
    assert.equal(planB.pendingNearIntentsSwap.autoExecute, false);
    assert.equal(planB.pendingNearIntentsSwap.isExternalRecipient, true);
    assert.ok(planB.postBridgeStellarSend);
    assert.equal(planB.postBridgeStellarSend.needsAccountActivation, false);
    assert.equal(planB.postBridgeStellarSend.activationReserveXlm, 0);
    assert.equal(planB.postBridgeStellarSend.needsVaultInit, false);
    assert.equal(planB.quote.amountOut, '10000000'); // 0.95 shortfall + 0.05 buffer = 1.0 XLM
  }

  // Case C: Idempotent recovery — Stellar G... already holds 2.5 XLM (1.35 spendable >= 1.0 needed) -> NO bridge call!
  const quotesBeforeC = quoteBodies.length;
  horizonMode = 'funded_xlm';
  const planC = await svc.planStellarAutoBridgeFromSui({
    principalKey: 'gmail:alice@example.com',
    suiVaultId: SUI_VAULT,
    suiUsdcBalance: 5,
    suiNativeBalance: 10,
    vaultOwnerAddress: SENDER_G,
    bridgeLandingAddressG: SENDER_G,
    vaultContractId: SENDER_VAULT_C,
    vaultExists: false,
    existingVaultBalance: 0,
    tokenContractId: NATIVE_SAC,
    symbol: 'XLM',
    decimals: 7,
    tokenPolicyExists: true,
    transferAmountUi: 1,
    finalRecipientAddress: DAVID_VAULT_C,
    finalRecipientDisplay: '@david (CAGLU6…GLHBQE)',
  });
  assert.equal(planC.kind, 'direct_from_owner_g');
  assert.equal(quoteBodies.length, quotesBeforeC, 'Must not invoke NEAR Intents quote when G... already funded');
  if (planC.kind === 'direct_from_owner_g') {
    assert.equal(planC.autoSetupPlan.needsVaultInit, true);
    assert.equal(planC.autoSetupPlan.depositAmountUi, 1);
    assert.equal(planC.autoSetupPlan.depositAmountBaseUnits, '10000000');
  }

  // Case D: Unfunded Sui vault -> returns clear unavailable reason
  horizonMode = 'unactivated';
  const planD = await svc.planStellarAutoBridgeFromSui({
    principalKey: 'gmail:alice@example.com',
    suiVaultId: SUI_VAULT,
    suiUsdcBalance: 0,
    suiNativeBalance: 0,
    vaultOwnerAddress: SENDER_G,
    bridgeLandingAddressG: SENDER_G,
    vaultContractId: SENDER_VAULT_C,
    vaultExists: false,
    existingVaultBalance: 0,
    tokenContractId: NATIVE_SAC,
    symbol: 'XLM',
    decimals: 7,
    tokenPolicyExists: true,
    transferAmountUi: 1,
    finalRecipientAddress: DAVID_VAULT_C,
    finalRecipientDisplay: '@david (CAGLU6…GLHBQE)',
  });
  assert.equal(planD.kind, 'unavailable');
});

test('Universal Bridge -> Convert -> Deliver: Sui USDC -> Stellar USDC (via XLM + SDEX) AND Stellar XLM -> Sui USDC/DEEP', async () => {
  const SENDER_G = StellarKeypair.random().publicKey();
  const SENDER_VAULT_C = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
  const DAVID_VAULT_C = 'CAGLU6HPLJCRIZN2NGBSDXZUJO4PCV24G52M7BSSY7PF7LCY6DGLHBQE';
  const DAVID_SUI_VAULT = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const USDC_SAC = 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75';

  let stellarHorizonExists = false;
  let stellarNativeBal = '0.0000000';

  const mockFetch: typeof fetch = (async (input: any, init?: any) => {
    const url = String(input);
    if (url.endsWith('/v0/tokens')) {
      return new Response(JSON.stringify(MOCK_TOKENS), { status: 200 });
    }
    if (url.includes('/paths/strict-receive')) {
      // Mock Horizon SDEX: 1.0000000 USDC costs 8.2000000 XLM
      return new Response(
        JSON.stringify({
          _embedded: {
            records: [{ source_amount: '8.2000000', path: [] }],
          },
        }),
        { status: 200 }
      );
    }
    if (url.includes('/accounts/' + SENDER_G)) {
      if (!stellarHorizonExists) return new Response('{}', { status: 404 });
      return new Response(
        JSON.stringify({
          account_id: SENDER_G,
          sequence: '22',
          subentry_count: 0,
          balances: [{ asset_type: 'native', balance: stellarNativeBal }],
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/v0/quote')) {
      const body = JSON.parse(String(init?.body || '{}'));
      assert.equal(body.swapType, 'EXACT_OUTPUT');
      const isStellarOrigin =
        body.originAsset ===
        'nep245:v2_1.omni.hot.tg:1100_111bzQBB5v7AhLyPMDwS8uJgQV24KaAPXtwyVWu2KXbbfQU6NXRCz';
      if (!isStellarOrigin) {
        // Sui USDC -> Stellar XLM
        const outXlm = Number(BigInt(body.amount)) / 1e7;
        const inUsdc = outXlm * 0.125;
        return new Response(
          JSON.stringify({
            correlationId: 'corr-sui-to-stellar-usdc',
            signature: 'ed25519:sig1',
            quote: {
              amountIn: String(Math.ceil(inUsdc * 1e6)),
              amountInFormatted: inUsdc.toFixed(6),
              amountInUsd: inUsdc.toFixed(4),
              amountOut: body.amount,
              amountOutFormatted: outXlm.toFixed(4),
              amountOutUsd: (outXlm * 0.12).toFixed(4),
              minAmountOut: body.amount,
              timeEstimate: 40,
              deadline: '2026-12-26T22:12:09.003Z',
              ...(body.dry
                ? {}
                : {
                    depositAddress:
                      '0xdce2879ec45c54717c06f1d0d306d0b238e408caf6575863f840c0f77842662d',
                  }),
            },
          }),
          { status: 201 }
        );
      }
      // Stellar XLM -> Sui USDC or SUI
      const isDestSui = body.destinationAsset === 'nep141:sui.omft.near';
      const outHuman = isDestSui
        ? Number(BigInt(body.amount)) / 1e9
        : Number(BigInt(body.amount)) / 1e6;
      const inXlm = isDestSui ? outHuman * 5.0 : outHuman * 8.2;
      return new Response(
        JSON.stringify({
          correlationId: 'corr-stellar-to-sui',
          signature: 'ed25519:sig2',
          quote: {
            amountIn: String(Math.ceil(inXlm * 1e7)),
            amountInFormatted: inXlm.toFixed(4),
            amountInUsd: (inXlm * 0.12).toFixed(4),
            amountOut: body.amount,
            amountOutFormatted: outHuman.toFixed(4),
            amountOutUsd: outHuman.toFixed(4),
            minAmountOut: body.amount,
            timeEstimate: 38,
            deadline: '2026-12-26T22:12:09.003Z',
            ...(body.dry
              ? {}
              : {
                  depositAddress: StellarKeypair.random().publicKey(),
                  depositMemo: '987654321',
                }),
          },
        }),
        { status: 201 }
      );
    }
    return new Response('{}', { status: 404 });
  }) as any;

  const svc = new NearIntentsService(mockFetch);

  // 1. Sui USDC -> Stellar USDC when Stellar account is unactivated (no USDC trustline):
  //    MUST bridge universal XLM (1.65 reserve + 8.2*1.08 SDEX XLM), attach convertFromXlmOnSdex, and deliver 1 USDC to @david!
  stellarHorizonExists = false;
  const planStellarUsdc = await svc.planStellarAutoBridgeFromSui({
    principalKey: 'gmail:alice@example.com',
    suiVaultId: SUI_VAULT,
    suiUsdcBalance: 10,
    suiNativeBalance: 0,
    vaultOwnerAddress: SENDER_G,
    bridgeLandingAddressG: SENDER_G,
    vaultContractId: SENDER_VAULT_C,
    vaultExists: false,
    existingVaultBalance: 0,
    tokenContractId: USDC_SAC,
    symbol: 'USDC',
    decimals: 7,
    tokenPolicyExists: false,
    transferAmountUi: 1,
    finalRecipientAddress: DAVID_VAULT_C,
    finalRecipientHandle: '@david',
    finalRecipientDomain: 'david.iwallet.sui',
    finalRecipientDisplay: '@david (CAGLU6…GLHBQE)',
  });
  assert.equal(planStellarUsdc.kind, 'near_intents_auto_bridge');
  if (planStellarUsdc.kind === 'near_intents_auto_bridge') {
    assert.equal(planStellarUsdc.quote.destinationToken.symbol, 'XLM');
    assert.ok(planStellarUsdc.postBridgeStellarSend);
    assert.equal(planStellarUsdc.postBridgeStellarSend.symbol, 'USDC');
    assert.equal(planStellarUsdc.postBridgeStellarSend.activationReserveXlm, 1.65);
    assert.equal(planStellarUsdc.postBridgeStellarSend.needsTokenPolicyInit, true);
    assert.ok(planStellarUsdc.postBridgeStellarSend.convertFromXlmOnSdex);
    assert.equal(planStellarUsdc.postBridgeStellarSend.convertFromXlmOnSdex?.destSymbol, 'USDC');
    assert.equal(planStellarUsdc.postBridgeStellarSend.convertFromXlmOnSdex?.destAmountUi, 1);
    assert.equal(planStellarUsdc.postBridgeStellarSend.convertFromXlmOnSdex?.needsTrustline, true);
    assert.equal(planStellarUsdc.pendingNearIntentsSwap.autoExecute, true);
  }

  // 2. Stellar XLM -> Sui USDC: bridges DIRECTLY to recipient's Sui address in 1 hop (NEVER lands on sender vault!)
  stellarHorizonExists = true;
  stellarNativeBal = '50.0000000';
  const planSuiUsdc = await svc.planSuiAutoBridgeFromStellar({
    principalKey: 'gmail:alice@example.com',
    suiVaultId: SUI_VAULT,
    stellarVaultOwnerAddress: SENDER_G,
    stellarDeviceG: SENDER_G,
    stellarVaultContractId: SENDER_VAULT_C,
    stellarVaultExists: true,
    stellarVaultXlmBalance: 0,
    stellarVaultUsdcBalance: 0,
    desiredAsset: 'USDC',
    desiredSymbol: 'USDC',
    transferAmountUi: 2,
    finalRecipientAddress: DAVID_SUI_VAULT,
    finalRecipientHandle: '@david',
    finalRecipientDomain: 'david.iwallet.sui',
    finalRecipientDisplay: '@david (0xbbbb…bbbb)',
    isExternalRecipient: false,
  });
  assert.equal(planSuiUsdc.kind, 'near_intents_auto_bridge');
  if (planSuiUsdc.kind === 'near_intents_auto_bridge') {
    assert.equal(planSuiUsdc.quote.originToken.symbol, 'XLM');
    assert.equal(planSuiUsdc.quote.destinationToken.symbol, 'USDC');
    assert.equal(planSuiUsdc.quote.recipientAddress, DAVID_SUI_VAULT);
    assert.equal(planSuiUsdc.quote.amountOut, '2000000'); // Exact 2.0 USDC directly to recipient
    assert.equal(planSuiUsdc.postBridgeSuiSend, null);
    assert.equal(planSuiUsdc.pendingNearIntentsSwap.postBridgeSuiSend, undefined);
    assert.equal(planSuiUsdc.pendingNearIntentsSwap.recipientAddress, DAVID_SUI_VAULT);
    assert.equal(planSuiUsdc.pendingNearIntentsSwap.autoExecute, true);
    assert.equal(planSuiUsdc.quote.fundingPlan?.rail, 'stellar_memo_payment');
  }

  // 3. Stellar XLM -> Sui DEEP (non-bridging Sui DEX token -> bridges Sui USDC first, sets needsSuiDexSwap=true!)
  const planSuiDeep = await svc.planSuiAutoBridgeFromStellar({
    principalKey: 'gmail:alice@example.com',
    suiVaultId: SUI_VAULT,
    stellarVaultOwnerAddress: SENDER_G,
    stellarDeviceG: SENDER_G,
    stellarVaultContractId: SENDER_VAULT_C,
    stellarVaultExists: true,
    stellarVaultXlmBalance: 40,
    stellarVaultUsdcBalance: 0,
    desiredAsset: 'DEEP',
    desiredSymbol: 'DEEP',
    transferAmountUi: 10,
    estimatedBridgeUsdcNeeded: 1.5,
    finalRecipientAddress: DAVID_SUI_VAULT,
    finalRecipientHandle: '@david',
    finalRecipientDomain: 'david.iwallet.sui',
    finalRecipientDisplay: '@david (0xbbbb…bbbb)',
    isExternalRecipient: false,
  });
  assert.equal(planSuiDeep.kind, 'near_intents_auto_bridge');
  if (planSuiDeep.kind === 'near_intents_auto_bridge') {
    assert.equal(planSuiDeep.quote.originToken.symbol, 'XLM');
    assert.equal(planSuiDeep.quote.destinationToken.symbol, 'USDC');
    assert.ok(planSuiDeep.postBridgeSuiSend);
    assert.equal(planSuiDeep.postBridgeSuiSend.bridgedSymbol, 'USDC');
    assert.equal(planSuiDeep.postBridgeSuiSend.desiredSymbol, 'DEEP');
    assert.equal(planSuiDeep.postBridgeSuiSend.needsSuiDexSwap, true);
    assert.equal(planSuiDeep.postBridgeSuiSend.bridgedAmountUi, 1.5);
    assert.equal(planSuiDeep.postBridgeSuiSend.transferAmountUi, 10);
    assert.equal(planSuiDeep.pendingNearIntentsSwap.autoExecute, true);
  }
});

test('Unified minimal-hop swap planner: same-chain DEX ONLY, direct NEAR Intents ONLY when supported, composed DEX+NEAR Intents ONLY for unsupported chain assets', async () => {
  const SENDER_G = StellarKeypair.random().publicKey();
  let nearIntentsQuoteCalls = 0;
  let suiDexQuoteCalls = 0;

  const mockFetch: typeof fetch = (async (input: any, init?: any) => {
    const url = String(input);
    if (url.endsWith('/v0/tokens')) {
      return new Response(JSON.stringify(MOCK_TOKENS), { status: 200 });
    }
    if (url.includes('/accounts/' + SENDER_G)) {
      return new Response(
        JSON.stringify({
          account_id: SENDER_G,
          sequence: '15',
          subentry_count: 0,
          balances: [{ asset_type: 'native', balance: '100.0000000' }],
        }),
        { status: 200 }
      );
    }
    if (url.includes('/paths/strict-send')) {
      return new Response(
        JSON.stringify({
          _embedded: { records: [{ destination_amount: '1.2000000', path: [] }] },
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/v0/quote')) {
      nearIntentsQuoteCalls += 1;
      const body = JSON.parse(String(init?.body || '{}'));
      const isStellarOrig =
        body.originAsset ===
        'nep245:v2_1.omni.hot.tg:1100_111bzQBB5v7AhLyPMDwS8uJgQV24KaAPXtwyVWu2KXbbfQU6NXRCz';
      if (isStellarOrig) {
        // Stellar XLM -> Sui USDC
        const inXlm = Number(BigInt(body.amount)) / 1e7;
        const outUsdc = inXlm * 0.12;
        return new Response(
          JSON.stringify({
            correlationId: 'corr-uni-xlm-usdc',
            quote: {
              amountIn: body.amount,
              amountInFormatted: inXlm.toFixed(4),
              amountInUsd: outUsdc.toFixed(2),
              amountOut: String(Math.floor(outUsdc * 1e6)),
              amountOutFormatted: outUsdc.toFixed(4),
              amountOutUsd: outUsdc.toFixed(2),
              minAmountOut: String(Math.floor(outUsdc * 0.99 * 1e6)),
              timeEstimate: 36,
              ...(body.dry
                ? {}
                : { depositAddress: StellarKeypair.random().publicKey(), depositMemo: '445566' }),
            },
          }),
          { status: 201 }
        );
      }
      // Sui USDC -> Stellar XLM
      const inUsdc = Number(BigInt(body.amount)) / 1e6;
      const outXlm = inUsdc / 0.12;
      return new Response(
        JSON.stringify({
          correlationId: 'corr-uni-usdc-xlm',
          quote: {
            amountIn: body.amount,
            amountInFormatted: inUsdc.toFixed(4),
            amountInUsd: inUsdc.toFixed(2),
            amountOut: String(Math.floor(outXlm * 1e7)),
            amountOutFormatted: outXlm.toFixed(4),
            amountOutUsd: inUsdc.toFixed(2),
            minAmountOut: String(Math.floor(outXlm * 0.99 * 1e7)),
            timeEstimate: 35,
            ...(body.dry
              ? {}
              : {
                  depositAddress:
                    '0xdce2879ec45c54717c06f1d0d306d0b238e408caf6575863f840c0f77842662d',
                }),
          },
        }),
        { status: 201 }
      );
    }
    return new Response('{}', { status: 404 });
  }) as any;

  const mockSuiDex = async (p: { fromAsset: string; toAsset: string; amount: number | string }) => {
    suiDexQuoteCalls += 1;
    const amt = Number(p.amount);
    const fromDeep = String(p.fromAsset).toUpperCase().includes('DEEP');
    const toDeep = String(p.toAsset).toUpperCase().includes('DEEP');
    if (fromDeep) {
      // 1 DEEP = 0.15 USDC
      const out = amt * 0.15;
      return {
        fromToken: {
          symbol: 'DEEP',
          coinType: '0xdeeb7a4662eec9f2f3def03fb937a663dddaa2e215b8078a284d026b7946c270::deep::DEEP',
          decimals: 6,
        },
        toToken: {
          symbol: 'USDC',
          coinType: '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC',
          decimals: 6,
        },
        bestRoute: { protocol: 'cetus_aggregator', estimatedOutput: out, minOutput: out * 0.99 },
      };
    }
    // USDC -> DEEP (1 USDC = 6.6 DEEP)
    const out = toDeep ? amt * 6.6 : amt;
    return {
      fromToken: {
        symbol: 'USDC',
        coinType: '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC',
        decimals: 6,
      },
      toToken: {
        symbol: toDeep ? 'DEEP' : 'SUI',
        coinType: toDeep
          ? '0xdeeb7a4662eec9f2f3def03fb937a663dddaa2e215b8078a284d026b7946c270::deep::DEEP'
          : '0x2::sui::SUI',
        decimals: toDeep ? 6 : 9,
      },
      bestRoute: { protocol: 'aftermath_router', estimatedOutput: out, minOutput: out * 0.985 },
    };
  };

  const svc = new NearIntentsService(mockFetch, { suiSpotQuoteFn: mockSuiDex });

  // 1. Same-chain Sui -> Sui (DEEP -> USDC): MUST use Sui DEX ONLY (0 NEAR Intents calls!)
  const sameSui = await svc.quoteOrPrepareUnifiedSwap({
    originAsset: 'sui-dex:DEEP',
    destinationAsset: 'USDC',
    destinationChain: 'sui',
    amount: 20,
    dry: true,
    principalKey: 'gmail:test@example.com',
    suiVaultId: SUI_VAULT,
  });
  assert.equal(sameSui.routeKind, 'same_chain_sui_dex');
  assert.equal(nearIntentsQuoteCalls, 0);
  assert.equal(suiDexQuoteCalls, 1);

  // 2. Same-chain Stellar -> Stellar (XLM -> USDC): MUST use Stellar SDEX ONLY (0 NEAR Intents calls!)
  const sameStellar = await svc.quoteOrPrepareUnifiedSwap({
    originAsset: 'XLM',
    originChain: 'stellar',
    destinationAsset: 'USDC',
    destinationChain: 'stellar',
    amount: 10,
    dry: true,
    principalKey: 'gmail:test@example.com',
    stellarOwnerAddress: SENDER_G,
  });
  assert.equal(sameStellar.routeKind, 'same_chain_stellar_sdex');
  assert.equal(nearIntentsQuoteCalls, 0);

  // 3. Cross-chain BOTH supported (Sui USDC -> Stellar XLM): MUST use Direct NEAR Intents ONLY (0 extra DEX calls!)
  const dexBeforeDirect = suiDexQuoteCalls;
  const direct = await svc.quoteOrPrepareUnifiedSwap({
    originAsset: 'USDC',
    originChain: 'sui',
    destinationAsset: 'XLM',
    destinationChain: 'stellar',
    amount: 5,
    dry: false,
    principalKey: 'gmail:test@example.com',
    suiVaultId: SUI_VAULT,
    stellarOwnerAddress: SENDER_G,
  });
  assert.equal(direct.routeKind, 'near_intents_direct');
  assert.equal(suiDexQuoteCalls, dexBeforeDirect, 'Direct NEAR Intents swap must not invoke DEX');
  assert.equal(nearIntentsQuoteCalls, 1);

  // 4. Cross-chain UNSUPPORTED origin (Sui DEEP -> Stellar XLM): Composes Sui DEX (DEEP -> USDC) + NEAR Intents (USDC -> XLM)
  const composedOrig = await svc.quoteOrPrepareUnifiedSwap({
    originAsset: 'DEEP',
    originChain: 'sui',
    destinationAsset: 'XLM',
    destinationChain: 'stellar',
    amount: 100,
    dry: false,
    principalKey: 'gmail:test@example.com',
    suiVaultId: SUI_VAULT,
    stellarOwnerAddress: SENDER_G,
  });
  assert.equal(composedOrig.routeKind, 'composed_dex_near_intents');
  assert.ok(composedOrig.preBridgeSuiSwap);
  assert.equal(composedOrig.preBridgeSuiSwap?.fromSymbol, 'DEEP');
  assert.equal(composedOrig.preBridgeSuiSwap?.toBridgeSymbol, 'USDC');
  assert.equal(composedOrig.nearIntentsQuote?.originToken.symbol, 'USDC');
  assert.equal(composedOrig.nearIntentsQuote?.destinationToken.symbol, 'XLM');

  // 5. Cross-chain UNSUPPORTED destination (Stellar XLM -> Sui DEEP): Composes NEAR Intents (XLM -> Sui USDC) + Sui DEX (USDC -> DEEP)
  const composedDest = await svc.quoteOrPrepareUnifiedSwap({
    originAsset: 'XLM',
    originChain: 'stellar',
    destinationAsset: 'DEEP',
    destinationChain: 'sui',
    amount: 30,
    dry: false,
    principalKey: 'gmail:test@example.com',
    suiVaultId: SUI_VAULT,
    stellarOwnerAddress: SENDER_G,
  });
  assert.equal(composedDest.routeKind, 'composed_dex_near_intents');
  assert.ok(composedDest.postBridgeSuiSend);
  assert.equal(composedDest.postBridgeSuiSend?.desiredSymbol, 'DEEP');
  assert.equal(composedDest.postBridgeSuiSend?.needsSuiDexSwap, true);
  assert.equal(composedDest.postBridgeSuiSend?.skipFinalTransfer, true);
  assert.equal(composedDest.nearIntentsQuote?.destinationToken.symbol, 'USDC');

  // 6. Turn classifier routes cross-chain Sui DEX token swaps to `near_intents` while keeping same-chain on `deepbook_trade`
  assert.deepEqual(Array.from(classifyTurnDomains('Swap 100 DEEP to XLM')), ['near_intents']);
  assert.deepEqual(Array.from(classifyTurnDomains('Swap 20 XLM to DEEP')), ['near_intents']);
  assert.deepEqual(Array.from(classifyTurnDomains('Swap 20 WAL to SOL')), ['near_intents']);
  const sameChainDomains = classifyTurnDomains('Swap 10 USDC to DEEP');
  assert.ok(!sameChainDomains.has('near_intents'));
  assert.ok(sameChainDomains.has('deepbook_trade'));
});

test('Executable swaps & bridges enforce live pre-transaction on-chain balance lookup for the asset being spent', async () => {
  const SENDER_G = StellarKeypair.random().publicKey();
  const checkedAssets: Array<{ chain: string; symbol: string }> = [];

  const mockFetch: typeof fetch = (async (input: any, init?: any) => {
    const url = String(input);
    if (url.endsWith('/v0/tokens')) {
      return new Response(JSON.stringify(MOCK_TOKENS), { status: 200 });
    }
    if (url.includes('/accounts/' + SENDER_G)) {
      return new Response(
        JSON.stringify({
          account_id: SENDER_G,
          sequence: '15',
          subentry_count: 0,
          balances: [{ asset_type: 'native', balance: '3.0000000' }],
        }),
        { status: 200 }
      );
    }
    if (url.includes('/paths/strict-send')) {
      return new Response(
        JSON.stringify({ _embedded: { records: [{ destination_amount: '1.2000000', path: [] }] } }),
        { status: 200 }
      );
    }
    if (url.endsWith('/v0/quote')) {
      const body = JSON.parse(String(init?.body || '{}'));
      return new Response(
        JSON.stringify({
          correlationId: 'corr-bal-check',
          quote: {
            amountIn: body.amount,
            amountInFormatted: '50.0',
            amountInUsd: '50.00',
            amountOut: '4000000000',
            amountOutFormatted: '400.0',
            amountOutUsd: '49.80',
            minAmountOut: '3960000000',
            timeEstimate: 30,
            depositAddress: '0xdce2879ec45c54717c06f1d0d306d0b238e408caf6575863f840c0f77842662d',
          },
        }),
        { status: 201 }
      );
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  }) as typeof fetch;

  const svc = new NearIntentsService(mockFetch, {
    checkOriginBalanceOnChainFn: async (params) => {
      checkedAssets.push({ chain: params.chain, symbol: params.symbol });
      if (params.chain === 'stellar' && params.symbol === 'XLM') return { available: 1.85 };
      if (params.chain === 'sui' && params.symbol === 'USDC') return { available: 2.5 };
      return { available: 0 };
    },
  });

  // 1. Same-chain Stellar SDEX swap of 10 XLM rejects immediately when live on-chain balance is 1.85 XLM
  await assert.rejects(
    () =>
      svc.quoteOrPrepareUnifiedSwap({
        originAsset: 'XLM',
        originChain: 'stellar',
        destinationAsset: 'USDC',
        destinationChain: 'stellar',
        amount: 10,
        dry: false,
        principalKey: 'gmail:test@example.com',
        stellarOwnerAddress: SENDER_G,
      }),
    /INSUFFICIENT_STELLAR_BALANCE.*1\.85 XLM/
  );

  // 2. Cross-chain Sui USDC -> Stellar XLM of 50 USDC rejects immediately when live on-chain Sui USDC is 2.5 USDC
  await assert.rejects(
    () =>
      svc.quoteOrPrepareUnifiedSwap({
        originAsset: 'USDC',
        originChain: 'sui',
        destinationAsset: 'XLM',
        destinationChain: 'stellar',
        amount: 50,
        dry: false,
        principalKey: 'gmail:test@example.com',
        suiVaultId: SUI_VAULT,
        stellarOwnerAddress: SENDER_G,
      }),
    /INSUFFICIENT_SUI_BALANCE.*2\.5 USDC/
  );

  // 3. Same-chain Stellar SDEX swap within live balance (1.5 XLM <= 1.85 XLM) succeeds
  const okSdex = await svc.quoteOrPrepareUnifiedSwap({
    originAsset: 'XLM',
    originChain: 'stellar',
    destinationAsset: 'USDC',
    destinationChain: 'stellar',
    amount: 1.5,
    dry: false,
    principalKey: 'gmail:test@example.com',
    stellarOwnerAddress: SENDER_G,
  });
  assert.equal(okSdex.routeKind, 'same_chain_stellar_sdex');
  assert.deepEqual(checkedAssets, [
    { chain: 'stellar', symbol: 'XLM' },
    { chain: 'sui', symbol: 'USDC' },
    { chain: 'stellar', symbol: 'XLM' },
  ]);
});

test('Direct-to-recipient 1-hop bridging across all assets never lands on sender address', async () => {
  const SENDER_G = StellarKeypair.random().publicKey();
  const RECIPIENT_G = StellarKeypair.random().publicKey();
  const RECIPIENT_TRUSTLINE_G = StellarKeypair.random().publicKey();
  const RECIPIENT_SOL = '5e3w5R5AeVuxr1p2uV1h7f8z9yX4vT6kQ2mN3pB8wC1d';
  const SENDER_VAULT_C = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
  const DAVID_VAULT_C = 'CAGLU6HPLJCRIZN2NGBSDXZUJO4PCV24G52M7BSSY7PF7LCY6DGLHBQE';
  const NATIVE_SAC = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA';
  const USDC_SAC = 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75';

  const seenRecipients: string[] = [];
  const mockFetch: typeof fetch = (async (input: any, init?: any) => {
    const url = String(input);
    if (url.endsWith('/v0/tokens')) {
      return new Response(JSON.stringify(MOCK_TOKENS), { status: 200 });
    }
    if (url.includes('/accounts/' + SENDER_G)) {
      return new Response(
        JSON.stringify({
          account_id: SENDER_G,
          sequence: '44',
          subentry_count: 0,
          balances: [{ asset_type: 'native', balance: '6.2000000' }],
        }),
        { status: 200 }
      );
    }
    if (url.includes('/accounts/' + RECIPIENT_G)) {
      // Unactivated recipient G... account (HTTP 404 on Horizon)
      return new Response('{}', { status: 404 });
    }
    if (url.includes('/accounts/' + RECIPIENT_TRUSTLINE_G)) {
      // Activated recipient G... with USDC trustline
      return new Response(
        JSON.stringify({
          account_id: RECIPIENT_TRUSTLINE_G,
          sequence: '10',
          subentry_count: 1,
          balances: [
            { asset_type: 'native', balance: '2.0000000' },
            {
              asset_type: 'credit_alphanum4',
              asset_code: 'USDC',
              asset_issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
              balance: '0.0000000',
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/v0/quote')) {
      const body = JSON.parse(String(init?.body || '{}'));
      if (!body.dry) seenRecipients.push(body.recipient);
      const isSolDest = body.destinationAsset === 'nep141:sol.omft.near';
      const isStellarUsdcDest =
        body.destinationAsset ===
        'nep245:v2_1.omni.hot.tg:1100_111bzQBB65GxAPAVoxqmMcgYo5oS3txhqs1Uh1cgahKQUeTUq1TJu';
      const outHuman = isSolDest
        ? Number(BigInt(body.amount)) / 1e9
        : Number(BigInt(body.amount)) / 1e7;
      const inUsdc = isSolDest ? outHuman * 60 : isStellarUsdcDest ? outHuman * 1.01 : outHuman * 0.13;
      return new Response(
        JSON.stringify({
          correlationId: 'corr-direct-1hop',
          signature: 'ed25519:sig',
          quote: {
            amountIn: String(Math.ceil(inUsdc * 1e6)),
            amountInFormatted: inUsdc.toFixed(6),
            amountInUsd: inUsdc.toFixed(4),
            amountOut: body.amount,
            amountOutFormatted: outHuman.toString(),
            amountOutUsd: inUsdc.toFixed(4),
            minAmountOut: body.amount,
            timeEstimate: 30,
            deadline: '2026-12-26T22:12:09.003Z',
            ...(body.dry
              ? {}
              : {
                  depositAddress:
                    '0xdce2879ec45c54717c06f1d0d306d0b238e408caf6575863f840c0f77842662d',
                }),
          },
        }),
        { status: 201 }
      );
    }
    return new Response('{}', { status: 404 });
  }) as any;

  const svc = new NearIntentsService(mockFetch, {
    checkOriginBalanceOnChainFn: async () => ({ available: 100 }),
  });

  // 1. Sui USDC -> Stellar XLM (sender has NO Stellar wallet at all!) bridges EXACTLY 1.0 XLM DIRECTLY to RECIPIENT_G
  const directXlm = await svc.planStellarAutoBridgeFromSui({
    principalKey: 'gmail:alice@example.com',
    suiVaultId: SUI_VAULT,
    suiUsdcBalance: 10,
    suiNativeBalance: 0,
    vaultOwnerAddress: null,
    bridgeLandingAddressG: null,
    vaultContractId: null,
    vaultExists: false,
    existingVaultBalance: 0,
    tokenContractId: NATIVE_SAC,
    symbol: 'XLM',
    decimals: 7,
    tokenPolicyExists: false,
    transferAmountUi: 1,
    finalRecipientAddress: DAVID_VAULT_C,
    finalRecipientClassicG: RECIPIENT_G,
    finalRecipientHandle: '@test2',
    finalRecipientDomain: 'test2.iwallet.sui',
    finalRecipientDisplay: '@test2 (CAGLU6…GLHBQE)',
  });
  assert.equal(directXlm.kind, 'near_intents_auto_bridge');
  if (directXlm.kind === 'near_intents_auto_bridge') {
    assert.equal(directXlm.quote.recipientAddress, RECIPIENT_G);
    assert.equal(directXlm.quote.amountOut, '10000000'); // Exact 1.0 XLM, ZERO sender activation reserve!
    assert.equal(directXlm.postBridgeStellarSend, null);
    assert.equal(directXlm.pendingNearIntentsSwap.recipientAddress, RECIPIENT_G);
    assert.equal(directXlm.pendingNearIntentsSwap.postBridgeStellarSend, undefined);
    assert.equal(directXlm.pendingNearIntentsSwap.autoExecute, true);
    assert.match(directXlm.guidedReply, /directly to @test2/i);
  }

  // 2. Explicit "from USDC" (preferDirectBridgeFromOrigin: true) skips sender's 6.2 XLM and bridges DIRECTLY to RECIPIENT_G
  const explicitFromUsdc = await svc.planStellarAutoBridgeFromSui({
    principalKey: 'gmail:alice@example.com',
    suiVaultId: SUI_VAULT,
    suiUsdcBalance: 10,
    suiNativeBalance: 0,
    vaultOwnerAddress: SENDER_G,
    bridgeLandingAddressG: SENDER_G,
    vaultContractId: SENDER_VAULT_C,
    vaultExists: true,
    existingVaultBalance: 0,
    tokenContractId: NATIVE_SAC,
    symbol: 'XLM',
    decimals: 7,
    tokenPolicyExists: true,
    transferAmountUi: 2,
    finalRecipientAddress: DAVID_VAULT_C,
    finalRecipientClassicG: RECIPIENT_G,
    finalRecipientHandle: '@test2',
    finalRecipientDisplay: '@test2 (CAGLU6…GLHBQE)',
    preferredOriginAsset: 'USDC',
    preferDirectBridgeFromOrigin: true,
  });
  assert.equal(explicitFromUsdc.kind, 'near_intents_auto_bridge');
  if (explicitFromUsdc.kind === 'near_intents_auto_bridge') {
    assert.equal(explicitFromUsdc.quote.recipientAddress, RECIPIENT_G);
    assert.equal(explicitFromUsdc.quote.amountOut, '20000000');
    assert.equal(explicitFromUsdc.postBridgeStellarSend, null);
  }

  // 3. Sub-1-XLM transfer to unactivated Stellar G... returns clear protocol error (never diverts to sender!)
  const subOneXlm = await svc.planStellarAutoBridgeFromSui({
    principalKey: 'gmail:alice@example.com',
    suiVaultId: SUI_VAULT,
    suiUsdcBalance: 10,
    suiNativeBalance: 0,
    vaultOwnerAddress: SENDER_G,
    bridgeLandingAddressG: SENDER_G,
    vaultContractId: SENDER_VAULT_C,
    vaultExists: false,
    existingVaultBalance: 0,
    tokenContractId: NATIVE_SAC,
    symbol: 'XLM',
    decimals: 7,
    tokenPolicyExists: true,
    transferAmountUi: 0.5,
    finalRecipientAddress: DAVID_VAULT_C,
    finalRecipientClassicG: RECIPIENT_G,
    finalRecipientHandle: '@test2',
    finalRecipientDisplay: '@test2 (CAGLU6…GLHBQE)',
    preferDirectBridgeFromOrigin: true,
  });
  assert.equal(subOneXlm.kind, 'unavailable');
  if (subOneXlm.kind === 'unavailable') {
    assert.match(subOneXlm.reason, /at least 1 XLM/i);
  }

  // 4. Sui USDC -> Stellar USDC to recipient WITH USDC trustline bridges DIRECTLY to RECIPIENT_TRUSTLINE_G
  const directUsdc = await svc.planStellarAutoBridgeFromSui({
    principalKey: 'gmail:alice@example.com',
    suiVaultId: SUI_VAULT,
    suiUsdcBalance: 10,
    suiNativeBalance: 0,
    vaultOwnerAddress: null,
    bridgeLandingAddressG: null,
    vaultContractId: null,
    vaultExists: false,
    existingVaultBalance: 0,
    tokenContractId: USDC_SAC,
    symbol: 'USDC',
    decimals: 7,
    tokenPolicyExists: false,
    transferAmountUi: 3,
    finalRecipientAddress: RECIPIENT_TRUSTLINE_G,
    finalRecipientClassicG: RECIPIENT_TRUSTLINE_G,
    finalRecipientHandle: '@bob',
    finalRecipientDisplay: '@bob',
  });
  assert.equal(directUsdc.kind, 'near_intents_auto_bridge');
  if (directUsdc.kind === 'near_intents_auto_bridge') {
    assert.equal(directUsdc.quote.recipientAddress, RECIPIENT_TRUSTLINE_G);
    assert.equal(directUsdc.quote.destinationToken.symbol, 'USDC');
    assert.equal(directUsdc.postBridgeStellarSend, null);
  }

  // 5. Sui USDC -> Solana SOL bridges DIRECTLY to recipient's Solana address in 1 hop
  const directSol = await svc.planSolanaAutoBridgeFromSui({
    principalKey: 'gmail:alice@example.com',
    suiVaultId: SUI_VAULT,
    suiUsdcBalance: 20,
    suiNativeBalance: 0,
    symbol: 'SOL',
    transferAmountUi: 0.1,
    finalRecipientAddress: RECIPIENT_SOL,
    finalRecipientHandle: '@test2',
    finalRecipientDisplay: '@test2 (5e3w…wC1d)',
  });
  assert.equal(directSol.kind, 'near_intents_auto_bridge');
  if (directSol.kind === 'near_intents_auto_bridge') {
    assert.equal(directSol.quote.recipientAddress, RECIPIENT_SOL);
    assert.equal(directSol.quote.destinationToken.symbol, 'SOL');
    assert.equal(directSol.quote.amountOut, '100000000'); // 0.1 SOL
    assert.equal(directSol.pendingNearIntentsSwap.recipientAddress, RECIPIENT_SOL);
    assert.equal(directSol.pendingNearIntentsSwap.autoExecute, true);
  }

  // Verify ZERO live quotes ever routed to SENDER_G!
  assert.deepEqual(seenRecipients, [RECIPIENT_G, RECIPIENT_G, RECIPIENT_TRUSTLINE_G, RECIPIENT_SOL]);
  assert.ok(!seenRecipients.includes(SENDER_G), 'Must NEVER route direct recipient bridge through sender address');
});

test('planSuiAutoBridgeFromStellar unlocks pre-funded uninitialized Stellar vault and floors sub-minimum dust sends via sender Sui vault + exact ZK delivery', async () => {
  const SENDER_G = StellarKeypair.random().publicKey();
  const SENDER_VAULT_C = 'CBZ3CE6G4KTNLEKMZ7PL3YX3JCRWG5X3F526LBYCI23CUY7SOIYPDMAL';
  const SUI_SENDER_VAULT = '0x371866c23e9b73d8548dd6783575557a2711da4fa2d017c27ce70835ef612598';
  const SUI_DEST_TEST = '0xe0337ed72037973100c546a12a9de99441b2932d8cfd258a8461d6280e4f319b';
  const DEPOSIT_G = StellarKeypair.random().publicKey();

  const quoteBodies: Array<Record<string, any>> = [];
  const mockFetch: typeof fetch = (async (input: any, init?: any) => {
    const url = String(input);
    if (url.endsWith('/v0/tokens')) {
      return new Response(JSON.stringify(MOCK_TOKENS), { status: 200 });
    }
    if (url.includes(`/accounts/${SENDER_G}`)) {
      // Unactivated Classic G... account on Stellar Mainnet (all 5 XLM are pre-funded on C_vault!)
      return new Response(JSON.stringify({ status: 404 }), { status: 404 });
    }
    if (url.endsWith('/v0/quote')) {
      const body = JSON.parse(String(init?.body || '{}'));
      quoteBodies.push(body);
      const outMist = BigInt(String(body.amount || '0'));
      if (outMist < 219_835_123n) {
        return new Response(
          JSON.stringify({
            message: 'Amount is too low for bridge, try at least 219835123',
          }),
          { status: 400 }
        );
      }
      // ~5.2 XLM per 1 SUI
      const xlmIn = (Number(outMist) / 1e9) * 5.2;
      const xlmStroops = Math.ceil(xlmIn * 1e7).toString();
      return new Response(
        JSON.stringify({
          correlationId: 'corr-prefunded-floor',
          quote: {
            amountIn: xlmStroops,
            amountInFormatted: xlmIn.toFixed(6),
            amountInUsd: (xlmIn * 0.115).toFixed(4),
            amountOut: outMist.toString(),
            amountOutFormatted: (Number(outMist) / 1e9).toFixed(6),
            amountOutUsd: ((Number(outMist) / 1e9) * 0.6).toFixed(4),
            minAmountOut: outMist.toString(),
            timeEstimate: 35,
            deadline: new Date(Date.now() + 20 * 60_000).toISOString(),
            ...(body.dry ? {} : { depositAddress: DEPOSIT_G, depositMemo: '554433221' }),
          },
        }),
        { status: 200 }
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  }) as typeof fetch;

  const svc = new NearIntentsService(mockFetch, {
    checkOriginBalanceOnChainFn: async () => ({ available: 5, vaultBalance: 5, ownerSpendable: 0 }),
  });

  // 1. Sub-minimum 0.02 SUI to @test from 5.0 XLM pre-funded uninitialized Stellar vault:
  //    - Recognizes 5.0 XLM - 1.05 XLM activation reserve = 3.95 XLM usable
  //    - Detects NEAR Intents 219835123 MIST floor, bridges ~0.2374 SUI to sender's Sui vault (never overpaying @test!)
  //    - Attaches postBridgeSuiSend (needsSuiDexSwap=false, transferAmountUi=0.02 -> @test)
  //    - Sets fundingPlan.needsVaultInit=true & needsVaultWithdrawFirst=true
  const plan = await svc.planSuiAutoBridgeFromStellar({
    principalKey: 'gmail:test2@example.com',
    suiVaultId: SUI_SENDER_VAULT,
    stellarVaultOwnerAddress: SENDER_G,
    stellarDeviceG: SENDER_G,
    stellarVaultContractId: SENDER_VAULT_C,
    stellarVaultExists: false,
    stellarVaultXlmBalance: 5,
    stellarVaultUsdcBalance: 0,
    desiredAsset: 'SUI',
    desiredSymbol: 'SUI',
    transferAmountUi: 0.02,
    finalRecipientAddress: SUI_DEST_TEST,
    finalRecipientHandle: '@test',
    finalRecipientDomain: 'test.iwallet.sui',
    finalRecipientDisplay: '@test (test.iwallet.sui)',
    isExternalRecipient: false,
  });

  assert.equal(plan.kind, 'near_intents_auto_bridge');
  if (plan.kind === 'near_intents_auto_bridge') {
    assert.equal(plan.quote.recipientAddress, SUI_SENDER_VAULT);
    assert.ok(Number(plan.quote.amountOutFormatted) >= 0.22);
    assert.ok(plan.postBridgeSuiSend);
    assert.equal(plan.postBridgeSuiSend.needsSuiDexSwap, false);
    assert.equal(plan.postBridgeSuiSend.transferAmountUi, 0.02);
    assert.equal(plan.postBridgeSuiSend.finalRecipientAddress, SUI_DEST_TEST);
    assert.equal(plan.quote.fundingPlan?.rail, 'stellar_memo_payment');
    if (plan.quote.fundingPlan?.rail === 'stellar_memo_payment') {
      assert.equal(plan.quote.fundingPlan.needsVaultWithdrawFirst, true);
      assert.equal(plan.quote.fundingPlan.needsVaultInit, true);
      assert.equal(plan.quote.fundingPlan.vaultContractId, SENDER_VAULT_C);
    }
    assert.equal(plan.pendingNearIntentsSwap.autoExecute, true);
    assert.match(plan.guidedReply, /0\.02 SUI.*@test/i);
  }

  // Verify live quote routed to SUI_SENDER_VAULT (NOT overpaying SUI_DEST_TEST!)
  const liveBody = quoteBodies.find((b) => b.dry === false);
  assert.equal(liveBody?.recipient, SUI_SENDER_VAULT);

  // 2. Direct 0.5 SUI (>= bridge floor) still delivers 1-hop directly to @test with ZERO postBridgeSuiSend!
  const directPlan = await svc.planSuiAutoBridgeFromStellar({
    principalKey: 'gmail:test2@example.com',
    suiVaultId: SUI_SENDER_VAULT,
    stellarVaultOwnerAddress: SENDER_G,
    stellarDeviceG: SENDER_G,
    stellarVaultContractId: SENDER_VAULT_C,
    stellarVaultExists: false,
    stellarVaultXlmBalance: 5,
    stellarVaultUsdcBalance: 0,
    desiredAsset: 'SUI',
    desiredSymbol: 'SUI',
    transferAmountUi: 0.5,
    finalRecipientAddress: SUI_DEST_TEST,
    finalRecipientHandle: '@test',
    finalRecipientDomain: 'test.iwallet.sui',
    finalRecipientDisplay: '@test (test.iwallet.sui)',
    isExternalRecipient: false,
  });
  assert.equal(directPlan.kind, 'near_intents_auto_bridge');
  if (directPlan.kind === 'near_intents_auto_bridge') {
    assert.equal(directPlan.quote.recipientAddress, SUI_DEST_TEST);
    assert.equal(directPlan.postBridgeSuiSend, null);
    assert.equal(directPlan.quote.amountOut, '500000000');
  }

  // 3. Pre-funded vault with only 2.0 XLM (0.95 XLM usable after 1.05 XLM activation reserve < ~1.24 XLM needed)
  //    returns unavailable cleanly instead of over-committing.
  const insufficientPlan = await svc.planSuiAutoBridgeFromStellar({
    principalKey: 'gmail:test2@example.com',
    suiVaultId: SUI_SENDER_VAULT,
    stellarVaultOwnerAddress: SENDER_G,
    stellarDeviceG: SENDER_G,
    stellarVaultContractId: SENDER_VAULT_C,
    stellarVaultExists: false,
    stellarVaultXlmBalance: 2,
    stellarVaultUsdcBalance: 0,
    desiredAsset: 'SUI',
    desiredSymbol: 'SUI',
    transferAmountUi: 0.02,
    finalRecipientAddress: SUI_DEST_TEST,
    finalRecipientHandle: '@test',
    finalRecipientDomain: 'test.iwallet.sui',
    finalRecipientDisplay: '@test (test.iwallet.sui)',
    isExternalRecipient: false,
  });
  assert.equal(insufficientPlan.kind, 'unavailable');
  if (insufficientPlan.kind === 'unavailable') {
    assert.match(insufficientPlan.reason, /activation reserve|needs/i);
  }

  // 4. Live CAP-0051 Passkey-owned (C...) Stellar ZK Vault holding 5 XLM with unactivated Classic G... hopper:
  //    sets needsBridgeHopperActivation=true (NOT needsVaultInit) and preserves vaultOwnerAddress=C_passkey!
  const PASSKEY_C = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
  const passkeyVaultPlan = await svc.planSuiAutoBridgeFromStellar({
    principalKey: 'gmail:test2@example.com',
    suiVaultId: SUI_SENDER_VAULT,
    stellarVaultOwnerAddress: PASSKEY_C,
    stellarDeviceG: SENDER_G,
    stellarVaultContractId: SENDER_VAULT_C,
    stellarVaultExists: true,
    stellarVaultXlmBalance: 5,
    stellarVaultUsdcBalance: 0,
    desiredAsset: 'SUI',
    desiredSymbol: 'SUI',
    transferAmountUi: 0.02,
    finalRecipientAddress: SUI_DEST_TEST,
    finalRecipientHandle: '@test',
    finalRecipientDomain: 'test.iwallet.sui',
    finalRecipientDisplay: '@test (test.iwallet.sui)',
    isExternalRecipient: false,
  });
  assert.equal(passkeyVaultPlan.kind, 'near_intents_auto_bridge');
  if (passkeyVaultPlan.kind === 'near_intents_auto_bridge') {
    assert.equal(passkeyVaultPlan.quote.fundingPlan?.rail, 'stellar_memo_payment');
    if (passkeyVaultPlan.quote.fundingPlan?.rail === 'stellar_memo_payment') {
      assert.equal(passkeyVaultPlan.quote.fundingPlan.vaultOwnerAddress, PASSKEY_C);
      assert.equal(passkeyVaultPlan.quote.fundingPlan.needsVaultWithdrawFirst, true);
      assert.equal(passkeyVaultPlan.quote.fundingPlan.needsVaultInit, undefined);
      assert.equal(passkeyVaultPlan.quote.fundingPlan.needsBridgeHopperActivation, true);
    }
    assert.equal(passkeyVaultPlan.postBridgeSuiSend?.transferAmountUi, 0.02);
  }
});

test('getSwapStatus exposes live bridge sub-phases and fast-detects Stellar Horizon settlement ahead of 1Click indexer lag', async () => {
  const RECIPIENT_G = StellarKeypair.random().publicKey();
  const DEPOSIT_ADDR = `0x${'ab'.repeat(24)}${Date.now().toString(16).padStart(16, '0')}`;
  const STELLAR_TX_HASH = '27bb9ba961696ca6b86912de25bff5808d32aac75c89a643362e6e99674cfb6f';
  const SWAP_CREATED_AT = '2026-12-29T13:52:30.000Z';

  let mockClickStatus: any = {};
  let mockHorizonEffects: any[] = [];
  let horizonCheckedCount = 0;

  const mockFetch: typeof fetch = (async (input: any) => {
    const url = String(input);
    if (url.includes('/v0/status')) {
      return new Response(JSON.stringify(mockClickStatus), { status: 200 });
    }
    if (url.includes(`/accounts/${RECIPIENT_G}/effects`)) {
      horizonCheckedCount++;
      return new Response(
        JSON.stringify({ _embedded: { records: mockHorizonEffects } }),
        { status: 200 }
      );
    }
    if (url.includes('/operations/284551191203008513')) {
      return new Response(
        JSON.stringify({
          id: '284551191203008513',
          type: 'invoke_host_function',
          transaction_successful: true,
          transaction_hash: STELLAR_TX_HASH,
        }),
        { status: 200 }
      );
    }
    return new Response('{}', { status: 404 });
  }) as any;

  const svc = new NearIntentsService(mockFetch);

  // 1. Swapping on NEAR (only 1 intentHash, 2 nearTxHashes) -> swapping_on_near, does NOT query Horizon yet
  mockClickStatus = {
    status: 'PROCESSING',
    updatedAt: '2026-12-29T13:53:05.000Z',
    swapDetails: {
      originChainTxHashes: [{ hash: '6tmWqTtQNnfhD1CzVkeeXi76JkLSoDqgTRjB38i1Gpwr' }],
      destinationChainTxHashes: [],
      intentHashes: ['FS6tquZTWSf8aG9FmB1NiEpi7neWVVEGuhr3xf1ud8Hs'],
      nearTxHashes: ['nearTx1', 'nearTx2'],
      amountOutFormatted: '1.0',
    },
    quoteResponse: {
      timestamp: SWAP_CREATED_AT,
      quoteRequest: {
        destinationAsset: 'nep245:v2_1.omni.hot.tg:1100_111bzQBB5v7AhLyPMDwS8uJgQV24KaAPXtwyVWu2KXbbfQU6NXRCz',
        recipient: RECIPIENT_G,
      },
      quote: { amountOutFormatted: '1.0' },
    },
  };
  const swappingSt = await svc.getSwapStatus({ depositAddress: DEPOSIT_ADDR });
  assert.equal(swappingSt.status, 'PROCESSING');
  assert.equal(swappingSt.isTerminal, false);
  assert.equal(swappingSt.bridgePhase, 'swapping_on_near');
  assert.equal(horizonCheckedCount, 0);

  // 2. NEAR withdrawal burn complete (2 intentHashes, 4 nearTxHashes), but only an OLD pre-swap Horizon credit exists -> stays relaying_to_destination
  mockClickStatus = {
    ...mockClickStatus,
    updatedAt: '2026-12-29T13:53:36.000Z',
    swapDetails: {
      ...mockClickStatus.swapDetails,
      intentHashes: ['intent1', 'intent2'],
      nearTxHashes: ['nearTx1', 'nearTx2', 'nearTx3', 'nearTx4'],
    },
  };
  mockHorizonEffects = [
    {
      type: 'account_credited',
      account: RECIPIENT_G,
      asset_type: 'native',
      amount: '1.0000000',
      created_at: '2026-12-25T13:00:00Z', // Older than swap creation -> must ignore!
      _links: { operation: { href: 'https://horizon.stellar.org/operations/284551191203008513' } },
    },
  ];
  const relayingSt = await svc.getSwapStatus({ depositAddress: DEPOSIT_ADDR });
  assert.equal(relayingSt.status, 'PROCESSING');
  assert.equal(relayingSt.isTerminal, false);
  assert.equal(relayingSt.bridgePhase, 'relaying_to_destination');
  assert.match(relayingSt.phaseLabel || '', /Stellar bridge relayer/i);
  assert.equal(horizonCheckedCount, 1);

  // 3. Matching post-swap Stellar Horizon credit lands while 1Click STILL lags on PROCESSING -> promotes immediately to SUCCESS!
  mockHorizonEffects = [
    {
      type: 'account_credited',
      account: RECIPIENT_G,
      asset_type: 'native',
      amount: '1.0000000',
      created_at: '2026-12-29T13:58:04Z',
      _links: { operation: { href: 'https://horizon.stellar.org/operations/284551191203008513' } },
    },
  ];
  const fastSettled = await svc.getSwapStatus({ depositAddress: DEPOSIT_ADDR });
  assert.equal(fastSettled.status, 'SUCCESS');
  assert.equal(fastSettled.isTerminal, true);
  assert.equal(fastSettled.isSuccess, true);
  assert.equal(fastSettled.settledViaDestinationChain, true);
  assert.equal(fastSettled.bridgePhase, 'settled');
  assert.deepEqual(fastSettled.destinationTxHashes, [STELLAR_TX_HASH]);
  assert.ok(fastSettled.destinationExplorerUrls[0]?.includes(STELLAR_TX_HASH));
});

test('Smart Vault-First & Shortfall Complement: Stellar, Sui, and Solana vaults complement ONLY the shortfall via NEAR Intents', async () => {
  const SENDER_G = StellarKeypair.random().publicKey();
  const RECIPIENT_G = StellarKeypair.random().publicKey();
  const DEPOSIT_G = StellarKeypair.random().publicKey();
  const SENDER_VAULT_C = 'CBB2L6XS7AIOVINXMNCMZU7Z2BBTIDPGPVX7AGCVB6C2ES76KMRHHEM7';
  const SUI_SENDER_VAULT = '0xe0337ed72037973100c546a12a9de99441b2932d8cfd258a8461d6280e4f319b';
  const SUI_RECIPIENT_VAULT = '0x371866c23e9b73d8548dd6783575557a2711da4fa2d017c27ce70835ef612598';
  const SOL_OWNER = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
  const SOL_VAULT_PDA = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
  const SOL_TREASURY_PDA = '5e3w2D1u9e2a4M5rL1o3V8kH7jN6pQ4tR2sW9xY1zC1d';
  const SOL_RECIPIENT = '3yFwqXBfZY4jBVUafQ1YEXw189y2dN3V5KQq9uzBDycu';
  const NATIVE_SAC = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA';

  const liveQuotes: Array<{ originAsset: string; destinationAsset: string; amount: string; recipient: string }> = [];

  const mockFetch: typeof fetch = (async (input: any, init?: any) => {
    const url = String(input);
    if (url.endsWith('/v0/tokens')) {
      return new Response(
        JSON.stringify([
          { assetId: 'nep141:sui-usdc.omft.near', decimals: 6, blockchain: 'sui', symbol: 'USDC', price: 1 },
          { assetId: 'nep141:sui.omft.near', decimals: 9, blockchain: 'sui', symbol: 'SUI', price: 1.5 },
          { assetId: 'nep245:v2_1.omni.hot.tg:1100_xlm', decimals: 7, blockchain: 'stellar', symbol: 'XLM', price: 0.12 },
          { assetId: 'nep141:sol.omft.near', decimals: 9, blockchain: 'sol', symbol: 'SOL', price: 150 },
        ]),
        { status: 200 }
      );
    }
    if (url.includes(`/accounts/${SENDER_G}`)) {
      // Activated Classic G... with 1.20 XLM (0.05 spendable above 1.15 reserve)
      return new Response(
        JSON.stringify({
          id: SENDER_G,
          subentry_count: 0,
          balances: [{ asset_type: 'native', balance: '1.2000000' }],
        }),
        { status: 200 }
      );
    }
    if (url.includes(`/accounts/${RECIPIENT_G}`)) {
      return new Response(
        JSON.stringify({
          id: RECIPIENT_G,
          subentry_count: 0,
          balances: [{ asset_type: 'native', balance: '5.0000000' }],
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/v0/quote')) {
      const body = JSON.parse(String(init?.body || '{}'));
      if (!body.dry) {
        liveQuotes.push({
          originAsset: body.originAsset,
          destinationAsset: body.destinationAsset,
          amount: String(body.amount),
          recipient: String(body.recipient),
        });
      }
      const isStellarOrigin = String(body.originAsset).includes('1100_xlm');
      const isSolDest = String(body.destinationAsset).includes('sol.omft.near');
      const isSuiDest = String(body.destinationAsset).includes('sui.omft.near');
      const outBase = Number(body.amount);
      const outFmt = isSolDest || isSuiDest ? (outBase / 1e9).toFixed(6) : (outBase / 1e7).toFixed(4);
      const inFmt = isStellarOrigin ? '10.0' : '0.13';
      const inBase = isStellarOrigin ? '100000000' : '130000';
      return new Response(
        JSON.stringify({
          correlationId: 'corr-complement',
          quote: {
            amountIn: inBase,
            amountInFormatted: inFmt,
            amountInUsd: '0.13',
            amountOut: String(body.amount),
            amountOutFormatted: outFmt,
            minAmountOut: String(body.amount),
            depositAddress: isStellarOrigin ? DEPOSIT_G : '0x' + '22'.repeat(32),
            depositMemo: isStellarOrigin ? '987654' : undefined,
            timeEstimate: 30,
            deadline: new Date(Date.now() + 1800_000).toISOString(),
          },
        }),
        { status: 201 }
      );
    }
    return new Response('{}', { status: 404 });
  }) as any;

  const svc = new NearIntentsService(mockFetch, {
    checkOriginBalanceOnChainFn: async () => ({ available: 500, vaultBalance: 500 }),
  });

  // 1. Stellar shortfall complement: User holds 2.0 XLM in Stellar AI Vault, sends 3.0 XLM to @bob (who has RECIPIENT_G).
  //    Must bridge ONLY 1.0 XLM shortfall to SENDER_G (NOT 3.0 XLM directly to RECIPIENT_G!) and ZK-send full 3.0 XLM!
  const stellarComplement = await svc.planStellarAutoBridgeFromSui({
    principalKey: 'gmail:test@example.com',
    suiVaultId: SUI_SENDER_VAULT,
    suiUsdcBalance: 1,
    suiNativeBalance: 0,
    vaultOwnerAddress: SENDER_G,
    bridgeLandingAddressG: SENDER_G,
    vaultContractId: SENDER_VAULT_C,
    vaultExists: true,
    existingVaultBalance: 2,
    tokenContractId: NATIVE_SAC,
    symbol: 'XLM',
    decimals: 7,
    tokenPolicyExists: true,
    transferAmountUi: 3,
    finalRecipientAddress: RECIPIENT_G,
    finalRecipientClassicG: RECIPIENT_G,
    finalRecipientHandle: '@bob',
    finalRecipientDisplay: '@bob',
  });
  assert.equal(stellarComplement.kind, 'near_intents_auto_bridge');
  if (stellarComplement.kind === 'near_intents_auto_bridge') {
    assert.equal(stellarComplement.quote.recipientAddress, SENDER_G);
    assert.equal(Number(stellarComplement.quote.amountOutFormatted), 1);
    assert.equal(stellarComplement.postBridgeStellarSend?.transferAmountUi, 3);
    assert.equal(stellarComplement.postBridgeStellarSend?.depositToVaultAmountUi, 1);
    assert.match(stellarComplement.guidedReply, /complementing/i);
  }

  // 2. Sui shortfall complement: User holds 0.6 SUI in Sui AI Vault, sends 1.0 SUI to @test2.
  //    Must bridge ONLY 0.4 SUI shortfall from Stellar XLM into SUI_SENDER_VAULT + postBridgeSuiSend for full 1.0 SUI!
  const suiComplement = await svc.planSuiAutoBridgeFromStellar({
    principalKey: 'gmail:test@example.com',
    suiVaultId: SUI_SENDER_VAULT,
    existingSuiVaultBalance: 0.6,
    stellarVaultOwnerAddress: SENDER_G,
    stellarDeviceG: SENDER_G,
    stellarVaultContractId: SENDER_VAULT_C,
    stellarVaultExists: true,
    stellarVaultXlmBalance: 50,
    stellarVaultUsdcBalance: 0,
    desiredAsset: 'SUI',
    desiredSymbol: 'SUI',
    transferAmountUi: 1.0,
    finalRecipientAddress: SUI_RECIPIENT_VAULT,
    finalRecipientHandle: '@test2',
    finalRecipientDisplay: '@test2',
    isExternalRecipient: false,
  });
  assert.equal(suiComplement.kind, 'near_intents_auto_bridge');
  if (suiComplement.kind === 'near_intents_auto_bridge') {
    assert.equal(suiComplement.quote.recipientAddress, SUI_SENDER_VAULT);
    assert.equal(Number(suiComplement.quote.amountOutFormatted), 0.4);
    assert.equal(suiComplement.postBridgeSuiSend?.transferAmountUi, 1.0);
    assert.equal(suiComplement.postBridgeSuiSend?.finalRecipientAddress, SUI_RECIPIENT_VAULT);
    assert.match(suiComplement.guidedReply, /complementing your 0\.6 SUI/i);
  }

  // 3. Solana shortfall complement + Stellar fallback: User has 0 Sui balance, 0.04 SOL in Solana AI Vault,
  //    50 XLM in Stellar AI Vault, sends 0.1 SOL to @test2.
  //    Must bridge ONLY 0.06 SOL shortfall from Stellar XLM into SOL_TREASURY_PDA + postBridgeSolanaSend for full 0.1 SOL!
  const solComplement = await svc.planSolanaAutoBridgeFromSui({
    principalKey: 'gmail:test@example.com',
    suiVaultId: SUI_SENDER_VAULT,
    suiUsdcBalance: 0,
    suiNativeBalance: 0,
    symbol: 'SOL',
    transferAmountUi: 0.1,
    existingSolanaVaultBalance: 0.04,
    solanaVaultOwnerAddress: SOL_OWNER,
    solanaVaultPda: SOL_VAULT_PDA,
    solanaTreasuryPda: SOL_TREASURY_PDA,
    solanaDecimals: 9,
    stellarFallback: {
      stellarDeviceG: SENDER_G,
      stellarVaultOwnerAddress: SENDER_G,
      stellarVaultContractId: SENDER_VAULT_C,
      stellarVaultExists: true,
      stellarVaultXlmBalance: 50,
      stellarVaultUsdcBalance: 0,
    },
    finalRecipientAddress: SOL_RECIPIENT,
    finalRecipientHandle: '@test2',
    finalRecipientDisplay: '@test2',
  });
  assert.equal(solComplement.kind, 'near_intents_auto_bridge');
  if (solComplement.kind === 'near_intents_auto_bridge') {
    assert.equal(solComplement.quote.originToken.blockchain, 'stellar');
    assert.equal(solComplement.quote.recipientAddress, SOL_TREASURY_PDA);
    assert.equal(Number(solComplement.quote.amountOutFormatted), 0.06);
    assert.equal(solComplement.postBridgeSolanaSend?.transferAmountUi, 0.1);
    assert.equal(solComplement.postBridgeSolanaSend?.finalRecipientAddress, SOL_RECIPIENT);
    assert.match(solComplement.guidedReply, /complementing your 0\.04 SOL/i);
  }

  assert.equal(liveQuotes.length, 3);
});

test('Cross-chain equivalent sends ("send SUI equivalent to 1 XLM to @test") route to near_intents and unlock pre-funded Passkey Stellar vaults with 0 Sui balance', async () => {
  // 1. Verify turn routing never misroutes "send SUI equivalent to 1 XLM to @test" into stellar_rail (Sui->Stellar)
  const d1 = classifyTurnDomains('send SUI equivalent to 1 XLM to @test');
  assert.ok(d1.has('near_intents'), 'Must route "send SUI equivalent to 1 XLM to @test" to near_intents');
  assert.ok(!d1.has('stellar_rail'), 'Must NOT route Sui-destination send into stellar_rail');

  const d2 = classifyTurnDomains('send 0.5 SUI from my XLM to @test');
  assert.ok(d2.has('near_intents'));
  assert.ok(!d2.has('stellar_rail'));

  const d3 = classifyTurnDomains('send SOL equivalent to 2 XLM to @test');
  assert.ok(d3.has('near_intents'));
  assert.ok(!d3.has('stellar_rail'));

  // 2. Verify explicit Stellar XLM send funded by Sui STILL routes cleanly to stellar_rail
  const d4 = classifyTurnDomains('send 1 XLM from my Sui balance to @test2');
  assert.ok(d4.has('stellar_rail'));
  assert.ok(!d4.has('near_intents'));

  // 3. Verify pre-funded uninitialized Passkey-owned (C...) Stellar vault (4 XLM) with 0 Sui balance
  //    plans Stellar -> Sui bridge (auto-flooring 1 XLM equivalent ~0.195 SUI into sender Sui vault + exact ZK send!)
  const DEVICE_G = StellarKeypair.random().publicKey();
  const DEPOSIT_G = StellarKeypair.random().publicKey();
  const PASSKEY_OWNER_C = 'CBCIM3PSJ7D7IPX3YWU7JWQEECMJPCM6D6FNKDEKRVPI7ZGGRWZDMJ5C';
  const VAULT_C = 'CAEURG6RMSEEYMSPPNPWXX4A25Z7LMMHYQQNEZO6ST3VSNQZO3CHRIVU';
  const SUI_SENDER_VAULT = '0x371866c23e9b73d8548dd6783575557a2711da4fa2d017c27ce70835ef612598';
  const SUI_RECIPIENT = '0xe0337ed72037973100c546a12a9de99441b2932d8cfd258a8461d6280e4f319b';

  const mockFetch: typeof fetch = (async (input: any, init?: any) => {
    const url = String(input);
    if (url.endsWith('/v0/tokens')) {
      return new Response(
        JSON.stringify([
          { assetId: 'nep245:v2_1.omni.hot.tg:1100_xlm', decimals: 7, blockchain: 'stellar', symbol: 'XLM', price: 0.11 },
          { assetId: 'nep141:sui.omft.near', decimals: 9, blockchain: 'sui', symbol: 'SUI', price: 0.56 },
        ]),
        { status: 200 }
      );
    }
    if (url.includes(`/accounts/${DEVICE_G}`)) {
      return new Response('{}', { status: 404 }); // Unactivated Classic G... hopper
    }
    if (url.endsWith('/v0/quote')) {
      const body = JSON.parse(String(init?.body || '{}'));
      const outBase = Number(body.amount);
      if (outBase < 220_000_000) {
        return new Response(
          JSON.stringify({ message: 'Amount is too low for bridge, try at least 220000000' }),
          { status: 400 }
        );
      }
      return new Response(
        JSON.stringify({
          correlationId: 'corr-passkey-prefunded',
          quote: {
            amountIn: '13000000',
            amountInFormatted: '1.30',
            amountInUsd: '0.14',
            amountOut: String(outBase),
            amountOutFormatted: (outBase / 1e9).toFixed(6),
            minAmountOut: String(outBase),
            depositAddress: DEPOSIT_G,
            depositMemo: '777888',
            timeEstimate: 42,
            deadline: new Date(Date.now() + 1800_000).toISOString(),
          },
        }),
        { status: 201 }
      );
    }
    return new Response('{}', { status: 404 });
  }) as any;

  const svc = new NearIntentsService(mockFetch, {
    checkOriginBalanceOnChainFn: async () => ({ available: 4, vaultBalance: 4 }),
  });

  const plan = await svc.planSuiAutoBridgeFromStellar({
    principalKey: 'gmail:test2@example.com',
    suiVaultId: SUI_SENDER_VAULT,
    existingSuiVaultBalance: 0,
    stellarVaultOwnerAddress: PASSKEY_OWNER_C,
    stellarDeviceG: DEVICE_G,
    stellarVaultContractId: VAULT_C,
    stellarVaultExists: false,
    stellarVaultXlmBalance: 4,
    stellarVaultUsdcBalance: 0,
    desiredAsset: 'SUI',
    desiredSymbol: 'SUI',
    transferAmountUi: 0.195, // 1 XLM equivalent in SUI
    finalRecipientAddress: SUI_RECIPIENT,
    finalRecipientHandle: '@test',
    finalRecipientDisplay: '@test',
    isExternalRecipient: false,
  });

  assert.equal(plan.kind, 'near_intents_auto_bridge');
  if (plan.kind === 'near_intents_auto_bridge') {
    assert.equal(plan.quote.originToken.symbol, 'XLM');
    assert.equal(plan.quote.destinationToken.symbol, 'SUI');
    assert.equal(plan.quote.recipientAddress, SUI_SENDER_VAULT);
    assert.equal(plan.postBridgeSuiSend?.transferAmountUi, 0.195);
    assert.equal(plan.postBridgeSuiSend?.finalRecipientAddress, SUI_RECIPIENT);
    assert.equal(plan.quote.fundingPlan?.rail, 'stellar_memo_payment');
    if (plan.quote.fundingPlan?.rail === 'stellar_memo_payment') {
      assert.equal(plan.quote.fundingPlan.needsVaultInit, true);
      assert.equal(plan.quote.fundingPlan.needsBridgeHopperActivation, true);
      assert.equal(plan.quote.fundingPlan.vaultOwnerAddress, PASSKEY_OWNER_C);
    }
  }
});
