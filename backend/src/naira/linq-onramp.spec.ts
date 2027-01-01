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

test('Voice AI onramp channel: worker env propagation, spoken routing, multi-turn follow-ups, error preservation & anti-double-ask', async () => {
  const { buildScopedWorkerEnv } = await import('../mcp/worker/session-runner.js');
  const { classifyTurnDomains, tryDeterministicToolReply } = await import('../agent/context-engine.js');
  const { unwrapUserActionableToolError } = await import('../agent/user-error-sanitizer.js');
  const {
    normalizeVoiceAsrTranscript,
    isSkippedActionableLiveVoiceTurn,
    buildFriendlyWorkerStatus,
  } = await import('../live-voice/live-voice.service.js');
  const { detectReadOnlyFastLane } = await import('../orchestrator/scheduler.js');

  // 1. Isolated MCP worker subprocess MUST inherit LINQ_* and XLM oracle keys so naira_onramp_create works in production
  const prevLinqKey = process.env.LINQ_API_KEY;
  const prevLinqBase = process.env.LINQ_API_BASE_URL;
  const prevCoinStats = process.env.COINSTATS_API_KEY;
  process.env.LINQ_API_KEY = 'linq_live_test_key';
  process.env.LINQ_API_BASE_URL = 'https://linq.example';
  process.env.COINSTATS_API_KEY = 'cs_test_key';
  try {
    const workerEnv = buildScopedWorkerEnv('sess_onramp_1', {
      address: '0x7d20dcdb2bca4f508ea9613994683eb4e76e9c4ed371169677c1be02aaf0b58e',
      gmail: 'voice@example.com',
      sub: 'voice-sub',
      kind: 'user',
    });
    assert.equal(workerEnv.LINQ_API_KEY, 'linq_live_test_key');
    assert.equal(workerEnv.LINQ_API_BASE_URL, 'https://linq.example');
    assert.equal(workerEnv.COINSTATS_API_KEY, 'cs_test_key');
  } finally {
    if (prevLinqKey === undefined) delete process.env.LINQ_API_KEY;
    else process.env.LINQ_API_KEY = prevLinqKey;
    if (prevLinqBase === undefined) delete process.env.LINQ_API_BASE_URL;
    else process.env.LINQ_API_BASE_URL = prevLinqBase;
    if (prevCoinStats === undefined) delete process.env.COINSTATS_API_KEY;
    else process.env.COINSTATS_API_KEY = prevCoinStats;
  }

  // 2. Spoken ASR normalization for onramp / Naira / NUBAN / spoken thousands
  assert.equal(
    normalizeVoiceAsrTranscript('I want to on ramp five thousand nai ra to my Sui vault'),
    'I want to onramp 5000 naira to my Sui vault'
  );
  assert.equal(
    normalizeVoiceAsrTranscript('deposit 10 k naira via new ban'),
    'deposit 10000 naira via NUBAN'
  );

  // 3. Natural spoken onramp phrasings route strictly to naira_onramp (never wallet_balance or stellar_testnet_faucet)
  for (const phrase of [
    'Fund my wallet with Naira',
    'Fund my Sui vault with 10,000 Naira',
    'Fund my Stellar vault with 5k Naira',
    'I want to use the onramp channel',
    'Add 15,000 naira to my account',
    'Top up my wallet via bank transfer',
    'Pay @david with ₦5,000',
    'Deposit 5k naira into my Sui wallet',
  ]) {
    const domains = classifyTurnDomains(phrase);
    assert.deepEqual([...domains], ['naira_onramp'], `Expected naira_onramp for: ${phrase}`);
    const fast = detectReadOnlyFastLane(phrase, []);
    assert.equal(fast?.specialist, 'onramp', `Expected onramp specialist for: ${phrase}`);
    assert.equal(fast?.capability, 'naira_onramp_create', `Expected naira_onramp_create for: ${phrase}`);
  }

  // 4. Stale offramp history MUST NOT hijack an explicit current-turn onramp request
  const staleOfframpHistory = [
    { role: 'user' as const, content: 'Cash out ₦10,000 to my OPay account 8012345678' },
    { role: 'assistant' as const, content: 'Locked your OPay bank payout via Linq.' },
  ];
  assert.deepEqual(
    [...classifyTurnDomains('Onramp 5,000 naira', staleOfframpHistory)],
    ['naira_onramp']
  );

  // 5. Multi-turn onramp clarification answers (including "10 USDC to Sui") stay on naira_onramp (never hijacked to deepbook_trade)
  const onrampClarifyHistory = [
    { role: 'user' as const, content: 'I want to onramp' },
    {
      role: 'assistant' as const,
      content: 'How much Naira (or USDC/XLM) would you like to deposit, and should it go into your Sui Vault or Stellar Vault?',
    },
  ];
  assert.deepEqual(
    [...classifyTurnDomains('10 USDC to Sui', onrampClarifyHistory)],
    ['naira_onramp']
  );
  assert.deepEqual(
    [...classifyTurnDomains('Put 15,000 naira into my Sui wallet please, let us do USDC on Sui right now', onrampClarifyHistory)],
    ['naira_onramp']
  );

  // 6. Live Voice skipped-turn guard: avoids double-asking on clean incomplete opener, recovers refusals & complete asks
  assert.equal(
    isSkippedActionableLiveVoiceTurn(
      'I want to onramp',
      'How much Naira would you like to deposit, and should it go to your Sui or Stellar vault?'
    ),
    false
  );
  assert.equal(
    isSkippedActionableLiveVoiceTurn(
      'I want to onramp',
      "I'm sorry, Naira onramping is not supported right now."
    ),
    true
  );
  assert.equal(
    isSkippedActionableLiveVoiceTurn(
      'Onramp 10,000 naira to my Sui vault',
      'Sure, I will set that up.'
    ),
    true
  );
  assert.ok(
    buildFriendlyWorkerStatus([
      { name: 'execute_iwallet_action', args: { request: 'Fund my Sui wallet with 10,000 naira' } } as any,
    ]).includes('Naira bank account')
  );

  // 7. Error sanitizer preserves actionable KYC & missing-detail prompts while masking raw env leaks
  const kycStep = {
    tool: 'naira_onramp_create',
    args: { amountNgn: 10000, destinationChain: 'sui' },
    result: JSON.stringify({
      ok: false,
      kycRequired: true,
      code: 'kyc_required',
      message: 'One-time Identity & KYC verification is required. Go to Settings → Identity & KYC (/settings?tab=kyc).',
    }),
  };
  const kycUnwrapped = unwrapUserActionableToolError(kycStep);
  assert.equal(kycUnwrapped.handled, true);
  assert.equal(kycUnwrapped.isInternal, false);
  assert.ok(kycUnwrapped.reply?.includes('/settings?tab=kyc'));
  assert.equal(tryDeterministicToolReply([kycStep]), JSON.parse(kycStep.result).message);

  const envLeakUnwrapped = unwrapUserActionableToolError({
    tool: 'naira_onramp_create',
    result: 'naira_onramp_create failed: LINQ_API_KEY is not configured in backend/.env yet.',
  });
  assert.equal(envLeakUnwrapped.handled, true);
  assert.equal(envLeakUnwrapped.isInternal, true);
  assert.ok(!envLeakUnwrapped.reply?.includes('LINQ_API_KEY'));
  assert.ok(envLeakUnwrapped.reply?.includes('Naira bank transfer'));
});

test('Auto-calculates Naira cost and generates NUBAN directly for crypto/USD Stellar & Sui vault funding (including voice ASR & "nair" typo)', async () => {
  const { classifyTurnDomains } = await import('../agent/context-engine.js');
  const { detectReadOnlyFastLane } = await import('../orchestrator/scheduler.js');
  const { normalizeVoiceAsrTranscript } = await import('../live-voice/live-voice.service.js');
  const { parseDirectNairaOnrampRequest } = await import('../mcp/tools/naira.tool.js');
  const { SpecialistRegistry } = await import('../orchestrator/specialists/registry.js');
  const { linqOnrampServiceSingleton } = await import('./linq-onramp.service.js');

  // 1. Voice ASR repairs "ex cellen t vo tes" -> "XLM vault" and "nair account" -> "naira account"
  assert.equal(
    normalizeVoiceAsrTranscript('I want to fund my ex cellen t vo tes with one usdc from my nair account.'),
    'I want to fund my XLM vault with 1 usdc from my naira account.'
  );
  assert.equal(
    normalizeVoiceAsrTranscript('I want to fund my ex cellen t vo tes with one from my accounts.'),
    'I want to fund my XLM vault with one from my accounts.'
  );

  // 2. Domain classification & fast-lane routing for crypto-denominated Naira vault funding
  for (const phrase of [
    'i want to fund my stellar vault with 1 usdc from my nair account',
    'I want to fund my Stellar vault with 1 USDC from my Naira account',
    'Fund my Stellar vault with 10 XLM from my Naira account',
    'Fund my Sui vault with $5 from my bank account',
    'I want to fund my XLM vault with 1 USDC from my naira account',
  ]) {
    const domains = classifyTurnDomains(phrase);
    assert.deepEqual([...domains], ['naira_onramp'], `Expected naira_onramp for: ${phrase}`);
    const fast = detectReadOnlyFastLane(phrase, []);
    assert.equal(fast?.specialist, 'onramp', `Expected onramp specialist for: ${phrase}`);
    assert.equal(fast?.capability, 'naira_onramp_create', `Expected naira_onramp_create for: ${phrase}`);
  }

  // 3. Deterministic zero-LLM parser extracts destinationChain, asset, and amount in ANY unit
  assert.deepEqual(
    parseDirectNairaOnrampRequest('i want to fund my stellar vault with 1 usdc from my nair account'),
    {
      destinationChain: 'stellar',
      asset: 'USDC',
      recipient: 'self',
      amountCrypto: 1,
    }
  );
  assert.deepEqual(
    parseDirectNairaOnrampRequest('I want to fund my ex cellen t vo tes with one usdc from my nair account'),
    {
      destinationChain: 'stellar',
      asset: 'USDC',
      recipient: 'self',
      amountCrypto: 1,
    }
  );
  assert.deepEqual(
    parseDirectNairaOnrampRequest('Fund my Stellar vault with 10 XLM from my Naira account'),
    {
      destinationChain: 'stellar',
      asset: 'XLM',
      recipient: 'self',
      amountCrypto: 10,
    }
  );
  assert.deepEqual(
    parseDirectNairaOnrampRequest('Fund my Sui vault with $5 from my bank account'),
    {
      destinationChain: 'sui',
      recipient: 'self',
      amountUsd: 5,
    }
  );
  assert.deepEqual(
    parseDirectNairaOnrampRequest('Deposit 10k naira into my Stellar vault'),
    {
      destinationChain: 'stellar',
      recipient: 'self',
      amountNgn: 10000,
    }
  );
  assert.deepEqual(
    parseDirectNairaOnrampRequest('Pay @david 5 USDC from my naira account'),
    {
      asset: 'USDC',
      recipient: '@david',
      amountCrypto: 5,
    }
  );
  // Missing amount, rate-only queries, and status checks MUST return null (no guessing!)
  assert.equal(parseDirectNairaOnrampRequest('Fund my Stellar vault from my Naira account'), null);
  assert.equal(parseDirectNairaOnrampRequest('What is the Naira rate for USDC?'), null);
  assert.equal(parseDirectNairaOnrampRequest('Check my Naira deposit status'), null);

  // 4. End-to-end zero-LLM SpecialistRegistry execution for "fund my stellar vault with 1 usdc from my nair account":
  //    MUST calculate the Naira cost and return the live NUBAN virtual bank account WITHOUT calling the LLM!
  let llmFallbackCalled = false;
  const fakeAgentService = {
    runAgentTurn: async () => {
      llmFallbackCalled = true;
      throw new Error('LLM should not be called for unambiguous Naira onramp request');
    },
  };
  const origGetRate = linqOnrampServiceSingleton.getOnrampRate.bind(linqOnrampServiceSingleton);
  const origCreateOrder = linqOnrampServiceSingleton.createB2BOnrampOrder.bind(linqOnrampServiceSingleton);
  const { bindStellarDeviceOwnerForUser, bindStellarOwnerForUser } = await import(
    '../stellar/stellar-vault.service.js'
  );
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const tmpBindingsDir = mkdtempSync(join(tmpdir(), 'iwallet-onramp-test-'));
  const prevBindingsPath = process.env.STELLAR_OWNER_BINDINGS_PATH;
  process.env.STELLAR_OWNER_BINDINGS_PATH = join(tmpBindingsDir, 'bindings.json');

  const stellarG = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';
  const passkeyOwnerC = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
  const testEmail = `stellar-onramp-${Date.now()}@example.com`;
  // Bind a CAP-0051 Passkey Smart Account (C...) as vault owner AND Classic G... as device owner
  // to verify Passkey-owned Stellar vaults still resolve their Classic G... address for Linq!
  bindStellarDeviceOwnerForUser([testEmail], stellarG);
  bindStellarOwnerForUser([testEmail], passkeyOwnerC);

  const capturedOrderCalls: any[] = [];
  (linqOnrampServiceSingleton as any).getOnrampRate = async (asset: string) => ({
    asset,
    currency: 'NGN',
    ngnPerUsd: 1500,
    rateNgnPerAsset: 1500,
    maxAssetAmount: 1000,
    receiveSymbol: asset === 'xlm' ? 'XLM' : 'USDC',
    receiveChain: asset === 'sui' ? 'sui' : 'stellar',
    fetchedAt: new Date().toISOString(),
  });
  (linqOnrampServiceSingleton as any).createB2BOnrampOrder = async (params: any) => {
    capturedOrderCalls.push(params);
    return {
      orderId: 'ord_stellar_1usdc_001',
      customerRef: params.customerRef,
      asset: params.asset,
      walletAddress: params.walletAddress,
      accountNumber: '8012345678',
      bankName: 'Flutterwave MFB',
      accountName: 'Linq Onramp Payment',
      amountNgn: 1592.5,
      amountStableCoin: params.amountStableCoin,
      rate: 1500,
      fee: 91,
      platformFee: {
        enabled: true,
        tierId: 'retail',
        ratePct: 0.1,
        rateBps: 10,
        notionalUsd: 1,
        feeAsset: 0.001,
        feeUsd: 0.001,
        feeNgn: 1.5,
        baseRateNgn: 1500,
        customerRateNgn: 1501.5,
        appliedToRate: true,
        treasuryAddress: null,
      },
      expiresAt: '2027-01-01T16:00:00Z',
      status: 'awaiting payment',
      terminal: false,
      completed: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  };

  try {
    const registry = new SpecialistRegistry(fakeAgentService as any);
    const onrampAgent = registry.get('onramp');
    assert.ok(onrampAgent, 'Expected onramp specialist to be registered');
    const res = await onrampAgent.run({
      user: {
        gmail: testEmail,
        sub: 'sub-stellar-onramp',
        address: '0x' + '7'.repeat(64),
        agentId: '0x' + '7'.repeat(64),
      },
      sessionId: 'sess-onramp-direct',
      task: {
        id: 't_onramp_1',
        specialist: 'onramp',
        capability: 'naira_onramp_create',
        goal: 'i want to fund my stellar vault with 1 usdc from my nair account',
        inputs: {},
        dependsOn: [],
        kind: 'read',
      },
      slice: {
        entities: [],
        dependencyOutputs: {},
        sharedMemory: undefined as any,
      },
      history: [],
      signal: new AbortController().signal,
    } as any);

    assert.equal(llmFallbackCalled, false, 'Zero-LLM fast-path must run without calling LLM');
    assert.equal(res.status, 'done');
    assert.equal(capturedOrderCalls.length, 1);
    assert.equal(capturedOrderCalls[0].asset, 'stellar');
    assert.equal(capturedOrderCalls[0].amountStableCoin, 1);
    assert.equal(capturedOrderCalls[0].walletAddress, stellarG);
    assert.ok(res.reply.includes('₦1,592.50'), `Expected calculated NGN cost in reply: ${res.reply}`);
    assert.ok(res.reply.includes('8012345678'), `Expected NUBAN account number in reply: ${res.reply}`);
    assert.ok(res.reply.includes('Flutterwave MFB'), `Expected bank name in reply: ${res.reply}`);
    assert.ok(!/how much naira/i.test(res.reply), `Must NEVER ask "how much Naira": ${res.reply}`);
    assert.equal(res.receipts?.length, 1);
    assert.ok(
      res.receipts?.[0]?.metrics?.some(
        (m) => m.label === 'Virtual Account (NUBAN)' && m.value === '8012345678'
      )
    );
    assert.ok(
      res.receipts?.[0]?.metrics?.some(
        (m) => m.label === 'Expires' && /\bWAT\b/.test(m.value)
      ),
      'Expected Nigeria WAT timezone on expiry label'
    );
  } finally {
    (linqOnrampServiceSingleton as any).getOnrampRate = origGetRate;
    (linqOnrampServiceSingleton as any).createB2BOnrampOrder = origCreateOrder;
    if (prevBindingsPath === undefined) delete process.env.STELLAR_OWNER_BINDINGS_PATH;
    else process.env.STELLAR_OWNER_BINDINGS_PATH = prevBindingsPath;
    rmSync(tmpBindingsDir, { recursive: true, force: true });
  }
});

test('LinqOnrampService blocks Stellar USDC orders when destination lacks USDC trustline or is unactivated, while allowing XLM', async () => {
  const stellarG = 'GBUO4RL4RTGRFSUDUMRFMC75EWYCRTX5OE3PBIXJVDCZULOXQ2TKDR4Z';
  let horizonMode: 'no_trustline' | 'unactivated' | 'has_trustline' = 'no_trustline';

  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('/b2b/stellar/trustline')) {
      return new Response('{}', { status: 404 });
    }
    if (url.includes('horizon.stellar.org/accounts/')) {
      if (horizonMode === 'unactivated') {
        return new Response(
          JSON.stringify({ type: 'https://stellar.org/horizon-errors/not_found', title: 'Resource Missing' }),
          { status: 404, headers: { 'content-type': 'application/problem+json' } }
        );
      }
      if (horizonMode === 'no_trustline') {
        return new Response(
          JSON.stringify({ balances: [{ asset_type: 'native', balance: '2.0000000' }] }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          balances: [
            { asset_type: 'native', balance: '2.0000000' },
            {
              asset_code: 'USDC',
              asset_issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
              balance: '0.0000000',
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.endsWith('/onramprate')) {
      return new Response(JSON.stringify({ rate: 1516.96 }), { status: 200 });
    }
    if (url.endsWith('/b2b/onramp')) {
      return new Response(
        JSON.stringify({
          orderId: 'ok-order-1',
          customerRef: 'cust-1',
          accountNumber: '9756383341',
          bankName: 'Flutterwave MFB',
          accountName: 'Linq Onramp Payment',
          amountNgn: 3148,
          amountStableCoin: 2,
          fee: 50,
          expiresAt: '2027-01-01T16:33:00Z',
          status: 'awaiting payment',
        }),
        { status: 200 }
      );
    }
    return new Response('{}', { status: 404 });
  };

  const svc = new LinqOnrampService({
    fetchFn: fakeFetch,
    getApiKey: () => 'test-key',
    getBaseUrl: () => 'https://linq.test',
    getXlmUsdPrice: async () => 0.25,
    disablePersistence: true,
  });

  // 1. Active G... without USDC trustline -> blocked BEFORE creating NUBAN!
  horizonMode = 'no_trustline';
  await assert.rejects(
    () =>
      svc.createB2BOnrampOrder({
        customerRef: 'cust-1',
        asset: 'stellar',
        amountStableCoin: 2,
        walletAddress: stellarG,
      }),
    (err: unknown) => err instanceof LinqValidationError && err.code === 'stellar_usdc_trustline_missing'
  );

  // 2. Unactivated G... -> blocked BEFORE creating NUBAN!
  horizonMode = 'unactivated';
  await assert.rejects(
    () =>
      svc.createB2BOnrampOrder({
        customerRef: 'cust-1',
        asset: 'stellar',
        amountStableCoin: 2,
        walletAddress: stellarG,
      }),
    (err: unknown) => err instanceof LinqValidationError && err.code === 'stellar_usdc_trustline_missing'
  );

  // 3. Native XLM on Stellar -> succeeds even without USDC trustline!
  const xlmOrder = await svc.createB2BOnrampOrder({
    customerRef: 'cust-1',
    asset: 'xlm',
    amountStableCoin: 10,
    walletAddress: stellarG,
  });
  assert.equal(xlmOrder.orderId, 'ok-order-1');

  // 4. Stellar USDC with valid Circle USDC trustline -> succeeds!
  horizonMode = 'has_trustline';
  const usdcOrder = await svc.createB2BOnrampOrder({
    customerRef: 'cust-1',
    asset: 'stellar',
    amountStableCoin: 2,
    walletAddress: stellarG,
  });
  assert.equal(usdcOrder.orderId, 'ok-order-1');
});

test('naira_onramp_status always live-polls the newest order even when failed instead of falling back to an older unpaid order', async () => {
  const { linqOnrampServiceSingleton } = await import('./linq-onramp.service.js');
  const { NAIRA_ONRAMP_TOOLS } = await import('../mcp/tools/naira.tool.js');
  const { createExecutionContext, runWithExecutionContext } = await import(
    '../auth/user-context.js'
  );
  const statusTool = NAIRA_ONRAMP_TOOLS.find((t) => t.name === 'naira_onramp_status')!;
  const origList = linqOnrampServiceSingleton.listOrdersForCustomer.bind(linqOnrampServiceSingleton);
  const origPoll = linqOnrampServiceSingleton.getB2BOnrampStatus.bind(linqOnrampServiceSingleton);
  const polledOrderIds: string[] = [];

  (linqOnrampServiceSingleton as any).listOrdersForCustomer = async () => [
    {
      orderId: '99de4aca-2222-4444-8888-ccccccce731b',
      customerRef: 'cust-test',
      asset: 'stellar',
      accountNumber: '9756383341',
      bankName: 'Flutterwave MFB',
      amountNgn: 3148,
      amountStableCoin: 2,
      status: 'failed',
      terminal: true,
      completed: false,
      expiresAt: '2027-01-01T16:33:00Z',
      createdAt: '2027-01-01T15:33:00Z',
    },
    {
      orderId: 'older-unpaid-order',
      customerRef: 'cust-test',
      asset: 'stellar',
      accountNumber: '9250996450',
      bankName: 'Flutterwave MFB',
      amountNgn: 3115,
      amountStableCoin: 2,
      status: 'awaiting payment',
      terminal: false,
      completed: false,
      expiresAt: '2027-01-01T16:20:00Z',
      createdAt: '2027-01-01T15:20:00Z',
    },
  ];
  (linqOnrampServiceSingleton as any).getB2BOnrampStatus = async (p: { orderId: string }) => {
    polledOrderIds.push(p.orderId);
    return {
      orderId: p.orderId,
      customerRef: 'cust-test',
      status: 'failed',
      terminal: true,
      completed: false,
      failed: true,
      amount: 2,
      amountNgn: 3148,
      bankName: 'Flutterwave MFB',
      accountNumber: '9756383341',
      accountName: 'Linq Onramp Payment',
    };
  };

  try {
    const execCtx = createExecutionContext({
      user: {
        gmail: 'user@iwallet.sui',
        sub: 'sub-status-test',
        address: '0x' + '1'.repeat(64),
        agentId: '0x' + '1'.repeat(64),
      } as any,
      sessionId: 'sess-status-test',
    });
    const out = await runWithExecutionContext(execCtx, () => statusTool.handler({}, execCtx.user));
    const parsed = JSON.parse(out.content[0]!.text);
    assert.deepEqual(polledOrderIds, ['99de4aca-2222-4444-8888-ccccccce731b']);
    assert.match(parsed.summary, /9756383341/);
    assert.match(parsed.summary, /3,148/);
    assert.match(parsed.summary, /failed/i);
    assert.doesNotMatch(parsed.summary, /9250996450/);
  } finally {
    (linqOnrampServiceSingleton as any).listOrdersForCustomer = origList;
    (linqOnrampServiceSingleton as any).getB2BOnrampStatus = origPoll;
  }
});
