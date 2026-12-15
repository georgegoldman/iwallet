'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as echarts from 'echarts/core';
import { useStudioTheme } from '../providers';
import { ShimmerChartSurface } from './ShimmerSkeleton';
import { BarChart, CandlestickChart, LineChart, ScatterChart } from 'echarts/charts';
import {
  AxisPointerComponent,
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  MarkPointComponent,
  TooltipComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';

echarts.use([
  ScatterChart,
  CandlestickChart,
  BarChart,
  LineChart,
  AxisPointerComponent,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  DataZoomComponent,
  MarkLineComponent,
  MarkPointComponent,
  CanvasRenderer,
]);

export type EChartsLineVariantClient =
  | 'stipple_terrain'
  | 'candlestick'
  | 'basic'
  | 'smoothed'
  | 'area'
  | 'stacked_area'
  | 'step';

export interface EChartsLineChartSpecClient {
  kind: 'echarts_line_chart';
  chartId: string;
  title: string;
  subtitle: string;
  metric: string;
  variant: EChartsLineVariantClient;
  timeframe: string;
  unit: string;
  xAxisCategories: string[];
  /** Apache ECharts candlestick tuple order: [open, close, lowest, highest] */
  ohlcData?: Array<[number, number, number, number]>;
  volumeData?: Array<{ value: number; direction: 1 | -1 }>;
  series: Array<{
    name: string;
    data: Array<number | null>;
    color: string;
    smooth: boolean;
    area: boolean;
    stack?: string;
    step?: 'start' | 'middle' | 'end' | false;
    lineType?: 'solid' | 'dashed' | 'dotted';
    showMinMaxMarks?: boolean;
    yAxisIndex?: number;
  }>;
  markLines?: Array<{
    label: string;
    yValue: number;
    color: string;
  }>;
  stats?: {
    latest: number | null;
    first: number | null;
    min: number | null;
    max: number | null;
    changePct: number | null;
    pointsCount: number;
    source: string;
  };
  echartsOption?: Record<string, any>;
}

function formatCompactMetric(val: number | null | undefined, unit: string): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  if (unit === 'USD') {
    if (Math.abs(val) >= 1_000) {
      return `$${val.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
    }
    if (Math.abs(val) >= 1) return `$${val.toFixed(4)}`;
    return `$${val.toPrecision(4)}`;
  }
  if (unit === '$M') return `$${val.toLocaleString('en-US', { maximumFractionDigits: 2 })}M`;
  if (unit === '%') return `${val >= 0 ? '+' : ''}${val.toFixed(2)}%`;
  return `${val} ${unit}`;
}

function formatCompactVolume(val: number | null | undefined, unit: string): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const prefix = unit === 'USD' ? '$' : '';
  const suffix = unit === 'USD' ? '' : ` ${unit}`;
  if (Math.abs(val) >= 1_000_000) return `${prefix}${(val / 1_000_000).toFixed(2)}M${suffix}`;
  if (Math.abs(val) >= 1_000) return `${prefix}${(val / 1_000).toFixed(2)}K${suffix}`;
  return `${prefix}${val.toFixed(2)}${suffix}`;
}

/**
 * Deterministic Catmull-Rom spline interpolation so stippled mountain silhouettes flow
 * organically between real on-chain sample points without overshooting extremes.
 */
function sampleCatmullRom(vals: ReadonlyArray<number>, xPos: number): number {
  const n = vals.length;
  if (n === 0) return 0;
  if (n === 1) return vals[0]!;
  const clamped = Math.max(0, Math.min(n - 1, xPos));
  const i1 = Math.floor(clamped);
  const t = clamped - i1;
  if (t <= 1e-6 || i1 >= n - 1) return vals[i1]!;

  const p0 = vals[Math.max(0, i1 - 1)]!;
  const p1 = vals[i1]!;
  const p2 = vals[Math.min(n - 1, i1 + 1)]!;
  const p3 = vals[Math.min(n - 1, i1 + 2)]!;

  const t2 = t * t;
  const t3 = t2 * t;
  const raw =
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
  const localLo = Math.min(p0, p1, p2, p3);
  const localHi = Math.max(p0, p1, p2, p3);
  return Math.max(localLo, Math.min(localHi, raw));
}

function hashSeedFromString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0 || 133791;
}

/**
 * Synthesizes the multi-layer monochrome stippled point-cloud mountain + ghost spire halo +
 * stratified topographic elevation ridges modeled on `_ (4).jpeg`, anchored 100% to live on-chain data.
 */
function buildStippleTerrainLayers(params: {
  seedKey: string;
  rawSeries: ReadonlyArray<number | null>;
  ohlcData?: ReadonlyArray<[number, number, number, number]>;
  volumeData?: ReadonlyArray<{ value: number; direction: 1 | -1 }>;
  isMobile?: boolean;
}) {
  const { seedKey, rawSeries, ohlcData, volumeData, isMobile = false } = params;
  const n = rawSeries.length;
  if (n < 2) return null;

  // Fill any leading/internal nulls cleanly
  const firstFinite = rawSeries.find((v): v is number => typeof v === 'number' && Number.isFinite(v)) ?? 0;
  const closes: number[] = [];
  let carry = firstFinite;
  for (let i = 0; i < n; i++) {
    const v = rawSeries[i];
    if (typeof v === 'number' && Number.isFinite(v)) {
      carry = v;
    }
    closes.push(carry);
  }

  const hasOhlc = Array.isArray(ohlcData) && ohlcData.length === n;
  const highs = hasOhlc ? ohlcData!.map((t) => t[3]) : closes;
  const lows = hasOhlc ? ohlcData!.map((t) => t[2]) : closes;

  const rawMin = Math.min(...lows, ...closes);
  const rawMax = Math.max(...highs, ...closes);
  const span = Math.max(1e-9, rawMax - rawMin || Math.abs(rawMax) * 0.05 || 1);
  const yFloor = rawMin - span * 0.16;
  const ySubFloor = rawMin - span * 0.31;

  let seed = hashSeedFromString(seedKey);
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const cols = isMobile ? 96 : 216;
  const spireDots: Array<[number, number]> = [];
  const crestDots: Array<[number, number]> = [];
  const midSlopeDots: Array<[number, number]> = [];
  const baseDustDots: Array<[number, number]> = [];

  const ridgeStrataRatios = [1.0, 0.81, 0.64, 0.47, 0.30, 0.14];
  const contourRidges: Array<Array<[number, number]>> = ridgeStrataRatios.map(() => []);

  for (let c = 0; c < cols; c++) {
    const uCol = c / (cols - 1);
    const x = uCol * (n - 1);
    const baseY = sampleCatmullRom(closes, x);
    const highY = sampleCatmullRom(highs, x);
    const peakness = Math.max(0, Math.min(1, (baseY - rawMin) / span));

    // Organic micro-crag ridge articulation anchored tightly to actual data height
    const crag =
      (Math.sin(c * 0.43 + 0.7) * 0.55 + Math.cos(c * 1.17 + 2.1) * 0.45) *
      span *
      (0.011 + peakness * 0.014);
    const crestY = baseY + crag;
    const heightAboveFloor = Math.max(span * 0.04, crestY - yFloor);

    // 1) Stratified topographic contour ridgelines
    for (let rIdx = 0; rIdx < ridgeStrataRatios.length; rIdx++) {
      const ratio = ridgeStrataRatios[rIdx]!;
      const foldWave =
        rIdx === 0
          ? 0
          : Math.sin(c * (0.19 + rIdx * 0.07) + rIdx * 1.65) *
            span *
            0.022 *
            (1 - Math.abs(ratio - 0.55));
      const ry = yFloor + heightAboveFloor * ratio + foldWave;
      contourRidges[rIdx]!.push([Number(x.toFixed(3)), Number(Math.min(crestY, ry).toFixed(6))]);
    }

    // 2) Upper ghost spire halo dots (tall dotted pinnacle crown rising above local peaks)
    const spireReach =
      Math.max(highY - crestY, 0) + span * (0.04 + Math.pow(peakness, 1.75) * 0.24);
    const spireCount = peakness > 0.55 ? 5 : peakness > 0.25 ? 3 : 1;
    for (let s = 0; s < spireCount; s++) {
      const jitterX = Math.max(0, Math.min(n - 1, x + (rand() - 0.5) * ((n - 1) / cols) * 1.4));
      const frac = Math.pow(rand(), 1.55);
      const sy = crestY + frac * spireReach;
      spireDots.push([Number(jitterX.toFixed(3)), Number(sy.toFixed(6))]);
    }

    // 3) Luminous white crest stipple dots (densest right along the ridge & upper cliff)
    const crestCount = 5 + Math.round(peakness * 4);
    for (let k = 0; k < crestCount; k++) {
      const jitterX = Math.max(0, Math.min(n - 1, x + (rand() - 0.5) * ((n - 1) / cols) * 1.25));
      const depth = Math.pow(rand(), 2.75) * 0.44;
      const cy = crestY - depth * heightAboveFloor;
      crestDots.push([Number(jitterX.toFixed(3)), Number(cy.toFixed(6))]);
    }

    // 4) Mid-slope silver contour-clustered stipple dots
    const slopeCount = 5;
    for (let k = 0; k < slopeCount; k++) {
      const jitterX = Math.max(0, Math.min(n - 1, x + (rand() - 0.5) * ((n - 1) / cols) * 1.5));
      const rawU = rand();
      // Gently bias mid-slope dots toward internal contour terraces for 3D relief shading
      const terracedU = Math.min(0.95, Math.max(0.06, rawU * 0.78 + Math.round(rawU * 5) / 5 * 0.22));
      const my = yFloor + (1 - terracedU) * heightAboveFloor;
      midSlopeDots.push([Number(jitterX.toFixed(3)), Number(my.toFixed(6))]);
    }

    // 5) Base skirt & sub-horizon obsidian dust bed (mirroring the lower scatter bed in `_ (4).jpeg`)
    const dustCount = 3;
    for (let k = 0; k < dustCount; k++) {
      const jitterX = Math.max(0, Math.min(n - 1, x + (rand() - 0.5) * ((n - 1) / cols) * 1.8));
      const below = rand() < 0.58;
      const dy = below
        ? yFloor - Math.pow(rand(), 1.35) * (yFloor - ySubFloor)
        : yFloor + Math.pow(rand(), 2.1) * heightAboveFloor * 0.22;
      baseDustDots.push([Number(jitterX.toFixed(3)), Number(dy.toFixed(6))]);
    }
  }

  // Synthesize impulse/volume bars if backend spec omitted volumeData
  const impulses: Array<{ value: number; direction: 1 | -1 }> =
    Array.isArray(volumeData) && volumeData.length === n
      ? [...volumeData]
      : closes.map((val, idx) => {
          const prev = idx > 0 ? closes[idx - 1]! : val;
          const d = val - prev;
          return {
            value: Math.max(span * 0.05, Math.abs(d)),
            direction: d >= 0 ? 1 : -1,
          };
        });

  const avgImpulse =
    impulses.reduce((acc, item) => acc + item.value, 0) / Math.max(1, impulses.length);

  return {
    closes,
    ySubFloor,
    spireDots,
    crestDots,
    midSlopeDots,
    baseDustDots,
    contourRidges,
    impulses,
    avgImpulse,
  };
}

const OnChainEChartsLineCard = React.memo(function OnChainEChartsLineCard({
  spec,
  isMobile = false,
}: {
  spec: EChartsLineChartSpecClient;
  isMobile?: boolean;
}) {
  const { theme } = useStudioTheme();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<echarts.ECharts | null>(null);
  const [isNearViewport, setIsNearViewport] = useState<boolean>(false);
  const hasOhlcData = Array.isArray(spec.ohlcData) && spec.ohlcData.length > 0;
  const isMultiAssetCompare = spec.metric === 'multi_token_compare' && spec.series.length > 1;
  const isForecastCone = spec.metric === 'token_forecast' && spec.series.length > 1;
  const useColoredMultiSeries = isMultiAssetCompare || isForecastCone;

  // Viewport-lazy ECharts mounting so offscreen chat history charts consume zero canvas GPU/RAM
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

  const resolveInitialVariant = useCallback((): EChartsLineVariantClient => {
    if (spec.variant === 'candlestick' && !hasOhlcData) return 'stipple_terrain';
    if (spec.variant) return spec.variant;
    return useColoredMultiSeries ? 'smoothed' : 'stipple_terrain';
  }, [hasOhlcData, spec.variant, useColoredMultiSeries]);

  const [activeVariant, setActiveVariant] = useState<EChartsLineVariantClient>(resolveInitialVariant);

  useEffect(() => {
    setActiveVariant(resolveInitialVariant());
  }, [spec.chartId, resolveInitialVariant]);

  const isTerrainMode = activeVariant === 'stipple_terrain';
  const isCandlestickMode = activeVariant === 'candlestick' && hasOhlcData;

  const terrainLayers = useMemo(() => {
    if (!isNearViewport || !isTerrainMode || !spec.series[0]?.data?.length) return null;
    return buildStippleTerrainLayers({
      seedKey: `${spec.chartId}-${spec.title}-${spec.xAxisCategories.length}`,
      rawSeries: spec.series[0].data,
      ohlcData: spec.ohlcData,
      volumeData: spec.volumeData,
      isMobile,
    });
  }, [
    isNearViewport,
    isMobile,
    isTerrainMode,
    spec.chartId,
    spec.ohlcData,
    spec.series,
    spec.title,
    spec.volumeData,
    spec.xAxisCategories.length,
  ]);

  const computedOption = useMemo(() => {
    const markLines = spec.markLines || [];
    const nPts = spec.xAxisCategories.length;

    // -------------------------------------------------------------------------
    // A0. OBSIDIAN STIPPLED POINT-CLOUD TERRAIN + IMPULSE CONSOLE (`_ (4).jpeg`)
    // -------------------------------------------------------------------------
    if (isTerrainMode && terrainLayers && nPts >= 2) {
      const {
        closes,
        ySubFloor,
        spireDots,
        crestDots,
        midSlopeDots,
        baseDustDots,
        contourRidges,
        impulses,
        avgImpulse,
      } = terrainLayers;

      const formatCategoryTick = (val: number) => {
        const idx = Math.round(val);
        if (idx < 0 || idx >= nPts) return '';
        return spec.xAxisCategories[idx] || '';
      };

      const ridgeSeries = contourRidges.map((pts, rIdx) => {
        const isPrimaryCrest = rIdx === 0;
        const alpha = isPrimaryCrest ? 0.92 : Math.max(0.08, 0.36 - rIdx * 0.055);
        return {
          name: isPrimaryCrest ? spec.series[0]?.name || 'Crest' : `Strata ${rIdx}`,
          type: 'line',
          xAxisIndex: 0,
          yAxisIndex: 0,
          data: pts,
          smooth: false,
          showSymbol: false,
          silent: true,
          z: isPrimaryCrest ? 5 : 3,
          lineStyle: {
            width: isPrimaryCrest ? 1.45 : 0.75,
            color: `rgba(255, 255, 255, ${alpha.toFixed(3)})`,
            ...(isPrimaryCrest
              ? {
                  shadowBlur: 10,
                  shadowColor: 'rgba(255, 255, 255, 0.42)',
                }
              : {}),
          },
          ...(isPrimaryCrest
            ? {
                areaStyle: {
                  origin: 'start',
                  color: {
                    type: 'linear',
                    x: 0,
                    y: 0,
                    x2: 0,
                    y2: 1,
                    colorStops: [
                      { offset: 0, color: 'rgba(255, 255, 255, 0.20)' },
                      { offset: 0.48, color: 'rgba(226, 232, 240, 0.06)' },
                      { offset: 1, color: 'rgba(5, 5, 6, 0.0)' },
                    ],
                  },
                },
              }
            : {}),
        };
      });

      const overlayHairlines = spec.series
        .slice(1)
        .filter((s) => (s.yAxisIndex ?? 0) === 0)
        .map((s, idx) => ({
          name: s.name,
          type: 'line',
          xAxisIndex: 0,
          yAxisIndex: 0,
          data: s.data
            .map((v, i) => (typeof v === 'number' && Number.isFinite(v) ? [i, v] : null))
            .filter(Boolean),
          smooth: true,
          showSymbol: false,
          z: 6,
          itemStyle: { color: idx === 0 ? '#e2e8f0' : '#94a3b8' },
          lineStyle: {
            width: 0.95,
            color: idx === 0 ? 'rgba(241, 245, 249, 0.56)' : 'rgba(148, 163, 184, 0.42)',
            type: 'dashed',
          },
        }));

      const anchorTooltipSeries: Record<string, any> = {
        name: spec.series[0]?.name || spec.title,
        type: 'line',
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: closes.map((v, idx) => [idx, v]),
        showSymbol: false,
        lineStyle: { width: 0, opacity: 0 },
        itemStyle: { color: '#ffffff' },
        z: 7,
      };

      if (markLines.length > 0) {
        anchorTooltipSeries.markLine = {
          silent: true,
          symbol: ['none', 'none'],
          label: {
            color: '#e2e8f0',
            backgroundColor: 'rgba(5, 5, 6, 0.85)',
            borderColor: 'rgba(255, 255, 255, 0.22)',
            borderWidth: 1,
            padding: [2, 5],
            fontFamily: 'monospace',
            fontSize: 9,
            position: 'insideEndTop',
            formatter: '{b}',
          },
          data: markLines.map((ml) => ({
            name: ml.label,
            yAxis: ml.yValue,
            lineStyle: {
              color: 'rgba(255, 255, 255, 0.30)',
              type: 'dashed',
              width: 0.9,
            },
          })),
        };
      }

      const impulseBars = {
        name: 'IMPULSE // VOL',
        type: 'bar',
        xAxisIndex: 1,
        yAxisIndex: 1,
        barMaxWidth: isMobile ? 2.5 : 3.5,
        data: impulses.map((imp, idx) => ({
          value: [idx, imp.value],
          itemStyle: {
            color:
              imp.direction >= 0 ? 'rgba(255, 255, 255, 0.72)' : 'rgba(148, 163, 184, 0.34)',
          },
        })),
        markLine: {
          silent: true,
          symbol: ['none', 'none'],
          label: { show: false },
          data: [
            {
              yAxis: avgImpulse,
              lineStyle: { color: 'rgba(255, 255, 255, 0.22)', type: 'dotted', width: 0.9 },
            },
          ],
        },
      };

      const impulseCapDots = {
        name: 'Impulse Caps',
        type: 'scatter',
        xAxisIndex: 1,
        yAxisIndex: 1,
        symbolSize: 2.2,
        silent: true,
        itemStyle: { color: 'rgba(255, 255, 255, 0.92)' },
        data: impulses.map((imp, idx) => [idx, imp.value]),
      };

      return {
        backgroundColor: 'transparent',
        animationDuration: 360,
        tooltip: {
          trigger: 'axis',
          confine: true,
          axisPointer: {
            type: 'cross',
            lineStyle: { color: 'rgba(255, 255, 255, 0.38)', width: 0.9, type: 'dashed' },
            crossStyle: { color: 'rgba(255, 255, 255, 0.28)', width: 0.9 },
          },
          backgroundColor: 'rgba(5, 5, 7, 0.96)',
          borderColor: 'rgba(255, 255, 255, 0.28)',
          textStyle: { color: '#f8fafc', fontSize: 10.5, fontFamily: 'monospace' },
          formatter: (paramsList: any) => {
            const items = Array.isArray(paramsList) ? paramsList : [paramsList];
            const first = items[0];
            if (!first) return '';
            const rawVal = Array.isArray(first.value) ? first.value[0] : first.dataIndex;
            const idx = Math.max(0, Math.min(nPts - 1, Math.round(Number(rawVal) || 0)));
            const tsLabel = spec.xAxisCategories[idx] || `#${idx + 1}`;
            const val = closes[idx] ?? 0;
            const tuple = spec.ohlcData?.[idx];
            const imp = impulses[idx];

            const header = `<div style="font-weight:700;color:#ffffff;letter-spacing:0.06em;border-bottom:1px solid rgba(255,255,255,0.16);padding-bottom:3px;margin-bottom:4px;">[ ${tsLabel} ]</div>`;
            if (tuple) {
              const [o, c, l, h] = tuple;
              const dPct = Math.abs(o) > 1e-12 ? ((c - o) / Math.abs(o)) * 100 : 0;
              return [
                header,
                `<div style="display:grid;grid-template-columns:repeat(2,minmax(88px,1fr));gap:2px 10px;">`,
                `<span><span style="color:#94a3b8;">OPEN</span> ${formatCompactMetric(o, spec.unit)}</span>`,
                `<span><span style="color:#94a3b8;">HIGH</span> ${formatCompactMetric(h, spec.unit)}</span>`,
                `<span><span style="color:#94a3b8;">LOW </span> ${formatCompactMetric(l, spec.unit)}</span>`,
                `<span><span style="color:#94a3b8;">CLS </span> <strong style="color:#fff;">${formatCompactMetric(c, spec.unit)}</strong></span>`,
                `</div>`,
                `<div style="margin-top:3px;color:#cbd5e1;">Δ ${dPct >= 0 ? '+' : ''}${dPct.toFixed(2)}%${
                  imp ? ` // VOL ${formatCompactVolume(imp.value, spec.unit)}` : ''
                }</div>`,
              ].join('');
            }

            return [
              header,
              `<div><span style="color:#94a3b8;">VAL:</span> <strong style="color:#fff;">${formatCompactMetric(val, spec.unit)}</strong></div>`,
              imp
                ? `<div style="color:#cbd5e1;"><span style="color:#94a3b8;">IMPULSE:</span> ${formatCompactVolume(imp.value, spec.unit)}</div>`
                : '',
            ].join('');
          },
        },
        axisPointer: {
          link: [{ xAxisIndex: 'all' }],
          label: {
            backgroundColor: '#0f172a',
            borderColor: 'rgba(255,255,255,0.28)',
            borderWidth: 1,
            color: '#f8fafc',
            fontSize: 9,
            fontFamily: 'monospace',
          },
        },
        legend: { show: false },
        grid: [
          {
            top: 12,
            left: 8,
            right: 10,
            height: '60%',
            containLabel: true,
          },
          {
            top: '76%',
            left: 8,
            right: 10,
            height: '15%',
            containLabel: true,
          },
        ],
        xAxis: [
          {
            type: 'value',
            gridIndex: 0,
            min: 0,
            max: nPts - 1,
            splitNumber: isMobile ? 4 : 6,
            axisLine: { lineStyle: { color: 'rgba(255, 255, 255, 0.22)', width: 1 } },
            axisTick: { lineStyle: { color: 'rgba(255, 255, 255, 0.22)' }, length: 3 },
            splitLine: {
              show: true,
              lineStyle: { color: 'rgba(255, 255, 255, 0.055)', width: 0.8 },
            },
            axisLabel: {
              color: 'rgba(226, 232, 240, 0.62)',
              fontSize: 9,
              fontFamily: 'monospace',
              formatter: formatCategoryTick,
            },
          },
          {
            type: 'value',
            gridIndex: 1,
            min: 0,
            max: nPts - 1,
            axisLine: { lineStyle: { color: 'rgba(255, 255, 255, 0.16)', width: 1 } },
            axisTick: { show: false },
            splitLine: {
              show: true,
              lineStyle: { color: 'rgba(255, 255, 255, 0.04)', width: 0.8 },
            },
            axisLabel: { show: false },
          },
        ],
        yAxis: [
          {
            type: 'value',
            gridIndex: 0,
            min: ySubFloor,
            scale: true,
            splitNumber: 4,
            axisLine: { show: true, lineStyle: { color: 'rgba(255, 255, 255, 0.16)' } },
            axisLabel: {
              color: 'rgba(226, 232, 240, 0.66)',
              fontSize: 9,
              fontFamily: 'monospace',
            },
            splitLine: {
              lineStyle: { color: 'rgba(255, 255, 255, 0.065)', type: 'dotted', width: 0.8 },
            },
          },
          {
            type: 'value',
            gridIndex: 1,
            scale: true,
            splitNumber: 2,
            axisLine: { show: true, lineStyle: { color: 'rgba(255, 255, 255, 0.14)' } },
            axisLabel: { show: false },
            axisTick: { show: false },
            splitLine: {
              show: true,
              lineStyle: { color: 'rgba(255, 255, 255, 0.05)', type: 'dotted', width: 0.8 },
            },
          },
        ],
        dataZoom: [
          { type: 'inside', xAxisIndex: [0, 1], start: 0, end: 100 },
          {
            type: 'slider',
            xAxisIndex: [0, 1],
            height: 11,
            bottom: 2,
            start: 0,
            end: 100,
            borderColor: 'rgba(255, 255, 255, 0.14)',
            backgroundColor: 'rgba(255, 255, 255, 0.02)',
            fillerColor: 'rgba(255, 255, 255, 0.12)',
            handleStyle: { color: '#e2e8f0', borderColor: '#ffffff' },
            textStyle: { color: '#94a3b8', fontSize: 8.5, fontFamily: 'monospace' },
          },
        ],
        series: [
          {
            name: 'Base Dust',
            type: 'scatter',
            xAxisIndex: 0,
            yAxisIndex: 0,
            silent: true,
            large: true,
            largeThreshold: 200,
            symbolSize: 1.35,
            itemStyle: { color: 'rgba(186, 196, 212, 0.24)' },
            data: baseDustDots,
            z: 2,
          },
          {
            name: 'Slope Cloud',
            type: 'scatter',
            xAxisIndex: 0,
            yAxisIndex: 0,
            silent: true,
            large: true,
            largeThreshold: 200,
            symbolSize: 1.6,
            itemStyle: { color: 'rgba(226, 232, 240, 0.50)' },
            data: midSlopeDots,
            z: 3,
          },
          {
            name: 'Spire Halo',
            type: 'scatter',
            xAxisIndex: 0,
            yAxisIndex: 0,
            silent: true,
            large: true,
            largeThreshold: 200,
            symbolSize: 1.55,
            itemStyle: { color: 'rgba(255, 255, 255, 0.28)' },
            data: spireDots,
            z: 3,
          },
          {
            name: 'Crest Stipple',
            type: 'scatter',
            xAxisIndex: 0,
            yAxisIndex: 0,
            silent: true,
            large: true,
            largeThreshold: 200,
            symbolSize: 1.95,
            itemStyle: { color: 'rgba(255, 255, 255, 0.94)' },
            data: crestDots,
            z: 4,
          },
          ...ridgeSeries,
          ...overlayHairlines,
          anchorTooltipSeries,
          impulseBars,
          impulseCapDots,
        ],
      };
    }

    // -------------------------------------------------------------------------
    // A. APACHE ECHARTS DUAL-GRID CANDLESTICK + VOLUME + EMA/BOLLINGER MODE
    // -------------------------------------------------------------------------
    if (isCandlestickMode && spec.ohlcData) {
      const ohlc = spec.ohlcData;
      const vol =
        Array.isArray(spec.volumeData) && spec.volumeData.length === ohlc.length
          ? spec.volumeData
          : null;
      const primaryName = spec.series[0]?.name?.replace(/\s*Price\s*/i, ' ') || spec.title;

      const candleSeries: Record<string, any> = {
        name: primaryName,
        type: 'candlestick',
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: ohlc,
        itemStyle: {
          color: '#e2e8f0',
          color0: 'rgba(30, 41, 59, 0.85)',
          borderColor: '#ffffff',
          borderColor0: '#94a3b8',
          borderWidth: 1.2,
        },
        markPoint: {
          symbolSize: 38,
          label: { color: '#050506', fontSize: 9, fontFamily: 'monospace', fontWeight: 700 },
          data: [
            {
              name: 'High',
              type: 'max',
              valueDim: 'highest',
              itemStyle: { color: '#f8fafc' },
            },
            {
              name: 'Low',
              type: 'min',
              valueDim: 'lowest',
              itemStyle: { color: '#94a3b8' },
            },
          ],
        },
      };

      if (markLines.length > 0) {
        candleSeries.markLine = {
          silent: true,
          symbol: ['none', 'none'],
          label: {
            color: '#e2e8f0',
            fontSize: 9,
            fontFamily: 'monospace',
            position: 'insideEndTop',
            formatter: '{b}',
          },
          data: markLines.map((ml) => ({
            name: ml.label,
            yAxis: ml.yValue,
            lineStyle: { color: 'rgba(255, 255, 255, 0.34)', type: 'dashed', width: 1 },
          })),
        };
      }

      const indicatorOverlays = spec.series
        .slice(1)
        .filter((s) => (s.yAxisIndex ?? 0) === 0)
        .map((s, idx) => ({
          name: s.name,
          type: 'line',
          xAxisIndex: 0,
          yAxisIndex: 0,
          data: s.data,
          smooth: true,
          showSymbol: false,
          itemStyle: { color: idx === 0 ? '#ffffff' : '#94a3b8' },
          lineStyle: {
            width: 1.3,
            color: idx === 0 ? 'rgba(255, 255, 255, 0.78)' : 'rgba(148, 163, 184, 0.55)',
            type: s.lineType || 'solid',
          },
        }));

      const dualSeries: Array<Record<string, any>> = [candleSeries, ...indicatorOverlays];

      if (vol) {
        dualSeries.push({
          name: 'Volume',
          type: 'bar',
          xAxisIndex: 1,
          yAxisIndex: 1,
          barMaxWidth: 14,
          data: vol.map((v) => ({
            value: v.value,
            itemStyle: {
              color:
                v.direction >= 0 ? 'rgba(248, 250, 252, 0.72)' : 'rgba(148, 163, 184, 0.32)',
            },
          })),
        });
      }

      return {
        backgroundColor: 'transparent',
        animationDuration: 360,
        tooltip: {
          trigger: 'axis',
          confine: true,
          axisPointer: {
            type: 'cross',
            lineStyle: { color: 'rgba(255, 255, 255, 0.38)', type: 'dashed' },
          },
          backgroundColor: 'rgba(5, 5, 7, 0.96)',
          borderColor: 'rgba(255, 255, 255, 0.28)',
          textStyle: { color: '#f8fafc', fontSize: 10.5, fontFamily: 'monospace' },
        },
        axisPointer: {
          link: [{ xAxisIndex: 'all' }],
          label: { backgroundColor: '#0f172a', color: '#f8fafc', fontSize: 9, fontFamily: 'monospace' },
        },
        legend: {
          show: true,
          type: 'scroll',
          top: 0,
          icon: 'roundRect',
          itemWidth: 10,
          itemHeight: 4,
          textStyle: { color: '#cbd5e1', fontSize: 9.5, fontFamily: 'monospace' },
        },
        grid: vol
          ? [
              { top: 26, left: 8, right: 10, height: '56%', containLabel: true },
              { top: '73%', left: 8, right: 10, height: '15%', containLabel: true },
            ]
          : [{ top: 26, left: 8, right: 10, bottom: 34, containLabel: true }],
        xAxis: vol
          ? [
              {
                type: 'category',
                gridIndex: 0,
                boundaryGap: true,
                data: spec.xAxisCategories,
                scale: true,
                axisLine: { lineStyle: { color: 'rgba(255, 255, 255, 0.2)' } },
                axisLabel: { color: '#94a3b8', fontSize: 9, fontFamily: 'monospace' },
              },
              {
                type: 'category',
                gridIndex: 1,
                boundaryGap: true,
                data: spec.xAxisCategories,
                scale: true,
                axisLine: { lineStyle: { color: 'rgba(255, 255, 255, 0.14)' } },
                axisTick: { show: false },
                splitLine: { show: false },
                axisLabel: { show: false },
              },
            ]
          : {
              type: 'category',
              boundaryGap: true,
              data: spec.xAxisCategories,
              scale: true,
              axisLine: { lineStyle: { color: 'rgba(255, 255, 255, 0.2)' } },
              axisLabel: { color: '#94a3b8', fontSize: 9, fontFamily: 'monospace' },
            },
        yAxis: vol
          ? [
              {
                type: 'value',
                gridIndex: 0,
                scale: true,
                axisLabel: { color: '#cbd5e1', fontSize: 9.5, fontFamily: 'monospace' },
                splitLine: { lineStyle: { color: 'rgba(255, 255, 255, 0.07)', type: 'dotted' } },
              },
              {
                type: 'value',
                gridIndex: 1,
                scale: true,
                splitNumber: 2,
                axisLabel: { show: false },
                axisLine: { show: false },
                axisTick: { show: false },
                splitLine: { show: false },
              },
            ]
          : {
              type: 'value',
              scale: true,
              axisLabel: { color: '#cbd5e1', fontSize: 9.5, fontFamily: 'monospace' },
              splitLine: { lineStyle: { color: 'rgba(255, 255, 255, 0.07)', type: 'dotted' } },
            },
        dataZoom: [
          { type: 'inside', xAxisIndex: vol ? [0, 1] : [0], start: 0, end: 100 },
          {
            type: 'slider',
            xAxisIndex: vol ? [0, 1] : [0],
            height: 11,
            bottom: 2,
            start: 0,
            end: 100,
            borderColor: 'rgba(255, 255, 255, 0.14)',
            backgroundColor: 'rgba(255, 255, 255, 0.02)',
            fillerColor: 'rgba(255, 255, 255, 0.12)',
            textStyle: { color: '#94a3b8', fontSize: 8.5, fontFamily: 'monospace' },
          },
        ],
        series: dualSeries,
      };
    }

    // -------------------------------------------------------------------------
    // B. MONOCHROME QUANT HUD LINE / AREA / SMOOTHED / STACKED / STEP MODE
    // -------------------------------------------------------------------------
    const hasSecondary = spec.series.some((s) => (s.yAxisIndex ?? 0) > 0);
    const monoPalette = ['#ffffff', '#94a3b8', '#cbd5e1', '#64748b'];

    const seriesList = spec.series.map((s, idx) => {
      const strokeColor = useColoredMultiSeries
        ? s.color
        : monoPalette[idx % monoPalette.length]!;
      const isPrimary = idx === 0 || activeVariant === 'stacked_area';
      const useStep = activeVariant === 'step' && idx === 0 ? 'end' : false;
      const useSmooth =
        useStep ? false : activeVariant === 'basic' ? false : idx > 0 ? s.smooth : true;
      const useArea =
        isPrimary &&
        (activeVariant === 'area' ||
          activeVariant === 'stacked_area' ||
          (isForecastCone && activeVariant === 'smoothed'));

      const item: Record<string, any> = {
        name: s.name,
        type: 'line',
        yAxisIndex: s.yAxisIndex ?? 0,
        data: s.data,
        smooth: useSmooth,
        ...(useStep ? { step: useStep } : {}),
        ...(activeVariant === 'stacked_area' ? { stack: 'total' } : {}),
        showSymbol: s.data.length <= 18,
        symbolSize: 4,
        itemStyle: { color: strokeColor },
        lineStyle: {
          width: idx === 0 ? 1.9 : 1.3,
          color: strokeColor,
          type: s.lineType || 'solid',
        },
      };

      if (useArea) {
        item.areaStyle = {
          opacity: activeVariant === 'stacked_area' ? 0.26 : 0.18,
          color: {
            type: 'linear',
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: strokeColor },
              { offset: 1, color: 'rgba(5, 5, 6, 0.01)' },
            ],
          },
        };
      }

      if (idx === 0 && markLines.length > 0) {
        item.markLine = {
          silent: true,
          symbol: ['none', 'none'],
          label: {
            color: '#e2e8f0',
            fontSize: 9,
            fontFamily: 'monospace',
            position: 'insideEndTop',
            formatter: '{b}',
          },
          data: markLines.map((ml) => ({
            name: ml.label,
            yAxis: ml.yValue,
            lineStyle: {
              color: useColoredMultiSeries && ml.color ? ml.color : 'rgba(255, 255, 255, 0.32)',
              type: 'dashed',
              width: 1,
            },
          })),
        };
      }

      return item;
    });

    const yAxes = [
      {
        type: 'value',
        scale: true,
        axisLabel: { color: '#cbd5e1', fontSize: 9.5, fontFamily: 'monospace' },
        splitLine: { lineStyle: { color: 'rgba(255, 255, 255, 0.07)', type: 'dotted' } },
      },
      ...(hasSecondary
        ? [
            {
              type: 'value',
              scale: true,
              axisLabel: { color: '#94a3b8', fontSize: 9.5, fontFamily: 'monospace' },
              splitLine: { show: false },
            },
          ]
        : []),
    ];

    return {
      backgroundColor: 'transparent',
      animationDuration: 360,
      tooltip: {
        trigger: 'axis',
        confine: true,
        axisPointer: {
          type: 'cross',
          lineStyle: { color: 'rgba(255, 255, 255, 0.35)', type: 'dashed' },
        },
        backgroundColor: 'rgba(5, 5, 7, 0.96)',
        borderColor: 'rgba(255, 255, 255, 0.26)',
        textStyle: { color: '#f8fafc', fontSize: 10.5, fontFamily: 'monospace' },
      },
      legend: {
        show: spec.series.length > 1,
        type: 'scroll',
        top: 0,
        icon: 'roundRect',
        itemWidth: 10,
        itemHeight: 4,
        textStyle: { color: '#cbd5e1', fontSize: 9.5, fontFamily: 'monospace' },
      },
      grid: {
        top: spec.series.length > 1 ? 26 : 12,
        left: 8,
        right: hasSecondary ? 12 : 10,
        bottom: spec.xAxisCategories.length > 16 ? 32 : 12,
        containLabel: true,
      },
      xAxis: {
        type: 'category',
        boundaryGap: false,
        data: spec.xAxisCategories,
        axisLine: { lineStyle: { color: 'rgba(255, 255, 255, 0.18)' } },
        axisLabel: { color: '#94a3b8', fontSize: 9, fontFamily: 'monospace' },
      },
      yAxis: hasSecondary ? yAxes : yAxes[0],
      dataZoom:
        spec.xAxisCategories.length > 16
          ? [
              { type: 'inside', start: 0, end: 100 },
              {
                type: 'slider',
                height: 11,
                bottom: 2,
                borderColor: 'rgba(255, 255, 255, 0.14)',
                backgroundColor: 'rgba(255, 255, 255, 0.02)',
                fillerColor: 'rgba(255, 255, 255, 0.12)',
                textStyle: { color: '#94a3b8', fontSize: 8.5, fontFamily: 'monospace' },
              },
            ]
          : [{ type: 'inside', start: 0, end: 100 }],
      series: seriesList,
    };
  }, [
    activeVariant,
    isCandlestickMode,
    isForecastCone,
    isTerrainMode,
    spec.markLines,
    spec.ohlcData,
    spec.series,
    spec.title,
    spec.unit,
    spec.volumeData,
    spec.xAxisCategories,
    terrainLayers,
    useColoredMultiSeries,
  ]);

  useEffect(() => {
    if (!isNearViewport) return;
    const el = containerRef.current;
    if (!el) return;

    const dpr = Math.min(
      typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
      isMobile ? 1.25 : 2
    );
    const chart = echarts.init(el, undefined, {
      renderer: 'canvas',
      devicePixelRatio: dpr,
    });
    instanceRef.current = chart;
    chart.setOption(computedOption, true);

    let resizeRaf: number | null = null;
    const observer = new ResizeObserver(() => {
      if (resizeRaf !== null) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = null;
        if (instanceRef.current === chart) {
          chart.resize();
        }
      });
    });
    observer.observe(el);

    return () => {
      if (resizeRaf !== null) cancelAnimationFrame(resizeRaf);
      observer.disconnect();
      chart.dispose();
      instanceRef.current = null;
    };
  }, [computedOption, isNearViewport, isMobile]);

  const handleExportPng = useCallback(() => {
    const chart = instanceRef.current;
    if (!chart) return;
    try {
      const dataUrl = chart.getDataURL({
        type: 'png',
        pixelRatio: 2,
        backgroundColor: '#050506',
      });
      const link = document.createElement('a');
      link.href = dataUrl;
      link.download = `${spec.chartId || 'sui-quant-terrain'}.png`;
      link.click();
    } catch {
      // ignore export errors
    }
  }, [spec.chartId]);

  const changePct = spec.stats?.changePct;
  const isPositive = typeof changePct === 'number' && changePct >= 0;

  const recentTelemetryRows = useMemo(() => {
    const pts = spec.series[0]?.data || [];
    const out: Array<{ label: string; value: string }> = [];
    for (let i = Math.max(0, pts.length - 3); i < pts.length; i++) {
      const v = pts[i];
      if (typeof v === 'number' && Number.isFinite(v)) {
        out.push({
          label: spec.xAxisCategories[i] || `T-${pts.length - 1 - i}`,
          value: formatCompactMetric(v, spec.unit),
        });
      }
    }
    return out;
  }, [spec.series, spec.unit, spec.xAxisCategories]);

  const switcherModes = useMemo(() => {
    if (isForecastCone) {
      const forecastModes: Array<[EChartsLineVariantClient, string]> = [
        ['smoothed', '✦ CONE'],
        ['area', 'AREA'],
        ['basic', 'LINE'],
      ];
      return forecastModes;
    }
    const modes: Array<[EChartsLineVariantClient, string]> = [
      ['stipple_terrain', '◈ TERRAIN'],
      ...(hasOhlcData ? ([['candlestick', '🕯 CANDLES']] as Array<[EChartsLineVariantClient, string]>) : []),
      ['area', 'AREA'],
      ['basic', 'LINE'],
      ['step', 'STEP'],
    ];
    return modes;
  }, [hasOhlcData, isForecastCone]);

  return (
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
      {/* Architectural Corner Registration Marks (`_ (4).jpeg` HUD Framing) */}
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

      {/* Top HUD Console Bar */}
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
            SYS.ONCHAIN // {spec.metric.toUpperCase()} • {spec.timeframe.toUpperCase()}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span
              style={{
                fontSize: 12.5,
                fontWeight: 700,
                letterSpacing: '0.04em',
                color: '#ffffff',
                border: '1px solid rgba(255, 255, 255, 0.28)',
                padding: '2px 7px',
                background: 'rgba(255, 255, 255, 0.04)',
              }}
            >
              {spec.title.toUpperCase()}
            </span>
            <span style={{ fontSize: 10, color: 'rgba(203, 213, 225, 0.68)' }}>
              {spec.subtitle}
            </span>
          </div>
        </div>

        {/* Monochrome Quant HUD Mode Switcher */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          {switcherModes.map(([modeId, label]) => {
            const active = activeVariant === modeId;
            return (
              <button
                key={modeId}
                type="button"
                onClick={() => setActiveVariant(modeId)}
                style={{
                  background: active ? 'rgba(255, 255, 255, 0.16)' : 'rgba(255, 255, 255, 0.02)',
                  border: active
                    ? '1px solid rgba(255, 255, 255, 0.65)'
                    : '1px solid rgba(255, 255, 255, 0.14)',
                  color: active ? '#ffffff' : 'rgba(148, 163, 184, 0.85)',
                  borderRadius: 3,
                  padding: '3px 7px',
                  fontSize: 9.5,
                  fontFamily: 'monospace',
                  fontWeight: 700,
                  letterSpacing: '0.05em',
                  cursor: 'pointer',
                }}
              >
                {label}
              </button>
            );
          })}
          <button
            type="button"
            onClick={handleExportPng}
            title="Export High-Res Quant HUD PNG"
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
        </div>
      </div>

      {/* Telemetry Readout & Micro-Ledger Strip (Modeled on Top-Left & Top-Right of `_ (4).jpeg`) */}
      {spec.stats && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'stretch',
            gap: 12,
            flexWrap: 'wrap',
            padding: '6px 10px',
            background: 'rgba(255, 255, 255, 0.02)',
            border: '1px solid rgba(255, 255, 255, 0.09)',
          }}
        >
          {/* Left Coordinate Matrix */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: isMobile ? 'repeat(2, minmax(0, 1fr))' : 'repeat(2, minmax(105px, auto))',
              gap: isMobile ? '3px 10px' : '3px 16px',
              fontSize: 10,
              alignContent: 'center',
              minWidth: 0,
              flex: isMobile ? '1 1 100%' : undefined,
            }}
          >
            <div>
              <span style={{ color: '#64748b' }}>HIGH // </span>
              <span style={{ color: '#f8fafc' }}>
                {formatCompactMetric(spec.stats.max, spec.unit)}
              </span>
            </div>
            <div>
              <span style={{ color: '#64748b' }}>OPEN // </span>
              <span style={{ color: '#cbd5e1' }}>
                {formatCompactMetric(spec.stats.first, spec.unit)}
              </span>
            </div>
            <div>
              <span style={{ color: '#64748b' }}>LOW  // </span>
              <span style={{ color: '#cbd5e1' }}>
                {formatCompactMetric(spec.stats.min, spec.unit)}
              </span>
            </div>
            <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 180 }}>
              <span style={{ color: '#64748b' }}>SRC  // </span>
              <span style={{ color: '#94a3b8' }}>{spec.stats.source}</span>
            </div>
          </div>

          {/* Right Headline Tabular Figure + Micro-Tick Rows */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginLeft: 'auto' }}>
            {!isMobile && recentTelemetryRows.length > 0 && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 1,
                  paddingRight: 12,
                  borderRight: '1px solid rgba(255, 255, 255, 0.1)',
                  fontSize: 9,
                  color: '#94a3b8',
                }}
              >
                {recentTelemetryRows.map((row, idx) => (
                  <div
                    key={`${row.label}-${idx}`}
                    style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}
                  >
                    <span style={{ color: '#64748b' }}>• {row.label}</span>
                    <span style={{ color: '#e2e8f0' }}>{row.value}</span>
                  </div>
                ))}
              </div>
            )}

            <div style={{ textAlign: 'right' }}>
              <div
                style={{
                  fontSize: isMobile ? 16 : 19,
                  fontWeight: 700,
                  letterSpacing: '-0.02em',
                  color: '#ffffff',
                  lineHeight: 1.15,
                }}
              >
                {formatCompactMetric(spec.stats.latest, spec.unit)}
              </div>
              {typeof changePct === 'number' && (
                <div
                  style={{
                    fontSize: 10,
                    letterSpacing: '0.06em',
                    color: isPositive ? '#f8fafc' : '#94a3b8',
                    marginTop: 2,
                  }}
                >
                  [{isPositive ? '+' : ''}
                  {changePct.toFixed(2)}% • {spec.stats.pointsCount} PTS]
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Apache ECharts Canvas Mount (Upper Stippled Point-Cloud Ridge + Lower Impulse Console) */}
      <div style={{ position: 'relative', width: '100%' }}>
        {!isNearViewport && (
          <div style={{ position: 'absolute', inset: 0, zIndex: 1 }}>
            <ShimmerChartSurface
              height={
                isTerrainMode || isCandlestickMode
                  ? isMobile
                    ? 300
                    : 350
                  : isMobile
                    ? 230
                    : 270
              }
            />
          </div>
        )}
        <div
          ref={containerRef}
          style={{
            width: '100%',
            minWidth: 0,
            touchAction: 'pan-y',
            height:
              isTerrainMode || isCandlestickMode
                ? isMobile
                  ? 280
                  : 350
                : isMobile
                  ? 220
                  : 270,
          }}
        />
      </div>

      {/* Footer Console Micro-Caption (`NetReal Console` nod to `_ (4).jpeg`) */}
      {(isTerrainMode || isCandlestickMode) && (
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
          <span>
            {isTerrainMode ? 'TOPOGRAPHIC STIPPLE RIDGE // LIVE SERIES' : 'OHLC CANDLESTICK MATRIX'}
          </span>
          <span>IMPULSE &amp; VOLUME CONSOLE // DRAG OR SCROLL TO ZOOM</span>
        </div>
      )}
    </div>
  );
});

export default OnChainEChartsLineCard;
