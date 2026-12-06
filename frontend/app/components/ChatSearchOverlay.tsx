'use client';

import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import {
  shortDigest,
  splitTextWithHighlights,
  type ChatSearchCategoryCounts,
  type ChatSearchFilter,
  type ChatSearchResult,
} from '../lib/chatSearch';

export interface ChatSearchOverlayHandle {
  focusInput: () => void;
}

export interface ChatSearchOverlayProps {
  isOpen: boolean;
  isMobile: boolean;
  agentDisplayName: string;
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
        bg: 'rgba(255, 138, 43, 0.18)',
        border: '1px solid rgba(255, 148, 41, 0.42)',
        color: '#ffb366',
      };
    case 'receive':
      return {
        icon: '↙',
        bg: 'rgba(16, 185, 129, 0.16)',
        border: '1px solid rgba(52, 211, 153, 0.42)',
        color: '#6ee7b7',
      };
    case 'swap':
      return {
        icon: '⇄',
        bg: 'rgba(56, 189, 248, 0.16)',
        border: '1px solid rgba(125, 211, 252, 0.42)',
        color: '#7dd3fc',
      };
    case 'launch':
      return {
        icon: '◈',
        bg: 'rgba(168, 85, 247, 0.18)',
        border: '1px solid rgba(192, 132, 252, 0.42)',
        color: '#d8b4fe',
      };
    case 'policy':
      return {
        icon: '✓',
        bg: 'rgba(250, 204, 21, 0.15)',
        border: '1px solid rgba(253, 224, 71, 0.38)',
        color: '#fde68a',
      };
    default:
      return {
        icon: '•',
        bg: 'rgba(255, 255, 255, 0.08)',
        border: '1px solid rgba(255, 255, 255, 0.18)',
        color: '#e2e8f0',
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
              background: 'rgba(251, 191, 36, 0.32)',
              color: '#fffbeb',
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
      agentDisplayName,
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
    const inputRef = useRef<HTMLInputElement | null>(null);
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
      if (!isOpen) return;
      const raf = requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
      return () => cancelAnimationFrame(raf);
    }, [isOpen]);

    useEffect(() => {
      return () => {
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      };
    }, []);

    if (!isOpen) return null;

    const handleCopyDigest = (digest: string, e: React.MouseEvent) => {
      e.stopPropagation();
      if (!digest) return;
      navigator.clipboard?.writeText(digest).catch(() => {});
      setCopiedDigest(digest);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedDigest(''), 1500);
    };

    const hasQueryOrFilter = Boolean(query.trim()) || filter !== 'all';
    const showTray = trayOpen && hasQueryOrFilter;
    const cleanAgentLabel = (agentDisplayName || 'iWallet AI').replace(/^@+/, '').toUpperCase();

    const allChips: Array<{ id: ChatSearchFilter; label: string; count: number; alwaysShow?: boolean }> =
      [
        { id: 'all', label: 'All', count: counts.all, alwaysShow: true },
        { id: 'transactions', label: 'Transactions', count: counts.transactions, alwaysShow: true },
        { id: 'transfers', label: 'Transfers', count: counts.transfers },
        { id: 'swaps', label: 'Swaps & Trade', count: counts.swaps },
        { id: 'launches', label: 'Launches & Seals', count: counts.launches },
        { id: 'charts', label: 'Charts', count: counts.charts },
      ];
    const chips = allChips.filter((c) => c.alwaysShow || c.count > 0 || filter === c.id);

    return (
      <div
        className="luma-chat-search"
        role="search"
        aria-label="Search chat room"
        style={{
          width: '100%',
          maxWidth: 680,
          margin: '0 auto',
          flexShrink: 0,
          position: 'relative',
          zIndex: 28,
          display: 'flex',
          flexDirection: 'column',
          gap: 7,
        }}
      >
        <style>{`
          .luma-chat-search-chips::-webkit-scrollbar {
            display: none;
          }
          .luma-chat-search-tray::-webkit-scrollbar {
            width: 5px;
          }
          .luma-chat-search-tray::-webkit-scrollbar-track {
            background: transparent;
          }
          .luma-chat-search-tray::-webkit-scrollbar-thumb {
            background: rgba(255, 255, 255, 0.22);
            border-radius: 999px;
          }
        `}</style>

        {/* Main Frosted Glass Search Bar (solid fast obsidian on mobile for 60fps touch scroll) */}
        <div
          style={{
            background: isMobile ? 'rgba(14, 14, 14, 0.98)' : 'rgba(16, 16, 16, 0.94)',
            border: '1px solid rgba(255, 255, 255, 0.18)',
            borderRadius: 18,
            padding: isMobile ? '8px 10px' : '8px 12px',
            backdropFilter: isMobile ? 'none' : 'blur(20px)',
            WebkitBackdropFilter: isMobile ? 'none' : 'blur(20px)',
            boxShadow: isMobile
              ? '0 10px 26px rgba(0, 0, 0, 0.62)'
              : '0 16px 40px rgba(0, 0, 0, 0.56)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          {/* Row 1: Search Input + Counter + Up/Down Steppers + Close */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 7,
              minWidth: 0,
            }}
          >
            <span
              className="material-symbols-rounded"
              aria-hidden="true"
              style={{
                fontSize: 19,
                color: '#fbbf24',
                flexShrink: 0,
                opacity: 0.9,
              }}
            >
              search
            </span>

            <input
              ref={inputRef}
              type="text"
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
                  if (showTray) {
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
                isMobile
                  ? 'Search chat, @user, token, or tx…'
                  : 'Search messages, @user, token, amount, or tx digest…'
              }
              style={{
                flex: 1,
                minWidth: 0,
                background: 'transparent',
                border: 'none',
                color: '#fff7ed',
                fontSize: isMobile ? 16 : 13.5,
                outline: 'none',
              }}
            />

            {query && (
              <button
                type="button"
                onClick={() => {
                  onQueryChange('');
                  inputRef.current?.focus();
                }}
                aria-label="Clear search query"
                style={{
                  background: 'rgba(255, 255, 255, 0.08)',
                  border: 'none',
                  color: 'rgba(255, 247, 237, 0.72)',
                  width: 22,
                  height: 22,
                  borderRadius: '50%',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  fontSize: 12,
                  flexShrink: 0,
                }}
              >
                ✕
              </button>
            )}

            {/* Match Counter Badge */}
            {hasQueryOrFilter && (
              <span
                style={{
                  fontSize: 11,
                  fontFamily: 'monospace',
                  fontVariantNumeric: 'tabular-nums',
                  color: results.length > 0 ? '#fed7aa' : 'rgba(255, 247, 237, 0.48)',
                  background: 'rgba(255, 247, 237, 0.06)',
                  border: '1px solid rgba(255, 247, 237, 0.12)',
                  borderRadius: 999,
                  padding: '2px 8px',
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

            {/* Prev / Next Stepper */}
            {results.length > 1 && (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0 }}>
                <button
                  type="button"
                  onClick={() => onStepResult(-1)}
                  title="Previous match (Shift+Enter)"
                  aria-label="Previous match"
                  style={{
                    width: 26,
                    height: 26,
                    borderRadius: 8,
                    background: 'rgba(255, 255, 255, 0.06)',
                    border: '1px solid rgba(255, 255, 255, 0.14)',
                    color: '#fff7ed',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                    keyboard_arrow_up
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onStepResult(1)}
                  title="Next match (Enter)"
                  aria-label="Next match"
                  style={{
                    width: 26,
                    height: 26,
                    borderRadius: 8,
                    background: 'rgba(255, 255, 255, 0.06)',
                    border: '1px solid rgba(255, 255, 255, 0.14)',
                    color: '#fff7ed',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                    keyboard_arrow_down
                  </span>
                </button>
              </div>
            )}

            {/* Expand/Collapse Results List Toggle */}
            {hasQueryOrFilter && results.length > 0 && (
              <button
                type="button"
                onClick={onToggleTray}
                title={showTray ? 'Hide match list' : 'Show match list'}
                aria-label={showTray ? 'Hide match list' : 'Show match list'}
                style={{
                  width: 26,
                  height: 26,
                  borderRadius: 8,
                  background: showTray
                    ? 'rgba(255, 148, 41, 0.2)'
                    : 'rgba(255, 255, 255, 0.06)',
                  border: showTray
                    ? '1px solid rgba(255, 148, 41, 0.45)'
                    : '1px solid rgba(255, 255, 255, 0.14)',
                  color: showTray ? '#fed7aa' : 'rgba(255, 247, 237, 0.8)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                  {showTray ? 'unfold_less' : 'format_list_bulleted'}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              title="Close search (Esc)"
              aria-label="Close search"
              style={{
                width: 26,
                height: 26,
                borderRadius: 999,
                background: 'rgba(255, 255, 255, 0.07)',
                border: '1px solid rgba(255, 255, 255, 0.15)',
                color: 'rgba(255, 247, 237, 0.82)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                fontSize: 12,
                flexShrink: 0,
              }}
            >
              ✕
            </button>
          </div>

          {/* Row 2: Quick Category Filter Chips + Archive Return Indicator */}
          <div
            className="luma-chat-search-chips"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              overflowX: 'auto',
              scrollbarWidth: 'none',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              {chips.map((chip) => {
                const active = filter === chip.id;
                return (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={() => onFilterChange(chip.id)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '4px 10px',
                      borderRadius: 999,
                      fontSize: 11,
                      fontWeight: active ? 700 : 500,
                      whiteSpace: 'nowrap',
                      cursor: 'pointer',
                      background: active
                        ? 'linear-gradient(135deg, rgba(255, 148, 41, 0.28) 0%, rgba(224, 79, 0, 0.26) 100%)'
                        : 'rgba(255, 247, 237, 0.05)',
                      border: active
                        ? '1px solid rgba(253, 186, 116, 0.58)'
                        : '1px solid rgba(255, 247, 237, 0.12)',
                      color: active ? '#fff7ed' : 'rgba(255, 247, 237, 0.72)',
                      transition: 'background 0.15s ease, border-color 0.15s ease',
                    }}
                  >
                    <span>{chip.label}</span>
                    {chip.count > 0 && (
                      <span
                        style={{
                          fontSize: 10,
                          fontFamily: 'monospace',
                          opacity: active ? 0.95 : 0.65,
                        }}
                      >
                        {chip.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              {isSearchingServer && (
                <span
                  style={{
                    fontSize: 10,
                    fontFamily: 'monospace',
                    color: '#fbbf24',
                    whiteSpace: 'nowrap',
                  }}
                >
                  Indexing…
                </span>
              )}
              {!isSearchingServer && serverIndexedReady && !isMobile && (
                <span
                  title="Backed by Message DAG + Async Search Index"
                  style={{
                    fontSize: 10,
                    fontFamily: 'monospace',
                    color: 'rgba(110, 231, 183, 0.78)',
                    whiteSpace: 'nowrap',
                  }}
                >
                  ● DAG Index
                </span>
              )}
              {viewingHistoricalWindow && (
                <button
                  type="button"
                  onClick={onReturnToLatest}
                  style={{
                    padding: '3px 9px',
                    borderRadius: 999,
                    background: 'rgba(16, 185, 129, 0.16)',
                    border: '1px solid rgba(52, 211, 153, 0.42)',
                    color: '#6ee7b7',
                    fontSize: 10.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  ↓ Back to live chat
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Collapsible Floating Scrollable Results Tray (zero reflow on conversation stage) */}
        {showTray && (
          <div
            className="luma-chat-search-tray"
            style={{
              position: 'absolute',
              top: 'calc(100% + 7px)',
              left: 0,
              right: 0,
              zIndex: 35,
              background: isMobile ? 'rgba(12, 12, 12, 0.98)' : 'rgba(14, 14, 14, 0.96)',
              border: '1px solid rgba(255, 255, 255, 0.16)',
              borderRadius: 16,
              padding: 8,
              maxHeight: isMobile ? '44dvh' : 340,
              overflowY: 'auto',
              WebkitOverflowScrolling: 'touch',
              overscrollBehaviorY: 'contain',
              backdropFilter: isMobile ? 'none' : 'blur(20px)',
              WebkitBackdropFilter: isMobile ? 'none' : 'blur(20px)',
              boxShadow: isMobile
                ? '0 14px 36px rgba(0, 0, 0, 0.76)'
                : '0 24px 60px rgba(0, 0, 0, 0.78)',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            {loadingArchiveWindow && (
              <div
                style={{
                  fontSize: 11.5,
                  color: '#fde68a',
                  padding: '6px 10px',
                  borderRadius: 10,
                  background: 'rgba(251, 191, 36, 0.12)',
                  border: '1px solid rgba(251, 191, 36, 0.28)',
                }}
              >
                Loading historical DAG window…
              </div>
            )}

            {results.length === 0 ? (
              <div
                style={{
                  padding: '18px 14px',
                  textAlign: 'center',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 8,
                  color: 'rgba(255, 247, 237, 0.65)',
                  fontSize: 12.5,
                }}
              >
                <span>
                  {isSearchingServer
                    ? 'Searching indexed chat history…'
                    : query.trim()
                      ? `No matches for "${query.trim()}"${filter !== 'all' ? ` in ${filter}` : ''}.`
                      : `No ${filter} found in this chat yet.`}
                </span>
                {filter !== 'all' && query.trim() && (
                  <button
                    type="button"
                    onClick={() => onFilterChange('all')}
                    style={{
                      background: 'rgba(255, 148, 41, 0.18)',
                      border: '1px solid rgba(255, 148, 41, 0.42)',
                      color: '#fed7aa',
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
                    role="button"
                    tabIndex={0}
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
                      borderRadius: 12,
                      cursor: 'pointer',
                      background: isSelected
                        ? 'rgba(255, 148, 41, 0.16)'
                        : 'rgba(255, 247, 237, 0.03)',
                      border: isSelected
                        ? '1px solid rgba(253, 186, 116, 0.5)'
                        : '1px solid rgba(255, 247, 237, 0.08)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 5,
                      textAlign: 'left',
                      transition: 'background 0.14s ease, border-color 0.14s ease',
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
                                  ? 'rgba(255, 247, 237, 0.62)'
                                  : 'rgba(253, 186, 116, 0.85)',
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
                              background: 'rgba(129, 140, 248, 0.16)',
                              border: '1px solid rgba(129, 140, 248, 0.36)',
                              color: '#c7d2fe',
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
                          color: '#fff7ed',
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
                          ? 'rgba(255, 247, 237, 0.78)'
                          : 'rgba(255, 247, 237, 0.92)',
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
                              color: '#fde68a',
                              background: 'rgba(251, 191, 36, 0.1)',
                              border: '1px solid rgba(251, 191, 36, 0.24)',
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
        )}
      </div>
    );
  }
);

export default React.memo(ChatSearchOverlay);
