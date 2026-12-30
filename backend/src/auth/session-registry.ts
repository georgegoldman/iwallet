import { sb, nowIso } from '../supabase.js';
import type { AuthUser } from './user-context.js';

export const ACTIVE_SESSIONS_FALLBACK_DB_KEY = 'auth_active_sessions';
const HEARTBEAT_THROTTLE_MS = 45_000;
const MAX_FALLBACK_SESSIONS = 400;
const MAX_MEMORY_SESSIONS = 4_000;
const FALLBACK_FLUSH_DEBOUNCE_MS = 150;

export interface TrackedSessionRecord {
  jti: string;
  user_gmail: string | null;
  user_address: string | null;
  identity_id: string | null;
  agent_name: string | null;
  kind: 'user' | 'agent';
  method: string;
  issued_at: string;
  last_seen_at: string;
  expires_at: string;
  revoked_at: string | null;
  ws_connected: boolean;
  user_agent: string | null;
}

function isMissingTableError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('does not exist') ||
    msg.includes('could not find the table') ||
    msg.includes('schema cache')
  );
}

function sanitizeUserAgent(raw?: string | null): string | null {
  const s = String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim();
  return s ? s.slice(0, 180) : null;
}

function normalizeEmail(raw?: string | null): string | null {
  const s = String(raw || '').trim().toLowerCase();
  return s && s.includes('@') ? s : null;
}

function normalizeHex(raw?: string | null): string | null {
  const s = String(raw || '').trim().toLowerCase();
  return /^0x[0-9a-f]{16,}$/.test(s) ? s : null;
}

/**
 * Lightweight, non-blocking active session & presence registry backed by Supabase.
 * Persists non-sensitive session metadata keyed by JWT `jti` (NEVER raw JWT tokens):
 *   - Uses `user_sessions` table when migrated.
 *   - Automatically falls back to `protocol_objects` (`key = 'auth_active_sessions'`) when
 *     `user_sessions` has not been created yet, so presence tracking works immediately.
 */
export class SessionRegistry {
  private readonly sessions = new Map<string, TrackedSessionRecord>();
  private readonly lastHeartbeatPersistMs = new Map<string, number>();
  private tableStatus: 'unknown' | 'available' | 'fallback' = 'unknown';
  private fallbackHydrated = false;
  private fallbackQueue: Promise<void> = Promise.resolve();
  private fallbackPendingMutations: Array<(map: Map<string, TrackedSessionRecord>) => void> = [];
  private fallbackFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly ephemeralTestMode: boolean;

  constructor(opts: { ephemeralTestMode?: boolean } = {}) {
    this.ephemeralTestMode = Boolean(opts.ephemeralTestMode);
  }

  /** Snapshot of currently tracked non-revoked, non-expired sessions in memory (useful for tests). */
  getActiveSessionsSnapshot(nowMs = Date.now()): TrackedSessionRecord[] {
    const out: TrackedSessionRecord[] = [];
    for (const rec of this.sessions.values()) {
      if (rec.revoked_at) continue;
      const expMs = new Date(rec.expires_at).getTime();
      if (Number.isFinite(expMs) && expMs <= nowMs) continue;
      out.push({ ...rec });
    }
    return out;
  }

  recordIssued(params: {
    jti: string;
    user: AuthUser;
    expiresAtIso: string;
    userAgent?: string | null;
  }): void {
    const jti = String(params.jti || '').trim();
    if (!jti) return;
    const now = nowIso();
    const record: TrackedSessionRecord = {
      jti,
      user_gmail: normalizeEmail(params.user.gmail),
      user_address: normalizeHex(params.user.address),
      identity_id: normalizeHex(params.user.agentId),
      agent_name: params.user.agentName ? String(params.user.agentName).trim() : null,
      kind: params.user.kind === 'agent' ? 'agent' : 'user',
      method: params.user.method || (params.user.kind === 'agent' ? 'agent-zk' : 'google'),
      issued_at: now,
      last_seen_at: now,
      expires_at: params.expiresAtIso,
      revoked_at: null,
      ws_connected: false,
      user_agent: sanitizeUserAgent(params.userAgent),
    };
    this.sessions.set(jti, record);
    this.lastHeartbeatPersistMs.set(jti, Date.now());
    this.pruneMemory();
    if (!this.ephemeralTestMode) {
      void this.persistUpsert(record);
    }
  }

  touchActivity(params: {
    user: AuthUser;
    userAgent?: string | null;
    wsConnected?: boolean;
    force?: boolean;
  }): void {
    const jti = String(params.user.sessionJti || '').trim();
    if (!jti) return;

    const nowMs = Date.now();
    const existing = this.sessions.get(jti);
    if (existing?.revoked_at) return;

    const wsChanged =
      typeof params.wsConnected === 'boolean' &&
      (!existing || existing.ws_connected !== params.wsConnected);
    const lastPersist = this.lastHeartbeatPersistMs.get(jti) || 0;
    const isNew = !existing;
    const addrUpgraded =
      Boolean(existing) &&
      ((!existing!.user_address && Boolean(normalizeHex(params.user.address))) ||
        (!existing!.identity_id && Boolean(normalizeHex(params.user.agentId))));

    const shouldPersist =
      params.force || isNew || wsChanged || addrUpgraded || nowMs - lastPersist >= HEARTBEAT_THROTTLE_MS;

    const now = new Date(nowMs).toISOString();
    const expIso =
      existing?.expires_at ||
      (typeof params.user.sessionExpMs === 'number' && Number.isFinite(params.user.sessionExpMs)
        ? new Date(params.user.sessionExpMs).toISOString()
        : new Date(nowMs + 7 * 24 * 60 * 60 * 1000).toISOString());

    const next: TrackedSessionRecord = {
      jti,
      user_gmail: normalizeEmail(params.user.gmail) || existing?.user_gmail || null,
      user_address: normalizeHex(params.user.address) || existing?.user_address || null,
      identity_id: normalizeHex(params.user.agentId) || existing?.identity_id || null,
      agent_name:
        (params.user.agentName ? String(params.user.agentName).trim() : null) ||
        existing?.agent_name ||
        null,
      kind: params.user.kind === 'agent' ? 'agent' : existing?.kind || 'user',
      method: params.user.method || existing?.method || 'google',
      issued_at: existing?.issued_at || now,
      last_seen_at: now,
      expires_at: expIso,
      revoked_at: null,
      ws_connected:
        typeof params.wsConnected === 'boolean'
          ? params.wsConnected
          : (existing?.ws_connected ?? false),
      user_agent: sanitizeUserAgent(params.userAgent) || existing?.user_agent || null,
    };

    this.sessions.set(jti, next);
    if (!shouldPersist) return;

    this.lastHeartbeatPersistMs.set(jti, nowMs);
    this.pruneMemory();
    if (!this.ephemeralTestMode) {
      void this.persistUpsert(next);
    }
  }

  markRevoked(jti?: string | null): void {
    const clean = String(jti || '').trim();
    if (!clean) return;
    const now = nowIso();
    const existing = this.sessions.get(clean);
    if (existing) {
      existing.revoked_at = now;
      existing.ws_connected = false;
      existing.last_seen_at = now;
    }
    this.lastHeartbeatPersistMs.delete(clean);
    if (!this.ephemeralTestMode) {
      void this.persistRevoke(clean, now);
    }
  }

  private pruneMemory(): void {
    if (this.sessions.size <= MAX_MEMORY_SESSIONS) return;
    const nowMs = Date.now();
    for (const [k, v] of this.sessions) {
      const expMs = new Date(v.expires_at).getTime();
      if (v.revoked_at || (Number.isFinite(expMs) && expMs <= nowMs)) {
        this.sessions.delete(k);
        this.lastHeartbeatPersistMs.delete(k);
      }
    }
    if (this.sessions.size > MAX_MEMORY_SESSIONS) {
      const excess = this.sessions.size - MAX_MEMORY_SESSIONS;
      let removed = 0;
      for (const k of this.sessions.keys()) {
        this.sessions.delete(k);
        this.lastHeartbeatPersistMs.delete(k);
        removed += 1;
        if (removed >= excess) break;
      }
    }
  }

  private async persistUpsert(record: TrackedSessionRecord): Promise<void> {
    if (this.tableStatus !== 'fallback') {
      try {
        const res = await sb.from('user_sessions').upsert(record, { onConflict: 'jti' });
        if (!res.error) {
          this.tableStatus = 'available';
          return;
        }
        if (isMissingTableError(res.error)) {
          this.tableStatus = 'fallback';
        } else {
          return;
        }
      } catch {
        return;
      }
    }
    await this.enqueueFallbackMutation((map) => {
      map.set(record.jti, record);
    });
  }

  private async persistRevoke(jti: string, revokedAtIso: string): Promise<void> {
    if (this.tableStatus !== 'fallback') {
      try {
        const res = await sb
          .from('user_sessions')
          .update({ revoked_at: revokedAtIso, ws_connected: false, last_seen_at: revokedAtIso })
          .eq('jti', jti);
        if (!res.error) {
          this.tableStatus = 'available';
          return;
        }
        if (isMissingTableError(res.error)) {
          this.tableStatus = 'fallback';
        } else {
          return;
        }
      } catch {
        return;
      }
    }
    await this.enqueueFallbackMutation((map) => {
      const existing = map.get(jti);
      if (existing) {
        map.set(jti, {
          ...existing,
          revoked_at: revokedAtIso,
          ws_connected: false,
          last_seen_at: revokedAtIso,
        });
      } else {
        map.delete(jti);
      }
    });
  }

  private enqueueFallbackMutation(mutate: (map: Map<string, TrackedSessionRecord>) => void): Promise<void> {
    this.fallbackPendingMutations.push(mutate);
    if (this.fallbackFlushTimer) return this.fallbackQueue;

    return new Promise<void>((resolve) => {
      this.fallbackFlushTimer = setTimeout(() => {
        this.fallbackFlushTimer = null;
        const batch = this.fallbackPendingMutations.splice(0);
        if (batch.length === 0) {
          resolve();
          return;
        }
        const next = this.fallbackQueue.then(async () => {
          try {
            const map = new Map<string, TrackedSessionRecord>();
            const lookup = await sb
              .from('protocol_objects')
              .select('object_id')
              .eq('key', ACTIVE_SESSIONS_FALLBACK_DB_KEY)
              .maybeSingle();

            const raw = typeof lookup.data?.object_id === 'string' ? lookup.data.object_id : '';
            if (raw) {
              try {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) {
                  for (const item of parsed) {
                    if (item && typeof item === 'object' && typeof item.jti === 'string' && item.jti) {
                      map.set(item.jti, item as TrackedSessionRecord);
                    }
                  }
                }
              } catch {
                // ignore corrupted fallback json
              }
            }

            if (!this.fallbackHydrated) {
              this.fallbackHydrated = true;
              for (const [k, v] of this.sessions) {
                if (!map.has(k)) map.set(k, v);
              }
            }

            for (const fn of batch) fn(map);

            // Keep only non-expired sessions (and recently revoked sessions for 10 min)
            const nowMs = Date.now();
            const pruned = Array.from(map.values())
              .filter((item) => {
                const expMs = new Date(item.expires_at).getTime();
                if (Number.isFinite(expMs) && expMs <= nowMs) return false;
                if (item.revoked_at) {
                  const revMs = new Date(item.revoked_at).getTime();
                  if (Number.isFinite(revMs) && nowMs - revMs > 10 * 60 * 1000) return false;
                }
                return true;
              })
              .sort((a, b) => new Date(b.last_seen_at).getTime() - new Date(a.last_seen_at).getTime())
              .slice(0, MAX_FALLBACK_SESSIONS);

            await sb.from('protocol_objects').upsert(
              {
                key: ACTIVE_SESSIONS_FALLBACK_DB_KEY,
                object_id: JSON.stringify(pruned),
                description: 'Active non-sensitive user session registry fallback until user_sessions table is migrated',
                updated_at: nowIso(),
              },
              { onConflict: 'key' }
            );
          } catch {
            // non-blocking telemetry — never break user auth flow
          }
        });

        this.fallbackQueue = next.catch(() => {});
        void next.finally(resolve);
      }, FALLBACK_FLUSH_DEBOUNCE_MS);
      this.fallbackFlushTimer.unref?.();
    });
  }
}
