import crypto from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';
import { GoogleGenAI, Type } from '@google/genai';
import OpenAI from 'openai';
import {
  buildSmartContextWindow,
  type ConversationTurn,
} from '../agent/context-window.js';
import {
  advanceSharedMemory,
  summarizeSharedMemoryLineage,
  type ImmutableSharedMemoryState,
  type SharedMemoryLineageSummary,
} from '../agent/shared-memory.js';
import type { AuthUser } from '../auth/user-context.js';
import { getConfiguredGeminiApiKey } from '../live-voice/gemini-env.js';
import type { AnalysisTimeframe, MarketFetchFn } from '../market/sui-market-intel.js';
import {
  buildOnChainEChartsLineSpec,
  type EChartsLineChartSpec,
} from '../market/sui-echarts-line.js';
import {
  ingestCompletedTurnMemory,
  MemoryService,
  recallAgentMemoryForTurn,
} from '../memory/memory.service.js';
import type { AgentSemanticMemory, AgentUserFact } from '../memory/memory.types.js';
import { getRecentChatHistoryFromDb } from '../user_data.js';
import {
  gatherMarketResearchEvidence,
  inferAssetFromQuestion,
  loadUserHoldingsContext,
  scanSuiMarketOpportunities,
  shouldAutoDiscoverAsset,
  type GatheredMarketEvidence,
  type MarketScanSummary,
  type UserVaultPortfolioSummary,
} from './market-data.js';
import {
  computeQuantForecast,
  inferHorizonFromQuestion,
  normalizeForecastHorizon,
  type ForecastHorizon,
  type QuantForecastOutput,
  type ScenarioProjection,
  type StrategyScenarioPlaybook,
} from './quant-forecast.js';
import {
  assembleMarketResearchContextPacket,
  classifyResearchFocus,
  pruneResearchMemoryForBudget,
  shapeResearchEvidenceForLlm,
  type ResearchContextTelemetry,
} from './research-context-engine.js';
import {
  gatherStructuredNewsSentiment,
  type StructuredNewsSentiment,
} from './news-sentiment.service.js';
import {
  extractLatestMarketFeatures,
  precomputeCandleSeries,
} from './feature-engineering.js';
import {
  findLiveCandleAnalogs,
  runGbdtMarketInference,
  type GbdtPredictionOutput,
} from './gbdt-engine.js';
import {
  evaluateNoviceTradePlan,
  inferDailyTargetUsdFromQuestion,
  inferUserBudgetUsdFromQuestion,
  type NoviceTradePlan,
} from './novice-trade-guard.js';

const RESEARCH_CACHE_TTL_MS = 60_000;
const GEMINI_SEARCH_TIMEOUT_MS = 5_500;
const OPENAI_SYNTHESIS_TIMEOUT_MS = 9_000;

export const MARKET_RESEARCH_DISCLAIMER =
  'Speculative probabilistic projection derived from live on-chain, technical, and macro market observations — future market behavior is never certain; not financial advice.';

const FINANCIAL_ADVICE_REFUSAL_RE =
  /\b(?:can(?:not|'t)\s+(?:provide|give|offer)\s+(?:specific\s+|personalized\s+)?financial\s+advice|determine\s+the\s+['"]?best['"]?\s+strategy\s+tailored\s+to\s+you|predicting\s+future\s+market\s+movements?\s+is\s+speculative,?\s+and\s+it(?:'s|\s+is)\s+best\s+to\s+conduct\s+your\s+own\s+research|are\s+there\s+particular\s+tokens\s+or\s+market\s+metrics\s+you(?:'re|\s+are)\s+interested\s+in\s+analyzing|i\s+cannot\s+predict\s+(?:future\s+)?(?:crypto|market|token|price)\s+movements?)\b/i;

const OVERCONFIDENT_CERTAINTY_RE =
  /\b(?:guaranteed\s+to|will\s+(?:definitely|certainly|undoubtedly|surely)|100%\s+(?:certain|chance|probability|guaranteed)|certain\s+that\s+the\s+market|cannot\s+fail|risk[-\s]?free)\b/i;

/**
 * Detects generic LLM financial-advice or "which token?" refusal boilerplate so
 * orchestrators and synthesis pipelines never leak refusal responses to the user.
 */
export function isFinancialAdviceRefusal(text?: string | null): boolean {
  const clean = String(text || '').trim();
  if (!clean) return false;
  return FINANCIAL_ADVICE_REFUSAL_RE.test(clean);
}

/**
 * Detects overconfident certainty claims ("guaranteed to", "will definitely", "100% certain")
 * so probabilistic projections never sound like guaranteed market outcomes.
 */
export function hasOverconfidentCertaintyClaim(text?: string | null): boolean {
  const clean = String(text || '').trim();
  if (!clean) return false;
  return OVERCONFIDENT_CERTAINTY_RE.test(clean);
}

export interface AgentProgressEvent {
  runId: string;
  worker: 'market-research-agent' | 'wallet-execution-agent';
  workerLabel: string;
  stageId: string;
  label: string;
  detail?: string;
  status: 'running' | 'done' | 'error';
  cancellable?: boolean;
  memoryVersion?: string;
  startedAtMs: number;
  elapsedMs: number;
}

export interface NewsResearchSource {
  title: string;
  url: string;
}

export interface NewsResearchSnapshot {
  summary: string;
  headlines: string[];
  sources: NewsResearchSource[];
  grounded: boolean;
}

export interface LlmResearchSynthesis {
  executiveSummary: string;
  catalysts: string[];
  risks: string[];
  bullThesis?: string;
  baseThesis?: string;
  bearThesis?: string;
}

export interface MarketResearchReport {
  agentId: 'market-research-service-agent';
  agentName: string;
  asset: string;
  assetKind: GatheredMarketEvidence['assetKind'];
  venueLabel: string;
  timeframe: AnalysisTimeframe;
  horizon: ForecastHorizon;
  asOf: string;
  spotPriceUsd: number;
  spotPriceSui: number | null;
  priceChanges: GatheredMarketEvidence['priceChanges'];
  directionalBias: QuantForecastOutput['directionalBias'];
  confidenceScore: number;
  ewmaAnnualizedVolPct: number;
  horizonExpectedMovePct: number;
  executiveSummary: string;
  scenarios: {
    bull: ScenarioProjection;
    base: ScenarioProjection;
    bear: ScenarioProjection;
  };
  keyLevels: QuantForecastOutput['keyLevels'];
  strategyPlaybook: StrategyScenarioPlaybook;
  observedMarketSignals: string[];
  marketScan?: MarketScanSummary;
  userHoldings?: UserVaultPortfolioSummary | null;
  technicalSummary: {
    confluenceScore: number;
    regime: string;
    signalBias: string;
    rsi14: number | null;
    macdState: string | null;
    trendAlignment: string;
    bbSqueeze: boolean;
    higherTimeframeBias: string | null;
  };
  liquidityAndOrderFlow: GatheredMarketEvidence['liquidityAndOrderFlow'];
  macroContext: {
    macroRegime: GatheredMarketEvidence['macro']['macroRegime'];
    btcQuote: GatheredMarketEvidence['macro']['benchmarks']['BTC'] | null;
    suiQuote: GatheredMarketEvidence['macro']['benchmarks']['SUI'] | null;
    fearAndGreed: GatheredMarketEvidence['macro']['fearAndGreed'];
    correlations: GatheredMarketEvidence['macro']['correlations'];
    suiChainTvlUsd: number | null;
  };
  catalysts: string[];
  risks: string[];
  newsResearch: NewsResearchSnapshot;
  newsSentiment?: StructuredNewsSentiment;
  mlSignal?: GbdtPredictionOutput | null;
  noviceTradePlan?: NoviceTradePlan;
  researchMethod: string[];
  contextTelemetry: ResearchContextTelemetry;
  sharedMemoryMeta?: SharedMemoryLineageSummary;
  disclaimer: string;
  forecastChart?: EChartsLineChartSpec;
}

export interface RunMarketResearchOptions {
  asset?: string;
  horizon?: ForecastHorizon | string;
  timeframe?: AnalysisTimeframe;
  question?: string;
  user?: AuthUser;
  history?: ConversationTurn[];
  includeChart?: boolean;
  includeNewsResearch?: boolean;
  includeLlmSynthesis?: boolean;
  includePortfolioContext?: boolean;
  fresh?: boolean;
  fetchFn?: MarketFetchFn;
  marketScanOverride?: MarketScanSummary;
  sharedMemory?: ImmutableSharedMemoryState | null;
  onMemoryAdvance?: (nextState: ImmutableSharedMemoryState) => void;
  onProgress?: (event: AgentProgressEvent) => void;
  memoryService?: Pick<MemoryService, 'recallForTurn' | 'ingestCompletedTurn'>;
  memoryContextOverride?: {
    facts: AgentUserFact[];
    semanticMemories: AgentSemanticMemory[];
  };
  newsSearchFn?: (asset: string, question?: string) => Promise<NewsResearchSnapshot | null>;
  llmSynthesizeFn?: (params: {
    evidence: GatheredMarketEvidence;
    quant: QuantForecastOutput;
    news: ResearchNewsSummaryLike;
    systemPacket: string;
    contextTelemetry: ResearchContextTelemetry;
    question?: string;
  }) => Promise<LlmResearchSynthesis | null>;
}

type ResearchNewsSummaryLike = NewsResearchSnapshot;

function createResearchOpenAIClient(): OpenAI | null {
  const apiKey = (process.env.OPENAI_API_KEY || process.env.OPENROUTER_API_KEY || '').trim();
  if (!apiKey) return null;
  const explicitBase = (process.env.OPENAI_BASE_URL || '').trim();
  const baseURL = explicitBase
    ? explicitBase
    : !process.env.OPENAI_API_KEY && apiKey.startsWith('sk-or-')
      ? 'https://openrouter.ai/api/v1'
      : undefined;
  return new OpenAI({
    apiKey,
    ...(baseURL ? { baseURL } : {}),
  });
}

function getResearchModelId(): string {
  return (
    process.env.MARKET_RESEARCH_MODEL ||
    process.env.OPENAI_MODEL ||
    'gpt-4o-mini'
  ).trim();
}

/**
 * Runs an optional Gemini Google Search Grounding pass (`@google/genai` with `googleSearch`)
 * to collect fresh macro/protocol catalysts and citations without ever blocking or throwing.
 */
async function runGeminiNewsGrounding(
  asset: string,
  question?: string
): Promise<NewsResearchSnapshot | null> {
  const apiKey = getConfiguredGeminiApiKey();
  if (!apiKey) return null;

  try {
    const ai = new GoogleGenAI({ apiKey });
    const prompt = [
      `Conduct concise market research on ${asset} crypto / Sui ecosystem market catalysts, protocol developments, liquidity shifts, token unlocks, and macro sentiment relevant to the near-term outlook.`,
      question ? `Specific user focus: ${question}` : '',
      'Return 3-5 factual bullet points covering the latest catalysts and risks. Keep each bullet under 24 words.',
    ]
      .filter(Boolean)
      .join(' ');

    const response = await Promise.race([
      ai.models.generateContent({
        model: (process.env.GEMINI_RESEARCH_MODEL || 'gemini-2.5-flash').trim(),
        contents: prompt,
        config: {
          tools: [{ googleSearch: {} }],
          temperature: 0.2,
        },
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Gemini research timeout')), GEMINI_SEARCH_TIMEOUT_MS)
      ),
    ]);

    const rawText = String(response?.text || '').trim();
    if (!rawText) return null;

    const lines = rawText
      .split(/\r?\n/)
      .map((l) => l.replace(/^[-*•\d.)\s]+/, '').trim())
      .filter((l) => l.length >= 12)
      .slice(0, 5);

    const candidate = (response as any)?.candidates?.[0];
    const chunks = candidate?.groundingMetadata?.groundingChunks || [];
    const sources: NewsResearchSource[] = [];
    const seenUrls = new Set<string>();
    for (const chunk of chunks) {
      const uri = String(chunk?.web?.uri || '').trim();
      const title = String(chunk?.web?.title || uri).trim();
      if (uri && !seenUrls.has(uri)) {
        seenUrls.add(uri);
        sources.push({ title: title.slice(0, 90), url: uri });
        if (sources.length >= 4) break;
      }
    }

    return {
      summary: lines[0] || rawText.slice(0, 220),
      headlines: lines,
      sources,
      grounded: true,
    };
  } catch {
    return null;
  }
}

function parseAndGuardSynthesisJson(raw: string): LlmResearchSynthesis | null {
  try {
    const cleanRaw = raw
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    const parsed = JSON.parse(cleanRaw) as Record<string, any>;
    const executiveSummary = String(parsed.executiveSummary || '').trim();
    if (
      !executiveSummary ||
      isFinancialAdviceRefusal(executiveSummary) ||
      hasOverconfidentCertaintyClaim(executiveSummary)
    ) {
      return null;
    }

    const isAcceptableLine = (s: string): boolean =>
      Boolean(s) && !isFinancialAdviceRefusal(s) && !hasOverconfidentCertaintyClaim(s);

    const filterNonRefusalList = (arr: unknown): string[] =>
      Array.isArray(arr)
        ? arr.map((s) => String(s).trim()).filter(isAcceptableLine).slice(0, 4)
        : [];

    const bullThesis = parsed.bullThesis ? String(parsed.bullThesis).trim() : undefined;
    const baseThesis = parsed.baseThesis ? String(parsed.baseThesis).trim() : undefined;
    const bearThesis = parsed.bearThesis ? String(parsed.bearThesis).trim() : undefined;

    return {
      executiveSummary,
      catalysts: filterNonRefusalList(parsed.catalysts),
      risks: filterNonRefusalList(parsed.risks),
      bullThesis: bullThesis && isAcceptableLine(bullThesis) ? bullThesis : undefined,
      baseThesis: baseThesis && isAcceptableLine(baseThesis) ? baseThesis : undefined,
      bearThesis: bearThesis && isAcceptableLine(bearThesis) ? bearThesis : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Context-Engineered Specialist Strategist LLM pass (OpenAI/OpenRouter).
 * Receives the compact `<context>` + `<user_trading_profile>` + `<research_continuity>` packet
 * produced by `assembleMarketResearchContextPacket` and rejects any refusal prose.
 */
async function runOpenAIResearchSynthesis(params: {
  systemPacket: string;
  asset: string;
  horizon: ForecastHorizon;
  question?: string;
}): Promise<LlmResearchSynthesis | null> {
  const client = createResearchOpenAIClient();
  if (!client) return null;

  const { systemPacket, asset, horizon, question } = params;

  try {
    const completion = await Promise.race([
      client.chat.completions.create({
        model: getResearchModelId(),
        temperature: 0.25,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content: systemPacket,
          },
          {
            role: 'user',
            content: question?.trim()
              ? question.trim()
              : `Synthesize the ${horizon} market forecast, scenario targets, and conditional strategy setup for ${asset}.`,
          },
        ],
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('OpenAI synthesis timeout')), OPENAI_SYNTHESIS_TIMEOUT_MS)
      ),
    ]);

    const raw = completion.choices[0]?.message?.content;
    return raw ? parseAndGuardSynthesisJson(raw) : null;
  } catch {
    return null;
  }
}

/**
 * Secondary Gemini specialist analyst synthesis pass when OpenAI is unconfigured or refuses.
 */
async function runGeminiResearchSynthesis(params: {
  systemPacket: string;
  asset: string;
  horizon: ForecastHorizon;
  question?: string;
}): Promise<LlmResearchSynthesis | null> {
  const apiKey = getConfiguredGeminiApiKey();
  if (!apiKey) return null;

  const { systemPacket, asset, horizon, question } = params;
  const userPrompt = question?.trim()
    ? question.trim()
    : `Synthesize the ${horizon} market forecast, scenario targets, and conditional strategy setup for ${asset}.`;

  try {
    const ai = new GoogleGenAI({ apiKey });
    const response = await Promise.race([
      ai.models.generateContent({
        model: (process.env.GEMINI_RESEARCH_MODEL || 'gemini-2.5-flash').trim(),
        contents: `${systemPacket}\n\nUSER QUERY:\n${userPrompt}`,
        config: {
          temperature: 0.2,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              executiveSummary: { type: Type.STRING },
              catalysts: { type: Type.ARRAY, items: { type: Type.STRING } },
              risks: { type: Type.ARRAY, items: { type: Type.STRING } },
              bullThesis: { type: Type.STRING },
              baseThesis: { type: Type.STRING },
              bearThesis: { type: Type.STRING },
            },
            required: [
              'executiveSummary',
              'catalysts',
              'risks',
              'bullThesis',
              'baseThesis',
              'bearThesis',
            ],
          },
        },
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Gemini synthesis timeout')), OPENAI_SYNTHESIS_TIMEOUT_MS)
      ),
    ]);

    const raw = String(response?.text || '').trim();
    return raw ? parseAndGuardSynthesisJson(raw) : null;
  } catch {
    return null;
  }
}

function buildDeterministicResearchSynthesis(
  evidence: GatheredMarketEvidence,
  quant: QuantForecastOutput,
  news: NewsResearchSnapshot,
  marketScan?: MarketScanSummary | null
): LlmResearchSynthesis {
  const { bull, base, bear } = quant.scenarios;
  const fngNote = evidence.macro.fearAndGreed
    ? ` with Fear & Greed at ${evidence.macro.fearAndGreed.value} (${evidence.macro.fearAndGreed.classification})`
    : '';
  const btcNote =
    evidence.macro.correlations.btcCorrelation !== null
      ? ` and BTC correlation ${evidence.macro.correlations.btcCorrelation}`
      : '';
  const runnerUps =
    marketScan && marketScan.candidates.length > 1
      ? ` Market scan also flagged ${marketScan.candidates
          .slice(1, 3)
          .map((c) => `${c.symbol} (${c.rationale})`)
          .join(' and ')}.`
      : '';

  const executiveSummary =
    `Based on live market observations, ${evidence.asset} trades at $${quant.spotPriceUsd} (${evidence.technicalAnalysis.regime.replace(/_/g, ' ').toLowerCase()}, ${evidence.liquidityAndOrderFlow.flowBias.replace(/_/g, ' ').toLowerCase()}, ${quant.ewmaAnnualizedVolPct}% annualized vol${fngNote}${btcNote}). ` +
    `Without claiming certainty on how the market will behave, probabilistic ${quant.horizon} modeling leans ${quant.directionalBias.replace(/_/g, ' ')} (${quant.confidenceScore}% model confidence): Base scenario (${base.probabilityPct}%) projects $${base.targetLowUsd}–$${base.targetHighUsd}, Bull scenario (${bull.probabilityPct}%) estimates $${bull.targetLowUsd}–$${bull.targetHighUsd}, and Bear scenario (${bear.probabilityPct}%) sees $${bear.targetLowUsd}–$${bear.targetHighUsd}. ` +
    `${quant.strategyPlaybook.summary}${runnerUps} Speculative probabilistic research based on observed market data — not a certainty or financial advice.`;

  const catalysts = [
    ...evidence.technicalAnalysis.bullishFactors,
    ...news.headlines.slice(0, 2),
  ].slice(0, 4);
  if (catalysts.length === 0) {
    catalysts.push(
      `Reclaim above $${quant.keyLevels.resistance[0]} resistance with rising buy-side DEX/spot volume`
    );
  }

  const risks = [
    ...evidence.technicalAnalysis.riskFactors,
    `Breakdown below $${quant.keyLevels.invalidationUsd} thesis invalidation threshold`,
  ].slice(0, 4);

  return {
    executiveSummary,
    catalysts,
    risks,
  };
}

/**
 * Context-Engineered entry point for the Market Prediction & Research Service Agent.
 * Combines deterministic focus routing, parallel evidence gathering, EWMA quant scenario modeling,
 * L1/L2 turn continuity, L3 `MemoryService` trading-rule recall, and shaped `<context>` synthesis.
 */
export function createAgentProgressReporter(
  onProgress: ((event: AgentProgressEvent) => void) | undefined,
  worker: AgentProgressEvent['worker'],
  workerLabel: string,
  defaultMemoryVersion?: string
) {
  const runId = `${worker}-${crypto.randomUUID().slice(0, 8)}`;
  const startedAtMs = Date.now();
  return (
    stageId: string,
    status: AgentProgressEvent['status'],
    label: string,
    detail?: string,
    memoryVersionOverride?: string,
    cancellable?: boolean
  ) => {
    if (!onProgress) return;
    const memoryVersion = memoryVersionOverride || defaultMemoryVersion;
    try {
      onProgress({
        runId,
        worker,
        workerLabel,
        stageId,
        label,
        ...(detail ? { detail } : {}),
        status,
        ...(cancellable ? { cancellable: true } : {}),
        ...(memoryVersion ? { memoryVersion } : {}),
        startedAtMs,
        elapsedMs: Math.max(0, Date.now() - startedAtMs),
      });
    } catch {
      // Non-fatal progress callback error
    }
  };
}

export async function runMarketResearchAgent(
  options: RunMarketResearchOptions = {}
): Promise<MarketResearchReport> {
  const sharedMemory = options.sharedMemory ?? null;
  const emit = createAgentProgressReporter(
    options.onProgress,
    'market-research-agent',
    'iWallet',
    sharedMemory?.versionTag
  );
  const autoDiscover = shouldAutoDiscoverAsset(options.asset, options.question);
  const horizon: ForecastHorizon = options.horizon
    ? normalizeForecastHorizon(options.horizon)
    : inferHorizonFromQuestion(options.question);
  const timeframe: AnalysisTimeframe =
    options.timeframe || (horizon === '24h' ? '1h' : horizon === '30d' ? '1d' : '4h');

  const preFocus = classifyResearchFocus({
    question: options.question,
    assetKind: 'SUI_DEX_POOL',
    horizon,
  });

  const wantsPortfolio =
    Boolean(options.includePortfolioContext) ||
    /\b(?:my\s+(?:portfolio|holdings?|balance|wallet|assets?|funds?)|tailored\s+to\s+me|based\s+on\s+what\s+i\s+hold|for\s+me|daily|target|\$\d+|trade\s+plan|should\s+i\s+(?:buy|trade|enter))\b/i.test(
      options.question || ''
    );

  const initialAssetHint = autoDiscover
    ? 'SUI'
    : (options.asset || '').trim() || inferAssetFromQuestion(options.question) || 'SUI';

  emit(
    'scan',
    'running',
    autoDiscover
      ? "I'm scanning live Sui DEX pools, TVL, and liquidity…"
      : `I'm checking live ${initialAssetHint} market data and catalysts…`
  );

  const scanPromise: Promise<MarketScanSummary | null> = autoDiscover
    ? options.marketScanOverride
      ? Promise.resolve(options.marketScanOverride)
      : scanSuiMarketOpportunities({
          fresh: options.fresh,
          fetchFn: options.fetchFn,
        }).catch(() => null)
    : Promise.resolve(null);

  // Live requests ALWAYS read authoritative balances straight from Sui chain (zero cached snapshot reuse).
  // `sharedMemory.walletSnapshot` is only honored when an offline test `fetchFn` is injected.
  const offlineMemoryHoldings =
    options.fetchFn && !options.fresh ? sharedMemory?.walletSnapshot ?? null : null;
  const holdingsPromise: Promise<UserVaultPortfolioSummary | null> =
    (wantsPortfolio || Boolean(options.user)) && options.user && !options.fetchFn
      ? loadUserHoldingsContext(options.user).catch(() => null)
      : offlineMemoryHoldings
        ? Promise.resolve(offlineMemoryHoldings)
        : Promise.resolve(null);

  const shouldRunNewsGrounding =
    options.includeNewsResearch !== false &&
    (Boolean(options.newsSearchFn) ||
      preFocus.has('news_catalysts') ||
      horizon !== '24h');

  const newsPromise = shouldRunNewsGrounding
    ? options.newsSearchFn
      ? options.newsSearchFn(initialAssetHint, options.question).catch(() => null)
      : runGeminiNewsGrounding(initialAssetHint, options.question)
    : Promise.resolve(null);

  const memoryQuery = `${initialAssetHint} ${horizon} trading rule risk strategy ${options.question || ''}`.trim();
  const memoryPromise = options.memoryContextOverride
    ? Promise.resolve(options.memoryContextOverride)
    : options.user
      ? (options.memoryService
          ? options.memoryService.recallForTurn(options.user, memoryQuery)
          : recallAgentMemoryForTurn(options.user, memoryQuery)
        ).catch(() => ({
          facts: [] as AgentUserFact[],
          semanticMemories: [] as AgentSemanticMemory[],
        }))
      : Promise.resolve({
          facts: [] as AgentUserFact[],
          semanticMemories: [] as AgentSemanticMemory[],
        });

  const historyPromise =
    Array.isArray(options.history) && options.history.length > 0
      ? Promise.resolve(options.history)
      : options.user && !options.fetchFn
        ? getRecentChatHistoryFromDb(options.user.address, options.user.gmail, 16).catch(
            () => [] as ConversationTurn[]
          )
        : Promise.resolve([] as ConversationTurn[]);

  const [marketScan, userHoldings, newsRes, recalledMemory, rawHistory] = await Promise.all([
    scanPromise,
    holdingsPromise,
    newsPromise,
    memoryPromise,
    historyPromise,
  ]);

  const asset = autoDiscover ? marketScan?.leadAsset || 'SUI' : initialAssetHint;
  const scannedSymbols = marketScan?.candidates?.slice(0, 4).map((c) => c.symbol).join(', ');
  const tvlTag = marketScan?.suiChainTvlUsd
    ? ` • Sui TVL $${Math.round(marketScan.suiChainTvlUsd / 1_000_000)}M`
    : '';
  emit(
    'scan',
    'done',
    autoDiscover
      ? `Scanned ${marketScan?.candidates?.length || 1} Sui setup(s) → Lead: ${asset}`
      : `Resolved target: ${asset}`,
    scannedSymbols ? `${scannedSymbols}${tvlTag}` : undefined
  );

  emit(
    'evidence',
    'running',
    `I'm analyzing ${asset} technicals, order flow, and liquidity…`
  );
  const evidence = await gatherMarketResearchEvidence({
    asset,
    timeframe,
    fresh: options.fresh,
    fetchFn: options.fetchFn,
  });
  emit(
    'evidence',
    'done',
    `${evidence.asset} spot $${evidence.spotPriceUsd} • ${evidence.technicalAnalysis.regime.replace(/_/g, ' ')}`,
    `RSI ${evidence.technicalAnalysis.rsi14 ?? 'n/a'} • Flow: ${evidence.liquidityAndOrderFlow.flowBias.replace(/_/g, ' ')}`
  );

  emit(
    'forecast',
    'running',
    `I'm building your ${horizon} scenarios and forecast chart…`
  );

  const news: NewsResearchSnapshot = newsRes || {
    summary: `Synthesized live on-chain, technical, and macro benchmarks for ${evidence.asset}.`,
    headlines: [],
    sources: [],
    grounded: false,
  };

  // Layer 1: Live Crypto News, DeFiLlama Exploits & Structured Sentiment Scoring
  const structuredSentiment = await gatherStructuredNewsSentiment({
    asset: evidence.asset,
    extraHeadlines: news.headlines.map((title, idx) => ({
      title,
      url: news.sources[idx]?.url,
      source: 'Gemini Grounding',
    })),
    useLlmScoring: options.includeLlmSynthesis !== false && !options.fetchFn,
    fresh: options.fresh,
    fetchFn: options.fetchFn,
  }).catch(() => null);

  // Layer 2: Strictly Stationary Feature Extraction + <1ms Portable Walk-Forward GBDT Inference
  const cvdBiasNumeric =
    evidence.liquidityAndOrderFlow.flowBias === 'NET_ACCUMULATION'
      ? 0.6
      : evidence.liquidityAndOrderFlow.flowBias === 'NET_DISTRIBUTION'
        ? -0.6
        : 0;
  const extractedFeatures = extractLatestMarketFeatures(evidence.candles, evidence.timeframe, {
    btcCorr24: evidence.macro.correlations.btcCorrelation ?? undefined,
    btcRet6:
      typeof evidence.macro.benchmarks.BTC?.change24hPct === 'number'
        ? (evidence.macro.benchmarks.BTC.change24hPct / 100) * 0.25
        : undefined,
    cvdFlowBias: cvdBiasNumeric,
    fearAndGreedValue: evidence.macro.fearAndGreed?.value ?? null,
    newsSentimentScore: structuredSentiment?.sentimentScore ?? 0,
  });

  let mlSignal = runGbdtMarketInference({
    features: extractedFeatures.vector,
    horizon,
  });
  if (mlSignal && mlSignal.analogs.sampleCount < 5 && evidence.candles.length >= 40) {
    const liveAnalogs = findLiveCandleAnalogs(precomputeCandleSeries(evidence.candles, evidence.timeframe));
    if (liveAnalogs.sampleCount > mlSignal.analogs.sampleCount) {
      mlSignal = { ...mlSignal, analogs: liveAnalogs };
    }
  }

  // Layer 3: Blended Quant + GBDT + Structured News Scenario Forecast
  const quant = computeQuantForecast(evidence, horizon, {
    newsSentiment: structuredSentiment,
    mlSignal,
  });

  // Layer 4: Novice Capital-Protection Guard & Daily Goal Position Sizing
  const dailyTargetUsd = inferDailyTargetUsdFromQuestion(options.question, 10);
  const explicitBudgetUsd = inferUserBudgetUsdFromQuestion(options.question);
  const noviceTradePlan = evaluateNoviceTradePlan({
    asset: evidence.asset,
    spotPriceUsd: quant.spotPriceUsd,
    quant,
    newsSentiment: structuredSentiment,
    mlSignal,
    rsi14: evidence.technicalAnalysis.rsi14,
    liquidityUsd: evidence.liquidityAndOrderFlow.liquidityUsd,
    efficiencyRatio14: extractedFeatures.named.efficiency_ratio_14,
    bbPos: extractedFeatures.named.bb_pos,
    userHoldings,
    suiPriceUsd: evidence.macro.benchmarks.SUI?.priceUsd ?? (evidence.asset === 'SUI' ? quant.spotPriceUsd : null),
    explicitBudgetUsd,
    dailyTargetUsd,
  });

  // Finalize focus domains using the actual resolved assetKind & news availability
  const focusDomains = classifyResearchFocus({
    question: options.question,
    assetKind: evidence.assetKind,
    horizon,
  });
  if (news.headlines.length > 0) {
    focusDomains.add('news_catalysts');
  }
  if (autoDiscover || wantsPortfolio) {
    focusDomains.add('strategy_playbook');
  }

  const budgetedMemory = pruneResearchMemoryForBudget({
    asset: evidence.asset,
    question: options.question,
    facts: recalledMemory.facts,
    semanticMemories: recalledMemory.semanticMemories,
  });

  const smartWindow = buildSmartContextWindow({
    userInput: options.question || `Predict ${evidence.asset} ${horizon} outlook`,
    history: rawHistory,
    maxHistoryTokens: 320,
  });

  const shapedEvidence = shapeResearchEvidenceForLlm({
    evidence,
    quant,
    news,
    focusDomains,
    marketScan,
    userHoldings,
    newsSentiment: structuredSentiment,
    mlSignal,
    noviceTradePlan,
  });

  const { systemPacket, telemetry } = assembleMarketResearchContextPacket({
    shapedEvidence,
    focusDomains,
    sharedMemory,
    userMemoryPromptBlock: budgetedMemory.promptBlock,
    sessionDigest: smartWindow.sessionDigest,
    recentTurns: smartWindow.messages.map((m) => ({
      role: m.role === 'user' ? 'user' : 'assistant',
      content: typeof m.content === 'string' ? m.content : '',
    })),
    memoryFactsUsed: budgetedMemory.keptFacts.length,
    semanticMemoriesUsed: budgetedMemory.keptSemantic.length,
  });

  let synthesisProvider: string | null = null;
  let llmRes: LlmResearchSynthesis | null = null;
  if (options.includeLlmSynthesis !== false) {
    if (options.llmSynthesizeFn) {
      const custom = await options
        .llmSynthesizeFn({
          evidence,
          quant,
          news,
          systemPacket,
          contextTelemetry: telemetry,
          question: options.question,
        })
        .catch(() => null);
      if (
        custom &&
        !isFinancialAdviceRefusal(custom.executiveSummary) &&
        !hasOverconfidentCertaintyClaim(custom.executiveSummary)
      ) {
        llmRes = custom;
        synthesisProvider = `specialist-strategist:${getResearchModelId()}`;
      }
    } else {
      llmRes = await runOpenAIResearchSynthesis({
        systemPacket,
        asset: evidence.asset,
        horizon,
        question: options.question,
      });
      if (llmRes) {
        synthesisProvider = `specialist-strategist:${getResearchModelId()}`;
      } else if (!options.fetchFn) {
        llmRes = await runGeminiResearchSynthesis({
          systemPacket,
          asset: evidence.asset,
          horizon,
          question: options.question,
        });
        if (llmRes) {
          synthesisProvider = `specialist-strategist:${(process.env.GEMINI_RESEARCH_MODEL || 'gemini-2.5-flash').trim()}`;
        }
      }
    }
  }

  const deterministicFallback = buildDeterministicResearchSynthesis(
    evidence,
    quant,
    news,
    marketScan
  );
  const synthesis = llmRes || deterministicFallback;

  const scenarios = {
    bull: {
      ...quant.scenarios.bull,
      thesis: synthesis.bullThesis || quant.scenarios.bull.thesis,
    },
    base: {
      ...quant.scenarios.base,
      thesis: synthesis.baseThesis || quant.scenarios.base.thesis,
    },
    bear: {
      ...quant.scenarios.bear,
      thesis: synthesis.bearThesis || quant.scenarios.bear.thesis,
    },
  };

  let forecastChart: EChartsLineChartSpec | undefined;
  if (options.includeChart !== false) {
    forecastChart = await buildOnChainEChartsLineSpec({
      metric: 'token_forecast',
      asset: evidence.asset,
      timeframe: evidence.timeframe,
      horizon,
      forecastOverlay: {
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
      },
      fetchFn: options.fetchFn,
    }).catch(() => undefined);
  }

  // Async post-turn memory persistence for authenticated real turns (non-blocking)
  if (options.user && !options.fetchFn && !options.memoryContextOverride) {
    const persistFn = options.memoryService
      ? (p: Parameters<typeof ingestCompletedTurnMemory>[0]) =>
          options.memoryService!.ingestCompletedTurn(p)
      : ingestCompletedTurnMemory;
    void Promise.resolve(
      persistFn({
        user: options.user,
        userInput: options.question || `Predict ${evidence.asset} ${horizon} outlook`,
        assistantReply: synthesis.executiveSummary,
        steps: [
          {
            tool: 'predict_market_outlook',
            args: { asset: evidence.asset, horizon },
            result: JSON.stringify({
              asset: evidence.asset,
              horizon,
              directionalBias: quant.directionalBias,
              invalidationUsd: quant.keyLevels.invalidationUsd,
            }),
          },
        ],
      })
    ).catch(() => {});
  }

  const researchMethod = [
    ...evidence.sourcesUsed,
    ...(marketScan ? ['sui-market-opportunity-scan'] : []),
    ...(userHoldings ? ['vault-portfolio-context'] : []),
    ...(structuredSentiment ? ['structured-news-sentiment', ...structuredSentiment.sourcesUsed] : []),
    ...(mlSignal ? [`portable-gbdt-quantile-regime:${mlSignal.modelEngine}`] : []),
    'novice-capital-guard',
    'quant-ewma-scenario-engine',
    'context-engineered-packet',
    ...(news.grounded ? ['gemini-search-grounding'] : []),
    synthesisProvider || 'deterministic-quant-synthesis',
  ];

  let sharedMemoryMeta: SharedMemoryLineageSummary | undefined;
  if (sharedMemory) {
    const nextState = advanceSharedMemory(sharedMemory, {
      authorAgent: 'market-research-agent',
      summary: `${evidence.asset} ${horizon} ${quant.directionalBias} (${quant.confidenceScore}% conf)`,
      ...(userHoldings ? { walletSnapshot: userHoldings } : {}),
      ...(marketScan ? { marketScan } : {}),
      latestForecast: {
        asset: evidence.asset,
        horizon,
        spotPriceUsd: quant.spotPriceUsd,
        directionalBias: quant.directionalBias,
        confidenceScore: quant.confidenceScore,
        observedMarketSignals: quant.observedMarketSignals,
        executiveSummary: synthesis.executiveSummary,
      },
      observations: [
        ...(marketScan
          ? [
              {
                kind: 'market_scan' as const,
                summary: `Lead asset ${marketScan.leadAsset} (${marketScan.macroRegime}) across ${marketScan.candidates.length} Sui setups`,
              },
            ]
          : []),
        {
          kind: 'forecast' as const,
          summary: `${evidence.asset} at $${quant.spotPriceUsd}: ${quant.directionalBias} (${quant.confidenceScore}% conf, ${horizon})`,
        },
      ],
    });
    sharedMemoryMeta = summarizeSharedMemoryLineage(nextState);
    options.onMemoryAdvance?.(nextState);
  }

  emit(
    'forecast',
    'done',
    `${quant.directionalBias.replace(/_/g, ' ')} (${quant.confidenceScore}% conf) • ${quant.strategyPlaybook.posture.replace(/_/g, ' ')}`,
    forecastChart ? 'Interactive ECharts Forecast Cone ready' : undefined,
    sharedMemoryMeta?.versionTag
  );

  return {
    agentId: 'market-research-service-agent',
    agentName: 'iWallet Quantitative Market Research & Forecast Agent',
    asset: evidence.asset,
    assetKind: evidence.assetKind,
    venueLabel: evidence.venueLabel,
    timeframe: evidence.timeframe,
    horizon,
    asOf: evidence.asOf,
    spotPriceUsd: quant.spotPriceUsd,
    spotPriceSui: evidence.spotPriceSui,
    priceChanges: evidence.priceChanges,
    directionalBias: quant.directionalBias,
    confidenceScore: quant.confidenceScore,
    ewmaAnnualizedVolPct: quant.ewmaAnnualizedVolPct,
    horizonExpectedMovePct: quant.horizonExpectedMovePct,
    executiveSummary: synthesis.executiveSummary,
    scenarios,
    keyLevels: quant.keyLevels,
    strategyPlaybook: quant.strategyPlaybook,
    observedMarketSignals: quant.observedMarketSignals,
    ...(marketScan ? { marketScan } : {}),
    ...(userHoldings ? { userHoldings } : {}),
    technicalSummary: {
      confluenceScore: evidence.technicalAnalysis.confluenceScore,
      regime: evidence.technicalAnalysis.regime,
      signalBias: evidence.technicalAnalysis.signalBias,
      rsi14: evidence.technicalAnalysis.rsi14,
      macdState: evidence.technicalAnalysis.macd?.state ?? null,
      trendAlignment: evidence.technicalAnalysis.trendAlignment,
      bbSqueeze: Boolean(evidence.technicalAnalysis.bollingerBands?.isSqueeze),
      higherTimeframeBias: evidence.higherTimeframeTa?.signalBias ?? null,
    },
    liquidityAndOrderFlow: evidence.liquidityAndOrderFlow,
    macroContext: {
      macroRegime: evidence.macro.macroRegime,
      btcQuote: evidence.macro.benchmarks.BTC ?? null,
      suiQuote: evidence.macro.benchmarks.SUI ?? null,
      fearAndGreed: evidence.macro.fearAndGreed,
      correlations: evidence.macro.correlations,
      suiChainTvlUsd: evidence.macro.suiEcosystem.suiChainTvlUsd,
    },
    catalysts: synthesis.catalysts.length > 0 ? synthesis.catalysts : deterministicFallback.catalysts,
    risks: synthesis.risks.length > 0 ? synthesis.risks : deterministicFallback.risks,
    newsResearch: news,
    ...(structuredSentiment ? { newsSentiment: structuredSentiment } : {}),
    ...(mlSignal ? { mlSignal } : {}),
    noviceTradePlan,
    researchMethod,
    contextTelemetry: telemetry,
    ...(sharedMemoryMeta ? { sharedMemoryMeta } : {}),
    disclaimer: MARKET_RESEARCH_DISCLAIMER,
    ...(forecastChart ? { forecastChart } : {}),
  };
}

/**
 * Stateless NestJS Specialist Service Agent (`MarketResearchAgentService`).
 * Provides short-lived public forecast caching and in-flight deduplication across unpersonalized
 * REST/UI callers while strictly bypassing shared cache on personalized (`user` / `history`) runs.
 */
@Injectable()
export class MarketResearchAgentService {
  private readonly cache = new Map<string, { expiresAtMs: number; report: MarketResearchReport }>();
  private readonly inFlight = new Map<string, Promise<MarketResearchReport>>();

  constructor(@Optional() private readonly memory?: MemoryService) {}

  async predictMarketOutlook(options: RunMarketResearchOptions = {}): Promise<MarketResearchReport> {
    const autoDiscover = shouldAutoDiscoverAsset(options.asset, options.question);
    const cleanAsset = autoDiscover
      ? 'AUTO'
      : ((options.asset || '').trim() || inferAssetFromQuestion(options.question) || 'SUI').toUpperCase();
    const horizon: ForecastHorizon = options.horizon
      ? normalizeForecastHorizon(options.horizon)
      : inferHorizonFromQuestion(options.question);
    const timeframe: AnalysisTimeframe =
      options.timeframe || (horizon === '24h' ? '1h' : horizon === '30d' ? '1d' : '4h');

    const hasCustomQuestion = Boolean(options.question && options.question.trim().length > 0);
    const hasPersonalContext = Boolean(
      options.user ||
        options.includePortfolioContext ||
        options.memoryContextOverride ||
        options.sharedMemory ||
        options.onMemoryAdvance ||
        (options.history && options.history.length > 0)
    );
    const cacheable =
      !options.fresh &&
      !options.fetchFn &&
      !options.marketScanOverride &&
      !hasCustomQuestion &&
      !hasPersonalContext;
    const cacheKey = `${cleanAsset}|${horizon}|${timeframe}|${options.includeChart !== false}|${options.includeNewsResearch !== false}|${options.includeLlmSynthesis !== false}`;

    if (cacheable) {
      const hit = this.cache.get(cacheKey);
      if (hit && hit.expiresAtMs > Date.now()) {
        if (options.onProgress) {
          const emitCached = createAgentProgressReporter(
            options.onProgress,
            'market-research-agent',
            'iWallet'
          );
          emitCached('scan', 'done', `Loaded live ${hit.report.asset} market snapshot`);
          emitCached(
            'forecast',
            'done',
            `${hit.report.directionalBias.replace(/_/g, ' ')} (${hit.report.confidenceScore}% conf)`
          );
        }
        return hit.report;
      }
      if (!options.onProgress) {
        const pending = this.inFlight.get(cacheKey);
        if (pending) {
          return pending;
        }
      }
    }

    const work = runMarketResearchAgent({
      ...options,
      asset: cleanAsset,
      horizon,
      timeframe,
      memoryService: options.memoryService ?? this.memory,
    }).then((report) => {
      if (cacheable) {
        if (this.cache.size >= 64) {
          const oldestKey = this.cache.keys().next().value;
          if (oldestKey) this.cache.delete(oldestKey);
        }
        this.cache.set(cacheKey, {
          expiresAtMs: Date.now() + RESEARCH_CACHE_TTL_MS,
          report,
        });
      }
      return report;
    });

    if (cacheable) {
      this.inFlight.set(cacheKey, work);
      try {
        return await work;
      } finally {
        this.inFlight.delete(cacheKey);
      }
    }

    return work;
  }
}
