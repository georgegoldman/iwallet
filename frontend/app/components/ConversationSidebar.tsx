'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import IWalletLogo from './IWalletLogo';
import {
  groupConversationsByRecency,
  isEmptyDraftConversation,
  type ChatConversationMeta,
} from '../lib/chatConversations';
import {
  getStudioTheme,
  type StudioThemeMode,
} from '../lib/studioTheme';

export interface ConversationSidebarProps {
  isOpen: boolean;
  isMobile: boolean;
  themeMode: StudioThemeMode;
  conversations: ChatConversationMeta[];
  activeConversationId: string;
  agentDisplayName?: string;
  userDisplayName?: string;
  userHandle?: string;
  userAvatarUrl?: string | null;
  totalBalanceLabel?: string;
  totalBalanceLoading?: boolean;
  onSelect: (conversationId: string) => void;
  onCreateNew: () => void;
  onOpenSearch?: () => void;
  onRename: (conversationId: string, nextTitle: string) => void;
  onTogglePin: (conversationId: string) => void;
  onDelete: (conversationId: string) => void;
  onOpenPortfolio?: () => void;
  onOpenDeposit?: () => void;
  onOpenLiveWireWatchers?: () => void;
  onOpenBets?: () => void;
  onOpenPerps?: () => void;
  onOpenSettings: (tab?: 'profile' | 'voice' | 'vault' | 'watchers' | 'treasury' | 'memory' | 'security') => void;
  onClose: () => void;
}

export default function ConversationSidebar({
  isOpen,
  isMobile,
  themeMode,
  conversations,
  activeConversationId,
  agentDisplayName,
  userDisplayName,
  userHandle,
  userAvatarUrl,
  totalBalanceLabel,
  totalBalanceLoading = false,
  onSelect,
  onCreateNew,
  onOpenSearch,
  onRename,
  onTogglePin,
  onDelete,
  onOpenPortfolio,
  onOpenDeposit,
  onOpenLiveWireWatchers,
  onOpenBets,
  onOpenPerps,
  onOpenSettings,
  onClose,
}: ConversationSidebarProps) {
  const theme = getStudioTheme(themeMode);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [hoveredNavId, setHoveredNavId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [mobileMenuId, setMobileMenuId] = useState<string | null>(null);
  const editInputRef = useRef<HTMLInputElement | null>(null);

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
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !isMobile) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !editingId) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, isMobile, editingId, onClose]);

  // Gemini-style ephemeral New Chat: never show empty untouched draft rows in the sidebar list
  const visibleConversations = useMemo(
    () => conversations.filter((c) => !isEmptyDraftConversation(c)),
    [conversations]
  );

  const groups = useMemo(() => groupConversationsByRecency(visibleConversations), [visibleConversations]);
  const showDateSubheaders = groups.length > 1 || (groups[0]?.label === 'Pinned');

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

  const displayAccountName = userDisplayName || userHandle || 'Account';
  const accountInitial = (displayAccountName.replace(/^@/, '')[0] || 'U').toUpperCase();

  const panelContent = (
    <div
      style={{
        width: isMobile ? 'min(316px, 85vw)' : 256,
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        background: isMobile ? (theme.isDark ? '#101115' : '#ffffff') : theme.sidebarBg,
        borderRight: `1px solid ${theme.sidebarBorder}`,
        borderRadius: isMobile ? '0 22px 22px 0' : 0,
        boxSizing: 'border-box',
        padding: isMobile
          ? 'calc(14px + env(safe-area-inset-top, 0px)) 14px calc(14px + env(safe-area-inset-bottom, 0px))'
          : '12px 10px 10px',
        color: theme.textPrimary,
        overflow: 'hidden',
        transition: 'background 0.2s ease, border-color 0.2s ease, color 0.2s ease',
      }}
    >
      {/* Kimi Top Row: Crisp Brand Mark + Sidebar Toggle */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '2px 6px 10px',
          flexShrink: 0,
        }}
      >
        <button
          type="button"
          onClick={() => {
            onCreateNew();
            if (isMobile) onClose();
          }}
          title="iWallet Studio"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            background: 'transparent',
            border: 'none',
            padding: 0,
            cursor: 'pointer',
            color: theme.textPrimary,
          }}
        >
          <IWalletLogo variant="mark" size={16} title="iWallet" />
          <span
            style={{
              fontSize: 14.5,
              fontWeight: 750,
              letterSpacing: '-0.03em',
            }}
          >
            iWallet
          </span>
        </button>

        <button
          type="button"
          onClick={onClose}
          title={isMobile ? 'Close menu' : 'Collapse sidebar (⌘B)'}
          aria-label={isMobile ? 'Close menu' : 'Collapse sidebar'}
          onMouseEnter={() => setHoveredNavId('__collapse__')}
          onMouseLeave={() => setHoveredNavId((p) => (p === '__collapse__' ? null : p))}
          style={{
            width: isMobile ? 34 : 30,
            height: isMobile ? 34 : 30,
            borderRadius: 9,
            border: isMobile ? `1px solid ${theme.sidebarBorder}` : 'none',
            background: hoveredNavId === '__collapse__' ? theme.sidebarHoverBg : 'transparent',
            color: theme.textSecondary,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            transition: 'background 0.14s ease, color 0.14s ease',
          }}
        >
          {isMobile ? (
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          ) : (
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.85"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="3" y="3" width="18" height="18" rx="3" />
              <line x1="9" y1="3" x2="9" y2="21" />
            </svg>
          )}
        </button>
      </div>

      {/* Slick Mobile Quick-Actions Dock inside Drawer (Deposit, Live Wire, Bets, Perps) */}
      {isMobile && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 7,
            padding: '2px 2px 12px',
            marginBottom: 8,
            borderBottom: `1px solid ${theme.sidebarBorder}`,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 7 }}>
            {onOpenDeposit && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenDeposit();
                }}
                style={{
                  minHeight: 38,
                  padding: '0 12px',
                  borderRadius: 11,
                  border: 'none',
                  background: theme.isDark ? '#f4f4f5' : '#0f1117',
                  color: theme.isDark ? '#0b0b0d' : '#ffffff',
                  fontSize: 12.5,
                  fontWeight: 680,
                  letterSpacing: '-0.01em',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  cursor: 'pointer',
                }}
              >
                <span>+ Deposit</span>
              </button>
            )}
            {onOpenLiveWireWatchers && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenLiveWireWatchers();
                }}
                style={{
                  minHeight: 38,
                  padding: '0 10px',
                  borderRadius: 11,
                  border: `1px solid ${theme.sidebarBorder}`,
                  background: theme.isDark ? 'rgba(255,255,255,0.04)' : '#f7f6f2',
                  color: theme.textPrimary,
                  fontSize: 12.5,
                  fontWeight: 620,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  cursor: 'pointer',
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    background: '#fb3401',
                    flexShrink: 0,
                  }}
                />
                <span>Watchers</span>
              </button>
            )}
          </div>

          {(onOpenBets || onOpenPerps) && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 7 }}>
              {onOpenBets && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenBets();
                  }}
                  style={{
                    minHeight: 34,
                    padding: '0 10px',
                    borderRadius: 10,
                    border: `1px solid ${theme.sidebarBorder}`,
                    background: 'transparent',
                    color: theme.textSecondary,
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Graded Bets
                </button>
              )}
              {onOpenPerps && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenPerps();
                  }}
                  style={{
                    minHeight: 34,
                    padding: '0 10px',
                    borderRadius: 10,
                    border: `1px solid ${theme.sidebarBorder}`,
                    background: 'transparent',
                    color: theme.textSecondary,
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Perps Desk
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Scrollable Kimi Rail: New Chat + Tools + Chats */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          overflowX: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          gap: 2,
          paddingRight: 2,
        }}
      >
        {/* New Chat Row (Exact Kimi borderless (+) row) */}
        <button
          type="button"
          onMouseEnter={() => setHoveredNavId('__new_chat__')}
          onMouseLeave={() => setHoveredNavId((p) => (p === '__new_chat__' ? null : p))}
          onClick={() => {
            onCreateNew();
            if (isMobile) onClose();
          }}
          style={{
            width: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 9,
            minHeight: isMobile ? 44 : undefined,
            padding: isMobile ? '10px 12px' : '8px 10px',
            borderRadius: 10,
            border: 'none',
            background: hoveredNavId === '__new_chat__' ? theme.sidebarHoverBg : 'transparent',
            color: theme.textPrimary,
            fontSize: isMobile ? 14.5 : 13.5,
            fontWeight: 550,
            cursor: 'pointer',
            textAlign: 'left',
            marginBottom: isMobile ? 4 : 2,
            transition: 'background 0.14s ease',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="9" />
              <line x1="12" y1="8" x2="12" y2="16" />
              <line x1="8" y1="12" x2="16" y2="12" />
            </svg>
            <span>New chat</span>
          </span>
          {!isMobile && (
            <span style={{ fontSize: 10.5, color: theme.textMuted, fontWeight: 450 }}>
              ⌘⇧O
            </span>
          )}
        </button>

        {/* Search Chats & Transactions Row (⌘K) inside Left Chat List Section */}
        {onOpenSearch && (
          <button
            type="button"
            onMouseDown={(e) => e.stopPropagation()}
            onMouseEnter={() => setHoveredNavId('__search_chats__')}
            onMouseLeave={() => setHoveredNavId((p) => (p === '__search_chats__' ? null : p))}
            onClick={() => {
              if (isMobile) onClose();
              onOpenSearch();
            }}
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 9,
              minHeight: isMobile ? 42 : undefined,
              padding: isMobile ? '9px 12px' : '7.5px 10px',
              borderRadius: 10,
              border: 'none',
              background: hoveredNavId === '__search_chats__' ? theme.sidebarHoverBg : 'transparent',
              color: theme.textPrimary,
              fontSize: isMobile ? 14 : 13.5,
              fontWeight: 520,
              cursor: 'pointer',
              textAlign: 'left',
              marginBottom: isMobile ? 4 : 2,
              transition: 'background 0.14s ease',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="7.5" />
                <line x1="20.5" y1="20.5" x2="16.4" y2="16.4" />
              </svg>
              <span>Search</span>
            </span>
            {!isMobile && (
              <span style={{ fontSize: 10.5, color: theme.textMuted, fontWeight: 450 }}>
                ⌘K
              </span>
            )}
          </button>
        )}

        {/* Chats Section Header (single Search lives cleanly above — no duplicate magnifying glass) */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '10px 10px 4px',
          }}
        >
          <span
            style={{
              fontSize: 11.5,
              fontWeight: 550,
              color: theme.textMuted,
            }}
          >
            Chats
          </span>
        </div>

        {/* Titled Conversation Rows */}
        {groups.length === 0 ? (
          <div
            style={{
              padding: '8px 10px',
              fontSize: 12,
              color: theme.textMuted,
              lineHeight: 1.45,
            }}
          >
            Your titled conversations appear here.
          </div>
        ) : (
          groups.map((group) => (
            <div key={group.label} style={{ display: 'flex', flexDirection: 'column', gap: 1, marginBottom: 4 }}>
              {showDateSubheaders && (
                <div
                  style={{
                    fontSize: 10.5,
                    fontWeight: 600,
                    color: theme.textMuted,
                    padding: '6px 10px 2px',
                    opacity: 0.85,
                  }}
                >
                  {group.label}
                </div>
              )}
              {group.items.map((conv) => {
                const isActive = conv.id === activeConversationId;
                const isHovered = hoveredId === conv.id;
                const isEditing = editingId === conv.id;
                const isConfirmingDelete = confirmDeleteId === conv.id;
                const isMobileActionsOpen = isMobile && mobileMenuId === conv.id;
                const showActions =
                  !isEditing && !isConfirmingDelete && (isMobile ? isMobileActionsOpen : isHovered);

                return (
                  <div
                    key={conv.id}
                    onMouseEnter={() => setHoveredId(conv.id)}
                    onMouseLeave={() => {
                      setHoveredId((prev) => (prev === conv.id ? null : prev));
                      if (confirmDeleteId === conv.id) setConfirmDeleteId(null);
                    }}
                    style={{
                      position: 'relative',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4,
                      minHeight: isMobile ? 42 : 34,
                      padding: isEditing ? '3px 6px' : isMobile ? '6px 10px' : '5px 10px',
                      borderRadius: 9,
                      background: isActive
                        ? theme.sidebarActiveBg
                        : isHovered
                          ? theme.sidebarHoverBg
                          : 'transparent',
                      transition: 'background 0.13s ease',
                    }}
                  >
                    {isEditing ? (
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
                          flex: 1,
                          minWidth: 0,
                          padding: '4px 7px',
                          borderRadius: 7,
                          background: theme.composerBg,
                          border: `1px solid ${theme.accent}`,
                          color: theme.textPrimary,
                          fontSize: 12.5,
                          outline: 'none',
                        }}
                      />
                    ) : isConfirmingDelete ? (
                      <div
                        style={{
                          flex: 1,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          fontSize: 11.5,
                        }}
                      >
                        <span style={{ color: '#e11d48', fontWeight: 600 }}>Delete?</span>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmDeleteId(null);
                              onDelete(conv.id);
                            }}
                            style={{
                              padding: '2px 8px',
                              borderRadius: 6,
                              background: '#e11d48',
                              border: 'none',
                              color: '#ffffff',
                              fontSize: 11,
                              fontWeight: 600,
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
                              padding: '2px 7px',
                              borderRadius: 6,
                              background: theme.sidebarHoverBg,
                              border: 'none',
                              color: theme.textSecondary,
                              fontSize: 11,
                              cursor: 'pointer',
                            }}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            onSelect(conv.id);
                            if (isMobile) onClose();
                          }}
                          onDoubleClick={() => startRename(conv)}
                          title={
                            conv.lastMessagePreview
                              ? `${conv.title}\n${conv.lastMessagePreview}`
                              : conv.title
                          }
                          style={{
                            flex: 1,
                            minWidth: 0,
                            background: 'transparent',
                            border: 'none',
                            padding: isMobile ? '4px 0' : 0,
                            margin: 0,
                            textAlign: 'left',
                            color: isActive ? theme.textPrimary : theme.textSecondary,
                            fontSize: isMobile ? 14 : 13,
                            fontWeight: isActive ? 600 : 450,
                            lineHeight: 1.35,
                            cursor: 'pointer',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {conv.title}
                        </button>

                        {isMobile && !showActions && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setMobileMenuId(conv.id);
                            }}
                            aria-label="Conversation options"
                            style={{
                              width: 32,
                              height: 32,
                              borderRadius: 8,
                              border: 'none',
                              background: 'transparent',
                              color: theme.textMuted,
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              cursor: 'pointer',
                              flexShrink: 0,
                              padding: 0,
                            }}
                          >
                            <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                              <circle cx="5" cy="12" r="1.75" />
                              <circle cx="12" cy="12" r="1.75" />
                              <circle cx="19" cy="12" r="1.75" />
                            </svg>
                          </button>
                        )}

                        {showActions && (
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: isMobile ? 2 : 1, flexShrink: 0 }}>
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
                                width: isMobile ? 32 : 22,
                                height: isMobile ? 32 : 22,
                                borderRadius: isMobile ? 8 : 6,
                                border: 'none',
                                background: 'transparent',
                                color: conv.pinned ? theme.accent : theme.textMuted,
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                padding: 0,
                              }}
                            >
                              <svg width={isMobile ? '14' : '11.5'} height={isMobile ? '14' : '11.5'} viewBox="0 0 24 24" fill={conv.pinned ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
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
                                width: isMobile ? 32 : 22,
                                height: isMobile ? 32 : 22,
                                borderRadius: isMobile ? 8 : 6,
                                border: 'none',
                                background: 'transparent',
                                color: theme.textMuted,
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                padding: 0,
                              }}
                            >
                              <svg width={isMobile ? '14' : '11.5'} height={isMobile ? '14' : '11.5'} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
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
                                width: isMobile ? 32 : 22,
                                height: isMobile ? 32 : 22,
                                borderRadius: isMobile ? 8 : 6,
                                border: 'none',
                                background: 'transparent',
                                color: theme.textMuted,
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                padding: 0,
                              }}
                            >
                              <svg width={isMobile ? '14' : '11.5'} height={isMobile ? '14' : '11.5'} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <polyline points="3 6 5 6 21 6" />
                                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                              </svg>
                            </button>
                            {isMobile && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setMobileMenuId(null);
                                }}
                                aria-label="Close options"
                                style={{
                                  width: 28,
                                  height: 32,
                                  borderRadius: 8,
                                  border: 'none',
                                  background: 'transparent',
                                  color: theme.textMuted,
                                  cursor: 'pointer',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  padding: 0,
                                  fontSize: 13,
                                }}
                              >
                                ✕
                              </button>
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>

      {/* Clean Hairline Account & Theme Footer */}
      <div
        style={{
          flexShrink: 0,
          marginTop: 6,
          paddingTop: 10,
          borderTop: `1px solid ${theme.sidebarBorder}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
        }}
      >
        {/* Left/Main Area: User + Total Balance -> Opens Portfolio Modal */}
        <button
          type="button"
          onClick={() => {
            if (onOpenPortfolio) {
              onOpenPortfolio();
            }
            if (isMobile) onClose();
          }}
          onMouseEnter={() => setHoveredNavId('__account__')}
          onMouseLeave={() => setHoveredNavId((prev) => (prev === '__account__' ? null : prev))}
          title="View portfolio balance & assets"
          style={{
            flex: 1,
            minWidth: 0,
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            minHeight: isMobile ? 48 : undefined,
            padding: isMobile ? '9px 10px' : '6px 8px',
            borderRadius: 10,
            border: 'none',
            background: hoveredNavId === '__account__' ? theme.sidebarHoverBg : 'transparent',
            cursor: 'pointer',
            textAlign: 'left',
            transition: 'background-color 0.14s ease',
          }}
        >
          {userAvatarUrl ? (
            <img
              src={userAvatarUrl}
              alt={displayAccountName}
              className="iw-shimmer"
              style={{
                width: isMobile ? 30 : 28,
                height: isMobile ? 30 : 28,
                borderRadius: '50%',
                objectFit: 'cover',
                flexShrink: 0,
              }}
            />
          ) : (
            <span
              style={{
                width: isMobile ? 30 : 28,
                height: isMobile ? 30 : 28,
                borderRadius: '50%',
                background: theme.isDark ? 'rgba(255, 255, 255, 0.14)' : '#111827',
                color: '#ffffff',
                fontSize: isMobile ? 12.5 : 11.5,
                fontWeight: 650,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              {accountInitial}
            </span>
          )}
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, minWidth: 0 }}>
              <span
                style={{
                  fontSize: 13,
                  fontWeight: 600,
                  color: theme.textPrimary,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {displayAccountName}
              </span>
              {totalBalanceLoading && !totalBalanceLabel ? (
                <span className="iw-shimmer" style={{ width: 42, height: 12, borderRadius: 4, flexShrink: 0 }} />
              ) : totalBalanceLabel ? (
                <span
                  style={{
                    fontSize: 11.5,
                    fontWeight: 700,
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    color: theme.isDark ? '#f4f4f5' : '#0f1117',
                    background: theme.isDark ? 'rgba(255, 255, 255, 0.08)' : '#f2f0ea',
                    padding: '1.5px 6px',
                    borderRadius: 6,
                    flexShrink: 0,
                  }}
                >
                  {totalBalanceLabel}
                </span>
              ) : null}
            </div>
            {userHandle && (
              <span
                style={{
                  fontSize: 10.5,
                  color: theme.textMuted,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {userHandle}
              </span>
            )}
          </div>
        </button>

        {/* Exclusive Settings Gear Button -> Opens Settings */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpenSettings('profile');
            if (isMobile) onClose();
          }}
          onMouseEnter={() => setHoveredNavId('__settings_gear__')}
          onMouseLeave={() => setHoveredNavId((prev) => (prev === '__settings_gear__' ? null : prev))}
          title="Settings"
          aria-label="Open Settings"
          style={{
            width: isMobile ? 38 : 32,
            height: isMobile ? 38 : 32,
            borderRadius: 9,
            border: 'none',
            background: hoveredNavId === '__settings_gear__' ? theme.sidebarHoverBg : 'transparent',
            color: hoveredNavId === '__settings_gear__' ? theme.textPrimary : theme.textMuted,
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            transition: 'background-color 0.14s ease, color 0.14s ease',
          }}
        >
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </div>
    </div>
  );

  if (isMobile) {
    if (!isOpen || typeof document === 'undefined') return null;
    return createPortal(
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Navigation and conversations"
        style={{
          position: 'fixed',
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
          width: '100vw',
          height: '100dvh',
          zIndex: 99980,
          display: 'flex',
        }}
      >
        <style>{`
          @keyframes iwDrawerBackdropIn {
            from { opacity: 0; }
            to { opacity: 1; }
          }
          @keyframes iwDrawerSlideIn {
            from { transform: translate3d(-100%, 0, 0); }
            to { transform: translate3d(0, 0, 0); }
          }
        `}</style>
        <div
          onClick={onClose}
          style={{
            position: 'absolute',
            inset: 0,
            background: theme.isDark ? 'rgba(4, 5, 8, 0.68)' : 'rgba(15, 23, 42, 0.36)',
            backdropFilter: 'blur(12px)',
            WebkitBackdropFilter: 'blur(12px)',
            animation: 'iwDrawerBackdropIn 0.2s ease both',
          }}
        />
        <div
          style={{
            position: 'relative',
            zIndex: 1,
            height: '100%',
            boxShadow: theme.isDark
              ? '18px 0 48px rgba(0, 0, 0, 0.68)'
              : '18px 0 48px rgba(15, 23, 42, 0.18)',
            animation: 'iwDrawerSlideIn 0.26s cubic-bezier(0.22, 1, 0.36, 1) both',
          }}
        >
          {panelContent}
        </div>
      </div>,
      document.body
    );
  }

  return (
    <aside
      aria-label="Navigation and conversations"
      aria-hidden={!isOpen}
      style={{
        width: isOpen ? 256 : 0,
        minWidth: 0,
        height: '100%',
        flexShrink: 0,
        overflow: 'hidden',
        opacity: isOpen ? 1 : 0,
        pointerEvents: isOpen ? 'auto' : 'none',
        transition: 'width 0.22s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.16s ease',
        zIndex: 35,
      }}
    >
      {panelContent}
    </aside>
  );
}
