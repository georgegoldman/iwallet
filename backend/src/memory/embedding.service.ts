import crypto from 'node:crypto';
import OpenAI from 'openai';

/** Matryoshka default: text-embedding-3-small supports `dimensions: 512` (3x the Vectorize capacity of 1536). */
export const DEFAULT_EMBEDDING_DIMENSIONS = 512;
/** Native size of the legacy Supabase pgvector columns (`vector(1536)`). */
export const SUPABASE_EMBEDDING_DIMENSIONS = 1536;

/** Reads `EMBEDDING_DIMENSIONS` lazily so dotenv bootstrap order never matters. */
export function getEmbeddingDimensions(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.EMBEDDING_DIMENSIONS ?? DEFAULT_EMBEDDING_DIMENSIONS);
  return Number.isInteger(n) && n > 0 && n <= SUPABASE_EMBEDDING_DIMENSIONS
    ? n
    : DEFAULT_EMBEDDING_DIMENSIONS;
}

/** Snapshot of the configured dimension at module load (tests + static consumers). */
export const EMBEDDING_DIMENSIONS = getEmbeddingDimensions();
const MAX_EMBEDDING_CACHE_ENTRIES = 256;
const MAX_EMBEDDING_INPUT_CHARS = 6000;

const embeddingCache = new Map<string, number[]>();

let sharedOpenAIClient: OpenAI | null = null;
let sharedEmbeddingModel: string | null = null;

function getEmbeddingClientAndModel(): { client: OpenAI; model: string } {
  if (sharedOpenAIClient && sharedEmbeddingModel) {
    return { client: sharedOpenAIClient, model: sharedEmbeddingModel };
  }
  const apiKey = (process.env.OPENAI_API_KEY || process.env.OPENROUTER_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('Missing OPENROUTER_API_KEY / OPENAI_API_KEY for memory embeddings.');
  }
  const isOpenRouter = apiKey.startsWith('sk-or-');
  const explicitBaseUrl = (process.env.OPENAI_BASE_URL || '').trim();
  const baseURL = explicitBaseUrl || (isOpenRouter ? 'https://openrouter.ai/api/v1' : undefined);

  sharedOpenAIClient = new OpenAI({
    apiKey,
    ...(baseURL ? { baseURL } : {}),
  });
  sharedEmbeddingModel =
    (process.env.EMBEDDING_MODEL_ID || '').trim() ||
    (isOpenRouter ? 'openai/text-embedding-3-small' : 'text-embedding-3-small');

  return { client: sharedOpenAIClient, model: sharedEmbeddingModel };
}

/** L2-normalizes a vector so dot product equals exact cosine similarity. */
export function normalizeVector(vec: readonly number[]): number[] {
  let normSq = 0;
  for (let i = 0; i < vec.length; i += 1) {
    const v = Number(vec[i]) || 0;
    normSq += v * v;
  }
  const norm = Math.sqrt(normSq);
  if (norm < 1e-12) {
    return vec.map(() => 0);
  }
  return vec.map((v) => (Number(v) || 0) / norm);
}

/** Exact cosine similarity in `[-1, 1]` between two equal-dimension vectors. */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i += 1) {
    const va = Number(a[i]) || 0;
    const vb = Number(b[i]) || 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom < 1e-12) return 0;
  return Math.max(-1, Math.min(1, dot / denom));
}

/** Formats a numeric array into Postgres `pgvector` text literal `"[0.1,0.2,...]"`. */
export function formatPgVectorLiteral(vec: readonly number[]): string {
  return `[${vec.map((v) => (Number.isFinite(v) ? Number(v.toFixed(7)) : 0)).join(',')}]`;
}

/** Parses a `pgvector` response value (string `"[...]"` or `number[]`) back into `number[]`. */
export function parsePgVectorLiteral(raw: unknown): number[] {
  if (Array.isArray(raw)) {
    return raw.map((x) => Number(x) || 0);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      const body = trimmed.slice(1, -1).trim();
      if (!body) return [];
      return body.split(',').map((s) => Number(s.trim()) || 0);
    }
  }
  return [];
}

/**
 * Computes the same hybrid retrieval score as the `match_agent_semantic_memories` SQL RPC:
 * `0.78 * cosine_similarity + 0.14 * (importance / 5) + 0.08 * weekly_recency_decay`
 */
export function computeHybridMemoryScore(params: {
  similarity: number;
  importance: number;
  createdAtIso: string;
  nowMs?: number;
}): number {
  const now = params.nowMs ?? Date.now();
  const createdMs = Date.parse(params.createdAtIso) || now;
  const ageSeconds = Math.max(0, (now - createdMs) / 1000);
  const recencyDecay = 1 / (1 + ageSeconds / 604800);
  const clampedImp = Math.min(5, Math.max(1, Math.round(params.importance || 3))) / 5;
  return params.similarity * 0.78 + clampedImp * 0.14 + recencyDecay * 0.08;
}

/**
 * Validates + conditions a provider embedding for storage: vectors LONGER than `dims` (provider ignored the
 * `dimensions` param, or a legacy 1536-dim vector) are truncated to their first `dims` floats (Matryoshka
 * prefix) and everything is L2-normalized. Vectors SHORTER than `dims` are rejected.
 */
export function conditionEmbedding(rawVec: unknown, dims: number): number[] {
  if (!Array.isArray(rawVec) || rawVec.length < dims) {
    throw new Error(
      `Unexpected embedding dimension (${Array.isArray(rawVec) ? rawVec.length : 0}); expected ${dims}.`
    );
  }
  return normalizeVector(rawVec.length === dims ? rawVec : rawVec.slice(0, dims));
}

/**
 * Generates a normalized `EMBEDDING_DIMENSIONS`-dimensional embedding (default 512) for `text` using
 * `text-embedding-3-small`, backed by an in-memory SHA-256 LRU cache.
 */
export async function embedMemoryText(text: string): Promise<number[]> {
  const cleaned = String(text || '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, MAX_EMBEDDING_INPUT_CHARS);
  if (!cleaned) {
    throw new Error('Cannot generate embedding for empty text.');
  }

  const dims = getEmbeddingDimensions();
  const cacheKey = `${dims}:${crypto.createHash('sha256').update(cleaned, 'utf8').digest('hex')}`;
  const cached = embeddingCache.get(cacheKey);
  if (cached) {
    // Refresh LRU order
    embeddingCache.delete(cacheKey);
    embeddingCache.set(cacheKey, cached);
    return cached;
  }

  const { client, model } = getEmbeddingClientAndModel();
  const response = await client.embeddings.create({
    model,
    input: cleaned,
    dimensions: dims,
  });

  const normalized = conditionEmbedding(response.data?.[0]?.embedding, dims);
  if (embeddingCache.size >= MAX_EMBEDDING_CACHE_ENTRIES) {
    const oldestKey = embeddingCache.keys().next().value;
    if (oldestKey) embeddingCache.delete(oldestKey);
  }
  embeddingCache.set(cacheKey, normalized);
  return normalized;
}
