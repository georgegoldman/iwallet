import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import {
  decodeEncryptedDagSegmentEnvelope,
  encodeEncryptedDagSegmentEnvelope,
  MemWalChatSyncService,
  resolveScopedSegmentRoomKey,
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

  it('preserves multi-conversation ::thread::<id> roomKeys across push, encrypt/decrypt, and cross-device pull', async () => {
    const svc = MemWalChatSyncService.createForTest();
    const baseRoom = '0x8888000000000000000000000000000000000000000000000000000000005678';
    const canonicalThreadRoom = `${baseRoom}::thread::conv_payroll_01`;

    // Even if a client sends an un-canonicalized alias prefix (`gmail:...::thread::conv_payroll_01`),
    // resolveScopedSegmentRoomKey + pushSegments canonicalizes it cleanly to `${baseRoom}::thread::conv_payroll_01`.
    assert.equal(
      resolveScopedSegmentRoomKey(baseRoom, 'gmail:alice@gmail.com::thread::conv_payroll_01'),
      canonicalThreadRoom
    );

    const payloadKeyHex = crypto.randomBytes(32).toString('hex');
    const threadSeg: PortableChatDagSegment = {
      segmentId: 'seg_thread_payroll',
      roomKey: 'gmail:alice@gmail.com::thread::conv_payroll_01',
      minClock: 1,
      maxClock: 2,
      createdAtMs: 1700000020000,
      nodes: [
        { nodeId: 't1', roomKey: 'gmail:alice@gmail.com::thread::conv_payroll_01', role: 'user', contentText: 'Pay @david 2 SUI', lamportClock: 1 },
        { nodeId: 't2', roomKey: 'gmail:alice@gmail.com::thread::conv_payroll_01', role: 'agent', contentText: 'Sent 2 SUI to @david.', lamportClock: 2 },
      ],
      edges: [{ roomKey: 'gmail:alice@gmail.com::thread::conv_payroll_01', parentId: 't1', childId: 't2', edgeKind: 'replies_to' }],
    };

    const envelope = encodeEncryptedDagSegmentEnvelope(threadSeg, payloadKeyHex, baseRoom);
    const decoded = decodeEncryptedDagSegmentEnvelope(envelope, baseRoom, payloadKeyHex);
    assert.equal(decoded?.roomKey, canonicalThreadRoom);

    await svc.pushSegments({
      roomKey: baseRoom,
      userAddress: baseRoom,
      segments: [threadSeg],
    });

    const pullRes = await svc.pullSegments({
      roomKey: baseRoom,
      knownSegmentIds: [],
      includeInventory: true,
    });
    assert.equal(pullRes.canonicalRoomKey, baseRoom);
    assert.equal(pullRes.segments.length, 1);
    assert.equal(pullRes.segments[0]?.roomKey, canonicalThreadRoom);
    assert.equal(pullRes.segments[0]?.nodes[0]?.roomKey, canonicalThreadRoom);
    assert.ok(pullRes.durableSegmentIds.includes('seg_thread_payroll'));
  });

  it('syncs cleanly across devices via durable encrypted store even when MemWal relayer is degraded or rate-limited (429)', async () => {
    const svc = MemWalChatSyncService.createForTest({
      createMemWalClient: () => ({
        remember: async () => {
          throw new Error('Walrus Memory server error (429): Rate limit exceeded');
        },
        listMemories: async () => {
          throw new Error('Walrus Memory server error (429): Rate limit exceeded');
        },
        recall: async () => {
          throw new Error('Walrus Memory server error (429): Rate limit exceeded');
        },
      }),
    });

    const baseRoom = '0x7777000000000000000000000000000000000000000000000000000000009999';
    const seg: PortableChatDagSegment = {
      segmentId: 'seg_degraded_test',
      roomKey: baseRoom,
      minClock: 1,
      maxClock: 1,
      createdAtMs: 1700000050000,
      nodes: [
        { nodeId: 'd1', roomKey: baseRoom, role: 'user', contentText: 'Hello from laptop', lamportClock: 1 },
      ],
      edges: [],
    };

    const pushRes = await svc.pushSegments({
      roomKey: baseRoom,
      userAddress: baseRoom,
      segments: [seg],
    });
    assert.equal(pushRes.durable, true);
    assert.equal(pushRes.acceptedSegments.length, 1);
    assert.ok(pushRes.serverCursor?.startsWith('db:'));

    // Simulate backend restart by clearing ephemeral RAM staging — durable store must still serve Device B!
    (svc as any).ephemeralStagingByRoom.clear();

    const pullRes = await svc.pullSegments({
      roomKey: baseRoom,
      cursor: null,
      knownSegmentIds: [],
      includeInventory: true,
    });
    assert.equal(pullRes.provisioned, true);
    assert.equal(pullRes.segments.length, 1);
    assert.equal(pullRes.segments[0]?.segmentId, 'seg_degraded_test');
    assert.equal(pullRes.segments[0]?.nodes[0]?.contentText, 'Hello from laptop');
    assert.ok(pullRes.nextCursor?.startsWith('db:'));
    assert.deepEqual(pullRes.durableSegmentIds, ['seg_degraded_test']);
  });

  it('unifies segments pushed across multiple account aliases (gmail, vaultId, Passkey 0x) into one canonical account stream', async () => {
    const svc = MemWalChatSyncService.createForTest();
    const gmailRoom = 'gmail:alice@example.com';
    const passkeyRoom = '0x9999000000000000000000000000000000000000000000000000000000000099';

    // Device 1 (Google login before Passkey hydrated) pushed under gmail alias
    await svc.pushSegments({
      roomKey: gmailRoom,
      userGmail: 'alice@example.com',
      segments: [
        {
          segmentId: 'seg_from_phone_gmail',
          roomKey: `${gmailRoom}::thread::conv_mobile`,
          minClock: 1,
          maxClock: 2,
          createdAtMs: 1_796_300_000_000,
          nodes: [
            { nodeId: 'p1', roomKey: `${gmailRoom}::thread::conv_mobile`, role: 'user', contentText: 'Hello from phone', lamportClock: 1, createdAtMs: 1_796_300_000_000 },
            { nodeId: 'p2', roomKey: `${gmailRoom}::thread::conv_mobile`, role: 'agent', contentText: 'Hi on phone!', lamportClock: 2, createdAtMs: 1_796_300_000_001 },
          ],
          edges: [],
        },
      ],
    });

    // Device 2 (Desktop with Passkey) pushed under canonical 0x room
    await svc.pushSegments({
      roomKey: passkeyRoom,
      userAddress: passkeyRoom,
      userGmail: 'alice@example.com',
      segments: [
        {
          segmentId: 'seg_from_desktop_0x',
          roomKey: passkeyRoom,
          minClock: 1,
          maxClock: 2,
          createdAtMs: 1_796_300_005_000,
          nodes: [
            { nodeId: 'd1', roomKey: passkeyRoom, role: 'user', contentText: 'Hello from desktop', lamportClock: 1, createdAtMs: 1_796_300_005_000 },
            { nodeId: 'd2', roomKey: passkeyRoom, role: 'agent', contentText: 'Hi on desktop!', lamportClock: 2, createdAtMs: 1_796_300_005_001 },
          ],
          edges: [],
        },
      ],
    });

    // Clear RAM staging to verify durable cross-alias retrieval
    (svc as any).ephemeralStagingByRoom.clear();

    // Device 3 signs into the same account -> pulls ALL segments normalized to canonical passkeyRoom!
    const pulled = await svc.pullSegments({
      roomKey: passkeyRoom,
      aliasRoomKeys: [passkeyRoom, gmailRoom],
      cursor: null,
      knownSegmentIds: [],
      includeInventory: true,
    });
    assert.equal(pulled.segments.length, 2);
    const byId = new Map(pulled.segments.map((s) => [s.segmentId, s]));
    assert.equal(byId.get('seg_from_phone_gmail')?.roomKey, `${passkeyRoom}::thread::conv_mobile`);
    assert.equal(byId.get('seg_from_desktop_0x')?.roomKey, passkeyRoom);
  });
});
