'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStudioTheme } from '../providers';
import { ShimmerChartSurface } from './ShimmerSkeleton';
import * as echarts from 'echarts/core';
import {
  BarChart,
  BoxplotChart,
  CandlestickChart,
  ChordChart,
  CustomChart,
  EffectScatterChart,
  FunnelChart,
  GaugeChart,
  GraphChart,
  HeatmapChart,
  LineChart,
  LinesChart,
  ParallelChart,
  PictorialBarChart,
  PieChart,
  RadarChart,
  SankeyChart,
  ScatterChart,
  SunburstChart,
  ThemeRiverChart,
  TreeChart,
  TreemapChart,
} from 'echarts/charts';
import {
  AxisPointerComponent,
  BrushComponent,
  CalendarComponent,
  DataZoomComponent,
  DatasetComponent,
  GraphicComponent,
  GridComponent,
  LegendComponent,
  MarkAreaComponent,
  MarkLineComponent,
  MarkPointComponent,
  MatrixComponent,
  ParallelComponent,
  PolarComponent,
  RadarComponent,
  SingleAxisComponent,
  TitleComponent,
  ToolboxComponent,
  TooltipComponent,
  TransformComponent,
  VisualMapComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import OnChainEChartsLineCard, {
  type EChartsLineChartSpecClient,
} from './OnChainEChartsLineCard';

echarts.use([
  // All 22 Apache ECharts 6 core diagram series
  LineChart,
  BarChart,
  PieChart,
  ScatterChart,
  EffectScatterChart,
  CandlestickChart,
  RadarChart,
  BoxplotChart,
  HeatmapChart,
  GraphChart,
  LinesChart,
  TreeChart,
  TreemapChart,
  SunburstChart,
  ParallelChart,
  SankeyChart,
  ChordChart,
  FunnelChart,
  GaugeChart,
  PictorialBarChart,
  ThemeRiverChart,
  CustomChart,
  // All Apache ECharts 6 coordinate systems & UI components
  GridComponent,
  PolarComponent,
  RadarComponent,
  ParallelComponent,
  CalendarComponent,
  SingleAxisComponent,
  MatrixComponent,
  TooltipComponent,
  AxisPointerComponent,
  LegendComponent,
  TitleComponent,
  ToolboxComponent,
  DataZoomComponent,
  VisualMapComponent,
  BrushComponent,
  MarkLineComponent,
  MarkPointComponent,
  MarkAreaComponent,
  DatasetComponent,
  TransformComponent,
  GraphicComponent,
  CanvasRenderer,
]);

export interface EChartsStatBadgeClient {
  label: string;
  value: string;
  tone?: 'neutral' | 'positive' | 'negative' | 'accent';
}

export interface EChartsAlternateViewClient {
  id: string;
  label: string;
  chartType: string;
  variant?: string;
  option: Record<string, any>;
}

export interface EChartsVisualizationSpecClient {
  kind: 'echarts_visualization';
  chartId: string;
  chartType: string;
  variant?: string;
  title: string;
  subtitle?: string;
  unit?: string;
  source?: string;
  preset?: string;
  heightHint?: number;
  summaryStats?: EChartsStatBadgeClient[];
  echartsOption: Record<string, any>;
  alternateViews?: EChartsAlternateViewClient[];
  generatedAt?: string;
}

export type ChatChartSpecClient = EChartsLineChartSpecClient | EChartsVisualizationSpecClient;

export function isValidChatChartSpec(raw: unknown): raw is ChatChartSpecClient {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const c = raw as Record<string, unknown>;
  if (
    c.kind === 'echarts_line_chart' &&
    (Array.isArray(c.series) || Array.isArray(c.ohlcData))
  ) {
    return true;
  }
  if (
    c.kind === 'echarts_visualization' &&
    c.echartsOption &&
    typeof c.echartsOption === 'object' &&
    !Array.isArray(c.echartsOption)
  ) {
    return true;
  }
  return false;
}

function adaptEChartsOptionForViewport(
  rawOption: Record<string, any>,
  isCompact: boolean,
  containerWidth: number
): Record<string, any> {
  if (!rawOption || typeof rawOption !== 'object') return rawOption;
  const opt: Record<string, any> = { ...rawOption };

  // Always confine tooltips inside the canvas so touch & narrow screens never clip popups
  const baseTooltip =
    opt.tooltip && typeof opt.tooltip === 'object' && !Array.isArray(opt.tooltip)
      ? opt.tooltip
      : {};
  opt.tooltip = {
    ...baseTooltip,
    confine: true,
    extraCssText: [
      baseTooltip.extraCssText || '',
      `max-width:${isCompact ? Math.max(190, Math.min(250, containerWidth - 28)) : 320}px;white-space:normal;word-break:break-word;`,
    ]
      .filter(Boolean)
      .join(';'),
  };

  if (!isCompact) {
    return opt;
  }

  const veryNarrow = containerWidth > 0 && containerWidth < 380;

  // Compact scrollable horizontal legend so vertical side legends never squash mobile charts
  const hasLegend = Boolean(opt.legend && opt.legend.show !== false);
  if (opt.legend && typeof opt.legend === 'object' && !Array.isArray(opt.legend)) {
    opt.legend = {
      ...opt.legend,
      type: 'scroll',
      orient: 'horizontal',
      left: 'center',
      right: undefined,
      top: undefined,
      bottom: 0,
      itemWidth: 10,
      itemHeight: 8,
      itemGap: 8,
      pageIconSize: 10,
      textStyle: {
        ...(opt.legend.textStyle || {}),
        fontSize: veryNarrow ? 9 : 9.5,
      },
    };
  }

  // Tighten cartesian grids while guaranteeing axis labels never clip
  const adaptGrid = (g: Record<string, any>) => ({
    ...g,
    left: typeof g.left === 'number' ? Math.min(g.left, 10) : 10,
    right: typeof g.right === 'number' ? Math.min(g.right, 12) : 12,
    top: typeof g.top === 'number' ? Math.min(g.top, 36) : 28,
    bottom: hasLegend ? 38 : typeof g.bottom === 'number' ? Math.min(g.bottom, 28) : 24,
    containLabel: true,
  });
  if (Array.isArray(opt.grid)) {
    opt.grid = opt.grid.map((g: any) => (g && typeof g === 'object' ? adaptGrid(g) : g));
  } else if (opt.grid && typeof opt.grid === 'object') {
    opt.grid = adaptGrid(opt.grid);
  }

  // Prevent colliding / clipped xAxis & yAxis labels on narrow widths
  const adaptAxis = (axis: any, isX: boolean) => {
    if (!axis || typeof axis !== 'object') return axis;
    const prevLabel = axis.axisLabel && typeof axis.axisLabel === 'object' ? axis.axisLabel : {};
    return {
      ...axis,
      nameTextStyle: axis.nameTextStyle
        ? { ...axis.nameTextStyle, fontSize: 9 }
        : { fontSize: 9 },
      axisLabel: {
        ...prevLabel,
        fontSize: veryNarrow ? 8.5 : 9.5,
        hideOverlap: true,
        ...(isX
          ? {
              interval: prevLabel.interval ?? 'auto',
              width: veryNarrow ? 54 : 68,
              overflow: 'truncate',
            }
          : {
              width: veryNarrow ? 52 : 66,
              overflow: 'truncate',
            }),
      },
    };
  };
  if (Array.isArray(opt.xAxis)) {
    opt.xAxis = opt.xAxis.map((a: any) => adaptAxis(a, true));
  } else if (opt.xAxis) {
    opt.xAxis = adaptAxis(opt.xAxis, true);
  }
  if (Array.isArray(opt.yAxis)) {
    opt.yAxis = opt.yAxis.map((a: any) => adaptAxis(a, false));
  } else if (opt.yAxis) {
    opt.yAxis = adaptAxis(opt.yAxis, false);
  }

  // Compact radar radius on mobile
  if (opt.radar && typeof opt.radar === 'object' && !Array.isArray(opt.radar)) {
    opt.radar = {
      ...opt.radar,
      radius: veryNarrow ? '52%' : '58%',
      center: ['50%', hasLegend ? '46%' : '50%'],
      axisName: {
        ...(opt.radar.axisName || {}),
        fontSize: 9,
      },
    };
  }

  // Adapt series types prone to edge clipping on phones (pie, donut, sankey, tree, gauge, funnel)
  if (Array.isArray(opt.series)) {
    opt.series = opt.series.map((s: any) => {
      if (!s || typeof s !== 'object') return s;
      const type = String(s.type || '').toLowerCase();
      if (type === 'pie') {
        const isDonut = Array.isArray(s.radius);
        return {
          ...s,
          center: ['50%', hasLegend ? '44%' : '50%'],
          radius: isDonut ? (veryNarrow ? ['32%', '54%'] : ['36%', '60%']) : veryNarrow ? '56%' : '62%',
          label: {
            ...(s.label || {}),
            show: veryNarrow ? false : s.label?.show !== false,
            fontSize: 9,
            overflow: 'truncate',
            width: 64,
          },
          labelLine: {
            ...(s.labelLine || {}),
            length: 6,
            length2: 6,
          },
        };
      }
      if (type === 'sankey' || type === 'tree') {
        return {
          ...s,
          left: '3%',
          right: veryNarrow ? '22%' : '18%',
          top: '6%',
          bottom: hasLegend ? '16%' : '8%',
          label: {
            ...(s.label || {}),
            fontSize: 9,
            overflow: 'truncate',
            width: veryNarrow ? 64 : 84,
          },
        };
      }
      if (type === 'gauge') {
        return {
          ...s,
          radius: '82%',
          center: ['50%', '54%'],
          detail: s.detail ? { ...s.detail, fontSize: 14 } : s.detail,
        };
      }
      if (type === 'funnel') {
        return {
          ...s,
          left: '8%',
          width: '84%',
          label: {
            ...(s.label || {}),
            position: 'inside',
            fontSize: 9.5,
          },
        };
      }
      return s;
    });
  }

  return opt;
}

function EChartsCanvasMount({
  option,
  height,
  isMobile,
  active,
  onReady,
}: {
  option: Record<string, any>;
  height: number;
  isMobile: boolean;
  active: boolean;
  onReady?: (instance: echarts.ECharts | null) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<echarts.ECharts | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [measuredWidth, setMeasuredWidth] = useState<number>(0);

  const isCompactWidth = isMobile || (measuredWidth > 0 && measuredWidth < 500);
  const responsiveOption = useMemo(
    () => adaptEChartsOptionForViewport(option, isCompactWidth, measuredWidth),
    [option, isCompactWidth, measuredWidth]
  );

  useEffect(() => {
    if (!active) return;
    const el = containerRef.current;
    if (!el) return;

    const initialW = Math.round(el.getBoundingClientRect().width || 0);
    if (initialW > 0 && initialW !== measuredWidth) {
      setMeasuredWidth(initialW);
    }

    const dpr = Math.min(
      typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
      isMobile ? 1.5 : 2
    );
    const chart = echarts.init(el, undefined, {
      renderer: 'canvas',
      devicePixelRatio: dpr,
    });
    instanceRef.current = chart;
    onReady?.(chart);

    try {
      setRenderError(null);
      chart.setOption(responsiveOption, true);
    } catch (err) {
      setRenderError(err instanceof Error ? err.message : 'Unable to render ECharts diagram');
    }

    let resizeRaf: number | null = null;
    const observer = new ResizeObserver((entries) => {
      const nextW = Math.round(entries[0]?.contentRect?.width || el.getBoundingClientRect().width || 0);
      if (resizeRaf !== null) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = null;
        if (nextW > 0) {
          setMeasuredWidth((prev) => (Math.abs(prev - nextW) >= 20 ? nextW : prev));
        }
        if (instanceRef.current === chart) {
          chart.resize();
        }
      });
    });
    observer.observe(el);

    return () => {
      if (resizeRaf !== null) cancelAnimationFrame(resizeRaf);
      observer.disconnect();
      onReady?.(null);
      chart.dispose();
      instanceRef.current = null;
    };
  }, [responsiveOption, active, isMobile, onReady, measuredWidth]);

  if (renderError) {
    return (
      <div
        style={{
          width: '100%',
          height,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 16,
          fontSize: 11,
          color: '#fca5a5',
          background: 'rgba(239, 68, 68, 0.06)',
          border: '1px solid rgba(239, 68, 68, 0.25)',
          borderRadius: 6,
          textAlign: 'center',
        }}
      >
        Visualization fallback: {renderError}
      </div>
    );
  }

  if (!active) {
    return <ShimmerChartSurface height={height} />;
  }

  return <div ref={containerRef} style={{ width: '100%', minWidth: 0, height, touchAction: 'pan-y' }} />;
}

export const EChartsVisualizationCard = React.memo(function EChartsVisualizationCard({
  spec,
  isMobile = false,
}: {
  spec: EChartsVisualizationSpecClient;
  isMobile?: boolean;
}) {
  const { theme } = useStudioTheme();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const inlineChartRef = useRef<echarts.ECharts | null>(null);
  const modalChartRef = useRef<echarts.ECharts | null>(null);
  const [isNearViewport, setIsNearViewport] = useState<boolean>(false);
  const [expanded, setExpanded] = useState<boolean>(false);
  const [portalMounted, setPortalMounted] = useState<boolean>(false);

  const alternateViews = useMemo(
    () => (Array.isArray(spec.alternateViews) ? spec.alternateViews : []),
    [spec.alternateViews]
  );

  const defaultViewId = useMemo(() => {
    if (alternateViews.length > 0) return alternateViews[0]!.id;
    return `${spec.chartType}:${spec.variant || 'default'}`;
  }, [alternateViews, spec.chartType, spec.variant]);

  const [activeViewId, setActiveViewId] = useState<string>(defaultViewId);

  useEffect(() => {
    setActiveViewId(defaultViewId);
  }, [spec.chartId, defaultViewId]);

  useEffect(() => {
    setPortalMounted(true);
  }, []);

  // Viewport-lazy ECharts mounting so offscreen chat history diagrams consume zero GPU/RAM
  useEffect(() => {
    const cardEl = cardRef.current;
    if (!cardEl || typeof IntersectionObserver === 'undefined') {
      setIsNearViewport(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        setIsNearViewport(entry.isIntersecting);
      },
      { rootMargin: '420px 0px' }
    );
    io.observe(cardEl);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!expanded || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExpanded(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [expanded]);

  const activeView = useMemo(
    () => alternateViews.find((v) => v.id === activeViewId) || null,
    [alternateViews, activeViewId]
  );

  const activeOption = useMemo(
    () => (activeView?.option ? activeView.option : spec.echartsOption),
    [activeView, spec.echartsOption]
  );

  const activeChartType = activeView?.chartType || spec.chartType;
  const activeVariant = activeView?.variant || spec.variant || 'default';

  const baseHeight = useMemo(() => {
    const h = typeof spec.heightHint === 'number' && spec.heightHint >= 200 ? spec.heightHint : 300;
    return isMobile ? Math.max(240, Math.round(h * 0.88)) : h;
  }, [spec.heightHint, isMobile]);

  const handleInlineReady = useCallback((inst: echarts.ECharts | null) => {
    inlineChartRef.current = inst;
  }, []);

  const handleModalReady = useCallback((inst: echarts.ECharts | null) => {
    modalChartRef.current = inst;
  }, []);

  const handleExportPng = useCallback(() => {
    const chart = (expanded ? modalChartRef.current : inlineChartRef.current) || inlineChartRef.current;
    if (!chart) return;
    try {
      const dataUrl = chart.getDataURL({
        type: 'png',
        pixelRatio: 2,
        backgroundColor: '#050506',
      });
      const link = document.createElement('a');
      link.href = dataUrl;
      link.download = `${spec.chartId || 'echarts-diagram'}.png`;
      link.click();
    } catch {
      // ignore export errors
    }
  }, [expanded, spec.chartId]);

  const toneColor = (tone?: EChartsStatBadgeClient['tone']): string => {
    if (tone === 'positive') return '#34d399';
    if (tone === 'negative') return '#fb7185';
    if (tone === 'accent') return '#ffffff';
    return '#cbd5e1';
  };

  const renderCardHeader = (inModal: boolean) => (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'flex-start',
        gap: 10,
        flexWrap: 'wrap',
        paddingBottom: 8,
        borderBottom: '1px solid rgba(255, 255, 255, 0.12)',
      }}
    >
      <div style={{ minWidth: 0 }}>
        <div
          style={{
            fontSize: 9,
            letterSpacing: '0.16em',
            color: 'rgba(148, 163, 184, 0.78)',
            textTransform: 'uppercase',
            marginBottom: 4,
          }}
        >
          ECHARTS 6 // {activeChartType.replace(/_/g, ' ').toUpperCase()}
          {activeVariant && activeVariant !== 'default'
            ? ` • ${activeVariant.replace(/_/g, ' ').toUpperCase()}`
            : ''}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span
            style={{
              fontSize: isMobile ? 11.5 : 12.5,
              fontWeight: 700,
              letterSpacing: '0.04em',
              color: '#ffffff',
              border: '1px solid rgba(255, 255, 255, 0.28)',
              padding: '2px 7px',
              background: 'rgba(255, 255, 255, 0.04)',
              maxWidth: '100%',
              wordBreak: 'break-word',
            }}
          >
            {spec.title.toUpperCase()}
          </span>
          {spec.subtitle && (
            <span style={{ fontSize: 10, color: 'rgba(203, 213, 225, 0.68)' }}>
              {spec.subtitle}
            </span>
          )}
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
        {alternateViews.length > 1 &&
          alternateViews.map((v) => {
            const isActive = v.id === activeViewId;
            return (
              <button
                key={v.id}
                type="button"
                onClick={() => setActiveViewId(v.id)}
                style={{
                  background: isActive ? 'rgba(255, 255, 255, 0.16)' : 'rgba(255, 255, 255, 0.02)',
                  border: isActive
                    ? '1px solid rgba(255, 255, 255, 0.65)'
                    : '1px solid rgba(255, 255, 255, 0.14)',
                  color: isActive ? '#ffffff' : 'rgba(148, 163, 184, 0.85)',
                  borderRadius: 3,
                  padding: '3px 7px',
                  fontSize: 9.5,
                  fontFamily: 'monospace',
                  fontWeight: 700,
                  letterSpacing: '0.05em',
                  cursor: 'pointer',
                }}
              >
                {v.label}
              </button>
            );
          })}
        <button
          type="button"
          onClick={handleExportPng}
          title="Export High-Res PNG"
          style={{
            background: 'rgba(255, 255, 255, 0.05)',
            border: '1px solid rgba(255, 255, 255, 0.24)',
            color: '#e2e8f0',
            borderRadius: 3,
            padding: '3px 7px',
            fontSize: 9.5,
            fontFamily: 'monospace',
            fontWeight: 700,
            letterSpacing: '0.05em',
            cursor: 'pointer',
          }}
        >
          PNG ⬇
        </button>
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          title={inModal ? 'Close Fullscreen' : 'Expand Diagram'}
          style={{
            background: 'rgba(255, 255, 255, 0.05)',
            border: '1px solid rgba(255, 255, 255, 0.24)',
            color: '#e2e8f0',
            borderRadius: 3,
            padding: '3px 7px',
            fontSize: 9.5,
            fontFamily: 'monospace',
            fontWeight: 700,
            letterSpacing: '0.05em',
            cursor: 'pointer',
          }}
        >
          {inModal ? 'CLOSE ✕' : 'EXPAND ⤢'}
        </button>
      </div>
    </div>
  );

  const renderTelemetryStrip = () => {
    const stats = Array.isArray(spec.summaryStats) ? spec.summaryStats : [];
    if (stats.length === 0 && !spec.source) return null;
    return (
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 10,
          flexWrap: 'wrap',
          padding: '6px 10px',
          background: 'rgba(255, 255, 255, 0.02)',
          border: '1px solid rgba(255, 255, 255, 0.09)',
          fontSize: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
          {stats.map((badge, idx) => (
            <div key={`${badge.label}-${idx}`}>
              <span style={{ color: '#64748b' }}>{badge.label} // </span>
              <span style={{ color: toneColor(badge.tone), fontWeight: badge.tone === 'accent' ? 700 : 500 }}>
                {badge.value}
              </span>
            </div>
          ))}
        </div>
        {spec.source && (
          <div style={{ color: '#94a3b8', fontSize: 9.5, marginLeft: 'auto' }}>
            <span style={{ color: '#64748b' }}>SRC // </span>
            {spec.source}
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      <div
        ref={cardRef}
        onClick={(e) => e.stopPropagation()}
        style={{
          position: 'relative',
          boxSizing: 'border-box',
          width: '100%',
          minWidth: 0,
          maxWidth: 660,
          overflow: 'hidden',
          marginTop: 8,
          marginBottom: 10,
          background: '#050506',
          border: theme.isDark
            ? '1px solid rgba(255, 255, 255, 0.18)'
            : '1px solid rgba(15, 23, 42, 0.22)',
          borderRadius: 10,
          padding: isMobile ? '11px 11px 10px' : '14px 16px 12px',
          boxShadow: theme.isDark
            ? isMobile
              ? '0 10px 26px rgba(0, 0, 0, 0.65)'
              : '0 20px 48px rgba(0, 0, 0, 0.78), inset 0 0 0 1px rgba(255, 255, 255, 0.04)'
            : isMobile
              ? '0 6px 18px rgba(15, 23, 42, 0.14)'
              : '0 10px 24px rgba(15, 23, 42, 0.16), 0 2px 6px rgba(15, 23, 42, 0.08)',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          cursor: 'default',
          fontFamily: 'monospace',
          color: '#f8fafc',
        }}
      >
        <span
          aria-hidden="true"
          style={{
            position: 'absolute',
            top: 4,
            left: 6,
            fontSize: 9,
            color: 'rgba(255, 255, 255, 0.34)',
            pointerEvents: 'none',
          }}
        >
          +
        </span>
        <span
          aria-hidden="true"
          style={{
            position: 'absolute',
            top: 4,
            right: 6,
            fontSize: 9,
            color: 'rgba(255, 255, 255, 0.34)',
            pointerEvents: 'none',
          }}
        >
          +
        </span>

        {renderCardHeader(false)}
        {renderTelemetryStrip()}

        <EChartsCanvasMount
          option={activeOption}
          height={baseHeight}
          isMobile={isMobile}
          active={isNearViewport && !expanded}
          onReady={handleInlineReady}
        />

        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 6,
            fontSize: 8.5,
            letterSpacing: '0.12em',
            color: 'rgba(148, 163, 184, 0.62)',
            textTransform: 'uppercase',
            borderTop: '1px solid rgba(255, 255, 255, 0.08)',
            paddingTop: 5,
          }}
        >
          <span>APACHE ECHARTS 6 // INTERACTIVE CANVAS</span>
          <span>{isMobile ? 'TAP TO INSPECT' : 'HOVER TO INSPECT'}{alternateViews.length > 1 ? ' • SWITCH VIEWS ABOVE' : ''}</span>
        </div>
      </div>

      {portalMounted &&
        expanded &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={spec.title}
            onClick={() => setExpanded(false)}
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 9995,
              background: 'rgba(0, 0, 0, 0.84)',
              backdropFilter: 'blur(10px)',
              WebkitBackdropFilter: 'blur(10px)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: isMobile ? 10 : 28,
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                width: '100%',
                maxWidth: 1060,
                maxHeight: '92dvh',
                overflowY: 'auto',
                boxSizing: 'border-box',
                background: '#050506',
                border: '1px solid rgba(255, 255, 255, 0.24)',
                borderRadius: 12,
                padding: isMobile ? 12 : 20,
                boxShadow: '0 32px 96px rgba(0, 0, 0, 0.9)',
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
                fontFamily: 'monospace',
                color: '#f8fafc',
              }}
            >
              {renderCardHeader(true)}
              {renderTelemetryStrip()}
              <EChartsCanvasMount
                option={activeOption}
                height={isMobile ? 340 : 540}
                isMobile={isMobile}
                active={expanded}
                onReady={handleModalReady}
              />
            </div>
          </div>,
          document.body
        )}
    </>
  );
});

/**
 * Unified conversation chart renderer dispatching both specialized on-chain terrain/candlestick
 * specs (`echarts_line_chart`) and universal Apache ECharts 6 diagram specs (`echarts_visualization`).
 */
export const ChatChartRenderer = React.memo(function ChatChartRenderer({
  spec,
  isMobile = false,
}: {
  spec: ChatChartSpecClient;
  isMobile?: boolean;
}) {
  if (spec.kind === 'echarts_visualization') {
    return <EChartsVisualizationCard spec={spec} isMobile={isMobile} />;
  }
  return <OnChainEChartsLineCard spec={spec} isMobile={isMobile} />;
});

export default EChartsVisualizationCard;
