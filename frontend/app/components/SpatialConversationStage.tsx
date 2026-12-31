'use client';

import React, {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type {
  LiveWorkerProgressRun,
  LiveWorkerTraceSummary,
} from '../lib/liveVoiceDiagnostics';
import {
  ChatChartRenderer,
  type ChatChartSpecClient,
} from './EChartsVisualizationCard';
import NftArtStudioCard from './NftArtStudioCard';
import A2UISurfaceRenderer from './a2ui/A2UISurfaceRenderer';
import {
  filterValidA2UISurfaces,
  type A2UIActionDispatchResult,
  type A2UIActionEnvelopeClient,
  type A2UISurfaceEnvelopeClient,
} from '../lib/a2ui';
import type { NftArtStudioPayloadClient, NftArtworkSelection } from '../lib/dicebearCatalog';
import { splitTextWithHighlights } from '../lib/chatSearch';
import { sanitizeAgentDisplayText } from '../lib/sanitizeDisplayText';
import {
  computeCenteredScrollTop,
  scrollContainerToTop,
  type AdaptiveScrollHandle,
} from '../lib/chatScroll';
import {
  formatDayDivider,
  formatMessageDateTime,
  formatTooltipFullDateTime,
  msUntilNextLocalMidnight,
  type DayDividerDescriptor,
} from '../lib/chatTimestamps';
import { getStudioTheme, type StudioThemeMode } from '../lib/studioTheme';

export interface SpatialConversationStageHandle {
  jumpToTurn: (turnKey: string) => boolean;
}

export interface SpatialTurnMessage {
  id?: string;
  createdAtMs?: number;
  role: 'user' | 'agent';
  text: string;
  timestamp?: string;
  receipts?: any[];
  charts?: ChatChartSpecClient[];
  nftArtStudio?: NftArtStudioPayloadClient;
  a2uiSurfaces?: A2UISurfaceEnvelopeClient[];
  workerTrace?: LiveWorkerTraceSummary;
  fromLiveTool?: boolean;
  animateReveal?: boolean;
}

export interface SpatialConversationStageProps {
  aiState: 'idle' | 'listening' | 'thinking' | 'speaking';
  isMobile: boolean;
  themeMode?: StudioThemeMode;
  hideEmptyPrompt?: boolean;
  agentDisplayName: string;
  wakeSubdomainLabel?: string;
  messages: SpatialTurnMessage[];
  liveTranscript: string;
  liveOutputText: string;
  voiceStatus: string;
  liveProgressRun?: LiveWorkerProgressRun | null;
  liveError: string | null;
  liveAvailable: boolean | null;
  isLiveActive: boolean;
  isStandbyWake?: boolean;
  isLiveConnecting: boolean;
  isLiveMuted: boolean;
  hasOverlayCards: boolean;
  hasActiveBottomPill?: boolean;
  searchQuery?: string;
  matchedTurnKeys?: ReadonlySet<string>;
  activeJumpTurnKey?: string | null;
  jumpNonce?: number;
  isSearchOpen?: boolean;
  viewingHistoricalWindow?: boolean;
  isLoadingMessages?: boolean;
  onReturnToLatest?: () => void;
  onCancelLiveTurn?: () => void;
  activeArtStudioTurnKey?: string | null;
  onActivateArtStudioTurn?: (turnKey: string) => void;
  onNftArtworkSelectionChange?: (selection: NftArtworkSelection) => void;
  onA2UIAction?: (
    envelope: A2UIActionEnvelopeClient
  ) => Promise<A2UIActionDispatchResult | void> | void;
  renderTurnReceipts?: (
    receipts: any[],
    turnKey?: string,
    isSearchFocused?: boolean,
    turnCreatedAtMs?: number
  ) => React.ReactNode;
  renderActiveOverlayCards?: () => React.ReactNode;
}

const LiveElapsedClock = React.memo(function LiveElapsedClock({
  startedAtMs,
}: {
  startedAtMs?: number;
}) {
  const [elapsedTenths, setElapsedTenths] = useState(0);
  useEffect(() => {
    const baseMs = startedAtMs || Date.now();
    const update = () => {
      setElapsedTenths(Math.max(0, Math.floor((Date.now() - baseMs) / 100)));
    };
    update();
    const id = setInterval(update, 100);
    return () => clearInterval(id);
  }, [startedAtMs]);
  return <>{`${(elapsedTenths / 10).toFixed(1)}s`}</>;
});

export function formatTurnClockTime(date: Date = new Date()): string {
  return formatMessageDateTime(date.getTime());
}

function formatTelegramBubbleClock(createdAtMs?: number, fallback?: string): string {
  if (typeof createdAtMs === 'number' && Number.isFinite(createdAtMs) && createdAtMs > 0) {
    try {
      return new Date(createdAtMs).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
    } catch {
      // fallback below
    }
  }
  const raw = String(fallback || '').trim();
  const hhmm = raw.match(/\b(\d{1,2}:\d{2})\b/);
  if (hhmm) return hhmm[1];
  return formatMessageDateTime(createdAtMs, fallback);
}

export { sanitizeAgentDisplayText };

export function cleanSpatialProse(raw: string): string {
  if (!raw) return '';
  const safe = sanitizeAgentDisplayText(raw);
  return safe
    .replace(/([^\n])[ \t]+#{1,6}[ \t]+/g, '$1\n\n')
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]*-{3,}[ \t]*$/gm, '')
    .replace(/[ \t]+-{3,}[ \t]+/g, '\n\n')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[.,!?:;)\s]|$)/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^[ \t]*[-*]\s+/gm, '• ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

type InlineProseToken =
  | { kind: 'text'; value: string }
  | { kind: 'link'; label: string; href: string };

const INLINE_MD_LINK_RE = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g;

function parseInlineMarkdownLinks(text: string): InlineProseToken[] {
  const tokens: InlineProseToken[] = [];
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  INLINE_MD_LINK_RE.lastIndex = 0;
  while ((match = INLINE_MD_LINK_RE.exec(text)) !== null) {
    if (match.index > lastIdx) {
      tokens.push({ kind: 'text', value: text.slice(lastIdx, match.index) });
    }
    tokens.push({ kind: 'link', label: match[1], href: match[2] });
    lastIdx = match.index + match[0].length;
  }
  if (lastIdx < text.length) {
    tokens.push({ kind: 'text', value: text.slice(lastIdx) });
  }
  return tokens;
}

function visibleLengthOfProse(text: string): number {
  const tokens = parseInlineMarkdownLinks(text);
  let total = 0;
  for (const t of tokens) {
    total += t.kind === 'link' ? t.label.length : t.value.length;
  }
  return total;
}

function sliceProsePreservingLinks(text: string, visibleChars: number): string {
  const tokens = parseInlineMarkdownLinks(text);
  let remaining = visibleChars;
  let out = '';
  for (const t of tokens) {
    if (remaining <= 0) break;
    if (t.kind === 'text') {
      out += t.value.slice(0, remaining);
      remaining -= t.value.length;
    } else {
      const part = t.label.slice(0, remaining);
      out += `[${part}](${t.href})`;
      remaining -= t.label.length;
    }
  }
  return out;
}

function HighlightedPlainSegment({
  text,
  query,
  isFocusedTurn = false,
}: {
  text: string;
  query?: string;
  isFocusedTurn?: boolean;
}) {
  if (!query || !query.trim()) {
    return <>{text}</>;
  }
  const segments = splitTextWithHighlights(text, query);
  return (
    <>
      {segments.map((seg, i) =>
        seg.highlight ? (
          <mark
            key={i}
            style={{
              background: isFocusedTurn
                ? 'var(--hig-tint-border)'
                : 'var(--hig-tint-soft)',
              color: '#fff1ec',
              borderRadius: 5,
              padding: '0 3px',
              boxShadow: isFocusedTurn ? '0 0 12px var(--hig-tint-border)' : 'none',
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

function HighlightedProse({
  text,
  query,
  isFocusedTurn = false,
}: {
  text: string;
  query?: string;
  isFocusedTurn?: boolean;
}) {
  const tokens = parseInlineMarkdownLinks(text);
  if (tokens.length === 1 && tokens[0].kind === 'text') {
    return <HighlightedPlainSegment text={text} query={query} isFocusedTurn={isFocusedTurn} />;
  }
  return (
    <>
      {tokens.map((tok, i) =>
        tok.kind === 'link' ? (
          <a
            key={i}
            href={tok.href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            style={{
              color: 'var(--hig-tint)',
              textDecoration: 'underline',
              textDecorationColor: 'var(--hig-tint-border)',
              textUnderlineOffset: '2px',
              fontWeight: 600,
            }}
          >
            <HighlightedPlainSegment text={tok.label} query={query} isFocusedTurn={isFocusedTurn} />
          </a>
        ) : (
          <HighlightedPlainSegment
            key={i}
            text={tok.value}
            query={query}
            isFocusedTurn={isFocusedTurn}
          />
        )
      )}
    </>
  );
}

/**
 * Progressively spells out the AI's spoken words on screen at natural speech cadence,
 * supporting both streaming chunks (Gemini Live `outputTranscription`) and full-turn
 * replies (`/api/chat`).
 */
function ProgressiveSpelledText({
  text,
  animate,
  isStreaming,
  isMobile,
  searchQuery,
  isFocusedTurn,
  onTick,
}: {
  text: string;
  animate: boolean;
  isStreaming?: boolean;
  isMobile?: boolean;
  searchQuery?: string;
  isFocusedTurn?: boolean;
  onTick?: () => void;
}) {
  const cleanText = cleanSpatialProse(text);
  const totalDisplayLen = visibleLengthOfProse(cleanText);
  const [visibleLen, setVisibleLen] = useState<number>(() => (animate ? 0 : totalDisplayLen));
  const targetLenRef = useRef(totalDisplayLen);
  targetLenRef.current = totalDisplayLen;
  const onTickRef = useRef(onTick);
  onTickRef.current = onTick;

  useEffect(() => {
    if (!animate) {
      setVisibleLen(totalDisplayLen);
      return;
    }
    setVisibleLen((prev) => (prev > totalDisplayLen ? totalDisplayLen : prev));
  }, [animate, totalDisplayLen]);

  useEffect(() => {
    if (!animate) return;
    if (visibleLen >= totalDisplayLen) return;

    const remaining = totalDisplayLen - visibleLen;
    // Lower timer cadence on mobile / streaming captions so live voice stays buttery smooth
    const lowChurn = Boolean(isMobile || isStreaming);
    const stepChars = lowChurn
      ? remaining > 160
        ? 6
        : remaining > 60
          ? 4
          : 2
      : remaining > 220
        ? 4
        : remaining > 90
          ? 2
          : 1;
    const nextChar = cleanText[Math.min(visibleLen, cleanText.length - 1)] || '';
    const punctuationPause =
      nextChar === '.' || nextChar === '!' || nextChar === '?'
        ? lowChurn
          ? 90
          : 95
        : nextChar === ',' || nextChar === '—' || nextChar === ':'
          ? lowChurn
            ? 56
            : 52
          : lowChurn
            ? 46
            : 22;

    const timer = setTimeout(() => {
      setVisibleLen((prev) => Math.min(targetLenRef.current, prev + stepChars));
      onTickRef.current?.();
    }, punctuationPause);

    return () => clearTimeout(timer);
  }, [animate, cleanText, totalDisplayLen, visibleLen, isMobile, isStreaming]);

  const shown = animate ? sliceProsePreservingLinks(cleanText, visibleLen) : cleanText;
  const showCaret = Boolean((animate && visibleLen < totalDisplayLen) || isStreaming);

  return (
    <span>
      <HighlightedProse text={shown} query={searchQuery} isFocusedTurn={isFocusedTurn} />
      {showCaret && (
        <span
          aria-hidden="true"
          style={{
            display: 'inline-block',
            width: 7,
            height: '0.95em',
            marginLeft: 4,
            verticalAlign: 'text-bottom',
            borderRadius: 2,
            background: 'var(--hig-tint)',
            boxShadow: '0 0 12px var(--hig-tint-border)',
            animation: 'spatialCaretBlink 0.85s ease-in-out infinite',
          }}
        />
      )}
    </span>
  );
}

const SpatialDayDivider = React.memo(function SpatialDayDivider({
  divider,
  isMobile,
  themeMode = 'light',
  registerDivider,
}: {
  divider: DayDividerDescriptor;
  isMobile: boolean;
  themeMode?: StudioThemeMode;
  registerDivider?: (key: string, el: HTMLDivElement | null, desc: DayDividerDescriptor) => void;
}) {
  const theme = getStudioTheme(themeMode);
  return (
    <div
      ref={(el) => registerDivider?.(divider.key, el, divider)}
      role="separator"
      aria-label={divider.label}
      data-day-divider="true"
      data-day-key={divider.key}
      style={{
        width: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        margin: isMobile ? '6px 0 4px' : '8px 0 6px',
        userSelect: 'none',
      }}
    >
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          padding: isMobile ? '3px 12px' : '4px 13px',
          borderRadius: 999,
          fontSize: isMobile ? 11.5 : 12,
          fontWeight: 560,
          letterSpacing: '0.01em',
          whiteSpace: 'nowrap',
          background: theme.tgDatePillBg,
          color: theme.tgDatePillText,
          backdropFilter: 'blur(8px)',
          WebkitBackdropFilter: 'blur(8px)',
        }}
      >
        <span>{divider.label}</span>
      </span>
    </div>
  );
});

interface SpatialTurnRowProps {
  msg: SpatialTurnMessage;
  turnKey: string;
  isMobile: boolean;
  themeMode?: StudioThemeMode;
  cleanAgentLabel: string;
  isLatestAgentMsg: boolean;
  isActiveSearchTurn: boolean;
  isSearchMatchTurn: boolean;
  isPulsingTurn: boolean;
  highlightQuery: string;
  registerNode: (turnKey: string, el: HTMLDivElement | null) => void;
  onTickScroll: () => void;
  isActiveArtStudioTurn?: boolean;
  onActivateArtStudioTurn?: (turnKey: string) => void;
  onNftArtworkSelectionChange?: (selection: NftArtworkSelection) => void;
  onA2UIAction?: (
    envelope: A2UIActionEnvelopeClient
  ) => Promise<A2UIActionDispatchResult | void> | void;
  renderTurnReceipts?: (
    receipts: any[],
    turnKey?: string,
    isSearchFocused?: boolean,
    turnCreatedAtMs?: number
  ) => React.ReactNode;
}

const SpatialTurnRow = React.memo(function SpatialTurnRow({
  msg,
  turnKey,
  isMobile,
  themeMode = 'light',
  cleanAgentLabel,
  isLatestAgentMsg,
  isActiveSearchTurn,
  isSearchMatchTurn,
  isPulsingTurn,
  highlightQuery,
  registerNode,
  onTickScroll,
  isActiveArtStudioTurn = false,
  onActivateArtStudioTurn,
  onNftArtworkSelectionChange,
  onA2UIAction,
  renderTurnReceipts,
}: SpatialTurnRowProps) {
  const [isHovered, setIsHovered] = useState(false);
  const [isTapped, setIsTapped] = useState(false);
  const [isCopied, setIsCopied] = useState(false);
  const [showTraceDetails, setShowTraceDetails] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const theme = getStudioTheme(themeMode);
  const isUser = msg.role === 'user';
  const copyPayload = (isUser ? msg.text : cleanSpatialProse(msg.text)).trim();
  const bubbleClock = formatTelegramBubbleClock(msg.createdAtMs, msg.timestamp);
  const fullTimeTooltip = formatTooltipFullDateTime(msg.createdAtMs, msg.timestamp);
  const isCopyVisible = isCopied || isHovered || isTapped || isActiveSearchTurn;

  const handleCopyMessage = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      if (!copyPayload) return;
      const markCopied = () => {
        setIsCopied(true);
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => setIsCopied(false), 1600);
      };
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        navigator.clipboard
          .writeText(copyPayload)
          .then(markCopied)
          .catch(() => {
            try {
              const ta = document.createElement('textarea');
              ta.value = copyPayload;
              ta.style.position = 'fixed';
              ta.style.opacity = '0';
              document.body.appendChild(ta);
              ta.select();
              document.execCommand('copy');
              document.body.removeChild(ta);
              markCopied();
            } catch {
              // ignore
            }
          });
      } else if (typeof document !== 'undefined') {
        try {
          const ta = document.createElement('textarea');
          ta.value = copyPayload;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
          markCopied();
        } catch {
          // ignore
        }
      }
    },
    [copyPayload]
  );

  const renderedReceipts =
    !isUser && Array.isArray(msg.receipts) && msg.receipts.length > 0 && renderTurnReceipts
      ? renderTurnReceipts(msg.receipts, turnKey, isActiveSearchTurn, msg.createdAtMs)
      : null;

  const turnCharts =
    !isUser && Array.isArray(msg.charts) && msg.charts.length > 0 ? msg.charts : null;

  const turnA2uiSurfaces = !isUser ? filterValidA2UISurfaces(msg.a2uiSurfaces) : [];
  const hasA2uiNftPicker = turnA2uiSurfaces.some((s) =>
    s.components.some((c) => c.component === 'iwallet:NftPicturePicker')
  );
  const turnArtStudio =
    !isUser &&
    !hasA2uiNftPicker &&
    msg.nftArtStudio &&
    msg.nftArtStudio.kind === 'nft_art_studio'
      ? msg.nftArtStudio
      : null;
  const hasNftGallery =
    !isUser &&
    Array.isArray(msg.receipts) &&
    msg.receipts.some(
      (r: any) =>
        (Array.isArray(r?.previewItems) && r.previewItems.length > 0) ||
        (Array.isArray(r?.previewImageUrls) && r.previewImageUrls.length > 0)
    );
  const hasNairaBankCard =
    !isUser &&
    Array.isArray(msg.receipts) &&
    msg.receipts.some(
      (r: any) =>
        (Array.isArray(r?.objects) &&
          r.objects.some((o: any) => /linq\s+(?:offramp\s+)?order\s+id/i.test(String(o?.label || '')))) ||
        (Array.isArray(r?.metrics) &&
          r.metrics.some((m: any) =>
            /virtual\s+account\s*\(nuban\)|nuban\s+account/i.test(String(m?.label || ''))
          ))
    );
  const hasWideWidget = Boolean(
    turnCharts || turnArtStudio || turnA2uiSurfaces.length > 0 || hasNftGallery || hasNairaBankCard
  );

  const handleTap = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (
      target?.closest(
        'a, button, input, textarea, canvas, [role="button"], [data-interactive-chart="true"]'
      )
    ) {
      return;
    }
    if (typeof window !== 'undefined') {
      const selectedText = window.getSelection?.()?.toString().trim();
      if (selectedText) return;
    }
    setIsTapped((prev) => !prev);
  };

  return (
    <div
      data-turn-key={turnKey}
      ref={(el) => registerNode(turnKey, el)}
      onPointerEnter={(e) => {
        if (e.pointerType !== 'touch') setIsHovered(true);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType !== 'touch') setIsHovered(false);
      }}
      onClick={handleTap}
      style={{
        alignSelf: isUser ? 'flex-end' : 'flex-start',
        maxWidth: hasWideWidget
          ? isMobile
            ? '100%'
            : '94%'
          : isMobile
            ? isUser
              ? '86%'
              : '90%'
            : isUser
              ? '72%'
              : '78%',
        width: hasWideWidget ? '100%' : undefined,
        display: 'flex',
        flexDirection: 'column',
        alignItems: isUser ? 'flex-end' : 'flex-start',
        textAlign: 'left',
        gap: 6,
        cursor: 'pointer',
        contain: 'layout style',
        padding: isActiveSearchTurn ? '6px 8px' : isSearchMatchTurn ? '4px 6px' : undefined,
        borderRadius: isActiveSearchTurn || isSearchMatchTurn ? 18 : undefined,
        background: isActiveSearchTurn
          ? theme.isDark
            ? 'var(--hig-tint-soft)'
            : 'var(--hig-tint-soft)'
          : isSearchMatchTurn
            ? theme.isDark
              ? 'var(--hig-tint-soft)'
              : 'var(--hig-tint-soft)'
            : undefined,
        border: isActiveSearchTurn
          ? `1px solid ${theme.accent}`
          : isSearchMatchTurn
            ? `1px solid var(--hig-tint-soft)`
            : undefined,
        transition: 'background 0.18s ease, border-color 0.18s ease',
        animation: isPulsingTurn
          ? 'spatialSearchFocusPulse 1.35s ease-out both'
          : msg.animateReveal
            ? 'spatialTurnSlideUp 0.34s cubic-bezier(0.22, 1, 0.36, 1) both'
            : undefined,
      }}
    >
      {/* Telegram Incoming / Outgoing Message Bubble */}
      <div
        style={{
          position: 'relative',
          minWidth: 72,
          maxWidth: '100%',
          fontSize: isMobile ? 14.5 : 14.5,
          fontWeight: 420,
          lineHeight: 1.46,
          letterSpacing: '-0.004em',
          color: isUser ? theme.tgOutgoingBubbleText : theme.agentText,
          background: isUser ? theme.tgOutgoingBubbleBg : theme.tgIncomingBubbleBg,
          border: `1px solid ${isUser ? theme.tgOutgoingBubbleBorder : theme.tgIncomingBubbleBorder}`,
          boxShadow: theme.tgIncomingBubbleShadow,
          borderRadius: isUser ? '16px 16px 4px 16px' : '16px 16px 16px 4px',
          padding: isMobile ? '7px 11px' : '7.5px 12px',
          wordBreak: 'break-word',
          overflowWrap: 'anywhere',
          whiteSpace: 'pre-line',
          userSelect: 'text',
          display: 'flex',
          flexDirection: 'column',
          gap: 2,
        }}
      >
        {!isUser && (
          <div
            style={{
              fontSize: 12,
              fontWeight: 650,
              letterSpacing: '-0.01em',
              color: theme.tgIncomingSender,
              lineHeight: 1.2,
              marginBottom: 1,
            }}
          >
            {cleanAgentLabel}
          </div>
        )}

        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'flex-end',
            justifyContent: 'space-between',
            columnGap: 10,
            rowGap: 2,
          }}
        >
          <div style={{ minWidth: 0 }}>
            {isUser ? (
              <HighlightedProse
                text={cleanSpatialProse(msg.text)}
                query={highlightQuery}
                isFocusedTurn={isActiveSearchTurn}
              />
            ) : (
              <ProgressiveSpelledText
                text={msg.text}
                animate={isLatestAgentMsg}
                isMobile={isMobile}
                searchQuery={highlightQuery}
                isFocusedTurn={isActiveSearchTurn}
                onTick={onTickScroll}
              />
            )}
          </div>

          {/* Inline Bottom-Right Timestamp + Hover Copy */}
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              gap: 4,
              marginLeft: 'auto',
              paddingTop: 2,
              flexShrink: 0,
              userSelect: 'none',
            }}
          >
            {copyPayload.length > 0 && isCopyVisible && (
              <button
                type="button"
                onClick={handleCopyMessage}
                aria-label={isCopied ? 'Copied message' : 'Copy message'}
                title={isCopied ? 'Copied' : 'Copy message'}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 3,
                  padding: '1px 4px',
                  borderRadius: 6,
                  border: 'none',
                  background: isCopied
                    ? theme.isDark
                      ? 'rgba(255, 255, 255, 0.12)'
                      : 'rgba(15, 23, 42, 0.06)'
                    : 'transparent',
                  color: isUser ? theme.tgOutgoingMeta : theme.tgIncomingMeta,
                  fontSize: 10.5,
                  fontWeight: 550,
                  cursor: 'pointer',
                  transition: 'opacity 0.14s ease, background-color 0.14s ease',
                }}
              >
                {isCopied ? (
                  <span>Copied</span>
                ) : (
                  <svg
                    width="11"
                    height="11"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                  </svg>
                )}
              </button>
            )}
            <span
              title={fullTimeTooltip}
              style={{
                fontSize: 11,
                fontVariantNumeric: 'tabular-nums',
                letterSpacing: '0.01em',
                color: isUser ? theme.tgOutgoingMeta : theme.tgIncomingMeta,
                lineHeight: 1.1,
              }}
            >
              {bubbleClock}
            </span>
          </div>
        </div>
      </div>

      {turnA2uiSurfaces.length > 0 && (
        <div
          className="iw-light-adapt"
          data-interactive-chart="true"
          style={{
            width: '100%',
            maxWidth: 780,
            marginTop: 8,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            cursor: 'default',
          }}
        >
          {turnA2uiSurfaces.map((surface) => (
            <A2UISurfaceRenderer
              key={surface.surfaceId}
              surface={surface}
              isMobile={isMobile}
              isActiveSurface={isActiveArtStudioTurn}
              onUserActivate={
                onActivateArtStudioTurn ? () => onActivateArtStudioTurn(turnKey) : undefined
              }
              onAction={(envelope) =>
                onA2UIAction
                  ? onA2UIAction(envelope)
                  : Promise.resolve({ ok: false, error: 'Action handler unavailable.' })
              }
              onNftArtworkSelectionChange={onNftArtworkSelectionChange}
            />
          ))}
        </div>
      )}

      {turnArtStudio && (
        <div
          className="iw-light-adapt"
          data-interactive-chart="true"
          style={{
            width: '100%',
            maxWidth: 780,
            marginTop: 8,
            cursor: 'default',
          }}
        >
          <NftArtStudioCard
            variant="inline"
            initialPayload={turnArtStudio}
            isMobile={isMobile}
            isActiveSessionCard={isActiveArtStudioTurn}
            onUserActivate={
              onActivateArtStudioTurn ? () => onActivateArtStudioTurn(turnKey) : undefined
            }
            onSelectionChange={onNftArtworkSelectionChange}
          />
        </div>
      )}

      {turnCharts && (
        <div
          data-interactive-chart="true"
          style={{
            width: '100%',
            maxWidth: 740,
            marginTop: 6,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            cursor: 'default',
          }}
        >
          {turnCharts.map((chartSpec, cIdx) => (
            <ChatChartRenderer
              key={chartSpec.chartId || `${turnKey}-chart-${cIdx}`}
              spec={chartSpec}
              isMobile={isMobile}
            />
          ))}
        </div>
      )}

      {renderedReceipts && (
        <div
          style={{
            width: '100%',
            maxWidth: 560,
            marginTop: 4,
          }}
        >
          {renderedReceipts}
        </div>
      )}

      {!isUser && msg.workerTrace && msg.workerTrace.stages.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 6, marginTop: 2 }}>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setShowTraceDetails((prev) => !prev);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 7,
              padding: '5px 12px',
              borderRadius: 999,
              background: theme.isDark ? '#18181f' : '#f8f9fb',
              border: `1px solid ${theme.isDark ? '#2a2a34' : '#e5e7eb'}`,
              fontSize: 11.5,
              fontWeight: 550,
              color: theme.textSecondary,
              cursor: 'pointer',
            }}
          >
            <span style={{ color: theme.isDark ? '#34d399' : '#059669', fontWeight: 700 }}>✓</span>
            <span style={{ color: theme.textPrimary, fontWeight: 600 }}>
              Done in {(msg.workerTrace.elapsedMs / 1000).toFixed(1)}s
            </span>
            <span style={{ opacity: 0.45 }}>·</span>
            <span>{showTraceDetails ? 'Hide Details' : 'Details'}</span>
          </button>

          {showTraceDetails && (
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                width: '100%',
                maxWidth: 460,
                padding: '9px 12px',
                borderRadius: 12,
                background: theme.isDark ? '#15161c' : '#f7f6f2',
                border: `1px solid ${theme.isDark ? '#262730' : '#e6e4dc'}`,
                display: 'flex',
                flexDirection: 'column',
                gap: 5,
              }}
            >
              {msg.workerTrace.stages.map((st, sIdx) => (
                <div
                  key={`${turnKey}-trace-${sIdx}`}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 7,
                    fontSize: 11.8,
                    color: st.status === 'error' ? '#e11d48' : theme.textSecondary,
                    lineHeight: 1.4,
                  }}
                >
                  <span
                    style={{
                      color:
                        st.status === 'error'
                          ? '#fb7185'
                          : theme.isDark
                            ? '#34d399'
                            : '#059669',
                      fontWeight: 700,
                      flexShrink: 0,
                    }}
                  >
                    {st.status === 'error' ? '✕' : '✓'}
                  </span>
                  <span>{st.label}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

    </div>
  );
});

const SpatialConversationStage = React.memo(
  React.forwardRef<SpatialConversationStageHandle, SpatialConversationStageProps>(
    function SpatialConversationStage(
      {
        aiState,
        isMobile,
        themeMode = 'light',
        hideEmptyPrompt = false,
        agentDisplayName,
        wakeSubdomainLabel,
        messages,
        liveTranscript,
        liveOutputText,
        voiceStatus,
        liveProgressRun = null,
        liveError,
        liveAvailable,
        isLiveActive,
        isStandbyWake = false,
        isLiveConnecting,
        isLiveMuted,
        hasOverlayCards,
        hasActiveBottomPill = false,
        searchQuery = '',
        matchedTurnKeys,
        activeJumpTurnKey = null,
        jumpNonce = 0,
        isSearchOpen = false,
        viewingHistoricalWindow = false,
        isLoadingMessages = false,
        onReturnToLatest,
        onCancelLiveTurn,
        activeArtStudioTurnKey = null,
        onActivateArtStudioTurn,
        onNftArtworkSelectionChange,
        onA2UIAction,
        renderTurnReceipts,
        renderActiveOverlayCards,
      },
      ref
    ) {
      const theme = getStudioTheme(themeMode);
      const scrollRef = useRef<HTMLDivElement | null>(null);
      const overlayAnchorRef = useRef<HTMLDivElement | null>(null);
      const turnNodesRef = useRef<Map<string, HTMLDivElement>>(new Map());
      const dayDividersRef = useRef<Map<string, DayDividerDescriptor>>(new Map());
      const stickySyncRafRef = useRef<number | null>(null);
      const activeScrollAnimRef = useRef<AdaptiveScrollHandle | null>(null);
      const lastImmediateJumpRef = useRef<{ turnKey: string; atMs: number } | null>(null);
      const userScrolledUpRef = useRef(false);
      const pendingScrollRafRef = useRef<number | null>(null);
      const prevMsgCountRef = useRef(0);
      const prevHasOverlayRef = useRef(false);
      const pulseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
      const [hoveredTurnKey, setHoveredTurnKey] = useState<string | null>(null);
      const [tappedTurnKey, setTappedTurnKey] = useState<string | null>(null);
      const [pulsingTurnKey, setPulsingTurnKey] = useState<string | null>(null);
      const [showScrollToBottom, setShowScrollToBottom] = useState(false);
      const [stickyDivider, setStickyDivider] = useState<DayDividerDescriptor | null>(null);
      const [isScrollOverlayVisible, setIsScrollOverlayVisible] = useState(false);
      const [isLatestBtnHovered, setIsLatestBtnHovered] = useState(false);
      const [showLiveWorkerDetails, setShowLiveWorkerDetails] = useState(false);
      const scrollSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
      const lastScrollTopRef = useRef<number | null>(null);

      useEffect(() => {
        return () => {
          if (scrollSettleTimerRef.current) clearTimeout(scrollSettleTimerRef.current);
        };
      }, []);
      // Track client local "now" and roll over automatically at local midnight
      // (and on wake/tab focus) so "Today" / "Yesterday" dividers stay accurate.
      const [nowMs, setNowMs] = useState<number | null>(null);

      useEffect(() => {
        let midnightTimer: ReturnType<typeof setTimeout> | null = null;
        const syncNowAndSchedule = () => {
          const current = Date.now();
          setNowMs(current);
          if (midnightTimer) clearTimeout(midnightTimer);
          midnightTimer = setTimeout(syncNowAndSchedule, msUntilNextLocalMidnight(current));
        };
        syncNowAndSchedule();
        const handleVisibilityChange = () => {
          if (document.visibilityState === 'visible') {
            syncNowAndSchedule();
          }
        };
        document.addEventListener('visibilitychange', handleVisibilityChange);
        return () => {
          if (midnightTimer) clearTimeout(midnightTimer);
          document.removeEventListener('visibilitychange', handleVisibilityChange);
        };
      }, []);

      // Progressive chat history windowing: mount latest 60 turns initially on mobile (120 desktop)
      // and transparently expand upward as the user scrolls or jumps to an older search match.
      const [visibleCount, setVisibleCount] = useState<number>(() => (isMobile ? 60 : 120));
      const prependAnchorRef = useRef<{ prevScrollHeight: number; prevScrollTop: number } | null>(
        null
      );
      const visibleStartIndex = Math.max(0, messages.length - visibleCount);
      const visibleMessages =
        visibleStartIndex > 0 ? messages.slice(visibleStartIndex) : messages;

      const ensureTurnMountedInWindow = useCallback(
        (turnKey: string): boolean => {
          if (visibleStartIndex <= 0) return false;
          const idx = messages.findIndex((m, i) => (m.id || `${m.role}-${i}`) === turnKey);
          if (idx >= 0 && idx < visibleStartIndex) {
            const neededCount = messages.length - Math.max(0, idx - 12);
            setVisibleCount((prev) => Math.max(prev, neededCount));
            return true;
          }
          return false;
        },
        [messages, visibleStartIndex]
      );

      // Preserve exact scroll offset when prepending older turns while scrolling upward
      useLayoutEffect(() => {
        const anchor = prependAnchorRef.current;
        if (!anchor) return;
        prependAnchorRef.current = null;
        const el = scrollRef.current;
        if (!el) return;
        const delta = el.scrollHeight - anchor.prevScrollHeight;
        if (delta > 0) {
          el.scrollTop = anchor.prevScrollTop + delta;
        }
      }, [visibleStartIndex]);

      const registerTurnNode = useCallback((turnKey: string, el: HTMLDivElement | null) => {
        if (el) {
          turnNodesRef.current.set(turnKey, el);
        } else {
          turnNodesRef.current.delete(turnKey);
        }
      }, []);

      const registerDayDivider = useCallback(
        (key: string, el: HTMLDivElement | null, desc: DayDividerDescriptor) => {
          if (el) {
            dayDividersRef.current.set(key, desc);
          } else {
            dayDividersRef.current.delete(key);
          }
        },
        []
      );

      const syncStickyDivider = useCallback(() => {
        const container = scrollRef.current;
        if (!container) {
          setStickyDivider((prev) => (prev === null ? prev : null));
          return;
        }
        const containerRect = container.getBoundingClientRect();
        // Desktop top mask fades the top 42px; hand off to floating pill once inline divider enters fade zone
        const threshold = containerRect.top + (isMobile ? 10 : 30);
        const nodes = container.querySelectorAll<HTMLDivElement>('[data-day-divider="true"]');
        let activeDesc: DayDividerDescriptor | null = null;
        for (let i = 0; i < nodes.length; i++) {
          const el = nodes[i]!;
          const top = el.getBoundingClientRect().top;
          if (top < threshold) {
            const key = el.dataset.dayKey || '';
            const desc = key ? dayDividersRef.current.get(key) || null : null;
            if (desc) activeDesc = desc;
          } else {
            break;
          }
        }
        setStickyDivider((prev) => {
          if (prev === null && activeDesc === null) return prev;
          if (prev && activeDesc && prev.key === activeDesc.key && prev.label === activeDesc.label) {
            return prev;
          }
          return activeDesc;
        });
      }, [isMobile]);

      const scheduleStickyDividerSync = useCallback(() => {
        if (stickySyncRafRef.current !== null) return;
        stickySyncRafRef.current = requestAnimationFrame(() => {
          stickySyncRafRef.current = null;
          syncStickyDivider();
        });
      }, [syncStickyDivider]);

      const executeJumpToTurn = useCallback((turnKey: string): boolean => {
        const container = scrollRef.current;
        const targetEl = turnNodesRef.current.get(turnKey);
        if (!container || !targetEl) return false;

        userScrolledUpRef.current = true;
        const containerRect = container.getBoundingClientRect();
        const targetRect = targetEl.getBoundingClientRect();
        const centeredTop = computeCenteredScrollTop({
          containerScrollTop: container.scrollTop,
          containerTop: containerRect.top,
          containerHeight: container.clientHeight,
          containerScrollHeight: container.scrollHeight,
          targetTop: targetRect.top,
          targetHeight: targetRect.height,
        });

        activeScrollAnimRef.current = scrollContainerToTop(container, centeredTop, {
          previousHandle: activeScrollAnimRef.current,
          maxDurationMs: 160,
        });

        const distFromBottom = container.scrollHeight - centeredTop - container.clientHeight;
        setShowScrollToBottom(distFromBottom > 180);

        setPulsingTurnKey(turnKey);
        if (pulseTimerRef.current) clearTimeout(pulseTimerRef.current);
        pulseTimerRef.current = setTimeout(() => {
          setPulsingTurnKey((cur) => (cur === turnKey ? null : cur));
        }, 1450);

        return true;
      }, []);

      useImperativeHandle(
        ref,
        () => ({
          jumpToTurn: (turnKey: string) => {
            if (ensureTurnMountedInWindow(turnKey)) {
              // Target sits above current progressive window; expanding visibleCount will mount & jump on next commit
              return false;
            }
            const ok = executeJumpToTurn(turnKey);
            if (ok) {
              lastImmediateJumpRef.current = { turnKey, atMs: Date.now() };
            }
            return ok;
          },
        }),
        [ensureTurnMountedInWindow, executeJumpToTurn]
      );

  const handleTurnTapToggle = (turnKey: string, e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (
      target?.closest(
        'a, button, input, textarea, canvas, [role="button"], [data-interactive-chart="true"]'
      )
    ) {
      return;
    }
    if (typeof window !== 'undefined') {
      const selectedText = window.getSelection?.()?.toString().trim();
      if (selectedText) return;
    }
    setTappedTurnKey((prev) => (prev === turnKey ? null : turnKey));
  };

  const hasConversationContent =
    messages.length > 0 ||
    Boolean(liveTranscript.trim()) ||
    Boolean(liveOutputText.trim()) ||
    Boolean(liveProgressRun && liveProgressRun.steps.length > 0) ||
    hasOverlayCards;

  const isStageActive =
    hasConversationContent ||
    Boolean(isLoadingMessages) ||
    aiState !== 'idle' ||
    isLiveActive ||
    isStandbyWake;

  const scheduleInstantScrollToBottom = useCallback(() => {
    if (userScrolledUpRef.current || pendingScrollRafRef.current !== null) return;
    pendingScrollRafRef.current = requestAnimationFrame(() => {
      pendingScrollRafRef.current = null;
      const el = scrollRef.current;
      if (!el || userScrolledUpRef.current) return;
      const target = el.scrollHeight - el.clientHeight;
      if (target > 0) {
        el.scrollTop = target;
      }
    });
  }, []);

  useEffect(() => {
    return () => {
      activeScrollAnimRef.current?.cancel();
      if (pendingScrollRafRef.current !== null) {
        cancelAnimationFrame(pendingScrollRafRef.current);
        pendingScrollRafRef.current = null;
      }
      if (stickySyncRafRef.current !== null) {
        cancelAnimationFrame(stickySyncRafRef.current);
        stickySyncRafRef.current = null;
      }
      if (pulseTimerRef.current) {
        clearTimeout(pulseTimerRef.current);
        pulseTimerRef.current = null;
      }
    };
  }, []);

  // Smart auto-scroll: never yank the viewport back to the bottom while searching,
  // inspecting a historical DAG window, or reading scrolled-up turns.
  useEffect(() => {
    const prevCount = prevMsgCountRef.current;
    const prevOverlay = prevHasOverlayRef.current;
    prevMsgCountRef.current = messages.length;
    prevHasOverlayRef.current = hasOverlayCards;

    if (isSearchOpen || viewingHistoricalWindow) return;

    const appendedNewMsg = messages.length > prevCount;
    const latestIsUser = appendedNewMsg && messages[messages.length - 1]?.role === 'user';
    const overlayJustAppeared = hasOverlayCards && !prevOverlay;
    const initialHydration = prevCount === 0 && messages.length > 0;

    if (!initialHydration && !latestIsUser && !overlayJustAppeared && userScrolledUpRef.current) {
      return;
    }

    if (latestIsUser || initialHydration || overlayJustAppeared) {
      userScrolledUpRef.current = false;
      setShowScrollToBottom(false);
    }

    const raf = requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (!el) return;
      const overlayEl = overlayAnchorRef.current;
      const topBuffer = isMobile ? 12 : 28;
      if (hasOverlayCards && overlayEl && overlayEl.offsetHeight > el.clientHeight - topBuffer) {
        const targetTop =
          el.scrollTop +
          (overlayEl.getBoundingClientRect().top - el.getBoundingClientRect().top) -
          topBuffer;
        el.scrollTo({
          top: Math.max(0, targetTop),
          behavior: 'smooth',
        });
        return;
      }
      el.scrollTo({ top: el.scrollHeight, behavior: initialHydration ? 'auto' : 'smooth' });
      scheduleStickyDividerSync();
    });
    return () => cancelAnimationFrame(raf);
  }, [
    messages.length,
    hasOverlayCards,
    isMobile,
    isSearchOpen,
    viewingHistoricalWindow,
    messages,
    scheduleStickyDividerSync,
  ]);

  // Fallback jump-to-turn when a target mounts asynchronously (e.g. expanded progressive window or archive DAG window)
  useEffect(() => {
    if (!activeJumpTurnKey || jumpNonce <= 0) return;

    const recent = lastImmediateJumpRef.current;
    if (recent && recent.turnKey === activeJumpTurnKey && Date.now() - recent.atMs < 240) {
      return;
    }

    if (ensureTurnMountedInWindow(activeJumpTurnKey)) {
      return;
    }

    if (executeJumpToTurn(activeJumpTurnKey)) return;
    const raf = requestAnimationFrame(() => {
      executeJumpToTurn(activeJumpTurnKey);
    });

    return () => cancelAnimationFrame(raf);
  }, [activeJumpTurnKey, jumpNonce, messages.length, visibleStartIndex, ensureTurnMountedInWindow, executeJumpToTurn]);

  useEffect(() => {
    if (isSearchOpen || viewingHistoricalWindow) return;
    scheduleInstantScrollToBottom();
  }, [liveTranscript, liveOutputText, scheduleInstantScrollToBottom, isSearchOpen, viewingHistoricalWindow]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    scheduleStickyDividerSync();
    const curTop = el.scrollTop;
    if (lastScrollTopRef.current !== null && Math.abs(curTop - lastScrollTopRef.current) >= 1) {
      setIsScrollOverlayVisible(true);
      if (scrollSettleTimerRef.current) clearTimeout(scrollSettleTimerRef.current);
      scrollSettleTimerRef.current = setTimeout(() => {
        setIsScrollOverlayVisible(false);
      }, 1150);
    }
    lastScrollTopRef.current = curTop;

    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    userScrolledUpRef.current = distFromBottom > 95;
    const shouldShowBtn = distFromBottom > 180;
    setShowScrollToBottom((prev) => (prev === shouldShowBtn ? prev : shouldShowBtn));

    // Automatically prepend earlier turns when approaching the top of the mounted window
    if (visibleStartIndex > 0 && el.scrollTop < 260 && !prependAnchorRef.current) {
      prependAnchorRef.current = {
        prevScrollHeight: el.scrollHeight,
        prevScrollTop: el.scrollTop,
      };
      setVisibleCount((prev) => Math.min(messages.length, prev + 60));
    }
  };

  useEffect(() => {
    if (!isStageActive) {
      setStickyDivider(null);
      return;
    }
    scheduleStickyDividerSync();
    const timer = setTimeout(scheduleStickyDividerSync, 220);
    window.addEventListener('resize', scheduleStickyDividerSync);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('resize', scheduleStickyDividerSync);
    };
  }, [
    isStageActive,
    messages.length,
    visibleStartIndex,
    nowMs,
    isMobile,
    scheduleStickyDividerSync,
  ]);

  const handleJumpToLatest = useCallback(() => {
    userScrolledUpRef.current = false;
    setShowScrollToBottom(false);
    if (viewingHistoricalWindow && onReturnToLatest) {
      onReturnToLatest();
      requestAnimationFrame(() => {
        const el = scrollRef.current;
        if (el) {
          activeScrollAnimRef.current = scrollContainerToTop(el, el.scrollHeight, {
            previousHandle: activeScrollAnimRef.current,
            forceInstant: true,
          });
        }
      });
      return;
    }
    const el = scrollRef.current;
    if (el) {
      activeScrollAnimRef.current = scrollContainerToTop(el, el.scrollHeight, {
        previousHandle: activeScrollAnimRef.current,
        maxDurationMs: 160,
      });
    }
  }, [viewingHistoricalWindow, onReturnToLatest]);

  const cleanAgentLabel = (agentDisplayName || 'iWallet AI').replace(/^@+/, '').toUpperCase();
  const effectiveNowMs = nowMs ?? Date.now();
  const todayDivider = nowMs !== null ? formatDayDivider(nowMs, null, nowMs) : null;
  const liveClockLabel = nowMs !== null ? formatTurnClockTime() : '';

  const showLiveUserTurn = Boolean(liveTranscript.trim());

  const lastVisibleMessage = visibleMessages[visibleMessages.length - 1];
  const suppressDuplicateToolEchoStream = Boolean(
    lastVisibleMessage &&
      lastVisibleMessage.role === 'agent' &&
      lastVisibleMessage.fromLiveTool
  );
  const showStreamingAgentTurn = Boolean(
    liveOutputText.trim() && !suppressDuplicateToolEchoStream
  );
  const hasActiveProgress = Boolean(liveProgressRun && liveProgressRun.steps.length > 0);
  // NEVER suppress active thinking/worker telemetry when a spoken preamble exists
  const showThinkingTurn = aiState === 'thinking' || hasActiveProgress;
  const hasLiveTurn = showLiveUserTurn || showThinkingTurn || showStreamingAgentTurn;

  useEffect(() => {
    if (!showThinkingTurn) {
      setShowLiveWorkerDetails(false);
    }
  }, [showThinkingTurn]);
  const lastPersistedDividerKey =
    visibleMessages.length > 0 && nowMs !== null
      ? formatDayDivider(
          visibleMessages[visibleMessages.length - 1]?.createdAtMs,
          visibleMessages[visibleMessages.length - 1]?.timestamp,
          effectiveNowMs
        ).key
      : null;

  return (
    <div
      style={{
        position: 'relative',
        flex: 1,
        width: '100%',
        height: '100%',
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      <style>{`
        @keyframes spatialTurnSlideUp {
          0% {
            opacity: 0;
            transform: translate3d(0, 26px, 0);
          }
          100% {
            opacity: 1;
            transform: translate3d(0, 0, 0);
          }
        }
        @keyframes spatialCaretBlink {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.22; }
        }
        @keyframes spatialPulseDot {
          0%, 100% { transform: scale(1); opacity: 0.95; }
          50% { transform: scale(1.32); opacity: 0.48; }
        }
        @keyframes spatialSearchFocusPulse {
          0% {
            box-shadow: 0 0 0 0 var(--hig-tint-border), 0 0 24px var(--hig-tint-soft);
          }
          55% {
            box-shadow: 0 0 0 6px var(--hig-tint-soft), 0 0 28px var(--hig-tint-soft);
          }
          100% {
            box-shadow: 0 0 0 0 var(--hig-tint-soft), 0 0 14px var(--hig-tint-soft);
          }
        }
        .spatial-scroll-stream::-webkit-scrollbar {
          width: 4px;
        }
        .spatial-scroll-stream::-webkit-scrollbar-track {
          background: transparent;
        }
        .spatial-scroll-stream::-webkit-scrollbar-thumb {
          background: ${theme.scrollThumb};
          border-radius: 999px;
        }
      `}</style>

      {/* Subtle Empty-Stage Prompt (hidden when parent renders centered Kimi hero) */}
      {!isStageActive && !hideEmptyPrompt && (
        <div
          style={{
            position: 'absolute',
            top: '46%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            textAlign: 'center',
            width: '100%',
            maxWidth: 440,
            padding: '0 16px',
            boxSizing: 'border-box',
            pointerEvents: 'none',
            zIndex: 10,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 10,
          }}
        >
          {todayDivider && (
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '4px 12px',
                borderRadius: 999,
                background: 'rgba(255, 255, 255, 0.07)',
                border: '1px solid rgba(255, 255, 255, 0.2)',
                color: '#f5f5f5',
                fontSize: 10.5,
                fontFamily: 'monospace',
                letterSpacing: '0.09em',
                textTransform: 'uppercase',
              }}
            >
              <span
                aria-hidden="true"
                style={{
                  width: 5,
                  height: 5,
                  borderRadius: '50%',
                  background: '#ffffff',
                  boxShadow: '0 0 8px rgba(255, 255, 255, 0.7)',
                }}
              />
              <span>{todayDivider.label}</span>
            </span>
          )}
          <div
            style={{
              fontSize: 13,
              letterSpacing: '0.02em',
              color: liveError ? '#fda4af' : 'rgba(255, 247, 237, 0.56)',
              lineHeight: 1.5,
            }}
          >
            {liveError
              ? liveError
              : liveAvailable === false
                ? 'Voice mode is temporarily unavailable — type below anytime'
                : "Tap the mic or type below whenever you're ready"}
          </div>
        </div>
      )}

      {/* Floating Sticky Date Pill (desktop only — on mobile inline day dividers stay clean and never overlap cards) */}
      {isStageActive && !isMobile && stickyDivider && (
        <div
          aria-live="polite"
          aria-hidden={!isScrollOverlayVisible}
          data-sticky-day-pill="true"
          data-day-key={stickyDivider.key}
          style={{
            position: 'absolute',
            top: isMobile ? 70 : 72,
            left: '50%',
            transform: isScrollOverlayVisible
              ? 'translateX(-50%) translateY(0)'
              : 'translateX(-50%) translateY(-6px)',
            opacity: isScrollOverlayVisible ? 1 : 0,
            transition: 'opacity 0.24s ease, transform 0.24s ease',
            zIndex: 14,
            pointerEvents: 'none',
            userSelect: 'none',
          }}
        >
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: isMobile ? '3.5px 12px' : '4px 14px',
              borderRadius: 999,
              fontSize: isMobile ? 11.5 : 12,
              fontWeight: 560,
              letterSpacing: '0.01em',
              whiteSpace: 'nowrap',
              background: theme.tgDatePillBg,
              color: theme.tgDatePillText,
              backdropFilter: 'blur(10px)',
              WebkitBackdropFilter: 'blur(10px)',
              boxShadow: '0 2px 10px rgba(0, 0, 0, 0.14)',
            }}
          >
            <span>{stickyDivider.label}</span>
          </span>
        </div>
      )}

      {/* =========================================================================
          STAGGERED SPATIAL CONVERSATION STREAM (Right = User, Left = AI)
          Full-height uncluttered canvas — hardware-accelerated scroll on mobile
         ========================================================================= */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="spatial-scroll-stream"
        style={{
          flex: 1,
          width: '100%',
          minHeight: 0,
          overflowY: isStageActive ? 'auto' : 'hidden',
          overflowX: 'hidden',
          WebkitOverflowScrolling: 'touch',
          overscrollBehaviorY: 'contain',
          display: 'flex',
          flexDirection: 'column',
          padding: isMobile
            ? `20px 10px ${hasActiveBottomPill ? 176 : 144}px`
            : `78px 20px ${hasActiveBottomPill ? 152 : 112}px`,
          boxSizing: 'border-box',
          scrollPaddingTop: isMobile ? 76 : 82,
          opacity: isStageActive ? 1 : 0,
          pointerEvents: isStageActive ? 'auto' : 'none',
          transition: 'opacity 0.25s ease',
        }}
      >
        <div
          style={{
            marginTop: 'auto',
            marginLeft: 'auto',
            marginRight: 'auto',
            width: '100%',
            maxWidth: 740,
            display: 'flex',
            flexDirection: 'column',
            gap: isMobile ? 7 : 8,
          }}
        >
          {visibleStartIndex > 0 && (
            <div style={{ display: 'flex', justifyContent: 'center', padding: '4px 0' }}>
              <button
                type="button"
                onClick={() => {
                  const el = scrollRef.current;
                  if (el) {
                    prependAnchorRef.current = {
                      prevScrollHeight: el.scrollHeight,
                      prevScrollTop: el.scrollTop,
                    };
                  }
                  setVisibleCount((prev) => Math.min(messages.length, prev + 80));
                }}
                style={{
                  padding: '5px 12px',
                  borderRadius: 999,
                  background: theme.dividerPillBg,
                  border: `1px solid ${theme.dividerPillBorder}`,
                  color: theme.textSecondary,
                  fontSize: 11.5,
                  cursor: 'pointer',
                }}
              >
                ↑ Load earlier messages ({visibleStartIndex} older)
              </button>
            </div>
          )}

          {isLoadingMessages && visibleMessages.length === 0 && (
            <div
              role="status"
              aria-label="Loading conversation messages"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: isMobile ? 14 : 16,
                padding: isMobile ? '10px 4px' : '14px 4px',
                width: '100%',
              }}
            >
              {/* Floating Date Pill Shimmer */}
              <div style={{ alignSelf: 'center', marginBottom: 4 }}>
                <div className="iw-shimmer" style={{ width: 106, height: 22, borderRadius: 999 }} />
              </div>

              {/* Outgoing Right Bubble Shimmer */}
              <div
                style={{
                  alignSelf: 'flex-end',
                  width: isMobile ? '72%' : '54%',
                  maxWidth: 320,
                  padding: '12px 14px',
                  borderRadius: '18px 18px 4px 18px',
                  background: theme.tgOutgoingBubbleBg,
                  border: `1px solid ${theme.tgOutgoingBubbleBorder}`,
                  boxShadow: theme.tgIncomingBubbleShadow,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div className="iw-shimmer" style={{ width: '92%', height: 12, borderRadius: 6 }} />
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                  <div className="iw-shimmer" style={{ width: '54%', height: 12, borderRadius: 6 }} />
                  <div className="iw-shimmer" style={{ width: 30, height: 9, borderRadius: 4 }} />
                </div>
              </div>

              {/* Incoming Left Liquid-Glass Bubble Shimmer */}
              <div
                style={{
                  alignSelf: 'flex-start',
                  width: isMobile ? '90%' : '76%',
                  maxWidth: 480,
                  padding: '14px 16px',
                  borderRadius: '18px 18px 18px 4px',
                  background: theme.tgIncomingBubbleBg,
                  border: `1px solid ${theme.tgIncomingBubbleBorder}`,
                  boxShadow: theme.tgIncomingBubbleShadow,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div className="iw-shimmer" style={{ width: '96%', height: 12.5, borderRadius: 6 }} />
                <div className="iw-shimmer" style={{ width: '86%', height: 12.5, borderRadius: 6 }} />
                <div className="iw-shimmer" style={{ width: '72%', height: 12.5, borderRadius: 6 }} />
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 2 }}>
                  <div className="iw-shimmer" style={{ width: '40%', height: 11, borderRadius: 6 }} />
                  <div className="iw-shimmer" style={{ width: 32, height: 9, borderRadius: 4 }} />
                </div>
              </div>

              {/* Second Outgoing Right Bubble Shimmer */}
              <div
                style={{
                  alignSelf: 'flex-end',
                  width: isMobile ? '58%' : '42%',
                  maxWidth: 250,
                  padding: '11px 14px',
                  borderRadius: '18px 18px 4px 18px',
                  background: theme.tgOutgoingBubbleBg,
                  border: `1px solid ${theme.tgOutgoingBubbleBorder}`,
                  boxShadow: theme.tgIncomingBubbleShadow,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <div className="iw-shimmer" style={{ width: '74%', height: 12, borderRadius: 6 }} />
                <div className="iw-shimmer" style={{ width: 28, height: 9, borderRadius: 4 }} />
              </div>

              {/* Second Incoming Left Liquid-Glass Bubble Shimmer */}
              <div
                style={{
                  alignSelf: 'flex-start',
                  width: isMobile ? '84%' : '66%',
                  maxWidth: 420,
                  padding: '14px 16px',
                  borderRadius: '18px 18px 18px 4px',
                  background: theme.tgIncomingBubbleBg,
                  border: `1px solid ${theme.tgIncomingBubbleBorder}`,
                  boxShadow: theme.tgIncomingBubbleShadow,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 9,
                }}
              >
                <div className="iw-shimmer" style={{ width: '90%', height: 12.5, borderRadius: 6 }} />
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                  <div className="iw-shimmer" style={{ width: '62%', height: 12, borderRadius: 6 }} />
                  <div className="iw-shimmer" style={{ width: 30, height: 9, borderRadius: 4 }} />
                </div>
              </div>
            </div>
          )}

          {(() => {
            let previousDividerKey: string | null = null;
            return visibleMessages.map((msg, localIdx) => {
              const idx = visibleStartIndex + localIdx;
              const turnKey = msg.id || `${msg.role}-${idx}`;
              const isActiveSearchTurn = Boolean(activeJumpTurnKey && activeJumpTurnKey === turnKey);
              const isSearchMatchTurn = Boolean(matchedTurnKeys && matchedTurnKeys.has(turnKey));
              const isLatestAgentMsg =
                msg.role !== 'user' &&
                idx === messages.length - 1 &&
                !showStreamingAgentTurn &&
                Boolean(msg.animateReveal);

              const divider =
                nowMs !== null
                  ? formatDayDivider(msg.createdAtMs, msg.timestamp, effectiveNowMs)
                  : null;
              const showDivider = Boolean(divider && divider.key !== previousDividerKey);
              if (divider) previousDividerKey = divider.key;

              return (
                <React.Fragment key={turnKey}>
                  {showDivider && divider && (
                    <SpatialDayDivider
                      divider={divider}
                      isMobile={isMobile}
                      themeMode={themeMode}
                      registerDivider={registerDayDivider}
                    />
                  )}
                  <SpatialTurnRow
                    msg={msg}
                    turnKey={turnKey}
                    isMobile={isMobile}
                    themeMode={themeMode}
                    cleanAgentLabel={cleanAgentLabel}
                    isLatestAgentMsg={isLatestAgentMsg}
                    isActiveSearchTurn={isActiveSearchTurn}
                    isSearchMatchTurn={isSearchMatchTurn}
                    isPulsingTurn={pulsingTurnKey === turnKey}
                    highlightQuery={isSearchMatchTurn || isActiveSearchTurn ? searchQuery : ''}
                    registerNode={registerTurnNode}
                    onTickScroll={scheduleInstantScrollToBottom}
                    isActiveArtStudioTurn={Boolean(
                      activeArtStudioTurnKey && activeArtStudioTurnKey === turnKey
                    )}
                    onActivateArtStudioTurn={onActivateArtStudioTurn}
                    onNftArtworkSelectionChange={onNftArtworkSelectionChange}
                    onA2UIAction={onA2UIAction}
                    renderTurnReceipts={renderTurnReceipts}
                  />
                </React.Fragment>
              );
            });
          })()}

          {hasLiveTurn && todayDivider && lastPersistedDividerKey !== todayDivider.key && (
            <SpatialDayDivider
              divider={todayDivider}
              isMobile={isMobile}
              themeMode={themeMode}
              registerDivider={registerDayDivider}
            />
          )}

          {/* LIVE USER SPOKEN WORDS ON THE RIGHT END (Shown only once actual words are spoken) */}
          {showLiveUserTurn && (() => {
            const liveUserKey = '__live_user__';
            const isTimestampVisible =
              hoveredTurnKey === liveUserKey || tappedTurnKey === liveUserKey;
            return (
              <div
                onPointerEnter={(e) => {
                  if (e.pointerType !== 'touch') setHoveredTurnKey(liveUserKey);
                }}
                onPointerLeave={(e) => {
                  if (e.pointerType !== 'touch') {
                    setHoveredTurnKey((prev) => (prev === liveUserKey ? null : prev));
                  }
                }}
                onClick={(e) => handleTurnTapToggle(liveUserKey, e)}
                style={{
                  alignSelf: 'flex-end',
                  maxWidth: isMobile ? '88%' : '52%',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-end',
                  textAlign: 'right',
                  gap: 6,
                  cursor: 'pointer',
                  animation: 'spatialTurnSlideUp 0.48s cubic-bezier(0.22, 1, 0.36, 1) both',
                }}
              >
                <div
                  style={{
                    fontSize: isMobile ? 14.5 : 15,
                    fontWeight: 420,
                    lineHeight: 1.5,
                    letterSpacing: '-0.005em',
                    color: theme.tgOutgoingBubbleText,
                    background: theme.tgOutgoingBubbleBg,
                    border: `1px solid ${theme.tgOutgoingBubbleBorder}`,
                    boxShadow: theme.tgIncomingBubbleShadow,
                    borderRadius: '16px 16px 4px 16px',
                    padding: '9px 13px',
                    wordBreak: 'break-word',
                    overflowWrap: 'anywhere',
                  }}
                >
                  {cleanSpatialProse(liveTranscript)}
                </div>

                {liveClockLabel && (
                  <div
                    aria-hidden={!isTimestampVisible}
                    style={{
                      fontSize: 10,
                      fontFamily: 'monospace',
                      letterSpacing: '0.08em',
                      color: 'rgba(255, 247, 237, 0.72)',
                      textTransform: 'uppercase',
                      opacity: isTimestampVisible ? 1 : 0,
                      maxHeight: isTimestampVisible ? 22 : 0,
                      marginTop: isTimestampVisible ? 1 : -4,
                      transform: isTimestampVisible ? 'translateY(0)' : 'translateY(-3px)',
                      overflow: 'hidden',
                      lineHeight: 1.35,
                      transition:
                        'opacity 0.18s ease, max-height 0.18s ease, margin-top 0.18s ease, transform 0.18s ease',
                      pointerEvents: 'none',
                      userSelect: 'none',
                    }}
                  >
                    {liveClockLabel}
                  </div>
                )}
              </div>
            );
          })()}

          {/* LIVE WORKER PROGRESS PILL (Matches MultiStepIntentScene calm inline pill + optional Details) */}
          {showThinkingTurn && (() => {
            const thinkingKey = '__live_thinking__';
            const isTimestampVisible =
              hoveredTurnKey === thinkingKey || tappedTurnKey === thinkingKey;
            const steps = liveProgressRun?.steps || [];
            const activeStep =
              [...steps].reverse().find((s) => s.status === 'running') ||
              steps[steps.length - 1] ||
              null;
            const rawStepLabel = activeStep?.label || voiceStatus || 'Working on your request…';
            const cleanStepLabel = rawStepLabel
              .replace(/\bMCP\b/gi, '')
              .replace(/\s{2,}/g, ' ')
              .trim();
            const isCancellable = Boolean(
              onCancelLiveTurn && steps.some((s) => s.cancellable && s.status === 'running')
            );
            return (
              <div
                onPointerEnter={(e) => {
                  if (e.pointerType !== 'touch') setHoveredTurnKey(thinkingKey);
                }}
                onPointerLeave={(e) => {
                  if (e.pointerType !== 'touch') {
                    setHoveredTurnKey((prev) => (prev === thinkingKey ? null : prev));
                  }
                }}
                onClick={(e) => handleTurnTapToggle(thinkingKey, e)}
                style={{
                  alignSelf: 'flex-start',
                  maxWidth: isMobile ? '94%' : 560,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-start',
                  textAlign: 'left',
                  gap: 6,
                  animation: 'spatialTurnSlideUp 0.3s cubic-bezier(0.22, 1, 0.36, 1) both',
                }}
              >
                {/* Calm Single-Row Inline Worker Status Pill */}
                <div
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 9,
                    padding: isMobile ? '8px 13px' : '8px 15px',
                    borderRadius: 999,
                    background: theme.isDark ? '#181920' : '#f5f6f8',
                    border: `1px solid ${theme.isDark ? 'rgba(255, 255, 255, 0.12)' : '#e5e7eb'}`,
                    boxShadow: theme.isDark
                      ? '0 6px 20px rgba(0, 0, 0, 0.32)'
                      : '0 4px 14px rgba(15, 23, 42, 0.04)',
                  }}
                >
                  <span
                    aria-hidden="true"
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: 2,
                      background: 'var(--hig-tint)',
                      boxShadow: '0 0 8px var(--hig-tint-border)',
                      animation: 'spatialPulseDot 1.05s ease-in-out infinite',
                      flexShrink: 0,
                    }}
                  />
                  <span
                    style={{
                      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                      fontSize: isMobile ? 12.5 : 13,
                      fontWeight: 500,
                      color: theme.isDark ? '#e4e4e7' : '#374151',
                      lineHeight: 1.35,
                    }}
                  >
                    {cleanStepLabel}
                  </span>
                  {liveProgressRun?.startedAtMs && (
                    <span
                      style={{
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                        fontSize: 11,
                        fontVariantNumeric: 'tabular-nums',
                        color: theme.textMuted,
                      }}
                    >
                      <LiveElapsedClock startedAtMs={liveProgressRun.startedAtMs} />
                    </span>
                  )}
                  {steps.length > 1 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setShowLiveWorkerDetails((prev) => !prev);
                      }}
                      style={{
                        padding: '1px 7px',
                        borderRadius: 999,
                        border: `1px solid ${theme.isDark ? 'rgba(255,255,255,0.14)' : '#d1d5db'}`,
                        background: 'transparent',
                        color: theme.textSecondary,
                        fontSize: 10.5,
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      {showLiveWorkerDetails ? 'Hide' : 'Details'}
                    </button>
                  )}
                  {isCancellable && onCancelLiveTurn && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onCancelLiveTurn();
                      }}
                      style={{
                        padding: '2px 8px',
                        borderRadius: 999,
                        border: '1px solid var(--hig-tint-border)',
                        background: theme.isDark ? 'var(--hig-tint-soft)' : 'var(--hig-tint-soft)',
                        color: theme.isDark ? '#ff9b7d' : 'var(--hig-tint)',
                        fontSize: 10.5,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      Cancel
                    </button>
                  )}
                </div>

                {/* Optional Expandable Step Details Drawer */}
                {showLiveWorkerDetails && steps.length > 1 && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    style={{
                      width: '100%',
                      maxWidth: 460,
                      padding: '9px 12px',
                      borderRadius: 13,
                      background: theme.isDark ? '#14151b' : '#f7f6f2',
                      border: `1px solid ${theme.isDark ? 'rgba(255,255,255,0.10)' : '#e6e4dc'}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 5,
                    }}
                  >
                    {steps.map((step) => (
                      <div
                        key={`${step.runId}-${step.stageId}`}
                        style={{
                          display: 'flex',
                          alignItems: 'flex-start',
                          gap: 8,
                          fontSize: 12,
                          lineHeight: 1.4,
                          color:
                            step.status === 'done'
                              ? theme.textSecondary
                              : step.status === 'error'
                                ? '#e11d48'
                                : theme.textPrimary,
                        }}
                      >
                        {step.status === 'done' ? (
                          <span style={{ color: theme.isDark ? '#34d399' : '#059669', fontWeight: 700, flexShrink: 0 }}>✓</span>
                        ) : step.status === 'error' ? (
                          <span style={{ color: '#fb7185', fontWeight: 700, flexShrink: 0 }}>✕</span>
                        ) : (
                          <span
                            style={{
                              width: 6,
                              height: 6,
                              marginTop: 5,
                              borderRadius: 1.5,
                              background: 'var(--hig-tint)',
                              flexShrink: 0,
                            }}
                          />
                        )}
                        <span>{step.label}</span>
                      </div>
                    ))}
                  </div>
                )}

                {liveClockLabel && (
                  <div
                    aria-hidden={!isTimestampVisible}
                    style={{
                      fontSize: 10,
                      fontFamily: 'monospace',
                      letterSpacing: '0.08em',
                      color: theme.textMuted,
                      textTransform: 'uppercase',
                      opacity: isTimestampVisible ? 1 : 0,
                      maxHeight: isTimestampVisible ? 22 : 0,
                      marginTop: isTimestampVisible ? 1 : -4,
                      transform: isTimestampVisible ? 'translateY(0)' : 'translateY(-3px)',
                      overflow: 'hidden',
                      lineHeight: 1.35,
                      transition:
                        'opacity 0.18s ease, max-height 0.18s ease, margin-top 0.18s ease, transform 0.18s ease',
                      pointerEvents: 'none',
                      userSelect: 'none',
                    }}
                  >
                    {liveClockLabel}
                  </div>
                )}
              </div>
            );
          })()}

          {/* LIVE STREAMING AI RESPONSE ON THE LEFT END (Gemini Live real-time caption stream) */}
          {showStreamingAgentTurn && (() => {
            const streamingKey = '__live_streaming__';
            const isTimestampVisible =
              hoveredTurnKey === streamingKey || tappedTurnKey === streamingKey;
            return (
              <div
                onPointerEnter={(e) => {
                  if (e.pointerType !== 'touch') setHoveredTurnKey(streamingKey);
                }}
                onPointerLeave={(e) => {
                  if (e.pointerType !== 'touch') {
                    setHoveredTurnKey((prev) => (prev === streamingKey ? null : prev));
                  }
                }}
                onClick={(e) => handleTurnTapToggle(streamingKey, e)}
                style={{
                  alignSelf: 'flex-start',
                  maxWidth: isMobile ? '88%' : '56%',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-start',
                  textAlign: 'left',
                  gap: 6,
                  cursor: 'pointer',
                  animation: 'spatialTurnSlideUp 0.48s cubic-bezier(0.22, 1, 0.36, 1) both',
                }}
              >
                <div
                  style={{
                    background: theme.tgIncomingBubbleBg,
                    border: `1px solid ${theme.tgIncomingBubbleBorder}`,
                    boxShadow: theme.tgIncomingBubbleShadow,
                    borderRadius: '16px 16px 16px 4px',
                    padding: '9px 13px 8px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                  }}
                >
                  <div
                    style={{
                      fontSize: 12.5,
                      fontWeight: 650,
                      color: theme.tgIncomingSender,
                      lineHeight: 1.25,
                    }}
                  >
                    {cleanAgentLabel}
                  </div>
                  <div
                    style={{
                      fontSize: isMobile ? 14.5 : 15,
                      fontWeight: 420,
                      lineHeight: 1.5,
                      letterSpacing: '-0.005em',
                      color: theme.agentText,
                      wordBreak: 'break-word',
                      overflowWrap: 'anywhere',
                      whiteSpace: 'pre-line',
                    }}
                  >
                    <ProgressiveSpelledText
                      text={liveOutputText}
                      animate={true}
                      isStreaming={true}
                      isMobile={isMobile}
                      onTick={scheduleInstantScrollToBottom}
                    />
                  </div>
                </div>
                {liveClockLabel && (
                  <div
                    aria-hidden={!isTimestampVisible}
                    style={{
                      fontSize: 10,
                      fontFamily: 'monospace',
                      letterSpacing: '0.08em',
                      color: 'var(--hig-tint)',
                      textTransform: 'uppercase',
                      opacity: isTimestampVisible ? 1 : 0,
                      maxHeight: isTimestampVisible ? 22 : 0,
                      marginTop: isTimestampVisible ? 1 : -4,
                      transform: isTimestampVisible ? 'translateY(0)' : 'translateY(-3px)',
                      overflow: 'hidden',
                      lineHeight: 1.35,
                      transition:
                        'opacity 0.18s ease, max-height 0.18s ease, margin-top 0.18s ease, transform 0.18s ease',
                      pointerEvents: 'none',
                      userSelect: 'none',
                    }}
                  >
                    {liveClockLabel}
                  </div>
                )}
              </div>
            );
          })()}

          {/* ACTIVE CONFIRMATION / ZK PROOF OVERLAY CARDS ANCHORED ON THE LEFT END */}
          {hasOverlayCards && renderActiveOverlayCards && (
            <div
              ref={overlayAnchorRef}
              style={{
                alignSelf: 'flex-start',
                width: '100%',
                maxWidth: 580,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                animation: 'spatialTurnSlideUp 0.48s cubic-bezier(0.22, 1, 0.36, 1) both',
              }}
            >
              {renderActiveOverlayCards()}
            </div>
          )}

          {liveError && isStageActive && (
            <div
              style={{
                alignSelf: 'flex-start',
                fontSize: 12.5,
                color: '#fda4af',
                background: 'rgba(244, 63, 94, 0.12)',
                border: '1px solid rgba(244, 63, 94, 0.32)',
                borderRadius: 12,
                padding: '8px 12px',
              }}
            >
              {liveError}
            </div>
          )}
        </div>
      </div>

      {/* Telegram Circular Scroll-to-Bottom FAB (or Pill when returning from archive window) */}
      {(showScrollToBottom || viewingHistoricalWindow) && isStageActive && (
        <button
          type="button"
          onClick={handleJumpToLatest}
          onMouseEnter={() => setIsLatestBtnHovered(true)}
          onMouseLeave={() => setIsLatestBtnHovered(false)}
          title={viewingHistoricalWindow ? 'Return to live conversation' : 'Jump to latest messages'}
          aria-label={viewingHistoricalWindow ? 'Return to latest messages' : 'Scroll to bottom'}
          style={{
            position: 'absolute',
            bottom: isMobile
              ? (hasActiveBottomPill ? 132 : 88)
              : (hasActiveBottomPill ? 136 : 92),
            right: isMobile ? 14 : 24,
            zIndex: 30,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            width: viewingHistoricalWindow ? undefined : 42,
            height: 42,
            padding: viewingHistoricalWindow ? '0 15px' : 0,
            borderRadius: 999,
            background: theme.tgGlassBgStrong,
            backdropFilter: 'blur(20px) saturate(160%)',
            WebkitBackdropFilter: 'blur(20px) saturate(160%)',
            border: `1px solid ${theme.tgGlassBorder}`,
            color: theme.textSecondary,
            fontSize: 12.5,
            fontWeight: 600,
            cursor: 'pointer',
            boxShadow: theme.tgGlassShadow,
            opacity: viewingHistoricalWindow || isScrollOverlayVisible || isLatestBtnHovered ? 1 : 0,
            transform:
              viewingHistoricalWindow || isScrollOverlayVisible || isLatestBtnHovered
                ? 'translateY(0)'
                : 'translateY(8px)',
            pointerEvents:
              viewingHistoricalWindow || isScrollOverlayVisible || isLatestBtnHovered
                ? 'auto'
                : 'none',
            transition: 'opacity 0.2s ease, transform 0.2s ease',
          }}
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <polyline points="6 9 12 15 18 9" />
          </svg>
          {viewingHistoricalWindow && <span>Return to latest</span>}
        </button>
      )}
    </div>
  );
    }
  )
);

export default SpatialConversationStage;
