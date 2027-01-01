'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { getBackendBaseUrl } from '../lib/googleAuth';
import { useStudioTheme } from '../providers';

export interface OddsHistoryPointClient {
  ts: number;
  label: string;
  pct: number;
}

export interface OddsHistorySeriesClient {
  name: string;
  color: string;
  latestPct: number;
  changePct: number;
  points: OddsHistoryPointClient[];
}

export interface OddsHistoryPayloadClient {
  ok: true;
  interval: '1h' | '6h' | '1d' | '1w' | '1m' | 'max';
  source: 'polymarket_v2' | 'baseline';
  series: OddsHistorySeriesClient[];
  asOf: string;
}

export interface PredictionOddsChartProps {
  tokenIds: string[];
  labels: string[];
  fallbackYesPct: number;
  fallbackChange24hPct?: number | null;
  includeNoComplement?: boolean;
  initialData?: OddsHistoryPayloadClient | null;
  compact?: boolean;
}

const INTERVALS: Array<{ id: '1h' | '6h' | '1d' | '1w' | 'max'; label: string }> = [
  { id: '1h', label: '1H' },
  { id: '6h', label: '6H' },
  { id: '1d', label: '1D' },
  { id: '1w', label: '1W' },
  { id: 'max', label: 'ALL' },
];

/**
 * Polymarket-grade interactive multi-outcome probability time-series chart:
 * - Real Polymarket Data API v2 ticks (`1H / 6H / 1D / 1W / ALL`)
 * - 0%–100% right-aligned gridlines, smooth probability curves, glowing live end dots,
 *   big right-side probability badges, and interactive hover crosshair scrubbing.
 */
export default function PredictionOddsChart({
  tokenIds,
  labels,
  fallbackYesPct,
  fallbackChange24hPct = null,
  includeNoComplement = true,
  initialData = null,
  compact = false,
}: PredictionOddsChartProps) {
  const { theme } = useStudioTheme();
  const isDark = theme.isDark;
  const [interval, setInterval] = useState<'1h' | '6h' | '1d' | '1w' | 'max'>(
    initialData?.interval === '1m' ? '1w' : (initialData?.interval ?? '1d')
  );
  const [data, setData] = useState<OddsHistoryPayloadClient | null>(initialData);
  const [loading, setLoading] = useState<boolean>(!initialData);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const tokenKey = tokenIds.filter(Boolean).join(',');
  const labelKey = labels.join(',');

  useEffect(() => {
    if (initialData && interval === (initialData.interval === '1m' ? '1w' : initialData.interval)) {
      setData(initialData);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);

    const qs = new URLSearchParams({
      interval,
      fallbackYesPct: String(fallbackYesPct),
      includeNoComplement: includeNoComplement ? 'true' : 'false',
    });
    if (tokenKey) qs.set('tokenIds', tokenKey);
    if (labelKey) qs.set('labels', labelKey);
    if (fallbackChange24hPct !== null && fallbackChange24hPct !== undefined) {
      qs.set('fallbackChange24hPct', String(fallbackChange24hPct));
    }

    void fetch(`${getBackendBaseUrl()}/api/markets/predictions/history?${qs.toString()}`, {
      cache: 'no-store',
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!cancelled && json?.ok && Array.isArray(json.series)) {
          setData(json as OddsHistoryPayloadClient);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [tokenKey, labelKey, interval, fallbackYesPct, fallbackChange24hPct, includeNoComplement, initialData]);

  const series = data?.series || [];
  const primaryPoints = series[0]?.points || [];

  const W = 520;
  const H = compact ? 136 : 168;
  const padL = 8;
  const padR = 40;
  const padT = 10;
  const padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const yForPct = (pct: number) =>
    padT + plotH - (Math.max(0, Math.min(100, pct)) / 100) * plotH;

  const xForIdx = (idx: number, total: number) => {
    if (total <= 1) return padL + plotW;
    return padL + (idx / (total - 1)) * plotW;
  };

  const xTickIndices = useMemo(() => {
    const n = primaryPoints.length;
    if (n <= 1) return [];
    const count = Math.min(5, n);
    const out: number[] = [];
    for (let i = 0; i < count; i += 1) {
      out.push(Math.round((i * (n - 1)) / (count - 1)));
    }
    return Array.from(new Set(out));
  }, [primaryPoints.length]);

  const border = 'var(--hig-separator)';
  const gridStroke = isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(60, 60, 67, 0.12)';
  const muted = isDark ? '#a6aec0' : '#6e6e73';
  const primaryText = isDark ? '#f3f5f9' : '#1d1d1f';
  const surfaceBg = 'var(--hig-surface-secondary)';

  const activeIdx =
    hoverIdx !== null && primaryPoints.length > 0
      ? Math.max(0, Math.min(primaryPoints.length - 1, hoverIdx))
      : null;

  return (
    <div
      style={{
        boxSizing: 'border-box',
        width: '100%',
        minWidth: 0,
        overflow: 'hidden',
        borderRadius: 14,
        border: `1px solid ${border}`,
        background: surfaceBg,
        padding: compact ? '10px 12px 9px' : '12px 14px 10px',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        fontFamily: 'var(--iw-font-sans)',
      }}
    >
      {/* Top row: Outcome live percentages + Apple HIG timeframe switcher */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          {series.map((s) => {
            const val =
              activeIdx !== null && s.points[activeIdx]
                ? s.points[activeIdx]!.pct
                : s.latestPct;
            return (
              <div
                key={s.name}
                style={{
                  display: 'inline-flex',
                  alignItems: 'baseline',
                  gap: 5,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    background: s.color,
                    display: 'inline-block',
                    alignSelf: 'center',
                  }}
                />
                <span style={{ fontSize: 11.5, fontWeight: 550, color: 'var(--hig-label-secondary)' }}>
                  {s.name.length > 18 ? `${s.name.slice(0, 16)}…` : s.name}
                </span>
                <span style={{ fontSize: 14, fontWeight: 680, color: s.color }}>
                  {Math.round(val)}%
                </span>
              </div>
            );
          })}
          {activeIdx !== null && primaryPoints[activeIdx] && (
            <span
              style={{
                fontSize: 11,
                color: 'var(--hig-label-tertiary)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {primaryPoints[activeIdx]!.label}
            </span>
          )}
        </div>

        <div
          role="tablist"
          aria-label="Odds history timeframe"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 2,
            padding: 2,
            borderRadius: 8,
            background: 'var(--hig-fill-tertiary)',
          }}
        >
          {INTERVALS.map((tf) => {
            const active = interval === tf.id;
            return (
              <button
                key={tf.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setInterval(tf.id)}
                style={{
                  padding: '3px 7px',
                  borderRadius: 6,
                  border: 'none',
                  background: active ? 'var(--hig-surface)' : 'transparent',
                  color: active ? 'var(--hig-label)' : 'var(--hig-label-secondary)',
                  boxShadow: active ? 'var(--hig-shadow-sm)' : 'none',
                  fontSize: 10.5,
                  fontWeight: 600,
                  fontVariantNumeric: 'tabular-nums',
                  cursor: 'pointer',
                  transition: 'all 130ms var(--hig-ease)',
                }}
              >
                {tf.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* SVG Odds Trajectory Chart */}
      {loading && series.length === 0 ? (
        <div
          className="iw-shimmer"
          style={{ width: '100%', height: H, borderRadius: 8 }}
        />
      ) : (
        <div style={{ position: 'relative', width: '100%' }}>
          <svg
            viewBox={`0 0 ${W} ${H}`}
            style={{ width: '100%', height: H, display: 'block', overflow: 'visible' }}
            onMouseLeave={() => setHoverIdx(null)}
            onMouseMove={(e) => {
              if (primaryPoints.length < 2) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const relX = ((e.clientX - rect.left) / rect.width) * W;
              const frac = Math.max(0, Math.min(1, (relX - padL) / plotW));
              setHoverIdx(Math.round(frac * (primaryPoints.length - 1)));
            }}
          >
            {/* Horizontal dashed percentage gridlines (0%, 25%, 50%, 75%, 100%) */}
            {[0, 25, 50, 75, 100].map((pct) => {
              const y = yForPct(pct);
              return (
                <g key={pct}>
                  <line
                    x1={padL}
                    x2={padL + plotW}
                    y1={y}
                    y2={y}
                    stroke={gridStroke}
                    strokeDasharray="2.5 3.5"
                    strokeWidth="1"
                  />
                  <text
                    x={padL + plotW + 6}
                    y={y + 3.5}
                    fill={muted}
                    fontSize="9.5"
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  >
                    {pct}%
                  </text>
                </g>
              );
            })}

            {/* X-axis time ticks */}
            {xTickIndices.map((idx) => {
              const pt = primaryPoints[idx];
              if (!pt) return null;
              const x = xForIdx(idx, primaryPoints.length);
              return (
                <text
                  key={idx}
                  x={x}
                  y={H - 4}
                  textAnchor={idx === 0 ? 'start' : idx === primaryPoints.length - 1 ? 'end' : 'middle'}
                  fill={muted}
                  fontSize="9.5"
                  fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                >
                  {pt.label}
                </text>
              );
            })}

            {/* Hover crosshair */}
            {activeIdx !== null && primaryPoints.length > 1 && (
              <line
                x1={xForIdx(activeIdx, primaryPoints.length)}
                x2={xForIdx(activeIdx, primaryPoints.length)}
                y1={padT}
                y2={padT + plotH}
                stroke={primaryText}
                strokeOpacity="0.22"
                strokeDasharray="2 2"
                strokeWidth="1"
              />
            )}

            {/* Series polylines + glowing endpoint dots */}
            {series.map((s, sIdx) => {
              if (s.points.length < 2) return null;
              const d = s.points
                .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xForIdx(i, s.points.length).toFixed(1)} ${yForPct(p.pct).toFixed(1)}`)
                .join(' ');
              const dotIdx = activeIdx !== null ? activeIdx : s.points.length - 1;
              const dotPt = s.points[dotIdx] ?? s.points[s.points.length - 1]!;
              const cx = xForIdx(dotIdx, s.points.length);
              const cy = yForPct(dotPt.pct);
              return (
                <g key={s.name}>
                  <path
                    d={d}
                    fill="none"
                    stroke={s.color}
                    strokeWidth={sIdx === 0 ? 2.1 : 1.75}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    opacity={sIdx === 0 ? 1 : 0.88}
                  />
                  <circle cx={cx} cy={cy} r="7" fill={s.color} fillOpacity="0.16" />
                  <circle cx={cx} cy={cy} r="3.4" fill={s.color} />
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </div>
  );
}
