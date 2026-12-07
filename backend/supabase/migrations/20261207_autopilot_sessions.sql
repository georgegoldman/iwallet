-- iWallet Autopilot (Autonomous Trading) Persistence Schema — Layer 6
-- Matches Milestone 1–4 closed-loop TradingSessionVault architecture.

-- 1. Active & historical Autopilot sessions linked immutably to IIdentityV2
CREATE TABLE IF NOT EXISTS autopilot_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_identity_id TEXT NOT NULL,
  session_vault_id TEXT UNIQUE NOT NULL,
  keeper_address TEXT NOT NULL,
  owner_address TEXT,
  risk_tier TEXT NOT NULL CHECK (risk_tier IN ('CONSERVATIVE', 'MODERATE', 'AGGRESSIVE')),
  initial_deposit_usd NUMERIC(18, 6) NOT NULL,
  high_water_equity_usd NUMERIC(18, 6) NOT NULL,
  max_slippage_bps INTEGER NOT NULL DEFAULT 100,
  max_daily_drawdown_bps INTEGER NOT NULL DEFAULT 500,
  paper_trade BOOLEAN NOT NULL DEFAULT TRUE,
  status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'PAUSED_IN_YIELD', 'COOLDOWN_24H', 'RECALLED')),
  expires_at TIMESTAMPTZ NOT NULL,
  last_grpc_checkpoint BIGINT NOT NULL DEFAULT 0,
  boot_tx_digest TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_autopilot_sessions_parent_identity
  ON autopilot_sessions (parent_identity_id, status);

CREATE INDEX IF NOT EXISTS idx_autopilot_sessions_status_expires
  ON autopilot_sessions (status, expires_at);

-- 2. CIO slow-loop regime classifications & cartridge splits (linked to Chat DAG)
CREATE TABLE IF NOT EXISTS autopilot_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES autopilot_sessions(id) ON DELETE CASCADE,
  regime TEXT NOT NULL CHECK (regime IN ('TREND_UP', 'RANGING', 'HIGH_VOL_DEFENSIVE')),
  confidence NUMERIC(4, 3) NOT NULL,
  safe_harbor_pct INTEGER NOT NULL CHECK (safe_harbor_pct >= 0 AND safe_harbor_pct <= 100),
  spot_momentum_pct INTEGER NOT NULL CHECK (spot_momentum_pct >= 0 AND spot_momentum_pct <= 100),
  range_grid_pct INTEGER NOT NULL CHECK (range_grid_pct >= 0 AND range_grid_pct <= 100),
  reasoning_summary TEXT NOT NULL,
  chat_node_id TEXT,
  tx_digest TEXT,
  simulated_only BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_autopilot_allocations_sum_100 CHECK (
    safe_harbor_pct + spot_momentum_pct + range_grid_pct = 100
  )
);

CREATE INDEX IF NOT EXISTS idx_autopilot_allocations_session_created
  ON autopilot_allocations (session_id, created_at DESC);

-- 3. Open & historical directional positions monitored in memory & persisted by RiskDaemonService
CREATE TABLE IF NOT EXISTS autopilot_positions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES autopilot_sessions(id) ON DELETE CASCADE,
  cartridge_id TEXT NOT NULL,
  coin_type TEXT NOT NULL,
  entry_price_usd NUMERIC(18, 8) NOT NULL,
  high_water_mark_usd NUMERIC(18, 8) NOT NULL,
  trailing_stop_usd NUMERIC(18, 8) NOT NULL,
  hard_stop_usd NUMERIC(18, 8) NOT NULL,
  trailing_stop_bps INTEGER NOT NULL,
  stagnation_deadline TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('OPEN', 'CLOSING', 'CLOSED')),
  exit_reason TEXT,
  exit_tx_digest TEXT,
  realized_pnl_usd NUMERIC(18, 6),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_autopilot_positions_active_coin
  ON autopilot_positions (status, coin_type);

CREATE INDEX IF NOT EXISTS idx_autopilot_positions_session
  ON autopilot_positions (session_id, status);
