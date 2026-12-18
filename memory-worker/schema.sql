-- =============================================================================
-- iWallet memory-worker D1 schema (SQLite)
-- Ported from backend/supabase/migrations/20261119_agent_user_memory.sql and
--                                          20261129_chat_dag_search_pipeline.sql (chat_search_index only)
--
-- Type mapping:  TIMESTAMPTZ -> INTEGER (Unix ms)     JSONB / TEXT[] -> TEXT (JSON)
--                BOOLEAN     -> INTEGER (0/1)         vector(1536)   -> NOT STORED (lives in Vectorize)
-- Tenancy: there is no Postgres RLS. EVERY query in src/ filters explicitly by
--          (agent_identity_id, user_key)  or  room_key.
-- NOTE: no BEGIN/COMMIT wrappers (D1 wraps imports itself and rejects nested transactions).
-- Idempotent: safe to re-run.
-- =============================================================================

-- 1. Relational SQL fact store ------------------------------------------------
CREATE TABLE IF NOT EXISTS agent_user_facts (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_identity_id TEXT    NOT NULL,
  user_key          TEXT    NOT NULL,
  user_address      TEXT,
  user_gmail        TEXT,
  category          TEXT    NOT NULL DEFAULT 'general',
  fact_key          TEXT    NOT NULL,
  fact_value        TEXT    NOT NULL,
  confidence        REAL    NOT NULL DEFAULT 1.0,
  importance        INTEGER NOT NULL DEFAULT 3,
  pinned            INTEGER NOT NULL DEFAULT 1,
  source            TEXT    NOT NULL DEFAULT 'explicit',
  metadata_json     TEXT    NOT NULL DEFAULT '{}',
  created_at        INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  updated_at        INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  UNIQUE (agent_identity_id, user_key, fact_key)
);

-- list (importance DESC, updated_at DESC) per scope, optional pinned filter
CREATE INDEX IF NOT EXISTS idx_agent_user_facts_rank
  ON agent_user_facts (agent_identity_id, user_key, importance DESC, updated_at DESC);
-- list filtered by category
CREATE INDEX IF NOT EXISTS idx_agent_user_facts_category
  ON agent_user_facts (agent_identity_id, user_key, category, importance DESC, updated_at DESC);
-- (agent_identity_id, user_key, fact_key) is served by the UNIQUE constraint's auto-index
-- (exact-key delete, upsert, purge by agent via its leftmost column).

-- 2. Semantic memory metadata (vectors are in Vectorize, keyed by id = String(id)) ----
CREATE TABLE IF NOT EXISTS agent_semantic_memories (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_identity_id TEXT    NOT NULL,
  user_key          TEXT    NOT NULL,
  user_address      TEXT,
  user_gmail        TEXT,
  memory_type       TEXT    NOT NULL DEFAULT 'episodic',
  content           TEXT    NOT NULL,
  summary           TEXT,
  tags              TEXT    NOT NULL DEFAULT '[]',
  importance        INTEGER NOT NULL DEFAULT 3,
  content_hash      TEXT    NOT NULL,
  access_count      INTEGER NOT NULL DEFAULT 0,
  last_accessed_at  INTEGER,
  metadata_json     TEXT    NOT NULL DEFAULT '{}',
  created_at        INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000),
  UNIQUE (agent_identity_id, user_key, content_hash)
);

-- list newest first per scope; optional memory_type filter
CREATE INDEX IF NOT EXISTS idx_agent_semantic_memories_scope
  ON agent_semantic_memories (agent_identity_id, user_key, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_semantic_memories_type
  ON agent_semantic_memories (agent_identity_id, user_key, memory_type, created_at DESC);

-- 3. chat_search_index (room-scoped hybrid search) ----------------------------
-- NOTE: in the source schema this table is keyed by room_key (canonical authenticated user),
-- not by (agent_identity_id, user_key). room_key is therefore the tenant here.
-- `doc_id` is a stable integer rowid so the external-content FTS5 table survives VACUUM.
-- weight_a/b/c carry the tsvector A/B/C weighted text; room_tag is a short per-room token
-- indexed in FTS so a MATCH can be narrowed to one room *inside* the FTS index.
CREATE TABLE IF NOT EXISTS chat_search_index (
  doc_id               INTEGER PRIMARY KEY AUTOINCREMENT,
  node_id              TEXT    NOT NULL UNIQUE,
  room_key             TEXT    NOT NULL,
  room_tag             TEXT    NOT NULL,
  role                 TEXT    NOT NULL,
  node_kind            TEXT    NOT NULL,
  lamport_clock        INTEGER NOT NULL,
  created_at_ms        INTEGER NOT NULL,
  display_timestamp    TEXT,
  content_text         TEXT    NOT NULL DEFAULT '',
  causal_context_text  TEXT    NOT NULL DEFAULT '',
  has_transaction      INTEGER NOT NULL DEFAULT 0,
  has_chart            INTEGER NOT NULL DEFAULT 0,
  tx_types             TEXT    NOT NULL DEFAULT '[]',
  tx_digests           TEXT    NOT NULL DEFAULT '[]',
  object_ids           TEXT    NOT NULL DEFAULT '[]',
  assets               TEXT    NOT NULL DEFAULT '[]',
  counterparties       TEXT    NOT NULL DEFAULT '[]',
  receipt_summary_json TEXT,
  parent_ids           TEXT    NOT NULL DEFAULT '[]',
  weight_a             TEXT    NOT NULL DEFAULT '',
  weight_b             TEXT    NOT NULL DEFAULT '',
  weight_c             TEXT    NOT NULL DEFAULT '',
  trigram_text         TEXT    NOT NULL DEFAULT '',
  indexed_at           INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000)
);

-- filter-only browse + before_clock paging
CREATE INDEX IF NOT EXISTS idx_chat_search_index_room_clock
  ON chat_search_index (room_key, lamport_clock DESC, created_at_ms DESC);
CREATE INDEX IF NOT EXISTS idx_chat_search_index_room_tx
  ON chat_search_index (room_key, has_transaction, lamport_clock DESC);
CREATE INDEX IF NOT EXISTS idx_chat_search_index_room_chart
  ON chat_search_index (room_key, has_chart, lamport_clock DESC);
-- node_id lookups (upsert / embedding update / vector hydration) use the UNIQUE(node_id) auto-index.

-- FTS5 external-content table, trigram tokenizer (substring matching, case-insensitive).
CREATE VIRTUAL TABLE IF NOT EXISTS chat_search_fts USING fts5(
  room_tag,
  weight_a,
  weight_b,
  weight_c,
  content = 'chat_search_index',
  content_rowid = 'doc_id',
  tokenize = 'trigram'
);

CREATE TRIGGER IF NOT EXISTS chat_search_index_ai AFTER INSERT ON chat_search_index
BEGIN
  INSERT INTO chat_search_fts (rowid, room_tag, weight_a, weight_b, weight_c)
  VALUES (new.doc_id, new.room_tag, new.weight_a, new.weight_b, new.weight_c);
END;

CREATE TRIGGER IF NOT EXISTS chat_search_index_ad AFTER DELETE ON chat_search_index
BEGIN
  INSERT INTO chat_search_fts (chat_search_fts, rowid, room_tag, weight_a, weight_b, weight_c)
  VALUES ('delete', old.doc_id, old.room_tag, old.weight_a, old.weight_b, old.weight_c);
END;

CREATE TRIGGER IF NOT EXISTS chat_search_index_au AFTER UPDATE ON chat_search_index
BEGIN
  INSERT INTO chat_search_fts (chat_search_fts, rowid, room_tag, weight_a, weight_b, weight_c)
  VALUES ('delete', old.doc_id, old.room_tag, old.weight_a, old.weight_b, old.weight_c);
  INSERT INTO chat_search_fts (rowid, room_tag, weight_a, weight_b, weight_c)
  VALUES (new.doc_id, new.room_tag, new.weight_a, new.weight_b, new.weight_c);
END;
