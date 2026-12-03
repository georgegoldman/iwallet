import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import {
  decodeEncryptedDagSegmentEnvelope,
  encodeEncryptedDagSegmentEnvelope,
  MemWalChatSyncService,
  type PortableChatDagSegment,
} from './memwal-chat-sync.service.js';

describe('MemWalChatSyncService (silent cross-device Chat DAG sync over @mysten-incubation/memwal)', () => {
  it('compresses and AES-256-GCM encrypts DAG segments and rejects cross-room tampering', () => {
    const payloadKeyHex = crypto.randomBytes(32).toString('hex');
    const roomKey = '0xc85c90080ea3eccc713304952ba152bd802f70ba5e4cd95201205a91bf4a2668';
    const segment: PortableChatDagSegment = {
      segmentId: 'seg_001',
      roomKey,
      minClock: 1,
      maxClock: 2,
      createdAtMs: 1700000000000,
      nodes: [
        {
          nodeId: 'n1',
          roomKey,
          role: 'user',
          nodeKind: 'user_prompt',
          lamportClock: 1,
          createdAtMs: 1700000000000,
          contentText: 'Secret portfolio transfer instruction',
          payload: {},
        },
      ],
      edges: [],
    };

    const envelope = encodeEncryptedDagSegmentEnvelope(segment, payloadKeyHex);
    assert.ok(envelope.startsWith('IWALLET_CHAT_DAG_SEGMENT_V1 sid=seg_001'));
    // Plaintext chat text must NEVER appear in the MemWal wire envelope
    assert.equal(envelope.includes('Secret portfolio transfer'), false);

    const decoded = decodeEncryptedDagSegmentEnvelope(envelope, roomKey, payloadKeyHex);
    assert.ok(decoded);
    assert.equal(decoded?.nodes.length, 1);
    assert.equal(decoded?.nodes[0]?.contentText, 'Secret portfolio transfer instruction');

    // Wrong roomKey AAD must fail authentication
    assert.throws(() => {
      decodeEncryptedDagSegmentEnvelope(envelope, '0xdeadbeef', payloadKeyHex);
    });
  });

  it('pushes DAG segments from Device A to MemWal and restores them silently on Device B', async () => {
    const svc = MemWalChatSyncService.createForTest();
    const roomKey = '0x9999000000000000000000000000000000000000000000000000000000001234';

    // Before first push, pull returns provisioned: false with zero errors
    const initialPull = await svc.pullSegments({ roomKey });
    assert.equal(initialPull.provisioned, false);
    assert.equal(initialPull.segments.length, 0);

    const seg1: PortableChatDagSegment = {
      segmentId: 'seg_alpha',
      roomKey,
      minClock: 1,
      maxClock: 2,
      createdAtMs: 1700000001000,
      nodes: [
        { nodeId: 'u1', roomKey, role: 'user', contentText: 'Swap 5 SUI to USDC', lamportClock: 1 },
        { nodeId: 'a1', roomKey, role: 'agent', contentText: 'Swapped 5 SUI to 16.2 USDC', lamportClock: 2 },
      ],
      edges: [{ roomKey, parentId: 'u1', childId: 'a1', edgeKind: 'replies_to' }],
    };

    const pushRes = await svc.pushSegments({
      roomKey,
      userAddress: roomKey,
      segments: [seg1],
    });
    assert.equal(pushRes.acceptedSegments.length, 1);
    assert.ok(pushRes.accountId.startsWith('0x'));

    // Device B pulls with empty knownSegmentIds -> receives decrypted segment
    const deviceBPull = await svc.pullSegments({
      roomKey,
      knownSegmentIds: [],
    });
    assert.equal(deviceBPull.provisioned, true);
    assert.equal(deviceBPull.segments.length, 1);
    assert.equal(deviceBPull.segments[0]?.segmentId, 'seg_alpha');
    assert.equal(deviceBPull.segments[0]?.nodes.length, 2);

    // Subsequent pull from Device B passing knownSegmentIds -> 0 duplicate segments
    const secondPull = await svc.pullSegments({
      roomKey,
      knownSegmentIds: ['seg_alpha'],
    });
    assert.equal(secondPull.segments.length, 0);
  });
});
