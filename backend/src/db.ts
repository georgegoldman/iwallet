import { sb, must, ciEq, likeEscape, nowIso } from './supabase.js';
import {
  CETUS_GLOBAL_CONFIG_ID_ENV,
  CETUS_POOLS_ID_ENV,
  LAUNCHPAD_PACKAGE_ID_ENV,
  NFT_PROTOCOL_PACKAGE_ID_ENV,
  NFT_TRANSFER_POLICY_ID_ENV,
  SUI_EXPLORER_BASE_URL,
} from './utils/constants.js';

// =========================================================
// Supabase (Postgres) data layer.
// Tables are created by ../supabase/schema.sql. All helpers are async.
// =========================================================

type Row = Record<string, any>;

/** Upsert that mimics SQL `COALESCE(excluded.col, table.col)`: null/undefined never overwrite existing values. */
async function upsertKeepExisting(
  table: string,
  conflictColumn: string,
  row: Row,
  opts: { overwrite?: string[] } = {}
): Promise<void> {
  const overwrite = new Set([conflictColumn, ...(opts.overwrite || [])]);
  const existing = must(
    await sb.from(table).select('*').eq(conflictColumn, row[conflictColumn]).maybeSingle(),
    `${table} lookup`
  ) as Row | null;
  const merged: Row = {};
  for (const [k, v] of Object.entries(row)) {
    merged[k] = overwrite.has(k) ? v : (v ?? existing?.[k] ?? null);
  }
  must(await sb.from(table).upsert(merged, { onConflict: conflictColumn }), `${table} upsert`);
}

// Seed configured Sui protocol object IDs from `.env` (via `utils/constants.ts`) if not already saved
const DEFAULT_PROTOCOL_OBJECTS: Array<{ key: string; object_id: string; description: string }> = [
  ...(LAUNCHPAD_PACKAGE_ID_ENV
    ? [
        {
          key: 'launchpad_package_id',
          object_id: LAUNCHPAD_PACKAGE_ID_ENV,
          description:
            'Published memcoin_protocol Move Package ID (agent_policy, agent_tunnel, cetus_graduation)',
        },
      ]
    : []),
  ...(CETUS_GLOBAL_CONFIG_ID_ENV
    ? [
        {
          key: 'cetus_global_config_id',
          object_id: CETUS_GLOBAL_CONFIG_ID_ENV,
          description: 'Cetus CLMM GlobalConfig Shared Object ID',
        },
      ]
    : []),
  ...(CETUS_POOLS_ID_ENV
    ? [
        {
          key: 'cetus_pools_id',
          object_id: CETUS_POOLS_ID_ENV,
          description: 'Cetus CLMM Pools Factory Shared Object ID',
        },
      ]
    : []),
  ...(NFT_PROTOCOL_PACKAGE_ID_ENV
    ? [
        {
          key: 'nft_protocol_package_id',
          object_id: NFT_PROTOCOL_PACKAGE_ID_ENV,
          description:
            'Published nft_protocol Move Package ID (collection, royalty_rule, kiosk_lock_rule)',
        },
      ]
    : []),
  ...(NFT_TRANSFER_POLICY_ID_ENV
    ? [
        {
          key: 'nft_transfer_policy_id',
          object_id: NFT_TRANSFER_POLICY_ID_ENV,
          description: 'Shared TransferPolicy<IWalletNft>',
        },
      ]
    : []),
];

if (DEFAULT_PROTOCOL_OBJECTS.length > 0) {
  try {
    must(
      await sb
        .from('protocol_objects')
        .upsert(DEFAULT_PROTOCOL_OBJECTS, { onConflict: 'key', ignoreDuplicates: true }),
      'seed protocol_objects'
    );
  } catch (err) {
    console.warn('[db] Could not seed default protocol objects:', err instanceof Error ? err.message : err);
  }
}

// =========================================================
// PROTOCOL OBJECT HELPERS
// =========================================================

export async function getProtocolObjectId(key: string, fallback: string = ''): Promise<string> {
  try {
    const row = must(
      await sb.from('protocol_objects').select('object_id').eq('key', key).maybeSingle(),
      'getProtocolObjectId'
    ) as { object_id?: string } | null;
    return row?.object_id || fallback;
  } catch {
    return fallback;
  }
}

export async function saveProtocolObjectId(
  key: string,
  objectId: string,
  description: string = ''
): Promise<void> {
  const existing = must(
    await sb.from('protocol_objects').select('description').eq('key', key).maybeSingle(),
    'saveProtocolObjectId lookup'
  ) as { description?: string | null } | null;
  must(
    await sb.from('protocol_objects').upsert(
      {
        key,
        object_id: objectId,
        description: description !== '' ? description : (existing?.description ?? null),
        updated_at: nowIso(),
      },
      { onConflict: 'key' }
    ),
    'saveProtocolObjectId'
  );
}

const SENSITIVE_PROTOCOL_KEY = /secret|private|jwt|password|mnemonic|last_connected|active_iwallet/i;

export async function getAllProtocolObjects(): Promise<
  Array<{ key: string; object_id: string; description: string }>
> {
  const rows = (must(
    await sb
      .from('protocol_objects')
      .select('key, object_id, description')
      .order('key', { ascending: true }),
    'getAllProtocolObjects'
  ) || []) as Array<{ key: string; object_id: string; description: string }>;
  // This registry also holds secrets (e.g. the relayer's `agent_secret_key`) and legacy per-session keys.
  // Only public protocol IDs may ever be returned to API clients or the LLM.
  return rows.filter((r) => !SENSITIVE_PROTOCOL_KEY.test(r.key));
}

// =========================================================
// USER POLICY (AGENT SEAL) HELPERS
// =========================================================

export async function savePolicyToDb(
  userAddress: string,
  policyObjectId: string,
  maxExposureMist: string,
  txDigest: string
): Promise<void> {
  must(
    await sb.from('user_policies').insert({
      user_address: userAddress,
      policy_object_id: policyObjectId,
      max_exposure_mist: maxExposureMist,
      tx_digest: txDigest,
    }),
    'savePolicyToDb'
  );
}

export async function getLatestPolicyFromDb(userAddress?: string): Promise<string> {
  const cleanAddr = userAddress?.trim() || '';
  // Strictly refuse unscoped lookups so an empty/unbound caller address can NEVER read another user's policy
  if (!/^0x[0-9a-fA-F]{16,}$/.test(cleanAddr)) {
    return '';
  }
  const rows = must(
    await sb
      .from('user_policies')
      .select('policy_object_id')
      .ilike('user_address', likeEscape(cleanAddr))
      .order('id', { ascending: false })
      .limit(1),
    'getLatestPolicyFromDb'
  ) as Array<{ policy_object_id?: string }> | null;
  return rows?.[0]?.policy_object_id || '';
}

// =========================================================
// LAUNCHED TOKENS & TUNNEL OBJECT HELPERS
// =========================================================

export interface LaunchedTokenRecord {
  id: number;
  creator_address: string | null;
  token_symbol: string;
  token_name: string;
  coin_type: string;
  treasury_cap_id: string | null;
  tunnel_object_id: string | null;
  policy_object_id: string | null;
  graduation_vault_id: string | null;
  cetus_pool_id: string | null;
  position_nft_id: string | null;
  last_token_coin_id: string | null;
  status: string;
  publish_digest: string | null;
  tunnel_digest: string | null;
  created_at: string;
}

export async function saveLaunchedTokenToDb(params: {
  creatorAddress?: string;
  tokenSymbol: string;
  tokenName: string;
  coinType: string;
  treasuryCapId: string | null;
  tunnelObjectId: string | null;
  policyObjectId: string;
  publishDigest: string;
  tunnelDigest: string;
}): Promise<void> {
  must(
    await sb.from('launched_tokens').insert({
      creator_address: params.creatorAddress || null,
      token_symbol: params.tokenSymbol.toUpperCase(),
      token_name: params.tokenName,
      coin_type: params.coinType,
      treasury_cap_id: params.treasuryCapId,
      tunnel_object_id: params.tunnelObjectId,
      policy_object_id: params.policyObjectId,
      status: 'ACTIVE_TUNNEL',
      publish_digest: params.publishDigest,
      tunnel_digest: params.tunnelDigest,
    }),
    'saveLaunchedTokenToDb'
  );
}

export async function updateTokenLastBoughtCoin(
  tunnelObjectId: string,
  tokenCoinObjectId: string
): Promise<void> {
  must(
    await sb
      .from('launched_tokens')
      .update({ last_token_coin_id: tokenCoinObjectId })
      .eq('tunnel_object_id', tunnelObjectId),
    'updateTokenLastBoughtCoin'
  );
}

export async function updateTokenTunnelClosed(tunnelObjectId: string): Promise<void> {
  must(
    await sb
      .from('launched_tokens')
      .update({ status: 'CLOSED' })
      .eq('tunnel_object_id', tunnelObjectId),
    'updateTokenTunnelClosed'
  );
}

export async function updateTokenGraduationVault(params: {
  coinType: string;
  graduationVaultId: string | null;
  cetusPoolId?: string | null;
  positionNftId?: string | null;
}): Promise<void> {
  // COALESCE semantics: only overwrite columns for which a value was provided
  const patch: Row = { status: 'GRADUATED_VAULT' };
  if (params.graduationVaultId) patch.graduation_vault_id = params.graduationVaultId;
  if (params.cetusPoolId) patch.cetus_pool_id = params.cetusPoolId;
  if (params.positionNftId) patch.position_nft_id = params.positionNftId;
  must(
    await sb.from('launched_tokens').update(patch).eq('coin_type', params.coinType),
    'updateTokenGraduationVault'
  );
}

export async function updateTokenCetusLive(params: {
  coinType: string;
  cetusPoolId: string;
  positionNftId: string;
}): Promise<void> {
  must(
    await sb
      .from('launched_tokens')
      .update({
        cetus_pool_id: params.cetusPoolId,
        position_nft_id: params.positionNftId,
        status: 'CETUS_LIVE',
      })
      .eq('coin_type', params.coinType),
    'updateTokenCetusLive'
  );
}

async function latestToken(filters: {
  symbol?: string;
  creator?: string;
}): Promise<LaunchedTokenRecord | undefined> {
  let q = sb.from('launched_tokens').select('*');
  if (filters.symbol) q = q.ilike('token_symbol', likeEscape(filters.symbol));
  if (filters.creator) q = q.ilike('creator_address', likeEscape(filters.creator));
  const rows = must(await q.order('id', { ascending: false }).limit(1), 'getLatestLaunchedToken') as
    | LaunchedTokenRecord[]
    | null;
  return rows?.[0];
}

export async function getLatestLaunchedToken(
  symbol?: string,
  creatorAddress?: string
): Promise<LaunchedTokenRecord | undefined> {
  const cleanCreator = creatorAddress?.trim();
  const cleanSymbol = symbol?.trim();
  if (cleanSymbol) {
    if (cleanCreator) {
      const bySymbolAndCreator = await latestToken({ symbol: cleanSymbol, creator: cleanCreator });
      if (bySymbolAndCreator) return bySymbolAndCreator;
    }
    const bySymbol = await latestToken({ symbol: cleanSymbol });
    if (bySymbol) return bySymbol;
  }
  if (cleanCreator) return latestToken({ creator: cleanCreator });
  // Never fall back to an unscoped global latestToken({}) when neither symbol nor creatorAddress was provided
  return undefined;
}

/** True when `creatorAddress` launched the token identified by tunnel object id and/or coin type. */
export async function userLaunchedToken(
  creatorAddress: string,
  ref: { tunnelObjectId?: string | null; coinType?: string | null }
): Promise<boolean> {
  const clauses: string[] = [];
  if (ref.tunnelObjectId) clauses.push(`tunnel_object_id.eq."${ref.tunnelObjectId.replace(/["\\]/g, '')}"`);
  if (ref.coinType) clauses.push(`coin_type.eq."${ref.coinType.replace(/["\\]/g, '')}"`);
  if (!creatorAddress.trim() || !clauses.length) return false;
  const rows = must(
    await sb
      .from('launched_tokens')
      .select('id')
      .ilike('creator_address', likeEscape(creatorAddress.trim()))
      .or(clauses.join(','))
      .limit(1),
    'userLaunchedToken'
  ) as Array<{ id: number }> | null;
  return !!rows?.length;
}

export async function getAllLaunchedTokens(creatorAddress?: string): Promise<LaunchedTokenRecord[]> {
  const cleanCreator = creatorAddress?.trim();
  let q = sb.from('launched_tokens').select('*');
  if (cleanCreator) q = q.ilike('creator_address', likeEscape(cleanCreator));
  return (must(await q.order('id', { ascending: false }).limit(25), 'getAllLaunchedTokens') ||
    []) as LaunchedTokenRecord[];
}

// =========================================================
// BONDING CURVE TRADE HISTORY & TELEMETRY HELPERS
// =========================================================

export interface TokenTradeRecord {
  id: number;
  tunnel_object_id: string;
  token_symbol: string;
  side: 'SEED' | 'BUY' | 'SELL';
  sui_amount_mist: string;
  token_amount_raw: string;
  reserve_sui_mist: string;
  reserve_token_raw: string;
  price_sui: number;
  tx_digest: string | null;
  trader: string;
  created_at: string;
}

export async function recordTokenTrade(params: {
  tunnelObjectId: string;
  tokenSymbol: string;
  side: 'SEED' | 'BUY' | 'SELL';
  suiAmountMist: string | bigint;
  tokenAmountRaw: string | bigint;
  reserveSuiMist: string | bigint;
  reserveTokenRaw: string | bigint;
  txDigest?: string | null;
  trader?: string;
}): Promise<void> {
  const resSui = Number(params.reserveSuiMist) / 1_000_000_000;
  // Total supply is 1,000,000,000_000_000 raw units (1M tokens with 9 decimals or 1B tokens with 6 decimals)
  const resTokens = Math.max(1e-9, Number(params.reserveTokenRaw) / 1_000_000_000);
  const priceSui = resSui / resTokens;

  must(
    await sb.from('token_trades').insert({
      tunnel_object_id: params.tunnelObjectId,
      token_symbol: params.tokenSymbol.toUpperCase(),
      side: params.side,
      sui_amount_mist: String(params.suiAmountMist),
      token_amount_raw: String(params.tokenAmountRaw),
      reserve_sui_mist: String(params.reserveSuiMist),
      reserve_token_raw: String(params.reserveTokenRaw),
      price_sui: priceSui,
      tx_digest: params.txDigest || null,
      trader: params.trader || 'agent',
    }),
    'recordTokenTrade'
  );
}

export async function getTradesForTunnel(tunnelObjectId: string): Promise<TokenTradeRecord[]> {
  return (must(
    await sb
      .from('token_trades')
      .select('*')
      .eq('tunnel_object_id', tunnelObjectId)
      .order('id', { ascending: true })
      .limit(200),
    'getTradesForTunnel'
  ) || []) as TokenTradeRecord[];
}

export async function getRecentTrades(limit: number = 50): Promise<TokenTradeRecord[]> {
  return (must(
    await sb.from('token_trades').select('*').order('id', { ascending: false }).limit(limit),
    'getRecentTrades'
  ) || []) as TokenTradeRecord[];
}

// =========================================================
// AGENT ASSET TRANSFERS HISTORY (Send & Receive SUI / Custom Tokens)
// =========================================================

export interface AssetTransferRecord {
  id: number;
  direction: 'SEND' | 'RECEIVE';
  asset_symbol: string;
  coin_type: string;
  amount_formatted: string;
  amount_raw: string;
  sender_address: string;
  recipient_address: string;
  tx_digest: string | null;
  policy_object_id: string | null;
  created_at: string;
}

export async function recordAssetTransfer(params: {
  direction: 'SEND' | 'RECEIVE';
  assetSymbol: string;
  coinType: string;
  amountFormatted: string;
  amountRaw: string | bigint;
  senderAddress: string;
  recipientAddress: string;
  txDigest?: string | null;
  policyObjectId?: string | null;
}): Promise<void> {
  must(
    await sb.from('asset_transfers').insert({
      direction: params.direction,
      asset_symbol: params.assetSymbol.toUpperCase(),
      coin_type: params.coinType,
      amount_formatted: params.amountFormatted,
      amount_raw: String(params.amountRaw),
      sender_address: params.senderAddress,
      recipient_address: params.recipientAddress,
      tx_digest: params.txDigest || null,
      policy_object_id: params.policyObjectId || null,
    }),
    'recordAssetTransfer'
  );
}

/**
 * Idempotent variant of `recordAssetTransfer` deduplicated by
 * `(tx_digest, direction, asset_symbol, recipient_address)` so on-chain Move event
 * listeners and direct API callers never insert duplicate transfer ledger rows.
 */
export async function recordAssetTransferIfMissing(
  params: Parameters<typeof recordAssetTransfer>[0]
): Promise<boolean> {
  const digest = (params.txDigest || '').trim();
  if (digest) {
    const existing = await sb
      .from('asset_transfers')
      .select('id')
      .eq('tx_digest', digest)
      .eq('direction', params.direction)
      .eq('asset_symbol', params.assetSymbol.toUpperCase())
      .ilike('recipient_address', likeEscape(params.recipientAddress.trim()))
      .limit(1);
    if (!existing.error && Array.isArray(existing.data) && existing.data.length > 0) {
      return false;
    }
  }
  await recordAssetTransfer(params);
  return true;
}

export async function getRecentAssetTransfers(
  limit: number = 25,
  identityOrAddress?: string
): Promise<AssetTransferRecord[]> {
  const addr = identityOrAddress?.trim().toLowerCase() || '';
  // Strictly refuse unscoped transfer queries so empty caller addresses never leak foreign ledger rows
  if (!addr) {
    return [];
  }
  const q = sb
    .from('asset_transfers')
    .select('*')
    .or(
      [
        ciEq('sender_address', addr),
        ciEq('recipient_address', addr),
        ciEq('policy_object_id', addr),
      ].join(',')
    );
  return (must(await q.order('id', { ascending: false }).limit(limit), 'getRecentAssetTransfers') ||
    []) as AssetTransferRecord[];
}

// =========================================================
// UNIFIED PER-USER / PER-VAULT TRANSACTION LOG (`vault_transactions`)
// Chain is the single source of truth for balances; every confirmed tx
// across all protocols is logged here idempotently for fast lookup.
// =========================================================

export type VaultTransactionProtocol =
  | 'iwallet'
  | 'naira_linq'
  | 'pay_link'
  | 'payroll'
  | 'deepbook'
  | 'memcoin'
  | 'suins'
  | 'nft'
  | 'policy'
  | 'external';

export type VaultTransactionCategory =
  | 'send'
  | 'receive'
  | 'transfer'
  | 'swap'
  | 'trade'
  | 'launchpad'
  | 'nft'
  | 'policy'
  | 'identity'
  | 'account'
  | 'other';

export type VaultTransactionDirection = 'IN' | 'OUT' | 'SWAP' | 'SELF' | 'INFO';

export interface VaultTransactionRecord {
  id: number;
  tx_digest: string;
  identity_id: string;
  user_address: string | null;
  user_gmail: string | null;
  protocol: string;
  action: string;
  category: string;
  direction: string;
  status: string;
  asset_symbol: string | null;
  coin_type: string | null;
  amount_raw: string | null;
  amount_formatted: string | null;
  secondary_asset_symbol: string | null;
  secondary_coin_type: string | null;
  secondary_amount_raw: string | null;
  secondary_amount_formatted: string | null;
  counterparty_address: string | null;
  counterparty_handle: string | null;
  summary: string;
  suiscan_url: string | null;
  metadata_json: Record<string, any>;
  executed_at: string;
  created_at: string;
}

export interface RecordVaultTransactionInput {
  txDigest: string;
  identityId: string;
  userAddress?: string | null;
  userGmail?: string | null;
  protocol: VaultTransactionProtocol | string;
  action: string;
  category?: VaultTransactionCategory | string;
  direction?: VaultTransactionDirection | string;
  status?: 'SUCCESS' | 'FAILED' | string;
  assetSymbol?: string | null;
  coinType?: string | null;
  amountRaw?: string | bigint | number | null;
  amountFormatted?: string | null;
  secondaryAssetSymbol?: string | null;
  secondaryCoinType?: string | null;
  secondaryAmountRaw?: string | bigint | number | null;
  secondaryAmountFormatted?: string | null;
  counterpartyAddress?: string | null;
  counterpartyHandle?: string | null;
  summary?: string | null;
  suiscanUrl?: string | null;
  metadata?: Record<string, any> | null;
  executedAt?: string | null;
}

export interface ListVaultTransactionsFilter {
  identityId?: string | null;
  userAddress?: string | null;
  userGmail?: string | null;
  protocol?: string | null;
  action?: string | null;
  category?: string | null;
  assetSymbol?: string | null;
  digest?: string | null;
  limit?: number;
  offset?: number;
}

export function isMissingVaultTransactionsTableError(err: unknown): boolean {
  const msg = String((err as any)?.message || err || '').toLowerCase();
  const code = String((err as any)?.code || '').toUpperCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    (msg.includes('vault_transactions') &&
      (msg.includes('does not exist') ||
        msg.includes('could not find the table') ||
        msg.includes('schema cache')))
  );
}

export function normalizeVaultTransactionRow(
  input: RecordVaultTransactionInput
): Omit<VaultTransactionRecord, 'id' | 'created_at'> | null {
  const tx_digest = String(input.txDigest || '').trim();
  const identity_id = String(input.identityId || '').trim().toLowerCase();
  const action = String(input.action || '').trim().toLowerCase().slice(0, 64);
  if (!tx_digest || !identity_id || !action) {
    return null;
  }

  const protocol = String(input.protocol || 'iwallet').trim().toLowerCase().slice(0, 32) || 'iwallet';
  const category = String(input.category || 'other').trim().toLowerCase().slice(0, 32) || 'other';
  const direction = String(input.direction || 'SELF').trim().toUpperCase().slice(0, 16) || 'SELF';
  const status = String(input.status || 'SUCCESS').trim().toUpperCase().slice(0, 16) || 'SUCCESS';
  const user_address = input.userAddress ? String(input.userAddress).trim().toLowerCase() : null;
  const user_gmail = input.userGmail ? String(input.userGmail).trim().toLowerCase() : null;
  const asset_symbol = input.assetSymbol ? String(input.assetSymbol).trim().toUpperCase().slice(0, 32) : null;
  const coin_type = input.coinType ? String(input.coinType).trim() : null;
  const amount_raw =
    input.amountRaw !== undefined && input.amountRaw !== null && String(input.amountRaw).trim() !== ''
      ? String(input.amountRaw).trim()
      : null;
  const amount_formatted = input.amountFormatted ? String(input.amountFormatted).trim() : null;
  const secondary_asset_symbol = input.secondaryAssetSymbol
    ? String(input.secondaryAssetSymbol).trim().toUpperCase().slice(0, 32)
    : null;
  const secondary_coin_type = input.secondaryCoinType ? String(input.secondaryCoinType).trim() : null;
  const secondary_amount_raw =
    input.secondaryAmountRaw !== undefined &&
    input.secondaryAmountRaw !== null &&
    String(input.secondaryAmountRaw).trim() !== ''
      ? String(input.secondaryAmountRaw).trim()
      : null;
  const secondary_amount_formatted = input.secondaryAmountFormatted
    ? String(input.secondaryAmountFormatted).trim()
    : null;
  const counterparty_address = input.counterpartyAddress
    ? String(input.counterpartyAddress).trim().toLowerCase()
    : null;
  const counterparty_handle = input.counterpartyHandle
    ? String(input.counterpartyHandle).trim()
    : null;
  const summary =
    String(input.summary || `${protocol}:${action}`).trim().slice(0, 400) || `${protocol}:${action}`;
  const suiscan_url = input.suiscanUrl
    ? String(input.suiscanUrl).trim()
    : `${SUI_EXPLORER_BASE_URL}/tx/${tx_digest}`;
  const metadata_json =
    input.metadata && typeof input.metadata === 'object' && !Array.isArray(input.metadata)
      ? input.metadata
      : {};
  const executed_at =
    input.executedAt && !Number.isNaN(Date.parse(input.executedAt))
      ? new Date(input.executedAt).toISOString()
      : nowIso();

  return {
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
    secondary_asset_symbol,
    secondary_coin_type,
    secondary_amount_raw,
    secondary_amount_formatted,
    counterparty_address,
    counterparty_handle,
    summary,
    suiscan_url,
    metadata_json,
    executed_at,
  };
}

let vaultTransactionsSchemaMissingWarned = false;

/**
 * Idempotently logs any executed on-chain transaction into `vault_transactions`
 * deduplicated by `(tx_digest, identity_id, action)`. Strictly non-fatal so on-chain
 * settlement never fails if DB logging experiences a transient error or pending migration.
 */
export async function recordVaultTransaction(
  input: RecordVaultTransactionInput,
  deps?: {
    upsertFn?: (row: Omit<VaultTransactionRecord, 'id' | 'created_at'>) => Promise<{ error?: any }>;
  }
): Promise<boolean> {
  const row = normalizeVaultTransactionRow(input);
  if (!row) return false;

  try {
    const res = deps?.upsertFn
      ? await deps.upsertFn(row)
      : await sb
          .from('vault_transactions')
          .upsert(row, { onConflict: 'tx_digest,identity_id,action' });
    if (res?.error) {
      if (isMissingVaultTransactionsTableError(res.error)) {
        if (!vaultTransactionsSchemaMissingWarned) {
          vaultTransactionsSchemaMissingWarned = true;
          console.warn(
            '[DB] vault_transactions table not found yet (run backend/supabase/migrations/20261130_vault_transactions_log.sql); falling back to asset_transfers.'
          );
        }
        return false;
      }
      console.warn('[DB] recordVaultTransaction warning:', res.error.message || res.error);
      return false;
    }
    return true;
  } catch (err) {
    if (!isMissingVaultTransactionsTableError(err)) {
      console.warn(
        '[DB] recordVaultTransaction warning:',
        err instanceof Error ? err.message : String(err)
      );
    }
    return false;
  }
}

export function mapAssetTransferToVaultTransaction(
  t: AssetTransferRecord
): VaultTransactionRecord {
  const isSend = String(t.direction || '').toUpperCase() === 'SEND';
  const identityId = (t.policy_object_id || (isSend ? t.sender_address : t.recipient_address) || '')
    .trim()
    .toLowerCase();
  const counterparty = (isSend ? t.recipient_address : t.sender_address) || null;
  const digest = t.tx_digest || '';
  return {
    id: t.id,
    tx_digest: digest,
    identity_id: identityId,
    user_address: null,
    user_gmail: null,
    protocol: 'iwallet',
    action: isSend ? 'send' : 'receive',
    category: isSend ? 'send' : 'receive',
    direction: isSend ? 'OUT' : 'IN',
    status: 'SUCCESS',
    asset_symbol: t.asset_symbol || null,
    coin_type: t.coin_type || null,
    amount_raw: t.amount_raw || null,
    amount_formatted: t.amount_formatted || null,
    secondary_asset_symbol: null,
    secondary_coin_type: null,
    secondary_amount_raw: null,
    secondary_amount_formatted: null,
    counterparty_address: counterparty ? counterparty.toLowerCase() : null,
    counterparty_handle: null,
    summary: isSend
      ? `Sent ${t.amount_formatted}${counterparty ? ` to ${counterparty}` : ''}`
      : `Received ${t.amount_formatted}${counterparty ? ` from ${counterparty}` : ''}`,
    suiscan_url: digest ? `${SUI_EXPLORER_BASE_URL}/tx/${digest}` : null,
    metadata_json: { source: 'asset_transfers_fallback' },
    executed_at: t.created_at,
    created_at: t.created_at,
  };
}

/**
 * Queries the authenticated user's indexed transaction log from `vault_transactions`
 * (strictly refusing unscoped lookups so foreign rows can never leak). Falls back
 * transparently to `asset_transfers` if the migration has not been applied yet.
 */
export async function listVaultTransactionsFromDb(
  filter: ListVaultTransactionsFilter
): Promise<{
  transactions: VaultTransactionRecord[];
  source: 'vault_transactions' | 'asset_transfers_fallback';
}> {
  const cleanIdentity = (filter.identityId || '').trim().toLowerCase();
  const cleanUserAddr = (filter.userAddress || '').trim().toLowerCase();
  const cleanGmail = (filter.userGmail || '').trim().toLowerCase();

  // Strict multi-tenant isolation: never execute an unscoped query
  if (!cleanIdentity && !cleanUserAddr && !cleanGmail) {
    return { transactions: [], source: 'vault_transactions' };
  }

  const limit = Math.min(200, Math.max(1, Number(filter.limit) || 50));
  const offset = Math.max(0, Number(filter.offset) || 0);

  const scopeClauses: string[] = [];
  if (cleanIdentity) scopeClauses.push(ciEq('identity_id', cleanIdentity));
  if (cleanUserAddr) scopeClauses.push(ciEq('user_address', cleanUserAddr));
  if (cleanGmail) scopeClauses.push(ciEq('user_gmail', cleanGmail));

  let q = sb.from('vault_transactions').select('*').or(scopeClauses.join(','));

  if (filter.protocol && filter.protocol.trim()) {
    q = q.ilike('protocol', likeEscape(filter.protocol.trim().toLowerCase()));
  }
  if (filter.action && filter.action.trim()) {
    q = q.ilike('action', `%${likeEscape(filter.action.trim().toLowerCase())}%`);
  }
  if (filter.category && filter.category.trim()) {
    q = q.ilike('category', likeEscape(filter.category.trim().toLowerCase()));
  }
  if (filter.assetSymbol && filter.assetSymbol.trim()) {
    const sym = likeEscape(filter.assetSymbol.trim().toUpperCase());
    q = q.or(`asset_symbol.ilike.${sym},secondary_asset_symbol.ilike.${sym}`);
  }
  if (filter.digest && filter.digest.trim()) {
    q = q.eq('tx_digest', filter.digest.trim());
  }

  const res = await q
    .order('executed_at', { ascending: false })
    .order('id', { ascending: false })
    .range(offset, offset + limit - 1);

  if (res.error) {
    if (isMissingVaultTransactionsTableError(res.error)) {
      const lookupKey = cleanIdentity || cleanUserAddr;
      if (!lookupKey) {
        return { transactions: [], source: 'asset_transfers_fallback' };
      }
      const fallbackRows = (await getRecentAssetTransfers(limit + offset, lookupKey).catch(
        () => []
      ))
        .map(mapAssetTransferToVaultTransaction)
        .filter((r) => {
          if (filter.digest && r.tx_digest !== filter.digest.trim()) return false;
          if (
            filter.assetSymbol &&
            (r.asset_symbol || '').toUpperCase() !== filter.assetSymbol.trim().toUpperCase()
          ) {
            return false;
          }
          if (
            filter.category &&
            r.category.toLowerCase() !== filter.category.trim().toLowerCase()
          ) {
            return false;
          }
          if (
            filter.action &&
            !r.action.toLowerCase().includes(filter.action.trim().toLowerCase())
          ) {
            return false;
          }
          return true;
        })
        .slice(offset, offset + limit);
      return { transactions: fallbackRows, source: 'asset_transfers_fallback' };
    }
    throw new Error(`listVaultTransactionsFromDb failed: ${res.error.message}`);
  }

  return {
    transactions: (res.data || []) as VaultTransactionRecord[],
    source: 'vault_transactions',
  };
}

export async function getVaultTransactionByDigest(
  digest: string,
  scope: { identityId?: string | null; userAddress?: string | null; userGmail?: string | null }
): Promise<VaultTransactionRecord | null> {
  const cleanDigest = String(digest || '').trim();
  if (!cleanDigest) return null;
  const { transactions } = await listVaultTransactionsFromDb({
    ...scope,
    digest: cleanDigest,
    limit: 1,
  });
  return transactions[0] || null;
}

/**
 * Batch-resolves authoritative execution timestamps (epoch ms) for a list of Sui
 * transaction digests across `vault_transactions` and `asset_transfers`.
 */
export async function getTransactionTimestampsByDigests(
  digests: ReadonlyArray<string>
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  const unique = Array.from(
    new Set(digests.map((d) => String(d || '').trim()).filter(Boolean))
  ).slice(0, 200);
  if (unique.length === 0) return result;

  const [vaultRes, transferRes] = await Promise.all([
    sb
      .from('vault_transactions')
      .select('tx_digest, executed_at, created_at')
      .in('tx_digest', unique),
    sb
      .from('asset_transfers')
      .select('tx_digest, created_at')
      .in('tx_digest', unique),
  ]);

  if (!vaultRes.error && Array.isArray(vaultRes.data)) {
    for (const row of vaultRes.data) {
      const digest = String((row as any)?.tx_digest || '').trim();
      const rawIso = (row as any)?.executed_at || (row as any)?.created_at;
      const ms = rawIso ? Date.parse(String(rawIso)) : NaN;
      if (digest && Number.isFinite(ms) && ms > 0) {
        const prev = result.get(digest);
        result.set(digest, prev !== undefined ? Math.min(prev, ms) : ms);
      }
    }
  } else if (vaultRes.error && !isMissingVaultTransactionsTableError(vaultRes.error)) {
    console.warn('[db] vault_transactions digest lookup warning:', vaultRes.error.message);
  }

  if (!transferRes.error && Array.isArray(transferRes.data)) {
    for (const row of transferRes.data) {
      const digest = String((row as any)?.tx_digest || '').trim();
      const rawIso = (row as any)?.created_at;
      const ms = rawIso ? Date.parse(String(rawIso)) : NaN;
      if (digest && Number.isFinite(ms) && ms > 0 && !result.has(digest)) {
        result.set(digest, ms);
      }
    }
  }

  return result;
}

// =========================================================
// PER-USER / PER-BOT UNIQUE iWALLET IIdentityV2 ACCOUNTS REGISTRY
// =========================================================

export interface IWalletUserAgentRecord {
  id: number;
  user_address: string;
  agent_name: string;
  identity_id: string;
  identity_hash_hex: string;
  identity_hash_dec?: string | null;
  identity_hash_le?: string | null;
  budget_cap_mist: string;
  suins_name: string | null;
  authorized_gmail: string | null;
  agent_call_name?: string | null;
  agent_pronunciation?: string | null;
  sealed_credentials_json?: string | null;
  kdf_salt?: string | null;
  encrypted_zk_secret_json?: string | null;
  encrypted_salt_json?: string | null;
  encrypted_w_json?: string | null;
  allow_recipients_json?: string | null;
  expiration_ms?: number | null;
  tx_digest: string | null;
  created_at: string;
}

const LATEST_AGENT_CACHE_TTL_MS = 15_000;
const MAX_LATEST_AGENT_CACHE_KEYS = 8_000;
const MAX_AGENTS_LIST_CACHE_KEYS = 4_000;
const latestAgentCache = new Map<
  string,
  { value: IWalletUserAgentRecord | undefined; expiresAt: number }
>();
const latestAgentInFlight = new Map<string, Promise<IWalletUserAgentRecord | undefined>>();
const agentsListCache = new Map<
  string,
  { value: IWalletUserAgentRecord[]; expiresAt: number }
>();
const agentsListInFlight = new Map<string, Promise<IWalletUserAgentRecord[]>>();

function pruneBoundedExpiryCache<T extends { expiresAt: number }>(
  cache: Map<string, T>,
  maxKeys: number
): void {
  if (cache.size <= maxKeys) return;
  const now = Date.now();
  for (const [k, entry] of cache) {
    if (entry.expiresAt <= now) cache.delete(k);
  }
  if (cache.size > maxKeys) {
    const excess = cache.size - maxKeys;
    let removed = 0;
    for (const k of cache.keys()) {
      cache.delete(k);
      removed += 1;
      if (removed >= excess) break;
    }
  }
}

function isLatestAgentCacheEnabled(): boolean {
  return (
    !process.env.NODE_TEST_CONTEXT &&
    !process.argv.some((a) => a === '--test' || a.endsWith('.spec.ts') || a.endsWith('.test.ts'))
  );
}

export function invalidateLatestIWalletAgentCache(keys?: Array<string | null | undefined>): void {
  if (!keys || keys.length === 0) {
    latestAgentCache.clear();
    agentsListCache.clear();
    return;
  }
  const normalized = new Set(keys.map((k) => (k || '').trim().toLowerCase()).filter(Boolean));
  for (const [k, entry] of latestAgentCache.entries()) {
    const val = entry.value;
    if (
      normalized.has(k) ||
      (val?.user_address && normalized.has(val.user_address.toLowerCase())) ||
      (val?.identity_id && normalized.has(val.identity_id.toLowerCase())) ||
      (val?.authorized_gmail && normalized.has(val.authorized_gmail.toLowerCase())) ||
      (val?.suins_name && normalized.has(val.suins_name.toLowerCase()))
    ) {
      latestAgentCache.delete(k);
    }
  }
  for (const [k, entry] of agentsListCache.entries()) {
    if (
      normalized.has(k) ||
      entry.value.some(
        (val) =>
          (val?.user_address && normalized.has(val.user_address.toLowerCase())) ||
          (val?.identity_id && normalized.has(val.identity_id.toLowerCase())) ||
          (val?.authorized_gmail && normalized.has(val.authorized_gmail.toLowerCase())) ||
          (val?.suins_name && normalized.has(val.suins_name.toLowerCase()))
      )
    ) {
      agentsListCache.delete(k);
    }
  }
}

export async function saveIWalletUserAgentToDb(params: {
  userAddress: string;
  agentName: string;
  identityId: string;
  identityHashHex: string;
  identityHashDec?: string | null;
  identityHashLe?: string | null;
  budgetCapMist?: string;
  suinsName?: string | null;
  authorizedGmail?: string | null;
  agentCallName?: string | null;
  agentPronunciation?: string | null;
  sealedCredentialsJson?: string | null;
  kdfSalt?: string | null;
  encryptedZkSecretJson?: string | null;
  encryptedSaltJson?: string | null;
  encryptedWJson?: string | null;
  allowRecipientsJson?: string | null;
  expirationMs?: number | null;
  txDigest?: string | null;
}): Promise<void> {
  const overwrite = ['user_address', 'identity_id', 'identity_hash_hex', 'budget_cap_mist'];
  if (params.suinsName !== undefined) overwrite.push('suins_name');
  if (params.authorizedGmail !== undefined) overwrite.push('authorized_gmail');
  if (params.agentCallName !== undefined) overwrite.push('agent_call_name');
  if (params.agentPronunciation !== undefined) overwrite.push('agent_pronunciation');
  if (params.sealedCredentialsJson !== undefined) overwrite.push('sealed_credentials_json');
  if (params.txDigest !== undefined) overwrite.push('tx_digest');

  await upsertKeepExisting(
    'iwallet_user_agents',
    'agent_name',
    {
      user_address: params.userAddress.trim().toLowerCase(),
      agent_name: params.agentName.trim(),
      identity_id: params.identityId.trim(),
      identity_hash_hex: params.identityHashHex.trim(),
      identity_hash_dec: params.identityHashDec ? String(params.identityHashDec).trim() : null,
      identity_hash_le: params.identityHashLe ? params.identityHashLe.trim() : null,
      budget_cap_mist: params.budgetCapMist || '500000000',
      suins_name: params.suinsName ? params.suinsName.trim().toLowerCase() : null,
      authorized_gmail: params.authorizedGmail ? params.authorizedGmail.trim().toLowerCase() : null,
      agent_call_name: params.agentCallName ? params.agentCallName.trim() : null,
      agent_pronunciation: params.agentPronunciation ? params.agentPronunciation.trim() : null,
      sealed_credentials_json: params.sealedCredentialsJson || null,
      kdf_salt: params.kdfSalt || null,
      encrypted_zk_secret_json: params.encryptedZkSecretJson || null,
      encrypted_salt_json: params.encryptedSaltJson || null,
      encrypted_w_json: params.encryptedWJson || null,
      allow_recipients_json: params.allowRecipientsJson || null,
      expiration_ms: params.expirationMs ?? null,
      tx_digest: params.txDigest || null,
    },
    { overwrite }
  );
  invalidateLatestIWalletAgentCache([
    params.userAddress,
    params.identityId,
    params.authorizedGmail,
    params.suinsName,
  ]);
}

export async function getIWalletAgentsForUser(userOrGmail: string): Promise<IWalletUserAgentRecord[]> {
  if (!userOrGmail || !userOrGmail.trim()) return [];
  const q = userOrGmail.trim().toLowerCase();
  const useCache = isLatestAgentCacheEnabled();
  if (useCache) {
    const cached = agentsListCache.get(q);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
    const inflight = agentsListInFlight.get(q);
    if (inflight) return inflight;
  }

  const work = (async (): Promise<IWalletUserAgentRecord[]> => {
    const rows = (must(
      await sb
        .from('iwallet_user_agents')
        .select('*')
        .or(['user_address', 'identity_id', 'authorized_gmail'].map((c) => ciEq(c, q)).join(','))
        .order('id', { ascending: false }),
      'getIWalletAgentsForUser'
    ) || []) as IWalletUserAgentRecord[];
    if (useCache) {
      pruneBoundedExpiryCache(agentsListCache, MAX_AGENTS_LIST_CACHE_KEYS);
      agentsListCache.set(q, { value: rows, expiresAt: Date.now() + LATEST_AGENT_CACHE_TTL_MS });
    }
    return rows;
  })();

  if (!useCache) return work;
  agentsListInFlight.set(q, work);
  try {
    return await work;
  } finally {
    if (agentsListInFlight.get(q) === work) {
      agentsListInFlight.delete(q);
    }
  }
}

export async function getLatestIWalletAgentForUser(
  userOrGmail: string
): Promise<IWalletUserAgentRecord | undefined> {
  if (!userOrGmail || !userOrGmail.trim()) return undefined;
  const q = userOrGmail.trim().toLowerCase();
  if (isLatestAgentCacheEnabled()) {
    const cached = latestAgentCache.get(q);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
    const inflight = latestAgentInFlight.get(q);
    if (inflight) return inflight;
  }

  const work = (async () => {
    const rows = must(
      await sb
        .from('iwallet_user_agents')
        .select('*')
        .or(['user_address', 'identity_id', 'authorized_gmail'].map((c) => ciEq(c, q)).join(','))
        .order('id', { ascending: false })
        .limit(1),
      'getLatestIWalletAgentForUser'
    ) as IWalletUserAgentRecord[] | null;
    const hit = rows?.[0];
    if (isLatestAgentCacheEnabled()) {
      pruneBoundedExpiryCache(latestAgentCache, MAX_LATEST_AGENT_CACHE_KEYS);
      const entry = { value: hit, expiresAt: Date.now() + LATEST_AGENT_CACHE_TTL_MS };
      latestAgentCache.set(q, entry);
      if (hit?.user_address) latestAgentCache.set(hit.user_address.toLowerCase(), entry);
      if (hit?.identity_id) latestAgentCache.set(hit.identity_id.toLowerCase(), entry);
      if (hit?.authorized_gmail) latestAgentCache.set(hit.authorized_gmail.toLowerCase(), entry);
    }
    return hit;
  })();

  if (!isLatestAgentCacheEnabled()) return work;
  latestAgentInFlight.set(q, work);
  try {
    return await work;
  } finally {
    if (latestAgentInFlight.get(q) === work) {
      latestAgentInFlight.delete(q);
    }
  }
}

export async function getIWalletAgentByNameOrId(
  nameOrId: string
): Promise<IWalletUserAgentRecord | undefined> {
  if (!nameOrId || !nameOrId.trim()) return undefined;
  const q = nameOrId.trim();
  const rows = must(
    await sb
      .from('iwallet_user_agents')
      .select('*')
      .or(
        ['agent_name', 'identity_id', 'suins_name', 'user_address', 'authorized_gmail']
          .map((c) => ciEq(c, q))
          .join(',')
      )
      .order('id', { ascending: false })
      .limit(1),
    'getIWalletAgentByNameOrId'
  ) as IWalletUserAgentRecord[] | null;
  return rows?.[0];
}

export async function getAllIWalletUserAgents(): Promise<IWalletUserAgentRecord[]> {
  return (must(
    await sb.from('iwallet_user_agents').select('*').order('id', { ascending: false }).limit(100),
    'getAllIWalletUserAgents'
  ) || []) as IWalletUserAgentRecord[];
}

export interface ActiveVaultIdentityDescriptor {
  identityId: string;
  userAddress: string | null;
  agentName: string | null;
  suinsName: string | null;
  authorizedGmail: string | null;
}

/**
 * Paginates `iwallet_user_agents` and `user_records` without a 100-row cap to return all
 * known on-chain `IIdentityV2` vault IDs and their owner metadata for background monitoring.
 */
export async function listAllActiveVaultIdentities(): Promise<ActiveVaultIdentityDescriptor[]> {
  const byId = new Map<string, ActiveVaultIdentityDescriptor>();
  const pageSize = 500;

  for (let page = 0; page < 20; page++) {
    const from = page * pageSize;
    const to = from + pageSize - 1;
    const res = await sb
      .from('iwallet_user_agents')
      .select('identity_id, user_address, agent_name, suins_name, authorized_gmail')
      .order('id', { ascending: false })
      .range(from, to);
    if (res.error || !Array.isArray(res.data) || res.data.length === 0) break;
    for (const row of res.data as Array<Record<string, any>>) {
      const id = String(row.identity_id || '').trim();
      if (!/^0x[0-9a-fA-F]{16,}$/.test(id)) continue;
      const key = id.toLowerCase();
      const prev = byId.get(key);
      byId.set(key, {
        identityId: prev?.identityId || id,
        userAddress: prev?.userAddress || (row.user_address ? String(row.user_address).trim().toLowerCase() : null),
        agentName: prev?.agentName || (row.agent_name ? String(row.agent_name).trim() : null),
        suinsName: prev?.suinsName || (row.suins_name ? String(row.suins_name).trim().toLowerCase() : null),
        authorizedGmail:
          prev?.authorizedGmail ||
          (row.authorized_gmail ? String(row.authorized_gmail).trim().toLowerCase() : null),
      });
    }
    if (res.data.length < pageSize) break;
  }

  for (let page = 0; page < 20; page++) {
    const from = page * pageSize;
    const to = from + pageSize - 1;
    const res = await sb
      .from('user_records')
      .select('user_address, gmail_email, iwallet_agent_name, iwallet_identity_id, iwallet_suins_name')
      .not('iwallet_identity_id', 'is', null)
      .range(from, to);
    if (res.error || !Array.isArray(res.data) || res.data.length === 0) break;
    for (const row of res.data as Array<Record<string, any>>) {
      const id = String(row.iwallet_identity_id || '').trim();
      if (!/^0x[0-9a-fA-F]{16,}$/.test(id)) continue;
      const key = id.toLowerCase();
      const prev = byId.get(key);
      byId.set(key, {
        identityId: prev?.identityId || id,
        userAddress: prev?.userAddress || (row.user_address ? String(row.user_address).trim().toLowerCase() : null),
        agentName: prev?.agentName || (row.iwallet_agent_name ? String(row.iwallet_agent_name).trim() : null),
        suinsName:
          prev?.suinsName || (row.iwallet_suins_name ? String(row.iwallet_suins_name).trim().toLowerCase() : null),
        authorizedGmail:
          prev?.authorizedGmail || (row.gmail_email ? String(row.gmail_email).trim().toLowerCase() : null),
      });
    }
    if (res.data.length < pageSize) break;
  }

  return Array.from(byId.values());
}

export async function deleteProtocolObjectKeys(keys: string[]): Promise<void> {
  const clean = keys.map((k) => k.trim()).filter(Boolean);
  if (clean.length === 0) return;
  must(await sb.from('protocol_objects').delete().in('key', clean), 'deleteProtocolObjectKeys');
}

export async function updateIWalletAgentUsernameInDb(params: {
  identityId: string;
  suinsName: string | null;
  agentCallName: string | null;
  agentPronunciation: string | null;
  txDigest?: string | null;
}): Promise<void> {
  const idClean = params.identityId.trim().toLowerCase();
  if (!idClean) return;
  const patch: Record<string, any> = {
    suins_name: params.suinsName ? params.suinsName.trim().toLowerCase() : null,
    agent_call_name: params.agentCallName ? params.agentCallName.trim() : null,
    agent_pronunciation: params.agentPronunciation ? params.agentPronunciation.trim() : null,
  };
  if (params.txDigest !== undefined) {
    patch.tx_digest = params.txDigest;
  }
  must(
    await sb.from('iwallet_user_agents').update(patch).ilike('identity_id', likeEscape(idClean)),
    'updateIWalletAgentUsernameInDb'
  );
  invalidateLatestIWalletAgentCache([idClean, params.suinsName]);
}

export async function updateIWalletAgentBudgetInDb(params: {
  identityId: string;
  budgetCapMist: string;
}): Promise<void> {
  const idClean = params.identityId.trim().toLowerCase();
  if (!idClean) return;
  must(
    await sb
      .from('iwallet_user_agents')
      .update({ budget_cap_mist: String(params.budgetCapMist) })
      .ilike('identity_id', likeEscape(idClean)),
    'updateIWalletAgentBudgetInDb'
  );
  invalidateLatestIWalletAgentCache([idClean]);
}

export async function updateIWalletAgentIdentityHashInDb(params: {
  identityId: string;
  identityHashHex: string;
  identityHashDec: string;
  identityHashLe: string;
  txDigest?: string | null;
}): Promise<void> {
  const idClean = params.identityId.trim().toLowerCase();
  if (!idClean) return;
  const patch: Record<string, any> = {
    identity_hash_hex: params.identityHashHex.trim().toLowerCase(),
    identity_hash_dec: String(params.identityHashDec).trim(),
    identity_hash_le: params.identityHashLe.replace(/^0x/i, '').trim().toLowerCase(),
    sealed_credentials_json: null,
  };
  if (params.txDigest !== undefined) {
    patch.tx_digest = params.txDigest;
  }
  must(
    await sb
      .from('iwallet_user_agents')
      .update(patch)
      .ilike('identity_id', likeEscape(idClean)),
    'updateIWalletAgentIdentityHashInDb'
  );
  invalidateLatestIWalletAgentCache([idClean]);
}

export async function unlinkDeletedIWalletAgentInDb(params: {
  identityId: string;
  userAddress?: string;
}): Promise<void> {
  const idClean = params.identityId.trim().toLowerCase();
  if (idClean) {
    must(
      await sb.from('iwallet_user_agents').delete().ilike('identity_id', likeEscape(idClean)),
      'unlinkDeletedIWalletAgentInDb iwallet_user_agents'
    );
    must(
      await sb.from('user_policies').delete().ilike('policy_object_id', likeEscape(idClean)),
      'unlinkDeletedIWalletAgentInDb user_policies by policy'
    );
    // Strictly purge all SQL facts & semantic vector memories glued to this deleted Agent vault
    // (routes to Supabase or the Cloudflare memory-worker per MEMORY_STORE_BACKEND).
    // (dynamic import: memory.scope.ts already imports this module, so a static import would be circular)
    await import('./memory/memory.store.js')
      .then((m) => m.purgeAgentMemoriesInDb({ agentIdentityId: idClean }))
      .then(() => {}, () => {});
  }
  if (params.userAddress && params.userAddress.trim()) {
    const addr = params.userAddress.trim().toLowerCase();
    must(
      await sb.from('user_policies').delete().ilike('user_address', likeEscape(addr)),
      'unlinkDeletedIWalletAgentInDb user_policies by user'
    );
  }
  invalidateLatestIWalletAgentCache([idClean, params.userAddress]);
}

// =========================================================
// NFT STUDIO, KIOSK, COLLECTIONS & PLATFORM MARKETPLACE
// =========================================================

export type NftCustodyState =
  | 'WALLET'
  | 'KIOSK_PLACED'
  | 'KIOSK_LOCKED'
  | 'LISTED'
  | 'EXCLUSIVE_LISTED'
  | 'BURNED';

export interface UserKioskRecord {
  identity_id: string;
  owner_address: string;
  user_gmail: string | null;
  kiosk_id: string;
  kiosk_cap_id: string;
  tx_digest: string | null;
  created_at: string;
  updated_at: string;
}

export interface NftCollectionRecord {
  collection_id: string;
  admin_cap_id: string;
  package_id: string;
  nft_type: string;
  transfer_policy_id: string;
  creator_identity_id: string;
  creator_address: string;
  creator_gmail: string | null;
  name: string;
  symbol: string;
  description: string;
  image_url: string;
  banner_url: string;
  max_supply: number;
  minted_count: number;
  mint_price_mist: string;
  royalty_bps: number;
  lock_in_kiosk_default: boolean;
  mutable_metadata: boolean;
  mint_paused: boolean;
  template_kind?: string;
  deployment_mode?: string;
  module_name?: string;
  struct_name?: string;
  publisher_id?: string | null;
  policy_cap_id?: string | null;
  upgrade_cap_id?: string | null;
  transferable?: boolean;
  contract_manifest_json?: Record<string, any>;
  tx_digest: string | null;
  created_at: string;
  updated_at: string;
}

export interface NftAccessoryMeta {
  slot: string;
  name: string;
  imageUrl?: string;
  bonus?: string;
  attachedAt?: string;
}

export interface PlatformNftRecord {
  nft_id: string;
  collection_id: string | null;
  nft_type: string;
  owner_identity_id: string;
  owner_address: string;
  owner_gmail: string | null;
  kiosk_id: string | null;
  custody_state: NftCustodyState;
  name: string;
  description: string;
  image_url: string;
  project_url: string;
  tier: string;
  edition: number;
  attributes_json: Record<string, string>;
  accessories_json: NftAccessoryMeta[];
  metadata_frozen: boolean;
  template_kind?: string;
  custom_state_json?: Record<string, any>;
  listed_price_mist: string | null;
  purchase_cap_id: string | null;
  reserved_buyer_address: string | null;
  last_tx_digest: string | null;
  created_at: string;
  updated_at: string;
}

export interface NftMarketplaceActivityRecord {
  id: number;
  event_kind: string;
  nft_id: string | null;
  collection_id: string | null;
  kiosk_id: string | null;
  actor_identity_id: string;
  counterparty_identity_id: string | null;
  price_mist: string | null;
  royalty_mist: string | null;
  summary: string;
  tx_digest: string | null;
  metadata_json: Record<string, any>;
  created_at: string;
}

export const NFT_STUDIO_FALLBACK_USER_KEY = '__iwallet_nft_studio_store__';

export interface NftStudioFallbackStoreData {
  kiosks: UserKioskRecord[];
  collections: NftCollectionRecord[];
  nfts: PlatformNftRecord[];
  activity: NftMarketplaceActivityRecord[];
}

export function isMissingSupabaseTableError(err: unknown): boolean {
  const code =
    err && typeof err === 'object' && 'code' in err ? String((err as any).code || '') : '';
  const msg =
    err instanceof Error
      ? err.message
      : err && typeof err === 'object' && 'message' in err
        ? String((err as any).message || '')
        : String(err || '');
  return (
    /^(?:PGRST205|42P01)$/i.test(code.trim()) ||
    /PGRST205/i.test(msg) ||
    /Could not find the table\s+'[^']+'\s+in the schema cache/i.test(msg) ||
    /relation\s+"[^"]+"\s+does not exist/i.test(msg)
  );
}

const strEqCi = (a?: string | null, b?: string | null): boolean =>
  String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

let loggedNftFallbackWarning = false;
function logMissingTableFallbackOnce(context: string): void {
  if (loggedNftFallbackWarning) return;
  loggedNftFallbackWarning = true;
  console.warn(
    `[db] NFT Supabase tables not migrated yet (${context}) — using durable user_records fallback until SQL migrations are applied.`
  );
}

let fallbackStoreMutex: Promise<unknown> = Promise.resolve();
function withFallbackStoreLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = fallbackStoreMutex.then(fn, fn);
  fallbackStoreMutex = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

async function readNftFallbackStore(): Promise<{
  prefsObj: Record<string, any>;
  store: NftStudioFallbackStoreData;
}> {
  const { data } = await sb
    .from('user_records')
    .select('preferences_json')
    .eq('user_address', NFT_STUDIO_FALLBACK_USER_KEY)
    .maybeSingle();

  let prefsObj: Record<string, any> = {};
  if (data?.preferences_json) {
    try {
      const parsed =
        typeof data.preferences_json === 'string'
          ? JSON.parse(data.preferences_json)
          : data.preferences_json;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        prefsObj = parsed;
      }
    } catch {
      prefsObj = {};
    }
  }
  const raw = prefsObj.nftStudioFallback || {};
  return {
    prefsObj,
    store: {
      kiosks: Array.isArray(raw.kiosks) ? raw.kiosks : [],
      collections: Array.isArray(raw.collections) ? raw.collections : [],
      nfts: Array.isArray(raw.nfts) ? raw.nfts : [],
      activity: Array.isArray(raw.activity) ? raw.activity : [],
    },
  };
}

async function writeNftFallbackStore(
  prefsObj: Record<string, any>,
  store: NftStudioFallbackStoreData
): Promise<void> {
  const nextPrefs = {
    ...prefsObj,
    nftStudioFallback: store,
  };
  const { error } = await sb.from('user_records').upsert(
    {
      user_address: NFT_STUDIO_FALLBACK_USER_KEY,
      preferences_json: JSON.stringify(nextPrefs),
      updated_at: nowIso(),
    },
    { onConflict: 'user_address' }
  );
  if (error) {
    throw new Error(`writeNftFallbackStore: ${error.message}`);
  }
}

export async function getUserKioskFromDb(identityId: string): Promise<UserKioskRecord | null> {
  const clean = identityId.trim().toLowerCase();
  if (!clean) return null;
  try {
    const row = must(
      await sb.from('user_kiosks').select('*').ilike('identity_id', likeEscape(clean)).maybeSingle(),
      'getUserKioskFromDb'
    ) as UserKioskRecord | null;
    return row;
  } catch (err) {
    if (isMissingSupabaseTableError(err)) {
      logMissingTableFallbackOnce('user_kiosks');
      const { store } = await readNftFallbackStore().catch(() => ({
        store: { kiosks: [] as UserKioskRecord[] },
      }));
      return store.kiosks.find((k) => strEqCi(k.identity_id, clean)) || null;
    }
    return null;
  }
}

export async function getUserKioskByKioskIdFromDb(kioskId: string): Promise<UserKioskRecord | null> {
  const clean = kioskId.trim().toLowerCase();
  if (!clean) return null;
  try {
    const row = must(
      await sb.from('user_kiosks').select('*').ilike('kiosk_id', likeEscape(clean)).maybeSingle(),
      'getUserKioskByKioskIdFromDb'
    ) as UserKioskRecord | null;
    return row;
  } catch (err) {
    if (isMissingSupabaseTableError(err)) {
      logMissingTableFallbackOnce('user_kiosks');
      const { store } = await readNftFallbackStore().catch(() => ({
        store: { kiosks: [] as UserKioskRecord[] },
      }));
      return store.kiosks.find((k) => strEqCi(k.kiosk_id, clean)) || null;
    }
    return null;
  }
}

export async function saveUserKioskToDb(params: {
  identityId: string;
  ownerAddress: string;
  userGmail?: string | null;
  kioskId: string;
  kioskCapId: string;
  txDigest?: string | null;
}): Promise<UserKioskRecord> {
  const now = nowIso();
  const row = {
    identity_id: params.identityId.trim().toLowerCase(),
    owner_address: params.ownerAddress.trim().toLowerCase(),
    user_gmail: params.userGmail?.trim().toLowerCase() || null,
    kiosk_id: params.kioskId.trim().toLowerCase(),
    kiosk_cap_id: params.kioskCapId.trim().toLowerCase(),
    tx_digest: params.txDigest || null,
    updated_at: now,
  };
  try {
    const saved = must(
      await sb.from('user_kiosks').upsert(row, { onConflict: 'identity_id' }).select('*').single(),
      'saveUserKioskToDb'
    ) as UserKioskRecord;
    return saved;
  } catch (err) {
    if (!isMissingSupabaseTableError(err)) throw err;
    logMissingTableFallbackOnce('user_kiosks');
    return withFallbackStoreLock(async () => {
      const { prefsObj, store } = await readNftFallbackStore();
      const idx = store.kiosks.findIndex((k) => strEqCi(k.identity_id, row.identity_id));
      const record: UserKioskRecord = {
        ...row,
        created_at: idx >= 0 ? store.kiosks[idx]!.created_at : now,
      };
      if (idx >= 0) store.kiosks[idx] = record;
      else store.kiosks.unshift(record);
      await writeNftFallbackStore(prefsObj, store);
      return record;
    });
  }
}

export async function saveNftCollectionToDb(params: {
  collectionId: string;
  adminCapId: string;
  packageId: string;
  nftType: string;
  transferPolicyId: string;
  creatorIdentityId: string;
  creatorAddress: string;
  creatorGmail?: string | null;
  name: string;
  symbol: string;
  description?: string;
  imageUrl?: string;
  bannerUrl?: string;
  maxSupply?: number;
  mintedCount?: number;
  mintPriceMist?: string;
  royaltyBps?: number;
  lockInKioskDefault?: boolean;
  mutableMetadata?: boolean;
  mintPaused?: boolean;
  templateKind?: string;
  deploymentMode?: string;
  moduleName?: string;
  structName?: string;
  publisherId?: string | null;
  policyCapId?: string | null;
  upgradeCapId?: string | null;
  transferable?: boolean;
  contractManifest?: Record<string, any>;
  txDigest?: string | null;
}): Promise<NftCollectionRecord> {
  const now = nowIso();
  const row: Record<string, any> = {
    collection_id: params.collectionId.trim().toLowerCase(),
    admin_cap_id: params.adminCapId.trim().toLowerCase(),
    package_id: params.packageId.trim().toLowerCase(),
    nft_type: params.nftType.trim(),
    transfer_policy_id: params.transferPolicyId.trim().toLowerCase(),
    creator_identity_id: params.creatorIdentityId.trim().toLowerCase(),
    creator_address: params.creatorAddress.trim().toLowerCase(),
    creator_gmail: params.creatorGmail?.trim().toLowerCase() || null,
    name: params.name.trim(),
    symbol: params.symbol.trim().toUpperCase(),
    description: (params.description || '').trim(),
    image_url: (params.imageUrl || '').trim(),
    banner_url: (params.bannerUrl || '').trim(),
    max_supply: Math.max(0, Number(params.maxSupply || 0)),
    minted_count: Math.max(0, Number(params.mintedCount || 0)),
    mint_price_mist: String(params.mintPriceMist || '0'),
    royalty_bps: Math.max(0, Math.min(2500, Math.round(Number(params.royaltyBps ?? 500)))),
    lock_in_kiosk_default: params.lockInKioskDefault !== false,
    mutable_metadata: params.mutableMetadata !== false,
    mint_paused: Boolean(params.mintPaused),
    template_kind: (params.templateKind || 'collectible_pfp').trim(),
    deployment_mode: (params.deploymentMode || 'dedicated_contract').trim(),
    module_name: (params.moduleName || 'collection').trim(),
    struct_name: (params.structName || 'IWalletNft').trim(),
    publisher_id: params.publisherId ? params.publisherId.trim().toLowerCase() : null,
    policy_cap_id: params.policyCapId ? params.policyCapId.trim().toLowerCase() : null,
    upgrade_cap_id: params.upgradeCapId ? params.upgradeCapId.trim().toLowerCase() : null,
    transferable: params.transferable !== false,
    contract_manifest_json: params.contractManifest ?? {},
    tx_digest: params.txDigest || null,
    updated_at: now,
  };
  try {
    const saved = must(
      await sb
        .from('nft_collections')
        .upsert(row, { onConflict: 'collection_id' })
        .select('*')
        .single(),
      'saveNftCollectionToDb'
    ) as NftCollectionRecord;
    return saved;
  } catch (err) {
    if (!isMissingSupabaseTableError(err)) throw err;
    logMissingTableFallbackOnce('nft_collections');
    return withFallbackStoreLock(async () => {
      const { prefsObj, store } = await readNftFallbackStore();
      const idx = store.collections.findIndex((c) => strEqCi(c.collection_id, row.collection_id));
      const record: NftCollectionRecord = {
        ...(row as any),
        created_at: idx >= 0 ? store.collections[idx]!.created_at : now,
      };
      if (idx >= 0) store.collections[idx] = record;
      else store.collections.unshift(record);
      await writeNftFallbackStore(prefsObj, store);
      return record;
    });
  }
}

export async function updateNftCollectionInDb(
  collectionId: string,
  patch: Partial<{
    description: string;
    image_url: string;
    banner_url: string;
    max_supply: number;
    minted_count: number;
    mint_price_mist: string;
    royalty_bps: number;
    lock_in_kiosk_default: boolean;
    mint_paused: boolean;
    contract_manifest_json: Record<string, any>;
    tx_digest: string | null;
  }>
): Promise<NftCollectionRecord | null> {
  const clean = collectionId.trim().toLowerCase();
  if (!clean) return null;
  try {
    const saved = must(
      await sb
        .from('nft_collections')
        .update({ ...patch, updated_at: nowIso() })
        .ilike('collection_id', likeEscape(clean))
        .select('*')
        .maybeSingle(),
      'updateNftCollectionInDb'
    ) as NftCollectionRecord | null;
    return saved;
  } catch (err) {
    if (!isMissingSupabaseTableError(err)) throw err;
    logMissingTableFallbackOnce('nft_collections');
    return withFallbackStoreLock(async () => {
      const { prefsObj, store } = await readNftFallbackStore();
      const idx = store.collections.findIndex((c) => strEqCi(c.collection_id, clean));
      if (idx < 0) return null;
      const updated: NftCollectionRecord = {
        ...store.collections[idx]!,
        ...patch,
        updated_at: nowIso(),
      };
      store.collections[idx] = updated;
      await writeNftFallbackStore(prefsObj, store);
      return updated;
    });
  }
}

export async function getNftCollectionByIdOrName(
  ref: string,
  creatorIdentityId?: string
): Promise<NftCollectionRecord | null> {
  const clean = String(ref || '').trim();
  if (!clean) return null;
  const upperSym = clean.replace(/^\$/, '').toUpperCase();
  try {
    if (/^0x[0-9a-fA-F]{16,}$/.test(clean)) {
      return (must(
        await sb
          .from('nft_collections')
          .select('*')
          .ilike('collection_id', likeEscape(clean.toLowerCase()))
          .maybeSingle(),
        'getNftCollectionById'
      ) as NftCollectionRecord | null);
    }
    let q = sb.from('nft_collections').select('*').order('created_at', { ascending: false }).limit(50);
    if (creatorIdentityId?.trim()) {
      q = q.ilike('creator_identity_id', likeEscape(creatorIdentityId.trim().toLowerCase()));
    }
    const rows = (must(await q, 'getNftCollectionByName') || []) as NftCollectionRecord[];
    const exact =
      rows.find((r) => strEqCi(r.symbol, upperSym) || strEqCi(r.name, clean)) ||
      rows.find((r) => r.name.toLowerCase().includes(clean.toLowerCase()));
    if (exact) return exact;
    if (creatorIdentityId?.trim()) {
      const allRows = (must(
        await sb.from('nft_collections').select('*').order('created_at', { ascending: false }).limit(50),
        'getNftCollectionByName global'
      ) || []) as NftCollectionRecord[];
      return (
        allRows.find((r) => strEqCi(r.symbol, upperSym) || strEqCi(r.name, clean)) ||
        allRows.find((r) => r.name.toLowerCase().includes(clean.toLowerCase())) ||
        null
      );
    }
    return null;
  } catch (err) {
    if (!isMissingSupabaseTableError(err)) throw err;
    logMissingTableFallbackOnce('nft_collections');
    const { store } = await readNftFallbackStore();
    if (/^0x[0-9a-fA-F]{16,}$/.test(clean)) {
      return store.collections.find((c) => strEqCi(c.collection_id, clean)) || null;
    }
    const scoped = creatorIdentityId?.trim()
      ? store.collections.filter((c) => strEqCi(c.creator_identity_id, creatorIdentityId))
      : store.collections;
    return (
      scoped.find((r) => strEqCi(r.symbol, upperSym) || strEqCi(r.name, clean)) ||
      scoped.find((r) => r.name.toLowerCase().includes(clean.toLowerCase())) ||
      store.collections.find((r) => strEqCi(r.symbol, upperSym) || strEqCi(r.name, clean)) ||
      store.collections.find((r) => r.name.toLowerCase().includes(clean.toLowerCase())) ||
      null
    );
  }
}

export async function listNftCollectionsFromDb(opts?: {
  creatorIdentityId?: string;
  limit?: number;
}): Promise<NftCollectionRecord[]> {
  const maxRows = Math.max(1, Math.min(100, opts?.limit ?? 50));
  try {
    let q = sb
      .from('nft_collections')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(maxRows);
    if (opts?.creatorIdentityId?.trim()) {
      q = q.ilike('creator_identity_id', likeEscape(opts.creatorIdentityId.trim().toLowerCase()));
    }
    return ((must(await q, 'listNftCollectionsFromDb') || []) as NftCollectionRecord[]);
  } catch (err) {
    if (isMissingSupabaseTableError(err)) {
      logMissingTableFallbackOnce('nft_collections');
      const { store } = await readNftFallbackStore().catch(() => ({
        store: { collections: [] as NftCollectionRecord[] },
      }));
      const filtered = opts?.creatorIdentityId?.trim()
        ? store.collections.filter((c) => strEqCi(c.creator_identity_id, opts.creatorIdentityId))
        : store.collections;
      return filtered.slice(0, maxRows);
    }
    return [];
  }
}

export async function upsertPlatformNftInDb(params: {
  nftId: string;
  collectionId?: string | null;
  nftType: string;
  ownerIdentityId: string;
  ownerAddress: string;
  ownerGmail?: string | null;
  kioskId?: string | null;
  custodyState: NftCustodyState;
  name: string;
  description?: string;
  imageUrl?: string;
  projectUrl?: string;
  tier?: string;
  edition?: number;
  attributes?: Record<string, string>;
  accessories?: NftAccessoryMeta[];
  metadataFrozen?: boolean;
  templateKind?: string;
  customState?: Record<string, any>;
  listedPriceMist?: string | null;
  purchaseCapId?: string | null;
  reservedBuyerAddress?: string | null;
  lastTxDigest?: string | null;
}): Promise<PlatformNftRecord> {
  const now = nowIso();
  const row = {
    nft_id: params.nftId.trim().toLowerCase(),
    collection_id: params.collectionId ? params.collectionId.trim().toLowerCase() : null,
    nft_type: params.nftType.trim(),
    owner_identity_id: params.ownerIdentityId.trim().toLowerCase(),
    owner_address: params.ownerAddress.trim().toLowerCase(),
    owner_gmail: params.ownerGmail?.trim().toLowerCase() || null,
    kiosk_id: params.kioskId ? params.kioskId.trim().toLowerCase() : null,
    custody_state: params.custodyState,
    name: params.name.trim(),
    description: (params.description || '').trim(),
    image_url: (params.imageUrl || '').trim(),
    project_url: (params.projectUrl || '').trim(),
    tier: (params.tier || 'Standard').trim(),
    edition: Math.max(1, Number(params.edition || 1)),
    attributes_json: params.attributes ?? {},
    accessories_json: params.accessories ?? [],
    metadata_frozen: Boolean(params.metadataFrozen),
    template_kind: (params.templateKind || 'collectible_pfp').trim(),
    custom_state_json: params.customState ?? {},
    listed_price_mist: params.listedPriceMist ?? null,
    purchase_cap_id: params.purchaseCapId ? params.purchaseCapId.trim().toLowerCase() : null,
    reserved_buyer_address: params.reservedBuyerAddress
      ? params.reservedBuyerAddress.trim().toLowerCase()
      : null,
    last_tx_digest: params.lastTxDigest ?? null,
    updated_at: now,
  };
  try {
    const saved = must(
      await sb.from('platform_nfts').upsert(row, { onConflict: 'nft_id' }).select('*').single(),
      'upsertPlatformNftInDb'
    ) as PlatformNftRecord;
    return saved;
  } catch (err) {
    if (!isMissingSupabaseTableError(err)) throw err;
    logMissingTableFallbackOnce('platform_nfts');
    return withFallbackStoreLock(async () => {
      const { prefsObj, store } = await readNftFallbackStore();
      const idx = store.nfts.findIndex((n) => strEqCi(n.nft_id, row.nft_id));
      const record: PlatformNftRecord = {
        ...row,
        created_at: idx >= 0 ? store.nfts[idx]!.created_at : now,
      };
      if (idx >= 0) store.nfts[idx] = record;
      else store.nfts.unshift(record);
      await writeNftFallbackStore(prefsObj, store);
      return record;
    });
  }
}

export async function updatePlatformNftInDb(
  nftId: string,
  patch: Partial<{
    owner_identity_id: string;
    owner_address: string;
    owner_gmail: string | null;
    kiosk_id: string | null;
    custody_state: NftCustodyState;
    name: string;
    description: string;
    image_url: string;
    tier: string;
    attributes_json: Record<string, string>;
    accessories_json: NftAccessoryMeta[];
    metadata_frozen: boolean;
    template_kind: string;
    custom_state_json: Record<string, any>;
    listed_price_mist: string | null;
    purchase_cap_id: string | null;
    reserved_buyer_address: string | null;
    last_tx_digest: string | null;
  }>
): Promise<PlatformNftRecord | null> {
  const clean = nftId.trim().toLowerCase();
  if (!clean) return null;
  try {
    const saved = must(
      await sb
        .from('platform_nfts')
        .update({ ...patch, updated_at: nowIso() })
        .ilike('nft_id', likeEscape(clean))
        .select('*')
        .maybeSingle(),
      'updatePlatformNftInDb'
    ) as PlatformNftRecord | null;
    return saved;
  } catch (err) {
    if (!isMissingSupabaseTableError(err)) throw err;
    logMissingTableFallbackOnce('platform_nfts');
    return withFallbackStoreLock(async () => {
      const { prefsObj, store } = await readNftFallbackStore();
      const idx = store.nfts.findIndex((n) => strEqCi(n.nft_id, clean));
      if (idx < 0) return null;
      const updated: PlatformNftRecord = {
        ...store.nfts[idx]!,
        ...patch,
        updated_at: nowIso(),
      };
      store.nfts[idx] = updated;
      await writeNftFallbackStore(prefsObj, store);
      return updated;
    });
  }
}

export async function getPlatformNftByIdOrName(
  ref: string,
  ownerIdentityId?: string
): Promise<PlatformNftRecord | null> {
  const clean = String(ref || '').trim();
  if (!clean) return null;
  try {
    if (/^0x[0-9a-fA-F]{16,}$/.test(clean)) {
      return (must(
        await sb
          .from('platform_nfts')
          .select('*')
          .ilike('nft_id', likeEscape(clean.toLowerCase()))
          .maybeSingle(),
        'getPlatformNftById'
      ) as PlatformNftRecord | null);
    }
    let q = sb
      .from('platform_nfts')
      .select('*')
      .neq('custody_state', 'BURNED')
      .order('updated_at', { ascending: false })
      .limit(60);
    if (ownerIdentityId?.trim()) {
      q = q.ilike('owner_identity_id', likeEscape(ownerIdentityId.trim().toLowerCase()));
    }
    const rows = (must(await q, 'getPlatformNftByName') || []) as PlatformNftRecord[];
    const exact =
      rows.find((r) => strEqCi(r.name, clean)) ||
      rows.find((r) => r.name.toLowerCase().includes(clean.toLowerCase()));
    if (exact) return exact;
    if (ownerIdentityId?.trim()) {
      const allRows = (must(
        await sb
          .from('platform_nfts')
          .select('*')
          .neq('custody_state', 'BURNED')
          .order('updated_at', { ascending: false })
          .limit(60),
        'getPlatformNftByName global'
      ) || []) as PlatformNftRecord[];
      return (
        allRows.find((r) => strEqCi(r.name, clean)) ||
        allRows.find((r) => r.name.toLowerCase().includes(clean.toLowerCase())) ||
        null
      );
    }
    return null;
  } catch (err) {
    if (!isMissingSupabaseTableError(err)) throw err;
    logMissingTableFallbackOnce('platform_nfts');
    const { store } = await readNftFallbackStore();
    if (/^0x[0-9a-fA-F]{16,}$/.test(clean)) {
      return store.nfts.find((n) => strEqCi(n.nft_id, clean)) || null;
    }
    const active = store.nfts.filter((n) => n.custody_state !== 'BURNED');
    const scoped = ownerIdentityId?.trim()
      ? active.filter((n) => strEqCi(n.owner_identity_id, ownerIdentityId))
      : active;
    return (
      scoped.find((r) => strEqCi(r.name, clean)) ||
      scoped.find((r) => r.name.toLowerCase().includes(clean.toLowerCase())) ||
      active.find((r) => strEqCi(r.name, clean)) ||
      active.find((r) => r.name.toLowerCase().includes(clean.toLowerCase())) ||
      null
    );
  }
}

export async function listUserNftsFromDb(
  ownerIdentityId: string,
  opts?: { includeBurned?: boolean; limit?: number }
): Promise<PlatformNftRecord[]> {
  const clean = ownerIdentityId.trim().toLowerCase();
  if (!clean) return [];
  const maxRows = Math.max(1, Math.min(100, opts?.limit ?? 60));
  try {
    let q = sb
      .from('platform_nfts')
      .select('*')
      .ilike('owner_identity_id', likeEscape(clean))
      .order('updated_at', { ascending: false })
      .limit(maxRows);
    if (!opts?.includeBurned) {
      q = q.neq('custody_state', 'BURNED');
    }
    return ((must(await q, 'listUserNftsFromDb') || []) as PlatformNftRecord[]);
  } catch (err) {
    if (isMissingSupabaseTableError(err)) {
      logMissingTableFallbackOnce('platform_nfts');
      const { store } = await readNftFallbackStore().catch(() => ({
        store: { nfts: [] as PlatformNftRecord[] },
      }));
      return store.nfts
        .filter((n) => strEqCi(n.owner_identity_id, clean))
        .filter((n) => (opts?.includeBurned ? true : n.custody_state !== 'BURNED'))
        .slice(0, maxRows);
    }
    return [];
  }
}

export async function listMarketplaceListingsFromDb(opts?: {
  collectionId?: string;
  search?: string;
  limit?: number;
}): Promise<PlatformNftRecord[]> {
  const maxRows = Math.max(1, Math.min(100, opts?.limit ?? 50));
  const filterSearch = (rows: PlatformNftRecord[]) => {
    if (!opts?.search?.trim()) return rows;
    const needle = opts.search.trim().toLowerCase();
    return rows.filter(
      (r) =>
        r.name.toLowerCase().includes(needle) ||
        r.description.toLowerCase().includes(needle) ||
        r.tier.toLowerCase().includes(needle) ||
        JSON.stringify(r.attributes_json || {}).toLowerCase().includes(needle)
    );
  };
  try {
    let q = sb
      .from('platform_nfts')
      .select('*')
      .in('custody_state', ['LISTED', 'EXCLUSIVE_LISTED'])
      .order('updated_at', { ascending: false })
      .limit(maxRows);
    if (opts?.collectionId?.trim()) {
      q = q.ilike('collection_id', likeEscape(opts.collectionId.trim().toLowerCase()));
    }
    const rows = (must(await q, 'listMarketplaceListingsFromDb') || []) as PlatformNftRecord[];
    return filterSearch(rows);
  } catch (err) {
    if (isMissingSupabaseTableError(err)) {
      logMissingTableFallbackOnce('platform_nfts');
      const { store } = await readNftFallbackStore().catch(() => ({
        store: { nfts: [] as PlatformNftRecord[] },
      }));
      let rows = store.nfts.filter(
        (n) => n.custody_state === 'LISTED' || n.custody_state === 'EXCLUSIVE_LISTED'
      );
      if (opts?.collectionId?.trim()) {
        rows = rows.filter((n) => strEqCi(n.collection_id, opts.collectionId));
      }
      return filterSearch(rows).slice(0, maxRows);
    }
    return [];
  }
}

export async function recordNftMarketplaceActivity(params: {
  eventKind: string;
  nftId?: string | null;
  collectionId?: string | null;
  kioskId?: string | null;
  actorIdentityId: string;
  counterpartyIdentityId?: string | null;
  priceMist?: string | null;
  royaltyMist?: string | null;
  summary: string;
  txDigest?: string | null;
  metadata?: Record<string, any>;
}): Promise<void> {
  const row = {
    event_kind: params.eventKind,
    nft_id: params.nftId ? params.nftId.trim().toLowerCase() : null,
    collection_id: params.collectionId ? params.collectionId.trim().toLowerCase() : null,
    kiosk_id: params.kioskId ? params.kioskId.trim().toLowerCase() : null,
    actor_identity_id: params.actorIdentityId.trim().toLowerCase(),
    counterparty_identity_id: params.counterpartyIdentityId
      ? params.counterpartyIdentityId.trim().toLowerCase()
      : null,
    price_mist: params.priceMist ?? null,
    royalty_mist: params.royaltyMist ?? null,
    summary: params.summary,
    tx_digest: params.txDigest ?? null,
    metadata_json: params.metadata ?? {},
  };
  try {
    const { error } = await sb.from('nft_marketplace_activity').insert(row);
    if (error && isMissingSupabaseTableError(error)) {
      throw new Error(error.message);
    }
  } catch (err) {
    if (!isMissingSupabaseTableError(err)) return;
    logMissingTableFallbackOnce('nft_marketplace_activity');
    await withFallbackStoreLock(async () => {
      const { prefsObj, store } = await readNftFallbackStore();
      store.activity.unshift({
        id: Date.now(),
        ...row,
        created_at: nowIso(),
      });
      store.activity = store.activity.slice(0, 100);
      await writeNftFallbackStore(prefsObj, store);
    }).catch(() => {});
  }
}

export async function listNftMarketplaceActivity(limit = 30): Promise<NftMarketplaceActivityRecord[]> {
  const maxRows = Math.max(1, Math.min(100, limit));
  try {
    return ((must(
      await sb
        .from('nft_marketplace_activity')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(maxRows),
      'listNftMarketplaceActivity'
    ) || []) as NftMarketplaceActivityRecord[]);
  } catch (err) {
    if (isMissingSupabaseTableError(err)) {
      logMissingTableFallbackOnce('nft_marketplace_activity');
      const { store } = await readNftFallbackStore().catch(() => ({
        store: { activity: [] as NftMarketplaceActivityRecord[] },
      }));
      return store.activity.slice(0, maxRows);
    }
    return [];
  }
}

/**
 * Counts how many editions of `collectionId` have been minted by `actorIdentityId`.
 * Checks both `nft_marketplace_activity` (MINT events, resistant to transferring NFTs away
 * to bypass per-wallet mint caps) and currently owned `platform_nfts` in the collection,
 * taking the higher count.
 */
export async function countUserMintsForCollectionFromDb(
  actorIdentityId: string,
  collectionId: string
): Promise<number> {
  const cleanActor = actorIdentityId.trim().toLowerCase();
  const cleanColl = collectionId.trim().toLowerCase();
  if (!cleanActor || !cleanColl) return 0;

  let activityCount = 0;
  let ownedCount = 0;

  try {
    const [actRows, nftRows] = await Promise.all([
      sb
        .from('nft_marketplace_activity')
        .select('metadata_json,summary')
        .eq('event_kind', 'MINT')
        .ilike('actor_identity_id', likeEscape(cleanActor))
        .ilike('collection_id', likeEscape(cleanColl))
        .limit(500),
      sb
        .from('platform_nfts')
        .select('nft_id')
        .ilike('owner_identity_id', likeEscape(cleanActor))
        .ilike('collection_id', likeEscape(cleanColl))
        .neq('custody_state', 'BURNED')
        .limit(500),
    ]);

    if (actRows.error && isMissingSupabaseTableError(actRows.error)) {
      throw new Error(actRows.error.message);
    }
    if (nftRows.error && isMissingSupabaseTableError(nftRows.error)) {
      throw new Error(nftRows.error.message);
    }

    for (const row of (actRows.data || []) as Array<{ metadata_json?: Record<string, any>; summary?: string }>) {
      const metaQty = Number(row.metadata_json?.quantity);
      if (Number.isFinite(metaQty) && metaQty > 0) {
        activityCount += Math.floor(metaQty);
      } else {
        const match = String(row.summary || '').match(/^Minted\s+(\d+)x\b/i);
        activityCount += match ? Math.max(1, Number(match[1])) : 1;
      }
    }
    ownedCount = Array.isArray(nftRows.data) ? nftRows.data.length : 0;
    return Math.max(activityCount, ownedCount);
  } catch (err) {
    if (isMissingSupabaseTableError(err)) {
      logMissingTableFallbackOnce('nft_marketplace_activity');
      const { store } = await readNftFallbackStore().catch(() => ({
        store: {
          nfts: [] as PlatformNftRecord[],
          activity: [] as NftMarketplaceActivityRecord[],
        },
      }));
      for (const act of store.activity) {
        if (
          act.event_kind === 'MINT' &&
          strEqCi(act.actor_identity_id, cleanActor) &&
          strEqCi(act.collection_id, cleanColl)
        ) {
          const metaQty = Number(act.metadata_json?.quantity);
          if (Number.isFinite(metaQty) && metaQty > 0) {
            activityCount += Math.floor(metaQty);
          } else {
            const match = String(act.summary || '').match(/^Minted\s+(\d+)x\b/i);
            activityCount += match ? Math.max(1, Number(match[1])) : 1;
          }
        }
      }
      ownedCount = store.nfts.filter(
        (n) =>
          n.custody_state !== 'BURNED' &&
          strEqCi(n.owner_identity_id, cleanActor) &&
          strEqCi(n.collection_id, cleanColl)
      ).length;
      return Math.max(activityCount, ownedCount);
    }
    return 0;
  }
}

/**
 * Aggregates per-phase minted counts (global + optional specific actor) for a multi-phase NFT drop
 * using `nft_marketplace_activity` (`event_kind = 'MINT'`, `metadata_json.phaseId`).
 */
export async function countCollectionPhaseMintsFromDb(
  collectionId: string,
  actorIdentityId?: string | null
): Promise<{
  byPhase: Record<string, number>;
  userByPhase: Record<string, number>;
}> {
  const cleanColl = collectionId.trim().toLowerCase();
  const cleanActor = actorIdentityId?.trim().toLowerCase() || '';
  const byPhase: Record<string, number> = {};
  const userByPhase: Record<string, number> = {};
  if (!cleanColl) return { byPhase, userByPhase };

  const tally = (rows: Array<{ actor_identity_id?: string | null; metadata_json?: Record<string, any>; summary?: string }>) => {
    for (const row of rows) {
      const phaseId = typeof row.metadata_json?.phaseId === 'string' ? row.metadata_json.phaseId.trim() : '';
      if (!phaseId) continue;
      const metaQty = Number(row.metadata_json?.quantity);
      const qty =
        Number.isFinite(metaQty) && metaQty > 0
          ? Math.floor(metaQty)
          : (() => {
              const m = String(row.summary || '').match(/^Minted\s+(\d+)x\b/i);
              return m ? Math.max(1, Number(m[1])) : 1;
            })();
      byPhase[phaseId] = (byPhase[phaseId] || 0) + qty;
      if (cleanActor && strEqCi(row.actor_identity_id, cleanActor)) {
        userByPhase[phaseId] = (userByPhase[phaseId] || 0) + qty;
      }
    }
  };

  try {
    const res = await sb
      .from('nft_marketplace_activity')
      .select('actor_identity_id,metadata_json,summary')
      .eq('event_kind', 'MINT')
      .ilike('collection_id', likeEscape(cleanColl))
      .limit(2000);
    if (res.error && isMissingSupabaseTableError(res.error)) {
      throw new Error(res.error.message);
    }
    tally((res.data || []) as any[]);
    return { byPhase, userByPhase };
  } catch (err) {
    if (isMissingSupabaseTableError(err)) {
      logMissingTableFallbackOnce('nft_marketplace_activity');
      const { store } = await readNftFallbackStore().catch(() => ({
        store: { activity: [] as NftMarketplaceActivityRecord[] },
      }));
      tally(
        store.activity.filter(
          (a) => a.event_kind === 'MINT' && strEqCi(a.collection_id, cleanColl)
        )
      );
      return { byPhase, userByPhase };
    }
    return { byPhase, userByPhase };
  }
}

/**
 * Lists all (non-burned by default) platform NFTs belonging to a specific collection.
 * Used for real-time collection analytics (unique holders, trait rarity, floor) and batch blind reveal.
 */
export async function listCollectionNftsFromDb(
  collectionId: string,
  opts?: { includeBurned?: boolean; limit?: number }
): Promise<PlatformNftRecord[]> {
  const clean = collectionId.trim().toLowerCase();
  if (!clean) return [];
  const maxRows = Math.max(1, Math.min(1000, opts?.limit ?? 500));
  try {
    let q = sb
      .from('platform_nfts')
      .select('*')
      .ilike('collection_id', likeEscape(clean))
      .order('edition', { ascending: true })
      .limit(maxRows);
    if (!opts?.includeBurned) {
      q = q.neq('custody_state', 'BURNED');
    }
    return (must(await q, 'listCollectionNftsFromDb') || []) as PlatformNftRecord[];
  } catch (err) {
    if (isMissingSupabaseTableError(err)) {
      logMissingTableFallbackOnce('platform_nfts');
      const { store } = await readNftFallbackStore().catch(() => ({
        store: { nfts: [] as PlatformNftRecord[] },
      }));
      return store.nfts
        .filter((n) => strEqCi(n.collection_id, clean))
        .filter((n) => (opts?.includeBurned ? true : n.custody_state !== 'BURNED'))
        .sort((a, b) => (a.edition || 0) - (b.edition || 0))
        .slice(0, maxRows);
    }
    return [];
  }
}

/**
 * Lists marketplace activity scoped to a single collection (mints, listings, sales, reveals).
 */
export async function listCollectionActivityFromDb(
  collectionId: string,
  limit = 100
): Promise<NftMarketplaceActivityRecord[]> {
  const clean = collectionId.trim().toLowerCase();
  if (!clean) return [];
  const maxRows = Math.max(1, Math.min(500, limit));
  try {
    return (must(
      await sb
        .from('nft_marketplace_activity')
        .select('*')
        .ilike('collection_id', likeEscape(clean))
        .order('created_at', { ascending: false })
        .limit(maxRows),
      'listCollectionActivityFromDb'
    ) || []) as NftMarketplaceActivityRecord[];
  } catch (err) {
    if (isMissingSupabaseTableError(err)) {
      logMissingTableFallbackOnce('nft_marketplace_activity');
      const { store } = await readNftFallbackStore().catch(() => ({
        store: { activity: [] as NftMarketplaceActivityRecord[] },
      }));
      return store.activity.filter((a) => strEqCi(a.collection_id, clean)).slice(0, maxRows);
    }
    return [];
  }
}

/**
 * Fetches lightweight active NFT rows across collections in one round-trip for marketplace analytics
 * (unique holders, listed count, and floor price per collection).
 */
export async function listPlatformNftsForAnalyticsFromDb(
  limit = 1500
): Promise<
  Array<
    Pick<
      PlatformNftRecord,
      'nft_id' | 'collection_id' | 'owner_identity_id' | 'custody_state' | 'listed_price_mist'
    >
  >
> {
  const maxRows = Math.max(1, Math.min(3000, limit));
  try {
    const res = await sb
      .from('platform_nfts')
      .select('nft_id,collection_id,owner_identity_id,custody_state,listed_price_mist')
      .neq('custody_state', 'BURNED')
      .limit(maxRows);
    if (res.error && isMissingSupabaseTableError(res.error)) {
      throw new Error(res.error.message);
    }
    return (res.data || []) as any[];
  } catch (err) {
    if (isMissingSupabaseTableError(err)) {
      logMissingTableFallbackOnce('platform_nfts');
      const { store } = await readNftFallbackStore().catch(() => ({
        store: { nfts: [] as PlatformNftRecord[] },
      }));
      return store.nfts
        .filter((n) => n.custody_state !== 'BURNED')
        .slice(0, maxRows)
        .map((n) => ({
          nft_id: n.nft_id,
          collection_id: n.collection_id,
          owner_identity_id: n.owner_identity_id,
          custody_state: n.custody_state,
          listed_price_mist: n.listed_price_mist,
        }));
    }
    return [];
  }
}

/**
 * Fetches recent trade/mint activity rows across collections in one round-trip for volume & phase analytics.
 */
export async function listNftActivityForAnalyticsFromDb(
  limit = 1500
): Promise<
  Array<
    Pick<
      NftMarketplaceActivityRecord,
      'event_kind' | 'collection_id' | 'actor_identity_id' | 'price_mist' | 'metadata_json' | 'summary'
    >
  >
> {
  const maxRows = Math.max(1, Math.min(3000, limit));
  try {
    const res = await sb
      .from('nft_marketplace_activity')
      .select('event_kind,collection_id,actor_identity_id,price_mist,metadata_json,summary')
      .in('event_kind', ['PURCHASE', 'SALE', 'MINT'])
      .order('created_at', { ascending: false })
      .limit(maxRows);
    if (res.error && isMissingSupabaseTableError(res.error)) {
      throw new Error(res.error.message);
    }
    return (res.data || []) as any[];
  } catch (err) {
    if (isMissingSupabaseTableError(err)) {
      logMissingTableFallbackOnce('nft_marketplace_activity');
      const { store } = await readNftFallbackStore().catch(() => ({
        store: { activity: [] as NftMarketplaceActivityRecord[] },
      }));
      return store.activity
        .filter((a) => ['PURCHASE', 'SALE', 'MINT'].includes(a.event_kind))
        .slice(0, maxRows)
        .map((a) => ({
          event_kind: a.event_kind,
          collection_id: a.collection_id,
          actor_identity_id: a.actor_identity_id,
          price_mist: a.price_mist,
          metadata_json: a.metadata_json,
          summary: a.summary,
        }));
    }
    return [];
  }
}

// =============================================================================
// Prediction Markets & Positions (Layer 4 Prediction MCP + prediction-protocol)
// =============================================================================

export interface PredictionMarketRecord {
  market_id: string;
  package_id: string;
  question: string;
  category: string;
  collateral_coin_type: string;
  outcomes_json: string[];
  reserves_json: string[];
  total_volume_mist: string;
  fee_bps: number;
  close_time_ms: number;
  resolved: boolean;
  winning_outcome: number | null;
  creator_identity_id: string;
  resolver_address: string;
  tx_digest: string | null;
  created_at: string;
  updated_at: string;
}

export interface PredictionPositionRecord {
  position_id: string;
  market_id: string;
  owner_identity_id: string;
  owner_address: string;
  owner_gmail: string | null;
  outcome_index: number;
  outcome_label: string;
  shares_mist: string;
  cost_mist: string;
  redeemed: boolean;
  payout_mist: string | null;
  tx_digest: string | null;
  created_at: string;
  updated_at: string;
}

export async function upsertPredictionMarketInDb(params: {
  marketId: string;
  packageId: string;
  question: string;
  category?: string;
  collateralCoinType?: string;
  outcomes: string[];
  reserves: string[];
  totalVolumeMist?: string;
  feeBps?: number;
  closeTimeMs: number;
  resolved?: boolean;
  winningOutcome?: number | null;
  creatorIdentityId: string;
  resolverAddress: string;
  txDigest?: string | null;
}): Promise<PredictionMarketRecord> {
  const row = {
    market_id: params.marketId.trim().toLowerCase(),
    package_id: params.packageId.trim().toLowerCase(),
    question: params.question.trim(),
    category: (params.category || 'crypto').trim().toLowerCase(),
    collateral_coin_type: (params.collateralCoinType || '0x2::sui::SUI').trim(),
    outcomes_json: params.outcomes,
    reserves_json: params.reserves,
    total_volume_mist: String(params.totalVolumeMist || '0'),
    fee_bps: Math.max(0, Math.min(1000, Math.round(Number(params.feeBps ?? 100)))),
    close_time_ms: Number(params.closeTimeMs || 0),
    resolved: Boolean(params.resolved),
    winning_outcome: params.winningOutcome ?? null,
    creator_identity_id: params.creatorIdentityId.trim().toLowerCase(),
    resolver_address: params.resolverAddress.trim().toLowerCase(),
    tx_digest: params.txDigest ?? null,
    updated_at: nowIso(),
  };
  const saved = must(
    await sb
      .from('prediction_markets')
      .upsert(row, { onConflict: 'market_id' })
      .select('*')
      .single(),
    'upsertPredictionMarketInDb'
  ) as PredictionMarketRecord;
  return saved;
}

export async function listPredictionMarketsFromDb(opts?: {
  category?: string;
  includeResolved?: boolean;
  search?: string;
  limit?: number;
}): Promise<PredictionMarketRecord[]> {
  try {
    let q = sb
      .from('prediction_markets')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(Math.max(1, Math.min(100, opts?.limit ?? 30)));
    if (!opts?.includeResolved) {
      q = q.eq('resolved', false);
    }
    if (opts?.category?.trim()) {
      q = q.ilike('category', likeEscape(opts.category.trim().toLowerCase()));
    }
    const rows = (must(await q, 'listPredictionMarketsFromDb') || []) as PredictionMarketRecord[];
    if (opts?.search?.trim()) {
      const needle = opts.search.trim().toLowerCase();
      return rows.filter(
        (r) =>
          r.question.toLowerCase().includes(needle) ||
          r.category.toLowerCase().includes(needle) ||
          r.outcomes_json.some((o) => o.toLowerCase().includes(needle))
      );
    }
    return rows;
  } catch {
    return [];
  }
}

export async function getPredictionMarketByIdOrQuery(
  ref: string
): Promise<PredictionMarketRecord | null> {
  const clean = String(ref || '').trim();
  if (!clean) return null;
  try {
    if (/^0x[0-9a-fA-F]{16,}$/.test(clean)) {
      return (must(
        await sb
          .from('prediction_markets')
          .select('*')
          .ilike('market_id', likeEscape(clean.toLowerCase()))
          .maybeSingle(),
        'getPredictionMarketById'
      ) as PredictionMarketRecord | null);
    }
    const all = await listPredictionMarketsFromDb({ includeResolved: true, limit: 50 });
    const needle = clean.toLowerCase();
    return (
      all.find((m) => m.question.toLowerCase() === needle) ||
      all.find((m) => m.question.toLowerCase().includes(needle)) ||
      null
    );
  } catch {
    return null;
  }
}

export async function upsertPredictionPositionInDb(params: {
  positionId: string;
  marketId: string;
  ownerIdentityId: string;
  ownerAddress: string;
  ownerGmail?: string | null;
  outcomeIndex: number;
  outcomeLabel: string;
  sharesMist: string;
  costMist: string;
  redeemed?: boolean;
  payoutMist?: string | null;
  txDigest?: string | null;
}): Promise<PredictionPositionRecord> {
  const row = {
    position_id: params.positionId.trim().toLowerCase(),
    market_id: params.marketId.trim().toLowerCase(),
    owner_identity_id: params.ownerIdentityId.trim().toLowerCase(),
    owner_address: params.ownerAddress.trim().toLowerCase(),
    owner_gmail: params.ownerGmail?.trim().toLowerCase() || null,
    outcome_index: params.outcomeIndex,
    outcome_label: params.outcomeLabel.trim(),
    shares_mist: String(params.sharesMist || '0'),
    cost_mist: String(params.costMist || '0'),
    redeemed: Boolean(params.redeemed),
    payout_mist: params.payoutMist ?? null,
    tx_digest: params.txDigest ?? null,
    updated_at: nowIso(),
  };
  const saved = must(
    await sb
      .from('prediction_positions')
      .upsert(row, { onConflict: 'position_id' })
      .select('*')
      .single(),
    'upsertPredictionPositionInDb'
  ) as PredictionPositionRecord;
  return saved;
}

export async function listUserPredictionPositionsFromDb(
  ownerIdentityId: string,
  opts?: { includeRedeemed?: boolean; limit?: number }
): Promise<PredictionPositionRecord[]> {
  const clean = ownerIdentityId.trim().toLowerCase();
  if (!clean) return [];
  try {
    let q = sb
      .from('prediction_positions')
      .select('*')
      .ilike('owner_identity_id', likeEscape(clean))
      .order('updated_at', { ascending: false })
      .limit(Math.max(1, Math.min(100, opts?.limit ?? 50)));
    if (!opts?.includeRedeemed) {
      q = q.eq('redeemed', false);
    }
    return ((must(await q, 'listUserPredictionPositionsFromDb') || []) as PredictionPositionRecord[]);
  } catch {
    return [];
  }
}

export async function getMcpIdempotencyResult(
  idempotencyKey: string
): Promise<Record<string, any> | null> {
  const clean = idempotencyKey.trim();
  if (!clean) return null;
  try {
    const { data } = await sb
      .from('nft_mcp_idempotency')
      .select('result_json')
      .eq('idempotency_key', clean)
      .maybeSingle();
    return (data?.result_json as Record<string, any>) || null;
  } catch {
    return null;
  }
}

export async function saveMcpIdempotencyResult(params: {
  idempotencyKey: string;
  principalKey: string;
  toolName: string;
  result: Record<string, any>;
}): Promise<void> {
  try {
    await sb.from('nft_mcp_idempotency').upsert(
      {
        idempotency_key: params.idempotencyKey.trim(),
        principal_key: params.principalKey.trim().toLowerCase(),
        tool_name: params.toolName.trim(),
        result_json: params.result,
      },
      { onConflict: 'idempotency_key' }
    );
  } catch {
    // Non-fatal if table not yet migrated
  }
}
