import { Injectable } from '@nestjs/common';
import { Transaction } from '@mysten/sui/transactions';
import type { AuthUser } from '../auth/user-context.js';
import {
  appendGasStationSuiFunding,
  computeVaultGasPrefundMist,
  computeVaultGasShareMist,
  estimateSponsoredGasBudgetMist,
  GAS_SPONSOR_ALLOWANCE_MIST,
  gasStationAddress,
  gasStationClient,
  measureTxGasUnconstrainedMist,
  MIN_PREFUND_SPONSOR_GAS_MIST,
  PREFUND_TX_GAS_BUDGET_MIST,
  readGasStationSelectablePool,
  sponsorAndSignTransaction,
  ZK_GAS_SHARE_WITHDRAW_OVERHEAD_MIST,
  type UnconstrainedGasMeasurement,
} from '../gas-station/gas-station.service.js';
import {
  appendReturnCoinToVaultAddress,
  appendReturnObjectToVaultV7,
  appendTransferObjectWithProofV7,
  appendUnstageToVaultAddress,
  appendWithdrawObjectWithProofV7,
  assembleIWalletZkWithdrawalWithClientProof,
  attachIWalletTraceLink,
  buildIWalletZkWithdrawalInTx,
  getAgentCustodyMode,
  getIWalletVaultPortfolio,
  prepareZkIntentForAction,
  resolveIWalletAgent,
  resolveOrPrepareVaultObjectProofV7,
  SUI_COIN_TYPE,
  tryProveIntentViaLocalMachineSigner,
  withVaultMutationLock,
} from '../iwallet_zk.js';
import { listOnChainPlatformUsers, resolvePlatformRecipient } from '../suins_match.js';
import { fetchRealtimeSuiPrice } from '../price/sui-price.js';
import { getSuiNetwork, getSuiNftProtocolConfig } from '../utils/constants.js';
import type { ClientProofSubmission } from '../zk/zk-executor.js';
import {
  checkSuiCliAvailability,
  compileNftTemplateContract,
  DEFAULT_NFT_WEBSITE_URL,
  renderNftContractFromTemplate,
  resolveDefaultNftProjectUrl,
  type NftTemplateCompileRequest,
} from './nft-template-compiler.js';
import {
  getNftTemplateDescriptor,
  listNftTemplateDescriptors,
  type NftCustomFieldSpec,
  type NftDeploymentMode,
  type NftTemplateKind,
} from './nft-template-registry.js';
import {
  buildMintPolicyFromInput,
  computeOnChainMintPaused,
  evaluateMintPolicy,
  formatMintPolicyDenialError,
  policyUsesManagedAdminMint,
  resolveCollectionMintPolicy,
  selectEditionsFromPool,
  toPublicMintPolicyView,
  type EvaluatedMintPhaseStatus,
  type NftBlindRevealInput,
  type NftEditionManifestEntry,
  type NftMetadataMode,
  type NftMintAccessMode,
  type NftMintPhaseInput,
  type NftMintPolicy,
  type NftMintPolicyInput,
} from './nft-mint-policy.js';
import {
  appendUniversalTransferPolicySettlement,
  computeExternalPolicyRoyaltyMist,
  resolveExternalTransferPolicy,
  type ResolvedExternalTransferPolicy,
  type TransferPolicyResolverDeps,
} from './sui-transfer-policy.resolver.js';
import {
  clearExternalListingsCache,
  discoverVerifiedExternalKioskListings,
  syncUserExternalOwnedNfts,
  verifySingleExternalKioskListing,
  type ExternalKioskIndexerDeps,
} from './external-kiosk-indexer.service.js';
import {
  buildDiceBearUrl,
  buildNftArtStudioPayload,
  getDiceBearPalette,
  getDiceBearStyle,
  normalizeDiceBearStyle,
  recommendDiceBearStylesForTemplate,
  sanitizeSeed,
  type DiceBearBackgroundFill,
  type DiceBearCategoryId,
  type DiceBearFormat,
  type DiceBearStyleSlug,
  type NftArtworkSpec,
} from './dicebear-catalog.js';
import {
  clampExpressionSpeed,
  normalizeExpressionMotion,
  normalizeExpressionPreset,
  renderDiceBearExpressionSvg,
  supportsFaceExpressionAnimation,
} from './dicebear-expression-animator.js';
import { nftArtworkStorageSingleton } from './nft-artwork-storage.service.js';
import {
  countCollectionPhaseMintsFromDb,
  countUserMintsForCollectionFromDb,
  getNftCollectionByIdOrName,
  getPlatformNftByIdOrName,
  getProtocolObjectId,
  getUserKioskByKioskIdFromDb,
  getUserKioskFromDb,
  listCollectionActivityFromDb,
  listCollectionNftsFromDb,
  listMarketplaceListingsFromDb,
  listNftActivityForAnalyticsFromDb,
  listNftCollectionsFromDb,
  listNftMarketplaceActivity,
  listPlatformNftsForAnalyticsFromDb,
  listUserNftsFromDb,
  recordNftMarketplaceActivity,
  recordVaultTransaction,
  saveNftCollectionToDb,
  saveUserKioskToDb,
  updateNftCollectionInDb,
  updatePlatformNftInDb,
  upsertPlatformNftInDb,
  type NftAccessoryMeta,
  type NftCollectionRecord,
  type NftCustodyState,
  type PlatformNftRecord,
  type UserKioskRecord,
} from '../db.js';

export const MIST_PER_SUI = 1_000_000_000n;
export const MAX_ROYALTY_BPS = 2500;
export const MAX_BATCH_MINT = 10;
export const MIN_PUBLISH_GAS_MIST = 110_000_000n; // 0.11 SUI realistic minimum for Move 2024 NFT package publish
export const DEDICATED_PUBLISH_AUTO_PREFUND_MIN_VAULT_MIST = 1_200_000_000n; // 1.2 SUI minimum vault balance before auto-prefunding a dedicated publish
export const DEDICATED_PUBLISH_FOLLOWUP_RESERVE_MIST = 40_000_000n; // 0.04 SUI reserve for Tx 2 (setup_display_v2) + Tx 3 (create_collection) + Tx 4 (genesis Edition #1 mint)
export const IDEAL_PUBLISH_GAS_MIST = 150_000_000n; // 0.15 SUI preferred headroom
export const PUBLISH_GAS_HEADROOM_MIST = 5_000_000n; // 0.005 SUI safety buffer for Kiosk + boot tx

/**
 * Mysten Labs canonical `@mysten/kiosk` TransferPolicy rules packages (`kiosk_lock_rule`).
 * Using Mysten's canonical package ensures full interoperability with Suiscan, SuiVision,
 * TradePort, and `@mysten/kiosk` on both Sui Mainnet and Testnet.
 */
export const MYSTEN_KIOSK_RULES_PACKAGE_IDS = {
  mainnet: '0x434b5bd8f6a7b05fede0ff46c6e511d71ea326ed38056e3bcd681d2d7c2a7879',
  testnet: '0xbd8fc1947cf119350184107a3087e2dc27efefa0dd82e25a1f699069fe81a585',
} as const;

export function resolveSuiNetworkName(): 'mainnet' | 'testnet' {
  const net = String(process.env.SUI_NETWORK || 'testnet').trim().toLowerCase();
  return net === 'mainnet' ? 'mainnet' : 'testnet';
}

export function resolveCanonicalKioskRulesPackageId(): string {
  const envOverride = (process.env.SUI_KIOSK_RULES_PACKAGE_ID || '').trim();
  if (/^0x[0-9a-fA-F]{1,64}$/.test(envOverride)) return envOverride;
  return MYSTEN_KIOSK_RULES_PACKAGE_IDS[resolveSuiNetworkName()];
}

export function getSuiscanBaseUrl(): string {
  return `https://suiscan.xyz/${resolveSuiNetworkName()}`;
}

export function computeAdaptivePublishGasBudget(
  availableMist: bigint
):
  | { ok: true; gasBudgetMist: bigint }
  | { ok: false; availableMist: bigint; minRequiredMist: bigint } {
  if (availableMist < MIN_PUBLISH_GAS_MIST) {
    return {
      ok: false,
      availableMist,
      minRequiredMist: MIN_PUBLISH_GAS_MIST,
    };
  }
  if (availableMist >= IDEAL_PUBLISH_GAS_MIST) {
    return { ok: true, gasBudgetMist: IDEAL_PUBLISH_GAS_MIST };
  }
  const adapted = availableMist - PUBLISH_GAS_HEADROOM_MIST;
  return {
    ok: true,
    gasBudgetMist: adapted >= MIN_PUBLISH_GAS_MIST ? adapted : MIN_PUBLISH_GAS_MIST,
  };
}

export interface NftProtocolConfig {
  packageId: string;
  transferPolicyId: string;
  nftType: string;
  schemaVersion?: string;
}

export function parseSchemaVersionTuple(schemaVersion?: string): [number, number] {
  const parts = String(schemaVersion || '2.0').trim().split('.');
  const major = Number.parseInt(parts[0] || '2', 10);
  const minor = Number.parseInt(parts[1] || '0', 10);
  return [Number.isFinite(major) ? major : 2, Number.isFinite(minor) ? minor : 0];
}

export function isSchemaVersionAtLeast(
  schemaVersion: string | undefined,
  minMajor: number,
  minMinor: number
): boolean {
  const [major, minor] = parseSchemaVersionTuple(schemaVersion);
  return major > minMajor || (major === minMajor && minor >= minMinor);
}

/**
 * Encodes an NFT artwork or website URL argument for the target Move module schema:
 * - v2.3+: `vector<u8>` passed straight into `url::new_unsafe_from_bytes(...)` (exact Sui `create-nft` standard)
 * - v2.0–v2.2: `String` (`0x1::string::String`)
 */
export function encodeMoveUrlArg(tx: Transaction, urlValue: string, schemaVersion?: string) {
  const clean = String(urlValue || '').trim();
  if (isSchemaVersionAtLeast(schemaVersion, 2, 3)) {
    return tx.pure.vector('u8', Array.from(Buffer.from(clean, 'utf8')));
  }
  return tx.pure.string(clean);
}

export function suiToMist(suiAmount: number | string | undefined | null): bigint {
  const n = Number(suiAmount ?? 0);
  if (!Number.isFinite(n) || n <= 0) return 0n;
  return BigInt(Math.round(n * 1_000_000_000));
}

export function mistToSuiNumber(mist: string | bigint | number | undefined | null): number {
  try {
    const raw = BigInt(mist ?? 0);
    return Number((Number(raw) / 1_000_000_000).toFixed(6));
  } catch {
    return 0;
  }
}

export function computeRoyaltyMist(salePriceMist: bigint, royaltyBps: number): bigint {
  const clampedBps = BigInt(Math.max(0, Math.min(MAX_ROYALTY_BPS, Math.round(royaltyBps || 0))));
  if (salePriceMist <= 0n || clampedBps <= 0n) return 0n;
  return (salePriceMist * clampedBps + 9_999n) / 10_000n;
}

export function normalizeAttributesMap(
  raw?: Record<string, unknown> | Array<{ key: string; value: string }> | null
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const k = String(item?.key || '').trim();
      const v = String(item?.value ?? '').trim();
      if (k) out[k.slice(0, 64)] = v.slice(0, 160);
    }
    return out;
  }
  for (const [kRaw, vRaw] of Object.entries(raw)) {
    const k = String(kRaw || '').trim();
    if (!k) continue;
    const v = String(vRaw ?? '').trim();
    out[k.slice(0, 64)] = v.slice(0, 160);
  }
  return out;
}

export function assertCollectionOwnership(
  collection: NftCollectionRecord,
  identityId: string,
  user: AuthUser
): void {
  const callerIds = new Set(
    [identityId, user.address, user.agentId, user.gmail]
      .filter(Boolean)
      .map((v) => String(v).trim().toLowerCase())
  );
  const owned =
    callerIds.has(collection.creator_identity_id.toLowerCase()) ||
    callerIds.has(collection.creator_address.toLowerCase()) ||
    (Boolean(collection.creator_gmail) && callerIds.has(collection.creator_gmail!.toLowerCase()));
  if (!owned) {
    throw new Error(
      `Forbidden: you do not own collection "${collection.name}" (${collection.collection_id}).`
    );
  }
}

export function assertNftOwnership(
  nft: PlatformNftRecord,
  identityId: string,
  user: AuthUser
): void {
  const callerIds = new Set(
    [identityId, user.address, user.agentId, user.gmail]
      .filter(Boolean)
      .map((v) => String(v).trim().toLowerCase())
  );
  const owned =
    callerIds.has(nft.owner_identity_id.toLowerCase()) ||
    callerIds.has(nft.owner_address.toLowerCase()) ||
    (Boolean(nft.owner_gmail) && callerIds.has(nft.owner_gmail!.toLowerCase()));
  if (!owned) {
    throw new Error(`Forbidden: you do not own NFT "${nft.name}" (${nft.nft_id}).`);
  }
}

/**
 * Strips private unrevealed blind-drop truth from an NFT record before returning it via any
 * public or user-facing API so collectors cannot peek at rare traits before the creator reveals.
 */
export function sanitizeNftForPublic(nft: PlatformNftRecord): PlatformNftRecord {
  const cs = nft.custom_state_json;
  if (!cs || !('_unrevealedTruth' in cs)) return nft;
  const { _unrevealedTruth: _omit, ...safeState } = cs;
  return {
    ...nft,
    custom_state_json: safeState,
  };
}

export interface NftTraitRarityBucket {
  traitType: string;
  values: Array<{ value: string; count: number; rarityPct: number }>;
}

/**
 * Computes per-trait distribution & rarity percentages across all revealed non-burned NFTs
 * in a collection (TradePort-style trait rarity explorer).
 */
export function computeTraitDistribution(nfts: PlatformNftRecord[]): NftTraitRarityBucket[] {
  const active = nfts.filter(
    (n) => n.custody_state !== 'BURNED' && n.custom_state_json?.blindUnrevealed !== true
  );
  if (active.length === 0) return [];
  const counts = new Map<string, Map<string, number>>();
  for (const nft of active) {
    const attrs = nft.attributes_json || {};
    for (const [k, v] of Object.entries(attrs)) {
      const traitType = String(k || '').trim();
      const val = String(v ?? '').trim();
      if (!traitType || !val) continue;
      let valMap = counts.get(traitType);
      if (!valMap) {
        valMap = new Map<string, number>();
        counts.set(traitType, valMap);
      }
      valMap.set(val, (valMap.get(val) || 0) + 1);
    }
    if (nft.tier && nft.tier.trim() && nft.tier !== 'Unrevealed') {
      let tierMap = counts.get('Tier');
      if (!tierMap) {
        tierMap = new Map<string, number>();
        counts.set('Tier', tierMap);
      }
      tierMap.set(nft.tier.trim(), (tierMap.get(nft.tier.trim()) || 0) + 1);
    }
  }
  const total = active.length;
  return Array.from(counts.entries())
    .map(([traitType, valMap]) => ({
      traitType,
      values: Array.from(valMap.entries())
        .map(([value, count]) => ({
          value,
          count,
          rarityPct: Number(((count / total) * 100).toFixed(1)),
        }))
        .sort((a, b) => a.count - b.count || a.value.localeCompare(b.value)),
    }))
    .sort((a, b) => a.traitType.localeCompare(b.traitType));
}

export function detectNftMediaMeta(
  imageUrl: string,
  preferredAnimated?: boolean
): { mediaType: string; animated: boolean; animationUrl: string } {
  const url = String(imageUrl || '').trim();
  const lower = url.toLowerCase();
  const isSvg =
    lower.includes('/svg?') ||
    lower.endsWith('.svg') ||
    lower.startsWith('data:image/svg+xml');
  const isGif = lower.includes('.gif') || lower.startsWith('data:image/gif');
  const isPng =
    lower.includes('/png?') ||
    lower.endsWith('.png') ||
    lower.startsWith('data:image/png');
  const isWebp = lower.includes('.webp') || lower.startsWith('data:image/webp');
  const isJpeg =
    lower.includes('.jpg') ||
    lower.includes('.jpeg') ||
    lower.startsWith('data:image/jpeg');

  const mediaType = isSvg
    ? 'image/svg+xml'
    : isPng
      ? 'image/png'
      : isWebp
        ? 'image/webp'
        : isGif
          ? 'image/gif'
          : isJpeg
            ? 'image/jpeg'
            : '';

  const hasAnimQuery = /[?&]animation=true(?:&|$)/i.test(url);
  const animated = isGif
    ? true
    : isSvg
      ? preferredAnimated !== undefined
        ? Boolean(preferredAnimated) && (hasAnimQuery || !lower.includes('api.dicebear.com'))
        : hasAnimQuery
      : false;

  return {
    mediaType,
    animated,
    animationUrl: animated ? url : '',
  };
}

export function buildSuiscanCollectionUrl(nftType: string): string {
  return `${getSuiscanBaseUrl()}/collection/${encodeURIComponent(String(nftType || '').trim())}`;
}

export function buildSuiscanNewNftsUrl(): string {
  return `${getSuiscanBaseUrl()}/nfts/new-nfts`;
}

/**
 * Registers Sui Object Display V2 (`0x2::display_registry` at shared object `0xd`) directly as
 * top-level PTB commands (`new_with_publisher` -> `set` -> `share`), matching verified
 * Suiscan-indexed Display V2 collections (`image_url` -> `{url}` for Sui `create-nft` `url: sui::url::Url`).
 */
export function appendDirectDisplayV2Registration(
  tx: Transaction,
  params: {
    nftType: string;
    publisherId: string;
    ownerAddress: string;
    imageFieldName?: 'url' | 'image_url';
    collectionName?: string | null;
    collectionDescription?: string | null;
    projectUrl?: string | null;
    includeWebsiteLink?: boolean;
  }
): void {
  const imgTemplate = `{${params.imageFieldName || 'url'}}`;
  const resolvedProjectUrl = resolveDefaultNftProjectUrl(params.projectUrl);
  const [dispObj, dispCap] = tx.moveCall({
    target: '0x2::display_registry::new_with_publisher',
    typeArguments: [params.nftType],
    arguments: [tx.object('0xd'), tx.object(params.publisherId)],
  });
  const entries: Array<[string, string]> = [
    ['name', '{name}'],
    ['description', '{description}'],
    ['image_url', imgTemplate],
    ...(params.collectionName?.trim()
      ? ([['collection', params.collectionName.trim()]] as Array<[string, string]>)
      : []),
    ...(params.collectionDescription?.trim()
      ? ([['collection_description', params.collectionDescription.trim()]] as Array<[string, string]>)
      : []),
    ['creator', '{creator}'],
    ...(params.includeWebsiteLink ? ([['link', '{website}']] as Array<[string, string]>) : []),
    ['project_url', resolvedProjectUrl],
  ];
  for (const [k, v] of entries) {
    tx.moveCall({
      target: '0x2::display_registry::set',
      typeArguments: [params.nftType],
      arguments: [dispObj, dispCap, tx.pure.string(k), tx.pure.string(v)],
    });
  }
  tx.moveCall({
    target: '0x2::display_registry::share',
    typeArguments: [params.nftType],
    arguments: [dispObj],
  });
  tx.transferObjects([dispCap], tx.pure.address(params.ownerAddress));
}

export interface LaunchCollectionInput {
  name: string;
  symbol?: string;
  description?: string;
  /** Primary collection/NFT artwork image URL (backed on-chain by `url: sui::url::Url`). */
  url?: string;
  /** @deprecated Prefer `url` (retained as fallback for legacy callers). */
  imageUrl?: string;
  projectUrl?: string;
  website?: string;
  dicebearStyle?: string;
  dicebearSeedPrefix?: string;
  dicebearEditionSeeds?: string[];
  dicebearBackground?: string;
  dicebearPaletteId?: string;
  dicebearFormat?: DiceBearFormat;
  dicebearAnimated?: boolean;
  expressionPreset?: string;
  expressionMotion?: string;
  expressionSpeed?: number;
  expressionCustomFrames?: Array<Record<string, string>>;
  customImageUrls?: string[];
  templateKind?: NftTemplateKind;
  deploymentMode?: NftDeploymentMode;
  moduleName?: string;
  structName?: string;
  transferable?: boolean;
  customFields?: NftCustomFieldSpec[];
  customEvents?: string[];
  templateConfig?: Record<string, unknown>;
  maxSupply?: number;
  mintPriceSui?: number;
  royaltyPct?: number;
  royaltyBps?: number;
  lockInKioskDefault?: boolean;
  mutableMetadata?: boolean;
  /**
   * Collection mint access mode:
   * - `community`: open public community mint
   * - `private`: creator-only issuance (on-chain `mint_paused = true`)
   * - `policy_gated`: authorization-gated mint (non-creators must satisfy configured policy rules)
   * Defaults by template (`collectible_pfp`/`event_ticket`/`gaming_asset` -> `community`;
   * `membership_pass`/`soulbound_badge`/`custom` -> `private`; auto-switches to `policy_gated` if any
   * authorization rule like allowlist, inviteCode, requiredCollectionRef, minSuiBalance, or requireSuiNsHandle is set).
   */
  mintAccess?: NftMintAccessMode | string;
  mintPaused?: boolean;
  mintPolicy?: NftMintPolicyInput;
  allowlist?: string[] | string;
  inviteCode?: string;
  requiredCollectionRef?: string;
  requiredNftMinCount?: number;
  minSuiBalance?: number;
  requireSuiNsHandle?: boolean;
  maxPerWallet?: number;
  mintStartAtMs?: number | string;
  mintEndAtMs?: number | string;
  policySummary?: string;
  /** Ordered TradePort-style multi-phase mint schedule (e.g. OG Allowlist -> Holder WL -> Public). */
  mintPhases?: NftMintPhaseInput[];
  /** Official drop metadata lock (`official_locked`) vs open creative mint (`minter_customizable`). */
  metadataMode?: NftMetadataMode | string;
  /** Curated 1-of-1 edition manifest pool (guaranteed zero duplicates). */
  editionPool?: NftEditionManifestEntry[];
  /** Randomize 1-of-1 selection from `editionPool`. */
  randomizeEditions?: boolean;
  /** Mystery / Blind Reveal drop configuration (placeholder until creator triggers `reveal_nft_collection`). */
  blindReveal?: NftBlindRevealInput;
  /**
   * When true (default for dedicated Move package launches), automatically mints Genesis
   * Edition #1 immediately after launch (Gas Station sponsored) so Suiscan indexes the
   * collection on `/nfts/collections` and Edition #1 on `/nfts/new-nfts` right away.
   */
  autoMintGenesis?: boolean;
}

export interface PreviewContractInput extends NftTemplateCompileRequest {
  compile?: boolean;
}

export interface ExecuteNftActionInput {
  nftRef: string;
  action:
    | 'check_in_ticket'
    | 'redeem_ticket'
    | 'update_seat'
    | 'renew_pass'
    | 'upgrade_tier'
    | 'award_points'
    | 'set_pass_active'
    | 'level_up'
    | 'grant_xp'
    | 'update_combat_stats'
    | 'revoke_credential'
    | 'update_custom_fields'
    | 'emit_custom_event';
  params?: Record<string, any>;
}

export interface CollectionMoveConfig {
  packageId: string;
  moduleName: string;
  structName: string;
  nftType: string;
  transferPolicyId: string;
  transferable: boolean;
  templateKind: NftTemplateKind;
  customFields: NftCustomFieldSpec[];
  deploymentMode: NftDeploymentMode;
  schemaVersion: string;
}

export function resolveCollectionMoveConfig(coll: NftCollectionRecord): CollectionMoveConfig {
  const parts = String(coll.nft_type || '').split('::');
  const moduleName = (coll.module_name || parts[1] || 'collection').trim();
  const structName = (coll.struct_name || parts[2] || 'IWalletNft').trim();
  const packageId = (coll.package_id || parts[0] || '').trim();
  const nftType = coll.nft_type || `${packageId}::${moduleName}::${structName}`;
  const manifest = coll.contract_manifest_json || {};
  const templateKind = (coll.template_kind || manifest.templateKind || 'collectible_pfp') as NftTemplateKind;
  const transferable =
    coll.transferable !== undefined
      ? Boolean(coll.transferable)
      : manifest.transferable !== undefined
        ? Boolean(manifest.transferable)
        : templateKind !== 'soulbound_badge';
  return {
    packageId,
    moduleName,
    structName,
    nftType,
    transferPolicyId: coll.transfer_policy_id || '',
    transferable,
    templateKind,
    customFields: Array.isArray(manifest.customFields) ? manifest.customFields : [],
    deploymentMode: (coll.deployment_mode || 'shared_fast') as NftDeploymentMode,
    schemaVersion: String(manifest.schemaVersion || '2.0'),
  };
}

export interface UpdateCollectionInput {
  collectionRef: string;
  description?: string;
  /** Primary collection artwork URL (backed on-chain by `NftCollection.cover_url`). */
  url?: string;
  /** @deprecated Prefer `url` (retained as fallback for legacy callers). */
  imageUrl?: string;
  /** Optional custom company/startup/DAO/project website URL stored for future mints & Display metadata. */
  projectUrl?: string;
  /** Optional alias for `projectUrl`. */
  website?: string;
  maxSupply?: number;
  mintPriceSui?: number;
  royaltyPct?: number;
  royaltyBps?: number;
  lockInKioskDefault?: boolean;
  mintPaused?: boolean;
  mintAccess?: NftMintAccessMode | string;
  mintPolicy?: NftMintPolicyInput;
  allowlist?: string[] | string | null;
  inviteCode?: string | null;
  clearInviteCode?: boolean;
  requiredCollectionRef?: string | null;
  requiredNftMinCount?: number | null;
  minSuiBalance?: number | null;
  requireSuiNsHandle?: boolean;
  maxPerWallet?: number | null;
  mintStartAtMs?: number | string | null;
  mintEndAtMs?: number | string | null;
  policySummary?: string | null;
  mintPhases?: NftMintPhaseInput[] | null;
  metadataMode?: NftMetadataMode | string | null;
  editionPool?: NftEditionManifestEntry[] | null;
  randomizeEditions?: boolean;
  blindReveal?: NftBlindRevealInput | null;
}

export interface MintNftInput {
  collectionRef?: string;
  name?: string;
  description?: string;
  /** Optional invite / claim code required when minting from a code-gated authorization collection. */
  inviteCode?: string;
  /** Optional preferred phase ID in a multi-phase drop (defaults to cheapest eligible live phase). */
  phaseId?: string;
  /** Primary NFT image URL (backed on-chain by `url: sui::url::Url`). */
  url?: string;
  /** @deprecated Prefer `url` (retained as fallback for legacy callers). */
  imageUrl?: string;
  dicebearStyle?: string;
  dicebearSeedPrefix?: string;
  dicebearEditionSeeds?: string[];
  dicebearBackground?: string;
  dicebearPaletteId?: string;
  dicebearFormat?: DiceBearFormat;
  dicebearAnimated?: boolean;
  expressionPreset?: string;
  expressionMotion?: string;
  expressionSpeed?: number;
  expressionCustomFrames?: Array<Record<string, string>>;
  customImageUrls?: string[];
  projectUrl?: string;
  website?: string;
  tier?: string;
  attributes?: Record<string, unknown> | Array<{ key: string; value: string }>;
  customState?: Record<string, unknown>;
  quantity?: number;
  lockInKiosk?: boolean;
  placeInKiosk?: boolean;
  recipientAddress?: string;
}

export interface ManageKioskCustodyInput {
  nftRef: string;
  action: 'place' | 'lock' | 'take';
  recipientAddress?: string;
  nftType?: string;
}

export interface ManipulateNftInput {
  nftRef: string;
  name?: string;
  description?: string;
  /** Primary NFT image URL (backed on-chain by `url: sui::url::Url`). */
  url?: string;
  /** @deprecated Prefer `url` (retained as fallback for legacy callers). */
  imageUrl?: string;
  dicebearStyle?: string;
  dicebearSeed?: string;
  dicebearBackground?: string;
  dicebearPaletteId?: string;
  dicebearFormat?: DiceBearFormat;
  dicebearAnimated?: boolean;
  tier?: string;
  setAttributes?: Record<string, unknown> | Array<{ key: string; value: string }>;
  removeAttributes?: string[];
  attachAccessory?: {
    slot: string;
    name: string;
    imageUrl?: string;
    bonus?: string;
  };
  detachAccessorySlot?: string;
  freezeMetadata?: boolean;
}

export interface ListNftInput {
  nftRef: string;
  priceSui: number;
  exclusiveBuyer?: string;
}

export interface WithdrawProfitsInput {
  scope?: 'kiosk' | 'collection' | 'all';
  collectionRef?: string;
  amountSui?: number;
}

export interface VaultGasShareExecutionMeta {
  vaultGasShareMist: bigint;
  vaultGasShareSui: number;
  sponsoredGasMist: bigint;
  sponsoredGasSui: number;
  estimatedGasMist: bigint;
}

export interface VaultGasProofContext {
  proof?: ClientProofSubmission;
  /** Groth16 proof authorizing V7 extraction/transfer of an `IIdentityV2`-owned NFT object. */
  objectProof?: ClientProofSubmission;
  /** Exact MIST amount proven on device (prevents EIntentMismatch from minor simulation jitter). */
  lockedVaultGasShareMist?: bigint;
  /** True when the proof was generated for the 2-step vault gas pre-fund -> sponsored action flow. */
  gasPrefundMode?: boolean;
}

type SponsoredExecutionOutcome =
  | {
      status: 'executed';
      digest: string;
      createdObjects: Array<{ objectId: string; objectType: string }>;
      gasMeta: VaultGasShareExecutionMeta;
    }
  | {
      status: 'REQUIRES_CLIENT_ZK_PROOF';
      custodyMode: 'user-machine';
      pendingZkIntent: any;
      message: string;
    };

function gasShareFields(gasMeta?: VaultGasShareExecutionMeta): Record<string, any> {
  if (!gasMeta || gasMeta.vaultGasShareMist <= 0n) return {};
  return {
    vaultGasShareMist: gasMeta.vaultGasShareMist.toString(),
    vaultGasShareSui: gasMeta.vaultGasShareSui,
    sponsoredGasMist: gasMeta.sponsoredGasMist.toString(),
    sponsoredGasSui: gasMeta.sponsoredGasSui,
  };
}

export interface NftKioskRuntimeDeps {
  resolveProtocolConfig?: () => Promise<NftProtocolConfig>;
  resolveUserVault?: (user: AuthUser) => Promise<{
    identityId: string;
    agentName: string;
    ownerAddress: string;
    gmail: string | null;
    suiBalanceMist: bigint;
  }>;
  executeTx?: (
    tx: Transaction,
    opts?: { gasBudgetMist?: bigint }
  ) => Promise<{
    digest: string;
    createdObjects: Array<{ objectId: string; objectType: string }>;
  }>;
  estimateGasMist?: (tx: Transaction) => Promise<{
    estimatedMist: bigint;
    budgetMist: bigint;
    availableMist: bigint;
  }>;
  measureGasUnconstrainedMist?: (tx: Transaction) => Promise<UnconstrainedGasMeasurement>;
  appendVaultGasShare?: (
    tx: Transaction,
    params: {
      vault: { identityId: string; agentName: string; suiBalanceMist: bigint };
      vaultShareMist: bigint;
      recipientAddress: string;
      gasProof?: ClientProofSubmission;
      alreadyStagedSuiInTx?: boolean;
      resumePayload?: Record<string, any>;
    }
  ) => Promise<
    | { ok: true }
    | {
        status: 'REQUIRES_CLIENT_ZK_PROOF';
        custodyMode: 'user-machine';
        pendingZkIntent: any;
        message: string;
      }
  >;
  readKioskProfitsMist?: (kioskId: string) => Promise<bigint>;
  readCollectionRoyaltyMist?: (collectionId: string) => Promise<bigint>;
  inspectObjectOwner?: (
    objectId: string
  ) => Promise<{ ownerAddress: string | null; version: string; digest: string } | null>;
  resolveVaultObjectProof?: typeof resolveOrPrepareVaultObjectProofV7;
  resolveRecipient?: (target: string) => Promise<{ address: string; label: string; isExternal: boolean }>;
  fetchSuiPriceUsd?: () => Promise<number>;
  compileTemplate?: typeof compileNftTemplateContract;
  externalIndexerDeps?: ExternalKioskIndexerDeps;
  policyResolverDeps?: TransferPolicyResolverDeps;
}

function isRecoverableDedicatedPrePublishError(err: unknown): boolean {
  if (err && typeof err === 'object' && (err as any).afterPrefund === true) {
    return false;
  }
  const msg = err instanceof Error ? err.message : String(err || '');
  return /(?:EXCEEDS_POLICY_BUDGET|INSUFFICIENT_IWALLET_BALANCE|GAS_STATION_LOW_SUI|TEMPLATE_COMPILE_FAILED)/i.test(
    msg
  );
}

function defaultParseObjectFieldBigInt(objJson: any, fieldPath: string[]): bigint {
  let cur = objJson;
  for (const key of fieldPath) {
    if (cur && typeof cur === 'object' && key in cur) {
      cur = cur[key];
    } else {
      return 0n;
    }
  }
  if (typeof cur === 'string' || typeof cur === 'number' || typeof cur === 'bigint') {
    try {
      return BigInt(cur);
    } catch {
      return 0n;
    }
  }
  if (cur && typeof cur === 'object' && 'value' in cur) {
    try {
      return BigInt((cur as any).value);
    } catch {
      return 0n;
    }
  }
  return 0n;
}

@Injectable()
export class NftKioskService {
  private readonly deps: NftKioskRuntimeDeps;

  constructor(deps: NftKioskRuntimeDeps = {}) {
    this.deps = deps;
  }

  /**
   * Composes a multi-frame DiceBear 11.x face expression SVG and persists it to durable
   * public HTTPS storage (`nft-artwork` Supabase bucket / fallback) so on-chain `url: Url`
   * and Sui Display V2 `image_url="{url}"` render the animated expression natively everywhere.
   */
  private async renderAndHostExpressionAvatarUrl(
    user: AuthUser,
    opts: {
      style: DiceBearStyleSlug;
      seed: string;
      preset?: string | null;
      motion?: string | null;
      speed?: number | null;
      customFrames?: Array<Record<string, string>> | null;
      backgroundColor?: string;
      backgroundFill?: DiceBearBackgroundFill;
    }
  ): Promise<string | null> {
    if (this.deps.executeTx) {
      return null;
    }
    try {
      const rendered = await renderDiceBearExpressionSvg({
        style: opts.style,
        seed: opts.seed,
        preset: opts.preset || 'wink_smile',
        customFrames: opts.customFrames,
        motion: opts.motion || 'still',
        speed: opts.speed ?? 1,
        backgroundColor: opts.backgroundColor,
        backgroundFill: opts.backgroundFill,
      });
      const safeName = sanitizeSeed(`${opts.seed}-${rendered.preset}`, 'expr-avatar');
      const uploaded = await nftArtworkStorageSingleton.uploadBatch(user, [
        {
          filename: `${safeName}.svg`,
          mimeType: 'image/svg+xml',
          dataBase64: Buffer.from(rendered.svg, 'utf8').toString('base64'),
        },
      ]);
      return uploaded.assets[0]?.url || null;
    } catch (err) {
      console.warn(
        `[NftKioskService] Expression SVG render/upload failed for ${opts.style}/${opts.seed}; falling back to standard DiceBear URL:`,
        err instanceof Error ? err.message : String(err)
      );
      return null;
    }
  }

  async resolveProtocolConfig(): Promise<NftProtocolConfig> {
    if (this.deps.resolveProtocolConfig) {
      return this.deps.resolveProtocolConfig();
    }
    const envCfg = getSuiNftProtocolConfig();
    const [dbPkg, dbPolicy, dbSchemaVersion] = await Promise.all([
      envCfg.packageId ? Promise.resolve('') : getProtocolObjectId('nft_protocol_package_id', ''),
      envCfg.transferPolicyId ? Promise.resolve('') : getProtocolObjectId('nft_transfer_policy_id', ''),
      getProtocolObjectId('nft_protocol_schema_version', ''),
    ]);
    const packageId = (envCfg.packageId || dbPkg || '').trim();
    const transferPolicyId = (envCfg.transferPolicyId || dbPolicy || '').trim();
    const schemaVersion = (process.env.NFT_PROTOCOL_SCHEMA_VERSION || dbSchemaVersion || '2.5').trim();
    if (!packageId || !transferPolicyId) {
      throw new Error(
        `NFT_PROTOCOL_NOT_DEPLOYED: nft_protocol Move package is not published on Sui ${getSuiNetwork()} yet.`
      );
    }
    return {
      packageId,
      transferPolicyId,
      nftType: `${packageId}::collection::IWalletNft`,
      schemaVersion,
    };
  }

  async resolveUserVault(user: AuthUser) {
    if (this.deps.resolveUserVault) {
      return this.deps.resolveUserVault(user);
    }
    const portfolio = await getIWalletVaultPortfolio();
    if (!portfolio.hasIWallet || !portfolio.identityId) {
      throw new Error(
        'No provisioned iWallet (IIdentityV2) found for your account. Complete iWallet onboarding first.'
      );
    }
    return {
      identityId: portfolio.identityId,
      agentName: portfolio.agentName || 'iWallet',
      ownerAddress: user.address || portfolio.identityId,
      gmail: user.gmail || null,
      suiBalanceMist: BigInt(portfolio.sui.balanceMist || '0'),
    };
  }

  /**
   * Executes a sponsored NFT/Kiosk PTB under the platform fee rule:
   * - Gas Station sponsors up to `GAS_SPONSOR_ALLOWANCE_MIST` (0.05 SUI) per action.
   * - If measured gas exceeds 0.05 SUI and the Gas Station holds enough upfront SUI, withdraws the
   *   remainder (`E + overhead - 0.05 SUI`) from the user's `IIdentityV2` vault directly into the
   *   Gas Station's unified Address Balance (`0x2::coin::send_funds`) INSIDE the same atomic PTB.
   * - If the Gas Station currently holds less than the upfront `gasBudget` (e.g. `< 1.3 SUI` for a
   *   Move publish) while still holding `>= 0.012 SUI`, automatically runs a 2-step flow with ONE
   *   user ZK approval: PTB 1 withdraws the exact needed gas from the user's vault into Gas Station
   *   Address Balance (`0x2::coin::send_funds`), then PTB 2 executes the sponsored main action.
   * - Uses local machine signer automatically when available, or returns `REQUIRES_CLIENT_ZK_PROOF`
   *   (`action: 'nft_gas_share'`) for device-proved pause/resume.
   */
  private async executeWithVaultGasShare(
    user: AuthUser,
    tx: Transaction,
    opts: {
      vault: {
        identityId: string;
        agentName: string;
        ownerAddress: string;
        gmail: string | null;
        suiBalanceMist: bigint;
      };
      action: string;
      resumePayload?: Record<string, any>;
      gasProofCtx?: VaultGasProofContext;
      alreadyStagedSuiInTx?: boolean;
      /** SUI (in MIST) already committed by the main action leg in `tx` (e.g. paid mint or Kiosk buy). */
      reservedSuiMist?: bigint;
      gasBudgetMist?: bigint;
      followUpGasReserveMist?: bigint;
    }
  ): Promise<SponsoredExecutionOutcome> {
    const zeroMeta: VaultGasShareExecutionMeta = {
      vaultGasShareMist: 0n,
      vaultGasShareSui: 0,
      sponsoredGasMist: 0n,
      sponsoredGasSui: 0,
      estimatedGasMist: 0n,
    };
    const reservedSuiMist = opts.reservedSuiMist && opts.reservedSuiMist > 0n ? opts.reservedSuiMist : 0n;
    const availableVaultSui =
      opts.vault.suiBalanceMist > reservedSuiMist ? opts.vault.suiBalanceMist - reservedSuiMist : 0n;
    const finalizeDeferredUnstageIfNeeded = () => {
      if (opts.alreadyStagedSuiInTx) {
        appendUnstageToVaultAddress(tx, {
          identityId: opts.vault.identityId,
          coinType: SUI_COIN_TYPE,
          bagKey: SUI_COIN_TYPE,
        });
      }
    };

    // Fast path for unit tests that inject only `executeTx` without a gas estimator
    if (this.deps.executeTx && !this.deps.estimateGasMist) {
      finalizeDeferredUnstageIfNeeded();
      const exec = await this.deps.executeTx(tx, { gasBudgetMist: opts.gasBudgetMist });
      return { status: 'executed', ...exec, gasMeta: zeroMeta };
    }

    let estimate: { estimatedMist: bigint; budgetMist: bigint; availableMist: bigint } | null = null;
    let lowGasStationErr: Error | null = null;
    try {
      estimate = this.deps.estimateGasMist
        ? await this.deps.estimateGasMist(tx)
        : await estimateSponsoredGasBudgetMist(tx);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/GAS_STATION_LOW_SUI/i.test(msg)) {
        lowGasStationErr = err instanceof Error ? err : new Error(msg);
      } else {
        // Simulation failed for a Move abort or transient RPC issue; execute with default budget so
        // the real on-chain error surfaces cleanly in server diagnostics.
        console.warn(`[NftKioskService] Gas estimation skipped (${opts.action}): ${msg}`);
      }
    }

    // Auto-prefund path: Gas Station cannot cover upfront gasBudget alone, so measure true gas
    // unconstrained (`checksEnabled: false`), pre-fund Gas Station Address Balance from the user's
    // iWallet vault in PTB 1 (~0.015 SUI sponsor gas), then execute the sponsored main PTB immediately.
    if (lowGasStationErr) {
      let measured: UnconstrainedGasMeasurement | null = null;
      try {
        measured = this.deps.measureGasUnconstrainedMist
          ? await this.deps.measureGasUnconstrainedMist(tx)
          : !this.deps.estimateGasMist
            ? await measureTxGasUnconstrainedMist(tx)
            : null;
      } catch (measureErr) {
        console.warn(
          `[NftKioskService] Unconstrained gas simulation failed (${opts.action}): ${
            measureErr instanceof Error ? measureErr.message : String(measureErr)
          }`
        );
      }

      if (!measured) {
        console.warn(`[NftKioskService] ${lowGasStationErr.message}`);
        throw lowGasStationErr;
      }

      const prefundCalc = computeVaultGasPrefundMist({
        estimatedMist: measured.estimatedMist,
        budgetMist: measured.budgetMist,
        availableMist: measured.availableMist,
        followUpReserveMist: opts.followUpGasReserveMist,
        vaultSuiBalanceMist: availableVaultSui,
      });

      if (!prefundCalc.canSponsorPrefundTx || prefundCalc.prefundMist <= 0n) {
        console.warn(`[NftKioskService] ${lowGasStationErr.message}`);
        throw lowGasStationErr;
      }

      let prefundMist = prefundCalc.prefundMist;
      if (
        opts.gasProofCtx?.lockedVaultGasShareMist &&
        opts.gasProofCtx.lockedVaultGasShareMist > 0n
      ) {
        const locked = opts.gasProofCtx.lockedVaultGasShareMist;
        const diff = locked > prefundMist ? locked - prefundMist : prefundMist - locked;
        if (opts.gasProofCtx.gasPrefundMode || diff <= 100_000_000n) {
          prefundMist = locked;
        }
      }

      if (opts.vault.suiBalanceMist < prefundMist) {
        throw new Error(
          `INSUFFICIENT_IWALLET_BALANCE: Your iWallet needs ${mistToSuiNumber(
            prefundMist
          )} SUI to cover network fees for this action, but your vault holds ${mistToSuiNumber(
            opts.vault.suiBalanceMist
          )} SUI.`
        );
      }

      const prefundTx = new Transaction();
      if (this.deps.appendVaultGasShare) {
        const appended = await this.deps.appendVaultGasShare(prefundTx, {
          vault: opts.vault,
          vaultShareMist: prefundMist,
          recipientAddress: gasStationAddress,
          gasProof: opts.gasProofCtx?.proof,
          alreadyStagedSuiInTx: false,
          resumePayload: {
            ...(opts.resumePayload || {}),
            vaultGasShareMist: prefundMist.toString(),
            gasPrefundMode: true,
          },
        });
        if ('status' in appended && appended.status === 'REQUIRES_CLIENT_ZK_PROOF') {
          return appended;
        }
      } else {
        const agent = await resolveIWalletAgent(opts.vault.agentName);
        const custodyMode = getAgentCustodyMode(agent);
        let effectiveGasProof = opts.gasProofCtx?.proof;

        if (!effectiveGasProof && custodyMode === 'user-machine') {
          const localProof = await tryProveIntentViaLocalMachineSigner({
            agentName: agent.name,
            asset: 'SUI',
            amountInBaseUnits: prefundMist,
            recipientAddress: gasStationAddress,
          });
          if (localProof) {
            effectiveGasProof = localProof;
          } else {
            return prepareZkIntentForAction({
              action: 'nft_gas_share',
              agentName: agent.name,
              asset: 'SUI',
              amountInBaseUnits: prefundMist,
              recipientAddress: gasStationAddress,
              actionPayload: {
                ...(opts.resumePayload || {}),
                vaultGasShareMist: prefundMist.toString(),
                gasPrefundMode: true,
              },
            });
          }
        }

        const zkRes = effectiveGasProof
          ? await assembleIWalletZkWithdrawalWithClientProof(prefundTx, {
              agentName: agent.name,
              asset: 'SUI',
              amountInBaseUnits: prefundMist,
              recipientAddress: gasStationAddress,
              skipStaging: false,
              ...effectiveGasProof,
            })
          : await buildIWalletZkWithdrawalInTx(prefundTx, {
              agentName: agent.name,
              asset: 'SUI',
              amountInBaseUnits: prefundMist,
              recipientAddress: gasStationAddress,
              skipStaging: false,
            });
        appendGasStationSuiFunding(prefundTx, zkRes.withdrawnCoin);
      }

      const prefundBudget =
        measured.availableMist < PREFUND_TX_GAS_BUDGET_MIST
          ? measured.availableMist
          : PREFUND_TX_GAS_BUDGET_MIST;

      console.log(
        `[NftKioskService] Gas (${opts.action}): Gas Station low (${mistToSuiNumber(
          measured.availableMist
        )} SUI < ${mistToSuiNumber(measured.budgetMist)} SUI needed) -> auto-prefunding ${mistToSuiNumber(
          prefundMist
        )} SUI from iWallet into Gas Station Address Balance (PTB 1 budget ${mistToSuiNumber(
          prefundBudget
        )} SUI)`
      );

      const prefundExec = await this.executeSponsoredTx(prefundTx, {
        gasBudgetMist: prefundBudget,
        skipEstimate: true,
      });

      console.log(
        `[NftKioskService] Gas (${opts.action}): prefund settled (${prefundExec.digest}) -> executing sponsored main PTB (budget ${mistToSuiNumber(
          measured.budgetMist
        )} SUI)`
      );

      let mainExec: { digest: string; createdObjects: Array<{ objectId: string; objectType: string }> };
      try {
        mainExec = await this.executeSponsoredTx(tx, {
          gasBudgetMist: measured.budgetMist,
          skipEstimate: true,
        });
      } catch (mainErr) {
        const mainMsg = mainErr instanceof Error ? mainErr.message : String(mainErr);
        if (!this.deps.executeTx && /GAS_STATION_LOW_SUI/i.test(mainMsg)) {
          // Brief backoff in case fullnode balance indexing lags behind prefund finality
          await new Promise((r) => setTimeout(r, 900));
          try {
            mainExec = await this.executeSponsoredTx(tx, {
              gasBudgetMist: measured.budgetMist,
              skipEstimate: true,
            });
          } catch (retryErr: any) {
            if (retryErr && typeof retryErr === 'object') retryErr.afterPrefund = true;
            throw retryErr;
          }
        } else {
          if (mainErr && typeof mainErr === 'object') (mainErr as any).afterPrefund = true;
          throw mainErr;
        }
      }

      await recordVaultTransaction({
        txDigest: prefundExec.digest,
        identityId: opts.vault.identityId,
        userAddress: user.address || null,
        userGmail: user.gmail || null,
        protocol: 'gas',
        action: 'nft_gas_share',
        category: 'nft',
        direction: 'OUT',
        assetSymbol: 'SUI',
        coinType: SUI_COIN_TYPE,
        amountRaw: prefundMist,
        amountFormatted: `${mistToSuiNumber(prefundMist)} SUI`,
        counterpartyAddress: gasStationAddress,
        summary: `Pre-funded ${mistToSuiNumber(prefundMist)} SUI network fee for ${opts.action}`,
        metadata: {
          parentAction: opts.action,
          mainTxDigest: mainExec.digest,
          prefundMode: true,
          estimatedGasMist: measured.estimatedMist.toString(),
          sponsoredGasMist: prefundCalc.sponsoredMist.toString(),
          vaultGasShareMist: prefundMist.toString(),
        },
      }).catch(() => {});

      return {
        status: 'executed',
        ...mainExec,
        gasMeta: {
          vaultGasShareMist: prefundMist,
          vaultGasShareSui: mistToSuiNumber(prefundMist),
          sponsoredGasMist: prefundCalc.sponsoredMist,
          sponsoredGasSui: mistToSuiNumber(prefundCalc.sponsoredMist),
          estimatedGasMist: measured.estimatedMist,
        },
      };
    }

    if (!estimate) {
      finalizeDeferredUnstageIfNeeded();
      const exec = await this.executeSponsoredTx(tx, {
        gasBudgetMist: opts.gasBudgetMist,
        skipEstimate: true,
      });
      return { status: 'executed', ...exec, gasMeta: zeroMeta };
    }

    const share = computeVaultGasShareMist({
      estimatedMist: estimate.estimatedMist,
      vaultSuiBalanceMist: availableVaultSui,
    });
    const isWithinSponsorAllowance = estimate.estimatedMist <= GAS_SPONSOR_ALLOWANCE_MIST;

    // Empty / brand-new iWallet (vault has insufficient SUI) + tx <= 0.05 SUI -> Gas Station sponsors 100%.
    if (share.vaultShareMist <= 0n && !opts.gasProofCtx?.gasPrefundMode) {
      finalizeDeferredUnstageIfNeeded();
      const finalBudget =
        opts.gasBudgetMist && opts.gasBudgetMist > estimate.budgetMist
          ? opts.gasBudgetMist
          : estimate.budgetMist;
      console.log(
        `[NftKioskService] Gas (${opts.action}): ~${mistToSuiNumber(estimate.estimatedMist)} SUI <= ${mistToSuiNumber(
          GAS_SPONSOR_ALLOWANCE_MIST
        )} SUI allowance (Gas Station sponsored for low/new vault, budget ${mistToSuiNumber(finalBudget)} SUI)`
      );
      const exec = await this.executeSponsoredTx(tx, {
        gasBudgetMist: finalBudget,
        skipEstimate: true,
      });
      return {
        status: 'executed',
        ...exec,
        gasMeta: {
          vaultGasShareMist: 0n,
          vaultGasShareSui: 0,
          sponsoredGasMist: share.sponsoredMist,
          sponsoredGasSui: mistToSuiNumber(share.sponsoredMist),
          estimatedGasMist: estimate.estimatedMist,
        },
      };
    }

    // Funded iWallet reimburses 100% of gas (or excess above 0.05 SUI if partially funded) inside the SAME PTB.
    let vaultShareMist = share.vaultShareMist;
    if (
      opts.gasProofCtx?.lockedVaultGasShareMist &&
      opts.gasProofCtx.lockedVaultGasShareMist > 0n
    ) {
      const locked = opts.gasProofCtx.lockedVaultGasShareMist;
      const diff = locked > share.vaultShareMist ? locked - share.vaultShareMist : share.vaultShareMist - locked;
      if (opts.gasProofCtx.gasPrefundMode || diff <= 50_000_000n) {
        vaultShareMist = locked;
      }
    }

    if (availableVaultSui < vaultShareMist) {
      throw new Error(
        `INSUFFICIENT_IWALLET_BALANCE: Your iWallet needs ${mistToSuiNumber(
          vaultShareMist
        )} SUI to cover network fees for this action, but your vault holds ${mistToSuiNumber(
          availableVaultSui
        )} SUI.`
      );
    }

    let appendedGasReimbursement = false;
    if (this.deps.appendVaultGasShare) {
      const appended = await this.deps.appendVaultGasShare(tx, {
        vault: opts.vault,
        vaultShareMist,
        recipientAddress: gasStationAddress,
        gasProof: opts.gasProofCtx?.proof,
        alreadyStagedSuiInTx: opts.alreadyStagedSuiInTx,
        resumePayload: opts.resumePayload,
      });
      if ('status' in appended && appended.status === 'REQUIRES_CLIENT_ZK_PROOF') {
        return appended;
      }
      appendedGasReimbursement = true;
    } else {
      const agent = await resolveIWalletAgent(opts.vault.agentName);
      const custodyMode = getAgentCustodyMode(agent);
      let effectiveGasProof = opts.gasProofCtx?.proof;

      if (!effectiveGasProof && custodyMode === 'user-machine') {
        const localProof = await tryProveIntentViaLocalMachineSigner({
          agentName: agent.name,
          asset: 'SUI',
          amountInBaseUnits: vaultShareMist,
          recipientAddress: gasStationAddress,
        });
        if (localProof) {
          effectiveGasProof = localProof;
        } else if (isWithinSponsorAllowance && opts.gasProofCtx?.objectProof) {
          // Remote cloud browser user already signed an object proof for this small tx; avoid double prompt
          finalizeDeferredUnstageIfNeeded();
        } else {
          try {
            return await prepareZkIntentForAction({
              action: 'nft_gas_share',
              agentName: agent.name,
              asset: 'SUI',
              amountInBaseUnits: vaultShareMist,
              recipientAddress: gasStationAddress,
              actionPayload: {
                ...(opts.resumePayload || {}),
                vaultGasShareMist: vaultShareMist.toString(),
              },
            });
          } catch (prepErr) {
            if (!isWithinSponsorAllowance) {
              throw prepErr;
            }
            console.warn(
              `[NftKioskService] Small-action ZK gas-share prep fell back to Gas Station (${opts.action}): ${
                prepErr instanceof Error ? prepErr.message : String(prepErr)
              }`
            );
            finalizeDeferredUnstageIfNeeded();
          }
        }
      }

      if (effectiveGasProof || custodyMode !== 'user-machine') {
        try {
          const zkRes = effectiveGasProof
            ? await assembleIWalletZkWithdrawalWithClientProof(tx, {
                agentName: agent.name,
                asset: 'SUI',
                amountInBaseUnits: vaultShareMist,
                recipientAddress: gasStationAddress,
                skipStaging: Boolean(opts.alreadyStagedSuiInTx),
                deferUnstage: false,
                ...effectiveGasProof,
              })
            : await buildIWalletZkWithdrawalInTx(tx, {
                agentName: agent.name,
                asset: 'SUI',
                amountInBaseUnits: vaultShareMist,
                recipientAddress: gasStationAddress,
                skipStaging: Boolean(opts.alreadyStagedSuiInTx),
                deferUnstage: false,
              });
          appendGasStationSuiFunding(tx, zkRes.withdrawnCoin);
          appendedGasReimbursement = true;
        } catch (gasErr) {
          if (!isWithinSponsorAllowance) {
            throw gasErr;
          }
          console.warn(
            `[NftKioskService] Vault gas reimbursement fell back to Gas Station for small action (${opts.action}): ${
              gasErr instanceof Error ? gasErr.message : String(gasErr)
            }`
          );
          finalizeDeferredUnstageIfNeeded();
        }
      }
    }

    if (!appendedGasReimbursement) {
      const finalBudget =
        opts.gasBudgetMist && opts.gasBudgetMist > estimate.budgetMist
          ? opts.gasBudgetMist
          : estimate.budgetMist;
      const exec = await this.executeSponsoredTx(tx, {
        gasBudgetMist: finalBudget,
        skipEstimate: true,
      });
      return {
        status: 'executed',
        ...exec,
        gasMeta: {
          vaultGasShareMist: 0n,
          vaultGasShareSui: 0,
          sponsoredGasMist: estimate.estimatedMist,
          sponsoredGasSui: mistToSuiNumber(estimate.estimatedMist),
          estimatedGasMist: estimate.estimatedMist,
        },
      };
    }

    // Re-measure the combined PTB (action + vault gas-share withdrawal) so the gas cap is exact
    let combinedBudget = estimate.budgetMist + ZK_GAS_SHARE_WITHDRAW_OVERHEAD_MIST * 2n;
    if (!this.deps.executeTx && !this.deps.estimateGasMist) {
      try {
        const combinedEst = await estimateSponsoredGasBudgetMist(tx);
        if (combinedEst.budgetMist > combinedBudget) {
          combinedBudget = combinedEst.budgetMist;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/GAS_STATION_LOW_SUI/i.test(msg)) throw err;
        // Fall back to bumped budget if combined simulation fails transiently
      }
    }
    if (estimate.availableMist > 0n && combinedBudget > estimate.availableMist) {
      combinedBudget = estimate.availableMist;
    }

    console.log(
      `[NftKioskService] Gas (${opts.action}): ~${mistToSuiNumber(estimate.estimatedMist)} SUI -> vault pays ${mistToSuiNumber(
        vaultShareMist
      )} SUI, Gas Station sponsors ${mistToSuiNumber(share.sponsoredMist)} SUI (budget ${mistToSuiNumber(
        combinedBudget
      )} SUI)`
    );

    const exec = await this.executeSponsoredTx(tx, {
      gasBudgetMist: combinedBudget,
      skipEstimate: true,
    });

    await recordVaultTransaction({
      txDigest: exec.digest,
      identityId: opts.vault.identityId,
      userAddress: user.address || null,
      userGmail: user.gmail || null,
      protocol: 'gas',
      action: 'nft_gas_share',
      category: 'nft',
      direction: 'OUT',
      assetSymbol: 'SUI',
      coinType: SUI_COIN_TYPE,
      amountRaw: vaultShareMist,
      amountFormatted: `${mistToSuiNumber(vaultShareMist)} SUI`,
      counterpartyAddress: gasStationAddress,
      summary: `Covered ${mistToSuiNumber(vaultShareMist)} SUI network fee above ${mistToSuiNumber(
        share.sponsoredMist
      )} SUI sponsored allowance (${opts.action})`,
      metadata: {
        parentAction: opts.action,
        estimatedGasMist: estimate.estimatedMist.toString(),
        sponsoredGasMist: share.sponsoredMist.toString(),
        vaultGasShareMist: vaultShareMist.toString(),
      },
    }).catch(() => {});

    return {
      status: 'executed',
      ...exec,
      gasMeta: {
        vaultGasShareMist: vaultShareMist,
        vaultGasShareSui: mistToSuiNumber(vaultShareMist),
        sponsoredGasMist: share.sponsoredMist,
        sponsoredGasSui: mistToSuiNumber(share.sponsoredMist),
        estimatedGasMist: estimate.estimatedMist,
      },
    };
  }

  private async executeSponsoredTx(
    tx: Transaction,
    opts?: { gasBudgetMist?: bigint; skipEstimate?: boolean }
  ): Promise<{
    digest: string;
    createdObjects: Array<{ objectId: string; objectType: string }>;
  }> {
    if (this.deps.executeTx) {
      return this.deps.executeTx(tx, opts);
    }

    // Measure the real gas cost with a free simulation instead of guessing a fixed budget
    // (e.g. a 3-module Move package publish costs ~1.1 SUI on Testnet, far above 0.15 SUI).
    let gasBudgetMist = opts?.gasBudgetMist;
    if (!opts?.skipEstimate) {
      try {
        const estimate = await estimateSponsoredGasBudgetMist(tx);
        if (!gasBudgetMist || estimate.budgetMist > gasBudgetMist) {
          gasBudgetMist = estimate.budgetMist;
        }
        console.log(
          `[NftKioskService] Gas estimate: ~${mistToSuiNumber(estimate.estimatedMist)} SUI -> budget ${mistToSuiNumber(
            gasBudgetMist
          )} SUI (sponsor holds ${mistToSuiNumber(estimate.availableMist)} SUI)`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/GAS_STATION_LOW_SUI/i.test(msg)) {
          console.warn(`[NftKioskService] ${msg}`);
          throw err;
        }
        // Simulation failed for another reason (e.g. Move abort): execute with the default budget
        // so the real on-chain error surfaces in diagnostics.
        console.warn(`[NftKioskService] Gas estimation skipped: ${msg}`);
      }
    }

    const res = await sponsorAndSignTransaction(tx, {
      include: { effects: true, objectTypes: true },
      ...(gasBudgetMist ? { gasBudgetMist } : {}),
    });
    if (res.$kind === 'FailedTransaction') {
      throw new Error(
        `Sui transaction failed: ${res.FailedTransaction.status.error?.message || 'Unknown Move abort'}`
      );
    }
    await gasStationClient.waitForTransaction({ result: res });
    const createdObjects: Array<{ objectId: string; objectType: string }> = [];
    for (const ch of res.Transaction.effects.changedObjects) {
      if (ch.idOperation === 'Created') {
        createdObjects.push({
          objectId: ch.objectId,
          objectType: res.Transaction.objectTypes[ch.objectId] || '',
        });
      }
    }
    return { digest: res.Transaction.digest, createdObjects };
  }

  private async inspectVaultObjectOwner(
    objectId: string
  ): Promise<{ ownerAddress: string | null; version: string; digest: string } | null> {
    if (this.deps.inspectObjectOwner) {
      return this.deps.inspectObjectOwner(objectId);
    }
    try {
      const res = await gasStationClient.getObject({ objectId });
      const obj = (res as any)?.object;
      if (!obj) return null;
      const owner = obj.owner;
      const ownerAddress =
        owner && owner.$kind === 'AddressOwner' ? String(owner.AddressOwner || '') : null;
      return {
        ownerAddress,
        version: String(obj.version || ''),
        digest: String(obj.digest || ''),
      };
    } catch {
      return null;
    }
  }

  /**
   * Checks whether a `WALLET`-custodied NFT is natively held at `AddressOwner(vault.identityId)`
   * (V7 non-custodial `IIdentityV2` vault custody) vs legacy gas-station address custody.
   * When held by `IIdentityV2`, resolves a Groth16 ZK proof bound to `(nonce, object_id_tag_v7, recipient)`
   * and appends `withdraw_object_with_proof_v7` or `transfer_object_with_proof_v7` into `tx`.
   */
  private async extractVaultOwnedNftForTx(
    tx: Transaction,
    params: {
      vault: { identityId: string; agentName: string };
      nftId: string;
      nftName: string;
      nftType: string;
      mode: 'extract' | 'transfer';
      recipientAddress: string;
      resumePayload: Record<string, any>;
      objectProof?: ClientProofSubmission;
    }
  ): Promise<
    | { status: 'ok'; nftArg: any; fromVaultV7: boolean }
    | { status: 'transferred_in_move'; fromVaultV7: true }
    | {
        status: 'REQUIRES_CLIENT_ZK_PROOF';
        custodyMode: 'user-machine';
        pendingZkIntent: any;
        message: string;
      }
  > {
    const info = await this.inspectVaultObjectOwner(params.nftId);
    const ownedByIdentity = Boolean(
      info?.ownerAddress &&
        info.version &&
        info.digest &&
        info.ownerAddress.toLowerCase() === params.vault.identityId.toLowerCase()
    );
    if (!ownedByIdentity || !info) {
      return { status: 'ok', nftArg: tx.object(params.nftId), fromVaultV7: false };
    }

    const resolveProof = this.deps.resolveVaultObjectProof || resolveOrPrepareVaultObjectProofV7;
    const proofRes = await resolveProof({
      agentName: params.vault.agentName,
      objectId: params.nftId,
      objectLabel: params.nftName,
      recipientAddress: params.recipientAddress,
      actionPayload: params.resumePayload,
      clientProof: params.objectProof,
    });
    if (!proofRes.ok) {
      return {
        status: proofRes.status,
        custodyMode: proofRes.custodyMode,
        pendingZkIntent: proofRes.pendingZkIntent,
        message: proofRes.message,
      };
    }

    const objectRef = {
      objectId: params.nftId,
      version: info.version,
      digest: info.digest,
    };

    if (params.mode === 'transfer') {
      appendTransferObjectWithProofV7(tx, {
        identityId: params.vault.identityId,
        objectType: params.nftType,
        objectRef,
        recipientAddress: params.recipientAddress,
        proof: proofRes.proof,
      });
      return { status: 'transferred_in_move', fromVaultV7: true };
    }

    const nftArg = appendWithdrawObjectWithProofV7(tx, {
      identityId: params.vault.identityId,
      objectType: params.nftType,
      objectRef,
      recipientAddress: params.recipientAddress,
      proof: proofRes.proof,
    });
    return { status: 'ok', nftArg, fromVaultV7: true };
  }

  private async readKioskProfitsMist(kioskId: string): Promise<bigint> {
    if (this.deps.readKioskProfitsMist) {
      return this.deps.readKioskProfitsMist(kioskId);
    }
    try {
      const obj = await gasStationClient.getObject({
        objectId: kioskId,
        include: { json: true },
      });
      const json = (obj as any)?.object?.json;
      return defaultParseObjectFieldBigInt(json, ['profits']);
    } catch {
      return 0n;
    }
  }

  private async readCollectionRoyaltyMist(collectionId: string): Promise<bigint> {
    if (this.deps.readCollectionRoyaltyMist) {
      return this.deps.readCollectionRoyaltyMist(collectionId);
    }
    try {
      const obj = await gasStationClient.getObject({
        objectId: collectionId,
        include: { json: true },
      });
      const json = (obj as any)?.object?.json;
      return defaultParseObjectFieldBigInt(json, ['royalty_balance']);
    } catch {
      return 0n;
    }
  }

  private async resolveRecipientAddress(
    rawRecipient: string
  ): Promise<{ address: string; label: string; isExternal: boolean }> {
    if (this.deps.resolveRecipient) {
      return this.deps.resolveRecipient(rawRecipient);
    }
    const clean = rawRecipient.trim();
    if (/^0x[0-9a-fA-F]{16,64}$/.test(clean)) {
      return { address: clean.toLowerCase(), label: clean, isExternal: true };
    }
    const resolved = await resolvePlatformRecipient(clean);
    if (resolved.status !== 'exact_onchain' || !resolved.targetAddress) {
      const candidate = 'candidateDomain' in resolved ? resolved.candidateDomain : clean;
      throw new Error(
        `Recipient "${candidate || clean}" could not be verified on Sui Testnet.`
      );
    }
    const isExternal = !String(resolved.domain || '')
      .toLowerCase()
      .endsWith('.iwallet.sui');
    return {
      address: resolved.targetAddress.toLowerCase(),
      label: resolved.domain || resolved.label || resolved.targetAddress,
      isExternal,
    };
  }

  private async getSuiUsdPrice(): Promise<number> {
    if (this.deps.fetchSuiPriceUsd) return this.deps.fetchSuiPriceUsd();
    try {
      const q = await fetchRealtimeSuiPrice({ currency: 'USD' });
      return Number(q?.priceUsd || q?.price || 0);
    } catch {
      return 0;
    }
  }

  /**
   * Auto-provisions a dedicated shared Sui `0x2::kiosk::Kiosk` + `KioskOwnerCap`
   * bound 1:1 to the user's `IIdentityV2` vault (mirroring DeepBook BalanceManager).
   */
  async ensureUserKiosk(user: AuthUser): Promise<{
    kiosk: UserKioskRecord;
    createdNow: boolean;
  }> {
    const vault = await this.resolveUserVault(user);
    const existing = await getUserKioskFromDb(vault.identityId);
    if (existing) {
      return { kiosk: existing, createdNow: false };
    }

    return withVaultMutationLock(`kiosk_init:${vault.identityId.toLowerCase()}`, async () => {
      const recheck = await getUserKioskFromDb(vault.identityId);
      if (recheck) {
        return { kiosk: recheck, createdNow: false };
      }

      const tx = new Transaction();
      const [kioskObj, kioskCap] = tx.moveCall({
        target: '0x2::kiosk::new',
        arguments: [],
      });
      tx.moveCall({
        target: '0x2::kiosk::set_owner_custom',
        arguments: [kioskObj, kioskCap, tx.pure.address(vault.identityId)],
      });
      tx.moveCall({
        target: '0x2::transfer::public_share_object',
        typeArguments: ['0x2::kiosk::Kiosk'],
        arguments: [kioskObj],
      });
      tx.transferObjects([kioskCap], tx.pure.address(gasStationAddress));
      attachIWalletTraceLink(tx, vault.identityId, 'nft', 'create_kiosk', vault.agentName);

      const execRes = await this.executeSponsoredTx(tx);
      const kioskCreated = execRes.createdObjects.find((o) =>
        o.objectType.includes('::kiosk::Kiosk') && !o.objectType.includes('KioskOwnerCap')
      );
      const capCreated = execRes.createdObjects.find((o) =>
        o.objectType.includes('::kiosk::KioskOwnerCap')
      );
      if (!kioskCreated || !capCreated) {
        throw new Error('Kiosk creation succeeded on-chain but Kiosk / KioskOwnerCap IDs were not found.');
      }

      const saved = await saveUserKioskToDb({
        identityId: vault.identityId,
        ownerAddress: vault.ownerAddress,
        userGmail: vault.gmail,
        kioskId: kioskCreated.objectId,
        kioskCapId: capCreated.objectId,
        txDigest: execRes.digest,
      });

      await Promise.all([
        recordVaultTransaction({
          txDigest: execRes.digest,
          identityId: vault.identityId,
          userAddress: user.address || null,
          userGmail: user.gmail || null,
          protocol: 'nft',
          action: 'create_kiosk',
          category: 'nft',
          direction: 'SELF',
          summary: `Created personal Sui Kiosk (${kioskCreated.objectId.slice(0, 10)}...)`,
          metadata: { kioskId: kioskCreated.objectId, kioskCapId: capCreated.objectId },
        }),
        recordNftMarketplaceActivity({
          eventKind: 'KIOSK_CREATED',
          kioskId: kioskCreated.objectId,
          actorIdentityId: vault.identityId,
          summary: `Created personal Sui Kiosk`,
          txDigest: execRes.digest,
        }),
      ]);

      return { kiosk: saved, createdNow: true };
    });
  }

  /**
   * 0a. Lists all 6 built-in generic Move 2024 NFT contract templates & live compiler readiness.
   */
  async listTemplates() {
    const cli = await checkSuiCliAvailability();
    return {
      suiCliAvailable: cli.available,
      suiCliVersion: cli.version,
      defaultDeploymentMode: (cli.available ? 'dedicated_contract' : 'shared_fast') as NftDeploymentMode,
      templates: listNftTemplateDescriptors(),
    };
  }

  /**
   * 0b. Renders (and optionally dry-run compiles) a bespoke Move 2024 NFT contract before publishing.
   */
  async previewContract(input: PreviewContractInput) {
    const rendered = renderNftContractFromTemplate(input);
    const cli = await checkSuiCliAvailability();
    let compileResult: {
      compiled: boolean;
      moduleCount: number;
      dependencyCount: number;
      compileDurationMs: number;
      cacheHit: boolean;
      error?: string;
    } = {
      compiled: false,
      moduleCount: 0,
      dependencyCount: 0,
      compileDurationMs: 0,
      cacheHit: false,
    };

    if (input.compile !== false) {
      if (!cli.available) {
        compileResult.error = 'Sui CLI unavailable in current environment; shared_fast fallback will be used.';
      } else {
        const compiled = await compileNftTemplateContract(input);
        compileResult = {
          compiled: true,
          moduleCount: compiled.modules.length,
          dependencyCount: compiled.dependencies.length,
          compileDurationMs: compiled.compileDurationMs,
          cacheHit: compiled.cacheHit,
        };
      }
    }

    return {
      status: 'previewed',
      suiCliAvailable: cli.available,
      templateKind: rendered.templateKind,
      packageName: rendered.packageName,
      moduleName: rendered.moduleName,
      structName: rendered.structName,
      transferable: rendered.transferable,
      moveTypePreview: `0x<PUBLISHED_PACKAGE>::${rendered.moduleName}::${rendered.structName}`,
      sourceSha256: rendered.sourceSha256,
      manifest: rendered.manifest,
      compilation: compileResult,
      mainMoveSource: rendered.mainMoveSource,
      hasRoyaltyRule: Boolean(rendered.royaltyRuleSource),
      hasKioskLockRule: Boolean(rendered.kioskLockRuleSource),
    };
  }

  /**
   * 0.5. Interactive DiceBear v11.x Artwork Studio Catalog (7 curated categories, 69 verified styles, 22 animated SVG styles)
   * + template-matched agent recommendations + custom collection upload readiness.
   */
  browseArtStyles(input?: {
    templateKind?: NftTemplateKind;
    categoryId?: DiceBearCategoryId | 'recommended' | 'animated';
    style?: string;
    collectionName?: string;
    projectUrl?: string;
    intent?: 'launch' | 'mint';
    seedPrefix?: string;
    quantity?: number;
    mode?: 'dicebear' | 'upload';
    format?: DiceBearFormat;
    animated?: boolean;
    paletteId?: string;
  }) {
    const studio = buildNftArtStudioPayload(input);
    return {
      status: 'art_studio_ready',
      ...studio,
      categorySummary: studio.categories.map((c) => ({
        id: c.id,
        name: c.name,
        styleCount: c.styleCount,
        animatedCount: c.animatedCount,
        styles: c.styles.map((s) => s.slug),
      })),
    };
  }

  /**
   * 1. Single-PTB Hybrid Template-First NFT Contract & Collection Launch:
   * - `dedicated_contract` (default when sui CLI available): compiles & publishes a bespoke Move 2024
   *   package (`0xPKG::<module>::<Struct>`) whose `iw_launch::init` atomically creates Publisher,
   *   TransferPolicy<T>, royalty_rule, kiosk_lock_rule, NftCollection, and CollectionAdminCap —
   *   fused with Kiosk creation (if needed) and vault gas-share reimbursement into ONE atomic PTB.
   *   Display V2 (`0xd`) registers automatically inside the first mint's PTB.
   * - `shared_fast` (explicitly requested or fallback if sui CLI unavailable): launches on shared
   *   `nft-protocol` fused with Kiosk creation (if needed) in ONE PTB.
   */
  async launchCollection(
    user: AuthUser,
    input: LaunchCollectionInput,
    gasProofCtx?: VaultGasProofContext
  ) {
    const cleanName = String(input.name || '').trim();
    if (!cleanName) {
      throw new Error('Collection name is required.');
    }
    const descriptor = getNftTemplateDescriptor(input.templateKind || 'collectible_pfp');
    const templateKind = descriptor.kind;
    const transferable =
      templateKind === 'soulbound_badge'
        ? false
        : input.transferable !== undefined
          ? Boolean(input.transferable)
          : descriptor.defaultTransferable;

    const cleanSymbol = (
      String(input.symbol || '')
        .trim()
        .replace(/[^A-Za-z0-9]/g, '')
        .toUpperCase() ||
      cleanName
        .replace(/[^A-Za-z0-9]/g, '')
        .toUpperCase()
        .slice(0, 6) ||
      'NFT'
    ).slice(0, 12);

    const royaltyBps = !transferable
      ? 0
      : input.royaltyBps !== undefined
        ? Math.round(Number(input.royaltyBps))
        : input.royaltyPct !== undefined
          ? Math.round(Number(input.royaltyPct) * 100)
          : descriptor.defaultRoyaltyBps;
    if (!Number.isFinite(royaltyBps) || royaltyBps < 0 || royaltyBps > MAX_ROYALTY_BPS) {
      throw new Error(`Royalty must be between 0% and ${MAX_ROYALTY_BPS / 100}% (0–${MAX_ROYALTY_BPS} bps).`);
    }

    const maxSupply = Math.max(0, Math.floor(Number(input.maxSupply ?? 0)));
    const mintPriceMist = suiToMist(input.mintPriceSui ?? 0);
    const blindRevealRequested = Boolean(
      input.blindReveal?.enabled || input.mintPolicy?.blindReveal?.enabled
    );
    const lockInKioskDefault = !transferable
      ? false
      : input.lockInKioskDefault !== undefined
        ? Boolean(input.lockInKioskDefault)
        : blindRevealRequested;
    const mutableMetadata =
      input.mutableMetadata !== undefined
        ? Boolean(input.mutableMetadata)
        : descriptor.defaultMutableMetadata;
    if (blindRevealRequested && !mutableMetadata) {
      throw new Error(
        'Blind / Mystery Reveal requires mutableMetadata=true so the creator can reveal artwork and traits on-chain.'
      );
    }
    const description = (input.description || `${cleanName} (${descriptor.title}) on Sui iWallet`).trim();

    const cleanedCustomUrls = Array.isArray(input.customImageUrls)
      ? input.customImageUrls.map((u) => String(u || '').trim()).filter((u) => /^https?:\/\//i.test(u))
      : [];
    const requestedDicebearStyle = normalizeDiceBearStyle(input.dicebearStyle);
    const defaultRecommendedStyle = recommendDiceBearStylesForTemplate(templateKind)[0] || 'adventurer';
    const resolvedDicebearStyle = requestedDicebearStyle || defaultRecommendedStyle;
    const styleDescriptor = getDiceBearStyle(resolvedDicebearStyle);
    const palette = getDiceBearPalette(input.dicebearPaletteId || styleDescriptor?.defaultPaletteId);
    const resolvedFormat: DiceBearFormat = input.dicebearFormat === 'png' ? 'png' : 'svg';
    const resolvedSeedPrefix = sanitizeSeed(input.dicebearSeedPrefix || cleanName, cleanSymbol.toLowerCase());
    const resolvedBackground = (input.dicebearBackground || palette.backgroundColor).trim();

    const resolvedExprPreset = normalizeExpressionPreset(input.expressionPreset);
    const resolvedExprCustomFrames =
      Array.isArray(input.expressionCustomFrames) && input.expressionCustomFrames.length >= 2
        ? input.expressionCustomFrames.slice(0, 6)
        : undefined;
    const hasExpressionAnim = Boolean(resolvedExprPreset || resolvedExprCustomFrames);
    const resolvedExprMotion = hasExpressionAnim
      ? normalizeExpressionMotion(input.expressionMotion)
      : undefined;
    const resolvedExprSpeed = hasExpressionAnim
      ? clampExpressionSpeed(input.expressionSpeed)
      : undefined;

    let artworkSpec: NftArtworkSpec;
    let imageUrl: string;
    const explicitInputUrl = (input.url || input.imageUrl || '').trim();
    if (cleanedCustomUrls.length > 0) {
      imageUrl = (explicitInputUrl || cleanedCustomUrls[0]!).trim();
      artworkSpec = {
        source: 'uploaded',
        customImageUrls: cleanedCustomUrls,
      };
    } else if (explicitInputUrl && !requestedDicebearStyle && !hasExpressionAnim) {
      imageUrl = explicitInputUrl;
      artworkSpec = {
        source: 'external',
      };
    } else {
      const effectiveFormat: DiceBearFormat = hasExpressionAnim ? 'svg' : resolvedFormat;
      const resolvedAnimated = hasExpressionAnim ? true : input.dicebearAnimated !== false;
      const hostedExprCover = hasExpressionAnim
        ? await this.renderAndHostExpressionAvatarUrl(user, {
            style: resolvedDicebearStyle,
            seed: `${resolvedSeedPrefix}-cover`,
            preset: resolvedExprPreset,
            motion: resolvedExprMotion,
            speed: resolvedExprSpeed,
            customFrames: resolvedExprCustomFrames,
            backgroundColor: resolvedBackground,
            backgroundFill: palette.backgroundFill,
          })
        : null;
      imageUrl =
        hostedExprCover ||
        buildDiceBearUrl({
          style: resolvedDicebearStyle,
          seed: `${resolvedSeedPrefix}-cover`,
          format: effectiveFormat,
          animated: resolvedAnimated,
          backgroundColor: resolvedBackground,
          backgroundFill: palette.backgroundFill,
        });
      artworkSpec = {
        source: 'dicebear',
        dicebearVersion: '11.x',
        dicebearStyle: resolvedDicebearStyle,
        dicebearCategory: styleDescriptor?.categoryId,
        dicebearFormat: effectiveFormat,
        dicebearAnimated: resolvedAnimated,
        dicebearSeedPrefix: resolvedSeedPrefix,
        dicebearBackground: resolvedBackground,
        dicebearBackgroundFill: palette.backgroundFill,
        ...(resolvedExprPreset ? { expressionPreset: resolvedExprPreset } : {}),
        ...(resolvedExprMotion ? { expressionMotion: resolvedExprMotion } : {}),
        ...(resolvedExprSpeed !== undefined ? { expressionSpeed: resolvedExprSpeed } : {}),
        ...(resolvedExprCustomFrames ? { expressionCustomFrames: resolvedExprCustomFrames } : {}),
      };
    }
    const bannerUrl = '';

    const [vault, cliCheck] = await Promise.all([
      this.resolveUserVault(user),
      checkSuiCliAvailability(),
    ]);

    const rawReqCollRef =
      input.mintPolicy?.requiredCollectionRef ?? input.requiredCollectionRef ?? undefined;
    let resolvedRequiredCollection: { id: string; name: string } | null = null;
    if (typeof rawReqCollRef === 'string' && rawReqCollRef.trim()) {
      const cleanReqRef = rawReqCollRef.trim();
      if (cleanReqRef.includes('::')) {
        const structLabel = cleanReqRef.split('::').pop() || cleanReqRef;
        resolvedRequiredCollection = { id: '', name: structLabel };
      } else {
        const foundGate = await getNftCollectionByIdOrName(cleanReqRef, vault.identityId).catch(() => null);
        if (foundGate) {
          resolvedRequiredCollection = { id: foundGate.collection_id, name: foundGate.name };
        }
      }
    }

    const resolvedPhaseCollectionsByRef = await this.resolvePhaseRequiredCollections(
      input.mintPolicy?.mintPhases ?? input.mintPhases,
      vault.identityId
    );

    const mintPolicy: NftMintPolicy = buildMintPolicyFromInput({
      templateKind,
      collectionName: cleanName,
      defaultPriceSui: mistToSuiNumber(mintPriceMist),
      mintAccess: input.mintAccess,
      mintPaused: input.mintPaused,
      mintPolicy: input.mintPolicy,
      flat: {
        allowlist: input.allowlist,
        inviteCode: input.inviteCode,
        requiredCollectionRef: input.requiredCollectionRef,
        requiredNftMinCount: input.requiredNftMinCount,
        minSuiBalance: input.minSuiBalance,
        requireSuiNsHandle: input.requireSuiNsHandle,
        maxPerWallet: input.maxPerWallet,
        mintStartAtMs: input.mintStartAtMs,
        mintEndAtMs: input.mintEndAtMs,
        policySummary: input.policySummary,
        mintPhases: input.mintPhases,
        metadataMode: input.metadataMode,
        editionPool: input.editionPool,
        randomizeEditions: input.randomizeEditions,
        blindReveal: input.blindReveal,
      },
      resolvedRequiredCollection:
        resolvedRequiredCollection && resolvedRequiredCollection.id
          ? resolvedRequiredCollection
          : resolvedRequiredCollection
            ? { id: '', name: resolvedRequiredCollection.name }
            : null,
      resolvedPhaseCollectionsByRef,
    });
    const initialOnChainMintPaused = computeOnChainMintPaused(mintPolicy);

    let wantsDedicated =
      input.deploymentMode === 'dedicated_contract' ||
      (input.deploymentMode !== 'shared_fast' &&
        (Boolean(this.deps.compileTemplate) || (!this.deps.executeTx && cliCheck.available)));
    const canFallbackToSharedFast =
      input.deploymentMode === undefined &&
      templateKind === 'collectible_pfp' &&
      transferable &&
      (!input.customFields || input.customFields.length === 0) &&
      (!input.customEvents || input.customEvents.length === 0) &&
      !input.moduleName?.trim() &&
      !input.structName?.trim();

    // Pre-flight Gas Station SUI check BEFORE creating Kiosk or compiling Move bytecode.
    // When the Gas Station holds < MIN_PUBLISH_GAS_MIST (e.g. 0.02–0.05 SUI) but still holds
    // >= MIN_PREFUND_SPONSOR_GAS_MIST (0.012 SUI) to sponsor a tiny vault pre-fund PTB and the
    // creator's iWallet vault has enough SUI, keep `wantsDedicated = true` so
    // `executeWithVaultGasShare` automatically pre-funds + publishes with ONE ZK approval.
    if (wantsDedicated && !this.deps.executeTx) {
      let preflightMist = IDEAL_PUBLISH_GAS_MIST;
      let selectableMist = IDEAL_PUBLISH_GAS_MIST;
      try {
        const pool = await readGasStationSelectablePool();
        preflightMist = pool.totalBalanceMist;
        selectableMist = pool.availableMist;
      } catch {
        preflightMist = IDEAL_PUBLISH_GAS_MIST;
        selectableMist = IDEAL_PUBLISH_GAS_MIST;
      }
      const preflightBudget = computeAdaptivePublishGasBudget(preflightMist);
      if (!preflightBudget.ok) {
        const minVaultForAutoPrefund = canFallbackToSharedFast
          ? DEDICATED_PUBLISH_AUTO_PREFUND_MIN_VAULT_MIST
          : MIN_PUBLISH_GAS_MIST;
        const canAutoPrefundDedicated =
          selectableMist >= MIN_PREFUND_SPONSOR_GAS_MIST &&
          vault.suiBalanceMist >= minVaultForAutoPrefund;

        if (canAutoPrefundDedicated) {
          console.log(
            `[NftKioskService] Gas Station holds ${mistToSuiNumber(
              preflightMist
            )} SUI (selectable ${mistToSuiNumber(
              selectableMist
            )} SUI >= ${mistToSuiNumber(
              MIN_PREFUND_SPONSOR_GAS_MIST
            )} SUI) and user's iWallet holds ${mistToSuiNumber(
              vault.suiBalanceMist
            )} SUI -> keeping dedicated Move 2024 contract publish via automatic vault gas pre-fund.`
          );
        } else if (canFallbackToSharedFast) {
          console.warn(
            `[NftKioskService] Gas Station holds ${mistToSuiNumber(
              preflightMist
            )} SUI (< ${mistToSuiNumber(
              MIN_PUBLISH_GAS_MIST
            )} SUI for standalone package publish); auto-falling back to shared_fast nft-protocol so the creator can launch immediately.`
          );
          wantsDedicated = false;
        } else {
          console.warn(
            `[NftKioskService] GAS_STATION_LOW_SUI: Testnet Gas Station (${gasStationAddress}) holds ${mistToSuiNumber(
              preflightMist
            )} SUI, below ${mistToSuiNumber(
              MIN_PUBLISH_GAS_MIST
            )} SUI needed for dedicated Move 2024 NFT package publish. Top up at https://faucet.sui.io.`
          );
          throw new Error(
            `GAS_STATION_LOW_SUI: Testnet Gas Station holds ${mistToSuiNumber(
              preflightMist
            )} SUI, below ${mistToSuiNumber(MIN_PUBLISH_GAS_MIST)} SUI minimum for Move publish.`
          );
        }
      }
    }

    const existingKiosk = await getUserKioskFromDb(vault.identityId);
    const needsKioskInPtb = !existingKiosk;

    const appendCreateKioskCalls = (tx: Transaction) => {
      const [kioskObj, kioskCap] = tx.moveCall({
        target: '0x2::kiosk::new',
        arguments: [],
      });
      tx.moveCall({
        target: '0x2::kiosk::set_owner_custom',
        arguments: [kioskObj, kioskCap, tx.pure.address(vault.identityId)],
      });
      tx.moveCall({
        target: '0x2::transfer::public_share_object',
        typeArguments: ['0x2::kiosk::Kiosk'],
        arguments: [kioskObj],
      });
      tx.transferObjects([kioskCap], tx.pure.address(gasStationAddress));
    };

    const resolvedProjectUrl = resolveDefaultNftProjectUrl(input.website || input.projectUrl);
    let packageId = '';
    let moduleName = 'collection';
    let structName = 'IWalletNft';
    let nftType = '';
    let transferPolicyId = '';
    let publisherId: string | null = null;
    let policyCapId: string | null = null;
    let upgradeCapId: string | null = null;
    let deploymentMode: NftDeploymentMode = 'shared_fast';
    let contractManifest: Record<string, any> = {
      schemaVersion: '2.7',
      templateKind,
      transferable,
      customFields: [...descriptor.builtInFields, ...(input.customFields || [])],
      supportedActions: descriptor.supportedActions.map((a) => a.action),
      emittedEvents: descriptor.emittedEvents,
      templateConfig: input.templateConfig || {},
      artworkSpec,
      mintPolicy,
      projectUrl: resolvedProjectUrl,
      supportsMoveNativeMint: transferable,
      displayV2Registered: true,
    };
    let createdCollectionId = '';
    let createdAdminCapId = '';
    let execDigest = '';
    let execGasMeta: VaultGasShareExecutionMeta | undefined;
    let resolvedKiosk: UserKioskRecord | null = existingKiosk;

    const initialContractManifest = { ...contractManifest };
    let shouldAutoMintGenesis =
      (input.autoMintGenesis ?? wantsDedicated) && (maxSupply === 0 || maxSupply >= 1);
    let atomicGenesisNftId: string | null = null;
    let atomicGenesisDigest: string | null = null;
    let atomicGenesisCustody: NftCustodyState = 'WALLET';
    const genesisMediaMeta = detectNftMediaMeta(imageUrl, artworkSpec.dicebearAnimated);
    const genesisUrlBytes = Array.from(new TextEncoder().encode(imageUrl));
    const genesisWebsiteBytes = Array.from(new TextEncoder().encode(resolvedProjectUrl));

    if (wantsDedicated) {
      let compiled: Awaited<ReturnType<typeof compileNftTemplateContract>> | null = null;
      let launchRes: SponsoredExecutionOutcome | null = null;
      const compileFn = this.deps.compileTemplate ?? compileNftTemplateContract;

      try {
        deploymentMode = 'dedicated_contract';
        compiled = await compileFn({
          name: cleanName,
          symbol: cleanSymbol,
          templateKind,
          moduleName: input.moduleName,
          structName: input.structName,
          transferable,
          projectUrl: resolvedProjectUrl,
          customFields: input.customFields,
          customEvents: input.customEvents,
          templateConfig: input.templateConfig,
          launchConfig: {
            creator: vault.identityId,
            name: cleanName,
            symbol: cleanSymbol,
            description,
            url: imageUrl,
            projectUrl: resolvedProjectUrl,
            maxSupply,
            mintPriceMist,
            royaltyBps,
            lockInKioskDefault,
            mutableMetadata,
            mintPaused: initialOnChainMintPaused,
          },
        });

        moduleName = compiled.moduleName;
        structName = compiled.structName;
        contractManifest = {
          ...compiled.manifest,
          templateConfig: input.templateConfig || {},
          artworkSpec,
          mintPolicy,
          projectUrl: resolvedProjectUrl,
          displayV2Registered: false,
        };

        // Tx 1 (user-approved when >0.05 SUI): Kiosk (if needed) + Publish clean single-Publisher
        // Move 2024 package (init claims canonical Publisher + TransferPolicy<T>) + Vault gas share.
        const launchTx = new Transaction();
        if (needsKioskInPtb) {
          appendCreateKioskCalls(launchTx);
        }
        const [upgradeCap] = launchTx.publish({
          modules: compiled.modules,
          dependencies: compiled.dependencies,
        });
        launchTx.transferObjects([upgradeCap], launchTx.pure.address(gasStationAddress));
        attachIWalletTraceLink(
          launchTx,
          vault.identityId,
          'nft',
          'launch_nft_collection',
          `${cleanSymbol}:${templateKind}`
        );

        launchRes = await withVaultMutationLock(
          vault.identityId,
          () =>
            this.executeWithVaultGasShare(user, launchTx, {
              vault,
              action: 'launch_nft_collection',
              resumePayload: {
                method: 'launchCollection',
                input: { ...input, deploymentMode: 'dedicated_contract' },
              },
              gasProofCtx,
              followUpGasReserveMist: DEDICATED_PUBLISH_FOLLOWUP_RESERVE_MIST,
            }),
          'launch_nft_collection_single_ptb'
        );
      } catch (dedicatedErr) {
        if (
          canFallbackToSharedFast &&
          !gasProofCtx?.proof &&
          isRecoverableDedicatedPrePublishError(dedicatedErr)
        ) {
          const errMsg = dedicatedErr instanceof Error ? dedicatedErr.message : String(dedicatedErr);
          console.warn(
            `[NftKioskService] Dedicated Move 2024 publish unavailable before execution (${errMsg}); auto-falling back to shared_fast nft-protocol so the creator can launch immediately.`
          );
          wantsDedicated = false;
          deploymentMode = 'shared_fast';
          moduleName = 'collection';
          structName = 'IWalletNft';
          contractManifest = { ...initialContractManifest };
          shouldAutoMintGenesis =
            (input.autoMintGenesis ?? false) && (maxSupply === 0 || maxSupply >= 1);
        } else {
          throw dedicatedErr;
        }
      }

      if (wantsDedicated && compiled && launchRes) {
        if (launchRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
          return launchRes;
        }
        execGasMeta = launchRes.gasMeta;

      const publishedPkg = launchRes.createdObjects.find(
        (o) => o.objectType === 'package' || o.objectType === ''
      );
      const publisherObj = launchRes.createdObjects.find((o) =>
        o.objectType.includes('::package::Publisher')
      );
      const policyObj = launchRes.createdObjects.find(
        (o) =>
          o.objectType.includes('::transfer_policy::TransferPolicy<') &&
          !o.objectType.includes('TransferPolicyCap')
      );
      const policyCapObj = launchRes.createdObjects.find((o) =>
        o.objectType.includes('::transfer_policy::TransferPolicyCap<')
      );
      const upgradeCapObj = launchRes.createdObjects.find((o) =>
        o.objectType.includes('::package::UpgradeCap')
      );

      if (!publishedPkg || !publisherObj) {
        throw new Error(
          'Dedicated NFT contract publish succeeded on-chain but Package/Publisher IDs were not found.'
        );
      }

      if (needsKioskInPtb) {
        const kioskCreated = launchRes.createdObjects.find(
          (o) => o.objectType.includes('::kiosk::Kiosk') && !o.objectType.includes('KioskOwnerCap')
        );
        const capCreated = launchRes.createdObjects.find((o) =>
          o.objectType.includes('::kiosk::KioskOwnerCap')
        );
        if (kioskCreated && capCreated) {
          resolvedKiosk = await saveUserKioskToDb({
            identityId: vault.identityId,
            ownerAddress: vault.ownerAddress,
            userGmail: vault.gmail,
            kioskId: kioskCreated.objectId,
            kioskCapId: capCreated.objectId,
            txDigest: launchRes.digest,
          });
        }
      }

      packageId = publishedPkg.objectId;
      publisherId = publisherObj.objectId;
      transferPolicyId = policyObj?.objectId || '';
      policyCapId = policyCapObj?.objectId || null;
      upgradeCapId = upgradeCapObj?.objectId || null;
      nftType = `${packageId}::${moduleName}::${structName}`;
      execDigest = launchRes.digest;

      // Atomic Bootstrap + Genesis PTB: fuses Display V2 registration (`0xd`), TransferPolicy
      // rules (`royalty_rule` + optional canonical `kiosk_lock_rule`), NftCollection creation,
      // AND Genesis Edition #1 mint into ONE single atomic Sui PTB (eliminating 3 separate single txs!).
      let bootCreatedCollection = launchRes.createdObjects.find((o) =>
        o.objectType.includes(`::${moduleName}::NftCollection`)
      );
      let bootCreatedAdminCap = launchRes.createdObjects.find((o) =>
        o.objectType.includes(`::${moduleName}::CollectionAdminCap`)
      );

      if (!bootCreatedCollection || !bootCreatedAdminCap) {
        let lastBootErr: unknown = null;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            if (attempt > 0) {
              await new Promise((r) => setTimeout(r, 1500));
            }
            const bootTx = new Transaction();
            const dedicatedUsesV24 = isSchemaVersionAtLeast(compiled.manifest.schemaVersion, 2, 4);
            const dedicatedUsesV25 = isSchemaVersionAtLeast(compiled.manifest.schemaVersion, 2, 5);
            const dedicatedUsesV26 = isSchemaVersionAtLeast(compiled.manifest.schemaVersion, 2, 6);
            const dedicatedUsesV27 = isSchemaVersionAtLeast(compiled.manifest.schemaVersion, 2, 7);
            const v27MintPausedArgs = dedicatedUsesV27 ? [bootTx.pure.bool(initialOnChainMintPaused)] : [];
            const canonicalKioskRulesPkg = resolveCanonicalKioskRulesPackageId();
            let attachedKioskLockRulePkg: string | null = null;

            // Command 1: Register Sui Display V2 (`0xd`) inside the same atomic PTB
            if (!contractManifest.displayV2Registered) {
              if (dedicatedUsesV24) {
                bootTx.moveCall({
                  target: `${packageId}::${moduleName}::setup_display_v2`,
                  arguments: [bootTx.object('0xd'), bootTx.object(publisherId)],
                });
              } else {
                appendDirectDisplayV2Registration(bootTx, {
                  nftType,
                  publisherId,
                  ownerAddress: gasStationAddress,
                  imageFieldName: 'url',
                  collectionName: cleanName,
                  collectionDescription: description,
                  projectUrl: resolvedProjectUrl,
                  includeWebsiteLink: false,
                });
              }
            }

            // Command 2-3: Attach TransferPolicy rules inside the same atomic PTB
            if (transferable && transferPolicyId && policyCapId) {
              bootTx.moveCall({
                target: `${packageId}::royalty_rule::add`,
                arguments: [bootTx.object(transferPolicyId), bootTx.object(policyCapId)],
              });
              if (dedicatedUsesV25) {
                if (lockInKioskDefault) {
                  bootTx.moveCall({
                    target: `${canonicalKioskRulesPkg}::kiosk_lock_rule::add`,
                    typeArguments: [nftType],
                    arguments: [bootTx.object(transferPolicyId), bootTx.object(policyCapId)],
                  });
                  attachedKioskLockRulePkg = canonicalKioskRulesPkg;
                }
              } else {
                bootTx.moveCall({
                  target: `${packageId}::kiosk_lock_rule::add`,
                  arguments: [bootTx.object(transferPolicyId), bootTx.object(policyCapId)],
                });
                attachedKioskLockRulePkg = packageId;
              }
            }

            // Command 4: Create NftCollection AND atomically mint Genesis Edition #1 inside the same PTB!
            const fuseGenesisInBootPtb = Boolean(dedicatedUsesV26 && shouldAutoMintGenesis);
            const fuseGenesisToKiosk = Boolean(
              fuseGenesisInBootPtb &&
                transferable &&
                lockInKioskDefault &&
                resolvedKiosk &&
                transferPolicyId
            );
            const [adminCap] = fuseGenesisToKiosk
              ? bootTx.moveCall({
                  target: `${packageId}::${moduleName}::create_collection_with_genesis_to_kiosk`,
                  arguments: [
                    bootTx.pure.address(vault.identityId),
                    bootTx.pure.string(cleanName),
                    bootTx.pure.string(cleanSymbol),
                    bootTx.pure.string(description),
                    bootTx.pure.string(imageUrl),
                    bootTx.pure.u64(BigInt(maxSupply)),
                    bootTx.pure.u64(mintPriceMist),
                    bootTx.pure.u16(royaltyBps),
                    bootTx.pure.bool(lockInKioskDefault),
                    bootTx.pure.bool(mutableMetadata),
                    ...v27MintPausedArgs,
                    bootTx.object(resolvedKiosk!.kiosk_id),
                    bootTx.object(resolvedKiosk!.kiosk_cap_id),
                    bootTx.object(transferPolicyId),
                    bootTx.pure.string(`${cleanName} #1`),
                    bootTx.pure.string(description),
                    bootTx.pure.vector('u8', genesisUrlBytes),
                    bootTx.pure.vector('u8', genesisWebsiteBytes),
                    bootTx.pure.string('Genesis'),
                    bootTx.pure.string(genesisMediaMeta.mediaType),
                    bootTx.pure.bool(genesisMediaMeta.animated),
                    bootTx.pure.string(genesisMediaMeta.animationUrl),
                    bootTx.pure.vector('string', []),
                    bootTx.pure.vector('string', []),
                  ],
                })
              : fuseGenesisInBootPtb
                ? bootTx.moveCall({
                    target: `${packageId}::${moduleName}::create_collection_with_genesis`,
                    arguments: [
                      bootTx.pure.address(vault.identityId),
                      bootTx.pure.string(cleanName),
                      bootTx.pure.string(cleanSymbol),
                      bootTx.pure.string(description),
                      bootTx.pure.string(imageUrl),
                      bootTx.pure.u64(BigInt(maxSupply)),
                      bootTx.pure.u64(mintPriceMist),
                      bootTx.pure.u16(royaltyBps),
                      bootTx.pure.bool(lockInKioskDefault),
                      bootTx.pure.bool(mutableMetadata),
                      ...v27MintPausedArgs,
                      bootTx.pure.address(vault.identityId),
                      bootTx.pure.string(`${cleanName} #1`),
                      bootTx.pure.string(description),
                      bootTx.pure.vector('u8', genesisUrlBytes),
                      bootTx.pure.vector('u8', genesisWebsiteBytes),
                      bootTx.pure.string('Genesis'),
                      bootTx.pure.string(genesisMediaMeta.mediaType),
                      bootTx.pure.bool(genesisMediaMeta.animated),
                      bootTx.pure.string(genesisMediaMeta.animationUrl),
                      bootTx.pure.vector('string', []),
                      bootTx.pure.vector('string', []),
                    ],
                  })
                : bootTx.moveCall({
                    target: `${packageId}::${moduleName}::create_collection`,
                    arguments: dedicatedUsesV24
                      ? [
                          bootTx.pure.address(vault.identityId),
                          bootTx.pure.string(cleanName),
                          bootTx.pure.string(cleanSymbol),
                          bootTx.pure.string(description),
                          bootTx.pure.string(imageUrl),
                          bootTx.pure.u64(BigInt(maxSupply)),
                          bootTx.pure.u64(mintPriceMist),
                          bootTx.pure.u16(royaltyBps),
                          bootTx.pure.bool(lockInKioskDefault),
                          bootTx.pure.bool(mutableMetadata),
                          ...v27MintPausedArgs,
                        ]
                      : [
                          bootTx.pure.address(vault.identityId),
                          bootTx.pure.string(cleanName),
                          bootTx.pure.string(cleanSymbol),
                          bootTx.pure.string(description),
                          bootTx.pure.string(imageUrl),
                          bootTx.pure.string(bannerUrl),
                          bootTx.pure.u64(BigInt(maxSupply)),
                          bootTx.pure.u64(mintPriceMist),
                          bootTx.pure.u16(royaltyBps),
                          bootTx.pure.bool(lockInKioskDefault),
                          bootTx.pure.bool(mutableMetadata),
                        ],
                  });
            bootTx.transferObjects([adminCap], bootTx.pure.address(gasStationAddress));
            attachIWalletTraceLink(
              bootTx,
              vault.identityId,
              'nft',
              fuseGenesisInBootPtb ? 'bootstrap_and_genesis_ptb' : 'bootstrap_collection_ptb',
              cleanSymbol
            );

            const bootRes = await this.executeSponsoredTx(bootTx);
            const dispObj = bootRes.createdObjects.find(
              (o) =>
                o.objectType.includes('::display_registry::Display<') &&
                !o.objectType.includes('DisplayCap<')
            );
            const dispCapObj = bootRes.createdObjects.find((o) =>
              o.objectType.includes('::display_registry::DisplayCap<')
            );
            bootCreatedCollection = bootRes.createdObjects.find((o) =>
              o.objectType.includes(`::${moduleName}::NftCollection`)
            );
            bootCreatedAdminCap = bootRes.createdObjects.find((o) =>
              o.objectType.includes(`::${moduleName}::CollectionAdminCap`)
            );
            if (fuseGenesisInBootPtb) {
              const genesisObj = bootRes.createdObjects.find((o) =>
                o.objectType.includes(`::${moduleName}::${structName}`)
              );
              if (genesisObj) {
                atomicGenesisNftId = genesisObj.objectId;
                atomicGenesisDigest = bootRes.digest;
                atomicGenesisCustody = fuseGenesisToKiosk ? 'KIOSK_LOCKED' : 'WALLET';
              }
            }
            contractManifest = {
              ...contractManifest,
              displayV2Registered: true,
              displayTxDigest: bootRes.digest,
              bootstrapTxDigest: bootRes.digest,
              atomicBootstrapGenesis: Boolean(atomicGenesisNftId),
              ...(dispObj ? { displayId: dispObj.objectId } : {}),
              ...(dispCapObj ? { displayCapId: dispCapObj.objectId } : {}),
              ...(attachedKioskLockRulePkg ? { kioskLockRulePackageId: attachedKioskLockRulePkg } : {}),
            };
            lastBootErr = null;
            break;
          } catch (bootErr) {
            lastBootErr = bootErr;
          }
        }
        if (lastBootErr) {
          throw lastBootErr instanceof Error ? lastBootErr : new Error(String(lastBootErr));
        }
      }

      if (!bootCreatedCollection || !bootCreatedAdminCap) {
        throw new Error(
          'Dedicated NFT contract bootstrap succeeded on-chain but NftCollection/CollectionAdminCap IDs were not found.'
        );
      }
      createdCollectionId = bootCreatedCollection.objectId;
      createdAdminCapId = bootCreatedAdminCap.objectId;
      }
    }

    if (!wantsDedicated) {
      // Shared Fast Mode (pre-published nft-protocol fallback), also fused with Kiosk creation in ONE PTB
      deploymentMode = 'shared_fast';
      const proto = await this.resolveProtocolConfig();
      packageId = proto.packageId;
      moduleName = 'collection';
      structName = 'IWalletNft';
      nftType = proto.nftType;
      transferPolicyId = proto.transferPolicyId;
      const sharedSchemaVersion = proto.schemaVersion || '2.2';
      const sharedUsesV24 = isSchemaVersionAtLeast(sharedSchemaVersion, 2, 4);
      contractManifest = {
        ...contractManifest,
        schemaVersion: sharedSchemaVersion,
        projectUrl: resolvedProjectUrl,
      };

      const tx = new Transaction();
      if (needsKioskInPtb) {
        appendCreateKioskCalls(tx);
      }
      const [adminCap] = tx.moveCall({
        target: `${proto.packageId}::collection::create_collection`,
        arguments: sharedUsesV24
          ? [
              tx.pure.address(vault.identityId),
              tx.pure.string(cleanName),
              tx.pure.string(cleanSymbol),
              tx.pure.string(description),
              tx.pure.string(imageUrl),
              tx.pure.u64(BigInt(maxSupply)),
              tx.pure.u64(mintPriceMist),
              tx.pure.u16(royaltyBps),
              tx.pure.bool(lockInKioskDefault),
              tx.pure.bool(mutableMetadata),
            ]
          : [
              tx.pure.address(vault.identityId),
              tx.pure.string(cleanName),
              tx.pure.string(cleanSymbol),
              tx.pure.string(description),
              tx.pure.string(imageUrl),
              tx.pure.string(bannerUrl),
              tx.pure.u64(BigInt(maxSupply)),
              tx.pure.u64(mintPriceMist),
              tx.pure.u16(royaltyBps),
              tx.pure.bool(lockInKioskDefault),
              tx.pure.bool(mutableMetadata),
            ],
      });
      tx.transferObjects([adminCap], tx.pure.address(gasStationAddress));
      attachIWalletTraceLink(tx, vault.identityId, 'nft', 'launch_nft_collection', cleanSymbol);

      const execRes = await withVaultMutationLock(
        vault.identityId,
        () =>
          this.executeWithVaultGasShare(user, tx, {
            vault,
            action: 'launch_nft_collection',
            resumePayload: {
              method: 'launchCollection',
              input: { ...input, deploymentMode: 'shared_fast' },
            },
            gasProofCtx,
          }),
        'launch_nft_collection_shared'
      );
      if (execRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
        return execRes;
      }
      execGasMeta = execRes.gasMeta;

      if (needsKioskInPtb) {
        const kioskCreated = execRes.createdObjects.find(
          (o) => o.objectType.includes('::kiosk::Kiosk') && !o.objectType.includes('KioskOwnerCap')
        );
        const capCreated = execRes.createdObjects.find((o) =>
          o.objectType.includes('::kiosk::KioskOwnerCap')
        );
        if (kioskCreated && capCreated) {
          resolvedKiosk = await saveUserKioskToDb({
            identityId: vault.identityId,
            ownerAddress: vault.ownerAddress,
            userGmail: vault.gmail,
            kioskId: kioskCreated.objectId,
            kioskCapId: capCreated.objectId,
            txDigest: execRes.digest,
          });
        }
      }

      const createdCollection = execRes.createdObjects.find((o) =>
        o.objectType.includes('::collection::NftCollection')
      );
      const createdAdminCap = execRes.createdObjects.find((o) =>
        o.objectType.includes('::collection::CollectionAdminCap')
      );
      if (!createdCollection || !createdAdminCap) {
        throw new Error('Collection created on-chain but NftCollection / CollectionAdminCap IDs were not found.');
      }
      createdCollectionId = createdCollection.objectId;
      createdAdminCapId = createdAdminCap.objectId;
      execDigest = execRes.digest;

      // Shared Fast Mode contracts initialize mint_paused = false inside create_collection;
      // immediately enforce on-chain mint_paused = true for private & policy_gated collections
      // so permissionless mint_public* calls cannot bypass collection authorization policy.
      if (initialOnChainMintPaused) {
        try {
          const lockTx = new Transaction();
          lockTx.moveCall({
            target: `${proto.packageId}::collection::update_collection`,
            arguments: sharedUsesV24
              ? [
                  lockTx.object(createdCollectionId),
                  lockTx.object(createdAdminCapId),
                  lockTx.pure.string(description),
                  lockTx.pure.string(imageUrl),
                  lockTx.pure.u64(BigInt(maxSupply)),
                  lockTx.pure.u64(mintPriceMist),
                  lockTx.pure.u16(royaltyBps),
                  lockTx.pure.bool(lockInKioskDefault),
                  lockTx.pure.bool(true),
                ]
              : [
                  lockTx.object(createdCollectionId),
                  lockTx.object(createdAdminCapId),
                  lockTx.pure.string(description),
                  lockTx.pure.string(imageUrl),
                  lockTx.pure.string(bannerUrl),
                  lockTx.pure.u64(BigInt(maxSupply)),
                  lockTx.pure.u64(mintPriceMist),
                  lockTx.pure.u16(royaltyBps),
                  lockTx.pure.bool(lockInKioskDefault),
                  lockTx.pure.bool(true),
                ],
          });
          attachIWalletTraceLink(lockTx, vault.identityId, 'nft', 'enforce_mint_policy_lock', cleanSymbol);
          await this.executeSponsoredTx(lockTx);
        } catch (lockErr) {
          console.warn(
            `[NftKioskService] Follow-up on-chain mint_paused lock on shared_fast collection "${cleanName}" skipped: ${
              lockErr instanceof Error ? lockErr.message : String(lockErr)
            }`
          );
        }
      }
    }

    const kioskIdForRecord = resolvedKiosk?.kiosk_id || '';

    const saved = await saveNftCollectionToDb({
      collectionId: createdCollectionId,
      adminCapId: createdAdminCapId,
      packageId,
      nftType,
      transferPolicyId,
      creatorIdentityId: vault.identityId,
      creatorAddress: vault.ownerAddress,
      creatorGmail: vault.gmail,
      name: cleanName,
      symbol: cleanSymbol,
      description,
      imageUrl,
      bannerUrl,
      maxSupply,
      mintedCount: atomicGenesisNftId ? 1 : 0,
      mintPriceMist: mintPriceMist.toString(),
      royaltyBps,
      lockInKioskDefault,
      mutableMetadata,
      mintPaused: initialOnChainMintPaused,
      templateKind,
      deploymentMode,
      moduleName,
      structName,
      publisherId,
      policyCapId,
      upgradeCapId,
      transferable,
      contractManifest,
      txDigest: execDigest,
    });

    await Promise.all([
      recordVaultTransaction({
        txDigest: execDigest,
        identityId: vault.identityId,
        userAddress: user.address || null,
        userGmail: user.gmail || null,
        protocol: 'nft',
        action: 'launch_nft_collection',
        category: 'nft',
        direction: 'SELF',
        summary: `Launched ${descriptor.title} contract "${cleanName}" ($${cleanSymbol}, ${deploymentMode === 'dedicated_contract' ? `dedicated ${moduleName}::${structName}` : 'shared fast'}, ${(royaltyBps / 100).toFixed(2)}% royalty)`,
        metadata: {
          collectionId: saved.collection_id,
          packageId,
          nftType,
          templateKind,
          deploymentMode,
          transferable,
          symbol: cleanSymbol,
          royaltyBps,
          maxSupply,
          lockInKioskDefault,
        },
      }),
      recordNftMarketplaceActivity({
        eventKind: 'COLLECTION_LAUNCHED',
        collectionId: saved.collection_id,
        kioskId: kioskIdForRecord || undefined,
        actorIdentityId: vault.identityId,
        summary: `Launched ${descriptor.title} "${cleanName}" ($${cleanSymbol})`,
        txDigest: execDigest,
        metadata: { templateKind, deploymentMode, nftType, royaltyBps, maxSupply, lockInKioskDefault },
      }),
    ]);

    let genesisMintResult: {
      nft: PlatformNftRecord | null;
      digest: string | null;
      nftSuiscanUrl: string | null;
      error?: string;
    } | null = null;
    let finalCollection = saved;

    if (atomicGenesisNftId && atomicGenesisDigest) {
      const savedGenesisNft = await upsertPlatformNftInDb({
        nftId: atomicGenesisNftId,
        collectionId: saved.collection_id,
        nftType,
        ownerIdentityId: vault.identityId,
        ownerAddress: vault.ownerAddress,
        ownerGmail: vault.gmail,
        kioskId: atomicGenesisCustody === 'KIOSK_LOCKED' ? kioskIdForRecord || null : null,
        custodyState: atomicGenesisCustody,
        name: `${cleanName} #1`,
        description,
        imageUrl,
        projectUrl: resolvedProjectUrl,
        edition: 1,
        tier: 'Genesis',
        attributes: {},
        accessories: [],
        metadataFrozen: !mutableMetadata,
        templateKind,
        listedPriceMist: null,
        lastTxDigest: atomicGenesisDigest,
      });
      genesisMintResult = {
        nft: savedGenesisNft,
        digest: atomicGenesisDigest,
        nftSuiscanUrl: `${getSuiscanBaseUrl()}/object/${atomicGenesisNftId}`,
      };
    } else if (shouldAutoMintGenesis) {
      try {
        const mintedGenesis: any = await this.mintNft(user, {
          collectionRef: saved.collection_id,
          name: `${cleanName} #1`,
          description,
          url: explicitInputUrl || undefined,
          customImageUrls: cleanedCustomUrls.length > 0 ? cleanedCustomUrls : undefined,
          dicebearStyle: artworkSpec.dicebearStyle,
          dicebearSeedPrefix: artworkSpec.dicebearSeedPrefix,
          dicebearEditionSeeds:
            Array.isArray(input.dicebearEditionSeeds) && input.dicebearEditionSeeds.length > 0
              ? [input.dicebearEditionSeeds[0]!]
              : undefined,
          dicebearBackground: artworkSpec.dicebearBackground,
          dicebearFormat: artworkSpec.dicebearFormat,
          dicebearAnimated: artworkSpec.dicebearAnimated,
          expressionPreset: artworkSpec.expressionPreset,
          expressionMotion: artworkSpec.expressionMotion,
          expressionSpeed: artworkSpec.expressionSpeed,
          expressionCustomFrames: artworkSpec.expressionCustomFrames,
          projectUrl: resolvedProjectUrl,
          website: resolvedProjectUrl,
          tier: 'Genesis',
          quantity: 1,
          lockInKiosk: lockInKioskDefault,
        });
        if (mintedGenesis?.status === 'minted') {
          const firstGenesis = mintedGenesis.nfts?.[0] || null;
          genesisMintResult = {
            nft: firstGenesis,
            digest: mintedGenesis.digest || null,
            nftSuiscanUrl: mintedGenesis.nftSuiscanUrl || null,
          };
          finalCollection = {
            ...saved,
            minted_count: saved.minted_count + (mintedGenesis.mintedCount || 1),
          };
        }
      } catch (genesisErr) {
        const errMsg = genesisErr instanceof Error ? genesisErr.message : String(genesisErr);
        console.warn(
          `[NftKioskService] Genesis Edition #1 auto-mint skipped for "${cleanName}" (${saved.collection_id}): ${errMsg}`
        );
        genesisMintResult = { nft: null, digest: null, nftSuiscanUrl: null, error: errMsg };
      }
    }

    const suiscanBase = getSuiscanBaseUrl();
    const collectionSuiscanUrl = buildSuiscanCollectionUrl(nftType);
    const newNftsSuiscanUrl = buildSuiscanNewNftsUrl();
    return {
      status: 'launched' as const,
      singlePtb: deploymentMode === 'shared_fast',
      templateKind,
      deploymentMode,
      packageId,
      nftType,
      transferable,
      displayV2Registered: Boolean(contractManifest.displayV2Registered),
      mintAccess: mintPolicy.accessMode,
      mintPolicy: toPublicMintPolicyView(mintPolicy),
      website: resolvedProjectUrl,
      collection: finalCollection,
      kioskId: kioskIdForRecord,
      digest: execDigest,
      suiscanUrl: `${suiscanBase}/tx/${execDigest}`,
      collectionUrl: collectionSuiscanUrl,
      collectionSuiscanUrl,
      newNftsSuiscanUrl,
      collectionObjectUrl: `${suiscanBase}/object/${finalCollection.collection_id}`,
      ...(genesisMintResult?.nft ? { genesisNft: genesisMintResult.nft } : {}),
      ...(genesisMintResult?.digest ? { genesisMintDigest: genesisMintResult.digest } : {}),
      ...(genesisMintResult?.nftSuiscanUrl
        ? { genesisNftSuiscanUrl: genesisMintResult.nftSuiscanUrl }
        : {}),
      ...(genesisMintResult?.error ? { genesisMintError: genesisMintResult.error } : {}),
      ...gasShareFields(execGasMeta),
    };
  }

  /**
   * 2. Update collection configuration (price, max supply, royalty bps, lock default, pause/resume).
   */
  async updateCollection(
    user: AuthUser,
    input: UpdateCollectionInput,
    gasProofCtx?: VaultGasProofContext
  ) {
    const vault = await this.resolveUserVault(user);
    const coll = await getNftCollectionByIdOrName(input.collectionRef, vault.identityId);
    if (!coll) {
      throw new Error(`NFT collection "${input.collectionRef}" was not found.`);
    }
    assertCollectionOwnership(coll, vault.identityId, user);

    const nextDesc = input.description !== undefined ? input.description.trim() : coll.description;
    const rawUpdateUrl = input.url !== undefined ? input.url : input.imageUrl;
    const nextImg = rawUpdateUrl !== undefined ? rawUpdateUrl.trim() : coll.image_url;
    const rawUpdateProjectUrl = input.website !== undefined ? input.website : input.projectUrl;
    const nextProjectUrl =
      rawUpdateProjectUrl !== undefined
        ? resolveDefaultNftProjectUrl(rawUpdateProjectUrl)
        : resolveDefaultNftProjectUrl(coll.contract_manifest_json?.projectUrl);
    const nextBanner = coll.banner_url;
    const nextMaxSupply =
      input.maxSupply !== undefined ? Math.max(0, Math.floor(Number(input.maxSupply))) : coll.max_supply;
    const nextMintPriceMist =
      input.mintPriceSui !== undefined ? suiToMist(input.mintPriceSui) : BigInt(coll.mint_price_mist || '0');
    const nextRoyaltyBps =
      input.royaltyBps !== undefined
        ? Math.round(Number(input.royaltyBps))
        : input.royaltyPct !== undefined
          ? Math.round(Number(input.royaltyPct) * 100)
          : coll.royalty_bps;
    if (nextRoyaltyBps < 0 || nextRoyaltyBps > MAX_ROYALTY_BPS) {
      throw new Error(`Royalty must be between 0% and ${MAX_ROYALTY_BPS / 100}%.`);
    }
    if (nextMaxSupply !== 0 && nextMaxSupply < coll.minted_count) {
      throw new Error(
        `maxSupply (${nextMaxSupply}) cannot be less than already minted count (${coll.minted_count}).`
      );
    }
    const nextLockDefault =
      input.lockInKioskDefault !== undefined ? Boolean(input.lockInKioskDefault) : coll.lock_in_kiosk_default;

    const existingPolicy = resolveCollectionMintPolicy(coll);
    const hasExplicitAccessChange = Boolean(
      input.mintAccess || input.mintPolicy?.accessMode || input.mintPolicy?.mintAccess
    );
    const hasPolicyFieldChange = Boolean(
      input.mintPolicy !== undefined ||
        input.allowlist !== undefined ||
        input.inviteCode !== undefined ||
        input.clearInviteCode !== undefined ||
        input.requiredCollectionRef !== undefined ||
        input.requiredNftMinCount !== undefined ||
        input.minSuiBalance !== undefined ||
        input.requireSuiNsHandle !== undefined ||
        input.maxPerWallet !== undefined ||
        input.mintStartAtMs !== undefined ||
        input.mintEndAtMs !== undefined ||
        input.policySummary !== undefined ||
        input.mintPhases !== undefined ||
        input.metadataMode !== undefined ||
        input.editionPool !== undefined ||
        input.randomizeEditions !== undefined ||
        input.blindReveal !== undefined
    );

    if (
      existingPolicy.accessMode === 'private' &&
      !hasExplicitAccessChange &&
      !hasPolicyFieldChange &&
      input.mintPaused === false
    ) {
      throw new Error(
        `MINT_POLICY_DENIED: Collection "${coll.name}" is Private (creator-only). Set mintAccess="community" to open public community minting, or mintAccess="policy_gated" with eligibility rules.`
      );
    }

    const rawReqCollRef =
      input.mintPolicy?.requiredCollectionRef !== undefined
        ? input.mintPolicy.requiredCollectionRef
        : input.requiredCollectionRef;
    let resolvedRequiredCollection: { id: string; name: string } | null = null;
    if (typeof rawReqCollRef === 'string' && rawReqCollRef.trim()) {
      const cleanReqRef = rawReqCollRef.trim();
      if (cleanReqRef.includes('::')) {
        resolvedRequiredCollection = { id: '', name: cleanReqRef.split('::').pop() || cleanReqRef };
      } else {
        const foundGate = await getNftCollectionByIdOrName(cleanReqRef, vault.identityId).catch(() => null);
        if (foundGate) {
          resolvedRequiredCollection = { id: foundGate.collection_id, name: foundGate.name };
        }
      }
    }

    const resolvedPhaseCollectionsByRef = await this.resolvePhaseRequiredCollections(
      input.mintPolicy?.mintPhases ?? input.mintPhases,
      vault.identityId
    );

    const nextMintPolicy = buildMintPolicyFromInput({
      templateKind: coll.template_kind || coll.contract_manifest_json?.templateKind,
      collectionName: coll.name,
      defaultPriceSui: mistToSuiNumber(nextMintPriceMist),
      existing: existingPolicy,
      mintAccess: input.mintAccess,
      mintPaused: input.mintPaused,
      mintPolicy: input.mintPolicy,
      flat: {
        allowlist: input.allowlist,
        inviteCode: input.inviteCode,
        clearInviteCode: input.clearInviteCode,
        requiredCollectionRef: input.requiredCollectionRef,
        requiredNftMinCount: input.requiredNftMinCount,
        minSuiBalance: input.minSuiBalance,
        requireSuiNsHandle: input.requireSuiNsHandle,
        maxPerWallet: input.maxPerWallet,
        mintStartAtMs: input.mintStartAtMs,
        mintEndAtMs: input.mintEndAtMs,
        policySummary: input.policySummary,
        mintPhases: input.mintPhases,
        metadataMode: input.metadataMode,
        editionPool: input.editionPool,
        randomizeEditions: input.randomizeEditions,
        blindReveal: input.blindReveal,
      },
      resolvedRequiredCollection,
      resolvedPhaseCollectionsByRef,
    });
    const nextPaused = computeOnChainMintPaused(nextMintPolicy);
    const shouldUpdateManifest = Boolean(
      rawUpdateProjectUrl !== undefined ||
        hasExplicitAccessChange ||
        hasPolicyFieldChange ||
        input.mintPaused !== undefined ||
        !coll.contract_manifest_json?.mintPolicy
    );
    const nextManifest = shouldUpdateManifest
      ? {
          ...(coll.contract_manifest_json || {}),
          ...(rawUpdateProjectUrl !== undefined ? { projectUrl: nextProjectUrl } : {}),
          mintPolicy: nextMintPolicy,
        }
      : undefined;

    const moveCfg = resolveCollectionMoveConfig(coll);
    const usesV24 = isSchemaVersionAtLeast(moveCfg.schemaVersion, 2, 4);
    const tx = new Transaction();
    tx.moveCall({
      target: `${moveCfg.packageId}::${moveCfg.moduleName}::update_collection`,
      arguments: usesV24
        ? [
            tx.object(coll.collection_id),
            tx.object(coll.admin_cap_id),
            tx.pure.string(nextDesc),
            tx.pure.string(nextImg),
            tx.pure.u64(BigInt(nextMaxSupply)),
            tx.pure.u64(nextMintPriceMist),
            tx.pure.u16(nextRoyaltyBps),
            tx.pure.bool(nextLockDefault),
            tx.pure.bool(nextPaused),
          ]
        : [
            tx.object(coll.collection_id),
            tx.object(coll.admin_cap_id),
            tx.pure.string(nextDesc),
            tx.pure.string(nextImg),
            tx.pure.string(nextBanner),
            tx.pure.u64(BigInt(nextMaxSupply)),
            tx.pure.u64(nextMintPriceMist),
            tx.pure.u16(nextRoyaltyBps),
            tx.pure.bool(nextLockDefault),
            tx.pure.bool(nextPaused),
          ],
    });
    attachIWalletTraceLink(tx, vault.identityId, 'nft', 'update_nft_collection', coll.symbol);

    const execRes = await this.executeWithVaultGasShare(user, tx, {
      vault,
      action: 'update_nft_collection',
      resumePayload: { method: 'updateCollection', input },
      gasProofCtx,
    });
    if (execRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
      return execRes;
    }
    const updated = await updateNftCollectionInDb(coll.collection_id, {
      description: nextDesc,
      image_url: nextImg,
      banner_url: nextBanner,
      max_supply: nextMaxSupply,
      mint_price_mist: nextMintPriceMist.toString(),
      royalty_bps: nextRoyaltyBps,
      lock_in_kiosk_default: nextLockDefault,
      mint_paused: nextPaused,
      ...(nextManifest ? { contract_manifest_json: nextManifest } : {}),
      tx_digest: execRes.digest,
    });

    await recordVaultTransaction({
      txDigest: execRes.digest,
      identityId: vault.identityId,
      userAddress: user.address || null,
      userGmail: user.gmail || null,
      protocol: 'nft',
      action: 'update_nft_collection',
      category: 'nft',
      direction: 'SELF',
      summary: `Updated collection "${coll.name}" (${toPublicMintPolicyView(nextMintPolicy).accessLabel}, ${(nextRoyaltyBps / 100).toFixed(2)}% royalty)`,
      metadata: {
        collectionId: coll.collection_id,
        royaltyBps: nextRoyaltyBps,
        mintPaused: nextPaused,
        mintAccess: nextMintPolicy.accessMode,
        projectUrl: nextProjectUrl,
      },
    });

    return {
      status: 'updated',
      website: nextProjectUrl,
      mintAccess: nextMintPolicy.accessMode,
      mintPolicy: toPublicMintPolicyView(nextMintPolicy),
      collection: updated || coll,
      digest: execRes.digest,
      suiscanUrl: `${getSuiscanBaseUrl()}/tx/${execRes.digest}`,
      ...gasShareFields(execRes.gasMeta),
    };
  }

  /**
   * 3. Mint 1..10 real on-chain `IWalletNft` objects into a collection (auto-creating a default
   * Genesis collection for the user if none is specified), optionally placing/locking straight into
   * the user's Sui Kiosk atomically in the same PTB, or minting to a recipient `@username` / address.
   * Automatically registers Sui Display V2 (`0xd`) on the first mint of a single-PTB dedicated collection.
   */
  async mintNft(
    user: AuthUser,
    input: MintNftInput,
    clientProof?: ClientProofSubmission,
    gasProofCtx?: VaultGasProofContext
  ) {
    const qty = Math.max(1, Math.min(MAX_BATCH_MINT, Math.floor(Number(input.quantity ?? 1))));
    const vault = await this.resolveUserVault(user);

    let coll: NftCollectionRecord | null = null;
    if (input.collectionRef?.trim()) {
      coll = await getNftCollectionByIdOrName(input.collectionRef.trim(), vault.identityId);
      if (!coll) {
        throw new Error(
          `NFT collection "${input.collectionRef}" was not found. Launch a collection first with launch_nft_collection.`
        );
      }
    } else {
      const owned = await listNftCollectionsFromDb({ creatorIdentityId: vault.identityId, limit: 20 });
      // Prefer healthy v2.1+/v2.2 single-Publisher collections over legacy v2.0 iw_launch contracts
      const modernOwned = owned.filter(
        (c) => String(c.contract_manifest_json?.schemaVersion || '2.0') !== '2.0'
      );
      if (modernOwned.length > 0) {
        coll = modernOwned[0]!;
      } else {
        const autoLaunch = await this.launchCollection(user, {
          name: `${vault.agentName} Genesis`,
          symbol: 'GEN',
          description: `Personal NFT collection launched by ${vault.agentName} on Sui iWallet`,
          url: input.url,
          imageUrl: input.imageUrl,
          projectUrl: input.projectUrl,
          website: input.website,
          dicebearStyle: input.dicebearStyle,
          dicebearSeedPrefix: input.dicebearSeedPrefix || vault.agentName,
          dicebearEditionSeeds: input.dicebearEditionSeeds,
          dicebearBackground: input.dicebearBackground,
          dicebearPaletteId: input.dicebearPaletteId,
          dicebearFormat: input.dicebearFormat,
          dicebearAnimated: input.dicebearAnimated,
          expressionPreset: input.expressionPreset,
          expressionMotion: input.expressionMotion,
          expressionSpeed: input.expressionSpeed,
          expressionCustomFrames: input.expressionCustomFrames,
          customImageUrls: input.customImageUrls,
          royaltyBps: 500,
          lockInKioskDefault: Boolean(input.lockInKiosk),
          mintAccess: 'private',
        });
        if (!('collection' in autoLaunch)) {
          return autoLaunch;
        }
        coll = autoLaunch.collection;
      }
    }

    if (coll.max_supply > 0 && coll.minted_count + qty > coll.max_supply) {
      throw new Error(
        `Collection "${coll.name}" only has ${Math.max(0, coll.max_supply - coll.minted_count)} remaining out of ${coll.max_supply}.`
      );
    }

    const isCreator =
      coll.creator_identity_id.toLowerCase() === vault.identityId.toLowerCase() ||
      coll.creator_address.toLowerCase() === vault.ownerAddress.toLowerCase();

    const moveCfg = resolveCollectionMoveConfig(coll);
    const mintPolicy = resolveCollectionMintPolicy(coll);

    let recipientAddr: string | null = null;
    let recipientLabel: string | null = null;
    if (input.recipientAddress?.trim()) {
      const resolved = await this.resolveRecipientAddress(input.recipientAddress.trim());
      recipientAddr = resolved.address;
      recipientLabel = resolved.label;
    }

    let alreadyMintedByUser = 0;
    let userOwnedNfts: PlatformNftRecord[] = [];
    let externalRequiredNftCount = 0;
    const externalRequiredNftCountsByRef: Record<string, number> = {};
    let hasVerifiedSuiNsHandle = false;
    let phaseMintedCounts: Record<string, number> = {};
    let userMintedByPhase: Record<string, number> = {};

    const hasPhases = Boolean(mintPolicy.mintPhases && mintPolicy.mintPhases.length > 0);
    if (hasPhases) {
      const phaseCounts = await countCollectionPhaseMintsFromDb(
        coll.collection_id,
        vault.identityId
      ).catch(() => ({ byPhase: {}, userByPhase: {} }));
      phaseMintedCounts = phaseCounts.byPhase;
      userMintedByPhase = phaseCounts.userByPhase;
    }

    if (!isCreator) {
      const needsMintCount = Boolean(mintPolicy.maxPerWallet && mintPolicy.maxPerWallet > 0);
      const phaseHolderRefs = (mintPolicy.mintPhases || [])
        .filter((p) => p.accessMode === 'policy_gated' && (p.requiredCollectionId || p.requiredCollectionRef))
        .map((p) => p.requiredCollectionRef)
        .filter((r): r is string => Boolean(r && r.includes('::')));
      const needsHolderGate = Boolean(
        (mintPolicy.accessMode === 'policy_gated' &&
          (mintPolicy.requiredCollectionId || mintPolicy.requiredCollectionRef)) ||
          (mintPolicy.mintPhases || []).some(
            (p) => p.accessMode === 'policy_gated' && (p.requiredCollectionId || p.requiredCollectionRef)
          )
      );
      const needsSuiNs = Boolean(
        (mintPolicy.accessMode === 'policy_gated' && mintPolicy.requireSuiNsHandle) ||
          (mintPolicy.mintPhases || []).some((p) => p.accessMode === 'policy_gated' && p.requireSuiNsHandle)
      );

      const [mintCountRes, ownedNftsRes, platformUsersRes] = await Promise.all([
        needsMintCount
          ? countUserMintsForCollectionFromDb(vault.identityId, coll.collection_id).catch(() => 0)
          : Promise.resolve(0),
        needsHolderGate
          ? listUserNftsFromDb(vault.identityId, { limit: 100 }).catch(() => [] as PlatformNftRecord[])
          : Promise.resolve([] as PlatformNftRecord[]),
        needsSuiNs
          ? listOnChainPlatformUsers().catch(() => [])
          : Promise.resolve([] as Array<{ identityId?: string; handle?: string }>),
      ]);

      alreadyMintedByUser = mintCountRes;
      userOwnedNfts = ownedNftsRes;

      const externalStructRefs = Array.from(
        new Set([
          ...(mintPolicy.requiredCollectionRef && mintPolicy.requiredCollectionRef.includes('::')
            ? [mintPolicy.requiredCollectionRef]
            : []),
          ...phaseHolderRefs,
        ])
      );
      if (needsHolderGate && externalStructRefs.length > 0) {
        await Promise.all(
          externalStructRefs.map(async (structRef) => {
            try {
              const extObjs = await gasStationClient.listOwnedObjects({
                owner: vault.identityId,
                type: structRef,
              });
              const count = Array.isArray(extObjs?.objects) ? extObjs.objects.length : 0;
              externalRequiredNftCountsByRef[structRef.toLowerCase()] = count;
              if (
                mintPolicy.requiredCollectionRef &&
                structRef.toLowerCase() === mintPolicy.requiredCollectionRef.toLowerCase()
              ) {
                externalRequiredNftCount = count;
              }
            } catch {
              externalRequiredNftCountsByRef[structRef.toLowerCase()] = 0;
            }
          })
        );
      }

      if (needsSuiNs) {
        const cleanId = vault.identityId.toLowerCase();
        const cleanHandle = vault.agentName.toLowerCase().replace(/^@/, '');
        hasVerifiedSuiNsHandle = platformUsersRes.some(
          (u) =>
            String(u.identityId || '').toLowerCase() === cleanId ||
            String(u.handle || '').toLowerCase().replace(/^@/, '') === cleanHandle
        );
      }
    }

    const policyEval = evaluateMintPolicy({
      collection: coll,
      policy: mintPolicy,
      isCreator,
      quantity: qty,
      minterIdentityId: vault.identityId,
      minterOwnerAddress: vault.ownerAddress,
      minterAgentName: vault.agentName,
      minterGmail: vault.gmail,
      minterSub: user.sub,
      minterSuiBalanceMist: vault.suiBalanceMist,
      providedInviteCode: input.inviteCode,
      recipientAddress: recipientAddr,
      alreadyMintedByUser,
      userOwnedNfts,
      externalRequiredNftCount,
      externalRequiredNftCountsByRef,
      hasVerifiedSuiNsHandle,
      phaseMintedCounts,
      userMintedByPhase,
      preferredPhaseId: input.phaseId,
    });
    if (!policyEval.allowed) {
      throw new Error(formatMintPolicyDenialError(coll.name, policyEval));
    }

    const isPolicyGatedAuthorized = !isCreator && policyEval.mintMode === 'authorized_policy_mint';
    const useAdminCapMint = isCreator || isPolicyGatedAuthorized;
    const hasDepositProceeds = isSchemaVersionAtLeast(moveCfg.schemaVersion, 2, 7);

    const mintPriceMist = BigInt(policyEval.effectivePriceMist ?? coll.mint_price_mist ?? '0');
    const totalPaymentMist = !isCreator ? mintPriceMist * BigInt(qty) : 0n;
    const paymentRecipientAddress =
      isPolicyGatedAuthorized && !hasDepositProceeds ? coll.creator_identity_id : coll.collection_id;

    // Paid community or policy-gated mint withdraws SUI from the minter's IIdentityV2 via Groth16 ZK proof
    let effectiveProof = clientProof;
    if (totalPaymentMist > 0n) {
      if (vault.suiBalanceMist < totalPaymentMist) {
        throw new Error(
          `INSUFFICIENT_IWALLET_BALANCE: Minting ${qty}x from "${coll.name}" requires ${mistToSuiNumber(totalPaymentMist)} SUI, but your vault holds ${mistToSuiNumber(vault.suiBalanceMist)} SUI.`
        );
      }
      if (!effectiveProof) {
        const agent = await resolveIWalletAgent(vault.agentName);
        if (getAgentCustodyMode(agent) === 'user-machine') {
          const localProof = await tryProveIntentViaLocalMachineSigner({
            agentName: agent.name,
            asset: 'SUI',
            amountInBaseUnits: totalPaymentMist,
            recipientAddress: paymentRecipientAddress,
          });
          if (localProof) {
            effectiveProof = localProof;
          } else {
            return prepareZkIntentForAction({
              action: 'mint_paid_nft',
              agentName: agent.name,
              asset: 'SUI',
              amountInBaseUnits: totalPaymentMist,
              recipientAddress: paymentRecipientAddress,
              actionPayload: {
                collectionId: coll.collection_id,
                input,
              },
            });
          }
        }
      }
    }

    const isOfficialLocked = !isCreator && mintPolicy.metadataMode === 'official_locked';
    const isBlindUnrevealed = Boolean(mintPolicy.blindReveal?.enabled && !mintPolicy.blindReveal.revealed);
    const hasEditionPool = Boolean(mintPolicy.editionPool && mintPolicy.editionPool.length > 0);
    const shouldUseEditionPool =
      hasEditionPool &&
      (isOfficialLocked || (!input.url && !input.imageUrl && !(input.customImageUrls?.length)));

    let pickedPoolEditions: Array<{ index: number; entry: NftEditionManifestEntry }> = [];
    let nextUsedEditionIndices: number[] | undefined;
    if (shouldUseEditionPool && mintPolicy.editionPool) {
      const poolSelection = selectEditionsFromPool({
        editionPool: mintPolicy.editionPool,
        usedIndices: mintPolicy.usedEditionIndices,
        quantity: qty,
        randomize: Boolean(mintPolicy.randomizeEditions),
      });
      pickedPoolEditions = poolSelection.picked;
      nextUsedEditionIndices = poolSelection.nextUsedIndices;
    }

    const attrs = isOfficialLocked ? {} : normalizeAttributesMap(input.attributes);
    const baseName = (
      !isOfficialLocked && input.name
        ? qty > 1
          ? input.name.replace(/\s*#\d+\s*$/, '')
          : input.name
        : qty === 1
          ? `${coll.name} #${coll.minted_count + 1}`
          : coll.name
    ).trim();
    const desc = (
      (!isOfficialLocked && input.description) ||
      coll.description ||
      `${coll.name} collectible`
    ).trim();
    const projUrl = resolveDefaultNftProjectUrl(
      (!isOfficialLocked && (input.website || input.projectUrl)) ||
        coll.contract_manifest_json?.projectUrl ||
        DEFAULT_NFT_WEBSITE_URL
    );
    const tier = ((!isOfficialLocked && input.tier) || 'Standard').trim();

    const collArtSpec = (coll.contract_manifest_json?.artworkSpec || {}) as Partial<NftArtworkSpec>;
    const inputCustomUrls =
      !isOfficialLocked && Array.isArray(input.customImageUrls)
        ? input.customImageUrls.map((u) => String(u || '').trim()).filter((u) => /^https?:\/\//i.test(u))
        : [];
    const collCustomUrls = Array.isArray(collArtSpec.customImageUrls)
      ? collArtSpec.customImageUrls.map((u) => String(u || '').trim()).filter((u) => /^https?:\/\//i.test(u))
      : [];
    const explicitMintUrl = isOfficialLocked ? '' : (input.url || input.imageUrl || '').trim();
    const explicitDicebearStyle = isOfficialLocked ? null : normalizeDiceBearStyle(input.dicebearStyle);
    const hasExplicitEditionSeeds =
      !isOfficialLocked &&
      Array.isArray(input.dicebearEditionSeeds) &&
      input.dicebearEditionSeeds.some((s) => Boolean(String(s || '').trim()));
    const userExplicitlyOverrodeArt = Boolean(
      !isOfficialLocked &&
        (inputCustomUrls.length > 0 || explicitMintUrl || explicitDicebearStyle || hasExplicitEditionSeeds)
    );
    const effectiveCustomUrls =
      inputCustomUrls.length > 0 ? inputCustomUrls : !userExplicitlyOverrodeArt ? collCustomUrls : [];
    const inheritedDicebearStyle = normalizeDiceBearStyle(collArtSpec.dicebearStyle);
    const resolvedDicebearStyle =
      explicitDicebearStyle ||
      inheritedDicebearStyle ||
      recommendDiceBearStylesForTemplate(moveCfg.templateKind)[0] ||
      'adventurer';
    const resolvedFormat: DiceBearFormat =
      input.dicebearFormat === 'png'
        ? 'png'
        : input.dicebearFormat === 'svg'
          ? 'svg'
          : collArtSpec.dicebearFormat === 'png'
            ? 'png'
            : 'svg';
    const styleDesc = getDiceBearStyle(resolvedDicebearStyle);
    const resolvedPalette = getDiceBearPalette(input.dicebearPaletteId || styleDesc?.defaultPaletteId);
    const resolvedBg = (
      input.dicebearBackground ||
      collArtSpec.dicebearBackground ||
      resolvedPalette.backgroundColor
    ).trim();
    const resolvedBgFill = collArtSpec.dicebearBackgroundFill || resolvedPalette.backgroundFill;
    const explicitExprOff =
      typeof input.expressionPreset === 'string' &&
      ['none', 'off', 'static'].includes(input.expressionPreset.trim().toLowerCase());
    const explicitExprPreset = explicitExprOff
      ? null
      : normalizeExpressionPreset(input.expressionPreset);
    const explicitExprCustomFrames =
      !explicitExprOff &&
      Array.isArray(input.expressionCustomFrames) &&
      input.expressionCustomFrames.length >= 2
        ? input.expressionCustomFrames.slice(0, 6)
        : undefined;
    const canInheritExpr =
      !explicitExprOff &&
      (!explicitDicebearStyle ||
        (supportsFaceExpressionAnimation(resolvedDicebearStyle) && !styleDesc?.animated));
    const effectiveExprPreset =
      explicitExprPreset ||
      (canInheritExpr ? normalizeExpressionPreset(collArtSpec.expressionPreset) : null);
    const effectiveExprCustomFrames =
      explicitExprCustomFrames ||
      (canInheritExpr &&
      Array.isArray(collArtSpec.expressionCustomFrames) &&
      collArtSpec.expressionCustomFrames.length >= 2
        ? collArtSpec.expressionCustomFrames.slice(0, 6)
        : undefined);
    const hasExpressionAnim = Boolean(effectiveExprPreset || effectiveExprCustomFrames);
    const effectiveExprMotion = hasExpressionAnim
      ? normalizeExpressionMotion(input.expressionMotion ?? collArtSpec.expressionMotion)
      : undefined;
    const effectiveExprSpeed = hasExpressionAnim
      ? clampExpressionSpeed(input.expressionSpeed ?? collArtSpec.expressionSpeed)
      : undefined;
    const resolvedAnimated = hasExpressionAnim
      ? true
      : input.dicebearAnimated !== undefined
        ? Boolean(input.dicebearAnimated)
        : collArtSpec.dicebearAnimated !== undefined
          ? Boolean(collArtSpec.dicebearAnimated)
          : true;
    const resolvedSeedPrefix = sanitizeSeed(
      input.dicebearSeedPrefix || collArtSpec.dicebearSeedPrefix || input.name || coll.name,
      coll.symbol.toLowerCase()
    );
    const pickedEditionSeeds = Array.isArray(input.dicebearEditionSeeds)
      ? input.dicebearEditionSeeds
          .map((s) => sanitizeSeed(String(s || ''), ''))
          .filter(Boolean)
          .slice(0, MAX_BATCH_MINT)
      : [];

    const resolveEditionImageUrl = async (batchIdx: number, editionNum: number): Promise<string> => {
      if (inputCustomUrls.length > 0) {
        return inputCustomUrls[batchIdx % inputCustomUrls.length]!;
      }
      if (explicitMintUrl && !explicitDicebearStyle && !hasExpressionAnim && pickedEditionSeeds.length === 0) {
        return explicitMintUrl;
      }
      if (effectiveCustomUrls.length > 0) {
        return effectiveCustomUrls[(editionNum - 1) % effectiveCustomUrls.length]!;
      }
      const editionSeed =
        pickedEditionSeeds.length > 0
          ? pickedEditionSeeds[batchIdx % pickedEditionSeeds.length]!
          : `${resolvedSeedPrefix}-ed-${editionNum}`;
      if (hasExpressionAnim) {
        const hostedExpr = await this.renderAndHostExpressionAvatarUrl(user, {
          style: resolvedDicebearStyle,
          seed: editionSeed,
          preset: effectiveExprPreset,
          motion: effectiveExprMotion,
          speed: effectiveExprSpeed,
          customFrames: effectiveExprCustomFrames,
          backgroundColor: resolvedBg,
          backgroundFill: resolvedBgFill,
        });
        if (hostedExpr) return hostedExpr;
      }
      return buildDiceBearUrl({
        style: resolvedDicebearStyle,
        seed: editionSeed,
        format: hasExpressionAnim ? 'svg' : resolvedFormat,
        animated: resolvedAnimated,
        backgroundColor: resolvedBg,
        backgroundFill: resolvedBgFill,
      });
    };

    // Default to V7 IIdentityV2 Vault custody (`AddressOwner(vault.identityId)`) so every minted
    // NFT is natively owned by the user's shared IIdentityV2 object on Suiscan and protected by
    // Groth16 ZK / Passkey custody. Kiosk locking remains opt-in (`lockInKiosk: true`), or enabled
    // automatically for unrevealed Blind Reveal drops configured with `lock_in_kiosk_default = true`
    // so creator batch reveal can mutate metadata on-chain across all holders atomically.
    const shouldLockInKiosk =
      moveCfg.transferable &&
      !recipientAddr &&
      !input.placeInKiosk &&
      (Boolean(input.lockInKiosk) || (isBlindUnrevealed && Boolean(coll.lock_in_kiosk_default) && input.lockInKiosk !== false));
    const shouldPlaceInKiosk =
      moveCfg.transferable && !recipientAddr && !shouldLockInKiosk && Boolean(input.placeInKiosk);
    const kioskRes =
      shouldLockInKiosk || shouldPlaceInKiosk ? await this.ensureUserKiosk(user) : null;
    const isModernSchema = isSchemaVersionAtLeast(moveCfg.schemaVersion, 2, 1);
    const isV23OrNewer = isSchemaVersionAtLeast(moveCfg.schemaVersion, 2, 3);
    const hasWebsiteField = isSchemaVersionAtLeast(moveCfg.schemaVersion, 2, 4);
    const isLegacyV20 = !isModernSchema;
    const supportsMoveNativeMint = Boolean(
      isModernSchema && coll.contract_manifest_json?.supportsMoveNativeMint === true
    );

    const tx = new Transaction();
    // Ensure Sui Display V2 (`0xd`) is committed in an earlier transaction BEFORE the first mint
    // via direct `0x2::display_registry` PTB commands so Suiscan classifies the type as `"NFT"`.
    let needsDisplayV2Registration = Boolean(
      moveCfg.deploymentMode === 'dedicated_contract' &&
        coll.publisher_id &&
        coll.contract_manifest_json?.displayV2Registered === false
    );
    if (needsDisplayV2Registration && coll.publisher_id) {
      const displayImgField: 'url' | 'image_url' = isSchemaVersionAtLeast(moveCfg.schemaVersion, 2, 2)
        ? 'url'
        : 'image_url';
      const resolvedDisplayProjectUrl = resolveDefaultNftProjectUrl(
        coll.contract_manifest_json?.projectUrl || projUrl
      );
      // Fuse Display V2 (`0xd`) registration directly into the same atomic mint PTB (zero separate tx!)
      if (hasWebsiteField) {
        tx.moveCall({
          target: `${moveCfg.packageId}::${moveCfg.moduleName}::setup_display_v2`,
          arguments: [tx.object('0xd'), tx.object(coll.publisher_id!)],
        });
      } else {
        appendDirectDisplayV2Registration(tx, {
          nftType: moveCfg.nftType,
          publisherId: coll.publisher_id!,
          ownerAddress: gasStationAddress,
          imageFieldName: displayImgField,
          collectionName: coll.name,
          collectionDescription: coll.description,
          projectUrl: resolvedDisplayProjectUrl,
          includeWebsiteLink: false,
        });
      }
    }

    let paymentSourceCoin: any = null;
    if (totalPaymentMist > 0n) {
      const zkRes = effectiveProof
        ? await assembleIWalletZkWithdrawalWithClientProof(tx, {
            asset: 'SUI',
            amountInBaseUnits: totalPaymentMist,
            recipientAddress: paymentRecipientAddress,
            deferUnstage: true,
            ...effectiveProof,
          })
        : await buildIWalletZkWithdrawalInTx(tx, {
            asset: 'SUI',
            amountInBaseUnits: totalPaymentMist,
            recipientAddress: paymentRecipientAddress,
            deferUnstage: true,
          });
      paymentSourceCoin = zkRes.withdrawnCoin;

      // For paid authorization-gated mints, deposit the payment coin directly into the
      // collection treasury (v2.7) or creator's iWallet vault (v2.0–v2.6 / shared_fast)
      // while executing minting via CollectionAdminCap so permissionless mint stays locked.
      if (isPolicyGatedAuthorized && paymentSourceCoin) {
        if (hasDepositProceeds) {
          tx.moveCall({
            target: `${moveCfg.packageId}::${moveCfg.moduleName}::deposit_collection_proceeds`,
            arguments: [
              tx.object(coll.collection_id),
              tx.object(coll.admin_cap_id),
              paymentSourceCoin,
            ],
          });
        } else {
          appendReturnCoinToVaultAddress(tx, coll.creator_identity_id, SUI_COIN_TYPE, paymentSourceCoin);
        }
        paymentSourceCoin = null;
      }
    }

    const preResolvedEditionUrls = await Promise.all(
      Array.from({ length: qty }, (_, i) => {
        const picked = pickedPoolEditions[i];
        if (picked?.entry.imageUrl) return Promise.resolve(picked.entry.imageUrl);
        return resolveEditionImageUrl(i, coll.minted_count + i + 1);
      })
    );

    interface PreparedEditionMint {
      edition: number;
      onChainName: string;
      onChainDesc: string;
      onChainImageUrl: string;
      onChainTier: string;
      onChainAttrs: Record<string, string>;
      attrKeys: string[];
      attrValues: string[];
      unrevealedTruth?: {
        name: string;
        description: string;
        imageUrl: string;
        tier: string;
        attributes: Record<string, string>;
        editionPoolIndex?: number;
      };
    }

    const preparedEditions: PreparedEditionMint[] = [];
    for (let i = 0; i < qty; i += 1) {
      const editionNum = coll.minted_count + i + 1;
      const picked = pickedPoolEditions[i];
      const trueName = picked?.entry.name
        ? picked.entry.name
        : qty === 1
          ? baseName
          : `${baseName} #${editionNum}`;
      const trueDesc = picked?.entry.description || desc;
      const trueImageUrl = picked?.entry.imageUrl || preResolvedEditionUrls[i]!;
      const trueTier = picked?.entry.tier || tier;
      const trueAttrs: Record<string, string> = picked?.entry.attributes
        ? { ...picked.entry.attributes }
        : { ...attrs };

      if (isBlindUnrevealed && mintPolicy.blindReveal) {
        const placeholderBase = (mintPolicy.blindReveal.placeholderName || `Mystery ${coll.name}`).trim();
        const onChainName = `${placeholderBase} #${editionNum}`;
        const onChainDesc =
          mintPolicy.blindReveal.placeholderDescription ||
          'Mystery drop edition — artwork and rarity traits will be revealed on-chain by the creator.';
        const onChainImageUrl = mintPolicy.blindReveal.placeholderImageUrl;
        const onChainTier = 'Unrevealed';
        const onChainAttrs: Record<string, string> = { Status: 'Unrevealed' };
        const attrKeys = Object.keys(onChainAttrs);
        preparedEditions.push({
          edition: editionNum,
          onChainName,
          onChainDesc,
          onChainImageUrl,
          onChainTier,
          onChainAttrs,
          attrKeys,
          attrValues: attrKeys.map((k) => onChainAttrs[k]!),
          unrevealedTruth: {
            name: trueName,
            description: trueDesc,
            imageUrl: trueImageUrl,
            tier: trueTier,
            attributes: trueAttrs,
            ...(picked ? { editionPoolIndex: picked.index } : {}),
          },
        });
      } else {
        const attrKeys = Object.keys(trueAttrs);
        preparedEditions.push({
          edition: editionNum,
          onChainName: trueName,
          onChainDesc: trueDesc,
          onChainImageUrl: trueImageUrl,
          onChainTier: trueTier,
          onChainAttrs: trueAttrs,
          attrKeys,
          attrValues: attrKeys.map((k) => trueAttrs[k]!),
        });
      }
    }

    for (let i = 0; i < qty; i += 1) {
      const ed = preparedEditions[i]!;
      const itemName = ed.onChainName;
      const itemDesc = ed.onChainDesc;
      const editionImgUrl = ed.onChainImageUrl;
      const itemTier = ed.onChainTier;
      const itemAttrKeys = ed.attrKeys;
      const itemAttrValues = ed.attrValues;
      const mediaMeta = detectNftMediaMeta(editionImgUrl, isBlindUnrevealed ? false : resolvedAnimated);

      const urlArg = encodeMoveUrlArg(tx, editionImgUrl, moveCfg.schemaVersion);
      const websiteArgs = hasWebsiteField ? [encodeMoveUrlArg(tx, projUrl, moveCfg.schemaVersion)] : [];

      if (!moveCfg.transferable && moveCfg.deploymentMode === 'dedicated_contract') {
        if (!useAdminCapMint) {
          if (!isV23OrNewer) {
            throw new Error(
              `Soulbound collection "${coll.name}" was deployed on schema v${moveCfg.schemaVersion} and only supports creator issuance. Launch a fresh v2.7 soulbound collection to enable public community minting.`
            );
          }
          const payCoin =
            mintPriceMist > 0n && paymentSourceCoin
              ? tx.splitCoins(paymentSourceCoin, [tx.pure.u64(mintPriceMist)])[0]
              : tx.moveCall({
                  target: '0x2::coin::zero',
                  typeArguments: [SUI_COIN_TYPE],
                  arguments: [],
                });
          tx.moveCall({
            target: `${moveCfg.packageId}::${moveCfg.moduleName}::mint_public_soulbound`,
            arguments: [
              tx.object(coll.collection_id),
              tx.pure.address(recipientAddr || vault.identityId),
              tx.pure.string(itemName),
              tx.pure.string(itemDesc),
              urlArg,
              ...websiteArgs,
              tx.pure.string(itemTier),
              tx.pure.string(mediaMeta.mediaType),
              tx.pure.bool(mediaMeta.animated),
              tx.pure.string(mediaMeta.animationUrl),
              tx.pure.vector('string', itemAttrKeys),
              tx.pure.vector('string', itemAttrValues),
              payCoin,
            ],
          });
          continue;
        }
        tx.moveCall({
          target: `${moveCfg.packageId}::${moveCfg.moduleName}::mint_soulbound_to`,
          arguments: isModernSchema
            ? [
                tx.object(coll.collection_id),
                tx.object(coll.admin_cap_id),
                tx.pure.address(recipientAddr || vault.identityId),
                tx.pure.string(itemName),
                tx.pure.string(itemDesc),
                urlArg,
                ...websiteArgs,
                tx.pure.string(itemTier),
                tx.pure.string(mediaMeta.mediaType),
                tx.pure.bool(mediaMeta.animated),
                tx.pure.string(mediaMeta.animationUrl),
                tx.pure.vector('string', itemAttrKeys),
                tx.pure.vector('string', itemAttrValues),
              ]
            : [
                tx.object(coll.collection_id),
                tx.object(coll.admin_cap_id),
                tx.pure.address(recipientAddr || vault.identityId),
                tx.pure.string(itemName),
                tx.pure.string(itemDesc),
                urlArg,
                tx.pure.string(projUrl),
                tx.pure.string(itemTier),
                tx.pure.vector('string', itemAttrKeys),
                tx.pure.vector('string', itemAttrValues),
              ],
        });
        continue;
      }

      if (useAdminCapMint && supportsMoveNativeMint && moveCfg.transferable && shouldLockInKiosk) {
        tx.moveCall({
          target: `${moveCfg.packageId}::${moveCfg.moduleName}::mint_to_kiosk`,
          arguments: [
            tx.object(coll.collection_id),
            tx.object(coll.admin_cap_id),
            tx.object(kioskRes!.kiosk.kiosk_id),
            tx.object(kioskRes!.kiosk.kiosk_cap_id),
            tx.object(coll.transfer_policy_id),
            tx.pure.string(itemName),
            tx.pure.string(itemDesc),
            urlArg,
            ...websiteArgs,
            tx.pure.string(itemTier),
            tx.pure.string(mediaMeta.mediaType),
            tx.pure.bool(mediaMeta.animated),
            tx.pure.string(mediaMeta.animationUrl),
            tx.pure.vector('string', itemAttrKeys),
            tx.pure.vector('string', itemAttrValues),
          ],
        });
        continue;
      }

      if (useAdminCapMint && supportsMoveNativeMint && moveCfg.transferable && !shouldPlaceInKiosk) {
        tx.moveCall({
          target: `${moveCfg.packageId}::${moveCfg.moduleName}::mint_to_address`,
          arguments: [
            tx.object(coll.collection_id),
            tx.object(coll.admin_cap_id),
            tx.pure.address(recipientAddr || vault.identityId),
            tx.pure.string(itemName),
            tx.pure.string(itemDesc),
            urlArg,
            ...websiteArgs,
            tx.pure.string(itemTier),
            tx.pure.string(mediaMeta.mediaType),
            tx.pure.bool(mediaMeta.animated),
            tx.pure.string(mediaMeta.animationUrl),
            tx.pure.vector('string', itemAttrKeys),
            tx.pure.vector('string', itemAttrValues),
          ],
        });
        continue;
      }

      if (
        !useAdminCapMint &&
        isV23OrNewer &&
        supportsMoveNativeMint &&
        moveCfg.transferable &&
        shouldLockInKiosk
      ) {
        const payCoin =
          mintPriceMist > 0n && paymentSourceCoin
            ? tx.splitCoins(paymentSourceCoin, [tx.pure.u64(mintPriceMist)])[0]
            : tx.moveCall({
                target: '0x2::coin::zero',
                typeArguments: [SUI_COIN_TYPE],
                arguments: [],
              });
        tx.moveCall({
          target: `${moveCfg.packageId}::${moveCfg.moduleName}::mint_public_to_kiosk`,
          arguments: [
            tx.object(coll.collection_id),
            tx.object(kioskRes!.kiosk.kiosk_id),
            tx.object(kioskRes!.kiosk.kiosk_cap_id),
            tx.object(coll.transfer_policy_id),
            tx.pure.string(itemName),
            tx.pure.string(itemDesc),
            urlArg,
            ...websiteArgs,
            tx.pure.string(itemTier),
            tx.pure.string(mediaMeta.mediaType),
            tx.pure.bool(mediaMeta.animated),
            tx.pure.string(mediaMeta.animationUrl),
            tx.pure.vector('string', itemAttrKeys),
            tx.pure.vector('string', itemAttrValues),
            payCoin,
          ],
        });
        continue;
      }

      if (
        !useAdminCapMint &&
        isV23OrNewer &&
        supportsMoveNativeMint &&
        moveCfg.transferable &&
        !shouldPlaceInKiosk
      ) {
        const payCoin =
          mintPriceMist > 0n && paymentSourceCoin
            ? tx.splitCoins(paymentSourceCoin, [tx.pure.u64(mintPriceMist)])[0]
            : tx.moveCall({
                target: '0x2::coin::zero',
                typeArguments: [SUI_COIN_TYPE],
                arguments: [],
              });
        tx.moveCall({
          target: `${moveCfg.packageId}::${moveCfg.moduleName}::mint_public_to_address`,
          arguments: [
            tx.object(coll.collection_id),
            tx.pure.address(recipientAddr || vault.identityId),
            tx.pure.string(itemName),
            tx.pure.string(itemDesc),
            urlArg,
            ...websiteArgs,
            tx.pure.string(itemTier),
            tx.pure.string(mediaMeta.mediaType),
            tx.pure.bool(mediaMeta.animated),
            tx.pure.string(mediaMeta.animationUrl),
            tx.pure.vector('string', itemAttrKeys),
            tx.pure.vector('string', itemAttrValues),
            payCoin,
          ],
        });
        continue;
      }

      let nftArg: any;
      if (useAdminCapMint) {
        [nftArg] = tx.moveCall({
          target: `${moveCfg.packageId}::${moveCfg.moduleName}::mint_nft`,
          arguments: isModernSchema
            ? [
                tx.object(coll.collection_id),
                tx.object(coll.admin_cap_id),
                tx.pure.string(itemName),
                tx.pure.string(itemDesc),
                urlArg,
                ...websiteArgs,
                tx.pure.string(itemTier),
                tx.pure.string(mediaMeta.mediaType),
                tx.pure.bool(mediaMeta.animated),
                tx.pure.string(mediaMeta.animationUrl),
                tx.pure.vector('string', itemAttrKeys),
                tx.pure.vector('string', itemAttrValues),
              ]
            : [
                tx.object(coll.collection_id),
                tx.object(coll.admin_cap_id),
                tx.pure.string(itemName),
                tx.pure.string(itemDesc),
                urlArg,
                tx.pure.string(projUrl),
                tx.pure.string(itemTier),
                tx.pure.vector('string', itemAttrKeys),
                tx.pure.vector('string', itemAttrValues),
              ],
        });
      } else {
        const payCoin =
          mintPriceMist > 0n && paymentSourceCoin
            ? tx.splitCoins(paymentSourceCoin, [tx.pure.u64(mintPriceMist)])[0]
            : tx.moveCall({
                target: '0x2::coin::zero',
                typeArguments: [SUI_COIN_TYPE],
                arguments: [],
              });
        [nftArg] = tx.moveCall({
          target: `${moveCfg.packageId}::${moveCfg.moduleName}::mint_public`,
          arguments: isModernSchema
            ? [
                tx.object(coll.collection_id),
                tx.pure.string(itemName),
                tx.pure.string(itemDesc),
                urlArg,
                ...websiteArgs,
                tx.pure.string(itemTier),
                tx.pure.string(mediaMeta.mediaType),
                tx.pure.bool(mediaMeta.animated),
                tx.pure.string(mediaMeta.animationUrl),
                tx.pure.vector('string', itemAttrKeys),
                tx.pure.vector('string', itemAttrValues),
                payCoin,
              ]
            : [
                tx.object(coll.collection_id),
                tx.pure.string(itemName),
                tx.pure.string(itemDesc),
                urlArg,
                tx.pure.string(projUrl),
                tx.pure.string(itemTier),
                tx.pure.vector('string', itemAttrKeys),
                tx.pure.vector('string', itemAttrValues),
                payCoin,
              ],
        });
      }

      if (shouldLockInKiosk) {
        tx.moveCall({
          target: '0x2::kiosk::lock',
          typeArguments: [moveCfg.nftType],
          arguments: [
            tx.object(kioskRes!.kiosk.kiosk_id),
            tx.object(kioskRes!.kiosk.kiosk_cap_id),
            tx.object(coll.transfer_policy_id),
            nftArg,
          ],
        });
      } else if (shouldPlaceInKiosk) {
        tx.moveCall({
          target: '0x2::kiosk::place',
          typeArguments: [moveCfg.nftType],
          arguments: [
            tx.object(kioskRes!.kiosk.kiosk_id),
            tx.object(kioskRes!.kiosk.kiosk_cap_id),
            nftArg,
          ],
        });
      } else if (recipientAddr) {
        tx.transferObjects([nftArg], tx.pure.address(recipientAddr));
      } else {
        appendReturnObjectToVaultV7(tx, vault.identityId, moveCfg.nftType, nftArg);
      }
    }

    if (paymentSourceCoin) {
      appendReturnCoinToVaultAddress(tx, vault.identityId, SUI_COIN_TYPE, paymentSourceCoin);
    }

    attachIWalletTraceLink(tx, vault.identityId, 'nft', 'mint_nft', `${coll.symbol}x${qty}`);
    const execRes = await withVaultMutationLock(
      vault.identityId,
      () =>
        this.executeWithVaultGasShare(user, tx, {
          vault,
          action: 'mint_nft',
          resumePayload: { method: 'mintNft', input },
          gasProofCtx,
          alreadyStagedSuiInTx: totalPaymentMist > 0n,
          reservedSuiMist: totalPaymentMist,
        }),
      'mint_nft'
    );
    if (execRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
      return execRes;
    }

    const createdNfts = execRes.createdObjects.filter(
      (o) =>
        o.objectType === moveCfg.nftType ||
        o.objectType.endsWith(`::${moveCfg.moduleName}::${moveCfg.structName}`) ||
        o.objectType.includes('::collection::IWalletNft')
    );

    const custodyState: NftCustodyState = shouldLockInKiosk
      ? 'KIOSK_LOCKED'
      : shouldPlaceInKiosk
        ? 'KIOSK_PLACED'
        : 'WALLET';

    const initialCustomState: Record<string, any> = {
      ...(coll.contract_manifest_json?.templateConfig || {}),
      ...(input.customState || {}),
    };

    const savedNfts: PlatformNftRecord[] = [];
    for (let i = 0; i < createdNfts.length; i += 1) {
      const obj = createdNfts[i]!;
      const ed = preparedEditions[i];
      const edition = ed?.edition ?? coll.minted_count + i + 1;
      const editionCustomState: Record<string, any> = {
        ...initialCustomState,
        ...(policyEval.activePhase
          ? {
              mintedPhaseId: policyEval.activePhase.id,
              mintedPhaseName: policyEval.activePhase.name,
            }
          : {}),
        ...(ed?.unrevealedTruth
          ? {
              blindUnrevealed: true,
              _unrevealedTruth: ed.unrevealedTruth,
            }
          : {}),
      };
      const saved = await upsertPlatformNftInDb({
        nftId: obj.objectId,
        collectionId: coll.collection_id,
        nftType: moveCfg.nftType,
        ownerIdentityId: recipientAddr || vault.identityId,
        ownerAddress: recipientAddr || vault.ownerAddress,
        ownerGmail: recipientAddr ? null : vault.gmail,
        kioskId: shouldLockInKiosk || shouldPlaceInKiosk ? kioskRes?.kiosk.kiosk_id || null : null,
        custodyState,
        name: ed?.onChainName || `${coll.name} #${edition}`,
        description: ed?.onChainDesc || desc,
        imageUrl: ed?.onChainImageUrl || (await resolveEditionImageUrl(i, edition)),
        projectUrl: projUrl,
        tier: ed?.onChainTier || tier,
        edition,
        attributes: ed?.onChainAttrs || attrs,
        accessories: [],
        metadataFrozen: !coll.mutable_metadata,
        templateKind: moveCfg.templateKind,
        customState: editionCustomState,
        lastTxDigest: execRes.digest,
      });
      savedNfts.push(sanitizeNftForPublic(saved));
    }

    const updatedPolicyWithPool: NftMintPolicy | null = nextUsedEditionIndices
      ? {
          ...mintPolicy,
          usedEditionIndices: nextUsedEditionIndices,
        }
      : null;

    await updateNftCollectionInDb(coll.collection_id, {
      minted_count: coll.minted_count + createdNfts.length,
      ...(needsDisplayV2Registration || updatedPolicyWithPool
        ? {
            contract_manifest_json: {
              ...(coll.contract_manifest_json || {}),
              ...(needsDisplayV2Registration ? { displayV2Registered: true } : {}),
              ...(updatedPolicyWithPool ? { mintPolicy: updatedPolicyWithPool } : {}),
            },
          }
        : {}),
    });

    await Promise.all([
      recordVaultTransaction({
        txDigest: execRes.digest,
        identityId: vault.identityId,
        userAddress: user.address || null,
        userGmail: user.gmail || null,
        protocol: 'nft',
        action: 'mint_nft',
        category: 'nft',
        direction: totalPaymentMist > 0n ? 'OUT' : 'SELF',
        ...(totalPaymentMist > 0n
          ? {
              assetSymbol: 'SUI',
              coinType: SUI_COIN_TYPE,
              amountRaw: totalPaymentMist,
              amountFormatted: `${mistToSuiNumber(totalPaymentMist)} SUI`,
            }
          : {}),
        counterpartyAddress:
          recipientAddr ||
          (shouldLockInKiosk || shouldPlaceInKiosk
            ? kioskRes?.kiosk.kiosk_id || vault.identityId
            : vault.identityId),
        summary: `Minted ${savedNfts.length}x "${preparedEditions[0]?.onChainName || baseName}"${policyEval.activePhase ? ` [${policyEval.activePhase.name}]` : ''} (${custodyState === 'KIOSK_LOCKED' ? 'locked in Kiosk' : custodyState === 'KIOSK_PLACED' ? 'placed in Kiosk' : recipientLabel ? `sent to ${recipientLabel}` : 'in your iWallet vault'})`,
        metadata: {
          collectionId: coll.collection_id,
          nftIds: savedNfts.map((n) => n.nft_id),
          custodyState,
          ...(policyEval.activePhase
            ? { phaseId: policyEval.activePhase.id, phaseName: policyEval.activePhase.name }
            : {}),
          ...(isBlindUnrevealed ? { blindUnrevealed: true } : {}),
        },
      }),
      recordNftMarketplaceActivity({
        eventKind: 'MINT',
        nftId: savedNfts[0]?.nft_id || null,
        collectionId: coll.collection_id,
        kioskId: shouldLockInKiosk || shouldPlaceInKiosk ? kioskRes?.kiosk.kiosk_id || null : null,
        actorIdentityId: vault.identityId,
        priceMist: totalPaymentMist > 0n ? totalPaymentMist.toString() : null,
        summary: `Minted ${savedNfts.length}x ${preparedEditions[0]?.onChainName || baseName} in ${coll.name}`,
        txDigest: execRes.digest,
        metadata: {
          quantity: savedNfts.length,
          mintMode: policyEval.mintMode,
          mintAccess: mintPolicy.accessMode,
          ...(policyEval.activePhase
            ? { phaseId: policyEval.activePhase.id, phaseName: policyEval.activePhase.name }
            : {}),
          unitPriceMist: mintPriceMist.toString(),
          ...(isBlindUnrevealed ? { blindUnrevealed: true } : {}),
        },
      }),
    ]);

    const suiscanBase = getSuiscanBaseUrl();
    const collectionSuiscanUrl = buildSuiscanCollectionUrl(moveCfg.nftType);
    const firstNftId = savedNfts[0]?.nft_id || null;
    const effectivePublicPolicy = toPublicMintPolicyView(updatedPolicyWithPool || mintPolicy);
    return {
      status: 'minted',
      mintMode: policyEval.mintMode,
      mintAccess: mintPolicy.accessMode,
      mintPolicy: effectivePublicPolicy,
      ...(policyEval.activePhase
        ? {
            mintedPhase: {
              id: policyEval.activePhase.id,
              name: policyEval.activePhase.name,
              priceSui: policyEval.activePhase.priceSui,
            },
          }
        : {}),
      blindUnrevealed: isBlindUnrevealed,
      publicMintPaidSui: mistToSuiNumber(totalPaymentMist),
      collection: {
        collectionId: coll.collection_id,
        name: coll.name,
        symbol: coll.symbol,
        nftType: moveCfg.nftType,
        royaltyBps: coll.royalty_bps,
        collectionSuiscanUrl,
      },
      custodyState,
      kioskId: shouldLockInKiosk || shouldPlaceInKiosk ? kioskRes?.kiosk.kiosk_id || null : null,
      recipient: recipientLabel || vault.agentName,
      mintedCount: savedNfts.length,
      nfts: savedNfts,
      nftId: firstNftId,
      nftType: moveCfg.nftType,
      website: projUrl,
      digest: execRes.digest,
      suiscanUrl: `${suiscanBase}/tx/${execRes.digest}`,
      collectionSuiscanUrl,
      newNftsSuiscanUrl: buildSuiscanNewNftsUrl(),
      ...(firstNftId ? { nftSuiscanUrl: `${suiscanBase}/object/${firstNftId}` } : {}),
      ...(needsDisplayV2Registration ? { displayV2RegisteredNow: true } : {}),
      ...(isLegacyV20
        ? {
            legacyCollectionWarning: `Collection "${coll.name}" uses an immutable legacy v2.0 package (${moveCfg.packageId}) deployed before the Sui Mainnet Display V2 & modular Move standard. Launch a fresh v2.5 collection for full Suiscan NFT indexing.`,
          }
        : {}),
      ...gasShareFields(execRes.gasMeta),
    };
  }

  private async resolvePhaseRequiredCollections(
    phases: NftMintPhaseInput[] | null | undefined,
    creatorIdentityId: string
  ): Promise<Record<string, { id: string; name: string }>> {
    const out: Record<string, { id: string; name: string }> = {};
    if (!Array.isArray(phases) || phases.length === 0) return out;
    const refs = Array.from(
      new Set(
        phases
          .map((p) => (typeof p?.requiredCollectionRef === 'string' ? p.requiredCollectionRef.trim() : ''))
          .filter(Boolean)
      )
    );
    await Promise.all(
      refs.map(async (ref) => {
        if (ref.includes('::')) {
          out[ref.toLowerCase()] = { id: '', name: ref.split('::').pop() || ref };
          return;
        }
        const found = await getNftCollectionByIdOrName(ref, creatorIdentityId).catch(() => null);
        if (found) {
          out[ref.toLowerCase()] = { id: found.collection_id, name: found.name };
        }
      })
    );
    return out;
  }

  /**
   * Resolves an owned NFT from iWallet DB first; if not found (e.g. a third-party SuiFren,
   * SuiNS domain, or TradePort NFT held directly in the user's `IIdentityV2` vault or personal
   * Sui Kiosk), dynamically syncs it from Sui on-chain and caches a `platform_nfts` row so
   * Kiosk listing, delisting, custody transitions, and transfers work on ANY Sui NFT.
   */
  private async resolveOwnedNftOrSyncExternal(
    nftRef: string,
    vault: { identityId: string; ownerAddress: string; gmail: string | null },
    user: AuthUser
  ): Promise<PlatformNftRecord | null> {
    const existing = await getPlatformNftByIdOrName(nftRef, vault.identityId);
    if (existing) return existing;

    if (this.deps.executeTx && !this.deps.externalIndexerDeps) {
      return null;
    }

    const kiosk = await getUserKioskFromDb(vault.identityId).catch(() => null);
    const synced = await syncUserExternalOwnedNfts({
      ownerIdentityId: vault.identityId,
      ownerKioskId: kiosk?.kiosk_id || null,
      deps: this.deps.externalIndexerDeps,
    }).catch(() => []);

    const cleanRef = nftRef.trim().toLowerCase();
    const hit =
      synced.find((n) => n.nftId.toLowerCase() === cleanRef) ||
      synced.find((n) => n.name.toLowerCase() === cleanRef) ||
      synced.find((n) => n.name.toLowerCase().includes(cleanRef));
    if (!hit) return null;

    const attrsMap: Record<string, string> = {};
    for (const t of hit.traits) {
      if (t.key && t.value) attrsMap[t.key] = t.value;
    }

    return upsertPlatformNftInDb({
      nftId: hit.nftId,
      collectionId: null,
      nftType: hit.nftType,
      ownerIdentityId: vault.identityId,
      ownerAddress: vault.ownerAddress,
      ownerGmail: vault.gmail || user.gmail || null,
      kioskId: hit.kioskId,
      custodyState: hit.custodyState,
      name: hit.name,
      description: hit.description,
      imageUrl: hit.imageUrl || '',
      projectUrl: hit.projectUrl || '',
      tier: 'External',
      edition: 0,
      attributes: attrsMap,
      accessories: [],
      metadataFrozen: true,
      templateKind: 'external',
      customState: {
        isExternal: true,
        collectionTitle: hit.collectionTitle,
        collectionSlug: hit.collectionSlug,
      },
      listedPriceMist: hit.listedPriceMist,
      lastTxDigest: null,
    });
  }

  /**
   * 4b. Discover verified active external Sui Kiosk listings on the active `SUI_NETWORK`
   * (with live dynamic-field verification & on-chain `TransferPolicy<T>` royalty/lock breakdown).
   */
  async discoverExternalListings(opts?: {
    nftType?: string;
    sellerKioskId?: string;
    search?: string;
    limit?: number;
  }) {
    const suiPriceUsd = await this.getSuiUsdPrice();
    const res = await discoverVerifiedExternalKioskListings({
      nftType: opts?.nftType,
      sellerKioskId: opts?.sellerKioskId,
      search: opts?.search,
      limit: opts?.limit ?? 15,
      suiPriceUsd,
      deps: this.deps.externalIndexerDeps,
    });
    return {
      network: res.network,
      suiPriceUsd: res.suiPriceUsd,
      listingsCount: res.listings.length,
      autoSettleableCount: res.listings.filter((l) => l.autoSettleSupported).length,
      listings: res.listings,
    };
  }

  /**
   * 4. Inspect user's personal Kiosk (with live SUI profits), owned NFTs (both iWallet-minted
   * AND live-synced external Sui NFTs in vault or personal Kiosk), and launched collections.
   */
  async getPortfolio(user: AuthUser) {
    const vault = await this.resolveUserVault(user);
    const [kiosk, nfts, collections, suiPriceUsd] = await Promise.all([
      getUserKioskFromDb(vault.identityId),
      listUserNftsFromDb(vault.identityId, { limit: 80 }),
      listNftCollectionsFromDb({ creatorIdentityId: vault.identityId, limit: 40 }),
      this.getSuiUsdPrice(),
    ]);

    const shouldSyncExternal = !this.deps.executeTx || Boolean(this.deps.externalIndexerDeps);
    const dbNftIdSet = new Set(nfts.map((n) => n.nft_id.toLowerCase()));
    const [kioskProfitsMist, externalSynced] = await Promise.all([
      kiosk ? this.readKioskProfitsMist(kiosk.kiosk_id) : Promise.resolve(0n),
      shouldSyncExternal
        ? syncUserExternalOwnedNfts({
            ownerIdentityId: vault.identityId,
            ownerKioskId: kiosk?.kiosk_id || null,
            excludeNftIds: dbNftIdSet,
            suiPriceUsd,
            deps: this.deps.externalIndexerDeps,
          }).catch(() => [])
        : Promise.resolve([]),
    ]);

    const collectionsWithBalances = await Promise.all(
      collections.map(async (c) => {
        const royaltyMist = await this.readCollectionRoyaltyMist(c.collection_id);
        const policy = resolveCollectionMintPolicy(c);
        const publicPolicy = toPublicMintPolicyView(policy);
        const maxSup = Number(c.max_supply || 0);
        const minted = Number(c.minted_count || 0);
        const soldOut = maxSup > 0 && minted >= maxSup;
        const managedAdmin = policyUsesManagedAdminMint(policy);
        return {
          ...c,
          mintAccess: policy.accessMode,
          mintPolicy: publicPolicy,
          metadataMode: publicPolicy.metadataMode,
          blindReveal: publicPolicy.blindReveal || null,
          phasesCount: publicPolicy.phases?.length || 0,
          publicMintOpen:
            policy.accessMode === 'community' &&
            !policy.paused &&
            (managedAdmin ? true : !c.mint_paused) &&
            !soldOut,
          policyGatedOpen: policy.accessMode === 'policy_gated' && !policy.paused && !soldOut,
          mintPriceSui: mistToSuiNumber(c.mint_price_mist),
          royaltyPct: Number((c.royalty_bps / 100).toFixed(2)),
          royaltyBalanceMist: royaltyMist.toString(),
          royaltyBalanceSui: mistToSuiNumber(royaltyMist),
          website: resolveDefaultNftProjectUrl(c.contract_manifest_json?.projectUrl),
          collectionSuiscanUrl: buildSuiscanCollectionUrl(c.nft_type),
        };
      })
    );

    const enrichedDbNfts = nfts.map((rawNft) => {
      const n = sanitizeNftForPublic(rawNft);
      return {
        ...n,
        isExternal: !n.collection_id || Boolean(n.custom_state_json?.isExternal),
        website: resolveDefaultNftProjectUrl(n.project_url),
        suiscanUrl: `${getSuiscanBaseUrl()}/object/${n.nft_id}`,
        collectionSuiscanUrl: buildSuiscanCollectionUrl(n.nft_type),
        listedPriceSui: n.listed_price_mist ? mistToSuiNumber(n.listed_price_mist) : null,
        listedPriceUsd:
          n.listed_price_mist && suiPriceUsd > 0
            ? Number((mistToSuiNumber(n.listed_price_mist) * suiPriceUsd).toFixed(2))
            : null,
      };
    });

    const enrichedExternalNfts = externalSynced.map((ext) => {
      const attrs: Record<string, string> = {};
      for (const t of ext.traits) {
        if (t.key && t.value) attrs[t.key] = t.value;
      }
      return {
        nft_id: ext.nftId,
        collection_id: null,
        nft_type: ext.nftType,
        owner_identity_id: vault.identityId,
        owner_address: vault.ownerAddress,
        owner_gmail: vault.gmail,
        kiosk_id: ext.kioskId,
        custody_state: ext.custodyState,
        name: ext.name,
        description: ext.description,
        image_url: ext.imageUrl || '',
        project_url: ext.projectUrl || '',
        tier: ext.collectionTitle,
        edition: 0,
        attributes_json: attrs,
        accessories_json: [] as NftAccessoryMeta[],
        metadata_frozen: true,
        template_kind: 'external',
        custom_state_json: {
          isExternal: true,
          collectionTitle: ext.collectionTitle,
          collectionSlug: ext.collectionSlug,
        },
        listed_price_mist: ext.listedPriceMist,
        purchase_cap_id: null,
        reserved_buyer_address: null,
        last_tx_digest: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        isExternal: true,
        collectionTitle: ext.collectionTitle,
        website: ext.projectUrl || '',
        suiscanUrl: ext.suiscanUrl,
        collectionSuiscanUrl: buildSuiscanCollectionUrl(ext.nftType),
        listedPriceSui: ext.listedPriceSui,
        listedPriceUsd: ext.listedPriceUsd,
      };
    });

    const enrichedNfts = [...enrichedDbNfts, ...enrichedExternalNfts];

    return {
      identityId: vault.identityId,
      agentName: vault.agentName,
      suiPriceUsd,
      kiosk: kiosk
        ? {
            kioskId: kiosk.kiosk_id,
            kioskCapId: kiosk.kiosk_cap_id,
            profitsMist: kioskProfitsMist.toString(),
            profitsSui: mistToSuiNumber(kioskProfitsMist),
            profitsUsd:
              suiPriceUsd > 0 ? Number((mistToSuiNumber(kioskProfitsMist) * suiPriceUsd).toFixed(2)) : 0,
            suiscanUrl: `${getSuiscanBaseUrl()}/object/${kiosk.kiosk_id}`,
          }
        : null,
      counts: {
        totalNfts: enrichedNfts.length,
        external: enrichedNfts.filter((n) => n.isExternal).length,
        locked: enrichedNfts.filter((n) => n.custody_state === 'KIOSK_LOCKED').length,
        placed: enrichedNfts.filter((n) => n.custody_state === 'KIOSK_PLACED').length,
        listed: enrichedNfts.filter(
          (n) => n.custody_state === 'LISTED' || n.custody_state === 'EXCLUSIVE_LISTED'
        ).length,
        wallet: enrichedNfts.filter((n) => n.custody_state === 'WALLET').length,
        collections: collectionsWithBalances.length,
      },
      nfts: enrichedNfts,
      collections: collectionsWithBalances,
    };
  }

  /**
   * 5. Browse active platform Kiosk listings, launched collections (with real-time TradePort-grade
   * floor, volume, holders, listed %, supply progress, active phase, and viewer eligibility), and recent activity.
   */
  async browseMarketplace(
    opts?: { collectionRef?: string; search?: string; limit?: number },
    viewerUser?: AuthUser | null
  ) {
    let collectionId: string | undefined;
    if (opts?.collectionRef?.trim()) {
      const found = await getNftCollectionByIdOrName(opts.collectionRef.trim());
      collectionId = found?.collection_id;
    }

    const [
      listings,
      allCollections,
      activity,
      suiPriceUsd,
      platformUsers,
      viewerVault,
      analyticsNfts,
      analyticsActivity,
    ] = await Promise.all([
      listMarketplaceListingsFromDb({
        collectionId,
        search: opts?.search,
        limit: opts?.limit ?? 50,
      }),
      listNftCollectionsFromDb({ limit: 60 }),
      listNftMarketplaceActivity(25),
      this.getSuiUsdPrice(),
      listOnChainPlatformUsers().catch(() => []),
      viewerUser ? this.resolveUserVault(viewerUser).catch(() => null) : Promise.resolve(null),
      listPlatformNftsForAnalyticsFromDb(1500).catch(() => []),
      listNftActivityForAnalyticsFromDb(1500).catch(() => []),
    ]);

    const viewerOwnedNfts = viewerVault
      ? await listUserNftsFromDb(viewerVault.identityId, { limit: 100 }).catch(() => [] as PlatformNftRecord[])
      : [];

    // Aggregate per-collection analytics in O(N) with zero N+1 DB calls
    const holdersByColl = new Map<string, Set<string>>();
    const listedCountByColl = new Map<string, number>();
    const floorMistByColl = new Map<string, bigint>();
    for (const row of analyticsNfts) {
      const cid = String(row.collection_id || '').trim().toLowerCase();
      if (!cid) continue;
      let holders = holdersByColl.get(cid);
      if (!holders) {
        holders = new Set<string>();
        holdersByColl.set(cid, holders);
      }
      if (row.owner_identity_id) holders.add(row.owner_identity_id.toLowerCase());
      if (row.custody_state === 'LISTED' || row.custody_state === 'EXCLUSIVE_LISTED') {
        listedCountByColl.set(cid, (listedCountByColl.get(cid) || 0) + 1);
        try {
          const p = BigInt(row.listed_price_mist || '0');
          if (p > 0n) {
            const prev = floorMistByColl.get(cid);
            if (prev === undefined || p < prev) floorMistByColl.set(cid, p);
          }
        } catch {
          // ignore invalid price
        }
      }
    }

    const volumeMistByColl = new Map<string, bigint>();
    const salesCountByColl = new Map<string, number>();
    const phaseCountsByColl = new Map<string, Record<string, number>>();
    const viewerPhaseCountsByColl = new Map<string, Record<string, number>>();
    const viewerIdLower = viewerVault?.identityId.toLowerCase() || '';
    for (const ev of analyticsActivity) {
      const cid = String(ev.collection_id || '').trim().toLowerCase();
      if (!cid) continue;
      if (ev.event_kind === 'PURCHASE' || ev.event_kind === 'SALE') {
        salesCountByColl.set(cid, (salesCountByColl.get(cid) || 0) + 1);
        try {
          const p = BigInt(ev.price_mist || '0');
          if (p > 0n) volumeMistByColl.set(cid, (volumeMistByColl.get(cid) || 0n) + p);
        } catch {
          // ignore
        }
      } else if (ev.event_kind === 'MINT') {
        try {
          const p = BigInt(ev.price_mist || '0');
          if (p > 0n) volumeMistByColl.set(cid, (volumeMistByColl.get(cid) || 0n) + p);
        } catch {
          // ignore
        }
        const phaseId =
          typeof ev.metadata_json?.phaseId === 'string' ? ev.metadata_json.phaseId.trim() : '';
        if (phaseId) {
          const qtyRaw = Number(ev.metadata_json?.quantity);
          const q = Number.isFinite(qtyRaw) && qtyRaw > 0 ? Math.floor(qtyRaw) : 1;
          const byPhase = phaseCountsByColl.get(cid) || {};
          byPhase[phaseId] = (byPhase[phaseId] || 0) + q;
          phaseCountsByColl.set(cid, byPhase);
          if (viewerIdLower && String(ev.actor_identity_id || '').toLowerCase() === viewerIdLower) {
            const uByPhase = viewerPhaseCountsByColl.get(cid) || {};
            uByPhase[phaseId] = (uByPhase[phaseId] || 0) + q;
            viewerPhaseCountsByColl.set(cid, uByPhase);
          }
        }
      }
    }

    const userHandleByIdentity = new Map<string, { handle: string; domain: string }>();
    for (const u of platformUsers) {
      if (u.identityId) {
        userHandleByIdentity.set(u.identityId.toLowerCase(), { handle: u.handle, domain: u.domain });
      }
    }
    const viewerHasVerifiedSuiNs = Boolean(
      viewerVault &&
        (userHandleByIdentity.has(viewerVault.identityId.toLowerCase()) ||
          platformUsers.some(
            (u) =>
              String(u.handle || '').toLowerCase().replace(/^@/, '') ===
              viewerVault.agentName.toLowerCase().replace(/^@/, '')
          ))
    );

    const collMap = new Map(allCollections.map((c) => [c.collection_id.toLowerCase(), c]));
    const searchNeedle = (opts?.search || '').trim().toLowerCase();

    const candidateCollections = allCollections.filter((c) =>
      /^0x[0-9a-fA-F]{40,}$/.test(String(c.collection_id || '').trim())
    );

    const enrichedCollections = (
      await Promise.all(
        candidateCollections.map(async (c) => {
          const cidLower = c.collection_id.toLowerCase();
          const moveCfg = resolveCollectionMoveConfig(c);
          const policy = resolveCollectionMintPolicy(c);
          const publicPolicy = toPublicMintPolicyView(policy);
          const isViewerCreator = Boolean(
            viewerVault &&
              (c.creator_identity_id.toLowerCase() === viewerVault.identityId.toLowerCase() ||
                c.creator_address.toLowerCase() === viewerVault.ownerAddress.toLowerCase())
          );

          // Hide other users' private (creator-only) collections from public Community Launchpad browse
          if (policy.accessMode === 'private' && !isViewerCreator && !collectionId) {
            return null;
          }

          const creatorInfo =
            userHandleByIdentity.get(String(c.creator_identity_id || '').toLowerCase()) ||
            userHandleByIdentity.get(String(c.creator_address || '').toLowerCase()) ||
            null;
          const maxSup = Number(c.max_supply || 0);
          const minted = Number(c.minted_count || 0);
          const remainingSupply = maxSup > 0 ? Math.max(0, maxSup - minted) : null;
          const soldOut = maxSup > 0 && minted >= maxSup;
          const mintProgressPct =
            maxSup > 0 ? Math.min(100, Number(((minted / maxSup) * 100).toFixed(1))) : 0;
          const mintPriceSui = mistToSuiNumber(c.mint_price_mist);
          const managedAdmin = policyUsesManagedAdminMint(policy);
          const publicMintOpen =
            policy.accessMode === 'community' &&
            !policy.paused &&
            (managedAdmin ? true : !c.mint_paused) &&
            !soldOut;
          const policyGatedOpen =
            policy.accessMode === 'policy_gated' && !policy.paused && !soldOut;

          const phaseMintedCounts = phaseCountsByColl.get(cidLower) || {};
          const userMintedByPhase = viewerPhaseCountsByColl.get(cidLower) || {};

          let evalForSchedule: ReturnType<typeof evaluateMintPolicy> | null = null;
          let viewerEligibility:
            | {
                isCreator: boolean;
                canMintNow: boolean;
                canMintWithCode: boolean;
                needsInviteCode: boolean;
                reasons: string[];
                activePhaseId?: string;
                activePhaseName?: string;
                activePhasePriceSui?: number;
                remainingForUser?: number;
              }
            | undefined;

          if (viewerVault && !soldOut) {
            if (isViewerCreator) {
              evalForSchedule = policy.mintPhases?.length
                ? evaluateMintPolicy({
                    collection: c,
                    policy,
                    isCreator: true,
                    quantity: 1,
                    minterIdentityId: viewerVault.identityId,
                    minterOwnerAddress: viewerVault.ownerAddress,
                    minterAgentName: viewerVault.agentName,
                    minterGmail: viewerVault.gmail,
                    minterSub: viewerUser?.sub,
                    minterSuiBalanceMist: viewerVault.suiBalanceMist,
                    phaseMintedCounts,
                    userMintedByPhase,
                  })
                : null;
              viewerEligibility = {
                isCreator: true,
                canMintNow: true,
                canMintWithCode: true,
                needsInviteCode: false,
                reasons: [],
                ...(evalForSchedule?.activePhase
                  ? {
                      activePhaseId: evalForSchedule.activePhase.id,
                      activePhaseName: evalForSchedule.activePhase.name,
                      activePhasePriceSui: evalForSchedule.activePhase.priceSui,
                    }
                  : {}),
              };
            } else {
              const alreadyMinted =
                policy.maxPerWallet && policy.maxPerWallet > 0
                  ? await countUserMintsForCollectionFromDb(viewerVault.identityId, c.collection_id).catch(
                      () => 0
                    )
                  : 0;
              evalForSchedule = evaluateMintPolicy({
                collection: c,
                policy,
                isCreator: false,
                quantity: 1,
                minterIdentityId: viewerVault.identityId,
                minterOwnerAddress: viewerVault.ownerAddress,
                minterAgentName: viewerVault.agentName,
                minterGmail: viewerVault.gmail,
                minterSub: viewerUser?.sub,
                minterSuiBalanceMist: viewerVault.suiBalanceMist,
                providedInviteCode: undefined,
                alreadyMintedByUser: alreadyMinted,
                userOwnedNfts: viewerOwnedNfts,
                hasVerifiedSuiNsHandle: viewerHasVerifiedSuiNs,
                phaseMintedCounts,
                userMintedByPhase,
              });
              const nonCodeReasons = evalForSchedule.reasons.filter(
                (r) => !/invite\s*\/\s*claim code/i.test(r)
              );
              viewerEligibility = {
                isCreator: false,
                canMintNow: evalForSchedule.allowed,
                canMintWithCode:
                  evalForSchedule.allowed ||
                  (Boolean(evalForSchedule.needsInviteCode) && nonCodeReasons.length === 0),
                needsInviteCode: Boolean(evalForSchedule.needsInviteCode),
                reasons: evalForSchedule.reasons,
                ...(evalForSchedule.activePhase
                  ? {
                      activePhaseId: evalForSchedule.activePhase.id,
                      activePhaseName: evalForSchedule.activePhase.name,
                      activePhasePriceSui: evalForSchedule.activePhase.priceSui,
                      remainingForUser: evalForSchedule.activePhase.remainingForUser,
                    }
                  : {}),
              };
            }
          } else if (policy.mintPhases?.length) {
            evalForSchedule = evaluateMintPolicy({
              collection: c,
              policy,
              isCreator: false,
              quantity: 1,
              minterIdentityId: '0x0',
              minterSuiBalanceMist: 0n,
              phaseMintedCounts,
              userMintedByPhase: {},
            });
          }

          const floorMist = floorMistByColl.get(cidLower) ?? null;
          const floorPriceSui = floorMist !== null ? mistToSuiNumber(floorMist) : null;
          const floorPriceUsd =
            floorPriceSui !== null && suiPriceUsd > 0
              ? Number((floorPriceSui * suiPriceUsd).toFixed(2))
              : null;
          const listedCount = listedCountByColl.get(cidLower) || 0;
          const listedPct =
            minted > 0 ? Math.min(100, Number(((listedCount / minted) * 100).toFixed(1))) : 0;
          const uniqueHolders = holdersByColl.get(cidLower)?.size || 0;
          const totalVolumeMist = volumeMistByColl.get(cidLower) || 0n;
          const totalVolumeSui = mistToSuiNumber(totalVolumeMist);
          const salesCount = salesCountByColl.get(cidLower) || 0;

          const activePhase = evalForSchedule?.activePhase || null;
          const effectiveDisplayPriceSui =
            activePhase && activePhase.scheduleState === 'live'
              ? activePhase.priceSui
              : mintPriceSui;

          return {
            ...c,
            templateKind: moveCfg.templateKind,
            transferable: moveCfg.transferable,
            deploymentMode: moveCfg.deploymentMode,
            schemaVersion: moveCfg.schemaVersion,
            isLegacyV20: moveCfg.schemaVersion === '2.0',
            creatorHandle: creatorInfo?.handle || null,
            creatorDomain: creatorInfo?.domain || null,
            mintPriceSui: effectiveDisplayPriceSui,
            baseMintPriceSui: mintPriceSui,
            mintPriceUsd:
              suiPriceUsd > 0 ? Number((effectiveDisplayPriceSui * suiPriceUsd).toFixed(2)) : 0,
            royaltyPct: Number((c.royalty_bps / 100).toFixed(2)),
            remainingSupply,
            soldOut,
            mintProgressPct,
            floorPriceSui,
            floorPriceUsd,
            listedCount,
            listedPct,
            uniqueHolders,
            totalVolumeSui,
            salesCount,
            mintAccess: policy.accessMode,
            mintPolicy: publicPolicy,
            metadataMode: publicPolicy.metadataMode,
            blindReveal: publicPolicy.blindReveal || null,
            activePhase,
            phases: evalForSchedule?.phases || undefined,
            nextPhaseStartsAtMs: evalForSchedule?.nextPhaseStartsAtMs,
            nextPhaseName: evalForSchedule?.nextPhaseName,
            isPrivate: policy.accessMode === 'private',
            publicMintOpen,
            policyGatedOpen,
            ...(viewerEligibility ? { viewerEligibility } : {}),
            artworkSpec: (c.contract_manifest_json?.artworkSpec || null) as Partial<NftArtworkSpec> | null,
            website: resolveDefaultNftProjectUrl(c.contract_manifest_json?.projectUrl),
            collectionSuiscanUrl: buildSuiscanCollectionUrl(moveCfg.nftType),
          };
        })
      )
    )
      .filter((c): c is NonNullable<typeof c> => Boolean(c))
      .filter((c) => {
        if (collectionId && c.collection_id.toLowerCase() !== collectionId.toLowerCase()) {
          return false;
        }
        if (!searchNeedle) return true;
        return (
          c.name.toLowerCase().includes(searchNeedle) ||
          c.symbol.toLowerCase().includes(searchNeedle) ||
          (c.description || '').toLowerCase().includes(searchNeedle) ||
          c.templateKind.toLowerCase().includes(searchNeedle) ||
          c.mintAccess.toLowerCase().includes(searchNeedle) ||
          (c.creatorHandle || '').toLowerCase().includes(searchNeedle)
        );
      });

    const enrichedPlatformListings = listings.map((rawN) => {
      const n = sanitizeNftForPublic(rawN);
      const c = n.collection_id ? collMap.get(n.collection_id.toLowerCase()) : null;
      const priceMist = BigInt(n.listed_price_mist || '0');
      const royaltyBps = c?.royalty_bps ?? 0;
      const royaltyMist = computeRoyaltyMist(priceMist, royaltyBps);
      const totalMist = priceMist + royaltyMist;
      return {
        ...n,
        collectionName: c?.name || String(n.custom_state_json?.collectionTitle || 'Sui NFT'),
        collectionSymbol: c?.symbol || 'NFT',
        royaltyBps,
        royaltyPct: Number((royaltyBps / 100).toFixed(2)),
        lockEnforced: c?.lock_in_kiosk_default ?? false,
        priceSui: mistToSuiNumber(priceMist),
        royaltySui: mistToSuiNumber(royaltyMist),
        totalCostSui: mistToSuiNumber(totalMist),
        priceUsd: suiPriceUsd > 0 ? Number((mistToSuiNumber(priceMist) * suiPriceUsd).toFixed(2)) : 0,
        isExternal: !n.collection_id,
        sellerKioskId: n.kiosk_id || undefined,
        autoSettleSupported: true,
      };
    });

    // Merge verified live external Sui Kiosk listings on active SUI_NETWORK (excluding platform duplicates)
    const shouldIncludeExternal =
      !collectionId && (!this.deps.executeTx || Boolean(this.deps.externalIndexerDeps));
    const platformNftIds = new Set(enrichedPlatformListings.map((l) => l.nft_id.toLowerCase()));
    const externalMarketRes = shouldIncludeExternal
      ? await discoverVerifiedExternalKioskListings({
          search: opts?.search,
          limit: 12,
          excludeNftIds: platformNftIds,
          suiPriceUsd,
          deps: this.deps.externalIndexerDeps,
        }).catch(() => ({ listings: [] as any[] }))
      : { listings: [] as any[] };

    const enrichedExternalListings = externalMarketRes.listings.map((ext) => ({
      nft_id: ext.nftId,
      collection_id: null,
      nft_type: ext.nftType,
      owner_identity_id: ext.sellerKioskId,
      owner_address: ext.sellerKioskId,
      owner_gmail: null,
      kiosk_id: ext.sellerKioskId,
      custody_state: 'LISTED' as const,
      name: ext.name,
      description: ext.description,
      image_url: ext.imageUrl || '',
      project_url: ext.projectUrl || '',
      tier: ext.collectionTitle,
      edition: 0,
      attributes_json: Object.fromEntries(ext.traits.map((t: any) => [t.key, t.value])),
      accessories_json: [] as NftAccessoryMeta[],
      metadata_frozen: true,
      template_kind: 'external',
      listed_price_mist: ext.priceMist,
      purchase_cap_id: null,
      reserved_buyer_address: null,
      last_tx_digest: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      collectionName: ext.collectionTitle,
      collectionSymbol: ext.collectionSlug.toUpperCase().slice(0, 8),
      royaltyBps: ext.royaltyBps,
      royaltyPct: ext.royaltyPct,
      lockEnforced: ext.requiresKioskLock,
      priceSui: ext.priceSui,
      royaltySui: ext.royaltySui,
      totalCostSui: ext.totalCostSui,
      priceUsd: ext.priceUsd,
      isExternal: true,
      sellerKioskId: ext.sellerKioskId,
      transferPolicyId: ext.transferPolicyId,
      autoSettleSupported: ext.autoSettleSupported,
      unsupportedRules: ext.unsupportedRules,
      source: ext.source,
      network: ext.network,
      suiscanObjectUrl: ext.suiscanObjectUrl,
    }));

    const enrichedListings = [...enrichedPlatformListings, ...enrichedExternalListings];

    return {
      suiPriceUsd,
      listingsCount: enrichedListings.length,
      platformListingsCount: enrichedPlatformListings.length,
      externalListingsCount: enrichedExternalListings.length,
      collectionsCount: enrichedCollections.length,
      openCollectionsCount: enrichedCollections.filter((c) => c.publicMintOpen).length,
      policyGatedCollectionsCount: enrichedCollections.filter((c) => c.policyGatedOpen).length,
      listings: enrichedListings,
      collections: enrichedCollections,
      recentActivity: activity,
    };
  }

  /**
   * 5b. Detailed TradePort-style Drop & Collection Analytics (`GET /api/nft-studio/collections/:id`,
   * `check_mint_eligibility`, and inline `iwallet:NftDropCard` A2UI surface).
   */
  async getCollectionDetail(
    collectionRef: string,
    viewerUser?: AuthUser | null,
    opts?: { quantity?: number; inviteCode?: string; includeItemsLimit?: number }
  ) {
    const cleanRef = String(collectionRef || '').trim();
    if (!cleanRef) {
      throw new Error('collectionRef is required.');
    }
    const viewerVault = viewerUser
      ? await this.resolveUserVault(viewerUser).catch(() => null)
      : null;
    const coll = await getNftCollectionByIdOrName(cleanRef, viewerVault?.identityId);
    if (!coll) {
      throw new Error(`NFT collection "${cleanRef}" was not found.`);
    }

    const moveCfg = resolveCollectionMoveConfig(coll);
    const policy = resolveCollectionMintPolicy(coll);
    const publicPolicy = toPublicMintPolicyView(policy);
    const isCreator = Boolean(
      viewerVault &&
        (coll.creator_identity_id.toLowerCase() === viewerVault.identityId.toLowerCase() ||
          coll.creator_address.toLowerCase() === viewerVault.ownerAddress.toLowerCase())
    );

    const [
      collectionNftsRaw,
      recentActivity,
      phaseCounts,
      suiPriceUsd,
      platformUsers,
      viewerOwnedNfts,
      alreadyMintedByUser,
    ] = await Promise.all([
      listCollectionNftsFromDb(coll.collection_id, { limit: 500 }),
      listCollectionActivityFromDb(coll.collection_id, 60),
      countCollectionPhaseMintsFromDb(coll.collection_id, viewerVault?.identityId),
      this.getSuiUsdPrice(),
      listOnChainPlatformUsers().catch(() => []),
      viewerVault
        ? listUserNftsFromDb(viewerVault.identityId, { limit: 100 }).catch(() => [] as PlatformNftRecord[])
        : Promise.resolve([] as PlatformNftRecord[]),
      viewerVault && !isCreator
        ? countUserMintsForCollectionFromDb(viewerVault.identityId, coll.collection_id).catch(() => 0)
        : Promise.resolve(0),
    ]);

    const userHandleByIdentity = new Map<string, { handle: string; domain: string }>();
    for (const u of platformUsers) {
      if (u.identityId) {
        userHandleByIdentity.set(u.identityId.toLowerCase(), { handle: u.handle, domain: u.domain });
      }
    }
    const creatorInfo =
      userHandleByIdentity.get(coll.creator_identity_id.toLowerCase()) ||
      userHandleByIdentity.get(coll.creator_address.toLowerCase()) ||
      null;
    const hasVerifiedSuiNsHandle = Boolean(
      viewerVault &&
        (userHandleByIdentity.has(viewerVault.identityId.toLowerCase()) ||
          platformUsers.some(
            (u) =>
              String(u.handle || '').toLowerCase().replace(/^@/, '') ===
              viewerVault.agentName.toLowerCase().replace(/^@/, '')
          ))
    );

    // Compute live analytics
    const holdersSet = new Set<string>();
    let listedCount = 0;
    let floorMist: bigint | null = null;
    let unrevealedCount = 0;
    for (const nft of collectionNftsRaw) {
      if (nft.owner_identity_id) holdersSet.add(nft.owner_identity_id.toLowerCase());
      if (nft.custom_state_json?.blindUnrevealed === true) unrevealedCount += 1;
      if (nft.custody_state === 'LISTED' || nft.custody_state === 'EXCLUSIVE_LISTED') {
        listedCount += 1;
        try {
          const p = BigInt(nft.listed_price_mist || '0');
          if (p > 0n && (floorMist === null || p < floorMist)) floorMist = p;
        } catch {
          // ignore
        }
      }
    }
    let totalVolumeMist = 0n;
    let salesCount = 0;
    for (const act of recentActivity) {
      if (act.event_kind === 'PURCHASE' || act.event_kind === 'SALE') {
        salesCount += 1;
        try {
          const p = BigInt(act.price_mist || '0');
          if (p > 0n) totalVolumeMist += p;
        } catch {
          // ignore
        }
      } else if (act.event_kind === 'MINT') {
        try {
          const p = BigInt(act.price_mist || '0');
          if (p > 0n) totalVolumeMist += p;
        } catch {
          // ignore
        }
      }
    }

    const maxSup = Number(coll.max_supply || 0);
    const minted = Number(coll.minted_count || 0);
    const remainingSupply = maxSup > 0 ? Math.max(0, maxSup - minted) : null;
    const soldOut = maxSup > 0 && minted >= maxSup;
    const mintProgressPct =
      maxSup > 0 ? Math.min(100, Number(((minted / maxSup) * 100).toFixed(1))) : 0;
    const floorPriceSui = floorMist !== null ? mistToSuiNumber(floorMist) : null;
    const floorPriceUsd =
      floorPriceSui !== null && suiPriceUsd > 0
        ? Number((floorPriceSui * suiPriceUsd).toFixed(2))
        : null;
    const listedPct =
      minted > 0 ? Math.min(100, Number(((listedCount / minted) * 100).toFixed(1))) : 0;
    const totalVolumeSui = mistToSuiNumber(totalVolumeMist);

    const qty = Math.max(1, Math.min(MAX_BATCH_MINT, Math.floor(Number(opts?.quantity ?? 1))));
    const eligibilityEval = evaluateMintPolicy({
      collection: coll,
      policy,
      isCreator,
      quantity: qty,
      minterIdentityId: viewerVault?.identityId || '0x0',
      minterOwnerAddress: viewerVault?.ownerAddress,
      minterAgentName: viewerVault?.agentName,
      minterGmail: viewerVault?.gmail,
      minterSub: viewerUser?.sub,
      minterSuiBalanceMist: viewerVault?.suiBalanceMist ?? 0n,
      providedInviteCode: opts?.inviteCode,
      alreadyMintedByUser,
      userOwnedNfts: viewerOwnedNfts,
      hasVerifiedSuiNsHandle,
      phaseMintedCounts: phaseCounts.byPhase,
      userMintedByPhase: phaseCounts.userByPhase,
    });

    const nonCodeReasons = eligibilityEval.reasons.filter(
      (r) => !/invite\s*\/\s*claim code/i.test(r)
    );
    const baseMintPriceSui = mistToSuiNumber(coll.mint_price_mist);
    const effectivePriceSui =
      eligibilityEval.activePhase && eligibilityEval.activePhase.scheduleState === 'live'
        ? eligibilityEval.activePhase.priceSui
        : eligibilityEval.effectivePriceSui ?? baseMintPriceSui;

    const sanitizedNfts = collectionNftsRaw
      .slice(0, Math.max(1, Math.min(200, opts?.includeItemsLimit ?? 60)))
      .map((raw) => {
        const n = sanitizeNftForPublic(raw);
        return {
          ...n,
          listedPriceSui: n.listed_price_mist ? mistToSuiNumber(n.listed_price_mist) : null,
          suiscanUrl: `${getSuiscanBaseUrl()}/object/${n.nft_id}`,
        };
      });

    const traitDistribution = computeTraitDistribution(collectionNftsRaw);
    const managedAdmin = policyUsesManagedAdminMint(policy);
    const publicMintOpen =
      policy.accessMode === 'community' &&
      !policy.paused &&
      (managedAdmin ? true : !coll.mint_paused) &&
      !soldOut;

    return {
      suiPriceUsd,
      collection: {
        ...coll,
        templateKind: moveCfg.templateKind,
        transferable: moveCfg.transferable,
        deploymentMode: moveCfg.deploymentMode,
        schemaVersion: moveCfg.schemaVersion,
        creatorHandle: creatorInfo?.handle || null,
        creatorDomain: creatorInfo?.domain || null,
        mintPriceSui: effectivePriceSui,
        baseMintPriceSui,
        mintPriceUsd: suiPriceUsd > 0 ? Number((effectivePriceSui * suiPriceUsd).toFixed(2)) : 0,
        royaltyPct: Number((coll.royalty_bps / 100).toFixed(2)),
        remainingSupply,
        soldOut,
        mintProgressPct,
        mintAccess: policy.accessMode,
        mintPolicy: publicPolicy,
        metadataMode: publicPolicy.metadataMode,
        blindReveal: publicPolicy.blindReveal || null,
        unrevealedCount,
        publicMintOpen,
        policyGatedOpen: policy.accessMode === 'policy_gated' && !policy.paused && !soldOut,
        website: resolveDefaultNftProjectUrl(coll.contract_manifest_json?.projectUrl),
        collectionSuiscanUrl: buildSuiscanCollectionUrl(moveCfg.nftType),
      },
      analytics: {
        floorPriceSui,
        floorPriceUsd,
        listedCount,
        listedPct,
        uniqueHolders: holdersSet.size,
        totalVolumeSui,
        totalVolumeUsd: suiPriceUsd > 0 ? Number((totalVolumeSui * suiPriceUsd).toFixed(2)) : 0,
        salesCount,
        mintedCount: minted,
        maxSupply: maxSup,
        remainingSupply,
        mintProgressPct,
        unrevealedCount,
        traitDistribution,
      },
      eligibility: {
        isCreator,
        allowed: !soldOut && eligibilityEval.allowed,
        canMintWithCode:
          !soldOut &&
          (eligibilityEval.allowed ||
            (Boolean(eligibilityEval.needsInviteCode) && nonCodeReasons.length === 0)),
        mintMode: soldOut ? 'denied' : eligibilityEval.mintMode,
        needsInviteCode: Boolean(eligibilityEval.needsInviteCode),
        reasons: soldOut ? [`Collection "${coll.name}" is sold out.`] : eligibilityEval.reasons,
        alreadyMintedByUser,
        effectivePriceSui,
        activePhase: eligibilityEval.activePhase || null,
        phases: eligibilityEval.phases || [],
        nextPhaseStartsAtMs: eligibilityEval.nextPhaseStartsAtMs,
        nextPhaseName: eligibilityEval.nextPhaseName,
      },
      items: sanitizedNfts,
      recentActivity: recentActivity.slice(0, 30),
    };
  }

  /**
   * 5c. Check a user's live mint eligibility, active phase, pricing, wallet allowance,
   * and collection analytics (MCP tool `check_mint_eligibility`).
   */
  async checkMintEligibility(
    user: AuthUser,
    input: { collectionRef: string; quantity?: number; inviteCode?: string }
  ) {
    const detail = await this.getCollectionDetail(input.collectionRef, user, {
      quantity: input.quantity,
      inviteCode: input.inviteCode,
      includeItemsLimit: 12,
    });
    return {
      status: detail.eligibility.allowed ? 'eligible' : 'not_eligible',
      collection: {
        collectionId: detail.collection.collection_id,
        name: detail.collection.name,
        symbol: detail.collection.symbol,
        imageUrl: detail.collection.image_url,
        description: detail.collection.description,
        creatorHandle: detail.collection.creatorHandle,
        mintedCount: detail.collection.minted_count,
        maxSupply: detail.collection.max_supply,
        remainingSupply: detail.collection.remainingSupply,
        mintProgressPct: detail.collection.mintProgressPct,
        mintPriceSui: detail.collection.mintPriceSui,
        royaltyPct: detail.collection.royaltyPct,
        mintAccess: detail.collection.mintAccess,
        metadataMode: detail.collection.metadataMode,
        blindReveal: detail.collection.blindReveal,
        unrevealedCount: detail.collection.unrevealedCount,
        collectionSuiscanUrl: detail.collection.collectionSuiscanUrl,
      },
      analytics: detail.analytics,
      eligibility: detail.eligibility,
      mintPolicy: detail.collection.mintPolicy,
      // Keep full detail reference for A2UI Drop Card builder
      dropDetail: detail,
    };
  }

  /**
   * 5d. Creator-only Batch Blind Reveal (`reveal_nft_collection`):
   * Mutates all unrevealed mystery editions in a collection on-chain (in chunked atomic PTBs
   * via `0x2::kiosk::borrow_mut` for Kiosk NFTs or V7 vault extraction for creator-held NFTs),
   * reveals their true artwork, name, tier, and rarity traits, and flips `blindReveal.revealed = true`.
   */
  async revealCollection(
    user: AuthUser,
    input: { collectionRef: string },
    gasProofCtx?: VaultGasProofContext
  ) {
    const vault = await this.resolveUserVault(user);
    const coll = await getNftCollectionByIdOrName(input.collectionRef, vault.identityId);
    if (!coll) {
      throw new Error(`NFT collection "${input.collectionRef}" was not found.`);
    }
    assertCollectionOwnership(coll, vault.identityId, user);
    if (!coll.mutable_metadata) {
      throw new Error(
        `Collection "${coll.name}" has immutable metadata (mutable_metadata = false) and cannot perform an on-chain reveal.`
      );
    }

    const mintPolicy = resolveCollectionMintPolicy(coll);
    const moveCfg = resolveCollectionMoveConfig(coll);
    const allNfts = await listCollectionNftsFromDb(coll.collection_id, { limit: 1000 });
    const unrevealedNfts = allNfts.filter(
      (n) =>
        n.custody_state !== 'BURNED' &&
        !n.metadata_frozen &&
        n.custom_state_json?.blindUnrevealed === true
    );

    if (!mintPolicy.blindReveal?.enabled && unrevealedNfts.length === 0) {
      throw new Error(`Collection "${coll.name}" does not have blind reveal enabled or any unrevealed editions.`);
    }
    if (mintPolicy.blindReveal?.revealed && unrevealedNfts.length === 0) {
      return {
        status: 'already_revealed',
        collectionId: coll.collection_id,
        collectionName: coll.name,
        revealedCount: 0,
        onChainRevealedCount: 0,
        pendingHolderSyncCount: 0,
        digests: [] as string[],
      };
    }

    const collArtSpec = (coll.contract_manifest_json?.artworkSpec || {}) as Partial<NftArtworkSpec>;
    const fallbackStyle =
      normalizeDiceBearStyle(collArtSpec.dicebearStyle) ||
      recommendDiceBearStylesForTemplate(moveCfg.templateKind)[0] ||
      'adventurer';
    const fallbackSeedPrefix = sanitizeSeed(
      collArtSpec.dicebearSeedPrefix || coll.name,
      coll.symbol.toLowerCase()
    );
    const fallbackBg =
      collArtSpec.dicebearBackground ||
      getDiceBearPalette(getDiceBearStyle(fallbackStyle)?.defaultPaletteId).backgroundColor;
    const fallbackBgFill = collArtSpec.dicebearBackgroundFill || 'solid';

    interface RevealPlanItem {
      nft: PlatformNftRecord;
      truth: {
        name: string;
        description: string;
        imageUrl: string;
        tier: string;
        attributes: Record<string, string>;
      };
      kioskRecord: UserKioskRecord | null;
      canMutateOnChain: boolean;
    }

    const plan: RevealPlanItem[] = [];
    for (const nft of unrevealedNfts) {
      const storedTruth = nft.custom_state_json?._unrevealedTruth as
        | {
            name?: string;
            description?: string;
            imageUrl?: string;
            tier?: string;
            attributes?: Record<string, string>;
          }
        | undefined;
      const poolFallback =
        mintPolicy.editionPool && nft.edition >= 1
          ? mintPolicy.editionPool[nft.edition - 1]
          : undefined;
      const revealedImageUrl =
        storedTruth?.imageUrl ||
        poolFallback?.imageUrl ||
        buildDiceBearUrl({
          style: fallbackStyle,
          seed: `${fallbackSeedPrefix}-ed-${nft.edition}`,
          format: collArtSpec.dicebearFormat === 'png' ? 'png' : 'svg',
          animated: collArtSpec.dicebearAnimated !== false,
          backgroundColor: fallbackBg,
          backgroundFill: fallbackBgFill,
        });
      const truth = {
        name: storedTruth?.name || poolFallback?.name || `${coll.name} #${nft.edition}`,
        description:
          storedTruth?.description ||
          poolFallback?.description ||
          coll.description ||
          `${coll.name} revealed collectible`,
        imageUrl: revealedImageUrl,
        tier: storedTruth?.tier || poolFallback?.tier || 'Standard',
        attributes: normalizeAttributesMap(storedTruth?.attributes || poolFallback?.attributes || {}),
      };

      let kioskRecord: UserKioskRecord | null = null;
      let canMutateOnChain = false;
      if (
        (nft.custody_state === 'KIOSK_LOCKED' || nft.custody_state === 'KIOSK_PLACED') &&
        nft.kiosk_id
      ) {
        kioskRecord = await getUserKioskByKioskIdFromDb(nft.kiosk_id).catch(() => null);
        canMutateOnChain = Boolean(kioskRecord);
      } else if (
        nft.custody_state === 'WALLET' &&
        nft.owner_identity_id.toLowerCase() === vault.identityId.toLowerCase()
      ) {
        canMutateOnChain = true;
      }

      plan.push({ nft, truth, kioskRecord, canMutateOnChain });
    }

    const onChainItems = plan.filter((p) => p.canMutateOnChain);
    const offChainPendingItems = plan.filter((p) => !p.canMutateOnChain);
    const digests: string[] = [];
    const CHUNK_SIZE = 8;

    for (let offset = 0; offset < onChainItems.length; offset += CHUNK_SIZE) {
      const chunk = onChainItems.slice(offset, offset + CHUNK_SIZE);
      const tx = new Transaction();
      const extractedVaultHandles: any[] = [];

      for (const item of chunk) {
        let nftMutArg: any;
        if (item.kioskRecord) {
          [nftMutArg] = tx.moveCall({
            target: '0x2::kiosk::borrow_mut',
            typeArguments: [moveCfg.nftType],
            arguments: [
              tx.object(item.kioskRecord.kiosk_id),
              tx.object(item.kioskRecord.kiosk_cap_id),
              tx.pure.id(item.nft.nft_id),
            ],
          });
        } else {
          const extracted = await this.extractVaultOwnedNftForTx(tx, {
            vault,
            nftId: item.nft.nft_id,
            nftName: item.nft.name,
            nftType: moveCfg.nftType,
            mode: 'extract',
            recipientAddress: vault.identityId,
            resumePayload: { method: 'revealCollection', input },
            objectProof: gasProofCtx?.objectProof,
          });
          if (extracted.status === 'REQUIRES_CLIENT_ZK_PROOF') {
            return extracted;
          }
          if (extracted.status !== 'ok') {
            continue;
          }
          nftMutArg = extracted.nftArg;
          if (extracted.fromVaultV7) {
            extractedVaultHandles.push(nftMutArg);
          }
        }

        tx.moveCall({
          target: `${moveCfg.packageId}::${moveCfg.moduleName}::mutate_metadata`,
          arguments: [
            nftMutArg,
            tx.object(coll.collection_id),
            tx.pure.string(item.truth.name),
            tx.pure.string(item.truth.description),
            encodeMoveUrlArg(tx, item.truth.imageUrl, moveCfg.schemaVersion),
            tx.pure.string(item.truth.tier),
          ],
        });

        // Clear placeholder Status trait & apply true revealed attributes
        tx.moveCall({
          target: `${moveCfg.packageId}::${moveCfg.moduleName}::remove_attribute`,
          arguments: [nftMutArg, tx.object(coll.collection_id), tx.pure.string('Status')],
        });
        for (const [k, v] of Object.entries(item.truth.attributes)) {
          tx.moveCall({
            target: `${moveCfg.packageId}::${moveCfg.moduleName}::set_attribute`,
            arguments: [
              nftMutArg,
              tx.object(coll.collection_id),
              tx.pure.string(k),
              tx.pure.string(v),
            ],
          });
        }
      }

      for (const h of extractedVaultHandles) {
        appendReturnObjectToVaultV7(tx, vault.identityId, moveCfg.nftType, h);
      }

      attachIWalletTraceLink(tx, vault.identityId, 'nft', 'reveal_nft_collection', coll.symbol);
      const execRes = await this.executeWithVaultGasShare(user, tx, {
        vault,
        action: 'reveal_nft_collection',
        resumePayload: { method: 'revealCollection', input },
        gasProofCtx,
      });
      if (execRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
        return execRes;
      }
      digests.push(execRes.digest);

      for (const item of chunk) {
        const { _unrevealedTruth: _omit, blindUnrevealed: _b, ...restCustom } =
          item.nft.custom_state_json || {};
        await updatePlatformNftInDb(item.nft.nft_id, {
          name: item.truth.name,
          description: item.truth.description,
          image_url: item.truth.imageUrl,
          tier: item.truth.tier,
          attributes_json: item.truth.attributes,
          custom_state_json: {
            ...restCustom,
            blindUnrevealed: false,
            revealedAtMs: Date.now(),
          },
          last_tx_digest: execRes.digest,
        });
      }
    }

    // For holder-vault or currently-listed editions, publish revealed metadata in DB and flag for
    // automatic on-chain sync on next holder interaction.
    for (const item of offChainPendingItems) {
      const { _unrevealedTruth: _omit, blindUnrevealed: _b, ...restCustom } =
        item.nft.custom_state_json || {};
      await updatePlatformNftInDb(item.nft.nft_id, {
        name: item.truth.name,
        description: item.truth.description,
        image_url: item.truth.imageUrl,
        tier: item.truth.tier,
        attributes_json: item.truth.attributes,
        custom_state_json: {
          ...restCustom,
          blindUnrevealed: false,
          revealedAtMs: Date.now(),
          pendingOnChainRevealSync: true,
        },
      });
    }

    const revealedAtMs = Date.now();
    const updatedPolicy: NftMintPolicy = {
      ...mintPolicy,
      blindReveal: {
        enabled: true,
        revealed: true,
        revealedAtMs,
        placeholderImageUrl:
          mintPolicy.blindReveal?.placeholderImageUrl || coll.image_url || '',
        ...(mintPolicy.blindReveal?.placeholderName
          ? { placeholderName: mintPolicy.blindReveal.placeholderName }
          : {}),
        ...(mintPolicy.blindReveal?.placeholderDescription
          ? { placeholderDescription: mintPolicy.blindReveal.placeholderDescription }
          : {}),
      },
    };
    await updateNftCollectionInDb(coll.collection_id, {
      contract_manifest_json: {
        ...(coll.contract_manifest_json || {}),
        mintPolicy: updatedPolicy,
      },
      ...(digests[0] ? { tx_digest: digests[0] } : {}),
    });

    const primaryDigest = digests[0] || null;
    await Promise.all([
      recordNftMarketplaceActivity({
        eventKind: 'COLLECTION_REVEALED',
        collectionId: coll.collection_id,
        actorIdentityId: vault.identityId,
        summary: `Revealed ${plan.length} mystery edition${plan.length === 1 ? '' : 's'} in "${coll.name}"`,
        txDigest: primaryDigest,
        metadata: {
          revealedCount: plan.length,
          onChainRevealedCount: onChainItems.length,
          pendingHolderSyncCount: offChainPendingItems.length,
          digests,
        },
      }),
      ...(primaryDigest
        ? [
            recordVaultTransaction({
              txDigest: primaryDigest,
              identityId: vault.identityId,
              userAddress: user.address || null,
              userGmail: user.gmail || null,
              protocol: 'nft',
              action: 'reveal_nft_collection',
              category: 'nft',
              direction: 'SELF',
              summary: `Revealed ${plan.length} edition${plan.length === 1 ? '' : 's'} in "${coll.name}"`,
              metadata: {
                collectionId: coll.collection_id,
                revealedCount: plan.length,
                onChainRevealedCount: onChainItems.length,
              },
            }),
          ]
        : []),
    ]);

    return {
      status: 'revealed',
      collectionId: coll.collection_id,
      collectionName: coll.name,
      revealedCount: plan.length,
      onChainRevealedCount: onChainItems.length,
      pendingHolderSyncCount: offChainPendingItems.length,
      revealedAtMs,
      digests,
      digest: primaryDigest,
      ...(primaryDigest ? { suiscanUrl: `${getSuiscanBaseUrl()}/tx/${primaryDigest}` } : {}),
      collectionSuiscanUrl: buildSuiscanCollectionUrl(moveCfg.nftType),
      revealedNfts: plan.slice(0, 20).map((p) => ({
        nftId: p.nft.nft_id,
        edition: p.nft.edition,
        name: p.truth.name,
        imageUrl: p.truth.imageUrl,
        tier: p.truth.tier,
        attributes: p.truth.attributes,
      })),
    };
  }

  /**
   * 6. Kiosk custody transitions: `place` in Kiosk, `lock` permanently under TransferPolicy,
   * or `take` an unlocked NFT out of Kiosk to wallet / recipient.
   */
  async manageKioskCustody(
    user: AuthUser,
    input: ManageKioskCustodyInput,
    gasProofCtx?: VaultGasProofContext
  ) {
    const vault = await this.resolveUserVault(user);
    const nft = await this.resolveOwnedNftOrSyncExternal(input.nftRef, vault, user);
    if (!nft) {
      throw new Error(`NFT "${input.nftRef}" was not found in your portfolio.`);
    }
    assertNftOwnership(nft, vault.identityId, user);
    if (nft.custody_state === 'BURNED') {
      throw new Error(`NFT "${nft.name}" has already been burned.`);
    }
    if (nft.custody_state === 'LISTED' || nft.custody_state === 'EXCLUSIVE_LISTED') {
      throw new Error(`NFT "${nft.name}" is currently listed for sale. Delist it first.`);
    }
    const parentColl = nft.collection_id ? await getNftCollectionByIdOrName(nft.collection_id) : null;
    if (parentColl && !resolveCollectionMoveConfig(parentColl).transferable) {
      throw new Error(
        `SOULBOUND_NON_TRANSFERABLE: "${nft.name}" is a non-transferable soulbound credential and cannot be placed or locked in a Sui Kiosk.`
      );
    }

    const kioskRes = await this.ensureUserKiosk(user);
    const kiosk = kioskRes.kiosk;
    const effectiveType = input.nftType?.trim() || nft.nft_type;

    const tx = new Transaction();
    let nextState: NftCustodyState = nft.custody_state;
    let nextKioskId: string | null = nft.kiosk_id;
    let actionLabel = `kiosk_${input.action}`;

    if (input.action === 'place') {
      if (nft.custody_state === 'KIOSK_PLACED') {
        return { status: 'already_placed', nft, kioskId: kiosk.kiosk_id };
      }
      if (nft.custody_state === 'KIOSK_LOCKED') {
        throw new Error(`NFT "${nft.name}" is already locked in your Kiosk.`);
      }
      const extracted = await this.extractVaultOwnedNftForTx(tx, {
        vault,
        nftId: nft.nft_id,
        nftName: nft.name,
        nftType: effectiveType,
        mode: 'extract',
        recipientAddress: vault.identityId,
        resumePayload: { method: 'manageKioskCustody', input },
        objectProof: gasProofCtx?.objectProof,
      });
      if (extracted.status === 'REQUIRES_CLIENT_ZK_PROOF') {
        return extracted;
      }
      if (extracted.status !== 'ok') {
        throw new Error('Unexpected vault object transfer mode while placing into Kiosk.');
      }
      tx.moveCall({
        target: '0x2::kiosk::place',
        typeArguments: [effectiveType],
        arguments: [
          tx.object(kiosk.kiosk_id),
          tx.object(kiosk.kiosk_cap_id),
          extracted.nftArg,
        ],
      });
      nextState = 'KIOSK_PLACED';
      nextKioskId = kiosk.kiosk_id;
    } else if (input.action === 'lock') {
      if (nft.custody_state === 'KIOSK_LOCKED') {
        return { status: 'already_locked', nft, kioskId: kiosk.kiosk_id };
      }
      const coll = nft.collection_id
        ? await getNftCollectionByIdOrName(nft.collection_id)
        : null;
      let policyId = coll?.transfer_policy_id || '';
      if (!policyId) {
        if (!nft.collection_id) {
          const extPolicy = await (this.deps.externalIndexerDeps?.resolvePolicy
            ? this.deps.externalIndexerDeps.resolvePolicy(effectiveType)
            : resolveExternalTransferPolicy(effectiveType, {
                deps: this.deps.policyResolverDeps,
              })
          ).catch(() => null);
          if (!extPolicy?.policyId) {
            throw new Error(
              `Cannot lock external NFT "${nft.name}" in Kiosk because no on-chain TransferPolicy<${effectiveType}> was found.`
            );
          }
          policyId = extPolicy.policyId;
        } else {
          const proto = await this.resolveProtocolConfig();
          policyId = proto.transferPolicyId;
        }
      }

      if (nft.custody_state === 'KIOSK_PLACED') {
        // Atomic 1-PTB upgrade from placed -> locked: take out and lock back in!
        const [taken] = tx.moveCall({
          target: '0x2::kiosk::take',
          typeArguments: [effectiveType],
          arguments: [
            tx.object(kiosk.kiosk_id),
            tx.object(kiosk.kiosk_cap_id),
            tx.pure.id(nft.nft_id),
          ],
        });
        tx.moveCall({
          target: '0x2::kiosk::lock',
          typeArguments: [effectiveType],
          arguments: [
            tx.object(kiosk.kiosk_id),
            tx.object(kiosk.kiosk_cap_id),
            tx.object(policyId),
            taken,
          ],
        });
      } else {
        const extracted = await this.extractVaultOwnedNftForTx(tx, {
          vault,
          nftId: nft.nft_id,
          nftName: nft.name,
          nftType: effectiveType,
          mode: 'extract',
          recipientAddress: vault.identityId,
          resumePayload: { method: 'manageKioskCustody', input },
          objectProof: gasProofCtx?.objectProof,
        });
        if (extracted.status === 'REQUIRES_CLIENT_ZK_PROOF') {
          return extracted;
        }
        if (extracted.status !== 'ok') {
          throw new Error('Unexpected vault object transfer mode while locking into Kiosk.');
        }
        tx.moveCall({
          target: '0x2::kiosk::lock',
          typeArguments: [effectiveType],
          arguments: [
            tx.object(kiosk.kiosk_id),
            tx.object(kiosk.kiosk_cap_id),
            tx.object(policyId),
            extracted.nftArg,
          ],
        });
      }
      nextState = 'KIOSK_LOCKED';
      nextKioskId = kiosk.kiosk_id;
    } else if (input.action === 'take') {
      if (nft.custody_state === 'KIOSK_LOCKED') {
        throw new Error(
          `NFT "${nft.name}" is locked in Kiosk under its TransferPolicy and cannot be taken out directly. You can still manipulate its traits or list it for sale.`
        );
      }
      if (nft.custody_state !== 'KIOSK_PLACED') {
        throw new Error(`NFT "${nft.name}" is not currently placed in a Kiosk.`);
      }
      let explicitTargetAddr: string | null = null;
      if (input.recipientAddress?.trim()) {
        const res = await this.resolveRecipientAddress(input.recipientAddress.trim());
        explicitTargetAddr = res.address;
      }
      const [taken] = tx.moveCall({
        target: '0x2::kiosk::take',
        typeArguments: [effectiveType],
        arguments: [
          tx.object(kiosk.kiosk_id),
          tx.object(kiosk.kiosk_cap_id),
          tx.pure.id(nft.nft_id),
        ],
      });
      if (explicitTargetAddr) {
        tx.transferObjects([taken], tx.pure.address(explicitTargetAddr));
      } else {
        appendReturnObjectToVaultV7(tx, vault.identityId, effectiveType, taken);
      }
      nextState = 'WALLET';
      nextKioskId = null;
    }

    attachIWalletTraceLink(tx, vault.identityId, 'nft', actionLabel, nft.name);
    const execRes = await this.executeWithVaultGasShare(user, tx, {
      vault,
      action: 'lock_or_place_nft_in_kiosk',
      resumePayload: { method: 'manageKioskCustody', input },
      gasProofCtx,
    });
    if (execRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
      return execRes;
    }

    const updated = await updatePlatformNftInDb(nft.nft_id, {
      custody_state: nextState,
      kiosk_id: nextKioskId,
      last_tx_digest: execRes.digest,
    });

    await Promise.all([
      recordVaultTransaction({
        txDigest: execRes.digest,
        identityId: vault.identityId,
        userAddress: user.address || null,
        userGmail: user.gmail || null,
        protocol: 'nft',
        action: actionLabel,
        category: 'nft',
        direction: 'SELF',
        summary: `${input.action === 'lock' ? 'Locked' : input.action === 'place' ? 'Placed' : 'Withdrew'} NFT "${nft.name}" ${input.action === 'take' ? 'from Kiosk' : 'in personal Sui Kiosk'}`,
        metadata: { nftId: nft.nft_id, kioskId: kiosk.kiosk_id, custodyState: nextState },
      }),
      recordNftMarketplaceActivity({
        eventKind: input.action === 'lock' ? 'KIOSK_LOCK' : input.action === 'place' ? 'KIOSK_PLACE' : 'KIOSK_TAKE',
        nftId: nft.nft_id,
        collectionId: nft.collection_id,
        kioskId: kiosk.kiosk_id,
        actorIdentityId: vault.identityId,
        summary: `${input.action === 'lock' ? 'Locked' : input.action === 'place' ? 'Placed' : 'Took'} "${nft.name}"`,
        txDigest: execRes.digest,
      }),
    ]);

    return {
      status: nextState === 'KIOSK_LOCKED' ? 'locked' : nextState === 'KIOSK_PLACED' ? 'placed' : 'taken',
      nft: updated || nft,
      kioskId: kiosk.kiosk_id,
      digest: execRes.digest,
      suiscanUrl: `${getSuiscanBaseUrl()}/tx/${execRes.digest}`,
    };
  }

  /**
   * 7. On-chain NFT manipulation — seamlessly works BOTH on unlocked wallet NFTs AND in-place
   * on Kiosk-placed / Kiosk-locked NFTs via `0x2::kiosk::borrow_mut<IWalletNft>`!
   */
  async manipulateNft(
    user: AuthUser,
    input: ManipulateNftInput,
    gasProofCtx?: VaultGasProofContext
  ) {
    const vault = await this.resolveUserVault(user);
    const nft = await getPlatformNftByIdOrName(input.nftRef, vault.identityId);
    if (!nft) {
      throw new Error(`NFT "${input.nftRef}" was not found in your portfolio.`);
    }
    assertNftOwnership(nft, vault.identityId, user);
    if (nft.custody_state === 'BURNED') {
      throw new Error(`NFT "${nft.name}" has been burned.`);
    }
    if (nft.custody_state === 'LISTED' || nft.custody_state === 'EXCLUSIVE_LISTED') {
      throw new Error(
        `NFT "${nft.name}" is currently listed in your Kiosk. Delist it before manipulating metadata or traits.`
      );
    }
    if (!nft.collection_id) {
      throw new Error(`NFT "${nft.name}" is an external NFT without an iWallet nft-protocol collection.`);
    }
    const coll = await getNftCollectionByIdOrName(nft.collection_id);
    if (!coll) {
      throw new Error(`Parent collection (${nft.collection_id}) was not found.`);
    }
    const moveCfg = resolveCollectionMoveConfig(coll);

    const normalizedMutDicebearStyle = normalizeDiceBearStyle(input.dicebearStyle);
    const rawMutUrl = input.url !== undefined ? input.url : input.imageUrl;
    const resolvedMutImageUrl =
      rawMutUrl !== undefined
        ? rawMutUrl.trim()
        : normalizedMutDicebearStyle
          ? buildDiceBearUrl({
              style: normalizedMutDicebearStyle,
              seed: sanitizeSeed(input.dicebearSeed || `${nft.name}-ed-${nft.edition}`),
              format: input.dicebearFormat === 'png' ? 'png' : 'svg',
              animated: input.dicebearAnimated !== false,
              backgroundColor:
                input.dicebearBackground ||
                getDiceBearPalette(
                  input.dicebearPaletteId || getDiceBearStyle(normalizedMutDicebearStyle)?.defaultPaletteId
                ).backgroundColor,
              backgroundFill: getDiceBearPalette(
                input.dicebearPaletteId || getDiceBearStyle(normalizedMutDicebearStyle)?.defaultPaletteId
              ).backgroundFill,
            })
          : undefined;

    const wantsMutation =
      input.name !== undefined ||
      input.description !== undefined ||
      resolvedMutImageUrl !== undefined ||
      input.tier !== undefined ||
      (input.setAttributes && Object.keys(normalizeAttributesMap(input.setAttributes)).length > 0) ||
      (Array.isArray(input.removeAttributes) && input.removeAttributes.length > 0) ||
      Boolean(input.attachAccessory) ||
      Boolean(input.detachAccessorySlot);

    if (!wantsMutation && !input.freezeMetadata) {
      throw new Error(
        'Provide at least one manipulation: name, description, imageUrl, dicebearStyle, tier, setAttributes, removeAttributes, attachAccessory, detachAccessorySlot, or freezeMetadata.'
      );
    }
    if (wantsMutation && (nft.metadata_frozen || !coll.mutable_metadata)) {
      throw new Error(`NFT "${nft.name}" metadata is permanently frozen and cannot be mutated.`);
    }

    const tx = new Transaction();
    let nftMutArg: any;
    let inKiosk = false;
    let extractedFromVaultV7 = false;
    let kioskRecord: UserKioskRecord | null = null;

    if (nft.custody_state === 'KIOSK_LOCKED' || nft.custody_state === 'KIOSK_PLACED') {
      inKiosk = true;
      kioskRecord = (nft.kiosk_id ? await getUserKioskByKioskIdFromDb(nft.kiosk_id) : null) ||
        (await getUserKioskFromDb(vault.identityId));
      if (!kioskRecord) {
        throw new Error('Could not resolve KioskOwnerCap for this Kiosk-held NFT.');
      }
      // Borrow &mut IWalletNft directly in-place inside Kiosk (works even for LOCKED NFTs!)
      [nftMutArg] = tx.moveCall({
        target: '0x2::kiosk::borrow_mut',
        typeArguments: [coll.nft_type],
        arguments: [
          tx.object(kioskRecord.kiosk_id),
          tx.object(kioskRecord.kiosk_cap_id),
          tx.pure.id(nft.nft_id),
        ],
      });
    } else {
      const extracted = await this.extractVaultOwnedNftForTx(tx, {
        vault,
        nftId: nft.nft_id,
        nftName: nft.name,
        nftType: coll.nft_type,
        mode: 'extract',
        recipientAddress: vault.identityId,
        resumePayload: { method: 'manipulateNft', input },
        objectProof: gasProofCtx?.objectProof,
      });
      if (extracted.status === 'REQUIRES_CLIENT_ZK_PROOF') {
        return extracted;
      }
      if (extracted.status !== 'ok') {
        throw new Error('Unexpected vault object transfer mode while mutating NFT.');
      }
      nftMutArg = extracted.nftArg;
      extractedFromVaultV7 = extracted.fromVaultV7;
    }

    const changes: string[] = [];
    const nextName = input.name !== undefined ? input.name.trim() : nft.name;
    const nextDesc = input.description !== undefined ? input.description.trim() : nft.description;
    const nextImg = resolvedMutImageUrl !== undefined ? resolvedMutImageUrl : nft.image_url;
    const nextTier = input.tier !== undefined ? input.tier.trim() : nft.tier;

    if (
      input.name !== undefined ||
      input.description !== undefined ||
      resolvedMutImageUrl !== undefined ||
      input.tier !== undefined
    ) {
      tx.moveCall({
        target: `${moveCfg.packageId}::${moveCfg.moduleName}::mutate_metadata`,
        arguments: [
          nftMutArg,
          tx.object(coll.collection_id),
          tx.pure.string(nextName),
          tx.pure.string(nextDesc),
          encodeMoveUrlArg(tx, nextImg, moveCfg.schemaVersion),
          tx.pure.string(nextTier),
        ],
      });
      changes.push(`updated metadata (${nextName}, tier: ${nextTier})`);
    }

    const nextAttrs: Record<string, string> = { ...(nft.attributes_json || {}) };
    const attrsToSet = normalizeAttributesMap(input.setAttributes);
    for (const [k, v] of Object.entries(attrsToSet)) {
      tx.moveCall({
        target: `${moveCfg.packageId}::${moveCfg.moduleName}::set_attribute`,
        arguments: [
          nftMutArg,
          tx.object(coll.collection_id),
          tx.pure.string(k),
          tx.pure.string(v),
        ],
      });
      nextAttrs[k] = v;
      changes.push(`set ${k}=${v}`);
    }

    if (Array.isArray(input.removeAttributes)) {
      for (const rawKey of input.removeAttributes) {
        const k = String(rawKey || '').trim();
        if (!k) continue;
        tx.moveCall({
          target: `${moveCfg.packageId}::${moveCfg.moduleName}::remove_attribute`,
          arguments: [nftMutArg, tx.object(coll.collection_id), tx.pure.string(k)],
        });
        delete nextAttrs[k];
        changes.push(`removed trait "${k}"`);
      }
    }

    let nextAccessories: NftAccessoryMeta[] = Array.isArray(nft.accessories_json)
      ? [...nft.accessories_json]
      : [];

    if (input.attachAccessory?.slot && input.attachAccessory?.name) {
      const slot = input.attachAccessory.slot.trim();
      const accName = input.attachAccessory.name.trim();
      const accImg = (input.attachAccessory.imageUrl || '').trim();
      const accBonus = (input.attachAccessory.bonus || '').trim();
      tx.moveCall({
        target: `${moveCfg.packageId}::${moveCfg.moduleName}::attach_accessory`,
        arguments: [
          nftMutArg,
          tx.object(coll.collection_id),
          tx.pure.string(slot),
          tx.pure.string(accName),
          tx.pure.string(accImg),
          tx.pure.string(accBonus),
        ],
      });
      nextAccessories = [
        ...nextAccessories.filter((a) => a.slot.toLowerCase() !== slot.toLowerCase()),
        { slot, name: accName, imageUrl: accImg, bonus: accBonus, attachedAt: new Date().toISOString() },
      ];
      changes.push(`attached "${accName}" to slot "${slot}"`);
    }

    if (input.detachAccessorySlot?.trim()) {
      const slot = input.detachAccessorySlot.trim();
      const [detached] = tx.moveCall({
        target: `${moveCfg.packageId}::${moveCfg.moduleName}::detach_accessory`,
        arguments: [nftMutArg, tx.object(coll.collection_id), tx.pure.string(slot)],
      });
      tx.moveCall({
        target: `${moveCfg.packageId}::${moveCfg.moduleName}::burn_accessory`,
        arguments: [detached],
      });
      nextAccessories = nextAccessories.filter((a) => a.slot.toLowerCase() !== slot.toLowerCase());
      changes.push(`detached accessory from slot "${slot}"`);
    }

    let nextFrozen = nft.metadata_frozen;
    if (input.freezeMetadata) {
      tx.moveCall({
        target: `${moveCfg.packageId}::${moveCfg.moduleName}::freeze_metadata`,
        arguments: [nftMutArg],
      });
      nextFrozen = true;
      changes.push('permanently froze metadata');
    }

    if (extractedFromVaultV7) {
      appendReturnObjectToVaultV7(tx, vault.identityId, coll.nft_type, nftMutArg);
    }

    attachIWalletTraceLink(tx, vault.identityId, 'nft', 'manipulate_nft', nextName);
    const execRes = await this.executeWithVaultGasShare(user, tx, {
      vault,
      action: 'manipulate_nft',
      resumePayload: { method: 'manipulateNft', input },
      gasProofCtx,
    });
    if (execRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
      return execRes;
    }

    const updated = await updatePlatformNftInDb(nft.nft_id, {
      name: nextName,
      description: nextDesc,
      image_url: nextImg,
      tier: nextTier,
      attributes_json: nextAttrs,
      accessories_json: nextAccessories,
      metadata_frozen: nextFrozen,
      last_tx_digest: execRes.digest,
    });

    await Promise.all([
      recordVaultTransaction({
        txDigest: execRes.digest,
        identityId: vault.identityId,
        userAddress: user.address || null,
        userGmail: user.gmail || null,
        protocol: 'nft',
        action: 'manipulate_nft',
        category: 'nft',
        direction: 'SELF',
        summary: `Manipulated NFT "${nextName}"${inKiosk ? ' (in-place inside Kiosk)' : ''}: ${changes.join(', ')}`,
        metadata: { nftId: nft.nft_id, changes, inKiosk, metadataFrozen: nextFrozen },
      }),
      recordNftMarketplaceActivity({
        eventKind: input.freezeMetadata ? 'METADATA_FROZEN' : 'NFT_MANIPULATED',
        nftId: nft.nft_id,
        collectionId: nft.collection_id,
        kioskId: kioskRecord?.kiosk_id || nft.kiosk_id,
        actorIdentityId: vault.identityId,
        summary: `Updated "${nextName}": ${changes.join(', ')}`,
        txDigest: execRes.digest,
      }),
    ]);

    return {
      status: 'manipulated',
      inKiosk,
      changes,
      nft: updated || nft,
      digest: execRes.digest,
      suiscanUrl: `${getSuiscanBaseUrl()}/tx/${execRes.digest}`,
    };
  }

  /**
   * 7b. Execute a contract-specific or custom Move lifecycle action on any owned NFT
   * (works standalone AND in-place inside a locked Sui Kiosk via `0x2::kiosk::borrow_mut<T>`).
   */
  async executeNftAction(
    user: AuthUser,
    input: ExecuteNftActionInput,
    gasProofCtx?: VaultGasProofContext
  ) {
    const vault = await this.resolveUserVault(user);
    const nft = await getPlatformNftByIdOrName(input.nftRef, vault.identityId);
    if (!nft) {
      throw new Error(`NFT "${input.nftRef}" was not found in your portfolio.`);
    }
    const coll = nft.collection_id ? await getNftCollectionByIdOrName(nft.collection_id) : null;
    if (!coll) {
      throw new Error(`Parent collection for NFT "${nft.name}" was not found.`);
    }
    const moveCfg = resolveCollectionMoveConfig(coll);
    const params = input.params || {};

    const adminActions = new Set([
      'check_in_ticket',
      'redeem_ticket',
      'update_seat',
      'renew_pass',
      'upgrade_tier',
      'award_points',
      'set_pass_active',
      'revoke_credential',
    ]);
    if (adminActions.has(input.action)) {
      assertCollectionOwnership(coll, vault.identityId, user);
    } else {
      assertNftOwnership(nft, vault.identityId, user);
    }

    if (nft.custody_state === 'BURNED') {
      throw new Error(`NFT "${nft.name}" has already been burned.`);
    }
    if (nft.custody_state === 'LISTED' || nft.custody_state === 'EXCLUSIVE_LISTED') {
      throw new Error(`NFT "${nft.name}" is listed in Kiosk. Delist it before running "${input.action}".`);
    }

    const tx = new Transaction();
    let nftMutArg: any;
    let inKiosk = false;
    let extractedFromVaultV7 = false;
    if (nft.custody_state === 'KIOSK_LOCKED' || nft.custody_state === 'KIOSK_PLACED') {
      inKiosk = true;
      const kioskRecord =
        (nft.kiosk_id ? await getUserKioskByKioskIdFromDb(nft.kiosk_id) : null) ||
        (await getUserKioskFromDb(vault.identityId));
      if (!kioskRecord) {
        throw new Error('Could not resolve KioskOwnerCap for this Kiosk-held NFT.');
      }
      [nftMutArg] = tx.moveCall({
        target: '0x2::kiosk::borrow_mut',
        typeArguments: [moveCfg.nftType],
        arguments: [
          tx.object(kioskRecord.kiosk_id),
          tx.object(kioskRecord.kiosk_cap_id),
          tx.pure.id(nft.nft_id),
        ],
      });
    } else {
      const extracted = await this.extractVaultOwnedNftForTx(tx, {
        vault,
        nftId: nft.nft_id,
        nftName: nft.name,
        nftType: moveCfg.nftType,
        mode: 'extract',
        recipientAddress: vault.identityId,
        resumePayload: { method: 'executeNftAction', input },
        objectProof: gasProofCtx?.objectProof,
      });
      if (extracted.status === 'REQUIRES_CLIENT_ZK_PROOF') {
        return extracted;
      }
      if (extracted.status !== 'ok') {
        throw new Error('Unexpected vault object transfer mode while executing NFT action.');
      }
      nftMutArg = extracted.nftArg;
      extractedFromVaultV7 = extracted.fromVaultV7;
    }

    const nextState: Record<string, any> = { ...(nft.custom_state_json || {}) };
    const nextAttrs: Record<string, string> = { ...(nft.attributes_json || {}) };
    let summaryDetail = '';
    const isDedicated = moveCfg.deploymentMode === 'dedicated_contract';
    const nowMs = BigInt(Math.floor(Number(params.timestampMs || Date.now())));

    const setAttrFallback = (k: string, v: string) => {
      tx.moveCall({
        target: `${moveCfg.packageId}::${moveCfg.moduleName}::set_attribute`,
        arguments: [nftMutArg, tx.object(coll.collection_id), tx.pure.string(k), tx.pure.string(v)],
      });
      nextAttrs[k] = v;
    };

    switch (input.action) {
      case 'check_in_ticket': {
        if (isDedicated && moveCfg.templateKind === 'event_ticket') {
          tx.moveCall({
            target: `${moveCfg.packageId}::${moveCfg.moduleName}::check_in_ticket`,
            arguments: [nftMutArg, tx.object(coll.collection_id), tx.object(coll.admin_cap_id), tx.pure.u64(nowMs)],
          });
        } else {
          setAttrFallback('checked_in', 'true');
        }
        nextState.checked_in = true;
        nextState.checked_in_at_ms = Number(nowMs);
        summaryDetail = 'checked in event ticket';
        break;
      }
      case 'redeem_ticket': {
        if (isDedicated && moveCfg.templateKind === 'event_ticket') {
          tx.moveCall({
            target: `${moveCfg.packageId}::${moveCfg.moduleName}::redeem_ticket`,
            arguments: [nftMutArg, tx.object(coll.collection_id), tx.object(coll.admin_cap_id), tx.pure.u64(nowMs)],
          });
        } else {
          setAttrFallback('redeemed_at_ms', String(nowMs));
        }
        nextState.checked_in = true;
        nextState.redeemed_at_ms = Number(nowMs);
        summaryDetail = 'redeemed event ticket';
        break;
      }
      case 'update_seat': {
        const sec = String(params.seatSection || params.seat_section || 'VIP').trim();
        const num = String(params.seatNumber || params.seat_number || '1').trim();
        if (isDedicated && moveCfg.templateKind === 'event_ticket') {
          tx.moveCall({
            target: `${moveCfg.packageId}::${moveCfg.moduleName}::update_seat`,
            arguments: [
              nftMutArg,
              tx.object(coll.collection_id),
              tx.object(coll.admin_cap_id),
              tx.pure.string(sec),
              tx.pure.string(num),
            ],
          });
        } else {
          setAttrFallback('seat_section', sec);
          setAttrFallback('seat_number', num);
        }
        nextState.seat_section = sec;
        nextState.seat_number = num;
        summaryDetail = `updated seat to ${sec}-${num}`;
        break;
      }
      case 'renew_pass': {
        const expMs = BigInt(
          Math.floor(Number(params.newExpiresAtMs || params.expiresAtMs || Date.now() + 30 * 86_400_000))
        );
        if (isDedicated && moveCfg.templateKind === 'membership_pass') {
          tx.moveCall({
            target: `${moveCfg.packageId}::${moveCfg.moduleName}::renew_pass`,
            arguments: [nftMutArg, tx.object(coll.collection_id), tx.object(coll.admin_cap_id), tx.pure.u64(expMs)],
          });
        } else {
          setAttrFallback('expires_at_ms', String(expMs));
        }
        nextState.expires_at_ms = Number(expMs);
        nextState.active = true;
        summaryDetail = `renewed pass until ${new Date(Number(expMs)).toISOString()}`;
        break;
      }
      case 'upgrade_tier': {
        const newTier = String(params.newTier || params.tier || 'VIP').trim();
        const newPerks = String(params.newPerks || params.perks || `${newTier} Perks`).trim();
        if (isDedicated && moveCfg.templateKind === 'membership_pass') {
          tx.moveCall({
            target: `${moveCfg.packageId}::${moveCfg.moduleName}::upgrade_tier`,
            arguments: [
              nftMutArg,
              tx.object(coll.collection_id),
              tx.object(coll.admin_cap_id),
              tx.pure.string(newTier),
              tx.pure.string(newPerks),
            ],
          });
        } else {
          setAttrFallback('membership_tier', newTier);
          setAttrFallback('perks', newPerks);
        }
        nextState.membership_tier = newTier;
        nextState.perks = newPerks;
        summaryDetail = `upgraded membership tier to ${newTier}`;
        break;
      }
      case 'award_points': {
        const delta = Math.max(1, Math.floor(Number(params.pointsDelta || params.points || 10)));
        if (isDedicated && moveCfg.templateKind === 'membership_pass') {
          tx.moveCall({
            target: `${moveCfg.packageId}::${moveCfg.moduleName}::award_points`,
            arguments: [
              nftMutArg,
              tx.object(coll.collection_id),
              tx.object(coll.admin_cap_id),
              tx.pure.u64(BigInt(delta)),
            ],
          });
        } else {
          setAttrFallback('points', String(Number(nextState.points || 0) + delta));
        }
        nextState.points = Number(nextState.points || 0) + delta;
        summaryDetail = `awarded +${delta} points (total ${nextState.points})`;
        break;
      }
      case 'set_pass_active': {
        const active = params.active !== false;
        if (isDedicated && moveCfg.templateKind === 'membership_pass') {
          tx.moveCall({
            target: `${moveCfg.packageId}::${moveCfg.moduleName}::set_pass_active`,
            arguments: [nftMutArg, tx.object(coll.collection_id), tx.object(coll.admin_cap_id), tx.pure.bool(active)],
          });
        } else {
          setAttrFallback('active', String(active));
        }
        nextState.active = active;
        summaryDetail = active ? 'activated membership pass' : 'suspended membership pass';
        break;
      }
      case 'level_up': {
        const levelsGained = Math.max(1, Math.floor(Number(params.levelsGained || 1)));
        const powerGain = Math.max(0, Math.floor(Number(params.powerGain ?? 15)));
        if (isDedicated && moveCfg.templateKind === 'gaming_asset') {
          tx.moveCall({
            target: `${moveCfg.packageId}::${moveCfg.moduleName}::level_up`,
            arguments: [
              nftMutArg,
              tx.object(coll.collection_id),
              tx.pure.u64(BigInt(levelsGained)),
              tx.pure.u64(BigInt(powerGain)),
            ],
          });
        } else {
          setAttrFallback('level', String(Number(nextState.level || 1) + levelsGained));
          setAttrFallback('power', String(Number(nextState.power || 100) + powerGain));
        }
        nextState.level = Number(nextState.level || 1) + levelsGained;
        nextState.power = Number(nextState.power || 100) + powerGain;
        summaryDetail = `leveled up to Lv.${nextState.level} (power ${nextState.power})`;
        break;
      }
      case 'grant_xp': {
        const xp = Math.max(1, Math.floor(Number(params.xpAmount || params.xp || 50)));
        if (isDedicated && moveCfg.templateKind === 'gaming_asset') {
          tx.moveCall({
            target: `${moveCfg.packageId}::${moveCfg.moduleName}::grant_xp`,
            arguments: [nftMutArg, tx.object(coll.collection_id), tx.pure.u64(BigInt(xp))],
          });
        } else {
          setAttrFallback('xp', String(Number(nextState.xp || 0) + xp));
        }
        nextState.xp = Number(nextState.xp || 0) + xp;
        summaryDetail = `granted +${xp} XP (total ${nextState.xp})`;
        break;
      }
      case 'update_combat_stats': {
        const power = Math.max(0, Math.floor(Number(params.power ?? nextState.power ?? 100)));
        const rarity = String(params.rarity || nextState.rarity || 'Rare').trim();
        const className = String(params.className || params.class_name || nextState.class_name || 'Adventurer').trim();
        if (isDedicated && moveCfg.templateKind === 'gaming_asset') {
          tx.moveCall({
            target: `${moveCfg.packageId}::${moveCfg.moduleName}::update_combat_stats`,
            arguments: [
              nftMutArg,
              tx.object(coll.collection_id),
              tx.pure.u64(BigInt(power)),
              tx.pure.string(rarity),
              tx.pure.string(className),
            ],
          });
        } else {
          setAttrFallback('power', String(power));
          setAttrFallback('rarity', rarity);
          setAttrFallback('class_name', className);
        }
        nextState.power = power;
        nextState.rarity = rarity;
        nextState.class_name = className;
        summaryDetail = `updated combat stats (power ${power}, ${rarity} ${className})`;
        break;
      }
      case 'revoke_credential': {
        const reason = String(params.reason || 'Revoked by issuer').trim();
        if (isDedicated && moveCfg.templateKind === 'soulbound_badge') {
          tx.moveCall({
            target: `${moveCfg.packageId}::${moveCfg.moduleName}::revoke_credential`,
            arguments: [nftMutArg, tx.object(coll.collection_id), tx.object(coll.admin_cap_id), tx.pure.string(reason)],
          });
        } else {
          setAttrFallback('revoked', 'true');
          setAttrFallback('issuer_note', reason);
        }
        nextState.revoked = true;
        nextState.issuer_note = reason;
        summaryDetail = `revoked credential (${reason})`;
        break;
      }
      case 'update_custom_fields': {
        const fields = (params.fields && typeof params.fields === 'object' ? params.fields : params) as Record<
          string,
          any
        >;
        const entries = Object.entries(fields).filter(([k]) => Boolean(k));
        if (entries.length === 0) {
          throw new Error('Provide at least one field in params.fields to update.');
        }
        for (const [k, rawVal] of entries) {
          const cfSpec = moveCfg.customFields.find((f) => f.name === k && f.mutable !== false);
          if (isDedicated && cfSpec && (moveCfg.templateKind === 'custom' || moveCfg.templateKind === 'collectible_pfp')) {
            const arg =
              cfSpec.type === 'u64'
                ? tx.pure.u64(BigInt(Math.max(0, Math.floor(Number(rawVal || 0)))))
                : cfSpec.type === 'bool'
                  ? tx.pure.bool(rawVal === true || rawVal === 'true')
                  : cfSpec.type === 'address'
                    ? tx.pure.address(String(rawVal || '0x0'))
                    : tx.pure.string(String(rawVal ?? ''));
            tx.moveCall({
              target: `${moveCfg.packageId}::${moveCfg.moduleName}::set_field_${k}`,
              arguments: [nftMutArg, tx.object(coll.collection_id), arg],
            });
          } else {
            setAttrFallback(k, String(rawVal ?? ''));
          }
          nextState[k] = rawVal;
        }
        summaryDetail = `updated custom fields: ${entries.map(([k, v]) => `${k}=${v}`).join(', ')}`;
        break;
      }
      case 'emit_custom_event': {
        const eventKind = String(params.eventKind || params.event_kind || 'CUSTOM_EVENT').trim();
        const payload =
          typeof params.payload === 'string' ? params.payload : JSON.stringify(params.payload ?? {});
        if (isDedicated) {
          tx.moveCall({
            target: `${moveCfg.packageId}::${moveCfg.moduleName}::emit_custom_event`,
            arguments: [nftMutArg, tx.pure.string(eventKind), tx.pure.string(payload)],
          });
        } else {
          setAttrFallback(`event:${eventKind}`, payload.slice(0, 140));
        }
        summaryDetail = `emitted on-chain event "${eventKind}"`;
        break;
      }
    }

    if (extractedFromVaultV7) {
      appendReturnObjectToVaultV7(tx, vault.identityId, moveCfg.nftType, nftMutArg);
    }

    attachIWalletTraceLink(tx, vault.identityId, 'nft', input.action, nft.name);
    const execRes = await withVaultMutationLock(
      vault.identityId,
      () =>
        this.executeWithVaultGasShare(user, tx, {
          vault,
          action: 'execute_nft_action',
          resumePayload: { method: 'executeNftAction', input },
          gasProofCtx,
        }),
      `nft_action:${input.action}`
    );
    if (execRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
      return execRes;
    }

    const updated = await updatePlatformNftInDb(nft.nft_id, {
      attributes_json: nextAttrs,
      custom_state_json: nextState,
      last_tx_digest: execRes.digest,
    });

    await Promise.all([
      recordVaultTransaction({
        txDigest: execRes.digest,
        identityId: vault.identityId,
        userAddress: user.address || null,
        userGmail: user.gmail || null,
        protocol: 'nft',
        action: input.action,
        category: 'nft',
        direction: 'SELF',
        summary: `${nft.name}: ${summaryDetail}${inKiosk ? ' (in-place inside Kiosk)' : ''}`,
        metadata: { nftId: nft.nft_id, action: input.action, inKiosk, customState: nextState },
      }),
      recordNftMarketplaceActivity({
        eventKind: input.action.toUpperCase(),
        nftId: nft.nft_id,
        collectionId: nft.collection_id,
        kioskId: nft.kiosk_id,
        actorIdentityId: vault.identityId,
        summary: `${nft.name}: ${summaryDetail}`,
        txDigest: execRes.digest,
      }),
    ]);

    return {
      status: 'action_executed',
      action: input.action,
      inKiosk,
      summary: summaryDetail,
      customState: nextState,
      nft: updated || nft,
      digest: execRes.digest,
      suiscanUrl: `${getSuiscanBaseUrl()}/tx/${execRes.digest}`,
    };
  }

  /**
   * 8. List (or atomically reprice) an NFT in the user's Kiosk at a fixed SUI price,
   * or create an exclusive `PurchaseCap` listing reserved for a specific buyer.
   */
  async listNftInKiosk(
    user: AuthUser,
    input: ListNftInput,
    gasProofCtx?: VaultGasProofContext
  ) {
    const priceMist = suiToMist(input.priceSui);
    if (priceMist <= 0n) {
      throw new Error('Listing price must be greater than 0 SUI.');
    }

    const vault = await this.resolveUserVault(user);
    const nft = await this.resolveOwnedNftOrSyncExternal(input.nftRef, vault, user);
    if (!nft) {
      throw new Error(`NFT "${input.nftRef}" was not found in your portfolio.`);
    }
    assertNftOwnership(nft, vault.identityId, user);
    if (nft.custody_state === 'BURNED') {
      throw new Error(`NFT "${nft.name}" has been burned.`);
    }

    const kioskRes = await this.ensureUserKiosk(user);
    const kiosk = kioskRes.kiosk;
    const coll = nft.collection_id ? await getNftCollectionByIdOrName(nft.collection_id) : null;
    if (coll && !resolveCollectionMoveConfig(coll).transferable) {
      throw new Error(
        `SOULBOUND_NON_TRANSFERABLE: "${nft.name}" is a non-transferable soulbound credential and cannot be listed for sale in a Sui Kiosk.`
      );
    }

    let exclusiveBuyerAddr: string | null = null;
    let exclusiveBuyerLabel: string | null = null;
    if (input.exclusiveBuyer?.trim()) {
      const res = await this.resolveRecipientAddress(input.exclusiveBuyer.trim());
      exclusiveBuyerAddr = res.address;
      exclusiveBuyerLabel = res.label;
    }

    const tx = new Transaction();

    // Auto-place/lock into Kiosk if currently held in iWallet vault (extract via V7 ZK proof if IIdentityV2-owned)
    if (nft.custody_state === 'WALLET') {
      const extracted = await this.extractVaultOwnedNftForTx(tx, {
        vault,
        nftId: nft.nft_id,
        nftName: nft.name,
        nftType: nft.nft_type,
        mode: 'extract',
        recipientAddress: vault.identityId,
        resumePayload: { method: 'listNftInKiosk', input },
        objectProof: gasProofCtx?.objectProof,
      });
      if (extracted.status === 'REQUIRES_CLIENT_ZK_PROOF') {
        return extracted;
      }
      if (extracted.status !== 'ok') {
        throw new Error('Unexpected vault object transfer mode while listing NFT.');
      }
      if (coll?.lock_in_kiosk_default) {
        tx.moveCall({
          target: '0x2::kiosk::lock',
          typeArguments: [nft.nft_type],
          arguments: [
            tx.object(kiosk.kiosk_id),
            tx.object(kiosk.kiosk_cap_id),
            tx.object(coll.transfer_policy_id),
            extracted.nftArg,
          ],
        });
      } else if (!coll) {
        // External Sui NFT: lock under its canonical TransferPolicy<T> if it enforces kiosk_lock_rule,
        // otherwise place cleanly in the user's Kiosk so it is live across TradePort & Sui Kiosk.
        const extPolicy = await (this.deps.externalIndexerDeps?.resolvePolicy
          ? this.deps.externalIndexerDeps.resolvePolicy(nft.nft_type)
          : resolveExternalTransferPolicy(nft.nft_type, {
              deps: this.deps.policyResolverDeps,
            })
        ).catch(() => null);
        if (extPolicy?.requiresKioskLock && extPolicy.policyId) {
          tx.moveCall({
            target: '0x2::kiosk::lock',
            typeArguments: [nft.nft_type],
            arguments: [
              tx.object(kiosk.kiosk_id),
              tx.object(kiosk.kiosk_cap_id),
              tx.object(extPolicy.policyId),
              extracted.nftArg,
            ],
          });
        } else {
          tx.moveCall({
            target: '0x2::kiosk::place',
            typeArguments: [nft.nft_type],
            arguments: [
              tx.object(kiosk.kiosk_id),
              tx.object(kiosk.kiosk_cap_id),
              extracted.nftArg,
            ],
          });
        }
      } else {
        tx.moveCall({
          target: '0x2::kiosk::place',
          typeArguments: [nft.nft_type],
          arguments: [
            tx.object(kiosk.kiosk_id),
            tx.object(kiosk.kiosk_cap_id),
            extracted.nftArg,
          ],
        });
      }
    } else if (nft.custody_state === 'LISTED') {
      // Atomic reprice: delist then re-list in 1 PTB
      tx.moveCall({
        target: '0x2::kiosk::delist',
        typeArguments: [nft.nft_type],
        arguments: [
          tx.object(kiosk.kiosk_id),
          tx.object(kiosk.kiosk_cap_id),
          tx.pure.id(nft.nft_id),
        ],
      });
    } else if (nft.custody_state === 'EXCLUSIVE_LISTED') {
      throw new Error(
        `NFT "${nft.name}" is currently reserved under an exclusive PurchaseCap listing. Wait for it to be consumed or returned.`
      );
    }

    if (exclusiveBuyerAddr) {
      const [purchaseCap] = tx.moveCall({
        target: '0x2::kiosk::list_with_purchase_cap',
        typeArguments: [nft.nft_type],
        arguments: [
          tx.object(kiosk.kiosk_id),
          tx.object(kiosk.kiosk_cap_id),
          tx.pure.id(nft.nft_id),
          tx.pure.u64(priceMist),
        ],
      });
      tx.transferObjects([purchaseCap], tx.pure.address(exclusiveBuyerAddr));
    } else {
      tx.moveCall({
        target: '0x2::kiosk::list',
        typeArguments: [nft.nft_type],
        arguments: [
          tx.object(kiosk.kiosk_id),
          tx.object(kiosk.kiosk_cap_id),
          tx.pure.id(nft.nft_id),
          tx.pure.u64(priceMist),
        ],
      });
    }

    attachIWalletTraceLink(tx, vault.identityId, 'nft', 'list_nft_in_kiosk', `${nft.name}@${input.priceSui}SUI`);
    const execRes = await this.executeWithVaultGasShare(user, tx, {
      vault,
      action: 'list_nft_in_kiosk',
      resumePayload: { method: 'listNftInKiosk', input },
      gasProofCtx,
    });
    if (execRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
      return execRes;
    }

    const purchaseCapCreated = exclusiveBuyerAddr
      ? execRes.createdObjects.find((o) => o.objectType.includes('::kiosk::PurchaseCap<'))
      : undefined;

    const nextCustody: NftCustodyState = exclusiveBuyerAddr ? 'EXCLUSIVE_LISTED' : 'LISTED';
    const updated = await updatePlatformNftInDb(nft.nft_id, {
      kiosk_id: kiosk.kiosk_id,
      custody_state: nextCustody,
      listed_price_mist: priceMist.toString(),
      purchase_cap_id: purchaseCapCreated?.objectId || null,
      reserved_buyer_address: exclusiveBuyerAddr,
      last_tx_digest: execRes.digest,
    });

    await Promise.all([
      recordVaultTransaction({
        txDigest: execRes.digest,
        identityId: vault.identityId,
        userAddress: user.address || null,
        userGmail: user.gmail || null,
        protocol: 'nft',
        action: 'list_nft_in_kiosk',
        category: 'nft',
        direction: 'SELF',
        assetSymbol: 'SUI',
        amountRaw: priceMist,
        amountFormatted: `${mistToSuiNumber(priceMist)} SUI`,
        summary: exclusiveBuyerLabel
          ? `Exclusively listed "${nft.name}" for ${mistToSuiNumber(priceMist)} SUI reserved for ${exclusiveBuyerLabel}`
          : `Listed "${nft.name}" in Sui Kiosk for ${mistToSuiNumber(priceMist)} SUI`,
        metadata: { nftId: nft.nft_id, kioskId: kiosk.kiosk_id, priceMist: priceMist.toString() },
      }),
      recordNftMarketplaceActivity({
        eventKind: exclusiveBuyerAddr ? 'EXCLUSIVE_LIST' : 'LIST',
        nftId: nft.nft_id,
        collectionId: nft.collection_id,
        kioskId: kiosk.kiosk_id,
        actorIdentityId: vault.identityId,
        priceMist: priceMist.toString(),
        summary: `Listed "${nft.name}" for ${mistToSuiNumber(priceMist)} SUI`,
        txDigest: execRes.digest,
      }),
    ]);

    if (!nft.collection_id) {
      clearExternalListingsCache();
    }

    return {
      status: exclusiveBuyerAddr ? 'exclusive_listed' : 'listed',
      nft: updated || nft,
      isExternal: !nft.collection_id,
      kioskId: kiosk.kiosk_id,
      priceSui: mistToSuiNumber(priceMist),
      exclusiveBuyer: exclusiveBuyerLabel,
      purchaseCapId: purchaseCapCreated?.objectId || null,
      digest: execRes.digest,
      suiscanUrl: `${getSuiscanBaseUrl()}/tx/${execRes.digest}`,
    };
  }

  /**
   * 9. Delist an NFT from the user's Kiosk.
   */
  async delistNftFromKiosk(
    user: AuthUser,
    nftRef: string,
    gasProofCtx?: VaultGasProofContext
  ) {
    const vault = await this.resolveUserVault(user);
    const nft = await this.resolveOwnedNftOrSyncExternal(nftRef, vault, user);
    if (!nft) {
      throw new Error(`NFT "${nftRef}" was not found in your portfolio.`);
    }
    assertNftOwnership(nft, vault.identityId, user);
    if (nft.custody_state !== 'LISTED') {
      throw new Error(`NFT "${nft.name}" is not currently publicly listed in your Kiosk.`);
    }

    const kiosk =
      (nft.kiosk_id ? await getUserKioskByKioskIdFromDb(nft.kiosk_id) : null) ||
      (await getUserKioskFromDb(vault.identityId));
    if (!kiosk) {
      throw new Error('Could not resolve personal Kiosk for this NFT.');
    }

    const coll = nft.collection_id ? await getNftCollectionByIdOrName(nft.collection_id) : null;
    let restoredState: NftCustodyState = coll?.lock_in_kiosk_default ? 'KIOSK_LOCKED' : 'KIOSK_PLACED';
    if (!coll) {
      const extPolicy = await (this.deps.externalIndexerDeps?.resolvePolicy
        ? this.deps.externalIndexerDeps.resolvePolicy(nft.nft_type)
        : resolveExternalTransferPolicy(nft.nft_type, {
            deps: this.deps.policyResolverDeps,
          })
      ).catch(() => null);
      if (extPolicy?.requiresKioskLock) {
        restoredState = 'KIOSK_LOCKED';
      }
    }

    const tx = new Transaction();
    tx.moveCall({
      target: '0x2::kiosk::delist',
      typeArguments: [nft.nft_type],
      arguments: [
        tx.object(kiosk.kiosk_id),
        tx.object(kiosk.kiosk_cap_id),
        tx.pure.id(nft.nft_id),
      ],
    });
    attachIWalletTraceLink(tx, vault.identityId, 'nft', 'delist_nft_from_kiosk', nft.name);

    const execRes = await this.executeWithVaultGasShare(user, tx, {
      vault,
      action: 'delist_nft_from_kiosk',
      resumePayload: { method: 'delistNftFromKiosk', input: { nftRef } },
      gasProofCtx,
    });
    if (execRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
      return execRes;
    }
    const updated = await updatePlatformNftInDb(nft.nft_id, {
      custody_state: restoredState,
      listed_price_mist: null,
      purchase_cap_id: null,
      reserved_buyer_address: null,
      last_tx_digest: execRes.digest,
    });

    await Promise.all([
      recordVaultTransaction({
        txDigest: execRes.digest,
        identityId: vault.identityId,
        userAddress: user.address || null,
        userGmail: user.gmail || null,
        protocol: 'nft',
        action: 'delist_nft_from_kiosk',
        category: 'nft',
        direction: 'SELF',
        summary: `Delisted "${nft.name}" from Sui Kiosk`,
        metadata: { nftId: nft.nft_id, kioskId: kiosk.kiosk_id },
      }),
      recordNftMarketplaceActivity({
        eventKind: 'DELIST',
        nftId: nft.nft_id,
        collectionId: nft.collection_id,
        kioskId: kiosk.kiosk_id,
        actorIdentityId: vault.identityId,
        summary: `Delisted "${nft.name}"`,
        txDigest: execRes.digest,
      }),
    ]);

    if (!nft.collection_id) {
      clearExternalListingsCache();
    }

    return {
      status: 'delisted',
      nft: updated || nft,
      kioskId: kiosk.kiosk_id,
      digest: execRes.digest,
      suiscanUrl: `${getSuiscanBaseUrl()}/tx/${execRes.digest}`,
    };
  }

  /**
   * 10. Purchase ANY listed Sui Kiosk NFT — both iWallet-launched collections AND live third-party
   * external Sui Kiosk listings — using SUI withdrawn from the buyer's `IIdentityV2` via BN254
   * Groth16 ZK proof, atomically paying price + creator royalty and settling `TransferPolicy<T>`.
   */
  async prepareOrExecuteKioskPurchase(
    user: AuthUser,
    nftRef: string,
    clientProof?: ClientProofSubmission,
    opts?: { sellerKioskId?: string; nftType?: string }
  ) {
    const buyerVault = await this.resolveUserVault(user);
    const dbNft = await getPlatformNftByIdOrName(nftRef);

    let nft: PlatformNftRecord | null = null;
    let coll: NftCollectionRecord | null = null;
    let externalPolicy: ResolvedExternalTransferPolicy | null = null;
    let priceMist = 0n;
    let royaltyMist = 0n;

    if (dbNft && dbNft.collection_id) {
      // Standard iWallet-launched collection purchase
      nft = dbNft;
      if (nft.custody_state !== 'LISTED' || !nft.kiosk_id || !nft.listed_price_mist) {
        throw new Error(`NFT "${nft.name}" is not currently listed for public purchase.`);
      }
      if (nft.owner_identity_id.toLowerCase() === buyerVault.identityId.toLowerCase()) {
        throw new Error(`You already own "${nft.name}". Delist it instead of buying from yourself.`);
      }
      coll = await getNftCollectionByIdOrName(dbNft.collection_id);
      priceMist = BigInt(nft.listed_price_mist);
      const royaltyBps = coll?.royalty_bps ?? 0;
      royaltyMist = computeRoyaltyMist(priceMist, royaltyBps);
    } else if (
      dbNft &&
      !dbNft.collection_id &&
      dbNft.custody_state === 'LISTED' &&
      dbNft.kiosk_id &&
      dbNft.listed_price_mist &&
      (!opts?.sellerKioskId || opts.sellerKioskId.toLowerCase() === dbNft.kiosk_id.toLowerCase())
    ) {
      // External Sui NFT listed inside an iWallet user's Kiosk (tracked in platform_nfts)
      nft = dbNft;
      if (nft.owner_identity_id.toLowerCase() === buyerVault.identityId.toLowerCase()) {
        throw new Error(`You already own "${nft.name}". Delist it instead of buying from yourself.`);
      }
      priceMist = BigInt(dbNft.listed_price_mist);
      externalPolicy = await (this.deps.externalIndexerDeps?.resolvePolicy
        ? this.deps.externalIndexerDeps.resolvePolicy(nft.nft_type)
        : resolveExternalTransferPolicy(nft.nft_type, {
            deps: this.deps.policyResolverDeps,
          })
      ).catch(() => null);
      if (!externalPolicy) {
        throw new Error(
          `TRANSFER_POLICY_NOT_FOUND: Could not resolve on-chain TransferPolicy<${nft.nft_type}> for "${nft.name}".`
        );
      }
      if (!externalPolicy.supportedForAutoSettlement) {
        throw new Error(
          `UNSUPPORTED_TRANSFER_POLICY_RULES: "${nft.name}" requires custom TransferPolicy rules that cannot be auto-settled safely (${externalPolicy.unsupportedRules.join(', ')}).`
        );
      }
      if (
        externalPolicy.floorPriceRule &&
        externalPolicy.floorPriceMist > 0n &&
        priceMist < externalPolicy.floorPriceMist
      ) {
        throw new Error(
          `FLOOR_PRICE_RULE_VIOLATION: Listing price (${mistToSuiNumber(priceMist)} SUI) is below the collection's on-chain floor_price_rule minimum (${mistToSuiNumber(externalPolicy.floorPriceMist)} SUI).`
        );
      }
      royaltyMist = computeExternalPolicyRoyaltyMist(priceMist, externalPolicy);
    } else {
      // External third-party Sui Kiosk listing (TradePort / Sui Kiosk live verification)
      const verified = await verifySingleExternalKioskListing({
        nftId: nftRef,
        sellerKioskId: opts?.sellerKioskId,
        nftType: opts?.nftType,
        deps: this.deps.externalIndexerDeps,
      });
      if (!verified) {
        if (dbNft) {
          throw new Error(`NFT "${dbNft.name}" is not currently listed for public purchase.`);
        }
        throw new Error(
          `Listed NFT "${nftRef}" was not found or is no longer actively listed on Sui Kiosk.`
        );
      }
      const { listing, policy } = verified;
      if (listing.isExclusive) {
        throw new Error(
          `NFT "${listing.name}" is reserved under an exclusive PurchaseCap listing and cannot be bought publicly.`
        );
      }
      const buyerKioskExisting = await getUserKioskFromDb(buyerVault.identityId);
      if (
        buyerKioskExisting &&
        buyerKioskExisting.kiosk_id.toLowerCase() === listing.sellerKioskId.toLowerCase()
      ) {
        throw new Error(`You already own "${listing.name}". Delist it instead of buying from yourself.`);
      }
      if (!policy) {
        throw new Error(
          `TRANSFER_POLICY_NOT_FOUND: Could not find an on-chain TransferPolicy<${listing.nftType}> for "${listing.name}".`
        );
      }
      if (!policy.supportedForAutoSettlement) {
        throw new Error(
          `UNSUPPORTED_TRANSFER_POLICY_RULES: "${listing.name}" requires custom TransferPolicy rules that cannot be auto-settled safely (${policy.unsupportedRules.join(', ')}).`
        );
      }
      priceMist = BigInt(listing.priceMist);
      if (policy.floorPriceRule && policy.floorPriceMist > 0n && priceMist < policy.floorPriceMist) {
        throw new Error(
          `FLOOR_PRICE_RULE_VIOLATION: Listing price (${mistToSuiNumber(priceMist)} SUI) is below the collection's on-chain floor_price_rule minimum (${mistToSuiNumber(policy.floorPriceMist)} SUI).`
        );
      }
      externalPolicy = policy;
      royaltyMist = computeExternalPolicyRoyaltyMist(priceMist, policy);

      const attrs: Record<string, string> = {};
      for (const t of listing.traits) {
        if (t.key && t.value) attrs[t.key] = t.value;
      }
      const nowIso = new Date().toISOString();
      nft = {
        nft_id: listing.nftId,
        collection_id: null,
        nft_type: listing.nftType,
        owner_identity_id: listing.sellerKioskId,
        owner_address: listing.sellerKioskId,
        owner_gmail: null,
        kiosk_id: listing.sellerKioskId,
        custody_state: 'LISTED',
        name: listing.name,
        description: listing.description,
        image_url: listing.imageUrl || '',
        project_url: listing.projectUrl || '',
        edition: 0,
        tier: listing.collectionTitle,
        attributes_json: attrs,
        accessories_json: [],
        metadata_frozen: true,
        template_kind: 'external',
        custom_state_json: {
          isExternal: true,
          collectionTitle: listing.collectionTitle,
          collectionSlug: listing.collectionSlug,
          source: listing.source,
        },
        listed_price_mist: listing.priceMist,
        purchase_cap_id: null,
        reserved_buyer_address: null,
        last_tx_digest: null,
        created_at: nowIso,
        updated_at: nowIso,
      };
    }

    const totalMist = priceMist + royaltyMist;

    if (buyerVault.suiBalanceMist < totalMist) {
      throw new Error(
        `INSUFFICIENT_IWALLET_BALANCE: Buying "${nft.name}" requires ${mistToSuiNumber(totalMist)} SUI (${mistToSuiNumber(priceMist)} SUI + ${mistToSuiNumber(royaltyMist)} SUI royalty), but your vault holds ${mistToSuiNumber(buyerVault.suiBalanceMist)} SUI.`
      );
    }

    let effectiveProof = clientProof;
    if (!effectiveProof && !this.deps.executeTx) {
      const agent = await resolveIWalletAgent(buyerVault.agentName);
      if (getAgentCustodyMode(agent) === 'user-machine') {
        const localProof = await tryProveIntentViaLocalMachineSigner({
          agentName: agent.name,
          asset: 'SUI',
          amountInBaseUnits: totalMist,
          recipientAddress: nft.kiosk_id!,
        });
        if (localProof) {
          effectiveProof = localProof;
        } else {
          return prepareZkIntentForAction({
            action: 'purchase_kiosk_nft',
            agentName: agent.name,
            asset: 'SUI',
            amountInBaseUnits: totalMist,
            recipientAddress: nft.kiosk_id!,
            actionPayload: {
              nftId: nft.nft_id,
              sellerKioskId: nft.kiosk_id,
              nftType: nft.nft_type,
              priceMist: priceMist.toString(),
              royaltyMist: royaltyMist.toString(),
              totalMist: totalMist.toString(),
            },
          });
        }
      }
    }

    return this.finalizeKioskPurchase(
      user,
      nft,
      coll,
      priceMist,
      royaltyMist,
      effectiveProof,
      externalPolicy
    );
  }

  async finalizeKioskPurchase(
    user: AuthUser,
    nft: PlatformNftRecord,
    coll: NftCollectionRecord | null,
    priceMist: bigint,
    royaltyMist: bigint,
    clientProof?: ClientProofSubmission,
    externalPolicy?: ResolvedExternalTransferPolicy | null
  ) {
    const buyerVault = await this.resolveUserVault(user);
    const buyerKioskRes = await this.ensureUserKiosk(user);
    const buyerKiosk = buyerKioskRes.kiosk;
    const totalMist = priceMist + royaltyMist;
    const sellerIdentityId = nft.owner_identity_id;
    const sellerKioskId = nft.kiosk_id!;

    return withVaultMutationLock(buyerVault.identityId, async () => {
      const tx = new Transaction();
      let fundingCoin: any;

      if (this.deps.executeTx) {
        [fundingCoin] = tx.splitCoins(tx.gas, [tx.pure.u64(totalMist)]);
      } else {
        const zkRes = clientProof
          ? await assembleIWalletZkWithdrawalWithClientProof(tx, {
              asset: 'SUI',
              amountInBaseUnits: totalMist,
              recipientAddress: sellerKioskId,
              deferUnstage: true,
              ...clientProof,
            })
          : await buildIWalletZkWithdrawalInTx(tx, {
              asset: 'SUI',
              amountInBaseUnits: totalMist,
              recipientAddress: sellerKioskId,
              deferUnstage: true,
            });
        fundingCoin = zkRes.withdrawnCoin;
      }

      // When settling an external TransferPolicy with 0 royalty, avoid creating a leftover 0-MIST coin.
      const splitForRoyalty = Boolean(coll || royaltyMist > 0n);
      let priceCoin: any;
      let royaltyCoin: any;
      if (splitForRoyalty) {
        [priceCoin] = tx.splitCoins(fundingCoin, [tx.pure.u64(priceMist)]);
        royaltyCoin = fundingCoin;
      } else {
        priceCoin = fundingCoin;
        royaltyCoin = undefined;
      }

      const [purchasedItem, transferRequest] = tx.moveCall({
        target: '0x2::kiosk::purchase',
        typeArguments: [nft.nft_type],
        arguments: [tx.object(sellerKioskId), tx.pure.id(nft.nft_id), priceCoin],
      });

      let lockAfterBuy = coll ? coll.lock_in_kiosk_default : false;
      let settledDirectlyInBuyerVault = false;

      if (coll) {
        const collMoveCfg = resolveCollectionMoveConfig(coll);
        const usesV25 = isSchemaVersionAtLeast(collMoveCfg.schemaVersion, 2, 5);
        const kioskLockRulePkg = String(
          coll.contract_manifest_json?.kioskLockRulePackageId || ''
        ).trim();

        tx.moveCall({
          target: `${coll.package_id}::royalty_rule::pay`,
          arguments: [
            purchasedItem,
            transferRequest,
            tx.object(coll.collection_id),
            royaltyCoin,
          ],
        });

        if (lockAfterBuy) {
          tx.moveCall({
            target: '0x2::kiosk::lock',
            typeArguments: [nft.nft_type],
            arguments: [
              tx.object(buyerKiosk.kiosk_id),
              tx.object(buyerKiosk.kiosk_cap_id),
              tx.object(coll.transfer_policy_id),
              purchasedItem,
            ],
          });
        } else if (usesV25) {
          // V2.5 collections without kiosk_lock_rule settle directly into buyer's IIdentityV2 vault
          appendReturnObjectToVaultV7(tx, buyerVault.identityId, nft.nft_type, purchasedItem);
          settledDirectlyInBuyerVault = true;
        } else {
          tx.moveCall({
            target: '0x2::kiosk::place',
            typeArguments: [nft.nft_type],
            arguments: [
              tx.object(buyerKiosk.kiosk_id),
              tx.object(buyerKiosk.kiosk_cap_id),
              purchasedItem,
            ],
          });
        }

        if (usesV25) {
          if (lockAfterBuy && kioskLockRulePkg) {
            tx.moveCall({
              target: `${kioskLockRulePkg}::kiosk_lock_rule::prove`,
              typeArguments: [nft.nft_type],
              arguments: [transferRequest, tx.object(buyerKiosk.kiosk_id)],
            });
          }
        } else {
          tx.moveCall({
            target: `${coll.package_id}::kiosk_lock_rule::prove`,
            arguments: [
              transferRequest,
              tx.object(coll.collection_id),
              tx.object(buyerKiosk.kiosk_id),
              tx.object(buyerKiosk.kiosk_cap_id),
            ],
          });
        }

        tx.moveCall({
          target: '0x2::transfer_policy::confirm_request',
          typeArguments: [nft.nft_type],
          arguments: [tx.object(coll.transfer_policy_id), transferRequest],
        });
      } else {
        // Universal native PTB settlement for ANY third-party Sui TransferPolicy<T>
        const resolvedPolicy =
          externalPolicy ||
          (await (this.deps.externalIndexerDeps?.resolvePolicy
            ? this.deps.externalIndexerDeps.resolvePolicy(nft.nft_type)
            : resolveExternalTransferPolicy(nft.nft_type, {
                deps: this.deps.policyResolverDeps,
              })
          ).catch(() => null));
        if (!resolvedPolicy) {
          throw new Error(
            `TRANSFER_POLICY_NOT_FOUND: Could not find an on-chain TransferPolicy<${nft.nft_type}> for "${nft.name}".`
          );
        }

        const settleOutcome = appendUniversalTransferPolicySettlement(tx, {
          policy: resolvedPolicy,
          nftType: nft.nft_type,
          purchasedItem,
          transferRequest,
          salePriceMist: priceMist,
          royaltyCoin,
          buyerKioskId: buyerKiosk.kiosk_id,
          buyerKioskCapId: buyerKiosk.kiosk_cap_id,
        });

        if (settleOutcome.lockedInKiosk) {
          lockAfterBuy = true;
        } else {
          appendReturnObjectToVaultV7(tx, buyerVault.identityId, nft.nft_type, purchasedItem);
          settledDirectlyInBuyerVault = true;
        }
      }

      attachIWalletTraceLink(tx, buyerVault.identityId, 'nft', 'purchase_kiosk_nft', nft.name);
      const execRes = await this.executeWithVaultGasShare(user, tx, {
        vault: buyerVault,
        action: 'purchase_kiosk_nft',
        resumePayload: {
          method: 'purchaseNftFromKiosk',
          input: {
            nftRef: nft.nft_id,
            sellerKioskId,
            nftType: nft.nft_type,
          },
        },
        alreadyStagedSuiInTx: !this.deps.executeTx,
        reservedSuiMist: totalMist,
      });
      if (execRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
        return execRes;
      }

      const nextCustody: NftCustodyState = settledDirectlyInBuyerVault
        ? 'WALLET'
        : lockAfterBuy
          ? 'KIOSK_LOCKED'
          : 'KIOSK_PLACED';
      let updated: PlatformNftRecord | null = null;
      if (coll) {
        updated = await updatePlatformNftInDb(nft.nft_id, {
          owner_identity_id: buyerVault.identityId,
          owner_address: buyerVault.ownerAddress,
          owner_gmail: buyerVault.gmail,
          kiosk_id: settledDirectlyInBuyerVault ? null : buyerKiosk.kiosk_id,
          custody_state: nextCustody,
          listed_price_mist: null,
          purchase_cap_id: null,
          reserved_buyer_address: null,
          last_tx_digest: execRes.digest,
        });
      } else {
        updated = await upsertPlatformNftInDb({
          nftId: nft.nft_id,
          collectionId: null,
          nftType: nft.nft_type,
          ownerIdentityId: buyerVault.identityId,
          ownerAddress: buyerVault.ownerAddress,
          ownerGmail: buyerVault.gmail,
          kioskId: settledDirectlyInBuyerVault ? null : buyerKiosk.kiosk_id,
          custodyState: nextCustody,
          name: nft.name,
          description: nft.description,
          imageUrl: nft.image_url,
          projectUrl: nft.project_url,
          edition: nft.edition || 0,
          tier: nft.tier || 'External Sui NFT',
          attributes: nft.attributes_json || {},
          accessories: nft.accessories_json || [],
          metadataFrozen: true,
          templateKind: 'external',
          customState: {
            ...(nft.custom_state_json || {}),
            isExternal: true,
            purchasedFromKioskId: sellerKioskId,
          },
          listedPriceMist: null,
          lastTxDigest: execRes.digest,
        });
        clearExternalListingsCache();
      }

      await Promise.all([
        recordVaultTransaction({
          txDigest: execRes.digest,
          identityId: buyerVault.identityId,
          userAddress: user.address || null,
          userGmail: user.gmail || null,
          protocol: 'nft',
          action: 'purchase_kiosk_nft',
          category: 'nft',
          direction: 'OUT',
          assetSymbol: 'SUI',
          coinType: SUI_COIN_TYPE,
          amountRaw: totalMist,
          amountFormatted: `${mistToSuiNumber(totalMist)} SUI`,
          counterpartyAddress: sellerIdentityId,
          summary: `Purchased ${!coll ? 'external Sui ' : ''}NFT "${nft.name}" for ${mistToSuiNumber(priceMist)} SUI (+ ${mistToSuiNumber(royaltyMist)} SUI royalty)`,
          metadata: {
            nftId: nft.nft_id,
            isExternal: !coll,
            sellerKioskId,
            buyerKioskId: buyerKiosk.kiosk_id,
            priceMist: priceMist.toString(),
            royaltyMist: royaltyMist.toString(),
          },
        }),
        recordNftMarketplaceActivity({
          eventKind: 'SALE',
          nftId: nft.nft_id,
          collectionId: nft.collection_id,
          kioskId: sellerKioskId,
          actorIdentityId: buyerVault.identityId,
          counterpartyIdentityId: sellerIdentityId,
          priceMist: priceMist.toString(),
          royaltyMist: royaltyMist.toString(),
          summary: `Purchased ${!coll ? 'external ' : ''}"${nft.name}" for ${mistToSuiNumber(priceMist)} SUI`,
          txDigest: execRes.digest,
        }),
      ]);

      return {
        status: 'purchased',
        isExternal: !coll,
        nft: updated || nft,
        buyerKioskId: buyerKiosk.kiosk_id,
        custodyState: nextCustody,
        priceSui: mistToSuiNumber(priceMist),
        royaltySui: mistToSuiNumber(royaltyMist),
        totalPaidSui: mistToSuiNumber(totalMist),
        digest: execRes.digest,
        suiscanUrl: `${getSuiscanBaseUrl()}/tx/${execRes.digest}`,
      };
    });
  }

  /**
   * 11. Withdraw Kiosk sales profits and/or Collection royalties directly into the owner's `IIdentityV2` vault!
   */
  async withdrawProfits(
    user: AuthUser,
    input: WithdrawProfitsInput = {},
    gasProofCtx?: VaultGasProofContext
  ) {
    const scope = input.scope || (input.collectionRef ? 'collection' : 'all');
    const vault = await this.resolveUserVault(user);
    const amountMistOpt = input.amountSui ? suiToMist(input.amountSui) : 0n;

    const tx = new Transaction();
    let totalWithdrawnMist = 0n;
    const sources: string[] = [];

    if (scope === 'kiosk' || scope === 'all') {
      const kiosk = await getUserKioskFromDb(vault.identityId);
      if (kiosk) {
        const availMist = await this.readKioskProfitsMist(kiosk.kiosk_id);
        const takeMist = amountMistOpt > 0n ? (amountMistOpt < availMist ? amountMistOpt : availMist) : availMist;
        if (takeMist > 0n) {
          const [withdrawnCoin] = tx.moveCall({
            target: '0x2::kiosk::withdraw',
            arguments: [
              tx.object(kiosk.kiosk_id),
              tx.object(kiosk.kiosk_cap_id),
              tx.pure.option('u64', takeMist),
            ],
          });
          appendReturnCoinToVaultAddress(tx, vault.identityId, SUI_COIN_TYPE, withdrawnCoin);
          totalWithdrawnMist += takeMist;
          sources.push(`Kiosk profits (${mistToSuiNumber(takeMist)} SUI)`);
        }
      }
    }

    if (scope === 'collection' || scope === 'all') {
      const targetCollections = input.collectionRef?.trim()
        ? [await getNftCollectionByIdOrName(input.collectionRef.trim(), vault.identityId)].filter(
            (c): c is NftCollectionRecord => Boolean(c)
          )
        : await listNftCollectionsFromDb({ creatorIdentityId: vault.identityId, limit: 20 });

      for (const coll of targetCollections) {
        assertCollectionOwnership(coll, vault.identityId, user);
        const moveCfg = resolveCollectionMoveConfig(coll);
        const availMist = await this.readCollectionRoyaltyMist(coll.collection_id);
        const takeMist = amountMistOpt > 0n ? (amountMistOpt < availMist ? amountMistOpt : availMist) : availMist;
        if (takeMist > 0n) {
          const [royaltyCoin] = tx.moveCall({
            target: `${moveCfg.packageId}::${moveCfg.moduleName}::withdraw_collection_proceeds`,
            arguments: [
              tx.object(coll.collection_id),
              tx.object(coll.admin_cap_id),
              tx.pure.u64(takeMist),
            ],
          });
          appendReturnCoinToVaultAddress(tx, vault.identityId, SUI_COIN_TYPE, royaltyCoin);
          totalWithdrawnMist += takeMist;
          sources.push(`${coll.name} royalties (${mistToSuiNumber(takeMist)} SUI)`);
        }
      }
    }

    if (totalWithdrawnMist === 0n) {
      return {
        status: 'nothing_to_withdraw',
        withdrawnSui: 0,
        sources: [],
        message: 'No withdrawable SUI profits or creator royalties are currently available.',
      };
    }

    attachIWalletTraceLink(tx, vault.identityId, 'nft', 'withdraw_kiosk_profits', `${mistToSuiNumber(totalWithdrawnMist)}SUI`);
    const execRes = await this.executeWithVaultGasShare(user, tx, {
      vault,
      action: 'withdraw_kiosk_profits',
      resumePayload: { method: 'withdrawProfits', input },
      gasProofCtx,
    });
    if (execRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
      return execRes;
    }

    await Promise.all([
      recordVaultTransaction({
        txDigest: execRes.digest,
        identityId: vault.identityId,
        userAddress: user.address || null,
        userGmail: user.gmail || null,
        protocol: 'nft',
        action: 'withdraw_kiosk_profits',
        category: 'nft',
        direction: 'IN',
        assetSymbol: 'SUI',
        coinType: SUI_COIN_TYPE,
        amountRaw: totalWithdrawnMist,
        amountFormatted: `${mistToSuiNumber(totalWithdrawnMist)} SUI`,
        summary: `Withdrew ${mistToSuiNumber(totalWithdrawnMist)} SUI (${sources.join(' + ')}) into iWallet vault`,
        metadata: { sources, totalWithdrawnMist: totalWithdrawnMist.toString() },
      }),
      recordNftMarketplaceActivity({
        eventKind: 'PROFIT_WITHDRAWAL',
        actorIdentityId: vault.identityId,
        priceMist: totalWithdrawnMist.toString(),
        summary: `Withdrew ${mistToSuiNumber(totalWithdrawnMist)} SUI into vault`,
        txDigest: execRes.digest,
      }),
    ]);

    return {
      status: 'withdrawn',
      withdrawnMist: totalWithdrawnMist.toString(),
      withdrawnSui: mistToSuiNumber(totalWithdrawnMist),
      sources,
      depositedToIdentityId: vault.identityId,
      digest: execRes.digest,
      suiscanUrl: `${getSuiscanBaseUrl()}/tx/${execRes.digest}`,
    };
  }

  /**
   * 12. Transfer an unlocked NFT (auto-taking from Kiosk if placed) to `@username`, `.iwallet.sui`, or `0x...`.
   */
  async transferNft(
    user: AuthUser,
    nftRef: string,
    recipientAddress: string,
    gasProofCtx?: VaultGasProofContext
  ) {
    const vault = await this.resolveUserVault(user);
    const nft = await this.resolveOwnedNftOrSyncExternal(nftRef, vault, user);
    if (!nft) {
      throw new Error(`NFT "${nftRef}" was not found in your portfolio.`);
    }
    assertNftOwnership(nft, vault.identityId, user);
    if (nft.custody_state === 'KIOSK_LOCKED') {
      throw new Error(
        `NFT "${nft.name}" is locked in Kiosk under its TransferPolicy and cannot be transferred directly. List it via Kiosk (or make an exclusive PurchaseCap listing) instead.`
      );
    }
    if (nft.custody_state === 'LISTED' || nft.custody_state === 'EXCLUSIVE_LISTED') {
      throw new Error(`NFT "${nft.name}" is currently listed. Delist it before transferring.`);
    }
    if (nft.custody_state === 'BURNED') {
      throw new Error(`NFT "${nft.name}" has been burned.`);
    }
    const parentColl = nft.collection_id ? await getNftCollectionByIdOrName(nft.collection_id) : null;
    if (parentColl && !resolveCollectionMoveConfig(parentColl).transferable) {
      throw new Error(
        `SOULBOUND_NON_TRANSFERABLE: "${nft.name}" is a non-transferable soulbound credential and cannot be transferred.`
      );
    }

    const recipient = await this.resolveRecipientAddress(recipientAddress);
    const tx = new Transaction();

    if (nft.custody_state === 'KIOSK_PLACED') {
      const kiosk =
        (nft.kiosk_id ? await getUserKioskByKioskIdFromDb(nft.kiosk_id) : null) ||
        (await getUserKioskFromDb(vault.identityId));
      if (!kiosk) throw new Error('Could not resolve KioskOwnerCap for placed NFT.');
      const [taken] = tx.moveCall({
        target: '0x2::kiosk::take',
        typeArguments: [nft.nft_type],
        arguments: [
          tx.object(kiosk.kiosk_id),
          tx.object(kiosk.kiosk_cap_id),
          tx.pure.id(nft.nft_id),
        ],
      });
      tx.transferObjects([taken], tx.pure.address(recipient.address));
    } else {
      const extracted = await this.extractVaultOwnedNftForTx(tx, {
        vault,
        nftId: nft.nft_id,
        nftName: nft.name,
        nftType: nft.nft_type,
        mode: 'transfer',
        recipientAddress: recipient.address,
        resumePayload: { method: 'transferNft', input: { nftRef, recipientAddress } },
        objectProof: gasProofCtx?.objectProof,
      });
      if (extracted.status === 'REQUIRES_CLIENT_ZK_PROOF') {
        return extracted;
      }
      if (extracted.status === 'ok') {
        tx.transferObjects([extracted.nftArg], tx.pure.address(recipient.address));
      }
    }

    attachIWalletTraceLink(tx, vault.identityId, 'nft', 'transfer_nft', `${nft.name}->${recipient.label}`);
    const execRes = await this.executeWithVaultGasShare(user, tx, {
      vault,
      action: 'transfer_nft',
      resumePayload: { method: 'transferNft', input: { nftRef, recipientAddress } },
      gasProofCtx,
    });
    if (execRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
      return execRes;
    }

    const updated = await updatePlatformNftInDb(nft.nft_id, {
      owner_identity_id: recipient.address,
      owner_address: recipient.address,
      owner_gmail: null,
      kiosk_id: null,
      custody_state: 'WALLET',
      last_tx_digest: execRes.digest,
    });

    await Promise.all([
      recordVaultTransaction({
        txDigest: execRes.digest,
        identityId: vault.identityId,
        userAddress: user.address || null,
        userGmail: user.gmail || null,
        protocol: 'nft',
        action: 'transfer_nft',
        category: 'nft',
        direction: 'OUT',
        counterpartyAddress: recipient.address,
        counterpartyHandle: recipient.label,
        summary: `Transferred NFT "${nft.name}" to ${recipient.label}`,
        metadata: { nftId: nft.nft_id, recipient: recipient.address },
      }),
      recordNftMarketplaceActivity({
        eventKind: 'TRANSFER',
        nftId: nft.nft_id,
        collectionId: nft.collection_id,
        actorIdentityId: vault.identityId,
        counterpartyIdentityId: recipient.address,
        summary: `Transferred "${nft.name}" to ${recipient.label}`,
        txDigest: execRes.digest,
      }),
    ]);

    return {
      status: 'transferred',
      nft: updated || nft,
      recipientAddress: recipient.address,
      recipientLabel: recipient.label,
      digest: execRes.digest,
      suiscanUrl: `${getSuiscanBaseUrl()}/tx/${execRes.digest}`,
    };
  }

  /**
   * 13. Permanently burn an unlocked `IWalletNft` (auto-taking from Kiosk if placed).
   */
  async burnNft(
    user: AuthUser,
    nftRef: string,
    gasProofCtx?: VaultGasProofContext
  ) {
    const vault = await this.resolveUserVault(user);
    const nft = await getPlatformNftByIdOrName(nftRef, vault.identityId);
    if (!nft) {
      throw new Error(`NFT "${nftRef}" was not found in your portfolio.`);
    }
    assertNftOwnership(nft, vault.identityId, user);
    if (nft.custody_state === 'KIOSK_LOCKED') {
      throw new Error(`NFT "${nft.name}" is locked in Kiosk and cannot be burned.`);
    }
    if (nft.custody_state === 'LISTED' || nft.custody_state === 'EXCLUSIVE_LISTED') {
      throw new Error(`NFT "${nft.name}" is currently listed. Delist it before burning.`);
    }
    if (nft.custody_state === 'BURNED') {
      throw new Error(`NFT "${nft.name}" is already burned.`);
    }

    const coll = nft.collection_id ? await getNftCollectionByIdOrName(nft.collection_id) : null;
    const moveCfg = coll ? resolveCollectionMoveConfig(coll) : null;
    const pkgId = moveCfg?.packageId || (await this.resolveProtocolConfig()).packageId;
    const modName = moveCfg?.moduleName || 'collection';

    const tx = new Transaction();
    let nftArg: any;
    if (nft.custody_state === 'KIOSK_PLACED') {
      const kiosk =
        (nft.kiosk_id ? await getUserKioskByKioskIdFromDb(nft.kiosk_id) : null) ||
        (await getUserKioskFromDb(vault.identityId));
      if (!kiosk) throw new Error('Could not resolve KioskOwnerCap for placed NFT.');
      [nftArg] = tx.moveCall({
        target: '0x2::kiosk::take',
        typeArguments: [nft.nft_type],
        arguments: [
          tx.object(kiosk.kiosk_id),
          tx.object(kiosk.kiosk_cap_id),
          tx.pure.id(nft.nft_id),
        ],
      });
    } else {
      const extracted = await this.extractVaultOwnedNftForTx(tx, {
        vault,
        nftId: nft.nft_id,
        nftName: nft.name,
        nftType: nft.nft_type,
        mode: 'extract',
        recipientAddress: vault.identityId,
        resumePayload: { method: 'burnNft', input: { nftRef } },
        objectProof: gasProofCtx?.objectProof,
      });
      if (extracted.status === 'REQUIRES_CLIENT_ZK_PROOF') {
        return extracted;
      }
      if (extracted.status !== 'ok') {
        throw new Error('Unexpected vault object transfer mode while burning NFT.');
      }
      nftArg = extracted.nftArg;
    }

    tx.moveCall({
      target: `${pkgId}::${modName}::burn_nft`,
      arguments: [nftArg],
    });
    attachIWalletTraceLink(tx, vault.identityId, 'nft', 'burn_nft', nft.name);

    const execRes = await this.executeWithVaultGasShare(user, tx, {
      vault,
      action: 'burn_nft',
      resumePayload: { method: 'burnNft', input: { nftRef } },
      gasProofCtx,
    });
    if (execRes.status === 'REQUIRES_CLIENT_ZK_PROOF') {
      return execRes;
    }
    const updated = await updatePlatformNftInDb(nft.nft_id, {
      kiosk_id: null,
      custody_state: 'BURNED',
      listed_price_mist: null,
      last_tx_digest: execRes.digest,
    });

    await Promise.all([
      recordVaultTransaction({
        txDigest: execRes.digest,
        identityId: vault.identityId,
        userAddress: user.address || null,
        userGmail: user.gmail || null,
        protocol: 'nft',
        action: 'burn_nft',
        category: 'nft',
        direction: 'SELF',
        summary: `Permanently burned NFT "${nft.name}"`,
        metadata: { nftId: nft.nft_id },
      }),
      recordNftMarketplaceActivity({
        eventKind: 'BURN',
        nftId: nft.nft_id,
        collectionId: nft.collection_id,
        actorIdentityId: vault.identityId,
        summary: `Burned "${nft.name}"`,
        txDigest: execRes.digest,
      }),
    ]);

    return {
      status: 'burned',
      nft: updated || nft,
      digest: execRes.digest,
      suiscanUrl: `${getSuiscanBaseUrl()}/tx/${execRes.digest}`,
    };
  }

  /**
   * Composable PTB fragment appender for the cross-agent Atomic PTB Assembler (`ptb-assembler.ts`).
   * Appends heterogeneous NFT Move calls (`nft_mint`, `nft_transfer`, `nft_burn`, `nft_list_kiosk`)
   * onto ANY shared `Transaction` (up to 1,024 Sui Move commands in one atomic execution) and
   * returns an `onConfirmed` callback to persist DB state once the unified PTB settles on-chain.
   */
  async appendComposableNftLegToTx(
    tx: Transaction,
    user: AuthUser,
    leg:
      | {
          kind: 'nft_mint';
          collectionRef: string;
          name?: string;
          description?: string;
          tier?: string;
          quantity?: number;
          recipientAddress?: string;
          imageUrl?: string;
          projectUrl?: string;
          lockInKiosk?: boolean;
          paymentCoin?: any;
        }
      | {
          kind: 'nft_transfer';
          nftRef: string;
          recipientAddress: string;
          recipientLabel?: string;
          objectProof?: ClientProofSubmission;
        }
      | {
          kind: 'nft_burn';
          nftRef: string;
          objectProof?: ClientProofSubmission;
        }
      | {
          kind: 'nft_list_kiosk';
          nftRef: string;
          priceSui: number;
          objectProof?: ClientProofSubmission;
        }
  ): Promise<{
    summary: string;
    identityId: string;
    onConfirmed: (
      digest: string,
      createdObjects: Array<{ objectId: string; objectType: string }>
    ) => Promise<void>;
  }> {
    const vault = await this.resolveUserVault(user);

    if (leg.kind === 'nft_mint') {
      const coll = await getNftCollectionByIdOrName(leg.collectionRef, vault.identityId);
      if (!coll) {
        throw new Error(`NFT collection "${leg.collectionRef}" was not found.`);
      }
      const qty = Math.max(1, Math.min(MAX_BATCH_MINT, Math.floor(Number(leg.quantity || 1))));
      if (coll.max_supply > 0 && coll.minted_count + qty > coll.max_supply) {
        throw new Error(
          `Collection "${coll.name}" only has ${Math.max(0, coll.max_supply - coll.minted_count)} remaining.`
        );
      }
      const moveCfg = resolveCollectionMoveConfig(coll);
      const isCreator =
        coll.creator_identity_id.toLowerCase() === vault.identityId.toLowerCase() ||
        Boolean(user.address && coll.creator_address.toLowerCase() === user.address.toLowerCase());
      const hasWebsiteField = isSchemaVersionAtLeast(moveCfg.schemaVersion, 2, 4);
      const isModernSchema = isSchemaVersionAtLeast(moveCfg.schemaVersion, 2, 1);
      const targetRecipient = leg.recipientAddress?.trim() || vault.identityId;
      const shouldLock = Boolean(moveCfg.transferable && !leg.recipientAddress && leg.lockInKiosk);
      const kiosk = shouldLock ? (await this.ensureUserKiosk(user)).kiosk : null;
      const projUrl = resolveDefaultNftProjectUrl(
        leg.projectUrl || coll.contract_manifest_json?.projectUrl
      );
      const baseName = (leg.name || coll.name).trim();
      const desc = (leg.description || coll.description || `${coll.name} NFT`).trim();
      const tier = (leg.tier || 'Standard').trim();
      const artSpec = (coll.contract_manifest_json?.artworkSpec || {}) as Record<string, any>;
      const mintPriceMist = BigInt(coll.mint_price_mist || '0');

      if (
        moveCfg.deploymentMode === 'dedicated_contract' &&
        coll.publisher_id &&
        coll.contract_manifest_json?.displayV2Registered === false &&
        hasWebsiteField
      ) {
        tx.moveCall({
          target: `${moveCfg.packageId}::${moveCfg.moduleName}::setup_display_v2`,
          arguments: [tx.object('0xd'), tx.object(coll.publisher_id)],
        });
      }

      const mintedNames: string[] = [];
      const mintedUrls: string[] = [];
      for (let i = 0; i < qty; i += 1) {
        const editionNum = coll.minted_count + i + 1;
        const itemName = qty === 1 ? baseName : `${baseName} #${editionNum}`;
        const editionUrl =
          leg.imageUrl?.trim() ||
          (artSpec.dicebearStyle
            ? buildDiceBearUrl({
                style: artSpec.dicebearStyle,
                seed: `${artSpec.dicebearSeedPrefix || coll.name}-ed-${editionNum}`,
                backgroundColor: artSpec.dicebearBackground,
                format: artSpec.dicebearFormat === 'png' ? 'png' : 'svg',
                animated: artSpec.dicebearAnimated !== false,
              })
            : coll.image_url);
        const mediaMeta = detectNftMediaMeta(editionUrl, artSpec.dicebearAnimated);
        mintedNames.push(itemName);
        mintedUrls.push(editionUrl);

        const urlArg = encodeMoveUrlArg(tx, editionUrl, moveCfg.schemaVersion);
        const websiteArgs = hasWebsiteField
          ? [encodeMoveUrlArg(tx, projUrl, moveCfg.schemaVersion)]
          : [];

        if (!moveCfg.transferable && moveCfg.deploymentMode === 'dedicated_contract') {
          if (isCreator) {
            tx.moveCall({
              target: `${moveCfg.packageId}::${moveCfg.moduleName}::mint_soulbound_to`,
              arguments: [
                tx.object(coll.collection_id),
                tx.object(coll.admin_cap_id),
                tx.pure.address(targetRecipient),
                tx.pure.string(itemName),
                tx.pure.string(desc),
                urlArg,
                ...websiteArgs,
                tx.pure.string(tier),
                tx.pure.string(mediaMeta.mediaType),
                tx.pure.bool(mediaMeta.animated),
                tx.pure.string(mediaMeta.animationUrl),
                tx.pure.vector('string', []),
                tx.pure.vector('string', []),
              ],
            });
          } else {
            const payCoin =
              mintPriceMist > 0n && leg.paymentCoin
                ? tx.splitCoins(leg.paymentCoin, [tx.pure.u64(mintPriceMist)])[0]
                : tx.moveCall({
                    target: '0x2::coin::zero',
                    typeArguments: [SUI_COIN_TYPE],
                    arguments: [],
                  });
            tx.moveCall({
              target: `${moveCfg.packageId}::${moveCfg.moduleName}::mint_public_soulbound`,
              arguments: [
                tx.object(coll.collection_id),
                tx.pure.address(targetRecipient),
                tx.pure.string(itemName),
                tx.pure.string(desc),
                urlArg,
                ...websiteArgs,
                tx.pure.string(tier),
                tx.pure.string(mediaMeta.mediaType),
                tx.pure.bool(mediaMeta.animated),
                tx.pure.string(mediaMeta.animationUrl),
                tx.pure.vector('string', []),
                tx.pure.vector('string', []),
                payCoin,
              ],
            });
          }
          continue;
        }

        if (isCreator && shouldLock && kiosk) {
          tx.moveCall({
            target: `${moveCfg.packageId}::${moveCfg.moduleName}::mint_to_kiosk`,
            arguments: [
              tx.object(coll.collection_id),
              tx.object(coll.admin_cap_id),
              tx.object(kiosk.kiosk_id),
              tx.object(kiosk.kiosk_cap_id),
              tx.object(coll.transfer_policy_id),
              tx.pure.string(itemName),
              tx.pure.string(desc),
              urlArg,
              ...websiteArgs,
              tx.pure.string(tier),
              ...(isModernSchema
                ? [
                    tx.pure.string(mediaMeta.mediaType),
                    tx.pure.bool(mediaMeta.animated),
                    tx.pure.string(mediaMeta.animationUrl),
                  ]
                : []),
              tx.pure.vector('string', []),
              tx.pure.vector('string', []),
            ],
          });
        } else if (isCreator) {
          tx.moveCall({
            target: `${moveCfg.packageId}::${moveCfg.moduleName}::mint_to_address`,
            arguments: [
              tx.object(coll.collection_id),
              tx.object(coll.admin_cap_id),
              tx.pure.address(targetRecipient),
              tx.pure.string(itemName),
              tx.pure.string(desc),
              urlArg,
              ...websiteArgs,
              tx.pure.string(tier),
              ...(isModernSchema
                ? [
                    tx.pure.string(mediaMeta.mediaType),
                    tx.pure.bool(mediaMeta.animated),
                    tx.pure.string(mediaMeta.animationUrl),
                  ]
                : []),
              tx.pure.vector('string', []),
              tx.pure.vector('string', []),
            ],
          });
        } else {
          const payCoin =
            mintPriceMist > 0n && leg.paymentCoin
              ? tx.splitCoins(leg.paymentCoin, [tx.pure.u64(mintPriceMist)])[0]
              : tx.moveCall({
                  target: '0x2::coin::zero',
                  typeArguments: [SUI_COIN_TYPE],
                  arguments: [],
                });
          tx.moveCall({
            target: `${moveCfg.packageId}::${moveCfg.moduleName}::mint_public_to_address`,
            arguments: [
              tx.object(coll.collection_id),
              tx.pure.address(targetRecipient),
              tx.pure.string(itemName),
              tx.pure.string(desc),
              urlArg,
              ...websiteArgs,
              tx.pure.string(tier),
              ...(isModernSchema
                ? [
                    tx.pure.string(mediaMeta.mediaType),
                    tx.pure.bool(mediaMeta.animated),
                    tx.pure.string(mediaMeta.animationUrl),
                  ]
                : []),
              tx.pure.vector('string', []),
              tx.pure.vector('string', []),
              payCoin,
            ],
          });
        }
      }

      return {
        summary: `Mint ${qty > 1 ? `${qty}x ` : ''}"${baseName}" from ${coll.name}`,
        identityId: vault.identityId,
        onConfirmed: async (digest, createdObjects) => {
          const matchedCreated = createdObjects.filter((o) =>
            o.objectType.includes(`::${moveCfg.moduleName}::${moveCfg.structName}`)
          );
          await updateNftCollectionInDb(coll.collection_id, {
            minted_count: coll.minted_count + qty,
            ...(coll.contract_manifest_json?.displayV2Registered === false
              ? {
                  contract_manifest_json: {
                    ...(coll.contract_manifest_json || {}),
                    displayV2Registered: true,
                  },
                }
              : {}),
          });
          for (let i = 0; i < matchedCreated.length && i < qty; i += 1) {
            await upsertPlatformNftInDb({
              nftId: matchedCreated[i]!.objectId,
              collectionId: coll.collection_id,
              nftType: moveCfg.nftType,
              ownerIdentityId: targetRecipient,
              ownerAddress: leg.recipientAddress ? targetRecipient : vault.ownerAddress,
              ownerGmail: leg.recipientAddress ? null : vault.gmail,
              kioskId: kiosk?.kiosk_id || null,
              custodyState: kiosk ? 'KIOSK_LOCKED' : 'WALLET',
              name: mintedNames[i] || `${baseName} #${coll.minted_count + i + 1}`,
              description: desc,
              imageUrl: mintedUrls[i] || coll.image_url,
              projectUrl: projUrl,
              edition: coll.minted_count + i + 1,
              tier,
              attributes: {},
              accessories: [],
              metadataFrozen: !coll.mutable_metadata,
              templateKind: coll.template_kind,
              listedPriceMist: null,
              lastTxDigest: digest,
            });
          }
        },
      };
    }

    if (leg.kind === 'nft_transfer') {
      const nft = await this.resolveOwnedNftOrSyncExternal(leg.nftRef, vault, user);
      if (!nft) throw new Error(`NFT "${leg.nftRef}" was not found in your portfolio.`);
      assertNftOwnership(nft, vault.identityId, user);
      if (nft.custody_state === 'KIOSK_LOCKED' || nft.custody_state === 'LISTED' || nft.custody_state === 'BURNED') {
        throw new Error(`NFT "${nft.name}" (${nft.custody_state}) cannot be transferred directly.`);
      }
      const recipient = await this.resolveRecipientAddress(leg.recipientAddress);
      if (nft.custody_state === 'KIOSK_PLACED') {
        const kiosk =
          (nft.kiosk_id ? await getUserKioskByKioskIdFromDb(nft.kiosk_id) : null) ||
          (await getUserKioskFromDb(vault.identityId));
        if (!kiosk) throw new Error('Could not resolve KioskOwnerCap for placed NFT.');
        const [taken] = tx.moveCall({
          target: '0x2::kiosk::take',
          typeArguments: [nft.nft_type],
          arguments: [tx.object(kiosk.kiosk_id), tx.object(kiosk.kiosk_cap_id), tx.pure.id(nft.nft_id)],
        });
        tx.transferObjects([taken], tx.pure.address(recipient.address));
      } else {
        const extracted = await this.extractVaultOwnedNftForTx(tx, {
          vault,
          nftId: nft.nft_id,
          nftName: nft.name,
          nftType: nft.nft_type,
          mode: 'transfer',
          recipientAddress: recipient.address,
          resumePayload: { method: 'transferNft', input: { nftRef: leg.nftRef, recipientAddress: recipient.address } },
          objectProof: leg.objectProof,
        });
        if (extracted.status === 'REQUIRES_CLIENT_ZK_PROOF') {
          throw new Error('NFT_OBJECT_ZK_PROOF_REQUIRED');
        }
        if (extracted.status === 'ok') {
          tx.transferObjects([extracted.nftArg], tx.pure.address(recipient.address));
        }
      }
      return {
        summary: `Transfer NFT "${nft.name}" to ${leg.recipientLabel || recipient.label}`,
        identityId: vault.identityId,
        onConfirmed: async (digest) => {
          await updatePlatformNftInDb(nft.nft_id, {
            owner_identity_id: recipient.address,
            owner_address: recipient.address,
            owner_gmail: null,
            kiosk_id: null,
            custody_state: 'WALLET',
            last_tx_digest: digest,
          });
        },
      };
    }

    if (leg.kind === 'nft_burn') {
      const nft = await getPlatformNftByIdOrName(leg.nftRef, vault.identityId);
      if (!nft) throw new Error(`NFT "${leg.nftRef}" was not found in your portfolio.`);
      assertNftOwnership(nft, vault.identityId, user);
      if (nft.custody_state === 'KIOSK_LOCKED' || nft.custody_state === 'LISTED' || nft.custody_state === 'BURNED') {
        throw new Error(`NFT "${nft.name}" (${nft.custody_state}) cannot be burned.`);
      }
      const coll = nft.collection_id ? await getNftCollectionByIdOrName(nft.collection_id) : null;
      const moveCfg = coll ? resolveCollectionMoveConfig(coll) : null;
      const pkgId = moveCfg?.packageId || (await this.resolveProtocolConfig()).packageId;
      const modName = moveCfg?.moduleName || 'collection';

      let nftArg: any;
      if (nft.custody_state === 'KIOSK_PLACED') {
        const kiosk =
          (nft.kiosk_id ? await getUserKioskByKioskIdFromDb(nft.kiosk_id) : null) ||
          (await getUserKioskFromDb(vault.identityId));
        if (!kiosk) throw new Error('Could not resolve KioskOwnerCap for placed NFT.');
        [nftArg] = tx.moveCall({
          target: '0x2::kiosk::take',
          typeArguments: [nft.nft_type],
          arguments: [tx.object(kiosk.kiosk_id), tx.object(kiosk.kiosk_cap_id), tx.pure.id(nft.nft_id)],
        });
      } else {
        const extracted = await this.extractVaultOwnedNftForTx(tx, {
          vault,
          nftId: nft.nft_id,
          nftName: nft.name,
          nftType: nft.nft_type,
          mode: 'extract',
          recipientAddress: vault.identityId,
          resumePayload: { method: 'burnNft', input: { nftRef: leg.nftRef } },
          objectProof: leg.objectProof,
        });
        if (extracted.status === 'REQUIRES_CLIENT_ZK_PROOF') {
          throw new Error('NFT_OBJECT_ZK_PROOF_REQUIRED');
        }
        if (extracted.status !== 'ok') {
          throw new Error('Could not extract NFT from vault for burn.');
        }
        nftArg = extracted.nftArg;
      }
      tx.moveCall({
        target: `${pkgId}::${modName}::burn_nft`,
        arguments: [nftArg],
      });
      return {
        summary: `Burn NFT "${nft.name}"`,
        identityId: vault.identityId,
        onConfirmed: async (digest) => {
          await updatePlatformNftInDb(nft.nft_id, {
            kiosk_id: null,
            custody_state: 'BURNED',
            listed_price_mist: null,
            last_tx_digest: digest,
          });
        },
      };
    }

    // leg.kind === 'nft_list_kiosk'
    const nft = await this.resolveOwnedNftOrSyncExternal(leg.nftRef, vault, user);
    if (!nft) throw new Error(`NFT "${leg.nftRef}" was not found in your portfolio.`);
    assertNftOwnership(nft, vault.identityId, user);
    const priceMist = suiToMist(leg.priceSui);
    if (priceMist <= 0n) throw new Error('Listing price must be greater than 0 SUI.');
    const kiosk =
      (nft.kiosk_id ? await getUserKioskByKioskIdFromDb(nft.kiosk_id) : null) ||
      (await this.ensureUserKiosk(user)).kiosk;
    const coll = nft.collection_id ? await getNftCollectionByIdOrName(nft.collection_id) : null;

    if (nft.custody_state === 'WALLET') {
      const extracted = await this.extractVaultOwnedNftForTx(tx, {
        vault,
        nftId: nft.nft_id,
        nftName: nft.name,
        nftType: nft.nft_type,
        mode: 'extract',
        recipientAddress: vault.identityId,
        resumePayload: { method: 'listNftInKiosk', input: { nftRef: leg.nftRef, priceSui: leg.priceSui } },
        objectProof: leg.objectProof,
      });
      if (extracted.status === 'REQUIRES_CLIENT_ZK_PROOF') {
        throw new Error('NFT_OBJECT_ZK_PROOF_REQUIRED');
      }
      if (extracted.status !== 'ok') {
        throw new Error('Could not extract NFT from vault for Kiosk listing.');
      }
      if (coll?.transfer_policy_id && coll.lock_in_kiosk_default) {
        tx.moveCall({
          target: '0x2::kiosk::lock',
          typeArguments: [nft.nft_type],
          arguments: [
            tx.object(kiosk.kiosk_id),
            tx.object(kiosk.kiosk_cap_id),
            tx.object(coll.transfer_policy_id),
            extracted.nftArg,
          ],
        });
      } else {
        tx.moveCall({
          target: '0x2::kiosk::place',
          typeArguments: [nft.nft_type],
          arguments: [
            tx.object(kiosk.kiosk_id),
            tx.object(kiosk.kiosk_cap_id),
            extracted.nftArg,
          ],
        });
      }
    }

    tx.moveCall({
      target: '0x2::kiosk::list',
      typeArguments: [nft.nft_type],
      arguments: [
        tx.object(kiosk.kiosk_id),
        tx.object(kiosk.kiosk_cap_id),
        tx.pure.id(nft.nft_id),
        tx.pure.u64(priceMist),
      ],
    });

    return {
      summary: `List NFT "${nft.name}" in Kiosk for ${leg.priceSui} SUI`,
      identityId: vault.identityId,
      onConfirmed: async (digest) => {
        await updatePlatformNftInDb(nft.nft_id, {
          kiosk_id: kiosk.kiosk_id,
          custody_state: 'LISTED',
          listed_price_mist: priceMist.toString(),
          last_tx_digest: digest,
        });
      },
    };
  }
}

export const nftKioskServiceSingleton = new NftKioskService();
