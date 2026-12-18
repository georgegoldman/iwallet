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
  canvasBg: '#ffffff',
  sidebarBg: '#f9fafb',
  sidebarBorder: '#eceef2',
  sidebarHoverBg: '#efeff3',
  sidebarActiveBg: '#e8eaef',
  sidebarCardBg: '#f3f4f7',
  sidebarCardBorder: '#e8eaef',
  composerBg: '#ffffff',
  composerBorder: '#e4e6ec',
  composerFocusBorder: '#cfd3dc',
  composerShadow: '0 8px 30px rgba(15, 23, 42, 0.065), 0 1px 3px rgba(15, 23, 42, 0.04)',
  composerTrayBg: '#f5f6f8',
  composerTrayBorder: '#eceef2',
  chipBg: '#ffffff',
  chipHoverBg: '#f7f8fa',
  chipBorder: '#e5e7eb',
  chipText: '#374151',
  iconBtnBg: 'transparent',
  iconBtnHoverBg: '#f3f4f6',
  iconBtnBorder: '#e5e7eb',
  iconBtnText: '#4b5563',
  sendIdleBg: '#e5e7eb',
  sendIdleText: '#ffffff',
  sendActiveBg: '#ffd6c7',
  sendActiveText: '#6e1e08',
  topPillBg: '#fff1eb',
  topPillBorder: 'rgba(224, 109, 83, 0.24)',
  topPillText: '#9e351c',
  badgeNewBg: '#fff1eb',
  badgeNewText: '#9e351c',
  textPrimary: '#111827',
  textSecondary: '#4b5563',
  textMuted: '#8c93a0',
  textPlaceholder: '#9ca3af',
  userBubbleBg: '#f3f4f6',
  userBubbleBorder: '#ebedf0',
  userBubbleText: '#111827',
  agentText: '#111827',
  agentLabel: '#6b7280',
  userLabel: '#9ca3af',
  dividerLine: '#eceef2',
  dividerPillBg: '#f5f6f8',
  dividerPillBorder: '#e5e7eb',
  dividerPillText: '#6b7280',
  popoverBg: '#ffffff',
  popoverBorder: '#e5e7eb',
  popoverShadow: '0 14px 40px rgba(15, 23, 42, 0.12), 0 2px 8px rgba(15, 23, 42, 0.05)',
  popoverRowHoverBg: '#f3f4f6',
  scrollThumb: 'rgba(17, 24, 39, 0.16)',
  accent: '#e06d53',
  accentSoftBg: 'rgba(235, 137, 113, 0.14)',
  accentBorder: 'rgba(224, 109, 83, 0.28)',
  tgAccent: '#d96b52',
  tgAccentHover: '#c75a42',
  tgActiveBg: '#ffdfd4',
  tgActiveText: '#4a1506',
  tgActiveSubtext: '#8c3821',
  tgSearchBg: 'rgba(15, 23, 42, 0.055)',
  tgSearchFocusBorder: '#eb8c75',
  tgHeaderBg: 'rgba(255, 255, 255, 0.72)',
  tgHeaderBorder: 'rgba(15, 23, 42, 0.08)',
  tgIncomingBubbleBg: 'rgba(255, 255, 255, 0.90)',
  tgIncomingBubbleBorder: 'rgba(15, 23, 42, 0.07)',
  tgIncomingBubbleShadow: '0 1px 3px rgba(15, 23, 42, 0.06)',
  tgIncomingSender: '#c75a42',
  tgIncomingMeta: '#8c93a0',
  tgOutgoingBubbleBg: '#fff2ec',
  tgOutgoingBubbleBorder: 'rgba(224, 109, 83, 0.18)',
  tgOutgoingBubbleText: '#111827',
  tgOutgoingMeta: '#9e4229',
  tgDatePillBg: 'rgba(17, 24, 39, 0.54)',
  tgDatePillText: '#ffffff',
  tgSeparatorBg: 'rgba(15, 23, 42, 0.06)',
  tgMenuBg: 'rgba(255, 255, 255, 0.78)',
  tgMenuBorder: 'rgba(255, 255, 255, 0.74)',
  tgMenuShadow: '0 14px 40px rgba(15, 23, 42, 0.14), 0 2px 8px rgba(15, 23, 42, 0.05)',
  tgToggleOffBg: '#d1d5db',
  tgToggleOnBg: '#eb8971',
  tgGlassBg: 'rgba(255, 255, 255, 0.58)',
  tgGlassBgStrong: 'rgba(255, 255, 255, 0.72)',
  tgGlassBorder: 'rgba(255, 255, 255, 0.68)',
  tgGlassShadow: '0 10px 34px rgba(15, 23, 42, 0.10), 0 1px 3px rgba(15, 23, 42, 0.05)',
  tgGlassPillBg: 'rgba(15, 23, 42, 0.055)',
};

export const DARK_STUDIO_THEME: StudioThemeTokens = {
  mode: 'dark',
  isDark: true,
  canvasBg: '#0b0b0d',
  sidebarBg: '#111114',
  sidebarBorder: 'rgba(255, 255, 255, 0.08)',
  sidebarHoverBg: 'rgba(255, 255, 255, 0.055)',
  sidebarActiveBg: 'rgba(255, 255, 255, 0.095)',
  sidebarCardBg: 'rgba(255, 255, 255, 0.04)',
  sidebarCardBorder: 'rgba(255, 255, 255, 0.08)',
  composerBg: '#16161a',
  composerBorder: 'rgba(255, 255, 255, 0.12)',
  composerFocusBorder: 'rgba(255, 255, 255, 0.24)',
  composerShadow: '0 14px 40px rgba(0, 0, 0, 0.55)',
  composerTrayBg: '#121215',
  composerTrayBorder: 'rgba(255, 255, 255, 0.075)',
  chipBg: 'rgba(255, 255, 255, 0.04)',
  chipHoverBg: 'rgba(255, 255, 255, 0.085)',
  chipBorder: 'rgba(255, 255, 255, 0.1)',
  chipText: 'rgba(244, 244, 245, 0.86)',
  iconBtnBg: 'transparent',
  iconBtnHoverBg: 'rgba(255, 255, 255, 0.08)',
  iconBtnBorder: 'rgba(255, 255, 255, 0.12)',
  iconBtnText: '#d4d4d8',
  sendIdleBg: 'rgba(255, 255, 255, 0.14)',
  sendIdleText: 'rgba(255, 255, 255, 0.45)',
  sendActiveBg: 'rgba(244, 152, 128, 0.26)',
  sendActiveText: '#ffe0d6',
  topPillBg: 'rgba(244, 152, 128, 0.14)',
  topPillBorder: 'rgba(244, 152, 128, 0.28)',
  topPillText: '#f7b19e',
  badgeNewBg: 'rgba(244, 152, 128, 0.16)',
  badgeNewText: '#f7b19e',
  textPrimary: '#f4f4f5',
  textSecondary: '#a1a1aa',
  textMuted: '#71717a',
  textPlaceholder: '#71717a',
  userBubbleBg: 'rgba(255, 255, 255, 0.085)',
  userBubbleBorder: 'rgba(255, 255, 255, 0.1)',
  userBubbleText: '#ffffff',
  agentText: '#f4f4f5',
  agentLabel: '#a1a1aa',
  userLabel: '#71717a',
  dividerLine: 'rgba(255, 255, 255, 0.08)',
  dividerPillBg: '#16161a',
  dividerPillBorder: 'rgba(255, 255, 255, 0.12)',
  dividerPillText: '#a1a1aa',
  popoverBg: '#18181c',
  popoverBorder: 'rgba(255, 255, 255, 0.14)',
  popoverShadow: '0 20px 54px rgba(0, 0, 0, 0.72)',
  popoverRowHoverBg: 'rgba(255, 255, 255, 0.075)',
  scrollThumb: 'rgba(255, 255, 255, 0.16)',
  accent: '#f49b84',
  accentSoftBg: 'rgba(244, 155, 132, 0.14)',
  accentBorder: 'rgba(244, 155, 132, 0.30)',
  tgAccent: '#f49b84',
  tgAccentHover: '#f7b19e',
  tgActiveBg: 'rgba(244, 152, 128, 0.20)',
  tgActiveText: '#ffe4da',
  tgActiveSubtext: 'rgba(255, 210, 194, 0.78)',
  tgSearchBg: 'rgba(255, 255, 255, 0.075)',
  tgSearchFocusBorder: 'rgba(244, 155, 132, 0.72)',
  tgHeaderBg: 'rgba(20, 20, 24, 0.72)',
  tgHeaderBorder: 'rgba(255, 255, 255, 0.09)',
  tgIncomingBubbleBg: 'rgba(22, 22, 26, 0.88)',
  tgIncomingBubbleBorder: 'rgba(255, 255, 255, 0.09)',
  tgIncomingBubbleShadow: '0 2px 8px rgba(0, 0, 0, 0.36)',
  tgIncomingSender: '#f49b84',
  tgIncomingMeta: '#8e95a3',
  tgOutgoingBubbleBg: 'rgba(244, 152, 128, 0.14)',
  tgOutgoingBubbleBorder: 'rgba(244, 152, 128, 0.24)',
  tgOutgoingBubbleText: '#f4f4f5',
  tgOutgoingMeta: '#f3b19e',
  tgDatePillBg: 'rgba(22, 22, 26, 0.74)',
  tgDatePillText: '#e4e4e7',
  tgSeparatorBg: 'rgba(255, 255, 255, 0.07)',
  tgMenuBg: 'rgba(20, 20, 25, 0.80)',
  tgMenuBorder: 'rgba(255, 255, 255, 0.14)',
  tgMenuShadow: '0 16px 46px rgba(0, 0, 0, 0.62), 0 2px 10px rgba(0, 0, 0, 0.3)',
  tgToggleOffBg: '#3f3f46',
  tgToggleOnBg: '#d97f68',
  tgGlassBg: 'rgba(18, 18, 22, 0.58)',
  tgGlassBgStrong: 'rgba(20, 20, 25, 0.72)',
  tgGlassBorder: 'rgba(255, 255, 255, 0.12)',
  tgGlassShadow: '0 12px 38px rgba(0, 0, 0, 0.50), 0 1px 3px rgba(0, 0, 0, 0.28)',
  tgGlassPillBg: 'rgba(255, 255, 255, 0.075)',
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
    if (raw === 'dark' || raw === 'light' || raw === 'system') return raw;
  } catch {
    // ignore
  }
  return 'system';
}

export function saveStudioThemePreference(preference: StudioThemePreference): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, preference);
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

const TG_LIGHT_PATTERN_SVG = encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200" fill="none" stroke="#52525b" stroke-opacity="0.10" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round">` +
    `<circle cx="30" cy="30" r="12"/><path d="M25 30h10M30 25v10"/>` +
    `<rect x="122" y="18" width="28" height="20" rx="6"/><path d="M129 28h14"/>` +
    `<path d="M80 62l8-15 8 15-8 4-8-4z"/>` +
    `<circle cx="168" cy="78" r="9"/><path d="M161 93c3.5-4.5 10.5-4.5 14 0"/>` +
    `<path d="M20 112c0-11 9-17 20-17s20 6 20 17c0 6.5-4.5 12-10 14l-1 6-6.5-4.5H40c-11 0-20-5.5-20-15.5z"/>` +
    `<path d="M104 118l14-12 9 8 17-17"/><path d="M136 97h8v8"/>` +
    `<path d="M42 164l4.5-11 4.5 11 11 4.5-11 4.5-4.5 11-4.5-11-11-4.5 11-4.5z"/>` +
    `<circle cx="156" cy="158" r="13"/><path d="M150 158l4 4 8-8"/>` +
    `<path d="M92 168l6-12 6 12-12-7.5h12L92 168z"/>` +
    `<circle cx="78" cy="20" r="3.5"/><circle cx="180" cy="26" r="3"/><circle cx="100" cy="144" r="2.8"/><circle cx="14" cy="70" r="3"/>` +
  `</svg>`
);

const TG_DARK_PATTERN_SVG = encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200" fill="none" stroke="#a1a1aa" stroke-opacity="0.065" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">` +
    `<circle cx="30" cy="30" r="12"/><path d="M25 30h10M30 25v10"/>` +
    `<rect x="122" y="18" width="28" height="20" rx="6"/><path d="M129 28h14"/>` +
    `<path d="M80 62l8-15 8 15-8 4-8-4z"/>` +
    `<circle cx="168" cy="78" r="9"/><path d="M161 93c3.5-4.5 10.5-4.5 14 0"/>` +
    `<path d="M20 112c0-11 9-17 20-17s20 6 20 17c0 6.5-4.5 12-10 14l-1 6-6.5-4.5H40c-11 0-20-5.5-20-15.5z"/>` +
    `<path d="M104 118l14-12 9 8 17-17"/><path d="M136 97h8v8"/>` +
    `<path d="M42 164l4.5-11 4.5 11 11 4.5-11 4.5-4.5 11-4.5-11-11-4.5 11-4.5z"/>` +
    `<circle cx="156" cy="158" r="13"/><path d="M150 158l4 4 8-8"/>` +
    `<path d="M92 168l6-12 6 12-12-7.5h12L92 168z"/>` +
    `<circle cx="78" cy="20" r="3.5"/><circle cx="180" cy="26" r="3"/><circle cx="100" cy="144" r="2.8"/><circle cx="14" cy="70" r="3"/>` +
  `</svg>`
);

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
      backgroundImage: `url("data:image/svg+xml,${TG_DARK_PATTERN_SVG}"), radial-gradient(ellipse 72% 52% at 20% 15%, rgba(251, 52, 1, 0.08) 0%, transparent 62%), radial-gradient(ellipse 70% 55% at 84% 85%, rgba(255, 255, 255, 0.04) 0%, transparent 60%), linear-gradient(145deg, #0b0b0d 0%, #111115 52%, #08080a 100%)`,
      backgroundSize: '200px 200px, 100% 100%, 100% 100%, 100% 100%',
      backgroundRepeat: 'repeat, no-repeat, no-repeat, no-repeat',
    };
  }
  return {
    backgroundColor: '#eae8e2',
    backgroundImage: `url("data:image/svg+xml,${TG_LIGHT_PATTERN_SVG}"), radial-gradient(ellipse 75% 58% at 18% 18%, rgba(255, 239, 233, 0.65) 0%, transparent 64%), radial-gradient(ellipse 70% 60% at 82% 80%, rgba(212, 212, 216, 0.45) 0%, transparent 64%), linear-gradient(145deg, #f2f1ed 0%, #e6e4dc 52%, #efede7 100%)`,
    backgroundSize: '200px 200px, 100% 100%, 100% 100%, 100% 100%',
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
