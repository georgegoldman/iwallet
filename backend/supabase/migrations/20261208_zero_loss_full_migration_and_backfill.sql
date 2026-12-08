-- =============================================================================
-- iWallet Zero-Data-Loss Consolidated Migration + Fallback Backfill
-- =============================================================================
-- Safe to run repeatedly (100% additive & idempotent).
-- - ZERO DROP / TRUNCATE / DELETE statements.
-- - Existing tables (`user_records`, `iwallet_user_agents`, `asset_transfers`,
--   `agent_user_facts`, `agent_semantic_memories`, `chat_dag_*`) are UNTOUCHED.
-- - Creates all pending tables (`vault_transactions`, `user_kiosks`,
--   `nft_collections`, `platform_nfts`, `nft_marketplace_activity`,
--   `orchestrator_state_versions`, `nft_mcp_idempotency`, `prediction_markets`,
--   `prediction_positions`, `autopilot_sessions`, `autopilot_allocations`,
--   `autopilot_positions`).
-- - Atomically backfills ALL customer NFT data stored in the durable
--   `user_records.__iwallet_nft_studio_store__` fallback AND historical
--   transfers from `asset_transfers` into `vault_transactions` while leaving
--   the original fallback/source rows intact as backups.
-- =============================================================================

begin;

-- -----------------------------------------------------------------------------
-- 1. Unified Per-User / Per-Vault Transaction Ledger (`vault_transactions`)
-- -----------------------------------------------------------------------------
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

-- -----------------------------------------------------------------------------
-- 2. NFT Studio, Personal Sui Kiosks, Collections & Platform Marketplace
-- -----------------------------------------------------------------------------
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

-- -----------------------------------------------------------------------------
-- 3. Orchestrator CAS State, Generic NFT Template Columns, MCP Idempotency,
--    and On-Chain Prediction Markets
-- -----------------------------------------------------------------------------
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

create index if not exists idx_orch_state_identity
  on orchestrator_state_versions (identity_id, created_at desc);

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

create index if not exists idx_nft_mcp_idempotency_created
  on nft_mcp_idempotency (created_at desc);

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

create index if not exists idx_prediction_markets_open
  on prediction_markets (resolved, close_time_ms desc);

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

create index if not exists idx_prediction_positions_owner
  on prediction_positions (owner_identity_id, redeemed, updated_at desc);

alter table orchestrator_state_versions enable row level security;
alter table nft_mcp_idempotency enable row level security;
alter table prediction_markets enable row level security;
alter table prediction_positions enable row level security;

-- -----------------------------------------------------------------------------
-- 4. iWallet Autopilot Persistence Schema (Milestone 1–4)
-- -----------------------------------------------------------------------------
create table if not exists autopilot_sessions (
  id uuid primary key default gen_random_uuid(),
  parent_identity_id text not null,
  session_vault_id text unique not null,
  keeper_address text not null,
  owner_address text,
  risk_tier text not null check (risk_tier in ('CONSERVATIVE', 'MODERATE', 'AGGRESSIVE')),
  initial_deposit_usd numeric(18, 6) not null,
  high_water_equity_usd numeric(18, 6) not null,
  max_slippage_bps integer not null default 100,
  max_daily_drawdown_bps integer not null default 500,
  paper_trade boolean not null default true,
  status text not null check (status in ('ACTIVE', 'PAUSED_IN_YIELD', 'COOLDOWN_24H', 'RECALLED')),
  expires_at timestamptz not null,
  last_grpc_checkpoint bigint not null default 0,
  boot_tx_digest text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_autopilot_sessions_parent_identity
  on autopilot_sessions (parent_identity_id, status);

create index if not exists idx_autopilot_sessions_status_expires
  on autopilot_sessions (status, expires_at);

create table if not exists autopilot_allocations (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references autopilot_sessions(id) on delete cascade,
  regime text not null check (regime in ('TREND_UP', 'RANGING', 'HIGH_VOL_DEFENSIVE')),
  confidence numeric(4, 3) not null,
  safe_harbor_pct integer not null check (safe_harbor_pct >= 0 and safe_harbor_pct <= 100),
  spot_momentum_pct integer not null check (spot_momentum_pct >= 0 and spot_momentum_pct <= 100),
  range_grid_pct integer not null check (range_grid_pct >= 0 and range_grid_pct <= 100),
  reasoning_summary text not null,
  chat_node_id text,
  tx_digest text,
  simulated_only boolean not null default true,
  created_at timestamptz not null default now(),
  constraint chk_autopilot_allocations_sum_100 check (
    safe_harbor_pct + spot_momentum_pct + range_grid_pct = 100
  )
);

create index if not exists idx_autopilot_allocations_session_created
  on autopilot_allocations (session_id, created_at desc);

create table if not exists autopilot_positions (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references autopilot_sessions(id) on delete cascade,
  cartridge_id text not null,
  coin_type text not null,
  entry_price_usd numeric(18, 8) not null,
  high_water_mark_usd numeric(18, 8) not null,
  trailing_stop_usd numeric(18, 8) not null,
  hard_stop_usd numeric(18, 8) not null,
  trailing_stop_bps integer not null,
  stagnation_deadline timestamptz not null,
  status text not null check (status in ('OPEN', 'CLOSING', 'CLOSED')),
  exit_reason text,
  exit_tx_digest text,
  realized_pnl_usd numeric(18, 6),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_autopilot_positions_active_coin
  on autopilot_positions (status, coin_type);

create index if not exists idx_autopilot_positions_session
  on autopilot_positions (session_id, status);

alter table autopilot_sessions enable row level security;
alter table autopilot_allocations enable row level security;
alter table autopilot_positions enable row level security;

-- -----------------------------------------------------------------------------
-- 5. Zero-Loss Backfill: `user_records.__iwallet_nft_studio_store__` -> SQL
--    (Original `user_records` row is NOT deleted or modified — kept as backup!)
-- -----------------------------------------------------------------------------

-- 5a. Backfill user_kiosks
with fb as (
  select (preferences_json::jsonb -> 'nftStudioFallback') as store
  from user_records
  where user_address = '__iwallet_nft_studio_store__'
    and preferences_json is not null
    and length(trim(preferences_json::text)) > 0
  limit 1
)
insert into user_kiosks (
  identity_id,
  owner_address,
  user_gmail,
  kiosk_id,
  kiosk_cap_id,
  tx_digest,
  created_at,
  updated_at
)
select
  lower(trim(k->>'identity_id')),
  lower(trim(k->>'owner_address')),
  nullif(lower(trim(coalesce(k->>'user_gmail', ''))), ''),
  lower(trim(k->>'kiosk_id')),
  lower(trim(k->>'kiosk_cap_id')),
  nullif(trim(coalesce(k->>'tx_digest', '')), ''),
  coalesce(nullif(trim(coalesce(k->>'created_at', '')), '')::timestamptz, now()),
  coalesce(nullif(trim(coalesce(k->>'updated_at', '')), '')::timestamptz, now())
from fb,
     lateral jsonb_array_elements(coalesce(fb.store->'kiosks', '[]'::jsonb)) as k
where coalesce(trim(k->>'identity_id'), '') <> ''
  and coalesce(trim(k->>'kiosk_id'), '') <> ''
  and coalesce(trim(k->>'kiosk_cap_id'), '') <> ''
  and coalesce(trim(k->>'owner_address'), '') <> ''
on conflict do nothing;

-- 5b. Backfill nft_collections
with fb as (
  select (preferences_json::jsonb -> 'nftStudioFallback') as store
  from user_records
  where user_address = '__iwallet_nft_studio_store__'
    and preferences_json is not null
    and length(trim(preferences_json::text)) > 0
  limit 1
)
insert into nft_collections (
  collection_id,
  admin_cap_id,
  package_id,
  nft_type,
  transfer_policy_id,
  creator_identity_id,
  creator_address,
  creator_gmail,
  name,
  symbol,
  description,
  image_url,
  banner_url,
  max_supply,
  minted_count,
  mint_price_mist,
  royalty_bps,
  lock_in_kiosk_default,
  mutable_metadata,
  mint_paused,
  template_kind,
  deployment_mode,
  module_name,
  struct_name,
  publisher_id,
  policy_cap_id,
  upgrade_cap_id,
  transferable,
  contract_manifest_json,
  tx_digest,
  created_at,
  updated_at
)
select
  lower(trim(c->>'collection_id')),
  lower(trim(c->>'admin_cap_id')),
  lower(trim(c->>'package_id')),
  trim(c->>'nft_type'),
  lower(trim(coalesce(c->>'transfer_policy_id', ''))),
  lower(trim(c->>'creator_identity_id')),
  lower(trim(c->>'creator_address')),
  nullif(lower(trim(coalesce(c->>'creator_gmail', ''))), ''),
  trim(c->>'name'),
  upper(trim(c->>'symbol')),
  coalesce(c->>'description', ''),
  coalesce(c->>'image_url', ''),
  coalesce(c->>'banner_url', ''),
  coalesce(nullif(trim(coalesce(c->>'max_supply', '')), '')::bigint, 0),
  coalesce(nullif(trim(coalesce(c->>'minted_count', '')), '')::bigint, 0),
  coalesce(nullif(trim(coalesce(c->>'mint_price_mist', '')), ''), '0'),
  coalesce(nullif(trim(coalesce(c->>'royalty_bps', '')), '')::integer, 500),
  coalesce((c->>'lock_in_kiosk_default')::boolean, true),
  coalesce((c->>'mutable_metadata')::boolean, true),
  coalesce((c->>'mint_paused')::boolean, false),
  coalesce(nullif(trim(coalesce(c->>'template_kind', '')), ''), 'collectible_pfp'),
  coalesce(nullif(trim(coalesce(c->>'deployment_mode', '')), ''), 'dedicated_contract'),
  coalesce(nullif(trim(coalesce(c->>'module_name', '')), ''), 'collection'),
  coalesce(nullif(trim(coalesce(c->>'struct_name', '')), ''), 'IWalletNft'),
  nullif(lower(trim(coalesce(c->>'publisher_id', ''))), ''),
  nullif(lower(trim(coalesce(c->>'policy_cap_id', ''))), ''),
  nullif(lower(trim(coalesce(c->>'upgrade_cap_id', ''))), ''),
  coalesce((c->>'transferable')::boolean, true),
  case when jsonb_typeof(c->'contract_manifest_json') = 'object' then c->'contract_manifest_json' else '{}'::jsonb end,
  nullif(trim(coalesce(c->>'tx_digest', '')), ''),
  coalesce(nullif(trim(coalesce(c->>'created_at', '')), '')::timestamptz, now()),
  coalesce(nullif(trim(coalesce(c->>'updated_at', '')), '')::timestamptz, now())
from fb,
     lateral jsonb_array_elements(coalesce(fb.store->'collections', '[]'::jsonb)) as c
where coalesce(trim(c->>'collection_id'), '') <> ''
on conflict (collection_id) do nothing;

-- 5c. Backfill platform_nfts
with fb as (
  select (preferences_json::jsonb -> 'nftStudioFallback') as store
  from user_records
  where user_address = '__iwallet_nft_studio_store__'
    and preferences_json is not null
    and length(trim(preferences_json::text)) > 0
  limit 1
)
insert into platform_nfts (
  nft_id,
  collection_id,
  nft_type,
  owner_identity_id,
  owner_address,
  owner_gmail,
  kiosk_id,
  custody_state,
  name,
  description,
  image_url,
  project_url,
  tier,
  edition,
  attributes_json,
  accessories_json,
  metadata_frozen,
  template_kind,
  custom_state_json,
  listed_price_mist,
  purchase_cap_id,
  reserved_buyer_address,
  last_tx_digest,
  created_at,
  updated_at
)
select
  lower(trim(n->>'nft_id')),
  nullif(lower(trim(coalesce(n->>'collection_id', ''))), ''),
  trim(n->>'nft_type'),
  lower(trim(n->>'owner_identity_id')),
  lower(trim(n->>'owner_address')),
  nullif(lower(trim(coalesce(n->>'owner_gmail', ''))), ''),
  nullif(lower(trim(coalesce(n->>'kiosk_id', ''))), ''),
  coalesce(nullif(trim(coalesce(n->>'custody_state', '')), ''), 'WALLET'),
  trim(n->>'name'),
  coalesce(n->>'description', ''),
  coalesce(n->>'image_url', ''),
  coalesce(n->>'project_url', ''),
  coalesce(nullif(trim(coalesce(n->>'tier', '')), ''), 'Standard'),
  greatest(1, coalesce(nullif(trim(coalesce(n->>'edition', '')), '')::bigint, 1)),
  case when jsonb_typeof(n->'attributes_json') = 'object' then n->'attributes_json' else '{}'::jsonb end,
  case when jsonb_typeof(n->'accessories_json') = 'array' then n->'accessories_json' else '[]'::jsonb end,
  coalesce((n->>'metadata_frozen')::boolean, false),
  coalesce(nullif(trim(coalesce(n->>'template_kind', '')), ''), 'collectible_pfp'),
  case when jsonb_typeof(n->'custom_state_json') = 'object' then n->'custom_state_json' else '{}'::jsonb end,
  nullif(trim(coalesce(n->>'listed_price_mist', '')), ''),
  nullif(lower(trim(coalesce(n->>'purchase_cap_id', ''))), ''),
  nullif(lower(trim(coalesce(n->>'reserved_buyer_address', ''))), ''),
  nullif(trim(coalesce(n->>'last_tx_digest', '')), ''),
  coalesce(nullif(trim(coalesce(n->>'created_at', '')), '')::timestamptz, now()),
  coalesce(nullif(trim(coalesce(n->>'updated_at', '')), '')::timestamptz, now())
from fb,
     lateral jsonb_array_elements(coalesce(fb.store->'nfts', '[]'::jsonb)) as n
where coalesce(trim(n->>'nft_id'), '') <> ''
on conflict (nft_id) do nothing;

-- 5d. Backfill nft_marketplace_activity (idempotent via NOT EXISTS)
with fb as (
  select (preferences_json::jsonb -> 'nftStudioFallback') as store
  from user_records
  where user_address = '__iwallet_nft_studio_store__'
    and preferences_json is not null
    and length(trim(preferences_json::text)) > 0
  limit 1
),
src as (
  select
    trim(a->>'event_kind') as event_kind,
    nullif(lower(trim(coalesce(a->>'nft_id', ''))), '') as nft_id,
    nullif(lower(trim(coalesce(a->>'collection_id', ''))), '') as collection_id,
    nullif(lower(trim(coalesce(a->>'kiosk_id', ''))), '') as kiosk_id,
    lower(trim(a->>'actor_identity_id')) as actor_identity_id,
    nullif(lower(trim(coalesce(a->>'counterparty_identity_id', ''))), '') as counterparty_identity_id,
    nullif(trim(coalesce(a->>'price_mist', '')), '') as price_mist,
    nullif(trim(coalesce(a->>'royalty_mist', '')), '') as royalty_mist,
    coalesce(a->>'summary', '') as summary,
    nullif(trim(coalesce(a->>'tx_digest', '')), '') as tx_digest,
    case when jsonb_typeof(a->'metadata_json') = 'object' then a->'metadata_json' else '{}'::jsonb end as metadata_json,
    coalesce(nullif(trim(coalesce(a->>'created_at', '')), '')::timestamptz, now()) as created_at
  from fb,
       lateral jsonb_array_elements(coalesce(fb.store->'activity', '[]'::jsonb)) as a
  where coalesce(trim(a->>'event_kind'), '') <> ''
    and coalesce(trim(a->>'actor_identity_id'), '') <> ''
)
insert into nft_marketplace_activity (
  event_kind,
  nft_id,
  collection_id,
  kiosk_id,
  actor_identity_id,
  counterparty_identity_id,
  price_mist,
  royalty_mist,
  summary,
  tx_digest,
  metadata_json,
  created_at
)
select
  s.event_kind,
  s.nft_id,
  s.collection_id,
  s.kiosk_id,
  s.actor_identity_id,
  s.counterparty_identity_id,
  s.price_mist,
  s.royalty_mist,
  s.summary,
  s.tx_digest,
  s.metadata_json,
  s.created_at
from src s
where not exists (
  select 1
  from nft_marketplace_activity existing
  where existing.event_kind = s.event_kind
    and coalesce(existing.nft_id, '') = coalesce(s.nft_id, '')
    and coalesce(existing.collection_id, '') = coalesce(s.collection_id, '')
    and existing.actor_identity_id = s.actor_identity_id
    and coalesce(existing.tx_digest, '') = coalesce(s.tx_digest, '')
    and existing.summary = s.summary
    and existing.created_at = s.created_at
)
order by s.created_at asc;

-- -----------------------------------------------------------------------------
-- 6. Zero-Loss Backfill: `asset_transfers` -> `vault_transactions`
--    (Original `asset_transfers` rows are NOT modified or deleted!)
-- -----------------------------------------------------------------------------
insert into vault_transactions (
  tx_digest,
  identity_id,
  user_address,
  user_gmail,
  protocol,
  action,
  category,
  direction,
  status,
  asset_symbol,
  coin_type,
  amount_raw,
  amount_formatted,
  counterparty_address,
  summary,
  suiscan_url,
  metadata_json,
  executed_at,
  created_at
)
select distinct on (
  trim(t.tx_digest),
  lower(trim(coalesce(
    nullif(t.policy_object_id, ''),
    case when upper(coalesce(t.direction, '')) = 'SEND' then t.sender_address else t.recipient_address end,
    ''
  ))),
  case when upper(coalesce(t.direction, '')) = 'SEND' then 'send' else 'receive' end
)
  trim(t.tx_digest) as tx_digest,
  lower(trim(coalesce(
    nullif(t.policy_object_id, ''),
    case when upper(coalesce(t.direction, '')) = 'SEND' then t.sender_address else t.recipient_address end,
    ''
  ))) as identity_id,
  nullif(lower(trim(coalesce(a.user_address, ''))), '') as user_address,
  nullif(lower(trim(coalesce(a.authorized_gmail, ''))), '') as user_gmail,
  'iwallet' as protocol,
  case when upper(coalesce(t.direction, '')) = 'SEND' then 'send' else 'receive' end as action,
  case when upper(coalesce(t.direction, '')) = 'SEND' then 'send' else 'receive' end as category,
  case when upper(coalesce(t.direction, '')) = 'SEND' then 'OUT' else 'IN' end as direction,
  'SUCCESS' as status,
  nullif(trim(coalesce(t.asset_symbol, '')), '') as asset_symbol,
  nullif(trim(coalesce(t.coin_type, '')), '') as coin_type,
  nullif(trim(coalesce(t.amount_raw::text, '')), '') as amount_raw,
  nullif(trim(coalesce(t.amount_formatted, '')), '') as amount_formatted,
  nullif(lower(trim(coalesce(
    case when upper(coalesce(t.direction, '')) = 'SEND' then t.recipient_address else t.sender_address end,
    ''
  ))), '') as counterparty_address,
  case
    when upper(coalesce(t.direction, '')) = 'SEND' then
      'Sent ' || coalesce(t.amount_formatted, '') ||
      case when nullif(trim(coalesce(t.recipient_address, '')), '') is not null then ' to ' || trim(t.recipient_address) else '' end
    else
      'Received ' || coalesce(t.amount_formatted, '') ||
      case when nullif(trim(coalesce(t.sender_address, '')), '') is not null then ' from ' || trim(t.sender_address) else '' end
  end as summary,
  case when nullif(trim(coalesce(t.tx_digest, '')), '') is not null then 'https://suiscan.xyz/testnet/tx/' || trim(t.tx_digest) else null end as suiscan_url,
  jsonb_build_object('source', 'asset_transfers_backfill', 'asset_transfer_id', t.id) as metadata_json,
  coalesce(nullif(trim(coalesce(t.created_at::text, '')), '')::timestamptz, now()) as executed_at,
  coalesce(nullif(trim(coalesce(t.created_at::text, '')), '')::timestamptz, now()) as created_at
from asset_transfers t
left join lateral (
  select ua.user_address, ua.authorized_gmail
  from iwallet_user_agents ua
  where lower(trim(ua.identity_id)) = lower(trim(coalesce(
    nullif(t.policy_object_id, ''),
    case when upper(coalesce(t.direction, '')) = 'SEND' then t.sender_address else t.recipient_address end,
    ''
  )))
  limit 1
) a on true
where nullif(trim(coalesce(t.tx_digest, '')), '') is not null
  and lower(trim(coalesce(
    nullif(t.policy_object_id, ''),
    case when upper(coalesce(t.direction, '')) = 'SEND' then t.sender_address else t.recipient_address end,
    ''
  ))) <> ''
order by
  trim(t.tx_digest),
  lower(trim(coalesce(
    nullif(t.policy_object_id, ''),
    case when upper(coalesce(t.direction, '')) = 'SEND' then t.sender_address else t.recipient_address end,
    ''
  ))),
  case when upper(coalesce(t.direction, '')) = 'SEND' then 'send' else 'receive' end,
  t.id asc
on conflict (tx_digest, identity_id, action) do nothing;

-- Force Supabase PostgREST to reload its schema cache immediately
notify pgrst, 'reload schema';

commit;

-- -----------------------------------------------------------------------------
-- 7. Post-Migration Row-Count Verification Summary
-- -----------------------------------------------------------------------------
select
  (select count(*) from user_kiosks) as migrated_kiosks,
  (select count(*) from nft_collections) as migrated_collections,
  (select count(*) from platform_nfts) as migrated_nfts,
  (select count(*) from nft_marketplace_activity) as migrated_activity,
  (select count(*) from vault_transactions) as migrated_vault_transactions,
  (select count(*) from user_records) as preserved_user_records,
  (select count(*) from iwallet_user_agents) as preserved_agents,
  (select count(*) from asset_transfers) as preserved_asset_transfers;
