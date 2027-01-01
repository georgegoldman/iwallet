import crypto from 'node:crypto';
import {
  ECHARTS_DIAGRAM_TYPES,
  type BoxplotGroupInput,
  type CartesianSeriesInput,
  type EChartsAlternateView,
  type EChartsDiagramType,
  type EChartsDiagramVariant,
  type EChartsStatBadge,
  type EChartsVisualizationSpec,
  type GraphLinkInput,
  type GraphNodeInput,
  type HierarchyNodeInput,
  type NameValueItemInput,
  type RenderDataVisualizationInput,
} from './echarts-diagram.types.js';

/**
 * High-contrast Quant HUD palette tuned for obsidian (#050506) dark surfaces.
 */
export const OBSIDIAN_ECHARTS_PALETTE = [
  '#34d399', // Emerald
  '#38bdf8', // Sky
  '#ff9429', // Amber
  '#c084fc', // Violet
  '#fb7185', // Rose
  '#facc15', // Gold
  '#2dd4bf', // Teal
  '#818cf8', // Indigo
  '#fb923c', // Coral
  '#4ade80', // Mint
  '#f472b6', // Pink
  '#94a3b8', // Slate
] as const;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEPTH = 14;
const MAX_ARRAY_LEN = 2000;

/**
 * Pure-JSON security sanitizer ensuring zero prototype pollution, zero executable functions,
 * and zero `<script>` markup inside serialized Apache ECharts option objects.
 */
export function sanitizeEChartsJsonValue(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH || value === null || value === undefined) return value;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    return value
      .replace(/<\s*\/?\s*script[^>]*>/gi, '')
      .replace(/javascript\s*:/gi, '')
      .slice(0, 4000);
  }
  if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
    return undefined;
  }
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_ARRAY_LEN)
      .map((item) => sanitizeEChartsJsonValue(item, depth + 1))
      .filter((item) => item !== undefined);
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      // Block custom JS renderItem / formatter function strings
      if (k === 'renderItem' && typeof v === 'string') continue;
      const cleaned = sanitizeEChartsJsonValue(v, depth + 1);
      if (cleaned !== undefined) {
        out[k] = cleaned;
      }
    }
    return out;
  }
  return undefined;
}

function roundVal(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const abs = Math.abs(n);
  if (abs === 0) return 0;
  if (abs >= 1_000) return Number(n.toFixed(2));
  if (abs >= 1) return Number(n.toFixed(4));
  if (abs >= 0.001) return Number(n.toFixed(6));
  return Number(n.toPrecision(4));
}

export function formatBadgeValue(val: number, unit?: string): string {
  if (!Number.isFinite(val)) return '—';
  const u = (unit || '').trim();
  const abs = Math.abs(val);
  if (u === 'USD' || u === '$') {
    if (abs >= 1_000_000_000) return `$${(val / 1_000_000_000).toFixed(2)}B`;
    if (abs >= 1_000_000) return `$${(val / 1_000_000).toFixed(2)}M`;
    if (abs >= 1_000) return `$${(val / 1_000).toFixed(2)}K`;
    if (abs >= 1) return `$${val.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
    return `$${val.toPrecision(4)}`;
  }
  if (u === '%') return `${val >= 0 ? '+' : ''}${val.toFixed(2)}%`;
  if (abs >= 1_000_000_000) return `${(val / 1_000_000_000).toFixed(2)}B${u ? ` ${u}` : ''}`;
  if (abs >= 1_000_000) return `${(val / 1_000_000).toFixed(2)}M${u ? ` ${u}` : ''}`;
  if (abs >= 10_000) return `${(val / 1_000).toFixed(1)}K${u ? ` ${u}` : ''}`;
  return `${roundVal(val).toLocaleString('en-US', { maximumFractionDigits: 4 })}${u ? ` ${u}` : ''}`;
}

function colorAt(idx: number, override?: string): string {
  if (override && typeof override === 'string' && override.trim()) return override.trim();
  return OBSIDIAN_ECHARTS_PALETTE[idx % OBSIDIAN_ECHARTS_PALETTE.length]!;
}

const BASE_TOOLTIP = {
  backgroundColor: 'rgba(6, 8, 12, 0.96)',
  borderColor: 'rgba(255, 255, 255, 0.22)',
  borderWidth: 1,
  textStyle: { color: '#f8fafc', fontSize: 11, fontFamily: 'monospace' },
};

const BASE_AXIS_STYLE = {
  axisLine: { lineStyle: { color: 'rgba(255, 255, 255, 0.2)' } },
  axisTick: { lineStyle: { color: 'rgba(255, 255, 255, 0.2)' } },
  axisLabel: { color: '#94a3b8', fontSize: 10, fontFamily: 'monospace' },
  splitLine: { lineStyle: { color: 'rgba(255, 255, 255, 0.07)', type: 'dotted' } },
};

const BASE_LEGEND = {
  top: 4,
  type: 'scroll',
  textStyle: { color: '#cbd5e1', fontSize: 10.5, fontFamily: 'monospace' },
  pageTextStyle: { color: '#94a3b8', fontSize: 10 },
  pageIconColor: '#e2e8f0',
  pageIconInactiveColor: '#475569',
};

/**
 * Exact quartile & Tukey fence outlier calculator for Boxplot diagrams.
 */
export function computeBoxplotSummary(rawValues: ReadonlyArray<number>): {
  summary: [number, number, number, number, number];
  outliers: number[];
} {
  const sorted = rawValues
    .filter((v) => typeof v === 'number' && Number.isFinite(v))
    .sort((a, b) => a - b);
  if (sorted.length === 0) {
    return { summary: [0, 0, 0, 0, 0], outliers: [] };
  }
  const quantile = (p: number): number => {
    const pos = (sorted.length - 1) * p;
    const base = Math.floor(pos);
    const rest = pos - base;
    if (sorted[base + 1] !== undefined) {
      return sorted[base]! + rest * (sorted[base + 1]! - sorted[base]!);
    }
    return sorted[base]!;
  };
  const q1 = quantile(0.25);
  const median = quantile(0.5);
  const q3 = quantile(0.75);
  const iqr = q3 - q1;
  const loFence = q1 - 1.5 * iqr;
  const hiFence = q3 + 1.5 * iqr;
  const inliers = sorted.filter((v) => v >= loFence && v <= hiFence);
  const outliers = sorted.filter((v) => v < loFence || v > hiFence).map(roundVal);
  const minVal = inliers.length > 0 ? inliers[0]! : sorted[0]!;
  const maxVal = inliers.length > 0 ? inliers[inliers.length - 1]! : sorted[sorted.length - 1]!;
  return {
    summary: [roundVal(minVal), roundVal(q1), roundVal(median), roundVal(q3), roundVal(maxVal)],
    outliers,
  };
}

/**
 * Intelligently recommends the optimal Apache ECharts 6 diagram type & default variant
 * based on both the structured data shape AND the conversation context / user intent.
 */
export function recommendChartType(input: RenderDataVisualizationInput): {
  chartType: EChartsDiagramType;
  variant: EChartsDiagramVariant;
} {
  if (
    input.chartType &&
    input.chartType !== 'auto' &&
    (ECHARTS_DIAGRAM_TYPES as readonly string[]).includes(input.chartType)
  ) {
    return {
      chartType: input.chartType,
      variant: input.variant || defaultVariantForType(input.chartType, input),
    };
  }

  const hint = `${input.conversationContext || ''} ${input.title || ''} ${input.subtitle || ''}`.toLowerCase();

  // 1. Structural data-shape priority (unambiguous specialized payloads)
  if (input.ohlc && input.ohlc.candles?.length) {
    return { chartType: 'candlestick', variant: input.variant || 'default' };
  }
  if (input.calendar && input.calendar.entries?.length) {
    return { chartType: 'calendar', variant: input.variant || 'default' };
  }
  if (input.matrix && input.matrix.cells?.length) {
    return { chartType: 'matrix', variant: input.variant || 'default' };
  }
  if (input.heatmap && input.heatmap.cells?.length) {
    return { chartType: 'heatmap', variant: input.variant || 'default' };
  }
  if (input.radarIndicators?.length && input.radarSeries?.length) {
    return { chartType: 'radar', variant: input.variant || 'default' };
  }
  if (input.parallel && input.parallel.axes?.length && input.parallel.series?.length) {
    return { chartType: 'parallel', variant: input.variant || 'default' };
  }
  if (input.boxplotGroups?.length) {
    return { chartType: 'boxplot', variant: input.variant || 'default' };
  }
  if (input.riverData?.length) {
    return { chartType: 'theme_river', variant: input.variant || 'default' };
  }
  if (input.gaugeItems?.length) {
    return { chartType: 'gauge', variant: input.variant || 'speedometer' };
  }
  if (input.lines?.length) {
    return { chartType: 'lines', variant: input.variant || 'default' };
  }
  if (input.tree) {
    if (/\bsunburst|radial\s+ring|concentric\b/.test(hint)) {
      return { chartType: 'sunburst', variant: input.variant || 'default' };
    }
    if (/\btreemap|market\s*map|nested\s*rect|block\s*share|tvl\s*map\b/.test(hint)) {
      return { chartType: 'treemap', variant: input.variant || 'default' };
    }
    return {
      chartType: 'tree',
      variant: input.variant || (/\bradial\b/.test(hint) ? 'radial' : 'orthogonal'),
    };
  }
  if (input.links?.length) {
    if (/\bchord|bilateral|pair\s*flow|mutual|matrix\s*flow\b/.test(hint)) {
      return { chartType: 'chord', variant: input.variant || 'default' };
    }
    if (/\bnetwork|graph|cluster|topology|whale|dependency|relationship|force\b/.test(hint)) {
      return { chartType: 'graph', variant: input.variant || 'force' };
    }
    return { chartType: 'sankey', variant: input.variant || 'default' };
  }
  if (input.scatterSeries?.length) {
    if (/\bbeeswarm|jitter|swarm\b/.test(hint)) {
      return { chartType: 'scatter', variant: input.variant || 'beeswarm' };
    }
    if (/\beffect|ripple|pulse|highlight\b/.test(hint)) {
      return { chartType: 'scatter', variant: input.variant || 'effect' };
    }
    const hasBubbleDim = input.scatterSeries.some((s) =>
      s.data.some((pt) => (Array.isArray(pt) ? pt.length >= 3 : (pt.value?.length || 0) >= 3))
    );
    return { chartType: 'scatter', variant: input.variant || (hasBubbleDim ? 'bubble' : 'scatter') };
  }

  // 2. Context-driven analytical matching for `items` or `categories + series`
  // Every chart type MUST represent the actual analytical structure — never random decoration.
  const isTimeSeriesCategories = (cats?: string[]): boolean => {
    if (!Array.isArray(cats) || cats.length < 2) return false;
    let timeMatches = 0;
    for (const raw of cats) {
      const s = String(raw || '').trim();
      if (
        /^(?:\d{4}[-/]\d{1,2}(?:[-/]\d{1,2})?|\d{1,2}:\d{2}(?:\s*[ap]m)?|q[1-4](?:\s*\d{2,4})?|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b|(?:mon|tue|wed|thu|fri|sat|sun)\b|\d+\s*(?:m|min|h|hr|d|w|wk|mo|y|yr)(?:\s*ago)?|now|today|yesterday|start|end|t[-+]?\d+|day\s*\d+|week\s*\d+|month\s*\d+|ep\s*\d+)$/i.test(
          s
        )
      ) {
        timeMatches += 1;
      }
    }
    return timeMatches >= Math.ceil(cats.length * 0.6);
  };

  if (input.items?.length) {
    const maxLabelLen = Math.max(0, ...input.items.map((it) => String(it.name || '').length));
    const allPositive = input.items.every((it) => it.value >= 0);
    const hasNeg = input.items.some((it) => it.value < 0);
    const sumValues = input.items.reduce((acc, it) => acc + (Number.isFinite(it.value) ? it.value : 0), 0);
    const allNormalizedScoreRange = input.items.every((it) => it.value >= 0 && it.value <= 100);

    if (/\bfunnel|conversion|pipeline|depth|stage|drop-?off|orderbook\b/.test(hint)) {
      return { chartType: 'funnel', variant: input.variant || 'descending' };
    }
    if (/\btreemap|market\s*map|heatmap\s*blocks\b/.test(hint)) {
      return { chartType: 'treemap', variant: input.variant || 'default' };
    }
    if (/\bsunburst\b/.test(hint)) {
      return { chartType: 'sunburst', variant: input.variant || 'default' };
    }
    if (/\bgauge|meter|risk\s*level|utilization|progress|health|confidence\b/.test(hint) && input.items.length <= 3) {
      return { chartType: 'gauge', variant: input.variant || 'speedometer' };
    }
    if (/\bscore\b/.test(hint) && input.items.length <= 2) {
      return { chartType: 'gauge', variant: input.variant || 'speedometer' };
    }
    if (
      allNormalizedScoreRange &&
      input.items.length >= 4 &&
      input.items.length <= 8 &&
      /\bradar|scorecard|multi-?factor|6-?factor|factor\s+profile|risk\s+profile|grade\s+breakdown|grading\s+factors|dimensions\b/.test(
        hint
      )
    ) {
      return { chartType: 'radar', variant: input.variant || 'default' };
    }
    if (/\bpictorial|dotted\s*bar|sculpted\b/.test(hint)) {
      return { chartType: 'pictorial_bar', variant: input.variant || 'dotted' };
    }
    if (/\bwaterfall|pnl\s*bridge|delta\s*bridge|cash\s*bridge\b/.test(hint)) {
      return { chartType: 'bar', variant: input.variant || 'waterfall' };
    }
    if (/\bpolar\s*bar|radial\s*bar\b/.test(hint)) {
      return { chartType: 'bar', variant: input.variant || 'polar' };
    }
    if (/\brose|nightingale\b/.test(hint) && !hasNeg) {
      return { chartType: 'pie', variant: input.variant || 'rose' };
    }
    // Odds, probabilities, bet outcomes, rankings, prices, volumes, APYs, fees, or scores
    // are ALWAYS compared on a shared linear axis (bar), never distorted into pie angles.
    const isComparisonOrOddsContext =
      /\b(?:odds|probabilit(?:y|ies)|chances?|outcomes?|bets?|betting|wagers?|polymarket|prediction|payout|multiplier|kelly|edge|grade|score|factor|rank|ranking|top\b|compare|comparison|movers|gainers|losers|price|prices|volume|liquidity|tvl|apy|apr|yield|fee|fees|payroll|latency|return|change)\b/.test(
        hint
      );
    const isExplicitCompositionContext =
      !hasNeg &&
      (/\b(?:pie|donut|doughnut|allocation|share|shares|portfolio|holdings|composition|split|weight|weights|dominance|market\s*share|budget\s*mix)\b/.test(
        hint
      ) ||
        (/\bbreakdown\b/.test(hint) && !isComparisonOrOddsContext));
    const isImplicitPercentComposition =
      !hasNeg &&
      !isComparisonOrOddsContext &&
      String(input.unit || '').trim() === '%' &&
      input.items.length >= 2 &&
      input.items.length <= 7 &&
      sumValues >= 96 &&
      sumValues <= 104;

    if (allPositive && input.items.length >= 2 && input.items.length <= 8 && (isExplicitCompositionContext || isImplicitPercentComposition)) {
      return { chartType: 'pie', variant: input.variant || 'donut' };
    }

    const preferHorizontal =
      input.items.length > 5 ||
      maxLabelLen > 12 ||
      /\b(?:rank|ranking|top\b|odds|probabilit|outcomes?|movers|gainers|losers)\b/.test(hint);
    return {
      chartType: 'bar',
      variant: input.variant || (preferHorizontal ? 'horizontal' : 'vertical'),
    };
  }

  if (input.series?.length) {
    const distinctTypes = new Set(input.series.map((s) => s.type).filter(Boolean));
    const hasSecondaryY = input.series.some((s) => (s.yAxisIndex ?? 0) > 0);
    if (distinctTypes.size > 1 || hasSecondaryY) {
      return { chartType: 'combo', variant: input.variant || 'default' };
    }
    if (/\bwaterfall\b/.test(hint)) {
      return { chartType: 'bar', variant: input.variant || 'waterfall' };
    }
    if (
      (input.categories?.length ?? 0) >= 4 &&
      (input.categories?.length ?? 0) <= 8 &&
      /\bradar|scorecard|multi-?factor|6-?factor|risk\s+profile|grading\s+factors\b/.test(hint)
    ) {
      return { chartType: 'radar', variant: input.variant || 'default' };
    }
    if (/\bstep\b/.test(hint)) {
      return { chartType: 'line', variant: input.variant || 'step' };
    }
    if (/\barea|cumulative|stacked\s*area|equity\s*curve\b/.test(hint)) {
      const isStacked = /\bstack/i.test(hint) || input.series.some((s) => Boolean(s.stack));
      return { chartType: 'area', variant: input.variant || (isStacked ? 'stacked' : 'gradient') };
    }
    const isStackedBar = /\bstack/i.test(hint) || input.series.some((s) => Boolean(s.stack));
    const isExplicitBar = /\bbar|column|histogram|rank|compare|comparison|volume|payout|odds\s+split|outcomes?\b/.test(
      hint
    );
    const isExplicitTimeLine = /\bline|trend|history|historical|trajectory|over\s+time|timeline|movement|curve|intraday|hourly|daily|weekly|monthly\s+trend\b/.test(
      hint
    );
    const looksTimeSeries = isTimeSeriesCategories(input.categories);
    if (isStackedBar || (isExplicitBar && !isExplicitTimeLine)) {
      const maxCatLen = Math.max(0, ...(input.categories || []).map((c) => String(c || '').length));
      return {
        chartType: 'bar',
        variant:
          input.variant ||
          (isStackedBar ? 'stacked' : maxCatLen > 14 ? 'horizontal' : 'vertical'),
      };
    }
    if (looksTimeSeries || isExplicitTimeLine) {
      return { chartType: 'line', variant: input.variant || 'smoothed' };
    }
    // Non-time categorical comparisons default to grouped bars rather than connecting unrelated categories with a line.
    const maxCatLen = Math.max(0, ...(input.categories || []).map((c) => String(c || '').length));
    return {
      chartType: 'bar',
      variant: input.variant || (maxCatLen > 14 || (input.categories?.length ?? 0) > 6 ? 'horizontal' : 'vertical'),
    };
  }

  return { chartType: 'bar', variant: input.variant || 'vertical' };
}

function defaultVariantForType(
  chartType: EChartsDiagramType,
  input: RenderDataVisualizationInput
): EChartsDiagramVariant {
  switch (chartType) {
    case 'pie':
      return 'donut';
    case 'line':
      return 'smoothed';
    case 'area':
      return input.series?.some((s) => Boolean(s.stack)) ? 'stacked' : 'gradient';
    case 'bar':
      return input.series?.some((s) => Boolean(s.stack)) ? 'stacked' : 'vertical';
    case 'scatter':
      return 'scatter';
    case 'graph':
      return 'force';
    case 'tree':
      return 'orthogonal';
    case 'funnel':
      return 'descending';
    case 'gauge':
      return 'speedometer';
    case 'pictorial_bar':
      return 'dotted';
    default:
      return 'default';
  }
}

// ---------------------------------------------------------------------------
// Data Normalization Helpers (cross-shape adapters so every chart type works smoothly)
// ---------------------------------------------------------------------------

function normalizeItems(input: RenderDataVisualizationInput): NameValueItemInput[] {
  if (Array.isArray(input.items) && input.items.length > 0) {
    return input.items.map((it) => ({
      name: String(it.name || 'Item').slice(0, 64),
      value: Number.isFinite(Number(it.value)) ? roundVal(Number(it.value)) : 0,
      ...(it.category ? { category: String(it.category) } : {}),
      ...(it.color ? { color: it.color } : {}),
      ...(typeof it.secondaryValue === 'number' && Number.isFinite(it.secondaryValue)
        ? { secondaryValue: roundVal(it.secondaryValue) }
        : {}),
    }));
  }
  if (Array.isArray(input.categories) && Array.isArray(input.series) && input.series[0]?.data?.length) {
    return input.categories.map((cat, idx) => ({
      name: String(cat || `#${idx + 1}`),
      value: roundVal(Number(input.series![0]!.data[idx] ?? 0)),
    }));
  }
  if (input.tree?.children?.length) {
    return input.tree.children.map((ch) => ({
      name: ch.name,
      value: roundVal(computeTreeWeight(ch)),
      ...(ch.color ? { color: ch.color } : {}),
    }));
  }
  if (Array.isArray(input.gaugeItems) && input.gaugeItems.length > 0) {
    return input.gaugeItems.map((g) => ({ name: g.name, value: roundVal(g.value), color: g.color }));
  }
  return [];
}

function normalizeCategoriesAndSeries(input: RenderDataVisualizationInput): {
  categories: string[];
  series: CartesianSeriesInput[];
} {
  if (Array.isArray(input.series) && input.series.length > 0) {
    const maxLen = Math.max(
      input.categories?.length || 0,
      ...input.series.map((s) => (Array.isArray(s.data) ? s.data.length : 0))
    );
    const categories =
      Array.isArray(input.categories) && input.categories.length > 0
        ? input.categories.map((c) => String(c))
        : Array.from({ length: maxLen }, (_, i) => `#${i + 1}`);
    return {
      categories,
      series: input.series.map((s, idx) => ({
        ...s,
        name: String(s.name || `Series ${idx + 1}`),
        data: (s.data || []).map((v) => (typeof v === 'number' && Number.isFinite(v) ? roundVal(v) : null)),
        color: colorAt(idx, s.color),
      })),
    };
  }
  const items = normalizeItems(input);
  if (items.length > 0) {
    return {
      categories: items.map((it) => it.name),
      series: [
        {
          name: input.yAxisLabel || input.title || 'Value',
          data: items.map((it) => it.value),
          color: colorAt(0),
        },
      ],
    };
  }
  return { categories: [], series: [] };
}

function computeTreeWeight(node: HierarchyNodeInput): number {
  if (typeof node.value === 'number' && Number.isFinite(node.value) && node.value > 0) {
    return node.value;
  }
  if (Array.isArray(node.children) && node.children.length > 0) {
    return node.children.reduce((acc, ch) => acc + computeTreeWeight(ch), 0);
  }
  return 1;
}

function normalizeHierarchyRoot(input: RenderDataVisualizationInput): HierarchyNodeInput {
  if (input.tree) return input.tree;
  const items = normalizeItems(input);
  const grouped = new Map<string, HierarchyNodeInput[]>();
  let hasCategories = false;
  for (const it of items) {
    if (it.category) {
      hasCategories = true;
      const arr = grouped.get(it.category) || [];
      arr.push({ name: it.name, value: Math.max(0.0001, Math.abs(it.value)), color: it.color });
      grouped.set(it.category, arr);
    }
  }
  if (hasCategories && grouped.size > 1) {
    return {
      name: input.title || 'Root',
      children: [...grouped.entries()].map(([cat, children]) => ({
        name: cat,
        children,
      })),
    };
  }
  return {
    name: input.title || 'Root',
    children: items.map((it) => ({
      name: it.name,
      value: Math.max(0.0001, Math.abs(it.value)),
      color: it.color,
    })),
  };
}

function normalizeNodesAndLinks(input: RenderDataVisualizationInput): {
  nodes: GraphNodeInput[];
  links: GraphLinkInput[];
  categories: Array<{ name: string; itemStyle?: { color: string } }>;
} {
  const links: GraphLinkInput[] = (input.links || [])
    .filter((l) => l && l.source && l.target)
    .map((l) => ({
      source: String(l.source),
      target: String(l.target),
      value: typeof l.value === 'number' && Number.isFinite(l.value) ? Math.max(0.0001, roundVal(l.value)) : 1,
      ...(l.label ? { label: String(l.label) } : {}),
    }));

  const nodeMap = new Map<string, GraphNodeInput>();
  for (const n of input.nodes || []) {
    const key = String(n.id || n.name || '').trim();
    if (!key) continue;
    nodeMap.set(key, {
      ...n,
      id: key,
      name: String(n.name || key),
    });
  }
  for (const l of links) {
    if (!nodeMap.has(l.source)) {
      nodeMap.set(l.source, { id: l.source, name: l.source });
    }
    if (!nodeMap.has(l.target)) {
      nodeMap.set(l.target, { id: l.target, name: l.target });
    }
  }

  const catNames: string[] = [];
  const catSet = new Set<string>();
  for (const c of input.categoriesList || []) {
    const clean = String(c).trim();
    if (clean && !catSet.has(clean)) {
      catSet.add(clean);
      catNames.push(clean);
    }
  }
  for (const n of nodeMap.values()) {
    if (typeof n.category === 'string' && n.category.trim() && !catSet.has(n.category.trim())) {
      catSet.add(n.category.trim());
      catNames.push(n.category.trim());
    }
  }
  const categories = catNames.map((name, idx) => ({
    name,
    itemStyle: { color: colorAt(idx) },
  }));

  return {
    nodes: [...nodeMap.values()],
    links,
    categories,
  };
}

// ---------------------------------------------------------------------------
// Per-Diagram Apache ECharts 6 Option Builders
// ---------------------------------------------------------------------------

function buildLineOrAreaOption(
  input: RenderDataVisualizationInput,
  mode: 'line' | 'area',
  variant: EChartsDiagramVariant
): Record<string, any> {
  const { categories, series } = normalizeCategoriesAndSeries(input);
  const isArea = mode === 'area' || variant === 'gradient';
  const isStacked = variant === 'stacked';
  const isStep = variant === 'step';
  const isSmooth = !isStep && variant !== 'basic';

  const echartsSeries = series.map((s, idx) => {
    const color = colorAt(idx, s.color);
    const useArea = isArea || s.area === true;
    const item: Record<string, any> = {
      name: s.name,
      type: 'line',
      data: s.data,
      smooth: s.smooth ?? isSmooth,
      showSymbol: categories.length <= 16,
      symbolSize: 5,
      ...(s.step || isStep ? { step: s.step || 'end' } : {}),
      ...(s.stack || isStacked ? { stack: s.stack || 'total' } : {}),
      itemStyle: { color },
      lineStyle: { width: idx === 0 ? 2.2 : 1.7, color, type: s.lineType || 'solid' },
      emphasis: { focus: 'series' },
    };
    if (useArea) {
      item.areaStyle = {
        opacity: isStacked ? 0.55 : 1,
        color: {
          type: 'linear',
          x: 0,
          y: 0,
          x2: 0,
          y2: 1,
          colorStops: [
            { offset: 0, color: `${color}55` },
            { offset: 1, color: `${color}05` },
          ],
        },
      };
    }
    if (idx === 0 && input.markLines?.length) {
      item.markLine = {
        silent: true,
        symbol: ['none', 'none'],
        label: { color: '#e2e8f0', fontSize: 9.5, fontFamily: 'monospace', position: 'insideEndTop' },
        data: input.markLines.map((ml) => ({
          name: ml.label,
          ...(ml.yValue !== undefined ? { yAxis: ml.yValue } : {}),
          ...(ml.xValue !== undefined ? { xAxis: ml.xValue } : {}),
          lineStyle: { color: ml.color || '#facc15', type: 'dashed', width: 1.1 },
        })),
      };
    }
    return item;
  });

  return {
    backgroundColor: 'transparent',
    color: [...OBSIDIAN_ECHARTS_PALETTE],
    animationDuration: 420,
    tooltip: { ...BASE_TOOLTIP, trigger: 'axis' },
    legend: { ...BASE_LEGEND, show: series.length > 1 },
    grid: {
      top: series.length > 1 ? 38 : 20,
      left: 14,
      right: 16,
      bottom: categories.length > 18 ? 34 : 16,
      containLabel: true,
    },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      name: input.xAxisLabel || undefined,
      nameTextStyle: { color: '#64748b', fontSize: 9.5, fontFamily: 'monospace' },
      data: categories,
      ...BASE_AXIS_STYLE,
    },
    yAxis: {
      type: 'value',
      scale: true,
      name: input.yAxisLabel || input.unit || undefined,
      nameTextStyle: { color: '#64748b', fontSize: 9.5, fontFamily: 'monospace' },
      ...BASE_AXIS_STYLE,
    },
    ...(categories.length > 18
      ? {
          dataZoom: [
            { type: 'inside', start: 0, end: 100 },
            {
              type: 'slider',
              height: 12,
              bottom: 4,
              borderColor: 'rgba(255,255,255,0.14)',
              backgroundColor: 'rgba(255,255,255,0.02)',
              fillerColor: 'rgba(52,211,153,0.18)',
              textStyle: { color: '#94a3b8', fontSize: 9, fontFamily: 'monospace' },
            },
          ],
        }
      : {}),
    series: echartsSeries,
  };
}

function buildBarOption(
  input: RenderDataVisualizationInput,
  variant: EChartsDiagramVariant
): Record<string, any> {
  const { categories, series } = normalizeCategoriesAndSeries(input);

  // Waterfall bar (transparent cumulative helper + colored positive/negative delta bars)
  if (variant === 'waterfall' && series[0]?.data?.length) {
    const vals = series[0].data.map((v) => Number(v ?? 0));
    const baseOffsets: number[] = [];
    const posBars: Array<number | string> = [];
    const negBars: Array<number | string> = [];
    let running = 0;
    for (let i = 0; i < vals.length; i++) {
      const v = vals[i]!;
      const isFinalTotal =
        i === vals.length - 1 && /\btotal|net|end|final\b/i.test(categories[i] || '');
      if (isFinalTotal) {
        baseOffsets.push(0);
        posBars.push(v >= 0 ? roundVal(v) : '-');
        negBars.push(v < 0 ? roundVal(Math.abs(v)) : '-');
      } else if (v >= 0) {
        baseOffsets.push(roundVal(running));
        posBars.push(roundVal(v));
        negBars.push('-');
        running += v;
      } else {
        running += v;
        baseOffsets.push(roundVal(running));
        posBars.push('-');
        negBars.push(roundVal(Math.abs(v)));
      }
    }
    return {
      backgroundColor: 'transparent',
      animationDuration: 420,
      tooltip: { ...BASE_TOOLTIP, trigger: 'axis', axisPointer: { type: 'shadow' } },
      legend: { ...BASE_LEGEND, data: ['Inflow / Gain', 'Outflow / Loss'] },
      grid: { top: 36, left: 14, right: 16, bottom: 18, containLabel: true },
      xAxis: { type: 'category', data: categories, ...BASE_AXIS_STYLE },
      yAxis: {
        type: 'value',
        name: input.yAxisLabel || input.unit || undefined,
        nameTextStyle: { color: '#64748b', fontSize: 9.5, fontFamily: 'monospace' },
        ...BASE_AXIS_STYLE,
      },
      series: [
        {
          name: 'Base',
          type: 'bar',
          stack: 'waterfall',
          silent: true,
          itemStyle: { borderColor: 'transparent', color: 'transparent' },
          emphasis: { itemStyle: { borderColor: 'transparent', color: 'transparent' } },
          data: baseOffsets,
        },
        {
          name: 'Inflow / Gain',
          type: 'bar',
          stack: 'waterfall',
          barMaxWidth: 34,
          itemStyle: { color: '#34d399', borderRadius: [4, 4, 0, 0] },
          label: { show: categories.length <= 10, position: 'top', color: '#a7f3d0', fontSize: 9.5, fontFamily: 'monospace' },
          data: posBars,
        },
        {
          name: 'Outflow / Loss',
          type: 'bar',
          stack: 'waterfall',
          barMaxWidth: 34,
          itemStyle: { color: '#fb7185', borderRadius: [4, 4, 0, 0] },
          label: { show: categories.length <= 10, position: 'bottom', color: '#fecdd3', fontSize: 9.5, fontFamily: 'monospace' },
          data: negBars,
        },
      ],
    };
  }

  // Polar / Radial Bar
  if (variant === 'polar') {
    return {
      backgroundColor: 'transparent',
      color: [...OBSIDIAN_ECHARTS_PALETTE],
      animationDuration: 460,
      tooltip: { ...BASE_TOOLTIP, trigger: 'item' },
      legend: { ...BASE_LEGEND, show: series.length > 1 },
      polar: { radius: ['18%', '78%'] },
      angleAxis: {
        max: 'dataMax',
        startAngle: 90,
        axisLine: { lineStyle: { color: 'rgba(255,255,255,0.18)' } },
        axisLabel: { color: '#94a3b8', fontSize: 9.5, fontFamily: 'monospace' },
        splitLine: { lineStyle: { color: 'rgba(255,255,255,0.08)' } },
      },
      radiusAxis: {
        type: 'category',
        data: categories,
        axisLine: { lineStyle: { color: 'rgba(255,255,255,0.18)' } },
        axisLabel: { color: '#e2e8f0', fontSize: 9.5, fontFamily: 'monospace' },
      },
      series: series.map((s, idx) => ({
        name: s.name,
        type: 'bar',
        coordinateSystem: 'polar',
        roundCap: true,
        stack: series.length > 1 ? 'polarStack' : undefined,
        data: s.data.map((v, i) => ({
          value: v,
          itemStyle: { color: series.length === 1 ? colorAt(i) : colorAt(idx, s.color) },
        })),
      })),
    };
  }

  const isHorizontal = variant === 'horizontal';
  const isStacked = variant === 'stacked';
  const singleSeries = series.length === 1;

  const categoryAxis = {
    type: 'category',
    data: categories,
    name: isHorizontal ? input.yAxisLabel || undefined : input.xAxisLabel || undefined,
    nameTextStyle: { color: '#64748b', fontSize: 9.5, fontFamily: 'monospace' },
    ...BASE_AXIS_STYLE,
    axisLabel: {
      ...BASE_AXIS_STYLE.axisLabel,
      interval: categories.length > 12 ? 'auto' : 0,
      rotate: !isHorizontal && categories.length > 7 ? 24 : 0,
    },
  };

  const valueAxis = {
    type: 'value',
    name: isHorizontal ? input.xAxisLabel || input.unit || undefined : input.yAxisLabel || input.unit || undefined,
    nameTextStyle: { color: '#64748b', fontSize: 9.5, fontFamily: 'monospace' },
    ...BASE_AXIS_STYLE,
  };

  return {
    backgroundColor: 'transparent',
    color: [...OBSIDIAN_ECHARTS_PALETTE],
    animationDuration: 420,
    tooltip: { ...BASE_TOOLTIP, trigger: 'axis', axisPointer: { type: 'shadow' } },
    legend: { ...BASE_LEGEND, show: series.length > 1 },
    grid: {
      top: series.length > 1 ? 38 : 20,
      left: 14,
      right: 18,
      bottom: 16,
      containLabel: true,
    },
    xAxis: isHorizontal ? valueAxis : categoryAxis,
    yAxis: isHorizontal ? categoryAxis : valueAxis,
    series: series.map((s, idx) => ({
      name: s.name,
      type: 'bar',
      barMaxWidth: isHorizontal ? 22 : 34,
      ...(s.stack || isStacked ? { stack: s.stack || 'total' } : {}),
      emphasis: { focus: 'series' },
      itemStyle: {
        borderRadius: isHorizontal ? [0, 4, 4, 0] : [4, 4, 0, 0],
        color: colorAt(idx, s.color),
      },
      data: s.data.map((v, i) => {
        if (!singleSeries) return v;
        const explicitColor = input.items?.[i]?.color;
        const barColor =
          explicitColor ||
          (typeof v === 'number' && v < 0
            ? '#fb7185'
            : series[0]?.data?.some((x) => typeof x === 'number' && x < 0)
              ? '#34d399'
              : colorAt(i));
        return { value: v, itemStyle: { color: barColor } };
      }),
    })),
  };
}

function buildPieOption(
  input: RenderDataVisualizationInput,
  variant: EChartsDiagramVariant
): Record<string, any> {
  const items = normalizeItems(input).filter((it) => it.value >= 0);
  const isRose = variant === 'rose';
  const isHalfDonut = variant === 'half_donut';
  const isSolidPie = variant === 'pie';

  return {
    backgroundColor: 'transparent',
    color: [...OBSIDIAN_ECHARTS_PALETTE],
    animationDuration: 460,
    tooltip: {
      ...BASE_TOOLTIP,
      trigger: 'item',
      formatter: '{b}: <strong>{c}</strong> ({d}%)',
    },
    legend: {
      ...BASE_LEGEND,
      bottom: 2,
      top: undefined,
    },
    series: [
      {
        name: input.title || 'Breakdown',
        type: 'pie',
        radius: isRose
          ? ['20%', '74%']
          : isSolidPie
            ? '68%'
            : isHalfDonut
              ? ['46%', '76%']
              : ['44%', '72%'],
        center: isHalfDonut ? ['50%', '68%'] : ['50%', '46%'],
        ...(isRose ? { roseType: 'area' } : {}),
        ...(isHalfDonut ? { startAngle: 180, endAngle: 360 } : {}),
        avoidLabelOverlap: true,
        padAngle: isSolidPie ? 0 : 2,
        itemStyle: {
          borderRadius: isSolidPie ? 2 : 6,
          borderColor: '#050506',
          borderWidth: 2,
        },
        label: {
          show: items.length <= 9,
          color: '#e2e8f0',
          fontSize: 10,
          fontFamily: 'monospace',
          formatter: '{b}\n{d}%',
        },
        labelLine: {
          lineStyle: { color: 'rgba(255,255,255,0.25)' },
        },
        emphasis: {
          scale: true,
          scaleSize: 6,
          label: { show: true, fontWeight: 700, color: '#ffffff' },
        },
        data: items.map((it, idx) => ({
          name: it.name,
          value: it.value,
          itemStyle: { color: colorAt(idx, it.color) },
        })),
      },
    ],
  };
}

function buildScatterOption(
  input: RenderDataVisualizationInput,
  variant: EChartsDiagramVariant
): Record<string, any> {
  const rawSeries =
    input.scatterSeries && input.scatterSeries.length > 0
      ? input.scatterSeries
      : normalizeItems(input).length > 0
        ? [
            {
              name: input.title || 'Distribution',
              data: normalizeItems(input).map((it, idx) => [
                it.category || it.name || idx,
                it.value,
                it.secondaryValue ?? Math.max(10, Math.abs(it.value)),
                it.name,
              ] as [string | number, number, number, string]),
            },
          ]
        : [];

  const isBeeswarm = variant === 'beeswarm';
  const isEffect = variant === 'effect';
  const isBubble =
    variant === 'bubble' ||
    rawSeries.some((s) =>
      s.data.some((pt) => (Array.isArray(pt) ? pt.length >= 3 : (pt.value?.length || 0) >= 3))
    );

  // Detect categorical X axis (especially common in Beeswarm plots)
  const firstPt = rawSeries[0]?.data?.[0];
  const firstX = Array.isArray(firstPt) ? firstPt[0] : firstPt?.value?.[0];
  const xIsCategory = typeof firstX === 'string';
  const xCategories: string[] = [];
  if (xIsCategory) {
    const seen = new Set<string>();
    for (const s of rawSeries) {
      for (const pt of s.data) {
        const xv = String(Array.isArray(pt) ? pt[0] : pt.value[0]);
        if (!seen.has(xv)) {
          seen.add(xv);
          xCategories.push(xv);
        }
      }
    }
  }

  // Compute bubble size scaling deterministically on server (pure JSON, no JS callback needed!)
  const zVals: number[] = [];
  for (const s of rawSeries) {
    for (const pt of s.data) {
      const z = Array.isArray(pt) ? Number(pt[2]) : Number(pt.value?.[2]);
      if (Number.isFinite(z) && z > 0) zVals.push(z);
    }
  }
  const minZ = zVals.length ? Math.min(...zVals) : 1;
  const maxZ = zVals.length ? Math.max(...zVals) : 1;
  const spanZ = Math.max(1e-9, maxZ - minZ);

  const scaleSize = (rawZ: unknown, fallback = 11): number => {
    const z = Number(rawZ);
    if (!Number.isFinite(z) || z <= 0) return fallback;
    const norm = Math.sqrt((z - minZ) / spanZ);
    return Math.round(10 + norm * 32);
  };

  return {
    backgroundColor: 'transparent',
    color: [...OBSIDIAN_ECHARTS_PALETTE],
    animationDuration: 460,
    tooltip: { ...BASE_TOOLTIP, trigger: 'item' },
    legend: { ...BASE_LEGEND, show: rawSeries.length > 1 },
    grid: { top: rawSeries.length > 1 ? 38 : 22, left: 16, right: 20, bottom: 20, containLabel: true },
    xAxis: xIsCategory
      ? {
          type: 'category',
          data: xCategories,
          name: input.xAxisLabel || undefined,
          nameTextStyle: { color: '#64748b', fontSize: 9.5, fontFamily: 'monospace' },
          ...(isBeeswarm ? { jitter: 28, jitterOverlap: false } : {}),
          ...BASE_AXIS_STYLE,
        }
      : {
          type: 'value',
          scale: true,
          name: input.xAxisLabel || undefined,
          nameTextStyle: { color: '#64748b', fontSize: 9.5, fontFamily: 'monospace' },
          ...BASE_AXIS_STYLE,
        },
    yAxis: {
      type: 'value',
      scale: true,
      name: input.yAxisLabel || input.unit || undefined,
      nameTextStyle: { color: '#64748b', fontSize: 9.5, fontFamily: 'monospace' },
      ...BASE_AXIS_STYLE,
    },
    series: rawSeries.map((s, sIdx) => {
      const seriesColor = colorAt(sIdx, s.color);
      return {
        name: s.name,
        type: isEffect ? 'effectScatter' : 'scatter',
        ...(isEffect ? { showEffectOn: 'render', rippleEffect: { brushType: 'stroke', scale: 3 } } : {}),
        emphasis: { focus: 'series' },
        itemStyle: { color: seriesColor, opacity: isBubble ? 0.78 : 0.9, borderColor: '#ffffff33', borderWidth: 1 },
        label: {
          show: isBubble && s.data.length <= 16,
          position: 'top',
          color: '#e2e8f0',
          fontSize: 9,
          fontFamily: 'monospace',
          formatter: '{b}',
        },
        data: s.data.map((pt, pIdx) => {
          if (Array.isArray(pt)) {
            const label = pt[3] !== undefined ? String(pt[3]) : `${s.name} #${pIdx + 1}`;
            return {
              name: label,
              value: [pt[0], roundVal(Number(pt[1]))],
              symbolSize: isBubble ? scaleSize(pt[2], 14) : isBeeswarm ? 9 : 11,
            };
          }
          return {
            name: pt.name || `${s.name} #${pIdx + 1}`,
            value: pt.value,
            symbolSize: pt.symbolSize ?? (isBubble ? scaleSize(pt.value[2], 14) : 11),
            ...(pt.color ? { itemStyle: { color: pt.color } } : {}),
          };
        }),
      };
    }),
  };
}

function buildCandlestickOption(input: RenderDataVisualizationInput): Record<string, any> {
  const ohlc = input.ohlc;
  const categories = ohlc?.categories || input.categories || [];
  const candles = ohlc?.candles || [];
  const volumes = ohlc?.volumes || [];
  const hasVol = volumes.length === candles.length && volumes.length > 0;

  const series: Array<Record<string, any>> = [
    {
      name: input.title || 'OHLC',
      type: 'candlestick',
      xAxisIndex: 0,
      yAxisIndex: 0,
      data: candles,
      itemStyle: {
        color: '#34d399',
        color0: '#fb7185',
        borderColor: '#34d399',
        borderColor0: '#fb7185',
      },
    },
  ];

  for (const [idx, ov] of (ohlc?.overlays || []).entries()) {
    series.push({
      name: ov.name,
      type: 'line',
      xAxisIndex: 0,
      yAxisIndex: 0,
      data: ov.data,
      smooth: true,
      showSymbol: false,
      lineStyle: { width: 1.3, color: colorAt(idx + 1, ov.color) },
    });
  }

  if (hasVol) {
    series.push({
      name: 'Volume',
      type: 'bar',
      xAxisIndex: 1,
      yAxisIndex: 1,
      data: volumes.map((v, i) => ({
        value: roundVal(v),
        itemStyle: {
          color: (candles[i]?.[1] ?? 0) >= (candles[i]?.[0] ?? 0) ? 'rgba(52,211,153,0.45)' : 'rgba(251,113,133,0.45)',
        },
      })),
    });
  }

  return {
    backgroundColor: 'transparent',
    animationDuration: 420,
    tooltip: { ...BASE_TOOLTIP, trigger: 'axis', axisPointer: { type: 'cross' } },
    axisPointer: hasVol ? { link: [{ xAxisIndex: 'all' }] } : undefined,
    legend: { ...BASE_LEGEND, show: series.length > 1 },
    grid: hasVol
      ? [
          { top: 34, left: 14, right: 16, height: '54%', containLabel: true },
          { top: '72%', left: 14, right: 16, height: '16%', containLabel: true },
        ]
      : { top: 34, left: 14, right: 16, bottom: 34, containLabel: true },
    xAxis: hasVol
      ? [
          { type: 'category', gridIndex: 0, data: categories, ...BASE_AXIS_STYLE },
          { ...BASE_AXIS_STYLE, type: 'category', gridIndex: 1, data: categories, axisLabel: { show: false } },
        ]
      : { type: 'category', data: categories, ...BASE_AXIS_STYLE },
    yAxis: hasVol
      ? [
          { type: 'value', gridIndex: 0, scale: true, ...BASE_AXIS_STYLE },
          { ...BASE_AXIS_STYLE, type: 'value', gridIndex: 1, scale: true, splitNumber: 2, axisLabel: { show: false } },
        ]
      : { type: 'value', scale: true, ...BASE_AXIS_STYLE },
    dataZoom: [
      { type: 'inside', ...(hasVol ? { xAxisIndex: [0, 1] } : {}), start: 0, end: 100 },
      {
        type: 'slider',
        ...(hasVol ? { xAxisIndex: [0, 1] } : {}),
        height: 12,
        bottom: 4,
        borderColor: 'rgba(255,255,255,0.14)',
        backgroundColor: 'rgba(255,255,255,0.02)',
        fillerColor: 'rgba(52,211,153,0.18)',
        textStyle: { color: '#94a3b8', fontSize: 9, fontFamily: 'monospace' },
      },
    ],
    series,
  };
}

function buildRadarOption(input: RenderDataVisualizationInput): Record<string, any> {
  let indicators = input.radarIndicators || [];
  let radarSeries = input.radarSeries || [];

  if (indicators.length === 0 && input.categories?.length && input.series?.length) {
    indicators = input.categories.map((name, i) => {
      const colMax = Math.max(
        1,
        ...input.series!.map((s) => Math.abs(Number(s.data[i] ?? 0)))
      );
      return { name, max: roundVal(colMax * 1.15) };
    });
    radarSeries = input.series.map((s, idx) => ({
      name: s.name,
      values: s.data.map((v) => roundVal(Number(v ?? 0))),
      color: colorAt(idx, s.color),
    }));
  } else if (indicators.length === 0 && input.items?.length) {
    const maxVal = Math.max(100, ...input.items.map((it) => Math.abs(it.value)));
    indicators = input.items.map((it) => ({ name: it.name, max: roundVal(maxVal) }));
    radarSeries = [{ name: input.title || 'Profile', values: input.items.map((it) => it.value) }];
  }

  // Ensure every indicator has a sane max
  const normalizedIndicators = indicators.map((ind, idx) => {
    const observedMax = Math.max(
      1,
      ...radarSeries.map((s) => Math.abs(Number(s.values[idx] ?? 0)))
    );
    return {
      name: ind.name,
      max: typeof ind.max === 'number' && ind.max > 0 ? ind.max : roundVal(observedMax * 1.15),
      ...(typeof ind.min === 'number' ? { min: ind.min } : {}),
    };
  });

  return {
    backgroundColor: 'transparent',
    color: [...OBSIDIAN_ECHARTS_PALETTE],
    animationDuration: 460,
    tooltip: { ...BASE_TOOLTIP, trigger: 'item' },
    legend: { ...BASE_LEGEND, show: radarSeries.length > 0 },
    radar: {
      center: ['50%', '55%'],
      radius: '64%',
      shape: 'polygon',
      splitNumber: 4,
      axisName: { color: '#cbd5e1', fontSize: 10, fontFamily: 'monospace' },
      splitLine: { lineStyle: { color: 'rgba(255,255,255,0.12)' } },
      splitArea: { areaStyle: { color: ['rgba(255,255,255,0.015)', 'rgba(255,255,255,0.035)'] } },
      axisLine: { lineStyle: { color: 'rgba(255,255,255,0.18)' } },
      indicator: normalizedIndicators,
    },
    series: [
      {
        name: input.title || 'Comparison',
        type: 'radar',
        data: radarSeries.map((s, idx) => {
          const c = colorAt(idx, s.color);
          return {
            name: s.name,
            value: s.values.map(roundVal),
            lineStyle: { color: c, width: 2 },
            itemStyle: { color: c },
            areaStyle: { color: `${c}2e` },
          };
        }),
      },
    ],
  };
}

function buildBoxplotOption(input: RenderDataVisualizationInput): Record<string, any> {
  const groups: BoxplotGroupInput[] = input.boxplotGroups || [];
  const categories = groups.map((g) => g.name);
  const boxData: Array<[number, number, number, number, number]> = [];
  const outlierPoints: Array<[number, number]> = [];

  for (let i = 0; i < groups.length; i++) {
    const g = groups[i]!;
    if (g.precomputed && g.values.length >= 5) {
      boxData.push([
        roundVal(g.values[0]!),
        roundVal(g.values[1]!),
        roundVal(g.values[2]!),
        roundVal(g.values[3]!),
        roundVal(g.values[4]!),
      ]);
    } else {
      const { summary, outliers } = computeBoxplotSummary(g.values);
      boxData.push(summary);
      for (const out of outliers) {
        outlierPoints.push([i, out]);
      }
    }
  }

  return {
    backgroundColor: 'transparent',
    animationDuration: 420,
    tooltip: { ...BASE_TOOLTIP, trigger: 'item' },
    grid: { top: 24, left: 16, right: 18, bottom: 20, containLabel: true },
    xAxis: {
      type: 'category',
      data: categories,
      boundaryGap: true,
      name: input.xAxisLabel || undefined,
      nameTextStyle: { color: '#64748b', fontSize: 9.5, fontFamily: 'monospace' },
      ...BASE_AXIS_STYLE,
    },
    yAxis: {
      type: 'value',
      scale: true,
      name: input.yAxisLabel || input.unit || undefined,
      nameTextStyle: { color: '#64748b', fontSize: 9.5, fontFamily: 'monospace' },
      ...BASE_AXIS_STYLE,
    },
    series: [
      {
        name: input.title || 'Distribution',
        type: 'boxplot',
        data: boxData,
        itemStyle: {
          color: 'rgba(56, 189, 248, 0.22)',
          borderColor: '#38bdf8',
          borderWidth: 1.6,
        },
      },
      ...(outlierPoints.length > 0
        ? [
            {
              name: 'Outliers',
              type: 'scatter',
              data: outlierPoints,
              symbolSize: 7,
              itemStyle: { color: '#fb7185' },
            },
          ]
        : []),
    ],
  };
}

function buildHeatmapOption(input: RenderDataVisualizationInput): Record<string, any> {
  const hm = input.heatmap;
  const xLabels = hm?.xLabels || input.matrix?.xLabels || [];
  const yLabels = hm?.yLabels || input.matrix?.yLabels || [];
  const xIdxMap = new Map(xLabels.map((l, i) => [l, i]));
  const yIdxMap = new Map(yLabels.map((l, i) => [l, i]));

  const cells: Array<[number, number, number]> = hm
    ? hm.cells.map(([x, y, v]) => [
        typeof x === 'number' ? x : (xIdxMap.get(String(x)) ?? 0),
        typeof y === 'number' ? y : (yIdxMap.get(String(y)) ?? 0),
        roundVal(Number(v ?? 0)),
      ])
    : (input.matrix?.cells || []).map((c) => [
        typeof c.x === 'number' ? c.x : (xIdxMap.get(String(c.x)) ?? 0),
        typeof c.y === 'number' ? c.y : (yIdxMap.get(String(c.y)) ?? 0),
        roundVal(Number(c.value ?? 0)),
      ]);

  const vals = cells.map((c) => c[2]);
  const minVal = hm?.min ?? input.matrix?.min ?? (vals.length ? Math.min(...vals) : 0);
  const maxVal = hm?.max ?? input.matrix?.max ?? (vals.length ? Math.max(...vals) : 100);
  const hasNeg = minVal < 0 && maxVal > 0;

  return {
    backgroundColor: 'transparent',
    animationDuration: 420,
    tooltip: { ...BASE_TOOLTIP, position: 'top' },
    grid: { top: 18, left: 16, right: 18, bottom: 52, containLabel: true },
    xAxis: {
      type: 'category',
      data: xLabels,
      splitArea: { show: true, areaStyle: { color: ['rgba(255,255,255,0.02)', 'rgba(255,255,255,0.04)'] } },
      ...BASE_AXIS_STYLE,
    },
    yAxis: {
      type: 'category',
      data: yLabels,
      splitArea: { show: true, areaStyle: { color: ['rgba(255,255,255,0.02)', 'rgba(255,255,255,0.04)'] } },
      ...BASE_AXIS_STYLE,
    },
    visualMap: {
      min: minVal,
      max: maxVal === minVal ? minVal + 1 : maxVal,
      calculable: true,
      orient: 'horizontal',
      left: 'center',
      bottom: 4,
      itemWidth: 12,
      itemHeight: 110,
      textStyle: { color: '#94a3b8', fontSize: 9.5, fontFamily: 'monospace' },
      inRange: {
        color: hasNeg
          ? ['#fb7185', '#1e293b', '#34d399']
          : ['#0f172a', '#1d4ed8', '#38bdf8', '#34d399', '#facc15'],
      },
    },
    series: [
      {
        name: input.title || 'Heatmap',
        type: 'heatmap',
        data: cells,
        label: {
          show: hm?.showValues !== false && cells.length <= 80,
          color: '#f8fafc',
          fontSize: 9.5,
          fontFamily: 'monospace',
        },
        emphasis: {
          itemStyle: { shadowBlur: 10, shadowColor: 'rgba(255, 255, 255, 0.35)' },
        },
      },
    ],
  };
}

function buildCalendarOption(input: RenderDataVisualizationInput): Record<string, any> {
  const entries = (input.calendar?.entries || []).map(([d, v]) => [String(d), roundVal(Number(v ?? 0))]);
  const dates = entries.map((e) => String(e[0])).sort();
  const range =
    input.calendar?.range ||
    (dates.length >= 2
      ? [dates[0]!, dates[dates.length - 1]!]
      : dates.length === 1
        ? dates[0]!.slice(0, 4)
        : String(new Date().getUTCFullYear()));
  const vals = entries.map((e) => Number(e[1]));
  const minVal = input.calendar?.min ?? (vals.length ? Math.min(0, ...vals) : 0);
  const maxVal = input.calendar?.max ?? (vals.length ? Math.max(1, ...vals) : 10);

  return {
    backgroundColor: 'transparent',
    animationDuration: 420,
    tooltip: { ...BASE_TOOLTIP, position: 'top' },
    visualMap: {
      min: minVal,
      max: maxVal === minVal ? minVal + 1 : maxVal,
      type: 'piecewise',
      orient: 'horizontal',
      left: 'center',
      bottom: 6,
      textStyle: { color: '#94a3b8', fontSize: 9.5, fontFamily: 'monospace' },
      inRange: {
        color: ['#0f172a', '#065f46', '#059669', '#34d399', '#a7f3d0'],
      },
    },
    calendar: {
      top: 40,
      left: 34,
      right: 16,
      bottom: 46,
      cellSize: ['auto', 16],
      range,
      itemStyle: {
        color: '#0b0e14',
        borderWidth: 1,
        borderColor: 'rgba(255,255,255,0.08)',
      },
      splitLine: { lineStyle: { color: 'rgba(255,255,255,0.2)', width: 1.2 } },
      yearLabel: { show: true, color: '#94a3b8', fontFamily: 'monospace', fontSize: 10 },
      monthLabel: { color: '#cbd5e1', fontFamily: 'monospace', fontSize: 9.5 },
      dayLabel: { color: '#64748b', fontFamily: 'monospace', fontSize: 9 },
    },
    series: [
      {
        name: input.title || 'Activity',
        type: 'heatmap',
        coordinateSystem: 'calendar',
        data: entries,
      },
    ],
  };
}

function buildGraphOption(
  input: RenderDataVisualizationInput,
  variant: EChartsDiagramVariant
): Record<string, any> {
  const { nodes, links, categories } = normalizeNodesAndLinks(input);
  const layout: 'force' | 'circular' | 'none' =
    variant === 'circular' ? 'circular' : variant === 'none' ? 'none' : 'force';

  const catIdxMap = new Map(categories.map((c, idx) => [c.name, idx]));
  const maxNodeVal = Math.max(1, ...nodes.map((n) => Math.abs(Number(n.value ?? 1))));

  return {
    backgroundColor: 'transparent',
    color: [...OBSIDIAN_ECHARTS_PALETTE],
    animationDuration: 520,
    tooltip: { ...BASE_TOOLTIP, trigger: 'item' },
    legend: categories.length > 0 ? { ...BASE_LEGEND, data: categories.map((c) => c.name) } : { show: false },
    series: [
      {
        name: input.title || 'Network',
        type: 'graph',
        layout,
        roam: true,
        draggable: layout === 'force',
        ...(layout === 'force'
          ? {
              force: {
                repulsion: nodes.length > 15 ? 210 : 280,
                edgeLength: [55, 130],
                gravity: 0.08,
              },
            }
          : {}),
        ...(layout === 'circular' ? { circular: { rotateLabel: true } } : {}),
        categories,
        label: {
          show: true,
          position: 'right',
          color: '#e2e8f0',
          fontSize: 10,
          fontFamily: 'monospace',
        },
        edgeSymbol: ['none', 'arrow'],
        edgeSymbolSize: [4, 8],
        lineStyle: {
          color: 'source',
          curveness: 0.22,
          opacity: 0.65,
          width: 1.5,
        },
        emphasis: {
          focus: 'adjacency',
          lineStyle: { width: 3, opacity: 1 },
        },
        data: nodes.map((n, idx) => {
          const catIndex =
            typeof n.category === 'number'
              ? n.category
              : typeof n.category === 'string'
                ? catIdxMap.get(n.category)
                : undefined;
          const computedSize =
            n.symbolSize ??
            (n.value !== undefined
              ? Math.round(14 + Math.sqrt(Math.abs(n.value) / maxNodeVal) * 24)
              : 20);
          return {
            id: n.id || n.name,
            name: n.name,
            ...(n.value !== undefined ? { value: roundVal(n.value) } : {}),
            ...(catIndex !== undefined ? { category: catIndex } : {}),
            ...(typeof n.x === 'number' ? { x: n.x } : {}),
            ...(typeof n.y === 'number' ? { y: n.y } : {}),
            symbolSize: computedSize,
            itemStyle: {
              color: n.color || (catIndex !== undefined ? colorAt(catIndex) : colorAt(idx)),
              borderColor: '#ffffff44',
              borderWidth: 1.2,
            },
          };
        }),
        links: links.map((l) => ({
          source: l.source,
          target: l.target,
          value: l.value,
          ...(l.label
            ? { label: { show: true, formatter: l.label, color: '#94a3b8', fontSize: 9 } }
            : {}),
        })),
      },
    ],
  };
}

function buildLinesOption(input: RenderDataVisualizationInput): Record<string, any> {
  const flowLines = input.lines || [];
  const xs: number[] = [];
  const ys: number[] = [];
  const anchorPoints: Array<{ name: string; value: [number, number] }> = [];
  const seenAnchor = new Set<string>();

  for (const fl of flowLines) {
    const [from, to] = fl.coords;
    xs.push(from[0], to[0]);
    ys.push(from[1], to[1]);
    const fk = `${from[0]},${from[1]}`;
    const tk = `${to[0]},${to[1]}`;
    if (!seenAnchor.has(fk)) {
      seenAnchor.add(fk);
      anchorPoints.push({ name: fl.fromName || 'Origin', value: [from[0], from[1]] });
    }
    if (!seenAnchor.has(tk)) {
      seenAnchor.add(tk);
      anchorPoints.push({ name: fl.toName || 'Target', value: [to[0], to[1]] });
    }
  }

  return {
    backgroundColor: 'transparent',
    animationDuration: 460,
    tooltip: { ...BASE_TOOLTIP, trigger: 'item' },
    grid: { top: 24, left: 16, right: 20, bottom: 20, containLabel: true },
    xAxis: {
      type: 'value',
      scale: true,
      name: input.xAxisLabel || undefined,
      ...BASE_AXIS_STYLE,
    },
    yAxis: {
      type: 'value',
      scale: true,
      name: input.yAxisLabel || undefined,
      ...BASE_AXIS_STYLE,
    },
    series: [
      {
        name: input.title || 'Flows',
        type: 'lines',
        coordinateSystem: 'cartesian2d',
        polyline: false,
        effect: {
          show: true,
          period: 4,
          trailLength: 0.3,
          symbol: 'arrow',
          symbolSize: 6,
          color: '#ffffff',
        },
        lineStyle: {
          width: 2,
          curveness: 0.22,
          opacity: 0.72,
        },
        data: flowLines.map((fl, idx) => ({
          name: fl.name || `${fl.fromName || 'A'} → ${fl.toName || 'B'}`,
          coords: fl.coords,
          value: fl.value,
          lineStyle: { color: colorAt(idx, fl.color) },
        })),
      },
      {
        name: 'Nodes',
        type: 'effectScatter',
        coordinateSystem: 'cartesian2d',
        symbolSize: 9,
        rippleEffect: { brushType: 'stroke', scale: 2.5 },
        itemStyle: { color: '#34d399' },
        label: {
          show: true,
          position: 'top',
          color: '#e2e8f0',
          fontSize: 9.5,
          fontFamily: 'monospace',
          formatter: '{b}',
        },
        data: anchorPoints,
      },
    ],
  };
}

function buildTreeOption(
  input: RenderDataVisualizationInput,
  variant: EChartsDiagramVariant
): Record<string, any> {
  const root = normalizeHierarchyRoot(input);
  const isRadial = variant === 'radial';
  const orient = input.treeOrient || 'LR';

  return {
    backgroundColor: 'transparent',
    animationDuration: 500,
    tooltip: { ...BASE_TOOLTIP, trigger: 'item', triggerOn: 'mousemove' },
    series: [
      {
        type: 'tree',
        data: [root],
        layout: isRadial ? 'radial' : 'orthogonal',
        orient: isRadial ? undefined : orient,
        top: isRadial ? '14%' : '8%',
        bottom: isRadial ? '14%' : '8%',
        left: isRadial ? '14%' : '12%',
        right: isRadial ? '14%' : '22%',
        symbol: 'circle',
        symbolSize: 9,
        roam: true,
        expandAndCollapse: true,
        initialTreeDepth: 3,
        itemStyle: {
          color: '#34d399',
          borderColor: '#ffffff',
          borderWidth: 1.2,
        },
        lineStyle: {
          color: 'rgba(148, 163, 184, 0.45)',
          width: 1.4,
          curveness: 0.45,
        },
        label: {
          position: isRadial ? 'top' : 'left',
          verticalAlign: 'middle',
          align: isRadial ? 'center' : 'right',
          color: '#e2e8f0',
          fontSize: 10,
          fontFamily: 'monospace',
        },
        leaves: {
          label: {
            position: isRadial ? 'top' : 'right',
            verticalAlign: 'middle',
            align: isRadial ? 'center' : 'left',
            color: '#cbd5e1',
            fontSize: 10,
            fontFamily: 'monospace',
          },
        },
        emphasis: { focus: 'descendant' },
      },
    ],
  };
}

function buildTreemapOption(input: RenderDataVisualizationInput): Record<string, any> {
  const root = normalizeHierarchyRoot(input);
  const data = root.children && root.children.length > 0 ? root.children : [root];

  return {
    backgroundColor: 'transparent',
    color: [...OBSIDIAN_ECHARTS_PALETTE],
    animationDuration: 460,
    tooltip: { ...BASE_TOOLTIP, trigger: 'item' },
    series: [
      {
        name: input.title || root.name || 'Treemap',
        type: 'treemap',
        top: 10,
        bottom: 28,
        left: 6,
        right: 6,
        roam: false,
        nodeClick: 'zoomToNode',
        breadcrumb: {
          show: true,
          bottom: 2,
          itemStyle: {
            color: 'rgba(255,255,255,0.08)',
            borderColor: 'rgba(255,255,255,0.2)',
            textStyle: { color: '#e2e8f0', fontSize: 10, fontFamily: 'monospace' },
          },
        },
        label: {
          show: true,
          color: '#050506',
          fontWeight: 700,
          fontSize: 10.5,
          fontFamily: 'monospace',
          formatter: '{b}\n{c}',
        },
        upperLabel: {
          show: true,
          height: 20,
          color: '#f8fafc',
          fontSize: 10,
          fontFamily: 'monospace',
        },
        itemStyle: {
          borderColor: '#050506',
          borderWidth: 2,
          gapWidth: 2,
          borderRadius: 4,
        },
        levels: [
          { itemStyle: { borderColor: '#050506', borderWidth: 3, gapWidth: 3 } },
          { colorSaturation: [0.45, 0.85], itemStyle: { borderColor: '#050506', borderWidth: 2, gapWidth: 2 } },
          { colorSaturation: [0.35, 0.75], itemStyle: { borderColor: '#050506', borderWidth: 1, gapWidth: 1 } },
        ],
        data,
      },
    ],
  };
}

function buildSunburstOption(input: RenderDataVisualizationInput): Record<string, any> {
  const root = normalizeHierarchyRoot(input);
  const data = root.children && root.children.length > 0 ? root.children : [root];

  return {
    backgroundColor: 'transparent',
    color: [...OBSIDIAN_ECHARTS_PALETTE],
    animationDuration: 480,
    tooltip: { ...BASE_TOOLTIP, trigger: 'item' },
    series: [
      {
        name: input.title || root.name || 'Sunburst',
        type: 'sunburst',
        radius: ['16%', '88%'],
        center: ['50%', '50%'],
        sort: 'desc',
        emphasis: { focus: 'ancestor' },
        itemStyle: {
          borderRadius: 4,
          borderColor: '#050506',
          borderWidth: 2,
        },
        label: {
          color: '#050506',
          fontSize: 9.5,
          fontWeight: 700,
          fontFamily: 'monospace',
          minAngle: 12,
        },
        data,
      },
    ],
  };
}

function buildParallelOption(input: RenderDataVisualizationInput): Record<string, any> {
  let axes = input.parallel?.axes || [];
  let pSeries = input.parallel?.series || [];

  // Fallback adapter if radar/categories were passed
  if (axes.length === 0 && input.radarIndicators?.length && input.radarSeries?.length) {
    axes = input.radarIndicators.map((ind) => ({ name: ind.name, max: ind.max, min: ind.min }));
    pSeries = input.radarSeries.map((s) => ({ name: s.name, rows: [s.values], color: s.color }));
  }

  return {
    backgroundColor: 'transparent',
    color: [...OBSIDIAN_ECHARTS_PALETTE],
    animationDuration: 460,
    tooltip: { ...BASE_TOOLTIP, trigger: 'item' },
    legend: { ...BASE_LEGEND, show: pSeries.length > 1 },
    parallel: {
      top: pSeries.length > 1 ? 48 : 34,
      left: 36,
      right: 36,
      bottom: 24,
      parallelAxisDefault: {
        nameLocation: 'end',
        nameGap: 14,
        nameTextStyle: { color: '#cbd5e1', fontSize: 10, fontFamily: 'monospace' },
        axisLine: { lineStyle: { color: 'rgba(255,255,255,0.28)' } },
        axisTick: { lineStyle: { color: 'rgba(255,255,255,0.28)' } },
        axisLabel: { color: '#94a3b8', fontSize: 9, fontFamily: 'monospace' },
      },
    },
    parallelAxis: axes.map((ax, dim) => ({
      dim,
      name: ax.name,
      ...(ax.categories?.length ? { type: 'category', data: ax.categories } : { type: 'value' }),
      ...(typeof ax.min === 'number' ? { min: ax.min } : {}),
      ...(typeof ax.max === 'number' ? { max: ax.max } : {}),
    })),
    series: pSeries.map((s, idx) => ({
      name: s.name,
      type: 'parallel',
      smooth: 0.15,
      lineStyle: {
        width: 2.2,
        opacity: 0.8,
        color: colorAt(idx, s.color),
      },
      data: s.rows,
    })),
  };
}

function buildSankeyOption(input: RenderDataVisualizationInput): Record<string, any> {
  const { nodes, links } = normalizeNodesAndLinks(input);

  return {
    backgroundColor: 'transparent',
    color: [...OBSIDIAN_ECHARTS_PALETTE],
    animationDuration: 480,
    tooltip: { ...BASE_TOOLTIP, trigger: 'item', triggerOn: 'mousemove' },
    series: [
      {
        name: input.title || 'Flow',
        type: 'sankey',
        top: 16,
        bottom: 16,
        left: 16,
        right: 92,
        nodeWidth: 16,
        nodeGap: 12,
        draggable: true,
        emphasis: { focus: 'adjacency' },
        label: {
          color: '#e2e8f0',
          fontSize: 10,
          fontFamily: 'monospace',
        },
        lineStyle: {
          color: 'gradient',
          curveness: 0.5,
          opacity: 0.42,
        },
        itemStyle: {
          borderColor: '#050506',
          borderWidth: 1,
          borderRadius: 2,
        },
        data: nodes.map((n, idx) => ({
          name: n.name,
          itemStyle: { color: colorAt(idx, n.color) },
        })),
        links: links.map((l) => ({
          source: l.source,
          target: l.target,
          value: l.value ?? 1,
        })),
      },
    ],
  };
}

/**
 * Apache ECharts 6 Native Chord Diagram (`type: 'chord'`).
 */
function buildChordOption(input: RenderDataVisualizationInput): Record<string, any> {
  const { nodes, links } = normalizeNodesAndLinks(input);

  return {
    backgroundColor: 'transparent',
    color: [...OBSIDIAN_ECHARTS_PALETTE],
    animationDuration: 500,
    tooltip: { ...BASE_TOOLTIP, trigger: 'item' },
    legend: {
      ...BASE_LEGEND,
      bottom: 2,
      top: undefined,
      show: nodes.length <= 10,
    },
    series: [
      {
        name: input.title || 'Chord',
        type: 'chord',
        clockwise: true,
        padAngle: 3,
        minAngle: 8,
        center: ['50%', '46%'],
        radius: ['62%', '74%'],
        label: {
          show: true,
          color: '#e2e8f0',
          fontSize: 10,
          fontFamily: 'monospace',
        },
        itemStyle: {
          borderColor: '#050506',
          borderWidth: 1.5,
          borderRadius: 3,
        },
        lineStyle: {
          color: 'gradient',
          opacity: 0.45,
        },
        emphasis: {
          focus: 'adjacency',
          lineStyle: { opacity: 0.9 },
        },
        data: nodes.map((n, idx) => ({
          name: n.name,
          ...(n.value !== undefined ? { value: roundVal(n.value) } : {}),
          itemStyle: { color: colorAt(idx, n.color) },
        })),
        links: links.map((l) => ({
          source: l.source,
          target: l.target,
          value: l.value ?? 1,
        })),
      },
    ],
  };
}

function buildFunnelOption(
  input: RenderDataVisualizationInput,
  variant: EChartsDiagramVariant
): Record<string, any> {
  const items = normalizeItems(input);
  const sort: 'descending' | 'ascending' = variant === 'ascending' ? 'ascending' : 'descending';

  return {
    backgroundColor: 'transparent',
    color: [...OBSIDIAN_ECHARTS_PALETTE],
    animationDuration: 460,
    tooltip: { ...BASE_TOOLTIP, trigger: 'item', formatter: '{b}: <strong>{c}</strong>' },
    legend: { ...BASE_LEGEND, bottom: 2, top: undefined },
    series: [
      {
        name: input.title || 'Funnel',
        type: 'funnel',
        left: '12%',
        right: '12%',
        top: 16,
        bottom: 36,
        minSize: '12%',
        maxSize: '94%',
        sort,
        gap: 4,
        label: {
          show: true,
          position: 'inside',
          color: '#050506',
          fontWeight: 700,
          fontSize: 10.5,
          fontFamily: 'monospace',
          formatter: '{b}: {c}',
        },
        itemStyle: {
          borderColor: '#050506',
          borderWidth: 1.5,
          borderRadius: 3,
        },
        emphasis: {
          label: { fontSize: 12, color: '#ffffff' },
        },
        data: items.map((it, idx) => ({
          name: it.name,
          value: Math.abs(it.value),
          itemStyle: { color: colorAt(idx, it.color) },
        })),
      },
    ],
  };
}

function buildGaugeOption(
  input: RenderDataVisualizationInput,
  variant: EChartsDiagramVariant
): Record<string, any> {
  const gauges =
    input.gaugeItems && input.gaugeItems.length > 0
      ? input.gaugeItems
      : normalizeItems(input)
          .slice(0, 3)
          .map((it) => ({
            name: it.name,
            value: it.value,
            min: 0,
            max: Math.max(100, it.value),
            unit: input.unit || '',
            color: it.color,
          }));

  const isRing = variant === 'ring' || variant === 'progress';
  const isGrade = variant === 'grade';
  const count = Math.max(1, Math.min(3, gauges.length));

  const series = gauges.slice(0, 3).map((g, idx) => {
    const min = typeof g.min === 'number' ? g.min : 0;
    const max = typeof g.max === 'number' && g.max > min ? g.max : Math.max(100, g.value);
    const pct = (g.value - min) / Math.max(1e-9, max - min);
    const gaugeColor =
      g.color || (pct >= 0.7 ? '#34d399' : pct >= 0.4 ? '#facc15' : '#fb7185');
    const centerX =
      count === 1 ? '50%' : count === 2 ? (idx === 0 ? '28%' : '72%') : `${18 + idx * 32}%`;
    const radius = count === 1 ? '84%' : count === 2 ? '68%' : '56%';
    const unitSuffix = g.unit ?? input.unit ?? '';

    return {
      name: g.name,
      type: 'gauge',
      min,
      max,
      center: [centerX, isRing ? '52%' : '58%'],
      radius,
      startAngle: isRing ? 90 : 205,
      endAngle: isRing ? -270 : -25,
      progress: {
        show: true,
        roundCap: true,
        width: isRing ? 14 : 11,
        itemStyle: { color: gaugeColor },
      },
      pointer: {
        show: !isRing,
        length: '56%',
        width: 4,
        itemStyle: { color: '#f8fafc' },
      },
      axisLine: {
        roundCap: true,
        lineStyle: {
          width: isRing ? 14 : 11,
          color: isGrade
            ? [
                [0.33, '#fb7185'],
                [0.66, '#facc15'],
                [1, '#34d399'],
              ]
            : [[1, 'rgba(255,255,255,0.12)']],
        },
      },
      axisTick: { show: !isRing, splitNumber: 4, lineStyle: { color: 'rgba(255,255,255,0.22)' } },
      splitLine: { show: !isRing, length: 8, lineStyle: { color: 'rgba(255,255,255,0.3)' } },
      axisLabel: {
        show: !isRing && count <= 2,
        color: '#94a3b8',
        fontSize: 9,
        fontFamily: 'monospace',
        distance: 14,
      },
      title: {
        show: true,
        offsetCenter: [0, isRing ? '24%' : '62%'],
        color: '#cbd5e1',
        fontSize: count === 1 ? 11 : 9.5,
        fontFamily: 'monospace',
      },
      detail: {
        valueAnimation: true,
        offsetCenter: [0, isRing ? '-4%' : '32%'],
        fontSize: count === 1 ? 22 : 16,
        fontWeight: 700,
        fontFamily: 'monospace',
        color: '#ffffff',
        formatter: `{value}${unitSuffix === '%' ? '%' : unitSuffix ? ` ${unitSuffix}` : ''}`,
      },
      data: [{ value: roundVal(g.value), name: g.name }],
    };
  });

  return {
    backgroundColor: 'transparent',
    animationDuration: 520,
    tooltip: { ...BASE_TOOLTIP, trigger: 'item' },
    series,
  };
}

function buildPictorialBarOption(
  input: RenderDataVisualizationInput,
  variant: EChartsDiagramVariant
): Record<string, any> {
  const { categories, series } = normalizeCategoriesAndSeries(input);
  const primary = series[0] || { name: 'Value', data: [] };
  const isHill = variant === 'hill';

  return {
    backgroundColor: 'transparent',
    color: [...OBSIDIAN_ECHARTS_PALETTE],
    animationDuration: 460,
    tooltip: { ...BASE_TOOLTIP, trigger: 'axis', axisPointer: { type: 'none' } },
    grid: { top: 22, left: 14, right: 16, bottom: 18, containLabel: true },
    xAxis: { type: 'category', data: categories, ...BASE_AXIS_STYLE },
    yAxis: {
      type: 'value',
      name: input.yAxisLabel || input.unit || undefined,
      nameTextStyle: { color: '#64748b', fontSize: 9.5, fontFamily: 'monospace' },
      ...BASE_AXIS_STYLE,
    },
    series: [
      {
        name: primary.name,
        type: 'pictorialBar',
        symbol: isHill
          ? 'path://M0,10 L10,10 C5.5,10 5.5,5 5,0 C4.5,5 4.5,10 0,10 z'
          : 'roundRect',
        symbolRepeat: !isHill,
        symbolSize: isHill ? ['82%', '100%'] : [22, 5],
        symbolMargin: isHill ? undefined : 3,
        symbolClip: !isHill,
        z: 3,
        data: primary.data.map((v, i) => ({
          value: v,
          itemStyle: { color: colorAt(i) },
        })),
      },
    ],
  };
}

function buildThemeRiverOption(input: RenderDataVisualizationInput): Record<string, any> {
  const riverRows = (input.riverData || []).map((r) => [
    String(r.date),
    roundVal(Number(r.value ?? 0)),
    String(r.theme),
  ]);
  const themes = [...new Set(riverRows.map((r) => String(r[2])))];

  return {
    backgroundColor: 'transparent',
    color: [...OBSIDIAN_ECHARTS_PALETTE],
    animationDuration: 480,
    tooltip: {
      ...BASE_TOOLTIP,
      trigger: 'axis',
      axisPointer: { type: 'line', lineStyle: { color: 'rgba(255,255,255,0.28)', width: 1 } },
    },
    legend: { ...BASE_LEGEND, data: themes },
    singleAxis: {
      top: 42,
      bottom: 28,
      left: 24,
      right: 24,
      type: 'time',
      axisLine: { lineStyle: { color: 'rgba(255,255,255,0.2)' } },
      axisTick: { lineStyle: { color: 'rgba(255,255,255,0.2)' } },
      axisLabel: { color: '#94a3b8', fontSize: 9.5, fontFamily: 'monospace' },
      splitLine: { show: true, lineStyle: { color: 'rgba(255,255,255,0.06)', type: 'dotted' } },
    },
    series: [
      {
        name: input.title || 'Stream',
        type: 'themeRiver',
        emphasis: {
          itemStyle: { shadowBlur: 14, shadowColor: 'rgba(255,255,255,0.3)' },
        },
        label: { color: '#f8fafc', fontSize: 9.5, fontFamily: 'monospace' },
        data: riverRows,
      },
    ],
  };
}

/**
 * Apache ECharts 6 Native Matrix Coordinate System (`matrix` component + `heatmap` series).
 */
function buildMatrixOption(input: RenderDataVisualizationInput): Record<string, any> {
  const xLabels = input.matrix?.xLabels || input.heatmap?.xLabels || [];
  const yLabels = input.matrix?.yLabels || input.heatmap?.yLabels || [];
  const rawCells = input.matrix?.cells
    ? input.matrix.cells.map((c) => [
        typeof c.x === 'number' ? (xLabels[c.x] ?? String(c.x)) : String(c.x),
        typeof c.y === 'number' ? (yLabels[c.y] ?? String(c.y)) : String(c.y),
        roundVal(Number(c.value ?? 0)),
      ])
    : (input.heatmap?.cells || []).map(([x, y, v]) => [
        typeof x === 'number' ? (xLabels[x] ?? String(x)) : String(x),
        typeof y === 'number' ? (yLabels[y] ?? String(y)) : String(y),
        roundVal(Number(v ?? 0)),
      ]);

  const vals = rawCells.map((c) => Number(c[2]));
  const minVal = input.matrix?.min ?? input.heatmap?.min ?? (vals.length ? Math.min(...vals) : -1);
  const maxVal = input.matrix?.max ?? input.heatmap?.max ?? (vals.length ? Math.max(...vals) : 1);
  const hasNeg = minVal < 0 && maxVal > 0;

  return {
    backgroundColor: 'transparent',
    animationDuration: 420,
    tooltip: { ...BASE_TOOLTIP, trigger: 'item' },
    matrix: {
      top: 16,
      left: 14,
      right: 14,
      bottom: 50,
      x: {
        data: xLabels,
        label: { color: '#cbd5e1', fontSize: 10, fontFamily: 'monospace' },
        itemStyle: { color: 'rgba(255,255,255,0.04)', borderColor: 'rgba(255,255,255,0.14)' },
      },
      y: {
        data: yLabels,
        label: { color: '#cbd5e1', fontSize: 10, fontFamily: 'monospace' },
        itemStyle: { color: 'rgba(255,255,255,0.04)', borderColor: 'rgba(255,255,255,0.14)' },
      },
      body: {
        itemStyle: { borderColor: 'rgba(255,255,255,0.1)' },
      },
      corner: {
        itemStyle: { color: 'rgba(255,255,255,0.03)', borderColor: 'rgba(255,255,255,0.14)' },
      },
    },
    visualMap: {
      min: minVal,
      max: maxVal === minVal ? minVal + 1 : maxVal,
      orient: 'horizontal',
      left: 'center',
      bottom: 4,
      calculable: true,
      itemWidth: 12,
      itemHeight: 110,
      textStyle: { color: '#94a3b8', fontSize: 9.5, fontFamily: 'monospace' },
      inRange: {
        color: hasNeg
          ? ['#fb7185', '#1e293b', '#34d399']
          : ['#0f172a', '#1d4ed8', '#38bdf8', '#34d399', '#facc15'],
      },
    },
    series: [
      {
        name: input.title || 'Matrix',
        type: 'heatmap',
        coordinateSystem: 'matrix',
        data: rawCells,
        label: {
          show: rawCells.length <= 64,
          color: '#f8fafc',
          fontSize: 9.5,
          fontFamily: 'monospace',
        },
      },
    ],
  };
}

function buildComboOption(input: RenderDataVisualizationInput): Record<string, any> {
  const { categories, series } = normalizeCategoriesAndSeries(input);
  const hasSecondary = series.some((s) => (s.yAxisIndex ?? 0) > 0);

  return {
    backgroundColor: 'transparent',
    color: [...OBSIDIAN_ECHARTS_PALETTE],
    animationDuration: 440,
    tooltip: { ...BASE_TOOLTIP, trigger: 'axis', axisPointer: { type: 'cross' } },
    legend: { ...BASE_LEGEND, show: series.length > 1 },
    grid: { top: 38, left: 14, right: hasSecondary ? 22 : 16, bottom: 18, containLabel: true },
    xAxis: { type: 'category', data: categories, ...BASE_AXIS_STYLE },
    yAxis: hasSecondary
      ? [
          {
            type: 'value',
            name: input.yAxisLabel || input.unit || undefined,
            nameTextStyle: { color: '#64748b', fontSize: 9.5, fontFamily: 'monospace' },
            ...BASE_AXIS_STYLE,
          },
          {
            type: 'value',
            name: input.secondaryUnit || undefined,
            nameTextStyle: { color: '#64748b', fontSize: 9.5, fontFamily: 'monospace' },
            ...BASE_AXIS_STYLE,
            splitLine: { show: false },
          },
        ]
      : {
          type: 'value',
          name: input.yAxisLabel || input.unit || undefined,
          nameTextStyle: { color: '#64748b', fontSize: 9.5, fontFamily: 'monospace' },
          ...BASE_AXIS_STYLE,
        },
    series: series.map((s, idx) => {
      const sType = s.type || (idx === 0 ? 'bar' : 'line');
      const color = colorAt(idx, s.color);
      return {
        name: s.name,
        type: sType,
        yAxisIndex: hasSecondary ? (s.yAxisIndex ?? (sType === 'line' && idx > 0 ? 1 : 0)) : 0,
        data: s.data,
        ...(sType === 'bar'
          ? { barMaxWidth: 28, itemStyle: { color, borderRadius: [4, 4, 0, 0] } }
          : {
              smooth: s.smooth ?? true,
              symbolSize: 6,
              itemStyle: { color },
              lineStyle: { width: 2.2, color, type: s.lineType || 'solid' },
            }),
      };
    }),
  };
}

function compileOptionFor(
  chartType: EChartsDiagramType,
  variant: EChartsDiagramVariant,
  input: RenderDataVisualizationInput
): Record<string, any> {
  if (input.customOption && typeof input.customOption === 'object' && !Array.isArray(input.customOption)) {
    const cleaned = sanitizeEChartsJsonValue(input.customOption) as Record<string, any>;
    return {
      backgroundColor: 'transparent',
      color: [...OBSIDIAN_ECHARTS_PALETTE],
      tooltip: { ...BASE_TOOLTIP },
      ...cleaned,
    };
  }

  switch (chartType) {
    case 'line':
      return buildLineOrAreaOption(input, 'line', variant);
    case 'area':
      return buildLineOrAreaOption(input, 'area', variant);
    case 'bar':
      return buildBarOption(input, variant);
    case 'pie':
      return buildPieOption(input, variant);
    case 'scatter':
      return buildScatterOption(input, variant);
    case 'candlestick':
      return buildCandlestickOption(input);
    case 'radar':
      return buildRadarOption(input);
    case 'boxplot':
      return buildBoxplotOption(input);
    case 'heatmap':
      return buildHeatmapOption(input);
    case 'calendar':
      return buildCalendarOption(input);
    case 'graph':
      return buildGraphOption(input, variant);
    case 'lines':
      return buildLinesOption(input);
    case 'tree':
      return buildTreeOption(input, variant);
    case 'treemap':
      return buildTreemapOption(input);
    case 'sunburst':
      return buildSunburstOption(input);
    case 'parallel':
      return buildParallelOption(input);
    case 'sankey':
      return buildSankeyOption(input);
    case 'chord':
      return buildChordOption(input);
    case 'funnel':
      return buildFunnelOption(input, variant);
    case 'gauge':
      return buildGaugeOption(input, variant);
    case 'pictorial_bar':
      return buildPictorialBarOption(input, variant);
    case 'theme_river':
      return buildThemeRiverOption(input);
    case 'matrix':
      return buildMatrixOption(input);
    case 'combo':
      return buildComboOption(input);
    default:
      return buildBarOption(input, 'vertical');
  }
}

/**
 * Generates compatible one-tap alternate Apache ECharts views for the active dataset so the user
 * can pivot visualizations live right inside the conversation card (zero extra backend roundtrip).
 */
function buildAlternateViews(
  primaryType: EChartsDiagramType,
  primaryVariant: EChartsDiagramVariant,
  input: RenderDataVisualizationInput
): EChartsAlternateView[] {
  if (input.customOption) return [];
  const candidates: Array<{ id: string; label: string; chartType: EChartsDiagramType; variant: EChartsDiagramVariant }> = [];

  const items = normalizeItems(input);
  const allNonNegItems = items.length > 0 && items.every((it) => it.value >= 0);

  if (primaryType === 'pie') {
    candidates.push(
      { id: 'pie:donut', label: 'DONUT', chartType: 'pie', variant: 'donut' },
      { id: 'pie:rose', label: 'ROSE', chartType: 'pie', variant: 'rose' },
      { id: 'treemap:default', label: 'TREEMAP', chartType: 'treemap', variant: 'default' },
      { id: 'bar:horizontal', label: 'BAR', chartType: 'bar', variant: 'horizontal' }
    );
  } else if (primaryType === 'bar' || primaryType === 'pictorial_bar') {
    candidates.push(
      { id: 'bar:vertical', label: 'BAR', chartType: 'bar', variant: 'vertical' },
      { id: 'bar:horizontal', label: 'HORIZ', chartType: 'bar', variant: 'horizontal' },
      { id: 'bar:polar', label: 'POLAR', chartType: 'bar', variant: 'polar' },
      { id: 'pictorial_bar:dotted', label: 'PICTORIAL', chartType: 'pictorial_bar', variant: 'dotted' }
    );
    if (allNonNegItems && items.length <= 10 && !input.series?.length) {
      candidates.push({ id: 'pie:donut', label: 'DONUT', chartType: 'pie', variant: 'donut' });
    }
  } else if (primaryType === 'line' || primaryType === 'area') {
    candidates.push(
      { id: 'line:smoothed', label: 'LINE', chartType: 'line', variant: 'smoothed' },
      { id: 'area:gradient', label: 'AREA', chartType: 'area', variant: 'gradient' },
      { id: 'bar:vertical', label: 'BAR', chartType: 'bar', variant: 'vertical' },
      { id: 'line:step', label: 'STEP', chartType: 'line', variant: 'step' }
    );
  } else if (primaryType === 'sankey' || primaryType === 'chord' || primaryType === 'graph') {
    candidates.push(
      { id: 'sankey:default', label: 'SANKEY', chartType: 'sankey', variant: 'default' },
      { id: 'chord:default', label: 'CHORD', chartType: 'chord', variant: 'default' },
      { id: 'graph:force', label: 'FORCE', chartType: 'graph', variant: 'force' },
      { id: 'graph:circular', label: 'CIRCULAR', chartType: 'graph', variant: 'circular' }
    );
  } else if (primaryType === 'tree' || primaryType === 'treemap' || primaryType === 'sunburst') {
    candidates.push(
      { id: 'treemap:default', label: 'TREEMAP', chartType: 'treemap', variant: 'default' },
      { id: 'sunburst:default', label: 'SUNBURST', chartType: 'sunburst', variant: 'default' },
      { id: 'tree:orthogonal', label: 'TREE', chartType: 'tree', variant: 'orthogonal' },
      { id: 'tree:radial', label: 'RADIAL', chartType: 'tree', variant: 'radial' }
    );
  } else if (primaryType === 'heatmap' || primaryType === 'matrix') {
    candidates.push(
      { id: 'heatmap:default', label: 'HEATMAP', chartType: 'heatmap', variant: 'default' },
      { id: 'matrix:default', label: 'MATRIX', chartType: 'matrix', variant: 'default' }
    );
  } else if (primaryType === 'radar' || primaryType === 'parallel') {
    if (input.radarIndicators?.length && input.radarSeries?.length) {
      candidates.push(
        { id: 'radar:default', label: 'RADAR', chartType: 'radar', variant: 'default' },
        { id: 'parallel:default', label: 'PARALLEL', chartType: 'parallel', variant: 'default' }
      );
    }
  } else if (primaryType === 'scatter') {
    candidates.push(
      { id: 'scatter:scatter', label: 'SCATTER', chartType: 'scatter', variant: 'scatter' },
      { id: 'scatter:effect', label: 'RIPPLE', chartType: 'scatter', variant: 'effect' },
      { id: 'scatter:bubble', label: 'BUBBLE', chartType: 'scatter', variant: 'bubble' }
    );
  } else if (primaryType === 'funnel') {
    candidates.push(
      { id: 'funnel:descending', label: 'FUNNEL', chartType: 'funnel', variant: 'descending' },
      { id: 'bar:horizontal', label: 'BAR', chartType: 'bar', variant: 'horizontal' },
      { id: 'pie:donut', label: 'DONUT', chartType: 'pie', variant: 'donut' }
    );
  } else if (primaryType === 'gauge') {
    candidates.push(
      { id: 'gauge:speedometer', label: 'DIAL', chartType: 'gauge', variant: 'speedometer' },
      { id: 'gauge:ring', label: 'RING', chartType: 'gauge', variant: 'ring' },
      { id: 'gauge:grade', label: 'GRADE', chartType: 'gauge', variant: 'grade' }
    );
  }

  // Ensure the primary view is included first and deduplicate by id
  const primaryId = `${primaryType}:${primaryVariant}`;
  const dedup = new Map<string, { id: string; label: string; chartType: EChartsDiagramType; variant: EChartsDiagramVariant }>();
  if (candidates.length > 0) {
    const primaryMatch = candidates.find((c) => c.id === primaryId);
    if (primaryMatch) {
      dedup.set(primaryMatch.id, primaryMatch);
    } else {
      dedup.set(primaryId, {
        id: primaryId,
        label: primaryVariant !== 'default' ? primaryVariant.toUpperCase().replace(/_/g, ' ') : primaryType.toUpperCase().replace(/_/g, ' '),
        chartType: primaryType,
        variant: primaryVariant,
      });
    }
    for (const c of candidates) {
      if (!dedup.has(c.id)) dedup.set(c.id, c);
    }
  }

  return [...dedup.values()].slice(0, 4).map((c) => ({
    id: c.id,
    label: c.label,
    chartType: c.chartType,
    variant: c.variant,
    option: sanitizeEChartsJsonValue(compileOptionFor(c.chartType, c.variant, input)) as Record<string, any>,
  }));
}

function deriveSummaryStats(
  chartType: EChartsDiagramType,
  input: RenderDataVisualizationInput
): EChartsStatBadge[] {
  if (Array.isArray(input.summaryStats) && input.summaryStats.length > 0) {
    return input.summaryStats.slice(0, 4);
  }
  const unit = input.unit;
  const items = normalizeItems(input);
  if (items.length > 0) {
    const total = items.reduce((acc, it) => acc + it.value, 0);
    const sorted = [...items].sort((a, b) => b.value - a.value);
    const top = sorted[0]!;
    return [
      { label: 'ITEMS', value: String(items.length) },
      { label: 'TOP', value: `${top.name} (${formatBadgeValue(top.value, unit)})`, tone: 'accent' },
      { label: 'TOTAL', value: formatBadgeValue(total, unit) },
    ];
  }
  if (input.series?.length) {
    const primary = input.series[0]!;
    const finite = primary.data.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    if (finite.length > 0) {
      const latest = finite[finite.length - 1]!;
      const max = Math.max(...finite);
      const min = Math.min(...finite);
      return [
        { label: 'LATEST', value: formatBadgeValue(latest, unit), tone: 'accent' },
        { label: 'HIGH', value: formatBadgeValue(max, unit) },
        { label: 'LOW', value: formatBadgeValue(min, unit) },
        { label: 'PTS', value: String(finite.length) },
      ];
    }
  }
  if (input.links?.length) {
    const totalFlow = input.links.reduce((acc, l) => acc + (Number(l.value) || 0), 0);
    const { nodes } = normalizeNodesAndLinks(input);
    return [
      { label: 'NODES', value: String(nodes.length) },
      { label: 'LINKS', value: String(input.links.length) },
      ...(totalFlow > 0 ? [{ label: 'FLOW', value: formatBadgeValue(totalFlow, unit), tone: 'accent' as const }] : []),
    ];
  }
  if (input.gaugeItems?.length) {
    return input.gaugeItems.slice(0, 3).map((g) => ({
      label: g.name.toUpperCase().slice(0, 14),
      value: formatBadgeValue(g.value, g.unit || unit),
      tone: 'accent',
    }));
  }
  if (input.calendar?.entries?.length) {
    const total = input.calendar.entries.reduce((a, [, v]) => a + (Number(v) || 0), 0);
    const activeDays = input.calendar.entries.filter(([, v]) => Number(v) > 0).length;
    return [
      { label: 'ACTIVE DAYS', value: String(activeDays), tone: 'accent' },
      { label: 'TOTAL', value: formatBadgeValue(total, unit) },
    ];
  }
  return [{ label: 'ENGINE', value: `ECHARTS 6 // ${chartType.toUpperCase()}` }];
}

function defaultHeightForType(chartType: EChartsDiagramType): number {
  switch (chartType) {
    case 'sankey':
    case 'chord':
    case 'graph':
    case 'tree':
    case 'sunburst':
    case 'treemap':
    case 'candlestick':
    case 'matrix':
      return 340;
    case 'calendar':
      return 240;
    case 'gauge':
      return 270;
    default:
      return 300;
  }
}

/**
 * Compiles any declarative visualization request into a validated, pure-JSON
 * Apache ECharts 6 `EChartsVisualizationSpec` ready for inline chat, Live Voice, and A2UI rendering.
 */
export function buildEChartsVisualizationSpec(
  input: RenderDataVisualizationInput
): EChartsVisualizationSpec {
  const { chartType, variant } = recommendChartType(input);
  const rawOption = compileOptionFor(chartType, variant, input);
  const sanitizedOption = sanitizeEChartsJsonValue(rawOption) as Record<string, any>;
  const alternateViews = buildAlternateViews(chartType, variant, input);
  const summaryStats = deriveSummaryStats(chartType, input);

  const labelPretty = chartType.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  const title = (input.title || `${labelPretty} Visualization`).trim().slice(0, 120);
  const subtitle = (
    input.subtitle ||
    `${labelPretty}${variant !== 'default' ? ` (${variant.replace(/_/g, ' ')})` : ''} • Apache ECharts 6`
  )
    .trim()
    .slice(0, 220);

  return {
    kind: 'echarts_visualization',
    chartId: `echarts-${chartType}-${crypto.randomUUID().slice(0, 8)}`,
    chartType,
    variant,
    title,
    subtitle,
    ...(input.unit ? { unit: input.unit } : {}),
    ...(input.source ? { source: input.source } : {}),
    ...(input.preset ? { preset: input.preset } : {}),
    heightHint: defaultHeightForType(chartType),
    summaryStats,
    echartsOption: sanitizedOption,
    ...(alternateViews.length > 1 ? { alternateViews } : {}),
    generatedAt: new Date().toISOString(),
  };
}
