import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import worker, { isAuthorized } from '../src/index';
import {
  chatCategoryCounts,
  chatIndexedCount,
  findChatNodesByDigest,
  searchChat,
  updateChatEmbedding,
  upsertChatDocument,
} from '../src/chat';
import {
  bindUnassignedMemories,
  deleteFact,
  deleteSemanticMemory,
  insertSemanticMemory,
  listFacts,
  listSemanticMemories,
  purgeMemories,
  searchFactsKeyword,
  searchSemanticMemories,
  upsertFact,
} from '../src/memory';
import { roomNamespace, tenantNamespace } from '../src/tenant';
import { createHarness, unit, type TestHarness } from './helpers';

const DIM = 4;
const A = { agentIdentityId: '0xAGENT1', userKey: '0xUSER1', userAddress: '0xuser1', userGmail: 'a@x.io' };
const B = { agentIdentityId: '0xagent2', userKey: '0xuser2' };
let h: TestHarness;

before(async () => {
  h = await createHarness(DIM);
});
after(async () => {
  await h.dispose();
});

const fact = (key: string, value: string, extra: Record<string, unknown> = {}) => ({
  category: 'contact',
  factKey: key,
  factValue: value,
  confidence: 1,
  importance: 3,
  pinned: true,
  source: 'explicit_tool',
  metadata: { k: 1 },
  ...extra,
});

describe('auth', () => {
  it('rejects every request without a matching bearer token with 401', async () => {
    const ctx = h.ctx;
    const bad: Array<Record<string, string>> = [{}, { authorization: 'Bearer wrong' }, { authorization: 'test-token' }, { authorization: 'Basic test-token' }];
    for (const headers of bad) {
      const res = await worker.fetch(new Request('https://w/v1/facts/list', { method: 'POST', body: '{}', headers }), h.env, ctx);
      assert.equal(res.status, 401);
    }
    const health = await worker.fetch(new Request('https://w/v1/health'), h.env, ctx);
    assert.equal(health.status, 401);
    const ok = await worker.fetch(new Request('https://w/v1/health', { headers: { authorization: 'Bearer test-token' } }), h.env, ctx);
    assert.equal(ok.status, 200);
  });

  it('fails closed when the secret is not configured', () => {
    assert.equal(isAuthorized(new Request('https://w', { headers: { authorization: 'Bearer ' } }), {}), false);
    assert.equal(isAuthorized(new Request('https://w', { headers: { authorization: 'Bearer x' } }), { MEMORY_API_TOKEN: '' }), false);
  });

  it('returns 400 for malformed scope/body and 404 for unknown routes', async () => {
    const hdr = { authorization: 'Bearer test-token' };
    const bad = await worker.fetch(new Request('https://w/v1/facts/list', { method: 'POST', body: '{}', headers: hdr }), h.env, h.ctx);
    assert.equal(bad.status, 400);
    const notJson = await worker.fetch(new Request('https://w/v1/facts/list', { method: 'POST', body: '{nope', headers: hdr }), h.env, h.ctx);
    assert.equal(notJson.status, 400);
    const nf = await worker.fetch(new Request('https://w/v1/nope', { method: 'POST', body: '{}', headers: hdr }), h.env, h.ctx);
    assert.equal(nf.status, 404);
  });
});

describe('facts (agent_user_facts)', () => {
  it('upserts idempotently on (agent, user, fact_key) and normalizes tenant keys', async () => {
    const one = await upsertFact(h.env, { scope: A, fact: fact('contact:alice', '@alice', { importance: 5 }) });
    const two = await upsertFact(h.env, { scope: A, fact: fact('contact:alice', '@alice2', { importance: 4, pinned: false }) });
    assert.equal(one.id, two.id);
    assert.equal(two.fact_value, '@alice2');
    assert.equal(two.pinned, false);
    assert.equal(two.agent_identity_id, '0xagent1');
    assert.equal(two.user_key, '0xuser1');
    assert.equal(typeof two.created_at, 'string');
    assert.deepEqual(two.metadata_json, { k: 1 });
  });

  it('lists ordered by importance desc then updated_at desc, with pinned/category filters', async () => {
    await upsertFact(h.env, { scope: A, fact: fact('contact:bob', '@bob', { importance: 5 }) });
    await upsertFact(h.env, { scope: A, fact: fact('preference:theme', 'dark', { category: 'preference', importance: 1 }) });
    const all = await listFacts(h.env, { scope: A });
    assert.deepEqual(all.map((f) => f.fact_key), ['contact:bob', 'contact:alice', 'preference:theme']);
    assert.deepEqual((await listFacts(h.env, { scope: A, category: 'preference' })).map((f) => f.fact_key), ['preference:theme']);
    assert.deepEqual((await listFacts(h.env, { scope: A, pinnedOnly: true })).map((f) => f.fact_key).sort(), ['contact:bob', 'preference:theme']);
    assert.equal((await listFacts(h.env, { scope: A, limit: 1 })).length, 1);
  });

  it('never leaks facts across tenants', async () => {
    await upsertFact(h.env, { scope: B, fact: fact('contact:alice', '@someone-else') });
    assert.equal((await listFacts(h.env, { scope: B })).length, 1);
    assert.equal((await listFacts(h.env, { scope: B }))[0]!.fact_value, '@someone-else');
    assert.equal((await searchFactsKeyword(h.env, { scope: B, terms: ['bob'] })).length, 0);
  });

  it('keyword search matches key/value/category case-insensitively and escapes LIKE wildcards', async () => {
    await upsertFact(h.env, { scope: A, fact: fact('goal:save', '100% of bonus_funds') });
    assert.deepEqual((await searchFactsKeyword(h.env, { scope: A, terms: ['BOB'] })).map((f) => f.fact_key), ['contact:bob']);
    assert.equal((await searchFactsKeyword(h.env, { scope: A, terms: ['100%'] })).length, 1);
    assert.equal((await searchFactsKeyword(h.env, { scope: A, terms: ['%'] })).length, 1); // literal % only
    assert.equal((await searchFactsKeyword(h.env, { scope: A, terms: ['nomatchzz'] })).length, 0);
  });

  it('deletes by id or by key (exact when it contains ":", suffix match otherwise) inside the tenant only', async () => {
    const created = await upsertFact(h.env, { scope: A, fact: fact('contact:carol', '@carol') });
    assert.equal((await deleteFact(h.env, { scope: B, id: created.id })).deleted, 0);
    assert.equal((await deleteFact(h.env, { scope: A, id: created.id })).deleted, 1);
    await upsertFact(h.env, { scope: A, fact: fact('contact:dave', '@dave') });
    assert.equal((await deleteFact(h.env, { scope: A, factKey: 'dave' })).deleted, 1);
    assert.equal((await deleteFact(h.env, { scope: A, factKey: 'nothing' })).deleted, 0);
    assert.equal((await deleteFact(h.env, { scope: A })).deleted, 0);
  });
});

describe('semantic memories (D1 metadata + Vectorize vectors)', () => {
  const mem = (content: string, hash: string, extra: Record<string, unknown> = {}) => ({
    memoryType: 'episodic',
    content,
    summary: content.slice(0, 20),
    tags: ['t1', 't2'],
    importance: 3,
    contentHash: hash,
    metadata: {},
    ...extra,
  });

  it('stores text in D1, a normalized vector in the tenant namespace, scoring metadata alongside', async () => {
    const row = await insertSemanticMemory(h.env, { scope: A, memory: mem('likes sui', 'h1', { importance: 5 }), embedding: unit(DIM, 0) });
    assert.equal(row.content, 'likes sui');
    assert.deepEqual(row.tags, ['t1', 't2']);
    const stored = h.memory.store.get(String(row.id))!;
    assert.equal(stored.namespace, await tenantNamespace('0xagent1', '0xuser1'));
    assert.equal(stored.metadata?.importance, 5);
    assert.equal(stored.metadata?.memory_type, 'episodic');
    assert.equal(typeof stored.metadata?.created_at_ms, 'number');
    assert.ok(Math.abs(stored.values.reduce((s, v) => s + v * v, 0) - 1) < 1e-9);
  });

  it('truncates longer embeddings (1536 -> index dims) and rejects shorter ones', async () => {
    const long = Array.from({ length: 1536 }, (_, i) => (i < DIM ? 1 : 0.5));
    const r = await insertSemanticMemory(h.env, { scope: A, memory: mem('long vec', 'h-long'), embedding: long });
    assert.equal(h.memory.store.get(String(r.id))!.values.length, DIM);
    await assert.rejects(
      insertSemanticMemory(h.env, { scope: A, memory: mem('short', 'h-short'), embedding: [1, 0] }),
      /requires 4/
    );
  });

  it('upserts on (agent, user, content_hash): same id, refreshed fields and vector', async () => {
    const a = await insertSemanticMemory(h.env, { scope: A, memory: mem('dup', 'h-dup', { importance: 2 }), embedding: unit(DIM, 1) });
    const b = await insertSemanticMemory(h.env, { scope: A, memory: mem('dup', 'h-dup', { importance: 4, summary: 'new' }), embedding: unit(DIM, 2) });
    assert.equal(a.id, b.id);
    assert.equal(b.importance, 4);
    assert.equal(b.summary, 'new');
    assert.deepEqual(h.memory.store.get(String(a.id))!.values, unit(DIM, 2));
    assert.equal(h.memory.store.get(String(a.id))!.metadata?.importance, 4);
  });

  it('ranks by hybrid score, applies the 0.25 threshold, hydrates D1 rows and scopes by tenant', async () => {
    await insertSemanticMemory(h.env, { scope: A, memory: mem('near strong', 'h-near', { importance: 5, memoryType: 'preference' }), embedding: unit(DIM, 3, 2, 0.2) });
    await insertSemanticMemory(h.env, { scope: A, memory: mem('exact twin', 'h-twin'), embedding: unit(DIM, 3) });
    await insertSemanticMemory(h.env, { scope: A, memory: mem('orthogonal', 'h-orth', { importance: 5 }), embedding: unit(DIM, 1) });
    await insertSemanticMemory(h.env, { scope: B, memory: mem('other tenant', 'h-b'), embedding: unit(DIM, 3) });
    const query = unit(DIM, 3);
    const res = await searchSemanticMemories(h.env, h.ctx, { scope: A, queryEmbedding: query, topK: 10 });
    assert.ok(res.length >= 2);
    assert.ok(res.every((r) => r.agent_identity_id === '0xagent1' && r.user_key === '0xuser1'));
    assert.ok(!res.some((r) => r.content === 'other tenant'));
    for (let i = 1; i < res.length; i += 1) assert.ok((res[i - 1]!.hybrid_score as number) >= (res[i]!.hybrid_score as number));
    assert.ok(res.every((r) => (r.similarity as number) >= 0.25));
    // 'near strong' (sim ~0.98, importance 5) outranks the exact twin (sim 1.0, importance 3): 0.904 > 0.864
    assert.deepEqual(res.map((r) => r.content).slice(0, 2), ['near strong', 'exact twin']);
    assert.ok(!res.some((r) => r.content === 'orthogonal')); // similarity 0 < 0.25 threshold, despite importance 5
    const typed = await searchSemanticMemories(h.env, h.ctx, { scope: A, queryEmbedding: query, memoryType: 'preference' });
    assert.deepEqual(typed.map((r) => r.content), ['near strong']);
    // memory_type metadata index missing in Vectorize => filtered query is empty => unfiltered fallback + post-filter
    h.memory.ignoreFilterSupport = true;
    const fallback = await searchSemanticMemories(h.env, h.ctx, { scope: A, queryEmbedding: query, memoryType: 'preference' });
    h.memory.ignoreFilterSupport = false;
    assert.deepEqual(fallback.map((r) => r.content), ['near strong']);
    await searchSemanticMemories(h.env, h.ctx, { scope: A, queryEmbedding: query, topK: 10 });
    const q = h.memory.queries.at(-1)!;
    assert.equal(q.topK, 50);
    assert.equal(q.returnMetadata, 'all');
    assert.equal(q.namespace, await tenantNamespace('0xagent1', '0xuser1'));
    await h.ctx.flush();
    const touched = await h.env.DB.prepare('SELECT COUNT(*) c FROM agent_semantic_memories WHERE last_accessed_at IS NOT NULL').first<{ c: number }>();
    assert.ok((touched?.c ?? 0) >= 1);
  });

  it('drops vectors whose D1 row no longer exists and honours the match count clamp', async () => {
    const r = await insertSemanticMemory(h.env, { scope: A, memory: mem('ghost', 'h-ghost'), embedding: unit(DIM, 0) });
    await h.env.DB.prepare('DELETE FROM agent_semantic_memories WHERE id = ?').bind(r.id).run();
    const res = await searchSemanticMemories(h.env, h.ctx, { scope: A, queryEmbedding: unit(DIM, 0), topK: 1 });
    assert.ok(!res.some((x) => x.id === r.id));
    assert.ok(res.length <= 1);
  });

  it('lists newest first and deletes row + vector (tenant scoped)', async () => {
    const list = await listSemanticMemories(h.env, { scope: A, limit: 100 });
    assert.ok(list.length > 3);
    for (let i = 1; i < list.length; i += 1) assert.ok((list[i - 1]!.created_at as string) >= (list[i]!.created_at as string));
    const target = list[0]!;
    assert.equal((await deleteSemanticMemory(h.env, { scope: B, id: target.id })).deleted, 0);
    assert.ok(h.memory.store.has(String(target.id)));
    assert.equal((await deleteSemanticMemory(h.env, { scope: A, id: target.id })).deleted, 1);
    assert.ok(!h.memory.store.has(String(target.id)));
  });
});

describe('lifecycle: purge + bind unassigned', () => {
  it('re-binds unassigned:* rows and moves their vectors into the new tenant namespace', async () => {
    const U = { agentIdentityId: 'unassigned:0xowner9', userKey: '0xowner9' };
    await upsertFact(h.env, { scope: U, fact: fact('profile:name', 'Zed', { category: 'profile' }) });
    const m = await insertSemanticMemory(h.env, {
      scope: U,
      memory: { memoryType: 'episodic', content: 'pre-onboarding note', summary: 's', tags: [], importance: 3, contentHash: 'h-un', metadata: {} },
      embedding: unit(DIM, 1),
    });
    const before = h.memory.store.get(String(m.id))!;
    assert.equal(before.namespace, await tenantNamespace('unassigned:0xowner9', '0xowner9'));

    const moved = await bindUnassignedMemories(h.env, { newAgentIdentityId: '0xNEWAGENT', passkeyAddress: '0xOWNER9', gmail: 'z@x.io' });
    assert.deepEqual(moved, { movedFacts: 1, movedSemantic: 1 });
    assert.equal((await listFacts(h.env, { scope: U })).length, 0);
    const NEW = { agentIdentityId: '0xnewagent', userKey: '0xowner9' };
    assert.equal((await listFacts(h.env, { scope: NEW }))[0]!.user_gmail, 'z@x.io');
    assert.equal(h.memory.store.get(String(m.id))!.namespace, await tenantNamespace('0xnewagent', '0xowner9'));
    const found = await searchSemanticMemories(h.env, h.ctx, { scope: NEW, queryEmbedding: unit(DIM, 1) });
    assert.deepEqual(found.map((r) => r.content), ['pre-onboarding note']);
    assert.equal((await bindUnassignedMemories(h.env, { newAgentIdentityId: 'nope', passkeyAddress: '0xowner9' })).movedFacts, 0);
  });

  it('purges by agent (optionally per user) including vectors', async () => {
    const P = { agentIdentityId: '0xpurge', userKey: '0xu1' };
    const P2 = { agentIdentityId: '0xpurge', userKey: '0xu2' };
    await upsertFact(h.env, { scope: P, fact: fact('goal:x', '1') });
    await upsertFact(h.env, { scope: P2, fact: fact('goal:x', '2') });
    const m1 = await insertSemanticMemory(h.env, { scope: P, memory: { memoryType: 'episodic', content: 'p1', tags: [], contentHash: 'pp1', importance: 3 }, embedding: unit(DIM, 0) });
    const m2 = await insertSemanticMemory(h.env, { scope: P2, memory: { memoryType: 'episodic', content: 'p2', tags: [], contentHash: 'pp2', importance: 3 }, embedding: unit(DIM, 0) });
    assert.deepEqual(await purgeMemories(h.env, { agentIdentityId: '0xPURGE', userKey: '0xu1' }), { deletedFacts: 1, deletedSemantic: 1 });
    assert.ok(!h.memory.store.has(String(m1.id)));
    assert.ok(h.memory.store.has(String(m2.id)));
    assert.deepEqual(await purgeMemories(h.env, { agentIdentityId: '0xpurge' }), { deletedFacts: 1, deletedSemantic: 1 });
    assert.deepEqual(await purgeMemories(h.env, { agentIdentityId: '' }), { deletedFacts: 0, deletedSemantic: 0 });
  });
});

describe('chat_search_index (D1 + FTS5 trigram)', () => {
  const ROOM = '0xRoom-A';
  const doc = (nodeId: string, over: Record<string, unknown> = {}) => ({
    nodeId,
    roomKey: ROOM,
    role: 'user',
    nodeKind: 'user_prompt',
    lamportClock: 1,
    createdAtMs: 1_000,
    displayTimestamp: null,
    contentText: '',
    causalContextText: '',
    hasTransaction: false,
    hasChart: false,
    txTypes: [],
    txDigests: [],
    objectIds: [],
    assets: [],
    counterparties: [],
    receiptSummary: null,
    parentIds: [],
    weightA: '',
    weightB: '',
    weightC: '',
    trigramText: '',
    ...over,
  });

  before(async () => {
    const mk = (id: string, clock: number, text: string, extra: Record<string, unknown> = {}) =>
      upsertChatDocument(h.env, {
        doc: doc(id, { lamportClock: clock, createdAtMs: clock * 1000, contentText: text, weightB: text, trigramText: text.toLowerCase(), ...extra }),
      });
    await mk('n-dinner', 1, 'send 10 USDC to david for dinner', { assets: ['USDC'], counterparties: ['@david'], weightA: 'USDC @david' });
    await mk('n-swap', 2, 'swap 5 SUI for DEEP', {
      hasTransaction: true,
      txTypes: ['SWAP'],
      txDigests: ['9XyZabcDEF123digest'],
      weightA: '9XyZabcDEF123digest SWAP SUI DEEP',
      trigramText: '9xyzabcdef123digest swap sui deep swap 5 sui for deep',
    });
    await mk('n-chart', 3, 'show SUI price chart', { hasChart: true });
    await mk('n-quote', 4, 'he said "hello world" to me');
    await upsertChatDocument(h.env, { doc: doc('n-other-room', { roomKey: '0xroom-b', contentText: 'send 10 USDC to david secret', weightB: 'send 10 USDC to david secret', trigramText: 'send 10 usdc to david secret' }) });
  });

  it('FTS5 trigram substring search is scoped to the room and ranks full-phrase hits first', async () => {
    const res = await searchChat(h.env, { roomKey: ROOM, query: 'usdc to david' });
    assert.deepEqual(res.map((r) => r.node_id), ['n-dinner']);
    assert.equal(res[0]!.match_kind, 'fts');
    assert.ok((res[0]!.rank_score as number) > 0);
    const multi = await searchChat(h.env, { roomKey: ROOM, query: 'david 10 usdc' }); // terms in a different order
    assert.deepEqual(multi.map((r) => r.node_id), ['n-dinner']);
    assert.ok(!(await searchChat(h.env, { roomKey: ROOM, query: 'secret' })).length);
    assert.equal((await searchChat(h.env, { roomKey: '0xroom-b', query: 'secret' })).length, 1);
  });

  it('keeps the index in sync through UPDATE and DELETE triggers', async () => {
    await upsertChatDocument(h.env, { doc: doc('n-dinner', { lamportClock: 1, createdAtMs: 1000, contentText: 'send 10 USDC to david for lunch', weightB: 'send 10 USDC to david for lunch', trigramText: 'send 10 usdc to david for lunch', weightA: 'USDC @david' }) });
    assert.equal((await searchChat(h.env, { roomKey: ROOM, query: 'for dinner' })).length, 0);
    assert.equal((await searchChat(h.env, { roomKey: ROOM, query: 'for lunch' })).length, 1);
    await h.env.DB.prepare("DELETE FROM chat_search_index WHERE node_id = 'n-dinner'").run();
    assert.equal((await searchChat(h.env, { roomKey: ROOM, query: 'for lunch' })).length, 0);
    await upsertChatDocument(h.env, { doc: doc('n-dinner', { lamportClock: 1, createdAtMs: 1000, contentText: 'send 10 USDC to david for dinner', weightB: 'send 10 USDC to david for dinner', trigramText: 'send 10 usdc to david for dinner', weightA: 'USDC @david' }) });
  });

  it('does not break on FTS5 metacharacters or embedded double quotes', async () => {
    const q1 = await searchChat(h.env, { roomKey: ROOM, query: '"hello world"' });
    assert.deepEqual(q1.map((r) => r.node_id), ['n-quote']);
    for (const evil of ['a" OR "b', '* AND NOT', 'NEAR(a b)', 'weight_a:foo', '"', 'x\'; DROP TABLE chat_search_index;--']) {
      await assert.doesNotReject(searchChat(h.env, { roomKey: ROOM, query: evil }));
    }
    assert.ok((await h.env.DB.prepare('SELECT COUNT(*) c FROM chat_search_index').first<{ c: number }>())!.c > 0);
  });

  it('falls back to a scoped LIKE for queries shorter than 3 characters', async () => {
    const res = await searchChat(h.env, { roomKey: ROOM, query: 'su' });
    assert.ok(res.length >= 2);
    assert.ok(res.every((r) => r.match_kind === 'trigram'));
    assert.ok(res.every((r) => ['n-swap', 'n-chart'].includes(r.node_id as string)));
    assert.equal((await searchChat(h.env, { roomKey: ROOM, query: '%' })).length, 0); // wildcard is literal
  });

  it('matches tx digests by prefix as an exact hit with top rank', async () => {
    const res = await searchChat(h.env, { roomKey: ROOM, query: '9xyzabc' });
    assert.equal(res[0]!.node_id, 'n-swap');
    assert.equal(res[0]!.match_kind, 'tx_digest');
    assert.ok((res[0]!.rank_score as number) >= 3);
    assert.deepEqual((await findChatNodesByDigest(h.env, { roomKey: ROOM, digest: '9XyZabcDEF123digest' })).nodeIds, ['n-swap']);
    assert.deepEqual((await findChatNodesByDigest(h.env, { roomKey: '0xroom-b', digest: '9XyZabcDEF123digest' })).nodeIds, []);
  });

  it('supports facet filters, before_clock paging and filter-only browse', async () => {
    const all = await searchChat(h.env, { roomKey: ROOM, query: '', filter: 'all', limit: 10 });
    assert.deepEqual(all.map((r) => r.node_id), ['n-quote', 'n-chart', 'n-swap', 'n-dinner']);
    assert.ok(all.every((r) => r.match_kind === 'filter' && r.rank_score === 1));
    assert.deepEqual((await searchChat(h.env, { roomKey: ROOM, query: '', filter: 'swaps' })).map((r) => r.node_id), ['n-swap']);
    assert.deepEqual((await searchChat(h.env, { roomKey: ROOM, query: '', filter: 'transactions' })).map((r) => r.node_id), ['n-swap']);
    assert.deepEqual((await searchChat(h.env, { roomKey: ROOM, query: '', filter: 'charts' })).map((r) => r.node_id), ['n-chart']);
    assert.deepEqual((await searchChat(h.env, { roomKey: ROOM, query: '', beforeClock: 3 })).map((r) => r.node_id), ['n-swap', 'n-dinner']);
    assert.deepEqual((await searchChat(h.env, { roomKey: ROOM, query: 'sui', filter: 'swaps' })).map((r) => r.node_id), ['n-swap']);
  });

  it('computes category counts and indexed counts per room', async () => {
    assert.deepEqual(await chatCategoryCounts(h.env, { roomKey: ROOM }), {
      all: 4, transactions: 1, transfers: 0, swaps: 1, launches: 0, charts: 1,
    });
    assert.equal((await chatIndexedCount(h.env, { roomKey: ROOM })).indexedCount, 4);
    assert.equal((await chatIndexedCount(h.env, { roomKey: '0xnothing' })).indexedCount, 0);
  });

  it('hybrid semantic retrieval via CHAT_VECTORS (room namespace) adds semantic-only hits', async () => {
    await updateChatEmbedding(h.env, { nodeId: 'n-chart', embedding: unit(DIM, 2) });
    const stored = [...h.chat.store.values()].find((v) => v.metadata?.node_id === 'n-chart')!;
    assert.equal(stored.namespace, await roomNamespace('0xroom-a'));
    assert.ok(stored.id.length <= 64);
    assert.equal((await updateChatEmbedding(h.env, { nodeId: 'does-not-exist', embedding: unit(DIM, 1) })).updated, false);

    const res = await searchChat(h.env, { roomKey: ROOM, query: 'candlestick graph', queryEmbedding: unit(DIM, 2) });
    assert.deepEqual(res.map((r) => r.node_id), ['n-chart']);
    assert.equal(res[0]!.match_kind, 'semantic');
    assert.ok(Math.abs((res[0]!.rank_score as number) - 0.9) < 1e-9);
    // another room's namespace never returns it
    assert.equal((await searchChat(h.env, { roomKey: '0xroom-b', query: 'candlestick graph', queryEmbedding: unit(DIM, 2) })).length, 0);
  });
});

describe('query plans use indexes (no full table scans on hot tables)', () => {
  const plan = async (sql: string, ...binds: unknown[]) => {
    const { results } = await h.env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...binds).all<{ detail: string }>();
    return results.map((r) => r.detail);
  };
  const assertNoTableScan = (details: string[], tables: string[]) => {
    for (const d of details) {
      for (const t of tables) {
        assert.ok(!new RegExp(`^SCAN (${t}|i|m|f)( |$)`).test(d) || /VIRTUAL TABLE/.test(d), `full scan: ${d}`);
      }
    }
    assert.ok(details.some((d) => /SEARCH/.test(d)), `expected SEARCH in ${details.join(' | ')}`);
  };

  it('facts: list / keyword / delete / purge', async () => {
    assertNoTableScan(await plan('SELECT * FROM agent_user_facts WHERE agent_identity_id=?1 AND user_key=?2 ORDER BY importance DESC, updated_at DESC LIMIT ?3', 'a', 'u', 10), ['agent_user_facts']);
    assertNoTableScan(await plan('SELECT * FROM agent_user_facts WHERE agent_identity_id=?1 AND user_key=?2 AND category=?3 ORDER BY importance DESC, updated_at DESC LIMIT ?4', 'a', 'u', 'c', 10), ['agent_user_facts']);
    assertNoTableScan(await plan("SELECT * FROM agent_user_facts WHERE agent_identity_id=?1 AND user_key=?2 AND (fact_key LIKE ?3 ESCAPE '\\' OR fact_value LIKE ?3 ESCAPE '\\')", 'a', 'u', '%x%'), ['agent_user_facts']);
    assertNoTableScan(await plan('DELETE FROM agent_user_facts WHERE agent_identity_id=?1 AND user_key=?2 AND fact_key=?3 RETURNING id', 'a', 'u', 'k'), ['agent_user_facts']);
    assertNoTableScan(await plan('DELETE FROM agent_user_facts WHERE agent_identity_id=?1 RETURNING id', 'a'), ['agent_user_facts']);
  });

  it('semantic memories: list / hydrate / purge / rebind', async () => {
    assertNoTableScan(await plan('SELECT id FROM agent_semantic_memories WHERE agent_identity_id=?1 AND user_key=?2 ORDER BY created_at DESC LIMIT ?3', 'a', 'u', 5), ['agent_semantic_memories']);
    assertNoTableScan(await plan('SELECT id FROM agent_semantic_memories WHERE agent_identity_id=? AND user_key=? AND id IN (?,?,?)', 'a', 'u', 1, 2, 3), ['agent_semantic_memories']);
    assertNoTableScan(await plan('DELETE FROM agent_semantic_memories WHERE agent_identity_id=?1 RETURNING id', 'a'), ['agent_semantic_memories']);
    assertNoTableScan(await plan('UPDATE agent_semantic_memories SET last_accessed_at=1 WHERE agent_identity_id=? AND user_key=? AND id IN (?,?)', 'a', 'u', 1, 2), ['agent_semantic_memories']);
  });

  it('chat search: browse / filter / exact hash / LIKE / FTS join / counts / digest', async () => {
    const T = ['chat_search_index'];
    assertNoTableScan(await plan('SELECT i.node_id FROM chat_search_index i WHERE i.room_key=? AND i.lamport_clock < ? AND 1=1 ORDER BY i.lamport_clock DESC, i.created_at_ms DESC LIMIT ?', 'r', 5, 10), T);
    assertNoTableScan(await plan('SELECT i.node_id FROM chat_search_index i WHERE i.room_key=? AND i.has_transaction = 1 ORDER BY i.lamport_clock DESC LIMIT ?', 'r', 10), T);
    assertNoTableScan(await plan("SELECT i.node_id FROM chat_search_index i WHERE i.room_key=? AND (EXISTS (SELECT 1 FROM json_each(i.tx_digests) d WHERE lower(d.value) LIKE ? ESCAPE '\\')) LIMIT ?", 'r', 'a%', 5), T);
    assertNoTableScan(await plan("SELECT i.node_id FROM chat_search_index i WHERE i.room_key=? AND i.trigram_text LIKE ? ESCAPE '\\' ORDER BY i.lamport_clock DESC LIMIT ?", 'r', '%a%', 5), T);
    assertNoTableScan(await plan('SELECT COUNT(*), SUM(i.has_chart) FROM chat_search_index i WHERE i.room_key=?1', 'r'), T);
    assertNoTableScan(await plan('SELECT node_id FROM chat_search_index WHERE node_id=?1', 'n'), T);
    const fts = await plan(
      `SELECT i.node_id, -bm25(chat_search_fts, 0.0, 10.0, 4.0, 2.0) AS bm FROM chat_search_fts
       JOIN chat_search_index i ON i.doc_id = chat_search_fts.rowid
       WHERE chat_search_fts MATCH ? AND i.room_key = ? ORDER BY bm DESC LIMIT ?`,
      'room_tag : "rzx" AND {weight_a weight_b weight_c} : "abc"', 'r', 5
    );
    assert.ok(fts.some((d) => /SCAN \w+ VIRTUAL TABLE INDEX 0:M/.test(d)), fts.join(' | '));
    assert.ok(fts.some((d) => /SEARCH i USING INTEGER PRIMARY KEY/.test(d)), fts.join(' | '));
    assert.ok(!fts.some((d) => /^SCAN i\b/.test(d)));
  });
});
