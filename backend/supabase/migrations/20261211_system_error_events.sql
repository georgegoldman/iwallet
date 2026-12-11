-- =============================================================================
-- Structured System Error & Bug Telemetry (`system_error_events`)
-- Deduplicated by fingerprint; secrets/tokens are scrubbed prior to storage.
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
