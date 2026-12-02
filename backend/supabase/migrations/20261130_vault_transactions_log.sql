-- =============================================================================
-- Unified Per-User / Per-Vault Transaction Ledger (`vault_transactions`)
-- Chain remains the single source of truth for live balances (never cached);
-- every executed on-chain transaction across all protocols (iWallet, DeepBook,
-- Memcoin Launchpad, SuiNS, NFT, Policy, External deposits) is logged here for
-- fast, indexed, multi-tenant lookup.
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
