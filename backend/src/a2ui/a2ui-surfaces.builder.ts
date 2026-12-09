import type { NftArtStudioPayload } from '../nft/dicebear-catalog.js';
import {
  getDefaultMintAccessForTemplate,
  type NftMintAccessMode,
} from '../nft/nft-mint-policy.js';
import { DEFAULT_NFT_WEBSITE_URL, normalizePublicProjectUrl } from '../nft/nft-template-compiler.js';
import {
  A2UI_CATALOG_ID,
  A2UI_PROTOCOL_VERSION,
  type A2UIComponentNode,
  type A2UISurfaceEnvelope,
} from './a2ui.types.js';

const TEMPLATE_OPTIONS = [
  { value: 'collectible_pfp', label: 'Collectible / PFP' },
  { value: 'event_ticket', label: 'Event Ticket' },
  { value: 'membership_pass', label: 'Membership Pass' },
  { value: 'gaming_asset', label: 'Gaming Asset' },
  { value: 'soulbound_badge', label: 'Soulbound Badge (Non-transferable)' },
  { value: 'custom', label: 'Custom Move Schema' },
];

const MINT_ACCESS_OPTIONS = [
  { value: 'community', label: 'Community (Anyone can mint)' },
  { value: 'private', label: 'Private (Creator-only)' },
  { value: 'policy_gated', label: 'Policy-Gated (Authorization required)' },
];

export interface BuildNftStudioSurfaceOptions {
  recipientAddress?: string;
  collectionRef?: string;
  collectionLabel?: string;
  name?: string;
  description?: string;
  tier?: string;
  lockInKiosk?: boolean;
  autoOpenModal?: boolean;
  requiresInviteCode?: boolean;
  mintAccess?: NftMintAccessMode;
  mintPriceSui?: number;
}

export interface A2UINftCollectionChoiceItem {
  collectionId: string;
  name: string;
  symbol?: string;
  imageUrl?: string;
  styleLabel?: string;
  mintedCount: number;
  maxSupply: number;
  mintPaused?: boolean;
  mintAccess?: NftMintAccessMode;
  templateKind?: string;
}

export interface BuildNftCollectionChooserOptions {
  quantity?: number;
  recipientAddress?: string;
  projectUrl?: string;
  templateKind?: string;
  mode?: 'dicebear' | 'upload';
  draftName?: string;
}

/**
 * Deterministic A2UI v1.0 surface builder for NFT Minting and Collection Launching.
 *
 * Combines iWallet's trusted custom `iwallet:NftPicturePicker` widget (69 DiceBear styles,
 * 3D per-unit avatar deck, custom image upload, direct image URLs) with standard A2UI v1.0
 * reactive form inputs (`@path` bound) — including the optional Company / Startup / DAO / Project
 * Website URL — and a typed `renderer_to_agent` execution button (`nft.mint` / `nft.launch_collection`).
 */
export function buildNftStudioA2UISurface(
  studio: NftArtStudioPayload,
  opts?: BuildNftStudioSurfaceOptions
): A2UISurfaceEnvelope {
  const isMint = studio.intent === 'mint';
  const surfaceId = `a2ui-nft-${isMint ? 'mint' : 'launch'}-${studio.studioId}`;
  const cleanProjectUrl = normalizePublicProjectUrl(studio.projectUrl) || '';
  const initialQty = Math.max(1, Math.min(10, Math.floor(Number(studio.quantity || 1))));
  const defaultName = (opts?.name || studio.collectionName || '').trim();
  const collectionDisplayName = (opts?.collectionLabel || studio.collectionName || '').trim();
  const defaultSymbol = defaultName
    ? defaultName
        .replace(/[^a-zA-Z0-9]/g, '')
        .slice(0, 6)
        .toUpperCase()
    : '';

  const headerBadge = isMint
    ? collectionDisplayName
      ? `A2UI · Mint from ${collectionDisplayName}`
      : 'A2UI · Mint Studio'
    : 'A2UI · Launch Studio';
  const title = isMint
    ? collectionDisplayName
      ? `Choose ${initialQty > 1 ? `${initialQty} Pictures` : 'Picture'} & Mint · ${collectionDisplayName}`
      : `Choose ${initialQty > 1 ? `${initialQty} Pictures` : 'Picture'} & Mint NFT`
    : defaultName
      ? `Launch Collection · ${defaultName}`
      : 'Design & Launch NFT Collection';
  const isLockedCollection = Boolean(isMint && studio.lockedCollectionStyle);
  const triggerLabel = isLockedCollection
    ? initialQty > 1
      ? `Select ${initialQty}`
      : 'Select'
    : isMint
      ? initialQty > 1
        ? `Select ${initialQty}`
        : 'Select'
      : 'Open studio';
  const mintPriceHint =
    isMint && typeof opts?.mintPriceSui === 'number' && opts.mintPriceSui > 0
      ? ` (${opts.mintPriceSui} SUI / edition)`
      : '';
  const subtitle = isLockedCollection
    ? `Browse only avatars from your "${collectionDisplayName || 'collection'}" style${mintPriceHint} and mint on-chain.`
    : isMint
      ? `Choose your NFT artwork${mintPriceHint}, optional project link, and mint on-chain.`
      : 'Configure your Move 2024 collection, artwork, mint access policy, and optional project link.';

  const formNodes: A2UIComponentNode[] = isMint
    ? [
        {
          id: 'mint-grid',
          component: 'Grid',
          props: { columns: 2, gap: 10 },
          children: ['field-name', 'field-qty', 'field-tier', 'field-recipient'],
        },
        {
          id: 'field-name',
          component: 'TextInput',
          props: {
            label: 'NFT Name',
            placeholder: defaultName || 'e.g. Genesis Pass #1',
            bind: { '@path': 'form.name' },
          },
        },
        {
          id: 'field-qty',
          component: 'NumberInput',
          props: {
            label: 'Quantity (1–10)',
            min: 1,
            max: 10,
            step: 1,
            bind: { '@path': 'form.quantity' },
          },
        },
        {
          id: 'field-tier',
          component: 'TextInput',
          props: {
            label: 'Tier / Rarity',
            placeholder: 'Standard, Rare, VIP, Genesis',
            bind: { '@path': 'form.tier' },
          },
        },
        {
          id: 'field-recipient',
          component: 'TextInput',
          props: {
            label: 'Recipient (optional)',
            placeholder: '@username, name.iwallet.sui, or 0x... (blank = your iWallet vault)',
            bind: { '@path': 'form.recipientAddress' },
          },
        },
        ...(opts?.requiresInviteCode
          ? [
              {
                id: 'field-invite-code',
                component: 'TextInput' as const,
                props: {
                  label: 'Authorization Invite / Claim Code',
                  placeholder: 'Enter the collection claim code',
                  required: true,
                  bind: { '@path': 'form.inviteCode' },
                },
              },
            ]
          : []),
        {
          id: 'field-desc',
          component: 'TextInput',
          props: {
            label: 'Description (optional)',
            placeholder: 'Short description stored on-chain in Sui Display V2',
            bind: { '@path': 'form.description' },
          },
        },
        {
          id: 'field-project-url',
          component: 'TextInput',
          props: {
            label: 'Company / Startup / DAO / Project Website URL (optional)',
            placeholder: `https://yourproject.xyz (defaults to ${DEFAULT_NFT_WEBSITE_URL.replace(/^https?:\/\/|\/$/g, '')})`,
            helperText:
              'Stamped on-chain in Sui Display V2 (project_url & link) so explorers & wallets link straight to your site.',
            inputType: 'url',
            bind: { '@path': 'form.projectUrl' },
          },
        },
        {
          id: 'field-kiosk-lock',
          component: 'Toggle',
          props: {
            label: 'Lock in Sui Kiosk instead of my iWallet vault (royalty-locked)',
            bind: { '@path': 'form.lockInKiosk' },
          },
        },
      ]
    : [
        {
          id: 'launch-grid',
          component: 'Grid',
          props: { columns: 2, gap: 10 },
          children: [
            'field-name',
            'field-symbol',
            'field-template',
            'field-mint-access',
            'field-max-supply',
            'field-mint-price',
            'field-royalty',
            'field-max-per-wallet',
          ],
        },
        {
          id: 'field-mint-access',
          component: 'Select',
          props: {
            label: 'Mint Access Policy',
            options: MINT_ACCESS_OPTIONS,
            bind: { '@path': 'form.mintAccess' },
          },
        },
        {
          id: 'field-max-per-wallet',
          component: 'NumberInput',
          props: {
            label: 'Max Per Wallet (0 = Unlimited)',
            min: 0,
            max: 100000,
            step: 1,
            bind: { '@path': 'form.maxPerWallet' },
          },
        },
        {
          id: 'policy-grid',
          component: 'Grid',
          props: { columns: 2, gap: 10 },
          children: [
            'field-policy-allowlist',
            'field-policy-invite-code',
            'field-policy-req-collection',
            'field-policy-min-sui',
          ],
        },
        {
          id: 'field-policy-allowlist',
          component: 'TextInput',
          props: {
            label: 'Policy Allowlist (optional)',
            placeholder: '@alice, bob.iwallet.sui, 0x... (comma-separated)',
            bind: { '@path': 'form.allowlist' },
          },
        },
        {
          id: 'field-policy-invite-code',
          component: 'TextInput',
          props: {
            label: 'Policy Invite / Claim Code (optional)',
            placeholder: 'Secret claim phrase (hashed on save)',
            bind: { '@path': 'form.inviteCode' },
          },
        },
        {
          id: 'field-policy-req-collection',
          component: 'TextInput',
          props: {
            label: 'Required NFT Collection Gate (optional)',
            placeholder: 'Collection name, symbol, or 0x ID minter must hold',
            bind: { '@path': 'form.requiredCollectionRef' },
          },
        },
        {
          id: 'field-policy-min-sui',
          component: 'NumberInput',
          props: {
            label: 'Min Vault SUI Balance (optional)',
            min: 0,
            max: 1000000,
            step: 0.5,
            bind: { '@path': 'form.minSuiBalance' },
          },
        },
        {
          id: 'field-policy-suins',
          component: 'Toggle',
          props: {
            label: 'Require verified .iwallet.sui identity handle (Policy-Gated)',
            bind: { '@path': 'form.requireSuiNsHandle' },
          },
        },
        {
          id: 'field-name',
          component: 'TextInput',
          props: {
            label: 'Collection / Drop Name',
            placeholder: 'e.g. Acme Builders Pass',
            required: true,
            bind: { '@path': 'form.name' },
          },
        },
        {
          id: 'field-symbol',
          component: 'TextInput',
          props: {
            label: 'Symbol',
            placeholder: 'e.g. ACME',
            bind: { '@path': 'form.symbol' },
          },
        },
        {
          id: 'field-template',
          component: 'Select',
          props: {
            label: 'Move 2024 Contract Archetype',
            options: TEMPLATE_OPTIONS,
            bind: { '@path': 'form.templateKind' },
          },
        },
        {
          id: 'field-max-supply',
          component: 'NumberInput',
          props: {
            label: 'Max Supply (0 = Open Edition)',
            min: 0,
            max: 1000000,
            step: 1,
            bind: { '@path': 'form.maxSupply' },
          },
        },
        {
          id: 'field-mint-price',
          component: 'NumberInput',
          props: {
            label: 'Public Mint Price (SUI)',
            min: 0,
            max: 100000,
            step: 0.1,
            bind: { '@path': 'form.mintPriceSui' },
          },
        },
        {
          id: 'field-royalty',
          component: 'NumberInput',
          props: {
            label: 'Creator Royalty % (0–25)',
            min: 0,
            max: 25,
            step: 0.5,
            bind: { '@path': 'form.royaltyPct' },
          },
        },
        {
          id: 'field-desc',
          component: 'TextInput',
          props: {
            label: 'Description (optional)',
            placeholder: 'Describe your collection, event, or DAO membership perks',
            bind: { '@path': 'form.description' },
          },
        },
        {
          id: 'field-project-url',
          component: 'TextInput',
          props: {
            label: 'Company / Startup / DAO / Project Website URL (optional)',
            placeholder: `https://yourproject.xyz (defaults to ${DEFAULT_NFT_WEBSITE_URL.replace(/^https?:\/\/|\/$/g, '')})`,
            helperText:
              'Stamped on-chain in Sui Display V2 (project_url & link) across every NFT minted from this collection.',
            inputType: 'url',
            bind: { '@path': 'form.projectUrl' },
          },
        },
        {
          id: 'field-kiosk-lock',
          component: 'Toggle',
          props: {
            label: 'Lock minted NFTs in Sui Kiosk by default (instead of iWallet vault)',
            bind: { '@path': 'form.lockInKioskDefault' },
          },
        },
      ];

  const formChildIds = isMint
    ? [
        'mint-grid',
        ...(opts?.requiresInviteCode ? ['field-invite-code'] : []),
        'field-desc',
        'field-project-url',
        'field-kiosk-lock',
      ]
    : [
        'launch-grid',
        'policy-grid',
        'field-policy-suins',
        'field-desc',
        'field-project-url',
        'field-kiosk-lock',
      ];

  const components: A2UIComponentNode[] = [
    {
      id: 'root',
      component: 'Card',
      props: {
        variant: 'surface',
      },
      children: ['header-row', 'subtitle-text', 'art-picker', 'divider-1', 'form-stack', 'footer-row'],
    },
    {
      id: 'header-row',
      component: 'Row',
      props: { justify: 'between', align: 'center', gap: 8 },
      children: ['title-heading', 'surface-badge'],
    },
    {
      id: 'title-heading',
      component: 'Heading',
      props: { text: title, level: 3 },
    },
    {
      id: 'surface-badge',
      component: 'Badge',
      props: { label: headerBadge, tone: 'brand' },
    },
    {
      id: 'subtitle-text',
      component: 'Text',
      props: { text: subtitle, tone: 'muted' },
    },
    {
      id: 'art-picker',
      component: 'iwallet:NftPicturePicker',
      props: {
        studioPayload: studio,
        bindArtwork: { '@path': 'artwork' },
        bindQuantity: isMint ? { '@path': 'form.quantity' } : undefined,
        bindCollectionName: { '@path': 'form.name' },
        bindTemplateKind: isMint ? undefined : { '@path': 'form.templateKind' },
      },
    },
    {
      id: 'divider-1',
      component: 'Divider',
    },
    {
      id: 'form-stack',
      component: 'Stack',
      props: { gap: 10 },
      children: formChildIds,
    },
    ...formNodes,
    {
      id: 'footer-row',
      component: 'Row',
      props: { justify: 'between', align: 'center', gap: 10, wrap: true },
      children: ['footer-hint', 'action-buttons'],
    },
    {
      id: 'footer-hint',
      component: 'Text',
      props: {
        text: isMint
          ? 'Executes directly via MCP with your chosen picture & link (or speak/type to mint).'
          : 'Compiles & deploys Move 2024 + Display V2 directly via MCP (or speak/type to launch).',
        tone: 'subtle',
      },
    },
    {
      id: 'action-buttons',
      component: 'Row',
      props: { gap: 8, align: 'center' },
      children: ['btn-submit'],
    },
    {
      id: 'btn-submit',
      component: 'Button',
      props: {
        label: isMint ? 'Mint NFT On-Chain' : 'Launch Collection On-Chain',
        variant: 'primary',
        action: {
          name: isMint ? 'nft.mint' : 'nft.launch_collection',
          payload: {
            ...(opts?.collectionRef ? { collectionRef: opts.collectionRef } : {}),
          },
        },
      },
    },
  ];

  const defaultMintAccess =
    opts?.mintAccess || getDefaultMintAccessForTemplate(studio.templateKind || 'collectible_pfp');

  const dataModel: Record<string, unknown> = {
    intent: isMint ? 'mint' : 'launch',
    form: isMint
      ? {
          name: defaultName,
          quantity: initialQty,
          tier: opts?.tier?.trim() || 'Standard',
          recipientAddress: opts?.recipientAddress?.trim() || '',
          inviteCode: '',
          description: opts?.description?.trim() || '',
          projectUrl: cleanProjectUrl,
          lockInKiosk: Boolean(opts?.lockInKiosk),
          collectionRef: opts?.collectionRef?.trim() || '',
        }
      : {
          name: defaultName,
          symbol: defaultSymbol,
          templateKind: studio.templateKind || 'collectible_pfp',
          mintAccess: defaultMintAccess,
          maxSupply: 100,
          mintPriceSui: 0,
          royaltyPct: 5,
          maxPerWallet: 0,
          allowlist: '',
          inviteCode: '',
          requiredCollectionRef: '',
          minSuiBalance: 0,
          requireSuiNsHandle: false,
          description: '',
          projectUrl: cleanProjectUrl,
          lockInKioskDefault: false,
          mutableMetadata: true,
        },
    artwork: {
      mode: studio.mode || 'dicebear',
      dicebearStyle: studio.selectedStyle,
      dicebearSeedPrefix: studio.seedPrefix,
      dicebearPaletteId: studio.selectedPaletteId,
      ...(studio.backgroundColor ? { dicebearBackground: studio.backgroundColor } : {}),
      dicebearFormat: studio.format || 'svg',
      dicebearAnimated: studio.animated !== false,
      ...(studio.expressionPreset ? { expressionPreset: studio.expressionPreset } : {}),
      ...(studio.expressionMotion ? { expressionMotion: studio.expressionMotion } : {}),
      ...(typeof studio.expressionSpeed === 'number'
        ? { expressionSpeed: studio.expressionSpeed }
        : {}),
      ...(studio.expressionCustomFrames?.length
        ? { expressionCustomFrames: studio.expressionCustomFrames }
        : {}),
      customImageUrls: studio.customImageUrls || [],
    },
  };

  return {
    version: A2UI_PROTOCOL_VERSION,
    kind: 'a2ui_surface',
    surfaceId,
    catalogId: A2UI_CATALOG_ID,
    title,
    subtitle,
    presentation: 'modal',
    triggerLabel,
    ...(opts?.autoOpenModal ? { autoOpenModal: true } : {}),
    deterministic: true,
    rootId: 'root',
    components,
    dataModel,
  };
}

/**
 * Minimalist deterministic A2UI v1.0 Collection Chooser surface.
 * Shown when the user asks to create/mint an NFT without specifying a collection and already
 * owns one or more collections — lets them mint from an existing collection or launch a new one
 * in a single click.
 */
export function buildNftCollectionChooserA2UISurface(
  collections: A2UINftCollectionChoiceItem[],
  opts?: BuildNftCollectionChooserOptions
): A2UISurfaceEnvelope {
  const surfaceId = `a2ui-nft-chooser-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const cleanQty =
    opts?.quantity && Number.isFinite(opts.quantity) && opts.quantity >= 1
      ? Math.min(10, Math.floor(opts.quantity))
      : undefined;
  const cleanProjectUrl = normalizePublicProjectUrl(opts?.projectUrl) || undefined;
  const cleanDraftName = typeof opts?.draftName === 'string' && opts.draftName.trim()
    ? opts.draftName.trim().slice(0, 96)
    : undefined;

  const items: A2UINftCollectionChoiceItem[] = collections.slice(0, 12).map((c) => ({
    collectionId: c.collectionId,
    name: c.name,
    ...(c.symbol ? { symbol: c.symbol } : {}),
    ...(c.imageUrl ? { imageUrl: c.imageUrl } : {}),
    ...(c.styleLabel ? { styleLabel: c.styleLabel } : {}),
    mintedCount: Math.max(0, Math.floor(Number(c.mintedCount) || 0)),
    maxSupply: Math.max(0, Math.floor(Number(c.maxSupply) || 0)),
    ...(c.mintPaused ? { mintPaused: true } : {}),
    ...(c.mintAccess ? { mintAccess: c.mintAccess } : {}),
    ...(c.templateKind ? { templateKind: c.templateKind } : {}),
  }));

  const components: A2UIComponentNode[] = [
    {
      id: 'chooser',
      component: 'iwallet:NftCollectionChooser',
      props: {
        collections: items,
        ...(cleanQty ? { quantity: cleanQty } : {}),
        ...(cleanDraftName ? { draftName: cleanDraftName } : {}),
      },
    },
  ];

  const dataModel: Record<string, unknown> = {
    ...(cleanQty ? { quantity: cleanQty } : {}),
    ...(opts?.recipientAddress?.trim() ? { recipientAddress: opts.recipientAddress.trim() } : {}),
    ...(cleanProjectUrl ? { projectUrl: cleanProjectUrl } : {}),
    ...(opts?.templateKind ? { templateKind: opts.templateKind } : {}),
    ...(opts?.mode ? { mode: opts.mode } : {}),
    ...(cleanDraftName ? { draftName: cleanDraftName } : {}),
  };

  return {
    version: A2UI_PROTOCOL_VERSION,
    kind: 'a2ui_surface',
    surfaceId,
    catalogId: A2UI_CATALOG_ID,
    title: 'Choose collection',
    subtitle: 'Mint from an existing collection or create a new one.',
    presentation: 'inline',
    deterministic: true,
    rootId: 'chooser',
    components,
    dataModel,
  };
}

export interface A2UINftMarketplaceListingItem {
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

export interface A2UINftMarketplaceCollectionItem {
  collectionId: string;
  name: string;
  symbol?: string;
  imageUrl?: string;
  creatorHandle?: string;
  isMine?: boolean;
  templateKind?: string;
  mintAccess: NftMintAccessMode;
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

/**
 * Deterministic inline A2UI v1.0 Marketplace & Launchpad Browser surface.
 * Rendered when a user asks what they can buy or mint on the platform (e.g.
 * "I can buy on the plat form", "what can I buy on the platform", "what's for sale",
 * or "browse NFT marketplace") — lets them inspect live listed Kiosk NFTs to buy AND
 * open Community / Policy-Gated collections they can mint from in one click.
 */
export function buildNftMarketplaceBrowserA2UISurface(params: {
  listings: A2UINftMarketplaceListingItem[];
  collections: A2UINftMarketplaceCollectionItem[];
  suiPriceUsd?: number;
}): A2UISurfaceEnvelope {
  const surfaceId = `a2ui-nft-market-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const listings = (params.listings || []).slice(0, 12);
  const collections = (params.collections || []).slice(0, 16);

  const components: A2UIComponentNode[] = [
    {
      id: 'marketplace',
      component: 'iwallet:NftMarketplaceBrowser',
      props: {
        listings,
        collections,
        ...(typeof params.suiPriceUsd === 'number' && params.suiPriceUsd > 0
          ? { suiPriceUsd: params.suiPriceUsd }
          : {}),
      },
    },
  ];

  const openCount = collections.filter((c) => c.publicMintOpen || c.policyGatedOpen || c.isMine).length;
  const subtitleParts: string[] = [];
  if (listings.length > 0) {
    subtitleParts.push(`${listings.length} listed NFT${listings.length === 1 ? '' : 's'} to buy`);
  }
  if (openCount > 0) {
    subtitleParts.push(`${openCount} collection${openCount === 1 ? '' : 's'} open to mint`);
  }

  return {
    version: A2UI_PROTOCOL_VERSION,
    kind: 'a2ui_surface',
    surfaceId,
    catalogId: A2UI_CATALOG_ID,
    title: 'Available on iWallet',
    subtitle:
      subtitleParts.length > 0
        ? `${subtitleParts.join(' · ')} — click any item to buy or mint.`
        : 'Launch the first community collection or list an NFT from your Kiosk.',
    presentation: 'inline',
    deterministic: true,
    rootId: 'marketplace',
    components,
    dataModel: {
      listingsCount: listings.length,
      collectionsCount: collections.length,
    },
  };
}
