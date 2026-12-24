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
import { classifyTurnDomains } from '../agent/context-engine.js';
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
