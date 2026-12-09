import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Transaction } from '@mysten/sui/transactions';
import { z } from 'zod';
import {
  appendDirectDisplayV2Registration,
  assertCollectionOwnership,
  assertNftOwnership,
  buildSuiscanCollectionUrl,
  computeAdaptivePublishGasBudget,
  computeRoyaltyMist,
  detectNftMediaMeta,
  encodeMoveUrlArg,
  IDEAL_PUBLISH_GAS_MIST,
  mistToSuiNumber,
  NftKioskService,
  normalizeAttributesMap,
  suiToMist,
} from './nft-kiosk.service.js';
import {
  DEFAULT_NFT_WEBSITE_URL,
  renderNftContractFromTemplate,
  resolveDefaultNftProjectUrl,
} from './nft-template-compiler.js';
import {
  computeSelectableGasProbeCeilingMist,
  computeVaultGasPrefundMist,
  computeVaultGasShareMist,
  GAS_SPONSOR_ALLOWANCE_MIST,
  gasStationAddress,
  PREFUND_TX_GAS_BUDGET_MIST,
} from '../gas-station/gas-station.service.js';
import { computeObjectIdTagV7 } from '../iwallet_zk.js';
import { NFT_KIOSK_TOOLS } from '../mcp/tools/nft-kiosk.tool.js';
import { buildReceiptFromStep } from '../agent/receipts.js';
import {
  assembleAgentContextPacket,
  classifyTurnDomains,
  parseOpenNftArtStudioFastPath,
  shapeToolObservationForLlm,
} from '../agent/context-engine.js';
import { detectReadOnlyFastLane } from '../orchestrator/scheduler.js';
import { normalizeUserVoicePersona } from '../live-voice/voice-persona.js';
import { sanitizeSinglePersonaText } from '../orchestrator/briefing.js';
import { classifyMcpError } from '../mcp/tools/envelope.js';
import {
  describePendingZkIntentConversational,
  describeZkActionConversationalNoun,
  sanitizeUserFacingReply,
  unwrapUserActionableToolError,
} from '../agent/user-error-sanitizer.js';
import {
  mergeSelectedNftArtworkIntoToolArgs,
  sanitizeSelectedNftArtwork,
  shouldInterceptNftToolForPictureSelection,
} from '../agent/agent.service.js';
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

  it('registers all 20 canonical NFT & Kiosk MCP tools with valid risk/readOnly metadata', () => {
    const names = NFT_KIOSK_TOOLS.map((t) => t.name);
    assert.equal(names.length, 20);
    for (const expected of [
      'list_nft_templates',
      'browse_nft_art_styles',
      'preview_nft_contract',
      'launch_nft_collection',
      'mint_nft',
      'update_nft_collection',
      'check_mint_eligibility',
      'reveal_nft_collection',
      'manage_my_kiosk',
      'browse_nft_marketplace',
      'discover_external_sui_nfts',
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
        'check_mint_eligibility',
        'discover_external_sui_nfts',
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

    // Risk Guard blocks hallucinated external addresses on transfer_nft while allowing explicitly provided recipients autonomously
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

    const extAllowed = evaluateRiskGuard(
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
    assert.equal(extAllowed.action, 'allow');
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

    // Conversational pending-intent copy & sanitizer eliminate "Groth16 ZK proof" and "nft gas share"
    const nftGasIntent = {
      action: 'nft_gas_share',
      amountHuman: '1.129 SUI',
      asset: 'SUI',
      actionPayload: {
        method: 'launchCollection',
        input: { name: 'Car Racing Lagos' },
      },
    };
    assert.equal(describeZkActionConversationalNoun(nftGasIntent), 'NFT collection');
    const convLaunch = describePendingZkIntentConversational(nftGasIntent);
    assert.match(convLaunch, /Car Racing Lagos/);
    assert.doesNotMatch(convLaunch, /groth16|zk|proof|gas share|on-chain/i);

    const scrubbedLegacy = sanitizeUserFacingReply(
      'Generating your Groth16 ZK proof and submitting your nft gas share on-chain now...'
    );
    assert.doesNotMatch(scrubbedLegacy, /groth16|zk|proof|gas share|on-chain/i);

    const shapedPendingLaunch = shapeToolObservationForLlm(
      'launch_nft_collection',
      JSON.stringify({
        status: 'REQUIRES_CLIENT_ZK_PROOF',
        pendingZkIntent: nftGasIntent,
      })
    );
    assert.match(shapedPendingLaunch, /"status":"IN_PROGRESS"/);
    assert.doesNotMatch(shapedPendingLaunch, /Groth16 ZK proof/i);
  });

  it('calculates vault gas share above 0.05 SUI allowance, renders single-PTB init launch, and enforces vault balance & device pause', async () => {
    // 1. Empty / new iWallet (0 SUI) with <= 0.05 SUI gas -> 100% Gas Station sponsored, vault pays 0
    const cheapNewWallet = computeVaultGasShareMist({
      estimatedMist: 30_000_000n,
      vaultSuiBalanceMist: 0n,
    });
    assert.equal(cheapNewWallet.vaultShareMist, 0n);
    assert.equal(cheapNewWallet.sponsoredMist, 30_000_000n);

    // Funded iWallet (1 SUI) with 0.03 SUI gas -> vault reimburses 100% (0.03 + 0.012 = 0.042 SUI), Gas Station drains 0!
    const cheapFundedWallet = computeVaultGasShareMist({
      estimatedMist: 30_000_000n,
      vaultSuiBalanceMist: 1_000_000_000n,
    });
    assert.equal(cheapFundedWallet.vaultShareMist, 42_000_000n);
    assert.equal(cheapFundedWallet.sponsoredMist, 0n);

    const boundary = computeVaultGasShareMist({ estimatedMist: GAS_SPONSOR_ALLOWANCE_MIST });
    assert.equal(boundary.vaultShareMist, 0n);
    assert.equal(boundary.sponsoredMist, GAS_SPONSOR_ALLOWANCE_MIST);

    // Split coinBalance (1.22 SUI) + addressBalance (3.83 SUI) = 5.06 SUI total must NOT probe at 5.0 SUI
    const splitProbe = computeSelectableGasProbeCeilingMist({
      totalBalanceMist: 5_060_634_359n,
      coinBalanceMist: 1_221_613_456n,
      addressBalanceMist: 3_839_020_903n,
      unlockedCoinsMist: 1_221_613_456n,
    });
    assert.equal(splitProbe.preferCoins, false);
    assert.equal(splitProbe.selectableMist, 3_839_020_903n);
    assert.ok(
      splitProbe.probeBudgetMist < 3_839_020_903n && splitProbe.probeBudgetMist > 3_800_000_000n,
      `Expected probeBudgetMist ~3.837 SUI, got ${splitProbe.probeBudgetMist}`
    );

    const coinDominantProbe = computeSelectableGasProbeCeilingMist({
      totalBalanceMist: 4_500_000_000n,
      coinBalanceMist: 3_500_000_000n,
      addressBalanceMist: 1_000_000_000n,
      unlockedCoinsMist: 3_500_000_000n,
    });
    assert.equal(coinDominantProbe.preferCoins, true);
    assert.equal(coinDominantProbe.selectableMist, 3_500_000_000n);

    // 2. 1.1505 SUI + 0.012 SUI overhead - 0.05 SUI allowance = 1.1125 -> rounds up to 1.113 SUI
    const publishShare = computeVaultGasShareMist({ estimatedMist: 1_150_500_000n });
    assert.equal(publishShare.vaultShareMist, 1_113_000_000n);
    assert.equal(publishShare.sponsoredMist, 50_000_000n);

    // 3. Rendered v2.5 mainnet-standard contract emits ONE canonical Publisher + TransferPolicy in main::init,
    //    Sui create-nft `url: Url` + `website: Url` core fields, key-only `NftCollection` with `cover_url: String`,
    //    isolated `accessory::NftAccessory`, NO custom `kiosk_lock_rule` module, and Display V2 `image_url` -> `{url}`.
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
        url: 'https://api.dicebear.com/11.x/adventurer/svg?seed=crl',
        projectUrl: 'https://iwalletfi.vercel.app/',
        maxSupply: 100,
        mintPriceMist: 0,
        royaltyBps: 100,
        lockInKioskDefault: true,
        mutableMetadata: true,
      },
    });
    assert.equal(rendered.manifest.schemaVersion, '2.7');
    assert.match(rendered.mainMoveSource, /public fun deposit_collection_proceeds\(/);
    assert.equal(rendered.launchModuleSource, null);
    assert.equal(rendered.kioskLockRuleSource, null);
    assert.match(rendered.accessoryModuleSource, /public struct NftAccessory has key, store/);
    assert.equal(rendered.mainMoveSource.includes('public struct NftAccessory '), false);
    assert.match(rendered.mainMoveSource, /public struct NftCollection has key \{/);
    assert.match(rendered.mainMoveSource, /public struct Attribute has copy, drop, store/);
    assert.match(rendered.mainMoveSource, /token_id: u64/);
    assert.match(rendered.mainMoveSource, /url: Url/);
    assert.match(rendered.mainMoveSource, /website: Url/);
    assert.match(rendered.mainMoveSource, /url: vector<u8>/);
    assert.match(rendered.mainMoveSource, /website: vector<u8>/);
    assert.match(rendered.mainMoveSource, /url: url::new_unsafe_from_bytes\(url\)/);
    assert.match(rendered.mainMoveSource, /website: url::new_unsafe_from_bytes\(website\)/);
    assert.equal(rendered.mainMoveSource.includes('banner_url'), false);
    assert.match(rendered.mainMoveSource, /public fun name\(nft: &CarRacingLagosNft\): &String/);
    assert.match(rendered.mainMoveSource, /public fun description\(nft: &CarRacingLagosNft\): &String/);
    assert.match(rendered.mainMoveSource, /public fun url\(nft: &CarRacingLagosNft\): &Url/);
    assert.match(rendered.mainMoveSource, /public fun website\(nft: &CarRacingLagosNft\): &Url/);
    assert.match(rendered.mainMoveSource, /public fun collection_url\(collection: &NftCollection\): &String/);
    assert.match(rendered.mainMoveSource, /media_type: String/);
    assert.match(rendered.mainMoveSource, /animated: bool/);
    assert.match(rendered.mainMoveSource, /animation_url: String/);
    assert.match(rendered.mainMoveSource, /attributes: vector<Attribute>/);
    assert.match(rendered.mainMoveSource, /transfer_policy::new<CarRacingLagosNft>\(&publisher, ctx\)/);
    assert.equal(rendered.mainMoveSource.includes('burn_publisher'), false);
    assert.deepEqual(rendered.manifest.displayV2Fields, [
      'name',
      'description',
      'image_url',
      'collection',
      'collection_description',
      'creator',
      'link',
      'project_url',
    ]);
    assert.equal(rendered.manifest.supportsMoveNativeMint, true);
    assert.match(rendered.mainMoveSource, /public fun mint_to_kiosk/);
    assert.match(rendered.mainMoveSource, /public fun mint_to_address/);
    assert.match(rendered.mainMoveSource, /public fun mint_public_to_kiosk/);
    assert.match(rendered.mainMoveSource, /public fun mint_public_to_address/);

    // Verify v2.4 & v2.3 encode url/website as vector<u8> bytes (matching Sui create-nft url::new_unsafe_from_bytes)
    // while keeping v2.2 backward-compatible with String
    const v24Tx = new Transaction();
    const v24Arg = encodeMoveUrlArg(v24Tx, 'https://iwalletfi.vercel.app/', '2.4');
    const v23Arg = encodeMoveUrlArg(v24Tx, 'https://iwalletfi.vercel.app/', '2.3');
    const v22Arg = encodeMoveUrlArg(v24Tx, 'https://iwalletfi.vercel.app/', '2.2');
    assert.ok(v24Arg && v23Arg && v22Arg);
    const inputs = v24Tx.getData().inputs as any[];
    assert.equal(inputs.length, 3);
    assert.equal(inputs[0].Pure.bytes, inputs[1].Pure.bytes);
    assert.equal(inputs[0].Pure.bytes, inputs[2].Pure.bytes);
    assert.equal(resolveDefaultNftProjectUrl(), DEFAULT_NFT_WEBSITE_URL);
    assert.equal(resolveDefaultNftProjectUrl('https://iwallet.sui'), 'https://iwalletfi.vercel.app/');

    // Direct 0x2::display_registry PTB helper emits new_with_publisher -> set -> share -> transferObjects
    const directDispTx = new Transaction();
    appendDirectDisplayV2Registration(directDispTx, {
      nftType: '0xabc::crl::CarRacingLagosNft',
      publisherId: '0x1111111111111111111111111111111111111111111111111111111111111111',
      ownerAddress: gasStationAddress,
      imageFieldName: 'url',
      collectionName: 'Car Racing Lagos',
      collectionDescription: 'Racing community drop',
      projectUrl: 'https://iwallet.sui',
      includeWebsiteLink: true,
    });
    const dispData = directDispTx.getData();
    const moveTargets = dispData.commands
      .filter((c: any) => c.$kind === 'MoveCall')
      .map((c: any) => `${c.MoveCall.package}::${c.MoveCall.module}::${c.MoveCall.function}`);
    assert.ok(moveTargets.some((t) => t.endsWith('::display_registry::new_with_publisher')));
    assert.ok(moveTargets.filter((t) => t.endsWith('::display_registry::set')).length === 8);
    assert.ok(moveTargets.some((t) => t.endsWith('::display_registry::share')));
    // Ensure legacy https://iwallet.sui was upgraded to https://iwalletfi.vercel.app/ in Display V2
    const pureStrings = (dispData.inputs as any[])
      .filter((inp) => inp.$kind === 'Pure' && typeof inp.Pure?.bytes === 'string')
      .map((inp) => Buffer.from(inp.Pure.bytes, 'base64').toString('utf8'));
    assert.ok(
      pureStrings.some((s) => s.includes('https://iwalletfi.vercel.app/')),
      'Expected Display V2 project_url pure input to contain https://iwalletfi.vercel.app/'
    );
    assert.ok(
      pureStrings.some((s) => s.includes('{website}')),
      'Expected Display V2 link pure input to map to {website}'
    );

    // Media metadata detection & Suiscan collection URL formatting
    const svgAnim = detectNftMediaMeta(
      'https://api.dicebear.com/11.x/voxel-bot/svg?seed=Test1&animation=true&animationSpeed=3',
      true
    );
    assert.equal(svgAnim.mediaType, 'image/svg+xml');
    assert.equal(svgAnim.animated, true);
    assert.ok(svgAnim.animationUrl.includes('voxel-bot/svg'));

    const staticPng = detectNftMediaMeta('https://img.example.com/hero.png', false);
    assert.equal(staticPng.mediaType, 'image/png');
    assert.equal(staticPng.animated, false);
    assert.equal(staticPng.animationUrl, '');

    assert.equal(
      buildSuiscanCollectionUrl('0xabc::crl::CarRacingLagosNft'),
      'https://suiscan.xyz/testnet/collection/0xabc%3A%3Acrl%3A%3ACarRacingLagosNft'
    );

    // 4. Execution wrapper: <= 0.05 SUI skips vault withdrawal; > 0.05 SUI calls vault withdrawal ONCE
    let gasShareCalls = 0;
    let lastRecipient = '';
    let lastShareMist = 0n;
    let txCalls = 0;

    // 4a. Brand-new / empty iWallet (0 SUI) with <= 0.05 SUI tx -> Gas Station sponsors 100%
    const newWalletSvc = new NftKioskService({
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
        suiBalanceMist: 0n,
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
          digest: 'DigestNewWalletLaunch',
          createdObjects: [
            { objectId: '0xcollnewwallet', objectType: '0xpkgshared::collection::NftCollection' },
            { objectId: '0xcapnewwallet', objectType: '0xpkgshared::collection::CollectionAdminCap' },
          ],
        };
      },
    });
    const newWalletRes: any = await newWalletSvc.launchCollection(ALICE, {
      name: 'New Wallet Free',
      symbol: 'NWF',
      deploymentMode: 'shared_fast',
    });
    assert.equal(newWalletRes.status, 'launched');
    assert.equal(txCalls, 1);
    assert.equal(gasShareCalls, 0);

    // 4b. Funded iWallet (10 SUI) with 0.02 SUI tx -> vault reimburses 100% (0.032 SUI) to Gas Station in same PTB!
    const fundedCheapSvc = new NftKioskService({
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
    const cheapRes: any = await fundedCheapSvc.launchCollection(ALICE, {
      name: 'Cheap Shared',
      symbol: 'CHP',
      deploymentMode: 'shared_fast',
    });
    assert.equal(cheapRes.status, 'launched');
    assert.equal(txCalls, 2);
    assert.equal(gasShareCalls, 1);
    assert.equal(lastRecipient, gasStationAddress);
    assert.equal(lastShareMist, 32_000_000n); // 0.02 + 0.012 overhead = 100% reimbursed, 0 Gas Station drain
    gasShareCalls = 0;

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
    assert.equal(lastShareMist, 1_163_000_000n); // 1.1505 + 0.012 overhead = 1.163 SUI (100% vault-funded)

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

  it('auto-prefunds Gas Station from user vault in PTB 1 then executes heavy PTB 2 when Gas Station is low (>= 0.012 SUI)', async () => {
    // 1. Exact math matching real low Gas Station (0.0278 SUI selectable) + 3-module publish (~1.127 SUI)
    const calc = computeVaultGasPrefundMist({
      estimatedMist: 1_127_000_000n,
      budgetMist: 1_352_400_000n,
      availableMist: 27_789_222n,
      followUpReserveMist: 35_000_000n,
    });
    assert.equal(calc.canSponsorPrefundTx, true);
    // remaining = 27.789M - 15M = 12.789M; target = 1,387.4M; shortfall = 1,374.611M -> rounded up to 1.375 SUI
    assert.equal(calc.prefundMist, 1_375_000_000n);

    // 2. Truly empty Gas Station (< 0.012 SUI) cannot sponsor even the tiny prefund PTB
    const emptyCalc = computeVaultGasPrefundMist({
      estimatedMist: 1_127_000_000n,
      budgetMist: 1_352_400_000n,
      availableMist: 5_000_000n,
    });
    assert.equal(emptyCalc.canSponsorPrefundTx, false);

    // 3. Pause -> Resume executes PTB 1 (prefund <= 0.018 SUI) then PTB 2 (main launch 1.3524 SUI)
    const executedBudgets: Array<bigint | undefined> = [];
    let resumePayloadCaptured: Record<string, any> | undefined;
    const autoPrefundSvc = new NftKioskService({
      resolveProtocolConfig: async () => ({
        packageId: '0xpkgshared',
        transferPolicyId: '0xpolshared',
        nftType: '0xpkgshared::collection::IWalletNft',
        schemaVersion: '2.4',
      }),
      resolveUserVault: async () => ({
        identityId: ALICE.agentId!,
        agentName: 'alice',
        ownerAddress: ALICE.address!,
        gmail: ALICE.gmail!,
        suiBalanceMist: 5_000_000_000n,
      }),
      estimateGasMist: async () => {
        throw new Error('GAS_STATION_LOW_SUI: Gas Station holds 27789222 MIST, needs 1127000000 MIST.');
      },
      measureGasUnconstrainedMist: async () => ({
        estimatedMist: 1_127_000_000n,
        budgetMist: 1_352_400_000n,
        availableMist: 27_789_222n,
        totalBalanceMist: 44_306_949n,
      }),
      appendVaultGasShare: async (_tx, p) => {
        resumePayloadCaptured = p.resumePayload;
        if (!p.gasProof) {
          return {
            status: 'REQUIRES_CLIENT_ZK_PROOF',
            custodyMode: 'user-machine',
            pendingZkIntent: {
              intentId: 'int-prefund-1',
              action: 'nft_gas_share',
              amountBase: p.vaultShareMist.toString(),
              actionPayload: p.resumePayload,
            },
            message: 'Confirm network fee pre-fund on device',
          };
        }
        return { ok: true };
      },
      executeTx: async (_tx, opts) => {
        executedBudgets.push(opts?.gasBudgetMist);
        if (executedBudgets.length === 1) {
          return { digest: 'PrefundDigest1', createdObjects: [] };
        }
        return {
          digest: 'MainLaunchDigest2',
          createdObjects: [
            { objectId: '0xkiosk-pre', objectType: '0x2::kiosk::Kiosk' },
            { objectId: '0xkcap-pre', objectType: '0x2::kiosk::KioskOwnerCap' },
            { objectId: '0xcoll-pre', objectType: '0xpkgshared::collection::NftCollection' },
            { objectId: '0xacap-pre', objectType: '0xpkgshared::collection::CollectionAdminCap' },
          ],
        };
      },
    });

    // Step A: First call pauses for ONE device ZK proof with `gasPrefundMode: true`
    const paused: any = await autoPrefundSvc.launchCollection(ALICE, {
      name: 'Auto Prefund Test',
      symbol: 'APT',
      deploymentMode: 'shared_fast',
    });
    assert.equal(paused.status, 'REQUIRES_CLIENT_ZK_PROOF');
    assert.equal(resumePayloadCaptured?.gasPrefundMode, true);
    assert.equal(executedBudgets.length, 0);

    // Step B: Resume with device proof runs PTB 1 (prefund) then PTB 2 (main launch) automatically
    const resumed: any = await autoPrefundSvc.launchCollection(
      ALICE,
      {
        name: 'Auto Prefund Test',
        symbol: 'APT',
        deploymentMode: 'shared_fast',
      },
      {
        proof: {
          nonceHex: '0x' + '11'.repeat(32),
          proofBytesHex: '0x' + '22'.repeat(128),
          publicInputsBytesHex: '0x' + '33'.repeat(64),
        },
        lockedVaultGasShareMist: BigInt(paused.pendingZkIntent.amountBase),
        gasPrefundMode: true,
      }
    );
    assert.equal(resumed.status, 'launched');
    assert.equal(resumed.digest, 'MainLaunchDigest2');
    assert.deepEqual(executedBudgets, [PREFUND_TX_GAS_BUDGET_MIST, 1_352_400_000n]);

    // 4. Truly empty Gas Station (< 0.012 SUI) rethrows GAS_STATION_LOW_SUI cleanly
    const emptySponsorSvc = new NftKioskService({
      resolveProtocolConfig: async () => ({
        packageId: '0xpkgshared',
        transferPolicyId: '0xpolshared',
        nftType: '0xpkgshared::collection::IWalletNft',
        schemaVersion: '2.4',
      }),
      resolveUserVault: async () => ({
        identityId: ALICE.agentId!,
        agentName: 'alice',
        ownerAddress: ALICE.address!,
        gmail: ALICE.gmail!,
        suiBalanceMist: 5_000_000_000n,
      }),
      estimateGasMist: async () => {
        throw new Error('GAS_STATION_LOW_SUI: Gas Station holds 5000000 MIST.');
      },
      measureGasUnconstrainedMist: async () => ({
        estimatedMist: 1_127_000_000n,
        budgetMist: 1_352_400_000n,
        availableMist: 5_000_000n,
        totalBalanceMist: 5_000_000n,
      }),
      executeTx: async () => ({ digest: 'never', createdObjects: [] }),
    });
    await assert.rejects(
      () =>
        emptySponsorSvc.launchCollection(ALICE, {
          name: 'Empty Sponsor',
          symbol: 'EMP',
          deploymentMode: 'shared_fast',
        }),
      /GAS_STATION_LOW_SUI/
    );
  });

  it('guarantees instant NftArtStudioCard display before launch when artwork is unselected or explicitly requested', () => {
    // 1. Starting a new NFT collection with no selectedNftArtwork -> opens Art Studio immediately
    const createNoArt = parseOpenNftArtStudioFastPath(
      'Create an NFT collection called Car Racing Lagos with 1% royalty',
      null
    );
    assert.ok(createNoArt);
    assert.equal(createNoArt?.collectionName, 'Car Racing Lagos');
    assert.equal(createNoArt?.mode, 'dicebear');

    // Orchestrator fast-lane routes straight to nft.browse_nft_art_styles (0ms planner overhead)
    const fastLane = detectReadOnlyFastLane(
      'Create an NFT collection called Car Racing Lagos with 1% royalty',
      undefined,
      'execute_iwallet_action',
      null
    );
    assert.deepEqual(fastLane, {
      specialist: 'nft',
      capability: 'browse_nft_art_styles',
      domain: 'nft',
    });

    // 2. Explicit art-picker / upload request opens Studio EVEN when selectedNftArtwork already exists
    const activeArt = {
      mode: 'dicebear' as const,
      collectionName: 'Car Racing Lagos',
      dicebearStyle: 'voxel-art',
    };
    const explicitPicker = parseOpenNftArtStudioFastPath(
      'Let me select NFT art and upload my collection images',
      activeArt
    );
    assert.ok(explicitPicker);
    assert.equal(explicitPicker?.explicitArtPickerRequest, true);
    assert.equal(explicitPicker?.mode, 'upload');

    // 3. Once selectedNftArtwork IS populated in the active session, launching proceeds directly!
    const readyToLaunch = parseOpenNftArtStudioFastPath(
      'Launch Car Racing Lagos with 1% royalty now',
      activeArt
    );
    assert.equal(readyToLaunch, null);
  });

  it('allows any other user (BOB) to mint a customized NFT from ALICE launched v2.4 collection via mint_public_to_kiosk with website=https://iwalletfi.vercel.app/ and DiceBear url', async () => {
    const MOCK_PKG = '0x000000000000000000000000000000000000000000000000000000000000cafe';
    const MOCK_POL = '0x000000000000000000000000000000000000000000000000000000000000beef';
    const MOCK_COLL = '0x00000000cafe0001'; // valid hex for Sui PTB, <40 hex so excluded from live Launchpad UI
    const MOCK_CAP = '0x00000000cafe0002';
    const MOCK_KIOSK_A = '0x00000000cafe0003';
    const MOCK_KCAP_A = '0x00000000cafe0004';
    const MOCK_KIOSK_B = '0x00000000cafe0005';
    const MOCK_KCAP_B = '0x00000000cafe0006';

    const capturedTargets: string[] = [];
    const capturedArgCounts: Record<string, number> = {};
    const capturedMintPureStrings: string[] = [];
    let nextObjIdx = 1;
    const svc = new NftKioskService({
      resolveProtocolConfig: async () => ({
        packageId: MOCK_PKG,
        transferPolicyId: MOCK_POL,
        nftType: `${MOCK_PKG}::collection::IWalletNft`,
        schemaVersion: '2.4',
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
        const moveCalls = data.commands.filter((c: any) => c.$kind === 'MoveCall');
        const targets = moveCalls.map(
          (c: any) => `${c.MoveCall.package}::${c.MoveCall.module}::${c.MoveCall.function}`
        );
        for (const c of moveCalls as any[]) {
          capturedArgCounts[c.MoveCall.function] = c.MoveCall.arguments.length;
        }
        capturedTargets.push(...targets);
        if (targets.some((t) => t.endsWith('::collection::create_collection'))) {
          return {
            digest: 'DigestAliceLaunchV24',
            createdObjects: [
              { objectId: MOCK_COLL, objectType: `${MOCK_PKG}::collection::NftCollection` },
              { objectId: MOCK_CAP, objectType: `${MOCK_PKG}::collection::CollectionAdminCap` },
              ...(targets.some((t) => t.endsWith('::kiosk::new'))
                ? [
                    { objectId: MOCK_KIOSK_A, objectType: '0x2::kiosk::Kiosk' },
                    { objectId: MOCK_KCAP_A, objectType: '0x2::kiosk::KioskOwnerCap' },
                  ]
                : []),
            ],
          };
        }
        if (targets.some((t) => t.endsWith('::collection::update_collection'))) {
          return {
            digest: 'DigestAliceUpdateV24',
            createdObjects: [],
          };
        }
        if (targets.some((t) => t.endsWith('::kiosk::new'))) {
          return {
            digest: 'DigestBobKiosk',
            createdObjects: [
              { objectId: MOCK_KIOSK_B, objectType: '0x2::kiosk::Kiosk' },
              { objectId: MOCK_KCAP_B, objectType: '0x2::kiosk::KioskOwnerCap' },
            ],
          };
        }
        for (const inp of data.inputs as any[]) {
          if (inp.$kind === 'Pure' && typeof inp.Pure?.bytes === 'string') {
            capturedMintPureStrings.push(Buffer.from(inp.Pure.bytes, 'base64').toString('utf8'));
          }
        }
        const nftCount = targets.filter((t) => t.includes('::mint_')).length || 1;
        return {
          digest: 'DigestBobPublicMint',
          createdObjects: Array.from({ length: nftCount }, () => ({
            objectId: `0x00000000cafe010${nextObjIdx++}`,
            objectType: `${MOCK_PKG}::collection::IWalletNft`,
          })),
        };
      },
    });

    // 1. ALICE launches a public v2.4 collection (10 MoveCall args: no banner_url)
    const launched: any = await svc.launchCollection(ALICE, {
      name: 'Alice Open Studio',
      symbol: 'AOS',
      deploymentMode: 'shared_fast',
      mintPriceSui: 0,
      maxSupply: 100,
      royaltyPct: 5,
      lockInKioskDefault: true,
    });
    assert.equal(launched.status, 'launched');
    assert.equal(launched.collection.collection_id, MOCK_COLL);
    assert.equal(launched.website, 'https://iwalletfi.vercel.app/');
    assert.equal(
      capturedArgCounts.create_collection,
      10,
      'v2.4 create_collection must pass 10 MoveCall args (without banner_url)'
    );

    // 1b. ALICE updates the v2.4 collection (9 MoveCall args: no banner_url)
    const updated: any = await svc.updateCollection(ALICE, {
      collectionRef: MOCK_COLL,
      description: 'Updated open studio description',
    });
    assert.equal(updated.status, 'updated');
    assert.equal(
      capturedArgCounts.update_collection,
      9,
      'v2.4 update_collection must pass 9 MoveCall args (without banner_url)'
    );

    // 2. BOB (a different platform user) mints 2 customized NFTs with exact per-unit selected avatars!
    capturedTargets.length = 0;
    capturedMintPureStrings.length = 0;
    const minted: any = await svc.mintNft(BOB, {
      collectionRef: MOCK_COLL,
      name: 'Bob Custom Racer',
      description: 'Customized to Bob taste',
      tier: 'Mythic',
      quantity: 2,
      attributes: [
        { key: 'driver', value: 'Bob' },
        { key: 'boost', value: 'Nitro' },
      ],
      dicebearStyle: 'voxel-bot',
      dicebearSeedPrefix: 'bob-racer',
      dicebearEditionSeeds: ['bob-pick-ed-7', 'bob-pick-ed-19'],
      lockInKiosk: true,
    });

    assert.equal(minted.status, 'minted');
    assert.equal(minted.mintMode, 'public_mint');
    assert.equal(minted.publicMintPaidSui, 0);
    assert.equal(minted.website, 'https://iwalletfi.vercel.app/');
    assert.ok(
      capturedTargets.some((t) => t.endsWith('::collection::mint_public_to_kiosk')),
      `Expected public mint to call mint_public_to_kiosk, got: ${capturedTargets.join(', ')}`
    );
    assert.equal(
      capturedArgCounts.mint_public_to_kiosk,
      15,
      'v2.4 mint_public_to_kiosk must pass 15 MoveCall args (including website: vector<u8> after url)'
    );
    assert.ok(
      capturedMintPureStrings.some((s) => s.includes('https://iwalletfi.vercel.app/')),
      'v2.4 mint PTB must encode https://iwalletfi.vercel.app/ for the website attribute'
    );
    assert.ok(
      capturedMintPureStrings.some((s) => s.includes('api.dicebear.com/11.x/voxel-bot/svg?seed=bob-pick-ed-7')),
      'v2.4 mint PTB must keep the DiceBear image link for the url attribute'
    );
    assert.equal(
      capturedTargets.some((t) => t.endsWith('::collection::mint_to_kiosk')),
      false,
      'Non-creator public mint must NEVER call creator-only mint_to_kiosk'
    );
    assert.equal(minted.nfts.length, 2);
    assert.equal(minted.nfts[0].name, 'Bob Custom Racer #1');
    assert.equal(minted.nfts[1].name, 'Bob Custom Racer #2');
    assert.equal(minted.nfts[0].project_url, 'https://iwalletfi.vercel.app/');
    assert.ok(
      String(minted.nfts[0].image_url || '').includes('seed=bob-pick-ed-7'),
      `Unit #1 must use exact picked seed bob-pick-ed-7, got ${minted.nfts[0].image_url}`
    );
    assert.ok(
      String(minted.nfts[1].image_url || '').includes('seed=bob-pick-ed-19'),
      `Unit #2 must use exact picked seed bob-pick-ed-19, got ${minted.nfts[1].image_url}`
    );
    assert.equal(minted.nfts[0].tier, 'Mythic');
    assert.equal(minted.nfts[0].owner_identity_id, BOB.agentId);
    assert.doesNotThrow(() => assertNftOwnership(minted.nfts[0], BOB.agentId!, BOB));
    assert.throws(() => assertNftOwnership(minted.nfts[0], ALICE.agentId!, ALICE), /Forbidden/i);
  });

  it('opens the NFT picture picker before minting without artwork and preserves custom company/DAO projectUrl', () => {
    // 1. Plain mint prompt with no selected art -> opens picture picker with intent="mint"
    const plainMint = parseOpenNftArtStudioFastPath('Mint an iWallet NFT to @david', null);
    assert.ok(plainMint);
    assert.equal(plainMint?.intent, 'mint');
    assert.equal(plainMint?.mode, 'dicebear');

    // 2. Mint prompt mentioning an organization website URL (NOT an image URL) still opens picture picker & pre-fills projectUrl!
    const orgMint = parseOpenNftArtStudioFastPath(
      'Mint 2 VIP event tickets for Acme DAO at https://acme.xyz/events',
      null
    );
    assert.ok(orgMint);
    assert.equal(orgMint?.intent, 'mint');
    assert.equal(orgMint?.quantity, 2);
    assert.equal(orgMint?.templateKind, 'event_ticket');
    assert.equal(orgMint?.projectUrl, 'https://acme.xyz/events');

    // 3. Mint prompt with an explicit image URL proceeds directly without reopening the picker
    const explicitImgMint = parseOpenNftArtStudioFastPath(
      'Mint an NFT with image https://acme.xyz/badge.png and website https://acme.xyz',
      null
    );
    assert.equal(explicitImgMint, null);

    // 4. Studio drawer dispatch containing a 0x collection ID proceeds directly
    const studioMint = parseOpenNftArtStudioFastPath(
      'Mint 1 NFT "Acme #2" from collection "Acme" (0x0000000000000000000000000000cafe) with tier="Standard", locked directly in my Sui Kiosk',
      null
    );
    assert.equal(studioMint, null);

    // 5. sanitizeSelectedNftArtwork & mergeSelectedNftArtworkIntoToolArgs deterministically preserve projectUrl & picture
    const sanitized = sanitizeSelectedNftArtwork({
      mode: 'upload',
      customImageUrls: ['https://acme.xyz/nft-1.png'],
      projectUrl: 'acme.xyz/drop',
    });
    assert.ok(sanitized);
    assert.equal(sanitized?.projectUrl, 'https://acme.xyz/drop');

    const mergedArgs = mergeSelectedNftArtworkIntoToolArgs(
      'mint_nft',
      { name: 'Acme Genesis #1', quantity: 1 },
      sanitized
    );
    assert.deepEqual(mergedArgs.customImageUrls, ['https://acme.xyz/nft-1.png']);
    assert.equal(mergedArgs.projectUrl, 'https://acme.xyz/drop');
    assert.equal(mergedArgs.website, 'https://acme.xyz/drop');

    // Explicit toolArgs website override is never clobbered
    const explicitOverride = mergeSelectedNftArtworkIntoToolArgs(
      'launch_nft_collection',
      { name: 'Custom DAO', projectUrl: 'https://otherdao.org' },
      sanitized
    );
    assert.equal(explicitOverride.projectUrl, 'https://otherdao.org');

    // 6. Natural phrasing without literal "mint" (including typos like "collect" or bare "from test2")
    //    opens the A2UI picture picker pre-filled with collectionRef="test2" and quantity=7/10!
    const naturalMint = parseOpenNftArtStudioFastPath(
      'i want to 7 more nft from test2 collection',
      null
    );
    assert.ok(naturalMint);
    assert.equal(naturalMint?.intent, 'mint');
    assert.equal(naturalMint?.quantity, 7);
    assert.equal(naturalMint?.collectionRef, 'test2');
    assert.equal(naturalMint?.collectionName, 'test2');

    const typoCollectMint = parseOpenNftArtStudioFastPath(
      'i want to 10 more nft from test2 collect',
      // Passive/stale DiceBear style with zero picked avatars must NEVER bypass the collection avatar picker!
      { mode: 'dicebear', collectionName: 'test2', dicebearStyle: 'lorelei' }
    );
    assert.ok(typoCollectMint);
    assert.equal(typoCollectMint?.intent, 'mint');
    assert.equal(typoCollectMint?.quantity, 10);
    assert.equal(typoCollectMint?.collectionRef, 'test2');
    assert.equal(typoCollectMint?.collectionName, 'test2');

    // Once user actually picked avatars (dicebearEditionSeeds), minting proceeds directly
    const pickedSeedsMint = parseOpenNftArtStudioFastPath(
      'i want to 10 more nft from test2 collect',
      {
        mode: 'dicebear',
        collectionName: 'test2',
        dicebearStyle: 'lorelei',
        dicebearEditionSeeds: ['test2-ed-22', 'test2-ed-23'],
      }
    );
    assert.equal(pickedSeedsMint, null);

    // 7. Hard server-side picture-selection gate intercepts premature LLM mint_nft calls without user artwork
    assert.equal(
      shouldInterceptNftToolForPictureSelection({
        toolName: 'mint_nft',
        toolArgs: { collectionRef: 'test2', quantity: 7 },
        userInput: 'drop 7 extra test2 nfts into my kiosk',
        selectedNftArtwork: null,
      }),
      true
    );
    assert.equal(
      shouldInterceptNftToolForPictureSelection({
        toolName: 'mint_nft',
        toolArgs: { collectionRef: 'test2', quantity: 10 },
        userInput: 'i want to 10 more nft from test2 collect',
        selectedNftArtwork: { mode: 'dicebear', collectionName: 'test2', dicebearStyle: 'lorelei' },
      }),
      true
    );
    assert.equal(
      shouldInterceptNftToolForPictureSelection({
        toolName: 'mint_nft',
        toolArgs: { collectionRef: 'test2', quantity: 7 },
        userInput: 'drop 7 extra test2 nfts into my kiosk',
        selectedNftArtwork: sanitized,
      }),
      false
    );
    assert.equal(
      shouldInterceptNftToolForPictureSelection({
        toolName: 'mint_nft',
        toolArgs: { collectionRef: 'test2', quantity: 1, url: 'https://acme.xyz/pic.png' },
        userInput: 'mint one with my picture',
        selectedNftArtwork: null,
      }),
      false
    );
  });

  it('defaults NFT minting to V7 IIdentityV2 vault ownership and executes ZK-proven V7 mutate & transfer PTBs', async () => {
    // 1. Verify TypeScript 64-bit tag matches Move object_id_tag_v7 bit-for-bit (little-endian first 8 bytes)
    assert.equal(
      computeObjectIdTagV7('0x0102030405060708000000000000000000000000000000000000000000000000'),
      0x0807060504030201n
    );

    const MOCK_PKG = '0x000000000000000000000000000000000000000000000000000000000000d00d';
    const MOCK_POL = '0x000000000000000000000000000000000000000000000000000000000000b00b';
    const MOCK_COLL = '0x00000000d00d0001';
    const MOCK_CAP = '0x00000000d00d0002';
    const MOCK_NFT = '0x00000000000000000000000000000000000000000000000000000000d00d0009';
    const MOCK_ALICE_ID = '0x00000000000000000000000000000000000000000000000000000000000a11ce';
    const MOCK_BOB_ID = '0x0000000000000000000000000000000000000000000000000000000000000b0b';
    const MOCK_NFT_TYPE = `${MOCK_PKG}::collection::IWalletNft`;

    const capturedMoves: string[] = [];
    const capturedMintAddressArgs: string[] = [];
    let proofCalls = 0;

    const svc = new NftKioskService({
      resolveProtocolConfig: async () => ({
        packageId: MOCK_PKG,
        nftType: MOCK_NFT_TYPE,
        transferPolicyId: MOCK_POL,
        transferPolicyCapId: '0x00000000d00d0003',
        publisherId: '0x00000000d00d0004',
        schemaVersion: '2.5',
      }),
      resolveUserVault: async () => ({
        identityId: MOCK_ALICE_ID,
        agentName: 'alice',
        ownerAddress: ALICE.address!,
        gmail: ALICE.gmail!,
        suiBalanceMist: 5_000_000_000n,
      }),
      inspectObjectOwner: async (objectId) => ({
        ownerAddress: objectId === MOCK_NFT ? MOCK_ALICE_ID : null,
        version: '42',
        digest: '98ZFvhS84qxfL6unYqfcysKN2rAtqxzZr1DFCx7sFnyT',
      }),
      resolveVaultObjectProof: async () => {
        proofCalls += 1;
        return {
          ok: true,
          identityId: MOCK_ALICE_ID,
          proof: {
            nonceHex: `0x${'11'.repeat(32)}`,
            proofBytesHex: `0x${'22'.repeat(128)}`,
            publicInputsBytesHex: `0x${'33'.repeat(64)}`,
          },
        };
      },
      resolveRecipient: async () => ({
        address: MOCK_BOB_ID,
        label: '@bob',
        isExternal: false,
      }),
      executeTx: async (tx) => {
        const data = tx.getData();
        const targets = data.commands
          .filter((c: any) => c.$kind === 'MoveCall')
          .map((c: any) => `${c.MoveCall.package}::${c.MoveCall.module}::${c.MoveCall.function}`);
        capturedMoves.push(...targets);

        for (const cmd of data.commands) {
          if (cmd.$kind === 'MoveCall' && cmd.MoveCall.function === 'mint_to_address') {
            const addrArg = cmd.MoveCall.arguments[2];
            if (addrArg?.$kind === 'Input') {
              const inp = data.inputs[addrArg.Input];
              if (inp?.$kind === 'Pure' && typeof inp.Pure?.bytes === 'string') {
                const hex = `0x${Buffer.from(inp.Pure.bytes, 'base64').toString('hex')}`;
                capturedMintAddressArgs.push(hex);
              }
            }
          }
        }

        if (targets.some((t) => t.endsWith('::collection::create_collection'))) {
          return {
            digest: 'LaunchVaultV7',
            createdObjects: [
              { objectId: MOCK_COLL, objectType: `${MOCK_PKG}::collection::NftCollection` },
              { objectId: MOCK_CAP, objectType: `${MOCK_PKG}::collection::CollectionAdminCap` },
            ],
          };
        }
        if (targets.some((t) => t.endsWith('::collection::mint_to_address'))) {
          return {
            digest: 'MintVaultV7',
            createdObjects: [{ objectId: MOCK_NFT, objectType: MOCK_NFT_TYPE }],
          };
        }
        return { digest: 'VaultOpV7', createdObjects: [] };
      },
    });

    const launched: any = await svc.launchCollection(ALICE, {
      name: 'Vault Native Drop',
      symbol: 'VND',
      deploymentMode: 'shared_fast',
      maxSupply: 50,
    });
    assert.equal(launched.status, 'launched');
    assert.equal(launched.collection.lock_in_kiosk_default, false);

    // Default mint (no lockInKiosk flag) MUST mint directly to AddressOwner(vault.identityId)
    const minted: any = await svc.mintNft(ALICE, {
      collectionRef: MOCK_COLL,
      name: 'Vault Native #1',
      url: 'https://cdn.example.com/vault-1.png',
    });
    assert.equal(minted.status, 'minted');
    assert.equal(minted.custodyState, 'WALLET');
    assert.equal(minted.kioskId, null);
    assert.ok(capturedMoves.some((t) => t.endsWith('::collection::mint_to_address')));
    assert.ok(
      capturedMintAddressArgs.includes(MOCK_ALICE_ID),
      `Expected mint_to_address recipient to be IIdentityV2 ${MOCK_ALICE_ID}, got ${capturedMintAddressArgs.join(', ')}`
    );

    // In-place mutation on V7 IIdentityV2-owned NFT must withdraw with proof, mutate, and return to vault
    capturedMoves.length = 0;
    const mutated: any = await svc.manipulateNft(ALICE, {
      nftRef: MOCK_NFT,
      tier: 'Mythic',
    });
    assert.equal(mutated.status, 'manipulated');
    assert.equal(proofCalls, 1);
    assert.ok(capturedMoves.some((t) => t.endsWith('::prototype::withdraw_object_with_proof_v7')));
    assert.ok(capturedMoves.some((t) => t.endsWith('::collection::mutate_metadata')));
    assert.ok(capturedMoves.some((t) => t.endsWith('::prototype::return_object_to_vault_v7')));

    // Transfer of V7 IIdentityV2-owned NFT must enforce recipient inside Move via transfer_object_with_proof_v7
    capturedMoves.length = 0;
    const transferred: any = await svc.transferNft(ALICE, MOCK_NFT, '@bob');
    assert.equal(transferred.status, 'transferred');
    assert.equal(proofCalls, 2);
    assert.ok(capturedMoves.some((t) => t.endsWith('::prototype::transfer_object_with_proof_v7')));
  });

  it('classifies generic NFT creation/mint prompts for the intelligent collection chooser while keeping explicit collection flows direct', () => {
    // 1. Generic "create an nft" / "mint 3 nfts" -> offers existing collections or create-new choice
    const genericCreate = parseOpenNftArtStudioFastPath('i want to create an nft', null);
    assert.ok(genericCreate);
    assert.equal(genericCreate.shouldOfferCollectionChooser, true);
    assert.equal(genericCreate.explicitNewCollectionRequest, false);
    assert.equal(genericCreate.collectionRef, undefined);

    const genericBatchCreate = parseOpenNftArtStudioFastPath('create 3 nfts to @david', null);
    assert.ok(genericBatchCreate);
    assert.equal(genericBatchCreate.shouldOfferCollectionChooser, true);
    assert.equal(genericBatchCreate.quantity, 3);
    assert.equal(genericBatchCreate.recipientAddress, '@david');

    const genericMint = parseOpenNftArtStudioFastPath('mint 5 nfts', null);
    assert.ok(genericMint);
    assert.equal(genericMint.shouldOfferCollectionChooser, true);
    assert.equal(genericMint.intent, 'mint');
    assert.equal(genericMint.quantity, 5);

    // 2. Explicit "create a new collection" / "launch a collection" -> skips chooser and opens Launch Studio directly
    const explicitNew = parseOpenNftArtStudioFastPath('create a new nft collection', null);
    assert.ok(explicitNew);
    assert.equal(explicitNew.explicitNewCollectionRequest, true);
    assert.equal(explicitNew.shouldOfferCollectionChooser, false);
    assert.equal(explicitNew.intent, 'launch');

    const namedNew = parseOpenNftArtStudioFastPath(
      'Create an NFT collection called Car Racing Lagos',
      null
    );
    assert.ok(namedNew);
    assert.equal(namedNew.explicitNewCollectionRequest, true);
    assert.equal(namedNew.shouldOfferCollectionChooser, false);
    assert.equal(namedNew.intent, 'launch');
    assert.equal(namedNew.collectionName, 'Car Racing Lagos');

    // 3. Explicit existing collection target ("create an nft from test2") -> routes directly to mint from test2
    const targetedCreate = parseOpenNftArtStudioFastPath('create 2 nfts from test2', null);
    assert.ok(targetedCreate);
    assert.equal(targetedCreate.intent, 'mint');
    assert.equal(targetedCreate.collectionRef, 'test2');
    assert.equal(targetedCreate.quantity, 2);
    assert.equal(targetedCreate.shouldOfferCollectionChooser, false);
  });

  it('auto-falls back from dedicated_contract to shared_fast on pre-publish policy cap or compile errors and pins resume deploymentMode', async () => {
    const launchTool = NFT_KIOSK_TOOLS.find((t) => t.name === 'launch_nft_collection')!;
    const parsedNonePreset = z.object(launchTool.schema).parse({
      name: 'Voxel Drop',
      expressionPreset: 'none',
    });
    assert.equal(parsedNonePreset.expressionPreset, 'none');

    const fakeRendered = renderNftContractFromTemplate({
      name: 'Budget Fallback Drop',
      symbol: 'BFD',
      templateKind: 'collectible_pfp',
    });

    // 1. Default studio launch hits EXCEEDS_POLICY_BUDGET on dedicated ~1.16 SUI prefund -> falls back to shared_fast (0.008 SUI)
    let capturedResumeInput: Record<string, any> | undefined;
    let estimateCallCount = 0;
    const budgetFallbackSvc = new NftKioskService({
      compileTemplate: async () => ({
        ...fakeRendered,
        modules: ['AA=='],
        dependencies: ['0x1', '0x2'],
        compileDurationMs: 5,
        cacheHit: true,
      }),
      resolveProtocolConfig: async () => ({
        packageId: '0xpkgshared',
        transferPolicyId: '0xpolshared',
        nftType: '0xpkgshared::collection::IWalletNft',
        schemaVersion: '2.4',
      }),
      resolveUserVault: async () => ({
        identityId: ALICE.agentId!,
        agentName: 'alice',
        ownerAddress: ALICE.address!,
        gmail: ALICE.gmail!,
        suiBalanceMist: 12_000_000_000n,
      }),
      estimateGasMist: async () => {
        estimateCallCount += 1;
        if (estimateCallCount === 1) {
          throw new Error('GAS_STATION_LOW_SUI: Gas Station holds 264720343 MIST, needs 1358920800 MIST.');
        }
        return {
          estimatedMist: 8_334_000n,
          budgetMist: 50_000_000n,
          availableMist: 264_720_343n,
        };
      },
      measureGasUnconstrainedMist: async () => ({
        estimatedMist: 1_132_434_000n,
        budgetMist: 1_358_920_800n,
        availableMist: 264_720_343n,
        totalBalanceMist: 264_720_343n,
      }),
      appendVaultGasShare: async (_tx, p) => {
        if (p.vaultShareMist > 500_000_000n) {
          throw new Error(
            'EXCEEDS_POLICY_BUDGET: Requested 1.159 SUI exceeds remaining policy budget cap (0.5 SUI remaining of 0.5 SUI cap).'
          );
        }
        capturedResumeInput = p.resumePayload?.input;
        return { ok: true };
      },
      executeTx: async () => ({
        digest: 'SharedFallbackDigest1',
        createdObjects: [
          { objectId: '0xkiosk-fb', objectType: '0x2::kiosk::Kiosk' },
          { objectId: '0xkcap-fb', objectType: '0x2::kiosk::KioskOwnerCap' },
          { objectId: '0xcoll-fb', objectType: '0xpkgshared::collection::NftCollection' },
          { objectId: '0xacap-fb', objectType: '0xpkgshared::collection::CollectionAdminCap' },
        ],
      }),
    });

    const fallbackLaunched: any = await budgetFallbackSvc.launchCollection(ALICE, {
      name: 'Budget Fallback Drop',
      symbol: 'BFD',
      templateKind: 'collectible_pfp',
    });
    assert.equal(fallbackLaunched.status, 'launched');
    assert.equal(fallbackLaunched.deploymentMode, 'shared_fast');
    assert.equal(fallbackLaunched.digest, 'SharedFallbackDigest1');
    assert.equal(capturedResumeInput?.deploymentMode, 'shared_fast');

    // 2. Default studio launch hits TEMPLATE_COMPILE_FAILED -> falls back cleanly to shared_fast
    const compileFallbackSvc = new NftKioskService({
      compileTemplate: async () => {
        throw new Error('TEMPLATE_COMPILE_FAILED: simulated compiler failure');
      },
      resolveProtocolConfig: async () => ({
        packageId: '0xpkgshared',
        transferPolicyId: '0xpolshared',
        nftType: '0xpkgshared::collection::IWalletNft',
        schemaVersion: '2.4',
      }),
      resolveUserVault: async () => ({
        identityId: ALICE.agentId!,
        agentName: 'alice',
        ownerAddress: ALICE.address!,
        gmail: ALICE.gmail!,
        suiBalanceMist: 0n,
      }),
      estimateGasMist: async () => ({
        estimatedMist: 8_334_000n,
        budgetMist: 50_000_000n,
        availableMist: 264_720_343n,
      }),
      executeTx: async () => ({
        digest: 'CompileFallbackDigest2',
        createdObjects: [
          { objectId: '0xkiosk-cfb', objectType: '0x2::kiosk::Kiosk' },
          { objectId: '0xkcap-cfb', objectType: '0x2::kiosk::KioskOwnerCap' },
          { objectId: '0xcoll-cfb', objectType: '0xpkgshared::collection::NftCollection' },
          { objectId: '0xacap-cfb', objectType: '0xpkgshared::collection::CollectionAdminCap' },
        ],
      }),
    });

    const compileFallbackRes: any = await compileFallbackSvc.launchCollection(ALICE, {
      name: 'Compile Fallback Drop',
      symbol: 'CFD',
    });
    assert.equal(compileFallbackRes.status, 'launched');
    assert.equal(compileFallbackRes.deploymentMode, 'shared_fast');

    // 3. Explicit deploymentMode: 'dedicated_contract' must NOT silently downgrade on EXCEEDS_POLICY_BUDGET
    estimateCallCount = 0;
    await assert.rejects(
      () =>
        budgetFallbackSvc.launchCollection(ALICE, {
          name: 'Strict Dedicated Drop',
          symbol: 'SDD',
          deploymentMode: 'dedicated_contract',
        }),
      /EXCEEDS_POLICY_BUDGET/
    );
  });
});
