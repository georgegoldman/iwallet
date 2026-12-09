import { describe, it, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { Transaction } from '@mysten/sui/transactions';
import type { AuthUser } from '../auth/user-context.js';
import { sb } from '../supabase.js';
import {
  appendUniversalTransferPolicySettlement,
  clearTransferPolicyCache,
  computeExternalPolicyRoyaltyMist,
  inspectTransferPolicyObject,
  normalizeMoveTypeTag,
  parseTransferPolicyRuleType,
  type ResolvedExternalTransferPolicy,
} from './sui-transfer-policy.resolver.js';
import {
  clearExternalListingsCache,
  discoverVerifiedExternalKioskListings,
  isNonNftProtocolObjectType,
  syncUserExternalOwnedNfts,
  type ExternalKioskIndexerDeps,
  type KioskDynamicFieldSnapshot,
} from './external-kiosk-indexer.service.js';
import { NftKioskService } from './nft-kiosk.service.js';
import { mapA2UIActionToMcpTool } from '../a2ui/a2ui-action.executor.js';
import { sanitizeA2UIActionEnvelope } from '../a2ui/a2ui.types.js';

const MYSTEN_RULES_PKG = '0x434b5bd8f6a7b05fede0ff46c6e511d71ea326ed38056e3bcd681d2d7c2a7879';
const EXT_NFT_PKG = '0x' + 'a1'.repeat(32);
const EXT_NFT_TYPE = `${EXT_NFT_PKG}::prime_machin::PrimeMachin`;
const ZERO_RULE_NFT_TYPE = `${'0x' + 'b2'.repeat(32)}::suifrens::Capy`;
const POLICY_ID = '0x' + '55'.repeat(32);
const ZERO_POLICY_ID = '0x' + '56'.repeat(32);
const SELLER_KIOSK_ID = '0x' + '77'.repeat(32);
const BUYER_KIOSK_ID = '0x' + '88'.repeat(32);
const BUYER_KIOSK_CAP_ID = '0x' + '89'.repeat(32);
const RUN_HEX = Date.now().toString(16).padStart(12, '0').slice(-12);
const EXT_NFT_ID = '0x' + '91'.repeat(26) + RUN_HEX;
const ZERO_RULE_NFT_ID = '0x' + '92'.repeat(26) + RUN_HEX;
const SOLD_NFT_ID = '0x' + '93'.repeat(26) + RUN_HEX;
const SPAM_COIN_ID = '0x' + '94'.repeat(26) + RUN_HEX;
const VAULT_EXT_NFT_ID = '0x' + '95'.repeat(26) + RUN_HEX;

const ALICE: AuthUser = {
  sub: 'google-sub-ext-alice',
  gmail: 'ext.alice@iwallet.sui',
  address: '0x' + '1a'.repeat(32),
  agentName: 'extalice',
  agentId: '0x' + '2a'.repeat(32),
};

function getMoveCallTargets(tx: Transaction): string[] {
  const data = tx.getData();
  const targets: string[] = [];
  for (const cmd of data.commands || []) {
    const mc = (cmd as any)?.MoveCall;
    if (mc) {
      targets.push(`${mc.package}::${mc.module}::${mc.function}`);
    }
  }
  return targets;
}

describe('Slice A — Universal TransferPolicy<T> Resolver & Native PTB Settlement', () => {
  beforeEach(() => {
    clearTransferPolicyCache();
    clearExternalListingsCache();
  });

  it('normalizes Move type tags and parses standard vs exotic TransferPolicy rule types', () => {
    assert.equal(
      normalizeMoveTypeTag('434b5bd8::royalty_rule::Rule'),
      '0x434b5bd8::royalty_rule::Rule'
    );
    const royalty = parseTransferPolicyRuleType(`${MYSTEN_RULES_PKG}::royalty_rule::Rule`);
    assert.equal(royalty.kind, 'royalty_rule');
    assert.equal(royalty.packageId, MYSTEN_RULES_PKG);

    const lock = parseTransferPolicyRuleType(`${MYSTEN_RULES_PKG}::kiosk_lock_rule::Rule`);
    assert.equal(lock.kind, 'kiosk_lock_rule');

    const floor = parseTransferPolicyRuleType(`${MYSTEN_RULES_PKG}::floor_price_rule::Rule`);
    assert.equal(floor.kind, 'floor_price_rule');

    const custom = parseTransferPolicyRuleType('0xdeadbeef::witness_allowlist_rule::Rule');
    assert.equal(custom.kind, 'unsupported');
  });

  it('inspects TransferPolicy<T> JSON + dynamic field configs and computes royalty with min_amount floor', async () => {
    const fieldRoyalty = '0x' + 'f1'.repeat(32);
    const fieldFloor = '0x' + 'f2'.repeat(32);
    const policy = await inspectTransferPolicyObject(POLICY_ID, EXT_NFT_TYPE, {
      getObjectJson: async () => ({
        rules: {
          contents: [
            `${MYSTEN_RULES_PKG.slice(2)}::royalty_rule::Rule`,
            `${MYSTEN_RULES_PKG.slice(2)}::kiosk_lock_rule::Rule`,
            `${MYSTEN_RULES_PKG.slice(2)}::floor_price_rule::Rule`,
          ],
        },
      }),
      listDynamicFields: async () => [
        {
          fieldId: fieldRoyalty,
          nameType: `0x2::transfer_policy::RuleKey<${MYSTEN_RULES_PKG}::royalty_rule::Rule>`,
          valueType: `${MYSTEN_RULES_PKG}::royalty_rule::Config`,
        },
        {
          fieldId: fieldFloor,
          nameType: `0x2::transfer_policy::RuleKey<${MYSTEN_RULES_PKG}::floor_price_rule::Rule>`,
          valueType: `${MYSTEN_RULES_PKG}::floor_price_rule::Config`,
        },
      ],
      getObjectsJson: async () => [
        {
          objectId: fieldRoyalty,
          json: {
            value: { amount_bp: 500, min_amount: '100000000' }, // 5% or 0.1 SUI min
          },
        },
        {
          objectId: fieldFloor,
          json: {
            value: { floor_price: '500000000' }, // 0.5 SUI floor
          },
        },
      ],
    });

    assert.equal(policy.supportedForAutoSettlement, true);
    assert.equal(policy.royaltyBps, 500);
    assert.equal(policy.minRoyaltyMist, 100_000_000n);
    assert.equal(policy.floorPriceMist, 500_000_000n);
    assert.equal(policy.requiresKioskLock, true);
    assert.deepEqual(policy.unsupportedRules, []);

    // 1 SUI * 5% = 0.05 SUI < 0.1 SUI min -> pays min_amount (0.1 SUI)
    assert.equal(computeExternalPolicyRoyaltyMist(1_000_000_000n, policy), 100_000_000n);
    // 10 SUI * 5% = 0.5 SUI > 0.1 SUI min -> pays 0.5 SUI
    assert.equal(computeExternalPolicyRoyaltyMist(10_000_000_000n, policy), 500_000_000n);
  });

  it('flags unsupported exotic rules and legacy empty-witness iWallet rules cleanly', async () => {
    const fieldLegacy = '0x' + 'f3'.repeat(32);
    const legacy = await inspectTransferPolicyObject(POLICY_ID, EXT_NFT_TYPE, {
      getObjectJson: async () => ({
        rules: {
          contents: [
            `${EXT_NFT_PKG.slice(2)}::royalty_rule::Rule`,
            '0xdeadbeef::custom_kyc_rule::Rule',
          ],
        },
      }),
      listDynamicFields: async () => [
        {
          fieldId: fieldLegacy,
          nameType: `0x2::transfer_policy::RuleKey<${EXT_NFT_PKG}::royalty_rule::Rule>`,
        },
      ],
      getObjectsJson: async () => [
        {
          objectId: fieldLegacy,
          json: { value: { dummy_field: false } },
        },
      ],
    });

    assert.equal(legacy.supportedForAutoSettlement, false);
    assert.ok(legacy.unsupportedRules.some((r) => r.includes('custom_kyc_rule')));
    assert.ok(legacy.unsupportedRules.some((r) => r.includes('royalty_rule')));
  });

  it('builds exact native PTB settlement commands and enforces floor_price_rule + unsupported rule guards', () => {
    const policy: ResolvedExternalTransferPolicy = {
      policyId: POLICY_ID,
      nftType: EXT_NFT_TYPE,
      rules: [],
      royaltyRule: {
        rawType: `${MYSTEN_RULES_PKG}::royalty_rule::Rule`,
        packageId: MYSTEN_RULES_PKG,
        moduleName: 'royalty_rule',
        structName: 'Rule',
        kind: 'royalty_rule',
        amountBp: 500,
        minAmountMist: 0n,
      },
      kioskLockRule: {
        rawType: `${MYSTEN_RULES_PKG}::kiosk_lock_rule::Rule`,
        packageId: MYSTEN_RULES_PKG,
        moduleName: 'kiosk_lock_rule',
        structName: 'Rule',
        kind: 'kiosk_lock_rule',
      },
      floorPriceRule: {
        rawType: `${MYSTEN_RULES_PKG}::floor_price_rule::Rule`,
        packageId: MYSTEN_RULES_PKG,
        moduleName: 'floor_price_rule',
        structName: 'Rule',
        kind: 'floor_price_rule',
        floorPriceMist: 500_000_000n,
      },
      personalKioskRule: null,
      royaltyBps: 500,
      minRoyaltyMist: 0n,
      floorPriceMist: 500_000_000n,
      requiresKioskLock: true,
      requiresPersonalKiosk: false,
      unsupportedRules: [],
      supportedForAutoSettlement: true,
      resolvedAtMs: Date.now(),
    };

    const tx = new Transaction();
    const [priceCoin, royaltyCoin] = tx.splitCoins(tx.gas, [
      tx.pure.u64(1_000_000_000n),
      tx.pure.u64(50_000_000n),
    ]);
    const [item, req] = tx.moveCall({
      target: '0x2::kiosk::purchase',
      typeArguments: [EXT_NFT_TYPE],
      arguments: [tx.object(SELLER_KIOSK_ID), tx.pure.id(EXT_NFT_ID), priceCoin],
    });

    const outcome = appendUniversalTransferPolicySettlement(tx, {
      policy,
      nftType: EXT_NFT_TYPE,
      purchasedItem: item,
      transferRequest: req,
      salePriceMist: 1_000_000_000n,
      royaltyCoin,
      buyerKioskId: BUYER_KIOSK_ID,
      buyerKioskCapId: BUYER_KIOSK_CAP_ID,
    });

    assert.equal(outcome.lockedInKiosk, true);
    assert.equal(outcome.royaltyPaidMist, 50_000_000n);
    const targets = getMoveCallTargets(tx);
    assert.ok(targets.some((t) => t.endsWith('::kiosk::purchase')));
    assert.ok(targets.some((t) => t.endsWith('::royalty_rule::pay')));
    assert.ok(targets.some((t) => t.endsWith('::kiosk::lock')));
    assert.ok(targets.some((t) => t.endsWith('::kiosk_lock_rule::prove')));
    assert.ok(targets.some((t) => t.endsWith('::floor_price_rule::prove')));
    assert.ok(targets.some((t) => t.endsWith('::transfer_policy::confirm_request')));

    // Floor price violation rejects before emitting Move calls
    assert.throws(
      () =>
        appendUniversalTransferPolicySettlement(new Transaction(), {
          policy,
          nftType: EXT_NFT_TYPE,
          purchasedItem: item,
          transferRequest: req,
          salePriceMist: 100_000_000n,
          buyerKioskId: BUYER_KIOSK_ID,
          buyerKioskCapId: BUYER_KIOSK_CAP_ID,
        }),
      /FLOOR_PRICE_RULE_VIOLATION/
    );

    // Unsupported rules reject cleanly
    assert.throws(
      () =>
        appendUniversalTransferPolicySettlement(new Transaction(), {
          policy: {
            ...policy,
            supportedForAutoSettlement: false,
            unsupportedRules: ['0xdead::exotic::Rule'],
          },
          nftType: EXT_NFT_TYPE,
          purchasedItem: item,
          transferRequest: req,
          salePriceMist: 1_000_000_000n,
          buyerKioskId: BUYER_KIOSK_ID,
          buyerKioskCapId: BUYER_KIOSK_CAP_ID,
        }),
      /UNSUPPORTED_TRANSFER_POLICY_RULES/
    );
  });
});

describe('Slice A — External Sui Kiosk Indexer, Spam Filtering & Wallet/Kiosk Sync', () => {
  beforeEach(() => {
    clearTransferPolicyCache();
    clearExternalListingsCache();
  });

  it('filters out Coins, Caps, Publishers, and iWallet protocol structs as non-NFT objects', () => {
    assert.equal(isNonNftProtocolObjectType('0x2::coin::Coin<0x2::sui::SUI>'), true);
    assert.equal(isNonNftProtocolObjectType('0x2::kiosk::KioskOwnerCap'), true);
    assert.equal(isNonNftProtocolObjectType('0x2::package::Publisher'), true);
    assert.equal(isNonNftProtocolObjectType('0x2::package::UpgradeCap'), true);
    assert.equal(isNonNftProtocolObjectType('0xabc::prototype::IIdentityV2'), true);
    assert.equal(isNonNftProtocolObjectType(EXT_NFT_TYPE), false);
    assert.equal(isNonNftProtocolObjectType(ZERO_RULE_NFT_TYPE), false);
  });

  it('discovers only live-verified external Kiosk listings (pruning sold items & Coin spam)', async () => {
    const mockPolicy: ResolvedExternalTransferPolicy = {
      policyId: POLICY_ID,
      nftType: EXT_NFT_TYPE,
      rules: [],
      royaltyRule: {
        rawType: `${MYSTEN_RULES_PKG}::royalty_rule::Rule`,
        packageId: MYSTEN_RULES_PKG,
        moduleName: 'royalty_rule',
        structName: 'Rule',
        kind: 'royalty_rule',
        amountBp: 500,
        minAmountMist: 0n,
      },
      kioskLockRule: {
        rawType: `${MYSTEN_RULES_PKG}::kiosk_lock_rule::Rule`,
        packageId: MYSTEN_RULES_PKG,
        moduleName: 'kiosk_lock_rule',
        structName: 'Rule',
        kind: 'kiosk_lock_rule',
      },
      floorPriceRule: null,
      personalKioskRule: null,
      royaltyBps: 500,
      minRoyaltyMist: 0n,
      floorPriceMist: 0n,
      requiresKioskLock: true,
      requiresPersonalKiosk: false,
      unsupportedRules: [],
      supportedForAutoSettlement: true,
      resolvedAtMs: Date.now(),
    };

    const kioskSnap: KioskDynamicFieldSnapshot = {
      kioskId: SELLER_KIOSK_ID,
      items: new Map([
        [EXT_NFT_ID.toLowerCase(), { nftId: EXT_NFT_ID, nftType: EXT_NFT_TYPE }],
        [SPAM_COIN_ID.toLowerCase(), { nftId: SPAM_COIN_ID, nftType: '0x2::coin::Coin<0x2::sui::SUI>' }],
      ]),
      listings: new Map([
        [EXT_NFT_ID.toLowerCase(), { nftId: EXT_NFT_ID, priceMist: '2000000000', isExclusive: false }],
        [SPAM_COIN_ID.toLowerCase(), { nftId: SPAM_COIN_ID, priceMist: '1', isExclusive: false }],
      ]),
      lockedIds: new Set([EXT_NFT_ID.toLowerCase()]),
    };

    const deps: ExternalKioskIndexerDeps = {
      network: 'testnet',
      scanListedEvents: async () =>
        [
          {
            eventKind: 'ItemListed' as const,
            nftType: EXT_NFT_TYPE,
            collectionSlug: 'prime_machin',
            collectionTitle: 'Prime Machin',
            kioskId: SELLER_KIOSK_ID,
            nftId: EXT_NFT_ID,
            priceMist: 2_000_000_000n,
            priceSui: 2,
            priceUsd: 7,
            timestampMs: Date.now(),
            txDigest: 'digest-live',
          },
          // Stale/sold item no longer in kioskSnap.listings
          {
            eventKind: 'ItemListed' as const,
            nftType: EXT_NFT_TYPE,
            collectionSlug: 'prime_machin',
            collectionTitle: 'Prime Machin',
            kioskId: SELLER_KIOSK_ID,
            nftId: SOLD_NFT_ID,
            priceMist: 1_500_000_000n,
            priceSui: 1.5,
            priceUsd: 5.25,
            timestampMs: Date.now() - 5000,
            txDigest: 'digest-sold',
          },
          // Spam Coin listing
          {
            eventKind: 'ItemListed' as const,
            nftType: '0x2::coin::Coin<0x2::sui::SUI>',
            collectionSlug: 'coin',
            collectionTitle: 'Coin',
            kioskId: SELLER_KIOSK_ID,
            nftId: SPAM_COIN_ID,
            priceMist: 1n,
            priceSui: 0.000000001,
            priceUsd: 0,
            timestampMs: Date.now(),
            txDigest: 'digest-spam',
          },
        ] as any[],
      inspectKiosk: async () => kioskSnap,
      hydrateObjects: async () =>
        new Map([
          [
            EXT_NFT_ID.toLowerCase(),
            {
              objectId: EXT_NFT_ID,
              objectType: EXT_NFT_TYPE,
              ownerAddress: SELLER_KIOSK_ID,
              name: 'Prime Machin #404',
              description: 'Studio Mirai mecha',
              imageUrl: 'https://cdn.example.com/pm404.png',
              projectUrl: 'https://studiomirai.xyz',
              creator: 'Studio Mirai',
              traits: [{ key: 'Chassis', value: 'Obsidian' }],
            },
          ],
        ]),
      resolvePolicy: async () => mockPolicy,
    };

    const res = await discoverVerifiedExternalKioskListings({ suiPriceUsd: 3.5, deps });
    assert.equal(res.listings.length, 1);
    const hit = res.listings[0]!;
    assert.equal(hit.nftId, EXT_NFT_ID);
    assert.equal(hit.name, 'Prime Machin #404');
    assert.equal(hit.priceSui, 2);
    assert.equal(hit.royaltyBps, 500);
    assert.equal(hit.royaltySui, 0.1);
    assert.equal(hit.totalCostSui, 2.1);
    assert.equal(hit.requiresKioskLock, true);
    assert.equal(hit.autoSettleSupported, true);
    assert.equal(hit.isExternal, true);
  });

  it('syncs external Sui NFTs from BOTH user IIdentityV2 vault and personal Kiosk with exact custody states', async () => {
    const kioskSnap: KioskDynamicFieldSnapshot = {
      kioskId: BUYER_KIOSK_ID,
      items: new Map([
        [EXT_NFT_ID.toLowerCase(), { nftId: EXT_NFT_ID, nftType: EXT_NFT_TYPE }],
        [ZERO_RULE_NFT_ID.toLowerCase(), { nftId: ZERO_RULE_NFT_ID, nftType: ZERO_RULE_NFT_TYPE }],
      ]),
      listings: new Map([
        [ZERO_RULE_NFT_ID.toLowerCase(), { nftId: ZERO_RULE_NFT_ID, priceMist: '1500000000', isExclusive: false }],
      ]),
      lockedIds: new Set([EXT_NFT_ID.toLowerCase()]),
    };

    const synced = await syncUserExternalOwnedNfts({
      ownerIdentityId: ALICE.agentId!,
      ownerKioskId: BUYER_KIOSK_ID,
      suiPriceUsd: 3.5,
      deps: {
        network: 'testnet',
        listOwnedObjects: async () => [
          {
            objectId: VAULT_EXT_NFT_ID,
            type: ZERO_RULE_NFT_TYPE,
            display: { name: 'Capy #99', image_url: 'https://cdn.example.com/capy99.png' },
            json: { name: 'Capy #99' },
          },
          // Should be filtered out (Coin & KioskOwnerCap)
          {
            objectId: SPAM_COIN_ID,
            type: '0x2::coin::Coin<0x2::sui::SUI>',
          },
          {
            objectId: BUYER_KIOSK_CAP_ID,
            type: '0x2::kiosk::KioskOwnerCap',
          },
        ],
        inspectKiosk: async () => kioskSnap,
        hydrateObjects: async () =>
          new Map([
            [
              EXT_NFT_ID.toLowerCase(),
              {
                objectId: EXT_NFT_ID,
                objectType: EXT_NFT_TYPE,
                ownerAddress: BUYER_KIOSK_ID,
                name: 'Prime Machin #404',
                description: '',
                imageUrl: 'https://cdn.example.com/pm404.png',
                projectUrl: null,
                creator: null,
                traits: [],
              },
            ],
            [
              ZERO_RULE_NFT_ID.toLowerCase(),
              {
                objectId: ZERO_RULE_NFT_ID,
                objectType: ZERO_RULE_NFT_TYPE,
                ownerAddress: BUYER_KIOSK_ID,
                name: 'Capy #12',
                description: '',
                imageUrl: 'https://cdn.example.com/capy12.png',
                projectUrl: null,
                creator: null,
                traits: [],
              },
            ],
          ]),
      },
    });

    assert.equal(synced.length, 3);
    const byId = new Map(synced.map((n) => [n.nftId, n]));
    assert.equal(byId.get(VAULT_EXT_NFT_ID)?.custodyState, 'WALLET');
    assert.equal(byId.get(EXT_NFT_ID)?.custodyState, 'KIOSK_LOCKED');
    assert.equal(byId.get(ZERO_RULE_NFT_ID)?.custodyState, 'LISTED');
    assert.equal(byId.get(ZERO_RULE_NFT_ID)?.listedPriceSui, 1.5);
  });
});

describe('Slice A — End-to-End NftKioskService External Buy, List & A2UI Action Forwarding', () => {
  beforeEach(() => {
    clearTransferPolicyCache();
    clearExternalListingsCache();
  });

  after(async () => {
    const id = ALICE.agentId!.toLowerCase();
    await Promise.all([
      sb.from('platform_nfts').delete().eq('owner_identity_id', id),
      sb.from('user_kiosks').delete().eq('identity_id', id),
      sb.from('nft_marketplace_activity').delete().eq('actor_identity_id', id),
      sb.from('vault_transactions').delete().eq('identity_id', id),
    ]);
  });

  it('buys a third-party external Sui Kiosk NFT with universal TransferPolicy<T> royalty + lock settlement', async () => {
    const capturedTargets: string[][] = [];
    const extPolicy: ResolvedExternalTransferPolicy = {
      policyId: POLICY_ID,
      nftType: EXT_NFT_TYPE,
      rules: [],
      royaltyRule: {
        rawType: `${MYSTEN_RULES_PKG}::royalty_rule::Rule`,
        packageId: MYSTEN_RULES_PKG,
        moduleName: 'royalty_rule',
        structName: 'Rule',
        kind: 'royalty_rule',
        amountBp: 500,
        minAmountMist: 0n,
      },
      kioskLockRule: {
        rawType: `${MYSTEN_RULES_PKG}::kiosk_lock_rule::Rule`,
        packageId: MYSTEN_RULES_PKG,
        moduleName: 'kiosk_lock_rule',
        structName: 'Rule',
        kind: 'kiosk_lock_rule',
      },
      floorPriceRule: null,
      personalKioskRule: null,
      royaltyBps: 500,
      minRoyaltyMist: 0n,
      floorPriceMist: 0n,
      requiresKioskLock: true,
      requiresPersonalKiosk: false,
      unsupportedRules: [],
      supportedForAutoSettlement: true,
      resolvedAtMs: Date.now(),
    };

    const svc = new NftKioskService({
      resolveUserVault: async () => ({
        identityId: ALICE.agentId!,
        ownerAddress: ALICE.address!,
        agentName: ALICE.agentName!,
        gmail: ALICE.gmail!,
        suiBalanceMist: 20_000_000_000n,
      }),
      fetchSuiPriceUsd: async () => 3.5,
      externalIndexerDeps: {
        network: 'testnet',
        inspectKiosk: async () => ({
          kioskId: SELLER_KIOSK_ID,
          items: new Map([[EXT_NFT_ID.toLowerCase(), { nftId: EXT_NFT_ID, nftType: EXT_NFT_TYPE }]]),
          listings: new Map([
            [EXT_NFT_ID.toLowerCase(), { nftId: EXT_NFT_ID, priceMist: '2000000000', isExclusive: false }],
          ]),
          lockedIds: new Set([EXT_NFT_ID.toLowerCase()]),
        }),
        hydrateObjects: async () =>
          new Map([
            [
              EXT_NFT_ID.toLowerCase(),
              {
                objectId: EXT_NFT_ID,
                objectType: EXT_NFT_TYPE,
                ownerAddress: SELLER_KIOSK_ID,
                name: 'Prime Machin #404',
                description: 'External mecha',
                imageUrl: 'https://cdn.example.com/pm404.png',
                projectUrl: null,
                creator: 'Studio Mirai',
                traits: [{ key: 'Core', value: 'Plasma' }],
              },
            ],
          ]),
        resolvePolicy: async () => extPolicy,
      },
      executeTx: async (tx) => {
        const targets = getMoveCallTargets(tx);
        capturedTargets.push(targets);
        if (targets.some((t) => t.endsWith('::kiosk::new'))) {
          return {
            digest: 'digest-buyer-kiosk',
            createdObjects: [
              { objectId: BUYER_KIOSK_ID, objectType: '0x2::kiosk::Kiosk' },
              { objectId: BUYER_KIOSK_CAP_ID, objectType: '0x2::kiosk::KioskOwnerCap' },
            ],
          };
        }
        return { digest: 'digest-ext-buy', createdObjects: [] };
      },
    });

    const result = (await svc.prepareOrExecuteKioskPurchase(ALICE, EXT_NFT_ID, undefined, {
      sellerKioskId: SELLER_KIOSK_ID,
      nftType: EXT_NFT_TYPE,
    })) as any;

    assert.equal(result.status, 'purchased');
    assert.equal(result.isExternal, true);
    assert.equal(result.custodyState, 'KIOSK_LOCKED');
    assert.equal(result.priceSui, 2);
    assert.equal(result.royaltySui, 0.1);
    assert.equal(result.totalPaidSui, 2.1);

    const buyTargets = capturedTargets[capturedTargets.length - 1]!;
    assert.ok(buyTargets.some((t) => t.endsWith('::kiosk::purchase')));
    assert.ok(buyTargets.some((t) => t.endsWith('::royalty_rule::pay')));
    assert.ok(buyTargets.some((t) => t.endsWith('::kiosk::lock')));
    assert.ok(buyTargets.some((t) => t.endsWith('::kiosk_lock_rule::prove')));
    assert.ok(buyTargets.some((t) => t.endsWith('::transfer_policy::confirm_request')));
  });

  it('buys a zero-rule external Sui Kiosk NFT cleanly into buyer IIdentityV2 vault without unused royalty coins', async () => {
    const capturedTargets: string[][] = [];
    const zeroPolicy: ResolvedExternalTransferPolicy = {
      policyId: ZERO_POLICY_ID,
      nftType: ZERO_RULE_NFT_TYPE,
      rules: [],
      royaltyRule: null,
      kioskLockRule: null,
      floorPriceRule: null,
      personalKioskRule: null,
      royaltyBps: 0,
      minRoyaltyMist: 0n,
      floorPriceMist: 0n,
      requiresKioskLock: false,
      requiresPersonalKiosk: false,
      unsupportedRules: [],
      supportedForAutoSettlement: true,
      resolvedAtMs: Date.now(),
    };

    const svc = new NftKioskService({
      resolveUserVault: async () => ({
        identityId: ALICE.agentId!,
        ownerAddress: ALICE.address!,
        agentName: ALICE.agentName!,
        gmail: ALICE.gmail!,
        suiBalanceMist: 20_000_000_000n,
      }),
      fetchSuiPriceUsd: async () => 3.5,
      externalIndexerDeps: {
        network: 'testnet',
        inspectKiosk: async () => ({
          kioskId: SELLER_KIOSK_ID,
          items: new Map([[ZERO_RULE_NFT_ID.toLowerCase(), { nftId: ZERO_RULE_NFT_ID, nftType: ZERO_RULE_NFT_TYPE }]]),
          listings: new Map([
            [ZERO_RULE_NFT_ID.toLowerCase(), { nftId: ZERO_RULE_NFT_ID, priceMist: '1000000000', isExclusive: false }],
          ]),
          lockedIds: new Set(),
        }),
        hydrateObjects: async () =>
          new Map([
            [
              ZERO_RULE_NFT_ID.toLowerCase(),
              {
                objectId: ZERO_RULE_NFT_ID,
                objectType: ZERO_RULE_NFT_TYPE,
                ownerAddress: SELLER_KIOSK_ID,
                name: 'Capy #12',
                description: 'Zero-rule capy',
                imageUrl: 'https://cdn.example.com/capy12.png',
                projectUrl: null,
                creator: null,
                traits: [],
              },
            ],
          ]),
        resolvePolicy: async () => zeroPolicy,
      },
      executeTx: async (tx) => {
        const targets = getMoveCallTargets(tx);
        capturedTargets.push(targets);
        return { digest: 'digest-zero-buy', createdObjects: [] };
      },
    });

    const result = (await svc.prepareOrExecuteKioskPurchase(ALICE, ZERO_RULE_NFT_ID, undefined, {
      sellerKioskId: SELLER_KIOSK_ID,
      nftType: ZERO_RULE_NFT_TYPE,
    })) as any;

    assert.equal(result.status, 'purchased');
    assert.equal(result.isExternal, true);
    assert.equal(result.custodyState, 'WALLET');
    assert.equal(result.royaltySui, 0);
    assert.equal(result.totalPaidSui, 1);

    const buyTargets = capturedTargets[capturedTargets.length - 1]!;
    assert.ok(buyTargets.some((t) => t.endsWith('::kiosk::purchase')));
    assert.ok(!buyTargets.some((t) => t.endsWith('::royalty_rule::pay')));
    assert.ok(!buyTargets.some((t) => t.endsWith('::kiosk::lock')));
    assert.ok(buyTargets.some((t) => t.endsWith('::transfer_policy::confirm_request')));
  });

  it('auto-syncs and lists an external Sui NFT from the user vault in personal Kiosk', async () => {
    const capturedTargets: string[][] = [];
    const zeroPolicy: ResolvedExternalTransferPolicy = {
      policyId: ZERO_POLICY_ID,
      nftType: ZERO_RULE_NFT_TYPE,
      rules: [],
      royaltyRule: null,
      kioskLockRule: null,
      floorPriceRule: null,
      personalKioskRule: null,
      royaltyBps: 0,
      minRoyaltyMist: 0n,
      floorPriceMist: 0n,
      requiresKioskLock: false,
      requiresPersonalKiosk: false,
      unsupportedRules: [],
      supportedForAutoSettlement: true,
      resolvedAtMs: Date.now(),
    };

    const svc = new NftKioskService({
      resolveUserVault: async () => ({
        identityId: ALICE.agentId!,
        ownerAddress: ALICE.address!,
        agentName: ALICE.agentName!,
        gmail: ALICE.gmail!,
        suiBalanceMist: 20_000_000_000n,
      }),
      fetchSuiPriceUsd: async () => 3.5,
      inspectObjectOwner: async () => null, // skip V7 ZK extraction in unit mock
      externalIndexerDeps: {
        network: 'testnet',
        listOwnedObjects: async () => [
          {
            objectId: VAULT_EXT_NFT_ID,
            type: ZERO_RULE_NFT_TYPE,
            display: { name: 'Capy #99', image_url: 'https://cdn.example.com/capy99.png' },
          },
        ],
        inspectKiosk: async () => ({
          kioskId: BUYER_KIOSK_ID,
          items: new Map(),
          listings: new Map(),
          lockedIds: new Set(),
        }),
        resolvePolicy: async () => zeroPolicy,
      },
      executeTx: async (tx) => {
        const targets = getMoveCallTargets(tx);
        capturedTargets.push(targets);
        return { digest: 'digest-ext-list', createdObjects: [] };
      },
    });

    const listRes = (await svc.listNftInKiosk(ALICE, {
      nftRef: VAULT_EXT_NFT_ID,
      priceSui: 3.25,
    })) as any;

    assert.equal(listRes.status, 'listed');
    assert.equal(listRes.isExternal, true);
    assert.equal(listRes.priceSui, 3.25);
    const listTargets = capturedTargets[capturedTargets.length - 1]!;
    assert.ok(listTargets.some((t) => t.endsWith('::kiosk::place')));
    assert.ok(listTargets.some((t) => t.endsWith('::kiosk::list')));
  });

  it('forwards sellerKioskId and nftType in A2UI nft.purchase_listing action mapping', () => {
    const env = sanitizeA2UIActionEnvelope({
      surfaceId: 'a2ui-nft-market-ext',
      actionName: 'nft.purchase_listing',
      context: {
        nftRef: EXT_NFT_ID,
        nftName: 'Prime Machin #404',
        sellerKioskId: SELLER_KIOSK_ID,
        nftType: EXT_NFT_TYPE,
        priceSui: 2,
      },
    });
    assert.ok(env);
    const mapped = mapA2UIActionToMcpTool(env);
    assert.ok(mapped);
    assert.equal(mapped.toolName, 'purchase_kiosk_nft');
    assert.equal(mapped.toolArgs.nftRef, EXT_NFT_ID);
    assert.equal(mapped.toolArgs.sellerKioskId, SELLER_KIOSK_ID);
    assert.equal(mapped.toolArgs.nftType, EXT_NFT_TYPE);
    assert.equal(mapped.toolArgs.priceSui, 2);
  });
});
