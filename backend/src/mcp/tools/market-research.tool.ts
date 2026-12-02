import { z } from 'zod';
import type { AuthUser } from '../../auth/user-context.js';
import type { AnalysisTimeframe } from '../../market/sui-market-intel.js';
import {
  runMarketResearchAgent,
  type RunMarketResearchOptions,
} from '../../market-research/market-research.service.js';
import { asError, asText, defineTool, type McpToolDefinition } from './types.js';

export type MarketResearchToolDeps = Pick<
  RunMarketResearchOptions,
  | 'fetchFn'
  | 'newsSearchFn'
  | 'llmSynthesizeFn'
  | 'includeNewsResearch'
  | 'includeLlmSynthesis'
  | 'memoryContextOverride'
>;

export async function executePredictMarketOutlook(
  args: {
    asset?: string;
    horizon?: '24h' | '7d' | '30d';
    timeframe?: AnalysisTimeframe;
    question?: string;
    includeChart?: boolean;
    fresh?: boolean;
  },
  userOrDeps?: AuthUser | MarketResearchToolDeps,
  maybeDeps?: MarketResearchToolDeps
) {
  const user =
    userOrDeps && ('gmail' in userOrDeps || 'address' in userOrDeps || 'sub' in userOrDeps)
      ? (userOrDeps as AuthUser)
      : undefined;
  const deps = user ? maybeDeps : (userOrDeps as MarketResearchToolDeps | undefined);
  try {
    const report = await runMarketResearchAgent({
      asset: args.asset,
      horizon: args.horizon,
      timeframe: args.timeframe,
      question: args.question,
      includeChart: args.includeChart,
      fresh: args.fresh,
      user,
      fetchFn: deps?.fetchFn,
      newsSearchFn: deps?.newsSearchFn,
      llmSynthesizeFn: deps?.llmSynthesizeFn,
      includeNewsResearch: deps?.includeNewsResearch,
      includeLlmSynthesis: deps?.includeLlmSynthesis,
      memoryContextOverride: deps?.memoryContextOverride,
    });
    return asText(report);
  } catch (error) {
    return asError('Error running Market Research & Forecast Service Agent', error);
  }
}

export const MARKET_RESEARCH_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'predict_market_outlook',
    agent: 'market',
    risk: 'R',
    readOnly: true,
    description:
      'Delegates to the dedicated iWallet Quantitative Market Analyst, Strategy & Forecasting Agent. Pass asset="AUTO" (or omit) to scan active Sui DEX pools, TVL, Fear & Greed, and macro regime automatically, OR specify SUI, CETUS, DEEP, WAL, NAVX, SCA, SEND, BLUE, NS, BUCK, HASUI, 0x pool ID, Move coinType, or iWallet $TOKEN bonding curve. Computes EWMA volatility, multi-timeframe TA, live order-flow CVD, background BTC/SUI correlation, news catalysts, calibrated Bull/Base/Bear probability scenarios, conditional strategy playbooks, invalidation level, and an interactive ECharts Forecast Scenario Cone.',
    schema: {
      asset: z
        .string()
        .default('AUTO')
        .describe(
          'Target Sui token ticker, bonding curve, pool/coinType, or "AUTO" to scan the Sui market automatically'
        ),
      horizon: z
        .enum(['24h', '7d', '30d'])
        .default('7d')
        .describe('Forecast horizon: "24h", "7d", or "30d"'),
      timeframe: z
        .enum(['5m', '15m', '1h', '4h', '1d'])
        .optional()
        .describe('Optional OHLCV candle timeframe (defaults to 1h for 24h, 4h for 7d, 1d for 30d)'),
      question: z
        .string()
        .optional()
        .describe('User natural-language market forecast, strategy, or research question for tailored synthesis'),
      includeChart: z
        .boolean()
        .default(true)
        .describe('Attach an interactive Apache ECharts Bull/Base/Bear Forecast Scenario Cone'),
      fresh: z
        .boolean()
        .default(false)
        .describe('Bypass short-term upstream caches for a fresh market pull'),
    },
    handler: async (args, user) => executePredictMarketOutlook(args, user),
  }),
];
