import crypto from 'node:crypto';
import { sb, nowIso } from '../supabase.js';

export const SYSTEM_ERROR_EVENTS_FALLBACK_KEY = 'system_error_events_log';
const MAX_FALLBACK_ERRORS = 160;
const DEDUPE_COOLDOWN_MS = 2_000;

export type SystemErrorSource = 'backend' | 'frontend' | 'agent' | 'vault-worker' | 'process';
export type SystemErrorSeverity = 'critical' | 'error' | 'warning';

export interface SystemErrorInput {
  source: SystemErrorSource;
  severity?: SystemErrorSeverity;
  category?: string;
  route?: string | null;
  method?: string | null;
  statusCode?: number | null;
  errorCode?: string | null;
  message: string;
  stack?: string | null;
  userGmail?: string | null;
  identityId?: string | null;
  metadata?: Record<string, unknown>;
}

export interface PersistedSystemErrorEvent {
  id: string;
  fingerprint: string;
  source: SystemErrorSource;
  severity: SystemErrorSeverity;
  category: string;
  route: string | null;
  method: string | null;
  status_code: number | null;
  error_code: string | null;
  message: string;
  stack_preview: string | null;
  user_gmail: string | null;
  identity_id: string | null;
  metadata_json: Record<string, unknown>;
  occurrences: number;
  first_seen_at: string;
  last_seen_at: string;
  resolved_at: string | null;
}

const SECRET_PATTERNS: RegExp[] = [
  /Bearer\s+[A-Za-z0-9._-]{12,}/gi,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}/g,
  /suiprivkey[a-z0-9]{10,}/gi,
  /(?:sk|pk|sb_secret|iw_console|iw_admin)_[A-Za-z0-9_-]{10,}/gi,
  /(?:password|secret|private_key|api_key|token)\s*[:=]\s*["']?[^\s"',;]{6,}/gi,
];

export function scrubSensitiveText(raw?: string | null, maxLen = 1200): string {
  let out = String(raw || '').trim();
  if (!out) return '';
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, '[REDACTED]');
  }
  return out.length > maxLen ? `${out.slice(0, maxLen)}…` : out;
}

export function computeErrorFingerprint(input: {
  source: string;
  category: string;
  route?: string | null;
  errorCode?: string | null;
  message: string;
}): string {
  const normMsg = scrubSensitiveText(input.message, 220)
    .toLowerCase()
    .replace(/0x[0-9a-f]{16,}/g, '0x<hex>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, '<uuid>')
    .replace(/\b\d{4,}\b/g, '<num>');
  const base = [
    input.source,
    input.category,
    (input.route || '').split('?')[0] || '',
    input.errorCode || '',
    normMsg,
  ].join('|');
  return crypto.createHash('sha256').update(base).digest('hex').slice(0, 24);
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

function isTestRuntime(): boolean {
  return Boolean(process.env.NODE_TEST_CONTEXT || process.env.IWALLET_DISABLE_ERROR_TELEMETRY === '1');
}

class ErrorTelemetryStore {
  private tableStatus: 'unknown' | 'available' | 'fallback' = 'unknown';
  private fallbackQueue: Promise<void> = Promise.resolve();
  private readonly recentFingerprints = new Map<string, number>();

  record(input: SystemErrorInput): void {
    const cleanMsg = scrubSensitiveText(input.message, 600);
    if (!cleanMsg) return;

    const category = String(input.category || 'runtime').trim().slice(0, 48) || 'runtime';
    const route = input.route ? scrubSensitiveText(String(input.route).split('?')[0], 180) : null;
    const errorCode = input.errorCode ? String(input.errorCode).trim().slice(0, 64) : null;
    const fingerprint = computeErrorFingerprint({
      source: input.source,
      category,
      route,
      errorCode,
      message: cleanMsg,
    });

    const nowMs = Date.now();
    const lastMs = this.recentFingerprints.get(fingerprint) || 0;
    if (nowMs - lastMs < DEDUPE_COOLDOWN_MS) return;
    this.recentFingerprints.set(fingerprint, nowMs);
    if (this.recentFingerprints.size > 1000) this.recentFingerprints.clear();

    if (isTestRuntime()) return;

    const now = new Date(nowMs).toISOString();
    const event: PersistedSystemErrorEvent = {
      id: `err_${fingerprint}`,
      fingerprint,
      source: input.source,
      severity: input.severity || 'error',
      category,
      route,
      method: input.method ? String(input.method).toUpperCase().slice(0, 12) : null,
      status_code:
        typeof input.statusCode === 'number' && Number.isFinite(input.statusCode)
          ? Math.floor(input.statusCode)
          : null,
      error_code: errorCode,
      message: cleanMsg,
      stack_preview: input.stack ? scrubSensitiveText(input.stack, 1400) : null,
      user_gmail: input.userGmail ? String(input.userGmail).trim().toLowerCase().slice(0, 140) : null,
      identity_id:
        input.identityId && /^0x[0-9a-fA-F]{16,}$/.test(input.identityId.trim())
          ? input.identityId.trim().toLowerCase()
          : null,
      metadata_json: sanitizeMetadata(input.metadata),
      occurrences: 1,
      first_seen_at: now,
      last_seen_at: now,
      resolved_at: null,
    };

    void this.persist(event);
  }

  private async persist(event: PersistedSystemErrorEvent): Promise<void> {
    if (this.tableStatus !== 'fallback') {
      try {
        const existing = await sb
          .from('system_error_events')
          .select('id, occurrences, first_seen_at')
          .eq('fingerprint', event.fingerprint)
          .maybeSingle();

        if (!existing.error) {
          this.tableStatus = 'available';
          const nextRow = existing.data
            ? {
                ...event,
                id: String(existing.data.id || event.id),
                occurrences: Number(existing.data.occurrences || 1) + 1,
                first_seen_at: String(existing.data.first_seen_at || event.first_seen_at),
                resolved_at: null, // Re-open if a previously resolved bug recurs
              }
            : event;
          await sb.from('system_error_events').upsert(nextRow, { onConflict: 'fingerprint' });
          return;
        }
        if (isMissingTableError(existing.error)) {
          this.tableStatus = 'fallback';
        } else {
          return;
        }
      } catch {
        return;
      }
    }

    const next = this.fallbackQueue.then(async () => {
      try {
        const lookup = await sb
          .from('protocol_objects')
          .select('object_id')
          .eq('key', SYSTEM_ERROR_EVENTS_FALLBACK_KEY)
          .maybeSingle();

        const byFp = new Map<string, PersistedSystemErrorEvent>();
        const raw = typeof lookup.data?.object_id === 'string' ? lookup.data.object_id : '';
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
              for (const item of parsed) {
                if (item && typeof item === 'object' && typeof item.fingerprint === 'string') {
                  byFp.set(item.fingerprint, item as PersistedSystemErrorEvent);
                }
              }
            }
          } catch {
            // ignore
          }
        }

        const prev = byFp.get(event.fingerprint);
        if (prev) {
          byFp.set(event.fingerprint, {
            ...event,
            id: prev.id || event.id,
            occurrences: Number(prev.occurrences || 1) + 1,
            first_seen_at: prev.first_seen_at || event.first_seen_at,
            resolved_at: null, // Re-open on recurrence
          });
        } else {
          byFp.set(event.fingerprint, event);
        }

        const sorted = Array.from(byFp.values())
          .sort((a, b) => new Date(b.last_seen_at).getTime() - new Date(a.last_seen_at).getTime())
          .slice(0, MAX_FALLBACK_ERRORS);

        await sb.from('protocol_objects').upsert(
          {
            key: SYSTEM_ERROR_EVENTS_FALLBACK_KEY,
            object_id: JSON.stringify(sorted),
            description: 'Structured system bug & error telemetry log fallback until system_error_events table is migrated',
            updated_at: nowIso(),
          },
          { onConflict: 'key' }
        );
      } catch {
        // non-blocking telemetry — never throw into request path
      }
    });
    this.fallbackQueue = next.catch(() => {});
  }
}

function sanitizeMetadata(raw?: Record<string, unknown>): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw).slice(0, 12)) {
    if (v === null || v === undefined) continue;
    if (typeof v === 'string') out[k] = scrubSensitiveText(v, 240);
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
  }
  return out;
}

const telemetry = new ErrorTelemetryStore();

export function recordSystemError(input: SystemErrorInput): void {
  telemetry.record(input);
}

let processHandlersInstalled = false;
export function installProcessErrorTelemetry(): void {
  if (processHandlersInstalled || isTestRuntime()) return;
  processHandlersInstalled = true;
  process.on('unhandledRejection', (reason) => {
    const err = reason instanceof Error ? reason : new Error(String(reason));
    recordSystemError({
      source: 'process',
      severity: 'critical',
      category: 'unhandled_rejection',
      message: err.message || 'Unhandled promise rejection',
      stack: err.stack || null,
    });
  });
  process.on('uncaughtExceptionMonitor', (err) => {
    recordSystemError({
      source: 'process',
      severity: 'critical',
      category: 'uncaught_exception',
      message: err.message || 'Uncaught exception',
      stack: err.stack || null,
    });
  });
}
