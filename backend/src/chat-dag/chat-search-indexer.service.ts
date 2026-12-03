import crypto from 'node:crypto';
import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { embedMemoryText } from '../memory/embedding.service.js';
import { extractSearchDocumentFromDagNode } from './chat-dag.extractor.js';
import { SupabaseChatDagStore } from './chat-dag.store.js';
import { ChatIngestQueueService } from './chat-ingest-queue.service.js';
import type {
  ChatDagStorePort,
  ChatIngestQueueJob,
  ChatIngestQueuePort,
  ChatSearchDocument,
} from './chat-dag.types.js';

const SAFETY_POLL_INTERVAL_MS = 15_000;
const BATCH_SIZE = 25;
const LEASE_SECONDS = 60;

export interface ChatSearchIndexerDeps {
  embedFn?: (text: string) => Promise<number[]>;
  enableEmbeddings?: boolean;
  disableBackgroundLoop?: boolean;
}

/**
 * Stage 3 — Async Indexer Layer.
 *
 * Drains `chat_ingest_queue` batches (`FOR UPDATE SKIP LOCKED`), walks 1-hop DAG
 * parent/child context, writes deterministic GIN `tsvector` + `pg_trgm` + transaction
 * facet search documents immediately, and optionally backfills `pgvector(1536)` embeddings
 * asynchronously without ever blocking deterministic search availability.
 */
@Injectable()
export class ChatSearchIndexerService implements OnModuleInit, OnModuleDestroy {
  private readonly workerId = `indexer-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private draining = false;
  private nudgeQueued = false;
  private destroyed = false;
  private deps: ChatSearchIndexerDeps = {};

  constructor(
    private readonly store: SupabaseChatDagStore,
    private readonly queue: ChatIngestQueueService
  ) {}

  static createForTest(
    store: ChatDagStorePort,
    queue: ChatIngestQueuePort,
    deps: ChatSearchIndexerDeps = {}
  ): ChatSearchIndexerService {
    const svc = new ChatSearchIndexerService(
      store as unknown as SupabaseChatDagStore,
      queue as unknown as ChatIngestQueueService
    );
    svc.deps = { disableBackgroundLoop: true, ...deps };
    return svc;
  }

  onModuleInit(): void {
    const supabaseDagEnabled =
      (process.env.CHAT_DAG_SUPABASE_ENABLED || 'false').trim().toLowerCase() === 'true';
    if (this.deps.disableBackgroundLoop || process.env.NODE_ENV === 'test' || !supabaseDagEnabled) {
      return;
    }
    this.pollTimer = setInterval(() => {
      this.nudge();
    }, SAFETY_POLL_INTERVAL_MS);
    this.pollTimer.unref?.();
    // Initial non-blocking catch-up sweep
    setTimeout(() => this.nudge(), 1200).unref?.();
  }

  onModuleDestroy(): void {
    this.destroyed = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  /**
   * Event-driven wakeup called by `ChatEventStreamService` immediately after a DAG node
   * + outbox job is committed, keeping end-to-end indexing latency under ~50-100ms.
   */
  nudge(): void {
    if (this.destroyed) return;
    if (this.draining) {
      this.nudgeQueued = true;
      return;
    }
    void this.drainUntilEmpty().catch((err) => {
      console.warn(
        '[ChatSearchIndexer] background drain error:',
        err instanceof Error ? err.message : String(err)
      );
    });
  }

  async drainUntilEmpty(maxBatches = 12): Promise<number> {
    if (this.draining) {
      this.nudgeQueued = true;
      return 0;
    }
    this.draining = true;
    let totalProcessed = 0;
    try {
      for (let i = 0; i < maxBatches && !this.destroyed; i += 1) {
        const count = await this.drainOnce();
        totalProcessed += count;
        if (count < BATCH_SIZE) break;
      }
    } finally {
      this.draining = false;
      if (this.nudgeQueued && !this.destroyed) {
        this.nudgeQueued = false;
        setImmediate(() => this.nudge());
      }
    }
    return totalProcessed;
  }

  async drainOnce(): Promise<number> {
    const supabaseDagEnabled =
      this.deps.disableBackgroundLoop === true ||
      (process.env.CHAT_DAG_SUPABASE_ENABLED || 'false').trim().toLowerCase() === 'true';
    if (!supabaseDagEnabled) return 0;

    const schema = await this.store.checkSchemaReady();
    if (!schema.schemaReady) return 0;

    const jobs = await this.queue.claimBatch(this.workerId, BATCH_SIZE, LEASE_SECONDS);
    if (jobs.length === 0) return 0;

    // Group claimed jobs by roomKey so DAG + 1-hop neighbor fetches execute in 1 batched query per room
    const jobsByRoom = new Map<string, ChatIngestQueueJob[]>();
    for (const job of jobs) {
      const list = jobsByRoom.get(job.roomKey) || [];
      list.push(job);
      jobsByRoom.set(job.roomKey, list);
    }

    const ackIds: number[] = [];
    const embeddingBackfillCandidates: ChatSearchDocument[] = [];

    for (const [roomKey, roomJobs] of jobsByRoom.entries()) {
      let neighborsMap: Map<string, any>;
      try {
        neighborsMap = await this.store.getNodesWithNeighborsBatch(
          roomKey,
          roomJobs.map((j) => j.nodeId)
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        for (const job of roomJobs) {
          await this.queue.nack(job.id, msg, job.attempts, job.maxAttempts).catch(() => {});
        }
        continue;
      }

      for (const job of roomJobs) {
        const entry = neighborsMap.get(job.nodeId);
        if (!entry) {
          // Node deleted or superseded; ack idempotently
          ackIds.push(job.id);
          continue;
        }

        try {
          const doc = extractSearchDocumentFromDagNode(entry.node, {
            parents: entry.parents,
            children: entry.children,
          });
          // Phase 1: Immediate deterministic index write (GIN tsvector + pg_trgm + facets)
          await this.store.upsertSearchIndexDocument(doc, null);
          ackIds.push(job.id);

          if (this.shouldGenerateEmbeddings()) {
            embeddingBackfillCandidates.push(doc);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          await this.queue.nack(job.id, msg, job.attempts, job.maxAttempts).catch(() => {});
        }
      }
    }

    if (ackIds.length > 0) {
      await this.queue.ack(ackIds);
    }

    // Phase 2: Optional non-blocking pgvector semantic embedding enrichment
    if (embeddingBackfillCandidates.length > 0) {
      void this.backfillEmbeddingsAsync(embeddingBackfillCandidates);
    }

    return jobs.length;
  }

  private shouldGenerateEmbeddings(): boolean {
    if (this.deps.enableEmbeddings !== undefined) {
      return this.deps.enableEmbeddings;
    }
    const flag = (process.env.CHAT_SEARCH_ENABLE_EMBEDDINGS || 'true').trim().toLowerCase();
    if (flag === 'false' || flag === '0' || flag === 'off') return false;
    return Boolean((process.env.OPENAI_API_KEY || process.env.OPENROUTER_API_KEY || '').trim());
  }

  private async backfillEmbeddingsAsync(docs: ChatSearchDocument[]): Promise<void> {
    const embedFn = this.deps.embedFn || embedMemoryText;
    for (const doc of docs) {
      if (this.destroyed) break;
      const semanticInput = [
        doc.receiptSummary?.title || '',
        doc.contentText,
        doc.causalContextText,
        doc.assets.join(' '),
        doc.counterparties.join(' '),
      ]
        .filter(Boolean)
        .join(' — ')
        .trim();
      if (semanticInput.length < 8) continue;
      try {
        const vec = await embedFn(semanticInput);
        if (vec && vec.length > 0) {
          await this.store.updateSearchIndexEmbedding(doc.nodeId, vec);
        }
      } catch {
        // Non-fatal: deterministic GIN FTS + pg_trgm + facet search is already indexed & live
      }
    }
  }
}
