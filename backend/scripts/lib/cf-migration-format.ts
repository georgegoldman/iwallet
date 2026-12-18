/**
 * Pure formatting helpers for `migrate-supabase-to-cf.ts`: Postgres rows -> D1 SQL statements + Vectorize NDJSON.
 * Tenant hashing and vector conditioning are imported from the Worker so both sides stay byte-identical.
 */
import { chatVectorId, memoryVectorId, roomNamespace, roomTag, tenantNamespace } from '../../../memory-worker/src/tenant.ts';
import { toIndexVector } from '../../../memory-worker/src/vector.ts';

export type PgRow = Record<string, any>;

/** SQLite literal. One statement == one physical line (newlines become char(10)/char(13) concatenations). */
export function sqlLiteral(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (typeof v === 'number' || typeof v === 'bigint') {
    if (typeof v === 'number' && !Number.isFinite(v)) return 'NULL';
    return String(v);
  }
  const text = String(v).replace(/\u0000/g, '');
  const quoted = `'${text.replace(/'/g, "''")}'`;
  return quoted.replace(/\r/g, "' || char(13) || '").replace(/\n/g, "' || char(10) || '");
}

export const toMs = (v: unknown): number => {
  if (v instanceof Date) return v.getTime();
  const n = Number(v);
  if (Number.isFinite(n) && String(v).trim() !== '' && !/[-:T]/.test(String(v))) return Math.trunc(n);
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : Date.now();
};

const jsonText = (v: unknown, fallback: string): string => {
  if (v === null || v === undefined) return fallback;
  if (typeof v === 'string') {
    try {
      JSON.parse(v);
      return v;
    } catch {
      return JSON.stringify(v);
    }
  }
  return JSON.stringify(v);
};

const arrayText = (v: unknown): string => {
  if (Array.isArray(v)) return JSON.stringify(v.map((x) => String(x)));
  return '[]';
};

const insert = (table: string, cols: string[], values: unknown[], tail: string): string =>
  `INSERT ${tail === 'IGNORE' ? 'OR IGNORE ' : ''}INTO ${table} (${cols.join(', ')}) VALUES (${values
    .map(sqlLiteral)
    .join(', ')})${tail === 'IGNORE' ? '' : ` ${tail}`};`;

/** `INSERT OR IGNORE` keeps the migration idempotent and never clobbers newer writes made to D1 after cutover. */
export function factInsertSql(r: PgRow): string {
  return insert(
    'agent_user_facts',
    ['id', 'agent_identity_id', 'user_key', 'user_address', 'user_gmail', 'category', 'fact_key', 'fact_value', 'confidence', 'importance', 'pinned', 'source', 'metadata_json', 'created_at', 'updated_at'],
    [
      Number(r.id),
      r.agent_identity_id,
      r.user_key,
      r.user_address ?? null,
      r.user_gmail ?? null,
      r.category,
      r.fact_key,
      r.fact_value,
      Number(r.confidence ?? 1),
      Number(r.importance ?? 3),
      r.pinned === false ? 0 : 1,
      r.source ?? 'explicit',
      jsonText(r.metadata_json, '{}'),
      toMs(r.created_at),
      toMs(r.updated_at ?? r.created_at),
    ],
    'IGNORE'
  );
}

export function memoryInsertSql(r: PgRow): string {
  return insert(
    'agent_semantic_memories',
    ['id', 'agent_identity_id', 'user_key', 'user_address', 'user_gmail', 'memory_type', 'content', 'summary', 'tags', 'importance', 'content_hash', 'access_count', 'last_accessed_at', 'metadata_json', 'created_at'],
    [
      Number(r.id),
      r.agent_identity_id,
      r.user_key,
      r.user_address ?? null,
      r.user_gmail ?? null,
      r.memory_type,
      r.content,
      r.summary ?? null,
      arrayText(r.tags),
      Number(r.importance ?? 3),
      r.content_hash,
      Number(r.access_count ?? 0),
      r.last_accessed_at ? toMs(r.last_accessed_at) : null,
      jsonText(r.metadata_json, '{}'),
      toMs(r.created_at),
    ],
    'IGNORE'
  );
}

/**
 * chat_search_index rows. Postgres stored only the derived `search_tsv`, not the weighted source text, so
 * weight_a/b/c are rebuilt from the stored columns using the same recipe as `extractSearchDocumentFromDagNode`
 * (receipt body parts / step labels are not recoverable; content_text + causal_context_text + facets are).
 */
export function reconstructChatWeights(r: PgRow): { weightA: string; weightB: string; weightC: string } {
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
  const counterparties = list(r.counterparties);
  const handleVariants = counterparties.flatMap((c) => (c.startsWith('@') ? [c, c.slice(1)] : [c]));
  const receipt = r.receipt_summary_json && typeof r.receipt_summary_json === 'object' ? r.receipt_summary_json : null;
  const weightA = [...list(r.tx_digests), ...list(r.tx_types), ...list(r.assets), ...handleVariants, receipt?.title]
    .filter(Boolean)
    .join(' ')
    .slice(0, 2400);
  const weightB = [r.content_text, ...list(r.object_ids)].filter(Boolean).join(' ').slice(0, 4000);
  const weightC = String(r.causal_context_text || '').slice(0, 2400);
  return { weightA, weightB, weightC };
}

export async function chatInsertSql(r: PgRow): Promise<string> {
  const room = String(r.room_key || '').trim().toLowerCase();
  const { weightA, weightB, weightC } = reconstructChatWeights(r);
  return insert(
    'chat_search_index',
    ['node_id', 'room_key', 'room_tag', 'role', 'node_kind', 'lamport_clock', 'created_at_ms', 'display_timestamp', 'content_text', 'causal_context_text', 'has_transaction', 'has_chart', 'tx_types', 'tx_digests', 'object_ids', 'assets', 'counterparties', 'receipt_summary_json', 'parent_ids', 'weight_a', 'weight_b', 'weight_c', 'trigram_text', 'indexed_at'],
    [
      r.node_id,
      room,
      await roomTag(room),
      r.role,
      r.node_kind,
      Number(r.lamport_clock),
      Number(r.created_at_ms),
      r.display_timestamp ?? null,
      r.content_text ?? '',
      r.causal_context_text ?? '',
      r.has_transaction ? 1 : 0,
      r.has_chart ? 1 : 0,
      arrayText(r.tx_types),
      arrayText(r.tx_digests),
      arrayText(r.object_ids),
      arrayText(r.assets),
      arrayText(r.counterparties),
      r.receipt_summary_json ? jsonText(r.receipt_summary_json, 'null') : null,
      arrayText(r.parent_ids),
      weightA,
      weightB,
      weightC,
      String(r.trigram_text ?? '').toLowerCase().slice(0, 4000),
      toMs(r.indexed_at ?? Date.now()),
    ],
    'ON CONFLICT (node_id) DO NOTHING'
  );
}

/** Parses pgvector text output `"[0.1,0.2,...]"`. */
export function parsePgVector(text: unknown): number[] {
  if (Array.isArray(text)) return text.map(Number);
  const t = String(text ?? '').trim();
  if (!t.startsWith('[') || !t.endsWith(']')) return [];
  const body = t.slice(1, -1).trim();
  return body ? body.split(',').map((s) => Number(s)) : [];
}

const round7 = (v: number): number => Number(v.toFixed(7));

/** 1536-dim pgvector -> first `dims` floats, L2-normalized (Matryoshka truncation, no re-embedding). */
export function sliceVector(raw: unknown, dims: number): number[] | null {
  const parsed = parsePgVector(raw);
  if (parsed.length < dims) return null;
  return toIndexVector(parsed, dims).map(round7);
}

export async function memoryVectorLine(r: PgRow, dims: number): Promise<string | null> {
  const values = sliceVector(r.embedding_text ?? r.embedding, dims);
  if (!values) return null;
  return JSON.stringify({
    id: memoryVectorId(Number(r.id)),
    namespace: await tenantNamespace(r.agent_identity_id, r.user_key),
    values,
    metadata: {
      memory_type: r.memory_type,
      importance: Number(r.importance ?? 3),
      created_at_ms: toMs(r.created_at),
    },
  });
}

export async function chatVectorLine(r: PgRow, dims: number): Promise<string | null> {
  const values = sliceVector(r.embedding_text ?? r.embedding, dims);
  if (!values) return null;
  return JSON.stringify({
    id: await chatVectorId(r.node_id),
    namespace: await roomNamespace(r.room_key),
    values,
    metadata: {
      node_id: r.node_id,
      lamport_clock: Number(r.lamport_clock),
      created_at_ms: Number(r.created_at_ms),
    },
  });
}

export interface SourceCounts {
  facts: number;
  memories: number;
  memoriesWithEmbedding: number;
  chat: number;
  chatWithEmbedding: number;
}

/** Vectorize quota planning: stored dimensions = vector count x dimensions per index. */
export function dimensionReport(c: SourceCounts, dims: number) {
  const memoryDims = c.memoriesWithEmbedding * dims;
  const chatDims = c.chatWithEmbedding * dims;
  return {
    dims,
    memoryVectors: c.memoriesWithEmbedding,
    chatVectors: c.chatWithEmbedding,
    memoryDimensions: memoryDims,
    chatDimensions: chatDims,
    totalDimensions: memoryDims + chatDims,
    totalDimensionsAt1536: (c.memoriesWithEmbedding + c.chatWithEmbedding) * 1536,
  };
}
