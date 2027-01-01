import crypto from 'node:crypto';
import { getAuthPrincipalKey, type AuthUser } from '../auth/user-context.js';
import type { PublicTaskUpdate, TaskKind, TaskRecord, TaskStatus } from './types.js';

const DEFAULT_TASK_TTL_MS = 30 * 60_000; // 30 minutes across reconnects

const TERMINAL_STATUSES = new Set<TaskStatus>(['done', 'failed', 'cancelled']);

export function toPublicTaskUpdate(record: TaskRecord): PublicTaskUpdate {
  return {
    taskId: record.taskId,
    ...(record.parentTaskId ? { parentTaskId: record.parentTaskId } : {}),
    request: record.request,
    ...(record.specialist ? { specialist: record.specialist } : {}),
    ...(record.capability ? { capability: record.capability } : {}),
    kind: record.kind,
    status: record.status,
    ...(record.progressLabel ? { progressLabel: record.progressLabel } : {}),
    ...(record.spokenBrief ? { spokenBrief: record.spokenBrief } : {}),
    ...(record.awaitingUserReason ? { awaitingUserReason: record.awaitingUserReason } : {}),
    updatedAt: record.updatedAt,
    cancellable: !TERMINAL_STATUSES.has(record.status) && record.status !== 'awaiting_device',
  };
}

/**
 * In-memory per-user task registry with 30-minute TTL so WebSocket reconnects rebind
 * cleanly to live or pending tasks while preserving strict multi-tenant isolation.
 */
export class OrchestratorTaskRegistry {
  private readonly tasksById = new Map<string, TaskRecord>();
  private readonly taskIdsByPrincipal = new Map<string, string[]>();
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(opts?: { ttlMs?: number; now?: () => number }) {
    this.ttlMs = opts?.ttlMs ?? DEFAULT_TASK_TTL_MS;
    this.now = opts?.now ?? (() => Date.now());
  }

  principalOf(user: AuthUser): string {
    return getAuthPrincipalKey(user) || user.address || user.gmail || user.sub || 'anonymous';
  }

  createTask(params: {
    user: AuthUser;
    sessionId: string;
    request: string;
    kind: TaskKind;
    parentTaskId?: string;
    specialist?: TaskRecord['specialist'];
    capability?: string;
    artifactId?: string;
    callId?: string;
    supersedes?: string;
    abortController?: AbortController;
  }): TaskRecord {
    this.pruneExpired();
    const principalKey = this.principalOf(params.user);
    const ts = this.now();
    const taskId = `task_${crypto.randomUUID().slice(0, 10)}`;
    const record: TaskRecord = {
      taskId,
      parentTaskId: params.parentTaskId,
      principalKey,
      sessionId: params.sessionId,
      request: params.request,
      specialist: params.specialist,
      capability: params.capability,
      kind: params.kind,
      status: 'queued',
      createdAt: ts,
      updatedAt: ts,
      artifactId: params.artifactId,
      callId: params.callId,
      supersedes: params.supersedes,
      abortController: params.abortController ?? new AbortController(),
    };

    this.tasksById.set(taskId, record);
    const list = this.taskIdsByPrincipal.get(principalKey) || [];
    list.push(taskId);
    if (list.length > 60) {
      const removedId = list.shift();
      if (removedId) this.tasksById.delete(removedId);
    }
    this.taskIdsByPrincipal.set(principalKey, list);
    return record;
  }

  getTask(user: AuthUser, taskId: string): TaskRecord | null {
    this.pruneExpired();
    const rec = this.tasksById.get(taskId);
    if (!rec) return null;
    if (rec.principalKey !== this.principalOf(user)) return null;
    return rec;
  }

  getTaskByIdUnsafe(taskId: string): TaskRecord | null {
    this.pruneExpired();
    return this.tasksById.get(taskId) || null;
  }

  listTasksForUser(user: AuthUser, opts?: { activeOnly?: boolean; limit?: number }): TaskRecord[] {
    this.pruneExpired();
    const principalKey = this.principalOf(user);
    const ids = this.taskIdsByPrincipal.get(principalKey) || [];
    const results: TaskRecord[] = [];
    for (let i = ids.length - 1; i >= 0; i -= 1) {
      const rec = this.tasksById.get(ids[i]!);
      if (!rec) continue;
      if (opts?.activeOnly && TERMINAL_STATUSES.has(rec.status)) continue;
      results.push(rec);
      if (opts?.limit && results.length >= opts.limit) break;
    }
    return results;
  }

  getLatestActiveTask(user: AuthUser): TaskRecord | null {
    const active = this.listTasksForUser(user, { activeOnly: true });
    // Prefer top-level tasks over child subtasks
    return active.find((t) => !t.parentTaskId) || active[0] || null;
  }

  getLatestTask(user: AuthUser): TaskRecord | null {
    const all = this.listTasksForUser(user, { limit: 10 });
    return all.find((t) => !t.parentTaskId) || all[0] || null;
  }

  updateTask(
    taskId: string,
    patch: Partial<Omit<TaskRecord, 'taskId' | 'principalKey' | 'createdAt'>>
  ): TaskRecord | null {
    const rec = this.tasksById.get(taskId);
    if (!rec) return null;
    Object.assign(rec, patch, { updatedAt: this.now() });
    if (patch.status && TERMINAL_STATUSES.has(patch.status) && !rec.completedAt) {
      rec.completedAt = rec.updatedAt;
    }
    return rec;
  }

  cancelTask(user: AuthUser, taskId?: string): { cancelled: TaskRecord[]; notFound: boolean } {
    const target = taskId
      ? this.getTask(user, taskId)
      : this.getLatestActiveTask(user);
    if (!target) {
      return { cancelled: [], notFound: true };
    }

    const cancelled: TaskRecord[] = [];
    const cancelOne = (rec: TaskRecord) => {
      if (TERMINAL_STATUSES.has(rec.status)) return;
      try {
        rec.abortController?.abort(new Error('Task cancelled by user'));
      } catch {
        // Ignore abort listener errors
      }
      rec.status = 'cancelled';
      rec.updatedAt = this.now();
      rec.completedAt = rec.updatedAt;
      rec.spokenBrief = 'Cancelled that task.';
      rec.pendingChainTasks = undefined;
      cancelled.push(rec);
    };

    cancelOne(target);
    if (Array.isArray(target.subtaskIds)) {
      for (const childId of target.subtaskIds) {
        const child = this.tasksById.get(childId);
        if (child && child.principalKey === target.principalKey) {
          cancelOne(child);
        }
      }
    }

    return { cancelled, notFound: false };
  }

  findAwaitingDeviceTask(params: {
    principalKey: string;
    intentId?: string;
    sendTicket?: string;
    policyTicket?: string;
  }): TaskRecord | null {
    this.pruneExpired();
    const ids = this.taskIdsByPrincipal.get(params.principalKey) || [];
    for (let i = ids.length - 1; i >= 0; i -= 1) {
      const rec = this.tasksById.get(ids[i]!);
      if (!rec || rec.status !== 'awaiting_device') continue;
      if (params.intentId && rec.pendingIntentIds?.includes(params.intentId)) {
        return rec;
      }
      if (params.sendTicket && rec.pendingSendTicket === params.sendTicket) {
        return rec;
      }
      if (params.policyTicket && rec.pendingPolicyTicket === params.policyTicket) {
        return rec;
      }
    }
    // Fallback: latest awaiting_device task for same principal when ticket wasn't recorded
    for (let i = ids.length - 1; i >= 0; i -= 1) {
      const rec = this.tasksById.get(ids[i]!);
      if (rec && rec.status === 'awaiting_device' && !rec.parentTaskId) {
        return rec;
      }
    }
    return null;
  }

  pruneExpired(): void {
    const cutoff = this.now() - this.ttlMs;
    for (const [id, rec] of this.tasksById.entries()) {
      if (rec.updatedAt < cutoff && TERMINAL_STATUSES.has(rec.status)) {
        this.tasksById.delete(id);
        const list = this.taskIdsByPrincipal.get(rec.principalKey);
        if (list) {
          const idx = list.indexOf(id);
          if (idx >= 0) list.splice(idx, 1);
          if (list.length === 0) this.taskIdsByPrincipal.delete(rec.principalKey);
        }
      }
    }
  }
}
