'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getBackendBaseUrl } from '../lib/googleAuth';
import type { SystemAlertSocketPayload } from '../lib/useVaultEventsSocket';
import { useStudioTheme } from '../providers';
import { ShimmerBar } from './ShimmerSkeleton';
import SolanaLogo from './SolanaLogo';
import StellarLogo from './StellarLogo';
import SuiLogo from './SuiLogo';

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
  onEngageWatcherAlert?: (item: NotificationInboxItem) => void;
  onOpenWatchersInLiveWire?: () => void;
  isMobile?: boolean;
  rightOffsetPx?: number;
}

type InboxFilter = 'all' | 'spike_alert' | 'daily_brief' | 'treasury_alert' | 'system_notice';

function formatCompactHeadline(title: string): string {
  const cleaned = String(title || '')
    .replace(/^iWallet\s+(?:Solana|Sui|Stellar)\s+(?:Spike Alert|Breaking Headline):\s*/i, '')
    .trim();
  return cleaned || title;
}

export default function NotificationsPopover({
  open,
  onClose,
  items,
  unreadCount,
  onMarkRead,
  onMarkAllRead,
  onDismissItem,
  onClearAll,
  onOpenWatchersSettings,
  onEngageWatcherAlert,
  onOpenWatchersInLiveWire,
  isMobile = false,
  rightOffsetPx = 20,
}: NotificationsPopoverProps) {
  const { theme } = useStudioTheme();
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [watchersAnyActive, setWatchersAnyActive] = useState<boolean>(true);
  const [watchersLoading, setWatchersLoading] = useState<boolean>(false);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setWatchersLoading(true);
    void Promise.allSettled([
      fetch(`${getBackendBaseUrl()}/api/sui/guard/watchers/status`).then((r) =>
        r.ok ? r.json() : null
      ),
      fetch(`${getBackendBaseUrl()}/api/solana/watchers/status`).then((r) =>
        r.ok ? r.json() : null
      ),
      fetch(`${getBackendBaseUrl()}/api/stellar/watchers/status`).then((r) =>
        r.ok ? r.json() : null
      ),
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

  if (!open || typeof document === 'undefined') return null;

  const panelBg = 'var(--hig-glass-material)';
  const cardBorder = 'var(--hig-separator)';
  const rowDivider = 'var(--hig-separator)';
  const rowHoverBg = 'var(--hig-fill-tertiary)';
  const rowUnreadBg = 'var(--hig-tint-soft)';
  const vermilionText = 'var(--hig-tint)';

  const filterPillStyle = (active: boolean): React.CSSProperties => ({
    padding: '4px 10px',
    borderRadius: 'var(--hig-radius-pill, 9999px)',
    fontSize: 11.5,
    fontWeight: active ? 620 : 520,
    cursor: 'pointer',
    border: 'none',
    background: active ? 'var(--hig-surface)' : 'transparent',
    boxShadow: active ? 'var(--hig-shadow-sm)' : 'none',
    color: active ? 'var(--hig-label)' : 'var(--hig-label-secondary)',
    whiteSpace: 'nowrap',
  });

  const hasMultipleFilters =
    counts.daily_brief > 0 ||
    counts.spike_alert > 0 ||
    counts.treasury_alert > 0 ||
    counts.system_notice > 0;

  const popoverNode = (
    <>
      <div
        onClick={onClose}
        aria-hidden="true"
        style={{
          position: 'fixed',
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
          zIndex: 99984,
          background: isMobile ? 'rgba(0, 0, 0, 0.34)' : 'transparent',
        }}
      />

      <div
        ref={panelRef}
        role="dialog"
        aria-label="Notifications"
        style={{
          position: 'fixed',
          top: isMobile ? 58 : 62,
          right: isMobile ? 10 : rightOffsetPx,
          left: isMobile ? 10 : 'auto',
          width: isMobile ? 'auto' : 344,
          maxWidth: isMobile ? '100%' : `calc(100vw - ${rightOffsetPx + 24}px)`,
          maxHeight: isMobile ? 'calc(100dvh - 76px)' : 'min(76dvh, 580px)',
          zIndex: 99985,
          background: panelBg,
          backdropFilter: 'blur(32px) saturate(190%)',
          WebkitBackdropFilter: 'blur(32px) saturate(190%)',
          border: `1px solid ${cardBorder}`,
          borderRadius: 'var(--hig-radius-lg, 20px)',
          boxShadow: 'var(--hig-shadow-sheet)',
          fontFamily: 'var(--iw-font-sans)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {/* Slim Header */}
        <div
          style={{
            padding: '11px 12px 10px 14px',
            borderBottom: `1px solid ${cardBorder}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
            <span
              style={{
                fontSize: 13.5,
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
                  fontSize: 10,
                  fontWeight: 700,
                  padding: '1px 6px',
                  borderRadius: 999,
                  background: '#fb3401',
                  color: '#ffffff',
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                }}
              >
                {unreadCount}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
            {unreadCount > 0 && (
              <button
                type="button"
                onClick={onMarkAllRead}
                style={{
                  padding: '3px 7px',
                  borderRadius: 7,
                  fontSize: 10.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                  background: 'transparent',
                  border: 'none',
                  color: theme.textSecondary,
                }}
              >
                Read all
              </button>
            )}
            {items.length > 0 && (
              <button
                type="button"
                onClick={onClearAll}
                style={{
                  padding: '3px 7px',
                  borderRadius: 7,
                  fontSize: 10.5,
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
            {(onOpenWatchersInLiveWire || onOpenWatchersSettings) && (
              <button
                type="button"
                onClick={() => {
                  if (onOpenWatchersInLiveWire) {
                    onOpenWatchersInLiveWire();
                  } else {
                    onOpenWatchersSettings?.();
                  }
                  onClose();
                }}
                aria-label="Open Watchers in Live Wire"
                title="Open Watchers in Live Wire"
                style={{
                  width: 26,
                  height: 26,
                  borderRadius: 7,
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
                  width="13"
                  height="13"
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
                width: 26,
                height: 26,
                borderRadius: 7,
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
                width="13"
                height="13"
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

        {/* Compact Filter Bar */}
        {items.length > 0 && hasMultipleFilters && (
          <div
            style={{
              padding: '6px 12px',
              borderBottom: `1px solid ${rowDivider}`,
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
                Moves ({counts.spike_alert})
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

        {/* Slim Scannable Headline List (click any item to view full details in Live Wire) */}
        <div
          className="luma-center-scroll"
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          {filteredItems.length === 0 ? (
            <div
              style={{
                padding: '28px 18px',
                textAlign: 'center',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 5,
              }}
            >
              <div style={{ fontSize: 13, fontWeight: 650, color: theme.textPrimary }}>
                All caught up
              </div>
              <div style={{ fontSize: 11.5, color: theme.textMuted, lineHeight: 1.45, maxWidth: 250 }}>
                Live on-chain moves, pool briefs, and vault updates appear here. Auto-clears after 72h and is never backed up.
              </div>
            </div>
          ) : (
            filteredItems.map((item) => {
              const isUnread = !item.read;
              const isSpike = item.kind === 'spike_alert';
              const isTreasury = item.kind === 'treasury_alert';
              const isVault = item.kind === 'system_notice';
              const isPaymentNotice =
                isVault &&
                (item.id.startsWith('pay-received-') ||
                  item.id.startsWith('naira-settled-') ||
                  item.id.startsWith('naira-offramp-'));
              const isHovered = hoveredId === item.id;
              const itemChain: 'sui' | 'solana' | 'stellar' =
                item.chain ||
                (String(item.source || '').startsWith('stellar_')
                  ? 'stellar'
                  : String(item.source || '').startsWith('sui_') || isVault
                    ? 'sui'
                    : 'solana');
              const kindLabel = item.id.startsWith('naira-offramp-')
                ? 'PAYOUT'
                : isPaymentNotice
                  ? 'PAYMENT'
                  : isSpike
                    ? 'PRICE MOVE'
                    : isTreasury
                      ? 'TREASURY'
                      : isVault
                        ? 'VAULT'
                        : 'POOL SCOUT';
              const timeStr = new Date(item.createdAt).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              });

              return (
                <div
                  key={item.id}
                  role="button"
                  tabIndex={0}
                  onMouseEnter={() => setHoveredId(item.id)}
                  onMouseLeave={() => setHoveredId(null)}
                  onClick={() => {
                    if (isUnread) onMarkRead(item.id);
                    if (isPaymentNotice && item.primaryUrl && typeof window !== 'undefined') {
                      window.open(item.primaryUrl, '_blank', 'noopener,noreferrer');
                      onClose();
                      return;
                    }
                    if (onEngageWatcherAlert) {
                      onEngageWatcherAlert(item);
                      onClose();
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      if (isUnread) onMarkRead(item.id);
                      if (isPaymentNotice && item.primaryUrl && typeof window !== 'undefined') {
                        window.open(item.primaryUrl, '_blank', 'noopener,noreferrer');
                        onClose();
                        return;
                      }
                      if (onEngageWatcherAlert) {
                        onEngageWatcherAlert(item);
                        onClose();
                      }
                    }
                  }}
                  style={{
                    cursor: 'pointer',
                    padding: '8px 12px 8px 14px',
                    borderBottom: `1px solid ${rowDivider}`,
                    background: isHovered
                      ? rowHoverBg
                      : isUnread
                        ? rowUnreadBg
                        : 'transparent',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 3,
                    transition: 'background 120ms ease',
                  }}
                >
                  {/* Micro meta line */}
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                    }}
                  >
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                      {isUnread && (
                        <span
                          aria-hidden="true"
                          style={{
                            width: 5,
                            height: 5,
                            borderRadius: '50%',
                            background: '#fb3401',
                            flexShrink: 0,
                          }}
                        />
                      )}
                      {itemChain === 'sui' ? (
                        <SuiLogo size={10} variant="brand" />
                      ) : itemChain === 'stellar' ? (
                        <StellarLogo size={10} variant="brand" />
                      ) : (
                        <SolanaLogo width={10} variant="gradient" />
                      )}
                      <span
                        style={{
                          fontSize: 9.2,
                          fontWeight: 700,
                          letterSpacing: '0.05em',
                          color: isPaymentNotice
                            ? 'var(--hig-green, #30d158)'
                            : isSpike || isTreasury
                              ? vermilionText
                              : theme.textMuted,
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                        }}
                      >
                        {kindLabel}
                      </span>
                      <span style={{ fontSize: 9.5, color: theme.textMuted }}>·</span>
                      <span
                        style={{
                          fontSize: 9.5,
                          color: theme.textMuted,
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                        }}
                      >
                        {timeStr}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDismissItem(item.id);
                      }}
                      aria-label="Dismiss notification"
                      style={{
                        width: 18,
                        height: 18,
                        borderRadius: 5,
                        border: 'none',
                        background: 'transparent',
                        color: theme.textMuted,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 12,
                        lineHeight: 1,
                        opacity: isHovered ? 0.9 : 0.45,
                        flexShrink: 0,
                      }}
                    >
                      ×
                    </button>
                  </div>

                  {/* Single-line main headline + subtle chevron */}
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <div
                      style={{
                        fontSize: 12.2,
                        fontWeight: isUnread ? 650 : 520,
                        color: theme.textPrimary,
                        lineHeight: 1.32,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        minWidth: 0,
                      }}
                    >
                      {formatCompactHeadline(item.title)}
                    </div>
                    <span
                      aria-hidden="true"
                      style={{
                        fontSize: 12,
                        color: isHovered ? vermilionText : theme.textMuted,
                        flexShrink: 0,
                        transition: 'color 120ms ease',
                      }}
                    >
                      ›
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Quiet 1-Line Footer */}
        <div
          style={{
            padding: '8px 13px',
            borderTop: `1px solid ${cardBorder}`,
            fontSize: 10.8,
            color: theme.textMuted,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            flexShrink: 0,
          }}
        >
          {watchersLoading ? (
            <ShimmerBar width={118} height={10} radius={999} />
          ) : (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <span
                style={{
                  width: 5.5,
                  height: 5.5,
                  borderRadius: '50%',
                  background: watchersAnyActive ? '#fb3401' : theme.textMuted,
                }}
              />
              <span>{watchersAnyActive ? 'Watching 24/7 · 72h auto-clear' : 'Watchers paused · 72h auto-clear'}</span>
            </span>
          )}
          {(onOpenWatchersInLiveWire || onOpenWatchersSettings) && (
            <button
              type="button"
              onClick={() => {
                if (onOpenWatchersInLiveWire) {
                  onOpenWatchersInLiveWire();
                } else {
                  onOpenWatchersSettings?.();
                }
                onClose();
              }}
              style={{
                border: 'none',
                background: 'transparent',
                padding: 0,
                fontSize: 10.8,
                fontWeight: 600,
                color: theme.textSecondary,
                cursor: 'pointer',
              }}
            >
              {onOpenWatchersInLiveWire ? 'Watchers →' : 'Manage →'}
            </button>
          )}
        </div>
      </div>
    </>
  );

  return createPortal(popoverNode, document.body);
}
