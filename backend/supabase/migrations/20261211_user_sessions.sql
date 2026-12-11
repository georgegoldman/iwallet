-- =============================================================================
-- Active User Sessions & Presence Registry (`user_sessions`)
-- Tracks non-sensitive session metadata by JWT `jti` (NEVER stores raw JWTs).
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
