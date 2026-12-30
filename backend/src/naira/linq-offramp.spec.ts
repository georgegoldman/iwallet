import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  LinqOfframpService,
  buildStellarOfframpSep7Uri,
  classifyOfframpStatus,
  computeOfframpPlatformFee,
  normalizeOfframpPair,
  resolveOfframpAccountName,
} from './linq-offramp.service.js';
import {
  computeGrossRawForExactNet,
  computePlatformFeeBigInt,
} from '../fees/platform-fee.js';
import { OWNER_BY_TOOL, TOOLS_BY_AGENT } from '../agents/taxonomy.js';
import { classifyTurnDomains } from '../agent/context-engine.js';
import { buildReceiptFromStep } from '../agent/receipts.js';
import { isSkippedActionableLiveVoiceTurn } from '../live-voice/live-voice.service.js';
import {
  resolveOfframpTargetAmountNgn,
  selectSmartOfframpFundingRoute,
} from '../mcp/tools/naira.tool.js';
import {
  detectDirectSingleCommitFastLane,
  detectReadOnlyFastLane,
} from '../orchestrator/scheduler.js';

const MOCK_STELLAR_REFUND = 'GBUO4RL4RTGRFSUDUMRFMC75EWYCRTX5OE3PBIXJVDCZULOXQ2TKDR4Z';
const MOCK_STELLAR_DEPOSIT = 'GBQ7X2RL4RTGRFSUDUMRFMC75EWYCRTX5OE3PBIXJVDCZULOXQ2TKDR4Z';
const MOCK_SUI_REFUND =
  '0x1111111111111111111111111111111111111111111111111111111111111111';
const MOCK_SUI_DEPOSIT =
  '0x2222222222222222222222222222222222222222222222222222222222222222';

function mockJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Linq B2B Offramp Service (Sui USDC, Stellar USDC, Native Stellar XLM)', () => {
  it('creates native Stellar XLM order with empty coinType, SEP-7 omitting asset_code/issuer, and skips trustline check', async () => {
    const calledUrls: string[] = [];
    let postedBody: any = null;

    const svc = new LinqOfframpService({
      disablePersistence: true,
      getBaseUrl: () => 'https://linq.test',
      getApiKey: () => 'biz_live_test_key',
      onrampService: {
        getOnrampRate: async () =>
          ({
            asset: 'xlm',
            assetLabel: 'XLM (Stellar)',
            receiveChain: 'stellar',
            receiveSymbol: 'XLM',
            currency: 'NGN',
            ngnPerUsd: 1525,
            xlmUsdPrice: 0.2185,
            rateNgnPerAsset: 333.33,
            minStableCoin: 1,
            maxStableCoin: 1000,
            maxAssetAmount: 3000,
            fetchedAt: new Date().toISOString(),
          }) as any,
      },
      fetchFn: async (input, init) => {
        const url = String(input);
        calledUrls.push(url);
        if (url.endsWith('/b2b/offramp')) {
          postedBody = JSON.parse(String(init?.body || '{}'));
          return mockJsonResponse({
            id: '7a2f1c9e-xlm-order',
            walletAddress: MOCK_STELLAR_DEPOSIT,
            coinType: '',
            coin: 'xlm',
            chain: 'stellar',
            amountStableCoin: 6.0,
            amountNGN: 2000.0,
            rate: 333.33,
            currency: 'NGN',
            status: 'initiated',
          });
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      },
    });

    const order = await svc.createB2BOfframpOrder({
      customerRef: 'user_789',
      amountNGN: 2000,
      chain: 'stellar',
      coin: 'xlm',
      bankAccount: '1234567890',
      bankCode: '033',
      bankName: 'United Bank for Africa',
      accountName: 'John Doe',
      refundAddress: MOCK_STELLAR_REFUND,
      idempotencyKey: 'order_xlm_20261001',
    });

    // Must NEVER call /b2b/stellar/trustline for native XLM
    assert.equal(
      calledUrls.some((u) => u.includes('/b2b/stellar/trustline')),
      false,
      'Native XLM must skip /b2b/stellar/trustline'
    );
    assert.equal(postedBody?.chain, 'stellar');
    assert.equal(postedBody?.coin, 'xlm');
    assert.equal(postedBody?.amountNGN, 2000);
    assert.equal(postedBody?.bankCode, '033');
    assert.equal(postedBody?.bankAccount, '1234567890');
    assert.equal(postedBody?.idempotencyKey, 'order_xlm_20261001');

    // Empty coinType is expected and preserved for native XLM
    assert.equal(order.coinType, '');
    assert.equal(order.coin, 'xlm');
    assert.equal(order.chain, 'stellar');
    assert.equal(order.amountStableCoin, 6.0);
    assert.equal(order.sep7Uri, `web+stellar:pay?destination=${MOCK_STELLAR_DEPOSIT}&amount=6`);
    assert.equal(order.sep7Uri?.includes('asset_code'), false);
    assert.equal(order.sep7Uri?.includes('asset_issuer'), false);
    assert.ok((order.platformFee?.ratePct ?? 0) > 0);
  });

  it('verifies Stellar USDC trustline and builds SEP-7 URI with asset_code and asset_issuer', async () => {
    const calledUrls: string[] = [];

    const svc = new LinqOfframpService({
      disablePersistence: true,
      getBaseUrl: () => 'https://linq.test',
      getApiKey: () => 'biz_live_test_key',
      fetchFn: async (input) => {
        const url = String(input);
        calledUrls.push(url);
        if (url.includes('/b2b/stellar/trustline')) {
          return mockJsonResponse({ hasTrustline: true });
        }
        if (url.endsWith('/b2b/offramp')) {
          return mockJsonResponse({
            id: 'ord-stellar-usdc-1',
            walletAddress: MOCK_STELLAR_DEPOSIT,
            coinType: 'USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
            coin: 'usdc',
            chain: 'stellar',
            amountStableCoin: 10,
            amountNGN: 15250,
            rate: 1525,
            currency: 'NGN',
            status: 'initiated',
          });
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      },
    });

    const order = await svc.createB2BOfframpOrder({
      customerRef: 'user_usdc',
      amountNGN: 15250,
      chain: 'stellar',
      coin: 'usdc',
      bankAccount: '0123456789',
      bankCode: '058',
      bankName: 'Guaranty Trust Bank',
      accountName: 'Ada Okafor',
      refundAddress: MOCK_STELLAR_REFUND,
    });

    assert.equal(
      calledUrls.some((u) => u.includes('/b2b/stellar/trustline')),
      true,
      'Stellar USDC must verify refundAddress trustline'
    );
    assert.ok(order.sep7Uri?.includes('asset_code=USDC'));
    assert.ok(
      order.sep7Uri?.includes('asset_issuer=GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN')
    );
  });

  it('rejects Stellar USDC when refundAddress lacks a trustline', async () => {
    const svc = new LinqOfframpService({
      disablePersistence: true,
      getBaseUrl: () => 'https://linq.test',
      getApiKey: () => 'biz_live_test_key',
      fetchFn: async (input) => {
        if (String(input).includes('/b2b/stellar/trustline')) {
          return mockJsonResponse({ hasTrustline: false });
        }
        throw new Error('Should not create order without trustline');
      },
    });

    await assert.rejects(
      () =>
        svc.createB2BOfframpOrder({
          customerRef: 'user_no_tl',
          amountNGN: 5000,
          chain: 'stellar',
          coin: 'usdc',
          bankAccount: '0123456789',
          bankCode: '058',
          bankName: 'Guaranty Trust Bank',
          accountName: 'Ada Okafor',
          refundAddress: MOCK_STELLAR_REFUND,
        }),
      /USDC trustline/i
    );
  });

  it('creates Sui USDC offramp, polls GET /b2b/status, and pushes private WS notification on completion', async () => {
    const sentAlerts: Array<{ target: any; alert: any }> = [];
    const mockGateway = {
      sendUserSystemAlert: (target: any, alert: any) => {
        sentAlerts.push({ target, alert });
        return 1;
      },
    } as any;

    const svc = new LinqOfframpService(
      {
        disablePersistence: true,
        getBaseUrl: () => 'https://linq.test',
        getApiKey: () => 'biz_live_test_key',
        fetchFn: async (input) => {
          const url = String(input);
          if (url.endsWith('/b2b/offramp')) {
            return mockJsonResponse({
              id: 'ord-sui-usdc-1',
              walletAddress: MOCK_SUI_DEPOSIT,
              coinType: '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC',
              coin: 'usdc',
              chain: 'sui',
              amountStableCoin: 20,
              amountNGN: 30500,
              rate: 1525,
              currency: 'NGN',
              status: 'initiated',
            });
          }
          if (url.includes('/b2b/status?id=ord-sui-usdc-1')) {
            return mockJsonResponse({
              id: 'ord-sui-usdc-1',
              status: 'completed',
              amountNGN: 30500,
              amountStableCoin: 20,
              txHash: 'SuiDigest123',
            });
          }
          throw new Error(`Unexpected URL: ${url}`);
        },
      },
      mockGateway
    );

    const created = await svc.createB2BOfframpOrder({
      customerRef: 'cust_sui_1',
      amountNGN: 30500,
      chain: 'sui',
      coin: 'usdc',
      bankAccount: '9988776655',
      bankCode: '100004',
      bankName: 'OPay Digital Services',
      accountName: 'Chidi Obi',
      refundAddress: MOCK_SUI_REFUND,
      ownerGmail: 'chidi@gmail.com',
      ownerIdentityId: MOCK_SUI_REFUND,
    });

    assert.equal(created.chain, 'sui');
    assert.equal(created.coin, 'usdc');
    assert.equal(created.sep7Uri, null);

    const status = await svc.getB2BOfframpStatus('ord-sui-usdc-1');
    assert.equal(status.completed, true);
    assert.equal(status.terminal, true);
    assert.equal(sentAlerts.length, 1);
    assert.equal(sentAlerts[0]?.alert?.id, 'naira-offramp-ord-sui-usdc-1');
    assert.equal(sentAlerts[0]?.target?.gmail, 'chidi@gmail.com');

    // Duplicate webhook must NOT emit a second notification
    const handled = await svc.handleOfframpWebhookPayload({
      id: 'ord-sui-usdc-1',
      event: 'order.completed',
      status: 'completed',
    });
    assert.equal(handled, true);
    assert.equal(sentAlerts.length, 1);

    const recentNotifs = await svc.listRecentNotificationsForCustomer('cust_sui_1');
    assert.equal(recentNotifs.length, 1);
    assert.match(recentNotifs[0]!.title, /Delivered to OPay Digital Services/);
  });

  it('validates helper edge cases: pair normalization, SEP-7 formatting, progressive fee tiers', () => {
    assert.deepEqual(normalizeOfframpPair('stellar', 'xlm'), { chain: 'stellar', coin: 'xlm' });
    assert.deepEqual(normalizeOfframpPair('sui', 'usdc'), { chain: 'sui', coin: 'usdc' });
    assert.throws(() => normalizeOfframpPair('sui', 'xlm'), /USDC only/i);

    const xlmUri = buildStellarOfframpSep7Uri({
      walletAddress: MOCK_STELLAR_DEPOSIT,
      amount: 6.5,
      coin: 'xlm',
      coinType: '',
    });
    assert.equal(xlmUri, `web+stellar:pay?destination=${MOCK_STELLAR_DEPOSIT}&amount=6.5`);

    const retailFee = computeOfframpPlatformFee({
      chain: 'sui',
      coin: 'usdc',
      amountStableCoin: 20,
      amountNGN: 30500,
      ngnPerUsd: 1525,
    });
    const highTierFee = computeOfframpPlatformFee({
      chain: 'sui',
      coin: 'usdc',
      amountStableCoin: 600,
      amountNGN: 915000,
      ngnPerUsd: 1525,
    });
    assert.equal(retailFee.tierId, 'retail');
    assert.ok(highTierFee.ratePct <= retailFee.ratePct);
  });

  it('routes AI chat/voice offramp turns to dedicated offramp agent (naira_offramp) and onramp to dedicated onramp agent', () => {
    // Dedicated specialist agents own their respective tools cleanly
    assert.equal(OWNER_BY_TOOL.get('naira_onramp_create'), 'onramp');
    assert.equal(OWNER_BY_TOOL.get('naira_onramp_quote'), 'onramp');
    assert.equal(OWNER_BY_TOOL.get('naira_onramp_status'), 'onramp');
    assert.equal(OWNER_BY_TOOL.get('naira_offramp_create'), 'offramp');
    assert.equal(OWNER_BY_TOOL.get('naira_offramp_quote'), 'offramp');
    assert.equal(OWNER_BY_TOOL.get('naira_offramp_status'), 'offramp');
    assert.deepEqual([...TOOLS_BY_AGENT.onramp].sort(), [
      'naira_onramp_create',
      'naira_onramp_quote',
      'naira_onramp_status',
    ]);
    assert.deepEqual([...TOOLS_BY_AGENT.offramp].sort(), [
      'naira_offramp_create',
      'naira_offramp_quote',
      'naira_offramp_status',
    ]);

    const domains = classifyTurnDomains(
      'Cash out ₦25,000 from my Stellar XLM to UBA 1234567890 John Doe'
    );
    assert.equal(domains.has('naira_offramp'), true);
    assert.equal(domains.size, 1);

    const onrampFastLane = detectReadOnlyFastLane('Deposit ₦10,000 to my Sui vault', []);
    assert.equal(onrampFastLane?.specialist, 'onramp');
    assert.equal(onrampFastLane?.capability, 'naira_onramp_create');
    assert.equal(onrampFastLane?.domain, 'naira_onramp');

    const receipt = buildReceiptFromStep({
      tool: 'naira_offramp_create',
      args: { amountNgn: 2000, chain: 'stellar', coin: 'xlm' },
      result: JSON.stringify({
        ok: true,
        orderId: '7a2f1c9e-xlm',
        chain: 'stellar',
        coin: 'xlm',
        symbol: 'XLM',
        walletAddress: MOCK_STELLAR_DEPOSIT,
        amountStableCoin: 6,
        amountNGN: 2000,
        rate: 333.33,
        bankName: 'United Bank for Africa',
        bankAccount: '1234567890',
        accountName: 'John Doe',
        autoFundingMode: 'sui_zk_proof',
        platformFee: { ratePct: 0.1, tierId: 'retail', feeNgn: 2 },
      }),
    });
    assert.ok(receipt);
    assert.equal(receipt.type, 'TRANSFER');
    assert.match(receipt.title, /Cash Out/i);
    assert.ok(receipt.metrics?.some((m) => m.label === 'Vault Funding' && m.value.includes('6 XLM')));
    assert.ok(receipt.metrics?.some((m) => m.label === 'Linq Deposit Address' && m.value === MOCK_STELLAR_DEPOSIT));
  });

  it('recovers multi-turn voice/chat follow-ups ("name of the bank opay", "opay") directly into commit fast-lane naira_offramp_create', () => {
    const history: Array<{ role: 'user' | 'assistant'; content: string }> = [
      { role: 'user', content: 'I want to cash out 2000 naira to 8012345678' },
      {
        role: 'assistant',
        content: 'Please provide the name of the bank you want to use for the cash-out.',
      },
    ];

    assert.equal(
      isSkippedActionableLiveVoiceTurn(
        'name of the bank opay',
        "Thank you. I'm proceeding with the off-ramp now.",
        null,
        { recentHistory: history }
      ),
      true
    );
    assert.equal(
      isSkippedActionableLiveVoiceTurn('opay', "Thank you. I'm proceeding with the off-ramp now.", null, {
        recentHistory: history,
      }),
      true
    );

    // naira_offramp_create moves funds -> must route to dedicated 'offramp' specialist on commit fast lane!
    assert.equal(detectReadOnlyFastLane('name of the bank opay', history), null);
    const commit1 = detectDirectSingleCommitFastLane('name of the bank opay', history);
    assert.equal(commit1?.specialist, 'offramp');
    assert.equal(commit1?.capability, 'naira_offramp_create');
    assert.equal(commit1?.kind, 'commit');

    const commit2 = detectDirectSingleCommitFastLane('opay', history);
    assert.equal(commit2?.specialist, 'offramp');
    assert.equal(commit2?.capability, 'naira_offramp_create');
    assert.equal(commit2?.kind, 'commit');
  });

  it('auto-resolves account holder name without prompting and aggregates split Sui + Stellar balances smartly', async () => {
    const resolvedName = await resolveOfframpAccountName({
      customerRef: 'cust_auto_1',
      bankCode: '100004',
      bankAccount: '8012345678',
      ownerName: 'Onyedikachi Nwafor',
      ownerGmail: 'test@gmail.com',
    });
    assert.equal(resolvedName, 'Onyedikachi Nwafor');

    // Case 1: Sui USDC alone covers ₦1,525 (~$1.00) -> direct Sui USDC (0 bridge)
    const directSui = selectSmartOfframpFundingRoute({
      balances: {
        hasSuiVault: true,
        suiVaultAddress: MOCK_SUI_REFUND,
        suiUsdc: 5,
        suiNative: 1,
        suiUsdPrice: 0.6,
        hasStellarVault: true,
        stellarRefundAddress: MOCK_STELLAR_REFUND,
        stellarUsdc: 0,
        stellarXlm: 0,
        xlmUsdPrice: 0.2,
      },
      amountNGN: 1525,
      ngnPerUsd: 1525,
      ngnPerXlm: 305,
    });
    assert.equal(directSui.ok, true);
    if (directSui.ok) {
      assert.equal(directSui.mode, 'direct_sui_usdc');
      assert.equal(directSui.chain, 'sui');
      assert.equal(directSui.coin, 'usdc');
    }

    // Case 2: Sui is empty, Stellar XLM covers it -> direct native Stellar XLM (0 bridge)
    const directXlm = selectSmartOfframpFundingRoute({
      balances: {
        hasSuiVault: true,
        suiVaultAddress: MOCK_SUI_REFUND,
        suiUsdc: 0,
        suiNative: 0,
        suiUsdPrice: 0.6,
        hasStellarVault: true,
        stellarRefundAddress: MOCK_STELLAR_REFUND,
        stellarUsdc: 0,
        stellarXlm: 20,
        xlmUsdPrice: 0.2,
      },
      amountNGN: 2000,
      ngnPerUsd: 1525,
      ngnPerXlm: 305,
    });
    assert.equal(directXlm.ok, true);
    if (directXlm.ok) {
      assert.equal(directXlm.mode, 'direct_stellar_xlm');
      assert.equal(directXlm.chain, 'stellar');
      assert.equal(directXlm.coin, 'xlm');
    }

    // Case 3: Split balances — $0.80 USDC on Sui + 5 XLM ($1.00) on Stellar for ₦2,000 (~$1.31) -> aggregate via NEAR Intents!
    const aggregated = selectSmartOfframpFundingRoute({
      balances: {
        hasSuiVault: true,
        suiVaultAddress: MOCK_SUI_REFUND,
        suiUsdc: 0.8,
        suiNative: 0,
        suiUsdPrice: 0.6,
        hasStellarVault: true,
        stellarRefundAddress: MOCK_STELLAR_REFUND,
        stellarUsdc: 0,
        stellarXlm: 5,
        xlmUsdPrice: 0.2,
      },
      amountNGN: 2000,
      ngnPerUsd: 1525,
      ngnPerXlm: 305,
    });
    assert.equal(aggregated.ok, true);
    if (aggregated.ok) {
      assert.equal(aggregated.mode, 'aggregate_stellar_to_sui_usdc');
      assert.equal(aggregated.chain, 'sui');
      assert.equal(aggregated.coin, 'usdc');
    }

    // Case 4: Combined Sui + Stellar insufficient -> fail cleanly BEFORE creating any Linq order
    const insufficient = selectSmartOfframpFundingRoute({
      balances: {
        hasSuiVault: true,
        suiVaultAddress: MOCK_SUI_REFUND,
        suiUsdc: 0.2,
        suiNative: 0,
        suiUsdPrice: 0.6,
        hasStellarVault: true,
        stellarRefundAddress: MOCK_STELLAR_REFUND,
        stellarUsdc: 0,
        stellarXlm: 1,
        xlmUsdPrice: 0.2,
      },
      amountNGN: 5000,
      ngnPerUsd: 1525,
      ngnPerXlm: 305,
    });
    assert.equal(insufficient.ok, false);
    if (!insufficient.ok) {
      assert.equal(insufficient.insufficientBalance, true);
      assert.match(insufficient.message, /Insufficient combined balance/i);
    }

    // Natural USD / Crypto / SUI / "all" cash-out conversion ("I want to cash out $0.5 to OPay 8012345678")
    const fromUsd = resolveOfframpTargetAmountNgn({
      amountUsd: 0.5,
      ngnPerUsd: 1525,
      ngnPerXlm: 305,
      suiUsdPrice: 0.55,
    });
    assert.equal(fromUsd.amountNGN, 762.5);
    assert.ok(fromUsd.amountNGN >= 500);

    const fromSui = resolveOfframpTargetAmountNgn({
      amountCrypto: 2,
      sourceAsset: 'SUI',
      ngnPerUsd: 1525,
      ngnPerXlm: 305,
      suiUsdPrice: 0.55,
    });
    assert.equal(fromSui.amountNGN, 1677.5);

    const fromXlm = resolveOfframpTargetAmountNgn({
      amountCrypto: 10,
      sourceAsset: 'XLM',
      ngnPerUsd: 1525,
      ngnPerXlm: 305,
      suiUsdPrice: 0.55,
    });
    assert.equal(fromXlm.amountNGN, 3050);

    const usdCashOutTurn = detectDirectSingleCommitFastLane(
      'I want to cash out $0.5 to OPay 8012345678',
      []
    );
    assert.equal(usdCashOutTurn?.specialist, 'offramp');
    assert.equal(usdCashOutTurn?.capability, 'naira_offramp_create');
    assert.equal(usdCashOutTurn?.kind, 'commit');
    assert.equal(
      isSkippedActionableLiveVoiceTurn('I want to cash out $0.5 to OPay 8012345678', '', null),
      true
    );

    // Exact BigInt gross-up: Linq receives EXACTLY 0.520000 USDC net after iWallet's 0.10% fee split (never 0.51948!)
    for (const targetUsdc of [0.34, 0.52, 1, 10, 100, 500]) {
      const targetNetRaw = BigInt(Math.round(targetUsdc * 1_000_000));
      const grossCalc = computeGrossRawForExactNet(targetNetRaw, {
        notionalUsd: targetUsdc,
        service: 'transfer',
      });
      const verified = computePlatformFeeBigInt(grossCalc.grossRaw, {
        notionalUsd: targetUsdc,
        service: 'transfer',
      });
      assert.equal(verified.netRaw, targetNetRaw, `Exact net delivery failed for ${targetUsdc} USDC`);
      assert.ok(verified.feeRaw > 0n, `iWallet progressive fee must still be collected for ${targetUsdc} USDC`);
    }

    // Timeout / refunded Linq statuses must classify as terminal + failed
    assert.deepEqual(classifyOfframpStatus('timeout: no deposit received'), {
      status: 'timeout: no deposit received',
      terminal: true,
      completed: false,
      failed: true,
    });

    // Live Voice status follow-up must call naira_offramp_status instead of hallucinating "still in progress"
    const offrampHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [
      { role: 'user', content: 'I want to cash out $0.5 to OPay 9063423921' },
      { role: 'assistant', content: 'I locked your ₦762.45 cash-out to OPay Digital Services (9063423921).' },
    ];
    assert.equal(
      isSkippedActionableLiveVoiceTurn(
        "What's the update in the transaction?",
        'The transaction is still in progress and should be confirmed shortly.',
        null,
        { recentHistory: offrampHistory }
      ),
      true
    );
    const statusFastLane = detectReadOnlyFastLane(
      "What's the update in the transaction?",
      offrampHistory
    );
    assert.equal(statusFastLane?.specialist, 'offramp');
    assert.equal(statusFastLane?.capability, 'naira_offramp_status');
    assert.equal(statusFastLane?.domain, 'naira_offramp');
  });

  it('prevents duplicate offramp orders on rapid retries and classifies Settled in treasury as completed payout', async () => {
    let createCalls = 0;
    let pollStep = 0;
    const pushedAlerts: any[] = [];
    const mockGateway = {
      sendUserSystemAlert: (_target: any, alert: any) => {
        pushedAlerts.push(alert);
        return 1;
      },
    } as any;

    const svc = new LinqOfframpService(
      {
        disablePersistence: true,
        getApiKey: () => 'biz_test_dup',
        getBaseUrl: () => 'https://mock.linq.test',
        onrampService: {
          getOnrampRate: async () => ({ ngnPerUsd: 1500, rateNgnPerAsset: 1500 } as any),
        },
        fetchFn: (async (url: string | URL, init?: RequestInit) => {
          const u = String(url);
          if (u.endsWith('/b2b/offramp') && init?.method === 'POST') {
            createCalls += 1;
            return new Response(
              JSON.stringify({
                id: `off_dup_${createCalls}`,
                walletAddress: MOCK_SUI_DEPOSIT,
                coinType: '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC',
                coin: 'usdc',
                chain: 'sui',
                amountStableCoin: 0.52,
                amountNGN: 762.5,
                rate: 1475.01,
                currency: 'NGN',
                status: 'initiated',
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (u.includes('/b2b/status')) {
            pollStep += 1;
            const statusText = pollStep <= 2 ? 'processing' : 'Settled in treasury';
            return new Response(
              JSON.stringify({
                id: 'off_dup_1',
                status: statusText,
                amountNGN: 762.5,
                amountStableCoin: 0.52,
                depositDigest: 'TxDigestDup001',
                walletAddress: MOCK_SUI_DEPOSIT,
                chain: 'sui',
                coin: 'usdc',
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response('not found', { status: 404 });
        }) as typeof fetch,
      },
      mockGateway
    );

    const baseParams = {
      customerRef: 'cust_dup_guard',
      amountNGN: 762.5,
      chain: 'sui' as const,
      coin: 'usdc' as const,
      bankAccount: '9063423921',
      bankCode: '100004',
      bankName: 'OPay Digital Services',
      accountName: 'GEORGE-GOLDMAN EKPERI',
      refundAddress: MOCK_SUI_REFUND,
      ownerGmail: 'test@example.com',
      ownerIdentityId: MOCK_SUI_REFUND,
    };

    // 1. First create hits Linq once
    const first = await svc.createB2BOfframpOrder(baseParams);
    assert.equal(createCalls, 1);

    // 2. Rapid duplicate retry while still unfunded reuses the exact same order (0 extra POST)
    const reused = await svc.createB2BOfframpOrder(baseParams);
    assert.equal(reused.id, first.id);
    assert.equal(createCalls, 1);

    // 3. Once deposit is linked & processing, status poll sends 1 queued alert and blocks duplicates (409)
    await svc.recordOfframpDepositTx(first.id, 'TxDigestDup001');
    const st1 = await svc.getB2BOfframpStatus(first.id);
    assert.equal(st1.status, 'processing');
    assert.equal(st1.terminal, false);
    assert.equal(pushedAlerts.length, 1);
    assert.ok(String(pushedAlerts[0].title).includes('Cash-Out Queued for Bank Payout'));

    // Second processing poll must NOT double-fire the queued alert
    await svc.getB2BOfframpStatus(first.id);
    assert.equal(pushedAlerts.length, 1);

    // Attempting an identical order while actively processing is blocked with 409 duplicate_offramp_in_progress
    await assert.rejects(
      () => svc.createB2BOfframpOrder(baseParams),
      (err: any) => err?.code === 'duplicate_offramp_in_progress' && err?.statusCode === 409
    );
    assert.equal(createCalls, 1);

    // 4. When Linq reports "Settled in treasury", classify as terminal completed + emit gracious Delivered notice
    const stDone = await svc.getB2BOfframpStatus(first.id);
    assert.equal(stDone.completed, true);
    assert.equal(stDone.terminal, true);
    assert.equal(stDone.failed, false);
    assert.equal(pushedAlerts.length, 2);
    assert.ok(String(pushedAlerts[1].title).includes('Delivered to OPay Digital Services'));
    assert.ok(String(pushedAlerts[1].summary).includes('Thank you for using iWallet'));
  });
});
