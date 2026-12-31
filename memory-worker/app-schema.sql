-- =============================================================================
-- iWallet App Database D1 Schema (SQLite)
-- Complete relational schema migrated from backend/supabase/schema.sql +
-- migrations (everything except agent_user_facts, agent_semantic_memories,
-- and chat_search_index which live in the `iwallet-memory` D1 database).
--
-- Type mapping:
--   BIGINT GENERATED ALWAYS AS IDENTITY -> INTEGER PRIMARY KEY AUTOINCREMENT
--   UUID                                -> TEXT PRIMARY KEY
--   TIMESTAMPTZ                         -> TEXT (ISO-8601 UTC string)
--   JSONB / TEXT[]                      -> TEXT (JSON)
--   BOOLEAN                             -> INTEGER (0/1)
--   NUMERIC / DOUBLE PRECISION          -> REAL
--
-- NOTE: no BEGIN/COMMIT wrappers (D1 wraps file imports itself).
-- Idempotent: safe to re-run.
-- =============================================================================

-- 1. Core protocol & account tables -------------------------------------------

CREATE TABLE IF NOT EXISTS protocol_objects (
  key        TEXT PRIMARY KEY,
  object_id  TEXT NOT NULL,
  description TEXT,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS user_policies (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  user_address     TEXT,
  policy_object_id TEXT NOT NULL,
  max_exposure_mist TEXT,
  tx_digest        TEXT,
  created_at       TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_user_policies_user_ci
  ON user_policies (lower(user_address), id DESC);
CREATE INDEX IF NOT EXISTS idx_user_policies_policy_ci
  ON user_policies (lower(policy_object_id));

CREATE TABLE IF NOT EXISTS launched_tokens (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  creator_address     TEXT,
  token_symbol        TEXT NOT NULL,
  token_name          TEXT NOT NULL,
  coin_type           TEXT NOT NULL,
  treasury_cap_id     TEXT,
  tunnel_object_id    TEXT,
  policy_object_id    TEXT,
  graduation_vault_id TEXT,
  cetus_pool_id       TEXT,
  position_nft_id     TEXT,
  last_token_coin_id  TEXT,
  status              TEXT DEFAULT 'ACTIVE_TUNNEL',
  publish_digest      TEXT,
  tunnel_digest       TEXT,
  created_at          TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_launched_tokens_coin_type
  ON launched_tokens (coin_type);
CREATE INDEX IF NOT EXISTS idx_launched_tokens_symbol_ci
  ON launched_tokens (lower(token_symbol));
CREATE INDEX IF NOT EXISTS idx_launched_tokens_tunnel_ci
  ON launched_tokens (lower(tunnel_object_id));
CREATE INDEX IF NOT EXISTS idx_launched_tokens_creator_ci
  ON launched_tokens (lower(creator_address), id DESC);

CREATE TABLE IF NOT EXISTS token_trades (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  tunnel_object_id  TEXT NOT NULL,
  token_symbol      TEXT NOT NULL,
  side              TEXT NOT NULL,
  sui_amount_mist   TEXT NOT NULL,
  token_amount_raw  TEXT NOT NULL,
  reserve_sui_mist  TEXT NOT NULL,
  reserve_token_raw TEXT NOT NULL,
  price_sui         REAL NOT NULL,
  tx_digest         TEXT,
  trader            TEXT DEFAULT 'agent',
  created_at        TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_token_trades_tunnel_id
  ON token_trades (tunnel_object_id, id DESC);

CREATE TABLE IF NOT EXISTS asset_transfers (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  direction         TEXT NOT NULL,
  asset_symbol      TEXT NOT NULL,
  coin_type         TEXT NOT NULL,
  amount_formatted  TEXT NOT NULL,
  amount_raw        TEXT NOT NULL,
  sender_address    TEXT NOT NULL,
  recipient_address TEXT NOT NULL,
  tx_digest         TEXT,
  policy_object_id  TEXT,
  created_at        TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_asset_transfers_digest
  ON asset_transfers (tx_digest);
CREATE INDEX IF NOT EXISTS idx_asset_transfers_sender_ci
  ON asset_transfers (lower(sender_address), id DESC);
CREATE INDEX IF NOT EXISTS idx_asset_transfers_recipient_ci
  ON asset_transfers (lower(recipient_address), id DESC);
CREATE INDEX IF NOT EXISTS idx_asset_transfers_policy_ci
  ON asset_transfers (lower(policy_object_id), id DESC);

CREATE TABLE IF NOT EXISTS iwallet_user_agents (
  id                      INTEGER PRIMARY KEY AUTOINCREMENT,
  user_address            TEXT NOT NULL,
  agent_name              TEXT NOT NULL UNIQUE,
  identity_id             TEXT NOT NULL UNIQUE,
  identity_hash_hex       TEXT NOT NULL,
  identity_hash_dec       TEXT,
  identity_hash_le        TEXT,
  budget_cap_mist         TEXT DEFAULT '500000000',
  suins_name              TEXT,
  authorized_gmail        TEXT,
  zklogin_suins_name      TEXT,
  agent_call_name         TEXT,
  agent_pronunciation     TEXT,
  sealed_credentials_json TEXT,
  kdf_salt                TEXT,
  encrypted_zk_secret_json TEXT,
  encrypted_salt_json     TEXT,
  encrypted_w_json        TEXT,
  allow_recipients_json   TEXT,
  expiration_ms           INTEGER,
  tx_digest               TEXT,
  created_at              TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_iwallet_agents_user_ci
  ON iwallet_user_agents (lower(user_address), id DESC);
CREATE INDEX IF NOT EXISTS idx_iwallet_agents_identity_ci
  ON iwallet_user_agents (lower(identity_id));
CREATE INDEX IF NOT EXISTS idx_iwallet_agents_gmail_ci
  ON iwallet_user_agents (lower(authorized_gmail), id DESC);
CREATE INDEX IF NOT EXISTS idx_iwallet_agents_name_ci
  ON iwallet_user_agents (lower(agent_name));
CREATE INDEX IF NOT EXISTS idx_iwallet_agents_suins_ci
  ON iwallet_user_agents (lower(suins_name));
CREATE INDEX IF NOT EXISTS idx_iwallet_agents_call_name_ci
  ON iwallet_user_agents (lower(agent_call_name));

CREATE TABLE IF NOT EXISTS zklogin_accounts (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  gmail_email           TEXT NOT NULL UNIQUE,
  zklogin_address       TEXT NOT NULL UNIQUE,
  zklogin_suins_name    TEXT,
  zklogin_suins_subname TEXT,
  zklogin_suins_nft_id  TEXT,
  gas_station_tx_digest TEXT,
  iwallet_identity_id   TEXT,
  iwallet_agent_name    TEXT,
  iwallet_suins_name    TEXT,
  ephemeral_secret_key  TEXT,
  jwt_token             TEXT,
  ephemeral_public_key  TEXT,
  zk_randomness         TEXT,
  zk_max_epoch          INTEGER,
  agent_call_name       TEXT,
  agent_pronunciation   TEXT,
  updated_at            TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_zklogin_accounts_gmail_ci
  ON zklogin_accounts (lower(gmail_email));
CREATE INDEX IF NOT EXISTS idx_zklogin_accounts_address_ci
  ON zklogin_accounts (lower(zklogin_address));

CREATE TABLE IF NOT EXISTS user_records (
  user_address          TEXT PRIMARY KEY,
  gmail_email           TEXT,
  auth_mode             TEXT,
  zklogin_suins_name    TEXT,
  zklogin_suins_nft_id  TEXT,
  iwallet_agent_name    TEXT,
  iwallet_identity_id   TEXT,
  iwallet_suins_name    TEXT,
  agent_call_name       TEXT,
  agent_pronunciation   TEXT,
  active_policy_id      TEXT,
  max_budget_sui        TEXT,
  gas_station_tx_digest TEXT,
  wallet_sui_mist       TEXT,
  wallet_formatted_sui  TEXT,
  agent_sui_mist        TEXT,
  agent_formatted_sui   TEXT,
  agent_usdc_raw        TEXT,
  agent_formatted_usdc  TEXT,
  chat_messages_json    TEXT,
  latest_receipt_json   TEXT,
  preferences_json      TEXT,
  updated_at            TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_user_records_addr_ci
  ON user_records (lower(user_address));
CREATE INDEX IF NOT EXISTS idx_user_records_gmail_ci
  ON user_records (lower(gmail_email));
CREATE INDEX IF NOT EXISTS idx_user_records_identity_ci
  ON user_records (lower(iwallet_identity_id));
CREATE INDEX IF NOT EXISTS idx_user_records_suins_ci
  ON user_records (lower(iwallet_suins_name));
CREATE INDEX IF NOT EXISTS idx_user_records_call_name_ci
  ON user_records (lower(agent_call_name));
CREATE INDEX IF NOT EXISTS idx_user_records_updated
  ON user_records (updated_at DESC);

-- Transparent chunked overflow for oversized `user_records.chat_messages_json` (>256 KB)
-- so D1's 1 MB row/statement limit is never hit and zero history is lost.
CREATE TABLE IF NOT EXISTS user_record_chat_chunks (
  user_address TEXT    NOT NULL,
  chunk_index  INTEGER NOT NULL,
  chunk_text   TEXT    NOT NULL,
  PRIMARY KEY (user_address, chunk_index)
);

CREATE TABLE IF NOT EXISTS user_balances (
  address            TEXT PRIMARY KEY,
  account_type       TEXT,
  owner_address      TEXT,
  gmail_email        TEXT,
  sui_mist           TEXT,
  sui_balance        REAL,
  formatted_sui      TEXT,
  staged_sui_mist    TEXT,
  receiving_sui_mist TEXT,
  usdc_raw           TEXT,
  formatted_usdc     TEXT,
  staged_usdc_raw    TEXT,
  receiving_usdc_raw TEXT,
  tokens_json        TEXT,
  updated_at         TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- 2. Causal Message DAG & Ingest Queue ----------------------------------------

CREATE TABLE IF NOT EXISTS chat_dag_nodes (
  node_id           TEXT PRIMARY KEY,
  room_key          TEXT NOT NULL,
  user_address      TEXT,
  user_gmail        TEXT,
  vault_id          TEXT,
  node_kind         TEXT NOT NULL DEFAULT 'agent_reply',
  role              TEXT NOT NULL DEFAULT 'agent',
  parent_ids        TEXT NOT NULL DEFAULT '[]',
  lamport_clock     INTEGER NOT NULL,
  created_at_ms     INTEGER NOT NULL,
  display_timestamp TEXT,
  content_text      TEXT NOT NULL DEFAULT '',
  payload_json      TEXT NOT NULL DEFAULT '{}',
  content_hash      TEXT NOT NULL,
  source            TEXT NOT NULL DEFAULT 'chat',
  session_id        TEXT,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (room_key, content_hash)
);

CREATE INDEX IF NOT EXISTS idx_chat_dag_nodes_room_clock
  ON chat_dag_nodes (room_key, lamport_clock DESC, created_at_ms DESC);
CREATE INDEX IF NOT EXISTS idx_chat_dag_nodes_room_kind
  ON chat_dag_nodes (room_key, node_kind, lamport_clock DESC);
CREATE INDEX IF NOT EXISTS idx_chat_dag_nodes_kind_room_clock
  ON chat_dag_nodes (node_kind, room_key, lamport_clock DESC);

CREATE TABLE IF NOT EXISTS chat_dag_edges (
  room_key   TEXT NOT NULL,
  parent_id  TEXT NOT NULL REFERENCES chat_dag_nodes(node_id) ON DELETE CASCADE,
  child_id   TEXT NOT NULL REFERENCES chat_dag_nodes(node_id) ON DELETE CASCADE,
  edge_kind  TEXT NOT NULL DEFAULT 'follows',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (room_key, parent_id, child_id, edge_kind),
  CHECK (parent_id <> child_id)
);

CREATE INDEX IF NOT EXISTS idx_chat_dag_edges_parent
  ON chat_dag_edges (room_key, parent_id);
CREATE INDEX IF NOT EXISTS idx_chat_dag_edges_child
  ON chat_dag_edges (room_key, child_id);

CREATE TABLE IF NOT EXISTS chat_dag_room_heads (
  room_key          TEXT PRIMARY KEY,
  head_node_ids     TEXT NOT NULL DEFAULT '[]',
  max_lamport_clock INTEGER NOT NULL DEFAULT 0,
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS chat_ingest_queue (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id     TEXT NOT NULL UNIQUE,
  room_key     TEXT NOT NULL,
  node_id      TEXT NOT NULL,
  event_type   TEXT NOT NULL DEFAULT 'NODE_INDEX_UPSERT',
  payload_json TEXT NOT NULL DEFAULT '{}',
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'done', 'dead_letter')),
  attempts     INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  available_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  locked_by    TEXT,
  locked_at    TEXT,
  last_error   TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  processed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_chat_ingest_queue_claim
  ON chat_ingest_queue (status, available_at ASC, id ASC);
CREATE INDEX IF NOT EXISTS idx_chat_ingest_queue_room_status
  ON chat_ingest_queue (room_key, status);

-- 3. Unified Transaction Ledger -----------------------------------------------

CREATE TABLE IF NOT EXISTS vault_transactions (
  id                         INTEGER PRIMARY KEY AUTOINCREMENT,
  tx_digest                  TEXT NOT NULL,
  identity_id                TEXT NOT NULL,
  user_address               TEXT,
  user_gmail                 TEXT,
  protocol                   TEXT NOT NULL,
  action                     TEXT NOT NULL,
  category                   TEXT NOT NULL DEFAULT 'other',
  direction                  TEXT NOT NULL DEFAULT 'SELF',
  status                     TEXT NOT NULL DEFAULT 'SUCCESS',
  asset_symbol               TEXT,
  coin_type                  TEXT,
  amount_raw                 TEXT,
  amount_formatted           TEXT,
  secondary_asset_symbol     TEXT,
  secondary_coin_type        TEXT,
  secondary_amount_raw       TEXT,
  secondary_amount_formatted TEXT,
  counterparty_address       TEXT,
  counterparty_handle        TEXT,
  summary                    TEXT NOT NULL,
  suiscan_url                TEXT,
  metadata_json              TEXT NOT NULL DEFAULT '{}',
  executed_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_at                 TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tx_digest, identity_id, action)
);

CREATE INDEX IF NOT EXISTS idx_vault_tx_identity_exec
  ON vault_transactions (lower(identity_id), executed_at DESC);
CREATE INDEX IF NOT EXISTS idx_vault_tx_user_exec
  ON vault_transactions (lower(user_address), executed_at DESC);
CREATE INDEX IF NOT EXISTS idx_vault_tx_gmail_exec
  ON vault_transactions (lower(user_gmail), executed_at DESC);
CREATE INDEX IF NOT EXISTS idx_vault_tx_digest
  ON vault_transactions (tx_digest);

-- 4. NFT Studio, Kiosks, Collections & Marketplace ----------------------------

CREATE TABLE IF NOT EXISTS user_kiosks (
  identity_id   TEXT PRIMARY KEY,
  owner_address TEXT NOT NULL,
  user_gmail    TEXT,
  kiosk_id      TEXT NOT NULL UNIQUE,
  kiosk_cap_id  TEXT NOT NULL UNIQUE,
  tx_digest     TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_user_kiosks_id_ci
  ON user_kiosks (lower(identity_id));
CREATE INDEX IF NOT EXISTS idx_user_kiosks_kiosk_ci
  ON user_kiosks (lower(kiosk_id));
CREATE INDEX IF NOT EXISTS idx_user_kiosks_owner_ci
  ON user_kiosks (lower(owner_address));

CREATE TABLE IF NOT EXISTS nft_collections (
  collection_id          TEXT PRIMARY KEY,
  admin_cap_id           TEXT NOT NULL,
  package_id             TEXT NOT NULL,
  nft_type               TEXT NOT NULL,
  transfer_policy_id     TEXT NOT NULL,
  creator_identity_id    TEXT NOT NULL,
  creator_address        TEXT NOT NULL,
  creator_gmail          TEXT,
  name                   TEXT NOT NULL,
  symbol                 TEXT NOT NULL,
  description            TEXT NOT NULL DEFAULT '',
  image_url              TEXT NOT NULL DEFAULT '',
  banner_url             TEXT NOT NULL DEFAULT '',
  max_supply             INTEGER NOT NULL DEFAULT 0,
  minted_count           INTEGER NOT NULL DEFAULT 0,
  mint_price_mist        TEXT NOT NULL DEFAULT '0',
  royalty_bps            INTEGER NOT NULL DEFAULT 500,
  lock_in_kiosk_default  INTEGER NOT NULL DEFAULT 1,
  mutable_metadata       INTEGER NOT NULL DEFAULT 1,
  mint_paused            INTEGER NOT NULL DEFAULT 0,
  tx_digest              TEXT,
  template_kind          TEXT NOT NULL DEFAULT 'collectible_pfp',
  deployment_mode        TEXT NOT NULL DEFAULT 'dedicated_contract',
  module_name            TEXT NOT NULL DEFAULT 'collection',
  struct_name            TEXT NOT NULL DEFAULT 'IWalletNft',
  publisher_id           TEXT,
  policy_cap_id          TEXT,
  upgrade_cap_id         TEXT,
  transferable           INTEGER NOT NULL DEFAULT 1,
  contract_manifest_json TEXT NOT NULL DEFAULT '{}',
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_nft_collections_id_ci
  ON nft_collections (lower(collection_id));
CREATE INDEX IF NOT EXISTS idx_nft_collections_creator_ci
  ON nft_collections (lower(creator_identity_id), created_at DESC);
CREATE INDEX IF NOT EXISTS idx_nft_collections_symbol_ci
  ON nft_collections (lower(symbol));
CREATE INDEX IF NOT EXISTS idx_nft_collections_created
  ON nft_collections (created_at DESC);

CREATE TABLE IF NOT EXISTS platform_nfts (
  nft_id                 TEXT PRIMARY KEY,
  collection_id          TEXT,
  nft_type               TEXT NOT NULL,
  owner_identity_id      TEXT NOT NULL,
  owner_address          TEXT NOT NULL,
  owner_gmail            TEXT,
  kiosk_id               TEXT,
  custody_state          TEXT NOT NULL DEFAULT 'WALLET',
  name                   TEXT NOT NULL,
  description            TEXT NOT NULL DEFAULT '',
  image_url              TEXT NOT NULL DEFAULT '',
  project_url            TEXT NOT NULL DEFAULT '',
  tier                   TEXT NOT NULL DEFAULT 'Standard',
  edition                INTEGER NOT NULL DEFAULT 1,
  attributes_json        TEXT NOT NULL DEFAULT '{}',
  accessories_json       TEXT NOT NULL DEFAULT '[]',
  metadata_frozen        INTEGER NOT NULL DEFAULT 0,
  listed_price_mist      TEXT,
  purchase_cap_id        TEXT,
  reserved_buyer_address TEXT,
  last_tx_digest         TEXT,
  template_kind          TEXT NOT NULL DEFAULT 'collectible_pfp',
  custom_state_json      TEXT NOT NULL DEFAULT '{}',
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_platform_nfts_id_ci
  ON platform_nfts (lower(nft_id));
CREATE INDEX IF NOT EXISTS idx_platform_nfts_owner_ci
  ON platform_nfts (lower(owner_identity_id), updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_platform_nfts_collection_ci
  ON platform_nfts (lower(collection_id), edition ASC);
CREATE INDEX IF NOT EXISTS idx_platform_nfts_custody
  ON platform_nfts (custody_state, updated_at DESC);

CREATE TABLE IF NOT EXISTS nft_marketplace_activity (
  id                       INTEGER PRIMARY KEY AUTOINCREMENT,
  event_kind               TEXT NOT NULL,
  nft_id                   TEXT,
  collection_id            TEXT,
  kiosk_id                 TEXT,
  actor_identity_id        TEXT NOT NULL,
  counterparty_identity_id TEXT,
  price_mist               TEXT,
  royalty_mist             TEXT,
  summary                  TEXT NOT NULL,
  tx_digest                TEXT,
  metadata_json            TEXT NOT NULL DEFAULT '{}',
  created_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_nft_activity_created
  ON nft_marketplace_activity (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_nft_activity_nft_ci
  ON nft_marketplace_activity (lower(nft_id), created_at DESC);
CREATE INDEX IF NOT EXISTS idx_nft_activity_collection_ci
  ON nft_marketplace_activity (lower(collection_id), created_at DESC);

-- 5. Orchestrator CAS, Idempotency & Prediction Markets -----------------------

CREATE TABLE IF NOT EXISTS orchestrator_state_versions (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  scope_key            TEXT NOT NULL,
  identity_id          TEXT,
  mem_version          INTEGER NOT NULL,
  sui_identity_version TEXT,
  state_hash           TEXT NOT NULL,
  previous_hash        TEXT,
  author_agent         TEXT NOT NULL DEFAULT 'orchestrator',
  summary              TEXT NOT NULL DEFAULT '',
  tx_digest            TEXT,
  state_json           TEXT NOT NULL DEFAULT '{}',
  pending_action_json  TEXT,
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (scope_key, mem_version)
);

CREATE INDEX IF NOT EXISTS idx_orch_state_scope_ver
  ON orchestrator_state_versions (scope_key, mem_version DESC);

CREATE TABLE IF NOT EXISTS nft_mcp_idempotency (
  idempotency_key TEXT PRIMARY KEY,
  principal_key   TEXT NOT NULL,
  tool_name       TEXT NOT NULL,
  result_json     TEXT NOT NULL,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS prediction_markets (
  market_id            TEXT PRIMARY KEY,
  package_id           TEXT NOT NULL,
  question             TEXT NOT NULL,
  category             TEXT NOT NULL DEFAULT 'crypto',
  collateral_coin_type TEXT NOT NULL DEFAULT '0x2::sui::SUI',
  outcomes_json        TEXT NOT NULL DEFAULT '["YES","NO"]',
  reserves_json        TEXT NOT NULL DEFAULT '[]',
  total_volume_mist    TEXT NOT NULL DEFAULT '0',
  fee_bps              INTEGER NOT NULL DEFAULT 100,
  close_time_ms        INTEGER NOT NULL DEFAULT 0,
  resolved             INTEGER NOT NULL DEFAULT 0,
  winning_outcome      INTEGER,
  creator_identity_id  TEXT NOT NULL,
  resolver_address     TEXT NOT NULL,
  tx_digest            TEXT,
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_prediction_markets_id_ci
  ON prediction_markets (lower(market_id));
CREATE INDEX IF NOT EXISTS idx_prediction_markets_created
  ON prediction_markets (created_at DESC);

CREATE TABLE IF NOT EXISTS prediction_positions (
  position_id       TEXT PRIMARY KEY,
  market_id         TEXT NOT NULL,
  owner_identity_id TEXT NOT NULL,
  owner_address     TEXT NOT NULL,
  owner_gmail       TEXT,
  outcome_index     INTEGER NOT NULL,
  outcome_label     TEXT NOT NULL,
  shares_mist       TEXT NOT NULL DEFAULT '0',
  cost_mist         TEXT NOT NULL DEFAULT '0',
  redeemed          INTEGER NOT NULL DEFAULT 0,
  payout_mist       TEXT,
  tx_digest         TEXT,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_prediction_positions_owner_ci
  ON prediction_positions (lower(owner_identity_id), updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_prediction_positions_market_ci
  ON prediction_positions (lower(market_id));

-- 6. Autopilot Trading Sessions -----------------------------------------------

CREATE TABLE IF NOT EXISTS autopilot_sessions (
  id                     TEXT PRIMARY KEY,
  parent_identity_id     TEXT NOT NULL,
  session_vault_id       TEXT NOT NULL UNIQUE,
  keeper_address         TEXT NOT NULL,
  owner_address          TEXT,
  risk_tier              TEXT NOT NULL CHECK (risk_tier IN ('CONSERVATIVE', 'MODERATE', 'AGGRESSIVE')),
  initial_deposit_usd    REAL NOT NULL,
  high_water_equity_usd  REAL NOT NULL,
  max_slippage_bps       INTEGER NOT NULL DEFAULT 100,
  max_daily_drawdown_bps INTEGER NOT NULL DEFAULT 500,
  paper_trade            INTEGER NOT NULL DEFAULT 1,
  status                 TEXT NOT NULL CHECK (status IN ('ACTIVE', 'PAUSED_IN_YIELD', 'COOLDOWN_24H', 'RECALLED')),
  expires_at             TEXT NOT NULL,
  last_grpc_checkpoint   INTEGER NOT NULL DEFAULT 0,
  boot_tx_digest         TEXT,
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_autopilot_sessions_parent
  ON autopilot_sessions (parent_identity_id, status);
CREATE INDEX IF NOT EXISTS idx_autopilot_sessions_owner_ci
  ON autopilot_sessions (lower(owner_address), created_at DESC);
CREATE INDEX IF NOT EXISTS idx_autopilot_sessions_status_expires
  ON autopilot_sessions (status, expires_at);

CREATE TABLE IF NOT EXISTS autopilot_allocations (
  id                TEXT PRIMARY KEY,
  session_id        TEXT NOT NULL REFERENCES autopilot_sessions(id) ON DELETE CASCADE,
  regime            TEXT NOT NULL CHECK (regime IN ('TREND_UP', 'RANGING', 'HIGH_VOL_DEFENSIVE')),
  confidence        REAL NOT NULL,
  safe_harbor_pct   INTEGER NOT NULL CHECK (safe_harbor_pct >= 0 AND safe_harbor_pct <= 100),
  spot_momentum_pct INTEGER NOT NULL CHECK (spot_momentum_pct >= 0 AND spot_momentum_pct <= 100),
  range_grid_pct    INTEGER NOT NULL CHECK (range_grid_pct >= 0 AND range_grid_pct <= 100),
  reasoning_summary TEXT NOT NULL,
  chat_node_id      TEXT,
  tx_digest         TEXT,
  simulated_only    INTEGER NOT NULL DEFAULT 1,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (safe_harbor_pct + spot_momentum_pct + range_grid_pct = 100)
);

CREATE INDEX IF NOT EXISTS idx_autopilot_allocations_session_created
  ON autopilot_allocations (session_id, created_at DESC);

CREATE TABLE IF NOT EXISTS autopilot_positions (
  id                  TEXT PRIMARY KEY,
  session_id          TEXT NOT NULL REFERENCES autopilot_sessions(id) ON DELETE CASCADE,
  cartridge_id        TEXT NOT NULL,
  coin_type           TEXT NOT NULL,
  entry_price_usd     REAL NOT NULL,
  high_water_mark_usd REAL NOT NULL,
  trailing_stop_usd   REAL NOT NULL,
  hard_stop_usd       REAL NOT NULL,
  trailing_stop_bps   INTEGER NOT NULL,
  stagnation_deadline TEXT NOT NULL,
  status              TEXT NOT NULL CHECK (status IN ('OPEN', 'CLOSING', 'CLOSED')),
  exit_reason         TEXT,
  exit_tx_digest      TEXT,
  realized_pnl_usd    REAL,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_autopilot_positions_active_coin
  ON autopilot_positions (status, coin_type);
CREATE INDEX IF NOT EXISTS idx_autopilot_positions_session
  ON autopilot_positions (session_id, status);

-- 7. Sessions & System Error Telemetry ----------------------------------------

CREATE TABLE IF NOT EXISTS user_sessions (
  jti          TEXT PRIMARY KEY,
  user_gmail   TEXT,
  user_address TEXT,
  identity_id  TEXT,
  agent_name   TEXT,
  kind         TEXT NOT NULL DEFAULT 'user',
  method       TEXT NOT NULL DEFAULT 'google',
  issued_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at   TEXT NOT NULL,
  revoked_at   TEXT,
  ws_connected INTEGER NOT NULL DEFAULT 0,
  user_agent   TEXT
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_active
  ON user_sessions (revoked_at, expires_at DESC, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_sessions_gmail
  ON user_sessions (user_gmail, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_sessions_identity
  ON user_sessions (identity_id, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS system_error_events (
  id            TEXT PRIMARY KEY,
  fingerprint   TEXT NOT NULL UNIQUE,
  source        TEXT NOT NULL DEFAULT 'backend',
  severity      TEXT NOT NULL DEFAULT 'error',
  category      TEXT NOT NULL DEFAULT 'runtime',
  route         TEXT,
  method        TEXT,
  status_code   INTEGER,
  error_code    TEXT,
  message       TEXT NOT NULL,
  stack_preview TEXT,
  user_gmail    TEXT,
  identity_id   TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  occurrences   INTEGER NOT NULL DEFAULT 1,
  first_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_seen_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  resolved_at   TEXT
);

CREATE INDEX IF NOT EXISTS idx_system_error_events_open
  ON system_error_events (resolved_at, severity, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_system_error_events_source
  ON system_error_events (source, last_seen_at DESC);

-- 8. D1-backed Public Object Storage (NFT Artwork — $0 egress, R2-optional) ---

CREATE TABLE IF NOT EXISTS storage_buckets (
  name       TEXT PRIMARY KEY,
  is_public  INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS storage_objects (
  bucket        TEXT NOT NULL,
  object_path   TEXT NOT NULL,
  content_type  TEXT NOT NULL DEFAULT 'application/octet-stream',
  size_bytes    INTEGER NOT NULL DEFAULT 0,
  chunk_count   INTEGER NOT NULL DEFAULT 0,
  cache_control TEXT NOT NULL DEFAULT 'public, max-age=31536000, immutable',
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (bucket, object_path)
);

CREATE TABLE IF NOT EXISTS storage_object_chunks (
  bucket      TEXT    NOT NULL,
  object_path TEXT    NOT NULL,
  chunk_index INTEGER NOT NULL,
  chunk_b64   TEXT    NOT NULL,
  PRIMARY KEY (bucket, object_path, chunk_index)
);

-- 9. SuiNS Mainnet Subname Reservations (migrated from Testnet) ---------------

CREATE TABLE IF NOT EXISTS suins_reserved_subnames (
  subname                    TEXT PRIMARY KEY,
  parent_domain              TEXT NOT NULL DEFAULT 'iwallet.sui',
  reserved_for_gmail         TEXT,
  reserved_for_address       TEXT,
  reserved_call_name         TEXT,
  reserved_pronunciation     TEXT,
  reserved_identity_hash_hex TEXT,
  reserved_identity_hash_le  TEXT,
  reserved_identity_hash_dec TEXT,
  reserved_passkey_pubkey    TEXT,
  reserved_passkey_cred_id   TEXT,
  source_network             TEXT NOT NULL DEFAULT 'testnet',
  source_suins_name          TEXT,
  mainnet_claimed_at         TEXT,
  mainnet_claimed_tx         TEXT,
  mainnet_target_address     TEXT,
  created_at                 TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_suins_reserved_gmail_ci
  ON suins_reserved_subnames (lower(reserved_for_gmail));
CREATE INDEX IF NOT EXISTS idx_suins_reserved_address_ci
  ON suins_reserved_subnames (lower(reserved_for_address));

-- 10. Unified Cross-Chain @username (<name>.iwallet.sui) Vault Directory ------
-- Maps each user's single canonical SuiNS identity to their isolated non-custodial
-- receiving vaults on Stellar (C... Soroban Vault) and Solana (Treasury PDA),
-- strictly isolated per (chain, network) so testnet/devnet never crosses mainnet.

CREATE TABLE IF NOT EXISTS cross_chain_vault_bindings (
  id            TEXT PRIMARY KEY,
  chain         TEXT NOT NULL,
  network       TEXT NOT NULL,
  principal_key TEXT NOT NULL,
  gmail_email   TEXT,
  sui_address   TEXT,
  sui_vault_id  TEXT,
  suins_name    TEXT,
  handle        TEXT,
  owner_address TEXT NOT NULL,
  vault_address TEXT NOT NULL,
  vault_pda     TEXT,
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_xc_bindings_chain_net_handle_ci
  ON cross_chain_vault_bindings (chain, network, lower(handle));
CREATE INDEX IF NOT EXISTS idx_xc_bindings_chain_net_suins_ci
  ON cross_chain_vault_bindings (chain, network, lower(suins_name));
CREATE INDEX IF NOT EXISTS idx_xc_bindings_chain_net_gmail_ci
  ON cross_chain_vault_bindings (chain, network, lower(gmail_email));
CREATE INDEX IF NOT EXISTS idx_xc_bindings_chain_net_sui_vault_ci
  ON cross_chain_vault_bindings (chain, network, lower(sui_vault_id));
CREATE INDEX IF NOT EXISTS idx_xc_bindings_chain_net_sui_addr_ci
  ON cross_chain_vault_bindings (chain, network, lower(sui_address));
CREATE INDEX IF NOT EXISTS idx_xc_bindings_chain_net_owner
  ON cross_chain_vault_bindings (chain, network, owner_address);

-- 11. NEAR Intents (1Click) Cross-Chain Swaps ---------------------------------

CREATE TABLE IF NOT EXISTS near_intents_swaps (
  id                     TEXT PRIMARY KEY,
  principal_key          TEXT NOT NULL,
  user_gmail             TEXT,
  sui_vault_id           TEXT,
  correlation_id         TEXT,
  status                 TEXT NOT NULL DEFAULT 'PENDING_DEPOSIT',
  origin_chain           TEXT NOT NULL,
  origin_asset_id        TEXT NOT NULL,
  origin_symbol          TEXT NOT NULL,
  origin_decimals        INTEGER NOT NULL DEFAULT 9,
  amount_in              TEXT NOT NULL,
  amount_in_formatted    TEXT NOT NULL,
  amount_in_usd          TEXT,
  destination_chain      TEXT NOT NULL,
  destination_asset_id   TEXT NOT NULL,
  destination_symbol     TEXT NOT NULL,
  destination_decimals   INTEGER NOT NULL DEFAULT 7,
  amount_out             TEXT NOT NULL,
  amount_out_formatted   TEXT NOT NULL,
  amount_out_usd         TEXT,
  min_amount_out         TEXT,
  deposit_mode           TEXT NOT NULL DEFAULT 'SIMPLE',
  deposit_address        TEXT NOT NULL UNIQUE,
  deposit_memo           TEXT,
  recipient_address      TEXT NOT NULL,
  recipient_handle       TEXT,
  refund_to              TEXT NOT NULL,
  slippage_bps           INTEGER NOT NULL DEFAULT 100,
  time_estimate_sec      INTEGER,
  deadline               TEXT,
  origin_tx_hash         TEXT,
  destination_tx_hashes  TEXT NOT NULL DEFAULT '[]',
  quote_signature        TEXT,
  error_message          TEXT,
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_near_intents_principal_created
  ON near_intents_swaps (principal_key, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_near_intents_deposit_addr
  ON near_intents_swaps (deposit_address);
CREATE INDEX IF NOT EXISTS idx_near_intents_status_updated
  ON near_intents_swaps (status, updated_at DESC);

-- 12. Linq B2B KYC & AML Money-Movement Compliance Ledger (Linq-only) ---------
-- Persists verified Linq NIN KYC identity profiles (masked + HMAC-hashed NIN,
-- never raw plaintext NIN) alongside every Linq Naira ONRAMP and OFFRAMP
-- transfer so operators can trace who moved money, from where, and to where.

CREATE TABLE IF NOT EXISTS linq_kyc_customers (
  customer_ref      TEXT PRIMARY KEY,
  first_name        TEXT NOT NULL DEFAULT '',
  last_name         TEXT NOT NULL DEFAULT '',
  full_name         TEXT NOT NULL DEFAULT '',
  email             TEXT,
  phone             TEXT,
  nin_masked        TEXT,
  nin_last4         TEXT,
  nin_sha256        TEXT,
  kyc_provider      TEXT NOT NULL DEFAULT 'linq_smile_id',
  kyc_status        TEXT NOT NULL DEFAULT 'pending',
  verified          INTEGER NOT NULL DEFAULT 0,
  verified_at       TEXT,
  owner_gmail       TEXT,
  owner_address     TEXT,
  owner_identity_id TEXT,
  source_flow       TEXT NOT NULL DEFAULT 'naira_app',
  ip_address        TEXT,
  user_agent        TEXT,
  alias_keys        TEXT NOT NULL DEFAULT '[]',
  raw_kyc_meta      TEXT NOT NULL DEFAULT '{}',
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_linq_kyc_email_ci
  ON linq_kyc_customers (lower(email));
CREATE INDEX IF NOT EXISTS idx_linq_kyc_owner_gmail_ci
  ON linq_kyc_customers (lower(owner_gmail));
CREATE INDEX IF NOT EXISTS idx_linq_kyc_owner_identity_ci
  ON linq_kyc_customers (lower(owner_identity_id));
CREATE INDEX IF NOT EXISTS idx_linq_kyc_nin_sha256
  ON linq_kyc_customers (nin_sha256);
CREATE INDEX IF NOT EXISTS idx_linq_kyc_phone
  ON linq_kyc_customers (phone);
CREATE INDEX IF NOT EXISTS idx_linq_kyc_verified_updated
  ON linq_kyc_customers (verified, updated_at DESC);

CREATE TABLE IF NOT EXISTS linq_money_movements (
  order_id               TEXT PRIMARY KEY,
  direction              TEXT NOT NULL CHECK (direction IN ('ONRAMP', 'OFFRAMP')),
  customer_ref           TEXT NOT NULL,
  kyc_full_name          TEXT,
  kyc_email              TEXT,
  kyc_phone              TEXT,
  kyc_nin_last4          TEXT,
  kyc_nin_sha256         TEXT,
  owner_gmail            TEXT,
  owner_address          TEXT,
  owner_identity_id      TEXT,
  invoice_id             TEXT,
  invoice_code           TEXT,
  recipient_handle       TEXT,
  source_rail            TEXT NOT NULL,
  source_identifier      TEXT,
  destination_rail       TEXT NOT NULL,
  destination_identifier TEXT,
  chain                  TEXT NOT NULL,
  asset_symbol           TEXT NOT NULL,
  amount_crypto          REAL NOT NULL DEFAULT 0,
  amount_ngn             REAL NOT NULL DEFAULT 0,
  amount_usd_est         REAL,
  exchange_rate_ngn      REAL NOT NULL DEFAULT 0,
  provider_fee_ngn       REAL NOT NULL DEFAULT 0,
  platform_fee_usd       REAL NOT NULL DEFAULT 0,
  platform_fee_ngn       REAL NOT NULL DEFAULT 0,
  bank_code              TEXT,
  bank_name              TEXT,
  bank_account_number    TEXT,
  bank_account_name      TEXT,
  wallet_address         TEXT,
  refund_address         TEXT,
  tx_hash                TEXT,
  payout_ref             TEXT,
  status                 TEXT NOT NULL DEFAULT 'initiated',
  completed              INTEGER NOT NULL DEFAULT 0,
  failed                 INTEGER NOT NULL DEFAULT 0,
  source_flow            TEXT NOT NULL DEFAULT 'naira_app',
  ip_address             TEXT,
  user_agent             TEXT,
  metadata_json          TEXT NOT NULL DEFAULT '{}',
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_linq_movements_customer_created
  ON linq_money_movements (customer_ref, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_linq_movements_direction_created
  ON linq_money_movements (direction, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_linq_movements_owner_gmail_ci
  ON linq_money_movements (lower(owner_gmail), created_at DESC);
CREATE INDEX IF NOT EXISTS idx_linq_movements_nin_sha256
  ON linq_money_movements (kyc_nin_sha256, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_linq_movements_bank_account
  ON linq_money_movements (bank_account_number, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_linq_movements_wallet_ci
  ON linq_money_movements (lower(wallet_address), created_at DESC);
CREATE INDEX IF NOT EXISTS idx_linq_movements_refund_ci
  ON linq_money_movements (lower(refund_address), created_at DESC);
CREATE INDEX IF NOT EXISTS idx_linq_movements_status_updated
  ON linq_money_movements (status, updated_at DESC);
