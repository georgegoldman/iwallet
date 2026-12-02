import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  enrichPersistedChatMessages,
  extractBareClockParts,
  hasAnyUndatedMessages,
  hasExplicitCalendarDate,
  parseTimestampMs,
} from './message-timestamps.js';

describe('Persisted chat message timestamp recovery', () => {
  it('parses numeric, numeric-string, ISO, weekday-prefixed, and slash dates while rejecting bare clocks', () => {
    const sampleMs = Date.parse('2026-11-30T19:28:42.000Z');
    assert.equal(parseTimestampMs(sampleMs, '07:28 PM'), sampleMs);
    assert.equal(parseTimestampMs(String(sampleMs), undefined), sampleMs);
    assert.equal(parseTimestampMs(undefined, '2026-11-30T19:28:42.000Z'), sampleMs);
    assert.ok(parseTimestampMs(undefined, 'Mon, Nov 30, 2026 · 7:28 PM') !== null);
    assert.ok(parseTimestampMs(undefined, '11/30/2026, 7:28:42 PM') !== null);
    assert.equal(hasExplicitCalendarDate('Nov 30, 2026 · 7:28 PM'), true);

    // Bare clock strings must NEVER fabricate a calendar date
    assert.equal(parseTimestampMs(undefined, '09:51 PM'), null);
    assert.equal(parseTimestampMs(undefined, '21:51'), null);
    assert.equal(parseTimestampMs(undefined, 'Earlier'), null);
    assert.equal(hasExplicitCalendarDate('09:51 PM'), false);

    assert.deepEqual(extractBareClockParts('09:51 PM'), { hours24: 21, minutes: 51, seconds: 0 });
    assert.deepEqual(extractBareClockParts('12:05 AM'), { hours24: 0, minutes: 5, seconds: 0 });
    assert.deepEqual(extractBareClockParts('14:07:33'), { hours24: 14, minutes: 7, seconds: 33 });
    assert.equal(extractBareClockParts('Earlier'), null);
  });

  it('recovers legacy message dates from authoritative chat_dag_nodes while rejecting mismatched backfill stamps', () => {
    const realChatMs = Date.parse('2026-11-28T15:42:10.000Z');
    const badBackfillMs = Date.parse('2026-11-30T10:11:00.000Z'); // minute=11 != 51
    const alignedSyncMs = Date.parse('2026-11-29T20:51:04.000Z'); // minute=51 == 51

    const rawMessages = [
      { id: 'msg-1', role: 'user', text: 'Check my balance', timestamp: '03:42 PM' },
      { id: 'msg-2', role: 'agent', text: 'You have 12 SUI.', timestamp: '03:42 PM' },
      { role: 'user', text: 'Old mismatched backfill prompt', timestamp: '09:51 PM' },
      { role: 'user', text: 'Aligned sync prompt', timestamp: '09:51 PM' },
    ];
    assert.equal(hasAnyUndatedMessages(rawMessages), true);

    const { messages, enrichedCount } = enrichPersistedChatMessages(rawMessages, {
      dagNodes: [
        {
          nodeId: 'msg-1',
          role: 'user',
          contentText: 'Check my balance',
          createdAtMs: realChatMs,
          displayTimestamp: '03:42 PM',
          source: 'chat',
        },
        {
          nodeId: 'legacy_bad',
          role: 'user',
          contentText: 'Old mismatched backfill prompt',
          createdAtMs: badBackfillMs,
          displayTimestamp: '09:51 PM',
          source: 'backfill',
        },
        {
          nodeId: 'legacy_good',
          role: 'user',
          contentText: 'Aligned sync prompt',
          createdAtMs: alignedSyncMs,
          displayTimestamp: '09:51 PM',
          source: 'client_sync',
        },
      ],
    });

    assert.equal(messages[0]?.createdAtMs, realChatMs);
    // Paired agent reply gets createdAtMs + 1 from its user turn
    assert.equal(messages[1]?.createdAtMs, realChatMs + 1);
    // Mismatched synthetic backfill stamp is rejected honestly
    assert.equal(messages[2]?.createdAtMs, undefined);
    // Minute-aligned client_sync timestamp is accepted
    assert.equal(messages[3]?.createdAtMs, alignedSyncMs);
    assert.equal(enrichedCount, 3);
  });

  it('recovers legacy receipt turn dates from DB/on-chain digest timestamps and propagates to paired user prompt & bounded same-day sandwiches', () => {
    const tx1Ms = Date.parse('2026-11-27T18:00:00.000Z');
    const tx2Ms = Date.parse('2026-11-27T18:10:00.000Z');

    const rawMessages = [
      { role: 'user', text: 'Send 1 SUI to @david', timestamp: '06:00 PM' },
      {
        role: 'agent',
        text: 'Sent 1 SUI to @david.',
        timestamp: '06:00 PM',
        receipts: [
          {
            timestamp: '06:00:12 PM',
            transactions: [{ digest: 'DIGEST_TX_1' }],
          },
        ],
      },
      // Sandwiched between two anchors 10 minutes apart on Nov 27
      { role: 'user', text: 'Nice, thanks!', timestamp: '06:05 PM' },
      { role: 'agent', text: 'Anytime!', timestamp: '06:05 PM' },
      { role: 'user', text: 'Send 2 SUI to @johnson', timestamp: '06:10 PM' },
      {
        role: 'agent',
        text: 'Sent 2 SUI to @johnson.',
        timestamp: '06:10 PM',
        receipts: [
          {
            timestamp: '06:10:05 PM',
            transactions: [{ digest: 'DIGEST_TX_2' }],
          },
        ],
      },
      // Trailing unanchored turn with no right anchor -> stays honestly undated
      { role: 'user', text: 'Random unanchored trailing turn', timestamp: '11:55 PM' },
    ];

    const txTimestampsByDigest = new Map<string, number>([
      ['DIGEST_TX_1', tx1Ms],
      ['DIGEST_TX_2', tx2Ms],
    ]);

    const { messages, enrichedCount } = enrichPersistedChatMessages(rawMessages, {
      txTimestampsByDigest,
    });

    assert.equal(messages[1]?.createdAtMs, tx1Ms);
    assert.equal(messages[0]?.createdAtMs, tx1Ms - 1);
    assert.equal(messages[5]?.createdAtMs, tx2Ms);
    assert.equal(messages[4]?.createdAtMs, tx2Ms - 1);

    // Sandwiched turns receive strictly monotonic timestamps between tx1Ms and tx2Ms
    assert.ok(
      typeof messages[2]?.createdAtMs === 'number' &&
        messages[2]!.createdAtMs > tx1Ms &&
        messages[2]!.createdAtMs < tx2Ms
    );
    assert.ok(
      typeof messages[3]?.createdAtMs === 'number' &&
        messages[3]!.createdAtMs > messages[2]!.createdAtMs &&
        messages[3]!.createdAtMs < tx2Ms
    );

    // Unanchored trailing turn is never fabricated
    assert.equal(messages[6]?.createdAtMs, undefined);
    assert.equal(enrichedCount, 6);
  });
});
