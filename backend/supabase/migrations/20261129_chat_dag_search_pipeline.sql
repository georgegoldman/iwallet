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
