import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  InMemoryChatDagDriver,
  LocalChatDagEngine,
  resolveLocalRoomKey,
} from './localChatDagStore';
import { nextMonotonicChatTimestampMs } from './chatTimestamps';

describe('LocalChatDagEngine (local device chat_dag_* + chat_ingest_queue + chat_search_index)', () => {
  it('ingests turns into DAG nodes & edges, indexes 1-hop causal context, and searches digests/trigrams', async () => {
    const engine = new LocalChatDagEngine(new InMemoryChatDagDriver());
    const roomKey = resolveLocalRoomKey({
      userAddress: '0xc85c90080ea3eccc713304952ba152bd802f70ba5e4cd95201205a91bf4a2668',
    });

    const ingestRes = await engine.ingestMessages({
      roomKey,
      userAddress: roomKey,
      source: 'live',
      messages: [
        {
          id: 'turn-1-u',
          role: 'user',
          text: 'Send 12.5 USDC to @david.iwallet.sui',
          createdAtMs: 1700000001000,
        },
        {
          id: 'turn-1-a',
          role: 'agent',
          text: 'Transferred 12.5 USDC to david.iwallet.sui successfully.',
          createdAtMs: 1700000002000,
          receipts: [
            {
              type: 'TRANSFER',
              title: 'Sent 12.5 USDC',
              status: 'Confirmed',
              transactions: [
                {
                  label: 'ZK Transfer',
                  digest: '8Hk9LmNpQrStUvWxYz123456789ABCDEFGHJKLMNPQRS',
                  suiscanUrl:
                    'https://suiscan.xyz/testnet/tx/8Hk9LmNpQrStUvWxYz123456789ABCDEFGHJKLMNPQRS',
                },
              ],
            },
          ],
        },
      ],
    });

    assert.equal(ingestRes.insertedCount, 2);
    assert.equal(ingestRes.totalNodes, 2);

    // Digest lookup
    const digestSearch = await engine.searchIndex({
      roomKey,
      query: '8Hk9LmNpQrSt',
      filter: 'all',
    });
    assert.equal(digestSearch.results.length, 1);
    assert.equal(digestSearch.results[0]?.nodeId, 'turn-1-a');
    assert.equal(digestSearch.results[0]?.matchKind, 'tx_digest');
    assert.equal(digestSearch.counts.transfers, 1);

    // 1-hop causal lookup: searching 'Confirmed' + 'david' finds both turns via causal edge context
    const causalSearch = await engine.searchIndex({
      roomKey,
      query: 'david USDC',
      filter: 'transfers',
    });
    assert.equal(causalSearch.results.length, 1);
    assert.equal(causalSearch.results[0]?.nodeId, 'turn-1-a');

    // Typo-tolerant 3-gram fuzzy lookup ('Transfrred david')
    const fuzzySearch = await engine.searchIndex({
      roomKey,
      query: 'Transfrred 12.5 USDC',
      filter: 'all',
    });
    assert.ok(fuzzySearch.results.length >= 1);

    // Reconstruct preserves receipts & order
    const reconstructed = await engine.reconstructRoomMessages(roomKey);
    assert.equal(reconstructed.length, 2);
    assert.equal(reconstructed[1]?.receipts?.length, 1);
  });

  it('packs pending memwal_sync outbox jobs into portable segments and restores them on Device B without echo loops', async () => {
    const deviceA = new LocalChatDagEngine(new InMemoryChatDagDriver());
    const deviceB = new LocalChatDagEngine(new InMemoryChatDagDriver());
    const roomKey = '0xabc1230000000000000000000000000000000000000000000000000000000001';

    await deviceA.ingestMessages({
      roomKey,
      source: 'live',
      messages: [
        {
          id: 'm1',
          role: 'user',
          text: 'Create an NFT collection called Lagos Racers',
          createdAtMs: 1700000010000,
        },
        {
          id: 'm2',
          role: 'agent',
          text: 'Pick your collection artwork below.',
          createdAtMs: 1700000011000,
          nftArtStudio: {
            kind: 'nft_art_studio',
            collectionName: 'Lagos Racers',
            selectedStyle: 'voxel-art',
          },
        },
      ],
    });

    const batches = await deviceA.buildPendingMemWalSegments(roomKey);
    assert.equal(batches.length, 1);
    assert.equal(batches[0]!.segment.nodes.length, 2);
    assert.equal(batches[0]!.segment.edges.length, 1);

    // Ack on Device A
    await deviceA.ackMemWalSegmentBatch({
      roomKey,
      jobIds: batches[0]!.jobIds,
      segmentId: batches[0]!.segment.segmentId,
    });
    const remainingOnA = await deviceA.buildPendingMemWalSegments(roomKey);
    assert.equal(remainingOnA.length, 0);

    // Restore on Device B from MemWal portable segment
    const restoreRes = await deviceB.ingestPortableSegments({
      roomKey,
      segments: [batches[0]!.segment],
      source: 'memwal_restore',
      nextMemWalCursor: '2026-12-03T02:00:00.000Z',
    });
    assert.equal(restoreRes.insertedNodes, 2);
    assert.equal(restoreRes.insertedEdges, 1);

    // Crucial: restored MemWal segments on Device B must NOT re-enqueue memwal_sync outbox jobs!
    const echoSegmentsOnB = await deviceB.buildPendingMemWalSegments(roomKey);
    assert.equal(echoSegmentsOnB.length, 0);

    // Device B can immediately search & render the restored chat + nftArtStudio card locally
    const msgsB = await deviceB.reconstructRoomMessages(roomKey);
    assert.equal(msgsB.length, 2);
    assert.equal(msgsB[1]?.nftArtStudio?.collectionName, 'Lagos Racers');

    const searchB = await deviceB.searchIndex({
      roomKey,
      query: 'Lagos Racers',
      filter: 'all',
    });
    assert.equal(searchB.results.length, 2);
  });

  it('keeps newer today messages at the bottom even if older legacy nodes are ingested later with higher lamportClock', async () => {
    const engine = new LocalChatDagEngine(new InMemoryChatDagDriver());
    const roomKey = '0xabc1230000000000000000000000000000000000000000000000000000000099';

    // 1. Live messages from today (Dec 4)
    await engine.ingestMessages({
      roomKey,
      source: 'live',
      messages: [
        {
          id: 'today-1',
          role: 'user',
          text: 'Create chisom collection',
          createdAtMs: Date.parse('2026-12-04T14:25:00.000Z'),
        },
        {
          id: 'today-2',
          role: 'agent',
          text: 'Opened NFT Artwork Studio for chisom.',
          createdAtMs: Date.parse('2026-12-04T14:26:00.000Z'),
        },
      ],
    });

    // 2. Late-ingested older legacy message from Nov 29 gets a higher lamportClock
    await engine.ingestMessages({
      roomKey,
      source: 'legacy_seed',
      messages: [
        {
          role: 'user',
          text: '<noise>',
          createdAtMs: Date.parse('2026-11-29T01:29:36.938Z'),
        },
      ],
    });

    const reconstructed = await engine.reconstructRoomMessages(roomKey);
    assert.equal(reconstructed.length, 3);
    assert.equal(reconstructed[0]?.text, '<noise>');
    assert.equal(reconstructed[1]?.id, 'today-1');
    assert.equal(reconstructed[2]?.id, 'today-2');
  });

  it('strips synthetic migration-burst timestamps from legacy_rec_ records without touching real dated turns', async () => {
    const engine = new LocalChatDagEngine(new InMemoryChatDagDriver());
    const roomKey = '0xabc12300000000000000000000000000000000000000000000000000000000aa';
    const syntheticBase = Date.parse('2026-12-03T01:23:03.692Z');

    await engine.ingestPortableSegments({
      roomKey,
      source: 'daemon_mirror',
      segments: [
        {
          segmentId: 'seg_synthetic_burst',
          roomKey,
          minClock: 1,
          maxClock: 8,
          createdAtMs: syntheticBase,
          nodes: [
            // 4 synthetic undated legacy_rec_ messages stamped 10ms apart on Dec 3
            ...[0, 1, 2, 3].map((idx) => ({
              nodeId: `legacy_rec_000${idx}`,
              roomKey,
              nodeKind: idx % 2 === 0 ? ('user_prompt' as const) : ('agent_reply' as const),
              role: idx % 2 === 0 ? ('user' as const) : ('agent' as const),
              parentIds: [],
              lamportClock: idx + 1,
              createdAtMs: syntheticBase + idx * 10,
              displayTimestamp: '09:47 PM',
              contentText: `old undated turn ${idx}`,
              payload: {},
              contentHash: `hash_${idx}`,
              source: 'legacy_seed' as const,
            })),
            // Real Nov 29 legacy_rec_ turn
            {
              nodeId: 'legacy_rec_nov29',
              roomKey,
              nodeKind: 'user_prompt' as const,
              role: 'user' as const,
              parentIds: [],
              lamportClock: 5,
              createdAtMs: Date.parse('2026-11-29T10:00:00.000Z'),
              displayTimestamp: '11:00 AM',
              contentText: 'real nov 29 turn',
              payload: {},
              contentHash: 'hash_nov29',
              source: 'legacy_seed' as const,
            },
            // Real Dec 4 today turn
            {
              nodeId: 'today-uuid-1',
              roomKey,
              nodeKind: 'user_prompt' as const,
              role: 'user' as const,
              parentIds: [],
              lamportClock: 6,
              createdAtMs: Date.parse('2026-12-04T14:25:00.000Z'),
              displayTimestamp: 'Dec 4, 2026 · 3:25 PM',
              contentText: 'today turn',
              payload: {},
              contentHash: 'hash_today',
              source: 'live' as const,
            },
          ],
          edges: [],
        },
      ],
    });

    const reconstructed = await engine.reconstructRoomMessages(roomKey);
    assert.equal(reconstructed.length, 6);
    // Synthetic burst messages stay anchored at the beginning with createdAtMs omitted
    assert.equal(reconstructed[0]?.id, 'legacy_rec_0000');
    assert.equal(reconstructed[0]?.createdAtMs, undefined);
    assert.equal(reconstructed[3]?.id, 'legacy_rec_0003');
    assert.equal(reconstructed[3]?.createdAtMs, undefined);
    // Real Nov 29 turn keeps its real timestamp and precedes Today
    assert.equal(reconstructed[4]?.id, 'legacy_rec_nov29');
    assert.equal(reconstructed[4]?.createdAtMs, Date.parse('2026-11-29T10:00:00.000Z'));
    // Today stays strictly at the bottom
    assert.equal(reconstructed[5]?.id, 'today-uuid-1');
  });

  it('deleteRoom deletes only the targeted conversation thread without touching sibling threads', async () => {
    const engine = new LocalChatDagEngine(new InMemoryChatDagDriver());
    const mainRoom = '0xabc123';
    const threadRoom = '0xabc123::thread::conv_payroll';

    await engine.ingestMessages({
      roomKey: mainRoom,
      messages: [
        { id: 'm1', role: 'user', text: 'Main thread message', createdAtMs: 1000 },
      ],
    });
    await engine.ingestMessages({
      roomKey: threadRoom,
      messages: [
        { id: 't1', role: 'user', text: 'Payroll thread message', createdAtMs: 2000 },
      ],
    });

    await engine.deleteRoom(threadRoom);

    const remainingMain = await engine.reconstructRoomMessages(mainRoom);
    const remainingThread = await engine.reconstructRoomMessages(threadRoom);
    assert.equal(remainingMain.length, 1);
    assert.equal(remainingMain[0]?.text, 'Main thread message');
    assert.equal(remainingThread.length, 0);
  });

  it('requeueNodesMissingFromServer self-heals stranded local messages and converges to 0 once durably confirmed', async () => {
    const engine = new LocalChatDagEngine(new InMemoryChatDagDriver());
    const roomKey = '0xb88f77867ea50000000000000000000000000000000000000000000000000001';

    await engine.ingestMessages({
      roomKey,
      source: 'live',
      messages: [
        { id: 'u1', role: 'user', text: 'Check my SUI balance', createdAtMs: 1700000001000 },
        { id: 'a1', role: 'agent', text: 'You hold 11.2 SUI.', createdAtMs: 1700000002000 },
      ],
    });

    // Simulate earlier degraded MemWal push: local outbox was marked done with a segment ID
    // that never landed durably on the server
    const initialBatches = await engine.buildPendingMemWalSegments(roomKey);
    assert.equal(initialBatches.length, 1);
    await engine.ackMemWalSegmentBatch({
      roomKey,
      jobIds: initialBatches[0]!.jobIds,
      segmentId: 'degraded_lost_segment_id',
    });
    assert.equal((await engine.buildPendingMemWalSegments(roomKey)).length, 0);

    // Server reports 0 durable segments -> engine must re-enqueue stranded nodes!
    const requeued = await engine.requeueNodesMissingFromServer(roomKey, new Set());
    assert.equal(requeued, 2);

    const healedBatches = await engine.buildPendingMemWalSegments(roomKey);
    assert.equal(healedBatches.length, 1);
    const durableSegId = healedBatches[0]!.segment.segmentId;

    await engine.ackMemWalSegmentBatch({
      roomKey,
      jobIds: healedBatches[0]!.jobIds,
      segmentId: durableSegId,
      markDurableReconciled: true,
    });

    // Next reconcile sees durableSegId confirmed on server -> 0 re-queued (no infinite re-upload!)
    const requeuedAgain = await engine.requeueNodesMissingFromServer(
      roomKey,
      new Set([durableSegId])
    );
    assert.equal(requeuedAgain, 0);
  });

  it('migrateRoomAlias moves pre-hydration gmail room messages into canonical 0x room and queues sync', async () => {
    const engine = new LocalChatDagEngine(new InMemoryChatDagDriver());
    const gmailRoom = 'gmail:alice@example.com';
    const canonicalRoom = '0xabc12300000000000000000000000000000000000000000000000000000000ff';

    await engine.ingestMessages({
      roomKey: gmailRoom,
      source: 'live',
      messages: [
        { id: 'pre-1', role: 'user', text: 'Typed right after sign-in', createdAtMs: 1000 },
      ],
    });

    const migrated = await engine.migrateRoomAlias(gmailRoom, canonicalRoom);
    assert.equal(migrated.migratedNodes, 1);
    assert.equal((await engine.reconstructRoomMessages(gmailRoom)).length, 0);

    const canonicalMsgs = await engine.reconstructRoomMessages(canonicalRoom);
    assert.equal(canonicalMsgs.length, 1);
    assert.equal(canonicalMsgs[0]?.text, 'Typed right after sign-in');

    const pendingBatches = await engine.buildPendingMemWalSegments(canonicalRoom);
    assert.equal(pendingBatches.length, 1);
    assert.equal(pendingBatches[0]!.segment.roomKey, canonicalRoom);
  });

  it('generates a fresh segmentId when an existing turn is enriched with upgraded text or receipts', async () => {
    const deviceA = new LocalChatDagEngine(new InMemoryChatDagDriver());
    const deviceB = new LocalChatDagEngine(new InMemoryChatDagDriver());
    const roomKey = '0x1111000000000000000000000000000000000000000000000000000000000002';

    await deviceA.ingestMessages({
      roomKey,
      source: 'live',
      messages: [{ id: 'turn-a1', role: 'agent', text: 'Sending...', createdAtMs: 1000 }],
    });
    const b1 = await deviceA.buildPendingMemWalSegments(roomKey);
    assert.equal(b1.length, 1);
    await deviceA.ackMemWalSegmentBatch({
      roomKey,
      jobIds: b1[0]!.jobIds,
      segmentId: b1[0]!.segment.segmentId,
    });
    await deviceB.ingestPortableSegments({
      roomKey,
      segments: [b1[0]!.segment],
      source: 'memwal_restore',
    });

    // Live turn finishes with upgraded full text + receipt on the same nodeId
    await deviceA.ingestMessages({
      roomKey,
      source: 'live',
      messages: [
        {
          id: 'turn-a1',
          role: 'agent',
          text: 'Sent 5 SUI to @david successfully.',
          createdAtMs: 1000,
          receipts: [{ type: 'TRANSFER', title: 'Sent 5 SUI', transactions: [{ digest: 'TxDigest12345678901234567890123456789012345' }] }],
        },
      ],
    });
    const b2 = await deviceA.buildPendingMemWalSegments(roomKey);
    assert.equal(b2.length, 1);
    assert.notEqual(b2[0]!.segment.segmentId, b1[0]!.segment.segmentId);

    await deviceB.ingestPortableSegments({
      roomKey,
      segments: [b2[0]!.segment],
      source: 'memwal_restore',
    });
    const msgsB = await deviceB.reconstructRoomMessages(roomKey);
    assert.equal(msgsB.length, 1);
    assert.equal(msgsB[0]?.text, 'Sent 5 SUI to @david successfully.');
    assert.equal(msgsB[0]?.receipts?.length, 1);
  });

  it('enforces split-millisecond monotonic timestamps and deterministic user->agent ordering across synced devices', async () => {
    // 1. nextMonotonicChatTimestampMs guarantees strict +1ms split-millisecond increments even in the same ms
    const fixedNow = 1_796_500_000_000;
    const t1 = nextMonotonicChatTimestampMs(undefined, fixedNow);
    const t2 = nextMonotonicChatTimestampMs(t1, fixedNow);
    const t3 = nextMonotonicChatTimestampMs(t2, fixedNow);
    assert.ok(t2 >= t1 + 1);
    assert.ok(t3 >= t2 + 1);

    // 2. Same-millisecond `:a` vs `:u` pair NEVER inverts (user ALWAYS precedes agent even when `'a' < 'u'`)
    const deviceA = new LocalChatDagEngine(new InMemoryChatDagDriver());
    const deviceB = new LocalChatDagEngine(new InMemoryChatDagDriver());
    const roomKey = '0xorder00000000000000000000000000000000000000000000000000000000001';

    await deviceA.ingestMessages({
      roomKey,
      source: 'live',
      messages: [
        // Undated older legacy turns BEFORE dated turns must stay anchored before dated turns (never jump to Date.now()!)
        { role: 'user', text: 'Old undated question' },
        { role: 'agent', text: 'Old undated answer' },
        // Same-millisecond live voice turn pair
        { id: 'art_100:u', role: 'user', text: 'I want to mint an NFT', createdAtMs: 1_796_200_000_000 },
        { id: 'art_100:a', role: 'agent', text: 'Select a collection below.', createdAtMs: 1_796_200_000_000 },
        // Follow-up turn 1ms later
        { id: 'art_101:u', role: 'user', text: 'Check my balance', createdAtMs: 1_796_200_000_002 },
        { id: 'art_101:a', role: 'agent', text: 'You hold 11.2 SUI.', createdAtMs: 1_796_200_000_003 },
      ],
    });

    const batches = await deviceA.buildPendingMemWalSegments(roomKey);
    assert.ok(batches.length >= 1);

    // Device B receives segments out of order & even had an earlier skewed timestamp for art_100:a
    await deviceB.ingestMessages({
      roomKey,
      source: 'live',
      messages: [
        { id: 'art_100:a', role: 'agent', text: 'Select a collection below.', createdAtMs: 1_796_200_009_999 },
      ],
    });
    const resB = await deviceB.ingestPortableSegments({
      roomKey,
      segments: batches.map((b) => b.segment).reverse(),
      source: 'memwal_restore',
    });
    assert.ok(resB.updatedNodes >= 1, 'Device B must converge art_100:a to the earlier canonical timestamp');

    const orderedA = await deviceA.reconstructRoomMessages(roomKey);
    const orderedB = await deviceB.reconstructRoomMessages(roomKey);
    const expectedTexts = [
      'Old undated question',
      'Old undated answer',
      'I want to mint an NFT',
      'Select a collection below.',
      'Check my balance',
      'You hold 11.2 SUI.',
    ];
    assert.deepEqual(orderedA.map((m) => m.text), expectedTexts);
    assert.deepEqual(orderedB.map((m) => m.text), expectedTexts);
    for (let i = 1; i < orderedB.length; i += 1) {
      assert.ok(
        (orderedB[i]!.createdAtMs as number) > (orderedB[i - 1]!.createdAtMs as number),
        `Expected strictly increasing millisecond timestamps at index ${i}`
      );
    }
  });

  it('orders pending sync batches newest-first and skips already-synced remote nodes during reconciliation', async () => {
    const device = new LocalChatDagEngine(new InMemoryChatDagDriver());
    const roomKey = '0xreconcile00000000000000000000000000000000000000000000000000001';

    // 1. Ingest 65 local messages (exceeding MAX_NODES_PER_SEGMENT=50 -> splits into 2 batches)
    const msgs = Array.from({ length: 65 }, (_, i) => ({
      id: `m_${String(i + 1).padStart(3, '0')}`,
      role: i % 2 === 0 ? 'user' : 'agent',
      text: `Turn message #${i + 1}`,
      createdAtMs: 1_796_500_000_000 + i * 10,
    }));
    await device.ingestMessages({ roomKey, source: 'live', messages: msgs });
    const batches = await device.buildPendingMemWalSegments(roomKey);
    assert.ok(batches.length >= 2);
    // First batch emitted MUST contain the newest message (`m_065`), so mobile always pushes latest first!
    assert.ok(
      batches[0]!.segment.nodes.some((n) => n.nodeId === 'm_065'),
      'Expected newest batch first'
    );

    // 2. Ack all batches, then simulate a reconcile where m_001..m_064 are confirmed on server,
    //    and a brand-new remote node (`remote_001`) was restored from the server, while `m_065` is missing.
    for (const b of batches) {
      await device.ackMemWalSegmentBatch({
        roomKey,
        jobIds: b.jobIds,
        segmentId: b.segment.segmentId,
        markDurableReconciled: true,
      });
    }
    await device.ingestPortableSegments({
      roomKey,
      source: 'memwal_restore',
      segments: [
        {
          segmentId: 'seg_remote_only',
          roomKey,
          minClock: 99,
          maxClock: 99,
          createdAtMs: 1_796_500_999_000,
          nodes: [
            {
              nodeId: 'remote_001',
              roomKey,
              userAddress: null,
              userGmail: null,
              vaultId: null,
              nodeKind: 'user_prompt',
              role: 'user',
              parentIds: [],
              lamportClock: 99,
              createdAtMs: 1_796_500_999_000,
              displayTimestamp: null,
              contentText: 'From another device',
              payload: {},
              contentHash: 'hash_remote_001',
              source: 'memwal_restore',
              sessionId: null,
            },
          ],
          edges: [],
        },
      ],
    });

    const confirmedNodeIds = new Set(msgs.slice(0, 64).map((m) => m.id));
    const requeued = await device.requeueNodesMissingFromServer(
      roomKey,
      new Set(['seg_remote_only']),
      99,
      confirmedNodeIds
    );
    assert.equal(requeued, 1, 'Only the single unconfirmed local node m_065 should be requeued');
    const deltaBatches = await device.buildPendingMemWalSegments(roomKey);
    assert.equal(deltaBatches.length, 1);
    assert.deepEqual(
      deltaBatches[0]!.segment.nodes.map((n) => n.nodeId),
      ['m_065']
    );
  });

  it('decontaminateThreadRoom strips pre-creation main duplicates while keeping all genuine thread messages and main intact', async () => {
    const engine = new LocalChatDagEngine(new InMemoryChatDagDriver());
    const baseRoom = '0xabc123';
    const threadRoom = `${baseRoom}::thread::conv_new_thread`;
    const mainTs = 1_795_000_000_000;
    const threadCreatedAt = 1_796_000_000_000;

    // 1. Seed main room with historical messages
    await engine.ingestMessages({
      roomKey: baseRoom,
      source: 'live',
      messages: [
        { id: 'main_1', createdAtMs: mainTs, role: 'user', text: 'Old main prompt 1' },
        { id: 'main_2', createdAtMs: mainTs + 1000, role: 'agent', text: 'Old main reply 1' },
      ],
    });

    // 2. Simulate contaminated thread room containing both stolen pre-creation main copies AND its own genuine turn
    await engine.ingestMessages({
      roomKey: threadRoom,
      source: 'live',
      messages: [
        { id: 'main_1', createdAtMs: mainTs, role: 'user', text: 'Old main prompt 1' },
        { id: 'main_2', createdAtMs: mainTs + 1000, role: 'agent', text: 'Old main reply 1' },
        { id: 'new_1', createdAtMs: threadCreatedAt + 5000, role: 'user', text: 'I have $200 make $10 daily' },
        { id: 'new_2', createdAtMs: threadCreatedAt + 8000, role: 'agent', text: 'Autopilot ready.' },
      ],
    });

    const cleaned = await engine.decontaminateThreadRoom({
      baseRoomKey: baseRoom,
      threadRoomKey: threadRoom,
      threadCreatedAtMs: threadCreatedAt,
    });
    assert.equal(cleaned.removedNodes, 2);
    assert.equal(cleaned.remainingNodes, 2);

    const threadMsgs = await engine.reconstructRoomMessages(threadRoom);
    assert.deepEqual(
      threadMsgs.map((m) => m.id),
      ['new_1', 'new_2']
    );

    // Main room must remain 100% untouched
    const mainMsgs = await engine.reconstructRoomMessages(baseRoom);
    assert.deepEqual(
      mainMsgs.map((m) => m.id),
      ['main_1', 'main_2']
    );
  });

  it('replaces longer in-progress live checklist text with shorter finalized confirmation + receipts and blocks stale remote rollbacks', async () => {
    const engine = new LocalChatDagEngine(new InMemoryChatDagDriver());
    const roomKey = 'gmail:live@example.com';
    const ts = 1_798_200_000_000;

    const longInProgressText = [
      'Sending 1 XLM to @test2…',
      '✓ Funded 0.396501 USDC on SUI via ZK proof',
      '✓ Bridged 2.15 XLM to STELLAR via NEAR Intents',
      '✓ Activated your Stellar ZK Vault (0 Gas)',
      '✓ Funded your Stellar ZK Vault with 1 XLM (0 Gas)',
      '• Generating BN254 Groth16 ZK proof & sending 1 XLM to @test2 (CBZ3CE…YPDMAL) (0 Gas)…',
    ].join('\n');

    const shorterFinalText =
      'Sent 1 XLM to @test2 (CBZ3CE…YPDMAL) via your Stellar ZK Vault (0 gas).';

    // 1. Live progress update writes long multi-line checklist
    await engine.ingestMessages({
      roomKey,
      source: 'live',
      messages: [
        { id: 'u1', createdAtMs: ts, role: 'user', text: 'send 1 xlm to @test2' },
        { id: 'a1', createdAtMs: ts + 1000, role: 'agent', text: longInProgressText },
      ],
    });

    // 2. Final completion writes SHORTER confirmation text + receipts on the SAME nodeId
    await engine.ingestMessages({
      roomKey,
      source: 'live',
      messages: [
        { id: 'u1', createdAtMs: ts, role: 'user', text: 'send 1 xlm to @test2' },
        {
          id: 'a1',
          createdAtMs: ts + 1000,
          role: 'agent',
          text: shorterFinalText,
          receipts: [{ type: 'TRANSFER', title: 'Auto-Bridged & Sent 1 XLM', status: 'CONFIRMED' }],
        },
      ],
    });

    const afterComplete = await engine.reconstructRoomMessages(roomKey);
    const agentMsg = afterComplete.find((m) => m.id === 'a1');
    assert.equal(agentMsg?.text, shorterFinalText);
    assert.equal(agentMsg?.receipts?.length, 1);

    // 3. Stale remote segment with the longer in-progress text MUST NOT overwrite the finalized bubble
    await engine.ingestPortableSegments({
      roomKey,
      source: 'memwal_restore',
      segments: [
        {
          segmentId: 'seg_stale_progress',
          roomKey,
          nodes: [
            {
              nodeId: 'a1',
              role: 'agent',
              nodeKind: 'agent_reply',
              parentIds: ['u1'],
              lamportClock: 2,
              createdAtMs: ts + 1000,
              contentText: longInProgressText,
              payload: {},
            },
          ],
          edges: [],
        },
      ],
    });

    const afterStalePull = await engine.reconstructRoomMessages(roomKey);
    assert.equal(afterStalePull.find((m) => m.id === 'a1')?.text, shorterFinalText);
  });
});
