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
  sendActiveBg: '#111827',
  sendActiveText: '#ffffff',
  topPillBg: '#eef4ff',
  topPillBorder: '#dce7ff',
  topPillText: '#2563eb',
  badgeNewBg: '#eef4ff',
  badgeNewText: '#2563eb',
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
  accent: '#fb3401',
  accentSoftBg: 'rgba(251, 52, 1, 0.09)',
  accentBorder: 'rgba(251, 52, 1, 0.28)',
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
  sendActiveBg: '#ffffff',
  sendActiveText: '#0b0b0d',
  topPillBg: 'rgba(251, 52, 1, 0.12)',
  topPillBorder: 'rgba(251, 52, 1, 0.3)',
  topPillText: '#ff8d69',
  badgeNewBg: 'rgba(59, 130, 246, 0.18)',
  badgeNewText: '#93c5fd',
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
  accent: '#fb3401',
  accentSoftBg: 'rgba(251, 52, 1, 0.14)',
  accentBorder: 'rgba(251, 52, 1, 0.36)',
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
