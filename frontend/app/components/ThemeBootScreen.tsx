'use client';

import React from 'react';

export interface ThemeBootScreenProps {
  label?: string;
  variant?: 'studio' | 'settings' | 'auth';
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
          flexDirection: 'column',
          background: 'var(--iw-bg, #ffffff)',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            width: '100%',
            padding: 'calc(12px + env(safe-area-inset-top, 0px)) 24px 12px',
            borderBottom: '1px solid var(--iw-border, #e5e7eb)',
            display: 'flex',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          <div
            style={{
              width: '100%',
              maxWidth: 1000,
              display: 'flex',
              alignItems: 'center',
              gap: 12,
            }}
          >
            <div className="iw-shimmer" style={{ width: 92, height: 18, borderRadius: 6 }} />
            <div className="iw-shimmer" style={{ width: 64, height: 18, borderRadius: 6 }} />
          </div>
        </div>

        <div
          style={{
            flex: 1,
            width: '100%',
            maxWidth: 1000,
            margin: '0 auto',
            padding: '28px 20px',
            display: 'flex',
            flexDirection: 'column',
            gap: 18,
          }}
        >
          <div
            style={{
              borderRadius: 16,
              border: '1px solid var(--iw-border, #e5e7eb)',
              padding: 22,
              display: 'flex',
              flexDirection: 'column',
              gap: 16,
            }}
          >
            <div className="iw-shimmer" style={{ width: 150, height: 16, borderRadius: 6 }} />
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 16,
                }}
              >
                <div className="iw-shimmer" style={{ width: 96, height: 12, borderRadius: 6 }} />
                <div className="iw-shimmer" style={{ width: i === 0 ? 180 : 136, height: 13, borderRadius: 6 }} />
              </div>
            ))}
          </div>

          <div
            style={{
              borderRadius: 16,
              border: '1px solid var(--iw-border, #e5e7eb)',
              padding: 22,
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
            }}
          >
            <div className="iw-shimmer" style={{ width: 120, height: 16, borderRadius: 6 }} />
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
              {[0, 1, 2].map((i) => (
                <div key={i} className="iw-shimmer" style={{ height: 84, borderRadius: 12 }} />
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
        flexDirection: 'column',
        justifyContent: 'space-between',
        background: 'var(--iw-bg, #ffffff)',
        overflow: 'hidden',
      }}
    >
      {/* Top Studio Header Skeleton */}
      <div
        style={{
          width: '100%',
          padding: 'calc(12px + env(safe-area-inset-top, 0px)) 18px 12px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div className="iw-shimmer" style={{ width: 34, height: 34, borderRadius: 10 }} />
          <div className="iw-shimmer" style={{ width: 34, height: 34, borderRadius: 10 }} />
        </div>
        <div className="iw-shimmer" style={{ width: 124, height: 14, borderRadius: 999 }} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div className="iw-shimmer" style={{ width: 34, height: 34, borderRadius: 999 }} />
          <div className="iw-shimmer" style={{ width: 34, height: 34, borderRadius: 999 }} />
        </div>
      </div>

      {/* Center Conversation / Stage Skeleton */}
      <div
        style={{
          flex: 1,
          width: '100%',
          maxWidth: 740,
          margin: '0 auto',
          padding: '28px 18px 16px',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          gap: 24,
        }}
      >
        <div style={{ alignSelf: 'flex-end', width: '62%', maxWidth: 340, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="iw-shimmer" style={{ width: '100%', height: 44, borderRadius: 18 }} />
        </div>
        <div style={{ alignSelf: 'flex-start', width: '78%', maxWidth: 460, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="iw-shimmer" style={{ width: 92, height: 10, borderRadius: 999 }} />
          <div className="iw-shimmer" style={{ width: '96%', height: 13, borderRadius: 6 }} />
          <div className="iw-shimmer" style={{ width: '82%', height: 13, borderRadius: 6 }} />
          <div className="iw-shimmer" style={{ width: '54%', height: 13, borderRadius: 6 }} />
        </div>
      </div>

      {/* Docked Bottom Composer Skeleton */}
      <div
        style={{
          width: '100%',
          maxWidth: 760,
          margin: '0 auto',
          padding: '0 14px calc(14px + env(safe-area-inset-bottom, 0px))',
          flexShrink: 0,
        }}
      >
        <div
          style={{
            width: '100%',
            height: 92,
            borderRadius: 24,
            border: '1px solid var(--iw-border, #e5e7eb)',
            background: 'var(--iw-surface, #f9fafb)',
            padding: '16px 16px 12px',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
          }}
        >
          <div className="iw-shimmer" style={{ width: '48%', height: 13, borderRadius: 6 }} />
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div className="iw-shimmer" style={{ width: 32, height: 32, borderRadius: '50%' }} />
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div className="iw-shimmer" style={{ width: 32, height: 32, borderRadius: '50%' }} />
              <div className="iw-shimmer" style={{ width: 32, height: 32, borderRadius: '50%' }} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
