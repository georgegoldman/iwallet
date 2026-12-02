import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { collapseTurnEchoes } from './chat-echo.js';
import { mergeChatMessagesJson } from './user_data.js';

// Exact shape found in the dev Supabase row: ONE voice command stored by two writers.
// Array order is the stored order (server row first, then the client row), not chronological.
const REAL_DB_SHAPE = [
  { id: '83c502aa', role: 'user', text: 'what is my balance?', createdAtMs: Date.parse('2026-12-01T13:49:40.000Z'), timestamp: 'Dec 1, 2026 · 2:49 PM' },
  {
    id: '029129bb',
    role: 'agent',
    text: 'You currently have 12.39675 SUI, 0.00 USDC, and 4.473872 DBUSDC.',
    createdAtMs: Date.parse('2026-12-01T13:49:40.001Z'),
    timestamp: 'Dec 1, 2026 · 2:49 PM',
    steps: [{ tool: 'get_agent_wallet_assets', args: {}, result: '{}' }],
  },
  { id: 'f8aee3cc', role: 'user', text: 'what is my balance?', createdAtMs: Date.parse('2026-12-01T13:48:43.000Z'), timestamp: 'Dec 1, 2026 · 2:48 PM' },
  {
    id: 'f955dcdd',
    role: 'agent',
    text: 'You currently have 12.39675 SUI, 0.00 USDC, and 4.473872 DBUSDC.',
    createdAtMs: Date.parse('2026-12-01T13:49:51.000Z'),
    timestamp: 'Dec 1, 2026 · 2:49 PM',
    steps: [{ tool: 'get_agent_wallet_assets', args: {}, result: '{}' }],
  },
];

describe('collapseTurnEchoes (duplicate voice turn safety net)', () => {
  it('collapses the real double-written voice turn into exactly 1 user + 1 agent', () => {
    const out = collapseTurnEchoes(REAL_DB_SHAPE);
    assert.equal(out.filter((m) => m.role === 'user').length, 1);
    assert.equal(out.filter((m) => m.role === 'agent').length, 1);
    const agent = out.find((m) => m.role === 'agent')!;
    assert.equal(Array.isArray(agent.steps) && agent.steps.length > 0, true, 'richest payload (steps) must survive');
  });

  it('collapses balance replies with different wording but identical balances within 2 minutes', () => {
    const t = Date.parse('2026-12-01T13:27:00.000Z');
    const out = collapseTurnEchoes([
      { id: 'u1', role: 'user', text: 'live balance', createdAtMs: t },
      {
        id: 'a1',
        role: 'agent',
        text: 'Your live balances are as follows: 12.39675 SUI, 0.00 USDC, 4.473872 DBUSDC',
        createdAtMs: t + 92_200,
        steps: [{ tool: 'get_agent_wallet_assets' }],
      },
      {
        id: 'a2',
        role: 'agent',
        text: 'Your current balances are as follows: SUI: 12.39675 SUI USDC: 0.00 USDC DBUSDC: 4.473872 DBUSDC. If you need assistance, just let me know!',
        createdAtMs: t + 92_500,
        steps: [{ tool: 'get_agent_wallet_assets' }],
      },
    ]);
    assert.equal(out.filter((m) => m.role === 'agent').length, 1);
  });

  it('keeps a genuine repeated question once the first answer has arrived', () => {
    const t = Date.parse('2026-12-01T13:00:00.000Z');
    const out = collapseTurnEchoes([
      { id: 'u1', role: 'user', text: 'what is my balance?', createdAtMs: t },
      { id: 'a1', role: 'agent', text: 'You have 12 SUI.', createdAtMs: t + 3000 },
      { id: 'u2', role: 'user', text: 'what is my balance?', createdAtMs: t + 60_000 },
      { id: 'a2', role: 'agent', text: 'You have 12 SUI.', createdAtMs: t + 63_000 },
    ]);
    assert.equal(out.length, 4, 'user-visible repeats with an answer in between must be preserved');
  });

  it('never merges agent replies that carry different transaction digests', () => {
    const t = Date.parse('2026-12-01T13:00:00.000Z');
    const mk = (id: string, digest: string, ms: number) => ({
      id,
      role: 'agent',
      text: 'Sent 2 SUI to 0x8ccf…c1c1b.',
      createdAtMs: ms,
      receipts: [{ type: 'TRANSFER', transactions: [{ digest }] }],
    });
    const out = collapseTurnEchoes([mk('a1', 'DigestAAAA', t), mk('a2', 'DigestBBBB', t + 1000)]);
    assert.equal(out.length, 2);
  });

  it('is applied by mergeChatMessagesJson so already-stored duplicates are cleaned on the next write', () => {
    const merged = JSON.parse(
      mergeChatMessagesJson(JSON.stringify(REAL_DB_SHAPE), '[]') || '[]'
    ) as Array<{ role: string }>;
    assert.equal(merged.length, 2);
  });

  it('drops messages that carry a known unit-test mock digest so stale browser copies cannot re-sync them', () => {
    const out = collapseTurnEchoes([
      { id: 'real', role: 'agent', text: 'hello', createdAtMs: 1_796_140_000_000 },
      {
        id: 'fake',
        role: 'agent',
        text: 'Sent 2 SUI to 0x8ccf…c1c1b.',
        createdAtMs: 1_796_141_596_813,
        receipts: [{ type: 'TRANSFER', transactions: [{ digest: 'ConfirmedExtDigest' }] }],
      },
    ]);
    assert.deepEqual(out.map((m) => m.id), ['real']);
  });
});
