import { rankMemoryCandidates } from './scoring';
import { memoryVectorId, normalizeKey, tenantNamespace } from './tenant';
import { HttpError, type Env, type Json } from './types';
import {
  MAX_IN_PARAMS,
  asObject,
  chunk,
  embeddingArray,
  intIn,
  isoFromMs,
  optString,
  parseJsonText,
  placeholders,
  reqString,
  stringArray,
} from './util';
import { parseDimensions, toIndexVector } from './vector';

/** Vectorize returns at most 50 matches when `returnMetadata: "all"`. */
export const VECTORIZE_TOPK_WITH_METADATA = 50;
const VECTOR_DELETE_CHUNK = 100;

interface Scope {
  agentId: string;
  userKey: string;
  userAddress: string | null;
  userGmail: string | null;
}

function readScope(body: Json): Scope {
  const raw = asObject(body.scope, 'scope');
  const agentId = normalizeKey(raw.agentIdentityId);
  const userKey = normalizeKey(raw.userKey);
  if (!agentId || !userKey) throw new HttpError(400, 'scope.agentIdentityId and scope.userKey are required');
  return {
    agentId,
    userKey,
    userAddress: optString(raw.userAddress),
    userGmail: optString(raw.userGmail),
  };
}

// ---------------------------------------------------------------------------------------------
// Row mappers: emit PostgREST-shaped rows so the backend's existing mapFactRow/mapSemanticRow work.
// ---------------------------------------------------------------------------------------------

interface FactRow {
  id: number;
  agent_identity_id: string;
  user_key: string;
  user_address: string | null;
  user_gmail: string | null;
  category: string;
  fact_key: string;
  fact_value: string;
  confidence: number;
  importance: number;
  pinned: number;
  source: string;
  metadata_json: string;
  created_at: number;
  updated_at: number;
}

function factOut(r: FactRow): Json {
  return {
    id: r.id,
    agent_identity_id: r.agent_identity_id,
    user_key: r.user_key,
    user_address: r.user_address,
    user_gmail: r.user_gmail,
    category: r.category,
    fact_key: r.fact_key,
    fact_value: r.fact_value,
    confidence: r.confidence,
    importance: r.importance,
    pinned: r.pinned === 1,
    source: r.source,
    metadata_json: parseJsonText<Json>(r.metadata_json, {}),
    created_at: isoFromMs(r.created_at),
    updated_at: isoFromMs(r.updated_at),
  };
}

interface MemoryRow {
  id: number;
  agent_identity_id: string;
  user_key: string;
  memory_type: string;
  content: string;
  summary: string | null;
  tags: string;
  importance: number;
  content_hash?: string;
  access_count: number;
  created_at: number;
}

const MEMORY_COLUMNS =
  'id, agent_identity_id, user_key, memory_type, content, summary, tags, importance, access_count, created_at';

function memoryOut(r: MemoryRow, scores?: { similarity: number; hybridScore: number }): Json {
  return {
    id: r.id,
    agent_identity_id: r.agent_identity_id,
    user_key: r.user_key,
    memory_type: r.memory_type,
    content: r.content,
    summary: r.summary,
    tags: parseJsonText<string[]>(r.tags, []),
    importance: r.importance,
    access_count: r.access_count,
    created_at: isoFromMs(r.created_at),
    ...(scores ? { similarity: scores.similarity, hybrid_score: scores.hybridScore } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// Facts (agent_user_facts) — every statement filters by (agent_identity_id, user_key)
// ---------------------------------------------------------------------------------------------

export async function upsertFact(env: Env, body: Json): Promise<Json> {
  const scope = readScope(body);
  const f = asObject(body.fact, 'fact');
  const now = Date.now();
  const row = await env.DB.prepare(
    `INSERT INTO agent_user_facts
       (agent_identity_id, user_key, user_address, user_gmail, category, fact_key, fact_value,
        confidence, importance, pinned, source, metadata_json, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13)
     ON CONFLICT (agent_identity_id, user_key, fact_key) DO UPDATE SET
       user_address  = excluded.user_address,
       user_gmail    = excluded.user_gmail,
       category      = excluded.category,
       fact_value    = excluded.fact_value,
       confidence    = excluded.confidence,
       importance    = excluded.importance,
       pinned        = excluded.pinned,
       source        = excluded.source,
       metadata_json = excluded.metadata_json,
       updated_at    = excluded.updated_at
     RETURNING *`
  )
    .bind(
      scope.agentId,
      scope.userKey,
      scope.userAddress,
      scope.userGmail,
      reqString(f.category, 'fact.category'),
      reqString(f.factKey, 'fact.factKey'),
      reqString(f.factValue, 'fact.factValue'),
      Number(f.confidence ?? 1),
      intIn(f.importance, 3, 1, 5),
      f.pinned === false ? 0 : 1,
      optString(f.source) ?? 'explicit_tool',
      JSON.stringify(f.metadata && typeof f.metadata === 'object' ? f.metadata : {}),
      now
    )
    .first<FactRow>();
  if (!row) throw new HttpError(500, 'fact upsert returned no row');
  return factOut(row);
}

export async function listFacts(env: Env, body: Json): Promise<Json[]> {
  const scope = readScope(body);
  const limit = intIn(body.limit, 40, 1, 100);
  const category = optString(body.category);
  const pinnedOnly = body.pinnedOnly === true;
  const clauses = ['agent_identity_id = ?1', 'user_key = ?2'];
  const binds: unknown[] = [scope.agentId, scope.userKey];
  if (category) {
    binds.push(category);
    clauses.push(`category = ?${binds.length}`);
  }
  if (pinnedOnly) clauses.push('pinned = 1');
  binds.push(limit);
  const { results } = await env.DB.prepare(
    `SELECT * FROM agent_user_facts WHERE ${clauses.join(' AND ')}
     ORDER BY importance DESC, updated_at DESC LIMIT ?${binds.length}`
  )
    .bind(...binds)
    .all<FactRow>();
  return results.map(factOut);
}

function likeTerm(term: string): string {
  return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export async function searchFactsKeyword(env: Env, body: Json): Promise<Json[]> {
  const scope = readScope(body);
  const limit = intIn(body.limit, 10, 1, 50);
  const terms = stringArray(body.terms, 6).map((t) => t.toLowerCase());
  if (terms.length === 0) return listFacts(env, { scope: body.scope, limit });
  const binds: unknown[] = [scope.agentId, scope.userKey];
  const ors: string[] = [];
  for (const term of terms) {
    binds.push(likeTerm(term));
    const p = `?${binds.length}`;
    ors.push(
      `fact_key LIKE ${p} ESCAPE '\\' OR fact_value LIKE ${p} ESCAPE '\\' OR category LIKE ${p} ESCAPE '\\'`
    );
  }
  binds.push(limit);
  const { results } = await env.DB.prepare(
    `SELECT * FROM agent_user_facts
     WHERE agent_identity_id = ?1 AND user_key = ?2 AND (${ors.join(' OR ')})
     ORDER BY importance DESC, updated_at DESC LIMIT ?${binds.length}`
  )
    .bind(...binds)
    .all<FactRow>();
  return results.map(factOut);
}

export async function deleteFact(env: Env, body: Json): Promise<{ deleted: number }> {
  const scope = readScope(body);
  const id = body.id === undefined || body.id === null ? null : Number(body.id);
  const factKey = optString(body.factKey)?.toLowerCase() ?? null;
  let stmt: D1PreparedStatement;
  if (id !== null && Number.isFinite(id)) {
    stmt = env.DB.prepare(
      'DELETE FROM agent_user_facts WHERE agent_identity_id = ?1 AND user_key = ?2 AND id = ?3 RETURNING id'
    ).bind(scope.agentId, scope.userKey, id);
  } else if (factKey) {
    stmt = factKey.includes(':')
      ? env.DB.prepare(
          'DELETE FROM agent_user_facts WHERE agent_identity_id = ?1 AND user_key = ?2 AND fact_key = ?3 RETURNING id'
        ).bind(scope.agentId, scope.userKey, factKey)
      : env.DB.prepare(
          `DELETE FROM agent_user_facts WHERE agent_identity_id = ?1 AND user_key = ?2
             AND fact_key LIKE ?3 ESCAPE '\\' RETURNING id`
        ).bind(scope.agentId, scope.userKey, `%:${factKey.replace(/[\\%_]/g, (c) => `\\${c}`)}`);
  } else {
    return { deleted: 0 };
  }
  const { results } = await stmt.all<{ id: number }>();
  return { deleted: results.length };
}

// ---------------------------------------------------------------------------------------------
// Semantic memories — metadata/text in D1, vectors in Vectorize (namespace per tenant)
// ---------------------------------------------------------------------------------------------

async function upsertMemoryVector(
  env: Env,
  scope: Pick<Scope, 'agentId' | 'userKey'>,
  vec: { id: number; values: number[]; memoryType: string; importance: number; createdAtMs: number }
): Promise<void> {
  await env.MEMORY_VECTORS.upsert([
    {
      id: memoryVectorId(vec.id),
      namespace: await tenantNamespace(scope.agentId, scope.userKey),
      values: vec.values,
      metadata: {
        memory_type: vec.memoryType,
        importance: vec.importance,
        created_at_ms: vec.createdAtMs,
      },
    },
  ]);
}

export async function insertSemanticMemory(env: Env, body: Json): Promise<Json> {
  const scope = readScope(body);
  const m = asObject(body.memory, 'memory');
  const dims = parseDimensions(env.EMBEDDING_DIMENSIONS);
  let values: number[];
  try {
    values = toIndexVector(embeddingArray(body.embedding, 'embedding'), dims);
  } catch (err) {
    throw new HttpError(400, err instanceof Error ? err.message : String(err));
  }
  const importance = intIn(m.importance, 3, 1, 5);
  const memoryType = reqString(m.memoryType, 'memory.memoryType');
  const now = Date.now();

  const row = await env.DB.prepare(
    `INSERT INTO agent_semantic_memories
       (agent_identity_id, user_key, user_address, user_gmail, memory_type, content, summary, tags,
        importance, content_hash, metadata_json, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
     ON CONFLICT (agent_identity_id, user_key, content_hash) DO UPDATE SET
       user_address  = excluded.user_address,
       user_gmail    = excluded.user_gmail,
       memory_type   = excluded.memory_type,
       content       = excluded.content,
       summary       = excluded.summary,
       tags          = excluded.tags,
       importance    = excluded.importance,
       metadata_json = excluded.metadata_json
     RETURNING ${MEMORY_COLUMNS}`
  )
    .bind(
      scope.agentId,
      scope.userKey,
      scope.userAddress,
      scope.userGmail,
      memoryType,
      reqString(m.content, 'memory.content'),
      optString(m.summary),
      JSON.stringify(stringArray(m.tags, 10)),
      importance,
      reqString(m.contentHash, 'memory.contentHash'),
      JSON.stringify(m.metadata && typeof m.metadata === 'object' ? m.metadata : {}),
      now
    )
    .first<MemoryRow>();
  if (!row) throw new HttpError(500, 'semantic memory upsert returned no row');

  // D1 first, then the vector (idempotent: a retry repairs a vector that failed to land).
  await upsertMemoryVector(env, scope, {
    id: row.id,
    values,
    memoryType: row.memory_type,
    importance: row.importance,
    createdAtMs: row.created_at,
  });
  return memoryOut(row);
}

export async function searchSemanticMemories(
  env: Env,
  ctx: Pick<ExecutionContext, 'waitUntil'>,
  body: Json,
  nowMs = Date.now()
): Promise<Json[]> {
  const scope = readScope(body);
  const dims = parseDimensions(env.EMBEDDING_DIMENSIONS);
  let query: number[];
  try {
    query = toIndexVector(embeddingArray(body.queryEmbedding, 'queryEmbedding'), dims);
  } catch (err) {
    throw new HttpError(400, err instanceof Error ? err.message : String(err));
  }
  const memoryType = optString(body.memoryType);
  const threshold = body.threshold === undefined ? undefined : Number(body.threshold);

  const namespace = await tenantNamespace(scope.agentId, scope.userKey);
  const baseQuery = { namespace, topK: VECTORIZE_TOPK_WITH_METADATA, returnMetadata: 'all' as const };
  let res = await env.MEMORY_VECTORS.query(
    query,
    memoryType ? { ...baseQuery, filter: { memory_type: memoryType } } : baseQuery
  );
  // The `memory_type` metadata index may not exist yet (Vectorize silently matches nothing without it):
  // fall back to an unfiltered top-50 and let rankMemoryCandidates apply the type filter.
  if (memoryType && res.matches.length === 0) res = await env.MEMORY_VECTORS.query(query, baseQuery);

  const candidates = res.matches.map((m) => {
    const md = (m.metadata ?? {}) as Record<string, unknown>;
    return {
      id: Number(m.id),
      similarity: m.score,
      importance: Number(md.importance ?? 3),
      createdAtMs: Number(md.created_at_ms ?? nowMs),
      memoryType: String(md.memory_type ?? ''),
    };
  });
  const ranked = rankMemoryCandidates(candidates.filter((c) => Number.isFinite(c.id)), {
    threshold,
    limit: body.topK === undefined ? undefined : Number(body.topK),
    memoryType,
    nowMs,
  });
  if (ranked.length === 0) return [];

  const ids = ranked.map((r) => r.id);
  const rowsById = new Map<number, MemoryRow>();
  for (const part of chunk(ids, MAX_IN_PARAMS)) {
    const { results } = await env.DB.prepare(
      `SELECT ${MEMORY_COLUMNS} FROM agent_semantic_memories
       WHERE agent_identity_id = ? AND user_key = ? AND id IN (${placeholders(part.length)})`
    )
      .bind(scope.agentId, scope.userKey, ...part)
      .all<MemoryRow>();
    for (const r of results) rowsById.set(r.id, r);
  }

  const out: Json[] = [];
  const touched: number[] = [];
  for (const r of ranked) {
    const row = rowsById.get(r.id);
    if (!row) continue; // stale vector (row deleted) or cross-tenant id: never returned
    touched.push(row.id);
    out.push(memoryOut(row, { similarity: r.similarity, hybridScore: r.hybridScore }));
  }
  if (touched.length > 0) ctx.waitUntil(touchLastAccessed(env, scope, touched));
  return out;
}

async function touchLastAccessed(env: Env, scope: Scope, ids: number[]): Promise<void> {
  const now = Date.now();
  try {
    await env.DB.batch(
      chunk(ids, MAX_IN_PARAMS - 3).map((part) =>
        env.DB.prepare(
          `UPDATE agent_semantic_memories SET last_accessed_at = ?
           WHERE agent_identity_id = ? AND user_key = ? AND id IN (${placeholders(part.length)})`
        ).bind(now, scope.agentId, scope.userKey, ...part)
      )
    );
  } catch {
    // best-effort bookkeeping only
  }
}

export async function listSemanticMemories(env: Env, body: Json): Promise<Json[]> {
  const scope = readScope(body);
  const limit = intIn(body.limit, 25, 1, 100);
  const { results } = await env.DB.prepare(
    `SELECT ${MEMORY_COLUMNS} FROM agent_semantic_memories
     WHERE agent_identity_id = ?1 AND user_key = ?2
     ORDER BY created_at DESC LIMIT ?3`
  )
    .bind(scope.agentId, scope.userKey, limit)
    .all<MemoryRow>();
  return results.map((r) => memoryOut(r));
}

async function deleteVectors(index: VectorizeIndex, ids: string[]): Promise<void> {
  for (const part of chunk(ids, VECTOR_DELETE_CHUNK)) await index.deleteByIds(part);
}

export async function deleteSemanticMemory(env: Env, body: Json): Promise<{ deleted: number }> {
  const scope = readScope(body);
  const id = Number(body.id);
  if (!Number.isFinite(id)) return { deleted: 0 };
  const { results } = await env.DB.prepare(
    'DELETE FROM agent_semantic_memories WHERE agent_identity_id = ?1 AND user_key = ?2 AND id = ?3 RETURNING id'
  )
    .bind(scope.agentId, scope.userKey, id)
    .all<{ id: number }>();
  await deleteVectors(env.MEMORY_VECTORS, results.map((r) => memoryVectorId(r.id)));
  return { deleted: results.length };
}

// ---------------------------------------------------------------------------------------------
// Lifecycle: purge + pre-onboarding rebind
// ---------------------------------------------------------------------------------------------

export async function purgeMemories(
  env: Env,
  body: Json
): Promise<{ deletedFacts: number; deletedSemantic: number }> {
  const agentId = normalizeKey(body.agentIdentityId);
  if (!agentId) return { deletedFacts: 0, deletedSemantic: 0 };
  const userKey = normalizeKey(body.userKey);
  const [facts, memories] = await Promise.all([
    userKey
      ? env.DB.prepare(
          'DELETE FROM agent_user_facts WHERE agent_identity_id = ?1 AND user_key = ?2 RETURNING id'
        )
          .bind(agentId, userKey)
          .all<{ id: number }>()
      : env.DB.prepare('DELETE FROM agent_user_facts WHERE agent_identity_id = ?1 RETURNING id')
          .bind(agentId)
          .all<{ id: number }>(),
    userKey
      ? env.DB.prepare(
          'DELETE FROM agent_semantic_memories WHERE agent_identity_id = ?1 AND user_key = ?2 RETURNING id'
        )
          .bind(agentId, userKey)
          .all<{ id: number }>()
      : env.DB.prepare('DELETE FROM agent_semantic_memories WHERE agent_identity_id = ?1 RETURNING id')
          .bind(agentId)
          .all<{ id: number }>(),
  ]);
  await deleteVectors(env.MEMORY_VECTORS, memories.results.map((r) => memoryVectorId(r.id)));
  return { deletedFacts: facts.results.length, deletedSemantic: memories.results.length };
}

/**
 * Re-binds pre-onboarding `unassigned:*` memories to the newly minted agent + owner. Vectors live in a
 * per-tenant namespace, so moved rows' vectors are re-upserted into the new tenant namespace.
 * Rows whose key/hash already exists for the new tenant are skipped (UPDATE OR IGNORE).
 */
export async function bindUnassignedMemories(env: Env, body: Json): Promise<{ movedFacts: number; movedSemantic: number }> {
  const newAgent = normalizeKey(body.newAgentIdentityId);
  const owner = normalizeKey(body.passkeyAddress);
  const mail = normalizeKey(body.gmail);
  if (!newAgent.startsWith('0x') || !owner.startsWith('0x')) return { movedFacts: 0, movedSemantic: 0 };

  const oldAgents = [`unassigned:${owner}`, ...(mail ? [`unassigned:gmail:${mail}`] : [])];
  const now = Date.now();
  let movedFacts = 0;
  let movedSemantic = 0;

  for (const oldAgent of oldAgents) {
    const facts = await env.DB.prepare(
      `UPDATE OR IGNORE agent_user_facts
         SET agent_identity_id = ?1, user_key = ?2, user_address = ?2,
             user_gmail = COALESCE(?3, user_gmail), updated_at = ?4
       WHERE agent_identity_id = ?5 RETURNING id`
    )
      .bind(newAgent, owner, mail || null, now, oldAgent)
      .all<{ id: number }>();
    movedFacts += facts.results.length;

    const moved = await env.DB.prepare(
      `UPDATE OR IGNORE agent_semantic_memories
         SET agent_identity_id = ?1, user_key = ?2, user_address = ?2,
             user_gmail = COALESCE(?3, user_gmail)
       WHERE agent_identity_id = ?4
       RETURNING id, memory_type, importance, created_at`
    )
      .bind(newAgent, owner, mail || null, oldAgent)
      .all<{ id: number; memory_type: string; importance: number; created_at: number }>();
    movedSemantic += moved.results.length;

    const meta = new Map(moved.results.map((r) => [memoryVectorId(r.id), r]));
    const namespace = await tenantNamespace(newAgent, owner);
    for (const ids of chunk([...meta.keys()], 100)) {
      const found = await env.MEMORY_VECTORS.getByIds(ids);
      if (found.length === 0) continue;
      await env.MEMORY_VECTORS.upsert(
        found.map((v) => {
          const r = meta.get(v.id)!;
          return {
            id: v.id,
            namespace,
            values: Array.from(v.values as ArrayLike<number>),
            metadata: { memory_type: r.memory_type, importance: r.importance, created_at_ms: r.created_at },
          };
        })
      );
    }
  }
  return { movedFacts, movedSemantic };
}

export async function memorySchemaReady(env: Env): Promise<{ schemaReady: boolean; vectorizeReady: boolean; dimensions: number; reason?: string }> {
  const dimensions = parseDimensions(env.EMBEDDING_DIMENSIONS);
  try {
    await env.DB.prepare('SELECT id FROM agent_user_facts LIMIT 1').first();
    await env.DB.prepare('SELECT id FROM agent_semantic_memories LIMIT 1').first();
  } catch (err) {
    return {
      schemaReady: false,
      vectorizeReady: false,
      dimensions,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
  try {
    const info = await env.MEMORY_VECTORS.describe();
    const cfgDims = (info as { dimensions?: number; config?: { dimensions?: number } }).dimensions ??
      (info as { config?: { dimensions?: number } }).config?.dimensions;
    if (cfgDims !== undefined && cfgDims !== dimensions) {
      return {
        schemaReady: true,
        vectorizeReady: false,
        dimensions,
        reason: `Vectorize index has ${cfgDims} dimensions but EMBEDDING_DIMENSIONS=${dimensions}`,
      };
    }
    return { schemaReady: true, vectorizeReady: true, dimensions };
  } catch (err) {
    return {
      schemaReady: true,
      vectorizeReady: false,
      dimensions,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}
