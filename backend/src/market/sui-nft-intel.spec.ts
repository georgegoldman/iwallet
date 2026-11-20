import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeSuiNft,
  detectKioskSweeps,
  extractNftDisplayAndTraits,
  inspectSuiNftTrades,
  monitorSuiNfts,
  parseKioskNftEvent,
  type ParsedKioskNftEvent,
  type SuiNftIntelDeps,
} from './sui-nft-intel.js';
import { clearSuiPriceCacheForTests, type PriceFetchFn } from '../price/sui-price.js';
import {
  executeAnalyzeSuiNft,
  executeInspectSuiNftTrades,
  executeMonitorSuiNfts,
} from '../mcp/tools/market-intel.tool.js';
import type { AuthUser } from '../auth/user-context.js';

const MOCK_PRICE_FETCH: PriceFetchFn = async (url) => {
  if (url.includes('hermes.pyth.network')) {
    return new Response(
      JSON.stringify({
        parsed: [{ price: { price: '300000000', conf: '100000', expo: -8, publish_time: 1_760_000_000 } }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }
  if (url.includes('api.indexer.xyz/graphql')) {
    return new Response(
      JSON.stringify({
        data: {
          sui: {
            collections: [
              {
                slug: 'prime-machin',
                title: 'Prime Machin',
                floor: 220_000_000_000, // 220 SUI in MIST
                volume: 950_000_000_000_000,
                supply: 3333,
                cover_url: 'https://example.com/pm.png',
              },
            ],
          },
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }
  return new Response('{}', { status: 404 });
};

const TEST_USER: AuthUser = {
  sub: 'trader@example.com',
  kind: 'user',
  method: 'google',
  address: '0x' + '11'.repeat(32),
  gmail: 'trader@example.com',
  agentId: '0x' + 'aa'.repeat(32),
  agentName: 'trader_bot',
};

describe('Sui NFT Market Monitor, Collection/Object Analyzer & Kiosk Sweep Tape (sui-nft-intel)', () => {
  beforeEach(() => {
    clearSuiPriceCacheForTests();
  });

  it('parses 0x2::kiosk ItemPurchased, ItemListed, and ItemDelisted events from protobuf JSON and detects multi-item floor sweeps', () => {
    const suifrenType =
      '0xee496a0cc04d06a345982ba6697c90c619020de9e274408c7819f787ff66e1a1::suifrens::SuiFren';

    const sale1 = parseKioskNftEvent(
      {
        eventType: `0x0000000000000000000000000000000000000000000000000000000000000002::kiosk::ItemPurchased<${suifrenType}>`,
        packageId: '0xtradeport',
        sender: '0xbuyer_whale',
        checkpoint: 347310100n,
        transactionDigest: 'SweepTxDigest01',
        eventIndex: 0,
        json: {
          kind: {
            oneofKind: 'structValue',
            structValue: {
              fields: {
                id: { kind: { oneofKind: 'stringValue', stringValue: '0xnft_1' } },
                kiosk: { kind: { oneofKind: 'stringValue', stringValue: '0xkiosk_1' } },
                price: { kind: { oneofKind: 'stringValue', stringValue: '12500000000' } }, // 12.5 SUI
              },
            },
          },
        },
      },
      3.0
    );

    const sale2 = parseKioskNftEvent(
      {
        eventType: `0x0000000000000000000000000000000000000000000000000000000000000002::kiosk::ItemPurchased<${suifrenType}>`,
        packageId: '0xtradeport',
        sender: '0xbuyer_whale',
        checkpoint: 347310100n,
        transactionDigest: 'SweepTxDigest01',
        eventIndex: 1,
        json: { id: '0xnft_2', kiosk: '0xkiosk_2', price: '13500000000' }, // 13.5 SUI
      },
      3.0
    );

    const list1 = parseKioskNftEvent(
      {
        eventType: `0x0000000000000000000000000000000000000000000000000000000000000002::kiosk::ItemListed<${suifrenType}>`,
        sender: '0xseller_1',
        transactionDigest: 'ListTx02',
        json: { id: '0xnft_3', kiosk: '0xkiosk_3', price: '15000000000' },
      },
      3.0
    );

    assert.ok(sale1 && sale2 && list1);
    assert.equal(sale1.eventKind, 'SALE');
    assert.equal(sale1.collectionSlug, 'suifrens');
    assert.equal(sale1.priceSui, 12.5);
    assert.equal(sale1.priceUsd, 37.5);
    assert.equal(list1.eventKind, 'LIST');
    assert.equal(list1.priceSui, 15);

    const sweeps = detectKioskSweeps([sale1, sale2, list1]);
    assert.equal(sweeps.length, 1);
    assert.equal(sweeps[0]!.itemsSwept, 2);
    assert.equal(sweeps[0]!.totalSweepSui, 26);
    assert.equal(sweeps[0]!.totalSweepUsd, 78);
  });

  it('extracts Display<T> metadata, rewrites ipfs:// URLs, and parses NFT traits cleanly', () => {
    const extracted = extractNftDisplayAndTraits({
      objectId: '0x' + 'cc'.repeat(32),
      type: '0xabc::rootlets::Rootlet',
      owner: { AddressOwner: TEST_USER.agentId },
      display: {
        output: {
          name: 'Rootlet #420',
          creator: 'Suilend',
          description: 'Oink oink on Sui',
          image_url: 'ipfs://QmRootletImageHash/420.png',
          project_url: 'https://rootlets.io',
        },
      },
      json: {
        id: '0x' + 'cc'.repeat(32),
        background: 'Solar Gold',
        rarity_rank: 42,
        attributes: [{ trait_type: 'Headwear', value: 'Crown' }],
      },
    });

    assert.equal(extracted.name, 'Rootlet #420');
    assert.equal(extracted.imageUrl, 'https://ipfs.io/ipfs/QmRootletImageHash/420.png');
    assert.equal(extracted.ownerAddress, TEST_USER.agentId);
    assert.ok(extracted.traits.some((t) => t.key === 'background' && t.value === 'Solar Gold'));
    assert.ok(extracted.traits.some((t) => t.key === 'Headwear' && t.value === 'Crown'));
  });

  it('monitors collections (Kiosk + optional TradePort), analyzes collection/object/wallet NFTs, and filters paid NFT trade tape', async () => {
    const suifrenType =
      '0xee496a0cc04d06a345982ba6697c90c619020de9e274408c7819f787ff66e1a1::suifrens::SuiFren';
    const nftIdA = '0x' + 'd1'.repeat(32);
    const nftIdB = '0x' + 'd2'.repeat(32);

    const mockSales: ParsedKioskNftEvent[] = [
      {
        eventKind: 'SALE',
        nftType: suifrenType,
        collectionSlug: 'suifrens',
        collectionTitle: 'SuiFrens (Capy & Bullshark)',
        nftId: nftIdA,
        kioskId: '0xk1',
        priceMist: '10000000000',
        priceSui: 10,
        priceUsd: 30,
        actorAddress: '0xbuyer1',
        marketplacePackage: '0xtp',
        checkpoint: '347310500',
        txDigest: 'SaleTxA',
        eventIndex: 0,
        suiscanTxUrl: 'https://suiscan.xyz/mainnet/tx/SaleTxA',
        suiscanObjectUrl: `https://suiscan.xyz/mainnet/object/${nftIdA}`,
      },
      {
        eventKind: 'SALE',
        nftType: '0xgame::hero::Hero',
        collectionSlug: 'hero',
        collectionTitle: 'Game Hero',
        nftId: '0x' + 'e1'.repeat(32),
        kioskId: '0xk2',
        priceMist: '0',
        priceSui: 0,
        priceUsd: 0,
        actorAddress: '0xplayer',
        marketplacePackage: '0xgame',
        checkpoint: '347310490',
        txDigest: 'FreeGameEquipTx',
        eventIndex: 0,
        suiscanTxUrl: '',
        suiscanObjectUrl: '',
      },
    ];

    const mockListings: ParsedKioskNftEvent[] = [
      {
        eventKind: 'LIST',
        nftType: suifrenType,
        collectionSlug: 'suifrens',
        collectionTitle: 'SuiFrens (Capy & Bullshark)',
        nftId: nftIdB,
        kioskId: '0xk3',
        priceMist: '11000000000',
        priceSui: 11,
        priceUsd: 33,
        actorAddress: '0xseller1',
        marketplacePackage: '0xtp',
        checkpoint: '347310510',
        txDigest: 'ListTxB',
        eventIndex: 0,
        suiscanTxUrl: 'https://suiscan.xyz/mainnet/tx/ListTxB',
        suiscanObjectUrl: `https://suiscan.xyz/mainnet/object/${nftIdB}`,
      },
    ];

    const nftDeps: SuiNftIntelDeps = {
      fetchFn: MOCK_PRICE_FETCH,
      tradePortCreds: { apiKey: 'test-key', apiUser: 'test-user' },
      scanKioskFn: async ({ eventShortName }) =>
        eventShortName === 'ItemPurchased' ? mockSales : mockListings,
      hydrateDisplayFn: async () =>
        new Map([
          [
            nftIdA.toLowerCase(),
            {
              objectId: nftIdA,
              objectType: suifrenType,
              name: 'SuiFren #777',
              description: 'Bullshark',
              imageUrl: 'https://example.com/777.png',
              projectUrl: null,
              creator: 'Mysten Labs',
              ownerAddress: '0xbuyer1',
              traits: [{ key: 'skin', value: 'galaxy' }],
            },
          ],
        ]),
      getNftObjectFn: async (id) => ({
        objectId: id,
        type: suifrenType,
        display: { output: { name: 'SuiFren #777', creator: 'Mysten Labs' } },
        json: { generation: 1, cohort: 'genesis' },
      }),
      listOwnedNftsFn: async () => [
        {
          objectId: nftIdA,
          objectType: suifrenType,
          name: 'SuiFren #777',
          description: null,
          imageUrl: 'https://example.com/777.png',
          projectUrl: null,
          creator: 'Mysten Labs',
          ownerAddress: TEST_USER.agentId!,
          traits: [{ key: 'generation', value: '1' }],
        },
      ],
    };

    // 1. Monitor NFTs (TradePort + Kiosk merged)
    const monitor = await monitorSuiNfts({ paidOnly: true, deps: nftDeps });
    assert.equal(monitor.dataSource, 'tradeport+sui-kiosk-onchain');
    assert.ok(monitor.collections.some((c) => c.slug === 'prime-machin' && c.lowestAskSui === 220));
    assert.ok(monitor.collections.some((c) => c.slug === 'suifrens' && c.lowestAskSui === 11));

    // 2. Analyze Collection
    const colAnalysis = await analyzeSuiNft({ target: 'suifrens', deps: nftDeps });
    assert.equal(colAnalysis.analysisMode, 'NFT_COLLECTION');
    assert.equal(colAnalysis.metrics.lowestAskSui, 11);
    assert.equal(colAnalysis.metrics.lastSaleSui, 10);
    assert.equal(colAnalysis.metrics.floorToLastSaleSpreadPct, 10); // (11 - 10) / 10 * 100

    // 3. Analyze Single NFT Object
    const objAnalysis = await analyzeSuiNft({ target: nftIdA, deps: nftDeps });
    assert.equal(objAnalysis.analysisMode, 'SINGLE_NFT_OBJECT');
    assert.equal(objAnalysis.nft.name, 'SuiFren #777');

    // 4. Analyze Caller Vault NFTs via MCP tool
    const walletRes = await executeAnalyzeSuiNft(
      { inspectCallerVaultNfts: true },
      TEST_USER,
      { nftDeps }
    );
    const parsedWallet = JSON.parse(walletRes.content[0]!.text);
    assert.equal(parsedWallet.analysisMode, 'WALLET_NFT_PORTFOLIO');
    assert.equal(parsedWallet.nftCount, 1);

    // 5. Inspect NFT Trade Tape (paidOnly=true excludes 0-SUI FreeGameEquipTx)
    const tape = await inspectSuiNftTrades({ paidOnly: true, deps: nftDeps });
    assert.equal(tape.events.length, 2); // 1 paid sale + 1 paid listing
    assert.ok(tape.events.every((e) => e.priceSui > 0));
    assert.equal(tape.tapeSummary.salesVolumeSui, 10);

    const mcpMonitor = await executeMonitorSuiNfts({ paidOnly: true }, { nftDeps });
    const mcpTape = await executeInspectSuiNftTrades({ paidOnly: true }, { nftDeps });
    assert.equal(mcpMonitor.isError, undefined);
    assert.equal(mcpTape.isError, undefined);
  });
});
