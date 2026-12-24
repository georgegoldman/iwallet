'use client';

import type { DirectZkSecretExportFile } from './zkBackupCodec';

export const DEFAULT_LOCAL_SIGNER_URL = (
  process.env.NEXT_PUBLIC_LOCAL_SIGNER_URL || 'http://127.0.0.1:4789'
).replace(/\/+$/, '');

export interface LocalMachineSignerStatus {
  reachable: boolean;
  hasMatchingKey: boolean;
  matchedCommitment: string | null;
  vaultDir: string | null;
  keyCount: number;
  storedCommitments: string[];
}

export interface LocalSignerProofResult {
  intentToken: string;
  nonceHex: string;
  proofBytesHex: string;
  publicInputsBytesHex: string;
  source: 'machine-vault';
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      cache: 'no-store',
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Probes the machine-local loopback ZK signer (`127.0.0.1:4789`) with a short timeout.
 * Silently returns `{ reachable: false, ... }` on mobile devices or desktops not running the signer.
 */
export async function probeLocalMachineSigner(
  identityHashHex?: string | null,
  signerUrl: string = DEFAULT_LOCAL_SIGNER_URL
): Promise<LocalMachineSignerStatus> {
  const empty: LocalMachineSignerStatus = {
    reachable: false,
    hasMatchingKey: false,
    matchedCommitment: null,
    vaultDir: null,
    keyCount: 0,
    storedCommitments: [],
  };
  if (typeof window === 'undefined' || typeof fetch !== 'function') {
    return empty;
  }

  const qs =
    identityHashHex && identityHashHex.trim()
      ? `?identityHashHex=${encodeURIComponent(identityHashHex.trim())}`
      : '';

  try {
    const res = await fetchWithTimeout(`${signerUrl}/keys/status${qs}`, { method: 'GET' }, 850);
    if (!res.ok) return empty;
    const data = (await res.json()) as Record<string, any>;
    if (!data?.ok) return empty;
    const storedCommitments = Array.isArray(data.storedCommitments)
      ? data.storedCommitments.map((c: unknown) => String(c).toLowerCase())
      : [];
    return {
      reachable: true,
      hasMatchingKey: Boolean(data.available),
      matchedCommitment:
        typeof data.matchedCommitment === 'string' ? data.matchedCommitment.toLowerCase() : null,
      vaultDir: typeof data.vaultDir === 'string' ? data.vaultDir : null,
      keyCount: Number(data.keyCount ?? storedCommitments.length),
      storedCommitments,
    };
  } catch {
    return empty;
  }
}

/**
 * Best-effort mirrors a verified ZK secret to the machine-local vault (`~/.iwallet/zk-keys/`).
 * Returns `{ stored: true, vaultDir }` if the local signer is running, or `{ stored: false }` otherwise.
 */
export async function storeSecretInLocalMachineSigner(
  secret: DirectZkSecretExportFile,
  signerUrl: string = DEFAULT_LOCAL_SIGNER_URL
): Promise<{ stored: boolean; vaultDir: string | null }> {
  if (typeof window === 'undefined' || typeof fetch !== 'function') {
    return { stored: false, vaultDir: null };
  }
  try {
    const res = await fetchWithTimeout(
      `${signerUrl}/keys/store`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret }),
      },
      3000
    );
    if (!res.ok) return { stored: false, vaultDir: null };
    const data = (await res.json()) as Record<string, any>;
    return {
      stored: Boolean(data?.ok),
      vaultDir: typeof data?.vaultDir === 'string' ? data.vaultDir : null,
    };
  } catch {
    return { stored: false, vaultDir: null };
  }
}

/**
 * Explicitly exports a machine-stored ZK secret (e.g., so a desktop user can move it to mobile).
 */
export async function exportSecretFromLocalMachineSigner(
  identityHashHex: string,
  signerUrl: string = DEFAULT_LOCAL_SIGNER_URL
): Promise<DirectZkSecretExportFile | null> {
  if (typeof window === 'undefined' || typeof fetch !== 'function' || !identityHashHex.trim()) {
    return null;
  }
  try {
    const res = await fetchWithTimeout(
      `${signerUrl}/keys/export`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identityHashHex: identityHashHex.trim() }),
      },
      3000
    );
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, any>;
    if (!data?.ok || !data?.secret) return null;
    return data.secret as DirectZkSecretExportFile;
  } catch {
    return null;
  }
}

/**
 * Requests a BN254 Groth16 proof directly from the machine-local signer (`127.0.0.1:4789/prove`)
 * so raw `zk_secret` / `salt` never leave `~/.iwallet/zk-keys/` on disk.
 */
export async function proveIntentWithLocalMachineSigner(
  intent: {
    intentToken: string;
    identityHashHex: string;
    nonceHex: string;
    amountBase: string;
    recipient: string;
    intentHashHex: string;
    intentCoinKey?: string | null;
  },
  signerUrl: string = DEFAULT_LOCAL_SIGNER_URL
): Promise<LocalSignerProofResult> {
  const res = await fetchWithTimeout(
    `${signerUrl}/prove`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ intent }),
    },
    30_000
  );
  const data = (await res.json().catch(() => ({}))) as Record<string, any>;
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || `Local machine signer failed (HTTP ${res.status}).`);
  }
  return {
    intentToken: String(data.intentToken),
    nonceHex: String(data.nonceHex),
    proofBytesHex: String(data.proofBytesHex),
    publicInputsBytesHex: String(data.publicInputsBytesHex),
    source: 'machine-vault',
  };
}

export interface LocalMachineChatDagSnapshot {
  roomKey: string;
  chat_dag_nodes: Array<Record<string, any>>;
  chat_dag_edges: Array<Record<string, any>>;
  chat_ingest_queue: Array<Record<string, any>>;
  chat_search_index: Array<Record<string, any>>;
  syncMeta: Record<string, any> | null;
}

/**
 * Best-effort reads `~/.iwallet/chat-dag/` from the local machine daemon (`127.0.0.1:4789`).
 * Silently returns `null` when the daemon is not running (e.g. mobile or web-only device).
 */
export async function loadChatDagFromLocalMachineDaemon(
  roomKey: string,
  signerUrl: string = DEFAULT_LOCAL_SIGNER_URL
): Promise<LocalMachineChatDagSnapshot | null> {
  if (typeof window === 'undefined' || typeof fetch !== 'function' || !roomKey.trim()) {
    return null;
  }
  try {
    const res = await fetchWithTimeout(
      `${signerUrl}/chat-dag/snapshot?roomKey=${encodeURIComponent(roomKey.trim().toLowerCase())}`,
      { method: 'GET' },
      950
    );
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, any>;
    if (!data?.ok || !data?.found || !data?.snapshot) return null;
    return data.snapshot as LocalMachineChatDagSnapshot;
  } catch {
    return null;
  }
}

/**
 * Best-effort mirrors local IndexedDB `chat_dag_nodes`, `chat_dag_edges`, and `chat_search_index`
 * into `~/.iwallet/chat-dag/` when the local machine daemon (`127.0.0.1:4789`) is running.
 */
export async function mirrorChatDagToLocalMachineDaemon(
  snapshot: {
    roomKey: string;
    nodes: Array<Record<string, any>>;
    edges: Array<Record<string, any>>;
    searchDocs?: Array<Record<string, any>>;
    syncMeta?: Record<string, any> | null;
    replace?: boolean;
  },
  signerUrl: string = DEFAULT_LOCAL_SIGNER_URL
): Promise<boolean> {
  if (typeof window === 'undefined' || typeof fetch !== 'function' || !snapshot.roomKey.trim()) {
    return false;
  }
  try {
    const res = await fetchWithTimeout(
      `${signerUrl}/chat-dag/upsert`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(snapshot),
      },
      3500
    );
    if (!res.ok) return false;
    const data = (await res.json()) as Record<string, any>;
    return Boolean(data?.ok);
  } catch {
    return false;
  }
}

export async function deleteChatDagFromLocalMachineDaemon(
  roomKey: string,
  signerUrl: string = DEFAULT_LOCAL_SIGNER_URL
): Promise<boolean> {
  if (typeof window === 'undefined' || typeof fetch !== 'function' || !roomKey.trim()) {
    return false;
  }
  try {
    const res = await fetchWithTimeout(
      `${signerUrl}/chat-dag/delete`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomKey: roomKey.trim().toLowerCase() }),
      },
      2500
    );
    if (!res.ok) return false;
    const data = (await res.json()) as Record<string, any>;
    return Boolean(data?.ok);
  } catch {
    return false;
  }
}
