'use client';

import React, { useMemo, useRef, useState } from 'react';
import VoiceBarcodeWave from './VoiceBarcodeWave';
import {
  filterHistoryRows,
  type HistoryFilterTab,
  type HistoryPanelData,
  type HistoryRowEntry,
} from '../lib/historyVoiceCommands';

export interface HistoryRowsPanelProps {
  panel: HistoryPanelData | null;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  selectedDigest: string | null;
  categoryFilter: HistoryFilterTab;
  searchQuery: string;
  aiState: 'idle' | 'listening' | 'thinking' | 'speaking';
  isLiveActive?: boolean;
  isLiveMuted?: boolean;
  liveTranscript: string;
  voiceStatus: string;
  latestAgentMessage: string;
  onSelectRowSilent: (digest: string | null) => void;
  onCategoryChange: (cat: HistoryFilterTab) => void;
  onSearchChange: (q: string) => void;
  onRefresh: () => void;
  onLoadMore: () => void;
  onLookupTargetUser: (target: string) => void;
  onResetToSelf: () => void;
  onStartVoice: () => void;
  onToggleLiveMute?: () => void;
  onStopLive?: () => void;
  onReadRowAloud: (spokenText: string) => void;
  onClose: () => void;
}

function shortHex(val?: string | null): string {
  const clean = (val || '').trim();
  if (clean.length <= 14) return clean;
  return `${clean.slice(0, 6)}…${clean.slice(-4)}`;
}

function formatRowTime(iso?: string | null): string {
  if (!iso) return 'Pending timestamp';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatFullTime(iso?: string | null): string {
  if (!iso) return 'Timestamp unavailable';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function rowBadgePalette(row: HistoryRowEntry): {
  icon: string;
  bg: string;
  border: string;
  color: string;
} {
  if (row.category === 'send' || row.direction === 'OUT') {
    return {
      icon: '↗',
      bg: 'rgba(255, 138, 43, 0.16)',
      border: '1px solid rgba(255, 148, 41, 0.42)',
      color: '#ffb366',
    };
  }
  if (row.category === 'receive' || row.direction === 'IN') {
    return {
      icon: '↙',
      bg: 'rgba(16, 185, 129, 0.16)',
      border: '1px solid rgba(52, 211, 153, 0.42)',
      color: '#6ee7b7',
    };
  }
  if (row.category === 'launchpad') {
    return {
      icon: '◈',
      bg: 'rgba(168, 85, 247, 0.16)',
      border: '1px solid rgba(192, 132, 252, 0.42)',
      color: '#d8b4fe',
    };
  }
  if (row.category === 'policy' || row.category === 'identity') {
    return {
      icon: '✓',
      bg: 'rgba(56, 189, 248, 0.16)',
      border: '1px solid rgba(125, 211, 252, 0.38)',
      color: '#7dd3fc',
    };
  }
  return {
    icon: '•',
    bg: 'rgba(255, 255, 255, 0.08)',
    border: '1px solid rgba(255, 255, 255, 0.18)',
    color: '#cbd5e1',
  };
}

export default function HistoryRowsPanel({
  panel,
  loading,
  loadingMore,
  error,
  selectedDigest,
  categoryFilter,
  searchQuery,
  aiState,
  isLiveActive,
  isLiveMuted,
  liveTranscript,
  voiceStatus,
  latestAgentMessage,
  onSelectRowSilent,
  onCategoryChange,
  onSearchChange,
  onRefresh,
  onLoadMore,
  onLookupTargetUser,
  onResetToSelf,
  onStartVoice,
  onToggleLiveMute,
  onStopLive,
  onReadRowAloud,
  onClose,
}: HistoryRowsPanelProps) {
  const [showUserLookup, setShowUserLookup] = useState(false);
  const [targetUserInput, setTargetUserInput] = useState('');
  const [copiedValue, setCopiedValue] = useState('');
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const allRows = panel?.transactions || [];

  const filteredRows = useMemo(
    () => filterHistoryRows(allRows, categoryFilter, searchQuery),
    [allRows, categoryFilter, searchQuery]
  );

  const selectedRow = useMemo(
    () => (selectedDigest ? allRows.find((r) => r.digest === selectedDigest) || null : null),
    [allRows, selectedDigest]
  );

  const selectedIndexInVisible = useMemo(() => {
    if (!selectedRow) return -1;
    return filteredRows.findIndex((r) => r.digest === selectedRow.digest);
  }, [filteredRows, selectedRow]);

  const counts = useMemo(() => {
    let send = 0;
    let receive = 0;
    let guardrails = 0;
    let launchpad = 0;
    for (const r of allRows) {
      if (r.category === 'send') send++;
      else if (r.category === 'receive') receive++;
      else if (r.category === 'policy' || r.category === 'identity') guardrails++;
      else if (r.category === 'launchpad') launchpad++;
    }
    return { all: allRows.length, send, receive, guardrails, launchpad };
  }, [allRows]);

  const handleCopy = (val: string) => {
    if (!val) return;
    navigator.clipboard.writeText(val);
    setCopiedValue(val);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedValue(''), 1500);
  };

  const subjectTitle = panel
    ? panel.isSelf
      ? `My History${panel.handle ? ` • ${panel.handle}` : ''}`
      : `User History • ${panel.handle || panel.suinsName || shortHex(panel.identityId)}`
    : 'Transaction History';

  return (
    <section
      aria-label="Scrollable User History Rows"
      style={{
        width: '100%',
        maxWidth: 620,
        flex: 1,
        minHeight: 0,
        boxSizing: 'border-box',
        background: 'linear-gradient(180deg, rgba(20, 10, 4, 0.95) 0%, rgba(9, 4, 2, 0.98) 100%)',
        border: '1px solid rgba(255, 148, 41, 0.38)',
        borderRadius: 22,
        padding: '14px 16px',
        boxShadow: '0 22px 58px rgba(0, 0, 0, 0.72)',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        textAlign: 'left',
        overflow: 'hidden',
      }}
    >
      {/* Top Header Bar */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
          <span
            style={{
              fontSize: 13.5,
              fontWeight: 700,
              color: '#fff7ed',
              letterSpacing: '-0.01em',
            }}
          >
            {subjectTitle}
          </span>
          {panel && (
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 700,
                fontFamily: 'monospace',
                padding: '2px 8px',
                borderRadius: 999,
                background: 'rgba(255, 138, 43, 0.16)',
                border: '1px solid rgba(255, 148, 41, 0.38)',
                color: '#ffb366',
              }}
            >
              {allRows.length} {allRows.length === 1 ? 'row' : 'rows'}
            </span>
          )}
          {panel?.suinsName && (
            <span
              style={{
                fontSize: 10.5,
                fontFamily: 'monospace',
                color: '#6ee7b7',
              }}
            >
              {panel.suinsName}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          {panel && !panel.isSelf && (
            <button
              type="button"
              onClick={onResetToSelf}
              style={{
                background: 'rgba(16, 185, 129, 0.16)',
                border: '1px solid rgba(52, 211, 153, 0.4)',
                color: '#6ee7b7',
                borderRadius: 999,
                padding: '4px 9px',
                fontSize: 10.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
              title="Switch back to your own iWallet history"
            >
              My History
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowUserLookup((v) => !v)}
            style={{
              background: showUserLookup
                ? 'rgba(255, 148, 41, 0.22)'
                : 'rgba(255, 255, 255, 0.06)',
              border: showUserLookup
                ? '1px solid rgba(255, 148, 41, 0.5)'
                : '1px solid rgba(255, 255, 255, 0.14)',
              color: showUserLookup ? '#ffb366' : '#cbd5e1',
              borderRadius: 999,
              padding: '4px 9px',
              fontSize: 10.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
            title="Pull up any @username's on-chain history"
          >
            @User
          </button>
          {isLiveActive ? (
            <>
              <button
                type="button"
                onClick={onToggleLiveMute}
                style={{
                  background: isLiveMuted
                    ? 'rgba(245, 158, 11, 0.2)'
                    : 'rgba(16, 185, 129, 0.2)',
                  border: isLiveMuted
                    ? '1px solid rgba(251, 191, 36, 0.5)'
                    : '1px solid rgba(52, 211, 153, 0.55)',
                  color: isLiveMuted ? '#fde68a' : '#6ee7b7',
                  borderRadius: 999,
                  padding: '4px 9px',
                  fontSize: 10.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
                title={isLiveMuted ? 'Unmute Live microphone' : 'Mute Live microphone'}
              >
                {isLiveMuted ? '🔇 Muted' : '● LIVE'}
              </button>
              <button
                type="button"
                onClick={onStopLive}
                style={{
                  background: 'rgba(239, 68, 68, 0.2)',
                  border: '1px solid rgba(248, 113, 113, 0.5)',
                  color: '#fecaca',
                  borderRadius: 999,
                  padding: '4px 9px',
                  fontSize: 10.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
                title="End continuous Gemini Live voice session"
              >
                End Live
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onStartVoice}
              style={{
                background:
                  aiState === 'listening'
                    ? 'rgba(239, 68, 68, 0.24)'
                    : 'rgba(255, 138, 43, 0.16)',
                border:
                  aiState === 'listening'
                    ? '1px solid rgba(248, 113, 113, 0.55)'
                    : '1px solid rgba(255, 148, 41, 0.42)',
                color: aiState === 'listening' ? '#fecaca' : '#ffd8b0',
                borderRadius: 999,
                padding: '4px 10px',
                fontSize: 10.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
              title='Start Gemini Live voice (e.g. "Open row 3" or "Back to rows")'
            >
              {aiState === 'listening' ? '🔴 Listening...' : '🎙️ Live Voice'}
            </button>
          )}
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            style={{
              background: 'rgba(255, 255, 255, 0.06)',
              border: '1px solid rgba(255, 255, 255, 0.14)',
              color: '#e2e8f0',
              borderRadius: 999,
              padding: '4px 8px',
              fontSize: 11,
              cursor: loading ? 'wait' : 'pointer',
            }}
            title="Refresh history rows"
          >
            {loading ? '…' : '↻'}
          </button>
          <button
            type="button"
            onClick={onClose}
            style={{
              background: 'rgba(255, 255, 255, 0.07)',
              border: '1px solid rgba(255, 255, 255, 0.15)',
              color: 'rgba(255, 247, 237, 0.78)',
              width: 26,
              height: 26,
              borderRadius: 999,
              fontSize: 11.5,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
            title="Close History & return to 3D orb"
          >
            ✕
          </button>
        </div>
      </div>

      {/* Optional @username History Lookup Bar */}
      {showUserLookup && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!targetUserInput.trim()) return;
            onLookupTargetUser(targetUserInput.trim());
            setShowUserLookup(false);
            setTargetUserInput('');
          }}
          style={{
            display: 'flex',
            gap: 6,
            flexShrink: 0,
          }}
        >
          <input
            type="text"
            value={targetUserInput}
            onChange={(e) => setTargetUserInput(e.target.value)}
            placeholder="Enter @username, name.iwallet.sui, or 0x... vault ID"
            style={{
              flex: 1,
              background: 'rgba(0, 0, 0, 0.42)',
              border: '1px solid rgba(255, 148, 41, 0.35)',
              borderRadius: 10,
              padding: '6px 10px',
              color: '#fff7ed',
              fontSize: 11.5,
              outline: 'none',
            }}
          />
          <button
            type="submit"
            disabled={!targetUserInput.trim() || loading}
            style={{
              background: 'linear-gradient(135deg, #ff9429 0%, #e04f00 100%)',
              border: 'none',
              color: '#ffffff',
              borderRadius: 10,
              padding: '6px 12px',
              fontSize: 11.5,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            Load Rows
          </button>
        </form>
      )}

      {/* Live Voice Activity Strip (Replaces Orb Visual Feedback While History Is Open) */}
      {aiState !== 'idle' && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            background: 'rgba(255, 138, 43, 0.1)',
            border: '1px solid rgba(255, 148, 41, 0.32)',
            borderRadius: 12,
            padding: '6px 11px',
            flexShrink: 0,
          }}
        >
          <div
            style={{
              fontSize: 11.5,
              color: '#fff7ed',
              minWidth: 0,
              flex: 1,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {aiState === 'listening'
              ? liveTranscript || 'Listening — say e.g. "Open row 2" or "Back to rows"...'
              : aiState === 'thinking'
                ? voiceStatus || 'Processing command...'
                : latestAgentMessage || 'Speaking...'}
          </div>
          {(aiState === 'listening' || aiState === 'speaking') && (
            <VoiceBarcodeWave
              mode={aiState === 'listening' ? 'listening' : 'speaking'}
              width={96}
              height={26}
              compact
            />
          )}
        </div>
      )}

      {/* Error State */}
      {error && (
        <div
          style={{
            background: 'rgba(244, 63, 94, 0.14)',
            border: '1px solid rgba(244, 63, 94, 0.38)',
            borderRadius: 12,
            padding: '9px 12px',
            fontSize: 12,
            color: '#fda4af',
            flexShrink: 0,
          }}
        >
          {error}
        </div>
      )}

      {/* Loading Skeleton */}
      {loading && !panel ? (
        <div
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            color: 'rgba(255, 247, 237, 0.68)',
            fontSize: 12.5,
            padding: '28px 12px',
          }}
        >
          <span>Loading on-chain history rows from Sui Testnet…</span>
        </div>
      ) : selectedRow ? (
        /* =========================================================
           ROW DETAIL VIEW (Opened via Silent Click or Spoken Voice)
           ========================================================= */
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            overflow: 'hidden',
          }}
        >
          {/* Detail Sub-Header: Back to All Rows + Prev/Next + Read Aloud */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
              paddingBottom: 6,
              borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
              flexShrink: 0,
            }}
          >
            <button
              type="button"
              onClick={() => onSelectRowSilent(null)}
              style={{
                background: 'rgba(255, 255, 255, 0.07)',
                border: '1px solid rgba(255, 255, 255, 0.16)',
                color: '#fff7ed',
                borderRadius: 999,
                padding: '5px 11px',
                fontSize: 11.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              ← All Rows ({filteredRows.length})
            </button>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                onClick={() => onReadRowAloud(selectedRow.spokenDetail)}
                style={{
                  background: 'rgba(16, 185, 129, 0.15)',
                  border: '1px solid rgba(52, 211, 153, 0.38)',
                  color: '#6ee7b7',
                  borderRadius: 999,
                  padding: '4px 10px',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
                title="Read this row's details aloud"
              >
                🔊 Read
              </button>
              <button
                type="button"
                disabled={selectedIndexInVisible <= 0}
                onClick={() => {
                  const prev = filteredRows[selectedIndexInVisible - 1];
                  if (prev) onSelectRowSilent(prev.digest);
                }}
                style={{
                  background: 'rgba(255, 255, 255, 0.06)',
                  border: '1px solid rgba(255, 255, 255, 0.14)',
                  color: selectedIndexInVisible > 0 ? '#fff7ed' : '#64748b',
                  borderRadius: 8,
                  padding: '4px 8px',
                  fontSize: 11,
                  cursor: selectedIndexInVisible > 0 ? 'pointer' : 'not-allowed',
                }}
                title="Previous row"
              >
                ‹ Prev
              </button>
              <button
                type="button"
                disabled={
                  selectedIndexInVisible < 0 || selectedIndexInVisible >= filteredRows.length - 1
                }
                onClick={() => {
                  const next = filteredRows[selectedIndexInVisible + 1];
                  if (next) onSelectRowSilent(next.digest);
                }}
                style={{
                  background: 'rgba(255, 255, 255, 0.06)',
                  border: '1px solid rgba(255, 255, 255, 0.14)',
                  color:
                    selectedIndexInVisible >= 0 &&
                    selectedIndexInVisible < filteredRows.length - 1
                      ? '#fff7ed'
                      : '#64748b',
                  borderRadius: 8,
                  padding: '4px 8px',
                  fontSize: 11,
                  cursor:
                    selectedIndexInVisible >= 0 &&
                    selectedIndexInVisible < filteredRows.length - 1
                      ? 'pointer'
                      : 'not-allowed',
                }}
                title="Next row"
              >
                Next ›
              </button>
            </div>
          </div>

          {/* Scrollable Detail Content */}
          <div
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              paddingRight: 4,
            }}
          >
            <div
              style={{
                background: 'rgba(0, 0, 0, 0.36)',
                border: '1px solid rgba(255, 148, 41, 0.3)',
                borderRadius: 14,
                padding: '12px 14px',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                  <span
                    style={{
                      fontSize: 10.5,
                      fontWeight: 800,
                      fontFamily: 'monospace',
                      padding: '2px 8px',
                      borderRadius: 999,
                      background: 'rgba(255, 148, 41, 0.22)',
                      border: '1px solid rgba(255, 148, 41, 0.5)',
                      color: '#ffd8b0',
                    }}
                  >
                    ROW #{selectedRow.rowNumber}
                  </span>
                  <span
                    style={{
                      fontSize: 10,
                      fontWeight: 700,
                      padding: '2px 8px',
                      borderRadius: 999,
                      background:
                        selectedRow.status === 'SUCCESS'
                          ? 'rgba(16, 185, 129, 0.18)'
                          : 'rgba(244, 63, 94, 0.18)',
                      border:
                        selectedRow.status === 'SUCCESS'
                          ? '1px solid rgba(52, 211, 153, 0.42)'
                          : '1px solid rgba(244, 63, 94, 0.42)',
                      color: selectedRow.status === 'SUCCESS' ? '#6ee7b7' : '#fda4af',
                    }}
                  >
                    ✓ {selectedRow.status}
                  </span>
                </div>
                <span style={{ fontSize: 11, fontFamily: 'monospace', color: '#94a3b8' }}>
                  {formatFullTime(selectedRow.timestamp)}
                </span>
              </div>

              <div style={{ fontSize: 15, fontWeight: 700, color: '#fff7ed', marginTop: 2 }}>
                {selectedRow.title}
              </div>
              <div style={{ fontSize: 12, color: 'rgba(255, 247, 237, 0.68)' }}>
                {selectedRow.subtitle}
              </div>
            </div>

            {/* Digest & Suiscan Bar */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
                background: 'rgba(255, 122, 26, 0.1)',
                border: '1px solid rgba(255, 138, 43, 0.3)',
                borderRadius: 11,
                padding: '8px 11px',
                fontSize: 11.5,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0, flex: 1 }}>
                <span style={{ color: '#ffb366', fontWeight: 700, flexShrink: 0 }}>Tx Digest:</span>
                <code
                  style={{
                    color: '#fff7ed',
                    fontFamily: 'monospace',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  title={selectedRow.digest}
                >
                  {selectedRow.digest}
                </code>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                <button
                  type="button"
                  onClick={() => handleCopy(selectedRow.digest)}
                  style={{
                    background: 'rgba(255, 255, 255, 0.09)',
                    border: '1px solid rgba(255, 255, 255, 0.16)',
                    color: '#fff7ed',
                    borderRadius: 6,
                    padding: '3px 8px',
                    fontSize: 10.5,
                    cursor: 'pointer',
                  }}
                >
                  {copiedValue === selectedRow.digest ? '✓ Copied' : 'Copy'}
                </button>
                <a
                  href={selectedRow.suiscanUrl}
                  target="_blank"
                  rel="noreferrer"
                  style={{
                    color: '#ffb366',
                    fontWeight: 700,
                    textDecoration: 'underline',
                    whiteSpace: 'nowrap',
                  }}
                >
                  Suiscan ↗
                </a>
              </div>
            </div>

            {/* KPI Metrics Grid */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                gap: 8,
              }}
            >
              {selectedRow.amountFormatted && (
                <div
                  style={{
                    background: 'rgba(0, 0, 0, 0.42)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    borderRadius: 10,
                    padding: '8px 10px',
                  }}
                >
                  <div style={{ fontSize: 10, color: '#94a3b8' }}>Amount / Impact</div>
                  <div
                    style={{
                      fontSize: 13,
                      fontWeight: 700,
                      fontFamily: 'monospace',
                      color:
                        selectedRow.direction === 'IN'
                          ? '#6ee7b7'
                          : selectedRow.direction === 'OUT'
                            ? '#ffb366'
                            : '#fff7ed',
                      marginTop: 2,
                    }}
                  >
                    {selectedRow.amountFormatted}
                  </div>
                </div>
              )}

              <div
                style={{
                  background: 'rgba(0, 0, 0, 0.42)',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  borderRadius: 10,
                  padding: '8px 10px',
                }}
              >
                <div style={{ fontSize: 10, color: '#94a3b8' }}>Protocol & Action</div>
                <div
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    fontFamily: 'monospace',
                    color: '#fff7ed',
                    marginTop: 2,
                  }}
                >
                  {selectedRow.protocol} :: {selectedRow.action}
                </div>
              </div>

              {(selectedRow.counterpartyHandle || selectedRow.counterpartyAddress) && (
                <div
                  style={{
                    background: 'rgba(0, 0, 0, 0.42)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    borderRadius: 10,
                    padding: '8px 10px',
                  }}
                >
                  <div style={{ fontSize: 10, color: '#94a3b8' }}>Counterparty</div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                      marginTop: 2,
                    }}
                  >
                    <span
                      style={{
                        fontSize: 12,
                        fontWeight: 700,
                        color: selectedRow.counterpartyHandle ? '#6ee7b7' : '#e2e8f0',
                        fontFamily: 'monospace',
                      }}
                      title={selectedRow.counterpartyAddress || ''}
                    >
                      {selectedRow.counterpartyHandle
                        ? `${selectedRow.counterpartyHandle} (${selectedRow.counterpartyDomain || ''})`
                        : shortHex(selectedRow.counterpartyAddress)}
                    </span>
                    {selectedRow.counterpartyAddress && (
                      <button
                        type="button"
                        onClick={() => handleCopy(selectedRow.counterpartyAddress!)}
                        style={{
                          background: 'rgba(255,255,255,0.08)',
                          border: '1px solid rgba(255,255,255,0.15)',
                          color: '#fff7ed',
                          borderRadius: 5,
                          padding: '1px 6px',
                          fontSize: 9.5,
                          cursor: 'pointer',
                        }}
                      >
                        {copiedValue === selectedRow.counterpartyAddress ? '✓' : 'Copy'}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {selectedRow.checkpoint !== null && (
                <div
                  style={{
                    background: 'rgba(0, 0, 0, 0.42)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    borderRadius: 10,
                    padding: '8px 10px',
                  }}
                >
                  <div style={{ fontSize: 10, color: '#94a3b8' }}>Sui Checkpoint</div>
                  <div
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      fontFamily: 'monospace',
                      color: '#cbd5e1',
                      marginTop: 2,
                    }}
                  >
                    #{selectedRow.checkpoint.toLocaleString('en-US')}
                  </div>
                </div>
              )}
            </div>

            {/* Balance Changes */}
            {selectedRow.balanceChanges.length > 0 && (
              <div
                style={{
                  background: 'rgba(255, 255, 255, 0.03)',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  borderRadius: 12,
                  padding: '9px 12px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ fontSize: 10.5, fontWeight: 700, color: '#fdba74' }}>
                  On-Chain Balance Changes ({selectedRow.balanceChanges.length})
                </div>
                {selectedRow.balanceChanges.map((bc, idx) => {
                  const isNeg = bc.amount.startsWith('-');
                  return (
                    <div
                      key={idx}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                        fontSize: 11.5,
                        fontFamily: 'monospace',
                        padding: '4px 8px',
                        borderRadius: 8,
                        background: 'rgba(0, 0, 0, 0.32)',
                      }}
                    >
                      <span style={{ color: '#cbd5e1' }} title={bc.owner}>
                        {bc.ownerHandle
                          ? `${bc.ownerHandle} (${shortHex(bc.owner)})`
                          : shortHex(bc.owner)}
                      </span>
                      <span
                        style={{
                          fontWeight: 700,
                          color: isNeg ? '#fda4af' : '#6ee7b7',
                        }}
                      >
                        {bc.formattedAmount}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Move Calls & Emitted Events */}
            {(selectedRow.moveCalls.length > 0 || selectedRow.events.length > 0) && (
              <div
                style={{
                  background: 'rgba(255, 255, 255, 0.025)',
                  border: '1px solid rgba(255, 255, 255, 0.07)',
                  borderRadius: 12,
                  padding: '9px 12px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                {selectedRow.moveCalls.length > 0 && (
                  <>
                    <div style={{ fontSize: 10.5, fontWeight: 700, color: '#93c5fd' }}>
                      Move Calls ({selectedRow.moveCalls.length})
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                      {selectedRow.moveCalls.map((mc, idx) => (
                        <span
                          key={idx}
                          style={{
                            fontSize: 10.5,
                            fontFamily: 'monospace',
                            padding: '3px 8px',
                            borderRadius: 6,
                            background: 'rgba(56, 189, 248, 0.1)',
                            border: '1px solid rgba(56, 189, 248, 0.25)',
                            color: '#bae6fd',
                          }}
                          title={`${mc.packageAddress}::${mc.module}::${mc.function}`}
                        >
                          {mc.module}::{mc.function}
                        </span>
                      ))}
                    </div>
                  </>
                )}

                {selectedRow.events.length > 0 && (
                  <>
                    <div
                      style={{
                        fontSize: 10.5,
                        fontWeight: 700,
                        color: '#c4b5fd',
                        marginTop: selectedRow.moveCalls.length > 0 ? 4 : 0,
                      }}
                    >
                      On-Chain Events ({selectedRow.events.length})
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {selectedRow.events.map((ev, idx) => (
                        <div
                          key={idx}
                          style={{
                            fontSize: 10.5,
                            fontFamily: 'monospace',
                            padding: '5px 8px',
                            borderRadius: 7,
                            background: 'rgba(0, 0, 0, 0.35)',
                            color: '#e2e8f0',
                            wordBreak: 'break-all',
                          }}
                        >
                          <strong style={{ color: '#ddd6fe' }}>{ev.shortName}</strong>
                          {ev.data && Object.keys(ev.data).length > 0 ? (
                            <span style={{ color: '#94a3b8' }}>
                              {' '}
                              — {JSON.stringify(ev.data).slice(0, 200)}
                            </span>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      ) : (
        /* =========================================================
           SCROLLABLE ROWS LIST VIEW (Default View)
           ========================================================= */
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            overflow: 'hidden',
          }}
        >
          {/* Filter Pills + Search Input */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 7,
              flexShrink: 0,
            }}
          >
            <div style={{ display: 'flex', gap: 5, overflowX: 'auto', paddingBottom: 2 }}>
              {(
                [
                  { id: 'all', label: `All (${counts.all})` },
                  { id: 'send', label: `Sent ↗ (${counts.send})` },
                  { id: 'receive', label: `Received ↙ (${counts.receive})` },
                  { id: 'guardrails', label: `Guardrails (${counts.guardrails})` },
                  { id: 'launchpad', label: `Launchpad (${counts.launchpad})` },
                ] as Array<{ id: HistoryFilterTab; label: string }>
              ).map((tab) => {
                const active = categoryFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => onCategoryChange(tab.id)}
                    style={{
                      background: active
                        ? 'rgba(255, 148, 41, 0.22)'
                        : 'rgba(255, 255, 255, 0.04)',
                      border: active
                        ? '1px solid rgba(255, 148, 41, 0.55)'
                        : '1px solid rgba(255, 255, 255, 0.1)',
                      color: active ? '#fff7ed' : '#94a3b8',
                      borderRadius: 999,
                      padding: '4px 10px',
                      fontSize: 10.8,
                      fontWeight: 600,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="Search rows by @user, token, action, #row, or digest..."
                style={{
                  flex: 1,
                  background: 'rgba(0, 0, 0, 0.36)',
                  border: '1px solid rgba(255, 255, 255, 0.12)',
                  borderRadius: 10,
                  padding: '6px 10px',
                  color: '#fff7ed',
                  fontSize: 11.5,
                  outline: 'none',
                }}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => onSearchChange('')}
                  style={{
                    background: 'rgba(255,255,255,0.06)',
                    border: '1px solid rgba(255,255,255,0.12)',
                    color: '#cbd5e1',
                    borderRadius: 8,
                    padding: '5px 8px',
                    fontSize: 10.5,
                    cursor: 'pointer',
                  }}
                >
                  Clear
                </button>
              )}
            </div>

            <div
              style={{
                fontSize: 10.8,
                color: 'rgba(255, 216, 176, 0.72)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <span>🎙️ Tap mic &amp; say &ldquo;Open row 2&rdquo; — or click any row for details</span>
              {filteredRows.length !== allRows.length && (
                <span style={{ fontFamily: 'monospace' }}>
                  Showing {filteredRows.length} of {allRows.length}
                </span>
              )}
            </div>
          </div>

          {/* Scrollable Rows Viewport */}
          <div
            role="list"
            aria-label="History rows"
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              paddingRight: 4,
            }}
          >
            {filteredRows.length === 0 ? (
              <div
                style={{
                  padding: '28px 14px',
                  textAlign: 'center',
                  color: '#94a3b8',
                  fontSize: 12.5,
                  background: 'rgba(255, 255, 255, 0.02)',
                  border: '1px dashed rgba(255, 255, 255, 0.1)',
                  borderRadius: 14,
                }}
              >
                {allRows.length === 0
                  ? 'No on-chain transactions recorded for this iWallet yet.'
                  : 'No history rows match the current filter.'}
              </div>
            ) : (
              filteredRows.map((row) => {
                const badge = rowBadgePalette(row);
                return (
                  <button
                    key={row.digest || row.rowNumber}
                    type="button"
                    role="listitem"
                    onClick={() => onSelectRowSilent(row.digest)}
                    style={{
                      width: '100%',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      padding: '9px 11px',
                      borderRadius: 13,
                      background: 'rgba(255, 255, 255, 0.03)',
                      border: '1px solid rgba(255, 255, 255, 0.09)',
                      color: '#fff7ed',
                      cursor: 'pointer',
                      textAlign: 'left',
                      transition: 'border-color 0.14s ease, background 0.14s ease',
                      flexShrink: 0,
                    }}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.borderColor = 'rgba(255, 148, 41, 0.48)';
                      e.currentTarget.style.background = 'rgba(255, 148, 41, 0.09)';
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.borderColor = 'rgba(255, 255, 255, 0.09)';
                      e.currentTarget.style.background = 'rgba(255, 255, 255, 0.03)';
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        minWidth: 0,
                        flex: 1,
                      }}
                    >
                      {/* Row Number + Direction Icon */}
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          flexShrink: 0,
                        }}
                      >
                        <span
                          style={{
                            minWidth: 28,
                            textAlign: 'center',
                            fontSize: 10.5,
                            fontWeight: 700,
                            fontFamily: 'monospace',
                            padding: '3px 6px',
                            borderRadius: 7,
                            background: 'rgba(0, 0, 0, 0.48)',
                            border: '1px solid rgba(255, 255, 255, 0.12)',
                            color: '#fed7aa',
                          }}
                        >
                          #{row.rowNumber}
                        </span>
                        <span
                          style={{
                            width: 26,
                            height: 26,
                            borderRadius: 8,
                            background: badge.bg,
                            border: badge.border,
                            color: badge.color,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontSize: 12.5,
                            fontWeight: 800,
                          }}
                        >
                          {badge.icon}
                        </span>
                      </div>

                      {/* Title + Subtitle + Timestamp */}
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 2,
                          minWidth: 0,
                          flex: 1,
                        }}
                      >
                        <div
                          style={{
                            fontSize: 12.8,
                            fontWeight: 700,
                            color: '#fff7ed',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {row.title}
                        </div>
                        <div
                          style={{
                            fontSize: 10.8,
                            color: '#94a3b8',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {formatRowTime(row.timestamp)} • {row.subtitle}
                        </div>
                      </div>
                    </div>

                    {/* Right Side: Amount Pill + Chevron */}
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        flexShrink: 0,
                      }}
                    >
                      {row.amountFormatted && (
                        <span
                          style={{
                            fontSize: 11.5,
                            fontWeight: 700,
                            fontFamily: 'monospace',
                            color:
                              row.direction === 'IN'
                                ? '#6ee7b7'
                                : row.direction === 'OUT'
                                  ? '#ffb366'
                                  : '#cbd5e1',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {row.amountFormatted}
                        </span>
                      )}
                      <span style={{ color: '#fdba74', fontSize: 15, fontWeight: 700 }}>›</span>
                    </div>
                  </button>
                );
              })
            )}

            {panel?.hasMoreOnChain && panel.nextCursor && (
              <button
                type="button"
                disabled={loadingMore}
                onClick={onLoadMore}
                style={{
                  marginTop: 4,
                  background: 'rgba(255, 138, 43, 0.14)',
                  border: '1px solid rgba(255, 148, 41, 0.36)',
                  color: '#ffb366',
                  borderRadius: 11,
                  padding: '8px 12px',
                  fontSize: 11.5,
                  fontWeight: 700,
                  cursor: loadingMore ? 'wait' : 'pointer',
                  flexShrink: 0,
                }}
              >
                {loadingMore ? 'Loading older rows…' : 'Load older on-chain history rows ↓'}
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
