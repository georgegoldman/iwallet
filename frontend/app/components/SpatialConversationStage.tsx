'use client';

import React, { useEffect, useRef, useState } from 'react';
import DotStemVoiceWave from './DotStemVoiceWave';

export interface SpatialTurnMessage {
  id?: string;
  role: 'user' | 'agent';
  text: string;
  timestamp?: string;
  receipts?: any[];
  animateReveal?: boolean;
}

export interface SpatialConversationStageProps {
  aiState: 'idle' | 'listening' | 'thinking' | 'speaking';
  isMobile: boolean;
  agentDisplayName: string;
  wakeSubdomainLabel?: string;
  messages: SpatialTurnMessage[];
  liveTranscript: string;
  liveOutputText: string;
  voiceStatus: string;
  liveError: string | null;
  liveAvailable: boolean | null;
  isLiveActive: boolean;
  isStandbyWake?: boolean;
  isLiveConnecting: boolean;
  isLiveMuted: boolean;
  micLevel?: number;
  hasOverlayCards: boolean;
  renderTurnReceipts?: (receipts: any[]) => React.ReactNode;
  renderActiveOverlayCards?: () => React.ReactNode;
}

export function formatTurnClockTime(date: Date = new Date()): string {
  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function cleanSpatialProse(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^[ \t]*[-*]\s+/gm, '• ')
    .trim();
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
  onTick,
}: {
  text: string;
  animate: boolean;
  isStreaming?: boolean;
  onTick?: () => void;
}) {
  const cleanText = cleanSpatialProse(text);
  const [visibleLen, setVisibleLen] = useState<number>(() => (animate ? 0 : cleanText.length));
  const targetRef = useRef(cleanText);
  targetRef.current = cleanText;
  const onTickRef = useRef(onTick);
  onTickRef.current = onTick;

  useEffect(() => {
    if (!animate) {
      setVisibleLen(cleanText.length);
      return;
    }
    setVisibleLen((prev) => (prev > cleanText.length ? cleanText.length : prev));
  }, [animate, cleanText]);

  useEffect(() => {
    if (!animate) return;
    if (visibleLen >= cleanText.length) return;

    const remaining = cleanText.length - visibleLen;
    const stepChars = remaining > 220 ? 3 : remaining > 90 ? 2 : 1;
    const nextChar = cleanText[visibleLen] || '';
    const punctuationPause =
      nextChar === '.' || nextChar === '!' || nextChar === '?'
        ? 95
        : nextChar === ',' || nextChar === '—' || nextChar === ':'
          ? 52
          : 22;

    const timer = setTimeout(() => {
      setVisibleLen((prev) => Math.min(targetRef.current.length, prev + stepChars));
      onTickRef.current?.();
    }, punctuationPause);

    return () => clearTimeout(timer);
  }, [animate, cleanText, visibleLen]);

  const shown = animate ? cleanText.slice(0, visibleLen) : cleanText;
  const showCaret = Boolean((animate && visibleLen < cleanText.length) || isStreaming);

  return (
    <span>
      {shown}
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
            background: 'linear-gradient(180deg, #fff7ed 0%, #fb923c 100%)',
            boxShadow: '0 0 10px rgba(255, 247, 237, 0.8)',
            animation: 'spatialCaretBlink 0.85s ease-in-out infinite',
          }}
        />
      )}
    </span>
  );
}

export default function SpatialConversationStage({
  aiState,
  isMobile,
  agentDisplayName,
  wakeSubdomainLabel,
  messages,
  liveTranscript,
  liveOutputText,
  voiceStatus,
  liveError,
  liveAvailable,
  isLiveActive,
  isStandbyWake = false,
  isLiveConnecting,
  isLiveMuted,
  micLevel,
  hasOverlayCards,
  renderTurnReceipts,
  renderActiveOverlayCards,
}: SpatialConversationStageProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const userScrolledUpRef = useRef(false);

  const hasConversationContent =
    messages.length > 0 ||
    Boolean(liveTranscript.trim()) ||
    Boolean(liveOutputText.trim()) ||
    hasOverlayCards;

  const isStageActive =
    hasConversationContent ||
    aiState !== 'idle' ||
    isLiveActive ||
    isStandbyWake ||
    isLiveConnecting;

  const scrollToLatestSmooth = () => {
    const el = scrollRef.current;
    if (!el || userScrolledUpRef.current) return;
    const target = el.scrollHeight - el.clientHeight;
    if (target <= 0) return;
    el.scrollTo({
      top: target,
      behavior: 'smooth',
    });
  };

  useEffect(() => {
    userScrolledUpRef.current = false;
    const raf = requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (!el) return;
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    });
    return () => cancelAnimationFrame(raf);
  }, [messages.length, aiState, isStandbyWake, hasOverlayCards]);

  useEffect(() => {
    scrollToLatestSmooth();
  }, [liveTranscript, liveOutputText]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    userScrolledUpRef.current = distFromBottom > 95;
  };

  const cleanAgentLabel = (agentDisplayName || 'iWallet AI').replace(/^@+/, '').toUpperCase();
  const wakeNameDisplay = (wakeSubdomainLabel || agentDisplayName || 'your name').replace(/^@+/, '');
  const liveClockLabel = formatTurnClockTime();

  const showLiveUserTurn =
    (aiState === 'listening' && !isLiveMuted) || Boolean(liveTranscript.trim());

  const showStreamingAgentTurn = Boolean(liveOutputText.trim());
  const showThinkingTurn = aiState === 'thinking' && !showStreamingAgentTurn;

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
        .spatial-scroll-stream::-webkit-scrollbar {
          width: 4px;
        }
        .spatial-scroll-stream::-webkit-scrollbar-track {
          background: transparent;
        }
        .spatial-scroll-stream::-webkit-scrollbar-thumb {
          background: rgba(255, 247, 237, 0.14);
          border-radius: 999px;
        }
      `}</style>

      {/* Subtle Empty-Stage Prompt (Only shown before any conversation or live audio begins) */}
      {!isStageActive && (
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
          }}
        >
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
                ? 'Set GEMINI_API_KEY in backend/.env to enable hands-free Gemini Live voice'
                : 'Hands-free Gemini Live ready — speak anytime'}
          </div>
        </div>
      )}

      {/* =========================================================================
          STAGGERED SPATIAL CONVERSATION STREAM (Right = User, Left = AI)
          Full-height uncluttered canvas — 3D orb now lives in the Header Profile Pill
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
          display: 'flex',
          flexDirection: 'column',
          padding: isMobile ? '18px 6px 14px' : '24px 14px 18px',
          boxSizing: 'border-box',
          opacity: isStageActive ? 1 : 0,
          pointerEvents: isStageActive ? 'auto' : 'none',
          transition: 'opacity 0.35s ease',
          maskImage:
            'linear-gradient(180deg, transparent 0px, rgba(0,0,0,0.45) 18px, #000 42px, #000 100%)',
          WebkitMaskImage:
            'linear-gradient(180deg, transparent 0px, rgba(0,0,0,0.45) 18px, #000 42px, #000 100%)',
        }}
      >
        <div
          style={{
            marginTop: 'auto',
            width: '100%',
            display: 'flex',
            flexDirection: 'column',
            gap: isMobile ? 22 : 28,
          }}
        >
          {messages.map((msg, idx) => {
            const isUser = msg.role === 'user';
            const timeLabel = msg.timestamp || 'EARLIER';
            const timePrefix = `${timeLabel} — `;
            const isLatestAgentMsg =
              !isUser &&
              idx === messages.length - 1 &&
              !showStreamingAgentTurn &&
              Boolean(msg.animateReveal);

            const renderedReceipts =
              !isUser && Array.isArray(msg.receipts) && msg.receipts.length > 0 && renderTurnReceipts
                ? renderTurnReceipts(msg.receipts)
                : null;

            return (
              <div
                key={msg.id || `${msg.role}-${idx}`}
                style={{
                  alignSelf: isUser ? 'flex-end' : 'flex-start',
                  maxWidth: isMobile ? '88%' : isUser ? '50%' : '56%',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: isUser ? 'flex-end' : 'flex-start',
                  textAlign: isUser ? 'right' : 'left',
                  gap: 7,
                  animation: 'spatialTurnSlideUp 0.52s cubic-bezier(0.22, 1, 0.36, 1) both',
                }}
              >
                <div
                  style={{
                    fontSize: 10.5,
                    fontFamily: 'monospace',
                    letterSpacing: '0.12em',
                    color: isUser
                      ? 'rgba(255, 247, 237, 0.52)'
                      : 'rgba(253, 186, 116, 0.78)',
                    textTransform: 'uppercase',
                  }}
                >
                  {isUser ? `${timePrefix}YOU` : `${timePrefix}${cleanAgentLabel}`}
                </div>

                <div
                  style={{
                    fontSize: isMobile ? 16 : 19,
                    fontWeight: isUser ? 440 : 420,
                    lineHeight: 1.48,
                    letterSpacing: '-0.012em',
                    color: isUser ? 'rgba(255, 247, 237, 0.96)' : '#fff7ed',
                    wordBreak: 'break-word',
                    overflowWrap: 'anywhere',
                    whiteSpace: 'pre-line',
                    textShadow: '0 2px 20px rgba(0, 0, 0, 0.45)',
                    userSelect: 'text',
                  }}
                >
                  {isUser ? (
                    cleanSpatialProse(msg.text)
                  ) : (
                    <ProgressiveSpelledText
                      text={msg.text}
                      animate={isLatestAgentMsg}
                      onTick={scrollToLatestSmooth}
                    />
                  )}
                </div>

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
              </div>
            );
          })}

          {/* LIVE USER TURN ON THE RIGHT END: 11-Stem Glowing Dot Waveform + Live English Words */}
          {showLiveUserTurn && (
            <div
              style={{
                alignSelf: 'flex-end',
                maxWidth: isMobile ? '88%' : '52%',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'flex-end',
                textAlign: 'right',
                gap: 8,
                animation: 'spatialTurnSlideUp 0.48s cubic-bezier(0.22, 1, 0.36, 1) both',
              }}
            >
              <div
                style={{
                  fontSize: 10.5,
                  fontFamily: 'monospace',
                  letterSpacing: '0.12em',
                  color: 'rgba(255, 255, 255, 0.66)',
                  textTransform: 'uppercase',
                }}
              >
                {liveClockLabel} — YOU
              </div>

              <DotStemVoiceWave
                active={aiState === 'listening' && !isLiveMuted}
                audioLevel={micLevel}
                width={isMobile ? 148 : 176}
                height={isMobile ? 46 : 54}
              />

              <div
                style={{
                  fontSize: isMobile ? 15.5 : 18.5,
                  fontWeight: 440,
                  lineHeight: 1.45,
                  letterSpacing: '-0.01em',
                  color: liveTranscript.trim()
                    ? '#ffffff'
                    : 'rgba(255, 247, 237, 0.48)',
                  wordBreak: 'break-word',
                  minHeight: 22,
                }}
              >
                {liveTranscript.trim() || 'Listening in English…'}
              </div>
            </div>
          )}

          {/* STANDBY HANDS-FREE WAKE INDICATOR (Shown after 2 minutes of silence) */}
          {isStandbyWake && !showLiveUserTurn && !showThinkingTurn && !showStreamingAgentTurn && (
            <div
              style={{
                alignSelf: 'flex-end',
                fontSize: 11,
                fontFamily: 'monospace',
                letterSpacing: '0.08em',
                color: 'rgba(253, 186, 116, 0.72)',
                textTransform: 'uppercase',
              }}
            >
              Standby • Say &ldquo;{wakeNameDisplay}&rdquo; to wake
            </div>
          )}

          {/* THINKING / TOOL EVALUATION INDICATOR ON THE LEFT END */}
          {showThinkingTurn && (
            <div
              style={{
                alignSelf: 'flex-start',
                maxWidth: isMobile ? '88%' : '54%',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'flex-start',
                textAlign: 'left',
                gap: 8,
                animation: 'spatialTurnSlideUp 0.45s cubic-bezier(0.22, 1, 0.36, 1) both',
              }}
            >
              <div
                style={{
                  fontSize: 10.5,
                  fontFamily: 'monospace',
                  letterSpacing: '0.12em',
                  color: 'rgba(253, 186, 116, 0.78)',
                  textTransform: 'uppercase',
                }}
              >
                {liveClockLabel} — {cleanAgentLabel}
              </div>
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 9,
                  fontSize: 14,
                  color: 'rgba(255, 247, 237, 0.80)',
                  lineHeight: 1.45,
                }}
              >
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: '#fbbf24',
                    boxShadow: '0 0 10px rgba(251, 191, 36, 0.85)',
                    animation: 'spatialPulseDot 1.1s ease-in-out infinite',
                    flexShrink: 0,
                  }}
                />
                <span>{voiceStatus || 'Checking on-chain state & evaluating tools…'}</span>
              </div>
            </div>
          )}

          {/* LIVE STREAMING AI RESPONSE ON THE LEFT END (Gemini Live real-time caption stream) */}
          {showStreamingAgentTurn && (
            <div
              style={{
                alignSelf: 'flex-start',
                maxWidth: isMobile ? '88%' : '56%',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'flex-start',
                textAlign: 'left',
                gap: 7,
                animation: 'spatialTurnSlideUp 0.48s cubic-bezier(0.22, 1, 0.36, 1) both',
              }}
            >
              <div
                style={{
                  fontSize: 10.5,
                  fontFamily: 'monospace',
                  letterSpacing: '0.12em',
                  color: 'rgba(253, 186, 116, 0.82)',
                  textTransform: 'uppercase',
                }}
              >
                {liveClockLabel} — {cleanAgentLabel}
              </div>
              <div
                style={{
                  fontSize: isMobile ? 16 : 19,
                  fontWeight: 420,
                  lineHeight: 1.48,
                  letterSpacing: '-0.012em',
                  color: '#fff7ed',
                  wordBreak: 'break-word',
                  overflowWrap: 'anywhere',
                  whiteSpace: 'pre-line',
                  textShadow: '0 2px 20px rgba(0, 0, 0, 0.45)',
                }}
              >
                <ProgressiveSpelledText
                  text={liveOutputText}
                  animate={true}
                  isStreaming={true}
                  onTick={scrollToLatestSmooth}
                />
              </div>
            </div>
          )}

          {/* ACTIVE CONFIRMATION / ZK PROOF OVERLAY CARDS ANCHORED ON THE LEFT END */}
          {hasOverlayCards && renderActiveOverlayCards && (
            <div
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
    </div>
  );
}
