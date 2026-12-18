import { sb, likeEscape, nowIso } from '../supabase.js';
import { getCfMemoryClient, memoryStoreBackend } from './cf-memory.client.js';
import {
  SUPABASE_EMBEDDING_DIMENSIONS,
  computeHybridMemoryScore,
  cosineSimilarity,
  formatPgVectorLiteral,
  normalizeVector,
  parsePgVectorLiteral,
} from './embedding.service.js';
import {
  assertSafeMemoryText,
  computeSemanticContentHash,
  normalizeFactCategory,
  normalizeFactKey,
  normalizeSemanticMemoryType,
} from './memory.scope.js';
import type {
  AgentMemoryScope,
  AgentSemanticMemory,
  AgentUserFact,
  FactCategory,
  InsertSemanticMemoryInput,
  SemanticMemoryType,
  UpsertAgentFactInput,
} from './memory.types.js';

let loggedMissingSchemaWarning = false;

export function isMissingMemorySchemaError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  return (
    msg.includes('agent_user_facts') ||
    msg.includes('agent_semantic_memories') ||
    msg.includes('pgrst205') ||
    msg.includes('42p01') ||
    msg.includes('could not find the table') ||
    (msg.includes('relation') && msg.includes('does not exist'))
  );
}

function isMissingRpcFunctionError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  return (
    msg.includes('match_agent_semantic_memories') ||
    msg.includes('pgrst202') ||
    msg.includes('42883') ||
    msg.includes('could not find the function')
  );
}

function warnMissingSchemaOnce(): void {
  if (loggedMissingSchemaWarning) return;
  loggedMissingSchemaWarning = true;
  console.warn(
    useCloudflare()
      ? '[MemoryStore] Cloudflare memory-worker D1 schema not initialized yet. Run `wrangler d1 execute iwallet-memory --remote --file=memory-worker/schema.sql`.'
      : '[MemoryStore] Supabase memory tables not initialized yet. Paste backend/supabase/migrations/20261119_agent_user_memory.sql into Supabase Dashboard -> SQL Editor to enable pgvector + SQL memory.'
  );
}

/** `MEMORY_STORE_BACKEND=cloudflare|supabase` (defaults to cloudflare when CF_MEMORY_WORKER_URL is set). */
function useCloudflare(): boolean {
  return memoryStoreBackend() === 'cloudflare';
}

function cfScope(scope: AgentMemoryScope, agentId: string, userKey: string) {
  return {
    agentIdentityId: agentId,
    userKey,
    userAddress: scope.userAddress || null,
    userGmail: scope.userGmail || null,
  };
}

/** Rolling back to Supabase (vector(1536) columns) requires full-size vectors. */
function assertSupabaseVectorDims(vec: readonly number[]): void {
  if (vec.length !== SUPABASE_EMBEDDING_DIMENSIONS) {
    throw new Error(
      `MEMORY_STORE_BACKEND=supabase requires ${SUPABASE_EMBEDDING_DIMENSIONS}-dim embeddings (got ${vec.length}); set EMBEDDING_DIMENSIONS=${SUPABASE_EMBEDDING_DIMENSIONS} when rolling back.`
    );
  }
}

function mapFactRow(row: Record<string, any>): AgentUserFact {
  return {
    id: Number(row.id),
    agentIdentityId: String(row.agent_identity_id || ''),
    userKey: String(row.user_key || ''),
    category: normalizeFactCategory(row.category),
    factKey: String(row.fact_key || ''),
    factValue: String(row.fact_value || ''),
    confidence: Number(row.confidence ?? 1),
    importance: Number(row.importance ?? 3),
    pinned: Boolean(row.pinned ?? true),
    source: String(row.source || 'explicit'),
    metadata:
      row.metadata_json && typeof row.metadata_json === 'object' ? row.metadata_json : {},
    createdAt: String(row.created_at || nowIso()),
    updatedAt: String(row.updated_at || row.created_at || nowIso()),
  };
}

function mapSemanticRow(
  row: Record<string, any>,
  scope: AgentMemoryScope,
  scores?: { similarity?: number; hybridScore?: number }
): AgentSemanticMemory {
  return {
    id: Number(row.id),
    agentIdentityId: String(row.agent_identity_id || scope.agentIdentityId),
    userKey: String(row.user_key || scope.userKey),
    memoryType: normalizeSemanticMemoryType(row.memory_type),
    content: String(row.content || ''),
    summary: row.summary ? String(row.summary) : null,
    tags: Array.isArray(row.tags) ? row.tags.map((t: unknown) => String(t)) : [],
    importance: Number(row.importance ?? 3),
    accessCount: Number(row.access_count ?? 0),
    ...(scores?.similarity !== undefined ? { similarity: Number(scores.similarity) } : {}),
    ...(scores?.hybridScore !== undefined ? { hybridScore: Number(scores.hybridScore) } : {}),
    createdAt: String(row.created_at || nowIso()),
  };
}

function assertValidScope(scope: AgentMemoryScope): { agentId: string; userKey: string } {
  const agentId = (scope?.agentIdentityId || '').trim().toLowerCase();
  const userKey = (scope?.userKey || '').trim().toLowerCase();
  if (!agentId || !userKey) {
    throw new Error('Invalid AgentMemoryScope: both agentIdentityId and userKey are required.');
  }
  return { agentId, userKey };
}

export async function checkMemorySchemaReady(): Promise<{
  schemaReady: boolean;
  pgvectorRpcReady: boolean;
  missingReason?: string;
}> {
  if (useCloudflare()) {
    try {
      const res = await getCfMemoryClient().post<{
        schemaReady: boolean;
        vectorizeReady: boolean;
        reason?: string;
      }>('/v1/memories/schema-ready');
      if (!res.schemaReady) warnMissingSchemaOnce();
      return {
        schemaReady: Boolean(res.schemaReady),
        pgvectorRpcReady: Boolean(res.vectorizeReady),
        ...(res.reason ? { missingReason: res.reason } : {}),
      };
    } catch (err) {
      return {
        schemaReady: false,
        pgvectorRpcReady: false,
        missingReason: err instanceof Error ? err.message : String(err),
      };
    }
  }

  const [fCheck, sCheck] = await Promise.all([
    sb.from('agent_user_facts').select('id').limit(1),
    sb.from('agent_semantic_memories').select('id').limit(1),
  ]);
  const tableErr = fCheck.error || sCheck.error;
  if (tableErr) {
    if (isMissingMemorySchemaError(tableErr.message)) {
      warnMissingSchemaOnce();
      return {
        schemaReady: false,
        pgvectorRpcReady: false,
        missingReason:
          'Run backend/supabase/migrations/20261119_agent_user_memory.sql in Supabase Dashboard -> SQL Editor once to enable pgvector + SQL facts.',
      };
    }
    return { schemaReady: false, pgvectorRpcReady: false, missingReason: tableErr.message };
  }

  const zeroVec = formatPgVectorLiteral(new Array<number>(1536).fill(0));
  const rpcCheck = await sb.rpc('match_agent_semantic_memories', {
    p_agent_identity_id: '0x0',
    p_user_key: '0x0',
    p_query_embedding: zeroVec,
    p_match_threshold: 2.0,
    p_match_count: 1,
    p_memory_type: null,
  });

  return {
    schemaReady: true,
    pgvectorRpcReady: !rpcCheck.error,
  };
}

// =============================================================================
// 1. RELATIONAL SQL FACT STORE (`agent_user_facts`)
// =============================================================================

export async function upsertAgentFactInDb(
  scope: AgentMemoryScope,
  input: UpsertAgentFactInput
): Promise<AgentUserFact> {
  const { agentId, userKey } = assertValidScope(scope);
  const category = normalizeFactCategory(input.category);
  const factKey = normalizeFactKey(
    assertSafeMemoryText(input.factKey, 'factKey'),
    category
  );
  const factValue = assertSafeMemoryText(input.factValue, 'factValue').slice(0, 1200);
  const importance = Math.min(5, Math.max(1, Math.round(input.importance ?? 3)));
  const confidence = Math.min(1, Math.max(0.1, Number(input.confidence ?? 1)));

  const payload = {
    agent_identity_id: agentId,
    user_key: userKey,
    user_address: scope.userAddress || null,
    user_gmail: scope.userGmail || null,
    category,
    fact_key: factKey,
    fact_value: factValue,
    confidence,
    importance,
    pinned: input.pinned ?? true,
    source: input.source || 'explicit_tool',
    metadata_json: input.metadata || {},
    updated_at: nowIso(),
  };

  let row: Record<string, any>;
  if (useCloudflare()) {
    try {
      row = await getCfMemoryClient().post<Record<string, any>>('/v1/facts/upsert', {
        scope: cfScope(scope, agentId, userKey),
        fact: {
          category,
          factKey,
          factValue,
          confidence,
          importance,
          pinned: payload.pinned,
          source: payload.source,
          metadata: payload.metadata_json,
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isMissingMemorySchemaError(msg)) warnMissingSchemaOnce();
      throw new Error(`upsertAgentFactInDb: ${msg}`);
    }
  } else {
    const { data, error } = await sb
      .from('agent_user_facts')
      .upsert(payload, { onConflict: 'agent_identity_id,user_key,fact_key' })
      .select('*')
      .single();

    if (error) {
      if (isMissingMemorySchemaError(error.message)) warnMissingSchemaOnce();
      throw new Error(`upsertAgentFactInDb: ${error.message}`);
    }
    row = data as Record<string, any>;
  }
  const mapped = mapFactRow(row);
  invalidateFactsCacheForScope(agentId, userKey);
  console.log(
    `💾 [Memory SQL Fact] scope=${scope.agentLabel || agentId.slice(0, 10)}(${agentId.slice(0, 10)} => ${userKey.slice(0, 12)}) | ${mapped.factKey} = ${mapped.factValue} (${mapped.source})`
  );
  return mapped;
}

const FACTS_CACHE_TTL_MS = 20_000;
const factsCacheByScope = new Map<string, { facts: AgentUserFact[]; expiresAt: number }>();

function isFactsCacheEnabled(): boolean {
  return (
    !process.env.NODE_TEST_CONTEXT &&
    !process.argv.some((a) => a === '--test' || a.endsWith('.spec.ts') || a.endsWith('.test.ts'))
  );
}

function invalidateFactsCacheForScope(agentId: string, userKey?: string): void {
  if (!userKey) {
    for (const k of factsCacheByScope.keys()) {
      if (k.startsWith(`${agentId}::`)) factsCacheByScope.delete(k);
    }
    return;
  }
  factsCacheByScope.delete(`${agentId}::${userKey}`);
}

export async function listAgentFactsFromDb(
  scope: AgentMemoryScope,
  opts: { category?: FactCategory; limit?: number; pinnedOnly?: boolean } = {}
): Promise<AgentUserFact[]> {
  const { agentId, userKey } = assertValidScope(scope);
  const limit = Math.min(100, Math.max(1, opts.limit ?? 40));
  const isUnfiltered = !opts.category && !opts.pinnedOnly;
  const cacheKey = `${agentId}::${userKey}`;

  if (isUnfiltered && isFactsCacheEnabled()) {
    const cached = factsCacheByScope.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.facts.slice(0, limit);
    }
  }

  const fetchLimit = isUnfiltered && isFactsCacheEnabled() ? Math.max(limit, 40) : limit;
  let rawRows: Record<string, any>[];
  if (useCloudflare()) {
    try {
      rawRows = await getCfMemoryClient().post<Record<string, any>[]>('/v1/facts/list', {
        scope: cfScope(scope, agentId, userKey),
        category: opts.category ? normalizeFactCategory(opts.category) : undefined,
        pinnedOnly: opts.pinnedOnly === true,
        limit: fetchLimit,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isMissingMemorySchemaError(msg)) {
        warnMissingSchemaOnce();
        return [];
      }
      throw new Error(`listAgentFactsFromDb: ${msg}`);
    }
  } else {
    let q = sb
      .from('agent_user_facts')
      .select('*')
      .eq('agent_identity_id', agentId)
      .eq('user_key', userKey);

    if (opts.category) {
      q = q.eq('category', normalizeFactCategory(opts.category));
    }
    if (opts.pinnedOnly) {
      q = q.eq('pinned', true);
    }

    const { data, error } = await q
      .order('importance', { ascending: false })
      .order('updated_at', { ascending: false })
      .limit(fetchLimit);

    if (error) {
      if (isMissingMemorySchemaError(error.message)) {
        warnMissingSchemaOnce();
        return [];
      }
      throw new Error(`listAgentFactsFromDb: ${error.message}`);
    }
    rawRows = (data as Record<string, any>[]) || [];
  }
  const rows = rawRows.map(mapFactRow);
  if (isUnfiltered && isFactsCacheEnabled()) {
    if (factsCacheByScope.size > 128) factsCacheByScope.clear();
    factsCacheByScope.set(cacheKey, {
      facts: rows,
      expiresAt: Date.now() + FACTS_CACHE_TTL_MS,
    });
  }
  return rows.slice(0, limit);
}

export async function searchAgentFactsKeywordFromDb(
  scope: AgentMemoryScope,
  query: string,
  limit = 10
): Promise<AgentUserFact[]> {
  const { agentId, userKey } = assertValidScope(scope);
  const terms = String(query || '')
    .trim()
    .toLowerCase()
    .split(/[^a-z0-9@._-]+/)
    .filter((t) => t.length >= 2)
    .slice(0, 6);

  if (terms.length === 0) {
    return listAgentFactsFromDb(scope, { limit });
  }

  // When the complete per-scope fact table (< 40 rows) is already cached in RAM,
  // filter in-memory in <0.1ms instead of burning a redundant ~350ms Supabase query per turn.
  if (isFactsCacheEnabled()) {
    const cached = factsCacheByScope.get(`${agentId}::${userKey}`);
    if (cached && cached.expiresAt > Date.now() && cached.facts.length < 40) {
      return cached.facts
        .filter((f) => {
          const k = f.factKey.toLowerCase();
          const v = f.factValue.toLowerCase();
          const c = String(f.category || '').toLowerCase();
          return terms.some((t) => k.includes(t) || v.includes(t) || c.includes(t));
        })
        .slice(0, Math.min(50, Math.max(1, limit)));
    }
  }

  if (useCloudflare()) {
    try {
      const rows = await getCfMemoryClient().post<Record<string, any>[]>('/v1/facts/search', {
        scope: cfScope(scope, agentId, userKey),
        terms,
        limit: Math.min(50, Math.max(1, limit)),
      });
      return rows.map(mapFactRow);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isMissingMemorySchemaError(msg)) {
        warnMissingSchemaOnce();
        return [];
      }
      throw new Error(`searchAgentFactsKeywordFromDb: ${msg}`);
    }
  }

  const orClauses: string[] = [];
  for (const term of terms) {
    const esc = likeEscape(term).replace(/["\\]/g, (c) => `\\${c}`);
    orClauses.push(`fact_key.ilike."*${esc}*"`);
    orClauses.push(`fact_value.ilike."*${esc}*"`);
    orClauses.push(`category.ilike."*${esc}*"`);
  }

  const { data, error } = await sb
    .from('agent_user_facts')
    .select('*')
    .eq('agent_identity_id', agentId)
    .eq('user_key', userKey)
    .or(orClauses.join(','))
    .order('importance', { ascending: false })
    .order('updated_at', { ascending: false })
    .limit(Math.min(50, Math.max(1, limit)));

  if (error) {
    if (isMissingMemorySchemaError(error.message)) {
      warnMissingSchemaOnce();
      return [];
    }
    throw new Error(`searchAgentFactsKeywordFromDb: ${error.message}`);
  }
  return ((data as Record<string, any>[]) || []).map(mapFactRow);
}

export async function deleteAgentFactFromDb(
  scope: AgentMemoryScope,
  target: { id?: number; factKey?: string }
): Promise<number> {
  const { agentId, userKey } = assertValidScope(scope);
  if (useCloudflare()) {
    const hasId = target.id !== undefined && Number.isFinite(target.id);
    const hasKey = Boolean(target.factKey && target.factKey.trim());
    if (!hasId && !hasKey) return 0;
    try {
      const res = await getCfMemoryClient().post<{ deleted: number }>('/v1/facts/delete', {
        scope: cfScope(scope, agentId, userKey),
        ...(hasId ? { id: Number(target.id) } : { factKey: target.factKey!.trim().toLowerCase() }),
      });
      invalidateFactsCacheForScope(agentId, userKey);
      return Number(res.deleted || 0);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isMissingMemorySchemaError(msg)) return 0;
      throw new Error(`deleteAgentFactFromDb: ${msg}`);
    }
  }
  let q = sb
    .from('agent_user_facts')
    .delete()
    .eq('agent_identity_id', agentId)
    .eq('user_key', userKey);

  if (target.id !== undefined && Number.isFinite(target.id)) {
    q = q.eq('id', Number(target.id));
  } else if (target.factKey && target.factKey.trim()) {
    const raw = target.factKey.trim().toLowerCase();
    const esc = likeEscape(raw).replace(/["\\]/g, (c) => `\\${c}`);
    q = raw.includes(':') ? q.eq('fact_key', raw) : q.ilike('fact_key', `%:${esc}`);
  } else {
    return 0;
  }

  const { data, error } = await q.select('id');
  if (error) {
    if (isMissingMemorySchemaError(error.message)) return 0;
    throw new Error(`deleteAgentFactFromDb: ${error.message}`);
  }
  invalidateFactsCacheForScope(agentId, userKey);
  return Array.isArray(data) ? data.length : 0;
}

// =============================================================================
// 2. VECTOR STORE / SEMANTIC UNDERSTANDING (`agent_semantic_memories`)
// =============================================================================

export async function insertSemanticMemoryInDb(
  scope: AgentMemoryScope,
  input: InsertSemanticMemoryInput,
  embedding: readonly number[]
): Promise<AgentSemanticMemory> {
  const { agentId, userKey } = assertValidScope(scope);
  const content = assertSafeMemoryText(input.content, 'semantic memory content').slice(0, 2000);
  const summary = input.summary
    ? assertSafeMemoryText(input.summary, 'semantic memory summary').slice(0, 240)
    : content.slice(0, 140);
  const memoryType = normalizeSemanticMemoryType(input.memoryType);
  const importance = Math.min(5, Math.max(1, Math.round(input.importance ?? 3)));
  const tags = (input.tags || [])
    .map((t) => String(t || '').trim().toLowerCase().slice(0, 40))
    .filter(Boolean)
    .slice(0, 10);
  const contentHash = computeSemanticContentHash(content);
  const normVec = normalizeVector(embedding);

  let semRow: Record<string, any>;
  if (useCloudflare()) {
    try {
      semRow = await getCfMemoryClient().post<Record<string, any>>('/v1/semantic/insert', {
        scope: cfScope(scope, agentId, userKey),
        memory: {
          memoryType,
          content,
          summary,
          tags,
          importance,
          contentHash,
          metadata: input.metadata || {},
        },
        embedding: normVec,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isMissingMemorySchemaError(msg)) warnMissingSchemaOnce();
      throw new Error(`insertSemanticMemoryInDb: ${msg}`);
    }
  } else {
    assertSupabaseVectorDims(normVec);
    const payload = {
      agent_identity_id: agentId,
      user_key: userKey,
      user_address: scope.userAddress || null,
      user_gmail: scope.userGmail || null,
      memory_type: memoryType,
      content,
      summary,
      tags,
      importance,
      embedding: formatPgVectorLiteral(normVec),
      content_hash: contentHash,
      metadata_json: input.metadata || {},
    };

    const { data, error } = await sb
      .from('agent_semantic_memories')
      .upsert(payload, { onConflict: 'agent_identity_id,user_key,content_hash' })
      .select(
        'id, agent_identity_id, user_key, memory_type, content, summary, tags, importance, access_count, created_at'
      )
      .single();

    if (error) {
      if (isMissingMemorySchemaError(error.message)) warnMissingSchemaOnce();
      throw new Error(`insertSemanticMemoryInDb: ${error.message}`);
    }
    semRow = data as Record<string, any>;
  }
  const mapped = mapSemanticRow(semRow, scope);
  console.log(
    `🧬 [Memory ${useCloudflare() ? 'Vectorize' : 'pgvector'}] scope=${scope.agentLabel || agentId.slice(0, 10)}(${agentId.slice(0, 10)} => ${userKey.slice(0, 12)}) | [${mapped.memoryType}] ${mapped.summary || mapped.content.slice(0, 90)}`
  );
  return mapped;
}

export async function searchSemanticMemoriesInDb(
  scope: AgentMemoryScope,
  queryEmbedding: readonly number[],
  opts: {
    topK?: number;
    threshold?: number;
    memoryType?: SemanticMemoryType;
  } = {}
): Promise<AgentSemanticMemory[]> {
  const { agentId, userKey } = assertValidScope(scope);
  const topK = Math.min(20, Math.max(1, opts.topK ?? 6));
  const threshold = opts.threshold ?? 0.25;
  const normQuery = normalizeVector(queryEmbedding);

  if (useCloudflare()) {
    // Vectorize cosine top-50 -> exact hybrid re-rank (same blend as the SQL RPC) -> D1 hydration.
    try {
      const rows = await getCfMemoryClient().post<Record<string, any>[]>('/v1/semantic/search', {
        scope: cfScope(scope, agentId, userKey),
        queryEmbedding: normQuery,
        topK,
        threshold,
        memoryType: opts.memoryType || null,
      });
      return rows.map((r) =>
        mapSemanticRow(r, scope, {
          similarity: Number(r.similarity ?? 0),
          hybridScore: Number(r.hybrid_score ?? r.similarity ?? 0),
        })
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isMissingMemorySchemaError(msg)) {
        warnMissingSchemaOnce();
        return [];
      }
      throw new Error(`searchSemanticMemoriesInDb: ${msg}`);
    }
  }

  assertSupabaseVectorDims(normQuery);
  const vecLiteral = formatPgVectorLiteral(normQuery);

  // Fast Path: Postgres pgvector HNSW RPC (`match_agent_semantic_memories`)
  const rpcRes = await sb.rpc('match_agent_semantic_memories', {
    p_agent_identity_id: agentId,
    p_user_key: userKey,
    p_query_embedding: vecLiteral,
    p_match_threshold: threshold,
    p_match_count: topK,
    p_memory_type: opts.memoryType || null,
  });

  if (!rpcRes.error && Array.isArray(rpcRes.data)) {
    const matched = (rpcRes.data as Record<string, any>[]).map((r) =>
      mapSemanticRow(r, scope, {
        similarity: Number(r.similarity ?? 0),
        hybridScore: Number(r.hybrid_score ?? r.similarity ?? 0),
      })
    );
    bumpSemanticAccessCountAsync(scope, matched.map((m) => m.id));
    return matched;
  }

  if (rpcRes.error && isMissingMemorySchemaError(rpcRes.error.message)) {
    warnMissingSchemaOnce();
    return [];
  }

  // Resilient Fallback: If table exists without RPC function yet, compute exact cosine + hybrid score in Node
  if (rpcRes.error && isMissingRpcFunctionError(rpcRes.error.message)) {
    let q = sb
      .from('agent_semantic_memories')
      .select(
        'id, agent_identity_id, user_key, memory_type, content, summary, tags, importance, access_count, embedding, created_at'
      )
      .eq('agent_identity_id', agentId)
      .eq('user_key', userKey)
      .order('created_at', { ascending: false })
      .limit(200);

    if (opts.memoryType) {
      q = q.eq('memory_type', opts.memoryType);
    }

    const { data, error } = await q;
    if (error) {
      if (isMissingMemorySchemaError(error.message)) return [];
      throw new Error(`searchSemanticMemoriesInDb fallback: ${error.message}`);
    }

    const scored = ((data as Record<string, any>[]) || [])
      .map((row) => {
        const vec = parsePgVectorLiteral(row.embedding);
        const sim = vec.length > 0 ? cosineSimilarity(normQuery, vec) : 0;
        const hybridScore = computeHybridMemoryScore({
          similarity: sim,
          importance: Number(row.importance ?? 3),
          createdAtIso: String(row.created_at || nowIso()),
        });
        return { row, sim, hybridScore };
      })
      .filter((item) => item.sim >= threshold)
      .sort((a, b) => b.hybridScore - a.hybridScore)
      .slice(0, topK)
      .map((item) =>
        mapSemanticRow(item.row, scope, {
          similarity: item.sim,
          hybridScore: item.hybridScore,
        })
      );

    bumpSemanticAccessCountAsync(scope, scored.map((m) => m.id));
    return scored;
  }

  if (rpcRes.error) {
    throw new Error(`searchSemanticMemoriesInDb: ${rpcRes.error.message}`);
  }
  return [];
}

function bumpSemanticAccessCountAsync(scope: AgentMemoryScope, ids: number[]): void {
  if (!ids.length) return;
  const { agentId, userKey } = assertValidScope(scope);
  void sb
    .from('agent_semantic_memories')
    .update({ last_accessed_at: nowIso() })
    .eq('agent_identity_id', agentId)
    .eq('user_key', userKey)
    .in('id', ids)
    .then(() => {}, () => {});
}

export async function listSemanticMemoriesFromDb(
  scope: AgentMemoryScope,
  limit = 25
): Promise<AgentSemanticMemory[]> {
  const { agentId, userKey } = assertValidScope(scope);
  if (useCloudflare()) {
    try {
      const rows = await getCfMemoryClient().post<Record<string, any>[]>('/v1/semantic/list', {
        scope: cfScope(scope, agentId, userKey),
        limit: Math.min(100, Math.max(1, limit)),
      });
      return rows.map((r) => mapSemanticRow(r, scope));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isMissingMemorySchemaError(msg)) {
        warnMissingSchemaOnce();
        return [];
      }
      throw new Error(`listSemanticMemoriesFromDb: ${msg}`);
    }
  }
  const { data, error } = await sb
    .from('agent_semantic_memories')
    .select(
      'id, agent_identity_id, user_key, memory_type, content, summary, tags, importance, access_count, created_at'
    )
    .eq('agent_identity_id', agentId)
    .eq('user_key', userKey)
    .order('created_at', { ascending: false })
    .limit(Math.min(100, Math.max(1, limit)));

  if (error) {
    if (isMissingMemorySchemaError(error.message)) {
      warnMissingSchemaOnce();
      return [];
    }
    throw new Error(`listSemanticMemoriesFromDb: ${error.message}`);
  }
  return ((data as Record<string, any>[]) || []).map((r) => mapSemanticRow(r, scope));
}

export async function deleteSemanticMemoryFromDb(
  scope: AgentMemoryScope,
  id: number
): Promise<number> {
  const { agentId, userKey } = assertValidScope(scope);
  if (!Number.isFinite(id)) return 0;
  if (useCloudflare()) {
    try {
      const res = await getCfMemoryClient().post<{ deleted: number }>('/v1/semantic/delete', {
        scope: cfScope(scope, agentId, userKey),
        id: Number(id),
      });
      return Number(res.deleted || 0);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isMissingMemorySchemaError(msg)) return 0;
      throw new Error(`deleteSemanticMemoryFromDb: ${msg}`);
    }
  }
  const { data, error } = await sb
    .from('agent_semantic_memories')
    .delete()
    .eq('agent_identity_id', agentId)
    .eq('user_key', userKey)
    .eq('id', Number(id))
    .select('id');

  if (error) {
    if (isMissingMemorySchemaError(error.message)) return 0;
    throw new Error(`deleteSemanticMemoryFromDb: ${error.message}`);
  }
  return Array.isArray(data) ? data.length : 0;
}

// =============================================================================
// 3. LIFECYCLE PURGE & PRE-ONBOARDING VAULT BINDING MIGRATION
// =============================================================================

/**
 * Permanently wipes all SQL facts and pgvector semantic memories glued to `agentIdentityId`
 * (optionally constrained to `userKey`). Invoked on vault deletion and Profile "Clear Memory".
 */
export async function purgeAgentMemoriesInDb(params: {
  agentIdentityId: string;
  userKey?: string | null;
}): Promise<{ deletedFacts: number; deletedSemantic: number }> {
  const agentId = (params.agentIdentityId || '').trim().toLowerCase();
  if (!agentId) return { deletedFacts: 0, deletedSemantic: 0 };
  const cleanUserKey = params.userKey ? params.userKey.trim().toLowerCase() : '';

  if (useCloudflare()) {
    try {
      const res = await getCfMemoryClient().post<{ deletedFacts: number; deletedSemantic: number }>(
        '/v1/memories/purge',
        { agentIdentityId: agentId, ...(cleanUserKey ? { userKey: cleanUserKey } : {}) }
      );
      invalidateFactsCacheForScope(agentId, cleanUserKey || undefined);
      return {
        deletedFacts: Number(res.deletedFacts || 0),
        deletedSemantic: Number(res.deletedSemantic || 0),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isMissingMemorySchemaError(msg)) return { deletedFacts: 0, deletedSemantic: 0 };
      throw new Error(`purgeAgentMemoriesInDb: ${msg}`);
    }
  }

  let fq = sb.from('agent_user_facts').delete().eq('agent_identity_id', agentId);
  let sq = sb.from('agent_semantic_memories').delete().eq('agent_identity_id', agentId);
  if (cleanUserKey) {
    fq = fq.eq('user_key', cleanUserKey);
    sq = sq.eq('user_key', cleanUserKey);
  }

  const [fRes, sRes] = await Promise.all([fq.select('id'), sq.select('id')]);
  if (fRes.error && !isMissingMemorySchemaError(fRes.error.message)) {
    throw new Error(`purgeAgentMemoriesInDb facts: ${fRes.error.message}`);
  }
  if (sRes.error && !isMissingMemorySchemaError(sRes.error.message)) {
    throw new Error(`purgeAgentMemoriesInDb semantic: ${sRes.error.message}`);
  }

  invalidateFactsCacheForScope(agentId, cleanUserKey || undefined);

  return {
    deletedFacts: Array.isArray(fRes.data) ? fRes.data.length : 0,
    deletedSemantic: Array.isArray(sRes.data) ? sRes.data.length : 0,
  };
}

/**
 * Re-binds any pre-onboarding `unassigned:*` memories for a user to their newly minted
 * `0x...` `IIdentityV2` agent object ID + Passkey owner `userKey`.
 */
export async function bindUnassignedMemoriesToOnboardedAgent(params: {
  newAgentIdentityId: string;
  passkeyAddress: string;
  gmail?: string | null;
}): Promise<void> {
  const agentId = (params.newAgentIdentityId || '').trim().toLowerCase();
  const ownerAddr = (params.passkeyAddress || '').trim().toLowerCase();
  const mail = (params.gmail || '').trim().toLowerCase();
  if (!agentId.startsWith('0x') || !ownerAddr.startsWith('0x')) return;

  const candidateOldAgents = [
    `unassigned:${ownerAddr}`,
    ...(mail ? [`unassigned:gmail:${mail}`] : []),
  ];

  if (useCloudflare()) {
    for (const oldAgent of candidateOldAgents) invalidateFactsCacheForScope(oldAgent);
    invalidateFactsCacheForScope(agentId, ownerAddr);
    await getCfMemoryClient()
      .post('/v1/memories/bind-unassigned', {
        newAgentIdentityId: agentId,
        passkeyAddress: ownerAddr,
        ...(mail ? { gmail: mail } : {}),
      })
      .then(
        () => {},
        () => {}
      );
    return;
  }

  for (const oldAgent of candidateOldAgents) {
    invalidateFactsCacheForScope(oldAgent);
    invalidateFactsCacheForScope(agentId, ownerAddr);
    await sb
      .from('agent_user_facts')
      .update({
        agent_identity_id: agentId,
        user_key: ownerAddr,
        user_address: ownerAddr,
        ...(mail ? { user_gmail: mail } : {}),
        updated_at: nowIso(),
      })
      .eq('agent_identity_id', oldAgent)
      .then(() => {}, () => {});

    await sb
      .from('agent_semantic_memories')
      .update({
        agent_identity_id: agentId,
        user_key: ownerAddr,
        user_address: ownerAddr,
        ...(mail ? { user_gmail: mail } : {}),
      })
      .eq('agent_identity_id', oldAgent)
      .then(() => {}, () => {});
  }
}

// =============================================================================
// 4. HERMETIC IN-MEMORY STORE FOR DETERMINISTIC MULTI-TENANT UNIT TESTS
// =============================================================================

export class InMemoryScopedMemoryBank {
  private nextFactId = 1;
  private nextSemanticId = 1;
  private readonly facts: Array<AgentUserFact> = [];
  private readonly semantics: Array<AgentSemanticMemory & { embedding: number[]; contentHash: string }> =
    [];

  upsertFact(scope: AgentMemoryScope, input: UpsertAgentFactInput): AgentUserFact {
    const { agentId, userKey } = assertValidScope(scope);
    const category = normalizeFactCategory(input.category);
    const factKey = normalizeFactKey(assertSafeMemoryText(input.factKey, 'factKey'), category);
    const factValue = assertSafeMemoryText(input.factValue, 'factValue');
    const importance = Math.min(5, Math.max(1, Math.round(input.importance ?? 3)));
    const confidence = Math.min(1, Math.max(0.1, Number(input.confidence ?? 1)));
    const now = nowIso();

    const existing = this.facts.find(
      (f) => f.agentIdentityId === agentId && f.userKey === userKey && f.factKey === factKey
    );
    if (existing) {
      existing.category = category;
      existing.factValue = factValue;
      existing.importance = importance;
      existing.confidence = confidence;
      existing.pinned = input.pinned ?? existing.pinned;
      existing.source = input.source || existing.source;
      existing.updatedAt = now;
      return { ...existing };
    }

    const created: AgentUserFact = {
      id: this.nextFactId++,
      agentIdentityId: agentId,
      userKey,
      category,
      factKey,
      factValue,
      confidence,
      importance,
      pinned: input.pinned ?? true,
      source: input.source || 'explicit_tool',
      metadata: input.metadata || {},
      createdAt: now,
      updatedAt: now,
    };
    this.facts.push(created);
    return { ...created };
  }

  listFacts(scope: AgentMemoryScope, category?: FactCategory): AgentUserFact[] {
    const { agentId, userKey } = assertValidScope(scope);
    return this.facts
      .filter(
        (f) =>
          f.agentIdentityId === agentId &&
          f.userKey === userKey &&
          (!category || f.category === category)
      )
      .sort((a, b) => b.importance - a.importance || b.id - a.id)
      .map((f) => ({ ...f }));
  }

  insertSemantic(
    scope: AgentMemoryScope,
    input: InsertSemanticMemoryInput,
    embedding: readonly number[]
  ): AgentSemanticMemory {
    const { agentId, userKey } = assertValidScope(scope);
    const content = assertSafeMemoryText(input.content, 'semantic memory content');
    const summary = input.summary
      ? assertSafeMemoryText(input.summary, 'semantic memory summary')
      : content.slice(0, 140);
    const contentHash = computeSemanticContentHash(content);
    const norm = normalizeVector(embedding);
    const importance = Math.min(5, Math.max(1, Math.round(input.importance ?? 3)));
    const memoryType = normalizeSemanticMemoryType(input.memoryType);

    const existing = this.semantics.find(
      (m) => m.agentIdentityId === agentId && m.userKey === userKey && m.contentHash === contentHash
    );
    if (existing) {
      existing.summary = summary;
      existing.importance = importance;
      existing.memoryType = memoryType;
      existing.embedding = norm;
      const { embedding: _e, contentHash: _h, ...pub } = existing;
      return pub;
    }

    const row = {
      id: this.nextSemanticId++,
      agentIdentityId: agentId,
      userKey,
      memoryType,
      content,
      summary,
      tags: (input.tags || []).map((t) => t.toLowerCase()),
      importance,
      accessCount: 0,
      createdAt: nowIso(),
      embedding: norm,
      contentHash,
    };
    this.semantics.push(row);
    const { embedding: _e, contentHash: _h, ...pub } = row;
    return pub;
  }

  searchSemantic(
    scope: AgentMemoryScope,
    queryEmbedding: readonly number[],
    opts: { topK?: number; threshold?: number } = {}
  ): AgentSemanticMemory[] {
    const { agentId, userKey } = assertValidScope(scope);
    const normQ = normalizeVector(queryEmbedding);
    const threshold = opts.threshold ?? 0.25;
    const topK = opts.topK ?? 6;

    return this.semantics
      .filter((m) => m.agentIdentityId === agentId && m.userKey === userKey)
      .map((m) => {
        const similarity = cosineSimilarity(normQ, m.embedding);
        const hybridScore = computeHybridMemoryScore({
          similarity,
          importance: m.importance,
          createdAtIso: m.createdAt,
        });
        return { m, similarity, hybridScore };
      })
      .filter((x) => x.similarity >= threshold)
      .sort((a, b) => b.hybridScore - a.hybridScore)
      .slice(0, topK)
      .map(({ m, similarity, hybridScore }) => {
        m.accessCount += 1;
        const { embedding: _e, contentHash: _h, ...pub } = m;
        return { ...pub, similarity, hybridScore };
      });
  }

  purgeAgent(agentIdentityId: string): { deletedFacts: number; deletedSemantic: number } {
    const id = agentIdentityId.trim().toLowerCase();
    const beforeF = this.facts.length;
    const beforeS = this.semantics.length;
    for (let i = this.facts.length - 1; i >= 0; i -= 1) {
      if (this.facts[i].agentIdentityId === id) this.facts.splice(i, 1);
    }
    for (let i = this.semantics.length - 1; i >= 0; i -= 1) {
      if (this.semantics[i].agentIdentityId === id) this.semantics.splice(i, 1);
    }
    return {
      deletedFacts: beforeF - this.facts.length,
      deletedSemantic: beforeS - this.semantics.length,
    };
  }
}
