import type { NftTemplateKind } from './nft-template-registry.js';

export const DICEBEAR_API_VERSION = '11.x';
export const DICEBEAR_BASE_URL = `https://api.dicebear.com/${DICEBEAR_API_VERSION}`;

export type DiceBearFormat = 'svg' | 'png';
export type DiceBearBackgroundFill = 'solid' | 'linear' | 'radial';

export type DiceBearCategoryId =
  | 'characters'
  | 'bots_voxel_pixel'
  | 'animals_mascots'
  | 'sketch_faces'
  | 'scenes_worlds'
  | 'abstract_motion'
  | 'badges_symbols';

export type DiceBearStyleSlug =
  | 'adventurer'
  | 'adventurer-neutral'
  | 'avataaars'
  | 'avataaars-neutral'
  | 'bears'
  | 'big-ears'
  | 'big-ears-neutral'
  | 'big-smile'
  | 'blobs'
  | 'bottts'
  | 'bottts-neutral'
  | 'cameo'
  | 'cats'
  | 'clay'
  | 'constellation'
  | 'critters'
  | 'croodles'
  | 'croodles-neutral'
  | 'cutouts'
  | 'disco'
  | 'dogs'
  | 'dylan'
  | 'fun-emoji'
  | 'gaze'
  | 'gaze-3d'
  | 'glass'
  | 'glyphs'
  | 'icons'
  | 'identicon'
  | 'initial-face'
  | 'initials'
  | 'jonna'
  | 'jonna-kids'
  | 'landscape'
  | 'line-face'
  | 'loops'
  | 'lorelei'
  | 'lorelei-neutral'
  | 'marbles'
  | 'micah'
  | 'miniavs'
  | 'moods'
  | 'notionists'
  | 'notionists-neutral'
  | 'open-peeps'
  | 'patchwork'
  | 'personas'
  | 'pixel-art'
  | 'pixel-art-neutral'
  | 'pixelbot'
  | 'planets'
  | 'rings'
  | 'shadows'
  | 'shape-face'
  | 'shape-grid'
  | 'shapes'
  | 'skyline'
  | 'slice'
  | 'sprouts'
  | 'squircles'
  | 'stack'
  | 'stripes'
  | 'thumbs'
  | 'toon-head'
  | 'triangles'
  | 'voxel-art'
  | 'voxel-bot'
  | 'waves'
  | 'weave';

export interface DiceBearPalettePreset {
  id: string;
  label: string;
  /** Comma-separated hex values without `#` (DiceBear `backgroundColor` param) or `transparent`. */
  backgroundColor: string;
  backgroundFill: DiceBearBackgroundFill;
  swatchCss: string;
}

export interface DiceBearCategoryDescriptor {
  id: DiceBearCategoryId;
  name: string;
  shortName: string;
  icon: string;
  tagline: string;
  accentHex: string;
  coverStyle: DiceBearStyleSlug;
}

export interface DiceBearStyleDescriptor {
  slug: DiceBearStyleSlug;
  name: string;
  categoryId: DiceBearCategoryId;
  tagline: string;
  creator: string;
  license: string;
  animated: boolean;
  vibeTags: string[];
  recommendedFor: NftTemplateKind[];
  defaultPaletteId: string;
  sampleSeed: string;
}

export interface NftArtworkSpec {
  source: 'dicebear' | 'uploaded' | 'external';
  dicebearVersion?: string;
  dicebearStyle?: DiceBearStyleSlug;
  dicebearCategory?: DiceBearCategoryId;
  dicebearFormat?: DiceBearFormat;
  dicebearAnimated?: boolean;
  dicebearSeedPrefix?: string;
  dicebearBackground?: string;
  dicebearBackgroundFill?: DiceBearBackgroundFill;
  expressionPreset?: string;
  expressionMotion?: string;
  expressionSpeed?: number;
  expressionCustomFrames?: Array<Record<string, string>>;
  customImageUrls?: string[];
}

export interface NftArtStudioPayload {
  kind: 'nft_art_studio';
  studioId: string;
  dicebearVersion: string;
  mode: 'dicebear' | 'upload';
  intent?: 'launch' | 'mint';
  /** True when minting from an existing launched collection so the UI ONLY shows avatars from that collection's style. */
  lockedCollectionStyle?: boolean;
  lockedCollectionName?: string;
  startEdition?: number;
  backgroundColor?: string;
  expressionPreset?: string;
  expressionMotion?: string;
  expressionSpeed?: number;
  expressionCustomFrames?: Array<Record<string, string>>;
  customImageUrls?: string[];
  templateKind: NftTemplateKind;
  collectionName?: string;
  projectUrl?: string;
  seedPrefix: string;
  quantity: number;
  format: DiceBearFormat;
  animated: boolean;
  selectedCategoryId: DiceBearCategoryId | 'recommended' | 'animated';
  selectedStyle: DiceBearStyleSlug;
  selectedPaletteId: string;
  agentRecommendationNote: string;
  recommendedStyles: DiceBearStyleSlug[];
  totalCategories: number;
  totalStyles: number;
  animatedCount: number;
  categories: Array<
    DiceBearCategoryDescriptor & {
      styleCount: number;
      animatedCount: number;
      previewUrl: string;
      styles: Array<
        DiceBearStyleDescriptor & {
          previewUrl: string;
          isAgentPick: boolean;
        }
      >;
    }
  >;
  palettes: DiceBearPalettePreset[];
  editionPreviewUrls: string[];
}

export const DICEBEAR_PALETTES: DiceBearPalettePreset[] = [
  {
    id: 'obsidian_violet',
    label: 'Obsidian Violet',
    backgroundColor: '1b1035,0f172a',
    backgroundFill: 'linear',
    swatchCss: 'linear-gradient(135deg, #1b1035 0%, #5b21b6 55%, #0f172a 100%)',
  },
  {
    id: 'sui_cyan',
    label: 'Sui Cyan',
    backgroundColor: '0c4a6e,0f172a',
    backgroundFill: 'linear',
    swatchCss: 'linear-gradient(135deg, #0ea5e9 0%, #0c4a6e 60%, #0f172a 100%)',
  },
  {
    id: 'solar_amber',
    label: 'Solar Amber',
    backgroundColor: '7c2d12,1c1917',
    backgroundFill: 'linear',
    swatchCss: 'linear-gradient(135deg, #f97316 0%, #7c2d12 58%, #1c1917 100%)',
  },
  {
    id: 'emerald_matrix',
    label: 'Emerald Matrix',
    backgroundColor: '064e3b,090d16',
    backgroundFill: 'linear',
    swatchCss: 'linear-gradient(135deg, #10b981 0%, #064e3b 58%, #090d16 100%)',
  },
  {
    id: 'nebula_rose',
    label: 'Nebula Rose',
    backgroundColor: '831843,1e1b4b',
    backgroundFill: 'linear',
    swatchCss: 'linear-gradient(135deg, #ec4899 0%, #831843 52%, #1e1b4b 100%)',
  },
  {
    id: 'clean_pastel',
    label: 'Soft Studio',
    backgroundColor: 'b6e3f4,c0aede,d1d4f9',
    backgroundFill: 'linear',
    swatchCss: 'linear-gradient(135deg, #b6e3f4 0%, #c0aede 55%, #d1d4f9 100%)',
  },
  {
    id: 'transparent',
    label: 'Transparent',
    backgroundColor: 'transparent',
    backgroundFill: 'solid',
    swatchCss:
      'repeating-conic-gradient(rgba(255,255,255,0.18) 0% 25%, rgba(255,255,255,0.04) 0% 50%) 50% / 10px 10px',
  },
];

export const DICEBEAR_CATEGORIES: DiceBearCategoryDescriptor[] = [
  {
    id: 'characters',
    name: 'Characters & PFPs',
    shortName: 'Characters',
    icon: '🧑🏽‍🚀',
    tagline: 'Illustrated characters, studio portraits & cameo collectibles',
    accentHex: '#a855f7',
    coverStyle: 'adventurer',
  },
  {
    id: 'bots_voxel_pixel',
    name: 'Bots, Voxel 3D & Pixel',
    shortName: 'Bots & 3D',
    icon: '🤖',
    tagline: 'Animated 3D voxels, pixelbots, cyber droids & 8-bit RPG sprites',
    accentHex: '#38bdf8',
    coverStyle: 'voxel-bot',
  },
  {
    id: 'animals_mascots',
    name: 'Animals & Mascots',
    shortName: 'Animals',
    icon: '🐱',
    tagline: 'Animated cats, dogs, bears, critters, botanical sprouts & moods',
    accentHex: '#34d399',
    coverStyle: 'cats',
  },
  {
    id: 'sketch_faces',
    name: 'Faces, Eyes & Sketch',
    shortName: 'Faces & Ink',
    icon: '👁️',
    tagline: 'Animated 3D gaze, clay, hand-inked Notionists, doodles & expressive faces',
    accentHex: '#fbbf24',
    coverStyle: 'gaze-3d',
  },
  {
    id: 'scenes_worlds',
    name: 'Worlds, Cosmic & Scenes',
    shortName: 'Worlds',
    icon: '🪐',
    tagline: 'Animated planets, constellations, landscapes, ocean waves & skylines',
    accentHex: '#818cf8',
    coverStyle: 'planets',
  },
  {
    id: 'abstract_motion',
    name: 'Abstract, Glass & Patterns',
    shortName: 'Abstract',
    icon: '💠',
    tagline: 'Animated frosted glass, blobs, loops, marbles, disco & generative geometry',
    accentHex: '#22d3ee',
    coverStyle: 'glass',
  },
  {
    id: 'badges_symbols',
    name: 'Badges, Glyphs & Monograms',
    shortName: 'Badges',
    icon: '🛡️',
    tagline: 'Cryptographic identicons, glyphs, emblems & luxury typographic seals',
    accentHex: '#f472b6',
    coverStyle: 'glyphs',
  },
];

interface CompactStyleSeed {
  slug: DiceBearStyleSlug;
  name: string;
  categoryId: DiceBearCategoryId;
  tagline: string;
  creator: string;
  license: string;
  animated?: boolean;
  vibeTags: string[];
  recommendedFor: NftTemplateKind[];
  defaultPaletteId: string;
  sampleSeed: string;
}

const COMPACT_STYLES: CompactStyleSeed[] = [
  // 1. Characters & PFPs (14)
  { slug: 'adventurer', name: 'Adventurer', categoryId: 'characters', tagline: 'RPG-style vibrant cartoon explorers', creator: 'Lisa Wischofsky', license: 'CC BY 4.0', vibeTags: ['PFP', 'RPG'], recommendedFor: ['collectible_pfp', 'gaming_asset'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'SuiExplorer' },
  { slug: 'avataaars', name: 'Avataaars', categoryId: 'characters', tagline: 'Iconic modular vector avatars', creator: 'Pablo Stanley', license: "Artist's own terms", vibeTags: ['Classic', 'Community'], recommendedFor: ['collectible_pfp', 'membership_pass'], defaultPaletteId: 'sui_cyan', sampleSeed: 'GenesisHolder' },
  { slug: 'big-ears', name: 'Big Ears', categoryId: 'characters', tagline: 'Warm whimsical illustrated characters', creator: 'The Visual Team', license: 'CC BY 4.0', vibeTags: ['Whimsical', 'PFP'], recommendedFor: ['collectible_pfp'], defaultPaletteId: 'solar_amber', sampleSeed: 'StoryTeller' },
  { slug: 'big-smile', name: 'Big Smile', categoryId: 'characters', tagline: 'High-contrast upbeat character art', creator: 'Ashley Seo', license: 'CC BY 4.0', vibeTags: ['Upbeat', 'Social'], recommendedFor: ['event_ticket', 'collectible_pfp'], defaultPaletteId: 'solar_amber', sampleSeed: 'VIPGuest' },
  { slug: 'cameo', name: 'Cameo', categoryId: 'characters', tagline: 'Sculpted relief-style vintage silhouette portraits', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Luxury', 'Pass'], recommendedFor: ['membership_pass', 'collectible_pfp'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'FoundersVault' },
  { slug: 'dylan', name: 'Dylan', categoryId: 'characters', tagline: 'Vibrant graphic-novel stylized portraits', creator: 'Natalia Spivak', license: 'CC BY 4.0', vibeTags: ['Graphic', 'Bold'], recommendedFor: ['collectible_pfp', 'event_ticket'], defaultPaletteId: 'nebula_rose', sampleSeed: 'MainstagePass' },
  { slug: 'jonna', name: 'Jonna', categoryId: 'characters', tagline: 'Clean contemporary studio character portraits', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Modern', 'PFP'], recommendedFor: ['collectible_pfp', 'membership_pass'], defaultPaletteId: 'sui_cyan', sampleSeed: 'SuiCreator' },
  { slug: 'jonna-kids', name: 'Jonna Kids', categoryId: 'characters', tagline: 'Playful stylized junior character avatars', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Playful', 'Character'], recommendedFor: ['collectible_pfp'], defaultPaletteId: 'clean_pastel', sampleSeed: 'JuniorClub' },
  { slug: 'lorelei', name: 'Lorelei', categoryId: 'characters', tagline: 'Editorial pastel anime-inspired portraits', creator: 'Lisa Wischofsky', license: 'CC0 1.0', vibeTags: ['Aesthetic', 'Art'], recommendedFor: ['collectible_pfp'], defaultPaletteId: 'nebula_rose', sampleSeed: 'NovaMuse' },
  { slug: 'micah', name: 'Micah', categoryId: 'characters', tagline: 'Bold flat-vector character illustrations', creator: 'Micah Lanier', license: 'CC BY 4.0', vibeTags: ['Vibrant', 'PFP'], recommendedFor: ['collectible_pfp', 'membership_pass'], defaultPaletteId: 'solar_amber', sampleSeed: 'FounderPass' },
  { slug: 'miniavs', name: 'Miniavs', categoryId: 'characters', tagline: 'Compact designer miniature character icons', creator: 'Webpixels', license: 'CC BY 4.0', vibeTags: ['Compact', 'Vector'], recommendedFor: ['collectible_pfp', 'event_ticket'], defaultPaletteId: 'solar_amber', sampleSeed: 'FestivalVIP' },
  { slug: 'open-peeps', name: 'Open Peeps', categoryId: 'characters', tagline: 'Hand-drawn indie comic characters', creator: 'Pablo Stanley', license: 'CC0 1.0', vibeTags: ['Indie', 'Culture'], recommendedFor: ['collectible_pfp', 'custom'], defaultPaletteId: 'clean_pastel', sampleSeed: 'CreatorClub' },
  { slug: 'personas', name: 'Personas', categoryId: 'characters', tagline: 'Sleek geometric studio character profiles', creator: 'Draftbit', license: 'CC BY 4.0', vibeTags: ['Studio', 'Identity'], recommendedFor: ['membership_pass', 'collectible_pfp'], defaultPaletteId: 'sui_cyan', sampleSeed: 'SuiArchitect' },
  { slug: 'toon-head', name: 'Toon Head', categoryId: 'characters', tagline: 'Bold arcade-style cartoon characters', creator: 'Johan Melin', license: 'CC BY 4.0', vibeTags: ['Arcade', 'Fun'], recommendedFor: ['collectible_pfp', 'gaming_asset'], defaultPaletteId: 'solar_amber', sampleSeed: 'TurboHero' },

  // 2. Bots, Voxel 3D & Pixel (7)
  { slug: 'voxel-bot', name: 'Voxel Bot', categoryId: 'bots_voxel_pixel', tagline: 'Animated isometric 3D block robots with glowing visors', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['3D Voxel', 'AI', 'Animated'], recommendedFor: ['gaming_asset', 'collectible_pfp', 'custom'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'AgentCore01' },
  { slug: 'voxel-art', name: 'Voxel Art', categoryId: 'bots_voxel_pixel', tagline: 'Animated 3D cube-voxel RPG heroes & collectibles', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['3D Voxel', 'Gaming', 'Animated'], recommendedFor: ['gaming_asset', 'collectible_pfp'], defaultPaletteId: 'sui_cyan', sampleSeed: 'VoxelHero' },
  { slug: 'pixelbot', name: 'Pixelbot', categoryId: 'bots_voxel_pixel', tagline: 'Animated retro arcade cyber-bots', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Pixel', 'Bot', 'Animated'], recommendedFor: ['gaming_asset', 'collectible_pfp'], defaultPaletteId: 'emerald_matrix', sampleSeed: 'BitDroid' },
  { slug: 'bottts', name: 'Bottts', categoryId: 'bots_voxel_pixel', tagline: 'Futuristic cyber-robots & AI droid collectibles', creator: 'Pablo Stanley', license: "Artist's own terms", vibeTags: ['AI', 'Sci-Fi'], recommendedFor: ['gaming_asset', 'collectible_pfp', 'custom'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'AgentDroid01' },
  { slug: 'bottts-neutral', name: 'Bottts Neutral', categoryId: 'bots_voxel_pixel', tagline: 'Minimal visor-only droid badges', creator: 'Pablo Stanley', license: "Artist's own terms", vibeTags: ['Agentic', 'Minimal'], recommendedFor: ['gaming_asset', 'soulbound_badge'], defaultPaletteId: 'sui_cyan', sampleSeed: 'SentinelCore' },
  { slug: 'pixel-art', name: 'Pixel Art', categoryId: 'bots_voxel_pixel', tagline: 'Authentic 8-bit CryptoPunks-era RPG sprites', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['8-Bit', 'OG NFT'], recommendedFor: ['gaming_asset', 'collectible_pfp'], defaultPaletteId: 'emerald_matrix', sampleSeed: 'CyberRonin' },
  { slug: 'pixel-art-neutral', name: 'Pixel Art Neutral', categoryId: 'bots_voxel_pixel', tagline: 'Square retro pixel face tiles', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Retro', 'Tiles'], recommendedFor: ['gaming_asset', 'soulbound_badge'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'QuestRank' },

  // 3. Animals & Mascots (7)
  { slug: 'cats', name: 'Cats', categoryId: 'animals_mascots', tagline: 'Animated stylized feline collectible avatars', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Animals', 'PFP', 'Animated'], recommendedFor: ['collectible_pfp', 'gaming_asset'], defaultPaletteId: 'nebula_rose', sampleSeed: 'SuiCat01' },
  { slug: 'dogs', name: 'Dogs', categoryId: 'animals_mascots', tagline: 'Animated playful canine collectible avatars', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Animals', 'PFP', 'Animated'], recommendedFor: ['collectible_pfp', 'gaming_asset'], defaultPaletteId: 'solar_amber', sampleSeed: 'SuiHound01' },
  { slug: 'critters', name: 'Critters', categoryId: 'animals_mascots', tagline: 'Animated fantasy creatures & game companions', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Creatures', 'Gaming', 'Animated'], recommendedFor: ['gaming_asset', 'collectible_pfp'], defaultPaletteId: 'emerald_matrix', sampleSeed: 'CritterPet' },
  { slug: 'bears', name: 'Bears', categoryId: 'animals_mascots', tagline: 'Bold collectible bear mascot portraits', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Animals', 'Mascot'], recommendedFor: ['collectible_pfp', 'membership_pass'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'VaultBear' },
  { slug: 'sprouts', name: 'Sprouts', categoryId: 'animals_mascots', tagline: 'Animated botanical character sprouts & nature spirits', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Nature', 'Cute', 'Animated'], recommendedFor: ['collectible_pfp', 'event_ticket'], defaultPaletteId: 'emerald_matrix', sampleSeed: 'EcoSprout' },
  { slug: 'moods', name: 'Moods', categoryId: 'animals_mascots', tagline: 'Animated expressive ambient mood orbs', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Expressive', 'Animated'], recommendedFor: ['collectible_pfp', 'event_ticket'], defaultPaletteId: 'nebula_rose', sampleSeed: 'AuraMood' },
  { slug: 'thumbs', name: 'Thumbs', categoryId: 'animals_mascots', tagline: 'Animated quirky thumb-character mascots', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Playful', 'Animated'], recommendedFor: ['collectible_pfp', 'custom'], defaultPaletteId: 'solar_amber', sampleSeed: 'LuckyMint' },

  // 4. Faces, Eyes & Sketch (15)
  { slug: 'gaze-3d', name: 'Gaze 3D', categoryId: 'sketch_faces', tagline: 'Animated 3D depth-layered expressive eyes', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['3D', 'Agentic', 'Animated'], recommendedFor: ['collectible_pfp', 'gaming_asset', 'custom'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'OracleEye' },
  { slug: 'gaze', name: 'Gaze', categoryId: 'sketch_faces', tagline: 'Animated minimalist blinking & wandering eyes', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Minimal', 'Animated'], recommendedFor: ['collectible_pfp', 'custom'], defaultPaletteId: 'sui_cyan', sampleSeed: 'WatchfulAI' },
  { slug: 'clay', name: 'Clay', categoryId: 'sketch_faces', tagline: 'Animated tactile 3D claymorphic characters', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['3D Clay', 'Playful', 'Animated'], recommendedFor: ['collectible_pfp', 'event_ticket'], defaultPaletteId: 'solar_amber', sampleSeed: 'ClayDrop' },
  { slug: 'initial-face', name: 'Initial Face', categoryId: 'sketch_faces', tagline: 'Animated monogram-fused expressive faces', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Monogram', 'Animated'], recommendedFor: ['membership_pass', 'event_ticket'], defaultPaletteId: 'sui_cyan', sampleSeed: 'SUI' },
  { slug: 'fun-emoji', name: 'Fun Emoji', categoryId: 'sketch_faces', tagline: 'Expressive high-energy mood stickers', creator: 'Davis Uche', license: 'CC BY 4.0', vibeTags: ['Emoji', 'Meme'], recommendedFor: ['collectible_pfp', 'event_ticket'], defaultPaletteId: 'nebula_rose', sampleSeed: 'VibeCheck' },
  { slug: 'line-face', name: 'Line Face', categoryId: 'sketch_faces', tagline: 'Minimal continuous-line designer faces', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Line Art', 'Minimal'], recommendedFor: ['membership_pass', 'collectible_pfp'], defaultPaletteId: 'clean_pastel', sampleSeed: 'GalleryLine' },
  { slug: 'shape-face', name: 'Shape Face', categoryId: 'sketch_faces', tagline: 'Playful Bauhaus geometric character faces', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Bauhaus', 'Geometric'], recommendedFor: ['collectible_pfp', 'custom'], defaultPaletteId: 'solar_amber', sampleSeed: 'GeoBuddy' },
  { slug: 'notionists', name: 'Notionists', categoryId: 'sketch_faces', tagline: 'High-contrast ink portraits with creator chic', creator: 'Zoish', license: 'CC0 1.0', vibeTags: ['Editorial', 'Ink'], recommendedFor: ['collectible_pfp', 'membership_pass'], defaultPaletteId: 'clean_pastel', sampleSeed: 'BuilderGuild' },
  { slug: 'notionists-neutral', name: 'Notionists Neutral', categoryId: 'sketch_faces', tagline: 'Focused monochrome editorial expressions', creator: 'Zoish', license: 'CC0 1.0', vibeTags: ['Monochrome', 'Sleek'], recommendedFor: ['membership_pass', 'soulbound_badge'], defaultPaletteId: 'clean_pastel', sampleSeed: 'VerifiedMember' },
  { slug: 'croodles', name: 'Croodles', categoryId: 'sketch_faces', tagline: 'Playful hand-sketched doodle characters', creator: 'vijay verma', license: 'CC BY 4.0', vibeTags: ['Doodle', 'Indie'], recommendedFor: ['collectible_pfp', 'custom'], defaultPaletteId: 'clean_pastel', sampleSeed: 'SketchMint' },
  { slug: 'croodles-neutral', name: 'Croodles Neutral', categoryId: 'sketch_faces', tagline: 'Minimal hand-drawn expressive faces', creator: 'vijay verma', license: 'CC BY 4.0', vibeTags: ['Sketch', 'Minimal'], recommendedFor: ['custom', 'collectible_pfp'], defaultPaletteId: 'clean_pastel', sampleSeed: 'DoodlePass' },
  { slug: 'adventurer-neutral', name: 'Adventurer Neutral', categoryId: 'sketch_faces', tagline: 'Clean RPG expression close-ups', creator: 'Lisa Wischofsky', license: 'CC BY 4.0', vibeTags: ['Clean', 'Avatar'], recommendedFor: ['gaming_asset', 'collectible_pfp'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'GuildScout' },
  { slug: 'avataaars-neutral', name: 'Avataaars Neutral', categoryId: 'sketch_faces', tagline: 'Minimal framed facial expressions', creator: 'Pablo Stanley', license: "Artist's own terms", vibeTags: ['Minimal', 'Friendly'], recommendedFor: ['membership_pass'], defaultPaletteId: 'sui_cyan', sampleSeed: 'Member01' },
  { slug: 'big-ears-neutral', name: 'Big Ears Neutral', categoryId: 'sketch_faces', tagline: 'Expressive square whimsical portraits', creator: 'The Visual Team', license: 'CC BY 4.0', vibeTags: ['Soft', 'Character'], recommendedFor: ['collectible_pfp'], defaultPaletteId: 'clean_pastel', sampleSeed: 'Dreamer01' },
  { slug: 'lorelei-neutral', name: 'Lorelei Neutral', categoryId: 'sketch_faces', tagline: 'Soft artistic portrait close-ups', creator: 'Lisa Wischofsky', license: 'CC0 1.0', vibeTags: ['Soft', 'Art'], recommendedFor: ['collectible_pfp', 'membership_pass'], defaultPaletteId: 'nebula_rose', sampleSeed: 'VelvetTier' },

  // 5. Worlds, Cosmic & Scenes (5)
  { slug: 'planets', name: 'Planets', categoryId: 'scenes_worlds', tagline: 'Animated celestial exoplanets & orbital moons', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Cosmic', 'VIP', 'Animated'], recommendedFor: ['event_ticket', 'gaming_asset', 'collectible_pfp'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'SuiNebula' },
  { slug: 'constellation', name: 'Constellation', categoryId: 'scenes_worlds', tagline: 'Animated luminous star-map neural networks', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Neural', 'Agentic', 'Animated'], recommendedFor: ['event_ticket', 'soulbound_badge', 'membership_pass'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'ZKMesh' },
  { slug: 'landscape', name: 'Landscape', categoryId: 'scenes_worlds', tagline: 'Animated atmospheric generative vistas & horizons', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Scenic', 'Art', 'Animated'], recommendedFor: ['event_ticket', 'collectible_pfp', 'custom'], defaultPaletteId: 'sui_cyan', sampleSeed: 'HorizonPass' },
  { slug: 'skyline', name: 'Skyline', categoryId: 'scenes_worlds', tagline: 'Stylized metropolitan skyline silhouettes for city events', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['City', 'Event Ticket'], recommendedFor: ['event_ticket', 'membership_pass'], defaultPaletteId: 'solar_amber', sampleSeed: 'LagosTechFest' },
  { slug: 'waves', name: 'Waves', categoryId: 'scenes_worlds', tagline: 'Animated liquid Sui-inspired flowing wave horizons', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Liquid', 'Sui', 'Animated'], recommendedFor: ['event_ticket', 'membership_pass', 'custom'], defaultPaletteId: 'sui_cyan', sampleSeed: 'SuiWave' },

  // 6. Abstract, Glass & Patterns (17)
  { slug: 'glass', name: 'Glass', categoryId: 'abstract_motion', tagline: 'Animated refractive frosted-glass gradients for sleek passes', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Glassmorphism', 'VIP', 'Animated'], recommendedFor: ['event_ticket', 'membership_pass', 'custom'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'LagosTechFest' },
  { slug: 'shapes', name: 'Shapes', categoryId: 'abstract_motion', tagline: 'Animated Bauhaus generative geometric compositions', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Generative', 'Ticket', 'Animated'], recommendedFor: ['event_ticket', 'membership_pass', 'custom'], defaultPaletteId: 'sui_cyan', sampleSeed: 'SummitPass' },
  { slug: 'blobs', name: 'Blobs', categoryId: 'abstract_motion', tagline: 'Animated organic morphing fluid color blobs', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Fluid', 'Modern', 'Animated'], recommendedFor: ['event_ticket', 'collectible_pfp', 'custom'], defaultPaletteId: 'nebula_rose', sampleSeed: 'FluidArt' },
  { slug: 'loops', name: 'Loops', categoryId: 'abstract_motion', tagline: 'Animated hypnotic kinetic ribbon loops', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Kinetic', 'Sleek', 'Animated'], recommendedFor: ['membership_pass', 'event_ticket'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'InfinityPass' },
  { slug: 'squircles', name: 'Squircles', categoryId: 'abstract_motion', tagline: 'Animated rounded-square tactile color mosaics', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Tactile', 'Animated'], recommendedFor: ['membership_pass', 'custom'], defaultPaletteId: 'sui_cyan', sampleSeed: 'TileVault' },
  { slug: 'rings', name: 'Rings', categoryId: 'abstract_motion', tagline: 'Orbital concentric rings ideal for credentials & vaults', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Orbital', 'Soulbound'], recommendedFor: ['soulbound_badge', 'membership_pass', 'event_ticket'], defaultPaletteId: 'emerald_matrix', sampleSeed: 'ProofOfAttend' },
  { slug: 'marbles', name: 'Marbles', categoryId: 'abstract_motion', tagline: 'Iridescent swirled glass marble gradients', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Iridescent', 'Luxury'], recommendedFor: ['membership_pass', 'event_ticket'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'ObsidianPass' },
  { slug: 'disco', name: 'Disco', categoryId: 'abstract_motion', tagline: 'Prismatic shimmering disco-tile light mosaics', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Party', 'Festival'], recommendedFor: ['event_ticket', 'collectible_pfp'], defaultPaletteId: 'nebula_rose', sampleSeed: 'AfterpartyVIP' },
  { slug: 'cutouts', name: 'Cutouts', categoryId: 'abstract_motion', tagline: 'Layered paper-cut Matisse-inspired abstract shapes', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Art', 'Editorial'], recommendedFor: ['collectible_pfp', 'custom'], defaultPaletteId: 'solar_amber', sampleSeed: 'GalleryDrop' },
  { slug: 'patchwork', name: 'Patchwork', categoryId: 'abstract_motion', tagline: 'Geometric quilt-grid textile artwork', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Pattern', 'Craft'], recommendedFor: ['custom', 'collectible_pfp'], defaultPaletteId: 'solar_amber', sampleSeed: 'QuiltArt' },
  { slug: 'shadows', name: 'Shadows', categoryId: 'abstract_motion', tagline: 'Architectural light-and-shadow minimalist compositions', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Architectural', 'Sleek'], recommendedFor: ['membership_pass', 'custom'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'Monolith01' },
  { slug: 'shape-grid', name: 'Shape Grid', categoryId: 'abstract_motion', tagline: 'Swiss modernist geometric grid tiles', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Swiss', 'Grid'], recommendedFor: ['event_ticket', 'custom'], defaultPaletteId: 'sui_cyan', sampleSeed: 'GridEdition' },
  { slug: 'slice', name: 'Slice', categoryId: 'abstract_motion', tagline: 'Diagonal razor-cut color block geometry', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Sharp', 'Dynamic'], recommendedFor: ['event_ticket', 'membership_pass'], defaultPaletteId: 'nebula_rose', sampleSeed: 'EdgePass' },
  { slug: 'stack', name: 'Stack', categoryId: 'abstract_motion', tagline: 'Layered elevation strata & card stacks', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Layered', 'Minimal'], recommendedFor: ['membership_pass', 'custom'], defaultPaletteId: 'emerald_matrix', sampleSeed: 'TierStack' },
  { slug: 'stripes', name: 'Stripes', categoryId: 'abstract_motion', tagline: 'Bold rhythmic stripe & optical band art', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Optical', 'Bold'], recommendedFor: ['event_ticket', 'custom'], defaultPaletteId: 'solar_amber', sampleSeed: 'BandPass' },
  { slug: 'triangles', name: 'Triangles', categoryId: 'abstract_motion', tagline: 'Low-poly faceted crystal triangle mosaics', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Low-Poly', 'Crystal'], recommendedFor: ['gaming_asset', 'event_ticket'], defaultPaletteId: 'sui_cyan', sampleSeed: 'PrismShard' },
  { slug: 'weave', name: 'Weave', categoryId: 'abstract_motion', tagline: 'Interwoven geometric lattice patterns', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Lattice', 'Pattern'], recommendedFor: ['custom', 'soulbound_badge'], defaultPaletteId: 'emerald_matrix', sampleSeed: 'SuiLattice' },

  // 7. Badges, Glyphs & Monograms (4)
  { slug: 'glyphs', name: 'Glyphs', categoryId: 'badges_symbols', tagline: 'Runic & arcane symbolic sigil emblems', creator: 'Matt Houser', license: 'CC BY 4.0', vibeTags: ['Sigil', 'Credential'], recommendedFor: ['soulbound_badge', 'gaming_asset', 'membership_pass'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'ArcaneSeal' },
  { slug: 'identicon', name: 'Identicon', categoryId: 'badges_symbols', tagline: 'Cryptographic hash-grid emblems for on-chain proofs', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['On-Chain', 'Crypto'], recommendedFor: ['soulbound_badge', 'custom'], defaultPaletteId: 'sui_cyan', sampleSeed: 'ZKVerified' },
  { slug: 'icons', name: 'Icons', categoryId: 'badges_symbols', tagline: 'Minimal symbolic emblems & achievement medallions', creator: 'The Bootstrap Authors', license: 'MIT', vibeTags: ['Emblem', 'Award'], recommendedFor: ['soulbound_badge', 'event_ticket', 'membership_pass'], defaultPaletteId: 'solar_amber', sampleSeed: 'HackathonWinner' },
  { slug: 'initials', name: 'Initials', categoryId: 'badges_symbols', tagline: 'Luxury typographic monogram seals', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Monogram', 'VIP'], recommendedFor: ['membership_pass', 'soulbound_badge', 'event_ticket'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'SUI' },
];

export const DICEBEAR_STYLES: DiceBearStyleDescriptor[] = COMPACT_STYLES.map((s) => ({
  ...s,
  animated: Boolean(s.animated),
}));

const STYLE_MAP = new Map<string, DiceBearStyleDescriptor>(
  DICEBEAR_STYLES.map((s) => [s.slug, s])
);
const CATEGORY_MAP = new Map<string, DiceBearCategoryDescriptor>(
  DICEBEAR_CATEGORIES.map((c) => [c.id, c])
);
const PALETTE_MAP = new Map<string, DiceBearPalettePreset>(
  DICEBEAR_PALETTES.map((p) => [p.id, p])
);

export const ANIMATED_DICEBEAR_STYLES: DiceBearStyleSlug[] = DICEBEAR_STYLES.filter(
  (s) => s.animated
).map((s) => s.slug);

export function isValidDiceBearStyle(slug?: string | null): slug is DiceBearStyleSlug {
  if (!slug) return false;
  return STYLE_MAP.has(slug.trim().toLowerCase());
}

export function normalizeDiceBearStyle(slug?: string | null): DiceBearStyleSlug | null {
  if (!slug) return null;
  const key = slug.trim().toLowerCase().replace(/[\s_]+/g, '-');
  return STYLE_MAP.has(key) ? (key as DiceBearStyleSlug) : null;
}

export function getDiceBearStyle(slug: string): DiceBearStyleDescriptor | undefined {
  return STYLE_MAP.get(slug.trim().toLowerCase());
}

export function getDiceBearCategory(id: string): DiceBearCategoryDescriptor | undefined {
  return CATEGORY_MAP.get(id.trim().toLowerCase());
}

export function getDiceBearPalette(id?: string | null): DiceBearPalettePreset {
  if (id && PALETTE_MAP.has(id)) return PALETTE_MAP.get(id)!;
  return DICEBEAR_PALETTES[0]!;
}

export function recommendDiceBearStylesForTemplate(
  templateKind: NftTemplateKind = 'collectible_pfp'
): DiceBearStyleSlug[] {
  const orderedMap: Record<NftTemplateKind, DiceBearStyleSlug[]> = {
    collectible_pfp: ['voxel-art', 'adventurer', 'cats', 'gaze-3d', 'lorelei', 'jonna'],
    event_ticket: ['glass', 'planets', 'constellation', 'skyline', 'shapes', 'waves'],
    membership_pass: ['glass', 'cameo', 'marbles', 'loops', 'initials', 'glyphs'],
    gaming_asset: ['voxel-bot', 'voxel-art', 'pixelbot', 'pixel-art', 'critters', 'bottts'],
    soulbound_badge: ['constellation', 'glyphs', 'rings', 'identicon', 'icons', 'initials'],
    custom: ['gaze-3d', 'glass', 'voxel-bot', 'blobs', 'shapes', 'constellation'],
  };
  return orderedMap[templateKind] || orderedMap.collectible_pfp;
}

export function sanitizeSeed(raw?: string | null, fallback = 'iwallet-nft'): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9._\-\s#]/g, '')
    .replace(/\s+/g, '-')
    .slice(0, 64);
  return cleaned || fallback;
}

export function buildDiceBearUrl(opts: {
  style: DiceBearStyleSlug;
  seed: string;
  format?: DiceBearFormat;
  animated?: boolean;
  animationSpeed?: number;
  backgroundColor?: string;
  backgroundFill?: DiceBearBackgroundFill;
  paletteId?: string;
  borderRadius?: number;
}): string {
  const format: DiceBearFormat = opts.format === 'png' ? 'png' : 'svg';
  const styleDesc = getDiceBearStyle(opts.style);
  const palette = opts.paletteId ? getDiceBearPalette(opts.paletteId) : undefined;
  const bg = (opts.backgroundColor ?? palette?.backgroundColor ?? '').trim();
  const bgFill: DiceBearBackgroundFill = opts.backgroundFill ?? palette?.backgroundFill ?? 'linear';
  const params = new URLSearchParams();
  params.set('seed', sanitizeSeed(opts.seed));

  if (bg && bg !== 'transparent') {
    const cleanHexList = bg
      .split(',')
      .map((h) => h.trim().replace(/^#/, ''))
      .filter((h) => /^[0-9a-fA-F]{6}$/.test(h));
    if (cleanHexList.length > 0) {
      for (const hex of cleanHexList) {
        params.append('backgroundColor', hex);
      }
      if (cleanHexList.length >= 2 && (bgFill === 'linear' || bgFill === 'radial')) {
        params.set('backgroundColorFill', bgFill);
      }
    }
  }
  if (typeof opts.borderRadius === 'number' && opts.borderRadius >= 0 && opts.borderRadius <= 50) {
    params.set('borderRadius', String(Math.round(opts.borderRadius)));
  }

  // DiceBear 11.x native CSS SVG animation on the 22 animated styles (default ON for SVG).
  // Default animationSpeed=3 so subtle 7s–20s idle loops move visibly on first glance.
  const shouldAnimate =
    format === 'svg' && Boolean(styleDesc?.animated) && opts.animated !== false;
  if (shouldAnimate) {
    params.set('animation', 'true');
    const speed =
      typeof opts.animationSpeed === 'number' &&
      Number.isFinite(opts.animationSpeed) &&
      opts.animationSpeed >= 0.1 &&
      opts.animationSpeed <= 10
        ? opts.animationSpeed
        : 3;
    params.set('animationSpeed', String(speed));
  }

  return `${DICEBEAR_BASE_URL}/${opts.style}/${format}?${params.toString()}`;
}

function hasBalancedSvgGroupTags(fragment: string): boolean {
  let depth = 0;
  const tagRe = /<\/?g\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(fragment)) !== null) {
    const token = match[0];
    if (token.startsWith('</')) {
      depth -= 1;
      if (depth < 0) return false;
    } else if (!token.endsWith('/>')) {
      depth += 1;
    }
  }
  return depth === 0;
}

/**
 * Unwraps DiceBear's `@media (prefers-reduced-motion:no-preference){...}` wrapper so animated
 * SVGs still animate on OS desktops configured with reduced motion, and adds a gentle continuous
 * floating motion ONLY after `</defs>` so `<clipPath>` / `<defs>` XML is never altered.
 */
export function unwrapDiceBearReducedMotionSvg(svgText: string): string {
  const raw = String(svgText || '');
  if (!raw.includes('<svg')) return raw;

  let out = raw.replace(
    /<style>\s*@media\s*\(\s*prefers-reduced-motion\s*:\s*no-preference\s*\)\s*\{([\s\S]*?)\}\s*<\/style>/gi,
    (_m, inner: string) => `<style>${inner}</style>`
  );

  if (!out.includes('iwNftFloat')) {
    const floatCss =
      '@keyframes iwNftFloat{0%,100%{transform:translateY(0px) scale(1)}50%{transform:translateY(-3.5px) scale(1.018)}}';
    if (out.includes('</style>')) {
      out = out.replace('</style>', `${floatCss}</style>`);
    } else if (out.includes('</defs>')) {
      out = out.replace('</defs>', `<style>${floatCss}</style></defs>`);
    } else {
      out = out.replace(/(<svg\b[^>]*>)/i, `$1<defs><style>${floatCss}</style></defs>`);
    }

    const defsCloseTag = '</defs>';
    const defsIdx = out.toLowerCase().lastIndexOf(defsCloseTag);
    if (defsIdx >= 0) {
      const head = out.slice(0, defsIdx + defsCloseTag.length);
      const body = out.slice(defsIdx + defsCloseTag.length);
      const outerMatch = body.match(
        /^(\s*<g\b[^>]*>\s*(?:<rect\b[^>]*\/>\s*)?)([\s\S]*?)(<\/g>\s*<\/svg>\s*)$/i
      );
      if (outerMatch && hasBalancedSvgGroupTags(outerMatch[2]!)) {
        out =
          head +
          `${outerMatch[1]}<g style="transform-origin:64px 64px;animation:iwNftFloat 2.8s ease-in-out infinite">${outerMatch[2]}</g>${outerMatch[3]}`;
      } else {
        out =
          head +
          body.replace(
            /^([\s\S]*?)(<\/svg>\s*)$/i,
            (_m, innerBody: string, svgClose: string) =>
              `<g style="transform-origin:64px 64px;animation:iwNftFloat 2.8s ease-in-out infinite">${innerBody}</g>${svgClose}`
          );
      }
    }
  }

  return out;
}

export function buildDiceBearEditionBatch(opts: {
  style: DiceBearStyleSlug;
  seedPrefix: string;
  count: number;
  startEdition?: number;
  format?: DiceBearFormat;
  animated?: boolean;
  backgroundColor?: string;
  backgroundFill?: DiceBearBackgroundFill;
  paletteId?: string;
}): string[] {
  const total = Math.max(1, Math.min(20, Math.floor(opts.count || 1)));
  const start = Math.max(1, Math.floor(opts.startEdition || 1));
  const prefix = sanitizeSeed(opts.seedPrefix, 'iwallet');
  const urls: string[] = [];
  for (let i = 0; i < total; i += 1) {
    const edition = start + i;
    urls.push(
      buildDiceBearUrl({
        style: opts.style,
        seed: `${prefix}-ed-${edition}`,
        format: opts.format,
        animated: opts.animated,
        backgroundColor: opts.backgroundColor,
        backgroundFill: opts.backgroundFill,
        paletteId: opts.paletteId,
      })
    );
  }
  return urls;
}

export function buildNftArtStudioPayload(input?: {
  templateKind?: NftTemplateKind;
  categoryId?: DiceBearCategoryId | 'recommended' | 'animated';
  style?: string;
  collectionName?: string;
  projectUrl?: string;
  intent?: 'launch' | 'mint';
  lockedCollectionStyle?: boolean;
  lockedCollectionName?: string;
  startEdition?: number;
  backgroundColor?: string;
  expressionPreset?: string;
  expressionMotion?: string;
  expressionSpeed?: number;
  expressionCustomFrames?: Array<Record<string, string>>;
  customImageUrls?: string[];
  seedPrefix?: string;
  quantity?: number;
  mode?: 'dicebear' | 'upload';
  format?: DiceBearFormat;
  animated?: boolean;
  paletteId?: string;
}): NftArtStudioPayload {
  const templateKind: NftTemplateKind = input?.templateKind || 'collectible_pfp';
  const format: DiceBearFormat = input?.format === 'png' ? 'png' : 'svg';
  const animated = input?.animated !== false;
  const recommendedStyles = recommendDiceBearStylesForTemplate(templateKind);
  const recommendedSet = new Set<DiceBearStyleSlug>(recommendedStyles);

  const normalizedStyle = normalizeDiceBearStyle(input?.style);
  const selectedStyle: DiceBearStyleSlug = normalizedStyle || recommendedStyles[0] || 'voxel-art';
  const styleDesc = getDiceBearStyle(selectedStyle) || DICEBEAR_STYLES[0]!;
  const matchedPaletteFromBg = input?.backgroundColor?.trim()
    ? DICEBEAR_PALETTES.find(
        (p) => p.backgroundColor.toLowerCase() === input.backgroundColor!.trim().toLowerCase()
      )?.id
    : undefined;
  const selectedPalette = getDiceBearPalette(
    input?.paletteId || matchedPaletteFromBg || styleDesc.defaultPaletteId
  );
  const seedPrefix = sanitizeSeed(
    input?.seedPrefix || input?.collectionName || styleDesc.sampleSeed,
    'iwallet-genesis'
  );
  const quantity = Math.max(1, Math.min(10, Math.floor(Number(input?.quantity || 4))));

  const selectedCategoryId: DiceBearCategoryId | 'recommended' | 'animated' =
    input?.categoryId === 'recommended' || input?.categoryId === 'animated'
      ? input.categoryId
      : input?.categoryId && CATEGORY_MAP.has(input.categoryId)
        ? input.categoryId
        : normalizedStyle
          ? styleDesc.categoryId
          : 'recommended';

  const categories = DICEBEAR_CATEGORIES.map((cat) => {
    const catStyles = DICEBEAR_STYLES.filter((s) => s.categoryId === cat.id).map((s) => {
      const p = getDiceBearPalette(s.defaultPaletteId);
      return {
        ...s,
        previewUrl: buildDiceBearUrl({
          style: s.slug,
          seed: `${seedPrefix}-${s.slug}`,
          format,
          animated,
          backgroundColor: p.backgroundColor,
          backgroundFill: p.backgroundFill,
        }),
        isAgentPick: recommendedSet.has(s.slug),
      };
    });
    const coverDesc = getDiceBearStyle(cat.coverStyle) || catStyles[0]!;
    const coverPal = getDiceBearPalette(coverDesc.defaultPaletteId);
    return {
      ...cat,
      styleCount: catStyles.length,
      animatedCount: catStyles.filter((s) => s.animated).length,
      previewUrl: buildDiceBearUrl({
        style: cat.coverStyle,
        seed: `${seedPrefix}-${cat.id}`,
        format: 'svg',
        animated: false,
        backgroundColor: coverPal.backgroundColor,
        backgroundFill: coverPal.backgroundFill,
      }),
      styles: catStyles,
    };
  });

  const editionPreviewUrls = buildDiceBearEditionBatch({
    style: selectedStyle,
    seedPrefix,
    count: Math.max(4, Math.min(6, quantity)),
    startEdition: 1,
    format,
    animated,
    backgroundColor: selectedPalette.backgroundColor,
    backgroundFill: selectedPalette.backgroundFill,
  });

  const templateNoteMap: Record<NftTemplateKind, string> = {
    collectible_pfp:
      'Curated animated 3D Voxel Art, Gaze 3D, Cats, Adventurer & Lorelei styles from all 69 DiceBear 11.x collections.',
    event_ticket:
      'Curated animated Glass, Planets, Constellation, Skyline & Waves passes from all 69 DiceBear 11.x styles.',
    membership_pass:
      'Curated refractive Glass, Cameo, Marbles, animated Loops & Monograms from all 69 DiceBear 11.x styles.',
    gaming_asset:
      'Curated animated Voxel Bot, Voxel Art, Pixelbot, Critters & 8-bit Pixel Art from all 69 DiceBear 11.x styles.',
    soulbound_badge:
      'Curated animated Constellation, runic Glyphs, Rings, Identicons & Medals from all 69 DiceBear 11.x styles.',
    custom:
      'All 69 official DiceBear 11.x styles (including 22 animated SVG styles) across 7 categories—or upload your own collection.',
  };

  const customImageUrls = Array.isArray(input?.customImageUrls)
    ? input.customImageUrls
        .map((u) => String(u || '').trim())
        .filter((u) => /^https?:\/\//i.test(u))
        .slice(0, 20)
    : [];

  return {
    kind: 'nft_art_studio',
    studioId: `art-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    dicebearVersion: DICEBEAR_API_VERSION,
    mode: input?.mode === 'upload' ? 'upload' : 'dicebear',
    ...(input?.intent ? { intent: input.intent } : {}),
    ...(input?.lockedCollectionStyle ? { lockedCollectionStyle: true } : {}),
    ...(input?.lockedCollectionName?.trim()
      ? { lockedCollectionName: input.lockedCollectionName.trim() }
      : {}),
    ...(typeof input?.startEdition === 'number' && input.startEdition >= 1
      ? { startEdition: Math.floor(input.startEdition) }
      : {}),
    ...(input?.backgroundColor?.trim() ? { backgroundColor: input.backgroundColor.trim() } : {}),
    ...(input?.expressionPreset ? { expressionPreset: input.expressionPreset } : {}),
    ...(input?.expressionMotion ? { expressionMotion: input.expressionMotion } : {}),
    ...(typeof input?.expressionSpeed === 'number' ? { expressionSpeed: input.expressionSpeed } : {}),
    ...(Array.isArray(input?.expressionCustomFrames) && input.expressionCustomFrames.length >= 2
      ? { expressionCustomFrames: input.expressionCustomFrames.slice(0, 6) }
      : {}),
    ...(customImageUrls.length > 0 ? { customImageUrls } : {}),
    templateKind,
    ...(input?.collectionName?.trim() ? { collectionName: input.collectionName.trim() } : {}),
    ...(input?.projectUrl?.trim() ? { projectUrl: input.projectUrl.trim() } : {}),
    seedPrefix,
    quantity,
    format,
    animated,
    selectedCategoryId,
    selectedStyle,
    selectedPaletteId: selectedPalette.id,
    agentRecommendationNote: templateNoteMap[templateKind],
    recommendedStyles,
    totalCategories: categories.length,
    totalStyles: DICEBEAR_STYLES.length,
    animatedCount: ANIMATED_DICEBEAR_STYLES.length,
    categories,
    palettes: DICEBEAR_PALETTES,
    editionPreviewUrls,
  };
}
