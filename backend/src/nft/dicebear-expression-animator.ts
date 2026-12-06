import dns from 'node:dns';
import https from 'node:https';
import {
  buildDiceBearUrl,
  DICEBEAR_BASE_URL,
  normalizeDiceBearStyle,
  type DiceBearBackgroundFill,
  type DiceBearStyleSlug,
} from './dicebear-catalog.js';
import { sanitizeSvgContent } from './nft-artwork-storage.service.js';

export type ExpressionAnimationPresetId =
  | 'wink_smile'
  | 'blink_chill'
  | 'talk_sing'
  | 'surprised_laugh'
  | 'love_struck'
  | 'cool_vibe'
  | 'mood_swing';

export type ExpressionMotionMode = 'groove' | 'nod' | 'bounce' | 'still';

export interface ExpressionFrameParams {
  /** DiceBear 11.x `*Variant` query params, e.g. `{ eyesVariant: 'wink', mouthVariant: 'twinkle' }`. */
  params: Record<string, string>;
  /** Relative frame weight (e.g. `3` for a long hold, `1` for a quick blink). */
  weight?: number;
  /** Human-readable label shown in studio UI. */
  label?: string;
}

export interface ExpressionPresetDescriptor {
  id: ExpressionAnimationPresetId;
  name: string;
  emoji: string;
  tagline: string;
  defaultMotion: ExpressionMotionMode;
  defaultCycleSec: number;
}

export interface StyleExpressionTraitOptions {
  style: DiceBearStyleSlug;
  /** Query parameter name -> available values on DiceBear 11.x */
  traits: Array<{
    param: string;
    label: string;
    options: Array<{ value: string; label: string }>;
  }>;
}

export const EXPRESSION_ANIMATION_PRESETS: ExpressionPresetDescriptor[] = [
  {
    id: 'wink_smile',
    name: 'Wink & Smile',
    emoji: '😉',
    tagline: 'Warm smile into a cheeky wink and twinkle',
    defaultMotion: 'groove',
    defaultCycleSec: 2.6,
  },
  {
    id: 'blink_chill',
    name: 'Natural Blink',
    emoji: '👀',
    tagline: 'Lifelike idle gaze with crisp eye blinks',
    defaultMotion: 'groove',
    defaultCycleSec: 3.0,
  },
  {
    id: 'talk_sing',
    name: 'Talk & Vibe',
    emoji: '🗣️',
    tagline: 'Animated lip-sync mouth movement with expressive brows',
    defaultMotion: 'nod',
    defaultCycleSec: 1.6,
  },
  {
    id: 'surprised_laugh',
    name: 'Shock → LOL',
    emoji: '😮',
    tagline: 'Calm look to wide-eyed shock, then bursts out laughing',
    defaultMotion: 'bounce',
    defaultCycleSec: 2.8,
  },
  {
    id: 'love_struck',
    name: 'Heart-Eyes',
    emoji: '😍',
    tagline: 'Turns heart-eyed / starstruck with an excited grin',
    defaultMotion: 'bounce',
    defaultCycleSec: 2.4,
  },
  {
    id: 'cool_vibe',
    name: 'Cool & Sassy',
    emoji: '😎',
    tagline: 'Confident smirk, eyebrow raise, shades & cheeky wink',
    defaultMotion: 'groove',
    defaultCycleSec: 2.8,
  },
  {
    id: 'mood_swing',
    name: 'Mood Swing',
    emoji: '🎭',
    tagline: 'Rapid-fire 4-mood rollercoaster (happy → shock → fierce → LOL)',
    defaultMotion: 'nod',
    defaultCycleSec: 3.2,
  },
];

export const EXPRESSION_MOTION_MODES: Array<{
  id: ExpressionMotionMode;
  label: string;
  emoji: string;
}> = [
  { id: 'groove', label: 'Smooth Groove', emoji: '🌊' },
  { id: 'nod', label: 'Head Nod', emoji: '🎵' },
  { id: 'bounce', label: 'Party Bounce', emoji: '⚡' },
  { id: 'still', label: 'Face Only', emoji: '🎯' },
];

const EXPRESSION_PRESET_ID_SET = new Set<string>(EXPRESSION_ANIMATION_PRESETS.map((p) => p.id));
const EXPRESSION_MOTION_SET = new Set<string>(EXPRESSION_MOTION_MODES.map((m) => m.id));

export function normalizeExpressionPreset(raw?: string | null): ExpressionAnimationPresetId | null {
  const clean = String(raw || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  return EXPRESSION_PRESET_ID_SET.has(clean) ? (clean as ExpressionAnimationPresetId) : null;
}

export function normalizeExpressionMotion(raw?: string | null): ExpressionMotionMode {
  const clean = String(raw || '').trim().toLowerCase();
  return EXPRESSION_MOTION_SET.has(clean) ? (clean as ExpressionMotionMode) : 'still';
}

export function clampExpressionSpeed(raw?: number | string | null): number {
  const n = Number(raw ?? 1);
  if (!Number.isFinite(n)) return 1;
  return Number(Math.max(0.4, Math.min(2.5, n)).toFixed(2));
}

/**
 * Curated expression trait definitions verified live against DiceBear 11.x `*Variant` query params.
 * Groups neutral variants with their parent style so every static face style maps cleanly.
 */
type StyleFamilyKey =
  | 'avataaars'
  | 'adventurer'
  | 'lorelei'
  | 'micah'
  | 'big-smile'
  | 'fun-emoji'
  | 'open-peeps'
  | 'bottts'
  | 'pixel-art'
  | 'notionists'
  | 'personas'
  | 'toon-head'
  | 'dylan'
  | 'miniavs'
  | 'big-ears'
  | 'croodles'
  | 'jonna'
  | 'line-face'
  | 'shape-face'
  | 'initial-face';

function resolveStyleFamily(style: DiceBearStyleSlug): StyleFamilyKey | null {
  switch (style) {
    case 'avataaars':
    case 'avataaars-neutral':
      return 'avataaars';
    case 'adventurer':
    case 'adventurer-neutral':
      return 'adventurer';
    case 'lorelei':
    case 'lorelei-neutral':
      return 'lorelei';
    case 'micah':
      return 'micah';
    case 'big-smile':
      return 'big-smile';
    case 'fun-emoji':
      return 'fun-emoji';
    case 'open-peeps':
      return 'open-peeps';
    case 'bottts':
    case 'bottts-neutral':
      return 'bottts';
    case 'pixel-art':
    case 'pixel-art-neutral':
      return 'pixel-art';
    case 'notionists':
    case 'notionists-neutral':
      return 'notionists';
    case 'personas':
      return 'personas';
    case 'toon-head':
      return 'toon-head';
    case 'dylan':
      return 'dylan';
    case 'miniavs':
      return 'miniavs';
    case 'big-ears':
    case 'big-ears-neutral':
      return 'big-ears';
    case 'croodles':
    case 'croodles-neutral':
      return 'croodles';
    case 'jonna':
    case 'jonna-kids':
      return 'jonna';
    case 'line-face':
      return 'line-face';
    case 'shape-face':
      return 'shape-face';
    case 'initial-face':
      return 'initial-face';
    default:
      return null;
  }
}

export const EXPRESSION_SUPPORTED_STYLES: DiceBearStyleSlug[] = [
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
];

export function supportsFaceExpressionAnimation(style: DiceBearStyleSlug): boolean {
  return resolveStyleFamily(style) !== null;
}

/**
 * Maps each (style family × expression preset) into authentic DiceBear 11.x `*Variant` frame sequences.
 */
const FAMILY_PRESET_FRAMES: Record<
  StyleFamilyKey,
  Record<ExpressionAnimationPresetId, ExpressionFrameParams[]>
> = {
  avataaars: {
    wink_smile: [
      { label: 'Smile', weight: 4, params: { eyesVariant: 'default', mouthVariant: 'smile', eyebrowsVariant: 'defaultNatural' } },
      { label: 'Wink', weight: 2, params: { eyesVariant: 'wink', mouthVariant: 'twinkle', eyebrowsVariant: 'raisedExcitedNatural' } },
      { label: 'Happy', weight: 3, params: { eyesVariant: 'happy', mouthVariant: 'smile', eyebrowsVariant: 'raisedExcitedNatural' } },
    ],
    blink_chill: [
      { label: 'Look', weight: 6, params: { eyesVariant: 'default', mouthVariant: 'twinkle', eyebrowsVariant: 'defaultNatural' } },
      { label: 'Blink', weight: 1, params: { eyesVariant: 'closed', mouthVariant: 'twinkle', eyebrowsVariant: 'defaultNatural' } },
      { label: 'Side Glance', weight: 4, params: { eyesVariant: 'side', mouthVariant: 'smile', eyebrowsVariant: 'defaultNatural' } },
      { label: 'Blink', weight: 1, params: { eyesVariant: 'closed', mouthVariant: 'smile', eyebrowsVariant: 'defaultNatural' } },
    ],
    talk_sing: [
      { label: 'Talk 1', weight: 2, params: { eyesVariant: 'default', mouthVariant: 'default', eyebrowsVariant: 'defaultNatural' } },
      { label: 'Talk Open', weight: 2, params: { eyesVariant: 'happy', mouthVariant: 'eating', eyebrowsVariant: 'raisedExcitedNatural' } },
      { label: 'Sing', weight: 2, params: { eyesVariant: 'wink', mouthVariant: 'smile', eyebrowsVariant: 'upDownNatural' } },
      { label: 'Exclaim', weight: 2, params: { eyesVariant: 'surprised', mouthVariant: 'screamOpen', eyebrowsVariant: 'raisedExcitedNatural' } },
    ],
    surprised_laugh: [
      { label: 'Calm', weight: 3, params: { eyesVariant: 'default', mouthVariant: 'default', eyebrowsVariant: 'defaultNatural' } },
      { label: 'Shock', weight: 3, params: { eyesVariant: 'surprised', mouthVariant: 'screamOpen', eyebrowsVariant: 'raisedExcitedNatural' } },
      { label: 'LOL', weight: 4, params: { eyesVariant: 'happy', mouthVariant: 'smile', eyebrowsVariant: 'raisedExcitedNatural' } },
    ],
    love_struck: [
      { label: 'Smile', weight: 3, params: { eyesVariant: 'default', mouthVariant: 'smile', eyebrowsVariant: 'defaultNatural' } },
      { label: 'Heart Eyes', weight: 4, params: { eyesVariant: 'hearts', mouthVariant: 'twinkle', eyebrowsVariant: 'raisedExcitedNatural' } },
      { label: 'Swoon', weight: 3, params: { eyesVariant: 'happy', mouthVariant: 'tongue', eyebrowsVariant: 'raisedExcitedNatural' } },
    ],
    cool_vibe: [
      { label: 'Cool', weight: 4, params: { eyesVariant: 'squint', mouthVariant: 'twinkle', eyebrowsVariant: 'upDownNatural' } },
      { label: 'Wink Wacky', weight: 3, params: { eyesVariant: 'winkWacky', mouthVariant: 'tongue', eyebrowsVariant: 'raisedExcitedNatural' } },
      { label: 'Smirk', weight: 3, params: { eyesVariant: 'side', mouthVariant: 'smile', eyebrowsVariant: 'flatNatural' } },
    ],
    mood_swing: [
      { label: 'Happy', weight: 2, params: { eyesVariant: 'happy', mouthVariant: 'smile', eyebrowsVariant: 'raisedExcitedNatural' } },
      { label: 'Shock', weight: 2, params: { eyesVariant: 'surprised', mouthVariant: 'screamOpen', eyebrowsVariant: 'raisedExcitedNatural' } },
      { label: 'Fierce', weight: 2, params: { eyesVariant: 'squint', mouthVariant: 'grimace', eyebrowsVariant: 'angryNatural' } },
      { label: 'Wacky', weight: 2, params: { eyesVariant: 'winkWacky', mouthVariant: 'tongue', eyebrowsVariant: 'upDownNatural' } },
    ],
  },

  'big-smile': {
    wink_smile: [
      { label: 'Normal', weight: 4, params: { eyesVariant: 'normal', mouthVariant: 'openedSmile' } },
      { label: 'Wink', weight: 2, params: { eyesVariant: 'winking', mouthVariant: 'kawaii' } },
      { label: 'Cheery', weight: 3, params: { eyesVariant: 'cheery', mouthVariant: 'teethSmile' } },
    ],
    blink_chill: [
      { label: 'Chill', weight: 6, params: { eyesVariant: 'normal', mouthVariant: 'kawaii' } },
      { label: 'Blink', weight: 1, params: { eyesVariant: 'sleepy', mouthVariant: 'kawaii' } },
      { label: 'Cheery', weight: 4, params: { eyesVariant: 'cheery', mouthVariant: 'openedSmile' } },
    ],
    talk_sing: [
      { label: 'Talk 1', weight: 2, params: { eyesVariant: 'normal', mouthVariant: 'kawaii' } },
      { label: 'Open', weight: 2, params: { eyesVariant: 'cheery', mouthVariant: 'openedSmile' } },
      { label: 'Teeth', weight: 2, params: { eyesVariant: 'winking', mouthVariant: 'teethSmile' } },
      { label: 'Gasp', weight: 2, params: { eyesVariant: 'starstruck', mouthVariant: 'gapSmile' } },
    ],
    surprised_laugh: [
      { label: 'Calm', weight: 3, params: { eyesVariant: 'normal', mouthVariant: 'unimpressed' } },
      { label: 'Whoa', weight: 3, params: { eyesVariant: 'confused', mouthVariant: 'openSad' } },
      { label: 'Big Laugh', weight: 4, params: { eyesVariant: 'cheery', mouthVariant: 'openedSmile' } },
    ],
    love_struck: [
      { label: 'Smile', weight: 3, params: { eyesVariant: 'normal', mouthVariant: 'kawaii' } },
      { label: 'Starstruck', weight: 4, params: { eyesVariant: 'starstruck', mouthVariant: 'openedSmile' } },
      { label: 'Wink', weight: 3, params: { eyesVariant: 'winking', mouthVariant: 'teethSmile' } },
    ],
    cool_vibe: [
      { label: 'Chill', weight: 4, params: { eyesVariant: 'sleepy', mouthVariant: 'awkwardSmile' } },
      { label: 'Wink', weight: 3, params: { eyesVariant: 'winking', mouthVariant: 'teethSmile' } },
      { label: 'Star', weight: 3, params: { eyesVariant: 'starstruck', mouthVariant: 'kawaii' } },
    ],
    mood_swing: [
      { label: 'Cheery', weight: 2, params: { eyesVariant: 'cheery', mouthVariant: 'openedSmile' } },
      { label: 'Confused', weight: 2, params: { eyesVariant: 'confused', mouthVariant: 'awkwardSmile' } },
      { label: 'Angry', weight: 2, params: { eyesVariant: 'angry', mouthVariant: 'unimpressed' } },
      { label: 'Starstruck', weight: 2, params: { eyesVariant: 'starstruck', mouthVariant: 'teethSmile' } },
    ],
  },

  'fun-emoji': {
    wink_smile: [
      { label: 'Cute', weight: 4, params: { eyesVariant: 'cute', mouthVariant: 'lilSmile' } },
      { label: 'Wink', weight: 2, params: { eyesVariant: 'wink', mouthVariant: 'wideSmile' } },
      { label: 'Grin', weight: 3, params: { eyesVariant: 'wink2', mouthVariant: 'smileTeeth' } },
    ],
    blink_chill: [
      { label: 'Open', weight: 6, params: { eyesVariant: 'cute', mouthVariant: 'lilSmile' } },
      { label: 'Blink', weight: 1, params: { eyesVariant: 'closed', mouthVariant: 'lilSmile' } },
      { label: 'Happy', weight: 4, params: { eyesVariant: 'plain', mouthVariant: 'cute' } },
      { label: 'Blink', weight: 1, params: { eyesVariant: 'closed2', mouthVariant: 'cute' } },
    ],
    talk_sing: [
      { label: 'Say 1', weight: 2, params: { eyesVariant: 'plain', mouthVariant: 'lilSmile' } },
      { label: 'Shout', weight: 2, params: { eyesVariant: 'cute', mouthVariant: 'shout' } },
      { label: 'LOL', weight: 2, params: { eyesVariant: 'wink', mouthVariant: 'smileLol' } },
      { label: 'Tongue', weight: 2, params: { eyesVariant: 'stars', mouthVariant: 'tongueOut' } },
    ],
    surprised_laugh: [
      { label: 'Calm', weight: 3, params: { eyesVariant: 'plain', mouthVariant: 'plain' } },
      { label: 'OMG', weight: 3, params: { eyesVariant: 'stars', mouthVariant: 'shout' } },
      { label: 'LOL', weight: 4, params: { eyesVariant: 'closed', mouthVariant: 'smileLol' } },
    ],
    love_struck: [
      { label: 'Cute', weight: 3, params: { eyesVariant: 'cute', mouthVariant: 'shy' } },
      { label: 'Love', weight: 4, params: { eyesVariant: 'love', mouthVariant: 'kissHeart' } },
      { label: 'Stars', weight: 3, params: { eyesVariant: 'stars', mouthVariant: 'wideSmile' } },
    ],
    cool_vibe: [
      { label: 'Shades', weight: 4, params: { eyesVariant: 'shades', mouthVariant: 'lilSmile' } },
      { label: 'Wink', weight: 3, params: { eyesVariant: 'wink', mouthVariant: 'tongueOut' } },
      { label: 'Drip', weight: 3, params: { eyesVariant: 'shades', mouthVariant: 'smileTeeth' } },
    ],
    mood_swing: [
      { label: 'Love', weight: 2, params: { eyesVariant: 'love', mouthVariant: 'wideSmile' } },
      { label: 'Shock', weight: 2, params: { eyesVariant: 'stars', mouthVariant: 'shout' } },
      { label: 'Pissed', weight: 2, params: { eyesVariant: 'pissed', mouthVariant: 'pissed' } },
      { label: 'LOL', weight: 2, params: { eyesVariant: 'wink2', mouthVariant: 'tongueOut' } },
    ],
  },

  'open-peeps': {
    wink_smile: [
      { label: 'Smile', weight: 4, params: { expressionVariant: 'smile' } },
      { label: 'Cheeky', weight: 2, params: { expressionVariant: 'cheeky' } },
      { label: 'Big Smile', weight: 3, params: { expressionVariant: 'smileBig' } },
    ],
    blink_chill: [
      { label: 'Calm', weight: 6, params: { expressionVariant: 'calm' } },
      { label: 'Eyes Closed', weight: 1, params: { expressionVariant: 'eyesClosed' } },
      { label: 'Smile', weight: 4, params: { expressionVariant: 'smile' } },
    ],
    talk_sing: [
      { label: 'Explain', weight: 2, params: { expressionVariant: 'explaining' } },
      { label: 'Smile', weight: 2, params: { expressionVariant: 'smile' } },
      { label: 'LOL', weight: 2, params: { expressionVariant: 'smileLOL' } },
      { label: 'Awe', weight: 2, params: { expressionVariant: 'awe' } },
    ],
    surprised_laugh: [
      { label: 'Calm', weight: 3, params: { expressionVariant: 'calm' } },
      { label: 'Awe', weight: 3, params: { expressionVariant: 'awe' } },
      { label: 'LOL', weight: 4, params: { expressionVariant: 'smileLOL' } },
    ],
    love_struck: [
      { label: 'Cute', weight: 3, params: { expressionVariant: 'cute' } },
      { label: 'Loving Grin', weight: 4, params: { expressionVariant: 'lovingGrin1' } },
      { label: 'Eating Happy', weight: 3, params: { expressionVariant: 'eatingHappy' } },
    ],
    cool_vibe: [
      { label: 'Driven', weight: 4, params: { expressionVariant: 'driven' } },
      { label: 'Cheeky', weight: 3, params: { expressionVariant: 'cheeky' } },
      { label: 'Grin', weight: 3, params: { expressionVariant: 'lovingGrin2' } },
    ],
    mood_swing: [
      { label: 'Smile', weight: 2, params: { expressionVariant: 'smileBig' } },
      { label: 'Awe', weight: 2, params: { expressionVariant: 'awe' } },
      { label: 'Suspicious', weight: 2, params: { expressionVariant: 'suspicious' } },
      { label: 'LOL', weight: 2, params: { expressionVariant: 'smileLOL' } },
    ],
  },

  'toon-head': {
    wink_smile: [
      { label: 'Happy', weight: 4, params: { eyesVariant: 'happy', mouthVariant: 'smile', eyebrowsVariant: 'happy' } },
      { label: 'Wink', weight: 2, params: { eyesVariant: 'wink', mouthVariant: 'laugh', eyebrowsVariant: 'raised' } },
      { label: 'Joy', weight: 3, params: { eyesVariant: 'happy', mouthVariant: 'laugh', eyebrowsVariant: 'happy' } },
    ],
    blink_chill: [
      { label: 'Chill', weight: 6, params: { eyesVariant: 'happy', mouthVariant: 'smile', eyebrowsVariant: 'neutral' } },
      { label: 'Blink', weight: 1, params: { eyesVariant: 'bow', mouthVariant: 'smile', eyebrowsVariant: 'neutral' } },
      { label: 'Wide', weight: 4, params: { eyesVariant: 'wide', mouthVariant: 'smile', eyebrowsVariant: 'happy' } },
    ],
    talk_sing: [
      { label: 'Smile', weight: 2, params: { eyesVariant: 'happy', mouthVariant: 'smile', eyebrowsVariant: 'neutral' } },
      { label: 'Laugh', weight: 2, params: { eyesVariant: 'wide', mouthVariant: 'laugh', eyebrowsVariant: 'raised' } },
      { label: 'Agape', weight: 2, params: { eyesVariant: 'wink', mouthVariant: 'agape', eyebrowsVariant: 'happy' } },
    ],
    surprised_laugh: [
      { label: 'Calm', weight: 3, params: { eyesVariant: 'humble', mouthVariant: 'smile', eyebrowsVariant: 'neutral' } },
      { label: 'Shock', weight: 3, params: { eyesVariant: 'wide', mouthVariant: 'agape', eyebrowsVariant: 'raised' } },
      { label: 'Laugh', weight: 4, params: { eyesVariant: 'happy', mouthVariant: 'laugh', eyebrowsVariant: 'happy' } },
    ],
    love_struck: [
      { label: 'Humble', weight: 3, params: { eyesVariant: 'humble', mouthVariant: 'smile', eyebrowsVariant: 'happy' } },
      { label: 'Wink', weight: 4, params: { eyesVariant: 'wink', mouthVariant: 'laugh', eyebrowsVariant: 'raised' } },
      { label: 'Joy', weight: 3, params: { eyesVariant: 'happy', mouthVariant: 'laugh', eyebrowsVariant: 'happy' } },
    ],
    cool_vibe: [
      { label: 'Bow', weight: 4, params: { eyesVariant: 'bow', mouthVariant: 'smile', eyebrowsVariant: 'neutral' } },
      { label: 'Wink', weight: 3, params: { eyesVariant: 'wink', mouthVariant: 'smile', eyebrowsVariant: 'raised' } },
      { label: 'Laugh', weight: 3, params: { eyesVariant: 'happy', mouthVariant: 'laugh', eyebrowsVariant: 'happy' } },
    ],
    mood_swing: [
      { label: 'Happy', weight: 2, params: { eyesVariant: 'happy', mouthVariant: 'laugh', eyebrowsVariant: 'happy' } },
      { label: 'Shock', weight: 2, params: { eyesVariant: 'wide', mouthVariant: 'agape', eyebrowsVariant: 'raised' } },
      { label: 'Angry', weight: 2, params: { eyesVariant: 'bow', mouthVariant: 'angry', eyebrowsVariant: 'angry' } },
      { label: 'Wink', weight: 2, params: { eyesVariant: 'wink', mouthVariant: 'smile', eyebrowsVariant: 'happy' } },
    ],
  },

  micah: {
    wink_smile: [
      { label: 'Smile', weight: 4, params: { eyesVariant: 'eyes', mouthVariant: 'smile', eyebrowsVariant: 'up' } },
      { label: 'Happy', weight: 3, params: { eyesVariant: 'smiling', mouthVariant: 'laughing', eyebrowsVariant: 'eyelashesUp' } },
      { label: 'Smirk', weight: 3, params: { eyesVariant: 'smilingShadow', mouthVariant: 'smirk', eyebrowsVariant: 'up' } },
    ],
    blink_chill: [
      { label: 'Look', weight: 6, params: { eyesVariant: 'eyes', mouthVariant: 'smile', eyebrowsVariant: 'up' } },
      { label: 'Squint', weight: 1, params: { eyesVariant: 'smiling', mouthVariant: 'smile', eyebrowsVariant: 'down' } },
      { label: 'Soft', weight: 4, params: { eyesVariant: 'eyesShadow', mouthVariant: 'smirk', eyebrowsVariant: 'up' } },
    ],
    talk_sing: [
      { label: 'Smile', weight: 2, params: { eyesVariant: 'eyes', mouthVariant: 'smile', eyebrowsVariant: 'up' } },
      { label: 'Open', weight: 2, params: { eyesVariant: 'round', mouthVariant: 'surprised', eyebrowsVariant: 'eyelashesUp' } },
      { label: 'Laugh', weight: 2, params: { eyesVariant: 'smiling', mouthVariant: 'laughing', eyebrowsVariant: 'up' } },
      { label: 'Pucker', weight: 2, params: { eyesVariant: 'eyesShadow', mouthVariant: 'pucker', eyebrowsVariant: 'down' } },
    ],
    surprised_laugh: [
      { label: 'Calm', weight: 3, params: { eyesVariant: 'eyes', mouthVariant: 'smirk', eyebrowsVariant: 'up' } },
      { label: 'Surprised', weight: 3, params: { eyesVariant: 'round', mouthVariant: 'surprised', eyebrowsVariant: 'eyelashesUp' } },
      { label: 'Laughing', weight: 4, params: { eyesVariant: 'smiling', mouthVariant: 'laughing', eyebrowsVariant: 'up' } },
    ],
    love_struck: [
      { label: 'Smile', weight: 3, params: { eyesVariant: 'eyesShadow', mouthVariant: 'smile', eyebrowsVariant: 'eyelashesUp' } },
      { label: 'Pucker', weight: 4, params: { eyesVariant: 'smiling', mouthVariant: 'pucker', eyebrowsVariant: 'eyelashesUp' } },
      { label: 'Laugh', weight: 3, params: { eyesVariant: 'smilingShadow', mouthVariant: 'laughing', eyebrowsVariant: 'up' } },
    ],
    cool_vibe: [
      { label: 'Smirk', weight: 4, params: { eyesVariant: 'eyesShadow', mouthVariant: 'smirk', eyebrowsVariant: 'down' } },
      { label: 'Smile', weight: 3, params: { eyesVariant: 'smilingShadow', mouthVariant: 'smile', eyebrowsVariant: 'up' } },
      { label: 'Laugh', weight: 3, params: { eyesVariant: 'smiling', mouthVariant: 'laughing', eyebrowsVariant: 'up' } },
    ],
    mood_swing: [
      { label: 'Laugh', weight: 2, params: { eyesVariant: 'smiling', mouthVariant: 'laughing', eyebrowsVariant: 'up' } },
      { label: 'Surprised', weight: 2, params: { eyesVariant: 'round', mouthVariant: 'surprised', eyebrowsVariant: 'eyelashesUp' } },
      { label: 'Nervous', weight: 2, params: { eyesVariant: 'eyes', mouthVariant: 'nervous', eyebrowsVariant: 'down' } },
      { label: 'Smirk', weight: 2, params: { eyesVariant: 'smilingShadow', mouthVariant: 'smirk', eyebrowsVariant: 'up' } },
    ],
  },

  personas: {
    wink_smile: [
      { label: 'Open', weight: 4, params: { eyesVariant: 'open', mouthVariant: 'smile' } },
      { label: 'Wink', weight: 2, params: { eyesVariant: 'wink', mouthVariant: 'bigSmile' } },
      { label: 'Happy', weight: 3, params: { eyesVariant: 'happy', mouthVariant: 'bigSmile' } },
    ],
    blink_chill: [
      { label: 'Open', weight: 6, params: { eyesVariant: 'open', mouthVariant: 'smile' } },
      { label: 'Blink', weight: 1, params: { eyesVariant: 'sleep', mouthVariant: 'smile' } },
      { label: 'Smirk', weight: 4, params: { eyesVariant: 'open', mouthVariant: 'smirk' } },
    ],
    talk_sing: [
      { label: 'Smile', weight: 2, params: { eyesVariant: 'open', mouthVariant: 'smile' } },
      { label: 'Oh!', weight: 2, params: { eyesVariant: 'happy', mouthVariant: 'surprise' } },
      { label: 'Big Smile', weight: 2, params: { eyesVariant: 'wink', mouthVariant: 'bigSmile' } },
      { label: 'Lips', weight: 2, params: { eyesVariant: 'open', mouthVariant: 'lips' } },
    ],
    surprised_laugh: [
      { label: 'Calm', weight: 3, params: { eyesVariant: 'open', mouthVariant: 'smirk' } },
      { label: 'Surprise', weight: 3, params: { eyesVariant: 'open', mouthVariant: 'surprise' } },
      { label: 'Big Laugh', weight: 4, params: { eyesVariant: 'happy', mouthVariant: 'bigSmile' } },
    ],
    love_struck: [
      { label: 'Happy', weight: 3, params: { eyesVariant: 'happy', mouthVariant: 'smile' } },
      { label: 'Kiss', weight: 4, params: { eyesVariant: 'wink', mouthVariant: 'lips' } },
      { label: 'Joy', weight: 3, params: { eyesVariant: 'happy', mouthVariant: 'bigSmile' } },
    ],
    cool_vibe: [
      { label: 'Shades', weight: 4, params: { eyesVariant: 'sunglasses', mouthVariant: 'smirk' } },
      { label: 'Wink', weight: 3, params: { eyesVariant: 'wink', mouthVariant: 'bigSmile' } },
      { label: 'Shades Grin', weight: 3, params: { eyesVariant: 'sunglasses', mouthVariant: 'smile' } },
    ],
    mood_swing: [
      { label: 'Happy', weight: 2, params: { eyesVariant: 'happy', mouthVariant: 'bigSmile' } },
      { label: 'Surprise', weight: 2, params: { eyesVariant: 'open', mouthVariant: 'surprise' } },
      { label: 'Frown', weight: 2, params: { eyesVariant: 'sleep', mouthVariant: 'frown' } },
      { label: 'Cool', weight: 2, params: { eyesVariant: 'sunglasses', mouthVariant: 'smirk' } },
    ],
  },

  bottts: {
    wink_smile: [
      { label: 'Glow', weight: 4, params: { eyesVariant: 'glow', mouthVariant: 'smile01' } },
      { label: 'Happy', weight: 3, params: { eyesVariant: 'happy', mouthVariant: 'smile02' } },
      { label: 'Eva', weight: 3, params: { eyesVariant: 'eva', mouthVariant: 'smile01' } },
    ],
    blink_chill: [
      { label: 'Round', weight: 6, params: { eyesVariant: 'round', mouthVariant: 'smile01' } },
      { label: 'Sensor', weight: 1, params: { eyesVariant: 'sensor', mouthVariant: 'smile01' } },
      { label: 'Glow', weight: 4, params: { eyesVariant: 'glow', mouthVariant: 'diagram' } },
    ],
    talk_sing: [
      { label: 'Wave 1', weight: 2, params: { eyesVariant: 'glow', mouthVariant: 'diagram' } },
      { label: 'Grill', weight: 2, params: { eyesVariant: 'happy', mouthVariant: 'grill02' } },
      { label: 'Smile', weight: 2, params: { eyesVariant: 'eva', mouthVariant: 'smile02' } },
      { label: 'Bite', weight: 2, params: { eyesVariant: 'bulging', mouthVariant: 'bite' } },
    ],
    surprised_laugh: [
      { label: 'Idle', weight: 3, params: { eyesVariant: 'round', mouthVariant: 'square01' } },
      { label: 'Bulge', weight: 3, params: { eyesVariant: 'bulging', mouthVariant: 'square02' } },
      { label: 'Happy', weight: 4, params: { eyesVariant: 'happy', mouthVariant: 'smile02' } },
    ],
    love_struck: [
      { label: 'Eva', weight: 3, params: { eyesVariant: 'eva', mouthVariant: 'smile01' } },
      { label: 'Hearts', weight: 4, params: { eyesVariant: 'hearts', mouthVariant: 'smile02' } },
      { label: 'Happy', weight: 3, params: { eyesVariant: 'happy', mouthVariant: 'smile01' } },
    ],
    cool_vibe: [
      { label: 'Robocop', weight: 4, params: { eyesVariant: 'robocop', mouthVariant: 'grill01' } },
      { label: 'Shade', weight: 3, params: { eyesVariant: 'shade01', mouthVariant: 'smile01' } },
      { label: 'Glow', weight: 3, params: { eyesVariant: 'glow', mouthVariant: 'smile02' } },
    ],
    mood_swing: [
      { label: 'Happy', weight: 2, params: { eyesVariant: 'happy', mouthVariant: 'smile02' } },
      { label: 'Dizzy', weight: 2, params: { eyesVariant: 'dizzy', mouthVariant: 'diagram' } },
      { label: 'Robocop', weight: 2, params: { eyesVariant: 'robocop', mouthVariant: 'bite' } },
      { label: 'Hearts', weight: 2, params: { eyesVariant: 'hearts', mouthVariant: 'smile01' } },
    ],
  },

  dylan: {
    wink_smile: [
      { label: 'Happy', weight: 4, params: { moodVariant: 'happy' } },
      { label: 'Super Happy', weight: 3, params: { moodVariant: 'superHappy' } },
      { label: 'Hopeful', weight: 3, params: { moodVariant: 'hopeful' } },
    ],
    blink_chill: [
      { label: 'Neutral', weight: 5, params: { moodVariant: 'neutral' } },
      { label: 'Hopeful', weight: 3, params: { moodVariant: 'hopeful' } },
      { label: 'Happy', weight: 4, params: { moodVariant: 'happy' } },
    ],
    talk_sing: [
      { label: 'Happy', weight: 2, params: { moodVariant: 'happy' } },
      { label: 'Super Happy', weight: 2, params: { moodVariant: 'superHappy' } },
      { label: 'Hopeful', weight: 2, params: { moodVariant: 'hopeful' } },
      { label: 'Neutral', weight: 2, params: { moodVariant: 'neutral' } },
    ],
    surprised_laugh: [
      { label: 'Neutral', weight: 3, params: { moodVariant: 'neutral' } },
      { label: 'Confused', weight: 3, params: { moodVariant: 'confused' } },
      { label: 'Super Happy', weight: 4, params: { moodVariant: 'superHappy' } },
    ],
    love_struck: [
      { label: 'Hopeful', weight: 3, params: { moodVariant: 'hopeful' } },
      { label: 'Super Happy', weight: 4, params: { moodVariant: 'superHappy' } },
      { label: 'Happy', weight: 3, params: { moodVariant: 'happy' } },
    ],
    cool_vibe: [
      { label: 'Neutral', weight: 4, params: { moodVariant: 'neutral' } },
      { label: 'Happy', weight: 3, params: { moodVariant: 'happy' } },
      { label: 'Hopeful', weight: 3, params: { moodVariant: 'hopeful' } },
    ],
    mood_swing: [
      { label: 'Super Happy', weight: 2, params: { moodVariant: 'superHappy' } },
      { label: 'Confused', weight: 2, params: { moodVariant: 'confused' } },
      { label: 'Angry', weight: 2, params: { moodVariant: 'angry' } },
      { label: 'Happy', weight: 2, params: { moodVariant: 'happy' } },
    ],
  },

  adventurer: {
    wink_smile: [
      { label: 'Smile', weight: 4, params: { eyesVariant: 'variant01', mouthVariant: 'variant01', eyebrowsVariant: 'variant01' } },
      { label: 'Wink', weight: 2, params: { eyesVariant: 'variant12', mouthVariant: 'variant05', eyebrowsVariant: 'variant05' } },
      { label: 'Big Grin', weight: 3, params: { eyesVariant: 'variant14', mouthVariant: 'variant02', eyebrowsVariant: 'variant02' } },
    ],
    blink_chill: [
      { label: 'Look', weight: 6, params: { eyesVariant: 'variant01', mouthVariant: 'variant01', eyebrowsVariant: 'variant01' } },
      { label: 'Blink', weight: 1, params: { eyesVariant: 'variant09', mouthVariant: 'variant01', eyebrowsVariant: 'variant01' } },
      { label: 'Glance', weight: 4, params: { eyesVariant: 'variant04', mouthVariant: 'variant05', eyebrowsVariant: 'variant02' } },
    ],
    talk_sing: [
      { label: 'Talk 1', weight: 2, params: { eyesVariant: 'variant01', mouthVariant: 'variant01', eyebrowsVariant: 'variant01' } },
      { label: 'Open', weight: 2, params: { eyesVariant: 'variant14', mouthVariant: 'variant14', eyebrowsVariant: 'variant05' } },
      { label: 'Sing', weight: 2, params: { eyesVariant: 'variant12', mouthVariant: 'variant26', eyebrowsVariant: 'variant02' } },
      { label: 'Smile', weight: 2, params: { eyesVariant: 'variant06', mouthVariant: 'variant02', eyebrowsVariant: 'variant01' } },
    ],
    surprised_laugh: [
      { label: 'Calm', weight: 3, params: { eyesVariant: 'variant01', mouthVariant: 'variant06', eyebrowsVariant: 'variant01' } },
      { label: 'Shock', weight: 3, params: { eyesVariant: 'variant23', mouthVariant: 'variant19', eyebrowsVariant: 'variant09' } },
      { label: 'Laugh', weight: 4, params: { eyesVariant: 'variant14', mouthVariant: 'variant02', eyebrowsVariant: 'variant05' } },
    ],
    love_struck: [
      { label: 'Warm', weight: 3, params: { eyesVariant: 'variant06', mouthVariant: 'variant01', eyebrowsVariant: 'variant02' } },
      { label: 'Starry', weight: 4, params: { eyesVariant: 'variant20', mouthVariant: 'variant02', eyebrowsVariant: 'variant05' } },
      { label: 'Happy', weight: 3, params: { eyesVariant: 'variant14', mouthVariant: 'variant05', eyebrowsVariant: 'variant01' } },
    ],
    cool_vibe: [
      { label: 'Cool', weight: 4, params: { eyesVariant: 'variant16', mouthVariant: 'variant05', eyebrowsVariant: 'variant10' } },
      { label: 'Wink', weight: 3, params: { eyesVariant: 'variant12', mouthVariant: 'variant26', eyebrowsVariant: 'variant05' } },
      { label: 'Grin', weight: 3, params: { eyesVariant: 'variant04', mouthVariant: 'variant02', eyebrowsVariant: 'variant02' } },
    ],
    mood_swing: [
      { label: 'Happy', weight: 2, params: { eyesVariant: 'variant14', mouthVariant: 'variant02', eyebrowsVariant: 'variant05' } },
      { label: 'Shock', weight: 2, params: { eyesVariant: 'variant23', mouthVariant: 'variant19', eyebrowsVariant: 'variant09' } },
      { label: 'Fierce', weight: 2, params: { eyesVariant: 'variant18', mouthVariant: 'variant10', eyebrowsVariant: 'variant12' } },
      { label: 'Wink', weight: 2, params: { eyesVariant: 'variant12', mouthVariant: 'variant05', eyebrowsVariant: 'variant02' } },
    ],
  },

  lorelei: {
    wink_smile: [
      { label: 'Smile', weight: 4, params: { eyesVariant: 'variant01', mouthVariant: 'happy01', eyebrowsVariant: 'variant01' } },
      { label: 'Wink', weight: 2, params: { eyesVariant: 'variant10', mouthVariant: 'happy08', eyebrowsVariant: 'variant05' } },
      { label: 'Beam', weight: 3, params: { eyesVariant: 'variant15', mouthVariant: 'happy14', eyebrowsVariant: 'variant03' } },
    ],
    blink_chill: [
      { label: 'Look', weight: 6, params: { eyesVariant: 'variant01', mouthVariant: 'happy01', eyebrowsVariant: 'variant01' } },
      { label: 'Blink', weight: 1, params: { eyesVariant: 'variant12', mouthVariant: 'happy01', eyebrowsVariant: 'variant01' } },
      { label: 'Soft', weight: 4, params: { eyesVariant: 'variant04', mouthVariant: 'happy04', eyebrowsVariant: 'variant02' } },
    ],
    talk_sing: [
      { label: 'Talk 1', weight: 2, params: { eyesVariant: 'variant01', mouthVariant: 'happy02', eyebrowsVariant: 'variant01' } },
      { label: 'Open', weight: 2, params: { eyesVariant: 'variant08', mouthVariant: 'happy14', eyebrowsVariant: 'variant05' } },
      { label: 'Joy', weight: 2, params: { eyesVariant: 'variant15', mouthVariant: 'happy18', eyebrowsVariant: 'variant03' } },
    ],
    surprised_laugh: [
      { label: 'Calm', weight: 3, params: { eyesVariant: 'variant01', mouthVariant: 'happy01', eyebrowsVariant: 'variant01' } },
      { label: 'Shock', weight: 3, params: { eyesVariant: 'variant20', mouthVariant: 'sad05', eyebrowsVariant: 'variant09' } },
      { label: 'Laugh', weight: 4, params: { eyesVariant: 'variant15', mouthVariant: 'happy18', eyebrowsVariant: 'variant05' } },
    ],
    love_struck: [
      { label: 'Sweet', weight: 3, params: { eyesVariant: 'variant06', mouthVariant: 'happy05', eyebrowsVariant: 'variant02' } },
      { label: 'Sparkle', weight: 4, params: { eyesVariant: 'variant18', mouthVariant: 'happy14', eyebrowsVariant: 'variant05' } },
      { label: 'Smile', weight: 3, params: { eyesVariant: 'variant15', mouthVariant: 'happy08', eyebrowsVariant: 'variant03' } },
    ],
    cool_vibe: [
      { label: 'Poised', weight: 4, params: { eyesVariant: 'variant07', mouthVariant: 'happy03', eyebrowsVariant: 'variant07' } },
      { label: 'Wink', weight: 3, params: { eyesVariant: 'variant10', mouthVariant: 'happy08', eyebrowsVariant: 'variant05' } },
      { label: 'Confident', weight: 3, params: { eyesVariant: 'variant04', mouthVariant: 'happy12', eyebrowsVariant: 'variant04' } },
    ],
    mood_swing: [
      { label: 'Happy', weight: 2, params: { eyesVariant: 'variant15', mouthVariant: 'happy18', eyebrowsVariant: 'variant05' } },
      { label: 'Shock', weight: 2, params: { eyesVariant: 'variant20', mouthVariant: 'sad05', eyebrowsVariant: 'variant09' } },
      { label: 'Moody', weight: 2, params: { eyesVariant: 'variant16', mouthVariant: 'sad02', eyebrowsVariant: 'variant11' } },
      { label: 'Wink', weight: 2, params: { eyesVariant: 'variant10', mouthVariant: 'happy08', eyebrowsVariant: 'variant03' } },
    ],
  },

  'pixel-art': {
    wink_smile: [
      { label: 'Idle', weight: 4, params: { eyesVariant: 'variant01', mouthVariant: 'happy01' } },
      { label: 'Wink', weight: 2, params: { eyesVariant: 'variant06', mouthVariant: 'happy09' } },
      { label: 'Grin', weight: 3, params: { eyesVariant: 'variant09', mouthVariant: 'happy13' } },
    ],
    blink_chill: [
      { label: 'Open', weight: 6, params: { eyesVariant: 'variant01', mouthVariant: 'happy01' } },
      { label: 'Blink', weight: 1, params: { eyesVariant: 'variant05', mouthVariant: 'happy01' } },
      { label: 'Look', weight: 4, params: { eyesVariant: 'variant03', mouthVariant: 'happy05' } },
    ],
    talk_sing: [
      { label: 'Bit 1', weight: 2, params: { eyesVariant: 'variant01', mouthVariant: 'happy02' } },
      { label: 'Bit 2', weight: 2, params: { eyesVariant: 'variant04', mouthVariant: 'happy09' } },
      { label: 'Bit 3', weight: 2, params: { eyesVariant: 'variant06', mouthVariant: 'happy13' } },
    ],
    surprised_laugh: [
      { label: 'Idle', weight: 3, params: { eyesVariant: 'variant01', mouthVariant: 'happy01' } },
      { label: 'Whoa', weight: 3, params: { eyesVariant: 'variant11', mouthVariant: 'sad05' } },
      { label: 'LOL', weight: 4, params: { eyesVariant: 'variant09', mouthVariant: 'happy13' } },
    ],
    love_struck: [
      { label: 'Cute', weight: 3, params: { eyesVariant: 'variant02', mouthVariant: 'happy04' } },
      { label: 'Hype', weight: 4, params: { eyesVariant: 'variant08', mouthVariant: 'happy12' } },
      { label: 'Wink', weight: 3, params: { eyesVariant: 'variant06', mouthVariant: 'happy09' } },
    ],
    cool_vibe: [
      { label: 'Cool', weight: 4, params: { eyesVariant: 'variant07', mouthVariant: 'happy03' } },
      { label: 'Wink', weight: 3, params: { eyesVariant: 'variant06', mouthVariant: 'happy09' } },
      { label: 'Boss', weight: 3, params: { eyesVariant: 'variant10', mouthVariant: 'happy11' } },
    ],
    mood_swing: [
      { label: 'Happy', weight: 2, params: { eyesVariant: 'variant09', mouthVariant: 'happy13' } },
      { label: 'Shock', weight: 2, params: { eyesVariant: 'variant11', mouthVariant: 'sad05' } },
      { label: 'Grumpy', weight: 2, params: { eyesVariant: 'variant12', mouthVariant: 'sad09' } },
      { label: 'Wink', weight: 2, params: { eyesVariant: 'variant06', mouthVariant: 'happy09' } },
    ],
  },

  notionists: {
    wink_smile: [
      { label: 'Smile', weight: 4, params: { eyesVariant: 'variant01', browsVariant: 'variant01', lipsVariant: 'variant01' } },
      { label: 'Wink', weight: 2, params: { eyesVariant: 'variant04', browsVariant: 'variant05', lipsVariant: 'variant12' } },
      { label: 'Grin', weight: 3, params: { eyesVariant: 'variant02', browsVariant: 'variant03', lipsVariant: 'variant07' } },
    ],
    blink_chill: [
      { label: 'Idle', weight: 6, params: { eyesVariant: 'variant01', browsVariant: 'variant01', lipsVariant: 'variant01' } },
      { label: 'Blink', weight: 1, params: { eyesVariant: 'variant05', browsVariant: 'variant01', lipsVariant: 'variant01' } },
      { label: 'Relaxed', weight: 4, params: { eyesVariant: 'variant02', browsVariant: 'variant02', lipsVariant: 'variant04' } },
    ],
    talk_sing: [
      { label: 'Talk 1', weight: 2, params: { eyesVariant: 'variant01', browsVariant: 'variant01', lipsVariant: 'variant02' } },
      { label: 'Talk 2', weight: 2, params: { eyesVariant: 'variant03', browsVariant: 'variant06', lipsVariant: 'variant14' } },
      { label: 'Talk 3', weight: 2, params: { eyesVariant: 'variant04', browsVariant: 'variant04', lipsVariant: 'variant09' } },
    ],
    surprised_laugh: [
      { label: 'Calm', weight: 3, params: { eyesVariant: 'variant01', browsVariant: 'variant01', lipsVariant: 'variant01' } },
      { label: 'Shock', weight: 3, params: { eyesVariant: 'variant03', browsVariant: 'variant10', lipsVariant: 'variant20' } },
      { label: 'Laugh', weight: 4, params: { eyesVariant: 'variant04', browsVariant: 'variant05', lipsVariant: 'variant12' } },
    ],
    love_struck: [
      { label: 'Sweet', weight: 3, params: { eyesVariant: 'variant02', browsVariant: 'variant02', lipsVariant: 'variant05' } },
      { label: 'Beam', weight: 4, params: { eyesVariant: 'variant04', browsVariant: 'variant05', lipsVariant: 'variant12' } },
      { label: 'Joy', weight: 3, params: { eyesVariant: 'variant01', browsVariant: 'variant03', lipsVariant: 'variant07' } },
    ],
    cool_vibe: [
      { label: 'Sketch', weight: 4, params: { eyesVariant: 'variant02', browsVariant: 'variant08', lipsVariant: 'variant03' } },
      { label: 'Wink', weight: 3, params: { eyesVariant: 'variant04', browsVariant: 'variant05', lipsVariant: 'variant12' } },
      { label: 'Smirk', weight: 3, params: { eyesVariant: 'variant01', browsVariant: 'variant07', lipsVariant: 'variant06' } },
    ],
    mood_swing: [
      { label: 'Happy', weight: 2, params: { eyesVariant: 'variant04', browsVariant: 'variant05', lipsVariant: 'variant12' } },
      { label: 'Shock', weight: 2, params: { eyesVariant: 'variant03', browsVariant: 'variant10', lipsVariant: 'variant20' } },
      { label: 'Serious', weight: 2, params: { eyesVariant: 'variant05', browsVariant: 'variant12', lipsVariant: 'variant16' } },
      { label: 'Grin', weight: 2, params: { eyesVariant: 'variant02', browsVariant: 'variant03', lipsVariant: 'variant07' } },
    ],
  },

  miniavs: {
    wink_smile: [
      { label: 'Normal', weight: 4, params: { eyesVariant: 'normal', mouthVariant: 'default' } },
      { label: 'Happy', weight: 3, params: { eyesVariant: 'happy', mouthVariant: 'missingTooth' } },
      { label: 'Confident', weight: 3, params: { eyesVariant: 'confident', mouthVariant: 'default' } },
    ],
    blink_chill: [
      { label: 'Normal', weight: 5, params: { eyesVariant: 'normal', mouthVariant: 'default' } },
      { label: 'Happy', weight: 2, params: { eyesVariant: 'happy', mouthVariant: 'default' } },
      { label: 'Confident', weight: 4, params: { eyesVariant: 'confident', mouthVariant: 'default' } },
    ],
    talk_sing: [
      { label: 'Talk 1', weight: 2, params: { eyesVariant: 'normal', mouthVariant: 'default' } },
      { label: 'Talk 2', weight: 2, params: { eyesVariant: 'happy', mouthVariant: 'missingTooth' } },
      { label: 'Vibe', weight: 2, params: { eyesVariant: 'confident', mouthVariant: 'default' } },
    ],
    surprised_laugh: [
      { label: 'Normal', weight: 3, params: { eyesVariant: 'normal', mouthVariant: 'default' } },
      { label: 'Confident', weight: 3, params: { eyesVariant: 'confident', mouthVariant: 'missingTooth' } },
      { label: 'Happy', weight: 4, params: { eyesVariant: 'happy', mouthVariant: 'missingTooth' } },
    ],
    love_struck: [
      { label: 'Normal', weight: 3, params: { eyesVariant: 'normal', mouthVariant: 'default' } },
      { label: 'Happy', weight: 5, params: { eyesVariant: 'happy', mouthVariant: 'missingTooth' } },
    ],
    cool_vibe: [
      { label: 'Confident', weight: 4, params: { eyesVariant: 'confident', mouthVariant: 'default' } },
      { label: 'Happy', weight: 3, params: { eyesVariant: 'happy', mouthVariant: 'missingTooth' } },
    ],
    mood_swing: [
      { label: 'Happy', weight: 2, params: { eyesVariant: 'happy', mouthVariant: 'missingTooth' } },
      { label: 'Confident', weight: 2, params: { eyesVariant: 'confident', mouthVariant: 'default' } },
      { label: 'Normal', weight: 2, params: { eyesVariant: 'normal', mouthVariant: 'default' } },
    ],
  },

  'big-ears': {
    wink_smile: [
      { label: 'Smile', weight: 4, params: { eyesVariant: 'variant01', mouthVariant: 'variant0101' } },
      { label: 'Wink', weight: 2, params: { eyesVariant: 'variant10', mouthVariant: 'variant0105' } },
      { label: 'Happy', weight: 3, params: { eyesVariant: 'variant16', mouthVariant: 'variant0204' } },
    ],
    blink_chill: [
      { label: 'Open', weight: 6, params: { eyesVariant: 'variant01', mouthVariant: 'variant0101' } },
      { label: 'Blink', weight: 1, params: { eyesVariant: 'variant08', mouthVariant: 'variant0101' } },
      { label: 'Warm', weight: 4, params: { eyesVariant: 'variant04', mouthVariant: 'variant0103' } },
    ],
    talk_sing: [
      { label: 'Talk 1', weight: 2, params: { eyesVariant: 'variant01', mouthVariant: 'variant0102' } },
      { label: 'Talk 2', weight: 2, params: { eyesVariant: 'variant12', mouthVariant: 'variant0504' } },
      { label: 'Talk 3', weight: 2, params: { eyesVariant: 'variant16', mouthVariant: 'variant0706' } },
    ],
    surprised_laugh: [
      { label: 'Calm', weight: 3, params: { eyesVariant: 'variant01', mouthVariant: 'variant0101' } },
      { label: 'Shock', weight: 3, params: { eyesVariant: 'variant24', mouthVariant: 'variant0605' } },
      { label: 'Laugh', weight: 4, params: { eyesVariant: 'variant16', mouthVariant: 'variant0708' } },
    ],
    love_struck: [
      { label: 'Cute', weight: 3, params: { eyesVariant: 'variant05', mouthVariant: 'variant0104' } },
      { label: 'Sparkle', weight: 4, params: { eyesVariant: 'variant20', mouthVariant: 'variant0707' } },
      { label: 'Smile', weight: 3, params: { eyesVariant: 'variant10', mouthVariant: 'variant0105' } },
    ],
    cool_vibe: [
      { label: 'Cool', weight: 4, params: { eyesVariant: 'variant14', mouthVariant: 'variant0202' } },
      { label: 'Wink', weight: 3, params: { eyesVariant: 'variant10', mouthVariant: 'variant0105' } },
      { label: 'Grin', weight: 3, params: { eyesVariant: 'variant18', mouthVariant: 'variant0304' } },
    ],
    mood_swing: [
      { label: 'Happy', weight: 2, params: { eyesVariant: 'variant16', mouthVariant: 'variant0708' } },
      { label: 'Shock', weight: 2, params: { eyesVariant: 'variant24', mouthVariant: 'variant0605' } },
      { label: 'Moody', weight: 2, params: { eyesVariant: 'variant28', mouthVariant: 'variant0403' } },
      { label: 'Wink', weight: 2, params: { eyesVariant: 'variant10', mouthVariant: 'variant0105' } },
    ],
  },

  croodles: {
    wink_smile: [
      { label: 'Smile', weight: 4, params: { eyesVariant: 'variant01', mouthVariant: 'variant01' } },
      { label: 'Wink', weight: 2, params: { eyesVariant: 'variant06', mouthVariant: 'variant08' } },
      { label: 'Grin', weight: 3, params: { eyesVariant: 'variant10', mouthVariant: 'variant12' } },
    ],
    blink_chill: [
      { label: 'Open', weight: 6, params: { eyesVariant: 'variant01', mouthVariant: 'variant01' } },
      { label: 'Blink', weight: 1, params: { eyesVariant: 'variant04', mouthVariant: 'variant01' } },
      { label: 'Chill', weight: 4, params: { eyesVariant: 'variant03', mouthVariant: 'variant05' } },
    ],
    talk_sing: [
      { label: 'Talk 1', weight: 2, params: { eyesVariant: 'variant01', mouthVariant: 'variant02' } },
      { label: 'Talk 2', weight: 2, params: { eyesVariant: 'variant08', mouthVariant: 'variant14' } },
      { label: 'Talk 3', weight: 2, params: { eyesVariant: 'variant10', mouthVariant: 'variant17' } },
    ],
    surprised_laugh: [
      { label: 'Calm', weight: 3, params: { eyesVariant: 'variant01', mouthVariant: 'variant01' } },
      { label: 'Shock', weight: 3, params: { eyesVariant: 'variant13', mouthVariant: 'variant15' } },
      { label: 'Laugh', weight: 4, params: { eyesVariant: 'variant10', mouthVariant: 'variant12' } },
    ],
    love_struck: [
      { label: 'Sweet', weight: 3, params: { eyesVariant: 'variant02', mouthVariant: 'variant04' } },
      { label: 'Wild Joy', weight: 4, params: { eyesVariant: 'variant11', mouthVariant: 'variant12' } },
      { label: 'Wink', weight: 3, params: { eyesVariant: 'variant06', mouthVariant: 'variant08' } },
    ],
    cool_vibe: [
      { label: 'Cool', weight: 4, params: { eyesVariant: 'variant05', mouthVariant: 'variant03' } },
      { label: 'Wink', weight: 3, params: { eyesVariant: 'variant06', mouthVariant: 'variant08' } },
      { label: 'Smirk', weight: 3, params: { eyesVariant: 'variant09', mouthVariant: 'variant10' } },
    ],
    mood_swing: [
      { label: 'Happy', weight: 2, params: { eyesVariant: 'variant10', mouthVariant: 'variant12' } },
      { label: 'Shock', weight: 2, params: { eyesVariant: 'variant13', mouthVariant: 'variant15' } },
      { label: 'Grumpy', weight: 2, params: { eyesVariant: 'variant15', mouthVariant: 'variant18' } },
      { label: 'Wink', weight: 2, params: { eyesVariant: 'variant06', mouthVariant: 'variant08' } },
    ],
  },

  jonna: {
    wink_smile: [
      { label: 'Content', weight: 4, params: { eyesVariant: 'round', mouthVariant: 'content' } },
      { label: 'Grin', weight: 3, params: { eyesVariant: 'lashes', mouthVariant: 'grin' } },
      { label: 'Warm', weight: 3, params: { eyesVariant: 'tapered', mouthVariant: 'grin' } },
    ],
    blink_chill: [
      { label: 'Look', weight: 6, params: { eyesVariant: 'round', mouthVariant: 'content' } },
      { label: 'Soft', weight: 2, params: { eyesVariant: 'downturned', mouthVariant: 'content' } },
      { label: 'Smile', weight: 4, params: { eyesVariant: 'lashes', mouthVariant: 'grin' } },
    ],
    talk_sing: [
      { label: 'Talk 1', weight: 2, params: { eyesVariant: 'round', mouthVariant: 'flat' } },
      { label: 'Talk 2', weight: 2, params: { eyesVariant: 'lashes', mouthVariant: 'grin' } },
      { label: 'Talk 3', weight: 2, params: { eyesVariant: 'tapered', mouthVariant: 'content' } },
    ],
    surprised_laugh: [
      { label: 'Calm', weight: 3, params: { eyesVariant: 'downturned', mouthVariant: 'flat' } },
      { label: 'Wide', weight: 3, params: { eyesVariant: 'round', mouthVariant: 'gap' } },
      { label: 'Grin', weight: 4, params: { eyesVariant: 'lashes', mouthVariant: 'grin' } },
    ],
    love_struck: [
      { label: 'Content', weight: 3, params: { eyesVariant: 'tapered', mouthVariant: 'content' } },
      { label: 'Beam', weight: 4, params: { eyesVariant: 'lashes', mouthVariant: 'grin' } },
    ],
    cool_vibe: [
      { label: 'Poised', weight: 4, params: { eyesVariant: 'tapered', mouthVariant: 'flat' } },
      { label: 'Grin', weight: 3, params: { eyesVariant: 'lashes', mouthVariant: 'grin' } },
    ],
    mood_swing: [
      { label: 'Grin', weight: 2, params: { eyesVariant: 'lashes', mouthVariant: 'grin' } },
      { label: 'Flat', weight: 2, params: { eyesVariant: 'downturned', mouthVariant: 'flat' } },
      { label: 'Content', weight: 2, params: { eyesVariant: 'round', mouthVariant: 'content' } },
    ],
  },

  'line-face': {
    wink_smile: [
      { label: 'Pleased', weight: 4, params: { eyesVariant: 'dots', mouthVariant: 'pleased' } },
      { label: 'Wink', weight: 3, params: { eyesVariant: 'wink', mouthVariant: 'pleased' } },
    ],
    blink_chill: [
      { label: 'Open', weight: 6, params: { eyesVariant: 'dots', mouthVariant: 'pleased' } },
      { label: 'Blink', weight: 1, params: { eyesVariant: 'sleepy', mouthVariant: 'pleased' } },
      { label: 'Calm', weight: 4, params: { eyesVariant: 'dots', mouthVariant: 'line' } },
    ],
    talk_sing: [
      { label: 'Line', weight: 2, params: { eyesVariant: 'dots', mouthVariant: 'line' } },
      { label: 'Smile', weight: 2, params: { eyesVariant: 'wink', mouthVariant: 'pleased' } },
    ],
    surprised_laugh: [
      { label: 'Calm', weight: 3, params: { eyesVariant: 'sleepy', mouthVariant: 'line' } },
      { label: 'Wide', weight: 3, params: { eyesVariant: 'dots', mouthVariant: 'pleased' } },
      { label: 'Wink', weight: 4, params: { eyesVariant: 'wink', mouthVariant: 'pleased' } },
    ],
    love_struck: [
      { label: 'Warm', weight: 3, params: { eyesVariant: 'dots', mouthVariant: 'pleased' } },
      { label: 'Wink', weight: 4, params: { eyesVariant: 'wink', mouthVariant: 'pleased' } },
    ],
    cool_vibe: [
      { label: 'Chill', weight: 4, params: { eyesVariant: 'sleepy', mouthVariant: 'line' } },
      { label: 'Wink', weight: 3, params: { eyesVariant: 'wink', mouthVariant: 'pleased' } },
    ],
    mood_swing: [
      { label: 'Pleased', weight: 2, params: { eyesVariant: 'dots', mouthVariant: 'pleased' } },
      { label: 'Sleepy', weight: 2, params: { eyesVariant: 'sleepy', mouthVariant: 'line' } },
      { label: 'Wink', weight: 2, params: { eyesVariant: 'wink', mouthVariant: 'pleased' } },
    ],
  },

  'shape-face': {
    wink_smile: [
      { label: 'Wide', weight: 4, params: { eyesVariant: 'wide', mouthVariant: 'content' } },
      { label: 'Close', weight: 2, params: { eyesVariant: 'close', mouthVariant: 'content' } },
    ],
    blink_chill: [
      { label: 'Wide', weight: 6, params: { eyesVariant: 'wide', mouthVariant: 'content' } },
      { label: 'Blink', weight: 1, params: { eyesVariant: 'asleep', mouthVariant: 'content' } },
      { label: 'Flat', weight: 4, params: { eyesVariant: 'close', mouthVariant: 'flat' } },
    ],
    talk_sing: [
      { label: 'Flat', weight: 2, params: { eyesVariant: 'wide', mouthVariant: 'flat' } },
      { label: 'Content', weight: 2, params: { eyesVariant: 'close', mouthVariant: 'content' } },
    ],
    surprised_laugh: [
      { label: 'Asleep', weight: 3, params: { eyesVariant: 'asleep', mouthVariant: 'flat' } },
      { label: 'Wide', weight: 4, params: { eyesVariant: 'wide', mouthVariant: 'content' } },
    ],
    love_struck: [
      { label: 'Content', weight: 3, params: { eyesVariant: 'wide', mouthVariant: 'content' } },
      { label: 'Close', weight: 4, params: { eyesVariant: 'close', mouthVariant: 'content' } },
    ],
    cool_vibe: [
      { label: 'Chill', weight: 4, params: { eyesVariant: 'asleep', mouthVariant: 'flat' } },
      { label: 'Wide', weight: 3, params: { eyesVariant: 'wide', mouthVariant: 'content' } },
    ],
    mood_swing: [
      { label: 'Wide', weight: 2, params: { eyesVariant: 'wide', mouthVariant: 'content' } },
      { label: 'Asleep', weight: 2, params: { eyesVariant: 'asleep', mouthVariant: 'flat' } },
      { label: 'Close', weight: 2, params: { eyesVariant: 'close', mouthVariant: 'content' } },
    ],
  },

  'initial-face': {
    wink_smile: [
      { label: 'Look 1', weight: 4, params: { eyesVariant: 'variant02' } },
      { label: 'Look 2', weight: 2, params: { eyesVariant: 'variant05' } },
      { label: 'Look 3', weight: 3, params: { eyesVariant: 'variant07' } },
    ],
    blink_chill: [
      { label: 'Open', weight: 6, params: { eyesVariant: 'variant02' } },
      { label: 'Blink', weight: 1, params: { eyesVariant: 'variant05' } },
      { label: 'Glance', weight: 4, params: { eyesVariant: 'variant07' } },
    ],
    talk_sing: [
      { label: 'Frame 1', weight: 2, params: { eyesVariant: 'variant02' } },
      { label: 'Frame 2', weight: 2, params: { eyesVariant: 'variant05' } },
      { label: 'Frame 3', weight: 2, params: { eyesVariant: 'variant07' } },
    ],
    surprised_laugh: [
      { label: 'Calm', weight: 3, params: { eyesVariant: 'variant02' } },
      { label: 'Wide', weight: 3, params: { eyesVariant: 'variant07' } },
      { label: 'Happy', weight: 4, params: { eyesVariant: 'variant05' } },
    ],
    love_struck: [
      { label: 'Warm', weight: 3, params: { eyesVariant: 'variant02' } },
      { label: 'Spark', weight: 4, params: { eyesVariant: 'variant07' } },
    ],
    cool_vibe: [
      { label: 'Chill', weight: 4, params: { eyesVariant: 'variant05' } },
      { label: 'Look', weight: 3, params: { eyesVariant: 'variant07' } },
    ],
    mood_swing: [
      { label: 'V1', weight: 2, params: { eyesVariant: 'variant02' } },
      { label: 'V2', weight: 2, params: { eyesVariant: 'variant05' } },
      { label: 'V3', weight: 2, params: { eyesVariant: 'variant07' } },
    ],
  },
};

/**
 * Curated per-family custom expression trait dropdowns so users can also mix & match
 * their own custom multi-frame face animations in the Studio UI.
 */
const FAMILY_CUSTOM_TRAITS: Record<StyleFamilyKey, StyleExpressionTraitOptions['traits']> = {
  avataaars: [
    {
      param: 'eyesVariant',
      label: 'Eyes',
      options: [
        { value: 'default', label: 'Default' },
        { value: 'wink', label: 'Wink 😉' },
        { value: 'winkWacky', label: 'Wacky Wink 😜' },
        { value: 'happy', label: 'Happy 😊' },
        { value: 'hearts', label: 'Heart Eyes 😍' },
        { value: 'surprised', label: 'Surprised 😮' },
        { value: 'closed', label: 'Closed / Blink' },
        { value: 'side', label: 'Side Glance 👀' },
        { value: 'squint', label: 'Squint 😎' },
        { value: 'eyeRoll', label: 'Eye Roll 🙄' },
        { value: 'xDizzy', label: 'Dizzy 😵' },
      ],
    },
    {
      param: 'mouthVariant',
      label: 'Mouth',
      options: [
        { value: 'smile', label: 'Smile 😄' },
        { value: 'twinkle', label: 'Twinkle Smirk 😏' },
        { value: 'default', label: 'Neutral' },
        { value: 'tongue', label: 'Tongue Out 😛' },
        { value: 'screamOpen', label: 'Shock Open 😮' },
        { value: 'eating', label: 'Talking / Open' },
        { value: 'grimace', label: 'Grimace 😬' },
        { value: 'serious', label: 'Serious' },
        { value: 'disbelief', label: 'Disbelief' },
        { value: 'sad', label: 'Sad' },
      ],
    },
    {
      param: 'eyebrowsVariant',
      label: 'Eyebrows',
      options: [
        { value: 'defaultNatural', label: 'Default' },
        { value: 'raisedExcitedNatural', label: 'Raised Excited' },
        { value: 'upDownNatural', label: 'Sassy Up/Down 🤨' },
        { value: 'angryNatural', label: 'Angry 😠' },
        { value: 'flatNatural', label: 'Cool Flat' },
        { value: 'sadConcernedNatural', label: 'Concerned' },
      ],
    },
  ],
  'big-smile': [
    {
      param: 'eyesVariant',
      label: 'Eyes',
      options: [
        { value: 'normal', label: 'Normal' },
        { value: 'winking', label: 'Winking 😉' },
        { value: 'cheery', label: 'Cheery 😊' },
        { value: 'starstruck', label: 'Starstruck 🤩' },
        { value: 'sleepy', label: 'Sleepy / Blink' },
        { value: 'confused', label: 'Confused 🤨' },
        { value: 'angry', label: 'Angry 😠' },
        { value: 'sad', label: 'Sad' },
      ],
    },
    {
      param: 'mouthVariant',
      label: 'Mouth',
      options: [
        { value: 'openedSmile', label: 'Big Open Smile 😄' },
        { value: 'kawaii', label: 'Kawaii 😊' },
        { value: 'teethSmile', label: 'Teeth Grin 😁' },
        { value: 'gapSmile', label: 'Gap Smile' },
        { value: 'awkwardSmile', label: 'Awkward Smirk' },
        { value: 'unimpressed', label: 'Unimpressed' },
        { value: 'openSad', label: 'Shock / Sad 😮' },
        { value: 'braces', label: 'Braces' },
      ],
    },
  ],
  'fun-emoji': [
    {
      param: 'eyesVariant',
      label: 'Eyes',
      options: [
        { value: 'cute', label: 'Cute 🥺' },
        { value: 'wink', label: 'Wink 😉' },
        { value: 'wink2', label: 'Cheeky Wink 😜' },
        { value: 'love', label: 'Heart Eyes 😍' },
        { value: 'stars', label: 'Star Eyes 🤩' },
        { value: 'shades', label: 'Cool Shades 😎' },
        { value: 'closed', label: 'Happy Closed 😊' },
        { value: 'plain', label: 'Plain' },
        { value: 'pissed', label: 'Fierce 😠' },
        { value: 'sleepClose', label: 'Sleepy' },
      ],
    },
    {
      param: 'mouthVariant',
      label: 'Mouth',
      options: [
        { value: 'wideSmile', label: 'Wide Smile 😄' },
        { value: 'smileLol', label: 'LOL Laugh 😂' },
        { value: 'smileTeeth', label: 'Teeth Grin 😁' },
        { value: 'tongueOut', label: 'Tongue Out 😛' },
        { value: 'kissHeart', label: 'Kiss Heart 😘' },
        { value: 'shout', label: 'Shout / Talk 😮' },
        { value: 'lilSmile', label: 'Little Smile 🙂' },
        { value: 'shy', label: 'Shy' },
        { value: 'pissed', label: 'Angry' },
      ],
    },
  ],
  'open-peeps': [
    {
      param: 'expressionVariant',
      label: 'Expression',
      options: [
        { value: 'smile', label: 'Smile 🙂' },
        { value: 'smileBig', label: 'Big Smile 😄' },
        { value: 'smileLOL', label: 'LOL Laugh 😂' },
        { value: 'cheeky', label: 'Cheeky 😉' },
        { value: 'lovingGrin1', label: 'Loving Grin 😍' },
        { value: 'awe', label: 'Awe / Shock 😮' },
        { value: 'explaining', label: 'Talking 🗣️' },
        { value: 'eyesClosed', label: 'Eyes Closed 😌' },
        { value: 'calm', label: 'Calm' },
        { value: 'driven', label: 'Confident 😎' },
        { value: 'suspicious', label: 'Suspicious 🤨' },
        { value: 'angryWithFang', label: 'Fierce 😈' },
      ],
    },
  ],
  'toon-head': [
    {
      param: 'eyesVariant',
      label: 'Eyes',
      options: [
        { value: 'happy', label: 'Happy 😊' },
        { value: 'wink', label: 'Wink 😉' },
        { value: 'wide', label: 'Wide Shock 😮' },
        { value: 'bow', label: 'Closed / Bow' },
        { value: 'humble', label: 'Humble' },
      ],
    },
    {
      param: 'mouthVariant',
      label: 'Mouth',
      options: [
        { value: 'smile', label: 'Smile 🙂' },
        { value: 'laugh', label: 'Laugh 😄' },
        { value: 'agape', label: 'Shock Open 😮' },
        { value: 'angry', label: 'Angry 😠' },
        { value: 'sad', label: 'Sad' },
      ],
    },
    {
      param: 'eyebrowsVariant',
      label: 'Eyebrows',
      options: [
        { value: 'happy', label: 'Happy' },
        { value: 'raised', label: 'Raised 😮' },
        { value: 'neutral', label: 'Neutral' },
        { value: 'angry', label: 'Angry 😠' },
        { value: 'sad', label: 'Sad' },
      ],
    },
  ],
  micah: [
    {
      param: 'eyesVariant',
      label: 'Eyes',
      options: [
        { value: 'eyes', label: 'Open' },
        { value: 'smiling', label: 'Smiling 😊' },
        { value: 'smilingShadow', label: 'Warm Smile' },
        { value: 'round', label: 'Wide Round 😮' },
        { value: 'eyesShadow', label: 'Cool Shadow' },
      ],
    },
    {
      param: 'mouthVariant',
      label: 'Mouth',
      options: [
        { value: 'smile', label: 'Smile 🙂' },
        { value: 'laughing', label: 'Laughing 😄' },
        { value: 'smirk', label: 'Smirk 😏' },
        { value: 'surprised', label: 'Surprised 😮' },
        { value: 'pucker', label: 'Kiss / Pucker 😘' },
        { value: 'nervous', label: 'Nervous 😬' },
        { value: 'frown', label: 'Frown' },
      ],
    },
  ],
  personas: [
    {
      param: 'eyesVariant',
      label: 'Eyes',
      options: [
        { value: 'open', label: 'Open' },
        { value: 'wink', label: 'Wink 😉' },
        { value: 'happy', label: 'Happy 😊' },
        { value: 'sunglasses', label: 'Sunglasses 😎' },
        { value: 'glasses', label: 'Glasses 🤓' },
        { value: 'sleep', label: 'Closed / Blink' },
      ],
    },
    {
      param: 'mouthVariant',
      label: 'Mouth',
      options: [
        { value: 'smile', label: 'Smile 🙂' },
        { value: 'bigSmile', label: 'Big Smile 😄' },
        { value: 'smirk', label: 'Smirk 😏' },
        { value: 'surprise', label: 'Surprise 😮' },
        { value: 'lips', label: 'Lips / Kiss' },
        { value: 'frown', label: 'Frown' },
      ],
    },
  ],
  bottts: [
    {
      param: 'eyesVariant',
      label: 'Visor Eyes',
      options: [
        { value: 'glow', label: 'Glow ✨' },
        { value: 'happy', label: 'Happy 😊' },
        { value: 'hearts', label: 'Hearts 😍' },
        { value: 'eva', label: 'Eva Bot' },
        { value: 'robocop', label: 'Robocop 😎' },
        { value: 'bulging', label: 'Shock Bulge 😮' },
        { value: 'dizzy', label: 'Dizzy 😵' },
        { value: 'sensor', label: 'Sensor Blink' },
        { value: 'shade01', label: 'Shades' },
      ],
    },
    {
      param: 'mouthVariant',
      label: 'Mouth',
      options: [
        { value: 'smile01', label: 'Smile 1' },
        { value: 'smile02', label: 'Big Smile 2' },
        { value: 'diagram', label: 'Voice Wave 🗣️' },
        { value: 'grill01', label: 'Grill 1' },
        { value: 'grill02', label: 'Grill 2' },
        { value: 'bite', label: 'Bite 😬' },
        { value: 'square02', label: 'Open Box 😮' },
      ],
    },
  ],
  dylan: [
    {
      param: 'moodVariant',
      label: 'Mood',
      options: [
        { value: 'happy', label: 'Happy 🙂' },
        { value: 'superHappy', label: 'Super Happy 😄' },
        { value: 'hopeful', label: 'Hopeful ✨' },
        { value: 'neutral', label: 'Neutral' },
        { value: 'confused', label: 'Confused 🤨' },
        { value: 'angry', label: 'Angry 😠' },
        { value: 'sad', label: 'Sad' },
      ],
    },
  ],
  adventurer: [
    {
      param: 'eyesVariant',
      label: 'Eyes',
      options: [
        { value: 'variant01', label: 'Classic' },
        { value: 'variant04', label: 'Glance' },
        { value: 'variant09', label: 'Blink / Closed' },
        { value: 'variant12', label: 'Wink 😉' },
        { value: 'variant14', label: 'Happy 😊' },
        { value: 'variant16', label: 'Cool 😎' },
        { value: 'variant20', label: 'Starry ✨' },
        { value: 'variant23', label: 'Shocked 😮' },
      ],
    },
    {
      param: 'mouthVariant',
      label: 'Mouth',
      options: [
        { value: 'variant01', label: 'Smile 🙂' },
        { value: 'variant02', label: 'Big Grin 😄' },
        { value: 'variant05', label: 'Smirk 😏' },
        { value: 'variant14', label: 'Open Talk 🗣️' },
        { value: 'variant19', label: 'Shock Open 😮' },
        { value: 'variant26', label: 'Playful 😛' },
      ],
    },
  ],
  lorelei: [
    {
      param: 'eyesVariant',
      label: 'Eyes',
      options: [
        { value: 'variant01', label: 'Classic' },
        { value: 'variant04', label: 'Soft' },
        { value: 'variant10', label: 'Wink 😉' },
        { value: 'variant12', label: 'Blink' },
        { value: 'variant15', label: 'Happy 😊' },
        { value: 'variant18', label: 'Sparkle ✨' },
        { value: 'variant20', label: 'Wide 😮' },
      ],
    },
    {
      param: 'mouthVariant',
      label: 'Mouth',
      options: [
        { value: 'happy01', label: 'Smile 🙂' },
        { value: 'happy08', label: 'Warm Grin' },
        { value: 'happy14', label: 'Open Laugh 😄' },
        { value: 'happy18', label: 'Joyful' },
        { value: 'sad02', label: 'Moody' },
        { value: 'sad05', label: 'Surprised 😮' },
      ],
    },
  ],
  'pixel-art': [
    {
      param: 'eyesVariant',
      label: 'Eyes',
      options: [
        { value: 'variant01', label: 'Classic' },
        { value: 'variant05', label: 'Blink' },
        { value: 'variant06', label: 'Wink 😉' },
        { value: 'variant09', label: 'Happy 😊' },
        { value: 'variant11', label: 'Wide 😮' },
        { value: 'variant12', label: 'Fierce' },
      ],
    },
    {
      param: 'mouthVariant',
      label: 'Mouth',
      options: [
        { value: 'happy01', label: 'Smile' },
        { value: 'happy05', label: 'Soft Smile' },
        { value: 'happy09', label: 'Grin 😄' },
        { value: 'happy13', label: 'Big Laugh' },
        { value: 'sad05', label: 'Shock 😮' },
        { value: 'sad09', label: 'Grumpy' },
      ],
    },
  ],
  notionists: [
    {
      param: 'eyesVariant',
      label: 'Eyes',
      options: [
        { value: 'variant01', label: 'Classic' },
        { value: 'variant02', label: 'Relaxed' },
        { value: 'variant03', label: 'Wide 😮' },
        { value: 'variant04', label: 'Happy / Wink 😉' },
        { value: 'variant05', label: 'Closed / Blink' },
      ],
    },
    {
      param: 'lipsVariant',
      label: 'Mouth',
      options: [
        { value: 'variant01', label: 'Smile' },
        { value: 'variant07', label: 'Grin' },
        { value: 'variant12', label: 'Open Smile 😄' },
        { value: 'variant16', label: 'Serious' },
        { value: 'variant20', label: 'Shock Open 😮' },
      ],
    },
  ],
  miniavs: [
    {
      param: 'eyesVariant',
      label: 'Eyes',
      options: [
        { value: 'normal', label: 'Normal' },
        { value: 'happy', label: 'Happy 😊' },
        { value: 'confident', label: 'Confident 😎' },
      ],
    },
    {
      param: 'mouthVariant',
      label: 'Mouth',
      options: [
        { value: 'default', label: 'Default' },
        { value: 'missingTooth', label: 'Big Grin 😁' },
      ],
    },
  ],
  'big-ears': [
    {
      param: 'eyesVariant',
      label: 'Eyes',
      options: [
        { value: 'variant01', label: 'Classic' },
        { value: 'variant08', label: 'Blink' },
        { value: 'variant10', label: 'Wink 😉' },
        { value: 'variant16', label: 'Happy 😊' },
        { value: 'variant24', label: 'Wide 😮' },
      ],
    },
    {
      param: 'mouthVariant',
      label: 'Mouth',
      options: [
        { value: 'variant0101', label: 'Smile' },
        { value: 'variant0105', label: 'Warm Grin' },
        { value: 'variant0605', label: 'Shock 😮' },
        { value: 'variant0708', label: 'Laugh 😄' },
      ],
    },
  ],
  croodles: [
    {
      param: 'eyesVariant',
      label: 'Eyes',
      options: [
        { value: 'variant01', label: 'Classic' },
        { value: 'variant04', label: 'Blink' },
        { value: 'variant06', label: 'Wink 😉' },
        { value: 'variant10', label: 'Happy 😊' },
        { value: 'variant13', label: 'Shock 😮' },
      ],
    },
    {
      param: 'mouthVariant',
      label: 'Mouth',
      options: [
        { value: 'variant01', label: 'Smile' },
        { value: 'variant08', label: 'Grin' },
        { value: 'variant12', label: 'Laugh 😄' },
        { value: 'variant15', label: 'Shock 😮' },
      ],
    },
  ],
  jonna: [
    {
      param: 'eyesVariant',
      label: 'Eyes',
      options: [
        { value: 'round', label: 'Round' },
        { value: 'lashes', label: 'Lashes ✨' },
        { value: 'tapered', label: 'Tapered 😎' },
        { value: 'downturned', label: 'Soft / Blink' },
      ],
    },
    {
      param: 'mouthVariant',
      label: 'Mouth',
      options: [
        { value: 'content', label: 'Content 🙂' },
        { value: 'grin', label: 'Grin 😄' },
        { value: 'flat', label: 'Cool Flat' },
        { value: 'gap', label: 'Open 😮' },
      ],
    },
  ],
  'line-face': [
    {
      param: 'eyesVariant',
      label: 'Eyes',
      options: [
        { value: 'dots', label: 'Dots' },
        { value: 'wink', label: 'Wink 😉' },
        { value: 'sleepy', label: 'Sleepy / Blink' },
      ],
    },
    {
      param: 'mouthVariant',
      label: 'Mouth',
      options: [
        { value: 'pleased', label: 'Pleased 🙂' },
        { value: 'line', label: 'Line' },
      ],
    },
  ],
  'shape-face': [
    {
      param: 'eyesVariant',
      label: 'Eyes',
      options: [
        { value: 'wide', label: 'Wide' },
        { value: 'close', label: 'Close' },
        { value: 'asleep', label: 'Asleep / Blink' },
      ],
    },
    {
      param: 'mouthVariant',
      label: 'Mouth',
      options: [
        { value: 'content', label: 'Content 🙂' },
        { value: 'flat', label: 'Flat' },
      ],
    },
  ],
  'initial-face': [
    {
      param: 'eyesVariant',
      label: 'Eyes',
      options: [
        { value: 'variant02', label: 'Look 1' },
        { value: 'variant05', label: 'Blink / Look 2' },
        { value: 'variant07', label: 'Wide / Look 3' },
      ],
    },
  ],
};

export function getStyleExpressionTraitOptions(style: DiceBearStyleSlug): StyleExpressionTraitOptions | null {
  const family = resolveStyleFamily(style);
  if (!family) return null;
  return {
    style,
    traits: FAMILY_CUSTOM_TRAITS[family],
  };
}

export function resolveExpressionFramesForStyle(params: {
  style: DiceBearStyleSlug;
  preset?: ExpressionAnimationPresetId | null;
  customFrames?: Array<Record<string, string>> | null;
}): ExpressionFrameParams[] {
  const family = resolveStyleFamily(params.style);

  // Validate & sanitize explicit custom frame specs when provided
  if (Array.isArray(params.customFrames) && params.customFrames.length >= 2) {
    const allowedParams = new Set(
      family ? FAMILY_CUSTOM_TRAITS[family].map((t) => t.param) : []
    );
    const cleaned: ExpressionFrameParams[] = [];
    for (const rawFrame of params.customFrames.slice(0, 6)) {
      if (!rawFrame || typeof rawFrame !== 'object') continue;
      const safeParams: Record<string, string> = {};
      for (const [k, v] of Object.entries(rawFrame)) {
        const key = String(k || '').trim();
        const val = String(v || '').trim();
        if (!/^[a-zA-Z0-9_]{2,36}$/.test(key) || !/^[a-zA-Z0-9_-]{1,40}$/.test(val)) continue;
        if (allowedParams.size > 0 && !allowedParams.has(key)) continue;
        safeParams[key] = val;
      }
      if (Object.keys(safeParams).length > 0) {
        cleaned.push({ params: safeParams, weight: 2 });
      }
    }
    if (cleaned.length >= 2) {
      return cleaned;
    }
  }

  const effectivePreset = params.preset || 'wink_smile';
  if (family) {
    return FAMILY_PRESET_FRAMES[family][effectivePreset] || FAMILY_PRESET_FRAMES[family].wink_smile;
  }

  // Fallback for non-face static styles (still applies smooth motion around single frame)
  return [{ label: 'Frame 1', weight: 1, params: {} }];
}

/**
 * Builds a DiceBear 11.x upstream SVG URL for a single expression frame, locking every
 * non-expression trait identically via `seed` while overriding only the expression `*Variant` params.
 */
export function buildDiceBearExpressionFrameUrl(params: {
  style: DiceBearStyleSlug;
  seed: string;
  frameParams: Record<string, string>;
  backgroundColor?: string;
  backgroundFill?: DiceBearBackgroundFill;
}): string {
  const baseUrl = buildDiceBearUrl({
    style: params.style,
    seed: params.seed,
    format: 'svg',
    animated: false,
    backgroundColor: params.backgroundColor,
    backgroundFill: params.backgroundFill,
  });
  const url = new URL(baseUrl);
  for (const [k, v] of Object.entries(params.frameParams)) {
    if (k && v) {
      url.searchParams.set(k, v);
    }
  }
  return url.toString();
}

/**
 * Namespaces every SVG `id`, `url(#...)`, and `href="#..."` inside a single frame SVG
 * so multiple DiceBear frames can coexist cleanly inside one composed animated `<svg>`.
 */
export function namespaceSvgFragment(rawSvg: string, prefix: string): {
  viewBox: string;
  innerXml: string;
} {
  const openTagMatch = rawSvg.match(/<svg\b([^>]*)>/i);
  const openAttrs = openTagMatch?.[1] || '';
  const viewBoxMatch = openAttrs.match(/viewBox\s*=\s*"([^"]+)"/i);
  const viewBox = viewBoxMatch?.[1]?.trim() || '0 0 280 280';

  const startIdx = openTagMatch ? (openTagMatch.index ?? 0) + openTagMatch[0].length : 0;
  const endIdx = rawSvg.lastIndexOf('</svg>');
  let inner = endIdx > startIdx ? rawSvg.slice(startIdx, endIdx) : rawSvg;

  // Strip any nested <metadata> bloat to keep the composed animated SVG lean
  inner = inner.replace(/<metadata[\s\S]*?<\/metadata>/gi, '');

  // Collect all IDs declared in this frame and rewrite all exact references cleanly
  const ids = new Set<string>();
  for (const m of inner.matchAll(/\bid="([^"]+)"/g)) {
    if (m[1]) ids.add(m[1]);
  }
  if (ids.size > 0) {
    // Rewrite id="..." declarations
    inner = inner.replace(/\bid="([^"]+)"/g, (_m, idVal: string) =>
      ids.has(idVal) ? `id="${prefix}${idVal}"` : `id="${idVal}"`
    );
    // Rewrite url(#...) references
    inner = inner.replace(/url\(#([^)\s"']+)\)/g, (_m, idVal: string) =>
      ids.has(idVal) ? `url(#${prefix}${idVal})` : `url(#${idVal})`
    );
    // Rewrite href="#..." and xlink:href="#..." references
    inner = inner.replace(/((?:xlink:)?href\s*=\s*"#)([^"]+)"/g, (_m, lead: string, idVal: string) =>
      ids.has(idVal) ? `${lead}${prefix}${idVal}"` : `${lead}${idVal}"`
    );
  }

  return { viewBox, innerXml: inner.trim() };
}

/**
 * Extracts a DiceBear 11.x full-canvas background `<rect ... fill="url(#...background-color...)" />`
 * or full-viewBox solid `<rect>` from frame XML so the backdrop stays stationary while the face/head
 * animates smoothly on top. Never touches smaller sprite/body `<rect>` elements (e.g. `pixel-art`).
 */
function extractStaticBackdrop(
  innerXml: string,
  viewBox: string
): { backdrop: string; foreground: string } {
  const vbParts = viewBox.trim().split(/[\s,]+/);
  const vbW = vbParts[2] || '';
  const vbH = vbParts[3] || '';

  const rectRe = /<rect\b[^>]*\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = rectRe.exec(innerXml)) !== null) {
    const tag = m[0];
    // Ignore rects inside <clipPath> / <mask> / <defs>
    const before = innerXml.slice(0, m.index);
    const inClip =
      before.lastIndexOf('<clipPath') > before.lastIndexOf('</clipPath>') ||
      before.lastIndexOf('<mask') > before.lastIndexOf('</mask>') ||
      before.lastIndexOf('<defs') > before.lastIndexOf('</defs>');
    if (inClip) continue;

    const isBgGradient = /\bfill="url\(#[^"]*background-color[^)]*\)"/i.test(tag);
    const isSolidFill = /\bfill="#[0-9a-fA-F]{3,8}"/i.test(tag);
    if (!isBgGradient && !isSolidFill) continue;

    const widthMatch = tag.match(/\bwidth="([^"]+)"/i);
    const heightMatch = tag.match(/\bheight="([^"]+)"/i);
    const xMatch = tag.match(/\bx="([^"]+)"/i);
    const yMatch = tag.match(/\by="([^"]+)"/i);
    const wVal = widthMatch?.[1]?.trim() || '';
    const hVal = heightMatch?.[1]?.trim() || '';
    const xVal = xMatch?.[1]?.trim() || '0';
    const yVal = yMatch?.[1]?.trim() || '0';
    const fullCanvas =
      (wVal === '100%' || (vbW !== '' && wVal === vbW)) &&
      (hVal === '100%' || (vbH !== '' && hVal === vbH)) &&
      (xVal === '0' || xVal === '0px') &&
      (yVal === '0' || yVal === '0px');

    if (isBgGradient || fullCanvas) {
      return {
        backdrop: tag,
        foreground: innerXml.slice(0, m.index) + innerXml.slice(m.index + tag.length),
      };
    }
  }

  return { backdrop: '', foreground: innerXml };
}

function buildMotionCss(motion: ExpressionMotionMode, cycleSec: number): string {
  if (motion === 'still') return '';
  const dur = Number(Math.max(1.0, cycleSec).toFixed(2));
  if (motion === 'nod') {
    return `
.iw-motion { transform-box: view-box; transform-origin: 50% 62%; animation: iw-nod ${dur}s ease-in-out infinite; }
@keyframes iw-nod {
  0%, 100% { transform: translateY(0px) rotate(0deg); }
  25% { transform: translateY(-2.2%) rotate(-1.6deg); }
  50% { transform: translateY(1.2%) rotate(1.4deg); }
  75% { transform: translateY(-1.5%) rotate(-0.8deg); }
}`;
  }
  if (motion === 'bounce') {
    return `
.iw-motion { transform-box: view-box; transform-origin: 50% 75%; animation: iw-bounce ${dur}s cubic-bezier(0.45, 0.05, 0.55, 0.95) infinite; }
@keyframes iw-bounce {
  0%, 100% { transform: translateY(0px) scale(1, 1); }
  22% { transform: translateY(-3.5%) scale(1.02, 1.03); }
  45% { transform: translateY(0.8%) scale(1.015, 0.985); }
  68% { transform: translateY(-2.4%) rotate(1.8deg) scale(1.01, 1.02); }
}`;
  }
  // default: 'groove'
  return `
.iw-motion { transform-box: view-box; transform-origin: 50% 58%; animation: iw-groove ${dur}s ease-in-out infinite; }
@keyframes iw-groove {
  0%, 100% { transform: translateY(0px) rotate(0deg); }
  33% { transform: translateY(-1.6%) rotate(-1.3deg); }
  66% { transform: translateY(-0.6%) rotate(1.3deg); }
}`;
}

/**
 * Composes 1–6 DiceBear 11.x expression frame SVGs into a SINGLE self-contained,
 * zero-JavaScript animated SVG (`image/svg+xml`) that plays natively inside `<img>` tags,
 * wallets, marketplaces, and block explorers.
 */
export function composeAnimatedExpressionSvg(params: {
  frameSvgs: string[];
  weights?: number[];
  motion?: ExpressionMotionMode;
  cycleSec?: number;
  speed?: number;
}): string {
  const validSvgs = params.frameSvgs.filter((s) => /<svg[\s>]/i.test(String(s || '')));
  if (validSvgs.length === 0) {
    throw new Error('Cannot compose animated expression SVG with zero valid frames.');
  }

  const speed = clampExpressionSpeed(params.speed ?? 1);
  const baseCycle = Number(params.cycleSec ?? 2.6);
  const totalSec = Number(Math.max(0.6, baseCycle / speed).toFixed(2));
  const motion = normalizeExpressionMotion(params.motion);

  const parsed = validSvgs.map((svg, idx) => namespaceSvgFragment(svg, `f${idx}_`));
  const viewBox = parsed[0]!.viewBox;

  // Separate static background from frame 0 so backdrop stays rock-solid while head/face animates
  const bgGradientDefs: string[] = [];
  const frameGroups: string[] = [];
  let staticBackdropRect = '';

  parsed.forEach((frag, idx) => {
    const { backdrop, foreground } = extractStaticBackdrop(frag.innerXml, frag.viewBox);
    if (idx === 0 && backdrop) {
      staticBackdropRect = backdrop;
      // Extract the referenced background gradient <defs> from frame 0 if present? It stays in frame 0's <defs>,
      // wait: if frame 0 gets opacity: 0, <defs> inside frame 0 STILL renders for `url(#f0_background-color-...)`!
      // To be 100% safe across every SVG renderer (Chromium, WebKit, Gecko), hoist <defs> to the root <svg>!
    }
    // Hoist <defs> out of every frame to the root <svg> so opacity:0 never hides clipPaths/gradients in any viewer
    let bodyOnly = foreground;
    bodyOnly = bodyOnly.replace(/<defs\b[^>]*>([\s\S]*?)<\/defs>/gi, (_m, innerDefs: string) => {
      bgGradientDefs.push(innerDefs.trim());
      return '';
    });
    frameGroups.push(`<g class="iw-frame iw-f${idx}">${bodyOnly.trim()}</g>`);
  });

  // Compute smooth cross-fade timeline slices (frame 0 anchors opacity:1 underneath so there is zero translucent dip!)
  const rawWeights = validSvgs.map((_, i) => {
    const w = Number(params.weights?.[i] ?? 1);
    return Number.isFinite(w) && w > 0 ? w : 1;
  });
  const weightSum = rawWeights.reduce((acc, w) => acc + w, 0) || validSvgs.length;

  const frameCssLines: string[] = [];
  if (validSvgs.length === 1) {
    frameCssLines.push('.iw-frame { opacity: 1; }');
  } else {
    frameCssLines.push('.iw-frame { opacity: 0; will-change: opacity; }');
    frameCssLines.push('.iw-f0 { opacity: 1; }');
    let cursor = rawWeights[0]!;
    for (let i = 1; i < validSvgs.length; i += 1) {
      const startPct = (cursor / weightSum) * 100;
      const sliceSpan = (rawWeights[i]! / weightSum) * 100;
      cursor += rawWeights[i]!;
      const endPct = i === validSvgs.length - 1 ? 100 : (cursor / weightSum) * 100;
      const fade = Math.min(4.2, Math.max(1.2, sliceSpan * 0.18));
      const inStart = Number(Math.max(0.01, startPct - fade * 0.5).toFixed(3));
      const inEnd = Number(Math.min(endPct - 0.1, startPct + fade).toFixed(3));
      const outStart = Number(Math.max(inEnd + 0.1, endPct - fade).toFixed(3));
      const outEnd = Number(Math.min(99.99, endPct + fade * 0.35).toFixed(3));
      const kfName = `iw-f${i}`;
      const kfBody =
        i === validSvgs.length - 1
          ? `0% { opacity: 0; } ${inStart}% { opacity: 0; } ${inEnd}% { opacity: 1; } ${outStart}% { opacity: 1; } 100% { opacity: 0; }`
          : `0% { opacity: 0; } ${inStart}% { opacity: 0; } ${inEnd}% { opacity: 1; } ${outStart}% { opacity: 1; } ${outEnd}% { opacity: 0; } 100% { opacity: 0; }`;
      frameCssLines.push(
        `.iw-f${i} { animation: ${kfName} ${totalSec}s cubic-bezier(0.4, 0, 0.2, 1) infinite; }`,
        `@keyframes ${kfName} { ${kfBody} }`
      );
    }
  }

  const motionCss = buildMotionCss(motion, totalSec);
  const styleBlock = `<style>${frameCssLines.join('\n')}${motionCss}</style>`;
  const defsBlock = bgGradientDefs.length > 0 ? `<defs>${bgGradientDefs.join('\n')}</defs>` : '';

  const composed = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" fill="none" shape-rendering="auto" role="img" aria-label="Animated Expression Avatar">${defsBlock}${styleBlock}${staticBackdropRect}<g class="iw-motion">${frameGroups.join('')}</g></svg>`;

  return sanitizeSvgContent(composed).toString('utf8');
}

// ── Shared Fast IPv4 DiceBear Asset Fetcher & Composed Animation Cache ──

interface CachedDiceBearAsset {
  buffer: Buffer;
  contentType: string;
  cachedAt: number;
}

const DICEBEAR_HOST = 'api.dicebear.com';
const DICEBEAR_IPV4_TTL_MS = 30 * 60 * 1000;
const DICEBEAR_ASSET_TTL_MS = 60 * 60 * 1000;
const DICEBEAR_LRU_MAX = 400;
const COMPOSED_LRU_MAX = 250;

let cachedDiceBearIpv4: { ip: string; expiresAt: number } | null = null;
const dicebearAssetCache = new Map<string, CachedDiceBearAsset>();
const dicebearInflight = new Map<string, Promise<CachedDiceBearAsset>>();
const composedExprCache = new Map<string, { svg: string; cachedAt: number }>();
const dicebearIpv4Agent = new https.Agent({ keepAlive: true, maxSockets: 24 });

async function resolveDiceBearIpv4(): Promise<string> {
  const now = Date.now();
  if (cachedDiceBearIpv4 && cachedDiceBearIpv4.expiresAt > now) {
    return cachedDiceBearIpv4.ip;
  }
  let ips: string[] = [];
  try {
    const fastResolver = new dns.promises.Resolver({ timeout: 2000, tries: 2 });
    fastResolver.setServers(['1.1.1.1', '8.8.8.8']);
    ips = await fastResolver.resolve4(DICEBEAR_HOST);
  } catch {
    ips = await dns.promises.resolve4(DICEBEAR_HOST);
  }
  const ip = ips[0];
  if (!ip) {
    throw new Error('Unable to resolve IPv4 address for api.dicebear.com');
  }
  cachedDiceBearIpv4 = { ip, expiresAt: now + DICEBEAR_IPV4_TTL_MS };
  return ip;
}

export async function fetchDiceBearAssetOverIpv4(upstreamUrl: string): Promise<CachedDiceBearAsset> {
  const cached = dicebearAssetCache.get(upstreamUrl);
  if (cached && Date.now() - cached.cachedAt < DICEBEAR_ASSET_TTL_MS) {
    dicebearAssetCache.delete(upstreamUrl);
    dicebearAssetCache.set(upstreamUrl, cached);
    return cached;
  }
  const existing = dicebearInflight.get(upstreamUrl);
  if (existing) return existing;

  const task = (async (): Promise<CachedDiceBearAsset> => {
    const ipv4 = await resolveDiceBearIpv4();
    const lookup: any = (_hostname: string, opts: any, cb: any) => {
      const callback = typeof opts === 'function' ? opts : cb;
      if (opts && typeof opts === 'object' && opts.all) {
        callback(null, [{ address: ipv4, family: 4 }]);
        return;
      }
      callback(null, ipv4, 4);
    };

    const asset = await new Promise<CachedDiceBearAsset>((resolve, reject) => {
      const parsed = new URL(upstreamUrl);
      const req = https.get(
        upstreamUrl,
        {
          headers: {
            Accept: 'image/svg+xml,image/png,*/*',
            'User-Agent': 'iWallet-NFT-Studio/1.0',
          },
          agent: dicebearIpv4Agent,
          lookup,
          timeout: 8000,
        },
        (upstreamRes) => {
          const status = upstreamRes.statusCode || 502;
          const chunks: Buffer[] = [];
          upstreamRes.on('data', (c: Buffer) => chunks.push(c));
          upstreamRes.on('end', () => {
            if (status < 200 || status >= 300) {
              reject(new Error(`DiceBear upstream HTTP ${status}`));
              return;
            }
            resolve({
              buffer: Buffer.concat(chunks),
              contentType:
                String(upstreamRes.headers['content-type'] || '').trim() ||
                (parsed.pathname.endsWith('/png') ? 'image/png' : 'image/svg+xml'),
              cachedAt: Date.now(),
            });
          });
        }
      );
      req.on('timeout', () => {
        req.destroy(new Error('DiceBear IPv4 upstream timeout'));
      });
      req.on('error', reject);
    });

    dicebearAssetCache.set(upstreamUrl, asset);
    while (dicebearAssetCache.size > DICEBEAR_LRU_MAX) {
      const oldest = dicebearAssetCache.keys().next().value;
      if (!oldest) break;
      dicebearAssetCache.delete(oldest);
    }
    return asset;
  })();

  dicebearInflight.set(upstreamUrl, task);
  try {
    return await task;
  } finally {
    dicebearInflight.delete(upstreamUrl);
  }
}

export interface RenderDiceBearExpressionSvgParams {
  style: string;
  seed: string;
  preset?: ExpressionAnimationPresetId | string | null;
  customFrames?: Array<Record<string, string>> | null;
  motion?: ExpressionMotionMode | string | null;
  speed?: number | string | null;
  backgroundColor?: string;
  backgroundFill?: DiceBearBackgroundFill;
}

/**
 * Fetches all expression frame SVGs for a static DiceBear 11.x avatar in parallel over IPv4
 * and composes them into a cached, self-contained animated SVG (`image/svg+xml`).
 */
export async function renderDiceBearExpressionSvg(
  params: RenderDiceBearExpressionSvgParams
): Promise<{ svg: string; style: DiceBearStyleSlug; frameCount: number; preset: ExpressionAnimationPresetId | 'custom' }> {
  const cleanStyle = normalizeDiceBearStyle(params.style) || 'avataaars';
  const preset = normalizeExpressionPreset(params.preset) || 'wink_smile';
  const motion = normalizeExpressionMotion(params.motion);
  const speed = clampExpressionSpeed(params.speed);
  const seed = String(params.seed || 'iwallet-nft').trim() || 'iwallet-nft';

  const frames = resolveExpressionFramesForStyle({
    style: cleanStyle,
    preset,
    customFrames: params.customFrames,
  });

  const presetMeta = EXPRESSION_ANIMATION_PRESETS.find((p) => p.id === preset);
  const cycleSec = presetMeta?.defaultCycleSec ?? 2.6;
  const cacheKey = JSON.stringify({
    cleanStyle,
    seed,
    frames: frames.map((f) => f.params),
    motion,
    speed,
    bg: params.backgroundColor || '',
    fill: params.backgroundFill || 'solid',
  });

  const cached = composedExprCache.get(cacheKey);
  if (cached && Date.now() - cached.cachedAt < DICEBEAR_ASSET_TTL_MS) {
    composedExprCache.delete(cacheKey);
    composedExprCache.set(cacheKey, cached);
    return {
      svg: cached.svg,
      style: cleanStyle,
      frameCount: frames.length,
      preset: params.customFrames?.length ? 'custom' : preset,
    };
  }

  const frameUrls = frames.map((f) =>
    buildDiceBearExpressionFrameUrl({
      style: cleanStyle,
      seed,
      frameParams: f.params,
      backgroundColor: params.backgroundColor,
      backgroundFill: params.backgroundFill,
    })
  );

  const fetched = await Promise.all(frameUrls.map((u) => fetchDiceBearAssetOverIpv4(u)));
  const svg = composeAnimatedExpressionSvg({
    frameSvgs: fetched.map((a) => a.buffer.toString('utf8')),
    weights: frames.map((f) => f.weight ?? 1),
    motion,
    cycleSec,
    speed,
  });

  composedExprCache.set(cacheKey, { svg, cachedAt: Date.now() });
  while (composedExprCache.size > COMPOSED_LRU_MAX) {
    const oldest = composedExprCache.keys().next().value;
    if (!oldest) break;
    composedExprCache.delete(oldest);
  }

  return {
    svg,
    style: cleanStyle,
    frameCount: frames.length,
    preset: params.customFrames?.length ? 'custom' : preset,
  };
}

export function buildExpressionPresetsPayload(style?: string | null) {
  const normalized = style ? normalizeDiceBearStyle(style) : null;
  return {
    dicebearBaseUrl: DICEBEAR_BASE_URL,
    presets: EXPRESSION_ANIMATION_PRESETS,
    motions: EXPRESSION_MOTION_MODES,
    supportedStyles: EXPRESSION_SUPPORTED_STYLES,
    ...(normalized
      ? {
          style: normalized,
          supported: supportsFaceExpressionAnimation(normalized),
          traitOptions: getStyleExpressionTraitOptions(normalized),
        }
      : {}),
  };
}
