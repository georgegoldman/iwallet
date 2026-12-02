/**
 * Pure, authoritative persisted chat-message timestamp recovery for `/api/user-records`.
 *
 * Recovers calendar dates (`createdAtMs`) for legacy messages that were saved with bare
 * clock strings (e.g. `"09:51 PM"`) using only verifiable sources:
 *   1. Embedded message or receipt dates (`createdAtMs`, ISO-8601, dated strings)
 *   2. Authoritative `chat_dag_nodes` (`chat`, `voice`, `zk_execute`, `vault_event`, or
 *      minute-aligned `client_sync` entries — rejecting mismatched synthetic backfill stamps)
 *   3. Indexed transaction tables (`vault_transactions`, `asset_transfers`) & Sui on-chain
 *      transaction checkpoint timestamps matched via `receipts[].transactions[].digest`
 *   4. Paired `user` <-> `agent` turn propagation & bounded <=24h sandwich interpolation
 *
 * Truly unanchored legacy turns remain honestly undated (`undefined`) rather than
 * fabricating "Today".
 */

const NUMERIC_EPOCH_RE = /^\d{10,15}$/;
const ISO_DATE_PREFIX_RE = /^\d{4}-\d{2}-\d{2}(?:[T\s].*)?$/;
const HUMAN_DATE_PREFIX_RE = /^[A-Za-z]{3,9}\s+\d{1,2},\s+\d{4}(?:\s*[·•,-]\s*.*)?$/;
const SLASH_DATE_PREFIX_RE = /^\d{1,2}\/\d{1,2}\/\d{4}(?:[,\s]+.*)?$/;
const BARE_CLOCK_RE = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?$/i;

const AUTHORITATIVE_DAG_SOURCES = new Set(['chat', 'voice', 'zk_execute', 'vault_event']);

export interface DagTimestampHint {
  nodeId: string;
  role: string;
  contentText: string;
  createdAtMs: number;
  displayTimestamp?: string | null;
  source?: string | null;
  txDigests?: string[];
}

export interface TimestampEnrichmentSources {
  dagNodes?: ReadonlyArray<DagTimestampHint>;
  txTimestampsByDigest?: ReadonlyMap<string, number>;
}

export interface BareClockParts {
  hours24: number;
  minutes: number;
  seconds: number;
}

export function parseTimestampMs(
  rawCreatedAtMs?: unknown,
  fallbackTimestamp?: unknown
): number | null {
  if (typeof rawCreatedAtMs === 'number' && Number.isFinite(rawCreatedAtMs) && rawCreatedAtMs > 0) {
    return rawCreatedAtMs;
  }
  if (typeof rawCreatedAtMs === 'string' && NUMERIC_EPOCH_RE.test(rawCreatedAtMs.trim())) {
    const parsedNum = Number(rawCreatedAtMs.trim());
    if (Number.isFinite(parsedNum) && parsedNum > 0) return parsedNum;
  }

  const raw = typeof fallbackTimestamp === 'string' ? fallbackTimestamp.trim() : '';
  if (!raw) return null;

  if (ISO_DATE_PREFIX_RE.test(raw)) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }

  const withoutRel = raw.replace(/^(?:Today|Yesterday)\s*[·•-]\s*/i, '').trim();
  const withoutWeekday = withoutRel.replace(/^[A-Za-z]{3,9},\s+(?=[A-Za-z]{3,9}\s+\d)/, '').trim();

  if (HUMAN_DATE_PREFIX_RE.test(withoutWeekday)) {
    const normalized = withoutWeekday.replace(/\s*[·•]\s*/g, ' ');
    const parsed = Date.parse(normalized);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }

  if (SLASH_DATE_PREFIX_RE.test(withoutWeekday)) {
    const normalized = withoutWeekday.replace(/\s*[·•]\s*/g, ' ');
    const parsed = Date.parse(normalized);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }

  return null;
}

export function hasExplicitCalendarDate(raw?: unknown): boolean {
  return parseTimestampMs(null, raw) !== null;
}

export function extractBareClockParts(raw?: unknown): BareClockParts | null {
  const clean = typeof raw === 'string' ? raw.trim() : '';
  if (!clean) return null;
  const match = BARE_CLOCK_RE.exec(clean);
  if (!match) return null;

  let hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = match[3] ? Number(match[3]) : 0;
  const meridiem = match[4]?.toUpperCase();

  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || !Number.isFinite(seconds)) {
    return null;
  }
  if (minutes < 0 || minutes > 59 || seconds < 0 || seconds > 59) return null;

  if (meridiem) {
    if (hours < 1 || hours > 12) return null;
    if (meridiem === 'AM') {
      hours = hours === 12 ? 0 : hours;
    } else {
      hours = hours === 12 ? 12 : hours + 12;
    }
  } else if (hours < 0 || hours > 23) {
    return null;
  }

  return { hours24: hours, minutes, seconds };
}

export function extractMessageTxDigests(msg: Record<string, any> | null | undefined): string[] {
  if (!msg || typeof msg !== 'object' || !Array.isArray(msg.receipts)) return [];
  const digests = new Set<string>();
  for (const receipt of msg.receipts) {
    if (!receipt || typeof receipt !== 'object' || !Array.isArray(receipt.transactions)) continue;
    for (const tx of receipt.transactions) {
      const digest = typeof tx?.digest === 'string' ? tx.digest.trim() : '';
      if (digest) digests.add(digest);
    }
  }
  return Array.from(digests);
}

export function extractDirectMessageTimestampMs(msg: Record<string, any>): number | null {
  const direct =
    parseTimestampMs(msg.createdAtMs, msg.timestamp) ??
    parseTimestampMs(msg.created_at_ms, msg.createdAt) ??
    parseTimestampMs(null, msg.created_at);
  if (direct !== null) return direct;

  if (Array.isArray(msg.receipts)) {
    for (const r of msg.receipts) {
      const recMs = parseTimestampMs(r?.createdAtMs, r?.timestamp);
      if (recMs !== null) return recMs;
    }
  }
  return null;
}

export function hasAnyUndatedMessages(messages: ReadonlyArray<Record<string, any>>): boolean {
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue;
    if (extractDirectMessageTimestampMs(m) === null) return true;
  }
  return false;
}

function canonicalMessageSig(role: unknown, text: unknown): string {
  return `${String(role || '').trim().toLowerCase()}::${String(text || '').trim()}`;
}

function isTrustworthyDagHint(
  hint: DagTimestampHint,
  bareClock: BareClockParts | null
): number | null {
  const source = String(hint.source || '').trim().toLowerCase();
  const explicitDisplayMs = parseTimestampMs(null, hint.displayTimestamp);
  if (explicitDisplayMs !== null) {
    return Number.isFinite(hint.createdAtMs) && hint.createdAtMs > 0
      ? hint.createdAtMs
      : explicitDisplayMs;
  }

  if (!Number.isFinite(hint.createdAtMs) || hint.createdAtMs <= 0) {
    return null;
  }

  if (AUTHORITATIVE_DAG_SOURCES.has(source)) {
    return hint.createdAtMs;
  }

  // `backfill` / `client_sync` nodes may carry synthetic `Date.now() - idx*1000` timestamps when
  // originally ingested without `createdAtMs`. Accept them only when the saved clock minute aligns
  // (works across all integer-hour timezones) so synthetic backfill dates never corrupt old turns.
  if (bareClock) {
    const nodeMinutes = new Date(hint.createdAtMs).getUTCMinutes();
    if (nodeMinutes === bareClock.minutes) {
      return hint.createdAtMs;
    }
    return null;
  }

  return source === 'client_sync' ? hint.createdAtMs : null;
}

export function enrichPersistedChatMessages(
  rawMessages: ReadonlyArray<Record<string, any>>,
  sources: TimestampEnrichmentSources = {}
): { messages: Array<Record<string, any>>; enrichedCount: number } {
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    return { messages: [], enrichedCount: 0 };
  }

  const dagNodes = sources.dagNodes || [];
  const txTimestampsByDigest = sources.txTimestampsByDigest;

  const dagById = new Map<string, DagTimestampHint>();
  const dagByDigest = new Map<string, DagTimestampHint>();
  const dagBySig = new Map<string, DagTimestampHint[]>();

  for (const node of dagNodes) {
    if (!node || typeof node !== 'object') continue;
    const id = String(node.nodeId || '').trim();
    if (id) dagById.set(id, node);
    for (const digest of node.txDigests || []) {
      const clean = String(digest || '').trim();
      if (clean && !dagByDigest.has(clean)) dagByDigest.set(clean, node);
    }
    const sig = canonicalMessageSig(node.role, node.contentText);
    if (sig !== '::') {
      const list = dagBySig.get(sig) || [];
      list.push(node);
      dagBySig.set(sig, list);
    }
  }

  const sigCursor = new Map<string, number>();
  let enrichedCount = 0;

  // Pass 1-3: direct metadata -> Chat DAG hints -> DB/on-chain transaction digests
  const enriched: Array<Record<string, any>> = rawMessages.map((raw) => {
    if (!raw || typeof raw !== 'object') return raw;
    const msg = { ...raw };
    const existingDirect = extractDirectMessageTimestampMs(msg);
    if (existingDirect !== null) {
      if (typeof msg.createdAtMs !== 'number' || !Number.isFinite(msg.createdAtMs)) {
        msg.createdAtMs = existingDirect;
        enrichedCount += 1;
      }
      return msg;
    }

    const bareClock = extractBareClockParts(msg.timestamp);
    const digests = extractMessageTxDigests(msg);

    // Source A: Chat DAG nodes (by ID -> by txDigest -> sequential role::text)
    let recoveredMs: number | null = null;
    const msgId = typeof msg.id === 'string' ? msg.id.trim() : '';
    if (msgId && dagById.has(msgId)) {
      recoveredMs = isTrustworthyDagHint(dagById.get(msgId)!, bareClock);
    }
    if (recoveredMs === null && digests.length > 0) {
      for (const digest of digests) {
        const hint = dagByDigest.get(digest);
        if (hint) {
          recoveredMs = isTrustworthyDagHint(hint, bareClock);
          if (recoveredMs !== null) break;
        }
      }
    }
    if (recoveredMs === null) {
      const sig = canonicalMessageSig(msg.role, msg.text);
      const candidates = dagBySig.get(sig);
      if (candidates && candidates.length > 0) {
        const cursor = sigCursor.get(sig) || 0;
        for (let c = cursor; c < candidates.length; c++) {
          const ms = isTrustworthyDagHint(candidates[c]!, bareClock);
          if (ms !== null) {
            recoveredMs = ms;
            sigCursor.set(sig, c + 1);
            break;
          }
        }
      }
    }

    // Source B: Authoritative DB (`vault_transactions`, `asset_transfers`) or Sui checkpoint timestamp
    if (recoveredMs === null && txTimestampsByDigest && digests.length > 0) {
      let earliest: number | null = null;
      for (const digest of digests) {
        const ts = txTimestampsByDigest.get(digest);
        if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
          earliest = earliest === null ? ts : Math.min(earliest, ts);
        }
      }
      if (earliest !== null) {
        recoveredMs = earliest;
      }
    }

    if (recoveredMs !== null) {
      msg.createdAtMs = recoveredMs;
      enrichedCount += 1;
    }
    return msg;
  });

  // Pass 4: Adjacent user <-> agent turn pairing
  for (let i = 0; i < enriched.length - 1; i++) {
    const cur = enriched[i];
    const next = enriched[i + 1];
    if (!cur || !next) continue;
    const curRole = String(cur.role || '').toLowerCase();
    const nextRole = String(next.role || '').toLowerCase();
    if (curRole === 'user' && nextRole === 'agent') {
      const curMs =
        typeof cur.createdAtMs === 'number' && Number.isFinite(cur.createdAtMs)
          ? cur.createdAtMs
          : null;
      const nextMs =
        typeof next.createdAtMs === 'number' && Number.isFinite(next.createdAtMs)
          ? next.createdAtMs
          : null;
      if (curMs === null && nextMs !== null) {
        cur.createdAtMs = Math.max(1, nextMs - 1);
        enrichedCount += 1;
      } else if (nextMs === null && curMs !== null) {
        next.createdAtMs = curMs + 1;
        enrichedCount += 1;
      }
    }
  }

  // Pass 5: Bounded <=24h sandwich interpolation between two dated anchors
  const MAX_SANDWICH_SPAN_MS = 24 * 60 * 60 * 1000;
  let idx = 0;
  while (idx < enriched.length) {
    const curMs =
      typeof enriched[idx]?.createdAtMs === 'number' && Number.isFinite(enriched[idx]!.createdAtMs)
        ? (enriched[idx]!.createdAtMs as number)
        : null;
    if (curMs !== null) {
      idx += 1;
      continue;
    }

    const runStart = idx;
    while (
      idx < enriched.length &&
      !(
        typeof enriched[idx]?.createdAtMs === 'number' &&
        Number.isFinite(enriched[idx]!.createdAtMs)
      )
    ) {
      idx += 1;
    }
    const runEnd = idx - 1;

    const leftMs =
      runStart > 0 && typeof enriched[runStart - 1]?.createdAtMs === 'number'
        ? (enriched[runStart - 1]!.createdAtMs as number)
        : null;
    const rightMs =
      runEnd + 1 < enriched.length && typeof enriched[runEnd + 1]?.createdAtMs === 'number'
        ? (enriched[runEnd + 1]!.createdAtMs as number)
        : null;

    if (
      leftMs !== null &&
      rightMs !== null &&
      rightMs >= leftMs &&
      rightMs - leftMs <= MAX_SANDWICH_SPAN_MS
    ) {
      const count = runEnd - runStart + 1;
      const span = rightMs - leftMs;
      for (let k = 0; k < count; k++) {
        const target = enriched[runStart + k]!;
        const interpolated = Math.round(leftMs + (span * (k + 1)) / (count + 1));
        target.createdAtMs = interpolated;
        enrichedCount += 1;
      }
    }
  }

  return { messages: enriched, enrichedCount };
}
