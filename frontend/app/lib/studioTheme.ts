'use client';

import { OFFICIAL_WALLPAPER_ICON_INNER_SVG } from './wallpaperIconPaths';

export type StudioThemeMode = 'light' | 'dark';
export type StudioThemePreference = 'system' | 'light' | 'dark';

export interface StudioThemeTokens {
  mode: StudioThemeMode;
  isDark: boolean;
  // Core surfaces
  canvasBg: string;
  sidebarBg: string;
  sidebarBorder: string;
  sidebarHoverBg: string;
  sidebarActiveBg: string;
  sidebarCardBg: string;
  sidebarCardBorder: string;
  // Composer & tucked bar
  composerBg: string;
  composerBorder: string;
  composerFocusBorder: string;
  composerShadow: string;
  composerTrayBg: string;
  composerTrayBorder: string;
  // Chips & buttons
  chipBg: string;
  chipHoverBg: string;
  chipBorder: string;
  chipText: string;
  iconBtnBg: string;
  iconBtnHoverBg: string;
  iconBtnBorder: string;
  iconBtnText: string;
  sendIdleBg: string;
  sendIdleText: string;
  sendActiveBg: string;
  sendActiveText: string;
  // Top pill & badges
  topPillBg: string;
  topPillBorder: string;
  topPillText: string;
  badgeNewBg: string;
  badgeNewText: string;
  // Text hierarchy
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  textPlaceholder: string;
  // Conversation bubbles & stage
  userBubbleBg: string;
  userBubbleBorder: string;
  userBubbleText: string;
  agentText: string;
  agentLabel: string;
  userLabel: string;
  dividerLine: string;
  dividerPillBg: string;
  dividerPillBorder: string;
  dividerPillText: string;
  // Popovers (slash menu, @mentions, search)
  popoverBg: string;
  popoverBorder: string;
  popoverShadow: string;
  popoverRowHoverBg: string;
  // Scrollbar
  scrollThumb: string;
  // Accent
  accent: string;
  accentSoftBg: string;
  accentBorder: string;
  // Telegram-modeled chat shell tokens
  tgAccent: string;
  tgAccentHover: string;
  tgActiveBg: string;
  tgActiveText: string;
  tgActiveSubtext: string;
  tgSearchBg: string;
  tgSearchFocusBorder: string;
  tgHeaderBg: string;
  tgHeaderBorder: string;
  tgIncomingBubbleBg: string;
  tgIncomingBubbleBorder: string;
  tgIncomingBubbleShadow: string;
  tgIncomingSender: string;
  tgIncomingMeta: string;
  tgOutgoingBubbleBg: string;
  tgOutgoingBubbleBorder: string;
  tgOutgoingBubbleText: string;
  tgOutgoingMeta: string;
  tgDatePillBg: string;
  tgDatePillText: string;
  tgSeparatorBg: string;
  tgMenuBg: string;
  tgMenuBorder: string;
  tgMenuShadow: string;
  tgToggleOffBg: string;
  tgToggleOnBg: string;
  tgGlassBg: string;
  tgGlassBgStrong: string;
  tgGlassBorder: string;
  tgGlassShadow: string;
  tgGlassPillBg: string;
}

export const LIGHT_STUDIO_THEME: StudioThemeTokens = {
  mode: 'light',
  isDark: false,
  // Apple HIG Light System Surfaces
  canvasBg: '#ffffff',
  sidebarBg: '#f5f5f7',
  sidebarBorder: 'rgba(60, 60, 67, 0.12)',
  sidebarHoverBg: 'rgba(118, 118, 128, 0.10)',
  sidebarActiveBg: 'rgba(118, 118, 128, 0.16)',
  sidebarCardBg: '#ffffff',
  sidebarCardBorder: 'rgba(60, 60, 67, 0.12)',
  composerBg: '#ffffff',
  composerBorder: 'rgba(60, 60, 67, 0.14)',
  composerFocusBorder: 'rgba(60, 60, 67, 0.28)',
  composerShadow: '0 8px 28px rgba(0, 0, 0, 0.06), 0 1px 3px rgba(0, 0, 0, 0.04)',
  composerTrayBg: '#f5f5f7',
  composerTrayBorder: 'rgba(60, 60, 67, 0.12)',
  chipBg: '#ffffff',
  chipHoverBg: '#f5f5f7',
  chipBorder: 'rgba(60, 60, 67, 0.14)',
  chipText: '#1d1d1f',
  iconBtnBg: 'transparent',
  iconBtnHoverBg: 'rgba(118, 118, 128, 0.12)',
  iconBtnBorder: 'rgba(60, 60, 67, 0.14)',
  iconBtnText: '#6e6e73',
  sendIdleBg: 'rgba(118, 118, 128, 0.22)',
  sendIdleText: '#ffffff',
  sendActiveBg: '#18181b',
  sendActiveText: '#ffffff',
  topPillBg: 'rgba(118, 118, 128, 0.10)',
  topPillBorder: 'rgba(60, 60, 67, 0.12)',
  topPillText: '#1d1d1f',
  badgeNewBg: 'rgba(24, 24, 27, 0.08)',
  badgeNewText: '#18181b',
  // Apple HIG Light Labels
  textPrimary: '#1d1d1f',
  textSecondary: '#6e6e73',
  textMuted: '#86868b',
  textPlaceholder: '#86868b',
  // Conversation bubbles & stage (Apple Messages clarity & deference)
  userBubbleBg: '#f5f5f7',
  userBubbleBorder: 'rgba(60, 60, 67, 0.10)',
  userBubbleText: '#1d1d1f',
  agentText: '#1d1d1f',
  agentLabel: '#6e6e73',
  userLabel: '#86868b',
  dividerLine: 'rgba(60, 60, 67, 0.12)',
  dividerPillBg: '#f5f5f7',
  dividerPillBorder: 'rgba(60, 60, 67, 0.12)',
  dividerPillText: '#6e6e73',
  // Popovers & menus (Apple macOS / iOS Vibrancy)
  popoverBg: 'rgba(255, 255, 255, 0.92)',
  popoverBorder: 'rgba(60, 60, 67, 0.14)',
  popoverShadow: '0 16px 48px rgba(0, 0, 0, 0.10), 0 2px 6px rgba(0, 0, 0, 0.04)',
  popoverRowHoverBg: 'rgba(118, 118, 128, 0.10)',
  scrollThumb: 'rgba(60, 60, 67, 0.18)',
  // Single restrained dark obsidian accent
  accent: '#18181b',
  accentSoftBg: 'rgba(24, 24, 27, 0.08)',
  accentBorder: 'rgba(24, 24, 27, 0.24)',
  // Unified Apple HIG Chat Shell Tokens
  tgAccent: '#18181b',
  tgAccentHover: '#27272a',
  tgActiveBg: 'rgba(118, 118, 128, 0.15)',
  tgActiveText: '#1d1d1f',
  tgActiveSubtext: '#6e6e73',
  tgSearchBg: 'rgba(118, 118, 128, 0.12)',
  tgSearchFocusBorder: 'rgba(60, 60, 67, 0.28)',
  tgHeaderBg: 'rgba(255, 255, 255, 0.78)',
  tgHeaderBorder: 'rgba(60, 60, 67, 0.12)',
  tgIncomingBubbleBg: 'rgba(255, 255, 255, 0.94)',
  tgIncomingBubbleBorder: 'rgba(60, 60, 67, 0.10)',
  tgIncomingBubbleShadow: '0 1px 3px rgba(0, 0, 0, 0.05)',
  tgIncomingSender: '#6e6e73',
  tgIncomingMeta: '#86868b',
  tgOutgoingBubbleBg: '#f5f5f7',
  tgOutgoingBubbleBorder: 'rgba(60, 60, 67, 0.10)',
  tgOutgoingBubbleText: '#1d1d1f',
  tgOutgoingMeta: '#6e6e73',
  tgDatePillBg: 'rgba(29, 29, 31, 0.62)',
  tgDatePillText: '#ffffff',
  tgSeparatorBg: 'rgba(60, 60, 67, 0.10)',
  tgMenuBg: 'rgba(255, 255, 255, 0.86)',
  tgMenuBorder: 'rgba(60, 60, 67, 0.14)',
  tgMenuShadow: '0 16px 48px rgba(0, 0, 0, 0.12), 0 2px 6px rgba(0, 0, 0, 0.04)',
  tgToggleOffBg: 'rgba(120, 120, 128, 0.28)',
  tgToggleOnBg: '#34c759',
  tgGlassBg: 'rgba(255, 255, 255, 0.72)',
  tgGlassBgStrong: 'rgba(255, 255, 255, 0.84)',
  tgGlassBorder: 'rgba(60, 60, 67, 0.12)',
  tgGlassShadow: '0 8px 28px rgba(0, 0, 0, 0.07), 0 1px 3px rgba(0, 0, 0, 0.04)',
  tgGlassPillBg: 'rgba(118, 118, 128, 0.10)',
};

export const DARK_STUDIO_THEME: StudioThemeTokens = {
  mode: 'dark',
  isDark: true,
  // Refined Graphite Midnight Slate Dark Surfaces (Zero Pitch-Black Void)
  canvasBg: '#12151c',
  sidebarBg: '#161a23',
  sidebarBorder: 'rgba(255, 255, 255, 0.09)',
  sidebarHoverBg: 'rgba(148, 163, 184, 0.14)',
  sidebarActiveBg: 'rgba(148, 163, 184, 0.22)',
  sidebarCardBg: '#202532',
  sidebarCardBorder: 'rgba(255, 255, 255, 0.09)',
  composerBg: '#1b1f29',
  composerBorder: 'rgba(255, 255, 255, 0.11)',
  composerFocusBorder: 'rgba(255, 255, 255, 0.24)',
  composerShadow: '0 14px 40px rgba(0, 0, 0, 0.42)',
  composerTrayBg: '#1b1f29',
  composerTrayBorder: 'rgba(255, 255, 255, 0.09)',
  chipBg: 'rgba(148, 163, 184, 0.12)',
  chipHoverBg: 'rgba(148, 163, 184, 0.20)',
  chipBorder: 'rgba(255, 255, 255, 0.10)',
  chipText: '#f3f5f9',
  iconBtnBg: 'transparent',
  iconBtnHoverBg: 'rgba(148, 163, 184, 0.16)',
  iconBtnBorder: 'rgba(255, 255, 255, 0.10)',
  iconBtnText: '#a6aec0',
  sendIdleBg: 'rgba(148, 163, 184, 0.22)',
  sendIdleText: 'rgba(243, 245, 249, 0.46)',
  sendActiveBg: '#f3f5f9',
  sendActiveText: '#0f1117',
  topPillBg: 'rgba(148, 163, 184, 0.14)',
  topPillBorder: 'rgba(255, 255, 255, 0.10)',
  topPillText: '#f3f5f9',
  badgeNewBg: 'rgba(243, 245, 249, 0.14)',
  badgeNewText: '#f3f5f9',
  // Crisp Cool-White Dark Labels
  textPrimary: '#f3f5f9',
  textSecondary: '#a6aec0',
  textMuted: '#7d8699',
  textPlaceholder: '#7d8699',
  // Conversation bubbles & stage
  userBubbleBg: '#232937',
  userBubbleBorder: 'rgba(255, 255, 255, 0.09)',
  userBubbleText: '#f3f5f9',
  agentText: '#f3f5f9',
  agentLabel: '#a6aec0',
  userLabel: '#7d8699',
  dividerLine: 'rgba(255, 255, 255, 0.09)',
  dividerPillBg: '#1b1f29',
  dividerPillBorder: 'rgba(255, 255, 255, 0.10)',
  dividerPillText: '#a6aec0',
  // Popovers & menus
  popoverBg: 'rgba(26, 30, 40, 0.94)',
  popoverBorder: 'rgba(255, 255, 255, 0.11)',
  popoverShadow: '0 20px 56px rgba(0, 0, 0, 0.50)',
  popoverRowHoverBg: 'rgba(148, 163, 184, 0.16)',
  scrollThumb: 'rgba(243, 245, 249, 0.18)',
  // Single restrained adaptive titanium accent
  accent: '#f3f5f9',
  accentSoftBg: 'rgba(243, 245, 249, 0.12)',
  accentBorder: 'rgba(243, 245, 249, 0.28)',
  // Unified Graphite Chat Shell Tokens
  tgAccent: '#f3f5f9',
  tgAccentHover: '#ffffff',
  tgActiveBg: 'rgba(148, 163, 184, 0.20)',
  tgActiveText: '#f3f5f9',
  tgActiveSubtext: '#a6aec0',
  tgSearchBg: 'rgba(148, 163, 184, 0.14)',
  tgSearchFocusBorder: 'rgba(255, 255, 255, 0.26)',
  tgHeaderBg: 'rgba(24, 28, 37, 0.82)',
  tgHeaderBorder: 'rgba(255, 255, 255, 0.09)',
  tgIncomingBubbleBg: 'rgba(28, 33, 44, 0.94)',
  tgIncomingBubbleBorder: 'rgba(255, 255, 255, 0.09)',
  tgIncomingBubbleShadow: '0 2px 10px rgba(0, 0, 0, 0.28)',
  tgIncomingSender: '#a6aec0',
  tgIncomingMeta: '#7d8699',
  tgOutgoingBubbleBg: '#232937',
  tgOutgoingBubbleBorder: 'rgba(255, 255, 255, 0.09)',
  tgOutgoingBubbleText: '#f3f5f9',
  tgOutgoingMeta: '#a6aec0',
  tgDatePillBg: 'rgba(26, 30, 40, 0.86)',
  tgDatePillText: '#f3f5f9',
  tgSeparatorBg: 'rgba(255, 255, 255, 0.08)',
  tgMenuBg: 'rgba(26, 30, 40, 0.92)',
  tgMenuBorder: 'rgba(255, 255, 255, 0.11)',
  tgMenuShadow: '0 20px 56px rgba(0, 0, 0, 0.50)',
  tgToggleOffBg: 'rgba(148, 163, 184, 0.30)',
  tgToggleOnBg: '#34d399',
  tgGlassBg: 'rgba(24, 28, 37, 0.78)',
  tgGlassBgStrong: 'rgba(24, 28, 37, 0.90)',
  tgGlassBorder: 'rgba(255, 255, 255, 0.10)',
  tgGlassShadow: '0 14px 40px rgba(0, 0, 0, 0.42), 0 1px 3px rgba(0, 0, 0, 0.22)',
  tgGlassPillBg: 'rgba(148, 163, 184, 0.16)',
};

export function getStudioTheme(mode: StudioThemeMode): StudioThemeTokens {
  return mode === 'dark' ? DARK_STUDIO_THEME : LIGHT_STUDIO_THEME;
}

const THEME_STORAGE_KEY = 'iwallet:studio_theme:v1';

export function getSystemStudioThemeMode(): StudioThemeMode {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'light';
  }
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function resolveStudioThemeMode(preference: StudioThemePreference): StudioThemeMode {
  if (preference === 'dark' || preference === 'light') return preference;
  return getSystemStudioThemeMode();
}

export function loadStudioThemePreference(): StudioThemePreference {
  if (typeof window === 'undefined') return 'system';
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'dark') return 'dark';
    // Migrate legacy explicit 'light' values to 'system' so Night Mode OFF always tracks OS theme
    if (raw === 'light') {
      window.localStorage.setItem(THEME_STORAGE_KEY, 'system');
    }
  } catch {
    // ignore
  }
  return 'system';
}

export function saveStudioThemePreference(preference: StudioThemePreference): void {
  if (typeof window === 'undefined') return;
  try {
    const normalized: StudioThemePreference = preference === 'dark' ? 'dark' : 'system';
    window.localStorage.setItem(THEME_STORAGE_KEY, normalized);
  } catch {
    // ignore
  }
}

export function loadStudioThemeMode(): StudioThemeMode {
  return resolveStudioThemeMode(loadStudioThemePreference());
}

export function saveStudioThemeMode(mode: StudioThemeMode): void {
  saveStudioThemePreference(mode);
}

const WALLPAPER_STORAGE_KEY = 'iwallet:tg_wallpaper:v1';

export function loadChatWallpaperEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(WALLPAPER_STORAGE_KEY);
    if (raw === '0' || raw === 'false') return false;
  } catch {
    // ignore
  }
  return true;
}

export function saveChatWallpaperEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(WALLPAPER_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
}

/**
 * Seamless 640x640 Apple HIG monochrome wallpaper featuring official international
 * standard vector marks (@web3icons/core) for all supported assets & chains, with
 * LOFI the Yeti (Sui) and Stellar prominently elevated as signature hero focal emblems.
 */
interface WallpaperPlacement {
  key: keyof typeof OFFICIAL_WALLPAPER_ICON_INNER_SVG;
  x: number;
  y: number;
  rot: number;
  scale: number;
  tier?: 'hero' | 'vault' | 'asset';
}

const WALLPAPER_HERO_PLACEMENTS: readonly WallpaperPlacement[] = [
  { key: 'lofi', x: 152, y: 150, rot: -5, scale: 2.22, tier: 'hero' },
  { key: 'stellar', x: 472, y: 154, rot: 6, scale: 2.05, tier: 'hero' },
  { key: 'stellar', x: 162, y: 472, rot: -5, scale: 2.05, tier: 'hero' },
  { key: 'lofi', x: 478, y: 474, rot: 5, scale: 2.22, tier: 'hero' },
];

const WALLPAPER_ASSET_PLACEMENTS: readonly WallpaperPlacement[] = [
  // Primary Sui vault icon (~10% below LOFI/Stellar size, subtle secondary elevation)
  { key: 'sui', x: 361, y: 38, rot: -11, scale: 1.96, tier: 'vault' },
  { key: 'sui', x: 317, y: 479, rot: -9, scale: 1.94, tier: 'vault' },
  // Official international standard icons for all supported assets & chains (~10% less than LOFI/Stellar)
  { key: 'usdc', x: 268, y: 53, rot: -8, scale: 1.92 },
  { key: 'usdt', x: 212, y: 283, rot: 12, scale: 1.92 },
  { key: 'btc', x: 28, y: 176, rot: -6, scale: 1.9 },
  { key: 'eth', x: 388, y: 346, rot: 10, scale: 1.94 },
  { key: 'sol', x: 149, y: 337, rot: -12, scale: 1.88 },
  { key: 'bnb', x: 541, y: 28, rot: 7, scale: 1.9 },
  { key: 'base', x: 612, y: 216, rot: -9, scale: 1.78 },
  { key: 'arb', x: 36, y: 98, rot: 11, scale: 1.88 },
  { key: 'pol', x: 551, y: 386, rot: -7, scale: 1.86 },
  { key: 'ada', x: 293, y: 576, rot: 8, scale: 1.96 },
  { key: 'ton', x: 269, y: 359, rot: -10, scale: 1.86 },
  { key: 'xrp', x: 500, y: 307, rot: 6, scale: 1.86 },
  { key: 'near', x: 451, y: 28, rot: -12, scale: 1.84 },
  { key: 'avax', x: 329, y: 257, rot: 10, scale: 1.86 },
  { key: 'trx', x: 209, y: 604, rot: -8, scale: 1.84 },
  { key: 'doge', x: 344, y: 408, rot: 9, scale: 1.82 },
  { key: 'op', x: 72, y: 283, rot: -6, scale: 1.84 },
  { key: 'apt', x: 612, y: 486, rot: 12, scale: 1.84 },
  { key: 'ltc', x: 601, y: 69, rot: 9, scale: 1.84 },
  { key: 'cetus', x: 150, y: 28, rot: 7, scale: 1.86 },
  { key: 'shx', x: 55, y: 577, rot: -11, scale: 1.86 },
  { key: 'bch', x: 421, y: 272, rot: 8, scale: 1.82 },
  { key: 'zec', x: 574, y: 271, rot: -7, scale: 1.82 },
  { key: 'strk', x: 339, y: 139, rot: 10, scale: 1.86 },
  { key: 'gno', x: 387, y: 574, rot: -10, scale: 1.84 },
  { key: 'link', x: 277, y: 186, rot: 6, scale: 1.84 },
  { key: 'aave', x: 612, y: 343, rot: -8, scale: 1.82 },
  { key: 'dai', x: 48, y: 28, rot: 11, scale: 1.84 },
  { key: 'dash', x: 44, y: 393, rot: -9, scale: 1.82 },
];

function renderOfficialIconAt(p: WallpaperPlacement): string {
  const inner = OFFICIAL_WALLPAPER_ICON_INNER_SVG[p.key];
  if (!inner) return '';
  return `<g transform="translate(${p.x} ${p.y}) rotate(${p.rot}) scale(${p.scale}) translate(-12 -12)">${inner}</g>`;
}

function buildEcosystemWallpaperSvg(
  inkColor: string,
  baseOpacity: string,
  vaultOpacity: string,
  stellarHeroOpacity: string,
  lofiHeroOpacity: string
): string {
  const assetLayer = WALLPAPER_ASSET_PLACEMENTS.filter((p) => p.tier !== 'vault')
    .map(renderOfficialIconAt)
    .join('');

  const vaultLayer = WALLPAPER_ASSET_PLACEMENTS.filter((p) => p.tier === 'vault')
    .map(renderOfficialIconAt)
    .join('');

  const stellarHeroLayer = WALLPAPER_HERO_PLACEMENTS.filter((p) => p.key === 'stellar')
    .map(renderOfficialIconAt)
    .join('');

  const lofiHeroLayer = WALLPAPER_HERO_PLACEMENTS.filter((p) => p.key === 'lofi')
    .map(renderOfficialIconAt)
    .join('');

  // Subtle minimal geometric dot accents tucked cleanly in open breathing pockets
  const ambientDots =
    `<circle cx="242" cy="120" r="2.1"/><circle cx="388" cy="212" r="2.1"/>` +
    `<circle cx="96" cy="348" r="2"/><circle cx="436" cy="368" r="2.1"/>` +
    `<circle cx="256" cy="436" r="2"/><circle cx="548" cy="176" r="2"/>` +
    `<circle cx="114" cy="542" r="2.1"/><circle cx="526" cy="574" r="2.1"/>`;

  return encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640" viewBox="0 0 640 640" fill="none">` +
      `<g fill="${inkColor}" fill-opacity="${baseOpacity}" stroke="none">${assetLayer}${ambientDots}</g>` +
      `<g fill="${inkColor}" fill-opacity="${vaultOpacity}" stroke="none">${vaultLayer}</g>` +
      `<g fill="${inkColor}" fill-opacity="${stellarHeroOpacity}" stroke="none">${stellarHeroLayer}</g>` +
      `<g fill="${inkColor}" fill-opacity="${lofiHeroOpacity}" stroke="${inkColor}" stroke-opacity="${lofiHeroOpacity}" stroke-width="0.24" stroke-linejoin="round">${lofiHeroLayer}</g>` +
    `</svg>`
  );
}

const TG_LIGHT_PATTERN_SVG = buildEcosystemWallpaperSvg(
  '#272420',
  '0.085',
  '0.12',
  '0.27',
  '0.35'
);
const TG_DARK_PATTERN_SVG = buildEcosystemWallpaperSvg(
  '#eae6df',
  '0.075',
  '0.112',
  '0.25',
  '0.33'
);

export function getTelegramWallpaperStyle(
  isDark: boolean,
  enabled = true
): { backgroundColor: string; backgroundImage: string; backgroundSize?: string; backgroundRepeat?: string } {
  if (!enabled) {
    return isDark
      ? {
          backgroundColor: '#101319',
          backgroundImage: 'none',
        }
      : {
          backgroundColor: '#f1f0ec',
          backgroundImage: 'none',
        };
  }
  if (isDark) {
    return {
      backgroundColor: '#101319',
      backgroundImage: `url("data:image/svg+xml,${TG_DARK_PATTERN_SVG}"), radial-gradient(ellipse 72% 54% at 18% 16%, rgba(148, 163, 184, 0.08) 0%, transparent 62%), radial-gradient(ellipse 70% 56% at 84% 84%, rgba(255, 255, 255, 0.035) 0%, transparent 60%), linear-gradient(145deg, #10131a 0%, #151923 52%, #0d1016 100%)`,
      backgroundSize: '480px 480px, 100% 100%, 100% 100%, 100% 100%',
      backgroundRepeat: 'repeat, no-repeat, no-repeat, no-repeat',
    };
  }
  return {
    backgroundColor: '#ebe9e4',
    backgroundImage: `url("data:image/svg+xml,${TG_LIGHT_PATTERN_SVG}"), radial-gradient(ellipse 76% 58% at 18% 16%, rgba(255, 255, 255, 0.62) 0%, transparent 64%), radial-gradient(ellipse 72% 60% at 84% 82%, rgba(148, 163, 184, 0.14) 0%, transparent 64%), linear-gradient(145deg, #f3f2ee 0%, #e8e6e0 52%, #efede8 100%)`,
    backgroundSize: '480px 480px, 100% 100%, 100% 100%, 100% 100%',
    backgroundRepeat: 'repeat, no-repeat, no-repeat, no-repeat',
  };
}

const TG_AVATAR_GRADIENTS = [
  'linear-gradient(135deg, #4fa8f6 0%, #2478d6 100%)', // Telegram blue
  'linear-gradient(135deg, #54cb68 0%, #2a9d4f 100%)', // Emerald
  'linear-gradient(135deg, #9d7af7 0%, #6b4ce6 100%)', // Violet
  'linear-gradient(135deg, #f99652 0%, #e0612a 100%)', // Warm coral
  'linear-gradient(135deg, #42c6d4 0%, #1f92a8 100%)', // Cyan/Teal
  'linear-gradient(135deg, #ec6fa4 0%, #c83e79 100%)', // Rose
];

export function getConversationAvatarVisual(seed: string, title?: string): {
  gradient: string;
  initials: string;
} {
  const cleanSeed = (seed || title || 'iw').trim().toLowerCase();
  let hash = 0;
  for (let i = 0; i < cleanSeed.length; i += 1) {
    hash = (hash * 31 + cleanSeed.charCodeAt(i)) >>> 0;
  }
  const gradient = TG_AVATAR_GRADIENTS[hash % TG_AVATAR_GRADIENTS.length];
  const words = (title || 'iWallet')
    .replace(/[^a-zA-Z0-9\s@]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  let initials = 'IW';
  if (words.length >= 2) {
    initials = `${words[0][0] || ''}${words[1][0] || ''}`.toUpperCase();
  } else if (words.length === 1 && words[0].length > 0) {
    initials = words[0].replace(/^@/, '').slice(0, 2).toUpperCase() || 'IW';
  }
  return { gradient, initials };
}

export interface StudioSlashCommand {
  command: string;
  label: string;
  description: string;
  template: string;
  badge?: string;
}

export const STUDIO_SLASH_COMMANDS: StudioSlashCommand[] = [
  {
    command: '/pay',
    label: 'Send Assets',
    description: 'Send SUI or USDC to an @handle or Sui address',
    template: 'Send 1 SUI to @',
  },
  {
    command: '/bulk',
    label: 'Bulk Payout',
    description: 'Pay multiple recipients atomically in one transaction',
    template: 'Pay @david 0.2 SUI and @johnson 0.2 SUI',
    badge: 'New',
  },
  {
    command: '/bills',
    label: 'Schedules & Reminders',
    description: 'View scheduled payments, transaction reminders, bills, debts & to-get drafts',
    template: 'Show my scheduled payments, transaction reminders, bills, and promises',
    badge: 'New',
  },
  {
    command: '/schedule',
    label: 'Schedule / Remind',
    description: 'Schedule any payment or transaction reminder you might forget (transfers, swaps, bills, claims)',
    template: 'Remind me to swap 5 SUI to USDC tomorrow at 9am',
  },
  {
    command: '/swap',
    label: 'DeepBook Swap',
    description: 'Swap tokens or place limit orders on DeepBook V3',
    template: 'Swap 1 SUI to USDC',
  },
  {
    command: '/mint',
    label: 'NFT Studio',
    description: 'Open NFT Art Studio or mint into a collection',
    template: 'Open NFT Art Studio',
  },
  {
    command: '/launch',
    label: 'Launch Token',
    description: 'Deploy a new Sui coin with bonding curve liquidity',
    template: 'Launch a new token called ',
  },
  {
    command: '/balance',
    label: 'Live Balance',
    description: 'Check live on-chain vault & wallet balances',
    template: 'Check my live wallet balance',
  },
  {
    command: '/history',
    label: 'Recent Activity',
    description: 'Inspect recent on-chain Sui transactions',
    template: 'Show my recent transactions',
  },
  {
    command: '/trust',
    label: 'Trusted Allowlist',
    description: 'Add a cap-exempt recipient that skips passkey prompts',
    template: 'Add @ to my trusted allowlist',
    badge: 'V8',
  },
];
