'use client';

import React, { createContext, useContext, useRef } from 'react';
import { useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type {
  PersistedDrawerId,
  PersistedMarketView,
  PersistedMemoryPanelState,
  PersistedSettingsTab,
} from './workspaceState';

const TAB_SESSION_STORAGE_KEY = 'iwallet:tab_session_id';

export function getOrCreateTabSessionId(): string {
  if (typeof window === 'undefined') {
    return `ssr-${Math.random().toString(36).slice(2, 12)}`;
  }
  try {
    const existing = window.sessionStorage.getItem(TAB_SESSION_STORAGE_KEY);
    if (existing && /^[a-zA-Z0-9:_-]{6,64}$/.test(existing)) {
      return existing;
    }
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `tab-${crypto.randomUUID().slice(0, 12)}`
        : `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    window.sessionStorage.setItem(TAB_SESSION_STORAGE_KEY, generated);
    return generated;
  } catch {
    return `tab-${Date.now().toString(36)}`;
  }
}

export function rotateTabSessionId(): string {
  if (typeof window === 'undefined') {
    return `ssr-${Math.random().toString(36).slice(2, 12)}`;
  }
  const fresh =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `tab-${crypto.randomUUID().slice(0, 12)}`
      : `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    window.sessionStorage.setItem(TAB_SESSION_STORAGE_KEY, fresh);
  } catch {
    // ignore
  }
  return fresh;
}

export interface StudioSliceState {
  composerDraft: string;
  activeConversationId: string;
  sidebarOpen: boolean;
  activeDrawer: PersistedDrawerId;
  marketDrawerView: PersistedMarketView;
  selectedTokenSymbol: string;
  onlyMyAddress: boolean;
  walletTab: 'send' | 'receive';
}

export interface SettingsSliceState {
  settingsTab: PersistedSettingsTab;
  selectedPolicyCoinType: string;
  lumaVolume: number;
  ttsEnabled: boolean;
  echoProtectionEnabled: boolean;
  bargeInEnabled: boolean;
  keepScreenAwake: boolean;
  marketTickerEnabled: boolean;
  marketAlertsEnabled: boolean;
  autoProveInBrowser: boolean;
  scrollTop: number;
  memoryPanel: PersistedMemoryPanelState;
}

export interface SessionStoreState {
  userId: string | null;
  sessionId: string;
  studio: StudioSliceState;
  settings: SettingsSliceState;
  bindPrincipal: (userId: string | null, sessionJti?: string | null) => void;
  patchStudio: (patch: Partial<StudioSliceState>) => void;
  patchSettings: (patch: Partial<SettingsSliceState>) => void;
  resetSessionStore: () => void;
}

const DEFAULT_STUDIO_SLICE: StudioSliceState = {
  composerDraft: '',
  activeConversationId: 'main',
  sidebarOpen: false,
  activeDrawer: 'none',
  marketDrawerView: 'tokens',
  selectedTokenSymbol: '',
  onlyMyAddress: true,
  walletTab: 'send',
};

const DEFAULT_SETTINGS_SLICE: SettingsSliceState = {
  settingsTab: 'profile',
  selectedPolicyCoinType: '0x2::sui::SUI',
  lumaVolume: 54,
  ttsEnabled: true,
  echoProtectionEnabled: true,
  bargeInEnabled: true,
  keepScreenAwake: true,
  marketTickerEnabled: true,
  marketAlertsEnabled: true,
  autoProveInBrowser: true,
  scrollTop: 0,
  memoryPanel: {},
};

/**
 * Factory store builder using `zustand/vanilla` `createStore` (NEVER a module-level singleton)
 * so every SSR render and every browser tab gets its own isolated store instance.
 */
export function createSessionStore(
  initial?: Partial<Pick<SessionStoreState, 'userId' | 'sessionId' | 'studio' | 'settings'>>
): StoreApi<SessionStoreState> {
  const initialTabId = initial?.sessionId || getOrCreateTabSessionId();

  return createStore<SessionStoreState>((set) => ({
    userId: initial?.userId ?? null,
    sessionId: initialTabId,
    studio: {
      ...DEFAULT_STUDIO_SLICE,
      ...(initial?.studio || {}),
    },
    settings: {
      ...DEFAULT_SETTINGS_SLICE,
      ...(initial?.settings || {}),
    },
    bindPrincipal: (userId, sessionJti) =>
      set((prev) => {
        const cleanUser = userId ? userId.trim().toLowerCase() : null;
        const tabPart = getOrCreateTabSessionId();
        const jtiPart = sessionJti ? sessionJti.trim().slice(0, 16) : '';
        const nextSessionId = cleanUser
          ? jtiPart
            ? `${jtiPart}:${tabPart}`
            : tabPart
          : rotateTabSessionId();

        // If switching between two different authenticated users, wipe previous user's slices immediately
        const switchedUsers = Boolean(prev.userId && cleanUser && prev.userId !== cleanUser);
        if (!cleanUser || switchedUsers) {
          return {
            userId: cleanUser,
            sessionId: nextSessionId,
            studio: { ...DEFAULT_STUDIO_SLICE },
            settings: { ...DEFAULT_SETTINGS_SLICE },
          };
        }

        if (prev.userId === cleanUser && prev.sessionId === nextSessionId) {
          return prev;
        }
        return {
          ...prev,
          userId: cleanUser,
          sessionId: nextSessionId,
        };
      }),
    patchStudio: (patch) =>
      set((prev) => ({
        ...prev,
        studio: {
          ...prev.studio,
          ...patch,
        },
      })),
    patchSettings: (patch) =>
      set((prev) => ({
        ...prev,
        settings: {
          ...prev.settings,
          ...patch,
          memoryPanel:
            patch.memoryPanel !== undefined
              ? { ...prev.settings.memoryPanel, ...patch.memoryPanel }
              : prev.settings.memoryPanel,
        },
      })),
    resetSessionStore: () =>
      set(() => ({
        userId: null,
        sessionId: rotateTabSessionId(),
        studio: { ...DEFAULT_STUDIO_SLICE },
        settings: { ...DEFAULT_SETTINGS_SLICE },
      })),
  }));
}

const SessionStoreContext = createContext<StoreApi<SessionStoreState> | null>(null);

export function SessionStoreProvider({
  children,
  initialState,
}: {
  children: React.ReactNode;
  initialState?: Parameters<typeof createSessionStore>[0];
}) {
  const storeRef = useRef<StoreApi<SessionStoreState> | null>(null);
  if (!storeRef.current) {
    storeRef.current = createSessionStore(initialState);
  }
  return React.createElement(
    SessionStoreContext.Provider,
    { value: storeRef.current },
    children
  );
}

export function useSessionStoreApi(): StoreApi<SessionStoreState> {
  const store = useContext(SessionStoreContext);
  if (!store) {
    throw new Error('useSessionStore must be used inside <SessionStoreProvider>.');
  }
  return store;
}

export function useSessionStore<T>(selector: (state: SessionStoreState) => T): T {
  const store = useSessionStoreApi();
  return useStore(store, selector);
}
