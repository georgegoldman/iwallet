import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildNftArtStudioPayload } from '../nft/dicebear-catalog.js';
import {
  sanitizeA2UIActionEnvelope,
  validateA2UISurface,
} from './a2ui.types.js';
import {
  buildNftCollectionChooserA2UISurface,
  buildNftDropCardA2UISurface,
  buildNftMarketplaceBrowserA2UISurface,
  buildNftStudioA2UISurface,
  buildVaultFundingA2UISurface,
  detectVaultFundingOfferFromSteps,
} from './a2ui-surfaces.builder.js';
import { mapA2UIActionToMcpTool } from './a2ui-action.executor.js';
import { classifyMcpError } from '../mcp/tools/envelope.js';

describe('A2UI v1.0 Protocol, Security Validators & Deterministic NFT Surfaces', () => {
  it('builds valid A2UI v1.0 surfaces for both NFT minting and collection launching', () => {
    const mintStudio = buildNftArtStudioPayload({
      intent: 'mint',
      templateKind: 'event_ticket',
      collectionName: 'Acme Summit',
      projectUrl: 'https://acme.xyz/events',
      quantity: 2,
    });
    const mintSurface = buildNftStudioA2UISurface(mintStudio, {
      recipientAddress: '@david',
    });

    const validatedMint = validateA2UISurface(mintSurface);
    assert.ok(validatedMint);
    assert.equal(validatedMint.version, '1.0');
    assert.equal(validatedMint.catalogId, 'iwallet.v1');
    assert.equal(validatedMint.deterministic, true);
    assert.equal((validatedMint.dataModel.form as any).recipientAddress, '@david');
    assert.equal((validatedMint.dataModel.form as any).projectUrl, 'https://acme.xyz/events');
    assert.equal((validatedMint.dataModel.form as any).quantity, 2);
    assert.ok(validatedMint.components.some((c) => c.component === 'iwallet:NftPicturePicker'));
    assert.ok(
      validatedMint.components.some(
        (c) => c.component === 'Button' && (c.props?.action as any)?.name === 'nft.mint'
      )
    );

    const launchStudio = buildNftArtStudioPayload({
      intent: 'launch',
      templateKind: 'membership_pass',
      collectionName: 'Builders DAO',
      projectUrl: 'buildersdao.org',
    });
    const launchSurface = buildNftStudioA2UISurface(launchStudio);
    const validatedLaunch = validateA2UISurface(launchSurface);
    assert.ok(validatedLaunch);
    assert.equal((validatedLaunch.dataModel.form as any).projectUrl, 'https://buildersdao.org/');
    assert.ok(
      validatedLaunch.components.some(
        (c) =>
          c.component === 'Button' && (c.props?.action as any)?.name === 'nft.launch_collection'
      )
    );
  });

  it('rejects unapproved components, prototype-pollution paths, and disallowed actions', () => {
    const valid = buildNftStudioA2UISurface(buildNftArtStudioPayload({ intent: 'mint' }));

    // Unapproved raw HTML component
    const badComponent = {
      ...valid,
      components: [
        ...valid.components,
        { id: 'xss', component: 'RawHtml', props: { html: '<script>alert(1)</script>' } },
      ],
    };
    assert.equal(validateA2UISurface(badComponent), null);

    // Prototype-pollution `@path`
    const badPath = {
      ...valid,
      components: valid.components.map((c) =>
        c.id === 'field-name'
          ? { ...c, props: { ...c.props, bind: { '@path': 'form.__proto__.polluted' } } }
          : c
      ),
    };
    assert.equal(validateA2UISurface(badPath), null);

    // Disallowed action name in button
    const badButtonAction = {
      ...valid,
      components: valid.components.map((c) =>
        c.id === 'btn-submit'
          ? { ...c, props: { ...c.props, action: { name: 'wallet.drain_all' } } }
          : c
      ),
    };
    assert.equal(validateA2UISurface(badButtonAction), null);

    // Disallowed incoming action envelope
    assert.equal(
      sanitizeA2UIActionEnvelope({
        renderer_to_agent: {
          surfaceId: 's1',
          actionName: 'exec.shell',
          context: {},
        },
      }),
      null
    );
  });

  it('deterministically maps typed A2UI actions to canonical MCP tool args with custom picture & org link', () => {
    // 1. Mint with custom uploaded/pasted image URL + bare organization domain + recipient
    const mintEnv = sanitizeA2UIActionEnvelope({
      renderer_to_agent: {
        version: '1.0',
        kind: 'a2ui_action',
        surfaceId: 'a2ui-nft-mint-1',
        actionName: 'nft.mint',
        context: {
          form: {
            name: 'Acme Genesis #1',
            quantity: 2,
            tier: 'VIP',
            recipientAddress: '@david',
            projectUrl: 'acme.xyz/pass',
            lockInKiosk: true,
          },
          artwork: {
            mode: 'upload',
            customImageUrls: ['https://cdn.acme.xyz/pass-1.png', 'https://cdn.acme.xyz/pass-2.png'],
          },
        },
      },
    });
    assert.ok(mintEnv);
    const mappedMint = mapA2UIActionToMcpTool(mintEnv);
    assert.ok(mappedMint);
    assert.equal(mappedMint.toolName, 'mint_nft');
    assert.equal(mappedMint.toolArgs.name, 'Acme Genesis #1');
    assert.equal(mappedMint.toolArgs.quantity, 2);
    assert.equal(mappedMint.toolArgs.recipientAddress, '@david');
    assert.equal(mappedMint.toolArgs.projectUrl, 'https://acme.xyz/pass');
    assert.equal(mappedMint.toolArgs.website, 'https://acme.xyz/pass');
    assert.deepEqual(mappedMint.toolArgs.customImageUrls, [
      'https://cdn.acme.xyz/pass-1.png',
      'https://cdn.acme.xyz/pass-2.png',
    ]);

    // 2. Launch soulbound badge collection forces transferable=false & royaltyPct=0
    const launchEnv = sanitizeA2UIActionEnvelope({
      version: '1.0',
      kind: 'a2ui_action',
      surfaceId: 'a2ui-nft-launch-1',
      actionName: 'nft.launch_collection',
      context: {
        form: {
          name: 'Sui Hackathon Credential',
          symbol: 'SUIHACK',
          templateKind: 'soulbound_badge',
          mintAccess: 'policy_gated',
          allowlist: '@alice, @bob',
          inviteCode: 'HACK-2026',
          minSuiBalance: 2,
          maxPerWallet: 1,
          requireSuiNsHandle: true,
          royaltyPct: 10,
          projectUrl: 'https://suihack.org',
        },
        artwork: {
          mode: 'dicebear',
          dicebearStyle: 'constellation',
          dicebearSeedPrefix: 'suihack',
          dicebearEditionSeeds: ['suihack-ed-7'],
        },
      },
    });
    assert.ok(launchEnv);
    const mappedLaunch = mapA2UIActionToMcpTool(launchEnv);
    assert.ok(mappedLaunch);
    assert.equal(mappedLaunch.toolName, 'launch_nft_collection');
    assert.equal(mappedLaunch.toolArgs.transferable, false);
    assert.equal(mappedLaunch.toolArgs.mintAccess, 'policy_gated');
    assert.equal(mappedLaunch.toolArgs.allowlist, '@alice, @bob');
    assert.equal(mappedLaunch.toolArgs.inviteCode, 'HACK-2026');
    assert.equal(mappedLaunch.toolArgs.minSuiBalance, 2);
    assert.equal(mappedLaunch.toolArgs.maxPerWallet, 1);
    assert.equal(mappedLaunch.toolArgs.requireSuiNsHandle, true);
    assert.equal(mappedLaunch.toolArgs.royaltyPct, 0);
    assert.equal(mappedLaunch.toolArgs.projectUrl, 'https://suihack.org/');
    assert.equal(mappedLaunch.toolArgs.dicebearStyle, 'constellation');
    assert.deepEqual(mappedLaunch.toolArgs.dicebearEditionSeeds, ['suihack-ed-7']);

    // 3. Invalid projectUrl or empty upload batch fails cleanly with user-friendly validation message
    const badUrlEnv = sanitizeA2UIActionEnvelope({
      surfaceId: 'a2ui-nft-mint-2',
      actionName: 'nft.mint',
      context: {
        form: { projectUrl: 'javascript:alert(1)' },
        artwork: { mode: 'dicebear', dicebearStyle: 'voxel-art' },
      },
    });
    assert.ok(badUrlEnv);
    assert.throws(() => mapA2UIActionToMcpTool(badUrlEnv), /valid public project/i);

    const emptyUploadEnv = sanitizeA2UIActionEnvelope({
      surfaceId: 'a2ui-nft-mint-3',
      actionName: 'nft.mint',
      context: {
        form: { name: 'Empty Upload' },
        artwork: { mode: 'upload', customImageUrls: [] },
      },
    });
    assert.ok(emptyUploadEnv);
    assert.throws(() => mapA2UIActionToMcpTool(emptyUploadEnv), /upload an image/i);
  });

  it('locks A2UI mint studio strictly to an existing collection style, background, and next edition number', () => {
    const lockedStudio = buildNftArtStudioPayload({
      intent: 'mint',
      lockedCollectionStyle: true,
      lockedCollectionName: 'test2',
      collectionName: 'test2',
      style: 'lorelei',
      seedPrefix: 'test2',
      backgroundColor: '0c4a6e,0f172a',
      startEdition: 12,
      quantity: 10,
    });
    assert.equal(lockedStudio.lockedCollectionStyle, true);
    assert.equal(lockedStudio.lockedCollectionName, 'test2');
    assert.equal(lockedStudio.selectedStyle, 'lorelei');
    assert.equal(lockedStudio.startEdition, 12);
    assert.equal(lockedStudio.backgroundColor, '0c4a6e,0f172a');

    const surface = buildNftStudioA2UISurface(lockedStudio, {
      collectionRef: '0xcollection',
      collectionLabel: 'test2',
    });
    const validated = validateA2UISurface(surface);
    assert.ok(validated);
    assert.equal(validated.presentation, 'modal');
    assert.equal(validated.triggerLabel, 'Select 10');
    assert.equal((validated.dataModel.form as any).quantity, 10);
    assert.equal((validated.dataModel.form as any).lockInKiosk, false);
    assert.equal((validated.dataModel.artwork as any).dicebearStyle, 'lorelei');
    assert.equal((validated.dataModel.artwork as any).dicebearBackground, '0c4a6e,0f172a');
    const subtitleNode = validated.components.find((c) => c.id === 'subtitle-text');
    assert.match(String(subtitleNode?.props?.text || ''), /only avatars from your "test2" style/i);
    const pickerNode = validated.components.find((c) => c.component === 'iwallet:NftPicturePicker');
    assert.equal((pickerNode?.props?.studioPayload as any)?.lockedCollectionStyle, true);
    assert.equal((pickerNode?.props?.studioPayload as any)?.startEdition, 12);
  });

  it('builds a valid minimalist A2UI collection chooser and accepts selection / launch-studio actions', () => {
    const chooser = buildNftCollectionChooserA2UISurface(
      [
        {
          collectionId: '0x' + 'a'.repeat(64),
          name: 'test2',
          symbol: 'TST2',
          imageUrl: 'https://api.dicebear.com/9.x/lorelei/svg?seed=test2',
          styleLabel: 'Lorelei',
          mintedCount: 31,
          maxSupply: 100,
        },
      ],
      {
        quantity: 3,
        recipientAddress: '@david',
        projectUrl: 'acme.xyz',
        templateKind: 'collectible_pfp',
        mode: 'dicebear',
      }
    );

    const validated = validateA2UISurface(chooser);
    assert.ok(validated);
    assert.equal(validated.presentation, 'inline');
    assert.equal(validated.rootId, 'chooser');
    assert.equal(validated.components.length, 1);
    assert.equal(validated.components[0]?.component, 'iwallet:NftCollectionChooser');
    assert.equal((validated.dataModel as any).quantity, 3);
    assert.equal((validated.dataModel as any).recipientAddress, '@david');
    assert.equal((validated.dataModel as any).projectUrl, 'https://acme.xyz/');

    const selectAction = sanitizeA2UIActionEnvelope({
      renderer_to_agent: {
        version: '1.0',
        kind: 'a2ui_action',
        surfaceId: validated.surfaceId,
        actionName: 'nft.select_collection',
        context: {
          collectionRef: '0x' + 'a'.repeat(64),
          collectionName: 'test2',
          quantity: 3,
        },
      },
    });
    assert.ok(selectAction);
    assert.equal(selectAction.actionName, 'nft.select_collection');

    const newCollAction = sanitizeA2UIActionEnvelope({
      renderer_to_agent: {
        version: '1.0',
        kind: 'a2ui_action',
        surfaceId: validated.surfaceId,
        actionName: 'nft.open_launch_studio',
        context: {
          templateKind: 'collectible_pfp',
        },
      },
    });
    assert.ok(newCollAction);
    assert.equal(newCollAction.actionName, 'nft.open_launch_studio');

    // Default V7 vault custody when lockInKiosk is omitted in nft.mint / nft.launch_collection
    const defaultMintEnv = sanitizeA2UIActionEnvelope({
      surfaceId: 'a2ui-nft-mint-v7',
      actionName: 'nft.mint',
      context: {
        form: { name: 'Vault Mint #1', quantity: 1 },
        artwork: { mode: 'dicebear', dicebearStyle: 'lorelei' },
      },
    });
    assert.ok(defaultMintEnv);
    const defaultMappedMint = mapA2UIActionToMcpTool(defaultMintEnv);
    assert.equal(defaultMappedMint?.toolArgs.lockInKiosk, false);

    // Ephemeral autoOpenModal hint passes validation only when true
    const autoOpenStudio = buildNftStudioA2UISurface(buildNftArtStudioPayload({ intent: 'mint' }), {
      autoOpenModal: true,
    });
    const validatedAutoOpen = validateA2UISurface(autoOpenStudio);
    assert.equal(validatedAutoOpen?.autoOpenModal, true);
  });

  it('builds a valid inline A2UI Marketplace Browser surface and maps nft.purchase_listing to purchase_kiosk_nft', () => {
    const marketSurface = buildNftMarketplaceBrowserA2UISurface({
      suiPriceUsd: 3.2,
      listings: [
        {
          nftId: '0x' + '1'.repeat(64),
          name: 'Lagos Racer #7',
          collectionName: 'Car Racing Lagos',
          priceSui: 1.5,
          priceUsd: 4.8,
          royaltyPct: 5,
        },
      ],
      collections: [
        {
          collectionId: '0x' + '2'.repeat(64),
          name: 'AsianBabes',
          symbol: 'ABAB',
          creatorHandle: '@georgegoldman',
          mintAccess: 'community',
          publicMintOpen: true,
          policyGatedOpen: false,
          mintPriceSui: 0,
          mintedCount: 4,
          maxSupply: 100,
        },
        {
          collectionId: '0x' + '3'.repeat(64),
          name: 'Builders Auth Pass',
          symbol: 'BAUTH',
          creatorHandle: '@david',
          mintAccess: 'policy_gated',
          publicMintOpen: false,
          policyGatedOpen: true,
          mintPriceSui: 0.5,
          mintedCount: 2,
          maxSupply: 50,
          requiresInviteCode: true,
          requirements: ['Invite / claim code required', 'Hold >= 5 SUI'],
          viewerCanMintNow: false,
          viewerCanMintWithCode: true,
        },
      ],
    });

    const validated = validateA2UISurface(marketSurface);
    assert.ok(validated);
    assert.equal(validated.presentation, 'inline');
    assert.equal(validated.rootId, 'marketplace');
    assert.equal(validated.components[0]?.component, 'iwallet:NftMarketplaceBrowser');

    const buyEnv = sanitizeA2UIActionEnvelope({
      surfaceId: validated.surfaceId,
      actionName: 'nft.purchase_listing',
      context: {
        nftRef: '0x' + '1'.repeat(64),
        nftName: 'Lagos Racer #7',
        priceSui: 1.5,
      },
    });
    assert.ok(buyEnv);
    const mappedBuy = mapA2UIActionToMcpTool(buyEnv);
    assert.ok(mappedBuy);
    assert.equal(mappedBuy.toolName, 'purchase_kiosk_nft');
    assert.equal(mappedBuy.toolArgs.nftRef, '0x' + '1'.repeat(64));
    assert.equal(mappedBuy.toolArgs.lockInBuyerKiosk, true);
  });

  it('builds a valid TradePort-style A2UI Drop Spotlight Card and maps instant_mint, inspect_drop, and reveal_collection', () => {
    const collId = '0x' + 'c'.repeat(64);
    const dropSurface = buildNftDropCardA2UISurface({
      suiPriceUsd: 3.5,
      collection: {
        collection_id: collId,
        name: 'Lagos Cyber',
        symbol: 'LCYB',
        description: 'Official 200-edition multi-phase drop',
        image_url: 'https://cdn.example/cover.png',
        creatorHandle: '@alice',
        mintAccess: 'community',
        metadataMode: 'official_locked',
        minted_count: 42,
        max_supply: 200,
        remainingSupply: 158,
        mintProgressPct: 21,
        soldOut: false,
        mintPriceSui: 0,
        royaltyPct: 5,
        unrevealedCount: 42,
        blindReveal: {
          enabled: true,
          revealed: false,
          placeholderImageUrl: 'https://cdn.example/mystery.png',
        },
      },
      analytics: {
        floorPriceSui: 1.2,
        floorPriceUsd: 4.2,
        listedCount: 4,
        listedPct: 9.5,
        uniqueHolders: 28,
        totalVolumeSui: 19.5,
        salesCount: 9,
      },
      eligibility: {
        isCreator: false,
        allowed: true,
        canMintWithCode: true,
        needsInviteCode: false,
        reasons: [],
        effectivePriceSui: 0,
        activePhase: {
          id: 'og',
          name: 'OG Allowlist',
          accessMode: 'policy_gated',
          priceSui: 0,
          scheduleState: 'live',
          eligible: true,
          isSelected: true,
        },
        phases: [
          {
            id: 'og',
            name: 'OG Allowlist',
            accessMode: 'policy_gated',
            priceSui: 0,
            scheduleState: 'live',
            eligible: true,
            isSelected: true,
          },
          {
            id: 'public',
            name: 'Public',
            accessMode: 'community',
            priceSui: 0.5,
            scheduleState: 'upcoming',
            eligible: false,
            startAtMs: Date.now() + 600_000,
          },
        ],
        nextPhaseStartsAtMs: Date.now() + 600_000,
        nextPhaseName: 'Public',
      },
    });

    const validated = validateA2UISurface(dropSurface);
    assert.ok(validated);
    assert.equal(validated.presentation, 'inline');
    assert.equal(validated.rootId, 'drop-card');
    assert.equal(validated.components[0]?.component, 'iwallet:NftDropCard');

    const instantEnv = sanitizeA2UIActionEnvelope({
      surfaceId: validated.surfaceId,
      actionName: 'nft.instant_mint',
      context: {
        collectionRef: collId,
        collectionName: 'Lagos Cyber',
        quantity: 2,
        phaseId: 'og',
        inviteCode: 'CYBER-OG',
      },
    });
    assert.ok(instantEnv);
    const mappedInstant = mapA2UIActionToMcpTool(instantEnv);
    assert.equal(mappedInstant?.toolName, 'mint_nft');
    assert.equal(mappedInstant?.toolArgs.collectionRef, collId);
    assert.equal(mappedInstant?.toolArgs.quantity, 2);
    assert.equal(mappedInstant?.toolArgs.phaseId, 'og');
    assert.equal(mappedInstant?.toolArgs.inviteCode, 'CYBER-OG');

    const revealEnv = sanitizeA2UIActionEnvelope({
      surfaceId: validated.surfaceId,
      actionName: 'nft.reveal_collection',
      context: { collectionRef: collId, collectionName: 'Lagos Cyber' },
    });
    assert.ok(revealEnv);
    const mappedReveal = mapA2UIActionToMcpTool(revealEnv);
    assert.equal(mappedReveal?.toolName, 'reveal_nft_collection');
    assert.equal(mappedReveal?.toolArgs.collectionRef, collId);

    const inspectEnv = sanitizeA2UIActionEnvelope({
      surfaceId: validated.surfaceId,
      actionName: 'nft.inspect_drop',
      context: { collectionRef: collId },
    });
    assert.ok(inspectEnv);
    assert.equal(mapA2UIActionToMcpTool(inspectEnv), null);
  });

  it('builds & validates VaultFundingCard and detects external-funding fallbacks on bridge/vault shortfalls', () => {
    const suiAddr = '0x' + 'ab'.repeat(32);
    const stellarVault = 'C' + 'A'.repeat(55);
    const stellarClassic = 'G' + 'B'.repeat(55);

    const fundingSurface = buildVaultFundingA2UISurface({
      reason: 'insufficient_balance',
      primaryChain: 'stellar',
      requestedAsset: 'USDC',
      requestedAmount: '1',
      shortfallNote: 'Sui vault needs ~0.72 USDC or ~1.39 SUI to bridge.',
      sui: {
        address: suiAddr,
        suinsName: 'georgegoldman.iwallet.sui',
        network: 'mainnet',
        networkLabel: 'Sui Mainnet',
      },
      stellar: {
        vaultAddress: stellarVault,
        classicAddress: stellarClassic,
        network: 'mainnet',
        networkLabel: 'Stellar Mainnet',
      },
    });
    const validated = validateA2UISurface(fundingSurface);
    assert.ok(validated);
    assert.equal(validated.presentation, 'inline');
    assert.equal(validated.components[0]?.component, 'iwallet:VaultFundingCard');
    assert.equal((validated.components[0]?.props?.funding as any)?.primaryChain, 'stellar');
    assert.equal((validated.components[0]?.props?.funding as any)?.stellar?.vaultAddress, stellarVault);
    assert.equal((validated.components[0]?.props?.funding as any)?.sui?.suinsName, 'georgegoldman.iwallet.sui');

    // Exact shortfall scenario: "i want to send 1 usdc to my stellar vault" when Sui vault lacks funds
    const bridgeShortfallErr =
      'Could not auto-bridge 0.72 USDC from your Sui Mainnet vault via NEAR Intents (needs either USDC: needs ~0.72 USDC (have 0.0000) or SUI: needs ~1.39 SUI (have 0.0000)).';
    assert.equal(classifyMcpError(bridgeShortfallErr).code, 'INSUFFICIENT_IWALLET_BALANCE');
    assert.equal(classifyMcpError('InsufficientGas').code, 'GAS_STATION_UNAVAILABLE');
    assert.equal(classifyMcpError('Below the minimum bridge amount').code, 'VALIDATION_ERROR');

    const detectedStellar = detectVaultFundingOfferFromSteps({
      steps: [
        {
          tool: 'near_intents_prepare_swap',
          args: {
            originAsset: 'USDC',
            originChain: 'sui',
            destinationAsset: 'USDC',
            destinationChain: 'stellar',
            amount: 1,
          },
          result: JSON.stringify({
            ok: false,
            errorCode: 'INSUFFICIENT_IWALLET_BALANCE',
            error: bridgeShortfallErr,
            tool: 'near_intents_prepare_swap',
            server: 'wallet-kiosk-launch',
          }),
        },
      ],
      userInput: 'i want to send 1 usdc to my stellar vault',
      reply: 'Insufficient funds in your Sui vault.',
      hasPendingOrCompletedExecution: false,
    });
    assert.ok(detectedStellar);
    assert.equal(detectedStellar.reason, 'insufficient_balance');
    assert.equal(detectedStellar.primaryChain, 'stellar');
    assert.equal(detectedStellar.requestedAsset, 'USDC');
    assert.equal(detectedStellar.requestedAmount, '1');

    // Sui transfer shortfall -> defaults to Sui vault
    const detectedSui = detectVaultFundingOfferFromSteps({
      steps: [
        {
          tool: 'send_asset',
          args: { asset: 'SUI', amount: 5, recipientAddress: '@david' },
          result: 'Error sending asset: INSUFFICIENT_IWALLET_BALANCE: Your Sui vault has 0.1 SUI.',
        },
      ],
      userInput: 'send 5 sui to @david',
      reply: 'Your Sui vault has 0.1 SUI.',
      hasPendingOrCompletedExecution: false,
    });
    assert.ok(detectedSui);
    assert.equal(detectedSui.primaryChain, 'sui');
    assert.equal(detectedSui.requestedAsset, 'SUI');
    assert.equal(detectedSui.requestedAmount, '5');

    // Explicit deposit request -> triggers deposit_request card
    const detectedDeposit = detectVaultFundingOfferFromSteps({
      steps: [
        {
          tool: 'request_deposit_to_iwallet',
          args: { asset: 'USDC', amount: 10 },
          result: JSON.stringify({
            status: 'ready_for_deposit',
            asset: 'USDC',
            amount: '10',
            identityId: suiAddr,
            suinsName: 'georgegoldman.iwallet.sui',
          }),
        },
      ],
      userInput: 'how do I deposit 10 usdc into my wallet?',
      reply: 'You can deposit USDC into your iWallet.',
      hasPendingOrCompletedExecution: false,
    });
    assert.ok(detectedDeposit);
    assert.equal(detectedDeposit.reason, 'deposit_request');
    assert.equal(detectedDeposit.suiAddressHint, suiAddr);

    // Must NOT trigger on policy budget errors, gas station errors, or plain balance queries
    const budgetSkip = detectVaultFundingOfferFromSteps({
      steps: [
        {
          tool: 'send_asset',
          args: { asset: 'USDC', amount: 100 },
          result: JSON.stringify({
            ok: false,
            errorCode: 'EXCEEDS_POLICY_BUDGET',
            error: 'EXCEEDS_POLICY_BUDGET: exceeds spending cap',
            tool: 'send_asset',
            server: 'wallet-kiosk-launch',
          }),
        },
      ],
      userInput: 'send 100 usdc to @david',
      reply: 'Exceeds spending limit.',
      hasPendingOrCompletedExecution: false,
    });
    assert.equal(budgetSkip, null);

    const balanceQuerySkip = detectVaultFundingOfferFromSteps({
      steps: [],
      userInput: 'what is my balance?',
      reply: 'Your Sui vault currently has 0 USDC.',
      hasPendingOrCompletedExecution: false,
      isDirectBalanceQuery: true,
    });
    assert.equal(balanceQuerySkip, null);

    // Deterministic A2UI actions for Naira onramp & Sui balance sync
    const nairaEnv = sanitizeA2UIActionEnvelope({
      surfaceId: validated.surfaceId,
      actionName: 'wallet.fund_with_naira',
      context: { destinationChain: 'stellar', asset: 'USDC', amountCrypto: 2 },
    });
    assert.ok(nairaEnv);
    const mappedNaira = mapA2UIActionToMcpTool(nairaEnv);
    assert.equal(mappedNaira?.toolName, 'naira_onramp_create');
    assert.deepEqual(mappedNaira?.toolArgs, {
      destinationChain: 'stellar',
      asset: 'USDC',
      amountCrypto: 2,
    });

    const stageEnv = sanitizeA2UIActionEnvelope({
      surfaceId: validated.surfaceId,
      actionName: 'wallet.stage_received_assets',
      context: {},
    });
    assert.ok(stageEnv);
    assert.equal(mapA2UIActionToMcpTool(stageEnv)?.toolName, 'stage_received_assets');
  });
});
