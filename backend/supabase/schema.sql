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

-- =============================================================================
-- iWallet Causal Message DAG + Async Ingestion Queue + Hybrid Search Index
-- Pipeline: Event Stream -> Transactional Outbox Queue (SKIP LOCKED) -> Indexer
-- Run once in: Supabase Dashboard -> SQL Editor (or `pnpm run migrate:chat-dag`).
-- Every row is strictly scoped to `room_key` (canonical authenticated user).
-- =============================================================================

create extension if not exists vector;
create extension if not exists pg_trgm;

-- 1. Canonical Causal Message DAG Nodes
create table if not exists chat_dag_nodes (
  node_id text primary key,
  room_key text not null,
  user_address text,
  user_gmail text,
  vault_id text,
  node_kind text not null default 'agent_reply',
  role text not null default 'agent',
  parent_ids text[] not null default '{}',
  lamport_clock bigint not null,
  created_at_ms bigint not null,
  display_timestamp text,
  content_text text not null default '',
  payload_json jsonb not null default '{}'::jsonb,
  content_hash text not null,
  source text not null default 'chat',
  session_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (room_key, content_hash)
);

create index if not exists idx_chat_dag_nodes_room_clock
  on chat_dag_nodes (room_key, lamport_clock desc, created_at_ms desc);

create index if not exists idx_chat_dag_nodes_room_kind
  on chat_dag_nodes (room_key, node_kind, lamport_clock desc);

-- 2. Normalized Causal DAG Edges (acyclic via parent_id <> child_id + Lamport monotonicity)
create table if not exists chat_dag_edges (
  room_key text not null,
  parent_id text not null references chat_dag_nodes(node_id) on delete cascade,
  child_id text not null references chat_dag_nodes(node_id) on delete cascade,
  edge_kind text not null default 'follows',
  created_at timestamptz not null default now(),
  primary key (room_key, parent_id, child_id, edge_kind),
  check (parent_id <> child_id)
);

create index if not exists idx_chat_dag_edges_parent
  on chat_dag_edges (room_key, parent_id);

create index if not exists idx_chat_dag_edges_child
  on chat_dag_edges (room_key, child_id);

-- 3. Per-Room Causal Frontier (Heads + Monotonic Lamport Clock)
create table if not exists chat_dag_room_heads (
  room_key text primary key,
  head_node_ids text[] not null default '{}',
  max_lamport_clock bigint not null default 0,
  updated_at timestamptz not null default now()
);

-- 4. Durable Async Ingestion Queue (Transactional Outbox + FOR UPDATE SKIP LOCKED)
create table if not exists chat_ingest_queue (
  id bigint generated always as identity primary key,
  event_id text not null unique,
  room_key text not null,
  node_id text not null,
  event_type text not null default 'NODE_INDEX_UPSERT',
  payload_json jsonb not null default '{}'::jsonb,
  status text not null default 'pending',
  attempts smallint not null default 0,
  max_attempts smallint not null default 5,
  available_at timestamptz not null default now(),
  locked_by text,
  locked_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  processed_at timestamptz,
  check (status in ('pending', 'processing', 'done', 'dead_letter'))
);

create index if not exists idx_chat_ingest_queue_claim
  on chat_ingest_queue (available_at asc, id asc)
  where status in ('pending', 'processing');

create index if not exists idx_chat_ingest_queue_room_status
  on chat_ingest_queue (room_key, status);

-- 5. Hybrid Search Index (GIN tsvector + pg_trgm + Structured Facets + Optional pgvector)
create table if not exists chat_search_index (
  node_id text primary key references chat_dag_nodes(node_id) on delete cascade,
  room_key text not null,
  role text not null,
  node_kind text not null,
  lamport_clock bigint not null,
  created_at_ms bigint not null,
  display_timestamp text,
  content_text text not null default '',
  causal_context_text text not null default '',
  has_transaction boolean not null default false,
  has_chart boolean not null default false,
  tx_types text[] not null default '{}',
  tx_digests text[] not null default '{}',
  object_ids text[] not null default '{}',
  assets text[] not null default '{}',
  counterparties text[] not null default '{}',
  receipt_summary_json jsonb,
  parent_ids text[] not null default '{}',
  search_tsv tsvector not null default ''::tsvector,
  trigram_text text not null default '',
  embedding vector(1536),
  indexed_at timestamptz not null default now()
);

create index if not exists idx_chat_search_index_room_clock
  on chat_search_index (room_key, lamport_clock desc, created_at_ms desc);

create index if not exists idx_chat_search_index_room_tx
  on chat_search_index (room_key, has_transaction, lamport_clock desc);

create index if not exists idx_chat_search_index_tsv
  on chat_search_index using gin (search_tsv);

create index if not exists idx_chat_search_index_trgm
  on chat_search_index using gin (trigram_text gin_trgm_ops);

create index if not exists idx_chat_search_index_digests
  on chat_search_index using gin (tx_digests);

create index if not exists idx_chat_search_index_tx_types
  on chat_search_index using gin (tx_types);

create index if not exists idx_chat_search_index_hnsw
  on chat_search_index using hnsw (embedding vector_cosine_ops);

-- Lock down direct public/anon PostgREST access (backend accesses via SUPABASE_SECRET_KEY)
alter table chat_dag_nodes enable row level security;
alter table chat_dag_edges enable row level security;
alter table chat_dag_room_heads enable row level security;
alter table chat_ingest_queue enable row level security;
alter table chat_search_index enable row level security;

-- =============================================================================
-- RPC 1: Atomic DAG Node + Edge Append + Transactional Outbox Queue Enqueue
-- =============================================================================
create or replace function ingest_chat_dag_node(
  p_node_id text,
  p_room_key text,
  p_user_address text default null,
  p_user_gmail text default null,
  p_vault_id text default null,
  p_node_kind text default 'agent_reply',
  p_role text default 'agent',
  p_parent_ids text[] default null,
  p_edge_kind text default 'follows',
  p_created_at_ms bigint default null,
  p_display_timestamp text default null,
  p_content_text text default '',
  p_payload_json jsonb default '{}'::jsonb,
  p_content_hash text default '',
  p_source text default 'chat',
  p_session_id text default null,
  p_event_id text default null,
  p_event_type text default 'NODE_INDEX_UPSERT'
)
returns table (
  node_id text,
  lamport_clock bigint,
  inserted boolean,
  queued boolean
)
language plpgsql
as $$
declare
  v_room text := lower(trim(coalesce(p_room_key, '')));
  v_node_id text := trim(coalesce(p_node_id, ''));
  v_hash text := trim(coalesce(p_content_hash, ''));
  v_head_clock bigint := 0;
  v_head_ids text[] := '{}';
  v_existing_node chat_dag_nodes%rowtype;
  v_effective_parents text[] := '{}';
  v_valid_parents text[] := '{}';
  v_max_parent_clock bigint := 0;
  v_next_clock bigint := 1;
  v_created_ms bigint := coalesce(p_created_at_ms, floor(extract(epoch from now()) * 1000)::bigint);
  v_event_id text;
  v_parent text;
  v_new_heads text[];
  v_queued boolean := false;
begin
  if v_room = '' or v_node_id = '' then
    raise exception 'ingest_chat_dag_node requires non-empty room_key and node_id';
  end if;

  if v_hash = '' then
    v_hash := v_node_id;
  end if;

  -- Serialize DAG mutations per room_key
  insert into chat_dag_room_heads (room_key, head_node_ids, max_lamport_clock)
  values (v_room, '{}', 0)
  on conflict (room_key) do nothing;

  select h.max_lamport_clock, h.head_node_ids
    into v_head_clock, v_head_ids
  from chat_dag_room_heads h
  where h.room_key = v_room
  for update;

  -- Check idempotent duplicate by node_id or (room_key, content_hash)
  select * into v_existing_node
  from chat_dag_nodes n
  where n.node_id = v_node_id
     or (n.room_key = v_room and n.content_hash = v_hash)
  limit 1;

  if found then
    -- Enrich existing node if incoming payload has new receipts/charts/steps or updated content
    if (
      coalesce(jsonb_array_length(p_payload_json->'receipts'), 0) >
      coalesce(jsonb_array_length(v_existing_node.payload_json->'receipts'), 0)
      or coalesce(jsonb_array_length(p_payload_json->'charts'), 0) >
         coalesce(jsonb_array_length(v_existing_node.payload_json->'charts'), 0)
      or (p_content_text <> '' and p_content_text <> v_existing_node.content_text and v_existing_node.node_id = v_node_id)
    ) then
      update chat_dag_nodes
      set
        content_text = case when p_content_text <> '' then p_content_text else content_text end,
        node_kind = case
          when coalesce(jsonb_array_length(p_payload_json->'receipts'), 0) > 0 then 'tx_receipt'
          else node_kind
        end,
        payload_json = v_existing_node.payload_json || coalesce(p_payload_json, '{}'::jsonb),
        updated_at = now()
      where chat_dag_nodes.node_id = v_existing_node.node_id;

      v_event_id := coalesce(nullif(trim(p_event_id), ''), v_existing_node.node_id || ':enrich:' || v_created_ms::text);
      insert into chat_ingest_queue (event_id, room_key, node_id, event_type, payload_json, status)
      values (v_event_id, v_room, v_existing_node.node_id, coalesce(nullif(trim(p_event_type), ''), 'NODE_INDEX_UPSERT'), '{}'::jsonb, 'pending')
      on conflict (event_id) do nothing;
      v_queued := found;
    end if;

    return query select v_existing_node.node_id, v_existing_node.lamport_clock, false, v_queued;
    return;
  end if;

  -- Resolve causal parents (explicit parents if supplied, otherwise current room frontier heads)
  if p_parent_ids is not null and array_length(p_parent_ids, 1) > 0 then
    v_effective_parents := p_parent_ids;
  else
    v_effective_parents := v_head_ids;
  end if;

  -- Validate parents exist in this room & prevent self-loops
  select
    coalesce(array_agg(distinct n.node_id), '{}'),
    coalesce(max(n.lamport_clock), 0)
  into v_valid_parents, v_max_parent_clock
  from chat_dag_nodes n
  where n.room_key = v_room
    and n.node_id = any(v_effective_parents)
    and n.node_id <> v_node_id;

  v_next_clock := greatest(v_head_clock + 1, v_max_parent_clock + 1);

  insert into chat_dag_nodes (
    node_id,
    room_key,
    user_address,
    user_gmail,
    vault_id,
    node_kind,
    role,
    parent_ids,
    lamport_clock,
    created_at_ms,
    display_timestamp,
    content_text,
    payload_json,
    content_hash,
    source,
    session_id
  )
  values (
    v_node_id,
    v_room,
    nullif(lower(trim(coalesce(p_user_address, ''))), ''),
    nullif(lower(trim(coalesce(p_user_gmail, ''))), ''),
    nullif(lower(trim(coalesce(p_vault_id, ''))), ''),
    coalesce(nullif(trim(p_node_kind), ''), 'agent_reply'),
    coalesce(nullif(trim(p_role), ''), 'agent'),
    v_valid_parents,
    v_next_clock,
    v_created_ms,
    nullif(trim(coalesce(p_display_timestamp, '')), ''),
    coalesce(p_content_text, ''),
    coalesce(p_payload_json, '{}'::jsonb),
    v_hash,
    coalesce(nullif(trim(p_source), ''), 'chat'),
    nullif(trim(coalesce(p_session_id, '')), '')
  );

  -- Insert causal DAG edges
  if array_length(v_valid_parents, 1) > 0 then
    foreach v_parent in array v_valid_parents loop
      insert into chat_dag_edges (room_key, parent_id, child_id, edge_kind)
      values (v_room, v_parent, v_node_id, coalesce(nullif(trim(p_edge_kind), ''), 'follows'))
      on conflict do nothing;
    end loop;
  end if;

  -- Advance room frontier heads (keep un-superseded heads + new node, capped to 8 concurrent branches)
  select coalesce(array_agg(h_id), '{}')
    into v_new_heads
  from (
    select unnest(v_head_ids) as h_id
    except
    select unnest(v_valid_parents)
  ) remaining;
  v_new_heads := array_append(v_new_heads, v_node_id);
  if array_length(v_new_heads, 1) > 8 then
    v_new_heads := v_new_heads[array_length(v_new_heads, 1) - 7 : array_length(v_new_heads, 1)];
  end if;

  update chat_dag_room_heads
  set
    head_node_ids = v_new_heads,
    max_lamport_clock = v_next_clock,
    updated_at = now()
  where room_key = v_room;

  -- Transactional outbox enqueue for async search indexer
  v_event_id := coalesce(nullif(trim(p_event_id), ''), v_node_id || ':index');
  insert into chat_ingest_queue (event_id, room_key, node_id, event_type, payload_json, status)
  values (
    v_event_id,
    v_room,
    v_node_id,
    coalesce(nullif(trim(p_event_type), ''), 'NODE_INDEX_UPSERT'),
    jsonb_build_object('lamportClock', v_next_clock, 'nodeKind', coalesce(nullif(trim(p_node_kind), ''), 'agent_reply')),
    'pending'
  )
  on conflict (event_id) do nothing;
  v_queued := found;

  return query select v_node_id, v_next_clock, true, v_queued;
end;
$$;

-- =============================================================================
-- RPC 2: Durable Queue Consumer Claim (FOR UPDATE SKIP LOCKED + Lease Recovery)
-- =============================================================================
create or replace function claim_chat_ingest_jobs(
  p_worker_id text,
  p_batch_size int default 20,
  p_lease_seconds int default 60
)
returns table (
  id bigint,
  event_id text,
  room_key text,
  node_id text,
  event_type text,
  payload_json jsonb,
  attempts smallint,
  max_attempts smallint
)
language plpgsql
as $$
begin
  return query
  with picked as (
    select q.id
    from chat_ingest_queue q
    where (
      q.status = 'pending' and q.available_at <= now()
    ) or (
      q.status = 'processing'
      and q.locked_at is not null
      and q.locked_at < now() - make_interval(secs => greatest(coalesce(p_lease_seconds, 60), 10))
    )
    order by q.available_at asc, q.id asc
    limit least(greatest(coalesce(p_batch_size, 20), 1), 100)
    for update skip locked
  )
  update chat_ingest_queue q
  set
    status = 'processing',
    locked_by = coalesce(nullif(trim(p_worker_id), ''), 'indexer'),
    locked_at = now(),
    attempts = q.attempts + 1
  from picked
  where q.id = picked.id
  returning
    q.id,
    q.event_id,
    q.room_key,
    q.node_id,
    q.event_type,
    q.payload_json,
    q.attempts,
    q.max_attempts;
end;
$$;

-- =============================================================================
-- RPC 3: Weighted Search Index Upsert (GIN tsvector + pg_trgm + Optional Vector)
-- =============================================================================
create or replace function upsert_chat_search_index(
  p_node_id text,
  p_room_key text,
  p_role text,
  p_node_kind text,
  p_lamport_clock bigint,
  p_created_at_ms bigint,
  p_display_timestamp text default null,
  p_content_text text default '',
  p_causal_context_text text default '',
  p_has_transaction boolean default false,
  p_has_chart boolean default false,
  p_tx_types text[] default '{}',
  p_tx_digests text[] default '{}',
  p_object_ids text[] default '{}',
  p_assets text[] default '{}',
  p_counterparties text[] default '{}',
  p_receipt_summary_json jsonb default null,
  p_parent_ids text[] default '{}',
  p_weight_a text default '',
  p_weight_b text default '',
  p_weight_c text default '',
  p_trigram_text text default '',
  p_embedding vector(1536) default null
)
returns void
language plpgsql
as $$
declare
  v_tsv tsvector;
begin
  v_tsv :=
    setweight(to_tsvector('simple', coalesce(p_weight_a, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(p_weight_b, '')), 'B') ||
    setweight(to_tsvector('simple', coalesce(p_weight_b, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(p_weight_c, '')), 'C');

  insert into chat_search_index (
    node_id,
    room_key,
    role,
    node_kind,
    lamport_clock,
    created_at_ms,
    display_timestamp,
    content_text,
    causal_context_text,
    has_transaction,
    has_chart,
    tx_types,
    tx_digests,
    object_ids,
    assets,
    counterparties,
    receipt_summary_json,
    parent_ids,
    search_tsv,
    trigram_text,
    embedding,
    indexed_at
  )
  values (
    p_node_id,
    lower(trim(p_room_key)),
    coalesce(nullif(trim(p_role), ''), 'agent'),
    coalesce(nullif(trim(p_node_kind), ''), 'agent_reply'),
    p_lamport_clock,
    p_created_at_ms,
    p_display_timestamp,
    coalesce(p_content_text, ''),
    coalesce(p_causal_context_text, ''),
    coalesce(p_has_transaction, false),
    coalesce(p_has_chart, false),
    coalesce(p_tx_types, '{}'),
    coalesce(p_tx_digests, '{}'),
    coalesce(p_object_ids, '{}'),
    coalesce(p_assets, '{}'),
    coalesce(p_counterparties, '{}'),
    p_receipt_summary_json,
    coalesce(p_parent_ids, '{}'),
    v_tsv,
    left(lower(coalesce(p_trigram_text, '')), 4000),
    p_embedding,
    now()
  )
  on conflict (node_id) do update set
    role = excluded.role,
    node_kind = excluded.node_kind,
    lamport_clock = excluded.lamport_clock,
    created_at_ms = excluded.created_at_ms,
    display_timestamp = coalesce(excluded.display_timestamp, chat_search_index.display_timestamp),
    content_text = excluded.content_text,
    causal_context_text = excluded.causal_context_text,
    has_transaction = excluded.has_transaction,
    has_chart = excluded.has_chart,
    tx_types = excluded.tx_types,
    tx_digests = excluded.tx_digests,
    object_ids = excluded.object_ids,
    assets = excluded.assets,
    counterparties = excluded.counterparties,
    receipt_summary_json = coalesce(excluded.receipt_summary_json, chat_search_index.receipt_summary_json),
    parent_ids = excluded.parent_ids,
    search_tsv = excluded.search_tsv,
    trigram_text = excluded.trigram_text,
    embedding = coalesce(excluded.embedding, chat_search_index.embedding),
    indexed_at = now();
end;
$$;

-- =============================================================================
-- RPC 4: Hybrid Chat Room Search (Exact Digest + FTS + Trigram + Facets + Vector)
-- =============================================================================
create or replace function search_chat_index(
  p_room_key text,
  p_query text default '',
  p_filter text default 'all',
  p_query_embedding vector(1536) default null,
  p_limit int default 30,
  p_before_clock bigint default null
)
returns table (
  node_id text,
  role text,
  node_kind text,
  lamport_clock bigint,
  created_at_ms bigint,
  display_timestamp text,
  content_text text,
  causal_context_text text,
  has_transaction boolean,
  has_chart boolean,
  tx_types text[],
  tx_digests text[],
  assets text[],
  counterparties text[],
  receipt_summary_json jsonb,
  parent_ids text[],
  rank_score double precision,
  match_kind text
)
language plpgsql stable
as $$
declare
  v_room text := lower(trim(coalesce(p_room_key, '')));
  v_q text := trim(coalesce(p_query, ''));
  v_q_lower text := lower(v_q);
  v_q_escaped text := replace(replace(replace(v_q_lower, '\', '\\'), '%', '\%'), '_', '\_');
  v_filter text := lower(trim(coalesce(p_filter, 'all')));
  v_limit int := least(greatest(coalesce(p_limit, 30), 1), 100);
  v_tsq_en tsquery := null;
  v_tsq_simple tsquery := null;
begin
  if v_q <> '' then
    v_tsq_en := websearch_to_tsquery('english', v_q);
    v_tsq_simple := websearch_to_tsquery('simple', v_q);
  end if;

  return query
  with scoped as (
    select i.*
    from chat_search_index i
    where i.room_key = v_room
      and (p_before_clock is null or i.lamport_clock < p_before_clock)
      and (
        v_filter = 'all'
        or (v_filter = 'transactions' and i.has_transaction)
        or (v_filter = 'transfers' and i.tx_types && array['TRANSFER', 'RECEIVE']::text[])
        or (v_filter = 'swaps' and i.tx_types && array['SWAP', 'BUY', 'SELL', 'LIMIT_ORDER', 'CANCEL_ORDER']::text[])
        or (v_filter = 'launches' and i.tx_types && array['LAUNCH', 'CLOSE', 'GRADUATE', 'POLICY', 'VALIDATION']::text[])
        or (v_filter = 'charts' and i.has_chart)
      )
  ),
  scored as (
    select
      s.*,
      (
        v_q <> '' and (
          exists (select 1 from unnest(s.tx_digests) d where lower(d) like (v_q_escaped || '%'))
          or exists (select 1 from unnest(s.object_ids) o where lower(o) like (v_q_escaped || '%'))
        )
      ) as is_exact_hash,
      case
        when v_q = '' then 0::double precision
        else greatest(
          coalesce(ts_rank_cd(s.search_tsv, v_tsq_en), 0),
          coalesce(ts_rank_cd(s.search_tsv, v_tsq_simple), 0)
        )::double precision
      end as fts_score,
      case
        when v_q = '' then 0::double precision
        when s.trigram_text like ('%' || v_q_escaped || '%') then 0.65::double precision
        else coalesce(similarity(s.trigram_text, v_q_lower), 0)::double precision
      end as trgm_score,
      case
        when p_query_embedding is not null and s.embedding is not null
          then greatest(0::double precision, (1 - (s.embedding <=> p_query_embedding))::double precision)
        else 0::double precision
      end as sem_score
    from scoped s
  )
  select
    sc.node_id,
    sc.role,
    sc.node_kind,
    sc.lamport_clock,
    sc.created_at_ms,
    sc.display_timestamp,
    sc.content_text,
    sc.causal_context_text,
    sc.has_transaction,
    sc.has_chart,
    sc.tx_types,
    sc.tx_digests,
    sc.assets,
    sc.counterparties,
    sc.receipt_summary_json,
    sc.parent_ids,
    case
      when v_q = '' then 1.0::double precision
      else (
        (case when sc.is_exact_hash then 3.0 else 0.0 end) +
        (sc.fts_score * 2.2) +
        (sc.trgm_score * 1.1) +
        (sc.sem_score * 0.9)
      )::double precision
    end as rank_score,
    case
      when v_q = '' then 'filter'
      when sc.is_exact_hash then 'tx_digest'
      when sc.fts_score > 0 then 'fts'
      when sc.trgm_score >= 0.22 then 'trigram'
      else 'semantic'
    end as match_kind
  from scored sc
  where
    v_q = ''
    or sc.is_exact_hash
    or sc.fts_score > 0
    or sc.trgm_score >= 0.22
    or sc.sem_score >= 0.34
  order by
    rank_score desc,
    sc.lamport_clock desc,
    sc.created_at_ms desc
  limit v_limit;
end;
$$;


-- =============================================================================
-- Unified Per-User / Per-Vault Transaction Ledger (`vault_transactions`)
-- =============================================================================

create table if not exists vault_transactions (
  id bigint generated always as identity primary key,
  tx_digest text not null,
  identity_id text not null,
  user_address text,
  user_gmail text,
  protocol text not null,
  action text not null,
  category text not null default 'other',
  direction text not null default 'SELF',
  status text not null default 'SUCCESS',
  asset_symbol text,
  coin_type text,
  amount_raw text,
  amount_formatted text,
  secondary_asset_symbol text,
  secondary_coin_type text,
  secondary_amount_raw text,
  secondary_amount_formatted text,
  counterparty_address text,
  counterparty_handle text,
  summary text not null,
  suiscan_url text,
  metadata_json jsonb not null default '{}'::jsonb,
  executed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint vault_transactions_digest_identity_action_uniq unique (tx_digest, identity_id, action)
);

create index if not exists idx_vault_transactions_identity_executed
  on vault_transactions (identity_id, executed_at desc);

create index if not exists idx_vault_transactions_user_executed
  on vault_transactions (user_address, executed_at desc);

create index if not exists idx_vault_transactions_digest
  on vault_transactions (tx_digest);

create index if not exists idx_vault_transactions_identity_protocol_action
  on vault_transactions (identity_id, protocol, action);

alter table vault_transactions enable row level security;


-- =============================================================================
-- NFT Studio, Personal Sui Kiosks, Collections & Platform Marketplace
-- =============================================================================

create table if not exists user_kiosks (
  identity_id text primary key,
  owner_address text not null,
  user_gmail text,
  kiosk_id text not null unique,
  kiosk_cap_id text not null unique,
  tx_digest text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_user_kiosks_owner
  on user_kiosks (owner_address);

create table if not exists nft_collections (
  collection_id text primary key,
  admin_cap_id text not null,
  package_id text not null,
  nft_type text not null,
  transfer_policy_id text not null,
  creator_identity_id text not null,
  creator_address text not null,
  creator_gmail text,
  name text not null,
  symbol text not null,
  description text not null default '',
  image_url text not null default '',
  banner_url text not null default '',
  max_supply bigint not null default 0,
  minted_count bigint not null default 0,
  mint_price_mist text not null default '0',
  royalty_bps integer not null default 500,
  lock_in_kiosk_default boolean not null default true,
  mutable_metadata boolean not null default true,
  mint_paused boolean not null default false,
  tx_digest text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_nft_collections_creator
  on nft_collections (creator_identity_id, created_at desc);

create index if not exists idx_nft_collections_symbol
  on nft_collections (symbol);

create table if not exists platform_nfts (
  nft_id text primary key,
  collection_id text,
  nft_type text not null,
  owner_identity_id text not null,
  owner_address text not null,
  owner_gmail text,
  kiosk_id text,
  custody_state text not null default 'WALLET',
  name text not null,
  description text not null default '',
  image_url text not null default '',
  project_url text not null default '',
  tier text not null default 'Standard',
  edition bigint not null default 1,
  attributes_json jsonb not null default '{}'::jsonb,
  accessories_json jsonb not null default '[]'::jsonb,
  metadata_frozen boolean not null default false,
  listed_price_mist text,
  purchase_cap_id text,
  reserved_buyer_address text,
  last_tx_digest text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_platform_nfts_owner
  on platform_nfts (owner_identity_id, updated_at desc);

create index if not exists idx_platform_nfts_collection
  on platform_nfts (collection_id, edition asc);

create index if not exists idx_platform_nfts_custody
  on platform_nfts (custody_state, updated_at desc);

create table if not exists nft_marketplace_activity (
  id bigint generated always as identity primary key,
  event_kind text not null,
  nft_id text,
  collection_id text,
  kiosk_id text,
  actor_identity_id text not null,
  counterparty_identity_id text,
  price_mist text,
  royalty_mist text,
  summary text not null,
  tx_digest text,
  metadata_json jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_nft_marketplace_activity_created
  on nft_marketplace_activity (created_at desc);

create index if not exists idx_nft_marketplace_activity_nft
  on nft_marketplace_activity (nft_id, created_at desc);

alter table user_kiosks enable row level security;
alter table nft_collections enable row level security;
alter table platform_nfts enable row level security;
alter table nft_marketplace_activity enable row level security;

-- =============================================================================
-- Orchestrator Append-Only CAS State Store, Generic NFT Templates,
-- MCP Idempotency, and On-Chain Prediction Markets
-- =============================================================================

create table if not exists orchestrator_state_versions (
  id bigint generated always as identity primary key,
  scope_key text not null,
  identity_id text,
  mem_version integer not null,
  sui_identity_version text,
  state_hash text not null,
  previous_hash text,
  author_agent text not null default 'orchestrator',
  summary text not null default '',
  tx_digest text,
  state_json jsonb not null default '{}'::jsonb,
  pending_action_json jsonb,
  created_at timestamptz not null default now(),
  unique (scope_key, mem_version)
);

create index if not exists idx_orch_state_scope_ver
  on orchestrator_state_versions (scope_key, mem_version desc);

alter table if exists nft_collections
  add column if not exists template_kind text not null default 'collectible_pfp',
  add column if not exists deployment_mode text not null default 'dedicated_contract',
  add column if not exists module_name text not null default 'collection',
  add column if not exists struct_name text not null default 'IWalletNft',
  add column if not exists publisher_id text,
  add column if not exists policy_cap_id text,
  add column if not exists upgrade_cap_id text,
  add column if not exists transferable boolean not null default true,
  add column if not exists contract_manifest_json jsonb not null default '{}'::jsonb;

alter table if exists platform_nfts
  add column if not exists template_kind text not null default 'collectible_pfp',
  add column if not exists custom_state_json jsonb not null default '{}'::jsonb;

create table if not exists nft_mcp_idempotency (
  idempotency_key text primary key,
  principal_key text not null,
  tool_name text not null,
  result_json jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists prediction_markets (
  market_id text primary key,
  package_id text not null,
  question text not null,
  category text not null default 'crypto',
  collateral_coin_type text not null default '0x2::sui::SUI',
  outcomes_json jsonb not null default '["YES","NO"]'::jsonb,
  reserves_json jsonb not null default '[]'::jsonb,
  total_volume_mist text not null default '0',
  fee_bps integer not null default 100,
  close_time_ms bigint not null default 0,
  resolved boolean not null default false,
  winning_outcome integer,
  creator_identity_id text not null,
  resolver_address text not null,
  tx_digest text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists prediction_positions (
  position_id text primary key,
  market_id text not null,
  owner_identity_id text not null,
  owner_address text not null,
  owner_gmail text,
  outcome_index integer not null,
  outcome_label text not null,
  shares_mist text not null default '0',
  cost_mist text not null default '0',
  redeemed boolean not null default false,
  payout_mist text,
  tx_digest text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table orchestrator_state_versions enable row level security;
alter table nft_mcp_idempotency enable row level security;
alter table prediction_markets enable row level security;
alter table prediction_positions enable row level security;

-- =============================================================================
-- Active User Sessions & Presence Registry (`user_sessions`)
-- =============================================================================
create table if not exists user_sessions (
  jti text primary key,
  user_gmail text,
  user_address text,
  identity_id text,
  agent_name text,
  kind text not null default 'user',
  method text not null default 'google',
  issued_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  ws_connected boolean not null default false,
  user_agent text
);

create index if not exists idx_user_sessions_active
  on user_sessions (revoked_at, expires_at desc, last_seen_at desc);

create index if not exists idx_user_sessions_gmail
  on user_sessions (user_gmail, last_seen_at desc);

create index if not exists idx_user_sessions_identity
  on user_sessions (identity_id, last_seen_at desc);

alter table user_sessions enable row level security;

-- =============================================================================
-- Structured System Error & Bug Telemetry (`system_error_events`)
-- =============================================================================
create table if not exists system_error_events (
  id text primary key,
  fingerprint text not null unique,
  source text not null default 'backend',
  severity text not null default 'error',
  category text not null default 'runtime',
  route text,
  method text,
  status_code integer,
  error_code text,
  message text not null,
  stack_preview text,
  user_gmail text,
  identity_id text,
  metadata_json jsonb not null default '{}'::jsonb,
  occurrences integer not null default 1,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  resolved_at timestamptz
);

create index if not exists idx_system_error_events_open
  on system_error_events (resolved_at, severity, last_seen_at desc);

create index if not exists idx_system_error_events_source
  on system_error_events (source, last_seen_at desc);

alter table system_error_events enable row level security;

-- =============================================================================
-- Linq B2B KYC & AML Money-Movement Compliance Ledger (Linq-only)
-- =============================================================================
create table if not exists linq_kyc_customers (
  customer_ref text primary key,
  first_name text not null default '',
  last_name text not null default '',
  full_name text not null default '',
  email text,
  phone text,
  nin_masked text,
  nin_last4 text,
  nin_sha256 text,
  kyc_provider text not null default 'linq_smile_id',
  kyc_status text not null default 'pending',
  verified boolean not null default false,
  verified_at timestamptz,
  owner_gmail text,
  owner_address text,
  owner_identity_id text,
  source_flow text not null default 'naira_app',
  ip_address text,
  user_agent text,
  alias_keys jsonb not null default '[]'::jsonb,
  raw_kyc_meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_linq_kyc_email_ci
  on linq_kyc_customers (lower(email));
create index if not exists idx_linq_kyc_owner_gmail_ci
  on linq_kyc_customers (lower(owner_gmail));
create index if not exists idx_linq_kyc_nin_sha256
  on linq_kyc_customers (nin_sha256);
create index if not exists idx_linq_kyc_verified_updated
  on linq_kyc_customers (verified, updated_at desc);

alter table linq_kyc_customers enable row level security;

create table if not exists linq_money_movements (
  order_id text primary key,
  direction text not null check (direction in ('ONRAMP', 'OFFRAMP')),
  customer_ref text not null,
  kyc_full_name text,
  kyc_email text,
  kyc_phone text,
  kyc_nin_last4 text,
  kyc_nin_sha256 text,
  owner_gmail text,
  owner_address text,
  owner_identity_id text,
  invoice_id text,
  invoice_code text,
  recipient_handle text,
  source_rail text not null,
  source_identifier text,
  destination_rail text not null,
  destination_identifier text,
  chain text not null,
  asset_symbol text not null,
  amount_crypto double precision not null default 0,
  amount_ngn double precision not null default 0,
  amount_usd_est double precision,
  exchange_rate_ngn double precision not null default 0,
  provider_fee_ngn double precision not null default 0,
  platform_fee_usd double precision not null default 0,
  platform_fee_ngn double precision not null default 0,
  bank_code text,
  bank_name text,
  bank_account_number text,
  bank_account_name text,
  wallet_address text,
  refund_address text,
  tx_hash text,
  payout_ref text,
  status text not null default 'initiated',
  completed boolean not null default false,
  failed boolean not null default false,
  source_flow text not null default 'naira_app',
  ip_address text,
  user_agent text,
  metadata_json jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_linq_movements_customer_created
  on linq_money_movements (customer_ref, created_at desc);
create index if not exists idx_linq_movements_direction_created
  on linq_money_movements (direction, created_at desc);
create index if not exists idx_linq_movements_owner_gmail_ci
  on linq_money_movements (lower(owner_gmail), created_at desc);
create index if not exists idx_linq_movements_nin_sha256
  on linq_money_movements (kyc_nin_sha256, created_at desc);
create index if not exists idx_linq_movements_bank_account
  on linq_money_movements (bank_account_number, created_at desc);
create index if not exists idx_linq_movements_wallet_ci
  on linq_money_movements (lower(wallet_address), created_at desc);
create index if not exists idx_linq_movements_refund_ci
  on linq_money_movements (lower(refund_address), created_at desc);

alter table linq_money_movements enable row level security;
