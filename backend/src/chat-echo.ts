/**
 * Safety net for chat history written by more than one writer (server + browser).
 * Collapses "echo" messages that represent the SAME turn but carry different ids or slightly
 * different wording. Pure and dependency-free; the frontend ships an identical copy
 * (`frontend/app/lib/chatEchoCollapse.ts`) so both sides converge on the same result.
 */

export type EchoMessage = Record<string, any>;

const ECHO_WINDOW_MS = 5 * 60_000;
const BALANCE_ECHO_WINDOW_MS = 2 * 60_000;
const MAX_LOOKBACK = 12;
const BALANCE_TOOLS = new Set(['get_agent_wallet_assets', 'get_wallet_balance']);

function roleOf(m: EchoMessage): 'user' | 'agent' | '' {
  const r = String(m?.role || '').trim().toLowerCase();
  return r === 'user' ? 'user' : r === 'agent' || r === 'assistant' ? 'agent' : '';
}

export function normalizeEchoText(text: unknown): string {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, ' ')
    .trim();
}

function timeOf(m: EchoMessage): number | null {
  const v = Number(m?.createdAtMs);
  return Number.isFinite(v) && v > 0 ? v : null;
}

function digestsOf(m: EchoMessage): Set<string> {
  const out = new Set<string>();
  if (Array.isArray(m?.receipts)) {
    for (const r of m.receipts) {
      if (!Array.isArray(r?.transactions)) continue;
      for (const tx of r.transactions) {
        const d = String(tx?.digest || '').trim();
        if (d) out.add(d);
      }
    }
  }
  return out;
}

function hasBalanceTool(m: EchoMessage): boolean {
  return Array.isArray(m?.steps) && m.steps.some((s: any) => BALANCE_TOOLS.has(String(s?.tool || '')));
}

function balanceTokens(text: unknown): Set<string> {
  const out = new Set<string>();
  const re = /\b(\d[\d,]*(?:\.\d+)?)\s+([A-Z][A-Z0-9]{1,11})\b/g;
  const s = String(text ?? '');
  let match: RegExpExecArray | null;
  while ((match = re.exec(s)) !== null) {
    out.add(`${match[1]!.replace(/,/g, '')} ${match[2]}`);
  }
  return out;
}

function sameSet(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0 || a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

function payloadScore(m: EchoMessage): number {
  return (
    (Array.isArray(m?.receipts) ? m.receipts.length * 4 : 0) +
    (Array.isArray(m?.steps) ? m.steps.length * 2 : 0) +
    (Array.isArray(m?.charts) ? m.charts.length : 0) +
    (m?.workerTrace ? 1 : 0)
  );
}

function hasOppositeRoleBetween(
  list: ReadonlyArray<EchoMessage | null>,
  i: number,
  j: number,
  role: string
): boolean {
  const a = list[i]!;
  const b = list[j]!;
  const ta = timeOf(a);
  const tb = timeOf(b);
  const lo = ta !== null && tb !== null ? Math.min(ta, tb) : null;
  const hi = ta !== null && tb !== null ? Math.max(ta, tb) : null;
  for (let k = 0; k < list.length; k++) {
    if (k === i || k === j) continue;
    const mid = list[k];
    if (!mid) continue;
    const r = roleOf(mid);
    if (!r || r === role) continue;
    const tm = timeOf(mid);
    if (lo !== null && hi !== null && tm !== null) {
      if (tm > lo && tm < hi) return true;
    } else if (k > Math.min(i, j) && k < Math.max(i, j)) {
      return true;
    }
  }
  return false;
}

function isEchoPair(list: ReadonlyArray<EchoMessage | null>, i: number, j: number): boolean {
  const a = list[i]!;
  const b = list[j]!;
  const role = roleOf(a);
  if (!role || role !== roleOf(b)) return false;
  const textA = String(a?.text ?? '').trim();
  const textB = String(b?.text ?? '').trim();
  if (!textA || !textB) return false;

  const da = digestsOf(a);
  const db = digestsOf(b);
  if (da.size > 0 && db.size > 0) {
    if (da.size !== db.size || [...da].some((d) => !db.has(d))) return false;
  }

  const ta = timeOf(a);
  const tb = timeOf(b);
  const gap = ta !== null && tb !== null ? Math.abs(ta - tb) : null;
  if (gap === null && Math.abs(i - j) > 3) return false;

  if (hasOppositeRoleBetween(list, i, j, role)) return false;

  if (normalizeEchoText(textA) === normalizeEchoText(textB)) {
    return gap === null || gap <= ECHO_WINDOW_MS;
  }

  if (role === 'agent' && gap !== null && gap <= BALANCE_ECHO_WINDOW_MS) {
    if (hasBalanceTool(a) || hasBalanceTool(b)) {
      return sameSet(balanceTokens(textA), balanceTokens(textB));
    }
  }
  return false;
}

function preferStableId(a: unknown, b: unknown): string | undefined {
  const sa = typeof a === 'string' ? a.trim() : '';
  const sb = typeof b === 'string' ? b.trim() : '';
  const stable = (s: string) => /:(?:u|a)$/.test(s);
  if (stable(sa)) return sa;
  if (stable(sb)) return sb;
  return sa || sb || undefined;
}

function hasCalendarDate(ts: unknown): boolean {
  return /\d{4}/.test(String(ts ?? ''));
}

function mergeEcho(a: EchoMessage, b: EchoMessage): EchoMessage {
  const base = payloadScore(b) > payloadScore(a) ? b : a;
  const other = base === a ? b : a;
  const ta = timeOf(a);
  const tb = timeOf(b);
  const createdAtMs = ta !== null && tb !== null ? Math.min(ta, tb) : (ta ?? tb ?? undefined);
  const id = preferStableId(a.id, b.id);
  const pick = <K extends string>(key: K) => {
    const v = (base as any)[key];
    if (Array.isArray(v) ? v.length > 0 : Boolean(v)) return v;
    return (other as any)[key];
  };
  const timestamp = hasCalendarDate(base.timestamp)
    ? base.timestamp
    : hasCalendarDate(other.timestamp)
      ? other.timestamp
      : base.timestamp || other.timestamp;
  const merged: EchoMessage = { ...other, ...base };
  if (id) merged.id = id;
  if (createdAtMs !== undefined) merged.createdAtMs = createdAtMs;
  if (timestamp) merged.timestamp = timestamp;
  for (const key of ['steps', 'receipts', 'charts', 'workerTrace']) {
    const v = pick(key);
    if (v !== undefined) merged[key] = v;
  }
  return merged;
}

/**
 * Digests used only by unit-test mocks. A turn carrying one of them never happened on-chain; it leaked
 * into a real chat row once, and a stale browser copy would otherwise keep re-syncing it.
 */
export const TEST_FIXTURE_DIGESTS: ReadonlySet<string> = new Set(['ConfirmedExtDigest', 'ExtTxDigest123']);

export function isTestFixtureMessage(m: EchoMessage): boolean {
  for (const d of digestsOf(m)) if (TEST_FIXTURE_DIGESTS.has(d)) return true;
  return false;
}

export function collapseTurnEchoes<T extends EchoMessage>(messages: ReadonlyArray<T>): T[] {
  const out: Array<T | null> = messages.filter((m) => !isTestFixtureMessage(m));
  for (let j = 0; j < out.length; j++) {
    if (!out[j]) continue;
    for (let i = j - 1; i >= 0 && i >= j - MAX_LOOKBACK; i--) {
      if (!out[i]) continue;
      if (!isEchoPair(out, i, j)) continue;
      out[i] = mergeEcho(out[i]!, out[j]!) as T;
      out[j] = null;
      break;
    }
  }
  return out.filter((m): m is T => m !== null);
}
