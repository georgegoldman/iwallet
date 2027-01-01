import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import type { AuthUser } from '../auth/user-context.js';
import {
  classifyTurnDomains,
  selectBillPaymentSubIntentTools,
  selectScopedToolsForSpecialist,
  shapeToolObservationForLlm,
  tryDeterministicToolReply,
} from '../agent/context-engine.js';
import { buildReceiptFromStep } from '../agent/receipts.js';
import { sanitizeUserFacingReply } from '../agent/user-error-sanitizer.js';
import { assertTaxonomyIntegrity } from '../agents/taxonomy.js';
import { MCP_TOOLS } from '../mcp/tools/index.js';
import { executeVtuBuyAirtime, executeVtuTransactionStatus } from '../mcp/tools/vtu.tool.js';
import {
  detectDirectSingleCommitFastLane,
  detectReadOnlyFastLane,
} from '../orchestrator/scheduler.js';
import { parseDirectBillPaymentIntent } from './billpay-fastpath.js';
import {
  VtuNgService,
  inferNigerianNetworkFromPhone,
  matchCatalogPlan,
  normalizeBettingProvider,
  normalizeCableProvider,
  normalizeElectricityDisco,
  normalizeNigerianPhone,
} from './vtu-ng.service.js';

const TEST_USER: AuthUser = {
  address: '0x1111111111111111111111111111111111111111111111111111111111111111',
  gmail: 'billpayer@iwallet.sui',
  sub: 'sub-vtu-1',
  kind: 'user',
  method: 'google',
  agentId: '0x2222222222222222222222222222222222222222222222222222222222222222',
  agentName: 'billpayer',
};

describe('VTU.ng Normalizers & Zero-LLM Deterministic Fast-Path Parser', () => {
  it('normalizes Nigerian phones and deterministically infers telecom carriers', () => {
    assert.equal(normalizeNigerianPhone('+234 803 123 4567'), '08031234567');
    assert.equal(normalizeNigerianPhone('2348021234567'), '08021234567');
    assert.equal(normalizeNigerianPhone('0805-123-4567'), '08051234567');
    assert.equal(normalizeNigerianPhone('12345'), null);

    assert.equal(inferNigerianNetworkFromPhone('08031234567'), 'mtn');
    assert.equal(inferNigerianNetworkFromPhone('+2348021234567'), 'airtel');
    assert.equal(inferNigerianNetworkFromPhone('08051234567'), 'glo');
    assert.equal(inferNigerianNetworkFromPhone('08091234567'), '9mobile');

    assert.equal(normalizeElectricityDisco('Ikeja Electric'), 'ikedc');
    assert.equal(normalizeElectricityDisco('eko'), 'ekedc');
    assert.equal(normalizeElectricityDisco('abuja'), 'aedc');
    assert.equal(normalizeCableProvider('DStv'), 'dstv');
    assert.equal(normalizeBettingProvider('SportyBet'), 'sportybet');
  });

  it('parses unambiguous Nigerian bill payment commands with zero LLM overhead', () => {
    const air = parseDirectBillPaymentIntent('buy 1000 airtime for 08031234567');
    assert.ok(air && air.kind === 'buy_airtime');
    assert.equal(air.args.phone, '08031234567');
    assert.equal(air.args.amountNgn, 1000);
    assert.equal(air.args.network, 'mtn');

    const data = parseDirectBillPaymentIntent('buy 1gb sme mtn data for 08031234567');
    assert.ok(data && data.kind === 'buy_data');
    assert.equal(data.args.network, 'mtn');
    assert.equal(data.args.planQuery, '1gb sme');

    const verify = parseDirectBillPaymentIntent('verify ikedc prepaid meter 04123456789');
    assert.ok(verify && verify.kind === 'verify_customer');
    assert.equal(verify.args.category, 'electricity');
    assert.equal(verify.args.provider, 'ikedc');
    assert.equal(verify.args.customerId, '04123456789');
    assert.equal(verify.args.meterType, 'prepaid');

    const power = parseDirectBillPaymentIntent('pay 5000 ikedc prepaid meter 04123456789');
    assert.ok(power && power.kind === 'pay_utility');
    assert.equal(power.args.category, 'electricity');
    assert.equal(power.args.amountNgn, 5000);
    assert.equal(power.args.customerId, '04123456789');

    const cable = parseDirectBillPaymentIntent('renew dstv compact on 1023456789');
    assert.ok(cable && cable.kind === 'pay_utility');
    assert.equal(cable.args.category, 'cable');
    assert.equal(cable.args.provider, 'dstv');
    assert.equal(cable.args.customerId, '1023456789');

    const bet = parseDirectBillPaymentIntent('fund sportybet 123456789 with 2000');
    assert.ok(bet && bet.kind === 'pay_utility');
    assert.equal(bet.args.category, 'betting');
    assert.equal(bet.args.provider, 'sportybet');
    assert.equal(bet.args.amountNgn, 2000);

    const epin = parseDirectBillPaymentIntent('buy 2 waec pins');
    assert.ok(epin && epin.kind === 'pay_utility');
    assert.equal(epin.args.category, 'epin');
    assert.equal(epin.args.provider, 'waec');
    assert.equal(epin.args.quantity, 2);

    const catalog = parseDirectBillPaymentIntent('list mtn data plans');
    assert.ok(catalog && catalog.kind === 'list_catalog');
    assert.equal(catalog.args.category, 'data');
    assert.equal(catalog.args.provider, 'mtn');

    // Never hijack recurring schedules from the Scheduler agent
    assert.equal(parseDirectBillPaymentIntent('schedule my electricity bill every month'), null);
  });

  it('deterministically matches natural data bundle queries to exact VTU.ng catalog codes', () => {
    const plans = [
      { code: 'mtn-500mb-sme', name: 'MTN 500MB SME 30 Days', provider: 'mtn', category: 'data' as const, priceNgn: 200, sizeMb: 500, tier: 'sme' },
      { code: 'mtn-1gb-direct', name: 'MTN 1GB Direct', provider: 'mtn', category: 'data' as const, priceNgn: 500, sizeMb: 1024, tier: 'direct' },
      { code: 'mtn-1gb-sme', name: 'MTN 1GB SME 30 Days', provider: 'mtn', category: 'data' as const, priceNgn: 310, sizeMb: 1024, tier: 'sme' },
    ];
    assert.equal(matchCatalogPlan(plans, '1gb sme')?.code, 'mtn-1gb-sme');
    assert.equal(matchCatalogPlan(plans, '1gb')?.code, 'mtn-1gb-sme'); // cheapest exact match
    assert.equal(matchCatalogPlan(plans, '500mb')?.code, 'mtn-500mb-sme');
  });
});

describe('VTU.ng Partner REST API v1 Client, Idempotency & Webhook Security', () => {
  it('sends Bearer + Idempotency-Key headers, deduplicates airtime double-taps, caches data plans, verifies meters & retrieves tokens', async () => {
    const calls: Array<{ url: string; method: string; headers: Record<string, string>; body: any }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = String(init?.method || 'GET');
      const headers = Object.fromEntries(
        Object.entries((init?.headers as Record<string, string>) || {}).map(([k, v]) => [k.toLowerCase(), v])
      );
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, headers, body });

      if (url.endsWith('/bills/airtime')) {
        return new Response(
          JSON.stringify({ status: true, message: 'Airtime delivered', data: { reference: 'vtu-live-air-1', status: 'success' } }),
          { status: 200 }
        );
      }
      if (url.includes('/bills/data/plans')) {
        return new Response(
          JSON.stringify({
            status: true,
            data: [
              { plan_code: 'mtn-1gb-sme', name: 'MTN 1GB SME', price: 320, validity: '30 days', type: 'sme' },
              { plan_code: 'mtn-2gb-sme', name: 'MTN 2GB SME', price: 620, validity: '30 days', type: 'sme' },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/bills/data')) {
        return new Response(
          JSON.stringify({ status: true, data: { reference: 'vtu-live-dat-1', status: 'success', amount: 320 } }),
          { status: 200 }
        );
      }
      if (url.endsWith('/bills/electricity/verify')) {
        return new Response(
          JSON.stringify({
            status: true,
            data: {
              customer_name: 'Oluwaseun Adebayo',
              address: '15 Adeola Odeku St, VI',
              meter_number: '04123456789',
              meter_type: 'prepaid',
              minimum_amount: 1000,
            },
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/bills/electricity')) {
        // Deliberately omit token in immediate POST response so service fetches via GET /bills/transactions/{ref}
        return new Response(
          JSON.stringify({ status: true, data: { reference: 'vtu-live-pwr-1', status: 'success' } }),
          { status: 200 }
        );
      }
      if (url.includes('/bills/transactions/vtu-live-pwr-1')) {
        return new Response(
          JSON.stringify({
            status: true,
            data: { reference: 'vtu-live-pwr-1', status: 'success', token: '4512-9083-1122-7741-9902', units: '38.4 kWh' },
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ status: false, message: 'Not found' }), { status: 404 });
    };

    const webhookSecret = 'whsec_test_vtu_secret';
    const svc = new VtuNgService({
      fetchFn: mockFetch,
      apiKey: 'vtu_sk_test_12345',
      environment: 'sandbox',
      webhookSecret,
      feeBps: 100,
      ngnPerUsdFn: async () => 1500,
    });

    // 1. Airtime with auto-inferred network + Idempotency-Key + double-tap dedupe
    const air1 = await svc.purchaseAirtime({ user: TEST_USER, phone: '+2348031234567', amountNgn: 1000 });
    assert.equal(air1.provider, 'MTN');
    assert.equal(air1.beneficiary, '08031234567');
    assert.equal(air1.platformFeeNgn, 10);
    assert.equal(air1.totalNgn, 1010);
    assert.equal(calls[0]!.headers.authorization, 'Bearer vtu_sk_test_12345');
    assert.ok(calls[0]!.headers['idempotency-key'] && calls[0]!.headers['idempotency-key'].length >= 32);

    const airDup = await svc.purchaseAirtime({ user: TEST_USER, phone: '08031234567', amountNgn: 1000 });
    assert.equal(airDup.orderId, air1.orderId);
    assert.equal(calls.length, 1); // Zero duplicate upstream HTTP call!

    // 2. Data purchase with catalog caching (second catalog read hits cache with 0 network calls)
    const dat = await svc.purchaseData({ user: TEST_USER, phone: '08031234567', planQuery: '1gb sme' });
    assert.equal(dat.planCode, 'mtn-1gb-sme');
    assert.equal(dat.amountNgn, 320);
    const cachedCat = await svc.listCatalog({ category: 'data', provider: 'mtn' });
    assert.equal(cachedCat.cached, true);

    // 3. Electricity: auto-verifies meter first, enforces min amount, fetches 20-digit token securely
    await assert.rejects(
      () =>
        svc.purchaseElectricity({
          user: TEST_USER,
          disco: 'ikeja electric',
          meterNumber: '04123456789',
          amountNgn: 600,
        }),
      /minimum purchase of ₦1,000/i
    );

    const pwr = await svc.purchaseElectricity({
      user: TEST_USER,
      disco: 'ikedc',
      meterNumber: '04123456789',
      amountNgn: 5000,
    });
    assert.equal(pwr.customerName, 'Oluwaseun Adebayo');
    assert.equal(pwr.token, '4512-9083-1122-7741-9902');
    assert.equal(pwr.units, '38.4 kWh');

    // Verify receipt generation includes customer name & prepaid electricity token
    // AND strictly white-labels the internal utility provider route (never mentions VTU.ng!)
    const receipt = buildReceiptFromStep({
      tool: 'vtu_pay_utility_bill',
      args: { category: 'electricity', provider: 'ikedc' },
      result: JSON.stringify({ ok: true, order: pwr }),
    });
    assert.ok(receipt);
    assert.ok(receipt!.metrics.some((m) => m.label === 'Electricity Token' && m.value === '4512-9083-1122-7741-9902'));
    assert.ok(receipt!.metrics.some((m) => m.label === 'Verified Customer' && m.value === 'Oluwaseun Adebayo'));
    assert.doesNotMatch(JSON.stringify(receipt), /vtu\.ng/i);

    // Verify tool guidedReply & sanitizer never mention the internal utility provider route
    const airtimeRes = await executeVtuBuyAirtime(
      { phone: '08031234567', amountNgn: 1000 },
      TEST_USER,
      svc
    );
    const airtimePayload = JSON.parse(airtimeRes.content[0]!.text);
    assert.doesNotMatch(String(airtimePayload.guidedReply || ''), /\bvtu(?:\.ng)?\b/i);

    const statusRes = await executeVtuTransactionStatus(
      { reference: 'vtu-live-pwr-1' },
      TEST_USER,
      svc
    );
    const statusPayload = JSON.parse(statusRes.content[0]!.text);
    assert.doesNotMatch(String(statusPayload.guidedReply || ''), /\bvtu(?:\.ng)?\b/i);

    const scrubbed = sanitizeUserFacingReply('Paid ₦5,000 IKEDC electricity via VTU.ng.');
    assert.doesNotMatch(scrubbed, /\bvtu(?:\.ng)?\b/i);
    assert.doesNotMatch(JSON.stringify(svc.getConfigSummary()), /vtu\.ng/i);

    // 4. HMAC-SHA256 webhook signature verification
    const whPayload = { event: 'bill.successful', data: { reference: 'vtu-live-pwr-1', status: 'success' } };
    const rawBody = JSON.stringify(whPayload);
    const validSig = crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
    assert.equal(svc.verifyWebhookSignature(rawBody, validSig), true);
    assert.equal(svc.verifyWebhookSignature(rawBody, '0'.repeat(64)), false);
    const whRes = await svc.handleWebhookEvent({ rawBody, payload: whPayload, signatureHeader: validSig });
    assert.equal(whRes.updated, true);
    assert.equal(whRes.status, 'completed');
    await assert.rejects(
      () => svc.handleWebhookEvent({ rawBody, payload: whPayload, signatureHeader: 'deadbeef'.repeat(8) }),
      /INVALID_VTU_WEBHOOK_SIGNATURE/
    );
  });
});

describe('Dedicated BillPay Agent Context Engineering & Multi-Agent Isolation', () => {
  it('passes taxonomy integrity and isolates bill_payment strictly from crypto & Polymarket domains', () => {
    assert.doesNotThrow(() => assertTaxonomyIntegrity(MCP_TOOLS));

    // Bill payment queries isolate strictly to bill_payment
    assert.deepEqual([...classifyTurnDomains('buy 1000 mtn airtime for 08031234567')], ['bill_payment']);
    assert.deepEqual([...classifyTurnDomains('verify ikedc prepaid meter 04123456789')], ['bill_payment']);
    assert.deepEqual([...classifyTurnDomains('renew dstv compact smartcard 1023456789')], ['bill_payment']);
    assert.deepEqual([...classifyTurnDomains('fund sportybet 123456789 with 2000')], ['bill_payment']);

    // Polymarket bets stay on market_forecast (NEVER hijacked by bill_payment!)
    const pmDomains = classifyTurnDomains('place a $10 YES bet on Heat vs Thunder on Polymarket');
    assert.equal(pmDomains.has('bill_payment'), false);
    assert.equal(pmDomains.has('market_forecast'), true);

    // Scheduled recurring bills stay on scheduled_payments
    const schedDomains = classifyTurnDomains('schedule my electricity bill every month');
    assert.equal(schedDomains.has('scheduled_payments'), true);
    assert.equal(schedDomains.has('bill_payment'), false);
  });

  it('routes read-only and commit bill payments onto zero-planner Fast Lanes and prunes LLM schema to 1-2 tools', () => {
    const readLane = detectReadOnlyFastLane('verify ikedc prepaid meter 04123456789');
    assert.ok(readLane);
    assert.equal(readLane!.specialist, 'billpay');
    assert.equal(readLane!.capability, 'vtu_verify_customer');

    const catLane = detectReadOnlyFastLane('list mtn data plans');
    assert.ok(catLane);
    assert.equal(catLane!.specialist, 'billpay');
    assert.equal(catLane!.capability, 'vtu_list_catalog');

    const commitLane = detectDirectSingleCommitFastLane('buy 1000 mtn airtime for 08031234567');
    assert.ok(commitLane);
    assert.equal(commitLane!.specialist, 'billpay');
    assert.equal(commitLane!.capability, 'vtu_buy_airtime');
    assert.equal(commitLane!.kind, 'commit');

    // Sub-intent tool pruning: airtime mounts ONLY 1 tool out of 150!
    assert.deepEqual([...selectBillPaymentSubIntentTools('buy 1000 mtn airtime for 08031234567')], [
      'vtu_buy_airtime',
    ]);

    const fakeOpenAiTools = MCP_TOOLS.map((t) => ({
      type: 'function' as const,
      function: { name: t.name, description: t.description, parameters: { type: 'object', properties: {} } },
    }));
    const scoped = selectScopedToolsForSpecialist(
      fakeOpenAiTools,
      'billpay',
      'buy 1000 mtn airtime for 08031234567'
    );
    assert.equal(scoped.length, 1);
    assert.equal(scoped[0]!.type === 'function' ? scoped[0]!.function.name : '', 'vtu_buy_airtime');

    // Observation compactor caps large catalog lists cleanly
    const bigCatalog = JSON.stringify({
      ok: true,
      category: 'data',
      provider: 'mtn',
      plans: Array.from({ length: 40 }, (_, i) => ({
        code: `mtn-${i}`,
        name: `Plan ${i}`,
        priceNgn: 100 * (i + 1),
        validity: '30 days',
        extraNoise: 'x'.repeat(200),
      })),
    });
    const compacted = JSON.parse(shapeToolObservationForLlm('vtu_list_catalog', bigCatalog));
    assert.equal(compacted.plans.length, 12);
    assert.equal(compacted.plans[0].extraNoise, undefined);

    // Deterministic reply skips redundant second LLM pass
    const det = tryDeterministicToolReply([
      {
        tool: 'vtu_buy_airtime',
        args: {},
        result: JSON.stringify({ ok: true, guidedReply: 'Sent ₦1,000 MTN airtime to 08031234567.' }),
      },
    ]);
    assert.equal(det, 'Sent ₦1,000 MTN airtime to 08031234567.');
  });
});
