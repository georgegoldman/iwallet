import type { EChartsLineChartSpec } from '../market/sui-echarts-line.js';

/**
 * Complete catalog of Apache ECharts 6 visualization diagram types
 * (Reference: https://echarts.apache.org/en/index.html & https://echarts.apache.org/examples/en/index.html).
 */
export const ECHARTS_DIAGRAM_TYPES = [
  'line',
  'area',
  'bar',
  'pie',
  'scatter',
  'candlestick',
  'radar',
  'boxplot',
  'heatmap',
  'calendar',
  'graph',
  'lines',
  'tree',
  'treemap',
  'sunburst',
  'parallel',
  'sankey',
  'chord',
  'funnel',
  'gauge',
  'pictorial_bar',
  'theme_river',
  'matrix',
  'combo',
] as const;

export type EChartsDiagramType = (typeof ECHARTS_DIAGRAM_TYPES)[number];

export type EChartsDiagramVariant =
  | 'default'
  // Line & Area variants
  | 'basic'
  | 'smoothed'
  | 'step'
  | 'stacked'
  | 'gradient'
  // Bar variants
  | 'vertical'
  | 'horizontal'
  | 'grouped'
  | 'waterfall'
  | 'polar'
  // Pie variants
  | 'pie'
  | 'donut'
  | 'half_donut'
  | 'rose'
  // Scatter variants
  | 'scatter'
  | 'bubble'
  | 'effect'
  | 'beeswarm'
  // Graph / Tree variants
  | 'force'
  | 'circular'
  | 'none'
  | 'orthogonal'
  | 'radial'
  // Funnel variants
  | 'descending'
  | 'ascending'
  // Gauge variants
  | 'speedometer'
  | 'progress'
  | 'grade'
  | 'ring'
  // Pictorial variants
  | 'dotted'
  | 'bar_shape'
  | 'hill';

export const ONCHAIN_VISUALIZATION_PRESETS = [
  'portfolio_allocation',
  'defi_tvl_treemap',
  'market_movers_bar',
  'pool_liquidity_scatter',
  'token_ta_radar',
  'token_risk_gauge',
  'order_flow_sankey',
  'orderbook_funnel',
  'vault_cashflow_sankey',
  'vault_activity_calendar',
  'nft_collections_treemap',
  'yield_apy_comparison',
] as const;

export type OnChainVisualizationPreset = (typeof ONCHAIN_VISUALIZATION_PRESETS)[number];

export interface EChartsStatBadge {
  label: string;
  value: string;
  tone?: 'neutral' | 'positive' | 'negative' | 'accent';
}

export interface EChartsAlternateView {
  id: string;
  label: string;
  chartType: EChartsDiagramType;
  variant?: EChartsDiagramVariant;
  option: Record<string, any>;
}

/**
 * Unified Apache ECharts 6 visualization envelope returned by `render_data_visualization`
 * and rendered inline inside iWallet text chat, Live Voice, and A2UI surfaces.
 */
export interface EChartsVisualizationSpec {
  kind: 'echarts_visualization';
  chartId: string;
  chartType: EChartsDiagramType;
  variant: EChartsDiagramVariant;
  title: string;
  subtitle: string;
  unit?: string;
  source?: string;
  preset?: OnChainVisualizationPreset;
  heightHint?: number;
  summaryStats?: EChartsStatBadge[];
  echartsOption: Record<string, any>;
  alternateViews?: EChartsAlternateView[];
  generatedAt: string;
}

/**
 * Union of legacy specialized on-chain line/terrain/candlestick specs and universal
 * Apache ECharts 6 diagram specs flowing through chat, Live Voice, A2UI, and history.
 */
export type ChatChartSpec = EChartsLineChartSpec | EChartsVisualizationSpec;

// ---------------------------------------------------------------------------
// Declarative Input Data Shapes (for `render_data_visualization`)
// ---------------------------------------------------------------------------

export interface CartesianSeriesInput {
  name: string;
  data: Array<number | null>;
  type?: 'line' | 'bar' | 'scatter' | 'effectScatter' | 'pictorialBar';
  color?: string;
  smooth?: boolean;
  area?: boolean;
  stack?: string;
  step?: 'start' | 'middle' | 'end' | false;
  yAxisIndex?: number;
  symbol?: string;
  lineType?: 'solid' | 'dashed' | 'dotted';
}

export interface NameValueItemInput {
  name: string;
  value: number;
  category?: string;
  color?: string;
  secondaryValue?: number;
}

export interface ScatterSeriesInput {
  name: string;
  /** [x, y] or [x, y, size] or [x, y, size, label] */
  data: Array<
    | [number | string, number]
    | [number | string, number, number]
    | [number | string, number, number, string]
    | { name?: string; value: Array<number | string>; symbolSize?: number; color?: string }
  >;
  color?: string;
}

export interface RadarIndicatorInput {
  name: string;
  max?: number;
  min?: number;
}

export interface RadarSeriesInput {
  name: string;
  values: number[];
  color?: string;
}

export interface BoxplotGroupInput {
  name: string;
  /** Either raw observations (length >= 2) or precomputed 5-number summary [min, Q1, median, Q3, max] */
  values: number[];
  precomputed?: boolean;
}

export interface HeatmapInput {
  xLabels: string[];
  yLabels: string[];
  /** [xIndexOrLabel, yIndexOrLabel, value] */
  cells: Array<[number | string, number | string, number]>;
  min?: number;
  max?: number;
  showValues?: boolean;
}

export interface CalendarHeatmapInput {
  /** Year or [startDate, endDate] range, e.g. "2026" or ["2026-01-01", "2026-06-30"] */
  range?: string | [string, string];
  /** [YYYY-MM-DD, value] */
  entries: Array<[string, number]>;
  min?: number;
  max?: number;
}

export interface GraphNodeInput {
  id?: string;
  name: string;
  value?: number;
  category?: string | number;
  symbolSize?: number;
  x?: number;
  y?: number;
  color?: string;
}

export interface GraphLinkInput {
  source: string;
  target: string;
  value?: number;
  label?: string;
}

export interface HierarchyNodeInput {
  name: string;
  value?: number;
  color?: string;
  children?: HierarchyNodeInput[];
}

export interface ParallelInput {
  axes: Array<{
    name: string;
    min?: number;
    max?: number;
    categories?: string[];
  }>;
  series: Array<{
    name: string;
    rows: Array<Array<number | string>>;
    color?: string;
  }>;
}

export interface ThemeRiverEntryInput {
  date: string;
  value: number;
  theme: string;
}

export interface GaugeItemInput {
  name: string;
  value: number;
  min?: number;
  max?: number;
  unit?: string;
  color?: string;
}

export interface OhlcInput {
  categories: string[];
  /** [open, close, low, high] */
  candles: Array<[number, number, number, number]>;
  volumes?: number[];
  overlays?: Array<{
    name: string;
    data: Array<number | null>;
    color?: string;
  }>;
}

export interface MatrixInput {
  xLabels: string[];
  yLabels: string[];
  cells: Array<{
    x: string | number;
    y: string | number;
    value: number;
    label?: string;
  }>;
  min?: number;
  max?: number;
}

export interface FlowLineItemInput {
  name?: string;
  fromName?: string;
  toName?: string;
  coords: [[number, number], [number, number]];
  value?: number;
  color?: string;
}

export interface MarkLineInput {
  label: string;
  yValue?: number;
  xValue?: number | string;
  color?: string;
}

export interface RenderDataVisualizationInput {
  chartType?: EChartsDiagramType | 'auto';
  variant?: EChartsDiagramVariant;
  preset?: OnChainVisualizationPreset;
  asset?: string;
  timeframe?: '5m' | '15m' | '1h' | '4h' | '1d';
  limit?: number;
  title?: string;
  subtitle?: string;
  unit?: string;
  secondaryUnit?: string;
  xAxisLabel?: string;
  yAxisLabel?: string;
  source?: string;
  conversationContext?: string;

  // Cartesian (line, area, bar, pictorial_bar, combo)
  categories?: string[];
  series?: CartesianSeriesInput[];

  // Proportions / Rankings / Funnel (pie, donut, rose, funnel, bar, treemap)
  items?: NameValueItemInput[];

  // Scatter / Bubble / EffectScatter / Beeswarm
  scatterSeries?: ScatterSeriesInput[];

  // Candlestick OHLCV
  ohlc?: OhlcInput;

  // Radar
  radarIndicators?: RadarIndicatorInput[];
  radarSeries?: RadarSeriesInput[];

  // Boxplot
  boxplotGroups?: BoxplotGroupInput[];

  // 2D Heatmap
  heatmap?: HeatmapInput;

  // Calendar Heatmap
  calendar?: CalendarHeatmapInput;

  // Network / Flow Diagrams (graph, sankey, chord)
  nodes?: GraphNodeInput[];
  links?: GraphLinkInput[];
  categoriesList?: string[];

  // Directed Flow Lines
  lines?: FlowLineItemInput[];

  // Hierarchical Diagrams (tree, treemap, sunburst)
  tree?: HierarchyNodeInput;
  treeOrient?: 'LR' | 'RL' | 'TB' | 'BT';

  // Parallel Coordinates
  parallel?: ParallelInput;

  // ThemeRiver (Streamgraph)
  riverData?: ThemeRiverEntryInput[];

  // Gauge
  gaugeItems?: GaugeItemInput[];

  // ECharts 6 Matrix Coordinate Grid
  matrix?: MatrixInput;

  // Optional annotations & stat badges
  markLines?: MarkLineInput[];
  summaryStats?: EChartsStatBadge[];

  // Optional validated pure-JSON Apache ECharts option override for advanced custom layouts
  customOption?: Record<string, any>;
}
