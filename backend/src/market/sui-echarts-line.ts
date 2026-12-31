import crypto from 'node:crypto';
import {
  getLatestLaunchedToken,
  getRecentAssetTransfers,
  getTradesForTunnel,
} from '../db.js';
import { resolveSuiNSName } from '../iwallet_zk.js';
import { fetchRealtimeSuiPrice } from '../price/sui-price.js';
import {
  computeBollingerBands,
  computeEmaSeries,
  computePivotLevels,
  computeSma,
  fetchPoolOhlcvCandles,
  inspectSuiTrades,
  resolveBestSuiPoolForAsset,
  type AnalysisTimeframe,
  type MarketFetchFn,
  type OhlcvCandle,
} from './sui-market-intel.js';
import { inspectSuiNftTrades, type SuiNftIntelDeps } from './sui-nft-intel.js';
import { gatherMarketResearchEvidence } from '../market-research/market-data.js';
import {
  computeQuantForecast,
  normalizeForecastHorizon,
} from '../market-research/quant-forecast.js';

export type EChartsLineVariant =
  | 'stipple_terrain'
  | 'candlestick'
  | 'basic'
  | 'smoothed'
  | 'area'
  | 'stacked_area'
  | 'step';

export type EChartsLineMetric =
  | 'token_price'
  | 'token_forecast'
  | 'multi_token_compare'
  | 'sui_tvl'
  | 'dex_cvd'
  | 'bonding_curve'
  | 'nft_sales'
  | 'vault_activity';

/**
 * Exact Apache ECharts candlestick tuple order: [open, close, lowest, highest]
 * Reference: https://echarts.apache.org/examples/en/index.html#chart-type-candlestick
 */
export type EChartsOhlcTuple = [open: number, close: number, low: number, high: number];

export interface EChartsVolumeBarPoint {
  value: number;
  direction: 1 | -1; // 1 = bullish (close >= open), -1 = bearish (close < open)
}

export interface EChartsLineSeriesItem {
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
}

export interface EChartsMarkLineItem {
  label: string;
  yValue: number;
  color: string;
  labelPosition?: 'insideStartTop' | 'insideStartBottom' | 'insideEndTop' | 'insideEndBottom';
}

export interface EChartsLineChartSpec {
  kind: 'echarts_line_chart';
  chartId: string;
  title: string;
  subtitle: string;
  metric: EChartsLineMetric;
  variant: EChartsLineVariant;
  timeframe: AnalysisTimeframe;
  unit: string;
  xAxisCategories: string[];
  ohlcData?: EChartsOhlcTuple[];
  volumeData?: EChartsVolumeBarPoint[];
  series: EChartsLineSeriesItem[];
  markLines: EChartsMarkLineItem[];
  stats: {
    latest: number | null;
    first: number | null;
    min: number | null;
    max: number | null;
    changePct: number | null;
    pointsCount: number;
    source: string;
  };
  echartsOption: Record<string, any>;
  generatedAt: string;
}

export interface BuildOnChainEChartsLineOptions {
  metric?: EChartsLineMetric;
  asset?: string;
  compareAssets?: string[];
  collection?: string;
  vaultTarget?: string;
  callerAddress?: string;
  callerVaultId?: string | null;
  timeframe?: AnalysisTimeframe;
  variant?: EChartsLineVariant;
  includeIndicators?: boolean;
  limit?: number;
  points?: number;
  title?: string;
  horizon?: string;
  forecastOverlay?: {
    asset: string;
    horizon: string;
    spotPriceUsd: number;
    directionalBias: string;
    confidenceScore: number;
    historicalCandles: OhlcvCandle[];
    projectionSeries: {
      timestampsSec: number[];
      basePath: number[];
      bullPath: number[];
      bearPath: number[];
    };
    supportUsd?: number | null;
    resistanceUsd?: number | null;
    invalidationUsd?: number | null;
    sourceLabel?: string;
  };
  fetchFn?: MarketFetchFn;
  nftDeps?: SuiNftIntelDeps;
  getLatestTokenFn?: (
    symbol?: string,
    creatorAddress?: string
  ) => Promise<
    | {
        token_symbol: string;
        token_name: string;
        tunnel_object_id?: string | null;
        status?: string | null;
      }
    | undefined
  >;
  getTunnelTradesFn?: typeof getTradesForTunnel;
  getTransfersFn?: typeof getRecentAssetTransfers;
}

const PALETTE = [
  '#34d399', // Emerald
  '#ff9429', // Warm Amber
  '#38bdf8', // Sky
  '#c084fc', // Violet
  '#fb7185', // Rose
  '#facc15', // Gold
];

function roundChartVal(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const abs = Math.abs(n);
  if (abs === 0) return 0;
  if (abs >= 1_000) return Number(n.toFixed(2));
  if (abs >= 1) return Number(n.toFixed(4));
  if (abs >= 0.001) return Number(n.toFixed(6));
  return Number(n.toPrecision(4));
}

function formatEpochLabel(tsSec: number, timeframe: AnalysisTimeframe): string {
  const d = new Date(tsSec * 1000);
  if (Number.isNaN(d.getTime())) return String(tsSec);
  if (timeframe === '1d') {
    return d.toISOString().slice(5, 10); // MM-DD
  }
  if (timeframe === '4h' || timeframe === '1h') {
    const md = d.toISOString().slice(5, 10);
    const hm = d.toISOString().slice(11, 16);
    return `${md} ${hm}`;
  }
  return d.toISOString().slice(11, 16); // HH:MM
}

function buildAlignedEmaSeries(closes: ReadonlyArray<number>, period: number): Array<number | null> {
  const raw = computeEmaSeries(closes, period);
  if (raw.length === 0) return [];
  const padLen = Math.max(0, closes.length - raw.length);
  return [...new Array<null>(padLen).fill(null), ...raw.map((v) => roundChartVal(v))];
}

function deriveSyntheticOhlcFromSeries(
  prices: ReadonlyArray<number>,
  volumes?: ReadonlyArray<number>
): { ohlcData: EChartsOhlcTuple[]; volumeData: EChartsVolumeBarPoint[] } {
  const ohlcData: EChartsOhlcTuple[] = [];
  const volumeData: EChartsVolumeBarPoint[] = [];

  for (let i = 0; i < prices.length; i++) {
    const close = roundChartVal(prices[i] ?? 0);
    const open = roundChartVal(i > 0 ? (prices[i - 1] ?? close) : close);
    const low = roundChartVal(Math.min(open, close));
    const high = roundChartVal(Math.max(open, close));
    const vol = roundChartVal(Math.max(0, volumes?.[i] ?? Math.abs(close - open)));
    ohlcData.push([open, close, low, high]);
    volumeData.push({
      value: vol,
      direction: close >= open ? 1 : -1,
    });
  }

  return { ohlcData, volumeData };
}

function computeSeriesStats(
  values: Array<number | null>,
  source: string,
  ohlcOverride?: ReadonlyArray<EChartsOhlcTuple>
): EChartsLineChartSpec['stats'] {
  const finite = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (finite.length === 0) {
    return {
      latest: null,
      first: null,
      min: null,
      max: null,
      changePct: null,
      pointsCount: 0,
      source,
    };
  }
  const first = ohlcOverride && ohlcOverride.length > 0 ? ohlcOverride[0]![0] : finite[0]!;
  const latest = finite[finite.length - 1]!;
  const min =
    ohlcOverride && ohlcOverride.length > 0
      ? Math.min(...ohlcOverride.map((c) => c[2]))
      : Math.min(...finite);
  const max =
    ohlcOverride && ohlcOverride.length > 0
      ? Math.max(...ohlcOverride.map((c) => c[3]))
      : Math.max(...finite);
  const changePct =
    Math.abs(first) > 1e-12 ? Number((((latest - first) / Math.abs(first)) * 100).toFixed(2)) : 0;

  return {
    latest: roundChartVal(latest),
    first: roundChartVal(first),
    min: roundChartVal(min),
    max: roundChartVal(max),
    changePct,
    pointsCount: finite.length,
    source,
  };
}

function deriveImpulseVolumeData(values: ReadonlyArray<number>): EChartsVolumeBarPoint[] {
  if (values.length === 0) return [];
  const minV = Math.min(...values);
  const maxV = Math.max(...values);
  const floorStep = Math.max(1e-6, (maxV - minV) * 0.045);

  return values.map((val, idx) => {
    const prev = idx > 0 ? values[idx - 1]! : val;
    const delta = val - prev;
    return {
      value: roundChartVal(Math.max(floorStep, Math.abs(delta))),
      direction: delta >= 0 ? 1 : -1,
    };
  });
}

function applyVariantFlags(
  variant: EChartsLineVariant,
  idx: number
): Pick<EChartsLineSeriesItem, 'smooth' | 'area' | 'stack' | 'step'> {
  switch (variant) {
    case 'smoothed':
      return { smooth: true, area: false };
    case 'stipple_terrain':
    case 'area':
    case 'candlestick':
      return { smooth: true, area: idx === 0 };
    case 'stacked_area':
      return { smooth: true, area: true, stack: 'total' };
    case 'step':
      return { smooth: false, area: false, step: 'end' };
    case 'basic':
    default:
      return { smooth: false, area: false };
  }
}

/**
 * Builds a pure JSON-serializable Apache ECharts `option` configuration matching both:
 * - https://echarts.apache.org/examples/en/index.html#chart-type-candlestick (OHLC Candlestick +
 *   Directional Volume Bar Dual-Grid + EMA/Bollinger/Pivot Overlays + Linked Crosshair & DataZoom)
 * - https://echarts.apache.org/examples/en/index.html#chart-type-line (Basic Line, Smoothed Line,
 *   Basic Area, Stacked Line/Area, Step Line, MarkPoint & MarkLine).
 */
export function buildApacheEChartsOption(params: {
  xAxisCategories: string[];
  series: EChartsLineSeriesItem[];
  markLines: EChartsMarkLineItem[];
  unit: string;
  variant?: EChartsLineVariant;
  ohlcData?: EChartsOhlcTuple[];
  volumeData?: EChartsVolumeBarPoint[];
  candlestickName?: string;
  hasSecondaryAxis?: boolean;
  secondaryUnit?: string;
}): Record<string, any> {
  const {
    xAxisCategories,
    series,
    markLines,
    unit,
    variant,
    ohlcData,
    volumeData,
    candlestickName,
    hasSecondaryAxis,
    secondaryUnit,
  } = params;

  // ---------------------------------------------------------------------------
  // A0. OBSIDIAN STIPPLED POINT-CLOUD TERRAIN + IMPULSE CONSOLE (`stipple_terrain`)
  // ---------------------------------------------------------------------------
  if (variant === 'stipple_terrain' && series.length > 0) {
    const primary = series[0]!;
    const hasVolume = Array.isArray(volumeData) && volumeData.length === xAxisCategories.length;
    const terrainSeries: Array<Record<string, any>> = [
      {
        name: primary.name,
        type: 'line',
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: primary.data,
        smooth: true,
        showSymbol: false,
        itemStyle: { color: '#ffffff' },
        lineStyle: {
          width: 1.5,
          color: 'rgba(255, 255, 255, 0.92)',
          shadowBlur: 8,
          shadowColor: 'rgba(255, 255, 255, 0.35)',
        },
        areaStyle: {
          color: {
            type: 'linear',
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: 'rgba(255, 255, 255, 0.36)' },
              { offset: 0.55, color: 'rgba(226, 232, 240, 0.12)' },
              { offset: 1, color: 'rgba(5, 5, 6, 0.02)' },
            ],
          },
        },
        ...(markLines.length > 0
          ? {
              markLine: {
                silent: true,
                symbol: ['none', 'none'],
                label: { color: '#e2e8f0', fontSize: 9.5, position: 'insideEndTop' },
                data: markLines.map((ml) => ({
                  name: ml.label,
                  yAxis: ml.yValue,
                  lineStyle: {
                    color: 'rgba(255, 255, 255, 0.34)',
                    type: 'dashed',
                    width: 1,
                  },
                })),
              },
            }
          : {}),
      },
      ...series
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
          lineStyle: {
            width: 1,
            color: idx === 0 ? 'rgba(226, 232, 240, 0.55)' : 'rgba(148, 163, 184, 0.42)',
            type: 'dashed',
          },
        })),
    ];

    if (hasVolume) {
      terrainSeries.push({
        name: 'Impulse / Vol',
        type: 'bar',
        xAxisIndex: 1,
        yAxisIndex: 1,
        barMaxWidth: 3,
        data: volumeData!.map((v) => ({
          value: v.value,
          itemStyle: {
            color:
              v.direction >= 0 ? 'rgba(255, 255, 255, 0.72)' : 'rgba(148, 163, 184, 0.34)',
          },
        })),
      });
    }

    return {
      backgroundColor: '#050506',
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'cross', lineStyle: { color: 'rgba(255,255,255,0.35)' } },
        backgroundColor: 'rgba(6, 6, 8, 0.96)',
        borderColor: 'rgba(255, 255, 255, 0.24)',
        textStyle: { color: '#f8fafc', fontSize: 11 },
      },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      grid: hasVolume
        ? [
            { top: 24, left: 10, right: 10, height: '58%', containLabel: true },
            { top: '74%', left: 10, right: 10, height: '15%', containLabel: true },
          ]
        : [{ top: 24, left: 10, right: 10, bottom: 34, containLabel: true }],
      xAxis: hasVolume
        ? [
            { type: 'category', gridIndex: 0, boundaryGap: false, data: xAxisCategories },
            {
              type: 'category',
              gridIndex: 1,
              boundaryGap: true,
              data: xAxisCategories,
              axisLabel: { show: false },
            },
          ]
        : { type: 'category', boundaryGap: false, data: xAxisCategories },
      yAxis: hasVolume
        ? [
            { type: 'value', gridIndex: 0, scale: true, name: unit },
            {
              type: 'value',
              gridIndex: 1,
              scale: true,
              splitNumber: 2,
              axisLabel: { show: false },
              splitLine: { show: false },
            },
          ]
        : { type: 'value', scale: true, name: unit },
      dataZoom: [
        { type: 'inside', xAxisIndex: hasVolume ? [0, 1] : [0], start: 0, end: 100 },
        { type: 'slider', xAxisIndex: hasVolume ? [0, 1] : [0], height: 13, bottom: 4, start: 0, end: 100 },
      ],
      series: terrainSeries,
    };
  }

  // ---------------------------------------------------------------------------
  // A. APACHE ECHARTS CANDLESTICK + SYNCHRONIZED DIRECTIONAL VOLUME DUAL-GRID
  // ---------------------------------------------------------------------------
  if (variant === 'candlestick' && Array.isArray(ohlcData) && ohlcData.length > 0) {
    const hasVolume = Array.isArray(volumeData) && volumeData.length === ohlcData.length;
    const primaryLabel = candlestickName || series[0]?.name || 'OHLC';

    const candleSeries: Record<string, any> = {
      name: primaryLabel,
      type: 'candlestick',
      xAxisIndex: 0,
      yAxisIndex: 0,
      data: ohlcData,
      itemStyle: {
        color: '#10b981',
        color0: '#f43f5e',
        borderColor: '#34d399',
        borderColor0: '#fb7185',
        borderWidth: 1.25,
      },
      markPoint: {
        symbolSize: 42,
        label: { color: '#fff7ed', fontSize: 10 },
        data: [
          {
            name: 'High',
            type: 'max',
            valueDim: 'highest',
            itemStyle: { color: '#10b981' },
          },
          {
            name: 'Low',
            type: 'min',
            valueDim: 'lowest',
            itemStyle: { color: '#f43f5e' },
          },
        ],
      },
    };

    if (markLines.length > 0) {
      candleSeries.markLine = {
        silent: true,
        symbol: ['none', 'none'],
        label: {
          color: '#fed7aa',
          fontSize: 10,
          position: 'insideEndTop',
        },
        data: markLines.map((ml) => ({
          name: ml.label,
          yAxis: ml.yValue,
          ...(ml.labelPosition ? { label: { position: ml.labelPosition } } : {}),
          lineStyle: {
            color: ml.color,
            type: 'dashed',
            width: 1.2,
          },
        })),
      };
    }

    const overlayLineSeries = series
      .slice(1)
      .filter((s) => (s.yAxisIndex ?? 0) === 0)
      .map((s) => ({
        name: s.name,
        type: 'line',
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: s.data,
        smooth: true,
        showSymbol: false,
        itemStyle: { color: s.color },
        lineStyle: {
          width: 1.75,
          color: s.color,
          type: s.lineType || 'solid',
          opacity: 0.92,
        },
      }));

    const composedSeries: Array<Record<string, any>> = [candleSeries, ...overlayLineSeries];

    if (hasVolume) {
      composedSeries.push({
        name: 'Volume',
        type: 'bar',
        xAxisIndex: 1,
        yAxisIndex: 1,
        barMaxWidth: 18,
        data: volumeData!.map((v) => ({
          value: v.value,
          itemStyle: {
            color:
              v.direction >= 0 ? 'rgba(16, 185, 129, 0.62)' : 'rgba(244, 63, 94, 0.62)',
            borderRadius: [2, 2, 0, 0],
          },
        })),
      });
    }

    return {
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        axisPointer: {
          type: 'cross',
          lineStyle: { color: 'rgba(255, 165, 90, 0.45)' },
        },
        backgroundColor: 'rgba(15, 9, 5, 0.95)',
        borderColor: 'rgba(255, 165, 90, 0.36)',
        textStyle: { color: '#fff7ed', fontSize: 11.5 },
      },
      axisPointer: {
        link: [{ xAxisIndex: 'all' }],
        label: { backgroundColor: '#1e293b' },
      },
      legend: {
        show: true,
        top: 0,
        textStyle: { color: '#fed7aa', fontSize: 10.5 },
      },
      grid: hasVolume
        ? [
            {
              top: 32,
              left: 12,
              right: 12,
              height: '55%',
              containLabel: true,
            },
            {
              top: '73%',
              left: 12,
              right: 12,
              height: '15%',
              containLabel: true,
            },
          ]
        : [
            {
              top: 32,
              left: 12,
              right: 12,
              bottom: 42,
              containLabel: true,
            },
          ],
      xAxis: hasVolume
        ? [
            {
              type: 'category',
              gridIndex: 0,
              boundaryGap: true,
              data: xAxisCategories,
              scale: true,
              min: 'dataMin',
              max: 'dataMax',
              axisLine: { lineStyle: { color: 'rgba(255, 247, 237, 0.18)' } },
              axisLabel: { color: '#94a3b8', fontSize: 10 },
            },
            {
              type: 'category',
              gridIndex: 1,
              boundaryGap: true,
              data: xAxisCategories,
              scale: true,
              min: 'dataMin',
              max: 'dataMax',
              axisLine: { lineStyle: { color: 'rgba(255, 247, 237, 0.12)' } },
              axisTick: { show: false },
              splitLine: { show: false },
              axisLabel: { show: false },
            },
          ]
        : {
            type: 'category',
            boundaryGap: true,
            data: xAxisCategories,
            scale: true,
            min: 'dataMin',
            max: 'dataMax',
            axisLine: { lineStyle: { color: 'rgba(255, 247, 237, 0.18)' } },
            axisLabel: { color: '#94a3b8', fontSize: 10 },
          },
      yAxis: hasVolume
        ? [
            {
              type: 'value',
              gridIndex: 0,
              scale: true,
              name: unit,
              nameTextStyle: { color: '#94a3b8', fontSize: 10 },
              axisLabel: { color: '#cbd5e1', fontSize: 10.5 },
              splitLine: {
                lineStyle: { color: 'rgba(255, 247, 237, 0.08)', type: 'dashed' },
              },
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
            name: unit,
            nameTextStyle: { color: '#94a3b8', fontSize: 10 },
            axisLabel: { color: '#cbd5e1', fontSize: 10.5 },
            splitLine: {
              lineStyle: { color: 'rgba(255, 247, 237, 0.08)', type: 'dashed' },
            },
          },
      dataZoom: hasVolume
        ? [
            { type: 'inside', xAxisIndex: [0, 1], start: 0, end: 100 },
            {
              type: 'slider',
              xAxisIndex: [0, 1],
              height: 15,
              bottom: 4,
              start: 0,
              end: 100,
              borderColor: 'rgba(255, 247, 237, 0.12)',
              fillerColor: 'rgba(52, 211, 153, 0.18)',
              textStyle: { color: '#94a3b8', fontSize: 9.5 },
            },
          ]
        : [
            { type: 'inside', xAxisIndex: [0], start: 0, end: 100 },
            {
              type: 'slider',
              xAxisIndex: [0],
              height: 15,
              bottom: 4,
              start: 0,
              end: 100,
              borderColor: 'rgba(255, 247, 237, 0.12)',
              fillerColor: 'rgba(52, 211, 153, 0.18)',
              textStyle: { color: '#94a3b8', fontSize: 9.5 },
            },
          ],
      series: composedSeries,
    };
  }

  // ---------------------------------------------------------------------------
  // B. APACHE ECHARTS LINE / AREA / SMOOTHED / STACKED / STEP CONFIGURATION
  // ---------------------------------------------------------------------------
  const echartsSeries = series.map((s, idx) => {
    const overrideFlags =
      variant && variant !== 'candlestick' ? applyVariantFlags(variant, idx) : null;
    const effectiveStep = overrideFlags ? overrideFlags.step : s.step;
    const effectiveSmooth = effectiveStep
      ? false
      : overrideFlags
        ? idx === 0
          ? overrideFlags.smooth
          : Boolean(s.smooth)
        : Boolean(s.smooth);
    const effectiveArea = overrideFlags
      ? overrideFlags.area
      : Boolean(s.area);
    const effectiveStack = overrideFlags?.stack ?? s.stack;

    const base: Record<string, any> = {
      name: s.name,
      type: 'line',
      yAxisIndex: s.yAxisIndex ?? 0,
      data: s.data,
      smooth: effectiveSmooth,
      ...(effectiveStep ? { step: effectiveStep } : {}),
      ...(effectiveStack ? { stack: effectiveStack } : {}),
      showSymbol: s.data.length <= 24,
      symbolSize: 6,
      itemStyle: { color: s.color },
      lineStyle: {
        width: idx === 0 ? 2.6 : 1.9,
        color: s.color,
        type: s.lineType || 'solid',
      },
    };

    if (effectiveArea) {
      base.areaStyle = {
        opacity: effectiveStack ? 0.34 : 0.22,
        color: {
          type: 'linear',
          x: 0,
          y: 0,
          x2: 0,
          y2: 1,
          colorStops: [
            { offset: 0, color: s.color },
            { offset: 1, color: 'rgba(10, 5, 2, 0.02)' },
          ],
        },
      };
    }

    if (s.showMinMaxMarks) {
      base.markPoint = {
        symbolSize: 44,
        label: { color: '#fff7ed', fontSize: 10 },
        data: [
          { type: 'max', name: 'High' },
          { type: 'min', name: 'Low' },
        ],
      };
    }

    if (idx === 0 && markLines.length > 0) {
      base.markLine = {
        silent: true,
        symbol: ['none', 'none'],
        label: {
          color: '#fed7aa',
          fontSize: 10,
          position: 'insideEndTop',
        },
        data: markLines.map((ml) => ({
          name: ml.label,
          yAxis: ml.yValue,
          ...(ml.labelPosition ? { label: { position: ml.labelPosition } } : {}),
          lineStyle: {
            color: ml.color,
            type: 'dashed',
            width: 1.2,
          },
        })),
      };
    }

    return base;
  });

  const yAxes: Array<Record<string, any>> = [
    {
      type: 'value',
      scale: true,
      name: unit,
      nameTextStyle: { color: '#94a3b8', fontSize: 10 },
      axisLabel: { color: '#cbd5e1', fontSize: 10.5 },
      splitLine: { lineStyle: { color: 'rgba(255, 247, 237, 0.08)', type: 'dashed' } },
    },
  ];

  if (hasSecondaryAxis) {
    yAxes.push({
      type: 'value',
      scale: true,
      name: secondaryUnit || '',
      nameTextStyle: { color: '#94a3b8', fontSize: 10 },
      axisLabel: { color: '#cbd5e1', fontSize: 10.5 },
      splitLine: { show: false },
    });
  }

  return {
    backgroundColor: 'transparent',
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'cross' },
      backgroundColor: 'rgba(15, 9, 5, 0.94)',
      borderColor: 'rgba(255, 165, 90, 0.35)',
      textStyle: { color: '#fff7ed', fontSize: 11.5 },
    },
    legend: {
      show: series.length > 1,
      top: 0,
      textStyle: { color: '#fed7aa', fontSize: 11 },
    },
    grid: {
      top: series.length > 1 ? 34 : 18,
      left: 12,
      right: hasSecondaryAxis ? 16 : 12,
      bottom: xAxisCategories.length > 16 ? 42 : 16,
      containLabel: true,
    },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: xAxisCategories,
      axisLine: { lineStyle: { color: 'rgba(255, 247, 237, 0.18)' } },
      axisLabel: { color: '#94a3b8', fontSize: 10 },
    },
    yAxis: hasSecondaryAxis ? yAxes : yAxes[0],
    dataZoom:
      xAxisCategories.length > 16
        ? [
            { type: 'inside', start: 0, end: 100 },
            {
              type: 'slider',
              height: 16,
              bottom: 6,
              borderColor: 'rgba(255, 247, 237, 0.12)',
              fillerColor: 'rgba(52, 211, 153, 0.18)',
              textStyle: { color: '#94a3b8', fontSize: 9.5 },
            },
          ]
        : [{ type: 'inside', start: 0, end: 100 }],
    series: echartsSeries,
  };
}

export async function buildOnChainEChartsLineSpec(
  options: BuildOnChainEChartsLineOptions = {}
): Promise<EChartsLineChartSpec> {
  const fetchFn: MarketFetchFn = options.fetchFn || globalThis.fetch.bind(globalThis);
  const metric: EChartsLineMetric = options.metric || 'token_price';
  const timeframe: AnalysisTimeframe = options.timeframe || '1h';
  const requestedPoints = options.limit ?? options.points ?? 60;
  const maxPts = Math.max(8, Math.min(120, requestedPoints));
  const chartId = `echarts-${metric}-${crypto.randomUUID().slice(0, 8)}`;

  // -------------------------------------------------------------------------
  // 0. PROBABILISTIC FORECAST SCENARIO CONE (`token_forecast`)
  // -------------------------------------------------------------------------
  if (metric === 'token_forecast') {
    const variant: EChartsLineVariant =
      options.variant && options.variant !== 'candlestick' ? options.variant : 'smoothed';

    let overlay = options.forecastOverlay;
    if (!overlay) {
      const targetAsset = (options.asset || 'SUI').trim();
      const horizon = normalizeForecastHorizon(options.horizon || '7d');
      const evidence = await gatherMarketResearchEvidence({
        asset: targetAsset,
        timeframe,
        fetchFn,
      });
      const quant = computeQuantForecast(evidence, horizon);
      overlay = {
        asset: evidence.asset,
        horizon,
        spotPriceUsd: quant.spotPriceUsd,
        directionalBias: quant.directionalBias,
        confidenceScore: quant.confidenceScore,
        historicalCandles: evidence.candles,
        projectionSeries: quant.projectionSeries,
        supportUsd: quant.keyLevels.support[0] ?? null,
        resistanceUsd: quant.keyLevels.resistance[0] ?? null,
        invalidationUsd: quant.keyLevels.invalidationUsd,
        sourceLabel: evidence.venueLabel,
      };
    }

    const histCandles = overlay.historicalCandles.slice(-Math.min(36, maxPts));
    const histCloses =
      histCandles.length > 0
        ? histCandles.map((c) => roundChartVal(c.close))
        : [roundChartVal(overlay.spotPriceUsd)];
    const lastHistClose = histCloses[histCloses.length - 1] ?? roundChartVal(overlay.spotPriceUsd);
    const histLabels =
      histCandles.length > 0
        ? histCandles.map((c) => formatEpochLabel(c.timestampSec, timeframe))
        : ['Spot'];

    const proj = overlay.projectionSeries;
    const futureTf: AnalysisTimeframe = overlay.horizon === '30d' ? '1d' : timeframe;
    const futureLabels = proj.timestampsSec.map((ts, idx) =>
      idx === 0 ? `→ ${formatEpochLabel(ts, futureTf)}` : formatEpochLabel(ts, futureTf)
    );

    const histLen = histCloses.length;
    const futLen = proj.basePath.length;
    const xAxisCategories = [...histLabels, ...futureLabels];
    const nullHistPrefix = new Array<null>(Math.max(0, histLen - 1)).fill(null);
    const nullFutureTail = new Array<null>(futLen).fill(null);

    const series: EChartsLineSeriesItem[] = [
      {
        name: `${overlay.asset} Historical (USD)`,
        data: [...histCloses, ...nullFutureTail],
        color: '#f8fafc',
        smooth: true,
        area: variant === 'area',
        lineType: 'solid',
        showMinMaxMarks: false,
      },
      {
        name: `Bull Scenario (${overlay.horizon})`,
        data: [...nullHistPrefix, lastHistClose, ...proj.bullPath],
        color: '#34d399',
        smooth: true,
        area: false,
        lineType: 'dashed',
      },
      {
        name: `Base Forecast (${overlay.horizon})`,
        data: [...nullHistPrefix, lastHistClose, ...proj.basePath],
        color: '#38bdf8',
        smooth: true,
        area: false,
        lineType: 'dashed',
      },
      {
        name: `Bear Scenario (${overlay.horizon})`,
        data: [...nullHistPrefix, lastHistClose, ...proj.bearPath],
        color: '#fb7185',
        smooth: true,
        area: false,
        lineType: 'dashed',
      },
    ];

    const markLines: EChartsMarkLineItem[] = [
      {
        label: `Spot ($${roundChartVal(overlay.spotPriceUsd)})`,
        yValue: roundChartVal(overlay.spotPriceUsd),
        color: 'rgba(248, 250, 252, 0.45)',
        labelPosition: 'insideStartTop',
      },
    ];
    if (overlay.resistanceUsd && overlay.resistanceUsd > 0) {
      markLines.push({
        label: `R1 ($${roundChartVal(overlay.resistanceUsd)})`,
        yValue: roundChartVal(overlay.resistanceUsd),
        color: '#34d399',
        labelPosition: 'insideEndTop',
      });
    }
    if (overlay.supportUsd && overlay.supportUsd > 0) {
      markLines.push({
        label: `S1 ($${roundChartVal(overlay.supportUsd)})`,
        yValue: roundChartVal(overlay.supportUsd),
        color: '#38bdf8',
        labelPosition: 'insideStartBottom',
      });
    }
    if (overlay.invalidationUsd && overlay.invalidationUsd > 0) {
      markLines.push({
        label: `Invalidation ($${roundChartVal(overlay.invalidationUsd)})`,
        yValue: roundChartVal(overlay.invalidationUsd),
        color: '#fb7185',
        labelPosition: 'insideEndBottom',
      });
    }

    const allFinite = [...histCloses, ...proj.bullPath, ...proj.basePath, ...proj.bearPath].filter(
      (v) => Number.isFinite(v) && v > 0
    );
    const baseEnd = proj.basePath[proj.basePath.length - 1] ?? overlay.spotPriceUsd;
    const baseDeltaPct =
      overlay.spotPriceUsd > 0
        ? Number((((baseEnd - overlay.spotPriceUsd) / overlay.spotPriceUsd) * 100).toFixed(2))
        : 0;
    const stats: EChartsLineChartSpec['stats'] = {
      latest: roundChartVal(baseEnd),
      first: roundChartVal(overlay.spotPriceUsd),
      min: allFinite.length > 0 ? roundChartVal(Math.min(...allFinite)) : null,
      max: allFinite.length > 0 ? roundChartVal(Math.max(...allFinite)) : null,
      changePct: baseDeltaPct,
      pointsCount: xAxisCategories.length,
      source: overlay.sourceLabel || 'Quant EWMA + Market Research Agent',
    };

    const echartsOption = buildApacheEChartsOption({
      xAxisCategories,
      series,
      markLines,
      unit: 'USD',
      variant,
    });

    return {
      kind: 'echarts_line_chart',
      chartId,
      title: options.title || `${overlay.asset}/USD ${overlay.horizon.toUpperCase()} Forecast Cone`,
      subtitle: `${overlay.directionalBias} • Confidence ${overlay.confidenceScore}% • EWMA Scenario Bands`,
      metric,
      variant,
      timeframe,
      unit: 'USD',
      xAxisCategories,
      series,
      markLines,
      stats,
      echartsOption,
      generatedAt: new Date().toISOString(),
    };
  }

  // -------------------------------------------------------------------------
  // 1. HISTORICAL SUI DEFI CHAIN TVL (`sui_tvl`)
  // -------------------------------------------------------------------------
  if (metric === 'sui_tvl') {
    const variant: EChartsLineVariant =
      options.variant && options.variant !== 'candlestick' ? options.variant : 'stipple_terrain';
    const res = await fetchFn('https://api.llama.fi/v2/historicalChainTvl/Sui', {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      throw new Error(`Unable to fetch Sui historical DeFi TVL (HTTP ${res.status}).`);
    }
    const raw = (await res.json()) as Array<{ date?: number; tvl?: number }>;
    const sliced = (Array.isArray(raw) ? raw : [])
      .filter((r) => Number.isFinite(Number(r?.date)) && Number.isFinite(Number(r?.tvl)))
      .slice(-maxPts);
    if (sliced.length === 0) {
      throw new Error('No historical Sui DeFi TVL points returned.');
    }

    const xAxisCategories = sliced.map((r) => formatEpochLabel(Number(r.date), '1d'));
    const tvlMillions = sliced.map((r) => Number((Number(r.tvl) / 1_000_000).toFixed(2)));
    const volumeData = deriveImpulseVolumeData(tvlMillions);
    const flags = applyVariantFlags(variant, 0);
    const series: EChartsLineSeriesItem[] = [
      {
        name: 'Sui TVL ($M)',
        data: tvlMillions,
        color: PALETTE[0]!,
        ...flags,
        showMinMaxMarks: true,
      },
    ];
    const stats = computeSeriesStats(tvlMillions, 'DeFiLlama Sui Chain TVL');
    const echartsOption = buildApacheEChartsOption({
      xAxisCategories,
      series,
      markLines: [],
      unit: 'USD (Millions)',
      variant,
      volumeData,
    });

    return {
      kind: 'echarts_line_chart',
      chartId,
      title: options.title || 'Sui Ecosystem DeFi TVL',
      subtitle: `Last ${sliced.length} daily snapshots (USD Millions)`,
      metric,
      variant,
      timeframe: '1d',
      unit: '$M',
      xAxisCategories,
      volumeData,
      series,
      markLines: [],
      stats,
      echartsOption,
      generatedAt: new Date().toISOString(),
    };
  }

  // -------------------------------------------------------------------------
  // 2. MULTI-TOKEN PERFORMANCE LINE COMPARISON (`multi_token_compare`)
  // -------------------------------------------------------------------------
  if (metric === 'multi_token_compare') {
    const variant: EChartsLineVariant =
      options.variant && options.variant !== 'candlestick' ? options.variant : 'smoothed';
    const rawSymbols =
      options.compareAssets && options.compareAssets.length >= 2
        ? options.compareAssets
        : (options.asset || 'SUI,DEEP,CETUS')
            .split(/[\s,/]+/)
            .map((s) => s.trim())
            .filter(Boolean);
    const symbols = Array.from(
      new Set(rawSymbols.map((s) => s.replace(/^\$/, '').toUpperCase()))
    ).slice(0, 4);
    if (symbols.length < 2) {
      symbols.push('DEEP');
    }

    const fetched = await Promise.all(
      symbols.map(async (sym) => {
        const pool = await resolveBestSuiPoolForAsset(sym, fetchFn);
        if (!pool) return { sym, candles: [] };
        const candles = await fetchPoolOhlcvCandles(
          pool.poolAddress,
          timeframe,
          pool.baseSymbol.toUpperCase() === 'SUI',
          fetchFn
        );
        return { sym: pool.baseSymbol.toUpperCase(), candles: candles.slice(-maxPts) };
      })
    );

    const nonEmpty = fetched.filter((f) => f.candles.length >= 2);
    if (nonEmpty.length === 0) {
      throw new Error(`Could not load candle history to compare ${symbols.join(', ')}.`);
    }

    const anchor = nonEmpty[0]!;
    const xAxisCategories = anchor.candles.map((c) => formatEpochLabel(c.timestampSec, timeframe));
    const series: EChartsLineSeriesItem[] = nonEmpty.map((entry, idx) => {
      const baseClose = entry.candles[0]!.close || 1;
      const alignedLen = anchor.candles.length;
      const tail = entry.candles.slice(-alignedLen);
      const padCount = Math.max(0, alignedLen - tail.length);
      const pctSeries: Array<number | null> = [
        ...new Array<null>(padCount).fill(null),
        ...tail.map((c) => Number((((c.close - baseClose) / baseClose) * 100).toFixed(2))),
      ];
      const flags = applyVariantFlags(variant, idx);
      return {
        name: `${entry.sym} (%)`,
        data: pctSeries,
        color: PALETTE[idx % PALETTE.length]!,
        ...flags,
      };
    });

    const markLines: EChartsMarkLineItem[] = [
      { label: '0% Baseline', yValue: 0, color: 'rgba(255, 247, 237, 0.35)' },
    ];
    const stats = computeSeriesStats(series[0]!.data, 'Sui DEX Multi-Asset Relative %');
    const echartsOption = buildApacheEChartsOption({
      xAxisCategories,
      series,
      markLines,
      unit: '% Change',
      variant,
    });

    return {
      kind: 'echarts_line_chart',
      chartId,
      title: options.title || `${nonEmpty.map((e) => e.sym).join(' vs ')} (${timeframe})`,
      subtitle: 'Normalized % return from window open across Sui DEX pools',
      metric,
      variant,
      timeframe,
      unit: '%',
      xAxisCategories,
      series,
      markLines,
      stats,
      echartsOption,
      generatedAt: new Date().toISOString(),
    };
  }

  // -------------------------------------------------------------------------
  // 3. DEX CUMULATIVE ORDER FLOW / CVD (`dex_cvd`)
  // -------------------------------------------------------------------------
  if (metric === 'dex_cvd') {
    const variant: EChartsLineVariant =
      options.variant && options.variant !== 'candlestick' ? options.variant : 'stipple_terrain';
    const asset = (options.asset || 'SUI').trim();
    const tape = await inspectSuiTrades({
      asset,
      limit: Math.min(50, maxPts),
      fetchFn,
    });
    const chronological = [...(tape.trades || [])].reverse();
    if (chronological.length === 0) {
      throw new Error(`No recent executed trades found to chart CVD for ${asset}.`);
    }

    let runningCvd = 0;
    const xAxisCategories: string[] = [];
    const cvdPoints: number[] = [];
    const pricePoints: number[] = [];
    const volumeData: EChartsVolumeBarPoint[] = [];

    for (const tr of chronological) {
      const signed = tr.side === 'BUY' ? tr.volumeUsd : -tr.volumeUsd;
      runningCvd += signed;
      const tLabel = tr.timestamp
        ? new Date(tr.timestamp).toISOString().slice(11, 19)
        : `#${xAxisCategories.length + 1}`;
      xAxisCategories.push(tLabel);
      cvdPoints.push(Number(runningCvd.toFixed(2)));
      pricePoints.push(roundChartVal(tr.priceUsd));
      volumeData.push({
        value: roundChartVal(Math.max(0.01, tr.volumeUsd)),
        direction: tr.side === 'BUY' ? 1 : -1,
      });
    }

    const flags = applyVariantFlags(variant, 0);
    const series: EChartsLineSeriesItem[] = [
      {
        name: `${tape.asset} Net CVD ($)`,
        data: cvdPoints,
        color: PALETTE[0]!,
        ...flags,
        showMinMaxMarks: true,
        yAxisIndex: 0,
      },
      {
        name: `${tape.asset} Swap Price ($)`,
        data: pricePoints,
        color: PALETTE[1]!,
        smooth: true,
        area: false,
        lineType: 'dashed',
        yAxisIndex: 1,
      },
    ];
    const markLines: EChartsMarkLineItem[] = [
      { label: 'Neutral Flow ($0)', yValue: 0, color: 'rgba(255, 247, 237, 0.35)' },
    ];
    const stats = computeSeriesStats(cvdPoints, `${tape.venue} Live Swap Tape`);
    const echartsOption = buildApacheEChartsOption({
      xAxisCategories,
      series,
      markLines,
      unit: 'CVD (USD)',
      variant,
      volumeData,
      hasSecondaryAxis: variant !== 'stipple_terrain',
      secondaryUnit: 'Price ($)',
    });

    return {
      kind: 'echarts_line_chart',
      chartId,
      title: options.title || `${tape.asset} Cumulative Order Flow (CVD)`,
      subtitle: `${chronological.length} live ${tape.venue} swaps • Bias: ${tape.tapeSummary.flowBias}`,
      metric,
      variant,
      timeframe,
      unit: 'USD',
      xAxisCategories,
      volumeData,
      series,
      markLines,
      stats,
      echartsOption,
      generatedAt: new Date().toISOString(),
    };
  }

  // -------------------------------------------------------------------------
  // 4. LAUNCHPAD BONDING CURVE TRAJECTORY (`bonding_curve`)
  // -------------------------------------------------------------------------
  if (metric === 'bonding_curve') {
    const variant: EChartsLineVariant = options.variant || 'stipple_terrain';
    const getTokFn = options.getLatestTokenFn || getLatestLaunchedToken;
    const getTradesFn = options.getTunnelTradesFn || getTradesForTunnel;
    const cleanSym = (options.asset || '').trim().replace(/^\$/, '');
    const tok = await getTokFn(cleanSym || undefined, options.callerAddress);
    if (!tok || !tok.tunnel_object_id) {
      throw new Error(
        cleanSym
          ? `No iWallet BondingCurveTunnel found for $${cleanSym.toUpperCase()}.`
          : 'Specify a launched BondingCurveTunnel token symbol (e.g. $GOLDMAN) to chart its curve.'
      );
    }

    const trades = await getTradesFn(tok.tunnel_object_id);
    const xAxisCategories: string[] = [];
    const reserveSuiPts: number[] = [];
    const spotPts: number[] = [];
    const tradeVolumesSui: number[] = [];

    if (trades.length > 0) {
      for (const [idx, t] of trades.slice(-maxPts).entries()) {
        xAxisCategories.push(
          t.created_at ? new Date(t.created_at).toISOString().slice(11, 16) : `#${idx + 1}`
        );
        const curReserve = roundChartVal(Number(t.reserve_sui_mist || '0') / 1e9);
        const prevReserve = idx > 0 ? reserveSuiPts[idx - 1]! : curReserve;
        reserveSuiPts.push(curReserve);
        spotPts.push(roundChartVal(Number(t.price_sui || 0)));
        tradeVolumesSui.push(roundChartVal(Math.max(0.01, Math.abs(curReserve - prevReserve))));
      }
    } else {
      // Theoretical x*y=k curve from 0.1 SUI seed toward 500 SUI Cetus graduation
      for (let step = 0; step <= Math.min(20, maxPts - 1); step++) {
        const denom = Math.max(1, Math.min(20, maxPts - 1));
        const suiR = Number(((step / denom) * 500).toFixed(1));
        xAxisCategories.push(`${suiR} SUI`);
        reserveSuiPts.push(suiR);
        spotPts.push(roundChartVal(Math.pow(Math.max(0.1, suiR) / 500, 2) * 0.0005));
        tradeVolumesSui.push(Number((500 / denom).toFixed(2)));
      }
    }

    const { ohlcData, volumeData } = deriveSyntheticOhlcFromSeries(reserveSuiPts, tradeVolumesSui);
    const flags = applyVariantFlags(variant, 0);
    const series: EChartsLineSeriesItem[] = [
      {
        name: `$${tok.token_symbol} Reserve (SUI)`,
        data: reserveSuiPts,
        color: PALETTE[0]!,
        ...flags,
        showMinMaxMarks: true,
        yAxisIndex: 0,
      },
      {
        name: 'Spot Price (SUI)',
        data: spotPts,
        color: PALETTE[2]!,
        smooth: true,
        area: false,
        yAxisIndex: 1,
      },
    ];
    const markLines: EChartsMarkLineItem[] = [
      { label: 'Cetus Graduation (500 SUI)', yValue: 500, color: '#38bdf8' },
    ];
    const stats = computeSeriesStats(reserveSuiPts, 'iWallet BondingCurveTunnel', ohlcData);
    const echartsOption = buildApacheEChartsOption({
      xAxisCategories,
      series,
      markLines,
      unit: 'Reserve (SUI)',
      variant,
      ohlcData,
      volumeData,
      candlestickName: `$${tok.token_symbol} Reserve`,
      hasSecondaryAxis: variant !== 'candlestick',
      secondaryUnit: 'Spot (SUI)',
    });

    return {
      kind: 'echarts_line_chart',
      chartId,
      title: options.title || `$${tok.token_symbol} Bonding Curve Trajectory`,
      subtitle: `${tok.token_name} • Status: ${tok.status}`,
      metric,
      variant,
      timeframe,
      unit: 'SUI',
      xAxisCategories,
      ohlcData,
      volumeData,
      series,
      markLines,
      stats,
      echartsOption,
      generatedAt: new Date().toISOString(),
    };
  }

  // -------------------------------------------------------------------------
  // 5. SUI ON-CHAIN KIOSK NFT SALES CHART (`nft_sales`)
  // -------------------------------------------------------------------------
  if (metric === 'nft_sales') {
    const collection = (options.collection || options.asset || '').trim() || undefined;
    const nftTape = await inspectSuiNftTrades({
      collection,
      eventKind: 'SALE',
      paidOnly: true,
      limit: Math.min(40, maxPts),
      deps: options.nftDeps,
    });

    const sales = [...(nftTape.events || [])]
      .filter((e) => typeof e.priceSui === 'number' && e.priceSui > 0)
      .reverse();
    if (sales.length === 0) {
      throw new Error(
        collection
          ? `No recent paid Kiosk NFT sales found for "${collection}".`
          : 'No recent paid Sui Kiosk NFT sales found in the current window.'
      );
    }

    const xAxisCategories = sales.map((s, idx) =>
      s.checkpoint ? `CP ${s.checkpoint}` : `#${idx + 1}`
    );
    const salePricesSui = sales.map((s) => roundChartVal(Number(s.priceSui || 0)));
    const { ohlcData, volumeData } = deriveSyntheticOhlcFromSeries(salePricesSui, salePricesSui);
    const effectiveVariant: EChartsLineVariant = options.variant || 'stipple_terrain';
    const flags = applyVariantFlags(effectiveVariant, 0);
    const series: EChartsLineSeriesItem[] = [
      {
        name: 'Sale Price (SUI)',
        data: salePricesSui,
        color: PALETTE[3]!,
        ...flags,
        showMinMaxMarks: true,
      },
    ];
    const avgSui = computeSma(salePricesSui, salePricesSui.length);
    const markLines: EChartsMarkLineItem[] =
      avgSui !== null
        ? [
            {
              label: `Avg Sale (${roundChartVal(avgSui)} SUI)`,
              yValue: roundChartVal(avgSui),
              color: '#fbbf24',
            },
          ]
        : [];
    const stats = computeSeriesStats(salePricesSui, 'Sui 0x2::kiosk Mainnet Events', ohlcData);
    const echartsOption = buildApacheEChartsOption({
      xAxisCategories,
      series,
      markLines,
      unit: 'SUI',
      variant: effectiveVariant,
      ohlcData,
      volumeData,
      candlestickName: 'NFT Sale SUI',
    });

    return {
      kind: 'echarts_line_chart',
      chartId,
      title: options.title || `${collection ? `${collection} ` : 'Sui '}On-Chain NFT Sales (SUI)`,
      subtitle: `${sales.length} executed Kiosk sales • Volume: ${nftTape.tapeSummary.salesVolumeSui} SUI`,
      metric,
      variant: effectiveVariant,
      timeframe,
      unit: 'SUI',
      xAxisCategories,
      ohlcData,
      volumeData,
      series,
      markLines,
      stats,
      echartsOption,
      generatedAt: new Date().toISOString(),
    };
  }

  // -------------------------------------------------------------------------
  // 6. SCOPED VAULT ON-CHAIN CASHFLOW (`vault_activity`)
  // -------------------------------------------------------------------------
  if (metric === 'vault_activity') {
    const getTransfersFn = options.getTransfersFn || getRecentAssetTransfers;
    let targetAddr = (options.vaultTarget || '').trim();
    let label = 'Your iWallet Vault';

    if (targetAddr && !targetAddr.startsWith('0x')) {
      const resolved = await resolveSuiNSName(targetAddr).catch(() => null);
      if (resolved?.found && resolved.targetAddress) {
        label = resolved.name || targetAddr;
        targetAddr = resolved.targetAddress;
      }
    } else if (!targetAddr) {
      targetAddr = (options.callerVaultId || options.callerAddress || '').trim();
    }

    if (!targetAddr || !targetAddr.startsWith('0x')) {
      throw new Error(
        'Provision or sign in to an iWallet vault (or specify an @username) to chart on-chain vault activity.'
      );
    }

    const rows = await getTransfersFn(Math.min(50, maxPts), targetAddr);
    const suiRows = [...rows]
      .filter((r) => (r.asset_symbol || '').toUpperCase() === 'SUI')
      .reverse();
    if (suiRows.length === 0) {
      throw new Error(`No recorded on-chain SUI transfer events found yet for ${label}.`);
    }

    let netFlowSui = 0;
    const xAxisCategories: string[] = [];
    const cumulativeSui: number[] = [];
    const targetLower = targetAddr.toLowerCase();

    for (const [idx, r] of suiRows.entries()) {
      const amtSui = Number(r.amount_raw || '0') / 1e9;
      const inbound =
        r.direction === 'RECEIVE' ||
        (r.recipient_address || '').trim().toLowerCase() === targetLower;
      netFlowSui += inbound ? amtSui : -amtSui;
      xAxisCategories.push(
        r.created_at
          ? new Date(r.created_at).toISOString().slice(5, 16).replace('T', ' ')
          : `#${idx + 1}`
      );
      cumulativeSui.push(roundChartVal(netFlowSui));
    }

    const effectiveVariant: EChartsLineVariant =
      options.variant && options.variant !== 'candlestick' ? options.variant : 'stipple_terrain';
    const volumeData = deriveImpulseVolumeData(cumulativeSui);
    const flags = applyVariantFlags(effectiveVariant, 0);
    const series: EChartsLineSeriesItem[] = [
      {
        name: 'Cumulative Net Flow (SUI)',
        data: cumulativeSui,
        color: PALETTE[0]!,
        ...flags,
        showMinMaxMarks: true,
      },
    ];
    const markLines: EChartsMarkLineItem[] = [
      { label: '0 SUI Baseline', yValue: 0, color: 'rgba(255,247,237,0.3)' },
    ];
    const stats = computeSeriesStats(cumulativeSui, 'On-Chain iWallet Transfer Ledger');
    const echartsOption = buildApacheEChartsOption({
      xAxisCategories,
      series,
      markLines,
      unit: 'Net SUI',
      variant: effectiveVariant,
      volumeData,
    });

    return {
      kind: 'echarts_line_chart',
      chartId,
      title: options.title || `${label} — Cumulative SUI Cashflow`,
      subtitle: `${suiRows.length} on-chain vault transfers`,
      metric,
      variant: effectiveVariant,
      timeframe,
      unit: 'SUI',
      xAxisCategories,
      volumeData,
      series,
      markLines,
      stats,
      echartsOption,
      generatedAt: new Date().toISOString(),
    };
  }

  // -------------------------------------------------------------------------
  // 7. DEFAULT: SUI TOKEN / DEX STIPPLED TERRAIN + CANDLESTICK + TA (`token_price`)
  // -------------------------------------------------------------------------
  const variant: EChartsLineVariant = options.variant || 'stipple_terrain';
  const rawAsset = (options.asset || 'SUI').trim();
  const [pool, suiSpot] = await Promise.all([
    resolveBestSuiPoolForAsset(rawAsset, fetchFn),
    fetchRealtimeSuiPrice({ currency: 'USD', fetchFn }).catch(() => null),
  ]);

  if (!pool) {
    throw new Error(
      `Could not find an active Sui DEX pool for "${rawAsset}". Try SUI, DEEP, CETUS, WAL, NAVX, SCA, SEND, BLUE, NS, or a 0x pool ID.`
    );
  }

  const isSuiBase = pool.baseSymbol.toUpperCase() === 'SUI';
  const candles = (
    await fetchPoolOhlcvCandles(pool.poolAddress, timeframe, isSuiBase, fetchFn)
  ).slice(-maxPts);

  if (candles.length === 0) {
    throw new Error(`No OHLCV candle points returned for ${pool.pairName} (${timeframe}).`);
  }

  const xAxisCategories = candles.map((c) => formatEpochLabel(c.timestampSec, timeframe));
  const closes = candles.map((c) => roundChartVal(c.close));
  const ohlcData: EChartsOhlcTuple[] = candles.map((c) => [
    roundChartVal(c.open),
    roundChartVal(c.close),
    roundChartVal(c.low),
    roundChartVal(c.high),
  ]);
  const volumeData: EChartsVolumeBarPoint[] = candles.map((c) => ({
    value: roundChartVal(Math.max(0, c.volume || 0)),
    direction: c.close >= c.open ? 1 : -1,
  }));

  const flags = applyVariantFlags(variant, 0);
  const series: EChartsLineSeriesItem[] = [
    {
      name: `${pool.baseSymbol} Price (USD)`,
      data: closes,
      color: PALETTE[0]!,
      ...flags,
      showMinMaxMarks: true,
    },
  ];

  const markLines: EChartsMarkLineItem[] = [];

  if (options.includeIndicators !== false && closes.length >= 9) {
    const ema9 = buildAlignedEmaSeries(closes, 9);
    const ema21 = buildAlignedEmaSeries(closes, 21);

    if (ema9.length === closes.length) {
      series.push({
        name: 'EMA 9',
        data: ema9,
        color: PALETTE[1]!,
        smooth: true,
        area: false,
      });
    }
    if (closes.length >= 21 && ema21.length === closes.length) {
      series.push({
        name: 'EMA 21',
        data: ema21,
        color: PALETTE[2]!,
        smooth: true,
        area: false,
        lineType: 'dashed',
      });
    }

    const bb = computeBollingerBands(closes, 20, 2);
    if (bb) {
      markLines.push(
        {
          label: `Upper BB ($${roundChartVal(bb.upper)})`,
          yValue: roundChartVal(bb.upper),
          color: '#f43f5e',
        },
        {
          label: `Lower BB ($${roundChartVal(bb.lower)})`,
          yValue: roundChartVal(bb.lower),
          color: '#38bdf8',
        }
      );
    } else {
      const pivots = computePivotLevels(candles);
      if (pivots) {
        markLines.push(
          {
            label: `R1 ($${roundChartVal(pivots.resistance1)})`,
            yValue: roundChartVal(pivots.resistance1),
            color: '#f43f5e',
          },
          {
            label: `S1 ($${roundChartVal(pivots.support1)})`,
            yValue: roundChartVal(pivots.support1),
            color: '#38bdf8',
          }
        );
      }
    }
  }

  const sourceLabel =
    isSuiBase && suiSpot?.source
      ? `${pool.dex.toUpperCase()} + ${suiSpot.source}`
      : `${pool.dex.toUpperCase()} (${pool.pairName})`;
  const stats = computeSeriesStats(closes, sourceLabel, ohlcData);
  const echartsOption = buildApacheEChartsOption({
    xAxisCategories,
    series,
    markLines,
    unit: 'USD',
    variant,
    ohlcData,
    volumeData,
    candlestickName: `${pool.baseSymbol}/USD`,
  });

  return {
    kind: 'echarts_line_chart',
    chartId,
    title: options.title || `${pool.baseSymbol}/USD (${timeframe})`,
    subtitle: `${pool.pairName} on ${pool.dex.toUpperCase()} • ${candles.length} candles`,
    metric,
    variant,
    timeframe,
    unit: 'USD',
    xAxisCategories,
    ohlcData,
    volumeData,
    series,
    markLines,
    stats,
    echartsOption,
    generatedAt: new Date().toISOString(),
  };
}
