'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { SystemAlertSocketPayload } from '../lib/useVaultEventsSocket';
import { useStudioTheme } from '../providers';
import SolanaLogo from './SolanaLogo';
import StellarLogo from './StellarLogo';
import SuiLogo from './SuiLogo';

const AUTO_FADE_DELAY_MS = 2_200;
const FADE_DURATION_MS = 280;
const MANUAL_FADE_MS = 180;

export interface SystemAlertNotificationFrameProps {
  alerts: SystemAlertSocketPayload[];
  onDismiss: (id: string) => void;
  onDismissAll: () => void;
  onOpenNotifications?: () => void;
  onSelectAlert?: (alert: SystemAlertSocketPayload) => void;
  onInspectInChat?: (prompt: string) => void;
  isMobile?: boolean;
  rightOffsetPx?: number;
}

/**
 * Compact, ultra-minimalist, fast-fading transient notification toast (~1/3 size of legacy cards).
 * Slides in crisply, holds ~2.2s, then animates out smoothly while archiving in the header bell inbox.
 * Clicking the compact toast opens full details in the bell inbox; hovering pauses dismissal.
 */
export default function SystemAlertNotificationFrame({
  alerts,
  onDismiss,
  onDismissAll,
  onOpenNotifications,
  onSelectAlert,
  onInspectInChat,
  isMobile = false,
  rightOffsetPx = 18,
}: SystemAlertNotificationFrameProps) {
  const { theme } = useStudioTheme();
  const [fadingIds, setFadingIds] = useState<Record<string, boolean>>({});
  const [hovered, setHovered] = useState(false);

  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  const onDismissAllRef = useRef(onDismissAll);
  onDismissAllRef.current = onDismissAll;
  const removeTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const visibleAlerts = alerts && alerts.length > 0 ? alerts.slice(0, 2) : [];
  const visibleIdsKey = visibleAlerts.map((a) => a.id).join('|');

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

  useEffect(() => {
    return () => {
      for (const t of Object.values(removeTimersRef.current)) {
        clearTimeout(t);
      }
      removeTimersRef.current = {};
    };
  }, []);

  // Fast auto-animate out after ~2.2s unless hovered
  useEffect(() => {
    if (!visibleIdsKey || hovered) return;
    const ids = visibleIdsKey.split('|').filter(Boolean);
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    ids.forEach((id, idx) => {
      const delayMs = AUTO_FADE_DELAY_MS + (ids.length - 1 - idx) * 280;
      const timer = setTimeout(() => {
        fadeAndDismiss(id, FADE_DURATION_MS);
      }, delayMs);
      timers.push(timer);
    });
    return () => {
      for (const t of timers) clearTimeout(t);
    };
  }, [visibleIdsKey, hovered, fadeAndDismiss]);

  if (!alerts || alerts.length === 0 || typeof document === 'undefined') return null;

  const toastNode = (
    <div
      role="region"
      aria-label="Live notifications"
      style={{
        position: 'fixed',
        top: isMobile ? 56 : 62,
        right: isMobile ? 12 : rightOffsetPx,
        width: isMobile ? 'min(290px, calc(100vw - 24px))' : 276,
        zIndex: 99988,
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        pointerEvents: 'none',
      }}
    >
      <style>{`
        @keyframes iw-toast-enter {
          0% { opacity: 0; transform: translate3d(16px, -4px, 0) scale(0.96); }
          100% { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
        }
        @keyframes iw-toast-progress {
          0% { transform: scaleX(1); }
          100% { transform: scaleX(0); }
        }
      `}</style>

      {visibleAlerts.map((alert) => {
        const isSpike = alert.kind === 'spike_alert';
        const isTreasury = alert.kind === 'treasury_alert';
        const isVault = alert.kind === 'system_notice';
        const isFading = Boolean(fadingIds[alert.id]);
        const accentColor = '#fb3401';
        const alertChain: 'sui' | 'solana' | 'stellar' =
          alert.chain ||
          (String(alert.source || '').startsWith('stellar_')
            ? 'stellar'
            : String(alert.source || '').startsWith('sui_') || isVault
              ? 'sui'
              : 'solana');

        const compactTitle = String(alert.title || '')
          .replace(/^iWallet\s+(?:Solana|Sui|Stellar)\s+(?:Spike Alert|Breaking Headline|Pool Scout):\s*/i, '')
          .trim() || alert.title;
        const compactSub = String(alert.summary || '')
          .replace(/\s+/g, ' ')
          .trim();

        const handleOpen = () => {
          fadeAndDismiss(alert.id, MANUAL_FADE_MS);
          if (onSelectAlert) {
            onSelectAlert(alert);
          } else if (onOpenNotifications) {
            onOpenNotifications();
          } else if (isSpike && onInspectInChat) {
            const payloadToken = (alert as { payload?: { token?: string } }).payload?.token;
            if (payloadToken) {
              onInspectInChat(
                `Why did $${payloadToken} move on ${alertChain === 'sui' ? 'Sui' : alertChain === 'stellar' ? 'Stellar' : 'Solana'}?`
              );
            }
          }
        };

        return (
          <div
            key={alert.id}
            role="status"
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
            onClick={handleOpen}
            style={{
              pointerEvents: isFading ? 'none' : 'auto',
              cursor: 'pointer',
              position: 'relative',
              overflow: 'hidden',
              animation: isFading ? 'none' : 'iw-toast-enter 200ms cubic-bezier(0.16, 1, 0.3, 1)',
              opacity: isFading ? 0 : 1,
              transform: isFading
                ? 'translate3d(18px, -4px, 0) scale(0.95)'
                : 'translate3d(0, 0, 0) scale(1)',
              transition: `opacity ${FADE_DURATION_MS}ms ease, transform ${FADE_DURATION_MS}ms ease`,
              willChange: 'opacity, transform',
              background: theme.isDark
                ? 'rgba(18, 19, 25, 0.92)'
                : 'rgba(255, 255, 255, 0.95)',
              border: `1px solid ${
                isSpike || isTreasury
                  ? theme.isDark
                    ? 'rgba(251, 52, 1, 0.36)'
                    : 'rgba(251, 52, 1, 0.24)'
                  : theme.isDark
                    ? 'rgba(255, 255, 255, 0.12)'
                    : 'rgba(15, 23, 42, 0.10)'
              }`,
              borderRadius: 12,
              padding: '8px 10px',
              boxShadow: theme.isDark
                ? '0 10px 28px rgba(0, 0, 0, 0.48)'
                : '0 8px 24px rgba(15, 23, 42, 0.10)',
              backdropFilter: 'blur(14px)',
              WebkitBackdropFilter: 'blur(14px)',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            {/* Tiny chain mark */}
            <div
              style={{
                width: 22,
                height: 22,
                borderRadius: 7,
                background: theme.isDark ? 'rgba(255,255,255,0.06)' : '#0f1117',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              {alertChain === 'sui' ? (
                <SuiLogo size={12} variant="brand" />
              ) : alertChain === 'stellar' ? (
                <StellarLogo size={11} variant="light" />
              ) : (
                <SolanaLogo width={11} variant="gradient" />
              )}
            </div>

            {/* Ultra-compact 2-line body */}
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 5,
                  minWidth: 0,
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: 5,
                    height: 5,
                    borderRadius: '50%',
                    background: accentColor,
                    flexShrink: 0,
                  }}
                />
                <span
                  style={{
                    fontSize: 11.5,
                    fontWeight: 680,
                    color: theme.textPrimary,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    letterSpacing: '-0.01em',
                  }}
                >
                  {compactTitle}
                </span>
              </div>
              {compactSub && (
                <div
                  style={{
                    fontSize: 10.5,
                    color: theme.textMuted,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    lineHeight: 1.3,
                  }}
                >
                  {compactSub}
                </div>
              )}
            </div>

            {/* Subtle dismiss button */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                fadeAndDismiss(alert.id, MANUAL_FADE_MS);
              }}
              aria-label="Dismiss notification"
              style={{
                width: 18,
                height: 18,
                borderRadius: 6,
                border: 'none',
                background: 'transparent',
                color: theme.textMuted,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 13,
                lineHeight: 1,
                flexShrink: 0,
                padding: 0,
              }}
            >
              ×
            </button>

            {/* Hairline countdown bar */}
            {!hovered && !isFading && (
              <span
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: 0,
                  right: 0,
                  bottom: 0,
                  height: 2,
                  background: accentColor,
                  opacity: 0.45,
                  transformOrigin: 'left center',
                  animation: `iw-toast-progress ${AUTO_FADE_DELAY_MS}ms linear forwards`,
                }}
              />
            )}
          </div>
        );
      })}
    </div>
  );

  return createPortal(toastNode, document.body);
}
