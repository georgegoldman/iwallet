'use client';

import { backendFetch } from './backendFetch';
import { getBackendBaseUrl } from './googleAuth';

export const MAIN_CONVERSATION_ID = 'main';
export const DEFAULT_CONVERSATION_TITLE = 'New Chat';

export type ConversationTitleSource = 'default' | 'heuristic' | 'ai' | 'user';

export interface ChatConversationMeta {
  id: string;
  title: string;
  titleSource: ConversationTitleSource;
  createdAtMs: number;
  updatedAtMs: number;
  lastMessagePreview: string;
  messageCount: number;
  pinned?: boolean;
}

export interface ChatConversationStoreState {
  conversations: ChatConversationMeta[];
  activeConversationId: string;
  deletedIds: string[];
}

export interface ConversationGroup {
  label: 'Pinned' | 'Today' | 'Yesterday' | 'Previous 7 Days' | 'Previous 30 Days' | 'Older';
  items: ChatConversationMeta[];
}

const STORAGE_PREFIX = 'iwallet:conversations:v1:';
const DRAFT_PREFIX = 'iwallet:conv_draft:v1:';
const MAX_CONVERSATIONS = 120;
const MAX_DELETED_IDS = 120;

const TITLE_SOURCE_RANK: Record<ConversationTitleSource, number> = {
  default: 0,
  heuristic: 1,
  ai: 2,
  user: 3,
};

function sanitizeUserKey(raw?: string | null): string | null {
  const clean = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9@._:-]/g, '');
  if (!clean || clean === 'default' || clean === 'anon' || clean === 'anonymous') {
    return null;
  }
  return clean.slice(0, 96);
}

export function sanitizeConversationId(raw?: string | null): string {
  const clean = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '');
  if (!clean) return MAIN_CONVERSATION_ID;
  return clean.slice(0, 64);
}

/**
 * Maps a conversation thread to its isolated IndexedDB / MemWal `roomKey`.
 * `'main'` intentionally resolves to the legacy `baseRoomKey` so 100% of pre-existing
 * chat history migrates with zero data loss or copying.
 */
export function resolveThreadRoomKey(baseRoomKey: string, conversationId?: string | null): string {
  const cleanBase = String(baseRoomKey || '').trim().toLowerCase();
  if (!cleanBase) return '';
  const cleanId = sanitizeConversationId(conversationId);
  if (cleanId === MAIN_CONVERSATION_ID) return cleanBase;
  return `${cleanBase}::thread::${cleanId}`;
}

export function createConversationId(nowMs = Date.now()): string {
  const tsPart = Math.max(0, Math.floor(nowMs)).toString(36);
  const randPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `conv_${tsPart}_${randPart}`;
}

export function createConversationMeta(opts?: {
  id?: string;
  title?: string;
  titleSource?: ConversationTitleSource;
  nowMs?: number;
  lastMessagePreview?: string;
  messageCount?: number;
  pinned?: boolean;
}): ChatConversationMeta {
  const nowMs = opts?.nowMs ?? Date.now();
  const title = (opts?.title || '').trim() || DEFAULT_CONVERSATION_TITLE;
  return {
    id: opts?.id ? sanitizeConversationId(opts.id) : createConversationId(nowMs),
    title,
    titleSource: opts?.titleSource ?? (title === DEFAULT_CONVERSATION_TITLE ? 'default' : 'heuristic'),
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
    lastMessagePreview: (opts?.lastMessagePreview || '').trim().slice(0, 120),
    messageCount: Math.max(0, Math.floor(opts?.messageCount ?? 0)),
    ...(opts?.pinned ? { pinned: true } : {}),
  };
}

function shortenHexInText(text: string): string {
  return text.replace(/\b0x([a-fA-F0-9]{4})[a-fA-F0-9]{8,}([a-fA-F0-9]{4})\b/g, '0x$1…$2');
}

const UPPERCASE_TOKENS = new Set([
  'sui',
  'usdc',
  'dbusdc',
  'usdt',
  'btc',
  'eth',
  'sol',
  'nft',
  'nfts',
  'zk',
  'ai',
  'ptb',
  'lp',
  'apr',
  'apy',
  'tvl',
  'wal',
  'deep',
  'cetus',
  'suins',
  'defi',
  'rpc',
]);

const LOWERCASE_SMALL_WORDS = new Set([
  'a',
  'an',
  'the',
  'to',
  'of',
  'for',
  'in',
  'on',
  'at',
  'by',
  'and',
  'or',
  'with',
  'from',
  'into',
  'as',
  'my',
]);

function formatTitleCase(raw: string): string {
  const words = raw.trim().split(/\s+/).filter(Boolean);
  return words
    .map((word, idx) => {
      if (word.startsWith('@') || word.startsWith('0x') || word.includes('.sui')) {
        return word;
      }
      const lower = word.toLowerCase();
      const bare = lower.replace(/[^a-z0-9]/g, '');
      if (UPPERCASE_TOKENS.has(bare)) {
        return word.toUpperCase();
      }
      if (idx > 0 && LOWERCASE_SMALL_WORDS.has(lower)) {
        return lower;
      }
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');
}

/**
 * Instant 0ms client-side conversation title generator (Gemini / Claude / ChatGPT feel).
 * Recognizes common iWallet actions and falls back to clean 3-6 word Title Case.
 */
export function deriveInstantConversationTitle(firstUserText: string): string {
  let clean = shortenHexInText(String(firstUserText || ''))
    .replace(/\[Attached[^\]]*\]/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!clean) return DEFAULT_CONVERSATION_TITLE;

  // Strip polite conversational filler prefixes repeatedly
  let prev = '';
  while (prev !== clean) {
    prev = clean;
    clean = clean
      .replace(
        /^(?:hey|hi|hello|yo|ok|okay|so|um|uh|please|kindly|can\s+you|could\s+you|would\s+you|will\s+you|i\s+want\s+to|i\s+would\s+like\s+to|i\s+need\s+to|i['’]d\s+like\s+to|help\s+me(?:\s+to)?|let['’]s|just)\s+/i,
        ''
      )
      .trim();
  }
  clean = clean.replace(/[.?!,:;]+$/g, '').trim();
  if (!clean) return DEFAULT_CONVERSATION_TITLE;

  // 1. Bulk payout / multi-recipient transfer
  const handles = Array.from(clean.matchAll(/@[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}/g)).map((m) => m[0]);
  if (
    /\b(?:bulk|batch|payroll|split)\b/i.test(clean) ||
    (handles.length >= 2 && /\b(?:pay|send|transfer|tip|distribute)\b/i.test(clean))
  ) {
    const uniqueHandles = Array.from(new Set(handles));
    if (uniqueHandles.length === 2) {
      return `Bulk Payout to ${uniqueHandles[0]} & ${uniqueHandles[1]}`.slice(0, 54);
    }
    if (uniqueHandles.length > 2) {
      return `Bulk Payout (${uniqueHandles.length} Recipients)`;
    }
    return 'Bulk Payout Transfer';
  }

  // 2. Single send/transfer
  const sendMatch = clean.match(
    /^(?:send|transfer|pay|tip)\s+([\d.,]+)\s*([a-zA-Z0-9$]+)\s+(?:to\s+)?(@[a-zA-Z0-9_-]+|[a-zA-Z0-9_-]+\.(?:iwallet\.)?sui|0x[a-fA-F0-9…]+|[a-zA-Z][a-zA-Z0-9_-]{1,20})/i
  );
  if (sendMatch) {
    const amt = sendMatch[1];
    const token = sendMatch[2]!.replace(/^\$/, '').toUpperCase();
    const target = sendMatch[3]!;
    return `Send ${amt} ${token} to ${target}`.slice(0, 54);
  }

  // 3. Swap / DeepBook trade
  const swapMatch = clean.match(
    /^(?:swap|convert|trade|exchange)\s+([\d.,]+)\s*([a-zA-Z0-9$]+)\s+(?:to|for|into)\s+([a-zA-Z0-9$]+)/i
  );
  if (swapMatch) {
    return `Swap ${swapMatch[1]} ${swapMatch[2]!.toUpperCase()} to ${swapMatch[3]!.toUpperCase()}`.slice(
      0,
      54
    );
  }

  // 4. Balance / portfolio check
  if (/^(?:what(?:'s|\s+is)\s+my\s+|check\s+(?:my\s+)?|show\s+(?:my\s+)?)?(?:wallet\s+|vault\s+)?balances?\b/i.test(clean)) {
    return 'Wallet Balance Check';
  }

  // 5. History / recent activity
  if (/\b(?:recent\s+transactions?|transaction\s+history|on-?chain\s+history|my\s+activity)\b/i.test(clean)) {
    return 'Recent On-Chain Activity';
  }

  // 6. Trusted allowlist
  if (/\b(?:allowlist|whitelist|trust(?:ed)?\s+(?:address|recipient))\b/i.test(clean)) {
    if (handles[0]) return `Trust ${handles[0]} Allowlist`.slice(0, 54);
    return 'Trusted Allowlist Setup';
  }

  // 7. NFT mint / launch
  if (/\bmint\b/i.test(clean) && /\bnft\b/i.test(clean)) {
    const colMatch = clean.match(/(?:from|in|into)\s+(?:my\s+)?["']?([a-zA-Z0-9 _-]{2,28})["']?/i);
    if (colMatch?.[1]) {
      const colName = formatTitleCase(colMatch[1].replace(/\bcollection\b/gi, '').trim());
      if (colName) return `Mint ${colName} NFT`.slice(0, 54);
    }
    return 'Mint NFT';
  }
  if (/\blaunch\b/i.test(clean) && /\b(?:nft|collection)\b/i.test(clean)) {
    return 'Launch NFT Collection';
  }

  // 8. Generic clean Title Case of first 6 words (strip trailing dangling stopword)
  const rawWords = clean.split(/\s+/).slice(0, 6);
  while (rawWords.length > 2 && LOWERCASE_SMALL_WORDS.has(rawWords[rawWords.length - 1]!.toLowerCase())) {
    rawWords.pop();
  }
  const words = rawWords.join(' ');
  const titled = formatTitleCase(words).slice(0, 52).trim();
  return titled.length >= 2 ? titled : DEFAULT_CONVERSATION_TITLE;
}

export function sanitizeConversationTitle(raw: string): string {
  const clean = String(raw || '')
    .replace(/^["'`#\s*-]+|["'`.\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return clean || DEFAULT_CONVERSATION_TITLE;
}

export function isEmptyDraftConversation(conv: ChatConversationMeta | null | undefined): boolean {
  if (!conv) return false;
  return (
    conv.messageCount <= 0 &&
    !conv.lastMessagePreview.trim() &&
    conv.titleSource === 'default' &&
    !conv.pinned
  );
}

/**
 * Removes abandoned empty "New Chat" drafts (Gemini-style ephemeral drafts).
 * Optionally keeps `keepId` in-memory while the user is currently sitting on that blank stage.
 */
export function pruneAbandonedEmptyDrafts(
  conversations: ChatConversationMeta[],
  keepId?: string | null
): ChatConversationMeta[] {
  return conversations.filter((c) => c.id === keepId || !isEmptyDraftConversation(c));
}

/** Browser path for a conversation room, e.g. `/chat/conv_abc123_x9y8z7w6`. */
export function conversationPath(conversationId: string): string {
  return `/chat/${encodeURIComponent(sanitizeConversationId(conversationId))}`;
}

/** Extracts the conversation id from `/chat/<id>`; returns null for any other path. */
export function parseConversationPath(pathname: string): string | null {
  const clean = String(pathname || '').split(/[?#]/)[0]!.replace(/\/+$/, '');
  const match = /^\/chat\/([^/]+)$/.exec(clean);
  if (!match) return null;
  let decoded = match[1]!;
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // keep raw segment
  }
  const id = sanitizeConversationId(decoded);
  return id === MAIN_CONVERSATION_ID && decoded.trim().toLowerCase() !== MAIN_CONVERSATION_ID
    ? null
    : id;
}

export interface RouteConversationResolution {
  conversations: ChatConversationMeta[];
  activeConversationId: string;
  /** True when the requested URL cannot be honored and the address bar should return to `/`. */
  redirectHome: boolean;
}

/**
 * Decides which conversation a freshly loaded route should open.
 * - `/chat/<id>` opens that room (a placeholder is created for ids not yet known on this device,
 *   so cross-device deep links can fill in after sync; deleted ids fall back to a new chat).
 * - `/` and `/chat` open a new chat room (reusing an existing blank draft).
 * - Any other view restores the previously active conversation.
 */
export function resolveRouteConversation(
  state: ChatConversationStoreState,
  opts: { routeConversationId?: string | null; startNewChat: boolean; nowMs?: number }
): RouteConversationResolution {
  const conversations = state.conversations;
  const routeId = opts.routeConversationId ? sanitizeConversationId(opts.routeConversationId) : null;

  const newChat = (): RouteConversationResolution => {
    const existing = conversations.find((c) => isEmptyDraftConversation(c));
    if (existing) {
      return { conversations, activeConversationId: existing.id, redirectHome: true };
    }
    const fresh = createConversationMeta({
      title: DEFAULT_CONVERSATION_TITLE,
      titleSource: 'default',
      nowMs: opts.nowMs,
    });
    return {
      conversations: [fresh, ...conversations],
      activeConversationId: fresh.id,
      redirectHome: true,
    };
  };

  if (routeId) {
    if (conversations.some((c) => c.id === routeId)) {
      return { conversations, activeConversationId: routeId, redirectHome: false };
    }
    if (state.deletedIds.includes(routeId)) return newChat();
    const placeholder = createConversationMeta({
      id: routeId,
      title: DEFAULT_CONVERSATION_TITLE,
      titleSource: 'default',
      nowMs: opts.nowMs,
    });
    return {
      conversations: [placeholder, ...conversations],
      activeConversationId: routeId,
      redirectHome: false,
    };
  }
  if (opts.startNewChat) {
    const res = newChat();
    return res;
  }
  return {
    conversations,
    activeConversationId: state.activeConversationId || conversations[0]?.id || MAIN_CONVERSATION_ID,
    redirectHome: false,
  };
}

export function buildMessagePreview(text: string): string {
  return shortenHexInText(String(text || ''))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110);
}

/**
 * Groups conversations cleanly like Gemini / Claude / ChatGPT:
 * Pinned -> Today -> Yesterday -> Previous 7 Days -> Previous 30 Days -> Older.
 */
export function groupConversationsByRecency(
  conversations: ChatConversationMeta[],
  nowMs = Date.now()
): ConversationGroup[] {
  const startOfToday = new Date(nowMs);
  startOfToday.setHours(0, 0, 0, 0);
  const todayMs = startOfToday.getTime();
  const yesterdayMs = todayMs - 86_400_000;
  const sevenDaysMs = todayMs - 7 * 86_400_000;
  const thirtyDaysMs = todayMs - 30 * 86_400_000;

  const buckets: Record<ConversationGroup['label'], ChatConversationMeta[]> = {
    Pinned: [],
    Today: [],
    Yesterday: [],
    'Previous 7 Days': [],
    'Previous 30 Days': [],
    Older: [],
  };

  const sorted = [...conversations].sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  for (const conv of sorted) {
    if (conv.pinned) {
      buckets.Pinned.push(conv);
      continue;
    }
    const ts = conv.updatedAtMs || conv.createdAtMs || 0;
    if (ts >= todayMs) buckets.Today.push(conv);
    else if (ts >= yesterdayMs) buckets.Yesterday.push(conv);
    else if (ts >= sevenDaysMs) buckets['Previous 7 Days'].push(conv);
    else if (ts >= thirtyDaysMs) buckets['Previous 30 Days'].push(conv);
    else buckets.Older.push(conv);
  }

  const order: ConversationGroup['label'][] = [
    'Pinned',
    'Today',
    'Yesterday',
    'Previous 7 Days',
    'Previous 30 Days',
    'Older',
  ];
  return order
    .filter((label) => buckets[label].length > 0)
    .map((label) => ({ label, items: buckets[label] }));
}

function normalizeConversationItem(raw: unknown): ChatConversationMeta | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, any>;
  const id = typeof r.id === 'string' && r.id.trim() ? sanitizeConversationId(r.id) : '';
  if (!id) return null;
  const title = sanitizeConversationTitle(String(r.title || DEFAULT_CONVERSATION_TITLE));
  const rawSource = String(r.titleSource || '');
  const titleSource: ConversationTitleSource =
    rawSource === 'user' || rawSource === 'ai' || rawSource === 'heuristic' || rawSource === 'default'
      ? rawSource
      : title === DEFAULT_CONVERSATION_TITLE
        ? 'default'
        : 'heuristic';
  const createdAtMs =
    typeof r.createdAtMs === 'number' && Number.isFinite(r.createdAtMs) && r.createdAtMs > 0
      ? r.createdAtMs
      : Date.now();
  const updatedAtMs =
    typeof r.updatedAtMs === 'number' && Number.isFinite(r.updatedAtMs) && r.updatedAtMs > 0
      ? Math.max(createdAtMs, r.updatedAtMs)
      : createdAtMs;
  return {
    id,
    title,
    titleSource,
    createdAtMs,
    updatedAtMs,
    lastMessagePreview:
      typeof r.lastMessagePreview === 'string' ? r.lastMessagePreview.trim().slice(0, 120) : '',
    messageCount:
      typeof r.messageCount === 'number' && Number.isFinite(r.messageCount) && r.messageCount >= 0
        ? Math.floor(r.messageCount)
        : 0,
    ...(r.pinned === true ? { pinned: true } : {}),
  };
}

/**
 * Deterministic cross-device merge of conversation lists respecting user renames,
 * AI title upgrades, recency, and deletion tombstones.
 */
export function mergeConversationStates(
  local: ChatConversationStoreState,
  remote: Partial<{
    conversations: unknown;
    deletedIds: unknown;
    activeConversationId: unknown;
  }> | null | undefined
): ChatConversationStoreState {
  const deletedSet = new Set<string>(
    [
      ...(Array.isArray(local.deletedIds) ? local.deletedIds : []),
      ...(Array.isArray(remote?.deletedIds) ? (remote!.deletedIds as unknown[]) : []),
    ]
      .map((id) => sanitizeConversationId(String(id || '')))
      .filter((id) => id && id !== MAIN_CONVERSATION_ID)
  );

  const byId = new Map<string, ChatConversationMeta>();
  const ingest = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      const item = normalizeConversationItem(raw);
      if (!item) continue;
      if (deletedSet.has(item.id)) continue;
      const existing = byId.get(item.id);
      if (!existing) {
        byId.set(item.id, item);
        continue;
      }

      const existingRank = TITLE_SOURCE_RANK[existing.titleSource];
      const incomingRank = TITLE_SOURCE_RANK[item.titleSource];
      const takeIncomingTitle =
        incomingRank > existingRank ||
        (incomingRank === existingRank && item.updatedAtMs > existing.updatedAtMs);

      const newerIsIncoming = item.updatedAtMs >= existing.updatedAtMs;
      byId.set(item.id, {
        id: item.id,
        title: takeIncomingTitle ? item.title : existing.title,
        titleSource: takeIncomingTitle ? item.titleSource : existing.titleSource,
        createdAtMs: Math.min(existing.createdAtMs, item.createdAtMs),
        updatedAtMs: Math.max(existing.updatedAtMs, item.updatedAtMs),
        lastMessagePreview:
          (newerIsIncoming ? item.lastMessagePreview : existing.lastMessagePreview) ||
          existing.lastMessagePreview ||
          item.lastMessagePreview,
        messageCount: Math.max(existing.messageCount, item.messageCount),
        pinned: newerIsIncoming ? Boolean(item.pinned) : Boolean(existing.pinned),
      });
    }
  };

  ingest(local.conversations);
  ingest(remote?.conversations);

  const mergedList = Array.from(byId.values())
    .filter((c) => !isEmptyDraftConversation(c) || c.id === sanitizeConversationId(local.activeConversationId))
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
    .slice(0, MAX_CONVERSATIONS);

  const preferredActive = sanitizeConversationId(local.activeConversationId);
  const activeConversationId = mergedList.some((c) => c.id === preferredActive)
    ? preferredActive
    : mergedList[0]?.id || MAIN_CONVERSATION_ID;

  return {
    conversations: mergedList,
    activeConversationId,
    deletedIds: Array.from(deletedSet).slice(-MAX_DELETED_IDS),
  };
}

export function loadConversationState(
  userKey?: string | null,
  storageOverride?: Pick<Storage, 'getItem'> | null
): ChatConversationStoreState | null {
  const store = storageOverride ?? (typeof window !== 'undefined' ? window.localStorage : null);
  const uid = sanitizeUserKey(userKey);
  if (!store || !uid) return null;
  try {
    const raw = store.getItem(`${STORAGE_PREFIX}${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, any>;
    const conversations = Array.isArray(parsed.conversations)
      ? parsed.conversations
          .map((c: unknown) => normalizeConversationItem(c))
          .filter((c: ChatConversationMeta | null): c is ChatConversationMeta => Boolean(c))
      : [];
    const deletedIds = Array.isArray(parsed.deletedIds)
      ? parsed.deletedIds
          .map((id: unknown) => sanitizeConversationId(String(id || '')))
          .filter((id: string) => id && id !== MAIN_CONVERSATION_ID)
      : [];
    const activeId = sanitizeConversationId(parsed.activeConversationId);
    return {
      conversations,
      activeConversationId: conversations.some((c) => c.id === activeId)
        ? activeId
        : conversations[0]?.id || MAIN_CONVERSATION_ID,
      deletedIds: deletedIds.slice(-MAX_DELETED_IDS),
    };
  } catch {
    return null;
  }
}

export function saveConversationState(
  userKey: string | null | undefined,
  state: ChatConversationStoreState,
  storageOverride?: Pick<Storage, 'setItem'> | null
): void {
  const store = storageOverride ?? (typeof window !== 'undefined' ? window.localStorage : null);
  const uid = sanitizeUserKey(userKey);
  if (!store || !uid) return;
  try {
    const persistedConvs = state.conversations
      .filter((c) => !isEmptyDraftConversation(c))
      .slice(0, MAX_CONVERSATIONS);
    const activeClean = sanitizeConversationId(state.activeConversationId);
    const compact: ChatConversationStoreState = {
      conversations: persistedConvs,
      activeConversationId: persistedConvs.some((c) => c.id === activeClean)
        ? activeClean
        : persistedConvs[0]?.id || MAIN_CONVERSATION_ID,
      deletedIds: state.deletedIds.slice(-MAX_DELETED_IDS),
    };
    store.setItem(`${STORAGE_PREFIX}${uid}`, JSON.stringify(compact));
  } catch {
    // ignore quota errors
  }
}

export function loadThreadComposerDraft(
  userKey: string | null | undefined,
  conversationId: string,
  storageOverride?: Pick<Storage, 'getItem'> | null
): string {
  const store = storageOverride ?? (typeof window !== 'undefined' ? window.localStorage : null);
  const uid = sanitizeUserKey(userKey);
  if (!store || !uid) return '';
  try {
    return store.getItem(`${DRAFT_PREFIX}${uid}:${sanitizeConversationId(conversationId)}`) || '';
  } catch {
    return '';
  }
}

export function saveThreadComposerDraft(
  userKey: string | null | undefined,
  conversationId: string,
  draft: string,
  storageOverride?: Pick<Storage, 'setItem' | 'removeItem'> | null
): void {
  const store = storageOverride ?? (typeof window !== 'undefined' ? window.localStorage : null);
  const uid = sanitizeUserKey(userKey);
  if (!store || !uid) return;
  const key = `${DRAFT_PREFIX}${uid}:${sanitizeConversationId(conversationId)}`;
  try {
    if (!draft.trim()) {
      store.removeItem(key);
    } else {
      store.setItem(key, draft.slice(0, 4000));
    }
  } catch {
    // ignore quota errors
  }
}

/**
 * Non-blocking async title refinement backed by `POST /api/chat/title`.
 * Returns null cleanly if offline, slow, or unchanged.
 */
export async function requestAiConversationTitle(
  firstUserMessage: string,
  firstAgentReply?: string
): Promise<string | null> {
  const cleanUser = String(firstUserMessage || '').trim();
  if (!cleanUser) return null;
  try {
    const res = await backendFetch(`${getBackendBaseUrl()}/api/chat/title`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        firstUserMessage: cleanUser.slice(0, 260),
        firstAgentReply: String(firstAgentReply || '').trim().slice(0, 220),
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; title?: string };
    const title = sanitizeConversationTitle(String(data?.title || ''));
    return title && title !== DEFAULT_CONVERSATION_TITLE ? title : null;
  } catch {
    return null;
  }
}
