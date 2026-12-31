'use client';

import React, { useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  isEmptyDraftConversation,
  type ChatConversationMeta,
} from '../lib/chatConversations';
import {
  shortDigest,
  splitTextWithHighlights,
  type ChatSearchCategoryCounts,
  type ChatSearchFilter,
  type ChatSearchResult,
} from '../lib/chatSearch';
import { getStudioTheme, type StudioThemeMode } from '../lib/studioTheme';

export interface ChatSearchOverlayHandle {
  focusInput: () => void;
}

export interface ChatSearchOverlayProps {
  isOpen: boolean;
  isMobile: boolean;
  sidebarOpen?: boolean;
  hideCollapsedTrigger?: boolean;
  themeMode?: StudioThemeMode;
  agentDisplayName: string;
  conversations?: ChatConversationMeta[];
  activeConversationId?: string;
  onSelectConversation?: (conversationId: string) => void;
  query: string;
  filter: ChatSearchFilter;
  results: ChatSearchResult[];
  counts: ChatSearchCategoryCounts;
  activeIndex: number;
  trayOpen: boolean;
  isSearchingServer: boolean;
  serverIndexedReady: boolean;
  loadingArchiveWindow: boolean;
  viewingHistoricalWindow: boolean;
  onOpen: () => void;
  onQueryChange: (q: string) => void;
  onFilterChange: (f: ChatSearchFilter) => void;
  onSelectResult: (index: number) => void;
  onPrefetchResult?: (index: number) => void;
  onStepResult: (delta: -1 | 1) => void;
  onToggleTray: () => void;
  onReturnToLatest: () => void;
  onClose: () => void;
}

function receiptTonePalette(tone: NonNullable<ChatSearchResult['receiptSummary']>['tone']): {
  icon: string;
  bg: string;
  border: string;
  color: string;
} {
  switch (tone) {
    case 'send':
      return {
        icon: '↗',
        bg: 'var(--hig-tint-soft)',
        border: '1px solid var(--hig-tint-border)',
        color: 'var(--hig-tint)',
      };
    case 'receive':
      return {
        icon: '↙',
        bg: 'var(--hig-green-soft)',
        border: '1px solid var(--hig-green-border)',
        color: 'var(--hig-green)',
      };
    case 'swap':
      return {
        icon: '⇄',
        bg: 'var(--hig-tint-soft)',
        border: '1px solid var(--hig-tint-border)',
        color: 'var(--hig-tint)',
      };
    case 'launch':
      return {
        icon: '◈',
        bg: 'var(--hig-fill-secondary)',
        border: '1px solid var(--hig-separator)',
        color: 'var(--hig-label)',
      };
    case 'policy':
      return {
        icon: '✓',
        bg: 'var(--hig-green-soft)',
        border: '1px solid var(--hig-green-border)',
        color: 'var(--hig-green)',
      };
    default:
      return {
        icon: '•',
        bg: 'var(--hig-fill-secondary)',
        border: '1px solid var(--hig-separator)',
        color: 'var(--hig-label-secondary)',
      };
  }
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  const segments = splitTextWithHighlights(text, query);
  return (
    <>
      {segments.map((seg, i) =>
        seg.highlight ? (
          <mark
            key={i}
            style={{
              background: 'var(--hig-tint-soft)',
              color: 'inherit',
              fontWeight: 650,
              borderRadius: 4,
              padding: '0 2px',
            }}
          >
            {seg.text}
          </mark>
        ) : (
          <React.Fragment key={i}>{seg.text}</React.Fragment>
        )
      )}
    </>
  );
}

const ChatSearchOverlay = React.forwardRef<ChatSearchOverlayHandle, ChatSearchOverlayProps>(
  function ChatSearchOverlay(
    {
      isOpen,
      isMobile,
      sidebarOpen = false,
      hideCollapsedTrigger = false,
      themeMode = 'light',
      agentDisplayName,
      conversations = [],
      activeConversationId,
      onSelectConversation,
      query,
      filter,
      results,
      counts,
      activeIndex,
      trayOpen,
      isSearchingServer,
      serverIndexedReady,
      loadingArchiveWindow,
      viewingHistoricalWindow,
      onOpen,
      onQueryChange,
      onFilterChange,
      onSelectResult,
      onPrefetchResult,
      onStepResult,
      onToggleTray,
      onReturnToLatest,
      onClose,
    },
    ref
  ) {
    const theme = getStudioTheme(themeMode);
    const rootRef = useRef<HTMLDivElement | null>(null);
    const inputRef = useRef<HTMLInputElement | null>(null);
    const [filtersOpen, setFiltersOpen] = useState<boolean>(false);
    const [copiedDigest, setCopiedDigest] = useState<string>('');
    const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useImperativeHandle(ref, () => ({
      focusInput: () => {
        requestAnimationFrame(() => {
          inputRef.current?.focus();
          inputRef.current?.select();
        });
      },
    }));

    useEffect(() => {
      if (isOpen) {
        const raf = requestAnimationFrame(() => {
          inputRef.current?.focus();
        });
        const timer = setTimeout(() => {
          if (document.activeElement !== inputRef.current) {
            inputRef.current?.focus();
          }
        }, 140);
        return () => {
          cancelAnimationFrame(raf);
          clearTimeout(timer);
        };
      } else {
        inputRef.current?.blur();
        setFiltersOpen(false);
      }
    }, [isOpen]);

    // Click outside shrinks an empty inline search bar (disabled in portaled palette mode where backdrop closes cleanly)
    useEffect(() => {
      if (!isOpen || hideCollapsedTrigger) return;
      const onPointerDown = (e: MouseEvent | TouchEvent) => {
        const target = e.target as Node | null;
        if (rootRef.current && target && !rootRef.current.contains(target)) {
          if (!query.trim() && filter === 'all') {
            onClose();
          } else {
            setFiltersOpen(false);
          }
        }
      };
      document.addEventListener('mousedown', onPointerDown);
      document.addEventListener('touchstart', onPointerDown, { passive: true });
      return () => {
        document.removeEventListener('mousedown', onPointerDown);
        document.removeEventListener('touchstart', onPointerDown);
      };
    }, [isOpen, hideCollapsedTrigger, query, filter, onClose]);

    const matchingConversations = useMemo(() => {
      const nonEmpty = conversations.filter((c) => !isEmptyDraftConversation(c));
      const q = query.trim().toLowerCase();
      if (!q) return nonEmpty.slice(0, 5);
      return nonEmpty
        .filter(
          (c) =>
            c.title.toLowerCase().includes(q) ||
            c.lastMessagePreview.toLowerCase().includes(q)
        )
        .slice(0, 5);
    }, [conversations, query]);

    useEffect(() => {
      return () => {
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      };
    }, []);

    const handleCopyDigest = (digest: string, e: React.MouseEvent) => {
      e.stopPropagation();
      if (!digest) return;
      navigator.clipboard?.writeText(digest).catch(() => {});
      setCopiedDigest(digest);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedDigest(''), 1500);
    };

    const hasQueryOrFilter = Boolean(query.trim()) || filter !== 'all';
    const showResultsList = isOpen && trayOpen && hasQueryOrFilter;
    // In Command Palette mode (`hideCollapsedTrigger`), always show the unified Chats + Results drawer cleanly
    const showDrawer =
      isOpen &&
      (hideCollapsedTrigger || showResultsList || filtersOpen || viewingHistoricalWindow);
    const cleanAgentLabel = (agentDisplayName || 'iWallet AI').replace(/^@+/, '').toUpperCase();

    const allChips: Array<{ id: ChatSearchFilter; label: string; count: number; alwaysShow?: boolean }> =
      [
        { id: 'all', label: 'All', count: counts.all, alwaysShow: true },
        { id: 'transactions', label: 'Transactions', count: counts.transactions, alwaysShow: true },
        { id: 'transfers', label: 'Transfers', count: counts.transfers },
        { id: 'swaps', label: 'Swaps', count: counts.swaps },
        { id: 'launches', label: 'Launches', count: counts.launches },
        { id: 'charts', label: 'Charts', count: counts.charts },
      ];
    const chips = allChips.filter((c) => c.alwaysShow || c.count > 0 || filter === c.id);

    if (hideCollapsedTrigger && !isOpen) {
      return null;
    }

    const collapsedWidth = isMobile ? '36px' : '74px';
    const expandedWidth = hideCollapsedTrigger
      ? '100%'
      : isMobile
        ? 'calc(100vw - 88px)'
        : sidebarOpen
          ? 'clamp(220px, calc(100vw - 740px), 400px)'
          : 'clamp(260px, calc(100vw - 560px), 420px)';

    const searchShell = (
      <div
        ref={rootRef}
        className="luma-chat-search"
        role="search"
        aria-label="Search chats and transactions"
        style={{
          position: 'relative',
          width: hideCollapsedTrigger ? '100%' : undefined,
          zIndex: hideCollapsedTrigger ? 99986 : 42,
          display: 'flex',
          alignItems: 'center',
          flexShrink: 0,
        }}
      >
        <style>{`
          .iw-search-pill {
            transition:
              width 240ms cubic-bezier(0.2, 0.9, 0.3, 1),
              background-color 180ms ease,
              border-color 180ms ease;
            will-change: width;
          }
          .iw-search-pill:not(.is-open) {
            transition:
              width 200ms cubic-bezier(0.32, 0.72, 0, 1),
              background-color 160ms ease,
              border-color 160ms ease;
          }
          .iw-search-pill:not(.is-open):hover {
            background: ${theme.isDark ? 'rgba(24, 24, 28, 0.92)' : '#f3f4f6'} !important;
            border-color: ${theme.composerFocusBorder} !important;
          }
          .iw-search-icon-btn:hover {
            color: ${theme.textPrimary} !important;
            background: ${theme.iconBtnHoverBg} !important;
          }
          .iw-search-drawer {
            transform-origin: top center;
            transition:
              opacity 200ms ease,
              transform 260ms cubic-bezier(0.22, 1, 0.36, 1),
              visibility 0ms linear 0ms;
          }
          .iw-search-drawer:not(.is-visible) {
            transition:
              opacity 140ms ease,
              transform 170ms cubic-bezier(0.32, 0.72, 0, 1),
              visibility 0ms linear 170ms;
          }
          .iw-search-tray-collapse {
            display: grid;
            grid-template-rows: 0fr;
            transition: grid-template-rows 240ms cubic-bezier(0.22, 1, 0.36, 1);
          }
          .iw-search-tray-collapse.is-expanded {
            grid-template-rows: 1fr;
          }
          .iw-search-result-row:hover {
            background: ${theme.popoverRowHoverBg} !important;
          }
          .luma-chat-search-chips::-webkit-scrollbar {
            display: none;
          }
          .luma-chat-search-tray::-webkit-scrollbar {
            width: 4px;
          }
          .luma-chat-search-tray::-webkit-scrollbar-track {
            background: transparent;
          }
          .luma-chat-search-tray::-webkit-scrollbar-thumb {
            background: rgba(255, 255, 255, 0.16);
            border-radius: 999px;
          }
          .iw-header-title-slot {
            transition:
              transform 240ms cubic-bezier(0.2, 0.9, 0.3, 1),
              opacity 180ms ease;
            will-change: transform;
          }
          .iw-header-title-slot:not(.is-yielding) {
            transition:
              transform 200ms cubic-bezier(0.32, 0.72, 0, 1),
              opacity 180ms ease;
          }
          .iw-header-title-slot.is-yielding:hover {
            opacity: 1 !important;
          }
          @media (prefers-reduced-motion: reduce) {
            .iw-search-pill,
            .iw-search-drawer,
            .iw-search-tray-collapse,
            .iw-header-title-slot {
              transition: none !important;
            }
          }
        `}</style>

        {/* Morphing Stretch-Out / Shrink-Back Header Search Pill */}
        <div
          className={`iw-search-pill${isOpen ? ' is-open' : ''}`}
          onClick={() => {
            if (!isOpen) onOpen();
          }}
          title={!isOpen ? 'Search chat & transactions (⌘K / ⌘F)' : undefined}
          style={{
            position: 'relative',
            width: isOpen ? expandedWidth : collapsedWidth,
            height: hideCollapsedTrigger ? 44 : 36,
            borderRadius: 999,
            background: isOpen ? theme.tgGlassBgStrong : theme.composerBg,
            backdropFilter: isOpen ? 'blur(24px) saturate(165%)' : undefined,
            WebkitBackdropFilter: isOpen ? 'blur(24px) saturate(165%)' : undefined,
            border: isOpen
              ? `1px solid ${theme.tgGlassBorder}`
              : `1px solid ${theme.composerBorder}`,
            boxShadow: isOpen ? theme.tgGlassShadow : 'none',
            display: 'flex',
            alignItems: 'center',
            overflow: 'hidden',
            cursor: isOpen ? 'text' : 'pointer',
            boxSizing: 'border-box',
          }}
        >
          {/* Left Magnifying Glass Anchor */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (!isOpen) {
                onOpen();
              } else {
                inputRef.current?.focus();
              }
            }}
            aria-label={isOpen ? 'Focus search input' : 'Search chat & transactions (⌘K)'}
            style={{
              position: 'relative',
              width: 34,
              height: 34,
              border: 'none',
              background: 'transparent',
              color: isOpen ? theme.textPrimary : theme.textSecondary,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
              cursor: 'pointer',
              padding: 0,
              transition: 'color 200ms ease',
            }}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="7" />
              <line x1="20" y1="20" x2="16.65" y2="16.65" />
            </svg>
            {!isOpen && (hasQueryOrFilter || viewingHistoricalWindow) && (
              <span
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  top: 8,
                  right: 7,
                  width: 5,
                  height: 5,
                  borderRadius: '50%',
                  background: 'var(--hig-tint)',
                }}
              />
            )}
          </button>

          {/* Collapsed ⌘K Shortcut Hint (cross-fades cleanly out on stretch, back in after shrink) */}
          {!isMobile && (
            <span
              aria-hidden={isOpen}
              style={{
                position: 'absolute',
                right: 12,
                top: '50%',
                fontSize: 10.5,
                fontFamily: 'monospace',
                color: '#737373',
                letterSpacing: '0.02em',
                pointerEvents: 'none',
                userSelect: 'none',
                opacity: isOpen ? 0 : 1,
                transform: isOpen
                  ? 'translateY(-50%) translateX(6px) scale(0.92)'
                  : 'translateY(-50%) translateX(0) scale(1)',
                transition: isOpen
                  ? 'opacity 90ms ease 0ms, transform 130ms ease 0ms'
                  : 'opacity 180ms ease 140ms, transform 220ms cubic-bezier(0.22, 1, 0.36, 1) 120ms',
              }}
            >
              ⌘K
            </span>
          )}

          {/* Expanded Input + Quiet Inline Controls */}
          <div
            style={{
              flex: 1,
              minWidth: 0,
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              paddingRight: 6,
              opacity: isOpen ? 1 : 0,
              transform: isOpen ? 'translateX(0)' : 'translateX(8px)',
              pointerEvents: isOpen ? 'auto' : 'none',
              transition: isOpen
                ? 'opacity 200ms ease 100ms, transform 280ms cubic-bezier(0.22, 1, 0.36, 1) 70ms'
                : 'opacity 85ms ease 0ms, transform 110ms ease 0ms',
            }}
          >
            <input
              ref={inputRef}
              type="text"
              tabIndex={isOpen ? 0 : -1}
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  if (query.trim()) {
                    onQueryChange('');
                  } else {
                    onClose();
                  }
                  return;
                }
                if (e.key === 'Enter' && results.length > 0) {
                  e.preventDefault();
                  if (showResultsList) {
                    onSelectResult(activeIndex >= 0 ? activeIndex : 0);
                  } else {
                    onStepResult(e.shiftKey ? -1 : 1);
                  }
                  return;
                }
                if (e.key === 'ArrowDown' && results.length > 0) {
                  e.preventDefault();
                  onStepResult(1);
                } else if (e.key === 'ArrowUp' && results.length > 0) {
                  e.preventDefault();
                  onStepResult(-1);
                }
              }}
              placeholder={
                isMobile ? 'Search chat, @user, tx…' : 'Search messages, @user, token, or tx…'
              }
              style={{
                flex: 1,
                minWidth: 0,
                background: 'transparent',
                border: 'none',
                color: theme.textPrimary,
                fontSize: isMobile ? 16 : 13,
                outline: 'none',
                letterSpacing: '-0.005em',
              }}
            />

            {/* Match Counter */}
            {hasQueryOrFilter && (
              <span
                style={{
                  fontSize: 10.5,
                  fontFamily: 'monospace',
                  fontVariantNumeric: 'tabular-nums',
                  color: results.length > 0 ? '#d4d4d4' : '#737373',
                  padding: '0 4px',
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                }}
              >
                {results.length > 0
                  ? `${Math.max(1, activeIndex + 1)}/${results.length}`
                  : isSearchingServer
                    ? '…'
                    : '0'}
              </span>
            )}

            {/* Prev / Next Steppers */}
            {results.length > 1 && !isMobile && (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 1, flexShrink: 0 }}>
                <button
                  type="button"
                  className="iw-search-icon-btn"
                  tabIndex={isOpen ? 0 : -1}
                  onClick={(e) => {
                    e.stopPropagation();
                    onStepResult(-1);
                  }}
                  title="Previous match (Shift+Enter)"
                  aria-label="Previous match"
                  style={{
                    width: 22,
                    height: 22,
                    borderRadius: 999,
                    background: 'transparent',
                    border: 'none',
                    color: '#a3a3a3',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    transition: 'color 0.14s ease, background 0.14s ease',
                  }}
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <polyline points="18 15 12 9 6 15" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="iw-search-icon-btn"
                  tabIndex={isOpen ? 0 : -1}
                  onClick={(e) => {
                    e.stopPropagation();
                    onStepResult(1);
                  }}
                  title="Next match (Enter)"
                  aria-label="Next match"
                  style={{
                    width: 22,
                    height: 22,
                    borderRadius: 999,
                    background: 'transparent',
                    border: 'none',
                    color: '#a3a3a3',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    transition: 'color 0.14s ease, background 0.14s ease',
                  }}
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <polyline points="6 9 12 15 18 9" />
                  </svg>
                </button>
              </div>
            )}

            {/* Quiet Filter Categories Toggle */}
            <button
              type="button"
              className="iw-search-icon-btn"
              tabIndex={isOpen ? 0 : -1}
              onClick={(e) => {
                e.stopPropagation();
                if (hasQueryOrFilter) {
                  onToggleTray();
                } else {
                  setFiltersOpen((v) => !v);
                }
              }}
              title={
                hasQueryOrFilter
                  ? showResultsList
                    ? 'Hide results'
                    : 'Show results'
                  : filtersOpen
                    ? 'Hide filters'
                    : 'Filter by category'
              }
              aria-label="Toggle search filters"
              style={{
                position: 'relative',
                width: 24,
                height: 24,
                borderRadius: 999,
                background:
                  filtersOpen || filter !== 'all'
                    ? 'rgba(255, 255, 255, 0.1)'
                    : 'transparent',
                border: 'none',
                color: filtersOpen || filter !== 'all' ? '#f5f5f5' : '#8a8a8a',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                flexShrink: 0,
                transition: 'color 0.14s ease, background 0.14s ease',
              }}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <line x1="4" y1="6" x2="20" y2="6" />
                <line x1="7" y1="12" x2="17" y2="12" />
                <line x1="10" y1="18" x2="14" y2="18" />
              </svg>
              {filter !== 'all' && (
                <span
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    top: 4,
                    right: 4,
                    width: 4,
                    height: 4,
                    borderRadius: '50%',
                    background: 'var(--hig-tint)',
                  }}
                />
              )}
            </button>

            {/* Clear or Close Button */}
            <button
              type="button"
              className="iw-search-icon-btn"
              tabIndex={isOpen ? 0 : -1}
              onClick={(e) => {
                e.stopPropagation();
                if (query) {
                  onQueryChange('');
                  inputRef.current?.focus();
                } else {
                  onClose();
                }
              }}
              title={query ? 'Clear query' : 'Close search (Esc)'}
              aria-label={query ? 'Clear query' : 'Close search'}
              style={{
                width: 24,
                height: 24,
                borderRadius: 999,
                background: 'transparent',
                border: 'none',
                color: '#8a8a8a',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                flexShrink: 0,
                transition: 'color 0.14s ease, background 0.14s ease',
              }}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        </div>

        {/* Flush Same-Width Dropdown Panel (pixel-aligned left & right with the stretched pill) */}
        <div
          className={`iw-search-drawer${showDrawer ? ' is-visible' : ''}`}
          aria-hidden={!showDrawer}
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            left: 0,
            right: 0,
            width: '100%',
            zIndex: 45,
            background: theme.tgGlassBgStrong,
            backdropFilter: 'blur(26px) saturate(170%)',
            WebkitBackdropFilter: 'blur(26px) saturate(170%)',
            border: `1px solid ${theme.tgGlassBorder}`,
            borderRadius: 18,
            boxShadow: theme.tgGlassShadow,
            overflow: 'hidden',
            opacity: showDrawer ? 1 : 0,
            transform: showDrawer ? 'translateY(0) scale(1)' : 'translateY(-6px) scale(0.985)',
            pointerEvents: showDrawer ? 'auto' : 'none',
            visibility: showDrawer ? 'visible' : 'hidden',
          }}
        >
            {/* Unified Matching Conversations List (Command Palette Mode) */}
            {hideCollapsedTrigger && onSelectConversation && matchingConversations.length > 0 && (
              <div
                style={{
                  borderBottom: `1px solid ${theme.dividerLine}`,
                  padding: '6px 6px 6px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                }}
              >
                <div
                  style={{
                    fontSize: 10,
                    fontWeight: 650,
                    letterSpacing: '0.06em',
                    textTransform: 'uppercase',
                    color: theme.textMuted,
                    padding: '3px 8px 4px',
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  }}
                >
                  {query.trim() ? `Matching Chats (${matchingConversations.length})` : 'Recent Chats'}
                </div>
                {matchingConversations.map((conv) => {
                  const isCurrent = conv.id === activeConversationId;
                  return (
                    <button
                      key={conv.id}
                      type="button"
                      className="iw-search-result-row"
                      onClick={() => onSelectConversation(conv.id)}
                      style={{
                        width: '100%',
                        textAlign: 'left',
                        padding: '7px 10px',
                        borderRadius: 9,
                        border: 'none',
                        background: isCurrent ? theme.sidebarActiveBg : 'transparent',
                        color: theme.textPrimary,
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div
                          style={{
                            fontSize: 12.5,
                            fontWeight: isCurrent ? 650 : 550,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {query.trim() ? (
                            <HighlightedText text={conv.title} query={query} />
                          ) : (
                            conv.title
                          )}
                        </div>
                      </div>
                      {isCurrent && (
                        <span
                          style={{
                            fontSize: 10,
                            color: 'var(--hig-tint)',
                            fontWeight: 650,
                            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                            flexShrink: 0,
                          }}
                        >
                          ACTIVE
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Quiet Monochrome Category Filter Strip */}
          <div
            className="luma-chat-search-chips"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6,
              padding: '7px 8px',
              overflowX: 'auto',
              scrollbarWidth: 'none',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
              {chips.map((chip) => {
                const active = filter === chip.id;
                return (
                  <button
                    key={chip.id}
                    type="button"
                    tabIndex={showDrawer ? 0 : -1}
                    onClick={() => onFilterChange(chip.id)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '4px 9px',
                      borderRadius: 7,
                      fontSize: 11.5,
                      fontWeight: 500,
                      whiteSpace: 'nowrap',
                      cursor: 'pointer',
                      background: active ? theme.sidebarActiveBg : 'transparent',
                      border: 'none',
                      color: active ? theme.textPrimary : theme.textSecondary,
                      transition: 'background 0.14s ease, color 0.14s ease',
                    }}
                  >
                    <span>{chip.label}</span>
                    {chip.count > 0 && (
                      <span
                        style={{
                          fontSize: 10,
                          fontFamily: 'monospace',
                          color: active ? '#d4d4d4' : '#595959',
                        }}
                      >
                        {chip.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {(isSearchingServer || viewingHistoricalWindow) && (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                {isSearchingServer && (
                  <span
                    style={{
                      fontSize: 10,
                      fontFamily: 'monospace',
                      color: '#a3a3a3',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Searching…
                  </span>
                )}
                {viewingHistoricalWindow && (
                  <button
                    type="button"
                    tabIndex={showDrawer ? 0 : -1}
                    onClick={onReturnToLatest}
                    style={{
                      padding: '3px 8px',
                      borderRadius: 6,
                      background: 'rgba(255, 255, 255, 0.08)',
                      border: '1px solid rgba(255, 255, 255, 0.12)',
                      color: '#f5f5f5',
                      fontSize: 10.5,
                      fontWeight: 500,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    ↓ Live chat
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Smoothly Collapsible Scrollable Results List */}
          <div className={`iw-search-tray-collapse${showResultsList ? ' is-expanded' : ''}`}>
            <div style={{ overflow: 'hidden' }}>
              <div
                className="luma-chat-search-tray"
                style={{
                  borderTop: '1px solid rgba(255, 255, 255, 0.07)',
                  maxHeight: isMobile ? '44dvh' : 340,
                  overflowY: 'auto',
                  WebkitOverflowScrolling: 'touch',
                  overscrollBehaviorY: 'contain',
                  display: 'flex',
                  flexDirection: 'column',
                }}
              >
                {loadingArchiveWindow && (
                  <div
                    role="status"
                    aria-label="Loading historical messages"
                    style={{
                      padding: '10px 12px',
                      borderBottom: `1px solid ${theme.popoverBorder}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div className="iw-shimmer" style={{ width: '42%', height: 9, borderRadius: 999 }} />
                    <div className="iw-shimmer" style={{ width: '78%', height: 11, borderRadius: 6 }} />
                  </div>
                )}

            {results.length === 0 ? (
              isSearchingServer ? (
                <div
                  role="status"
                  aria-label="Searching chat history"
                  style={{
                    padding: '10px 12px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  {[0, 1, 2].map((row) => (
                    <div
                      key={row}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                        padding: '4px 2px',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                        <div className="iw-shimmer" style={{ width: row === 1 ? 62 : 76, height: 9, borderRadius: 999 }} />
                        <div className="iw-shimmer" style={{ width: 48, height: 8, borderRadius: 999 }} />
                      </div>
                      <div className="iw-shimmer" style={{ width: row === 0 ? '88%' : row === 1 ? '72%' : '81%', height: 11, borderRadius: 6 }} />
                    </div>
                  ))}
                </div>
              ) : (
              <div
                style={{
                  padding: '18px 14px',
                  textAlign: 'center',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 8,
                  color: theme.textMuted,
                  fontSize: 12.5,
                }}
              >
                <span>
                  {query.trim()
                    ? `No matches for "${query.trim()}"${filter !== 'all' ? ` in ${filter}` : ''}.`
                    : `No ${filter} found in this chat yet.`}
                </span>
                {filter !== 'all' && query.trim() && (
                  <button
                    type="button"
                    onClick={() => onFilterChange('all')}
                    style={{
                      background: theme.accentSoftBg,
                      border: `1px solid ${theme.accentBorder}`,
                      color: theme.accent,
                      borderRadius: 999,
                      padding: '5px 12px',
                      fontSize: 11.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Search across all messages
                  </button>
                )}
              </div>
              )
            ) : (
              results.map((item, idx) => {
                const isSelected = idx === activeIndex;
                const badgePalette = item.receiptSummary
                  ? receiptTonePalette(item.receiptSummary.tone)
                  : null;
                const digest = item.receiptSummary?.digest;
                const suiscanUrl = item.receiptSummary?.suiscanUrl;

                return (
                  <div
                    key={`${item.turnKey}-${idx}`}
                    className="iw-search-result-row"
                    role="button"
                    tabIndex={showResultsList ? 0 : -1}
                    onPointerEnter={() => onPrefetchResult?.(idx)}
                    onFocus={() => onPrefetchResult?.(idx)}
                    onClick={() => onSelectResult(idx)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectResult(idx);
                      }
                    }}
                    style={{
                      padding: '10px 12px',
                      cursor: 'pointer',
                      background: isSelected ? 'rgba(255, 255, 255, 0.055)' : 'transparent',
                      borderTop: idx > 0 ? '1px solid rgba(255, 255, 255, 0.06)' : 'none',
                      borderLeft: isSelected
                        ? 'var(--hig-tint)'
                        : '2px solid transparent',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                      textAlign: 'left',
                      transition: 'background 0.14s ease',
                    }}
                  >
                    {/* Top Meta Line: Badge / Role + Timestamp + Archive tag */}
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                        {item.receiptSummary && badgePalette ? (
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              padding: '2px 7px',
                              borderRadius: 999,
                              fontSize: 10,
                              fontWeight: 700,
                              fontFamily: 'monospace',
                              background: badgePalette.bg,
                              border: badgePalette.border,
                              color: badgePalette.color,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            <span>{badgePalette.icon}</span>
                            <span>{item.receiptSummary.badge}</span>
                          </span>
                        ) : (
                          <span
                            style={{
                              fontSize: 10,
                              fontFamily: 'monospace',
                              letterSpacing: '0.08em',
                              color:
                                item.role === 'user'
                                  ? 'rgba(255, 241, 236, 0.62)'
                                  : 'var(--hig-tint)',
                              textTransform: 'uppercase',
                            }}
                          >
                            {item.role === 'user' ? 'YOU' : cleanAgentLabel}
                          </span>
                        )}

                        {item.isHistoricalArchive && (
                          <span
                            style={{
                              fontSize: 9.5,
                              fontFamily: 'monospace',
                              padding: '1px 6px',
                              borderRadius: 999,
                              background: 'var(--hig-tint-soft)',
                              border: '1px solid var(--hig-tint-border)',
                              color: '#ffb9a1',
                            }}
                          >
                            ARCHIVE
                          </span>
                        )}
                      </div>

                      <span
                        style={{
                          fontSize: 10,
                          fontFamily: 'monospace',
                          color: 'rgba(255, 247, 237, 0.5)',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {item.dateLabel}
                      </span>
                    </div>

                    {/* Receipt Title if present */}
                    {item.receiptSummary?.title && (
                      <div
                        style={{
                          fontSize: 12.5,
                          fontWeight: 600,
                          color: theme.textPrimary,
                          lineHeight: 1.35,
                        }}
                      >
                        <HighlightedText text={item.receiptSummary.title} query={query} />
                      </div>
                    )}

                    {/* Message Snippet */}
                    <div
                      style={{
                        fontSize: 12.5,
                        lineHeight: 1.45,
                        color: item.receiptSummary
                          ? theme.textSecondary
                          : theme.textPrimary,
                        wordBreak: 'break-word',
                      }}
                    >
                      <HighlightedText text={item.snippet} query={query} />
                    </div>

                    {/* Match Attribution & Quick Tx Actions */}
                    {(item.matchedDetailLabel || digest || suiscanUrl) && (
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          flexWrap: 'wrap',
                          marginTop: 2,
                        }}
                      >
                        {item.matchedDetailLabel ? (
                          <span
                            style={{
                              fontSize: 10.5,
                              fontFamily: 'monospace',
                              color: '#ffb9a1',
                              background: 'var(--hig-tint-soft)',
                              border: '1px solid var(--hig-tint-soft)',
                              borderRadius: 8,
                              padding: '2px 7px',
                              maxWidth: '100%',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            <HighlightedText text={item.matchedDetailLabel} query={query} />
                          </span>
                        ) : (
                          <span />
                        )}

                        {(digest || suiscanUrl) && (
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            {digest && (
                              <button
                                type="button"
                                onClick={(e) => handleCopyDigest(digest, e)}
                                title={`Copy tx digest ${digest}`}
                                style={{
                                  padding: '2px 8px',
                                  borderRadius: 999,
                                  background: 'rgba(255, 255, 255, 0.06)',
                                  border: '1px solid rgba(255, 255, 255, 0.16)',
                                  color: copiedDigest === digest ? '#6ee7b7' : '#e2e8f0',
                                  fontSize: 10.5,
                                  fontFamily: 'monospace',
                                  cursor: 'pointer',
                                }}
                              >
                                {copiedDigest === digest ? '✓ Copied' : shortDigest(digest)}
                              </button>
                            )}
                            {suiscanUrl && (
                              <a
                                href={suiscanUrl}
                                target="_blank"
                                rel="noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                style={{
                                  padding: '2px 8px',
                                  borderRadius: 999,
                                  background: 'rgba(32, 16, 8, 0.86)',
                                  border: '1px solid rgba(255, 247, 237, 0.2)',
                                  color: '#fed7aa',
                                  fontSize: 10.5,
                                  textDecoration: 'none',
                                  fontWeight: 500,
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                Suiscan ↗
                              </a>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
              </div>
            </div>
          </div>
        </div>
      </div>
    );

    if (hideCollapsedTrigger) {
      if (typeof document === 'undefined') return null;
      return createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Search chats and transactions"
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
          style={{
            position: 'fixed',
            top: 0,
            right: 0,
            bottom: 0,
            left: 0,
            width: '100vw',
            height: '100dvh',
            zIndex: 99985,
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'center',
            padding: isMobile ? '64px 12px 16px' : '78px 24px 24px',
            boxSizing: 'border-box',
          }}
        >
          <style>{`
            @keyframes iwSearchBackdropFadeIn {
              from { opacity: 0; }
              to { opacity: 1; }
            }
            @keyframes iwSearchDialogSpringIn {
              0% {
                opacity: 0;
                transform: translate3d(0, -14px, 0) scale(0.955);
              }
              100% {
                opacity: 1;
                transform: translate3d(0, 0, 0) scale(1);
              }
            }
            @media (prefers-reduced-motion: reduce) {
              .iw-search-portal-card {
                animation: none !important;
              }
            }
          `}</style>
          {/* Sibling blurred scrim so search pill & drawer get native glass refraction */}
          <div
            aria-hidden="true"
            onClick={onClose}
            style={{
              position: 'absolute',
              inset: 0,
              background: theme.isDark ? 'rgba(6, 7, 10, 0.50)' : 'rgba(15, 23, 42, 0.20)',
              backdropFilter: 'blur(12px) saturate(140%)',
              WebkitBackdropFilter: 'blur(12px) saturate(140%)',
              animation: 'iwSearchBackdropFadeIn 190ms cubic-bezier(0.22, 1, 0.36, 1) both',
            }}
          />
          <div
            className="iw-search-portal-card"
            style={{
              position: 'relative',
              zIndex: 1,
              width: '100%',
              maxWidth: 560,
              animation: 'iwSearchDialogSpringIn 260ms cubic-bezier(0.22, 1, 0.36, 1) both',
              transformOrigin: 'top center',
            }}
          >
            {searchShell}
          </div>
        </div>,
        document.body
      );
    }

    return searchShell;
  }
);

export default React.memo(ChatSearchOverlay);
