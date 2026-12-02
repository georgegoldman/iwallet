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
