import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  assertCollectionOwnership,
  assertNftOwnership,
  computeAdaptivePublishGasBudget,
  computeRoyaltyMist,
  IDEAL_PUBLISH_GAS_MIST,
  mistToSuiNumber,
  NftKioskService,
  normalizeAttributesMap,
  suiToMist,
} from './nft-kiosk.service.js';
import { renderNftContractFromTemplate } from './nft-template-compiler.js';
import {
  computeVaultGasShareMist,
  GAS_SPONSOR_ALLOWANCE_MIST,
  gasStationAddress,
} from '../gas-station/gas-station.service.js';
import { NFT_KIOSK_TOOLS } from '../mcp/tools/nft-kiosk.tool.js';
import { buildReceiptFromStep } from '../agent/receipts.js';
import {
  assembleAgentContextPacket,
  classifyTurnDomains,
  shapeToolObservationForLlm,
} from '../agent/context-engine.js';
import { normalizeUserVoicePersona } from '../live-voice/voice-persona.js';
import { sanitizeSinglePersonaText } from '../orchestrator/briefing.js';
import { classifyMcpError } from '../mcp/tools/envelope.js';
import {
  sanitizeUserFacingReply,
  unwrapUserActionableToolError,
} from '../agent/user-error-sanitizer.js';
import { validatePlanAgainstCards } from '../orchestrator/capability-cards.js';
import { evaluateRiskGuard } from '../orchestrator/risk-guard.js';
import { OrchestratorBlackboard } from '../orchestrator/blackboard.js';
import { createExecutionContext } from '../auth/user-context.js';
import { createInitialSharedMemory } from '../agent/shared-memory.js';
import type { AuthUser } from '../auth/user-context.js';
import { isMissingSupabaseTableError, type NftCollectionRecord, type PlatformNftRecord } from '../db.js';

const ALICE: AuthUser = {
  kind: 'user',
  sub: 'alice@example.com',
  gmail: 'alice@example.com',
  address: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  agentId: '0x1111111111111111111111111111111111111111111111111111111111111111',
};

const BOB: AuthUser = {
  kind: 'user',
  sub: 'bob@example.com',
  gmail: 'bob@example.com',
  address: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  agentId: '0x2222222222222222222222222222222222222222222222222222222222222222',
};

describe('NFT Studio, Kiosk & Marketplace Agent (unit tests)', () => {
  it('computes MIST conversions, ceil-rounded creator royalties, and normalized trait maps accurately', () => {
    assert.equal(suiToMist(0.25), 250_000_000n);
    assert.equal(suiToMist(0), 0n);
    assert.equal(suiToMist(-5), 0n);
    assert.equal(mistToSuiNumber(1_500_000_000n), 1.5);

    // 5% royalty on 1 SUI = 0.05 SUI = 50,000,000 MIST
    assert.equal(computeRoyaltyMist(1_000_000_000n, 500), 50_000_000n);
    // 0% royalty = 0
    assert.equal(computeRoyaltyMist(1_000_000_000n, 0), 0n);
    // Ceiling rounding on tiny sale price matches Move royalty_rule::fee_amount
    assert.equal(computeRoyaltyMist(101n, 500), 6n);
    // Clamps royalty bps at MAX_ROYALTY_BPS (2500 = 25%)
    assert.equal(computeRoyaltyMist(1_000_000_000n, 9999), 250_000_000n);

    assert.deepEqual(
      normalizeAttributesMap([
        { key: ' rarity ', value: ' Mythic ' },
        { key: 'power', value: '120' },
        { key: '', value: 'ignored' },
      ]),
      { rarity: 'Mythic', power: '120' }
    );
  });

  it('enforces strict tenant ownership on NFT collections and individual NFTs', () => {
    const coll: NftCollectionRecord = {
      collection_id: '0xcoll1',
      admin_cap_id: '0xcap1',
      package_id: '0xpkg1',
      nft_type: '0xpkg1::collection::IWalletNft',
      transfer_policy_id: '0xpol1',
      creator_identity_id: ALICE.agentId!,
      creator_address: ALICE.address!,
      creator_gmail: ALICE.gmail!,
      name: 'Cyber Sui',
      symbol: 'CSUI',
      description: 'Test',
      image_url: '',
      banner_url: '',
      max_supply: 100,
      minted_count: 1,
      mint_price_mist: '0',
      royalty_bps: 500,
      lock_in_kiosk_default: true,
      mutable_metadata: true,
      mint_paused: false,
      tx_digest: null,
      created_at: '',
      updated_at: '',
    };

    assert.doesNotThrow(() => assertCollectionOwnership(coll, ALICE.agentId!, ALICE));
    assert.throws(() => assertCollectionOwnership(coll, BOB.agentId!, BOB), /Forbidden/i);

    const nft: PlatformNftRecord = {
      nft_id: '0xnft1',
      collection_id: '0xcoll1',
      nft_type: '0xpkg1::collection::IWalletNft',
      owner_identity_id: ALICE.agentId!,
      owner_address: ALICE.address!,
      owner_gmail: ALICE.gmail!,
      kiosk_id: '0xkiosk1',
      custody_state: 'KIOSK_LOCKED',
      name: 'Cyber Sui #1',
      description: '',
      image_url: '',
      project_url: '',
      tier: 'Mythic',
      edition: 1,
      attributes_json: { power: '120' },
      accessories_json: [],
      metadata_frozen: false,
      listed_price_mist: null,
      purchase_cap_id: null,
      reserved_buyer_address: null,
      last_tx_digest: null,
      created_at: '',
      updated_at: '',
    };

    assert.doesNotThrow(() => assertNftOwnership(nft, ALICE.agentId!, ALICE));
    assert.throws(() => assertNftOwnership(nft, BOB.agentId!, BOB), /Forbidden/i);
  });

  it('registers all 17 canonical NFT & Kiosk MCP tools with valid risk/readOnly metadata', () => {
    const names = NFT_KIOSK_TOOLS.map((t) => t.name);
    assert.equal(names.length, 17);
    for (const expected of [
      'list_nft_templates',
      'browse_nft_art_styles',
      'preview_nft_contract',
      'launch_nft_collection',
      'mint_nft',
      'update_nft_collection',
      'manage_my_kiosk',
      'browse_nft_marketplace',
      'lock_or_place_nft_in_kiosk',
      'manipulate_nft',
      'execute_nft_action',
      'list_nft_in_kiosk',
      'delist_nft_from_kiosk',
      'purchase_kiosk_nft',
      'withdraw_kiosk_profits',
      'transfer_nft',
      'burn_nft',
    ]) {
      assert.ok(names.includes(expected), `Missing tool ${expected}`);
    }

    const purchaseTool = NFT_KIOSK_TOOLS.find((t) => t.name === 'purchase_kiosk_nft')!;
    assert.equal(purchaseTool.agent, 'nft');
    assert.equal(purchaseTool.risk, 'F');
    assert.notEqual(purchaseTool.readOnly, true);

    const readTools = NFT_KIOSK_TOOLS.filter((t) => t.readOnly === true);
    assert.deepEqual(
      readTools.map((t) => t.name).sort(),
      [
        'browse_nft_art_styles',
        'browse_nft_marketplace',
        'list_nft_templates',
        'manage_my_kiosk',
        'preview_nft_contract',
      ]
    );
  });

  it('routes NFT Studio, DiceBear art styles, Kiosk lock, manipulation, and marketplace prompts into the nft domain', () => {
    for (const prompt of [
      'Launch an NFT collection called Cyber Sui with 5% royalty',
      'Show me DiceBear NFT art categories and styles or let me upload my collection',
      'Lock Cyber Sui #1 in my kiosk',
      'Mutate Cyber Sui #1 to add trait power=120 and attach a Plasma Sword accessory',
      'List my NFT in my kiosk for 1.5 SUI',
      'Withdraw my kiosk profits and royalties',
      'Freeze metadata on Cyber Sui #1',
      'Burn my unlocked test NFT',
    ]) {
      const domains = classifyTurnDomains(prompt);
      assert.ok(domains.has('nft'), `Expected prompt "${prompt}" to classify into "nft" domain`);
    }
  });

  it('validates compound NFT launch->mint->list DAG and enforces Risk Guard on purchase & external transfer_nft', () => {
    const validPlan = validatePlanAgainstCards({
      status: 'planned',
      summary: 'Launch Cyber Sui, mint #1 locked in Kiosk, and list for 2 SUI',
      tasks: [
        {
          id: 't1',
          specialist: 'nft',
          capability: 'launch_nft_collection',
          goal: 'Launch Cyber Sui collection',
          inputs: { name: 'Cyber Sui', royaltyPct: 5 },
          dependsOn: [],
          kind: 'prepare',
        },
        {
          id: 't2',
          specialist: 'nft',
          capability: 'mint_nft',
          goal: 'Mint Cyber Sui #1 locked in Kiosk',
          inputs: { collectionRef: 'Cyber Sui', lockInKiosk: true },
          dependsOn: ['t1'],
          kind: 'prepare',
        },
        {
          id: 't3',
          specialist: 'nft',
          capability: 'list_nft_in_kiosk',
          goal: 'List Cyber Sui #1 for 2 SUI',
          inputs: { nftRef: 'Cyber Sui #1', priceSui: 2 },
          dependsOn: ['t2'],
          kind: 'prepare',
        },
      ],
    });
    assert.equal(validPlan.valid, true, `Unexpected validation errors: ${validPlan.errors.join('; ')}`);

    // purchase_kiosk_nft MUST have kind: "commit"
    const badBuyPlan = validatePlanAgainstCards({
      status: 'planned',
      summary: 'Buy NFT with wrong kind',
      tasks: [
        {
          id: 't1',
          specialist: 'nft',
          capability: 'purchase_kiosk_nft',
          goal: 'Buy Cyber Sui #1',
          inputs: { nftRef: 'Cyber Sui #1', priceSui: 1 },
          dependsOn: [],
          kind: 'prepare',
        },
      ],
    });
    assert.equal(badBuyPlan.valid, false);

    // Risk Guard enforces spending cap on purchase_kiosk_nft
    const ctx = createExecutionContext({ user: ALICE, sessionId: 'sess-nft-rg' });
    const bb = new OrchestratorBlackboard('task-nft-1', createInitialSharedMemory(ctx, 'gemini-orchestrator'));
    const capRes = evaluateRiskGuard(
      {
        id: 't1',
        specialist: 'nft',
        capability: 'purchase_kiosk_nft',
        goal: 'Buy Cyber Sui #1 for 10 SUI',
        inputs: { nftRef: 'Cyber Sui #1', priceSui: 10 },
        dependsOn: [],
        kind: 'commit',
      },
      { userUtterance: 'Buy Cyber Sui #1 for 10 SUI', blackboard: bb, policyMaxAmount: 2 }
    );
    assert.equal(capRes.action, 'awaiting_user');
    assert.equal(capRes.code, 'EXCEEDS_POLICY_BUDGET');

    // Risk Guard pauses external transfer_nft until confirmed and blocks hallucinated external addresses
    const extUnverified = evaluateRiskGuard(
      {
        id: 't2',
        specialist: 'nft',
        capability: 'transfer_nft',
        goal: 'Transfer NFT to 0xdeadbeef11112222333344445555666677778888',
        inputs: {
          nftRef: 'Cyber Sui #1',
          recipientAddress: '0xdeadbeef11112222333344445555666677778888',
        },
        dependsOn: [],
        kind: 'prepare',
      },
      { userUtterance: 'Send my NFT to my friend', blackboard: bb }
    );
    assert.equal(extUnverified.action, 'reject');
    assert.equal(extUnverified.code, 'UNVERIFIED_RECIPIENT');

    const extNeedsConfirm = evaluateRiskGuard(
      {
        id: 't3',
        specialist: 'nft',
        capability: 'transfer_nft',
        goal: 'Transfer NFT to external.sui',
        inputs: { nftRef: 'Cyber Sui #1', recipientAddress: 'external.sui' },
        dependsOn: [],
        kind: 'prepare',
      },
      { userUtterance: 'Transfer Cyber Sui #1 to external.sui', blackboard: bb }
    );
    assert.equal(extNeedsConfirm.action, 'awaiting_user');
    assert.equal(extNeedsConfirm.code, 'NEEDS_EXTERNAL_CONFIRMATION');
  });

  it('builds structured ExecutionReceipts for NFT collection launch, manipulation, listing, and Kiosk purchase', () => {
    const launchReceipt = buildReceiptFromStep({
      tool: 'launch_nft_collection',
      args: { name: 'Cyber Sui' },
      result: JSON.stringify({
        status: 'launched',
        collection: { collection_id: '0xcoll1', name: 'Cyber Sui', symbol: 'CSUI', royalty_bps: 500 },
        kioskId: '0xkiosk1',
        digest: 'DigestLaunch123',
      }),
    });
    assert.ok(launchReceipt);
    assert.equal(launchReceipt?.type, 'LAUNCH');
    assert.match(launchReceipt?.title || '', /Cyber Sui/);
    assert.ok(launchReceipt?.objects.some((o) => o.id === '0xcoll1'));
    assert.ok(launchReceipt?.objects.some((o) => o.id === '0xkiosk1'));

    const manipReceipt = buildReceiptFromStep({
      tool: 'manipulate_nft',
      args: { nftRef: 'Cyber Sui #1' },
      result: JSON.stringify({
        status: 'manipulated',
        inKiosk: true,
        changes: ['set power=120', 'attached "Plasma Sword" to slot "weapon"'],
        nft: { nft_id: '0xnft1', name: 'Cyber Sui #1', kiosk_id: '0xkiosk1', custody_state: 'KIOSK_LOCKED' },
        digest: 'DigestManip456',
      }),
    });
    assert.ok(manipReceipt);
    assert.equal(manipReceipt?.type, 'NFT');
    assert.match(manipReceipt?.subtitle || '', /borrow_mut/);
    assert.equal(manipReceipt?.summarySteps.length, 2);

    const buyReceipt = buildReceiptFromStep({
      tool: 'purchase_kiosk_nft',
      args: { nftRef: 'Cyber Sui #1' },
      result: JSON.stringify({
        status: 'purchased',
        nft: { nft_id: '0xnft1', name: 'Cyber Sui #1' },
        buyerKioskId: '0xbuyerkiosk',
        custodyState: 'KIOSK_LOCKED',
        priceSui: 1,
        royaltySui: 0.05,
        digest: 'DigestBuy789',
      }),
    });
    assert.ok(buyReceipt);
    assert.equal(buyReceipt?.type, 'BUY');
    assert.match(buyReceipt?.subtitle || '', /Groth16 ZK/);
  });

  it('computes adaptive Move publish gas budgets and detects missing Supabase schema cache tables cleanly', () => {
    // Gas Station balance above realistic publish floor (0.13 SUI) adapts gracefully with headroom
    const adapted = computeAdaptivePublishGasBudget(130_000_000n);
    assert.equal(adapted.ok, true);
    if (adapted.ok) {
      assert.equal(adapted.gasBudgetMist, 125_000_000n);
    }

    // Well-funded Gas Station caps at IDEAL_PUBLISH_GAS_MIST (0.15 SUI)
    const ideal = computeAdaptivePublishGasBudget(500_000_000n);
    assert.equal(ideal.ok, true);
    if (ideal.ok) {
      assert.equal(ideal.gasBudgetMist, IDEAL_PUBLISH_GAS_MIST);
    }

    // Depleted Gas Station fails fast with actionable low-SUI info before spending gas on Kiosk/compile
    const tooLow = computeAdaptivePublishGasBudget(101_221_739n);
    assert.equal(tooLow.ok, false);
    if (!tooLow.ok) {
      assert.equal(tooLow.availableMist, 101_221_739n);
      assert.equal(tooLow.minRequiredMist, 110_000_000n);
    }

    // Missing Supabase table detection (PGRST205 schema cache miss & Postgres 42P01)
    assert.equal(
      isMissingSupabaseTableError({
        code: 'PGRST205',
        message: "Could not find the table 'public.user_kiosks' in the schema cache",
      }),
      true
    );
    assert.equal(
      isMissingSupabaseTableError({
        code: '42P01',
        message: 'relation "public.nft_collections" does not exist',
      }),
      true
    );
    assert.equal(
      isMissingSupabaseTableError({
        code: '42501',
        message: 'permission denied for table user_kiosks',
      }),
      false
    );
  });

  it('scrubs leaked internal tool function names and equips NFT context slice with DiceBear auto-open & non-retry rules', () => {
    const leaked =
      "Great! I'm executing the execute_iwallet_action function to begin setting up your custom NFT collection for the car racing context.";
    const scrubbed = sanitizeSinglePersonaText(leaked);
    assert.doesNotMatch(scrubbed, /execute_iwallet_action/i);
    assert.doesNotMatch(scrubbed, /\bfunction\b/i);
    assert.match(scrubbed, /NFT collection/i);

    const persona = normalizeUserVoicePersona({
      gender: 'masculine',
      voiceName: 'Charon',
      dictionStyle: 'conversational',
      accentLocale: 'en-US',
    });
    const nftPacket = assembleAgentContextPacket({
      agentCallName: 'georgegoldman',
      agentPronunciation: 'george goldman',
      suinsName: 'georgegoldman.iwallet.sui',
      identityId: '0x65922a0e04c696cf7e180ab6845420ea1ce45c137f20d32ce1c0da29a138c12e',
      custodyMode: 'agent-seal',
      parentDomain: 'iwallet.sui',
      voicePersona: persona,
      domains: classifyTurnDomains('Create an NFT collection called Car Racing Lagos'),
      groundedAliases: [],
      memoryPromptBlock: '',
    });
    assert.match(nftPacket, /browse_nft_art_styles/);
    assert.match(nftPacket, /retryable=false/);

    // Compact observation shaping for browse_nft_art_styles & non-retryable launch error
    const shapedArt = shapeToolObservationForLlm(
      'browse_nft_art_styles',
      JSON.stringify({
        kind: 'nft_art_studio',
        totalStyles: 69,
        animatedStyleCount: 22,
        dicebearVersion: '11.x',
        categories: [{ id: 'characters', label: 'Characters', styleCount: 18, styles: [] }],
        uploadSupported: true,
      }),
      false
    );
    assert.match(shapedArt, /"totalStyles":69/);
    assert.match(shapedArt, /"dicebearVersion":"11.x"/);

    const shapedErr = shapeToolObservationForLlm(
      'launch_nft_collection',
      JSON.stringify({
        ok: false,
        errorCode: 'GAS_STATION_UNAVAILABLE',
        retryable: false,
        error: 'GAS_STATION_LOW_SUI: Gas Station balance is too low.',
      }),
      true
    );
    assert.match(shapedErr, /Do NOT retry/i);
    assert.doesNotMatch(shapedErr, /GAS_STATION_LOW_SUI/);
    assert.match(shapedErr, /There was a problem trying to create your NFT collection/i);
  });

  it('classifies InsufficientGas as GAS_STATION_UNAVAILABLE and never leaks raw MCP JSON to users', () => {
    const gasClassified = classifyMcpError(
      new Error('Transaction resolution failed: InsufficientGas')
    );
    assert.equal(gasClassified.code, 'GAS_STATION_UNAVAILABLE');
    assert.equal(gasClassified.retryable, false);

    // Exact leaked payload captured during live testing must NEVER surface as JSON
    const leakedEnvelope = JSON.stringify(
      {
        ok: false,
        errorCode: 'INSUFFICIENT_IWALLET_BALANCE',
        retryable: false,
        error: 'Error launching NFT collection: Transaction resolution failed: InsufficientGas',
        _mcp: {
          server: 'iwallet-wallet-kiosk-launch-mcp',
          tool: 'launch_nft_collection',
          durationMs: 24441,
        },
      },
      null,
      2
    );

    const unwrapped = unwrapUserActionableToolError({
      tool: 'launch_nft_collection',
      result: leakedEnvelope,
    });
    assert.equal(unwrapped.handled, true);
    assert.equal(unwrapped.isInternal, true);
    assert.equal(
      unwrapped.reply,
      'There was a problem trying to create your NFT collection. Please try again in a moment.'
    );
    assert.doesNotMatch(unwrapped.reply || '', /\{|_mcp|InsufficientGas|errorCode|launch_nft_collection/);

    const sanitized = sanitizeUserFacingReply(leakedEnvelope, [
      { tool: 'launch_nft_collection', result: leakedEnvelope },
    ]);
    assert.equal(
      sanitized,
      'There was a problem trying to create your NFT collection. Please try again in a moment.'
    );

    // Genuine user-actionable wallet error unwraps cleanly without raw JSON
    const realWalletLow = unwrapUserActionableToolError({
      tool: 'send_asset',
      result: JSON.stringify({
        ok: false,
        errorCode: 'INSUFFICIENT_IWALLET_BALANCE',
        retryable: false,
        error: 'INSUFFICIENT_IWALLET_BALANCE: Your vault holds 0.5 SUI, which is below 5 SUI.',
      }),
    });
    assert.equal(realWalletLow.handled, true);
    assert.equal(realWalletLow.isInternal, undefined);
    assert.equal(realWalletLow.reply, 'Your vault holds 0.5 SUI, which is below 5 SUI.');
    assert.doesNotMatch(realWalletLow.reply || '', /\{|INSUFFICIENT_IWALLET_BALANCE/);

    // Successful federated MCP payloads carrying `_mcp` metadata MUST NOT be misclassified as errors!
    const okArtStudio = unwrapUserActionableToolError({
      tool: 'browse_nft_art_styles',
      result: JSON.stringify({
        ok: true,
        status: 'art_studio_ready',
        kind: 'nft_art_studio',
        collectionName: 'Car Racing Lagos',
        _mcp: {
          server: 'iwallet-wallet-kiosk-launch-mcp',
          tool: 'browse_nft_art_styles',
        },
      }),
    });
    assert.equal(okArtStudio.handled, false);

    const pendingZkLaunch = unwrapUserActionableToolError({
      tool: 'launch_nft_collection',
      result: JSON.stringify({
        status: 'REQUIRES_CLIENT_ZK_PROOF',
        intentId: 'zk-intent-123',
        _mcp: {
          server: 'iwallet-wallet-kiosk-launch-mcp',
          tool: 'launch_nft_collection',
        },
      }),
    });
    assert.equal(pendingZkLaunch.handled, false);
  });

  it('calculates vault gas share above 0.05 SUI allowance, renders single-PTB init launch, and enforces vault balance & device pause', async () => {
    // 1. <= 0.05 SUI -> 100% Gas Station sponsored, vault pays 0
    const cheap = computeVaultGasShareMist({ estimatedMist: 30_000_000n });
    assert.equal(cheap.vaultShareMist, 0n);
    assert.equal(cheap.sponsoredMist, 30_000_000n);

    const boundary = computeVaultGasShareMist({ estimatedMist: GAS_SPONSOR_ALLOWANCE_MIST });
    assert.equal(boundary.vaultShareMist, 0n);
    assert.equal(boundary.sponsoredMist, GAS_SPONSOR_ALLOWANCE_MIST);

    // 2. 1.1505 SUI + 0.012 SUI overhead - 0.05 SUI allowance = 1.1125 -> rounds up to 1.113 SUI
    const publishShare = computeVaultGasShareMist({ estimatedMist: 1_150_500_000n });
    assert.equal(publishShare.vaultShareMist, 1_113_000_000n);
    assert.equal(publishShare.sponsoredMist, 50_000_000n);

    // 3. Rendered contract with launchConfig emits iw_launch::init creating policy + rules + collection
    const rendered = renderNftContractFromTemplate({
      name: 'Car Racing Lagos',
      symbol: 'CRL',
      templateKind: 'collectible_pfp',
      transferable: true,
      launchConfig: {
        creator: ALICE.agentId!,
        name: 'Car Racing Lagos',
        symbol: 'CRL',
        description: 'Racing community drop',
        imageUrl: 'https://api.dicebear.com/11.x/adventurer/svg?seed=crl',
        bannerUrl: '',
        maxSupply: 100,
        mintPriceMist: 0,
        royaltyBps: 100,
        lockInKioskDefault: true,
        mutableMetadata: true,
      },
    });
    assert.equal(rendered.manifest.initLaunch, true);
    assert.ok(rendered.launchModuleSource);
    assert.match(rendered.launchModuleSource!, /module crl::iw_launch;/);
    assert.match(rendered.launchModuleSource!, /royalty_rule::add/);
    assert.match(rendered.launchModuleSource!, /kiosk_lock_rule::add/);
    assert.match(rendered.launchModuleSource!, /crl::create_collection/);

    // 4. Execution wrapper: <= 0.05 SUI skips vault withdrawal; > 0.05 SUI calls vault withdrawal ONCE
    let gasShareCalls = 0;
    let lastRecipient = '';
    let lastShareMist = 0n;
    let txCalls = 0;

    const cheapSvc = new NftKioskService({
      resolveProtocolConfig: async () => ({
        packageId: '0xpkgshared',
        transferPolicyId: '0xpolshared',
        nftType: '0xpkgshared::collection::IWalletNft',
      }),
      resolveUserVault: async () => ({
        identityId: ALICE.agentId!,
        agentName: 'alice',
        ownerAddress: ALICE.address!,
        gmail: ALICE.gmail!,
        suiBalanceMist: 10_000_000_000n,
      }),
      estimateGasMist: async () => ({
        estimatedMist: 20_000_000n,
        budgetMist: 50_000_000n,
        availableMist: 5_000_000_000n,
      }),
      appendVaultGasShare: async (_tx, p) => {
        gasShareCalls += 1;
        lastRecipient = p.recipientAddress;
        lastShareMist = p.vaultShareMist;
        return { ok: true };
      },
      executeTx: async () => {
        txCalls += 1;
        return {
          digest: 'DigestCheapLaunch',
          createdObjects: [
            { objectId: '0xcollcheap', objectType: '0xpkgshared::collection::NftCollection' },
            { objectId: '0xcapcheap', objectType: '0xpkgshared::collection::CollectionAdminCap' },
          ],
        };
      },
    });
    const cheapRes: any = await cheapSvc.launchCollection(ALICE, {
      name: 'Cheap Shared',
      symbol: 'CHP',
      deploymentMode: 'shared_fast',
    });
    assert.equal(cheapRes.status, 'launched');
    assert.equal(txCalls, 1);
    assert.equal(gasShareCalls, 0);

    // 5. > 0.05 SUI with low vault balance throws clean user-actionable INSUFFICIENT_IWALLET_BALANCE
    const poorSvc = new NftKioskService({
      resolveProtocolConfig: async () => ({
        packageId: '0xpkgshared',
        transferPolicyId: '0xpolshared',
        nftType: '0xpkgshared::collection::IWalletNft',
      }),
      resolveUserVault: async () => ({
        identityId: ALICE.agentId!,
        agentName: 'alice',
        ownerAddress: ALICE.address!,
        gmail: ALICE.gmail!,
        suiBalanceMist: 200_000_000n, // only 0.2 SUI
      }),
      estimateGasMist: async () => ({
        estimatedMist: 1_150_500_000n,
        budgetMist: 1_380_000_000n,
        availableMist: 5_000_000_000n,
      }),
      executeTx: async () => ({ digest: 'never', createdObjects: [] }),
    });
    await assert.rejects(
      () => poorSvc.launchCollection(ALICE, { name: 'Too Pricey', symbol: 'PRC', deploymentMode: 'shared_fast' }),
      /INSUFFICIENT_IWALLET_BALANCE: Your iWallet needs 1\.113 SUI to cover network fees/
    );

    // 6. > 0.05 SUI with device custody pause returns REQUIRES_CLIENT_ZK_PROOF without executing tx
    let executedOnPause = false;
    const pauseSvc = new NftKioskService({
      resolveProtocolConfig: async () => ({
        packageId: '0xpkgshared',
        transferPolicyId: '0xpolshared',
        nftType: '0xpkgshared::collection::IWalletNft',
      }),
      resolveUserVault: async () => ({
        identityId: ALICE.agentId!,
        agentName: 'alice',
        ownerAddress: ALICE.address!,
        gmail: ALICE.gmail!,
        suiBalanceMist: 10_000_000_000n,
      }),
      estimateGasMist: async () => ({
        estimatedMist: 1_150_500_000n,
        budgetMist: 1_380_000_000n,
        availableMist: 5_000_000_000n,
      }),
      appendVaultGasShare: async (_tx, p) => {
        gasShareCalls += 1;
        lastRecipient = p.recipientAddress;
        lastShareMist = p.vaultShareMist;
        return {
          status: 'REQUIRES_CLIENT_ZK_PROOF',
          custodyMode: 'user-machine',
          pendingZkIntent: { intentId: 'int-gas-1', action: 'nft_gas_share', amountBase: p.vaultShareMist.toString() },
          message: 'Confirm network fee on device',
        };
      },
      executeTx: async () => {
        executedOnPause = true;
        return { digest: 'never', createdObjects: [] };
      },
    });
    const pausedRes: any = await pauseSvc.launchCollection(ALICE, {
      name: 'Device Pause',
      symbol: 'DEV',
      deploymentMode: 'shared_fast',
    });
    assert.equal(pausedRes.status, 'REQUIRES_CLIENT_ZK_PROOF');
    assert.equal(executedOnPause, false);
    assert.equal(gasShareCalls, 1);
    assert.equal(lastRecipient, gasStationAddress);
    assert.equal(lastShareMist, 1_113_000_000n);

    // 7. Receipt includes Network fee from your iWallet & Sponsored by iWallet metrics
    const feeReceipt = buildReceiptFromStep({
      tool: 'launch_nft_collection',
      args: { name: 'Car Racing Lagos' },
      result: JSON.stringify({
        status: 'launched',
        collection: { collection_id: '0xcoll1', name: 'Car Racing Lagos', symbol: 'CRL', royalty_bps: 100 },
        kioskId: '0xkiosk1',
        digest: 'DigestSinglePtb123',
        vaultGasShareSui: 1.113,
        sponsoredGasSui: 0.05,
      }),
    });
    assert.ok(feeReceipt);
    assert.ok(
      feeReceipt?.metrics.some(
        (m) => m.label === 'Network fee from your iWallet' && m.value === '1.113 SUI'
      )
    );
    assert.ok(
      feeReceipt?.metrics.some(
        (m) => m.label === 'Sponsored by iWallet' && m.value === '0.05 SUI'
      )
    );
  });
});
