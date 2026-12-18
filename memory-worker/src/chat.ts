import { MIN_FTS_QUERY_LENGTH, buildChatMatchExpression, escapeLike, usesFts } from './fts';
import { chatVectorId, normalizeKey, roomNamespace, roomTag } from './tenant';
import { HttpError, type Env, type Json } from './types';
import {
  MAX_IN_PARAMS,
  asObject,
  chunk,
  embeddingArray,
  intIn,
  optString,
  parseJsonText,
  placeholders,
  reqString,
  stringArray,
} from './util';
import { parseDimensions, toIndexVector } from './vector';

const CANDIDATE_LIMIT = 200;
const EXACT_HASH_LIMIT = 50;
const CHAT_VECTOR_TOPK = 50; // Vectorize max when returnMetadata = "all"
const SEMANTIC_MIN_SCORE = 0.34;
const TRIGRAM_MIN_SCORE = 0.22;
const TRIGRAM_CONTAINS_SCORE = 0.65;

/** Mirrors the TX-type facets of the Postgres `search_chat_index` filter parameter. */
const FILTER_TYPES: Record<string, string[]> = {
  transfers: ['TRANSFER', 'RECEIVE'],
  swaps: ['SWAP', 'BUY', 'SELL', 'LIMIT_ORDER', 'CANCEL_ORDER'],
  launches: ['LAUNCH', 'CLOSE', 'GRADUATE', 'POLICY', 'VALIDATION'],
};

export type ChatFilter = 'all' | 'transactions' | 'transfers' | 'swaps' | 'launches' | 'charts';

export function normalizeFilter(raw: unknown): ChatFilter {
  const f = String(raw ?? 'all')
    .trim()
    .toLowerCase();
  return (['all', 'transactions', 'transfers', 'swaps', 'launches', 'charts'] as const).includes(
    f as ChatFilter
  )
    ? (f as ChatFilter)
    : 'all';
}

/** SQL predicate (no bound params) for a facet filter on alias `i`. */
export function filterSql(filter: ChatFilter): string {
  switch (filter) {
    case 'transactions':
      return 'i.has_transaction = 1';
    case 'charts':
      return 'i.has_chart = 1';
    case 'transfers':
    case 'swaps':
    case 'launches': {
      const list = FILTER_TYPES[filter]!.map((t) => `'${t}'`).join(',');
      return `EXISTS (SELECT 1 FROM json_each(i.tx_types) t WHERE t.value IN (${list}))`;
    }
    default:
      return '1 = 1';
  }
}

interface ChatRow {
  doc_id: number;
  node_id: string;
  room_key: string;
  role: string;
  node_kind: string;
  lamport_clock: number;
  created_at_ms: number;
  display_timestamp: string | null;
  content_text: string;
  causal_context_text: string;
  has_transaction: number;
  has_chart: number;
  tx_types: string;
  tx_digests: string;
  object_ids: string;
  assets: string;
  counterparties: string;
  receipt_summary_json: string | null;
  parent_ids: string;
  trigram_text: string;
  bm?: number;
}

const SELECT_COLS = `i.doc_id, i.node_id, i.room_key, i.role, i.node_kind, i.lamport_clock, i.created_at_ms,
  i.display_timestamp, i.content_text, i.causal_context_text, i.has_transaction, i.has_chart, i.tx_types,
  i.tx_digests, i.object_ids, i.assets, i.counterparties, i.receipt_summary_json, i.parent_ids, i.trigram_text`;

/** PostgREST/RPC-shaped hit row (so backend mapping code is unchanged). */
function hitOut(r: ChatRow, rankScore: number, matchKind: string): Json {
  return {
    node_id: r.node_id,
    role: r.role,
    node_kind: r.node_kind,
    lamport_clock: r.lamport_clock,
    created_at_ms: r.created_at_ms,
    display_timestamp: r.display_timestamp,
    content_text: r.content_text,
    causal_context_text: r.causal_context_text,
    has_transaction: r.has_transaction === 1,
    has_chart: r.has_chart === 1,
    tx_types: parseJsonText<string[]>(r.tx_types, []),
    tx_digests: parseJsonText<string[]>(r.tx_digests, []),
    assets: parseJsonText<string[]>(r.assets, []),
    counterparties: parseJsonText<string[]>(r.counterparties, []),
    receipt_summary_json: parseJsonText<Json | null>(r.receipt_summary_json, null),
    parent_ids: parseJsonText<string[]>(r.parent_ids, []),
    rank_score: rankScore,
    match_kind: matchKind,
  };
}

function readRoom(body: Json): string {
  const room = normalizeKey(body.roomKey);
  if (!room) throw new HttpError(400, 'roomKey is required');
  return room;
}

// ---------------------------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------------------------

export async function upsertChatDocument(env: Env, body: Json): Promise<{ ok: true; embedded: boolean }> {
  const d = asObject(body.doc, 'doc');
  const room = normalizeKey(reqString(d.roomKey, 'doc.roomKey'));
  const nodeId = reqString(d.nodeId, 'doc.nodeId');
  const tag = await roomTag(room);
  const receipt = d.receiptSummary && typeof d.receiptSummary === 'object' ? JSON.stringify(d.receiptSummary) : null;

  await env.DB.prepare(
    `INSERT INTO chat_search_index
       (node_id, room_key, room_tag, role, node_kind, lamport_clock, created_at_ms, display_timestamp,
        content_text, causal_context_text, has_transaction, has_chart, tx_types, tx_digests, object_ids,
        assets, counterparties, receipt_summary_json, parent_ids, weight_a, weight_b, weight_c,
        trigram_text, indexed_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24)
     ON CONFLICT (node_id) DO UPDATE SET
       role                 = excluded.role,
       node_kind            = excluded.node_kind,
       lamport_clock        = excluded.lamport_clock,
       created_at_ms        = excluded.created_at_ms,
       display_timestamp    = COALESCE(excluded.display_timestamp, chat_search_index.display_timestamp),
       content_text         = excluded.content_text,
       causal_context_text  = excluded.causal_context_text,
       has_transaction      = excluded.has_transaction,
       has_chart            = excluded.has_chart,
       tx_types             = excluded.tx_types,
       tx_digests           = excluded.tx_digests,
       object_ids           = excluded.object_ids,
       assets               = excluded.assets,
       counterparties       = excluded.counterparties,
       receipt_summary_json = COALESCE(excluded.receipt_summary_json, chat_search_index.receipt_summary_json),
       parent_ids           = excluded.parent_ids,
       weight_a             = excluded.weight_a,
       weight_b             = excluded.weight_b,
       weight_c             = excluded.weight_c,
       trigram_text         = excluded.trigram_text,
       indexed_at           = excluded.indexed_at`
  )
    .bind(
      nodeId,
      room,
      tag,
      optString(d.role) ?? 'agent',
      optString(d.nodeKind) ?? 'agent_reply',
      Math.trunc(Number(d.lamportClock ?? 0)),
      Math.trunc(Number(d.createdAtMs ?? Date.now())),
      optString(d.displayTimestamp),
      String(d.contentText ?? ''),
      String(d.causalContextText ?? ''),
      d.hasTransaction ? 1 : 0,
      d.hasChart ? 1 : 0,
      JSON.stringify(stringArray(d.txTypes)),
      JSON.stringify(stringArray(d.txDigests)),
      JSON.stringify(stringArray(d.objectIds)),
      JSON.stringify(stringArray(d.assets)),
      JSON.stringify(stringArray(d.counterparties)),
      receipt,
      JSON.stringify(stringArray(d.parentIds)),
      String(d.weightA ?? '').slice(0, 2400),
      String(d.weightB ?? '').slice(0, 4000),
      String(d.weightC ?? '').slice(0, 2400),
      String(d.trigramText ?? '').toLowerCase().slice(0, 4000),
      Date.now()
    )
    .run();

  let embedded = false;
  if (Array.isArray(body.embedding) && body.embedding.length > 0) {
    embedded = await putChatVector(env, room, nodeId, body.embedding as number[], {
      lamportClock: Math.trunc(Number(d.lamportClock ?? 0)),
      createdAtMs: Math.trunc(Number(d.createdAtMs ?? Date.now())),
    });
  }
  return { ok: true, embedded };
}

async function putChatVector(
  env: Env,
  room: string,
  nodeId: string,
  embedding: number[],
  meta: { lamportClock: number; createdAtMs: number }
): Promise<boolean> {
  if (!env.CHAT_VECTORS) return false;
  let values: number[];
  try {
    values = toIndexVector(embedding, parseDimensions(env.EMBEDDING_DIMENSIONS));
  } catch (err) {
    throw new HttpError(400, err instanceof Error ? err.message : String(err));
  }
  await env.CHAT_VECTORS.upsert([
    {
      id: await chatVectorId(nodeId),
      namespace: await roomNamespace(room),
      values,
      metadata: { node_id: nodeId, lamport_clock: meta.lamportClock, created_at_ms: meta.createdAtMs },
    },
  ]);
  return true;
}

/** Equivalent of `UPDATE chat_search_index SET embedding = ... WHERE node_id = ...`. */
export async function updateChatEmbedding(env: Env, body: Json): Promise<{ ok: true; updated: boolean }> {
  const nodeId = reqString(body.nodeId, 'nodeId');
  const row = await env.DB.prepare(
    'SELECT room_key, lamport_clock, created_at_ms FROM chat_search_index WHERE node_id = ?1'
  )
    .bind(nodeId)
    .first<{ room_key: string; lamport_clock: number; created_at_ms: number }>();
  if (!row) return { ok: true, updated: false };
  const updated = await putChatVector(env, row.room_key, nodeId, embeddingArray(body.embedding, 'embedding'), {
    lamportClock: row.lamport_clock,
    createdAtMs: row.created_at_ms,
  });
  return { ok: true, updated };
}

// ---------------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------------

export interface ScoredInput {
  row: ChatRow;
  exact: boolean;
  bm: number | null;
  sem: number;
}

/**
 * Port of the `search_chat_index` blend:
 *   rank = (exact_hash ? 3.0 : 0) + fts * 2.2 + trigram * 1.1 + semantic * 0.9
 * `fts` is the bm25 relevance normalized within the candidate set to (0.3, 1.0]; `trigram` is 0.65 when the
 * lowercased query is a substring of trigram_text (as in the SQL) and 0 otherwise.
 */
export function scoreChatCandidates(inputs: ScoredInput[], lowerQuery: string): Array<{ row: ChatRow; rank: number; kind: string }> {
  const maxBm = inputs.reduce((m, c) => (c.bm !== null && c.bm > m ? c.bm : m), 0);
  const out: Array<{ row: ChatRow; rank: number; kind: string }> = [];
  for (const c of inputs) {
    const fts = c.bm === null ? 0 : maxBm > 0 ? 0.3 + 0.7 * (Math.max(c.bm, 0) / maxBm) : 1;
    const trgm = c.row.trigram_text.includes(lowerQuery) ? TRIGRAM_CONTAINS_SCORE : 0;
    const sem = c.sem;
    if (!(c.exact || fts > 0 || trgm >= TRIGRAM_MIN_SCORE || sem >= SEMANTIC_MIN_SCORE)) continue;
    const rank = (c.exact ? 3.0 : 0) + fts * 2.2 + trgm * 1.1 + sem * 0.9;
    const kind = c.exact ? 'tx_digest' : fts > 0 ? 'fts' : trgm >= TRIGRAM_MIN_SCORE ? 'trigram' : 'semantic';
    out.push({ row: c.row, rank, kind });
  }
  return out.sort(
    (a, b) =>
      b.rank - a.rank ||
      b.row.lamport_clock - a.row.lamport_clock ||
      b.row.created_at_ms - a.row.created_at_ms
  );
}

export async function searchChat(env: Env, body: Json): Promise<Json[]> {
  const room = readRoom(body);
  const q = String(body.query ?? '').trim();
  const filter = normalizeFilter(body.filter);
  const limit = intIn(body.limit, 30, 1, 100);
  const before =
    body.beforeClock === null || body.beforeClock === undefined || !Number.isFinite(Number(body.beforeClock))
      ? null
      : Math.trunc(Number(body.beforeClock));
  const fSql = filterSql(filter);
  const beforeSql = before === null ? '' : 'AND i.lamport_clock < ?';
  const beforeBind = before === null ? [] : [before];

  // 1) filter-only browse (query empty): newest first via (room_key, lamport_clock DESC, created_at_ms DESC)
  if (!q) {
    const { results } = await env.DB.prepare(
      `SELECT ${SELECT_COLS} FROM chat_search_index i
       WHERE i.room_key = ? ${beforeSql} AND ${fSql}
       ORDER BY i.lamport_clock DESC, i.created_at_ms DESC LIMIT ?`
    )
      .bind(room, ...beforeBind, limit)
      .all<ChatRow>();
    return results.map((r) => hitOut(r, 1.0, 'filter'));
  }

  const lowerQ = q.toLowerCase();
  const byNode = new Map<string, ScoredInput>();
  const upsertCandidate = (row: ChatRow, patch: Partial<ScoredInput>) => {
    const cur = byNode.get(row.node_id) ?? { row, exact: false, bm: null, sem: 0 };
    byNode.set(row.node_id, { ...cur, ...patch, row: cur.row });
  };

  // 2) exact tx-digest / object-id prefix hits (scoped to the room)
  const likePrefix = `${escapeLike(lowerQ)}%`;
  const exact = await env.DB.prepare(
    `SELECT ${SELECT_COLS} FROM chat_search_index i
     WHERE i.room_key = ? ${beforeSql} AND ${fSql}
       AND (EXISTS (SELECT 1 FROM json_each(i.tx_digests) d WHERE lower(d.value) LIKE ? ESCAPE '\\')
         OR EXISTS (SELECT 1 FROM json_each(i.object_ids) o WHERE lower(o.value) LIKE ? ESCAPE '\\'))
     ORDER BY i.lamport_clock DESC LIMIT ?`
  )
    .bind(room, ...beforeBind, likePrefix, likePrefix, EXACT_HASH_LIMIT)
    .all<ChatRow>();
  for (const r of exact.results) upsertCandidate(r, { exact: true });

  // 3) text candidates: FTS5 trigram (>= 3 chars) joined to the scoped index; LIKE for shorter queries
  if (usesFts(q)) {
    const match = buildChatMatchExpression(await roomTag(room), q)!;
    const { results } = await env.DB.prepare(
      `SELECT ${SELECT_COLS}, -bm25(chat_search_fts, 0.0, 10.0, 4.0, 2.0) AS bm
       FROM chat_search_fts
       JOIN chat_search_index i ON i.doc_id = chat_search_fts.rowid
       WHERE chat_search_fts MATCH ? AND i.room_key = ? ${beforeSql} AND ${fSql}
       ORDER BY bm DESC LIMIT ?`
    )
      .bind(match, room, ...beforeBind, CANDIDATE_LIMIT)
      .all<ChatRow>();
    for (const r of results) upsertCandidate(r, { bm: r.bm ?? 0 });
  } else {
    const { results } = await env.DB.prepare(
      `SELECT ${SELECT_COLS} FROM chat_search_index i
       WHERE i.room_key = ? ${beforeSql} AND ${fSql} AND i.trigram_text LIKE ? ESCAPE '\\'
       ORDER BY i.lamport_clock DESC, i.created_at_ms DESC LIMIT ?`
    )
      .bind(room, ...beforeBind, `%${escapeLike(lowerQ)}%`, CANDIDATE_LIMIT)
      .all<ChatRow>();
    for (const r of results) upsertCandidate(r, {});
  }

  // 4) optional hybrid semantic retrieval (CHAT_VECTORS namespace == room)
  if (env.CHAT_VECTORS && Array.isArray(body.queryEmbedding) && body.queryEmbedding.length > 0) {
    const dims = parseDimensions(env.EMBEDDING_DIMENSIONS);
    let qv: number[] | null = null;
    try {
      qv = toIndexVector(body.queryEmbedding as number[], dims);
    } catch {
      qv = null; // dimension mismatch: degrade to text-only instead of failing the whole search
    }
    if (qv) {
      const res = await env.CHAT_VECTORS.query(qv, {
        namespace: await roomNamespace(room),
        topK: CHAT_VECTOR_TOPK,
        returnMetadata: 'all',
      });
      const semById = new Map<string, number>();
      for (const m of res.matches) {
        const nodeId = String((m.metadata as Record<string, unknown> | undefined)?.node_id ?? '');
        if (nodeId) semById.set(nodeId, Math.max(0, m.score));
      }
      const missing: string[] = [];
      for (const [nodeId, score] of semById) {
        const cur = byNode.get(nodeId);
        if (cur) cur.sem = score;
        else if (score >= SEMANTIC_MIN_SCORE) missing.push(nodeId);
      }
      for (const part of chunk(missing, MAX_IN_PARAMS - 4)) {
        const { results } = await env.DB.prepare(
          `SELECT ${SELECT_COLS} FROM chat_search_index i
           WHERE i.room_key = ? ${beforeSql} AND ${fSql} AND i.node_id IN (${placeholders(part.length)})`
        )
          .bind(room, ...beforeBind, ...part)
          .all<ChatRow>();
        for (const r of results) upsertCandidate(r, { sem: semById.get(r.node_id) ?? 0 });
      }
    }
  }

  return scoreChatCandidates([...byNode.values()], lowerQ)
    .slice(0, limit)
    .map((h) => hitOut(h.row, h.rank, h.kind));
}

export async function chatCategoryCounts(env: Env, body: Json): Promise<Record<string, number>> {
  const room = readRoom(body);
  const sub = (types: string[]) =>
    `SUM(EXISTS (SELECT 1 FROM json_each(i.tx_types) t WHERE t.value IN (${types.map((t) => `'${t}'`).join(',')})))`;
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS all_count,
            COALESCE(SUM(i.has_transaction), 0) AS transactions,
            COALESCE(${sub(FILTER_TYPES.transfers!)}, 0) AS transfers,
            COALESCE(${sub(FILTER_TYPES.swaps!)}, 0) AS swaps,
            COALESCE(${sub(FILTER_TYPES.launches!)}, 0) AS launches,
            COALESCE(SUM(i.has_chart), 0) AS charts
     FROM chat_search_index i WHERE i.room_key = ?1`
  )
    .bind(room)
    .first<Record<string, number>>();
  return {
    all: Number(row?.all_count ?? 0),
    transactions: Number(row?.transactions ?? 0),
    transfers: Number(row?.transfers ?? 0),
    swaps: Number(row?.swaps ?? 0),
    launches: Number(row?.launches ?? 0),
    charts: Number(row?.charts ?? 0),
  };
}

export async function chatIndexedCount(env: Env, body: Json): Promise<{ indexedCount: number }> {
  const room = readRoom(body);
  const row = await env.DB.prepare('SELECT COUNT(*) AS c FROM chat_search_index WHERE room_key = ?1')
    .bind(room)
    .first<{ c: number }>();
  return { indexedCount: Number(row?.c ?? 0) };
}

export async function findChatNodesByDigest(env: Env, body: Json): Promise<{ nodeIds: string[] }> {
  const room = readRoom(body);
  const digest = reqString(body.digest, 'digest');
  const { results } = await env.DB.prepare(
    `SELECT i.node_id FROM chat_search_index i
     WHERE i.room_key = ?1 AND EXISTS (SELECT 1 FROM json_each(i.tx_digests) d WHERE d.value = ?2)
     LIMIT 5`
  )
    .bind(room, digest)
    .all<{ node_id: string }>();
  return { nodeIds: results.map((r) => r.node_id) };
}

export async function chatSchemaReady(env: Env): Promise<{ schemaReady: boolean; vectorizeReady: boolean; reason?: string }> {
  try {
    await env.DB.prepare('SELECT node_id FROM chat_search_index LIMIT 1').first();
    await env.DB.prepare('SELECT rowid FROM chat_search_fts LIMIT 1').first();
  } catch (err) {
    return { schemaReady: false, vectorizeReady: false, reason: err instanceof Error ? err.message : String(err) };
  }
  return { schemaReady: true, vectorizeReady: Boolean(env.CHAT_VECTORS) };
}

export { MIN_FTS_QUERY_LENGTH };
