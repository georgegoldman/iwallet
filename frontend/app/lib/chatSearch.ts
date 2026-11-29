import { backendFetch } from './backendFetch';
import { getBackendBaseUrl } from './googleAuth';

export type ChatSearchFilter =
  | 'all'
  | 'transactions'
  | 'transfers'
  | 'swaps'
  | 'launches'
  | 'charts';

export interface SearchableExecutionReceipt {
  type?: string;
  title?: string;
  subtitle?: string;
  status?: string;
  timestamp?: string;
  summarySteps?: string[];
  metrics?: Array<{ label?: string; value?: string }>;
  transactions?: Array<{ label?: string; digest?: string; suiscanUrl?: string }>;
  objects?: Array<{ label?: string; id?: string; suiscanUrl?: string }>;
}

export interface SearchableChatMessage {
  id?: string;
  createdAtMs?: number;
  lamportClock?: number;
  parentIds?: string[];
  role: 'user' | 'agent';
  text: string;
  timestamp?: string;
  receipts?: SearchableExecutionReceipt[];
  charts?: Array<{
    title?: string;
    subtitle?: string;
    symbol?: string;
    metricLabel?: string;
  }>;
}

export interface ChatSearchReceiptSummary {
  type: string;
  badge: string;
  tone: 'send' | 'receive' | 'swap' | 'launch' | 'policy' | 'neutral';
  title: string;
  subtitle?: string;
  digest?: string;
  suiscanUrl?: string;
}

export interface ChatSearchCategoryCounts {
  all: number;
  transactions: number;
  transfers: number;
  swaps: number;
  launches: number;
  charts: number;
}

export interface ChatSearchResult {
  turnKey: string;
  nodeId?: string;
  messageIndex: number; // -1 if only in historical server DAG window
  role: 'user' | 'agent';
  score: number;
  snippet: string;
  dateLabel: string;
  createdAtMs?: number;
  lamportClock?: number;
  matchedDetailLabel?: string;
  receiptSummary?: ChatSearchReceiptSummary | null;
  source: 'local' | 'server' | 'hybrid';
  matchKind?: 'filter' | 'tx_digest' | 'fts' | 'trigram' | 'semantic' | 'local';
  isHistoricalArchive?: boolean;
}

export interface ServerChatSearchHit {
  nodeId: string;
  role: 'user' | 'agent' | 'system';
  nodeKind: string;
  lamportClock: number;
  createdAtMs: number;
  displayTimestamp: string | null;
  contentText: string;
  causalContextText: string;
  snippet: string;
  matchedDetailLabel?: string;
  hasTransaction: boolean;
  hasChart: boolean;
  txTypes: string[];
  txDigests: string[];
  assets: string[];
  counterparties: string[];
  receiptSummary: ChatSearchReceiptSummary | null;
  parentIds: string[];
  rankScore: number;
  matchKind: 'filter' | 'tx_digest' | 'fts' | 'trigram' | 'semantic';
}

export interface ServerChatSearchResponse {
  ok: boolean;
  schemaReady: boolean;
  results: ServerChatSearchHit[];
  counts: ChatSearchCategoryCounts;
  queue?: {
    pending: number;
    processing: number;
    done: number;
    deadLetter: number;
  };
}

export interface ChatDagWindowResponse {
  ok: boolean;
  schemaReady: boolean;
  focusNodeId: string | null;
  hasOlder: boolean;
  hasNewer: boolean;
  oldestClock: number | null;
  newestClock: number | null;
  messages: Array<Record<string, any>>;
}

export interface HighlightSegment {
  text: string;
  highlight: boolean;
}

const SUISCAN_TX_RE = /suiscan\.xyz\/[^/\s]+\/tx\/([1-9A-HJ-NP-Za-km-z]{32,64})/i;
const TRANSFER_TYPES = new Set(['TRANSFER', 'RECEIVE']);
const SWAP_TYPES = new Set(['SWAP', 'BUY', 'SELL', 'LIMIT_ORDER', 'CANCEL_ORDER']);
const LAUNCH_TYPES = new Set(['LAUNCH', 'CLOSE', 'GRADUATE', 'POLICY', 'VALIDATION']);

export function getMessageTurnKey(msg: Pick<SearchableChatMessage, 'id' | 'role'>, index: number): string {
  return msg.id || `${msg.role}-${index}`;
}

export function cleanSearchProse(raw?: string | null): string {
  if (!raw) return '';
  return String(raw)
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^[ \t]*[-*]\s+/gm, '• ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function shortDigest(val?: string | null): string {
  const s = String(val || '').trim();
  if (s.length <= 14) return s;
  return `${s.slice(0, 6)}…${s.slice(-4)}`;
}

/**
 * Splits a search query into normalized tokens, preserving `"quoted phrases"`.
 */
export function tokenizeSearchQuery(rawQuery: string): string[] {
  const input = String(rawQuery || '').trim();
  if (!input) return [];

  const tokens: string[] = [];
  const regex = /"([^"]+)"|(\S+)/g;
  for (const match of input.matchAll(regex)) {
    const raw = (match[1] ?? match[2] ?? '').trim();
    if (!raw) continue;
    tokens.push(raw);
  }
  return Array.from(new Set(tokens)).slice(0, 12);
}

export function formatSearchDateLabel(
  createdAtMs?: number | null,
  fallbackTimestamp?: string | null,
  nowMs: number = Date.now()
): string {
  if (typeof createdAtMs === 'number' && Number.isFinite(createdAtMs) && createdAtMs > 0) {
    const dt = new Date(createdAtMs);
    const now = new Date(nowMs);
    const timePart = dt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfDate = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime();
    const dayDiff = Math.round((startOfToday - startOfDate) / 86_400_000);

    if (dayDiff === 0) return `Today · ${timePart}`;
    if (dayDiff === 1) return `Yesterday · ${timePart}`;

    const sameYear = dt.getFullYear() === now.getFullYear();
    const datePart = dt.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      ...(sameYear ? {} : { year: 'numeric' }),
    });
    return `${datePart} · ${timePart}`;
  }
  return (fallbackTimestamp || '').trim() || 'Earlier';
}

export function buildLocalReceiptSummary(
  receipts?: SearchableExecutionReceipt[] | null
): ChatSearchReceiptSummary | null {
  if (!Array.isArray(receipts) || receipts.length === 0) return null;
  const primary = receipts[0];
  if (!primary) return null;

  const type = String(primary.type || 'OTHER').toUpperCase();
  let badge = type;
  let tone: ChatSearchReceiptSummary['tone'] = 'neutral';

  if (type === 'TRANSFER') {
    badge = 'TRANSFER';
    tone = 'send';
  } else if (type === 'RECEIVE') {
    badge = 'RECEIVE';
    tone = 'receive';
  } else if (type === 'SWAP') {
    badge = 'SWAP';
    tone = 'swap';
  } else if (type === 'BUY' || type === 'SELL') {
    badge = type;
    tone = 'swap';
  } else if (type === 'LIMIT_ORDER') {
    badge = 'LIMIT ORDER';
    tone = 'swap';
  } else if (type === 'CANCEL_ORDER') {
    badge = 'CANCEL ORDER';
    tone = 'swap';
  } else if (type === 'LAUNCH' || type === 'GRADUATE' || type === 'CLOSE') {
    badge = type;
    tone = 'launch';
  } else if (type === 'POLICY' || type === 'VALIDATION') {
    badge = 'POLICY';
    tone = 'policy';
  }

  const firstTx = Array.isArray(primary.transactions)
    ? primary.transactions.find((t) => Boolean(t?.digest || t?.suiscanUrl))
    : undefined;

  return {
    type,
    badge,
    tone,
    title: String(primary.title || `${badge} Receipt`).slice(0, 180),
    subtitle: primary.subtitle ? String(primary.subtitle).slice(0, 180) : undefined,
    digest: firstTx?.digest ? String(firstTx.digest) : undefined,
    suiscanUrl: firstTx?.suiscanUrl ? String(firstTx.suiscanUrl) : undefined,
  };
}

function getMessageTxTypes(msg: SearchableChatMessage): string[] {
  if (!Array.isArray(msg.receipts) || msg.receipts.length === 0) return [];
  const set = new Set<string>();
  for (const r of msg.receipts) {
    const t = String(r?.type || 'OTHER').toUpperCase();
    if (t) set.add(t);
  }
  return Array.from(set);
}

export function messageHasTransaction(msg: SearchableChatMessage): boolean {
  if (Array.isArray(msg.receipts) && msg.receipts.length > 0) return true;
  return SUISCAN_TX_RE.test(msg.text || '');
}

export function messageMatchesFilter(
  msg: SearchableChatMessage,
  filter: ChatSearchFilter
): boolean {
  if (filter === 'all') return true;
  if (filter === 'charts') {
    return Array.isArray(msg.charts) && msg.charts.length > 0;
  }
  if (filter === 'transactions') {
    return messageHasTransaction(msg);
  }
  const types = getMessageTxTypes(msg);
  if (filter === 'transfers') return types.some((t) => TRANSFER_TYPES.has(t));
  if (filter === 'swaps') return types.some((t) => SWAP_TYPES.has(t));
  if (filter === 'launches') return types.some((t) => LAUNCH_TYPES.has(t));
  return true;
}

export function countChatSearchCategories(
  messages: readonly SearchableChatMessage[]
): ChatSearchCategoryCounts {
  const counts: ChatSearchCategoryCounts = {
    all: messages.length,
    transactions: 0,
    transfers: 0,
    swaps: 0,
    launches: 0,
    charts: 0,
  };

  for (const msg of messages) {
    if (messageHasTransaction(msg)) counts.transactions += 1;
    const types = getMessageTxTypes(msg);
    if (types.some((t) => TRANSFER_TYPES.has(t))) counts.transfers += 1;
    if (types.some((t) => SWAP_TYPES.has(t))) counts.swaps += 1;
    if (types.some((t) => LAUNCH_TYPES.has(t))) counts.launches += 1;
    if (Array.isArray(msg.charts) && msg.charts.length > 0) counts.charts += 1;
  }

  return counts;
}

function buildWindowedSnippet(text: string, tokens: string[], maxLen = 160): string {
  const clean = cleanSearchProse(text);
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  if (tokens.length === 0) return `${clean.slice(0, maxLen - 1).trimEnd()}…`;

  const lower = clean.toLowerCase();
  let firstIdx = -1;
  for (const tok of tokens) {
    const bare = tok.replace(/^@/, '').toLowerCase();
    const idx = lower.indexOf(bare);
    if (idx >= 0 && (firstIdx < 0 || idx < firstIdx)) {
      firstIdx = idx;
    }
  }

  if (firstIdx < 0 || firstIdx < maxLen * 0.45) {
    return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
  }

  const start = Math.max(0, firstIdx - Math.floor(maxLen * 0.35));
  const end = Math.min(clean.length, start + maxLen - 2);
  return `${start > 0 ? '…' : ''}${clean.slice(start, end).trim()}${end < clean.length ? '…' : ''}`;
}

/**
 * Instant synchronous local search over hydrated chat messages (including hidden receipt digests,
 * metrics, object IDs, chart titles, and paired preceding user prompts for tx turns).
 */
export function searchChatMessages(
  messages: readonly SearchableChatMessage[],
  rawQuery: string,
  filter: ChatSearchFilter = 'all',
  nowMs: number = Date.now()
): ChatSearchResult[] {
  const query = String(rawQuery || '').trim();
  const tokens = tokenizeSearchQuery(query);

  // Filter-only browsing (e.g. clicking "Transactions" with empty query) returns newest-first
  if (tokens.length === 0) {
    if (filter === 'all') return [];
    const results: ChatSearchResult[] = [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const msg = messages[i];
      if (!msg || !messageMatchesFilter(msg, filter)) continue;
      const receiptSummary = buildLocalReceiptSummary(msg.receipts);
      results.push({
        turnKey: getMessageTurnKey(msg, i),
        nodeId: msg.id,
        messageIndex: i,
        role: msg.role,
        score: 1,
        snippet: buildWindowedSnippet(msg.text || receiptSummary?.title || '', []),
        dateLabel: formatSearchDateLabel(msg.createdAtMs, msg.timestamp, nowMs),
        createdAtMs: msg.createdAtMs,
        lamportClock: msg.lamportClock,
        matchedDetailLabel: receiptSummary?.digest
          ? `Digest ${shortDigest(receiptSummary.digest)}`
          : undefined,
        receiptSummary,
        source: 'local',
        matchKind: 'filter',
        isHistoricalArchive: false,
      });
    }
    return results;
  }

  const normalizedQueryLower = query.toLowerCase();
  const results: ChatSearchResult[] = [];

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (!msg || !messageMatchesFilter(msg, filter)) continue;

    const cleanText = cleanSearchProse(msg.text);
    const textLower = cleanText.toLowerCase();

    const digests: string[] = [];
    const objectIds: string[] = [];
    const receiptFieldParts: string[] = [];

    if (Array.isArray(msg.receipts)) {
      for (const r of msg.receipts) {
        if (!r) continue;
        if (r.type) receiptFieldParts.push(String(r.type));
        if (r.title) receiptFieldParts.push(String(r.title));
        if (r.subtitle) receiptFieldParts.push(String(r.subtitle));
        if (r.status) receiptFieldParts.push(String(r.status));
        if (r.timestamp) receiptFieldParts.push(String(r.timestamp));
        for (const m of r.metrics || []) {
          receiptFieldParts.push(`${m?.label || ''} ${m?.value || ''}`.trim());
        }
        for (const s of r.summarySteps || []) {
          if (s) receiptFieldParts.push(String(s));
        }
        for (const tx of r.transactions || []) {
          if (tx?.label) receiptFieldParts.push(String(tx.label));
          if (tx?.digest) digests.push(String(tx.digest).trim());
          if (tx?.suiscanUrl) receiptFieldParts.push(String(tx.suiscanUrl));
        }
        for (const obj of r.objects || []) {
          if (obj?.label) receiptFieldParts.push(String(obj.label));
          if (obj?.id) objectIds.push(String(obj.id).trim());
        }
      }
    }

    const suiscanInline = SUISCAN_TX_RE.exec(msg.text || '');
    if (suiscanInline?.[1]) digests.push(suiscanInline[1]);

    const chartParts: string[] = [];
    for (const c of msg.charts || []) {
      if (!c) continue;
      if (c.title) chartParts.push(String(c.title));
      if (c.subtitle) chartParts.push(String(c.subtitle));
      if (c.symbol) chartParts.push(String(c.symbol));
      if (c.metricLabel) chartParts.push(String(c.metricLabel));
    }

    // Causal paired user prompt context for agent transaction turns
    let pairedPromptText = '';
    if (msg.role === 'agent' && messageHasTransaction(msg) && i > 0) {
      const prev = messages[i - 1];
      if (prev && prev.role === 'user') {
        pairedPromptText = cleanSearchProse(prev.text);
      }
    }

    const receiptLower = receiptFieldParts.join(' ').toLowerCase();
    const digestLower = digests.join(' ').toLowerCase();
    const objLower = objectIds.join(' ').toLowerCase();
    const chartLower = chartParts.join(' ').toLowerCase();
    const promptLower = pairedPromptText.toLowerCase();
    const timestampLower = `${msg.timestamp || ''} ${formatSearchDateLabel(msg.createdAtMs, msg.timestamp, nowMs)}`.toLowerCase();

    const combinedHaystack = [
      textLower,
      receiptLower,
      digestLower,
      objLower,
      chartLower,
      promptLower,
      timestampLower,
    ].join(' ');

    // AND semantics across all tokens (supporting @handle <-> handle.iwallet.sui <-> handle)
    let allMatched = true;
    let score = 0;
    let matchedDigest: string | undefined;
    let matchedInReceiptOnly = false;
    let matchedInPromptOnly = false;

    for (const rawTok of tokens) {
      const tok = rawTok.toLowerCase();
      const bare = tok.startsWith('@') ? tok.slice(1) : tok;
      const variants = bare && bare !== tok ? [tok, bare] : [tok];

      const matchesAny = (haystack: string) => variants.some((v) => v && haystack.includes(v));

      if (!matchesAny(combinedHaystack)) {
        allMatched = false;
        break;
      }

      const hitDigest = digests.find((d) => variants.some((v) => d.toLowerCase().includes(v)));
      if (hitDigest) {
        matchedDigest = hitDigest;
        score += hitDigest.toLowerCase().startsWith(bare) ? 5.0 : 3.5;
      } else if (matchesAny(objLower)) {
        score += 3.0;
        if (!matchesAny(textLower)) matchedInReceiptOnly = true;
      } else if (matchesAny(receiptLower)) {
        score += 2.4;
        if (!matchesAny(textLower)) matchedInReceiptOnly = true;
      } else if (matchesAny(textLower)) {
        score += 1.8;
      } else if (matchesAny(chartLower)) {
        score += 1.6;
      } else if (matchesAny(promptLower)) {
        score += 1.2;
        matchedInPromptOnly = true;
      } else {
        score += 0.8;
      }
    }

    if (!allMatched) continue;

    if (textLower.includes(normalizedQueryLower)) score += 1.4;
    if (receiptLower.includes(normalizedQueryLower)) score += 1.6;

    const receiptSummary = buildLocalReceiptSummary(msg.receipts);
    let matchedDetailLabel: string | undefined;
    if (matchedDigest) {
      matchedDetailLabel = `Digest ${shortDigest(matchedDigest)}`;
    } else if (matchedInReceiptOnly && receiptSummary?.title) {
      matchedDetailLabel = receiptSummary.title;
    } else if (matchedInPromptOnly && pairedPromptText) {
      matchedDetailLabel = `Prompt: "${buildWindowedSnippet(pairedPromptText, tokens, 72)}"`;
    } else if (receiptSummary?.digest) {
      matchedDetailLabel = `Digest ${shortDigest(receiptSummary.digest)}`;
    }

    results.push({
      turnKey: getMessageTurnKey(msg, i),
      nodeId: msg.id,
      messageIndex: i,
      role: msg.role,
      score,
      snippet: buildWindowedSnippet(cleanText || receiptSummary?.title || '', tokens),
      dateLabel: formatSearchDateLabel(msg.createdAtMs, msg.timestamp, nowMs),
      createdAtMs: msg.createdAtMs,
      lamportClock: msg.lamportClock,
      matchedDetailLabel,
      receiptSummary,
      source: 'local',
      matchKind: matchedDigest ? 'tx_digest' : 'local',
      isHistoricalArchive: false,
    });
  }

  results.sort((a, b) => {
    if (Math.abs(b.score - a.score) > 0.05) return b.score - a.score;
    return b.messageIndex - a.messageIndex;
  });

  return results;
}

/**
 * Merges 0ms local matches with deep server DAG + GIN/trigram/pgvector indexed hits.
 * Preserves local `messageIndex` when already in viewport and flags older hits as archive jumps.
 */
export function mergeLocalAndServerSearchHits(
  localResults: readonly ChatSearchResult[],
  serverHits: readonly ServerChatSearchHit[],
  loadedMessages: readonly SearchableChatMessage[],
  nowMs: number = Date.now()
): ChatSearchResult[] {
  if (serverHits.length === 0) return [...localResults];

  const loadedIndexById = new Map<string, number>();
  const loadedIndexByDigest = new Map<string, number>();

  loadedMessages.forEach((m, idx) => {
    const key = getMessageTurnKey(m, idx);
    loadedIndexById.set(key, idx);
    if (m.id) loadedIndexById.set(m.id, idx);
    for (const r of m.receipts || []) {
      for (const tx of r.transactions || []) {
        if (tx?.digest) {
          loadedIndexByDigest.set(`${m.role}:${tx.digest}`, idx);
        }
      }
    }
  });

  const mergedByKey = new Map<string, ChatSearchResult>();
  for (const item of localResults) {
    mergedByKey.set(item.turnKey, { ...item });
  }

  for (const hit of serverHits) {
    // Ignore internal vault_event system correlation nodes in user-facing list unless they carry text
    if (hit.nodeKind === 'vault_event') continue;

    let loadedIdx = loadedIndexById.get(hit.nodeId);
    if (loadedIdx === undefined && hit.txDigests.length > 0) {
      for (const d of hit.txDigests) {
        const byDigest = loadedIndexByDigest.get(`${hit.role === 'user' ? 'user' : 'agent'}:${d}`);
        if (byDigest !== undefined) {
          loadedIdx = byDigest;
          break;
        }
      }
    }

    const mappedRole: 'user' | 'agent' = hit.role === 'user' ? 'user' : 'agent';
    const turnKey =
      loadedIdx !== undefined && loadedMessages[loadedIdx]
        ? getMessageTurnKey(loadedMessages[loadedIdx]!, loadedIdx)
        : hit.nodeId;

    const existing = mergedByKey.get(turnKey);
    if (existing) {
      mergedByKey.set(turnKey, {
        ...existing,
        nodeId: hit.nodeId,
        lamportClock: hit.lamportClock,
        score: Math.max(existing.score, hit.rankScore),
        matchedDetailLabel: existing.matchedDetailLabel || hit.matchedDetailLabel,
        receiptSummary: existing.receiptSummary || hit.receiptSummary,
        source: 'hybrid',
        matchKind: hit.matchKind,
        isHistoricalArchive: false,
      });
    } else {
      mergedByKey.set(turnKey, {
        turnKey,
        nodeId: hit.nodeId,
        messageIndex: loadedIdx !== undefined ? loadedIdx : -1,
        role: mappedRole,
        score: hit.rankScore,
        snippet: hit.snippet || cleanSearchProse(hit.contentText).slice(0, 160),
        dateLabel: formatSearchDateLabel(hit.createdAtMs, hit.displayTimestamp, nowMs),
        createdAtMs: hit.createdAtMs,
        lamportClock: hit.lamportClock,
        matchedDetailLabel: hit.matchedDetailLabel,
        receiptSummary: hit.receiptSummary,
        source: 'server',
        matchKind: hit.matchKind,
        isHistoricalArchive: loadedIdx === undefined,
      });
    }
  }

  return Array.from(mergedByKey.values()).sort((a, b) => {
    if (Math.abs(b.score - a.score) > 0.05) return b.score - a.score;
    const aTime = a.createdAtMs ?? a.messageIndex;
    const bTime = b.createdAtMs ?? b.messageIndex;
    return bTime - aTime;
  });
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * XSS-safe text highlighter that splits `text` into typed segments for React rendering.
 */
export function splitTextWithHighlights(text: string, rawQuery: string): HighlightSegment[] {
  const src = String(text || '');
  if (!src) return [];
  const tokens = tokenizeSearchQuery(rawQuery)
    .flatMap((t) => (t.startsWith('@') && t.length > 1 ? [t, t.slice(1)] : [t]))
    .filter((t) => t.length >= 1);

  if (tokens.length === 0) {
    return [{ text: src, highlight: false }];
  }

  // Sort longer tokens first so multi-word phrases/longer tokens win over short substrings
  const sorted = Array.from(new Set(tokens)).sort((a, b) => b.length - a.length);
  const pattern = new RegExp(sorted.map(escapeRegExp).join('|'), 'gi');

  const ranges: Array<[number, number]> = [];
  for (const m of src.matchAll(pattern)) {
    const start = m.index ?? -1;
    const len = m[0]?.length ?? 0;
    if (start >= 0 && len > 0) {
      ranges.push([start, start + len]);
    }
  }

  if (ranges.length === 0) {
    return [{ text: src, highlight: false }];
  }

  // Merge overlapping or adjacent highlight intervals
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const [s, e] of ranges) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1]) {
      last[1] = Math.max(last[1], e);
    } else {
      merged.push([s, e]);
    }
  }

  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const [s, e] of merged) {
    if (s > cursor) {
      segments.push({ text: src.slice(cursor, s), highlight: false });
    }
    segments.push({ text: src.slice(s, e), highlight: true });
    cursor = e;
  }
  if (cursor < src.length) {
    segments.push({ text: src.slice(cursor), highlight: false });
  }
  return segments;
}

export async function fetchServerChatSearch(params: {
  query: string;
  filter: ChatSearchFilter;
  limit?: number;
  signal?: AbortSignal;
}): Promise<ServerChatSearchResponse | null> {
  try {
    const qs = new URLSearchParams();
    if (params.query.trim()) qs.set('q', params.query.trim());
    if (params.filter && params.filter !== 'all') qs.set('filter', params.filter);
    if (params.limit) qs.set('limit', String(params.limit));

    const res = await backendFetch(`${getBackendBaseUrl()}/api/chat/search?${qs.toString()}`, {
      cache: 'no-store',
      signal: params.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as ServerChatSearchResponse;
    return data && data.ok ? data : null;
  } catch {
    return null;
  }
}

export async function fetchChatDagWindow(params: {
  aroundNodeId?: string;
  beforeClock?: number;
  before?: number;
  after?: number;
  limit?: number;
  signal?: AbortSignal;
}): Promise<ChatDagWindowResponse | null> {
  try {
    const qs = new URLSearchParams();
    if (params.aroundNodeId) qs.set('aroundNodeId', params.aroundNodeId);
    if (params.beforeClock !== undefined) qs.set('beforeClock', String(params.beforeClock));
    if (params.before !== undefined) qs.set('before', String(params.before));
    if (params.after !== undefined) qs.set('after', String(params.after));
    if (params.limit !== undefined) qs.set('limit', String(params.limit));

    const res = await backendFetch(`${getBackendBaseUrl()}/api/chat/dag/window?${qs.toString()}`, {
      cache: 'no-store',
      signal: params.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as ChatDagWindowResponse;
    return data && data.ok ? data : null;
  } catch {
    return null;
  }
}
