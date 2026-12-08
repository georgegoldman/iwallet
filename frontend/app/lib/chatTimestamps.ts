/**
 * Pure, timezone-safe frontend date & time formatters for iWallet Studio.
 *
 * Ensures every conversation message, day separator divider, receipt card,
 * chat search hit, and transaction history row renders both calendar date
 * (including year) and local clock time, with clear "Today" and "Yesterday"
 * boundaries anchored to the user's local midnight.
 */

const NUMERIC_EPOCH_RE = /^\d{10,15}$/;
const ISO_DATE_PREFIX_RE = /^\d{4}-\d{2}-\d{2}(?:[T\s].*)?$/;
const HUMAN_DATE_PREFIX_RE = /^[A-Za-z]{3,9}\s+\d{1,2},\s+\d{4}(?:\s*[·•,-]\s*.*)?$/;
const SLASH_DATE_PREFIX_RE = /^\d{1,2}\/\d{1,2}\/\d{4}(?:[,\s]+.*)?$/;

export interface DayDividerDescriptor {
  /** Stable calendar key (`YYYY-MM-DD` in local timezone, or `'undated'`). */
  key: string;
  /** Human-readable divider label, e.g. `"Today · Mon, Nov 30, 2026"`. */
  label: string;
  isToday: boolean;
  isYesterday: boolean;
  isUndated: boolean;
}

/**
 * Resolves a valid epoch millisecond timestamp from either `createdAtMs` (number or
 * numeric epoch string) or an explicit calendar-dated string (ISO-8601,
 * `"Nov 30, 2026 · 1:28 PM"`, `"Mon, Nov 30, 2026 · 1:28 PM"`, or `"11/30/2026, 1:28 PM"`).
 * Bare clock-only strings like `"01:28 PM"` intentionally return `null` so
 * undated legacy messages are never fabricated into "Today".
 */
export function resolveMessageTimestampMs(
  createdAtMs?: number | string | null,
  fallbackTimestamp?: string | null
): number | null {
  if (typeof createdAtMs === 'number' && Number.isFinite(createdAtMs) && createdAtMs > 0) {
    return createdAtMs;
  }
  if (typeof createdAtMs === 'string' && NUMERIC_EPOCH_RE.test(createdAtMs.trim())) {
    const num = Number(createdAtMs.trim());
    if (Number.isFinite(num) && num > 0) return num;
  }

  const raw = typeof fallbackTimestamp === 'string' ? fallbackTimestamp.trim() : '';
  if (!raw) return null;

  if (ISO_DATE_PREFIX_RE.test(raw)) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }

  // Strip optional leading "Today · " / "Yesterday · " and optional weekday prefix ("Mon, ")
  const strippedRel = raw.replace(/^(?:Today|Yesterday)\s*[·•-]\s*/i, '').trim();
  const stripped = strippedRel.replace(/^[A-Za-z]{3,9},\s+(?=[A-Za-z]{3,9}\s+\d)/, '').trim();
  if (HUMAN_DATE_PREFIX_RE.test(stripped) || SLASH_DATE_PREFIX_RE.test(stripped)) {
    const normalized = stripped.replace(/\s*[·•]\s*/g, ' ');
    const parsed = Date.parse(normalized);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }

  return null;
}

/**
 * Returns `true` when `raw` carries an explicit calendar date (year/month/day),
 * distinguishing dated labels from legacy bare clock strings like `"09:51 PM"`.
 */
export function hasExplicitCalendarDate(raw?: string | null): boolean {
  return resolveMessageTimestampMs(null, raw) !== null;
}

/**
 * Returns the local calendar day key (`YYYY-MM-DD`) for grouping consecutive messages.
 */
export function getLocalDayKey(ms: number): string {
  const dt = new Date(ms);
  const year = dt.getFullYear();
  const month = String(dt.getMonth() + 1).padStart(2, '0');
  const day = String(dt.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Computes whole local calendar days between `targetMs` and `nowMs`
 * (`0` = today, `1` = yesterday, `-1` = tomorrow). Safe across DST shifts.
 */
export function getLocalDayDiff(targetMs: number, nowMs: number = Date.now()): number {
  const target = new Date(targetMs);
  const now = new Date(nowMs);
  const startOfNow = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfTarget = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime();
  return Math.round((startOfNow - startOfTarget) / 86_400_000);
}

/**
 * Formats local clock time (`1:28 PM`, or `1:28:05 PM` when `includeSeconds` is true).
 */
export function formatLocalClockTime(ms: number, includeSeconds: boolean = false): string {
  return new Date(ms).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
    ...(includeSeconds ? { second: '2-digit' } : {}),
  });
}

/**
 * Formats a calendar day separator descriptor for the conversation stream:
 * - Today: `"Today · Mon, Nov 30, 2026"`
 * - Yesterday: `"Yesterday · Sun, Nov 29, 2026"`
 * - Earlier dates: `"Fri, Nov 27, 2026"`
 * - Legacy undated turns: `"Earlier"`
 */
export function formatDayDivider(
  createdAtMs?: number | null,
  fallbackTimestamp?: string | null,
  nowMs: number = Date.now()
): DayDividerDescriptor {
  const ms = resolveMessageTimestampMs(createdAtMs, fallbackTimestamp);
  if (ms === null) {
    return {
      key: 'undated',
      label: 'Earlier',
      isToday: false,
      isYesterday: false,
      isUndated: true,
    };
  }

  const dt = new Date(ms);
  const key = getLocalDayKey(ms);
  const dayDiff = getLocalDayDiff(ms, nowMs);
  const fullDate = dt.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });

  if (dayDiff === 0) {
    return {
      key,
      label: `Today · ${fullDate}`,
      isToday: true,
      isYesterday: false,
      isUndated: false,
    };
  }

  if (dayDiff === 1) {
    return {
      key,
      label: `Yesterday · ${fullDate}`,
      isToday: false,
      isYesterday: true,
      isUndated: false,
    };
  }

  return {
    key,
    label: fullDate,
    isToday: false,
    isYesterday: false,
    isUndated: false,
  };
}

/**
 * Formats a per-message date + clock label (`"Nov 30, 2026 · 1:28 PM"`).
 * Falls back cleanly to any legacy time string or `"Earlier"` when undated.
 */
export function formatMessageDateTime(
  createdAtMs?: number | null,
  fallbackTimestamp?: string | null,
  options?: { includeSeconds?: boolean }
): string {
  const ms = resolveMessageTimestampMs(createdAtMs, fallbackTimestamp);
  if (ms !== null) {
    const dt = new Date(ms);
    const datePart = dt.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
    const timePart = formatLocalClockTime(ms, Boolean(options?.includeSeconds));
    return `${datePart} · ${timePart}`;
  }

  const clean = typeof fallbackTimestamp === 'string' ? fallbackTimestamp.trim() : '';
  return clean || 'Earlier';
}

/**
 * Formats a relative day + full date + local clock label for search hits,
 * history rows, and receipts:
 * - Today: `"Today · Nov 30, 2026 · 1:28 PM"`
 * - Yesterday: `"Yesterday · Nov 29, 2026 · 9:51 PM"`
 * - Older: `"Nov 27, 2026 · 7:33 PM"`
 */
export function formatRelativeDateTime(
  createdAtMs?: number | null,
  fallbackTimestamp?: string | null,
  nowMs: number = Date.now(),
  options?: { includeSeconds?: boolean }
): string {
  const ms = resolveMessageTimestampMs(createdAtMs, fallbackTimestamp);
  if (ms !== null) {
    const dt = new Date(ms);
    const dayDiff = getLocalDayDiff(ms, nowMs);
    const datePart = dt.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
    const timePart = formatLocalClockTime(ms, Boolean(options?.includeSeconds));

    if (dayDiff === 0) return `Today · ${datePart} · ${timePart}`;
    if (dayDiff === 1) return `Yesterday · ${datePart} · ${timePart}`;
    return `${datePart} · ${timePart}`;
  }

  const clean = typeof fallbackTimestamp === 'string' ? fallbackTimestamp.trim() : '';
  return clean || 'Earlier';
}

/**
 * Formats a receipt timestamp (preferring ISO-8601 receipt timestamps, or
 * combining a parent message's date with a legacy time-only receipt string).
 */
export function formatReceiptDateTime(
  receiptTimestamp?: string | null,
  parentCreatedAtMs?: number | null,
  nowMs: number = Date.now()
): string {
  const parsedReceiptMs = resolveMessageTimestampMs(null, receiptTimestamp);
  if (parsedReceiptMs !== null) {
    return formatRelativeDateTime(parsedReceiptMs, null, nowMs, { includeSeconds: true });
  }

  const cleanRaw = typeof receiptTimestamp === 'string' ? receiptTimestamp.trim() : '';
  if (
    typeof parentCreatedAtMs === 'number' &&
    Number.isFinite(parentCreatedAtMs) &&
    parentCreatedAtMs > 0
  ) {
    if (!cleanRaw) {
      return formatRelativeDateTime(parentCreatedAtMs, null, nowMs);
    }
    const dt = new Date(parentCreatedAtMs);
    const dayDiff = getLocalDayDiff(parentCreatedAtMs, nowMs);
    const datePart = dt.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
    if (dayDiff === 0) return `Today · ${datePart} · ${cleanRaw}`;
    if (dayDiff === 1) return `Yesterday · ${datePart} · ${cleanRaw}`;
    return `${datePart} · ${cleanRaw}`;
  }

  return cleanRaw || 'Earlier';
}

/**
 * Full hover tooltip date + time with weekday and seconds
 * (`"Mon, Nov 30, 2026, 1:28:42 PM"`).
 */
export function formatTooltipFullDateTime(
  createdAtMs?: number | null,
  fallbackTimestamp?: string | null
): string | undefined {
  const ms = resolveMessageTimestampMs(createdAtMs, fallbackTimestamp);
  if (ms === null) return undefined;
  return new Date(ms).toLocaleString('en-US', {
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
}

/**
 * Returns milliseconds remaining until 00:00:00.500 of the next local calendar day,
 * allowing open tabs to roll "Today" over cleanly at midnight.
 */
export function msUntilNextLocalMidnight(nowMs: number = Date.now()): number {
  const now = new Date(nowMs);
  const nextMidnight = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    0,
    0,
    0,
    500
  ).getTime();
  return Math.max(1_000, nextMidnight - nowMs);
}

let lastIssuedMonotonicChatMs = 0;

/**
 * Generates a strictly monotonic millisecond epoch timestamp for every newly logged chat message.
 * Guarantees at least a +1ms split-millisecond separation between consecutive messages even within
 * the same event-loop tick, keeping cross-device sync order 100% deterministic.
 */
export function nextMonotonicChatTimestampMs(
  minFloorMs?: number | null,
  nowMs: number = Date.now()
): number {
  const floor =
    typeof minFloorMs === 'number' && Number.isFinite(minFloorMs) && minFloorMs > 0
      ? Math.trunc(minFloorMs)
      : 0;
  const candidate = Math.max(Math.trunc(nowMs), lastIssuedMonotonicChatMs + 1, floor + 1);
  lastIssuedMonotonicChatMs = candidate;
  return candidate;
}

/**
 * Deterministic tie-breaker when two chat records share the exact same millisecond timestamp:
 * causal parent -> same-turn `:u` before `:a` -> `user` before `agent`.
 */
export function compareSameTimestampChatOrder(
  a: { id?: string | null; role?: string | null; parentIds?: ReadonlyArray<string> | null },
  b: { id?: string | null; role?: string | null; parentIds?: ReadonlyArray<string> | null }
): number {
  const aId = String(a.id || '').trim();
  const bId = String(b.id || '').trim();
  if (aId && Array.isArray(b.parentIds) && b.parentIds.includes(aId)) return -1;
  if (bId && Array.isArray(a.parentIds) && a.parentIds.includes(bId)) return 1;

  if (aId && bId && aId !== bId) {
    const aBase = aId.replace(/:(?:u|a)$/, '');
    const bBase = bId.replace(/:(?:u|a)$/, '');
    if (aBase && aBase === bBase) {
      if (aId.endsWith(':u') && bId.endsWith(':a')) return -1;
      if (aId.endsWith(':a') && bId.endsWith(':u')) return 1;
    }
  }

  const aRole = String(a.role || '').toLowerCase();
  const bRole = String(b.role || '').toLowerCase();
  if (aRole !== bRole) {
    if (aRole === 'user' && bRole === 'agent') return -1;
    if (aRole === 'agent' && bRole === 'user') return 1;
  }

  return 0;
}
