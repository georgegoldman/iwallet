'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getBackendBaseUrl } from '../lib/googleAuth';
import { formatModuleIdentifierWords } from '../lib/releaseMetadata';
import { useStudioTheme } from '../providers';

interface AppUpdateFlashBannerProps {
  onBeforeRefresh?: () => void;
  hasOngoingActivity?: boolean;
  ongoingActivityLabel?: string;
  isMobile?: boolean;
}

const DISMISSED_SIGNATURE_KEY = 'iwallet_dismissed_update_sig_v3';
const POLL_INTERVAL_MS = 45_000;

interface ToolDigestClientEntry {
  hash: string;
  summary: string;
}

interface VersionSnapshot {
  version: string | null;
  uiBuildId: string | null;
  toolSignature: string | null;
  toolNames: string[];
  toolDigests: Record<string, ToolDigestClientEntry>;
  changedModules: string[];
  releaseTitle: string | null;
  highlights: string[];
}

interface PendingUpdateModalModel {
  signature: string;
  fromVersion: string | null;
  toVersion: string;
  shortBuildTag: string | null;
  headline: string;
  highlights: string[];
}

function formatShortBuildTag(rawBuildId: string | null): string | null {
  if (!rawBuildId) return null;
  const clean = rawBuildId.replace(/^dev-/, '').trim();
  if (!clean) return null;
  return clean.slice(-7);
}

async function fetchCurrentVersionSnapshot(): Promise<VersionSnapshot> {
  let feVersion: string | null = null;
  let beVersion: string | null = null;
  let uiBuildId: string | null = null;
  let toolSignature: string | null = null;
  let toolNames: string[] = [];
  let toolDigests: Record<string, ToolDigestClientEntry> = {};
  const changedModuleSet = new Set<string>();
  let beTitle: string | null = null;
  let feTitle: string | null = null;
  let beHighlights: string[] = [];
  let feHighlights: string[] = [];

  await Promise.all([
    fetch('/api/app-version', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d?.ok) return;
        if (typeof d.version === 'string' && d.version.trim()) {
          feVersion = d.version.trim().replace(/^v/i, '');
        }
        if (typeof d.uiBuildId === 'string' && d.uiBuildId.trim()) {
          uiBuildId = d.uiBuildId.trim();
        }
        if (typeof d.releaseTitle === 'string' && d.releaseTitle.trim()) {
          feTitle = d.releaseTitle.trim();
        }
        if (Array.isArray(d.changedModules)) {
          for (const m of d.changedModules) {
            const s = String(m || '').trim();
            if (s) changedModuleSet.add(s);
          }
        }
        if (Array.isArray(d.highlights) && d.highlights.length > 0) {
          feHighlights = d.highlights.map((item: unknown) => String(item || '').trim()).filter(Boolean);
        }
      })
      .catch(() => {}),
    fetch(`${getBackendBaseUrl()}/api/app-version`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d?.ok) return;
        if (typeof d.version === 'string' && d.version.trim()) {
          beVersion = d.version.trim().replace(/^v/i, '');
        }
        if (typeof d.toolSignature === 'string' && d.toolSignature.trim()) {
          toolSignature = d.toolSignature.trim();
        }
        if (Array.isArray(d.toolNames)) {
          toolNames = d.toolNames.map((t: unknown) => String(t || '').trim()).filter(Boolean);
        }
        if (d.toolDigests && typeof d.toolDigests === 'object') {
          const parsedDigests: Record<string, ToolDigestClientEntry> = {};
          for (const [k, v] of Object.entries<any>(d.toolDigests)) {
            if (v && typeof v.hash === 'string') {
              parsedDigests[k] = {
                hash: v.hash,
                summary: typeof v.summary === 'string' ? v.summary : '',
              };
            }
          }
          toolDigests = parsedDigests;
        }
        if (Array.isArray(d.changedModules)) {
          for (const m of d.changedModules) {
            const s = String(m || '').trim();
            if (s) changedModuleSet.add(s);
          }
        }
        if (typeof d.releaseTitle === 'string' && d.releaseTitle.trim()) {
          beTitle = d.releaseTitle.trim();
        }
        if (Array.isArray(d.highlights) && d.highlights.length > 0) {
          beHighlights = d.highlights.map((item: unknown) => String(item || '').trim()).filter(Boolean);
        }
      })
      .catch(() => {}),
  ]);

  const mergedHighlights = Array.from(new Set([...beHighlights, ...feHighlights])).slice(0, 5);

  return {
    version: beVersion || feVersion,
    uiBuildId,
    toolSignature,
    toolNames,
    toolDigests,
    changedModules: [...changedModuleSet],
    releaseTitle: beTitle || feTitle,
    highlights: mergedHighlights,
  };
}

export default function AppUpdateFlashBanner({
  onBeforeRefresh,
  hasOngoingActivity = false,
  ongoingActivityLabel,
  isMobile = false,
}: AppUpdateFlashBannerProps) {
  const { theme } = useStudioTheme();
  const baselineRef = useRef<VersionSnapshot>({
    version: null,
    uiBuildId: null,
    toolSignature: null,
    toolNames: [],
    toolDigests: {},
    changedModules: [],
    releaseTitle: null,
    highlights: [],
  });
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const [pendingUpdate, setPendingUpdate] = useState<PendingUpdateModalModel | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [queuedUntilIdle, setQueuedUntilIdle] = useState(false);

  const isSignatureDismissed = useCallback((sig: string): boolean => {
    if (typeof window === 'undefined') return false;
    try {
      return window.sessionStorage.getItem(DISMISSED_SIGNATURE_KEY) === sig;
    } catch {
      return false;
    }
  }, []);

  const checkForUpdate = useCallback(async () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return;
    }
    const latest = await fetchCurrentVersionSnapshot();
    const base = baselineRef.current;

    if (!base.version && latest.version) {
      base.version = latest.version;
    }
    if (!base.uiBuildId && latest.uiBuildId) {
      base.uiBuildId = latest.uiBuildId;
      base.changedModules = latest.changedModules;
    }
    if (!base.toolSignature && latest.toolSignature) {
      base.toolSignature = latest.toolSignature;
      base.toolNames = latest.toolNames;
      base.toolDigests = latest.toolDigests;
    }

    const versionChanged = Boolean(
      base.version && latest.version && latest.version !== base.version
    );
    const uiChanged = Boolean(
      base.uiBuildId && latest.uiBuildId && latest.uiBuildId !== base.uiBuildId
    );
    const toolsChanged = Boolean(
      base.toolSignature && latest.toolSignature && latest.toolSignature !== base.toolSignature
    );

    if (versionChanged || uiChanged || toolsChanged) {
      const nextSig = `${latest.version || '0'}::${latest.uiBuildId || base.uiBuildId || 'ui'}::${latest.toolSignature || base.toolSignature || 'api'}`;
      if (isSignatureDismissed(nextSig)) return;

      const baseToolSet = new Set(base.toolNames);
      const addedTools =
        base.toolNames.length > 0
          ? latest.toolNames.filter((name) => !baseToolSet.has(name))
          : [];

      const updatedTools =
        Object.keys(base.toolDigests).length > 0
          ? latest.toolNames.filter(
              (name) =>
                baseToolSet.has(name) &&
                base.toolDigests[name]?.hash &&
                latest.toolDigests[name]?.hash &&
                base.toolDigests[name]!.hash !== latest.toolDigests[name]!.hash
            )
          : [];

      const deltaNotes: string[] = [];
      for (const toolName of addedTools.slice(0, 3)) {
        const summary = latest.toolDigests[toolName]?.summary;
        const label = formatModuleIdentifierWords(toolName);
        deltaNotes.push(summary ? `New capability (${label}): ${summary}` : `New capability added: ${label}`);
      }
      for (const toolName of updatedTools.slice(0, 3)) {
        const summary = latest.toolDigests[toolName]?.summary;
        const label = formatModuleIdentifierWords(toolName);
        deltaNotes.push(
          summary ? `Updated (${label}): ${summary}` : `Updated capability: ${label}`
        );
      }

      const combinedHighlights = Array.from(
        new Set([...deltaNotes, ...latest.highlights])
      ).slice(0, 5);

      const changedToolLabels = [...addedTools, ...updatedTools]
        .map(formatModuleIdentifierWords)
        .slice(0, 3);

      let headline = '';
      if (changedToolLabels.length > 0 && latest.changedModules.length > 0) {
        headline = `Updated ${latest.changedModules.slice(0, 2).join(', ')} & ${changedToolLabels.join(', ')}`;
      } else if (changedToolLabels.length > 0) {
        headline = `${addedTools.length > 0 ? 'Added' : 'Updated'} ${changedToolLabels.join(', ')}`;
      } else if (latest.releaseTitle) {
        headline = latest.releaseTitle;
      } else if (latest.changedModules.length > 0) {
        headline = `Updated ${latest.changedModules.slice(0, 3).join(', ')}`;
      } else {
        headline = 'A newer version of iWallet is ready';
      }

      const toVersion = latest.version || base.version || 'latest';

      setPendingUpdate((prev) => {
        if (!prev && typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
          previousFocusRef.current = document.activeElement;
        }
        return {
          signature: nextSig,
          fromVersion: base.version && base.version !== toVersion ? base.version : null,
          toVersion,
          shortBuildTag: formatShortBuildTag(latest.uiBuildId),
          headline,
          highlights: combinedHighlights,
        };
      });
    }
  }, [isSignatureDismissed]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    void checkForUpdate();

    const interval = window.setInterval(() => {
      void checkForUpdate();
    }, POLL_INTERVAL_MS);

    const onFocusOrOnline = () => {
      void checkForUpdate();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void checkForUpdate();
      }
    };
    const onChunkFailure = (event: ErrorEvent | PromiseRejectionEvent) => {
      const rawMsg =
        'reason' in event
          ? String(event.reason?.message || event.reason || '')
          : String(event.message || '');
      if (
        /ChunkLoadError|Loading chunk [\w-]+ failed|Failed to fetch dynamically imported module/i.test(
          rawMsg
        )
      ) {
        if ('preventDefault' in event && typeof event.preventDefault === 'function') {
          event.preventDefault();
        }
        void checkForUpdate();
        setPendingUpdate((prev) => {
          if (!prev && typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
            previousFocusRef.current = document.activeElement;
          }
          return (
            prev || {
              signature: `chunk-update-${Date.now()}`,
              fromVersion: baselineRef.current.version,
              toVersion: baselineRef.current.version || 'latest',
              shortBuildTag: null,
              headline: 'New application update ready',
              highlights: ['Update when ready to load the latest improvements safely.'],
            }
          );
        });
      }
    };

    window.addEventListener('focus', onFocusOrOnline);
    window.addEventListener('online', onFocusOrOnline);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('error', onChunkFailure);
    window.addEventListener('unhandledrejection', onChunkFailure);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', onFocusOrOnline);
      window.removeEventListener('online', onFocusOrOnline);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('error', onChunkFailure);
      window.removeEventListener('unhandledrejection', onChunkFailure);
    };
  }, [checkForUpdate]);

  const executeSafeReload = useCallback(() => {
    setRefreshing(true);
    try {
      onBeforeRefresh?.();
    } catch {
      // ignore
    }
    window.location.reload();
  }, [onBeforeRefresh]);

  // If the user clicked Update while a task/voice turn was ongoing, apply automatically
  // the moment the active work finishes so nothing is ever cancelled mid-flight.
  useEffect(() => {
    if (!queuedUntilIdle || hasOngoingActivity || refreshing) return;
    const timer = window.setTimeout(() => {
      executeSafeReload();
    }, 250);
    return () => window.clearTimeout(timer);
  }, [queuedUntilIdle, hasOngoingActivity, refreshing, executeSafeReload]);

  const handleCancel = useCallback(() => {
    if (queuedUntilIdle) {
      setQueuedUntilIdle(false);
    }
    if (pendingUpdate) {
      try {
        window.sessionStorage.setItem(DISMISSED_SIGNATURE_KEY, pendingUpdate.signature);
      } catch {
        // ignore
      }
    }
    setDetailsOpen(false);
    setPendingUpdate(null);
    const prevEl = previousFocusRef.current;
    previousFocusRef.current = null;
    if (prevEl && typeof prevEl.focus === 'function' && document.contains(prevEl)) {
      window.requestAnimationFrame(() => {
        try {
          prevEl.focus({ preventScroll: true });
        } catch {
          // ignore
        }
      });
    }
  }, [pendingUpdate, queuedUntilIdle]);

  useEffect(() => {
    if (!pendingUpdate || typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !refreshing) {
        e.preventDefault();
        handleCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [pendingUpdate, refreshing, handleCancel]);

  if (!pendingUpdate || typeof document === 'undefined') return null;

  const hasSemver = /^\d/.test(pendingUpdate.toVersion);
  const formattedToVersion = hasSemver ? `v${pendingUpdate.toVersion}` : pendingUpdate.toVersion;
  const versionBadgeLabel = pendingUpdate.fromVersion
    ? `v${pendingUpdate.fromVersion} → ${formattedToVersion}`
    : pendingUpdate.shortBuildTag
      ? `${formattedToVersion} · #${pendingUpdate.shortBuildTag}`
      : formattedToVersion;

  const handleUpdateClick = () => {
    // Always snapshot everything immediately (including exact chat box text)
    try {
      onBeforeRefresh?.();
    } catch {
      // ignore
    }
    if (hasOngoingActivity) {
      setQueuedUntilIdle(true);
      return;
    }
    executeSafeReload();
  };

  const cardBg = theme.isDark ? 'rgba(20, 21, 27, 0.76)' : 'rgba(255, 255, 255, 0.76)';
  const cardBorder = theme.isDark ? 'rgba(255, 255, 255, 0.16)' : 'rgba(15, 17, 23, 0.12)';
  const ceramicBg = theme.isDark ? 'rgba(26, 28, 36, 0.68)' : 'rgba(247, 246, 242, 0.72)';
  const ceramicBorder = theme.isDark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(15, 17, 23, 0.08)';

  const modalOverlay = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="iwallet-update-modal-title"
      aria-describedby="iwallet-update-modal-desc"
      onClick={(e) => {
        if (e.target === e.currentTarget && !refreshing) {
          handleCancel();
        }
      }}
      style={{
        position: 'fixed',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        width: '100vw',
        height: '100dvh',
        zIndex: 99999,
        background: theme.isDark ? 'rgba(6, 7, 10, 0.64)' : 'rgba(241, 245, 249, 0.54)',
        backdropFilter: 'blur(24px) saturate(150%)',
        WebkitBackdropFilter: 'blur(24px) saturate(150%)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: isMobile ? 16 : 24,
        boxSizing: 'border-box',
        overscrollBehavior: 'contain',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 448,
          background: cardBg,
          backdropFilter: 'blur(28px) saturate(165%)',
          WebkitBackdropFilter: 'blur(28px) saturate(165%)',
          border: `1px solid ${cardBorder}`,
          borderRadius: 22,
          padding: isMobile ? '18px 18px 16px' : '22px 24px 20px',
          boxShadow: theme.isDark
            ? '0 28px 80px rgba(0, 0, 0, 0.72)'
            : '0 28px 80px rgba(15, 17, 23, 0.16), 0 6px 20px rgba(15, 17, 23, 0.06)',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        {/* Top Row: Update Pill + Close */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 10px',
              borderRadius: 999,
              background: theme.isDark ? 'var(--hig-tint-soft)' : 'var(--hig-tint-soft)',
              border: `1px solid ${theme.isDark ? 'var(--hig-tint-border)' : 'var(--hig-tint-soft)'}`,
              color: theme.isDark ? 'var(--hig-tint)' : 'var(--hig-tint)',
              fontSize: 10.5,
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              fontWeight: 700,
              letterSpacing: '0.04em',
            }}
          >
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: 'var(--hig-tint)',
              }}
            />
            UPDATE READY · {versionBadgeLabel}
          </span>

          <button
            type="button"
            disabled={refreshing}
            onClick={handleCancel}
            aria-label="Cancel update"
            style={{
              width: 28,
              height: 28,
              borderRadius: 9,
              border: 'none',
              background: 'transparent',
              color: theme.textMuted,
              cursor: refreshing ? 'default' : 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        {/* Title & Safe-Preservation Guarantee */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <h2
            id="iwallet-update-modal-title"
            style={{
              margin: 0,
              fontSize: 18,
              fontWeight: 800,
              letterSpacing: '-0.025em',
              color: theme.textPrimary,
              lineHeight: 1.25,
            }}
          >
            Update iWallet?
          </h2>
          <p
            id="iwallet-update-modal-desc"
            style={{
              margin: 0,
              fontSize: 13.5,
              color: theme.textSecondary,
              lineHeight: 1.5,
            }}
          >
            {pendingUpdate.headline}.
          </p>
        </div>

        {/* Preservation Assurance Card */}
        <div
          style={{
            padding: '11px 13px',
            borderRadius: 14,
            background: ceramicBg,
            border: `1px solid ${ceramicBorder}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 5,
            fontSize: 12,
            color: theme.textSecondary,
            lineHeight: 1.45,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 650, color: theme.textPrimary }}>
            <span style={{ color: theme.isDark ? '#34d399' : '#059669', fontWeight: 800 }}>✓</span>
            <span>Nothing will be cancelled or lost</span>
          </div>
          <div>
            Your conversation, any text typed in the chat box, ongoing tasks, and settings are all preserved.
          </div>
          {(hasOngoingActivity || queuedUntilIdle) && (
            <div
              style={{
                marginTop: 4,
                paddingTop: 7,
                borderTop: `1px solid ${ceramicBorder}`,
                display: 'flex',
                alignItems: 'center',
                gap: 7,
                color: theme.isDark ? '#ff9b7d' : 'var(--hig-tint)',
                fontWeight: 600,
                fontSize: 11.5,
              }}
            >
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 2,
                  background: 'var(--hig-tint)',
                  flexShrink: 0,
                }}
              />
              <span>
                {queuedUntilIdle
                  ? `Waiting for ${ongoingActivityLabel || 'your current activity'} to finish before updating…`
                  : `${ongoingActivityLabel || 'An active task is running'} — if you choose Update, iWallet will wait for it to finish first.`}
              </span>
            </div>
          )}
        </div>

        {/* Optional Release Notes Toggle */}
        {pendingUpdate.highlights.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            <button
              type="button"
              onClick={() => setDetailsOpen((prev) => !prev)}
              style={{
                alignSelf: 'flex-start',
                padding: '3px 0',
                border: 'none',
                background: 'transparent',
                color: theme.textSecondary,
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {detailsOpen ? 'Hide release notes ▴' : "What's new ▾"}
            </button>

            {detailsOpen && (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 12,
                  background: ceramicBg,
                  border: `1px solid ${ceramicBorder}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                  fontSize: 12,
                  color: theme.textSecondary,
                  maxHeight: 160,
                  overflowY: 'auto',
                }}
              >
                {pendingUpdate.highlights.map((note, idx) => (
                  <div key={idx} style={{ display: 'flex', alignItems: 'flex-start', gap: 6, lineHeight: 1.45 }}>
                    <span style={{ color: 'var(--hig-tint)', fontWeight: 700 }}>•</span>
                    <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{note}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Action Buttons: Cancel vs Update */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            gap: 9,
            marginTop: 2,
          }}
        >
          <button
            type="button"
            disabled={refreshing}
            onClick={handleCancel}
            style={{
              flex: isMobile ? 1 : undefined,
              minHeight: 38,
              padding: '8px 16px',
              borderRadius: 999,
              background: ceramicBg,
              border: `1px solid ${ceramicBorder}`,
              color: theme.textPrimary,
              fontSize: 13,
              fontWeight: 600,
              cursor: refreshing ? 'default' : 'pointer',
            }}
          >
            Cancel
          </button>

          <button
            type="button"
            disabled={refreshing || queuedUntilIdle}
            onClick={handleUpdateClick}
            style={{
              flex: isMobile ? 1 : undefined,
              minHeight: 38,
              padding: '8px 18px',
              borderRadius: 999,
              background: 'var(--hig-tint)',
              border: '1px solid var(--hig-tint-border)',
              color: 'var(--hig-tint-fg, #ffffff)',
              fontSize: 13,
              fontWeight: 700,
              cursor: refreshing || queuedUntilIdle ? 'wait' : 'pointer',
              boxShadow: '0 8px 22px var(--hig-tint-soft)',
            }}
          >
            {refreshing
              ? 'Updating…'
              : queuedUntilIdle
                ? 'Queued After Task…'
                : 'Update'}
          </button>
        </div>
      </div>
    </div>
  );

  return createPortal(modalOverlay, document.body);
}
