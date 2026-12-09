import { estimateTokens, type ConversationTurn } from '../agent/context-window.js';
import {
  projectSharedMemoryContextSlice,
  type ImmutableSharedMemoryState,
} from '../agent/shared-memory.js';
import type { AgentSemanticMemory, AgentUserFact } from '../memory/memory.types.js';
import type {
  GatheredMarketEvidence,
  MarketScanSummary,
  UserVaultPortfolioSummary,
} from './market-data.js';
import type { ForecastHorizon, QuantForecastOutput } from './quant-forecast.js';
import type { StructuredNewsSentiment } from './news-sentiment.service.js';
import type { GbdtPredictionOutput } from './gbdt-engine.js';
import type { NoviceTradePlan } from './novice-trade-guard.js';

export type ResearchFocusDomain =
  | 'technical_momentum'
  | 'order_flow_whales'
  | 'macro_correlation'
  | 'news_catalysts'
  | 'risk_invalidation'
  | 'scenario_targets'
  | 'strategy_playbook'
  | 'comparative';

export interface ResearchNewsSummary {
  summary: string;
  headlines: string[];
  sources: Array<{ title: string; url: string }>;
  grounded: boolean;
}

export interface ResearchContextTelemetry {
  focusDomains: ResearchFocusDomain[];
  mountedSlices: string[];
  promptOverheadChars: number;
  packetChars: number;
  estimatedTokens: number;
  memoryFactsUsed: number;
  semanticMemoriesUsed: number;
  l2TurnsUsed: number;
}

export interface PrunedResearchMemory {
  keptFacts: AgentUserFact[];
  keptSemantic: AgentSemanticMemory[];
  promptBlock: string;
}

export interface ShapedResearchEvidence {
  assetSnapshot: Record<string, unknown>;
  quantScenarios: Record<string, unknown>;
  observedSignals: string[];
  strategyPlaybook?: Record<string, unknown>;
  marketScanLeaders?: Array<Record<string, unknown>>;
  userPortfolio?: Record<string, unknown>;
  taSignals?: Record<string, unknown>;
  dexOrderFlow?: Record<string, unknown>;
  macroRegime?: Record<string, unknown>;
  newsGrounding?: string[];
  newsSentiment?: Record<string, unknown>;
  mlPatternSignal?: Record<string, unknown>;
  noviceTradePlan?: Record<string, unknown>;
  riskLevels?: Record<string, unknown>;
  mountedSlices: string[];
}

const FOCUS_PATTERNS: Record<ResearchFocusDomain, RegExp> = {
  technical_momentum:
    /\b(?:predict|forecast|outlook|trend|momentum|rsi|macd|ema|sma|bollinger|vwap|chart|breakout|pullback|overbought|oversold|technical|ta|rally|drop)\b/i,
  order_flow_whales:
    /\b(?:whale|whales|order\s*flow|cvd|buy\s*pressure|sell\s*pressure|accumulation|distribution|liquidity|slippage|dex|cetus|deepbook|turbos|bonding\s*curve|tape|swaps)\b/i,
  macro_correlation:
    /\b(?:macro|btc|bitcoin|correlat|beta|fear|greed|sentiment|tvl|defi|dominance|risk[\s-]on|risk[\s-]off|30d|month|market\s*movements?)\b/i,
  news_catalysts:
    /\b(?:news|catalyst|catalysts|research|why|event|events|upgrade|unlock|announcement|fundamental|protocol|partnership|headline|driver)\b/i,
  risk_invalidation:
    /\b(?:risk|risks|stop|invalidation|support|resistance|downside|bear|protect|limit|drawdown|predict|forecast|outlook)\b/i,
  scenario_targets:
    /\b(?:predict|forecast|target|targets|scenario|scenarios|bull|base|bear|range|price|outlook|movement|go\s+up|go\s+down|probab)\b/i,
  strategy_playbook:
    /\b(?:strategy|strategies|best\s+play|setup|setups|entry|exit|trade\s+idea|what\s+should\s+i|recommend|tailored|allocate|portfolio|look\s+at\s+the\s+market|come\s+up\s+with)\b/i,
  comparative: /\b(?:vs|versus|compare|comparison|better|against|relative)\b/i,
};

/**
 * Deterministic <0.2ms Research Focus Router.
 * Determines which situational evidence slices should be mounted into the specialist agent's
 * context window for this query instead of dumping every indicator and feed indiscriminately.
 */
export function classifyResearchFocus(params: {
  question?: string;
  assetKind: GatheredMarketEvidence['assetKind'];
  horizon: ForecastHorizon;
}): Set<ResearchFocusDomain> {
  const focus = new Set<ResearchFocusDomain>(['scenario_targets', 'risk_invalidation']);
  const text = String(params.question || '').trim();

  for (const [domain, regex] of Object.entries(FOCUS_PATTERNS) as Array<
    [ResearchFocusDomain, RegExp]
  >) {
    if (regex.test(text)) {
      focus.add(domain);
    }
  }

  // Open-ended or general forecast/strategy turns mount core quantitative + order-flow + macro + playbook context cleanly
  if (
    !text ||
    focus.size <= 2 ||
    FOCUS_PATTERNS.scenario_targets.test(text) ||
    FOCUS_PATTERNS.strategy_playbook.test(text)
  ) {
    focus.add('technical_momentum');
    focus.add('macro_correlation');
    focus.add('order_flow_whales');
    focus.add('strategy_playbook');
  }

  if (params.horizon === '30d') {
    focus.add('macro_correlation');
    focus.add('news_catalysts');
  }

  return focus;
}

const TRADING_MEMORY_KEYWORDS_RE =
  /\b(?:risk|stop|loss|slippage|horizon|bull|bear|target|strategy|rule|sui|btc|eth|sol|deep|cetus|wal|navx|sca|send|conservative|aggressive)\b/i;

/**
 * Tier 3 (L3): Domain-aware memory budgeter for MarketResearchAgentService.
 * Prioritizes SQL `trading_rule`, `goal`, `preference`, `bookmark` facts and `strategy` vector
 * memories relevant to the asset/horizon, dropping personal contacts (`contact:*`) cleanly.
 */
export function pruneResearchMemoryForBudget(params: {
  asset: string;
  question?: string;
  facts?: ReadonlyArray<AgentUserFact>;
  semanticMemories?: ReadonlyArray<AgentSemanticMemory>;
}): PrunedResearchMemory {
  const allFacts = Array.isArray(params.facts) ? [...params.facts] : [];
  const allSemantic = Array.isArray(params.semanticMemories) ? [...params.semanticMemories] : [];
  if (allFacts.length === 0 && allSemantic.length === 0) {
    return { keptFacts: [], keptSemantic: [], promptBlock: '' };
  }

  const assetLower = params.asset.toLowerCase();
  const qLower = String(params.question || '').toLowerCase();
  const maxChars = 520;

  const scoredFacts = allFacts
    .filter((f) => f.category !== 'contact')
    .map((f) => {
      const text = `${f.factKey} ${f.factValue}`.toLowerCase();
      let score = f.importance * 0.7;
      if (f.category === 'trading_rule') score += 4.5;
      else if (f.category === 'goal') score += 3.0;
      else if (f.category === 'preference' || f.category === 'bookmark') score += 2.0;
      if (text.includes(assetLower)) score += 4.0;
      if (TRADING_MEMORY_KEYWORDS_RE.test(text)) score += 1.5;
      if (qLower && qLower.split(/\s+/).some((w) => w.length >= 4 && text.includes(w))) {
        score += 1.5;
      }
      return { f, score };
    })
    .filter((item) => item.score >= 2.2)
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map((item) => item.f);

  const scoredSemantic = allSemantic
    .filter(
      (m) =>
        m.memoryType === 'strategy' ||
        m.memoryType === 'preference' ||
        m.memoryType === 'context' ||
        m.content.toLowerCase().includes(assetLower)
    )
    .slice(0, 3);

  if (scoredFacts.length === 0 && scoredSemantic.length === 0) {
    return { keptFacts: [], keptSemantic: [], promptBlock: '' };
  }

  const lines: string[] = ['<user_trading_profile>'];
  if (scoredFacts.length > 0) {
    lines.push(
      `rules: ${scoredFacts.map((f) => `${f.factKey}=${f.factValue}`).join(' | ')}`
    );
  }
  if (scoredSemantic.length > 0) {
    lines.push(
      `strategy_notes: ${scoredSemantic
        .map((m) => (m.summary || m.content).replace(/\s+/g, ' ').slice(0, 110))
        .join(' | ')}`
    );
  }
  lines.push('</user_trading_profile>');

  const joined = lines.join('\n');
  const promptBlock =
    joined.length <= maxChars
      ? joined
      : `${joined.slice(0, maxChars - 24)}…</user_trading_profile>`;

  return {
    keptFacts: scoredFacts,
    keptSemantic: scoredSemantic,
    promptBlock,
  };
}

/**
 * Observation Shaper for the Market Research Agent.
 * Strips raw candle arrays, 0x pool addresses, and unused slices so only high-signal
 * numbers enter the specialist LLM synthesis context.
 */
export function shapeResearchEvidenceForLlm(params: {
  evidence: GatheredMarketEvidence;
  quant: QuantForecastOutput;
  news: ResearchNewsSummary;
  focusDomains: ReadonlySet<ResearchFocusDomain>;
  marketScan?: MarketScanSummary | null;
  userHoldings?: UserVaultPortfolioSummary | null;
  newsSentiment?: StructuredNewsSentiment | null;
  mlSignal?: GbdtPredictionOutput | null;
  noviceTradePlan?: NoviceTradePlan | null;
}): ShapedResearchEvidence {
  const {
    evidence,
    quant,
    news,
    focusDomains,
    marketScan,
    userHoldings,
    newsSentiment,
    mlSignal,
    noviceTradePlan,
  } = params;
  const mountedSlices: string[] = ['asset_snapshot', 'quant_scenarios'];

  const assetSnapshot: Record<string, unknown> = {
    asset: evidence.asset,
    kind: evidence.assetKind,
    venue: evidence.venueLabel,
    spotUsd: quant.spotPriceUsd,
    chg24hPct: evidence.priceChanges.h24Pct,
    horizon: quant.horizon,
    tf: evidence.timeframe,
  };

  const quantScenarios: Record<string, unknown> = {
    bias: quant.directionalBias,
    confidence: quant.confidenceScore,
    ewmaVolPct: quant.ewmaAnnualizedVolPct,
    expectedMovePct: quant.horizonExpectedMovePct,
    bull: {
      p: quant.scenarios.bull.probabilityPct,
      range: [quant.scenarios.bull.targetLowUsd, quant.scenarios.bull.targetHighUsd],
      retPct: quant.scenarios.bull.expectedReturnPct,
    },
    base: {
      p: quant.scenarios.base.probabilityPct,
      range: [quant.scenarios.base.targetLowUsd, quant.scenarios.base.targetHighUsd],
      retPct: quant.scenarios.base.expectedReturnPct,
    },
    bear: {
      p: quant.scenarios.bear.probabilityPct,
      range: [quant.scenarios.bear.targetLowUsd, quant.scenarios.bear.targetHighUsd],
      retPct: quant.scenarios.bear.expectedReturnPct,
    },
  };

  let strategyPlaybook: Record<string, unknown> | undefined;
  if (focusDomains.has('strategy_playbook')) {
    mountedSlices.push('strategy_playbook');
    strategyPlaybook = {
      posture: quant.strategyPlaybook.posture,
      breakoutTriggerUsd: quant.strategyPlaybook.breakoutTriggerUsd,
      pullbackZoneUsd: quant.strategyPlaybook.pullbackZoneUsd,
      invalidationUsd: quant.strategyPlaybook.invalidationUsd,
      upsideTargetUsd: quant.strategyPlaybook.upsideTargetUsd,
      riskRewardRatio: quant.strategyPlaybook.riskRewardRatio,
    };
  }

  let marketScanLeaders: Array<Record<string, unknown>> | undefined;
  if (marketScan && marketScan.candidates.length > 0) {
    mountedSlices.push('market_scan_leaders');
    marketScanLeaders = marketScan.candidates.slice(0, 3).map((c) => ({
      symbol: c.symbol,
      pair: c.pairName,
      priceUsd: c.priceUsd,
      chg24hPct: c.change24hPct,
      buyPressurePct: c.buyPressure24hPct,
      vol24hUsd: Math.round(c.volume24hUsd),
    }));
  }

  let userPortfolio: Record<string, unknown> | undefined;
  if (userHoldings) {
    mountedSlices.push('user_portfolio');
    userPortfolio = {
      handle: userHoldings.suinsName,
      sui: userHoldings.suiBalance,
      usdc: userHoldings.usdcBalance,
      heldTokens: userHoldings.heldTokens.slice(0, 4),
    };
  }

  let taSignals: Record<string, unknown> | undefined;
  if (focusDomains.has('technical_momentum')) {
    mountedSlices.push('ta_signals');
    taSignals = {
      score: evidence.technicalAnalysis.confluenceScore,
      regime: evidence.technicalAnalysis.regime,
      rsi14: evidence.technicalAnalysis.rsi14,
      macd: evidence.technicalAnalysis.macd?.state ?? null,
      trend: evidence.technicalAnalysis.trendAlignment,
      htfBias: evidence.higherTimeframeTa?.signalBias ?? null,
      bbSqueeze: Boolean(evidence.technicalAnalysis.bollingerBands?.isSqueeze),
      bullFactors: evidence.technicalAnalysis.bullishFactors.slice(0, 2),
      riskFactors: evidence.technicalAnalysis.riskFactors.slice(0, 2),
    };
  }

  let dexOrderFlow: Record<string, unknown> | undefined;
  if (focusDomains.has('order_flow_whales')) {
    mountedSlices.push('dex_order_flow');
    dexOrderFlow = {
      flowBias: evidence.liquidityAndOrderFlow.flowBias,
      netFlowUsd: evidence.liquidityAndOrderFlow.netFlowUsd,
      buyPressure24hPct: evidence.liquidityAndOrderFlow.buyPressure24hPct,
      liquidityUsd: evidence.liquidityAndOrderFlow.liquidityUsd,
      whales: evidence.liquidityAndOrderFlow.whaleTradesCount,
    };
  }

  let macroRegime: Record<string, unknown> | undefined;
  if (focusDomains.has('macro_correlation')) {
    mountedSlices.push('macro_regime');
    macroRegime = {
      regime: evidence.macro.macroRegime,
      btc24hPct: evidence.macro.benchmarks.BTC?.change24hPct ?? null,
      sui24hPct: evidence.macro.benchmarks.SUI?.change24hPct ?? null,
      fearAndGreed: evidence.macro.fearAndGreed
        ? `${evidence.macro.fearAndGreed.value} (${evidence.macro.fearAndGreed.classification})`
        : null,
      btcCorr: evidence.macro.correlations.btcCorrelation,
      btcBeta: evidence.macro.correlations.btcBeta,
      suiTvlUsd: evidence.macro.suiEcosystem.suiChainTvlUsd,
    };
  }

  let newsGrounding: string[] | undefined;
  if (focusDomains.has('news_catalysts') && news.headlines.length > 0) {
    mountedSlices.push('news_grounding');
    newsGrounding = news.headlines.slice(0, 4).map((h) => h.slice(0, 140));
  }

  let riskLevels: Record<string, unknown> | undefined;
  if (focusDomains.has('risk_invalidation')) {
    mountedSlices.push('risk_levels');
    riskLevels = {
      support: quant.keyLevels.support.slice(0, 2),
      resistance: quant.keyLevels.resistance.slice(0, 2),
      invalidationUsd: quant.keyLevels.invalidationUsd,
      vwapUsd: quant.keyLevels.vwapUsd,
    };
  }

  let newsSentimentSlice: Record<string, unknown> | undefined;
  if (newsSentiment && (newsSentiment.headlineCount > 0 || newsSentiment.shockFlag)) {
    mountedSlices.push('news_sentiment');
    newsSentimentSlice = {
      score: newsSentiment.sentimentScore,
      label: newsSentiment.sentimentLabel,
      shockFlag: newsSentiment.shockFlag,
      ...(newsSentiment.shockReason ? { shockReason: newsSentiment.shockReason } : {}),
      eventType: newsSentiment.dominantEventType,
      credibility: newsSentiment.credibilityScore,
      topHeadlines: newsSentiment.headlines.slice(0, 3).map((h) => `[${h.source}] ${h.title.slice(0, 95)}`),
    };
  }

  let mlPatternSignal: Record<string, unknown> | undefined;
  if (mlSignal) {
    mountedSlices.push('ml_gbdt_pattern');
    mlPatternSignal = {
      regime: mlSignal.regime,
      quantilesPct: {
        p15: mlSignal.predictedPctP15,
        p50: mlSignal.predictedPctP50,
        p85: mlSignal.predictedPctP85,
      },
      analogHitRatePct: mlSignal.analogs.sampleCount >= 5 ? mlSignal.analogs.winRatePct : null,
      analogSamples: mlSignal.analogs.sampleCount,
      oosBandCoveragePct: mlSignal.backtestSummary.horizon24h.empiricalBandCoveragePct,
    };
  }

  let noviceTradePlanSlice: Record<string, unknown> | undefined;
  if (noviceTradePlan) {
    mountedSlices.push('novice_trade_guard');
    noviceTradePlanSlice = {
      verdict: noviceTradePlan.verdict,
      verdictTitle: noviceTradePlan.verdictTitle,
      verdictReason: noviceTradePlan.verdictReason,
      dailyTargetUsd: noviceTradePlan.dailyGoal.targetUsd,
      realismStatus: noviceTradePlan.dailyGoal.realismStatus,
      suggestedPositionUsd: noviceTradePlan.sizing.suggestedPositionUsd,
      entryUsd: noviceTradePlan.sizing.entryPriceUsd,
      takeProfitUsd: noviceTradePlan.sizing.takeProfitUsd,
      stopLossUsd: noviceTradePlan.sizing.stopLossUsd,
      netRr: noviceTradePlan.sizing.netRiskRewardRatio,
      expectedNetProfitUsd: noviceTradePlan.sizing.expectedNetProfitUsd,
      maxLossAtStopUsd: noviceTradePlan.sizing.maxLossAtStopUsd,
      guidance: noviceTradePlan.beginnerGuidance,
    };
  }

  return {
    assetSnapshot,
    quantScenarios,
    observedSignals: quant.observedMarketSignals,
    ...(strategyPlaybook ? { strategyPlaybook } : {}),
    ...(marketScanLeaders ? { marketScanLeaders } : {}),
    ...(userPortfolio ? { userPortfolio } : {}),
    ...(taSignals ? { taSignals } : {}),
    ...(dexOrderFlow ? { dexOrderFlow } : {}),
    ...(macroRegime ? { macroRegime } : {}),
    ...(newsGrounding ? { newsGrounding } : {}),
    ...(newsSentimentSlice ? { newsSentiment: newsSentimentSlice } : {}),
    ...(mlPatternSignal ? { mlPatternSignal } : {}),
    ...(noviceTradePlanSlice ? { noviceTradePlan: noviceTradePlanSlice } : {}),
    ...(riskLevels ? { riskLevels } : {}),
    mountedSlices,
  };
}

export interface MarketResearchContextPacketInput {
  shapedEvidence: ShapedResearchEvidence;
  focusDomains: ReadonlySet<ResearchFocusDomain>;
  sharedMemory?: ImmutableSharedMemoryState | null;
  userMemoryPromptBlock?: string;
  sessionDigest?: string | null;
  recentTurns?: ReadonlyArray<ConversationTurn>;
  memoryFactsUsed?: number;
  semanticMemoriesUsed?: number;
}

/**
 * Assembles the Context-Engineered system + situational `<context>` packet for
 * `MarketResearchAgentService`, shifting instructions into compact structured slices
 * (`task`, `observed_signals`, `shared_memory`) while keeping prompt overhead minimal.
 */
export function assembleMarketResearchContextPacket(
  input: MarketResearchContextPacketInput
): {
  systemPacket: string;
  telemetry: ResearchContextTelemetry;
} {
  const { shapedEvidence, focusDomains } = input;
  const contextLines: string[] = [
    `task: ${JSON.stringify({
      mode: 'observed_probabilistic_research',
      certainty: false,
      advisory: false,
      asset: shapedEvidence.assetSnapshot.asset,
      horizon: shapedEvidence.assetSnapshot.horizon,
    })}`,
    `asset_snapshot: ${JSON.stringify(shapedEvidence.assetSnapshot)}`,
    `observed_signals: ${JSON.stringify(shapedEvidence.observedSignals)}`,
    `quant_scenarios: ${JSON.stringify(shapedEvidence.quantScenarios)}`,
  ];

  const sharedMemorySlice = projectSharedMemoryContextSlice(input.sharedMemory);
  if (sharedMemorySlice) {
    contextLines.push(`shared_memory: ${JSON.stringify(sharedMemorySlice)}`);
  }

  if (shapedEvidence.strategyPlaybook) {
    contextLines.push(`strategy_playbook: ${JSON.stringify(shapedEvidence.strategyPlaybook)}`);
  }
  if (shapedEvidence.marketScanLeaders && shapedEvidence.marketScanLeaders.length > 0) {
    contextLines.push(`market_scan_leaders: ${JSON.stringify(shapedEvidence.marketScanLeaders)}`);
  }
  if (shapedEvidence.userPortfolio) {
    contextLines.push(`user_portfolio: ${JSON.stringify(shapedEvidence.userPortfolio)}`);
  }
  if (shapedEvidence.taSignals) {
    contextLines.push(`ta_signals: ${JSON.stringify(shapedEvidence.taSignals)}`);
  }
  if (shapedEvidence.dexOrderFlow) {
    contextLines.push(`dex_order_flow: ${JSON.stringify(shapedEvidence.dexOrderFlow)}`);
  }
  if (shapedEvidence.macroRegime) {
    contextLines.push(`macro_regime: ${JSON.stringify(shapedEvidence.macroRegime)}`);
  }
  if (shapedEvidence.newsGrounding && shapedEvidence.newsGrounding.length > 0) {
    contextLines.push(`news_grounding: ${JSON.stringify(shapedEvidence.newsGrounding)}`);
  }
  if (shapedEvidence.riskLevels) {
    contextLines.push(`risk_levels: ${JSON.stringify(shapedEvidence.riskLevels)}`);
  }
  if (input.sessionDigest) {
    contextLines.push(`research_digest: ${JSON.stringify(input.sessionDigest)}`);
  }

  const l2Turns = Array.isArray(input.recentTurns) ? input.recentTurns.slice(-4) : [];
  if (l2Turns.length > 0) {
    contextLines.push(
      `recent_research_turns: ${JSON.stringify(
        l2Turns.map((t) => ({
          role: t.role,
          text: t.content.replace(/\s+/g, ' ').slice(0, 140),
        }))
      )}`
    );
  }

  const headerLines = [
    'Role: iWallet Market Observation Synthesizer (JSON).',
    'Ground predictions in observed_signals & <context> as uncertain estimates; respect <user_trading_profile>.',
    'Schema: {executiveSummary,catalysts,risks,bullThesis,baseThesis,bearThesis}.',
  ];
  const promptOverheadChars = headerLines.join('\n').length;

  const lines = [
    ...headerLines,
    '<context>',
    ...contextLines,
    '</context>',
    ...(input.userMemoryPromptBlock ? [input.userMemoryPromptBlock.trim()] : []),
  ];

  const systemPacket = lines.join('\n');
  const mountedSlices = [...shapedEvidence.mountedSlices];
  if (sharedMemorySlice) mountedSlices.push('shared_memory');
  if (input.userMemoryPromptBlock) mountedSlices.push('user_trading_profile');
  if (l2Turns.length > 0 || input.sessionDigest) mountedSlices.push('research_continuity');

  return {
    systemPacket,
    telemetry: {
      focusDomains: [...focusDomains],
      mountedSlices,
      promptOverheadChars,
      packetChars: systemPacket.length,
      estimatedTokens: estimateTokens(systemPacket),
      memoryFactsUsed: input.memoryFactsUsed ?? 0,
      semanticMemoriesUsed: input.semanticMemoriesUsed ?? 0,
      l2TurnsUsed: l2Turns.length,
    },
  };
}
