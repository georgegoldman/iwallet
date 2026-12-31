import crypto from 'node:crypto';
import { Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { Subject, Subscription, catchError, concatMap, groupBy, mergeMap, of } from 'rxjs';
import type { ExecutionReceipt } from '../agent/receipts.js';
import {
  VaultEventListenerService,
  type VaultSystemEvent,
} from '../vault-worker/vault-event-listener.service.js';
import { VaultEventsGateway } from '../vault-worker/vault-events.gateway.js';
import { getUserRecordByAddressOrEmail } from '../user_data.js';
import {
  computeDagContentHash,
  inferNodeKindFromMessage,
  resolveCanonicalRoomKey,
} from './chat-dag.extractor.js';
import { SupabaseChatDagStore } from './chat-dag.store.js';
import { ChatSearchIndexerService } from './chat-search-indexer.service.js';
import type {
  ChatDagStorePort,
  ChatIngestionEvent,
  IngestDagNodeResult,
} from './chat-dag.types.js';

interface StreamEnvelope {
  event: ChatIngestionEvent;
  resolve?: (results: IngestDagNodeResult[]) => void;
  reject?: (err: unknown) => void;
}

/**
 * Stage 1 — Streaming Layer.
 *
 * Accepts non-blocking chat, voice, ZK receipt, client sync, and on-chain Sui vault events
 * on a partitioned RxJS stream (`groupBy(roomKey)` -> `concatMap`). Serializes DAG head
 * updates per room without blocking other users, commits causal DAG nodes + edges + queue
 * outbox entries atomically, nudges the async indexer (<50ms latency), and pushes live WS
 * notifications across connected devices.
 */
@Injectable()
export class ChatEventStreamService implements OnModuleInit, OnModuleDestroy {
  private readonly stream$ = new Subject<StreamEnvelope>();
  private streamSub: Subscription | null = null;
  private vaultUnsub: (() => void) | null = null;
  private isTestInstance = false;

  constructor(
    private readonly store: SupabaseChatDagStore,
    private readonly indexer: ChatSearchIndexerService,
    @Optional() private readonly vaultListener?: VaultEventListenerService,
    @Optional() private readonly vaultGateway?: VaultEventsGateway
  ) {
    this.startStreamPipeline();
  }

  static createForTest(
    store: ChatDagStorePort,
    indexer: ChatSearchIndexerService
  ): ChatEventStreamService {
    const svc = new ChatEventStreamService(
      store as unknown as SupabaseChatDagStore,
      indexer,
      undefined,
      undefined
    );
    svc.isTestInstance = true;
    return svc;
  }

  private isSupabasePipelineEnabled(): boolean {
    if (this.isTestInstance) return true;
    return (process.env.CHAT_DAG_SUPABASE_ENABLED || 'false').trim().toLowerCase() === 'true';
  }

  onModuleInit(): void {
    if (!this.isSupabasePipelineEnabled()) return;
    if (this.vaultListener && !this.vaultUnsub) {
      this.vaultUnsub = this.vaultListener.subscribe((evt) => {
        void this.handleVaultSystemEvent(evt);
      });
    }
  }

  onModuleDestroy(): void {
    if (this.vaultUnsub) {
      this.vaultUnsub();
      this.vaultUnsub = null;
    }
    if (this.streamSub) {
      this.streamSub.unsubscribe();
      this.streamSub = null;
    }
    this.stream$.complete();
  }

  private startStreamPipeline(): void {
    this.streamSub = this.stream$
      .pipe(
        groupBy((env) => env.event.roomKey.toLowerCase().trim()),
        mergeMap((room$) =>
          room$.pipe(
            concatMap(async (env) => {
              try {
                const results = await this.processEvent(env.event);
                env.resolve?.(results);
              } catch (err) {
                if (env.reject) {
                  env.reject(err);
                } else {
                  console.warn(
                    '[ChatEventStream] ingestion error:',
                    err instanceof Error ? err.message : String(err)
                  );
                }
              }
            }),
            catchError((err) => {
              console.warn(
                '[ChatEventStream] room stream error:',
                err instanceof Error ? err.message : String(err)
              );
              return of(undefined);
            })
          )
        )
      )
      .subscribe();
  }

  /** Non-blocking fire-and-forget stream ingress (used on hot API/WS paths). */
  emit(event: ChatIngestionEvent): void {
    if (!this.isSupabasePipelineEnabled()) return;
    if (!event.roomKey || !event.roomKey.trim()) return;
    this.stream$.next({ event });
  }

  /** Awaits DAG persistence + queue outbox commit (used by backfill & deterministic tests). */
  emitAndWait(event: ChatIngestionEvent): Promise<IngestDagNodeResult[]> {
    if (!this.isSupabasePipelineEnabled()) return Promise.resolve([]);
    if (!event.roomKey || !event.roomKey.trim()) return Promise.resolve([]);
    return new Promise((resolve, reject) => {
      this.stream$.next({ event, resolve, reject });
    });
  }

  private async handleVaultSystemEvent(evt: VaultSystemEvent): Promise<void> {
    if (!evt?.identityId || !evt?.txDigest) return;
    try {
      const rec = await getUserRecordByAddressOrEmail(evt.identityId).catch(() => null);
      const roomKey = resolveCanonicalRoomKey({
        userAddress: rec?.user_address || evt.sender,
        gmail: rec?.gmail_email,
        vaultId: evt.identityId,
      });
      if (!roomKey) return;

      this.emit({
        type: 'VAULT_CHAIN_EVENT_OBSERVED',
        roomKey,
        userAddress: rec?.user_address || evt.sender || null,
        userGmail: rec?.gmail_email || null,
        vaultId: evt.identityId,
        txDigest: evt.txDigest,
        kind: evt.kind,
        moveEventName: evt.moveEventName,
        symbol: evt.symbol,
        amountFormatted: evt.amountFormatted,
        counterparty: evt.counterparty,
        createdAtMs: Date.parse(evt.timestamp) || Date.now(),
      });
    } catch {
      // Non-fatal
    }
  }

  private async processEvent(event: ChatIngestionEvent): Promise<IngestDagNodeResult[]> {
    const schema = await this.store.checkSchemaReady();
    if (!schema.schemaReady) return [];

    const roomKey = event.roomKey.toLowerCase().trim();
    const results: IngestDagNodeResult[] = [];
    let anyQueued = false;

    if (event.type === 'AGENT_TURN_CREATED') {
      const baseMs = event.createdAtMs || Date.now();
      const displayTs = event.displayTimestamp || new Date(baseMs).toISOString();
      const txOnlyReceipts = filterTxReceipts(event.receipts);

      let userNodeId: string | undefined;
      if (event.userText && event.userText.trim()) {
        const uNodeId = event.userNodeId || crypto.randomUUID();
        const uHash = computeDagContentHash({
          role: 'user',
          nodeKind: 'user_prompt',
          contentText: event.userText,
          ordinalKey: event.userNodeId || String(Math.floor(baseMs / 1000)),
        });
        const uRes = await this.store.ingestNodeAtomic({
          nodeId: uNodeId,
          roomKey,
          userAddress: event.userAddress,
          userGmail: event.userGmail,
          vaultId: event.vaultId,
          nodeKind: 'user_prompt',
          role: 'user',
          edgeKind: 'follows',
          createdAtMs: baseMs,
          displayTimestamp: displayTs,
          contentText: event.userText.trim(),
          payload: {},
          contentHash: uHash,
          source: event.source,
          sessionId: event.sessionId,
        });
        userNodeId = uRes.nodeId;
        results.push(uRes);
        if (uRes.queued) anyQueued = true;
      }

      if (event.agentText && event.agentText.trim()) {
        const aNodeId = event.agentNodeId || crypto.randomUUID();
        const aKind = inferNodeKindFromMessage({
          role: 'agent',
          receipts: txOnlyReceipts,
          charts: event.charts,
          pendingZkIntentId: event.pendingZkIntentId,
        });
        const digests = extractReceiptDigests(txOnlyReceipts);
        const aHash = computeDagContentHash({
          role: 'agent',
          nodeKind: aKind,
          contentText: event.agentText,
          txDigests: digests,
          ordinalKey: event.agentNodeId || (digests.length > 0 ? undefined : String(Math.floor(baseMs / 1000))),
        });

        const aRes = await this.store.ingestNodeAtomic({
          nodeId: aNodeId,
          roomKey,
          userAddress: event.userAddress,
          userGmail: event.userGmail,
          vaultId: event.vaultId,
          nodeKind: aKind,
          role: 'agent',
          parentIds: userNodeId ? [userNodeId] : undefined,
          edgeKind: txOnlyReceipts.length > 0 ? 'executes' : 'replies_to',
          createdAtMs: baseMs + 1,
          displayTimestamp: displayTs,
          contentText: event.agentText.trim(),
          payload: {
            ...(event.steps && event.steps.length > 0 ? { steps: event.steps } : {}),
            ...(txOnlyReceipts.length > 0 ? { receipts: txOnlyReceipts } : {}),
            ...(event.charts && event.charts.length > 0 ? { charts: event.charts } : {}),
            ...(event.pendingZkIntentId ? { pendingZkIntentId: event.pendingZkIntentId } : {}),
          },
          contentHash: aHash,
          source: event.source,
          sessionId: event.sessionId,
        });
        results.push(aRes);
        if (aRes.queued) anyQueued = true;
      }
    } else if (event.type === 'ZK_RECEIPT_CONFIRMED') {
      const nowMs = event.createdAtMs || Date.now();
      const displayTs = event.displayTimestamp || new Date(nowMs).toISOString();
      const receipts = filterTxReceipts([event.receipt]);
      const digests = extractReceiptDigests(receipts);

      // Link causally to the originating pending ZK intent node (and its parent user prompt!)
      const parentIds: string[] = [];
      if (event.intentId) {
        const intentNode = await this.store.findNodeByPendingZkIntentId(roomKey, event.intentId);
        if (intentNode) {
          parentIds.push(intentNode.nodeId);
          for (const pid of intentNode.parentIds) {
            if (!parentIds.includes(pid)) parentIds.push(pid);
          }
        }
      }

      const nodeId = event.intentId ? `zktx_${event.intentId}` : crypto.randomUUID();
      const contentHash = computeDagContentHash({
        role: 'agent',
        nodeKind: 'tx_receipt',
        contentText: event.summaryText,
        txDigests: digests,
      });

      const res = await this.store.ingestNodeAtomic({
        nodeId,
        roomKey,
        userAddress: event.userAddress,
        userGmail: event.userGmail,
        vaultId: event.vaultId,
        nodeKind: 'tx_receipt',
        role: 'agent',
        parentIds: parentIds.length > 0 ? parentIds : undefined,
        edgeKind: 'executes',
        createdAtMs: nowMs,
        displayTimestamp: displayTs,
        contentText: event.summaryText,
        payload: {
          receipts,
          zkAction: event.action,
          ...(event.intentId ? { resolvedZkIntentId: event.intentId } : {}),
        },
        contentHash,
        source: 'zk_execute',
        sessionId: event.sessionId,
      });
      results.push(res);
      if (res.queued) anyQueued = true;
    } else if (event.type === 'VAULT_CHAIN_EVENT_OBSERVED') {
      const existingReceiptNodes = await this.store.findNodesByTxDigest(roomKey, event.txDigest);
      if (existingReceiptNodes.length === 0) {
        // Only correlate on-chain vault events that belong to a chat transaction
        // (keeps pure external chain noise out of the chat DAG while enriching chat receipts!)
        return [];
      }

      const nowMs = event.createdAtMs || Date.now();
      const nodeId = `vaultevt_${event.txDigest}_${event.moveEventName}`.slice(0, 96);
      const summary = `Confirmed ${event.moveEventName}${event.amountFormatted ? ` (${event.amountFormatted})` : ''} on Sui • ${event.txDigest}`;
      const contentHash = computeDagContentHash({
        role: 'system',
        nodeKind: 'vault_event',
        contentText: summary,
        txDigests: [event.txDigest],
      });

      const res = await this.store.ingestNodeAtomic({
        nodeId,
        roomKey,
        userAddress: event.userAddress,
        userGmail: event.userGmail,
        vaultId: event.vaultId,
        nodeKind: 'vault_event',
        role: 'system',
        parentIds: existingReceiptNodes.map((n) => n.nodeId),
        edgeKind: 'correlates_tx',
        createdAtMs: nowMs,
        contentText: summary,
        payload: {
          vaultEvent: {
            kind: event.kind,
            moveEventName: event.moveEventName,
            txDigest: event.txDigest,
            symbol: event.symbol,
            amountFormatted: event.amountFormatted,
            counterparty: event.counterparty,
            identityId: event.vaultId,
          },
        },
        contentHash,
        source: 'vault_event',
      });
      results.push(res);
      if (res.queued) anyQueued = true;
    } else if (event.type === 'CLIENT_MESSAGES_SYNCED') {
      let prevNodeId: string | undefined;
      const legacyOccurrenceCounter = new Map<string, number>();
      for (let idx = 0; idx < event.messages.length; idx += 1) {
        const m = event.messages[idx];
        if (!m || typeof m !== 'object') continue;
        const text = String(m.text || '').trim();
        const role = String(m.role || '').toLowerCase() === 'user' ? 'user' : 'agent';
        if (!text) continue;

        const txOnlyReceipts = filterTxReceipts(m.receipts);
        const charts = Array.isArray(m.charts) ? m.charts : [];
        const nodeKind = inferNodeKindFromMessage({
          role,
          receipts: txOnlyReceipts,
          charts,
          pendingZkIntentId: typeof m.pendingZkIntentId === 'string' ? m.pendingZkIntentId : undefined,
        });
        const digests = extractReceiptDigests(txOnlyReceipts);
        const rawId = typeof m.id === 'string' && m.id.trim() ? m.id.trim() : '';
        const hasExplicitMs = typeof m.createdAtMs === 'number' && Number.isFinite(m.createdAtMs);
        const createdAtMs = hasExplicitMs
          ? (m.createdAtMs as number)
          : Date.now() - (event.messages.length - idx) * 1000;
        const displayTs = typeof m.timestamp === 'string' ? m.timestamp.trim() : '';

        // Position-independent ordinal key for ID-less legacy messages so array window shifts
        // NEVER mint new `legacy_*` nodes or duplicate rows in `chat_dag_nodes` / `chat_ingest_queue`.
        let stableOrdinalKey = rawId;
        if (!stableOrdinalKey) {
          const baseKey = `${role}::${text}::${hasExplicitMs ? `ms:${m.createdAtMs}` : `ts:${displayTs}`}`;
          const occ = legacyOccurrenceCounter.get(baseKey) ?? 0;
          legacyOccurrenceCounter.set(baseKey, occ + 1);
          stableOrdinalKey = hasExplicitMs ? `ms:${m.createdAtMs}#${occ}` : `ts:${displayTs}#${occ}`;
        }

        const contentHash = computeDagContentHash({
          role,
          nodeKind,
          contentText: text,
          txDigests: digests,
          ordinalKey: stableOrdinalKey,
        });
        const nodeId = rawId || `legacy_${contentHash.slice(0, 20)}`;

        const res = await this.store.ingestNodeAtomic({
          nodeId,
          roomKey,
          userAddress: event.userAddress,
          userGmail: event.userGmail,
          vaultId: event.vaultId,
          nodeKind,
          role,
          parentIds: prevNodeId ? [prevNodeId] : undefined,
          edgeKind:
            role === 'agent'
              ? txOnlyReceipts.length > 0
                ? 'executes'
                : 'replies_to'
              : 'follows',
          createdAtMs,
          displayTimestamp: typeof m.timestamp === 'string' ? m.timestamp : null,
          contentText: text,
          payload: {
            ...(Array.isArray(m.steps) && m.steps.length > 0 ? { steps: m.steps } : {}),
            ...(txOnlyReceipts.length > 0 ? { receipts: txOnlyReceipts } : {}),
            ...(charts.length > 0 ? { charts } : {}),
            ...(m.workerTrace ? { workerTrace: m.workerTrace } : {}),
            ...(m.pendingZkIntentId ? { pendingZkIntentId: m.pendingZkIntentId } : {}),
          },
          contentHash,
          source: event.source,
          sessionId: typeof m.sessionId === 'string' ? m.sessionId : null,
        });
        prevNodeId = res.nodeId;
        results.push(res);
        if (res.queued) anyQueued = true;
      }
    }

    if (anyQueued) {
      this.indexer.nudge();
      if (event.type === 'ZK_RECEIPT_CONFIRMED') {
        this.vaultGateway?.notifyUserChatUpdated({
          gmail: event.userGmail,
          address: event.userAddress,
          identityId: event.vaultId,
          source: 'zk_receipt_dag',
        });
      }
    }

    return results;
  }
}

function filterTxReceipts(raw: unknown): ExecutionReceipt[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (r): r is ExecutionReceipt =>
      Boolean(
        r &&
          typeof r === 'object' &&
          ((Array.isArray((r as ExecutionReceipt).transactions) &&
            (r as ExecutionReceipt).transactions.some((tx) => Boolean(tx?.suiscanUrl || tx?.digest))) ||
            (Array.isArray((r as ExecutionReceipt).previewImageUrls) &&
              (r as ExecutionReceipt).previewImageUrls!.length > 0) ||
            (Array.isArray((r as ExecutionReceipt).objects) &&
              (r as ExecutionReceipt).objects.some((obj) =>
                /linq\s+(?:offramp\s+)?order\s+id/i.test(String(obj?.label || ''))
              )) ||
            (Array.isArray((r as ExecutionReceipt).metrics) &&
              (r as ExecutionReceipt).metrics.some((m) =>
                /virtual\s+account\s*\(nuban\)|nuban\s+account/i.test(String(m?.label || ''))
              )))
      )
  );
}

function extractReceiptDigests(receipts: ExecutionReceipt[]): string[] {
  const out: string[] = [];
  for (const r of receipts) {
    for (const tx of r.transactions || []) {
      if (tx?.digest) out.push(String(tx.digest).trim());
    }
  }
  return out;
}
