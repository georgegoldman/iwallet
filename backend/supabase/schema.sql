-- iWallet backend schema for Supabase (Postgres). Run once in: Dashboard > SQL Editor.
-- The backend talks to these tables with the Supabase SECRET key (server-side only), which bypasses
-- RLS. RLS is enabled with no policies so the anon/publishable key can never read these tables
-- (they hold zkLogin JWTs and ephemeral keys).

create table if not exists protocol_objects (
  key text primary key,
  object_id text not null,
  description text,
  updated_at timestamptz default now()
);

create table if not exists user_policies (
  id bigint generated always as identity primary key,
  user_address text,
  policy_object_id text not null,
  max_exposure_mist text,
  tx_digest text,
  created_at timestamptz default now()
);

create table if not exists launched_tokens (
  id bigint generated always as identity primary key,
  creator_address text,
  token_symbol text not null,
  token_name text not null,
  coin_type text not null,
  treasury_cap_id text,
  tunnel_object_id text,
  policy_object_id text,
  graduation_vault_id text,
  cetus_pool_id text,
  position_nft_id text,
  last_token_coin_id text,
  status text default 'ACTIVE_TUNNEL',
  publish_digest text,
  tunnel_digest text,
  created_at timestamptz default now()
);

create table if not exists token_trades (
  id bigint generated always as identity primary key,
  tunnel_object_id text not null,
  token_symbol text not null,
  side text not null,
  sui_amount_mist text not null,
  token_amount_raw text not null,
  reserve_sui_mist text not null,
  reserve_token_raw text not null,
  price_sui double precision not null,
  tx_digest text,
  trader text default 'agent',
  created_at timestamptz default now()
);

create table if not exists asset_transfers (
  id bigint generated always as identity primary key,
  direction text not null,
  asset_symbol text not null,
  coin_type text not null,
  amount_formatted text not null,
  amount_raw text not null,
  sender_address text not null,
  recipient_address text not null,
  tx_digest text,
  policy_object_id text,
  created_at timestamptz default now()
);

create table if not exists iwallet_user_agents (
  id bigint generated always as identity primary key,
  user_address text not null,
  agent_name text not null unique,
  identity_id text not null unique,
  identity_hash_hex text not null,
  identity_hash_dec text,
  identity_hash_le text,
  budget_cap_mist text default '500000000',
  suins_name text,
  authorized_gmail text,
  zklogin_suins_name text,
  agent_call_name text,
  agent_pronunciation text,
  sealed_credentials_json text,
  kdf_salt text,
  encrypted_zk_secret_json text,
  encrypted_salt_json text,
  encrypted_w_json text,
  allow_recipients_json text,
  expiration_ms bigint,
  tx_digest text,
  created_at timestamptz default now()
);

alter table iwallet_user_agents add column if not exists identity_hash_dec text;
alter table iwallet_user_agents add column if not exists identity_hash_le text;
alter table iwallet_user_agents add column if not exists sealed_credentials_json text;
alter table iwallet_user_agents add column if not exists kdf_salt text;
alter table iwallet_user_agents add column if not exists encrypted_zk_secret_json text;
alter table iwallet_user_agents add column if not exists encrypted_salt_json text;
alter table iwallet_user_agents add column if not exists encrypted_w_json text;
alter table iwallet_user_agents add column if not exists allow_recipients_json text;
alter table iwallet_user_agents add column if not exists expiration_ms bigint;

create table if not exists zklogin_accounts (
  id bigint generated always as identity primary key,
  gmail_email text not null unique,
  zklogin_address text not null unique,
  zklogin_suins_name text,
  zklogin_suins_subname text,
  zklogin_suins_nft_id text,
  gas_station_tx_digest text,
  iwallet_identity_id text,
  iwallet_agent_name text,
  iwallet_suins_name text,
  ephemeral_secret_key text,
  jwt_token text,
  ephemeral_public_key text,
  zk_randomness text,
  zk_max_epoch integer,
  agent_call_name text,
  agent_pronunciation text,
  updated_at timestamptz default now()
);

create table if not exists user_records (
  user_address text primary key,
  gmail_email text,
  auth_mode text,
  zklogin_suins_name text,
  zklogin_suins_nft_id text,
  iwallet_agent_name text,
  iwallet_identity_id text,
  iwallet_suins_name text,
  agent_call_name text,
  agent_pronunciation text,
  active_policy_id text,
  max_budget_sui text,
  gas_station_tx_digest text,
  chat_messages_json text,
  latest_receipt_json text,
  preferences_json text,
  updated_at timestamptz default now()
);

alter table protocol_objects enable row level security;
alter table user_policies enable row level security;
alter table launched_tokens enable row level security;
alter table token_trades enable row level security;
alter table asset_transfers enable row level security;
alter table iwallet_user_agents enable row level security;
alter table zklogin_accounts enable row level security;
alter table user_records enable row level security;

-- =============================================================================
-- Per-Agent -> Per-User Dual Memory Layer (pgvector + Relational SQL Facts)
-- =============================================================================

create extension if not exists vector;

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

alter table agent_user_facts enable row level security;
alter table agent_semantic_memories enable row level security;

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
