import crypto from 'node:crypto';
import { GoogleGenAI, Type } from '@google/genai';
import OpenAI from 'openai';
import { getConfiguredGeminiApiKey } from '../live-voice/gemini-env.js';
import type { MarketFetchFn } from '../market/sui-market-intel.js';

export type CryptoNewsEventType =
  | 'hack_exploit'
  | 'depeg'
  | 'token_unlock'
  | 'exchange_listing'
  | 'protocol_upgrade'
  | 'partnership'
  | 'whale_flow'
  | 'macro_policy'
  | 'market_hype'
  | 'general_news';

export type SentimentRegimeLabel =
  | 'VERY_BULLISH'
  | 'BULLISH'
  | 'NEUTRAL'
  | 'BEARISH'
  | 'VERY_BEARISH';

export interface RawNewsItem {
  title: string;
  url: string;
  source: string;
  publishedAtMs: number | null;
  summary?: string;
  communityVotes?: { positive: number; negative: number };
}

export interface ScoredNewsHeadline {
  title: string;
  url: string;
  source: string;
  publishedAt: string | null;
  polarity: number; // -1..+1
  eventType: CryptoNewsEventType;
  impact: 'high' | 'medium' | 'low';
  assetRelevant: boolean;
}

export interface StructuredNewsSentiment {
  asset: string;
  sentimentScore: number; // -1..+1
  sentimentLabel: SentimentRegimeLabel;
  shockFlag: boolean;
  shockReason: string | null;
  dominantEventType: CryptoNewsEventType;
  credibilityScore: number; // 0..1
  socialMomentumScore: number; // -1..+1
  headlineCount: number;
  relevantCount: number;
  scoringEngine: 'llm_structured' | 'crypto_lexicon_deterministic';
  summary: string;
  headlines: ScoredNewsHeadline[];
  sourcesUsed: string[];
  asOf: string;
}

const RSS_FEEDS: Array<{ name: string; url: string; priority: 'sui' | 'crypto' }> = [
  { name: 'Sui Blog', url: 'https://blog.sui.io/rss/', priority: 'sui' },
  { name: 'CoinDesk', url: 'https://www.coindesk.com/arc/outboundfeeds/rss/', priority: 'crypto' },
  { name: 'CoinTelegraph', url: 'https://cointelegraph.com/rss', priority: 'crypto' },
  { name: 'Decrypt', url: 'https://decrypt.co/feed', priority: 'crypto' },
  { name: 'Reddit r/sui', url: 'https://www.reddit.com/r/sui/.rss', priority: 'sui' },
];

const DEFILLAMA_HACKS_URL = 'https://api.llama.fi/hacks';
const FEED_FETCH_TIMEOUT_MS = 3_800;
const LLM_SCORE_TIMEOUT_MS = 4_500;
const NEWS_CACHE_TTL_MS = 5 * 60_000;

const cachedSentimentByKey = new Map<
  string,
  { fetchedAtMs: number; snapshot: StructuredNewsSentiment }
>();
let cachedRssPool: { fetchedAtMs: number; items: RawNewsItem[]; sources: string[] } | null = null;
let cachedRecentHacks: { fetchedAtMs: number; items: RawNewsItem[] } | null = null;

export function clearNewsSentimentCacheForTests(): void {
  cachedSentimentByKey.clear();
  cachedRssPool = null;
  cachedRecentHacks = null;
}

function decodeXmlEntities(raw: string): string {
  return String(raw || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Lightweight zero-dependency RSS 2.0 + Atom XML parser.
 */
export function parseRssOrAtomItems(xml: string, sourceName: string, limit = 12): RawNewsItem[] {
  const out: RawNewsItem[] = [];
  if (!xml || typeof xml !== 'string') return out;

  const blockRe = /<(?:item|entry)\b[^>]*>([\s\S]*?)<\/(?:item|entry)>/gi;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(xml)) !== null && out.length < limit) {
    const block = match[1] || '';
    const titleMatch = block.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
    const title = decodeXmlEntities(titleMatch?.[1] || '');
    if (!title || title.length < 8) continue;

    let url = '';
    const atomHref = block.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
    if (atomHref?.[1]) {
      url = decodeXmlEntities(atomHref[1]);
    } else {
      const rssLink = block.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i);
      url = decodeXmlEntities(rssLink?.[1] || '');
    }

    const dateMatch = block.match(
      /<(?:pubDate|published|updated|dc:date)\b[^>]*>([\s\S]*?)<\/(?:pubDate|published|updated|dc:date)>/i
    );
    const parsedTs = dateMatch?.[1] ? Date.parse(decodeXmlEntities(dateMatch[1])) : NaN;
    const publishedAtMs = Number.isFinite(parsedTs) ? parsedTs : null;

    const descMatch = block.match(/<(?:description|summary)\b[^>]*>([\s\S]*?)<\/(?:description|summary)>/i);
    const summary = descMatch?.[1] ? decodeXmlEntities(descMatch[1]).slice(0, 220) : undefined;

    out.push({
      title: title.slice(0, 180),
      url,
      source: sourceName,
      publishedAtMs,
      ...(summary ? { summary } : {}),
    });
  }
  return out;
}

const ASSET_ALIASES: Record<string, string[]> = {
  SUI: ['sui', 'mysten', 'deepbook', 'walrus', 'cetus', 'suilend', 'navi'],
  XLM: ['stellar', 'xlm', 'lumens', 'soroban', 'aquarius', 'aqua'],
  STELLAR: ['stellar', 'xlm', 'lumens', 'soroban', 'aquarius'],
  DEEP: ['deepbook', 'deep', 'sui'],
  WAL: ['walrus', 'wal', 'sui', 'mysten'],
  CETUS: ['cetus', 'sui'],
  NAVX: ['navi', 'navx', 'sui'],
  SCA: ['scallop', 'sca', 'sui'],
  BLUE: ['bluefin', 'blue', 'sui'],
  NS: ['suins', 'sui'],
  BTC: ['bitcoin', 'btc'],
};

const MACRO_KEYWORDS_RE =
  /\b(?:bitcoin|btc|crypto|fed|fomc|cpi|inflation|tariff|etf|sec|treasury|rate\s+cut|rate\s+hike|stablecoin|usdc|usdt|tether|depeg|hack|exploit|liquidation|whale|sui|mysten|stellar|xlm|soroban)\b/i;

const SEVERE_SHOCK_PATTERNS: Array<{ re: RegExp; eventType: CryptoNewsEventType; label: string }> = [
  {
    re: /\b(?:hack(?:ed|s)?|exploit(?:ed|s)?|drained|flash\s*loan\s*attack|security\s*breach|stolen\s+\$?\d|compromised\s+(?:bridge|protocol|pool|contract)|rug\s*pull)\b/i,
    eventType: 'hack_exploit',
    label: 'Protocol exploit / security breach detected in news feed',
  },
  {
    re: /\b(?:depeg(?:ged|s|ging)?|lost\s+its\s+peg|insolven(?:t|cy)|halted\s+withdrawals|bankrupt(?:cy)?|network\s+(?:outage|halted|down))\b/i,
    eventType: 'depeg',
    label: 'Depeg, insolvency, or network outage shock detected',
  },
  {
    re: /\b(?:major\s+token\s+unlock|massive\s+unlock|cliff\s+unlock|\$\d+\s*[mb]\s+unlock|delist(?:ed|ing)?\s+from\s+(?:binance|coinbase|okx|bybit))\b/i,
    eventType: 'token_unlock',
    label: 'Major token unlock or exchange delisting pressure detected',
  },
];

const EVENT_CLASSIFIERS: Array<{ re: RegExp; eventType: CryptoNewsEventType }> = [
  { re: /\b(?:hack|exploit|drained|breach|rug\s*pull|vulnerability|stolen)\b/i, eventType: 'hack_exploit' },
  { re: /\b(?:depeg|outage|halted|insolvent|bankrupt)\b/i, eventType: 'depeg' },
  { re: /\b(?:unlock|vesting|cliff|emission|delist)\b/i, eventType: 'token_unlock' },
  { re: /\b(?:list(?:ed|ing)|binance|coinbase|upbit|kraken|okx|etf\s+approv)\b/i, eventType: 'exchange_listing' },
  { re: /\b(?:upgrade|mainnet|v\d+(?:\.\d+)?|release|sip-|protocol\s+update|mysticeti|walrus)\b/i, eventType: 'protocol_upgrade' },
  { re: /\b(?:partner(?:ship)?|integrat(?:ion|es|ed)|collaborat|backed\s+by|investment|funding\s+round)\b/i, eventType: 'partnership' },
  { re: /\b(?:whale|inflow|outflow|accumulat|dump(?:ed|ing)?|liquidation|short\s+squeeze)\b/i, eventType: 'whale_flow' },
  { re: /\b(?:fed|fomc|cpi|inflation|tariff|sec|etf|interest\s+rate|macro|recession)\b/i, eventType: 'macro_policy' },
  { re: /\b(?:surge|soar|rally|moon|ath|all-time\s+high|crash|plunge|fear|fud|rekt|sweep)\b/i, eventType: 'market_hype' },
];

const BULLISH_TERMS: Array<{ re: RegExp; weight: number }> = [
  { re: /\b(?:etf\s+approv|mainnet\s+launch|record\s+tvl|all-time\s+high|ath|major\s+partnership|institutional\s+adoption|binance\s+list|coinbase\s+list)\b/i, weight: 0.65 },
  { re: /\b(?:surge[sd]?|soar(?:s|ed|ing)?|rally|rallies|breakout|bullish|accumulat(?:e|ion|ing)|inflows?|buyback|burn|upgrade|integrat(?:es|ed|ion)|growth|expan(?:ds|sion)|adoption|rebound|outperform)\b/i, weight: 0.38 },
  { re: /\b(?:rate\s+cut|dovish|support|milestone|launch(?:es|ed)?|win|approve[sd]?|strong\s+demand|floor\s+sweep)\b/i, weight: 0.24 },
];

const BEARISH_TERMS: Array<{ re: RegExp; weight: number }> = [
  { re: /\b(?:hack(?:ed|s)?|exploit(?:ed|s)?|drained|rug\s*pull|depeg(?:ged)?|insolven(?:t|cy)|bankrupt|delist(?:ed|ing)?|network\s+outage|sec\s+lawsuit)\b/i, weight: 0.85 },
  { re: /\b(?:crash(?:es|ed)?|plunge[sd]?|dump(?:s|ed|ing)?|liquidation|sell[\s-]?off|bearish|outflows?|cliff\s+unlock|token\s+unlock|vulnerability|breach|fud|rekt|slump|tumble[sd]?)\b/i, weight: 0.44 },
  { re: /\b(?:hawkish|rate\s+hike|tariff|recession|delay(?:ed)?|warning|lawsuit|crackdown|drop(?:s|ped)?|decline[sd]?|pressure)\b/i, weight: 0.25 },
];

function isHeadlineRelevantToAsset(item: RawNewsItem, asset: string): boolean {
  const norm = asset.trim().toUpperCase().replace(/^\$/, '');
  const hay = `${item.title} ${item.summary || ''}`.toLowerCase();
  const aliases = ASSET_ALIASES[norm] || [norm.toLowerCase()];
  if (aliases.some((alias) => new RegExp(`\\b${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(hay))) {
    return true;
  }
  if (item.source === 'Sui Blog' || item.source === 'Reddit r/sui') {
    return true;
  }
  return false;
}

function classifyEventType(text: string): CryptoNewsEventType {
  for (const rule of EVENT_CLASSIFIERS) {
    if (rule.re.test(text)) return rule.eventType;
  }
  return 'general_news';
}

export function sentimentScoreToLabel(score: number): SentimentRegimeLabel {
  if (score >= 0.42) return 'VERY_BULLISH';
  if (score >= 0.14) return 'BULLISH';
  if (score <= -0.42) return 'VERY_BEARISH';
  if (score <= -0.14) return 'BEARISH';
  return 'NEUTRAL';
}

/**
 * Deterministic crypto-native lexicon & catalyst shock scorer.
 * Understands Sui/DeFi/crypto terminology and serves both as an instant baseline
 * and a zero-latency offline fallback when LLMs are unconfigured or rate-limited.
 */
export function scoreNewsDeterministically(
  asset: string,
  items: ReadonlyArray<RawNewsItem>,
  sourcesUsed: string[] = []
): StructuredNewsSentiment {
  const nowMs = Date.now();
  const scored: ScoredNewsHeadline[] = [];
  let weightedSum = 0;
  let totalWeight = 0;
  let shockFlag = false;
  let shockReason: string | null = null;
  let socialVoteSum = 0;
  let socialVoteWeight = 0;
  const eventCounts = new Map<CryptoNewsEventType, number>();

  for (const item of items) {
    const fullText = `${item.title} ${item.summary || ''}`;
    const assetRelevant = isHeadlineRelevantToAsset(item, asset);
    const macroRelevant = MACRO_KEYWORDS_RE.test(fullText);
    if (!assetRelevant && !macroRelevant) continue;

    let score = 0;
    for (const b of BULLISH_TERMS) {
      if (b.re.test(fullText)) score += b.weight;
    }
    for (const r of BEARISH_TERMS) {
      if (r.re.test(fullText)) score -= r.weight;
    }

    if (item.communityVotes) {
      const pos = Math.max(0, item.communityVotes.positive);
      const neg = Math.max(0, item.communityVotes.negative);
      const tot = pos + neg;
      if (tot >= 3) {
        const votePolarity = (pos - neg) / tot;
        score = score * 0.7 + votePolarity * 0.3;
        socialVoteSum += votePolarity * (assetRelevant ? 1.4 : 0.7);
        socialVoteWeight += assetRelevant ? 1.4 : 0.7;
      }
    }

    const polarity = Number(Math.max(-1, Math.min(1, score)).toFixed(3));
    const eventType = classifyEventType(fullText);
    eventCounts.set(eventType, (eventCounts.get(eventType) || 0) + (assetRelevant ? 2 : 1));

    const ageHours = item.publishedAtMs ? Math.max(0, (nowMs - item.publishedAtMs) / 3_600_000) : 12;
    const recencyWeight = Math.exp(-ageHours / 36); // 36h half-life decay
    const relevanceWeight = assetRelevant ? 1.8 : 0.65;
    const sourceWeight =
      item.source === 'DeFiLlama Hacks'
        ? 2.4
        : item.source === 'Sui Blog' || item.source === 'CoinDesk' || item.source === 'Gemini Grounding'
          ? 1.25
          : 1.0;

    // Detect severe negative catalyst shocks on recent (<72h) relevant items
    if (ageHours <= 72 && (assetRelevant || item.source === 'DeFiLlama Hacks')) {
      for (const sp of SEVERE_SHOCK_PATTERNS) {
        if (sp.re.test(fullText)) {
          shockFlag = true;
          shockReason = shockReason || `${sp.label}: "${item.title.slice(0, 100)}"`;
          break;
        }
      }
    }

    const impact: ScoredNewsHeadline['impact'] =
      Math.abs(polarity) >= 0.55 || eventType === 'hack_exploit' || eventType === 'depeg' || eventType === 'token_unlock'
        ? 'high'
        : Math.abs(polarity) >= 0.25 || assetRelevant
          ? 'medium'
          : 'low';

    const w = recencyWeight * relevanceWeight * sourceWeight;
    weightedSum += polarity * w;
    totalWeight += w;

    scored.push({
      title: item.title,
      url: item.url,
      source: item.source,
      publishedAt: item.publishedAtMs ? new Date(item.publishedAtMs).toISOString() : null,
      polarity,
      eventType,
      impact,
      assetRelevant,
    });
  }

  // Sort most relevant + highest absolute impact first
  scored.sort((a, b) => {
    const aRank = (a.assetRelevant ? 3 : 0) + (a.impact === 'high' ? 2 : a.impact === 'medium' ? 1 : 0) + Math.abs(a.polarity);
    const bRank = (b.assetRelevant ? 3 : 0) + (b.impact === 'high' ? 2 : b.impact === 'medium' ? 1 : 0) + Math.abs(b.polarity);
    return bRank - aRank;
  });

  const sentimentScore =
    totalWeight > 0 ? Number(Math.max(-1, Math.min(1, weightedSum / totalWeight)).toFixed(3)) : 0;
  const socialMomentumScore =
    socialVoteWeight > 0
      ? Number(Math.max(-1, Math.min(1, socialVoteSum / socialVoteWeight)).toFixed(3))
      : Number((sentimentScore * 0.8).toFixed(3));
  const sentimentLabel = sentimentScoreToLabel(sentimentScore);

  let dominantEventType: CryptoNewsEventType = 'general_news';
  let bestEventScore = 0;
  for (const [ev, cnt] of eventCounts.entries()) {
    if (ev !== 'general_news' && cnt > bestEventScore) {
      bestEventScore = cnt;
      dominantEventType = ev;
    }
  }
  if (shockFlag && scored.some((h) => h.eventType === 'hack_exploit')) {
    dominantEventType = 'hack_exploit';
  }

  const relevantCount = scored.filter((h) => h.assetRelevant).length;
  const credibilityScore = Number(
    Math.min(
      0.95,
      Math.max(
        0.25,
        0.35 + Math.min(0.35, relevantCount * 0.08) + Math.min(0.25, new Set(scored.map((s) => s.source)).size * 0.07)
      )
    ).toFixed(2)
  );

  const summary =
    scored.length === 0
      ? `No major fresh ${asset} news catalysts detected in live feeds; sentiment defaults to neutral.`
      : shockFlag
        ? `ALERT: Adverse ${dominantEventType.replace(/_/g, ' ')} shock detected for ${asset} (${sentimentLabel.replace(/_/g, ' ')}, score ${sentimentScore >= 0 ? '+' : ''}${sentimentScore}).`
        : `Live news & catalyst tone for ${asset} reads ${sentimentLabel.replace(/_/g, ' ').toLowerCase()} (${sentimentScore >= 0 ? '+' : ''}${sentimentScore}) across ${scored.length} scored headline(s), led by ${dominantEventType.replace(/_/g, ' ')}.`;

  return {
    asset,
    sentimentScore,
    sentimentLabel,
    shockFlag,
    shockReason,
    dominantEventType,
    credibilityScore,
    socialMomentumScore,
    headlineCount: scored.length,
    relevantCount,
    scoringEngine: 'crypto_lexicon_deterministic',
    summary,
    headlines: scored.slice(0, 8),
    sourcesUsed: Array.from(new Set(sourcesUsed)),
    asOf: new Date(nowMs).toISOString(),
  };
}

async function fetchRssPool(fetchFn: MarketFetchFn): Promise<{ items: RawNewsItem[]; sources: string[] }> {
  const now = Date.now();
  if (cachedRssPool && now - cachedRssPool.fetchedAtMs < NEWS_CACHE_TTL_MS) {
    return { items: cachedRssPool.items, sources: cachedRssPool.sources };
  }

  const results = await Promise.all(
    RSS_FEEDS.map(async (feed) => {
      try {
        const res = await fetchFn(feed.url, {
          headers: {
            Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml',
            'User-Agent': 'iWalletMarketIntel/1.0 (+https://iwallet.sui)',
          },
          signal: AbortSignal.timeout(FEED_FETCH_TIMEOUT_MS),
        });
        if (!res.ok) return { name: feed.name, items: [] as RawNewsItem[] };
        const xml = await res.text();
        return { name: feed.name, items: parseRssOrAtomItems(xml, feed.name, 10) };
      } catch {
        return { name: feed.name, items: [] as RawNewsItem[] };
      }
    })
  );

  const items: RawNewsItem[] = [];
  const sources: string[] = [];
  for (const r of results) {
    if (r.items.length > 0) {
      sources.push(r.name);
      items.push(...r.items);
    }
  }

  cachedRssPool = { fetchedAtMs: now, items, sources };
  return { items, sources };
}

async function fetchRecentDefiLlamaHacks(
  asset: string,
  fetchFn: MarketFetchFn
): Promise<RawNewsItem[]> {
  const now = Date.now();
  let recentAll: RawNewsItem[];
  if (cachedRecentHacks && now - cachedRecentHacks.fetchedAtMs < NEWS_CACHE_TTL_MS * 2) {
    recentAll = cachedRecentHacks.items;
  } else {
    try {
      const res = await fetchFn(DEFILLAMA_HACKS_URL, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(FEED_FETCH_TIMEOUT_MS),
      });
      if (!res.ok) return [];
      const arr = (await res.json()) as Array<Record<string, any>>;
      const cutoffSec = Math.floor(now / 1000) - 7 * 86_400; // last 7 days
      recentAll = (Array.isArray(arr) ? arr : [])
        .filter((h) => Number(h?.date || 0) >= cutoffSec)
        .slice(0, 12)
        .map((h) => {
          const chains = Array.isArray(h.chain) ? h.chain.join(', ') : String(h.chain || '');
          const amt = Number(h.amount || 0);
          const amtFmt = amt >= 1_000_000 ? `$${(amt / 1_000_000).toFixed(1)}M` : amt > 0 ? `$${Math.round(amt).toLocaleString('en-US')}` : '';
          return {
            title: `Protocol exploit reported: ${h.name || 'DeFi Protocol'} (${chains || 'crypto'}) ${amtFmt ? `${amtFmt} drained` : ''}`.trim(),
            url: String(h.source || 'https://defillama.com/hacks'),
            source: 'DeFiLlama Hacks',
            publishedAtMs: Number(h.date || 0) * 1000,
            summary: `${h.technique || h.classification || 'Security exploit'} on ${chains}`,
          };
        });
      cachedRecentHacks = { fetchedAtMs: now, items: recentAll };
    } catch {
      return [];
    }
  }

  const norm = asset.trim().toUpperCase().replace(/^\$/, '');
  const aliases = ASSET_ALIASES[norm] || [norm.toLowerCase()];
  return recentAll.filter((h) => {
    const hay = `${h.title} ${h.summary || ''}`.toLowerCase();
    return aliases.some((a) => hay.includes(a)) || hay.includes('sui');
  });
}

async function fetchCryptoPanicNews(
  asset: string,
  fetchFn: MarketFetchFn
): Promise<RawNewsItem[]> {
  const token = (process.env.CRYPTOPANIC_API_KEY || '').trim();
  if (!token) return [];
  const cleanCurrency = asset.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'SUI';
  const url = `https://cryptopanic.com/api/v1/posts/?auth_token=${encodeURIComponent(token)}&currencies=${encodeURIComponent(cleanCurrency)}&public=true`;
  try {
    const res = await fetchFn(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(FEED_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { results?: Array<Record<string, any>> };
    return (Array.isArray(data.results) ? data.results : []).slice(0, 10).map((p) => ({
      title: String(p.title || '').trim(),
      url: String(p.url || '').trim(),
      source: 'CryptoPanic',
      publishedAtMs: p.published_at ? Date.parse(String(p.published_at)) : null,
      communityVotes: {
        positive: Number(p.votes?.positive || 0) + Number(p.votes?.liked || 0),
        negative: Number(p.votes?.negative || 0) + Number(p.votes?.disliked || 0),
      },
    }));
  } catch {
    return [];
  }
}

async function scoreHeadlinesWithStructuredLlm(
  asset: string,
  deterministic: StructuredNewsSentiment
): Promise<StructuredNewsSentiment | null> {
  if (deterministic.headlines.length === 0) return null;

  const compactHeadlines = deterministic.headlines.slice(0, 8).map((h, i) => ({
    i,
    source: h.source,
    title: h.title,
    relevant: h.assetRelevant,
  }));

  const systemInstruction =
    'You are a quantitative crypto news & catalyst scorer for Sui markets. Score headlines strictly from the provided list without inventing news. Separate real price-moving shocks (hacks, exploits, depegs, major unlocks, delistings, outages) from normal chatter. Return JSON only.';
  const userContent = JSON.stringify({ asset, headlines: compactHeadlines });

  const parseResponse = (raw: string): StructuredNewsSentiment | null => {
    try {
      const clean = raw
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
      const parsed = JSON.parse(clean) as Record<string, any>;
      const rawScore = Number(parsed.sentimentScore);
      if (!Number.isFinite(rawScore)) return null;
      const sentimentScore = Number(Math.max(-1, Math.min(1, rawScore)).toFixed(3));
      const llmShock = Boolean(parsed.shockFlag);
      // Preserve deterministic hack/exploit shock safety — LLM can raise a shock but never suppress a confirmed DeFiLlama exploit
      const shockFlag = deterministic.shockFlag || llmShock;
      const shockReason = shockFlag
        ? deterministic.shockReason || String(parsed.shockReason || 'High-impact adverse market catalyst detected')
        : null;
      const validEvents = new Set<CryptoNewsEventType>([
        'hack_exploit',
        'depeg',
        'token_unlock',
        'exchange_listing',
        'protocol_upgrade',
        'partnership',
        'whale_flow',
        'macro_policy',
        'market_hype',
        'general_news',
      ]);
      const dominantEventType: CryptoNewsEventType = validEvents.has(parsed.dominantEventType)
        ? parsed.dominantEventType
        : deterministic.dominantEventType;
      const credibilityScore = Number.isFinite(Number(parsed.credibilityScore))
        ? Number(Math.max(0.1, Math.min(1, Number(parsed.credibilityScore))).toFixed(2))
        : deterministic.credibilityScore;
      const summary =
        typeof parsed.summary === 'string' && parsed.summary.trim().length >= 10
          ? parsed.summary.trim().slice(0, 220)
          : deterministic.summary;

      // Blend LLM score (65%) with deterministic baseline (35%) for stability
      const blendedScore = Number(
        Math.max(-1, Math.min(1, sentimentScore * 0.65 + deterministic.sentimentScore * 0.35)).toFixed(3)
      );

      return {
        ...deterministic,
        sentimentScore: blendedScore,
        sentimentLabel: sentimentScoreToLabel(blendedScore),
        shockFlag,
        shockReason,
        dominantEventType,
        credibilityScore,
        scoringEngine: 'llm_structured',
        summary,
      };
    } catch {
      return null;
    }
  };

  // Prefer fast Gemini Flash if configured, otherwise OpenAI/OpenRouter mini
  const geminiKey = getConfiguredGeminiApiKey();
  if (geminiKey) {
    try {
      const ai = new GoogleGenAI({ apiKey: geminiKey });
      const res = await Promise.race([
        ai.models.generateContent({
          model: (process.env.GEMINI_RESEARCH_MODEL || 'gemini-2.5-flash').trim(),
          contents: `${systemInstruction}\n\nINPUT:\n${userContent}`,
          config: {
            temperature: 0.1,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                sentimentScore: { type: Type.NUMBER },
                shockFlag: { type: Type.BOOLEAN },
                shockReason: { type: Type.STRING },
                dominantEventType: { type: Type.STRING },
                credibilityScore: { type: Type.NUMBER },
                summary: { type: Type.STRING },
              },
              required: ['sentimentScore', 'shockFlag', 'dominantEventType', 'credibilityScore', 'summary'],
            },
          },
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Gemini sentiment score timeout')), LLM_SCORE_TIMEOUT_MS)
        ),
      ]);
      const parsed = parseResponse(String(res?.text || ''));
      if (parsed) return parsed;
    } catch {
      // fall through to OpenAI or deterministic
    }
  }

  const openaiKey = (process.env.OPENAI_API_KEY || process.env.OPENROUTER_API_KEY || '').trim();
  if (openaiKey) {
    try {
      const explicitBase = (process.env.OPENAI_BASE_URL || '').trim();
      const baseURL = explicitBase
        ? explicitBase
        : !process.env.OPENAI_API_KEY && openaiKey.startsWith('sk-or-')
          ? 'https://openrouter.ai/api/v1'
          : undefined;
      const client = new OpenAI({ apiKey: openaiKey, ...(baseURL ? { baseURL } : {}) });
      const completion = await Promise.race([
        client.chat.completions.create({
          model: (process.env.MARKET_RESEARCH_MODEL || process.env.OPENAI_MODEL || 'gpt-4o-mini').trim(),
          temperature: 0.1,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemInstruction },
            { role: 'user', content: userContent },
          ],
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('OpenAI sentiment score timeout')), LLM_SCORE_TIMEOUT_MS)
        ),
      ]);
      const parsed = parseResponse(String(completion.choices[0]?.message?.content || ''));
      if (parsed) return parsed;
    } catch {
      // fall back to deterministic
    }
  }

  return null;
}

/**
 * Fetches live crypto news & security alerts (Sui Blog, CoinDesk, CoinTelegraph, Decrypt, Reddit r/sui,
 * DeFiLlama Hacks, optional CryptoPanic + optional Gemini Grounding headlines) and produces a
 * structured numeric sentiment + catalyst shock vector ready for GBDT & Novice Trade Guard.
 */
export async function gatherStructuredNewsSentiment(opts: {
  asset: string;
  extraHeadlines?: Array<{ title: string; url?: string; source?: string }>;
  useLlmScoring?: boolean;
  fresh?: boolean;
  fetchFn?: MarketFetchFn;
}): Promise<StructuredNewsSentiment> {
  const asset = String(opts.asset || 'SUI').trim().toUpperCase().replace(/^\$/, '') || 'SUI';
  const fetchFn: MarketFetchFn = opts.fetchFn || globalThis.fetch.bind(globalThis);

  const extraSig = (opts.extraHeadlines || []).map((h) => h.title).join('|');
  const cacheKey = `${asset}:${crypto.createHash('sha1').update(extraSig).digest('hex').slice(0, 8)}:${opts.useLlmScoring !== false ? 'llm' : 'det'}`;

  if (!opts.fresh && !opts.fetchFn) {
    const hit = cachedSentimentByKey.get(cacheKey);
    if (hit && Date.now() - hit.fetchedAtMs < NEWS_CACHE_TTL_MS) {
      return hit.snapshot;
    }
  }

  const [rssPool, hacks, cryptoPanic] = await Promise.all([
    fetchRssPool(fetchFn).catch(() => ({ items: [] as RawNewsItem[], sources: [] as string[] })),
    fetchRecentDefiLlamaHacks(asset, fetchFn).catch(() => [] as RawNewsItem[]),
    fetchCryptoPanicNews(asset, fetchFn).catch(() => [] as RawNewsItem[]),
  ]);

  const extraItems: RawNewsItem[] = (opts.extraHeadlines || [])
    .filter((h) => h && typeof h.title === 'string' && h.title.trim().length >= 8)
    .map((h) => ({
      title: h.title.trim().slice(0, 180),
      url: String(h.url || '').trim(),
      source: h.source || 'Gemini Grounding',
      publishedAtMs: Date.now(),
    }));

  // Deduplicate by normalized title
  const dedup = new Map<string, RawNewsItem>();
  for (const item of [...hacks, ...extraItems, ...cryptoPanic, ...rssPool.items]) {
    const key = item.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 72);
    if (key && !dedup.has(key)) {
      dedup.set(key, item);
    }
  }

  const sourcesUsed = [
    ...rssPool.sources,
    ...(hacks.length > 0 ? ['DeFiLlama Hacks'] : []),
    ...(cryptoPanic.length > 0 ? ['CryptoPanic'] : []),
    ...(extraItems.length > 0 ? ['Gemini Grounding'] : []),
  ];

  const deterministic = scoreNewsDeterministically(asset, Array.from(dedup.values()), sourcesUsed);

  let finalSnapshot = deterministic;
  if (opts.useLlmScoring !== false && !opts.fetchFn && deterministic.headlines.length > 0) {
    const llmScored = await scoreHeadlinesWithStructuredLlm(asset, deterministic).catch(() => null);
    if (llmScored) {
      finalSnapshot = llmScored;
    }
  }

  if (!opts.fetchFn) {
    cachedSentimentByKey.set(cacheKey, { fetchedAtMs: Date.now(), snapshot: finalSnapshot });
  }

  return finalSnapshot;
}
