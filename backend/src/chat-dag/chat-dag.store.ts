import { Injectable } from '@nestjs/common';
import { sb } from '../supabase.js';
import { getCfMemoryClient, memoryStoreBackend } from '../memory/cf-memory.client.js';
import { SUPABASE_EMBEDDING_DIMENSIONS, formatPgVectorLiteral } from '../memory/embedding.service.js';
import {
  buildSearchSnippet,
  resolveMatchedDetailLabel,
} from './chat-dag.extractor.js';
import type {
  ChatDagEdge,
  ChatDagNode,
  ChatDagNodeKind,
  ChatDagNodeNeighbors,
  ChatDagRole,
  ChatDagStorePort,
  ChatSearchCategoryCounts,
  ChatSearchDocument,
  ChatSearchFilter,
  ChatSearchHit,
  ChatSearchReceiptSummary,
  IngestDagNodeInput,
  IngestDagNodeResult,
} from './chat-dag.types.js';

let loggedMissingSchemaWarning = false;

export function isMissingChatDagSchemaError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  return (
    msg.includes('chat_dag_nodes') ||
    msg.includes('chat_dag_edges') ||
    msg.includes('chat_ingest_queue') ||
    msg.includes('chat_search_index') ||
    msg.includes('ingest_chat_dag_node') ||
    msg.includes('claim_chat_ingest_jobs') ||
    msg.includes('search_chat_index') ||
    msg.includes('upsert_chat_search_index') ||
    msg.includes('pgrst205') ||
    msg.includes('pgrst202') ||
    msg.includes('42p01') ||
    msg.includes('42883') ||
    msg.includes('could not find the table') ||
    msg.includes('could not find the function') ||
    (msg.includes('relation') && msg.includes('does not exist'))
  );
}

function warnMissingSchemaOnce(): void {
  if (loggedMissingSchemaWarning) return;
  loggedMissingSchemaWarning = true;
  console.warn(
    '[ChatDagStore] Supabase chat DAG/search tables not initialized yet. Run backend/supabase/migrations/20261129_chat_dag_search_pipeline.sql in Supabase SQL Editor (or `pnpm run migrate:chat-dag`) to enable server-side DAG & async indexed search.'
  );
}

function mapDagNodeRow(row: Record<string, any>): ChatDagNode {
  return {
    nodeId: String(row.node_id || ''),
    roomKey: String(row.room_key || ''),
    userAddress: row.user_address ? String(row.user_address) : null,
    userGmail: row.user_gmail ? String(row.user_gmail) : null,
    vaultId: row.vault_id ? String(row.vault_id) : null,
    nodeKind: (String(row.node_kind || 'agent_reply') as ChatDagNodeKind),
    role: (String(row.role || 'agent') as ChatDagRole),
    parentIds: Array.isArray(row.parent_ids) ? row.parent_ids.map((id: unknown) => String(id)) : [],
    lamportClock: Number(row.lamport_clock ?? 0),
    createdAtMs: Number(row.created_at_ms ?? Date.now()),
    displayTimestamp: row.display_timestamp ? String(row.display_timestamp) : null,
    contentText: String(row.content_text || ''),
    payload:
      row.payload_json && typeof row.payload_json === 'object'
        ? (row.payload_json as Record<string, any>)
        : {},
    contentHash: String(row.content_hash || ''),
    source: String(row.source || 'chat'),
    sessionId: row.session_id ? String(row.session_id) : null,
  };
}

/**
 * `chat_search_index` (full-text + trigram + optional embeddings) lives in the Cloudflare memory-worker
 * (D1 FTS5 + Vectorize) when `MEMORY_STORE_BACKEND=cloudflare`; DAG nodes/edges/queue stay in Supabase.
 */
function useCloudflareSearchIndex(): boolean {
  return memoryStoreBackend() === 'cloudflare';
}

/** Rolling back to Supabase (vector(1536) column) requires full-size vectors. */
function assertSupabaseVectorDims(vec: readonly number[]): void {
  if (vec.length !== SUPABASE_EMBEDDING_DIMENSIONS) {
    throw new Error(
      `MEMORY_STORE_BACKEND=supabase requires ${SUPABASE_EMBEDDING_DIMENSIONS}-dim embeddings (got ${vec.length}); set EMBEDDING_DIMENSIONS=${SUPABASE_EMBEDDING_DIMENSIONS} when rolling back.`
    );
  }
}

@Injectable()
export class SupabaseChatDagStore implements ChatDagStorePort {
  private schemaReadyCache: { checkedAt: number; ready: boolean; missingReason?: string } | null =
    null;

  async checkSchemaReady(): Promise<{ schemaReady: boolean; missingReason?: string }> {
    const now = Date.now();
    if (this.schemaReadyCache && now - this.schemaReadyCache.checkedAt < 30_000) {
      return {
        schemaReady: this.schemaReadyCache.ready,
        missingReason: this.schemaReadyCache.missingReason,
      };
    }

    const cfIndexCheck = useCloudflareSearchIndex()
      ? getCfMemoryClient()
          .post<{ schemaReady: boolean; reason?: string }>('/v1/chat/index/schema-ready')
          .then(
            (r) => ({ error: r.schemaReady ? null : { message: r.reason || 'chat_search_index not ready' } }),
            (e: unknown) => ({ error: { message: e instanceof Error ? e.message : String(e) } })
          )
      : null;
    const [nodesCheck, queueCheck, indexCheck] = await Promise.all([
      sb.from('chat_dag_nodes').select('node_id').limit(1),
      sb.from('chat_ingest_queue').select('id').limit(1),
      cfIndexCheck ?? sb.from('chat_search_index').select('node_id').limit(1),
    ]);

    const err = nodesCheck.error || queueCheck.error || indexCheck.error;
    if (err) {
      if (isMissingChatDagSchemaError(err.message)) {
        warnMissingSchemaOnce();
      }
      this.schemaReadyCache = {
        checkedAt: now,
        ready: false,
        missingReason: err.message,
      };
      return { schemaReady: false, missingReason: err.message };
    }

    this.schemaReadyCache = { checkedAt: now, ready: true };
    return { schemaReady: true };
  }

  async ingestNodeAtomic(input: IngestDagNodeInput): Promise<IngestDagNodeResult> {
    const { data, error } = await sb.rpc('ingest_chat_dag_node', {
      p_node_id: input.nodeId,
      p_room_key: input.roomKey.toLowerCase().trim(),
      p_user_address: input.userAddress || null,
      p_user_gmail: input.userGmail || null,
      p_vault_id: input.vaultId || null,
      p_node_kind: input.nodeKind,
      p_role: input.role,
      p_parent_ids: input.parentIds && input.parentIds.length > 0 ? input.parentIds : null,
      p_edge_kind: input.edgeKind || 'follows',
      p_created_at_ms: Math.floor(input.createdAtMs || Date.now()),
      p_display_timestamp: input.displayTimestamp || null,
      p_content_text: input.contentText || '',
      p_payload_json: input.payload || {},
      p_content_hash: input.contentHash,
      p_source: input.source || 'chat',
      p_session_id: input.sessionId || null,
      p_event_id: input.eventId || null,
      p_event_type: input.eventType || 'NODE_INDEX_UPSERT',
    });

    if (error) {
      if (isMissingChatDagSchemaError(error.message)) {
        warnMissingSchemaOnce();
        return { nodeId: input.nodeId, lamportClock: 0, inserted: false, queued: false };
      }
      throw new Error(`ingest_chat_dag_node failed: ${error.message}`);
    }

    const row = Array.isArray(data) ? data[0] : data;
    return {
      nodeId: String(row?.node_id || input.nodeId),
      lamportClock: Number(row?.lamport_clock ?? 0),
      inserted: Boolean(row?.inserted),
      queued: Boolean(row?.queued),
    };
  }

  async addEdge(edge: ChatDagEdge): Promise<void> {
    if (!edge.parentId || !edge.childId || edge.parentId === edge.childId) return;
    const { error } = await sb.from('chat_dag_edges').upsert(
      {
        room_key: edge.roomKey.toLowerCase().trim(),
        parent_id: edge.parentId,
        child_id: edge.childId,
        edge_kind: edge.edgeKind,
      },
      { onConflict: 'room_key,parent_id,child_id,edge_kind', ignoreDuplicates: true }
    );
    if (error && !isMissingChatDagSchemaError(error.message)) {
      throw new Error(`addEdge failed: ${error.message}`);
    }
  }

  async getNodeWithNeighbors(roomKey: string, nodeId: string): Promise<ChatDagNodeNeighbors | null> {
    const map = await this.getNodesWithNeighborsBatch(roomKey, [nodeId]);
    return map.get(nodeId) || null;
  }

  async getNodesWithNeighborsBatch(
    roomKey: string,
    nodeIds: string[]
  ): Promise<Map<string, ChatDagNodeNeighbors>> {
    const cleanRoom = roomKey.toLowerCase().trim();
    const uniqueIds = Array.from(new Set(nodeIds.map((id) => String(id || '').trim()).filter(Boolean)));
    const result = new Map<string, ChatDagNodeNeighbors>();
    if (!cleanRoom || uniqueIds.length === 0) return result;

    const { data: nodeRows, error: nodeErr } = await sb
      .from('chat_dag_nodes')
      .select('*')
      .eq('room_key', cleanRoom)
      .in('node_id', uniqueIds);

    if (nodeErr) {
      if (isMissingChatDagSchemaError(nodeErr.message)) return result;
      throw new Error(`getNodesWithNeighborsBatch nodes failed: ${nodeErr.message}`);
    }

    const primaryNodes = new Map<string, ChatDagNode>();
    for (const row of nodeRows || []) {
      const mapped = mapDagNodeRow(row);
      primaryNodes.set(mapped.nodeId, mapped);
    }
    if (primaryNodes.size === 0) return result;

    const [parentEdgesRes, childEdgesRes] = await Promise.all([
      sb
        .from('chat_dag_edges')
        .select('parent_id, child_id')
        .eq('room_key', cleanRoom)
        .in('child_id', Array.from(primaryNodes.keys())),
      sb
        .from('chat_dag_edges')
        .select('parent_id, child_id')
        .eq('room_key', cleanRoom)
        .in('parent_id', Array.from(primaryNodes.keys())),
    ]);

    const parentIdsByNode = new Map<string, Set<string>>();
    const childIdsByNode = new Map<string, Set<string>>();
    const neighborIdsToFetch = new Set<string>();

    for (const [id, node] of primaryNodes.entries()) {
      const pSet = new Set<string>(node.parentIds);
      parentIdsByNode.set(id, pSet);
      childIdsByNode.set(id, new Set<string>());
      for (const pid of node.parentIds) {
        if (!primaryNodes.has(pid)) neighborIdsToFetch.add(pid);
      }
    }

    for (const edge of parentEdgesRes.data || []) {
      const childId = String(edge.child_id || '');
      const parentId = String(edge.parent_id || '');
      if (parentIdsByNode.has(childId) && parentId) {
        parentIdsByNode.get(childId)!.add(parentId);
        if (!primaryNodes.has(parentId)) neighborIdsToFetch.add(parentId);
      }
    }

    for (const edge of childEdgesRes.data || []) {
      const parentId = String(edge.parent_id || '');
      const childId = String(edge.child_id || '');
      if (childIdsByNode.has(parentId) && childId) {
        childIdsByNode.get(parentId)!.add(childId);
        if (!primaryNodes.has(childId)) neighborIdsToFetch.add(childId);
      }
    }

    const allNodesById = new Map<string, ChatDagNode>(primaryNodes);
    if (neighborIdsToFetch.size > 0) {
      const { data: extraRows } = await sb
        .from('chat_dag_nodes')
        .select('*')
        .eq('room_key', cleanRoom)
        .in('node_id', Array.from(neighborIdsToFetch));
      for (const row of extraRows || []) {
        const mapped = mapDagNodeRow(row);
        allNodesById.set(mapped.nodeId, mapped);
      }
    }

    for (const [id, node] of primaryNodes.entries()) {
      const parents: ChatDagNode[] = [];
      for (const pid of parentIdsByNode.get(id) || []) {
        const pNode = allNodesById.get(pid);
        if (pNode) parents.push(pNode);
      }
      const children: ChatDagNode[] = [];
      for (const cid of childIdsByNode.get(id) || []) {
        const cNode = allNodesById.get(cid);
        if (cNode) children.push(cNode);
      }
      result.set(id, { node, parents, children });
    }

    return result;
  }

  async findNodesByTxDigest(roomKey: string, txDigest: string): Promise<ChatDagNode[]> {
    const cleanRoom = roomKey.toLowerCase().trim();
    const cleanDigest = txDigest.trim();
    if (!cleanRoom || !cleanDigest) return [];

    let ids: string[];
    if (useCloudflareSearchIndex()) {
      try {
        const res = await getCfMemoryClient().post<{ nodeIds: string[] }>('/v1/chat/index/find-by-digest', {
          roomKey: cleanRoom,
          digest: cleanDigest,
        });
        ids = (res.nodeIds || []).map((id) => String(id || '')).filter(Boolean);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (isMissingChatDagSchemaError(msg)) return [];
        throw new Error(`findNodesByTxDigest index lookup failed: ${msg}`);
      }
    } else {
      const { data: idxRows, error: idxErr } = await sb
        .from('chat_search_index')
        .select('node_id')
        .eq('room_key', cleanRoom)
        .contains('tx_digests', [cleanDigest])
        .limit(5);

      if (idxErr) {
        if (isMissingChatDagSchemaError(idxErr.message)) return [];
        throw new Error(`findNodesByTxDigest index lookup failed: ${idxErr.message}`);
      }

      ids = (idxRows || []).map((r: any) => String(r.node_id || '')).filter(Boolean);
    }
    if (ids.length === 0) return [];

    const { data: nodeRows } = await sb
      .from('chat_dag_nodes')
      .select('*')
      .eq('room_key', cleanRoom)
      .in('node_id', ids);

    return (nodeRows || []).map(mapDagNodeRow);
  }

  async findNodeByPendingZkIntentId(roomKey: string, intentId: string): Promise<ChatDagNode | null> {
    const cleanRoom = roomKey.toLowerCase().trim();
    const cleanIntent = intentId.trim();
    if (!cleanRoom || !cleanIntent) return null;

    const { data, error } = await sb
      .from('chat_dag_nodes')
      .select('*')
      .eq('room_key', cleanRoom)
      .contains('payload_json', { pendingZkIntentId: cleanIntent })
      .order('lamport_clock', { ascending: false })
      .limit(1);

    if (error) {
      if (isMissingChatDagSchemaError(error.message)) return null;
      return null;
    }

    const row = Array.isArray(data) ? data[0] : null;
    return row ? mapDagNodeRow(row) : null;
  }

  async upsertSearchIndexDocument(
    doc: ChatSearchDocument,
    embedding?: number[] | null
  ): Promise<void> {
    if (useCloudflareSearchIndex()) {
      try {
        await getCfMemoryClient().post('/v1/chat/index/upsert', {
          doc,
          embedding: embedding && embedding.length > 0 ? embedding : undefined,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (isMissingChatDagSchemaError(msg)) {
          warnMissingSchemaOnce();
          return;
        }
        throw new Error(`upsert_chat_search_index failed: ${msg}`);
      }
      return;
    }
    if (embedding && embedding.length > 0) assertSupabaseVectorDims(embedding);
    const { error } = await sb.rpc('upsert_chat_search_index', {
      p_node_id: doc.nodeId,
      p_room_key: doc.roomKey.toLowerCase().trim(),
      p_role: doc.role,
      p_node_kind: doc.nodeKind,
      p_lamport_clock: doc.lamportClock,
      p_created_at_ms: doc.createdAtMs,
      p_display_timestamp: doc.displayTimestamp,
      p_content_text: doc.contentText,
      p_causal_context_text: doc.causalContextText,
      p_has_transaction: doc.hasTransaction,
      p_has_chart: doc.hasChart,
      p_tx_types: doc.txTypes,
      p_tx_digests: doc.txDigests,
      p_object_ids: doc.objectIds,
      p_assets: doc.assets,
      p_counterparties: doc.counterparties,
      p_receipt_summary_json: doc.receiptSummary,
      p_parent_ids: doc.parentIds,
      p_weight_a: doc.weightA,
      p_weight_b: doc.weightB,
      p_weight_c: doc.weightC,
      p_trigram_text: doc.trigramText,
      p_embedding: embedding && embedding.length > 0 ? formatPgVectorLiteral(embedding) : null,
    });

    if (error) {
      if (isMissingChatDagSchemaError(error.message)) {
        warnMissingSchemaOnce();
        return;
      }
      throw new Error(`upsert_chat_search_index failed: ${error.message}`);
    }
  }

  async updateSearchIndexEmbedding(nodeId: string, embedding: number[]): Promise<void> {
    if (!nodeId || !embedding || embedding.length === 0) return;
    if (useCloudflareSearchIndex()) {
      try {
        await getCfMemoryClient().post('/v1/chat/index/embedding', { nodeId, embedding });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!isMissingChatDagSchemaError(msg)) throw new Error(`updateSearchIndexEmbedding failed: ${msg}`);
      }
      return;
    }
    assertSupabaseVectorDims(embedding);
    const { error } = await sb
      .from('chat_search_index')
      .update({ embedding: formatPgVectorLiteral(embedding) })
      .eq('node_id', nodeId);
    if (error && !isMissingChatDagSchemaError(error.message)) {
      throw new Error(`updateSearchIndexEmbedding failed: ${error.message}`);
    }
  }

  async searchIndex(params: {
    roomKey: string;
    query: string;
    filter: ChatSearchFilter;
    queryEmbedding?: number[] | null;
    limit?: number;
    beforeClock?: number | null;
  }): Promise<ChatSearchHit[]> {
    let data: Record<string, any>[] | null;
    if (useCloudflareSearchIndex()) {
      try {
        data = await getCfMemoryClient().post<Record<string, any>[]>('/v1/chat/index/search', {
          roomKey: params.roomKey.toLowerCase().trim(),
          query: params.query || '',
          filter: params.filter || 'all',
          queryEmbedding:
            params.queryEmbedding && params.queryEmbedding.length > 0 ? params.queryEmbedding : undefined,
          limit: params.limit ?? 30,
          beforeClock: params.beforeClock ?? null,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (isMissingChatDagSchemaError(msg)) {
          warnMissingSchemaOnce();
          return [];
        }
        throw new Error(`search_chat_index failed: ${msg}`);
      }
    } else {
      if (params.queryEmbedding && params.queryEmbedding.length > 0) {
        assertSupabaseVectorDims(params.queryEmbedding);
      }
      const res = await sb.rpc('search_chat_index', {
        p_room_key: params.roomKey.toLowerCase().trim(),
        p_query: params.query || '',
        p_filter: params.filter || 'all',
        p_query_embedding:
          params.queryEmbedding && params.queryEmbedding.length > 0
            ? formatPgVectorLiteral(params.queryEmbedding)
            : null,
        p_limit: params.limit ?? 30,
        p_before_clock: params.beforeClock ?? null,
      });

      if (res.error) {
        if (isMissingChatDagSchemaError(res.error.message)) {
          warnMissingSchemaOnce();
          return [];
        }
        throw new Error(`search_chat_index failed: ${res.error.message}`);
      }
      data = res.data as Record<string, any>[] | null;
    }

    return (data || []).map((row: Record<string, any>): ChatSearchHit => {
      const contentText = String(row.content_text || '');
      const causalContextText = String(row.causal_context_text || '');
      const txDigests = Array.isArray(row.tx_digests)
        ? row.tx_digests.map((d: unknown) => String(d))
        : [];
      const counterparties = Array.isArray(row.counterparties)
        ? row.counterparties.map((c: unknown) => String(c))
        : [];
      const receiptSummary =
        row.receipt_summary_json && typeof row.receipt_summary_json === 'object'
          ? (row.receipt_summary_json as ChatSearchReceiptSummary)
          : null;
      const matchKind = String(row.match_kind || 'fts') as ChatSearchHit['matchKind'];

      return {
        nodeId: String(row.node_id || ''),
        role: String(row.role || 'agent') as ChatDagRole,
        nodeKind: String(row.node_kind || 'agent_reply') as ChatDagNodeKind,
        lamportClock: Number(row.lamport_clock ?? 0),
        createdAtMs: Number(row.created_at_ms ?? Date.now()),
        displayTimestamp: row.display_timestamp ? String(row.display_timestamp) : null,
        contentText,
        causalContextText,
        snippet: buildSearchSnippet(contentText || receiptSummary?.title || '', params.query),
        matchedDetailLabel: resolveMatchedDetailLabel({
          query: params.query,
          contentText,
          causalContextText,
          txDigests,
          counterparties,
          receiptSummary,
          matchKind,
        }),
        hasTransaction: Boolean(row.has_transaction),
        hasChart: Boolean(row.has_chart),
        txTypes: Array.isArray(row.tx_types) ? row.tx_types.map((t: unknown) => String(t)) : [],
        txDigests,
        assets: Array.isArray(row.assets) ? row.assets.map((a: unknown) => String(a)) : [],
        counterparties,
        receiptSummary,
        parentIds: Array.isArray(row.parent_ids)
          ? row.parent_ids.map((p: unknown) => String(p))
          : [],
        rankScore: Number(row.rank_score ?? 0),
        matchKind,
      };
    });
  }

  async getCategoryCounts(roomKey: string): Promise<ChatSearchCategoryCounts> {
    const cleanRoom = roomKey.toLowerCase().trim();
    const empty: ChatSearchCategoryCounts = {
      all: 0,
      transactions: 0,
      transfers: 0,
      swaps: 0,
      launches: 0,
      charts: 0,
    };
    if (!cleanRoom) return empty;

    if (useCloudflareSearchIndex()) {
      try {
        const counts = await getCfMemoryClient().post<ChatSearchCategoryCounts>('/v1/chat/index/counts', {
          roomKey: cleanRoom,
        });
        return { ...empty, ...counts };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (isMissingChatDagSchemaError(msg)) return empty;
        throw new Error(`getCategoryCounts failed: ${msg}`);
      }
    }

    const [allRes, txRes, transferRes, swapRes, launchRes, chartRes] = await Promise.all([
      sb
        .from('chat_search_index')
        .select('node_id', { count: 'exact', head: true })
        .eq('room_key', cleanRoom),
      sb
        .from('chat_search_index')
        .select('node_id', { count: 'exact', head: true })
        .eq('room_key', cleanRoom)
        .eq('has_transaction', true),
      sb
        .from('chat_search_index')
        .select('node_id', { count: 'exact', head: true })
        .eq('room_key', cleanRoom)
        .overlaps('tx_types', ['TRANSFER', 'RECEIVE']),
      sb
        .from('chat_search_index')
        .select('node_id', { count: 'exact', head: true })
        .eq('room_key', cleanRoom)
        .overlaps('tx_types', ['SWAP', 'BUY', 'SELL', 'LIMIT_ORDER', 'CANCEL_ORDER']),
      sb
        .from('chat_search_index')
        .select('node_id', { count: 'exact', head: true })
        .eq('room_key', cleanRoom)
        .overlaps('tx_types', ['LAUNCH', 'CLOSE', 'GRADUATE', 'POLICY', 'VALIDATION']),
      sb
        .from('chat_search_index')
        .select('node_id', { count: 'exact', head: true })
        .eq('room_key', cleanRoom)
        .eq('has_chart', true),
    ]);

    if (allRes.error && isMissingChatDagSchemaError(allRes.error.message)) {
      return empty;
    }

    return {
      all: allRes.count ?? 0,
      transactions: txRes.count ?? 0,
      transfers: transferRes.count ?? 0,
      swaps: swapRes.count ?? 0,
      launches: launchRes.count ?? 0,
      charts: chartRes.count ?? 0,
    };
  }

  async getDagWindow(params: {
    roomKey: string;
    aroundNodeId?: string | null;
    beforeClock?: number | null;
    before?: number;
    after?: number;
    limit?: number;
  }): Promise<{
    nodes: ChatDagNode[];
    focusNodeId: string | null;
    hasOlder: boolean;
    hasNewer: boolean;
    oldestClock: number | null;
    newestClock: number | null;
  }> {
    const cleanRoom = params.roomKey.toLowerCase().trim();
    const empty = {
      nodes: [],
      focusNodeId: null,
      hasOlder: false,
      hasNewer: false,
      oldestClock: null,
      newestClock: null,
    };
    if (!cleanRoom) return empty;

    const aroundId = (params.aroundNodeId || '').trim();
    if (aroundId) {
      const { data: focusRow, error: focusErr } = await sb
        .from('chat_dag_nodes')
        .select('*')
        .eq('room_key', cleanRoom)
        .eq('node_id', aroundId)
        .maybeSingle();

      if (focusErr) {
        if (isMissingChatDagSchemaError(focusErr.message)) return empty;
        throw new Error(`getDagWindow focus lookup failed: ${focusErr.message}`);
      }
      if (!focusRow) return empty;

      const focusNode = mapDagNodeRow(focusRow);
      const beforeCount = Math.min(Math.max(params.before ?? 20, 1), 60);
      const afterCount = Math.min(Math.max(params.after ?? 20, 1), 60);

      const [olderRes, newerRes] = await Promise.all([
        sb
          .from('chat_dag_nodes')
          .select('*')
          .eq('room_key', cleanRoom)
          .lt('lamport_clock', focusNode.lamportClock)
          .order('lamport_clock', { ascending: false })
          .limit(beforeCount + 1),
        sb
          .from('chat_dag_nodes')
          .select('*')
          .eq('room_key', cleanRoom)
          .gt('lamport_clock', focusNode.lamportClock)
          .order('lamport_clock', { ascending: true })
          .limit(afterCount + 1),
      ]);

      const olderRaw = (olderRes.data || []).map(mapDagNodeRow);
      const newerRaw = (newerRes.data || []).map(mapDagNodeRow);
      const hasOlder = olderRaw.length > beforeCount;
      const hasNewer = newerRaw.length > afterCount;

      const olderNodes = olderRaw.slice(0, beforeCount).reverse();
      const newerNodes = newerRaw.slice(0, afterCount);
      const nodes = [...olderNodes, focusNode, ...newerNodes];

      return {
        nodes,
        focusNodeId: focusNode.nodeId,
        hasOlder,
        hasNewer,
        oldestClock: nodes[0]?.lamportClock ?? null,
        newestClock: nodes[nodes.length - 1]?.lamportClock ?? null,
      };
    }

    const limit = Math.min(Math.max(params.limit ?? 50, 1), 100);
    let q = sb
      .from('chat_dag_nodes')
      .select('*')
      .eq('room_key', cleanRoom)
      .order('lamport_clock', { ascending: false })
      .limit(limit + 1);

    if (params.beforeClock && Number.isFinite(params.beforeClock)) {
      q = q.lt('lamport_clock', params.beforeClock);
    }

    const { data, error } = await q;
    if (error) {
      if (isMissingChatDagSchemaError(error.message)) return empty;
      throw new Error(`getDagWindow page failed: ${error.message}`);
    }

    const raw = (data || []).map(mapDagNodeRow);
    const hasOlder = raw.length > limit;
    const nodes = raw.slice(0, limit).reverse();
    return {
      nodes,
      focusNodeId: null,
      hasOlder,
      hasNewer: Boolean(params.beforeClock),
      oldestClock: nodes[0]?.lamportClock ?? null,
      newestClock: nodes[nodes.length - 1]?.lamportClock ?? null,
    };
  }

  async getRoomCounts(roomKey: string): Promise<{ nodeCount: number; indexedCount: number }> {
    const cleanRoom = roomKey.toLowerCase().trim();
    if (!cleanRoom) return { nodeCount: 0, indexedCount: 0 };

    const [nodesRes, idxRes] = await Promise.all([
      sb
        .from('chat_dag_nodes')
        .select('node_id', { count: 'exact', head: true })
        .eq('room_key', cleanRoom),
      useCloudflareSearchIndex()
        ? getCfMemoryClient()
            .post<{ indexedCount: number }>('/v1/chat/index/indexed-count', { roomKey: cleanRoom })
            .then(
              (r) => ({ count: Number(r.indexedCount || 0), error: null }),
              () => ({ count: 0, error: null })
            )
        : sb
            .from('chat_search_index')
            .select('node_id', { count: 'exact', head: true })
            .eq('room_key', cleanRoom),
    ]);

    if (nodesRes.error && isMissingChatDagSchemaError(nodesRes.error.message)) {
      return { nodeCount: 0, indexedCount: 0 };
    }

    return {
      nodeCount: nodesRes.count ?? 0,
      indexedCount: idxRes.count ?? 0,
    };
  }

  async listRoomTimestampHints(
    roomKey: string,
    limit = 500
  ): Promise<
    Array<{
      nodeId: string;
      role: string;
      contentText: string;
      createdAtMs: number;
      displayTimestamp: string | null;
      source: string;
      txDigests: string[];
    }>
  > {
    const cleanRoom = roomKey.toLowerCase().trim();
    if (!cleanRoom) return [];
    const safeLimit = Math.max(1, Math.min(1000, Math.floor(limit || 500)));

    const { data, error } = await sb
      .from('chat_dag_nodes')
      .select('node_id, role, content_text, created_at_ms, display_timestamp, source, payload_json')
      .eq('room_key', cleanRoom)
      .order('lamport_clock', { ascending: true })
      .limit(safeLimit);

    if (error) {
      if (isMissingChatDagSchemaError(error.message)) return [];
      return [];
    }

    return (data || []).map((row: Record<string, any>) => {
      const txDigests: string[] = [];
      const payload =
        row.payload_json && typeof row.payload_json === 'object'
          ? (row.payload_json as Record<string, any>)
          : {};
      if (Array.isArray(payload.receipts)) {
        for (const r of payload.receipts) {
          if (!r || typeof r !== 'object' || !Array.isArray(r.transactions)) continue;
          for (const tx of r.transactions) {
            const d = typeof tx?.digest === 'string' ? tx.digest.trim() : '';
            if (d) txDigests.push(d);
          }
        }
      }
      return {
        nodeId: String(row.node_id || ''),
        role: String(row.role || 'agent'),
        contentText: String(row.content_text || ''),
        createdAtMs: Number(row.created_at_ms ?? 0),
        displayTimestamp: row.display_timestamp ? String(row.display_timestamp) : null,
        source: String(row.source || 'chat'),
        txDigests,
      };
    });
  }
}
