import { Body, Controller, Get, Headers, HttpCode, HttpException, Optional, Post, Query } from '@nestjs/common';
import { requireUser, type AuthUser } from '../auth/user-context.js';
import { embedMemoryText } from '../memory/embedding.service.js';
import { getUserRecordByAddressOrEmail, type UserRecord } from '../user_data.js';
import { VaultEventsGateway } from '../vault-worker/vault-events.gateway.js';
import {
  isHashLikeQuery,
  normalizeChatSearchFilter,
  resolveCanonicalRoomKey,
} from './chat-dag.extractor.js';
import { SupabaseChatDagStore } from './chat-dag.store.js';
import { ChatEventStreamService } from './chat-event-stream.service.js';
import { ChatIngestQueueService } from './chat-ingest-queue.service.js';
import { ChatSearchIndexerService } from './chat-search-indexer.service.js';
import {
  MemWalChatSyncService,
  resolveScopedSegmentRoomKey,
  type PortableChatDagSegment,
} from './memwal-chat-sync.service.js';
import { MemWalBackupService } from './memwal-backup.service.js';
import { isValidBackupFrequency } from './memwal-backup.types.js';
import type { ChatDagNode } from './chat-dag.types.js';

export function isSupabaseChatDagEnabled(): boolean {
  return (process.env.CHAT_DAG_SUPABASE_ENABLED || 'false').trim().toLowerCase() === 'true';
}

const SEARCH_EMBED_TIMEOUT_MS = 1400;

function parseLegacyMessages(raw?: string | null): Array<Record<string, any>> {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((m): m is Record<string, any> => Boolean(m && typeof m === 'object'))
      : [];
  } catch {
    return [];
  }
}

function mapDagNodeToChatMessage(node: ChatDagNode): Record<string, any> {
  return {
    id: node.nodeId,
    lamportClock: node.lamportClock,
    parentIds: node.parentIds,
    nodeKind: node.nodeKind,
    createdAtMs: node.createdAtMs,
    role: node.role === 'user' ? 'user' : 'agent',
    text: node.contentText,
    timestamp: node.displayTimestamp || undefined,
    ...(Array.isArray(node.payload?.receipts) && node.payload.receipts.length > 0
      ? { receipts: node.payload.receipts }
      : {}),
    ...(Array.isArray(node.payload?.charts) && node.payload.charts.length > 0
      ? { charts: node.payload.charts }
      : {}),
    ...(Array.isArray(node.payload?.steps) && node.payload.steps.length > 0
      ? { steps: node.payload.steps }
      : {}),
    ...(node.payload?.workerTrace ? { workerTrace: node.payload.workerTrace } : {}),
    animateReveal: false,
  };
}

async function resolveUserRoom(user: AuthUser): Promise<{
  roomKey: string;
  aliasRoomKeys: string[];
  record: UserRecord | null;
  vaultId: string | null;
}> {
  const record =
    (user.address ? await getUserRecordByAddressOrEmail(user.address).catch(() => null) : null) ||
    (user.agentId ? await getUserRecordByAddressOrEmail(user.agentId).catch(() => null) : null) ||
    (user.gmail ? await getUserRecordByAddressOrEmail(user.gmail).catch(() => null) : null);

  const roomKey = resolveCanonicalRoomKey({
    userAddress: record?.user_address || user.address,
    gmail: user.gmail || record?.gmail_email,
    vaultId: record?.iwallet_identity_id || user.agentId,
  });

  const aliasCandidates = [
    roomKey,
    record?.user_address?.trim().toLowerCase(),
    user.address?.trim().toLowerCase(),
    record?.iwallet_identity_id?.trim().toLowerCase(),
    user.agentId?.trim().toLowerCase(),
    user.gmail ? `gmail:${user.gmail.trim().toLowerCase()}` : '',
    record?.gmail_email ? `gmail:${record.gmail_email.trim().toLowerCase()}` : '',
  ].filter((k): k is string => Boolean(k && k.length > 0));

  return {
    roomKey,
    aliasRoomKeys: Array.from(new Set(aliasCandidates)),
    record,
    vaultId: record?.iwallet_identity_id || user.agentId || null,
  };
}

function normalizeSegmentNodeTimestamps(
  nodes: ReadonlyArray<Record<string, any>>,
  fallbackBaseMs: number
): Array<Record<string, any>> {
  let prevMs = 0;
  return nodes.map((raw, idx) => {
    const rawMs = Number(raw?.createdAtMs);
    let createdAtMs =
      Number.isFinite(rawMs) && rawMs > 0 ? Math.trunc(rawMs) : fallbackBaseMs + idx;
    if (prevMs > 0 && createdAtMs === prevMs) {
      createdAtMs = prevMs + 1;
    }
    if (createdAtMs > prevMs) prevMs = createdAtMs;
    return {
      ...raw,
      createdAtMs,
    };
  });
}

@Controller('api/chat')
export class ChatDagController {
  private readonly backfilledRooms = new Set<string>();

  constructor(
    private readonly store: SupabaseChatDagStore,
    private readonly stream: ChatEventStreamService,
    private readonly queue: ChatIngestQueueService,
    private readonly indexer: ChatSearchIndexerService,
    private readonly memwalSync: MemWalChatSyncService,
    private readonly memwalBackup: MemWalBackupService,
    @Optional() private readonly vaultGateway?: VaultEventsGateway
  ) {}

  private async ensureBackfilledIfEmpty(
    roomKey: string,
    user: AuthUser,
    record: UserRecord | null,
    vaultId: string | null
  ): Promise<void> {
    if (!roomKey || this.backfilledRooms.has(roomKey)) return;
    const counts = await this.store.getRoomCounts(roomKey).catch(() => ({
      nodeCount: 0,
      indexedCount: 0,
    }));
    if (counts.nodeCount > 0) {
      this.backfilledRooms.add(roomKey);
      if (counts.indexedCount < counts.nodeCount) {
        await this.indexer.drainUntilEmpty(4).catch(() => {});
      }
      return;
    }

    const legacyMsgs = parseLegacyMessages(record?.chat_messages_json);
    this.backfilledRooms.add(roomKey);
    if (legacyMsgs.length === 0) return;

    await this.stream.emitAndWait({
      type: 'CLIENT_MESSAGES_SYNCED',
      roomKey,
      userAddress: record?.user_address || user.address || null,
      userGmail: user.gmail || record?.gmail_email || null,
      vaultId,
      source: 'backfill',
      messages: legacyMsgs,
    });
    await this.indexer.drainUntilEmpty(25).catch(() => {});
  }

  @Get('search')
  async searchChat(
    @Query('q') q?: string,
    @Query('filter') filterRaw?: string,
    @Query('limit') limitRaw?: string,
    @Query('beforeClock') beforeClockRaw?: string,
    @Query('semantic') semanticRaw?: string
  ) {
    try {
      const user = requireUser();
      const { roomKey, record, vaultId } = await resolveUserRoom(user);
      if (!roomKey) {
        return {
          ok: true,
          schemaReady: false,
          results: [],
          counts: { all: 0, transactions: 0, transfers: 0, swaps: 0, launches: 0, charts: 0 },
        };
      }

      if (!isSupabaseChatDagEnabled()) {
        return {
          ok: true,
          schemaReady: false,
          mode: 'local_memwal',
          results: [],
          counts: { all: 0, transactions: 0, transfers: 0, swaps: 0, launches: 0, charts: 0 },
        };
      }

      const schema = await this.store.checkSchemaReady();
      if (!schema.schemaReady) {
        return {
          ok: true,
          schemaReady: false,
          missingReason: schema.missingReason,
          results: [],
          counts: { all: 0, transactions: 0, transfers: 0, swaps: 0, launches: 0, charts: 0 },
        };
      }

      await this.ensureBackfilledIfEmpty(roomKey, user, record, vaultId);

      const query = String(q || '').trim().slice(0, 240);
      const filter = normalizeChatSearchFilter(filterRaw);
      const limit = Math.min(Math.max(Number(limitRaw) || 35, 1), 100);
      const beforeClock =
        beforeClockRaw && Number.isFinite(Number(beforeClockRaw))
          ? Number(beforeClockRaw)
          : null;

      // Optional fast-timeout semantic query embedding (never blocks hash/digest/FTS lookups)
      let queryEmbedding: number[] | null = null;
      const allowSemantic =
        semanticRaw !== '0' &&
        semanticRaw !== 'false' &&
        (process.env.CHAT_SEARCH_ENABLE_EMBEDDINGS || 'true').toLowerCase() !== 'false' &&
        Boolean((process.env.OPENAI_API_KEY || process.env.OPENROUTER_API_KEY || '').trim());

      if (allowSemantic && query.length >= 4 && !isHashLikeQuery(query)) {
        queryEmbedding = await Promise.race<number[] | null>([
          embedMemoryText(query).catch(() => null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), SEARCH_EMBED_TIMEOUT_MS)),
        ]);
      }

      const [results, counts, queueStats] = await Promise.all([
        this.store.searchIndex({
          roomKey,
          query,
          filter,
          queryEmbedding,
          limit,
          beforeClock,
        }),
        this.store.getCategoryCounts(roomKey),
        this.queue.getStats(roomKey).catch(() => ({
          pending: 0,
          processing: 0,
          done: 0,
          deadLetter: 0,
        })),
      ]);

      return {
        ok: true,
        schemaReady: true,
        query,
        filter,
        results,
        counts,
        queue: queueStats,
      };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        500
      );
    }
  }

  @Get('dag/window')
  async getDagWindow(
    @Query('aroundNodeId') aroundNodeId?: string,
    @Query('beforeClock') beforeClockRaw?: string,
    @Query('before') beforeRaw?: string,
    @Query('after') afterRaw?: string,
    @Query('limit') limitRaw?: string
  ) {
    try {
      const user = requireUser();
      const { roomKey } = await resolveUserRoom(user);
      if (!roomKey) {
        return {
          ok: true,
          schemaReady: false,
          messages: [],
          focusNodeId: null,
          hasOlder: false,
          hasNewer: false,
        };
      }

      if (!isSupabaseChatDagEnabled()) {
        return {
          ok: true,
          schemaReady: false,
          mode: 'local_memwal',
          messages: [],
          focusNodeId: null,
          hasOlder: false,
          hasNewer: false,
        };
      }

      const schema = await this.store.checkSchemaReady();
      if (!schema.schemaReady) {
        return {
          ok: true,
          schemaReady: false,
          messages: [],
          focusNodeId: null,
          hasOlder: false,
          hasNewer: false,
        };
      }

      const beforeClock =
        beforeClockRaw && Number.isFinite(Number(beforeClockRaw))
          ? Number(beforeClockRaw)
          : null;

      const win = await this.store.getDagWindow({
        roomKey,
        aroundNodeId: aroundNodeId ? String(aroundNodeId).trim() : null,
        beforeClock,
        before: Number(beforeRaw) || 20,
        after: Number(afterRaw) || 20,
        limit: Number(limitRaw) || 50,
      });

      const visibleNodes = win.nodes.filter((n) => n.nodeKind !== 'vault_event');

      return {
        ok: true,
        schemaReady: true,
        focusNodeId: win.focusNodeId,
        hasOlder: win.hasOlder,
        hasNewer: win.hasNewer,
        oldestClock: win.oldestClock,
        newestClock: win.newestClock,
        messages: visibleNodes.map(mapDagNodeToChatMessage),
      };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        500
      );
    }
  }

  @Post('dag/backfill')
  @HttpCode(200)
  async backfillDagFromUserRecord() {
    try {
      const user = requireUser();
      const { roomKey, record, vaultId } = await resolveUserRoom(user);
      if (!isSupabaseChatDagEnabled()) {
        return {
          ok: true,
          schemaReady: false,
          mode: 'local_memwal',
          ingestedCount: 0,
          indexedCount: 0,
        };
      }
      const schema = await this.store.checkSchemaReady();
      if (!schema.schemaReady || !roomKey) {
        return {
          ok: true,
          schemaReady: schema.schemaReady,
          ingestedCount: 0,
          indexedCount: 0,
        };
      }

      const legacyMsgs = parseLegacyMessages(record?.chat_messages_json);
      const ingested =
        legacyMsgs.length > 0
          ? await this.stream.emitAndWait({
              type: 'CLIENT_MESSAGES_SYNCED',
              roomKey,
              userAddress: record?.user_address || user.address || null,
              userGmail: user.gmail || record?.gmail_email || null,
              vaultId,
              source: 'backfill',
              messages: legacyMsgs,
            })
          : [];

      const drained = await this.indexer.drainUntilEmpty(25);
      const [counts, queueStats] = await Promise.all([
        this.store.getRoomCounts(roomKey),
        this.queue.getStats(roomKey),
      ]);

      return {
        ok: true,
        schemaReady: true,
        ingestedCount: ingested.filter((r) => r.inserted).length,
        drainedJobs: drained,
        nodeCount: counts.nodeCount,
        indexedCount: counts.indexedCount,
        queue: queueStats,
      };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        500
      );
    }
  }

  @Get('dag/status')
  async getPipelineStatus() {
    try {
      const user = requireUser();
      const { roomKey } = await resolveUserRoom(user);
      if (!isSupabaseChatDagEnabled()) {
        return {
          ok: true,
          schemaReady: false,
          mode: 'local_memwal',
          roomKey: roomKey || null,
          nodeCount: 0,
          indexedCount: 0,
          queue: { pending: 0, processing: 0, done: 0, deadLetter: 0 },
        };
      }
      const schema = await this.store.checkSchemaReady();
      if (!schema.schemaReady || !roomKey) {
        return {
          ok: true,
          schemaReady: false,
          missingReason: schema.missingReason,
          roomKey: roomKey || null,
          nodeCount: 0,
          indexedCount: 0,
          queue: { pending: 0, processing: 0, done: 0, deadLetter: 0 },
        };
      }

      const [counts, queueStats] = await Promise.all([
        this.store.getRoomCounts(roomKey),
        this.queue.getStats(roomKey),
      ]);

      return {
        ok: true,
        schemaReady: true,
        roomKey,
        nodeCount: counts.nodeCount,
        indexedCount: counts.indexedCount,
        queue: queueStats,
      };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        500
      );
    }
  }

  @Post('memwal/push')
  @HttpCode(200)
  async pushMemWalSegments(
    @Body() body: Record<string, any>,
    @Headers('x-session-id') originSessionId?: string
  ) {
    try {
      const user = requireUser();
      const { roomKey, record, vaultId } = await resolveUserRoom(user);
      if (!roomKey) {
        throw new HttpException({ ok: false, error: 'Unable to resolve canonical user room.' }, 400);
      }

      const rawSegments = Array.isArray(body?.segments) ? body.segments : [];
      const segments: PortableChatDagSegment[] = rawSegments
        .filter((s: any) => s && typeof s === 'object' && Array.isArray(s.nodes) && s.nodes.length > 0)
        .slice(0, 20)
        .map((s: any) => {
          const segCreatedAtMs = Number(s.createdAtMs || Date.now());
          return {
            segmentId: String(s.segmentId || '').slice(0, 64),
            roomKey: resolveScopedSegmentRoomKey(roomKey, s.roomKey),
            minClock: Number(s.minClock || 0),
            maxClock: Number(s.maxClock || 0),
            createdAtMs: Number.isFinite(segCreatedAtMs) && segCreatedAtMs > 0 ? segCreatedAtMs : Date.now(),
            nodes: normalizeSegmentNodeTimestamps(s.nodes, segCreatedAtMs),
            edges: Array.isArray(s.edges) ? s.edges : [],
          };
        });

      if (segments.length === 0) {
        return { ok: true, canonicalRoomKey: roomKey, durable: true, acceptedSegments: [] };
      }

      const pushed = await this.memwalSync.pushSegments({
        roomKey,
        userAddress: record?.user_address || user.address || null,
        userGmail: user.gmail || record?.gmail_email || null,
        record,
        segments,
      });

      if (pushed.acceptedSegments.length > 0) {
        this.vaultGateway?.notifyUserChatUpdated({
          gmail: user.gmail || record?.gmail_email || null,
          address: record?.user_address || user.address || null,
          identityId: vaultId,
          source: 'memwal_sync',
          originSessionId: originSessionId?.trim() || null,
        });
      }

      return {
        ok: true,
        canonicalRoomKey: pushed.canonicalRoomKey,
        accountId: pushed.accountId,
        namespace: pushed.namespace,
        durable: pushed.durable,
        serverCursor: pushed.serverCursor,
        acceptedSegments: pushed.acceptedSegments,
      };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        500
      );
    }
  }

  @Post('memwal/pull')
  @HttpCode(200)
  async pullMemWalSegmentsPost(@Body() body: Record<string, any>) {
    try {
      const user = requireUser();
      const { roomKey, aliasRoomKeys, record } = await resolveUserRoom(user);
      if (!roomKey) {
        return {
          ok: true,
          provisioned: false,
          canonicalRoomKey: null,
          segments: [],
          scannedSegmentIds: [],
          durableSegmentIds: [],
          nextCursor: null,
          olderCursor: null,
          highWaterCursor: null,
          hasMore: false,
          chatConversations: [],
          deletedConversationIds: [],
        };
      }
      const cursor = typeof body?.cursor === 'string' && body.cursor.trim() ? body.cursor.trim() : null;
      const knownSegmentIds = Array.isArray(body?.knownSegmentIds)
        ? body.knownSegmentIds.map((s: unknown) => String(s)).slice(0, 5000)
        : [];
      const includeInventory = Boolean(body?.includeInventory);
      const limitRaw = Number(body?.limit);
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 250) : undefined;

      const pulled = await this.memwalSync.pullSegments({
        roomKey,
        aliasRoomKeys,
        userAddress: record?.user_address || user.address || null,
        userGmail: user.gmail || record?.gmail_email || null,
        record,
        cursor,
        knownSegmentIds,
        includeInventory,
        ...(limit ? { limit } : {}),
      });

      let chatConversations: Array<Record<string, any>> = [];
      let deletedConversationIds: string[] = [];
      if (record?.preferences_json) {
        try {
          const prefs = JSON.parse(record.preferences_json);
          if (prefs && typeof prefs === 'object') {
            if (Array.isArray(prefs.chatConversations)) {
              chatConversations = prefs.chatConversations;
            }
            if (Array.isArray(prefs.deletedConversationIds)) {
              deletedConversationIds = prefs.deletedConversationIds.map((id: unknown) => String(id));
            }
          }
        } catch {
          // ignore malformed preferences JSON
        }
      }

      return {
        ok: true,
        ...pulled,
        chatConversations,
        deletedConversationIds,
      };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        500
      );
    }
  }

  @Get('memwal/pull')
  async pullMemWalSegmentsGet(@Query('cursor') cursorRaw?: string) {
    return this.pullMemWalSegmentsPost({ cursor: cursorRaw });
  }

  // =========================================================================
  // WhatsApp-style Scheduled MemWal Cloud Backup (Daily / Weekly / Monthly)
  // Pay with ANY asset in wallet — system auto-converts exact WAL equivalent
  // =========================================================================

  @Get('memwal/backup/status')
  async getMemWalBackupStatus() {
    try {
      const user = requireUser();
      const status = await this.memwalBackup.getBackupStatus(user);
      return { ok: true, ...status };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        500
      );
    }
  }

  @Post('memwal/backup/config')
  @HttpCode(200)
  async updateMemWalBackupConfig(@Body() body: Record<string, any>) {
    try {
      const user = requireUser();
      if (body?.frequency !== undefined && !isValidBackupFrequency(body.frequency)) {
        throw new HttpException(
          { ok: false, error: 'Invalid backup frequency. Choose off, daily, weekly, or monthly.' },
          400
        );
      }
      const status = await this.memwalBackup.updateBackupConfig(user, {
        ...(body?.frequency !== undefined ? { frequency: body.frequency } : {}),
        ...(body?.preferredHourUtc !== undefined
          ? { preferredHourUtc: Number(body.preferredHourUtc) }
          : {}),
        ...(typeof body?.paymentAsset === 'string' && body.paymentAsset.trim()
          ? { paymentAsset: body.paymentAsset.trim() }
          : {}),
        ...(typeof body?.includeMemory === 'boolean'
          ? { includeMemory: body.includeMemory }
          : {}),
      });
      return { ok: true, ...status };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        400
      );
    }
  }

  @Post('memwal/backup/payment/prepare')
  @HttpCode(200)
  async prepareMemWalBackupPayment(@Body() body: Record<string, any>) {
    try {
      const user = requireUser();
      const prepared = await this.memwalBackup.prepareBackupPayment(user, {
        asset: typeof body?.asset === 'string' ? body.asset.trim() : undefined,
        backupCount: body?.backupCount !== undefined ? Number(body.backupCount) : 1,
        mode: body?.mode === 'topup_reserve' ? 'topup_reserve' : 'backup_now',
      });
      return { ok: true, ...prepared };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        400
      );
    }
  }

  @Post('memwal/backup/payment/execute')
  @HttpCode(200)
  async executeMemWalBackupPayment(@Body() body: Record<string, any>) {
    try {
      const user = requireUser();
      const sendTicket = String(body?.sendTicket || '').trim();
      const txBytesBase64 = String(body?.txBytesBase64 || '').trim();
      const passkeySignature = String(body?.passkeySignature || '').trim();
      if (!sendTicket || !txBytesBase64 || !passkeySignature) {
        throw new HttpException(
          { ok: false, error: 'Missing sendTicket, txBytesBase64, or passkeySignature.' },
          400
        );
      }
      const res = await this.memwalBackup.executeBackupPayment(user, {
        sendTicket,
        txBytesBase64,
        passkeySignature,
        quote: body?.quote && typeof body.quote === 'object' ? body.quote : {},
      });
      return { ok: true, ...res };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        400
      );
    }
  }

  @Post('memwal/backup/run-now')
  @HttpCode(200)
  async runMemWalBackupNow() {
    try {
      const user = requireUser();
      const res = await this.memwalBackup.runManualBackupFromReserve(user);
      return res;
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new HttpException(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        400
      );
    }
  }
}
