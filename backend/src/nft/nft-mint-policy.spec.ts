import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { NftCollectionRecord, PlatformNftRecord } from '../db.js';
import type { AuthUser } from '../auth/user-context.js';
import {
  buildMintPolicyFromInput,
  computeOnChainMintPaused,
  evaluateMintPolicy,
  formatMintPolicyDenialError,
  getDefaultMintAccessForTemplate,
  resolveCollectionMintPolicy,
  selectEditionsFromPool,
  toPublicMintPolicyView,
  verifyInviteCode,
} from './nft-mint-policy.js';
import {
  computeTraitDistribution,
  NftKioskService,
  sanitizeNftForPublic,
} from './nft-kiosk.service.js';
import { classifyMcpError } from '../mcp/tools/envelope.js';
import { unwrapUserActionableToolError } from '../agent/user-error-sanitizer.js';

const ALICE: AuthUser = {
  sub: 'google-policy-alice',
  gmail: 'alice.policy@example.com',
  name: 'Alice Creator',
  kind: 'user',
  agentId: '0x111111111111111111111111111111111111111111111111111111111111aaaa',
  address: '0x111111111111111111111111111111111111111111111111111111111111aaaa',
};

const BOB: AuthUser = {
  sub: 'google-policy-bob',
  gmail: 'bob.policy@example.com',
  name: 'Bob Member',
  kind: 'user',
  agentId: '0x222222222222222222222222222222222222222222222222222222222222bbbb',
  address: '0x222222222222222222222222222222222222222222222222222222222222bbbb',
};

const CHARLIE: AuthUser = {
  sub: 'google-policy-charlie',
  gmail: 'charlie.policy@example.com',
  name: 'Charlie Outsider',
  kind: 'user',
  agentId: '0x333333333333333333333333333333333333333333333333333333333333cccc',
  address: '0x333333333333333333333333333333333333333333333333333333333333cccc',
};

function makeCollection(overrides: Partial<NftCollectionRecord> = {}): NftCollectionRecord {
  const now = new Date().toISOString();
  return {
    collection_id: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa0001',
    admin_cap_id: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa0002',
    package_id: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa0003',
    nft_type: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa0003::collection::Pass',
    transfer_policy_id: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa0004',
    creator_identity_id: ALICE.agentId!,
    creator_address: ALICE.address!,
    creator_gmail: ALICE.gmail!,
    name: 'Test Collection',
    symbol: 'TEST',
    description: 'Test description',
    image_url: 'https://api.dicebear.com/11.x/adventurer/svg?seed=test',
    banner_url: '',
    max_supply: 100,
    minted_count: 1,
    mint_price_mist: '0',
    royalty_bps: 500,
    lock_in_kiosk_default: false,
    mutable_metadata: true,
    mint_paused: false,
    template_kind: 'collectible_pfp',
    deployment_mode: 'dedicated_contract',
    module_name: 'collection',
    struct_name: 'Pass',
    transferable: true,
    contract_manifest_json: { schemaVersion: '2.7' },
    tx_digest: 'Digest1',
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

function makeOwnedNft(overrides: Partial<PlatformNftRecord> = {}): PlatformNftRecord {
  const now = new Date().toISOString();
  return {
    nft_id: '0x9999999999999999999999999999999999999999999999999999999999990001',
    collection_id: '0x5555555555555555555555555555555555555555555555555555555555550001',
    nft_type: '0x5555555555555555555555555555555555555555555555555555555555550009::founders::Pass',
    owner_identity_id: BOB.agentId!,
    owner_address: BOB.address!,
    owner_gmail: BOB.gmail!,
    kiosk_id: null,
    custody_state: 'WALLET',
    name: 'Founders Pass #1',
    description: 'Founders membership',
    image_url: 'https://api.dicebear.com/11.x/adventurer/svg?seed=founder',
    project_url: 'https://iwalletfi.vercel.app/',
    tier: 'Founder',
    edition: 1,
    attributes_json: {},
    accessories_json: [],
    metadata_frozen: false,
    template_kind: 'membership_pass',
    custom_state_json: { active: true },
    listed_price_mist: null,
    purchase_cap_id: null,
    reserved_buyer_address: null,
    last_tx_digest: 'DigestOwned1',
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

describe('NFT Collection Mint Policy Engine', () => {
  it('assigns smart default access modes per collection template archetype', () => {
    assert.equal(getDefaultMintAccessForTemplate('collectible_pfp'), 'community');
    assert.equal(getDefaultMintAccessForTemplate('event_ticket'), 'community');
    assert.equal(getDefaultMintAccessForTemplate('gaming_asset'), 'community');
    assert.equal(getDefaultMintAccessForTemplate('membership_pass'), 'private');
    assert.equal(getDefaultMintAccessForTemplate('soulbound_badge'), 'private');
    assert.equal(getDefaultMintAccessForTemplate('custom'), 'private');
  });

  it('auto-upgrades to policy_gated when authorization rules are provided and hashes invite codes safely', () => {
    const policy = buildMintPolicyFromInput({
      templateKind: 'collectible_pfp',
      flat: {
        allowlist: '@bob, charlie.iwallet.sui',
        inviteCode: 'SUI-VIP-2026',
        minSuiBalance: 2.5,
        maxPerWallet: 2,
      },
    });
    assert.equal(policy.accessMode, 'policy_gated');
    assert.deepEqual(policy.allowlist, ['@bob', 'charlie.iwallet.sui']);
    assert.ok(policy.inviteCodeHash && policy.inviteCodeHash.length === 64);
    assert.notEqual(policy.inviteCodeHash, 'SUI-VIP-2026');
    assert.equal(verifyInviteCode('SUI-VIP-2026', policy.inviteCodeHash), true);
    assert.equal(verifyInviteCode('wrong-code', policy.inviteCodeHash), false);
    assert.equal(computeOnChainMintPaused(policy), true);

    const publicView = toPublicMintPolicyView(policy);
    assert.equal(publicView.accessMode, 'policy_gated');
    assert.equal(publicView.requiresInviteCode, true);
    assert.equal(publicView.allowlistCount, 2);
    assert.equal('inviteCodeHash' in publicView, false);
    assert.equal('allowlist' in publicView, false);
    assert.ok(publicView.requirements.some((r) => /Allowlist \(2 approved\)/i.test(r)));
    assert.ok(publicView.requirements.some((r) => /Invite \/ claim code required/i.test(r)));
    assert.ok(publicView.requirements.some((r) => /Hold >= 2\.5 SUI/i.test(r)));
    assert.ok(publicView.requirements.some((r) => /Max 2 per wallet/i.test(r)));
  });

  it('defaults legacy personal Genesis and soulbound collections without mintPolicy to private', () => {
    const legacyGenesis = makeCollection({
      name: 'alice Genesis',
      symbol: 'GEN',
      template_kind: 'collectible_pfp',
      mint_paused: false,
      contract_manifest_json: { schemaVersion: '2.5' },
    });
    assert.equal(resolveCollectionMintPolicy(legacyGenesis).accessMode, 'private');

    const legacySoulbound = makeCollection({
      name: 'KYC Authorization Badge',
      symbol: 'KYC',
      template_kind: 'soulbound_badge',
      mint_paused: false,
      contract_manifest_json: { schemaVersion: '2.5' },
    });
    assert.equal(resolveCollectionMintPolicy(legacySoulbound).accessMode, 'private');

    const legacyCommunity = makeCollection({
      name: 'Community Art Drop',
      symbol: 'ART',
      template_kind: 'collectible_pfp',
      mint_paused: false,
      contract_manifest_json: { schemaVersion: '2.5' },
    });
    assert.equal(resolveCollectionMintPolicy(legacyCommunity).accessMode, 'community');
  });

  it('strictly blocks non-creators on private collections while allowing the creator', () => {
    const coll = makeCollection({ template_kind: 'soulbound_badge', mint_paused: true });
    const policy = buildMintPolicyFromInput({ templateKind: 'soulbound_badge' });

    const bobRes = evaluateMintPolicy({
      collection: coll,
      policy,
      isCreator: false,
      quantity: 1,
      minterIdentityId: BOB.agentId!,
      minterSuiBalanceMist: 10_000_000_000n,
    });
    assert.equal(bobRes.allowed, false);
    assert.equal(bobRes.mintMode, 'denied');
    assert.match(formatMintPolicyDenialError(coll.name, bobRes), /MINT_POLICY_DENIED:.*private collection/i);

    const aliceRes = evaluateMintPolicy({
      collection: coll,
      policy,
      isCreator: true,
      quantity: 1,
      minterIdentityId: ALICE.agentId!,
      minterSuiBalanceMist: 0n,
    });
    assert.equal(aliceRes.allowed, true);
    assert.equal(aliceRes.mintMode, 'creator_mint');
  });

  it('enforces all policy_gated authorization rules (allowlist, inviteCode, holder gate, revoked badge, min SUI, SuiNS, per-wallet cap, window, no proxy recipient)', () => {
    const now = Date.UTC(2026, 11, 9, 12, 0, 0);
    const gateCollId = '0x5555555555555555555555555555555555555555555555555555555555550001';
    const coll = makeCollection({
      name: 'DAO Core Auth Badge',
      template_kind: 'soulbound_badge',
      mint_paused: true,
    });
    const policy = buildMintPolicyFromInput({
      templateKind: 'soulbound_badge',
      mintAccess: 'policy_gated',
      flat: {
        allowlist: ['@bob', ALICE.agentId!],
        inviteCode: 'CORE-AUTH-99',
        requiredCollectionRef: 'Founders Pass',
        requiredNftMinCount: 1,
        minSuiBalance: 3,
        requireSuiNsHandle: true,
        maxPerWallet: 2,
        mintStartAtMs: now - 60_000,
        mintEndAtMs: now + 60_000,
      },
      resolvedRequiredCollection: { id: gateCollId, name: 'Founders Pass' },
    });

    // 1. Authorized Bob meeting EVERY rule -> allowed as authorized_policy_mint
    const passRes = evaluateMintPolicy({
      collection: coll,
      policy,
      isCreator: false,
      quantity: 1,
      nowMs: now,
      minterIdentityId: BOB.agentId!,
      minterOwnerAddress: BOB.address,
      minterAgentName: 'bob',
      minterGmail: BOB.gmail,
      minterSuiBalanceMist: 5_000_000_000n,
      providedInviteCode: 'CORE-AUTH-99',
      alreadyMintedByUser: 1,
      userOwnedNfts: [makeOwnedNft({ collection_id: gateCollId })],
      hasVerifiedSuiNsHandle: true,
    });
    assert.equal(passRes.allowed, true);
    assert.equal(passRes.mintMode, 'authorized_policy_mint');

    // 2. Revoked credential cannot satisfy holder gate
    const revokedRes = evaluateMintPolicy({
      collection: coll,
      policy,
      isCreator: false,
      quantity: 1,
      nowMs: now,
      minterIdentityId: BOB.agentId!,
      minterAgentName: 'bob',
      minterSuiBalanceMist: 5_000_000_000n,
      providedInviteCode: 'CORE-AUTH-99',
      userOwnedNfts: [makeOwnedNft({ collection_id: gateCollId, custom_state_json: { revoked: true } })],
      hasVerifiedSuiNsHandle: true,
    });
    assert.equal(revokedRes.allowed, false);
    assert.ok(revokedRes.reasons.some((r) => /holding at least 1 active NFT/i.test(r)));

    // 3. Per-wallet cap exceeded (already 1 + requesting 2 > 2)
    const capRes = evaluateMintPolicy({
      collection: coll,
      policy,
      isCreator: false,
      quantity: 2,
      nowMs: now,
      minterIdentityId: BOB.agentId!,
      minterAgentName: 'bob',
      minterSuiBalanceMist: 5_000_000_000n,
      providedInviteCode: 'CORE-AUTH-99',
      alreadyMintedByUser: 1,
      userOwnedNfts: [makeOwnedNft({ collection_id: gateCollId })],
      hasVerifiedSuiNsHandle: true,
    });
    assert.equal(capRes.allowed, false);
    assert.ok(capRes.reasons.some((r) => /Per-wallet mint limit/i.test(r)));

    // 4. Third-party recipient proxy blocked on policy_gated non-creator mint
    const proxyRes = evaluateMintPolicy({
      collection: coll,
      policy,
      isCreator: false,
      quantity: 1,
      nowMs: now,
      minterIdentityId: BOB.agentId!,
      minterOwnerAddress: BOB.address,
      minterAgentName: 'bob',
      minterSuiBalanceMist: 5_000_000_000n,
      providedInviteCode: 'CORE-AUTH-99',
      recipientAddress: CHARLIE.agentId!,
      userOwnedNfts: [makeOwnedNft({ collection_id: gateCollId })],
      hasVerifiedSuiNsHandle: true,
    });
    assert.equal(proxyRes.allowed, false);
    assert.ok(proxyRes.reasons.some((r) => /own verified iWallet/i.test(r)));

    // 5. Charlie failing multiple rules receives every unmet reason clearly
    const failAllRes = evaluateMintPolicy({
      collection: coll,
      policy,
      isCreator: false,
      quantity: 1,
      nowMs: now + 120_000, // after close
      minterIdentityId: CHARLIE.agentId!,
      minterAgentName: 'charlie',
      minterSuiBalanceMist: 1_000_000_000n, // < 3 SUI
      providedInviteCode: '',
      userOwnedNfts: [],
      hasVerifiedSuiNsHandle: false,
    });
    assert.equal(failAllRes.allowed, false);
    assert.equal(failAllRes.needsInviteCode, true);
    assert.ok(failAllRes.reasons.length >= 5);

    // 6. Empty policy_gated fails closed
    const emptyGated = evaluateMintPolicy({
      collection: coll,
      policy: { accessMode: 'policy_gated' },
      isCreator: false,
      quantity: 1,
      minterIdentityId: BOB.agentId!,
      minterSuiBalanceMist: 10_000_000_000n,
    });
    assert.equal(emptyGated.allowed, false);
    assert.ok(emptyGated.reasons.some((r) => /no active eligibility rules/i.test(r)));
  });

  it('classifies and preserves MINT_POLICY_DENIED messages cleanly in MCP envelope and user error sanitizer', () => {
    const rawMsg =
      'MINT_POLICY_DENIED: Cannot mint from "DAO Auth" — An invite / claim code is required to mint from "DAO Auth".';
    const classified = classifyMcpError(new Error(rawMsg));
    assert.equal(classified.code, 'MINT_POLICY_DENIED');
    assert.equal(classified.retryable, false);

    const unwrapped = unwrapUserActionableToolError({
      tool: 'mint_nft',
      result: JSON.stringify({
        ok: false,
        isError: true,
        errorCode: 'MINT_POLICY_DENIED',
        error: rawMsg,
      }),
    });
    assert.equal(unwrapped.handled, true);
    assert.equal(unwrapped.errorCode, 'MINT_POLICY_DENIED');
    assert.ok(unwrapped.reply && !unwrapped.reply.includes('MINT_POLICY_DENIED:'));
    assert.match(unwrapped.reply || '', /invite \/ claim code is required/i);
  });

  it('enforces private vs policy_gated collections end-to-end inside NftKioskService', async () => {
    const runTag = (Date.now() & 0xffff).toString(16).padStart(4, '0');
    const MOCK_PKG = '0x000000000000000000000000000000000000000000000000000000000000f001';
    const MOCK_POL = '0x000000000000000000000000000000000000000000000000000000000000f002';
    const COLL_PRIV = `0x0000${runTag}f0010001`;
    const CAP_PRIV = `0x0000${runTag}f0010002`;
    const COLL_GATED = `0x0000${runTag}f0010003`;
    const CAP_GATED = `0x0000${runTag}f0010004`;
    const KIOSK_A = `0x0000${runTag}f0010005`;
    const KCAP_A = `0x0000${runTag}f0010006`;

    let launchCounter = 0;
    let mintedSeq = 0;
    const capturedTargets: string[] = [];

    const svc = new NftKioskService({
      resolveProtocolConfig: async () => ({
        packageId: MOCK_PKG,
        transferPolicyId: MOCK_POL,
        nftType: `${MOCK_PKG}::collection::IWalletNft`,
        schemaVersion: '2.4',
      }),
      resolveUserVault: async (u) => ({
        identityId: u.agentId!,
        agentName:
          u.agentId === ALICE.agentId
            ? 'alice'
            : u.agentId === BOB.agentId
              ? 'bob'
              : 'charlie',
        ownerAddress: u.address!,
        gmail: u.gmail!,
        suiBalanceMist: u.agentId === CHARLIE.agentId ? 1_000_000_000n : 10_000_000_000n,
      }),
      estimateGasMist: async () => ({
        estimatedMist: 15_000_000n,
        budgetMist: 50_000_000n,
        availableMist: 5_000_000_000n,
      }),
      appendVaultGasShare: async () => ({ ok: true }),
      executeTx: async (tx) => {
        const data = tx.getData();
        const targets = data.commands
          .filter((c: any) => c.$kind === 'MoveCall')
          .map((c: any) => `${c.MoveCall.package}::${c.MoveCall.module}::${c.MoveCall.function}`);
        capturedTargets.push(...targets);
        if (targets.some((t) => t.endsWith('::create_collection'))) {
          launchCounter += 1;
          const isFirst = launchCounter === 1;
          return {
            digest: `DigestLaunchPolicy${launchCounter}`,
            createdObjects: [
              {
                objectId: isFirst ? COLL_PRIV : COLL_GATED,
                objectType: `${MOCK_PKG}::collection::NftCollection`,
              },
              {
                objectId: isFirst ? CAP_PRIV : CAP_GATED,
                objectType: `${MOCK_PKG}::collection::CollectionAdminCap`,
              },
              ...(targets.some((t) => t.endsWith('::kiosk::new'))
                ? [
                    { objectId: KIOSK_A, objectType: '0x2::kiosk::Kiosk' },
                    { objectId: KCAP_A, objectType: '0x2::kiosk::KioskOwnerCap' },
                  ]
                : []),
            ],
          };
        }
        if (targets.some((t) => t.endsWith('::update_collection'))) {
          return { digest: 'DigestUpdateLock', createdObjects: [] };
        }
        mintedSeq += 1;
        return {
          digest: `DigestMintPolicy${mintedSeq}`,
          createdObjects: [
            {
              objectId: `0x0000${runTag}f001010${mintedSeq}`,
              objectType: `${MOCK_PKG}::collection::IWalletNft`,
            },
          ],
        };
      },
    });

    // 1. Alice launches a private membership pass (defaults to private, mint_paused=true)
    const privLaunch: any = await svc.launchCollection(ALICE, {
      name: 'Alice Executive Pass',
      symbol: 'AEXEC',
      templateKind: 'membership_pass',
      deploymentMode: 'shared_fast',
    });
    assert.equal(privLaunch.status, 'launched');
    assert.equal(privLaunch.mintAccess, 'private');
    assert.equal(privLaunch.collection.mint_paused, true);
    assert.ok(
      capturedTargets.some((t) => t.endsWith('::update_collection')),
      'shared_fast private launch must immediately lock mint_paused=true on-chain'
    );

    // Bob is strictly blocked from minting Alice's private collection
    await assert.rejects(
      () => svc.mintNft(BOB, { collectionRef: COLL_PRIV }),
      /MINT_POLICY_DENIED:.*private collection/i
    );

    // Accidental mintPaused=false without mintAccess on private collection is rejected
    await assert.rejects(
      () => svc.updateCollection(ALICE, { collectionRef: COLL_PRIV, mintPaused: false }),
      /MINT_POLICY_DENIED:.*Private \(creator-only\)/i
    );

    // 2. Alice launches a policy_gated collection (allowlist + inviteCode + minSuiBalance=5)
    const gatedLaunch: any = await svc.launchCollection(ALICE, {
      name: 'Builders Auth NFT',
      symbol: 'BAUTH',
      templateKind: 'collectible_pfp',
      deploymentMode: 'shared_fast',
      allowlist: ['@bob', '@charlie'],
      inviteCode: 'BUILD-2026',
      minSuiBalance: 5,
      maxPerWallet: 1,
    });
    assert.equal(gatedLaunch.status, 'launched');
    assert.equal(gatedLaunch.mintAccess, 'policy_gated');
    assert.equal(gatedLaunch.collection.mint_paused, true);
    assert.equal(gatedLaunch.mintPolicy.requiresInviteCode, true);

    // Bob without invite code -> rejected
    await assert.rejects(
      () => svc.mintNft(BOB, { collectionRef: COLL_GATED }),
      /MINT_POLICY_DENIED:.*invite \/ claim code is required/i
    );

    // Charlie has invite code + allowlist, but only 1 SUI (< 5 SUI) -> rejected
    await assert.rejects(
      () => svc.mintNft(CHARLIE, { collectionRef: COLL_GATED, inviteCode: 'BUILD-2026' }),
      /MINT_POLICY_DENIED:.*at least 5 SUI/i
    );

    // Bob with valid invite code, allowlist, and 10 SUI -> succeeds via CollectionAdminCap!
    capturedTargets.length = 0;
    const bobMint: any = await svc.mintNft(BOB, {
      collectionRef: COLL_GATED,
      inviteCode: 'BUILD-2026',
      name: 'Bob Builder Auth #1',
    });
    assert.equal(bobMint.status, 'minted');
    assert.equal(bobMint.mintMode, 'authorized_policy_mint');
    assert.equal(bobMint.mintAccess, 'policy_gated');
    assert.ok(
      capturedTargets.some((t) => t.endsWith('::mint_to_address') || t.endsWith('::mint_nft')),
      `Policy-gated mint must execute via AdminCap (keeping public mint paused on-chain), got: ${capturedTargets.join(', ')}`
    );
    assert.equal(
      capturedTargets.some((t) => t.includes('::mint_public')),
      false,
      'Policy-gated mint must NEVER call permissionless mint_public*'
    );

    // Bob's 2nd mint attempt is blocked by durable maxPerWallet=1 cap
    await assert.rejects(
      () => svc.mintNft(BOB, { collectionRef: COLL_GATED, inviteCode: 'BUILD-2026' }),
      /MINT_POLICY_DENIED:.*Per-wallet mint limit/i
    );
  });

  it('auto-selects the cheapest eligible live phase in multi-phase drops and reports upcoming countdowns', () => {
    const now = Date.now();
    const policy = buildMintPolicyFromInput({
      templateKind: 'collectible_pfp',
      collectionName: 'Lagos Cyber',
      flat: {
        mintPhases: [
          {
            id: 'og',
            name: 'OG Allowlist',
            priceSui: 0,
            maxPerWallet: 1,
            phaseSupplyCap: 2,
            startAtMs: now - 60_000,
            endAtMs: now + 3_600_000,
            allowlist: ['@bob'],
          },
          {
            id: 'holder',
            name: 'Holder WL',
            priceSui: 0.5,
            maxPerWallet: 2,
            startAtMs: now - 60_000,
            endAtMs: now + 3_600_000,
            requiredCollectionRef: '0x' + 'f'.repeat(64),
            requiredCollectionId: '0x' + 'f'.repeat(64),
            requiredCollectionName: 'Founders Pass',
          },
          {
            id: 'public',
            name: 'Public',
            priceSui: 1.0,
            maxPerWallet: 5,
            startAtMs: now + 120_000, // upcoming in 2m
          },
        ],
      },
    });
    // Managed multi-phase drop MUST lock on-chain mint_paused=true
    assert.equal(computeOnChainMintPaused(policy), true);
    const pubView = toPublicMintPolicyView(policy);
    assert.equal(pubView.phases?.length, 3);
    assert.match(pubView.accessLabel, /3-Phase Drop/i);

    const coll = makeCollection({
      name: 'Lagos Cyber',
      mint_paused: true,
      contract_manifest_json: { mintPolicy: policy },
    });

    // Bob is on OG Allowlist AND holds Founders Pass -> auto-selects cheapest eligible phase (OG · 0 SUI)!
    const bobOg = evaluateMintPolicy({
      collection: coll,
      policy,
      isCreator: false,
      quantity: 1,
      nowMs: now,
      minterIdentityId: BOB.agentId!,
      minterAgentName: 'bob',
      minterSuiBalanceMist: 5_000_000_000n,
      userOwnedNfts: [makeOwnedNft({ collection_id: '0x' + 'f'.repeat(64) })],
      phaseMintedCounts: { og: 1 },
      userMintedByPhase: { og: 0 },
    });
    assert.equal(bobOg.allowed, true);
    assert.equal(bobOg.mintMode, 'authorized_policy_mint');
    assert.equal(bobOg.activePhase?.id, 'og');
    assert.equal(bobOg.effectivePriceSui, 0);
    assert.equal(bobOg.nextPhaseName, 'Public');
    assert.equal(bobOg.nextPhaseStartsAtMs, now + 120_000);

    // Once Bob already used his 1 OG slot, he automatically falls back to Holder WL (0.5 SUI)!
    const bobFallback = evaluateMintPolicy({
      collection: coll,
      policy,
      isCreator: false,
      quantity: 1,
      nowMs: now,
      minterIdentityId: BOB.agentId!,
      minterAgentName: 'bob',
      minterSuiBalanceMist: 5_000_000_000n,
      userOwnedNfts: [makeOwnedNft({ collection_id: '0x' + 'f'.repeat(64) })],
      phaseMintedCounts: { og: 1 },
      userMintedByPhase: { og: 1 },
    });
    assert.equal(bobFallback.allowed, true);
    assert.equal(bobFallback.activePhase?.id, 'holder');
    assert.equal(bobFallback.effectivePriceSui, 0.5);

    // Charlie is neither OG nor Holder while Public is upcoming -> denied with Public countdown!
    const charlieWait = evaluateMintPolicy({
      collection: coll,
      policy,
      isCreator: false,
      quantity: 1,
      nowMs: now,
      minterIdentityId: CHARLIE.agentId!,
      minterAgentName: 'charlie',
      minterSuiBalanceMist: 5_000_000_000n,
      userOwnedNfts: [],
    });
    assert.equal(charlieWait.allowed, false);
    assert.equal(charlieWait.nextPhaseName, 'Public');
    assert.equal(charlieWait.nextPhaseStartsAtMs, now + 120_000);

    // Once Public opens (now + 180_000), Charlie can mint in Public at 1.0 SUI!
    const charliePublic = evaluateMintPolicy({
      collection: coll,
      policy,
      isCreator: false,
      quantity: 2,
      nowMs: now + 180_000,
      minterIdentityId: CHARLIE.agentId!,
      minterAgentName: 'charlie',
      minterSuiBalanceMist: 5_000_000_000n,
      userOwnedNfts: [],
    });
    assert.equal(charliePublic.allowed, true);
    assert.equal(charliePublic.activePhase?.id, 'public');
    assert.equal(charliePublic.effectivePriceSui, 1.0);
  });

  it('guarantees zero duplicate 1-of-1 editionPool picks and computes trait rarity cleanly', () => {
    const pool = [
      { name: 'Cyber #1', imageUrl: 'https://cdn.example/1.png', tier: 'Legendary', attributes: { Visor: 'Laser', Suit: 'Gold' } },
      { name: 'Cyber #2', imageUrl: 'https://cdn.example/2.png', tier: 'Rare', attributes: { Visor: 'Neon', Suit: 'Obsidian' } },
      { name: 'Cyber #3', imageUrl: 'https://cdn.example/3.png', tier: 'Common', attributes: { Visor: 'Neon', Suit: 'Steel' } },
    ];
    const first = selectEditionsFromPool({ editionPool: pool, quantity: 2, randomize: true });
    assert.equal(first.picked.length, 2);
    assert.notEqual(first.picked[0]!.index, first.picked[1]!.index);
    const second = selectEditionsFromPool({
      editionPool: pool,
      usedIndices: first.nextUsedIndices,
      quantity: 1,
      randomize: true,
    });
    assert.equal(second.picked.length, 1);
    assert.equal(second.nextUsedIndices.length, 3);
    // Exhausted pool rejects 4th mint
    assert.throws(
      () => selectEditionsFromPool({ editionPool: pool, usedIndices: second.nextUsedIndices, quantity: 1 }),
      /Only 0 unminted official editions remain/i
    );

    // Trait rarity & blind-reveal truth sanitization
    const nfts: PlatformNftRecord[] = [
      makeOwnedNft({ nft_id: '0x1', tier: 'Legendary', attributes_json: { Visor: 'Laser' } }),
      makeOwnedNft({ nft_id: '0x2', tier: 'Common', attributes_json: { Visor: 'Neon' } }),
      makeOwnedNft({
        nft_id: '0x3',
        tier: 'Unrevealed',
        attributes_json: { Status: 'Unrevealed' },
        custom_state_json: {
          blindUnrevealed: true,
          _unrevealedTruth: { name: 'Secret Mythic #3', tier: 'Mythic', imageUrl: 'https://cdn.example/secret.png' },
        },
      }),
    ];
    const sanitized = sanitizeNftForPublic(nfts[2]!);
    assert.equal((sanitized.custom_state_json as any)._unrevealedTruth, undefined);
    assert.equal((sanitized.custom_state_json as any).blindUnrevealed, true);

    // Trait distribution excludes unrevealed mystery NFTs
    const traits = computeTraitDistribution(nfts);
    const visor = traits.find((t) => t.traitType === 'Visor');
    assert.ok(visor);
    assert.equal(visor.values.find((v) => v.value === 'Laser')?.rarityPct, 50);
    assert.equal(traits.some((t) => t.traitType === 'Status'), false);
  });

  it('enforces official_locked anti-spoofing and executes end-to-end Blind Reveal batch PTB', async () => {
    const runTag = ((Date.now() + 77) & 0xffff).toString(16).padStart(4, '0');
    const MOCK_PKG = '0x000000000000000000000000000000000000000000000000000000000000f011';
    const MOCK_POL = '0x000000000000000000000000000000000000000000000000000000000000f012';
    const COLL_BLIND = `0x0000${runTag}b1000001`;
    const CAP_BLIND = `0x0000${runTag}b1000002`;
    const KIOSK_A = `0x0000${runTag}b1000003`;
    const KCAP_A = `0x0000${runTag}b1000004`;
    const KIOSK_B = `0x0000${runTag}b1000005`;
    const KCAP_B = `0x0000${runTag}b1000006`;
    let kioskSeq = 0;
    let mintedSeq = 0;
    const capturedTargets: string[] = [];

    const svc = new NftKioskService({
      resolveProtocolConfig: async () => ({
        packageId: MOCK_PKG,
        transferPolicyId: MOCK_POL,
        nftType: `${MOCK_PKG}::collection::IWalletNft`,
        schemaVersion: '2.7',
      }),
      resolveUserVault: async (u) => ({
        identityId: u.agentId!,
        agentName: u.agentId === ALICE.agentId ? 'alice' : 'bob',
        ownerAddress: u.address!,
        gmail: u.gmail!,
        suiBalanceMist: 10_000_000_000n,
      }),
      estimateGasMist: async () => ({
        estimatedMist: 15_000_000n,
        budgetMist: 50_000_000n,
        availableMist: 5_000_000_000n,
      }),
      appendVaultGasShare: async () => ({ ok: true }),
      executeTx: async (tx) => {
        const data = tx.getData();
        const targets = data.commands
          .filter((c: any) => c.$kind === 'MoveCall')
          .map((c: any) => `${c.MoveCall.package}::${c.MoveCall.module}::${c.MoveCall.function}`);
        capturedTargets.push(...targets);
        if (targets.some((t) => t.endsWith('::create_collection'))) {
          return {
            digest: `DigestLaunchBlind${runTag}`,
            createdObjects: [
              { objectId: COLL_BLIND, objectType: `${MOCK_PKG}::collection::NftCollection` },
              { objectId: CAP_BLIND, objectType: `${MOCK_PKG}::collection::CollectionAdminCap` },
            ],
          };
        }
        if (targets.some((t) => t.endsWith('::kiosk::new'))) {
          kioskSeq += 1;
          return {
            digest: `DigestKioskBlind${kioskSeq}`,
            createdObjects: [
              { objectId: kioskSeq === 1 ? KIOSK_A : KIOSK_B, objectType: '0x2::kiosk::Kiosk' },
              { objectId: kioskSeq === 1 ? KCAP_A : KCAP_B, objectType: '0x2::kiosk::KioskOwnerCap' },
            ],
          };
        }
        if (targets.some((t) => t.endsWith('::mutate_metadata'))) {
          return { digest: `DigestRevealBlind${runTag}`, createdObjects: [] };
        }
        mintedSeq += 1;
        return {
          digest: `DigestMintBlind${runTag}_${mintedSeq}`,
          createdObjects: [
            {
              objectId: `0x0000${runTag}b199${String(mintedSeq).padStart(4, '0')}`,
              objectType: `${MOCK_PKG}::collection::IWalletNft`,
            },
          ],
        };
      },
    });

    const launched: any = await svc.launchCollection(ALICE, {
      name: 'Mystery Cyber Drop',
      symbol: 'MYST',
      templateKind: 'collectible_pfp',
      deploymentMode: 'shared_fast',
      mintAccess: 'community',
      metadataMode: 'official_locked',
      editionPool: [
        {
          name: 'Cyber Sovereign #1',
          description: '1-of-1 Sovereign',
          imageUrl: 'https://cdn.example/sovereign-1.png',
          tier: 'Mythic',
          attributes: { Crown: 'Obsidian' },
        },
      ],
      blindReveal: {
        enabled: true,
        placeholderName: 'Sealed Cyber Pod',
        placeholderImageUrl: 'https://cdn.example/mystery-pod.png',
      },
    });
    assert.equal(launched.status, 'launched');
    assert.equal(launched.collection.mint_paused, true);
    assert.equal(launched.collection.lock_in_kiosk_default, true);
    assert.equal(launched.mintPolicy.metadataMode, 'official_locked');
    assert.equal(launched.mintPolicy.blindReveal?.enabled, true);
    assert.equal(launched.mintPolicy.blindReveal?.revealed, false);

    // Bob tries to spoof custom name/tier/artwork while minting -> ignored! Receives mystery placeholder!
    const bobMint: any = await svc.mintNft(BOB, {
      collectionRef: COLL_BLIND,
      name: 'SPOOFED GOD MODE NFT',
      tier: 'FakeMythic',
      url: 'https://evil.example/fake.png',
    });
    assert.equal(bobMint.status, 'minted');
    assert.equal(bobMint.blindUnrevealed, true);
    assert.equal(bobMint.nfts[0].name, 'Sealed Cyber Pod #1');
    assert.equal(bobMint.nfts[0].tier, 'Unrevealed');
    assert.equal(bobMint.nfts[0].image_url, 'https://cdn.example/mystery-pod.png');
    // Private reveal truth MUST NOT leak in mint response!
    assert.equal((bobMint.nfts[0].custom_state_json as any)?._unrevealedTruth, undefined);

    // Non-creator Bob cannot trigger reveal
    await assert.rejects(
      () => svc.revealCollection(BOB, { collectionRef: COLL_BLIND }),
      /Forbidden/i
    );

    // Creator Alice triggers on-chain batch reveal -> mutates Bob's Kiosk-locked NFT via borrow_mut!
    capturedTargets.length = 0;
    const revealed: any = await svc.revealCollection(ALICE, { collectionRef: COLL_BLIND });
    assert.equal(revealed.status, 'revealed');
    assert.equal(revealed.revealedCount, 1);
    assert.equal(revealed.onChainRevealedCount, 1);
    assert.equal(revealed.revealedNfts[0].name, 'Cyber Sovereign #1');
    assert.equal(revealed.revealedNfts[0].tier, 'Mythic');
    assert.equal(revealed.revealedNfts[0].imageUrl, 'https://cdn.example/sovereign-1.png');
    assert.ok(capturedTargets.some((t) => t.endsWith('::kiosk::borrow_mut')));
    assert.ok(capturedTargets.some((t) => t.endsWith('::mutate_metadata')));
    assert.ok(capturedTargets.some((t) => t.endsWith('::set_attribute')));

    // Collection detail now reflects revealed status & live analytics
    const detail = await svc.getCollectionDetail(COLL_BLIND, BOB);
    assert.equal(detail.collection.blindReveal?.revealed, true);
    assert.equal(detail.analytics.uniqueHolders, 1);
    assert.equal(detail.items[0]?.name, 'Cyber Sovereign #1');
    assert.equal(detail.analytics.traitDistribution.some((t) => t.traitType === 'Crown'), true);
  });
});
