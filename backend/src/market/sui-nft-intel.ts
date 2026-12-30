import { SuiGrpcClient } from '@mysten/sui/grpc';
import { createResilientSuiGrpcFetch } from '../utils/sui-grpc-fetch.js';
import { gasStationClient } from '../gas-station/gas-station.service.js';
import { fetchRealtimeSuiPrice, type PriceFetchFn } from '../price/sui-price.js';
import { unwrapProtobufOrJsonValue } from '../vault-worker/vault-event-listener.service.js';
import { resolvePlatformRecipient } from '../suins_match.js';

const SUI_MAINNET_GRPC_URL = 'https://fullnode.mainnet.sui.io:443';
const TRADEPORT_GRAPHQL_URL = 'https://api.indexer.xyz/graphql';
const SUI_FRAMEWORK_PKG_PADDED =
  '0x0000000000000000000000000000000000000000000000000000000000000002';

// High-frequency 0-price gaming equip/unequip Kiosk types excluded by default so real NFT trades surface
export const IGNORED_ZERO_PRICE_KIOSK_TYPES: readonly string[] = [
  '0x427af9b0d1cc5145a5112bd5b473dd615d48b5389de296eb7c512afdec160e1d::character::Character',
  '0x427af9b0d1cc5145a5112bd5b473dd615d48b5389de296eb7c512afdec160e1d::item::Item',
];

export interface CuratedSuiNftCollection {
  slug: string;
  title: string;
  nftType?: string;
  category: 'PFP' | 'Gaming' | 'Identity' | 'Utility';
  description: string;
}

export const CURATED_SUI_NFT_COLLECTIONS: readonly CuratedSuiNftCollection[] = [
  {
    slug: 'suifrens',
    title: 'SuiFrens (Capy & Bullshark)',
    nftType: '0xee496a0cc04d06a345982ba6697c90c619020de9e274408c7819f787ff66e1a1::suifrens::SuiFren',
    category: 'PFP',
    description: 'Flagship Mysten Labs dynamic on-chain SuiFrens collectibles on Sui.',
  },
  {
    slug: 'prime-machin',
    title: 'Prime Machin (Studio Mirai)',
    category: 'PFP',
    description: 'Iconic 3,333 sci-fi mecha art PFP collection on Sui Kiosk by Studio Mirai.',
  },
  {
    slug: 'rootlets',
    title: 'Rootlets',
    category: 'PFP',
    description: 'Premier Sui community PFP collection by Suilend & PiggyBank ecosystem.',
  },
  {
    slug: 'fuddies',
    title: 'Fuddies',
    category: 'PFP',
    description: 'OG Sui genesis owl PFP collection traded across TradePort and Sui Kiosks.',
  },
  {
    slug: 'delorean',
    title: 'DeLorean Time Capsule / Motor',
    category: 'Utility',
    description: 'Official DeLorean Labs automotive & RWA collectibles minted natively on Sui.',
  },
  {
    slug: 'doubleup-citizen',
    title: 'DoubleUp Citizen',
    category: 'Utility',
    description: 'Revenue-sharing & DeFi-integrated NFT collection in the Sui ecosystem.',
  },
  {
    slug: 'suins',
    title: 'SuiNS Domain Names (.sui)',
    nftType:
      '0xd22b24490e0bae52676651b4f56660a5ff8022a2576e0089f79b3c88d44e08f0::suins_registration::SuinsRegistration',
    category: 'Identity',
    description: 'On-chain .sui name service registration NFTs.',
  },
];

let mainnetGrpcClientSingleton: SuiGrpcClient | null = null;
function getMainnetGrpcClient(): SuiGrpcClient {
  if (!mainnetGrpcClientSingleton) {
    mainnetGrpcClientSingleton = new SuiGrpcClient({
      baseUrl: SUI_MAINNET_GRPC_URL,
      network: 'mainnet',
      fetch: createResilientSuiGrpcFetch(),
    });
  }
  return mainnetGrpcClientSingleton;
}

export type KioskNftEventKind = 'SALE' | 'LIST' | 'DELIST';

export interface ParsedKioskNftEvent {
  eventKind: KioskNftEventKind;
  nftType: string;
  collectionSlug: string;
  collectionTitle: string;
  nftId: string;
  kioskId: string;
  priceMist: string;
  priceSui: number;
  priceUsd: number;
  actorAddress: string;
  marketplacePackage: string | null;
  checkpoint: string | null;
  txDigest: string;
  eventIndex: number;
  nftName?: string | null;
  imageUrl?: string | null;
  suiscanTxUrl: string;
  suiscanObjectUrl: string;
}

export interface NftSweepSummary {
  txDigest: string;
  buyerAddress: string;
  nftType: string;
  collectionTitle: string;
  itemsSwept: number;
  totalSweepSui: number;
  totalSweepUsd: number;
  averageItemSui: number;
  nftIds: string[];
  suiscanTxUrl: string;
}

export interface SuiNftCollectionMarketRow {
  slug: string;
  title: string;
  nftType: string | null;
  lowestAskSui: number | null;
  lowestAskUsd: number | null;
  lastSaleSui: number | null;
  lastSaleUsd: number | null;
  highSaleSui: number | null;
  observedVolumeSui: number;
  observedVolumeUsd: number;
  salesCount: number;
  listingsCount: number;
  supply: number | null;
  imageUrl: string | null;
  sampleNftId: string | null;
  source: 'sui-kiosk-onchain' | 'tradeport-indexer';
}

export function deriveCollectionLabelFromMoveType(nftType: string): {
  slug: string;
  title: string;
} {
  const clean = nftType.trim();
  const matchedCurated = CURATED_SUI_NFT_COLLECTIONS.find(
    (c) => c.nftType && clean.toLowerCase().startsWith(c.nftType.toLowerCase())
  );
  if (matchedCurated) {
    return { slug: matchedCurated.slug, title: matchedCurated.title };
  }

  const baseType = clean.split('<')[0]!;
  const parts = baseType.split('::');
  const mod = parts[1] || 'nft';
  const struct = parts[2] || 'Item';
  const rawLabel =
    struct.toLowerCase() === 'nft' || struct.toLowerCase() === 'item'
      ? mod
      : `${mod} ${struct}`;
  const words = rawLabel
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const title = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  const slug = words.join('-').toLowerCase();
  return { slug: slug || 'sui-nft', title: title || 'Sui NFT Collection' };
}

/**
 * Parses a raw `0x2::kiosk::ItemPurchased<T>`, `ItemListed<T>`, or `ItemDelisted<T>`
 * Move event from either `SuiGrpcClient.ledgerService.listEvents` or JSON.
 */
export function parseKioskNftEvent(
  raw: {
    eventType?: string | null;
    packageId?: string | null;
    sender?: string | null;
    json?: unknown;
    checkpoint?: string | bigint | number | null;
    transactionDigest?: string | null;
    eventIndex?: number | null;
  },
  suiPriceUsd: number
): ParsedKioskNftEvent | null {
  const evType = String(raw.eventType || '').trim();
  if (!evType.includes('::kiosk::Item')) return null;

  let eventKind: KioskNftEventKind | null = null;
  if (evType.includes('::kiosk::ItemPurchased<')) eventKind = 'SALE';
  else if (evType.includes('::kiosk::ItemListed<')) eventKind = 'LIST';
  else if (evType.includes('::kiosk::ItemDelisted<')) eventKind = 'DELIST';
  if (!eventKind) return null;

  const openBracket = evType.indexOf('<');
  const closeBracket = evType.lastIndexOf('>');
  if (openBracket < 0 || closeBracket <= openBracket) return null;
  const nftType = evType.slice(openBracket + 1, closeBracket).trim();

  const jsonObj = (unwrapProtobufOrJsonValue(raw.json) || {}) as Record<string, any>;
  const nftId = String(jsonObj.id || '').trim();
  const kioskId = String(jsonObj.kiosk || '').trim();
  const priceMistStr = String(jsonObj.price ?? '0').trim();
  let priceMist = 0n;
  try {
    priceMist = BigInt(priceMistStr);
  } catch {
    priceMist = 0n;
  }

  const priceSui = Number(priceMist) / 1_000_000_000;
  const priceUsd = Number((priceSui * (suiPriceUsd || 0)).toFixed(4));
  const txDigest = String(raw.transactionDigest || '').trim();
  const { slug, title } = deriveCollectionLabelFromMoveType(nftType);

  return {
    eventKind,
    nftType,
    collectionSlug: slug,
    collectionTitle: title,
    nftId,
    kioskId,
    priceMist: priceMist.toString(),
    priceSui: Number(priceSui.toFixed(4)),
    priceUsd,
    actorAddress: String(raw.sender || '').trim(),
    marketplacePackage: raw.packageId ? String(raw.packageId) : null,
    checkpoint:
      raw.checkpoint !== undefined && raw.checkpoint !== null ? String(raw.checkpoint) : null,
    txDigest,
    eventIndex: typeof raw.eventIndex === 'number' ? raw.eventIndex : 0,
    suiscanTxUrl: txDigest ? `https://suiscan.xyz/mainnet/tx/${txDigest}` : '',
    suiscanObjectUrl: nftId ? `https://suiscan.xyz/mainnet/object/${nftId}` : '',
  };
}

/**
 * Detects multi-NFT Kiosk sweeps (transactions where a single buyer purchased >= 2 NFTs
 * in one PTB) and returns sorted sweep summaries.
 */
export function detectKioskSweeps(events: ReadonlyArray<ParsedKioskNftEvent>): NftSweepSummary[] {
  const byTx = new Map<string, ParsedKioskNftEvent[]>();
  for (const ev of events) {
    if (ev.eventKind !== 'SALE' || !ev.txDigest) continue;
    const list = byTx.get(ev.txDigest) || [];
    list.push(ev);
    byTx.set(ev.txDigest, list);
  }

  const sweeps: NftSweepSummary[] = [];
  for (const [txDigest, group] of byTx.entries()) {
    if (group.length < 2) continue;
    const first = group[0]!;
    const totalSui = group.reduce((s, x) => s + x.priceSui, 0);
    const totalUsd = group.reduce((s, x) => s + x.priceUsd, 0);
    sweeps.push({
      txDigest,
      buyerAddress: first.actorAddress,
      nftType: first.nftType,
      collectionTitle: first.collectionTitle,
      itemsSwept: group.length,
      totalSweepSui: Number(totalSui.toFixed(4)),
      totalSweepUsd: Number(totalUsd.toFixed(2)),
      averageItemSui: Number((totalSui / group.length).toFixed(4)),
      nftIds: group.map((g) => g.nftId).filter(Boolean),
      suiscanTxUrl: `https://suiscan.xyz/mainnet/tx/${txDigest}`,
    });
  }

  return sweeps.sort((a, b) => b.totalSweepSui - a.totalSweepSui || b.itemsSwept - a.itemsSwept);
}

const IGNORED_TRAIT_FIELDS = new Set([
  'id',
  'uid',
  'url',
  'img_url',
  'image_url',
  'name',
  'description',
  'link',
  'project_url',
  'creator',
]);

export function extractNftDisplayAndTraits(rawObject: Record<string, any> | null | undefined): {
  objectId: string;
  objectType: string | null;
  name: string | null;
  description: string | null;
  imageUrl: string | null;
  projectUrl: string | null;
  creator: string | null;
  ownerAddress: string | null;
  traits: Array<{ key: string; value: string }>;
} {
  const obj = rawObject || {};
  const displayOut = (obj.display?.output ||
    obj.display?.data ||
    (obj.display && typeof obj.display === 'object' ? obj.display : {})) as Record<string, any>;
  const jsonFields = (obj.json || {}) as Record<string, any>;

  const rawImg = String(
    displayOut.image_url || displayOut.img_url || jsonFields.image_url || jsonFields.url || ''
  ).trim();
  const imageUrl = rawImg.startsWith('ipfs://')
    ? `https://ipfs.io/ipfs/${rawImg.slice('ipfs://'.length)}`
    : rawImg || null;

  const traits: Array<{ key: string; value: string }> = [];
  for (const [k, v] of Object.entries(jsonFields)) {
    if (IGNORED_TRAIT_FIELDS.has(k.toLowerCase())) continue;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      const strVal = String(v).trim();
      if (strVal && strVal.length <= 64 && !strVal.startsWith('0x')) {
        traits.push({ key: k, value: strVal });
      }
    } else if (k === 'attributes' && Array.isArray(v)) {
      for (const attr of v.slice(0, 12)) {
        if (attr && typeof attr === 'object') {
          const tKey = String(attr.trait_type || attr.key || attr.name || '').trim();
          const tVal = String(attr.value ?? '').trim();
          if (tKey && tVal) traits.push({ key: tKey, value: tVal });
        }
      }
    }
  }

  const owner = obj.owner;
  const ownerAddress =
    typeof owner?.AddressOwner === 'string'
      ? owner.AddressOwner
      : typeof owner?.ObjectOwner === 'string'
        ? owner.ObjectOwner
        : typeof owner?.address === 'string'
          ? owner.address
          : null;

  return {
    objectId: String(obj.objectId || ''),
    objectType: obj.type ? String(obj.type) : null,
    name: String(displayOut.name || jsonFields.name || '').trim() || null,
    description: String(displayOut.description || jsonFields.description || '').trim() || null,
    imageUrl,
    projectUrl: String(displayOut.project_url || displayOut.link || '').trim() || null,
    creator: String(displayOut.creator || '').trim() || null,
    ownerAddress,
    traits: traits.slice(0, 14),
  };
}

// ============================================================================
// OPTIONAL TRADEPORT / INDEXER.XYZ GRAPHQL ADAPTER + ON-CHAIN SUI KIOSK SCANNER
// ============================================================================

function getTradePortHeaders(overrideCreds?: { apiKey?: string; apiUser?: string }) {
  const apiKey = (overrideCreds?.apiKey ?? process.env.TRADEPORT_API_KEY ?? '').trim();
  const apiUser = (overrideCreds?.apiUser ?? process.env.TRADEPORT_API_USER ?? '').trim();
  if (!apiKey || !apiUser) return null;
  return {
    'Content-Type': 'application/json',
    'x-api-key': apiKey,
    'x-api-user': apiUser,
  };
}

async function fetchTradePortCollectionsIfConfigured(
  limit: number,
  suiPriceUsd: number,
  fetchFn: PriceFetchFn,
  tradePortCreds?: { apiKey?: string; apiUser?: string }
): Promise<SuiNftCollectionMarketRow[] | null> {
  const headers = getTradePortHeaders(tradePortCreds);
  if (!headers) return null;

  const res = await fetchFn(TRADEPORT_GRAPHQL_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      query: `query TopSuiCollections($limit: Int!) {
        sui {
          collections(order_by: { volume: desc_nulls_last }, limit: $limit) {
            slug
            title
            semantic_slug
            floor
            volume
            supply
            cover_url
          }
        }
      }`,
      variables: { limit },
    }),
    signal: AbortSignal.timeout(4_500),
  }).catch(() => null);

  if (!res?.ok) return null;
  const json = (await res.json()) as { data?: { sui?: { collections?: Array<Record<string, any>> } } };
  const cols = json?.data?.sui?.collections;
  if (!Array.isArray(cols) || cols.length === 0) return null;

  return cols.map((c) => {
    const floorMistOrSui = Number(c.floor || 0);
    const floorSui = floorMistOrSui > 1_000_000 ? floorMistOrSui / 1e9 : floorMistOrSui;
    const volRaw = Number(c.volume || 0);
    const volSui = volRaw > 10_000_000 ? volRaw / 1e9 : volRaw;
    return {
      slug: String(c.slug || c.semantic_slug || 'sui-collection'),
      title: String(c.title || c.slug || 'Sui Collection'),
      nftType: null,
      lowestAskSui: floorSui > 0 ? Number(floorSui.toFixed(4)) : null,
      lowestAskUsd: floorSui > 0 ? Number((floorSui * suiPriceUsd).toFixed(2)) : null,
      lastSaleSui: null,
      lastSaleUsd: null,
      highSaleSui: null,
      observedVolumeSui: Number(volSui.toFixed(2)),
      observedVolumeUsd: Number((volSui * suiPriceUsd).toFixed(2)),
      salesCount: 0,
      listingsCount: 0,
      supply: typeof c.supply === 'number' ? c.supply : null,
      imageUrl: c.cover_url ? String(c.cover_url) : null,
      sampleNftId: null,
      source: 'tradeport-indexer' as const,
    };
  });
}

async function scanMainnetKioskEvents(params: {
  eventShortName: 'ItemPurchased' | 'ItemListed' | 'ItemDelisted';
  specificNftType?: string | null;
  pages?: number;
  suiPriceUsd: number;
  grpcClient?: SuiGrpcClient;
}): Promise<ParsedKioskNftEvent[]> {
  const client = params.grpcClient || getMainnetGrpcClient();
  const pages = Math.max(1, Math.min(6, params.pages ?? 4));
  const { response: cpResp } = await client.ledgerService.getCheckpoint({
    checkpointId: { oneofKind: undefined },
  });
  const tip = cpResp.checkpoint?.sequenceNumber ?? 347_300_000n;
  const startCheckpoint = tip > 1_500_000n ? tip - 1_500_000n : 0n;

  const baseEventType = params.specificNftType
    ? `${SUI_FRAMEWORK_PKG_PADDED}::kiosk::${params.eventShortName}<${params.specificNftType}>`
    : `${SUI_FRAMEWORK_PKG_PADDED}::kiosk::${params.eventShortName}`;

  const literals: Array<any> = [
    {
      negated: false,
      predicate: {
        oneofKind: 'eventType' as const,
        eventType: { eventType: baseEventType },
      },
    },
  ];

  if (!params.specificNftType) {
    for (const ignored of IGNORED_ZERO_PRICE_KIOSK_TYPES) {
      literals.push({
        negated: true,
        predicate: {
          oneofKind: 'eventType' as const,
          eventType: {
            eventType: `${SUI_FRAMEWORK_PKG_PADDED}::kiosk::${params.eventShortName}<${ignored}>`,
          },
        },
      });
    }
  }

  let before: Uint8Array | undefined;
  const collected: ParsedKioskNftEvent[] = [];

  for (let page = 0; page < pages; page++) {
    const call = client.ledgerService.listEvents(
      {
        readMask: {
          paths: [
            'package_id',
            'module',
            'sender',
            'event_type',
            'json',
            'checkpoint',
            'transaction_digest',
            'event_index',
          ],
        },
        startCheckpoint,
        filter: { terms: [{ literals }] },
        options: {
          limit: 50,
          ordering: 1, // DESCENDING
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
        if (parsed) collected.push(parsed);
      }
    }

    if (!cursor || collected.length >= 45) break;
    before = cursor;
  }

  return collected;
}

async function hydrateDisplayMetadataMap(
  objectIds: string[],
  grpcClient?: SuiGrpcClient
): Promise<Map<string, ReturnType<typeof extractNftDisplayAndTraits>>> {
  const unique = Array.from(new Set(objectIds.filter((id) => /^0x[0-9a-fA-F]{16,}$/.test(id)))).slice(
    0,
    20
  );
  const out = new Map<string, ReturnType<typeof extractNftDisplayAndTraits>>();
  if (unique.length === 0) return out;

  const client = grpcClient || getMainnetGrpcClient();
  const res = await client
    .getObjects({
      objectIds: unique,
      include: { display: true, json: true },
    })
    .catch(() => null);

  for (const item of res?.objects || []) {
    if (item && !(item instanceof Error) && 'objectId' in item) {
      const info = extractNftDisplayAndTraits(item as Record<string, any>);
      if (info.objectId) {
        out.set(info.objectId.toLowerCase(), info);
      }
    }
  }
  return out;
}

export interface SuiNftIntelDeps {
  fetchFn?: PriceFetchFn;
  scanKioskFn?: typeof scanMainnetKioskEvents;
  hydrateDisplayFn?: typeof hydrateDisplayMetadataMap;
  getNftObjectFn?: (objectId: string) => Promise<Record<string, any> | null>;
  listOwnedNftsFn?: (ownerAddress: string) => Promise<Array<ReturnType<typeof extractNftDisplayAndTraits>>>;
  tradePortCreds?: { apiKey?: string; apiUser?: string };
}

export async function monitorSuiNfts(
  options: {
    sortBy?: 'volume' | 'floor_asc' | 'floor_desc' | 'activity';
    paidOnly?: boolean;
    limit?: number;
    deps?: SuiNftIntelDeps;
  } = {}
) {
  const deps = options.deps;
  const fetchFn = deps?.fetchFn || globalThis.fetch.bind(globalThis);
  const scanFn = deps?.scanKioskFn || scanMainnetKioskEvents;
  const hydrateFn = deps?.hydrateDisplayFn || hydrateDisplayMetadataMap;
  const paidOnly = options.paidOnly ?? false;
  const limit = Math.max(3, Math.min(25, options.limit ?? 12));
  const sortBy = options.sortBy || 'volume';

  const suiQuote = await fetchRealtimeSuiPrice({ currency: 'USD', fetchFn }).catch(() => null);
  const suiPriceUsd = suiQuote?.priceUsd || 0;

  const [tpCollections, rawSales, rawListings] = await Promise.all([
    fetchTradePortCollectionsIfConfigured(limit, suiPriceUsd, fetchFn, deps?.tradePortCreds),
    scanFn({ eventShortName: 'ItemPurchased', pages: 4, suiPriceUsd }).catch(() => []),
    scanFn({ eventShortName: 'ItemListed', pages: 4, suiPriceUsd }).catch(() => []),
  ]);

  const byType = new Map<
    string,
    {
      slug: string;
      title: string;
      nftType: string;
      asksSui: number[];
      salesSui: number[];
      salesCount: number;
      listingsCount: number;
      sampleNftId: string | null;
    }
  >();

  const ingest = (ev: ParsedKioskNftEvent) => {
    if (paidOnly && ev.priceSui <= 0) return;
    const key = ev.nftType.toLowerCase();
    const entry = byType.get(key) || {
      slug: ev.collectionSlug,
      title: ev.collectionTitle,
      nftType: ev.nftType,
      asksSui: [],
      salesSui: [],
      salesCount: 0,
      listingsCount: 0,
      sampleNftId: ev.nftId || null,
    };
    if (!entry.sampleNftId && ev.nftId) entry.sampleNftId = ev.nftId;
    if (ev.eventKind === 'SALE') {
      entry.salesCount += 1;
      if (ev.priceSui > 0) entry.salesSui.push(ev.priceSui);
    } else if (ev.eventKind === 'LIST') {
      entry.listingsCount += 1;
      if (ev.priceSui > 0) entry.asksSui.push(ev.priceSui);
    }
    byType.set(key, entry);
  };

  for (const s of rawSales) ingest(s);
  for (const l of rawListings) ingest(l);

  const sampleIds = Array.from(byType.values())
    .map((x) => x.sampleNftId)
    .filter((id): id is string => Boolean(id));
  const displayMap = await hydrateFn(sampleIds).catch(() => new Map());

  const onChainCollections: SuiNftCollectionMarketRow[] = Array.from(byType.values()).map((c) => {
    const lowestAskSui = c.asksSui.length > 0 ? Math.min(...c.asksSui) : null;
    const lastSaleSui = c.salesSui.length > 0 ? c.salesSui[0]! : null;
    const highSaleSui = c.salesSui.length > 0 ? Math.max(...c.salesSui) : null;
    const volSui = c.salesSui.reduce((a, b) => a + b, 0);
    const disp = c.sampleNftId ? displayMap.get(c.sampleNftId.toLowerCase()) : undefined;

    return {
      slug: c.slug,
      title: disp?.creator ? `${c.title} (${disp.creator})` : c.title,
      nftType: c.nftType,
      lowestAskSui: lowestAskSui !== null ? Number(lowestAskSui.toFixed(4)) : null,
      lowestAskUsd:
        lowestAskSui !== null && suiPriceUsd > 0
          ? Number((lowestAskSui * suiPriceUsd).toFixed(2))
          : null,
      lastSaleSui: lastSaleSui !== null ? Number(lastSaleSui.toFixed(4)) : null,
      lastSaleUsd:
        lastSaleSui !== null && suiPriceUsd > 0
          ? Number((lastSaleSui * suiPriceUsd).toFixed(2))
          : null,
      highSaleSui: highSaleSui !== null ? Number(highSaleSui.toFixed(4)) : null,
      observedVolumeSui: Number(volSui.toFixed(4)),
      observedVolumeUsd: Number((volSui * suiPriceUsd).toFixed(2)),
      salesCount: c.salesCount,
      listingsCount: c.listingsCount,
      supply: null,
      imageUrl: disp?.imageUrl || null,
      sampleNftId: c.sampleNftId,
      source: 'sui-kiosk-onchain' as const,
    };
  });

  const merged = tpCollections && tpCollections.length > 0
    ? [...tpCollections, ...onChainCollections]
    : onChainCollections;

  merged.sort((a, b) => {
    if (sortBy === 'floor_asc') {
      return (a.lowestAskSui ?? 999_999) - (b.lowestAskSui ?? 999_999);
    }
    if (sortBy === 'floor_desc') {
      return (b.lowestAskSui ?? -1) - (a.lowestAskSui ?? -1);
    }
    if (sortBy === 'activity') {
      return b.salesCount + b.listingsCount - (a.salesCount + a.listingsCount);
    }
    return (
      b.observedVolumeSui - a.observedVolumeSui ||
      b.salesCount + b.listingsCount - (a.salesCount + a.listingsCount)
    );
  });

  const sweeps = detectKioskSweeps(rawSales);

  return {
    asOf: new Date().toISOString(),
    suiPriceUsd: suiPriceUsd || null,
    dataSource:
      tpCollections && tpCollections.length > 0
        ? 'tradeport+sui-kiosk-onchain'
        : 'sui-kiosk-onchain',
    summary: {
      sampledKioskSales: rawSales.length,
      paidKioskSales: rawSales.filter((s) => s.priceSui > 0).length,
      sampledKioskListings: rawListings.length,
      paidKioskListings: rawListings.filter((l) => l.priceSui > 0).length,
      activeCollectionsCount: merged.length,
      sweepsDetected: sweeps.length,
    },
    collections: merged.slice(0, limit),
    curatedSpotlight: CURATED_SUI_NFT_COLLECTIONS,
    recentSweeps: sweeps.slice(0, 5),
  };
}

export async function analyzeSuiNft(options: {
  target?: string;
  walletAddress?: string;
  deps?: SuiNftIntelDeps;
}) {
  const deps = options.deps;
  const fetchFn = deps?.fetchFn || globalThis.fetch.bind(globalThis);
  const scanFn = deps?.scanKioskFn || scanMainnetKioskEvents;
  const hydrateFn = deps?.hydrateDisplayFn || hydrateDisplayMetadataMap;

  const suiQuote = await fetchRealtimeSuiPrice({ currency: 'USD', fetchFn }).catch(() => null);
  const suiPriceUsd = suiQuote?.priceUsd || 0;

  // Mode 1: Wallet NFT portfolio inspection (`walletAddress` or `@username`)
  if (options.walletAddress && options.walletAddress.trim()) {
    let resolvedOwner = options.walletAddress.trim();
    if (!resolvedOwner.startsWith('0x')) {
      const resolved = await resolvePlatformRecipient(resolvedOwner).catch(() => null);
      if (resolved?.status === 'exact_onchain' && resolved.targetAddress) {
        resolvedOwner = resolved.targetAddress;
      }
    }

    const listOwnedFn =
      deps?.listOwnedNftsFn ||
      (async (ownerAddr: string) => {
        const [mainnetOwned, testnetOwned] = await Promise.all([
          getMainnetGrpcClient()
            .listOwnedObjects({ owner: ownerAddr, include: { display: true, json: true } })
            .catch(() => ({ objects: [] as any[] })),
          gasStationClient
            .listOwnedObjects({ owner: ownerAddr, include: { display: true, json: true } })
            .catch(() => ({ objects: [] as any[] })),
        ]);
        const combined = [...(mainnetOwned.objects || []), ...(testnetOwned.objects || [])];
        return combined
          .filter((o: any) => !String(o?.type || '').includes('::coin::Coin<'))
          .map((o: any) => extractNftDisplayAndTraits(o))
          .filter((o) => Boolean(o.name || o.imageUrl || o.traits.length > 0));
      });

    const ownedNfts = await listOwnedFn(resolvedOwner);
    return {
      analysisMode: 'WALLET_NFT_PORTFOLIO' as const,
      walletAddress: resolvedOwner,
      nftCount: ownedNfts.length,
      nfts: ownedNfts.slice(0, 30),
      asOf: new Date().toISOString(),
    };
  }

  const rawTarget = (options.target || 'suifrens').trim();

  // Mode 2: Single NFT Object ID inspection (`0x...` without `::`)
  if (/^0x[0-9a-fA-F]{32,64}$/.test(rawTarget) && !rawTarget.includes('::')) {
    const getObjFn =
      deps?.getNftObjectFn ||
      (async (objectId: string) => {
        const mainRes = await getMainnetGrpcClient()
          .getObject({ objectId, include: { display: true, json: true } })
          .catch(() => null);
        if (mainRes?.object) return mainRes.object as Record<string, any>;
        const testRes = await gasStationClient
          .getObject({ objectId, include: { display: true, json: true } })
          .catch(() => null);
        return (testRes?.object as Record<string, any>) || null;
      });

    const rawObj = await getObjFn(rawTarget);
    if (!rawObj) {
      throw new Error(`NFT object "${rawTarget}" was not found on Sui Mainnet or Testnet.`);
    }
    const nftDetails = extractNftDisplayAndTraits(rawObj);
    const nftType = nftDetails.objectType;

    let collectionStats: Record<string, any> | null = null;
    if (nftType && nftType.includes('::')) {
      const [sales, listings] = await Promise.all([
        scanFn({ eventShortName: 'ItemPurchased', specificNftType: nftType, pages: 2, suiPriceUsd }).catch(
          () => []
        ),
        scanFn({ eventShortName: 'ItemListed', specificNftType: nftType, pages: 2, suiPriceUsd }).catch(
          () => []
        ),
      ]);
      const paidAsks = listings.map((l) => l.priceSui).filter((p) => p > 0);
      const paidSales = sales.map((s) => s.priceSui).filter((p) => p > 0);
      const floorSui = paidAsks.length > 0 ? Math.min(...paidAsks) : null;
      collectionStats = {
        lowestAskSui: floorSui,
        lowestAskUsd: floorSui !== null ? Number((floorSui * suiPriceUsd).toFixed(2)) : null,
        recentPaidSalesCount: paidSales.length,
        lastSaleSui: paidSales[0] ?? null,
      };
    }

    return {
      analysisMode: 'SINGLE_NFT_OBJECT' as const,
      nft: {
        ...nftDetails,
        suiscanObjectUrl: `https://suiscan.xyz/mainnet/object/${nftDetails.objectId}`,
      },
      collectionContext: collectionStats,
      asOf: new Date().toISOString(),
    };
  }

  // Mode 3: Collection Analysis (by curated slug/title OR full Move struct type `0x...::mod::Name`)
  const lowerTarget = rawTarget.toLowerCase();
  const curated = CURATED_SUI_NFT_COLLECTIONS.find(
    (c) =>
      c.slug === lowerTarget ||
      c.title.toLowerCase().includes(lowerTarget) ||
      lowerTarget.includes(c.slug)
  );
  const specificType = rawTarget.includes('::') ? rawTarget : curated?.nftType || null;

  const [sales, listings] = await Promise.all([
    scanFn({
      eventShortName: 'ItemPurchased',
      specificNftType: specificType,
      pages: specificType ? 2 : 4,
      suiPriceUsd,
    }).catch(() => []),
    scanFn({
      eventShortName: 'ItemListed',
      specificNftType: specificType,
      pages: specificType ? 2 : 4,
      suiPriceUsd,
    }).catch(() => []),
  ]);

  const filterByQuery = (ev: ParsedKioskNftEvent) => {
    if (specificType) return true;
    const hay = `${ev.collectionSlug} ${ev.collectionTitle} ${ev.nftType}`.toLowerCase();
    return hay.includes(lowerTarget);
  };

  const matchedSales = sales.filter(filterByQuery);
  const matchedListings = listings.filter(filterByQuery);

  const paidSalesPrices = matchedSales
    .map((s) => s.priceSui)
    .filter((p) => p > 0)
    .sort((a, b) => a - b);
  const paidAskPrices = matchedListings
    .map((l) => l.priceSui)
    .filter((p) => p > 0)
    .sort((a, b) => a - b);

  const floorSui = paidAskPrices.length > 0 ? paidAskPrices[0]! : null;
  const medianSaleSui =
    paidSalesPrices.length > 0
      ? paidSalesPrices[Math.floor(paidSalesPrices.length / 2)]!
      : null;
  const avgSaleSui =
    paidSalesPrices.length > 0
      ? paidSalesPrices.reduce((a, b) => a + b, 0) / paidSalesPrices.length
      : null;
  const highSaleSui =
    paidSalesPrices.length > 0 ? paidSalesPrices[paidSalesPrices.length - 1]! : null;
  const lastSaleSui =
    matchedSales.find((s) => s.priceSui > 0)?.priceSui ?? null;

  const floorToSaleSpreadPct =
    floorSui !== null && lastSaleSui !== null && lastSaleSui > 0
      ? Number((((floorSui - lastSaleSui) / lastSaleSui) * 100).toFixed(2))
      : null;

  const listingPressure:
    | 'THIN_FLOOR_SELLERS_MARKET'
    | 'BALANCED_TWO_WAY'
    | 'LISTING_HEAVY_BUYERS_MARKET'
    | 'QUIET_WINDOW' =
    matchedSales.length === 0 && matchedListings.length === 0
      ? 'QUIET_WINDOW'
      : matchedSales.length > 0 && matchedListings.length <= matchedSales.length
        ? 'THIN_FLOOR_SELLERS_MARKET'
        : matchedListings.length > matchedSales.length * 2
          ? 'LISTING_HEAVY_BUYERS_MARKET'
          : 'BALANCED_TWO_WAY';

  const sampleIds = [...matchedSales, ...matchedListings]
    .map((e) => e.nftId)
    .filter(Boolean)
    .slice(0, 6);
  const displayMap = await hydrateFn(sampleIds).catch(() => new Map());
  const sampleItems = Array.from(displayMap.values()).slice(0, 4);

  return {
    analysisMode: 'NFT_COLLECTION' as const,
    collection: {
      query: rawTarget,
      slug: curated?.slug || (specificType ? deriveCollectionLabelFromMoveType(specificType).slug : lowerTarget),
      title:
        curated?.title ||
        (specificType ? deriveCollectionLabelFromMoveType(specificType).title : rawTarget),
      nftType: specificType || matchedSales[0]?.nftType || matchedListings[0]?.nftType || null,
      category: curated?.category || 'Collectible',
      description: curated?.description || null,
    },
    metrics: {
      suiPriceUsd: suiPriceUsd || null,
      lowestAskSui: floorSui !== null ? Number(floorSui.toFixed(4)) : null,
      lowestAskUsd:
        floorSui !== null && suiPriceUsd > 0 ? Number((floorSui * suiPriceUsd).toFixed(2)) : null,
      lastSaleSui: lastSaleSui !== null ? Number(lastSaleSui.toFixed(4)) : null,
      medianSaleSui: medianSaleSui !== null ? Number(medianSaleSui.toFixed(4)) : null,
      averageSaleSui: avgSaleSui !== null ? Number(avgSaleSui.toFixed(4)) : null,
      highSaleSui: highSaleSui !== null ? Number(highSaleSui.toFixed(4)) : null,
      floorToLastSaleSpreadPct: floorToSaleSpreadPct,
      sampledSalesCount: matchedSales.length,
      sampledListingsCount: matchedListings.length,
      listingPressure,
    },
    sampleItems,
    sweepsDetected: detectKioskSweeps(matchedSales),
    asOf: new Date().toISOString(),
  };
}

export async function inspectSuiNftTrades(
  options: {
    collection?: string;
    eventKind?: 'ALL' | 'SALE' | 'LIST' | 'DELIST';
    paidOnly?: boolean;
    minSuiPrice?: number;
    limit?: number;
    deps?: SuiNftIntelDeps;
  } = {}
) {
  const deps = options.deps;
  const fetchFn = deps?.fetchFn || globalThis.fetch.bind(globalThis);
  const scanFn = deps?.scanKioskFn || scanMainnetKioskEvents;
  const hydrateFn = deps?.hydrateDisplayFn || hydrateDisplayMetadataMap;

  const kindFilter = options.eventKind || 'ALL';
  const paidOnly = options.paidOnly ?? true;
  const minSui = options.minSuiPrice && options.minSuiPrice > 0 ? options.minSuiPrice : 0;
  const limit = Math.max(1, Math.min(40, options.limit ?? 15));
  const colRaw = (options.collection || '').trim();

  const curated = colRaw
    ? CURATED_SUI_NFT_COLLECTIONS.find(
        (c) =>
          c.slug === colRaw.toLowerCase() ||
          c.title.toLowerCase().includes(colRaw.toLowerCase())
      )
    : undefined;
  const specificType = colRaw.includes('::') ? colRaw : curated?.nftType || null;

  const suiQuote = await fetchRealtimeSuiPrice({ currency: 'USD', fetchFn }).catch(() => null);
  const suiPriceUsd = suiQuote?.priceUsd || 0;

  const tasks: Array<Promise<ParsedKioskNftEvent[]>> = [];
  if (kindFilter === 'ALL' || kindFilter === 'SALE') {
    tasks.push(
      scanFn({
        eventShortName: 'ItemPurchased',
        specificNftType: specificType,
        pages: specificType ? 2 : 5,
        suiPriceUsd,
      }).catch(() => [])
    );
  }
  if (kindFilter === 'ALL' || kindFilter === 'LIST') {
    tasks.push(
      scanFn({
        eventShortName: 'ItemListed',
        specificNftType: specificType,
        pages: specificType ? 2 : 5,
        suiPriceUsd,
      }).catch(() => [])
    );
  }
  if (kindFilter === 'DELIST') {
    tasks.push(
      scanFn({
        eventShortName: 'ItemDelisted',
        specificNftType: specificType,
        pages: 2,
        suiPriceUsd,
      }).catch(() => [])
    );
  }

  const batches = await Promise.all(tasks);
  let allEvents = batches.flat();

  if (colRaw && !specificType) {
    const q = colRaw.toLowerCase();
    allEvents = allEvents.filter((e) =>
      `${e.collectionSlug} ${e.collectionTitle} ${e.nftType}`.toLowerCase().includes(q)
    );
  }

  const filtered = allEvents.filter((e) => {
    if (paidOnly && e.eventKind !== 'DELIST' && e.priceSui <= 0) return false;
    if (minSui > 0 && e.priceSui < minSui) return false;
    return true;
  });

  // Sort newest checkpoint first
  filtered.sort((a, b) => Number(b.checkpoint || 0) - Number(a.checkpoint || 0));

  const topSlice = filtered.slice(0, limit);
  const displayMap = await hydrateFn(topSlice.map((e) => e.nftId)).catch(() => new Map());
  const enrichedEvents = topSlice.map((ev) => {
    const d = displayMap.get(ev.nftId.toLowerCase());
    return {
      ...ev,
      nftName: d?.name || null,
      imageUrl: d?.imageUrl || null,
    };
  });

  const salesOnly = filtered.filter((e) => e.eventKind === 'SALE');
  const listingsOnly = filtered.filter((e) => e.eventKind === 'LIST');
  const salesVolumeSui = salesOnly.reduce((s, e) => s + e.priceSui, 0);
  const highestSaleSui = salesOnly.length > 0 ? Math.max(...salesOnly.map((s) => s.priceSui)) : 0;
  const sweeps = detectKioskSweeps(salesOnly);

  return {
    filtersApplied: {
      collection: colRaw || null,
      eventKind: kindFilter,
      paidOnly,
      minSuiPrice: minSui,
      limit,
    },
    tapeSummary: {
      totalMatchedEvents: filtered.length,
      salesCount: salesOnly.length,
      listingsCount: listingsOnly.length,
      salesVolumeSui: Number(salesVolumeSui.toFixed(4)),
      salesVolumeUsd: Number((salesVolumeSui * suiPriceUsd).toFixed(2)),
      averageSaleSui:
        salesOnly.length > 0 ? Number((salesVolumeSui / salesOnly.length).toFixed(4)) : 0,
      highestSaleSui: Number(highestSaleSui.toFixed(4)),
      sweepsCount: sweeps.length,
    },
    sweeps: sweeps.slice(0, 5),
    events: enrichedEvents,
    asOf: new Date().toISOString(),
  };
}
