import { sha256 } from '@noble/hashes/sha2.js';
import type {
  ChatDagWindowResponse,
  ChatSearchCategoryCounts,
  ChatSearchFilter,
  ChatSearchReceiptSummary,
  ServerChatSearchHit,
  ServerChatSearchResponse,
} from './chatSearch';
import { buildLocalReceiptSummary, cleanSearchProse, tokenizeSearchQuery } from './chatSearch';
import { compareSameTimestampChatOrder } from './chatTimestamps';

export type LocalDagNodeKind =
  | 'user_prompt'
  | 'agent_reply'
  | 'zk_intent'
  | 'tx_receipt'
  | 'chart'
  | 'vault_event'
  | 'system';

export type LocalDagEdgeKind =
  | 'follows'
  | 'replies_to'
  | 'executes'
  | 'confirms'
  | 'correlates_tx'
  | 'merges';

export type LocalDagRole = 'user' | 'agent' | 'system';

export interface LocalChatDagNode {
  pk: string; // `${roomKey}::${nodeId}`
  nodeId: string;
  roomKey: string;
  userAddress: string | null;
  userGmail: string | null;
  vaultId: string | null;
  nodeKind: LocalDagNodeKind;
  role: LocalDagRole;
  parentIds: string[];
  lamportClock: number;
  createdAtMs: number;
  displayTimestamp: string | null;
  contentText: string;
  payload: Record<string, any>;
  contentHash: string;
  source: string;
  sessionId: string | null;
}

export interface LocalChatDagEdge {
  pk: string; // `${roomKey}::${parentId}::${childId}::${edgeKind}`
  roomKey: string;
  parentId: string;
  childId: string;
  edgeKind: LocalDagEdgeKind;
}

export type LocalIngestJobKind = 'index' | 'memwal_sync';
export type LocalIngestJobStatus = 'pending' | 'processing' | 'done' | 'dead_letter';

export interface LocalChatIngestJob {
  id?: number;
  roomKey: string;
  nodeId: string;
  jobKind: LocalIngestJobKind;
  status: LocalIngestJobStatus;
  attempts: number;
  lastError?: string | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface LocalChatSearchDocument {
  pk: string; // `${roomKey}::${nodeId}`
  nodeId: string;
  roomKey: string;
  role: LocalDagRole;
  nodeKind: LocalDagNodeKind;
  lamportClock: number;
  createdAtMs: number;
  displayTimestamp: string | null;
  contentText: string;
  causalContextText: string;
  hasTransaction: boolean;
  hasChart: boolean;
  txTypes: string[];
  txDigests: string[];
  objectIds: string[];
  assets: string[];
  counterparties: string[];
  receiptSummary: ChatSearchReceiptSummary | null;
  parentIds: string[];
  weightA: string;
  weightB: string;
  weightC: string;
  trigramText: string;
}

export interface LocalChatSyncMeta {
  roomKey: string;
  headNodeIds: string[];
  maxLamportClock: number;
  seededFromLegacyServer: boolean;
  lastMemWalCursor: string | null;
  syncedSegmentIds: string[];
  lastMemWalPullAtMs: number;
  lastMemWalPushAtMs: number;
  lastDaemonMirrorAtMs: number;
  durableReconcileVersion?: number;
}

export interface ChatDagPortableSegment {
  segmentId: string;
  roomKey: string;
  minClock: number;
  maxClock: number;
  createdAtMs: number;
  nodes: Array<Omit<LocalChatDagNode, 'pk'>>;
  edges: Array<Omit<LocalChatDagEdge, 'pk'>>;
}

export interface PendingMemWalSegmentBatch {
  segment: ChatDagPortableSegment;
  jobIds: number[];
}

export interface LocalChatDagSnapshot {
  roomKey: string;
  nodes: Array<Omit<LocalChatDagNode, 'pk'>>;
  edges: Array<Omit<LocalChatDagEdge, 'pk'>>;
  searchDocs: Array<Omit<LocalChatSearchDocument, 'pk'>>;
  syncMeta: LocalChatSyncMeta | null;
}

const IDB_NAME = 'iwallet-chat-dag-v1';
const IDB_VERSION = 1;
const STORE_NODES = 'chat_dag_nodes';
const STORE_EDGES = 'chat_dag_edges';
const STORE_QUEUE = 'chat_ingest_queue';
const STORE_SEARCH = 'chat_search_index';
const STORE_META = 'chat_sync_meta';

const KNOWN_TICKER_RE = /\b(SUI|USDC|DBUSDC|DEEP|CETUS|WAL|USDT|ETH|BTC|SOL)\b/gi;
const DOLLAR_TICKER_RE = /\$([A-Za-z][A-Za-z0-9]{1,11})\b/g;
const HANDLE_RE = /@([a-zA-Z0-9][a-zA-Z0-9_-]{1,31})\b/g;
const SUINS_RE = /\b([a-zA-Z0-9][a-zA-Z0-9_-]{1,31})\.(?:iwallet\.)?sui\b/gi;
const HEX_ID_RE = /\b0x[a-fA-F0-9]{6,66}\b/g;
const SUISCAN_TX_RE = /suiscan\.xyz\/[^/\s]+\/tx\/([1-9A-HJ-NP-Za-km-z]{32,64})/gi;
const BASE58_DIGEST_RE = /\b[1-9A-HJ-NP-Za-km-z]{42,46}\b/g;

const TRANSFER_TYPES = new Set(['TRANSFER', 'RECEIVE']);
const SWAP_TYPES = new Set(['SWAP', 'BUY', 'SELL', 'LIMIT_ORDER', 'CANCEL_ORDER']);
const LAUNCH_TYPES = new Set(['LAUNCH', 'CLOSE', 'GRADUATE', 'POLICY', 'VALIDATION']);

const MAX_SEGMENT_JSON_BYTES = 48_000;
const MAX_NODES_PER_SEGMENT = 50;
export const DURABLE_RECONCILE_VERSION = 4;

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

export function sha256Hex(input: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(input)));
}

export function resolveLocalRoomKey(params: {
  userAddress?: string | null;
  gmail?: string | null;
  vaultId?: string | null;
  agentId?: string | null;
}): string {
  const addr = String(params.userAddress || '').trim().toLowerCase();
  if (addr.startsWith('0x')) return addr;
  const vault = String(params.vaultId || params.agentId || '').trim().toLowerCase();
  if (vault.startsWith('0x')) return vault;
  const gmail = String(params.gmail || '').trim().toLowerCase();
  if (gmail) return gmail.startsWith('gmail:') ? gmail : `gmail:${gmail}`;
  return addr;
}

export function computeLocalDagContentHash(params: {
  role: string;
  nodeKind: string;
  contentText: string;
  txDigests?: string[];
  ordinalKey?: string;
}): string {
  const normalizedText = String(params.contentText || '').trim().replace(/\s+/g, ' ');
  const digests = (params.txDigests || [])
    .map((d) => d.trim())
    .filter(Boolean)
    .sort()
    .join(',');
  const raw = [
    String(params.role || '').trim().toLowerCase(),
    String(params.nodeKind || '').trim().toLowerCase(),
    normalizedText,
    digests,
    params.ordinalKey ? String(params.ordinalKey).trim() : '',
  ].join('|');
  return sha256Hex(raw);
}

function inferLocalNodeKind(msg: Record<string, any>): LocalDagNodeKind {
  const explicit = String(msg.nodeKind || '').trim();
  if (
    explicit === 'user_prompt' ||
    explicit === 'agent_reply' ||
    explicit === 'zk_intent' ||
    explicit === 'tx_receipt' ||
    explicit === 'chart' ||
    explicit === 'vault_event' ||
    explicit === 'system'
  ) {
    return explicit;
  }
  const role = String(msg.role || '').toLowerCase();
  if (role === 'user') return 'user_prompt';
  if (role === 'system') return 'system';
  if (Array.isArray(msg.receipts) && msg.receipts.length > 0) return 'tx_receipt';
  if (msg.pendingZkIntentId) return 'zk_intent';
  if (Array.isArray(msg.charts) && msg.charts.length > 0) return 'chart';
  return 'agent_reply';
}

function extractTxDigestsFromMessage(msg: Record<string, any>): string[] {
  const out = new Set<string>();
  const receipts = Array.isArray(msg.receipts) ? msg.receipts : [];
  for (const r of receipts) {
    if (!r || typeof r !== 'object') continue;
    const txs = Array.isArray(r.transactions) ? r.transactions : [];
    for (const tx of txs) {
      if (tx?.digest) out.add(String(tx.digest).trim());
    }
  }
  const text = String(msg.text || msg.content || '');
  for (const m of text.matchAll(new RegExp(SUISCAN_TX_RE.source, 'gi'))) {
    if (m[1]) out.add(m[1].trim());
  }
  return Array.from(out);
}

function addRegexMatches(
  target: Set<string>,
  text: string,
  regex: RegExp,
  transform?: (m: RegExpMatchArray) => string
): void {
  if (!text) return;
  const copy = new RegExp(regex.source, regex.flags);
  for (const m of text.matchAll(copy)) {
    const val = (transform ? transform(m) : m[0]).trim();
    if (val) target.add(val);
  }
}

export function extractLocalSearchDocument(
  node: Omit<LocalChatDagNode, 'pk'>,
  neighbors?: {
    parents?: Array<Omit<LocalChatDagNode, 'pk'>>;
    children?: Array<Omit<LocalChatDagNode, 'pk'>>;
  }
): LocalChatSearchDocument {
  const receipts = Array.isArray(node.payload?.receipts) ? node.payload.receipts : [];
  const charts = Array.isArray(node.payload?.charts) ? node.payload.charts : [];
  const vaultEvt = node.payload?.vaultEvent;

  const txTypesSet = new Set<string>();
  const txDigestsSet = new Set<string>();
  const objectIdsSet = new Set<string>();
  const assetsSet = new Set<string>();
  const counterpartiesSet = new Set<string>();

  const receiptTitles: string[] = [];
  const receiptBodyParts: string[] = [];
  const receiptStepParts: string[] = [];

  for (const rec of receipts) {
    if (!rec || typeof rec !== 'object') continue;
    const rType = String(rec.type || 'OTHER').trim().toUpperCase();
    if (rType) txTypesSet.add(rType);
    if (rec.title) receiptTitles.push(String(rec.title));
    if (rec.subtitle) receiptBodyParts.push(String(rec.subtitle));
    if (rec.status) receiptBodyParts.push(String(rec.status));
    if (Array.isArray(rec.metrics)) {
      for (const m of rec.metrics) {
        if (m) receiptBodyParts.push(`${m.label || ''} ${m.value || ''}`.trim());
      }
    }
    if (Array.isArray(rec.summarySteps)) {
      for (const s of rec.summarySteps) {
        if (s) receiptStepParts.push(String(s));
      }
    }
    if (Array.isArray(rec.transactions)) {
      for (const tx of rec.transactions) {
        if (!tx) continue;
        if (tx.label) receiptBodyParts.push(String(tx.label));
        if (tx.digest) txDigestsSet.add(String(tx.digest).trim());
        if (tx.suiscanUrl) {
          addRegexMatches(txDigestsSet, String(tx.suiscanUrl), SUISCAN_TX_RE, (m) => m[1] || '');
        }
      }
    }
    if (Array.isArray(rec.objects)) {
      for (const obj of rec.objects) {
        if (!obj) continue;
        if (obj.label) receiptBodyParts.push(String(obj.label));
        if (obj.id) objectIdsSet.add(String(obj.id).trim().toLowerCase());
      }
    }
  }

  if (vaultEvt && typeof vaultEvt === 'object') {
    if (vaultEvt.txDigest) txDigestsSet.add(String(vaultEvt.txDigest).trim());
    if (vaultEvt.symbol) assetsSet.add(String(vaultEvt.symbol).trim().toUpperCase());
    if (vaultEvt.counterparty) counterpartiesSet.add(String(vaultEvt.counterparty).trim().toLowerCase());
    const ek = String(vaultEvt.kind || '').toLowerCase();
    if (ek.includes('receive') || ek.includes('stage')) txTypesSet.add('RECEIVE');
    else if (ek.includes('withdraw') || ek.includes('send')) txTypesSet.add('TRANSFER');
  }

  const chartParts: string[] = [];
  for (const c of charts) {
    if (!c || typeof c !== 'object') continue;
    if (c.title) chartParts.push(String(c.title));
    if (c.subtitle) chartParts.push(String(c.subtitle));
    if (c.symbol) {
      const sym = String(c.symbol).trim().toUpperCase();
      assetsSet.add(sym);
      chartParts.push(sym);
    }
    if (c.metricLabel) chartParts.push(String(c.metricLabel));
    if (c.chartType) chartParts.push(String(c.chartType));
    if (c.variant) chartParts.push(String(c.variant));
    if (c.source) chartParts.push(String(c.source));
  }

  if (node.payload?.nftArtStudio && typeof node.payload.nftArtStudio === 'object') {
    const studio = node.payload.nftArtStudio;
    if (studio.collectionName) chartParts.push(String(studio.collectionName));
    if (studio.selectedStyle) chartParts.push(String(studio.selectedStyle));
  }

  const cleanContent = cleanSearchProse(node.contentText);
  const fullExtractionCorpus = [
    cleanContent,
    receiptTitles.join(' '),
    receiptBodyParts.join(' '),
    receiptStepParts.join(' '),
    chartParts.join(' '),
  ].join(' ');

  addRegexMatches(txDigestsSet, fullExtractionCorpus, SUISCAN_TX_RE, (m) => m[1] || '');
  addRegexMatches(txDigestsSet, fullExtractionCorpus, BASE58_DIGEST_RE, (m) => m[0]);
  addRegexMatches(objectIdsSet, fullExtractionCorpus, HEX_ID_RE, (m) => m[0].toLowerCase());
  addRegexMatches(assetsSet, fullExtractionCorpus, KNOWN_TICKER_RE, (m) => m[0].toUpperCase());
  addRegexMatches(assetsSet, fullExtractionCorpus, DOLLAR_TICKER_RE, (m) => (m[1] || '').toUpperCase());
  addRegexMatches(counterpartiesSet, fullExtractionCorpus, HANDLE_RE, (m) => `@${(m[1] || '').toLowerCase()}`);
  addRegexMatches(counterpartiesSet, fullExtractionCorpus, SUINS_RE, (m) => m[0].toLowerCase());

  const causalSnippets: string[] = [];
  for (const p of neighbors?.parents || []) {
    const t = cleanSearchProse(p.contentText);
    if (t) causalSnippets.push(t.slice(0, 220));
  }
  for (const c of neighbors?.children || []) {
    const t = cleanSearchProse(c.contentText);
    if (t) causalSnippets.push(t.slice(0, 180));
  }
  const causalContextText = causalSnippets.join(' | ').slice(0, 600);

  const txDigests = Array.from(txDigestsSet);
  const objectIds = Array.from(objectIdsSet);
  const assets = Array.from(assetsSet);
  const counterparties = Array.from(counterpartiesSet);
  const txTypes = Array.from(txTypesSet);

  const weightA = [receiptTitles.join(' '), assets.join(' '), counterparties.join(' '), txDigests.join(' ')]
    .filter(Boolean)
    .join(' ')
    .slice(0, 2000);

  const weightB = [cleanContent, receiptBodyParts.join(' '), chartParts.join(' ')]
    .filter(Boolean)
    .join(' ')
    .slice(0, 6000);

  const weightC = [receiptStepParts.join(' '), causalContextText, objectIds.join(' ')]
    .filter(Boolean)
    .join(' ')
    .slice(0, 4000);

  const trigramText = [weightA, cleanContent, receiptBodyParts.join(' '), chartParts.join(' ')]
    .filter(Boolean)
    .join(' ')
    .slice(0, 6000);

  return {
    pk: `${node.roomKey}::${node.nodeId}`,
    nodeId: node.nodeId,
    roomKey: node.roomKey,
    role: node.role,
    nodeKind: node.nodeKind,
    lamportClock: node.lamportClock,
    createdAtMs: node.createdAtMs,
    displayTimestamp: node.displayTimestamp,
    contentText: node.contentText,
    causalContextText,
    hasTransaction: receipts.length > 0 || txDigests.length > 0 || Boolean(vaultEvt),
    hasChart: charts.length > 0,
    txTypes,
    txDigests,
    objectIds,
    assets,
    counterparties,
    receiptSummary: buildLocalReceiptSummary(receipts),
    parentIds: node.parentIds,
    weightA,
    weightB,
    weightC,
    trigramText,
  };
}

export function mapLocalDagNodeToChatMessage(
  node: Omit<LocalChatDagNode, 'pk'>,
  opts?: { omitSyntheticTimestamp?: boolean }
): Record<string, any> {
  return {
    id: node.nodeId,
    lamportClock: node.lamportClock,
    parentIds: node.parentIds,
    nodeKind: node.nodeKind,
    ...(opts?.omitSyntheticTimestamp ? {} : { createdAtMs: node.createdAtMs }),
    role: node.role === 'user' ? 'user' : 'agent',
    text: node.contentText,
    timestamp: node.displayTimestamp || undefined,
    ...(Array.isArray(node.payload?.receipts) && node.payload.receipts.length > 0
      ? { receipts: node.payload.receipts }
      : {}),
    ...(Array.isArray(node.payload?.charts) && node.payload.charts.length > 0
      ? { charts: node.payload.charts }
      : {}),
    ...(Array.isArray(node.payload?.steps) && node.payload.steps.length > 0
      ? { steps: node.payload.steps }
      : {}),
    ...(node.payload?.nftArtStudio ? { nftArtStudio: node.payload.nftArtStudio } : {}),
    ...(Array.isArray(node.payload?.a2uiSurfaces) && node.payload.a2uiSurfaces.length > 0
      ? { a2uiSurfaces: node.payload.a2uiSurfaces }
      : {}),
    ...(node.payload?.workerTrace ? { workerTrace: node.payload.workerTrace } : {}),
    ...(node.payload?.pendingZkIntentId ? { pendingZkIntentId: node.payload.pendingZkIntentId } : {}),
    ...(node.payload?.fromLiveTool ? { fromLiveTool: true } : {}),
    animateReveal: false,
  };
}

function buildCharTrigrams(text: string): Set<string> {
  const norm = `  ${text.toLowerCase().replace(/\s+/g, ' ').trim()} `;
  const set = new Set<string>();
  if (norm.length < 3) return set;
  for (let i = 0; i <= norm.length - 3; i += 1) {
    set.add(norm.slice(i, i + 3));
  }
  return set;
}

function trigramContainmentScore(queryTrigrams: Set<string>, haystack: string): number {
  if (queryTrigrams.size === 0 || !haystack) return 0;
  const hay = haystack.toLowerCase();
  let hits = 0;
  for (const tri of queryTrigrams) {
    if (hay.includes(tri)) hits += 1;
  }
  return hits / queryTrigrams.size;
}

function isHashLikeSearch(query: string): boolean {
  const q = query.trim();
  if (!q || q.includes(' ')) return false;
  if (/^0x[a-fA-F0-9]{4,}$/.test(q)) return true;
  if (/^[1-9A-HJ-NP-Za-km-z]{8,50}$/.test(q) && /[0-9]/.test(q) && /[A-Za-z]/.test(q)) {
    return true;
  }
  return false;
}

function docMatchesFilter(doc: LocalChatSearchDocument, filter: ChatSearchFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'charts') return doc.hasChart;
  if (filter === 'transactions') return doc.hasTransaction;
  if (filter === 'transfers') return doc.txTypes.some((t) => TRANSFER_TYPES.has(t));
  if (filter === 'swaps') return doc.txTypes.some((t) => SWAP_TYPES.has(t));
  if (filter === 'launches') return doc.txTypes.some((t) => LAUNCH_TYPES.has(t));
  return true;
}

function buildSearchSnippet(doc: LocalChatSearchDocument, tokens: string[], maxLen = 160): string {
  const primary = cleanSearchProse(doc.contentText) || doc.receiptSummary?.title || doc.causalContextText;
  if (!primary) return '';
  if (primary.length <= maxLen) return primary;
  if (tokens.length === 0) return `${primary.slice(0, maxLen - 1).trimEnd()}…`;
  const lower = primary.toLowerCase();
  let firstIdx = -1;
  for (const tok of tokens) {
    const bare = tok.replace(/^@/, '').toLowerCase();
    const idx = lower.indexOf(bare);
    if (idx >= 0 && (firstIdx < 0 || idx < firstIdx)) {
      firstIdx = idx;
    }
  }
  if (firstIdx < 0) return `${primary.slice(0, maxLen - 1).trimEnd()}…`;
  const start = Math.max(0, firstIdx - 36);
  const end = Math.min(primary.length, start + maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < primary.length ? '…' : '';
  return `${prefix}${primary.slice(start, end).trim()}${suffix}`;
}

export interface LocalChatDagDriver {
  getRoomNodes(roomKey: string): Promise<LocalChatDagNode[]>;
  putNodes(nodes: LocalChatDagNode[]): Promise<void>;
  getRoomEdges(roomKey: string): Promise<LocalChatDagEdge[]>;
  putEdges(edges: LocalChatDagEdge[]): Promise<void>;
  getRoomJobs(roomKey: string, jobKind?: LocalIngestJobKind, status?: LocalIngestJobStatus): Promise<LocalChatIngestJob[]>;
  putJobs(jobs: LocalChatIngestJob[]): Promise<void>;
  getRoomSearchDocs(roomKey: string): Promise<LocalChatSearchDocument[]>;
  putSearchDocs(docs: LocalChatSearchDocument[]): Promise<void>;
  getSyncMeta(roomKey: string): Promise<LocalChatSyncMeta | null>;
  putSyncMeta(meta: LocalChatSyncMeta): Promise<void>;
  listAllRoomKeys(): Promise<string[]>;
  deleteRoom(roomKey: string): Promise<void>;
}

/**
 * Deterministic in-memory driver used in SSR, unit tests, and private browsing environments
 * where IndexedDB is unavailable.
 */
export class InMemoryChatDagDriver implements LocalChatDagDriver {
  private nodes = new Map<string, LocalChatDagNode>();
  private edges = new Map<string, LocalChatDagEdge>();
  private jobs = new Map<number, LocalChatIngestJob>();
  private searchDocs = new Map<string, LocalChatSearchDocument>();
  private meta = new Map<string, LocalChatSyncMeta>();
  private nextJobId = 1;

  async getRoomNodes(roomKey: string): Promise<LocalChatDagNode[]> {
    const out: LocalChatDagNode[] = [];
    for (const n of this.nodes.values()) {
      if (n.roomKey === roomKey) out.push({ ...n, parentIds: [...n.parentIds], payload: { ...n.payload } });
    }
    return out;
  }

  async putNodes(nodes: LocalChatDagNode[]): Promise<void> {
    for (const n of nodes) {
      this.nodes.set(n.pk, { ...n, parentIds: [...n.parentIds], payload: { ...n.payload } });
    }
  }

  async getRoomEdges(roomKey: string): Promise<LocalChatDagEdge[]> {
    const out: LocalChatDagEdge[] = [];
    for (const e of this.edges.values()) {
      if (e.roomKey === roomKey) out.push({ ...e });
    }
    return out;
  }

  async putEdges(edges: LocalChatDagEdge[]): Promise<void> {
    for (const e of edges) {
      this.edges.set(e.pk, { ...e });
    }
  }

  async getRoomJobs(
    roomKey: string,
    jobKind?: LocalIngestJobKind,
    status?: LocalIngestJobStatus
  ): Promise<LocalChatIngestJob[]> {
    const out: LocalChatIngestJob[] = [];
    for (const j of this.jobs.values()) {
      if (j.roomKey !== roomKey) continue;
      if (jobKind && j.jobKind !== jobKind) continue;
      if (status && j.status !== status) continue;
      out.push({ ...j });
    }
    return out.sort((a, b) => (a.id || 0) - (b.id || 0));
  }

  async putJobs(jobs: LocalChatIngestJob[]): Promise<void> {
    for (const j of jobs) {
      const id = j.id ?? this.nextJobId++;
      this.jobs.set(id, { ...j, id });
    }
  }

  async getRoomSearchDocs(roomKey: string): Promise<LocalChatSearchDocument[]> {
    const out: LocalChatSearchDocument[] = [];
    for (const d of this.searchDocs.values()) {
      if (d.roomKey === roomKey) out.push({ ...d });
    }
    return out;
  }

  async putSearchDocs(docs: LocalChatSearchDocument[]): Promise<void> {
    for (const d of docs) {
      this.searchDocs.set(d.pk, { ...d });
    }
  }

  async getSyncMeta(roomKey: string): Promise<LocalChatSyncMeta | null> {
    const m = this.meta.get(roomKey);
    return m
      ? {
          ...m,
          headNodeIds: [...m.headNodeIds],
          syncedSegmentIds: [...m.syncedSegmentIds],
        }
      : null;
  }

  async putSyncMeta(meta: LocalChatSyncMeta): Promise<void> {
    this.meta.set(meta.roomKey, {
      ...meta,
      headNodeIds: [...meta.headNodeIds],
      syncedSegmentIds: [...meta.syncedSegmentIds],
    });
  }

  async listAllRoomKeys(): Promise<string[]> {
    const keys = new Set<string>();
    for (const n of this.nodes.values()) keys.add(n.roomKey);
    for (const k of this.meta.keys()) keys.add(k);
    return Array.from(keys);
  }

  async deleteRoom(roomKey: string): Promise<void> {
    for (const [k, v] of this.nodes.entries()) {
      if (v.roomKey === roomKey) this.nodes.delete(k);
    }
    for (const [k, v] of this.edges.entries()) {
      if (v.roomKey === roomKey) this.edges.delete(k);
    }
    for (const [k, v] of this.jobs.entries()) {
      if (v.roomKey === roomKey) this.jobs.delete(k);
    }
    for (const [k, v] of this.searchDocs.entries()) {
      if (v.roomKey === roomKey) this.searchDocs.delete(k);
    }
    this.meta.delete(roomKey);
  }
}

class IndexedDbChatDagDriver implements LocalChatDagDriver {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private fallback = new InMemoryChatDagDriver();
  private useFallback = false;

  private openDb(): Promise<IDBDatabase> {
    if (typeof indexedDB === 'undefined') {
      this.useFallback = true;
      return Promise.reject(new Error('IndexedDB unavailable'));
    }
    if (this.dbPromise) return this.dbPromise;

    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      try {
        const req = indexedDB.open(IDB_NAME, IDB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NODES)) {
            const s = db.createObjectStore(STORE_NODES, { keyPath: 'pk' });
            s.createIndex('by_room', 'roomKey', { unique: false });
          }
          if (!db.objectStoreNames.contains(STORE_EDGES)) {
            const s = db.createObjectStore(STORE_EDGES, { keyPath: 'pk' });
            s.createIndex('by_room', 'roomKey', { unique: false });
          }
          if (!db.objectStoreNames.contains(STORE_QUEUE)) {
            const s = db.createObjectStore(STORE_QUEUE, { keyPath: 'id', autoIncrement: true });
            s.createIndex('by_room', 'roomKey', { unique: false });
          }
          if (!db.objectStoreNames.contains(STORE_SEARCH)) {
            const s = db.createObjectStore(STORE_SEARCH, { keyPath: 'pk' });
            s.createIndex('by_room', 'roomKey', { unique: false });
          }
          if (!db.objectStoreNames.contains(STORE_META)) {
            db.createObjectStore(STORE_META, { keyPath: 'roomKey' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
          this.useFallback = true;
          this.dbPromise = null;
          reject(req.error || new Error('Failed opening IndexedDB'));
        };
      } catch (err) {
        this.useFallback = true;
        this.dbPromise = null;
        reject(err);
      }
    });

    return this.dbPromise;
  }

  private async getAllByRoom<T>(storeName: string, roomKey: string): Promise<T[]> {
    const db = await this.openDb();
    return new Promise<T[]>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const idx = store.index('by_room');
      const req = idx.getAll(IDBKeyRange.only(roomKey));
      req.onsuccess = () => resolve((req.result || []) as T[]);
      req.onerror = () => reject(req.error);
    });
  }

  private async putMany<T>(storeName: string, items: T[]): Promise<void> {
    if (items.length === 0) return;
    const db = await this.openDb();
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      for (const item of items) {
        store.put(item);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async getRoomNodes(roomKey: string): Promise<LocalChatDagNode[]> {
    if (this.useFallback) return this.fallback.getRoomNodes(roomKey);
    try {
      return await this.getAllByRoom<LocalChatDagNode>(STORE_NODES, roomKey);
    } catch {
      this.useFallback = true;
      return this.fallback.getRoomNodes(roomKey);
    }
  }

  async putNodes(nodes: LocalChatDagNode[]): Promise<void> {
    if (this.useFallback) return this.fallback.putNodes(nodes);
    try {
      await this.putMany(STORE_NODES, nodes);
    } catch {
      this.useFallback = true;
      await this.fallback.putNodes(nodes);
    }
  }

  async getRoomEdges(roomKey: string): Promise<LocalChatDagEdge[]> {
    if (this.useFallback) return this.fallback.getRoomEdges(roomKey);
    try {
      return await this.getAllByRoom<LocalChatDagEdge>(STORE_EDGES, roomKey);
    } catch {
      this.useFallback = true;
      return this.fallback.getRoomEdges(roomKey);
    }
  }

  async putEdges(edges: LocalChatDagEdge[]): Promise<void> {
    if (this.useFallback) return this.fallback.putEdges(edges);
    try {
      await this.putMany(STORE_EDGES, edges);
    } catch {
      this.useFallback = true;
      await this.fallback.putEdges(edges);
    }
  }

  async getRoomJobs(
    roomKey: string,
    jobKind?: LocalIngestJobKind,
    status?: LocalIngestJobStatus
  ): Promise<LocalChatIngestJob[]> {
    if (this.useFallback) return this.fallback.getRoomJobs(roomKey, jobKind, status);
    try {
      const all = await this.getAllByRoom<LocalChatIngestJob>(STORE_QUEUE, roomKey);
      return all
        .filter((j) => (!jobKind || j.jobKind === jobKind) && (!status || j.status === status))
        .sort((a, b) => (a.id || 0) - (b.id || 0));
    } catch {
      this.useFallback = true;
      return this.fallback.getRoomJobs(roomKey, jobKind, status);
    }
  }

  async putJobs(jobs: LocalChatIngestJob[]): Promise<void> {
    if (this.useFallback) return this.fallback.putJobs(jobs);
    try {
      await this.putMany(STORE_QUEUE, jobs);
    } catch {
      this.useFallback = true;
      await this.fallback.putJobs(jobs);
    }
  }

  async getRoomSearchDocs(roomKey: string): Promise<LocalChatSearchDocument[]> {
    if (this.useFallback) return this.fallback.getRoomSearchDocs(roomKey);
    try {
      return await this.getAllByRoom<LocalChatSearchDocument>(STORE_SEARCH, roomKey);
    } catch {
      this.useFallback = true;
      return this.fallback.getRoomSearchDocs(roomKey);
    }
  }

  async putSearchDocs(docs: LocalChatSearchDocument[]): Promise<void> {
    if (this.useFallback) return this.fallback.putSearchDocs(docs);
    try {
      await this.putMany(STORE_SEARCH, docs);
    } catch {
      this.useFallback = true;
      await this.fallback.putSearchDocs(docs);
    }
  }

  async getSyncMeta(roomKey: string): Promise<LocalChatSyncMeta | null> {
    if (this.useFallback) return this.fallback.getSyncMeta(roomKey);
    try {
      const db = await this.openDb();
      return await new Promise<LocalChatSyncMeta | null>((resolve, reject) => {
        const tx = db.transaction(STORE_META, 'readonly');
        const req = tx.objectStore(STORE_META).get(roomKey);
        req.onsuccess = () => resolve((req.result as LocalChatSyncMeta | undefined) || null);
        req.onerror = () => reject(req.error);
      });
    } catch {
      this.useFallback = true;
      return this.fallback.getSyncMeta(roomKey);
    }
  }

  async putSyncMeta(meta: LocalChatSyncMeta): Promise<void> {
    if (this.useFallback) return this.fallback.putSyncMeta(meta);
    try {
      await this.putMany(STORE_META, [meta]);
    } catch {
      this.useFallback = true;
      await this.fallback.putSyncMeta(meta);
    }
  }

  async listAllRoomKeys(): Promise<string[]> {
    if (this.useFallback) return this.fallback.listAllRoomKeys();
    try {
      const db = await this.openDb();
      return await new Promise<string[]>((resolve, reject) => {
        const tx = db.transaction([STORE_META, STORE_NODES], 'readonly');
        const keys = new Set<string>();
        const metaReq = tx.objectStore(STORE_META).getAllKeys();
        metaReq.onsuccess = () => {
          for (const k of metaReq.result || []) {
            if (typeof k === 'string' && k) keys.add(k);
          }
        };
        const nodesIdx = tx.objectStore(STORE_NODES).index('by_room');
        const cursorReq = nodesIdx.openKeyCursor(null, 'nextunique');
        cursorReq.onsuccess = () => {
          const c = cursorReq.result;
          if (c) {
            if (typeof c.key === 'string' && c.key) keys.add(c.key);
            c.continue();
          }
        };
        tx.oncomplete = () => resolve(Array.from(keys));
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      this.useFallback = true;
      return this.fallback.listAllRoomKeys();
    }
  }

  async deleteRoom(roomKey: string): Promise<void> {
    if (this.useFallback) return this.fallback.deleteRoom(roomKey);
    try {
      const db = await this.openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(
          [STORE_NODES, STORE_EDGES, STORE_QUEUE, STORE_SEARCH, STORE_META],
          'readwrite'
        );
        const deleteIndexedStore = (storeName: string) => {
          const store = tx.objectStore(storeName);
          const idx = store.index('by_room');
          const req = idx.openKeyCursor(IDBKeyRange.only(roomKey));
          req.onsuccess = () => {
            const cursor = req.result;
            if (cursor) {
              store.delete(cursor.primaryKey);
              cursor.continue();
            }
          };
        };
        deleteIndexedStore(STORE_NODES);
        deleteIndexedStore(STORE_EDGES);
        deleteIndexedStore(STORE_QUEUE);
        deleteIndexedStore(STORE_SEARCH);
        tx.objectStore(STORE_META).delete(roomKey);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('deleteRoom aborted'));
      });
    } catch {
      this.useFallback = true;
      await this.fallback.deleteRoom(roomKey);
    }
  }
}

function defaultSyncMeta(roomKey: string): LocalChatSyncMeta {
  return {
    roomKey,
    headNodeIds: [],
    maxLamportClock: 0,
    seededFromLegacyServer: false,
    lastMemWalCursor: null,
    syncedSegmentIds: [],
    lastMemWalPullAtMs: 0,
    lastMemWalPushAtMs: 0,
    lastDaemonMirrorAtMs: 0,
    durableReconcileVersion: 0,
  };
}

function stripPk<T extends { pk: string }>(obj: T): Omit<T, 'pk'> {
  const { pk: _pk, ...rest } = obj;
  return rest;
}

function hasExplicitCalendarDateLabel(ts?: string | null): boolean {
  if (!ts) return false;
  return (
    /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/i.test(ts) ||
    /\d{4}-\d{2}-\d{2}/.test(ts)
  );
}

/**
 * Detects undated `legacy_*` / `legacy_rec_*` records that received synthetic batch timestamps
 * (`Date.now() + idx * 10`) within a single migration burst, so they never masquerade
 * as newer calendar days (e.g. "Yesterday" / "Today") or pull older turns out of sequence.
 */
function findSyntheticLegacySeedNodeIds<
  T extends { createdAtMs: number; nodeId: string; displayTimestamp?: string | null },
>(nodes: T[]): Set<string> {
  const candidates = nodes
    .filter(
      (n) =>
        (n.nodeId.startsWith('legacy_rec_') || n.nodeId.startsWith('legacy_')) &&
        !hasExplicitCalendarDateLabel(n.displayTimestamp) &&
        Number.isFinite(n.createdAtMs) &&
        n.createdAtMs > 0
    )
    .sort((a, b) => a.createdAtMs - b.createdAtMs);

  const synthetic = new Set<string>();
  let cluster: T[] = [];
  const flush = () => {
    if (cluster.length >= 4) {
      const span = cluster[cluster.length - 1]!.createdAtMs - cluster[0]!.createdAtMs;
      // Synthetic migration batches stamp messages ~10ms apart (well under 150ms/msg average);
      // real user/agent voice turns take ~1s+ per message so they are never stripped.
      if (span <= cluster.length * 150) {
        for (const item of cluster) synthetic.add(item.nodeId);
      }
    }
    cluster = [];
  };

  for (const node of candidates) {
    if (
      cluster.length === 0 ||
      node.createdAtMs - cluster[cluster.length - 1]!.createdAtMs <= 600
    ) {
      cluster.push(node);
    } else {
      flush();
      cluster.push(node);
    }
  }
  flush();
  return synthetic;
}

function resolveChronologicalSortMs(
  node: {
    lamportClock: number;
    createdAtMs: number;
    nodeId: string;
  },
  syntheticSeedIds: Set<string>
): number {
  if (syntheticSeedIds.has(node.nodeId)) return 0;
  return Number.isFinite(node.createdAtMs) && node.createdAtMs > 0 ? node.createdAtMs : 0;
}

function sortDagNodesDeterministic<
  T extends {
    lamportClock: number;
    createdAtMs: number;
    nodeId: string;
    role?: string | null;
    parentIds?: ReadonlyArray<string> | null;
    displayTimestamp?: string | null;
  },
>(nodes: T[], syntheticSeedIds?: Set<string>): T[] {
  const synthetic = syntheticSeedIds ?? findSyntheticLegacySeedNodeIds(nodes);
  return [...nodes].sort((a, b) => {
    const aMs = resolveChronologicalSortMs(a, synthetic);
    const bMs = resolveChronologicalSortMs(b, synthetic);
    if (aMs !== bMs) return aMs - bMs;
    const causalCmp = compareSameTimestampChatOrder(
      { id: a.nodeId, role: a.role, parentIds: a.parentIds },
      { id: b.nodeId, role: b.role, parentIds: b.parentIds }
    );
    if (causalCmp !== 0) return causalCmp;
    if (a.lamportClock !== b.lamportClock) return a.lamportClock - b.lamportClock;
    return a.nodeId.localeCompare(b.nodeId);
  });
}

/**
 * Detects live-progress checklist text (e.g. `Sending 1 XLM to @test2…\n✓ ...\n• Generating ...`)
 * so finalized replies (even when shorter than the multi-line checklist) always supersede it.
 */
export function isInProgressChecklistText(text: string): boolean {
  const t = String(text || '').trim();
  if (!t) return false;
  return (
    /(?:^|\n)•\s+.+(?:…|\.\.\.)\s*$/m.test(t) ||
    /^(?:Sending|Swapping|Bridging)\s+.+(?:…|\.\.\.)(?:\n|$)/i.test(t)
  );
}

/**
 * Decides whether `incomingText` should replace `existingText` for the same chat DAG node ID.
 * Prevents multi-step live progress checklists from getting stuck when the finalized confirmation
 * (or error / Passkey prompt) is shorter than the intermediate checklist string.
 */
export function shouldUpgradeDagNodeText(params: {
  existingText: string;
  incomingText: string;
  existingHasReceipts: boolean;
  incomingHasReceipts: boolean;
  isLiveLocalUpdate?: boolean;
}): boolean {
  const existing = String(params.existingText || '');
  const incoming = String(params.incomingText || '').trim();
  if (!incoming || incoming === existing) return false;
  if (params.isLiveLocalUpdate) return true;
  if (existing.startsWith('[')) return true;

  const existingInProgress = isInProgressChecklistText(existing);
  const incomingInProgress = isInProgressChecklistText(incoming);
  if (existingInProgress && !incomingInProgress) return true;
  if (incomingInProgress && !existingInProgress) return false;

  if (!params.existingHasReceipts && params.incomingHasReceipts) return true;
  if (params.existingHasReceipts && !params.incomingHasReceipts) return false;

  return incoming.length > existing.length;
}

function mergeNodePayloads(
  existing: Record<string, any>,
  incoming: Record<string, any>
): { payload: Record<string, any>; changed: boolean } {
  let changed = false;
  const next = { ...existing };

  for (const key of ['receipts', 'charts', 'steps'] as const) {
    const incArr = incoming[key];
    const exArr = existing[key];
    if (Array.isArray(incArr) && incArr.length > 0 && (!Array.isArray(exArr) || incArr.length > exArr.length)) {
      next[key] = incArr;
      changed = true;
    }
  }

  for (const key of ['nftArtStudio', 'a2uiSurfaces', 'workerTrace', 'pendingZkIntentId', 'fromLiveTool', 'vaultEvent'] as const) {
    if (incoming[key] !== undefined && existing[key] === undefined) {
      next[key] = incoming[key];
      changed = true;
    }
  }

  return { payload: next, changed };
}

export class LocalChatDagEngine {
  private readonly roomLocks = new Map<string, Promise<any>>();

  constructor(private readonly driver: LocalChatDagDriver) {}

  private withRoomLock<T>(roomKey: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.roomLocks.get(roomKey) || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    this.roomLocks.set(
      roomKey,
      next.finally(() => {
        if (this.roomLocks.get(roomKey) === next) {
          this.roomLocks.delete(roomKey);
        }
      })
    );
    return next;
  }

  async getSyncMeta(roomKey: string): Promise<LocalChatSyncMeta> {
    if (!roomKey) return defaultSyncMeta('');
    return (await this.driver.getSyncMeta(roomKey)) || defaultSyncMeta(roomKey);
  }

  async updateSyncMeta(
    roomKey: string,
    patch: Partial<Omit<LocalChatSyncMeta, 'roomKey'>>
  ): Promise<LocalChatSyncMeta> {
    return this.withRoomLock(roomKey, async () => {
      const current = (await this.driver.getSyncMeta(roomKey)) || defaultSyncMeta(roomKey);
      const updated: LocalChatSyncMeta = {
        ...current,
        ...patch,
        roomKey,
      };
      await this.driver.putSyncMeta(updated);
      return updated;
    });
  }

  /**
   * Ingests client/legacy messages into local `chat_dag_nodes` + `chat_dag_edges`,
   * enqueues outbox jobs in `chat_ingest_queue`, and immediately drains local indexing
   * into `chat_search_index`.
   */
  async ingestMessages(params: {
    roomKey: string;
    userAddress?: string | null;
    userGmail?: string | null;
    vaultId?: string | null;
    sessionId?: string | null;
    source: 'live' | 'legacy_seed' | 'daemon_mirror' | 'memwal_restore';
    messages: ReadonlyArray<Record<string, any>>;
    enqueueMemWalSync?: boolean;
  }): Promise<{ insertedCount: number; updatedCount: number; totalNodes: number }> {
    const roomKey = params.roomKey.trim().toLowerCase();
    if (!roomKey || params.messages.length === 0) {
      return { insertedCount: 0, updatedCount: 0, totalNodes: 0 };
    }

    const result = await this.withRoomLock(roomKey, async () => {
      const [existingNodes, existingEdges, existingJobs, metaRaw] = await Promise.all([
        this.driver.getRoomNodes(roomKey),
        this.driver.getRoomEdges(roomKey),
        this.driver.getRoomJobs(roomKey),
        this.driver.getSyncMeta(roomKey),
      ]);

      const meta = metaRaw || defaultSyncMeta(roomKey);
      const nodesById = new Map<string, LocalChatDagNode>();
      const nodesByHash = new Map<string, LocalChatDagNode>();
      let maxClock = meta.maxLamportClock;

      for (const n of existingNodes) {
        nodesById.set(n.nodeId, n);
        nodesByHash.set(n.contentHash, n);
        if (n.lamportClock > maxClock) maxClock = n.lamportClock;
      }

      const edgePks = new Set(existingEdges.map((e) => e.pk));
      const pendingJobKeys = new Set(
        existingJobs
          .filter((j) => j.status === 'pending' || j.status === 'processing')
          .map((j) => `${j.nodeId}::${j.jobKind}`)
      );

      const nodesToPut: LocalChatDagNode[] = [];
      const edgesToPut: LocalChatDagEdge[] = [];
      const jobsToPut: LocalChatIngestJob[] = [];

      let insertedCount = 0;
      let updatedCount = 0;
      const nowMs = Date.now();
      const baseMs = nowMs - params.messages.length * 10;

      // Pre-compute anchored millisecond timestamps for every message in the batch so undated
      // legacy turns NEVER get stamped with `Date.now()` after real dated messages, and live
      // messages always maintain strict +1ms split-millisecond monotonicity.
      const batchExplicitMs: Array<number | null> = params.messages.map((m) =>
        m &&
        typeof m === 'object' &&
        typeof m.createdAtMs === 'number' &&
        Number.isFinite(m.createdAtMs) &&
        m.createdAtMs > 0
          ? Math.trunc(m.createdAtMs)
          : null
      );
      const batchResolvedMs: number[] = new Array(params.messages.length);
      let scanIdx = 0;
      while (scanIdx < params.messages.length) {
        if (batchExplicitMs[scanIdx] !== null) {
          batchResolvedMs[scanIdx] = batchExplicitMs[scanIdx]!;
          scanIdx += 1;
          continue;
        }
        const runStart = scanIdx;
        while (scanIdx < params.messages.length && batchExplicitMs[scanIdx] === null) {
          scanIdx += 1;
        }
        const runLen = scanIdx - runStart;
        const leftMs = runStart > 0 ? batchResolvedMs[runStart - 1]! : null;
        const rightMs = scanIdx < params.messages.length ? batchExplicitMs[scanIdx]! : null;
        for (let k = 0; k < runLen; k += 1) {
          if (leftMs !== null && rightMs !== null && rightMs > leftMs) {
            const span = rightMs - leftMs;
            const step = Math.max(1, Math.floor(span / (runLen + 1)));
            batchResolvedMs[runStart + k] = Math.min(rightMs - (runLen - k), leftMs + step * (k + 1));
          } else if (rightMs !== null) {
            // Undated messages preceding an earlier dated anchor stay strictly before that anchor
            batchResolvedMs[runStart + k] = Math.max(1, rightMs - (runLen - k) * 10);
          } else if (leftMs !== null) {
            batchResolvedMs[runStart + k] = leftMs + k + 1;
          } else {
            batchResolvedMs[runStart + k] = baseMs + (runStart + k) * 10;
          }
        }
      }
      // Guarantee strict split-millisecond separation on exact same-ms ties within the batch
      for (let i = 1; i < batchResolvedMs.length; i += 1) {
        if (batchResolvedMs[i] === batchResolvedMs[i - 1]) {
          batchResolvedMs[i] = batchResolvedMs[i - 1]! + 1;
        }
      }

      let prevNodeId: string | null =
        meta.headNodeIds.length > 0 ? meta.headNodeIds[meta.headNodeIds.length - 1]! : null;
      let prevRole: string | null = prevNodeId ? nodesById.get(prevNodeId)?.role || null : null;

      const legacySignatureOccurrences = new Map<string, number>();
      const shouldSyncMemWal =
        params.enqueueMemWalSync ??
        (params.source !== 'memwal_restore' && params.source !== 'daemon_mirror');

      for (let idx = 0; idx < params.messages.length; idx += 1) {
        const msg = params.messages[idx];
        if (!msg || typeof msg !== 'object') continue;

        const text = String(msg.text || msg.content || '').trim();
        const receipts = Array.isArray(msg.receipts) ? msg.receipts : undefined;
        const charts = Array.isArray(msg.charts) ? msg.charts : undefined;
        const steps = Array.isArray(msg.steps) ? msg.steps : undefined;
        const nftArtStudio = msg.nftArtStudio && typeof msg.nftArtStudio === 'object' ? msg.nftArtStudio : undefined;
        const a2uiSurfaces =
          Array.isArray(msg.a2uiSurfaces) && msg.a2uiSurfaces.length > 0
            ? msg.a2uiSurfaces
            : undefined;
        const workerTrace = msg.workerTrace && typeof msg.workerTrace === 'object' ? msg.workerTrace : undefined;
        const pendingZkIntentId =
          typeof msg.pendingZkIntentId === 'string' && msg.pendingZkIntentId.trim()
            ? msg.pendingZkIntentId.trim()
            : undefined;

        if (
          !text &&
          (!receipts || receipts.length === 0) &&
          (!charts || charts.length === 0) &&
          !nftArtStudio &&
          !a2uiSurfaces
        ) {
          continue;
        }

        const role: LocalDagRole =
          String(msg.role || '').toLowerCase() === 'user'
            ? 'user'
            : String(msg.role || '').toLowerCase() === 'system'
              ? 'system'
              : 'agent';
        const nodeKind = inferLocalNodeKind(msg);
        const explicitId = typeof msg.id === 'string' && msg.id.trim() ? msg.id.trim() : '';
        const explicitMs =
          typeof msg.createdAtMs === 'number' && Number.isFinite(msg.createdAtMs) && msg.createdAtMs > 0
            ? Math.trunc(msg.createdAtMs)
            : null;
        const displayTimestamp =
          typeof msg.timestamp === 'string' && msg.timestamp.trim() ? msg.timestamp.trim() : null;
        const txDigests = extractTxDigestsFromMessage(msg);

        let ordinalKey: string | undefined;
        if (!explicitId) {
          const baseSig = `${role}|${nodeKind}|${text.replace(/\s+/g, ' ')}|${txDigests.slice().sort().join(',')}`;
          const occ = (legacySignatureOccurrences.get(baseSig) || 0) + 1;
          legacySignatureOccurrences.set(baseSig, occ);
          ordinalKey = explicitMs
            ? `ms:${explicitMs}#${occ}`
            : displayTimestamp
              ? `ts:${displayTimestamp}#${occ}`
              : `legacy#${occ}`;
        }

        const contentHash = computeLocalDagContentHash({
          role,
          nodeKind,
          contentText: text || `[${nodeKind}]`,
          txDigests,
          ordinalKey,
        });

        const nodeId = explicitId || `legacy_${contentHash.slice(0, 24)}`;
        const incomingPayload: Record<string, any> = {
          ...(receipts && receipts.length > 0 ? { receipts } : {}),
          ...(charts && charts.length > 0 ? { charts } : {}),
          ...(steps && steps.length > 0 ? { steps } : {}),
          ...(nftArtStudio ? { nftArtStudio } : {}),
          ...(a2uiSurfaces ? { a2uiSurfaces } : {}),
          ...(workerTrace ? { workerTrace } : {}),
          ...(pendingZkIntentId ? { pendingZkIntentId } : {}),
          ...(msg.fromLiveTool ? { fromLiveTool: true } : {}),
        };

        const existingNode = nodesById.get(nodeId) || (!explicitId ? nodesByHash.get(contentHash) : undefined);
        if (existingNode) {
          const mergedPayload = mergeNodePayloads(existingNode.payload || {}, incomingPayload);
          const textUpgraded = shouldUpgradeDagNodeText({
            existingText: existingNode.contentText,
            incomingText: text,
            existingHasReceipts: Boolean(
              Array.isArray(existingNode.payload?.receipts) && existingNode.payload.receipts.length > 0
            ),
            incomingHasReceipts: Boolean(receipts && receipts.length > 0),
            isLiveLocalUpdate: params.source === 'live' && Boolean(explicitId),
          });
          const incomingMsCandidate = explicitMs ?? null;
          const timestampRepaired =
            incomingMsCandidate !== null &&
            (!existingNode.createdAtMs ||
              existingNode.createdAtMs <= 0 ||
              incomingMsCandidate < existingNode.createdAtMs);
          const displayTsUpgraded = Boolean(displayTimestamp && !existingNode.displayTimestamp);
          if (mergedPayload.changed || textUpgraded || timestampRepaired || displayTsUpgraded) {
            const nextText = textUpgraded ? text : existingNode.contentText;
            const nextKind: LocalDagNodeKind =
              mergedPayload.payload.receipts?.length > 0 ? 'tx_receipt' : existingNode.nodeKind;
            const upgraded: LocalChatDagNode = {
              ...existingNode,
              createdAtMs: timestampRepaired ? incomingMsCandidate! : existingNode.createdAtMs,
              displayTimestamp: displayTsUpgraded ? displayTimestamp : existingNode.displayTimestamp,
              contentText: nextText,
              payload: mergedPayload.payload,
              nodeKind: nextKind,
              contentHash: textUpgraded
                ? computeLocalDagContentHash({
                    role: existingNode.role,
                    nodeKind: nextKind,
                    contentText: nextText,
                    txDigests,
                    ordinalKey,
                  })
                : existingNode.contentHash,
            };
            nodesById.set(upgraded.nodeId, upgraded);
            nodesToPut.push(upgraded);
            updatedCount += 1;

            const idxKey = `${upgraded.nodeId}::index`;
            if (!pendingJobKeys.has(idxKey)) {
              pendingJobKeys.add(idxKey);
              jobsToPut.push({
                roomKey,
                nodeId: upgraded.nodeId,
                jobKind: 'index',
                status: 'pending',
                attempts: 0,
                createdAtMs: nowMs,
                updatedAtMs: nowMs,
              });
            }
            if (shouldSyncMemWal) {
              const syncKey = `${upgraded.nodeId}::memwal_sync`;
              if (!pendingJobKeys.has(syncKey)) {
                pendingJobKeys.add(syncKey);
                jobsToPut.push({
                  roomKey,
                  nodeId: upgraded.nodeId,
                  jobKind: 'memwal_sync',
                  status: 'pending',
                  attempts: 0,
                  createdAtMs: nowMs,
                  updatedAtMs: nowMs,
                });
              }
            }
          }
          prevNodeId = existingNode.nodeId;
          prevRole = existingNode.role;
          continue;
        }

        const explicitParents = Array.isArray(msg.parentIds)
          ? msg.parentIds.filter((p: unknown): p is string => typeof p === 'string' && p.trim().length > 0)
          : [];
        const parentIds =
          explicitParents.length > 0
            ? explicitParents
            : prevNodeId && prevNodeId !== nodeId
              ? [prevNodeId]
              : [];

        maxClock += 1;
        const explicitClock =
          typeof msg.lamportClock === 'number' && Number.isFinite(msg.lamportClock) && msg.lamportClock > 0
            ? Math.trunc(msg.lamportClock)
            : null;
        if (explicitClock && explicitClock > maxClock) {
          maxClock = explicitClock;
        }

        const prevNodeMs = prevNodeId ? nodesById.get(prevNodeId)?.createdAtMs || 0 : 0;
        let createdAtMs = batchResolvedMs[idx] ?? (explicitMs ?? baseMs + idx * 10);
        if (params.source === 'live' && prevNodeMs > 0 && createdAtMs === prevNodeMs) {
          createdAtMs = prevNodeMs + 1;
        }
        const edgeKind: LocalDagEdgeKind =
          prevRole === 'user' && role === 'agent' ? 'replies_to' : 'follows';

        const newNode: LocalChatDagNode = {
          pk: `${roomKey}::${nodeId}`,
          nodeId,
          roomKey,
          userAddress: params.userAddress || null,
          userGmail: params.userGmail || null,
          vaultId: params.vaultId || null,
          nodeKind,
          role,
          parentIds,
          lamportClock: maxClock,
          createdAtMs,
          displayTimestamp,
          contentText: text || `[${nodeKind}]`,
          payload: incomingPayload,
          contentHash,
          source: params.source,
          sessionId: params.sessionId || null,
        };

        nodesById.set(nodeId, newNode);
        nodesByHash.set(contentHash, newNode);
        nodesToPut.push(newNode);
        insertedCount += 1;

        for (const pid of parentIds) {
          if (!pid || pid === nodeId) continue;
          const epk = `${roomKey}::${pid}::${nodeId}::${edgeKind}`;
          if (!edgePks.has(epk)) {
            edgePks.add(epk);
            edgesToPut.push({
              pk: epk,
              roomKey,
              parentId: pid,
              childId: nodeId,
              edgeKind,
            });
          }
        }

        const idxKey = `${nodeId}::index`;
        if (!pendingJobKeys.has(idxKey)) {
          pendingJobKeys.add(idxKey);
          jobsToPut.push({
            roomKey,
            nodeId,
            jobKind: 'index',
            status: 'pending',
            attempts: 0,
            createdAtMs: nowMs,
            updatedAtMs: nowMs,
          });
        }

        if (shouldSyncMemWal) {
          const syncKey = `${nodeId}::memwal_sync`;
          if (!pendingJobKeys.has(syncKey)) {
            pendingJobKeys.add(syncKey);
            jobsToPut.push({
              roomKey,
              nodeId,
              jobKind: 'memwal_sync',
              status: 'pending',
              attempts: 0,
              createdAtMs: nowMs,
              updatedAtMs: nowMs,
            });
          }
        }

        prevNodeId = nodeId;
        prevRole = role;
      }

      if (nodesToPut.length > 0) await this.driver.putNodes(nodesToPut);
      if (edgesToPut.length > 0) await this.driver.putEdges(edgesToPut);
      if (jobsToPut.length > 0) await this.driver.putJobs(jobsToPut);

      if (nodesToPut.length > 0 || params.source === 'legacy_seed') {
        const nextHeads = prevNodeId ? [prevNodeId] : meta.headNodeIds;
        await this.driver.putSyncMeta({
          ...meta,
          headNodeIds: nextHeads,
          maxLamportClock: maxClock,
          seededFromLegacyServer: meta.seededFromLegacyServer || params.source === 'legacy_seed',
        });
      }

      return {
        insertedCount,
        updatedCount,
        totalNodes: nodesById.size,
      };
    });

    if (result.insertedCount > 0 || result.updatedCount > 0) {
      await this.drainLocalIndexQueue(roomKey);
    }

    return result;
  }

  /**
   * Imports portable DAG segments (from MemWal cross-device restore or `~/.iwallet/chat-dag` local daemon)
   * idempotently into `chat_dag_nodes` + `chat_dag_edges`, then indexes them into `chat_search_index`.
   */
  async ingestPortableSegments(params: {
    roomKey: string;
    segments: ReadonlyArray<ChatDagPortableSegment>;
    source: 'memwal_restore' | 'daemon_mirror';
    nextMemWalCursor?: string | null;
  }): Promise<{ insertedNodes: number; updatedNodes: number; insertedEdges: number }> {
    const roomKey = params.roomKey.trim().toLowerCase();
    if (!roomKey || params.segments.length === 0) {
      if (roomKey && params.nextMemWalCursor) {
        await this.updateSyncMeta(roomKey, {
          lastMemWalCursor: params.nextMemWalCursor,
          lastMemWalPullAtMs: Date.now(),
        });
      }
      return { insertedNodes: 0, updatedNodes: 0, insertedEdges: 0 };
    }

    const res = await this.withRoomLock(roomKey, async () => {
      const [existingNodes, existingEdges, existingJobs, metaRaw] = await Promise.all([
        this.driver.getRoomNodes(roomKey),
        this.driver.getRoomEdges(roomKey),
        this.driver.getRoomJobs(roomKey),
        this.driver.getSyncMeta(roomKey),
      ]);

      const meta = metaRaw || defaultSyncMeta(roomKey);
      const nodesById = new Map(existingNodes.map((n) => [n.nodeId, n]));
      const nodesByHash = new Map(
        existingNodes.filter((n) => Boolean(n.contentHash)).map((n) => [n.contentHash, n])
      );
      const edgePks = new Set(existingEdges.map((e) => e.pk));
      const pendingIdxKeys = new Set(
        existingJobs
          .filter((j) => j.jobKind === 'index' && (j.status === 'pending' || j.status === 'processing'))
          .map((j) => j.nodeId)
      );

      const nodesToPut: LocalChatDagNode[] = [];
      const edgesToPut: LocalChatDagEdge[] = [];
      const jobsToPut: LocalChatIngestJob[] = [];
      const syncedSegSet = new Set(meta.syncedSegmentIds);
      let maxClock = meta.maxLamportClock;
      const nowMs = Date.now();
      let insertedNodesCount = 0;
      let updatedNodesCount = 0;

      for (const seg of params.segments) {
        if (seg.segmentId) syncedSegSet.add(seg.segmentId);
        const segBaseMs =
          typeof seg.createdAtMs === 'number' && Number.isFinite(seg.createdAtMs) && seg.createdAtMs > 0
            ? Math.trunc(seg.createdAtMs)
            : nowMs;

        for (let rawIdx = 0; rawIdx < (seg.nodes || []).length; rawIdx += 1) {
          const rawNode = seg.nodes[rawIdx];
          if (!rawNode?.nodeId) continue;
          const incomingMs =
            typeof rawNode.createdAtMs === 'number' &&
            Number.isFinite(rawNode.createdAtMs) &&
            rawNode.createdAtMs > 0
              ? Math.trunc(rawNode.createdAtMs)
              : segBaseMs + rawIdx;
          const safeContentHash =
            rawNode.contentHash ||
            computeLocalDagContentHash({
              role: rawNode.role || 'agent',
              nodeKind: rawNode.nodeKind || 'agent_reply',
              contentText: rawNode.contentText || '',
              ordinalKey: rawNode.nodeId,
            });
          const existing =
            nodesById.get(rawNode.nodeId) ||
            (rawNode.nodeId.startsWith('legacy_') ? nodesByHash.get(safeContentHash) : undefined);
          if (existing) {
            const merged = mergeNodePayloads(existing.payload || {}, rawNode.payload || {});
            const incomingText = String(rawNode.contentText || '').trim();
            const textUpgraded = shouldUpgradeDagNodeText({
              existingText: existing.contentText,
              incomingText,
              existingHasReceipts: Boolean(
                Array.isArray(existing.payload?.receipts) && existing.payload.receipts.length > 0
              ),
              incomingHasReceipts: Boolean(
                Array.isArray(rawNode.payload?.receipts) && rawNode.payload.receipts.length > 0
              ),
              isLiveLocalUpdate: false,
            });
            const timestampConverged =
              incomingMs > 0 &&
              (!existing.createdAtMs || existing.createdAtMs <= 0 || incomingMs < existing.createdAtMs);
            const displayTsUpgraded = Boolean(rawNode.displayTimestamp && !existing.displayTimestamp);
            if (merged.changed || textUpgraded || timestampConverged || displayTsUpgraded) {
              const updatedNode: LocalChatDagNode = {
                ...existing,
                createdAtMs: timestampConverged ? incomingMs : existing.createdAtMs,
                displayTimestamp: displayTsUpgraded
                  ? rawNode.displayTimestamp
                  : existing.displayTimestamp,
                contentText: textUpgraded ? incomingText : existing.contentText,
                payload: merged.payload,
                nodeKind:
                  merged.payload.receipts?.length > 0 ? 'tx_receipt' : existing.nodeKind,
                contentHash: textUpgraded ? safeContentHash : existing.contentHash,
              };
              nodesById.set(updatedNode.nodeId, updatedNode);
              nodesByHash.set(updatedNode.contentHash, updatedNode);
              nodesToPut.push(updatedNode);
              updatedNodesCount += 1;
              if (!pendingIdxKeys.has(updatedNode.nodeId)) {
                pendingIdxKeys.add(updatedNode.nodeId);
                jobsToPut.push({
                  roomKey,
                  nodeId: updatedNode.nodeId,
                  jobKind: 'index',
                  status: 'pending',
                  attempts: 0,
                  createdAtMs: nowMs,
                  updatedAtMs: nowMs,
                });
              }
            }
            continue;
          }

          const nodeRecord: LocalChatDagNode = {
            ...rawNode,
            createdAtMs: incomingMs,
            contentHash: safeContentHash,
            pk: `${roomKey}::${rawNode.nodeId}`,
            roomKey,
          };
          nodesById.set(nodeRecord.nodeId, nodeRecord);
          nodesByHash.set(nodeRecord.contentHash, nodeRecord);
          nodesToPut.push(nodeRecord);
          insertedNodesCount += 1;
          if (nodeRecord.lamportClock > maxClock) {
            maxClock = nodeRecord.lamportClock;
          }
          if (!pendingIdxKeys.has(nodeRecord.nodeId)) {
            pendingIdxKeys.add(nodeRecord.nodeId);
            jobsToPut.push({
              roomKey,
              nodeId: nodeRecord.nodeId,
              jobKind: 'index',
              status: 'pending',
              attempts: 0,
              createdAtMs: nowMs,
              updatedAtMs: nowMs,
            });
          }
        }

        for (const rawEdge of seg.edges || []) {
          if (!rawEdge?.parentId || !rawEdge?.childId) continue;
          const edgeKind = rawEdge.edgeKind || 'follows';
          const pk = `${roomKey}::${rawEdge.parentId}::${rawEdge.childId}::${edgeKind}`;
          if (!edgePks.has(pk)) {
            edgePks.add(pk);
            edgesToPut.push({
              pk,
              roomKey,
              parentId: rawEdge.parentId,
              childId: rawEdge.childId,
              edgeKind,
            });
          }
        }
      }

      if (nodesToPut.length > 0) await this.driver.putNodes(nodesToPut);
      if (edgesToPut.length > 0) await this.driver.putEdges(edgesToPut);
      if (jobsToPut.length > 0) await this.driver.putJobs(jobsToPut);

      const orderedAll = sortDagNodesDeterministic(Array.from(nodesById.values()));
      const latestHead = orderedAll.length > 0 ? [orderedAll[orderedAll.length - 1]!.nodeId] : meta.headNodeIds;

      await this.driver.putSyncMeta({
        ...meta,
        headNodeIds: latestHead,
        maxLamportClock: maxClock,
        syncedSegmentIds: Array.from(syncedSegSet).slice(-4000),
        lastMemWalCursor: params.nextMemWalCursor ?? meta.lastMemWalCursor,
        lastMemWalPullAtMs:
          params.source === 'memwal_restore' ? nowMs : meta.lastMemWalPullAtMs,
        ...(params.source === 'memwal_restore' && existingNodes.length === 0
          ? { durableReconcileVersion: DURABLE_RECONCILE_VERSION }
          : {}),
      });

      return {
        insertedNodes: insertedNodesCount,
        updatedNodes: updatedNodesCount,
        insertedEdges: edgesToPut.length,
      };
    });

    if (res.insertedNodes > 0 || res.updatedNodes > 0 || res.insertedEdges > 0) {
      await this.drainLocalIndexQueue(roomKey);
    }

    return res;
  }

  /**
   * Drains pending `index` jobs in `chat_ingest_queue`, walking 1-hop causal edges
   * (`chat_dag_edges`) and writing weighted search documents into `chat_search_index`.
   */
  async drainLocalIndexQueue(roomKey: string): Promise<number> {
    if (!roomKey) return 0;
    return this.withRoomLock(roomKey, async () => {
      const pendingJobs = await this.driver.getRoomJobs(roomKey, 'index', 'pending');
      if (pendingJobs.length === 0) return 0;

      const [nodes, edges] = await Promise.all([
        this.driver.getRoomNodes(roomKey),
        this.driver.getRoomEdges(roomKey),
      ]);

      const nodesById = new Map(nodes.map((n) => [n.nodeId, stripPk(n)]));
      const parentsByChild = new Map<string, string[]>();
      const childrenByParent = new Map<string, string[]>();

      for (const e of edges) {
        const pList = parentsByChild.get(e.childId) || [];
        pList.push(e.parentId);
        parentsByChild.set(e.childId, pList);

        const cList = childrenByParent.get(e.parentId) || [];
        cList.push(e.childId);
        childrenByParent.set(e.parentId, cList);
      }

      // Also expand 1-hop neighbors so if an agent reply arrives after a user prompt,
      // the parent user prompt's causalContextText is refreshed too.
      const targetNodeIds = new Set<string>();
      for (const j of pendingJobs) {
        targetNodeIds.add(j.nodeId);
        for (const pId of parentsByChild.get(j.nodeId) || []) {
          targetNodeIds.add(pId);
        }
      }

      const docsToPut: LocalChatSearchDocument[] = [];
      for (const nodeId of targetNodeIds) {
        const node = nodesById.get(nodeId);
        if (!node) continue;
        const parents = (parentsByChild.get(nodeId) || node.parentIds || [])
          .map((id) => nodesById.get(id))
          .filter((n): n is Omit<LocalChatDagNode, 'pk'> => Boolean(n));
        const children = (childrenByParent.get(nodeId) || [])
          .map((id) => nodesById.get(id))
          .filter((n): n is Omit<LocalChatDagNode, 'pk'> => Boolean(n));

        docsToPut.push(extractLocalSearchDocument(node, { parents, children }));
      }

      if (docsToPut.length > 0) {
        await this.driver.putSearchDocs(docsToPut);
      }

      const nowMs = Date.now();
      const ackedJobs: LocalChatIngestJob[] = pendingJobs.map((j) => ({
        ...j,
        status: 'done',
        attempts: j.attempts + 1,
        updatedAtMs: nowMs,
      }));
      await this.driver.putJobs(ackedJobs);

      return pendingJobs.length;
    });
  }

  /**
   * Reconstructs ordered chat messages from local `chat_dag_nodes` (unbounded local storage,
   * optional `maxMessages` slice for active stage rendering).
   */
  async reconstructRoomMessages(
    roomKey: string,
    opts?: { maxMessages?: number }
  ): Promise<Array<Record<string, any>>> {
    if (!roomKey) return [];
    const nodes = await this.driver.getRoomNodes(roomKey.trim().toLowerCase());
    if (nodes.length === 0) return [];
    const syntheticSeedIds = findSyntheticLegacySeedNodeIds(nodes);
    const ordered = sortDagNodesDeterministic(nodes, syntheticSeedIds);
    const sliced =
      opts?.maxMessages && opts.maxMessages > 0 && ordered.length > opts.maxMessages
        ? ordered.slice(-opts.maxMessages)
        : ordered;
    return sliced.map((n) =>
      mapLocalDagNodeToChatMessage(stripPk(n), {
        omitSyntheticTimestamp: syntheticSeedIds.has(n.nodeId),
      })
    );
  }

  /**
   * Searches local `chat_search_index` on the device with weighted FTS (`weightA/B/C`),
   * 1-hop `causalContextText`, exact/prefix `tx_digest` & `0x` object lookup, and
   * character 3-gram fuzzy matching (`trigram`).
   */
  async searchIndex(params: {
    roomKey: string;
    query: string;
    filter: ChatSearchFilter;
    limit?: number;
    beforeClock?: number | null;
  }): Promise<ServerChatSearchResponse> {
    const roomKey = params.roomKey.trim().toLowerCase();
    const emptyCounts: ChatSearchCategoryCounts = {
      all: 0,
      transactions: 0,
      transfers: 0,
      swaps: 0,
      launches: 0,
      charts: 0,
    };
    if (!roomKey) {
      return { ok: true, schemaReady: true, results: [], counts: emptyCounts };
    }

    await this.drainLocalIndexQueue(roomKey);
    const [docs, allJobs] = await Promise.all([
      this.driver.getRoomSearchDocs(roomKey),
      this.driver.getRoomJobs(roomKey, 'index'),
    ]);

    const counts: ChatSearchCategoryCounts = {
      all: docs.length,
      transactions: 0,
      transfers: 0,
      swaps: 0,
      launches: 0,
      charts: 0,
    };
    for (const d of docs) {
      if (d.hasTransaction) counts.transactions += 1;
      if (d.txTypes.some((t) => TRANSFER_TYPES.has(t))) counts.transfers += 1;
      if (d.txTypes.some((t) => SWAP_TYPES.has(t))) counts.swaps += 1;
      if (d.txTypes.some((t) => LAUNCH_TYPES.has(t))) counts.launches += 1;
      if (d.hasChart) counts.charts += 1;
    }

    const queueStats = {
      pending: 0,
      processing: 0,
      done: 0,
      deadLetter: 0,
    };
    for (const j of allJobs) {
      if (j.status === 'pending') queueStats.pending += 1;
      else if (j.status === 'processing') queueStats.processing += 1;
      else if (j.status === 'done') queueStats.done += 1;
      else if (j.status === 'dead_letter') queueStats.deadLetter += 1;
    }

    const query = String(params.query || '').trim();
    const filter = params.filter || 'all';
    const limit = Math.min(Math.max(params.limit || 40, 1), 100);
    const beforeClock = params.beforeClock ?? null;

    const candidates = docs.filter(
      (d) => docMatchesFilter(d, filter) && (beforeClock === null || d.lamportClock < beforeClock)
    );

    if (!query) {
      const sorted = sortDagNodesDeterministic(candidates).reverse().slice(0, limit);
      const results: ServerChatSearchHit[] = sorted.map((d) => ({
        nodeId: d.nodeId,
        role: d.role,
        nodeKind: d.nodeKind,
        lamportClock: d.lamportClock,
        createdAtMs: d.createdAtMs,
        displayTimestamp: d.displayTimestamp,
        contentText: d.contentText,
        causalContextText: d.causalContextText,
        snippet: buildSearchSnippet(d, []),
        hasTransaction: d.hasTransaction,
        hasChart: d.hasChart,
        txTypes: d.txTypes,
        txDigests: d.txDigests,
        assets: d.assets,
        counterparties: d.counterparties,
        receiptSummary: d.receiptSummary,
        parentIds: d.parentIds,
        rankScore: 1,
        matchKind: 'filter',
      }));
      return { ok: true, schemaReady: true, results, counts, queue: queueStats };
    }

    const tokens = tokenizeSearchQuery(query);
    const lowerQuery = query.toLowerCase();
    const hashLike = isHashLikeSearch(query);
    const queryTrigrams = query.length >= 3 ? buildCharTrigrams(query) : new Set<string>();

    const scored: ServerChatSearchHit[] = [];

    for (const d of candidates) {
      let score = 0;
      let matchKind: ServerChatSearchHit['matchKind'] = 'fts';
      let matchedDetailLabel: string | undefined;

      // 1. Exact or prefix tx digest / object ID match
      const matchedDigest = d.txDigests.find((tx) => tx.toLowerCase().includes(lowerQuery));
      const matchedObj = d.objectIds.find((obj) => obj.toLowerCase().includes(lowerQuery));
      if (matchedDigest) {
        score = matchedDigest.toLowerCase() === lowerQuery ? 12.0 : 9.5;
        matchKind = 'tx_digest';
        matchedDetailLabel = `Tx ${matchedDigest.slice(0, 6)}…${matchedDigest.slice(-4)}`;
      } else if (matchedObj && hashLike) {
        score = matchedObj.toLowerCase() === lowerQuery ? 10.5 : 8.5;
        matchKind = 'tx_digest';
        matchedDetailLabel = `Object ${matchedObj.slice(0, 8)}…${matchedObj.slice(-4)}`;
      } else {
        // 2. Weighted token FTS across Weight A (1.0), Weight B (0.65), Weight C / Causal DAG (0.35)
        const wA = d.weightA.toLowerCase();
        const wB = d.weightB.toLowerCase();
        const wC = d.weightC.toLowerCase();

        let matchedTokens = 0;
        let tokenScore = 0;
        let matchedViaCausalOnly = false;

        for (const rawTok of tokens) {
          const tok = rawTok.replace(/^@/, '').toLowerCase();
          if (!tok) continue;
          const inA = wA.includes(tok);
          const inB = wB.includes(tok);
          const inC = wC.includes(tok);
          if (inA || inB || inC) {
            matchedTokens += 1;
            if (inA) tokenScore += 3.2;
            if (inB) tokenScore += 2.1;
            if (inC) {
              tokenScore += 1.1;
              if (!inA && !inB) matchedViaCausalOnly = true;
            }
          }
        }

        if (tokens.length > 0 && matchedTokens === tokens.length) {
          score = tokenScore + (wB.includes(lowerQuery) ? 1.5 : 0);
          matchKind = 'fts';
          if (matchedViaCausalOnly) {
            matchedDetailLabel = 'Matched linked turn';
          }
        } else if (queryTrigrams.size >= 3) {
          // 3. Fuzzy 3-gram containment fallback (typo tolerance)
          const sim = trigramContainmentScore(queryTrigrams, d.trigramText);
          if (sim >= 0.48) {
            score = sim * 3.0;
            matchKind = 'trigram';
          }
        }
      }

      if (score <= 0) continue;

      scored.push({
        nodeId: d.nodeId,
        role: d.role,
        nodeKind: d.nodeKind,
        lamportClock: d.lamportClock,
        createdAtMs: d.createdAtMs,
        displayTimestamp: d.displayTimestamp,
        contentText: d.contentText,
        causalContextText: d.causalContextText,
        snippet: buildSearchSnippet(d, tokens),
        matchedDetailLabel,
        hasTransaction: d.hasTransaction,
        hasChart: d.hasChart,
        txTypes: d.txTypes,
        txDigests: d.txDigests,
        assets: d.assets,
        counterparties: d.counterparties,
        receiptSummary: d.receiptSummary,
        parentIds: d.parentIds,
        rankScore: Number(score.toFixed(4)),
        matchKind,
      });
    }

    scored.sort((a, b) => {
      if (Math.abs(b.rankScore - a.rankScore) > 0.05) return b.rankScore - a.rankScore;
      if (b.lamportClock !== a.lamportClock) return b.lamportClock - a.lamportClock;
      return b.createdAtMs - a.createdAtMs;
    });

    return {
      ok: true,
      schemaReady: true,
      results: scored.slice(0, limit),
      counts,
      queue: queueStats,
    };
  }

  /**
   * Loads a causal DAG window around `aroundNodeId` (or before `beforeClock`) directly
   * from the local device store in ~1ms.
   */
  async getDagWindow(params: {
    roomKey: string;
    aroundNodeId?: string;
    beforeClock?: number;
    before?: number;
    after?: number;
    limit?: number;
  }): Promise<ChatDagWindowResponse> {
    const roomKey = params.roomKey.trim().toLowerCase();
    if (!roomKey) {
      return {
        ok: true,
        schemaReady: true,
        focusNodeId: null,
        hasOlder: false,
        hasNewer: false,
        oldestClock: null,
        newestClock: null,
        messages: [],
      };
    }

    const ordered = sortDagNodesDeterministic(await this.driver.getRoomNodes(roomKey));
    if (ordered.length === 0) {
      return {
        ok: true,
        schemaReady: true,
        focusNodeId: null,
        hasOlder: false,
        hasNewer: false,
        oldestClock: null,
        newestClock: null,
        messages: [],
      };
    }

    if (params.aroundNodeId) {
      const idx = ordered.findIndex((n) => n.nodeId === params.aroundNodeId);
      if (idx >= 0) {
        const before = Math.min(Math.max(params.before ?? 20, 1), 100);
        const after = Math.min(Math.max(params.after ?? 20, 1), 100);
        const start = Math.max(0, idx - before);
        const end = Math.min(ordered.length, idx + after + 1);
        const slice = ordered.slice(start, end);
        return {
          ok: true,
          schemaReady: true,
          focusNodeId: params.aroundNodeId,
          hasOlder: start > 0,
          hasNewer: end < ordered.length,
          oldestClock: slice[0]?.lamportClock ?? null,
          newestClock: slice[slice.length - 1]?.lamportClock ?? null,
          messages: slice.map((n) => mapLocalDagNodeToChatMessage(stripPk(n))),
        };
      }
    }

    const limit = Math.min(Math.max(params.limit ?? 40, 1), 150);
    const filtered =
      params.beforeClock !== undefined
        ? ordered.filter((n) => n.lamportClock < params.beforeClock!)
        : ordered;
    const slice = filtered.slice(-limit);
    const firstNode = slice[0];
    const lastNode = slice[slice.length - 1];

    return {
      ok: true,
      schemaReady: true,
      focusNodeId: null,
      hasOlder: firstNode ? ordered[0]!.lamportClock < firstNode.lamportClock : false,
      hasNewer: lastNode ? ordered[ordered.length - 1]!.lamportClock > lastNode.lamportClock : false,
      oldestClock: firstNode?.lamportClock ?? null,
      newestClock: lastNode?.lamportClock ?? null,
      messages: slice.map((n) => mapLocalDagNodeToChatMessage(stripPk(n))),
    };
  }

  /**
   * Builds bounded portable DAG segments from pending `memwal_sync` jobs in `chat_ingest_queue`.
   */
  async buildPendingMemWalSegments(roomKey: string): Promise<PendingMemWalSegmentBatch[]> {
    const cleanRoom = roomKey.trim().toLowerCase();
    if (!cleanRoom) return [];

    return this.withRoomLock(cleanRoom, async () => {
      const pendingJobs = await this.driver.getRoomJobs(cleanRoom, 'memwal_sync', 'pending');
      if (pendingJobs.length === 0) return [];

      const [nodes, edges] = await Promise.all([
        this.driver.getRoomNodes(cleanRoom),
        this.driver.getRoomEdges(cleanRoom),
      ]);

      const nodesById = new Map(nodes.map((n) => [n.nodeId, stripPk(n)]));
      const jobsByNodeId = new Map<string, number[]>();
      for (const j of pendingJobs) {
        if (j.id === undefined) continue;
        const arr = jobsByNodeId.get(j.nodeId) || [];
        arr.push(j.id);
        jobsByNodeId.set(j.nodeId, arr);
      }

      const targetNodes = sortDagNodesDeterministic(
        Array.from(jobsByNodeId.keys())
          .map((id) => nodesById.get(id))
          .filter((n): n is Omit<LocalChatDagNode, 'pk'> => Boolean(n))
      );

      // Ack orphan jobs whose nodes don't exist
      const orphanJobIds: LocalChatIngestJob[] = [];
      for (const j of pendingJobs) {
        if (!nodesById.has(j.nodeId)) {
          orphanJobIds.push({ ...j, status: 'done', updatedAtMs: Date.now() });
        }
      }
      if (orphanJobIds.length > 0) {
        await this.driver.putJobs(orphanJobIds);
      }
      if (targetNodes.length === 0) return [];

      const batches: PendingMemWalSegmentBatch[] = [];
      let currentNodes: Array<Omit<LocalChatDagNode, 'pk'>> = [];
      let currentJobIds: number[] = [];
      let currentBytes = 0;

      const flushBatch = () => {
        if (currentNodes.length === 0) return;
        const nodeIdSet = new Set(currentNodes.map((n) => n.nodeId));
        const incidentEdges = edges
          .filter((e) => nodeIdSet.has(e.childId) || nodeIdSet.has(e.parentId))
          .map((e) => stripPk(e));
        const minClock = currentNodes[0]!.lamportClock;
        const maxClock = currentNodes[currentNodes.length - 1]!.lamportClock;
        const segmentSignature = currentNodes
          .map((n) => {
            const payloadSig = sha256Hex(JSON.stringify(n.payload || {})).slice(0, 12);
            return `${n.nodeId}:${n.createdAtMs}:${n.contentHash}:${n.contentText.length}:${payloadSig}`;
          })
          .sort()
          .join('|');
        const segmentId = sha256Hex(`${cleanRoom}|${segmentSignature}`).slice(0, 40);

        batches.push({
          segment: {
            segmentId,
            roomKey: cleanRoom,
            minClock,
            maxClock,
            createdAtMs: Date.now(),
            nodes: currentNodes,
            edges: incidentEdges,
          },
          jobIds: currentJobIds,
        });
        currentNodes = [];
        currentJobIds = [];
        currentBytes = 0;
      };

      for (const node of targetNodes) {
        const serializedLen = JSON.stringify(node).length;
        if (
          currentNodes.length > 0 &&
          (currentNodes.length >= MAX_NODES_PER_SEGMENT ||
            currentBytes + serializedLen > MAX_SEGMENT_JSON_BYTES)
        ) {
          flushBatch();
        }
        currentNodes.push(node);
        currentBytes += serializedLen;
        for (const jid of jobsByNodeId.get(node.nodeId) || []) {
          currentJobIds.push(jid);
        }
      }
      flushBatch();

      // Emit NEWEST batches first so mobile/spotty networks always upload the latest turns
      // in the very first HTTP round-trip even if the app is backgrounded mid-sync.
      return batches.reverse();
    });
  }

  async ackMemWalSegmentBatch(params: {
    roomKey: string;
    jobIds: number[];
    segmentId: string;
    markDurableReconciled?: boolean;
  }): Promise<void> {
    const cleanRoom = params.roomKey.trim().toLowerCase();
    if (!cleanRoom) return;

    await this.withRoomLock(cleanRoom, async () => {
      const [allSyncJobs, metaRaw] = await Promise.all([
        this.driver.getRoomJobs(cleanRoom, 'memwal_sync'),
        this.driver.getSyncMeta(cleanRoom),
      ]);
      const idSet = new Set(params.jobIds);
      const nowMs = Date.now();
      const updatedJobs = allSyncJobs
        .filter((j) => j.id !== undefined && idSet.has(j.id))
        .map((j) => ({
          ...j,
          status: 'done' as const,
          attempts: j.attempts + 1,
          updatedAtMs: nowMs,
        }));
      if (updatedJobs.length > 0) {
        await this.driver.putJobs(updatedJobs);
      }

      const meta = metaRaw || defaultSyncMeta(cleanRoom);
      const syncedSet = new Set(meta.syncedSegmentIds);
      syncedSet.add(params.segmentId);
      await this.driver.putSyncMeta({
        ...meta,
        syncedSegmentIds: Array.from(syncedSet).slice(-4000),
        lastMemWalPushAtMs: nowMs,
        ...(params.markDurableReconciled
          ? { durableReconcileVersion: DURABLE_RECONCILE_VERSION }
          : {}),
      });
    });
  }

  /**
   * Exports a full local room snapshot (`nodes`, `edges`, `searchDocs`, `syncMeta`)
   * for mirroring to `~/.iwallet/chat-dag/` when the local machine daemon (`:4789`) is active.
   */
  async exportRoomSnapshot(roomKey: string): Promise<LocalChatDagSnapshot> {
    const cleanRoom = roomKey.trim().toLowerCase();
    const [nodes, edges, searchDocs, syncMeta] = await Promise.all([
      this.driver.getRoomNodes(cleanRoom),
      this.driver.getRoomEdges(cleanRoom),
      this.driver.getRoomSearchDocs(cleanRoom),
      this.driver.getSyncMeta(cleanRoom),
    ]);
    return {
      roomKey: cleanRoom,
      nodes: sortDagNodesDeterministic(nodes).map((n) => stripPk(n)),
      edges: edges.map((e) => stripPk(e)),
      searchDocs: sortDagNodesDeterministic(searchDocs).map((d) => stripPk(d)),
      syncMeta,
    };
  }

  async listAllRoomKeys(): Promise<string[]> {
    return this.driver.listAllRoomKeys();
  }

  /**
   * Migrates any messages stored under an un-canonicalized alias roomKey (e.g. `gmail:...` or vaultId
   * used before canonical Passkey room resolution) into `toRoomKey`, preserving edges and queuing
   * newly migrated nodes for durable cross-device sync.
   */
  async migrateRoomAlias(
    fromRoomKey: string,
    toRoomKey: string
  ): Promise<{ migratedNodes: number }> {
    const cleanFrom = fromRoomKey.trim().toLowerCase();
    const cleanTo = toRoomKey.trim().toLowerCase();
    if (!cleanFrom || !cleanTo || cleanFrom === cleanTo) {
      return { migratedNodes: 0 };
    }
    const [fromNodes, fromEdges] = await Promise.all([
      this.driver.getRoomNodes(cleanFrom),
      this.driver.getRoomEdges(cleanFrom),
    ]);
    if (fromNodes.length === 0) {
      return { migratedNodes: 0 };
    }

    const res = await this.withRoomLock(cleanTo, async () => {
      const [toNodes, toEdges, toJobs, toMetaRaw] = await Promise.all([
        this.driver.getRoomNodes(cleanTo),
        this.driver.getRoomEdges(cleanTo),
        this.driver.getRoomJobs(cleanTo),
        this.driver.getSyncMeta(cleanTo),
      ]);
      const toMeta = toMetaRaw || defaultSyncMeta(cleanTo);
      const toById = new Map(toNodes.map((n) => [n.nodeId, n]));
      const toEdgePks = new Set(toEdges.map((e) => e.pk));
      const pendingJobKeys = new Set(
        toJobs
          .filter((j) => j.status === 'pending' || j.status === 'processing')
          .map((j) => `${j.nodeId}::${j.jobKind}`)
      );

      const nodesToPut: LocalChatDagNode[] = [];
      const edgesToPut: LocalChatDagEdge[] = [];
      const jobsToPut: LocalChatIngestJob[] = [];
      let maxClock = toMeta.maxLamportClock;
      const nowMs = Date.now();

      for (const n of fromNodes) {
        if (toById.has(n.nodeId)) continue;
        const moved: LocalChatDagNode = {
          ...n,
          pk: `${cleanTo}::${n.nodeId}`,
          roomKey: cleanTo,
        };
        toById.set(moved.nodeId, moved);
        nodesToPut.push(moved);
        if (moved.lamportClock > maxClock) maxClock = moved.lamportClock;

        for (const kind of ['index', 'memwal_sync'] as const) {
          const key = `${moved.nodeId}::${kind}`;
          if (!pendingJobKeys.has(key)) {
            pendingJobKeys.add(key);
            jobsToPut.push({
              roomKey: cleanTo,
              nodeId: moved.nodeId,
              jobKind: kind,
              status: 'pending',
              attempts: 0,
              createdAtMs: nowMs,
              updatedAtMs: nowMs,
            });
          }
        }
      }

      for (const e of fromEdges) {
        const pk = `${cleanTo}::${e.parentId}::${e.childId}::${e.edgeKind}`;
        if (!toEdgePks.has(pk)) {
          toEdgePks.add(pk);
          edgesToPut.push({
            pk,
            roomKey: cleanTo,
            parentId: e.parentId,
            childId: e.childId,
            edgeKind: e.edgeKind,
          });
        }
      }

      if (nodesToPut.length > 0) await this.driver.putNodes(nodesToPut);
      if (edgesToPut.length > 0) await this.driver.putEdges(edgesToPut);
      if (jobsToPut.length > 0) await this.driver.putJobs(jobsToPut);

      if (nodesToPut.length > 0) {
        const orderedAll = sortDagNodesDeterministic(Array.from(toById.values()));
        await this.driver.putSyncMeta({
          ...toMeta,
          headNodeIds: orderedAll.length > 0 ? [orderedAll[orderedAll.length - 1]!.nodeId] : toMeta.headNodeIds,
          maxLamportClock: maxClock,
        });
      }
      return { migratedNodes: nodesToPut.length };
    });

    await this.deleteRoom(cleanFrom);
    if (res.migratedNodes > 0) {
      await this.drainLocalIndexQueue(cleanTo);
    }
    return res;
  }

  /**
   * Self-heals local devices whose earlier `memwal_sync` jobs were marked `done` during a degraded
   * MemWal relayer window (so the nodes exist locally in IndexedDB but are missing from the server's
   * durable encrypted segment store). Re-enqueues `memwal_sync` jobs idempotently when needed.
   */
  async requeueNodesMissingFromServer(
    roomKey: string,
    serverDurableSegmentIds: ReadonlySet<string>,
    targetReconcileVersion = DURABLE_RECONCILE_VERSION,
    confirmedRemoteNodeIds?: ReadonlySet<string>
  ): Promise<number> {
    const cleanRoom = roomKey.trim().toLowerCase();
    if (!cleanRoom) return 0;

    return this.withRoomLock(cleanRoom, async () => {
      const [nodes, jobs, metaRaw] = await Promise.all([
        this.driver.getRoomNodes(cleanRoom),
        this.driver.getRoomJobs(cleanRoom, 'memwal_sync'),
        this.driver.getSyncMeta(cleanRoom),
      ]);
      if (nodes.length === 0) return 0;

      const meta = metaRaw || defaultSyncMeta(cleanRoom);
      const realSyncedSegs = (meta.syncedSegmentIds || []).filter(
        (id) => id && id !== 'daemon_local_snapshot'
      );
      const confirmedSegs = realSyncedSegs.filter((id) => serverDurableSegmentIds.has(id));
      const hasUnconfirmedLocalSegs =
        realSyncedSegs.length === 0 || confirmedSegs.length < realSyncedSegs.length;
      const needsReconcile =
        (meta.durableReconcileVersion ?? 0) < targetReconcileVersion ||
        (serverDurableSegmentIds.size === 0 && nodes.length > 0) ||
        hasUnconfirmedLocalSegs;

      if (!needsReconcile) return 0;

      const alreadyPendingNodeIds = new Set(
        jobs
          .filter((j) => j.status === 'pending' || j.status === 'processing')
          .map((j) => j.nodeId)
      );
      const nowMs = Date.now();
      const jobsToPut: LocalChatIngestJob[] = [];
      for (const n of nodes) {
        if (alreadyPendingNodeIds.has(n.nodeId)) continue;
        // Never re-upload nodes that were already restored from the server or confirmed present
        // on the server during this pull — prevents duplicate segment bloat across devices.
        if (n.source === 'memwal_restore' && serverDurableSegmentIds.size > 0) continue;
        if (confirmedRemoteNodeIds?.has(n.nodeId)) continue;
        alreadyPendingNodeIds.add(n.nodeId);
        jobsToPut.push({
          roomKey: cleanRoom,
          nodeId: n.nodeId,
          jobKind: 'memwal_sync',
          status: 'pending',
          attempts: 0,
          createdAtMs: nowMs,
          updatedAtMs: nowMs,
        });
      }

      // Prune stale unconfirmed segment IDs; if zero missing local nodes remain, mark reconciled now.
      if (
        confirmedSegs.length !== (meta.syncedSegmentIds || []).length ||
        (jobsToPut.length === 0 && (meta.durableReconcileVersion ?? 0) < targetReconcileVersion)
      ) {
        await this.driver.putSyncMeta({
          ...meta,
          syncedSegmentIds: confirmedSegs,
          ...(jobsToPut.length === 0 ? { durableReconcileVersion: targetReconcileVersion } : {}),
        });
      }

      if (jobsToPut.length > 0) {
        await this.driver.putJobs(jobsToPut);
      }
      return jobsToPut.length;
    });
  }

  async markDurableReconciled(roomKey: string, version = DURABLE_RECONCILE_VERSION): Promise<void> {
    const cleanRoom = roomKey.trim().toLowerCase();
    if (!cleanRoom) return;
    await this.updateSyncMeta(cleanRoom, { durableReconcileVersion: version });
  }

  /**
   * Permanently deletes a single conversation thread's local DAG room (nodes, edges, jobs,
   * search index, and sync metadata) without touching any other thread or shared account memory.
   */
  async deleteRoom(roomKey: string): Promise<void> {
    const cleanRoom = roomKey.trim().toLowerCase();
    if (!cleanRoom) return;
    await this.withRoomLock(cleanRoom, async () => {
      await this.driver.deleteRoom(cleanRoom);
    });
  }

  /**
   * Self-heals a non-main conversation room that accumulated pre-creation duplicate nodes
   * copied from `baseRoomKey` during earlier cross-thread race conditions.
   * Only removes nodes that BOTH exist in `baseRoomKey` AND predate `threadCreatedAtMs - graceMs`,
   * guaranteeing zero data loss for genuine messages in either room.
   */
  async decontaminateThreadRoom(params: {
    baseRoomKey: string;
    threadRoomKey: string;
    threadCreatedAtMs: number;
    graceMs?: number;
  }): Promise<{ removedNodes: number; remainingNodes: number }> {
    const cleanBase = params.baseRoomKey.trim().toLowerCase();
    const cleanThread = params.threadRoomKey.trim().toLowerCase();
    const createdAtMs = Number(params.threadCreatedAtMs || 0);
    if (
      !cleanBase ||
      !cleanThread ||
      cleanBase === cleanThread ||
      !cleanThread.includes('::thread::') ||
      !Number.isFinite(createdAtMs) ||
      createdAtMs <= 0
    ) {
      return { removedNodes: 0, remainingNodes: 0 };
    }

    const graceMs = Math.max(0, Number(params.graceMs ?? 60_000));
    const cutoffMs = createdAtMs - graceMs;

    const baseNodes = await this.driver.getRoomNodes(cleanBase);
    if (baseNodes.length === 0) {
      const threadCount = (await this.driver.getRoomNodes(cleanThread)).length;
      return { removedNodes: 0, remainingNodes: threadCount };
    }
    const baseNodeIds = new Set(baseNodes.map((n) => n.nodeId));

    const result = await this.withRoomLock(cleanThread, async () => {
      const [threadNodes, threadEdges, metaRaw] = await Promise.all([
        this.driver.getRoomNodes(cleanThread),
        this.driver.getRoomEdges(cleanThread),
        this.driver.getSyncMeta(cleanThread),
      ]);
      if (threadNodes.length === 0) {
        return { removedNodes: 0, remainingNodes: 0 };
      }

      const contaminatedIds = new Set<string>();
      for (const n of threadNodes) {
        if (
          baseNodeIds.has(n.nodeId) &&
          Number.isFinite(n.createdAtMs) &&
          n.createdAtMs > 0 &&
          n.createdAtMs < cutoffMs
        ) {
          contaminatedIds.add(n.nodeId);
        }
      }
      if (contaminatedIds.size === 0) {
        return { removedNodes: 0, remainingNodes: threadNodes.length };
      }

      const keptNodesRaw = threadNodes.filter((n) => !contaminatedIds.has(n.nodeId));
      const keptIdSet = new Set(keptNodesRaw.map((n) => n.nodeId));
      const keptNodes: LocalChatDagNode[] = keptNodesRaw.map((n) => ({
        ...n,
        parentIds: (n.parentIds || []).filter((pid) => keptIdSet.has(pid)),
      }));
      const keptEdges: LocalChatDagEdge[] = threadEdges.filter(
        (e) => keptIdSet.has(e.parentId) && keptIdSet.has(e.childId)
      );

      await this.driver.deleteRoom(cleanThread);

      const orderedKept = sortDagNodesDeterministic(keptNodes);
      const maxClock = orderedKept.reduce((m, n) => Math.max(m, n.lamportClock), 0);
      const nowMs = Date.now();

      if (orderedKept.length > 0) {
        await this.driver.putNodes(orderedKept);
      }
      if (keptEdges.length > 0) {
        await this.driver.putEdges(keptEdges);
      }
      if (orderedKept.length > 0) {
        await this.driver.putJobs(
          orderedKept.map((n) => ({
            roomKey: cleanThread,
            nodeId: n.nodeId,
            jobKind: 'index' as const,
            status: 'pending' as const,
            attempts: 0,
            createdAtMs: nowMs,
            updatedAtMs: nowMs,
          }))
        );
      }

      const baseMeta = metaRaw || defaultSyncMeta(cleanThread);
      await this.driver.putSyncMeta({
        ...baseMeta,
        roomKey: cleanThread,
        headNodeIds:
          orderedKept.length > 0 ? [orderedKept[orderedKept.length - 1]!.nodeId] : [],
        maxLamportClock: maxClock,
        durableReconcileVersion: DURABLE_RECONCILE_VERSION,
      });

      return {
        removedNodes: contaminatedIds.size,
        remainingNodes: orderedKept.length,
      };
    });

    if (result.removedNodes > 0 && result.remainingNodes > 0) {
      await this.drainLocalIndexQueue(cleanThread);
    }
    return result;
  }
}

let singletonEngine: LocalChatDagEngine | null = null;

export function getLocalChatDagEngine(): LocalChatDagEngine {
  if (!singletonEngine) {
    singletonEngine = new LocalChatDagEngine(new IndexedDbChatDagDriver());
  }
  return singletonEngine;
}
