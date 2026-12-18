import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import {
  chatInsertSql,
  chatVectorLine,
  dimensionReport,
  factInsertSql,
  memoryInsertSql,
  memoryVectorLine,
  parsePgVector,
  reconstructChatWeights,
  sliceVector,
  sqlLiteral,
} from '../../backend/scripts/lib/cf-migration-format.ts';
import { searchChat } from '../src/chat';
import { listFacts, listSemanticMemories, searchSemanticMemories } from '../src/memory';
import { chatVectorId, roomNamespace, tenantNamespace } from '../src/tenant';
import { createHarness, type TestHarness } from './helpers';

const DIM = 512;
let h: TestHarness;
before(async () => {
  h = await createHarness(DIM);
});
after(async () => {
  await h.dispose();
});

const pgVector = (axis: number, n = 1536) => {
  const v = new Array<number>(n).fill(0);
  v[axis] = 3;
  v[axis + 1] = 4; // |v| = 5 -> not unit length, like a raw column
  return `[${v.join(',')}]`;
};

describe('SQL literal escaping', () => {
  it('escapes quotes, strips NUL, keeps one physical line per statement', () => {
    assert.equal(sqlLiteral("it's"), "'it''s'");
    assert.equal(sqlLiteral(null), 'NULL');
    assert.equal(sqlLiteral(true), '1');
    assert.equal(sqlLiteral(12n), '12');
    assert.equal(sqlLiteral('a\u0000b'), "'ab'");
    assert.equal(sqlLiteral('l1\nl2\r'), "'l1' || char(10) || 'l2' || char(13) || ''");
    assert.ok(!factInsertSql({ id: 1, agent_identity_id: 'a', user_key: 'u', category: 'c', fact_key: 'k', fact_value: 'multi\nline', created_at: new Date() }).includes('\n'));
    assert.ok(!/\b(BEGIN|COMMIT)\b/i.test(factInsertSql({ id: 1, agent_identity_id: 'a', user_key: 'u', category: 'c', fact_key: 'k', fact_value: 'v', created_at: new Date() })));
  });
});

describe('vector slice + L2 normalization (1536 -> 512)', () => {
  it('slices to EMBEDDING_DIMENSIONS and re-normalizes to unit length', () => {
    const out = sliceVector(pgVector(10), DIM)!;
    assert.equal(out.length, DIM);
    assert.ok(Math.abs(Math.hypot(...out) - 1) < 1e-6);
    assert.ok(Math.abs(out[10]! - 0.6) < 1e-6 && Math.abs(out[11]! - 0.8) < 1e-6);
    // energy beyond index 512 is discarded, then renormalized
    const split = sliceVector(pgVector(511), DIM)!; // component 512 is cut off
    assert.ok(Math.abs(split[511]! - 1) < 1e-6);
    assert.equal(sliceVector('[1,2,3]', DIM), null);
    assert.deepEqual(parsePgVector('[0.5, -1,2]'), [0.5, -1, 2]);
  });
});

describe('end-to-end: generated SQL + NDJSON are accepted by the Worker (local D1)', () => {
  const created = new Date('2026-11-01T10:00:00Z');
  const factRow = { id: '7', agent_identity_id: '0xagent', user_key: '0xuser', user_address: '0xuser', user_gmail: null, category: 'contact', fact_key: 'contact:alice', fact_value: "Alice's \"wallet\"\nline2", confidence: 0.9, importance: 4, pinned: true, source: 'explicit_tool', metadata_json: { a: 1 }, created_at: created, updated_at: created };
  const memRow = { id: '11', agent_identity_id: '0xagent', user_key: '0xuser', user_address: null, user_gmail: null, memory_type: 'preference', content: 'prefers dark mode', summary: 'dark', tags: ['ui', 'theme'], importance: 5, content_hash: 'hash1', access_count: 2, last_accessed_at: created, metadata_json: {}, created_at: created, embedding_text: pgVector(0) };
  const chatRow = {
    node_id: 'n-1', room_key: '0xRoom', role: 'agent', node_kind: 'tx_receipt', lamport_clock: '5', created_at_ms: '5000', display_timestamp: null,
    content_text: 'Swapped 5 SUI for DEEP', causal_context_text: 'user asked to swap', has_transaction: true, has_chart: false,
    tx_types: ['SWAP'], tx_digests: ['DigestABC123'], object_ids: [], assets: ['SUI', 'DEEP'], counterparties: ['@david'],
    receipt_summary_json: { title: 'Swap SUI to DEEP', type: 'SWAP' }, parent_ids: [], trigram_text: 'DigestABC123 swap sui deep', indexed_at: created, embedding_text: pgVector(40),
  };

  it('imports facts / memories / chat rows idempotently and keeps ids', async () => {
    const sql = [factInsertSql(factRow), memoryInsertSql(memRow), await chatInsertSql(chatRow)].join('\n');
    await h.env.DB.exec(sql);
    await h.env.DB.exec(sql); // re-run: INSERT OR IGNORE / DO NOTHING -> no duplicates, no errors

    const scope = { agentIdentityId: '0xagent', userKey: '0xuser' };
    const facts = await listFacts(h.env, { scope });
    assert.equal(facts.length, 1);
    assert.equal(facts[0]!.id, 7);
    assert.equal(facts[0]!.fact_value, "Alice's \"wallet\"\nline2");
    assert.equal(facts[0]!.created_at, created.toISOString());
    assert.equal(facts[0]!.pinned, true);

    const mems = await listSemanticMemories(h.env, { scope });
    assert.equal(mems.length, 1);
    assert.equal(mems[0]!.id, 11);
    assert.deepEqual(mems[0]!.tags, ['ui', 'theme']);

    // post-import inserts continue after the migrated max id (AUTOINCREMENT sequence advanced)
    const next = await h.env.DB.prepare("INSERT INTO agent_user_facts (agent_identity_id, user_key, category, fact_key, fact_value) VALUES ('x','y','c','k','v') RETURNING id").first<{ id: number }>();
    assert.ok(next!.id > 7);

    // FTS5 rows were created by the AFTER INSERT trigger during import
    const hits = await searchChat(h.env, { roomKey: '0xroom', query: 'swapped 5 sui' });
    assert.deepEqual(hits.map((x) => x.node_id), ['n-1']);
    assert.equal(hits[0]!.has_transaction, true);
    assert.deepEqual(hits[0]!.counterparties, ['@david']);
    assert.equal((await searchChat(h.env, { roomKey: '0xroom', query: 'digestabc' }))[0]!.match_kind, 'tx_digest');
    const rebuilt = await h.env.DB.prepare("SELECT COUNT(*) c FROM chat_search_fts_docsize").first<{ c: number }>();
    assert.equal(rebuilt!.c, 1);
  });

  it('emits Vectorize NDJSON whose ids/namespaces/metadata match what the Worker reads', async () => {
    const memLine = JSON.parse((await memoryVectorLine(memRow, DIM))!);
    assert.equal(memLine.id, '11');
    assert.equal(memLine.namespace, await tenantNamespace('0xagent', '0xuser'));
    assert.equal(memLine.values.length, DIM);
    assert.deepEqual(memLine.metadata, { memory_type: 'preference', importance: 5, created_at_ms: created.getTime() });

    const chatLine = JSON.parse((await chatVectorLine(chatRow, DIM))!);
    assert.equal(chatLine.id, await chatVectorId('n-1'));
    assert.equal(chatLine.namespace, await roomNamespace('0xroom'));
    assert.equal(chatLine.metadata.node_id, 'n-1');
    assert.equal(await memoryVectorLine({ ...memRow, embedding_text: null }, DIM), null);

    // load the NDJSON into the fake indexes and query through the Worker: parity of namespace + metadata
    await h.memory.upsert([memLine]);
    await h.chat.upsert([chatLine]);
    const found = await searchSemanticMemories(h.env, h.ctx, {
      scope: { agentIdentityId: '0xagent', userKey: '0xuser' },
      queryEmbedding: memLine.values,
    });
    assert.deepEqual(found.map((r) => r.content), ['prefers dark mode']);
    assert.ok((found[0]!.similarity as number) > 0.999);
    const semantic = await searchChat(h.env, { roomKey: '0xroom', query: 'exchange tokens', queryEmbedding: chatLine.values });
    assert.deepEqual(semantic.map((r) => r.node_id), ['n-1']);
    assert.equal(semantic[0]!.match_kind, 'semantic');
  });

  it('reconstructs weighted FTS text from stored columns', () => {
    const w = reconstructChatWeights(chatRow);
    assert.ok(w.weightA.includes('DigestABC123') && w.weightA.includes('SWAP') && w.weightA.includes('@david') && w.weightA.includes('david') && w.weightA.includes('Swap SUI to DEEP'));
    assert.ok(w.weightB.includes('Swapped 5 SUI for DEEP'));
    assert.equal(w.weightC, 'user asked to swap');
  });
});

describe('dimension planning report', () => {
  it('multiplies vector counts by EMBEDDING_DIMENSIONS per index', () => {
    const counts = { facts: 10, memories: 1000, memoriesWithEmbedding: 1000, chat: 5000, chatWithEmbedding: 2000 };
    const r = dimensionReport(counts, 512);
    assert.equal(r.memoryDimensions, 512_000);
    assert.equal(r.chatDimensions, 1_024_000);
    assert.equal(r.totalDimensions, 1_536_000);
    assert.equal(r.totalDimensionsAt1536, 4_608_000);
  });
});
