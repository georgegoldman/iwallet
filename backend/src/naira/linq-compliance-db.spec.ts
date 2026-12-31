import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractLinqClientAuditFromRequest,
  protectLinqNinForCompliance,
} from './linq-compliance-db.js';

test('protectLinqNinForCompliance masks NIN, extracts last4, and creates deterministic HMAC-SHA256 for multi-account AML detection', () => {
  const a = protectLinqNinForCompliance('12345678901');
  const b = protectLinqNinForCompliance('123-4567-8901');
  const c = protectLinqNinForCompliance('98765432109');

  assert.equal(a.ninMasked, '*******8901');
  assert.equal(a.ninLast4, '8901');
  assert.ok(a.ninSha256 && /^[0-9a-f]{64}$/.test(a.ninSha256));
  // Never leaks the raw 11-digit NIN
  assert.equal(a.ninMasked?.includes('1234567'), false);
  assert.equal(a.ninSha256?.includes('12345678901'), false);

  // Same NIN formatted differently hashes identically (enables anti-smurfing duplicate detection across emails)
  assert.equal(a.ninSha256, b.ninSha256);
  // Distinct NIN hashes differently
  assert.notEqual(a.ninSha256, c.ninSha256);

  // Invalid NIN returns nulls cleanly
  const bad = protectLinqNinForCompliance('12345');
  assert.deepEqual(bad, { ninMasked: null, ninLast4: null, ninSha256: null });
});

test('extractLinqClientAuditFromRequest prefers cf-connecting-ip, falls back to x-forwarded-for & req.ip', () => {
  const cf = extractLinqClientAuditFromRequest({
    headers: {
      'cf-connecting-ip': '102.89.10.22',
      'x-forwarded-for': '10.0.0.1, 10.0.0.2',
      'user-agent': 'Mozilla/5.0 TestAgent',
    },
    ip: '127.0.0.1',
  } as any);
  assert.equal(cf.ipAddress, '102.89.10.22');
  assert.equal(cf.userAgent, 'Mozilla/5.0 TestAgent');

  const xff = extractLinqClientAuditFromRequest({
    headers: {
      'x-forwarded-for': '41.58.12.9, 172.16.0.1',
    },
    ip: '127.0.0.1',
  } as any);
  assert.equal(xff.ipAddress, '41.58.12.9');
  assert.equal(xff.userAgent, null);
});
