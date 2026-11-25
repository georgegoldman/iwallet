import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeChatMessagesJson } from './user_data.js';

function parseMergedChatMessages(raw: string | null): Array<Record<string, any>> {
  assert.ok(raw, 'Expected non-null merged chat JSON string');
  return JSON.parse(raw) as Array<Record<string, any>>;
}

test('mergeChatMessagesJson preserves id, createdAtMs, and deduplicates overlapping turns', () => {
  const existing = JSON.stringify([
    {
      id: 'm1',
      createdAtMs: 1000,
      role: 'user',
      text: 'Send 1 SUI to alice',
      timestamp: '10:00 AM',
    },
    {
      id: 'm2',
      createdAtMs: 2000,
      role: 'agent',
      text: 'Confirm sending 1 SUI to @alice?',
      timestamp: '10:00 AM',
      steps: [{ tool: 'resolve_suins_name', status: 'done' }],
    },
  ]);

  const incoming = JSON.stringify([
    {
      id: 'm2',
      role: 'agent',
      text: 'Confirm sending 1 SUI to @alice?',
      timestamp: '10:00 AM',
    },
    {
      id: 'm3',
      createdAtMs: 3000,
      role: 'user',
      text: 'yes',
      timestamp: '10:01 AM',
    },
    {
      id: 'm4',
      createdAtMs: 4000,
      role: 'agent',
      text: 'Sent 1 SUI to @alice.',
      timestamp: '10:01 AM',
    },
  ]);

  const merged = parseMergedChatMessages(mergeChatMessagesJson(existing, incoming));
  assert.equal(merged.length, 4);
  assert.deepEqual(
    merged.map((m: any) => m.id),
    ['m1', 'm2', 'm3', 'm4']
  );
  // Existing metadata (createdAtMs, steps) is preserved even if incoming lacked it
  assert.equal(merged[1].createdAtMs, 2000);
  assert.equal(merged[1].steps?.length, 1);
});

test('mergeChatMessagesJson keeps repeated confirmation messages distinct when IDs differ', () => {
  const existing = JSON.stringify([
    { id: 'u1', role: 'user', text: 'yes', timestamp: '10:00 AM' },
    { id: 'a1', role: 'agent', text: 'Done first', timestamp: '10:00 AM' },
  ]);
  const incoming = JSON.stringify([
    { id: 'u1', role: 'user', text: 'yes', timestamp: '10:00 AM' },
    { id: 'a1', role: 'agent', text: 'Done first', timestamp: '10:00 AM' },
    { id: 'u2', role: 'user', text: 'yes', timestamp: '10:05 AM' },
    { id: 'a2', role: 'agent', text: 'Done second', timestamp: '10:05 AM' },
  ]);

  const merged = parseMergedChatMessages(mergeChatMessagesJson(existing, incoming));
  assert.equal(merged.length, 4);
  assert.equal(merged.filter((m: any) => m.text === 'yes').length, 2);
});

test('mergeChatMessagesJson drops transient auth & network error messages', () => {
  const existing = JSON.stringify([
    { id: 'm1', role: 'user', text: 'Check price of SUI' },
    {
      id: 'err1',
      role: 'agent',
      text: 'Error: Authentication required: sign in via /auth/google or /auth/agent',
    },
    {
      id: 'err2',
      role: 'agent',
      text: 'Error: Network failure while talking to server',
    },
  ]);

  const merged = parseMergedChatMessages(mergeChatMessagesJson(existing, '[]'));
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'm1');
});
