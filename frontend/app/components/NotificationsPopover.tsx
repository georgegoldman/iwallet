'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { getBackendBaseUrl } from '../lib/googleAuth';
import type { SystemAlertSocketPayload } from '../lib/useVaultEventsSocket';
import { useStudioTheme } from '../providers';
import { ShimmerBar } from './ShimmerSkeleton';

export interface NotificationInboxItem extends SystemAlertSocketPayload {
  read?: boolean;
}

export interface NotificationsPopoverProps {
  open: boolean;
  onClose: () => void;
  items: NotificationInboxItem[];
  unreadCount: number;
  onMarkRead: (id: string) => void;
  onMarkAllRead: () => void;
  onDismissItem: (id: string) => void;
  onClearAll: () => void;
  onInspectInChat?: (prompt: string) => void;
  onOpenTreasury?: () => void;
  onOpenWatchersSettings?: () => void;
  isMobile?: boolean;
}

const MD_LINK_RE = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;

function renderSafeMarkdownLine(line: string, linkColor: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  const re = new RegExp(MD_LINK_RE.source, 'g');
  let keyIdx = 0;

  while ((match = re.exec(line)) !== null) {
    if (match.index > lastIdx) {
      nodes.push(line.slice(lastIdx, match.index));
    }
    const label = match[1];
    const href = match[2];
    nodes.push(
      <a
        key={`lnk-${keyIdx++}`}
        href={href}
        target="_blank"
        rel="noreferrer"
        style={{
          color: linkColor,
          textDecoration: 'underline',
          fontWeight: 600,
        }}
      >
        {label}
      </a>
    );
    lastIdx = match.index + match[0].length;
  }

  if (lastIdx < line.length) {
    nodes.push(line.slice(lastIdx));
  }
  return nodes;
}

function humanizeRejectReason(code: string, fallbackReason: string): string {
  const upper = String(code || '').toUpperCase();
  if (upper.includes('MINT_AUTHORITY')) return 'Mint authority still live';
  if (upper.includes('FREEZE_AUTHORITY')) return 'Freeze authority still active';
  if (upper.includes('TOKEN_2022') || upper.includes('DELEGATE')) {
    return 'Risky token extension permissions';
  }
  if (upper.includes('ONE_SIDED_SELL_LOCK')) return 'One-sided buys (possible sell lock)';
  if (upper.includes('SPOOFED_RESERVE')) return 'Unusual reserve depth vs trading volume';
  if (upper.includes('WASH_TRADING')) return 'Too few unique traders in recent activity';
  if (upper.includes('LOW_LIQUIDITY')) return 'Thin pool liquidity';
  if (upper.includes('LOW_VOLUME')) return 'Low 24h trading volume';
  return fallbackReason || 'Filtered out by your safety rules';
}

type InboxFilter = 'all' | 'spike_alert' | 'daily_brief' | 'treasury_alert' | 'system_notice';

export default function NotificationsPopover({
  open,
  onClose,
  items,
  unreadCount,
  onMarkRead,
  onMarkAllRead,
  onDismissItem,
  onClearAll,
  onInspectInChat,
  onOpenTreasury,
  onOpenWatchersSettings,
  isMobile = false,
}: NotificationsPopoverProps) {
  const { theme } = useStudioTheme();
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [watchersAnyActive, setWatchersAnyActive] = useState<boolean>(true);
  const [watchersLoading, setWatchersLoading] = useState<boolean>(false);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setWatchersLoading(true);
    void Promise.allSettled([
      fetch(`${getBackendBaseUrl()}/api/sui/guard/watchers/status`).then((r) => (r.ok ? r.json() : null)),
      fetch(`${getBackendBaseUrl()}/api/solana/watchers/status`).then((r) => (r.ok ? r.json() : null)),
    ])
      .then((results) => {
        if (cancelled) return;
        const any = results.some(
          (r) => r.status === 'fulfilled' && r.value && Boolean(r.value.anyActive)
        );
        setWatchersAnyActive(any);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setWatchersLoading(false);
      });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  const filteredItems = useMemo(() => {
    if (filter === 'all') return items;
    return items.filter((item) => item.kind === filter);
  }, [items, filter]);

  const counts = useMemo(
    () => ({
      all: items.length,
      spike_alert: items.filter((i) => i.kind === 'spike_alert').length,
      daily_brief: items.filter((i) => i.kind === 'daily_brief').length,
      treasury_alert: items.filter((i) => i.kind === 'treasury_alert').length,
      system_notice: items.filter((i) => i.kind === 'system_notice').length,
    }),
    [items]
  );

  if (!open) return null;

  const panelBg = theme.isDark ? 'rgba(15, 16, 20, 0.98)' : 'rgba(255, 255, 255, 0.99)';
  const cardBorder = theme.isDark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(15, 17, 23, 0.09)';
  const subtleBg = theme.isDark ? '#181a20' : '#f8f9fb';
  const subtleBorder = theme.isDark ? 'rgba(255, 255, 255, 0.08)' : '#eceef2';
  const emeraldBg = theme.isDark ? 'rgba(16, 185, 129, 0.12)' : '#ecfdf5';
  const emeraldText = theme.isDark ? '#6ee7b7' : '#059669';
  const vermilionBg = theme.isDark ? 'rgba(251, 52, 1, 0.14)' : '#fff1ec';
  const vermilionBorder = theme.isDark ? 'rgba(251, 52, 1, 0.32)' : 'rgba(251, 52, 1, 0.24)';
  const vermilionText = theme.isDark ? '#ff8d69' : '#d42b00';
  const linkColor = theme.isDark ? '#ff8d69' : '#c2410c';

  const filterPillStyle = (active: boolean): React.CSSProperties => ({
    padding: '4px 10px',
    borderRadius: 999,
    fontSize: 11,
    fontWeight: active ? 650 : 500,
    cursor: 'pointer',
    border: active
      ? `1px solid ${theme.isDark ? 'rgba(255,255,255,0.20)' : '#0f1117'}`
      : '1px solid transparent',
    background: active ? (theme.isDark ? '#262830' : '#0f1117') : 'transparent',
    color: active ? '#ffffff' : theme.textSecondary,
    whiteSpace: 'nowrap',
  });

  const hasMultipleFilters =
    counts.daily_brief > 0 ||
    counts.spike_alert > 0 ||
    counts.treasury_alert > 0 ||
    counts.system_notice > 0;

  return (
    <>
      <div
        onClick={onClose}
        aria-hidden="true"
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 94,
          background: isMobile ? 'rgba(0, 0, 0, 0.34)' : 'transparent',
        }}
      />

      <div
        ref={panelRef}
        role="dialog"
        aria-label="Notifications"
        style={{
          position: 'fixed',
          top: isMobile ? 58 : 64,
          right: isMobile ? 10 : 20,
          left: isMobile ? 10 : 'auto',
          width: isMobile ? 'auto' : 408,
          maxWidth: isMobile ? '100%' : 'calc(100vw - 32px)',
          maxHeight: isMobile ? 'calc(100vh - 76px)' : 'min(76vh, 620px)',
          zIndex: 95,
          background: panelBg,
          border: `1px solid ${cardBorder}`,
          borderRadius: 18,
          boxShadow: theme.isDark
            ? '0 22px 56px rgba(0, 0, 0, 0.62)'
            : '0 20px 50px rgba(15, 17, 23, 0.12), 0 4px 14px rgba(15, 17, 23, 0.05)',
          backdropFilter: 'blur(16px)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {/* Minimalist Header */}
        <div
          style={{
            padding: '13px 14px 11px 16px',
            borderBottom: `1px solid ${cardBorder}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              style={{
                fontSize: 14,
                fontWeight: 700,
                color: theme.textPrimary,
                letterSpacing: '-0.015em',
              }}
            >
              Notifications
            </span>
            {unreadCount > 0 && (
              <span
                style={{
                  padding: '1px 7px',
                  borderRadius: 999,
                  background: '#fb3401',
                  color: '#ffffff',
                  fontSize: 10,
                  fontWeight: 700,
                }}
              >
                {unreadCount}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {unreadCount > 0 && (
              <button
                type="button"
                onClick={onMarkAllRead}
                style={{
                  padding: '4px 8px',
                  borderRadius: 8,
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                  background: 'transparent',
                  border: 'none',
                  color: theme.textSecondary,
                }}
              >
                Mark read
              </button>
            )}
            {items.length > 0 && (
              <button
                type="button"
                onClick={onClearAll}
                style={{
                  padding: '4px 8px',
                  borderRadius: 8,
                  fontSize: 11,
                  fontWeight: 550,
                  cursor: 'pointer',
                  background: 'transparent',
                  border: 'none',
                  color: theme.textMuted,
                }}
              >
                Clear
              </button>
            )}
            {onOpenWatchersSettings && (
              <button
                type="button"
                onClick={() => {
                  onOpenWatchersSettings();
                  onClose();
                }}
                aria-label="Watcher settings"
                title="Manage watchers in Settings"
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 8,
                  border: 'none',
                  background: 'transparent',
                  color: theme.textSecondary,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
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
                  <line x1="4" y1="21" x2="4" y2="14" />
                  <line x1="4" y1="10" x2="4" y2="3" />
                  <line x1="12" y1="21" x2="12" y2="12" />
                  <line x1="12" y1="8" x2="12" y2="3" />
                  <line x1="20" y1="21" x2="20" y2="16" />
                  <line x1="20" y1="12" x2="20" y2="3" />
                  <line x1="1" y1="14" x2="7" y2="14" />
                  <line x1="9" y1="8" x2="15" y2="8" />
                  <line x1="17" y1="16" x2="23" y2="16" />
                </svg>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close notifications"
              style={{
                width: 28,
                height: 28,
                borderRadius: 8,
                border: 'none',
                background: 'transparent',
                color: theme.textMuted,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.1"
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

        {/* Filter Pills (compact, shown only when there are items) */}
        {hasMultipleFilters && (
          <div
            style={{
              padding: '7px 12px',
              borderBottom: `1px solid ${cardBorder}`,
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              overflowX: 'auto',
              flexShrink: 0,
            }}
          >
            <button
              type="button"
              onClick={() => setFilter('all')}
              style={filterPillStyle(filter === 'all')}
            >
              All ({counts.all})
            </button>
            {counts.spike_alert > 0 && (
              <button
                type="button"
                onClick={() => setFilter('spike_alert')}
                style={filterPillStyle(filter === 'spike_alert')}
              >
                Price Moves ({counts.spike_alert})
              </button>
            )}
            {counts.daily_brief > 0 && (
              <button
                type="button"
                onClick={() => setFilter('daily_brief')}
                style={filterPillStyle(filter === 'daily_brief')}
              >
                Pools ({counts.daily_brief})
              </button>
            )}
            {counts.treasury_alert > 0 && (
              <button
                type="button"
                onClick={() => setFilter('treasury_alert')}
                style={filterPillStyle(filter === 'treasury_alert')}
              >
                Treasury ({counts.treasury_alert})
              </button>
            )}
            {counts.system_notice > 0 && (
              <button
                type="button"
                onClick={() => setFilter('system_notice')}
                style={filterPillStyle(filter === 'system_notice')}
              >
                Vault ({counts.system_notice})
              </button>
            )}
          </div>
        )}

        {/* Scrollable Notification Feed */}
        <div
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: '10px 12px',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          {filteredItems.length === 0 ? (
            <div
              style={{
                padding: '32px 18px',
                textAlign: 'center',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <div style={{ fontSize: 13.5, fontWeight: 650, color: theme.textPrimary }}>
                All caught up
              </div>
              <div style={{ fontSize: 12, color: theme.textMuted, lineHeight: 1.45, maxWidth: 260 }}>
                Price moves, screened pool briefs, and vault updates appear here automatically.
              </div>
            </div>
          ) : (
            filteredItems.map((item) => {
              const isUnread = !item.read;
              const isSpike = item.kind === 'spike_alert';
              const isTreasury = item.kind === 'treasury_alert';
              const isVault = item.kind === 'system_notice';
              const isExpanded = Boolean(expandedIds[item.id]);

              const badgeBg =
                isSpike || isTreasury
                  ? vermilionBg
                  : isVault
                    ? theme.isDark
                      ? 'rgba(59, 130, 246, 0.16)'
                      : '#eff6ff'
                    : emeraldBg;
              const badgeColor =
                isSpike || isTreasury
                  ? vermilionText
                  : isVault
                    ? theme.isDark
                      ? '#93c5fd'
                      : '#1d4ed8'
                    : emeraldText;
              const itemChain: 'sui' | 'solana' =
                item.chain || (String(item.source || '').startsWith('sui_') || isVault ? 'sui' : 'solana');
              const badgeLabel = isSpike
                ? `${itemChain.toUpperCase()} · PRICE MOVE`
                : isTreasury
                  ? `${itemChain.toUpperCase()} · TREASURY`
                  : isVault
                    ? 'SUI · VAULT'
                    : `${itemChain.toUpperCase()} · POOL SCOUT`;

              return (
                <div
                  key={item.id}
                  onClick={() => {
                    if (isUnread) onMarkRead(item.id);
                  }}
                  style={{
                    background: isUnread
                      ? theme.isDark
                        ? 'rgba(251, 52, 1, 0.06)'
                        : '#fffaf8'
                      : subtleBg,
                    border: `1px solid ${isUnread ? vermilionBorder : subtleBorder}`,
                    borderRadius: 13,
                    padding: '10px 12px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 5,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      {isUnread && (
                        <span
                          style={{
                            width: 6,
                            height: 6,
                            borderRadius: '50%',
                            background: '#fb3401',
                            flexShrink: 0,
                          }}
                        />
                      )}
                      <span
                        style={{
                          padding: '2px 7px',
                          borderRadius: 999,
                          background: badgeBg,
                          color: badgeColor,
                          fontSize: 9.5,
                          fontWeight: 700,
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                          letterSpacing: '0.04em',
                        }}
                      >
                        {badgeLabel}
                      </span>
                      <span
                        style={{
                          fontSize: 10.5,
                          color: theme.textMuted,
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                        }}
                      >
                        {new Date(item.createdAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDismissItem(item.id);
                      }}
                      aria-label="Remove notification"
                      style={{
                        width: 22,
                        height: 22,
                        borderRadius: 6,
                        border: 'none',
                        background: 'transparent',
                        color: theme.textMuted,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      ×
                    </button>
                  </div>

                  <div style={{ fontSize: 12.6, fontWeight: 650, color: theme.textPrimary, lineHeight: 1.35 }}>
                    {item.title}
                  </div>
                  <div style={{ fontSize: 11.6, color: theme.textSecondary, lineHeight: 1.45 }}>
                    {item.summary}
                  </div>

                  {isExpanded && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 2 }}>
                      {item.body && (
                        <div
                          style={{
                            padding: '8px 10px',
                            borderRadius: 10,
                            background: theme.isDark ? 'rgba(0,0,0,0.34)' : '#ffffff',
                            border: `1px solid ${cardBorder}`,
                            fontSize: 11.2,
                            color: theme.textPrimary,
                            lineHeight: 1.5,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 4,
                          }}
                        >
                          {item.body
                            .split('\n')
                            .map((l) => l.trim())
                            .filter(Boolean)
                            .map((line, i) => (
                              <div key={i}>{renderSafeMarkdownLine(line, linkColor)}</div>
                            ))}
                        </div>
                      )}

                      {Array.isArray(item.rejectedReasons) && item.rejectedReasons.length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <div
                            style={{
                              fontSize: 10,
                              fontWeight: 650,
                              letterSpacing: '0.05em',
                              textTransform: 'uppercase',
                              color: theme.textMuted,
                            }}
                          >
                            Filtered out ({item.rejectedCount ?? item.rejectedReasons.length})
                          </div>
                          {item.rejectedReasons.map((r, idx) => (
                            <div
                              key={`${r.poolUrl}-${r.code}-${idx}`}
                              style={{
                                background: theme.isDark ? 'rgba(255,255,255,0.03)' : '#ffffff',
                                border: `1px solid ${subtleBorder}`,
                                borderRadius: 9,
                                padding: '6px 9px',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 8,
                              }}
                            >
                              <div style={{ minWidth: 0 }}>
                                <a
                                  href={r.poolUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  onClick={(e) => e.stopPropagation()}
                                  style={{
                                    fontSize: 11.2,
                                    color: theme.textMuted,
                                    fontWeight: 600,
                                    textDecoration: 'line-through',
                                  }}
                                >
                                  {r.name}
                                </a>
                                <div style={{ fontSize: 10.5, color: theme.textSecondary }}>
                                  {humanizeRejectReason(r.code, r.reason)}
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 2 }}>
                    {item.body && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (isUnread) onMarkRead(item.id);
                          setExpandedIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }));
                        }}
                        style={{
                          padding: '3px 9px',
                          borderRadius: 999,
                          fontSize: 11,
                          fontWeight: 600,
                          cursor: 'pointer',
                          background: theme.isDark ? 'rgba(255,255,255,0.06)' : '#ffffff',
                          border: `1px solid ${cardBorder}`,
                          color: theme.textPrimary,
                        }}
                      >
                        {isExpanded ? 'Hide' : 'Details'}
                      </button>
                    )}
                    {isTreasury && onOpenTreasury && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (isUnread) onMarkRead(item.id);
                          onOpenTreasury();
                          onClose();
                        }}
                        style={{
                          padding: '3px 9px',
                          borderRadius: 999,
                          fontSize: 11,
                          fontWeight: 650,
                          cursor: 'pointer',
                          background: '#0f1117',
                          border: '1px solid #0f1117',
                          color: '#ffffff',
                        }}
                      >
                        Review Proposal
                      </button>
                    )}
                    {isSpike && item.symbol && onInspectInChat && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (isUnread) onMarkRead(item.id);
                          onInspectInChat(
                            itemChain === 'sui'
                              ? `Why did ${item.symbol} move on Sui? Include sector moves, DEX order flow, and new Sui pool activity.`
                              : `Why did ${item.symbol} move on Solana? Include AI coin insights, category moves, and new pool activity.`
                          );
                          onClose();
                        }}
                        style={{
                          padding: '3px 9px',
                          borderRadius: 999,
                          fontSize: 11,
                          fontWeight: 650,
                          cursor: 'pointer',
                          background: '#fb3401',
                          border: '1px solid #fb3401',
                          color: '#ffffff',
                        }}
                      >
                        Why did it move?
                      </button>
                    )}
                    {item.primaryUrl && (
                      <a
                        href={item.primaryUrl}
                        target="_blank"
                        rel="noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          color: linkColor,
                          textDecoration: 'underline',
                        }}
                      >
                        Source ↗
                      </a>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Quiet 1-Line Minimalist Footer */}
        <div
          style={{
            padding: '9px 14px',
            borderTop: `1px solid ${cardBorder}`,
            fontSize: 11,
            color: theme.textMuted,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            flexShrink: 0,
          }}
        >
          {watchersLoading ? (
            <ShimmerBar width={132} height={11} radius={999} />
          ) : (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: watchersAnyActive ? '#10b981' : theme.textMuted,
                }}
              />
              <span>{watchersAnyActive ? 'Watching in background' : 'Watchers paused'}</span>
            </span>
          )}
          {onOpenWatchersSettings && (
            <button
              type="button"
              onClick={() => {
                onOpenWatchersSettings();
                onClose();
              }}
              style={{
                border: 'none',
                background: 'transparent',
                padding: 0,
                fontSize: 11,
                fontWeight: 600,
                color: theme.textSecondary,
                cursor: 'pointer',
              }}
            >
              Manage in Settings →
            </button>
          )}
        </div>
      </div>
    </>
  );
}
