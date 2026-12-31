import crypto from 'node:crypto';
import { sb, must, ciEq, likeEscape, nowIso } from './supabase.js';
import { hasExplicitCalendarDate, parseTimestampMs } from './user-data/message-timestamps.js';
import { collapseTurnEchoes } from './chat-echo.js';
import { SUI_EXPLORER_BASE_URL } from './utils/constants.js';

// ==========================================================
// Off-chain user state: balances, user records, agent voice identity.
// Stored in Supabase (Postgres); tables are defined in ../supabase/schema.sql.
// ==========================================================

type Row = Record<string, any>;

const lower = (s?: string | null) => (s && s.trim() ? s.trim().toLowerCase() : null);
const trim = (s?: string | null) => (s && s.trim() ? s.trim() : null);

export function formatSuiNumber(sui: number): string {
  return sui.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
}

// ---------------- user_records ----------------

export interface UserRecord {
  user_address: string;
  gmail_email: string | null;
  auth_mode: string | null;
  iwallet_agent_name: string | null;
  iwallet_identity_id: string | null;
  iwallet_suins_name: string | null;
  agent_call_name: string | null;
  agent_pronunciation: string | null;
  active_policy_id: string | null;
  max_budget_sui: string | null;
  gas_station_tx_digest: string | null;
  chat_messages_json: string | null;
  latest_receipt_json: string | null;
  preferences_json: string | null;
  updated_at: string;
}

export interface SaveUserRecordParams {
  userAddress: string;
  gmailEmail?: string | null;
  authMode?: string | null;
  iwalletAgentName?: string | null;
  iwalletIdentityId?: string | null;
  iwalletSuinsName?: string | null;
  agentCallName?: string | null;
  agentPronunciation?: string | null;
  activePolicyId?: string | null;
  maxBudgetSui?: string | null;
  gasStationTxDigest?: string | null;
  chatMessagesJson?: string | null;
  clearChatMessages?: boolean;
  latestReceiptJson?: string | null;
  clearLatestReceipt?: boolean;
  preferencesJson?: string | null;
  /** When true (verified Domain Passkey Recovery), promote `userAddress` to the new canonical primary key while merging chat history & preferences from the previous row. */
  replaceCanonicalAddress?: boolean;
}

function safeParseJsonObject(raw?: string | null): Record<string, any> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function safeParseJsonArray(raw?: string | null): Array<Record<string, any>> {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is Record<string, any> => Boolean(item && typeof item === 'object'))
      : [];
  } catch {
    return [];
  }
}

const CONV_TITLE_SOURCE_RANK: Record<string, number> = {
  default: 0,
  heuristic: 1,
  ai: 2,
  user: 3,
};

function sanitizeConvIdServer(raw: unknown): string {
  const clean = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '');
  return clean.slice(0, 64);
}

function mergeChatConversationPreferences(
  existingObj: Record<string, any>,
  incomingObj: Record<string, any>
): { chatConversations?: Array<Record<string, any>>; deletedConversationIds?: string[] } {
  const hasExistingConvs = Array.isArray(existingObj.chatConversations);
  const hasIncomingConvs = Array.isArray(incomingObj.chatConversations);
  const hasExistingDel = Array.isArray(existingObj.deletedConversationIds);
  const hasIncomingDel = Array.isArray(incomingObj.deletedConversationIds);

  if (!hasExistingConvs && !hasIncomingConvs && !hasExistingDel && !hasIncomingDel) {
    return {};
  }

  const deletedSet = new Set<string>();
  for (const rawId of [
    ...(hasExistingDel ? (existingObj.deletedConversationIds as unknown[]) : []),
    ...(hasIncomingDel ? (incomingObj.deletedConversationIds as unknown[]) : []),
  ]) {
    const cleanId = sanitizeConvIdServer(rawId);
    if (cleanId && cleanId !== 'main') deletedSet.add(cleanId);
  }

  const byId = new Map<string, Record<string, any>>();
  const ingestList = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue;
      const r = raw as Record<string, any>;
      const id = sanitizeConvIdServer(r.id);
      if (!id || deletedSet.has(id)) continue;
      const title = String(r.title || 'New Chat').trim().slice(0, 60) || 'New Chat';
      const titleSource =
        r.titleSource === 'user' ||
        r.titleSource === 'ai' ||
        r.titleSource === 'heuristic' ||
        r.titleSource === 'default'
          ? r.titleSource
          : title === 'New Chat'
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
      const item: Record<string, any> = {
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

      const existing = byId.get(id);
      if (!existing) {
        byId.set(id, item);
        continue;
      }

      const existingRank = CONV_TITLE_SOURCE_RANK[existing.titleSource] ?? 0;
      const incomingRank = CONV_TITLE_SOURCE_RANK[item.titleSource] ?? 0;
      const takeIncomingTitle =
        incomingRank > existingRank ||
        (incomingRank === existingRank && item.updatedAtMs > existing.updatedAtMs);
      const newerIsIncoming = item.updatedAtMs >= existing.updatedAtMs;
      const mergedPinned = newerIsIncoming ? Boolean(item.pinned) : Boolean(existing.pinned);

      byId.set(id, {
        id,
        title: takeIncomingTitle ? item.title : existing.title,
        titleSource: takeIncomingTitle ? item.titleSource : existing.titleSource,
        createdAtMs: Math.min(existing.createdAtMs, item.createdAtMs),
        updatedAtMs: Math.max(existing.updatedAtMs, item.updatedAtMs),
        lastMessagePreview:
          (newerIsIncoming ? item.lastMessagePreview : existing.lastMessagePreview) ||
          existing.lastMessagePreview ||
          item.lastMessagePreview,
        messageCount: Math.max(existing.messageCount, item.messageCount),
        ...(mergedPinned ? { pinned: true } : {}),
      });
    }
  };

  ingestList(existingObj.chatConversations);
  ingestList(incomingObj.chatConversations);

  const mergedConvs = Array.from(byId.values())
    .sort((a, b) => Number(b.updatedAtMs || 0) - Number(a.updatedAtMs || 0))
    .slice(0, 120);
  const mergedDeleted = Array.from(deletedSet).slice(-120);

  return {
    ...(hasExistingConvs || hasIncomingConvs ? { chatConversations: mergedConvs } : {}),
    ...(hasExistingDel || hasIncomingDel ? { deletedConversationIds: mergedDeleted } : {}),
  };
}

/**
 * Deep-merges existing `preferences_json` with incoming `preferencesJson` so Passkey bindings
 * (`passkeyAddress`, `passkeyPublicKey`, `passkeyCredentialId`, `custodyMode`, `suinsNftId`),
 * `voicePersona`, and cross-device `chatConversations`/`deletedConversationIds` can NEVER clobber
 * one another during partial or concurrent multi-device updates.
 */
export function mergePreferencesJson(
  existingRaw?: string | null,
  incomingRaw?: string | null
): string | null {
  const existingObj = safeParseJsonObject(existingRaw);
  const incomingObj = safeParseJsonObject(incomingRaw);
  // Strict client-only ZK key policy: never retain or accept server-stored ZK backup blobs
  delete existingObj.encryptedZkBackupsByIdentity;
  delete incomingObj.encryptedZkBackupsByIdentity;
  const hasExisting = Object.keys(existingObj).length > 0;
  const hasIncoming = Object.keys(incomingObj).length > 0;
  if (!hasExisting && !hasIncoming) return null;
  if (!hasIncoming) return JSON.stringify(existingObj);
  if (!hasExisting) return JSON.stringify(incomingObj);

  const merged: Record<string, any> = {
    ...existingObj,
    ...incomingObj,
  };
  delete merged.encryptedZkBackupsByIdentity;
  if (
    existingObj.voicePersona &&
    typeof existingObj.voicePersona === 'object' &&
    incomingObj.voicePersona &&
    typeof incomingObj.voicePersona === 'object'
  ) {
    merged.voicePersona = {
      ...existingObj.voicePersona,
      ...incomingObj.voicePersona,
    };
  }
  if (
    existingObj.voiceSettings &&
    typeof existingObj.voiceSettings === 'object' &&
    incomingObj.voiceSettings &&
    typeof incomingObj.voiceSettings === 'object'
  ) {
    merged.voiceSettings = {
      ...existingObj.voiceSettings,
      ...incomingObj.voiceSettings,
    };
  }
  if (
    existingObj.chainNetworks &&
    typeof existingObj.chainNetworks === 'object' &&
    incomingObj.chainNetworks &&
    typeof incomingObj.chainNetworks === 'object'
  ) {
    merged.chainNetworks = {
      ...existingObj.chainNetworks,
      ...incomingObj.chainNetworks,
    };
  }
  const mergedConvPrefs = mergeChatConversationPreferences(existingObj, incomingObj);
  if (mergedConvPrefs.chatConversations !== undefined) {
    merged.chatConversations = mergedConvPrefs.chatConversations;
  }
  if (mergedConvPrefs.deletedConversationIds !== undefined) {
    merged.deletedConversationIds = mergedConvPrefs.deletedConversationIds;
  }
  if (
    existingObj.memwalBackup &&
    typeof existingObj.memwalBackup === 'object' &&
    incomingObj.memwalBackup &&
    typeof incomingObj.memwalBackup === 'object'
  ) {
    merged.memwalBackup = {
      ...existingObj.memwalBackup,
      ...incomingObj.memwalBackup,
      config: {
        ...(existingObj.memwalBackup.config || {}),
        ...(incomingObj.memwalBackup.config || {}),
      },
      reserve: {
        ...(existingObj.memwalBackup.reserve || {}),
        ...(incomingObj.memwalBackup.reserve || {}),
      },
    };
  }
  return JSON.stringify(merged);
}

const TRANSIENT_CLIENT_ERROR_RE =
  /^Error:\s*(?:Authentication required|Invalid or expired session|Failed to fetch|Network(?:Error|\s+failure))/i;

function isTransientChatErrorMessage(m: Record<string, any> | null | undefined): boolean {
  if (!m || typeof m !== 'object') return false;
  const role = String(m.role || '').trim().toLowerCase();
  const text = String(m.text || '').trim();
  if (!role || !text) return true;
  return role === 'agent' && TRANSIENT_CLIENT_ERROR_RE.test(text);
}

function stripRepeatedContiguousBlocks(
  list: Array<Record<string, any>>,
  blockSize = 4
): Array<Record<string, any>> {
  if (list.length < blockSize * 2) return list;
  const blockSig = (m: Record<string, any>) =>
    `${String(m.role || '').trim().toLowerCase()}::${String(m.timestamp || '').trim()}::${String(m.text || '').trim()}`;
  const seenBlocks = new Set<string>();
  const out: Array<Record<string, any>> = [];
  let i = 0;
  while (i < list.length) {
    if (i + blockSize <= list.length) {
      const key = list
        .slice(i, i + blockSize)
        .map(blockSig)
        .join('||');
      if (seenBlocks.has(key)) {
        i += 1;
        continue;
      }
      seenBlocks.add(key);
    }
    out.push(list[i]!);
    i += 1;
  }
  return out;
}

/**
 * Non-destructively merges `chat_messages_json` arrays so an empty `[]` or partial client
 * state during reload/reconnect races NEVER wipes existing SQL conversation history.
 * Supports stable `id` + `createdAtMs` fields while staying backward-compatible with `role::text`.
 */
export function mergeChatMessagesJson(
  existingRaw?: string | null,
  incomingRaw?: string | null,
  maxMessages = 600
): string | null {
  const existingList = stripRepeatedContiguousBlocks(
    safeParseJsonArray(existingRaw).filter((m) => !isTransientChatErrorMessage(m))
  );
  const incomingList = stripRepeatedContiguousBlocks(
    safeParseJsonArray(incomingRaw).filter((m) => !isTransientChatErrorMessage(m))
  );

  if (existingList.length === 0 && incomingList.length === 0) {
    return existingRaw && existingRaw.trim() === '[]' ? '[]' : null;
  }
  if (incomingList.length === 0) {
    return JSON.stringify(collapseTurnEchoes(existingList).slice(-maxMessages));
  }

  const msgSig = (m: Record<string, any>) =>
    `${String(m.role || '').trim().toLowerCase()}::${String(m.text || '').trim()}`;
  const SAME_TURN_UUID_COALESCE_WINDOW_MS = 120_000;

  const existingMerged: Array<Record<string, any>> = existingList.map((m) => ({ ...m }));
  const existingLen = existingMerged.length;
  const indexById = new Map<string, number>();
  existingMerged.forEach((m, idx) => {
    if (typeof m.id === 'string' && m.id.trim()) {
      indexById.set(m.id.trim(), idx);
    }
  });

  const matchedExistingIndices = new Set<number>();
  let searchFrom = 0;

  const tryMatchExisting = (
    inc: Record<string, any>,
    incId: string,
    incMs: number | null,
    targetSig: string
  ): number => {
    if (incId && indexById.has(incId)) {
      const byId = indexById.get(incId)!;
      if (!matchedExistingIndices.has(byId)) return byId;
    }

    const canCoalesce = (cand: Record<string, any>): boolean => {
      if (msgSig(cand) !== targetSig) return false;
      const candidateId =
        typeof cand.id === 'string' && cand.id.trim() ? cand.id.trim() : '';
      if (incId && candidateId && incId !== candidateId) {
        // Server (`appendChatTurnToUserRecordInDb`) and client (`createChatMsgId`) generate
        // distinct UUIDs for the exact same turn. Coalesce when their timestamps fall within
        // the same 2-minute turn window while keeping distinct repeated prompts hours apart.
        const candMs = parseTimestampMs(cand.createdAtMs, cand.timestamp);
        const isSameTurnWindow =
          incMs !== null &&
          candMs !== null &&
          Math.abs(incMs - candMs) <= SAME_TURN_UUID_COALESCE_WINDOW_MS;
        return isSameTurnWindow;
      }
      return true;
    };

    // Prefer monotonic forward scan from `searchFrom` (never jumping past existingLen on misses!)
    for (let i = searchFrom; i < existingLen; i++) {
      if (matchedExistingIndices.has(i)) continue;
      if (canCoalesce(existingMerged[i]!)) return i;
    }
    // Fallback scan earlier unmatched entries only when timestamps or display clocks align
    // (prevents shifted/truncated client caches from duplicating older legacy history)
    const incTsStr = typeof inc.timestamp === 'string' ? inc.timestamp.trim() : '';
    for (let i = 0; i < searchFrom; i++) {
      if (matchedExistingIndices.has(i)) continue;
      const cand = existingMerged[i]!;
      if (!canCoalesce(cand)) continue;
      const candMs = parseTimestampMs(cand.createdAtMs, cand.timestamp);
      if (incMs !== null && candMs !== null) {
        if (Math.abs(incMs - candMs) <= SAME_TURN_UUID_COALESCE_WINDOW_MS) return i;
      } else {
        const candTsStr = typeof cand.timestamp === 'string' ? cand.timestamp.trim() : '';
        if (incTsStr && candTsStr && incTsStr === candTsStr) return i;
        if (!incId && !cand.id) return i;
      }
    }
    return -1;
  };

  interface UnmatchedIncoming {
    incPos: number;
    prevMatchedExistingIdx: number;
    entry: Record<string, any>;
    createdAtMs: number | null;
  }
  const unmatched: UnmatchedIncoming[] = [];
  let firstMatchedIncPos = -1;
  let firstMatchedExistingIdx = -1;
  let lastMatchedIncPos = -1;
  let lastMatchedExistingIdx = -1;

  for (let incPos = 0; incPos < incomingList.length; incPos++) {
    const inc = incomingList[incPos]!;
    const incText = String(inc.text || '').trim();
    const incRole = String(inc.role || '').trim();
    if (!incText || !incRole) continue;
    if (incRole.toLowerCase() === 'agent' && TRANSIENT_CLIENT_ERROR_RE.test(incText)) {
      continue;
    }

    const incId = typeof inc.id === 'string' && inc.id.trim() ? inc.id.trim() : '';
    const incMs = parseTimestampMs(inc.createdAtMs, inc.timestamp);
    const targetSig = msgSig(inc);
    const matchedIdx = tryMatchExisting(inc, incId, incMs, targetSig);

    const validArtStudio =
      inc.nftArtStudio &&
      typeof inc.nftArtStudio === 'object' &&
      (inc.nftArtStudio as Record<string, any>).kind === 'nft_art_studio'
        ? inc.nftArtStudio
        : undefined;
    const validA2uiSurfaces = Array.isArray(inc.a2uiSurfaces)
      ? inc.a2uiSurfaces.filter(
          (s: any) => s && typeof s === 'object' && s.kind === 'a2ui_surface' && s.version === '1.0'
        )
      : undefined;

    const matchedEntry = matchedIdx >= 0 ? existingMerged[matchedIdx] : undefined;
    if (matchedIdx >= 0 && matchedEntry) {
      matchedExistingIndices.add(matchedIdx);
      const resolvedId =
        (typeof matchedEntry.id === 'string' && matchedEntry.id.trim()) || incId || undefined;
      const matchedMs = parseTimestampMs(matchedEntry.createdAtMs, matchedEntry.timestamp);
      const incParsedMs = parseTimestampMs(inc.createdAtMs, inc.timestamp);
      const resolvedCreatedAtMs =
        matchedMs !== null && incParsedMs !== null
          ? Math.min(matchedMs, incParsedMs)
          : (matchedMs ?? incParsedMs ?? undefined);
      const resolvedTimestamp =
        hasExplicitCalendarDate(matchedEntry.timestamp)
          ? matchedEntry.timestamp
          : hasExplicitCalendarDate(inc.timestamp)
            ? inc.timestamp
            : matchedEntry.timestamp || inc.timestamp;
      existingMerged[matchedIdx] = {
        ...matchedEntry,
        ...(resolvedId ? { id: resolvedId } : {}),
        ...(resolvedCreatedAtMs !== undefined ? { createdAtMs: resolvedCreatedAtMs } : {}),
        ...(resolvedTimestamp ? { timestamp: resolvedTimestamp } : {}),
        ...(inc.sessionId ? { sessionId: inc.sessionId } : {}),
        ...(inc.userId ? { userId: inc.userId } : {}),
        ...(Array.isArray(inc.steps) && inc.steps.length > 0 ? { steps: inc.steps } : {}),
        ...(Array.isArray(inc.receipts) && inc.receipts.length > 0 ? { receipts: inc.receipts } : {}),
        ...(Array.isArray(inc.charts) && inc.charts.length > 0 ? { charts: inc.charts } : {}),
        ...(validArtStudio ? { nftArtStudio: validArtStudio } : {}),
        ...(validA2uiSurfaces && validA2uiSurfaces.length > 0
          ? { a2uiSurfaces: validA2uiSurfaces }
          : {}),
        ...(inc.workerTrace ? { workerTrace: inc.workerTrace } : {}),
      };
      if (resolvedId) indexById.set(resolvedId, matchedIdx);
      if (firstMatchedIncPos < 0) {
        firstMatchedIncPos = incPos;
        firstMatchedExistingIdx = matchedIdx;
      }
      lastMatchedIncPos = incPos;
      lastMatchedExistingIdx = matchedIdx;
      searchFrom = Math.max(searchFrom, matchedIdx + 1);
    } else {
      const incCreatedAtMs = parseTimestampMs(inc.createdAtMs, inc.timestamp) ?? undefined;
      const cleanEntry: Record<string, any> = {
        role: incRole,
        text: incText,
        ...(incId ? { id: incId } : {}),
        ...(incCreatedAtMs !== undefined ? { createdAtMs: incCreatedAtMs } : {}),
        ...(inc.timestamp ? { timestamp: inc.timestamp } : {}),
        ...(inc.sessionId ? { sessionId: inc.sessionId } : {}),
        ...(inc.userId ? { userId: inc.userId } : {}),
        ...(Array.isArray(inc.steps) && inc.steps.length > 0 ? { steps: inc.steps } : {}),
        ...(Array.isArray(inc.receipts) && inc.receipts.length > 0 ? { receipts: inc.receipts } : {}),
        ...(Array.isArray(inc.charts) && inc.charts.length > 0 ? { charts: inc.charts } : {}),
        ...(validArtStudio ? { nftArtStudio: validArtStudio } : {}),
        ...(validA2uiSurfaces && validA2uiSurfaces.length > 0
          ? { a2uiSurfaces: validA2uiSurfaces }
          : {}),
        ...(inc.workerTrace ? { workerTrace: inc.workerTrace } : {}),
      };
      unmatched.push({
        incPos,
        prevMatchedExistingIdx: lastMatchedExistingIdx,
        entry: cleanEntry,
        createdAtMs: incCreatedAtMs ?? null,
      });
    }
  }

  // Place unmatched items without EVER appending evicted stale prefixes onto the tail of newer history:
  // - Prefix items before `firstMatchedIncPos` when `existing` is already at capacity and starts at 0
  //   were previously evicted by `.slice(-maxMessages)` -> drop them.
  // - Mid-stream unmatched items stay right after their preceding matched anchor instead of jumping to the tail.
  // - Tail items (after `lastMatchedIncPos`, or when nothing matched) append at the end.
  const prependItems: Array<Record<string, any>> = [];
  const insertAfterByIdx = new Map<number, Array<Record<string, any>>>();
  const appendItems: Array<Record<string, any>> = [];
  const existingWasEvictedAtFront = existingLen >= maxMessages && firstMatchedExistingIdx === 0;
  const legacyBlockSig = (m: Record<string, any>) =>
    `${String(m.role || '').trim().toLowerCase()}::${String(m.timestamp || '').trim()}::${String(m.text || '').trim()}`;
  const existingLegacySigs = new Set<string>(existingMerged.map(legacyBlockSig));
  const existingHasDatedEntries = existingMerged.some(
    (m) => parseTimestampMs(m.createdAtMs, m.timestamp) !== null
  );

  for (const u of unmatched) {
    // Guard against stale browser tabs re-syncing undated ID-less legacy copies after newer dated turns
    if (
      !u.entry.id &&
      u.createdAtMs === null &&
      existingHasDatedEntries &&
      existingLegacySigs.has(legacyBlockSig(u.entry))
    ) {
      continue;
    }
    if (firstMatchedIncPos >= 0 && u.incPos < firstMatchedIncPos) {
      if (existingWasEvictedAtFront) {
        continue;
      }
      prependItems.push(u.entry);
    } else if (lastMatchedIncPos >= 0 && u.incPos < lastMatchedIncPos && u.prevMatchedExistingIdx >= 0) {
      const bucket = insertAfterByIdx.get(u.prevMatchedExistingIdx) || [];
      bucket.push(u.entry);
      insertAfterByIdx.set(u.prevMatchedExistingIdx, bucket);
    } else {
      appendItems.push(u.entry);
    }
  }

  const merged: Array<Record<string, any>> = [...prependItems];
  for (let i = 0; i < existingLen; i++) {
    merged.push(existingMerged[i]!);
    const inserts = insertAfterByIdx.get(i);
    if (inserts) merged.push(...inserts);
  }
  merged.push(...appendItems);

  const collapsed = collapseTurnEchoes(merged);
  // Enforce deterministic chronological ordering by millisecond timestamp (with split-ms user -> agent
  // tie-breaking) while keeping undated legacy records anchored beside their preceding neighbor.
  let runningSortMs = 0;
  const ordered = collapsed
    .map((msg, origIdx) => {
      const ms = parseTimestampMs(msg.createdAtMs, msg.timestamp);
      const sortMs = ms !== null && ms > 0 ? ms : runningSortMs;
      if (ms !== null && ms > runningSortMs) runningSortMs = ms;
      return { msg, origIdx, sortMs };
    })
    .sort((a, b) => {
      if (a.sortMs !== b.sortMs) return a.sortMs - b.sortMs;
      const aId = String(a.msg.id || '');
      const bId = String(b.msg.id || '');
      const aBase = aId.replace(/:(?:u|a)$/, '');
      const bBase = bId.replace(/:(?:u|a)$/, '');
      if (aBase && aBase === bBase && aId !== bId) {
        if (aId.endsWith(':u') && bId.endsWith(':a')) return -1;
        if (aId.endsWith(':a') && bId.endsWith(':u')) return 1;
      }
      if (a.sortMs > 0) {
        const aRole = String(a.msg.role || '').toLowerCase();
        const bRole = String(b.msg.role || '').toLowerCase();
        if (aRole !== bRole) {
          if (aRole === 'user' && bRole === 'agent') return -1;
          if (aRole === 'agent' && bRole === 'user') return 1;
        }
      }
      return a.origIdx - b.origIdx;
    })
    .map((entry) => entry.msg);

  return JSON.stringify(ordered.slice(-maxMessages));
}

let lastServerChatTimestampMs = 0;
function nextServerMonotonicChatMs(): number {
  const now = Date.now();
  lastServerChatTimestampMs = now > lastServerChatTimestampMs ? now : lastServerChatTimestampMs + 1;
  return lastServerChatTimestampMs;
}

// Per-user FIFO write mutex with alias-group unification preventing concurrent
// `saveUserRecordToDb` read-modify-write races across `user_address`, `gmail_email`,
// and `iwallet_identity_id` aliases belonging to the same user.
const userRecordWriteTails = new Map<string, Promise<void>>();
const userRecordKeyAliases = new Map<string, string>();

function findCanonicalLockBucket(key: string): string {
  let root = key;
  while (userRecordKeyAliases.has(root) && userRecordKeyAliases.get(root) !== root) {
    root = userRecordKeyAliases.get(root)!;
  }
  let cur = key;
  while (cur !== root) {
    const next = userRecordKeyAliases.get(cur) || root;
    userRecordKeyAliases.set(cur, root);
    cur = next;
  }
  return root;
}

export async function withUserRecordWriteLock<T>(
  rawKeys: ReadonlyArray<string | null | undefined>,
  fn: () => Promise<T>
): Promise<T> {
  const keys = Array.from(
    new Set(
      rawKeys
        .map((k) => (typeof k === 'string' ? k.trim().toLowerCase() : ''))
        .filter(Boolean)
    )
  ).sort();
  if (keys.length === 0) {
    return fn();
  }

  // Bound alias map size so long-running processes stay memory-safe
  if (userRecordKeyAliases.size > 4000) {
    userRecordKeyAliases.clear();
  }

  const existingRoots = Array.from(new Set(keys.map((k) => findCanonicalLockBucket(k)))).sort();
  const unifiedRoot = existingRoots[0]!;
  for (const r of existingRoots) {
    if (r !== unifiedRoot) {
      userRecordKeyAliases.set(r, unifiedRoot);
    }
  }
  for (const k of keys) {
    userRecordKeyAliases.set(k, unifiedRoot);
  }

  const prevTails = existingRoots.map((r) => userRecordWriteTails.get(r) || Promise.resolve());
  let release!: () => void;
  const currentGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chainedTail = Promise.all(prevTails)
    .catch(() => undefined)
    .then(() => currentGate);

  for (const r of existingRoots) {
    userRecordWriteTails.set(r, chainedTail);
  }
  userRecordWriteTails.set(unifiedRoot, chainedTail);

  await Promise.all(prevTails).catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
    for (const r of existingRoots) {
      if (userRecordWriteTails.get(r) === chainedTail) {
        userRecordWriteTails.delete(r);
      }
    }
    if (userRecordWriteTails.get(unifiedRoot) === chainedTail) {
      userRecordWriteTails.delete(unifiedRoot);
    }
  }
}

export async function saveUserRecordToDb(p: SaveUserRecordParams): Promise<void> {
  const requestedAddr = p.userAddress?.trim().toLowerCase();
  if (!requestedAddr) return;

  await withUserRecordWriteLock([requestedAddr, p.gmailEmail, p.iwalletIdentityId], async () => {
    // Resolve canonical existing row across user_address, gmail_email, or iwallet_identity_id
    // and consolidate any split rows so desktop & mobile always share one single source of truth.
    const candidateMatches: Row[] = [];
    const primaryMatch = must(
      await sb.from('user_records').select('*').eq('user_address', requestedAddr).maybeSingle(),
      'saveUserRecordToDb lookup'
    ) as Row | null;
    if (primaryMatch) candidateMatches.push(primaryMatch);

    const orFilters = [
      ciEq('user_address', requestedAddr),
      p.gmailEmail ? ciEq('gmail_email', p.gmailEmail.trim().toLowerCase()) : '',
      p.iwalletIdentityId ? ciEq('iwallet_identity_id', p.iwalletIdentityId.trim().toLowerCase()) : '',
    ].filter(Boolean);

    if (orFilters.length > 0) {
      const relatedRows = (must(
        await sb
          .from('user_records')
          .select('*')
          .or(orFilters.join(','))
          .order('updated_at', { ascending: false })
          .limit(8),
        'saveUserRecordToDb related lookup'
      ) || []) as Row[];
      for (const r of relatedRows) {
        if (
          r?.user_address &&
          !candidateMatches.some(
            (m) => String(m.user_address || '').toLowerCase() === String(r.user_address).toLowerCase()
          )
        ) {
          candidateMatches.push(r);
        }
      }
    }

    // Prefer an existing 0x row over a legacy `gmail:` row as canonical primary key
    const existing =
      candidateMatches.find((r) => String(r.user_address || '').trim().toLowerCase().startsWith('0x')) ||
      candidateMatches[0] ||
      null;

    const existingAddr = existing?.user_address ? String(existing.user_address).trim().toLowerCase() : '';
    const canonicalAddr =
      p.replaceCanonicalAddress && requestedAddr.startsWith('0x')
        ? requestedAddr
        : existingAddr && (existingAddr.startsWith('0x') || !requestedAddr.startsWith('0x'))
          ? existingAddr
          : requestedAddr;

    let baseMessagesRaw: string | null = existing?.chat_messages_json ?? null;
    let basePrefsRaw: string | null = existing?.preferences_json ?? null;
    const duplicateAddrsToClean: string[] = [];

    for (const extra of candidateMatches) {
      const extraAddr = String(extra.user_address || '').trim().toLowerCase();
      if (!extraAddr || extraAddr === canonicalAddr) continue;
      baseMessagesRaw = mergeChatMessagesJson(baseMessagesRaw, extra.chat_messages_json);
      basePrefsRaw = mergePreferencesJson(basePrefsRaw, extra.preferences_json);
      const sameOwner =
        (p.gmailEmail &&
          extra.gmail_email &&
          String(extra.gmail_email).toLowerCase() === p.gmailEmail.trim().toLowerCase()) ||
        extraAddr.startsWith('gmail:') ||
        (p.iwalletIdentityId &&
          extra.iwallet_identity_id &&
          String(extra.iwallet_identity_id).toLowerCase() === p.iwalletIdentityId.trim().toLowerCase());
      if (sameOwner && canonicalAddr.startsWith('0x')) {
        duplicateAddrsToClean.push(extraAddr);
      }
    }

    const incomingChatJson = trim(p.chatMessagesJson);
    const mergedPrefs = mergePreferencesJson(basePrefsRaw, trim(p.preferencesJson));

    // A placeholder address (e.g. `owner@example.com` from fixtures) must never overwrite a real stored email.
    const incomingMail = lower(p.gmailEmail);
    const storedMail = lower(existing?.gmail_email ?? null);
    const isPlaceholderMail = (m: string | null) => Boolean(m && /@example\.(?:com|org|net)$/i.test(m));
    const safeGmail =
      incomingMail && isPlaceholderMail(incomingMail) && storedMail && !isPlaceholderMail(storedMail)
        ? storedMail
        : incomingMail;

    const cols: Array<[string, string | null]> = [
      ['gmail_email', safeGmail],
      ['auth_mode', trim(p.authMode)],
      ['iwallet_agent_name', trim(p.iwalletAgentName)],
      ['iwallet_identity_id', lower(p.iwalletIdentityId)],
      ['iwallet_suins_name', lower(p.iwalletSuinsName)],
      ['agent_call_name', trim(p.agentCallName)],
      ['agent_pronunciation', trim(p.agentPronunciation)],
      ['active_policy_id', lower(p.activePolicyId)],
      ['max_budget_sui', trim(p.maxBudgetSui)],
      ['gas_station_tx_digest', trim(p.gasStationTxDigest)],
      ['latest_receipt_json', trim(p.latestReceiptJson)],
    ];

    // Metadata-only fast path: when updating an existing single row without touching chat messages,
    // issue a targeted `.update()` omitting `chat_messages_json` so chat history can NEVER be clobbered.
    if (
      existing &&
      existingAddr === canonicalAddr &&
      !p.clearChatMessages &&
      !incomingChatJson &&
      candidateMatches.length <= 1 &&
      duplicateAddrsToClean.length === 0
    ) {
      const updatePatch: Row = {
        updated_at: nowIso(),
      };
      if (trim(p.preferencesJson)) {
        updatePatch.preferences_json = mergedPrefs;
      }
      for (const [name, value] of cols) {
        if (value !== null) {
          updatePatch[name] = value;
        }
      }
      if (p.clearLatestReceipt) {
        updatePatch.latest_receipt_json = null;
      }
      must(
        await sb.from('user_records').update(updatePatch).eq('user_address', canonicalAddr),
        'saveUserRecordToDb metadata update'
      );
      invalidateUserRecordCache([
        canonicalAddr,
        requestedAddr,
        incomingMail,
        storedMail,
        p.iwalletIdentityId,
        existing?.iwallet_identity_id,
        p.iwalletSuinsName,
        existing?.iwallet_suins_name,
        p.agentCallName,
        existing?.agent_call_name,
      ]);
      return;
    }

    const mergedMessages = p.clearChatMessages
      ? null
      : mergeChatMessagesJson(baseMessagesRaw, incomingChatJson);

    // COALESCE semantics: null values never overwrite what is already stored unless explicitly cleared
    const row: Row = {
      user_address: canonicalAddr,
      updated_at: nowIso(),
      chat_messages_json: mergedMessages,
      preferences_json: mergedPrefs,
    };
    for (const [name, value] of cols) row[name] = value ?? existing?.[name] ?? null;
    if (p.clearLatestReceipt) {
      row.latest_receipt_json = null;
    }
    must(await sb.from('user_records').upsert(row, { onConflict: 'user_address' }), 'saveUserRecordToDb');

    for (const dupAddr of duplicateAddrsToClean) {
      await sb.from('user_records').delete().eq('user_address', dupAddr);
    }
    invalidateUserRecordCache([
      canonicalAddr,
      requestedAddr,
      incomingMail,
      storedMail,
      p.iwalletIdentityId,
      existing?.iwallet_identity_id,
      p.iwalletSuinsName,
      existing?.iwallet_suins_name,
      p.agentCallName,
      existing?.agent_call_name,
      ...duplicateAddrsToClean,
    ]);
  });
}

const MAX_RECENT_RAM_USERS = 250;
const MAX_RECENT_RAM_TURNS_PER_USER = 48;
const recentChatTurnsRamCache = new Map<
  string,
  Array<{ role: 'user' | 'assistant'; content: string; timestamp?: string }>
>();

function appendRecentChatTurnsToRam(
  keys: Array<string | null | undefined>,
  entries: Array<{ role: 'user' | 'assistant'; content: string; timestamp?: string }>
): void {
  const validKeys = Array.from(
    new Set(keys.map((k) => String(k || '').trim().toLowerCase()).filter(Boolean))
  );
  const cleanEntries = entries.filter((e) => e.content.trim().length > 0);
  if (validKeys.length === 0 || cleanEntries.length === 0) return;

  for (const key of validKeys) {
    const prev = recentChatTurnsRamCache.get(key) || [];
    const next = [...prev, ...cleanEntries].slice(-MAX_RECENT_RAM_TURNS_PER_USER);
    recentChatTurnsRamCache.delete(key);
    if (recentChatTurnsRamCache.size >= MAX_RECENT_RAM_USERS) {
      const oldest = recentChatTurnsRamCache.keys().next().value;
      if (oldest) recentChatTurnsRamCache.delete(oldest);
    }
    recentChatTurnsRamCache.set(key, next);
  }
}

export function isSupabaseChatMessagesWriteEnabled(): boolean {
  return (process.env.CHAT_MESSAGES_SUPABASE_WRITE_ENABLED || 'false').trim().toLowerCase() === 'true';
}

/**
 * Records recent turns into the per-account RAM cache so text chat, client-owned live turns,
 * and Gemini Live reconnects share immediate conversational continuity without writing duplicate
 * chat_messages_json blobs to Supabase.
 */
export function recordRecentChatTurnsInRam(params: {
  userAddress?: string | null;
  gmail?: string | null;
  turns: ReadonlyArray<{ role: 'user' | 'assistant'; content: string; timestamp?: string }>;
}): void {
  const addr = params.userAddress?.trim().toLowerCase() || '';
  const mail = params.gmail?.trim().toLowerCase() || '';
  if (!addr && !mail) return;
  const cleanTurns = (params.turns || [])
    .map((t) => ({
      role: t.role === 'user' ? ('user' as const) : ('assistant' as const),
      content: String(t.content || '').trim().slice(0, 800),
      ...(typeof t.timestamp === 'string' ? { timestamp: t.timestamp } : {}),
    }))
    .filter((t) => t.content.length > 0);
  if (cleanTurns.length === 0) return;
  appendRecentChatTurnsToRam([addr, mail ? `gmail:${mail}` : null, mail], cleanTurns);
}

export async function appendChatTurnToUserRecordInDb(params: {
  userAddress?: string | null;
  gmail?: string | null;
  userId?: string | null;
  sessionId?: string | null;
  userText: string;
  agentText: string;
  timestamp?: string;
  /** Stable ids (e.g. `${turnId}:u` / `${turnId}:a`) so every writer of the same turn converges on one row. */
  userMsgId?: string;
  agentMsgId?: string;
  steps?: Array<Record<string, any>>;
  receipts?: Array<Record<string, any>>;
  charts?: Array<Record<string, any>>;
  nftArtStudio?: Record<string, any> | null;
  a2uiSurfaces?: Array<Record<string, any>>;
}): Promise<void> {
  const uText = (params.userText || '').trim();
  const aText = (params.agentText || '').trim();
  if (!uText && !aText) return;

  const addr = params.userAddress?.trim().toLowerCase() || '';
  const mail = params.gmail?.trim().toLowerCase() || '';
  const rec =
    (addr ? await getUserRecordByAddressOrEmail(addr).catch(() => null) : null) ||
    (mail ? await getUserRecordByAddressOrEmail(mail).catch(() => null) : null);

  const targetAddr = rec?.user_address || addr || (mail ? `gmail:${mail}` : '');
  if (!targetAddr) return;

  const userMs = nextServerMonotonicChatMs();
  const agentMs = nextServerMonotonicChatMs();
  const userTs = params.timestamp || new Date(userMs).toISOString();
  const agentTs = params.timestamp || new Date(agentMs).toISOString();

  const txOnlyReceipts = Array.isArray(params.receipts)
    ? params.receipts.filter(
        (r) =>
          (Array.isArray(r?.transactions) &&
            r.transactions.some((tx: any) => Boolean(tx?.suiscanUrl || tx?.digest))) ||
          (Array.isArray(r?.objects) &&
            r.objects.some((obj: any) =>
              /linq\s+(?:offramp\s+)?order\s+id/i.test(String(obj?.label || ''))
            )) ||
          (Array.isArray(r?.metrics) &&
            r.metrics.some((m: any) =>
              /virtual\s+account\s*\(nuban\)|nuban\s+account/i.test(String(m?.label || ''))
            ))
      )
    : [];

  const partitionMeta = {
    ...(params.userId ? { userId: String(params.userId).trim().toLowerCase() } : {}),
    ...(params.sessionId ? { sessionId: String(params.sessionId).trim() } : {}),
  };

  const newEntries: Array<Record<string, any>> = [];
  if (uText) {
    newEntries.push({
      id: params.userMsgId?.trim() || crypto.randomUUID(),
      createdAtMs: userMs,
      role: 'user',
      text: uText,
      timestamp: userTs,
      ...partitionMeta,
    });
  }
  if (aText) {
    newEntries.push({
      id: params.agentMsgId?.trim() || crypto.randomUUID(),
      createdAtMs: agentMs,
      role: 'agent',
      text: aText,
      timestamp: agentTs,
      ...partitionMeta,
      ...(Array.isArray(params.steps) && params.steps.length > 0 ? { steps: params.steps } : {}),
      ...(txOnlyReceipts.length > 0 ? { receipts: txOnlyReceipts } : {}),
      ...(Array.isArray(params.charts) && params.charts.length > 0 ? { charts: params.charts } : {}),
      ...(params.nftArtStudio && params.nftArtStudio.kind === 'nft_art_studio'
        ? { nftArtStudio: params.nftArtStudio }
        : {}),
      ...(Array.isArray(params.a2uiSurfaces) && params.a2uiSurfaces.length > 0
        ? {
            a2uiSurfaces: params.a2uiSurfaces.filter(
              (s) => s && typeof s === 'object' && s.kind === 'a2ui_surface' && s.version === '1.0'
            ),
          }
        : {}),
    });
  }

  appendRecentChatTurnsToRam(
    [targetAddr, addr, mail ? `gmail:${mail}` : null, mail],
    newEntries.map((m) => ({
      role: m.role === 'user' ? 'user' : 'assistant',
      content: String(m.text || '').trim(),
      ...(typeof m.timestamp === 'string' ? { timestamp: m.timestamp } : {}),
    }))
  );

  if (!isSupabaseChatMessagesWriteEnabled()) {
    return;
  }

  await saveUserRecordToDb({
    userAddress: targetAddr,
    gmailEmail: mail || rec?.gmail_email || null,
    chatMessagesJson: JSON.stringify(newEntries),
  });
}

const SCOPED_CONFIRMATION_TTL_MS = 5 * 60 * 1000;

/**
 * Reads a pending transfer confirmation strictly partitioned by `(userId, sessionId)` in
 * `user_records.preferences_json.pendingConfirmationsBySession` so `AgentService` stays 100% stateless.
 */
export async function getScopedPendingConfirmationFromDb<T extends Record<string, any>>(params: {
  userId: string;
  sessionId: string;
  userAddress?: string | null;
  gmail?: string | null;
}): Promise<T | null> {
  const userId = params.userId?.trim().toLowerCase();
  const sessionId = params.sessionId?.trim();
  if (!userId || !sessionId) return null;

  const addr = params.userAddress?.trim().toLowerCase() || '';
  const mail = params.gmail?.trim().toLowerCase() || '';
  const rec =
    (addr ? await getUserRecordByAddressOrEmail(addr).catch(() => null) : null) ||
    (mail ? await getUserRecordByAddressOrEmail(mail).catch(() => null) : null);
  if (!rec?.preferences_json) return null;

  const prefs = safeParseJsonObject(rec.preferences_json);
  const bucket = prefs.pendingConfirmationsBySession;
  if (!bucket || typeof bucket !== 'object') return null;

  const compositeKey = `${userId}::${sessionId}`;
  const entry = bucket[compositeKey];
  if (!entry || typeof entry !== 'object') return null;
  if (typeof entry.expiresAt !== 'number' || entry.expiresAt < Date.now()) {
    return null;
  }
  const { expiresAt: _exp, ...rest } = entry;
  return rest as T;
}

export async function saveScopedPendingConfirmationToDb(params: {
  userId: string;
  sessionId: string;
  userAddress?: string | null;
  gmail?: string | null;
  pending: Record<string, any> | null;
}): Promise<void> {
  const userId = params.userId?.trim().toLowerCase();
  const sessionId = params.sessionId?.trim();
  if (!userId || !sessionId) return;

  const addr = params.userAddress?.trim().toLowerCase() || '';
  const mail = params.gmail?.trim().toLowerCase() || '';
  const rec =
    (addr ? await getUserRecordByAddressOrEmail(addr).catch(() => null) : null) ||
    (mail ? await getUserRecordByAddressOrEmail(mail).catch(() => null) : null);

  const targetAddr = rec?.user_address || addr || (mail ? `gmail:${mail}` : '');
  if (!targetAddr) return;

  const prefs = safeParseJsonObject(rec?.preferences_json);
  const existingBucket =
    prefs.pendingConfirmationsBySession && typeof prefs.pendingConfirmationsBySession === 'object'
      ? { ...prefs.pendingConfirmationsBySession }
      : {};

  const now = Date.now();
  for (const [k, val] of Object.entries<any>(existingBucket)) {
    if (!val || typeof val.expiresAt !== 'number' || val.expiresAt < now) {
      delete existingBucket[k];
    }
  }

  const compositeKey = `${userId}::${sessionId}`;
  if (params.pending) {
    existingBucket[compositeKey] = {
      ...params.pending,
      expiresAt: now + SCOPED_CONFIRMATION_TTL_MS,
    };
  } else {
    delete existingBucket[compositeKey];
  }

  const nextPrefs = {
    ...prefs,
    pendingConfirmationsBySession: existingBucket,
  };

  await saveUserRecordToDb({
    userAddress: targetAddr,
    gmailEmail: mail || rec?.gmail_email || null,
    preferencesJson: JSON.stringify(nextPrefs),
  });
}

const BULK_PAYOUT_DRAFT_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

/**
 * Reads the user's active conversational bulk payout draft from `user_records.preferences_json.bulkPayoutDraft`.
 * Survives across isolated per-turn MCP subprocesses and multi-turn conversations without extra DB migrations.
 */
export async function getBulkPayoutDraftFromDb<T extends Record<string, any>>(params: {
  userAddress?: string | null;
  gmail?: string | null;
}): Promise<T | null> {
  const addr = params.userAddress?.trim().toLowerCase() || '';
  const mail = params.gmail?.trim().toLowerCase() || '';
  if (!addr && !mail) return null;

  const rec =
    (addr ? await getUserRecordByAddressOrEmail(addr).catch(() => null) : null) ||
    (mail ? await getUserRecordByAddressOrEmail(mail).catch(() => null) : null);
  if (!rec?.preferences_json) return null;

  const prefs = safeParseJsonObject(rec.preferences_json);
  const entry = prefs.bulkPayoutDraft;
  if (!entry || typeof entry !== 'object') return null;
  if (typeof entry.expiresAt === 'number' && entry.expiresAt < Date.now()) {
    return null;
  }
  const { expiresAt: _exp, ...rest } = entry;
  return rest as T;
}

/**
 * Persists or clears (`draft: null`) the user's active conversational bulk payout draft.
 */
export async function saveBulkPayoutDraftToDb(params: {
  userAddress?: string | null;
  gmail?: string | null;
  draft: Record<string, any> | null;
}): Promise<void> {
  const addr = params.userAddress?.trim().toLowerCase() || '';
  const mail = params.gmail?.trim().toLowerCase() || '';
  if (!addr && !mail) return;

  const rec =
    (addr ? await getUserRecordByAddressOrEmail(addr).catch(() => null) : null) ||
    (mail ? await getUserRecordByAddressOrEmail(mail).catch(() => null) : null);

  const targetAddr = rec?.user_address || addr || (mail ? `gmail:${mail}` : '');
  if (!targetAddr) return;

  const prefs = safeParseJsonObject(rec?.preferences_json);
  const nextPrefs: Record<string, any> = { ...prefs };
  if (params.draft) {
    nextPrefs.bulkPayoutDraft = {
      ...params.draft,
      expiresAt: Date.now() + BULK_PAYOUT_DRAFT_TTL_MS,
    };
  } else {
    delete nextPrefs.bulkPayoutDraft;
  }

  await saveUserRecordToDb({
    userAddress: targetAddr,
    gmailEmail: mail || rec?.gmail_email || null,
    preferencesJson: JSON.stringify(nextPrefs),
  });
}

export async function getRecentChatHistoryFromDb(
  userAddress?: string | null,
  gmail?: string | null,
  limit = 8
): Promise<Array<{ role: 'user' | 'assistant'; content: string; timestamp?: string }>> {
  const addr = userAddress?.trim().toLowerCase() || '';
  const mail = gmail?.trim().toLowerCase() || '';
  const cached =
    (addr ? recentChatTurnsRamCache.get(addr) : undefined) ||
    (mail ? recentChatTurnsRamCache.get(mail) || recentChatTurnsRamCache.get(`gmail:${mail}`) : undefined);
  if (cached && cached.length > 0) {
    return cached.slice(-Math.max(1, limit));
  }

  const rec =
    (addr ? await getUserRecordByAddressOrEmail(addr).catch(() => null) : null) ||
    (mail ? await getUserRecordByAddressOrEmail(mail).catch(() => null) : null);
  if (!rec?.chat_messages_json) return [];

  const rawMsgs = safeParseJsonArray(rec.chat_messages_json);
  const parsed = rawMsgs
    .slice(-MAX_RECENT_RAM_TURNS_PER_USER)
    .map((m) => {
      const role: 'user' | 'assistant' =
        String(m.role || '').toLowerCase() === 'user' ? 'user' : 'assistant';
      const content = String(m.text || m.content || '').trim();
      const timestamp = typeof m.timestamp === 'string' ? m.timestamp : undefined;
      return { role, content, ...(timestamp ? { timestamp } : {}) };
    })
    .filter((m) => m.content.length > 0);

  if (parsed.length > 0) {
    appendRecentChatTurnsToRam([rec.user_address, addr, mail, mail ? `gmail:${mail}` : null], parsed);
  }
  return parsed.slice(-Math.max(1, limit));
}

export async function updateUserRecordUsernameInDb(params: {
  userAddress: string;
  iwalletSuinsName: string | null;
  agentCallName: string | null;
  agentPronunciation: string | null;
  gasStationTxDigest?: string | null;
}): Promise<void> {
  const addr = params.userAddress?.trim().toLowerCase();
  if (!addr) return;
  const patch: Row = {
    iwallet_suins_name: params.iwalletSuinsName ? params.iwalletSuinsName.trim().toLowerCase() : null,
    agent_call_name: params.agentCallName ? params.agentCallName.trim() : null,
    agent_pronunciation: params.agentPronunciation ? params.agentPronunciation.trim() : null,
    updated_at: nowIso(),
  };
  if (params.gasStationTxDigest !== undefined) {
    patch.gas_station_tx_digest = params.gasStationTxDigest;
  }
  must(await sb.from('user_records').update(patch).eq('user_address', addr), 'updateUserRecordUsernameInDb');
  invalidateUserRecordCache([addr, params.iwalletSuinsName, params.agentCallName]);
}

function stripPasskeyFromPreferences(rawPrefs?: string | null): string | null {
  if (!rawPrefs || !rawPrefs.trim()) return null;
  try {
    const parsed = JSON.parse(rawPrefs);
    if (!parsed || typeof parsed !== 'object') return null;
    const next = { ...parsed };
    delete next.passkeyAddress;
    delete next.passkeyPublicKey;
    delete next.passkeyCredentialId;
    delete next.suinsNftId;
    delete next.suinsTxDigest;
    return Object.keys(next).length > 0 ? JSON.stringify(next) : null;
  } catch {
    return null;
  }
}

export async function clearUserRecordAgentFieldsInDb(params: {
  userAddress?: string | null;
  gmail?: string | null;
  clearPasskeyPreferences?: boolean;
}): Promise<void> {
  const basePatch: Row = {
    iwallet_agent_name: null,
    iwallet_identity_id: null,
    iwallet_suins_name: null,
    agent_call_name: null,
    agent_pronunciation: null,
    active_policy_id: null,
    max_budget_sui: null,
    gas_station_tx_digest: null,
    chat_messages_json: null,
    latest_receipt_json: null,
    updated_at: nowIso(),
  };
  if (params.clearPasskeyPreferences) {
    basePatch.auth_mode = null;
  }

  const addr = params.userAddress?.trim().toLowerCase();
  const mail = params.gmail?.trim().toLowerCase();

  const applyClear = async (label: string, filterFn: (q: any) => any) => {
    const patch: Row = { ...basePatch };
    if (params.clearPasskeyPreferences) {
      const existingRows = (must(
        await filterFn(sb.from('user_records').select('user_address, preferences_json')),
        `${label} lookup`
      ) || []) as Array<{ user_address: string; preferences_json?: string | null }>;
      for (const row of existingRows) {
        const rowPatch: Row = {
          ...patch,
          preferences_json: stripPasskeyFromPreferences(row.preferences_json),
        };
        must(
          await sb.from('user_records').update(rowPatch).eq('user_address', row.user_address),
          `${label} update`
        );
      }
      return;
    }
    must(await filterFn(sb.from('user_records').update(patch)), label);
  };

  if (addr) {
    await applyClear('clearUserRecordAgentFieldsInDb by addr', (q) => q.eq('user_address', addr));
  }
  if (mail) {
    await applyClear('clearUserRecordAgentFieldsInDb by gmail', (q) =>
      q.ilike('gmail_email', likeEscape(mail))
    );
  }
  invalidateUserRecordCache([addr, mail]);
}

const USER_RECORD_CACHE_TTL_MS = 15_000;
const MAX_USER_RECORD_CACHE_KEYS = 10_000;
const userRecordCache = new Map<string, { record: UserRecord | null; expiresAt: number }>();
const userRecordInFlight = new Map<string, Promise<UserRecord | null>>();

function isUserRecordCacheEnabled(): boolean {
  return (
    !process.env.NODE_TEST_CONTEXT &&
    !process.argv.some((a) => a === '--test' || a.endsWith('.spec.ts') || a.endsWith('.test.ts'))
  );
}

export function invalidateUserRecordCache(keys?: ReadonlyArray<string | null | undefined>): void {
  if (!keys || keys.length === 0) {
    userRecordCache.clear();
    return;
  }
  const targets = new Set(
    keys.map((k) => String(k || '').trim().toLowerCase()).filter(Boolean)
  );
  if (targets.size === 0) return;
  for (const [cacheKey, entry] of userRecordCache.entries()) {
    if (targets.has(cacheKey)) {
      userRecordCache.delete(cacheKey);
      continue;
    }
    const r = entry.record;
    if (
      r &&
      (targets.has((r.user_address || '').toLowerCase()) ||
        targets.has((r.gmail_email || '').toLowerCase()) ||
        targets.has((r.iwallet_identity_id || '').toLowerCase()) ||
        targets.has((r.iwallet_suins_name || '').toLowerCase()))
    ) {
      userRecordCache.delete(cacheKey);
    }
  }
}

export async function getUserRecordByAddressOrEmail(query?: string | null): Promise<UserRecord | null> {
  const q = query?.trim().toLowerCase();
  if (!q) return null;

  const useCache = isUserRecordCacheEnabled();
  if (useCache) {
    const cached = userRecordCache.get(q);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.record;
    }
    const inflight = userRecordInFlight.get(q);
    if (inflight) {
      return inflight;
    }
  }

  const fetchPromise = (async (): Promise<UserRecord | null> => {
    const rows = must(
      await sb
        .from('user_records')
        .select('*')
        .or(
          ['user_address', 'gmail_email', 'iwallet_suins_name', 'iwallet_identity_id', 'agent_call_name']
            .map((c) => ciEq(c, q))
            .join(',')
        )
        .order('updated_at', { ascending: false })
        .limit(1),
      'getUserRecordByAddressOrEmail'
    ) as UserRecord[] | null;
    const record = rows?.[0] ?? null;

    if (useCache) {
      const expiresAt = Date.now() + USER_RECORD_CACHE_TTL_MS;
      const storeKeys = new Set<string>([q]);
      if (record?.user_address) storeKeys.add(record.user_address.toLowerCase());
      if (record?.gmail_email) storeKeys.add(record.gmail_email.toLowerCase());
      if (record?.iwallet_identity_id) storeKeys.add(record.iwallet_identity_id.toLowerCase());
      if (record?.iwallet_suins_name) storeKeys.add(record.iwallet_suins_name.toLowerCase());
      if (userRecordCache.size > MAX_USER_RECORD_CACHE_KEYS) {
        const now = Date.now();
        for (const [k, entry] of userRecordCache) {
          if (entry.expiresAt <= now) userRecordCache.delete(k);
        }
        if (userRecordCache.size > MAX_USER_RECORD_CACHE_KEYS) {
          const excess = userRecordCache.size - MAX_USER_RECORD_CACHE_KEYS;
          let removed = 0;
          for (const k of userRecordCache.keys()) {
            userRecordCache.delete(k);
            removed += 1;
            if (removed >= excess) break;
          }
        }
      }
      for (const k of storeKeys) {
        userRecordCache.set(k, { record, expiresAt });
      }
    }

    return record;
  })();

  if (useCache) {
    userRecordInFlight.set(q, fetchPromise);
    try {
      return await fetchPromise;
    } finally {
      if (userRecordInFlight.get(q) === fetchPromise) {
        userRecordInFlight.delete(q);
      }
    }
  }
  return fetchPromise;
}

export async function getAllUserRecordsFromDb(): Promise<UserRecord[]> {
  return (must(
    await sb.from('user_records').select('*').order('updated_at', { ascending: false }).limit(100),
    'getAllUserRecordsFromDb'
  ) || []) as UserRecord[];
}

// ---------------- agent call name & pronunciation ----------------

/** Case-insensitive, whitespace-trimmed equality (matches SQL `LOWER(TRIM(col)) = name`). */
const trimmedNameMatch = (column: string, name: string) => ciEq(column, name);

const ZERO_SUI_ADDRESS = '0x' + '0'.repeat(64);

/**
 * Derives the canonical lowercase `[a-z0-9-]` SuiNS label from a user's unified
 * person-like Agent & iWallet name (e.g. `"Chinedu"` -> `"chinedu"`).
 */
export function normalizeUnifiedNameLabel(
  rawName: string,
  parentDomain = (process.env.SUINS_PARENT_DOMAIN || 'iwallet.sui').trim().toLowerCase()
): { cleanName: string; label: string } {
  const cleanName = (rawName || '').trim();
  const escapedParent = parentDomain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const label = cleanName
    .toLowerCase()
    .replace(/^@/, '')
    .replace(new RegExp(`\\.${escapedParent}$`, 'i'), '')
    .replace(/\.iwallet\.sui$/i, '')
    .replace(/\.iwalletai\.sui$/i, '')
    .replace(/\.sui$/i, '')
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 62);
  return { cleanName, label };
}

export interface ReservedSuinsSubnameRow {
  subname: string;
  parent_domain: string;
  reserved_for_gmail: string | null;
  reserved_for_address: string | null;
  reserved_call_name: string | null;
  reserved_pronunciation: string | null;
  reserved_identity_hash_hex: string | null;
  reserved_identity_hash_le: string | null;
  reserved_identity_hash_dec: string | null;
  reserved_passkey_pubkey: string | null;
  reserved_passkey_cred_id: string | null;
  source_network: string;
  source_suins_name: string | null;
  mainnet_claimed_at: string | null;
  mainnet_claimed_tx: string | null;
  mainnet_target_address: string | null;
  created_at: string;
}

/**
 * Looks up whether a SuiNS subdomain label (e.g. `david`, `georgegoldman`) is reserved
 * for an existing early Testnet user migrating to Sui Mainnet.
 */
export async function getReservedSuinsSubname(
  label: string
): Promise<ReservedSuinsSubnameRow | null> {
  const cleanLabel = String(label || '')
    .trim()
    .toLowerCase()
    .replace(/\.iwallet\.sui$/i, '')
    .replace(/\.sui$/i, '');
  if (!cleanLabel) return null;
  try {
    const res = await sb
      .from('suins_reserved_subnames')
      .select('*')
      .eq('subname', cleanLabel)
      .maybeSingle();
    if (res.error) return null;
    return (res.data as ReservedSuinsSubnameRow | null) ?? null;
  } catch {
    return null;
  }
}

/**
 * Lists all Testnet -> Mainnet reserved SuiNS handles owned by the given Google email
 * or Passkey address (a user may hold multiple reserved handles, e.g. `goldman` and `georgegoldman`).
 * By default returns only unclaimed reservations (`mainnet_claimed_at IS NULL`) unless
 * `includeClaimed: true` is passed.
 */
export async function listReservedSuinsSubnamesForUser(params: {
  gmail?: string | null;
  userAddress?: string | null;
  includeClaimed?: boolean;
}): Promise<ReservedSuinsSubnameRow[]> {
  const mail = (params.gmail || '').trim().toLowerCase();
  const addr = (params.userAddress || '').trim().toLowerCase();
  if (!mail && !addr) return [];

  const bySubname = new Map<string, ReservedSuinsSubnameRow>();
  const ingest = (rows: unknown) => {
    if (!Array.isArray(rows)) return;
    for (const raw of rows) {
      const row = raw as ReservedSuinsSubnameRow | null | undefined;
      if (!row?.subname) continue;
      if (!params.includeClaimed && row.mainnet_claimed_at) continue;
      const key = row.subname.trim().toLowerCase();
      if (!bySubname.has(key)) bySubname.set(key, row);
    }
  };

  try {
    if (mail) {
      const byGmail = await sb
        .from('suins_reserved_subnames')
        .select('*')
        .ilike('reserved_for_gmail', likeEscape(mail))
        .order('subname', { ascending: true })
        .limit(20);
      if (!byGmail.error) ingest(byGmail.data);
    }
    if (addr && addr.startsWith('0x')) {
      const byAddr = await sb
        .from('suins_reserved_subnames')
        .select('*')
        .ilike('reserved_for_address', likeEscape(addr))
        .order('subname', { ascending: true })
        .limit(20);
      if (!byAddr.error) ingest(byAddr.data);
    }
  } catch {
    return [];
  }
  return Array.from(bySubname.values());
}

/**
 * Looks up a Testnet -> Mainnet reserved SuiNS handle owned by the given Google email
 * or Passkey address. By default returns only unclaimed reservations (`mainnet_claimed_at IS NULL`)
 * unless `includeClaimed: true` is passed.
 */
export async function getReservedSuinsSubnameForUser(params: {
  gmail?: string | null;
  userAddress?: string | null;
  includeClaimed?: boolean;
}): Promise<ReservedSuinsSubnameRow | null> {
  const rows = await listReservedSuinsSubnamesForUser(params);
  return rows[0] ?? null;
}

export function isCallerReservedSuinsOwner(
  reservation: ReservedSuinsSubnameRow | null,
  params: {
    userAddress?: string | null;
    gmail?: string | null;
    callerIdentities?: ReadonlySet<string>;
  }
): boolean {
  if (!reservation) return false;
  const mail = (params.gmail || '').trim().toLowerCase();
  const addr = (params.userAddress || '').trim().toLowerCase();
  const resMail = (reservation.reserved_for_gmail || '').trim().toLowerCase();
  const resAddr = (reservation.reserved_for_address || '').trim().toLowerCase();
  if (mail && resMail && mail === resMail) return true;
  if (addr && resAddr && addr === resAddr) return true;
  if (resAddr && params.callerIdentities?.has(resAddr)) return true;
  return false;
}

export async function markReservedSuinsSubnameClaimed(params: {
  label: string;
  txDigest?: string | null;
  targetAddress: string;
}): Promise<void> {
  const cleanLabel = String(params.label || '')
    .trim()
    .toLowerCase()
    .replace(/\.iwallet\.sui$/i, '')
    .replace(/\.sui$/i, '');
  if (!cleanLabel) return;
  try {
    await sb
      .from('suins_reserved_subnames')
      .update({
        mainnet_claimed_at: nowIso(),
        mainnet_claimed_tx: params.txDigest || null,
        mainnet_target_address: params.targetAddress,
      })
      .eq('subname', cleanLabel);
  } catch {
    // non-fatal telemetry update
  }
}

export async function isAgentCallNameAvailable(
  callName: string,
  userAddress?: string,
  gmail?: string
): Promise<{
  available: boolean;
  reason: string;
  verifiedOnChain: boolean;
  reservedForSelf?: boolean;
  existingTargetAddress?: string | null;
  existingNftId?: string | null;
  suinsExplorerUrl?: string | null;
}> {
  const { cleanName, label } = normalizeUnifiedNameLabel(callName);
  const name = cleanName.toLowerCase();
  if (!name || label.length < 3) {
    return {
      available: false,
      verifiedOnChain: false,
      reason: 'Please enter a unique name with at least 3 letters or numbers (e.g. Chinedu, Kairo, Zuri).',
    };
  }

  const {
    PLATFORM_SUINS_PARENT_DOMAIN,
    inspectSuiNSRecordOnChainStrict,
    findOwnedSubdomainWrapperId,
  } = await import('./iwallet_zk.js');
  const subDomain = `${label}.${PLATFORM_SUINS_PARENT_DOMAIN}`;
  const addr = userAddress?.trim().toLowerCase() || '';
  const mail = gmail?.trim().toLowerCase() || '';
  const taken = {
    available: false,
    verifiedOnChain: true,
    reason: `"${cleanName}" (${subDomain}) is already taken by another user. Please choose another unique name.`,
  };

  const callerIdentities = new Set<string>();
  if (addr.startsWith('0x')) callerIdentities.add(addr);
  if (addr || mail) {
    const rec = (addr ? await getUserRecordByAddressOrEmail(addr) : null) || (mail ? await getUserRecordByAddressOrEmail(mail) : null);
    if (rec?.iwallet_identity_id) callerIdentities.add(rec.iwallet_identity_id.trim().toLowerCase());
    if (rec?.user_address) callerIdentities.add(rec.user_address.trim().toLowerCase());
    const callerAgents = must(
      await sb
        .from('iwallet_user_agents')
        .select('identity_id, user_address')
        .or(
          [addr ? ciEq('user_address', addr) : '', mail ? ciEq('authorized_gmail', mail) : '']
            .filter(Boolean)
            .join(',')
        )
        .limit(10),
      'isAgentCallNameAvailable callerAgents'
    ) as Array<{ identity_id?: string | null; user_address?: string | null }>;
    for (const ca of callerAgents || []) {
      if (ca.identity_id) callerIdentities.add(ca.identity_id.trim().toLowerCase());
      if (ca.user_address) callerIdentities.add(ca.user_address.trim().toLowerCase());
    }
  }

  const isSelf = (a?: string | null, g?: string | null, id?: string | null) =>
    (Boolean(addr) && (a || '').trim().toLowerCase() === addr) ||
    (Boolean(mail) && (g || '').trim().toLowerCase() === mail) ||
    (Boolean(id) && callerIdentities.has((id || '').trim().toLowerCase()));

  // Check Testnet -> Mainnet reserved subdomains table first so reserved early-user handles
  // can NEVER be claimed by another user on Mainnet while remaining claimable by their original owner.
  const reservation = await getReservedSuinsSubname(label);
  const reservedForSelf = isCallerReservedSuinsOwner(reservation, {
    userAddress: addr,
    gmail: mail,
    callerIdentities,
  });
  if (reservation && !reservedForSelf) {
    return {
      available: false,
      verifiedOnChain: true,
      reason: `"${cleanName}" (${subDomain}) is reserved for an existing early user migrating to Sui Mainnet. Please choose another unique name.`,
    };
  }

  const recs = (must(
    await sb
      .from('user_records')
      .select('user_address, gmail_email, iwallet_identity_id')
      .or([trimmedNameMatch('agent_call_name', name), trimmedNameMatch('iwallet_suins_name', subDomain)].join(','))
      .limit(5),
    'isAgentCallNameAvailable user_records'
  ) || []) as Array<{ user_address: string; gmail_email: string | null; iwallet_identity_id?: string | null }>;
  for (const r of recs) {
    if (!isSelf(r.user_address, r.gmail_email, r.iwallet_identity_id)) return taken;
  }

  const ags = (must(
    await sb
      .from('iwallet_user_agents')
      .select('user_address, authorized_gmail, identity_id')
      .or(
        [
          trimmedNameMatch('agent_call_name', name),
          trimmedNameMatch('agent_name', name),
          trimmedNameMatch('suins_name', subDomain),
        ].join(',')
      )
      .limit(5),
    'isAgentCallNameAvailable iwallet_user_agents'
  ) || []) as Array<{ user_address: string; authorized_gmail: string | null; identity_id?: string | null }>;
  for (const a of ags) {
    if (!isSelf(a.user_address, a.authorized_gmail, a.identity_id)) return taken;
  }

  // Strictly query live Sui SuiNS registry — fail closed if RPC is unreachable.
  const suiNetLabel = SUI_NETWORK === 'mainnet' ? 'Sui Mainnet' : 'Sui Testnet';
  const chainState = await inspectSuiNSRecordOnChainStrict(subDomain);
  if (chainState.status === 'rpc_error') {
    return {
      available: false,
      verifiedOnChain: false,
      reason: `Unable to verify "${subDomain}" on ${suiNetLabel} right now. Please retry in a moment.`,
    };
  }

  if (chainState.status === 'found') {
    const targetLower = (chainState.targetAddress || '').trim().toLowerCase();
    const hasNonZeroTarget = Boolean(targetLower && targetLower !== ZERO_SUI_ADDRESS);
    const ownerLower = (chainState.ownerAddress || '').trim().toLowerCase();
    const ownedBySelf =
      hasNonZeroTarget &&
      (callerIdentities.has(targetLower) ||
        (Boolean(ownerLower) && callerIdentities.has(ownerLower)) ||
        (reservedForSelf && !chainState.isUnexpiredNodeNft));

    if (!ownedBySelf) {
      if (hasNonZeroTarget) {
        return {
          available: false,
          verifiedOnChain: true,
          existingTargetAddress: chainState.targetAddress,
          existingNftId: chainState.nftId,
          suinsExplorerUrl: chainState.nftId
            ? `${SUI_EXPLORER_BASE_URL}/object/${chainState.nftId}`
            : `${SUI_EXPLORER_BASE_URL}/account/${chainState.targetAddress}`,
          reason: `"${subDomain}" is already registered on ${suiNetLabel}. Please choose another unique name.`,
        };
      }
      if (chainState.isUnexpiredNodeNft) {
        const ownedWrapperId = await findOwnedSubdomainWrapperId(subDomain).catch(() => null);
        if (!ownedWrapperId) {
          return {
            available: false,
            verifiedOnChain: true,
            existingNftId: chainState.nftId,
            suinsExplorerUrl: chainState.nftId
              ? `${SUI_EXPLORER_BASE_URL}/object/${chainState.nftId}`
              : null,
            reason: `"${subDomain}" holds an active node NFT on ${suiNetLabel}. Please choose another unique name.`,
          };
        }
      }
    }
  }

  return { available: true, verifiedOnChain: true, reservedForSelf, reason: '' };
}

/**
 * Verifies that `<label>.iwallet.sui` exists on-chain on Sui Testnet and points to an
 * `IIdentityV2` vault owned by or linked to the caller. Prevents creating or persisting
 * any username off-chain when it is not registered on-chain.
 */
export async function verifyUserSuinsOnChain(
  nameOrDomain: string,
  userAddress?: string,
  gmail?: string,
  inspectFn?: (domain: string) => Promise<{
    status: 'found' | 'not_found' | 'rpc_error';
    targetAddress: string | null;
    isIWalletVault: boolean;
    ownerAddress: string | null;
  }>
): Promise<{
  verified: boolean;
  subDomain: string;
  targetAddress: string | null;
  reason: string;
}> {
  const { label } = normalizeUnifiedNameLabel(nameOrDomain);
  if (!label || label.length < 3) {
    return {
      verified: false,
      subDomain: '',
      targetAddress: null,
      reason: 'Username must be at least 3 letters or numbers.',
    };
  }
  const { PLATFORM_SUINS_PARENT_DOMAIN, inspectSuiNSRecordOnChainStrict } = await import(
    './iwallet_zk.js'
  );
  const subDomain = `${label}.${PLATFORM_SUINS_PARENT_DOMAIN}`;
  const inspect = inspectFn ?? inspectSuiNSRecordOnChainStrict;
  const chainState = await inspect(subDomain);

  if (chainState.status === 'rpc_error') {
    return {
      verified: false,
      subDomain,
      targetAddress: null,
      reason: `Unable to verify "${subDomain}" on Sui Testnet right now. Please retry.`,
    };
  }
  if (chainState.status !== 'found' || !chainState.targetAddress || !chainState.isIWalletVault) {
    return {
      verified: false,
      subDomain,
      targetAddress: null,
      reason: `SUINS_NOT_ONCHAIN: "${subDomain}" does not exist on-chain yet. Complete on-chain SuiNS registration before saving a username.`,
    };
  }

  const addr = userAddress?.trim().toLowerCase() || '';
  const mail = gmail?.trim().toLowerCase() || '';
  const targetLower = chainState.targetAddress.trim().toLowerCase();
  const ownerLower = (chainState.ownerAddress || '').trim().toLowerCase();

  if (addr && (addr === targetLower || (ownerLower && addr === ownerLower))) {
    return { verified: true, subDomain, targetAddress: targetLower, reason: '' };
  }

  const existingRec =
    (addr ? await getUserRecordByAddressOrEmail(addr) : null) ||
    (mail ? await getUserRecordByAddressOrEmail(mail) : null);
  if (existingRec?.iwallet_identity_id?.trim().toLowerCase() === targetLower) {
    return { verified: true, subDomain, targetAddress: targetLower, reason: '' };
  }

  if (addr || mail) {
    const agentRows = (must(
      await sb
        .from('iwallet_user_agents')
        .select('identity_id')
        .or(
          [addr ? ciEq('user_address', addr) : '', mail ? ciEq('authorized_gmail', mail) : '']
            .filter(Boolean)
            .join(',')
        )
        .limit(10),
      'verifyUserSuinsOnChain agentRows'
    ) || []) as Array<{ identity_id?: string | null }>;
    if (agentRows.some((r) => (r.identity_id || '').trim().toLowerCase() === targetLower)) {
      return { verified: true, subDomain, targetAddress: targetLower, reason: '' };
    }
  }

  return {
    verified: false,
    subDomain,
    targetAddress: targetLower,
    reason: `SUINS_OWNER_MISMATCH: "${subDomain}" is owned by another iWallet on-chain.`,
  };
}

export async function saveUserAgentVoiceIdentity(
  userAddress: string,
  gmail: string,
  callName: string,
  pronunciation: string
): Promise<void> {
  const { cleanName: name, label: requestedLabel } = normalizeUnifiedNameLabel(callName);
  if (!name) throw new Error('agent name is required');
  const pron = pronunciation?.trim() || name;

  const addr = userAddress?.trim().toLowerCase() || '';
  const mail = gmail?.trim().toLowerCase() || '';
  const existingRec =
    (addr ? await getUserRecordByAddressOrEmail(addr) : null) ||
    (mail ? await getUserRecordByAddressOrEmail(mail) : null);
  const lockedSuins = existingRec?.iwallet_suins_name?.trim().toLowerCase() || '';
  if (lockedSuins) {
    const lockedLabel = normalizeUnifiedNameLabel(lockedSuins).label;
    if (lockedLabel && requestedLabel && lockedLabel !== requestedLabel) {
      throw new Error(
        `Your unified Agent & iWallet name is permanently bound to "${lockedSuins}". You can still update how it is pronounced.`
      );
    }
  }

  const check = await isAgentCallNameAvailable(name, userAddress, gmail);
  if (!check.available) throw new Error(check.reason);

  const onChainCheck = await verifyUserSuinsOnChain(name, userAddress, gmail);
  if (!onChainCheck.verified) {
    throw new Error(onChainCheck.reason);
  }

  const patch = { agent_call_name: name, agent_pronunciation: pron };

  if (addr) {
    await saveUserRecordToDb({
      userAddress: addr,
      gmailEmail: mail,
      iwalletSuinsName: onChainCheck.subDomain,
      agentCallName: name,
      agentPronunciation: pron,
    });
    must(
      await sb.from('iwallet_user_agents').update(patch).ilike('user_address', likeEscape(addr)),
      'saveUserAgentVoiceIdentity iwallet_user_agents'
    );
  }
  if (mail) {
    must(
      await sb.from('iwallet_user_agents').update(patch).ilike('authorized_gmail', likeEscape(mail)),
      'saveUserAgentVoiceIdentity iwallet_user_agents by gmail'
    );
  }
}

type VoiceRow = { agent_call_name?: string | null; agent_pronunciation?: string | null } | null | undefined;

function voiceFrom(row: VoiceRow): { callName: string; pronunciation: string } | null {
  const call = row?.agent_call_name?.trim();
  if (!call) return null;
  return { callName: call, pronunciation: row?.agent_pronunciation?.trim() || call };
}

export async function getUserAgentVoiceIdentity(
  userAddress?: string,
  gmail?: string
): Promise<{ callName: string; pronunciation: string }> {
  const agentRowFor = async (q?: string): Promise<VoiceRow> => {
    if (!q) return null;
    const clean = q.trim().toLowerCase();
    const rows = must(
      await sb
        .from('iwallet_user_agents')
        .select('agent_call_name, agent_pronunciation')
        .or([ciEq('user_address', clean), ciEq('identity_id', clean), ciEq('authorized_gmail', clean)].join(','))
        .order('id', { ascending: false })
        .limit(1),
      'getUserAgentVoiceIdentity iwallet_user_agents'
    ) as VoiceRow[] | null;
    return rows?.[0];
  };

  return (
    voiceFrom(await getUserRecordByAddressOrEmail(userAddress)) ||
    (gmail ? voiceFrom(await getUserRecordByAddressOrEmail(gmail)) : null) ||
    voiceFrom(await agentRowFor(userAddress)) ||
    (gmail ? voiceFrom(await agentRowFor(gmail)) : null) || { callName: '', pronunciation: '' }
  );
}

export function phoneticSkeleton(word: string): string {
  let w = word.toLowerCase().trim();
  for (const ch of ['-', '_', "'", '.', ',', '!', '?']) w = w.split(ch).join('');
  const rules: Array<[string, string]> = [
    ['ph', 'f'], ['gh', 'g'], ['kn', 'n'], ['wr', 'r'], ['wh', 'w'], ['ck', 'k'], ['qu', 'kw'],
    ['x', 'ks'], ['c', 'k'], ['z', 's'], ['y', 'i'], ['oo', 'u'], ['ee', 'i'], ['ai', 'a'],
    ['ay', 'a'], ['ei', 'a'], ['ey', 'i'], ['oh', 'o'], ['ah', 'a'], ['uh', 'a'], ['eh', 'e'],
  ];
  for (const [from, to] of rules) w = w.split(from).join(to);
  let out = '';
  let prev = '';
  for (const ch of w) {
    const isLetter = ch >= 'a' && ch <= 'z';
    const isDigit = ch >= '0' && ch <= '9';
    if (!isLetter && !isDigit) continue;
    if (isLetter && ch === prev) continue;
    out += ch;
    prev = ch;
  }
  return out;
}

const WAKE_RECIPIENT_PREPOSITION_RE =
  /^(?:to|for|from|into|onto|at|pay|paying|tip|tipping|wire|wiring)$/i;

function isProtectedWakeEntityToken(rawToken: string): boolean {
  const token = rawToken.trim();
  if (!token) return false;
  if (token.startsWith('@') || token.includes('@')) return true;
  const stripped = token.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '');
  if (/^0x[a-f0-9]+$/i.test(stripped)) return true;
  if (/[a-z0-9]\.[a-z0-9]/i.test(token) || token.includes('://')) return true;
  return false;
}

function isPrecededByWakeRecipientPrep(words: string[], idx: number): boolean {
  if (idx <= 0) return false;
  const prev = words[idx - 1] || '';
  if (/[,.;:!?]$/.test(prev)) return false;
  const prevClean = prev.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '');
  return WAKE_RECIPIENT_PREPOSITION_RE.test(prevClean);
}

/** Detects whether a spoken/typed message addresses the agent by its call name or pronunciation. */
export function matchAgentWakeCall(
  userMessage: string,
  callName: string,
  pronunciation: string
): { called: boolean; message: string } {
  const msg = userMessage.trim();
  const call = callName.trim();
  const pron = pronunciation.trim() || call;
  if (!msg || !call) return { called: false, message: msg };

  const callLower = call.toLowerCase();
  const pronLower = pron.toLowerCase();
  const pronSpaced = pronLower.replace(/[-_]+/g, ' ').trim();
  const pronTokens = pronSpaced.split(/\s+/).filter(Boolean);
  const pronJoined = pronTokens.join('');

  const words = msg.split(/\s+/);

  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (isProtectedWakeEntityToken(w) || isPrecededByWakeRecipientPrep(words, i)) continue;
    const pm = w.match(/^([^a-zA-Z0-9@]*)([a-zA-Z0-9'-]+)([^a-zA-Z0-9]*)$/);
    const core = pm ? pm[2]!.toLowerCase() : '';
    if (core && (core === callLower || (pronTokens.length === 1 && core === pronJoined))) {
      return { called: true, message: msg };
    }
  }

  if (pronTokens.length >= 2) {
    for (let i = 0; i <= words.length - pronTokens.length; i++) {
      if (isPrecededByWakeRecipientPrep(words, i)) continue;
      let ok = true;
      for (let j = 0; j < pronTokens.length; j++) {
        const tok = words[i + j]!;
        if (isProtectedWakeEntityToken(tok) || (j < pronTokens.length - 1 && /[.!?]$/.test(tok))) {
          ok = false;
          break;
        }
        const pm = tok.match(/^([^a-zA-Z0-9@]*)([a-zA-Z0-9'-]+)([^a-zA-Z0-9]*)$/);
        if (!pm || pm[2]!.toLowerCase() !== pronTokens[j]) {
          ok = false;
          break;
        }
      }
      if (ok) return { called: true, message: msg };
    }
  }

  const t1 = phoneticSkeleton(call);
  const t2 = phoneticSkeleton(pron);
  const idx = words.findIndex((w, i) => {
    if (isProtectedWakeEntityToken(w) || isPrecededByWakeRecipientPrep(words, i)) return false;
    const pm = w.match(/^([^a-zA-Z0-9@]*)([a-zA-Z0-9'-]+)([^a-zA-Z0-9]*)$/);
    if (!pm) return false;
    const s = phoneticSkeleton(pm[2]!);
    return s.length >= 2 && (s === t1 || s === t2);
  });
  if (idx >= 0) {
    const pm = words[idx]!.match(/^([^a-zA-Z0-9@]*)([a-zA-Z0-9'-]+)([^a-zA-Z0-9]*)$/);
    words[idx] = pm ? `${pm[1]}${call}${pm[3]}` : call;
    return { called: true, message: words.join(' ') };
  }
  return { called: false, message: msg };
}

// ---------------- per-user Gemini Live voice, diction & persona ----------------

import {
  normalizeUserVoicePersona,
  normalizeUserVoiceSettings,
  type UserVoicePersona,
  type UserVoiceSettings,
} from './live-voice/voice-persona.js';
import {
  SUI_NETWORK,
  getStellarNetwork,
  normalizeStellarNetwork,
  normalizeSuiNetwork,
  type StellarNetworkId,
  type SuiNetworkId,
} from './utils/constants.js';

export interface UserChainNetworks {
  sui: SuiNetworkId;
  stellar: StellarNetworkId;
}

export function normalizeUserChainNetworks(
  raw?: Partial<Record<string, any>> | null
): UserChainNetworks {
  return {
    sui: normalizeSuiNetwork(raw?.sui, SUI_NETWORK),
    stellar: normalizeStellarNetwork(raw?.stellar, getStellarNetwork()),
  };
}

async function resolveUserRecordForPrefs(
  userAddress?: string | null,
  gmail?: string | null,
  agentId?: string | null
): Promise<UserRecord | null> {
  const addr = userAddress?.trim().toLowerCase() || '';
  const agId = agentId?.trim().toLowerCase() || '';
  const mail = gmail?.trim().toLowerCase() || '';
  return (
    (addr ? await getUserRecordByAddressOrEmail(addr).catch(() => null) : null) ||
    (agId && agId !== addr ? await getUserRecordByAddressOrEmail(agId).catch(() => null) : null) ||
    (mail ? await getUserRecordByAddressOrEmail(mail).catch(() => null) : null)
  );
}

function parsePrefsObject(raw?: string | null): Record<string, any> {
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' ? (obj as Record<string, any>) : {};
  } catch {
    return {};
  }
}

export async function getUserVoiceProfileFromDb(
  userAddress?: string | null,
  gmail?: string | null,
  agentId?: string | null
): Promise<{ persona: UserVoicePersona; voiceSettings: UserVoiceSettings }> {
  const rec = await resolveUserRecordForPrefs(userAddress, gmail, agentId);
  const parsedPrefs = parsePrefsObject(rec?.preferences_json);
  return {
    persona: normalizeUserVoicePersona(parsedPrefs.voicePersona || null),
    voiceSettings: normalizeUserVoiceSettings(parsedPrefs.voiceSettings || null),
  };
}

export async function getUserVoicePersonaFromDb(
  userAddress?: string | null,
  gmail?: string | null,
  agentId?: string | null
): Promise<UserVoicePersona> {
  const { persona } = await getUserVoiceProfileFromDb(userAddress, gmail, agentId);
  return persona;
}

export async function saveUserVoiceProfileToDb(
  userAddress?: string | null,
  gmail?: string | null,
  update?: Partial<Record<string, any>> | null,
  agentId?: string | null
): Promise<{ persona: UserVoicePersona; voiceSettings: UserVoiceSettings }> {
  const addr = userAddress?.trim().toLowerCase() || '';
  const agId = agentId?.trim().toLowerCase() || '';
  const mail = gmail?.trim().toLowerCase() || '';
  const rec = await resolveUserRecordForPrefs(addr, mail, agId);
  const existingPrefs = parsePrefsObject(rec?.preferences_json);

  const prevVoice =
    existingPrefs.voicePersona && typeof existingPrefs.voicePersona === 'object'
      ? existingPrefs.voicePersona
      : {};
  const prevVoiceSettings =
    existingPrefs.voiceSettings && typeof existingPrefs.voiceSettings === 'object'
      ? existingPrefs.voiceSettings
      : {};

  const incomingObj = update && typeof update === 'object' ? update : {};
  const hasPersonaFields =
    'voiceName' in incomingObj ||
    'gender' in incomingObj ||
    'dictionStyle' in incomingObj ||
    'diction' in incomingObj ||
    'accentLocale' in incomingObj ||
    'customPersona' in incomingObj;

  let nextPersona: UserVoicePersona;
  if (hasPersonaFields) {
    // Normalize `diction` -> `dictionStyle` so incoming `diction` overrides any prior `dictionStyle`!
    const normalizedPatch: Record<string, any> = { ...incomingObj };
    if (incomingObj.diction !== undefined && incomingObj.dictionStyle === undefined) {
      normalizedPatch.dictionStyle = incomingObj.diction;
    }
    delete normalizedPatch.voiceSettings;
    delete normalizedPatch.echoProtectionEnabled;
    delete normalizedPatch.bargeInEnabled;
    delete normalizedPatch.keepScreenAwake;

    const mergedCandidate: Record<string, any> = {
      ...prevVoice,
      ...normalizedPatch,
    };
    if (
      normalizedPatch.gender &&
      !normalizedPatch.voiceName &&
      String(normalizedPatch.gender).toLowerCase() !== String(prevVoice.gender || '').toLowerCase()
    ) {
      delete mergedCandidate.voiceName;
    }
    nextPersona = normalizeUserVoicePersona(mergedCandidate);
  } else {
    nextPersona = normalizeUserVoicePersona(prevVoice);
  }

  const incomingSettingsPatch: Record<string, any> = {
    ...(incomingObj.voiceSettings && typeof incomingObj.voiceSettings === 'object'
      ? incomingObj.voiceSettings
      : {}),
  };
  if (typeof incomingObj.echoProtectionEnabled === 'boolean') {
    incomingSettingsPatch.echoProtectionEnabled = incomingObj.echoProtectionEnabled;
  }
  if (typeof incomingObj.bargeInEnabled === 'boolean') {
    incomingSettingsPatch.bargeInEnabled = incomingObj.bargeInEnabled;
  }
  if (typeof incomingObj.keepScreenAwake === 'boolean') {
    incomingSettingsPatch.keepScreenAwake = incomingObj.keepScreenAwake;
  }
  const hasSettingsPatch = Object.keys(incomingSettingsPatch).length > 0;
  const nextVoiceSettings = normalizeUserVoiceSettings({
    ...prevVoiceSettings,
    ...incomingSettingsPatch,
  });

  const targetUserAddress = rec?.user_address || addr || agId || (mail ? `gmail:${mail}` : '');
  if (targetUserAddress && (hasPersonaFields || hasSettingsPatch)) {
    const prefsDelta: Record<string, any> = {};
    if (hasPersonaFields) prefsDelta.voicePersona = nextPersona;
    if (hasSettingsPatch) prefsDelta.voiceSettings = nextVoiceSettings;
    await saveUserRecordToDb({
      userAddress: targetUserAddress,
      gmailEmail: mail || rec?.gmail_email || null,
      preferencesJson: JSON.stringify(prefsDelta),
    });
  }

  return { persona: nextPersona, voiceSettings: nextVoiceSettings };
}

export async function saveUserVoicePersonaToDb(
  userAddress?: string | null,
  gmail?: string | null,
  update?: Partial<Record<string, any>> | null,
  agentId?: string | null
): Promise<UserVoicePersona> {
  const { persona } = await saveUserVoiceProfileToDb(userAddress, gmail, update, agentId);
  return persona;
}

export async function getUserChainNetworksFromDb(
  userAddress?: string | null,
  gmail?: string | null,
  agentId?: string | null
): Promise<UserChainNetworks> {
  const rec = await resolveUserRecordForPrefs(userAddress, gmail, agentId);
  const parsedPrefs = parsePrefsObject(rec?.preferences_json);
  return normalizeUserChainNetworks(parsedPrefs.chainNetworks || null);
}

export async function saveUserChainNetworksToDb(
  userAddress?: string | null,
  gmail?: string | null,
  update?: Partial<Record<string, any>> | null,
  agentId?: string | null
): Promise<UserChainNetworks> {
  const addr = userAddress?.trim().toLowerCase() || '';
  const agId = agentId?.trim().toLowerCase() || '';
  const mail = gmail?.trim().toLowerCase() || '';
  const rec = await resolveUserRecordForPrefs(addr, mail, agId);
  const existingPrefs = parsePrefsObject(rec?.preferences_json);
  const prevNetworks = normalizeUserChainNetworks(existingPrefs.chainNetworks || null);
  const nextNetworks: UserChainNetworks = {
    sui:
      update && typeof update.sui === 'string'
        ? normalizeSuiNetwork(update.sui, prevNetworks.sui)
        : prevNetworks.sui,
    stellar:
      update && typeof update.stellar === 'string'
        ? normalizeStellarNetwork(update.stellar, prevNetworks.stellar)
        : prevNetworks.stellar,
  };

  const targetUserAddress = rec?.user_address || addr || agId || (mail ? `gmail:${mail}` : '');
  if (targetUserAddress) {
    await saveUserRecordToDb({
      userAddress: targetUserAddress,
      gmailEmail: mail || rec?.gmail_email || null,
      preferencesJson: JSON.stringify({ chainNetworks: nextNetworks }),
    });
  }
  return nextNetworks;
}
