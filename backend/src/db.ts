import { sb, must, ciEq, likeEscape, nowIso } from './supabase.js';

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

// Seed default Sui Testnet protocol object IDs if not already saved
const DEFAULT_PROTOCOL_OBJECTS: Array<{ key: string; object_id: string; description: string }> = [
  {
    key: 'launchpad_package_id',
    object_id:
      process.env.LAUNCHPAD_PACKAGE_ID ||
      '0xda37b7d5ea23bc412c0035c0a794b1edce7ba7f3ff3cbdabe83f162a0172e160',
    description: 'Published memcoin_protocol Move Package ID (agent_policy, agent_tunnel, cetus_graduation) on Sui Testnet',
  },
  {
    key: 'cetus_global_config_id',
    object_id:
      process.env.CETUS_GLOBAL_CONFIG_ID ||
      '0x9774e359588ead122af1c7e7f64e14ade261cfeecdb5d0eb4a5b3b4c8ab8bd3e',
    description: 'Cetus CLMM GlobalConfig Shared Object ID on Sui Testnet',
  },
  {
    key: 'cetus_pools_id',
    object_id:
      process.env.CETUS_POOLS_ID ||
      '0x50eb61dd5928cec5ea04711a2e9b72e5237e79e9fbcd2ce3d5469dc8708e0ee2',
    description: 'Cetus CLMM Pools Factory Shared Object ID on Sui Testnet',
  },
];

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
}

export async function getIWalletAgentsForUser(userOrGmail: string): Promise<IWalletUserAgentRecord[]> {
  if (!userOrGmail || !userOrGmail.trim()) return [];
  const q = userOrGmail.trim().toLowerCase();
  return (must(
    await sb
      .from('iwallet_user_agents')
      .select('*')
      .or(['user_address', 'identity_id', 'authorized_gmail'].map((c) => ciEq(c, q)).join(','))
      .order('id', { ascending: false }),
    'getIWalletAgentsForUser'
  ) || []) as IWalletUserAgentRecord[];
}

export async function getLatestIWalletAgentForUser(
  userOrGmail: string
): Promise<IWalletUserAgentRecord | undefined> {
  if (!userOrGmail || !userOrGmail.trim()) return undefined;
  const q = userOrGmail.trim().toLowerCase();
  const rows = must(
    await sb
      .from('iwallet_user_agents')
      .select('*')
      .or(['user_address', 'identity_id', 'authorized_gmail'].map((c) => ciEq(c, q)).join(','))
      .order('id', { ascending: false })
      .limit(1),
    'getLatestIWalletAgentForUser'
  ) as IWalletUserAgentRecord[] | null;
  return rows?.[0];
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
    updated_at: new Date().toISOString(),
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
    // Strictly purge all SQL facts & pgvector semantic memories glued to this deleted Agent vault
    await Promise.all([
      sb
        .from('agent_user_facts')
        .delete()
        .eq('agent_identity_id', idClean)
        .then(() => {}, () => {}),
      sb
        .from('agent_semantic_memories')
        .delete()
        .eq('agent_identity_id', idClean)
        .then(() => {}, () => {}),
    ]);
  }
  if (params.userAddress && params.userAddress.trim()) {
    const addr = params.userAddress.trim().toLowerCase();
    must(
      await sb.from('user_policies').delete().ilike('user_address', likeEscape(addr)),
      'unlinkDeletedIWalletAgentInDb user_policies by user'
    );
  }
}
