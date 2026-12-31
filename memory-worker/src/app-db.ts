import { HttpError, type Env, type Json } from './types';

export type ColType = 'text' | 'int' | 'real' | 'bool' | 'json' | 'text_array';

export interface TableSpec {
  pk: readonly string[];
  uuidPk?: boolean;
  columns: Readonly<Record<string, ColType>>;
}

export const CHUNKED_CHAT_SENTINEL = '__D1_CHUNKED_CHAT_V1__';
const CHAT_CHUNK_THRESHOLD = 200_000;
const CHAT_CHUNK_SIZE = 200_000;
const IN_BATCH_SIZE = 75;

/**
 * Strict allowlist of every relational app table and its column types.
 * Used for identifier validation (zero SQL injection surface) and Postgres <-> SQLite
 * type fidelity (jsonb objects, text[] arrays, booleans, UUID PKs).
 */
export const APP_TABLES: Readonly<Record<string, TableSpec>> = {
  protocol_objects: {
    pk: ['key'],
    columns: {
      key: 'text',
      object_id: 'text',
      description: 'text',
      updated_at: 'text',
    },
  },
  user_policies: {
    pk: ['id'],
    columns: {
      id: 'int',
      user_address: 'text',
      policy_object_id: 'text',
      max_exposure_mist: 'text',
      tx_digest: 'text',
      created_at: 'text',
    },
  },
  launched_tokens: {
    pk: ['id'],
    columns: {
      id: 'int',
      creator_address: 'text',
      token_symbol: 'text',
      token_name: 'text',
      coin_type: 'text',
      treasury_cap_id: 'text',
      tunnel_object_id: 'text',
      policy_object_id: 'text',
      graduation_vault_id: 'text',
      cetus_pool_id: 'text',
      position_nft_id: 'text',
      last_token_coin_id: 'text',
      status: 'text',
      publish_digest: 'text',
      tunnel_digest: 'text',
      created_at: 'text',
    },
  },
  token_trades: {
    pk: ['id'],
    columns: {
      id: 'int',
      tunnel_object_id: 'text',
      token_symbol: 'text',
      side: 'text',
      sui_amount_mist: 'text',
      token_amount_raw: 'text',
      reserve_sui_mist: 'text',
      reserve_token_raw: 'text',
      price_sui: 'real',
      tx_digest: 'text',
      trader: 'text',
      created_at: 'text',
    },
  },
  asset_transfers: {
    pk: ['id'],
    columns: {
      id: 'int',
      direction: 'text',
      asset_symbol: 'text',
      coin_type: 'text',
      amount_formatted: 'text',
      amount_raw: 'text',
      sender_address: 'text',
      recipient_address: 'text',
      tx_digest: 'text',
      policy_object_id: 'text',
      created_at: 'text',
    },
  },
  iwallet_user_agents: {
    pk: ['id'],
    columns: {
      id: 'int',
      user_address: 'text',
      agent_name: 'text',
      identity_id: 'text',
      identity_hash_hex: 'text',
      identity_hash_dec: 'text',
      identity_hash_le: 'text',
      budget_cap_mist: 'text',
      suins_name: 'text',
      authorized_gmail: 'text',
      zklogin_suins_name: 'text',
      agent_call_name: 'text',
      agent_pronunciation: 'text',
      sealed_credentials_json: 'text',
      kdf_salt: 'text',
      encrypted_zk_secret_json: 'text',
      encrypted_salt_json: 'text',
      encrypted_w_json: 'text',
      allow_recipients_json: 'text',
      expiration_ms: 'int',
      tx_digest: 'text',
      created_at: 'text',
    },
  },
  zklogin_accounts: {
    pk: ['id'],
    columns: {
      id: 'int',
      gmail_email: 'text',
      zklogin_address: 'text',
      zklogin_suins_name: 'text',
      zklogin_suins_subname: 'text',
      zklogin_suins_nft_id: 'text',
      gas_station_tx_digest: 'text',
      iwallet_identity_id: 'text',
      iwallet_agent_name: 'text',
      iwallet_suins_name: 'text',
      ephemeral_secret_key: 'text',
      jwt_token: 'text',
      ephemeral_public_key: 'text',
      zk_randomness: 'text',
      zk_max_epoch: 'int',
      agent_call_name: 'text',
      agent_pronunciation: 'text',
      updated_at: 'text',
    },
  },
  user_records: {
    pk: ['user_address'],
    columns: {
      user_address: 'text',
      gmail_email: 'text',
      auth_mode: 'text',
      zklogin_suins_name: 'text',
      zklogin_suins_nft_id: 'text',
      iwallet_agent_name: 'text',
      iwallet_identity_id: 'text',
      iwallet_suins_name: 'text',
      agent_call_name: 'text',
      agent_pronunciation: 'text',
      active_policy_id: 'text',
      max_budget_sui: 'text',
      gas_station_tx_digest: 'text',
      wallet_sui_mist: 'text',
      wallet_formatted_sui: 'text',
      agent_sui_mist: 'text',
      agent_formatted_sui: 'text',
      agent_usdc_raw: 'text',
      agent_formatted_usdc: 'text',
      chat_messages_json: 'text',
      latest_receipt_json: 'text',
      preferences_json: 'text',
      updated_at: 'text',
    },
  },
  user_balances: {
    pk: ['address'],
    columns: {
      address: 'text',
      account_type: 'text',
      owner_address: 'text',
      gmail_email: 'text',
      sui_mist: 'text',
      sui_balance: 'real',
      formatted_sui: 'text',
      staged_sui_mist: 'text',
      receiving_sui_mist: 'text',
      usdc_raw: 'text',
      formatted_usdc: 'text',
      staged_usdc_raw: 'text',
      receiving_usdc_raw: 'text',
      tokens_json: 'text',
      updated_at: 'text',
    },
  },
  chat_dag_nodes: {
    pk: ['node_id'],
    columns: {
      node_id: 'text',
      room_key: 'text',
      user_address: 'text',
      user_gmail: 'text',
      vault_id: 'text',
      node_kind: 'text',
      role: 'text',
      parent_ids: 'text_array',
      lamport_clock: 'int',
      created_at_ms: 'int',
      display_timestamp: 'text',
      content_text: 'text',
      payload_json: 'json',
      content_hash: 'text',
      source: 'text',
      session_id: 'text',
      created_at: 'text',
      updated_at: 'text',
    },
  },
  chat_dag_edges: {
    pk: ['room_key', 'parent_id', 'child_id', 'edge_kind'],
    columns: {
      room_key: 'text',
      parent_id: 'text',
      child_id: 'text',
      edge_kind: 'text',
      created_at: 'text',
    },
  },
  chat_dag_room_heads: {
    pk: ['room_key'],
    columns: {
      room_key: 'text',
      head_node_ids: 'text_array',
      max_lamport_clock: 'int',
      updated_at: 'text',
    },
  },
  chat_ingest_queue: {
    pk: ['id'],
    columns: {
      id: 'int',
      event_id: 'text',
      room_key: 'text',
      node_id: 'text',
      event_type: 'text',
      payload_json: 'json',
      status: 'text',
      attempts: 'int',
      max_attempts: 'int',
      available_at: 'text',
      locked_by: 'text',
      locked_at: 'text',
      last_error: 'text',
      created_at: 'text',
      processed_at: 'text',
    },
  },
  vault_transactions: {
    pk: ['id'],
    columns: {
      id: 'int',
      tx_digest: 'text',
      identity_id: 'text',
      user_address: 'text',
      user_gmail: 'text',
      protocol: 'text',
      action: 'text',
      category: 'text',
      direction: 'text',
      status: 'text',
      asset_symbol: 'text',
      coin_type: 'text',
      amount_raw: 'text',
      amount_formatted: 'text',
      secondary_asset_symbol: 'text',
      secondary_coin_type: 'text',
      secondary_amount_raw: 'text',
      secondary_amount_formatted: 'text',
      counterparty_address: 'text',
      counterparty_handle: 'text',
      summary: 'text',
      suiscan_url: 'text',
      metadata_json: 'json',
      executed_at: 'text',
      created_at: 'text',
    },
  },
  user_kiosks: {
    pk: ['identity_id'],
    columns: {
      identity_id: 'text',
      owner_address: 'text',
      user_gmail: 'text',
      kiosk_id: 'text',
      kiosk_cap_id: 'text',
      tx_digest: 'text',
      created_at: 'text',
      updated_at: 'text',
    },
  },
  nft_collections: {
    pk: ['collection_id'],
    columns: {
      collection_id: 'text',
      admin_cap_id: 'text',
      package_id: 'text',
      nft_type: 'text',
      transfer_policy_id: 'text',
      creator_identity_id: 'text',
      creator_address: 'text',
      creator_gmail: 'text',
      name: 'text',
      symbol: 'text',
      description: 'text',
      image_url: 'text',
      banner_url: 'text',
      max_supply: 'int',
      minted_count: 'int',
      mint_price_mist: 'text',
      royalty_bps: 'int',
      lock_in_kiosk_default: 'bool',
      mutable_metadata: 'bool',
      mint_paused: 'bool',
      tx_digest: 'text',
      template_kind: 'text',
      deployment_mode: 'text',
      module_name: 'text',
      struct_name: 'text',
      publisher_id: 'text',
      policy_cap_id: 'text',
      upgrade_cap_id: 'text',
      transferable: 'bool',
      contract_manifest_json: 'json',
      created_at: 'text',
      updated_at: 'text',
    },
  },
  platform_nfts: {
    pk: ['nft_id'],
    columns: {
      nft_id: 'text',
      collection_id: 'text',
      nft_type: 'text',
      owner_identity_id: 'text',
      owner_address: 'text',
      owner_gmail: 'text',
      kiosk_id: 'text',
      custody_state: 'text',
      name: 'text',
      description: 'text',
      image_url: 'text',
      project_url: 'text',
      tier: 'text',
      edition: 'int',
      attributes_json: 'json',
      accessories_json: 'json',
      metadata_frozen: 'bool',
      listed_price_mist: 'text',
      purchase_cap_id: 'text',
      reserved_buyer_address: 'text',
      last_tx_digest: 'text',
      template_kind: 'text',
      custom_state_json: 'json',
      created_at: 'text',
      updated_at: 'text',
    },
  },
  nft_marketplace_activity: {
    pk: ['id'],
    columns: {
      id: 'int',
      event_kind: 'text',
      nft_id: 'text',
      collection_id: 'text',
      kiosk_id: 'text',
      actor_identity_id: 'text',
      counterparty_identity_id: 'text',
      price_mist: 'text',
      royalty_mist: 'text',
      summary: 'text',
      tx_digest: 'text',
      metadata_json: 'json',
      created_at: 'text',
    },
  },
  orchestrator_state_versions: {
    pk: ['id'],
    columns: {
      id: 'int',
      scope_key: 'text',
      identity_id: 'text',
      mem_version: 'int',
      sui_identity_version: 'text',
      state_hash: 'text',
      previous_hash: 'text',
      author_agent: 'text',
      summary: 'text',
      tx_digest: 'text',
      state_json: 'json',
      pending_action_json: 'json',
      created_at: 'text',
    },
  },
  nft_mcp_idempotency: {
    pk: ['idempotency_key'],
    columns: {
      idempotency_key: 'text',
      principal_key: 'text',
      tool_name: 'text',
      result_json: 'json',
      created_at: 'text',
    },
  },
  prediction_markets: {
    pk: ['market_id'],
    columns: {
      market_id: 'text',
      package_id: 'text',
      question: 'text',
      category: 'text',
      collateral_coin_type: 'text',
      outcomes_json: 'json',
      reserves_json: 'json',
      total_volume_mist: 'text',
      fee_bps: 'int',
      close_time_ms: 'int',
      resolved: 'bool',
      winning_outcome: 'int',
      creator_identity_id: 'text',
      resolver_address: 'text',
      tx_digest: 'text',
      created_at: 'text',
      updated_at: 'text',
    },
  },
  prediction_positions: {
    pk: ['position_id'],
    columns: {
      position_id: 'text',
      market_id: 'text',
      owner_identity_id: 'text',
      owner_address: 'text',
      owner_gmail: 'text',
      outcome_index: 'int',
      outcome_label: 'text',
      shares_mist: 'text',
      cost_mist: 'text',
      redeemed: 'bool',
      payout_mist: 'text',
      tx_digest: 'text',
      created_at: 'text',
      updated_at: 'text',
    },
  },
  autopilot_sessions: {
    pk: ['id'],
    uuidPk: true,
    columns: {
      id: 'text',
      parent_identity_id: 'text',
      session_vault_id: 'text',
      keeper_address: 'text',
      owner_address: 'text',
      risk_tier: 'text',
      initial_deposit_usd: 'real',
      high_water_equity_usd: 'real',
      max_slippage_bps: 'int',
      max_daily_drawdown_bps: 'int',
      paper_trade: 'bool',
      status: 'text',
      expires_at: 'text',
      last_grpc_checkpoint: 'int',
      boot_tx_digest: 'text',
      created_at: 'text',
      updated_at: 'text',
    },
  },
  autopilot_allocations: {
    pk: ['id'],
    uuidPk: true,
    columns: {
      id: 'text',
      session_id: 'text',
      regime: 'text',
      confidence: 'real',
      safe_harbor_pct: 'int',
      spot_momentum_pct: 'int',
      range_grid_pct: 'int',
      reasoning_summary: 'text',
      chat_node_id: 'text',
      tx_digest: 'text',
      simulated_only: 'bool',
      created_at: 'text',
    },
  },
  autopilot_positions: {
    pk: ['id'],
    uuidPk: true,
    columns: {
      id: 'text',
      session_id: 'text',
      cartridge_id: 'text',
      coin_type: 'text',
      entry_price_usd: 'real',
      high_water_mark_usd: 'real',
      trailing_stop_usd: 'real',
      hard_stop_usd: 'real',
      trailing_stop_bps: 'int',
      stagnation_deadline: 'text',
      status: 'text',
      exit_reason: 'text',
      exit_tx_digest: 'text',
      realized_pnl_usd: 'real',
      created_at: 'text',
      updated_at: 'text',
    },
  },
  user_sessions: {
    pk: ['jti'],
    columns: {
      jti: 'text',
      user_gmail: 'text',
      user_address: 'text',
      identity_id: 'text',
      agent_name: 'text',
      kind: 'text',
      method: 'text',
      issued_at: 'text',
      last_seen_at: 'text',
      expires_at: 'text',
      revoked_at: 'text',
      ws_connected: 'bool',
      user_agent: 'text',
    },
  },
  system_error_events: {
    pk: ['id'],
    columns: {
      id: 'text',
      fingerprint: 'text',
      source: 'text',
      severity: 'text',
      category: 'text',
      route: 'text',
      method: 'text',
      status_code: 'int',
      error_code: 'text',
      message: 'text',
      stack_preview: 'text',
      user_gmail: 'text',
      identity_id: 'text',
      metadata_json: 'json',
      occurrences: 'int',
      first_seen_at: 'text',
      last_seen_at: 'text',
      resolved_at: 'text',
    },
  },
  suins_reserved_subnames: {
    pk: ['subname'],
    columns: {
      subname: 'text',
      parent_domain: 'text',
      reserved_for_gmail: 'text',
      reserved_for_address: 'text',
      reserved_call_name: 'text',
      reserved_pronunciation: 'text',
      reserved_identity_hash_hex: 'text',
      reserved_identity_hash_le: 'text',
      reserved_identity_hash_dec: 'text',
      reserved_passkey_pubkey: 'text',
      reserved_passkey_cred_id: 'text',
      source_network: 'text',
      source_suins_name: 'text',
      mainnet_claimed_at: 'text',
      mainnet_claimed_tx: 'text',
      mainnet_target_address: 'text',
      created_at: 'text',
    },
  },
  cross_chain_vault_bindings: {
    pk: ['id'],
    columns: {
      id: 'text',
      chain: 'text',
      network: 'text',
      principal_key: 'text',
      gmail_email: 'text',
      sui_address: 'text',
      sui_vault_id: 'text',
      suins_name: 'text',
      handle: 'text',
      owner_address: 'text',
      vault_address: 'text',
      vault_pda: 'text',
      updated_at: 'text',
    },
  },
  near_intents_swaps: {
    pk: ['id'],
    columns: {
      id: 'text',
      principal_key: 'text',
      user_gmail: 'text',
      sui_vault_id: 'text',
      correlation_id: 'text',
      status: 'text',
      origin_chain: 'text',
      origin_asset_id: 'text',
      origin_symbol: 'text',
      origin_decimals: 'int',
      amount_in: 'text',
      amount_in_formatted: 'text',
      amount_in_usd: 'text',
      destination_chain: 'text',
      destination_asset_id: 'text',
      destination_symbol: 'text',
      destination_decimals: 'int',
      amount_out: 'text',
      amount_out_formatted: 'text',
      amount_out_usd: 'text',
      min_amount_out: 'text',
      deposit_mode: 'text',
      deposit_address: 'text',
      deposit_memo: 'text',
      recipient_address: 'text',
      recipient_handle: 'text',
      refund_to: 'text',
      slippage_bps: 'int',
      time_estimate_sec: 'int',
      deadline: 'text',
      origin_tx_hash: 'text',
      destination_tx_hashes: 'json',
      quote_signature: 'text',
      error_message: 'text',
      created_at: 'text',
      updated_at: 'text',
    },
  },
  linq_kyc_customers: {
    pk: ['customer_ref'],
    columns: {
      customer_ref: 'text',
      first_name: 'text',
      last_name: 'text',
      full_name: 'text',
      email: 'text',
      phone: 'text',
      nin_masked: 'text',
      nin_last4: 'text',
      nin_sha256: 'text',
      kyc_provider: 'text',
      kyc_status: 'text',
      verified: 'bool',
      verified_at: 'text',
      owner_gmail: 'text',
      owner_address: 'text',
      owner_identity_id: 'text',
      source_flow: 'text',
      ip_address: 'text',
      user_agent: 'text',
      alias_keys: 'json',
      raw_kyc_meta: 'json',
      created_at: 'text',
      updated_at: 'text',
    },
  },
  linq_money_movements: {
    pk: ['order_id'],
    columns: {
      order_id: 'text',
      direction: 'text',
      customer_ref: 'text',
      kyc_full_name: 'text',
      kyc_email: 'text',
      kyc_phone: 'text',
      kyc_nin_last4: 'text',
      kyc_nin_sha256: 'text',
      owner_gmail: 'text',
      owner_address: 'text',
      owner_identity_id: 'text',
      invoice_id: 'text',
      invoice_code: 'text',
      recipient_handle: 'text',
      source_rail: 'text',
      source_identifier: 'text',
      destination_rail: 'text',
      destination_identifier: 'text',
      chain: 'text',
      asset_symbol: 'text',
      amount_crypto: 'real',
      amount_ngn: 'real',
      amount_usd_est: 'real',
      exchange_rate_ngn: 'real',
      provider_fee_ngn: 'real',
      platform_fee_usd: 'real',
      platform_fee_ngn: 'real',
      bank_code: 'text',
      bank_name: 'text',
      bank_account_number: 'text',
      bank_account_name: 'text',
      wallet_address: 'text',
      refund_address: 'text',
      tx_hash: 'text',
      payout_ref: 'text',
      status: 'text',
      completed: 'bool',
      failed: 'bool',
      source_flow: 'text',
      ip_address: 'text',
      user_agent: 'text',
      metadata_json: 'json',
      created_at: 'text',
      updated_at: 'text',
    },
  },
};

export type FilterOp =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'like'
  | 'ilike'
  | 'is'
  | 'in'
  | 'contains'
  | 'overlaps'
  | 'not';

export interface FilterClause {
  col: string;
  op: FilterOp;
  value?: unknown;
  innerOp?: FilterOp;
}

export interface OrderClause {
  col: string;
  ascending: boolean;
}

export interface DbQueryRequest {
  table: string;
  op: 'select' | 'insert' | 'upsert' | 'update' | 'delete';
  columns?: string;
  countExact?: boolean;
  head?: boolean;
  filters?: FilterClause[];
  orGroups?: FilterClause[][];
  order?: OrderClause[];
  limit?: number;
  offset?: number;
  rows?: Record<string, unknown>[];
  patch?: Record<string, unknown>;
  onConflict?: string;
  ignoreDuplicates?: boolean;
  returning?: string;
  single?: boolean;
  maybeSingle?: boolean;
}

export interface DbQueryResponse {
  data: unknown;
  error: { message: string; code?: string } | null;
  count?: number | null;
}

export function getAppDb(env: Env): D1Database {
  const db = env.APP_DB ?? env.DB;
  if (!db) throw new HttpError(500, 'APP_DB D1 binding is not configured');
  return db;
}

function getSpec(table: string): TableSpec {
  const spec = APP_TABLES[table];
  if (!spec) throw new HttpError(400, `unknown table: ${table}`);
  return spec;
}

function assertColumn(spec: TableSpec, table: string, col: string): ColType {
  const t = spec.columns[col];
  if (!t) throw new HttpError(400, `unknown column "${col}" on table "${table}"`);
  return t;
}

function parseColumnList(spec: TableSpec, table: string, raw?: string): string[] | '*' {
  if (!raw || raw.trim() === '*') return '*';
  const parts = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) return '*';
  for (const col of parts) {
    if (col === '*') return '*';
    assertColumn(spec, table, col);
  }
  return parts;
}

function toSqlValue(colType: ColType, val: unknown): unknown {
  if (val === null || val === undefined) return null;
  switch (colType) {
    case 'bool':
      if (typeof val === 'boolean') return val ? 1 : 0;
      if (typeof val === 'number') return val ? 1 : 0;
      if (typeof val === 'string') return val.toLowerCase() === 'true' || val === '1' ? 1 : 0;
      return val ? 1 : 0;
    case 'json':
      return typeof val === 'string' ? val : JSON.stringify(val);
    case 'text_array':
      if (Array.isArray(val)) return JSON.stringify(val.map((x) => String(x)));
      if (typeof val === 'string') return val;
      return '[]';
    case 'int': {
      if (typeof val === 'bigint') return Number(val);
      const n = Number(val);
      return Number.isFinite(n) ? Math.trunc(n) : null;
    }
    case 'real': {
      const n = Number(val);
      return Number.isFinite(n) ? n : null;
    }
    case 'text':
    default:
      if (typeof val === 'string') return val;
      if (val instanceof Date) return val.toISOString();
      return String(val);
  }
}

function fromSqlValue(colType: ColType, val: unknown): unknown {
  if (val === null || val === undefined) {
    return colType === 'text_array' ? [] : null;
  }
  switch (colType) {
    case 'bool':
      return Boolean(Number(val));
    case 'json':
      if (typeof val === 'string') {
        try {
          return JSON.parse(val);
        } catch {
          return val;
        }
      }
      return val;
    case 'text_array':
      if (Array.isArray(val)) return val.map(String);
      if (typeof val === 'string') {
        try {
          const parsed = JSON.parse(val);
          return Array.isArray(parsed) ? parsed.map(String) : [];
        } catch {
          return [];
        }
      }
      return [];
    case 'int':
    case 'real': {
      const n = Number(val);
      return Number.isFinite(n) ? n : val;
    }
    case 'text':
    default:
      return String(val);
  }
}

function hydrateRow(spec: TableSpec, row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    const colType = spec.columns[k];
    out[k] = colType ? fromSqlValue(colType, v) : v;
  }
  return out;
}

/**
 * If an `ilike` pattern contains NO unescaped SQL LIKE wildcards (`%`, `_`),
 * returns the unescaped exact literal so we can emit `lower(col) = lower(?)`
 * and hit SQLite expression indexes (`ON table(lower(col))`).
 */
export function extractExactLikeLiteral(pattern: string): string | null {
  let out = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!;
    if (ch === '\\' && i + 1 < pattern.length) {
      out += pattern[i + 1]!;
      i += 1;
      continue;
    }
    if (ch === '%' || ch === '_') {
      return null;
    }
    out += ch;
  }
  return out;
}

function compileFilter(
  spec: TableSpec,
  table: string,
  f: FilterClause,
  params: unknown[]
): string {
  const colType = assertColumn(spec, table, f.col);
  const col = f.col;

  switch (f.op) {
    case 'eq':
      if (f.value === null) return `${col} IS NULL`;
      params.push(toSqlValue(colType, f.value));
      return `${col} = ?`;
    case 'neq':
      if (f.value === null) return `${col} IS NOT NULL`;
      params.push(toSqlValue(colType, f.value));
      return `${col} <> ?`;
    case 'gt':
      params.push(toSqlValue(colType, f.value));
      return `${col} > ?`;
    case 'gte':
      params.push(toSqlValue(colType, f.value));
      return `${col} >= ?`;
    case 'lt':
      params.push(toSqlValue(colType, f.value));
      return `${col} < ?`;
    case 'lte':
      params.push(toSqlValue(colType, f.value));
      return `${col} <= ?`;
    case 'like':
      params.push(String(f.value ?? ''));
      return `${col} LIKE ? ESCAPE '\\'`;
    case 'ilike': {
      const pattern = String(f.value ?? '');
      const exact = extractExactLikeLiteral(pattern);
      if (exact !== null) {
        params.push(exact.toLowerCase());
        return `lower(${col}) = ?`;
      }
      params.push(pattern.toLowerCase());
      return `lower(${col}) LIKE ? ESCAPE '\\'`;
    }
    case 'is':
      if (f.value === null) return `${col} IS NULL`;
      if (f.value === true) return `${col} = 1`;
      if (f.value === false) return `${col} = 0`;
      throw new HttpError(400, `unsupported .is() value: ${String(f.value)}`);
    case 'in': {
      const arr = Array.isArray(f.value) ? f.value : [];
      if (arr.length === 0) return '1 = 0';
      const placeholders = arr.map(() => '?').join(', ');
      for (const item of arr) params.push(toSqlValue(colType, item));
      return `${col} IN (${placeholders})`;
    }
    case 'contains': {
      const arr = Array.isArray(f.value) ? f.value : [f.value];
      if (arr.length === 0) return '1 = 1';
      return arr
        .map((item) => {
          params.push(String(item));
          return `EXISTS (SELECT 1 FROM json_each(${col}) WHERE json_each.value = ?)`;
        })
        .join(' AND ');
    }
    case 'overlaps': {
      const arr = Array.isArray(f.value) ? f.value : [];
      if (arr.length === 0) return '1 = 0';
      const placeholders = arr.map(() => '?').join(', ');
      for (const item of arr) params.push(String(item));
      return `EXISTS (SELECT 1 FROM json_each(${col}) WHERE json_each.value IN (${placeholders}))`;
    }
    case 'not': {
      const innerOp = f.innerOp ?? 'eq';
      if (innerOp === 'is' && f.value === null) return `${col} IS NOT NULL`;
      const inner = compileFilter(spec, table, { col: f.col, op: innerOp, value: f.value }, params);
      return `NOT (${inner})`;
    }
    default:
      throw new HttpError(400, `unsupported filter operator: ${String(f.op)}`);
  }
}

function buildWhere(
  spec: TableSpec,
  table: string,
  filters: FilterClause[] | undefined,
  orGroups: FilterClause[][] | undefined,
  params: unknown[]
): string {
  const parts: string[] = [];
  for (const f of filters ?? []) {
    parts.push(compileFilter(spec, table, f, params));
  }
  for (const group of orGroups ?? []) {
    if (group.length === 0) continue;
    const sub = group.map((f) => compileFilter(spec, table, f, params));
    parts.push(`(${sub.join(' OR ')})`);
  }
  return parts.length > 0 ? ` WHERE ${parts.join(' AND ')}` : '';
}

function buildOrder(spec: TableSpec, table: string, order?: OrderClause[]): string {
  if (!order || order.length === 0) return '';
  const parts = order.map((o) => {
    assertColumn(spec, table, o.col);
    return `${o.col} ${o.ascending ? 'ASC' : 'DESC'}`;
  });
  return ` ORDER BY ${parts.join(', ')}`;
}

function mapD1Error(table: string, err: unknown): { message: string; code?: string } {
  const msg = err instanceof Error ? err.message : String(err);
  if (/UNIQUE constraint failed/i.test(msg)) {
    return { code: '23505', message: msg };
  }
  if (/no such table/i.test(msg)) {
    return { code: 'PGRST205', message: `Could not find the table '${table}' in the schema cache` };
  }
  return { message: msg };
}

function applyCardinality(
  rows: Record<string, unknown>[],
  single?: boolean,
  maybeSingle?: boolean
): DbQueryResponse {
  if (single) {
    if (rows.length !== 1) {
      return {
        data: null,
        error: {
          code: 'PGRST116',
          message: `JSON object requested, multiple (or no) rows returned (got ${rows.length})`,
        },
      };
    }
    return { data: rows[0]!, error: null };
  }
  if (maybeSingle) {
    if (rows.length > 1) {
      return {
        data: null,
        error: {
          code: 'PGRST116',
          message: `JSON object requested, multiple rows returned (got ${rows.length})`,
        },
      };
    }
    return { data: rows[0] ?? null, error: null };
  }
  return { data: rows, error: null };
}

/**
 * Reassembles chunked `user_records.chat_messages_json` transparently whenever
 * any returned row carries `CHUNKED_CHAT_SENTINEL`.
 */
async function rehydrateChunkedUserRecords(
  db: D1Database,
  rows: Record<string, unknown>[]
): Promise<void> {
  const chunkedAddrs = rows
    .filter((r) => r.chat_messages_json === CHUNKED_CHAT_SENTINEL && typeof r.user_address === 'string')
    .map((r) => String(r.user_address));
  if (chunkedAddrs.length === 0) return;

  const chunksByAddr = new Map<string, string[]>();
  for (let i = 0; i < chunkedAddrs.length; i += IN_BATCH_SIZE) {
    const slice = chunkedAddrs.slice(i, i + IN_BATCH_SIZE);
    const ph = slice.map(() => '?').join(', ');
    const res = await db
      .prepare(
        `SELECT user_address, chunk_text FROM user_record_chat_chunks WHERE user_address IN (${ph}) ORDER BY user_address ASC, chunk_index ASC`
      )
      .bind(...slice)
      .all<{ user_address: string; chunk_text: string }>();
    for (const row of res.results ?? []) {
      const list = chunksByAddr.get(row.user_address) ?? [];
      list.push(row.chunk_text);
      chunksByAddr.set(row.user_address, list);
    }
  }

  for (const r of rows) {
    if (r.chat_messages_json === CHUNKED_CHAT_SENTINEL && typeof r.user_address === 'string') {
      const joined = chunksByAddr.get(r.user_address)?.join('') ?? '[]';
      r.chat_messages_json = joined;
    }
  }
}

interface PendingChatChunkWrite {
  userAddress: string;
  chunks: string[] | null; // null => delete stale chunks
}

function extractChatChunkWrite(
  table: string,
  row: Record<string, unknown>
): { cleanRow: Record<string, unknown>; chunkWrite: PendingChatChunkWrite | null } {
  if (table !== 'user_records' || !('chat_messages_json' in row)) {
    return { cleanRow: row, chunkWrite: null };
  }
  const userAddress = typeof row.user_address === 'string' ? row.user_address : '';
  const rawChat = row.chat_messages_json;
  if (typeof rawChat === 'string' && rawChat.length > CHAT_CHUNK_THRESHOLD && userAddress) {
    const chunks: string[] = [];
    for (let offset = 0; offset < rawChat.length; offset += CHAT_CHUNK_SIZE) {
      chunks.push(rawChat.slice(offset, offset + CHAT_CHUNK_SIZE));
    }
    return {
      cleanRow: { ...row, chat_messages_json: CHUNKED_CHAT_SENTINEL },
      chunkWrite: { userAddress, chunks },
    };
  }
  if (userAddress) {
    return { cleanRow: row, chunkWrite: { userAddress, chunks: null } };
  }
  return { cleanRow: row, chunkWrite: null };
}

async function applyChatChunkWrites(
  db: D1Database,
  writes: PendingChatChunkWrite[]
): Promise<void> {
  if (writes.length === 0) return;
  const stmts: D1PreparedStatement[] = [];
  for (const w of writes) {
    stmts.push(
      db.prepare('DELETE FROM user_record_chat_chunks WHERE user_address = ?').bind(w.userAddress)
    );
    if (w.chunks) {
      for (let i = 0; i < w.chunks.length; i += 1) {
        stmts.push(
          db
            .prepare(
              'INSERT INTO user_record_chat_chunks (user_address, chunk_index, chunk_text) VALUES (?, ?, ?)'
            )
            .bind(w.userAddress, i, w.chunks[i]!)
        );
      }
    }
  }
  await db.batch(stmts);
}

/**
 * Executes a batched `.in(...)` select when the caller passes > IN_BATCH_SIZE values
 * (D1 has a 100 bound-parameter limit per statement).
 */
async function executeSelect(
  db: D1Database,
  spec: TableSpec,
  req: DbQueryRequest
): Promise<DbQueryResponse> {
  const table = req.table;
  const cols = parseColumnList(spec, table, req.columns);
  const colSql = cols === '*' ? '*' : cols.join(', ');

  // Detect a single oversized IN filter (e.g. >75 node_ids) and fan out cleanly.
  const largeInIndex = (req.filters ?? []).findIndex(
    (f) => f.op === 'in' && Array.isArray(f.value) && f.value.length > IN_BATCH_SIZE
  );

  if (largeInIndex >= 0 && !req.head && !req.countExact && req.offset === undefined) {
    const target = req.filters![largeInIndex]!;
    const allVals = target.value as unknown[];
    const merged: Record<string, unknown>[] = [];
    for (let i = 0; i < allVals.length; i += IN_BATCH_SIZE) {
      const subFilters = req.filters!.map((f, idx) =>
        idx === largeInIndex ? { ...f, value: allVals.slice(i, i + IN_BATCH_SIZE) } : f
      );
      const subRes = await executeSelect(db, spec, { ...req, filters: subFilters, single: false, maybeSingle: false });
      if (subRes.error) return subRes;
      if (Array.isArray(subRes.data)) merged.push(...(subRes.data as Record<string, unknown>[]));
    }
    const limited = req.limit !== undefined ? merged.slice(0, req.limit) : merged;
    return applyCardinality(limited, req.single, req.maybeSingle);
  }

  const whereParams: unknown[] = [];
  const whereSql = buildWhere(spec, table, req.filters, req.orGroups, whereParams);

  if (req.head) {
    const countRow = await db
      .prepare(`SELECT COUNT(*) AS __cnt FROM ${table}${whereSql}`)
      .bind(...whereParams)
      .first<{ __cnt: number }>();
    return { data: null, error: null, count: Number(countRow?.__cnt ?? 0) };
  }

  let totalCount: number | null | undefined;
  if (req.countExact) {
    const countRow = await db
      .prepare(`SELECT COUNT(*) AS __cnt FROM ${table}${whereSql}`)
      .bind(...whereParams)
      .first<{ __cnt: number }>();
    totalCount = Number(countRow?.__cnt ?? 0);
  }

  const orderSql = buildOrder(spec, table, req.order);
  let limitSql = '';
  const queryParams = [...whereParams];
  if (req.limit !== undefined) {
    limitSql += ' LIMIT ?';
    queryParams.push(Math.max(0, Math.floor(req.limit)));
  } else if (req.offset !== undefined) {
    limitSql += ' LIMIT -1';
  }
  if (req.offset !== undefined) {
    limitSql += ' OFFSET ?';
    queryParams.push(Math.max(0, Math.floor(req.offset)));
  }

  // When selecting chat_messages_json on user_records, ensure user_address is fetched
  // so chunk rehydration can look up user_record_chat_chunks even if caller omitted user_address.
  let selectSql = colSql;
  let stripUserAddr = false;
  if (
    table === 'user_records' &&
    cols !== '*' &&
    cols.includes('chat_messages_json') &&
    !cols.includes('user_address')
  ) {
    selectSql = `${colSql}, user_address`;
    stripUserAddr = true;
  }

  const res = await db
    .prepare(`SELECT ${selectSql} FROM ${table}${whereSql}${orderSql}${limitSql}`)
    .bind(...queryParams)
    .all<Record<string, unknown>>();

  const hydrated = (res.results ?? []).map((r) => hydrateRow(spec, r));
  if (table === 'user_records') {
    await rehydrateChunkedUserRecords(db, hydrated);
    if (stripUserAddr) {
      for (const r of hydrated) delete r.user_address;
    }
  }

  const card = applyCardinality(hydrated, req.single, req.maybeSingle);
  if (totalCount !== undefined) card.count = totalCount;
  return card;
}

async function executeInsertOrUpsert(
  db: D1Database,
  spec: TableSpec,
  req: DbQueryRequest
): Promise<DbQueryResponse> {
  const table = req.table;
  const inputRows = Array.isArray(req.rows) ? req.rows : [];
  if (inputRows.length === 0) {
    return applyCardinality([], req.single, req.maybeSingle);
  }

  const isUpsert = req.op === 'upsert';
  const conflictCols = (req.onConflict ? req.onConflict.split(',') : [...spec.pk])
    .map((c) => c.trim())
    .filter(Boolean);
  for (const c of conflictCols) assertColumn(spec, table, c);
  const conflictSet = new Set(conflictCols);

  const retCols = req.returning ? parseColumnList(spec, table, req.returning) : null;
  const retSql = retCols ? ` RETURNING ${retCols === '*' ? '*' : retCols.join(', ')}` : '';

  const stmts: D1PreparedStatement[] = [];
  const pendingChunkWrites: PendingChatChunkWrite[] = [];

  for (const rawRow of inputRows) {
    const withUuid =
      spec.uuidPk && (!rawRow.id || String(rawRow.id).trim() === '')
        ? { id: crypto.randomUUID(), ...rawRow }
        : rawRow;

    const { cleanRow, chunkWrite } = extractChatChunkWrite(table, withUuid);
    if (chunkWrite) pendingChunkWrites.push(chunkWrite);

    const cols: string[] = [];
    const vals: unknown[] = [];
    for (const [k, v] of Object.entries(cleanRow)) {
      if (v === undefined) continue;
      const colType = assertColumn(spec, table, k);
      cols.push(k);
      vals.push(toSqlValue(colType, v));
    }
    if (cols.length === 0) continue;

    const placeholders = cols.map(() => '?').join(', ');
    let sql = `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})`;

    if (isUpsert) {
      if (req.ignoreDuplicates) {
        sql += ` ON CONFLICT(${conflictCols.join(', ')}) DO NOTHING`;
      } else {
        const updateCols = cols.filter((c) => !conflictSet.has(c));
        if (updateCols.length === 0) {
          sql += ` ON CONFLICT(${conflictCols.join(', ')}) DO NOTHING`;
        } else {
          const setSql = updateCols.map((c) => `${c} = excluded.${c}`).join(', ');
          sql += ` ON CONFLICT(${conflictCols.join(', ')}) DO UPDATE SET ${setSql}`;
        }
      }
    }

    sql += retSql;
    stmts.push(db.prepare(sql).bind(...vals));
  }

  if (stmts.length === 0) {
    return applyCardinality([], req.single, req.maybeSingle);
  }

  const results = stmts.length === 1 ? [await stmts[0]!.all<Record<string, unknown>>()] : await db.batch<Record<string, unknown>>(stmts);

  if (pendingChunkWrites.length > 0) {
    await applyChatChunkWrites(db, pendingChunkWrites);
  }

  if (!retCols) {
    return { data: null, error: null };
  }

  const returned: Record<string, unknown>[] = [];
  for (const r of results) {
    for (const row of r.results ?? []) {
      returned.push(hydrateRow(spec, row));
    }
  }
  if (table === 'user_records') {
    await rehydrateChunkedUserRecords(db, returned);
  }
  return applyCardinality(returned, req.single, req.maybeSingle);
}

async function executeUpdate(
  db: D1Database,
  spec: TableSpec,
  req: DbQueryRequest
): Promise<DbQueryResponse> {
  const table = req.table;
  const patch = req.patch ?? {};
  const setParts: string[] = [];
  const params: unknown[] = [];

  // Handle oversized chat_messages_json in an UPDATE on user_records
  let chatOverflowRaw: string | null | undefined;
  let patchCopy: Record<string, unknown> = patch;
  if (table === 'user_records' && 'chat_messages_json' in patch) {
    const rawChat = patch.chat_messages_json;
    if (typeof rawChat === 'string' && rawChat.length > CHAT_CHUNK_THRESHOLD) {
      chatOverflowRaw = rawChat;
      patchCopy = { ...patch, chat_messages_json: CHUNKED_CHAT_SENTINEL };
    } else {
      chatOverflowRaw = null;
    }
  }

  for (const [k, v] of Object.entries(patchCopy)) {
    if (v === undefined) continue;
    const colType = assertColumn(spec, table, k);
    setParts.push(`${k} = ?`);
    params.push(toSqlValue(colType, v));
  }
  if (setParts.length === 0) {
    return { data: req.returning ? [] : null, error: null };
  }

  const whereSql = buildWhere(spec, table, req.filters, req.orGroups, params);
  const retCols = req.returning ? parseColumnList(spec, table, req.returning) : null;
  const needUserAddrForChunks = table === 'user_records' && chatOverflowRaw !== undefined;
  const retSql = retCols
    ? ` RETURNING ${retCols === '*' ? '*' : retCols.join(', ')}`
    : needUserAddrForChunks
      ? ' RETURNING user_address'
      : '';

  const res = await db
    .prepare(`UPDATE ${table} SET ${setParts.join(', ')}${whereSql}${retSql}`)
    .bind(...params)
    .all<Record<string, unknown>>();

  if (needUserAddrForChunks) {
    const writes: PendingChatChunkWrite[] = [];
    const chunks =
      typeof chatOverflowRaw === 'string'
        ? Array.from({ length: Math.ceil(chatOverflowRaw.length / CHAT_CHUNK_SIZE) }, (_, i) =>
            chatOverflowRaw!.slice(i * CHAT_CHUNK_SIZE, (i + 1) * CHAT_CHUNK_SIZE)
          )
        : null;
    for (const r of res.results ?? []) {
      if (typeof r.user_address === 'string' && r.user_address) {
        writes.push({ userAddress: r.user_address, chunks });
      }
    }
    await applyChatChunkWrites(db, writes);
  }

  if (!retCols) {
    return { data: null, error: null };
  }
  const hydrated = (res.results ?? []).map((r) => hydrateRow(spec, r));
  if (table === 'user_records') {
    await rehydrateChunkedUserRecords(db, hydrated);
  }
  return applyCardinality(hydrated, req.single, req.maybeSingle);
}

async function executeDelete(
  db: D1Database,
  spec: TableSpec,
  req: DbQueryRequest
): Promise<DbQueryResponse> {
  const table = req.table;
  const params: unknown[] = [];
  const whereSql = buildWhere(spec, table, req.filters, req.orGroups, params);
  const retCols = req.returning ? parseColumnList(spec, table, req.returning) : null;
  const needUserAddrForChunks = table === 'user_records';
  const retSql = retCols
    ? ` RETURNING ${retCols === '*' ? '*' : retCols.join(', ')}`
    : needUserAddrForChunks
      ? ' RETURNING user_address'
      : '';

  const res = await db
    .prepare(`DELETE FROM ${table}${whereSql}${retSql}`)
    .bind(...params)
    .all<Record<string, unknown>>();

  if (table === 'user_records') {
    const writes: PendingChatChunkWrite[] = (res.results ?? [])
      .filter((r) => typeof r.user_address === 'string' && r.user_address)
      .map((r) => ({ userAddress: String(r.user_address), chunks: null }));
    await applyChatChunkWrites(db, writes);
  }

  if (!retCols) {
    return { data: null, error: null };
  }
  const hydrated = (res.results ?? []).map((r) => hydrateRow(spec, r));
  return applyCardinality(hydrated, req.single, req.maybeSingle);
}

export async function handleAppDbQuery(env: Env, body: Json): Promise<DbQueryResponse> {
  const req = body as unknown as DbQueryRequest;
  if (!req || typeof req.table !== 'string' || !req.table) {
    throw new HttpError(400, 'table is required');
  }
  const spec = getSpec(req.table);
  const db = getAppDb(env);

  try {
    switch (req.op) {
      case 'select':
        return await executeSelect(db, spec, req);
      case 'insert':
      case 'upsert':
        return await executeInsertOrUpsert(db, spec, req);
      case 'update':
        return await executeUpdate(db, spec, req);
      case 'delete':
        return await executeDelete(db, spec, req);
      default:
        throw new HttpError(400, `unsupported db op: ${String((req as { op?: unknown }).op)}`);
    }
  } catch (err) {
    if (err instanceof HttpError) throw err;
    return { data: null, error: mapD1Error(req.table, err) };
  }
}

// =============================================================================
// RPC Handlers (Chat DAG atomic ingest + Durable queue batch claim)
// =============================================================================

async function rpcIngestChatDagNode(db: D1Database, args: Json): Promise<DbQueryResponse> {
  const roomKey = String(args.p_room_key ?? '').trim().toLowerCase();
  const nodeId = String(args.p_node_id ?? '').trim();
  if (!roomKey || !nodeId) {
    return { data: null, error: { message: 'ingest_chat_dag_node requires non-empty room_key and node_id' } };
  }
  const contentHash = String(args.p_content_hash ?? '').trim() || nodeId;
  const contentText = String(args.p_content_text ?? '');
  const nodeKind = String(args.p_node_kind ?? '').trim() || 'agent_reply';
  const role = String(args.p_role ?? '').trim() || 'agent';
  const edgeKind = String(args.p_edge_kind ?? '').trim() || 'follows';
  const source = String(args.p_source ?? '').trim() || 'chat';
  const eventType = String(args.p_event_type ?? '').trim() || 'NODE_INDEX_UPSERT';
  const createdMs = Number.isFinite(Number(args.p_created_at_ms))
    ? Math.trunc(Number(args.p_created_at_ms))
    : Date.now();
  const payloadObj =
    args.p_payload_json && typeof args.p_payload_json === 'object' && !Array.isArray(args.p_payload_json)
      ? (args.p_payload_json as Record<string, unknown>)
      : {};
  const nowIso = new Date().toISOString();

  // Ensure room head row exists
  await db
    .prepare(
      "INSERT INTO chat_dag_room_heads (room_key, head_node_ids, max_lamport_clock, updated_at) VALUES (?, '[]', 0, ?) ON CONFLICT(room_key) DO NOTHING"
    )
    .bind(roomKey, nowIso)
    .run();

  const headRow = await db
    .prepare('SELECT head_node_ids, max_lamport_clock FROM chat_dag_room_heads WHERE room_key = ?')
    .bind(roomKey)
    .first<{ head_node_ids: string; max_lamport_clock: number }>();

  const headClock = Number(headRow?.max_lamport_clock ?? 0);
  let headIds: string[] = [];
  try {
    const parsed = JSON.parse(headRow?.head_node_ids || '[]');
    if (Array.isArray(parsed)) headIds = parsed.map(String);
  } catch {
    headIds = [];
  }

  // Idempotent duplicate check by node_id or (room_key, content_hash)
  const existing = await db
    .prepare(
      'SELECT node_id, node_kind, lamport_clock, content_text, payload_json FROM chat_dag_nodes WHERE node_id = ? OR (room_key = ? AND content_hash = ?) LIMIT 1'
    )
    .bind(nodeId, roomKey, contentHash)
    .first<{
      node_id: string;
      node_kind: string;
      lamport_clock: number;
      content_text: string;
      payload_json: string;
    }>();

  if (existing) {
    let existingPayload: Record<string, unknown> = {};
    try {
      const p = JSON.parse(existing.payload_json || '{}');
      if (p && typeof p === 'object') existingPayload = p as Record<string, unknown>;
    } catch {
      existingPayload = {};
    }

    const incomingReceipts = Array.isArray(payloadObj.receipts) ? payloadObj.receipts.length : 0;
    const existingReceipts = Array.isArray(existingPayload.receipts) ? existingPayload.receipts.length : 0;
    const incomingCharts = Array.isArray(payloadObj.charts) ? payloadObj.charts.length : 0;
    const existingCharts = Array.isArray(existingPayload.charts) ? existingPayload.charts.length : 0;

    let queued = false;
    if (
      incomingReceipts > existingReceipts ||
      incomingCharts > existingCharts ||
      (contentText !== '' && contentText !== existing.content_text && existing.node_id === nodeId)
    ) {
      const mergedPayload = { ...existingPayload, ...payloadObj };
      const nextKind = incomingReceipts > 0 ? 'tx_receipt' : existing.node_kind;
      const eventId =
        String(args.p_event_id ?? '').trim() || `${existing.node_id}:enrich:${createdMs}`;

      await db.batch([
        db
          .prepare(
            'UPDATE chat_dag_nodes SET content_text = ?, node_kind = ?, payload_json = ?, updated_at = ? WHERE node_id = ?'
          )
          .bind(
            contentText !== '' ? contentText : existing.content_text,
            nextKind,
            JSON.stringify(mergedPayload),
            nowIso,
            existing.node_id
          ),
        db
          .prepare(
            "INSERT INTO chat_ingest_queue (event_id, room_key, node_id, event_type, payload_json, status, available_at, created_at) VALUES (?, ?, ?, ?, '{}', 'pending', ?, ?) ON CONFLICT(event_id) DO NOTHING"
          )
          .bind(eventId, roomKey, existing.node_id, eventType, nowIso, nowIso),
      ]);
      queued = true;
    }

    return {
      data: [
        {
          node_id: existing.node_id,
          lamport_clock: Number(existing.lamport_clock),
          inserted: false,
          queued,
        },
      ],
      error: null,
    };
  }

  // Resolve causal parents
  const rawParents = Array.isArray(args.p_parent_ids)
    ? args.p_parent_ids.map((x) => String(x || '').trim()).filter(Boolean)
    : [];
  const effectiveParents = rawParents.length > 0 ? rawParents : headIds;

  let validParents: string[] = [];
  let maxParentClock = 0;
  if (effectiveParents.length > 0) {
    const candidateIds = Array.from(new Set(effectiveParents)).filter((id) => id !== nodeId).slice(0, IN_BATCH_SIZE);
    if (candidateIds.length > 0) {
      const ph = candidateIds.map(() => '?').join(', ');
      const pRes = await db
        .prepare(`SELECT node_id, lamport_clock FROM chat_dag_nodes WHERE room_key = ? AND node_id IN (${ph})`)
        .bind(roomKey, ...candidateIds)
        .all<{ node_id: string; lamport_clock: number }>();
      for (const pr of pRes.results ?? []) {
        validParents.push(pr.node_id);
        maxParentClock = Math.max(maxParentClock, Number(pr.lamport_clock ?? 0));
      }
    }
  }

  const nextClock = Math.max(headClock + 1, maxParentClock + 1);
  const validSet = new Set(validParents);
  const nextHeads = [...headIds.filter((h) => !validSet.has(h)), nodeId].slice(-8);

  const userAddr = String(args.p_user_address ?? '').trim().toLowerCase() || null;
  const userGmail = String(args.p_user_gmail ?? '').trim().toLowerCase() || null;
  const vaultId = String(args.p_vault_id ?? '').trim().toLowerCase() || null;
  const displayTs = String(args.p_display_timestamp ?? '').trim() || null;
  const sessionId = String(args.p_session_id ?? '').trim() || null;
  const eventId = String(args.p_event_id ?? '').trim() || `${nodeId}:index`;

  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO chat_dag_nodes (
          node_id, room_key, user_address, user_gmail, vault_id, node_kind, role,
          parent_ids, lamport_clock, created_at_ms, display_timestamp, content_text,
          payload_json, content_hash, source, session_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        nodeId,
        roomKey,
        userAddr,
        userGmail,
        vaultId,
        nodeKind,
        role,
        JSON.stringify(validParents),
        nextClock,
        createdMs,
        displayTs,
        contentText,
        JSON.stringify(payloadObj),
        contentHash,
        source,
        sessionId,
        nowIso,
        nowIso
      ),
  ];

  for (const parentId of validParents) {
    stmts.push(
      db
        .prepare(
          'INSERT INTO chat_dag_edges (room_key, parent_id, child_id, edge_kind, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING'
        )
        .bind(roomKey, parentId, nodeId, edgeKind, nowIso)
    );
  }

  stmts.push(
    db
      .prepare(
        'UPDATE chat_dag_room_heads SET head_node_ids = ?, max_lamport_clock = ?, updated_at = ? WHERE room_key = ?'
      )
      .bind(JSON.stringify(nextHeads), nextClock, nowIso, roomKey),
    db
      .prepare(
        "INSERT INTO chat_ingest_queue (event_id, room_key, node_id, event_type, payload_json, status, available_at, created_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?) ON CONFLICT(event_id) DO NOTHING"
      )
      .bind(
        eventId,
        roomKey,
        nodeId,
        eventType,
        JSON.stringify({ lamportClock: nextClock, nodeKind }),
        nowIso,
        nowIso
      )
  );

  await db.batch(stmts);

  return {
    data: [{ node_id: nodeId, lamport_clock: nextClock, inserted: true, queued: true }],
    error: null,
  };
}

async function rpcClaimChatIngestJobs(db: D1Database, args: Json): Promise<DbQueryResponse> {
  const workerId = String(args.p_worker_id ?? '').trim() || 'indexer';
  const batchSize = Math.min(100, Math.max(1, Math.trunc(Number(args.p_batch_size ?? 20) || 20)));
  const leaseSeconds = Math.max(10, Math.trunc(Number(args.p_lease_seconds ?? 60) || 60));
  const nowIso = new Date().toISOString();
  const staleCutoffIso = new Date(Date.now() - leaseSeconds * 1000).toISOString();

  const res = await db
    .prepare(
      `UPDATE chat_ingest_queue
       SET status = 'processing',
           locked_by = ?,
           locked_at = ?,
           attempts = attempts + 1
       WHERE id IN (
         SELECT id FROM chat_ingest_queue
         WHERE (status = 'pending' AND available_at <= ?)
            OR (status = 'processing' AND locked_at IS NOT NULL AND locked_at < ?)
         ORDER BY available_at ASC, id ASC
         LIMIT ?
       )
       RETURNING id, event_id, room_key, node_id, event_type, payload_json, attempts, max_attempts`
    )
    .bind(workerId, nowIso, nowIso, staleCutoffIso, batchSize)
    .all<Record<string, unknown>>();

  const spec = APP_TABLES.chat_ingest_queue!;
  const rows = (res.results ?? []).map((r) => hydrateRow(spec, r));
  return { data: rows, error: null };
}

export async function handleAppDbRpc(env: Env, body: Json): Promise<DbQueryResponse> {
  const fn = String(body.fn ?? '').trim();
  const args =
    body.args && typeof body.args === 'object' && !Array.isArray(body.args)
      ? (body.args as Json)
      : {};
  const db = getAppDb(env);

  try {
    switch (fn) {
      case 'ingest_chat_dag_node':
        return await rpcIngestChatDagNode(db, args);
      case 'claim_chat_ingest_jobs':
        return await rpcClaimChatIngestJobs(db, args);
      default:
        throw new HttpError(400, `unknown rpc function: ${fn}`);
    }
  } catch (err) {
    if (err instanceof HttpError) throw err;
    return { data: null, error: mapD1Error(fn, err) };
  }
}
