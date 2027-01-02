import type { AutopilotCockpitSnapshot } from '../autopilot/autopilot.types.js';
import type { ToolExecutionStep } from '../agent/receipts.js';
import {
  isSuccessfulToolJsonResult,
  unwrapUserActionableToolError,
} from '../agent/user-error-sanitizer.js';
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
  totalCostSui?: number;
  templateKind?: string;
  isExternal?: boolean;
  sellerKioskId?: string;
  nftType?: string;
  requiresKioskLock?: boolean;
  autoSettleSupported?: boolean;
  source?: string;
  suiscanObjectUrl?: string;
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
  mintProgressPct?: number;
  royaltyPct?: number;
  floorPriceSui?: number | null;
  floorPriceUsd?: number | null;
  listedCount?: number;
  listedPct?: number;
  uniqueHolders?: number;
  totalVolumeSui?: number;
  salesCount?: number;
  metadataMode?: 'official_locked' | 'minter_customizable';
  activePhaseName?: string;
  activePhasePriceSui?: number;
  phasesCount?: number;
  nextPhaseStartsAtMs?: number;
  nextPhaseName?: string;
  blindRevealEnabled?: boolean;
  blindRevealRevealed?: boolean;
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
        ? `${subtitleParts.join(' · ')} — click any drop to inspect or buy directly.`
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

export interface A2UINftDropCardPhaseItem {
  id: string;
  name: string;
  accessMode: 'community' | 'policy_gated';
  priceSui: number;
  scheduleState: 'live' | 'upcoming' | 'ended' | 'sold_out';
  eligible: boolean;
  isSelected?: boolean;
  reasons?: string[];
  needsInviteCode?: boolean;
  maxPerWallet?: number;
  userMintedInPhase?: number;
  remainingForUser?: number;
  phaseSupplyCap?: number;
  phaseMintedCount?: number;
  remainingInPhase?: number;
  startAtMs?: number;
  endAtMs?: number;
  requirements?: string[];
}

export interface A2UINftDropCardInput {
  collection: {
    collection_id?: string;
    collectionId?: string;
    name: string;
    symbol?: string;
    description?: string;
    image_url?: string;
    imageUrl?: string;
    creatorHandle?: string | null;
    website?: string;
    collectionSuiscanUrl?: string;
    templateKind?: string;
    template_kind?: string;
    mintAccess?: NftMintAccessMode;
    metadataMode?: 'official_locked' | 'minter_customizable';
    minted_count?: number;
    mintedCount?: number;
    max_supply?: number;
    maxSupply?: number;
    remainingSupply?: number | null;
    soldOut?: boolean;
    mintProgressPct?: number;
    mintPriceSui?: number;
    royaltyPct?: number;
    unrevealedCount?: number;
    blindReveal?: {
      enabled: boolean;
      revealed: boolean;
      revealedAtMs?: number;
      placeholderImageUrl?: string;
      placeholderName?: string;
    } | null;
    mintPolicy?: {
      requirements?: string[];
      policySummary?: string;
      requiresInviteCode?: boolean;
    };
  };
  analytics?: {
    floorPriceSui?: number | null;
    floorPriceUsd?: number | null;
    listedCount?: number;
    listedPct?: number;
    uniqueHolders?: number;
    totalVolumeSui?: number;
    salesCount?: number;
    mintProgressPct?: number;
    unrevealedCount?: number;
    traitDistribution?: Array<{
      traitType: string;
      values: Array<{ value: string; count: number; rarityPct: number }>;
    }>;
  };
  eligibility?: {
    isCreator?: boolean;
    allowed?: boolean;
    canMintWithCode?: boolean;
    needsInviteCode?: boolean;
    reasons?: string[];
    alreadyMintedByUser?: number;
    effectivePriceSui?: number;
    activePhase?: A2UINftDropCardPhaseItem | null;
    phases?: A2UINftDropCardPhaseItem[];
    nextPhaseStartsAtMs?: number;
    nextPhaseName?: string;
  };
  suiPriceUsd?: number;
}

/**
 * Deterministic inline TradePort-grade A2UI v1.0 Drop Spotlight Card (`iwallet:NftDropCard`).
 * Displays hero cover, verified creator handle, live supply progress bar, countdown timer,
 * Floor/Volume/Holders/Listed/Royalty analytics strip, interactive Phase Timeline with instant
 * eligibility check, 1-click Instant Mint (`nft.instant_mint`), Customize Art link, and
 * creator 1-click Blind Reveal (`nft.reveal_collection`).
 */
export function buildNftDropCardA2UISurface(input: A2UINftDropCardInput): A2UISurfaceEnvelope {
  const c = input.collection;
  const a = input.analytics || {};
  const e = input.eligibility || {};
  const surfaceId = `a2ui-nft-drop-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const collectionId = String(c.collection_id || c.collectionId || '');
  const mintedCount = Math.max(0, Number(c.minted_count ?? c.mintedCount ?? 0));
  const maxSupply = Math.max(0, Number(c.max_supply ?? c.maxSupply ?? 0));
  const mintProgressPct =
    typeof a.mintProgressPct === 'number'
      ? a.mintProgressPct
      : typeof c.mintProgressPct === 'number'
        ? c.mintProgressPct
        : maxSupply > 0
          ? Math.min(100, Number(((mintedCount / maxSupply) * 100).toFixed(1)))
          : 0;
  const effectivePriceSui =
    typeof e.effectivePriceSui === 'number' ? e.effectivePriceSui : Number(c.mintPriceSui ?? 0);
  const phases = Array.isArray(e.phases) ? e.phases.slice(0, 10) : [];
  const topTraits = Array.isArray(a.traitDistribution)
    ? a.traitDistribution
        .flatMap((bucket) =>
          bucket.values.slice(0, 2).map((v) => ({
            traitType: bucket.traitType,
            value: v.value,
            rarityPct: v.rarityPct,
          }))
        )
        .sort((x, y) => x.rarityPct - y.rarityPct)
        .slice(0, 6)
    : [];

  const components: A2UIComponentNode[] = [
    {
      id: 'drop-card',
      component: 'iwallet:NftDropCard',
      props: {
        collectionId,
        name: String(c.name || 'NFT Drop'),
        ...(c.symbol ? { symbol: String(c.symbol) } : {}),
        ...(c.description ? { description: String(c.description).slice(0, 240) } : {}),
        ...(c.image_url || c.imageUrl ? { imageUrl: String(c.image_url || c.imageUrl) } : {}),
        ...(c.creatorHandle ? { creatorHandle: String(c.creatorHandle) } : {}),
        ...(c.website ? { website: String(c.website) } : {}),
        ...(c.collectionSuiscanUrl ? { collectionSuiscanUrl: String(c.collectionSuiscanUrl) } : {}),
        templateKind: String(c.templateKind || c.template_kind || 'collectible_pfp'),
        mintAccess: c.mintAccess || 'community',
        metadataMode: c.metadataMode || 'minter_customizable',
        mintedCount,
        maxSupply,
        ...(c.remainingSupply !== undefined ? { remainingSupply: c.remainingSupply } : {}),
        mintProgressPct,
        soldOut: Boolean(c.soldOut),
        royaltyPct: Number(c.royaltyPct ?? 0),
        effectivePriceSui,
        ...(typeof input.suiPriceUsd === 'number' && input.suiPriceUsd > 0
          ? { suiPriceUsd: input.suiPriceUsd }
          : {}),
        floorPriceSui: a.floorPriceSui ?? null,
        floorPriceUsd: a.floorPriceUsd ?? null,
        listedCount: Number(a.listedCount ?? 0),
        listedPct: Number(a.listedPct ?? 0),
        uniqueHolders: Number(a.uniqueHolders ?? 0),
        totalVolumeSui: Number(a.totalVolumeSui ?? 0),
        salesCount: Number(a.salesCount ?? 0),
        unrevealedCount: Number(a.unrevealedCount ?? c.unrevealedCount ?? 0),
        ...(c.blindReveal ? { blindReveal: c.blindReveal } : {}),
        isCreator: Boolean(e.isCreator),
        allowed: Boolean(e.allowed),
        canMintWithCode: Boolean(e.canMintWithCode),
        needsInviteCode: Boolean(e.needsInviteCode),
        reasons: Array.isArray(e.reasons) ? e.reasons.slice(0, 4) : [],
        alreadyMintedByUser: Number(e.alreadyMintedByUser ?? 0),
        ...(e.activePhase ? { activePhase: e.activePhase } : {}),
        phases,
        ...(e.nextPhaseStartsAtMs ? { nextPhaseStartsAtMs: e.nextPhaseStartsAtMs } : {}),
        ...(e.nextPhaseName ? { nextPhaseName: e.nextPhaseName } : {}),
        requirements: c.mintPolicy?.requirements || [],
        ...(c.mintPolicy?.policySummary ? { policySummary: c.mintPolicy.policySummary } : {}),
        ...(topTraits.length > 0 ? { topTraits } : {}),
      },
    },
  ];

  const statusLine = c.soldOut
    ? 'Sold out — check listed items on the secondary market.'
    : e.isCreator
      ? 'Creator controls active — instant mint or reveal mystery editions below.'
      : e.allowed
        ? e.activePhase
          ? `Eligible in ${e.activePhase.name} (${effectivePriceSui > 0 ? `${effectivePriceSui} SUI` : 'Free'}) — mint in 1 click below.`
          : `You're eligible (${effectivePriceSui > 0 ? `${effectivePriceSui} SUI` : 'Free'}) — mint in 1 click below.`
        : e.canMintWithCode
          ? 'Enter the invite / claim code below to unlock instant mint.'
          : e.nextPhaseName
            ? `Next phase "${e.nextPhaseName}" countdown active below.`
            : 'Inspect live phases, floor stats, and eligibility below.';

  return {
    version: A2UI_PROTOCOL_VERSION,
    kind: 'a2ui_surface',
    surfaceId,
    catalogId: A2UI_CATALOG_ID,
    title: `${String(c.name || 'NFT Drop')} — Launchpad Drop`,
    subtitle: statusLine,
    presentation: 'inline',
    deterministic: true,
    rootId: 'drop-card',
    components,
    dataModel: {
      collectionId,
      quantity: 1,
      inviteCode: '',
    },
  };
}

export interface A2UITradePlanCardInput {
  asset: string;
  horizon: string;
  spotPriceUsd: number;
  directionalBias: string;
  confidenceScore: number;
  newsSentiment?: {
    sentimentScore: number;
    sentimentLabel: string;
    shockFlag: boolean;
    shockReason?: string | null;
    dominantEventType: string;
    credibilityScore: number;
    scoringEngine: string;
    summary: string;
    headlines?: Array<{
      title: string;
      source: string;
      url?: string;
      polarity: number;
      eventType: string;
      impact: string;
    }>;
  } | null;
  mlSignal?: {
    modelEngine: string;
    regime: string;
    predictedPctP15: number;
    predictedPctP50: number;
    predictedPctP85: number;
    analogs: {
      sampleCount: number;
      winRatePct: number;
      medianForward24hPct: number;
      avgMaxDrawdown24hPct: number;
      analogBias: string;
    };
    backtestSummary: {
      totalOosSamples: number;
      horizon24h: {
        empiricalBandCoveragePct: number;
        highConvictionWinRatePct: number;
      };
      regimeAccuracyPct: number;
    };
  } | null;
  noviceTradePlan: {
    verdict: string;
    verdictTitle: string;
    verdictReason: string;
    capitalProtected: boolean;
    asset: string;
    regime: string;
    confidenceScore: number;
    dailyGoal: {
      targetUsd: number;
      maxDailyLossUsd: number;
      tradesToday: number;
      maxTradesPerDay: number;
      equityUsd: number;
      equitySource: string;
      requiredDailyPctForTarget: number;
      realismStatus: string;
      realismNote: string;
    };
    sizing: {
      suggestedPositionUsd: number;
      suggestedAssetQty: number;
      fundingAsset: string;
      fundingAmount: number;
      entryPriceUsd: number;
      pullbackEntryUsd: number;
      takeProfitUsd: number;
      stopLossUsd: number;
      grossRewardPct: number;
      netRewardPct: number;
      riskPct: number;
      estimatedRoundTripFeePct: number;
      netRiskRewardRatio: number;
      expectedNetProfitUsd: number;
      maxLossAtStopUsd: number;
    };
    checks: Array<{
      id: string;
      label: string;
      passed: boolean;
      detail: string;
    }>;
    execution: {
      canExecuteSwapNow: boolean;
      canPlacePullbackLimit: boolean;
      swapArgs?: { fromAsset: string; toAsset: string; amount: number };
      limitOrderArgs?: { pool: string; side: 'buy'; price: number; quantity: number };
    };
    beginnerGuidance: string;
    disclaimer: string;
  };
}

/**
 * Deterministic inline A2UI v1.0 Guarded Trade Plan Card (`iwallet:TradePlanCard`).
 * Combines News/Catalyst Sentiment + Walk-Forward GBDT Regime/Quantiles + Novice Risk Guard
 * with 1-click guarded swap / DeepBook pullback limit execution (strictly locked on NO_TRADE).
 */
export function buildTradePlanA2UISurface(input: A2UITradePlanCardInput): A2UISurfaceEnvelope {
  const surfaceId = `a2ui-trade-plan-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const plan = input.noviceTradePlan;

  const components: A2UIComponentNode[] = [
    {
      id: 'trade-plan',
      component: 'iwallet:TradePlanCard',
      props: {
        asset: input.asset,
        horizon: input.horizon,
        spotPriceUsd: input.spotPriceUsd,
        directionalBias: input.directionalBias,
        confidenceScore: input.confidenceScore,
        ...(input.newsSentiment
          ? {
              newsSentiment: {
                sentimentScore: input.newsSentiment.sentimentScore,
                sentimentLabel: input.newsSentiment.sentimentLabel,
                shockFlag: input.newsSentiment.shockFlag,
                shockReason: input.newsSentiment.shockReason ?? null,
                dominantEventType: input.newsSentiment.dominantEventType,
                credibilityScore: input.newsSentiment.credibilityScore,
                scoringEngine: input.newsSentiment.scoringEngine,
                summary: input.newsSentiment.summary,
                headlines: (input.newsSentiment.headlines || []).slice(0, 3),
              },
            }
          : {}),
        ...(input.mlSignal
          ? {
              mlSignal: {
                modelEngine: input.mlSignal.modelEngine,
                regime: input.mlSignal.regime,
                predictedPctP15: input.mlSignal.predictedPctP15,
                predictedPctP50: input.mlSignal.predictedPctP50,
                predictedPctP85: input.mlSignal.predictedPctP85,
                analogs: input.mlSignal.analogs,
                backtestSummary: input.mlSignal.backtestSummary,
              },
            }
          : {}),
        plan,
      },
    },
  ];

  return {
    version: A2UI_PROTOCOL_VERSION,
    kind: 'a2ui_surface',
    surfaceId,
    catalogId: A2UI_CATALOG_ID,
    title: `${input.asset} Guarded Trade Plan · ${plan.verdictTitle}`,
    subtitle: plan.verdictReason,
    presentation: 'inline',
    deterministic: true,
    rootId: 'trade-plan',
    components,
    dataModel: {
      asset: input.asset,
      verdict: plan.verdict,
      ...(plan.execution.swapArgs ? { swapAmount: plan.execution.swapArgs.amount } : {}),
    },
  };
}

/**
 * Deterministic inline A2UI v1.0 Autopilot Stake-Monitor-Yield Cockpit (`iwallet:AutopilotCockpit`).
 * Renders interactive stake configuration (Proposal mode) or live monitoring telemetry (Active/Paused/Recalled):
 * Safe Harbor liquidity yield accrual, CIO regime split, positive micro-margin watchlist scan,
 * open/closed positions with profit-lock stops, and 1-click sovereign controls.
 */
export function buildAutopilotCockpitA2UISurface(
  cockpit: AutopilotCockpitSnapshot
): A2UISurfaceEnvelope {
  const surfaceId = `a2ui-autopilot-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const modeLabel =
    cockpit.mode === 'proposal'
      ? `Stake & Earn Proposal ($${cockpit.initialDepositUsd})`
      : cockpit.mode === 'active'
        ? `Active · $${cockpit.currentEquityUsd.toFixed(2)} Equity`
        : cockpit.mode === 'paused_in_yield'
          ? `Paused in Safe Harbor Yield (${cockpit.safeHarbor.apyPct}% APY)`
          : cockpit.mode === 'cooldown_24h'
            ? '24h Drawdown Cooldown · 100% Safe Harbor'
            : 'Session Recalled to Vault';

  const components: A2UIComponentNode[] = [
    {
      id: 'autopilot-cockpit',
      component: 'iwallet:AutopilotCockpit',
      props: {
        cockpit,
      },
    },
  ];

  return {
    version: A2UI_PROTOCOL_VERSION,
    kind: 'a2ui_surface',
    surfaceId,
    catalogId: A2UI_CATALOG_ID,
    title: `iWallet Autopilot · ${modeLabel}`,
    subtitle: cockpit.cioDecision.reasoningSummary,
    presentation: 'inline',
    deterministic: true,
    rootId: 'autopilot-cockpit',
    components,
    dataModel: {
      mode: cockpit.mode,
      sessionId: cockpit.sessionId,
      amountUsd: cockpit.initialDepositUsd,
      dailyTargetUsd: cockpit.dailyTargetUsd,
      riskTier: cockpit.riskTier,
      safeHarborProtocol: cockpit.safeHarbor.protocol,
    },
  };
}

/**
 * Deterministic inline A2UI v1.0 Intelligent Prediction Market Board (`iwallet:PredictionMarketBoard`).
 * Displays quantitatively graded on-chain markets (Polymarket + Sui native) with 6-factor scores,
 * risk/chances breakdown, Half-Kelly sizing, live search/sort, and multi-chain bet routing.
 */
export function buildPredictionMarketBoardA2UISurface(
  board: Record<string, any>
): A2UISurfaceEnvelope {
  const surfaceId = `a2ui-predict-board-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const components: A2UIComponentNode[] = [
    {
      id: 'prediction-board',
      component: 'iwallet:PredictionMarketBoard',
      props: {
        board,
      },
    },
  ];

  return {
    version: A2UI_PROTOCOL_VERSION,
    kind: 'a2ui_surface',
    surfaceId,
    catalogId: A2UI_CATALOG_ID,
    title: String(board.title || 'Intelligent On-Chain Prediction Markets'),
    subtitle: String(
      board.subtitle || 'Quantitatively graded on liquidity, momentum, asymmetry, urgency & risk'
    ),
    presentation: 'inline',
    deterministic: true,
    rootId: 'prediction-board',
    components,
    dataModel: {
      search: String(board.search || ''),
      category: String(board.category || 'all'),
      sortBy: String(board.sortBy || 'grade'),
    },
  };
}

/**
 * Deterministic inline A2UI v1.0 Multi-Chain Perps Desk (`iwallet:PerpsTradeBoard`).
 * Displays live Sui (Bluefin/Aftermath) & Stellar (XLM/USDC) perpetual markets with real-time
 * mark prices, funding rates, trader grades, and an inline RiskGuard liquidation calculator.
 */
export function buildPerpsTradeBoardA2UISurface(
  board: Record<string, any>
): A2UISurfaceEnvelope {
  const surfaceId = `a2ui-perps-board-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const components: A2UIComponentNode[] = [
    {
      id: 'perps-board',
      component: 'iwallet:PerpsTradeBoard',
      props: {
        board,
      },
    },
  ];

  return {
    version: A2UI_PROTOCOL_VERSION,
    kind: 'a2ui_surface',
    surfaceId,
    catalogId: A2UI_CATALOG_ID,
    title: String(board.title || 'Live Sui & Stellar Perps'),
    subtitle: String(
      board.subtitle || 'Sui (Bluefin · Aftermath) & Stellar (XLM · USDC) · RiskGuard 5x protected'
    ),
    presentation: 'inline',
    deterministic: true,
    rootId: 'perps-board',
    components,
    dataModel: {
      chain: String(board.chain || 'all'),
    },
  };
}

export interface A2UIVaultFundingCardInput {
  reason: 'insufficient_balance' | 'deposit_request';
  primaryChain: 'sui' | 'stellar';
  requestedAsset?: string | null;
  requestedAmount?: string | null;
  shortfallNote?: string | null;
  sui?: {
    address: string;
    suinsName?: string | null;
    network: 'mainnet' | 'testnet' | 'devnet';
    networkLabel: string;
  } | null;
  stellar?: {
    vaultAddress?: string | null;
    classicAddress?: string | null;
    network: 'mainnet' | 'testnet';
    networkLabel: string;
  } | null;
}

/**
 * Deterministic inline A2UI v1.0 External Wallet Funding Card (`iwallet:VaultFundingCard`).
 * Surfaces scannable QR codes + copyable vault deposit addresses (Sui & Stellar), live NEAR Intents
 * 1Click external-chain deposits (Base, ETH, SOL, BNB, Polygon, BTC, etc.), and 1-tap ₦ Naira NUBAN
 * funding whenever an internal vault transfer/bridge hits insufficient balance or the user asks to deposit.
 */
export function buildVaultFundingA2UISurface(
  input: A2UIVaultFundingCardInput
): A2UISurfaceEnvelope {
  const surfaceId = `a2ui-vault-funding-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const primaryChain: 'sui' | 'stellar' =
    input.primaryChain === 'stellar' &&
    (input.stellar?.vaultAddress || input.stellar?.classicAddress)
      ? 'stellar'
      : input.sui?.address
        ? 'sui'
        : input.primaryChain;
  const cleanAsset = input.requestedAsset
    ? String(input.requestedAsset).trim().toUpperCase().slice(0, 16)
    : null;
  const cleanAmount = input.requestedAmount
    ? String(input.requestedAmount).trim().slice(0, 24)
    : null;
  const funding = {
    kind: 'vault_funding_card' as const,
    reason: input.reason,
    primaryChain,
    ...(cleanAsset ? { requestedAsset: cleanAsset } : {}),
    ...(cleanAmount ? { requestedAmount: cleanAmount } : {}),
    ...(input.shortfallNote ? { shortfallNote: String(input.shortfallNote).trim().slice(0, 260) } : {}),
    ...(input.sui?.address
      ? {
          sui: {
            address: String(input.sui.address).trim(),
            ...(input.sui.suinsName ? { suinsName: String(input.sui.suinsName).trim() } : {}),
            network: input.sui.network,
            networkLabel: String(input.sui.networkLabel || 'Sui Mainnet').trim(),
          },
        }
      : {}),
    ...(input.stellar?.vaultAddress || input.stellar?.classicAddress
      ? {
          stellar: {
            ...(input.stellar.vaultAddress
              ? { vaultAddress: String(input.stellar.vaultAddress).trim() }
              : {}),
            ...(input.stellar.classicAddress
              ? { classicAddress: String(input.stellar.classicAddress).trim() }
              : {}),
            network: input.stellar.network,
            networkLabel: String(input.stellar.networkLabel || 'Stellar Mainnet').trim(),
          },
        }
      : {}),
  };

  const targetLabel = primaryChain === 'stellar' ? 'Stellar Vault' : 'Sui Vault';
  const title =
    input.reason === 'insufficient_balance'
      ? `Fund Your ${targetLabel} from an External Wallet`
      : `Receive Funds into Your ${targetLabel}`;
  const subtitle =
    cleanAmount && cleanAsset
      ? `Needed: ${cleanAmount} ${cleanAsset} · Scan QR, copy address, or bridge from another chain`
      : 'Scan QR, copy your vault address, bridge from another chain, or deposit with ₦ Naira';

  const components: A2UIComponentNode[] = [
    {
      id: 'vault-funding-card',
      component: 'iwallet:VaultFundingCard',
      props: {
        funding,
      },
    },
  ];

  return {
    version: A2UI_PROTOCOL_VERSION,
    kind: 'a2ui_surface',
    surfaceId,
    catalogId: A2UI_CATALOG_ID,
    title,
    subtitle,
    presentation: 'inline',
    deterministic: true,
    rootId: 'vault-funding-card',
    components,
    dataModel: {
      primaryChain,
      ...(cleanAsset ? { requestedAsset: cleanAsset } : {}),
      ...(cleanAmount ? { requestedAmount: cleanAmount } : {}),
    },
  };
}

export interface DetectedVaultFundingOffer {
  reason: 'insufficient_balance' | 'deposit_request';
  primaryChain: 'sui' | 'stellar';
  requestedAsset: string | null;
  requestedAmount: string | null;
  shortfallNote: string | null;
  suiAddressHint?: string | null;
  suiSuinsHint?: string | null;
}

const VAULT_SHORTFALL_TEXT_RE =
  /\b(?:insufficient\s+(?:funds?|balance|sui|usdc|xlm)|not\s+enough\s+(?:funds?|balance|usdc|sui|xlm)|doesn'?t\s+have\s+enough|does\s+not\s+hold\s+enough|does\s+not\s+have\s+enough|don'?t\s+have\s+enough|do\s+not\s+have\s+enough|currently\s+has\s+0\b|has\s+0\s+[a-z]{2,10}\b|not\s+enough\s+to\s+pull|holds\s+[\d.]+\s+[a-z]{2,10},\s+which\s+is\s+(?:below|less\s+than)|needs\s+~?[\d.]+\s+[a-z]{2,10}\s*\(have\s+[\d.]+)/i;

const ACTIONABLE_FUND_INTENT_RE =
  /\b(?:send|transfer|pay|tip|wire|bridge|swap|convert|buy|bet|stake|fund|deposit|top\s*up|add\s+funds)\b/i;

function normalizeFundingSymbol(raw: unknown): string | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^0x0*2::sui::SUI$/i.test(s)) return 'SUI';
  if (/::usdc::USDC$/i.test(s)) return 'USDC';
  if (/^[A-Za-z0-9$]{2,12}$/.test(s)) return s.replace(/^\$/, '').toUpperCase();
  return null;
}

function normalizeFundingAmount(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(String(raw).replace(/,/g, '').trim());
  if (!Number.isFinite(n) || n <= 0) return null;
  return Number(n.toFixed(6)).toString();
}

function inferPrimaryVaultChain(
  step: ToolExecutionStep | null,
  userInput: string,
  detailText: string
): 'sui' | 'stellar' {
  const args = step?.args || {};
  const destChain = String(args.destinationChain || '').trim().toLowerCase();
  const originChain = String(args.originChain || '').trim().toLowerCase();
  const tool = String(step?.tool || '').toLowerCase();

  if (destChain === 'stellar') return 'stellar';
  if (destChain === 'sui') return 'sui';
  if (tool === 'stellar_prepare_zk_transfer') return 'stellar';
  if (
    /\b(?:to|into|in|fund|deposit(?:\s+into)?)\s+(?:my\s+)?stellar(?:\s+(?:vault|wallet|account))?\b/i.test(
      userInput
    )
  ) {
    return 'stellar';
  }
  if (
    /\b(?:to|into|in|fund|deposit(?:\s+into)?)\s+(?:my\s+)?sui(?:\s+(?:vault|wallet|account))?\b/i.test(
      userInput
    )
  ) {
    return 'sui';
  }
  if (
    /\b(?:bridge|fund)\b[\s\S]{0,60}\bstellar\b/i.test(detailText) &&
    !/\bfrom\s+your\s+stellar\b/i.test(detailText)
  ) {
    return 'stellar';
  }
  if (originChain === 'stellar' && !destChain) return 'stellar';
  if (/\b(?:stellar|xlm|lumens?)\b/i.test(userInput) && !/\b(?:sui\s+vault|to\s+sui|into\s+sui)\b/i.test(userInput)) {
    return 'stellar';
  }
  return 'sui';
}

/**
 * Pure detector inspecting a turn's executed tool steps and final reply to decide whether an
 * inline External Wallet Funding Card (`iwallet:VaultFundingCard`) should be attached.
 *
 * Triggers on:
 * 1. Explicit `request_deposit_to_iwallet` (`status === 'ready_for_deposit'`).
 * 2. Any insufficient-balance / cross-chain vault bridge shortfall failure.
 * 3. Reply-level insufficient-funds fallback on actionable transfer/bridge/swap/fund turns.
 */
export function detectVaultFundingOfferFromSteps(params: {
  steps: ReadonlyArray<ToolExecutionStep>;
  userInput: string;
  reply: string;
  hasPendingOrCompletedExecution: boolean;
  isDirectBalanceQuery?: boolean;
}): DetectedVaultFundingOffer | null {
  const { steps, userInput, reply, hasPendingOrCompletedExecution, isDirectBalanceQuery } = params;

  // 1. Explicit deposit request always gets the interactive QR + copyable address card
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i]!;
    if (step.tool !== 'request_deposit_to_iwallet') continue;
    try {
      const parsed = JSON.parse(step.result);
      if (parsed?.status === 'ready_for_deposit') {
        const primaryChain = inferPrimaryVaultChain(step, userInput, '');
        return {
          reason: 'deposit_request',
          primaryChain,
          requestedAsset: normalizeFundingSymbol(parsed.asset || step.args?.asset) || (primaryChain === 'stellar' ? 'USDC' : 'SUI'),
          requestedAmount: normalizeFundingAmount(parsed.amount ?? step.args?.amount),
          shortfallNote: null,
          suiAddressHint: typeof parsed.identityId === 'string' ? parsed.identityId : null,
          suiSuinsHint: typeof parsed.suinsName === 'string' ? parsed.suinsName : null,
        };
      }
    } catch {
      // ignore non-JSON
    }
  }

  if (hasPendingOrCompletedExecution) return null;

  // 2. Tool-level insufficient balance / vault-to-vault bridge shortfall failure
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i]!;
    const raw = String(step.result || '').trim();
    if (!raw) continue;

    let parsedObj: Record<string, any> | null = null;
    if (raw.startsWith('{') && raw.endsWith('}')) {
      try {
        const p = JSON.parse(raw);
        if (p && typeof p === 'object' && !Array.isArray(p)) {
          parsedObj = p as Record<string, any>;
        }
      } catch {
        // ignore
      }
    }

    const explicitFlag = parsedObj?.insufficientBalance === true;
    if (!explicitFlag && isSuccessfulToolJsonResult(raw)) continue;

    const unwrapped = unwrapUserActionableToolError(step);
    if (
      unwrapped.isInternal ||
      unwrapped.isBudgetExceeded ||
      unwrapped.errorCode === 'GAS_STATION_UNAVAILABLE' ||
      unwrapped.errorCode === 'EXCEEDS_POLICY_BUDGET' ||
      unwrapped.errorCode === 'POLICY_EXPIRED'
    ) {
      continue;
    }

    const diagnosticText = String(unwrapped.reply || parsedObj?.message || parsedObj?.error || raw);
    const isInsufficient =
      explicitFlag ||
      unwrapped.errorCode === 'INSUFFICIENT_IWALLET_BALANCE' ||
      VAULT_SHORTFALL_TEXT_RE.test(diagnosticText);

    if (!isInsufficient) continue;

    const primaryChain = inferPrimaryVaultChain(step, userInput, diagnosticText);
    const args = step.args || {};
    const destChain = String(args.destinationChain || '').trim().toLowerCase();
    const assetCandidate =
      (destChain === primaryChain ? args.destinationAsset : null) ||
      args.asset ||
      args.destinationAsset ||
      args.fromAsset ||
      args.originAsset ||
      args.sourceAsset ||
      args.fundingAsset ||
      args.token;
    let requestedAsset = normalizeFundingSymbol(assetCandidate);
    let requestedAmount = normalizeFundingAmount(
      args.amount ?? args.amountCrypto ?? args.amountUsd ?? args.fundingAmountSui
    );

    if (!requestedAsset || !requestedAmount) {
      const m =
        diagnosticText.match(/(?:needs?\s+~?|pull\s+|below\s+(?:the\s+)?|less\s+than\s+|bridge\s+|fund\s+)([\d.]+)\s+([A-Z]{2,10})\b/i) ||
        userInput.match(/\b([\d.]+)\s+(usdc|usdt|sui|xlm|sol|eth|btc|deep|wal|lofi)\b/i);
      if (m) {
        if (!requestedAmount) requestedAmount = normalizeFundingAmount(m[1]);
        if (!requestedAsset) requestedAsset = normalizeFundingSymbol(m[2]);
      }
    }

    return {
      reason: 'insufficient_balance',
      primaryChain,
      requestedAsset: requestedAsset || (primaryChain === 'stellar' ? 'USDC' : 'SUI'),
      requestedAmount,
      shortfallNote:
        unwrapped.reply && unwrapped.reply.length <= 260
          ? unwrapped.reply
          : diagnosticText.slice(0, 260),
    };
  }

  // 3. Reply-level fallback when the model inspected balances and reported insufficient funds directly
  if (
    !isDirectBalanceQuery &&
    ACTIONABLE_FUND_INTENT_RE.test(userInput) &&
    VAULT_SHORTFALL_TEXT_RE.test(reply) &&
    !/\b(?:spending\s+(?:limit|cap|budget)|policy\s+expired)\b/i.test(reply)
  ) {
    const primaryChain = inferPrimaryVaultChain(null, userInput, reply);
    const m =
      userInput.match(/\b([\d.]+)\s+(usdc|usdt|sui|xlm|sol|eth|btc|deep|wal|lofi)\b/i) ||
      reply.match(/(?:need(?:s)?\s+(?:about\s+|~)?|required?\s+)([\d.]+)\s+(usdc|usdt|sui|xlm|sol|eth|btc|deep|wal|lofi)\b/i);
    return {
      reason: 'insufficient_balance',
      primaryChain,
      requestedAsset: m ? normalizeFundingSymbol(m[2]) : primaryChain === 'stellar' ? 'USDC' : 'SUI',
      requestedAmount: m ? normalizeFundingAmount(m[1]) : null,
      shortfallNote: reply.slice(0, 260),
    };
  }

  return null;
}
