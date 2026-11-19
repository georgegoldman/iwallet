-- =============================================================================
-- iWallet Per-Agent -> Per-User Dual Memory Layer (pgvector + Relational SQL)
-- Run once in: Supabase Dashboard -> SQL Editor (or via `pnpm run migrate:memory`).
-- Every row is strictly glued to (agent_identity_id, user_key) so each user's
-- agent maintains a completely isolated semantic vector & factual SQL memory.
-- =============================================================================

create extension if not exists vector;

-- 1. Relational SQL Fact Store (exact deterministic facts, contacts, rules, bookmarks)
create table if not exists agent_user_facts (
  id bigint generated always as identity primary key,
  agent_identity_id text not null,
  user_key text not null,
  user_address text,
  user_gmail text,
  category text not null default 'general',
  fact_key text not null,
  fact_value text not null,
  confidence double precision not null default 1.0,
  importance smallint not null default 3,
  pinned boolean not null default true,
  source text not null default 'explicit',
  metadata_json jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (agent_identity_id, user_key, fact_key)
);

create index if not exists idx_agent_user_facts_scope
  on agent_user_facts (agent_identity_id, user_key, updated_at desc);

create index if not exists idx_agent_user_facts_category
  on agent_user_facts (agent_identity_id, user_key, category);

-- 2. Vector Store / Semantic Understanding (1536d text-embedding-3-small + HNSW)
create table if not exists agent_semantic_memories (
  id bigint generated always as identity primary key,
  agent_identity_id text not null,
  user_key text not null,
  user_address text,
  user_gmail text,
  memory_type text not null default 'episodic',
  content text not null,
  summary text,
  tags text[] not null default '{}',
  importance smallint not null default 3,
  embedding vector(1536) not null,
  content_hash text not null,
  access_count integer not null default 0,
  last_accessed_at timestamptz,
  metadata_json jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (agent_identity_id, user_key, content_hash)
);

create index if not exists idx_agent_semantic_memories_scope
  on agent_semantic_memories (agent_identity_id, user_key, created_at desc);

create index if not exists idx_agent_semantic_memories_hnsw
  on agent_semantic_memories using hnsw (embedding vector_cosine_ops);

-- Lock down direct public/anon PostgREST access (backend accesses with SUPABASE_SECRET_KEY)
alter table agent_user_facts enable row level security;
alter table agent_semantic_memories enable row level security;

-- 3. Scoped Hybrid Semantic Search RPC (Cosine Similarity + Importance + Recency)
create or replace function match_agent_semantic_memories(
  p_agent_identity_id text,
  p_user_key text,
  p_query_embedding vector(1536),
  p_match_threshold double precision default 0.25,
  p_match_count int default 6,
  p_memory_type text default null
)
returns table (
  id bigint,
  memory_type text,
  content text,
  summary text,
  tags text[],
  importance smallint,
  access_count integer,
  similarity double precision,
  hybrid_score double precision,
  created_at timestamptz
)
language sql stable
as $$
  select
    m.id,
    m.memory_type,
    m.content,
    m.summary,
    m.tags,
    m.importance,
    m.access_count,
    (1 - (m.embedding <=> p_query_embedding))::double precision as similarity,
    (
      (1 - (m.embedding <=> p_query_embedding)) * 0.78 +
      (least(greatest(m.importance, 1), 5)::double precision / 5.0) * 0.14 +
      (1.0 / (1.0 + extract(epoch from (now() - m.created_at)) / 604800.0)) * 0.08
    )::double precision as hybrid_score,
    m.created_at
  from agent_semantic_memories m
  where m.agent_identity_id = lower(trim(p_agent_identity_id))
    and m.user_key = lower(trim(p_user_key))
    and (p_memory_type is null or m.memory_type = p_memory_type)
    and (1 - (m.embedding <=> p_query_embedding)) >= p_match_threshold
  order by hybrid_score desc
  limit least(greatest(p_match_count, 1), 25);
$$;
