'use client';

export type PersistedSettingsTab =
  | 'profile'
  | 'voice'
  | 'vault'
  | 'watchers'
  | 'treasury'
  | 'memory'
  | 'security';
export type PersistedDrawerId = 'none' | 'seal' | 'launch' | 'market' | 'wallet' | 'logs';
export type PersistedMarketView = 'tokens' | 'nfts' | 'curves' | 'solana';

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
  /** Explicit conversation ID that `messages` belongs to — prevents cross-thread leakage on reload. */
  messagesConversationId?: string;
  composerDraft?: string;
  activeConversationId?: string;
  sidebarOpen?: boolean;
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
  updatedAt?: number;
}

export type SuiNetworkId = 'devnet' | 'testnet' | 'mainnet';
export type SolanaClusterId = 'devnet' | 'testnet' | 'mainnet-beta';
export type StellarNetworkId = 'testnet' | 'mainnet';

export interface ChainNetworksState {
  sui: SuiNetworkId;
  solana: SolanaClusterId;
  stellar: StellarNetworkId;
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
  chainNetworks?: ChainNetworksState;
  selectedPolicyCoinType?: string;
  budgetDraftSui?: number | null;
  lumaVolume?: number;
  ttsEnabled?: boolean;
  echoProtectionEnabled?: boolean;
  bargeInEnabled?: boolean;
  keepScreenAwake?: boolean;
  marketTickerEnabled?: boolean;
  marketAlertsEnabled?: boolean;
  autoProveInBrowser?: boolean;
  scrollTop?: number;
  cachedCoinPolicies?: Array<Record<string, any>>;
  memoryPanel?: PersistedMemoryPanelState;
  updatedAt?: number;
}

const NAMESPACED_UI_PREFIX = 'iwallet:ui:';
const LEGACY_STUDIO_PREFIX = 'iwallet_studio_workspace_v1:';
const LEGACY_SETTINGS_PREFIX = 'iwallet_settings_workspace_v1:';
const LEGACY_LAST_USER_KEY = 'iwallet_last_workspace_user_v1';

const VALID_SETTINGS_TABS = new Set<PersistedSettingsTab>([
  'profile',
  'voice',
  'vault',
  'watchers',
  'treasury',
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

const VALID_MARKET_VIEWS = new Set<PersistedMarketView>(['tokens', 'nfts', 'curves', 'solana']);

const SENSITIVE_VALUE_RE =
  /\b(?:suiprivkey1[0-9a-z]{30,}|eyJ[a-zA-Z0-9_-]{15,}\.[a-zA-Z0-9_-]{15,}\.[a-zA-Z0-9_-]{15,}|zk_secret|passphrase|iwallet-zk-secret-v1)\b|iwallet-secret-v1:/i;

function sanitizeUserId(raw?: string | null): string | null {
  const clean = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9@._:-]/g, '');
  if (!clean || clean === 'default' || clean === 'anon' || clean === 'anonymous') {
    return null;
  }
  return clean.slice(0, 96);
}

/**
 * Purges legacy unscoped browser storage keys (`iwallet_messages`, `iwallet_luma_volume`,
 * `iwallet_studio_workspace_v1:default`, etc.) so shared storage never holds unscoped state.
 */
export function purgeLegacyUnscopedUiStorage(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem('iwallet_messages');
    window.sessionStorage.removeItem('iwallet_latest_receipt');
    window.sessionStorage.removeItem('iwallet_luma_volume');
    window.localStorage.removeItem(LEGACY_LAST_USER_KEY);
    window.localStorage.removeItem(`${LEGACY_STUDIO_PREFIX}default`);
    window.localStorage.removeItem(`${LEGACY_SETTINGS_PREFIX}default`);
  } catch {
    // ignore
  }
}

/**
 * Resolves the canonical authenticated `userId` namespace key.
 * Returns `null` when unauthenticated — NEVER falls back to `'default'` or shared storage.
 */
export function resolveWorkspaceUserKey(
  session?: {
    googleSub?: string | null;
    gmail?: string | null;
    iwalletIdentityId?: string | null;
    passkeyAddress?: string | null;
  } | null
): string | null {
  purgeLegacyUnscopedUiStorage();
  if (!session) return null;
  const candidate =
    session.gmail ||
    session.googleSub ||
    session.passkeyAddress ||
    session.iwalletIdentityId ||
    '';
  const userId = sanitizeUserId(candidate);
  if (userId && typeof window !== 'undefined') {
    try {
      window.sessionStorage.setItem('iwallet:active_user_id', userId);
    } catch {
      // ignore
    }
  }
  return userId;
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

function buildStudioKey(userId: string): string {
  return `${NAMESPACED_UI_PREFIX}${userId}:studio`;
}

function buildSettingsKey(userId: string): string {
  return `${NAMESPACED_UI_PREFIX}${userId}:settings`;
}

function buildPendingIntentsKey(userId: string): string {
  return `${NAMESPACED_UI_PREFIX}${userId}:pending_intents`;
}

function buildComposerDraftKey(userId: string): string {
  return `${NAMESPACED_UI_PREFIX}${userId}:draft`;
}

function buildSettingsScrollKey(userId: string): string {
  return `${NAMESPACED_UI_PREFIX}${userId}:settings_scroll`;
}

/** Lightweight single-key composer draft storage (avoids serializing 80+ messages on typing). */
export function loadComposerDraft(
  userKey?: string | null,
  storageOverride?: Pick<Storage, 'getItem'> | null
): string | null {
  const store = storageOverride ?? (typeof window !== 'undefined' ? window.localStorage : null);
  if (!store) return null;
  const userId = sanitizeUserId(userKey);
  if (!userId) return null;
  try {
    const val = store.getItem(buildComposerDraftKey(userId));
    return typeof val === 'string' ? val : null;
  } catch {
    return null;
  }
}

export function saveComposerDraft(
  userKey: string | null | undefined,
  draft: string,
  storageOverride?: Pick<Storage, 'setItem' | 'removeItem'> | null
): void {
  const store = storageOverride ?? (typeof window !== 'undefined' ? window.localStorage : null);
  if (!store) return;
  const userId = sanitizeUserId(userKey);
  if (!userId) return;
  const key = buildComposerDraftKey(userId);
  try {
    const clean = SENSITIVE_VALUE_RE.test(draft) ? '' : draft;
    if (!clean) {
      store.removeItem(key);
    } else {
      store.setItem(key, clean);
    }
  } catch {
    // ignore quota errors
  }
}

/** Lightweight single-key settings scrollTop storage (avoids JSON parsing holdings/memory on scroll). */
export function loadSettingsScrollTop(
  userKey?: string | null,
  storageOverride?: Pick<Storage, 'getItem'> | null
): number | null {
  const store = storageOverride ?? (typeof window !== 'undefined' ? window.localStorage : null);
  if (!store) return null;
  const userId = sanitizeUserId(userKey);
  if (!userId) return null;
  try {
    const raw = store.getItem(buildSettingsScrollKey(userId));
    if (raw === null) return null;
    const num = Number(raw);
    return Number.isFinite(num) && num >= 0 ? num : null;
  } catch {
    return null;
  }
}

export function saveSettingsScrollTop(
  userKey: string | null | undefined,
  scrollTop: number,
  storageOverride?: Pick<Storage, 'setItem'> | null
): void {
  const store = storageOverride ?? (typeof window !== 'undefined' ? window.localStorage : null);
  if (!store) return;
  const userId = sanitizeUserId(userKey);
  if (!userId) return;
  try {
    const safe = Number.isFinite(scrollTop) && scrollTop >= 0 ? Math.round(scrollTop) : 0;
    store.setItem(buildSettingsScrollKey(userId), String(safe));
  } catch {
    // ignore quota errors
  }
}

export interface PersistedPendingZkIntentItem {
  intentId: string;
  intentToken: string;
  expiresAt: number;
  [key: string]: any;
}

export function filterValidPendingZkIntents<T extends PersistedPendingZkIntentItem>(
  items: unknown,
  nowMs: number = Date.now()
): T[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const valid: T[] = [];
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as T;
    const id = typeof item.intentId === 'string' ? item.intentId.trim() : '';
    const token = typeof item.intentToken === 'string' ? item.intentToken.trim() : '';
    const exp = Number(item.expiresAt || 0);
    if (!id || !token || !Number.isFinite(exp) || exp <= nowMs) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    valid.push(item);
  }
  return valid;
}

export function loadPendingZkIntentsSession<
  T extends PersistedPendingZkIntentItem = PersistedPendingZkIntentItem,
>(
  userKey?: string | null,
  nowMs: number = Date.now(),
  storageOverride?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
): T[] {
  const store = storageOverride ?? (typeof window !== 'undefined' ? window.sessionStorage : null);
  if (!store) return [];
  const userId = sanitizeUserId(userKey);
  if (!userId) return [];
  const key = buildPendingIntentsKey(userId);
  try {
    const raw = store.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    const valid = filterValidPendingZkIntents<T>(parsed, nowMs);
    if (valid.length === 0) {
      store.removeItem(key);
    }
    return valid;
  } catch {
    return [];
  }
}

export function savePendingZkIntentsSession<
  T extends PersistedPendingZkIntentItem = PersistedPendingZkIntentItem,
>(
  userKey: string | null | undefined,
  intents: T[],
  nowMs: number = Date.now(),
  storageOverride?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
): void {
  const store = storageOverride ?? (typeof window !== 'undefined' ? window.sessionStorage : null);
  if (!store) return;
  const userId = sanitizeUserId(userKey);
  if (!userId) return;
  const key = buildPendingIntentsKey(userId);
  try {
    const valid = filterValidPendingZkIntents<T>(intents, nowMs);
    if (valid.length === 0) {
      store.removeItem(key);
      return;
    }
    store.setItem(key, JSON.stringify(valid));
  } catch {
    // ignore quota errors
  }
}

export function clearPendingZkIntentsSession(
  userKey?: string | null,
  storageOverride?: Pick<Storage, 'removeItem'> | null
): void {
  const store = storageOverride ?? (typeof window !== 'undefined' ? window.sessionStorage : null);
  if (!store) return;
  const userId = sanitizeUserId(userKey);
  if (!userId) return;
  try {
    store.removeItem(buildPendingIntentsKey(userId));
  } catch {
    // ignore
  }
}

function stripCachedStudioBalances(raw: Record<string, any>): StudioWorkspaceSnapshot {
  const { cachedWalletSuiBalance: _b, cachedPortfolio: _p, ...rest } = raw;
  return rest as StudioWorkspaceSnapshot;
}

function stripCachedSettingsBalances(raw: Record<string, any>): SettingsWorkspaceSnapshot {
  const { cachedHoldings: _h, ...rest } = raw;
  return rest as SettingsWorkspaceSnapshot;
}

export function loadStudioWorkspace(
  userKey?: string | null,
  storageOverride?: Pick<Storage, 'getItem'> | null
): StudioWorkspaceSnapshot | null {
  const store = storageOverride ?? (typeof window !== 'undefined' ? window.localStorage : null);
  if (!store) return null;
  const userId = sanitizeUserId(userKey);
  if (!userId) return null;
  try {
    const raw =
      store.getItem(buildStudioKey(userId)) ||
      store.getItem(`${LEGACY_STUDIO_PREFIX}${userId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? stripCachedStudioBalances(parsed) : null;
  } catch {
    return null;
  }
}

export function extractMessagesForConversation(
  snap: StudioWorkspaceSnapshot | null | undefined,
  conversationId: string
): Array<Record<string, any>> {
  if (!snap || !Array.isArray(snap.messages) || snap.messages.length === 0) {
    return [];
  }
  const cleanTarget = String(conversationId || 'main').trim() || 'main';
  if (typeof snap.messagesConversationId === 'string' && snap.messagesConversationId.trim()) {
    return snap.messagesConversationId.trim() === cleanTarget ? snap.messages : [];
  }
  // Legacy snapshots written before `messagesConversationId` existed ONLY belong to `'main'`.
  const legacyOwner =
    typeof snap.activeConversationId === 'string' && snap.activeConversationId.trim()
      ? snap.activeConversationId.trim()
      : 'main';
  return cleanTarget === 'main' && legacyOwner === 'main' ? snap.messages : [];
}

export function saveStudioWorkspace(
  userKey: string | null | undefined,
  patch: Partial<StudioWorkspaceSnapshot>,
  options?: {
    allowClearMessages?: boolean;
    storageOverride?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  }
): void {
  const store =
    options?.storageOverride ?? (typeof window !== 'undefined' ? window.localStorage : null);
  if (!store) return;
  const userId = sanitizeUserId(userKey);
  if (!userId) return;
  try {
    const existing = loadStudioWorkspace(userId, store) || {};
    const safeDraft =
      patch.composerDraft !== undefined && SENSITIVE_VALUE_RE.test(patch.composerDraft)
        ? ''
        : patch.composerDraft;

    const existingConvOwner = (
      existing.messagesConversationId ||
      existing.activeConversationId ||
      'main'
    ).trim();
    const nextActiveConv = (
      patch.activeConversationId ??
      existing.activeConversationId ??
      'main'
    ).trim();
    const switchedConversation =
      typeof patch.activeConversationId === 'string' &&
      patch.activeConversationId.trim().length > 0 &&
      patch.activeConversationId.trim() !== existingConvOwner;

    let resolvedMessages: Array<Record<string, any>> | undefined;
    let resolvedMessagesConvId: string | undefined;

    if (switchedConversation) {
      // NEVER carry cached messages from an outgoing conversation into a different conversationId.
      const incomingMatchesTarget =
        Array.isArray(patch.messages) &&
        patch.messages.length > 0 &&
        patch.messagesConversationId?.trim() === nextActiveConv;
      resolvedMessages = incomingMatchesTarget ? patch.messages : [];
      resolvedMessagesConvId = nextActiveConv;
    } else if (Array.isArray(patch.messages)) {
      const incomingOwner = (patch.messagesConversationId ?? nextActiveConv).trim();
      if (incomingOwner !== nextActiveConv) {
        // Reject mismatched messages patch rather than writing Thread A's messages under Thread B.
        resolvedMessages = existing.messages;
        resolvedMessagesConvId = existing.messagesConversationId ?? existingConvOwner;
      } else if (
        patch.messages.length === 0 &&
        !options?.allowClearMessages &&
        Array.isArray(existing.messages) &&
        existing.messages.length > 0 &&
        existingConvOwner === nextActiveConv
      ) {
        // Never clobber non-empty cached messages for the SAME thread on pre-hydration empty flushes
        resolvedMessages = existing.messages;
        resolvedMessagesConvId = existingConvOwner;
      } else {
        resolvedMessages = patch.messages;
        resolvedMessagesConvId = nextActiveConv;
      }
    } else if (existingConvOwner !== nextActiveConv) {
      resolvedMessages = [];
      resolvedMessagesConvId = nextActiveConv;
    } else {
      resolvedMessages = existing.messages;
      resolvedMessagesConvId =
        existing.messagesConversationId ??
        (Array.isArray(existing.messages) && existing.messages.length > 0
          ? existingConvOwner
          : undefined);
    }

    const next: StudioWorkspaceSnapshot = stripCachedStudioBalances({
      ...existing,
      ...patch,
      ...(resolvedMessages !== undefined ? { messages: resolvedMessages } : {}),
      ...(resolvedMessagesConvId ? { messagesConversationId: resolvedMessagesConvId } : {}),
      ...(safeDraft !== undefined ? { composerDraft: safeDraft } : {}),
      updatedAt: Date.now(),
    });
    if (Array.isArray(next.messages) && next.messages.length > 250) {
      next.messages = next.messages.slice(-250);
    }
    store.setItem(buildStudioKey(userId), JSON.stringify(next));
    store.removeItem(`${LEGACY_STUDIO_PREFIX}${userId}`);
  } catch {
    // ignore quota errors
  }
}

export function loadSettingsWorkspace(userKey?: string | null): SettingsWorkspaceSnapshot | null {
  if (typeof window === 'undefined') return null;
  const userId = sanitizeUserId(userKey);
  if (!userId) return null;
  try {
    const raw =
      window.localStorage.getItem(buildSettingsKey(userId)) ||
      window.localStorage.getItem(`${LEGACY_SETTINGS_PREFIX}${userId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? stripCachedSettingsBalances(parsed) : null;
  } catch {
    return null;
  }
}

export function saveSettingsWorkspace(
  userKey: string | null | undefined,
  patch: Partial<SettingsWorkspaceSnapshot>
): void {
  if (typeof window === 'undefined') return;
  const userId = sanitizeUserId(userKey);
  if (!userId) return;
  try {
    const existing = loadSettingsWorkspace(userId) || {};
    const mergedMemoryPanel: PersistedMemoryPanelState | undefined =
      patch.memoryPanel !== undefined
        ? {
            ...(existing.memoryPanel || {}),
            ...patch.memoryPanel,
          }
        : existing.memoryPanel;
    const next: SettingsWorkspaceSnapshot = stripCachedSettingsBalances({
      ...existing,
      ...patch,
      ...(mergedMemoryPanel ? { memoryPanel: mergedMemoryPanel } : {}),
      updatedAt: Date.now(),
    });
    window.localStorage.setItem(buildSettingsKey(userId), JSON.stringify(next));
    window.localStorage.removeItem(`${LEGACY_SETTINGS_PREFIX}${userId}`);
  } catch {
    // ignore quota errors
  }
}

export function clearUserWorkspaceSnapshots(userKey?: string | null): void {
  if (typeof window === 'undefined') return;
  purgeLegacyUnscopedUiStorage();
  clearPendingZkIntentsSession(userKey);
  const userId = sanitizeUserId(userKey);
  if (!userId) return;
  try {
    window.localStorage.removeItem(buildStudioKey(userId));
    window.localStorage.removeItem(buildSettingsKey(userId));
    window.localStorage.removeItem(buildComposerDraftKey(userId));
    window.localStorage.removeItem(buildSettingsScrollKey(userId));
    window.localStorage.removeItem(`${LEGACY_STUDIO_PREFIX}${userId}`);
    window.localStorage.removeItem(`${LEGACY_SETTINGS_PREFIX}${userId}`);
  } catch {
    // ignore
  }
}
