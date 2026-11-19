'use client';

import React, { useEffect, useRef, useState } from 'react';
import RustThreeOrb from './RustThreeOrb';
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
  orbPaused: boolean;
  agentDisplayName: string;
  messages: SpatialTurnMessage[];
  liveTranscript: string;
  liveOutputText: string;
  voiceStatus: string;
  liveError: string | null;
  liveAvailable: boolean | null;
  needsKeySetup?: boolean;
  canConfigureLocally?: boolean;
  isLiveActive: boolean;
  isLiveConnecting: boolean;
  isLiveMuted: boolean;
  micLevel?: number;
  hasOverlayCards: boolean;
  onOrbClick: () => void;
  onToggleLiveMute: () => void;
  onStopLive: () => void;
  onSaveGeminiKey?: (apiKey: string) => Promise<void>;
  onDismissKeySetup?: () => void;
  renderTurnReceipts?: (receipts: any[]) => React.ReactNode;
  renderActiveOverlayCards?: () => React.ReactNode;
}

export function formatTurnClockTime(date: Date = new Date()): string {
  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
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
    setVisibleLen((prev) => (prev > text.length ? text.length : prev));
  }, [animate, text]);

  useEffect(() => {
    if (!animate) return;
    if (visibleLen >= text.length) return;

    const remaining = text.length - visibleLen;
    const stepChars = remaining > 220 ? 3 : remaining > 90 ? 2 : 1;
    const nextChar = text[visibleLen] || '';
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
  needsKeySetup = false,
  canConfigureLocally = false,
  isLiveActive,
  isLiveConnecting,
  isLiveMuted,
  micLevel,
  hasOverlayCards,
  onOrbClick,
  onToggleLiveMute,
  onStopLive,
  onSaveGeminiKey,
  onDismissKeySetup,
  renderTurnReceipts,
  renderActiveOverlayCards,
}: SpatialConversationStageProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const userScrolledUpRef = useRef(false);
  const [keyInput, setKeyInput] = useState('');
  const [savingKey, setSavingKey] = useState(false);

  const hasConversationContent =
    messages.length > 0 ||
    Boolean(liveTranscript.trim()) ||
    Boolean(liveOutputText.trim()) ||
    hasOverlayCards ||
    needsKeySetup;

  // Dock the 3D orb as a glowing small ball in the top-left corner whenever user speaks,
  // Gemini Live voice is active, AI is thinking/speaking, or turns are on stage.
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

  useEffect(() => {
    userScrolledUpRef.current = false;
    const raf = requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (!el) return;
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    });
    return () => cancelAnimationFrame(raf);
  }, [messages.length, aiState, hasOverlayCards, needsKeySetup]);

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
  const liveClockLabel = formatTurnClockTime();

  const showLiveUserTurn =
    (aiState === 'listening' && !isLiveMuted) || Boolean(liveTranscript.trim());

  const showStreamingAgentTurn = Boolean(liveOutputText.trim());
  const showThinkingTurn = aiState === 'thinking' && !showStreamingAgentTurn;

  const handleKeySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onSaveGeminiKey || !keyInput.trim() || savingKey) return;
    setSavingKey(true);
    try {
      await onSaveGeminiKey(keyInput.trim());
      setKeyInput('');
    } finally {
      setSavingKey(false);
    }
  };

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

      {/* Top-Left Docked Status & Gemini Live Controls Bar (beside the corner orb) */}
      <div
        style={{
          position: 'absolute',
          top: isMobile ? 12 : 17,
          left: isMobile ? 56 : 72,
          right: isMobile ? 8 : 16,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'flex-start',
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
            padding: '5px 12px',
            borderRadius: 999,
            background: 'rgba(18, 9, 4, 0.56)',
            border: isLiveActive
              ? '1px solid rgba(52, 211, 153, 0.45)'
              : '1px solid rgba(255, 247, 237, 0.16)',
            backdropFilter: 'blur(14px)',
            WebkitBackdropFilter: 'blur(14px)',
            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.32)',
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
                        : 'rgba(255, 247, 237, 0.58)',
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
              color: 'rgba(255, 247, 237, 0.88)',
              textTransform: 'uppercase',
            }}
          >
            {isLiveConnecting
              ? 'CONNECTING GEMINI LIVE…'
              : isLiveActive
                ? isLiveMuted
                  ? 'GEMINI LIVE • MUTED'
                  : aiState === 'speaking'
                    ? `${cleanAgentLabel} • SPEAKING`
                    : aiState === 'thinking'
                      ? `${cleanAgentLabel} • EXECUTING`
                      : 'GEMINI LIVE • CONVERSATION ACTIVE'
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
                    ? 'rgba(245, 158, 11, 0.22)'
                    : 'rgba(255, 255, 255, 0.10)',
                  border: '1px solid rgba(255, 255, 255, 0.18)',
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
                  background: 'rgba(239, 68, 68, 0.22)',
                  border: '1px solid rgba(248, 113, 113, 0.48)',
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
              color: liveError ? '#fda4af' : 'rgba(255, 247, 237, 0.52)',
              lineHeight: 1.45,
            }}
          >
            {liveError
              ? liveError
              : liveAvailable
                ? 'Tap the 3D energy morph to start Gemini Live conversation'
                : 'Tap the 3D energy morph to connect Gemini Live voice'}
          </div>
        </div>
      )}

      {/* =========================================================================
          STAGGERED SPATIAL CONVERSATION STREAM (Right = User, Left = AI)
          Uses timestamps instead of numbers, animates sleekly upward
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
            const timePrefix = msg.timestamp ? `${msg.timestamp} — ` : '';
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
                    textShadow: '0 2px 20px rgba(0, 0, 0, 0.45)',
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
                    : 'rgba(255, 247, 237, 0.54)',
                  wordBreak: 'break-word',
                  minHeight: 22,
                }}
              >
                {liveTranscript.trim() || 'Speak naturally…'}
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

          {/* INLINE GEMINI LIVE KEY SETUP CARD (Only shown if GEMINI_API_KEY is missing on backend) */}
          {needsKeySetup && (
            <div
              style={{
                alignSelf: 'flex-start',
                width: '100%',
                maxWidth: 520,
                background: 'rgba(18, 9, 4, 0.78)',
                border: '1px solid rgba(255, 179, 102, 0.42)',
                borderRadius: 18,
                padding: '15px 17px',
                backdropFilter: 'blur(18px)',
                WebkitBackdropFilter: 'blur(18px)',
                boxShadow: '0 18px 42px rgba(0, 0, 0, 0.55)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                animation: 'spatialTurnSlideUp 0.45s cubic-bezier(0.22, 1, 0.36, 1) both',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span
                  style={{
                    fontSize: 11,
                    fontFamily: 'monospace',
                    fontWeight: 700,
                    letterSpacing: '0.08em',
                    color: '#fdba74',
                  }}
                >
                  CONNECT GEMINI LIVE CONVERSATIONAL VOICE
                </span>
                {onDismissKeySetup && (
                  <button
                    type="button"
                    onClick={onDismissKeySetup}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: 'rgba(255, 247, 237, 0.55)',
                      cursor: 'pointer',
                      fontSize: 12,
                    }}
                  >
                    ✕
                  </button>
                )}
              </div>
              <div style={{ fontSize: 12.5, color: 'rgba(255, 247, 237, 0.82)', lineHeight: 1.45 }}>
                Paste your Google AI Studio <code>GEMINI_API_KEY</code> below (or add{' '}
                <code>GEMINI_API_KEY=...</code> to <code>backend/.env</code>) to activate continuous
                two-way conversational Gemini Live audio.
              </div>
              {canConfigureLocally && onSaveGeminiKey && (
                <form onSubmit={handleKeySubmit} style={{ display: 'flex', gap: 8 }}>
                  <input
                    type="password"
                    value={keyInput}
                    onChange={(e) => setKeyInput(e.target.value)}
                    placeholder="AIzaSy..."
                    autoComplete="off"
                    style={{
                      flex: 1,
                      background: 'rgba(255, 255, 255, 0.06)',
                      border: '1px solid rgba(255, 255, 255, 0.18)',
                      borderRadius: 10,
                      padding: '8px 12px',
                      color: '#fff7ed',
                      fontSize: 12.5,
                      fontFamily: 'monospace',
                      outline: 'none',
                    }}
                  />
                  <button
                    type="submit"
                    disabled={savingKey || !keyInput.trim()}
                    style={{
                      background: 'linear-gradient(135deg, #fb923c 0%, #ea580c 100%)',
                      border: 'none',
                      borderRadius: 10,
                      padding: '8px 14px',
                      color: '#fff7ed',
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: savingKey ? 'wait' : 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {savingKey ? 'Connecting…' : 'Save & Start Live'}
                  </button>
                </form>
              )}
              {liveError && (
                <div style={{ fontSize: 11.5, color: '#fda4af', lineHeight: 1.4 }}>{liveError}</div>
              )}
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

          {liveError && isDocked && !needsKeySetup && (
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
