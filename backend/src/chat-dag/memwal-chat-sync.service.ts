import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { Injectable } from '@nestjs/common';
import { MemWal, MemWalMock } from '@mysten-incubation/memwal';
import { EncryptedObject, SealClient, SessionKey } from '@mysten/seal';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { Transaction } from '@mysten/sui/transactions';
import { normalizeSuiAddress } from '@mysten/sui/utils';
import {
  buildUserSponsoredTransaction,
  gasStationClient,
  submitUserSponsoredTransaction,
} from '../gas-station/gas-station.service.js';
import { sb } from '../supabase.js';
import { isEphemeralWatcherMemoryEntry } from '../shared/alert-delivery.engine.js';
import {
  getUserRecordByAddressOrEmail,
  saveUserRecordToDb,
  type UserRecord,
} from '../user_data.js';

export const DEFAULT_MEMWAL_TESTNET_SERVER_URL = 'https://relayer-testnet.memory.walrus.xyz';
export const DEFAULT_MEMWAL_CHAT_NAMESPACE = 'iwallet-chat-dag-v1';
export const DURABLE_SYNC_NODE_KIND = 'sync_segment';
const SUI_CLOCK_OBJECT_ID = '0x0000000000000000000000000000000000000000000000000000000000000006';
const ENVELOPE_HEADER_PREFIX = 'IWALLET_CHAT_DAG_SEGMENT_V1';
const SPONSORED_ACCOUNT_GAS_BUDGET_MIST = 25_000_000n; // 0.025 SUI max budget (actual ~0.003 SUI)
const DURABLE_CURSOR_PREFIX = 'db:';
const DURABLE_BEFORE_CURSOR_PREFIX = 'db_before:';
const DURABLE_CURSOR_OVERLAP_MS = 5_000;
const DEFAULT_DURABLE_PULL_PAGE_LIMIT = 60;
const MEMWAL_RATE_LIMIT_COOLDOWN_MS = 90_000;
const MEMWAL_LEGACY_PULL_TIMEOUT_MS = 4_000;

const TESTNET_SEAL_SERVERS = [
  {
    objectId: '0x73d05d62c18d9374e3ea529e8e0ed6161da1a141a94d3f76ae3fe4e99356db75',
    weight: 1,
  },
  {
    objectId: '0xf5d14a81a982144ae441cd7d64b09027f116a468bd36e7eca494f750591623c8',
    weight: 1,
  },
];

const MAINNET_SEAL_SERVERS = [
  {
    objectId: '0x145540d931f182fef76467dd8074c9839aea126852d90d18e1556fcbbd1208b6',
    weight: 1,
  },
  {
    objectId: '0xe0eb52eba9261b96e895bbb4deca10dcd64fbc626a1133017adcd5131353fd10',
    weight: 1,
  },
];

export interface PortableChatDagSegment {
  segmentId: string;
  roomKey: string;
  minClock: number;
  maxClock: number;
  createdAtMs: number;
  nodes: Array<Record<string, any>>;
  edges: Array<Record<string, any>>;
}

export interface StoredUserMemWalAccount {
  version: 1;
  serverUrl: string;
  network: 'testnet' | 'mainnet';
  packageId: string;
  registryId: string;
  accountId: string;
  ownerAddress: string;
  delegatePublicKeyHex: string;
  namespace: string;
  encryptedSeeds: string;
  provisionedAt: string;
  createTxDigest?: string;
  delegateTxDigest?: string;
}

interface DecryptedMemWalSeeds {
  ownerSeedHex: string;
  delegateSeedHex: string;
  payloadKeyHex: string;
}

interface RelayerDeploymentConfig {
  packageId: string;
  registryId: string;
  network: 'testnet' | 'mainnet';
  suiGrpcUrl?: string;
  suiRpcUrl?: string;
}

interface EphemeralStagedSegment {
  segment: PortableChatDagSegment;
  stagedAtMs: number;
  jobId?: string;
}

export interface DurableSyncSegmentRecord {
  segmentId: string;
  targetRoomKey: string;
  /** Base `room_key` under which this durable segment row was stored (supports account-wide alias unification). */
  sourceRoomKey?: string;
  minClock: number;
  maxClock: number;
  createdAtMs: number;
  nodeCount: number;
  serverSeq: number;
  encryptedEnvelope: string;
}

export interface DurableSyncSegmentStore {
  upsertSegments(params: {
    baseRoomKey: string;
    userAddress?: string | null;
    userGmail?: string | null;
    segments: ReadonlyArray<DurableSyncSegmentRecord>;
  }): Promise<void>;
  listSegments(params: {
    baseRoomKey: string;
    aliasRoomKeys?: ReadonlyArray<string>;
    sinceServerSeq: number;
    beforeServerSeq?: number;
    order?: 'asc' | 'desc';
    limit: number;
    includeInventory?: boolean;
  }): Promise<{
    rows: DurableSyncSegmentRecord[];
    durableSegmentIds: string[];
    hasMore: boolean;
  }>;
}

export interface MemWalChatSyncTestDeps {
  createMemWalClient?: (params: {
    roomKey: string;
    namespace: string;
    account: StoredUserMemWalAccount;
    seeds: DecryptedMemWalSeeds;
  }) => any;
  provisionAccount?: (params: {
    roomKey: string;
    serverUrl: string;
    namespace: string;
  }) => Promise<{ account: StoredUserMemWalAccount; seeds: DecryptedMemWalSeeds }>;
  loadStoredAccount?: (roomKey: string) => Promise<StoredUserMemWalAccount | null>;
  saveStoredAccount?: (roomKey: string, account: StoredUserMemWalAccount) => Promise<void>;
  durableStore?: DurableSyncSegmentStore;
  disableDurableStore?: boolean;
}

const EPHEMERAL_STAGING_TTL_MS = 30 * 60 * 1000;
const MAX_EPHEMERAL_SEGMENTS_PER_ROOM = 128;

export function extractBaseRoomKey(roomKey?: string | null): string {
  const clean = String(roomKey || '').trim().toLowerCase();
  const idx = clean.indexOf('::thread::');
  return idx >= 0 ? clean.slice(0, idx) : clean;
}

/**
 * Canonicalizes a segment's thread roomKey so it ALWAYS stays scoped to `baseRoomKey`
 * (either `baseRoomKey` for the main thread or `${baseRoomKey}::thread::<threadId>`),
 * even if the client initially prefixed a thread with an un-canonicalized alias (e.g. vaultId or gmail).
 */
export function resolveScopedSegmentRoomKey(
  baseRoomKey: string,
  candidateRoomKey?: string | null
): string {
  const cleanBase = extractBaseRoomKey(baseRoomKey);
  if (!cleanBase) return '';
  const raw = String(candidateRoomKey || '').trim();
  const markerIdx = raw.lastIndexOf('::thread::');
  if (markerIdx >= 0) {
    const suffix = raw.slice(markerIdx + '::thread::'.length).trim().toLowerCase();
    if (/^[a-z0-9_-]{2,64}$/.test(suffix) && suffix !== 'main') {
      return `${cleanBase}::thread::${suffix}`;
    }
  }
  return cleanBase;
}

function buildDurableSegmentNodeId(baseRoomKey: string, segmentId: string): string {
  const roomDigest = crypto.createHash('sha256').update(baseRoomKey, 'utf8').digest('hex').slice(0, 16);
  return `syncseg:${roomDigest}:${segmentId}`;
}

function parseDurableCursorSeq(cursor?: string | null): number {
  const raw = String(cursor || '').trim();
  if (!raw.startsWith(DURABLE_CURSOR_PREFIX)) return 0;
  const num = Number(raw.slice(DURABLE_CURSOR_PREFIX.length));
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
}

function parseDurableBeforeCursorSeq(cursor?: string | null): number {
  const raw = String(cursor || '').trim();
  if (!raw.startsWith(DURABLE_BEFORE_CURSOR_PREFIX)) return 0;
  const num = Number(raw.slice(DURABLE_BEFORE_CURSOR_PREFIX.length));
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
}

function formatDurableCursor(serverSeq: number): string {
  return `${DURABLE_CURSOR_PREFIX}${Math.max(1, Math.floor(serverSeq))}`;
}

function formatDurableBeforeCursor(serverSeq: number): string {
  return `${DURABLE_BEFORE_CURSOR_PREFIX}${Math.max(1, Math.floor(serverSeq))}`;
}

function mergeDedupNodePayload(
  a: Record<string, any>,
  b: Record<string, any>
): Record<string, any> {
  const merged: Record<string, any> = { ...(a || {}), ...(b || {}) };
  for (const key of ['receipts', 'charts', 'steps', 'a2uiSurfaces'] as const) {
    const arrA = Array.isArray(a?.[key]) ? a[key] : [];
    const arrB = Array.isArray(b?.[key]) ? b[key] : [];
    if (arrA.length > 0 || arrB.length > 0) {
      merged[key] = arrB.length >= arrA.length ? arrB : arrA;
    }
  }
  if (a?.nftArtStudio && !b?.nftArtStudio) merged.nftArtStudio = a.nftArtStudio;
  if (a?.workerTrace && !b?.workerTrace) merged.workerTrace = a.workerTrace;
  return merged;
}

function deduplicateSegmentsNodes(
  segments: ReadonlyArray<PortableChatDagSegment>
): PortableChatDagSegment[] {
  if (segments.length <= 1) return [...segments];

  // First pass: merge duplicate nodeIds across segments in this page response so each node
  // carries its earliest authentic createdAtMs and richest payload/text.
  const canonicalNodeByKey = new Map<string, Record<string, any>>();
  for (const seg of segments) {
    for (const node of seg.nodes || []) {
      const nodeId = typeof node?.nodeId === 'string' ? node.nodeId : '';
      if (!nodeId) continue;
      const key = `${seg.roomKey}::${nodeId}`;
      const existing = canonicalNodeByKey.get(key);
      if (!existing) {
        canonicalNodeByKey.set(key, node);
        continue;
      }
      const exMs = Number(existing.createdAtMs || 0);
      const inMs = Number(node.createdAtMs || 0);
      const bestMs =
        exMs > 0 && inMs > 0 ? Math.min(exMs, inMs) : Math.max(exMs, inMs);
      const exText = String(existing.contentText || '');
      const inText = String(node.contentText || '');
      const bestText =
        inText && (!exText || exText.startsWith('[') || inText.length > exText.length)
          ? inText
          : exText;
      const bestDisplayTs = existing.displayTimestamp || node.displayTimestamp || null;
      canonicalNodeByKey.set(key, {
        ...existing,
        ...node,
        createdAtMs: bestMs,
        contentText: bestText,
        displayTimestamp: bestDisplayTs,
        payload: mergeDedupNodePayload(existing.payload || {}, node.payload || {}),
      });
    }
  }

  // Second pass: emit each unique nodeId and edge AT MOST ONCE across the response.
  const emittedNodes = new Set<string>();
  const emittedEdges = new Set<string>();
  const compacted: PortableChatDagSegment[] = [];
  for (const seg of segments) {
    const nextNodes: Array<Record<string, any>> = [];
    for (const node of seg.nodes || []) {
      const nodeId = typeof node?.nodeId === 'string' ? node.nodeId : '';
      if (!nodeId) continue;
      const key = `${seg.roomKey}::${nodeId}`;
      if (emittedNodes.has(key)) continue;
      emittedNodes.add(key);
      nextNodes.push(canonicalNodeByKey.get(key) || node);
    }
    const nextEdges: Array<Record<string, any>> = [];
    for (const edge of seg.edges || []) {
      if (!edge?.parentId || !edge?.childId) continue;
      const eKey = `${seg.roomKey}::${edge.parentId}::${edge.childId}::${edge.edgeKind || 'follows'}`;
      if (emittedEdges.has(eKey)) continue;
      emittedEdges.add(eKey);
      nextEdges.push(edge);
    }
    if (nextNodes.length > 0 || nextEdges.length > 0) {
      compacted.push({
        ...seg,
        nodes: nextNodes,
        edges: nextEdges,
      });
    }
  }
  return compacted;
}

function createInMemoryDurableSegmentStore(): DurableSyncSegmentStore {
  const byRoom = new Map<string, Map<string, DurableSyncSegmentRecord>>();
  return {
    async upsertSegments(params) {
      const cleanBase = extractBaseRoomKey(params.baseRoomKey);
      let bucket = byRoom.get(cleanBase);
      if (!bucket) {
        bucket = new Map();
        byRoom.set(cleanBase, bucket);
      }
      for (const seg of params.segments) {
        bucket.set(seg.segmentId, { ...seg });
      }
    },
    async listSegments(params) {
      const cleanBase = extractBaseRoomKey(params.baseRoomKey);
      const roomKeys = Array.from(
        new Set(
          [cleanBase, ...(params.aliasRoomKeys || []).map((k) => extractBaseRoomKey(k))].filter(
            Boolean
          )
        )
      );
      const mergedBySegId = new Map<string, DurableSyncSegmentRecord>();
      for (const rk of roomKeys) {
        const bucket = byRoom.get(rk);
        if (!bucket) continue;
        for (const seg of bucket.values()) {
          if (!mergedBySegId.has(seg.segmentId) || rk === cleanBase) {
            mergedBySegId.set(seg.segmentId, { ...seg, sourceRoomKey: seg.sourceRoomKey || rk });
          }
        }
      }
      if (mergedBySegId.size === 0) {
        return { rows: [], durableSegmentIds: [], hasMore: false };
      }
      const all = Array.from(mergedBySegId.values()).sort((a, b) => a.serverSeq - b.serverSeq);
      const durableSegmentIds = all.map((r) => r.segmentId);

      if (params.order === 'desc') {
        const beforeSeq = Number(params.beforeServerSeq || 0);
        const descAll = [...all].reverse();
        const filtered = beforeSeq > 0 ? descAll.filter((r) => r.serverSeq < beforeSeq) : descAll;
        const sliced = filtered.slice(0, params.limit);
        return {
          rows: sliced,
          durableSegmentIds,
          hasMore: filtered.length > params.limit,
        };
      }

      const overlapSince =
        params.sinceServerSeq > 0 ? Math.max(0, params.sinceServerSeq - DURABLE_CURSOR_OVERLAP_MS) : 0;
      let filtered = overlapSince > 0 ? all.filter((r) => r.serverSeq >= overlapSince) : all;
      let sliced = filtered.slice(0, params.limit);
      let hasMore = filtered.length > params.limit;
      // Cursor stall guard: if >limit segments exist inside the 5s overlap window, strictly advance past sinceServerSeq
      if (
        hasMore &&
        params.sinceServerSeq > 0 &&
        sliced.length > 0 &&
        sliced[sliced.length - 1]!.serverSeq <= params.sinceServerSeq
      ) {
        filtered = all.filter((r) => r.serverSeq > params.sinceServerSeq);
        sliced = filtered.slice(0, params.limit);
        hasMore = filtered.length > params.limit;
      }
      return {
        rows: sliced,
        durableSegmentIds,
        hasMore,
      };
    },
  };
}

function createSupabaseDurableSegmentStore(): DurableSyncSegmentStore {
  const parseSupabaseRows = (
    cleanBase: string,
    bounded: ReadonlyArray<any>
  ): DurableSyncSegmentRecord[] => {
    const parsedRows: DurableSyncSegmentRecord[] = [];
    for (const r of bounded) {
      const p =
        r?.payload_json && typeof r.payload_json === 'object'
          ? (r.payload_json as Record<string, any>)
          : null;
      const segId =
        (typeof p?.segmentId === 'string' && p.segmentId.trim()) ||
        String(r?.content_hash || '').replace(/^sync_segment:/, '');
      const envelope = typeof p?.envelope === 'string' ? p.envelope : '';
      if (!segId || !envelope) continue;
      parsedRows.push({
        segmentId: segId,
        targetRoomKey: resolveScopedSegmentRoomKey(cleanBase, p?.targetRoomKey),
        sourceRoomKey: extractBaseRoomKey(r?.room_key) || cleanBase,
        minClock: Number(p?.minClock || 0),
        maxClock: Number(p?.maxClock || 0),
        createdAtMs: Number(r?.created_at_ms || Date.now()),
        nodeCount: Number(p?.nodeCount || 0),
        serverSeq: Number(r?.lamport_clock || 0),
        encryptedEnvelope: envelope,
      });
    }
    return parsedRows;
  };

  return {
    async upsertSegments(params) {
      const cleanBase = extractBaseRoomKey(params.baseRoomKey);
      if (!cleanBase || params.segments.length === 0) return;

      // Deduplicate by segmentId within the same upsert batch (Postgres rejects duplicate ON CONFLICT keys)
      const deduped = new Map<string, DurableSyncSegmentRecord>();
      for (const seg of params.segments) {
        if (!seg.segmentId) continue;
        deduped.set(seg.segmentId, seg);
      }
      if (deduped.size === 0) return;

      const nowIso = new Date().toISOString();
      const rows = Array.from(deduped.values()).map((seg) => ({
        node_id: buildDurableSegmentNodeId(cleanBase, seg.segmentId),
        room_key: cleanBase,
        user_address: params.userAddress ? params.userAddress.trim().toLowerCase() : null,
        user_gmail: params.userGmail ? params.userGmail.trim().toLowerCase() : null,
        vault_id: null,
        node_kind: DURABLE_SYNC_NODE_KIND,
        role: 'system',
        parent_ids: [],
        lamport_clock: Math.floor(seg.serverSeq),
        created_at_ms: Math.floor(seg.createdAtMs || Date.now()),
        display_timestamp: null,
        content_text: '',
        payload_json: {
          v: 1,
          segmentId: seg.segmentId,
          targetRoomKey: seg.targetRoomKey,
          minClock: seg.minClock,
          maxClock: seg.maxClock,
          nodeCount: seg.nodeCount,
          envelope: seg.encryptedEnvelope,
        },
        content_hash: `sync_segment:${seg.segmentId}`,
        source: 'sync_relay',
        session_id: null,
        updated_at: nowIso,
      }));

      const { error } = await sb
        .from('chat_dag_nodes')
        .upsert(rows, { onConflict: 'node_id' });
      if (error) {
        throw new Error(`Supabase durable sync segment upsert failed: ${error.message}`);
      }
    },

    async listSegments(params) {
      const cleanBase = extractBaseRoomKey(params.baseRoomKey);
      if (!cleanBase) {
        return { rows: [], durableSegmentIds: [], hasMore: false };
      }

      const roomKeys = Array.from(
        new Set(
          [cleanBase, ...(params.aliasRoomKeys || []).map((k) => extractBaseRoomKey(k))].filter(
            Boolean
          )
        )
      );
      const limit = Math.min(Math.max(Math.floor(params.limit || DEFAULT_DURABLE_PULL_PAGE_LIMIT), 1), 250);
      const isDesc = params.order === 'desc';
      const beforeSeq = Number(params.beforeServerSeq || 0);
      const overlapSince =
        !isDesc && params.sinceServerSeq > 0
          ? Math.max(0, params.sinceServerSeq - DURABLE_CURSOR_OVERLAP_MS)
          : 0;

      const buildPageQuery = (strictGtSince?: number) => {
        let q = sb
          .from('chat_dag_nodes')
          .select('room_key, lamport_clock, created_at_ms, payload_json, content_hash')
          .eq('node_kind', DURABLE_SYNC_NODE_KIND)
          .order('lamport_clock', { ascending: !isDesc })
          .limit(limit + 1);
        q = roomKeys.length > 1 ? q.in('room_key', roomKeys) : q.eq('room_key', cleanBase);
        if (isDesc) {
          if (beforeSeq > 0) q = q.lt('lamport_clock', beforeSeq);
        } else if (strictGtSince && strictGtSince > 0) {
          q = q.gt('lamport_clock', strictGtSince);
        } else if (overlapSince > 0) {
          q = q.gte('lamport_clock', overlapSince);
        }
        return q;
      };

      // ALWAYS fetch the complete content_hash inventory whenever includeInventory is requested
      // (including initial cursor=null pulls!) so reconciliation never sees a truncated subset.
      const inventoryQueryBase = params.includeInventory
        ? sb
            .from('chat_dag_nodes')
            .select('content_hash')
            .eq('node_kind', DURABLE_SYNC_NODE_KIND)
            .order('lamport_clock', { ascending: false })
            .limit(5000)
        : null;
      const inventoryPromise = inventoryQueryBase
        ? roomKeys.length > 1
          ? inventoryQueryBase.in('room_key', roomKeys)
          : inventoryQueryBase.eq('room_key', cleanBase)
        : null;

      const [rowsRes, invRes] = await Promise.all([buildPageQuery(), inventoryPromise]);
      if (rowsRes.error) {
        throw new Error(`Supabase durable sync segment query failed: ${rowsRes.error.message}`);
      }

      let rawRows = Array.isArray(rowsRes.data) ? rowsRes.data : [];
      let hasMore = rawRows.length > limit;
      let bounded = hasMore ? rawRows.slice(0, limit) : rawRows;
      let parsedRows = parseSupabaseRows(cleanBase, bounded);

      // Cursor stall guard: if >limit segments sit inside the 5s overlap window in forward ASC mode,
      // re-query strictly after `sinceServerSeq` so pagination always makes forward progress.
      if (
        !isDesc &&
        hasMore &&
        params.sinceServerSeq > 0 &&
        parsedRows.length > 0 &&
        parsedRows[parsedRows.length - 1]!.serverSeq <= params.sinceServerSeq
      ) {
        const strictRes = await buildPageQuery(params.sinceServerSeq);
        if (!strictRes.error && Array.isArray(strictRes.data)) {
          rawRows = strictRes.data;
          hasMore = rawRows.length > limit;
          bounded = hasMore ? rawRows.slice(0, limit) : rawRows;
          parsedRows = parseSupabaseRows(cleanBase, bounded);
        }
      }

      let durableSegmentIds: string[];
      if (invRes && !invRes.error && Array.isArray(invRes.data)) {
        durableSegmentIds = Array.from(
          new Set(
            invRes.data
              .map((r: any) => String(r?.content_hash || '').replace(/^sync_segment:/, '').trim())
              .filter(Boolean)
          )
        );
      } else if (!hasMore && params.sinceServerSeq === 0 && beforeSeq === 0) {
        durableSegmentIds = parsedRows.map((r) => r.segmentId);
      } else {
        durableSegmentIds = [];
      }

      return { rows: parsedRows, durableSegmentIds, hasMore };
    },
  };
}

function getMasterWrappingSecret(): string {
  const secret = (
    process.env.MEMWAL_VAULT_SECRET ||
    process.env.SUI_PRIVATE_KEY ||
    process.env.GAS_STATION_PRIVATE_KEY ||
    'iwallet-dev-memwal-secret'
  ).trim();
  return secret;
}

function deriveRoomWrappingKey(roomKey: string): Buffer {
  const ikm = Buffer.from(getMasterWrappingSecret(), 'utf8');
  const salt = Buffer.from('iwallet-memwal-account-wrap-v1', 'utf8');
  const info = Buffer.from(roomKey.trim().toLowerCase(), 'utf8');
  return Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, 32));
}

function aesGcmEncrypt(key32: Buffer, plaintext: Buffer, aad?: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key32, iv);
  if (aad) cipher.setAAD(Buffer.from(aad, 'utf8'));
  const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64url');
}

function aesGcmDecrypt(key32: Buffer, encoded: string, aad?: string): Buffer {
  const raw = Buffer.from(encoded, 'base64url');
  if (raw.length < 29) {
    throw new Error('Ciphertext envelope too short.');
  }
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const ciphertext = raw.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key32, iv);
  if (aad) decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export function encodeEncryptedDagSegmentEnvelope(
  segment: PortableChatDagSegment,
  payloadKeyHex: string,
  aadRoomKey?: string
): string {
  const key = Buffer.from(payloadKeyHex, 'hex');
  const baseRoom = extractBaseRoomKey(aadRoomKey || segment.roomKey);
  const normalizedSegment: PortableChatDagSegment = {
    ...segment,
    roomKey: resolveScopedSegmentRoomKey(baseRoom, segment.roomKey),
  };
  const jsonBytes = Buffer.from(JSON.stringify(normalizedSegment), 'utf8');
  const compressed = zlib.gzipSync(jsonBytes, { level: 6 });
  const encryptedPayload = aesGcmEncrypt(
    key,
    compressed,
    `${baseRoom}:${normalizedSegment.segmentId}`
  );
  return [
    `${ENVELOPE_HEADER_PREFIX} sid=${normalizedSegment.segmentId} clk=${normalizedSegment.minClock}-${normalizedSegment.maxClock} n=${normalizedSegment.nodes.length}`,
    `PAYLOAD:${encryptedPayload}`,
  ].join('\n');
}

export function decodeEncryptedDagSegmentEnvelope(
  wireText: string,
  expectedRoomKey: string,
  payloadKeyHex: string
): PortableChatDagSegment | null {
  const text = String(wireText || '').trim();
  if (!text.startsWith(ENVELOPE_HEADER_PREFIX)) return null;
  const headerMatch = text.match(/sid=([A-Za-z0-9_-]+)/);
  const payloadIdx = text.indexOf('\nPAYLOAD:');
  if (!headerMatch?.[1] || payloadIdx < 0) return null;

  const segmentId = headerMatch[1];
  const encodedPayload = text.slice(payloadIdx + '\nPAYLOAD:'.length).trim();
  if (!encodedPayload) return null;

  const key = Buffer.from(payloadKeyHex, 'hex');
  const baseRoom = extractBaseRoomKey(expectedRoomKey);
  const compressed = aesGcmDecrypt(key, encodedPayload, `${baseRoom}:${segmentId}`);
  const decompressed = zlib.gunzipSync(compressed);
  const parsed = JSON.parse(decompressed.toString('utf8')) as PortableChatDagSegment;
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.nodes)) {
    return null;
  }
  const scopedRoomKey = resolveScopedSegmentRoomKey(baseRoom, parsed.roomKey);
  return {
    segmentId: String(parsed.segmentId || segmentId),
    roomKey: scopedRoomKey,
    minClock: Number(parsed.minClock || 0),
    maxClock: Number(parsed.maxClock || 0),
    createdAtMs: Number(parsed.createdAtMs || Date.now()),
    nodes: parsed.nodes,
    edges: Array.isArray(parsed.edges) ? parsed.edges : [],
  };
}

function encodeDurableRelaySegment(
  baseRoomKey: string,
  segment: PortableChatDagSegment
): string {
  const wrapKey = deriveRoomWrappingKey(baseRoomKey);
  const jsonBytes = Buffer.from(JSON.stringify(segment), 'utf8');
  const compressed = zlib.gzipSync(jsonBytes, { level: 6 });
  return aesGcmEncrypt(wrapKey, compressed, `${baseRoomKey}:${segment.segmentId}`);
}

function decodeDurableRelaySegment(
  baseRoomKey: string,
  segmentId: string,
  encryptedEnvelope: string
): PortableChatDagSegment | null {
  const wrapKey = deriveRoomWrappingKey(baseRoomKey);
  const compressed = aesGcmDecrypt(wrapKey, encryptedEnvelope, `${baseRoomKey}:${segmentId}`);
  const decompressed = zlib.gunzipSync(compressed);
  const parsed = JSON.parse(decompressed.toString('utf8')) as PortableChatDagSegment;
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.nodes)) {
    return null;
  }
  const scopedRoomKey = resolveScopedSegmentRoomKey(baseRoomKey, parsed.roomKey);
  return {
    segmentId: String(parsed.segmentId || segmentId),
    roomKey: scopedRoomKey,
    minClock: Number(parsed.minClock || 0),
    maxClock: Number(parsed.maxClock || 0),
    createdAtMs: Number(parsed.createdAtMs || Date.now()),
    nodes: parsed.nodes,
    edges: Array.isArray(parsed.edges) ? parsed.edges : [],
  };
}

function safeParsePreferences(raw?: string | null): Record<string, any> {
  if (!raw || !raw.trim()) return {};
  try {
    const p = JSON.parse(raw);
    return p && typeof p === 'object' && !Array.isArray(p) ? p : {};
  } catch {
    return {};
  }
}

@Injectable()
export class MemWalChatSyncService {
  private readonly provisioningLocks = new Map<
    string,
    Promise<{ account: StoredUserMemWalAccount; seeds: DecryptedMemWalSeeds }>
  >();
  private readonly relayerConfigCache = new Map<string, RelayerDeploymentConfig>();
  private readonly ephemeralStagingByRoom = new Map<string, Map<string, EphemeralStagedSegment>>();
  private readonly memwalCooldownUntilByRoom = new Map<string, number>();
  private readonly memwalBackfilledRooms = new Set<string>();
  private readonly memwalBackfillInFlight = new Map<string, Promise<PortableChatDagSegment[]>>();
  private readonly supabaseDurableStore = createSupabaseDurableSegmentStore();
  private lastAssignedServerSeq = 0;
  private testDeps: MemWalChatSyncTestDeps | null = null;

  static createForTest(deps?: MemWalChatSyncTestDeps): MemWalChatSyncService {
    const svc = new MemWalChatSyncService();
    const memAccounts = new Map<string, StoredUserMemWalAccount>();
    const mocksByAccount = new Map<string, any>();
    const inMemoryDurable = createInMemoryDurableSegmentStore();

    svc.testDeps = {
      durableStore: inMemoryDurable,
      loadStoredAccount: async (roomKey) => memAccounts.get(roomKey) || null,
      saveStoredAccount: async (roomKey, acc) => {
        memAccounts.set(roomKey, acc);
      },
      provisionAccount: async ({ roomKey, serverUrl, namespace }) => {
        const ownerSeedHex = crypto.randomBytes(32).toString('hex');
        const delegateSeedHex = crypto.randomBytes(32).toString('hex');
        const payloadKeyHex = crypto.randomBytes(32).toString('hex');
        const ownerKp = Ed25519Keypair.fromSecretKey(Buffer.from(ownerSeedHex, 'hex'));
        const delegateKp = Ed25519Keypair.fromSecretKey(Buffer.from(delegateSeedHex, 'hex'));
        const seeds: DecryptedMemWalSeeds = { ownerSeedHex, delegateSeedHex, payloadKeyHex };
        const wrapKey = deriveRoomWrappingKey(roomKey);
        const encryptedSeeds = aesGcmEncrypt(
          wrapKey,
          Buffer.from(JSON.stringify(seeds), 'utf8'),
          roomKey
        );
        const account: StoredUserMemWalAccount = {
          version: 1,
          serverUrl,
          network: 'testnet',
          packageId: '0x0a625e2db2af6f591a4c80a3d8551ddf11656089cc3a20c5e9e7f8fb75b9265c',
          registryId: '0x736aef9906798fca4460490ccdf8e8502ef170122dc26ecae32111b78c6b42dd',
          accountId: `0x${crypto.createHash('sha256').update(roomKey).digest('hex')}`,
          ownerAddress: ownerKp.toSuiAddress(),
          delegatePublicKeyHex: Buffer.from(delegateKp.getPublicKey().toRawBytes()).toString('hex'),
          namespace,
          encryptedSeeds,
          provisionedAt: new Date().toISOString(),
        };
        memAccounts.set(roomKey, account);
        return { account, seeds };
      },
      createMemWalClient: ({ account, namespace }) => {
        let mock = mocksByAccount.get(account.accountId);
        if (!mock) {
          mock = MemWalMock.create({
            namespace,
            owner: account.ownerAddress,
          });
          mocksByAccount.set(account.accountId, mock);
        }
        return mock;
      },
      ...deps,
    };
    return svc;
  }

  getConfiguredServerUrl(): string {
    return (
      (process.env.MEMWAL_SERVER_URL || DEFAULT_MEMWAL_TESTNET_SERVER_URL)
        .trim()
        .replace(/\/+$/, '')
    );
  }

  getConfiguredNamespace(): string {
    return (process.env.MEMWAL_CHAT_NAMESPACE || DEFAULT_MEMWAL_CHAT_NAMESPACE).trim();
  }

  private stageSegmentInMemory(roomKey: string, segment: PortableChatDagSegment, jobId?: string): void {
    const cleanRoom = roomKey.trim().toLowerCase();
    let bucket = this.ephemeralStagingByRoom.get(cleanRoom);
    if (!bucket) {
      bucket = new Map();
      this.ephemeralStagingByRoom.set(cleanRoom, bucket);
    }
    const now = Date.now();
    for (const [k, v] of bucket.entries()) {
      if (now - v.stagedAtMs > EPHEMERAL_STAGING_TTL_MS) {
        bucket.delete(k);
      }
    }
    if (bucket.size >= MAX_EPHEMERAL_SEGMENTS_PER_ROOM) {
      const oldestKey = bucket.keys().next().value;
      if (oldestKey) bucket.delete(oldestKey);
    }
    bucket.set(segment.segmentId, {
      segment,
      stagedAtMs: now,
      jobId,
    });
  }

  private getStagedSegmentsInMemory(roomKey: string): PortableChatDagSegment[] {
    const cleanRoom = roomKey.trim().toLowerCase();
    const bucket = this.ephemeralStagingByRoom.get(cleanRoom);
    if (!bucket) return [];
    const now = Date.now();
    const out: PortableChatDagSegment[] = [];
    for (const [k, entry] of bucket.entries()) {
      if (now - entry.stagedAtMs > EPHEMERAL_STAGING_TTL_MS) {
        bucket.delete(k);
        continue;
      }
      out.push(entry.segment);
    }
    return out;
  }

  private async fetchRelayerConfig(serverUrl: string): Promise<RelayerDeploymentConfig> {
    const cached = this.relayerConfigCache.get(serverUrl);
    if (cached) return cached;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(`${serverUrl}/config`, {
        method: 'GET',
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`MemWal relayer GET /config failed with HTTP ${res.status}`);
      }
      const data = (await res.json()) as Record<string, any>;
      const packageId = String(data.packageId || '').trim();
      const registryId = String(data.registryId || '').trim();
      const network = data.network === 'mainnet' ? 'mainnet' : 'testnet';
      if (!packageId.startsWith('0x') || !registryId.startsWith('0x')) {
        throw new Error('MemWal relayer /config missing valid packageId or registryId.');
      }
      const cfg: RelayerDeploymentConfig = {
        packageId,
        registryId,
        network,
        suiGrpcUrl: typeof data.suiGrpcUrl === 'string' ? data.suiGrpcUrl : undefined,
        suiRpcUrl: typeof data.suiRpcUrl === 'string' ? data.suiRpcUrl : undefined,
      };
      this.relayerConfigCache.set(serverUrl, cfg);
      return cfg;
    } finally {
      clearTimeout(timer);
    }
  }

  private decryptAccountSeeds(roomKey: string, account: StoredUserMemWalAccount): DecryptedMemWalSeeds {
    const wrapKey = deriveRoomWrappingKey(roomKey);
    const plain = aesGcmDecrypt(wrapKey, account.encryptedSeeds, roomKey.trim().toLowerCase());
    const parsed = JSON.parse(plain.toString('utf8')) as DecryptedMemWalSeeds;
    if (!parsed?.delegateSeedHex || !parsed?.payloadKeyHex) {
      throw new Error('Invalid decrypted MemWal seed bundle.');
    }
    return parsed;
  }

  private async loadStoredAccountFromUserRecord(
    roomKey: string,
    record?: UserRecord | null,
    userAddress?: string | null,
    userGmail?: string | null
  ): Promise<{ account: StoredUserMemWalAccount | null; record: UserRecord | null }> {
    if (this.testDeps?.loadStoredAccount) {
      const acc = await this.testDeps.loadStoredAccount(roomKey);
      return { account: acc, record: record || null };
    }
    const resolvedRecord =
      record ||
      (userAddress ? await getUserRecordByAddressOrEmail(userAddress).catch(() => null) : null) ||
      (userGmail ? await getUserRecordByAddressOrEmail(userGmail).catch(() => null) : null) ||
      (roomKey ? await getUserRecordByAddressOrEmail(roomKey).catch(() => null) : null);

    const prefs = safeParsePreferences(resolvedRecord?.preferences_json);
    const stored = prefs.memwalAccount as StoredUserMemWalAccount | undefined;
    if (
      stored &&
      typeof stored === 'object' &&
      stored.version === 1 &&
      typeof stored.accountId === 'string' &&
      stored.accountId.startsWith('0x') &&
      typeof stored.encryptedSeeds === 'string'
    ) {
      return { account: stored, record: resolvedRecord };
    }
    return { account: null, record: resolvedRecord };
  }

  private async saveStoredAccountToUserRecord(params: {
    roomKey: string;
    account: StoredUserMemWalAccount;
    record?: UserRecord | null;
    userAddress?: string | null;
    userGmail?: string | null;
  }): Promise<void> {
    if (this.testDeps?.saveStoredAccount) {
      await this.testDeps.saveStoredAccount(params.roomKey, params.account);
      return;
    }

    const targetAddress =
      params.record?.user_address ||
      (params.userAddress && params.userAddress.trim()) ||
      (params.userGmail ? `gmail:${params.userGmail.trim().toLowerCase()}` : params.roomKey);

    const existingPrefs = safeParsePreferences(params.record?.preferences_json);
    const nextPrefs = {
      ...existingPrefs,
      memwalAccount: params.account,
    };

    await saveUserRecordToDb({
      userAddress: targetAddress,
      gmailEmail: params.userGmail || params.record?.gmail_email || null,
      preferencesJson: JSON.stringify(nextPrefs),
    });
  }

  /**
   * Lazily provisions a dedicated per-user `MemWalAccount` + `delegateKey` on Sui Testnet,
   * 100% sponsored behind the scenes by iWallet's Gas Station (`gasStationKeypair`) so the
   * user never sees wallet popups, gas prompts, or manual export files.
   */
  async ensureProvisionedAccount(params: {
    roomKey: string;
    userAddress?: string | null;
    userGmail?: string | null;
    record?: UserRecord | null;
  }): Promise<{ account: StoredUserMemWalAccount; seeds: DecryptedMemWalSeeds }> {
    const cleanRoom = params.roomKey.trim().toLowerCase();
    const serverUrl = this.getConfiguredServerUrl();
    const namespace = this.getConfiguredNamespace();

    const { account: existing, record } = await this.loadStoredAccountFromUserRecord(
      cleanRoom,
      params.record,
      params.userAddress,
      params.userGmail
    );

    if (existing && existing.serverUrl === serverUrl) {
      try {
        const seeds = this.decryptAccountSeeds(cleanRoom, existing);
        return { account: existing, seeds };
      } catch {
        // Re-provision if wrapping secret changed in dev
      }
    }

    const inFlight = this.provisioningLocks.get(cleanRoom);
    if (inFlight) return inFlight;

    const task = (async () => {
      if (this.testDeps?.provisionAccount) {
        return this.testDeps.provisionAccount({ roomKey: cleanRoom, serverUrl, namespace });
      }

      const relayerCfg = await this.fetchRelayerConfig(serverUrl);

      // Optional shared env override if operator explicitly pins MEMWAL_ACCOUNT_ID + MEMWAL_PRIVATE_KEY
      const envAccountId = (process.env.MEMWAL_ACCOUNT_ID || '').trim();
      const envDelegateKey = (process.env.MEMWAL_PRIVATE_KEY || '').trim();
      if (envAccountId.startsWith('0x') && envDelegateKey.length >= 64) {
        const cleanHex = envDelegateKey.replace(/^0x/i, '');
        const delegateKp = Ed25519Keypair.fromSecretKey(Buffer.from(cleanHex, 'hex'));
        const payloadKeyHex = crypto
          .hkdfSync(
            'sha256',
            Buffer.from(cleanHex, 'hex'),
            Buffer.from('iwallet-memwal-payload-v1', 'utf8'),
            Buffer.from(cleanRoom, 'utf8'),
            32
          );
        const seeds: DecryptedMemWalSeeds = {
          ownerSeedHex: cleanHex,
          delegateSeedHex: cleanHex,
          payloadKeyHex: Buffer.from(payloadKeyHex).toString('hex'),
        };
        const wrapKey = deriveRoomWrappingKey(cleanRoom);
        const account: StoredUserMemWalAccount = {
          version: 1,
          serverUrl,
          network: relayerCfg.network,
          packageId: relayerCfg.packageId,
          registryId: relayerCfg.registryId,
          accountId: envAccountId,
          ownerAddress: delegateKp.toSuiAddress(),
          delegatePublicKeyHex: Buffer.from(delegateKp.getPublicKey().toRawBytes()).toString('hex'),
          namespace: `${namespace}-${ crypto.createHash('sha256').update(cleanRoom).digest('hex').slice(0, 16) }`,
          encryptedSeeds: aesGcmEncrypt(wrapKey, Buffer.from(JSON.stringify(seeds), 'utf8'), cleanRoom),
          provisionedAt: new Date().toISOString(),
        };
        await this.saveStoredAccountToUserRecord({
          roomKey: cleanRoom,
          account,
          record,
          userAddress: params.userAddress,
          userGmail: params.userGmail,
        });
        return { account, seeds };
      }

      // Generate dedicated per-user MemWal Owner + Delegate + Inner Payload keys
      const ownerSeed = crypto.randomBytes(32);
      const delegateSeed = crypto.randomBytes(32);
      const payloadKey = crypto.randomBytes(32);

      const ownerKeypair = Ed25519Keypair.fromSecretKey(ownerSeed);
      const delegateKeypair = Ed25519Keypair.fromSecretKey(delegateSeed);
      const ownerAddress = ownerKeypair.toSuiAddress();
      const delegatePkBytes = delegateKeypair.getPublicKey().toRawBytes();

      // Tx 1: Gas-Station-sponsored `create_account(registry, clock)` on Sui Testnet
      const createTx = new Transaction();
      createTx.moveCall({
        target: `${relayerCfg.packageId}::account::create_account`,
        arguments: [
          createTx.object(relayerCfg.registryId),
          createTx.object(SUI_CLOCK_OBJECT_ID),
        ],
      });

      const createBytes = await buildUserSponsoredTransaction(
        createTx,
        ownerAddress,
        SPONSORED_ACCOUNT_GAS_BUDGET_MIST
      );
      const ownerCreateSig = await ownerKeypair.signTransaction(createBytes);
      const createExec: any = await submitUserSponsoredTransaction(
        createBytes,
        ownerCreateSig.signature
      );

      if (createExec?.$kind === 'FailedTransaction' || createExec?.FailedTransaction) {
        const reason =
          createExec?.FailedTransaction?.status?.error?.message ||
          JSON.stringify(createExec?.FailedTransaction?.status || 'create_account failed');
        throw new Error(`MemWal sponsored create_account failed: ${reason}`);
      }

      const createTxData = createExec?.Transaction ?? createExec;
      const createDigest = String(createTxData?.digest || '');
      if (createDigest) {
        await gasStationClient.waitForTransaction({
          digest: createDigest,
          include: { effects: true, objectTypes: true },
        });
      }

      let accountId = '';
      const objectTypes: Record<string, string> = createTxData?.objectTypes || {};
      const changedObjects: Array<any> = createTxData?.effects?.changedObjects || [];
      for (const ch of changedObjects) {
        if (
          ch?.idOperation === 'Created' &&
          typeof objectTypes[ch.objectId] === 'string' &&
          objectTypes[ch.objectId]!.includes('::account::MemWalAccount')
        ) {
          accountId = ch.objectId;
          break;
        }
      }
      if (!accountId) {
        // Fallback: look up created shared object excluding registry/clock
        for (const ch of changedObjects) {
          if (
            ch?.idOperation === 'Created' &&
            ch?.outputOwner?.$kind === 'Shared' &&
            ch.objectId !== relayerCfg.registryId
          ) {
            accountId = ch.objectId;
            break;
          }
        }
      }
      if (!accountId) {
        throw new Error(
          `MemWal create_account succeeded (${createDigest}) but MemWalAccount objectId was not found in effects.`
        );
      }

      // Tx 2: Gas-Station-sponsored `add_delegate_key(account, registry, pkBytes, label, clock)`
      const delegateTx = new Transaction();
      delegateTx.moveCall({
        target: `${relayerCfg.packageId}::account::add_delegate_key`,
        arguments: [
          delegateTx.object(accountId),
          delegateTx.object(relayerCfg.registryId),
          delegateTx.pure.vector('u8', Array.from(delegatePkBytes)),
          delegateTx.pure.string('iwallet-silent-sync'),
          delegateTx.object(SUI_CLOCK_OBJECT_ID),
        ],
      });

      const delegateBytes = await buildUserSponsoredTransaction(
        delegateTx,
        ownerAddress,
        SPONSORED_ACCOUNT_GAS_BUDGET_MIST
      );
      const ownerDelegateSig = await ownerKeypair.signTransaction(delegateBytes);
      const delegateExec: any = await submitUserSponsoredTransaction(
        delegateBytes,
        ownerDelegateSig.signature
      );

      if (delegateExec?.$kind === 'FailedTransaction' || delegateExec?.FailedTransaction) {
        const reason =
          delegateExec?.FailedTransaction?.status?.error?.message ||
          JSON.stringify(delegateExec?.FailedTransaction?.status || 'add_delegate_key failed');
        throw new Error(`MemWal sponsored add_delegate_key failed: ${reason}`);
      }

      const delegateTxData = delegateExec?.Transaction ?? delegateExec;
      const delegateDigest = String(delegateTxData?.digest || '');
      if (delegateDigest) {
        await gasStationClient.waitForTransaction({
          digest: delegateDigest,
          include: { effects: true },
        });
      }

      const seeds: DecryptedMemWalSeeds = {
        ownerSeedHex: ownerSeed.toString('hex'),
        delegateSeedHex: delegateSeed.toString('hex'),
        payloadKeyHex: payloadKey.toString('hex'),
      };
      const wrapKey = deriveRoomWrappingKey(cleanRoom);
      const encryptedSeeds = aesGcmEncrypt(
        wrapKey,
        Buffer.from(JSON.stringify(seeds), 'utf8'),
        cleanRoom
      );

      const account: StoredUserMemWalAccount = {
        version: 1,
        serverUrl,
        network: relayerCfg.network,
        packageId: relayerCfg.packageId,
        registryId: relayerCfg.registryId,
        accountId,
        ownerAddress,
        delegatePublicKeyHex: Buffer.from(delegatePkBytes).toString('hex'),
        namespace,
        encryptedSeeds,
        provisionedAt: new Date().toISOString(),
        createTxDigest: createDigest || undefined,
        delegateTxDigest: delegateDigest || undefined,
      };

      await this.saveStoredAccountToUserRecord({
        roomKey: cleanRoom,
        account,
        record,
        userAddress: params.userAddress,
        userGmail: params.userGmail,
      });

      return { account, seeds };
    })().finally(() => {
      this.provisioningLocks.delete(cleanRoom);
    });

    this.provisioningLocks.set(cleanRoom, task);
    return task;
  }

  private buildSdkClient(
    roomKey: string,
    account: StoredUserMemWalAccount,
    seeds: DecryptedMemWalSeeds
  ): any {
    if (this.testDeps?.createMemWalClient) {
      return this.testDeps.createMemWalClient({
        roomKey,
        namespace: account.namespace,
        account,
        seeds,
      });
    }
    return MemWal.create({
      key: seeds.delegateSeedHex,
      accountId: account.accountId,
      serverUrl: account.serverUrl,
      namespace: account.namespace,
      requestTimeoutMs: 25_000,
      recallTimeoutMs: 18_000,
      preflightTimeoutMs: 6_000,
    });
  }

  private getDurableStore(): DurableSyncSegmentStore | null {
    if (this.testDeps?.disableDurableStore) return null;
    if (this.testDeps?.durableStore) return this.testDeps.durableStore;
    return this.supabaseDurableStore;
  }

  private allocateServerSeq(): number {
    const now = Date.now();
    this.lastAssignedServerSeq = Math.max(now, this.lastAssignedServerSeq + 1);
    return this.lastAssignedServerSeq;
  }

  private isMemWalCoolingDown(baseRoomKey: string): boolean {
    const until = this.memwalCooldownUntilByRoom.get(baseRoomKey) || 0;
    return until > Date.now();
  }

  private recordMemWalError(baseRoomKey: string, err: unknown, op: string): void {
    const msg = err instanceof Error ? err.message : String(err || '');
    if (/429|rate\s*limit|degraded|timeout|abort|5\d\d/i.test(msg)) {
      this.memwalCooldownUntilByRoom.set(baseRoomKey, Date.now() + MEMWAL_RATE_LIMIT_COOLDOWN_MS);
    }
    console.warn(`[MemWalChatSync] ${op} fallback (${baseRoomKey.slice(0, 14)}): ${msg}`);
  }

  private normalizeOutgoingSegments(
    baseRoomKey: string,
    segments: ReadonlyArray<PortableChatDagSegment>
  ): PortableChatDagSegment[] {
    const out: PortableChatDagSegment[] = [];
    for (const seg of segments) {
      if (!seg?.segmentId || !Array.isArray(seg.nodes) || seg.nodes.length === 0) continue;
      const scopedRoom = resolveScopedSegmentRoomKey(baseRoomKey, seg.roomKey);
      const normalizedNodes = seg.nodes.map((n) => ({
        ...n,
        roomKey: scopedRoom,
      }));
      const normalizedEdges = (Array.isArray(seg.edges) ? seg.edges : []).map((e) => ({
        ...e,
        roomKey: scopedRoom,
      }));
      out.push({
        segmentId: String(seg.segmentId).slice(0, 64),
        roomKey: scopedRoom,
        minClock: Number(seg.minClock || 0),
        maxClock: Number(seg.maxClock || 0),
        createdAtMs: Number(seg.createdAtMs || Date.now()),
        nodes: normalizedNodes,
        edges: normalizedEdges,
      });
    }
    return out;
  }

  private async persistSegmentsToDurableStore(params: {
    baseRoomKey: string;
    userAddress?: string | null;
    userGmail?: string | null;
    segments: ReadonlyArray<PortableChatDagSegment>;
  }): Promise<{ saved: boolean; maxServerSeq: number }> {
    const store = this.getDurableStore();
    if (!store || params.segments.length === 0) {
      return { saved: false, maxServerSeq: 0 };
    }
    let maxServerSeq = 0;
    const records: DurableSyncSegmentRecord[] = params.segments.map((seg) => {
      const serverSeq = this.allocateServerSeq();
      if (serverSeq > maxServerSeq) maxServerSeq = serverSeq;
      return {
        segmentId: seg.segmentId,
        targetRoomKey: seg.roomKey,
        minClock: seg.minClock,
        maxClock: seg.maxClock,
        createdAtMs: seg.createdAtMs,
        nodeCount: seg.nodes.length,
        serverSeq,
        encryptedEnvelope: encodeDurableRelaySegment(params.baseRoomKey, seg),
      };
    });
    await store.upsertSegments({
      baseRoomKey: params.baseRoomKey,
      userAddress: params.userAddress,
      userGmail: params.userGmail,
      segments: records,
    });
    return { saved: true, maxServerSeq };
  }

  private async pushSegmentsToMemWalRelayer(params: {
    baseRoomKey: string;
    userAddress?: string | null;
    userGmail?: string | null;
    record?: UserRecord | null;
    segments: ReadonlyArray<PortableChatDagSegment>;
  }): Promise<{
    accountId: string;
    namespace: string;
    acceptedSegments: Array<{ segmentId: string; jobId: string; status: string }>;
  }> {
    const { account, seeds } = await this.ensureProvisionedAccount({
      roomKey: params.baseRoomKey,
      userAddress: params.userAddress,
      userGmail: params.userGmail,
      record: params.record,
    });

    const client = this.buildSdkClient(params.baseRoomKey, account, seeds);
    const acceptedSegments: Array<{ segmentId: string; jobId: string; status: string }> = [];

    try {
      for (const normalizedSeg of params.segments) {
        const envelopeText = encodeEncryptedDagSegmentEnvelope(
          normalizedSeg,
          seeds.payloadKeyHex,
          params.baseRoomKey
        );
        const idempotencyKey = `iw_dag_${normalizedSeg.segmentId}`.replace(/[^A-Za-z0-9_-]/g, '_');

        const accepted = await client.remember(envelopeText, account.namespace, {
          idempotencyKey,
          dedupe: true,
        });
        const jobId = String(accepted?.job_id || accepted?.id || normalizedSeg.segmentId);
        this.stageSegmentInMemory(params.baseRoomKey, normalizedSeg, jobId);
        acceptedSegments.push({
          segmentId: normalizedSeg.segmentId,
          jobId,
          status: String(accepted?.status || 'accepted'),
        });
      }
    } finally {
      if (typeof client?.destroy === 'function' && !this.testDeps?.createMemWalClient) {
        client.destroy();
      }
    }

    return {
      accountId: account.accountId,
      namespace: account.namespace,
      acceptedSegments,
    };
  }

  /**
   * Encrypts portable Chat DAG segments (gzip + AES-256-GCM) and commits them idempotently:
   * 1. Ephemeral RAM staging for instant same-instance multi-tab/multi-device pickup.
   * 2. Durable Supabase encrypted `sync_segment` store (indexed on `(room_key, node_kind, lamport_clock)`)
   *    so cross-device sync succeeds in ~30ms regardless of MemWal Testnet relayer degradation or restarts.
   * 3. Secondary MemWal / Walrus encrypted archive (non-blocking in production, synchronous in unit tests).
   */
  async pushSegments(params: {
    roomKey: string;
    userAddress?: string | null;
    userGmail?: string | null;
    record?: UserRecord | null;
    segments: ReadonlyArray<PortableChatDagSegment>;
  }): Promise<{
    accountId: string;
    namespace: string;
    canonicalRoomKey: string;
    durable: boolean;
    serverCursor: string | null;
    acceptedSegments: Array<{ segmentId: string; jobId: string; status: string }>;
  }> {
    const cleanRoom = extractBaseRoomKey(params.roomKey);
    const normalizedSegments = this.normalizeOutgoingSegments(cleanRoom, params.segments || []);
    if (!cleanRoom || normalizedSegments.length === 0) {
      return {
        accountId: '',
        namespace: '',
        canonicalRoomKey: cleanRoom,
        durable: false,
        serverCursor: null,
        acceptedSegments: [],
      };
    }

    // 1. Stage immediately in ephemeral memory (preserving scoped thread roomKey inside each segment)
    for (const seg of normalizedSegments) {
      this.stageSegmentInMemory(cleanRoom, seg);
    }

    // 2. Persist durably to the encrypted Supabase sync relay (fast single batched upsert, ~25ms)
    let durableSaved = false;
    let maxServerSeq = 0;
    try {
      const durableRes = await this.persistSegmentsToDurableStore({
        baseRoomKey: cleanRoom,
        userAddress: params.userAddress,
        userGmail: params.userGmail,
        segments: normalizedSegments,
      });
      durableSaved = durableRes.saved;
      maxServerSeq = durableRes.maxServerSeq;
    } catch (err) {
      console.warn(
        `[MemWalChatSync] Durable segment upsert failed (${cleanRoom.slice(0, 14)}):`,
        err instanceof Error ? err.message : String(err)
      );
    }

    const memwalArchiveEnabled =
      (process.env.MEMWAL_SYNC_ENABLED || 'true').trim().toLowerCase() !== 'false';

    // 3. In unit tests (or if durable store was unavailable), run MemWal synchronously.
    //    In production when durable storage already succeeded, mirror to MemWal asynchronously
    //    so degraded relayers / 429 rate limits / slow Sui provisioning NEVER break or block cross-device chat sync.
    if (this.testDeps?.createMemWalClient || !durableSaved) {
      try {
        const memwalRes = await this.pushSegmentsToMemWalRelayer({
          baseRoomKey: cleanRoom,
          userAddress: params.userAddress,
          userGmail: params.userGmail,
          record: params.record,
          segments: normalizedSegments,
        });
        return {
          accountId: memwalRes.accountId,
          namespace: memwalRes.namespace,
          canonicalRoomKey: cleanRoom,
          durable: durableSaved,
          serverCursor: maxServerSeq > 0 ? formatDurableCursor(maxServerSeq) : null,
          acceptedSegments: memwalRes.acceptedSegments,
        };
      } catch (err) {
        this.recordMemWalError(cleanRoom, err, 'push');
        if (!durableSaved) {
          throw err;
        }
      }
    } else if (memwalArchiveEnabled && !this.isMemWalCoolingDown(cleanRoom)) {
      void this.pushSegmentsToMemWalRelayer({
        baseRoomKey: cleanRoom,
        userAddress: params.userAddress,
        userGmail: params.userGmail,
        record: params.record,
        segments: normalizedSegments,
      }).catch((err) => {
        this.recordMemWalError(cleanRoom, err, 'background-push');
      });
    }

    const storedAcc = await this.loadStoredAccountFromUserRecord(
      cleanRoom,
      params.record,
      params.userAddress,
      params.userGmail
    ).catch(() => ({ account: null, record: null }));

    return {
      accountId: storedAcc.account?.accountId || `durable:${cleanRoom.slice(0, 16)}`,
      namespace: storedAcc.account?.namespace || this.getConfiguredNamespace(),
      canonicalRoomKey: cleanRoom,
      durable: durableSaved,
      serverCursor: maxServerSeq > 0 ? formatDurableCursor(maxServerSeq) : null,
      acceptedSegments: normalizedSegments.map((seg) => ({
        segmentId: seg.segmentId,
        jobId: `durable_${seg.segmentId}`,
        status: 'synced',
      })),
    };
  }

  private async downloadAndDecryptWalrusBlobs(params: {
    blobIds: string[];
    account: StoredUserMemWalAccount;
    seeds: DecryptedMemWalSeeds;
  }): Promise<string[]> {
    if (params.blobIds.length === 0) return [];
    const aggregatorBase =
      params.account.network === 'mainnet'
        ? 'https://aggregator.walrus-mainnet.walrus.space'
        : 'https://aggregator.walrus-testnet.walrus.space';

    const downloaded: Array<{ blobId: string; bytes: Uint8Array; parsed: any }> = [];
    const immutablePkg = normalizeSuiAddress(params.account.packageId);

    await Promise.all(
      params.blobIds.map(async (blobId) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10_000);
        try {
          const resp = await fetch(`${aggregatorBase}/v1/blobs/${encodeURIComponent(blobId)}`, {
            signal: controller.signal,
          });
          if (!resp.ok) return;
          const bytes = new Uint8Array(await resp.arrayBuffer());
          const parsed = EncryptedObject.parse(bytes);
          if (normalizeSuiAddress(parsed.packageId) !== immutablePkg) return;
          downloaded.push({ blobId, bytes, parsed });
        } catch {
          // Blob may still be propagating on public aggregator; recall() fallback handles it
        } finally {
          clearTimeout(timer);
        }
      })
    );

    if (downloaded.length === 0) return [];

    const delegateKeypair = Ed25519Keypair.fromSecretKey(
      Buffer.from(params.seeds.delegateSeedHex, 'hex')
    );
    const sealClient = new SealClient({
      suiClient: gasStationClient as any,
      serverConfigs:
        params.account.network === 'mainnet' ? MAINNET_SEAL_SERVERS : TESTNET_SEAL_SERVERS,
      verifyKeyServers: false,
    });

    const sessionKey = await SessionKey.create({
      address: delegateKeypair.toSuiAddress(),
      packageId: params.account.packageId,
      ttlMin: 5,
      signer: delegateKeypair,
      suiClient: gasStationClient as any,
    });

    const plaintexts: string[] = [];
    // Decrypt in bounded parallel batches of 6 so 30+ Walrus blobs finish in ~3-5s instead of 50s+
    const CONCURRENCY = 6;
    for (let i = 0; i < downloaded.length; i += CONCURRENCY) {
      const chunk = downloaded.slice(i, i + CONCURRENCY);
      const chunkResults = await Promise.all(
        chunk.map(async (item) => {
          try {
            const idHex = String(item.parsed.id || '').replace(/^0x/i, '');
            const idBytes = Array.from(Buffer.from(idHex, 'hex'));
            const tx = new Transaction();
            tx.moveCall({
              target: `${params.account.packageId}::account::seal_approve`,
              arguments: [
                tx.pure.vector('u8', idBytes),
                tx.object(params.account.registryId),
                tx.object(params.account.accountId),
              ],
            });
            const txBytes = await tx.build({
              client: gasStationClient as any,
              onlyTransactionKind: true,
            });
            await sealClient.fetchKeys({
              ids: [item.parsed.id],
              txBytes,
              sessionKey,
              threshold: 2,
            });
            const decrypted = await sealClient.decrypt({
              data: item.bytes,
              sessionKey,
              txBytes,
            });
            return new TextDecoder().decode(decrypted);
          } catch {
            // Fallback handled by relayer recall below if any blob fails direct decrypt
            return null;
          }
        })
      );
      for (const pt of chunkResults) {
        if (pt) plaintexts.push(pt);
      }
    }

    return plaintexts;
  }

  private async pullFromMemWalRelayer(params: {
    baseRoomKey: string;
    account: StoredUserMemWalAccount;
    seeds: DecryptedMemWalSeeds;
    userAddress?: string | null;
    userGmail?: string | null;
    legacyCursor?: string | null;
    knownIds: Set<string>;
  }): Promise<{ segments: PortableChatDagSegment[]; nextCursor: string | null }> {
    const client = this.buildSdkClient(params.baseRoomKey, params.account, params.seeds);
    const segmentsById = new Map<string, PortableChatDagSegment>();
    let nextCursor: string | null = params.legacyCursor || null;

    try {
      const discoveredBlobIds: string[] = [];

      if (typeof client.listMemories === 'function') {
        let pageCursor: string | undefined = params.legacyCursor || undefined;
        for (let pageIdx = 0; pageIdx < 5; pageIdx += 1) {
          const page = await client.listMemories({
            cursor: pageCursor,
            namespace: params.account.namespace,
            limit: 100,
          });
          const memories = Array.isArray(page?.memories) ? page.memories : [];
          for (const m of memories) {
            if (m?.blob_id) discoveredBlobIds.push(String(m.blob_id));
          }
          if (page?.next_cursor) {
            pageCursor = String(page.next_cursor);
            nextCursor = pageCursor;
          }
          if (!page?.has_more) break;
        }
      }

      let decodedFromDirectWalrus = 0;
      if (discoveredBlobIds.length > 0 && !this.testDeps?.createMemWalClient) {
        const plaintexts = await this.downloadAndDecryptWalrusBlobs({
          blobIds: discoveredBlobIds,
          account: params.account,
          seeds: params.seeds,
        });
        for (const text of plaintexts) {
          try {
            const seg = decodeEncryptedDagSegmentEnvelope(
              text,
              params.baseRoomKey,
              params.seeds.payloadKeyHex
            );
            if (seg) {
              segmentsById.set(seg.segmentId, seg);
              decodedFromDirectWalrus += 1;
            }
          } catch {
            // Ignore non-DAG memories in namespace
          }
        }
      }

      if (
        (this.testDeps?.createMemWalClient ||
          (discoveredBlobIds.length > 0 && decodedFromDirectWalrus < discoveredBlobIds.length) ||
          (!params.legacyCursor && segmentsById.size === 0)) &&
        typeof client.recall === 'function'
      ) {
        const recalled = await client
          .recall({
            query: ENVELOPE_HEADER_PREFIX,
            limit: 100,
            sort: 'recent',
            namespace: params.account.namespace,
          })
          .catch(() => ({ results: [] }));
        for (const hit of recalled?.results || []) {
          if (!hit?.text) continue;
          try {
            const seg = decodeEncryptedDagSegmentEnvelope(
              String(hit.text),
              params.baseRoomKey,
              params.seeds.payloadKeyHex
            );
            if (seg) {
              segmentsById.set(seg.segmentId, seg);
            }
          } catch {
            // Ignore unrelated items
          }
        }
      }
    } finally {
      if (typeof client?.destroy === 'function' && !this.testDeps?.createMemWalClient) {
        client.destroy();
      }
    }

    const allDecoded = Array.from(segmentsById.values());
    // Auto-backfill historical Walrus segments into the durable Supabase store so future
    // cross-device restores complete in ~30ms without ever re-hitting Walrus/SEAL/429 limits.
    if (allDecoded.length > 0 && !this.testDeps?.createMemWalClient) {
      this.memwalBackfilledRooms.add(params.baseRoomKey);
      await this.persistSegmentsToDurableStore({
        baseRoomKey: params.baseRoomKey,
        userAddress: params.userAddress,
        userGmail: params.userGmail,
        segments: allDecoded,
      }).catch(() => {});
    } else if (!this.testDeps?.createMemWalClient) {
      this.memwalBackfilledRooms.add(params.baseRoomKey);
    }

    return {
      segments: allDecoded.filter((s) => !params.knownIds.has(s.segmentId)),
      nextCursor,
    };
  }

  /**
   * Silently pulls & decrypts missing Chat DAG segments across ALL threads of an authenticated user.
   * Reads from ephemeral RAM + fast durable encrypted Supabase segment store first (~30ms),
   * and only touches MemWal / Walrus once for legacy historical backfill with strict timeout & rate-limit guards.
   */
  async pullSegments(params: {
    roomKey: string;
    aliasRoomKeys?: ReadonlyArray<string>;
    userAddress?: string | null;
    userGmail?: string | null;
    record?: UserRecord | null;
    cursor?: string | null;
    knownSegmentIds?: ReadonlyArray<string>;
    includeInventory?: boolean;
    limit?: number;
  }): Promise<{
    provisioned: boolean;
    canonicalRoomKey: string;
    accountId: string | null;
    namespace: string | null;
    segments: PortableChatDagSegment[];
    scannedSegmentIds: string[];
    durableSegmentIds: string[];
    nextCursor: string | null;
    olderCursor: string | null;
    highWaterCursor: string | null;
    hasMore: boolean;
  }> {
    const cleanRoom = extractBaseRoomKey(params.roomKey);
    if (!cleanRoom) {
      return {
        provisioned: false,
        canonicalRoomKey: '',
        accountId: null,
        namespace: null,
        segments: [],
        scannedSegmentIds: [],
        durableSegmentIds: [],
        nextCursor: null,
        olderCursor: null,
        highWaterCursor: null,
        hasMore: false,
      };
    }

    const accountRoomKeys = Array.from(
      new Set(
        [cleanRoom, ...(params.aliasRoomKeys || []).map((k) => extractBaseRoomKey(k))].filter(
          Boolean
        )
      )
    );
    const knownIds = new Set((params.knownSegmentIds || []).map((s) => String(s)));
    const segmentsById = new Map<string, PortableChatDagSegment>();
    const scannedSegmentIdSet = new Set<string>();
    const sinceServerSeq = parseDurableCursorSeq(params.cursor);
    const beforeServerSeq = parseDurableBeforeCursorSeq(params.cursor);
    // Initial full pulls (`cursor === null`) and backfill pages (`db_before:<seq>`) walk NEWEST-FIRST
    // so phones & fresh devices render today's latest turns in ~250ms instead of waiting for old history.
    const isNewestFirstMode = sinceServerSeq === 0;
    const pageLimit = Math.min(
      Math.max(Math.floor(params.limit || DEFAULT_DURABLE_PULL_PAGE_LIMIT), 1),
      250
    );

    let maxDurableSeq = sinceServerSeq;
    let minDurableSeq = Number.POSITIVE_INFINITY;
    let durableSegmentIds: string[] = [];
    let hasMore = false;
    let durableLoaded = false;
    let durableRowCount = 0;

    // 1. Include any hot ephemeral segments pushed moments ago across all verified account aliases
    //    (skip during `db_before:` historical backfill pages so older pages stay clean)
    if (beforeServerSeq === 0) {
      for (const aliasKey of accountRoomKeys) {
        for (const staged of this.getStagedSegmentsInMemory(aliasKey)) {
          scannedSegmentIdSet.add(staged.segmentId);
          if (!knownIds.has(staged.segmentId)) {
            segmentsById.set(staged.segmentId, {
              ...staged,
              roomKey: resolveScopedSegmentRoomKey(cleanRoom, staged.roomKey),
            });
          }
        }
      }
    }

    // 2. Read durable encrypted segments from Supabase across all verified account aliases
    const store = this.getDurableStore();
    if (store) {
      try {
        const listed = await store.listSegments({
          baseRoomKey: cleanRoom,
          aliasRoomKeys: accountRoomKeys,
          sinceServerSeq,
          beforeServerSeq,
          order: isNewestFirstMode ? 'desc' : 'asc',
          limit: pageLimit,
          includeInventory: Boolean(
            params.includeInventory || (sinceServerSeq === 0 && beforeServerSeq === 0)
          ),
        });
        durableLoaded = true;
        durableSegmentIds = listed.durableSegmentIds;
        hasMore = listed.hasMore;
        durableRowCount = listed.rows.length;
        for (const row of listed.rows) {
          scannedSegmentIdSet.add(row.segmentId);
          if (row.serverSeq > maxDurableSeq) maxDurableSeq = row.serverSeq;
          if (row.serverSeq > 0 && row.serverSeq < minDurableSeq) minDurableSeq = row.serverSeq;
          if (knownIds.has(row.segmentId)) continue;
          const decryptBase = row.sourceRoomKey || cleanRoom;
          let decoded: PortableChatDagSegment | null = null;
          try {
            decoded = decodeDurableRelaySegment(decryptBase, row.segmentId, row.encryptedEnvelope);
          } catch {
            if (decryptBase !== cleanRoom) {
              try {
                decoded = decodeDurableRelaySegment(cleanRoom, row.segmentId, row.encryptedEnvelope);
              } catch {
                decoded = null;
              }
            }
          }
          if (decoded) {
            segmentsById.set(decoded.segmentId, {
              ...decoded,
              roomKey: resolveScopedSegmentRoomKey(cleanRoom, decoded.roomKey),
            });
          }
        }
      } catch (err) {
        console.warn(
          `[MemWalChatSync] Durable segment list failed (${cleanRoom.slice(0, 14)}):`,
          err instanceof Error ? err.message : String(err)
        );
      }
    }

    const { account } = await this.loadStoredAccountFromUserRecord(
      cleanRoom,
      params.record,
      params.userAddress,
      params.userGmail
    );

    let legacyMemWalCursor: string | null = null;
    const shouldQueryMemWal =
      Boolean(account) &&
      (Boolean(this.testDeps?.createMemWalClient) ||
        (!this.memwalBackfilledRooms.has(cleanRoom) &&
          sinceServerSeq === 0 &&
          beforeServerSeq === 0 &&
          !this.isMemWalCoolingDown(cleanRoom)));

    if (account && shouldQueryMemWal) {
      let seeds: DecryptedMemWalSeeds | null = null;
      try {
        seeds = this.decryptAccountSeeds(cleanRoom, account);
      } catch {
        seeds = null;
      }

      if (seeds) {
        const legacyCursor =
          params.cursor &&
          !String(params.cursor).startsWith(DURABLE_CURSOR_PREFIX) &&
          !String(params.cursor).startsWith(DURABLE_BEFORE_CURSOR_PREFIX)
            ? params.cursor
            : null;

        if (this.testDeps?.createMemWalClient) {
          try {
            const memRes = await this.pullFromMemWalRelayer({
              baseRoomKey: cleanRoom,
              account,
              seeds,
              userAddress: params.userAddress,
              userGmail: params.userGmail,
              legacyCursor,
              knownIds,
            });
            legacyMemWalCursor = memRes.nextCursor;
            for (const seg of memRes.segments) {
              scannedSegmentIdSet.add(seg.segmentId);
              if (!knownIds.has(seg.segmentId) && !segmentsById.has(seg.segmentId)) {
                segmentsById.set(seg.segmentId, seg);
              }
            }
          } catch (err) {
            this.recordMemWalError(cleanRoom, err, 'pull');
          }
        } else {
          // One-time legacy Walrus historical backfill:
          // - If Supabase already served durable segments, run strictly in background (0ms latency penalty!).
          // - Only wait briefly (4s cap) when Supabase returned 0 durable rows (brand-new migration from Walrus).
          let inflight = this.memwalBackfillInFlight.get(cleanRoom);
          if (!inflight) {
            inflight = this.pullFromMemWalRelayer({
              baseRoomKey: cleanRoom,
              account,
              seeds,
              userAddress: params.userAddress,
              userGmail: params.userGmail,
              legacyCursor: null,
              knownIds: new Set<string>(),
            })
              .then((res) => res.segments)
              .catch((err) => {
                this.recordMemWalError(cleanRoom, err, 'legacy-pull');
                return [] as PortableChatDagSegment[];
              })
              .finally(() => {
                this.memwalBackfillInFlight.delete(cleanRoom);
              });
            this.memwalBackfillInFlight.set(cleanRoom, inflight);
          }

          if (durableRowCount === 0) {
            const boundedMemWalSegs = await Promise.race<PortableChatDagSegment[] | null>([
              inflight,
              new Promise<null>((resolve) =>
                setTimeout(() => resolve(null), MEMWAL_LEGACY_PULL_TIMEOUT_MS)
              ),
            ]);
            if (Array.isArray(boundedMemWalSegs)) {
              for (const seg of boundedMemWalSegs) {
                scannedSegmentIdSet.add(seg.segmentId);
                if (!knownIds.has(seg.segmentId) && !segmentsById.has(seg.segmentId)) {
                  segmentsById.set(seg.segmentId, seg);
                }
              }
              if (boundedMemWalSegs.length > 0 && durableSegmentIds.length === 0) {
                durableSegmentIds = boundedMemWalSegs.map((s) => s.segmentId);
              }
            }
          }
        }
      }
    }

    const rawOrderedSegments = Array.from(segmentsById.values()).sort((a, b) => {
      if (a.createdAtMs !== b.createdAtMs) return a.createdAtMs - b.createdAtMs;
      return a.minClock - b.minClock;
    });
    const orderedSegments = deduplicateSegmentsNodes(rawOrderedSegments);

    const highWaterCursor =
      beforeServerSeq === 0 && maxDurableSeq > 0 ? formatDurableCursor(maxDurableSeq) : null;
    const olderCursor =
      isNewestFirstMode && hasMore && Number.isFinite(minDurableSeq) && minDurableSeq > 0
        ? formatDurableBeforeCursor(minDurableSeq)
        : null;
    const nextCursor =
      beforeServerSeq > 0
        ? olderCursor
        : maxDurableSeq > 0
          ? formatDurableCursor(maxDurableSeq)
          : legacyMemWalCursor || (params.cursor || null);

    const provisioned = Boolean(
      account || (durableLoaded && (durableSegmentIds.length > 0 || orderedSegments.length > 0))
    );

    return {
      provisioned,
      canonicalRoomKey: cleanRoom,
      accountId: account?.accountId || (provisioned ? `durable:${cleanRoom.slice(0, 16)}` : null),
      namespace: account?.namespace || (provisioned ? this.getConfiguredNamespace() : null),
      segments: orderedSegments,
      scannedSegmentIds: Array.from(scannedSegmentIdSet),
      durableSegmentIds,
      nextCursor,
      olderCursor,
      highWaterCursor,
      hasMore,
    };
  }

  /**
   * Measures the user's real encrypted Chat DAG footprint across all active threads in ~30ms
   * without decrypting individual messages or calling external relayers.
   */
  async inspectAccountStorageMetrics(params: {
    roomKey: string;
    aliasRoomKeys?: ReadonlyArray<string>;
    deletedConversationIds?: ReadonlyArray<string>;
    record?: UserRecord | null;
    userAddress?: string | null;
    userGmail?: string | null;
  }): Promise<{
    totalThreads: number;
    totalMessages: number;
    totalSegments: number;
    compressedBytes: number;
    memwalAccountId: string | null;
    memwalNamespace: string | null;
  }> {
    const cleanRoom = extractBaseRoomKey(params.roomKey);
    if (!cleanRoom) {
      return {
        totalThreads: 0,
        totalMessages: 0,
        totalSegments: 0,
        compressedBytes: 0,
        memwalAccountId: null,
        memwalNamespace: null,
      };
    }

    const deletedSet = new Set(
      (params.deletedConversationIds || []).map((id) => String(id || '').trim().toLowerCase())
    );
    const store = this.getDurableStore();
    const seenSegIds = new Set<string>();
    const activeRooms = new Set<string>();
    let totalMessages = 0;
    let compressedBytes = 0;

    if (store) {
      let beforeSeq = 0;
      for (let page = 0; page < 12; page += 1) {
        const listed = await store
          .listSegments({
            baseRoomKey: cleanRoom,
            aliasRoomKeys: params.aliasRoomKeys,
            sinceServerSeq: 0,
            beforeServerSeq: beforeSeq || undefined,
            order: 'desc',
            limit: 200,
          })
          .catch(() => ({ rows: [], durableSegmentIds: [], hasMore: false }));
        let minSeq = Number.POSITIVE_INFINITY;
        for (const row of listed.rows) {
          if (row.serverSeq > 0 && row.serverSeq < minSeq) minSeq = row.serverSeq;
          if (seenSegIds.has(row.segmentId)) continue;
          const trk = resolveScopedSegmentRoomKey(cleanRoom, row.targetRoomKey);
          const marker = trk.lastIndexOf('::thread::');
          const convId = marker >= 0 ? trk.slice(marker + '::thread::'.length) : 'main';
          if (convId !== 'main' && deletedSet.has(convId)) continue;

          seenSegIds.add(row.segmentId);
          activeRooms.add(trk);
          totalMessages += Math.max(0, Number(row.nodeCount || 0));
          // base64url envelope encodes gzipped AES-GCM ciphertext (~4/3 expansion over raw compressed bytes)
          compressedBytes += Math.ceil((row.encryptedEnvelope?.length || 0) * 0.75);
        }
        if (!listed.hasMore || !Number.isFinite(minSeq) || minSeq === beforeSeq) break;
        beforeSeq = minSeq;
      }
    }

    const { account } = await this.loadStoredAccountFromUserRecord(
      cleanRoom,
      params.record,
      params.userAddress,
      params.userGmail
    ).catch(() => ({ account: null }));

    return {
      totalThreads: activeRooms.size,
      totalMessages,
      totalSegments: seenSegIds.size,
      compressedBytes,
      memwalAccountId: account?.accountId || null,
      memwalNamespace: account?.namespace || this.getConfiguredNamespace(),
    };
  }

  /**
   * Commits a full encrypted account backup checkpoint (chat threads manifest + optional
   * Assistant Memory snapshot) to the user's dedicated MemWal / Walrus account.
   */
  async pushFullAccountBackupToMemWal(params: {
    roomKey: string;
    aliasRoomKeys?: ReadonlyArray<string>;
    deletedConversationIds?: ReadonlyArray<string>;
    userAddress?: string | null;
    userGmail?: string | null;
    record?: UserRecord | null;
    backupId: string;
    frequency: string;
    walCost: number;
    paidAsset: string;
    paidAmountHuman: string;
    txDigest?: string | null;
    memoryPayload?: {
      facts: Array<Record<string, any>>;
      semanticMemories: Array<Record<string, any>>;
    } | null;
  }): Promise<{
    accountId: string;
    namespace: string;
    walrusStatus: 'committed_walrus' | 'staged_durable';
    memwalJobIds: string[];
    threadsCount: number;
    messagesCount: number;
    memoryItemCount: number;
    compressedBytes: number;
  }> {
    const cleanRoom = extractBaseRoomKey(params.roomKey);
    const metrics = await this.inspectAccountStorageMetrics({
      roomKey: cleanRoom,
      aliasRoomKeys: params.aliasRoomKeys,
      deletedConversationIds: params.deletedConversationIds,
      record: params.record,
      userAddress: params.userAddress,
      userGmail: params.userGmail,
    });

    const memoryFacts = Array.isArray(params.memoryPayload?.facts)
      ? params.memoryPayload!.facts.filter((f) => !isEphemeralWatcherMemoryEntry(f))
      : [];
    const memorySemantic = Array.isArray(params.memoryPayload?.semanticMemories)
      ? params.memoryPayload!.semanticMemories.filter((m) => !isEphemeralWatcherMemoryEntry(m))
      : [];
    const memoryItemCount = memoryFacts.length + memorySemantic.length;

    const manifestPayload = {
      v: 1,
      kind: 'IWALLET_MEMWAL_BACKUP_CHECKPOINT_V1',
      backupId: params.backupId,
      createdAtMs: Date.now(),
      roomKey: cleanRoom,
      frequency: params.frequency,
      threadsCount: metrics.totalThreads,
      messagesCount: metrics.totalMessages,
      segmentsCount: metrics.totalSegments,
      memoryItemCount,
      walCost: params.walCost,
      paidAsset: params.paidAsset,
      paidAmountHuman: params.paidAmountHuman,
      txDigest: params.txDigest || null,
      ...(memoryItemCount > 0
        ? {
            memory: {
              facts: memoryFacts.slice(0, 200),
              semanticMemories: memorySemantic.slice(0, 120),
            },
          }
        : {}),
    };

    const manifestJson = Buffer.from(JSON.stringify(manifestPayload), 'utf8');
    const manifestCompressed = zlib.gzipSync(manifestJson, { level: 6 });
    const totalCompressedBytes = metrics.compressedBytes + manifestCompressed.length;

    const memwalArchiveEnabled =
      (process.env.MEMWAL_SYNC_ENABLED || 'true').trim().toLowerCase() !== 'false';
    const memwalJobIds: string[] = [];
    let accountId = metrics.memwalAccountId || `durable:${cleanRoom.slice(0, 16)}`;
    let namespace = metrics.memwalNamespace || this.getConfiguredNamespace();
    let walrusStatus: 'committed_walrus' | 'staged_durable' = 'staged_durable';

    if (
      (this.testDeps?.createMemWalClient || memwalArchiveEnabled) &&
      !this.isMemWalCoolingDown(cleanRoom)
    ) {
      try {
        const { account, seeds } = await this.ensureProvisionedAccount({
          roomKey: cleanRoom,
          userAddress: params.userAddress,
          userGmail: params.userGmail,
          record: params.record,
        });
        accountId = account.accountId;
        namespace = account.namespace;
        const encryptedBody = aesGcmEncrypt(
          Buffer.from(seeds.payloadKeyHex, 'hex'),
          manifestCompressed,
          `${cleanRoom}:backup:${params.backupId}`
        );
        const envelopeText = [
          `IWALLET_MEMWAL_BACKUP_V1 bid=${params.backupId} threads=${metrics.totalThreads} msgs=${metrics.totalMessages} mem=${memoryItemCount} wal=${params.walCost}`,
          `PAYLOAD:${encryptedBody}`,
        ].join('\n');

        const client = this.buildSdkClient(cleanRoom, account, seeds);
        try {
          const accepted = await client.remember(envelopeText, account.namespace, {
            idempotencyKey: `iw_bkp_${params.backupId}`.replace(/[^A-Za-z0-9_-]/g, '_'),
            dedupe: true,
          });
          const jobId = String(accepted?.job_id || accepted?.id || params.backupId);
          memwalJobIds.push(jobId);
          walrusStatus = 'committed_walrus';
        } finally {
          if (typeof client?.destroy === 'function' && !this.testDeps?.createMemWalClient) {
            client.destroy();
          }
        }
      } catch (err) {
        this.recordMemWalError(cleanRoom, err, 'scheduled-backup');
      }
    }

    return {
      accountId,
      namespace,
      walrusStatus,
      memwalJobIds,
      threadsCount: metrics.totalThreads,
      messagesCount: metrics.totalMessages,
      memoryItemCount,
      compressedBytes: totalCompressedBytes,
    };
  }
}
