import { Injectable } from '@nestjs/common';
import { sb } from '../supabase.js';
import { isMissingChatDagSchemaError } from './chat-dag.store.js';
import type {
  ChatIngestQueueJob,
  ChatIngestQueuePort,
  ChatIngestQueueStats,
} from './chat-dag.types.js';

/**
 * Stage 2 — Durable Queue Layer.
 *
 * Implements `ChatIngestQueuePort` on top of the PostgreSQL transactional outbox table
 * (`chat_ingest_queue`), claiming batches via `FOR UPDATE SKIP LOCKED` with stale-lease
 * recovery, exponential retry backoff, and dead-letter transition.
 */
@Injectable()
export class ChatIngestQueueService implements ChatIngestQueuePort {
  async claimBatch(
    workerId: string,
    batchSize = 25,
    leaseSeconds = 60
  ): Promise<ChatIngestQueueJob[]> {
    const { data, error } = await sb.rpc('claim_chat_ingest_jobs', {
      p_worker_id: workerId,
      p_batch_size: batchSize,
      p_lease_seconds: leaseSeconds,
    });

    if (error) {
      if (isMissingChatDagSchemaError(error.message)) {
        return [];
      }
      throw new Error(`claim_chat_ingest_jobs failed: ${error.message}`);
    }

    return (data || []).map((row: Record<string, any>): ChatIngestQueueJob => ({
      id: Number(row.id),
      eventId: String(row.event_id || ''),
      roomKey: String(row.room_key || ''),
      nodeId: String(row.node_id || ''),
      eventType: String(row.event_type || 'NODE_INDEX_UPSERT'),
      payload:
        row.payload_json && typeof row.payload_json === 'object'
          ? (row.payload_json as Record<string, any>)
          : {},
      attempts: Number(row.attempts ?? 1),
      maxAttempts: Number(row.max_attempts ?? 5),
    }));
  }

  async ack(jobIds: number[]): Promise<void> {
    const cleanIds = jobIds.filter((id) => Number.isFinite(id) && id > 0);
    if (cleanIds.length === 0) return;

    const { error } = await sb
      .from('chat_ingest_queue')
      .update({
        status: 'done',
        processed_at: new Date().toISOString(),
        last_error: null,
      })
      .in('id', cleanIds);

    if (error && !isMissingChatDagSchemaError(error.message)) {
      throw new Error(`chat_ingest_queue ack failed: ${error.message}`);
    }
  }

  async nack(
    jobId: number,
    errorMessage: string,
    attempts: number,
    maxAttempts: number
  ): Promise<'retry' | 'dead_letter'> {
    const exhausted = attempts >= Math.max(1, maxAttempts);
    const delaySeconds = Math.min(300, Math.pow(2, Math.max(1, attempts)) * 2);
    const nextAvailableIso = new Date(Date.now() + delaySeconds * 1000).toISOString();

    const { error } = await sb
      .from('chat_ingest_queue')
      .update(
        exhausted
          ? {
              status: 'dead_letter',
              last_error: String(errorMessage || 'Unknown indexer error').slice(0, 1000),
              processed_at: new Date().toISOString(),
            }
          : {
              status: 'pending',
              locked_by: null,
              locked_at: null,
              available_at: nextAvailableIso,
              last_error: String(errorMessage || 'Transient indexer error').slice(0, 1000),
            }
      )
      .eq('id', jobId);

    if (error && !isMissingChatDagSchemaError(error.message)) {
      throw new Error(`chat_ingest_queue nack failed: ${error.message}`);
    }

    return exhausted ? 'dead_letter' : 'retry';
  }

  async getStats(roomKey?: string): Promise<ChatIngestQueueStats> {
    const cleanRoom = roomKey ? roomKey.toLowerCase().trim() : '';
    const countStatus = async (status: string): Promise<number> => {
      let q = sb
        .from('chat_ingest_queue')
        .select('id', { count: 'exact', head: true })
        .eq('status', status);
      if (cleanRoom) q = q.eq('room_key', cleanRoom);
      const { count, error } = await q;
      if (error) {
        if (isMissingChatDagSchemaError(error.message)) return 0;
        throw new Error(`chat_ingest_queue stats failed: ${error.message}`);
      }
      return count ?? 0;
    };

    const [pending, processing, done, deadLetter] = await Promise.all([
      countStatus('pending'),
      countStatus('processing'),
      countStatus('done'),
      countStatus('dead_letter'),
    ]);

    return { pending, processing, done, deadLetter };
  }
}
