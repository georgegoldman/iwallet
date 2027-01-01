import { z } from 'zod';
import type { AuthUser } from '../../auth/user-context.js';
import { buildEChartsVisualizationSpec } from '../../visualization/echarts-diagram.engine.js';
import {
  ECHARTS_DIAGRAM_TYPES,
  ONCHAIN_VISUALIZATION_PRESETS,
  type RenderDataVisualizationInput,
} from '../../visualization/echarts-diagram.types.js';
import {
  buildOnChainPresetVisualization,
  type OnChainPresetDeps,
} from '../../visualization/onchain-presets.service.js';
import { asError, asText, defineTool, type McpToolDefinition } from './types.js';

const CHART_TYPE_ENUM = z.enum(['auto', ...ECHARTS_DIAGRAM_TYPES]);

const VARIANT_ENUM = z.enum([
  'default',
  'basic',
  'smoothed',
  'step',
  'stacked',
  'gradient',
  'vertical',
  'horizontal',
  'grouped',
  'waterfall',
  'polar',
  'pie',
  'donut',
  'half_donut',
  'rose',
  'scatter',
  'bubble',
  'effect',
  'beeswarm',
  'force',
  'circular',
  'none',
  'orthogonal',
  'radial',
  'descending',
  'ascending',
  'speedometer',
  'progress',
  'grade',
  'ring',
  'dotted',
  'bar_shape',
  'hill',
]);

const PRESET_ENUM = z.enum(ONCHAIN_VISUALIZATION_PRESETS);

/**
 * Executes `render_data_visualization`: either hydrates a live on-chain preset OR compiles
 * conversation-grounded data into any of the 24 Apache ECharts 6 diagram types.
 */
export async function executeRenderDataVisualization(
  args: RenderDataVisualizationInput,
  user: AuthUser,
  deps?: OnChainPresetDeps
) {
  try {
    if (args.preset) {
      const spec = await buildOnChainPresetVisualization(args.preset, args, user, deps);
      return asText(spec);
    }
    const spec = buildEChartsVisualizationSpec(args);
    return asText(spec);
  } catch (error) {
    return asError('Error rendering Apache ECharts data visualization', error);
  }
}

export const VISUALIZATION_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'render_data_visualization',
    title: 'Render Apache ECharts 6 Data Visualization Diagram',
    agent: 'market',
    risk: 'R',
    readOnly: true,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      'Context-driven Apache ECharts 6 visualization tool supporting all 24 official diagram types PLUS 12 live on-chain presets. ALWAYS choose the diagram that authentically fits the analysis (NEVER random): line/area for time-series & odds trajectories; horizontal/grouped/stacked bar for rankings, multi-outcome bet odds, YES/NO splits, volumes & fees; radar for 4-7 normalized 0-100 grading/risk factors; scatter/bubble for 2D comparisons (Liquidity vs Score); pie/donut or treemap STRICTLY for parts-of-a-whole portfolio allocations summing to 100% (never for binary odds or scores); gauge for a single KPI/risk score; sankey for flows. Pass chartType="auto" with conversationContext to select deterministically.',
    schema: {
      chartType: CHART_TYPE_ENUM.default('auto').describe(
        'Diagram type: "auto", "pie", "bar", "line", "area", "scatter", "candlestick", "radar", "boxplot", "heatmap", "calendar", "graph", "lines", "tree", "treemap", "sunburst", "parallel", "sankey", "chord", "funnel", "gauge", "pictorial_bar", "theme_river", "matrix", or "combo"'
      ),
      variant: VARIANT_ENUM.optional().describe(
        'Sub-style (e.g. "donut"|"rose"|"half_donut" for pie; "horizontal"|"stacked"|"waterfall"|"polar" for bar; "bubble"|"effect"|"beeswarm" for scatter; "force"|"circular" for graph; "orthogonal"|"radial" for tree; "speedometer"|"ring"|"grade" for gauge)'
      ),
      preset: PRESET_ENUM.optional().describe(
        'Optional live on-chain auto-data preset: "portfolio_allocation", "defi_tvl_treemap", "market_movers_bar", "pool_liquidity_scatter", "token_ta_radar", "token_risk_gauge", "order_flow_sankey", "orderbook_funnel", "vault_cashflow_sankey", "vault_activity_calendar", "nft_collections_treemap", or "yield_apy_comparison"'
      ),
      asset: z
        .string()
        .optional()
        .describe('Optional Sui token ticker for presets (e.g. "SUI", "DEEP", "CETUS", "WAL")'),
      timeframe: z
        .enum(['5m', '15m', '1h', '4h', '1d'])
        .optional()
        .describe('Optional timeframe for on-chain TA presets'),
      limit: z
        .number()
        .int()
        .min(3)
        .max(20)
        .optional()
        .describe('Optional item limit for presets (default 10)'),
      title: z.string().optional().describe('Clear chart title'),
      subtitle: z.string().optional().describe('Short subtitle / context note'),
      unit: z.string().optional().describe('Primary metric unit (e.g. "USD", "%", "SUI", "SOL", "$M")'),
      secondaryUnit: z.string().optional().describe('Optional secondary Y-axis unit for combo charts'),
      xAxisLabel: z.string().optional().describe('X-axis label'),
      yAxisLabel: z.string().optional().describe('Y-axis label'),
      source: z.string().optional().describe('Data source badge (e.g. "CoinGecko API", "iWallet Vault")'),
      conversationContext: z
        .string()
        .optional()
        .describe('Short summary of what the user asked so chartType="auto" picks the ideal diagram'),
      categories: z
        .array(z.string())
        .optional()
        .describe('X-axis category labels for line, area, bar, pictorial_bar, or combo'),
      series: z
        .array(
          z.object({
            name: z.string(),
            data: z.array(z.number().nullable()),
            type: z.enum(['line', 'bar', 'scatter', 'effectScatter', 'pictorialBar']).optional(),
            color: z.string().optional(),
            smooth: z.boolean().optional(),
            area: z.boolean().optional(),
            stack: z.string().optional(),
            step: z.union([z.enum(['start', 'middle', 'end']), z.literal(false)]).optional(),
            yAxisIndex: z.number().int().min(0).max(1).optional(),
            lineType: z.enum(['solid', 'dashed', 'dotted']).optional(),
          })
        )
        .optional()
        .describe('Named numeric series for line, area, bar, pictorial_bar, or combo'),
      items: z
        .array(
          z.object({
            name: z.string(),
            value: z.number(),
            category: z.string().optional(),
            color: z.string().optional(),
            secondaryValue: z.number().optional(),
          })
        )
        .optional()
        .describe('Name-value pairs for pie, donut, rose, bar, funnel, treemap, sunburst, or gauge'),
      scatterSeries: z
        .array(
          z.object({
            name: z.string(),
            data: z.array(z.any()),
            color: z.string().optional(),
          })
        )
        .optional()
        .describe('Scatter/bubble/effect/beeswarm points: [x, y] or [x, y, size, label]'),
      ohlc: z
        .object({
          categories: z.array(z.string()),
          candles: z.array(z.tuple([z.number(), z.number(), z.number(), z.number()])),
          volumes: z.array(z.number()).optional(),
          overlays: z
            .array(
              z.object({
                name: z.string(),
                data: z.array(z.number().nullable()),
                color: z.string().optional(),
              })
            )
            .optional(),
        })
        .optional()
        .describe('OHLC candlestick data in ECharts order [open, close, low, high]'),
      radarIndicators: z
        .array(
          z.object({
            name: z.string(),
            max: z.number().optional(),
            min: z.number().optional(),
          })
        )
        .optional()
        .describe('Axes for radar charts'),
      radarSeries: z
        .array(
          z.object({
            name: z.string(),
            values: z.array(z.number()),
            color: z.string().optional(),
          })
        )
        .optional()
        .describe('Series polygons for radar charts'),
      boxplotGroups: z
        .array(
          z.object({
            name: z.string(),
            values: z.array(z.number()),
            precomputed: z.boolean().optional(),
          })
        )
        .optional()
        .describe('Raw sample arrays or precomputed [min,Q1,median,Q3,max] tuples for boxplot'),
      heatmap: z
        .object({
          xLabels: z.array(z.string()),
          yLabels: z.array(z.string()),
          cells: z.array(z.tuple([z.union([z.number(), z.string()]), z.union([z.number(), z.string()]), z.number()])),
          min: z.number().optional(),
          max: z.number().optional(),
          showValues: z.boolean().optional(),
        })
        .optional()
        .describe('2D grid heatmap data'),
      calendar: z
        .object({
          range: z.union([z.string(), z.tuple([z.string(), z.string()])]).optional(),
          entries: z.array(z.tuple([z.string(), z.number()])),
          min: z.number().optional(),
          max: z.number().optional(),
        })
        .optional()
        .describe('Calendar heatmap [YYYY-MM-DD, value] entries'),
      nodes: z
        .array(
          z.object({
            id: z.string().optional(),
            name: z.string(),
            value: z.number().optional(),
            category: z.union([z.string(), z.number()]).optional(),
            symbolSize: z.number().optional(),
            x: z.number().optional(),
            y: z.number().optional(),
            color: z.string().optional(),
          })
        )
        .optional()
        .describe('Nodes for sankey, chord, or graph diagrams'),
      links: z
        .array(
          z.object({
            source: z.string(),
            target: z.string(),
            value: z.number().optional(),
            label: z.string().optional(),
          })
        )
        .optional()
        .describe('Directed/weighted links for sankey, chord, or graph diagrams'),
      categoriesList: z.array(z.string()).optional().describe('Optional legend groups for graph nodes'),
      lines: z
        .array(
          z.object({
            name: z.string().optional(),
            fromName: z.string().optional(),
            toName: z.string().optional(),
            coords: z.tuple([z.tuple([z.number(), z.number()]), z.tuple([z.number(), z.number()])]),
            value: z.number().optional(),
            color: z.string().optional(),
          })
        )
        .optional()
        .describe('Directed 2D coordinate routes for lines flow diagrams'),
      tree: z
        .record(z.string(), z.any())
        .optional()
        .describe('Hierarchical root node { name, value?, children?: [...] } for tree, treemap, or sunburst'),
      treeOrient: z.enum(['LR', 'RL', 'TB', 'BT']).optional().describe('Tree orientation'),
      parallel: z
        .object({
          axes: z.array(
            z.object({
              name: z.string(),
              min: z.number().optional(),
              max: z.number().optional(),
              categories: z.array(z.string()).optional(),
            })
          ),
          series: z.array(
            z.object({
              name: z.string(),
              rows: z.array(z.array(z.union([z.number(), z.string()]))),
              color: z.string().optional(),
            })
          ),
        })
        .optional()
        .describe('Multi-attribute axes & rows for parallel coordinates'),
      riverData: z
        .array(
          z.object({
            date: z.string(),
            value: z.number(),
            theme: z.string(),
          })
        )
        .optional()
        .describe('Time-indexed theme rows for theme_river streamgraph'),
      gaugeItems: z
        .array(
          z.object({
            name: z.string(),
            value: z.number(),
            min: z.number().optional(),
            max: z.number().optional(),
            unit: z.string().optional(),
            color: z.string().optional(),
          })
        )
        .optional()
        .describe('1-3 KPI dials for gauge diagrams'),
      matrix: z
        .object({
          xLabels: z.array(z.string()),
          yLabels: z.array(z.string()),
          cells: z.array(
            z.object({
              x: z.union([z.string(), z.number()]),
              y: z.union([z.string(), z.number()]),
              value: z.number(),
              label: z.string().optional(),
            })
          ),
          min: z.number().optional(),
          max: z.number().optional(),
        })
        .optional()
        .describe('Apache ECharts 6 Matrix coordinate table/correlation cells'),
      markLines: z
        .array(
          z.object({
            label: z.string(),
            yValue: z.number().optional(),
            xValue: z.union([z.number(), z.string()]).optional(),
            color: z.string().optional(),
          })
        )
        .optional()
        .describe('Reference threshold lines'),
      summaryStats: z
        .array(
          z.object({
            label: z.string(),
            value: z.string(),
            tone: z.enum(['neutral', 'positive', 'negative', 'accent']).optional(),
          })
        )
        .optional()
        .describe('Optional 1-4 top HUD stat badges'),
      customOption: z
        .record(z.string(), z.any())
        .optional()
        .describe('Optional pure-JSON Apache ECharts 6 option override for advanced layouts'),
    },
    handler: async (args, user) => executeRenderDataVisualization(args as RenderDataVisualizationInput, user),
  }),
];
