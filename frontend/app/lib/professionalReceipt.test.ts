import assert from 'node:assert/strict';
import test from 'node:test';
import { buildProfessionalReceiptHtml } from './professionalReceipt';

test('buildProfessionalReceiptHtml renders official A4 receipt with itemized NGN fees, verification hash, and safe HTML escaping', () => {
  const html = buildProfessionalReceiptHtml({
    receiptNumber: 'IW-654FEA',
    invoiceCode: 'IW-654FEA',
    status: 'PAID',
    title: 'Design Milestone <script>alert(1)</script>',
    settledAtIso: '2026-12-30T15:42:00.000Z',
    recipientHandle: '@test',
    recipientDomain: 'test.iwallet.sui',
    recipientAddress: '0x7d20dcdb2bca4f508ea9613994683eb4e76e9c4ed371169677c1be02aaf0b58e',
    payerName: 'Ada Okafor',
    payerBankName: 'Flutterwave MFB',
    virtualAccountNumber: '9375364936',
    virtualAccountName: 'Linq Onramp Payment',
    settledAmount: 10,
    settledAsset: 'USDC',
    settlementChain: 'sui',
    settlementNetwork: 'mainnet',
    paymentRailLabel: '₦ Naira Bank Transfer (Linq)',
    fiatCurrency: 'NGN',
    fiatTotalPaid: 15350.24,
    fxRateNgn: 1524.3,
    bankRailFeeNgn: 92,
    iwalletFeeNgn: 15.24,
    iwalletFeeRatePct: 0.1,
    iwalletFeeTier: 'retail',
    txHash: '0xabc123def456',
    explorerUrl: 'https://suiscan.xyz/mainnet/tx/0xabc123def456',
  });

  assert.ok(html.includes('Official Payment Receipt'));
  assert.ok(html.includes('IW-654FEA'));
  assert.ok(html.includes('✓ PAID'));
  assert.ok(html.includes('Flutterwave MFB'));
  assert.ok(html.includes('9375364936'));
  assert.ok(html.includes('iWallet Service Fee (0.1% · retail tier)'));
  assert.ok(html.includes('₦15.24'));
  assert.ok(html.includes('₦92.00'));
  assert.ok(html.includes('₦15,350.24'));
  assert.ok(html.includes('0xabc123def456'));
  assert.ok(html.includes('@page'));
  // XSS protection
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
});
