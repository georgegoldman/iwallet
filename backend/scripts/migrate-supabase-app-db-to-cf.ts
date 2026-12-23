/**
 * Zero-loss backfill of all relational application tables from Supabase Postgres -> Cloudflare D1 (`iwallet-app-db`).
 *
 * Reads DIRECTLY from the Supabase session pooler (`SUPABASE_DB_URL`, via `pg`) in read-only mode —
 * never touches the Supabase PostgREST API (which fails with `exceed_egress_quota` under restriction).
 *
 *   pnpm run migrate:cf-app-db -- --counts-only
 *   pnpm run migrate:cf-app-db                       # generates ./tmp/app_db/*.sql (<= 75 KB/stmt, <= 2 MB/file)
 *   pnpm run migrate:cf-app-db -- --verify           # compares Postgres row counts vs REMOTE Cloudflare D1
 *
 * Flags:
 *   --out=tmp/app_db          Output directory for SQL import files
 *   --d1=iwallet-app-db       Target D1 database name for --verify
 *   --include-done-queue      Also copy historical status='done' rows from chat_ingest_queue (skipped by default)
 */
import '../src/bootstrap-env.js';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const CHUNKED_CHAT_SENTINEL = '__D1_CHUNKED_CHAT_V1__';
const CHAT_EXPORT_CHUNK_CHARS = 40_000; // keeps every INSERT statement well below D1's 100 KB SQL statement limit
const MAX_SQL_FILE_BYTES = 1_500_000;

const argv = process.argv.slice(2);
const flag = (name: string, fallback = ''): string => {
  const hit = argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  return hit.includes('=') ? hit.slice(hit.indexOf('=') + 1) : 'true';
};

const OUT_DIR = path.resolve(flag('out', 'tmp/app_db'));
const D1_NAME = flag('d1', 'iwallet-app-db');
const INCLUDE_DONE_QUEUE = flag('include-done-queue') === 'true';

type ColType = 'text' | 'int' | 'real' | 'bool' | 'json' | 'text_array' | 'ts';

interface TableExportSpec {
  name: string;
  orderBy: string;
  where?: string;
  columns: ReadonlyArray<readonly [string, ColType]>;
}

/** Ordered to satisfy foreign keys (`chat_dag_nodes` before `chat_dag_edges`, `autopilot_sessions` before children). */
const TABLES: ReadonlyArray<TableExportSpec> = [
  {
    name: 'protocol_objects',
    orderBy: 'key ASC',
    columns: [
      ['key', 'text'],
      ['object_id', 'text'],
      ['description', 'text'],
      ['updated_at', 'ts'],
    ],
  },
  {
    name: 'user_policies',
    orderBy: 'id ASC',
    columns: [
      ['id', 'int'],
      ['user_address', 'text'],
      ['policy_object_id', 'text'],
      ['max_exposure_mist', 'text'],
      ['tx_digest', 'text'],
      ['created_at', 'ts'],
    ],
  },
  {
    name: 'launched_tokens',
    orderBy: 'id ASC',
    columns: [
      ['id', 'int'],
      ['creator_address', 'text'],
      ['token_symbol', 'text'],
      ['token_name', 'text'],
      ['coin_type', 'text'],
      ['treasury_cap_id', 'text'],
      ['tunnel_object_id', 'text'],
      ['policy_object_id', 'text'],
      ['graduation_vault_id', 'text'],
      ['cetus_pool_id', 'text'],
      ['position_nft_id', 'text'],
      ['last_token_coin_id', 'text'],
      ['status', 'text'],
      ['publish_digest', 'text'],
      ['tunnel_digest', 'text'],
      ['created_at', 'ts'],
    ],
  },
  {
    name: 'token_trades',
    orderBy: 'id ASC',
    columns: [
      ['id', 'int'],
      ['tunnel_object_id', 'text'],
      ['token_symbol', 'text'],
      ['side', 'text'],
      ['sui_amount_mist', 'text'],
      ['token_amount_raw', 'text'],
      ['reserve_sui_mist', 'text'],
      ['reserve_token_raw', 'text'],
      ['price_sui', 'real'],
      ['tx_digest', 'text'],
      ['trader', 'text'],
      ['created_at', 'ts'],
    ],
  },
  {
    name: 'asset_transfers',
    orderBy: 'id ASC',
    columns: [
      ['id', 'int'],
      ['direction', 'text'],
      ['asset_symbol', 'text'],
      ['coin_type', 'text'],
      ['amount_formatted', 'text'],
      ['amount_raw', 'text'],
      ['sender_address', 'text'],
      ['recipient_address', 'text'],
      ['tx_digest', 'text'],
      ['policy_object_id', 'text'],
      ['created_at', 'ts'],
    ],
  },
  {
    name: 'iwallet_user_agents',
    orderBy: 'id ASC',
    columns: [
      ['id', 'int'],
      ['user_address', 'text'],
      ['agent_name', 'text'],
      ['identity_id', 'text'],
      ['identity_hash_hex', 'text'],
      ['identity_hash_dec', 'text'],
      ['identity_hash_le', 'text'],
      ['budget_cap_mist', 'text'],
      ['suins_name', 'text'],
      ['authorized_gmail', 'text'],
      ['zklogin_suins_name', 'text'],
      ['agent_call_name', 'text'],
      ['agent_pronunciation', 'text'],
      ['sealed_credentials_json', 'text'],
      ['kdf_salt', 'text'],
      ['encrypted_zk_secret_json', 'text'],
      ['encrypted_salt_json', 'text'],
      ['encrypted_w_json', 'text'],
      ['allow_recipients_json', 'text'],
      ['expiration_ms', 'int'],
      ['tx_digest', 'text'],
      ['created_at', 'ts'],
    ],
  },
  {
    name: 'zklogin_accounts',
    orderBy: 'id ASC',
    columns: [
      ['id', 'int'],
      ['gmail_email', 'text'],
      ['zklogin_address', 'text'],
      ['zklogin_suins_name', 'text'],
      ['zklogin_suins_subname', 'text'],
      ['zklogin_suins_nft_id', 'text'],
      ['gas_station_tx_digest', 'text'],
      ['iwallet_identity_id', 'text'],
      ['iwallet_agent_name', 'text'],
      ['iwallet_suins_name', 'text'],
      ['ephemeral_secret_key', 'text'],
      ['jwt_token', 'text'],
      ['ephemeral_public_key', 'text'],
      ['zk_randomness', 'text'],
      ['zk_max_epoch', 'int'],
      ['agent_call_name', 'text'],
      ['agent_pronunciation', 'text'],
      ['updated_at', 'ts'],
    ],
  },
  {
    name: 'user_records',
    orderBy: 'user_address ASC',
    columns: [
      ['user_address', 'text'],
      ['gmail_email', 'text'],
      ['auth_mode', 'text'],
      ['zklogin_suins_name', 'text'],
      ['zklogin_suins_nft_id', 'text'],
      ['iwallet_agent_name', 'text'],
      ['iwallet_identity_id', 'text'],
      ['iwallet_suins_name', 'text'],
      ['agent_call_name', 'text'],
      ['agent_pronunciation', 'text'],
      ['active_policy_id', 'text'],
      ['max_budget_sui', 'text'],
      ['gas_station_tx_digest', 'text'],
      ['wallet_sui_mist', 'text'],
      ['wallet_formatted_sui', 'text'],
      ['agent_sui_mist', 'text'],
      ['agent_formatted_sui', 'text'],
      ['agent_usdc_raw', 'text'],
      ['agent_formatted_usdc', 'text'],
      ['chat_messages_json', 'text'],
      ['latest_receipt_json', 'text'],
      ['preferences_json', 'text'],
      ['updated_at', 'ts'],
    ],
  },
  {
    name: 'user_balances',
    orderBy: 'address ASC',
    columns: [
      ['address', 'text'],
      ['account_type', 'text'],
      ['owner_address', 'text'],
      ['gmail_email', 'text'],
      ['sui_mist', 'text'],
      ['sui_balance', 'real'],
      ['formatted_sui', 'text'],
      ['staged_sui_mist', 'text'],
      ['receiving_sui_mist', 'text'],
      ['usdc_raw', 'text'],
      ['formatted_usdc', 'text'],
      ['staged_usdc_raw', 'text'],
      ['receiving_usdc_raw', 'text'],
      ['tokens_json', 'text'],
      ['updated_at', 'ts'],
    ],
  },
  {
    name: 'chat_dag_nodes',
    orderBy: 'lamport_clock ASC, node_id ASC',
    columns: [
      ['node_id', 'text'],
      ['room_key', 'text'],
      ['user_address', 'text'],
      ['user_gmail', 'text'],
      ['vault_id', 'text'],
      ['node_kind', 'text'],
      ['role', 'text'],
      ['parent_ids', 'text_array'],
      ['lamport_clock', 'int'],
      ['created_at_ms', 'int'],
      ['display_timestamp', 'text'],
      ['content_text', 'text'],
      ['payload_json', 'json'],
      ['content_hash', 'text'],
      ['source', 'text'],
      ['session_id', 'text'],
      ['created_at', 'ts'],
      ['updated_at', 'ts'],
    ],
  },
  {
    name: 'chat_dag_edges',
    orderBy: 'room_key ASC, parent_id ASC, child_id ASC',
    columns: [
      ['room_key', 'text'],
      ['parent_id', 'text'],
      ['child_id', 'text'],
      ['edge_kind', 'text'],
      ['created_at', 'ts'],
    ],
  },
  {
    name: 'chat_dag_room_heads',
    orderBy: 'room_key ASC',
    columns: [
      ['room_key', 'text'],
      ['head_node_ids', 'text_array'],
      ['max_lamport_clock', 'int'],
      ['updated_at', 'ts'],
    ],
  },
  {
    name: 'chat_ingest_queue',
    orderBy: 'id ASC',
    where: INCLUDE_DONE_QUEUE ? undefined : "status <> 'done'",
    columns: [
      ['id', 'int'],
      ['event_id', 'text'],
      ['room_key', 'text'],
      ['node_id', 'text'],
      ['event_type', 'text'],
      ['payload_json', 'json'],
      ['status', 'text'],
      ['attempts', 'int'],
      ['max_attempts', 'int'],
      ['available_at', 'ts'],
      ['locked_by', 'text'],
      ['locked_at', 'ts'],
      ['last_error', 'text'],
      ['created_at', 'ts'],
      ['processed_at', 'ts'],
    ],
  },
  {
    name: 'vault_transactions',
    orderBy: 'id ASC',
    columns: [
      ['id', 'int'],
      ['tx_digest', 'text'],
      ['identity_id', 'text'],
      ['user_address', 'text'],
      ['user_gmail', 'text'],
      ['protocol', 'text'],
      ['action', 'text'],
      ['category', 'text'],
      ['direction', 'text'],
      ['status', 'text'],
      ['asset_symbol', 'text'],
      ['coin_type', 'text'],
      ['amount_raw', 'text'],
      ['amount_formatted', 'text'],
      ['secondary_asset_symbol', 'text'],
      ['secondary_coin_type', 'text'],
      ['secondary_amount_raw', 'text'],
      ['secondary_amount_formatted', 'text'],
      ['counterparty_address', 'text'],
      ['counterparty_handle', 'text'],
      ['summary', 'text'],
      ['suiscan_url', 'text'],
      ['metadata_json', 'json'],
      ['executed_at', 'ts'],
      ['created_at', 'ts'],
    ],
  },
  {
    name: 'user_kiosks',
    orderBy: 'identity_id ASC',
    columns: [
      ['identity_id', 'text'],
      ['owner_address', 'text'],
      ['user_gmail', 'text'],
      ['kiosk_id', 'text'],
      ['kiosk_cap_id', 'text'],
      ['tx_digest', 'text'],
      ['created_at', 'ts'],
      ['updated_at', 'ts'],
    ],
  },
  {
    name: 'nft_collections',
    orderBy: 'collection_id ASC',
    columns: [
      ['collection_id', 'text'],
      ['admin_cap_id', 'text'],
      ['package_id', 'text'],
      ['nft_type', 'text'],
      ['transfer_policy_id', 'text'],
      ['creator_identity_id', 'text'],
      ['creator_address', 'text'],
      ['creator_gmail', 'text'],
      ['name', 'text'],
      ['symbol', 'text'],
      ['description', 'text'],
      ['image_url', 'text'],
      ['banner_url', 'text'],
      ['max_supply', 'int'],
      ['minted_count', 'int'],
      ['mint_price_mist', 'text'],
      ['royalty_bps', 'int'],
      ['lock_in_kiosk_default', 'bool'],
      ['mutable_metadata', 'bool'],
      ['mint_paused', 'bool'],
      ['tx_digest', 'text'],
      ['template_kind', 'text'],
      ['deployment_mode', 'text'],
      ['module_name', 'text'],
      ['struct_name', 'text'],
      ['publisher_id', 'text'],
      ['policy_cap_id', 'text'],
      ['upgrade_cap_id', 'text'],
      ['transferable', 'bool'],
      ['contract_manifest_json', 'json'],
      ['created_at', 'ts'],
      ['updated_at', 'ts'],
    ],
  },
  {
    name: 'platform_nfts',
    orderBy: 'nft_id ASC',
    columns: [
      ['nft_id', 'text'],
      ['collection_id', 'text'],
      ['nft_type', 'text'],
      ['owner_identity_id', 'text'],
      ['owner_address', 'text'],
      ['owner_gmail', 'text'],
      ['kiosk_id', 'text'],
      ['custody_state', 'text'],
      ['name', 'text'],
      ['description', 'text'],
      ['image_url', 'text'],
      ['project_url', 'text'],
      ['tier', 'text'],
      ['edition', 'int'],
      ['attributes_json', 'json'],
      ['accessories_json', 'json'],
      ['metadata_frozen', 'bool'],
      ['listed_price_mist', 'text'],
      ['purchase_cap_id', 'text'],
      ['reserved_buyer_address', 'text'],
      ['last_tx_digest', 'text'],
      ['template_kind', 'text'],
      ['custom_state_json', 'json'],
      ['created_at', 'ts'],
      ['updated_at', 'ts'],
    ],
  },
  {
    name: 'nft_marketplace_activity',
    orderBy: 'id ASC',
    columns: [
      ['id', 'int'],
      ['event_kind', 'text'],
      ['nft_id', 'text'],
      ['collection_id', 'text'],
      ['kiosk_id', 'text'],
      ['actor_identity_id', 'text'],
      ['counterparty_identity_id', 'text'],
      ['price_mist', 'text'],
      ['royalty_mist', 'text'],
      ['summary', 'text'],
      ['tx_digest', 'text'],
      ['metadata_json', 'json'],
      ['created_at', 'ts'],
    ],
  },
  {
    name: 'orchestrator_state_versions',
    orderBy: 'id ASC',
    columns: [
      ['id', 'int'],
      ['scope_key', 'text'],
      ['identity_id', 'text'],
      ['mem_version', 'int'],
      ['sui_identity_version', 'text'],
      ['state_hash', 'text'],
      ['previous_hash', 'text'],
      ['author_agent', 'text'],
      ['summary', 'text'],
      ['tx_digest', 'text'],
      ['state_json', 'json'],
      ['pending_action_json', 'json'],
      ['created_at', 'ts'],
    ],
  },
  {
    name: 'nft_mcp_idempotency',
    orderBy: 'idempotency_key ASC',
    columns: [
      ['idempotency_key', 'text'],
      ['principal_key', 'text'],
      ['tool_name', 'text'],
      ['result_json', 'json'],
      ['created_at', 'ts'],
    ],
  },
  {
    name: 'prediction_markets',
    orderBy: 'market_id ASC',
    columns: [
      ['market_id', 'text'],
      ['package_id', 'text'],
      ['question', 'text'],
      ['category', 'text'],
      ['collateral_coin_type', 'text'],
      ['outcomes_json', 'json'],
      ['reserves_json', 'json'],
      ['total_volume_mist', 'text'],
      ['fee_bps', 'int'],
      ['close_time_ms', 'int'],
      ['resolved', 'bool'],
      ['winning_outcome', 'int'],
      ['creator_identity_id', 'text'],
      ['resolver_address', 'text'],
      ['tx_digest', 'text'],
      ['created_at', 'ts'],
      ['updated_at', 'ts'],
    ],
  },
  {
    name: 'prediction_positions',
    orderBy: 'position_id ASC',
    columns: [
      ['position_id', 'text'],
      ['market_id', 'text'],
      ['owner_identity_id', 'text'],
      ['owner_address', 'text'],
      ['owner_gmail', 'text'],
      ['outcome_index', 'int'],
      ['outcome_label', 'text'],
      ['shares_mist', 'text'],
      ['cost_mist', 'text'],
      ['redeemed', 'bool'],
      ['payout_mist', 'text'],
      ['tx_digest', 'text'],
      ['created_at', 'ts'],
      ['updated_at', 'ts'],
    ],
  },
  {
    name: 'autopilot_sessions',
    orderBy: 'created_at ASC',
    columns: [
      ['id', 'text'],
      ['parent_identity_id', 'text'],
      ['session_vault_id', 'text'],
      ['keeper_address', 'text'],
      ['owner_address', 'text'],
      ['risk_tier', 'text'],
      ['initial_deposit_usd', 'real'],
      ['high_water_equity_usd', 'real'],
      ['max_slippage_bps', 'int'],
      ['max_daily_drawdown_bps', 'int'],
      ['paper_trade', 'bool'],
      ['status', 'text'],
      ['expires_at', 'ts'],
      ['last_grpc_checkpoint', 'int'],
      ['boot_tx_digest', 'text'],
      ['created_at', 'ts'],
      ['updated_at', 'ts'],
    ],
  },
  {
    name: 'autopilot_allocations',
    orderBy: 'created_at ASC',
    columns: [
      ['id', 'text'],
      ['session_id', 'text'],
      ['regime', 'text'],
      ['confidence', 'real'],
      ['safe_harbor_pct', 'int'],
      ['spot_momentum_pct', 'int'],
      ['range_grid_pct', 'int'],
      ['reasoning_summary', 'text'],
      ['chat_node_id', 'text'],
      ['tx_digest', 'text'],
      ['simulated_only', 'bool'],
      ['created_at', 'ts'],
    ],
  },
  {
    name: 'autopilot_positions',
    orderBy: 'created_at ASC',
    columns: [
      ['id', 'text'],
      ['session_id', 'text'],
      ['cartridge_id', 'text'],
      ['coin_type', 'text'],
      ['entry_price_usd', 'real'],
      ['high_water_mark_usd', 'real'],
      ['trailing_stop_usd', 'real'],
      ['hard_stop_usd', 'real'],
      ['trailing_stop_bps', 'int'],
      ['stagnation_deadline', 'ts'],
      ['status', 'text'],
      ['exit_reason', 'text'],
      ['exit_tx_digest', 'text'],
      ['realized_pnl_usd', 'real'],
      ['created_at', 'ts'],
      ['updated_at', 'ts'],
    ],
  },
  {
    name: 'user_sessions',
    orderBy: 'issued_at ASC',
    columns: [
      ['jti', 'text'],
      ['user_gmail', 'text'],
      ['user_address', 'text'],
      ['identity_id', 'text'],
      ['agent_name', 'text'],
      ['kind', 'text'],
      ['method', 'text'],
      ['issued_at', 'ts'],
      ['last_seen_at', 'ts'],
      ['expires_at', 'ts'],
      ['revoked_at', 'ts'],
      ['ws_connected', 'bool'],
      ['user_agent', 'text'],
    ],
  },
  {
    name: 'system_error_events',
    orderBy: 'first_seen_at ASC',
    columns: [
      ['id', 'text'],
      ['fingerprint', 'text'],
      ['source', 'text'],
      ['severity', 'text'],
      ['category', 'text'],
      ['route', 'text'],
      ['method', 'text'],
      ['status_code', 'int'],
      ['error_code', 'text'],
      ['message', 'text'],
      ['stack_preview', 'text'],
      ['user_gmail', 'text'],
      ['identity_id', 'text'],
      ['metadata_json', 'json'],
      ['occurrences', 'int'],
      ['first_seen_at', 'ts'],
      ['last_seen_at', 'ts'],
      ['resolved_at', 'ts'],
    ],
  },
];

function sqlQuote(str: string): string {
  const cleaned = str.replace(/\0/g, '');
  const escaped = cleaned.replace(/'/g, "''");
  if (!/[\r\n]/.test(escaped)) {
    return `'${escaped}'`;
  }
  const nlCount = (escaped.match(/[\r\n]/g) || []).length;
  if (nlCount <= 80) {
    return `'${escaped}'`
      .replace(/\r/g, "' || char(13) || '")
      .replace(/\n/g, "' || char(10) || '");
  }
  // Avoid SQLite expression depth limits on texts with hundreds of newlines while staying 1 line.
  let nlToken = '@@IW_NL_0@@';
  let i = 0;
  while (escaped.includes(nlToken)) nlToken = `@@IW_NL_${++i}@@`;
  let crToken = '@@IW_CR_0@@';
  i = 0;
  while (escaped.includes(crToken)) crToken = `@@IW_CR_${++i}@@`;
  const hasCr = escaped.includes('\r');
  const flat = escaped.replace(/\r/g, crToken).replace(/\n/g, nlToken);
  const expr = `replace('${flat}', '${nlToken}', char(10))`;
  return hasCr ? `replace(${expr}, '${crToken}', char(13))` : expr;
}

function sqlLiteral(type: ColType, val: unknown): string {
  if (val === null || val === undefined) return 'NULL';
  switch (type) {
    case 'bool':
      return val === true || val === 'true' || val === 't' || val === 1 ? '1' : '0';
    case 'int': {
      const n = Number(val);
      return Number.isFinite(n) ? String(Math.trunc(n)) : 'NULL';
    }
    case 'real': {
      const n = Number(val);
      return Number.isFinite(n) ? String(n) : 'NULL';
    }
    case 'json':
      return sqlQuote(typeof val === 'string' ? val : JSON.stringify(val));
    case 'text_array':
      return sqlQuote(Array.isArray(val) ? JSON.stringify(val.map(String)) : typeof val === 'string' ? val : '[]');
    case 'ts':
      if (val instanceof Date) return sqlQuote(val.toISOString());
      return sqlQuote(String(val));
    case 'text':
    default:
      return sqlQuote(String(val));
  }
}

async function connect(): Promise<pg.Client> {
  const dbUrl = (process.env.SUPABASE_DB_URL || '').trim();
  if (!dbUrl) {
    console.error('Missing SUPABASE_DB_URL in backend/.env');
    process.exit(1);
  }
  const client = new pg.Client({
    connectionString: dbUrl,
    ssl: dbUrl.includes('localhost') || dbUrl.includes('127.0.0.1') ? false : { rejectUnauthorized: false },
  });
  await client.connect();
  await client.query('SET default_transaction_read_only = on');
  return client;
}

async function pgTableColumns(client: pg.Client, table: string): Promise<Set<string>> {
  const res = await client.query<{ column_name: string }>(
    "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1",
    [table]
  );
  return new Set(res.rows.map((r) => r.column_name));
}

class ChunkedSqlWriter {
  private partIdx = 0;
  private curBytes = 0;
  private curLines: string[] = [];
  readonly writtenFiles: string[] = [];

  constructor(
    private readonly dir: string,
    private readonly prefix: string
  ) {}

  writeStatement(stmt: string): void {
    const line = stmt.endsWith(';') ? stmt : `${stmt};`;
    const byteLen = Buffer.byteLength(line, 'utf8') + 1;
    if (this.curLines.length > 0 && this.curBytes + byteLen > MAX_SQL_FILE_BYTES) {
      this.flush();
    }
    this.curLines.push(line);
    this.curBytes += byteLen;
  }

  flush(): void {
    if (this.curLines.length === 0) return;
    this.partIdx += 1;
    const suffix = String(this.partIdx).padStart(3, '0');
    const filePath = path.join(this.dir, `${this.prefix}_${suffix}.sql`);
    fs.writeFileSync(filePath, this.curLines.join('\n') + '\n', 'utf8');
    this.writtenFiles.push(filePath);
    this.curLines = [];
    this.curBytes = 0;
  }
}

async function getPgCounts(client: pg.Client): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of TABLES) {
    const cols = await pgTableColumns(client, t.name);
    if (cols.size === 0) {
      out[t.name] = 0;
      continue;
    }
    const whereSql = t.where ? ` WHERE ${t.where}` : '';
    const r = await client.query<{ c: string }>(`SELECT COUNT(*)::bigint AS c FROM public."${t.name}"${whereSql}`);
    out[t.name] = Number(r.rows[0]?.c ?? 0);
  }
  return out;
}

function getRemoteD1Counts(): Record<string, number> {
  const multiSql = TABLES.map((t) => `SELECT '${t.name}' AS t, COUNT(*) AS c FROM ${t.name};`).join(' ');
  const raw = execFileSync(
    'wrangler',
    ['d1', 'execute', D1_NAME, '--remote', '--json', `--command=${multiSql}`],
    {
      cwd: path.resolve(import.meta.dirname, '../../memory-worker'),
      encoding: 'utf8',
      env: { ...process.env, WRANGLER_HIDE_BANNER: 'true', WRANGLER_SEND_METRICS: 'false' },
    }
  );
  const parsed = JSON.parse(raw) as Array<{ results?: Array<{ t: string; c: number }> }>;
  const map: Record<string, number> = {};
  for (const stmt of parsed ?? []) {
    for (const r of stmt.results ?? []) {
      map[String(r.t)] = Number(r.c ?? 0);
    }
  }
  return map;
}

async function main(): Promise<void> {
  const client = await connect();
  try {
    const counts = await getPgCounts(client);

    if (flag('counts-only') === 'true') {
      console.log('\n=== Supabase Postgres source counts (excluding memory/search tables) ===');
      console.table(
        Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, { pg_rows: v }]))
      );
      return;
    }

    if (flag('verify') === 'true') {
      console.log(`\n=== Verifying Postgres vs remote D1 (${D1_NAME}) ===`);
      const d1Counts = getRemoteD1Counts();
      let mismatches = 0;
      const report: Record<string, { pg: number; d1: number; match: string }> = {};
      for (const t of TABLES) {
        const pgN = counts[t.name] ?? 0;
        const d1N = d1Counts[t.name] ?? 0;
        const ok = d1N >= pgN;
        if (!ok) mismatches += 1;
        report[t.name] = { pg: pgN, d1: d1N, match: ok ? 'OK' : 'MISMATCH' };
      }
      console.table(report);
      if (mismatches > 0) {
        console.error(`\n${mismatches} table(s) have fewer rows in D1 than Postgres!`);
        process.exit(1);
      }
      console.log('\nAll tables verified cleanly in Cloudflare D1!');
      return;
    }

    fs.rmSync(OUT_DIR, { recursive: true, force: true });
    fs.mkdirSync(OUT_DIR, { recursive: true });

    const manifest: string[] = [];
    let totalRowsExported = 0;
    let chunkedUsers = 0;

    for (let idx = 0; idx < TABLES.length; idx += 1) {
      const spec = TABLES[idx]!;
      const existingCols = await pgTableColumns(client, spec.name);
      if (existingCols.size === 0) continue;

      const activeCols = spec.columns.filter(([c]) => existingCols.has(c));
      if (activeCols.length === 0) continue;

      const whereSql = spec.where ? ` WHERE ${spec.where}` : '';
      const selectCols = activeCols.map(([c]) => `"${c}"`).join(', ');
      const res = await client.query<Record<string, unknown>>(
        `SELECT ${selectCols} FROM public."${spec.name}"${whereSql} ORDER BY ${spec.orderBy}`
      );
      if (res.rows.length === 0) continue;

      const orderPrefix = `${String(idx + 1).padStart(2, '0')}_${spec.name}`;
      const writer = new ChunkedSqlWriter(OUT_DIR, orderPrefix);
      const colNamesSql = activeCols.map(([c]) => c).join(', ');

      for (const row of res.rows) {
        const rowCopy = { ...row };
        const postStmts: string[] = [];

        if (spec.name === 'user_records') {
          const userAddress = String(row.user_address || '');
          if (
            typeof row.chat_messages_json === 'string' &&
            row.chat_messages_json.length > CHAT_EXPORT_CHUNK_CHARS
          ) {
            const fullChat = row.chat_messages_json;
            rowCopy.chat_messages_json = CHUNKED_CHAT_SENTINEL;
            for (
              let offset = 0, chunkIdx = 0;
              offset < fullChat.length;
              offset += CHAT_EXPORT_CHUNK_CHARS, chunkIdx += 1
            ) {
              const slice = fullChat.slice(offset, offset + CHAT_EXPORT_CHUNK_CHARS);
              postStmts.push(
                `INSERT OR REPLACE INTO user_record_chat_chunks (user_address, chunk_index, chunk_text) VALUES (${sqlQuote(userAddress)}, ${chunkIdx}, ${sqlQuote(slice)})`
              );
            }
            chunkedUsers += 1;
          }
          if (
            typeof row.preferences_json === 'string' &&
            row.preferences_json.length > CHAT_EXPORT_CHUNK_CHARS
          ) {
            // Idempotent multi-statement append using Unicode code points so length() matches SQLite exactly
            const codePoints = Array.from(row.preferences_json);
            rowCopy.preferences_json = '';
            for (let offset = 0; offset < codePoints.length; offset += CHAT_EXPORT_CHUNK_CHARS) {
              const slice = codePoints.slice(offset, offset + CHAT_EXPORT_CHUNK_CHARS).join('');
              postStmts.push(
                `UPDATE user_records SET preferences_json = preferences_json || ${sqlQuote(slice)} WHERE user_address = ${sqlQuote(userAddress)} AND length(preferences_json) = ${offset}`
              );
            }
          }
        }

        const valsSql = activeCols.map(([c, t]) => sqlLiteral(t, rowCopy[c])).join(', ');
        writer.writeStatement(`INSERT OR IGNORE INTO ${spec.name} (${colNamesSql}) VALUES (${valsSql})`);
        for (const s of postStmts) writer.writeStatement(s);
        totalRowsExported += 1;
      }

      writer.flush();
      manifest.push(...writer.writtenFiles);
      console.log(
        `Exported ${spec.name.padEnd(28)} ${String(res.rows.length).padStart(6)} rows -> ${writer.writtenFiles.length} file(s)`
      );
    }

    const manifestPath = path.join(OUT_DIR, 'manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify({ files: manifest, totalRowsExported, chunkedUsers }, null, 2));
    console.log(
      `\nDone: ${totalRowsExported} rows across ${manifest.length} SQL file(s) (chunked ${chunkedUsers} oversized user_records chat blob(s)).`
    );
    console.log(`Manifest: ${manifestPath}`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
