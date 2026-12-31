'use client';

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export type VoiceGenderChoice = 'feminine' | 'masculine';
export type GeminiVoiceNameChoice =
  | 'Aoede'
  | 'Kore'
  | 'Leda'
  | 'Zephyr'
  | 'Charon'
  | 'Orus'
  | 'Fenrir'
  | 'Puck';
export type DictionStyleChoice =
  | 'conversational'
  | 'articulate_executive'
  | 'eloquent_refined'
  | 'concise_direct'
  | 'warm_casual';
export type AccentLocaleChoice = 'en-US' | 'en-GB' | 'en-AU' | 'en-NG';

export interface UserVoicePersonaClient {
  gender: VoiceGenderChoice;
  voiceName: GeminiVoiceNameChoice;
  diction: DictionStyleChoice;
  accentLocale: AccentLocaleChoice;
  customPersona: string;
}

export interface VoiceOptionItem {
  voiceName: GeminiVoiceNameChoice;
  gender: VoiceGenderChoice;
  label: string;
  tagline: string;
}

export interface DictionOptionItem {
  id: DictionStyleChoice;
  label: string;
  tagline: string;
}

export interface AccentOptionItem {
  id: AccentLocaleChoice;
  label: string;
}

export interface VoiceStyleSettingsPanelProps {
  voicePersona: UserVoicePersonaClient;
  voiceOptions: readonly VoiceOptionItem[];
  dictionOptions: readonly DictionOptionItem[];
  accentOptions: readonly AccentOptionItem[];
  echoProtectionEnabled: boolean;
  bargeInEnabled: boolean;
  keepScreenAwake: boolean;
  savingVoicePersona: boolean;
  voicePersonaStatus: string | null;
  isDark: boolean;
  isMobile: boolean;
  onChangeVoicePersona: (next: UserVoicePersonaClient, saveImmediately?: boolean) => void;
  onChangeCustomPersona: (val: string) => void;
  onBlurCustomPersona: () => void;
  onToggleSetting: (key: 'echoProtectionEnabled' | 'bargeInEnabled' | 'keepScreenAwake') => void;
  onSave: (hearLive: boolean) => void;
}

const ACCENT_SUBTITLES: Record<AccentLocaleChoice, string> = {
  'en-US': 'United States · Standard North American',
  'en-GB': 'United Kingdom · Crisp British cadence',
  'en-AU': 'Australia · Relaxed Australian cadence',
  'en-NG': 'Nigeria · Warm West African English',
};

interface PickerChoice {
  id: string;
  label: string;
  subtitle?: string;
}

/**
 * Native Apple HIG Pop-Up Menu (Desktop) / Bottom Sheet (Mobile) Picker Row.
 * Zero browser-native `<select>` elements; crisp checkmarks, descriptions, and Escape/scrim dismissal.
 */
function AppleOptionPickerRow({
  label,
  valueLabel,
  valueSubtitle,
  choices,
  selectedId,
  onSelect,
  sheetTitle,
  isMobile,
  isLast = false,
}: {
  label: string;
  valueLabel: string;
  valueSubtitle?: string;
  choices: readonly PickerChoice[];
  selectedId: string;
  onSelect: (id: string) => void;
  sheetTitle: string;
  isMobile: boolean;
  isLast?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const anchorRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) return;
    const prevOverflow = isMobile ? document.body.style.overflow : '';
    if (isMobile) document.body.style.overflow = 'hidden';

    const onPointerDown = (e: PointerEvent) => {
      if (!isMobile && anchorRef.current && !anchorRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      if (isMobile) document.body.style.overflow = prevOverflow;
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, isMobile]);

  return (
    <div
      ref={anchorRef}
      className="iwvs-row-anchor"
      data-last={isLast ? 'true' : 'false'}
    >
      <button
        type="button"
        className="iwvs-picker-row"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <div className="iwvs-picker-left">
          <div className="iwvs-row-title">{label}</div>
          {valueSubtitle && <div className="iwvs-row-sub">{valueSubtitle}</div>}
        </div>
        <div className="iwvs-picker-right">
          <span className="iwvs-picker-value">{valueLabel}</span>
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="var(--hig-label-tertiary, #8e8e93)"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            style={{ flexShrink: 0 }}
          >
            <path d="m7 15 5 5 5-5" />
            <path d="m7 9 5-5 5 5" />
          </svg>
        </div>
      </button>

      {/* Desktop: Translucent Apple HIG Pop-Up Menu */}
      {open && !isMobile && (
        <div className="iwvs-popover" role="listbox" aria-label={sheetTitle}>
          {choices.map((ch) => {
            const active = ch.id === selectedId;
            return (
              <button
                key={ch.id}
                type="button"
                role="option"
                aria-selected={active}
                className="iwvs-menu-item"
                data-active={active ? 'true' : 'false'}
                onClick={() => {
                  onSelect(ch.id);
                  setOpen(false);
                }}
              >
                <div className="iwvs-menu-item-text">
                  <div className="iwvs-menu-item-label">{ch.label}</div>
                  {ch.subtitle && <div className="iwvs-menu-item-sub">{ch.subtitle}</div>}
                </div>
                {active && (
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="var(--hig-tint, #18181b)"
                    strokeWidth="2.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                    style={{ flexShrink: 0 }}
                  >
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Mobile: Native iOS Bottom Sheet */}
      {open && isMobile && mounted &&
        createPortal(
          <div
            className="iwvs-sheet-scrim"
            role="presentation"
            onClick={(e) => {
              if (e.target === e.currentTarget) setOpen(false);
            }}
          >
            <div
              className="iwvs-sheet"
              role="dialog"
              aria-modal="true"
              aria-label={sheetTitle}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="iwvs-sheet-grabber-wrap" aria-hidden="true">
                <div className="iwvs-sheet-grabber" />
              </div>
              <div className="iwvs-sheet-head">
                <span className="iwvs-sheet-title">{sheetTitle}</span>
                <button
                  type="button"
                  className="iwvs-sheet-close"
                  onClick={() => setOpen(false)}
                  aria-label={`Close ${sheetTitle}`}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round">
                    <path d="M18 6 6 18M6 6l12 12" />
                  </svg>
                </button>
              </div>
              <div className="iwvs-sheet-body" role="listbox" aria-label={sheetTitle}>
                <div className="iwvs-sheet-group">
                  {choices.map((ch) => {
                    const active = ch.id === selectedId;
                    return (
                      <button
                        key={ch.id}
                        type="button"
                        role="option"
                        aria-selected={active}
                        className="iwvs-menu-item iwvs-menu-item-mobile"
                        data-active={active ? 'true' : 'false'}
                        onClick={() => {
                          onSelect(ch.id);
                          setOpen(false);
                        }}
                      >
                        <div className="iwvs-menu-item-text">
                          <div className="iwvs-menu-item-label">{ch.label}</div>
                          {ch.subtitle && <div className="iwvs-menu-item-sub">{ch.subtitle}</div>}
                        </div>
                        {active && (
                          <svg
                            width="16"
                            height="16"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="var(--hig-tint, #18181b)"
                            strokeWidth="2.8"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                            style={{ flexShrink: 0 }}
                          >
                            <polyline points="20 6 9 17 4 12" />
                          </svg>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}

/**
 * Apple HIG Voice & Speaking Style Settings Panel (iOS 18 / macOS Sequoia Settings aesthetic):
 * - Clean grouped sections (`Voice`, `Speaking Style`, `Audio & Session`)
 * - Animated sliding pill segmented control (`Feminine` | `Masculine`)
 * - Zero browser-native `<select>` dropdowns (custom Apple Pop-Up Menu on desktop, Bottom Sheet on mobile)
 * - Authentic 51×31px Apple HIG Switches inside one unified inset-grouped toggle list
 */
export default function VoiceStyleSettingsPanel({
  voicePersona,
  voiceOptions,
  dictionOptions,
  accentOptions,
  echoProtectionEnabled,
  bargeInEnabled,
  keepScreenAwake,
  savingVoicePersona,
  voicePersonaStatus,
  isDark,
  isMobile,
  onChangeVoicePersona,
  onChangeCustomPersona,
  onBlurCustomPersona,
  onToggleSetting,
  onSave,
}: VoiceStyleSettingsPanelProps) {
  const genderIdx = voicePersona.gender === 'masculine' ? 1 : 0;
  const activeVoices = voiceOptions.filter((v) => v.gender === voicePersona.gender);
  const activeDiction =
    dictionOptions.find((d) => d.id === voicePersona.diction) || dictionOptions[0]!;
  const activeAccent =
    accentOptions.find((a) => a.id === voicePersona.accentLocale) || accentOptions[0]!;

  const toggleItems = [
    {
      key: 'echoProtectionEnabled' as const,
      label: 'Speaker Echo Shield',
      desc: 'Pauses microphone upload while the AI speaks so speaker audio never echoes back into the voice field. Turn off only when wearing headphones.',
      checked: echoProtectionEnabled,
      title: echoProtectionEnabled
        ? 'Speaker Echo Shield is ON (recommended for speakers)'
        : 'Speaker Echo Shield is OFF (full-duplex headphones mode)',
    },
    {
      key: 'bargeInEnabled' as const,
      label: 'Voice Interruption (Barge-In)',
      desc: 'Speak over the AI at any time to stop playback, cancel an action, or change your mind—even while Speaker Echo Shield is on.',
      checked: bargeInEnabled,
      title: bargeInEnabled
        ? 'Voice interruption is ON — speak anytime to interrupt or cancel'
        : 'Voice interruption is OFF — wait for AI speech to finish before speaking',
    },
    {
      key: 'keepScreenAwake' as const,
      label: 'Keep Screen Awake During Voice & Agent Tasks',
      desc: 'Uses Screen Wake Lock to prevent mobile OS sleep from interrupting active voice sessions or ongoing tasks. Auto-releases when idle.',
      checked: keepScreenAwake,
      title: keepScreenAwake
        ? 'Screen Wake Lock enabled during active voice and agent tasks'
        : 'Screen Wake Lock disabled',
    },
  ];

  return (
    <section
      className="iwvs-root"
      aria-label="Assistant voice and speaking style"
      data-theme={isDark ? 'dark' : 'light'}
    >
      <style>{`
        .iwvs-root,
        .iwvs-root *,
        .iwvs-root *::before,
        .iwvs-root *::after,
        .iwvs-sheet-scrim,
        .iwvs-sheet-scrim * {
          box-sizing: border-box;
        }
        .iwvs-root {
          --vs-surface: var(--hig-surface, #ffffff);
          --vs-surface-2: var(--hig-surface-secondary, #f5f5f7);
          --vs-fill: var(--hig-fill-secondary, rgba(118, 118, 128, 0.14));
          --vs-fill-soft: var(--hig-fill-tertiary, rgba(118, 118, 128, 0.09));
          --vs-sep: var(--hig-separator, rgba(60, 60, 67, 0.16));
          --vs-label: var(--hig-label, #1d1d1f);
          --vs-label-2: var(--hig-label-secondary, #6e6e73);
          --vs-label-3: var(--hig-label-tertiary, #8e8e93);
          --vs-tint: var(--hig-tint, #18181b);
          --vs-tint-fg: var(--hig-tint-fg, #ffffff);
          --vs-tint-soft: var(--hig-tint-soft, rgba(24, 24, 27, 0.08));
          --vs-tint-border: var(--hig-tint-border, rgba(24, 24, 27, 0.24));
          --vs-green: var(--hig-green, #34c759);

          display: flex;
          flex-direction: column;
          gap: 20px;
          color: var(--vs-label);
          font-family: var(--iw-font-sans, -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
          -webkit-font-smoothing: antialiased;
        }
        .iwvs-root[data-theme="dark"] {
          --vs-surface: var(--hig-surface, #1c1c1e);
          --vs-surface-2: var(--hig-surface-secondary, #2c2c2e);
          --vs-fill: var(--hig-fill-secondary, rgba(118, 118, 128, 0.24));
          --vs-fill-soft: var(--hig-fill-tertiary, rgba(118, 118, 128, 0.16));
          --vs-sep: var(--hig-separator, rgba(84, 84, 88, 0.48));
          --vs-label: var(--hig-label, #f5f5f7);
          --vs-label-2: var(--hig-label-secondary, #a1a1a6);
          --vs-label-3: var(--hig-label-tertiary, #8e8e93);
          --vs-green: var(--hig-green, #30d158);
        }

        .iwvs-header {
          display: flex;
          align-items: flex-start;
          justify-content: space-between;
          gap: 12px;
          flex-wrap: wrap;
          padding: 2px 2px 0;
        }
        .iwvs-title {
          margin: 0;
          font-size: 20px;
          font-weight: 660;
          letter-spacing: -0.025em;
          color: var(--vs-label);
          line-height: 1.2;
        }
        .iwvs-subtitle {
          margin-top: 3px;
          font-size: 13.5px;
          color: var(--vs-label-2);
          line-height: 1.4;
        }
        .iwvs-active-pill {
          display: inline-flex;
          align-items: center;
          gap: 7px;
          padding: 5px 12px;
          border-radius: 9999px;
          background: var(--vs-surface);
          border: 1px solid var(--vs-sep);
          box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
          font-size: 12.5px;
          font-weight: 580;
          color: var(--vs-label);
          text-transform: capitalize;
          white-space: nowrap;
        }
        .iwvs-active-dot {
          width: 7px;
          height: 7px;
          border-radius: 9999px;
          background: var(--vs-tint);
          flex-shrink: 0;
        }

        .iwvs-section {
          display: flex;
          flex-direction: column;
          gap: 8px;
        }
        .iwvs-section-label {
          font-size: 11.5px;
          font-weight: 640;
          text-transform: uppercase;
          letter-spacing: 0.045em;
          color: var(--vs-label-3);
          padding: 0 6px;
        }

        /* Apple HIG Sliding Pill Segmented Control */
        .iwvs-seg {
          position: relative;
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          padding: 3px;
          border-radius: 9999px;
          background: var(--vs-fill);
          user-select: none;
          -webkit-tap-highlight-color: transparent;
        }
        .iwvs-seg-thumb {
          position: absolute;
          top: 3px;
          bottom: 3px;
          left: 3px;
          width: calc((100% - 6px) / 2);
          border-radius: 9999px;
          background: var(--vs-surface);
          box-shadow: 0 1.5px 5px rgba(0, 0, 0, 0.12), 0 0.5px 1px rgba(0, 0, 0, 0.06);
          transform: translateX(calc(var(--seg-idx, 0) * 100%));
          transition: transform 260ms cubic-bezier(0.32, 0.72, 0, 1);
          pointer-events: none;
        }
        .iwvs-seg-btn {
          position: relative;
          z-index: 1;
          min-height: 36px;
          padding: 0 12px;
          border: none;
          border-radius: 9999px;
          background: transparent;
          color: var(--vs-label-2);
          font-family: inherit;
          font-size: 13px;
          font-weight: 600;
          letter-spacing: -0.012em;
          cursor: pointer;
          transition: color 180ms ease;
        }
        .iwvs-seg-btn[data-active="true"] {
          color: var(--vs-label);
        }

        /* Voice Selection Grid (Desktop 2x2 elevated tiles; Mobile inset-grouped list) */
        .iwvs-voice-grid {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 10px;
          margin-top: 2px;
        }
        .iwvs-voice-tile {
          text-align: left;
          padding: 13px 15px;
          border-radius: 15px;
          background: var(--vs-surface);
          border: 1px solid var(--vs-sep);
          box-shadow: 0 1px 2px rgba(0, 0, 0, 0.03);
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          transition: border-color 160ms ease, background 160ms ease, box-shadow 160ms ease, transform 120ms ease;
          -webkit-tap-highlight-color: transparent;
        }
        .iwvs-voice-tile:hover {
          background: var(--vs-surface-2);
        }
        .iwvs-voice-tile:active {
          transform: scale(0.988);
        }
        .iwvs-voice-tile[data-active="true"] {
          background: var(--vs-tint-soft);
          border-color: var(--vs-tint-border);
          box-shadow: 0 0 0 1px var(--vs-tint-border);
        }
        .iwvs-voice-name {
          font-size: 14.5px;
          font-weight: 640;
          letter-spacing: -0.016em;
          color: var(--vs-label);
          line-height: 1.25;
        }
        .iwvs-voice-tagline {
          font-size: 12.5px;
          color: var(--vs-label-2);
          margin-top: 2px;
          line-height: 1.35;
        }
        .iwvs-check-circle {
          width: 22px;
          height: 22px;
          border-radius: 9999px;
          background: var(--vs-tint);
          color: var(--vs-tint-fg);
          display: inline-flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
          box-shadow: 0 2px 6px rgba(15, 23, 42, 0.18);
        }
        .iwvs-check-empty {
          width: 22px;
          height: 22px;
          border-radius: 9999px;
          border: 1.5px solid var(--vs-sep);
          flex-shrink: 0;
          opacity: 0.65;
        }

        /* Apple HIG Inset-Grouped Surface Card */
        .iwvs-group {
          border-radius: 16px;
          background: var(--vs-surface);
          border: 1px solid var(--vs-sep);
          box-shadow: 0 1px 3px rgba(0, 0, 0, 0.03);
        }
        .iwvs-group-clip {
          overflow: hidden;
        }

        .iwvs-row-anchor {
          position: relative;
          border-bottom: 1px solid var(--vs-sep);
        }
        .iwvs-row-anchor[data-last="true"] {
          border-bottom: none;
        }
        .iwvs-picker-row {
          width: 100%;
          min-height: 58px;
          padding: 11px 16px;
          border: none;
          background: transparent;
          color: var(--vs-label);
          font-family: inherit;
          text-align: left;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 14px;
          cursor: pointer;
          transition: background 140ms ease;
          -webkit-tap-highlight-color: transparent;
        }
        .iwvs-row-anchor:first-child .iwvs-picker-row {
          border-radius: 15px 15px 0 0;
        }
        .iwvs-picker-row:hover {
          background: var(--vs-fill-soft);
        }
        .iwvs-picker-left {
          min-width: 0;
          flex: 1;
        }
        .iwvs-row-title {
          font-size: 14px;
          font-weight: 600;
          letter-spacing: -0.012em;
          color: var(--vs-label);
          line-height: 1.25;
        }
        .iwvs-row-sub {
          font-size: 12.5px;
          color: var(--vs-label-2);
          margin-top: 2px;
          line-height: 1.38;
        }
        .iwvs-picker-right {
          display: inline-flex;
          align-items: center;
          gap: 7px;
          flex-shrink: 0;
          max-width: 52%;
        }
        .iwvs-picker-value {
          font-size: 13.5px;
          font-weight: 560;
          color: var(--vs-label-2);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        /* Translucent macOS/iOS Pop-Up Menu */
        .iwvs-popover {
          position: absolute;
          top: calc(100% + 6px);
          right: 12px;
          width: min(340px, calc(100% - 24px));
          z-index: 60;
          border-radius: 16px;
          background: var(--vs-surface);
          border: 1px solid var(--vs-sep);
          box-shadow: 0 20px 50px rgba(0, 0, 0, 0.2), 0 4px 12px rgba(0, 0, 0, 0.08);
          backdrop-filter: blur(28px) saturate(180%);
          -webkit-backdrop-filter: blur(28px) saturate(180%);
          overflow: hidden;
          transform-origin: top right;
          animation: iwvsPopIn 170ms cubic-bezier(0.32, 0.72, 0, 1);
        }
        @keyframes iwvsPopIn {
          from { opacity: 0; transform: translateY(-5px) scale(0.975); }
          to { opacity: 1; transform: translateY(0) scale(1); }
        }
        .iwvs-menu-item {
          width: 100%;
          min-height: 48px;
          padding: 9px 14px;
          border: none;
          border-bottom: 1px solid var(--vs-sep);
          background: transparent;
          color: var(--vs-label);
          font-family: inherit;
          text-align: left;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          cursor: pointer;
          transition: background 120ms ease;
        }
        .iwvs-menu-item:last-child {
          border-bottom: none;
        }
        .iwvs-menu-item:hover {
          background: var(--vs-fill-soft);
        }
        .iwvs-menu-item[data-active="true"] {
          background: var(--vs-tint-soft);
        }
        .iwvs-menu-item-mobile {
          min-height: 56px;
          padding: 11px 15px;
        }
        .iwvs-menu-item-text {
          min-width: 0;
          flex: 1;
        }
        .iwvs-menu-item-label {
          font-size: 13.5px;
          font-weight: 600;
          color: var(--vs-label);
          line-height: 1.25;
        }
        .iwvs-menu-item-sub {
          font-size: 12px;
          color: var(--vs-label-2);
          margin-top: 2px;
          line-height: 1.3;
        }

        /* Inset-Grouped Custom Persona Input Cell */
        .iwvs-input-cell {
          padding: 11px 16px 13px;
          border-radius: 0 0 15px 15px;
          transition: background 140ms ease, box-shadow 140ms ease;
        }
        .iwvs-input-cell:focus-within {
          background: var(--vs-fill-soft);
          box-shadow: inset 0 0 0 1.5px var(--vs-tint);
        }
        .iwvs-input-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          margin-bottom: 4px;
        }
        .iwvs-input-opt {
          font-size: 11.5px;
          color: var(--vs-label-3);
          font-weight: 500;
        }
        .iwvs-text-input {
          width: 100%;
          min-width: 0;
          border: none;
          outline: none;
          background: transparent;
          color: var(--vs-label);
          font-family: inherit;
          font-size: 14px;
          font-weight: 480;
          line-height: 1.4;
          padding: 2px 0;
        }
        .iwvs-text-input::placeholder {
          color: var(--vs-label-3);
        }

        /* Unified Inset-Grouped Audio & Session Toggle List */
        .iwvs-toggle-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 16px;
          padding: 13px 16px;
          border-bottom: 1px solid var(--vs-sep);
        }
        .iwvs-toggle-row:last-child {
          border-bottom: none;
        }
        .iwvs-toggle-text {
          flex: 1;
          min-width: 0;
        }

        /* Authentic 51x31 Apple HIG UISwitch */
        .iwvs-switch {
          position: relative;
          width: 51px;
          height: 31px;
          border-radius: 9999px;
          border: none;
          padding: 0;
          background: var(--vs-fill);
          cursor: pointer;
          flex-shrink: 0;
          transition: background-color 220ms cubic-bezier(0.32, 0.72, 0, 1);
          -webkit-tap-highlight-color: transparent;
        }
        .iwvs-switch[aria-checked="true"] {
          background: var(--vs-green);
        }
        .iwvs-switch-knob {
          position: absolute;
          top: 2px;
          left: 2px;
          width: 27px;
          height: 27px;
          border-radius: 9999px;
          background: #ffffff;
          box-shadow: 0 3px 8px rgba(0, 0, 0, 0.16), 0 1px 1px rgba(0, 0, 0, 0.12);
          transform: translateX(0);
          transition: transform 240ms cubic-bezier(0.32, 0.72, 0, 1);
        }
        .iwvs-switch[aria-checked="true"] .iwvs-switch-knob {
          transform: translateX(20px);
        }

        /* Clean Footer Bar */
        .iwvs-footer {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          flex-wrap: wrap;
          padding: 2px 2px 0;
        }
        .iwvs-footer-hint {
          font-size: 12.5px;
          color: var(--vs-label-3);
          flex: 1;
          min-width: 200px;
          line-height: 1.45;
        }
        .iwvs-footer-actions {
          display: flex;
          align-items: center;
          gap: 8px;
          flex-wrap: wrap;
        }
        .iwvs-btn-secondary {
          min-height: 40px;
          padding: 0 18px;
          border-radius: 9999px;
          border: 1px solid var(--vs-sep);
          background: var(--vs-surface);
          color: var(--vs-label);
          font-family: inherit;
          font-size: 13.5px;
          font-weight: 580;
          cursor: pointer;
          transition: background 140ms ease, transform 120ms ease;
        }
        .iwvs-btn-secondary:hover:not(:disabled) {
          background: var(--vs-surface-2);
        }
        .iwvs-btn-secondary:active:not(:disabled) {
          transform: scale(0.97);
        }
        .iwvs-btn-primary {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 7px;
          min-height: 40px;
          padding: 0 20px;
          border-radius: 9999px;
          border: none;
          background: var(--vs-tint);
          color: var(--vs-tint-fg);
          font-family: inherit;
          font-size: 13.5px;
          font-weight: 620;
          letter-spacing: -0.012em;
          box-shadow: var(--hig-tint-shadow, 0 4px 14px rgba(15, 23, 42, 0.16));
          cursor: pointer;
          transition: filter 140ms ease, transform 120ms ease, opacity 140ms ease;
        }
        .iwvs-btn-primary:hover:not(:disabled) {
          filter: brightness(1.06);
        }
        .iwvs-btn-primary:active:not(:disabled) {
          transform: scale(0.97);
        }
        .iwvs-btn-primary:disabled,
        .iwvs-btn-secondary:disabled {
          opacity: 0.56;
          cursor: wait;
        }

        /* Mobile Bottom Sheet Styles */
        .iwvs-sheet-scrim {
          position: fixed;
          inset: 0;
          z-index: 1250;
          background: rgba(0, 0, 0, 0.52);
          backdrop-filter: blur(10px);
          -webkit-backdrop-filter: blur(10px);
          display: flex;
          align-items: flex-end;
          justify-content: center;
          font-family: var(--iw-font-sans, -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif);
        }
        .iwvs-sheet {
          width: 100%;
          max-height: 80dvh;
          display: flex;
          flex-direction: column;
          border-radius: 24px 24px 0 0;
          background: var(--hig-surface, #ffffff);
          border-top: 1px solid var(--hig-separator, rgba(60, 60, 67, 0.2));
          color: var(--hig-label, #1d1d1f);
          overflow: hidden;
          animation: iwvsSheetUp 250ms cubic-bezier(0.32, 0.72, 0, 1);
        }
        @keyframes iwvsSheetUp {
          from { transform: translateY(100%); }
          to { transform: translateY(0); }
        }
        .iwvs-sheet-grabber-wrap {
          display: flex;
          justify-content: center;
          padding: 8px 0 4px;
        }
        .iwvs-sheet-grabber {
          width: 36px;
          height: 4.5px;
          border-radius: 9999px;
          background: var(--hig-fill-secondary, rgba(142, 142, 147, 0.4));
        }
        .iwvs-sheet-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 6px 18px 12px;
          border-bottom: 1px solid var(--hig-separator, rgba(60, 60, 67, 0.16));
        }
        .iwvs-sheet-title {
          font-size: 16.5px;
          font-weight: 660;
          letter-spacing: -0.02em;
        }
        .iwvs-sheet-close {
          width: 32px;
          height: 32px;
          border-radius: 9999px;
          border: none;
          background: var(--hig-fill-secondary, rgba(118, 118, 128, 0.2));
          color: var(--hig-label-secondary, #6e6e73);
          display: inline-flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
        }
        .iwvs-sheet-body {
          padding: 14px 16px calc(18px + env(safe-area-inset-bottom, 0px));
          overflow-y: auto;
        }
        .iwvs-sheet-group {
          border-radius: 15px;
          background: var(--hig-surface-secondary, #f5f5f7);
          border: 1px solid var(--hig-separator, rgba(60, 60, 67, 0.16));
          overflow: hidden;
        }

        @media (max-width: 600px) {
          .iwvs-title {
            font-size: 18px;
          }
          .iwvs-seg-btn {
            min-height: 40px;
            font-size: 13.5px;
          }
          .iwvs-voice-grid {
            grid-template-columns: 1fr;
            gap: 0;
            border-radius: 16px;
            background: var(--vs-surface);
            border: 1px solid var(--vs-sep);
            overflow: hidden;
          }
          .iwvs-voice-tile {
            border: none;
            border-radius: 0;
            border-bottom: 1px solid var(--vs-sep);
            box-shadow: none;
            min-height: 58px;
          }
          .iwvs-voice-tile:last-child {
            border-bottom: none;
          }
          .iwvs-voice-tile[data-active="true"] {
            box-shadow: none;
          }
          .iwvs-text-input {
            font-size: 16px;
          }
          .iwvs-footer-actions {
            width: 100%;
          }
          .iwvs-btn-secondary,
          .iwvs-btn-primary {
            min-height: 44px;
            flex: 1;
          }
        }
        @media (prefers-reduced-motion: reduce) {
          .iwvs-seg-thumb,
          .iwvs-switch,
          .iwvs-switch-knob,
          .iwvs-popover,
          .iwvs-sheet {
            transition: none !important;
            animation: none !important;
          }
        }
      `}</style>

      {/* Header */}
      <div className="iwvs-header">
        <div>
          <h2 className="iwvs-title">Assistant Voice &amp; Speaking Style</h2>
          <div className="iwvs-subtitle">
            Pick how your assistant sounds and speaks with you.
          </div>
        </div>
        <span className="iwvs-active-pill">
          <span className="iwvs-active-dot" aria-hidden="true" />
          <span>
            {voicePersona.voiceName} · {voicePersona.gender}
          </span>
        </span>
      </div>

      {/* Section 1: Voice Selection */}
      <div className="iwvs-section">
        <span className="iwvs-section-label">Voice</span>

        <div
          className="iwvs-seg"
          role="tablist"
          aria-label="Voice category"
          style={{ '--seg-idx': genderIdx } as React.CSSProperties}
        >
          <span className="iwvs-seg-thumb" aria-hidden="true" />
          {(['feminine', 'masculine'] as const).map((g) => {
            const selected = voicePersona.gender === g;
            return (
              <button
                key={g}
                type="button"
                role="tab"
                aria-selected={selected}
                className="iwvs-seg-btn"
                data-active={selected ? 'true' : 'false'}
                onClick={() => {
                  const currentEntry = voiceOptions.find(
                    (v) => v.voiceName === voicePersona.voiceName
                  );
                  const nextVoice: UserVoicePersonaClient['voiceName'] =
                    currentEntry && currentEntry.gender === g
                      ? voicePersona.voiceName
                      : g === 'masculine'
                        ? 'Charon'
                        : 'Aoede';
                  onChangeVoicePersona(
                    { ...voicePersona, gender: g, voiceName: nextVoice },
                    true
                  );
                }}
              >
                {g === 'masculine' ? 'Masculine' : 'Feminine'}
              </button>
            );
          })}
        </div>

        <div className="iwvs-voice-grid" role="radiogroup" aria-label="Assistant voice">
          {activeVoices.map((opt) => {
            const active = voicePersona.voiceName === opt.voiceName;
            return (
              <button
                key={opt.voiceName}
                type="button"
                role="radio"
                aria-checked={active}
                className="iwvs-voice-tile"
                data-active={active ? 'true' : 'false'}
                onClick={() =>
                  onChangeVoicePersona(
                    { ...voicePersona, gender: opt.gender, voiceName: opt.voiceName },
                    true
                  )
                }
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="iwvs-voice-name">{opt.label}</div>
                  <div className="iwvs-voice-tagline">{opt.tagline}</div>
                </div>
                {active ? (
                  <span className="iwvs-check-circle" aria-hidden="true">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  </span>
                ) : (
                  <span className="iwvs-check-empty" aria-hidden="true" />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Section 2: Speaking Style (Cohesive Inset-Grouped Card — zero raw <select>) */}
      <div className="iwvs-section">
        <span className="iwvs-section-label">Speaking Style</span>
        <div className="iwvs-group">
          <AppleOptionPickerRow
            label="Diction & Delivery"
            valueLabel={activeDiction.label}
            valueSubtitle={activeDiction.tagline}
            choices={dictionOptions.map((d) => ({
              id: d.id,
              label: d.label,
              subtitle: d.tagline,
            }))}
            selectedId={voicePersona.diction}
            onSelect={(id) =>
              onChangeVoicePersona(
                { ...voicePersona, diction: id as DictionStyleChoice },
                true
              )
            }
            sheetTitle="Diction & Delivery"
            isMobile={isMobile}
          />

          <AppleOptionPickerRow
            label="English Accent"
            valueLabel={activeAccent.label}
            valueSubtitle={ACCENT_SUBTITLES[activeAccent.id]}
            choices={accentOptions.map((a) => ({
              id: a.id,
              label: a.label,
              subtitle: ACCENT_SUBTITLES[a.id],
            }))}
            selectedId={voicePersona.accentLocale}
            onSelect={(id) =>
              onChangeVoicePersona(
                { ...voicePersona, accentLocale: id as AccentLocaleChoice },
                true
              )
            }
            sheetTitle="English Accent"
            isMobile={isMobile}
          />

          <div className="iwvs-input-cell">
            <div className="iwvs-input-head">
              <label className="iwvs-row-title" htmlFor="iwvs-custom-persona">
                Custom Persona &amp; Tone
              </label>
              <span className="iwvs-input-opt">Optional</span>
            </div>
            <input
              id="iwvs-custom-persona"
              type="text"
              maxLength={320}
              value={voicePersona.customPersona}
              onChange={(e) => onChangeCustomPersona(e.target.value)}
              onBlur={onBlurCustomPersona}
              placeholder="e.g. Address me as Chief, speak with crisp private-banker diction"
              className="iwvs-text-input"
            />
          </div>
        </div>
      </div>

      {/* Section 3: Audio & Session Behavior (Unified Inset-Grouped Toggle List) */}
      <div className="iwvs-section">
        <span className="iwvs-section-label">Audio &amp; Session</span>
        <div className="iwvs-group iwvs-group-clip">
          {toggleItems.map((item) => (
            <div key={item.key} className="iwvs-toggle-row">
              <div className="iwvs-toggle-text">
                <div className="iwvs-row-title">{item.label}</div>
                <div className="iwvs-row-sub">{item.desc}</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={item.checked}
                aria-label={item.label}
                title={item.title}
                className="iwvs-switch"
                onClick={() => onToggleSetting(item.key)}
              >
                <span className="iwvs-switch-knob" aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Footer Actions */}
      <div className="iwvs-footer">
        <span className="iwvs-footer-hint">
          {voicePersonaStatus ||
            'Or say hands-free in Studio: "Switch to a masculine executive voice"'}
        </span>
        <div className="iwvs-footer-actions">
          <button
            type="button"
            disabled={savingVoicePersona}
            className="iwvs-btn-secondary"
            onClick={() => onSave(false)}
          >
            Save
          </button>
          <button
            type="button"
            disabled={savingVoicePersona}
            className="iwvs-btn-primary"
            onClick={() => onSave(true)}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.3"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
              <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
              <line x1="12" x2="12" y1="19" y2="22" />
            </svg>
            <span>{savingVoicePersona ? 'Saving…' : 'Save & Hear Live'}</span>
          </button>
        </div>
      </div>
    </section>
  );
}
