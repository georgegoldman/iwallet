'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { SystemAlertSocketPayload } from '../lib/useVaultEventsSocket';
import { useStudioTheme } from '../providers';
import SolanaLogo from './SolanaLogo';

const AUTO_FADE_DELAY_MS = 5_000;
const FADE_DURATION_MS = 550;
const MANUAL_FADE_MS = 240;

export interface SystemAlertNotificationFrameProps {
  alerts: SystemAlertSocketPayload[];
  onDismiss: (id: string) => void;
  onDismissAll: () => void;
  onOpenNotifications?: () => void;
  onInspectInChat?: (prompt: string) => void;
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

export default function SystemAlertNotificationFrame({
  alerts,
  onDismiss,
  onDismissAll,
  onOpenNotifications,
  onInspectInChat,
  isMobile = false,
}: SystemAlertNotificationFrameProps) {
  const { theme } = useStudioTheme();
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [fadingIds, setFadingIds] = useState<Record<string, boolean>>({});
  const [hovered, setHovered] = useState(false);

  // Keep latest callbacks in refs so inline parent handlers in TransactStudio
  // NEVER reset the auto-fade countdown on unrelated re-renders (e.g. typing in chat).
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  const onDismissAllRef = useRef(onDismissAll);
  onDismissAllRef.current = onDismissAll;
  const removeTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const visibleAlerts = alerts && alerts.length > 0 ? alerts.slice(0, 2) : [];
  const visibleIdsKey = visibleAlerts.map((a) => a.id).join('|');
  const hasExpanded = visibleAlerts.some((a) => Boolean(expandedIds[a.id]));

  const fadeAndDismiss = useCallback((id: string, durationMs = FADE_DURATION_MS) => {
    setFadingIds((prev) => (prev[id] ? prev : { ...prev, [id]: true }));
    if (removeTimersRef.current[id]) return;
    removeTimersRef.current[id] = setTimeout(() => {
      delete removeTimersRef.current[id];
      setFadingIds((prev) => {
        if (!prev[id]) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
      onDismissRef.current(id);
    }, durationMs);
  }, []);

  const fadeAndDismissAll = useCallback(() => {
    const ids = visibleIdsKey.split('|').filter(Boolean);
    setFadingIds((prev) => {
      const next = { ...prev };
      for (const id of ids) next[id] = true;
      return next;
    });
    setTimeout(() => {
      for (const t of Object.values(removeTimersRef.current)) {
        clearTimeout(t);
      }
      removeTimersRef.current = {};
      setFadingIds({});
      onDismissAllRef.current();
    }, MANUAL_FADE_MS);
  }, [visibleIdsKey]);

  // Clear pending remove timers on unmount
  useEffect(() => {
    return () => {
      for (const t of Object.values(removeTimersRef.current)) {
        clearTimeout(t);
      }
      removeTimersRef.current = {};
    };
  }, []);

  // Auto-fade each visible transient notification after 5s unless hovered or expanded
  useEffect(() => {
    if (!visibleIdsKey || hovered || hasExpanded) return;
    const ids = visibleIdsKey.split('|').filter(Boolean);
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    // Stagger slightly when 2 notifications are shown so the bottom one fades first, then top
    ids.forEach((id, idx) => {
      const delayMs = AUTO_FADE_DELAY_MS + (ids.length - 1 - idx) * 450;
      const timer = setTimeout(() => {
        fadeAndDismiss(id, FADE_DURATION_MS);
      }, delayMs);
      timers.push(timer);
    });
    return () => {
      for (const t of timers) clearTimeout(t);
    };
  }, [visibleIdsKey, hovered, hasExpanded, fadeAndDismiss]);

  if (!alerts || alerts.length === 0) return null;

  const toggleExpanded = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <div
      role="region"
      aria-label="Live notifications"
      style={{
        position: 'fixed',
        top: isMobile ? 64 : 74,
        right: isMobile ? 12 : 20,
        left: isMobile ? 12 : 'auto',
        width: isMobile ? 'auto' : 396,
        maxWidth: isMobile ? '100%' : 'calc(100vw - 40px)',
        zIndex: 85,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        pointerEvents: 'none',
      }}
    >
      {visibleAlerts.length > 1 && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            pointerEvents: 'auto',
          }}
        >
          <button
            type="button"
            onClick={fadeAndDismissAll}
            style={{
              padding: '4px 10px',
              borderRadius: 999,
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
              background: theme.isDark ? 'rgba(20, 20, 24, 0.92)' : 'rgba(255, 255, 255, 0.96)',
              border: `1px solid ${theme.isDark ? 'rgba(255,255,255,0.14)' : 'rgba(15,17,23,0.10)'}`,
              color: theme.textSecondary,
              boxShadow: theme.isDark
                ? '0 4px 16px rgba(0,0,0,0.45)'
                : '0 4px 14px rgba(15,23,42,0.10)',
            }}
          >
            Dismiss all ({alerts.length})
          </button>
        </div>
      )}

      {visibleAlerts.map((alert) => {
        const isSpike = alert.kind === 'spike_alert';
        const isTreasury = alert.kind === 'treasury_alert';
        const isVault = alert.kind === 'system_notice';
        const isExpanded = Boolean(expandedIds[alert.id]);
        const isFading = Boolean(fadingIds[alert.id]);
        const dotColor = isSpike || isTreasury ? '#fb3401' : '#10b981';
        const badgeBg =
          isSpike || isTreasury
            ? theme.isDark
              ? 'rgba(251, 52, 1, 0.16)'
              : '#ffefe9'
            : theme.isDark
              ? 'rgba(16, 185, 129, 0.16)'
              : '#ecfdf5';
        const badgeBorder =
          isSpike || isTreasury
            ? 'rgba(251, 52, 1, 0.34)'
            : 'rgba(16, 185, 129, 0.34)';
        const badgeText =
          isSpike || isTreasury
            ? theme.isDark
              ? '#ff9b7d'
              : '#d42b00'
            : theme.isDark
              ? '#6ee7b7'
              : '#059669';
        const linkColor = theme.isDark ? '#ff8d69' : '#c2410c';
        const alertChain: 'sui' | 'solana' =
          alert.chain || (String(alert.source || '').startsWith('sui_') || isVault ? 'sui' : 'solana');
        const badgeLabel = isSpike
          ? `${alertChain.toUpperCase()} · PRICE MOVE`
          : isTreasury
            ? alertChain === 'sui'
              ? 'SUI MULTISIG'
              : 'SQUADS TREASURY'
            : isVault
              ? 'VAULT ACTIVITY'
              : `${alertChain.toUpperCase()} · POOL SCOUT`;

        const timeText = (() => {
          try {
            return new Date(alert.createdAt).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            });
          } catch {
            return '';
          }
        })();

        const deliveryChannels: string[] = [];
        if (alert.deliveries?.telegram?.attempted && alert.deliveries.telegram.ok) {
          deliveryChannels.push('Telegram');
        }
        if (alert.deliveries?.discord?.attempted && alert.deliveries.discord.ok) {
          deliveryChannels.push('Discord');
        }

        return (
          <div
            key={alert.id}
            role="status"
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
            style={{
              pointerEvents: isFading ? 'none' : 'auto',
              opacity: isFading ? 0 : 1,
              transform: isFading ? 'translateY(-10px) scale(0.98)' : 'translateY(0) scale(1)',
              transition: `opacity ${FADE_DURATION_MS}ms ease, transform ${FADE_DURATION_MS}ms ease`,
              willChange: 'opacity, transform',
              background: theme.isDark ? 'rgba(17, 18, 23, 0.96)' : 'rgba(255, 255, 255, 0.99)',
              border: `1px solid ${
                isSpike || isTreasury
                  ? theme.isDark
                    ? 'rgba(251, 52, 1, 0.38)'
                    : 'rgba(251, 52, 1, 0.28)'
                  : theme.isDark
                    ? 'rgba(16, 185, 129, 0.32)'
                    : 'rgba(15, 17, 23, 0.10)'
              }`,
              borderRadius: 18,
              padding: '13px 14px',
              boxShadow: theme.isDark
                ? '0 18px 44px rgba(0, 0, 0, 0.55)'
                : '0 18px 44px rgba(15, 17, 23, 0.12), 0 4px 12px rgba(15, 17, 23, 0.04)',
              backdropFilter: 'blur(14px)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            {/* Header Row */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                <div
                  style={{
                    width: 22,
                    height: 22,
                    borderRadius: 7,
                    background: '#0f1117',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  <SolanaLogo width={12} variant="gradient" />
                </div>
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '2px 8px',
                    borderRadius: 999,
                    background: badgeBg,
                    border: `1px solid ${badgeBorder}`,
                    color: badgeText,
                    fontSize: 9.5,
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    fontWeight: 700,
                    letterSpacing: '0.05em',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <span
                    style={{
                      width: 5,
                      height: 5,
                      borderRadius: '50%',
                      background: dotColor,
                      flexShrink: 0,
                    }}
                  />
                  {badgeLabel}
                </span>
                {timeText && (
                  <span
                    style={{
                      fontSize: 10.5,
                      color: theme.textMuted,
                      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {timeText}
                  </span>
                )}
              </div>

              <button
                type="button"
                onClick={() => fadeAndDismiss(alert.id, MANUAL_FADE_MS)}
                aria-label="Dismiss notification"
                title="Dismiss"
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: 8,
                  border: 'none',
                  background: 'transparent',
                  color: theme.textMuted,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>

            {/* Title & Summary */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <div
                style={{
                  fontSize: 13,
                  fontWeight: 700,
                  color: theme.textPrimary,
                  lineHeight: 1.35,
                  letterSpacing: '-0.01em',
                }}
              >
                {alert.title}
              </div>
              <div
                style={{
                  fontSize: 11.8,
                  color: theme.textSecondary,
                  lineHeight: 1.45,
                }}
              >
                {alert.summary}
              </div>
            </div>

            {/* Expandable Full Source-Linked Brief */}
            {isExpanded && (
              <div
                style={{
                  maxHeight: 210,
                  overflowY: 'auto',
                  padding: '9px 11px',
                  borderRadius: 11,
                  background: theme.isDark ? 'rgba(0,0,0,0.34)' : '#f7f6f2',
                  border: `1px solid ${theme.isDark ? 'rgba(255,255,255,0.08)' : '#e6e4dc'}`,
                  fontSize: 11.2,
                  color: theme.textPrimary,
                  lineHeight: 1.5,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                }}
              >
                {alert.body
                  .split('\n')
                  .map((line) => line.trim())
                  .filter(Boolean)
                  .map((line, i) => (
                    <div key={i}>{renderSafeMarkdownLine(line, linkColor)}</div>
                  ))}
              </div>
            )}

            {/* Quick Actions & Delivery Channels */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => toggleExpanded(alert.id)}
                  style={{
                    padding: '4px 10px',
                    borderRadius: 999,
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                    background: theme.isDark ? 'rgba(255,255,255,0.08)' : '#f7f6f2',
                    border: `1px solid ${theme.isDark ? 'rgba(255,255,255,0.14)' : '#e6e4dc'}`,
                    color: theme.textPrimary,
                  }}
                >
                  {isExpanded ? 'Hide Details' : 'Details'}
                </button>

                {isSpike && alert.symbol && onInspectInChat && (
                  <button
                    type="button"
                    onClick={() => {
                      onInspectInChat(
                        alertChain === 'sui'
                          ? `Why did ${alert.symbol} move on Sui? Show sector moves, DEX buy/sell flow, and new pool activity.`
                          : `Why did ${alert.symbol} move on Solana? Show AI Coin Insights, 24h category moves, and new-pool activity.`
                      );
                      onDismiss(alert.id);
                    }}
                    style={{
                      padding: '4px 10px',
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

                {onOpenNotifications && (
                  <button
                    type="button"
                    onClick={() => {
                      onOpenNotifications();
                      onDismiss(alert.id);
                    }}
                    style={{
                      padding: '4px 10px',
                      borderRadius: 999,
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: 'pointer',
                      background: 'transparent',
                      border: `1px solid ${theme.isDark ? 'rgba(255,255,255,0.14)' : '#d1d5db'}`,
                      color: theme.textSecondary,
                    }}
                  >
                    Open Inbox
                  </button>
                )}

                {alert.primaryUrl && (
                  <a
                    href={alert.primaryUrl}
                    target="_blank"
                    rel="noreferrer"
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: linkColor,
                      textDecoration: 'underline',
                      padding: '2px 4px',
                    }}
                  >
                    CoinGecko ↗
                  </a>
                )}
              </div>

              {deliveryChannels.length > 0 && (
                <div
                  style={{
                    fontSize: 10,
                    color: theme.isDark ? '#6ee7b7' : '#059669',
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    fontWeight: 600,
                  }}
                >
                  ✓ {deliveryChannels.join(' · ')}
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
