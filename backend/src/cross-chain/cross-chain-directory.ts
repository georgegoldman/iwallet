import { PublicKey } from '@solana/web3.js';
import { sb } from '../supabase.js';
import type { AuthUser } from '../auth/user-context.js';
import {
  PLATFORM_PARENT,
  extractSpokenLabel,
  resolvePlatformRecipient,
  resolveTransferRecipient,
  type PlatformName,
  type PlatformRecipientResolution,
  type SuiNSResolveResultLike,
} from '../suins_match.js';
import {
  getSolanaCluster,
  getSolanaVaultProgramId,
  getStellarEnvironmentConfig,
  getStellarNetwork,
  isValidStellarAccountId,
  isValidStellarContractId,
  normalizeSolanaCluster,
  normalizeStellarNetwork,
  type SolanaClusterId,
  type StellarNetworkId,
} from '../utils/constants.js';
import {
  isValidEvmAddress,
  normalizeEvmChainId,
  toChecksumEvmAddress,
} from '../evm/evm-chains.js';
import {
  isValidCardanoMainnetAddress,
  normalizeCardanoMainnetAddress,
} from '../cardano/cardano-primitives.js';

export type CrossChainId =
  | 'sui'
  | 'stellar'
  | 'solana'
  | 'polygon'
  | 'base'
  | 'bnb'
  | 'arbitrum'
  | 'evm'
  | 'cardano';
export type SecondaryChainId = 'stellar' | 'solana' | 'evm' | 'cardano';

export interface CrossChainBindingRow {
  id: string;
  chain: SecondaryChainId;
  network: string;
  principal_key: string;
  gmail_email: string | null;
  sui_address: string | null;
  sui_vault_id: string | null;
  suins_name: string | null;
  handle: string | null;
  owner_address: string;
  vault_address: string;
  vault_pda: string | null;
  updated_at?: string;
}

export interface UpsertCrossChainBindingInput {
  chain: SecondaryChainId;
  network: string;
  ownerAddress: string;
  vaultAddress: string;
  vaultPda?: string | null;
  user: {
    gmail?: string | null;
    address?: string | null;
    agentId?: string | null;
    sub?: string | null;
    vaultId?: string | null;
    suinsName?: string | null;
  };
}

export type CrossChainRecipientResolution =
  | {
      status: 'raw_address';
      chain: CrossChainId;
      network: string;
      isPlatformUser: false;
      targetAddress: string;
      shortAddress: string;
      displayLabel: string;
    }
  | {
      status: 'resolved';
      chain: CrossChainId;
      network: string;
      isPlatformUser: true;
      label: string;
      handle: string;
      domain: string;
      targetAddress: string;
      ownerAddress: string | null;
      vaultPda?: string | null;
      shortAddress: string;
      displayLabel: string;
      vaultDeployed?: boolean | null;
      matchedAlias?: string | null;
    }
  | {
      status: 'chain_vault_not_activated';
      chain: SecondaryChainId;
      network: string;
      label: string;
      handle: string;
      domain: string;
      message: string;
      matchedAlias?: string | null;
    }
  | {
      status: 'fuzzy_onchain';
      chain: CrossChainId;
      network: string;
      label: string;
      candidateDomain: string;
      suggestions: Array<{
        label: string;
        domain: string;
        spelledDash: string;
        score: number;
      }>;
      message: string;
    }
  | {
      status: 'not_found';
      chain: CrossChainId;
      network: string;
      label: string;
      candidateDomain: string;
      message: string;
    }
  | {
      status: 'invalid';
      chain: CrossChainId;
      network: string;
      message: string;
    };

export interface CrossChainIdentityMeta {
  gmailEmail: string | null;
  suiAddress: string | null;
  suiVaultId: string | null;
  suinsName: string | null;
  handle: string | null;
}

export interface CrossChainResolveDeps {
  resolvePlatformFn?: (raw: string) => Promise<PlatformRecipientResolution>;
  resolveSuiNsFn?: (name: string) => Promise<SuiNSResolveResultLike | null>;
  entriesOverride?: PlatformName[];
  lookupContactAliasFn?: (alias: string) => Promise<string | null>;
  lookupIdentityMetaFn?: (params: {
    domain: string;
    label: string;
    suiVaultId: string;
  }) => Promise<CrossChainIdentityMeta | null>;
  findBindingFn?: (params: {
    chain: SecondaryChainId;
    network: string;
    handle: string;
    domain: string;
    gmailEmail?: string | null;
    suiVaultId?: string | null;
    suiAddress?: string | null;
  }) => Promise<CrossChainBindingRow | null>;
  checkVaultDeployedFn?: (params: {
    chain: SecondaryChainId;
    network: string;
    ownerAddress: string;
    vaultAddress: string;
  }) => Promise<boolean | null>;
}

const inMemoryBindingsByKey = new Map<string, CrossChainBindingRow>();

export function clearInMemoryCrossChainBindingsForTest(): void {
  inMemoryBindingsByKey.clear();
}

export function isValidSolanaBase58Address(raw: string | null | undefined): boolean {
  const clean = String(raw || '').trim();
  if (!clean || clean.startsWith('0x') || clean.startsWith('@') || clean.includes('.')) {
    return false;
  }
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(clean)) return false;
  try {
    return new PublicKey(clean).toBytes().length === 32;
  } catch {
    return false;
  }
}

export function shortCrossChainAddress(addr: string): string {
  const s = String(addr || '').trim();
  if (s.length <= 14) return s;
  return `${s.slice(0, 6)}…${s.slice(-6)}`;
}

export function normalizeSecondaryNetwork(
  chain: SecondaryChainId,
  rawNetwork?: string | null
): string {
  if (chain === 'stellar') {
    return normalizeStellarNetwork(rawNetwork || undefined, getStellarNetwork());
  }
  if (chain === 'evm' || chain === 'cardano') {
    return 'mainnet';
  }
  return normalizeSolanaCluster(rawNetwork || undefined, getSolanaCluster());
}

function normalizeHandleFromDomain(domain?: string | null, fallbackName?: string | null): {
  suinsName: string | null;
  handle: string | null;
} {
  const cleanDomain = String(domain || '').trim().toLowerCase();
  if (cleanDomain && cleanDomain.endsWith(`.${PLATFORM_PARENT}`)) {
    const label = extractSpokenLabel(cleanDomain);
    if (label) {
      return { suinsName: `${label}.${PLATFORM_PARENT}`, handle: label };
    }
  }
  const cleanFallback = String(fallbackName || '').trim().toLowerCase();
  if (cleanFallback) {
    const label = extractSpokenLabel(cleanFallback);
    if (label) {
      return {
        suinsName: `${label}.${PLATFORM_PARENT}`,
        handle: label,
      };
    }
  }
  return { suinsName: null, handle: null };
}

function indexBindingInMemory(row: CrossChainBindingRow): void {
  const prefix = `${row.chain}:${row.network}:`;
  const keys = [
    row.principal_key,
    row.gmail_email ? `gmail:${row.gmail_email}` : null,
    row.gmail_email,
    row.sui_address,
    row.sui_vault_id,
    row.suins_name,
    row.handle ? `handle:${row.handle}` : null,
    row.owner_address,
  ]
    .map((k) => String(k || '').trim().toLowerCase())
    .filter((k) => k.length >= 2);
  for (const k of keys) {
    inMemoryBindingsByKey.set(`${prefix}${k}`, row);
  }
}

function findBindingInMemory(params: {
  chain: SecondaryChainId;
  network: string;
  keys: ReadonlyArray<string | null | undefined>;
}): CrossChainBindingRow | null {
  const prefix = `${params.chain}:${params.network}:`;
  for (const raw of params.keys) {
    const k = String(raw || '').trim().toLowerCase();
    if (!k) continue;
    const hit = inMemoryBindingsByKey.get(`${prefix}${k}`);
    if (hit) return hit;
  }
  return null;
}

async function resolveCallerIdentityMetadata(user: UpsertCrossChainBindingInput['user']): Promise<CrossChainIdentityMeta> {
  const gmail = String(user.gmail || '').trim().toLowerCase() || null;
  const suiAddress =
    user.address && /^0x[0-9a-fA-F]{16,}$/.test(user.address.trim())
      ? user.address.trim().toLowerCase()
      : null;
  const suiVaultId =
    (user.agentId && /^0x[0-9a-fA-F]{16,}$/.test(user.agentId.trim())
      ? user.agentId.trim().toLowerCase()
      : null) ||
    (user.vaultId && /^0x[0-9a-fA-F]{16,}$/.test(user.vaultId.trim())
      ? user.vaultId.trim().toLowerCase()
      : null);

  let foundSuins: string | null = user.suinsName ? String(user.suinsName).trim().toLowerCase() : null;
  let foundAgentName: string | null = null;
  let foundVaultId: string | null = suiVaultId;
  let foundAddress: string | null = suiAddress;
  let foundGmail: string | null = gmail;

  const tryAgentQuery = async (col: string, val: string | null) => {
    if (!val || (foundSuins && foundVaultId && foundGmail)) return;
    try {
      const { data } = await sb
        .from('iwallet_user_agents')
        .select('user_address, agent_name, identity_id, suins_name, authorized_gmail')
        .ilike(col, val)
        .order('id', { ascending: false })
        .limit(1);
      const row = Array.isArray(data) ? data[0] : null;
      if (!row) return;
      if (!foundSuins && row.suins_name) foundSuins = String(row.suins_name).trim().toLowerCase();
      if (!foundAgentName && row.agent_name) foundAgentName = String(row.agent_name).trim().toLowerCase();
      if (!foundVaultId && row.identity_id) foundVaultId = String(row.identity_id).trim().toLowerCase();
      if (!foundAddress && row.user_address) foundAddress = String(row.user_address).trim().toLowerCase();
      if (!foundGmail && row.authorized_gmail) foundGmail = String(row.authorized_gmail).trim().toLowerCase();
    } catch {
      // non-fatal
    }
  };

  await tryAgentQuery('identity_id', suiVaultId);
  await tryAgentQuery('authorized_gmail', gmail);
  await tryAgentQuery('user_address', suiAddress);

  if (!foundSuins || !foundVaultId) {
    const tryUserRecord = async (col: string, val: string | null) => {
      if (!val || (foundSuins && foundVaultId)) return;
      try {
        const { data } = await sb
          .from('user_records')
          .select('user_address, gmail_email, iwallet_identity_id, iwallet_suins_name, iwallet_agent_name')
          .ilike(col, val)
          .order('updated_at', { ascending: false })
          .limit(1);
        const row = Array.isArray(data) ? data[0] : null;
        if (!row) return;
        if (!foundSuins && row.iwallet_suins_name) {
          foundSuins = String(row.iwallet_suins_name).trim().toLowerCase();
        }
        if (!foundAgentName && row.iwallet_agent_name) {
          foundAgentName = String(row.iwallet_agent_name).trim().toLowerCase();
        }
        if (!foundVaultId && row.iwallet_identity_id) {
          foundVaultId = String(row.iwallet_identity_id).trim().toLowerCase();
        }
        if (!foundAddress && row.user_address) {
          foundAddress = String(row.user_address).trim().toLowerCase();
        }
        if (!foundGmail && row.gmail_email) {
          foundGmail = String(row.gmail_email).trim().toLowerCase();
        }
      } catch {
        // non-fatal
      }
    };
    await tryUserRecord('gmail_email', gmail);
    await tryUserRecord('iwallet_identity_id', suiVaultId);
    await tryUserRecord('user_address', suiAddress);
  }

  const { suinsName, handle } = normalizeHandleFromDomain(foundSuins, foundAgentName);
  return {
    gmailEmail: foundGmail,
    suiAddress: foundAddress,
    suiVaultId: foundVaultId,
    suinsName,
    handle,
  };
}

/**
 * Durably binds an authenticated user's Stellar (`C...` Soroban Vault) or Solana
 * (`treasuryPda`) receiving vault to their canonical `<handle>.iwallet.sui` identity in D1.
 */
export async function upsertCrossChainVaultBinding(
  input: UpsertCrossChainBindingInput
): Promise<CrossChainBindingRow | null> {
  const chain = input.chain;
  const network = normalizeSecondaryNetwork(chain, input.network);
  const ownerAddress = String(input.ownerAddress || '').trim();
  const vaultAddress = String(input.vaultAddress || '').trim();
  const vaultPda = input.vaultPda ? String(input.vaultPda).trim() : null;

  if (chain === 'stellar') {
    if (
      (!isValidStellarAccountId(ownerAddress) && !isValidStellarContractId(ownerAddress)) ||
      !isValidStellarContractId(vaultAddress)
    ) {
      return null;
    }
  } else {
    if (!isValidSolanaBase58Address(ownerAddress) || !isValidSolanaBase58Address(vaultAddress)) {
      return null;
    }
  }

  const meta = await resolveCallerIdentityMetadata(input.user);
  const canonicalPrincipal =
    (meta.gmailEmail ? `gmail:${meta.gmailEmail}` : null) ||
    (meta.suiVaultId ? `vault:${meta.suiVaultId}` : null) ||
    (meta.suiAddress ? `addr:${meta.suiAddress}` : null) ||
    (input.user.sub ? `sub:${String(input.user.sub).trim().toLowerCase()}` : null);

  if (!canonicalPrincipal) return null;

  const row: CrossChainBindingRow = {
    id: `${chain}:${network}:${canonicalPrincipal}`,
    chain,
    network,
    principal_key: canonicalPrincipal,
    gmail_email: meta.gmailEmail,
    sui_address: meta.suiAddress,
    sui_vault_id: meta.suiVaultId,
    suins_name: meta.suinsName,
    handle: meta.handle,
    owner_address: ownerAddress,
    vault_address: vaultAddress,
    vault_pda: vaultPda,
    updated_at: new Date().toISOString(),
  };

  indexBindingInMemory(row);

  try {
    await sb
      .from('cross_chain_vault_bindings')
      .upsert(row, { onConflict: 'id' });
  } catch (err) {
    console.warn(
      `[CrossChainDirectory] Non-fatal D1 upsert failure for ${row.id}:`,
      err instanceof Error ? err.message : String(err)
    );
  }

  return row;
}

/**
 * Convenience helper: derives the deterministic Stellar Soroban `C...` Vault address for
 * `(ownerAddress, network)` from the configured Factory ID and persists the binding to D1.
 */
export async function bindStellarVaultForAuthenticatedUser(params: {
  ownerAddress: string;
  network?: string | null;
  user: UpsertCrossChainBindingInput['user'];
}): Promise<CrossChainBindingRow | null> {
  const network = normalizeStellarNetwork(params.network || undefined, getStellarNetwork());
  const envCfg = getStellarEnvironmentConfig(network);
  if (
    !envCfg.factoryContractId ||
    (!isValidStellarAccountId(params.ownerAddress) && !isValidStellarContractId(params.ownerAddress))
  ) {
    return null;
  }
  const { deriveStellarVaultContractId } = await import('../stellar/stellar-vault.service.js');
  const vaultAddress = deriveStellarVaultContractId(
    envCfg.factoryContractId,
    params.ownerAddress.trim(),
    envCfg.networkPassphrase
  );
  return upsertCrossChainVaultBinding({
    chain: 'stellar',
    network,
    ownerAddress: params.ownerAddress.trim(),
    vaultAddress,
    user: params.user,
  });
}

/**
 * Convenience helper: derives the deterministic Solana Vault & Treasury PDAs for
 * `(ownerAddress, cluster)` from the configured Vault Program ID and persists to D1.
 */
export async function bindSolanaVaultForAuthenticatedUser(params: {
  ownerAddress: string;
  cluster?: string | null;
  user: UpsertCrossChainBindingInput['user'];
}): Promise<CrossChainBindingRow | null> {
  const cluster = normalizeSolanaCluster(params.cluster || undefined, getSolanaCluster());
  if (!isValidSolanaBase58Address(params.ownerAddress)) {
    return null;
  }
  const ownerPk = new PublicKey(params.ownerAddress.trim());
  const programId = getSolanaVaultProgramId(cluster);
  if (!programId) {
    // $0-Deployment Solana Mainnet mode: bind the user's non-custodial base58 account directly
    return upsertCrossChainVaultBinding({
      chain: 'solana',
      network: cluster,
      ownerAddress: ownerPk.toBase58(),
      vaultAddress: ownerPk.toBase58(),
      vaultPda: null,
      user: params.user,
    });
  }
  const { deriveSolanaVaultPdas } = await import('../solana/solana-vault.service.js');
  const { vaultPda, treasuryPda } = deriveSolanaVaultPdas(programId, ownerPk);
  return upsertCrossChainVaultBinding({
    chain: 'solana',
    network: cluster,
    ownerAddress: ownerPk.toBase58(),
    vaultAddress: treasuryPda.toBase58(),
    vaultPda: vaultPda.toBase58(),
    user: params.user,
  });
}

/**
 * Binds ONE $0-deployment checksummed 20-byte EVM address (`0x...`) to `@username` across
 * Polygon, Base, BNB Smart Chain, and Arbitrum One simultaneously.
 */
export async function bindEvmAccountForAuthenticatedUser(params: {
  evmAddress: string;
  smartAccountAddress?: string | null;
  user: UpsertCrossChainBindingInput['user'];
}): Promise<CrossChainBindingRow | null> {
  if (!isValidEvmAddress(params.evmAddress)) {
    return null;
  }
  const checksumOwner = toChecksumEvmAddress(params.evmAddress);
  const checksumVault =
    params.smartAccountAddress && isValidEvmAddress(params.smartAccountAddress)
      ? toChecksumEvmAddress(params.smartAccountAddress)
      : checksumOwner;
  return upsertCrossChainVaultBinding({
    chain: 'evm',
    network: 'mainnet',
    ownerAddress: checksumOwner,
    vaultAddress: checksumVault,
    vaultPda: checksumVault !== checksumOwner ? checksumVault : null,
    user: params.user,
  });
}

/**
 * Binds ONE $0-deployment Cardano Mainnet payment address (`addr1...`) to `@username`.
 */
export async function bindCardanoAccountForAuthenticatedUser(params: {
  cardanoAddress: string;
  user: UpsertCrossChainBindingInput['user'];
}): Promise<CrossChainBindingRow | null> {
  const norm = normalizeCardanoMainnetAddress(params.cardanoAddress);
  if (!norm) {
    return null;
  }
  return upsertCrossChainVaultBinding({
    chain: 'cardano',
    network: 'mainnet',
    ownerAddress: norm.address,
    vaultAddress: norm.address,
    vaultPda: null,
    user: params.user,
  });
}

/**
 * Hydrates a user's bound Stellar or Solana owner & vault from D1 (fallback after memory/tmp).
 */
export async function lookupCrossChainBindingForUser(params: {
  chain: SecondaryChainId;
  network?: string | null;
  keys: ReadonlyArray<string | null | undefined>;
}): Promise<CrossChainBindingRow | null> {
  const network = normalizeSecondaryNetwork(params.chain, params.network);
  const cleanKeys = Array.from(
    new Set(
      params.keys
        .map((k) => String(k || '').trim().toLowerCase())
        .filter((k) => k.length >= 2)
    )
  );
  if (cleanKeys.length === 0) return null;

  const memHit = findBindingInMemory({
    chain: params.chain,
    network,
    keys: cleanKeys.flatMap((k) =>
      k.includes('@') && !k.startsWith('@')
        ? [k, `gmail:${k}`]
        : k.startsWith('0x')
          ? [k, `vault:${k}`, `addr:${k}`]
          : [k, `handle:${extractSpokenLabel(k)}`]
    ),
  });
  if (memHit) return memHit;

  const tryCol = async (col: string, val: string): Promise<CrossChainBindingRow | null> => {
    try {
      const { data, error } = await sb
        .from('cross_chain_vault_bindings')
        .select('*')
        .eq('chain', params.chain)
        .eq('network', network)
        .ilike(col, val)
        .order('updated_at', { ascending: false })
        .limit(1);
      if (error || !Array.isArray(data) || !data[0]) return null;
      const row = data[0] as CrossChainBindingRow;
      indexBindingInMemory(row);
      return row;
    } catch {
      return null;
    }
  };

  for (const k of cleanKeys) {
    if (k.includes('@') && !k.startsWith('@')) {
      const byGmail = await tryCol('gmail_email', k);
      if (byGmail) return byGmail;
      const byPrincipal = await tryCol('principal_key', `gmail:${k}`);
      if (byPrincipal) return byPrincipal;
    } else if (k.startsWith('0x')) {
      const byVault = await tryCol('sui_vault_id', k);
      if (byVault) return byVault;
      const byAddr = await tryCol('sui_address', k);
      if (byAddr) return byAddr;
    } else if (k.endsWith(`.${PLATFORM_PARENT}`)) {
      const bySuins = await tryCol('suins_name', k);
      if (bySuins) return bySuins;
      const lbl = extractSpokenLabel(k);
      if (lbl) {
        const byHandle = await tryCol('handle', lbl);
        if (byHandle) return byHandle;
      }
    } else {
      const lbl = extractSpokenLabel(k);
      if (lbl) {
        const byHandle = await tryCol('handle', lbl);
        if (byHandle) return byHandle;
      }
    }
  }

  return null;
}

async function defaultLookupIdentityMetaForPlatformHandle(params: {
  domain: string;
  label: string;
  suiVaultId: string;
}): Promise<CrossChainIdentityMeta | null> {
  const cleanDomain = params.domain.trim().toLowerCase();
  const cleanVault = params.suiVaultId.trim().toLowerCase();
  const cleanLabel = params.label.trim().toLowerCase();

  let gmailEmail: string | null = null;
  let suiAddress: string | null = null;
  let suiVaultId: string | null = cleanVault || null;

  try {
    const { data } = await sb
      .from('iwallet_user_agents')
      .select('user_address, identity_id, suins_name, authorized_gmail')
      .ilike('suins_name', cleanDomain)
      .order('id', { ascending: false })
      .limit(1);
    const row = Array.isArray(data) ? data[0] : null;
    if (row) {
      if (row.authorized_gmail) gmailEmail = String(row.authorized_gmail).trim().toLowerCase();
      if (row.user_address) suiAddress = String(row.user_address).trim().toLowerCase();
      if (row.identity_id) suiVaultId = String(row.identity_id).trim().toLowerCase();
    }
  } catch {
    // non-fatal
  }

  if ((!gmailEmail || !suiAddress) && cleanVault) {
    try {
      const { data } = await sb
        .from('iwallet_user_agents')
        .select('user_address, identity_id, authorized_gmail')
        .ilike('identity_id', cleanVault)
        .order('id', { ascending: false })
        .limit(1);
      const row = Array.isArray(data) ? data[0] : null;
      if (row) {
        if (!gmailEmail && row.authorized_gmail) {
          gmailEmail = String(row.authorized_gmail).trim().toLowerCase();
        }
        if (!suiAddress && row.user_address) {
          suiAddress = String(row.user_address).trim().toLowerCase();
        }
      }
    } catch {
      // non-fatal
    }
  }

  if (!gmailEmail || !suiAddress) {
    try {
      const { data } = await sb
        .from('user_records')
        .select('user_address, gmail_email, iwallet_identity_id')
        .ilike('iwallet_suins_name', cleanDomain)
        .order('updated_at', { ascending: false })
        .limit(1);
      const row = Array.isArray(data) ? data[0] : null;
      if (row) {
        if (!gmailEmail && row.gmail_email) {
          gmailEmail = String(row.gmail_email).trim().toLowerCase();
        }
        if (!suiAddress && row.user_address) {
          suiAddress = String(row.user_address).trim().toLowerCase();
        }
        if (!suiVaultId && row.iwallet_identity_id) {
          suiVaultId = String(row.iwallet_identity_id).trim().toLowerCase();
        }
      }
    } catch {
      // non-fatal
    }
  }

  if (!gmailEmail) {
    try {
      const { data } = await sb
        .from('suins_reserved_subnames')
        .select('reserved_for_gmail, reserved_for_address, mainnet_target_address')
        .ilike('subname', cleanLabel)
        .limit(1);
      const row = Array.isArray(data) ? data[0] : null;
      if (row) {
        if (row.reserved_for_gmail) {
          gmailEmail = String(row.reserved_for_gmail).trim().toLowerCase();
        }
        if (!suiAddress && row.reserved_for_address) {
          suiAddress = String(row.reserved_for_address).trim().toLowerCase();
        }
      }
    } catch {
      // non-fatal
    }
  }

  return {
    gmailEmail,
    suiAddress,
    suiVaultId,
    suinsName: cleanDomain,
    handle: cleanLabel,
  };
}

async function defaultFindBindingForRecipient(params: {
  chain: SecondaryChainId;
  network: string;
  handle: string;
  domain: string;
  gmailEmail?: string | null;
  suiVaultId?: string | null;
  suiAddress?: string | null;
}): Promise<CrossChainBindingRow | null> {
  const keys = [
    params.domain,
    params.handle,
    params.gmailEmail,
    params.suiVaultId,
    params.suiAddress,
  ].filter(Boolean) as string[];

  const d1Row = await lookupCrossChainBindingForUser({
    chain: params.chain,
    network: params.network,
    keys,
  });
  if (d1Row) return d1Row;

  // In-process / tmp-file fallback when a user bound in the same server instance prior to D1 persistence
  if (params.chain === 'stellar') {
    const {
      resolveBoundStellarOwnerForUser,
      deriveStellarVaultContractId,
    } = await import('../stellar/stellar-vault.service.js');
    const owner = resolveBoundStellarOwnerForUser(keys);
    const envCfg = getStellarEnvironmentConfig(params.network as StellarNetworkId);
    if (owner && envCfg.factoryContractId && envCfg.networkPassphrase) {
      const vaultAddress = deriveStellarVaultContractId(
        envCfg.factoryContractId,
        owner,
        envCfg.networkPassphrase
      );
      return {
        id: `stellar:${params.network}:tmp:${params.handle}`,
        chain: 'stellar',
        network: params.network,
        principal_key: params.gmailEmail ? `gmail:${params.gmailEmail}` : `handle:${params.handle}`,
        gmail_email: params.gmailEmail || null,
        sui_address: params.suiAddress || null,
        sui_vault_id: params.suiVaultId || null,
        suins_name: params.domain,
        handle: params.handle,
        owner_address: owner,
        vault_address: vaultAddress,
        vault_pda: null,
      };
    }
  } else if (params.chain === 'solana') {
    const {
      resolveBoundSolanaOwnerForUser,
      deriveSolanaVaultPdas,
    } = await import('../solana/solana-vault.service.js');
    const owner = resolveBoundSolanaOwnerForUser(keys);
    const programId = getSolanaVaultProgramId(params.network as SolanaClusterId);
    if (owner && programId && isValidSolanaBase58Address(owner)) {
      const ownerPk = new PublicKey(owner);
      const { vaultPda, treasuryPda } = deriveSolanaVaultPdas(programId, ownerPk);
      return {
        id: `solana:${params.network}:tmp:${params.handle}`,
        chain: 'solana',
        network: params.network,
        principal_key: params.gmailEmail ? `gmail:${params.gmailEmail}` : `handle:${params.handle}`,
        gmail_email: params.gmailEmail || null,
        sui_address: params.suiAddress || null,
        sui_vault_id: params.suiVaultId || null,
        suins_name: params.domain,
        handle: params.handle,
        owner_address: ownerPk.toBase58(),
        vault_address: treasuryPda.toBase58(),
        vault_pda: vaultPda.toBase58(),
      };
    }
  }

  return null;
}

/**
 * Unified cross-chain recipient resolver for `@username` (`<username>.iwallet.sui`),
 * saved contact aliases, and native addresses across Sui, Stellar, and Solana.
 *
 * Guarantees:
 * - Same canonical `<username>.iwallet.sui` identity resolves to the recipient's
 *   Sui Vault (`0x...`), Stellar Soroban Vault (`C...`), or Solana Treasury PDA (base58).
 * - Strict `(chain, network)` isolation: Testnet/Devnet bindings never leak into Mainnet.
 * - Cross-chain raw-address mixups (e.g. pasting a `0x...` Sui address into a Stellar send)
 *   return a clear, actionable error instead of sending into a wrong address format.
 */
export async function resolveCrossChainRecipient(params: {
  rawRecipient: string;
  chain: CrossChainId;
  network?: string | null;
  user?: AuthUser | null;
  selfVaultId?: string | null;
  deps?: CrossChainResolveDeps;
}): Promise<CrossChainRecipientResolution> {
  const raw = String(params.rawRecipient || '').trim();
  const chain = params.chain;

  if (chain === 'sui') {
    const network = String(params.network || process.env.SUI_NETWORK || 'mainnet').toLowerCase();
    if (!raw) {
      return { status: 'invalid', chain: 'sui', network, message: 'Recipient address or @username is required.' };
    }
    const resolvePlatformFn = params.deps?.resolvePlatformFn
      ? params.deps.resolvePlatformFn
      : params.deps?.resolveSuiNsFn
        ? (r: string) =>
            resolvePlatformRecipient(r, {
              resolveFn: params.deps!.resolveSuiNsFn,
              entriesOverride: params.deps?.entriesOverride,
            })
        : undefined;
    const res = await resolveTransferRecipient(raw, {
      selfVaultId: params.selfVaultId,
      resolvePlatformFn,
      entriesOverride: params.deps?.entriesOverride,
    });
    if (res.status === 'platform_exact') {
      return {
        status: 'resolved',
        chain: 'sui',
        network,
        isPlatformUser: true,
        label: res.label,
        handle: `@${res.label}`,
        domain: res.domain,
        targetAddress: res.targetAddress,
        ownerAddress: null,
        shortAddress: shortCrossChainAddress(res.targetAddress),
        displayLabel: `@${res.label} (${res.domain})`,
        vaultDeployed: res.isIWalletVault,
      };
    }
    if (res.status === 'address' || res.status === 'external_suins') {
      return {
        status: 'raw_address',
        chain: 'sui',
        network,
        isPlatformUser: false,
        targetAddress: res.targetAddress,
        shortAddress: shortCrossChainAddress(res.targetAddress),
        displayLabel: res.displayLabel,
      };
    }
    if (res.status === 'platform_fuzzy') {
      return {
        status: 'fuzzy_onchain',
        chain: 'sui',
        network,
        label: res.label,
        candidateDomain: res.candidateDomain,
        suggestions: res.suggestions.map((s) => ({
          label: s.label,
          domain: s.name,
          spelledDash: s.spelled.spelledDash,
          score: s.score,
        })),
        message: `No exact user "@${res.label}" found. Did you mean ${res.suggestions
          .map((s) => `@${s.label} (${s.name})`)
          .join(', ')}?`,
      };
    }
    if (res.status === 'invalid_address') {
      return {
        status: 'invalid',
        chain: 'sui',
        network,
        message: res.message,
      };
    }
    return {
      status: 'not_found',
      chain: 'sui',
      network,
      label: res.label,
      candidateDomain: res.candidateDomain,
      message: `Platform user "${raw}" (${res.candidateDomain}) was not found on SuiNS.`,
    };
  }

  const evmKind = chain === 'evm' ? 'evm' : normalizeEvmChainId(chain);
  const storageChain: SecondaryChainId =
    evmKind !== null ? 'evm' : (chain as 'stellar' | 'solana' | 'cardano');
  const network = normalizeSecondaryNetwork(storageChain, params.network);
  const chainLabel =
    chain === 'stellar'
      ? 'Stellar'
      : chain === 'solana'
        ? 'Solana'
        : chain === 'cardano'
          ? 'Cardano'
          : chain === 'polygon'
            ? 'Polygon'
            : chain === 'base'
              ? 'Base'
              : chain === 'bnb'
                ? 'BNB Chain'
                : chain === 'arbitrum'
                  ? 'Arbitrum'
                  : 'EVM';

  if (!raw) {
    return {
      status: 'invalid',
      chain,
      network,
      message: `Recipient @username or ${chainLabel} address is required.`,
    };
  }

  // 1. Direct native address fast-path
  if (storageChain === 'evm') {
    if (isValidEvmAddress(raw)) {
      const canonical = toChecksumEvmAddress(raw);
      const short = shortCrossChainAddress(canonical);
      return {
        status: 'raw_address',
        chain,
        network,
        isPlatformUser: false,
        targetAddress: canonical,
        shortAddress: short,
        displayLabel: short,
      };
    }
    if (/^0x[0-9a-fA-F]{41,}$/.test(raw)) {
      return {
        status: 'invalid',
        chain,
        network,
        message: `That is a 32-byte Sui address, not a 20-byte ${chainLabel} EVM address. Enter a @username (e.g. @david) or a 0x… (40-hex) EVM address.`,
      };
    }
    if (isValidStellarAccountId(raw) || isValidStellarContractId(raw)) {
      return {
        status: 'invalid',
        chain,
        network,
        message: `That is a Stellar address, not a ${chainLabel} EVM address.`,
      };
    }
    if (isValidSolanaBase58Address(raw)) {
      return {
        status: 'invalid',
        chain,
        network,
        message: `That looks like a Solana address, not a ${chainLabel} EVM address.`,
      };
    }
    if (isValidCardanoMainnetAddress(raw)) {
      return {
        status: 'invalid',
        chain,
        network,
        message: `That is a Cardano address, not a ${chainLabel} EVM address.`,
      };
    }
  } else if (chain === 'cardano') {
    const cardanoNorm = normalizeCardanoMainnetAddress(raw);
    if (cardanoNorm) {
      const short = shortCrossChainAddress(cardanoNorm.address);
      return {
        status: 'raw_address',
        chain: 'cardano',
        network,
        isPlatformUser: false,
        targetAddress: cardanoNorm.address,
        shortAddress: short,
        displayLabel: short,
      };
    }
    if (raw.toLowerCase().startsWith('addr_test1')) {
      return {
        status: 'invalid',
        chain: 'cardano',
        network,
        message:
          'That is a Cardano Testnet (addr_test1…) address. Enter a Cardano Mainnet (addr1…) address or @username.',
      };
    }
    if (raw.toLowerCase().startsWith('stake1')) {
      return {
        status: 'invalid',
        chain: 'cardano',
        network,
        message:
          'That is a Cardano stake/reward address (stake1…), not a payment address. Enter an addr1… payment address or @username.',
      };
    }
    if (/^0x[0-9a-fA-F]{16,}$/.test(raw)) {
      return {
        status: 'invalid',
        chain: 'cardano',
        network,
        message:
          'That is a 0x Sui/EVM address, not a Cardano address. Enter a @username (e.g. @david) or a Cardano addr1… address.',
      };
    }
    if (isValidStellarAccountId(raw) || isValidStellarContractId(raw)) {
      return {
        status: 'invalid',
        chain: 'cardano',
        network,
        message:
          'That is a Stellar address, not a Cardano address. Enter a @username or a Cardano addr1… address.',
      };
    }
    if (isValidSolanaBase58Address(raw)) {
      return {
        status: 'invalid',
        chain: 'cardano',
        network,
        message:
          'That looks like a Solana address, not a Cardano address. Enter a @username or a Cardano addr1… address.',
      };
    }
  } else if (chain === 'stellar') {
    if (isValidStellarAccountId(raw) || isValidStellarContractId(raw)) {
      const short = shortCrossChainAddress(raw);
      return {
        status: 'raw_address',
        chain: 'stellar',
        network,
        isPlatformUser: false,
        targetAddress: raw,
        shortAddress: short,
        displayLabel: short,
      };
    }
    if (/^0x[0-9a-fA-F]{16,}$/.test(raw)) {
      return {
        status: 'invalid',
        chain: 'stellar',
        network,
        message:
          'That is a 0x Sui address, not a Stellar address. Enter a @username (e.g. @david or david.iwallet.sui) or a Stellar G.../C... address.',
      };
    }
    if (isValidSolanaBase58Address(raw)) {
      return {
        status: 'invalid',
        chain: 'stellar',
        network,
        message:
          'That looks like a Solana address, not a Stellar address. Enter a @username (e.g. @david) or a Stellar G.../C... address.',
      };
    }
  } else if (chain === 'solana') {
    if (isValidSolanaBase58Address(raw)) {
      const canonical = new PublicKey(raw).toBase58();
      const short = shortCrossChainAddress(canonical);
      return {
        status: 'raw_address',
        chain: 'solana',
        network,
        isPlatformUser: false,
        targetAddress: canonical,
        shortAddress: short,
        displayLabel: short,
      };
    }
    if (/^0x[0-9a-fA-F]{16,}$/.test(raw)) {
      return {
        status: 'invalid',
        chain: 'solana',
        network,
        message:
          'That is a 0x Sui address, not a Solana address. Enter a @username (e.g. @david or david.iwallet.sui) or a base58 Solana address.',
      };
    }
    if (isValidStellarAccountId(raw) || isValidStellarContractId(raw)) {
      return {
        status: 'invalid',
        chain: 'solana',
        network,
        message:
          'That is a Stellar address, not a Solana address. Enter a @username (e.g. @david) or a base58 Solana address.',
      };
    }
  }

  // 2. Optional saved contact alias resolution (e.g. "my brother" -> "@david")
  let candidate = raw;
  let matchedAlias: string | null = null;
  if (!raw.startsWith('@') && !raw.toLowerCase().endsWith('.sui')) {
    const aliasLookup =
      params.deps?.lookupContactAliasFn ??
      (params.user
        ? async (q: string) => {
            const { resolveContactAliasFromMemoryDb } = await import(
              '../mcp/tools/transfer-coin.tool.js'
            );
            return resolveContactAliasFromMemoryDb(q, params.user!).catch(() => null);
          }
        : null);
    if (aliasLookup) {
      const hit = await aliasLookup(raw).catch(() => null);
      if (hit && hit.trim()) {
        matchedAlias = raw;
        candidate = hit.trim();
        // If contact alias directly stores a native address for this chain, honor it!
        if (
          chain === 'stellar' &&
          (isValidStellarAccountId(candidate) || isValidStellarContractId(candidate))
        ) {
          const short = shortCrossChainAddress(candidate);
          return {
            status: 'raw_address',
            chain: 'stellar',
            network,
            isPlatformUser: false,
            targetAddress: candidate,
            shortAddress: short,
            displayLabel: `${matchedAlias} (${short})`,
          };
        }
        if (storageChain === 'evm' && isValidEvmAddress(candidate)) {
          const canonical = toChecksumEvmAddress(candidate);
          const short = shortCrossChainAddress(canonical);
          return {
            status: 'raw_address',
            chain,
            network,
            isPlatformUser: false,
            targetAddress: canonical,
            shortAddress: short,
            displayLabel: `${matchedAlias} (${short})`,
          };
        }
        if (chain === 'solana' && isValidSolanaBase58Address(candidate)) {
          const canonical = new PublicKey(candidate).toBase58();
          const short = shortCrossChainAddress(canonical);
          return {
            status: 'raw_address',
            chain: 'solana',
            network,
            isPlatformUser: false,
            targetAddress: canonical,
            shortAddress: short,
            displayLabel: `${matchedAlias} (${short})`,
          };
        }
        if (chain === 'cardano') {
          const cardanoNorm = normalizeCardanoMainnetAddress(candidate);
          if (cardanoNorm) {
            const short = shortCrossChainAddress(cardanoNorm.address);
            return {
              status: 'raw_address',
              chain: 'cardano',
              network,
              isPlatformUser: false,
              targetAddress: cardanoNorm.address,
              shortAddress: short,
              displayLabel: `${matchedAlias} (${short})`,
            };
          }
        }
      }
    }
  }

  // 3. Resolve canonical @username / <label>.iwallet.sui on SuiNS
  const platformRes: PlatformRecipientResolution = params.deps?.resolvePlatformFn
    ? await params.deps.resolvePlatformFn(candidate)
    : await resolvePlatformRecipient(candidate, {
        resolveFn: params.deps?.resolveSuiNsFn,
        entriesOverride: params.deps?.entriesOverride,
      });

  if (platformRes.status === 'fuzzy_onchain') {
    const suggestions = platformRes.suggestions.map((s) => ({
      label: s.label,
      domain: s.name,
      spelledDash: s.spelled.spelledDash,
      score: s.score,
    }));
    return {
      status: 'fuzzy_onchain',
      chain,
      network,
      label: platformRes.label,
      candidateDomain: platformRes.candidateDomain,
      suggestions,
      message: `No exact platform user "@${platformRes.label}" found. Did you mean ${suggestions
        .map((s) => `@${s.label} (${s.domain})`)
        .join(', ')}?`,
    };
  }

  if (platformRes.status === 'not_found') {
    return {
      status: 'not_found',
      chain,
      network,
      label: platformRes.label,
      candidateDomain: platformRes.candidateDomain,
      message: `Platform user "${raw}" (${platformRes.candidateDomain}) was not found on iWallet. Check the @username or provide a ${chainLabel} address directly.`,
    };
  }

  const label = platformRes.label;
  const domain = platformRes.domain;
  const suiVaultId = platformRes.targetAddress;

  // 4. Hydrate recipient identity metadata & find their strictly network-matched chain binding
  const identityMeta = params.deps?.lookupIdentityMetaFn
    ? await params.deps.lookupIdentityMetaFn({ domain, label, suiVaultId })
    : await defaultLookupIdentityMetaForPlatformHandle({ domain, label, suiVaultId });

  const binding = params.deps?.findBindingFn
    ? await params.deps.findBindingFn({
        chain: storageChain,
        network,
        handle: label,
        domain,
        gmailEmail: identityMeta?.gmailEmail,
        suiVaultId: identityMeta?.suiVaultId || suiVaultId,
        suiAddress: identityMeta?.suiAddress,
      })
    : await defaultFindBindingForRecipient({
        chain: storageChain,
        network,
        handle: label,
        domain,
        gmailEmail: identityMeta?.gmailEmail,
        suiVaultId: identityMeta?.suiVaultId || suiVaultId,
        suiAddress: identityMeta?.suiAddress,
      });

  if (!binding || !binding.vault_address) {
    return {
      status: 'chain_vault_not_activated',
      chain: storageChain,
      network,
      label,
      handle: `@${label}`,
      domain,
      matchedAlias,
      message: `@${label} (${domain}) hasn't linked a ${chainLabel} ${network} account yet. Ask them to sign into iWallet once to enable $0-deploy ${chainLabel} receiving for @${label}.`,
    };
  }

  const targetAddress = binding.vault_address.trim();
  const validTarget =
    storageChain === 'evm'
      ? isValidEvmAddress(targetAddress)
      : storageChain === 'cardano'
        ? isValidCardanoMainnetAddress(targetAddress)
        : storageChain === 'stellar'
          ? isValidStellarContractId(targetAddress) || isValidStellarAccountId(targetAddress)
          : isValidSolanaBase58Address(targetAddress);

  if (!validTarget) {
    return {
      status: 'chain_vault_not_activated',
      chain: storageChain,
      network,
      label,
      handle: `@${label}`,
      domain,
      matchedAlias,
      message: `@${label} (${domain}) does not have a valid ${chainLabel} ${network} address bound yet.`,
    };
  }

  let vaultDeployed: boolean | null = null;
  if (params.deps?.checkVaultDeployedFn) {
    vaultDeployed = await params.deps
      .checkVaultDeployedFn({
        chain: storageChain,
        network,
        ownerAddress: binding.owner_address,
        vaultAddress: targetAddress,
      })
      .catch(() => null);
  }

  const shortAddress = shortCrossChainAddress(targetAddress);
  return {
    status: 'resolved',
    chain,
    network,
    isPlatformUser: true,
    label,
    handle: `@${label}`,
    domain,
    targetAddress,
    ownerAddress: binding.owner_address,
    vaultPda: binding.vault_pda || null,
    shortAddress,
    displayLabel: `@${label} (${shortAddress})`,
    vaultDeployed,
    matchedAlias,
  };
}
