'use client';

export type PersistedSettingsTab = 'profile' | 'voice' | 'vault' | 'memory' | 'security';
export type PersistedDrawerId = 'none' | 'seal' | 'launch' | 'market' | 'wallet' | 'logs';
export type PersistedMarketView = 'tokens' | 'nfts' | 'curves';

export interface PersistedMemoryPanelState {
  activeTab?: 'facts' | 'vector';
  searchQuery?: string;
  showAddForm?: boolean;
  category?: string;
  factKey?: string;
  factValue?: string;
  semanticContext?: string;
  cachedSnapshot?: Record<string, any> | null;
}

export interface StudioWorkspaceSnapshot {
  messages?: Array<Record<string, any>>;
  composerDraft?: string;
  activeDrawer?: PersistedDrawerId;
  marketDrawerView?: PersistedMarketView;
  selectedTokenSymbol?: string;
  onlyMyAddress?: boolean;
  walletTab?: 'send' | 'receive';
  transferAsset?: string;
  transferAmount?: string;
  transferRecipient?: string;
  depositAsset?: string;
  depositAmount?: string;
  tokenSymbol?: string;
  tokenName?: string;
  tokenDesc?: string;
  logoUrl?: string;
  fundingAmountSui?: string;
  pendingConfirmation?: Record<string, any> | null;
  cachedWalletSuiBalance?: string | null;
  cachedPortfolio?: Record<string, any> | null;
  updatedAt?: number;
}

export interface SettingsWorkspaceSnapshot {
  settingsTab?: PersistedSettingsTab;
  voicePersona?: {
    gender: 'feminine' | 'masculine';
    voiceName: string;
    diction: string;
    accentLocale: string;
    customPersona: string;
  } | null;
  selectedPolicyCoinType?: string;
  budgetDraftSui?: number | null;
  lumaVolume?: number;
  ttsEnabled?: boolean;
  autoProveInBrowser?: boolean;
  scrollTop?: number;
  cachedHoldings?: Array<Record<string, any>>;
  cachedCoinPolicies?: Array<Record<string, any>>;
  memoryPanel?: PersistedMemoryPanelState;
  updatedAt?: number;
}

const STUDIO_KEY_PREFIX = 'iwallet_studio_workspace_v1:';
const SETTINGS_KEY_PREFIX = 'iwallet_settings_workspace_v1:';
const LAST_ACTIVE_USER_KEY = 'iwallet_last_workspace_user_v1';

const VALID_SETTINGS_TABS = new Set<PersistedSettingsTab>([
  'profile',
  'voice',
  'vault',
  'memory',
  'security',
]);

const VALID_DRAWERS = new Set<PersistedDrawerId>([
  'none',
  'seal',
  'launch',
  'market',
  'wallet',
  'logs',
]);

const VALID_MARKET_VIEWS = new Set<PersistedMarketView>(['tokens', 'nfts', 'curves']);

export function resolveWorkspaceUserKey(
  session?: {
    gmail?: string | null;
    iwalletIdentityId?: string | null;
    passkeyAddress?: string | null;
  } | null
): string {
  const explicit = (
    session?.gmail ||
    session?.iwalletIdentityId ||
    session?.passkeyAddress ||
    ''
  )
    .trim()
    .toLowerCase();

  if (explicit) {
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(LAST_ACTIVE_USER_KEY, explicit);
      } catch {
        // ignore storage quota errors
      }
    }
    return explicit;
  }

  if (typeof window !== 'undefined') {
    try {
      const remembered = (window.localStorage.getItem(LAST_ACTIVE_USER_KEY) || '')
        .trim()
        .toLowerCase();
      if (remembered) return remembered;
    } catch {
      // ignore
    }
  }

  return 'default';
}

export function isValidSettingsTab(raw: unknown): raw is PersistedSettingsTab {
  return typeof raw === 'string' && VALID_SETTINGS_TABS.has(raw as PersistedSettingsTab);
}

export function isValidDrawerId(raw: unknown): raw is PersistedDrawerId {
  return typeof raw === 'string' && VALID_DRAWERS.has(raw as PersistedDrawerId);
}

export function isValidMarketView(raw: unknown): raw is PersistedMarketView {
  return typeof raw === 'string' && VALID_MARKET_VIEWS.has(raw as PersistedMarketView);
}

export function readSettingsTabFromUrl(): PersistedSettingsTab | null {
  if (typeof window === 'undefined') return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const tab = (params.get('tab') || '').trim().toLowerCase();
    return isValidSettingsTab(tab) ? tab : null;
  } catch {
    return null;
  }
}

export function syncSettingsTabToUrl(tab: PersistedSettingsTab): void {
  if (typeof window === 'undefined') return;
  try {
    if (!window.location.pathname.startsWith('/settings')) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get('tab') === tab) return;
    url.searchParams.set('tab', tab);
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // ignore
  }
}

export function loadStudioWorkspace(userKey: string): StudioWorkspaceSnapshot | null {
  if (typeof window === 'undefined') return null;
  const normalized = (userKey || 'default').trim().toLowerCase() || 'default';
  try {
    const raw = window.localStorage.getItem(`${STUDIO_KEY_PREFIX}${normalized}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as StudioWorkspaceSnapshot) : null;
  } catch {
    return null;
  }
}

export function saveStudioWorkspace(
  userKey: string,
  patch: Partial<StudioWorkspaceSnapshot>
): void {
  if (typeof window === 'undefined') return;
  const normalized = (userKey || 'default').trim().toLowerCase() || 'default';
  try {
    const existing = loadStudioWorkspace(normalized) || {};
    const next: StudioWorkspaceSnapshot = {
      ...existing,
      ...patch,
      updatedAt: Date.now(),
    };
    if (Array.isArray(next.messages) && next.messages.length > 80) {
      next.messages = next.messages.slice(-80);
    }
    window.localStorage.setItem(`${STUDIO_KEY_PREFIX}${normalized}`, JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
}

export function loadSettingsWorkspace(userKey: string): SettingsWorkspaceSnapshot | null {
  if (typeof window === 'undefined') return null;
  const normalized = (userKey || 'default').trim().toLowerCase() || 'default';
  try {
    const raw = window.localStorage.getItem(`${SETTINGS_KEY_PREFIX}${normalized}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as SettingsWorkspaceSnapshot) : null;
  } catch {
    return null;
  }
}

export function saveSettingsWorkspace(
  userKey: string,
  patch: Partial<SettingsWorkspaceSnapshot>
): void {
  if (typeof window === 'undefined') return;
  const normalized = (userKey || 'default').trim().toLowerCase() || 'default';
  try {
    const existing = loadSettingsWorkspace(normalized) || {};
    const mergedMemoryPanel: PersistedMemoryPanelState | undefined =
      patch.memoryPanel !== undefined
        ? {
            ...(existing.memoryPanel || {}),
            ...patch.memoryPanel,
          }
        : existing.memoryPanel;
    const next: SettingsWorkspaceSnapshot = {
      ...existing,
      ...patch,
      ...(mergedMemoryPanel ? { memoryPanel: mergedMemoryPanel } : {}),
      updatedAt: Date.now(),
    };
    window.localStorage.setItem(`${SETTINGS_KEY_PREFIX}${normalized}`, JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
}

export function clearUserWorkspaceSnapshots(userKey: string): void {
  if (typeof window === 'undefined') return;
  const normalized = (userKey || 'default').trim().toLowerCase() || 'default';
  try {
    window.localStorage.removeItem(`${STUDIO_KEY_PREFIX}${normalized}`);
    window.localStorage.removeItem(`${SETTINGS_KEY_PREFIX}${normalized}`);
  } catch {
    // ignore
  }
}
