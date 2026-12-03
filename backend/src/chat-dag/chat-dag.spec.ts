import assert from 'node:assert/strict';
import test from 'node:test';
import type { ExecutionReceipt } from '../agent/receipts.js';
import {
  buildReceiptSummary,
  buildSearchSnippet,
  extractSearchDocumentFromDagNode,
  isHashLikeQuery,
  resolveMatchedDetailLabel,
} from './chat-dag.extractor.js';
import { ChatEventStreamService } from './chat-event-stream.service.js';
import { ChatSearchIndexerService } from './chat-search-indexer.service.js';
import type {
  ChatDagEdge,
  ChatDagNode,
  ChatDagNodeNeighbors,
  ChatDagStorePort,
  ChatIngestQueueJob,
  ChatIngestQueuePort,
  ChatIngestQueueStats,
  ChatSearchCategoryCounts,
  ChatSearchDocument,
  ChatSearchFilter,
  ChatSearchHit,
  IngestDagNodeInput,
  IngestDagNodeResult,
} from './chat-dag.types.js';

/**
 * Deterministic in-memory harness implementing `ChatDagStorePort` + `ChatIngestQueuePort`
 * with real Lamport clock monotonicity, cycle checks, transactional outbox enqueue,
 * retry backoff, and dead-letter queue transitions.
 */
class InMemoryDagPipelineHarness implements ChatDagStorePort, ChatIngestQueuePort {
  nodes = new Map<string, ChatDagNode>();
  edges: ChatDagEdge[] = [];
  roomHeads = new Map<string, { heads: string[]; clock: number }>();
  queueRows: Array<
    ChatIngestQueueJob & {
      status: 'pending' | 'processing' | 'done' | 'dead_letter';
      lastError?: string | null;
    }
  > = [];
  indexDocs = new Map<string, ChatSearchDocument & { embedding?: number[] | null }>();
  failIndexForNodeId: string | null = null;
  private nextJobId = 1;

  async checkSchemaReady() {
    return { schemaReady: true };
  }

  async ingestNodeAtomic(input: IngestDagNodeInput): Promise<IngestDagNodeResult> {
    const room = input.roomKey.toLowerCase().trim();
    const headState = this.roomHeads.get(room) || { heads: [], clock: 0 };

    // Idempotent duplicate check by nodeId or (room, contentHash)
    for (const existing of this.nodes.values()) {
      if (
        existing.nodeId === input.nodeId ||
        (existing.roomKey === room && existing.contentHash === input.contentHash)
      ) {
        return {
          nodeId: existing.nodeId,
          lamportClock: existing.lamportClock,
          inserted: false,
          queued: false,
        };
      }
    }

    const candidateParents =
      input.parentIds && input.parentIds.length > 0 ? input.parentIds : headState.heads;
    const validParents: string[] = [];
    let maxParentClock = 0;
    for (const pid of candidateParents) {
      if (pid === input.nodeId) continue;
      const pNode = this.nodes.get(pid);
      if (pNode && pNode.roomKey === room) {
        if (!validParents.includes(pid)) validParents.push(pid);
        maxParentClock = Math.max(maxParentClock, pNode.lamportClock);
      }
    }

    const nextClock = Math.max(headState.clock + 1, maxParentClock + 1);
    const node: ChatDagNode = {
      nodeId: input.nodeId,
      roomKey: room,
      userAddress: input.userAddress || null,
      userGmail: input.userGmail || null,
      vaultId: input.vaultId || null,
      nodeKind: input.nodeKind,
      role: input.role,
      parentIds: validParents,
      lamportClock: nextClock,
      createdAtMs: input.createdAtMs,
      displayTimestamp: input.displayTimestamp || null,
      contentText: input.contentText,
      payload: input.payload || {},
      contentHash: input.contentHash,
      source: input.source,
      sessionId: input.sessionId || null,
    };

    this.nodes.set(node.nodeId, node);
    for (const pid of validParents) {
      this.edges.push({
        roomKey: room,
        parentId: pid,
        childId: node.nodeId,
        edgeKind: input.edgeKind || 'follows',
      });
    }

    const remainingHeads = headState.heads.filter((h) => !validParents.includes(h));
    remainingHeads.push(node.nodeId);
    this.roomHeads.set(room, { heads: remainingHeads, clock: nextClock });

    const eventId = input.eventId || `${node.nodeId}:index`;
    const alreadyQueued = this.queueRows.some((q) => q.eventId === eventId);
    if (!alreadyQueued) {
      this.queueRows.push({
        id: this.nextJobId++,
        eventId,
        roomKey: room,
        nodeId: node.nodeId,
        eventType: input.eventType || 'NODE_INDEX_UPSERT',
        payload: { lamportClock: nextClock },
        attempts: 0,
        maxAttempts: 3,
        status: 'pending',
      });
    }

    return {
      nodeId: node.nodeId,
      lamportClock: nextClock,
      inserted: true,
      queued: !alreadyQueued,
    };
  }

  async addEdge(edge: ChatDagEdge): Promise<void> {
    if (edge.parentId === edge.childId) return;
    this.edges.push(edge);
  }

  async getNodeWithNeighbors(roomKey: string, nodeId: string): Promise<ChatDagNodeNeighbors | null> {
    const map = await this.getNodesWithNeighborsBatch(roomKey, [nodeId]);
    return map.get(nodeId) || null;
  }

  async getNodesWithNeighborsBatch(
    roomKey: string,
    nodeIds: string[]
  ): Promise<Map<string, ChatDagNodeNeighbors>> {
    const room = roomKey.toLowerCase().trim();
    const out = new Map<string, ChatDagNodeNeighbors>();
    for (const id of nodeIds) {
      const node = this.nodes.get(id);
      if (!node || node.roomKey !== room) continue;
      const parentIds = new Set<string>(node.parentIds);
      const childIds = new Set<string>();
      for (const e of this.edges) {
        if (e.roomKey !== room) continue;
        if (e.childId === id) parentIds.add(e.parentId);
        if (e.parentId === id) childIds.add(e.childId);
      }
      const parents = Array.from(parentIds)
        .map((pid) => this.nodes.get(pid))
        .filter((n): n is ChatDagNode => Boolean(n));
      const children = Array.from(childIds)
        .map((cid) => this.nodes.get(cid))
        .filter((n): n is ChatDagNode => Boolean(n));
      out.set(id, { node, parents, children });
    }
    return out;
  }

  async findNodesByTxDigest(roomKey: string, txDigest: string): Promise<ChatDagNode[]> {
    const room = roomKey.toLowerCase().trim();
    const out: ChatDagNode[] = [];
    for (const doc of this.indexDocs.values()) {
      if (doc.roomKey === room && doc.txDigests.includes(txDigest)) {
        const node = this.nodes.get(doc.nodeId);
        if (node) out.push(node);
      }
    }
    return out;
  }

  async findNodeByPendingZkIntentId(roomKey: string, intentId: string): Promise<ChatDagNode | null> {
    const room = roomKey.toLowerCase().trim();
    for (const node of this.nodes.values()) {
      if (node.roomKey === room && node.payload?.pendingZkIntentId === intentId) {
        return node;
      }
    }
    return null;
  }

  async upsertSearchIndexDocument(
    doc: ChatSearchDocument,
    embedding?: number[] | null
  ): Promise<void> {
    if (this.failIndexForNodeId === doc.nodeId) {
      throw new Error('Simulated transient indexer write error');
    }
    const existing = this.indexDocs.get(doc.nodeId);
    this.indexDocs.set(doc.nodeId, {
      ...doc,
      embedding: embedding ?? existing?.embedding ?? null,
    });
  }

  async updateSearchIndexEmbedding(nodeId: string, embedding: number[]): Promise<void> {
    const existing = this.indexDocs.get(nodeId);
    if (existing) {
      existing.embedding = embedding;
    }
  }

  async searchIndex(_params: {
    roomKey: string;
    query: string;
    filter: ChatSearchFilter;
    queryEmbedding?: number[] | null;
    limit?: number;
    beforeClock?: number | null;
  }): Promise<ChatSearchHit[]> {
    return [];
  }

  async getCategoryCounts(_roomKey: string): Promise<ChatSearchCategoryCounts> {
    return { all: 0, transactions: 0, transfers: 0, swaps: 0, launches: 0, charts: 0 };
  }

  async getDagWindow(_params: any) {
    return {
      nodes: [],
      focusNodeId: null,
      hasOlder: false,
      hasNewer: false,
      oldestClock: null,
      newestClock: null,
    };
  }

  async getRoomCounts(roomKey: string) {
    const room = roomKey.toLowerCase().trim();
    const nodeCount = Array.from(this.nodes.values()).filter((n) => n.roomKey === room).length;
    const indexedCount = Array.from(this.indexDocs.values()).filter((d) => d.roomKey === room).length;
    return { nodeCount, indexedCount };
  }

  async claimBatch(_workerId: string, batchSize = 25): Promise<ChatIngestQueueJob[]> {
    const claimed: ChatIngestQueueJob[] = [];
    for (const row of this.queueRows) {
      if (claimed.length >= batchSize) break;
      if (row.status === 'pending') {
        row.status = 'processing';
        row.attempts += 1;
        claimed.push({
          id: row.id,
          eventId: row.eventId,
          roomKey: row.roomKey,
          nodeId: row.nodeId,
          eventType: row.eventType,
          payload: row.payload,
          attempts: row.attempts,
          maxAttempts: row.maxAttempts,
        });
      }
    }
    return claimed;
  }

  async ack(jobIds: number[]): Promise<void> {
    const set = new Set(jobIds);
    for (const row of this.queueRows) {
      if (set.has(row.id)) row.status = 'done';
    }
  }

  async nack(
    jobId: number,
    errorMessage: string,
    attempts: number,
    maxAttempts: number
  ): Promise<'retry' | 'dead_letter'> {
    const row = this.queueRows.find((r) => r.id === jobId);
    const exhausted = attempts >= maxAttempts;
    if (row) {
      row.status = exhausted ? 'dead_letter' : 'pending';
      row.lastError = errorMessage;
    }
    return exhausted ? 'dead_letter' : 'retry';
  }

  async getStats(roomKey?: string): Promise<ChatIngestQueueStats> {
    const rows = roomKey
      ? this.queueRows.filter((r) => r.roomKey === roomKey.toLowerCase())
      : this.queueRows;
    return {
      pending: rows.filter((r) => r.status === 'pending').length,
      processing: rows.filter((r) => r.status === 'processing').length,
      done: rows.filter((r) => r.status === 'done').length,
      deadLetter: rows.filter((r) => r.status === 'dead_letter').length,
    };
  }
}

const SAMPLE_TRANSFER_RECEIPT: ExecutionReceipt = {
  type: 'TRANSFER',
  title: 'iWallet ZK-SNARK Transfer Receipt — 15 USDC',
  subtitle: 'Sent to david.iwallet.sui (0x8ccf6fecdb03b838efb46d586940f426ad974d82a5e84a357a79bea4f04c1c1b)',
  status: 'CONFIRMED',
  timestamp: '02:15 PM',
  summarySteps: ['Verified BN254 Groth16 ZK proof', 'Transferred 15 USDC on Sui Testnet'],
  metrics: [
    { label: 'Amount', value: '15 USDC' },
    { label: 'Recipient', value: 'david.iwallet.sui' },
  ],
  transactions: [
    {
      label: 'ZK Transfer Tx',
      digest: '7xK9pQmR2vN8cW4zB1hT6yL5jF3dS9aE2kU8wX4mPq1A',
      suiscanUrl: 'https://suiscan.xyz/testnet/tx/7xK9pQmR2vN8cW4zB1hT6yL5jF3dS9aE2kU8wX4mPq1A',
    },
  ],
  objects: [
    {
      label: 'Recipient Vault',
      id: '0x8ccf6fecdb03b838efb46d586940f426ad974d82a5e84a357a79bea4f04c1c1b',
    },
  ],
};

test('Streaming -> Queue -> Indexer ingests causal Message DAG and enriches receipts with parent prompt context', async () => {
  const harness = new InMemoryDagPipelineHarness();
  const indexer = ChatSearchIndexerService.createForTest(harness, harness, {
    enableEmbeddings: false,
  });
  const stream = ChatEventStreamService.createForTest(harness, indexer);

  try {
    // 1. Stream an agent turn with a pending ZK intent
    const turnResults = await stream.emitAndWait({
      type: 'AGENT_TURN_CREATED',
      roomKey: '0xalice',
      userAddress: '0xalice',
      source: 'chat',
      userNodeId: 'u-dinner-1',
      agentNodeId: 'a-intent-1',
      userText: 'Send 15 USDC to @david for team dinner',
      agentText: 'Preparing ZK transfer of 15 USDC to david.iwallet.sui. Approve with your passkey.',
      pendingZkIntentId: 'intent-dinner-1',
      createdAtMs: 1_795_000_000_000,
    });

    assert.equal(turnResults.length, 2);
    assert.equal(turnResults[0]?.nodeId, 'u-dinner-1');
    assert.equal(turnResults[1]?.nodeId, 'a-intent-1');
    assert.ok(turnResults[1]!.lamportClock > turnResults[0]!.lamportClock);

    // 2. Stream confirmed ZK execution receipt -> links multi-parent DAG edges to both intent & user prompt
    const zkResults = await stream.emitAndWait({
      type: 'ZK_RECEIPT_CONFIRMED',
      roomKey: '0xalice',
      userAddress: '0xalice',
      intentId: 'intent-dinner-1',
      action: 'send_asset',
      summaryText: 'Executed send asset (15 USDC) autonomously via Groth16 ZK proof.',
      receipt: SAMPLE_TRANSFER_RECEIPT,
      createdAtMs: 1_795_000_005_000,
    });

    assert.equal(zkResults.length, 1);
    const receiptNodeId = zkResults[0]!.nodeId;
    const receiptNode = harness.nodes.get(receiptNodeId);
    assert.ok(receiptNode);
    assert.equal(receiptNode.nodeKind, 'tx_receipt');
    assert.ok(receiptNode.parentIds.includes('a-intent-1'));
    assert.ok(receiptNode.parentIds.includes('u-dinner-1'));
    assert.ok(receiptNode.lamportClock > turnResults[1]!.lamportClock);

    // 3. Drain durable queue via async indexer
    await indexer.drainUntilEmpty();

    const stats = await harness.getStats('0xalice');
    assert.equal(stats.pending, 0);
    assert.equal(stats.deadLetter, 0);
    assert.equal(stats.done, 3);

    // 4. Verify hidden tx digest, @david, 0x address, AND parent prompt ("dinner") are all indexed on the tx_receipt!
    const receiptDoc = harness.indexDocs.get(receiptNodeId);
    assert.ok(receiptDoc);
    assert.equal(receiptDoc.hasTransaction, true);
    assert.ok(receiptDoc.txTypes.includes('TRANSFER'));
    assert.ok(receiptDoc.txDigests.includes('7xK9pQmR2vN8cW4zB1hT6yL5jF3dS9aE2kU8wX4mPq1A'));
    assert.ok(receiptDoc.assets.includes('USDC'));
    assert.ok(receiptDoc.counterparties.includes('@david'));
    assert.ok(receiptDoc.causalContextText.toLowerCase().includes('dinner'));
    assert.ok(receiptDoc.trigramText.includes('7xk9pqmr'));
    assert.ok(receiptDoc.trigramText.includes('dinner'));

    // 5. Stream correlated on-chain Sui Vault event -> attaches correlates_tx edge to receiptNodeId
    const chainResults = await stream.emitAndWait({
      type: 'VAULT_CHAIN_EVENT_OBSERVED',
      roomKey: '0xalice',
      vaultId: '0xvault1',
      txDigest: '7xK9pQmR2vN8cW4zB1hT6yL5jF3dS9aE2kU8wX4mPq1A',
      kind: 'BAG_WITHDRAW',
      moveEventName: 'AgentExecutionEvent',
      symbol: 'USDC',
      amountFormatted: '15 USDC',
      counterparty: '0x8ccf6fecdb03b838efb46d586940f426ad974d82a5e84a357a79bea4f04c1c1b',
    });

    assert.equal(chainResults.length, 1);
    assert.ok(
      harness.edges.some(
        (e) =>
          e.parentId === receiptNodeId &&
          e.childId === chainResults[0]!.nodeId &&
          e.edgeKind === 'correlates_tx'
      )
    );
  } finally {
    stream.onModuleDestroy();
    indexer.onModuleDestroy();
  }
});

test('Stream deduplicates replayed events idempotently by content hash', async () => {
  const harness = new InMemoryDagPipelineHarness();
  const indexer = ChatSearchIndexerService.createForTest(harness, harness, {
    enableEmbeddings: false,
  });
  const stream = ChatEventStreamService.createForTest(harness, indexer);

  try {
    const first = await stream.emitAndWait({
      type: 'CLIENT_MESSAGES_SYNCED',
      roomKey: '0xbob',
      source: 'backfill',
      messages: [
        { id: 'm1', role: 'user', text: 'check my SUI balance', createdAtMs: 1000 },
        { id: 'm2', role: 'agent', text: 'You have 42.5 SUI staged.', createdAtMs: 2000 },
      ],
    });
    const replay = await stream.emitAndWait({
      type: 'CLIENT_MESSAGES_SYNCED',
      roomKey: '0xbob',
      source: 'backfill',
      messages: [
        { id: 'm1', role: 'user', text: 'check my SUI balance', createdAtMs: 1000 },
        { id: 'm2', role: 'agent', text: 'You have 42.5 SUI staged.', createdAtMs: 2000 },
      ],
    });

    assert.equal(first.filter((r) => r.inserted).length, 2);
    assert.equal(replay.filter((r) => r.inserted).length, 0);
    assert.equal(harness.nodes.size, 2);

    // ID-less legacy messages shifted in index across client_sync vs backfill must NOT mint duplicate legacy_* nodes
    const legacyFirst = await stream.emitAndWait({
      type: 'CLIENT_MESSAGES_SYNCED',
      roomKey: '0xbob-legacy',
      source: 'backfill',
      messages: [
        { role: 'user', text: '1 00 to 67.', timestamp: '01:31 PM' },
        { role: 'agent', text: 'Could you clarify?', timestamp: '01:31 PM' },
      ],
    });
    const legacyShifted = await stream.emitAndWait({
      type: 'CLIENT_MESSAGES_SYNCED',
      roomKey: '0xbob-legacy',
      source: 'client_sync',
      messages: [
        { role: 'user', text: 'Earlier message', timestamp: '01:20 PM' },
        { role: 'user', text: '1 00 to 67.', timestamp: '01:31 PM' },
        { role: 'agent', text: 'Could you clarify?', timestamp: '01:31 PM' },
      ],
    });
    assert.equal(legacyFirst.filter((r) => r.inserted).length, 2);
    assert.equal(legacyShifted.filter((r) => r.inserted).length, 1);
  } finally {
    stream.onModuleDestroy();
    indexer.onModuleDestroy();
  }
});

test('Queue retries failed indexer jobs and transitions exhausted jobs to dead_letter', async () => {
  const harness = new InMemoryDagPipelineHarness();
  const indexer = ChatSearchIndexerService.createForTest(harness, harness, {
    enableEmbeddings: false,
  });
  const stream = ChatEventStreamService.createForTest(harness, indexer);

  try {
    harness.failIndexForNodeId = 'fail-node-1';
    await stream.emitAndWait({
      type: 'CLIENT_MESSAGES_SYNCED',
      roomKey: '0xcarol',
      source: 'client_sync',
      messages: [{ id: 'fail-node-1', role: 'user', text: 'trigger retry', createdAtMs: 1000 }],
    });

    // maxAttempts = 3 in harness: attempts 1 & 2 retry, attempt 3 moves to dead_letter
    await indexer.drainOnce();
    assert.equal((await harness.getStats('0xcarol')).pending, 1);
    assert.equal((await harness.getStats('0xcarol')).deadLetter, 0);

    await indexer.drainOnce();
    assert.equal((await harness.getStats('0xcarol')).pending, 1);

    await indexer.drainOnce();
    const finalStats = await harness.getStats('0xcarol');
    assert.equal(finalStats.pending, 0);
    assert.equal(finalStats.deadLetter, 1);
  } finally {
    stream.onModuleDestroy();
    indexer.onModuleDestroy();
  }
});

test('Extractor helpers detect hash queries, build centered snippets, and label hidden matches', () => {
  assert.equal(isHashLikeQuery('0x8ccf6fec'), true);
  assert.equal(isHashLikeQuery('7xK9pQmR2vN8'), true);
  assert.equal(isHashLikeQuery('dinner payment to david'), false);

  const summary = buildReceiptSummary([SAMPLE_TRANSFER_RECEIPT]);
  assert.equal(summary?.badge, 'TRANSFER');
  assert.equal(summary?.tone, 'send');
  assert.equal(summary?.digest, '7xK9pQmR2vN8cW4zB1hT6yL5jF3dS9aE2kU8wX4mPq1A');

  const label = resolveMatchedDetailLabel({
    query: '7xK9pQmR',
    contentText: 'Executed send asset (15 USDC)',
    causalContextText: 'Send 15 USDC to @david for team dinner',
    txDigests: ['7xK9pQmR2vN8cW4zB1hT6yL5jF3dS9aE2kU8wX4mPq1A'],
    counterparties: ['@david'],
    receiptSummary: summary,
    matchKind: 'tx_digest',
  });
  assert.ok(label?.includes('Digest 7xK9pQ…Pq1A'));

  const longText = `${'A'.repeat(120)} transferred 15 USDC to @david for dinner ${'B'.repeat(120)}`;
  const snippet = buildSearchSnippet(longText, 'dinner', 80);
  assert.ok(snippet.includes('dinner'));
  assert.ok(snippet.length <= 84);

  const doc = extractSearchDocumentFromDagNode(
    {
      nodeId: 'n-tx',
      roomKey: '0xalice',
      userAddress: '0xalice',
      userGmail: null,
      vaultId: null,
      nodeKind: 'tx_receipt',
      role: 'agent',
      parentIds: [],
      lamportClock: 5,
      createdAtMs: 5000,
      displayTimestamp: '02:15 PM',
      contentText: 'Completed transfer.',
      payload: { receipts: [SAMPLE_TRANSFER_RECEIPT] },
      contentHash: 'h1',
      source: 'chat',
      sessionId: null,
    },
    { parents: [], children: [] }
  );
  assert.equal(doc.hasTransaction, true);
  assert.ok(doc.objectIds.includes('0x8ccf6fecdb03b838efb46d586940f426ad974d82a5e84a357a79bea4f04c1c1b'));
});
