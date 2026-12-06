'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getBackendBaseUrl } from '../lib/googleAuth';
import { formatModuleIdentifierWords } from '../lib/releaseMetadata';

interface AppUpdateFlashBannerProps {
  onBeforeRefresh?: () => void;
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

interface PendingUpdateBannerModel {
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
  isMobile = false,
}: AppUpdateFlashBannerProps) {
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
  const [pendingUpdate, setPendingUpdate] = useState<PendingUpdateBannerModel | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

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
        deltaNotes.push(summary ? `New tool — ${label}: ${summary}` : `New tool added: ${label}`);
      }
      for (const toolName of updatedTools.slice(0, 3)) {
        const summary = latest.toolDigests[toolName]?.summary;
        const label = formatModuleIdentifierWords(toolName);
        deltaNotes.push(
          summary ? `Updated tool — ${label}: ${summary}` : `Updated tool schema: ${label}`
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
        headline = 'New application build ready';
      }

      const toVersion = latest.version || base.version || 'latest';

      setPendingUpdate({
        signature: nextSig,
        fromVersion: base.version && base.version !== toVersion ? base.version : null,
        toVersion,
        shortBuildTag: formatShortBuildTag(latest.uiBuildId),
        headline,
        highlights: combinedHighlights,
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
        setPendingUpdate((prev) =>
          prev || {
            signature: `chunk-update-${Date.now()}`,
            fromVersion: baselineRef.current.version,
            toVersion: baselineRef.current.version || 'latest',
            shortBuildTag: null,
            headline: 'New application bundle deployed',
            highlights: ['A newer frontend bundle is live — refresh to load the latest modules'],
          }
        );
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

  if (!pendingUpdate) return null;

  const hasSemver = /^\d/.test(pendingUpdate.toVersion);
  const formattedToVersion = hasSemver ? `v${pendingUpdate.toVersion}` : pendingUpdate.toVersion;
  const versionBadgeLabel = pendingUpdate.fromVersion
    ? `v${pendingUpdate.fromVersion} → ${formattedToVersion}`
    : pendingUpdate.shortBuildTag
      ? `${formattedToVersion} · #${pendingUpdate.shortBuildTag}`
      : formattedToVersion;

  const handleRefreshNow = () => {
    setRefreshing(true);
    try {
      onBeforeRefresh?.();
    } catch {
      // ignore
    }
    window.location.reload();
  };

  const handleDismiss = () => {
    try {
      window.sessionStorage.setItem(DISMISSED_SIGNATURE_KEY, pendingUpdate.signature);
    } catch {
      // ignore
    }
    setDetailsOpen(false);
    setPendingUpdate(null);
  };

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        width: '100%',
        zIndex: 92,
        padding: isMobile ? '8px 12px 0' : '10px 24px 0',
        boxSizing: 'border-box',
        display: 'flex',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 960,
          background:
            'linear-gradient(90deg, rgba(16, 185, 129, 0.16) 0%, rgba(14, 14, 14, 0.96) 50%, rgba(255, 255, 255, 0.08) 100%)',
          border: '1px solid rgba(52, 211, 153, 0.48)',
          borderRadius: 15,
          padding: isMobile ? '9px 12px' : '10px 16px',
          backdropFilter: 'blur(16px)',
          WebkitBackdropFilter: 'blur(16px)',
          boxShadow: '0 14px 36px rgba(0, 0, 0, 0.58)',
          display: 'flex',
          flexDirection: 'column',
          gap: detailsOpen ? 8 : 0,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 9,
              minWidth: 0,
              flex: 1,
              flexWrap: 'wrap',
            }}
          >
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '2px 9px',
                borderRadius: 999,
                background: 'rgba(16, 185, 129, 0.22)',
                border: '1px solid rgba(52, 211, 153, 0.52)',
                color: '#6ee7b7',
                fontSize: 10.5,
                fontFamily: 'monospace',
                fontWeight: 700,
                letterSpacing: '0.02em',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: '#34d399',
                  boxShadow: '0 0 8px #34d399',
                }}
              />
              <span>NEW · {versionBadgeLabel}</span>
            </span>

            <div
              style={{
                minWidth: 0,
                flex: 1,
                fontSize: isMobile ? 11.5 : 12.5,
                color: '#ecfdf5',
                lineHeight: 1.42,
              }}
            >
              <strong style={{ color: '#fff7ed' }}>Build Update:</strong>{' '}
              <span>{pendingUpdate.headline}.</span>{' '}
              <span style={{ color: 'rgba(209, 250, 229, 0.78)', fontSize: isMobile ? 11 : 11.8 }}>
                Refresh when ready — your chat, drafts &amp; settings stay saved.
              </span>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexShrink: 0 }}>
            {pendingUpdate.highlights.length > 0 && (
              <button
                type="button"
                onClick={() => setDetailsOpen((prev) => !prev)}
                style={{
                  background: 'rgba(255, 255, 255, 0.06)',
                  border: '1px solid rgba(255, 255, 255, 0.16)',
                  color: '#fed7aa',
                  borderRadius: 999,
                  padding: '5px 10px',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                {detailsOpen ? 'Hide notes ▴' : "What's new ▾"}
              </button>
            )}
            <button
              type="button"
              disabled={refreshing}
              onClick={handleRefreshNow}
              style={{
                background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)',
                border: '1px solid rgba(167, 243, 208, 0.5)',
                color: '#04130d',
                borderRadius: 999,
                padding: '5px 13px',
                fontSize: 11.5,
                fontWeight: 700,
                cursor: refreshing ? 'wait' : 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              {refreshing ? 'Saving & Updating…' : `Refresh (${formattedToVersion})`}
            </button>
            <button
              type="button"
              disabled={refreshing}
              onClick={handleDismiss}
              style={{
                background: 'rgba(255, 255, 255, 0.07)',
                border: '1px solid rgba(255, 255, 255, 0.18)',
                color: '#cbd5e1',
                borderRadius: 999,
                padding: '5px 10px',
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
              title="Dismiss notification for this build"
            >
              Later ✕
            </button>
          </div>
        </div>

        {detailsOpen && pendingUpdate.highlights.length > 0 && (
          <div
            style={{
              borderTop: '1px solid rgba(255, 255, 255, 0.1)',
              paddingTop: 7,
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
              fontSize: 11.5,
              color: 'rgba(240, 253, 244, 0.88)',
            }}
          >
            <div
              style={{
                fontSize: 10.5,
                fontFamily: 'monospace',
                fontWeight: 700,
                color: '#fdba74',
                letterSpacing: '0.04em',
              }}
            >
              BUILD CHANGELOG · iWALLET {formattedToVersion}
            </div>
            {pendingUpdate.highlights.map((note, idx) => (
              <div key={idx} style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
                <span style={{ color: '#34d399', fontWeight: 700 }}>•</span>
                <span>{note}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
