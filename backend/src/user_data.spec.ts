import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeChatMessagesJson, withUserRecordWriteLock } from './user_data.js';

describe('user_data chat persistence hardening', () => {
  it('coalesces client and server UUIDs for identical turns within 2 minutes while keeping repeated prompts hours apart', () => {
    const t0 = Date.parse('2026-12-01T14:00:00.000Z');
    const serverExisting = JSON.stringify([
      { id: 'srv-u1', createdAtMs: t0, role: 'user', text: 'check my balance', timestamp: new Date(t0).toISOString() },
      { id: 'srv-a1', createdAtMs: t0 + 1, role: 'agent', text: 'You have 12.39 SUI.', timestamp: new Date(t0 + 1).toISOString() },
    ]);

    // Client posts the exact same turn 400ms later with client-generated UUIDs
    const clientSync = JSON.stringify([
      { id: 'cli-u1', createdAtMs: t0 + 400, role: 'user', text: 'check my balance', timestamp: 'Dec 1, 2026 · 2:00 PM' },
      { id: 'cli-a1', createdAtMs: t0 + 500, role: 'agent', text: 'You have 12.39 SUI.', timestamp: 'Dec 1, 2026 · 2:00 PM' },
    ]);

    const mergedOnce = JSON.parse(mergeChatMessagesJson(serverExisting, clientSync) || '[]');
    assert.equal(mergedOnce.length, 2, 'Same turn with distinct client/server UUIDs must coalesce instead of duplicating');

    // User genuinely asks "check my balance" again 2 hours later -> MUST be preserved as a new turn!
    const tLater = t0 + 2 * 60 * 60 * 1000;
    const laterTurn = JSON.stringify([
      ...mergedOnce,
      { id: 'cli-u2', createdAtMs: tLater, role: 'user', text: 'check my balance', timestamp: 'Dec 1, 2026 · 4:00 PM' },
      { id: 'cli-a2', createdAtMs: tLater + 1000, role: 'agent', text: 'You have 12.39 SUI.', timestamp: 'Dec 1, 2026 · 4:00 PM' },
    ]);

    const mergedTwice = JSON.parse(mergeChatMessagesJson(JSON.stringify(mergedOnce), laterTurn) || '[]');
    assert.equal(mergedTwice.length, 4, 'Repeated prompts separated by >2min must be preserved');
  });

  it('never wipes existing chat history on empty or null incoming payloads', () => {
    const existing = JSON.stringify([
      { id: 'm1', createdAtMs: 1_796_130_000_000, role: 'user', text: 'hello' },
      { id: 'm2', createdAtMs: 1_796_130_001_000, role: 'agent', text: 'hi there' },
    ]);

    assert.equal(JSON.parse(mergeChatMessagesJson(existing, '[]') || '[]').length, 2);
    assert.equal(JSON.parse(mergeChatMessagesJson(existing, null) || '[]').length, 2);
    assert.equal(JSON.parse(mergeChatMessagesJson(existing, '') || '[]').length, 2);
  });

  it('serializes overlapping writes for the same user in strict FIFO order without lost updates', async () => {
    const events: string[] = [];
    let sharedCounter = 0;

    const p1 = withUserRecordWriteLock(['0xabc', 'alice@gmail.com'], async () => {
      events.push('p1:start');
      const snap = sharedCounter;
      await new Promise((r) => setTimeout(r, 30));
      sharedCounter = snap + 1;
      events.push('p1:end');
    });

    const p2 = withUserRecordWriteLock(['alice@gmail.com'], async () => {
      events.push('p2:start');
      const snap = sharedCounter;
      await new Promise((r) => setTimeout(r, 10));
      sharedCounter = snap + 1;
      events.push('p2:end');
    });

    const p3 = withUserRecordWriteLock(['0xabc'], async () => {
      events.push('p3:start');
      const snap = sharedCounter;
      sharedCounter = snap + 1;
      events.push('p3:end');
    });

    await Promise.all([p1, p2, p3]);
    assert.equal(sharedCounter, 3, 'All three concurrent updates must apply without lost updates');
    assert.deepEqual(events, ['p1:start', 'p1:end', 'p2:start', 'p2:end', 'p3:start', 'p3:end']);
  });

  it('never duplicates legacy ID-less history or evicts newer turns when a stale client sends an evicted prefix at cap', () => {
    // Simulate a server record at cap (maxMessages=10) whose oldest 2 legacy messages [M0, M1] were evicted
    // by 2 brand-new turns [NEW_U, NEW_A]
    const serverExisting = [
      ...Array.from({ length: 8 }, (_, idx) => ({
        role: idx % 2 === 0 ? 'user' : 'agent',
        text: `Legacy turn ${idx + 2}`,
        timestamp: '01:31 PM',
      })),
      {
        id: 'new-u',
        createdAtMs: 1_796_240_000_000,
        role: 'user',
        text: 'Launch Car Racing Lagos NFT collection',
        timestamp: '2026-12-02T20:18:37.348Z',
      },
      {
        id: 'new-a',
        createdAtMs: 1_796_240_001_000,
        role: 'agent',
        text: 'Opened DiceBear 11.x NFT Art Studio.',
        timestamp: '2026-12-02T20:18:37.349Z',
        nftArtStudio: { kind: 'nft_art_studio', mode: 'dicebear', selectedStyle: 'voxel-art' },
      },
    ];

    // Stale client still holds [M0..M9] (missing NEW_U/NEW_A, still has evicted M0, M1 at front)
    const staleClient = Array.from({ length: 10 }, (_, idx) => ({
      role: idx % 2 === 0 ? 'user' : 'agent',
      text: `Legacy turn ${idx}`,
      timestamp: '01:31 PM',
    }));

    const merged = JSON.parse(
      mergeChatMessagesJson(JSON.stringify(serverExisting), JSON.stringify(staleClient), 10) || '[]'
    );

    assert.equal(merged.length, 10);
    assert.equal(merged[8].text, 'Launch Car Racing Lagos NFT collection');
    assert.equal(merged[9].text, 'Opened DiceBear 11.x NFT Art Studio.');
    assert.equal(merged[9].nftArtStudio?.kind, 'nft_art_studio', 'nftArtStudio payload must be preserved');
    assert.equal(
      merged.filter((m: any) => m.text === 'Legacy turn 2').length,
      1,
      'Legacy messages must never be duplicated onto the tail'
    );
  });

  it('rejects repeated undated legacy blocks posted by a stale browser tab after newer dated turns', () => {
    const block = [
      { role: 'user', text: 'I cannot see the prompt', timestamp: '01:28 PM' },
      { role: 'agent', text: 'Let me re-initiate the swap.', timestamp: '01:30 PM' },
      { role: 'user', text: '1 00 to 67.', timestamp: '01:31 PM' },
      { role: 'agent', text: 'Could you clarify what 100 to 67 means?', timestamp: '01:31 PM' },
    ];
    const cleanServer = [
      ...block.map((m, i) => ({ ...m, id: `legacy_rec_${i}` })),
      {
        id: 'dec2-u',
        createdAtMs: Date.parse('2026-12-02T20:18:37.348Z'),
        role: 'user',
        text: "Continue the NFT creation for 'Car Racing Lagos' collection",
        timestamp: '2026-12-02T20:18:37.348Z',
      },
    ];
    // Stale browser tab sends 3 repeated undated copies of the old block with no Dec 2 turn
    const corruptedStaleTab = [...block, ...block, ...block];
    const merged = JSON.parse(
      mergeChatMessagesJson(JSON.stringify(cleanServer), JSON.stringify(corruptedStaleTab), 600) || '[]'
    );
    assert.equal(merged.length, 5);
    assert.equal(merged[4].id, 'dec2-u');
    assert.equal(merged.filter((m: any) => m.text === '1 00 to 67.').length, 1);
  });
});
