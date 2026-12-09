import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getNftTemplateDescriptor,
  type CustomFieldMoveType,
  type NftCustomFieldSpec,
  type NftTemplateKind,
} from './nft-template-registry.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MOVE_RESERVED_KEYWORDS = new Set([
  'abort',
  'acquires',
  'as',
  'break',
  'const',
  'continue',
  'copy',
  'drop',
  'else',
  'entry',
  'enum',
  'false',
  'for',
  'friend',
  'fun',
  'has',
  'if',
  'invariant',
  'key',
  'let',
  'loop',
  'macro',
  'match',
  'module',
  'move',
  'mut',
  'native',
  'package',
  'phantom',
  'public',
  'return',
  'self',
  'Self',
  'spec',
  'store',
  'struct',
  'true',
  'type',
  'use',
  'while',
  'vector',
  'option',
  'string',
  'address',
  'bool',
  'u8',
  'u16',
  'u32',
  'u64',
  'u128',
  'u256',
]);

const CORE_NFT_FIELD_NAMES = new Set([
  'id',
  'collection_id',
  'collection_name',
  'token_id',
  'edition',
  'name',
  'description',
  'url',
  'website',
  'image_url',
  'project_url',
  'creator',
  'tier',
  'media_type',
  'animated',
  'animation_url',
  'attributes',
  'metadata_frozen',
]);

const RESERVED_STRUCT_NAMES = new Set([
  'Attribute',
  'NftCollection',
  'CollectionAdminCap',
  'AccessorySlot',
  'NftAccessory',
  'CollectionCreatedEvent',
  'CollectionUpdatedEvent',
  'NftMintedEvent',
  'NftMutatedEvent',
  'NftAccessoryEvent',
  'NftBurnedEvent',
  'RoyaltyDepositedEvent',
  'ProceedsWithdrawnEvent',
  'CustomDomainEvent',
  'Rule',
  'Config',
]);

const MAX_CUSTOM_FIELDS = 16;
const MAX_CONCURRENT_COMPILES = 2;
const COMPILE_TIMEOUT_MS = 45_000;
const COMPILE_CACHE_MAX_ENTRIES = 32;

/**
 * Collection launch configuration passed to the template compiler (e.g., to embed the canonical
 * literal `project_url` into Sui Display V2 while keeping a single canonical `Publisher` in the
 * main NFT module for full Suiscan & ecosystem NFT indexing compatibility).
 */
export interface NftLaunchInitConfig {
  creator: string;
  name: string;
  symbol: string;
  description: string;
  url?: string;
  /** @deprecated Prefer `url` (retained for backward compatibility). */
  imageUrl?: string;
  projectUrl?: string;
  maxSupply: number | bigint;
  mintPriceMist: number | bigint | string;
  royaltyBps: number;
  lockInKioskDefault: boolean;
  mutableMetadata: boolean;
  mintPaused?: boolean;
}

export const NFT_LAUNCH_MODULE_NAME = 'iw_launch';

export const DEFAULT_NFT_WEBSITE_URL = 'https://iwalletfi.vercel.app/';

/**
 * Normalizes a user/organization-supplied public website URL (accepting either full `https://...`
 * URLs or bare public domains like `acme.xyz` / `dao.example.org/drop`), while strictly rejecting
 * local/loopback hosts, invalid protocols (`javascript:`, `data:`), and the legacy `iwallet.sui` placeholder.
 */
export function normalizePublicProjectUrl(raw?: string | null): string | null {
  let clean = String(raw || '').trim();
  if (!clean || clean.length > 300) return null;
  if (/^(?:javascript|data|vbscript|file|blob):/i.test(clean)) return null;
  if (!/^https?:\/\//i.test(clean)) {
    // Accept bare public domain / path like "acme.xyz" or "mydao.org/pass"
    if (/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+(?::\d{2,5})?(?:\/[^\s]*)?$/i.test(clean)) {
      clean = `https://${clean}`;
    } else {
      return null;
    }
  }
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host === 'iwallet.sui' ||
      host.endsWith('.local') ||
      !host.includes('.')
    ) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function resolveDefaultNftProjectUrl(override?: string | null): string {
  return (
    normalizePublicProjectUrl(override) ||
    normalizePublicProjectUrl(process.env.PUBLIC_APP_URL) ||
    normalizePublicProjectUrl(process.env.FRONTEND_URL) ||
    DEFAULT_NFT_WEBSITE_URL
  );
}

export interface NftTemplateCompileRequest {
  name: string;
  symbol?: string;
  templateKind?: NftTemplateKind;
  moduleName?: string;
  structName?: string;
  transferable?: boolean;
  projectUrl?: string;
  customFields?: NftCustomFieldSpec[];
  customEvents?: string[];
  templateConfig?: Record<string, unknown>;
  /** Optional launch metadata (used for literal Display V2 project_url and validation). */
  launchConfig?: NftLaunchInitConfig;
}

export interface RenderedNftContract {
  templateKind: NftTemplateKind;
  packageName: string;
  moduleName: string;
  otwName: string;
  structName: string;
  transferable: boolean;
  customFields: NftCustomFieldSpec[];
  moveToml: string;
  mainMoveSource: string;
  accessoryModuleSource: string;
  royaltyRuleSource: string | null;
  /** Always null in v2.5+: Kiosk lock enforcement uses Mysten's canonical `@mysten/kiosk` `kiosk_lock_rule`. */
  kioskLockRuleSource: string | null;
  launchModuleSource: string | null;
  sourceSha256: string;
  manifest: NftContractManifest;
}

export interface NftContractManifest {
  schemaVersion: '2.7';
  templateKind: NftTemplateKind;
  packageName: string;
  moduleName: string;
  structName: string;
  transferable: boolean;
  displayV2Fields: string[];
  customFields: NftCustomFieldSpec[];
  supportedActions: string[];
  emittedEvents: string[];
  sourceSha256: string;
  /** True when post-publish bootstrap creates Display V2 + TransferPolicy rules + NftCollection. */
  initLaunch?: boolean;
  /** True when the Move module provides Move-native `mint_to_kiosk` and `mint_to_address` helpers. */
  supportsMoveNativeMint?: boolean;
}

export interface CompiledNftContract extends RenderedNftContract {
  modules: string[];
  dependencies: string[];
  compileDurationMs: number;
  cacheHit: boolean;
}

/**
 * Converts any UTF-8 string into an injection-immune Move 2024 hex byte literal expression:
 *   `"hello \"world\""` -> `string::utf8(x"68656c6c6f2022776f726c6422")`
 * Eliminates 100% of Move string-literal quote, escape, and newline injection attacks.
 */
export function toMoveHexStringExpr(value: string): string {
  const hex = Buffer.from(String(value ?? ''), 'utf8').toString('hex');
  return `string::utf8(x"${hex}")`;
}

export function sanitizeMoveModuleName(raw: string, fallbackPrefix = 'nft_coll'): string {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+/, '')
    .replace(/_+$/, '')
    .slice(0, 32);
  let candidate = cleaned || fallbackPrefix;
  if (!/^[a-z]/.test(candidate)) {
    candidate = `c_${candidate}`.slice(0, 34);
  }
  if (
    MOVE_RESERVED_KEYWORDS.has(candidate) ||
    candidate === 'accessory' ||
    candidate === 'royalty_rule' ||
    candidate === 'kiosk_lock_rule'
  ) {
    candidate = `${candidate}_nft`.slice(0, 36);
  }
  return candidate;
}

export function assertValidMoveModuleName(name: string): string {
  const trimmed = String(name || '').trim();
  if (!/^[a-z][a-z0-9_]{1,36}$/.test(trimmed)) {
    throw new Error(
      `INVALID_MOVE_IDENTIFIER: moduleName "${trimmed}" must match ^[a-z][a-z0-9_]{1,36}$.`
    );
  }
  if (
    MOVE_RESERVED_KEYWORDS.has(trimmed) ||
    trimmed === 'accessory' ||
    trimmed === 'royalty_rule' ||
    trimmed === 'kiosk_lock_rule'
  ) {
    throw new Error(
      `INVALID_MOVE_IDENTIFIER: moduleName "${trimmed}" is a reserved Move keyword or rule module name.`
    );
  }
  return trimmed;
}

export function sanitizeMoveStructName(raw: string, fallbackSuffix = 'Nft'): string {
  const tokens = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  let pascal = tokens
    .map((t) => t.charAt(0).toUpperCase() + t.slice(1).toLowerCase())
    .join('')
    .slice(0, 28);
  if (!pascal || !/^[A-Z]/.test(pascal)) {
    pascal = `IWallet${fallbackSuffix}`;
  }
  if (!/nft/i.test(pascal)) {
    pascal = `${pascal.slice(0, 28)}Nft`;
  }
  if (RESERVED_STRUCT_NAMES.has(pascal)) {
    pascal = `${pascal}${fallbackSuffix}`.slice(0, 34);
  }
  return pascal;
}

export function assertValidMoveStructName(name: string, otwName: string): string {
  const trimmed = String(name || '').trim();
  if (!/^[A-Z][A-Za-z0-9]{1,36}$/.test(trimmed)) {
    throw new Error(
      `INVALID_MOVE_IDENTIFIER: structName "${trimmed}" must be PascalCase matching ^[A-Z][A-Za-z0-9]{1,36}$.`
    );
  }
  if (
    trimmed === otwName ||
    RESERVED_STRUCT_NAMES.has(trimmed) ||
    MOVE_RESERVED_KEYWORDS.has(trimmed.toLowerCase())
  ) {
    throw new Error(
      `INVALID_MOVE_IDENTIFIER: structName "${trimmed}" collides with OTW or reserved Move struct.`
    );
  }
  return trimmed;
}

export function validateCustomFields(fields: NftCustomFieldSpec[] | undefined): NftCustomFieldSpec[] {
  if (!Array.isArray(fields) || fields.length === 0) return [];
  if (fields.length > MAX_CUSTOM_FIELDS) {
    throw new Error(
      `INVALID_MOVE_IDENTIFIER: At most ${MAX_CUSTOM_FIELDS} custom fields are allowed per NFT contract.`
    );
  }
  const seen = new Set<string>();
  const validTypes = new Set<CustomFieldMoveType>(['string', 'u64', 'bool', 'address']);
  const out: NftCustomFieldSpec[] = [];

  for (const raw of fields) {
    const fname = String(raw?.name || '').trim();
    if (!/^[a-z][a-z0-9_]{1,30}$/.test(fname)) {
      throw new Error(
        `INVALID_MOVE_IDENTIFIER: Custom field name "${fname}" must match ^[a-z][a-z0-9_]{1,30}$.`
      );
    }
    if (
      MOVE_RESERVED_KEYWORDS.has(fname) ||
      CORE_NFT_FIELD_NAMES.has(fname) ||
      seen.has(fname)
    ) {
      throw new Error(
        `INVALID_MOVE_IDENTIFIER: Custom field "${fname}" is reserved or duplicated.`
      );
    }
    const ftype = String(raw?.type || 'string').trim().toLowerCase() as CustomFieldMoveType;
    if (!validTypes.has(ftype)) {
      throw new Error(
        `INVALID_MOVE_IDENTIFIER: Custom field "${fname}" has unsupported Move type "${ftype}". Use string, u64, bool, or address.`
      );
    }
    seen.add(fname);
    out.push({
      name: fname,
      type: ftype,
      label: String(raw.label || fname).trim().slice(0, 48),
      defaultValue: raw.defaultValue,
      mutable: raw.mutable !== false,
      includeInDisplay: raw.includeInDisplay !== false,
    });
  }
  return out;
}

function moveTypeForField(t: CustomFieldMoveType): string {
  switch (t) {
    case 'string':
      return 'String';
    case 'u64':
      return 'u64';
    case 'bool':
      return 'bool';
    case 'address':
      return 'address';
  }
}

function moveDefaultExprForField(f: NftCustomFieldSpec): string {
  switch (f.type) {
    case 'string':
      return toMoveHexStringExpr(String(f.defaultValue ?? ''));
    case 'u64': {
      const n = Math.max(0, Math.floor(Number(f.defaultValue ?? 0)));
      return `${Number.isFinite(n) ? n : 0}u64`;
    }
    case 'bool':
      return f.defaultValue === true || f.defaultValue === 'true' ? 'true' : 'false';
    case 'address': {
      const raw = String(f.defaultValue ?? '@0x0').trim();
      const hex = raw.replace(/^@/, '').replace(/^0x/i, '');
      return /^[0-9a-fA-F]{1,64}$/.test(hex) ? `@0x${hex.toLowerCase()}` : '@0x0';
    }
  }
}

function buildArchetypeMethods(
  templateKind: NftTemplateKind,
  structName: string,
  customFields: NftCustomFieldSpec[]
): { events: string; methods: string; extraErrors: string } {
  if (templateKind === 'event_ticket') {
    return {
      extraErrors: `const EAlreadyCheckedIn: u64 = 30;\nconst EAlreadyRedeemed: u64 = 31;`,
      events: `
public struct TicketCheckedInEvent has copy, drop {
    nft_id: ID,
    collection_id: ID,
    checked_in_at_ms: u64,
}

public struct TicketRedeemedEvent has copy, drop {
    nft_id: ID,
    collection_id: ID,
    redeemed_at_ms: u64,
}

public struct SeatUpdatedEvent has copy, drop {
    nft_id: ID,
    seat_section: String,
    seat_number: String,
}`,
      methods: `
public fun check_in_ticket(
    nft: &mut ${structName},
    collection: &NftCollection,
    cap: &CollectionAdminCap,
    timestamp_ms: u64,
) {
    assert!(cap.collection_id == object::id(collection), ENotCollectionAdmin);
    assert!(nft.collection_id == object::id(collection), ECollectionMismatch);
    assert!(!nft.checked_in, EAlreadyCheckedIn);
    nft.checked_in = true;
    event::emit(TicketCheckedInEvent {
        nft_id: object::id(nft),
        collection_id: nft.collection_id,
        checked_in_at_ms: timestamp_ms,
    });
}

public fun redeem_ticket(
    nft: &mut ${structName},
    collection: &NftCollection,
    cap: &CollectionAdminCap,
    timestamp_ms: u64,
) {
    assert!(cap.collection_id == object::id(collection), ENotCollectionAdmin);
    assert!(nft.collection_id == object::id(collection), ECollectionMismatch);
    assert!(nft.redeemed_at_ms == 0, EAlreadyRedeemed);
    nft.checked_in = true;
    nft.redeemed_at_ms = timestamp_ms;
    event::emit(TicketRedeemedEvent {
        nft_id: object::id(nft),
        collection_id: nft.collection_id,
        redeemed_at_ms: timestamp_ms,
    });
}

public fun update_seat(
    nft: &mut ${structName},
    collection: &NftCollection,
    cap: &CollectionAdminCap,
    seat_section: String,
    seat_number: String,
) {
    assert!(cap.collection_id == object::id(collection), ENotCollectionAdmin);
    assert!(nft.collection_id == object::id(collection), ECollectionMismatch);
    nft.seat_section = seat_section;
    nft.seat_number = seat_number;
    event::emit(SeatUpdatedEvent {
        nft_id: object::id(nft),
        seat_section: nft.seat_section,
        seat_number: nft.seat_number,
    });
}`,
    };
  }

  if (templateKind === 'membership_pass') {
    return {
      extraErrors: '',
      events: `
public struct PassRenewedEvent has copy, drop {
    nft_id: ID,
    expires_at_ms: u64,
}

public struct PassUpgradedEvent has copy, drop {
    nft_id: ID,
    membership_tier: String,
    perks: String,
}

public struct PointsAwardedEvent has copy, drop {
    nft_id: ID,
    points_added: u64,
    total_points: u64,
}

public struct PassStatusChangedEvent has copy, drop {
    nft_id: ID,
    active: bool,
}`,
      methods: `
public fun renew_pass(
    nft: &mut ${structName},
    collection: &NftCollection,
    cap: &CollectionAdminCap,
    new_expires_at_ms: u64,
) {
    assert!(cap.collection_id == object::id(collection), ENotCollectionAdmin);
    assert!(nft.collection_id == object::id(collection), ECollectionMismatch);
    nft.expires_at_ms = new_expires_at_ms;
    nft.active = true;
    event::emit(PassRenewedEvent {
        nft_id: object::id(nft),
        expires_at_ms: new_expires_at_ms,
    });
}

public fun upgrade_tier(
    nft: &mut ${structName},
    collection: &NftCollection,
    cap: &CollectionAdminCap,
    new_tier: String,
    new_perks: String,
) {
    assert!(cap.collection_id == object::id(collection), ENotCollectionAdmin);
    assert!(nft.collection_id == object::id(collection), ECollectionMismatch);
    nft.membership_tier = new_tier;
    nft.tier = nft.membership_tier;
    nft.perks = new_perks;
    event::emit(PassUpgradedEvent {
        nft_id: object::id(nft),
        membership_tier: nft.membership_tier,
        perks: nft.perks,
    });
}

public fun award_points(
    nft: &mut ${structName},
    collection: &NftCollection,
    cap: &CollectionAdminCap,
    points_delta: u64,
) {
    assert!(cap.collection_id == object::id(collection), ENotCollectionAdmin);
    assert!(nft.collection_id == object::id(collection), ECollectionMismatch);
    nft.points = nft.points + points_delta;
    event::emit(PointsAwardedEvent {
        nft_id: object::id(nft),
        points_added: points_delta,
        total_points: nft.points,
    });
}

public fun set_pass_active(
    nft: &mut ${structName},
    collection: &NftCollection,
    cap: &CollectionAdminCap,
    active: bool,
) {
    assert!(cap.collection_id == object::id(collection), ENotCollectionAdmin);
    assert!(nft.collection_id == object::id(collection), ECollectionMismatch);
    nft.active = active;
    event::emit(PassStatusChangedEvent {
        nft_id: object::id(nft),
        active,
    });
}`,
    };
  }

  if (templateKind === 'gaming_asset') {
    return {
      extraErrors: '',
      events: `
public struct AssetLeveledUpEvent has copy, drop {
    nft_id: ID,
    new_level: u64,
    new_power: u64,
}

public struct XpGrantedEvent has copy, drop {
    nft_id: ID,
    xp_added: u64,
    total_xp: u64,
}

public struct StatsUpdatedEvent has copy, drop {
    nft_id: ID,
    power: u64,
    rarity: String,
    class_name: String,
}`,
      methods: `
public fun level_up(
    nft: &mut ${structName},
    collection: &NftCollection,
    levels_gained: u64,
    power_gain: u64,
) {
    assert!(nft.collection_id == object::id(collection), ECollectionMismatch);
    assert!(!nft.metadata_frozen && collection.mutable_metadata, EMetadataImmutable);
    nft.level = nft.level + levels_gained;
    nft.power = nft.power + power_gain;
    event::emit(AssetLeveledUpEvent {
        nft_id: object::id(nft),
        new_level: nft.level,
        new_power: nft.power,
    });
}

public fun grant_xp(
    nft: &mut ${structName},
    collection: &NftCollection,
    xp_amount: u64,
) {
    assert!(nft.collection_id == object::id(collection), ECollectionMismatch);
    assert!(!nft.metadata_frozen && collection.mutable_metadata, EMetadataImmutable);
    nft.xp = nft.xp + xp_amount;
    event::emit(XpGrantedEvent {
        nft_id: object::id(nft),
        xp_added: xp_amount,
        total_xp: nft.xp,
    });
}

public fun update_combat_stats(
    nft: &mut ${structName},
    collection: &NftCollection,
    power: u64,
    rarity: String,
    class_name: String,
) {
    assert!(nft.collection_id == object::id(collection), ECollectionMismatch);
    assert!(!nft.metadata_frozen && collection.mutable_metadata, EMetadataImmutable);
    nft.power = power;
    nft.rarity = rarity;
    nft.class_name = class_name;
    event::emit(StatsUpdatedEvent {
        nft_id: object::id(nft),
        power: nft.power,
        rarity: nft.rarity,
        class_name: nft.class_name,
    });
}`,
    };
  }

  if (templateKind === 'soulbound_badge') {
    return {
      extraErrors: '',
      events: `
public struct CredentialRevokedEvent has copy, drop {
    nft_id: ID,
    collection_id: ID,
    reason: String,
}`,
      methods: `
public fun revoke_credential(
    nft: &mut ${structName},
    collection: &NftCollection,
    cap: &CollectionAdminCap,
    reason: String,
) {
    assert!(cap.collection_id == object::id(collection), ENotCollectionAdmin);
    assert!(nft.collection_id == object::id(collection), ECollectionMismatch);
    nft.revoked = true;
    nft.issuer_note = reason;
    event::emit(CredentialRevokedEvent {
        nft_id: object::id(nft),
        collection_id: nft.collection_id,
        reason: nft.issuer_note,
    });
}`,
    };
  }

  // Custom or Collectible: generate typed field setters for mutable custom fields!
  const setters = customFields
    .filter((f) => f.mutable !== false)
    .map(
      (f) => `
public fun set_field_${f.name}(
    nft: &mut ${structName},
    collection: &NftCollection,
    value: ${moveTypeForField(f.type)},
) {
    assert!(nft.collection_id == object::id(collection), ECollectionMismatch);
    assert!(!nft.metadata_frozen && collection.mutable_metadata, EMetadataImmutable);
    nft.${f.name} = value;
}`
    )
    .join('\n');

  return {
    extraErrors: '',
    events: '',
    methods: setters,
  };
}

/**
 * Pure deterministic Move 2024 source renderer for ALL 6 NFT archetypes + custom schemas.
 * Generates Sui 1.85 Display V2 (`0xd`), per-type TransferPolicy<T> (when transferable),
 * royalty_rule, kiosk_lock_rule, and injection-safe hex byte literals.
 */
export function renderNftContractFromTemplate(
  req: NftTemplateCompileRequest
): RenderedNftContract {
  const descriptor = getNftTemplateDescriptor(req.templateKind || 'collectible_pfp');
  const templateKind = descriptor.kind;

  const moduleName = req.moduleName
    ? assertValidMoveModuleName(req.moduleName)
    : sanitizeMoveModuleName(req.symbol || req.name || templateKind);
  const packageName = moduleName;
  const otwName = moduleName.toUpperCase();

  const structName = req.structName
    ? assertValidMoveStructName(req.structName, otwName)
    : sanitizeMoveStructName(
        req.name || descriptor.defaultStructSuffix,
        descriptor.defaultStructSuffix
      );
  assertValidMoveStructName(structName, otwName);

  const transferable =
    templateKind === 'soulbound_badge'
      ? false
      : req.transferable !== undefined
        ? Boolean(req.transferable)
        : descriptor.defaultTransferable;

  // Merge template built-in fields + optional user custom fields (deduped)
  const mergedFieldsRaw: NftCustomFieldSpec[] = [
    ...descriptor.builtInFields.map((f) => {
      const override = req.templateConfig?.[f.name];
      return override !== undefined ? { ...f, defaultValue: override as any } : { ...f };
    }),
    ...(req.customFields || []).filter(
      (cf) => !descriptor.builtInFields.some((bf) => bf.name === cf.name)
    ),
  ];
  const customFields = validateCustomFields(mergedFieldsRaw);

  const structAbilities = transferable ? 'has key, store' : 'has key';
  const extraStructFieldDecls = customFields
    .map((f) => `    ${f.name}: ${moveTypeForField(f.type)},`)
    .join('\n');
  const extraStructFieldInits = customFields
    .map((f) => `        ${f.name}: ${moveDefaultExprForField(f)},`)
    .join('\n');
  const extraStructFieldUnpacks = customFields
    .map((f) => `        ${f.name}: _,`)
    .join('\n');

  const literalProjectUrl = resolveDefaultNftProjectUrl(
    req.projectUrl || req.launchConfig?.projectUrl
  );
  const literalCollectionName = (req.name || req.launchConfig?.name || structName).trim() || structName;
  const literalCollectionDescription =
    (req.launchConfig?.description || '').trim() || `${literalCollectionName} on iWallet`;
  // Strictly clean standard Sui Mainnet Object Display V2 fields (empirically verified 100%
  // indexed on Suiscan /nfts/collections & /nfts/new-nfts): Display key `image_url` resolves
  // `{url}` from Sui's official `create-nft` `url: sui::url::Url` struct field.
  const displayLines: string[] = [
    `    display_registry::set(&mut disp, &cap, ${toMoveHexStringExpr('name')}, ${toMoveHexStringExpr('{name}')});`,
    `    display_registry::set(&mut disp, &cap, ${toMoveHexStringExpr('description')}, ${toMoveHexStringExpr('{description}')});`,
    `    display_registry::set(&mut disp, &cap, ${toMoveHexStringExpr('image_url')}, ${toMoveHexStringExpr('{url}')});`,
    `    display_registry::set(&mut disp, &cap, ${toMoveHexStringExpr('collection')}, ${toMoveHexStringExpr(literalCollectionName)});`,
    `    display_registry::set(&mut disp, &cap, ${toMoveHexStringExpr('collection_description')}, ${toMoveHexStringExpr(literalCollectionDescription)});`,
    `    display_registry::set(&mut disp, &cap, ${toMoveHexStringExpr('creator')}, ${toMoveHexStringExpr('{creator}')});`,
    `    display_registry::set(&mut disp, &cap, ${toMoveHexStringExpr('link')}, ${toMoveHexStringExpr('{website}')});`,
    `    display_registry::set(&mut disp, &cap, ${toMoveHexStringExpr('project_url')}, ${toMoveHexStringExpr(literalProjectUrl)});`,
  ];
  const displayFieldNames = [
    'name',
    'description',
    'image_url',
    'collection',
    'collection_description',
    'creator',
    'link',
    'project_url',
  ];

  const archetypeExtra = buildArchetypeMethods(templateKind, structName, customFields);

  const policyImport = transferable
    ? `use sui::kiosk::{Self, Kiosk, KioskOwnerCap};\nuse sui::transfer_policy::{Self, TransferPolicy};\n`
    : '';
  if (req.launchConfig && moduleName === NFT_LAUNCH_MODULE_NAME) {
    throw new Error(
      `INVALID_MOVE_IDENTIFIER: module name "${moduleName}" is reserved.`
    );
  }
  const policyInit = transferable
    ? `    let (policy, policy_cap) = transfer_policy::new<${structName}>(&publisher, ctx);
    transfer::public_share_object(policy);
    transfer::public_transfer(policy_cap, ctx.sender());`
    : '';
  // Always claim ONE single canonical Publisher in the main NFT module (and create TransferPolicy
  // directly with that same Publisher). Never emit a secondary/burned Publisher in a helper module,
  // matching standard Sui Move 2024 NFT packages indexed cleanly by Suiscan and Sui wallets.
  const mainInitBlock = `fun init(otw: ${otwName}, ctx: &mut TxContext) {
    let publisher = package::claim(otw, ctx);
${policyInit}
    transfer::public_transfer(publisher, ctx.sender());
}`;

  const transferableNativeMintHelpers = transferable
    ? `
/// Move-native creator mint that locks the NFT directly into a Sui Kiosk inside the module call.
public fun mint_to_kiosk(
    collection: &mut NftCollection,
    cap: &CollectionAdminCap,
    kiosk: &mut Kiosk,
    kiosk_cap: &KioskOwnerCap,
    policy: &TransferPolicy<${structName}>,
    name: String,
    description: String,
    url: vector<u8>,
    website: vector<u8>,
    tier: String,
    media_type: String,
    animated: bool,
    animation_url: String,
    attr_keys: vector<String>,
    attr_values: vector<String>,
    ctx: &mut TxContext,
) {
    assert!(cap.collection_id == object::id(collection), ENotCollectionAdmin);
    let nft = mint_internal(
        collection,
        name,
        description,
        url,
        website,
        tier,
        media_type,
        animated,
        animation_url,
        attr_keys,
        attr_values,
        ctx,
    );
    kiosk::lock(kiosk, kiosk_cap, policy, nft);
}

/// Move-native creator mint that transfers the NFT directly to \`recipient\` inside the module call.
public fun mint_to_address(
    collection: &mut NftCollection,
    cap: &CollectionAdminCap,
    recipient: address,
    name: String,
    description: String,
    url: vector<u8>,
    website: vector<u8>,
    tier: String,
    media_type: String,
    animated: bool,
    animation_url: String,
    attr_keys: vector<String>,
    attr_values: vector<String>,
    ctx: &mut TxContext,
) {
    assert!(cap.collection_id == object::id(collection), ENotCollectionAdmin);
    let nft = mint_internal(
        collection,
        name,
        description,
        url,
        website,
        tier,
        media_type,
        animated,
        animation_url,
        attr_keys,
        attr_values,
        ctx,
    );
    transfer::public_transfer(nft, recipient);
}

/// Move-native public mint for ANY user to mint from this collection and lock directly into their Sui Kiosk.
public fun mint_public_to_kiosk(
    collection: &mut NftCollection,
    kiosk: &mut Kiosk,
    kiosk_cap: &KioskOwnerCap,
    policy: &TransferPolicy<${structName}>,
    name: String,
    description: String,
    url: vector<u8>,
    website: vector<u8>,
    tier: String,
    media_type: String,
    animated: bool,
    animation_url: String,
    attr_keys: vector<String>,
    attr_values: vector<String>,
    payment: Coin<SUI>,
    ctx: &mut TxContext,
) {
    let nft = mint_public(
        collection,
        name,
        description,
        url,
        website,
        tier,
        media_type,
        animated,
        animation_url,
        attr_keys,
        attr_values,
        payment,
        ctx,
    );
    kiosk::lock(kiosk, kiosk_cap, policy, nft);
}

/// Move-native public mint for ANY user to mint from this collection directly to \`recipient\`.
public fun mint_public_to_address(
    collection: &mut NftCollection,
    recipient: address,
    name: String,
    description: String,
    url: vector<u8>,
    website: vector<u8>,
    tier: String,
    media_type: String,
    animated: bool,
    animation_url: String,
    attr_keys: vector<String>,
    attr_values: vector<String>,
    payment: Coin<SUI>,
    ctx: &mut TxContext,
) {
    let nft = mint_public(
        collection,
        name,
        description,
        url,
        website,
        tier,
        media_type,
        animated,
        animation_url,
        attr_keys,
        attr_values,
        payment,
        ctx,
    );
    transfer::public_transfer(nft, recipient);
}`
    : '';

  const soulboundMintHelper = !transferable
    ? `
/// Soulbound direct mint to recipient (omits \`store\`, so only this module can transfer on mint).
public fun mint_soulbound_to(
    collection: &mut NftCollection,
    cap: &CollectionAdminCap,
    recipient: address,
    name: String,
    description: String,
    url: vector<u8>,
    website: vector<u8>,
    tier: String,
    media_type: String,
    animated: bool,
    animation_url: String,
    attr_keys: vector<String>,
    attr_values: vector<String>,
    ctx: &mut TxContext,
) {
    assert!(cap.collection_id == object::id(collection), ENotCollectionAdmin);
    let mut nft = mint_internal(
        collection,
        name,
        description,
        url,
        website,
        tier,
        media_type,
        animated,
        animation_url,
        attr_keys,
        attr_values,
        ctx,
    );
    ${customFields.some((f) => f.name === 'recipient' && f.type === 'address') ? 'nft.recipient = recipient;' : ''}
    transfer::transfer(nft, recipient);
}

/// Public soulbound mint allowing ANY platform user to mint a customized soulbound credential.
public fun mint_public_soulbound(
    collection: &mut NftCollection,
    recipient: address,
    name: String,
    description: String,
    url: vector<u8>,
    website: vector<u8>,
    tier: String,
    media_type: String,
    animated: bool,
    animation_url: String,
    attr_keys: vector<String>,
    attr_values: vector<String>,
    payment: Coin<SUI>,
    ctx: &mut TxContext,
) {
    assert!(!collection.mint_paused, EMintPaused);
    assert!(payment.value() >= collection.mint_price_mist, EInsufficientPayment);
    let paid = payment.value();
    if (paid > 0) {
        balance::join(&mut collection.royalty_balance, coin::into_balance(payment));
    } else {
        payment.destroy_zero();
    };
    let mut nft = mint_internal(
        collection,
        name,
        description,
        url,
        website,
        tier,
        media_type,
        animated,
        animation_url,
        attr_keys,
        attr_values,
        ctx,
    );
    ${customFields.some((f) => f.name === 'recipient' && f.type === 'address') ? 'nft.recipient = recipient;' : ''}
    transfer::transfer(nft, recipient);
}`
    : '';

  const mainMoveSource = `#[allow(lint(self_transfer, share_owned), unused_const, unused_use)]
module ${packageName}::${moduleName};

use std::string::{Self, String};
use sui::balance::{Self, Balance};
use sui::coin::{Self, Coin};
use sui::display_registry::{Self, DisplayRegistry};
use sui::dynamic_object_field as dof;
use sui::event;
use sui::package::{Self, Publisher};
use sui::sui::SUI;
${policyImport}use sui::url::{Self, Url};
use ${packageName}::accessory::{Self, NftAccessory};

// ── Errors ──
const ENotCollectionAdmin: u64 = 1;
const EMaxSupplyReached: u64 = 2;
const EMintPaused: u64 = 3;
const EInsufficientPayment: u64 = 4;
const ERoyaltyTooHigh: u64 = 5;
const EMetadataImmutable: u64 = 6;
const ECollectionMismatch: u64 = 7;
const EAttributeLengthMismatch: u64 = 8;
const EAccessorySlotOccupied: u64 = 9;
const EAccessorySlotMissing: u64 = 10;
const EInvalidMaxSupply: u64 = 11;
const EInsufficientProceeds: u64 = 12;
${archetypeExtra.extraErrors}

const MAX_ROYALTY_BPS: u16 = 2500;

/// One-Time Witness for claiming Publisher, Display V2, and TransferPolicy<${structName}>.
public struct ${otwName} has drop {}

public struct AccessorySlot has copy, drop, store {
    slot: String,
}

/// Shared on-chain NFT Collection registry & royalty treasury (key-only — never transferred).
public struct NftCollection has key {
    id: UID,
    creator: address,
    name: String,
    symbol: String,
    description: String,
    cover_url: String,
    max_supply: u64,
    minted_count: u64,
    mint_price_mist: u64,
    royalty_bps: u16,
    lock_in_kiosk_default: bool,
    mutable_metadata: bool,
    mint_paused: bool,
    royalty_balance: Balance<SUI>,
}

public struct CollectionAdminCap has key, store {
    id: UID,
    collection_id: ID,
}

public struct Attribute has copy, drop, store {
    trait_type: String,
    value: String,
}

public struct ${structName} ${structAbilities} {
    id: UID,
    name: String,
    description: String,
    url: Url,
    collection_id: ID,
    collection_name: String,
    token_id: u64,
    website: Url,
    creator: address,
    tier: String,
    media_type: String,
    animated: bool,
    animation_url: String,
    attributes: vector<Attribute>,
    metadata_frozen: bool,
${extraStructFieldDecls}
}

// ── Events ──
public struct CollectionCreatedEvent has copy, drop {
    collection_id: ID,
    creator: address,
    name: String,
    symbol: String,
    max_supply: u64,
    mint_price_mist: u64,
    royalty_bps: u16,
    lock_in_kiosk_default: bool,
    mutable_metadata: bool,
}

public struct CollectionUpdatedEvent has copy, drop {
    collection_id: ID,
    mint_price_mist: u64,
    max_supply: u64,
    royalty_bps: u16,
    lock_in_kiosk_default: bool,
    mint_paused: bool,
}

public struct NftMintedEvent has copy, drop {
    nft_id: ID,
    collection_id: ID,
    edition: u64,
    name: String,
    creator: address,
    minted_by: address,
}

public struct NftMutatedEvent has copy, drop {
    nft_id: ID,
    collection_id: ID,
    name: String,
    tier: String,
    metadata_frozen: bool,
}

public struct NftAccessoryEvent has copy, drop {
    nft_id: ID,
    slot: String,
    accessory_name: String,
    attached: bool,
}

public struct NftBurnedEvent has copy, drop {
    nft_id: ID,
    collection_id: ID,
    edition: u64,
}

public struct RoyaltyDepositedEvent has copy, drop {
    collection_id: ID,
    amount_mist: u64,
}

public struct ProceedsWithdrawnEvent has copy, drop {
    collection_id: ID,
    creator: address,
    amount_mist: u64,
}

public struct CustomDomainEvent has copy, drop {
    nft_id: ID,
    collection_id: ID,
    event_kind: String,
    payload: String,
}
${archetypeExtra.events}

${mainInitBlock}

/// Registers Sui Display V2 metadata template against the system DisplayRegistry (0xd).
public fun setup_display_v2(
    registry: &mut DisplayRegistry,
    publisher: &mut Publisher,
    ctx: &mut TxContext,
) {
    let (mut disp, cap) = display_registry::new_with_publisher<${structName}>(registry, publisher, ctx);
${displayLines.join('\n')}
    display_registry::share(disp);
    transfer::public_transfer(cap, ctx.sender());
}

public fun create_collection(
    creator: address,
    name: String,
    symbol: String,
    description: String,
    url: String,
    max_supply: u64,
    mint_price_mist: u64,
    royalty_bps: u16,
    lock_in_kiosk_default: bool,
    mutable_metadata: bool,
    mint_paused: bool,
    ctx: &mut TxContext,
): CollectionAdminCap {
    assert!(royalty_bps <= MAX_ROYALTY_BPS, ERoyaltyTooHigh);
    let collection = NftCollection {
        id: object::new(ctx),
        creator,
        name,
        symbol,
        description,
        cover_url: url,
        max_supply,
        minted_count: 0,
        mint_price_mist,
        royalty_bps,
        lock_in_kiosk_default,
        mutable_metadata,
        mint_paused,
        royalty_balance: balance::zero<SUI>(),
    };
    let collection_id = object::id(&collection);
    event::emit(CollectionCreatedEvent {
        collection_id,
        creator,
        name: collection.name,
        symbol: collection.symbol,
        max_supply,
        mint_price_mist,
        royalty_bps,
        lock_in_kiosk_default,
        mutable_metadata,
    });
    transfer::share_object(collection);
    CollectionAdminCap {
        id: object::new(ctx),
        collection_id,
    }
}

/// Atomic PTB helper: creates the shared NftCollection AND mints Genesis Edition #1
/// directly to \`genesis_recipient\` (e.g. AddressOwner(vault.identityId)) in ONE Move call,
/// allowing setup_display_v2 + TransferPolicy rules + collection bootstrap + Genesis Edition #1 +
/// vault gas reimbursement to settle inside ONE single atomic Sui PTB.
public fun create_collection_with_genesis(
    creator: address,
    name: String,
    symbol: String,
    description: String,
    url: String,
    max_supply: u64,
    mint_price_mist: u64,
    royalty_bps: u16,
    lock_in_kiosk_default: bool,
    mutable_metadata: bool,
    mint_paused: bool,
    genesis_recipient: address,
    genesis_name: String,
    genesis_description: String,
    genesis_url: vector<u8>,
    genesis_website: vector<u8>,
    genesis_tier: String,
    genesis_media_type: String,
    genesis_animated: bool,
    genesis_animation_url: String,
    genesis_attr_keys: vector<String>,
    genesis_attr_values: vector<String>,
    ctx: &mut TxContext,
): CollectionAdminCap {
    assert!(royalty_bps <= MAX_ROYALTY_BPS, ERoyaltyTooHigh);
    let mut collection = NftCollection {
        id: object::new(ctx),
        creator,
        name,
        symbol,
        description,
        cover_url: url,
        max_supply,
        minted_count: 0,
        mint_price_mist,
        royalty_bps,
        lock_in_kiosk_default,
        mutable_metadata,
        mint_paused,
        royalty_balance: balance::zero<SUI>(),
    };
    let collection_id = object::id(&collection);
    event::emit(CollectionCreatedEvent {
        collection_id,
        creator,
        name: collection.name,
        symbol: collection.symbol,
        max_supply,
        mint_price_mist,
        royalty_bps,
        lock_in_kiosk_default,
        mutable_metadata,
    });
    let genesis_nft = mint_internal(
        &mut collection,
        genesis_name,
        genesis_description,
        genesis_url,
        genesis_website,
        genesis_tier,
        genesis_media_type,
        genesis_animated,
        genesis_animation_url,
        genesis_attr_keys,
        genesis_attr_values,
        ctx,
    );
    ${transferable ? 'transfer::public_transfer(genesis_nft, genesis_recipient);' : 'transfer::transfer(genesis_nft, genesis_recipient);'}
    transfer::share_object(collection);
    CollectionAdminCap {
        id: object::new(ctx),
        collection_id,
    }
}${
  transferable
    ? `

/// Atomic PTB helper: creates NftCollection AND mints + locks Genesis Edition #1 directly
/// into the creator's Sui Kiosk under TransferPolicy<${structName}> in ONE single Move call.
public fun create_collection_with_genesis_to_kiosk(
    creator: address,
    name: String,
    symbol: String,
    description: String,
    url: String,
    max_supply: u64,
    mint_price_mist: u64,
    royalty_bps: u16,
    lock_in_kiosk_default: bool,
    mutable_metadata: bool,
    mint_paused: bool,
    kiosk: &mut Kiosk,
    kiosk_cap: &KioskOwnerCap,
    policy: &TransferPolicy<${structName}>,
    genesis_name: String,
    genesis_description: String,
    genesis_url: vector<u8>,
    genesis_website: vector<u8>,
    genesis_tier: String,
    genesis_media_type: String,
    genesis_animated: bool,
    genesis_animation_url: String,
    genesis_attr_keys: vector<String>,
    genesis_attr_values: vector<String>,
    ctx: &mut TxContext,
): CollectionAdminCap {
    assert!(royalty_bps <= MAX_ROYALTY_BPS, ERoyaltyTooHigh);
    let mut collection = NftCollection {
        id: object::new(ctx),
        creator,
        name,
        symbol,
        description,
        cover_url: url,
        max_supply,
        minted_count: 0,
        mint_price_mist,
        royalty_bps,
        lock_in_kiosk_default,
        mutable_metadata,
        mint_paused,
        royalty_balance: balance::zero<SUI>(),
    };
    let collection_id = object::id(&collection);
    event::emit(CollectionCreatedEvent {
        collection_id,
        creator,
        name: collection.name,
        symbol: collection.symbol,
        max_supply,
        mint_price_mist,
        royalty_bps,
        lock_in_kiosk_default,
        mutable_metadata,
    });
    let genesis_nft = mint_internal(
        &mut collection,
        genesis_name,
        genesis_description,
        genesis_url,
        genesis_website,
        genesis_tier,
        genesis_media_type,
        genesis_animated,
        genesis_animation_url,
        genesis_attr_keys,
        genesis_attr_values,
        ctx,
    );
    kiosk::lock(kiosk, kiosk_cap, policy, genesis_nft);
    transfer::share_object(collection);
    CollectionAdminCap {
        id: object::new(ctx),
        collection_id,
    }
}`
    : ''
}

public fun update_collection(
    collection: &mut NftCollection,
    cap: &CollectionAdminCap,
    description: String,
    url: String,
    max_supply: u64,
    mint_price_mist: u64,
    royalty_bps: u16,
    lock_in_kiosk_default: bool,
    mint_paused: bool,
) {
    assert!(cap.collection_id == object::id(collection), ENotCollectionAdmin);
    assert!(royalty_bps <= MAX_ROYALTY_BPS, ERoyaltyTooHigh);
    assert!(max_supply == 0 || max_supply >= collection.minted_count, EInvalidMaxSupply);
    collection.description = description;
    collection.cover_url = url;
    collection.max_supply = max_supply;
    collection.mint_price_mist = mint_price_mist;
    collection.royalty_bps = royalty_bps;
    collection.lock_in_kiosk_default = lock_in_kiosk_default;
    collection.mint_paused = mint_paused;
    event::emit(CollectionUpdatedEvent {
        collection_id: object::id(collection),
        mint_price_mist,
        max_supply,
        royalty_bps,
        lock_in_kiosk_default,
        mint_paused,
    });
}

fun mint_internal(
    collection: &mut NftCollection,
    name: String,
    description: String,
    url: vector<u8>,
    website: vector<u8>,
    tier: String,
    media_type: String,
    animated: bool,
    animation_url: String,
    attr_keys: vector<String>,
    attr_values: vector<String>,
    ctx: &mut TxContext,
): ${structName} {
    assert!(collection.max_supply == 0 || collection.minted_count < collection.max_supply, EMaxSupplyReached);
    assert!(attr_keys.length() == attr_values.length(), EAttributeLengthMismatch);
    collection.minted_count = collection.minted_count + 1;
    let token_id = collection.minted_count;

    let mut attributes: vector<Attribute> = vector[];
    let mut i = 0;
    let len = attr_keys.length();
    while (i < len) {
        let k = *attr_keys.borrow(i);
        let v = *attr_values.borrow(i);
        let mut j = 0;
        let mut updated = false;
        let attr_len = attributes.length();
        while (j < attr_len) {
            let existing = attributes.borrow_mut(j);
            if (existing.trait_type == k) {
                existing.value = v;
                updated = true;
                break
            };
            j = j + 1;
        };
        if (!updated) {
            attributes.push_back(Attribute { trait_type: k, value: v });
        };
        i = i + 1;
    };

    let nft = ${structName} {
        id: object::new(ctx),
        name,
        description,
        url: url::new_unsafe_from_bytes(url),
        website: url::new_unsafe_from_bytes(website),
        collection_id: object::id(collection),
        collection_name: collection.name,
        token_id,
        creator: collection.creator,
        tier,
        media_type,
        animated,
        animation_url,
        attributes,
        metadata_frozen: !collection.mutable_metadata,
${extraStructFieldInits}
    };

    event::emit(NftMintedEvent {
        nft_id: object::id(&nft),
        collection_id: object::id(collection),
        edition: token_id,
        name: nft.name,
        creator: collection.creator,
        minted_by: ctx.sender(),
    });
    nft
}

public fun mint_nft(
    collection: &mut NftCollection,
    cap: &CollectionAdminCap,
    name: String,
    description: String,
    url: vector<u8>,
    website: vector<u8>,
    tier: String,
    media_type: String,
    animated: bool,
    animation_url: String,
    attr_keys: vector<String>,
    attr_values: vector<String>,
    ctx: &mut TxContext,
): ${structName} {
    assert!(cap.collection_id == object::id(collection), ENotCollectionAdmin);
    mint_internal(
        collection,
        name,
        description,
        url,
        website,
        tier,
        media_type,
        animated,
        animation_url,
        attr_keys,
        attr_values,
        ctx,
    )
}

public fun mint_public(
    collection: &mut NftCollection,
    name: String,
    description: String,
    url: vector<u8>,
    website: vector<u8>,
    tier: String,
    media_type: String,
    animated: bool,
    animation_url: String,
    attr_keys: vector<String>,
    attr_values: vector<String>,
    payment: Coin<SUI>,
    ctx: &mut TxContext,
): ${structName} {
    assert!(!collection.mint_paused, EMintPaused);
    assert!(payment.value() >= collection.mint_price_mist, EInsufficientPayment);
    let paid = payment.value();
    if (paid > 0) {
        balance::join(&mut collection.royalty_balance, coin::into_balance(payment));
    } else {
        payment.destroy_zero();
    };
    mint_internal(
        collection,
        name,
        description,
        url,
        website,
        tier,
        media_type,
        animated,
        animation_url,
        attr_keys,
        attr_values,
        ctx,
    )
}
${transferableNativeMintHelpers}
${soulboundMintHelper}

public fun mutate_metadata(
    nft: &mut ${structName},
    collection: &NftCollection,
    new_name: String,
    new_description: String,
    new_url: vector<u8>,
    new_tier: String,
) {
    assert!(nft.collection_id == object::id(collection), ECollectionMismatch);
    assert!(!nft.metadata_frozen && collection.mutable_metadata, EMetadataImmutable);
    nft.name = new_name;
    nft.description = new_description;
    nft.url = url::new_unsafe_from_bytes(new_url);
    nft.tier = new_tier;
    event::emit(NftMutatedEvent {
        nft_id: object::id(nft),
        collection_id: nft.collection_id,
        name: nft.name,
        tier: nft.tier,
        metadata_frozen: nft.metadata_frozen,
    });
}

public fun set_attribute(
    nft: &mut ${structName},
    collection: &NftCollection,
    key: String,
    value: String,
) {
    assert!(nft.collection_id == object::id(collection), ECollectionMismatch);
    assert!(!nft.metadata_frozen && collection.mutable_metadata, EMetadataImmutable);
    let mut i = 0;
    let len = nft.attributes.length();
    while (i < len) {
        let existing = nft.attributes.borrow_mut(i);
        if (existing.trait_type == key) {
            existing.value = value;
            return
        };
        i = i + 1;
    };
    nft.attributes.push_back(Attribute { trait_type: key, value });
}

public fun remove_attribute(
    nft: &mut ${structName},
    collection: &NftCollection,
    key: String,
) {
    assert!(nft.collection_id == object::id(collection), ECollectionMismatch);
    assert!(!nft.metadata_frozen && collection.mutable_metadata, EMetadataImmutable);
    let mut i = 0;
    let len = nft.attributes.length();
    while (i < len) {
        if (nft.attributes.borrow(i).trait_type == key) {
            nft.attributes.swap_remove(i);
            return
        };
        i = i + 1;
    };
}

public fun attach_accessory(
    nft: &mut ${structName},
    collection: &NftCollection,
    slot: String,
    name: String,
    image_url: String,
    bonus: String,
    ctx: &mut TxContext,
) {
    assert!(nft.collection_id == object::id(collection), ECollectionMismatch);
    assert!(!nft.metadata_frozen && collection.mutable_metadata, EMetadataImmutable);
    let key = AccessorySlot { slot };
    assert!(!dof::exists(&nft.id, key), EAccessorySlotOccupied);
    let acc = accessory::new(slot, name, image_url, bonus, ctx);
    event::emit(NftAccessoryEvent {
        nft_id: object::id(nft),
        slot: *accessory::slot(&acc),
        accessory_name: *accessory::name(&acc),
        attached: true,
    });
    dof::add(&mut nft.id, key, acc);
}

public fun detach_accessory(
    nft: &mut ${structName},
    collection: &NftCollection,
    slot: String,
): NftAccessory {
    assert!(nft.collection_id == object::id(collection), ECollectionMismatch);
    assert!(!nft.metadata_frozen && collection.mutable_metadata, EMetadataImmutable);
    let key = AccessorySlot { slot };
    assert!(dof::exists(&nft.id, key), EAccessorySlotMissing);
    let acc: NftAccessory = dof::remove(&mut nft.id, key);
    event::emit(NftAccessoryEvent {
        nft_id: object::id(nft),
        slot: *accessory::slot(&acc),
        accessory_name: *accessory::name(&acc),
        attached: false,
    });
    acc
}

public fun burn_accessory(acc: NftAccessory) {
    accessory::burn(acc);
}

public fun freeze_metadata(nft: &mut ${structName}) {
    nft.metadata_frozen = true;
    event::emit(NftMutatedEvent {
        nft_id: object::id(nft),
        collection_id: nft.collection_id,
        name: nft.name,
        tier: nft.tier,
        metadata_frozen: true,
    });
}

public fun emit_custom_event(
    nft: &${structName},
    event_kind: String,
    payload: String,
) {
    event::emit(CustomDomainEvent {
        nft_id: object::id(nft),
        collection_id: nft.collection_id,
        event_kind,
        payload,
    });
}
${archetypeExtra.methods}

public fun burn_nft(nft: ${structName}) {
    let nft_id = object::id(&nft);
    let ${structName} {
        id,
        name: _,
        description: _,
        url: _,
        website: _,
        collection_id,
        collection_name: _,
        token_id,
        creator: _,
        tier: _,
        media_type: _,
        animated: _,
        animation_url: _,
        attributes: _,
        metadata_frozen: _,
${extraStructFieldUnpacks}
    } = nft;
    event::emit(NftBurnedEvent { nft_id, collection_id, edition: token_id });
    id.delete();
}

public(package) fun deposit_royalty(collection: &mut NftCollection, payment: Coin<SUI>) {
    let amount_mist = payment.value();
    if (amount_mist > 0) {
        balance::join(&mut collection.royalty_balance, coin::into_balance(payment));
        event::emit(RoyaltyDepositedEvent {
            collection_id: object::id(collection),
            amount_mist,
        });
    } else {
        payment.destroy_zero();
    };
}

/// Deposits authorized/policy-gated mint proceeds into the collection treasury via CollectionAdminCap.
public fun deposit_collection_proceeds(
    collection: &mut NftCollection,
    cap: &CollectionAdminCap,
    payment: Coin<SUI>,
) {
    assert!(cap.collection_id == object::id(collection), ENotCollectionAdmin);
    deposit_royalty(collection, payment);
}

public fun withdraw_collection_proceeds(
    collection: &mut NftCollection,
    cap: &CollectionAdminCap,
    amount: u64,
    ctx: &mut TxContext,
): Coin<SUI> {
    assert!(cap.collection_id == object::id(collection), ENotCollectionAdmin);
    let avail = collection.royalty_balance.value();
    let take_amt = if (amount == 0) { avail } else { amount };
    assert!(take_amt > 0 && take_amt <= avail, EInsufficientProceeds);
    let withdrawn = balance::split(&mut collection.royalty_balance, take_amt);
    event::emit(ProceedsWithdrawnEvent {
        collection_id: object::id(collection),
        creator: collection.creator,
        amount_mist: take_amt,
    });
    coin::from_balance(withdrawn, ctx)
}

public fun name(nft: &${structName}): &String { &nft.name }
public fun description(nft: &${structName}): &String { &nft.description }
public fun url(nft: &${structName}): &Url { &nft.url }
public fun website(nft: &${structName}): &Url { &nft.website }
public fun collection_url(collection: &NftCollection): &String { &collection.cover_url }
public fun collection_id(nft: &${structName}): ID { nft.collection_id }
public fun royalty_bps(collection: &NftCollection): u16 { collection.royalty_bps }
public fun lock_in_kiosk_default(collection: &NftCollection): bool { collection.lock_in_kiosk_default }
`;

  // Composable child accessories live in their own isolated module (`${packageName}::accessory`),
  // matching verified Sui Mainnet multi-asset collections so the main NFT module defines ONLY ONE
  // transferable artwork struct (`${structName}`) for clean Suiscan & ecosystem indexing.
  const accessoryModuleSource = `module ${packageName}::accessory;

use std::string::String;

/// Composable child accessory attachable to a mutable NFT via dynamic object fields.
public struct NftAccessory has key, store {
    id: UID,
    slot: String,
    name: String,
    image_url: String,
    bonus: String,
}

public fun new(
    slot: String,
    name: String,
    image_url: String,
    bonus: String,
    ctx: &mut TxContext,
): NftAccessory {
    NftAccessory { id: object::new(ctx), slot, name, image_url, bonus }
}

public fun slot(acc: &NftAccessory): &String { &acc.slot }
public fun name(acc: &NftAccessory): &String { &acc.name }
public fun image_url(acc: &NftAccessory): &String { &acc.image_url }
public fun bonus(acc: &NftAccessory): &String { &acc.bonus }

public fun burn(acc: NftAccessory) {
    let NftAccessory { id, slot: _, name: _, image_url: _, bonus: _ } = acc;
    id.delete();
}
`;

  const royaltyRuleSource = transferable
    ? `module ${packageName}::royalty_rule;

use sui::coin::Coin;
use sui::sui::SUI;
use sui::transfer_policy::{Self, TransferPolicy, TransferPolicyCap, TransferRequest};
use ${packageName}::${moduleName}::{Self, ${structName}, NftCollection};

const EInsufficientRoyalty: u64 = 100;
const EItemMismatch: u64 = 101;
const ECollectionMismatch: u64 = 102;

public struct Rule has drop {}
public struct Config has store, drop {}

public fun add(
    policy: &mut TransferPolicy<${structName}>,
    cap: &TransferPolicyCap<${structName}>,
) {
    transfer_policy::add_rule(Rule {}, policy, cap, Config {});
}

public fun pay(
    item: &${structName},
    request: &mut TransferRequest<${structName}>,
    collection: &mut NftCollection,
    payment: Coin<SUI>,
) {
    assert!(object::id(item) == transfer_policy::item(request), EItemMismatch);
    assert!(${moduleName}::collection_id(item) == object::id(collection), ECollectionMismatch);

    let paid = transfer_policy::paid(request);
    let bps = (${moduleName}::royalty_bps(collection) as u128);
    let required = if (bps == 0 || paid == 0) {
        0
    } else {
        (((paid as u128) * bps + 9_999) / 10_000) as u64
    };

    assert!(payment.value() >= required, EInsufficientRoyalty);
    ${moduleName}::deposit_royalty(collection, payment);
    transfer_policy::add_receipt(Rule {}, request);
}
`
    : null;

  // Mainnet/Testnet production standard: Kiosk lock enforcement uses Mysten's canonical
  // `@mysten/kiosk` `kiosk_lock_rule` package rather than a bespoke per-package rule module,
  // ensuring full compatibility with Suiscan, SuiVision, TradePort, and Mysten Kiosk SDK.
  const kioskLockRuleSource: string | null = null;

  const moveToml = `[package]
name = "${packageName}"
edition = "2024"

[dependencies]

[addresses]
${packageName} = "0x0"
`;

  // Validate optional launchConfig fields without emitting a duplicate Publisher helper module.
  // Collection creation + TransferPolicy rules + Display V2 run atomically in the post-publish
  // bootstrap transaction so the published package has ONE canonical Publisher & TransferPolicy.
  const launchModuleSource: string | null = null;
  if (req.launchConfig) {
    const lc = req.launchConfig;
    const creator = String(lc.creator || '').trim().toLowerCase();
    if (!/^0x[0-9a-f]{1,64}$/.test(creator)) {
      throw new Error(`INVALID_MOVE_IDENTIFIER: launch creator "${lc.creator}" is not a valid Sui address.`);
    }
    const maxSup = BigInt(String(lc.maxSupply ?? '0').trim() || '0');
    const mintPrice = BigInt(String(lc.mintPriceMist ?? '0').trim() || '0');
    if (maxSup < 0n || maxSup > 18_446_744_073_709_551_615n) {
      throw new Error('INVALID_MOVE_IDENTIFIER: launch maxSupply is out of u64 range.');
    }
    if (mintPrice < 0n || mintPrice > 18_446_744_073_709_551_615n) {
      throw new Error('INVALID_MOVE_IDENTIFIER: launch mintPriceMist is out of u64 range.');
    }
    const royalty = Math.round(Number(lc.royaltyBps ?? 0));
    if (!Number.isFinite(royalty) || royalty < 0 || royalty > 2500) {
      throw new Error('INVALID_MOVE_IDENTIFIER: launch royaltyBps must be between 0 and 2500.');
    }
  }

  const sourceSha256 = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        moveToml,
        mainMoveSource,
        accessoryModuleSource,
        royaltyRuleSource,
        kioskLockRuleSource,
        launchModuleSource,
      })
    )
    .digest('hex');

  const manifest: NftContractManifest = {
    schemaVersion: '2.7',
    templateKind,
    packageName,
    moduleName,
    structName,
    transferable,
    displayV2Fields: displayFieldNames,
    customFields,
    supportedActions: descriptor.supportedActions.map((a) => a.action),
    emittedEvents: [
      ...descriptor.emittedEvents,
      ...(req.customEvents || []).map((e) => String(e).trim()).filter(Boolean),
    ],
    sourceSha256,
    supportsMoveNativeMint: transferable,
  };

  return {
    templateKind,
    packageName,
    moduleName,
    otwName,
    structName,
    transferable,
    customFields,
    moveToml,
    mainMoveSource,
    accessoryModuleSource,
    royaltyRuleSource,
    kioskLockRuleSource,
    launchModuleSource,
    sourceSha256,
    manifest,
  };
}

// ── Bounded Concurrency Semaphore & SHA-256 Bytecode LRU Cache ──
let activeCompiles = 0;
const compileWaiters: Array<() => void> = [];

async function withCompileSemaphore<T>(fn: () => Promise<T>): Promise<T> {
  if (activeCompiles >= MAX_CONCURRENT_COMPILES) {
    await new Promise<void>((resolve) => compileWaiters.push(resolve));
  }
  activeCompiles += 1;
  try {
    return await fn();
  } finally {
    activeCompiles -= 1;
    const next = compileWaiters.shift();
    if (next) next();
  }
}

const bytecodeCache = new Map<
  string,
  { modules: string[]; dependencies: string[]; compiledAt: number }
>();

let cachedSuiCliCheck: { available: boolean; version: string | null; binary: string; checkedAt: number } | null =
  null;

export function getSuiCliBinary(): string {
  return (process.env.SUI_CLI_PATH || 'sui').trim() || 'sui';
}

export function resolveMoveBuildEnv(): 'testnet' | 'mainnet' | 'devnet' {
  const net = String(process.env.SUI_NETWORK || 'testnet').trim().toLowerCase();
  if (net === 'mainnet') return 'mainnet';
  if (net === 'devnet') return 'devnet';
  return 'testnet';
}

const offlineSuiConfigPromises = new Map<string, Promise<string>>();

/**
 * Ensures a minimal, keyless, non-interactive `client.yaml` + `sui.keystore` exists in a
 * process-isolated temp directory for `SUI_CONFIG_DIR`.
 *
 * Without an existing `client.yaml`, Sui CLI 1.85+ prints
 * `No sui config found in ".../client.yaml", create one [Y/n]?` and blocks waiting on stdin
 * (or writes throwaway keypairs to stdout / `$HOME/.sui`), breaking Docker/Railway builds.
 */
export async function ensureOfflineSuiConfigDir(
  buildEnv: 'testnet' | 'mainnet' | 'devnet' = resolveMoveBuildEnv()
): Promise<string> {
  const existing = offlineSuiConfigPromises.get(buildEnv);
  if (existing) {
    try {
      const dir = await existing;
      await fs.access(path.join(dir, 'client.yaml'));
      return dir;
    } catch {
      offlineSuiConfigPromises.delete(buildEnv);
    }
  }

  const pending = (async () => {
    const cfgDir = path.join(os.tmpdir(), `iwallet-sui-offline-cfg-${process.pid}-${buildEnv}`);
    await fs.mkdir(cfgDir, { recursive: true });
    const keystorePath = path.join(cfgDir, 'sui.keystore');
    const clientYamlPath = path.join(cfgDir, 'client.yaml');
    await fs.writeFile(keystorePath, '[]\n', 'utf8');
    await fs.writeFile(
      clientYamlPath,
      [
        '---',
        'keystore:',
        `  File: ${keystorePath}`,
        'envs:',
        '  - alias: testnet',
        '    rpc: "https://fullnode.testnet.sui.io:443"',
        '    ws: ~',
        '    basic_auth: ~',
        '  - alias: mainnet',
        '    rpc: "https://fullnode.mainnet.sui.io:443"',
        '    ws: ~',
        '    basic_auth: ~',
        '  - alias: devnet',
        '    rpc: "https://fullnode.devnet.sui.io:443"',
        '    ws: ~',
        '    basic_auth: ~',
        `active_env: ${buildEnv}`,
        'active_address: ~',
        '',
      ].join('\n'),
      'utf8'
    );
    return cfgDir;
  })();

  offlineSuiConfigPromises.set(buildEnv, pending);
  try {
    return await pending;
  } catch (err) {
    offlineSuiConfigPromises.delete(buildEnv);
    throw err;
  }
}

/**
 * Runs a Sui CLI subprocess with `stdin: 'ignore'` (never blocks on interactive prompts)
 * and bounded timeout/output buffers.
 */
async function execSuiCliAsync(
  binary: string,
  args: string[],
  opts: { timeout: number; maxBuffer?: number; env?: NodeJS.ProcessEnv }
): Promise<{ stdout: string; stderr: string }> {
  const maxBuffer = opts.maxBuffer ?? 20 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      env: opts.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;

    const finishErr = (err: Error & { stdout?: string; stderr?: string; code?: number | null }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      err.stdout = stdout;
      err.stderr = stderr;
      reject(err);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => {
        if (!settled) child.kill('SIGKILL');
      }, 1_500).unref();
    }, opts.timeout);

    child.stdout?.on('data', (chunk: Buffer | string) => {
      stdout += chunk.toString();
      if (Buffer.byteLength(stdout) > maxBuffer) {
        child.kill('SIGTERM');
        finishErr(new Error(`sui CLI stdout exceeded maxBuffer (${maxBuffer} bytes)`));
      }
    });

    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr += chunk.toString();
      if (Buffer.byteLength(stderr) > maxBuffer) {
        child.kill('SIGTERM');
        finishErr(new Error(`sui CLI stderr exceeded maxBuffer (${maxBuffer} bytes)`));
      }
    });

    child.on('error', (err) => {
      finishErr(err);
    });

    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0 && !timedOut) {
        resolve({ stdout, stderr });
        return;
      }
      const err: Error & { stdout?: string; stderr?: string; code?: number | null; signal?: string | null } =
        new Error(
          timedOut
            ? `sui CLI timed out after ${opts.timeout}ms: ${binary} ${args.join(' ')}`
            : `Command failed (exit ${code ?? signal ?? 'unknown'}): ${binary} ${args.join(' ')}`
        );
      err.stdout = stdout;
      err.stderr = stderr;
      err.code = code;
      err.signal = signal;
      reject(err);
    });
  });
}

export async function checkSuiCliAvailability(): Promise<{
  available: boolean;
  version: string | null;
  binary: string;
}> {
  if (cachedSuiCliCheck && Date.now() - cachedSuiCliCheck.checkedAt < 60_000) {
    return {
      available: cachedSuiCliCheck.available,
      version: cachedSuiCliCheck.version,
      binary: cachedSuiCliCheck.binary,
    };
  }
  const binary = getSuiCliBinary();
  try {
    const { stdout } = await execSuiCliAsync(binary, ['--version'], { timeout: 5_000 });
    const version = stdout.trim();
    cachedSuiCliCheck = { available: true, version, binary, checkedAt: Date.now() };
    return { available: true, version, binary };
  } catch {
    cachedSuiCliCheck = { available: false, version: null, binary, checkedAt: Date.now() };
    return { available: false, version: null, binary };
  }
}

function extractBytecodeJson(stdout: string): { modules: string[]; dependencies: string[] } {
  const trimmed = String(stdout || '').trim();
  const startIdx = trimmed.indexOf('{');
  const endIdx = trimmed.lastIndexOf('}');
  if (startIdx < 0 || endIdx <= startIdx) {
    throw new Error(`Unexpected sui move build output: ${trimmed.slice(0, 240)}`);
  }
  const parsed = JSON.parse(trimmed.slice(startIdx, endIdx + 1));
  if (!Array.isArray(parsed?.modules) || !Array.isArray(parsed?.dependencies)) {
    throw new Error('Compiled Move JSON missing modules/dependencies arrays.');
  }
  return { modules: parsed.modules, dependencies: parsed.dependencies };
}

/**
 * Compiles any rendered NFT Move 2024 contract in an isolated ephemeral temp directory
 * using async `execFile` (never blocking the event loop or sharing a build dir).
 */
export async function compileNftTemplateContract(
  req: NftTemplateCompileRequest
): Promise<CompiledNftContract> {
  const rendered = renderNftContractFromTemplate(req);
  const startedAt = Date.now();

  const hit = bytecodeCache.get(rendered.sourceSha256);
  if (hit) {
    return {
      ...rendered,
      modules: [...hit.modules],
      dependencies: [...hit.dependencies],
      compileDurationMs: Date.now() - startedAt,
      cacheHit: true,
    };
  }

  return withCompileSemaphore(async () => {
    const recheck = bytecodeCache.get(rendered.sourceSha256);
    if (recheck) {
      return {
        ...rendered,
        modules: [...recheck.modules],
        dependencies: [...recheck.dependencies],
        compileDurationMs: Date.now() - startedAt,
        cacheHit: true,
      };
    }

    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'iwallet-nft-move-'));
    try {
      const sourcesDir = path.join(tempDir, 'sources');
      await fs.mkdir(sourcesDir, { recursive: true });
      await fs.writeFile(path.join(tempDir, 'Move.toml'), rendered.moveToml, 'utf8');
      await fs.writeFile(
        path.join(sourcesDir, `${rendered.moduleName}.move`),
        rendered.mainMoveSource,
        'utf8'
      );
      await fs.writeFile(
        path.join(sourcesDir, 'accessory.move'),
        rendered.accessoryModuleSource,
        'utf8'
      );
      if (rendered.royaltyRuleSource) {
        await fs.writeFile(
          path.join(sourcesDir, 'royalty_rule.move'),
          rendered.royaltyRuleSource,
          'utf8'
        );
      }
      if (rendered.kioskLockRuleSource) {
        await fs.writeFile(
          path.join(sourcesDir, 'kiosk_lock_rule.move'),
          rendered.kioskLockRuleSource,
          'utf8'
        );
      }
      if (rendered.launchModuleSource) {
        await fs.writeFile(
          path.join(sourcesDir, `${NFT_LAUNCH_MODULE_NAME}.move`),
          rendered.launchModuleSource,
          'utf8'
        );
      }

      const buildEnv = resolveMoveBuildEnv();

      // Copy pinned Move.lock if available to accelerate offline dependency resolution
      if (buildEnv === 'testnet') {
        const lockCandidates = [
          path.resolve(__dirname, '../../move_templates/nft/Move.lock'),
          path.resolve(process.cwd(), 'move_templates/nft/Move.lock'),
        ];
        for (const candidate of lockCandidates) {
          try {
            const lockRaw = await fs.readFile(candidate, 'utf8');
            const patchedLock = lockRaw.replace(
              /\[pinned\.testnet\.[^\]]+\]\nsource = \{ root = true \}/,
              `[pinned.testnet.${rendered.packageName}]\nsource = { root = true }`
            );
            await fs.writeFile(path.join(tempDir, 'Move.lock'), patchedLock, 'utf8');
            break;
          } catch {
            // ignore if not found
          }
        }
      }

      const binary = getSuiCliBinary();
      const suiConfigDir = await ensureOfflineSuiConfigDir(buildEnv);
      const cliEnv: NodeJS.ProcessEnv = {
        ...process.env,
        SUI_CONFIG_DIR: suiConfigDir,
      };
      let stdout = '';
      try {
        // `--no-tree-shaking` disables RPC dependency pruning in Sui 1.85+ for fast 100% offline builds,
        // and `SUI_CONFIG_DIR` + closed stdin prevent interactive `client.yaml` creation hangs in Docker.
        const res = await execSuiCliAsync(
          binary,
          [
            'move',
            'build',
            '--dump-bytecode-as-base64',
            '--no-tree-shaking',
            '-e',
            buildEnv,
            '--path',
            tempDir,
          ],
          { timeout: COMPILE_TIMEOUT_MS, maxBuffer: 20 * 1024 * 1024, env: cliEnv }
        );
        stdout = res.stdout;
      } catch (firstErr: any) {
        // Retry once without `--no-tree-shaking` / `-e` for backwards compatibility with older Sui CLIs.
        const firstMsg = String(firstErr?.stderr || firstErr?.stdout || firstErr?.message || '');
        if (/no-tree-shaking|build-env|unexpected argument|unrecognized|not found in cache|git/i.test(firstMsg)) {
          const res = await execSuiCliAsync(
            binary,
            ['move', 'build', '--dump-bytecode-as-base64', '--path', tempDir],
            { timeout: COMPILE_TIMEOUT_MS, maxBuffer: 20 * 1024 * 1024, env: cliEnv }
          );
          stdout = res.stdout;
        } else {
          throw new Error(
            `TEMPLATE_COMPILE_FAILED: ${firstMsg.slice(0, 600) || 'sui move build failed'}`
          );
        }
      }

      const { modules, dependencies } = extractBytecodeJson(stdout);
      bytecodeCache.set(rendered.sourceSha256, {
        modules,
        dependencies,
        compiledAt: Date.now(),
      });
      if (bytecodeCache.size > COMPILE_CACHE_MAX_ENTRIES) {
        const oldest = bytecodeCache.keys().next().value;
        if (oldest) bytecodeCache.delete(oldest);
      }

      return {
        ...rendered,
        modules,
        dependencies,
        compileDurationMs: Date.now() - startedAt,
        cacheHit: false,
      };
    } catch (err: any) {
      if (String(err?.message || '').includes('TEMPLATE_COMPILE_FAILED')) throw err;
      throw new Error(
        `TEMPLATE_COMPILE_FAILED: ${err?.stderr || err?.message || String(err)}`
      );
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  });
}
