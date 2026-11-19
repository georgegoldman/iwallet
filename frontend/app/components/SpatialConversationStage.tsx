'use client';

import React, { useEffect, useRef, useState } from 'react';
import RustThreeOrb from './RustThreeOrb';
import DotStemVoiceWave from './DotStemVoiceWave';

export interface SpatialTurnMessage {
  id?: string;
  role: 'user' | 'agent';
  text: string;
  receipts?: any[];
  animateReveal?: boolean;
}

export interface SpatialConversationStageProps {
  aiState: 'idle' | 'listening' | 'thinking' | 'speaking';
  isMobile: boolean;
  orbPaused: boolean;
  agentDisplayName: string;
  messages: SpatialTurnMessage[];
  liveTranscript: string;
  liveOutputText: string;
  voiceStatus: string;
  liveError: string | null;
  liveAvailable: boolean | null;
  isLiveActive: boolean;
  isLiveConnecting: boolean;
  isLiveMuted: boolean;
  micLevel?: number;
  hasOverlayCards: boolean;
  onOrbClick: () => void;
  onToggleLiveMute: () => void;
  onStopLive: () => void;
  onClearConversation: () => void;
  onProgressTick?: () => void;
  renderTurnReceipts?: (receipts: any[]) => React.ReactNode;
  renderActiveOverlayCards?: () => React.ReactNode;
}

/**
 * Progressively spells out the AI's spoken words on screen at natural speech cadence,
 * supporting both streaming chunks (Gemini Live `outputTranscription`) and full-turn
 * replies (`/api/chat` + `speechSynthesis`).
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
  const [visibleLen, setVisibleLen] = useState<number>(() => (animate ? 0 : text.length));
  const targetRef = useRef(text);
  targetRef.current = text;
  const onTickRef = useRef(onTick);
  onTickRef.current = onTick;

  useEffect(() => {
    if (!animate) {
      setVisibleLen(text.length);
      return;
    }
    // If target text shrank (e.g. reset), clamp immediately
    setVisibleLen((prev) => (prev > text.length ? text.length : prev));
  }, [animate, text]);

  useEffect(() => {
    if (!animate) return;
    if (visibleLen >= text.length) return;

    const remaining = text.length - visibleLen;
    // Adapt speed slightly if text is long so it stays locked with natural ~165 wpm speech
    const stepChars = remaining > 220 ? 3 : remaining > 90 ? 2 : 1;
    const nextChar = text[visibleLen] || '';
    const punctuationPause =
      nextChar === '.' || nextChar === '!' || nextChar === '?'
        ? 95
        : nextChar === ',' || nextChar === '—' || nextChar === ':'
          ? 52
          : 22;

    const timer = setTimeout(() => {
      setVisibleLen((prev) => {
        const next = Math.min(targetRef.current.length, prev + stepChars);
        return next;
      });
      onTickRef.current?.();
    }, punctuationPause);

    return () => clearTimeout(timer);
  }, [animate, text, visibleLen]);

  const shown = animate ? text.slice(0, visibleLen) : text;
  const showCaret = Boolean((animate && visibleLen < text.length) || isStreaming);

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

function formatEditorialIndex(idx: number): string {
  const n = idx + 1;
  return n < 10 ? `0${n}` : String(n);
}

export default function SpatialConversationStage({
  aiState,
  isMobile,
  orbPaused,
  agentDisplayName,
  messages,
  liveTranscript,
  liveOutputText,
  voiceStatus,
  liveError,
  liveAvailable,
  isLiveActive,
  isLiveConnecting,
  isLiveMuted,
  micLevel,
  hasOverlayCards,
  onOrbClick,
  onToggleLiveMute,
  onStopLive,
  onClearConversation,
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

  // Dock the 3D orb as a glowing small ball in the top-left corner whenever user speaks,
  // Live voice is active, AI is thinking/speaking, or turns are on stage.
  const isDocked =
    hasConversationContent ||
    aiState !== 'idle' ||
    isLiveActive ||
    isLiveConnecting;

  const baseOrbSize = isMobile ? 165 : 210;
  const cornerBallSize = isMobile ? 46 : 56;
  const cornerScale = cornerBallSize / baseOrbSize;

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

  // Reset manual scroll lock whenever a brand-new user turn or listening session starts
  useEffect(() => {
    userScrolledUpRef.current = false;
    const raf = requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (!el) return;
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    });
    return () => cancelAnimationFrame(raf);
  }, [messages.length, aiState, hasOverlayCards]);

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

  // Determine whether to show the live right-side user voice block:
  // Always show when `aiState === 'listening'` (with 11-stem glowing dot wave + live transcript),
  // OR when interim `liveTranscript` is non-empty.
  const showLiveUserTurn =
    (aiState === 'listening' && !isLiveMuted) || Boolean(liveTranscript.trim());

  // Show streaming left-side AI turn while Gemini Live is streaming `liveOutputText`
  const showStreamingAgentTurn = Boolean(liveOutputText.trim());

  // Show left-side thinking indicator while waiting for tool / LLM response before output starts
  const showThinkingTurn = aiState === 'thinking' && !showStreamingAgentTurn;

  let turnCounter = 0;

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

      {/* =========================================================================
          CONTINUOUSLY-MOUNTED 3D ORB ANCHOR
          Smoothly transitions from Center (210px) -> Top-Left Corner Ball (56px)
         ========================================================================= */}
      <div
        style={{
          position: 'absolute',
          top: isDocked
            ? `calc(0% + ${isMobile ? 4 : 6}px)`
            : `calc(44% - ${Math.round(baseOrbSize / 2)}px)`,
          left: isDocked
            ? `calc(0% + ${isMobile ? 2 : 6}px)`
            : `calc(50% - ${Math.round(baseOrbSize / 2)}px)`,
          width: baseOrbSize,
          height: baseOrbSize,
          transformOrigin: 'top left',
          transform: isDocked ? `scale(${cornerScale.toFixed(4)})` : 'scale(1)',
          transition:
            'top 0.72s cubic-bezier(0.22, 1, 0.36, 1), left 0.72s cubic-bezier(0.22, 1, 0.36, 1), transform 0.72s cubic-bezier(0.22, 1, 0.36, 1)',
          willChange: 'top, left, transform',
          zIndex: 18,
          pointerEvents: 'auto',
        }}
      >
        <RustThreeOrb
          aiState={aiState}
          size={baseOrbSize}
          keepSphereVisible={true}
          paused={orbPaused}
          onClick={onOrbClick}
        />
      </div>

      {/* Top-Left Docked Status & Live Controls Bar (next to the small corner orb) */}
      <div
        style={{
          position: 'absolute',
          top: isMobile ? 12 : 17,
          left: isMobile ? 56 : 72,
          right: isMobile ? 8 : 16,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          opacity: isDocked ? 1 : 0,
          transform: isDocked ? 'translate3d(0, 0, 0)' : 'translate3d(-10px, 6px, 0)',
          transition:
            'opacity 0.45s cubic-bezier(0.22, 1, 0.36, 1) 0.12s, transform 0.45s cubic-bezier(0.22, 1, 0.36, 1) 0.12s',
          pointerEvents: isDocked ? 'auto' : 'none',
          zIndex: 17,
          flexWrap: 'wrap',
        }}
      >
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            padding: '5px 11px',
            borderRadius: 999,
            background: 'rgba(14, 7, 3, 0.72)',
            border: isLiveActive
              ? '1px solid rgba(52, 211, 153, 0.42)'
              : '1px solid rgba(255, 255, 255, 0.14)',
            backdropFilter: 'blur(10px)',
            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.36)',
          }}
        >
          <span
            style={{
              width: 6.5,
              height: 6.5,
              borderRadius: '50%',
              background:
                aiState === 'listening'
                  ? '#ffffff'
                  : aiState === 'thinking'
                    ? '#fbbf24'
                    : aiState === 'speaking'
                      ? '#fb923c'
                      : isLiveActive
                        ? isLiveMuted
                          ? '#f59e0b'
                          : '#34d399'
                        : 'rgba(255, 247, 237, 0.55)',
              boxShadow:
                aiState === 'listening'
                  ? '0 0 8px #ffffff'
                  : isLiveActive && !isLiveMuted
                    ? '0 0 8px #34d399'
                    : 'none',
            }}
          />
          <span
            style={{
              fontSize: 10.5,
              fontFamily: 'monospace',
              fontWeight: 600,
              letterSpacing: '0.08em',
              color: 'rgba(255, 247, 237, 0.86)',
              textTransform: 'uppercase',
            }}
          >
            {isLiveConnecting
              ? 'CONNECTING LIVE…'
              : isLiveActive
                ? isLiveMuted
                  ? 'LIVE MUTED'
                  : aiState === 'speaking'
                    ? `${cleanAgentLabel} • SPEAKING`
                    : aiState === 'thinking'
                      ? `${cleanAgentLabel} • EXECUTING`
                      : 'GEMINI LIVE • LISTENING'
                : aiState === 'listening'
                  ? 'LISTENING'
                  : aiState === 'thinking'
                    ? `${cleanAgentLabel} • THINKING`
                    : aiState === 'speaking'
                      ? `${cleanAgentLabel} • SPEAKING`
                      : cleanAgentLabel}
          </span>

          {isLiveActive && (
            <>
              <button
                type="button"
                onClick={onToggleLiveMute}
                style={{
                  background: isLiveMuted
                    ? 'rgba(245, 158, 11, 0.2)'
                    : 'rgba(255, 255, 255, 0.08)',
                  border: '1px solid rgba(255, 255, 255, 0.16)',
                  color: isLiveMuted ? '#fde68a' : '#fff7ed',
                  borderRadius: 999,
                  padding: '2px 8px',
                  fontSize: 10,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {isLiveMuted ? 'Unmute' : 'Mute'}
              </button>
              <button
                type="button"
                onClick={onStopLive}
                style={{
                  background: 'rgba(239, 68, 68, 0.2)',
                  border: '1px solid rgba(248, 113, 113, 0.45)',
                  color: '#fecaca',
                  borderRadius: 999,
                  padding: '2px 8px',
                  fontSize: 10,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                End Live
              </button>
            </>
          )}
        </div>

        {messages.length > 0 && aiState === 'idle' && !isLiveActive && (
          <button
            type="button"
            onClick={onClearConversation}
            style={{
              background: 'rgba(14, 7, 3, 0.55)',
              border: '1px solid rgba(255, 255, 255, 0.13)',
              color: 'rgba(255, 247, 237, 0.68)',
              borderRadius: 999,
              padding: '4px 10px',
              fontSize: 10.5,
              fontFamily: 'monospace',
              letterSpacing: '0.05em',
              cursor: 'pointer',
              backdropFilter: 'blur(8px)',
            }}
            title="Clear conversation & return 3D orb to center"
          >
            Reset Stage
          </button>
        )}
      </div>

      {/* =========================================================================
          IDLE HERO CAPTION (Visible only when 3D Orb is full-size in the center)
         ========================================================================= */}
      {!isDocked && (
        <div
          style={{
            position: 'absolute',
            top: `calc(44% + ${Math.round(baseOrbSize / 2) + 16}px)`,
            left: '50%',
            transform: 'translateX(-50%)',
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
              fontSize: 12.5,
              letterSpacing: '0.02em',
              color: liveError ? '#fda4af' : 'rgba(255, 247, 237, 0.5)',
              lineHeight: 1.45,
            }}
          >
            {liveError
              ? liveError
              : liveAvailable
                ? 'Tap the 3D energy morph to start Gemini Live voice'
                : 'Tap the 3D energy morph to speak'}
          </div>
        </div>
      )}

      {/* =========================================================================
          STAGGERED SPATIAL CONVERSATION STREAM (Right = User, Left = AI)
          Animates sleekly upward with a top feather fade mask
         ========================================================================= */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="spatial-scroll-stream"
        style={{
          flex: 1,
          width: '100%',
          minHeight: 0,
          overflowY: isDocked ? 'auto' : 'hidden',
          overflowX: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          padding: isMobile ? '66px 6px 14px' : '76px 14px 18px',
          boxSizing: 'border-box',
          opacity: isDocked ? 1 : 0,
          pointerEvents: isDocked ? 'auto' : 'none',
          transition: 'opacity 0.4s ease',
          maskImage:
            'linear-gradient(180deg, transparent 0px, rgba(0,0,0,0.22) 34px, #000 82px, #000 100%)',
          WebkitMaskImage:
            'linear-gradient(180deg, transparent 0px, rgba(0,0,0,0.22) 34px, #000 82px, #000 100%)',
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
            const turnNum = formatEditorialIndex(turnCounter++);
            const isLatestAgentMsg =
              !isUser &&
              idx === messages.length - 1 &&
              !showStreamingAgentTurn &&
              Boolean(msg.animateReveal);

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
                    letterSpacing: '0.14em',
                    color: isUser
                      ? 'rgba(255, 247, 237, 0.46)'
                      : 'rgba(253, 186, 116, 0.72)',
                    textTransform: 'uppercase',
                  }}
                >
                  {isUser ? `${turnNum} — YOU` : `${turnNum} — ${cleanAgentLabel}`}
                </div>

                <div
                  style={{
                    fontSize: isMobile ? 16 : 19,
                    fontWeight: isUser ? 440 : 420,
                    lineHeight: 1.48,
                    letterSpacing: '-0.012em',
                    color: isUser ? 'rgba(255, 247, 237, 0.94)' : '#fff7ed',
                    wordBreak: 'break-word',
                    overflowWrap: 'anywhere',
                    textShadow: '0 2px 18px rgba(0, 0, 0, 0.38)',
                    userSelect: 'text',
                  }}
                >
                  {isUser ? (
                    msg.text
                  ) : (
                    <ProgressiveSpelledText
                      text={msg.text}
                      animate={isLatestAgentMsg}
                      onTick={scrollToLatestSmooth}
                    />
                  )}
                </div>

                {!isUser &&
                  Array.isArray(msg.receipts) &&
                  msg.receipts.length > 0 &&
                  renderTurnReceipts && (
                    <div
                      style={{
                        width: '100%',
                        maxWidth: 560,
                        marginTop: 6,
                      }}
                    >
                      {renderTurnReceipts(msg.receipts)}
                    </div>
                  )}
              </div>
            );
          })}

          {/* LIVE USER TURN ON THE RIGHT END: 11-Stem Glowing Dot Waveform + Live Spoken Words */}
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
                  letterSpacing: '0.14em',
                  color: 'rgba(255, 255, 255, 0.62)',
                  textTransform: 'uppercase',
                }}
              >
                {formatEditorialIndex(turnCounter++)} — YOU
              </div>

              <DotStemVoiceWave
                active={aiState === 'listening' && !isLiveMuted}
                audioLevel={micLevel}
                width={isMobile ? 148 : 176}
                height={isMobile ? 46 : 54}
                onClick={onOrbClick}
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
                {liveTranscript.trim() ||
                  (isLiveActive ? 'Speak naturally…' : 'Listening…')}
              </div>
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
                  letterSpacing: '0.14em',
                  color: 'rgba(253, 186, 116, 0.72)',
                  textTransform: 'uppercase',
                }}
              >
                {formatEditorialIndex(turnCounter++)} — {cleanAgentLabel}
              </div>
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 9,
                  fontSize: 14,
                  color: 'rgba(255, 247, 237, 0.76)',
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
                  letterSpacing: '0.14em',
                  color: 'rgba(253, 186, 116, 0.78)',
                  textTransform: 'uppercase',
                }}
              >
                {formatEditorialIndex(turnCounter++)} — {cleanAgentLabel}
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
                  textShadow: '0 2px 18px rgba(0, 0, 0, 0.38)',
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

          {/* ACTIVE CONFIRMATION / ZK PROOF / STANDALONE RECEIPT CARDS ANCHORED ON THE LEFT END */}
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

          {liveError && isDocked && (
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
