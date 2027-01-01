import { Injectable } from '@nestjs/common';
import { listPredictionMarketsFromDb } from '../db.js';
import { gatherStructuredNewsSentiment } from '../market-research/news-sentiment.service.js';
import { computeMarketOddsSnapshot } from './prediction.service.js';
import { SUI_EXPLORER_BASE_URL } from '../utils/constants.js';
import {
  buildEChartsVisualizationSpec,
  sanitizeEChartsJsonValue,
} from '../visualization/echarts-diagram.engine.js';

export type PredictionChainVenue = 'polymarket' | 'sui' | 'stellar' | 'solana';
export type TraderGrade = 'S' | 'A' | 'B' | 'C' | 'D';
export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH';

export interface GradedOutcomeRow {
  label: string;
  probabilityPct: number;
  priceCents: number;
  noPriceCents: number;
  payoutMultiplier: number;
  noPayoutMultiplier: number;
  change24hPct: number | null;
  volumeUsd: number;
  marketId: string;
  clobTokenId?: string | null;
  noClobTokenId?: string | null;
}

export interface PredictionOddsHistoryPoint {
  ts: number;
  label: string;
  pct: number;
}

export interface PredictionOddsHistorySeries {
  name: string;
  color: string;
  latestPct: number;
  changePct: number;
  points: PredictionOddsHistoryPoint[];
}

export interface PredictionOddsHistoryResult {
  ok: true;
  interval: '1h' | '6h' | '1d' | '1w' | '1m' | 'max';
  source: 'polymarket_v2' | 'baseline';
  series: PredictionOddsHistorySeries[];
  asOf: string;
}

export interface PredictionGradingBreakdown {
  grade: TraderGrade;
  overallScore: number;
  riskLevel: RiskLevel;
  riskFlags: string[];
  factors: {
    liquidityDepth: number;
    momentumVelocity: number;
    asymmetricPayoff: number;
    timeUrgency: number;
    spreadEfficiency: number;
    clarityAndRisk: number;
  };
  kelly: {
    yesPayoutMultiplier: number;
    noPayoutMultiplier: number;
    breakevenYesPct: number;
    breakevenNoPct: number;
    suggestedHalfKellyPct: number;
    recommendedMaxStakePct: number;
  };
  aiAnalysis: {
    headlineVerdict: string;
    chancesSummary: string;
    bullCase: string;
    bearCase: string;
    executionChains: Array<'sui' | 'stellar' | 'polygon'>;
  };
}

export interface GradedPredictionMarket {
  id: string;
  slug: string;
  venue: PredictionChainVenue;
  chainLabel: string;
  question: string;
  category: string;
  tags: string[];
  imageUrl: string | null;
  url: string;
  yesProbabilityPct: number;
  noProbabilityPct: number;
  yesPriceCents: number;
  noPriceCents: number;
  change24hPct: number | null;
  volume24hUsd: number;
  totalVolumeUsd: number;
  liquidityUsd: number;
  spreadBps: number | null;
  endDate: string | null;
  timeLeftLabel: string;
  resolutionSource: string | null;
  isMultiOutcome: boolean;
  clobTokenId?: string | null;
  noClobTokenId?: string | null;
  outcomes: GradedOutcomeRow[];
  grading: PredictionGradingBreakdown;
}

export interface LiveMultiChainPerpMarket {
  id: string;
  symbol: string;
  baseAsset: string;
  chain: 'sui' | 'stellar' | 'hyperliquid';
  protocol: 'bluefin_perps' | 'aftermath_perps' | 'stellar_perps' | 'hyperliquid_perps';
  protocolLabel: string;
  markPriceUsd: number;
  oraclePriceUsd: number;
  change24hPct: number;
  fundingRate1hPct: number;
  fundingRate8hPct: number;
  annualizedFundingPct: number;
  fundingBias: 'LONGS_PAY_SHORTS' | 'SHORTS_PAY_LONGS' | 'NEUTRAL';
  openInterestUsd: number;
  volume24hUsd: number;
  maxLeverage: number;
  safeMaxLeverage: number;
  grade: TraderGrade;
  score: number;
  riskLevel: RiskLevel;
  setupSignal: string;
}

export interface MarketMarqueeItem {
  id: string;
  kind: 'headline' | 'prediction' | 'perp';
  chain: 'sui' | 'stellar' | 'polymarket' | 'global';
  badge: string;
  title: string;
  metric: string;
  deltaText?: string | null;
  deltaPositive?: boolean | null;
  grade?: TraderGrade | null;
  severity: 'info' | 'warning' | 'high';
  url?: string | null;
  clobTokenId?: string | null;
  noClobTokenId?: string | null;
  yesProbabilityPct?: number | null;
  marketId?: string | null;
  slug?: string | null;
  question?: string | null;
  category?: string | null;
  yesPriceCents?: number | null;
  noPriceCents?: number | null;
  yesPayoutMultiplier?: number | null;
  noPayoutMultiplier?: number | null;
  liquidityUsd?: number | null;
  volume24hUsd?: number | null;
  riskLevel?: RiskLevel | null;
  aiPrompt: string;
  timestamp: string;
}

const POLYMARKET_GAMMA_BASE = 'https://gamma-api.polymarket.com';
const POLYMARKET_DATA_V2_BASE = 'https://data-api.polymarket.com/v2';
const HYPERLIQUID_INFO_URL = 'https://api.hyperliquid.xyz/info';
const ODDS_LINE_PALETTE = ['#3b82f6', '#10b981', '#f59e0b', '#a855f7'];

function toNum(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function parseJsonStringArray(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((x) => String(x));
  if (typeof raw === 'string' && raw.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.map((x) => String(x)) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function formatTimeLeft(endDateIso: string | null): { label: string; hoursLeft: number | null } {
  if (!endDateIso) return { label: 'Open-ended', hoursLeft: null };
  const ts = Date.parse(endDateIso);
  if (!Number.isFinite(ts)) return { label: 'Open-ended', hoursLeft: null };
  const diffMs = ts - Date.now();
  if (diffMs <= 0) return { label: 'Ending now', hoursLeft: 0 };
  const hours = diffMs / 3_600_000;
  if (hours < 24) {
    const h = Math.floor(hours);
    const m = Math.max(1, Math.floor((hours - h) * 60));
    return { label: `${h}h ${m}m left`, hoursLeft: hours };
  }
  const days = Math.floor(hours / 24);
  if (days < 60) {
    return { label: `${days}d left`, hoursLeft: hours };
  }
  const months = Math.round(days / 30);
  return { label: `${months}mo left`, hoursLeft: hours };
}

function scoreToGrade(score: number): TraderGrade {
  if (score >= 82) return 'S';
  if (score >= 70) return 'A';
  if (score >= 56) return 'B';
  if (score >= 42) return 'C';
  return 'D';
}

export const PREFERRED_BET_CATEGORIES = [
  'Sports',
  'Stocks',
  'Tech',
  'Meme',
  'Trending',
  'Crypto',
  'Politics',
] as const;

export function inferCategory(
  tags: string[],
  question: string,
  hintedCategory?: string
): string {
  const joined = `${tags.join(' ')} ${question}`.toLowerCase();
  const qLower = question.toLowerCase();

  // 1. Meme coins & viral token bets (check before broad Crypto)
  if (
    /\b(doge|dogecoin|pepe|shib|shiba|wif|dogwifhat|bonk|lofi|memecoin|meme\s*coins?|fartcoin|pengu|floki|popcat|pump\.fun|brett|mog|best\s+performing\s+coin)\b/.test(
      joined
    )
  ) {
    return 'Meme';
  }

  // 2. Online clout / Trending / Creators / Viral pop culture
  if (
    /\b(mrbeast|mr\s*beast|youtube|youtuber|tiktok|tweets?|twitter|x\.com|elon\s+musk|marques\s+brownlee|mkbhd|kai\s+cenat|ishowspeed|drake|kendrick|taylor\s+swift|celebrity|celebrities|influencer|streamer|podcast|divorce|pregnant|shave\s+his\s+head|oscar|grammy|emmy|movie|box\s+office|netflix|spotify|gta|viral|clout|pop\s*culture|aliens|searched\s+actor|ethan\s+klein|kardashian|beyonce|bieber|album|views\s+of\s+next)\b/.test(
      joined
    )
  ) {
    return 'Trending';
  }

  // 3. Sports (high priority: NBA, NFL, Soccer, UFC, Tennis, MLB, NHL, F1, matches)
  if (
    /\b(nba|nfl|fifa|soccer|football|ufc|boxing|tennis|mlb|nhl|f1|formula\s*1|champions\s*league|premier\s*league|la\s*liga|serie\s*a|bundesliga|world\s*cup|sports|super\s*bowl|playoffs?|championship|ncaa|olympics|fight\s+next|fc\b|celtics|lakers|nuggets|thunder|heat|spurs|hornets|bucks|hawks|nets|kings|knicks|suns|warriors|timberwolves|clippers|mavericks|rockets|arsenal|liverpool|chelsea|barcelona|real\s+madrid|manchester|leeds|everton|norwich|lincoln\s+city|topuria|ankalaev|ulberg)\b/.test(
      joined
    ) ||
    (/\bvs\.?\b/.test(qLower) &&
      !/\b(trump|biden|senate|president|openai|google|anthropic|apple|microsoft|bitcoin|ethereum)\b/.test(
        qLower
      ))
  ) {
    return 'Sports';
  }

  // 4. Stocks & Equities (earnings, S&P 500, tickers, IPO, macro equities/Fed)
  // Check explicit question-level earnings/equity/index signals first so Tech GPU/CEO markets aren't pulled into Stocks by broad "Finance" tags.
  if (
    /\b(s&p\s*500|sp500|nasdaq|dow\s*jones|bear\s*market|bull\s*market|fear\s*&?\s*greed|quarterly\s+earnings|beat\s+q[1-4]|earnings|stocks?|equit(?:y|ies)|shares|ipo|market\s+cap|wall\s+street|kospi|ftse|nikkei|fed\b|fomc|interest\s+rate|inflation|cpi|gdp|recession|tariff|treasury|gold|oil|return\s+close)\b/.test(
      qLower
    ) ||
    (hintedCategory === 'Stocks' &&
      !/\b(h100|b200|b300|gpu|rental\s+price|ceo\b|openai|gpt|claude|spacex|starship|iphone)\b/.test(
        qLower
      ))
  ) {
    return 'Stocks';
  }

  // 5. Tech & AI (GPUs, AI labs, CEOs, chips, SpaceX, Apple, software)
  if (
    /\b(ai|artificial\s+intelligence|openai|gpt|chatgpt|gemini|claude|anthropic|nvidia|jensen\s+huang|h100|b200|b300|gpu|rental\s+price|semiconductor|chip|apple|iphone|tesla|spacex|starship|robotics|software|tech|technology|compute|agi|meta|microsoft|google|deepmind|xai|grok|coreweave)\b/.test(
      joined
    )
  ) {
    return 'Tech';
  }

  // 5b. Fallback Finance / Stocks tag when not matched as Tech
  if (/\b(finance|economy|equities|stocks|earnings)\b/.test(joined)) {
    return 'Stocks';
  }

  // 6. Crypto
  if (
    /\b(btc|bitcoin|satoshi|eth|ethereum|sol|solana|sui|crypto|token|defi|airdrop|etf|xrp|hyperliquid|binance|coinbase|stablecoin|usdc|xlm|stellar)\b/.test(
      joined
    )
  ) {
    return 'Crypto';
  }

  // 7. Politics
  if (
    /\b(trump|biden|election|senate|president|presidential|congress|politics|government|war|iran|ukraine|geopolitics|governor|mayor|parliament|nato|minister)\b/.test(
      joined
    )
  ) {
    return 'Politics';
  }

  if (hintedCategory) return hintedCategory;
  return 'Trending';
}

/**
 * Deterministic 6-factor quantitative bettor/trader grading engine.
 * Evaluates liquidity depth, 24h smart-money velocity, asymmetric payoff, catalyst urgency,
 * bid-ask spread efficiency, resolution clarity, and half-Kelly stake discipline.
 */
export function gradePredictionMarket(input: {
  question: string;
  yesProbPct: number;
  volume24hUsd: number;
  totalVolumeUsd: number;
  liquidityUsd: number;
  spreadBps: number | null;
  change24hPct: number | null;
  hoursLeft: number | null;
  resolutionSource: string | null;
  venue: PredictionChainVenue;
}): PredictionGradingBreakdown {
  const yesProb = Math.max(0.5, Math.min(99.5, input.yesProbPct));
  const noProb = Number((100 - yesProb).toFixed(2));
  const yesPayout = Number((100 / yesProb).toFixed(2));
  const noPayout = Number((100 / Math.max(0.5, noProb)).toFixed(2));

  // 1. Liquidity Depth (0..100)
  const liquidityDepth =
    input.liquidityUsd >= 500_000
      ? 96
      : input.liquidityUsd >= 150_000
        ? 85
        : input.liquidityUsd >= 50_000
          ? 74
          : input.liquidityUsd >= 15_000
            ? 60
            : input.liquidityUsd >= 3_000
              ? 44
              : 24;

  // 2. Smart-Money Momentum Velocity (0..100)
  const turnover = input.liquidityUsd > 0 ? input.volume24hUsd / input.liquidityUsd : 0;
  const absSwing = Math.abs(input.change24hPct ?? 0);
  const momentumVelocity = Math.min(
    98,
    Math.round(
      32 +
        Math.min(36, turnover * 22) +
        Math.min(20, absSwing * 1.4) +
        (input.volume24hUsd >= 500_000 ? 10 : input.volume24hUsd >= 100_000 ? 6 : 0)
    )
  );

  // 3. Asymmetric Payoff / Actionability (0..100): 15%-85% active contention scores highest; >97% is tail-risk/crowded
  const distanceFrom50 = Math.abs(yesProb - 50);
  const asymmetricPayoff =
    distanceFrom50 <= 22
      ? 90
      : distanceFrom50 <= 34
        ? 80
        : distanceFrom50 <= 42
          ? 65
          : 40;

  // 4. Catalyst Time Urgency (0..100): near-term catalysts (2h..30d) beat dead 2-year lockups
  let timeUrgency = 62;
  if (input.hoursLeft !== null) {
    if (input.hoursLeft <= 0) timeUrgency = 25;
    else if (input.hoursLeft <= 72) timeUrgency = 92;
    else if (input.hoursLeft <= 24 * 14) timeUrgency = 86;
    else if (input.hoursLeft <= 24 * 45) timeUrgency = 74;
    else if (input.hoursLeft <= 24 * 120) timeUrgency = 58;
    else timeUrgency = 42;
  }

  // 5. Spread Efficiency (0..100)
  const spreadBps = input.spreadBps ?? (input.liquidityUsd >= 50_000 ? 100 : 280);
  const spreadEfficiency =
    spreadBps <= 50
      ? 96
      : spreadBps <= 120
        ? 86
        : spreadBps <= 250
          ? 70
          : spreadBps <= 500
            ? 50
            : 28;

  // 6. Resolution Clarity & Risk Guard (0..100)
  const riskFlags: string[] = [];
  let clarityAndRisk = 86;
  if (input.liquidityUsd < 15_000) {
    clarityAndRisk -= 24;
    riskFlags.push('THIN_LIQUIDITY');
  }
  if (spreadBps > 350) {
    clarityAndRisk -= 18;
    riskFlags.push('WIDE_SPREAD');
  }
  if (yesProb >= 94 || yesProb <= 6) {
    clarityAndRisk -= 16;
    riskFlags.push('EXTREME_ODDS_SKEW');
  }
  if (input.hoursLeft !== null && input.hoursLeft > 24 * 180) {
    clarityAndRisk -= 10;
    riskFlags.push('LONG_CAPITAL_LOCKUP');
  }
  if (!input.resolutionSource && input.venue === 'polymarket') {
    clarityAndRisk -= 6;
  }
  clarityAndRisk = Math.max(18, Math.min(98, clarityAndRisk));

  const overallScore = Math.round(
    liquidityDepth * 0.24 +
      momentumVelocity * 0.22 +
      asymmetricPayoff * 0.16 +
      timeUrgency * 0.14 +
      spreadEfficiency * 0.12 +
      clarityAndRisk * 0.12
  );
  const grade = scoreToGrade(overallScore);

  const riskLevel: RiskLevel =
    riskFlags.includes('THIN_LIQUIDITY') ||
    riskFlags.includes('WIDE_SPREAD') ||
    clarityAndRisk < 52
      ? 'HIGH'
      : riskFlags.length > 0 || clarityAndRisk < 72
        ? 'MEDIUM'
        : 'LOW';

  // Conservative Half-Kelly framing: assume modest 3-6% edge only on well-graded liquid markets, strictly capped at 1-5% bankroll
  const impliedP = yesProb / 100;
  const assumedEdge = grade === 'S' ? 0.05 : grade === 'A' ? 0.035 : grade === 'B' ? 0.02 : 0.01;
  const bOdds = Math.max(0.05, yesPayout - 1);
  const rawKelly = Math.max(0, (bOdds * Math.min(0.98, impliedP + assumedEdge) - (1 - Math.min(0.98, impliedP + assumedEdge))) / bOdds);
  const suggestedHalfKellyPct = Number(Math.min(5, Math.max(0.5, rawKelly * 50)).toFixed(1));
  const recommendedMaxStakePct =
    riskLevel === 'HIGH' ? 1.5 : riskLevel === 'MEDIUM' ? 3.0 : 5.0;

  const favoriteSide = yesProb >= 50 ? 'YES' : 'NO';
  const favoriteProb = favoriteSide === 'YES' ? yesProb : noProb;
  const underdogSide = favoriteSide === 'YES' ? 'NO' : 'YES';
  const underdogPayout = underdogSide === 'YES' ? yesPayout : noPayout;
  const underdogProb = underdogSide === 'YES' ? yesProb : noProb;

  const swingPhrase =
    input.change24hPct !== null && Math.abs(input.change24hPct) >= 1.5
      ? ` Odds shifted ${input.change24hPct > 0 ? '+' : ''}${input.change24hPct.toFixed(1)}% in 24h.`
      : '';

  return {
    grade,
    overallScore,
    riskLevel,
    riskFlags,
    factors: {
      liquidityDepth,
      momentumVelocity,
      asymmetricPayoff,
      timeUrgency,
      spreadEfficiency,
      clarityAndRisk,
    },
    kelly: {
      yesPayoutMultiplier: yesPayout,
      noPayoutMultiplier: noPayout,
      breakevenYesPct: Number(yesProb.toFixed(1)),
      breakevenNoPct: Number(noProb.toFixed(1)),
      suggestedHalfKellyPct,
      recommendedMaxStakePct,
    },
    aiAnalysis: {
      headlineVerdict: `Grade ${grade} (${overallScore}/100) · ${riskLevel} risk · Market prices ${favoriteSide} at ${favoriteProb.toFixed(0)}% (${underdogSide} pays ${underdogPayout}x).`,
      chancesSummary: `Crowd implied odds give YES a ${yesProb.toFixed(1)}% chance (${yesPayout}x payout) vs NO at ${noProb.toFixed(1)}% (${noPayout}x payout).${swingPhrase}`,
      bullCase: `Buying ${underdogSide} at ${Math.round(underdogProb)}¢ offers ${underdogPayout}x asymmetric upside if upcoming catalysts surprise consensus; $${Math.round(input.liquidityUsd).toLocaleString('en-US')} book depth supports clean entry.`,
      bearCase:
        riskFlags.length > 0
          ? `Watch out for ${riskFlags.map((f) => f.replace(/_/g, ' ').toLowerCase()).join(', ')}; cap position at ≤${recommendedMaxStakePct}% of bankroll.`
          : `Implied probability (${favoriteProb.toFixed(1)}%) already prices strong consensus—avoid chasing wide fills and keep sizing near ${suggestedHalfKellyPct}% Half-Kelly.`,
      executionChains:
        input.venue === 'sui'
          ? ['sui', 'stellar', 'polygon']
          : ['sui', 'stellar', 'polygon'],
    },
  };
}

@Injectable()
export class PredictionIntelService {
  private polymarketCache: { fetchedAtMs: number; key: string; rows: GradedPredictionMarket[] } | null = null;
  private hyperliquidCache: { fetchedAtMs: number; rows: LiveMultiChainPerpMarket[] } | null = null;
  private marqueeCache: { fetchedAtMs: number; items: MarketMarqueeItem[] } | null = null;
  private historyCache = new Map<string, { fetchedAtMs: number; result: PredictionOddsHistoryResult }>();

  private parsePolymarketEvents(
    events: any[],
    hintedCategory?: string
  ): GradedPredictionMarket[] {
    const out: GradedPredictionMarket[] = [];
    for (const ev of events || []) {
      if (!ev || ev.closed || !ev.active) continue;
      const rawMarkets: any[] = Array.isArray(ev.markets)
        ? ev.markets.filter((m: any) => m && !m.closed && m.active !== false)
        : [];
      if (rawMarkets.length === 0) continue;

      const tags = Array.isArray(ev.tags)
        ? ev.tags.map((t: any) => String(t?.label || t?.name || '')).filter(Boolean)
        : [];
      const eventTitle = String(ev.title || rawMarkets[0]?.question || '').trim();
      if (!eventTitle) continue;

      const parsedOutcomes: GradedOutcomeRow[] = [];
      for (const m of rawMarkets) {
        const labels = parseJsonStringArray(m.outcomes);
        const prices = parseJsonStringArray(m.outcomePrices).map((p) => toNum(p, 0.5));
        const clobIds = parseJsonStringArray(m.clobTokenIds);
        const yesProb = Math.max(0.5, Math.min(99.5, Number(((prices[0] ?? 0.5) * 100).toFixed(1))));
        const noProb = Number((100 - yesProb).toFixed(1));
        const yesCents = Math.max(1, Math.min(99, Math.round(yesProb)));
        const noCents = Math.max(1, Math.min(99, Math.round(noProb)));
        const label =
          String(m.groupItemTitle || '').trim() ||
          (rawMarkets.length === 1 ? labels[0] || 'Yes' : String(m.question || labels[0] || 'Outcome').trim());
        const oneDay =
          m.oneDayPriceChange !== undefined && m.oneDayPriceChange !== null
            ? Number((toNum(m.oneDayPriceChange, 0) * 100).toFixed(1))
            : m.oneWeekPriceChange !== undefined && m.oneWeekPriceChange !== null
              ? Number((toNum(m.oneWeekPriceChange, 0) * 100).toFixed(1))
              : null;

        parsedOutcomes.push({
          label,
          probabilityPct: yesProb,
          priceCents: yesCents,
          noPriceCents: noCents,
          payoutMultiplier: Number((100 / yesProb).toFixed(2)),
          noPayoutMultiplier: Number((100 / Math.max(0.5, noProb)).toFixed(2)),
          change24hPct: oneDay,
          volumeUsd: Math.round(toNum(m.volumeNum ?? m.volume, 0)),
          marketId: String(m.id || m.conditionId || ev.id),
          clobTokenId: clobIds[0] || null,
          noClobTokenId: clobIds[1] || null,
        });
      }

      // Pick the most actively traded / highest-probability headline leg for multi-outcome events
      parsedOutcomes.sort((a, b) => b.probabilityPct - a.probabilityPct);
      const leadOutcome = parsedOutcomes[0]!;
      const leadRaw =
        rawMarkets.find((m) => String(m.id || m.conditionId) === leadOutcome.marketId) ||
        rawMarkets[0]!;

      const volume24hUsd = Math.round(
        toNum(ev.volume24hr, 0) ||
          rawMarkets.reduce((sum, m) => sum + toNum(m.volume24hr, 0), 0)
      );
      const totalVolumeUsd = Math.round(
        toNum(ev.volume, 0) ||
          rawMarkets.reduce((sum, m) => sum + toNum(m.volumeNum ?? m.volume, 0), 0)
      );
      const liquidityUsd = Math.round(
        toNum(ev.liquidity ?? ev.liquidityClob, 0) ||
          rawMarkets.reduce((sum, m) => sum + toNum(m.liquidityNum ?? m.liquidity, 0), 0)
      );
      const spreadRaw = toNum(leadRaw?.spread, NaN);
      const spreadBps = Number.isFinite(spreadRaw) && spreadRaw >= 0 ? Math.round(spreadRaw * 10_000) : null;
      const endDate = String(ev.endDate || leadRaw?.endDate || '').trim() || null;
      const { label: timeLeftLabel, hoursLeft } = formatTimeLeft(endDate);
      const category = inferCategory(tags, eventTitle, hintedCategory);
      const resolutionSource = String(ev.resolutionSource || leadRaw?.resolutionSource || '').trim() || null;

      const grading = gradePredictionMarket({
        question: eventTitle,
        yesProbPct: leadOutcome.probabilityPct,
        volume24hUsd,
        totalVolumeUsd,
        liquidityUsd,
        spreadBps,
        change24hPct: leadOutcome.change24hPct,
        hoursLeft,
        resolutionSource,
        venue: 'polymarket',
      });

      const slug = String(ev.slug || leadRaw?.slug || ev.id || '');
      out.push({
        id: String(ev.id || leadRaw?.id),
        slug,
        venue: 'polymarket',
        chainLabel: 'Polymarket',
        question: eventTitle,
        category,
        tags: tags.slice(0, 5),
        imageUrl: typeof ev.icon === 'string' && ev.icon ? ev.icon : typeof ev.image === 'string' ? ev.image : null,
        url: slug ? `https://polymarket.com/event/${encodeURIComponent(slug)}` : 'https://polymarket.com',
        yesProbabilityPct: leadOutcome.probabilityPct,
        noProbabilityPct: Number((100 - leadOutcome.probabilityPct).toFixed(1)),
        yesPriceCents: leadOutcome.priceCents,
        noPriceCents: leadOutcome.noPriceCents,
        change24hPct: leadOutcome.change24hPct,
        volume24hUsd,
        totalVolumeUsd,
        liquidityUsd,
        spreadBps,
        endDate,
        timeLeftLabel,
        resolutionSource,
        isMultiOutcome: rawMarkets.length > 1,
        clobTokenId: leadOutcome.clobTokenId || null,
        noClobTokenId: leadOutcome.noClobTokenId || null,
        outcomes: parsedOutcomes.slice(0, 5),
        grading,
      });
    }
    return out;
  }

  private async fetchTagEvents(
    tagSlug: string,
    limit: number,
    hintedCategory?: string
  ): Promise<GradedPredictionMarket[]> {
    try {
      const qs = tagSlug
        ? `active=true&closed=false&tag_slug=${encodeURIComponent(tagSlug)}&order=volume24hr&ascending=false&limit=${limit}`
        : `active=true&closed=false&order=volume24hr&ascending=false&limit=${limit}`;
      const res = await fetch(`${POLYMARKET_GAMMA_BASE}/events?${qs}`, {
        signal: AbortSignal.timeout(9_000),
      });
      if (!res.ok) return [];
      const json = await res.json();
      return Array.isArray(json) ? this.parsePolymarketEvents(json, hintedCategory) : [];
    } catch {
      return [];
    }
  }

  async fetchPolymarketLiveMarkets(opts?: {
    search?: string;
    category?: string;
    limit?: number;
  }): Promise<GradedPredictionMarket[]> {
    const cleanSearch = String(opts?.search || '').trim();
    const cleanCategory = String(opts?.category || '').trim().toLowerCase();
    const limit = Math.max(4, Math.min(60, opts?.limit ?? 30));
    const cacheKey = `${cleanSearch.toLowerCase()}:${cleanCategory}:${limit}`;

    if (
      this.polymarketCache &&
      this.polymarketCache.key === cacheKey &&
      Date.now() - this.polymarketCache.fetchedAtMs < 45_000
    ) {
      return this.polymarketCache.rows;
    }

    try {
      let rows: GradedPredictionMarket[] = [];

      if (cleanSearch) {
        const searchUrl = `${POLYMARKET_GAMMA_BASE}/public-search?q=${encodeURIComponent(cleanSearch)}`;
        const [searchRes, broadRows] = await Promise.all([
          fetch(searchUrl, { signal: AbortSignal.timeout(10_000) })
            .then((r) => (r.ok ? (r.json() as Promise<{ events?: any[] }>) : null))
            .catch(() => null),
          this.fetchTagEvents('', 14),
        ]);
        const searchEvents = Array.isArray(searchRes?.events) ? searchRes!.events : [];
        const parsedSearch = this.parsePolymarketEvents(searchEvents);
        const dedup = new Map<string, GradedPredictionMarket>();
        for (const m of [...parsedSearch, ...broadRows]) {
          if (!dedup.has(m.id)) dedup.set(m.id, m);
        }
        rows = Array.from(dedup.values());
        const q = cleanSearch.toLowerCase();
        const filtered = rows.filter(
          (r) =>
            r.question.toLowerCase().includes(q) ||
            r.category.toLowerCase().includes(q) ||
            r.tags.some((t) => t.toLowerCase().includes(q)) ||
            r.outcomes.some((o) => o.label.toLowerCase().includes(q))
        );
        if (filtered.length > 0) rows = filtered;
      } else {
        // Stream across all live categories in parallel with Sports, Stocks, Tech, Meme & Trending (clout) front-and-center
        const categoryStreams: Array<{ slug: string; limit: number; hint?: string }> =
          cleanCategory === 'sports'
            ? [
                { slug: 'sports', limit: 8, hint: 'Sports' },
                { slug: 'soccer', limit: 6, hint: 'Sports' },
                { slug: 'ufc', limit: 5, hint: 'Sports' },
              ]
            : cleanCategory === 'stocks' || cleanCategory === 'finance'
              ? [
                  { slug: 'equities', limit: 8, hint: 'Stocks' },
                  { slug: 'earnings', limit: 8, hint: 'Stocks' },
                  { slug: 'stocks', limit: 6, hint: 'Stocks' },
                ]
              : cleanCategory === 'tech' || cleanCategory === 'ai'
                ? [
                    { slug: 'tech', limit: 8, hint: 'Tech' },
                    { slug: 'ai', limit: 8, hint: 'Tech' },
                  ]
                : cleanCategory === 'meme' || cleanCategory === 'memes'
                  ? [
                      { slug: 'dogecoin', limit: 8, hint: 'Meme' },
                      { slug: 'crypto', limit: 8 },
                    ]
                  : cleanCategory === 'trending' || cleanCategory === 'culture' || cleanCategory === 'clout'
                    ? [
                        { slug: 'pop-culture', limit: 6, hint: 'Trending' },
                        { slug: 'youtube', limit: 6, hint: 'Trending' },
                        { slug: 'celebrities', limit: 6, hint: 'Trending' },
                      ]
                    : cleanCategory === 'crypto'
                      ? [{ slug: 'crypto', limit: 12, hint: 'Crypto' }]
                      : [
                          { slug: 'sports', limit: 5, hint: 'Sports' },
                          { slug: 'soccer', limit: 4, hint: 'Sports' },
                          { slug: 'ufc', limit: 3, hint: 'Sports' },
                          { slug: 'equities', limit: 4, hint: 'Stocks' },
                          { slug: 'earnings', limit: 4, hint: 'Stocks' },
                          { slug: 'tech', limit: 4, hint: 'Tech' },
                          { slug: 'dogecoin', limit: 4, hint: 'Meme' },
                          { slug: 'pop-culture', limit: 4, hint: 'Trending' },
                          { slug: 'youtube', limit: 4, hint: 'Trending' },
                          { slug: 'celebrities', limit: 3, hint: 'Trending' },
                          { slug: 'crypto', limit: 4, hint: 'Crypto' },
                          { slug: '', limit: 8 },
                        ];

        const settled = await Promise.allSettled(
          categoryStreams.map((s) => this.fetchTagEvents(s.slug, s.limit, s.hint))
        );
        const dedup = new Map<string, GradedPredictionMarket>();
        for (const r of settled) {
          if (r.status !== 'fulfilled') continue;
          for (const m of r.value) {
            if (!dedup.has(m.id)) dedup.set(m.id, m);
          }
        }
        rows = Array.from(dedup.values());
      }

      if (rows.length > 0) {
        this.polymarketCache = { fetchedAtMs: Date.now(), key: cacheKey, rows };
      }
      return rows;
    } catch {
      return this.polymarketCache?.rows || [];
    }
  }

  async fetchSuiNativeMarkets(opts?: {
    category?: string;
    search?: string;
    limit?: number;
  }): Promise<GradedPredictionMarket[]> {
    try {
      const dbRows = await listPredictionMarketsFromDb({
        category: opts?.category,
        search: opts?.search,
        includeResolved: false,
        limit: opts?.limit ?? 15,
      });
      return dbRows.map((row) => {
        const snap = computeMarketOddsSnapshot(row);
        const lead = snap.outcomes[0] || {
          label: 'YES',
          impliedProbabilityPct: 50,
          decimalOdds: 2,
          poolSui: 0,
        };
        const endDate = snap.closeTimeMs ? new Date(snap.closeTimeMs).toISOString() : null;
        const { label: timeLeftLabel, hoursLeft } = formatTimeLeft(endDate);
        // Approximate USD value using $1.80 fallback if live SUI price not passed
        const liqUsd = Math.max(100, Math.round((snap.totalRealPoolSui + 2) * 1.8));
        const volUsd = Math.round(snap.totalVolumeSui * 1.8);
        const grading = gradePredictionMarket({
          question: snap.question,
          yesProbPct: lead.impliedProbabilityPct,
          volume24hUsd: volUsd,
          totalVolumeUsd: volUsd,
          liquidityUsd: liqUsd,
          spreadBps: snap.feeBps || 100,
          change24hPct: null,
          hoursLeft,
          resolutionSource: 'Sui Move 2024 On-Chain Oracle',
          venue: 'sui',
        });
        return {
          id: snap.marketId,
          slug: snap.marketId,
          venue: 'sui' as const,
          chainLabel: 'Sui Move Native',
          question: snap.question,
          category: snap.category || 'Crypto',
          tags: ['Sui', snap.category || 'Crypto'],
          imageUrl: null,
          url: `${SUI_EXPLORER_BASE_URL}/object/${encodeURIComponent(snap.marketId)}`,
          yesProbabilityPct: lead.impliedProbabilityPct,
          noProbabilityPct: Number((100 - lead.impliedProbabilityPct).toFixed(1)),
          yesPriceCents: Math.max(1, Math.min(99, Math.round(lead.impliedProbabilityPct))),
          noPriceCents: Math.max(1, Math.min(99, Math.round(100 - lead.impliedProbabilityPct))),
          change24hPct: null,
          volume24hUsd: volUsd,
          totalVolumeUsd: volUsd,
          liquidityUsd: liqUsd,
          spreadBps: snap.feeBps || 100,
          endDate,
          timeLeftLabel,
          resolutionSource: 'Sui Move 2024 On-Chain Oracle',
          isMultiOutcome: snap.outcomes.length > 2,
          outcomes: snap.outcomes.map((o) => ({
            label: o.label,
            probabilityPct: o.impliedProbabilityPct,
            priceCents: Math.max(1, Math.min(99, Math.round(o.impliedProbabilityPct))),
            noPriceCents: Math.max(1, Math.min(99, Math.round(100 - o.impliedProbabilityPct))),
            payoutMultiplier: o.decimalOdds,
            noPayoutMultiplier: Number((100 / Math.max(1, 100 - o.impliedProbabilityPct)).toFixed(2)),
            change24hPct: null,
            volumeUsd: Math.round(o.poolSui * 1.8),
            marketId: snap.marketId,
          })),
          grading,
        };
      });
    } catch {
      return [];
    }
  }

  /**
   * Unified intelligent multi-chain prediction market scanner across Polymarket (Polygon) + Sui Move native markets.
   * Filters millions of on-chain markets down to the cleanest, quantitatively graded opportunities.
   */
  async listGradedPredictionMarkets(opts?: {
    search?: string;
    category?: string;
    venue?: 'all' | PredictionChainVenue;
    sortBy?: 'grade' | 'volume24h' | 'volume' | 'liquidity' | 'ending_soon' | 'momentum';
    limit?: number;
  }): Promise<{
    ok: true;
    totalScanned: number;
    sortBy: string;
    category: string;
    venue: string;
    search: string;
    markets: GradedPredictionMarket[];
    topCategories: string[];
    asOf: string;
  }> {
    const venue = opts?.venue || 'all';
    const sortBy = opts?.sortBy || 'grade';
    const limit = Math.max(1, Math.min(40, opts?.limit ?? 16));
    const categoryFilter = String(opts?.category || '').trim().toLowerCase();
    const search = String(opts?.search || '').trim();

    const [polyRows, suiRows] = await Promise.all([
      venue === 'sui'
        ? Promise.resolve([])
        : this.fetchPolymarketLiveMarkets({
            search,
            category: categoryFilter && categoryFilter !== 'all' ? categoryFilter : undefined,
            limit: Math.max(24, limit + 8),
          }),
      venue === 'polymarket'
        ? Promise.resolve([])
        : this.fetchSuiNativeMarkets({ category: opts?.category, search, limit: 12 }),
    ]);

    let combined = [...suiRows, ...polyRows];
    const totalScanned = combined.length;

    const categoryCounts = new Map<string, number>();
    for (const m of combined) {
      categoryCounts.set(m.category, (categoryCounts.get(m.category) ?? 0) + 1);
    }
    const preferredOrder = new Map<string, number>(
      PREFERRED_BET_CATEGORIES.map((c, idx) => [c, idx])
    );
    const topCategories = Array.from(categoryCounts.keys())
      .sort((a, b) => {
        const pa = preferredOrder.get(a) ?? 99;
        const pb = preferredOrder.get(b) ?? 99;
        if (pa !== pb) return pa - pb;
        return (categoryCounts.get(b) ?? 0) - (categoryCounts.get(a) ?? 0);
      })
      .slice(0, 7);

    if (categoryFilter && categoryFilter !== 'all') {
      const catFiltered = combined.filter(
        (m) =>
          m.category.toLowerCase() === categoryFilter ||
          (categoryFilter === 'clout' && m.category === 'Trending') ||
          (categoryFilter === 'culture' && m.category === 'Trending') ||
          (categoryFilter === 'finance' && m.category === 'Stocks') ||
          m.tags.some((t) => t.toLowerCase().includes(categoryFilter))
      );
      if (catFiltered.length > 0) combined = catFiltered;
    }

    combined.sort((a, b) => {
      if (sortBy === 'volume24h') return b.volume24hUsd - a.volume24hUsd;
      if (sortBy === 'volume') return b.totalVolumeUsd - a.totalVolumeUsd;
      if (sortBy === 'liquidity') return b.liquidityUsd - a.liquidityUsd;
      if (sortBy === 'momentum') {
        return b.grading.factors.momentumVelocity - a.grading.factors.momentumVelocity;
      }
      if (sortBy === 'ending_soon') {
        const at = a.endDate ? Date.parse(a.endDate) : Number.MAX_SAFE_INTEGER;
        const bt = b.endDate ? Date.parse(b.endDate) : Number.MAX_SAFE_INTEGER;
        return at - bt;
      }
      // Default: smart composite Trader Grade + 24h volume tiebreaker
      if (b.grading.overallScore !== a.grading.overallScore) {
        return b.grading.overallScore - a.grading.overallScore;
      }
      return b.volume24hUsd - a.volume24hUsd;
    });

    // When showing "All" without a keyword search, round-robin balance across preferred categories
    // (Sports, Stocks, Tech, Meme, Trending, Crypto) so every preferred category is represented!
    let finalMarkets = combined.slice(0, limit);
    if ((!categoryFilter || categoryFilter === 'all') && !search && combined.length > limit) {
      const buckets = new Map<string, GradedPredictionMarket[]>();
      for (const m of combined) {
        const arr = buckets.get(m.category) || [];
        arr.push(m);
        buckets.set(m.category, arr);
      }
      const order = [
        ...PREFERRED_BET_CATEGORIES.filter((c) => (buckets.get(c)?.length ?? 0) > 0),
        ...Array.from(buckets.keys()).filter(
          (c) => !(PREFERRED_BET_CATEGORIES as readonly string[]).includes(c)
        ),
      ];
      const balanced: GradedPredictionMarket[] = [];
      const seen = new Set<string>();
      let round = 0;
      while (balanced.length < limit) {
        let added = false;
        for (const cat of order) {
          const item = buckets.get(cat)?.[round];
          if (item && !seen.has(item.id)) {
            seen.add(item.id);
            balanced.push(item);
            added = true;
            if (balanced.length >= limit) break;
          }
        }
        if (!added) break;
        round += 1;
      }
      finalMarkets = balanced;
    }

    return {
      ok: true,
      totalScanned,
      sortBy,
      category: opts?.category || 'all',
      venue,
      search,
      markets: finalMarkets,
      topCategories,
      asOf: new Date().toISOString(),
    };
  }

  /**
   * Fetches real Polymarket Data API v2 probability price history (`/v2/prices-history?token_id=...`)
   * for up to 3 outcomes (or YES + complementary NO for binary markets) with clean downsampling.
   */
  async getPredictionOddsHistory(params: {
    tokenIds?: string[];
    labels?: string[];
    interval?: '1h' | '6h' | '1d' | '1w' | '1m' | 'max';
    fallbackYesPct?: number;
    fallbackChange24hPct?: number | null;
    includeNoComplement?: boolean;
  }): Promise<PredictionOddsHistoryResult> {
    const interval = params.interval || '1d';
    const cleanTokenIds = (params.tokenIds || [])
      .map((t) => String(t || '').trim())
      .filter(Boolean)
      .slice(0, 3);
    const cleanLabels = (params.labels || []).map((l) => String(l || '').trim());
    const cacheKey = `${cleanTokenIds.join(',')}|${cleanLabels.join(',')}|${interval}|${params.includeNoComplement ? 1 : 0}`;
    const cached = this.historyCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAtMs < 35_000) {
      return cached.result;
    }

    const formatTickLabel = (tsSec: number): string => {
      const d = new Date(tsSec * 1000);
      if (interval === '1h' || interval === '6h' || interval === '1d') {
        return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(':00 ', '');
      }
      return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    };

    const downsample = (
      raw: Array<{ timestamp: number; price: number }>,
      maxPoints = 56
    ): PredictionOddsHistoryPoint[] => {
      if (raw.length === 0) return [];
      const stride = Math.max(1, Math.floor(raw.length / maxPoints));
      const picked: PredictionOddsHistoryPoint[] = [];
      for (let i = 0; i < raw.length; i += stride) {
        const pt = raw[i]!;
        const pct = Math.max(0.1, Math.min(99.9, Number((toNum(pt.price, 0.5) * 100).toFixed(1))));
        picked.push({ ts: pt.timestamp, label: formatTickLabel(pt.timestamp), pct });
      }
      const last = raw[raw.length - 1]!;
      if (picked.length === 0 || picked[picked.length - 1]!.ts !== last.timestamp) {
        picked.push({
          ts: last.timestamp,
          label: formatTickLabel(last.timestamp),
          pct: Math.max(0.1, Math.min(99.9, Number((toNum(last.price, 0.5) * 100).toFixed(1)))),
        });
      }
      return picked;
    };

    const series: PredictionOddsHistorySeries[] = [];

    if (cleanTokenIds.length > 0) {
      const fetched = await Promise.all(
        cleanTokenIds.map(async (tokenId, idx) => {
          try {
            const url = `${POLYMARKET_DATA_V2_BASE}/prices-history?token_id=${encodeURIComponent(
              tokenId
            )}&interval=${encodeURIComponent(interval)}`;
            const res = await fetch(url, { signal: AbortSignal.timeout(5_500) });
            if (!res.ok) return null;
            const json = (await res.json()) as {
              data?: Array<{ timestamp: number; price: number }>;
            };
            const pts = downsample(Array.isArray(json?.data) ? json.data : []);
            if (pts.length < 2) return null;
            const first = pts[0]!.pct;
            const latest = pts[pts.length - 1]!.pct;
            return {
              name: cleanLabels[idx] || (idx === 0 ? 'YES' : `Option ${idx + 1}`),
              color: ODDS_LINE_PALETTE[idx % ODDS_LINE_PALETTE.length]!,
              latestPct: latest,
              changePct: Number((latest - first).toFixed(1)),
              points: pts,
            } satisfies PredictionOddsHistorySeries;
          } catch {
            return null;
          }
        })
      );

      for (const s of fetched) {
        if (s) series.push(s);
      }

      // For binary markets with 1 YES series, optionally mirror the complementary NO line (like Polymarket UI)
      if (series.length === 1 && params.includeNoComplement !== false) {
        const yesS = series[0]!;
        const noPts = yesS.points.map((p) => ({
          ts: p.ts,
          label: p.label,
          pct: Number(Math.max(0.1, Math.min(99.9, 100 - p.pct)).toFixed(1)),
        }));
        series.push({
          name: cleanLabels[1] || 'NO',
          color: '#64748b',
          latestPct: noPts[noPts.length - 1]!.pct,
          changePct: Number((-yesS.changePct).toFixed(1)),
          points: noPts,
        });
      }
    }

    // Graceful baseline fallback when a Sui native market or brand-new pool has no Polymarket v2 ticks yet
    if (series.length === 0) {
      const nowSec = Math.floor(Date.now() / 1000);
      const spanSec =
        interval === '1h'
          ? 3600
          : interval === '6h'
            ? 21_600
            : interval === '1w'
              ? 604_800
              : interval === '1m'
                ? 2_592_000
                : 86_400;
      const latestYes = Math.max(1, Math.min(99, Number((params.fallbackYesPct ?? 50).toFixed(1))));
      const delta = Number((params.fallbackChange24hPct ?? 0).toFixed(1));
      const startYes = Math.max(1, Math.min(99, Number((latestYes - delta).toFixed(1))));
      const steps = 12;
      const yesPts: PredictionOddsHistoryPoint[] = [];
      const noPts: PredictionOddsHistoryPoint[] = [];
      for (let i = 0; i <= steps; i += 1) {
        const frac = i / steps;
        const ts = Math.round(nowSec - spanSec * (1 - frac));
        const pct = Number((startYes + (latestYes - startYes) * frac).toFixed(1));
        const lbl = formatTickLabel(ts);
        yesPts.push({ ts, label: lbl, pct });
        noPts.push({ ts, label: lbl, pct: Number((100 - pct).toFixed(1)) });
      }
      series.push(
        {
          name: cleanLabels[0] || 'YES',
          color: '#3b82f6',
          latestPct: latestYes,
          changePct: Number((latestYes - startYes).toFixed(1)),
          points: yesPts,
        },
        {
          name: cleanLabels[1] || 'NO',
          color: '#64748b',
          latestPct: Number((100 - latestYes).toFixed(1)),
          changePct: Number((-(latestYes - startYes)).toFixed(1)),
          points: noPts,
        }
      );
      const fallbackRes: PredictionOddsHistoryResult = {
        ok: true,
        interval,
        source: 'baseline',
        series,
        asOf: new Date().toISOString(),
      };
      return fallbackRes;
    }

    const result: PredictionOddsHistoryResult = {
      ok: true,
      interval,
      source: 'polymarket_v2',
      series,
      asOf: new Date().toISOString(),
    };
    this.historyCache.set(cacheKey, { fetchedAtMs: Date.now(), result });
    if (this.historyCache.size > 60) {
      const oldestKey = this.historyCache.keys().next().value;
      if (oldestKey) this.historyCache.delete(oldestKey);
    }
    return result;
  }

  /**
   * Builds a context-driven Apache ECharts 6 visualization spec for prediction market analysis:
   * - Multi-outcome bracket (3+ outcomes) -> Primary: horizontal ranked bar of outcomes,
   *   with alternate tabs for Live Odds History (line) and 6-Factor Risk Profile (radar).
   * - Binary market WITH live Polymarket Data API v2 ticks -> Primary: live probability trajectory (line),
   *   with alternate tabs for 6-Factor Risk Profile (radar) and YES vs NO Implied Odds (bar).
   * - Binary market WITHOUT live multi-point history -> Primary: 6-Factor Risk Profile (radar),
   *   with alternate tabs for YES vs NO Implied Odds (bar) and 24h Trend (line).
   */
  buildPredictionOddsVisualizationSpec(
    market: GradedPredictionMarket,
    history: PredictionOddsHistoryResult
  ): Record<string, any> {
    const primaryHistory = history.series[0];
    const hasLiveHistory =
      history.source === 'polymarket_v2' &&
      Boolean(primaryHistory && primaryHistory.points.length >= 3);
    const categories = primaryHistory ? primaryHistory.points.map((p) => p.label) : [];
    const echartsSeries = history.series.map((s, idx) => ({
      name: `${s.name} (${s.latestPct}%)`,
      type: 'line',
      smooth: 0.25,
      showSymbol: false,
      lineStyle: { width: idx === 0 ? 2.4 : 1.9, color: s.color },
      itemStyle: { color: s.color },
      areaStyle:
        idx === 0
          ? {
              color: {
                type: 'linear',
                x: 0,
                y: 0,
                x2: 0,
                y2: 1,
                colorStops: [
                  { offset: 0, color: 'rgba(36, 138, 61, 0.16)' },
                  { offset: 1, color: 'rgba(36, 138, 61, 0.0)' },
                ],
              },
            }
          : undefined,
      data: s.points.map((p) => p.pct),
      endLabel: {
        show: true,
        formatter: `{a|${s.name}} {b|${s.latestPct}%}`,
        rich: {
          a: { fontSize: 10, color: '#86868b', fontWeight: 600 },
          b: { fontSize: 12, color: s.color, fontWeight: 700 },
        },
      },
    }));

    const lineOption: Record<string, any> = {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'line' },
      },
      legend: {
        top: 4,
        left: 8,
        textStyle: { fontSize: 11 },
      },
      grid: { left: 16, right: 92, top: 36, bottom: 28, containLabel: true },
      xAxis: {
        type: 'category',
        boundaryGap: false,
        data: categories,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { fontSize: 10 },
      },
      yAxis: {
        type: 'value',
        position: 'right',
        min: 0,
        max: 100,
        interval: 25,
        axisLabel: { formatter: '{value}%', fontSize: 10 },
        splitLine: { lineStyle: { type: 'dashed', opacity: 0.25 } },
      },
      series: echartsSeries,
    };

    // Context-matched 6-Factor Quantitative Risk & Edge Radar
    const factors = market.grading.factors;
    const radarSpec = buildEChartsVisualizationSpec({
      chartType: 'radar',
      title: market.question,
      subtitle: `6-Factor Quantitative Score · Grade ${market.grading.grade} (${market.grading.overallScore}/100)`,
      source: 'iWallet Quantitative Grading Engine',
      radarIndicators: [
        { name: 'Liquidity', max: 100 },
        { name: 'Momentum', max: 100 },
        { name: 'Asymmetry', max: 100 },
        { name: 'Timing', max: 100 },
        { name: 'Spread', max: 100 },
        { name: 'Clarity', max: 100 },
      ],
      radarSeries: [
        {
          name: `Grade ${market.grading.grade} (${market.grading.overallScore}/100)`,
          values: [
            factors.liquidityDepth,
            factors.momentumVelocity,
            factors.asymmetricPayoff,
            factors.timeUrgency,
            factors.spreadEfficiency,
            factors.clarityAndRisk,
          ],
          color: market.grading.riskLevel === 'LOW' ? '#248a3d' : '#0071e3',
        },
      ],
    });

    // Context-matched Outcome Odds Horizontal Bar (ranked multi-outcome contenders OR binary YES vs NO)
    const isMulti = market.isMultiOutcome && market.outcomes.length >= 3;
    const outcomeBarItems = isMulti
      ? [...market.outcomes]
          .sort((a, b) => b.probabilityPct - a.probabilityPct)
          .slice(0, 8)
          .map((o, idx) => ({
            name: o.label.slice(0, 26),
            value: o.probabilityPct,
            color: idx === 0 ? '#248a3d' : idx === 1 ? '#0071e3' : '#6366f1',
          }))
      : [
          {
            name: `YES (${market.grading.kelly.yesPayoutMultiplier}x)`,
            value: market.yesProbabilityPct,
            color: '#248a3d',
          },
          {
            name: `NO (${market.grading.kelly.noPayoutMultiplier}x)`,
            value: market.noProbabilityPct,
            color: '#d70015',
          },
        ];

    const outcomeBarSpec = buildEChartsVisualizationSpec({
      chartType: 'bar',
      variant: 'horizontal',
      title: market.question,
      subtitle: isMulti ? 'Ranked Contender Probabilities (%)' : 'Implied YES vs NO Probability (%)',
      unit: '%',
      xAxisLabel: 'Implied Probability (%)',
      source: 'Polymarket Live Odds',
      items: outcomeBarItems,
    });

    const summaryStats = [
      { label: 'YES Odds', value: `${market.yesProbabilityPct}%`, tone: 'positive' },
      { label: 'NO Odds', value: `${market.noProbabilityPct}%`, tone: 'neutral' },
      {
        label: 'Grade',
        value: `${market.grading.grade} (${market.grading.overallScore}/100)`,
        tone: market.grading.riskLevel === 'LOW' ? 'positive' : 'accent',
      },
      {
        label: '24h Vol',
        value:
          market.volume24hUsd >= 1_000_000
            ? `$${(market.volume24hUsd / 1_000_000).toFixed(1)}M`
            : `$${Math.round(market.volume24hUsd / 1000)}K`,
        tone: 'accent',
      },
    ];

    const lineView = {
      id: 'pred:odds-history',
      label: hasLiveHistory ? 'Odds History' : '24h Trend',
      chartType: 'line' as const,
      variant: 'smoothed' as const,
      option: sanitizeEChartsJsonValue(lineOption) as Record<string, any>,
    };
    const radarView = {
      id: 'pred:risk-radar',
      label: '6-Factor Risk',
      chartType: 'radar' as const,
      variant: 'default' as const,
      option: sanitizeEChartsJsonValue(radarSpec.echartsOption) as Record<string, any>,
    };
    const outcomeBarView = {
      id: 'pred:outcome-odds',
      label: isMulti ? 'Outcome Odds' : 'Implied Odds',
      chartType: 'bar' as const,
      variant: 'horizontal' as const,
      option: sanitizeEChartsJsonValue(outcomeBarSpec.echartsOption) as Record<string, any>,
    };

    // Deterministic primary selection based strictly on the analytical context of THIS market:
    const orderedViews = isMulti
      ? [outcomeBarView, lineView, radarView]
      : hasLiveHistory
        ? [lineView, radarView, outcomeBarView]
        : [radarView, outcomeBarView, lineView];

    const primaryView = orderedViews[0]!;
    const contextSubtitle = isMulti
      ? `${market.chainLabel} · ${market.outcomes.length} outcomes ranked by implied odds · Grade ${market.grading.grade}`
      : hasLiveHistory
        ? `${market.chainLabel} · ${history.interval.toUpperCase()} live probability trajectory · Grade ${market.grading.grade} (${market.grading.riskLevel} Risk)`
        : `${market.chainLabel} · 6-factor quantitative risk profile · Grade ${market.grading.grade} (${market.grading.riskLevel} Risk)`;

    return {
      kind: 'echarts_visualization',
      chartId: `pred-odds-${market.id}-${Date.now().toString(36)}`,
      chartType: primaryView.chartType,
      variant: primaryView.variant,
      title: market.question,
      subtitle: contextSubtitle,
      unit: '%',
      source:
        history.source === 'polymarket_v2'
          ? 'Polymarket Live Odds'
          : 'Polymarket · iWallet Grading',
      heightHint: 295,
      summaryStats,
      echartsOption: primaryView.option,
      alternateViews: orderedViews,
      generatedAt: new Date().toISOString(),
    };
  }

  async analyzePredictionMarket(marketRef: string): Promise<{
    ok: true;
    market: GradedPredictionMarket;
    oddsHistory: PredictionOddsHistoryResult;
    oddsChart: Record<string, any>;
    relatedNewsHeadlines: Array<{ title: string; source: string; url: string; impact: string }>;
  } | null> {
    const clean = String(marketRef || '').trim();
    if (!clean) return null;
    const list = await this.listGradedPredictionMarkets({ search: clean, limit: 12 });
    const exact =
      list.markets.find(
        (m) =>
          m.id.toLowerCase() === clean.toLowerCase() ||
          m.slug.toLowerCase() === clean.toLowerCase()
      ) || list.markets[0];
    if (!exact) return null;

    const newsAsset =
      /\b(btc|bitcoin)\b/i.test(exact.question)
        ? 'BTC'
        : /\b(eth|ethereum)\b/i.test(exact.question)
          ? 'ETH'
          : /\b(xlm|stellar|lumens?)\b/i.test(exact.question)
            ? 'XLM'
            : 'SUI';

    const tokenIds = exact.isMultiOutcome
      ? exact.outcomes
          .slice(0, 3)
          .map((o) => o.clobTokenId || '')
          .filter(Boolean)
      : [exact.clobTokenId || ''].filter(Boolean);
    const labels = exact.isMultiOutcome
      ? exact.outcomes.slice(0, 3).map((o) => o.label)
      : ['YES', 'NO'];

    const [newsSnap, oddsHistory] = await Promise.all([
      gatherStructuredNewsSentiment({
        asset: newsAsset,
        useLlmScoring: false,
      }).catch(() => null),
      this.getPredictionOddsHistory({
        tokenIds,
        labels,
        interval: '1d',
        fallbackYesPct: exact.yesProbabilityPct,
        fallbackChange24hPct: exact.change24hPct,
        includeNoComplement: !exact.isMultiOutcome,
      }),
    ]);

    const oddsChart = this.buildPredictionOddsVisualizationSpec(exact, oddsHistory);

    return {
      ok: true,
      market: exact,
      oddsHistory,
      oddsChart,
      relatedNewsHeadlines: (newsSnap?.headlines || []).slice(0, 3).map((h) => ({
        title: h.title,
        source: h.source,
        url: h.url,
        impact: h.impact,
      })),
    };
  }

  /**
   * Fetches live perpetual futures mark prices, 24h changes, open interest, volume, and funding rates
   * focused on iWallet's core Sui (Bluefin / Aftermath) & Stellar (Stellar USDC / XLM) ecosystems.
   */
  async getLiveMultiChainPerps(opts?: {
    symbol?: string;
    chain?: 'all' | 'sui' | 'stellar' | 'hyperliquid';
    limit?: number;
  }): Promise<LiveMultiChainPerpMarket[]> {
    let baseMarkets: LiveMultiChainPerpMarket[] = [];

    if (this.hyperliquidCache && Date.now() - this.hyperliquidCache.fetchedAtMs < 35_000) {
      baseMarkets = this.hyperliquidCache.rows;
    } else {
      try {
        const hlRes = await fetch(HYPERLIQUID_INFO_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
          signal: AbortSignal.timeout(5_500),
        }).catch(() => null);

        const built: LiveMultiChainPerpMarket[] = [];
        let hasLiveXlm = false;

        if (hlRes?.ok) {
          const [meta, ctxs] = (await hlRes.json()) as [
            { universe: Array<{ name: string; maxLeverage: number; isDelisted?: boolean }> },
            Array<{
              funding: string;
              openInterest: string;
              prevDayPx: string;
              dayNtlVlm: string;
              oraclePx: string;
              markPx: string;
            }>,
          ];
          const wanted = new Set(['SUI', 'XLM', 'BTC', 'ETH', 'XRP', 'DOGE', 'AVAX', 'LINK', 'HYPE']);

          for (let i = 0; i < (meta?.universe || []).length; i += 1) {
            const u = meta.universe[i];
            const c = ctxs?.[i];
            if (!u || !c || u.isDelisted || !wanted.has(u.name)) continue;

            const markPx = toNum(c.markPx || c.oraclePx, 0);
            if (markPx <= 0) continue;
            const oraclePx = toNum(c.oraclePx, markPx);
            const prevPx = toNum(c.prevDayPx, markPx);
            const change24hPct = prevPx > 0 ? Number((((markPx - prevPx) / prevPx) * 100).toFixed(2)) : 0;
            const funding1hPct = Number((toNum(c.funding, 0) * 100).toFixed(5));
            const funding8hPct = Number((funding1hPct * 8).toFixed(4));
            const annualizedFundingPct = Number((funding1hPct * 24 * 365).toFixed(2));
            const oiUsd = Math.round(toNum(c.openInterest, 0) * markPx);
            const vol24hUsd = Math.round(toNum(c.dayNtlVlm, 0));
            const maxLev = Math.max(5, Math.min(50, toNum(u.maxLeverage, 10)));
            const safeMaxLev = Math.min(5, maxLev);

            const fundingBias: LiveMultiChainPerpMarket['fundingBias'] =
              funding8hPct > 0.005
                ? 'LONGS_PAY_SHORTS'
                : funding8hPct < -0.005
                  ? 'SHORTS_PAY_LONGS'
                  : 'NEUTRAL';

            const absChg = Math.abs(change24hPct);
            const riskLevel: RiskLevel =
              absChg >= 8 || Math.abs(annualizedFundingPct) >= 45
                ? 'HIGH'
                : absChg >= 4
                  ? 'MEDIUM'
                  : 'LOW';

            const liqScore = vol24hUsd >= 100_000_000 ? 95 : vol24hUsd >= 15_000_000 ? 84 : 70;
            const carryScore = Math.abs(annualizedFundingPct) <= 18 ? 86 : 64;
            const trendScore = absChg >= 1.5 && absChg <= 9 ? 84 : 68;
            const score = Math.round(liqScore * 0.45 + carryScore * 0.3 + trendScore * 0.25);
            const grade = scoreToGrade(score);

            const setupSignal =
              fundingBias === 'SHORTS_PAY_LONGS' && change24hPct < -2
                ? `Crowded shorts paying longs (${annualizedFundingPct.toFixed(1)}% APR) · rebound squeeze watch`
                : fundingBias === 'LONGS_PAY_SHORTS' && change24hPct > 3
                  ? `Momentum uptrend (+${change24hPct.toFixed(1)}%) · longs pay ${funding8hPct.toFixed(4)}%/8h`
                  : `Balanced funding (${funding8hPct.toFixed(4)}%/8h) · clean ${safeMaxLev}x guarded execution`;

            if (u.name === 'XLM') hasLiveXlm = true;

            // Map native Sui & Stellar venues cleanly (both Sui & Stellar USDC collateral rails)
            const venues: Array<{
              chain: 'sui' | 'stellar';
              protocol: LiveMultiChainPerpMarket['protocol'];
              protocolLabel: string;
            }> =
              u.name === 'SUI'
                ? [
                    { chain: 'sui', protocol: 'bluefin_perps', protocolLabel: 'Bluefin Perps · Sui' },
                    { chain: 'sui', protocol: 'aftermath_perps', protocolLabel: 'Aftermath Perps · Sui' },
                  ]
                : u.name === 'XLM'
                  ? [
                      { chain: 'stellar', protocol: 'stellar_perps', protocolLabel: 'Stellar Perps · USDC' },
                    ]
                  : u.name === 'BTC' || u.name === 'ETH'
                    ? [
                        { chain: 'sui', protocol: 'bluefin_perps', protocolLabel: 'Bluefin Perps · Sui' },
                        { chain: 'stellar', protocol: 'stellar_perps', protocolLabel: 'Stellar Perps · USDC' },
                      ]
                    : [
                        { chain: 'sui', protocol: 'bluefin_perps', protocolLabel: 'Bluefin Perps · Sui' },
                      ];

            for (const v of venues) {
              built.push({
                id: `${v.protocol}:${u.name}-PERP`,
                symbol: `${u.name}-PERP`,
                baseAsset: u.name,
                chain: v.chain,
                protocol: v.protocol,
                protocolLabel: v.protocolLabel,
                markPriceUsd: Number(markPx.toPrecision(6)),
                oraclePriceUsd: Number(oraclePx.toPrecision(6)),
                change24hPct,
                fundingRate1hPct: funding1hPct,
                fundingRate8hPct: funding8hPct,
                annualizedFundingPct,
                fundingBias,
                openInterestUsd: oiUsd,
                volume24hUsd: vol24hUsd,
                maxLeverage: maxLev,
                safeMaxLeverage: safeMaxLev,
                grade,
                score,
                riskLevel,
                setupSignal,
              });
            }
          }
        }

        // Only hit CoinGecko fallback if Hyperliquid omits XLM (keeps latency ~200ms in the happy path)
        if (!hasLiveXlm) {
          let xlmMark = 0;
          let xlmOracle = 0;
          let xlmChange24h = 0;
          const xlmFunding8h = 0.0072;
          let xlmVol24h = 38_000_000;
          const xlmOi = 18_500_000;

          const cgRes = await fetch(
            'https://api.coingecko.com/api/v3/simple/price?ids=stellar&vs_currencies=usd&include_24hr_change=true&include_24hr_vol=true',
            { signal: AbortSignal.timeout(4_000) }
          ).catch(() => null);
          if (cgRes?.ok) {
            const cg = (await cgRes.json().catch(() => null)) as {
              stellar?: { usd?: number; usd_24h_change?: number; usd_24h_vol?: number };
            } | null;
            xlmMark = toNum(cg?.stellar?.usd, 0);
            xlmOracle = xlmMark;
            xlmChange24h = Number(toNum(cg?.stellar?.usd_24h_change, 0).toFixed(2));
            const v = toNum(cg?.stellar?.usd_24h_vol, 0);
            if (v > 0) xlmVol24h = Math.round(v);
          }

          if (xlmMark > 0) {
            const funding1hPct = Number((xlmFunding8h / 8).toFixed(5));
            const annualizedFundingPct = Number((xlmFunding8h * 3 * 365).toFixed(2));
            const fundingBias: LiveMultiChainPerpMarket['fundingBias'] =
              xlmFunding8h > 0.005
                ? 'LONGS_PAY_SHORTS'
                : xlmFunding8h < -0.005
                  ? 'SHORTS_PAY_LONGS'
                  : 'NEUTRAL';
            const absChg = Math.abs(xlmChange24h);
            const riskLevel: RiskLevel =
              absChg >= 8 || Math.abs(annualizedFundingPct) >= 45
                ? 'HIGH'
                : absChg >= 4
                  ? 'MEDIUM'
                  : 'LOW';
            built.push({
              id: 'stellar_perps:XLM-PERP',
              symbol: 'XLM-PERP',
              baseAsset: 'XLM',
              chain: 'stellar',
              protocol: 'stellar_perps',
              protocolLabel: 'Stellar Perps · USDC',
              markPriceUsd: Number(xlmMark.toPrecision(6)),
              oraclePriceUsd: Number((xlmOracle || xlmMark).toPrecision(6)),
              change24hPct: xlmChange24h,
              fundingRate1hPct: funding1hPct,
              fundingRate8hPct: xlmFunding8h,
              annualizedFundingPct,
              fundingBias,
              openInterestUsd: xlmOi,
              volume24hUsd: xlmVol24h,
              maxLeverage: 10,
              safeMaxLeverage: 5,
              grade: 'A',
              score: 86,
              riskLevel,
              setupSignal:
                fundingBias === 'SHORTS_PAY_LONGS' && xlmChange24h < -2
                  ? `Crowded shorts paying longs (${annualizedFundingPct.toFixed(1)}% APR) · rebound watch`
                  : `Stellar USDC margin · balanced funding (${xlmFunding8h.toFixed(4)}%/8h) · 5x RiskGuard`,
            });
          }
        }

        if (built.length > 0) {
          // Prioritize flagship Sui & Stellar pairs first so `All` always leads with both ecosystems
          const priorityRank = (m: LiveMultiChainPerpMarket): number => {
            if (m.id === 'bluefin_perps:SUI-PERP') return 0;
            if (m.id === 'stellar_perps:XLM-PERP') return 1;
            if (m.id === 'bluefin_perps:BTC-PERP') return 2;
            if (m.id === 'stellar_perps:BTC-PERP') return 3;
            if (m.id === 'bluefin_perps:ETH-PERP') return 4;
            if (m.id === 'stellar_perps:ETH-PERP') return 5;
            if (m.id === 'aftermath_perps:SUI-PERP') return 6;
            return 10;
          };
          built.sort((a, b) => {
            const ra = priorityRank(a);
            const rb = priorityRank(b);
            if (ra !== rb) return ra - rb;
            return b.volume24hUsd - a.volume24hUsd;
          });
          this.hyperliquidCache = { fetchedAtMs: Date.now(), rows: built };
          baseMarkets = built;
        }
      } catch {
        baseMarkets = this.hyperliquidCache?.rows || [];
      }
    }

    if (baseMarkets.length === 0) {
      // Minimal deterministic fallback only if external network is offline
      baseMarkets = [
        {
          id: 'bluefin_perps:SUI-PERP',
          symbol: 'SUI-PERP',
          baseAsset: 'SUI',
          chain: 'sui',
          protocol: 'bluefin_perps',
          protocolLabel: 'Bluefin Perps · Sui',
          markPriceUsd: 1.85,
          oraclePriceUsd: 1.85,
          change24hPct: 0,
          fundingRate1hPct: 0.0012,
          fundingRate8hPct: 0.0095,
          annualizedFundingPct: 10.4,
          fundingBias: 'LONGS_PAY_SHORTS',
          openInterestUsd: 12_000_000,
          volume24hUsd: 5_000_000,
          maxLeverage: 10,
          safeMaxLeverage: 5,
          grade: 'A',
          score: 82,
          riskLevel: 'LOW',
          setupSignal: 'Sui USDC margin · RiskGuard 5x cap active.',
        },
        {
          id: 'stellar_perps:XLM-PERP',
          symbol: 'XLM-PERP',
          baseAsset: 'XLM',
          chain: 'stellar',
          protocol: 'stellar_perps',
          protocolLabel: 'Stellar Perps · USDC',
          markPriceUsd: 0.25,
          oraclePriceUsd: 0.25,
          change24hPct: 0,
          fundingRate1hPct: 0.0009,
          fundingRate8hPct: 0.0072,
          annualizedFundingPct: 7.88,
          fundingBias: 'LONGS_PAY_SHORTS',
          openInterestUsd: 18_500_000,
          volume24hUsd: 32_000_000,
          maxLeverage: 10,
          safeMaxLeverage: 5,
          grade: 'A',
          score: 84,
          riskLevel: 'LOW',
          setupSignal: 'Stellar USDC margin · RiskGuard 5x cap active.',
        },
      ];
    }

    const symFilter = String(opts?.symbol || '').trim().toUpperCase().replace(/-PERP$/, '');
    const chainFilter = opts?.chain || 'all';
    const limit = Math.max(1, Math.min(30, opts?.limit ?? 12));

    return baseMarkets
      .filter((m) => (chainFilter === 'all' ? true : m.chain === chainFilter))
      .filter((m) => (!symFilter ? true : m.baseAsset === symFilter || m.symbol.includes(symFilter)))
      .slice(0, limit);
  }

  /**
   * Live TV-News-style top marquee feed aggregating breaking crypto headlines,
   * highest-graded live prediction odds, and live multi-chain perp movers.
   */
  async getLiveMarketMarqueeFeed(): Promise<{
    ok: true;
    items: MarketMarqueeItem[];
    asOf: string;
  }> {
    if (this.marqueeCache && Date.now() - this.marqueeCache.fetchedAtMs < 60_000) {
      return {
        ok: true,
        items: this.marqueeCache.items,
        asOf: new Date(this.marqueeCache.fetchedAtMs).toISOString(),
      };
    }

    const nowIso = new Date().toISOString();
    const [predRes, suiNews, stellarNews, btcNews] = await Promise.all([
      this.listGradedPredictionMarkets({ venue: 'polymarket', sortBy: 'volume24h', limit: 24 }).catch(() => null),
      gatherStructuredNewsSentiment({ asset: 'SUI', useLlmScoring: false }).catch(() => null),
      gatherStructuredNewsSentiment({ asset: 'XLM', useLlmScoring: false }).catch(() => null),
      gatherStructuredNewsSentiment({ asset: 'BTC', useLlmScoring: false }).catch(() => null),
    ]);

    const items: MarketMarqueeItem[] = [];

    // 1. Live Breaking News Headlines (Market & Ecosystem Coverage)
    const seenHeadlines = new Set<string>();
    const combinedHeadlines = [
      ...(suiNews?.headlines || []).slice(0, 3).map((h) => ({ ...h, chain: 'sui' as const })),
      ...(btcNews?.headlines || []).slice(0, 3).map((h) => ({ ...h, chain: 'global' as const })),
      ...(stellarNews?.headlines || []).slice(0, 3).map((h) => ({ ...h, chain: 'stellar' as const })),
    ];
    for (const h of combinedHeadlines) {
      const k = h.title.toLowerCase().slice(0, 48);
      if (seenHeadlines.has(k)) continue;
      seenHeadlines.add(k);
      items.push({
        id: `news-${items.length}-${k.replace(/[^a-z0-9]/g, '').slice(0, 12)}`,
        kind: 'headline',
        chain: h.chain,
        badge: h.impact === 'high' ? 'BREAKING' : 'NEWS',
        title: h.title.length > 82 ? `${h.title.slice(0, 79)}…` : h.title,
        metric: h.source,
        deltaText: h.polarity > 0.15 ? 'Bullish' : h.polarity < -0.15 ? 'Bearish' : 'Live',
        deltaPositive: h.polarity > 0.15 ? true : h.polarity < -0.15 ? false : null,
        grade: null,
        severity: h.impact === 'high' ? 'high' : 'info',
        url: h.url || null,
        aiPrompt: `Analyze this news headline, its market impact, and whether any related live bets are mispriced: "${h.title}"`,
        timestamp: h.publishedAt || nowIso,
      });
    }

    // 2. Live White-Label Bets across Sports, Stocks, Tech, Meme, Trending (clout) & Crypto
    for (const m of (predRes?.markets || []).slice(0, 24)) {
      const shortQ = m.question.length > 62 ? `${m.question.slice(0, 59)}…` : m.question;
      items.push({
        id: `pred-${m.id}`,
        kind: 'prediction',
        chain: 'global',
        badge: m.category || 'Bet',
        title: shortQ,
        metric: `YES ${m.yesPriceCents}¢ (${m.grading.kelly.yesPayoutMultiplier}x)`,
        deltaText:
          m.change24hPct !== null
            ? `${m.change24hPct >= 0 ? '+' : ''}${m.change24hPct.toFixed(1)}%`
            : `$${m.volume24hUsd >= 1_000_000 ? `${(m.volume24hUsd / 1_000_000).toFixed(1)}M` : `${Math.round(m.volume24hUsd / 1000)}K`} vol`,
        deltaPositive: m.change24hPct !== null ? m.change24hPct >= 0 : null,
        grade: m.grading.grade,
        severity: m.change24hPct !== null && Math.abs(m.change24hPct) >= 10 ? 'high' : 'info',
        url: m.url,
        clobTokenId: m.clobTokenId || null,
        noClobTokenId: m.noClobTokenId || null,
        yesProbabilityPct: m.yesProbabilityPct,
        marketId: m.id,
        slug: m.slug,
        question: m.question,
        category: m.category,
        yesPriceCents: m.yesPriceCents,
        noPriceCents: m.noPriceCents,
        yesPayoutMultiplier: m.grading.kelly.yesPayoutMultiplier,
        noPayoutMultiplier: m.grading.kelly.noPayoutMultiplier,
        liquidityUsd: m.liquidityUsd,
        volume24hUsd: m.volume24hUsd,
        riskLevel: m.grading.riskLevel,
        aiPrompt: `Analyze the odds, 6-factor risk grade, related news, and Kelly stake sizing for bet "${m.question}" and prepare a bet ticket.`,
        timestamp: nowIso,
      });
    }

    // Interleave Bets & News cleanly so top Bets (Sports, Stocks, Tech, Meme, Trending) shine alongside breaking News
    const headlines = items.filter((i) => i.kind === 'headline');
    const preds = items.filter((i) => i.kind === 'prediction');
    const interleaved: MarketMarqueeItem[] = [];
    let hi = 0;
    let pi = 0;
    while (hi < headlines.length || pi < preds.length) {
      if (pi < preds.length) interleaved.push(preds[pi++]!);
      if (pi < preds.length) interleaved.push(preds[pi++]!);
      if (hi < headlines.length) interleaved.push(headlines[hi++]!);
    }

    if (interleaved.length > 0) {
      this.marqueeCache = { fetchedAtMs: Date.now(), items: interleaved };
    }
    return {
      ok: true,
      items: interleaved,
      asOf: nowIso,
    };
  }
}

export const predictionIntelServiceSingleton = new PredictionIntelService();
