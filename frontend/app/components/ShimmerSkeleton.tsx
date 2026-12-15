'use client';

import React from 'react';

/**
 * Shared, theme-aware Shimmer Skeleton primitives powered by the global `.iw-shimmer`
 * (light/dark reactive) and `.iw-shimmer-dark` (for obsidian dark cards/charts/terminals).
 */

export function ShimmerBar({
  width = '100%',
  height = 12,
  radius = 6,
  dark = false,
  style,
}: {
  width?: number | string;
  height?: number | string;
  radius?: number | string;
  dark?: boolean;
  style?: React.CSSProperties;
}) {
  return (
    <div
      aria-hidden="true"
      className={dark ? 'iw-shimmer-dark' : 'iw-shimmer'}
      style={{
        width,
        height,
        borderRadius: radius,
        flexShrink: 0,
        ...style,
      }}
    />
  );
}

export function ShimmerToggleRows({
  count = 3,
  dark = false,
  dividerColor,
}: {
  count?: number;
  dark?: boolean;
  dividerColor?: string;
}) {
  const borderColor = dividerColor || (dark ? 'rgba(255,255,255,0.08)' : 'var(--iw-border, #e5e7eb)');
  const widths = [
    ['34%', '66%'],
    ['30%', '58%'],
    ['38%', '70%'],
    ['28%', '54%'],
  ];
  return (
    <div role="status" aria-label="Loading settings" style={{ display: 'flex', flexDirection: 'column' }}>
      {Array.from({ length: count }).map((_, idx) => {
        const [titleW, subW] = widths[idx % widths.length]!;
        return (
          <div
            key={idx}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 14,
              padding: '13px 0',
              borderBottom: idx < count - 1 ? `1px solid ${borderColor}` : 'none',
            }}
          >
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 7 }}>
              <ShimmerBar width={titleW} height={13} radius={6} dark={dark} />
              <ShimmerBar width={subW} height={10} radius={5} dark={dark} />
            </div>
            <ShimmerBar width={40} height={22} radius={999} dark={dark} />
          </div>
        );
      })}
    </div>
  );
}

export function ShimmerChipRow({
  count = 5,
  dark = false,
}: {
  count?: number;
  dark?: boolean;
}) {
  const widths = [58, 64, 72, 56, 78, 62];
  return (
    <div
      role="status"
      aria-label="Loading items"
      style={{ display: 'flex', flexWrap: 'wrap', gap: 7, padding: '2px 0' }}
    >
      {Array.from({ length: count }).map((_, idx) => (
        <ShimmerBar
          key={idx}
          width={widths[idx % widths.length]!}
          height={28}
          radius={999}
          dark={dark}
        />
      ))}
    </div>
  );
}

export function ShimmerStatGrid({
  cols = 4,
  dark = false,
  isMobile = false,
}: {
  cols?: number;
  dark?: boolean;
  isMobile?: boolean;
}) {
  const effectiveCols = isMobile ? Math.min(2, cols) : cols;
  return (
    <div
      role="status"
      aria-label="Loading metrics"
      style={{
        display: 'grid',
        gridTemplateColumns: `repeat(${effectiveCols}, minmax(0, 1fr))`,
        gap: 10,
      }}
    >
      {Array.from({ length: cols }).map((_, idx) => (
        <div
          key={idx}
          style={{
            padding: '11px 12px',
            borderRadius: 12,
            background: dark ? 'rgba(255, 255, 255, 0.03)' : 'var(--iw-surface-2, #f8f9fb)',
            border: dark
              ? '1px solid rgba(255, 255, 255, 0.08)'
              : '1px solid var(--iw-border, #e5e7eb)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <ShimmerBar width="54%" height={10} radius={5} dark={dark} />
          <ShimmerBar width="74%" height={17} radius={6} dark={dark} />
        </div>
      ))}
    </div>
  );
}

export function ShimmerListRows({
  count = 4,
  dark = false,
  compact = false,
  label = 'Loading data',
}: {
  count?: number;
  dark?: boolean;
  compact?: boolean;
  label?: string;
}) {
  const leftWidths = ['46%', '38%', '54%', '42%', '49%'];
  const subWidths = ['72%', '60%', '66%', '56%', '68%'];
  return (
    <div
      role="status"
      aria-label={label}
      style={{ display: 'flex', flexDirection: 'column', gap: compact ? 6 : 8, width: '100%' }}
    >
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: compact ? '8px 10px' : '11px 13px',
            borderRadius: compact ? 10 : 12,
            background: dark ? 'rgba(255, 255, 255, 0.03)' : 'var(--iw-surface-2, #f8f9fb)',
            border: dark
              ? '1px solid rgba(255, 255, 255, 0.08)'
              : '1px solid var(--iw-border, #e5e7eb)',
          }}
        >
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: compact ? 5 : 7 }}>
            <ShimmerBar width={leftWidths[idx % leftWidths.length]!} height={compact ? 11 : 12.5} radius={5} dark={dark} />
            <ShimmerBar width={subWidths[idx % subWidths.length]!} height={compact ? 9 : 10} radius={5} dark={dark} />
          </div>
          <ShimmerBar width={compact ? 54 : 68} height={compact ? 18 : 22} radius={999} dark={dark} />
        </div>
      ))}
    </div>
  );
}

export function ShimmerChartSurface({
  height = 280,
}: {
  height?: number;
}) {
  const barHeights = ['38%', '62%', '48%', '76%', '58%', '84%', '66%', '52%', '72%'];
  return (
    <div
      role="status"
      aria-label="Loading visualization"
      style={{
        width: '100%',
        height,
        borderRadius: 8,
        background: 'rgba(255, 255, 255, 0.015)',
        border: '1px solid rgba(255, 255, 255, 0.06)',
        padding: '16px 18px 14px',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        gap: 12,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <ShimmerBar width={116} height={10} radius={5} dark />
        <div style={{ display: 'flex', gap: 6 }}>
          <ShimmerBar width={42} height={10} radius={5} dark />
          <ShimmerBar width={42} height={10} radius={5} dark />
        </div>
      </div>
      <div
        style={{
          flex: 1,
          display: 'flex',
          alignItems: 'flex-end',
          gap: 10,
          paddingTop: 10,
        }}
      >
        {barHeights.map((h, idx) => (
          <div
            key={idx}
            className="iw-shimmer-dark"
            style={{
              flex: 1,
              height: h,
              borderRadius: '4px 4px 2px 2px',
            }}
          />
        ))}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
        {Array.from({ length: 5 }).map((_, idx) => (
          <ShimmerBar key={idx} width="12%" height={8} radius={4} dark />
        ))}
      </div>
    </div>
  );
}
