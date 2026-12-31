'use client';

import React from 'react';
import IWalletLogo from './IWalletLogo';

export interface ThemeBootScreenProps {
  label?: string;
  variant?: 'studio' | 'settings' | 'auth' | 'signout';
}

/**
 * Zero-flash, theme-responsive structural skeleton shimmer driven purely by
 * `--iw-*` CSS tokens set synchronously before hydration in `layout.tsx`.
 * Mirrors the real Studio, Settings, or Auth geometry while chunks or session
 * state finish loading — eliminating bare spinners and abrupt layout pops.
 */
export default function ThemeBootScreen({
  label,
  variant = 'studio',
}: ThemeBootScreenProps) {
  if (variant === 'signout') {
    return (
      <div
        role="status"
        aria-label={label || 'Signing out'}
        style={{
          minHeight: '100dvh',
          width: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 14,
          padding: '24px 16px',
          background: 'var(--hig-bg-grouped, #f5f5f7)',
          color: 'var(--hig-label, #1d1d1f)',
          fontFamily: 'var(--iw-font-sans)',
          boxSizing: 'border-box',
        }}
      >
        <style>{`
          @keyframes iwQuietSpin {
            from { transform: rotate(0deg); }
            to { transform: rotate(360deg); }
          }
        `}</style>
        <IWalletLogo variant="mark" size={28} title="iWallet" />
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 9,
            fontSize: 13.5,
            fontWeight: 540,
            color: 'var(--hig-label-secondary, #6e6e73)',
            letterSpacing: '-0.01em',
          }}
        >
          <span
            aria-hidden="true"
            style={{
              width: 15,
              height: 15,
              borderRadius: '50%',
              border: '1.8px solid var(--hig-separator-opaque, rgba(118, 118, 128, 0.35))',
              borderTopColor: 'var(--hig-tint, #18181b)',
              animation: 'iwQuietSpin 0.72s linear infinite',
              flexShrink: 0,
            }}
          />
          <span>{label || 'Signing out…'}</span>
        </div>
      </div>
    );
  }

  if (variant === 'auth') {
    return (
      <div
        role="status"
        aria-label={label || 'Loading sign-in'}
        style={{
          minHeight: '100dvh',
          width: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '24px 16px',
          background: 'var(--iw-bg, #ffffff)',
          boxSizing: 'border-box',
        }}
      >
        <div
          style={{
            width: '100%',
            maxWidth: 400,
            padding: 28,
            borderRadius: 18,
            border: '1px solid var(--iw-border, #e5e7eb)',
            background: 'var(--iw-surface, #f9fafb)',
            display: 'flex',
            flexDirection: 'column',
            gap: 18,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="iw-shimmer" style={{ width: 28, height: 28, borderRadius: 8 }} />
            <div className="iw-shimmer" style={{ width: 84, height: 14, borderRadius: 6 }} />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="iw-shimmer" style={{ width: '68%', height: 22, borderRadius: 7 }} />
            <div className="iw-shimmer" style={{ width: '92%', height: 12, borderRadius: 6 }} />
          </div>
          <div className="iw-shimmer" style={{ width: '100%', height: 46, borderRadius: 12 }} />
          <div className="iw-shimmer" style={{ width: '54%', height: 11, borderRadius: 6, margin: '0 auto' }} />
        </div>
      </div>
    );
  }

  if (variant === 'settings') {
    return (
      <div
        role="status"
        aria-label={label || 'Loading settings'}
        style={{
          minHeight: '100dvh',
          height: '100dvh',
          width: '100%',
          display: 'flex',
          background: 'var(--iw-canvas-wallpaper, #eae8e2)',
          overflow: 'hidden',
          boxSizing: 'border-box',
        }}
      >
        {/* Left Floating Liquid-Glass Settings Sidebar Skeleton */}
        <aside
          className="iw-boot-sidebar"
          style={{
            width: 336,
            height: '100%',
            padding: '12px 0 12px 12px',
            boxSizing: 'border-box',
            flexShrink: 0,
            display: 'flex',
          }}
        >
          <div
            style={{
              flex: 1,
              height: '100%',
              borderRadius: 22,
              background: 'var(--iw-glass-bg, rgba(255, 255, 255, 0.58))',
              border: '1px solid var(--iw-glass-border, rgba(255, 255, 255, 0.68))',
              boxShadow: 'var(--iw-glass-shadow)',
              padding: '12px 14px',
              display: 'flex',
              flexDirection: 'column',
              gap: 16,
              overflow: 'hidden',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', height: 40 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div className="iw-shimmer" style={{ width: 34, height: 34, borderRadius: '50%' }} />
                <div className="iw-shimmer" style={{ width: 82, height: 16, borderRadius: 6 }} />
              </div>
              <div className="iw-shimmer" style={{ width: 32, height: 32, borderRadius: '50%' }} />
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, padding: '8px 0' }}>
              <div className="iw-shimmer" style={{ width: 84, height: 84, borderRadius: '50%' }} />
              <div className="iw-shimmer" style={{ width: 112, height: 16, borderRadius: 6 }} />
              <div className="iw-shimmer" style={{ width: 148, height: 11, borderRadius: 6 }} />
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {[0, 1, 2, 3, 4, 5].map((i) => (
                <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '6px 8px' }}>
                  <div className="iw-shimmer" style={{ width: 20, height: 20, borderRadius: 6 }} />
                  <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div className="iw-shimmer" style={{ width: i % 2 === 0 ? '54%' : '66%', height: 13, borderRadius: 6 }} />
                    <div className="iw-shimmer" style={{ width: '78%', height: 10, borderRadius: 5 }} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </aside>

        {/* Right Floating Liquid-Glass Settings Pane Skeleton */}
        <div
          style={{
            flex: 1,
            minWidth: 0,
            height: '100%',
            padding: 12,
            boxSizing: 'border-box',
            display: 'flex',
          }}
        >
          <div
            style={{
              flex: 1,
              height: '100%',
              borderRadius: 22,
              background: 'var(--iw-glass-bg-strong, rgba(255, 255, 255, 0.72))',
              border: '1px solid var(--iw-glass-border, rgba(255, 255, 255, 0.68))',
              boxShadow: 'var(--iw-glass-shadow)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                height: 56,
                padding: '0 22px',
                borderBottom: '1px solid var(--iw-border, rgba(15,23,42,0.08))',
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                flexShrink: 0,
              }}
            >
              <div className="iw-shimmer" style={{ width: 92, height: 16, borderRadius: 6 }} />
              <div className="iw-shimmer" style={{ width: 112, height: 16, borderRadius: 6 }} />
            </div>

            <div
              style={{
                flex: 1,
                width: '100%',
                maxWidth: 760,
                margin: '0 auto',
                padding: '24px 20px',
                display: 'flex',
                flexDirection: 'column',
                gap: 16,
              }}
            >
              {[0, 1].map((card) => (
                <div
                  key={card}
                  style={{
                    borderRadius: 18,
                    border: '1px solid var(--iw-border, rgba(15,23,42,0.08))',
                    background: 'var(--iw-glass-bg, rgba(255,255,255,0.58))',
                    padding: 20,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 14,
                  }}
                >
                  <div className="iw-shimmer" style={{ width: card === 0 ? 140 : 168, height: 15, borderRadius: 6 }} />
                  {[0, 1, 2].map((row) => (
                    <div
                      key={row}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 16,
                      }}
                    >
                      <div className="iw-shimmer" style={{ width: 108, height: 12, borderRadius: 6 }} />
                      <div className="iw-shimmer" style={{ width: row === 0 ? 176 : 132, height: 13, borderRadius: 6 }} />
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-label={label || 'Loading iWallet Studio'}
      style={{
        minHeight: '100dvh',
        height: '100dvh',
        width: '100%',
        display: 'flex',
        flexDirection: 'row',
        background: 'var(--iw-canvas-wallpaper, #eae8e2)',
        overflow: 'hidden',
        boxSizing: 'border-box',
      }}
    >
      {/* Left Floating Liquid-Glass Sidebar Skeleton (≡ + Search + 2-Line Chat Rows + FAB) */}
      <aside
        className="iw-boot-sidebar"
        style={{
          width: 336,
          height: '100%',
          padding: '12px 0 12px 12px',
          boxSizing: 'border-box',
          flexShrink: 0,
          display: 'flex',
        }}
      >
        <div
          style={{
            position: 'relative',
            flex: 1,
            height: '100%',
            borderRadius: 22,
            background: 'var(--iw-glass-bg, rgba(255, 255, 255, 0.58))',
            border: '1px solid var(--iw-glass-border, rgba(255, 255, 255, 0.68))',
            boxShadow: 'var(--iw-glass-shadow)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          {/* Top Bar: ≡ + Search Pill */}
          <div style={{ height: 56, padding: '8px 12px', display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
            <div className="iw-shimmer" style={{ width: 38, height: 38, borderRadius: '50%', flexShrink: 0 }} />
            <div className="iw-shimmer" style={{ flex: 1, height: 38, borderRadius: 999 }} />
          </div>

          {/* 2-Line Conversation Rows (no circular monogram avatars) */}
          <div style={{ flex: 1, padding: '4px 10px 80px', display: 'flex', flexDirection: 'column', gap: 4 }}>
            {[
              { t: '66%', p: '88%', active: true },
              { t: '74%', p: '78%', active: false },
              { t: '58%', p: '84%', active: false },
              { t: '64%', p: '72%', active: false },
              { t: '52%', p: '82%', active: false },
              { t: '60%', p: '70%', active: false },
              { t: '48%', p: '76%', active: false },
            ].map((row, idx) => (
              <div
                key={idx}
                style={{
                  minHeight: 56,
                  padding: '10px 12px',
                  borderRadius: 11,
                  background: row.active ? 'var(--iw-shimmer-accent-base)' : 'transparent',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'center',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <div
                    className={row.active ? 'iw-shimmer-accent' : 'iw-shimmer'}
                    style={{ width: row.t, height: 13, borderRadius: 6 }}
                  />
                  <div
                    className={row.active ? 'iw-shimmer-accent' : 'iw-shimmer'}
                    style={{ width: 30, height: 10, borderRadius: 5 }}
                  />
                </div>
                <div
                  className={row.active ? 'iw-shimmer-accent' : 'iw-shimmer'}
                  style={{ width: row.p, height: 11, borderRadius: 5 }}
                />
              </div>
            ))}
          </div>

          {/* Bottom-Right Vermilion Compose FAB Shimmer */}
          <div
            className="iw-shimmer-accent"
            style={{
              position: 'absolute',
              right: 14,
              bottom: 14,
              width: 46,
              height: 46,
              borderRadius: '50%',
            }}
          />
        </div>
      </aside>

      {/* Center Full-Bleed Chat Column Skeleton */}
      <div
        style={{
          position: 'relative',
          flex: 1,
          minWidth: 0,
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {/* Floating Rounded Pill Header */}
        <div
          style={{
            position: 'absolute',
            top: 'calc(12px + env(safe-area-inset-top, 0px))',
            left: '50%',
            transform: 'translateX(-50%)',
            width: 'calc(100% - 36px)',
            maxWidth: 740,
            height: 52,
            borderRadius: 999,
            background: 'var(--iw-glass-bg, rgba(255, 255, 255, 0.58))',
            border: '1px solid var(--iw-glass-border, rgba(255, 255, 255, 0.68))',
            boxShadow: 'var(--iw-glass-shadow)',
            padding: '0 12px 0 18px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            zIndex: 10,
          }}
        >
          <div className="iw-shimmer" style={{ width: '38%', maxWidth: 180, minWidth: 72, height: 15, borderRadius: 7 }} />
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div className="iw-shimmer-accent" style={{ width: 72, height: 32, borderRadius: 999 }} />
            <div className="iw-shimmer" style={{ width: 32, height: 32, borderRadius: '50%' }} />
            <div className="iw-shimmer" style={{ width: 32, height: 32, borderRadius: '50%' }} />
          </div>
        </div>

        {/* Center Telegram-Style Bubble Stream Shimmer */}
        <div
          style={{
            flex: 1,
            width: '100%',
            maxWidth: 740,
            margin: '0 auto',
            padding: '86px 18px 132px',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            gap: 16,
            boxSizing: 'border-box',
          }}
        >
          {/* Floating Date Separator Pill */}
          <div style={{ alignSelf: 'center' }}>
            <div className="iw-shimmer" style={{ width: 106, height: 22, borderRadius: 999 }} />
          </div>

          {/* Outgoing Right Bubble */}
          <div
            style={{
              alignSelf: 'flex-end',
              width: '58%',
              maxWidth: 320,
              padding: '12px 14px',
              borderRadius: '18px 18px 4px 18px',
              background: 'var(--iw-bubble-out-bg, #ffefe9)',
              border: '1px solid var(--iw-bubble-out-border, var(--hig-tint-soft))',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div className="iw-shimmer" style={{ width: '92%', height: 12, borderRadius: 6 }} />
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
              <div className="iw-shimmer" style={{ width: '52%', height: 12, borderRadius: 6 }} />
              <div className="iw-shimmer" style={{ width: 30, height: 9, borderRadius: 4 }} />
            </div>
          </div>

          {/* Incoming Left Frosted Bubble */}
          <div
            style={{
              alignSelf: 'flex-start',
              width: '78%',
              maxWidth: 480,
              padding: '14px 16px',
              borderRadius: '18px 18px 18px 4px',
              background: 'var(--iw-bubble-in-bg, rgba(255, 255, 255, 0.88))',
              border: '1px solid var(--iw-glass-border, rgba(255, 255, 255, 0.68))',
              boxShadow: '0 2px 10px rgba(15, 23, 42, 0.05)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div className="iw-shimmer" style={{ width: '96%', height: 12.5, borderRadius: 6 }} />
            <div className="iw-shimmer" style={{ width: '88%', height: 12.5, borderRadius: 6 }} />
            <div className="iw-shimmer" style={{ width: '74%', height: 12.5, borderRadius: 6 }} />
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 2 }}>
              <div className="iw-shimmer" style={{ width: '38%', height: 11, borderRadius: 6 }} />
              <div className="iw-shimmer" style={{ width: 32, height: 9, borderRadius: 4 }} />
            </div>
          </div>

          {/* Second Outgoing Right Bubble */}
          <div
            style={{
              alignSelf: 'flex-end',
              width: '44%',
              maxWidth: 240,
              padding: '11px 14px',
              borderRadius: '18px 18px 4px 18px',
              background: 'var(--iw-bubble-out-bg, #ffefe9)',
              border: '1px solid var(--iw-bubble-out-border, var(--hig-tint-soft))',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <div className="iw-shimmer" style={{ width: '72%', height: 12, borderRadius: 6 }} />
            <div className="iw-shimmer" style={{ width: 28, height: 9, borderRadius: 4 }} />
          </div>
        </div>

        {/* Floating Two-Row Frosted Glass Composer Skeleton */}
        <div
          style={{
            position: 'absolute',
            left: '50%',
            bottom: 'calc(12px + env(safe-area-inset-bottom, 0px))',
            transform: 'translateX(-50%)',
            width: 'calc(100% - 36px)',
            maxWidth: 740,
            zIndex: 10,
          }}
        >
          <div
            style={{
              width: '100%',
              height: 66,
              borderRadius: 20,
              background: 'var(--iw-glass-bg-strong, rgba(255, 255, 255, 0.72))',
              border: '1px solid var(--iw-glass-border, rgba(255, 255, 255, 0.68))',
              boxShadow: 'var(--iw-glass-shadow)',
              padding: '9px 13px 7px',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
            }}
          >
            <div className="iw-shimmer" style={{ width: '46%', height: 12, borderRadius: 6 }} />
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div className="iw-shimmer" style={{ width: 26, height: 26, borderRadius: '50%' }} />
              <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <div className="iw-shimmer" style={{ width: 24, height: 24, borderRadius: '50%' }} />
                <div className="iw-shimmer" style={{ width: 26, height: 26, borderRadius: '50%' }} />
                <div className="iw-shimmer-accent" style={{ width: 28, height: 28, borderRadius: '50%' }} />
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Right Floating Liquid-Glass Live Wire Rail Skeleton */}
      <aside
        className="iw-boot-rail"
        style={{
          width: 280,
          height: '100%',
          padding: '12px 12px 12px 0',
          boxSizing: 'border-box',
          flexShrink: 0,
          display: 'flex',
        }}
      >
        <div
          style={{
            flex: 1,
            height: '100%',
            borderRadius: 22,
            background: 'var(--iw-glass-bg, rgba(255, 255, 255, 0.58))',
            border: '1px solid var(--iw-glass-border, rgba(255, 255, 255, 0.68))',
            boxShadow: 'var(--iw-glass-shadow)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              padding: '13px 14px 10px',
              borderBottom: '1px solid var(--iw-border, rgba(15,23,42,0.08))',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <div className="iw-shimmer-accent" style={{ width: 8, height: 8, borderRadius: '50%' }} />
                <div className="iw-shimmer" style={{ width: 78, height: 11, borderRadius: 5 }} />
              </div>
              <div style={{ display: 'flex', gap: 4 }}>
                <div className="iw-shimmer" style={{ width: 36, height: 20, borderRadius: 6 }} />
                <div className="iw-shimmer" style={{ width: 40, height: 20, borderRadius: 6 }} />
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 4 }}>
              <div className="iw-shimmer-accent" style={{ height: 24, borderRadius: 7 }} />
              <div className="iw-shimmer" style={{ height: 24, borderRadius: 7 }} />
              <div className="iw-shimmer" style={{ height: 24, borderRadius: 7 }} />
              <div className="iw-shimmer" style={{ height: 24, borderRadius: 7 }} />
            </div>
          </div>

          <div style={{ flex: 1, padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 14 }}>
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div
                key={i}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 7,
                  paddingBottom: 12,
                  borderBottom: '1px solid var(--iw-border, rgba(15,23,42,0.06))',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <div className="iw-shimmer" style={{ width: 68, height: 10, borderRadius: 5 }} />
                  <div className="iw-shimmer" style={{ width: 28, height: 10, borderRadius: 5 }} />
                </div>
                <div className="iw-shimmer" style={{ width: '92%', height: 12, borderRadius: 5 }} />
                <div className="iw-shimmer" style={{ width: '64%', height: 11, borderRadius: 5 }} />
              </div>
            ))}
          </div>
        </div>
      </aside>
    </div>
  );
}
