export interface Env {
  /** D1 database (facts, semantic memory metadata, chat search index + FTS5). */
  DB: D1Database;
  /** Dedicated D1 database for all relational application tables + D1-backed NFT artwork storage. */
  APP_DB?: D1Database;
  /** Optional Cloudflare R2 bucket for NFT artwork once R2 is enabled on the account. */
  NFT_ARTWORK_R2?: R2Bucket;
  /** Vectorize index for agent semantic memories (cosine, EMBEDDING_DIMENSIONS). */
  MEMORY_VECTORS: VectorizeIndex;
  /** Optional Vectorize index for chat_search_index embeddings (hybrid semantic retrieval). */
  CHAT_VECTORS?: VectorizeIndex;
  /** Shared bearer secret (`wrangler secret put MEMORY_API_TOKEN`). */
  MEMORY_API_TOKEN?: string;
  /** Vector size configured on both Vectorize indexes (default 512). */
  EMBEDDING_DIMENSIONS?: string;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

export type Json = Record<string, unknown>;
