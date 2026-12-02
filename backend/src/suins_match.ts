import { sb } from './supabase.js';
import { normalizeUnifiedNameLabel, phoneticSkeleton } from './user_data.js';

export const PLATFORM_PARENT = (process.env.SUINS_PARENT_DOMAIN || 'iwallet.sui')
  .trim()
  .toLowerCase();

const ZERO_SUI_ADDRESS = '0x' + '0'.repeat(64);
const PLATFORM_CACHE_TTL_MS = 20_000;
const ONCHAIN_VERIFY_CONCURRENCY = 6;

export interface PlatformName {
  /** Full SuiNS name, e.g. `david.iwallet.sui` */
  name: string;
  /** Leaf label, e.g. `david` */
  label: string;
  /** On-chain verified target address (`IIdentityV2` object ID or Sui address) */
  address: string | null;
  /** Other spoken handles for the same account (agent names, call names, pronunciations) */
  aliases: string[];
  source: string;
  /** True only when verified live on Sui Testnet SuiNS */
  onChainVerified?: boolean;
  /** True when the on-chain target address is a matching IIdentityV2 vault object */
  isIWalletVault?: boolean;
}

export interface PlatformNameMatch extends PlatformName {
  /** 0..1, higher is closer */
  score: number;
  reason: 'exact' | 'phonetic' | 'alias' | 'similar';
}

export interface OnChainPlatformUser {
  username: string;
  handle: string;
  domain: string;
  identityId: string;
  callName: string | null;
  spelled: string;
  isSelf: boolean;
  isIWalletVault: boolean;
  onChainVerified: true;
}

export interface SpelledUsername {
  label: string;
  domain: string;
  /** Hyphenated uppercase letters for display, e.g. `D-A-V-I-D` */
  spelledDash: string;
  /** Comma-separated uppercase letters for clear TTS speech, e.g. `D, A, V, I, D` */
  spelledSpeech: string;
}

export interface SuiNSResolveResultLike {
  found: boolean;
  name: string;
  targetAddress: string | null;
  isIWalletVault: boolean;
}

export type PlatformRecipientResolution =
  | {
      status: 'exact_onchain';
      label: string;
      domain: string;
      targetAddress: string;
      isIWalletVault: boolean;
      spelled: SpelledUsername;
    }
  | {
      status: 'fuzzy_onchain';
      label: string;
      candidateDomain: string;
      suggestions: Array<PlatformNameMatch & { spelled: SpelledUsername }>;
    }
  | {
      status: 'not_found';
      label: string;
      candidateDomain: string;
    };

let cachedOnChainSubnames: { expiresAt: number; items: PlatformName[] } | null = null;
let inFlightDirectoryLoad: Promise<PlatformName[]> | null = null;

export function invalidatePlatformUsersCache(): void {
  cachedOnChainSubnames = null;
}

const isPlatformName = (n?: string | null): n is string =>
  !!n && n.toLowerCase().endsWith(`.${PLATFORM_PARENT}`);

const isValidNonZeroAddress = (addr?: string | null): addr is string =>
  Boolean(addr && /^0x[0-9a-fA-F]{16,}$/.test(addr.trim()) && !/^0x0+$/i.test(addr.trim()));

async function safeAll<T>(table: string, columns: string): Promise<T[]> {
  try {
    const { data, error } = await sb.from(table).select(columns);
    if (error) return [];
    return (data || []) as unknown as T[];
  } catch {
    return [];
  }
}

/** Strips `@`, `.sui`, `.iwallet.sui` so only the spoken/typed label remains. */
export function extractSpokenLabel(raw: string): string {
  const cleaned = (raw || '')
    .trim()
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(new RegExp(`\\.${PLATFORM_PARENT.replace(/\./g, '\\.')}$`, 'i'), '')
    .replace(/\.iwallet\.sui$/i, '')
    .replace(/\.iwallet$/i, '')
    .replace(/\.sui$/i, '');
  const { label } = normalizeUnifiedNameLabel(cleaned, PLATFORM_PARENT);
  return label || cleaned.replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '');
}

/** Spells out a username letter-by-letter for both screen display and TTS voice clarity. */
export function spellOutUsername(rawLabel: string, fullDomain?: string): SpelledUsername {
  const label = extractSpokenLabel(rawLabel);
  const domain = (fullDomain || (label ? `${label}.${PLATFORM_PARENT}` : '')).trim().toLowerCase();
  const tokens = label
    .toUpperCase()
    .split('')
    .filter(Boolean)
    .map((ch) => (ch === '-' ? 'dash' : ch));
  return {
    label,
    domain,
    spelledDash: tokens.join('-'),
    spelledSpeech: tokens.join(', '),
  };
}

/**
 * Verifies candidate platform records strictly against on-chain SuiNS records.
 * Any record whose `.iwallet.sui` subdomain does not resolve on-chain to a live
 * non-zero Sui target address is excluded.
 */
export async function verifyPlatformCandidatesOnChain(
  candidates: PlatformName[],
  resolveFn: (domain: string) => Promise<SuiNSResolveResultLike | null>
): Promise<PlatformName[]> {
  const verified: PlatformName[] = [];
  for (let i = 0; i < candidates.length; i += ONCHAIN_VERIFY_CONCURRENCY) {
    const batch = candidates.slice(i, i + ONCHAIN_VERIFY_CONCURRENCY);
    const resolvedBatch = await Promise.all(
      batch.map(async (entry) => {
        try {
          const onChain = await resolveFn(entry.name);
          if (
            !onChain?.found ||
            !isValidNonZeroAddress(onChain.targetAddress) ||
            onChain.targetAddress.toLowerCase() === ZERO_SUI_ADDRESS
          ) {
            return null;
          }
          return {
            ...entry,
            name: (onChain.name || entry.name).trim().toLowerCase(),
            address: onChain.targetAddress.trim().toLowerCase(),
            onChainVerified: true,
            isIWalletVault: Boolean(onChain.isIWalletVault),
          } satisfies PlatformName;
        } catch {
          return null;
        }
      })
    );
    for (const item of resolvedBatch) {
      if (item) verified.push(item);
    }
  }
  return verified;
}

export function mergePlatformCandidates(
  dbCandidates: PlatformName[],
  discoveredDomainNames: string[]
): PlatformName[] {
  const byName = new Map<string, PlatformName>();
  for (const c of dbCandidates) {
    byName.set(c.name.trim().toLowerCase(), c);
  }
  for (const rawDomain of discoveredDomainNames) {
    if (!isPlatformName(rawDomain)) continue;
    const key = rawDomain.trim().toLowerCase();
    if (byName.has(key)) continue;
    const label = key.slice(0, -(PLATFORM_PARENT.length + 1));
    if (!label || label.includes('.')) continue;
    byName.set(key, {
      name: key,
      label,
      address: null,
      aliases: [],
      source: 'suins_onchain_events',
    });
  }
  return [...byName.values()];
}

async function loadOnChainSubdomainCandidatesFromGraphQL(): Promise<string[]> {
  try {
    const { DEFAULT_IWALLET_SUINS_PARENT_NFT_ID, ensurePlatformParentSuiNS } = await import(
      './iwallet_zk.js'
    );
    let parentNftId = DEFAULT_IWALLET_SUINS_PARENT_NFT_ID;
    if (!parentNftId || !parentNftId.startsWith('0x')) {
      const parentInfo = await ensurePlatformParentSuiNS().catch(() => null);
      parentNftId = parentInfo?.parentNftId || '';
    }
    if (!parentNftId || !parentNftId.startsWith('0x')) return [];

    const gqlUrl =
      (process.env.SUI_GRAPHQL_URL || '').trim() || 'https://graphql.testnet.sui.io/graphql';
    const res = await fetch(gqlUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: `query SubdomainsUnderParent($id: SuiAddress!) {
          transactions(last: 100, filter: { affectedObject: $id }) {
            nodes {
              effects {
                events {
                  nodes {
                    contents {
                      json
                    }
                  }
                }
              }
            }
          }
        }`,
        variables: { id: parentNftId },
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return [];
    const payload = (await res.json()) as any;
    const nodes = payload?.data?.transactions?.nodes;
    if (!Array.isArray(nodes)) return [];

    const escapedParent = PLATFORM_PARENT.replace(/\./g, '\\.');
    const domainRe = new RegExp(`\\b[a-z0-9-]+\\.${escapedParent}\\b`, 'gi');
    const found = new Set<string>();
    for (const tx of nodes) {
      const events = tx?.effects?.events?.nodes;
      if (!Array.isArray(events)) continue;
      for (const ev of events) {
        const rawStr = JSON.stringify(ev?.contents?.json || '');
        const matches = rawStr.match(domainRe);
        if (matches) {
          for (const m of matches) found.add(m.toLowerCase());
        }
      }
    }
    return [...found];
  } catch {
    return [];
  }
}

async function loadCandidateSubnamesFromDb(): Promise<PlatformName[]> {
  const byName = new Map<string, PlatformName>();
  const add = (
    name: string | null | undefined,
    address: string | null | undefined,
    aliases: Array<string | null | undefined>,
    source: string
  ) => {
    if (!isPlatformName(name)) return;
    const key = name.trim().toLowerCase();
    const existing = byName.get(key);
    const cleanAliases = aliases.map((a) => a?.trim()).filter((a): a is string => !!a);
    if (existing) {
      if (!existing.address && address) existing.address = address.toLowerCase();
      for (const a of cleanAliases) if (!existing.aliases.includes(a)) existing.aliases.push(a);
      return;
    }
    byName.set(key, {
      name: key,
      label: key.slice(0, -(PLATFORM_PARENT.length + 1)),
      address: address ? address.toLowerCase() : null,
      aliases: [...new Set(cleanAliases)],
      source,
    });
  };

  for (const r of await safeAll<any>(
    'iwallet_user_agents',
    'suins_name, identity_id, user_address, agent_name, agent_call_name, agent_pronunciation'
  )) {
    add(
      r.suins_name,
      r.identity_id,
      [r.agent_name, r.agent_call_name, r.agent_pronunciation],
      'iwallet_user_agents'
    );
  }
  for (const r of await safeAll<any>(
    'user_records',
    'user_address, iwallet_suins_name, iwallet_identity_id, iwallet_agent_name, agent_call_name, agent_pronunciation'
  )) {
    add(
      r.iwallet_suins_name,
      r.iwallet_identity_id,
      [r.iwallet_agent_name, r.agent_call_name, r.agent_pronunciation],
      'user_records'
    );
  }
  return [...byName.values()];
}

/**
 * Fetches every `<label>.iwallet.sui` subdomain that is **verified on-chain** via SuiNS
 * pointing to an active `IIdentityV2` vault. Un-on-chain DB rows are never returned.
 */
export async function listPlatformSubnames(options?: {
  bypassCache?: boolean;
  resolveFn?: (domain: string) => Promise<SuiNSResolveResultLike | null>;
  candidatesOverride?: PlatformName[];
}): Promise<PlatformName[]> {
  if (!options?.bypassCache && !options?.resolveFn && !options?.candidatesOverride) {
    if (cachedOnChainSubnames && cachedOnChainSubnames.expiresAt > Date.now()) {
      return cachedOnChainSubnames.items;
    }
    if (inFlightDirectoryLoad) {
      return inFlightDirectoryLoad;
    }
  }

  const runLoad = async (): Promise<PlatformName[]> => {
    let candidates: PlatformName[];
    if (options?.candidatesOverride) {
      candidates = options.candidatesOverride;
    } else {
      const [dbCandidates, gqlDomains] = await Promise.all([
        loadCandidateSubnamesFromDb(),
        loadOnChainSubdomainCandidatesFromGraphQL(),
      ]);
      candidates = mergePlatformCandidates(dbCandidates, gqlDomains);
    }
    if (candidates.length === 0) return [];
    const resolveFn =
      options?.resolveFn ??
      (async (domain: string) => {
        const { resolveSuiNSName } = await import('./iwallet_zk.js');
        return resolveSuiNSName(domain);
      });
    const verified = await verifyPlatformCandidatesOnChain(candidates, resolveFn);
    if (!options?.resolveFn && !options?.candidatesOverride && verified.length > 0) {
      cachedOnChainSubnames = {
        expiresAt: Date.now() + PLATFORM_CACHE_TTL_MS,
        items: verified,
      };
    }
    return verified;
  };

  if (!options?.bypassCache && !options?.resolveFn && !options?.candidatesOverride) {
    inFlightDirectoryLoad = runLoad().finally(() => {
      inFlightDirectoryLoad = null;
    });
    return inFlightDirectoryLoad;
  }

  return runLoad();
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

function similarity(a: string, b: string): number {
  const max = Math.max(a.length, b.length);
  return max === 0 ? 0 : 1 - levenshtein(a, b) / max;
}

export function scorePlatformSubnames(
  query: string,
  entries: PlatformName[],
  limit = 5
): PlatformNameMatch[] {
  const label = extractSpokenLabel(query);
  if (!label) return [];
  const qSkel = phoneticSkeleton(label);
  const matches: PlatformNameMatch[] = [];

  for (const entry of entries) {
    let best = 0;
    let reason: PlatformNameMatch['reason'] = 'similar';

    if (entry.label === label) {
      best = 1;
      reason = 'exact';
    } else {
      const lSkel = phoneticSkeleton(entry.label);
      if (qSkel && lSkel && qSkel === lSkel) {
        best = 0.95;
        reason = 'phonetic';
      } else {
        const plain = similarity(label, entry.label);
        const phon = qSkel && lSkel ? similarity(qSkel, lSkel) : 0;
        best = Math.max(plain, phon * 0.95);
      }
      for (const alias of entry.aliases) {
        const aLabel = extractSpokenLabel(alias);
        if (!aLabel) continue;
        const aSkel = phoneticSkeleton(aLabel);
        const s =
          aLabel === label
            ? 0.97
            : qSkel && aSkel && qSkel === aSkel
            ? 0.92
            : similarity(qSkel, aSkel) * 0.9;
        if (s > best) {
          best = s;
          reason = 'alias';
        }
      }
    }
    if (best >= 0.6) matches.push({ ...entry, score: Number(best.toFixed(3)), reason });
  }
  return matches.sort((a, b) => b.score - a.score).slice(0, limit);
}

/**
 * Fuzzy-matches a spoken/typed name against strictly on-chain verified platform subdomains.
 */
export async function findPlatformNameMatches(
  query: string,
  limit = 5,
  options?: { entriesOverride?: PlatformName[] }
): Promise<PlatformNameMatch[]> {
  const all = options?.entriesOverride ?? (await listPlatformSubnames());
  return scorePlatformSubnames(query, all, limit);
}

/**
 * Returns the platform's live on-chain verified `@username` directory for composer autocomplete.
 */
export async function listOnChainPlatformUsers(params?: {
  query?: string;
  callerAddress?: string;
  callerAgentId?: string;
  includeAliases?: boolean;
  entriesOverride?: PlatformName[];
}): Promise<OnChainPlatformUser[]> {
  const all = params?.entriesOverride ?? (await listPlatformSubnames());
  const cleanCallerAddr = (params?.callerAddress || '').trim().toLowerCase();
  const cleanCallerAgentId = (params?.callerAgentId || '').trim().toLowerCase();
  const rawQuery = (params?.query || '').trim().toLowerCase().replace(/^@+/, '');
  const includeAliases = params?.includeAliases !== false;

  const users: OnChainPlatformUser[] = all
    .filter((entry): entry is PlatformName & { address: string } => isValidNonZeroAddress(entry.address))
    .map((entry) => {
      const addrLower = entry.address.toLowerCase();
      const isSelf = Boolean(
        (cleanCallerAgentId && addrLower === cleanCallerAgentId) ||
          (cleanCallerAddr && addrLower === cleanCallerAddr)
      );
      const preferredCallName = includeAliases
        ? entry.aliases.find((a) => !a.includes('_') && extractSpokenLabel(a) === entry.label) ||
          entry.aliases.find((a) => !a.includes('_')) ||
          null
        : null;
      return {
        username: entry.label,
        handle: `@${entry.label}`,
        domain: entry.name,
        identityId: addrLower,
        callName: preferredCallName,
        spelled: spellOutUsername(entry.label, entry.name).spelledDash,
        isSelf,
        isIWalletVault: entry.isIWalletVault !== false,
        onChainVerified: true as const,
      };
    });

  const filtered = rawQuery
    ? users.filter(
        (u) =>
          u.username.includes(rawQuery) ||
          u.domain.includes(rawQuery) ||
          (u.callName || '').toLowerCase().includes(rawQuery)
      )
    : users;

  return filtered.sort((a, b) => {
    if (a.isSelf !== b.isSelf) return a.isSelf ? 1 : -1;
    if (rawQuery) {
      const aPrefix = a.username.startsWith(rawQuery) ? 0 : 1;
      const bPrefix = b.username.startsWith(rawQuery) ? 0 : 1;
      if (aPrefix !== bPrefix) return aPrefix - bPrefix;
    }
    return a.username.localeCompare(b.username);
  });
}

/**
 * Resolves a `@username`, bare `username`, or `.iwallet.sui` / `.sui` name strictly on-chain
 * under `<label>.iwallet.sui`. Never falls back to unrelated public `<label>.sui` domains
 * or un-on-chain database records.
 */
export async function resolvePlatformRecipient(
  rawRecipient: string,
  options?: {
    resolveFn?: (name: string) => Promise<SuiNSResolveResultLike | null>;
    entriesOverride?: PlatformName[];
  }
): Promise<PlatformRecipientResolution> {
  const clean = rawRecipient.trim();
  const label = extractSpokenLabel(clean);
  const cleanedLower = clean.toLowerCase().replace(/^@+/, '');
  const candidateDomain = cleanedLower.endsWith(`.${PLATFORM_PARENT}`)
    ? cleanedLower
    : label
      ? `${label}.${PLATFORM_PARENT}`
      : `${cleanedLower}.${PLATFORM_PARENT}`;

  const resolveFn =
    options?.resolveFn ??
    (async (domain: string) => {
      const { resolveSuiNSName } = await import('./iwallet_zk.js');
      return resolveSuiNSName(domain, { allowExternalSuiFallback: false });
    });

  const exact = await resolveFn(candidateDomain);
  if (exact?.found && isValidNonZeroAddress(exact.targetAddress)) {
    const resolvedDomain = (exact.name || candidateDomain).trim().toLowerCase();
    // Strict guardrail: recipient handle resolution must be a verified `.iwallet.sui` subdomain,
    // never an unrelated top-level `<label>.sui` domain.
    if (resolvedDomain.endsWith(`.${PLATFORM_PARENT}`)) {
      const resolvedLabel = extractSpokenLabel(resolvedDomain) || label;
      return {
        status: 'exact_onchain',
        label: resolvedLabel,
        domain: resolvedDomain,
        targetAddress: exact.targetAddress.trim(),
        isIWalletVault: Boolean(exact.isIWalletVault),
        spelled: spellOutUsername(resolvedLabel, resolvedDomain),
      };
    }
  }

  const fuzzyMatches = await findPlatformNameMatches(clean, 3, {
    entriesOverride: options?.entriesOverride,
  });
  const verifiedMatches = fuzzyMatches.filter((m) => isValidNonZeroAddress(m.address));
  if (verifiedMatches.length > 0) {
    return {
      status: 'fuzzy_onchain',
      label,
      candidateDomain,
      suggestions: verifiedMatches.map((m) => ({
        ...m,
        spelled: spellOutUsername(m.label, m.name),
      })),
    };
  }

  return {
    status: 'not_found',
    label,
    candidateDomain,
  };
}

export function shortSuiAddress(addr: string): string {
  const s = String(addr || '').trim();
  if (s.length <= 14) return s;
  return `${s.slice(0, 6)}…${s.slice(-4)}`;
}

/**
 * True ONLY when the caller explicitly wrote a non-platform public `.sui` domain
 * (e.g. `alice.sui`, `sub.alice.sui`), NOT `@handle`, NOT bare `alice`, and NOT `alice.iwallet.sui`.
 */
export function isExplicitExternalSuiDomain(raw: string): boolean {
  const trimmed = String(raw || '').trim();
  if (!trimmed || trimmed.startsWith('@') || trimmed.toLowerCase().startsWith('0x')) {
    return false;
  }
  const lower = trimmed.toLowerCase();
  if (!lower.endsWith('.sui') || lower.endsWith(`.${PLATFORM_PARENT}`)) {
    return false;
  }
  return /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.sui$/.test(lower);
}

export type TransferRecipientResolution =
  | {
      status: 'platform_exact';
      recipientType: 'platform_suins';
      isExternal: false;
      isIWalletVault: boolean;
      label: string;
      handle: string;
      domain: string;
      targetAddress: string;
      shortAddress: string;
      displayLabel: string;
      spelled: SpelledUsername;
    }
  | {
      status: 'platform_fuzzy';
      recipientType: 'platform_fuzzy';
      isExternal: false;
      label: string;
      candidateDomain: string;
      suggestions: Array<PlatformNameMatch & { spelled: SpelledUsername }>;
    }
  | {
      status: 'external_suins';
      recipientType: 'external_suins';
      isExternal: boolean;
      isIWalletVault: boolean;
      domain: string;
      targetAddress: string;
      shortAddress: string;
      displayLabel: string;
      matchingPlatformHandle?: string | null;
    }
  | {
      status: 'address';
      recipientType: 'external_address' | 'platform_vault_address';
      isExternal: boolean;
      isIWalletVault: boolean;
      targetAddress: string;
      shortAddress: string;
      displayLabel: string;
      agentName?: string | null;
    }
  | {
      status: 'invalid_address';
      reason: 'malformed' | 'zero_address' | 'self_vault';
      message: string;
    }
  | {
      status: 'not_found';
      reason: 'platform_not_found' | 'external_suins_not_found';
      label: string;
      candidateDomain: string;
    };

/**
 * Unified on-platform & off-platform recipient resolver:
 * - `0x...` addresses -> normalized 64-hex validation (rejects 0x0 and self-vault) + on-chain vault check.
 * - Explicit `<name>.sui` (non-`.iwallet.sui`, no `@`) -> resolves public SuiNS Testnet directly;
 *   never silently breaks bare names or `@handles`.
 * - Bare names (`david`), `@handles` (`@david`), or `<name>.iwallet.sui` -> strictly checks
 *   `<label>.iwallet.sui` ONLY via `resolvePlatformRecipient` (never falls back to external `.sui`).
 */
export async function resolveTransferRecipient(
  rawRecipient: string,
  options?: {
    selfVaultId?: string | null;
    resolvePlatformFn?: (raw: string) => Promise<PlatformRecipientResolution>;
    resolveExternalSuiNSFn?: (domain: string) => Promise<SuiNSResolveResultLike | null>;
    inspectAddressFn?: (address: string) => Promise<{
      address: string;
      isIWalletVault: boolean;
      agentName: string | null;
    }>;
    entriesOverride?: PlatformName[];
  }
): Promise<TransferRecipientResolution> {
  const trimmed = String(rawRecipient || '').trim();
  const selfLower = (options?.selfVaultId || '').trim().toLowerCase();

  // 1. Direct 0x... Sui address (on-platform vault OR external Sui wallet)
  if (/^0x/i.test(trimmed)) {
    const { normalizeAndValidateSuiAddress, inspectSuiAddressOnChain } = await import(
      './iwallet_zk.js'
    );
    let normalized: string;
    try {
      normalized = normalizeAndValidateSuiAddress(trimmed);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isZero = /zero/i.test(msg);
      return {
        status: 'invalid_address',
        reason: isZero ? 'zero_address' : 'malformed',
        message: msg.replace(/^INVALID_RECIPIENT_ADDRESS:\s*/i, ''),
      };
    }

    if (selfLower && normalized === selfLower) {
      return {
        status: 'invalid_address',
        reason: 'self_vault',
        message: 'Recipient cannot be your own iWallet vault address.',
      };
    }

    const inspectFn = options?.inspectAddressFn ?? inspectSuiAddressOnChain;
    const inspected = await inspectFn(normalized).catch(() => ({
      address: normalized,
      isIWalletVault: false,
      agentName: null,
    }));
    const shortAddr = shortSuiAddress(normalized);
    return {
      status: 'address',
      recipientType: inspected.isIWalletVault ? 'platform_vault_address' : 'external_address',
      isExternal: !inspected.isIWalletVault,
      isIWalletVault: Boolean(inspected.isIWalletVault),
      targetAddress: normalized,
      shortAddress: shortAddr,
      displayLabel: inspected.isIWalletVault
        ? `${inspected.agentName || 'iWallet Vault'} (${shortAddr})`
        : shortAddr,
      agentName: inspected.agentName || null,
    };
  }

  // 2. Explicit external public `.sui` domain (e.g. `alice.sui`, NOT `.iwallet.sui`, NOT `@handle`)
  if (isExplicitExternalSuiDomain(trimmed)) {
    const cleanDomain = trimmed.toLowerCase();
    const resolveExtFn =
      options?.resolveExternalSuiNSFn ??
      (async (domain: string) => {
        const { resolveExternalSuiNSName } = await import('./iwallet_zk.js');
        return resolveExternalSuiNSName(domain);
      });

    const ext = await resolveExtFn(cleanDomain);
    if (ext?.found && isValidNonZeroAddress(ext.targetAddress)) {
      const targetAddr = ext.targetAddress.trim().toLowerCase();
      if (selfLower && targetAddr === selfLower) {
        return {
          status: 'invalid_address',
          reason: 'self_vault',
          message: `"${cleanDomain}" resolves to your own iWallet vault address.`,
        };
      }
      const shortAddr = shortSuiAddress(targetAddr);
      const resolvedName = (ext.name || cleanDomain).trim().toLowerCase();
      return {
        status: 'external_suins',
        recipientType: 'external_suins',
        isExternal: !ext.isIWalletVault,
        isIWalletVault: Boolean(ext.isIWalletVault),
        domain: resolvedName,
        targetAddress: targetAddr,
        shortAddress: shortAddr,
        displayLabel: `${resolvedName} (${shortAddr})`,
      };
    }

    // External `.sui` was not registered — check if a matching on-platform `.iwallet.sui` user exists
    const label = cleanDomain.slice(0, -4).split('.').pop() || cleanDomain.slice(0, -4);
    const platformCheck = await (options?.resolvePlatformFn
      ? options.resolvePlatformFn(label)
      : resolvePlatformRecipient(label, { entriesOverride: options?.entriesOverride }));
    if (platformCheck.status === 'exact_onchain') {
      return {
        status: 'platform_fuzzy',
        recipientType: 'platform_fuzzy',
        isExternal: false,
        label,
        candidateDomain: cleanDomain,
        suggestions: [
          {
            name: platformCheck.domain,
            label: platformCheck.label,
            address: platformCheck.targetAddress,
            aliases: [],
            source: 'suins_onchain',
            onChainVerified: true,
            isIWalletVault: platformCheck.isIWalletVault,
            score: 0.96,
            reason: 'exact',
            spelled: platformCheck.spelled,
          },
        ],
      };
    }
    return {
      status: 'not_found',
      reason: 'external_suins_not_found',
      label,
      candidateDomain: cleanDomain,
    };
  }

  // 3. On-platform `@handle`, bare name, or `<name>.iwallet.sui` (strictly `.iwallet.sui` ONLY)
  const plat = await (options?.resolvePlatformFn
    ? options.resolvePlatformFn(trimmed)
    : resolvePlatformRecipient(trimmed, { entriesOverride: options?.entriesOverride }));

  if (plat.status === 'exact_onchain') {
    const targetAddr = plat.targetAddress.trim().toLowerCase();
    if (selfLower && targetAddr === selfLower) {
      return {
        status: 'invalid_address',
        reason: 'self_vault',
        message: `@${plat.label} (${plat.domain}) is your own iWallet vault.`,
      };
    }
    return {
      status: 'platform_exact',
      recipientType: 'platform_suins',
      isExternal: false,
      isIWalletVault: plat.isIWalletVault,
      label: plat.label,
      handle: `@${plat.label}`,
      domain: plat.domain,
      targetAddress: targetAddr,
      shortAddress: shortSuiAddress(targetAddr),
      displayLabel: `@${plat.label} (${plat.domain})`,
      spelled: plat.spelled,
    };
  }

  if (plat.status === 'fuzzy_onchain') {
    return {
      status: 'platform_fuzzy',
      recipientType: 'platform_fuzzy',
      isExternal: false,
      label: plat.label,
      candidateDomain: plat.candidateDomain,
      suggestions: plat.suggestions,
    };
  }

  return {
    status: 'not_found',
    reason: 'platform_not_found',
    label: plat.label,
    candidateDomain: plat.candidateDomain,
  };
}
