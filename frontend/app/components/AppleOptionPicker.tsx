'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface ApplePickerOption {
  value: string;
  label: string;
  subtitle?: string;
  /** Optional leading icon/emblem rendered inside both the trigger and option rows. */
  icon?: React.ReactNode;
  /** Optional trailing metadata (e.g. balance, price, chain tag). */
  trailing?: React.ReactNode;
  disabled?: boolean;
}

export interface AppleOptionPickerProps {
  value: string;
  options: readonly ApplePickerOption[];
  onChange: (value: string) => void;
  /** Accessible label & mobile sheet title. */
  title?: string;
  placeholder?: string;
  disabled?: boolean;
  /** Show instant search bar (auto-enabled when `options.length >= 8`). */
  searchable?: boolean;
  searchPlaceholder?: string;
  /** Visual trigger style: `field` (boxed form input), `inline` (borderless inset-grouped cell), `pill` (compact capsule). */
  variant?: 'field' | 'inline' | 'pill';
  /** Popover horizontal alignment on desktop. */
  align?: 'left' | 'right';
  id?: string;
  className?: string;
  style?: React.CSSProperties;
  ariaLabel?: string;
}

/**
 * Reusable Apple HIG Pop-Up Menu (Desktop) / Native iOS Bottom Sheet (Mobile).
 * Drop-in replacement for browser-native `<select>` across the entire application.
 * - Zero jagged OS dropdown chrome
 * - Translucent glass popover anchored cleanly via portal so parent `overflow: hidden` never clips it
 * - Automatic search when `options.length >= 8` (ideal for Nigerian banks, token lists, 24h schedules)
 * - Full Escape / outside-click / backdrop dismissal + `16px` mobile inputs to prevent iOS zoom
 */
export default function AppleOptionPicker({
  value,
  options,
  onChange,
  title = 'Select Option',
  placeholder = 'Select…',
  disabled = false,
  searchable,
  searchPlaceholder = 'Search…',
  variant = 'field',
  align = 'left',
  id,
  className,
  style,
  ariaLabel,
}: AppleOptionPickerProps) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState(false);
  const [search, setSearch] = useState('');
  const [menuPos, setMenuPos] = useState<{
    top: number;
    left: number;
    width: number;
    openUp: boolean;
  } | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setMounted(true);
    const check = () => setIsMobileViewport(window.innerWidth <= 600);
    check();
    window.addEventListener('resize', check);
    return () => window.removeEventListener('resize', check);
  }, []);

  const showSearch = searchable ?? options.length >= 8;

  const selectedOption = useMemo(
    () => options.find((o) => o.value === value) || null,
    [options, value]
  );

  const filteredOptions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => {
      const hay = `${o.label} ${o.subtitle || ''} ${o.value}`.toLowerCase();
      return hay.includes(q);
    });
  }, [options, search]);

  useEffect(() => {
    if (!open) return;
    setSearch('');

    const updatePosition = () => {
      const el = triggerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const desiredWidth = Math.max(rect.width, 232);
      const maxWidth = Math.min(360, window.innerWidth - 24);
      const width = Math.min(desiredWidth, maxWidth);
      const spaceBelow = window.innerHeight - rect.bottom;
      const openUp = spaceBelow < 240 && rect.top > spaceBelow;
      let left = align === 'right' ? rect.right - width : rect.left;
      left = Math.max(12, Math.min(left, window.innerWidth - width - 12));
      const top = openUp ? Math.max(12, rect.top - 6) : rect.bottom + 6;
      setMenuPos({ top, left, width, openUp });
    };

    if (!isMobileViewport) {
      updatePosition();
      window.addEventListener('resize', updatePosition);
      window.addEventListener('scroll', updatePosition, true);
    }

    const prevOverflow = isMobileViewport ? document.body.style.overflow : '';
    if (isMobileViewport) document.body.style.overflow = 'hidden';

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      setOpen(false);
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
      if (!isMobileViewport) {
        window.removeEventListener('resize', updatePosition);
        window.removeEventListener('scroll', updatePosition, true);
      }
      if (isMobileViewport) document.body.style.overflow = prevOverflow;
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, isMobileViewport, align]);

  const baseTriggerStyle: React.CSSProperties =
    variant === 'inline'
      ? {
          width: '100%',
          minHeight: 30,
          padding: '2px 0',
          border: 'none',
          background: 'transparent',
          color: selectedOption ? 'var(--hig-label)' : 'var(--hig-label-tertiary)',
          fontFamily: 'inherit',
          fontSize: isMobileViewport ? 16 : 14,
          fontWeight: 540,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          textAlign: 'left',
          cursor: disabled ? 'not-allowed' : 'pointer',
          opacity: disabled ? 0.55 : 1,
        }
      : variant === 'pill'
        ? {
            minHeight: isMobileViewport ? 36 : 32,
            padding: '0 12px',
            borderRadius: 9999,
            border: '1px solid var(--hig-separator)',
            background: 'var(--hig-fill-tertiary)',
            color: 'var(--hig-label)',
            fontFamily: 'inherit',
            fontSize: 12.5,
            fontWeight: 580,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 7,
            textAlign: 'left',
            cursor: disabled ? 'not-allowed' : 'pointer',
            opacity: disabled ? 0.55 : 1,
            whiteSpace: 'nowrap',
          }
        : {
            width: '100%',
            minHeight: isMobileViewport ? 44 : 38,
            padding: '6px 12px',
            borderRadius: 11,
            border: `1px solid ${open ? 'var(--hig-tint)' : 'var(--hig-separator)'}`,
            background: 'var(--hig-surface-secondary)',
            color: selectedOption ? 'var(--hig-label)' : 'var(--hig-label-tertiary)',
            fontFamily: 'inherit',
            fontSize: isMobileViewport ? 16 : 13.5,
            fontWeight: 540,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            textAlign: 'left',
            cursor: disabled ? 'not-allowed' : 'pointer',
            opacity: disabled ? 0.55 : 1,
            transition: 'border-color 140ms ease, background 140ms ease',
          };

  const renderOptionsList = (mobile: boolean) => (
    <>
      {showSearch && (
        <div
          style={{
            padding: mobile ? '0 0 10px' : '8px 10px',
            borderBottom: mobile ? 'none' : '1px solid var(--hig-separator)',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 7,
              minHeight: mobile ? 42 : 34,
              padding: '0 10px',
              borderRadius: 10,
              background: 'var(--hig-surface-secondary)',
              border: '1px solid var(--hig-separator)',
            }}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="var(--hig-label-tertiary)"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              style={{ flexShrink: 0 }}
            >
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
            <input
              ref={searchInputRef}
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={searchPlaceholder}
              autoFocus={!mobile}
              style={{
                flex: 1,
                minWidth: 0,
                border: 'none',
                outline: 'none',
                background: 'transparent',
                color: 'var(--hig-label)',
                fontFamily: 'inherit',
                fontSize: mobile ? 16 : 13,
              }}
            />
          </div>
        </div>
      )}

      <div
        role="listbox"
        aria-label={ariaLabel || title}
        style={{
          overflowY: 'auto',
          maxHeight: mobile ? '58dvh' : 288,
          overscrollBehavior: 'contain',
          ...(mobile
            ? {
                borderRadius: 15,
                background: 'var(--hig-surface-secondary)',
                border: '1px solid var(--hig-separator)',
                overflow: 'hidden auto',
              }
            : {}),
        }}
      >
        {filteredOptions.length === 0 ? (
          <div
            style={{
              padding: '22px 14px',
              textAlign: 'center',
              fontSize: 13,
              color: 'var(--hig-label-secondary)',
            }}
          >
            No matches found
          </div>
        ) : (
          filteredOptions.map((opt, idx) => {
            const active = opt.value === value;
            return (
              <button
                key={`${opt.value}-${idx}`}
                type="button"
                role="option"
                aria-selected={active}
                disabled={opt.disabled}
                onClick={() => {
                  if (opt.disabled) return;
                  onChange(opt.value);
                  setOpen(false);
                }}
                style={{
                  width: '100%',
                  minHeight: mobile ? 52 : 42,
                  padding: mobile ? '10px 14px' : '8px 12px',
                  border: 'none',
                  borderTop: idx > 0 ? '1px solid var(--hig-separator)' : 'none',
                  background: active ? 'var(--hig-tint-soft)' : 'transparent',
                  color: 'var(--hig-label)',
                  fontFamily: 'inherit',
                  textAlign: 'left',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  cursor: opt.disabled ? 'not-allowed' : 'pointer',
                  opacity: opt.disabled ? 0.45 : 1,
                }}
              >
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 9,
                    minWidth: 0,
                    flex: 1,
                  }}
                >
                  {opt.icon && <span style={{ flexShrink: 0, display: 'inline-flex' }}>{opt.icon}</span>}
                  <span style={{ minWidth: 0, flex: 1 }}>
                    <span
                      style={{
                        display: 'block',
                        fontSize: mobile ? 14.5 : 13,
                        fontWeight: active ? 640 : 540,
                        color: 'var(--hig-label)',
                        lineHeight: 1.25,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {opt.label}
                    </span>
                    {opt.subtitle && (
                      <span
                        style={{
                          display: 'block',
                          fontSize: 11.5,
                          color: 'var(--hig-label-secondary)',
                          marginTop: 1.5,
                          lineHeight: 1.25,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {opt.subtitle}
                      </span>
                    )}
                  </span>
                </span>

                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, flexShrink: 0 }}>
                  {opt.trailing}
                  {active && (
                    <svg
                      width="15"
                      height="15"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="var(--hig-tint)"
                      strokeWidth="2.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  )}
                </span>
              </button>
            );
          })
        )}
      </div>
    </>
  );

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel || title}
        className={className}
        onClick={() => {
          if (!disabled) setOpen((v) => !v);
        }}
        style={{ ...baseTriggerStyle, ...style }}
      >
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 7,
            minWidth: 0,
            flex: 1,
          }}
        >
          {selectedOption?.icon && (
            <span style={{ flexShrink: 0, display: 'inline-flex' }}>{selectedOption.icon}</span>
          )}
          <span
            style={{
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {selectedOption ? selectedOption.label : placeholder}
          </span>
        </span>
        <svg
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="var(--hig-label-tertiary)"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          style={{ flexShrink: 0, opacity: 0.8 }}
        >
          <path d="m7 15 5 5 5-5" />
          <path d="m7 9 5-5 5 5" />
        </svg>
      </button>

      {open &&
        mounted &&
        createPortal(
          isMobileViewport ? (
            <div
              role="presentation"
              onClick={(e) => {
                if (e.target === e.currentTarget) setOpen(false);
              }}
              style={{
                position: 'fixed',
                inset: 0,
                zIndex: 1400,
                background: 'rgba(0, 0, 0, 0.52)',
                backdropFilter: 'blur(10px)',
                WebkitBackdropFilter: 'blur(10px)',
                display: 'flex',
                alignItems: 'flex-end',
                justifyContent: 'center',
                fontFamily: 'var(--iw-font-sans)',
              }}
            >
              <div
                ref={popoverRef}
                role="dialog"
                aria-modal="true"
                aria-label={title}
                onClick={(e) => e.stopPropagation()}
                style={{
                  width: '100%',
                  maxHeight: '82dvh',
                  display: 'flex',
                  flexDirection: 'column',
                  borderRadius: '24px 24px 0 0',
                  background: 'var(--hig-surface)',
                  borderTop: '1px solid var(--hig-separator)',
                  color: 'var(--hig-label)',
                  overflow: 'hidden',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'center', padding: '8px 0 4px' }}>
                  <div
                    style={{
                      width: 36,
                      height: 4.5,
                      borderRadius: 9999,
                      background: 'var(--hig-fill-secondary)',
                    }}
                  />
                </div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '6px 18px 12px',
                    borderBottom: '1px solid var(--hig-separator)',
                  }}
                >
                  <span style={{ fontSize: 16.5, fontWeight: 660, letterSpacing: '-0.02em' }}>
                    {title}
                  </span>
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    aria-label={`Close ${title}`}
                    style={{
                      width: 32,
                      height: 32,
                      borderRadius: 9999,
                      border: 'none',
                      background: 'var(--hig-fill-secondary)',
                      color: 'var(--hig-label-secondary)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round">
                      <path d="M18 6 6 18M6 6l12 12" />
                    </svg>
                  </button>
                </div>
                <div
                  style={{
                    padding: '12px 16px calc(18px + env(safe-area-inset-bottom, 0px))',
                    overflowY: 'auto',
                  }}
                >
                  {renderOptionsList(true)}
                </div>
              </div>
            </div>
          ) : (
            menuPos && (
              <div
                ref={popoverRef}
                style={{
                  position: 'fixed',
                  top: menuPos.top,
                  left: menuPos.left,
                  width: menuPos.width,
                  transform: menuPos.openUp ? 'translateY(-100%)' : 'none',
                  zIndex: 1400,
                  borderRadius: 15,
                  background: 'var(--hig-surface)',
                  border: '1px solid var(--hig-separator)',
                  boxShadow: 'var(--hig-shadow-sheet)',
                  backdropFilter: 'blur(28px) saturate(180%)',
                  WebkitBackdropFilter: 'blur(28px) saturate(180%)',
                  overflow: 'hidden',
                  fontFamily: 'var(--iw-font-sans)',
                  color: 'var(--hig-label)',
                }}
              >
                {renderOptionsList(false)}
              </div>
            )
          ),
          document.body
        )}
    </>
  );
}
