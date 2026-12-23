import { normalizeBackendOrigin } from './backendUrl';

export const DICEBEAR_API_VERSION = '11.x';
export const DICEBEAR_BASE_URL = `https://api.dicebear.com/${DICEBEAR_API_VERSION}`;

function resolveDiceBearPreviewBaseUrl(): string {
  const envOrigin = normalizeBackendOrigin(process.env.NEXT_PUBLIC_BACKEND_URL || '');
  if (envOrigin) {
    return `${envOrigin.replace(/\/$/, '')}/api/nft-studio/art/dicebear`;
  }
  if (typeof window !== 'undefined') {
    const host = window.location.hostname;
    if (host === 'localhost' || host === '127.0.0.1') {
      return `${window.location.protocol}//${host}:3001/api/nft-studio/art/dicebear`;
    }
    return '/api/nft-studio/art/dicebear';
  }
  return DICEBEAR_BASE_URL;
}

export function resolveDiceBearExpressionBaseUrl(): string {
  const envOrigin = normalizeBackendOrigin(process.env.NEXT_PUBLIC_BACKEND_URL || '');
  if (envOrigin) {
    return `${envOrigin.replace(/\/$/, '')}/api/nft-studio/art/dicebear-expression`;
  }
  if (typeof window !== 'undefined') {
    const host = window.location.hostname;
    if (host === 'localhost' || host === '127.0.0.1') {
      return `${window.location.protocol}//${host}:3001/api/nft-studio/art/dicebear-expression`;
    }
    return '/api/nft-studio/art/dicebear-expression';
  }
  return `${DICEBEAR_BASE_URL}`;
}

export type ExpressionAnimationPresetId =
  | 'wink_smile'
  | 'blink_chill'
  | 'talk_sing'
  | 'surprised_laugh'
  | 'love_struck'
  | 'cool_vibe'
  | 'mood_swing';

export type ExpressionMotionMode = 'groove' | 'nod' | 'bounce' | 'still';

export interface ExpressionPresetClient {
  id: ExpressionAnimationPresetId;
  name: string;
  emoji: string;
  tagline: string;
  defaultMotion: ExpressionMotionMode;
}

export interface StyleExpressionTraitClient {
  param: string;
  label: string;
  options: Array<{ value: string; label: string }>;
}

export const EXPRESSION_ANIMATION_PRESETS_CLIENT: ExpressionPresetClient[] = [
  {
    id: 'wink_smile',
    name: 'Wink & Smile',
    emoji: '😉',
    tagline: 'Warm smile into a cheeky wink and twinkle',
    defaultMotion: 'groove',
  },
  {
    id: 'blink_chill',
    name: 'Natural Blink',
    emoji: '👀',
    tagline: 'Lifelike idle gaze with crisp eye blinks',
    defaultMotion: 'groove',
  },
  {
    id: 'talk_sing',
    name: 'Talk & Vibe',
    emoji: '🗣️',
    tagline: 'Animated lip-sync mouth movement with expressive brows',
    defaultMotion: 'nod',
  },
  {
    id: 'surprised_laugh',
    name: 'Shock → LOL',
    emoji: '😮',
    tagline: 'Wide-eyed shock bursting into a laugh',
    defaultMotion: 'bounce',
  },
  {
    id: 'love_struck',
    name: 'Heart-Eyes',
    emoji: '😍',
    tagline: 'Turns heart-eyed / starstruck with a happy grin',
    defaultMotion: 'bounce',
  },
  {
    id: 'cool_vibe',
    name: 'Cool & Sassy',
    emoji: '😎',
    tagline: 'Confident smirk, shades & cheeky wink',
    defaultMotion: 'groove',
  },
  {
    id: 'mood_swing',
    name: 'Mood Swing',
    emoji: '🎭',
    tagline: '4-mood rollercoaster (happy → shock → fierce → LOL)',
    defaultMotion: 'nod',
  },
];

export const EXPRESSION_MOTION_MODES_CLIENT: Array<{
  id: ExpressionMotionMode;
  label: string;
  emoji: string;
}> = [
  { id: 'groove', label: 'Groove', emoji: '🌊' },
  { id: 'nod', label: 'Head Nod', emoji: '🎵' },
  { id: 'bounce', label: 'Bounce', emoji: '⚡' },
  { id: 'still', label: 'Face Only', emoji: '🎯' },
];

export const EXPRESSION_SUPPORTED_STYLES_CLIENT = new Set<DiceBearStyleSlug>([
  'avataaars',
  'avataaars-neutral',
  'adventurer',
  'adventurer-neutral',
  'lorelei',
  'lorelei-neutral',
  'micah',
  'big-smile',
  'fun-emoji',
  'open-peeps',
  'bottts',
  'bottts-neutral',
  'pixel-art',
  'pixel-art-neutral',
  'notionists',
  'notionists-neutral',
  'personas',
  'toon-head',
  'dylan',
  'miniavs',
  'big-ears',
  'big-ears-neutral',
  'croodles',
  'croodles-neutral',
  'jonna',
  'jonna-kids',
  'line-face',
  'shape-face',
  'initial-face',
]);

export function supportsFaceExpressionAnimationClient(style?: string | null): boolean {
  if (!style) return false;
  return EXPRESSION_SUPPORTED_STYLES_CLIENT.has(style as DiceBearStyleSlug);
}

export type DiceBearFormat = 'svg' | 'png';
export type DiceBearBackgroundFill = 'solid' | 'linear' | 'radial';

export type NftTemplateKindClient =
  | 'collectible_pfp'
  | 'event_ticket'
  | 'membership_pass'
  | 'gaming_asset'
  | 'soulbound_badge'
  | 'custom';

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
  backgroundColor: string;
  backgroundFill: DiceBearBackgroundFill;
  swatchCss: string;
}

export interface DiceBearCategoryClient {
  id: DiceBearCategoryId;
  name: string;
  shortName: string;
  icon: string;
  tagline: string;
  accentHex: string;
  coverStyle: DiceBearStyleSlug;
}

export interface DiceBearStyleClient {
  slug: DiceBearStyleSlug;
  name: string;
  categoryId: DiceBearCategoryId;
  tagline: string;
  creator: string;
  license: string;
  animated: boolean;
  vibeTags: string[];
  recommendedFor: NftTemplateKindClient[];
  defaultPaletteId: string;
  sampleSeed: string;
}

export interface UploadedArtAssetClient {
  id: string;
  filename: string;
  url: string;
  mimeType: string;
  sizeBytes: number;
  storageProvider?: 'cloudflare' | 'supabase' | 'local-fallback';
}

export interface NftArtworkSelection {
  mode: 'dicebear' | 'upload';
  collectionName?: string;
  templateKind?: NftTemplateKindClient;
  /** Optional custom company, startup, DAO, or project website URL stamped in Sui Display V2. */
  projectUrl?: string;
  dicebearStyle: DiceBearStyleSlug;
  dicebearCategory: DiceBearCategoryId;
  dicebearSeedPrefix: string;
  /** Exact user-selected DiceBear seeds per unit NFT when minting (Unit #1, Unit #2, ...). */
  dicebearEditionSeeds?: string[];
  dicebearPaletteId: string;
  dicebearBackground: string;
  dicebearFormat: DiceBearFormat;
  dicebearAnimated: boolean;
  expressionPreset?: ExpressionAnimationPresetId | null;
  expressionMotion?: ExpressionMotionMode;
  expressionSpeed?: number;
  expressionCustomFrames?: Array<Record<string, string>>;
  previewUrls: string[];
  uploadedAssets: UploadedArtAssetClient[];
  /** Exact user-selected uploaded image URLs per unit NFT when minting from uploaded collection. */
  selectedCustomImageUrls?: string[];
}

export interface SelectedNftArtworkClient {
  mode: 'dicebear' | 'upload';
  collectionName?: string | null;
  templateKind?: string | null;
  projectUrl?: string | null;
  dicebearStyle?: string | null;
  dicebearCategory?: string | null;
  dicebearSeedPrefix?: string | null;
  dicebearEditionSeeds?: string[];
  dicebearPaletteId?: string | null;
  dicebearBackground?: string | null;
  dicebearFormat?: DiceBearFormat | null;
  dicebearAnimated?: boolean;
  expressionPreset?: ExpressionAnimationPresetId | null;
  expressionMotion?: ExpressionMotionMode | null;
  expressionSpeed?: number | null;
  expressionCustomFrames?: Array<Record<string, string>>;
  customImageUrls?: string[];
}

export interface NftArtStudioPayloadClient {
  kind: 'nft_art_studio';
  studioId: string;
  dicebearVersion?: string;
  mode: 'dicebear' | 'upload';
  intent?: 'launch' | 'mint';
  lockedCollectionStyle?: boolean;
  lockedCollectionName?: string;
  startEdition?: number;
  backgroundColor?: string;
  expressionPreset?: ExpressionAnimationPresetId;
  expressionMotion?: ExpressionMotionMode;
  expressionSpeed?: number;
  expressionCustomFrames?: Array<Record<string, string>>;
  customImageUrls?: string[];
  templateKind: NftTemplateKindClient;
  collectionName?: string;
  projectUrl?: string;
  seedPrefix: string;
  quantity: number;
  format: DiceBearFormat;
  animated?: boolean;
  selectedCategoryId: DiceBearCategoryId | 'recommended' | 'animated';
  selectedStyle: DiceBearStyleSlug;
  selectedPaletteId: string;
  agentRecommendationNote: string;
  recommendedStyles: DiceBearStyleSlug[];
  totalCategories?: number;
  totalStyles?: number;
  animatedCount?: number;
  categories?: Array<any>;
  palettes?: DiceBearPalettePreset[];
  editionPreviewUrls?: string[];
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

export const DICEBEAR_CATEGORIES: DiceBearCategoryClient[] = [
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

interface CompactStyle {
  slug: DiceBearStyleSlug;
  name: string;
  categoryId: DiceBearCategoryId;
  tagline: string;
  creator: string;
  license: string;
  animated?: boolean;
  vibeTags: string[];
  recommendedFor: NftTemplateKindClient[];
  defaultPaletteId: string;
  sampleSeed: string;
}

const COMPACT_STYLES: CompactStyle[] = [
  // 1. Characters & PFPs (14)
  { slug: 'adventurer', name: 'Adventurer', categoryId: 'characters', tagline: 'RPG vibrant cartoon explorers', creator: 'Lisa Wischofsky', license: 'CC BY 4.0', vibeTags: ['PFP', 'RPG'], recommendedFor: ['collectible_pfp', 'gaming_asset'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'SuiExplorer' },
  { slug: 'avataaars', name: 'Avataaars', categoryId: 'characters', tagline: 'Iconic modular vector avatars', creator: 'Pablo Stanley', license: "Artist's terms", vibeTags: ['Classic', 'Community'], recommendedFor: ['collectible_pfp', 'membership_pass'], defaultPaletteId: 'sui_cyan', sampleSeed: 'GenesisHolder' },
  { slug: 'big-ears', name: 'Big Ears', categoryId: 'characters', tagline: 'Warm whimsical illustrated characters', creator: 'The Visual Team', license: 'CC BY 4.0', vibeTags: ['Whimsical', 'PFP'], recommendedFor: ['collectible_pfp'], defaultPaletteId: 'solar_amber', sampleSeed: 'StoryTeller' },
  { slug: 'big-smile', name: 'Big Smile', categoryId: 'characters', tagline: 'High-contrast upbeat character art', creator: 'Ashley Seo', license: 'CC BY 4.0', vibeTags: ['Upbeat', 'Social'], recommendedFor: ['event_ticket', 'collectible_pfp'], defaultPaletteId: 'solar_amber', sampleSeed: 'VIPGuest' },
  { slug: 'cameo', name: 'Cameo', categoryId: 'characters', tagline: 'Sculpted vintage silhouette portraits', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Luxury', 'Pass'], recommendedFor: ['membership_pass', 'collectible_pfp'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'FoundersVault' },
  { slug: 'dylan', name: 'Dylan', categoryId: 'characters', tagline: 'Vibrant graphic-novel portraits', creator: 'Natalia Spivak', license: 'CC BY 4.0', vibeTags: ['Graphic', 'Bold'], recommendedFor: ['collectible_pfp', 'event_ticket'], defaultPaletteId: 'nebula_rose', sampleSeed: 'MainstagePass' },
  { slug: 'jonna', name: 'Jonna', categoryId: 'characters', tagline: 'Clean contemporary studio portraits', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Modern', 'PFP'], recommendedFor: ['collectible_pfp', 'membership_pass'], defaultPaletteId: 'sui_cyan', sampleSeed: 'SuiCreator' },
  { slug: 'jonna-kids', name: 'Jonna Kids', categoryId: 'characters', tagline: 'Playful junior character avatars', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Playful', 'Character'], recommendedFor: ['collectible_pfp'], defaultPaletteId: 'clean_pastel', sampleSeed: 'JuniorClub' },
  { slug: 'lorelei', name: 'Lorelei', categoryId: 'characters', tagline: 'Editorial pastel anime portraits', creator: 'Lisa Wischofsky', license: 'CC0 1.0', vibeTags: ['Aesthetic', 'Art'], recommendedFor: ['collectible_pfp'], defaultPaletteId: 'nebula_rose', sampleSeed: 'NovaMuse' },
  { slug: 'micah', name: 'Micah', categoryId: 'characters', tagline: 'Bold flat-vector character art', creator: 'Micah Lanier', license: 'CC BY 4.0', vibeTags: ['Vibrant', 'PFP'], recommendedFor: ['collectible_pfp', 'membership_pass'], defaultPaletteId: 'solar_amber', sampleSeed: 'FounderPass' },
  { slug: 'miniavs', name: 'Miniavs', categoryId: 'characters', tagline: 'Compact designer miniature icons', creator: 'Webpixels', license: 'CC BY 4.0', vibeTags: ['Compact', 'Vector'], recommendedFor: ['collectible_pfp', 'event_ticket'], defaultPaletteId: 'solar_amber', sampleSeed: 'FestivalVIP' },
  { slug: 'open-peeps', name: 'Open Peeps', categoryId: 'characters', tagline: 'Hand-drawn indie comic characters', creator: 'Pablo Stanley', license: 'CC0 1.0', vibeTags: ['Indie', 'Culture'], recommendedFor: ['collectible_pfp', 'custom'], defaultPaletteId: 'clean_pastel', sampleSeed: 'CreatorClub' },
  { slug: 'personas', name: 'Personas', categoryId: 'characters', tagline: 'Sleek geometric studio profiles', creator: 'Draftbit', license: 'CC BY 4.0', vibeTags: ['Studio', 'Identity'], recommendedFor: ['membership_pass', 'collectible_pfp'], defaultPaletteId: 'sui_cyan', sampleSeed: 'SuiArchitect' },
  { slug: 'toon-head', name: 'Toon Head', categoryId: 'characters', tagline: 'Bold arcade cartoon characters', creator: 'Johan Melin', license: 'CC BY 4.0', vibeTags: ['Arcade', 'Fun'], recommendedFor: ['collectible_pfp', 'gaming_asset'], defaultPaletteId: 'solar_amber', sampleSeed: 'TurboHero' },

  // 2. Bots, Voxel 3D & Pixel (7)
  { slug: 'voxel-bot', name: 'Voxel Bot', categoryId: 'bots_voxel_pixel', tagline: 'Animated isometric 3D cyber-bots', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['3D Voxel', 'AI'], recommendedFor: ['gaming_asset', 'collectible_pfp', 'custom'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'AgentCore01' },
  { slug: 'voxel-art', name: 'Voxel Art', categoryId: 'bots_voxel_pixel', tagline: 'Animated 3D cube-voxel RPG heroes', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['3D Voxel', 'Gaming'], recommendedFor: ['gaming_asset', 'collectible_pfp'], defaultPaletteId: 'sui_cyan', sampleSeed: 'VoxelHero' },
  { slug: 'pixelbot', name: 'Pixelbot', categoryId: 'bots_voxel_pixel', tagline: 'Animated retro arcade cyber-bots', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Pixel', 'Bot'], recommendedFor: ['gaming_asset', 'collectible_pfp'], defaultPaletteId: 'emerald_matrix', sampleSeed: 'BitDroid' },
  { slug: 'bottts', name: 'Bottts', categoryId: 'bots_voxel_pixel', tagline: 'Futuristic AI droid collectibles', creator: 'Pablo Stanley', license: "Artist's terms", vibeTags: ['AI', 'Sci-Fi'], recommendedFor: ['gaming_asset', 'collectible_pfp', 'custom'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'AgentDroid01' },
  { slug: 'bottts-neutral', name: 'Bottts Neutral', categoryId: 'bots_voxel_pixel', tagline: 'Minimal visor-only droid badges', creator: 'Pablo Stanley', license: "Artist's terms", vibeTags: ['Agentic', 'Minimal'], recommendedFor: ['gaming_asset', 'soulbound_badge'], defaultPaletteId: 'sui_cyan', sampleSeed: 'SentinelCore' },
  { slug: 'pixel-art', name: 'Pixel Art', categoryId: 'bots_voxel_pixel', tagline: '8-bit CryptoPunks-era RPG sprites', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['8-Bit', 'OG NFT'], recommendedFor: ['gaming_asset', 'collectible_pfp'], defaultPaletteId: 'emerald_matrix', sampleSeed: 'CyberRonin' },
  { slug: 'pixel-art-neutral', name: 'Pixel Neutral', categoryId: 'bots_voxel_pixel', tagline: 'Square retro pixel face tiles', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Retro', 'Tiles'], recommendedFor: ['gaming_asset', 'soulbound_badge'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'QuestRank' },

  // 3. Animals & Mascots (7)
  { slug: 'cats', name: 'Cats', categoryId: 'animals_mascots', tagline: 'Animated stylized feline avatars', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Animals', 'PFP'], recommendedFor: ['collectible_pfp', 'gaming_asset'], defaultPaletteId: 'nebula_rose', sampleSeed: 'SuiCat01' },
  { slug: 'dogs', name: 'Dogs', categoryId: 'animals_mascots', tagline: 'Animated playful canine avatars', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Animals', 'PFP'], recommendedFor: ['collectible_pfp', 'gaming_asset'], defaultPaletteId: 'solar_amber', sampleSeed: 'SuiHound01' },
  { slug: 'critters', name: 'Critters', categoryId: 'animals_mascots', tagline: 'Animated fantasy game companions', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Creatures', 'Gaming'], recommendedFor: ['gaming_asset', 'collectible_pfp'], defaultPaletteId: 'emerald_matrix', sampleSeed: 'CritterPet' },
  { slug: 'bears', name: 'Bears', categoryId: 'animals_mascots', tagline: 'Bold collectible bear mascots', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Animals', 'Mascot'], recommendedFor: ['collectible_pfp', 'membership_pass'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'VaultBear' },
  { slug: 'sprouts', name: 'Sprouts', categoryId: 'animals_mascots', tagline: 'Animated botanical nature spirits', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Nature', 'Cute'], recommendedFor: ['collectible_pfp', 'event_ticket'], defaultPaletteId: 'emerald_matrix', sampleSeed: 'EcoSprout' },
  { slug: 'moods', name: 'Moods', categoryId: 'animals_mascots', tagline: 'Animated expressive ambient orbs', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Expressive', 'Orb'], recommendedFor: ['collectible_pfp', 'event_ticket'], defaultPaletteId: 'nebula_rose', sampleSeed: 'AuraMood' },
  { slug: 'thumbs', name: 'Thumbs', categoryId: 'animals_mascots', tagline: 'Animated quirky thumb mascots', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Playful', 'Drop'], recommendedFor: ['collectible_pfp', 'custom'], defaultPaletteId: 'solar_amber', sampleSeed: 'LuckyMint' },

  // 4. Faces, Eyes & Sketch (15)
  { slug: 'gaze-3d', name: 'Gaze 3D', categoryId: 'sketch_faces', tagline: 'Animated 3D depth-layered eyes', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['3D', 'Agentic'], recommendedFor: ['collectible_pfp', 'gaming_asset', 'custom'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'OracleEye' },
  { slug: 'gaze', name: 'Gaze', categoryId: 'sketch_faces', tagline: 'Animated minimalist blinking eyes', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Minimal', 'Eyes'], recommendedFor: ['collectible_pfp', 'custom'], defaultPaletteId: 'sui_cyan', sampleSeed: 'WatchfulAI' },
  { slug: 'clay', name: 'Clay', categoryId: 'sketch_faces', tagline: 'Animated 3D claymorphic characters', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['3D Clay', 'Playful'], recommendedFor: ['collectible_pfp', 'event_ticket'], defaultPaletteId: 'solar_amber', sampleSeed: 'ClayDrop' },
  { slug: 'initial-face', name: 'Initial Face', categoryId: 'sketch_faces', tagline: 'Animated monogram expressive faces', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Monogram', 'Face'], recommendedFor: ['membership_pass', 'event_ticket'], defaultPaletteId: 'sui_cyan', sampleSeed: 'SUI' },
  { slug: 'fun-emoji', name: 'Fun Emoji', categoryId: 'sketch_faces', tagline: 'Expressive high-energy stickers', creator: 'Davis Uche', license: 'CC BY 4.0', vibeTags: ['Emoji', 'Meme'], recommendedFor: ['collectible_pfp', 'event_ticket'], defaultPaletteId: 'nebula_rose', sampleSeed: 'VibeCheck' },
  { slug: 'line-face', name: 'Line Face', categoryId: 'sketch_faces', tagline: 'Continuous-line designer faces', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Line Art', 'Minimal'], recommendedFor: ['membership_pass', 'collectible_pfp'], defaultPaletteId: 'clean_pastel', sampleSeed: 'GalleryLine' },
  { slug: 'shape-face', name: 'Shape Face', categoryId: 'sketch_faces', tagline: 'Playful Bauhaus geometric faces', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Bauhaus', 'Geo'], recommendedFor: ['collectible_pfp', 'custom'], defaultPaletteId: 'solar_amber', sampleSeed: 'GeoBuddy' },
  { slug: 'notionists', name: 'Notionists', categoryId: 'sketch_faces', tagline: 'High-contrast ink creator portraits', creator: 'Zoish', license: 'CC0 1.0', vibeTags: ['Editorial', 'Ink'], recommendedFor: ['collectible_pfp', 'membership_pass'], defaultPaletteId: 'clean_pastel', sampleSeed: 'BuilderGuild' },
  { slug: 'notionists-neutral', name: 'Notion Neutral', categoryId: 'sketch_faces', tagline: 'Monochrome editorial expressions', creator: 'Zoish', license: 'CC0 1.0', vibeTags: ['Monochrome', 'Sleek'], recommendedFor: ['membership_pass', 'soulbound_badge'], defaultPaletteId: 'clean_pastel', sampleSeed: 'VerifiedMember' },
  { slug: 'croodles', name: 'Croodles', categoryId: 'sketch_faces', tagline: 'Playful hand-sketched doodles', creator: 'vijay verma', license: 'CC BY 4.0', vibeTags: ['Doodle', 'Indie'], recommendedFor: ['collectible_pfp', 'custom'], defaultPaletteId: 'clean_pastel', sampleSeed: 'SketchMint' },
  { slug: 'croodles-neutral', name: 'Croodles Neutral', categoryId: 'sketch_faces', tagline: 'Minimal hand-drawn faces', creator: 'vijay verma', license: 'CC BY 4.0', vibeTags: ['Sketch', 'Minimal'], recommendedFor: ['custom', 'collectible_pfp'], defaultPaletteId: 'clean_pastel', sampleSeed: 'DoodlePass' },
  { slug: 'adventurer-neutral', name: 'Adventurer Neutral', categoryId: 'sketch_faces', tagline: 'Clean RPG expression close-ups', creator: 'Lisa Wischofsky', license: 'CC BY 4.0', vibeTags: ['Clean', 'Avatar'], recommendedFor: ['gaming_asset', 'collectible_pfp'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'GuildScout' },
  { slug: 'avataaars-neutral', name: 'Avataaars Neutral', categoryId: 'sketch_faces', tagline: 'Minimal framed expressions', creator: 'Pablo Stanley', license: "Artist's terms", vibeTags: ['Minimal', 'Friendly'], recommendedFor: ['membership_pass'], defaultPaletteId: 'sui_cyan', sampleSeed: 'Member01' },
  { slug: 'big-ears-neutral', name: 'Big Ears Neutral', categoryId: 'sketch_faces', tagline: 'Expressive square portraits', creator: 'The Visual Team', license: 'CC BY 4.0', vibeTags: ['Soft', 'Character'], recommendedFor: ['collectible_pfp'], defaultPaletteId: 'clean_pastel', sampleSeed: 'Dreamer01' },
  { slug: 'lorelei-neutral', name: 'Lorelei Neutral', categoryId: 'sketch_faces', tagline: 'Soft artistic close-ups', creator: 'Lisa Wischofsky', license: 'CC0 1.0', vibeTags: ['Soft', 'Art'], recommendedFor: ['collectible_pfp', 'membership_pass'], defaultPaletteId: 'nebula_rose', sampleSeed: 'VelvetTier' },

  // 5. Worlds, Cosmic & Scenes (5)
  { slug: 'planets', name: 'Planets', categoryId: 'scenes_worlds', tagline: 'Animated exoplanets & orbital moons', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Cosmic', 'VIP'], recommendedFor: ['event_ticket', 'gaming_asset', 'collectible_pfp'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'SuiNebula' },
  { slug: 'constellation', name: 'Constellation', categoryId: 'scenes_worlds', tagline: 'Animated star-map neural networks', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Neural', 'Agentic'], recommendedFor: ['event_ticket', 'soulbound_badge', 'membership_pass'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'ZKMesh' },
  { slug: 'landscape', name: 'Landscape', categoryId: 'scenes_worlds', tagline: 'Animated generative vistas & horizons', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Scenic', 'Art'], recommendedFor: ['event_ticket', 'collectible_pfp', 'custom'], defaultPaletteId: 'sui_cyan', sampleSeed: 'HorizonPass' },
  { slug: 'skyline', name: 'Skyline', categoryId: 'scenes_worlds', tagline: 'Metropolitan city event skylines', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['City', 'Event'], recommendedFor: ['event_ticket', 'membership_pass'], defaultPaletteId: 'solar_amber', sampleSeed: 'LagosTechFest' },
  { slug: 'waves', name: 'Waves', categoryId: 'scenes_worlds', tagline: 'Animated liquid flowing Sui waves', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Liquid', 'Sui'], recommendedFor: ['event_ticket', 'membership_pass', 'custom'], defaultPaletteId: 'sui_cyan', sampleSeed: 'SuiWave' },

  // 6. Abstract, Glass & Patterns (17)
  { slug: 'glass', name: 'Glass', categoryId: 'abstract_motion', tagline: 'Animated frosted-glass VIP gradients', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Glass', 'VIP'], recommendedFor: ['event_ticket', 'membership_pass', 'custom'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'LagosTechFest' },
  { slug: 'shapes', name: 'Shapes', categoryId: 'abstract_motion', tagline: 'Animated Bauhaus generative geometry', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Generative', 'Ticket'], recommendedFor: ['event_ticket', 'membership_pass', 'custom'], defaultPaletteId: 'sui_cyan', sampleSeed: 'SummitPass' },
  { slug: 'blobs', name: 'Blobs', categoryId: 'abstract_motion', tagline: 'Animated organic morphing color blobs', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Fluid', 'Modern'], recommendedFor: ['event_ticket', 'collectible_pfp', 'custom'], defaultPaletteId: 'nebula_rose', sampleSeed: 'FluidArt' },
  { slug: 'loops', name: 'Loops', categoryId: 'abstract_motion', tagline: 'Animated hypnotic kinetic ribbons', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Kinetic', 'Sleek'], recommendedFor: ['membership_pass', 'event_ticket'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'InfinityPass' },
  { slug: 'squircles', name: 'Squircles', categoryId: 'abstract_motion', tagline: 'Animated rounded-square color tiles', creator: 'DiceBear', license: 'CC0 1.0', animated: true, vibeTags: ['Tactile', 'Tiles'], recommendedFor: ['membership_pass', 'custom'], defaultPaletteId: 'sui_cyan', sampleSeed: 'TileVault' },
  { slug: 'rings', name: 'Rings', categoryId: 'abstract_motion', tagline: 'Orbital rings for vaults & badges', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Orbital', 'Soulbound'], recommendedFor: ['soulbound_badge', 'membership_pass', 'event_ticket'], defaultPaletteId: 'emerald_matrix', sampleSeed: 'ProofOfAttend' },
  { slug: 'marbles', name: 'Marbles', categoryId: 'abstract_motion', tagline: 'Iridescent swirled glass gradients', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Iridescent', 'Luxury'], recommendedFor: ['membership_pass', 'event_ticket'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'ObsidianPass' },
  { slug: 'disco', name: 'Disco', categoryId: 'abstract_motion', tagline: 'Prismatic shimmering party mosaics', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Party', 'Festival'], recommendedFor: ['event_ticket', 'collectible_pfp'], defaultPaletteId: 'nebula_rose', sampleSeed: 'AfterpartyVIP' },
  { slug: 'cutouts', name: 'Cutouts', categoryId: 'abstract_motion', tagline: 'Paper-cut Matisse abstract shapes', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Art', 'Editorial'], recommendedFor: ['collectible_pfp', 'custom'], defaultPaletteId: 'solar_amber', sampleSeed: 'GalleryDrop' },
  { slug: 'patchwork', name: 'Patchwork', categoryId: 'abstract_motion', tagline: 'Geometric quilt-grid textile art', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Pattern', 'Craft'], recommendedFor: ['custom', 'collectible_pfp'], defaultPaletteId: 'solar_amber', sampleSeed: 'QuiltArt' },
  { slug: 'shadows', name: 'Shadows', categoryId: 'abstract_motion', tagline: 'Architectural light-and-shadow art', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Architectural', 'Sleek'], recommendedFor: ['membership_pass', 'custom'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'Monolith01' },
  { slug: 'shape-grid', name: 'Shape Grid', categoryId: 'abstract_motion', tagline: 'Swiss modernist geometric grid tiles', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Swiss', 'Grid'], recommendedFor: ['event_ticket', 'custom'], defaultPaletteId: 'sui_cyan', sampleSeed: 'GridEdition' },
  { slug: 'slice', name: 'Slice', categoryId: 'abstract_motion', tagline: 'Diagonal razor-cut block geometry', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Sharp', 'Dynamic'], recommendedFor: ['event_ticket', 'membership_pass'], defaultPaletteId: 'nebula_rose', sampleSeed: 'EdgePass' },
  { slug: 'stack', name: 'Stack', categoryId: 'abstract_motion', tagline: 'Layered elevation strata & cards', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Layered', 'Minimal'], recommendedFor: ['membership_pass', 'custom'], defaultPaletteId: 'emerald_matrix', sampleSeed: 'TierStack' },
  { slug: 'stripes', name: 'Stripes', categoryId: 'abstract_motion', tagline: 'Bold rhythmic optical band art', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Optical', 'Bold'], recommendedFor: ['event_ticket', 'custom'], defaultPaletteId: 'solar_amber', sampleSeed: 'BandPass' },
  { slug: 'triangles', name: 'Triangles', categoryId: 'abstract_motion', tagline: 'Low-poly faceted crystal mosaics', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Low-Poly', 'Crystal'], recommendedFor: ['gaming_asset', 'event_ticket'], defaultPaletteId: 'sui_cyan', sampleSeed: 'PrismShard' },
  { slug: 'weave', name: 'Weave', categoryId: 'abstract_motion', tagline: 'Interwoven geometric lattice art', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Lattice', 'Pattern'], recommendedFor: ['custom', 'soulbound_badge'], defaultPaletteId: 'emerald_matrix', sampleSeed: 'SuiLattice' },

  // 7. Badges, Glyphs & Monograms (4)
  { slug: 'glyphs', name: 'Glyphs', categoryId: 'badges_symbols', tagline: 'Runic & arcane symbolic sigils', creator: 'Matt Houser', license: 'CC BY 4.0', vibeTags: ['Sigil', 'Credential'], recommendedFor: ['soulbound_badge', 'gaming_asset', 'membership_pass'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'ArcaneSeal' },
  { slug: 'identicon', name: 'Identicon', categoryId: 'badges_symbols', tagline: 'Cryptographic hash-grid emblems', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['On-Chain', 'Proof'], recommendedFor: ['soulbound_badge', 'custom'], defaultPaletteId: 'sui_cyan', sampleSeed: 'ZKVerified' },
  { slug: 'icons', name: 'Icons', categoryId: 'badges_symbols', tagline: 'Minimal achievement medallions', creator: 'The Bootstrap Authors', license: 'MIT', vibeTags: ['Emblem', 'Award'], recommendedFor: ['soulbound_badge', 'event_ticket', 'membership_pass'], defaultPaletteId: 'solar_amber', sampleSeed: 'HackathonWinner' },
  { slug: 'initials', name: 'Initials', categoryId: 'badges_symbols', tagline: 'Luxury typographic monogram seals', creator: 'DiceBear', license: 'CC0 1.0', vibeTags: ['Monogram', 'VIP'], recommendedFor: ['membership_pass', 'soulbound_badge', 'event_ticket'], defaultPaletteId: 'obsidian_violet', sampleSeed: 'SUI' },
];

export const DICEBEAR_STYLES: DiceBearStyleClient[] = COMPACT_STYLES.map((s) => ({
  ...s,
  animated: Boolean(s.animated),
}));

export const ANIMATED_DICEBEAR_STYLES: DiceBearStyleClient[] = DICEBEAR_STYLES.filter(
  (s) => s.animated
);

export function recommendDiceBearStylesForTemplate(
  templateKind: NftTemplateKindClient = 'collectible_pfp'
): DiceBearStyleSlug[] {
  const map: Record<NftTemplateKindClient, DiceBearStyleSlug[]> = {
    collectible_pfp: ['voxel-art', 'adventurer', 'cats', 'gaze-3d', 'lorelei', 'jonna'],
    event_ticket: ['glass', 'planets', 'constellation', 'skyline', 'shapes', 'waves'],
    membership_pass: ['glass', 'cameo', 'marbles', 'loops', 'initials', 'glyphs'],
    gaming_asset: ['voxel-bot', 'voxel-art', 'pixelbot', 'pixel-art', 'critters', 'bottts'],
    soulbound_badge: ['constellation', 'glyphs', 'rings', 'identicon', 'icons', 'initials'],
    custom: ['gaze-3d', 'glass', 'voxel-bot', 'blobs', 'shapes', 'constellation'],
  };
  return map[templateKind] || map.collectible_pfp;
}

export function getDiceBearPalette(id?: string): DiceBearPalettePreset {
  return DICEBEAR_PALETTES.find((p) => p.id === id) || DICEBEAR_PALETTES[0]!;
}

export function getDiceBearStyle(slug?: string): DiceBearStyleClient {
  return DICEBEAR_STYLES.find((s) => s.slug === slug) || DICEBEAR_STYLES[0]!;
}

export function sanitizeSeedClient(raw?: string | null, fallback = 'iwallet-nft'): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9._\-\s#]/g, '')
    .replace(/\s+/g, '-')
    .slice(0, 64);
  return cleaned || fallback;
}

export function buildDiceBearUrlClient(opts: {
  style: DiceBearStyleSlug;
  seed: string;
  format?: DiceBearFormat;
  animated?: boolean;
  backgroundColor?: string;
  backgroundFill?: DiceBearBackgroundFill;
  paletteId?: string;
}): string {
  const format: DiceBearFormat = opts.format === 'png' ? 'png' : 'svg';
  const styleDesc = getDiceBearStyle(opts.style);
  const palette = opts.paletteId ? getDiceBearPalette(opts.paletteId) : undefined;
  const bg = (opts.backgroundColor ?? palette?.backgroundColor ?? '').trim();
  const bgFill: DiceBearBackgroundFill = opts.backgroundFill ?? palette?.backgroundFill ?? 'linear';
  const params = new URLSearchParams();
  params.set('seed', sanitizeSeedClient(opts.seed));

  if (bg && bg !== 'transparent') {
    const cleanHex = bg
      .split(',')
      .map((h) => h.trim().replace(/^#/, ''))
      .filter((h) => /^[0-9a-fA-F]{6}$/.test(h));
    if (cleanHex.length > 0) {
      for (const hex of cleanHex) {
        params.append('backgroundColor', hex);
      }
      if (cleanHex.length >= 2 && (bgFill === 'linear' || bgFill === 'radial')) {
        params.set('backgroundColorFill', bgFill);
      }
    }
  }
  if (format === 'svg' && styleDesc.animated && opts.animated !== false) {
    params.set('animation', 'true');
    params.set('animationSpeed', '3');
  }
  return `${resolveDiceBearPreviewBaseUrl()}/${opts.style}/${format}?${params.toString()}`;
}

export function buildDiceBearExpressionPreviewUrlClient(opts: {
  style: DiceBearStyleSlug;
  seed: string;
  preset?: ExpressionAnimationPresetId | null;
  customFrames?: Array<Record<string, string>> | null;
  motion?: ExpressionMotionMode;
  speed?: number;
  paletteId?: string;
  backgroundColor?: string;
  backgroundFill?: DiceBearBackgroundFill;
}): string {
  const palette = opts.paletteId ? getDiceBearPalette(opts.paletteId) : undefined;
  const bg = (opts.backgroundColor ?? palette?.backgroundColor ?? '').trim();
  const bgFill: DiceBearBackgroundFill = opts.backgroundFill ?? palette?.backgroundFill ?? 'linear';
  const params = new URLSearchParams();
  params.set('seed', sanitizeSeedClient(opts.seed));
  if (opts.preset) {
    params.set('preset', opts.preset);
  }
  if (opts.motion) {
    params.set('motion', opts.motion);
  }
  if (typeof opts.speed === 'number' && Number.isFinite(opts.speed)) {
    params.set('speed', String(Number(opts.speed.toFixed(2))));
  }
  if (Array.isArray(opts.customFrames) && opts.customFrames.length >= 2) {
    params.set('frames', JSON.stringify(opts.customFrames));
  }
  if (bg && bg !== 'transparent') {
    const cleanHex = bg
      .split(',')
      .map((h) => h.trim().replace(/^#/, ''))
      .filter((h) => /^[0-9a-fA-F]{6}$/.test(h));
    if (cleanHex.length > 0) {
      for (const hex of cleanHex) {
        params.append('backgroundColor', hex);
      }
      if (cleanHex.length >= 2 && (bgFill === 'linear' || bgFill === 'radial')) {
        params.set('backgroundColorFill', bgFill);
      }
    }
  }
  return `${resolveDiceBearExpressionBaseUrl()}/${opts.style}.svg?${params.toString()}`;
}

export function buildDiceBearEditionBatchClient(opts: {
  style: DiceBearStyleSlug;
  seedPrefix: string;
  count: number;
  format?: DiceBearFormat;
  animated?: boolean;
  paletteId?: string;
  backgroundColor?: string;
  backgroundFill?: DiceBearBackgroundFill;
  expressionPreset?: ExpressionAnimationPresetId | null;
  expressionMotion?: ExpressionMotionMode;
  expressionSpeed?: number;
  expressionCustomFrames?: Array<Record<string, string>> | null;
}): string[] {
  const total = Math.max(1, Math.min(10, Math.floor(opts.count || 4)));
  const prefix = sanitizeSeedClient(opts.seedPrefix, 'iwallet');
  const hasExpr =
    opts.format !== 'png' &&
    Boolean(opts.expressionPreset || (opts.expressionCustomFrames && opts.expressionCustomFrames.length >= 2));

  return Array.from({ length: total }, (_, idx) => {
    const seed = `${prefix}-ed-${idx + 1}`;
    if (hasExpr) {
      return buildDiceBearExpressionPreviewUrlClient({
        style: opts.style,
        seed,
        preset: opts.expressionPreset,
        customFrames: opts.expressionCustomFrames,
        motion: opts.expressionMotion,
        speed: opts.expressionSpeed,
        paletteId: opts.paletteId,
        backgroundColor: opts.backgroundColor,
        backgroundFill: opts.backgroundFill,
      });
    }
    return buildDiceBearUrlClient({
      style: opts.style,
      seed,
      format: opts.format,
      animated: opts.animated,
      paletteId: opts.paletteId,
      backgroundColor: opts.backgroundColor,
      backgroundFill: opts.backgroundFill,
    });
  });
}

export function resolveDiceBearDisplayUrl(rawUrl?: string | null): string {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  const dicebearPrefix = `${DICEBEAR_BASE_URL}/`;
  if (clean.startsWith(dicebearPrefix)) {
    const rest = clean.slice(dicebearPrefix.length);
    return `${resolveDiceBearPreviewBaseUrl()}/${rest}`;
  }
  return clean;
}

export function normalizeClientProjectUrl(raw?: string | null): string {
  let clean = String(raw || '').trim();
  if (!clean || clean.length > 300) return '';
  if (/^(?:javascript|data|vbscript|file|blob):/i.test(clean)) return '';
  if (!/^https?:\/\//i.test(clean)) {
    if (
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+(?::\d{2,5})?(?:\/[^\s]*)?$/i.test(
        clean
      )
    ) {
      clean = `https://${clean}`;
    } else {
      return '';
    }
  }
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === 'iwallet.sui' ||
      !host.includes('.')
    ) {
      return '';
    }
    return parsed.toString();
  } catch {
    return '';
  }
}

export function formatProjectUrlHost(raw?: string | null): string {
  const clean = normalizeClientProjectUrl(raw);
  if (!clean) return '';
  try {
    const parsed = new URL(clean);
    const host = parsed.hostname.replace(/^www\./i, '');
    const path = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/$/, '') : '';
    const label = `${host}${path}`;
    return label.length > 32 ? `${label.slice(0, 31)}…` : label;
  } catch {
    return '';
  }
}

export function getFallbackNftArtworkUrl(name?: string, templateKind?: string): string {
  const rec =
    recommendDiceBearStylesForTemplate(
      (templateKind as NftTemplateKindClient) || 'collectible_pfp'
    )[0] || 'glass';
  return buildDiceBearUrlClient({
    style: rec,
    seed: sanitizeSeedClient(name || 'iwallet-nft'),
    paletteId: 'obsidian_violet',
  });
}
