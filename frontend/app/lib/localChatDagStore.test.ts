import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  InMemoryChatDagDriver,
  LocalChatDagEngine,
  resolveLocalRoomKey,
} from './localChatDagStore';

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
});
