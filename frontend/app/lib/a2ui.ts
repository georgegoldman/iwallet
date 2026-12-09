/**
 * Frontend A2UI v1.0 (Agent-to-User Interface) client protocol helpers & strict `@path` bindings.
 */

export const A2UI_PROTOCOL_VERSION = '1.0' as const;
export const A2UI_CATALOG_ID = 'iwallet.v1' as const;

export interface A2UIPathRef {
  '@path': string;
}

export interface A2UIActionDescriptor {
  name: string;
  payload?: Record<string, unknown>;
}

export interface A2UIComponentNodeClient {
  id: string;
  component: string;
  props?: Record<string, unknown>;
  children?: string[];
  visible?: boolean | A2UIPathRef;
}

export interface A2UINftCollectionChoiceItemClient {
  collectionId: string;
  name: string;
  symbol?: string;
  imageUrl?: string;
  styleLabel?: string;
  mintedCount: number;
  maxSupply: number;
  mintPaused?: boolean;
  mintAccess?: 'community' | 'private' | 'policy_gated';
  templateKind?: string;
}

export interface A2UINftMarketplaceListingItemClient {
  nftId: string;
  name: string;
  collectionName: string;
  collectionSymbol?: string;
  imageUrl?: string;
  priceSui: number;
  priceUsd?: number;
  royaltyPct?: number;
  templateKind?: string;
}

export interface A2UINftMarketplaceCollectionItemClient {
  collectionId: string;
  name: string;
  symbol?: string;
  imageUrl?: string;
  creatorHandle?: string;
  isMine?: boolean;
  templateKind?: string;
  mintAccess: 'community' | 'private' | 'policy_gated';
  publicMintOpen: boolean;
  policyGatedOpen: boolean;
  soldOut?: boolean;
  mintPaused?: boolean;
  mintPriceSui: number;
  mintedCount: number;
  maxSupply: number;
  requiresInviteCode?: boolean;
  requirements?: string[];
  policySummary?: string;
  viewerCanMintNow?: boolean;
  viewerCanMintWithCode?: boolean;
  viewerBlockedReason?: string;
}

export interface A2UISurfaceEnvelopeClient {
  version: '1.0';
  kind: 'a2ui_surface';
  surfaceId: string;
  catalogId: 'iwallet.v1';
  title?: string;
  subtitle?: string;
  presentation?: 'inline' | 'modal';
  triggerLabel?: string;
  autoOpenModal?: boolean;
  deterministic: boolean;
  rootId: string;
  components: A2UIComponentNodeClient[];
  dataModel: Record<string, unknown>;
}

export interface A2UIActionEnvelopeClient {
  version: '1.0';
  kind: 'a2ui_action';
  surfaceId: string;
  actionName: string;
  context: Record<string, unknown>;
}

export interface A2UIActionDispatchResult {
  ok: boolean;
  error?: string;
  message?: string;
}

const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

export function isA2UIPathRef(value: unknown): value is A2UIPathRef {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>)['@path'] === 'string'
  );
}

export function getByA2UIPath(model: Record<string, unknown>, pathStr: string): unknown {
  const parts = String(pathStr || '').trim().split('.').filter(Boolean);
  if (parts.length === 0) return undefined;
  let cur: unknown = model;
  for (const part of parts) {
    if (FORBIDDEN_SEGMENTS.has(part)) return undefined;
    if (!cur || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

export function setByA2UIPath(
  model: Record<string, unknown>,
  pathStr: string,
  value: unknown
): Record<string, unknown> {
  const parts = String(pathStr || '').trim().split('.').filter(Boolean);
  if (parts.length === 0 || parts.some((p) => FORBIDDEN_SEGMENTS.has(p))) {
    return model;
  }
  const clone: Record<string, unknown> = { ...model };
  let cur: Record<string, unknown> = clone;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i]!;
    const existing = cur[key];
    const nextObj =
      existing && typeof existing === 'object' && !Array.isArray(existing)
        ? { ...(existing as Record<string, unknown>) }
        : {};
    cur[key] = nextObj;
    cur = nextObj;
  }
  cur[parts[parts.length - 1]!] = value;
  return clone;
}

export function resolveA2UIValue(model: Record<string, unknown>, raw: unknown): unknown {
  if (isA2UIPathRef(raw)) {
    return getByA2UIPath(model, raw['@path']);
  }
  return raw;
}

export function filterValidA2UISurfaces(raw: unknown): A2UISurfaceEnvelopeClient[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (s): s is A2UISurfaceEnvelopeClient =>
      Boolean(s) &&
      typeof s === 'object' &&
      (s as any).kind === 'a2ui_surface' &&
      (s as any).version === '1.0' &&
      (s as any).catalogId === 'iwallet.v1' &&
      typeof (s as any).surfaceId === 'string' &&
      typeof (s as any).rootId === 'string' &&
      Array.isArray((s as any).components)
  );
}
