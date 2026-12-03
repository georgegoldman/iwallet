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
});
