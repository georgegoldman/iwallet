-- =============================================================================
-- Orchestrator Append-Only CAS State Store, Generic NFT Templates,
-- MCP Idempotency, and On-Chain Prediction Markets
-- =============================================================================

-- 1. Layer 2 Append-Only Versioned State Store (CAS)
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

-- 2. Extend nft_collections for Generic Dynamic Move 2024 Templates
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

-- 3. Extend platform_nfts for template & domain-specific custom state
alter table if exists platform_nfts
  add column if not exists template_kind text not null default 'collectible_pfp',
  add column if not exists custom_state_json jsonb not null default '{}'::jsonb;

-- 4. MCP Mutating Tool Idempotency Cache
create table if not exists nft_mcp_idempotency (
  idempotency_key text primary key,
  principal_key text not null,
  tool_name text not null,
  result_json jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_nft_mcp_idempotency_created
  on nft_mcp_idempotency (created_at desc);

-- 5. On-Chain Prediction Markets & Positions (prediction-protocol)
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
