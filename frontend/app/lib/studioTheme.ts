'use client';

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
 * Seamless 440x440 hand-drawn monochrome doodle wallpaper featuring Sui
 * (including Mystic Yetis / Lofi the Yeti NFT, SUI droplet, Walrus, Cetus,
 * DeepBook, Bluefin, Scallop, SuiNS), Solana (SOL, Jupiter, Bonk, dogwifhat,
 * Pyth), and Stellar (XLM, Stellar Rocket, Soroban, USDC) ecosystem motifs.
 */
function buildEcosystemWallpaperSvg(strokeColor: string, strokeOpacity: string): string {
  return encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="440" height="440" viewBox="0 0 440 440" fill="none" stroke="${strokeColor}" stroke-opacity="${strokeOpacity}" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round">` +
      /* 1. LOFI THE YETI (Sui Mystic Yetis NFT — iconic shaggy horned yeti, fur crest, chill grin) */
      `<g transform="translate(74 74) rotate(-6)">` +
        /* Curved Himalayan Yeti horns (curving out then inward-up) */
        `<path d="M-15 -14c-7 -2 -12 -8 -10 -15c3 5 7 6 12 6"/>` +
        `<path d="M15 -14c7 -2 12 -8 10 -15c-3 5 -7 6 -12 6"/>` +
        /* Shaggy fluffy yeti head & fur tufts */
        `<path d="M-13 -16l4 -6l5 4l5 -5l4 6c6 1 11 5 12 11l3 5l-3 5c2 5 0 11 -4 14l1 5l-6 1c-3 4 -8 6 -13 6s-10 -2 -13 -6l-6 -1l1 -5c-4 -3 -6 -9 -4 -14l-3 -5l3 -5c1 -6 6 -10 12 -11z"/>` +
        /* Inner face opening */
        `<path d="M-12 2c0 -7 5 -11 12 -11s12 4 12 11c0 6 -5 10 -12 10s-12 -4 -12 -10z"/>` +
        /* Chill happy yeti eyes, cute button nose & tiny yeti fang grin */
        `<path d="M-7 0c1.4 -2 3.6 -2 5 0"/>` +
        `<path d="M2 0c1.4 -2 3.6 -2 5 0"/>` +
        `<path d="M-1.5 3.5h3l-1.5 1.8z"/>` +
        `<path d="M-5.5 7c2 2.4 9 2.4 11 0"/>` +
        `<path d="M-3.5 7.7v2M3.5 7.7v2"/>` +
      `</g>` +

      /* 2. SUI (Official Sui Water Droplet with canonical S-wave) */
      `<g transform="translate(196 54) rotate(8)">` +
        `<path d="M0 -21C-7.5 -12 -15 -3 -15 6C-15 14.3 -8.3 21 0 21C8.3 21 15 14.3 15 6C15 -3 7.5 -12 0 -21Z"/>` +
        `<path d="M-8.8 1.2C-7.8 6.8 -3.4 9.5 1.4 12.1C5.2 14.2 7.5 16.5 7.4 19.4"/>` +
        `<path d="M-2.2 -12.6C-5.2 -8.4 -5 -3.4 0.4 -0.4C5.4 2.4 9.6 6.2 10.7 12.2"/>` +
      `</g>` +

      /* 3. SOLANA (SOL — Official 3 Stacked Parallelogram Bars) */
      `<g transform="translate(308 60) rotate(-6)">` +
        `<path d="M-17 -14h30l6 6h-30z"/>` +
        `<path d="M-11 -3h30l-6 6h-30z"/>` +
        `<path d="M-17 8h30l6 6h-30z"/>` +
      `</g>` +

      /* 4. LOFI HIMALAYAN FROST CRYSTAL (Mystic Yetis frozen-to-thawed ice motif) */
      `<g transform="translate(398 52) rotate(14)">` +
        `<path d="M0 -16v32M-14 -8l28 16M14 -8l-28 16"/>` +
        `<path d="M-3 -12l3 3 3-3M-3 12l3-3 3 3M-12 -3l3-1-1-3M12 3l-3 1 1 3M12 -3l-3-1 1-3M-12 3l3 1-1 3"/>` +
        `<circle cx="0" cy="0" r="3"/>` +
      `</g>` +

      /* 5. WALRUS (WAL — Sui Storage Walrus mascot with twin tusks & whiskers) */
      `<g transform="translate(146 158) rotate(-9)">` +
        `<path d="M-18 4c-1-12 6-20 18-20s19 8 18 20c0 9-7 14-18 14s-18-5-18-14z"/>` +
        `<circle cx="-6" cy="-5" r="1.6"/><circle cx="6" cy="-5" r="1.6"/>` +
        `<path d="M-11 4c0-4 5-6 11-6s11 2 11 6c0 4-5 6-11 6s-11-2-11-6z"/>` +
        `<path d="M-6 9l-1.5 11 3.5-3 1-7M6 9l1.5 11-3.5-3-1-7"/>` +
        `<path d="M-16 3h-5M-15 7h-5M16 3h5M15 7h5"/>` +
      `</g>` +

      /* 6. JUPITER (JUP — Solana Jupiter swooping crescent waves) */
      `<g transform="translate(262 148) rotate(11)">` +
        `<path d="M-16 -9c8-8 24-8 32 0"/>` +
        `<path d="M-20 -1c10-7 30-7 40 0"/>` +
        `<path d="M-18 7c9-5 27-5 36 0"/>` +
        `<path d="M-11 14c6-3 16-3 22 0"/>` +
        `<circle cx="15" cy="-12" r="2.2"/>` +
      `</g>` +

      /* 7. STELLAR (XLM — Official Stellar Lumens planet & dual diagonal orbit slashes) */
      `<g transform="translate(382 146) rotate(4)">` +
        `<path d="M-12.5 -4.5a13.2 13.2 0 0 1 21 -6"/>` +
        `<path d="M12.5 4.5a13.2 13.2 0 0 1 -21 6"/>` +
        `<path d="M-21 5l41 -17.5"/>` +
        `<path d="M-20 12.5l41 -17.5"/>` +
      `</g>` +

      /* 8. CETUS (Sui DEX Whale + water spout) */
      `<g transform="translate(54 196) rotate(7)">` +
        `<path d="M-20 4c0-11 9-16 20-15 9 1 15 6 16 14 4-3 7-7 10-6-1 5-3 8-6 10 3 2 5 5 5 8-5 0-8-2-10-5-5 4-13 5-21 4-9-1-14-5-14-10z"/>` +
        `<circle cx="-11" cy="2" r="1.4"/>` +
        `<path d="M-20 7c5 1 9 1 12-1"/>` +
        `<path d="M-5 -14c0-4-3-6-5-5M-5 -14c0-4 3-6 5-5"/>` +
      `</g>` +

      /* 9. DEEPBOOK (DEEP — Sui CLOB layered orderbook) */
      `<g transform="translate(194 246) rotate(-5)">` +
        `<path d="M0 -18l19 10-19 10-19-10z"/>` +
        `<path d="M-19 0l19 10 19-10"/>` +
        `<path d="M-19 8l19 10 19-10"/>` +
        `<path d="M-6 -8h12M-4 -4h8"/>` +
      `</g>` +

      /* 10. BONK (Solana Shiba Inu mascot) */
      `<g transform="translate(346 232) rotate(-10)">` +
        `<path d="M-15 -4l-3-14 11 7c4-1 10-1 14 0l11-7-3 14c4 5 4 13-1 18-4 4-9 6-14 6s-10-2-14-6c-5-5-5-13-1-18z"/>` +
        `<circle cx="-6" cy="2" r="1.5"/><circle cx="6" cy="2" r="1.5"/>` +
        `<path d="M-3 7l3 2.5 3-2.5z"/>` +
        `<path d="M-5 12c2 2.5 8 2.5 10 0"/>` +
      `</g>` +

      /* 11. WIF (dogwifhat — Solana Shiba wearing ribbed knitted beanie!) */
      `<g transform="translate(96 304) rotate(9)">` +
        `<circle cx="0" cy="-20" r="3"/>` +
        `<path d="M-15 -7c1-8 7-13 15-13s14 5 15 13z"/>` +
        `<rect x="-17" y="-8" width="34" height="6" rx="3"/>` +
        `<path d="M-9 -8v6M-3 -8v6M3 -8v6M9 -8v6"/>` +
        /* Cute dog ears tucked under beanie rim */
        `<path d="M-15 -2l-4 7l5 1M15 -2l4 7l-5 1"/>` +
        `<path d="M-13 -2c-2 8 1 18 13 18s15-10 13-18"/>` +
        `<circle cx="-5" cy="4" r="1.4"/><circle cx="5" cy="4" r="1.4"/>` +
        `<path d="M-2.2 8.2h4.4l-2.2 2.2z"/>` +
        `<path d="M-3.5 12c1.5 1.8 5.5 1.8 7 0"/>` +
      `</g>` +

      /* 12. STELLAR ROCKET (Classic Stellar Lumens Rocketship) */
      `<g transform="translate(284 304) rotate(24)">` +
        `<path d="M0 -21c7 6 10 14 9 24l-9 4-9-4c-1-10 2-18 9-24z"/>` +
        `<circle cx="0" cy="-4" r="4"/>` +
        `<path d="M-9 2l-7 7 6 1M9 2l7 7-6 1"/>` +
        `<path d="M-4 11l1 7M0 12v8M4 11l-1 7"/>` +
      `</g>` +

      /* 13. PYTH (Solana/Sui Oracle Prism Shield) */
      `<g transform="translate(394 322) rotate(-8)">` +
        `<path d="M0 -18l15 9v18l-15 9-15-9v-18z"/>` +
        `<path d="M0 -10l8 5v10l-8 5-8-5v-10z"/>` +
        `<circle cx="0" cy="0" r="2.2"/>` +
      `</g>` +

      /* 14. BLUEFIN (Sui Perps Fin & Wave Crest) */
      `<g transform="translate(48 384) rotate(-10)">` +
        `<path d="M-18 8c5-12 14-20 26-22-4 9-2 16 4 21-10 1-19 2-30 1z"/>` +
        `<path d="M-16 14c6-3 12-3 18 0s12 3 18 0"/>` +
      `</g>` +

      /* 15. SCALLOP (SCA — Sui DeFi Ribbed Shell) */
      `<g transform="translate(146 396) rotate(-7)">` +
        `<path d="M-16 4c-2-11 6-19 16-19s18 8 16 19l-8 10h-16z"/>` +
        `<path d="M0 -15v29M-8 -13l4 27M8 -13l-4 27M-14 -6l8 20M14 -6l-8 20"/>` +
      `</g>` +

      /* 16. SUINS (@name.sui Domain Badge) */
      `<g transform="translate(222 356) rotate(6)">` +
        `<circle cx="0" cy="0" r="14"/>` +
        `<circle cx="0" cy="0" r="4"/>` +
        `<path d="M4 -4v5a2.8 2.8 0 0 0 5.6 0v-1a9.6 9.6 0 1 0-4.2 8"/>` +
      `</g>` +

      /* 17. SOROBAN / STELLAR CELESTIAL STAR */
      `<g transform="translate(264 412) rotate(10)">` +
        `<path d="M0 -13l3.2 9.8L13 0l-9.8 3.2L0 13l-3.2-9.8L-13 0l9.8-3.2z"/>` +
      `</g>` +

      /* 18. USDC (Multi-chain Sui / Solana / Stellar Stablecoin) */
      `<g transform="translate(350 396) rotate(-6)">` +
        `<circle cx="0" cy="0" r="16"/>` +
        `<path d="M-7 -9a10.5 10.5 0 0 0 0 18M7 -9a10.5 10.5 0 0 1 0 18"/>` +
        `<path d="M0 -8v16M3.5 -4.5c0-2-1.6-3-3.5-3s-3.5 1-3.5 2.8 1.5 2.5 3.5 3 3.5 1.3 3.5 3.2-1.6 3-3.5 3-3.5-1.1-3.5-3"/>` +
      `</g>` +

      /* Ambient Telegram-style floating micro sparkles, tiny droplets & dots */
      `<path d="M134 42l2-5 2 5 5 2-5 2-2 5-2-5-5-2z"/>` +
      `<path d="M242 204l1.8-4.5 1.8 4.5 4.5 1.8-4.5 1.8-1.8 4.5-1.8-4.5-4.5-1.8z"/>` +
      `<path d="M32 282l1.8-4.5 1.8 4.5 4.5 1.8-4.5 1.8-1.8 4.5-1.8-4.5-4.5-1.8z"/>` +
      `<path d="M412 238l1.8-4.5 1.8 4.5 4.5 1.8-4.5 1.8-1.8 4.5-1.8-4.5-4.5-1.8z"/>` +
      `<path d="M180 318c-2 2.8-4 5-4 7a4 4 0 0 0 8 0c0-2-2-4.2-4-7z"/>` +
      `<path d="M254 88c-2 2.8-4 5-4 7a4 4 0 0 0 8 0c0-2-2-4.2-4-7z"/>` +
      `<circle cx="28" cy="134" r="3"/><circle cx="114" cy="236" r="2.8"/>` +
      `<circle cx="318" cy="158" r="3"/><circle cx="352" cy="100" r="2.6"/>` +
      `<circle cx="158" cy="102" r="2.6"/><circle cx="242" cy="288" r="2.8"/>` +
      `<circle cx="298" cy="378" r="3"/><circle cx="416" cy="404" r="2.8"/>` +
      `<circle cx="26" cy="28" r="2.8"/><circle cx="96" cy="364" r="2.5"/>` +
    `</svg>`
  );
}

const TG_LIGHT_PATTERN_SVG = buildEcosystemWallpaperSvg('#5c564f', '0.13');
const TG_DARK_PATTERN_SVG = buildEcosystemWallpaperSvg('#e4ded8', '0.115');

export function getTelegramWallpaperStyle(
  isDark: boolean,
  enabled = true
): { backgroundColor: string; backgroundImage: string; backgroundSize?: string; backgroundRepeat?: string } {
  if (!enabled) {
    return isDark
      ? {
          backgroundColor: '#0b0b0d',
          backgroundImage: 'none',
        }
      : {
          backgroundColor: '#f1f0ec',
          backgroundImage: 'none',
        };
  }
  if (isDark) {
    return {
      backgroundColor: '#0b0b0d',
      backgroundImage: `url("data:image/svg+xml,${TG_DARK_PATTERN_SVG}"), radial-gradient(ellipse 72% 52% at 20% 15%, rgba(244, 152, 128, 0.09) 0%, transparent 62%), radial-gradient(ellipse 70% 55% at 84% 85%, rgba(255, 255, 255, 0.04) 0%, transparent 60%), linear-gradient(145deg, #0b0b0d 0%, #111115 52%, #08080a 100%)`,
      backgroundSize: '380px 380px, 100% 100%, 100% 100%, 100% 100%',
      backgroundRepeat: 'repeat, no-repeat, no-repeat, no-repeat',
    };
  }
  return {
    backgroundColor: '#eae8e2',
    backgroundImage: `url("data:image/svg+xml,${TG_LIGHT_PATTERN_SVG}"), radial-gradient(ellipse 75% 58% at 18% 18%, rgba(255, 232, 224, 0.72) 0%, transparent 64%), radial-gradient(ellipse 70% 60% at 82% 80%, rgba(212, 212, 216, 0.45) 0%, transparent 64%), linear-gradient(145deg, #f2f1ed 0%, #e6e4dc 52%, #efede7 100%)`,
    backgroundSize: '380px 380px, 100% 100%, 100% 100%, 100% 100%',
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
