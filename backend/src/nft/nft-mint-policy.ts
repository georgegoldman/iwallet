import crypto from 'node:crypto';
import type { NftCollectionRecord, PlatformNftRecord } from '../db.js';
import type { NftTemplateKind } from './nft-template-registry.js';

export const NFT_MINT_ACCESS_MODES = ['community', 'private', 'policy_gated'] as const;

export type NftMintAccessMode = (typeof NFT_MINT_ACCESS_MODES)[number];

export const NFT_METADATA_MODES = ['official_locked', 'minter_customizable'] as const;

export type NftMetadataMode = (typeof NFT_METADATA_MODES)[number];

export const DEFAULT_BLIND_REVEAL_PLACEHOLDER_IMAGE =
  'https://api.dicebear.com/9.x/shapes/svg?seed=iwallet-mystery-drop&backgroundColor=0f172a,1e1b4b&shape1Color=6366f1,a855f7,06b6d4';

/**
 * Single curated 1-of-1 edition inside an official drop manifest (`editionPool`).
 * Held privately in `contract_manifest_json.mintPolicy.editionPool` until minted/revealed.
 */
export interface NftEditionManifestEntry {
  edition?: number;
  name: string;
  description?: string;
  imageUrl: string;
  tier?: string;
  attributes?: Record<string, string>;
}

/**
 * Mystery / Blind Reveal drop configuration.
 * While `enabled && !revealed`, new mints receive the mystery placeholder on-chain and
 * true metadata stays sealed until the creator executes `reveal_nft_collection`.
 */
export interface NftBlindRevealConfig {
  enabled: boolean;
  revealed: boolean;
  revealedAtMs?: number;
  placeholderImageUrl: string;
  placeholderName?: string;
  placeholderDescription?: string;
}

export interface NftBlindRevealInput {
  enabled?: boolean;
  placeholderImageUrl?: string | null;
  placeholderName?: string | null;
  placeholderDescription?: string | null;
}

/**
 * Ordered mint phase (e.g., OG Allowlist → Holder WL → Public) inside a multi-phase drop.
 */
export interface NftMintPhase {
  id: string;
  name: string;
  accessMode: 'community' | 'policy_gated';
  priceSui: number;
  maxPerWallet?: number;
  phaseSupplyCap?: number;
  startAtMs?: number;
  endAtMs?: number;
  allowlist?: string[];
  inviteCodeHash?: string;
  requiresInviteCode?: boolean;
  requiredCollectionRef?: string;
  requiredCollectionId?: string;
  requiredCollectionName?: string;
  requiredNftMinCount?: number;
  minSuiBalance?: number;
  requireSuiNsHandle?: boolean;
  policySummary?: string;
}

export interface NftMintPhaseInput {
  id?: string;
  name: string;
  accessMode?: string;
  mintAccess?: string;
  priceSui?: number;
  maxPerWallet?: number | null;
  phaseSupplyCap?: number | null;
  startAtMs?: number | string | null;
  endAtMs?: number | string | null;
  allowlist?: string[] | string | null;
  inviteCode?: string | null;
  clearInviteCode?: boolean;
  requiredCollectionRef?: string | null;
  requiredCollectionId?: string | null;
  requiredCollectionName?: string | null;
  requiredNftMinCount?: number | null;
  minSuiBalance?: number | null;
  requireSuiNsHandle?: boolean;
  policySummary?: string | null;
}

export type NftMintPhaseScheduleState = 'live' | 'upcoming' | 'ended' | 'sold_out';

export interface PublicNftMintPhaseView {
  id: string;
  name: string;
  accessMode: 'community' | 'policy_gated';
  priceSui: number;
  maxPerWallet?: number;
  phaseSupplyCap?: number;
  startAtMs?: number;
  endAtMs?: number;
  hasAllowlist: boolean;
  allowlistCount: number;
  requiresInviteCode: boolean;
  requiredCollectionId?: string;
  requiredCollectionName?: string;
  requiredCollectionRef?: string;
  requiredNftMinCount?: number;
  minSuiBalance?: number;
  requireSuiNsHandle: boolean;
  policySummary?: string;
  requirements: string[];
}

export interface PublicNftBlindRevealView {
  enabled: boolean;
  revealed: boolean;
  revealedAtMs?: number;
  placeholderImageUrl: string;
  placeholderName?: string;
  placeholderDescription?: string;
}

export interface EvaluatedMintPhaseStatus {
  id: string;
  name: string;
  accessMode: 'community' | 'policy_gated';
  priceSui: number;
  priceMist: string;
  scheduleState: NftMintPhaseScheduleState;
  eligible: boolean;
  reasons: string[];
  needsInviteCode?: boolean;
  maxPerWallet?: number;
  userMintedInPhase: number;
  remainingForUser?: number;
  phaseSupplyCap?: number;
  phaseMintedCount: number;
  remainingInPhase?: number;
  startAtMs?: number;
  endAtMs?: number;
  requirements: string[];
  isSelected?: boolean;
}

/**
 * Stored inside `nft_collections.contract_manifest_json.mintPolicy`.
 *
 * Security invariants:
 * - `community`: Open community mint (`collection.mint_paused = false` on-chain unless creator pauses
 *   or managed launchpad mechanics like `mintPhases`, `official_locked`, or `blindReveal` are active).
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
  /** For managed/gated collections, tracks whether the creator has temporarily paused authorized minting. */
  paused?: boolean;
  /** Ordered TradePort-style multi-phase mint schedule (OG Allowlist → Holder WL → Public). */
  mintPhases?: NftMintPhase[];
  /** Whether non-creator minters receive locked official drop metadata or can customize art/traits. */
  metadataMode?: NftMetadataMode;
  /** Curated 1-of-1 official edition manifest pool (never leaked publicly before reveal). */
  editionPool?: NftEditionManifestEntry[];
  /** When true, picks random unused indices from `editionPool` using `crypto.randomInt`. */
  randomizeEditions?: boolean;
  /** Tracks already-claimed indices in `editionPool` to guarantee zero duplicate 1-of-1 mints. */
  usedEditionIndices?: number[];
  /** Mystery / Blind Reveal drop configuration. */
  blindReveal?: NftBlindRevealConfig;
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
  mintPhases?: NftMintPhaseInput[] | null;
  metadataMode?: string | null;
  editionPool?: NftEditionManifestEntry[] | null;
  randomizeEditions?: boolean;
  blindReveal?: NftBlindRevealInput | null;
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
  metadataMode: NftMetadataMode;
  hasEditionPool: boolean;
  editionPoolTotal: number;
  editionPoolRemaining: number;
  randomizeEditions: boolean;
  blindReveal?: PublicNftBlindRevealView;
  phases?: PublicNftMintPhaseView[];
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
  /** Additional external Move StructType counts keyed by normalized `requiredCollectionRef`. */
  externalRequiredNftCountsByRef?: Record<string, number>;
  /** Whether the minter has a verified on-chain `.iwallet.sui` SuiNS handle. */
  hasVerifiedSuiNsHandle?: boolean;
  /** Total minted count per phase ID across all minters. */
  phaseMintedCounts?: Record<string, number>;
  /** Minted count per phase ID for this specific minter. */
  userMintedByPhase?: Record<string, number>;
  /** Optional explicit phase ID preferred by the caller if eligible. */
  preferredPhaseId?: string | null;
}

export interface MintPolicyEvaluationResult {
  allowed: boolean;
  mintMode: 'creator_mint' | 'public_mint' | 'authorized_policy_mint' | 'denied';
  accessMode: NftMintAccessMode;
  reasons: string[];
  needsInviteCode?: boolean;
  /** Selected active phase for multi-phase drops (cheapest eligible live phase). */
  activePhase?: EvaluatedMintPhaseStatus | null;
  /** Full per-phase live status breakdown for multi-phase drops. */
  phases?: EvaluatedMintPhaseStatus[];
  /** Effective SUI mint price (from active phase or collection default). */
  effectivePriceSui?: number;
  /** Effective MIST mint price string. */
  effectivePriceMist?: string;
  /** Epoch ms when the next upcoming phase starts (if any). */
  nextPhaseStartsAtMs?: number;
  /** Name of the next upcoming phase (if any). */
  nextPhaseName?: string;
}

const MAX_ALLOWLIST_ENTRIES = 500;
const MAX_MINT_PHASES = 10;
const MAX_EDITION_POOL_ENTRIES = 2000;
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

export function normalizeMetadataMode(raw?: unknown): NftMetadataMode | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!clean) return null;
  if (
    clean === 'official_locked' ||
    clean === 'official' ||
    clean === 'locked' ||
    clean === 'curated' ||
    clean === 'drop' ||
    clean === 'creator_locked'
  ) {
    return 'official_locked';
  }
  if (
    clean === 'minter_customizable' ||
    clean === 'customizable' ||
    clean === 'custom' ||
    clean === 'open_art' ||
    clean === 'minter' ||
    clean === 'unlocked'
  ) {
    return 'minter_customizable';
  }
  return null;
}

export function normalizeEditionPool(
  raw?: NftEditionManifestEntry[] | null
): NftEditionManifestEntry[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: NftEditionManifestEntry[] = [];
  for (let i = 0; i < raw.length && out.length < MAX_EDITION_POOL_ENTRIES; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name || '').trim().slice(0, 140);
    const imageUrl = String(item.imageUrl || '').trim();
    if (!name || !imageUrl) continue;
    const attributes: Record<string, string> = {};
    if (item.attributes && typeof item.attributes === 'object') {
      for (const [k, v] of Object.entries(item.attributes)) {
        const cleanK = String(k || '').trim().slice(0, 64);
        const cleanV = String(v ?? '').trim().slice(0, 160);
        if (cleanK && cleanV) attributes[cleanK] = cleanV;
      }
    }
    const edNum = Number(item.edition);
    out.push({
      ...(Number.isFinite(edNum) && edNum >= 1 ? { edition: Math.floor(edNum) } : {}),
      name,
      ...(typeof item.description === 'string' && item.description.trim()
        ? { description: item.description.trim().slice(0, 600) }
        : {}),
      imageUrl,
      ...(typeof item.tier === 'string' && item.tier.trim()
        ? { tier: item.tier.trim().slice(0, 48) }
        : {}),
      ...(Object.keys(attributes).length > 0 ? { attributes } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

export function normalizeBlindRevealConfig(
  raw?: NftBlindRevealInput | Partial<NftBlindRevealConfig> | null,
  existing?: NftBlindRevealConfig | null,
  collectionName?: string
): NftBlindRevealConfig | undefined {
  if (raw === null) return undefined;
  if (raw === undefined) return existing || undefined;
  const enabled = raw.enabled !== undefined ? Boolean(raw.enabled) : Boolean(existing?.enabled);
  if (!enabled) return undefined;
  const placeholderImageUrl =
    typeof raw.placeholderImageUrl === 'string' && raw.placeholderImageUrl.trim()
      ? raw.placeholderImageUrl.trim()
      : existing?.placeholderImageUrl || DEFAULT_BLIND_REVEAL_PLACEHOLDER_IMAGE;
  const placeholderName =
    typeof raw.placeholderName === 'string' && raw.placeholderName.trim()
      ? raw.placeholderName.trim().slice(0, 120)
      : existing?.placeholderName ||
        (collectionName ? `Unrevealed ${collectionName}` : 'Mystery Edition');
  const placeholderDescription =
    typeof raw.placeholderDescription === 'string' && raw.placeholderDescription.trim()
      ? raw.placeholderDescription.trim().slice(0, 400)
      : existing?.placeholderDescription ||
        'Mystery drop edition — artwork and rarity traits will be revealed on-chain by the creator.';
  const revealed =
    'revealed' in raw && raw.revealed !== undefined
      ? Boolean(raw.revealed)
      : Boolean(existing?.revealed);
  const revealedAtMs =
    'revealedAtMs' in raw && raw.revealedAtMs !== undefined
      ? parseOptionalEpochMs(raw.revealedAtMs)
      : existing?.revealedAtMs;
  return {
    enabled: true,
    revealed,
    ...(revealedAtMs ? { revealedAtMs } : {}),
    placeholderImageUrl,
    ...(placeholderName ? { placeholderName } : {}),
    ...(placeholderDescription ? { placeholderDescription } : {}),
  };
}

function slugifyPhaseId(name: string, index: number): string {
  const base = String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  return base ? `phase_${index + 1}_${base}` : `phase_${index + 1}`;
}

export function suiToMistString(priceSui: number): string {
  const safe = Number.isFinite(priceSui) && priceSui > 0 ? priceSui : 0;
  return BigInt(Math.round(safe * MIST_PER_SUI_NUM)).toString();
}

export function normalizeMintPhases(params: {
  raw?: NftMintPhaseInput[] | Partial<NftMintPhase>[] | null;
  existing?: NftMintPhase[];
  defaultPriceSui?: number;
  resolvedCollectionsByRef?: Record<string, { id: string; name: string }>;
}): NftMintPhase[] | undefined {
  if (params.raw === null) return undefined;
  if (params.raw === undefined) return params.existing;
  if (!Array.isArray(params.raw) || params.raw.length === 0) return undefined;

  const existingById = new Map<string, NftMintPhase>();
  for (const prev of params.existing || []) {
    existingById.set(prev.id, prev);
  }
  const usedIds = new Set<string>();
  const out: NftMintPhase[] = [];

  for (let i = 0; i < params.raw.length && out.length < MAX_MINT_PHASES; i += 1) {
    const item = params.raw[i] as NftMintPhaseInput & Partial<NftMintPhase>;
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name || '').trim().slice(0, 64) || `Phase ${i + 1}`;
    let id = String(item.id || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_');
    if (!id) id = slugifyPhaseId(name, i);
    while (usedIds.has(id)) {
      id = `${id}_${i + 1}`;
    }
    usedIds.add(id);

    const prev = existingById.get(id);
    const priceRaw = item.priceSui !== undefined ? Number(item.priceSui) : params.defaultPriceSui ?? 0;
    const priceSui = Number.isFinite(priceRaw) && priceRaw >= 0 ? Number(priceRaw.toFixed(6)) : 0;

    const allowlist =
      item.allowlist === null
        ? undefined
        : item.allowlist !== undefined
          ? normalizeAllowlistEntries(item.allowlist)
          : prev?.allowlist;

    let inviteCodeHash = prev?.inviteCodeHash || (typeof item.inviteCodeHash === 'string' && item.inviteCodeHash.trim() ? item.inviteCodeHash.trim() : undefined);
    if (item.clearInviteCode || item.inviteCode === null || item.inviteCode === '') {
      inviteCodeHash = undefined;
    } else if (typeof item.inviteCode === 'string' && item.inviteCode.trim()) {
      inviteCodeHash = hashInviteCode(item.inviteCode.trim());
    }

    let requiredCollectionRef =
      item.requiredCollectionRef === null || item.requiredCollectionRef === ''
        ? undefined
        : typeof item.requiredCollectionRef === 'string' && item.requiredCollectionRef.trim()
          ? item.requiredCollectionRef.trim()
          : prev?.requiredCollectionRef;
    const resolvedRef = requiredCollectionRef
      ? params.resolvedCollectionsByRef?.[requiredCollectionRef.toLowerCase()]
      : undefined;
    const requiredCollectionId =
      item.requiredCollectionRef === null || item.requiredCollectionRef === ''
        ? undefined
        : resolvedRef?.id ||
          (typeof item.requiredCollectionId === 'string' && item.requiredCollectionId.trim()
            ? item.requiredCollectionId.trim()
            : prev?.requiredCollectionId);
    const requiredCollectionName =
      item.requiredCollectionRef === null || item.requiredCollectionRef === ''
        ? undefined
        : resolvedRef?.name ||
          (typeof item.requiredCollectionName === 'string' && item.requiredCollectionName.trim()
            ? item.requiredCollectionName.trim()
            : prev?.requiredCollectionName);

    let requiredNftMinCount =
      item.requiredNftMinCount === null
        ? undefined
        : item.requiredNftMinCount !== undefined
          ? Math.max(1, Math.min(1000, Math.floor(Number(item.requiredNftMinCount) || 1)))
          : prev?.requiredNftMinCount;
    if (!requiredCollectionRef && !requiredCollectionId) {
      requiredNftMinCount = undefined;
    } else if (!requiredNftMinCount) {
      requiredNftMinCount = 1;
    }

    const minSuiBalance =
      item.minSuiBalance === null
        ? undefined
        : item.minSuiBalance !== undefined && Number(item.minSuiBalance) > 0
          ? Number(Number(item.minSuiBalance).toFixed(6))
          : prev?.minSuiBalance;

    const requireSuiNsHandle =
      item.requireSuiNsHandle !== undefined
        ? Boolean(item.requireSuiNsHandle)
        : Boolean(prev?.requireSuiNsHandle);

    const maxPerWallet =
      item.maxPerWallet === null
        ? undefined
        : item.maxPerWallet !== undefined && Number(item.maxPerWallet) > 0
          ? Math.min(100_000, Math.floor(Number(item.maxPerWallet)))
          : prev?.maxPerWallet;

    const phaseSupplyCap =
      item.phaseSupplyCap === null
        ? undefined
        : item.phaseSupplyCap !== undefined && Number(item.phaseSupplyCap) > 0
          ? Math.min(1_000_000, Math.floor(Number(item.phaseSupplyCap)))
          : prev?.phaseSupplyCap;

    const startAtMs =
      item.startAtMs === null
        ? undefined
        : item.startAtMs !== undefined
          ? parseOptionalEpochMs(item.startAtMs)
          : prev?.startAtMs;
    const endAtMs =
      item.endAtMs === null
        ? undefined
        : item.endAtMs !== undefined
          ? parseOptionalEpochMs(item.endAtMs)
          : prev?.endAtMs;
    if (startAtMs && endAtMs && endAtMs < startAtMs) {
      throw new Error(`Phase "${name}": endAtMs must be after startAtMs.`);
    }

    const policySummary =
      item.policySummary === null
        ? undefined
        : item.policySummary !== undefined
          ? String(item.policySummary).trim().slice(0, 200) || undefined
          : prev?.policySummary;

    const hasPhaseAuth = Boolean(
      (allowlist && allowlist.length > 0) ||
        inviteCodeHash ||
        requiredCollectionRef ||
        requiredCollectionId ||
        (minSuiBalance && minSuiBalance > 0) ||
        requireSuiNsHandle
    );
    const requestedPhaseAccess =
      normalizeMintAccessMode(item.accessMode) || normalizeMintAccessMode(item.mintAccess);
    const accessMode: 'community' | 'policy_gated' =
      hasPhaseAuth || requestedPhaseAccess === 'policy_gated' ? 'policy_gated' : 'community';

    out.push({
      id,
      name,
      accessMode,
      priceSui,
      ...(maxPerWallet ? { maxPerWallet } : {}),
      ...(phaseSupplyCap ? { phaseSupplyCap } : {}),
      ...(startAtMs ? { startAtMs } : {}),
      ...(endAtMs ? { endAtMs } : {}),
      ...(allowlist && allowlist.length > 0 ? { allowlist } : {}),
      ...(inviteCodeHash ? { inviteCodeHash, requiresInviteCode: true } : {}),
      ...(requiredCollectionRef ? { requiredCollectionRef } : {}),
      ...(requiredCollectionId ? { requiredCollectionId } : {}),
      ...(requiredCollectionName ? { requiredCollectionName } : {}),
      ...(requiredNftMinCount ? { requiredNftMinCount } : {}),
      ...(minSuiBalance && minSuiBalance > 0 ? { minSuiBalance } : {}),
      ...(requireSuiNsHandle ? { requireSuiNsHandle: true } : {}),
      ...(policySummary ? { policySummary } : {}),
    });
  }

  return out.length > 0 ? out : undefined;
}

/**
 * Picks `quantity` unused editions from an official `editionPool`, guaranteeing zero duplicate
 * 1-of-1 mints even under randomized drops.
 */
export function selectEditionsFromPool(params: {
  editionPool: NftEditionManifestEntry[];
  usedIndices?: number[];
  quantity: number;
  randomize?: boolean;
}): {
  picked: Array<{ index: number; entry: NftEditionManifestEntry }>;
  nextUsedIndices: number[];
} {
  const pool = params.editionPool || [];
  const qty = Math.max(1, Math.floor(params.quantity || 1));
  const usedSet = new Set<number>(
    (params.usedIndices || []).filter((n) => Number.isInteger(n) && n >= 0 && n < pool.length)
  );
  const available: number[] = [];
  for (let i = 0; i < pool.length; i += 1) {
    if (!usedSet.has(i)) available.push(i);
  }
  if (available.length < qty) {
    throw new Error(
      `Only ${available.length} unminted official edition${available.length === 1 ? '' : 's'} remain in the drop manifest (requested ${qty}).`
    );
  }
  const picked: Array<{ index: number; entry: NftEditionManifestEntry }> = [];
  const poolCopy = [...available];
  for (let i = 0; i < qty; i += 1) {
    const slot = params.randomize ? crypto.randomInt(0, poolCopy.length) : 0;
    const chosenIdx = poolCopy.splice(slot, 1)[0]!;
    usedSet.add(chosenIdx);
    picked.push({ index: chosenIdx, entry: pool[chosenIdx]! });
  }
  return {
    picked,
    nextUsedIndices: Array.from(usedSet).sort((a, b) => a - b),
  };
}

export function policyUsesManagedAdminMint(policy: Partial<NftMintPolicy>): boolean {
  if (policy.accessMode && policy.accessMode !== 'community') return true;
  if (Array.isArray(policy.mintPhases) && policy.mintPhases.length > 0) return true;
  if (policy.metadataMode === 'official_locked') return true;
  if (policy.blindReveal?.enabled) return true;
  return false;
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
  collectionName?: string;
  defaultPriceSui?: number;
  existing?: NftMintPolicy | null;
  mintAccess?: string;
  mintPaused?: boolean;
  mintPolicy?: NftMintPolicyInput | null;
  flat?: Omit<NftMintPolicyInput, 'accessMode' | 'mintAccess'>;
  resolvedRequiredCollection?: { id: string; name: string } | null;
  resolvedPhaseCollectionsByRef?: Record<string, { id: string; name: string }>;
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

  const mintPhasesRaw = pick('mintPhases');
  const mintPhases = normalizeMintPhases({
    raw: mintPhasesRaw,
    existing: existing?.mintPhases,
    defaultPriceSui: params.defaultPriceSui,
    resolvedCollectionsByRef: params.resolvedPhaseCollectionsByRef,
  });

  const editionPoolRaw = pick('editionPool');
  const editionPool =
    editionPoolRaw === null
      ? undefined
      : editionPoolRaw !== undefined
        ? normalizeEditionPool(editionPoolRaw)
        : existing?.editionPool;
  const usedEditionIndices =
    editionPoolRaw !== undefined
      ? (existing?.usedEditionIndices || []).filter((i) => editionPool && i >= 0 && i < editionPool.length)
      : existing?.usedEditionIndices;

  const randomizeRaw = pick('randomizeEditions');
  const randomizeEditions =
    randomizeRaw !== undefined ? Boolean(randomizeRaw) : Boolean(existing?.randomizeEditions);

  const blindRevealRaw = pick('blindReveal');
  const blindReveal = normalizeBlindRevealConfig(
    blindRevealRaw,
    existing?.blindReveal,
    params.collectionName
  );

  const metadataModeRaw = pick('metadataMode');
  const parsedMetadataMode = normalizeMetadataMode(metadataModeRaw);
  const metadataMode: NftMetadataMode =
    parsedMetadataMode ||
    existing?.metadataMode ||
    (editionPool?.length || blindReveal?.enabled ? 'official_locked' : 'minter_customizable');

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
    ...(mintPhases && mintPhases.length > 0 ? { mintPhases } : {}),
    ...(metadataMode ? { metadataMode } : {}),
    ...(editionPool && editionPool.length > 0 ? { editionPool } : {}),
    ...(randomizeEditions ? { randomizeEditions: true } : {}),
    ...(usedEditionIndices && usedEditionIndices.length > 0 ? { usedEditionIndices } : {}),
    ...(blindReveal ? { blindReveal } : {}),
  };

  const explicitAccess =
    normalizeMintAccessMode(params.mintAccess) ||
    normalizeMintAccessMode(nested.accessMode) ||
    normalizeMintAccessMode(nested.mintAccess);

  const hasAuthRules = hasAuthorizationPolicyRules(candidatePolicy);
  const hasMultiPhases = Boolean(mintPhases && mintPhases.length > 0);
  const hasPublicPhase = Boolean(mintPhases?.some((p) => p.accessMode === 'community'));
  let accessMode: NftMintAccessMode;
  if (explicitAccess) {
    // If the creator explicitly configured authorization rules alongside "community" (and no open phases), enforce them as policy_gated.
    accessMode = explicitAccess === 'community' && hasAuthRules && !hasMultiPhases ? 'policy_gated' : explicitAccess;
  } else if (existing) {
    // On update without explicit accessMode, upgrade to policy_gated if authorization rules were newly added.
    accessMode = hasAuthRules && existing.accessMode !== 'private' ? 'policy_gated' : existing.accessMode;
  } else if (hasMultiPhases) {
    accessMode = hasPublicPhase ? 'community' : 'policy_gated';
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
    const mintPhases = Array.isArray(raw.mintPhases)
      ? normalizeMintPhases({
          raw: raw.mintPhases,
          defaultPriceSui: Number(BigInt(coll.mint_price_mist || '0')) / MIST_PER_SUI_NUM,
        })
      : undefined;
    const editionPool = Array.isArray(raw.editionPool)
      ? normalizeEditionPool(raw.editionPool)
      : undefined;
    const usedEditionIndices = Array.isArray(raw.usedEditionIndices)
      ? raw.usedEditionIndices.filter((n) => Number.isInteger(n) && n >= 0)
      : undefined;
    const blindReveal = raw.blindReveal
      ? normalizeBlindRevealConfig(raw.blindReveal, undefined, coll.name)
      : undefined;
    const metadataMode =
      normalizeMetadataMode(raw.metadataMode) ||
      (editionPool?.length || blindReveal?.enabled ? 'official_locked' : 'minter_customizable');

    const mode =
      normalizeMintAccessMode(raw.accessMode) ||
      (hasAuthorizationPolicyRules(raw)
        ? 'policy_gated'
        : mintPhases && mintPhases.length > 0
          ? mintPhases.some((p) => p.accessMode === 'community')
            ? 'community'
            : 'policy_gated'
          : coll.mint_paused && metadataMode !== 'official_locked' && !blindReveal?.enabled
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
    const managedAdminMint = Boolean(
      mode !== 'community' ||
        (mintPhases && mintPhases.length > 0) ||
        metadataMode === 'official_locked' ||
        blindReveal?.enabled
    );
    const paused =
      mode === 'private'
        ? true
        : managedAdminMint
          ? Boolean(raw.paused)
          : Boolean(coll.mint_paused || raw.paused);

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
      ...(mintPhases && mintPhases.length > 0 ? { mintPhases } : {}),
      metadataMode,
      ...(editionPool && editionPool.length > 0 ? { editionPool } : {}),
      ...(raw.randomizeEditions ? { randomizeEditions: true } : {}),
      ...(usedEditionIndices && usedEditionIndices.length > 0 ? { usedEditionIndices } : {}),
      ...(blindReveal ? { blindReveal } : {}),
      ...(paused ? { paused: true } : {}),
    };
  }

  // Legacy collection without stored `mintPolicy`:
  if (coll.mint_paused) {
    return { accessMode: 'private', metadataMode: 'minter_customizable', paused: true };
  }
  const isPersonalGenesis =
    String(coll.symbol || '').trim().toUpperCase() === 'GEN' &&
    /\bgenesis\b/i.test(String(coll.name || ''));
  if (isPersonalGenesis) {
    return { accessMode: 'private', metadataMode: 'minter_customizable', paused: true };
  }
  const tpl = coll.template_kind || manifest.templateKind || 'collectible_pfp';
  const defaultMode = getDefaultMintAccessForTemplate(tpl);
  return {
    accessMode: defaultMode,
    metadataMode: 'minter_customizable',
    ...(defaultMode === 'private' ? { paused: true } : {}),
  };
}

/**
 * Computes whether on-chain `NftCollection.mint_paused` should be `true`.
 * Private, policy-gated, multi-phase, official-locked, and blind-reveal collections MUST have
 * `mint_paused = true` on Sui so permissionless `mint_public*` calls cannot bypass pricing,
 * phases, authorization policies, official artwork locks, or mystery placeholders.
 */
export function computeOnChainMintPaused(policy: NftMintPolicy): boolean {
  if (policyUsesManagedAdminMint(policy)) return true;
  return Boolean(policy.paused);
}

function buildRequirementsList(rule: {
  accessMode?: string;
  allowlist?: string[];
  inviteCodeHash?: string;
  requiresInviteCode?: boolean;
  requiredCollectionId?: string;
  requiredCollectionName?: string;
  requiredCollectionRef?: string;
  requiredNftMinCount?: number;
  minSuiBalance?: number;
  requireSuiNsHandle?: boolean;
  maxPerWallet?: number;
  phaseSupplyCap?: number;
  startAtMs?: number;
  endAtMs?: number;
  mintStartAtMs?: number;
  mintEndAtMs?: number;
}): string[] {
  const requirements: string[] = [];
  if (rule.accessMode === 'private') {
    requirements.push('Creator-only issuance');
    return requirements;
  }
  if (rule.allowlist && rule.allowlist.length > 0) {
    requirements.push(`Allowlist (${rule.allowlist.length} approved)`);
  }
  if (rule.inviteCodeHash || rule.requiresInviteCode) {
    requirements.push('Invite / claim code required');
  }
  if (rule.requiredCollectionName || rule.requiredCollectionRef || rule.requiredCollectionId) {
    const target =
      rule.requiredCollectionName || rule.requiredCollectionRef || rule.requiredCollectionId;
    const minCount = rule.requiredNftMinCount || 1;
    requirements.push(
      minCount > 1 ? `Hold ${minCount}+ "${target}" NFTs` : `Hold "${target}" NFT`
    );
  }
  if (rule.minSuiBalance && rule.minSuiBalance > 0) {
    requirements.push(`Hold >= ${rule.minSuiBalance} SUI`);
  }
  if (rule.requireSuiNsHandle) {
    requirements.push('Verified .iwallet.sui handle');
  }
  if (rule.maxPerWallet && rule.maxPerWallet > 0) {
    requirements.push(`Max ${rule.maxPerWallet} per wallet`);
  }
  if (rule.phaseSupplyCap && rule.phaseSupplyCap > 0) {
    requirements.push(`Phase cap ${rule.phaseSupplyCap}`);
  }
  const openAt = rule.startAtMs ?? rule.mintStartAtMs;
  const closeAt = rule.endAtMs ?? rule.mintEndAtMs;
  if (openAt) {
    requirements.push(`Opens ${new Date(openAt).toISOString().slice(0, 16).replace('T', ' ')} UTC`);
  }
  if (closeAt) {
    requirements.push(`Closes ${new Date(closeAt).toISOString().slice(0, 16).replace('T', ' ')} UTC`);
  }
  return requirements;
}

/**
 * Sanitizes an `NftMintPolicy` for public API/UI display (strips `inviteCodeHash`, private
 * allowlist emails, and unrevealed `editionPool` entries while surfacing human-readable chips).
 */
export function toPublicMintPolicyView(policy: NftMintPolicy): PublicNftMintPolicyView {
  const requirements = buildRequirementsList(policy);

  const phases: PublicNftMintPhaseView[] | undefined =
    policy.mintPhases && policy.mintPhases.length > 0
      ? policy.mintPhases.map((p) => ({
          id: p.id,
          name: p.name,
          accessMode: p.accessMode,
          priceSui: p.priceSui,
          ...(p.maxPerWallet !== undefined ? { maxPerWallet: p.maxPerWallet } : {}),
          ...(p.phaseSupplyCap !== undefined ? { phaseSupplyCap: p.phaseSupplyCap } : {}),
          ...(p.startAtMs !== undefined ? { startAtMs: p.startAtMs } : {}),
          ...(p.endAtMs !== undefined ? { endAtMs: p.endAtMs } : {}),
          hasAllowlist: Boolean(p.allowlist && p.allowlist.length > 0),
          allowlistCount: p.allowlist?.length || 0,
          requiresInviteCode: Boolean(p.inviteCodeHash || p.requiresInviteCode),
          ...(p.requiredCollectionId ? { requiredCollectionId: p.requiredCollectionId } : {}),
          ...(p.requiredCollectionName ? { requiredCollectionName: p.requiredCollectionName } : {}),
          ...(p.requiredCollectionRef ? { requiredCollectionRef: p.requiredCollectionRef } : {}),
          ...(p.requiredNftMinCount ? { requiredNftMinCount: p.requiredNftMinCount } : {}),
          ...(p.minSuiBalance !== undefined ? { minSuiBalance: p.minSuiBalance } : {}),
          requireSuiNsHandle: Boolean(p.requireSuiNsHandle),
          ...(p.policySummary ? { policySummary: p.policySummary } : {}),
          requirements: buildRequirementsList(p),
        }))
      : undefined;

  if (phases && phases.length > 0 && requirements.length === 0) {
    requirements.push(`${phases.length} mint phases (${phases.map((p) => p.name).join(' → ')})`);
  }

  const metadataMode: NftMetadataMode = policy.metadataMode || 'minter_customizable';
  const editionPoolTotal = policy.editionPool?.length || 0;
  const usedCount = policy.usedEditionIndices?.length || 0;
  const editionPoolRemaining = Math.max(0, editionPoolTotal - usedCount);

  const blindReveal: PublicNftBlindRevealView | undefined = policy.blindReveal?.enabled
    ? {
        enabled: true,
        revealed: Boolean(policy.blindReveal.revealed),
        ...(policy.blindReveal.revealedAtMs ? { revealedAtMs: policy.blindReveal.revealedAtMs } : {}),
        placeholderImageUrl: policy.blindReveal.placeholderImageUrl,
        ...(policy.blindReveal.placeholderName
          ? { placeholderName: policy.blindReveal.placeholderName }
          : {}),
        ...(policy.blindReveal.placeholderDescription
          ? { placeholderDescription: policy.blindReveal.placeholderDescription }
          : {}),
      }
    : undefined;

  const accessLabel =
    phases && phases.length > 0
      ? policy.paused
        ? `Multi-Phase Drop · Paused`
        : `${phases.length}-Phase Drop`
      : policy.accessMode === 'community'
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
    requiresInviteCode: Boolean(
      policy.inviteCodeHash ||
        policy.requiresInviteCode ||
        phases?.some((p) => p.requiresInviteCode)
    ),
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
    metadataMode,
    hasEditionPool: editionPoolTotal > 0,
    editionPoolTotal,
    editionPoolRemaining,
    randomizeEditions: Boolean(policy.randomizeEditions),
    ...(blindReveal ? { blindReveal } : {}),
    ...(phases ? { phases } : {}),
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
  rule: {
    requiredCollectionId?: string;
    requiredCollectionRef?: string;
    requiredCollectionName?: string;
  },
  externalCount = 0
): number {
  const reqId = (rule.requiredCollectionId || '').trim().toLowerCase();
  const reqRef = (rule.requiredCollectionRef || '').trim().toLowerCase();
  const reqName = (rule.requiredCollectionName || '').trim().toLowerCase();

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

function evaluateRuleChecks(params: {
  collectionName: string;
  label: string;
  rule: {
    accessMode: 'community' | 'policy_gated';
    allowlist?: string[];
    inviteCodeHash?: string;
    requiredCollectionId?: string;
    requiredCollectionRef?: string;
    requiredCollectionName?: string;
    requiredNftMinCount?: number;
    minSuiBalance?: number;
    requireSuiNsHandle?: boolean;
  };
  ctx: MintPolicyEvaluationContext;
}): { reasons: string[]; needsInviteCode: boolean } {
  const { rule, ctx, label } = params;
  const reasons: string[] = [];
  let needsInviteCode = false;

  if (
    rule.accessMode === 'policy_gated' &&
    ctx.recipientAddress &&
    ctx.recipientAddress.trim().toLowerCase() !== ctx.minterIdentityId.trim().toLowerCase() &&
    ctx.recipientAddress.trim().toLowerCase() !== String(ctx.minterOwnerAddress || '').trim().toLowerCase()
  ) {
    reasons.push(
      `Authorized mints for ${label} must be minted to your own verified iWallet (third-party recipient issuance is creator-only).`
    );
  }

  if (rule.accessMode === 'policy_gated') {
    if (rule.allowlist && rule.allowlist.length > 0) {
      if (!matchesAllowlist(rule.allowlist, ctx)) {
        reasons.push(`Your account is not on the approved allowlist for ${label}.`);
      }
    }

    if (rule.inviteCodeHash) {
      if (!String(ctx.providedInviteCode || '').trim()) {
        needsInviteCode = true;
        reasons.push(`An invite / claim code is required to mint in ${label}.`);
      } else if (!verifyInviteCode(ctx.providedInviteCode, rule.inviteCodeHash)) {
        needsInviteCode = true;
        reasons.push(`The invite / claim code provided for ${label} is invalid.`);
      }
    }

    if (rule.requiredCollectionId || rule.requiredCollectionRef) {
      const minCount = Math.max(1, Math.floor(rule.requiredNftMinCount || 1));
      const refKey = String(rule.requiredCollectionRef || '').trim().toLowerCase();
      const extCount =
        (refKey && ctx.externalRequiredNftCountsByRef?.[refKey]) ||
        ctx.externalRequiredNftCount ||
        0;
      const ownedCount = countMatchingOwnedNfts(ctx.userOwnedNfts || [], rule, extCount);
      if (ownedCount < minCount) {
        const targetLabel =
          rule.requiredCollectionName || rule.requiredCollectionRef || rule.requiredCollectionId;
        reasons.push(
          `Requires holding at least ${minCount} active NFT${minCount > 1 ? 's' : ''} from "${targetLabel}" (you currently hold ${ownedCount}).`
        );
      }
    }

    if (rule.minSuiBalance && rule.minSuiBalance > 0) {
      const minMist = BigInt(Math.round(rule.minSuiBalance * MIST_PER_SUI_NUM));
      if (ctx.minterSuiBalanceMist < minMist) {
        const currentSui = Number(ctx.minterSuiBalanceMist) / MIST_PER_SUI_NUM;
        reasons.push(
          `Requires at least ${rule.minSuiBalance} SUI in your iWallet vault (current balance: ${currentSui.toFixed(4)} SUI).`
        );
      }
    }

    if (rule.requireSuiNsHandle && !ctx.hasVerifiedSuiNsHandle) {
      reasons.push(`Requires a verified on-chain .iwallet.sui identity handle.`);
    }
  }

  return { reasons, needsInviteCode };
}

function evaluateMultiPhaseMintPolicy(
  ctx: MintPolicyEvaluationContext
): MintPolicyEvaluationResult {
  const { collection, policy, isCreator } = ctx;
  const phases = policy.mintPhases || [];
  const nowMs = ctx.nowMs ?? Date.now();
  const qty = Math.max(1, Math.floor(ctx.quantity || 1));

  const evaluatedPhases: EvaluatedMintPhaseStatus[] = phases.map((phase) => {
    const phaseMintedCount = Math.max(0, Math.floor(ctx.phaseMintedCounts?.[phase.id] ?? 0));
    const userMintedInPhase = Math.max(0, Math.floor(ctx.userMintedByPhase?.[phase.id] ?? 0));
    const remainingInPhase =
      phase.phaseSupplyCap !== undefined
        ? Math.max(0, phase.phaseSupplyCap - phaseMintedCount)
        : undefined;
    const remainingForUser =
      phase.maxPerWallet !== undefined
        ? Math.max(0, phase.maxPerWallet - userMintedInPhase)
        : undefined;

    let scheduleState: NftMintPhaseScheduleState = 'live';
    if (phase.phaseSupplyCap !== undefined && phaseMintedCount >= phase.phaseSupplyCap) {
      scheduleState = 'sold_out';
    } else if (phase.startAtMs && nowMs < phase.startAtMs) {
      scheduleState = 'upcoming';
    } else if (phase.endAtMs && nowMs > phase.endAtMs) {
      scheduleState = 'ended';
    }

    const phaseReasons: string[] = [];
    let phaseNeedsInvite = false;

    if (scheduleState === 'sold_out') {
      phaseReasons.push(`Phase "${phase.name}" has reached its supply cap (${phase.phaseSupplyCap}).`);
    } else if (scheduleState === 'upcoming' && phase.startAtMs) {
      phaseReasons.push(
        `Phase "${phase.name}" opens on ${new Date(phase.startAtMs).toUTCString()}.`
      );
    } else if (scheduleState === 'ended' && phase.endAtMs) {
      phaseReasons.push(
        `Phase "${phase.name}" ended on ${new Date(phase.endAtMs).toUTCString()}.`
      );
    }

    if (phase.phaseSupplyCap !== undefined && phaseMintedCount + qty > phase.phaseSupplyCap) {
      if (scheduleState !== 'sold_out') {
        phaseReasons.push(
          `Only ${remainingInPhase} edition${remainingInPhase === 1 ? '' : 's'} remaining in "${phase.name}" (requested ${qty}).`
        );
      }
    }

    if (phase.maxPerWallet && phase.maxPerWallet > 0 && userMintedInPhase + qty > phase.maxPerWallet) {
      phaseReasons.push(
        `Phase "${phase.name}" limit is ${phase.maxPerWallet} per wallet (already minted ${userMintedInPhase}, remaining: ${remainingForUser}).`
      );
    }

    if (policy.maxPerWallet && policy.maxPerWallet > 0) {
      const totalUserMinted = Math.max(0, Math.floor(ctx.alreadyMintedByUser ?? 0));
      if (totalUserMinted + qty > policy.maxPerWallet) {
        const totalRem = Math.max(0, policy.maxPerWallet - totalUserMinted);
        phaseReasons.push(
          `Collection per-wallet limit is ${policy.maxPerWallet} (already minted ${totalUserMinted}, remaining: ${totalRem}).`
        );
      }
    }

    if (!isCreator) {
      const check = evaluateRuleChecks({
        collectionName: collection.name,
        label: `"${collection.name}" (${phase.name})`,
        rule: phase,
        ctx,
      });
      phaseReasons.push(...check.reasons);
      phaseNeedsInvite = check.needsInviteCode;
    }

    const eligible = isCreator
      ? true
      : scheduleState === 'live' && phaseReasons.length === 0;

    return {
      id: phase.id,
      name: phase.name,
      accessMode: phase.accessMode,
      priceSui: phase.priceSui,
      priceMist: suiToMistString(phase.priceSui),
      scheduleState,
      eligible,
      reasons: isCreator ? [] : phaseReasons,
      ...(phaseNeedsInvite ? { needsInviteCode: true } : {}),
      ...(phase.maxPerWallet !== undefined ? { maxPerWallet: phase.maxPerWallet } : {}),
      userMintedInPhase,
      ...(remainingForUser !== undefined ? { remainingForUser } : {}),
      ...(phase.phaseSupplyCap !== undefined ? { phaseSupplyCap: phase.phaseSupplyCap } : {}),
      phaseMintedCount,
      ...(remainingInPhase !== undefined ? { remainingInPhase } : {}),
      ...(phase.startAtMs !== undefined ? { startAtMs: phase.startAtMs } : {}),
      ...(phase.endAtMs !== undefined ? { endAtMs: phase.endAtMs } : {}),
      requirements: buildRequirementsList(phase),
    };
  });

  const upcomingPhases = evaluatedPhases
    .filter((p) => p.scheduleState === 'upcoming' && typeof p.startAtMs === 'number')
    .sort((a, b) => (a.startAtMs || 0) - (b.startAtMs || 0));
  const nextUpcoming = upcomingPhases[0];

  if (isCreator) {
    const liveOrFirst =
      evaluatedPhases.find((p) => p.scheduleState === 'live') || evaluatedPhases[0] || null;
    if (liveOrFirst) liveOrFirst.isSelected = true;
    return {
      allowed: true,
      mintMode: 'creator_mint',
      accessMode: policy.accessMode,
      reasons: [],
      activePhase: liveOrFirst,
      phases: evaluatedPhases,
      effectivePriceSui: 0,
      effectivePriceMist: '0',
      ...(nextUpcoming?.startAtMs
        ? { nextPhaseStartsAtMs: nextUpcoming.startAtMs, nextPhaseName: nextUpcoming.name }
        : {}),
    };
  }

  if (policy.accessMode === 'private') {
    return {
      allowed: false,
      mintMode: 'denied',
      accessMode: 'private',
      reasons: [
        `"${collection.name}" is a private collection — only its creator can mint or issue editions.`,
      ],
      phases: evaluatedPhases,
      ...(nextUpcoming?.startAtMs
        ? { nextPhaseStartsAtMs: nextUpcoming.startAtMs, nextPhaseName: nextUpcoming.name }
        : {}),
    };
  }

  if (policy.paused) {
    return {
      allowed: false,
      mintMode: 'denied',
      accessMode: policy.accessMode,
      reasons: [`Minting for "${collection.name}" is currently paused by its creator.`],
      phases: evaluatedPhases,
      ...(nextUpcoming?.startAtMs
        ? { nextPhaseStartsAtMs: nextUpcoming.startAtMs, nextPhaseName: nextUpcoming.name }
        : {}),
    };
  }

  const eligibleLive = evaluatedPhases.filter((p) => p.scheduleState === 'live' && p.eligible);
  if (eligibleLive.length > 0) {
    const preferred = ctx.preferredPhaseId
      ? eligibleLive.find((p) => p.id === ctx.preferredPhaseId)
      : undefined;
    // Automatically pick the cheapest eligible live phase (tie-break preserves configured order, e.g. OG before Public).
    const selected =
      preferred ||
      [...eligibleLive].sort((a, b) => {
        if (a.priceSui !== b.priceSui) return a.priceSui - b.priceSui;
        return evaluatedPhases.indexOf(a) - evaluatedPhases.indexOf(b);
      })[0]!;
    selected.isSelected = true;

    return {
      allowed: true,
      mintMode: 'authorized_policy_mint',
      accessMode: policy.accessMode,
      reasons: [],
      activePhase: selected,
      phases: evaluatedPhases,
      effectivePriceSui: selected.priceSui,
      effectivePriceMist: selected.priceMist,
      ...(nextUpcoming?.startAtMs
        ? { nextPhaseStartsAtMs: nextUpcoming.startAtMs, nextPhaseName: nextUpcoming.name }
        : {}),
    };
  }

  const livePhases = evaluatedPhases.filter((p) => p.scheduleState === 'live');
  const needsInviteCode = livePhases.some((p) => p.needsInviteCode);
  const denialReasons: string[] = [];
  if (livePhases.length > 0) {
    for (const lp of livePhases) {
      if (lp.reasons.length > 0) {
        denialReasons.push(`${lp.name}: ${lp.reasons[0]}`);
      }
    }
    if (nextUpcoming?.startAtMs) {
      denialReasons.push(
        `Next phase "${nextUpcoming.name}" opens on ${new Date(nextUpcoming.startAtMs).toUTCString()}.`
      );
    }
  } else if (nextUpcoming?.startAtMs) {
    denialReasons.push(
      `No phase is live yet — "${nextUpcoming.name}" opens on ${new Date(nextUpcoming.startAtMs).toUTCString()}.`
    );
  } else if (evaluatedPhases.every((p) => p.scheduleState === 'sold_out')) {
    denialReasons.push(`All mint phases for "${collection.name}" are sold out.`);
  } else {
    denialReasons.push(`All mint phases for "${collection.name}" have ended.`);
  }

  return {
    allowed: false,
    mintMode: 'denied',
    accessMode: policy.accessMode,
    reasons: denialReasons,
    ...(needsInviteCode ? { needsInviteCode: true } : {}),
    activePhase: livePhases[0] || nextUpcoming || null,
    phases: evaluatedPhases,
    ...(nextUpcoming?.startAtMs
      ? { nextPhaseStartsAtMs: nextUpcoming.startAtMs, nextPhaseName: nextUpcoming.name }
      : {}),
  };
}

/**
 * Evaluates whether a user may mint from a collection under its resolved `NftMintPolicy`.
 */
export function evaluateMintPolicy(ctx: MintPolicyEvaluationContext): MintPolicyEvaluationResult {
  const { collection, policy, isCreator } = ctx;

  // Multi-phase TradePort drop evaluation path
  if (Array.isArray(policy.mintPhases) && policy.mintPhases.length > 0) {
    return evaluateMultiPhaseMintPolicy(ctx);
  }

  const defaultPriceMist = String(collection.mint_price_mist || '0');
  const defaultPriceSui = Number(BigInt(defaultPriceMist)) / MIST_PER_SUI_NUM;

  if (isCreator) {
    return {
      allowed: true,
      mintMode: 'creator_mint',
      accessMode: policy.accessMode,
      reasons: [],
      effectivePriceSui: 0,
      effectivePriceMist: '0',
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
      effectivePriceSui: defaultPriceSui,
      effectivePriceMist: defaultPriceMist,
    };
  }

  const managedAdminMint = policyUsesManagedAdminMint(policy);
  if (
    policy.accessMode === 'community' &&
    (managedAdminMint ? Boolean(policy.paused) : Boolean(collection.mint_paused || policy.paused))
  ) {
    return {
      allowed: false,
      mintMode: 'denied',
      accessMode: 'community',
      reasons: [`Public community minting for "${collection.name}" is currently paused by its creator.`],
      effectivePriceSui: defaultPriceSui,
      effectivePriceMist: defaultPriceMist,
    };
  }

  if (policy.accessMode === 'policy_gated' && policy.paused) {
    return {
      allowed: false,
      mintMode: 'denied',
      accessMode: 'policy_gated',
      reasons: [`Authorized minting for "${collection.name}" is currently paused by its creator.`],
      effectivePriceSui: defaultPriceSui,
      effectivePriceMist: defaultPriceMist,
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
      effectivePriceSui: defaultPriceSui,
      effectivePriceMist: defaultPriceMist,
    };
  }

  const reasons: string[] = [];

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

  const ruleCheck = evaluateRuleChecks({
    collectionName: collection.name,
    label: `"${collection.name}"`,
    rule: {
      accessMode: policy.accessMode === 'policy_gated' ? 'policy_gated' : 'community',
      allowlist: policy.allowlist,
      inviteCodeHash: policy.inviteCodeHash,
      requiredCollectionId: policy.requiredCollectionId,
      requiredCollectionRef: policy.requiredCollectionRef,
      requiredCollectionName: policy.requiredCollectionName,
      requiredNftMinCount: policy.requiredNftMinCount,
      minSuiBalance: policy.minSuiBalance,
      requireSuiNsHandle: policy.requireSuiNsHandle,
    },
    ctx,
  });
  reasons.push(...ruleCheck.reasons);
  const needsInviteCode = ruleCheck.needsInviteCode;

  if (reasons.length > 0) {
    return {
      allowed: false,
      mintMode: 'denied',
      accessMode: policy.accessMode,
      reasons,
      ...(needsInviteCode ? { needsInviteCode: true } : {}),
      effectivePriceSui: defaultPriceSui,
      effectivePriceMist: defaultPriceMist,
      ...(policy.mintStartAtMs && nowMs < policy.mintStartAtMs
        ? { nextPhaseStartsAtMs: policy.mintStartAtMs, nextPhaseName: 'Mint Window' }
        : {}),
    };
  }

  return {
    allowed: true,
    mintMode:
      policy.accessMode === 'policy_gated' || managedAdminMint
        ? 'authorized_policy_mint'
        : 'public_mint',
    accessMode: policy.accessMode,
    reasons: [],
    effectivePriceSui: defaultPriceSui,
    effectivePriceMist: defaultPriceMist,
  };
}

export function formatMintPolicyDenialError(
  collectionName: string,
  result: MintPolicyEvaluationResult
): string {
  const details = result.reasons.join(' ');
  return `MINT_POLICY_DENIED: Cannot mint from "${collectionName}" — ${details}`;
}
