import { z } from 'zod';
import { nftKioskServiceSingleton } from '../../nft/nft-kiosk.service.js';
import { NFT_METADATA_MODES, NFT_MINT_ACCESS_MODES } from '../../nft/nft-mint-policy.js';
import { NFT_TEMPLATE_KINDS } from '../../nft/nft-template-registry.js';
import {
  asStructuredError,
  asStructuredOk,
  withMcpIdempotency,
} from './envelope.js';
import { defineTool, type McpToolDefinition } from './types.js';

const DICEBEAR_CATEGORY_IDS = [
  'recommended',
  'animated',
  'characters',
  'bots_voxel_pixel',
  'animals_mascots',
  'sketch_faces',
  'scenes_worlds',
  'abstract_motion',
  'badges_symbols',
] as const;

const attributeEntrySchema = z.object({
  key: z.string().describe('Trait name (e.g., "rarity", "power", "background")'),
  value: z.string().describe('Trait value (e.g., "Mythic", "120", "Neon Tokyo")'),
});

const customFieldSpecSchema = z.object({
  name: z.string().describe('Snake_case Move struct field name (e.g., "seat_row", "weight_grams")'),
  type: z.enum(['string', 'u64', 'bool', 'address']).default('string').describe('Move field type'),
  label: z.string().optional().describe('Human-readable Display V2 label'),
  defaultValue: z.union([z.string(), z.number(), z.boolean()]).optional().describe('Default field value on mint'),
  mutable: z.boolean().default(true).describe('Whether this field can be updated after mint'),
  includeInDisplay: z.boolean().default(true).describe('Whether to expose this field in Sui Display V2'),
});

const editionManifestEntrySchema = z.object({
  edition: z.number().int().min(1).optional().describe('Optional explicit edition number'),
  name: z.string().min(1).describe('Official edition name (e.g., "Lagos Cyber #1")'),
  description: z.string().optional().describe('Official edition description'),
  imageUrl: z.string().min(1).describe('Official edition artwork URL'),
  tier: z.string().optional().describe('Official rarity tier (e.g., "Legendary", "Rare", "Common")'),
  attributes: z.record(z.string(), z.string()).optional().describe('Official edition trait map'),
});

const blindRevealSchema = z.object({
  enabled: z.boolean().describe('Enable Mystery / Blind Reveal placeholder artwork until creator runs reveal_nft_collection'),
  placeholderImageUrl: z.string().optional().describe('Optional mystery placeholder image URL'),
  placeholderName: z.string().optional().describe('Optional placeholder prefix (e.g., "Unrevealed Lagos Cyber")'),
  placeholderDescription: z.string().optional().describe('Optional placeholder description'),
});

const mintPhaseSchema = z.object({
  id: z.string().optional().describe('Optional phase slug ID (auto-generated from name if omitted)'),
  name: z.string().min(1).describe('Phase display name (e.g., "OG Allowlist", "Holder WL", "Public")'),
  accessMode: z
    .enum(['community', 'policy_gated'])
    .optional()
    .describe('Phase access: policy_gated (when rules set) or community (open)'),
  priceSui: z.number().min(0).default(0).describe('Mint price in SUI during this phase (0 = free)'),
  maxPerWallet: z.number().int().min(0).optional().describe('Per-wallet limit for this phase'),
  phaseSupplyCap: z.number().int().min(1).optional().describe('Max total editions mintable in this phase'),
  startAtMs: z.union([z.number(), z.string()]).optional().describe('Phase start time (epoch ms or ISO string)'),
  endAtMs: z.union([z.number(), z.string()]).optional().describe('Phase end time (epoch ms or ISO string)'),
  allowlist: z.union([z.array(z.string()), z.string()]).optional().describe('Phase allowlist (@handle, .iwallet.sui, 0x address, or email)'),
  inviteCode: z.string().optional().describe('Phase secret invite/claim code (hashed on save)'),
  requiredCollectionRef: z.string().optional().describe('Required NFT collection name, symbol, 0x ID, or Move type for this phase'),
  requiredNftMinCount: z.number().int().min(1).max(1000).optional(),
  minSuiBalance: z.number().min(0).optional(),
  requireSuiNsHandle: z.boolean().optional(),
  policySummary: z.string().optional(),
});

const mintPolicySchema = z.object({
  accessMode: z
    .enum(NFT_MINT_ACCESS_MODES)
    .optional()
    .describe('community (open public mint), private (creator-only), or policy_gated (authorization rules required)'),
  allowlist: z
    .union([z.array(z.string()), z.string()])
    .optional()
    .describe('Approved minters (@handle, name.iwallet.sui, 0x address/identityId, or email)'),
  inviteCode: z
    .string()
    .optional()
    .describe('Secret invite / claim code required to mint (stored hashed, never leaked publicly)'),
  clearInviteCode: z.boolean().optional().describe('Set true on update to clear an existing invite code'),
  requiredCollectionRef: z
    .string()
    .optional()
    .describe('NFT collection name, symbol, 0x ID, or Move StructType the minter must already hold'),
  requiredNftMinCount: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .optional()
    .describe('Minimum number of active NFTs required from requiredCollectionRef (default 1)'),
  minSuiBalance: z
    .number()
    .min(0)
    .optional()
    .describe('Minimum SUI balance required in the minter iWallet vault'),
  requireSuiNsHandle: z
    .boolean()
    .optional()
    .describe('Require a verified on-chain .iwallet.sui identity handle'),
  maxPerWallet: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Maximum editions each non-creator wallet may mint (0 = unlimited)'),
  mintStartAtMs: z
    .union([z.number(), z.string()])
    .optional()
    .describe('Optional mint window start time (epoch ms or ISO date string)'),
  mintEndAtMs: z
    .union([z.number(), z.string()])
    .optional()
    .describe('Optional mint window end time (epoch ms or ISO date string)'),
  policySummary: z
    .string()
    .optional()
    .describe('Human-readable policy description shown on the Launchpad'),
  mintPhases: z
    .array(mintPhaseSchema)
    .max(10)
    .optional()
    .describe('Ordered TradePort-style mint stages (e.g., OG Allowlist -> Holder WL -> Public); auto-selects cheapest eligible live phase'),
  metadataMode: z
    .enum(NFT_METADATA_MODES)
    .optional()
    .describe('official_locked (creator-locked official drop artwork/traits; prevents spoofing) or minter_customizable (creative community mint)'),
  editionPool: z
    .array(editionManifestEntrySchema)
    .max(2000)
    .optional()
    .describe('Curated 1-of-1 official edition manifest pool (zero duplicates)'),
  randomizeEditions: z
    .boolean()
    .optional()
    .describe('Randomize unused edition picks from editionPool'),
  blindReveal: blindRevealSchema
    .optional()
    .describe('Mystery / Blind Reveal placeholder config (revealed on-chain via reveal_nft_collection)'),
});

const SERVER = 'wallet-kiosk-launch' as const;

export const NFT_KIOSK_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'list_nft_templates',
    title: 'List Generic Move 2024 NFT Contract Templates',
    agent: 'nft',
    mcpServer: SERVER,
    risk: 'R',
    readOnly: true,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      'Lists all 6 built-in generic Sui Move 2024 NFT contract templates (collectible_pfp, event_ticket, membership_pass, gaming_asset, soulbound_badge, custom), their typed fields, lifecycle actions, events, and live Sui CLI compiler status.',
    schema: {},
    handler: async () => {
      const startedAtMs = Date.now();
      try {
        const result = await nftKioskServiceSingleton.listTemplates();
        return asStructuredOk({ server: SERVER, tool: 'list_nft_templates', startedAtMs }, result);
      } catch (error) {
        return asStructuredError({ server: SERVER, tool: 'list_nft_templates', startedAtMs }, 'Error listing NFT templates', error);
      }
    },
  }),

  defineTool({
    name: 'browse_nft_art_styles',
    title: 'Browse DiceBear v11.x NFT Art Categories, 69 Styles & Custom Upload Studio',
    agent: 'nft',
    mcpServer: SERVER,
    risk: 'R',
    readOnly: true,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      'Opens the interactive agentic DiceBear v11.x NFT Artwork Studio showing all 7 curated categories (Characters & PFPs, Bots/Voxel 3D & Pixel, Animals & Mascots, Faces/Eyes & Sketch, Worlds/Cosmic & Scenes, Abstract/Glass & Patterns, Badges/Glyphs & Monograms) containing all 69 official DiceBear styles (including 22 live-animated SVG styles such as voxel-bot, voxel-art, gaze-3d, planets, constellation, cats, dogs, blobs, glass, waves) with template-matched Agent Picks, deterministic edition previews, AND a custom user NFT image / collection uploader. Call this whenever the user asks about NFT images/styles/DiceBear or wants to launch/mint an NFT without having picked artwork yet.',
    schema: {
      templateKind: z
        .enum(NFT_TEMPLATE_KINDS)
        .default('collectible_pfp')
        .describe('Contract template archetype to curate recommended DiceBear styles for'),
      categoryId: z
        .enum(DICEBEAR_CATEGORY_IDS)
        .optional()
        .describe('Optional initial category tab to focus (recommended, animated, characters, bots_voxel_pixel, animals_mascots, sketch_faces, scenes_worlds, abstract_motion, badges_symbols)'),
      style: z.string().optional().describe('Optional DiceBear v11.x style slug to pre-select (e.g., "voxel-bot", "gaze-3d", "glass", "planets", "cats", "adventurer")'),
      collectionName: z.string().optional().describe('Optional collection/event name to personalize live preview seeds'),
      projectUrl: z.string().optional().describe('Optional company, startup, DAO, or project website URL to pre-fill in the studio'),
      intent: z.enum(['launch', 'mint']).optional().describe('Whether the user is launching a new collection or minting an NFT'),
      seedPrefix: z.string().optional().describe('Optional seed prefix for deterministic per-edition previews'),
      quantity: z.number().int().min(1).max(10).default(4).describe('Default edition preview count (1-10)'),
      mode: z
        .enum(['dicebear', 'upload'])
        .default('dicebear')
        .describe('Open in "dicebear" generative gallery mode or "upload" custom collection mode'),
      format: z.enum(['svg', 'png']).default('svg').describe('DiceBear output format (svg default or png)'),
      animated: z.boolean().default(true).describe('Enable built-in DiceBear 11.x CSS SVG animations on the 22 animated styles'),
      paletteId: z.string().optional().describe('Optional backdrop gradient preset ID'),
    },
    handler: async (args) => {
      const startedAtMs = Date.now();
      try {
        const result = nftKioskServiceSingleton.browseArtStyles(args);
        return asStructuredOk({ server: SERVER, tool: 'browse_nft_art_styles', startedAtMs }, result);
      } catch (error) {
        return asStructuredError({ server: SERVER, tool: 'browse_nft_art_styles', startedAtMs }, 'Error loading DiceBear NFT art styles', error);
      }
    },
  }),

  defineTool({
    name: 'preview_nft_contract',
    title: 'Preview & Dry-Run Compile Generic Move 2024 NFT Contract',
    agent: 'nft',
    mcpServer: SERVER,
    risk: 'R',
    readOnly: true,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      'Renders a bespoke Sui Move 2024 NFT package from a generic template + custom schema (with Sui 1.85 Display V2 and per-type TransferPolicy rules) and optionally dry-run compiles it with `sui move build` before publishing on-chain.',
    schema: {
      name: z.string().min(1).describe('Collection / event display name (e.g., "Lagos Tech Fest 2026")'),
      symbol: z.string().optional().describe('Short uppercase symbol (e.g., "LTF26")'),
      templateKind: z
        .enum(NFT_TEMPLATE_KINDS)
        .default('collectible_pfp')
        .describe('Template archetype: collectible_pfp, event_ticket, membership_pass, gaming_asset, soulbound_badge, or custom'),
      moduleName: z.string().optional().describe('Optional snake_case Move module name'),
      structName: z.string().optional().describe('Optional PascalCase Move NFT struct name'),
      transferable: z.boolean().optional().describe('Set false for soulbound non-transferable NFTs'),
      customFields: z.array(customFieldSpecSchema).optional().describe('Up to 16 typed custom Move struct fields'),
      customEvents: z.array(z.string()).optional().describe('Optional custom domain event names'),
      templateConfig: z.record(z.string(), z.any()).optional().describe('Archetype defaults (e.g. event_name, venue, event_date_ms, seat_section)'),
      compile: z.boolean().default(true).describe('When true, dry-run compiles Move 2024 bytecode and caches it for instant launch'),
    },
    handler: async (args) => {
      const startedAtMs = Date.now();
      try {
        const result = await nftKioskServiceSingleton.previewContract(args);
        return asStructuredOk({ server: SERVER, tool: 'preview_nft_contract', startedAtMs }, result);
      } catch (error) {
        return asStructuredError({ server: SERVER, tool: 'preview_nft_contract', startedAtMs }, 'Error previewing NFT contract', error);
      }
    },
  }),

  defineTool({
    name: 'launch_nft_collection',
    title: 'Launch Generic Move 2024 NFT Contract & Collection',
    agent: 'nft',
    mcpServer: SERVER,
    risk: 'C',
    timeoutMs: 180_000,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      'Compiles & publishes a bespoke Sui Move 2024 NFT package from a generic template (collectible_pfp, event_ticket, membership_pass, gaming_asset, soulbound_badge, or custom schema) with Sui Display V2 + dedicated TransferPolicy<T> royalty & Kiosk lock rules (or uses shared_fast fallback), and ensures the creator has a personal Sui Kiosk.',
    schema: {
      name: z.string().min(1).describe('Collection / event display name (e.g., "Lagos Tech Fest VIP")'),
      symbol: z.string().optional().describe('Short uppercase symbol (e.g., "LTFVIP")'),
      description: z.string().optional().describe('Collection or event description'),
      url: z.string().optional().describe('Optional explicit artwork image URL (stored on-chain as url: sui::url::Url)'),
      imageUrl: z.string().optional().describe('Deprecated alias for url'),
      projectUrl: z.string().optional().describe('Optional collection website / project URL (defaults to https://iwalletfi.vercel.app/)'),
      website: z.string().optional().describe('Optional NFT website URL alias (defaults to https://iwalletfi.vercel.app/)'),
      dicebearStyle: z.string().optional().describe('DiceBear v11.x style slug (any of 69 styles, e.g., "voxel-bot", "gaze-3d", "glass", "planets", "cats", "adventurer") for deterministic artwork'),
      dicebearSeedPrefix: z.string().optional().describe('Seed prefix for deterministic per-edition DiceBear artwork (e.g., "lagos-tech-fest")'),
      dicebearBackground: z.string().optional().describe('DiceBear backgroundColor hex list without # (e.g., "1b1035,0f172a" or "transparent")'),
      dicebearPaletteId: z.string().optional().describe('Named gradient palette preset (obsidian_violet, sui_cyan, solar_amber, emerald_matrix, nebula_rose, clean_pastel, transparent)'),
      dicebearFormat: z.enum(['svg', 'png']).optional().describe('DiceBear artwork format (svg default or png)'),
      dicebearAnimated: z.boolean().optional().describe('Enable DiceBear 11.x CSS SVG animation (default true for the 22 animated styles when format=svg)'),
      expressionPreset: z
        .enum(['wink_smile', 'blink_chill', 'talk_sing', 'surprised_laugh', 'love_struck', 'cool_vibe', 'mood_swing', 'none'])
        .optional()
        .describe('Animate static DiceBear face avatars (e.g. avataaars, adventurer, lorelei, fun-emoji, open-peeps, bottts, toon-head, dylan, pixel-art) by cycling real facial expressions into a single animated SVG (or none to disable)'),
      expressionMotion: z
        .enum(['groove', 'nod', 'bounce', 'still'])
        .optional()
        .describe('Head motion layer combined with facial expression frames (groove, nod, bounce, or still)'),
      expressionSpeed: z
        .number()
        .min(0.4)
        .max(2.5)
        .optional()
        .describe('Expression animation playback speed multiplier (0.4x to 2.5x, default 1.0)'),
      expressionCustomFrames: z
        .array(z.record(z.string(), z.string()))
        .min(2)
        .max(6)
        .optional()
        .describe('Optional custom DiceBear 11.x expression frames (e.g. [{ eyesVariant: "default", mouthVariant: "smile" }, { eyesVariant: "wink", mouthVariant: "twinkle" }])'),
      customImageUrls: z.array(z.string()).optional().describe('Optional array of user-uploaded HTTPS image URLs for custom collection artwork'),
      templateKind: z
        .enum(NFT_TEMPLATE_KINDS)
        .default('collectible_pfp')
        .describe('NFT contract archetype: collectible_pfp, event_ticket, membership_pass, gaming_asset, soulbound_badge, or custom'),
      deploymentMode: z
        .enum(['dedicated_contract', 'shared_fast'])
        .optional()
        .describe('dedicated_contract (default: compiles unique Move package 0xPKG::mod::Struct) or shared_fast (uses shared nft-protocol)'),
      moduleName: z.string().optional().describe('Optional custom snake_case Move module name'),
      structName: z.string().optional().describe('Optional custom PascalCase Move NFT struct name'),
      transferable: z.boolean().optional().describe('Set false to create a non-transferable soulbound contract'),
      customFields: z.array(customFieldSpecSchema).optional().describe('Optional custom typed Move fields for custom/extended contracts'),
      customEvents: z.array(z.string()).optional().describe('Optional custom domain event tags'),
      templateConfig: z.record(z.string(), z.any()).optional().describe('Template defaults (e.g., event_name, venue, event_date_ms, max_resale_mist)'),
      maxSupply: z.number().int().min(0).default(0).describe('Max NFT editions (0 = open edition / unlimited)'),
      mintPriceSui: z.number().min(0).default(0).describe('Public mint price in SUI (0 = free; creator mints are always free)'),
      royaltyPct: z.number().min(0).max(25).default(5).describe('Creator royalty percentage enforced on Kiosk secondary sales (0-25%)'),
      lockInKioskDefault: z.boolean().default(false).describe('When true, newly minted & purchased NFTs are locked inside Sui Kiosks via Mysten canonical kiosk_lock_rule (default false = non-custodial IIdentityV2 iWallet vault)'),
      mutableMetadata: z.boolean().default(true).describe('When true, metadata/traits/accessories can be mutated until frozen'),
      mintAccess: z
        .enum(NFT_MINT_ACCESS_MODES)
        .optional()
        .describe(
          'Collection mint access policy: "community" (open public mint — default for collectible_pfp, event_ticket, gaming_asset), "private" (creator-only issuance — default for membership_pass, soulbound_badge, custom), or "policy_gated" (authorization rules required before non-creators can mint).'
        ),
      mintPaused: z.boolean().optional().describe('Optional initial pause state for community minting'),
      mintPolicy: mintPolicySchema.optional().describe('Structured authorization & rate-limit mint policy'),
      allowlist: z
        .union([z.array(z.string()), z.string()])
        .optional()
        .describe('Shorthand allowlist of approved minters (@handle, .iwallet.sui, 0x address, or email); auto-enables policy_gated mode'),
      inviteCode: z
        .string()
        .optional()
        .describe('Shorthand secret invite/claim code required to mint; auto-enables policy_gated mode'),
      requiredCollectionRef: z
        .string()
        .optional()
        .describe('Shorthand holder-gate collection name, symbol, 0x ID, or Move type required to mint; auto-enables policy_gated mode'),
      requiredNftMinCount: z.number().int().min(1).max(1000).optional().describe('Minimum NFTs required from requiredCollectionRef'),
      minSuiBalance: z.number().min(0).optional().describe('Minimum vault SUI balance required to mint'),
      requireSuiNsHandle: z.boolean().optional().describe('Require verified on-chain .iwallet.sui handle to mint'),
      maxPerWallet: z.number().int().min(0).optional().describe('Maximum mints per non-creator wallet (0 = unlimited)'),
      mintStartAtMs: z.union([z.number(), z.string()]).optional().describe('Mint window open time (epoch ms or ISO string)'),
      mintEndAtMs: z.union([z.number(), z.string()]).optional().describe('Mint window close time (epoch ms or ISO string)'),
      policySummary: z.string().optional().describe('Human-readable summary of authorization policy requirements'),
      mintPhases: z
        .array(mintPhaseSchema)
        .max(10)
        .optional()
        .describe('Ordered multi-phase mint schedule (OG Allowlist -> Holder WL -> Public); auto-selects cheapest eligible live phase'),
      metadataMode: z
        .enum(NFT_METADATA_MODES)
        .optional()
        .describe('official_locked (TradePort-style official drop artwork/traits locked by creator) or minter_customizable'),
      editionPool: z
        .array(editionManifestEntrySchema)
        .max(2000)
        .optional()
        .describe('Optional curated 1-of-1 edition manifest pool'),
      randomizeEditions: z.boolean().optional().describe('Randomly draw unused 1-of-1 editions from editionPool'),
      blindReveal: blindRevealSchema
        .optional()
        .describe('Mystery / Blind Reveal config — minters receive mystery placeholder until creator calls reveal_nft_collection'),
      autoMintGenesis: z.boolean().optional().describe('Auto-mint Genesis Edition #1 on launch (default true for dedicated contracts so Suiscan immediately indexes the collection on /nfts/collections and /nfts/new-nfts)'),
      idempotencyKey: z.string().optional().describe('Optional idempotency key preventing duplicate deploys on retry'),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const { payload, replayed } = await withMcpIdempotency({
          user,
          toolName: 'launch_nft_collection',
          idempotencyKey: args.idempotencyKey,
          execute: () => nftKioskServiceSingleton.launchCollection(user, args),
        });
        return asStructuredOk(
          { server: SERVER, tool: 'launch_nft_collection', startedAtMs, idempotentReplay: replayed },
          payload
        );
      } catch (error) {
        return asStructuredError({ server: SERVER, tool: 'launch_nft_collection', startedAtMs }, 'Error launching NFT collection', error);
      }
    },
  }),

  defineTool({
    name: 'mint_nft',
    title: 'Mint NFTs from Any Collection Contract',
    agent: 'nft',
    mcpServer: SERVER,
    risk: 'C',
    timeoutMs: 120_000,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      'Mints 1 to 10 customized on-chain NFTs from a collection contract according to its mint policy: creator can always mint/issue from their own collection; other platform users can mint from open community collections OR from policy_gated authorization collections when they satisfy every configured policy rule (allowlist, inviteCode, required NFT holder gate, min SUI balance, verified .iwallet.sui handle, per-wallet limit, mint window); private collections are strictly creator-only.',
    schema: {
      collectionRef: z.string().optional().describe('Collection name, symbol, or 0x object ID'),
      name: z.string().optional().describe('NFT display name'),
      description: z.string().optional().describe('NFT description'),
      inviteCode: z
        .string()
        .optional()
        .describe('Invite or claim code when minting from a code-gated authorization collection'),
      phaseId: z
        .string()
        .optional()
        .describe('Optional explicit mint phase ID for multi-phase drops (defaults to cheapest eligible live phase)'),
      url: z.string().optional().describe('Optional explicit single artwork image URL (stored on-chain as url: sui::url::Url)'),
      imageUrl: z.string().optional().describe('Deprecated alias for url'),
      dicebearStyle: z.string().optional().describe('DiceBear v11.x style slug (any of 69 styles); generates unique deterministic artwork for each minted edition (#1, #2, ...)'),
      dicebearSeedPrefix: z.string().optional().describe('Seed prefix for unique per-edition DiceBear artwork'),
      dicebearEditionSeeds: z
        .array(z.string())
        .max(10)
        .optional()
        .describe('Exact user-selected DiceBear avatar seed per minted unit NFT (index 0 -> Unit #1, index 1 -> Unit #2, etc.)'),
      dicebearBackground: z.string().optional().describe('DiceBear backgroundColor hex list (e.g. "0c4a6e,0f172a")'),
      dicebearPaletteId: z.string().optional().describe('Named backdrop gradient palette preset'),
      dicebearFormat: z.enum(['svg', 'png']).optional().describe('DiceBear artwork format (svg default or png)'),
      dicebearAnimated: z.boolean().optional().describe('Enable DiceBear 11.x built-in SVG animation on animated styles (default true)'),
      expressionPreset: z
        .enum(['wink_smile', 'blink_chill', 'talk_sing', 'surprised_laugh', 'love_struck', 'cool_vibe', 'mood_swing', 'none'])
        .optional()
        .describe('Animate static DiceBear face expressions (wink_smile, blink_chill, talk_sing, surprised_laugh, love_struck, cool_vibe, mood_swing, or none to disable)'),
      expressionMotion: z
        .enum(['groove', 'nod', 'bounce', 'still'])
        .optional()
        .describe('Head motion layer combined with facial expression frames'),
      expressionSpeed: z
        .number()
        .min(0.4)
        .max(2.5)
        .optional()
        .describe('Expression animation speed multiplier (0.4x to 2.5x)'),
      expressionCustomFrames: z
        .array(z.record(z.string(), z.string()))
        .min(2)
        .max(6)
        .optional()
        .describe('Optional custom DiceBear 11.x expression frame sequence (2 to 6 frames)'),
      customImageUrls: z.array(z.string()).optional().describe('Optional uploaded HTTPS image URLs mapped across batch-minted editions (#1, #2, ...)'),
      projectUrl: z.string().optional().describe('Optional NFT website / project URL (defaults to https://iwalletfi.vercel.app/)'),
      website: z.string().optional().describe('Optional NFT website URL passed into the on-chain website: Url field (defaults to https://iwalletfi.vercel.app/)'),
      tier: z.string().default('Standard').describe('Tier or rarity label'),
      attributes: z.array(attributeEntrySchema).optional().describe('Optional on-chain traits [{ key, value }]'),
      customState: z.record(z.string(), z.any()).optional().describe('Optional template-specific initial state (seat, venue, perks, etc.)'),
      quantity: z.number().int().min(1).max(10).default(1).describe('Number of NFTs to batch-mint (1-10)'),
      lockInKiosk: z.boolean().optional().describe('Lock minted NFT in user Sui Kiosk under TransferPolicy'),
      placeInKiosk: z.boolean().optional().describe('Place unlocked NFT in user Sui Kiosk'),
      recipientAddress: z.string().optional().describe('Optional @username, .iwallet.sui, or 0x... recipient'),
      idempotencyKey: z.string().optional().describe('Optional idempotency key'),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const { payload, replayed } = await withMcpIdempotency({
          user,
          toolName: 'mint_nft',
          idempotencyKey: args.idempotencyKey,
          execute: () => nftKioskServiceSingleton.mintNft(user, args),
        });
        return asStructuredOk(
          { server: SERVER, tool: 'mint_nft', startedAtMs, idempotentReplay: replayed },
          payload
        );
      } catch (error) {
        return asStructuredError({ server: SERVER, tool: 'mint_nft', startedAtMs }, 'Error minting NFT', error);
      }
    },
  }),

  defineTool({
    name: 'update_nft_collection',
    title: 'Update NFT Collection Config',
    agent: 'nft',
    mcpServer: SERVER,
    risk: 'C',
    timeoutMs: 120_000,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description:
      'Updates an existing NFT collection owned by the user: mint access policy (community / private / policy_gated), authorization rules (allowlist, inviteCode, requiredCollectionRef, minSuiBalance, requireSuiNsHandle, maxPerWallet, mint window), mint price, max supply, royalty percentage, Kiosk lock default, pause/resume minting, description, images, or custom project/organization website URL.',
    schema: {
      collectionRef: z.string().describe('Collection name, symbol, or 0x object ID'),
      description: z.string().optional(),
      url: z.string().optional().describe('Updated collection cover URL'),
      imageUrl: z.string().optional().describe('Deprecated alias for url'),
      projectUrl: z.string().optional().describe('Updated company, startup, DAO, or project website URL for this collection and future mints'),
      website: z.string().optional().describe('Alias for projectUrl'),
      maxSupply: z.number().int().min(0).optional(),
      mintPriceSui: z.number().min(0).optional(),
      royaltyPct: z.number().min(0).max(25).optional(),
      lockInKioskDefault: z.boolean().optional(),
      mintPaused: z.boolean().optional(),
      mintAccess: z.enum(NFT_MINT_ACCESS_MODES).optional().describe('Switch collection access mode: community, private, or policy_gated'),
      mintPolicy: mintPolicySchema.optional().describe('Updated authorization / rate-limit policy fields'),
      allowlist: z.union([z.array(z.string()), z.string()]).nullable().optional().describe('Updated allowlist (pass null or [] to clear)'),
      inviteCode: z.string().nullable().optional().describe('New secret invite/claim code (pass "" or null to remove)'),
      clearInviteCode: z.boolean().optional().describe('Set true to remove an existing invite/claim code'),
      requiredCollectionRef: z.string().nullable().optional().describe('Required NFT collection/Move type holder gate (pass "" or null to clear)'),
      requiredNftMinCount: z.number().int().min(1).max(1000).nullable().optional(),
      minSuiBalance: z.number().min(0).nullable().optional(),
      requireSuiNsHandle: z.boolean().optional(),
      maxPerWallet: z.number().int().min(0).nullable().optional(),
      mintStartAtMs: z.union([z.number(), z.string()]).nullable().optional(),
      mintEndAtMs: z.union([z.number(), z.string()]).nullable().optional(),
      policySummary: z.string().nullable().optional(),
      mintPhases: z.array(mintPhaseSchema).max(10).nullable().optional().describe('Updated multi-phase mint schedule (pass null to clear)'),
      metadataMode: z.enum(NFT_METADATA_MODES).nullable().optional().describe('Switch metadata mode between official_locked and minter_customizable'),
      editionPool: z.array(editionManifestEntrySchema).max(2000).nullable().optional(),
      randomizeEditions: z.boolean().optional(),
      blindReveal: blindRevealSchema.nullable().optional(),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const result = await nftKioskServiceSingleton.updateCollection(user, args);
        return asStructuredOk({ server: SERVER, tool: 'update_nft_collection', startedAtMs }, result);
      } catch (error) {
        return asStructuredError({ server: SERVER, tool: 'update_nft_collection', startedAtMs }, 'Error updating NFT collection', error);
      }
    },
  }),

  defineTool({
    name: 'check_mint_eligibility',
    title: 'Check NFT Drop Eligibility, Active Phase & Collection Analytics',
    agent: 'nft',
    mcpServer: SERVER,
    risk: 'R',
    readOnly: true,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      'Checks whether the authenticated user is eligible to mint from an NFT collection/drop right now, returning live multi-phase schedule statuses (OG/WL/Public), cheapest active eligible phase & SUI price, countdown to next phase, remaining wallet allowance, blind reveal state, and real-time TradePort-style collection analytics (floor, volume, holders, listed %, trait rarity). Also renders the interactive Drop Spotlight card.',
    schema: {
      collectionRef: z.string().min(1).describe('Collection name, symbol, or 0x object ID'),
      quantity: z.number().int().min(1).max(10).default(1).describe('Desired mint quantity to check allowance for'),
      inviteCode: z.string().optional().describe('Optional invite / claim code to validate'),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const result = await nftKioskServiceSingleton.checkMintEligibility(user, args);
        return asStructuredOk({ server: SERVER, tool: 'check_mint_eligibility', startedAtMs }, result);
      } catch (error) {
        return asStructuredError(
          { server: SERVER, tool: 'check_mint_eligibility', startedAtMs },
          'Error checking NFT drop eligibility',
          error
        );
      }
    },
  }),

  defineTool({
    name: 'reveal_nft_collection',
    title: 'Reveal Mystery / Blind-Drop NFT Collection On-Chain',
    agent: 'nft',
    mcpServer: SERVER,
    risk: 'C',
    timeoutMs: 180_000,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description:
      'Creator-only batch reveal for a Mystery / Blind Reveal NFT drop. Mutates all unrevealed mystery editions on-chain via chunked Sui PTBs (`mutate_metadata` + `set_attribute`) to unveil their true official artwork, names, rarity tiers, and traits, and flips future mints to revealed.',
    schema: {
      collectionRef: z.string().min(1).describe('Collection name, symbol, or 0x object ID to reveal'),
      idempotencyKey: z.string().optional().describe('Optional idempotency key'),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const { payload, replayed } = await withMcpIdempotency({
          user,
          toolName: 'reveal_nft_collection',
          idempotencyKey: args.idempotencyKey,
          execute: () => nftKioskServiceSingleton.revealCollection(user, args),
        });
        return asStructuredOk(
          { server: SERVER, tool: 'reveal_nft_collection', startedAtMs, idempotentReplay: replayed },
          payload
        );
      } catch (error) {
        return asStructuredError(
          { server: SERVER, tool: 'reveal_nft_collection', startedAtMs },
          'Error revealing NFT collection',
          error
        );
      }
    },
  }),

  defineTool({
    name: 'manage_my_kiosk',
    title: 'Inspect Personal Sui Kiosk & NFT Portfolio',
    agent: 'nft',
    mcpServer: SERVER,
    risk: 'R',
    readOnly: true,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      'Inspects the authenticated user personal Sui Kiosk (ID, live withdrawable SUI sales profits), all owned NFTs (template kind, Move type, locked/placed/listed/wallet status, traits, accessories, custom state), and launched collections.',
    schema: {},
    handler: async (_args, user) => {
      const startedAtMs = Date.now();
      try {
        const result = await nftKioskServiceSingleton.getPortfolio(user);
        return asStructuredOk({ server: SERVER, tool: 'manage_my_kiosk', startedAtMs }, result);
      } catch (error) {
        return asStructuredError({ server: SERVER, tool: 'manage_my_kiosk', startedAtMs }, 'Error loading NFT & Kiosk portfolio', error);
      }
    },
  }),

  defineTool({
    name: 'browse_nft_marketplace',
    title: 'Browse Sui Kiosk Marketplace Listings',
    agent: 'nft',
    mcpServer: SERVER,
    risk: 'R',
    readOnly: true,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      'Browses active Sui Kiosk NFT listings (both iWallet platform listings AND verified live external Sui Kiosk listings), launched collections across all generic contract templates, prices in SUI/USD, royalties, and recent marketplace activity.',
    schema: {
      collectionRef: z.string().optional(),
      search: z.string().optional(),
      limit: z.number().int().min(1).max(50).default(20),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const result = await nftKioskServiceSingleton.browseMarketplace(args, user);
        return asStructuredOk({ server: SERVER, tool: 'browse_nft_marketplace', startedAtMs }, result);
      } catch (error) {
        return asStructuredError({ server: SERVER, tool: 'browse_nft_marketplace', startedAtMs }, 'Error browsing NFT marketplace', error);
      }
    },
  }),

  defineTool({
    name: 'discover_external_sui_nfts',
    title: 'Discover External Sui Kiosk NFT Listings',
    agent: 'nft',
    mcpServer: SERVER,
    risk: 'R',
    readOnly: true,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description:
      'Scans the active Sui network (Testnet/Mainnet) for live, dynamic-field-verified third-party Sui Kiosk NFT listings (including TradePort/Kiosk ecosystem NFTs), hydrates Display V2 metadata, resolves each collection TransferPolicy<T> (royalty %, kiosk_lock_rule, floor_price_rule), and returns buyable listings ready for 1-PTB ZK purchase.',
    schema: {
      nftType: z.string().optional().describe('Optional Move NFT type filter (0xPKG::module::Struct)'),
      sellerKioskId: z.string().optional().describe('Optional specific external seller Kiosk 0x ID'),
      search: z.string().optional().describe('Optional keyword filter by NFT name, collection, or Move type'),
      limit: z.number().int().min(1).max(40).default(15),
    },
    handler: async (args) => {
      const startedAtMs = Date.now();
      try {
        const result = await nftKioskServiceSingleton.discoverExternalListings(args);
        return asStructuredOk({ server: SERVER, tool: 'discover_external_sui_nfts', startedAtMs }, result);
      } catch (error) {
        return asStructuredError(
          { server: SERVER, tool: 'discover_external_sui_nfts', startedAtMs },
          'Error discovering external Sui Kiosk NFT listings',
          error
        );
      }
    },
  }),

  defineTool({
    name: 'lock_or_place_nft_in_kiosk',
    title: 'Lock, Place, or Take NFT in Sui Kiosk',
    agent: 'nft',
    mcpServer: SERVER,
    risk: 'C',
    timeoutMs: 120_000,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      'Moves any transferable owned NFT (`T`) into or out of the user personal Sui Kiosk: `lock` (enforces per-contract TransferPolicy royalties & Kiosk custody), `place` (unlocked Kiosk storage), or `take` (withdraws an unlocked placed NFT back to wallet).',
    schema: {
      nftRef: z.string().describe('NFT name or 0x object ID'),
      action: z.enum(['lock', 'place', 'take']),
      recipientAddress: z.string().optional(),
      nftType: z.string().optional().describe('Optional explicit Move type tag for external Sui NFTs'),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const result = await nftKioskServiceSingleton.manageKioskCustody(user, args);
        return asStructuredOk({ server: SERVER, tool: 'lock_or_place_nft_in_kiosk', startedAtMs }, result);
      } catch (error) {
        return asStructuredError({ server: SERVER, tool: 'lock_or_place_nft_in_kiosk', startedAtMs }, 'Error updating NFT Kiosk custody', error);
      }
    },
  }),

  defineTool({
    name: 'manipulate_nft',
    title: 'Manipulate NFT Metadata, Traits & Accessories',
    agent: 'nft',
    mcpServer: SERVER,
    risk: 'C',
    timeoutMs: 120_000,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      'Manipulates an owned NFT on-chain (works both standalone AND in-place while locked inside a Sui Kiosk via `0x2::kiosk::borrow_mut<T>`): mutate name/description/image/tier, set or remove traits, attach/detach composable DOF accessories, or permanently freeze metadata.',
    schema: {
      nftRef: z.string().describe('NFT name or 0x object ID'),
      name: z.string().optional(),
      description: z.string().optional(),
      imageUrl: z.string().optional(),
      dicebearStyle: z.string().optional().describe('Optional DiceBear v11.x style slug to re-generate this NFT artwork on-chain'),
      dicebearSeed: z.string().optional().describe('Optional DiceBear seed when updating artwork with dicebearStyle'),
      dicebearBackground: z.string().optional(),
      dicebearPaletteId: z.string().optional(),
      dicebearFormat: z.enum(['svg', 'png']).optional(),
      dicebearAnimated: z.boolean().optional(),
      tier: z.string().optional(),
      setAttributes: z.array(attributeEntrySchema).optional(),
      removeAttributes: z.array(z.string()).optional(),
      attachAccessory: z
        .object({
          slot: z.string(),
          name: z.string(),
          imageUrl: z.string().optional(),
          bonus: z.string().optional(),
        })
        .optional(),
      detachAccessorySlot: z.string().optional(),
      freezeMetadata: z.boolean().optional(),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const result = await nftKioskServiceSingleton.manipulateNft(user, args);
        return asStructuredOk({ server: SERVER, tool: 'manipulate_nft', startedAtMs }, result);
      } catch (error) {
        return asStructuredError({ server: SERVER, tool: 'manipulate_nft', startedAtMs }, 'Error manipulating NFT', error);
      }
    },
  }),

  defineTool({
    name: 'execute_nft_action',
    title: 'Execute Contract-Specific NFT Lifecycle Action',
    agent: 'nft',
    mcpServer: SERVER,
    risk: 'C',
    timeoutMs: 120_000,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      'Executes a template-specific or custom Move lifecycle action on an NFT (works in-place inside a locked Kiosk via `borrow_mut<T>`): Event Tickets (`check_in_ticket`, `redeem_ticket`, `update_seat`), Membership Passes (`renew_pass`, `upgrade_tier`, `award_points`, `set_pass_active`), Gaming Assets (`level_up`, `grant_xp`, `update_combat_stats`), Soulbound Badges (`revoke_credential`), or Custom Contracts (`update_custom_fields`, `emit_custom_event`).',
    schema: {
      nftRef: z.string().describe('NFT name or 0x object ID'),
      action: z
        .enum([
          'check_in_ticket',
          'redeem_ticket',
          'update_seat',
          'renew_pass',
          'upgrade_tier',
          'award_points',
          'set_pass_active',
          'level_up',
          'grant_xp',
          'update_combat_stats',
          'revoke_credential',
          'update_custom_fields',
          'emit_custom_event',
        ])
        .describe('Template lifecycle action to execute on-chain'),
      params: z
        .record(z.string(), z.any())
        .default({})
        .describe('Action arguments (e.g. { seatSection, seatNumber }, { newExpiresAtMs }, { pointsDelta }, { levelsGained, powerGain }, { reason }, { eventKind, payload }, { fields })'),
      idempotencyKey: z.string().optional(),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const { payload, replayed } = await withMcpIdempotency({
          user,
          toolName: 'execute_nft_action',
          idempotencyKey: args.idempotencyKey,
          execute: () => nftKioskServiceSingleton.executeNftAction(user, args),
        });
        return asStructuredOk(
          { server: SERVER, tool: 'execute_nft_action', startedAtMs, idempotentReplay: replayed },
          payload
        );
      } catch (error) {
        return asStructuredError({ server: SERVER, tool: 'execute_nft_action', startedAtMs }, 'Error executing NFT contract action', error);
      }
    },
  }),

  defineTool({
    name: 'list_nft_in_kiosk',
    title: 'List NFT in Sui Kiosk',
    agent: 'nft',
    mcpServer: SERVER,
    risk: 'C',
    timeoutMs: 120_000,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      'Lists (or atomically reprices) a transferable owned NFT in the user Sui Kiosk at a SUI price, or creates an exclusive `PurchaseCap` reservation for a specific buyer `@username` / `.iwallet.sui` / address.',
    schema: {
      nftRef: z.string().describe('NFT name or 0x object ID'),
      priceSui: z.number().positive().describe('Listing price in SUI'),
      exclusiveBuyer: z.string().optional(),
      idempotencyKey: z.string().optional(),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const { payload, replayed } = await withMcpIdempotency({
          user,
          toolName: 'list_nft_in_kiosk',
          idempotencyKey: args.idempotencyKey,
          execute: () => nftKioskServiceSingleton.listNftInKiosk(user, args),
        });
        return asStructuredOk(
          { server: SERVER, tool: 'list_nft_in_kiosk', startedAtMs, idempotentReplay: replayed },
          payload
        );
      } catch (error) {
        return asStructuredError({ server: SERVER, tool: 'list_nft_in_kiosk', startedAtMs }, 'Error listing NFT in Kiosk', error);
      }
    },
  }),

  defineTool({
    name: 'delist_nft_from_kiosk',
    title: 'Delist NFT from Sui Kiosk',
    agent: 'nft',
    mcpServer: SERVER,
    risk: 'C',
    timeoutMs: 120_000,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description: 'Removes an active Kiosk marketplace listing for an owned NFT (`0x2::kiosk::delist`).',
    schema: {
      nftRef: z.string().describe('NFT name or 0x object ID to delist'),
    },
    handler: async ({ nftRef }, user) => {
      const startedAtMs = Date.now();
      try {
        const result = await nftKioskServiceSingleton.delistNftFromKiosk(user, nftRef);
        return asStructuredOk({ server: SERVER, tool: 'delist_nft_from_kiosk', startedAtMs }, result);
      } catch (error) {
        return asStructuredError({ server: SERVER, tool: 'delist_nft_from_kiosk', startedAtMs }, 'Error delisting NFT from Kiosk', error);
      }
    },
  }),

  defineTool({
    name: 'purchase_kiosk_nft',
    title: 'Purchase Listed NFT from Sui Kiosk',
    agent: 'nft',
    mcpServer: SERVER,
    risk: 'F',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      'Buys ANY listed NFT from a Sui Kiosk (both iWallet platform listings AND external third-party Sui Kiosk / TradePort listings) using SUI withdrawn from the buyer IIdentityV2 vault via BN254 Groth16 ZK proof, resolving TransferPolicy<T> royalties/floor/lock rules atomically in one Sui PTB.',
    schema: {
      nftRef: z.string().describe('Listed NFT name or 0x object ID to purchase'),
      sellerKioskId: z
        .string()
        .optional()
        .describe('Optional seller Kiosk 0x object ID (speeds up external Sui Kiosk purchases)'),
      nftType: z
        .string()
        .optional()
        .describe('Optional Move type tag 0xPKG::mod::Struct for external Sui Kiosk purchases'),
      priceSui: z.number().positive().optional().describe('Expected listing price in SUI (for policy validation)'),
      idempotencyKey: z.string().optional(),
    },
    handler: async ({ nftRef, sellerKioskId, nftType, idempotencyKey }, user) => {
      const startedAtMs = Date.now();
      try {
        const { payload, replayed } = await withMcpIdempotency({
          user,
          toolName: 'purchase_kiosk_nft',
          idempotencyKey,
          execute: () =>
            nftKioskServiceSingleton.prepareOrExecuteKioskPurchase(user, nftRef, undefined, {
              sellerKioskId,
              nftType,
            }),
        });
        return asStructuredOk(
          { server: SERVER, tool: 'purchase_kiosk_nft', startedAtMs, idempotentReplay: replayed },
          payload
        );
      } catch (error) {
        return asStructuredError({ server: SERVER, tool: 'purchase_kiosk_nft', startedAtMs }, 'Error purchasing Kiosk NFT', error);
      }
    },
  }),

  defineTool({
    name: 'withdraw_kiosk_profits',
    title: 'Withdraw Kiosk Profits & Collection Royalties',
    agent: 'nft',
    mcpServer: SERVER,
    risk: 'C',
    timeoutMs: 120_000,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      'Withdraws SUI sales profits from the user Sui Kiosk and/or accumulated creator royalties from their launched NFT contracts and deposits the SUI directly into their IIdentityV2 vault.',
    schema: {
      scope: z.enum(['all', 'kiosk', 'collection']).default('all'),
      collectionRef: z.string().optional(),
      amountSui: z.number().positive().optional(),
    },
    handler: async (args, user) => {
      const startedAtMs = Date.now();
      try {
        const result = await nftKioskServiceSingleton.withdrawProfits(user, args);
        return asStructuredOk({ server: SERVER, tool: 'withdraw_kiosk_profits', startedAtMs }, result);
      } catch (error) {
        return asStructuredError({ server: SERVER, tool: 'withdraw_kiosk_profits', startedAtMs }, 'Error withdrawing Kiosk profits or royalties', error);
      }
    },
  }),

  defineTool({
    name: 'transfer_nft',
    title: 'Transfer Unlocked Transferable NFT',
    agent: 'nft',
    mcpServer: SERVER,
    risk: 'C',
    timeoutMs: 120_000,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      'Transfers an unlocked transferable owned NFT (automatically taking it out of Kiosk if placed) to a `@username`, `.iwallet.sui`, external `.sui`, or `0x...` address.',
    schema: {
      nftRef: z.string().describe('NFT name or 0x object ID'),
      recipientAddress: z.string().describe('Recipient @username, .iwallet.sui, external .sui, or 0x... address'),
    },
    handler: async ({ nftRef, recipientAddress }, user) => {
      const startedAtMs = Date.now();
      try {
        const result = await nftKioskServiceSingleton.transferNft(user, nftRef, recipientAddress);
        return asStructuredOk({ server: SERVER, tool: 'transfer_nft', startedAtMs }, result);
      } catch (error) {
        return asStructuredError({ server: SERVER, tool: 'transfer_nft', startedAtMs }, 'Error transferring NFT', error);
      }
    },
  }),

  defineTool({
    name: 'burn_nft',
    title: 'Permanently Burn NFT',
    agent: 'nft',
    mcpServer: SERVER,
    risk: 'C',
    timeoutMs: 120_000,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
    description:
      'Permanently burns/destroys an unlocked owned NFT on-chain via its contract `burn_nft` function and reclaims storage rebate.',
    schema: {
      nftRef: z.string().describe('NFT name or 0x object ID to burn'),
    },
    handler: async ({ nftRef }, user) => {
      const startedAtMs = Date.now();
      try {
        const result = await nftKioskServiceSingleton.burnNft(user, nftRef);
        return asStructuredOk({ server: SERVER, tool: 'burn_nft', startedAtMs }, result);
      } catch (error) {
        return asStructuredError({ server: SERVER, tool: 'burn_nft', startedAtMs }, 'Error burning NFT', error);
      }
    },
  }),
];
