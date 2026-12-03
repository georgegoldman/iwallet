'use client';

import { backendFetch } from './backendFetch';
import { getBackendBaseUrl } from './googleAuth';
import type { ChatDagPortableSegment } from './localChatDagStore';

export interface MemWalPushResponse {
  ok: boolean;
  accountId?: string;
  namespace?: string;
  acceptedSegments?: Array<{
    segmentId: string;
    jobId: string;
    status: string;
  }>;
}

export interface MemWalPullResponse {
  ok: boolean;
  provisioned: boolean;
  accountId: string | null;
  namespace: string | null;
  segments: ChatDagPortableSegment[];
  nextCursor: string | null;
}

export async function pushChatDagSegmentsToMemWal(params: {
  segments: ChatDagPortableSegment[];
  keepalive?: boolean;
}): Promise<MemWalPushResponse | null> {
  if (!params.segments || params.segments.length === 0) {
    return { ok: true, acceptedSegments: [] };
  }
  try {
    const res = await backendFetch(`${getBackendBaseUrl()}/api/chat/memwal/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ segments: params.segments }),
      ...(params.keepalive ? { keepalive: true } : {}),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as MemWalPushResponse;
    return data?.ok ? data : null;
  } catch {
    return null;
  }
}

export async function pullChatDagSegmentsFromMemWal(params: {
  cursor?: string | null;
  knownSegmentIds?: string[];
  signal?: AbortSignal;
}): Promise<MemWalPullResponse | null> {
  try {
    const res = await backendFetch(`${getBackendBaseUrl()}/api/chat/memwal/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cursor: params.cursor || null,
        knownSegmentIds: (params.knownSegmentIds || []).slice(-500),
      }),
      cache: 'no-store',
      signal: params.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as MemWalPullResponse;
    return data?.ok ? data : null;
  } catch {
    return null;
  }
}
