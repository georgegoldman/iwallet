import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { bech32Encode } from '../cardano/cardano-primitives.js';
import { LinqOnrampService } from '../naira/linq-onramp.service.js';
import { getSuiUsdcCoinType } from '../utils/constants.js';
import {
  PayInvoiceService,
  PayValidationError,
  normalizePayUsername,
} from './pay-invoice.service.js';

const SUI_ADDR = '0x' + 'ab'.repeat(32);
const STELLAR_ADDR = 'GBUO4RL4RTGRFSUDUMRFMC75EWYCRTX5OE3PBIXJVDCZULOXQ2TKDR4Z';
const EVM_ADDR = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
const CARDANO_ADDR = (() => {
  const b = new Uint8Array(57);
  b[0] = 0x01;
  for (let i = 1; i < 57; i += 1) b[i] = (i * 13) & 0xff;
  return bech32Encode('addr', b);
})();
const ACTIVE_SUI_USDC = getSuiUsdcCoinType();

function makeMockResolver(opts?: { includeSolanaAndEvm?: boolean; includeCardano?: boolean }) {
  return async ({
    rawRecipient,
    chain,
  }: {
    rawRecipient: string;
    chain: 'sui' | 'stellar' | 'polygon' | 'base' | 'bnb' | 'arbitrum' | 'evm' | 'cardano';
  }) => {
    const clean = normalizePayUsername(rawRecipient);
    if (clean !== 'david') {
      return {
        status: 'not_found' as const,
        chain,
        network: 'testnet',
        label: clean,
        candidateDomain: `${clean}.iwallet.sui`,
        message: 'not found',
      };
    }
    if (chain === 'sui') {
      return {
        status: 'resolved' as const,
        chain: 'sui' as const,
        network: 'testnet',
        isPlatformUser: true as const,
        label: 'david',
        handle: '@david',
        domain: 'david.iwallet.sui',
        targetAddress: SUI_ADDR,
        ownerAddress: null,
        shortAddress: '0xabab…abab',
        displayLabel: '@david (david.iwallet.sui)',
      };
    }
    if (chain === 'stellar') {
      return {
        status: 'resolved' as const,
        chain: 'stellar' as const,
        network: 'testnet',
        isPlatformUser: true as const,
        label: 'david',
        handle: '@david',
        domain: 'david.iwallet.sui',
        targetAddress: 'C' + 'A'.repeat(55),
        ownerAddress: STELLAR_ADDR,
        shortAddress: 'GBUO4R…TKDR4Z',
        displayLabel: '@david (david.iwallet.sui)',
      };
    }
    if (
      opts?.includeSolanaAndEvm &&
      (chain === 'evm' || chain === 'polygon' || chain === 'base' || chain === 'bnb' || chain === 'arbitrum')
    ) {
      return {
        status: 'resolved' as const,
        chain,
        network: 'mainnet',
        isPlatformUser: true as const,
        label: 'david',
        handle: '@david',
        domain: 'david.iwallet.sui',
        targetAddress: EVM_ADDR,
        ownerAddress: EVM_ADDR,
        shortAddress: '0xd8dA…6045',
        displayLabel: '@david (david.iwallet.sui)',
      };
    }
    if (opts?.includeCardano && chain === 'cardano') {
      return {
        status: 'resolved' as const,
        chain: 'cardano' as const,
        network: 'mainnet',
        isPlatformUser: true as const,
        label: 'david',
        handle: '@david',
        domain: 'david.iwallet.sui',
        targetAddress: CARDANO_ADDR,
        ownerAddress: CARDANO_ADDR,
        shortAddress: `${CARDANO_ADDR.slice(0, 6)}…${CARDANO_ADDR.slice(-6)}`,
        displayLabel: '@david (david.iwallet.sui)',
      };
    }
    return {
      status: 'chain_vault_not_activated' as const,
      chain: (chain === 'cardano' ? 'cardano' : 'evm') as 'evm' | 'cardano',
      network: 'mainnet',
      label: 'david',
      handle: '@david',
      domain: 'david.iwallet.sui',
      message: 'not activated',
    };
  };
}

describe('Public /pay/@username & Auto-Closing Invoice Engine', () => {
  it('normalizes handles and resolves public multi-rail profile without exposing private data', async () => {
    assert.equal(normalizePayUsername('%40David.iwallet.sui'), 'david');
    assert.equal(normalizePayUsername('@david'), 'david');

    const svc = new PayInvoiceService(undefined, undefined, undefined, undefined, {
      resolveRecipientFn: makeMockResolver(),
      disablePersistence: true,
    });

    const profile = await svc.resolvePublicProfile('%40david');
    assert.ok(profile);
    assert.equal(profile.username, 'david');
    assert.equal(profile.handle, '@david');
    assert.equal(profile.domain, 'david.iwallet.sui');
    assert.equal(profile.payUrlPath, '/pay/@david');
    assert.equal(profile.rails.sui.available, true);
    assert.equal(profile.rails.sui.address, SUI_ADDR);
    assert.equal(profile.rails.stellar.available, true);
    assert.equal(profile.rails.stellar.ownerAddress, STELLAR_ADDR);
    assert.deepEqual(profile.rails.naira.settleOptions, ['sui', 'stellar', 'xlm']);
    assert.equal(profile.rails.crossChain.available, true);
    assert.equal('gmail' in (profile as any), false);

    const missing = await svc.resolvePublicProfile('@nonexistent_person_xyz');
    assert.equal(missing, null);
  });

  it('auto-closes a Sui invoice when an incoming on-chain transaction matches the requested amount', async () => {
    let nowMs = 1_750_000_000_000;
    let txArrived = false;

    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body || '{}'));
      if (body.method === 'suix_getBalance') {
        return new Response(
          JSON.stringify({ result: { totalBalance: txArrived ? '75000000' : '25000000' } }),
          { status: 200 }
        );
      }
      if (body.method === 'suix_queryTransactionBlocks') {
        const data = txArrived
          ? [
              {
                digest: '9xMockSuiTxDigest1234567890abcdef',
                timestampMs: String(nowMs),
                effects: { status: { status: 'success' } },
                balanceChanges: [
                  {
                    owner: { AddressOwner: SUI_ADDR },
                    coinType: ACTIVE_SUI_USDC,
                    amount: '50000000', // 50 USDC (6 decimals)
                  },
                ],
              },
            ]
          : [];
        return new Response(JSON.stringify({ result: { data } }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };

    const svc = new PayInvoiceService(undefined, undefined, undefined, undefined, {
      resolveRecipientFn: makeMockResolver(),
      fetchFn: mockFetch,
      nowFn: () => nowMs,
      disablePersistence: true,
    });

    const inv = await svc.createInvoice({
      recipientUsername: '@david',
      amount: 50,
      asset: 'USDC',
      settlementChain: 'sui',
      title: 'Design Sprint Deposit',
      memo: 'Invoice #104',
    });

    assert.equal(inv.status, 'open');
    assert.equal(inv.baselineBalanceRaw, '25000000');

    // Poll before payment arrives -> stays open
    const before = await svc.checkAndAutoCloseInvoice(inv.id);
    assert.equal(before.justClosed, false);
    assert.equal(before.invoice.status, 'open');

    // Payment arrives on Sui -> auto-closes with exact digest & Suiscan URL
    nowMs += 15_000;
    txArrived = true;
    const after = await svc.checkAndAutoCloseInvoice(inv.id);
    assert.equal(after.justClosed, true);
    assert.equal(after.invoice.status, 'paid');
    assert.equal(after.invoice.paidRail, 'sui');
    assert.equal(after.invoice.paidAmount, 50);
    assert.equal(after.invoice.txHash, '9xMockSuiTxDigest1234567890abcdef');
    assert.ok(after.invoice.explorerUrl?.includes('9xMockSuiTxDigest1234567890abcdef'));

    // Even far past expiry, a paid invoice remains immutable and paid
    nowMs += 365 * 86_400_000;
    const recheck = await svc.checkAndAutoCloseInvoice(inv.id);
    assert.equal(recheck.justClosed, false);
    assert.equal(recheck.invoice.status, 'paid');
  });

  it('auto-closes a Stellar invoice when Horizon shows a matching incoming payment with memo', async () => {
    let nowMs = 1_750_000_000_000;
    let stellarPaid = false;
    let createdInvoiceCode = '';

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/payments')) {
        const records = stellarPaid
          ? [
              {
                type: 'payment',
                to: STELLAR_ADDR,
                amount: '100.0000000',
                asset_type: 'native',
                created_at: new Date(nowMs).toISOString(),
                transaction_hash: 'aa11bb22cc33dd44ee55ff6677889900',
                transaction_successful: true,
                transaction: { memo: createdInvoiceCode },
              },
            ]
          : [];
        return new Response(JSON.stringify({ _embedded: { records } }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ balances: [{ asset_type: 'native', balance: '10.0000000' }] }),
        { status: 200 }
      );
    };

    const svc = new PayInvoiceService(undefined, undefined, undefined, undefined, {
      resolveRecipientFn: makeMockResolver(),
      fetchFn: mockFetch,
      nowFn: () => nowMs,
      disablePersistence: true,
    });

    const inv = await svc.createInvoice({
      recipientUsername: 'david',
      amount: 100,
      asset: 'XLM',
      settlementChain: 'stellar',
    });
    createdInvoiceCode = inv.code;
    assert.equal(inv.settlementChain, 'stellar');
    assert.equal(inv.recipientAddress, STELLAR_ADDR);

    nowMs += 20_000;
    stellarPaid = true;
    const settled = await svc.checkAndAutoCloseInvoice(inv.id);
    assert.equal(settled.justClosed, true);
    assert.equal(settled.invoice.status, 'paid');
    assert.equal(settled.invoice.paidRail, 'stellar');
    assert.equal(settled.invoice.txHash, 'aa11bb22cc33dd44ee55ff6677889900');
    assert.ok(settled.invoice.explorerUrl?.includes('stellar.expert'));
  });

  it('attaches Linq Naira checkout, moves to confirming on fiat received, and auto-closes via webhook on completed', async () => {
    const webhookSecret = 'linq_test_secret_123';
    let linqRemoteStatus = 'fiat received';

    const linqFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/onramprate')) {
        return new Response(JSON.stringify({ rate: 1500 }), { status: 200 });
      }
      if (url.endsWith('/b2b/onramp')) {
        return new Response(
          JSON.stringify({
            orderId: 'linq_ord_999',
            customerRef: 'iw_cust_test',
            accountNumber: '9876543210',
            bankName: 'Wema Bank',
            accountName: 'Linq Onramp Payment',
            amountNgn: 75050,
            amountStableCoin: 50,
            fee: 50,
            expiresAt: new Date(Date.now() + 1_800_000).toISOString(),
            status: 'awaiting payment',
          }),
          { status: 200 }
        );
      }
      if (url.includes('/b2b/onramp/status')) {
        return new Response(
          JSON.stringify({
            orderId: 'linq_ord_999',
            customerRef: 'iw_cust_test',
            status: linqRemoteStatus,
            amount: 50,
            amountNgn: 75050,
            bankName: 'Wema Bank',
            accountNumber: '9876543210',
            accountName: 'Linq Onramp Payment',
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    };

    const linq = new LinqOnrampService({
      fetchFn: linqFetch,
      getBaseUrl: () => 'https://linq.test',
      getApiKey: () => 'test_linq_key',
      getWebhookSecret: () => webhookSecret,
      disablePersistence: true,
    });

    const svc = new PayInvoiceService(linq, undefined, undefined, undefined, {
      resolveRecipientFn: makeMockResolver(),
      fetchFn: async () => new Response(JSON.stringify({ result: { data: [] } }), { status: 200 }),
      disablePersistence: true,
    });

    const inv = await svc.createInvoice({
      recipientUsername: '@david',
      amount: 50,
      asset: 'USDC',
      settlementChain: 'sui',
    });

    const withNaira = await svc.attachNairaCheckout(inv.id, { asset: 'sui' });
    assert.equal(withNaira.selectedRail, 'naira');
    assert.equal(withNaira.status, 'awaiting_payment');
    assert.equal(withNaira.nairaOrder?.bankName, 'Wema Bank');
    assert.equal(withNaira.nairaOrder?.accountNumber, '9876543210');
    assert.equal(withNaira.nairaOrder?.platformFee?.tierId, 'retail');
    assert.equal(withNaira.nairaOrder?.platformFee?.ratePct, 0.1);
    assert.equal(withNaira.nairaOrder?.platformFee?.feeNgn, 75);

    // Intermediate Linq status ('fiat received') -> confirming, NOT prematurely paid
    const mid = await svc.checkAndAutoCloseInvoice(inv.id);
    assert.equal(mid.justClosed, false);
    assert.equal(mid.invoice.status, 'confirming');

    // Signed Linq webhook `order.completed` auto-closes the invoice instantaneously
    const webhookPayload = {
      event: 'order.completed',
      orderId: 'linq_ord_999',
      customerRef: 'iw_cust_test',
      amountStableCoin: 50,
      amountNGN: 75050,
      chain: 'sui',
      txHash: 'SuiLinqSettledDigest777',
      status: 'completed',
    };
    const rawBody = JSON.stringify(webhookPayload);
    const sig = crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');

    await linq.handleWebhook({
      rawBody,
      signatureHeader: sig,
      payload: webhookPayload,
    });

    const closed = await svc.getInvoice(inv.id);
    assert.equal(closed?.status, 'paid');
    assert.equal(closed?.paidRail, 'naira');
    assert.equal(closed?.txHash, 'SuiLinqSettledDigest777');
  });

  it('auto-closes NEAR Intents cross-chain checkout on SUCCESS and auto-expires overdue invoices', async () => {
    let nowMs = 1_750_000_000_000;
    let niStatus = 'PROCESSING';
    const capturedQuoteCalls: Array<{ dry?: boolean; swapType?: string; amount: string | number }> = [];

    const mockNearIntents: any = {
      requestQuote: async (req: { dry?: boolean; swapType?: string; amount: string | number }) => {
        capturedQuoteCalls.push({ dry: req.dry, swapType: req.swapType, amount: req.amount });
        if (req.dry) {
          return {
            depositAddress: null,
            depositMemo: null,
            originToken: { symbol: 'USDC', blockchain: 'base', decimals: 6 },
            destinationToken: { symbol: 'USDC', blockchain: 'sui', decimals: 6 },
            amountInFormatted: '50.154321',
            amountOutFormatted: '50',
            deadline: new Date(nowMs + 1_800_000).toISOString(),
          };
        }
        return {
          depositAddress: '0xNearIntentsDeposit1111',
          depositMemo: null,
          originToken: { symbol: 'USDC', blockchain: 'base', decimals: 6 },
          destinationToken: { symbol: 'USDC', blockchain: 'sui', decimals: 6 },
          amountInFormatted: String(req.amount),
          amountOutFormatted: '50.0005',
          deadline: new Date(nowMs + 1_800_000).toISOString(),
        };
      },
      getSwapStatus: async () => ({
        status: niStatus,
        originTxHashes: ['0xBaseTx1'],
        destinationTxHashes: niStatus === 'SUCCESS' ? ['SuiNearDestDigest888'] : [],
      }),
    };

    const svc = new PayInvoiceService(undefined, undefined, undefined, undefined, {
      nearIntents: mockNearIntents,
      resolveRecipientFn: makeMockResolver(),
      fetchFn: async () => new Response(JSON.stringify({ result: { data: [] } }), { status: 200 }),
      nowFn: () => nowMs,
      disablePersistence: true,
    });

    const inv1 = await svc.createInvoice({
      recipientUsername: '@david',
      amount: 50,
      asset: 'USDC',
      settlementChain: 'sui',
      expiresInMinutes: 30,
    });

    // Rejects a malformed explicit refundAddress cleanly with HTTP 400
    await assert.rejects(
      () =>
        svc.attachCrossChainCheckout(inv1.id, {
          originAsset: 'USDC',
          originChain: 'base',
          refundAddress: 'not-an-evm-address',
        }),
      (err: unknown) =>
        err instanceof PayValidationError &&
        err.code === 'refund_address_required' &&
        err.statusCode === 400
    );

    // Omitting refundAddress succeeds seamlessly (passes refundTo: undefined so NEAR Intents
    // handles refunds via refundType: 'INTENTS' instead of leaking a Sui address as a Base refundTo)
    const attached = await svc.attachCrossChainCheckout(inv1.id, {
      originAsset: 'USDC',
      originChain: 'base',
    });
    // Dry probe returned 50.154321 -> rounded UP to 3 decimals (50.155) and locked via FLEX_INPUT
    assert.equal(capturedQuoteCalls[0]?.dry, true);
    assert.equal(capturedQuoteCalls[0]?.swapType, 'EXACT_OUTPUT');
    assert.equal(capturedQuoteCalls[1]?.dry, false);
    assert.equal(capturedQuoteCalls[1]?.swapType, 'FLEX_INPUT');
    assert.equal(capturedQuoteCalls[1]?.amount, '50.155');
    assert.equal(attached.crossChainOrder?.originAmountFormatted, '50.155');
    const mid = await svc.checkAndAutoCloseInvoice(inv1.id);
    assert.equal(mid.invoice.status, 'confirming');
    assert.equal(mid.justClosed, false);

    niStatus = 'SUCCESS';
    const done = await svc.checkAndAutoCloseInvoice(inv1.id);
    assert.equal(done.justClosed, true);
    assert.equal(done.invoice.status, 'paid');
    assert.equal(done.invoice.paidRail, 'cross_chain');
    assert.equal(done.invoice.txHash, 'SuiNearDestDigest888');

    // Separate unpaid invoice auto-expires after deadline and enforces owner-only cancel
    const inv2 = await svc.createInvoice({
      recipientUsername: '@david',
      amount: 20,
      asset: 'USDC',
      settlementChain: 'sui',
      expiresInMinutes: 10,
    });

    await assert.rejects(
      () => svc.cancelInvoice(inv2.id, { username: 'mallory' }),
      (err: unknown) => err instanceof PayValidationError && err.code === 'unauthorized'
    );

    nowMs += 15 * 60_000;
    const expiredRes = await svc.checkAndAutoCloseInvoice(inv2.id);
    assert.equal(expiredRes.invoice.status, 'expired');
  });

  it('resolves multi-chain profiles (incl. $0-deploy Polygon, Base, BNB, Arbitrum) and auto-closes Base invoices', async () => {
    let basePaid = false;

    const svc = new PayInvoiceService(undefined, undefined, undefined, undefined, {
      resolveRecipientFn: makeMockResolver({ includeSolanaAndEvm: true }),
      evmRail: {
        fetchTokenBalanceRaw: async () => 0n,
        detectIncomingTransfer: async ({ chain }) =>
          basePaid && chain === 'base'
            ? { txHash: '0x' + 'bc'.repeat(32), paidAmount: 42 }
            : null,
      },
      disablePersistence: true,
    });

    const profile = await svc.resolvePublicProfile('@david');
    assert.ok(profile);
    assert.equal(profile.rails.polygon.available, true);
    assert.equal(profile.rails.base.available, true);
    assert.equal(profile.rails.bnb.available, true);
    assert.equal(profile.rails.arbitrum.available, true);
    assert.equal(profile.rails.base.address, EVM_ADDR);
    assert.equal(profile.rails.polygon.address, EVM_ADDR);
    assert.equal(profile.rails.bnb.address, EVM_ADDR);
    assert.equal(profile.rails.arbitrum.address, EVM_ADDR);

    // Base Mainnet USDC auto-closing invoice
    const baseInv = await svc.createInvoice({
      recipientUsername: '@david',
      amount: 42,
      asset: 'USDC',
      settlementChain: 'base',
    });
    assert.equal(baseInv.settlementChain, 'base');
    assert.equal(baseInv.recipientAddress, EVM_ADDR);
    basePaid = true;
    const baseClosed = await svc.checkAndAutoCloseInvoice(baseInv.id);
    assert.equal(baseClosed.justClosed, true);
    assert.equal(baseClosed.invoice.status, 'paid');
    assert.equal(baseClosed.invoice.paidRail, 'base');
    assert.ok(baseClosed.invoice.explorerUrl?.startsWith('https://basescan.org/tx/0x'));
  });

  it('creates invoices denominated directly in ₦ Naira or any crypto (e.g. BNB) and converts to recipient settlement asset', async () => {
    const svc = new PayInvoiceService(undefined, undefined, undefined, undefined, {
      resolveRecipientFn: makeMockResolver({ includeSolanaAndEvm: true }),
      fetchFn: async () => new Response(JSON.stringify({ result: { totalBalance: '0' } }), { status: 200 }),
      getRatesFn: async () => ({
        ngnPerUsd: 1600,
        ngnSource: 'linq',
        usdPrices: { USDC: 1, USDT: 1, SUI: 2, XLM: 0.2, BNB: 600, SOL: 150 },
        updatedAt: new Date().toISOString(),
      }),
      disablePersistence: true,
    });

    // Sender pays ₦80,000 NGN -> settles as 50 USDC on Sui
    const ngnInv = await svc.createInvoice({
      recipientUsername: '@david',
      amount: 80000,
      inputCurrency: 'NGN',
      asset: 'USDC',
      settlementChain: 'sui',
      selectedRail: 'naira',
    });
    assert.equal(ngnInv.payerCurrency, 'NGN');
    assert.equal(ngnInv.payerAmount, 80000);
    assert.equal(ngnInv.amount, 50);
    assert.equal(ngnInv.asset, 'USDC');
    assert.equal(ngnInv.settlementChain, 'sui');

    // Sender pays 0.25 BNB ($150) -> settles as 75 SUI ($2/SUI)
    const bnbInv = await svc.createInvoice({
      recipientUsername: '@david',
      amount: 0.25,
      inputCurrency: 'BNB',
      asset: 'SUI',
      settlementChain: 'sui',
      selectedRail: 'cross_chain',
    });
    assert.equal(bnbInv.payerCurrency, 'BNB');
    assert.equal(bnbInv.payerAmount, 0.25);
    assert.equal(bnbInv.amount, 75);
    assert.equal(bnbInv.asset, 'SUI');
  });

  it('resolves $0-deploy Cardano Mainnet rail, converts ₦ Naira into ADA, and auto-closes Cardano ADA invoices', async () => {
    let adaPaid = false;
    const adaTxHash = 'c'.repeat(64);
    const svc = new PayInvoiceService(undefined, undefined, undefined, undefined, {
      resolveRecipientFn: makeMockResolver({ includeSolanaAndEvm: true, includeCardano: true }),
      cardanoRail: {
        fetchAdaBalanceLovelace: async () => 5_000_000n,
        detectIncomingAdaTransfer: async () =>
          adaPaid ? { txHash: adaTxHash, paidAmount: 50 } : null,
      },
      getRatesFn: async () => ({
        ngnPerUsd: 1600,
        ngnSource: 'linq',
        usdPrices: { USDC: 1, USDT: 1, SUI: 2, XLM: 0.2, BNB: 600, SOL: 150, ADA: 0.4 },
        updatedAt: new Date().toISOString(),
      }),
      disablePersistence: true,
    });

    const profile = await svc.resolvePublicProfile('@david');
    assert.ok(profile);
    assert.equal(profile.rails.cardano.available, true);
    assert.equal(profile.rails.cardano.address, CARDANO_ADDR);
    assert.deepEqual(profile.rails.cardano.supportedAssets, ['ADA']);

    // Create Cardano ADA invoice denominated in ₦32,000 NGN ($20 -> 50 ADA @ $0.40/ADA)
    const adaInv = await svc.createInvoice({
      recipientUsername: '@david',
      amount: 32000,
      inputCurrency: 'NGN',
      asset: 'ADA',
      settlementChain: 'cardano',
    });
    assert.equal(adaInv.settlementChain, 'cardano');
    assert.equal(adaInv.asset, 'ADA');
    assert.equal(adaInv.amount, 50);
    assert.equal(adaInv.recipientAddress, CARDANO_ADDR);
    assert.equal(adaInv.baselineBalanceRaw, '5000000');

    adaPaid = true;
    const closed = await svc.checkAndAutoCloseInvoice(adaInv.id);
    assert.equal(closed.justClosed, true);
    assert.equal(closed.invoice.status, 'paid');
    assert.equal(closed.invoice.paidRail, 'cardano');
    assert.equal(closed.invoice.txHash, adaTxHash);
    assert.equal(closed.invoice.explorerUrl, `https://cardanoscan.io/transaction/${adaTxHash}`);
  });

  it('switches an open invoice cleanly between Sui and Stellar rails and keeps Naira checkout synced with phone KYC', async () => {
    const capturedLinqBodies: Array<{ url: string; body: any }> = [];
    const linqFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      capturedLinqBodies.push({ url, body });
      if (url.endsWith('/b2b/customers')) {
        return new Response(
          JSON.stringify({ customerRef: body.customerRef, verified: false, created: true }),
          { status: 201 }
        );
      }
      if (url.endsWith('/b2b/customers/kyc')) {
        return new Response(
          JSON.stringify({ customerRef: body.customerRef, verified: true, status: 'verified' }),
          { status: 200 }
        );
      }
      if (url.endsWith('/onramprate')) {
        return new Response(JSON.stringify({ rate: 1550 }), { status: 200 });
      }
      if (url.endsWith('/b2b/onramp')) {
        return new Response(
          JSON.stringify({
            orderId: 'linq_stellar_1',
            customerRef: body.customerRef,
            accountNumber: '0123456789',
            bankName: 'Wema Bank',
            accountName: 'Linq Stellar Payment',
            amountNgn: 25000,
            amountStableCoin: body.amountStableCoin,
            fee: 50,
            expiresAt: new Date(Date.now() + 1_800_000).toISOString(),
            status: 'awaiting payment',
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    };

    const linq = new LinqOnrampService({
      fetchFn: linqFetch,
      getBaseUrl: () => 'https://linq.test',
      getApiKey: () => 'test_linq_key',
      getWebhookSecret: () => 'whsec',
      getXlmUsdPrice: async () => 0.2,
      disablePersistence: true,
    });

    const svc = new PayInvoiceService(linq, undefined, undefined, undefined, {
      resolveRecipientFn: makeMockResolver(),
      fetchFn: async () => new Response(JSON.stringify({ result: { totalBalance: '0' }, balances: [] }), { status: 200 }),
      getRatesFn: async () => ({
        ngnPerUsd: 1600,
        ngnSource: 'linq',
        usdPrices: { USDC: 1, USDT: 1, SUI: 2, XLM: 0.2 },
        updatedAt: new Date().toISOString(),
      }),
      disablePersistence: true,
    });

    const inv = await svc.createInvoice({
      recipientUsername: '@david',
      amount: 16000,
      inputCurrency: 'NGN',
      asset: 'USDC',
      settlementChain: 'sui',
      selectedRail: 'naira',
    });
    assert.equal(inv.settlementChain, 'sui');
    assert.equal(inv.amount, 10);
    assert.equal(inv.recipientAddress, SUI_ADDR);

    // Switch Direct rail from Sui USDC -> Stellar USDC (preserves exact 10 USDC amount)
    const onStellar = await svc.switchInvoiceRail(inv.id, { settlementChain: 'stellar' });
    assert.equal(onStellar.settlementChain, 'stellar');
    assert.equal(onStellar.asset, 'USDC');
    assert.equal(onStellar.amount, 10);
    assert.equal(onStellar.recipientAddress, STELLAR_ADDR);

    // Switch to Stellar XLM -> converts ₦16,000 ($10 @ $0.20/XLM = 50 XLM)
    const onXlm = await svc.switchInvoiceRail(inv.id, { settlementChain: 'stellar', asset: 'XLM' });
    assert.equal(onXlm.settlementChain, 'stellar');
    assert.equal(onXlm.asset, 'XLM');
    assert.equal(onXlm.amount, 50);

    // Attach Naira checkout choosing Stellar USDC + phone + NIN KYC
    const withNaira = await svc.attachNairaCheckout(inv.id, {
      asset: 'stellar',
      firstName: 'Ada',
      lastName: 'Obi',
      email: 'ada@yourapp.com',
      phone: '08012345678',
      nin: '12345678901',
    });
    assert.equal(withNaira.settlementChain, 'stellar');
    assert.equal(withNaira.asset, 'USDC');
    assert.equal(withNaira.nairaOrder?.asset, 'stellar');
    const custCall = capturedLinqBodies.find((c) => c.url.endsWith('/b2b/customers'));
    assert.equal(custCall?.body?.phone, '08012345678');
    const onrampCall = capturedLinqBodies.find((c) => c.url.endsWith('/b2b/onramp'));
    assert.equal(onrampCall?.body?.walletAddress, STELLAR_ADDR);
    assert.deepEqual(onrampCall?.body?.coin, { stellar: true });
  });

  it('pushes a private real-time WebSocket payment notification and exposes recent paid notifications when an invoice settles', async () => {
    const delivered: Array<{ target: any; alert: any }> = [];
    const fakeGateway = {
      sendUserSystemAlert(target: any, alert: any) {
        delivered.push({ target, alert });
        return 1;
      },
    } as any;

    const linq = new LinqOnrampService({
      fetchFn: async (input) => {
        const url = String(input);
        if (url.endsWith('/onramprate')) {
          return new Response(JSON.stringify({ rate: 1500 }), { status: 200 });
        }
        if (url.endsWith('/b2b/onramp')) {
          return new Response(
            JSON.stringify({
              orderId: 'ord_notify_77',
              customerRef: 'iw_notify',
              accountNumber: '8889990001',
              bankName: 'Flutterwave MFB',
              accountName: 'Linq Onramp Payment',
              amountNgn: 15107,
              amountStableCoin: 10,
              fee: 0.06,
              expiresAt: new Date(Date.now() + 1_800_000).toISOString(),
              status: 'awaiting payment',
            }),
            { status: 200 }
          );
        }
        return new Response('{}', { status: 404 });
      },
      getBaseUrl: () => 'https://linq.test',
      getApiKey: () => 'test-key',
      getWebhookSecret: () => 'whsec_notify',
      disablePersistence: true,
    });

    const svc = new PayInvoiceService(
      linq,
      undefined,
      undefined,
      undefined,
      {
        resolveRecipientFn: makeMockResolver(),
        fetchFn: async () => new Response(JSON.stringify({ result: { data: [] } }), { status: 200 }),
        disablePersistence: true,
      },
      fakeGateway
    );

    const inv = await svc.createInvoice({
      recipientUsername: '@david',
      amount: 10,
      asset: 'USDC',
      settlementChain: 'sui',
    });
    await svc.attachNairaCheckout(inv.id, { asset: 'sui', customerRef: 'iw_notify' });

    await svc.handleLinqWebhookSettlement({
      orderId: 'ord_notify_77',
      status: 'completed',
      txHash: '0xpaidtx999',
      amountStableCoin: 10,
    });

    // Wait 1 microtask for fire-and-forget notification dispatch
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0]?.alert?.kind, 'system_notice');
    assert.ok(String(delivered[0]?.alert?.title).includes('Payment Received: 10 USDC'));
    assert.equal(delivered[0]?.alert?.primaryUrl, `/pay/@david/${inv.id}`);

    const feed = await svc.listRecentPaymentNotifications('david');
    assert.equal(feed.length, 1);
    assert.equal(feed[0]?.id, `pay-received-${inv.id}`);
  });

  it('supports sender amounts in any of the 39 NEAR Intents chains (e.g. TON, NEAR) via live token catalog pricing', async () => {
    const svc = new PayInvoiceService(undefined, undefined, undefined, undefined, {
      resolveRecipientFn: makeMockResolver(),
      fetchFn: async () => new Response(JSON.stringify({ result: { data: [] } }), { status: 200 }),
      getRatesFn: async () => ({
        ngnPerUsd: 1550,
        ngnSource: 'fallback',
        usdPrices: { USDC: 1, USDT: 1, SUI: 2 },
        updatedAt: new Date().toISOString(),
      }),
      nearIntents: {
        async getTokens() {
          return [
            {
              assetId: 'nep141:ton.omft.near',
              decimals: 9,
              blockchain: 'ton',
              symbol: 'TON',
              price: 3.5,
            },
          ];
        },
        async requestQuote() {
          throw new Error('not called in createInvoice');
        },
        async getSwapStatus() {
          throw new Error('not called in createInvoice');
        },
      },
      disablePersistence: true,
    });

    const inv = await svc.createInvoice({
      recipientUsername: '@david',
      amount: 10,
      inputCurrency: 'TON',
      inputChain: 'ton',
      inputAssetId: 'nep141:ton.omft.near',
      asset: 'USDC',
      settlementChain: 'sui',
      selectedRail: 'cross_chain',
    });

    assert.equal(inv.amount, 35);
    assert.equal(inv.payerCurrency, 'TON');
    assert.equal(inv.payerAmount, 10);
    assert.equal(inv.settlementChain, 'sui');
    assert.equal(inv.selectedRail, 'cross_chain');
  });
});
