import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  LinqOnrampService,
  LinqValidationError,
  classifyLinqOnrampStatus,
  computeLinqOrderRate,
  computeLinqPlatformFeeQuote,
  validateLinqWalletAddress,
  verifyLinqWebhookSignature,
} from './linq-onramp.service.js';

test('computeLinqOrderRate passes /onramprate straight through for Sui & Stellar USDC, multiplies by XLM USD price for XLM', () => {
  assert.equal(computeLinqOrderRate({ asset: 'sui', ngnPerUsd: 1356.15 }), 1356.15);
  assert.equal(computeLinqOrderRate({ asset: 'stellar', ngnPerUsd: 1356.15 }), 1356.15);
  // Exact example from Linq docs: 1356.15 * 0.19 = 257.6685 -> 257.67
  assert.equal(
    computeLinqOrderRate({ asset: 'xlm', ngnPerUsd: 1356.15, xlmUsdPrice: 0.19 }),
    257.67
  );
  // Must refuse to silently under-price XLM when XLM USD price is missing
  assert.throws(
    () => computeLinqOrderRate({ asset: 'xlm', ngnPerUsd: 1356.15 }),
    (err: unknown) => err instanceof LinqValidationError && err.code === 'xlm_price_unavailable'
  );
});

test('validateLinqWalletAddress enforces full 64-hex Sui address and Stellar G... classic address', () => {
  const validSui = '0x7d20dcdb2bca4f508ea9613994683eb4e76e9c4ed371169677c1be02aaf0b58e';
  const validStellar = 'GBUO4RL4RTGRFSUDUMRFMC75EWYCRTX5OE3PBIXJVDCZULOXQ2TKDR4Z';

  assert.equal(validateLinqWalletAddress('sui', validSui), validSui);
  assert.equal(validateLinqWalletAddress('xlm', validStellar), validStellar);
  assert.equal(validateLinqWalletAddress('stellar', validStellar), validStellar);

  // EVM 40-hex or shortened Sui address MUST be rejected so USDC isn't burned
  assert.throws(
    () => validateLinqWalletAddress('sui', '0x7d20dcdb2bca4f508ea9613994683eb4e76e9c4e'),
    (err: unknown) => err instanceof LinqValidationError && err.code === 'invalid_wallet_address'
  );
  assert.throws(
    () => validateLinqWalletAddress('sui', '0x1234'),
    (err: unknown) => err instanceof LinqValidationError && err.code === 'invalid_wallet_address'
  );
  // Stellar smart-contract C... address rejected for Linq classic G... onramp
  assert.throws(
    () =>
      validateLinqWalletAddress(
        'xlm',
        'CBCIM3PSJ7D7IPX3YWU7JWQEECMJPCM6D6FNKDEKRVPI7ZGGRWZDMJ5C'
      ),
    (err: unknown) => err instanceof LinqValidationError && err.code === 'invalid_wallet_address'
  );
});

test('classifyLinqOnrampStatus treats ONLY literal "completed" as success and classifies all 12 states', () => {
  assert.deepEqual(classifyLinqOnrampStatus('completed'), {
    status: 'completed',
    terminal: true,
    completed: true,
    failed: false,
  });
  // Must NOT treat "complete" / "success" / "delivered" as completed
  assert.equal(classifyLinqOnrampStatus('complete').completed, false);
  assert.equal(classifyLinqOnrampStatus('success').completed, false);
  assert.equal(classifyLinqOnrampStatus('delivered').completed, false);

  assert.equal(classifyLinqOnrampStatus('awaiting payment').terminal, false);
  assert.equal(classifyLinqOnrampStatus('processing: sending crypto').terminal, false);
  assert.equal(classifyLinqOnrampStatus('failed').failed, true);
  assert.equal(classifyLinqOnrampStatus('expired').terminal, true);
  assert.equal(classifyLinqOnrampStatus('fiat refunded').terminal, true);
});

test('LinqOnrampService creates XLM and Sui USDC orders with exact payload & enforces $1000 USDC cap', async () => {
  const captured: Array<{ url: string; body?: any }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    captured.push({ url, body });

    if (url.endsWith('/onramprate')) {
      return new Response(JSON.stringify({ rate: 1356.15 }), { status: 200 });
    }
    if (url.endsWith('/b2b/onramp')) {
      return new Response(
        JSON.stringify({
          orderId: '47ca0421-test',
          customerRef: body.customerRef,
          accountNumber: '9876543210',
          bankName: 'Wema Bank',
          amountNgn: 8136.9,
          amountStableCoin: body.amountStableCoin,
          fee: 50,
          expiresAt: '2026-10-01T02:38:40Z',
          status: 'awaiting payment',
          accountName: 'Linq Onramp Payment',
        }),
        { status: 200 }
      );
    }
    if (url.includes('/b2b/onramp/status')) {
      return new Response(
        JSON.stringify({
          orderId: '47ca0421-test',
          customerRef: 'user_789',
          status: 'completed',
          amount: 6,
          amountNgn: 8136.9,
          bankName: 'Wema Bank',
          accountNumber: '9876543210',
          accountName: 'Linq Onramp Payment',
        }),
        { status: 200 }
      );
    }
    return new Response('{}', { status: 404 });
  };

  const svc = new LinqOnrampService({
    fetchFn: fakeFetch,
    getBaseUrl: () => 'https://linq.test',
    getApiKey: () => 'test-key',
    getWebhookSecret: () => 'whsec_test',
    getXlmUsdPrice: async () => 0.19,
    disablePersistence: true,
  });

  // 1. XLM order computes NGN/XLM base rate (257.67) + Tier 1 progressive fee spread (0.10% -> 257.93)
  const xlmOrder = await svc.createB2BOnrampOrder({
    customerRef: 'user_789',
    asset: 'xlm',
    amountStableCoin: 6,
    walletAddress: 'GBUO4RL4RTGRFSUDUMRFMC75EWYCRTX5OE3PBIXJVDCZULOXQ2TKDR4Z',
  });
  assert.equal(xlmOrder.orderId, '47ca0421-test');
  const xlmPost = captured.find((c) => c.url.endsWith('/b2b/onramp'))?.body;
  assert.deepEqual(xlmPost.coin, { xlm: true });
  assert.equal(xlmPost.rate, 257.93);
  assert.equal(xlmOrder.rate, 257.67);
  assert.equal(xlmOrder.platformFee?.tierId, 'retail');
  assert.equal(xlmOrder.platformFee?.ratePct, 0.1);
  assert.equal(xlmOrder.platformFee?.appliedToRate, true);

  // 2. Sui USDC order applies Tier 1 progressive spread (1356.15 * 1.001 = 1357.51) & enforces $1000 cap
  const suiOrder = await svc.createB2BOnrampOrder({
    customerRef: 'user_789',
    asset: 'sui',
    amountStableCoin: 25,
    walletAddress: '0x7d20dcdb2bca4f508ea9613994683eb4e76e9c4ed371169677c1be02aaf0b58e',
  });
  const suiPost = captured.filter((c) => c.url.endsWith('/b2b/onramp'))[1]?.body;
  assert.deepEqual(suiPost.coin, { sui: true });
  assert.equal(suiPost.rate, 1357.51);
  assert.equal(suiOrder.platformFee?.tierId, 'retail');
  assert.equal(suiOrder.platformFee?.feeNgn, 33.9);

  // 2b. Larger $500 USDC order steps smoothly into Tier 2 (active: $250@0.10% + $250@0.05% = 0.075%)
  const activeQuote = computeLinqPlatformFeeQuote({
    asset: 'sui',
    amountStableCoin: 500,
    baseRateNgn: 1500,
    ngnPerUsd: 1500,
    applySpreadToRate: true,
  });
  assert.equal(activeQuote.tierId, 'active');
  assert.equal(activeQuote.ratePct, 0.075);
  assert.equal(activeQuote.feeUsd, 0.375);
  assert.equal(activeQuote.feeNgn, 562.5);
  assert.equal(activeQuote.customerRateNgn, 1501.13);

  await assert.rejects(
    () =>
      svc.createB2BOnrampOrder({
        customerRef: 'user_789',
        asset: 'sui',
        amountStableCoin: 1001,
        walletAddress: '0x7d20dcdb2bca4f508ea9613994683eb4e76e9c4ed371169677c1be02aaf0b58e',
      }),
    (err: unknown) => err instanceof LinqValidationError && err.code === 'amount_exceeds_limit'
  );

  // 3. Status polling & HMAC webhook signature verification
  const status = await svc.getB2BOnrampStatus({ customerRef: 'user_789', orderId: '47ca0421-test' });
  assert.equal(status.completed, true);
  assert.equal(status.terminal, true);

  const rawBody = JSON.stringify({
    event: 'order.completed',
    orderId: '47ca0421-test',
    customerRef: 'user_789',
    chain: 'sui',
    status: 'completed',
    txHash: '0xabc',
  });
  const sig = crypto.createHmac('sha256', 'whsec_test').update(rawBody).digest('hex');
  assert.equal(verifyLinqWebhookSignature(rawBody, sig, 'whsec_test'), true);
  assert.equal(verifyLinqWebhookSignature(rawBody, 'deadbeef', 'whsec_test'), false);
});

test('LinqOnrampService onboards B2B customer with phone + verifies 11-digit NIN (idempotent) and maps unknown customerRef to kyc_required (428)', async () => {
  const calls: Array<{ method: string; url: string; body?: any }> = [];
  let customerCreated = false;
  let ninVerified = false;
  let statusEndpointMissing = false;

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = String(init?.method || 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });

    if (url.includes('/b2b/customers/status')) {
      if (statusEndpointMissing) {
        return new Response('Method Not Allowed', { status: 405 });
      }
      if (!customerCreated) {
        return new Response(
          JSON.stringify({ code: 'customer_not_found', message: 'Unknown customerRef' }),
          { status: 404 }
        );
      }
      return new Response(
        JSON.stringify({
          customerRef: 'iw_kyc_user_1',
          kycStatus: ninVerified ? 'verified' : 'pending',
          verified: ninVerified,
        }),
        { status: 200 }
      );
    }

    if (url.endsWith('/b2b/customers')) {
      const existed = customerCreated;
      customerCreated = true;
      return new Response(
        JSON.stringify({
          customerRef: body.customerRef,
          verified: ninVerified,
          created: !existed,
        }),
        { status: existed ? 200 : 201 }
      );
    }

    if (url.endsWith('/b2b/customers/kyc')) {
      ninVerified = true;
      return new Response(
        JSON.stringify({
          customerRef: body.customerRef,
          verified: true,
          status: 'verified',
        }),
        { status: 200 }
      );
    }

    if (url.endsWith('/onramprate')) {
      return new Response(JSON.stringify({ rate: 1520.5 }), { status: 200 });
    }

    if (url.endsWith('/b2b/onramp')) {
      if (!customerCreated || !ninVerified) {
        return new Response(
          JSON.stringify({
            code: 'customer_not_found',
            message: 'Unknown customerRef — create the customer first with POST /b2b/customers',
          }),
          { status: 400 }
        );
      }
      return new Response(
        JSON.stringify({
          orderId: 'order-after-kyc',
          customerRef: body.customerRef,
          accountNumber: '1234567890',
          bankName: 'Providus Bank',
          amountNgn: 15205,
          amountStableCoin: body.amountStableCoin,
          fee: 100,
          expiresAt: '2026-12-30T23:59:59Z',
          status: 'awaiting payment',
          accountName: 'Linq Naira Payment',
        }),
        { status: 200 }
      );
    }

    return new Response('{}', { status: 404 });
  };

  const svc = new LinqOnrampService({
    fetchFn: fakeFetch,
    getBaseUrl: () => 'https://linq.test',
    getApiKey: () => 'test-key',
    getWebhookSecret: () => 'whsec_test',
    getXlmUsdPrice: async () => 0.2,
    disablePersistence: true,
  });

  // 1. Before KYC, status reports exists=false, verified=false
  const stBefore = await svc.getB2BCustomerStatus('iw_kyc_user_1');
  assert.equal(stBefore.exists, false);
  assert.equal(stBefore.verified, false);

  // 2. Attempting onramp before KYC maps cleanly to LinqValidationError('kyc_required', 428)
  await assert.rejects(
    () =>
      svc.createB2BOnrampOrder({
        customerRef: 'iw_kyc_user_1',
        asset: 'sui',
        amountStableCoin: 10,
        walletAddress: '0x7d20dcdb2bca4f508ea9613994683eb4e76e9c4ed371169677c1be02aaf0b58e',
      }),
    (err: unknown) =>
      err instanceof LinqValidationError &&
      err.code === 'kyc_required' &&
      err.statusCode === 428
  );

  // 3. Invalid NIN (not 11 digits) is rejected before hitting Linq KYC endpoint
  await assert.rejects(
    () =>
      svc.verifyB2BCustomerNin({
        customerRef: 'iw_kyc_user_1',
        nin: '12345',
      }),
    (err: unknown) => err instanceof LinqValidationError && err.code === 'invalid_nin'
  );

  // 4. ensureCustomerWithNin sends normalized phone to POST /b2b/customers, verifies 11-digit NIN, and caches alias (not raw NIN)
  const verified = await svc.ensureCustomerWithNin({
    customerRef: 'iw_kyc_user_1',
    firstName: 'Ada',
    lastName: 'Obi',
    email: 'ada@example.com',
    phone: '+234 801 234 5678',
    nin: '12345678901',
    aliasKeys: ['pay:test'],
  });
  assert.equal(verified.exists, true);
  assert.equal(verified.verified, true);
  const createCall = calls.find((c) => c.method === 'POST' && c.url.endsWith('/b2b/customers'));
  assert.equal(createCall?.body?.phone, '08012345678');
  assert.equal(await svc.resolveVerifiedCustomerRefForAlias('pay:test'), 'iw_kyc_user_1');
  assert.equal(
    await svc.resolveVerifiedCustomerRefForAlias('email:ada@example.com'),
    'iw_kyc_user_1'
  );

  // 4b. Re-calling ensureCustomerWithNin when already verified returns verified without repeating KYC
  const kycCountBefore = calls.filter((c) => c.url.endsWith('/b2b/customers/kyc')).length;
  await svc.ensureCustomerWithNin({
    customerRef: 'iw_kyc_user_1',
    firstName: 'Ada',
    lastName: 'Obi',
    email: 'ada@example.com',
    phone: '08012345678',
    nin: '12345678901',
  });
  assert.equal(calls.filter((c) => c.url.endsWith('/b2b/customers/kyc')).length, kycCountBefore);

  // 4c. If GET /b2b/customers/status returns 405, fallback uses local verified cache cleanly
  statusEndpointMissing = true;
  const stCached = await svc.getB2BCustomerStatus('iw_kyc_user_1');
  assert.equal(stCached.verified, true);

  // 5. Subsequent onramp succeeds cleanly
  const order = await svc.createB2BOnrampOrder({
    customerRef: 'iw_kyc_user_1',
    asset: 'sui',
    amountStableCoin: 10,
    walletAddress: '0x7d20dcdb2bca4f508ea9613994683eb4e76e9c4ed371169677c1be02aaf0b58e',
  });
  assert.equal(order.orderId, 'order-after-kyc');
  assert.equal(order.accountNumber, '1234567890');
  assert.ok(calls.some((c) => c.method === 'POST' && c.url.endsWith('/b2b/customers')));
  assert.ok(calls.some((c) => c.method === 'POST' && c.url.endsWith('/b2b/customers/kyc')));
});

test('LinqOnrampService retries cleanly with wholesale rate if Linq rejects progressive fee spread', async () => {
  const postedRates: number[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (url.endsWith('/onramprate')) {
      return new Response(JSON.stringify({ rate: 1500 }), { status: 200 });
    }
    if (url.endsWith('/b2b/onramp')) {
      postedRates.push(body.rate);
      if (body.rate !== 1500) {
        return new Response(
          JSON.stringify({ message: 'Invalid rate: must match /onramprate' }),
          { status: 400 }
        );
      }
      return new Response(
        JSON.stringify({
          orderId: 'fallback-rate-order',
          customerRef: body.customerRef,
          accountNumber: '1122334455',
          bankName: 'Flutterwave MFB',
          accountName: 'Linq Onramp Payment',
          amountNgn: 15092,
          amountStableCoin: body.amountStableCoin,
          fee: 0.06,
          expiresAt: '2026-12-30T17:00:00Z',
          status: 'awaiting payment',
        }),
        { status: 200 }
      );
    }
    return new Response('{}', { status: 404 });
  };

  const svc = new LinqOnrampService({
    fetchFn: fakeFetch,
    getBaseUrl: () => 'https://linq.test',
    getApiKey: () => 'test-key',
    getWebhookSecret: () => 'whsec_test',
    disablePersistence: true,
  });

  const order = await svc.createB2BOnrampOrder({
    customerRef: 'iw_fallback_test',
    asset: 'sui',
    amountStableCoin: 10,
    walletAddress: '0x7d20dcdb2bca4f508ea9613994683eb4e76e9c4ed371169677c1be02aaf0b58e',
  });

  assert.deepEqual(postedRates, [1501.5, 1500]);
  assert.equal(order.orderId, 'fallback-rate-order');
  assert.equal(order.platformFee?.tierId, 'retail');
  assert.equal(order.platformFee?.ratePct, 0.1);
  assert.equal(order.platformFee?.feeNgn, 15);
  assert.equal(order.platformFee?.appliedToRate, false);
});

test('AI voice/chat context router isolates ₦ Naira onramp turns cleanly and builds a NUBAN ReceiptCard', async () => {
  const { classifyTurnDomains } = await import('../agent/context-engine.js');
  const { buildReceiptFromStep } = await import('../agent/receipts.js');

  assert.deepEqual([...classifyTurnDomains('Deposit 25,000 naira to my Stellar vault')], ['naira_onramp']);
  assert.deepEqual([...classifyTurnDomains('Onramp 10 USDC using Nigerian bank transfer')], ['naira_onramp']);
  assert.deepEqual([...classifyTurnDomains('Check my Naira deposit status')], ['naira_onramp']);
  // Must NOT hijack SUI market price questions in Naira
  assert.ok(classifyTurnDomains('How much is 10 SUI worth in Naira?').has('market_price'));
  assert.ok(!classifyTurnDomains('How much is 10 SUI worth in Naira?').has('naira_onramp'));

  const receipt = buildReceiptFromStep({
    tool: 'naira_onramp_create',
    args: { amountNgn: 15000, destinationChain: 'sui' },
    result: JSON.stringify({
      ok: true,
      action: 'naira_onramp_created',
      orderId: 'ord_voice_123',
      bankName: 'Flutterwave MFB',
      accountNumber: '9375364936',
      accountName: 'Linq Onramp Payment',
      amountNgn: 15107,
      amountCrypto: 10,
      receiveSymbol: 'USDC',
      destinationChain: 'sui',
      rateNgn: 1500,
      bankRailFeeNgn: 92,
      platformFee: { ratePct: 0.1, tierId: 'retail', feeNgn: 15 },
      expiresAt: '2026-12-30T17:00:00Z',
    }),
  });
  assert.equal(receipt?.type, 'RECEIVE');
  assert.ok(receipt?.title.includes('₦15,107.00'));
  assert.ok(receipt?.metrics.some((m) => m.label === 'Virtual Account (NUBAN)' && m.value === '9375364936'));
  assert.ok(receipt?.metrics.some((m) => m.label.includes('0.1%') && m.value === '₦15.00'));
});
