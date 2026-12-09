import crypto from 'node:crypto';
import type { NftCollectionRecord, PlatformNftRecord } from '../db.js';
import type { NftTemplateKind } from './nft-template-registry.js';

export const NFT_MINT_ACCESS_MODES = ['community', 'private', 'policy_gated'] as const;

export type NftMintAccessMode = (typeof NFT_MINT_ACCESS_MODES)[number];

/**
 * Stored inside `nft_collections.contract_manifest_json.mintPolicy`.
 *
 * Security invariants:
 * - `community`: Open community mint (`collection.mint_paused = false` on-chain unless creator pauses).
 * - `private`: Creator-only minting/issuance (`collection.mint_paused = true` on-chain; strangers blocked).
 * - `policy_gated`: Authorization-gated minting (`collection.mint_paused = true` on-chain so nobody
 *   can bypass policy by calling permissionless `mint_public*` directly on Sui; authorized minters
 *   pass every configured rule below and mint atomically via the creator's `CollectionAdminCap`).
 */
export interface NftMintPolicy {
  accessMode: NftMintAccessMode;
  /** Authorized minter handles (`@name`, `name.iwallet.sui`), 0x addresses/identityIds, or emails (lowercased). */
  allowlist?: string[];
  /** Required collection ID/symbol/name or Move type (`0x...::mod::Struct`) the minter must already hold. */
  requiredCollectionRef?: string;
  requiredCollectionId?: string;
  requiredCollectionName?: string;
  requiredNftMinCount?: number;
  /** Minimum iWallet vault SUI balance required to mint (in SUI, e.g. `5`). */
  minSuiBalance?: number;
  /** Require an active on-chain `.iwallet.sui` verified SuiNS identity handle. */
  requireSuiNsHandle?: boolean;
  /** SHA-256 hex digest of the normalized secret invite/claim code (NEVER returned publicly). */
  inviteCodeHash?: string;
  /** Public boolean indicator that an invite/claim code is required. */
  requiresInviteCode?: boolean;
  /** Maximum NFTs a single non-creator identity may mint from this collection (0/undefined = unlimited). */
  maxPerWallet?: number;
  /** Optional mint window open timestamp (epoch ms). */
  mintStartAtMs?: number;
  /** Optional mint window close timestamp (epoch ms). */
  mintEndAtMs?: number;
  /** Optional creator-authored policy description shown to users. */
  policySummary?: string;
  /** For `policy_gated` collections, tracks whether the creator has temporarily paused authorized minting. */
  paused?: boolean;
}

export interface NftMintPolicyInput {
  accessMode?: string;
  mintAccess?: string;
  allowlist?: string[] | string | null;
  inviteCode?: string | null;
  clearInviteCode?: boolean;
  requiredCollectionRef?: string | null;
  requiredCollectionId?: string | null;
  requiredCollectionName?: string | null;
  requiredNftMinCount?: number | null;
  minSuiBalance?: number | null;
  requireSuiNsHandle?: boolean;
  maxPerWallet?: number | null;
  mintStartAtMs?: number | string | null;
  mintEndAtMs?: number | string | null;
  policySummary?: string | null;
  paused?: boolean;
}

export interface PublicNftMintPolicyView {
  accessMode: NftMintAccessMode;
  accessLabel: string;
  paused: boolean;
  hasAllowlist: boolean;
  allowlistCount: number;
  requiresInviteCode: boolean;
  requiredCollectionId?: string;
  requiredCollectionName?: string;
  requiredCollectionRef?: string;
  requiredNftMinCount?: number;
  minSuiBalance?: number;
  requireSuiNsHandle: boolean;
  maxPerWallet?: number;
  mintStartAtMs?: number;
  mintEndAtMs?: number;
  policySummary?: string;
  requirements: string[];
}

export interface MintPolicyEvaluationContext {
  collection: NftCollectionRecord;
  policy: NftMintPolicy;
  isCreator: boolean;
  quantity: number;
  nowMs?: number;
  minterIdentityId: string;
  minterOwnerAddress?: string | null;
  minterAgentName?: string | null;
  minterGmail?: string | null;
  minterSub?: string | null;
  minterSuiBalanceMist: bigint;
  providedInviteCode?: string | null;
  /** Non-null if the caller requested delivery to another recipient address. */
  recipientAddress?: string | null;
  /** How many NFTs from this collection this minter has already minted. */
  alreadyMintedByUser?: number;
  /** Active (non-burned) platform NFTs owned by this minter. */
  userOwnedNfts?: PlatformNftRecord[];
  /** Additional on-chain NFT count matched for an external Move StructType gate. */
  externalRequiredNftCount?: number;
  /** Whether the minter has a verified on-chain `.iwallet.sui` SuiNS handle. */
  hasVerifiedSuiNsHandle?: boolean;
}

export interface MintPolicyEvaluationResult {
  allowed: boolean;
  mintMode: 'creator_mint' | 'public_mint' | 'authorized_policy_mint' | 'denied';
  accessMode: NftMintAccessMode;
  reasons: string[];
  needsInviteCode?: boolean;
}

const MAX_ALLOWLIST_ENTRIES = 500;
const MIST_PER_SUI_NUM = 1_000_000_000;

/**
 * Smart default mint access mode based on collection archetype:
 * - Community / drop archetypes (`collectible_pfp`, `event_ticket`, `gaming_asset`) default to `community`.
 * - Authorization / credential / private archetypes (`membership_pass`, `soulbound_badge`, `custom`)
 *   default to `private` (creator-only) unless the creator explicitly configures `policy_gated` or `community`.
 */
export function getDefaultMintAccessForTemplate(templateKind?: string | null): NftMintAccessMode {
  const norm = String(templateKind || 'collectible_pfp').trim().toLowerCase() as NftTemplateKind;
  switch (norm) {
    case 'collectible_pfp':
    case 'event_ticket':
    case 'gaming_asset':
      return 'community';
    case 'membership_pass':
    case 'soulbound_badge':
    case 'custom':
    default:
      return 'private';
  }
}

export function normalizeMintAccessMode(raw?: unknown): NftMintAccessMode | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!clean) return null;
  if (
    clean === 'community' ||
    clean === 'community_open' ||
    clean === 'public' ||
    clean === 'open' ||
    clean === 'public_mint' ||
    clean === 'open_mint'
  ) {
    return 'community';
  }
  if (
    clean === 'private' ||
    clean === 'private_creator_only' ||
    clean === 'creator_only' ||
    clean === 'creator' ||
    clean === 'closed' ||
    clean === 'admin_only'
  ) {
    return 'private';
  }
  if (
    clean === 'policy_gated' ||
    clean === 'policy' ||
    clean === 'gated' ||
    clean === 'authorization' ||
    clean === 'authorized' ||
    clean === 'auth' ||
    clean === 'allowlist' ||
    clean === 'whitelist' ||
    clean === 'restricted'
  ) {
    return 'policy_gated';
  }
  return null;
}

export function normalizeAllowlistEntries(raw?: string[] | string | null): string[] {
  if (!raw) return [];
  const items = Array.isArray(raw)
    ? raw
    : String(raw)
        .split(/[\n,;]+/)
        .map((s) => s.trim());
  const deduped = new Set<string>();
  for (const item of items) {
    const cleaned = String(item || '').trim().toLowerCase();
    if (!cleaned) continue;
    deduped.add(cleaned);
    if (deduped.size >= MAX_ALLOWLIST_ENTRIES) break;
  }
  return Array.from(deduped);
}

export function hashInviteCode(rawCode: string): string {
  const normalized = String(rawCode || '').trim();
  return crypto.createHash('sha256').update(`iwallet-nft-mint-code:v1:${normalized}`).digest('hex');
}

export function verifyInviteCode(provided: string | null | undefined, expectedHash?: string): boolean {
  if (!expectedHash) return true;
  const clean = String(provided || '').trim();
  if (!clean) return false;
  const candidateHex = hashInviteCode(clean);
  const a = Buffer.from(candidateHex, 'hex');
  const b = Buffer.from(expectedHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function parseOptionalEpochMs(raw?: number | string | null): number | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : undefined;
  }
  const str = String(raw).trim();
  if (!str) return undefined;
  if (/^\d{10,16}$/.test(str)) {
    const n = Number(str);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
  }
  const parsed = Date.parse(str);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined;
}

export function hasAuthorizationPolicyRules(policy: Partial<NftMintPolicy>): boolean {
  return Boolean(
    (Array.isArray(policy.allowlist) && policy.allowlist.length > 0) ||
      Boolean(policy.inviteCodeHash) ||
      Boolean(policy.requiresInviteCode) ||
      Boolean(policy.requiredCollectionId?.trim() || policy.requiredCollectionRef?.trim()) ||
      (typeof policy.minSuiBalance === 'number' && policy.minSuiBalance > 0) ||
      Boolean(policy.requireSuiNsHandle)
  );
}

export function hasAnyGatingPolicyRules(policy: Partial<NftMintPolicy>): boolean {
  return Boolean(
    hasAuthorizationPolicyRules(policy) ||
      (typeof policy.maxPerWallet === 'number' && policy.maxPerWallet > 0) ||
      (typeof policy.mintStartAtMs === 'number' && policy.mintStartAtMs > 0) ||
      (typeof policy.mintEndAtMs === 'number' && policy.mintEndAtMs > 0)
  );
}

/**
 * Merges flat and nested launch/update policy inputs into a clean persisted `NftMintPolicy`.
 */
export function buildMintPolicyFromInput(params: {
  templateKind?: string | null;
  existing?: NftMintPolicy | null;
  mintAccess?: string;
  mintPaused?: boolean;
  mintPolicy?: NftMintPolicyInput | null;
  flat?: Omit<NftMintPolicyInput, 'accessMode' | 'mintAccess'>;
  resolvedRequiredCollection?: { id: string; name: string } | null;
}): NftMintPolicy {
  const nested = params.mintPolicy || {};
  const flat = params.flat || {};
  const existing = params.existing || null;

  const pick = <K extends keyof Omit<NftMintPolicyInput, 'accessMode' | 'mintAccess'>>(
    key: K
  ): NftMintPolicyInput[K] | undefined => {
    if (nested[key] !== undefined) return nested[key];
    if (flat[key] !== undefined) return flat[key];
    return undefined;
  };

  const allowlistRaw = pick('allowlist');
  const allowlist =
    allowlistRaw === null
      ? undefined
      : allowlistRaw !== undefined
        ? normalizeAllowlistEntries(allowlistRaw)
        : existing?.allowlist;

  const clearInviteCode = Boolean(pick('clearInviteCode'));
  const inviteCodeRaw = pick('inviteCode');
  let inviteCodeHash = existing?.inviteCodeHash;
  if (clearInviteCode || inviteCodeRaw === null || inviteCodeRaw === '') {
    inviteCodeHash = undefined;
  } else if (typeof inviteCodeRaw === 'string' && inviteCodeRaw.trim()) {
    inviteCodeHash = hashInviteCode(inviteCodeRaw.trim());
  }

  const reqCollRefRaw = pick('requiredCollectionRef');
  let requiredCollectionRef = existing?.requiredCollectionRef;
  let requiredCollectionId = existing?.requiredCollectionId;
  let requiredCollectionName = existing?.requiredCollectionName;
  if (reqCollRefRaw === null || reqCollRefRaw === '') {
    requiredCollectionRef = undefined;
    requiredCollectionId = undefined;
    requiredCollectionName = undefined;
  } else if (typeof reqCollRefRaw === 'string' && reqCollRefRaw.trim()) {
    requiredCollectionRef = reqCollRefRaw.trim();
    requiredCollectionId = params.resolvedRequiredCollection?.id || undefined;
    requiredCollectionName = params.resolvedRequiredCollection?.name || undefined;
  } else if (params.resolvedRequiredCollection) {
    requiredCollectionId = params.resolvedRequiredCollection.id;
    requiredCollectionName = params.resolvedRequiredCollection.name;
  }

  const reqMinCountRaw = pick('requiredNftMinCount');
  let requiredNftMinCount = existing?.requiredNftMinCount;
  if (reqMinCountRaw === null) {
    requiredNftMinCount = undefined;
  } else if (reqMinCountRaw !== undefined) {
    const n = Math.floor(Number(reqMinCountRaw));
    requiredNftMinCount = Number.isFinite(n) && n >= 1 ? Math.min(1000, n) : 1;
  }
  if (!requiredCollectionRef && !requiredCollectionId) {
    requiredNftMinCount = undefined;
  } else if (!requiredNftMinCount) {
    requiredNftMinCount = 1;
  }

  const minSuiRaw = pick('minSuiBalance');
  let minSuiBalance = existing?.minSuiBalance;
  if (minSuiRaw === null) {
    minSuiBalance = undefined;
  } else if (minSuiRaw !== undefined) {
    const n = Number(minSuiRaw);
    minSuiBalance = Number.isFinite(n) && n > 0 ? Number(n.toFixed(6)) : undefined;
  }

  const requireSuiNsRaw = pick('requireSuiNsHandle');
  const requireSuiNsHandle =
    requireSuiNsRaw !== undefined ? Boolean(requireSuiNsRaw) : Boolean(existing?.requireSuiNsHandle);

  const maxPerWalletRaw = pick('maxPerWallet');
  let maxPerWallet = existing?.maxPerWallet;
  if (maxPerWalletRaw === null) {
    maxPerWallet = undefined;
  } else if (maxPerWalletRaw !== undefined) {
    const n = Math.floor(Number(maxPerWalletRaw));
    maxPerWallet = Number.isFinite(n) && n > 0 ? Math.min(100_000, n) : undefined;
  }

  const startRaw = pick('mintStartAtMs');
  const mintStartAtMs =
    startRaw === null
      ? undefined
      : startRaw !== undefined
        ? parseOptionalEpochMs(startRaw)
        : existing?.mintStartAtMs;

  const endRaw = pick('mintEndAtMs');
  const mintEndAtMs =
    endRaw === null
      ? undefined
      : endRaw !== undefined
        ? parseOptionalEpochMs(endRaw)
        : existing?.mintEndAtMs;

  if (mintStartAtMs && mintEndAtMs && mintEndAtMs < mintStartAtMs) {
    throw new Error('mintEndAtMs must be after mintStartAtMs.');
  }

  const summaryRaw = pick('policySummary');
  const policySummary =
    summaryRaw === null
      ? undefined
      : summaryRaw !== undefined
        ? String(summaryRaw).trim().slice(0, 280) || undefined
        : existing?.policySummary;

  const candidatePolicy: Partial<NftMintPolicy> = {
    ...(allowlist && allowlist.length > 0 ? { allowlist } : {}),
    ...(inviteCodeHash ? { inviteCodeHash, requiresInviteCode: true } : {}),
    ...(requiredCollectionRef ? { requiredCollectionRef } : {}),
    ...(requiredCollectionId ? { requiredCollectionId } : {}),
    ...(requiredCollectionName ? { requiredCollectionName } : {}),
    ...(requiredNftMinCount ? { requiredNftMinCount } : {}),
    ...(minSuiBalance !== undefined && minSuiBalance > 0 ? { minSuiBalance } : {}),
    ...(requireSuiNsHandle ? { requireSuiNsHandle: true } : {}),
    ...(maxPerWallet !== undefined && maxPerWallet > 0 ? { maxPerWallet } : {}),
    ...(mintStartAtMs ? { mintStartAtMs } : {}),
    ...(mintEndAtMs ? { mintEndAtMs } : {}),
    ...(policySummary ? { policySummary } : {}),
  };

  const explicitAccess =
    normalizeMintAccessMode(params.mintAccess) ||
    normalizeMintAccessMode(nested.accessMode) ||
    normalizeMintAccessMode(nested.mintAccess);

  const hasAuthRules = hasAuthorizationPolicyRules(candidatePolicy);
  let accessMode: NftMintAccessMode;
  if (explicitAccess) {
    // If the creator explicitly configured authorization rules alongside "community", enforce them as policy_gated.
    accessMode = explicitAccess === 'community' && hasAuthRules ? 'policy_gated' : explicitAccess;
  } else if (existing) {
    // On update without explicit accessMode, upgrade to policy_gated if authorization rules were newly added.
    accessMode = hasAuthRules && existing.accessMode !== 'private' ? 'policy_gated' : existing.accessMode;
  } else if (hasAuthRules) {
    accessMode = 'policy_gated';
  } else {
    accessMode = getDefaultMintAccessForTemplate(params.templateKind);
  }

  const pausedExplicit = nested.paused !== undefined ? Boolean(nested.paused) : params.mintPaused;
  const paused =
    accessMode === 'private'
      ? true
      : pausedExplicit !== undefined
        ? Boolean(pausedExplicit)
        : existing?.paused ?? false;

  return {
    accessMode,
    ...candidatePolicy,
    ...(paused ? { paused: true } : {}),
  };
}

/**
 * Resolves the effective mint policy of a stored `NftCollectionRecord`, including safe
 * backward-compatible defaults for legacy rows created before `mintPolicy` existed.
 */
export function resolveCollectionMintPolicy(coll: NftCollectionRecord): NftMintPolicy {
  const manifest = coll.contract_manifest_json || {};
  const raw = manifest.mintPolicy as Partial<NftMintPolicy> | undefined;
  if (raw && typeof raw === 'object') {
    const mode =
      normalizeMintAccessMode(raw.accessMode) ||
      (hasAuthorizationPolicyRules(raw)
        ? 'policy_gated'
        : coll.mint_paused
          ? 'private'
          : getDefaultMintAccessForTemplate(coll.template_kind || manifest.templateKind));
    const allowlist = Array.isArray(raw.allowlist)
      ? normalizeAllowlistEntries(raw.allowlist)
      : undefined;
    const inviteCodeHash =
      typeof raw.inviteCodeHash === 'string' && raw.inviteCodeHash.trim()
        ? raw.inviteCodeHash.trim()
        : undefined;
    const requiredCollectionRef =
      typeof raw.requiredCollectionRef === 'string' && raw.requiredCollectionRef.trim()
        ? raw.requiredCollectionRef.trim()
        : undefined;
    const requiredCollectionId =
      typeof raw.requiredCollectionId === 'string' && raw.requiredCollectionId.trim()
        ? raw.requiredCollectionId.trim()
        : undefined;
    const requiredCollectionName =
      typeof raw.requiredCollectionName === 'string' && raw.requiredCollectionName.trim()
        ? raw.requiredCollectionName.trim()
        : undefined;
    const requiredNftMinCount =
      (requiredCollectionRef || requiredCollectionId) && Number(raw.requiredNftMinCount) >= 1
        ? Math.floor(Number(raw.requiredNftMinCount))
        : requiredCollectionRef || requiredCollectionId
          ? 1
          : undefined;
    const minSuiBalance =
      typeof raw.minSuiBalance === 'number' && Number.isFinite(raw.minSuiBalance) && raw.minSuiBalance > 0
        ? raw.minSuiBalance
        : undefined;
    const maxPerWallet =
      typeof raw.maxPerWallet === 'number' && Number.isFinite(raw.maxPerWallet) && raw.maxPerWallet > 0
        ? Math.floor(raw.maxPerWallet)
        : undefined;
    const mintStartAtMs = parseOptionalEpochMs(raw.mintStartAtMs);
    const mintEndAtMs = parseOptionalEpochMs(raw.mintEndAtMs);
    const paused =
      mode === 'private'
        ? true
        : mode === 'community'
          ? Boolean(coll.mint_paused || raw.paused)
          : Boolean(raw.paused);

    return {
      accessMode: mode,
      ...(allowlist && allowlist.length > 0 ? { allowlist } : {}),
      ...(inviteCodeHash ? { inviteCodeHash, requiresInviteCode: true } : {}),
      ...(requiredCollectionRef ? { requiredCollectionRef } : {}),
      ...(requiredCollectionId ? { requiredCollectionId } : {}),
      ...(requiredCollectionName ? { requiredCollectionName } : {}),
      ...(requiredNftMinCount ? { requiredNftMinCount } : {}),
      ...(minSuiBalance !== undefined ? { minSuiBalance } : {}),
      ...(raw.requireSuiNsHandle ? { requireSuiNsHandle: true } : {}),
      ...(maxPerWallet !== undefined ? { maxPerWallet } : {}),
      ...(mintStartAtMs ? { mintStartAtMs } : {}),
      ...(mintEndAtMs ? { mintEndAtMs } : {}),
      ...(typeof raw.policySummary === 'string' && raw.policySummary.trim()
        ? { policySummary: raw.policySummary.trim() }
        : {}),
      ...(paused ? { paused: true } : {}),
    };
  }

  // Legacy collection without stored `mintPolicy`:
  if (coll.mint_paused) {
    return { accessMode: 'private', paused: true };
  }
  const isPersonalGenesis =
    String(coll.symbol || '').trim().toUpperCase() === 'GEN' &&
    /\bgenesis\b/i.test(String(coll.name || ''));
  if (isPersonalGenesis) {
    return { accessMode: 'private', paused: true };
  }
  const tpl = coll.template_kind || manifest.templateKind || 'collectible_pfp';
  const defaultMode = getDefaultMintAccessForTemplate(tpl);
  return {
    accessMode: defaultMode,
    ...(defaultMode === 'private' ? { paused: true } : {}),
  };
}

/**
 * Computes whether on-chain `NftCollection.mint_paused` should be `true`.
 * Both `private` and `policy_gated` collections MUST have `mint_paused = true` on Sui so
 * permissionless `mint_public*` calls cannot bypass authorization policy.
 */
export function computeOnChainMintPaused(policy: NftMintPolicy): boolean {
  if (policy.accessMode !== 'community') return true;
  return Boolean(policy.paused);
}

/**
 * Sanitizes an `NftMintPolicy` for public API/UI display (strips `inviteCodeHash` and private
 * allowlist emails while surfacing human-readable requirement chips).
 */
export function toPublicMintPolicyView(policy: NftMintPolicy): PublicNftMintPolicyView {
  const requirements: string[] = [];
  if (policy.accessMode === 'private') {
    requirements.push('Creator-only issuance');
  } else {
    if (policy.allowlist && policy.allowlist.length > 0) {
      requirements.push(`Allowlist (${policy.allowlist.length} approved)`);
    }
    if (policy.inviteCodeHash || policy.requiresInviteCode) {
      requirements.push('Invite / claim code required');
    }
    if (policy.requiredCollectionName || policy.requiredCollectionRef || policy.requiredCollectionId) {
      const target =
        policy.requiredCollectionName ||
        policy.requiredCollectionRef ||
        policy.requiredCollectionId;
      const minCount = policy.requiredNftMinCount || 1;
      requirements.push(
        minCount > 1 ? `Hold ${minCount}+ "${target}" NFTs` : `Hold "${target}" NFT`
      );
    }
    if (policy.minSuiBalance && policy.minSuiBalance > 0) {
      requirements.push(`Hold >= ${policy.minSuiBalance} SUI`);
    }
    if (policy.requireSuiNsHandle) {
      requirements.push('Verified .iwallet.sui handle');
    }
    if (policy.maxPerWallet && policy.maxPerWallet > 0) {
      requirements.push(`Max ${policy.maxPerWallet} per wallet`);
    }
    if (policy.mintStartAtMs) {
      requirements.push(`Opens ${new Date(policy.mintStartAtMs).toISOString().slice(0, 16).replace('T', ' ')} UTC`);
    }
    if (policy.mintEndAtMs) {
      requirements.push(`Closes ${new Date(policy.mintEndAtMs).toISOString().slice(0, 16).replace('T', ' ')} UTC`);
    }
  }

  const accessLabel =
    policy.accessMode === 'community'
      ? policy.paused
        ? 'Community · Paused'
        : 'Community Mint'
      : policy.accessMode === 'policy_gated'
        ? policy.paused
          ? 'Policy-Gated · Paused'
          : 'Policy-Gated'
        : 'Private · Creator Only';

  return {
    accessMode: policy.accessMode,
    accessLabel,
    paused: Boolean(policy.paused),
    hasAllowlist: Boolean(policy.allowlist && policy.allowlist.length > 0),
    allowlistCount: policy.allowlist?.length || 0,
    requiresInviteCode: Boolean(policy.inviteCodeHash || policy.requiresInviteCode),
    ...(policy.requiredCollectionId ? { requiredCollectionId: policy.requiredCollectionId } : {}),
    ...(policy.requiredCollectionName ? { requiredCollectionName: policy.requiredCollectionName } : {}),
    ...(policy.requiredCollectionRef ? { requiredCollectionRef: policy.requiredCollectionRef } : {}),
    ...(policy.requiredNftMinCount ? { requiredNftMinCount: policy.requiredNftMinCount } : {}),
    ...(policy.minSuiBalance !== undefined ? { minSuiBalance: policy.minSuiBalance } : {}),
    requireSuiNsHandle: Boolean(policy.requireSuiNsHandle),
    ...(policy.maxPerWallet !== undefined ? { maxPerWallet: policy.maxPerWallet } : {}),
    ...(policy.mintStartAtMs !== undefined ? { mintStartAtMs: policy.mintStartAtMs } : {}),
    ...(policy.mintEndAtMs !== undefined ? { mintEndAtMs: policy.mintEndAtMs } : {}),
    ...(policy.policySummary ? { policySummary: policy.policySummary } : {}),
    requirements,
  };
}

function normalizeHandleVariants(raw?: string | null): string[] {
  const clean = String(raw || '').trim().toLowerCase();
  if (!clean) return [];
  const bare = clean.replace(/^@/, '').replace(/\.iwallet\.sui$/, '');
  const out = new Set<string>([clean]);
  if (bare && !bare.startsWith('0x') && !bare.includes('@')) {
    out.add(bare);
    out.add(`@${bare}`);
    out.add(`${bare}.iwallet.sui`);
  }
  return Array.from(out);
}

function matchesAllowlist(
  allowlist: string[],
  ctx: Pick<
    MintPolicyEvaluationContext,
    'minterIdentityId' | 'minterOwnerAddress' | 'minterAgentName' | 'minterGmail' | 'minterSub'
  >
): boolean {
  const minterTokens = new Set<string>();
  const add = (val?: string | null) => {
    for (const v of normalizeHandleVariants(val)) {
      minterTokens.add(v);
    }
  };
  add(ctx.minterIdentityId);
  add(ctx.minterOwnerAddress);
  add(ctx.minterAgentName);
  add(ctx.minterGmail);
  add(ctx.minterSub);

  for (const entry of allowlist) {
    const entryVariants = normalizeHandleVariants(entry);
    if (entryVariants.some((v) => minterTokens.has(v))) {
      return true;
    }
  }
  return false;
}

function countMatchingOwnedNfts(
  nfts: PlatformNftRecord[],
  policy: NftMintPolicy,
  externalCount = 0
): number {
  const reqId = (policy.requiredCollectionId || '').trim().toLowerCase();
  const reqRef = (policy.requiredCollectionRef || '').trim().toLowerCase();
  const reqName = (policy.requiredCollectionName || '').trim().toLowerCase();

  let dbCount = 0;
  for (const nft of nfts) {
    if (nft.custody_state === 'BURNED') continue;
    // Revoked soulbound credentials or inactive membership passes cannot unlock gated mints.
    if (nft.custom_state_json?.revoked === true) continue;
    if (nft.custom_state_json?.active === false) continue;

    const collId = String(nft.collection_id || '').trim().toLowerCase();
    const nftType = String(nft.nft_type || '').trim().toLowerCase();
    const name = String(nft.name || '').trim().toLowerCase();

    if (
      (reqId && collId === reqId) ||
      (reqRef && (collId === reqRef || nftType === reqRef)) ||
      (reqName && name.includes(reqName))
    ) {
      dbCount += 1;
    }
  }
  return Math.max(dbCount, Math.max(0, Math.floor(externalCount || 0)));
}

/**
 * Evaluates whether a user may mint from a collection under its resolved `NftMintPolicy`.
 */
export function evaluateMintPolicy(ctx: MintPolicyEvaluationContext): MintPolicyEvaluationResult {
  const { collection, policy, isCreator } = ctx;
  if (isCreator) {
    return {
      allowed: true,
      mintMode: 'creator_mint',
      accessMode: policy.accessMode,
      reasons: [],
    };
  }

  const nowMs = ctx.nowMs ?? Date.now();
  const qty = Math.max(1, Math.floor(ctx.quantity || 1));

  if (policy.accessMode === 'private') {
    return {
      allowed: false,
      mintMode: 'denied',
      accessMode: 'private',
      reasons: [
        `"${collection.name}" is a private collection — only its creator can mint or issue editions. You can still buy listed editions on the Kiosk marketplace if available.`,
      ],
    };
  }

  if (policy.accessMode === 'community' && (collection.mint_paused || policy.paused)) {
    return {
      allowed: false,
      mintMode: 'denied',
      accessMode: 'community',
      reasons: [`Public community minting for "${collection.name}" is currently paused by its creator.`],
    };
  }

  if (policy.accessMode === 'policy_gated' && policy.paused) {
    return {
      allowed: false,
      mintMode: 'denied',
      accessMode: 'policy_gated',
      reasons: [`Authorized minting for "${collection.name}" is currently paused by its creator.`],
    };
  }

  if (policy.accessMode === 'policy_gated' && !hasAnyGatingPolicyRules(policy)) {
    return {
      allowed: false,
      mintMode: 'denied',
      accessMode: 'policy_gated',
      reasons: [
        `"${collection.name}" is an authorization-gated collection with no active eligibility rules configured yet. Only its creator can mint or update its policy.`,
      ],
    };
  }

  const reasons: string[] = [];
  let needsInviteCode = false;

  // Prevent non-creators from proxying an authorization-gated mint to another address.
  if (
    policy.accessMode === 'policy_gated' &&
    ctx.recipientAddress &&
    ctx.recipientAddress.trim().toLowerCase() !== ctx.minterIdentityId.trim().toLowerCase() &&
    ctx.recipientAddress.trim().toLowerCase() !== String(ctx.minterOwnerAddress || '').trim().toLowerCase()
  ) {
    reasons.push(
      `Authorized mints for "${collection.name}" must be minted to your own verified iWallet (third-party recipient issuance is creator-only).`
    );
  }

  // Mint window check (applies to both community and policy_gated)
  if (policy.mintStartAtMs && nowMs < policy.mintStartAtMs) {
    reasons.push(
      `Mint window for "${collection.name}" opens on ${new Date(policy.mintStartAtMs).toUTCString()}.`
    );
  }
  if (policy.mintEndAtMs && nowMs > policy.mintEndAtMs) {
    reasons.push(
      `Mint window for "${collection.name}" closed on ${new Date(policy.mintEndAtMs).toUTCString()}.`
    );
  }

  // Per-wallet mint cap (applies to both community and policy_gated)
  if (policy.maxPerWallet && policy.maxPerWallet > 0) {
    const already = Math.max(0, Math.floor(ctx.alreadyMintedByUser ?? 0));
    if (already + qty > policy.maxPerWallet) {
      const remaining = Math.max(0, policy.maxPerWallet - already);
      reasons.push(
        `Per-wallet mint limit for "${collection.name}" is ${policy.maxPerWallet} (you already minted ${already}, remaining allowance: ${remaining}).`
      );
    }
  }

  // Authorization rules (policy_gated)
  if (policy.accessMode === 'policy_gated') {
    if (policy.allowlist && policy.allowlist.length > 0) {
      if (!matchesAllowlist(policy.allowlist, ctx)) {
        reasons.push(`Your account is not on the approved allowlist for "${collection.name}".`);
      }
    }

    if (policy.inviteCodeHash) {
      if (!String(ctx.providedInviteCode || '').trim()) {
        needsInviteCode = true;
        reasons.push(`An invite / claim code is required to mint from "${collection.name}".`);
      } else if (!verifyInviteCode(ctx.providedInviteCode, policy.inviteCodeHash)) {
        needsInviteCode = true;
        reasons.push(`The invite / claim code provided for "${collection.name}" is invalid.`);
      }
    }

    if (policy.requiredCollectionId || policy.requiredCollectionRef) {
      const minCount = Math.max(1, Math.floor(policy.requiredNftMinCount || 1));
      const ownedCount = countMatchingOwnedNfts(
        ctx.userOwnedNfts || [],
        policy,
        ctx.externalRequiredNftCount || 0
      );
      if (ownedCount < minCount) {
        const label =
          policy.requiredCollectionName ||
          policy.requiredCollectionRef ||
          policy.requiredCollectionId;
        reasons.push(
          `Requires holding at least ${minCount} active NFT${minCount > 1 ? 's' : ''} from "${label}" (you currently hold ${ownedCount}).`
        );
      }
    }

    if (policy.minSuiBalance && policy.minSuiBalance > 0) {
      const minMist = BigInt(Math.round(policy.minSuiBalance * MIST_PER_SUI_NUM));
      if (ctx.minterSuiBalanceMist < minMist) {
        const currentSui = Number(ctx.minterSuiBalanceMist) / MIST_PER_SUI_NUM;
        reasons.push(
          `Requires at least ${policy.minSuiBalance} SUI in your iWallet vault (current balance: ${currentSui.toFixed(4)} SUI).`
        );
      }
    }

    if (policy.requireSuiNsHandle && !ctx.hasVerifiedSuiNsHandle) {
      reasons.push(`Requires a verified on-chain .iwallet.sui identity handle.`);
    }
  }

  if (reasons.length > 0) {
    return {
      allowed: false,
      mintMode: 'denied',
      accessMode: policy.accessMode,
      reasons,
      ...(needsInviteCode ? { needsInviteCode: true } : {}),
    };
  }

  return {
    allowed: true,
    mintMode: policy.accessMode === 'policy_gated' ? 'authorized_policy_mint' : 'public_mint',
    accessMode: policy.accessMode,
    reasons: [],
  };
}

export function formatMintPolicyDenialError(
  collectionName: string,
  result: MintPolicyEvaluationResult
): string {
  const details = result.reasons.join(' ');
  return `MINT_POLICY_DENIED: Cannot mint from "${collectionName}" — ${details}`;
}
