import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getMachineVaultDir } from './vault-store.js';

export const DEFAULT_MACHINE_CHAT_DAG_DIR = path.join(os.homedir(), '.iwallet', 'chat-dag');

export interface MachineChatDagFile {
  format: 'iwallet-local-chat-dag-v1';
  roomKey: string;
  updatedAt: string;
  chat_dag_nodes: Array<Record<string, any>>;
  chat_dag_edges: Array<Record<string, any>>;
  chat_ingest_queue: Array<Record<string, any>>;
  chat_search_index: Array<Record<string, any>>;
  syncMeta: Record<string, any> | null;
}

export function getMachineChatDagDir(vaultDirOverride?: string, chatDagDirOverride?: string): string {
  const explicit = (chatDagDirOverride || process.env.IWALLET_MACHINE_CHAT_DAG_DIR || '').trim();
  if (explicit) return path.resolve(explicit);
  if (vaultDirOverride && vaultDirOverride.trim()) {
    const resolvedVault = getMachineVaultDir(vaultDirOverride);
    return path.basename(resolvedVault) === 'zk-keys'
      ? path.join(path.dirname(resolvedVault), 'chat-dag')
      : path.join(resolvedVault, 'chat-dag');
  }
  return DEFAULT_MACHINE_CHAT_DAG_DIR;
}

function ensureChatDagDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    // Non-POSIX filesystems may ignore chmod
  }
}

function normalizeRoomKey(raw?: string | null): string {
  return String(raw || '').trim().toLowerCase();
}

function getRoomFilePath(roomKey: string, dir: string): string {
  const hash = crypto.createHash('sha256').update(roomKey, 'utf8').digest('hex').slice(0, 32);
  return path.join(dir, `room_${hash}.json`);
}

export function loadMachineChatDagSnapshot(
  roomKeyRaw: string,
  vaultDirOverride?: string,
  chatDagDirOverride?: string
): { found: boolean; chatDagDir: string; snapshot: MachineChatDagFile | null } {
  const roomKey = normalizeRoomKey(roomKeyRaw);
  const chatDagDir = getMachineChatDagDir(vaultDirOverride, chatDagDirOverride);
  if (!roomKey) {
    return { found: false, chatDagDir, snapshot: null };
  }
  const filePath = getRoomFilePath(roomKey, chatDagDir);
  if (!fs.existsSync(filePath)) {
    return { found: false, chatDagDir, snapshot: null };
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as MachineChatDagFile;
    if (!parsed || typeof parsed !== 'object' || parsed.roomKey !== roomKey) {
      return { found: false, chatDagDir, snapshot: null };
    }
    return {
      found: true,
      chatDagDir,
      snapshot: {
        format: 'iwallet-local-chat-dag-v1',
        roomKey,
        updatedAt: parsed.updatedAt || new Date().toISOString(),
        chat_dag_nodes: Array.isArray(parsed.chat_dag_nodes) ? parsed.chat_dag_nodes : [],
        chat_dag_edges: Array.isArray(parsed.chat_dag_edges) ? parsed.chat_dag_edges : [],
        chat_ingest_queue: Array.isArray(parsed.chat_ingest_queue) ? parsed.chat_ingest_queue : [],
        chat_search_index: Array.isArray(parsed.chat_search_index) ? parsed.chat_search_index : [],
        syncMeta: parsed.syncMeta && typeof parsed.syncMeta === 'object' ? parsed.syncMeta : null,
      },
    };
  } catch {
    return { found: false, chatDagDir, snapshot: null };
  }
}

export function deleteMachineChatDagSnapshot(
  roomKeyRaw: string,
  vaultDirOverride?: string,
  chatDagDirOverride?: string
): { deleted: boolean; chatDagDir: string } {
  const roomKey = normalizeRoomKey(roomKeyRaw);
  const chatDagDir = getMachineChatDagDir(vaultDirOverride, chatDagDirOverride);
  if (!roomKey) return { deleted: false, chatDagDir };
  const filePath = getRoomFilePath(roomKey, chatDagDir);
  if (!fs.existsSync(filePath)) return { deleted: false, chatDagDir };
  try {
    fs.unlinkSync(filePath);
    return { deleted: true, chatDagDir };
  } catch {
    return { deleted: false, chatDagDir };
  }
}

export function upsertMachineChatDagSnapshot(
  input: {
    roomKey: string;
    nodes?: Array<Record<string, any>>;
    edges?: Array<Record<string, any>>;
    queue?: Array<Record<string, any>>;
    searchDocs?: Array<Record<string, any>>;
    syncMeta?: Record<string, any> | null;
    /** When true, replaces the stored snapshot instead of unioning stale existing nodes. */
    replace?: boolean;
  },
  vaultDirOverride?: string,
  chatDagDirOverride?: string
): {
  chatDagDir: string;
  filePath: string;
  nodeCount: number;
  edgeCount: number;
  searchDocCount: number;
} {
  const roomKey = normalizeRoomKey(input.roomKey);
  if (!roomKey) {
    throw new Error('INVALID_ROOM_KEY: Missing roomKey for local Chat DAG snapshot.');
  }

  const chatDagDir = getMachineChatDagDir(vaultDirOverride, chatDagDirOverride);
  ensureChatDagDir(chatDagDir);

  const existing = input.replace
    ? null
    : loadMachineChatDagSnapshot(roomKey, vaultDirOverride, chatDagDirOverride).snapshot;

  const nodesById = new Map<string, Record<string, any>>();
  for (const n of existing?.chat_dag_nodes || []) {
    if (n?.nodeId) nodesById.set(String(n.nodeId), n);
  }
  for (const n of input.nodes || []) {
    if (!n?.nodeId) continue;
    const prev = nodesById.get(String(n.nodeId));
    nodesById.set(
      String(n.nodeId),
      prev
        ? {
            ...prev,
            ...n,
            payload: { ...(prev.payload || {}), ...(n.payload || {}) },
          }
        : n
    );
  }

  const edgesByKey = new Map<string, Record<string, any>>();
  for (const e of [...(existing?.chat_dag_edges || []), ...(input.edges || [])]) {
    if (!e?.parentId || !e?.childId) continue;
    const ek = `${e.parentId}::${e.childId}::${e.edgeKind || 'follows'}`;
    edgesByKey.set(ek, e);
  }

  const docsByNodeId = new Map<string, Record<string, any>>();
  for (const d of [...(existing?.chat_search_index || []), ...(input.searchDocs || [])]) {
    if (!d?.nodeId) continue;
    docsByNodeId.set(String(d.nodeId), d);
  }

  const mergedNodes = Array.from(nodesById.values()).sort((a, b) => {
    const cDiff = Number(a.lamportClock || 0) - Number(b.lamportClock || 0);
    if (cDiff !== 0) return cDiff;
    return Number(a.createdAtMs || 0) - Number(b.createdAtMs || 0);
  });

  const prevMeta = existing?.syncMeta || {};
  const nextMeta = input.syncMeta || {};
  const syncedSegs = Array.from(
    new Set([
      ...(Array.isArray(prevMeta.syncedSegmentIds) ? prevMeta.syncedSegmentIds : []),
      ...(Array.isArray(nextMeta.syncedSegmentIds) ? nextMeta.syncedSegmentIds : []),
    ])
  ).slice(-500);

  const mergedMeta = {
    ...prevMeta,
    ...nextMeta,
    roomKey,
    maxLamportClock: Math.max(
      Number(prevMeta.maxLamportClock || 0),
      Number(nextMeta.maxLamportClock || 0)
    ),
    lastMemWalCursor: nextMeta.lastMemWalCursor || prevMeta.lastMemWalCursor || null,
    syncedSegmentIds: syncedSegs,
  };

  const record: MachineChatDagFile = {
    format: 'iwallet-local-chat-dag-v1',
    roomKey,
    updatedAt: new Date().toISOString(),
    chat_dag_nodes: mergedNodes,
    chat_dag_edges: Array.from(edgesByKey.values()),
    chat_ingest_queue: Array.isArray(input.queue) ? input.queue : existing?.chat_ingest_queue || [],
    chat_search_index: Array.from(docsByNodeId.values()),
    syncMeta: mergedMeta,
  };

  const filePath = getRoomFilePath(roomKey, chatDagDir);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(record, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  });
  try {
    fs.chmodSync(tmpPath, 0o600);
  } catch {
    // ignore on non-POSIX
  }
  fs.renameSync(tmpPath, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // ignore on non-POSIX
  }

  return {
    chatDagDir,
    filePath,
    nodeCount: record.chat_dag_nodes.length,
    edgeCount: record.chat_dag_edges.length,
    searchDocCount: record.chat_search_index.length,
  };
}
