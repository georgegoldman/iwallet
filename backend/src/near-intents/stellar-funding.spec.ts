import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { tryDeterministicToolReply } from '../agent/context-engine.js';
import { sb } from '../supabase.js';
import {
  deriveStellarVaultContractId,
  resolveBoundStellarDeviceOwnerForUser,
  resolveBoundStellarOwnerForUser,
} from '../stellar/stellar-vault.service.js';
import { getStellarEnvironmentConfig } from '../utils/constants.js';
import { NearIntentsService, type SuiAutoBridgeFromStellarInput } from './near-intents.service.js';

const sender = '0x' + '1'.repeat(64);
const principal = '0x' + '2'.repeat(64);
const input: SuiAutoBridgeFromStellarInput = {
  user: { gmail: '', sub: 'test', address: principal, agentId: sender },
  principalKey: principal,
  suiVaultId: sender,
  stellarVaultOwnerAddress: StrKey.encodeContract(Buffer.alloc(32, 3)),
  stellarVaultContractId: StrKey.encodeContract(Buffer.alloc(32, 4)),
  stellarVaultExists: false,
  stellarDeviceG: Keypair.random().publicKey(),
  stellarVaultXlmBalance: 0,
  stellarVaultUsdcBalance: 0,
  desiredAsset: 'SUI',
  desiredSymbol: 'SUI',
  transferAmountUi: 0.02,
  finalRecipientAddress: '0x' + '5'.repeat(64),
  finalRecipientDisplay: '@test',
  isExternalRecipient: false,
};

test('an earlier funded Stellar vault is a recovery hint only, never a funding source', async t => {
  const prevFactory = process.env.STELLAR_VAULT_FACTORY_ID_MAINNET;
  const factory = StrKey.encodeContract(Buffer.alloc(32, 6));
  process.env.STELLAR_VAULT_FACTORY_ID_MAINNET = factory;
  t.after(() => {
    if (prevFactory === undefined) delete process.env.STELLAR_VAULT_FACTORY_ID_MAINNET;
    else process.env.STELLAR_VAULT_FACTORY_ID_MAINNET = prevFactory;
  });
  const oldOwner = Keypair.random().publicKey();
  const oldVault = deriveStellarVaultContractId(
    factory, oldOwner, getStellarEnvironmentConfig('mainnet').networkPassphrase
  );
  const filters: Record<string, string> = {};
  const query = {
    select() { return this; },
    eq(key: string, value: string) { filters[key] = value; return this; },
    order() { return this; },
    limit() { return { data: [{ refund_to: oldOwner }, { refund_to: oldOwner }] }; },
  };
  t.mock.method(sb, 'from', () => query);
  const requests: string[] = [];
  const checked: string[] = [];
  const svc = new NearIntentsService(async url => {
    requests.push(String(url));
    return new Response('{}', { status: 404 });
  }, {
    checkOriginBalanceOnChainFn: async params => {
      const id = params.stellarVaultContractId || '';
      checked.push(id);
      const amount = id === oldVault ? 5 : 0;
      return { available: amount, vaultBalance: amount };
    },
  });
  const plan = await svc.planSuiAutoBridgeFromStellar(input);
  assert.deepEqual(filters, { principal_key: principal, sui_vault_id: sender, origin_chain: 'stellar' });
  assert.equal(checked.filter(id => id === oldVault).length, 1);
  assert.equal(plan.kind, 'unavailable');
  assert.ok(plan.reason.includes(oldVault.slice(-6)));
  assert.ok(plan.reason.includes(oldOwner.slice(-6)));
  assert.ok(plan.reason.includes(input.stellarVaultContractId!.slice(-6)));
  assert.match(plan.reason, /5 XLM/);
  assert.equal(requests.length, 1);
  assert.ok(requests[0]!.endsWith('/accounts/' + input.stellarDeviceG));

  const reply = tryDeterministicToolReply([{
    tool: 'send_asset',
    args: { amount: 0.02, asset: 'SUI', recipientAddress: '@test' },
    result: 'Error sending asset: INSUFFICIENT_IWALLET_BALANCE: ' + plan.reason,
  }], 'send 0.02 sui @test');
  assert.equal(reply, plan.reason);

  const differentPrincipal = await svc.planSuiAutoBridgeFromStellar({ ...input, principalKey: sender });
  assert.equal(differentPrincipal.kind, 'unavailable');
  assert.ok(!differentPrincipal.reason.includes(oldOwner.slice(-6)));
  assert.equal(checked.filter(id => id === oldVault).length, 1);
});

test('a failed Horizon read cannot trigger Stellar activation or an empty balance claim', async () => {
  const svc = new NearIntentsService(async () => new Response('{}', { status: 503 }));
  const plan = await svc.planSuiAutoBridgeFromStellar({
    ...input, stellarVaultExists: true, stellarVaultXlmBalance: 5,
  });
  assert.equal(plan.kind, 'unavailable');
  assert.match(plan.reason, /verify the Stellar account balance/);
});

test('a warm worker follows a vault switch made by the API process', t => {
  const dir = mkdtempSync(join(tmpdir(), 'iwallet-stellar-test-'));
  const file = join(dir, 'bindings.json');
  const previous = process.env.STELLAR_OWNER_BINDINGS_PATH;
  process.env.STELLAR_OWNER_BINDINGS_PATH = file;
  t.after(() => {
    if (previous === undefined) delete process.env.STELLAR_OWNER_BINDINGS_PATH;
    else process.env.STELLAR_OWNER_BINDINGS_PATH = previous;
    unlinkSync(file);
    rmdirSync(dir);
  });
  const key = 'switch@example.com';
  writeFileSync(file, JSON.stringify({
    [key]: input.stellarVaultOwnerAddress, [`device:${key}`]: input.stellarDeviceG,
  }));
  assert.equal(resolveBoundStellarOwnerForUser([key]), input.stellarVaultOwnerAddress);
  assert.equal(resolveBoundStellarDeviceOwnerForUser([key]), input.stellarDeviceG);
  const restored = Keypair.random().publicKey();
  writeFileSync(file, JSON.stringify({ [key]: restored, [`device:${key}`]: restored }));
  assert.equal(resolveBoundStellarOwnerForUser([key]), restored);
  assert.equal(resolveBoundStellarDeviceOwnerForUser([key]), restored);
});

const STELLAR_USDC_ASSET_ID =
  'nep245:v2_1.omni.hot.tg:1100_111bzQBB65GxAPAVoxqmMcgYo5oS3txhqs1Uh1cgahKQUeTUq1TJu';
const STELLAR_XLM_ASSET_ID =
  'nep245:v2_1.omni.hot.tg:1100_111bzQBB5v7AhLyPMDwS8uJgQV24KaAPXtwyVWu2KXbbfQU6NXRCz';
const SUI_USDC_ASSET_ID =
  'nep141:sui-c1b81ecaf27933252d31a963bc5e94efe7f0a79e.omft.near';
const USDC_ISSUER_MAINNET = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const NATIVE_SAC_MAINNET = 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA';
const DEPOSIT_G_HOT = Keypair.random().publicKey();

const MOCK_STELLAR_SUI_TOKENS = [
  {
    assetId: STELLAR_XLM_ASSET_ID,
    decimals: 7,
    blockchain: 'stellar',
    symbol: 'XLM',
    price: 0.10787,
  },
  {
    assetId: STELLAR_USDC_ASSET_ID,
    decimals: 7,
    blockchain: 'stellar',
    symbol: 'USDC',
    price: 1.0,
    contractAddress: USDC_ISSUER_MAINNET,
  },
  {
    assetId: SUI_USDC_ASSET_ID,
    decimals: 6,
    blockchain: 'sui',
    symbol: 'USDC',
    price: 1.0,
    contractAddress:
      '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC',
  },
];

function createStellarAltFundingMockFetch(opts: {
  senderG: string;
  recipientG: string;
  senderNativeXlm: number;
  senderHasUsdcTrustline: boolean;
  senderUsdcBal?: number;
  quoteLog: Array<Record<string, any>>;
}): typeof fetch {
  return (async (urlInput: any, init?: any) => {
    const url = String(urlInput);
    if (url.endsWith('/v0/tokens')) {
      return new Response(JSON.stringify(MOCK_STELLAR_SUI_TOKENS), { status: 200 });
    }
    if (url.includes(`/accounts/${opts.senderG}`)) {
      const balances: any[] = [
        { asset_type: 'native', balance: opts.senderNativeXlm.toFixed(7) },
      ];
      if (opts.senderHasUsdcTrustline) {
        balances.push({
          asset_type: 'credit_alphanum4',
          asset_code: 'USDC',
          asset_issuer: USDC_ISSUER_MAINNET,
          balance: (opts.senderUsdcBal ?? 0).toFixed(7),
        });
      }
      return new Response(
        JSON.stringify({
          account_id: opts.senderG,
          sequence: '100',
          subentry_count: opts.senderHasUsdcTrustline ? 1 : 0,
          balances,
        }),
        { status: 200 }
      );
    }
    if (url.includes(`/accounts/${opts.recipientG}`)) {
      return new Response(
        JSON.stringify({
          account_id: opts.recipientG,
          sequence: '20',
          subentry_count: 0,
          balances: [{ asset_type: 'native', balance: '2.0000000' }],
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/v0/quote')) {
      const body = JSON.parse(String(init?.body || '{}'));
      opts.quoteLog.push(body);
      // Enforce 1Click's real trustline rule: ORIGIN_CHAIN refund to a Stellar G... without a USDC trustline fails HTTP 400!
      if (
        body.originAsset === STELLAR_USDC_ASSET_ID &&
        body.refundType === 'ORIGIN_CHAIN' &&
        body.refundTo === opts.senderG &&
        !opts.senderHasUsdcTrustline
      ) {
        return new Response(
          JSON.stringify({
            message: 'Destination address does not have a trustline for this asset.',
          }),
          { status: 400 }
        );
      }

      const isStellarOrigin = body.originAsset === STELLAR_USDC_ASSET_ID;
      const isExactInput = body.swapType === 'EXACT_INPUT';
      if (isStellarOrigin && isExactInput) {
        // 1.00 USDC -> 9.1369032 XLM
        const inBase = String(body.amount);
        const inUi = Number(inBase) / 1e7;
        const outUi = Number((inUi * 9.1369032).toFixed(7));
        const outBase = String(Math.round(outUi * 1e7));
        return new Response(
          JSON.stringify({
            correlationId: 'corr-stellar-exact-in',
            quote: {
              amountIn: inBase,
              amountInFormatted: String(inUi),
              amountInUsd: inUi.toFixed(2),
              amountOut: outBase,
              amountOutFormatted: String(outUi),
              amountOutUsd: (inUi * 0.985).toFixed(2),
              minAmountOut: outBase,
              timeEstimate: 42,
              ...(body.dry ? {} : { depositAddress: DEPOSIT_G_HOT, depositMemo: '882910334' }),
            },
          }),
          { status: 201 }
        );
      }

      // EXACT_OUTPUT (Stellar USDC or Sui USDC -> Stellar XLM)
      const outBase = String(body.amount);
      const outUi = Number(outBase) / 1e7;
      // Realistic ~1.0247 USDC for 9.27 XLM
      const inUi = Number(((outUi * 0.10787) * 1.0247).toFixed(isStellarOrigin ? 7 : 6));
      const inScale = isStellarOrigin ? 1e7 : 1e6;
      const inBase = String(Math.round(inUi * inScale));
      return new Response(
        JSON.stringify({
          correlationId: isStellarOrigin ? 'corr-stellar-exact-out' : 'corr-sui-exact-out',
          quote: {
            amountIn: inBase,
            amountInFormatted: String(inUi),
            amountInUsd: inUi.toFixed(2),
            amountOut: outBase,
            amountOutFormatted: String(outUi),
            amountOutUsd: (outUi * 0.10787).toFixed(2),
            minAmountOut: outBase,
            timeEstimate: 42,
            ...(body.dry
              ? {}
              : isStellarOrigin
                ? { depositAddress: DEPOSIT_G_HOT, depositMemo: '771234991' }
                : { depositAddress: '0x' + 'a'.repeat(64) }),
          },
        }),
        { status: 201 }
      );
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  }) as typeof fetch;
}

test('Stellar vault holding USDC auto-swaps USDC -> XLM via NEAR Intents directly to recipient without touching Sui', async () => {
  const senderG = Keypair.random().publicKey();
  const recipientG = Keypair.random().publicKey();
  const vaultC = StrKey.encodeContract(Buffer.alloc(32, 9));
  const quoteLog: Array<Record<string, any>> = [];
  const svc = new NearIntentsService(
    createStellarAltFundingMockFetch({
      senderG,
      recipientG,
      senderNativeXlm: 1.5, // 0 spendable XLM after 1.55 reserve (1 base + 0.5 trustline + 0.05)
      senderHasUsdcTrustline: true,
      senderUsdcBal: 0,
      quoteLog,
    })
  );

  const plan = await svc.planStellarAutoBridgeFromSui({
    principalKey: principal,
    suiVaultId: sender,
    suiUsdcBalance: 10, // Sui also has funds, but Stellar vault USDC MUST be preferred!
    suiNativeBalance: 5,
    vaultOwnerAddress: senderG,
    bridgeLandingAddressG: senderG,
    vaultContractId: vaultC,
    vaultExists: true,
    existingVaultBalance: 0, // 0 XLM in Stellar vault
    existingVaultOtherAssetBalance: 5.0, // 5 USDC in Stellar vault
    otherAssetTokenPolicy: { exists: true, paused: false, maxTx: 50, remainingDaily: 100 },
    tokenContractId: NATIVE_SAC_MAINNET,
    symbol: 'XLM',
    decimals: 7,
    tokenPolicyExists: true,
    transferAmountUi: 9.27,
    amountUsd: 1,
    finalRecipientAddress: recipientG,
    finalRecipientClassicG: recipientG,
    finalRecipientDisplay: `${recipientG.slice(0, 6)}…${recipientG.slice(-6)}`,
  });

  assert.equal(plan.kind, 'near_intents_auto_bridge');
  assert.equal(plan.postBridgeStellarSend, null);
  assert.equal(plan.pendingNearIntentsSwap.originChain, 'stellar');
  assert.equal(plan.pendingNearIntentsSwap.originSymbol, 'USDC');
  assert.equal(plan.pendingNearIntentsSwap.destinationChain, 'stellar');
  assert.equal(plan.pendingNearIntentsSwap.destinationSymbol, 'XLM');
  assert.equal(plan.pendingNearIntentsSwap.recipientAddress, recipientG);
  assert.equal(plan.pendingNearIntentsSwap.swapType, 'EXACT_OUTPUT');
  assert.equal(plan.quote.fundingPlan?.rail, 'stellar_memo_payment');
  if (plan.quote.fundingPlan?.rail === 'stellar_memo_payment') {
    assert.equal(plan.quote.fundingPlan.needsVaultWithdrawFirst, true);
    assert.equal(plan.quote.fundingPlan.needsUsdcTrustlineFirst, undefined);
    assert.equal(plan.quote.fundingPlan.ownerAddress, senderG);
    assert.equal(plan.quote.fundingPlan.vaultContractId, vaultC);
  }
  // Never requested any Sui-origin quote
  assert.ok(quoteLog.every((q) => q.originAsset === STELLAR_USDC_ASSET_ID));
});

test('Dollar-denominated send ($1 USDC worth of XLM) falls back to EXACT_INPUT when Stellar vault holds literally 1.00 USDC', async () => {
  const senderG = Keypair.random().publicKey();
  const recipientG = Keypair.random().publicKey();
  const vaultC = StrKey.encodeContract(Buffer.alloc(32, 11));
  const quoteLog: Array<Record<string, any>> = [];
  const svc = new NearIntentsService(
    createStellarAltFundingMockFetch({
      senderG,
      recipientG,
      senderNativeXlm: 1.5,
      senderHasUsdcTrustline: true,
      senderUsdcBal: 0,
      quoteLog,
    })
  );

  const plan = await svc.planStellarAutoBridgeFromSui({
    principalKey: principal,
    suiVaultId: sender,
    suiUsdcBalance: 0,
    suiNativeBalance: 0,
    vaultOwnerAddress: senderG,
    bridgeLandingAddressG: senderG,
    vaultContractId: vaultC,
    vaultExists: true,
    existingVaultBalance: 0,
    existingVaultOtherAssetBalance: 1.0, // Literally $1.00 USDC (just under ~1.0247 EXACT_OUTPUT)
    otherAssetTokenPolicy: { exists: true, paused: false, maxTx: 50, remainingDaily: 100 },
    tokenContractId: NATIVE_SAC_MAINNET,
    symbol: 'XLM',
    decimals: 7,
    tokenPolicyExists: true,
    transferAmountUi: 9.27,
    amountUsd: 1,
    finalRecipientAddress: recipientG,
    finalRecipientClassicG: recipientG,
    finalRecipientDisplay: `${recipientG.slice(0, 6)}…${recipientG.slice(-6)}`,
  });

  assert.equal(plan.kind, 'near_intents_auto_bridge');
  assert.equal(plan.pendingNearIntentsSwap.originChain, 'stellar');
  assert.equal(plan.pendingNearIntentsSwap.originSymbol, 'USDC');
  assert.equal(plan.pendingNearIntentsSwap.swapType, 'EXACT_INPUT');
  assert.equal(plan.pendingNearIntentsSwap.amountInFormatted, '1');
  assert.equal(plan.pendingNearIntentsSwap.recipientAddress, recipientG);
});

test('Missing Classic USDC trustline on G_owner uses INTENTS refund for 1Click quote and sets needsUsdcTrustlineFirst', async () => {
  const senderG = Keypair.random().publicKey();
  const recipientG = Keypair.random().publicKey();
  const vaultC = StrKey.encodeContract(Buffer.alloc(32, 12));
  const quoteLog: Array<Record<string, any>> = [];
  const svc = new NearIntentsService(
    createStellarAltFundingMockFetch({
      senderG,
      recipientG,
      senderNativeXlm: 2.0, // Enough reserve (>= 1.55 XLM) to auto-add USDC trustline, but < 9.27 XLM spendable
      senderHasUsdcTrustline: false,
      quoteLog,
    })
  );

  const plan = await svc.planStellarAutoBridgeFromSui({
    principalKey: principal,
    suiVaultId: sender,
    suiUsdcBalance: 10,
    suiNativeBalance: 0,
    vaultOwnerAddress: senderG,
    bridgeLandingAddressG: senderG,
    vaultContractId: vaultC,
    vaultExists: true,
    existingVaultBalance: 0,
    existingVaultOtherAssetBalance: 5.0,
    otherAssetTokenPolicy: { exists: false, paused: false, maxTx: 0, remainingDaily: 0 },
    tokenContractId: NATIVE_SAC_MAINNET,
    symbol: 'XLM',
    decimals: 7,
    tokenPolicyExists: true,
    transferAmountUi: 9.27,
    amountUsd: 1,
    finalRecipientAddress: recipientG,
    finalRecipientClassicG: recipientG,
    finalRecipientDisplay: `${recipientG.slice(0, 6)}…${recipientG.slice(-6)}`,
  });

  assert.equal(plan.kind, 'near_intents_auto_bridge');
  assert.equal(plan.pendingNearIntentsSwap.originChain, 'stellar');
  assert.equal(plan.pendingNearIntentsSwap.originSymbol, 'USDC');
  assert.equal(plan.quote.fundingPlan?.rail, 'stellar_memo_payment');
  if (plan.quote.fundingPlan?.rail === 'stellar_memo_payment') {
    assert.equal(plan.quote.fundingPlan.ownerAddress, senderG);
    assert.equal(plan.quote.fundingPlan.needsVaultWithdrawFirst, true);
    assert.equal(plan.quote.fundingPlan.needsUsdcTrustlineFirst, true);
    assert.equal(plan.quote.fundingPlan.needsTokenPolicyInit, true);
  }
  // Verify 1Click quote used INTENTS refundType so it didn't fail HTTP 400 on missing trustline
  assert.ok(quoteLog.some((q) => q.refundType === 'INTENTS'));
});

test('Partial Stellar XLM + Stellar USDC complements only the XLM shortfall via NEAR Intents and preserves partial G_owner USDC merge', async () => {
  const senderG = Keypair.random().publicKey();
  const recipientG = Keypair.random().publicKey();
  const vaultC = StrKey.encodeContract(Buffer.alloc(32, 13));
  const quoteLog: Array<Record<string, any>> = [];
  const svc = new NearIntentsService(
    createStellarAltFundingMockFetch({
      senderG,
      recipientG,
      senderNativeXlm: 1.5, // 0 spendable XLM
      senderHasUsdcTrustline: true,
      senderUsdcBal: 0.25, // G_owner already holds 0.25 USDC; C_vault holds 5.0 USDC
      quoteLog,
    })
  );

  const plan = await svc.planStellarAutoBridgeFromSui({
    principalKey: principal,
    suiVaultId: sender,
    suiUsdcBalance: 10,
    suiNativeBalance: 0,
    vaultOwnerAddress: senderG,
    bridgeLandingAddressG: senderG,
    vaultContractId: vaultC,
    vaultExists: true,
    existingVaultBalance: 4.0, // Already holds 4 XLM in Stellar vault -> shortfall is 5.27 XLM!
    existingVaultOtherAssetBalance: 5.0,
    otherAssetTokenPolicy: { exists: true, paused: false, maxTx: 50, remainingDaily: 100 },
    tokenContractId: NATIVE_SAC_MAINNET,
    symbol: 'XLM',
    decimals: 7,
    tokenPolicyExists: true,
    transferAmountUi: 9.27,
    amountUsd: 1,
    finalRecipientAddress: recipientG,
    finalRecipientClassicG: recipientG,
    finalRecipientDisplay: `${recipientG.slice(0, 6)}…${recipientG.slice(-6)}`,
  });

  assert.equal(plan.kind, 'near_intents_auto_bridge');
  assert.ok(plan.postBridgeStellarSend);
  assert.equal(plan.pendingNearIntentsSwap.originChain, 'stellar');
  assert.equal(plan.pendingNearIntentsSwap.originSymbol, 'USDC');
  assert.equal(plan.postBridgeStellarSend.depositToVaultAmountUi, 5.27);
  assert.equal(plan.postBridgeStellarSend.transferAmountUi, 9.27);
  assert.equal(plan.quote.fundingPlan?.rail, 'stellar_memo_payment');
  if (plan.quote.fundingPlan?.rail === 'stellar_memo_payment') {
    assert.equal(plan.quote.fundingPlan.needsVaultWithdrawFirst, true);
    // Exact vault withdrawal subtracts the 0.25 USDC already sitting on G_owner!
    const totalBase = BigInt(plan.quote.fundingPlan.amountBaseUnits);
    const wdBase = BigInt(plan.quote.fundingPlan.vaultWithdrawAmountBaseUnits || '0');
    assert.equal(totalBase - wdBase, 2_500_000n);
  }
});

test('Falls back cleanly to Sui Vault USDC bridge when Stellar holds neither enough XLM nor enough USDC', async () => {
  const senderG = Keypair.random().publicKey();
  const recipientG = Keypair.random().publicKey();
  const vaultC = StrKey.encodeContract(Buffer.alloc(32, 14));
  const quoteLog: Array<Record<string, any>> = [];
  const svc = new NearIntentsService(
    createStellarAltFundingMockFetch({
      senderG,
      recipientG,
      senderNativeXlm: 1.5,
      senderHasUsdcTrustline: true,
      senderUsdcBal: 0,
      quoteLog,
    })
  );

  const plan = await svc.planStellarAutoBridgeFromSui({
    principalKey: principal,
    suiVaultId: sender,
    suiUsdcBalance: 10,
    suiNativeBalance: 0,
    vaultOwnerAddress: senderG,
    bridgeLandingAddressG: senderG,
    vaultContractId: vaultC,
    vaultExists: true,
    existingVaultBalance: 0,
    existingVaultOtherAssetBalance: 0.2, // Too little USDC on Stellar
    otherAssetTokenPolicy: { exists: true, paused: false, maxTx: 50, remainingDaily: 100 },
    tokenContractId: NATIVE_SAC_MAINNET,
    symbol: 'XLM',
    decimals: 7,
    tokenPolicyExists: true,
    transferAmountUi: 9.27,
    amountUsd: 1,
    finalRecipientAddress: recipientG,
    finalRecipientClassicG: recipientG,
    finalRecipientDisplay: `${recipientG.slice(0, 6)}…${recipientG.slice(-6)}`,
  });

  assert.equal(plan.kind, 'near_intents_auto_bridge');
  assert.equal(plan.pendingNearIntentsSwap.originChain, 'sui');
  assert.equal(plan.pendingNearIntentsSwap.originSymbol, 'USDC');
  assert.equal(plan.pendingNearIntentsSwap.destinationChain, 'stellar');
  assert.equal(plan.pendingNearIntentsSwap.destinationSymbol, 'XLM');
  assert.equal(plan.pendingNearIntentsSwap.recipientAddress, recipientG);
});
