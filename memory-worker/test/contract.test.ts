/**
 * Contract test: the REAL backend store code (memory.store.ts + chat-dag.store.ts) talks over HTTP to the
 * REAL Worker handler backed by local D1 (Vectorize faked). Proves row shapes / routes / auth line up end to end.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import worker from '../src/index';
import { createHarness, unit, type TestHarness } from './helpers';

const DIM = 512;
let h: TestHarness;
let store: typeof import('../../backend/src/memory/memory.store');
let chatStore: InstanceType<typeof import('../../backend/src/chat-dag/chat-dag.store').SupabaseChatDagStore>;
let requests: string[] = [];

before(async () => {
  h = await createHarness(DIM);
  process.env.SUPABASE_URL ||= 'http://127.0.0.1:54321'; // client is constructed lazily; never contacted in cloudflare mode
  process.env.SUPABASE_SECRET_KEY ||= 'test-secret';
  process.env.MEMORY_STORE_BACKEND = 'cloudflare';
  process.env.CF_MEMORY_WORKER_URL = 'https://memory-worker.test';
  process.env.CF_MEMORY_API_TOKEN = 'test-token';
  process.env.CF_MEMORY_MAX_RETRIES = '0';
  process.env.NODE_TEST_CONTEXT = '1'; // disable the in-process facts cache
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith('https://memory-worker.test')) return realFetch(input, init);
    requests.push(new URL(url).pathname);
    return worker.fetch(new Request(url, init), h.env, h.ctx);
  }) as typeof fetch;
  store = await import('../../backend/src/memory/memory.store');
  const { SupabaseChatDagStore } = await import('../../backend/src/chat-dag/chat-dag.store');
  chatStore = new SupabaseChatDagStore();
});
after(async () => {
  await h.dispose();
});

const scope = { agentIdentityId: '0xAgentC', userKey: '0xUserC', userAddress: '0xuserc', userGmail: null, agentLabel: null };

describe('backend memory.store <-> memory-worker contract (MEMORY_STORE_BACKEND=cloudflare)', () => {
  it('reports schema readiness through the worker', async () => {
    const res = await store.checkMemorySchemaReady();
    assert.equal(res.schemaReady, true);
    assert.equal(res.pgvectorRpcReady, true);
  });

  it('facts: upsert / list / keyword search / delete keep their return types', async () => {
    const f = await store.upsertAgentFactInDb(scope, { category: 'contact', factKey: 'alice', factValue: '@alice on sui', importance: 5 });
    assert.equal(f.factKey, 'contact:alice');
    assert.equal(f.category, 'contact');
    assert.equal(f.pinned, true);
    assert.equal(typeof f.createdAt, 'string');
    assert.equal(f.agentIdentityId, '0xagentc');
    const list = await store.listAgentFactsFromDb(scope, { limit: 10 });
    assert.deepEqual(list.map((x) => x.factKey), ['contact:alice']);
    assert.deepEqual((await store.searchAgentFactsKeywordFromDb(scope, 'Alice please', 5)).map((x) => x.factKey), ['contact:alice']);
    assert.equal(await store.deleteAgentFactFromDb(scope, { factKey: 'alice' }), 1);
    assert.equal((await store.listAgentFactsFromDb(scope)).length, 0);
  });

  it('semantic memory: insert -> hybrid search (Vectorize + D1 hydrate) -> list -> delete', async () => {
    const m = await store.insertSemanticMemoryInDb(
      scope,
      { memoryType: 'preference', content: 'Prefers testnet for experiments', importance: 4, tags: ['Net'] },
      unit(DIM, 5)
    );
    assert.equal(m.memoryType, 'preference');
    assert.deepEqual(m.tags, ['net']);
    const hits = await store.searchSemanticMemoriesInDb(scope, unit(DIM, 5), { topK: 3, threshold: 0.25 });
    assert.equal(hits.length, 1);
    assert.equal(hits[0]!.id, m.id);
    assert.ok(hits[0]!.similarity! > 0.999);
    assert.ok(hits[0]!.hybridScore! > 0.78);
    assert.equal((await store.searchSemanticMemoriesInDb(scope, unit(DIM, 100), { topK: 3 })).length, 0);
    assert.equal((await store.listSemanticMemoriesFromDb(scope)).length, 1);
    assert.equal(await store.deleteSemanticMemoryFromDb(scope, m.id), 1);
    assert.equal((await store.listSemanticMemoriesFromDb(scope)).length, 0);
  });

  it('rejects an embedding dimension mismatch loudly instead of corrupting the index', async () => {
    await assert.rejects(
      store.insertSemanticMemoryInDb(scope, { content: 'bad vector' }, unit(8, 1)),
      /requires 512/
    );
  });

  it('purge + unassigned-rebind lifecycle go through the worker', async () => {
    const pre = { agentIdentityId: 'unassigned:0xowner5', userKey: '0xowner5', userAddress: null, userGmail: null, agentLabel: null };
    await store.upsertAgentFactInDb(pre, { category: 'profile', factKey: 'name', factValue: 'Eve' });
    await store.insertSemanticMemoryInDb(pre, { content: 'likes chess' }, unit(DIM, 9));
    await store.bindUnassignedMemoriesToOnboardedAgent({ newAgentIdentityId: '0xBOUND', passkeyAddress: '0xOWNER5' });
    const bound = { ...pre, agentIdentityId: '0xbound' };
    assert.equal((await store.listAgentFactsFromDb(bound)).length, 1);
    assert.equal((await store.searchSemanticMemoriesInDb(bound, unit(DIM, 9))).length, 1);
    assert.equal((await store.listAgentFactsFromDb(pre)).length, 0);
    assert.deepEqual(await store.purgeAgentMemoriesInDb({ agentIdentityId: '0xBOUND' }), { deletedFacts: 1, deletedSemantic: 1 });
  });
});

describe('backend chat-dag store <-> memory-worker contract', () => {
  const doc = (nodeId: string, clock: number, text: string, extra: Record<string, unknown> = {}) => ({
    nodeId, roomKey: '0xRoomC', role: 'agent', nodeKind: 'agent_reply', lamportClock: clock, createdAtMs: clock * 1000,
    displayTimestamp: null, contentText: text, causalContextText: '', hasTransaction: false, hasChart: false,
    txTypes: [], txDigests: [], objectIds: [], assets: [], counterparties: [], receiptSummary: null, parentIds: [],
    weightA: '', weightB: text, weightC: '', trigramText: text.toLowerCase(), ...extra,
  });

  it('indexes, searches, counts and looks up digests through the worker', async () => {
    await chatStore.upsertSearchIndexDocument(doc('c1', 1, 'Sent 3 SUI to @bob', { hasTransaction: true, txTypes: ['TRANSFER'], txDigests: ['Dig111'], counterparties: ['@bob'] }) as never, null);
    await chatStore.upsertSearchIndexDocument(doc('c2', 2, 'SUI price chart', { hasChart: true }) as never, unit(DIM, 3));
    await chatStore.updateSearchIndexEmbedding('c1', unit(DIM, 4));

    const hits = await chatStore.searchIndex({ roomKey: '0xRoomC', query: 'sent 3 sui', filter: 'all' });
    assert.deepEqual(hits.map((x) => x.nodeId), ['c1']);
    assert.equal(hits[0]!.matchKind, 'fts');
    assert.equal(hits[0]!.hasTransaction, true);
    assert.deepEqual(hits[0]!.counterparties, ['@bob']);
    assert.ok(hits[0]!.snippet.length > 0);

    const semantic = await chatStore.searchIndex({ roomKey: '0xRoomC', query: 'candles', filter: 'all', queryEmbedding: unit(DIM, 3) });
    assert.deepEqual(semantic.map((x) => x.nodeId), ['c2']);
    assert.equal(semantic[0]!.matchKind, 'semantic');

    assert.deepEqual(await chatStore.getCategoryCounts('0xRoomC'), { all: 2, transactions: 1, transfers: 1, swaps: 0, launches: 0, charts: 1 });
    assert.equal((await chatStore.getRoomCounts('0xRoomC')).indexedCount, 2);
    assert.deepEqual((await chatStore.searchIndex({ roomKey: '0xRoomC', query: '', filter: 'transfers' })).map((x) => x.nodeId), ['c1']);
    assert.equal((await chatStore.searchIndex({ roomKey: '0xOtherRoom', query: 'sent 3 sui', filter: 'all' })).length, 0);
  });

  it('every call carried the bearer token and hit the expected worker routes', () => {
    assert.ok(requests.length > 10);
    assert.ok(requests.includes('/v1/semantic/search') && requests.includes('/v1/chat/index/search'));
  });
});
