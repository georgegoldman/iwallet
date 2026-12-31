'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  isEmptyDraftConversation,
  type ChatConversationMeta,
} from '../lib/chatConversations';
import type {
  ChatSearchCategoryCounts,
  ChatSearchFilter,
  ChatSearchResult,
} from '../lib/chatSearch';
import {
  getStudioTheme,
  type StudioThemeMode,
  type StudioThemePreference,
} from '../lib/studioTheme';

export interface SidebarInlineSearchProps {
  isOpen: boolean;
  query: string;
  filter: ChatSearchFilter;
  results: ChatSearchResult[];
  counts: ChatSearchCategoryCounts;
  activeIndex: number;
  isSearchingServer: boolean;
  serverIndexedReady: boolean;
  loadingArchiveWindow?: boolean;
  viewingHistoricalWindow?: boolean;
  onOpen: () => void;
  onClose: () => void;
  onQueryChange: (nextQuery: string) => void;
  onFilterChange: (nextFilter: ChatSearchFilter) => void;
  onSelectResult: (index: number) => void;
  onPrefetchResult?: (index: number) => void;
  onStepResult: (delta: -1 | 1) => void;
  onReturnToLatest?: () => void;
}

export type SidebarSettingsTabId =
  | 'profile'
  | 'voice'
  | 'vault'
  | 'kyc'
  | 'watchers'
  | 'treasury'
  | 'memory'
  | 'security';

export interface ConversationSidebarProps {
  isOpen: boolean;
  isMobile: boolean;
  /** Live horizontal swipe-back progress on mobile (0 = chat open, 1 = list open) */
  mobileSwipeProgress?: number | null;
  themeMode: StudioThemeMode;
  themePreference?: StudioThemePreference;
  conversations: ChatConversationMeta[];
  activeConversationId: string;
  agentDisplayName?: string;
  userDisplayName?: string;
  userHandle?: string;
  userEmail?: string;
  userAvatarUrl?: string | null;
  totalBalanceLabel?: string;
  totalBalanceLoading?: boolean;
  panelMode?: 'chats' | 'settings';
  onPanelModeChange?: (mode: 'chats' | 'settings') => void;
  activeSettingsTab?: SidebarSettingsTabId;
  isSettingsDetailOpen?: boolean;
  voiceSubtitle?: string;
  showSecurityKeyNeeded?: boolean;
  chatWallpaperEnabled?: boolean;
  liveWireEnabled?: boolean;
  onToggleNightMode?: () => void;
  onToggleChatWallpaper?: () => void;
  onToggleLiveWire?: () => void;
  onOpenTransactionHistory?: () => void;
  onOpenBeneficiaries?: () => void;
  onReportBug?: () => void;
  onBackFromSettings?: () => void;
  onLogout?: () => void;
  onSelect: (conversationId: string) => void;
  onCreateNew: () => void;
  onOpenSearch?: () => void;
  inlineSearch?: SidebarInlineSearchProps;
  onRename: (conversationId: string, nextTitle: string) => void;
  onTogglePin: (conversationId: string) => void;
  onDelete: (conversationId: string) => void;
  onOpenPortfolio?: () => void;
  onOpenDeposit?: () => void;
  onOpenBills?: () => void;
  billsDueBadgeCount?: number;
  onOpenLiveWireWatchers?: () => void;
  onOpenBets?: () => void;
  onOpenPerps?: () => void;
  onOpenSettings: (tab?: SidebarSettingsTabId) => void;
  onClose: () => void;
}

function cleanPreviewSnippet(raw?: string): string {
  if (!raw) return '';
  return raw
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

const RECENT_SEARCHES_STORAGE_KEY = 'iwallet:recent_searches:v1';

function loadRecentSearches(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(RECENT_SEARCHES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 8);
    }
  } catch {
    // ignore storage errors
  }
  return [];
}

function saveRecentSearches(items: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(RECENT_SEARCHES_STORAGE_KEY, JSON.stringify(items.slice(0, 8)));
  } catch {
    // ignore storage errors
  }
}

function renderHighlightedText(text: string, query: string, isDark: boolean): React.ReactNode {
  const clean = text || '';
  const terms = (query || '')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2)
    .slice(0, 5);
  if (terms.length === 0 || !clean) return clean;

  const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const regex = new RegExp(`(${escaped.join('|')})`, 'gi');
  const parts = clean.split(regex);
  if (parts.length <= 1) return clean;

  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <mark
        key={idx}
        style={{
          background: isDark ? 'var(--hig-tint-soft)' : 'var(--hig-tint-soft)',
          color: isDark ? '#ff9d7e' : '#c92a00',
          borderRadius: 4,
          padding: '0 2px',
          fontWeight: 620,
        }}
      >
        {part}
      </mark>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
}

function searchReceiptToneStyle(
  tone: NonNullable<ChatSearchResult['receiptSummary']>['tone'],
  isDark: boolean
): { bg: string; color: string } {
  switch (tone) {
    case 'send':
      return {
        bg: isDark ? 'var(--hig-tint-soft)' : 'var(--hig-tint-soft)',
        color: isDark ? '#ff9878' : '#c92a00',
      };
    case 'receive':
      return {
        bg: isDark ? 'rgba(34, 197, 94, 0.16)' : 'rgba(22, 163, 74, 0.11)',
        color: isDark ? '#86efac' : '#15803d',
      };
    case 'swap':
      return {
        bg: isDark ? 'rgba(245, 158, 11, 0.18)' : 'rgba(217, 119, 6, 0.12)',
        color: isDark ? '#fcd34d' : '#b45309',
      };
    case 'launch':
      return {
        bg: isDark ? 'rgba(168, 85, 247, 0.18)' : 'rgba(126, 34, 206, 0.11)',
        color: isDark ? '#d8b4fe' : '#7e22ce',
      };
    default:
      return {
        bg: isDark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(15, 23, 42, 0.07)',
        color: isDark ? '#e4e4e7' : '#374151',
      };
  }
}

function formatTelegramRowTime(updatedAtMs: number): string {
  if (!updatedAtMs || !Number.isFinite(updatedAtMs)) return '';
  const now = new Date();
  const d = new Date(updatedAtMs);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;
  const sevenDaysAgo = startOfToday - 6 * 86_400_000;

  if (updatedAtMs >= startOfToday) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  if (updatedAtMs >= startOfYesterday) {
    return 'Yesterday';
  }
  if (updatedAtMs >= sevenDaysAgo) {
    return d.toLocaleDateString([], { weekday: 'short' });
  }
  if (d.getFullYear() === now.getFullYear()) {
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: '2-digit' });
}

function TelegramSwitch({
  checked,
  theme,
}: {
  checked: boolean;
  theme: ReturnType<typeof getStudioTheme>;
}) {
  return (
    <span
      aria-hidden="true"
      style={{
        position: 'relative',
        width: 34,
        height: 20,
        borderRadius: 999,
        background: checked ? theme.tgToggleOnBg : theme.tgToggleOffBg,
        display: 'inline-flex',
        alignItems: 'center',
        flexShrink: 0,
        transition: 'background-color 0.18s ease',
      }}
    >
      <span
        style={{
          width: 16,
          height: 16,
          borderRadius: '50%',
          background: '#ffffff',
          boxShadow: '0 1px 3px rgba(0,0,0,0.28)',
          transform: checked ? 'translateX(16px)' : 'translateX(2px)',
          transition: 'transform 0.18s cubic-bezier(0.22, 1, 0.36, 1)',
        }}
      />
    </span>
  );
}

export default function ConversationSidebar({
  isOpen,
  isMobile,
  mobileSwipeProgress = null,
  themeMode,
  themePreference = 'system',
  conversations,
  activeConversationId,
  agentDisplayName,
  userDisplayName,
  userHandle,
  userEmail,
  userAvatarUrl,
  totalBalanceLabel,
  totalBalanceLoading = false,
  panelMode = 'chats',
  onPanelModeChange,
  activeSettingsTab = 'profile',
  isSettingsDetailOpen = false,
  voiceSubtitle,
  showSecurityKeyNeeded = false,
  chatWallpaperEnabled = true,
  liveWireEnabled = false,
  onToggleNightMode,
  onToggleChatWallpaper,
  onToggleLiveWire,
  onOpenTransactionHistory,
  onOpenBeneficiaries,
  onReportBug,
  onBackFromSettings,
  onLogout,
  onSelect,
  onCreateNew,
  onOpenSearch,
  inlineSearch,
  onRename,
  onTogglePin,
  onDelete,
  onOpenPortfolio,
  onOpenDeposit,
  onOpenBills,
  billsDueBadgeCount = 0,
  onOpenLiveWireWatchers,
  onOpenBets,
  onOpenPerps,
  onOpenSettings,
  onClose,
}: ConversationSidebarProps) {
  const theme = getStudioTheme(themeMode);
  const isNightModeOn = themePreference === 'dark';
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [hoveredNavId, setHoveredNavId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [mobileMenuId, setMobileMenuId] = useState<string | null>(null);
  const [hamburgerOpen, setHamburgerOpen] = useState(false);
  const [moreSubmenuOpen, setMoreSubmenuOpen] = useState(false);
  const [moreFlyoutTop, setMoreFlyoutTop] = useState<number>(256);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [recentSearches, setRecentSearches] = useState<string[]>(() => loadRecentSearches());

  const editInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const menuBtnRef = useRef<HTMLButtonElement | null>(null);
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const moreCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isInlineSearchOpen = Boolean(inlineSearch?.isOpen && panelMode === 'chats');

  useEffect(() => {
    if (isInlineSearchOpen) {
      setHamburgerOpen(false);
      setMoreSubmenuOpen(false);
      const raf = requestAnimationFrame(() => {
        searchInputRef.current?.focus();
      });
      return () => cancelAnimationFrame(raf);
    }
    if (document.activeElement === searchInputRef.current) {
      searchInputRef.current?.blur();
    }
  }, [isInlineSearchOpen]);

  const recordRecentSearch = (rawQuery: string) => {
    const clean = rawQuery.trim();
    if (clean.length < 2) return;
    setRecentSearches((prev) => {
      const next = [clean, ...prev.filter((item) => item.toLowerCase() !== clean.toLowerCase())].slice(0, 8);
      saveRecentSearches(next);
      return next;
    });
  };

  const clearRecentSearches = () => {
    setRecentSearches([]);
    saveRecentSearches([]);
  };

  const openMoreFlyout = () => {
    if (moreCloseTimerRef.current) {
      clearTimeout(moreCloseTimerRef.current);
      moreCloseTimerRef.current = null;
    }
    if (moreBtnRef.current) {
      setMoreFlyoutTop(moreBtnRef.current.offsetTop);
    }
    setMoreSubmenuOpen(true);
  };

  const scheduleCloseMoreFlyout = () => {
    if (moreCloseTimerRef.current) clearTimeout(moreCloseTimerRef.current);
    moreCloseTimerRef.current = setTimeout(() => {
      setMoreSubmenuOpen(false);
    }, 110);
  };

  const closeMoreFlyoutNow = () => {
    if (moreCloseTimerRef.current) {
      clearTimeout(moreCloseTimerRef.current);
      moreCloseTimerRef.current = null;
    }
    setMoreSubmenuOpen(false);
  };

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (moreCloseTimerRef.current) clearTimeout(moreCloseTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (editingId && editInputRef.current) {
      editInputRef.current.focus();
      editInputRef.current.select();
    }
  }, [editingId]);

  useEffect(() => {
    if (!isOpen) {
      setEditingId(null);
      setConfirmDeleteId(null);
      setHamburgerOpen(false);
      setMoreSubmenuOpen(false);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!hamburgerOpen) {
      setMoreSubmenuOpen(false);
      return;
    }
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        menuContainerRef.current?.contains(target) ||
        menuBtnRef.current?.contains(target)
      ) {
        return;
      }
      setHamburgerOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setHamburgerOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKey);
    };
  }, [hamburgerOpen]);

  // Never show untouched empty New Chat drafts in the left chat list
  const visibleConversations = useMemo(() => {
    const nonEmpty = conversations.filter((c) => !isEmptyDraftConversation(c));
    return [...nonEmpty].sort((a, b) => {
      const aPin = a.pinned ? 1 : 0;
      const bPin = b.pinned ? 1 : 0;
      if (aPin !== bPin) return bPin - aPin;
      return (b.updatedAtMs || 0) - (a.updatedAtMs || 0);
    });
  }, [conversations]);

  const matchedSearchConversations = useMemo(() => {
    const q = (inlineSearch?.query || '').trim().toLowerCase();
    if (!q) return visibleConversations.slice(0, 6);
    return visibleConversations.filter((c) => {
      const title = (c.title || '').toLowerCase();
      const preview = cleanPreviewSnippet(c.lastMessagePreview).toLowerCase();
      return title.includes(q) || preview.includes(q);
    });
  }, [visibleConversations, inlineSearch?.query]);

  const startRename = (conv: ChatConversationMeta) => {
    setConfirmDeleteId(null);
    setEditingId(conv.id);
    setEditingTitle(conv.title);
  };

  const commitRename = () => {
    if (!editingId) return;
    const trimmed = editingTitle.trim();
    if (trimmed) onRename(editingId, trimmed);
    setEditingId(null);
    setEditingTitle('');
  };

  const cancelRename = () => {
    setEditingId(null);
    setEditingTitle('');
  };

  const handleCopyText = (field: string, value?: string) => {
    if (!value) return;
    try {
      void navigator.clipboard?.writeText(value);
      setCopiedField(field);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedField(null), 1500);
    } catch {
      // ignore
    }
  };

  const displayAccountName = userDisplayName || userHandle || 'Account';
  const accountInitial = (displayAccountName.replace(/^@/, '')[0] || 'U').toUpperCase();
  const formattedHandle = userHandle
    ? userHandle.startsWith('@')
      ? userHandle
      : `@${userHandle}`
    : null;

  const settingsItems: Array<{
    id: SidebarSettingsTabId;
    title: string;
    subtitle: string;
    badge?: boolean;
  }> = [
    {
      id: 'profile',
      title: 'Account',
      subtitle: 'Profile, handle & networks',
    },
    {
      id: 'voice',
      title: 'Voice & Style',
      subtitle: voiceSubtitle || 'Voice model & speech style',
    },
    {
      id: 'vault',
      title: 'Balances & Limits',
      subtitle: 'Spending caps & trusted allowlist',
    },
    {
      id: 'kyc',
      title: 'Identity & KYC',
      subtitle: 'Verification for ₦ onramp & offramp',
    },
    {
      id: 'watchers',
      title: 'Always Watching',
      subtitle: 'Background monitors, watchlist & alerts',
    },
    {
      id: 'treasury',
      title: 'Treasury & MultiSig',
      subtitle: 'Sui MultiSig Treasury Policies',
    },
    {
      id: 'memory',
      title: 'Memory & Backup',
      subtitle: 'MemWal cloud backups & agent notes',
    },
    {
      id: 'security',
      title: 'Security',
      subtitle: showSecurityKeyNeeded
        ? 'Device ZK key required'
        : 'ZK key backup & rotation',
      badge: showSecurityKeyNeeded,
    },
  ];

  const renderSettingsIcon = (id: SidebarSettingsTabId) => {
    const common = {
      width: 20,
      height: 20,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.85,
      strokeLinecap: 'round' as const,
      strokeLinejoin: 'round' as const,
      'aria-hidden': true,
    };
    if (id === 'profile') {
      return (
        <svg {...common}>
          <circle cx="12" cy="8" r="4" />
          <path d="M4 20a8 8 0 0 1 16 0" />
        </svg>
      );
    }
    if (id === 'voice') {
      return (
        <svg {...common}>
          <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
          <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
          <line x1="12" y1="19" x2="12" y2="22" />
        </svg>
      );
    }
    if (id === 'vault') {
      return (
        <svg {...common}>
          <rect x="2" y="5" width="20" height="14" rx="2.5" />
          <line x1="2" y1="10" x2="22" y2="10" />
        </svg>
      );
    }
    if (id === 'kyc') {
      return (
        <svg {...common}>
          <rect x="2" y="5" width="20" height="14" rx="2.5" />
          <circle cx="8.5" cy="11.5" r="2" />
          <path d="M5.5 16c.8-1.3 1.9-1.8 3-1.8s2.2.5 3 1.8" />
          <line x1="14.5" y1="10" x2="19" y2="10" />
          <line x1="14.5" y1="14" x2="18" y2="14" />
        </svg>
      );
    }
    if (id === 'watchers') {
      return (
        <svg {...common}>
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      );
    }
    if (id === 'treasury') {
      return (
        <svg {...common}>
          <path d="M3 21h18" />
          <path d="M5 21V7l7-4 7 4v14" />
          <path d="M9 21v-6h6v6" />
        </svg>
      );
    }
    if (id === 'memory') {
      return (
        <svg {...common}>
          <ellipse cx="12" cy="5" rx="8" ry="3" />
          <path d="M4 5v6c0 1.66 3.58 3 8 3s8-1.34 8-3V5" />
          <path d="M4 11v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6" />
        </svg>
      );
    }
    return (
      <svg {...common}>
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      </svg>
    );
  };

  const sidebarWidth = isMobile ? '100%' : 324;

  const enterSettingsDrawer = () => {
    setHamburgerOpen(false);
    setMoreSubmenuOpen(false);
    if (onPanelModeChange) {
      onPanelModeChange('settings');
    } else {
      onOpenSettings('profile');
      if (isMobile) onClose();
    }
  };

  const leaveSettingsDrawer = () => {
    if (onBackFromSettings) {
      onBackFromSettings();
    } else if (onPanelModeChange) {
      onPanelModeChange('chats');
    }
  };

  const menuItemStyle = (id: string, isDanger = false): React.CSSProperties => ({
    width: '100%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    padding: '9px 14px',
    borderRadius: 10,
    border: 'none',
    background: hoveredNavId === id ? theme.sidebarHoverBg : 'transparent',
    color: isDanger ? '#e11d48' : theme.textPrimary,
    fontSize: 14,
    fontWeight: 500,
    cursor: 'pointer',
    textAlign: 'left',
    transition: 'background-color 0.12s ease',
  });

  const panelContent = (
    <div
      style={{
        position: 'relative',
        width: sidebarWidth,
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        boxSizing: 'border-box',
        paddingTop: 0,
        paddingBottom: 0,
        color: theme.textPrimary,
        overflow: 'visible',
      }}
    >
      {panelMode === 'settings' ? (
        /* ==============================================================
           TELEGRAM-STYLE IN-SIDEBAR SETTINGS PANEL (keeps Chat open!)
           ============================================================== */
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
            background: isMobile ? (theme.isDark ? '#111114' : '#ffffff') : theme.tgGlassBg,
            backdropFilter: isMobile ? undefined : 'blur(24px) saturate(165%)',
            WebkitBackdropFilter: isMobile ? undefined : 'blur(24px) saturate(165%)',
            border: isMobile ? 'none' : `1px solid ${theme.tgGlassBorder}`,
            borderRadius: isMobile ? 0 : 22,
            boxShadow: isMobile ? 'none' : theme.tgGlassShadow,
            paddingTop: isMobile ? 'env(safe-area-inset-top, 0px)' : 0,
            paddingBottom: isMobile ? 'env(safe-area-inset-bottom, 0px)' : 0,
            boxSizing: 'border-box',
            transition: 'background-color 0.2s ease, border-color 0.2s ease, color 0.2s ease',
          }}
        >
          {/* Settings Top Bar: Back Arrow + "Settings" + Quick Edit */}
          <div
            style={{
              height: 56,
              padding: '0 10px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexShrink: 0,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
              <button
                type="button"
                onClick={leaveSettingsDrawer}
                title="Back to chats"
                aria-label="Back to chats"
                onMouseEnter={() => setHoveredNavId('__settings_back__')}
                onMouseLeave={() => setHoveredNavId((p) => (p === '__settings_back__' ? null : p))}
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: '50%',
                  border: 'none',
                  background: hoveredNavId === '__settings_back__' ? theme.sidebarHoverBg : 'transparent',
                  color: theme.textSecondary,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                <svg
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.1"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <line x1="19" y1="12" x2="5" y2="12" />
                  <polyline points="12 19 5 12 12 5" />
                </svg>
              </button>
              <span
                style={{
                  fontSize: 18,
                  fontWeight: 650,
                  letterSpacing: '-0.02em',
                  color: theme.textPrimary,
                }}
              >
                Settings
              </span>
            </div>

            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
              <button
                type="button"
                onClick={() => {
                  onOpenSettings('profile');
                  if (isMobile) onClose();
                }}
                title="Edit Account"
                aria-label="Edit Account"
                onMouseEnter={() => setHoveredNavId('__settings_edit__')}
                onMouseLeave={() => setHoveredNavId((p) => (p === '__settings_edit__' ? null : p))}
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: '50%',
                  border: 'none',
                  background: hoveredNavId === '__settings_edit__' ? theme.sidebarHoverBg : 'transparent',
                  color: theme.textSecondary,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                }}
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" />
                </svg>
              </button>
            </div>
          </div>

          {/* Scrollable Settings Body */}
          <div
            className="luma-center-scroll"
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              overflowX: 'hidden',
            }}
          >
            {/* Centered Telegram Profile Hero */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                textAlign: 'center',
                padding: '14px 20px 18px',
                gap: 8,
              }}
            >
              {userAvatarUrl ? (
                <img
                  src={userAvatarUrl}
                  alt={displayAccountName}
                  referrerPolicy="no-referrer"
                  className="iw-shimmer"
                  style={{
                    width: 96,
                    height: 96,
                    borderRadius: '50%',
                    objectFit: 'cover',
                    boxShadow: theme.isDark
                      ? '0 6px 20px rgba(0,0,0,0.45)'
                      : '0 6px 20px rgba(15,23,42,0.12)',
                  }}
                />
              ) : (
                <span
                  style={{
                    width: 96,
                    height: 96,
                    borderRadius: '50%',
                    background: theme.isDark ? 'rgba(244, 152, 128, 0.24)' : '#ffd9cc',
                    color: theme.isDark ? '#ffe0d6' : '#6e1e08',
                    fontSize: 34,
                    fontWeight: 700,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    boxShadow: theme.isDark
                      ? '0 6px 20px rgba(0, 0, 0, 0.45)'
                      : '0 6px 20px rgba(15, 23, 42, 0.16)',
                  }}
                >
                  {accountInitial}
                </span>
              )}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, maxWidth: '100%' }}>
                <span
                  style={{
                    fontSize: 19,
                    fontWeight: 680,
                    letterSpacing: '-0.02em',
                    color: theme.textPrimary,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {displayAccountName}
                </span>
                <span
                  style={{
                    fontSize: 13,
                    fontWeight: 500,
                    color: theme.textMuted,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {formattedHandle || userEmail || 'Sui & Stellar Vault'}
                </span>
              </div>
            </div>

            {/* Telegram Profile Info Rows */}
            <div style={{ padding: '0 8px 10px', display: 'flex', flexDirection: 'column', gap: 2 }}>
              <button
                type="button"
                onClick={() => {
                  onOpenPortfolio?.();
                  if (isMobile) onClose();
                }}
                onMouseEnter={() => setHoveredNavId('__info_bal__')}
                onMouseLeave={() => setHoveredNavId((p) => (p === '__info_bal__' ? null : p))}
                style={{
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 18,
                  padding: '10px 14px',
                  borderRadius: 12,
                  border: 'none',
                  background: hoveredNavId === '__info_bal__' ? theme.sidebarHoverBg : 'transparent',
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
              >
                <span style={{ color: theme.textMuted, display: 'inline-flex', flexShrink: 0 }}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21 12V7H5a2 2 0 0 1 0-4h14v4" />
                    <path d="M3 5v14a2 2 0 0 0 2 2h16v-5" />
                    <path d="M18 12a2 2 0 0 0 0 4h4v-4Z" />
                  </svg>
                </span>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
                  <span style={{ fontSize: 14.5, fontWeight: 550, color: theme.textPrimary }}>
                    {totalBalanceLoading && !totalBalanceLabel
                      ? 'Loading balance…'
                      : totalBalanceLabel || '$0.00'}
                  </span>
                  <span style={{ fontSize: 12.5, color: theme.textMuted }}>
                    Vault Balance · View Portfolio
                  </span>
                </div>
              </button>

              {formattedHandle && (
                <button
                  type="button"
                  onClick={() => handleCopyText('handle', formattedHandle)}
                  onMouseEnter={() => setHoveredNavId('__info_handle__')}
                  onMouseLeave={() => setHoveredNavId((p) => (p === '__info_handle__' ? null : p))}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 18,
                    padding: '10px 14px',
                    borderRadius: 12,
                    border: 'none',
                    background: hoveredNavId === '__info_handle__' ? theme.sidebarHoverBg : 'transparent',
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <span style={{ color: theme.textMuted, display: 'inline-flex', flexShrink: 0 }}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="4" />
                      <path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8" />
                    </svg>
                  </span>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
                    <span
                      style={{
                        fontSize: 14.5,
                        fontWeight: 520,
                        color: theme.textPrimary,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {formattedHandle}
                    </span>
                    <span style={{ fontSize: 12.5, color: copiedField === 'handle' ? theme.tgAccent : theme.textMuted }}>
                      {copiedField === 'handle' ? 'Copied to clipboard' : 'Username'}
                    </span>
                  </div>
                </button>
              )}

              {userEmail && (
                <button
                  type="button"
                  onClick={() => handleCopyText('email', userEmail)}
                  onMouseEnter={() => setHoveredNavId('__info_email__')}
                  onMouseLeave={() => setHoveredNavId((p) => (p === '__info_email__' ? null : p))}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 18,
                    padding: '10px 14px',
                    borderRadius: 12,
                    border: 'none',
                    background: hoveredNavId === '__info_email__' ? theme.sidebarHoverBg : 'transparent',
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <span style={{ color: theme.textMuted, display: 'inline-flex', flexShrink: 0 }}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="2" y="4" width="20" height="16" rx="2" />
                      <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
                    </svg>
                  </span>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
                    <span
                      style={{
                        fontSize: 14,
                        fontWeight: 500,
                        color: theme.textPrimary,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {userEmail}
                    </span>
                    <span style={{ fontSize: 12.5, color: copiedField === 'email' ? theme.tgAccent : theme.textMuted }}>
                      {copiedField === 'email' ? 'Copied to clipboard' : 'Email'}
                    </span>
                  </div>
                </button>
              )}
            </div>

            {/* Translucent Section Band */}
            <div style={{ height: 1, margin: '6px 14px', background: theme.isDark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.08)', flexShrink: 0 }} />

            {/* Telegram Settings Sections List */}
            <nav
              aria-label="Settings sections"
              style={{ padding: '8px', display: 'flex', flexDirection: 'column', gap: 2 }}
            >
              {settingsItems.map((item) => {
                const isSelected = isSettingsDetailOpen && activeSettingsTab === item.id;
                const isHovered = hoveredNavId === `set_${item.id}`;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      onOpenSettings(item.id);
                      if (isMobile) onClose();
                    }}
                    onMouseEnter={() => setHoveredNavId(`set_${item.id}`)}
                    onMouseLeave={() => setHoveredNavId((p) => (p === `set_${item.id}` ? null : p))}
                    style={{
                      width: '100%',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 18,
                      padding: '10px 14px',
                      borderRadius: 12,
                      border: 'none',
                      background: isSelected
                        ? theme.tgActiveBg
                        : isHovered
                          ? theme.sidebarHoverBg
                          : 'transparent',
                      color: isSelected ? theme.tgActiveText : theme.textPrimary,
                      cursor: 'pointer',
                      textAlign: 'left',
                      transition: 'background-color 0.14s ease',
                    }}
                  >
                    <span
                      style={{
                        color: isSelected ? theme.tgActiveText : theme.textMuted,
                        display: 'inline-flex',
                        flexShrink: 0,
                      }}
                    >
                      {renderSettingsIcon(item.id)}
                    </span>
                    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                      <span style={{ fontSize: 14.5, fontWeight: 560 }}>
                        {item.title}
                      </span>
                      <span
                        style={{
                          fontSize: 12.5,
                          color: isSelected
                            ? theme.tgActiveSubtext
                            : item.badge
                              ? theme.accent
                              : theme.textMuted,
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {item.subtitle}
                      </span>
                    </div>
                    {item.badge && !isSelected && (
                      <span
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: '50%',
                          background: theme.accent,
                          flexShrink: 0,
                        }}
                      />
                    )}
                  </button>
                );
              })}
            </nav>

            {/* Translucent Section Band */}
            <div style={{ height: 1, margin: '6px 14px', background: theme.isDark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.08)', flexShrink: 0 }} />

            {/* Sign Out (Appearance & UI toggles live exclusively inside ≡ → More) */}
            <div style={{ padding: '8px 8px 18px', display: 'flex', flexDirection: 'column', gap: 2 }}>
              {onLogout && (
                <button
                  type="button"
                  onClick={() => {
                    onLogout();
                    if (isMobile) onClose();
                  }}
                  onMouseEnter={() => setHoveredNavId('__set_logout__')}
                  onMouseLeave={() => setHoveredNavId((p) => (p === '__set_logout__' ? null : p))}
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 18,
                    padding: '11px 14px',
                    borderRadius: 12,
                    border: 'none',
                    background: hoveredNavId === '__set_logout__' ? theme.sidebarHoverBg : 'transparent',
                    color: '#e11d48',
                    cursor: 'pointer',
                    textAlign: 'left',
                    fontSize: 14.5,
                    fontWeight: 540,
                  }}
                >
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                    <polyline points="16 17 21 12 16 7" />
                    <line x1="21" y1="12" x2="9" y2="12" />
                  </svg>
                  <span>Sign Out</span>
                </button>
              )}
            </div>
          </div>
        </div>
      ) : (
        /* ==============================================================
           TELEGRAM-STYLE CHAT LIST PANEL (≡ + Search + Rich Chat Rows + FAB)
           ============================================================== */
        <div
          style={{
            position: 'relative',
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
            background: isMobile ? (theme.isDark ? '#111114' : '#ffffff') : theme.tgGlassBg,
            backdropFilter: isMobile ? undefined : 'blur(24px) saturate(165%)',
            WebkitBackdropFilter: isMobile ? undefined : 'blur(24px) saturate(165%)',
            border: isMobile ? 'none' : `1px solid ${theme.tgGlassBorder}`,
            borderRadius: isMobile ? 0 : 22,
            boxShadow: isMobile ? 'none' : theme.tgGlassShadow,
            paddingTop: isMobile ? 'env(safe-area-inset-top, 0px)' : 0,
            paddingBottom: isMobile ? 'env(safe-area-inset-bottom, 0px)' : 0,
            boxSizing: 'border-box',
            transition: 'background-color 0.2s ease, border-color 0.2s ease, color 0.2s ease',
          }}
        >
          {/* Top Bar: Animated Hamburger (≡) ↔ Back Arrow (←) + Inline Telegram Search Pill */}
          <div
            style={{
              height: 56,
              padding: '8px 12px',
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              flexShrink: 0,
              boxSizing: 'border-box',
            }}
          >
            <button
              ref={menuBtnRef}
              type="button"
              onClick={() => {
                if (isInlineSearchOpen) {
                  inlineSearch?.onClose();
                  searchInputRef.current?.blur();
                } else {
                  setHamburgerOpen((v) => !v);
                }
              }}
              aria-expanded={!isInlineSearchOpen ? hamburgerOpen : undefined}
              aria-label={isInlineSearchOpen ? 'Exit search' : 'Open menu'}
              onMouseEnter={() => setHoveredNavId('__hamburger__')}
              onMouseLeave={() => setHoveredNavId((p) => (p === '__hamburger__' ? null : p))}
              style={{
                position: 'relative',
                width: 40,
                height: 40,
                borderRadius: '50%',
                border: 'none',
                background:
                  hamburgerOpen || hoveredNavId === '__hamburger__'
                    ? theme.sidebarHoverBg
                    : 'transparent',
                color: isInlineSearchOpen ? theme.textPrimary : theme.textSecondary,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                flexShrink: 0,
                transition: 'background-color 0.16s ease, color 0.18s ease',
              }}
            >
              {/* Stacked ≡ and ← icons with Telegram's signature 180° rotational morph */}
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  opacity: isInlineSearchOpen ? 0 : 1,
                  transform: isInlineSearchOpen ? 'rotate(180deg) scale(0.55)' : 'rotate(0deg) scale(1)',
                  transition: 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease',
                }}
              >
                <line x1="4" y1="6.5" x2="20" y2="6.5" />
                <line x1="4" y1="12" x2="20" y2="12" />
                <line x1="4" y1="17.5" x2="20" y2="17.5" />
              </svg>
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  opacity: isInlineSearchOpen ? 1 : 0,
                  transform: isInlineSearchOpen ? 'rotate(0deg) scale(1)' : 'rotate(-180deg) scale(0.55)',
                  transition: 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease',
                }}
              >
                <line x1="19" y1="12" x2="5" y2="12" />
                <polyline points="12 19 5 12 12 5" />
              </svg>
            </button>

            {/* Single Unified Inline Search Input Pill (Telegram-style in-sidebar morph) */}
            {(inlineSearch || onOpenSearch) && (
              <div
                role="search"
                aria-label="Search chats and transactions"
                onClick={() => {
                  if (inlineSearch) {
                    if (!inlineSearch.isOpen) inlineSearch.onOpen();
                    searchInputRef.current?.focus();
                  } else if (onOpenSearch) {
                    if (isMobile) onClose();
                    onOpenSearch();
                  }
                }}
                onMouseEnter={() => setHoveredNavId('__search_pill__')}
                onMouseLeave={() => setHoveredNavId((p) => (p === '__search_pill__' ? null : p))}
                style={{
                  flex: 1,
                  minWidth: 0,
                  height: 38,
                  borderRadius: 999,
                  background: isInlineSearchOpen
                    ? theme.isDark
                      ? 'rgba(255, 255, 255, 0.08)'
                      : 'rgba(255, 255, 255, 0.80)'
                    : hoveredNavId === '__search_pill__'
                      ? theme.isDark
                        ? 'rgba(255, 255, 255, 0.11)'
                        : 'rgba(15, 23, 42, 0.075)'
                      : theme.tgGlassPillBg,
                  border: `1.5px solid ${
                    isInlineSearchOpen
                      ? theme.tgSearchFocusBorder
                      : hoveredNavId === '__search_pill__'
                        ? theme.isDark
                          ? 'rgba(255, 255, 255, 0.16)'
                          : 'rgba(15, 23, 42, 0.12)'
                        : 'transparent'
                  }`,
                  boxShadow: isInlineSearchOpen
                    ? theme.isDark
                      ? '0 0 0 3px var(--hig-tint-soft)'
                      : '0 0 0 3px var(--hig-tint-soft)'
                    : 'none',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '0 10px 0 13px',
                  boxSizing: 'border-box',
                  cursor: 'text',
                  transition:
                    'background-color 200ms ease, border-color 200ms ease, box-shadow 200ms ease',
                }}
              >
                <svg
                  width="15.5"
                  height="15.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke={
                    isInlineSearchOpen
                      ? theme.tgSearchFocusBorder
                      : hoveredNavId === '__search_pill__'
                        ? theme.textPrimary
                        : theme.textMuted
                  }
                  strokeWidth="2.1"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  style={{ flexShrink: 0, transition: 'stroke 180ms ease' }}
                >
                  <circle cx="11" cy="11" r="7.5" />
                  <line x1="20.5" y1="20.5" x2="16.4" y2="16.4" />
                </svg>

                <input
                  ref={searchInputRef}
                  type="text"
                  value={inlineSearch?.query ?? ''}
                  onFocus={() => {
                    if (inlineSearch && !inlineSearch.isOpen) {
                      inlineSearch.onOpen();
                    }
                  }}
                  onChange={(e) => {
                    if (inlineSearch) {
                      if (!inlineSearch.isOpen) inlineSearch.onOpen();
                      inlineSearch.onQueryChange(e.target.value);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (!inlineSearch) return;
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      inlineSearch.onClose();
                      searchInputRef.current?.blur();
                    } else if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      inlineSearch.onStepResult(1);
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      inlineSearch.onStepResult(-1);
                    } else if (e.key === 'Enter') {
                      e.preventDefault();
                      if (inlineSearch.query.trim()) {
                        recordRecentSearch(inlineSearch.query);
                      }
                      if (inlineSearch.results.length > 0) {
                        const targetIdx = inlineSearch.activeIndex >= 0 ? inlineSearch.activeIndex : 0;
                        inlineSearch.onSelectResult(targetIdx);
                        if (isMobile) onClose();
                      } else if (matchedSearchConversations.length > 0 && inlineSearch.query.trim()) {
                        onSelect(matchedSearchConversations[0].id);
                        inlineSearch.onClose();
                        if (isMobile) onClose();
                      }
                    }
                  }}
                  placeholder="Search"
                  aria-label="Search chats, messages and transactions"
                  style={{
                    flex: 1,
                    minWidth: 0,
                    border: 'none',
                    outline: 'none',
                    background: 'transparent',
                    color: theme.textPrimary,
                    fontSize: 14,
                    fontWeight: 460,
                    padding: 0,
                  }}
                />

                {isInlineSearchOpen && inlineSearch?.isSearchingServer ? (
                  <span
                    aria-label="Searching"
                    style={{
                      width: 14,
                      height: 14,
                      borderRadius: '50%',
                      border: `2px solid ${theme.tgHeaderBorder}`,
                      borderTopColor: theme.tgAccent,
                      animation: 'iwSidebarSearchSpin 680ms linear infinite',
                      flexShrink: 0,
                    }}
                  />
                ) : isInlineSearchOpen && (inlineSearch?.query || '').length > 0 ? (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={(e) => {
                      e.stopPropagation();
                      inlineSearch?.onQueryChange('');
                      searchInputRef.current?.focus();
                    }}
                    style={{
                      width: 20,
                      height: 20,
                      borderRadius: '50%',
                      border: 'none',
                      background: theme.isDark
                        ? 'rgba(255, 255, 255, 0.14)'
                        : 'rgba(15, 23, 42, 0.10)',
                      color: theme.textSecondary,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                      padding: 0,
                      flexShrink: 0,
                    }}
                  >
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round">
                      <line x1="18" y1="6" x2="6" y2="18" />
                      <line x1="6" y1="6" x2="18" y2="18" />
                    </svg>
                  </button>
                ) : !isInlineSearchOpen ? (
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 560,
                      color: theme.textMuted,
                      opacity: 0.85,
                      flexShrink: 0,
                      pointerEvents: 'none',
                    }}
                  >
                    ⌘K
                  </span>
                ) : null}
              </div>
            )}

            {/* Apple HIG Collapse Chat List Button (slides sidebar closed smoothly) */}
            {!isInlineSearchOpen && (
              <button
                type="button"
                onClick={() => {
                  setHamburgerOpen(false);
                  onClose();
                }}
                title={isMobile ? 'Return to chat' : 'Collapse chat list (⌘\\)'}
                aria-label={isMobile ? 'Return to chat' : 'Collapse chat list'}
                onMouseEnter={() => setHoveredNavId('__collapse_sidebar__')}
                onMouseLeave={() =>
                  setHoveredNavId((p) => (p === '__collapse_sidebar__' ? null : p))
                }
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: '50%',
                  border: 'none',
                  background:
                    hoveredNavId === '__collapse_sidebar__'
                      ? theme.sidebarHoverBg
                      : 'transparent',
                  color:
                    hoveredNavId === '__collapse_sidebar__'
                      ? theme.textPrimary
                      : theme.textSecondary,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  flexShrink: 0,
                  transition: 'background-color 0.16s ease, color 0.16s ease',
                }}
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.95"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="3" y="4" width="18" height="16" rx="3" />
                  <line x1="9" y1="4" x2="9" y2="20" />
                  <polyline points="15 9.5 12.5 12 15 14.5" />
                </svg>
              </button>
            )}
          </div>

          <style>{`
            @keyframes iwSidebarSearchSpin {
              from { transform: rotate(0deg); }
              to { transform: rotate(360deg); }
            }
            .iw-search-tabs-scroll::-webkit-scrollbar {
              display: none;
            }
          `}</style>

          {/* Animated Stacked Sidebar Body: Chat List ↔ Inline Search View */}
          <div
            style={{
              position: 'relative',
              flex: 1,
              minHeight: 0,
              overflow: 'hidden',
            }}
          >
          {/* Layer 1: Scrollable Conversation List */}
          <div
            className="luma-center-scroll"
            aria-hidden={isInlineSearchOpen}
            style={{
              position: 'absolute',
              inset: 0,
              overflowY: 'auto',
              overflowX: 'hidden',
              padding: '2px 8px 84px',
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
              opacity: isInlineSearchOpen ? 0 : 1,
              transform: isInlineSearchOpen
                ? 'translate3d(0, 10px, 0) scale(0.975)'
                : 'translate3d(0, 0, 0) scale(1)',
              pointerEvents: isInlineSearchOpen ? 'none' : 'auto',
              transition: 'opacity 190ms ease, transform 240ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
          >
            {visibleConversations.length === 0 ? (
              <div
                style={{
                  padding: '28px 18px',
                  textAlign: 'center',
                  fontSize: 13.5,
                  color: theme.textMuted,
                  lineHeight: 1.5,
                }}
              >
                Your conversations will appear here. Start a chat or tap the compose button below.
              </div>
            ) : (
              visibleConversations.map((conv) => {
                const isActive = !isMobile && conv.id === activeConversationId && !isSettingsDetailOpen;
                const isHovered = hoveredId === conv.id;
                const isEditing = editingId === conv.id;
                const isConfirmingDelete = confirmDeleteId === conv.id;
                const isMobileActionsOpen = isMobile && mobileMenuId === conv.id;
                const showActions =
                  !isEditing && !isConfirmingDelete && (isMobile ? isMobileActionsOpen : isHovered);
                const rowTime = formatTelegramRowTime(conv.updatedAtMs);
                const previewText = cleanPreviewSnippet(conv.lastMessagePreview) || 'No messages yet';

                return (
                  <div
                    key={conv.id}
                    onMouseEnter={() => setHoveredId(conv.id)}
                    onMouseLeave={() => {
                      setHoveredId((prev) => (prev === conv.id ? null : prev));
                      if (confirmDeleteId === conv.id) setConfirmDeleteId(null);
                    }}
                    onClick={() => {
                      if (isEditing || isConfirmingDelete) return;
                      onSelect(conv.id);
                      if (isMobile) onClose();
                    }}
                    style={{
                      position: 'relative',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      minHeight: 56,
                      padding: '9px 12px',
                      borderRadius: 11,
                      background: isActive
                        ? theme.tgActiveBg
                        : isHovered
                          ? theme.sidebarHoverBg
                          : 'transparent',
                      cursor: isEditing || isConfirmingDelete ? 'default' : 'pointer',
                      transition: 'background-color 0.13s ease',
                      boxSizing: 'border-box',
                    }}
                  >
                    {/* 2-Line Stack (Title + Time / Preview + Pin or Hover Actions) */}
                    {isEditing ? (
                      <div
                        style={{ flex: 1, minWidth: 0 }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          ref={editInputRef}
                          type="text"
                          value={editingTitle}
                          onChange={(e) => setEditingTitle(e.target.value)}
                          onBlur={commitRename}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              commitRename();
                            } else if (e.key === 'Escape') {
                              e.preventDefault();
                              cancelRename();
                            }
                          }}
                          maxLength={60}
                          aria-label="Rename conversation"
                          style={{
                            width: '100%',
                            padding: '6px 9px',
                            borderRadius: 8,
                            background: theme.composerBg,
                            border: `1.5px solid ${theme.tgAccent}`,
                            color: theme.textPrimary,
                            fontSize: 14,
                            outline: 'none',
                            boxSizing: 'border-box',
                          }}
                        />
                      </div>
                    ) : isConfirmingDelete ? (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        style={{
                          flex: 1,
                          minWidth: 0,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                        }}
                      >
                        <span
                          style={{
                            color: isActive ? theme.tgActiveText : '#e11d48',
                            fontSize: 13.5,
                            fontWeight: 620,
                          }}
                        >
                          Delete chat?
                        </span>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmDeleteId(null);
                              onDelete(conv.id);
                            }}
                            style={{
                              padding: '5px 10px',
                              borderRadius: 8,
                              background: '#e11d48',
                              border: 'none',
                              color: '#ffffff',
                              fontSize: 12,
                              fontWeight: 620,
                              cursor: 'pointer',
                            }}
                          >
                            Delete
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmDeleteId(null);
                            }}
                            style={{
                              padding: '5px 9px',
                              borderRadius: 8,
                              background: isActive
                                ? theme.isDark
                                  ? 'rgba(255, 255, 255, 0.14)'
                                  : 'rgba(110, 30, 8, 0.08)'
                                : theme.sidebarHoverBg,
                              border: 'none',
                              color: isActive ? theme.tgActiveText : theme.textSecondary,
                              fontSize: 12,
                              cursor: 'pointer',
                            }}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div
                        style={{
                          flex: 1,
                          minWidth: 0,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 4,
                        }}
                      >
                        {/* Top line: Title + Timestamp */}
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'baseline',
                            justifyContent: 'space-between',
                            gap: 8,
                            minWidth: 0,
                          }}
                        >
                          <span
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              startRename(conv);
                            }}
                            title={conv.title}
                            style={{
                              flex: 1,
                              minWidth: 0,
                              fontSize: 14.5,
                              fontWeight: 620,
                              letterSpacing: '-0.01em',
                              color: isActive ? theme.tgActiveText : theme.textPrimary,
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {conv.title}
                          </span>
                          {rowTime && (
                            <span
                              style={{
                                fontSize: 11.5,
                                fontWeight: 450,
                                color: isActive ? theme.tgActiveSubtext : theme.textMuted,
                                flexShrink: 0,
                                fontVariantNumeric: 'tabular-nums',
                              }}
                            >
                              {rowTime}
                            </span>
                          )}
                        </div>

                        {/* Bottom line: Preview snippet + Pin / Hover Actions */}
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            minWidth: 0,
                            minHeight: 20,
                          }}
                        >
                          <span
                            style={{
                              flex: 1,
                              minWidth: 0,
                              fontSize: 13.5,
                              lineHeight: 1.3,
                              color: isActive ? theme.tgActiveSubtext : theme.textMuted,
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {previewText}
                          </span>

                          {showActions ? (
                            <div
                              onClick={(e) => e.stopPropagation()}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 2,
                                flexShrink: 0,
                              }}
                            >
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setMobileMenuId(null);
                                  onTogglePin(conv.id);
                                }}
                                title={conv.pinned ? 'Unpin' : 'Pin'}
                                aria-label={conv.pinned ? 'Unpin chat' : 'Pin chat'}
                                style={{
                                  width: isMobile ? 28 : 24,
                                  height: isMobile ? 28 : 24,
                                  borderRadius: 7,
                                  border: 'none',
                                  background: isActive
                                    ? theme.isDark
                                      ? 'rgba(255, 255, 255, 0.14)'
                                      : 'rgba(110, 30, 8, 0.08)'
                                    : 'transparent',
                                  color: isActive
                                    ? theme.tgActiveText
                                    : conv.pinned
                                      ? theme.tgAccent
                                      : theme.textMuted,
                                  cursor: 'pointer',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  padding: 0,
                                }}
                              >
                                <svg width="13" height="13" viewBox="0 0 24 24" fill={conv.pinned ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                  <path d="M12 17v5" />
                                  <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setMobileMenuId(null);
                                  startRename(conv);
                                }}
                                title="Rename"
                                aria-label="Rename chat"
                                style={{
                                  width: isMobile ? 28 : 24,
                                  height: isMobile ? 28 : 24,
                                  borderRadius: 7,
                                  border: 'none',
                                  background: isActive
                                    ? theme.isDark
                                      ? 'rgba(255, 255, 255, 0.14)'
                                      : 'rgba(110, 30, 8, 0.08)'
                                    : 'transparent',
                                  color: isActive ? theme.tgActiveText : theme.textMuted,
                                  cursor: 'pointer',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  padding: 0,
                                }}
                              >
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                  <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setMobileMenuId(null);
                                  setConfirmDeleteId(conv.id);
                                }}
                                title="Delete"
                                aria-label="Delete chat"
                                style={{
                                  width: isMobile ? 28 : 24,
                                  height: isMobile ? 28 : 24,
                                  borderRadius: 7,
                                  border: 'none',
                                  background: isActive
                                    ? theme.isDark
                                      ? 'rgba(255, 255, 255, 0.14)'
                                      : 'rgba(110, 30, 8, 0.08)'
                                    : 'transparent',
                                  color: isActive ? theme.tgActiveText : theme.textMuted,
                                  cursor: 'pointer',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  padding: 0,
                                }}
                              >
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                  <polyline points="3 6 5 6 21 6" />
                                  <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                                </svg>
                              </button>
                            </div>
                          ) : (
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                              {conv.pinned && (
                                <svg
                                  width="13"
                                  height="13"
                                  viewBox="0 0 24 24"
                                  fill="currentColor"
                                  style={{
                                    color: isActive ? theme.tgActiveSubtext : theme.textMuted,
                                    opacity: 0.78,
                                  }}
                                  aria-label="Pinned"
                                >
                                  <path d="M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
                                </svg>
                              )}
                              {isMobile && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setMobileMenuId(conv.id);
                                  }}
                                  aria-label="Conversation options"
                                  style={{
                                    width: 26,
                                    height: 26,
                                    borderRadius: 8,
                                    border: 'none',
                                    background: 'transparent',
                                    color: isActive ? theme.tgActiveSubtext : theme.textMuted,
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    cursor: 'pointer',
                                    padding: 0,
                                  }}
                                >
                                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                                    <circle cx="5" cy="12" r="1.8" />
                                    <circle cx="12" cy="12" r="1.8" />
                                    <circle cx="19" cy="12" r="1.8" />
                                  </svg>
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Layer 2: Inline Telegram-Style Search View (Tabs + Translucent Stacked Cards) */}
          {inlineSearch && (() => {
            const searchQuery = inlineSearch.query || '';
            const searchFilter = inlineSearch.filter;
            const hasSearchInput = Boolean(searchQuery.trim()) || searchFilter !== 'all';
            const searchTabs: Array<{ id: ChatSearchFilter; label: string; count: number }> = [
              { id: 'all', label: 'Chats', count: inlineSearch.counts.all },
              { id: 'transactions', label: 'Transactions', count: inlineSearch.counts.transactions },
              { id: 'transfers', label: 'Transfers', count: inlineSearch.counts.transfers },
              { id: 'swaps', label: 'Swaps', count: inlineSearch.counts.swaps },
              { id: 'launches', label: 'Launches', count: inlineSearch.counts.launches },
              { id: 'charts', label: 'Charts', count: inlineSearch.counts.charts },
            ];
            const cardSurfaceStyle: React.CSSProperties = {
              borderRadius: 16,
              background: theme.isDark
                ? 'rgba(255, 255, 255, 0.055)'
                : 'rgba(255, 255, 255, 0.64)',
              border: `1px solid ${
                theme.isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(255, 255, 255, 0.78)'
              }`,
              boxShadow: theme.isDark
                ? '0 2px 12px rgba(0, 0, 0, 0.22)'
                : '0 2px 10px rgba(15, 23, 42, 0.045)',
              padding: 8,
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
            };

            return (
              <div
                aria-hidden={!isInlineSearchOpen}
                style={{
                  position: 'absolute',
                  inset: 0,
                  display: 'flex',
                  flexDirection: 'column',
                  minHeight: 0,
                  opacity: isInlineSearchOpen ? 1 : 0,
                  transform: isInlineSearchOpen
                    ? 'translate3d(0, 0, 0) scale(1)'
                    : 'translate3d(0, -10px, 0) scale(0.975)',
                  pointerEvents: isInlineSearchOpen ? 'auto' : 'none',
                  transition: 'opacity 190ms ease, transform 240ms cubic-bezier(0.22, 1, 0.36, 1)',
                }}
              >
                {/* Horizontal Category Pill Tabs (matches Telegram's Chats / ... strip in iWallet colors) */}
                <div
                  role="tablist"
                  aria-label="Filter search results"
                  className="iw-search-tabs-scroll"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '2px 12px 10px',
                    overflowX: 'auto',
                    scrollbarWidth: 'none',
                    flexShrink: 0,
                  }}
                >
                  {searchTabs.map((tab) => {
                    const active = searchFilter === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => inlineSearch.onFilterChange(tab.id)}
                        style={{
                          flexShrink: 0,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '6px 12px',
                          borderRadius: 999,
                          border: 'none',
                          background: active
                            ? theme.isDark
                              ? 'var(--hig-tint-soft)'
                              : 'var(--hig-tint-soft)'
                            : 'transparent',
                          color: active ? theme.tgAccent : theme.textSecondary,
                          fontSize: 13,
                          fontWeight: active ? 650 : 540,
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                          transition: 'background-color 160ms ease, color 160ms ease',
                        }}
                      >
                        <span>{tab.label}</span>
                        {tab.id !== 'all' && tab.count > 0 && (
                          <span
                            style={{
                              fontSize: 10.5,
                              fontWeight: 680,
                              opacity: active ? 0.95 : 0.7,
                              fontVariantNumeric: 'tabular-nums',
                            }}
                          >
                            {tab.count}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                {/* Scrollable Translucent Cards Stack */}
                <div
                  className="luma-center-scroll"
                  style={{
                    flex: 1,
                    minHeight: 0,
                    overflowY: 'auto',
                    overflowX: 'hidden',
                    padding: '0 10px 20px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  {inlineSearch.viewingHistoricalWindow && inlineSearch.onReturnToLatest && (
                    <div
                      style={{
                        ...cardSurfaceStyle,
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '8px 12px',
                      }}
                    >
                      <span style={{ fontSize: 12, fontWeight: 560, color: theme.textSecondary }}>
                        Viewing older archive
                      </span>
                      <button
                        type="button"
                        onClick={inlineSearch.onReturnToLatest}
                        style={{
                          padding: '4px 10px',
                          borderRadius: 999,
                          border: 'none',
                          background: theme.tgAccent,
                          color: '#ffffff',
                          fontSize: 11.5,
                          fontWeight: 620,
                          cursor: 'pointer',
                        }}
                      >
                        Latest
                      </button>
                    </div>
                  )}

                  {!hasSearchInput ? (
                    <>
                      {/* Card 1: Quick Chats */}
                      {visibleConversations.length > 0 && (
                        <div style={cardSurfaceStyle}>
                          <div
                            style={{
                              padding: '4px 8px 6px',
                              fontSize: 12,
                              fontWeight: 620,
                              color: theme.textMuted,
                            }}
                          >
                            Quick Jump
                          </div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, padding: '0 4px 4px' }}>
                            {visibleConversations.slice(0, 4).map((conv) => (
                              <button
                                key={conv.id}
                                type="button"
                                onClick={() => {
                                  onSelect(conv.id);
                                  inlineSearch.onClose();
                                  if (isMobile) onClose();
                                }}
                                onMouseEnter={() => setHoveredNavId(`__sq_${conv.id}`)}
                                onMouseLeave={() =>
                                  setHoveredNavId((p) => (p === `__sq_${conv.id}` ? null : p))
                                }
                                style={{
                                  maxWidth: '100%',
                                  padding: '6px 11px',
                                  borderRadius: 999,
                                  border: `1px solid ${theme.tgHeaderBorder}`,
                                  background:
                                    hoveredNavId === `__sq_${conv.id}`
                                      ? theme.sidebarHoverBg
                                      : theme.isDark
                                        ? 'rgba(255, 255, 255, 0.04)'
                                        : 'rgba(15, 23, 42, 0.035)',
                                  color: theme.textPrimary,
                                  fontSize: 12.5,
                                  fontWeight: 540,
                                  cursor: 'pointer',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                  transition: 'background-color 140ms ease',
                                }}
                              >
                                {conv.title}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Card 2: Recent (with × clear button matching Telegram video) */}
                      <div style={cardSurfaceStyle}>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            padding: '4px 8px 6px',
                          }}
                        >
                          <span style={{ fontSize: 13, fontWeight: 620, color: theme.textMuted }}>
                            Recent
                          </span>
                          {recentSearches.length > 0 && (
                            <button
                              type="button"
                              onClick={clearRecentSearches}
                              aria-label="Clear recent searches"
                              style={{
                                width: 26,
                                height: 26,
                                borderRadius: '50%',
                                border: 'none',
                                background: 'transparent',
                                color: theme.textMuted,
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                cursor: 'pointer',
                                padding: 0,
                              }}
                            >
                              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round">
                                <line x1="18" y1="6" x2="6" y2="18" />
                                <line x1="6" y1="6" x2="18" y2="18" />
                              </svg>
                            </button>
                          )}
                        </div>

                        {recentSearches.length > 0 ? (
                          recentSearches.map((term) => (
                            <button
                              key={term}
                              type="button"
                              onClick={() => {
                                inlineSearch.onQueryChange(term);
                                searchInputRef.current?.focus();
                              }}
                              onMouseEnter={() => setHoveredNavId(`__sr_${term}`)}
                              onMouseLeave={() =>
                                setHoveredNavId((p) => (p === `__sr_${term}` ? null : p))
                              }
                              style={{
                                width: '100%',
                                display: 'flex',
                                alignItems: 'center',
                                gap: 10,
                                padding: '8px 10px',
                                borderRadius: 11,
                                border: 'none',
                                background:
                                  hoveredNavId === `__sr_${term}`
                                    ? theme.sidebarHoverBg
                                    : 'transparent',
                                color: theme.textPrimary,
                                fontSize: 13.5,
                                fontWeight: 500,
                                textAlign: 'left',
                                cursor: 'pointer',
                              }}
                            >
                              <svg
                                width="15"
                                height="15"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.9"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                style={{ color: theme.textMuted, flexShrink: 0 }}
                              >
                                <circle cx="12" cy="12" r="9" />
                                <polyline points="12 7 12 12 15 14" />
                              </svg>
                              <span
                                style={{
                                  flex: 1,
                                  minWidth: 0,
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {term}
                              </span>
                            </button>
                          ))
                        ) : visibleConversations.length > 0 ? (
                          visibleConversations.slice(0, 6).map((conv) => (
                            <button
                              key={conv.id}
                              type="button"
                              onClick={() => {
                                onSelect(conv.id);
                                inlineSearch.onClose();
                                if (isMobile) onClose();
                              }}
                              onMouseEnter={() => setHoveredNavId(`__srec_${conv.id}`)}
                              onMouseLeave={() =>
                                setHoveredNavId((p) => (p === `__srec_${conv.id}` ? null : p))
                              }
                              style={{
                                width: '100%',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 2,
                                padding: '8px 10px',
                                borderRadius: 11,
                                border: 'none',
                                background:
                                  hoveredNavId === `__srec_${conv.id}`
                                    ? theme.sidebarHoverBg
                                    : 'transparent',
                                textAlign: 'left',
                                cursor: 'pointer',
                              }}
                            >
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'baseline',
                                  justifyContent: 'space-between',
                                  gap: 8,
                                }}
                              >
                                <span
                                  style={{
                                    fontSize: 13.5,
                                    fontWeight: 600,
                                    color: theme.textPrimary,
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {conv.title}
                                </span>
                                <span style={{ fontSize: 11, color: theme.textMuted, flexShrink: 0 }}>
                                  {formatTelegramRowTime(conv.updatedAtMs)}
                                </span>
                              </div>
                              <span
                                style={{
                                  fontSize: 12.5,
                                  color: theme.textMuted,
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {cleanPreviewSnippet(conv.lastMessagePreview) || 'No messages yet'}
                              </span>
                            </button>
                          ))
                        ) : (
                          <div
                            style={{
                              padding: '12px 10px',
                              fontSize: 12.5,
                              color: theme.textMuted,
                              lineHeight: 1.45,
                            }}
                          >
                            Type to search chats, messages, transactions, swaps, or digests.
                          </div>
                        )}
                      </div>
                    </>
                  ) : (
                    <>
                      {/* Matching Chats Card (when browsing All with a query) */}
                      {searchFilter === 'all' &&
                        searchQuery.trim() &&
                        matchedSearchConversations.length > 0 && (
                          <div style={cardSurfaceStyle}>
                            <div
                              style={{
                                padding: '4px 8px 6px',
                                fontSize: 12,
                                fontWeight: 620,
                                color: theme.textMuted,
                              }}
                            >
                              Chats ({matchedSearchConversations.length})
                            </div>
                            {matchedSearchConversations.slice(0, 6).map((conv) => (
                              <button
                                key={conv.id}
                                type="button"
                                onClick={() => {
                                  recordRecentSearch(searchQuery);
                                  onSelect(conv.id);
                                  inlineSearch.onClose();
                                  if (isMobile) onClose();
                                }}
                                onMouseEnter={() => setHoveredNavId(`__sc_${conv.id}`)}
                                onMouseLeave={() =>
                                  setHoveredNavId((p) => (p === `__sc_${conv.id}` ? null : p))
                                }
                                style={{
                                  width: '100%',
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 2,
                                  padding: '8px 10px',
                                  borderRadius: 11,
                                  border: 'none',
                                  background:
                                    hoveredNavId === `__sc_${conv.id}`
                                      ? theme.sidebarHoverBg
                                      : 'transparent',
                                  textAlign: 'left',
                                  cursor: 'pointer',
                                }}
                              >
                                <div
                                  style={{
                                    display: 'flex',
                                    alignItems: 'baseline',
                                    justifyContent: 'space-between',
                                    gap: 8,
                                  }}
                                >
                                  <span
                                    style={{
                                      fontSize: 13.5,
                                      fontWeight: 610,
                                      color: theme.textPrimary,
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                      whiteSpace: 'nowrap',
                                    }}
                                  >
                                    {renderHighlightedText(conv.title, searchQuery, theme.isDark)}
                                  </span>
                                  <span style={{ fontSize: 11, color: theme.textMuted, flexShrink: 0 }}>
                                    {formatTelegramRowTime(conv.updatedAtMs)}
                                  </span>
                                </div>
                                <span
                                  style={{
                                    fontSize: 12.5,
                                    color: theme.textMuted,
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {renderHighlightedText(
                                    cleanPreviewSnippet(conv.lastMessagePreview) || 'Open conversation',
                                    searchQuery,
                                    theme.isDark
                                  )}
                                </span>
                              </button>
                            ))}
                          </div>
                        )}

                      {/* Messages & Transactions Results Card */}
                      {inlineSearch.results.length > 0 && (
                        <div style={cardSurfaceStyle}>
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              padding: '4px 8px 6px',
                              gap: 8,
                            }}
                          >
                            <span style={{ fontSize: 12, fontWeight: 620, color: theme.textMuted }}>
                              {searchFilter === 'all'
                                ? `Messages (${inlineSearch.results.length})`
                                : `${searchTabs.find((t) => t.id === searchFilter)?.label || 'Matches'} (${inlineSearch.results.length})`}
                            </span>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                              {inlineSearch.activeIndex >= 0 && (
                                <span
                                  style={{
                                    fontSize: 11,
                                    color: theme.textMuted,
                                    marginRight: 3,
                                    fontVariantNumeric: 'tabular-nums',
                                  }}
                                >
                                  {inlineSearch.activeIndex + 1}/{inlineSearch.results.length}
                                </span>
                              )}
                              <button
                                type="button"
                                aria-label="Previous match"
                                onClick={() => inlineSearch.onStepResult(-1)}
                                style={{
                                  width: 24,
                                  height: 24,
                                  borderRadius: 7,
                                  border: `1px solid ${theme.tgHeaderBorder}`,
                                  background: 'transparent',
                                  color: theme.textSecondary,
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  cursor: 'pointer',
                                  padding: 0,
                                }}
                              >
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                                  <polyline points="18 15 12 9 6 15" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                aria-label="Next match"
                                onClick={() => inlineSearch.onStepResult(1)}
                                style={{
                                  width: 24,
                                  height: 24,
                                  borderRadius: 7,
                                  border: `1px solid ${theme.tgHeaderBorder}`,
                                  background: 'transparent',
                                  color: theme.textSecondary,
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  cursor: 'pointer',
                                  padding: 0,
                                }}
                              >
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                                  <polyline points="6 9 12 15 18 9" />
                                </svg>
                              </button>
                            </div>
                          </div>

                          {inlineSearch.results.map((hit, idx) => {
                            const isActiveHit = idx === inlineSearch.activeIndex;
                            const isHoveredHit = hoveredNavId === `__shit_${idx}`;
                            const receiptPalette = hit.receiptSummary
                              ? searchReceiptToneStyle(hit.receiptSummary.tone, theme.isDark)
                              : null;

                            return (
                              <button
                                key={`${hit.turnKey}_${idx}`}
                                type="button"
                                onClick={() => {
                                  if (searchQuery.trim()) recordRecentSearch(searchQuery);
                                  inlineSearch.onSelectResult(idx);
                                  if (isMobile) onClose();
                                }}
                                onMouseEnter={() => {
                                  setHoveredNavId(`__shit_${idx}`);
                                  inlineSearch.onPrefetchResult?.(idx);
                                }}
                                onMouseLeave={() =>
                                  setHoveredNavId((p) => (p === `__shit_${idx}` ? null : p))
                                }
                                style={{
                                  width: '100%',
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 4,
                                  padding: '8px 10px',
                                  borderRadius: 11,
                                  border: isActiveHit
                                    ? `1px solid ${theme.accentBorder}`
                                    : '1px solid transparent',
                                  background: isActiveHit
                                    ? theme.accentSoftBg
                                    : isHoveredHit
                                      ? theme.sidebarHoverBg
                                      : 'transparent',
                                  textAlign: 'left',
                                  cursor: 'pointer',
                                  transition: 'background-color 140ms ease, border-color 140ms ease',
                                }}
                              >
                                <div
                                  style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: 6,
                                  }}
                                >
                                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                                    {hit.receiptSummary && receiptPalette ? (
                                      <span
                                        style={{
                                          fontSize: 9.5,
                                          fontWeight: 740,
                                          letterSpacing: '0.04em',
                                          padding: '1.5px 6px',
                                          borderRadius: 5,
                                          background: receiptPalette.bg,
                                          color: receiptPalette.color,
                                          flexShrink: 0,
                                        }}
                                      >
                                        {hit.receiptSummary.badge}
                                      </span>
                                    ) : (
                                      <span
                                        style={{
                                          fontSize: 11.5,
                                          fontWeight: 620,
                                          color:
                                            hit.role === 'user'
                                              ? theme.textPrimary
                                              : theme.tgAccent,
                                        }}
                                      >
                                        {hit.role === 'user' ? 'You' : agentDisplayName || 'iWallet AI'}
                                      </span>
                                    )}
                                    {hit.isHistoricalArchive && (
                                      <span
                                        style={{
                                          fontSize: 9.5,
                                          fontWeight: 620,
                                          color: theme.textMuted,
                                          padding: '1px 5px',
                                          borderRadius: 4,
                                          background: theme.tgGlassPillBg,
                                        }}
                                      >
                                        Archive
                                      </span>
                                    )}
                                  </div>
                                  <span style={{ fontSize: 10.5, color: theme.textMuted, flexShrink: 0 }}>
                                    {hit.dateLabel}
                                  </span>
                                </div>

                                <span
                                  style={{
                                    fontSize: 12.8,
                                    lineHeight: 1.38,
                                    color: theme.textSecondary,
                                    display: '-webkit-box',
                                    WebkitLineClamp: 2,
                                    WebkitBoxOrient: 'vertical',
                                    overflow: 'hidden',
                                  }}
                                >
                                  {renderHighlightedText(
                                    cleanPreviewSnippet(
                                      hit.receiptSummary?.title || hit.snippet
                                    ),
                                    searchQuery,
                                    theme.isDark
                                  )}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {/* Empty State */}
                      {!inlineSearch.isSearchingServer &&
                        inlineSearch.results.length === 0 &&
                        (searchFilter !== 'all' || matchedSearchConversations.length === 0) && (
                          <div
                            style={{
                              ...cardSurfaceStyle,
                              padding: '22px 14px',
                              alignItems: 'center',
                              textAlign: 'center',
                              gap: 6,
                            }}
                          >
                            <span style={{ fontSize: 13.5, fontWeight: 600, color: theme.textPrimary }}>
                              No matches found
                            </span>
                            <span style={{ fontSize: 12, color: theme.textMuted, lineHeight: 1.45 }}>
                              Try another keyword, token symbol, or transaction digest.
                            </span>
                          </div>
                        )}
                    </>
                  )}
                </div>
              </div>
            );
          })()}
          </div>

          {/* Apple HIG Floating Circular Compose ("New Chat") FAB */}
          <button
            type="button"
            className="iw-hig-btn-primary"
            onClick={() => {
              onCreateNew();
              if (isMobile) onClose();
            }}
            title="New chat (⌘⇧O)"
            aria-label="New chat"
            onMouseEnter={() => setHoveredNavId('__fab__')}
            onMouseLeave={() => setHoveredNavId((p) => (p === '__fab__' ? null : p))}
            style={{
              position: 'absolute',
              right: isMobile ? 16 : 14,
              bottom: isMobile ? 'calc(18px + env(safe-area-inset-bottom, 0px))' : 14,
              width: isMobile ? 52 : 46,
              height: isMobile ? 52 : 46,
              borderRadius: '50%',
              padding: 0,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              boxShadow: 'var(--hig-shadow-sheet)',
              opacity: isInlineSearchOpen ? 0 : 1,
              pointerEvents: isInlineSearchOpen ? 'none' : 'auto',
              transform: isInlineSearchOpen
                ? 'scale(0.55)'
                : hoveredNavId === '__fab__'
                  ? 'translateY(-1px) scale(1.04)'
                  : 'scale(1)',
              transition:
                'opacity 180ms ease, transform 200ms cubic-bezier(0.22, 1, 0.36, 1)',
              zIndex: 15,
            }}
          >
            <svg
              width="19"
              height="19"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" />
            </svg>
          </button>
        </div>
      )}

      {/* ==============================================================
         FLOATING LIQUID-GLASS HAMBURGER MENU (≡) + ANIMATED MORE ▸ FLYOUT
         Sibling cards (no shared backdrop-filter ancestor) so BOTH cards
         achieve true live frosted-glass refraction over the chat wallpaper.
         ============================================================== */}
      {hamburgerOpen && panelMode === 'chats' && (
        <div
          ref={menuContainerRef}
          style={{
            position: 'absolute',
            top: isMobile ? 'calc(54px + env(safe-area-inset-top, 0px))' : 54,
            left: 10,
            zIndex: 120,
          }}
        >
          <style>{`
            @keyframes iwMenuPopIn {
              from {
                opacity: 0;
                transform: translate3d(0, -6px, 0) scale(0.94);
              }
              to {
                opacity: 1;
                transform: translate3d(0, 0, 0) scale(1);
              }
            }
          `}</style>

          {/* Primary Menu Card */}
          <div
            role="menu"
            aria-label="Main menu"
            style={{
              width: 244,
              background: theme.tgMenuBg,
              backdropFilter: 'blur(32px) saturate(190%)',
              WebkitBackdropFilter: 'blur(32px) saturate(190%)',
              border: `1px solid ${theme.tgMenuBorder}`,
              borderRadius: 16,
              padding: '6px',
              boxShadow: theme.tgMenuShadow,
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
              boxSizing: 'border-box',
              transformOrigin: 'top left',
              animation: 'iwMenuPopIn 180ms cubic-bezier(0.22, 1, 0.36, 1) both',
            }}
          >
            {/* Account Summary Row -> Portfolio */}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setHamburgerOpen(false);
                onOpenPortfolio?.();
                if (isMobile) onClose();
              }}
              onMouseEnter={() => {
                setHoveredNavId('__m_acct__');
                closeMoreFlyoutNow();
              }}
              onMouseLeave={() => setHoveredNavId((p) => (p === '__m_acct__' ? null : p))}
              style={{
                ...menuItemStyle('__m_acct__'),
                padding: '9px 12px',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
                {userAvatarUrl ? (
                  <img
                    src={userAvatarUrl}
                    alt={displayAccountName}
                    referrerPolicy="no-referrer"
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: '50%',
                      objectFit: 'cover',
                      flexShrink: 0,
                    }}
                  />
                ) : (
                  <span
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: '50%',
                      background: theme.isDark ? 'rgba(244, 152, 128, 0.24)' : '#ffd9cc',
                      color: theme.isDark ? '#ffe0d6' : '#6e1e08',
                      fontSize: 12,
                      fontWeight: 700,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    {accountInitial}
                  </span>
                )}
                <span
                  style={{
                    fontWeight: 620,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {formattedHandle || displayAccountName}
                </span>
              </span>
            </button>

            <div style={{ height: 1, background: theme.tgHeaderBorder, margin: '4px 8px' }} />

            {/* Transaction History (replaces Beneficiary in sidebar menu) */}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setHamburgerOpen(false);
                if (onOpenTransactionHistory) {
                  onOpenTransactionHistory();
                } else if (onOpenBeneficiaries) {
                  onOpenBeneficiaries();
                } else {
                  onOpenSettings('vault');
                }
                if (isMobile) onClose();
              }}
              onMouseEnter={() => {
                setHoveredNavId('__m_history__');
                closeMoreFlyoutNow();
              }}
              onMouseLeave={() => setHoveredNavId((p) => (p === '__m_history__' ? null : p))}
              style={menuItemStyle('__m_history__')}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 14 }}>
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  style={{ color: theme.textMuted }}
                >
                  <circle cx="12" cy="12" r="9" />
                  <polyline points="12 7 12 12 15.5 14" />
                </svg>
                <span>Transaction History</span>
              </span>
            </button>

            {/* Bills & Promises (Scheduled Bills, Debts, To-Get Lists & Payroll) */}
            {onOpenBills && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setHamburgerOpen(false);
                  onOpenBills();
                  if (isMobile) onClose();
                }}
                onMouseEnter={() => {
                  setHoveredNavId('__m_bills__');
                  closeMoreFlyoutNow();
                }}
                onMouseLeave={() => setHoveredNavId((p) => (p === '__m_bills__' ? null : p))}
                style={menuItemStyle('__m_bills__')}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 14 }}>
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    style={{ color: theme.textMuted }}
                  >
                    <rect x="3" y="4" width="18" height="17" rx="3" />
                    <path d="M16 2v4M8 2v4M3 10h18" />
                    <path d="M9 15l2 2 4-4" />
                  </svg>
                  <span>Schedules &amp; Reminders</span>
                </span>
                {billsDueBadgeCount > 0 && (
                  <span
                    aria-label={`${billsDueBadgeCount} scheduled payments or reminders ready`}
                    style={{
                      minWidth: 20,
                      height: 20,
                      padding: '0 6px',
                      borderRadius: 999,
                      background: theme.accent,
                      color: '#ffffff',
                      fontSize: 11,
                      fontWeight: 700,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    {billsDueBadgeCount > 9 ? '9+' : billsDueBadgeCount}
                  </span>
                )}
              </button>
            )}

            {/* Watchers & Wire */}
            {onOpenLiveWireWatchers && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setHamburgerOpen(false);
                  onOpenLiveWireWatchers();
                  if (isMobile) onClose();
                }}
                onMouseEnter={() => {
                  setHoveredNavId('__m_watchers__');
                  closeMoreFlyoutNow();
                }}
                onMouseLeave={() => setHoveredNavId((p) => (p === '__m_watchers__' ? null : p))}
                style={menuItemStyle('__m_watchers__')}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 14 }}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" style={{ color: theme.textMuted }}>
                    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                  <span>Watchers &amp; Wire</span>
                </span>
                <span
                  aria-hidden="true"
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    background: theme.accent,
                    flexShrink: 0,
                  }}
                />
              </button>
            )}

            {/* Graded Bets */}
            {onOpenBets && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setHamburgerOpen(false);
                  onOpenBets();
                  if (isMobile) onClose();
                }}
                onMouseEnter={() => {
                  setHoveredNavId('__m_bets__');
                  closeMoreFlyoutNow();
                }}
                onMouseLeave={() => setHoveredNavId((p) => (p === '__m_bets__' ? null : p))}
                style={menuItemStyle('__m_bets__')}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 14 }}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" style={{ color: theme.textMuted }}>
                    <path d="M3 3v18h18" />
                    <path d="m7 14 4-4 4 4 5-6" />
                  </svg>
                  <span>Graded Bets</span>
                </span>
              </button>
            )}

            {/* Perps Desk */}
            {onOpenPerps && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setHamburgerOpen(false);
                  onOpenPerps();
                  if (isMobile) onClose();
                }}
                onMouseEnter={() => {
                  setHoveredNavId('__m_perps__');
                  closeMoreFlyoutNow();
                }}
                onMouseLeave={() => setHoveredNavId((p) => (p === '__m_perps__' ? null : p))}
                style={menuItemStyle('__m_perps__')}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 14 }}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" style={{ color: theme.textMuted }}>
                    <polyline points="22 7 13.5 15.5 8.5 10.5 2 17" />
                    <polyline points="16 7 22 7 22 13" />
                  </svg>
                  <span>Perps Desk</span>
                </span>
              </button>
            )}

            {/* Settings (slides left column into Settings drawer) */}
            <button
              type="button"
              role="menuitem"
              onClick={enterSettingsDrawer}
              onMouseEnter={() => {
                setHoveredNavId('__m_settings__');
                closeMoreFlyoutNow();
              }}
              onMouseLeave={() => setHoveredNavId((p) => (p === '__m_settings__' ? null : p))}
              style={menuItemStyle('__m_settings__')}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 14 }}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" style={{ color: theme.textMuted }}>
                  <circle cx="12" cy="12" r="3" />
                  <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
                </svg>
                <span>Settings</span>
              </span>
            </button>

            {/* More ▸ trigger */}
            <button
              ref={moreBtnRef}
              type="button"
              role="menuitem"
              aria-expanded={moreSubmenuOpen}
              onClick={() => {
                if (moreBtnRef.current) setMoreFlyoutTop(moreBtnRef.current.offsetTop);
                setMoreSubmenuOpen((v) => !v);
              }}
              onMouseEnter={() => {
                setHoveredNavId('__m_more__');
                if (!isMobile) openMoreFlyout();
              }}
              onMouseLeave={() => {
                setHoveredNavId((p) => (p === '__m_more__' ? null : p));
                if (!isMobile) scheduleCloseMoreFlyout();
              }}
              style={{
                ...menuItemStyle('__m_more__'),
                background:
                  hoveredNavId === '__m_more__' || (!isMobile && moreSubmenuOpen)
                    ? theme.sidebarHoverBg
                    : 'transparent',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 14 }}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" style={{ color: theme.textMuted }} aria-hidden="true">
                  <circle cx="12" cy="5.5" r="1.65" />
                  <circle cx="12" cy="12" r="1.65" />
                  <circle cx="12" cy="18.5" r="1.65" />
                </svg>
                <span>More</span>
              </span>
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{
                  color: theme.textMuted,
                  transform: isMobile && moreSubmenuOpen ? 'rotate(90deg)' : 'none',
                  transition: 'transform 0.16s ease',
                }}
              >
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </button>

            {/* Mobile inline accordion for More options */}
            {isMobile && moreSubmenuOpen && (
              <div
                role="menu"
                aria-label="More options"
                style={{
                  marginTop: 4,
                  marginLeft: 10,
                  paddingLeft: 8,
                  borderLeft: `2px solid ${theme.tgHeaderBorder}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                }}
              >
                {onToggleNightMode && (
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={isNightModeOn}
                    onClick={onToggleNightMode}
                    style={menuItemStyle('__sub_night_m__')}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 12 }}>
                      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" style={{ color: theme.textMuted }}>
                        <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
                      </svg>
                      <span>Night Mode</span>
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                      {!isNightModeOn && (
                        <span style={{ fontSize: 11, fontWeight: 520, color: theme.textMuted }}>
                          System
                        </span>
                      )}
                      <TelegramSwitch checked={isNightModeOn} theme={theme} />
                    </span>
                  </button>
                )}
                {onToggleChatWallpaper && (
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={chatWallpaperEnabled}
                    onClick={onToggleChatWallpaper}
                    style={menuItemStyle('__sub_wall_m__')}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 12 }}>
                      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" style={{ color: theme.textMuted }}>
                        <rect x="3" y="3" width="18" height="18" rx="2" />
                        <circle cx="9" cy="9" r="2" />
                        <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
                      </svg>
                      <span>Chat Wallpaper</span>
                    </span>
                    <TelegramSwitch checked={chatWallpaperEnabled} theme={theme} />
                  </button>
                )}
                {onToggleLiveWire && (
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={liveWireEnabled}
                    onClick={onToggleLiveWire}
                    style={menuItemStyle('__sub_wire_m__')}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 12 }}>
                      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" style={{ color: theme.textMuted }}>
                        <path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9" />
                        <path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5" />
                        <circle cx="12" cy="12" r="2" />
                        <path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5" />
                        <path d="M19.1 4.9C23 8.8 23 15.1 19.1 19" />
                      </svg>
                      <span>Live Wire</span>
                    </span>
                    <TelegramSwitch checked={liveWireEnabled} theme={theme} />
                  </button>
                )}
                <div style={{ height: 1, background: theme.tgHeaderBorder, margin: '4px 8px' }} />
                <a
                  href="/doc"
                  target="_blank"
                  rel="noreferrer"
                  role="menuitem"
                  onClick={() => {
                    setHamburgerOpen(false);
                    onClose();
                  }}
                  style={{ ...menuItemStyle('__sub_features_m__'), textDecoration: 'none', boxSizing: 'border-box' }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 12 }}>
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" style={{ color: theme.textMuted }}>
                      <circle cx="12" cy="12" r="9.5" />
                      <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
                      <line x1="12" y1="17" x2="12.01" y2="17" />
                    </svg>
                    <span>iWallet Features</span>
                  </span>
                </a>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setHamburgerOpen(false);
                    if (onReportBug) {
                      onReportBug();
                    } else if (typeof window !== 'undefined') {
                      window.open('https://github.com/georgegoldman/iwallet/issues', '_blank', 'noopener,noreferrer');
                    }
                    onClose();
                  }}
                  style={menuItemStyle('__sub_bug_m__')}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 12 }}>
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" style={{ color: theme.textMuted }}>
                      <path d="m8 2 1.88 1.88" />
                      <path d="M14.12 3.88 16 2" />
                      <path d="M9 7.13v-1a3.003 3.003 0 1 1 6 0v1" />
                      <path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6" />
                      <path d="M12 20v-9" />
                    </svg>
                    <span>Report a Bug</span>
                  </span>
                </button>
                <div style={{ padding: '6px 10px 4px', textAlign: 'center', fontSize: 11.5, color: theme.textMuted, userSelect: 'none' }}>
                  iWallet Web · Sui &amp; Stellar
                </div>
              </div>
            )}
          </div>

          {/* Desktop Invisible Hover Bridge between Primary Card and More ▸ Flyout */}
          {!isMobile && moreSubmenuOpen && (
            <div
              aria-hidden="true"
              onMouseEnter={openMoreFlyout}
              onMouseLeave={scheduleCloseMoreFlyout}
              style={{
                position: 'absolute',
                top: Math.max(0, moreFlyoutTop - 16),
                left: 240,
                width: 18,
                height: 110,
              }}
            />
          )}

          {/* Desktop Animated Floating Translucent More ▸ Flyout (True Sibling Glass Card!) */}
          {!isMobile && (
            <div
              role="menu"
              aria-label="More options"
              aria-hidden={!moreSubmenuOpen}
              onMouseEnter={openMoreFlyout}
              onMouseLeave={scheduleCloseMoreFlyout}
              style={{
                position: 'absolute',
                top: Math.max(0, moreFlyoutTop - 6),
                left: 254,
                width: 238,
                background: theme.tgMenuBg,
                backdropFilter: 'blur(32px) saturate(190%)',
                WebkitBackdropFilter: 'blur(32px) saturate(190%)',
                border: `1px solid ${theme.tgMenuBorder}`,
                borderRadius: 16,
                padding: 6,
                boxShadow: theme.tgMenuShadow,
                zIndex: 130,
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
                boxSizing: 'border-box',
                transformOrigin: 'top left',
                opacity: moreSubmenuOpen ? 1 : 0,
                transform: moreSubmenuOpen
                  ? 'translate3d(0, 0, 0) scale(1)'
                  : 'translate3d(-6px, -4px, 0) scale(0.92)',
                pointerEvents: moreSubmenuOpen ? 'auto' : 'none',
                transition:
                  'opacity 180ms ease, transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
              }}
            >
              {onToggleNightMode && (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={isNightModeOn}
                  onClick={onToggleNightMode}
                  onMouseEnter={() => setHoveredNavId('__sub_night__')}
                  onMouseLeave={() => setHoveredNavId((p) => (p === '__sub_night__' ? null : p))}
                  style={menuItemStyle('__sub_night__')}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 12 }}>
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" style={{ color: theme.textMuted }}>
                      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
                    </svg>
                    <span>Night Mode</span>
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                    {!isNightModeOn && (
                      <span style={{ fontSize: 11, fontWeight: 520, color: theme.textMuted }}>
                        System
                      </span>
                    )}
                    <TelegramSwitch checked={isNightModeOn} theme={theme} />
                  </span>
                </button>
              )}

              {onToggleChatWallpaper && (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={chatWallpaperEnabled}
                  onClick={onToggleChatWallpaper}
                  onMouseEnter={() => setHoveredNavId('__sub_wall__')}
                  onMouseLeave={() => setHoveredNavId((p) => (p === '__sub_wall__' ? null : p))}
                  style={menuItemStyle('__sub_wall__')}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 12 }}>
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" style={{ color: theme.textMuted }}>
                      <rect x="3" y="3" width="18" height="18" rx="2" />
                      <circle cx="9" cy="9" r="2" />
                      <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
                    </svg>
                    <span>Chat Wallpaper</span>
                  </span>
                  <TelegramSwitch checked={chatWallpaperEnabled} theme={theme} />
                </button>
              )}

              {onToggleLiveWire && (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={liveWireEnabled}
                  onClick={onToggleLiveWire}
                  onMouseEnter={() => setHoveredNavId('__sub_wire__')}
                  onMouseLeave={() => setHoveredNavId((p) => (p === '__sub_wire__' ? null : p))}
                  style={menuItemStyle('__sub_wire__')}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 12 }}>
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" style={{ color: theme.textMuted }}>
                      <path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9" />
                      <path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5" />
                      <circle cx="12" cy="12" r="2" />
                      <path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5" />
                      <path d="M19.1 4.9C23 8.8 23 15.1 19.1 19" />
                    </svg>
                    <span>Live Wire</span>
                  </span>
                  <TelegramSwitch checked={liveWireEnabled} theme={theme} />
                </button>
              )}

              <div style={{ height: 1, background: theme.tgHeaderBorder, margin: '4px 8px' }} />

              <a
                href="/doc"
                target="_blank"
                rel="noreferrer"
                role="menuitem"
                onClick={() => setHamburgerOpen(false)}
                onMouseEnter={() => setHoveredNavId('__sub_features__')}
                onMouseLeave={() => setHoveredNavId((p) => (p === '__sub_features__' ? null : p))}
                style={{
                  ...menuItemStyle('__sub_features__'),
                  textDecoration: 'none',
                  boxSizing: 'border-box',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 12 }}>
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" style={{ color: theme.textMuted }}>
                    <circle cx="12" cy="12" r="9.5" />
                    <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
                    <line x1="12" y1="17" x2="12.01" y2="17" />
                  </svg>
                  <span>iWallet Features</span>
                </span>
              </a>

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setHamburgerOpen(false);
                  if (onReportBug) {
                    onReportBug();
                  } else if (typeof window !== 'undefined') {
                    window.open('https://github.com/georgegoldman/iwallet/issues', '_blank', 'noopener,noreferrer');
                  }
                }}
                onMouseEnter={() => setHoveredNavId('__sub_bug__')}
                onMouseLeave={() => setHoveredNavId((p) => (p === '__sub_bug__' ? null : p))}
                style={menuItemStyle('__sub_bug__')}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 12 }}>
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" style={{ color: theme.textMuted }}>
                    <path d="m8 2 1.88 1.88" />
                    <path d="M14.12 3.88 16 2" />
                    <path d="M9 7.13v-1a3.003 3.003 0 1 1 6 0v1" />
                    <path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6" />
                    <path d="M12 20v-9" />
                    <path d="M6.53 9C4.6 8.8 3 7.1 3 5" />
                    <path d="M6 13H2" />
                    <path d="M3 21c0-2.1 1.7-3.9 3.8-4" />
                    <path d="M20.97 5c0 2.1-1.6 3.8-3.5 4" />
                    <path d="M22 13h-4" />
                    <path d="M17.2 17c2.1.1 3.8 1.9 3.8 4" />
                  </svg>
                  <span>Report a Bug</span>
                </span>
              </button>

              <div
                style={{
                  padding: '6px 10px 4px',
                  textAlign: 'center',
                  fontSize: 11.5,
                  color: theme.textMuted,
                  userSelect: 'none',
                }}
              >
                iWallet Web · Sui &amp; Stellar
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );

  if (isMobile) {
    const isDragging = typeof mobileSwipeProgress === 'number';
    const progress = isDragging ? Math.max(0, Math.min(1, mobileSwipeProgress)) : isOpen ? 1 : 0;
    const parallaxOffsetPct = -26 * (1 - progress);
    const veilOpacity = 0.18 * (1 - progress);

    return (
      <aside
        aria-label="Chats and settings"
        aria-hidden={!isOpen && !isDragging}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          zIndex: 1,
          transform: `translate3d(${parallaxOffsetPct}%, 0, 0)`,
          transition: isDragging
            ? 'none'
            : 'transform 300ms cubic-bezier(0.22, 1, 0.36, 1)',
          pointerEvents: isOpen ? 'auto' : 'none',
          willChange: 'transform',
        }}
      >
        {panelContent}
        {/* Subtle depth veil as Chat View slides over the Chat List (Telegram/iOS parallax) */}
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            inset: 0,
            background: '#000000',
            opacity: veilOpacity,
            pointerEvents: 'none',
            transition: isDragging ? 'none' : 'opacity 300ms cubic-bezier(0.22, 1, 0.36, 1)',
          }}
        />
      </aside>
    );
  }

  return (
    <aside
      aria-label="Chats and settings"
      aria-hidden={!isOpen}
      style={{
        width: isOpen ? 336 : 0,
        minWidth: 0,
        height: '100%',
        padding: isOpen ? '12px 0 12px 12px' : 0,
        boxSizing: 'border-box',
        flexShrink: 0,
        overflow: isOpen ? 'visible' : 'hidden',
        opacity: isOpen ? 1 : 0,
        pointerEvents: isOpen ? 'auto' : 'none',
        transition: 'width 0.22s cubic-bezier(0.22, 1, 0.36, 1), padding 0.22s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.16s ease',
        zIndex: 45,
      }}
    >
      {panelContent}
    </aside>
  );
}
