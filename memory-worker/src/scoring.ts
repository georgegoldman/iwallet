/**
 * Exact TypeScript port of Postgres `match_agent_semantic_memories` ranking:
 *
 *   similarity   = 1 - (embedding <=> query)                      (cosine similarity)
 *   hybrid_score = similarity                                  * 0.78
 *                + (least(greatest(importance, 1), 5) / 5.0)   * 0.14
 *                + (1.0 / (1.0 + age_seconds / 604800.0))      * 0.08      (weekly recency half-slope)
 *   WHERE  similarity >= p_match_threshold (default 0.25)  AND  (p_memory_type IS NULL OR memory_type = p_memory_type)
 *   ORDER BY hybrid_score DESC
 *   LIMIT  least(greatest(p_match_count, 1), 25)                  (default 6)
 *
 * The SQL has no tie-breaker (unspecified order); we add (created_at DESC, id DESC) for determinism.
 */

export const SIMILARITY_WEIGHT = 0.78;
export const IMPORTANCE_WEIGHT = 0.14;
export const RECENCY_WEIGHT = 0.08;
export const RECENCY_WINDOW_SECONDS = 604_800;
export const DEFAULT_MATCH_THRESHOLD = 0.25;
export const DEFAULT_MATCH_COUNT = 6;
export const MAX_MATCH_COUNT = 25;

export function hybridMemoryScore(params: {
  similarity: number;
  importance: number;
  createdAtMs: number;
  nowMs: number;
}): number {
  const ageSeconds = Math.max(0, (params.nowMs - params.createdAtMs) / 1000);
  const recency = 1.0 / (1.0 + ageSeconds / RECENCY_WINDOW_SECONDS);
  const imp = Math.min(Math.max(Number(params.importance) || 1, 1), 5) / 5.0;
  return (
    params.similarity * SIMILARITY_WEIGHT + imp * IMPORTANCE_WEIGHT + recency * RECENCY_WEIGHT
  );
}

export function clampMatchCount(raw: unknown): number {
  const n = Math.trunc(Number(raw ?? DEFAULT_MATCH_COUNT));
  const safe = Number.isFinite(n) ? n : DEFAULT_MATCH_COUNT;
  return Math.min(Math.max(safe, 1), MAX_MATCH_COUNT);
}

export interface MemoryCandidate {
  id: number;
  similarity: number;
  importance: number;
  createdAtMs: number;
  memoryType: string;
}

export interface RankedMemoryCandidate extends MemoryCandidate {
  hybridScore: number;
}

export function rankMemoryCandidates(
  candidates: readonly MemoryCandidate[],
  opts: { threshold?: number; limit?: number; memoryType?: string | null; nowMs: number }
): RankedMemoryCandidate[] {
  const threshold = opts.threshold ?? DEFAULT_MATCH_THRESHOLD;
  return candidates
    .filter((c) => (!opts.memoryType || c.memoryType === opts.memoryType) && c.similarity >= threshold)
    .map((c) => ({
      ...c,
      hybridScore: hybridMemoryScore({
        similarity: c.similarity,
        importance: c.importance,
        createdAtMs: c.createdAtMs,
        nowMs: opts.nowMs,
      }),
    }))
    .sort((a, b) => b.hybridScore - a.hybridScore || b.createdAtMs - a.createdAtMs || b.id - a.id)
    .slice(0, clampMatchCount(opts.limit));
}
