import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { buildChatMatchExpression, escapeLike, quoteFtsPhrase, usesFts } from '../src/fts';
import {
  clampMatchCount,
  hybridMemoryScore,
  rankMemoryCandidates,
  type MemoryCandidate,
} from '../src/scoring';
import { chatVectorId, memoryVectorId, roomNamespace, roomTag, sha256Hex, tenantNamespace } from '../src/tenant';
import { l2Normalize, parseDimensions, toIndexVector } from '../src/vector';
// Parity target: the pre-existing Node implementation of the SQL RPC formula.
import { computeHybridMemoryScore } from '../../backend/src/memory/embedding.service';

describe('tenant namespaces', () => {
  it('uses first 32 hex chars of SHA-256("agent:user"), lowercased + trimmed', async () => {
    const expected = createHash('sha256').update('0xabc:0xdef', 'utf8').digest('hex').slice(0, 32);
    assert.equal(await tenantNamespace('0xABC', ' 0xDEF '), expected);
    assert.equal(expected.length, 32);
    assert.ok(new TextEncoder().encode(expected).length <= 64);
  });

  it('is deterministic, tenant-specific and order-sensitive', async () => {
    const a = await tenantNamespace('agent1', 'user1');
    assert.equal(a, await tenantNamespace('agent1', 'user1'));
    assert.notEqual(a, await tenantNamespace('agent1', 'user2'));
    assert.notEqual(a, await tenantNamespace('user1', 'agent1'));
  });

  it('keeps every Vectorize id / namespace within 64 bytes even for 96-char chat node ids', async () => {
    const longNode = `vaultevt_${'x'.repeat(200)}`.slice(0, 96);
    assert.ok((await chatVectorId(longNode)).length <= 64);
    assert.equal((await roomNamespace('0xroom')).length, 32);
    assert.ok((await roomTag('0xroom')).length <= 64);
    assert.equal(memoryVectorId(42), '42');
    assert.equal(await sha256Hex('abc'), createHash('sha256').update('abc').digest('hex'));
  });
});

describe('match_agent_semantic_memories score parity', () => {
  const now = Date.UTC(2026, 11, 18, 12, 0, 0);

  it('equals the SQL formula 0.78*sim + 0.14*imp/5 + 0.08/(1+age/604800)', () => {
    const created = now - 3 * 24 * 3600 * 1000; // 3 days old
    const sim = 0.61;
    const sql =
      sim * 0.78 + (4 / 5.0) * 0.14 + (1.0 / (1.0 + (3 * 86400) / 604800.0)) * 0.08;
    const ours = hybridMemoryScore({ similarity: sim, importance: 4, createdAtMs: created, nowMs: now });
    assert.ok(Math.abs(ours - sql) < 1e-12);
    const legacy = computeHybridMemoryScore({
      similarity: sim,
      importance: 4,
      createdAtIso: new Date(created).toISOString(),
      nowMs: now,
    });
    assert.ok(Math.abs(ours - legacy) < 1e-12);
  });

  it('clamps importance to [1,5] like least(greatest(importance,1),5)', () => {
    const base = { similarity: 0.5, createdAtMs: now, nowMs: now };
    assert.equal(hybridMemoryScore({ ...base, importance: 99 }), hybridMemoryScore({ ...base, importance: 5 }));
    assert.equal(hybridMemoryScore({ ...base, importance: -3 }), hybridMemoryScore({ ...base, importance: 1 }));
  });

  it('filters by threshold on raw similarity, ranks by hybrid score and clamps the limit to 1..25', () => {
    const mk = (id: number, similarity: number, importance: number, ageDays: number, memoryType = 'episodic'): MemoryCandidate => ({
      id,
      similarity,
      importance,
      createdAtMs: now - ageDays * 86_400_000,
      memoryType,
    });
    const ranked = rankMemoryCandidates(
      [mk(1, 0.9, 1, 365), mk(2, 0.7, 5, 0), mk(3, 0.24, 5, 0), mk(4, 0.3, 3, 1, 'strategy')],
      { nowMs: now, limit: 10 }
    );
    assert.deepEqual(ranked.map((r) => r.id).sort(), [1, 2, 4]); // id 3 below 0.25 threshold
    for (let i = 1; i < ranked.length; i += 1) assert.ok(ranked[i - 1]!.hybridScore >= ranked[i]!.hybridScore);
    assert.deepEqual(
      rankMemoryCandidates([mk(1, 0.9, 1, 1), mk(4, 0.3, 3, 1, 'strategy')], { nowMs: now, memoryType: 'strategy' }).map((r) => r.id),
      [4]
    );
    assert.equal(clampMatchCount(0), 1);
    assert.equal(clampMatchCount(1000), 25);
    assert.equal(clampMatchCount(undefined), 6);
    const many = Array.from({ length: 40 }, (_, i) => mk(i + 1, 0.9, 3, i));
    assert.equal(rankMemoryCandidates(many, { nowMs: now, limit: 99 }).length, 25);
  });

  it('breaks exact score ties deterministically (newer, then higher id)', () => {
    const c = (id: number): MemoryCandidate => ({ id, similarity: 0.5, importance: 3, createdAtMs: now, memoryType: 'episodic' });
    assert.deepEqual(rankMemoryCandidates([c(1), c(3), c(2)], { nowMs: now }).map((r) => r.id), [3, 2, 1]);
  });
});

describe('vector slice + L2 normalization (Matryoshka 1536 -> 512)', () => {
  it('truncates to the first 512 floats and re-normalizes to unit length', () => {
    const full = Array.from({ length: 1536 }, (_, i) => Math.sin(i) + 0.1);
    const out = toIndexVector(full, 512);
    assert.equal(out.length, 512);
    const norm = Math.sqrt(out.reduce((s, v) => s + v * v, 0));
    assert.ok(Math.abs(norm - 1) < 1e-9);
    // direction preserved: proportional to the truncated prefix
    const prefixNorm = Math.sqrt(full.slice(0, 512).reduce((s, v) => s + v * v, 0));
    assert.ok(Math.abs(out[7]! - full[7]! / prefixNorm) < 1e-12);
  });

  it('rejects vectors shorter than the index and handles zero / non-finite input', () => {
    assert.throws(() => toIndexVector(new Array(100).fill(1), 512), /requires 512/);
    assert.deepEqual(l2Normalize([0, 0, 0]), [0, 0, 0]);
    assert.deepEqual(l2Normalize([3, 4]).map((v) => Number(v.toFixed(6))), [0.6, 0.8]);
    assert.deepEqual(l2Normalize([Number.NaN, 2]), [0, 1]);
  });

  it('parses EMBEDDING_DIMENSIONS with a 512 default', () => {
    assert.equal(parseDimensions(undefined), 512);
    assert.equal(parseDimensions('1536'), 1536);
    assert.equal(parseDimensions('abc'), 512);
    assert.equal(parseDimensions('-5'), 512);
  });
});

describe('FTS5 quoting + short-query fallback', () => {
  it('quotes phrases and doubles embedded double quotes', () => {
    assert.equal(quoteFtsPhrase('hello'), '"hello"');
    assert.equal(quoteFtsPhrase('say "hi"'), '"say ""hi"""');
    assert.equal(quoteFtsPhrase('a" OR "b'), '"a"" OR ""b"');
  });

  it('only uses FTS for queries of >= 3 characters', () => {
    assert.equal(usesFts('ab'), false);
    assert.equal(usesFts(' ab '), false);
    assert.equal(usesFts('abc'), true);
    assert.equal(buildChatMatchExpression('rzTAG', 'ab'), null);
  });

  it('builds a room-scoped MATCH with an AND-of-terms alternative for multi-word queries', () => {
    assert.equal(
      buildChatMatchExpression('rzTAG', 'usdc'),
      'room_tag : "rzTAG" AND {weight_a weight_b weight_c} : "usdc"'
    );
    assert.equal(
      buildChatMatchExpression('rzTAG', 'send USDC to david'),
      'room_tag : "rzTAG" AND {weight_a weight_b weight_c} : ("send USDC to david" OR ("send" AND "usdc" AND "david"))'
    );
    assert.ok(buildChatMatchExpression('rzTAG', 'a"b OR c')!.includes('"a""b OR c"'));
  });

  it('escapes LIKE wildcards for the short-query fallback', () => {
    assert.equal(escapeLike('50%_off\\'), '50\\%\\_off\\\\');
  });
});
