import type { SuiGrpcClient } from '@mysten/sui/grpc';
import { gasStationClient } from '../gas-station/gas-station.service.js';
import {
  deriveCollectionLabelFromMoveType,
  extractNftDisplayAndTraits,
  IGNORED_ZERO_PRICE_KIOSK_TYPES,
  parseKioskNftEvent,
  type ParsedKioskNftEvent,
} from '../market/sui-nft-intel.js';
import { fetchRealtimeSuiPrice, type PriceFetchFn } from '../price/sui-price.js';
import {
  computeExternalPolicyRoyaltyMist,
  normalizeMoveTypeTag,
  resolveExternalTransferPolicy,
  type ResolvedExternalTransferPolicy,
  type TransferPolicyResolverDeps,
} from './sui-transfer-policy.resolver.js';

const SUI_FRAMEWORK_PKG_PADDED =
  '0x0000000000000000000000000000000000000000000000000000000000000002';
const TRADEPORT_GRAPHQL_URL = 'https://api.indexer.xyz/graphql';

export interface VerifiedExternalKioskListing {
  nftId: string;
  sellerKioskId: string;
  nftType: string;
  collectionSlug: string;
  collectionTitle: string;
  name: string;
  description: string;
  imageUrl: string | null;
  projectUrl: string | null;
  creator: string | null;
  traits: Array<{ key: string; value: string }>;
  priceMist: string;
  priceSui: number;
  priceUsd: number;
  royaltyBps: number;
  royaltyPct: number;
  royaltyMist: string;
  royaltySui: number;
  totalCostMist: string;
  totalCostSui: number;
  totalCostUsd: number;
  transferPolicyId: string | null;
  requiresKioskLock: boolean;
  autoSettleSupported: boolean;
  unsupportedRules: string[];
  isExclusive: boolean;
  isExternal: true;
  source: 'sui-kiosk-onchain' | 'tradeport-indexer';
  network: 'mainnet' | 'testnet';
  suiscanObjectUrl: string;
  suiscanKioskUrl: string;
}

export interface SyncedExternalOwnedNft {
  nftId: string;
  nftType: string;
  collectionSlug: string;
  collectionTitle: string;
  name: string;
  description: string;
  imageUrl: string | null;
  projectUrl: string | null;
  creator: string | null;
  traits: Array<{ key: string; value: string }>;
  custodyState: 'WALLET' | 'KIOSK_PLACED' | 'KIOSK_LOCKED' | 'LISTED' | 'EXCLUSIVE_LISTED';
  kioskId: string | null;
  listedPriceMist: string | null;
  listedPriceSui: number | null;
  listedPriceUsd: number | null;
  isExternal: true;
  network: 'mainnet' | 'testnet';
  suiscanUrl: string;
}

export interface KioskDynamicFieldSnapshot {
  kioskId: string;
  items: Map<string, { nftId: string; nftType: string }>;
  listings: Map<string, { nftId: string; priceMist: string; isExclusive: boolean }>;
  lockedIds: Set<string>;
}

export interface ExternalKioskIndexerDeps {
  grpcClient?: SuiGrpcClient;
  fetchFn?: PriceFetchFn;
  network?: 'mainnet' | 'testnet';
  scanListedEvents?: (opts: {
    specificNftType?: string | null;
    pages?: number;
    suiPriceUsd: number;
  }) => Promise<ParsedKioskNftEvent[]>;
  inspectKiosk?: (kioskId: string) => Promise<KioskDynamicFieldSnapshot>;
  hydrateObjects?: (
    objectIds: string[]
  ) => Promise<Map<string, ReturnType<typeof extractNftDisplayAndTraits>>>;
  listOwnedObjects?: (ownerAddress: string) => Promise<Array<Record<string, any>>>;
  resolvePolicy?: (nftType: string) => Promise<ResolvedExternalTransferPolicy | null>;
  policyDeps?: TransferPolicyResolverDeps;
  tradePortCreds?: { apiKey?: string; apiUser?: string };
}

function getActiveNetwork(override?: 'mainnet' | 'testnet'): 'mainnet' | 'testnet' {
  if (override) return override;
  return String(process.env.SUI_NETWORK || 'testnet').trim().toLowerCase() === 'mainnet'
    ? 'mainnet'
    : 'testnet';
}

function mistToSui(mist: bigint): number {
  return Number((Number(mist) / 1_000_000_000).toFixed(6));
}

/**
 * Filters out non-NFT Sui objects (Coins, Kiosk caps, UpgradeCaps, Publishers, TransferPolicies,
 * iWallet vault/policy structs) so only genuine collectible/utility NFTs surface in portfolios & markets.
 */
export function isNonNftProtocolObjectType(rawType?: string | null): boolean {
  const t = String(rawType || '').trim().toLowerCase();
  if (!t || !t.includes('::')) return true;
  if (t.includes('::coin::coin<')) return true;
  if (t.includes('::kiosk::kiosk')) return true;
  if (t.includes('::kiosk::purchasecap')) return true;
  if (t.includes('::transfer_policy::transferpolicy')) return true;
  if (t.includes('::package::publisher')) return true;
  if (t.includes('::package::upgradecap')) return true;
  if (t.includes('::display::display<') || t.includes('::display_registry::')) return true;
  if (t.includes('::collection::collectionadmincap') || t.includes('::collection::nftcollection')) return true;
  if (t.includes('::admincap') || t.includes('::policycap') || t.includes('::mintcap')) return true;
  if (t.includes('::iidentityv2') || t.includes('::prototype::') || t.includes('::vault::vault')) return true;
  if (t.includes('::token_launcher::') || t.includes('::bonding_curve::')) return true;
  return false;
}

/**
 * Live-inspects all dynamic fields on a Sui `0x2::kiosk::Kiosk` object (`Item`, `Listing`, `Lock`)
 * to determine exact active items, verified active listing prices, and lock state.
 */
export async function inspectKioskDynamicFields(
  kioskId: string,
  grpcClient: SuiGrpcClient = gasStationClient
): Promise<KioskDynamicFieldSnapshot> {
  const cleanKioskId = kioskId.trim().toLowerCase();
  const items = new Map<string, { nftId: string; nftType: string }>();
  const listings = new Map<string, { nftId: string; priceMist: string; isExclusive: boolean }>();
  const lockedIds = new Set<string>();

  if (!/^0x[0-9a-fA-F]{16,}$/.test(cleanKioskId)) {
    return { kioskId: cleanKioskId, items, listings, lockedIds };
  }

  const listingFieldIds: string[] = [];
  const lockFieldIds: string[] = [];
  let cursor: string | undefined;

  for (let page = 0; page < 4; page += 1) {
    const res = await (grpcClient as any)
      .listDynamicFields?.({ parentId: cleanKioskId, cursor })
      .catch(() => null);
    const entries = (res?.dynamicFields || []) as Array<{
      fieldId?: string;
      childId?: string;
      valueType?: string;
      name?: { type?: string };
    }>;

    for (const df of entries) {
      const nameType = String(df.name?.type || '');
      if (nameType.endsWith('::kiosk::Item') && df.childId && df.valueType) {
        const cleanId = df.childId.trim().toLowerCase();
        items.set(cleanId, {
          nftId: df.childId.trim(),
          nftType: normalizeMoveTypeTag(df.valueType),
        });
      } else if (nameType.endsWith('::kiosk::Listing') && df.fieldId) {
        listingFieldIds.push(df.fieldId);
      } else if (nameType.endsWith('::kiosk::Lock') && df.fieldId) {
        lockFieldIds.push(df.fieldId);
      }
    }

    if (!res?.hasNextPage || !res?.cursor) break;
    cursor = res.cursor;
  }

  const detailIds = [...listingFieldIds, ...lockFieldIds].slice(0, 80);
  if (detailIds.length > 0) {
    const objsRes = await grpcClient
      .getObjects({ objectIds: detailIds, include: { json: true } })
      .catch(() => null);

    for (const obj of objsRes?.objects || []) {
      if (!obj || obj instanceof Error || !('json' in obj)) continue;
      const objType = String((obj as any).type || '');
      const j = ((obj as any).json || {}) as Record<string, any>;
      const nameObj = (j.name || {}) as Record<string, any>;
      const itemId = String(nameObj.id || '').trim();
      if (!itemId) continue;

      if (objType.includes('::kiosk::Listing')) {
        const priceStr = String(j.value ?? '0').trim();
        const isExclusive = Boolean(nameObj.is_exclusive);
        if (/^\d+$/.test(priceStr)) {
          listings.set(itemId.toLowerCase(), {
            nftId: itemId,
            priceMist: priceStr,
            isExclusive,
          });
        }
      } else if (objType.includes('::kiosk::Lock') && j.value === true) {
        lockedIds.add(itemId.toLowerCase());
      }
    }
  }

  return { kioskId: cleanKioskId, items, listings, lockedIds };
}

async function hydrateObjectsMap(
  objectIds: string[],
  grpcClient: SuiGrpcClient = gasStationClient
): Promise<Map<string, ReturnType<typeof extractNftDisplayAndTraits>>> {
  const unique = Array.from(
    new Set(objectIds.map((id) => id.trim()).filter((id) => /^0x[0-9a-fA-F]{16,}$/.test(id)))
  ).slice(0, 40);
  const out = new Map<string, ReturnType<typeof extractNftDisplayAndTraits>>();
  if (unique.length === 0) return out;

  const res = await grpcClient
    .getObjects({ objectIds: unique, include: { display: true, json: true } })
    .catch(() => null);

  for (const obj of res?.objects || []) {
    if (obj && !(obj instanceof Error) && 'objectId' in obj) {
      const parsed = extractNftDisplayAndTraits(obj as Record<string, any>);
      if (parsed.objectId) {
        out.set(parsed.objectId.toLowerCase(), parsed);
      }
    }
  }
  return out;
}

async function scanActiveNetworkItemListedEvents(params: {
  specificNftType?: string | null;
  pages?: number;
  suiPriceUsd: number;
  grpcClient?: SuiGrpcClient;
}): Promise<ParsedKioskNftEvent[]> {
  const client = params.grpcClient || gasStationClient;
  const pages = Math.max(1, Math.min(4, params.pages ?? 2));
  const { response: cpResp } = await client.ledgerService.getCheckpoint({
    checkpointId: { oneofKind: undefined },
  });
  const tip = cpResp.checkpoint?.sequenceNumber ?? 0n;
  const startCheckpoint = tip > 4_000_000n ? tip - 4_000_000n : 0n;

  const cleanType = params.specificNftType ? normalizeMoveTypeTag(params.specificNftType) : null;
  const baseEventType = cleanType
    ? `${SUI_FRAMEWORK_PKG_PADDED}::kiosk::ItemListed<${cleanType}>`
    : `${SUI_FRAMEWORK_PKG_PADDED}::kiosk::ItemListed`;

  const literals: Array<any> = [
    {
      negated: false,
      predicate: {
        oneofKind: 'eventType' as const,
        eventType: { eventType: baseEventType },
      },
    },
  ];
  if (!cleanType) {
    for (const ignored of IGNORED_ZERO_PRICE_KIOSK_TYPES) {
      literals.push({
        negated: true,
        predicate: {
          oneofKind: 'eventType' as const,
          eventType: {
            eventType: `${SUI_FRAMEWORK_PKG_PADDED}::kiosk::ItemListed<${ignored}>`,
          },
        },
      });
    }
  }

  let before: Uint8Array | undefined;
  const collected: ParsedKioskNftEvent[] = [];

  for (let page = 0; page < pages; page += 1) {
    const call = client.ledgerService.listEvents(
      {
        readMask: {
          paths: ['package_id', 'sender', 'event_type', 'json', 'checkpoint', 'transaction_digest', 'event_index'],
        },
        startCheckpoint,
        filter: { terms: [{ literals }] },
        options: {
          limit: 50,
          ordering: 1, // newest first
          ...(before ? { before } : {}),
        },
      },
      { abort: AbortSignal.timeout(4_500) }
    );

    let cursor: Uint8Array | undefined;
    for await (const frame of call.responses) {
      if (frame.watermark?.cursor && frame.watermark.cursor.length > 0) {
        cursor = frame.watermark.cursor;
      }
      if (frame.event) {
        const parsed = parseKioskNftEvent(
          {
            eventType: frame.event.eventType,
            packageId: frame.event.packageId,
            sender: frame.event.sender,
            json: frame.event.json,
            checkpoint: frame.event.checkpoint,
            transactionDigest: frame.event.transactionDigest,
            eventIndex: frame.event.eventIndex,
          },
          params.suiPriceUsd
        );
        if (parsed && !isNonNftProtocolObjectType(parsed.nftType) && BigInt(parsed.priceMist) > 0n) {
          collected.push(parsed);
        }
      }
    }
    if (!cursor || collected.length >= 40) break;
    before = cursor;
  }

  return collected;
}

async function fetchTradePortActiveListingsIfConfigured(params: {
  search?: string;
  limit: number;
  network: 'mainnet' | 'testnet';
  fetchFn: PriceFetchFn;
  tradePortCreds?: { apiKey?: string; apiUser?: string };
}): Promise<Array<{ nftId: string; kioskId: string; nftType?: string; priceMist?: string }>> {
  // TradePort GraphQL indexes Sui Mainnet; only query it when active network is mainnet and creds exist.
  if (params.network !== 'mainnet') return [];
  const apiKey = (params.tradePortCreds?.apiKey ?? process.env.TRADEPORT_API_KEY ?? '').trim();
  const apiUser = (params.tradePortCreds?.apiUser ?? process.env.TRADEPORT_API_USER ?? '').trim();
  if (!apiKey || !apiUser) return [];

  const res = await params
    .fetchFn(TRADEPORT_GRAPHQL_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'x-api-user': apiUser,
      },
      body: JSON.stringify({
        query: `query ActiveListings($limit: Int!) {
          sui {
            listings(where: { listed: { _eq: true } }, order_by: { block_time: desc }, limit: $limit) {
              price
              market_name
              nft {
                token_id
                name
                collection { slug title }
              }
              nonce
            }
          }
        }`,
        variables: { limit: Math.min(20, params.limit) },
      }),
      signal: AbortSignal.timeout(4_000),
    })
    .catch(() => null);

  if (!res?.ok) return [];
  const json = (await res.json().catch(() => null)) as any;
  const rows = json?.data?.sui?.listings;
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((r: any) => typeof r?.nft?.token_id === 'string' && typeof r?.nonce === 'string' && r.nonce.startsWith('0x'))
    .map((r: any) => ({
      nftId: String(r.nft.token_id),
      kioskId: String(r.nonce),
      priceMist: r.price ? String(r.price) : undefined,
    }));
}

function buildVerifiedListingRecord(params: {
  nftId: string;
  sellerKioskId: string;
  nftType: string;
  priceMist: bigint;
  isExclusive: boolean;
  display?: ReturnType<typeof extractNftDisplayAndTraits> | null;
  policy: ResolvedExternalTransferPolicy | null;
  suiPriceUsd: number;
  network: 'mainnet' | 'testnet';
  source: 'sui-kiosk-onchain' | 'tradeport-indexer';
}): VerifiedExternalKioskListing {
  const { slug, title } = deriveCollectionLabelFromMoveType(params.nftType);
  const priceSui = mistToSui(params.priceMist);
  const royaltyMist = params.policy
    ? computeExternalPolicyRoyaltyMist(params.priceMist, params.policy)
    : 0n;
  const royaltySui = mistToSui(royaltyMist);
  const totalCostMist = params.priceMist + royaltyMist;
  const totalCostSui = mistToSui(totalCostMist);
  const suiscanBase = `https://suiscan.xyz/${params.network}`;
  const shortId = `${params.nftId.slice(0, 6)}…${params.nftId.slice(-4)}`;

  return {
    nftId: params.nftId,
    sellerKioskId: params.sellerKioskId,
    nftType: normalizeMoveTypeTag(params.nftType),
    collectionSlug: slug,
    collectionTitle: title,
    name: params.display?.name || `${title} (${shortId})`,
    description: params.display?.description || `${title} listed on Sui Kiosk`,
    imageUrl: params.display?.imageUrl || null,
    projectUrl: params.display?.projectUrl || null,
    creator: params.display?.creator || null,
    traits: params.display?.traits || [],
    priceMist: params.priceMist.toString(),
    priceSui,
    priceUsd: params.suiPriceUsd > 0 ? Number((priceSui * params.suiPriceUsd).toFixed(2)) : 0,
    royaltyBps: params.policy?.royaltyBps ?? 0,
    royaltyPct: Number(((params.policy?.royaltyBps ?? 0) / 100).toFixed(2)),
    royaltyMist: royaltyMist.toString(),
    royaltySui,
    totalCostMist: totalCostMist.toString(),
    totalCostSui,
    totalCostUsd:
      params.suiPriceUsd > 0 ? Number((totalCostSui * params.suiPriceUsd).toFixed(2)) : 0,
    transferPolicyId: params.policy?.policyId ?? null,
    requiresKioskLock: Boolean(params.policy?.requiresKioskLock),
    autoSettleSupported: Boolean(params.policy ? params.policy.supportedForAutoSettlement : false),
    unsupportedRules: params.policy
      ? params.policy.unsupportedRules
      : ['No on-chain TransferPolicy<T> discovered'],
    isExclusive: params.isExclusive,
    isExternal: true,
    source: params.source,
    network: params.network,
    suiscanObjectUrl: `${suiscanBase}/object/${params.nftId}`,
    suiscanKioskUrl: `${suiscanBase}/object/${params.sellerKioskId}`,
  };
}

let cachedDefaultListings: { atMs: number; listings: VerifiedExternalKioskListing[] } | null = null;
const DEFAULT_LISTINGS_CACHE_TTL_MS = 20_000;

export function clearExternalListingsCache(): void {
  cachedDefaultListings = null;
}

/**
 * Discovers live external Sui Kiosk listings on the active `SUI_NETWORK` (Testnet or Mainnet),
 * verifies every candidate directly against its seller Kiosk's on-chain `0x2::kiosk::Listing`
 * dynamic field (filtering out already-sold or delisted items), hydrates Display V2 metadata,
 * and resolves each collection's `TransferPolicy<T>` royalty & lock rules.
 */
export async function discoverVerifiedExternalKioskListings(opts?: {
  nftType?: string;
  sellerKioskId?: string;
  search?: string;
  limit?: number;
  excludeNftIds?: Set<string>;
  suiPriceUsd?: number;
  bypassCache?: boolean;
  deps?: ExternalKioskIndexerDeps;
}): Promise<{
  network: 'mainnet' | 'testnet';
  suiPriceUsd: number;
  listings: VerifiedExternalKioskListing[];
}> {
  const deps = opts?.deps;
  const network = getActiveNetwork(deps?.network);
  const fetchFn = deps?.fetchFn || globalThis.fetch.bind(globalThis);
  const limit = Math.max(1, Math.min(30, opts?.limit ?? 15));
  const suiPriceUsd =
    typeof opts?.suiPriceUsd === 'number' && opts.suiPriceUsd > 0
      ? opts.suiPriceUsd
      : (await fetchRealtimeSuiPrice({ currency: 'USD', fetchFn }).catch(() => null))?.priceUsd || 0;

  const isDefaultUnfiltered =
    !opts?.nftType?.trim() &&
    !opts?.sellerKioskId?.trim() &&
    !opts?.search?.trim() &&
    !opts?.bypassCache &&
    !deps;

  if (
    isDefaultUnfiltered &&
    cachedDefaultListings &&
    Date.now() - cachedDefaultListings.atMs < DEFAULT_LISTINGS_CACHE_TTL_MS
  ) {
    const filtered = opts?.excludeNftIds?.size
      ? cachedDefaultListings.listings.filter((l) => !opts.excludeNftIds!.has(l.nftId.toLowerCase()))
      : cachedDefaultListings.listings;
    return { network, suiPriceUsd, listings: filtered.slice(0, limit) };
  }

  const client = deps?.grpcClient || gasStationClient;
  const inspectFn = deps?.inspectKiosk || ((k: string) => inspectKioskDynamicFields(k, client));
  const hydrateFn = deps?.hydrateObjects || ((ids: string[]) => hydrateObjectsMap(ids, client));
  const resolvePolicyFn =
    deps?.resolvePolicy ||
    ((t: string) => resolveExternalTransferPolicy(t, { deps: deps?.policyDeps }));

  // Candidate pairs (kioskId -> source)
  const candidateKiosks = new Map<string, 'sui-kiosk-onchain' | 'tradeport-indexer'>();
  const specificNftType = opts?.nftType?.trim() ? normalizeMoveTypeTag(opts.nftType.trim()) : null;

  if (opts?.sellerKioskId?.trim()) {
    candidateKiosks.set(opts.sellerKioskId.trim().toLowerCase(), 'sui-kiosk-onchain');
  } else {
    const [events, tpListings] = await Promise.all([
      (deps?.scanListedEvents
        ? deps.scanListedEvents({ specificNftType, pages: 2, suiPriceUsd })
        : scanActiveNetworkItemListedEvents({ specificNftType, pages: 2, suiPriceUsd, grpcClient: client })
      ).catch(() => []),
      fetchTradePortActiveListingsIfConfigured({
        search: opts?.search,
        limit,
        network,
        fetchFn,
        tradePortCreds: deps?.tradePortCreds,
      }).catch(() => []),
    ]);

    for (const tp of tpListings) {
      if (tp.kioskId) candidateKiosks.set(tp.kioskId.toLowerCase(), 'tradeport-indexer');
    }
    for (const ev of events) {
      if (ev.kioskId && !candidateKiosks.has(ev.kioskId.toLowerCase())) {
        candidateKiosks.set(ev.kioskId.toLowerCase(), 'sui-kiosk-onchain');
      }
      if (candidateKiosks.size >= 12) break;
    }
  }

  const kioskEntries = Array.from(candidateKiosks.entries()).slice(0, 12);
  const snapshots = await Promise.all(
    kioskEntries.map(async ([kioskId, source]) => ({
      source,
      snap: await inspectFn(kioskId).catch(() => null),
    }))
  );

  // Extract LIVE active public listings verified straight from each Kiosk's dynamic fields
  const rawActive: Array<{
    nftId: string;
    sellerKioskId: string;
    nftType: string;
    priceMist: bigint;
    isExclusive: boolean;
    source: 'sui-kiosk-onchain' | 'tradeport-indexer';
  }> = [];
  const seenNfts = new Set<string>();

  for (const { source, snap } of snapshots) {
    if (!snap) continue;
    for (const [nftIdLower, listing] of snap.listings.entries()) {
      if (listing.isExclusive) continue; // public buyable listings only
      if (seenNfts.has(nftIdLower)) continue;
      if (opts?.excludeNftIds?.has(nftIdLower)) continue;
      const itemMeta = snap.items.get(nftIdLower);
      if (!itemMeta || isNonNftProtocolObjectType(itemMeta.nftType)) continue;
      if (specificNftType && itemMeta.nftType.toLowerCase() !== specificNftType.toLowerCase()) {
        continue;
      }
      let priceMist = 0n;
      try {
        priceMist = BigInt(listing.priceMist);
      } catch {
        continue;
      }
      if (priceMist <= 0n) continue;
      seenNfts.add(nftIdLower);
      rawActive.push({
        nftId: itemMeta.nftId,
        sellerKioskId: snap.kioskId,
        nftType: itemMeta.nftType,
        priceMist,
        isExclusive: false,
        source,
      });
    }
  }

  if (rawActive.length === 0) {
    if (isDefaultUnfiltered) {
      cachedDefaultListings = { atMs: Date.now(), listings: [] };
    }
    return { network, suiPriceUsd, listings: [] };
  }

  // Hydrate Display V2 + resolve TransferPolicy<T> in parallel across unique NFT types
  const uniqueTypes = Array.from(new Set(rawActive.map((r) => r.nftType)));
  const [displayMap, policyEntries] = await Promise.all([
    hydrateFn(rawActive.slice(0, 35).map((r) => r.nftId)).catch(() => new Map()),
    Promise.all(
      uniqueTypes.slice(0, 12).map(async (t) => [
        t.toLowerCase(),
        await resolvePolicyFn(t).catch(() => null),
      ] as const)
    ),
  ]);
  const policyByType = new Map<string, ResolvedExternalTransferPolicy | null>(policyEntries);

  const searchNeedle = (opts?.search || '').trim().toLowerCase();
  const verified = rawActive
    .map((r) =>
      buildVerifiedListingRecord({
        nftId: r.nftId,
        sellerKioskId: r.sellerKioskId,
        nftType: r.nftType,
        priceMist: r.priceMist,
        isExclusive: r.isExclusive,
        display: displayMap.get(r.nftId.toLowerCase()) || null,
        policy: policyByType.get(r.nftType.toLowerCase()) ?? null,
        suiPriceUsd,
        network,
        source: r.source,
      })
    )
    .filter((item) => {
      if (!searchNeedle) return true;
      return (
        item.name.toLowerCase().includes(searchNeedle) ||
        item.collectionTitle.toLowerCase().includes(searchNeedle) ||
        item.collectionSlug.toLowerCase().includes(searchNeedle) ||
        item.nftType.toLowerCase().includes(searchNeedle) ||
        item.nftId.toLowerCase() === searchNeedle
      );
    })
    .sort((a, b) => a.totalCostSui - b.totalCostSui);

  if (isDefaultUnfiltered) {
    cachedDefaultListings = { atMs: Date.now(), listings: verified };
  }

  return {
    network,
    suiPriceUsd,
    listings: verified.slice(0, limit),
  };
}

/**
 * Verifies a single external Sui Kiosk listing live on-chain before purchase (checks active
 * `0x2::kiosk::Listing` dynamic field, hydrates Display V2, and resolves `TransferPolicy<T>`).
 */
export async function verifySingleExternalKioskListing(params: {
  nftId: string;
  sellerKioskId?: string | null;
  nftType?: string | null;
  suiPriceUsd?: number;
  deps?: ExternalKioskIndexerDeps;
}): Promise<{
  listing: VerifiedExternalKioskListing;
  policy: ResolvedExternalTransferPolicy | null;
} | null> {
  const cleanNftId = params.nftId.trim();
  if (!/^0x[0-9a-fA-F]{16,}$/.test(cleanNftId)) return null;

  const deps = params.deps;
  const network = getActiveNetwork(deps?.network);
  const client = deps?.grpcClient || gasStationClient;
  const inspectFn = deps?.inspectKiosk || ((k: string) => inspectKioskDynamicFields(k, client));
  const hydrateFn = deps?.hydrateObjects || ((ids: string[]) => hydrateObjectsMap(ids, client));
  const resolvePolicyFn =
    deps?.resolvePolicy ||
    ((t: string) => resolveExternalTransferPolicy(t, { deps: deps?.policyDeps }));
  const fetchFn = deps?.fetchFn || globalThis.fetch.bind(globalThis);
  const suiPriceUsd =
    typeof params.suiPriceUsd === 'number' && params.suiPriceUsd > 0
      ? params.suiPriceUsd
      : (await fetchRealtimeSuiPrice({ currency: 'USD', fetchFn }).catch(() => null))?.priceUsd || 0;

  let sellerKioskId = params.sellerKioskId?.trim() || '';
  let resolvedNftType = params.nftType?.trim() ? normalizeMoveTypeTag(params.nftType.trim()) : '';

  // If sellerKioskId was omitted, locate it via recent ItemListed events or cached verified listings
  if (!sellerKioskId) {
    const cachedHit = cachedDefaultListings?.listings.find(
      (l) => l.nftId.toLowerCase() === cleanNftId.toLowerCase()
    );
    if (cachedHit) {
      sellerKioskId = cachedHit.sellerKioskId;
      if (!resolvedNftType) resolvedNftType = cachedHit.nftType;
    } else {
      const recent = await (deps?.scanListedEvents
        ? deps.scanListedEvents({ specificNftType: resolvedNftType || null, pages: 2, suiPriceUsd })
        : scanActiveNetworkItemListedEvents({
            specificNftType: resolvedNftType || null,
            pages: 2,
            suiPriceUsd,
            grpcClient: client,
          })
      ).catch(() => []);
      const evHit = recent.find((e) => e.nftId.toLowerCase() === cleanNftId.toLowerCase());
      if (evHit) {
        sellerKioskId = evHit.kioskId;
        if (!resolvedNftType) resolvedNftType = evHit.nftType;
      }
    }
  }

  if (!sellerKioskId) return null;

  const snap = await inspectFn(sellerKioskId).catch(() => null);
  if (!snap) return null;

  const listingEntry = snap.listings.get(cleanNftId.toLowerCase());
  const itemEntry = snap.items.get(cleanNftId.toLowerCase());
  if (!listingEntry || !itemEntry) return null;

  const nftType = resolvedNftType || itemEntry.nftType;
  const priceMist = BigInt(listingEntry.priceMist);
  if (priceMist <= 0n) return null;

  const [displayMap, policy] = await Promise.all([
    hydrateFn([cleanNftId]).catch(() => new Map()),
    resolvePolicyFn(nftType).catch(() => null),
  ]);

  const listing = buildVerifiedListingRecord({
    nftId: itemEntry.nftId,
    sellerKioskId: snap.kioskId,
    nftType,
    priceMist,
    isExclusive: listingEntry.isExclusive,
    display: displayMap.get(cleanNftId.toLowerCase()) || null,
    policy,
    suiPriceUsd,
    network,
    source: 'sui-kiosk-onchain',
  });

  return { listing, policy };
}

/**
 * Syncs ALL external Sui NFTs owned by a user — both directly inside their `IIdentityV2` vault
 * (`AddressOwner(identityId)`) AND held/locked/listed inside their personal Sui Kiosk — filtering
 * out Coins, protocol caps, and NFTs already tracked in `platform_nfts`.
 */
export async function syncUserExternalOwnedNfts(params: {
  ownerIdentityId: string;
  ownerKioskId?: string | null;
  excludeNftIds?: Set<string>;
  suiPriceUsd?: number;
  deps?: ExternalKioskIndexerDeps;
}): Promise<SyncedExternalOwnedNft[]> {
  const deps = params.deps;
  const network = getActiveNetwork(deps?.network);
  const client = deps?.grpcClient || gasStationClient;
  const inspectFn = deps?.inspectKiosk || ((k: string) => inspectKioskDynamicFields(k, client));
  const hydrateFn = deps?.hydrateObjects || ((ids: string[]) => hydrateObjectsMap(ids, client));
  const listOwnedFn =
    deps?.listOwnedObjects ||
    (async (ownerAddr: string) => {
      const res = await client
        .listOwnedObjects({ owner: ownerAddr, include: { display: true, json: true } })
        .catch(() => ({ objects: [] as any[] }));
      return (res.objects || []) as Array<Record<string, any>>;
    });

  const suiPriceUsd = params.suiPriceUsd ?? 0;
  const suiscanBase = `https://suiscan.xyz/${network}`;
  const excludeSet = params.excludeNftIds || new Set<string>();

  const [ownedRaw, kioskSnap] = await Promise.all([
    listOwnedFn(params.ownerIdentityId).catch(() => []),
    params.ownerKioskId?.trim()
      ? inspectFn(params.ownerKioskId.trim()).catch(() => null)
      : Promise.resolve(null),
  ]);

  const out: SyncedExternalOwnedNft[] = [];
  const seen = new Set<string>();

  // 1. Direct vault-owned external Sui NFTs (`AddressOwner(ownerIdentityId)`)
  for (const rawObj of ownedRaw) {
    const objId = String(rawObj?.objectId || '').trim();
    const objType = String(rawObj?.type || '').trim();
    if (!objId || isNonNftProtocolObjectType(objType)) continue;
    const lowerId = objId.toLowerCase();
    if (excludeSet.has(lowerId) || seen.has(lowerId)) continue;

    const parsed = extractNftDisplayAndTraits(rawObj);
    // Skip non-NFT utility structs that have neither Display metadata nor traits
    if (!parsed.name && !parsed.imageUrl && parsed.traits.length === 0) continue;

    seen.add(lowerId);
    const { slug, title } = deriveCollectionLabelFromMoveType(objType);
    const shortId = `${objId.slice(0, 6)}…${objId.slice(-4)}`;
    out.push({
      nftId: objId,
      nftType: normalizeMoveTypeTag(objType),
      collectionSlug: slug,
      collectionTitle: title,
      name: parsed.name || `${title} (${shortId})`,
      description: parsed.description || `${title} on Sui`,
      imageUrl: parsed.imageUrl,
      projectUrl: parsed.projectUrl,
      creator: parsed.creator,
      traits: parsed.traits,
      custodyState: 'WALLET',
      kioskId: null,
      listedPriceMist: null,
      listedPriceSui: null,
      listedPriceUsd: null,
      isExternal: true,
      network,
      suiscanUrl: `${suiscanBase}/object/${objId}`,
    });
  }

  // 2. External NFTs sitting inside the user's personal Sui Kiosk
  if (kioskSnap && kioskSnap.items.size > 0) {
    const externalKioskItems: Array<{ nftId: string; nftType: string }> = [];
    for (const [lowerId, item] of kioskSnap.items.entries()) {
      if (excludeSet.has(lowerId) || seen.has(lowerId)) continue;
      if (isNonNftProtocolObjectType(item.nftType)) continue;
      externalKioskItems.push(item);
    }
    if (externalKioskItems.length > 0) {
      const displayMap = await hydrateFn(externalKioskItems.map((x) => x.nftId)).catch(
        () => new Map()
      );
      for (const item of externalKioskItems) {
        const lowerId = item.nftId.toLowerCase();
        seen.add(lowerId);
        const disp = displayMap.get(lowerId);
        const listing = kioskSnap.listings.get(lowerId);
        const isLocked = kioskSnap.lockedIds.has(lowerId);
        const custodyState: SyncedExternalOwnedNft['custodyState'] = listing
          ? listing.isExclusive
            ? 'EXCLUSIVE_LISTED'
            : 'LISTED'
          : isLocked
            ? 'KIOSK_LOCKED'
            : 'KIOSK_PLACED';
        const priceMist = listing ? BigInt(listing.priceMist) : null;
        const priceSui = priceMist !== null ? mistToSui(priceMist) : null;
        const { slug, title } = deriveCollectionLabelFromMoveType(item.nftType);
        const shortId = `${item.nftId.slice(0, 6)}…${item.nftId.slice(-4)}`;

        out.push({
          nftId: item.nftId,
          nftType: item.nftType,
          collectionSlug: slug,
          collectionTitle: title,
          name: disp?.name || `${title} (${shortId})`,
          description: disp?.description || `${title} in Sui Kiosk`,
          imageUrl: disp?.imageUrl || null,
          projectUrl: disp?.projectUrl || null,
          creator: disp?.creator || null,
          traits: disp?.traits || [],
          custodyState,
          kioskId: kioskSnap.kioskId,
          listedPriceMist: priceMist !== null ? priceMist.toString() : null,
          listedPriceSui: priceSui,
          listedPriceUsd:
            priceSui !== null && suiPriceUsd > 0
              ? Number((priceSui * suiPriceUsd).toFixed(2))
              : null,
          isExternal: true,
          network,
          suiscanUrl: `${suiscanBase}/object/${item.nftId}`,
        });
      }
    }
  }

  return out;
}
