import type { ToolExecutionStep } from '../agent/receipts.js';
import {
  buildEChartsVisualizationSpec,
  formatBadgeValue,
  sanitizeEChartsJsonValue,
} from './echarts-diagram.engine.js';
import type {
  ChatChartSpec,
  EChartsAlternateView,
  EChartsDiagramType,
  EChartsDiagramVariant,
  EChartsStatBadge,
  EChartsVisualizationSpec,
  RenderDataVisualizationInput,
} from './echarts-diagram.types.js';

function parseLeadingNum(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const m = String(raw ?? '').replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : 0;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function shortAddr(raw: unknown): string {
  const s = String(raw || '').trim();
  if (!s) return 'Counterparty';
  if (s.includes('.iwallet.sui') || s.startsWith('@') || s.length <= 14) return s;
  return `${s.slice(0, 6)}…${s.slice(-4)}`;
}

/**
 * Helper to compose a single comprehensive multi-perspective Apache ECharts 6 visualization card
 * where the primary view AND every additional view tab are compiled from the same live dataset.
 */
function buildMultiPerspectiveCard(params: {
  title: string;
  subtitle: string;
  source: string;
  unit?: string;
  summaryStats?: EChartsStatBadge[];
  views: Array<{
    id: string;
    label: string;
    input: RenderDataVisualizationInput;
  }>;
}): EChartsVisualizationSpec | null {
  if (!params.views.length) return null;
  const [first, ...rest] = params.views;
  const primarySpec = buildEChartsVisualizationSpec({
    ...first!.input,
    title: params.title,
    subtitle: params.subtitle,
    source: params.source,
    unit: first!.input.unit ?? params.unit,
    summaryStats: params.summaryStats,
  });

  if (rest.length === 0) {
    return primarySpec;
  }

  const alternateViews: EChartsAlternateView[] = [
    {
      id: first!.id,
      label: first!.label,
      chartType: primarySpec.chartType,
      variant: primarySpec.variant,
      option: primarySpec.echartsOption,
    },
  ];

  for (const v of rest.slice(0, 4)) {
    const compiled = buildEChartsVisualizationSpec({
      ...v.input,
      title: params.title,
      subtitle: params.subtitle,
      source: params.source,
    });
    alternateViews.push({
      id: v.id,
      label: v.label,
      chartType: compiled.chartType as EChartsDiagramType,
      variant: compiled.variant as EChartsDiagramVariant,
      option: sanitizeEChartsJsonValue(compiled.echartsOption) as Record<string, any>,
    });
  }

  return {
    ...primarySpec,
    alternateViews,
  };
}

// ---------------------------------------------------------------------------
// Per-Domain Intelligent Synthesizers
// ---------------------------------------------------------------------------

function synthesizeFromWalletAssets(
  parsed: Record<string, any>,
  userInput?: string
): EChartsVisualizationSpec | null {
  // Never spam a chart when user specifically asks only for a wallet/deposit address
  if (userInput && /\b(?:address|object\s*id|vault\s*id|deposit\s*address|suins|handle)\b/i.test(userInput)) {
    return null;
  }
  const items: Array<{ name: string; value: number; category: string }> = [];
  const suiQty = parseLeadingNum(parsed?.sui?.formattedBalance ?? parsed?.sui?.balance);
  const suiUsd = parseLeadingNum(parsed?.sui?.usdValue ?? parsed?.sui?.valueUsd);
  const usdcQty = parseLeadingNum(parsed?.usdc?.formattedBalance ?? parsed?.usdc?.balance);

  const hasUsdPricing = suiUsd > 0;
  if (suiQty > 0) {
    items.push({
      name: 'SUI',
      value: hasUsdPricing ? Number(suiUsd.toFixed(2)) : Number(suiQty.toFixed(4)),
      category: 'Native Gas',
    });
  }
  if (usdcQty > 0) {
    items.push({
      name: 'USDC',
      value: Number(usdcQty.toFixed(2)),
      category: 'Stablecoins',
    });
  }
  const tokens: Array<Record<string, any>> = Array.isArray(parsed?.tokens) ? parsed.tokens : [];
  for (const t of tokens) {
    const sym = String(t.symbol || t.name || '').trim().toUpperCase();
    if (!sym || sym === 'SUI' || sym === 'USDC') continue;
    const qty = parseLeadingNum(t.formattedBalance ?? t.balanceHuman ?? t.balance);
    const usd = parseLeadingNum(t.usdValue ?? t.valueUsd);
    const val = hasUsdPricing && usd > 0 ? usd : qty;
    if (val > 0) {
      items.push({ name: sym, value: Number(val.toFixed(4)), category: 'Tokens' });
    }
  }

  // Only visualize portfolio allocation when there are 2+ distinct non-zero holdings
  if (items.length < 2) return null;

  return buildEChartsVisualizationSpec({
    chartType: 'pie',
    variant: 'donut',
    title: 'iWallet Portfolio Breakdown',
    subtitle: `${parsed.suinsName || 'IIdentityV2 Vault'} • ${items.length} Active Holdings`,
    unit: hasUsdPricing ? 'USD' : 'UNITS',
    source: 'iWallet On-Chain Vault',
    items,
  });
}

function synthesizeFromSuiMarketMonitor(parsed: Record<string, any>): EChartsVisualizationSpec | null {
  const category = String(parsed.category || 'overview');
  const protocols: Array<Record<string, any>> = Array.isArray(parsed.topDefiProtocols)
    ? parsed.topDefiProtocols
    : [];
  const pools: Array<Record<string, any>> = Array.isArray(parsed.pools) ? parsed.pools : [];
  const totalTvl = Number(parsed.marketPulse?.suiChainTvlUsd || 0);

  const views: Array<{ id: string; label: string; input: RenderDataVisualizationInput }> = [];

  if (protocols.length >= 3) {
    const byCat = new Map<string, Array<{ name: string; value: number }>>();
    for (const p of protocols.slice(0, 12)) {
      const cat = String(p.category || 'DeFi');
      const list = byCat.get(cat) || [];
      list.push({ name: String(p.name || 'Protocol'), value: Number((Number(p.tvlUsd || 0) / 1e6).toFixed(2)) });
      byCat.set(cat, list);
    }
    views.push({
      id: 'tvl:treemap',
      label: 'TVL MAP',
      input: {
        chartType: 'treemap',
        unit: '$M',
        tree: {
          name: 'Sui DeFi TVL ($M)',
          children: [...byCat.entries()].map(([name, children]) => ({ name, children })),
        },
      },
    });
  }

  if (pools.length >= 3) {
    views.push({
      id: 'pools:movers',
      label: '24H MOVERS',
      input: {
        chartType: 'bar',
        variant: 'horizontal',
        unit: '%',
        xAxisLabel: '24h Change (%)',
        items: pools.slice(0, 10).map((p) => ({
          name: String(p.pairName || p.baseSymbol || 'Pool').slice(0, 20),
          value: Number((Number(p.change24hPct) || 0).toFixed(2)),
        })),
      },
    });

    const byDex = new Map<string, Array<[number, number, number, string]>>();
    for (const p of pools.slice(0, 12)) {
      const dex = String(p.dex || 'DEX').toUpperCase();
      const arr = byDex.get(dex) || [];
      arr.push([
        Number((Number(p.liquidityUsd || 0) / 1e6).toFixed(3)),
        Number((Number(p.volume24hUsd || 0) / 1e6).toFixed(3)),
        Math.max(0.2, Math.abs(Number(p.change24hPct || 1))),
        String(p.baseSymbol || p.pairName || 'Pool').slice(0, 12),
      ]);
      byDex.set(dex, arr);
    }
    views.push({
      id: 'pools:bubble',
      label: 'LIQ vs VOL',
      input: {
        chartType: 'scatter',
        variant: 'bubble',
        unit: '$M',
        xAxisLabel: 'Liquidity ($M)',
        yAxisLabel: '24h Volume ($M)',
        scatterSeries: [...byDex.entries()].map(([name, data]) => ({ name, data })),
      },
    });
  }

  if (protocols.length >= 3) {
    const byCat = new Map<string, Array<{ name: string; value: number }>>();
    for (const p of protocols.slice(0, 10)) {
      const cat = String(p.category || 'DeFi');
      const list = byCat.get(cat) || [];
      list.push({ name: String(p.name || 'Protocol'), value: Number((Number(p.tvlUsd || 0) / 1e6).toFixed(2)) });
      byCat.set(cat, list);
    }
    views.push({
      id: 'tvl:sunburst',
      label: 'SUNBURST',
      input: {
        chartType: 'sunburst',
        unit: '$M',
        tree: {
          name: 'Sui DeFi',
          children: [...byCat.entries()].map(([name, children]) => ({ name, children })),
        },
      },
    });
  }

  if (views.length === 0) return null;

  // Put the most relevant view FIRST based on the market category requested
  if (category !== 'defi_tvl' && views.some((v) => v.id === 'pools:movers')) {
    const moversIdx = views.findIndex((v) => v.id === 'pools:movers');
    if (moversIdx > 0) {
      const [movers] = views.splice(moversIdx, 1);
      views.unshift(movers!);
    }
  }

  const summaryStats: EChartsStatBadge[] = [
    ...(totalTvl > 0 ? [{ label: 'SUI TVL', value: formatBadgeValue(totalTvl, 'USD'), tone: 'accent' as const }] : []),
    ...(parsed.marketPulse?.sentiment
      ? [{ label: 'PULSE', value: String(parsed.marketPulse.sentiment) }]
      : []),
    ...(pools.length > 0 ? [{ label: 'POOLS', value: String(pools.length) }] : []),
    ...(protocols.length > 0 ? [{ label: 'PROTOCOLS', value: String(protocols.length) }] : []),
  ];

  return buildMultiPerspectiveCard({
    title: category === 'defi_tvl' ? 'Sui DeFi Ecosystem TVL' : 'Sui Ecosystem Market Intelligence',
    subtitle: `Live Sui DEX Liquidity, 24h Movers & DeFi TVL Breakdown`,
    source: 'DeFiLlama + GeckoTerminal',
    summaryStats,
    views,
  });
}

function synthesizeFromMultiSuiMarketAnalysis(
  parsedList: Array<Record<string, any>>
): EChartsVisualizationSpec | null {
  const valid = parsedList.filter((p) => p && (p.technicalAnalysis || p.liquidityAndOrderFlow));
  if (valid.length < 2) return null;

  const deduped: Array<Record<string, any>> = [];
  const seenAssets = new Set<string>();
  for (const p of valid) {
    const sym = String(p.asset || 'TOKEN').toUpperCase();
    if (seenAssets.has(sym)) continue;
    seenAssets.add(sym);
    deduped.push(p);
  }
  if (deduped.length < 2) return null;

  const rows = deduped.slice(0, 8).map((p) => {
    const sym = String(p.asset || 'TOKEN').toUpperCase();
    const ta = p.technicalAnalysis || {};
    const liq = p.liquidityAndOrderFlow || {};
    const trendScore =
      ta?.trendAlignment === 'BULLISH_STACK'
        ? 86
        : ta?.trendAlignment === 'CONSOLIDATING'
          ? 55
          : 28;
    const rsiScore = typeof ta?.rsi14 === 'number' ? clamp(Math.round(ta.rsi14), 0, 100) : 50;
    const buyPressure =
      typeof liq?.buyPressure24hPct === 'number' ? clamp(Math.round(liq.buyPressure24hPct), 0, 100) : 50;
    const liqUsd = Number(liq?.liquidityUsd || 0);
    const volUsd = Number(liq?.volume24hUsd || 0);
    const liqScore = clamp(Math.round(Math.log10(Math.max(10, liqUsd)) * 13), 10, 100);
    const velScore = clamp(Math.round(Number(liq?.volumeToLiquidityRatio || 0) * 45), 10, 100);
    const confluence = clamp(Math.round(((Number(ta?.confluenceScore ?? 0)) + 100) / 2), 0, 100);
    const change24h = Number(p.priceChange24hPct ?? p.change24hPct ?? liq?.priceChange24hPct ?? NaN);
    return {
      sym,
      spotUsd: Number(p.spotPriceUsd || 0),
      change24h: Number.isFinite(change24h) ? Number(change24h.toFixed(2)) : null,
      liqUsd,
      volUsd,
      factors: [trendScore, rsiScore, buyPressure, liqScore, velScore, confluence],
    };
  });

  const views: Array<{ id: string; label: string; input: RenderDataVisualizationInput }> = [];
  const withChange = rows.filter((r) => r.change24h !== null);
  if (withChange.length >= 2) {
    views.push({
      id: 'multi-ta:change',
      label: '24H CHANGE %',
      input: {
        chartType: 'bar',
        variant: 'horizontal',
        unit: '%',
        xAxisLabel: '24h Change (%)',
        items: withChange.map((r) => ({ name: r.sym, value: r.change24h! })),
      },
    });
  }

  views.push({
    id: 'multi-ta:radar',
    label: 'FACTOR RADAR',
    input: {
      chartType: 'radar',
      unit: '/100',
      radarIndicators: [
        { name: 'Trend', max: 100 },
        { name: 'RSI', max: 100 },
        { name: 'Buy Flow', max: 100 },
        { name: 'Liquidity', max: 100 },
        { name: 'Velocity', max: 100 },
        { name: 'Confluence', max: 100 },
      ],
      radarSeries: rows.map((r) => ({ name: r.sym, values: r.factors })),
    },
  });

  if (rows.some((r) => r.liqUsd > 0)) {
    views.push({
      id: 'multi-ta:liq',
      label: 'LIQUIDITY ($M)',
      input: {
        chartType: 'bar',
        variant: 'vertical',
        unit: '$M',
        items: rows.map((r) => ({
          name: r.sym,
          value: Number((r.liqUsd / 1e6).toFixed(3)),
        })),
      },
    });
  }

  const symbolsLabel = rows.map((r) => r.sym).join(' / ');
  return buildMultiPerspectiveCard({
    title: `${symbolsLabel} — Comparative TA & Liquidity`,
    subtitle: `${rows.length} Sui DEX Pools Compared Side-by-Side`,
    source: 'Sui TA Engine',
    summaryStats: rows.slice(0, 4).map((r) => ({
      label: r.sym,
      value:
        r.change24h !== null
          ? `${r.change24h >= 0 ? '+' : ''}${r.change24h}%`
          : formatBadgeValue(r.spotUsd, 'USD'),
      tone:
        r.change24h !== null
          ? r.change24h >= 0
            ? ('positive' as const)
            : ('negative' as const)
          : ('accent' as const),
    })),
    views,
  });
}

function synthesizeFromSuiMarketAnalysis(parsed: Record<string, any>): EChartsVisualizationSpec | null {
  const ta = parsed.technicalAnalysis;
  const liq = parsed.liquidityAndOrderFlow;
  if (!ta && !liq) return null;

  const asset = String(parsed.asset || 'SUI').toUpperCase();
  const timeframe = String(parsed.timeframe || '1h');
  const trendScore =
    ta?.trendAlignment === 'BULLISH_STACK'
      ? 86
      : ta?.trendAlignment === 'CONSOLIDATING'
        ? 55
        : 28;
  const rsiScore = typeof ta?.rsi14 === 'number' ? clamp(Math.round(ta.rsi14), 0, 100) : 50;
  const buyPressure =
    typeof liq?.buyPressure24hPct === 'number' ? clamp(Math.round(liq.buyPressure24hPct), 0, 100) : 50;
  const liqScore = clamp(Math.round(Math.log10(Math.max(10, Number(liq?.liquidityUsd || 0))) * 13), 10, 100);
  const velScore = clamp(Math.round(Number(liq?.volumeToLiquidityRatio || 0) * 45), 10, 100);
  const confluence = clamp(Math.round(((Number(ta?.confluenceScore ?? 0)) + 100) / 2), 0, 100);

  const views: Array<{ id: string; label: string; input: RenderDataVisualizationInput }> = [
    {
      id: 'ta:radar',
      label: 'FACTOR RADAR',
      input: {
        chartType: 'radar',
        unit: '/100',
        radarIndicators: [
          { name: 'Trend', max: 100 },
          { name: 'RSI', max: 100 },
          { name: 'Buy Flow', max: 100 },
          { name: 'Liquidity', max: 100 },
          { name: 'Velocity', max: 100 },
          { name: 'Confluence', max: 100 },
        ],
        radarSeries: [
          {
            name: asset,
            values: [trendScore, rsiScore, buyPressure, liqScore, velScore, confluence],
          },
        ],
      },
    },
    {
      id: 'ta:gauges',
      label: 'SIGNAL GAUGES',
      input: {
        chartType: 'gauge',
        variant: 'grade',
        gaugeItems: [
          { name: 'Confluence', value: confluence, min: 0, max: 100, unit: '' },
          { name: 'RSI (14)', value: rsiScore, min: 0, max: 100, unit: '' },
          { name: 'Buy Flow', value: buyPressure, min: 0, max: 100, unit: '%' },
        ],
      },
    },
  ];

  const slipList: Array<Record<string, any>> = Array.isArray(parsed.slippageEstimates)
    ? parsed.slippageEstimates
    : [];
  if (slipList.length >= 3) {
    views.push({
      id: 'ta:slippage',
      label: 'SLIPPAGE CURVE',
      input: {
        chartType: 'area',
        variant: 'gradient',
        unit: '%',
        xAxisLabel: 'Swap Size (USD)',
        yAxisLabel: 'Est. Impact (%)',
        categories: slipList.map((s) => formatBadgeValue(Number(s.tradeSizeUsd || 0), 'USD')),
        series: [
          {
            name: 'Price Impact %',
            color: '#ff9429',
            data: slipList.map((s) => Number(Number(s.estimatedPriceImpactPct || 0).toFixed(3))),
          },
        ],
      },
    });
  }

  return buildMultiPerspectiveCard({
    title: `${asset} Quantitative TA Profile (${timeframe})`,
    subtitle: `${parsed.dex || 'Sui DEX'} • Spot ${formatBadgeValue(Number(parsed.spotPriceUsd || 0), 'USD')}`,
    source: `Sui TA Engine (${parsed.dex || 'DEX'})`,
    summaryStats: [
      { label: 'SPOT', value: formatBadgeValue(Number(parsed.spotPriceUsd || 0), 'USD'), tone: 'accent' },
      { label: 'RSI', value: String(rsiScore) },
      { label: 'BUY FLOW', value: `${buyPressure}%`, tone: buyPressure >= 50 ? 'positive' : 'negative' },
      { label: 'LIQ', value: formatBadgeValue(Number(liq?.liquidityUsd || 0), 'USD') },
    ],
    views,
  });
}

function synthesizeFromSuiTrades(parsed: Record<string, any>): EChartsVisualizationSpec | null {
  const trades: Array<Record<string, any>> = Array.isArray(parsed.trades) ? parsed.trades : [];
  if (trades.length < 3) return null;

  const asset = String(parsed.asset || 'SUI').toUpperCase();
  let whaleBuy = 0;
  let retailBuy = 0;
  let whaleSell = 0;
  let retailSell = 0;
  for (const tr of trades) {
    const usd = Math.max(0, Number(tr.usdValue ?? tr.volumeUsd ?? 0));
    const isBuy = String(tr.side || '').toUpperCase() === 'BUY';
    if (isBuy) {
      if (usd >= 1_000) whaleBuy += usd;
      else retailBuy += usd;
    } else {
      if (usd >= 1_000) whaleSell += usd;
      else retailSell += usd;
    }
  }
  const totalVol = whaleBuy + retailBuy + whaleSell + retailSell;
  if (totalVol <= 0) return null;

  const poolNode = `${asset} Pool`;
  const links = [
    ...(whaleBuy > 0 ? [{ source: 'Whale Buyers', target: 'Buy Tape', value: Number(whaleBuy.toFixed(2)) }] : []),
    ...(retailBuy > 0 ? [{ source: 'Retail Buyers', target: 'Buy Tape', value: Number(retailBuy.toFixed(2)) }] : []),
    ...(whaleBuy + retailBuy > 0 ? [{ source: 'Buy Tape', target: poolNode, value: Number((whaleBuy + retailBuy).toFixed(2)) }] : []),
    ...(whaleSell > 0 ? [{ source: poolNode, target: 'Whale Sellers', value: Number(whaleSell.toFixed(2)) }] : []),
    ...(retailSell > 0 ? [{ source: poolNode, target: 'Retail Sellers', value: Number(retailSell.toFixed(2)) }] : []),
  ];

  const views: Array<{ id: string; label: string; input: RenderDataVisualizationInput }> = [
    {
      id: 'flow:sankey',
      label: 'SANKEY',
      input: { chartType: 'sankey', unit: 'USD', links },
    },
    {
      id: 'flow:chord',
      label: 'CHORD',
      input: { chartType: 'chord', unit: 'USD', links },
    },
    {
      id: 'flow:bar',
      label: 'COHORTS',
      input: {
        chartType: 'bar',
        variant: 'vertical',
        unit: 'USD',
        items: [
          { name: 'Whale Buys', value: Number(whaleBuy.toFixed(2)), color: '#34d399' },
          { name: 'Retail Buys', value: Number(retailBuy.toFixed(2)), color: '#2dd4bf' },
          { name: 'Retail Sells', value: Number(retailSell.toFixed(2)), color: '#fb923c' },
          { name: 'Whale Sells', value: Number(whaleSell.toFixed(2)), color: '#fb7185' },
        ],
      },
    },
  ];

  const netFlow = whaleBuy + retailBuy - (whaleSell + retailSell);
  return buildMultiPerspectiveCard({
    title: `${asset} Live DEX Order Flow`,
    subtitle: `${trades.length} Recent Executed Swaps • Whale vs Retail Buy/Sell Tape`,
    source: 'Sui On-Chain Trade Tape',
    unit: 'USD',
    summaryStats: [
      { label: 'BUY VOL', value: formatBadgeValue(whaleBuy + retailBuy, 'USD'), tone: 'positive' },
      { label: 'SELL VOL', value: formatBadgeValue(whaleSell + retailSell, 'USD'), tone: 'negative' },
      {
        label: 'NET CVD',
        value: `${netFlow >= 0 ? '+' : ''}${formatBadgeValue(netFlow, 'USD')}`,
        tone: netFlow >= 0 ? 'positive' : 'negative',
      },
    ],
    views,
  });
}

function synthesizeFromDeepBookOrderbook(parsed: Record<string, any>): EChartsVisualizationSpec | null {
  const bids: Array<{ price: number; quantity: number }> = Array.isArray(parsed.bids) ? parsed.bids : [];
  const asks: Array<{ price: number; quantity: number }> = Array.isArray(parsed.asks) ? parsed.asks : [];
  if (bids.length + asks.length < 3) return null;

  const topBids = bids.slice(0, 6);
  const topAsks = asks.slice(0, 6);
  const funnelItems = [
    ...topBids.slice(0, 4).map((b, i) => ({
      name: `Bid L${i + 1} @ ${b.price}`,
      value: Number(Number(b.quantity || 0).toFixed(2)),
      color: '#34d399',
    })),
    ...topAsks.slice(0, 4).map((a, i) => ({
      name: `Ask L${i + 1} @ ${a.price}`,
      value: Number(Number(a.quantity || 0).toFixed(2)),
      color: '#fb7185',
    })),
  ];

  const depthBarItems = [
    ...[...topBids].reverse().map((b) => ({
      name: String(b.price),
      value: Number(Number(b.quantity || 0).toFixed(2)),
      color: '#34d399',
    })),
    ...topAsks.map((a) => ({
      name: String(a.price),
      value: Number(Number(a.quantity || 0).toFixed(2)),
      color: '#fb7185',
    })),
  ];

  return buildMultiPerspectiveCard({
    title: `${parsed.poolKey || 'DeepBook'} L2 Orderbook Depth`,
    subtitle: `Mid ${parsed.midPrice ?? '—'} • Spread ${parsed.spreadBps !== null && parsed.spreadBps !== undefined ? `${parsed.spreadBps} bps` : '—'}`,
    source: 'DeepBook V3 CLOB',
    unit: parsed.baseCoin || '',
    summaryStats: [
      ...(parsed.bestBid !== null && parsed.bestBid !== undefined
        ? [{ label: 'BEST BID', value: String(parsed.bestBid), tone: 'positive' as const }]
        : []),
      ...(parsed.bestAsk !== null && parsed.bestAsk !== undefined
        ? [{ label: 'BEST ASK', value: String(parsed.bestAsk), tone: 'negative' as const }]
        : []),
      ...(parsed.spreadBps !== null && parsed.spreadBps !== undefined
        ? [{ label: 'SPREAD', value: `${parsed.spreadBps} bps`, tone: 'accent' as const }]
        : []),
    ],
    views: [
      {
        id: 'book:bar',
        label: 'DEPTH BARS',
        input: {
          chartType: 'bar',
          variant: 'vertical',
          unit: parsed.baseCoin || '',
          xAxisLabel: 'Price Level',
          yAxisLabel: `Size (${parsed.baseCoin || 'Qty'})`,
          items: depthBarItems,
        },
      },
      {
        id: 'book:funnel',
        label: 'LIQUIDITY FUNNEL',
        input: {
          chartType: 'funnel',
          variant: 'descending',
          unit: parsed.baseCoin || '',
          items: funnelItems,
        },
      },
    ],
  });
}

function synthesizeFromYieldOpportunities(parsed: Record<string, any>): EChartsVisualizationSpec | null {
  const opps: Array<Record<string, any>> = Array.isArray(parsed.opportunities)
    ? parsed.opportunities
    : Array.isArray(parsed.data?.opportunities)
      ? parsed.data.opportunities
      : [];
  if (opps.length < 2) return null;

  const top = opps.slice(0, 10);
  const labels = top.map((o) => String(o.label || o.poolName || o.protocol || 'Vault').slice(0, 22));
  const apys = top.map((o) => Number(Number(o.apyPct ?? o.aprPct ?? o.estimatedApyPct ?? 0).toFixed(2)));
  const tvls = top.map((o) => Number((Number(o.tvlUsd ?? 0) / 1e6).toFixed(2)));
  const hasTvls = tvls.some((v) => v > 0);

  return buildMultiPerspectiveCard({
    title: 'Sui Yield & Liquidity Opportunities',
    subtitle: `${top.length} Live Vaults & Pools • APY % ${hasTvls ? 'vs TVL ($M)' : 'Comparison'}`,
    source: 'iWallet Yield Router',
    unit: '% APY',
    summaryStats: [
      { label: 'TOP APY', value: `${Math.max(...apys).toFixed(2)}%`, tone: 'positive' },
      { label: 'VENUES', value: String(top.length) },
    ],
    views: [
      ...(hasTvls
        ? [
            {
              id: 'yield:combo',
              label: 'APY vs TVL',
              input: {
                chartType: 'combo' as const,
                unit: '% APY',
                secondaryUnit: 'TVL ($M)',
                categories: labels,
                series: [
                  { name: 'APY (%)', type: 'bar' as const, yAxisIndex: 0, color: '#34d399', data: apys },
                  { name: 'TVL ($M)', type: 'line' as const, yAxisIndex: 1, color: '#38bdf8', data: tvls },
                ],
              },
            },
          ]
        : []),
      {
        id: 'yield:bar',
        label: 'APY RANK',
        input: {
          chartType: 'bar',
          variant: 'horizontal',
          unit: '%',
          items: labels.map((name, i) => ({ name, value: apys[i]! })),
        },
      },
      {
        id: 'yield:polar',
        label: 'POLAR',
        input: {
          chartType: 'bar',
          variant: 'polar',
          unit: '%',
          items: labels.map((name, i) => ({ name, value: apys[i]! })),
        },
      },
    ],
  });
}

function synthesizeFromSuiNfts(parsed: Record<string, any>): EChartsVisualizationSpec | null {
  const cols: Array<Record<string, any>> = Array.isArray(parsed.collections) ? parsed.collections : [];
  if (cols.length < 2) return null;
  const top = cols.slice(0, 12);

  const volItems = top.map((c) => ({
    name: String(c.name || c.slug || 'Collection').slice(0, 22),
    value: Math.max(0.01, Number(c.observedVolumeSui || c.salesCount || c.listingsCount || 0.01)),
  }));
  const floorItems = top
    .filter((c) => typeof c.lowestAskSui === 'number' && c.lowestAskSui > 0)
    .map((c) => ({
      name: String(c.name || c.slug || 'Collection').slice(0, 22),
      value: Number(c.lowestAskSui.toFixed(2)),
    }));

  return buildMultiPerspectiveCard({
    title: 'Sui NFT Collections Overview',
    subtitle: `${top.length} Active Collections • Volume & Floor Pricing`,
    source: String(parsed.dataSource || 'Sui Kiosk On-Chain'),
    unit: 'SUI',
    views: [
      {
        id: 'nft:treemap',
        label: 'VOLUME MAP',
        input: { chartType: 'treemap', unit: 'SUI', items: volItems },
      },
      ...(floorItems.length >= 2
        ? [
            {
              id: 'nft:floor',
              label: 'FLOORS',
              input: { chartType: 'bar' as const, variant: 'horizontal' as const, unit: 'SUI', items: floorItems },
            },
          ]
        : []),
      {
        id: 'nft:sunburst',
        label: 'SUNBURST',
        input: { chartType: 'sunburst', unit: 'SUI', items: volItems },
      },
    ],
  });
}

function synthesizeFromBulkPayoutList(parsed: Record<string, any>): EChartsVisualizationSpec | null {
  const items: Array<Record<string, any>> = Array.isArray(parsed.items) ? parsed.items : [];
  if (items.length < 2) return null;

  const links = items.slice(0, 20).map((it) => ({
    source: 'iWallet Vault',
    target: shortAddr(it.recipientDomain || it.recipient || it.recipientDisplay),
    value: Math.max(0.0001, parseLeadingNum(it.amount ?? it.amountFormatted)),
  }));
  const barItems = links.map((l) => ({ name: l.target, value: l.value }));

  return buildMultiPerspectiveCard({
    title: parsed.title || 'Atomic Bulk Payout Allocation',
    subtitle: `${items.length} Recipients • Single Atomic Sui PTB Split`,
    source: 'iWallet Bulk Payroll',
    views: [
      { id: 'payout:sankey', label: 'FLOW SANKEY', input: { chartType: 'sankey', links } },
      { id: 'payout:bar', label: 'AMOUNTS', input: { chartType: 'bar', variant: 'horizontal', items: barItems } },
      { id: 'payout:donut', label: 'SHARE %', input: { chartType: 'pie', variant: 'donut', items: barItems } },
    ],
  });
}

function synthesizeFromOnChainHistory(parsed: Record<string, any>): EChartsVisualizationSpec | null {
  const txs: Array<Record<string, any>> = Array.isArray(parsed.transactions) ? parsed.transactions : [];
  if (txs.length < 4) return null;

  const byDay = new Map<string, number>();
  const flowMap = new Map<string, { source: string; target: string; value: number }>();

  for (const tx of txs) {
    const rawTs = tx.timestampMs ?? tx.timestamp ?? tx.createdAt;
    const d = rawTs ? new Date(rawTs) : null;
    if (d && !Number.isNaN(d.getTime())) {
      const iso = d.toISOString().slice(0, 10);
      byDay.set(iso, (byDay.get(iso) || 0) + 1);
    }
    const amt = Math.abs(parseLeadingNum(tx.amount ?? tx.amountFormatted));
    if (amt > 0) {
      const dir = String(tx.direction || tx.type || '').toLowerCase();
      const peer = shortAddr(tx.counterparty || tx.recipient || tx.sender || tx.title || 'On-Chain');
      const isIn = dir.includes('in') || dir.includes('receive') || dir.includes('deposit');
      const source = isIn ? peer : 'My iWallet';
      const target = isIn ? 'My iWallet' : peer;
      const k = `${source}→${target}`;
      const prev = flowMap.get(k);
      if (prev) prev.value = Number((prev.value + amt).toFixed(4));
      else flowMap.set(k, { source, target, value: Number(amt.toFixed(4)) });
    }
  }

  const views: Array<{ id: string; label: string; input: RenderDataVisualizationInput }> = [];
  const links = [...flowMap.values()].slice(0, 14);
  if (links.length >= 2) {
    views.push({
      id: 'hist:sankey',
      label: 'CASHFLOW',
      input: { chartType: 'sankey', links },
    });
    views.push({
      id: 'hist:chord',
      label: 'CHORD',
      input: { chartType: 'chord', links },
    });
  }
  const calEntries = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  if (calEntries.length >= 2) {
    views.push({
      id: 'hist:calendar',
      label: 'CALENDAR',
      input: {
        chartType: 'calendar',
        unit: 'txs',
        calendar: {
          range: [calEntries[0]![0], calEntries[calEntries.length - 1]![0]],
          entries: calEntries,
        },
      },
    });
  }
  if (views.length === 0) return null;

  return buildMultiPerspectiveCard({
    title: 'iWallet Activity & Cashflow Telemetry',
    subtitle: `${txs.length} Verified On-Chain Transactions`,
    source: 'Sui On-Chain Ledger',
    views,
  });
}

function synthesizeFromPredictionMarkets(parsed: Record<string, any>): EChartsVisualizationSpec | null {
  const markets: Array<Record<string, any>> = Array.isArray(parsed.markets)
    ? parsed.markets
    : Array.isArray(parsed.data?.markets)
      ? parsed.data.markets
      : Array.isArray(parsed.predictionBoard?.markets)
        ? parsed.predictionBoard.markets
        : [];
  if (markets.length < 2) return null;

  const top = markets.slice(0, 8);
  const categories = top.map((m) => String(m.question || m.title || m.marketId || 'Market').slice(0, 32));
  const yesPct = top.map((m) => clamp(Math.round(Number(m.yesProbabilityPct ?? m.yesPct ?? 50)), 0, 100));
  const noPct = yesPct.map((y) => 100 - y);

  const views: Array<{ id: string; label: string; input: RenderDataVisualizationInput }> = [
    {
      id: 'pred:odds',
      label: 'Implied Odds',
      input: {
        chartType: 'bar',
        variant: 'horizontal',
        unit: '%',
        xAxisLabel: 'YES Probability (%)',
        items: top.map((m, idx) => ({
          name: categories[idx] || 'Market',
          value: yesPct[idx] ?? 50,
          color: (yesPct[idx] ?? 50) >= 50 ? '#248a3d' : '#0071e3',
        })),
      },
    },
    {
      id: 'pred:split',
      label: 'YES vs NO',
      input: {
        chartType: 'bar',
        variant: 'stacked',
        unit: '%',
        categories,
        series: [
          { name: 'YES %', stack: 'odds', color: '#248a3d', data: yesPct },
          { name: 'NO %', stack: 'odds', color: '#d70015', data: noPct },
        ],
      },
    },
  ];

  // Context-matched Opportunity Matrix: Liquidity ($K) vs Quantitative Grade Score (0-100), sized by 24h volume
  const bubblePoints: Array<[number, number, number, string]> = top
    .filter((m) => Number(m.liquidityUsd || 0) > 0 && Number(m.grading?.overallScore || 0) > 0)
    .map((m) => [
      Number((Number(m.liquidityUsd || 0) / 1_000).toFixed(1)),
      Number(m.grading?.overallScore ?? 50),
      Math.max(10, Math.round(Number(m.volume24hUsd || 10_000) / 1_000)),
      String(m.question || m.title || 'Bet').slice(0, 22),
    ]);
  if (bubblePoints.length >= 2) {
    views.push({
      id: 'pred:opportunity',
      label: 'Liquidity vs Score',
      input: {
        chartType: 'scatter',
        variant: 'bubble',
        xAxisLabel: 'Liquidity ($K)',
        yAxisLabel: 'Quant Score (/100)',
        scatterSeries: [{ name: 'Polymarket Bets', data: bubblePoints }],
      },
    });
  }

  // Context-matched 24h Odds Momentum when real 24h deltas exist
  const hasDeltas = top.some((m) => Math.abs(Number(m.change24hPct || 0)) >= 0.2);
  if (hasDeltas) {
    views.push({
      id: 'pred:momentum',
      label: '24h Shift',
      input: {
        chartType: 'bar',
        variant: 'horizontal',
        unit: '%',
        xAxisLabel: '24h Odds Shift (%)',
        items: top.map((m, idx) => ({
          name: categories[idx] || 'Market',
          value: Number(Number(m.change24hPct || 0).toFixed(1)),
        })),
      },
    });
  }

  const avgScore = Math.round(
    top.reduce((acc, m) => acc + Number(m.grading?.overallScore ?? 0), 0) / Math.max(1, top.length)
  );
  const totalVol = top.reduce((acc, m) => acc + Number(m.volume24hUsd ?? 0), 0);

  return buildMultiPerspectiveCard({
    title: 'Polymarket Betting Landscape',
    subtitle: `${top.length} live markets ranked by implied odds, liquidity & 6-factor score`,
    source: 'Polymarket · iWallet Quantitative Grading',
    unit: '%',
    summaryStats: [
      { label: 'Markets', value: String(top.length), tone: 'accent' },
      ...(avgScore > 0 ? [{ label: 'Avg Score', value: `${avgScore}/100`, tone: 'positive' as const }] : []),
      ...(totalVol > 0
        ? [
            {
              label: '24h Volume',
              value: totalVol >= 1_000_000 ? `$${(totalVol / 1_000_000).toFixed(1)}M` : `$${Math.round(totalVol / 1_000)}K`,
              tone: 'neutral' as const,
            },
          ]
        : []),
    ],
    views,
  });
}

function synthesizeFromFundingRates(parsed: Record<string, any>): EChartsVisualizationSpec | null {
  const rates: Array<Record<string, any>> = Array.isArray(parsed.rates)
    ? parsed.rates
    : Array.isArray(parsed.data?.rates)
      ? parsed.data.rates
      : [];
  if (rates.length === 0) return null;

  const top = rates.slice(0, 10);
  const formatVenueLabel = (r: Record<string, any>): string => {
    const rawVenue = String(r.protocolLabel || r.venue || r.protocol || 'Venue')
      .replace(/_/g, ' ')
      .replace(/\bperps\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    const shortVenue =
      /stellar/i.test(rawVenue) || String(r.chain || '').toLowerCase() === 'stellar'
        ? 'Stellar'
        : /aftermath/i.test(rawVenue)
          ? 'Aftermath'
          : /bluefin/i.test(rawVenue)
            ? 'Bluefin'
            : rawVenue.split(/\s+/)[0] || 'Venue';
    const sym = String(r.symbol || '')
      .trim()
      .replace(/-PERP$/i, '');
    return sym ? `${sym} · ${shortVenue}` : shortVenue;
  };

  const resolveAnnualizedPct = (r: Record<string, any>): number => {
    const explicitAnn = Number(r.annualizedFundingPct ?? r.aprPct);
    if (Number.isFinite(explicitAnn) && explicitAnn !== 0) {
      return Number(explicitAnn.toFixed(2));
    }
    const r8h = Number(r.fundingRate8hPct ?? r.fundingRatePct);
    if (Number.isFinite(r8h) && r8h !== 0) {
      return Number((r8h * 3 * 365).toFixed(2));
    }
    const r1h = Number(r.fundingRate1hPct);
    if (Number.isFinite(r1h) && r1h !== 0) {
      return Number((r1h * 24 * 365).toFixed(2));
    }
    const bps = Number(r.rateBps);
    if (Number.isFinite(bps) && bps !== 0) {
      return Number(((bps / 100) * 3 * 365).toFixed(2));
    }
    return 0;
  };

  const resolve8hBps = (r: Record<string, any>): number => {
    const r8h = Number(r.fundingRate8hPct ?? r.fundingRatePct);
    if (Number.isFinite(r8h) && r8h !== 0) {
      return Number((r8h * 100).toFixed(2));
    }
    const explicitAnn = Number(r.annualizedFundingPct ?? r.aprPct);
    if (Number.isFinite(explicitAnn) && explicitAnn !== 0) {
      return Number(((explicitAnn / (3 * 365)) * 100).toFixed(2));
    }
    const bps = Number(r.rateBps);
    return Number.isFinite(bps) ? Number(bps.toFixed(2)) : 0;
  };

  const chains = new Set(top.map((r) => String(r.chain || '').toLowerCase()).filter(Boolean));
  const sourceLabel =
    chains.size > 1
      ? 'Multi-Chain Perps Router'
      : chains.has('stellar')
        ? 'Stellar Perps Router'
        : 'Sui Perps Router';

  const annualizedItems = top.map((r) => ({
    name: formatVenueLabel(r),
    value: resolveAnnualizedPct(r),
  }));

  const bps8hItems = top.map((r) => ({
    name: formatVenueLabel(r),
    value: resolve8hBps(r),
  }));

  const oiItems = top
    .map((r) => ({
      name: formatVenueLabel(r),
      value: Number((Number(r.openInterestUsd || 0) / 1_000_000).toFixed(2)),
    }))
    .filter((item) => item.value > 0);

  const views: Array<{ id: string; label: string; input: RenderDataVisualizationInput }> = [
    {
      id: 'perps-funding:apr',
      label: 'ANNUALIZED APR',
      input: {
        chartType: 'bar',
        variant: 'horizontal',
        unit: '%',
        items: annualizedItems,
      },
    },
    {
      id: 'perps-funding:8h-bps',
      label: '8H RATE (BPS)',
      input: {
        chartType: 'bar',
        variant: 'horizontal',
        unit: 'bps',
        items: bps8hItems,
      },
    },
  ];

  if (oiItems.length > 0) {
    views.push({
      id: 'perps-funding:oi',
      label: 'OPEN INTEREST',
      input: {
        chartType: 'bar',
        variant: 'horizontal',
        unit: '$M',
        items: oiItems,
      },
    });
  }

  return buildMultiPerspectiveCard({
    title: 'Perpetuals Funding Rate Comparison',
    subtitle: `Annualized APR & 8h Funding Across ${top.length} ${top.length === 1 ? 'Venue' : 'Venues'}`,
    unit: '%',
    source: sourceLabel,
    views,
  });
}

// ---------------------------------------------------------------------------
// Solana + CoinGecko Autonomous Synthesizers
// ---------------------------------------------------------------------------

function synthesizeFromSolanaDueDiligence(parsed: Record<string, any>): EChartsVisualizationSpec | null {
  const token = parsed.token;
  if (!token || typeof token !== 'object') return null;
  const isSui = parsed.chain === 'sui';
  const chainLabel = isSui ? 'Sui' : 'Solana';

  const sym = String(token.symbol || 'TOKEN').toUpperCase();
  const riskScore = clamp(Math.round(Number(parsed.riskScore ?? 50)), 0, 100);
  const safetyScore = 100 - riskScore;
  const gtScore =
    typeof token.gtScore === 'number' && Number.isFinite(token.gtScore)
      ? clamp(Math.round(token.gtScore), 0, 100)
      : null;
  const top10Pct =
    typeof token.top10HolderPct === 'number' && Number.isFinite(token.top10HolderPct)
      ? clamp(Math.round(token.top10HolderPct), 0, 100)
      : null;

  const liqScore = clamp(
    Math.round(Math.log10(Math.max(10, Number(token.totalReserveUsd || 0))) * 13),
    5,
    100
  );
  const volScore = clamp(
    Math.round(Math.log10(Math.max(10, Number(token.volume24hUsd || 0))) * 12),
    5,
    100
  );
  const decentralizationScore = top10Pct !== null ? clamp(100 - top10Pct, 5, 100) : 60;
  const stabilityScore =
    typeof token.ohlcvVolatilityPct24h === 'number'
      ? clamp(Math.round(100 - token.ohlcvVolatilityPct24h * 1.5), 5, 100)
      : 65;

  const views: Array<{ id: string; label: string; input: RenderDataVisualizationInput }> = [
    {
      id: 'sol-dd:gauges',
      label: 'RISK GAUGES',
      input: {
        chartType: 'gauge',
        variant: 'grade',
        gaugeItems: [
          {
            name: 'Safety Score',
            value: safetyScore,
            min: 0,
            max: 100,
            unit: '/100',
            color: safetyScore >= 70 ? '#34d399' : safetyScore >= 40 ? '#facc15' : '#fb7185',
          },
          ...(gtScore !== null
            ? [{ name: 'GT Security', value: gtScore, min: 0, max: 100, unit: '/100' }]
            : []),
          ...(top10Pct !== null
            ? [
                {
                  name: 'Top-10 Share',
                  value: top10Pct,
                  min: 0,
                  max: 100,
                  unit: '%',
                  color: top10Pct <= 35 ? '#34d399' : top10Pct <= 60 ? '#facc15' : '#fb7185',
                },
              ]
            : []),
        ],
      },
    },
    {
      id: 'sol-dd:radar',
      label: 'AUDIT RADAR',
      input: {
        chartType: 'radar',
        unit: '/100',
        radarIndicators: [
          { name: 'Safety', max: 100 },
          { name: 'Liquidity', max: 100 },
          { name: 'Volume', max: 100 },
          { name: 'GT Score', max: 100 },
          { name: 'Distribution', max: 100 },
          { name: 'Stability', max: 100 },
        ],
        radarSeries: [
          {
            name: sym,
            values: [
              safetyScore,
              liqScore,
              volScore,
              gtScore ?? 55,
              decentralizationScore,
              stabilityScore,
            ],
          },
        ],
      },
    },
  ];

  const topPools: Array<Record<string, any>> = Array.isArray(token.topPools) ? token.topPools : [];
  if (topPools.length >= 2) {
    views.push({
      id: 'sol-dd:pools',
      label: 'TOP POOLS',
      input: {
        chartType: 'scatter',
        variant: 'bubble',
        unit: '$M',
        xAxisLabel: 'Liquidity ($M)',
        yAxisLabel: '24h Volume ($M)',
        scatterSeries: [
          {
            name: `${sym} Pools`,
            data: topPools.slice(0, 8).map((p) => [
              Number((Number(p.reserveUsd || 0) / 1e6).toFixed(3)),
              Number((Number(p.volume24hUsd || 0) / 1e6).toFixed(3)),
              Math.max(1, Number(p.buys24h || 0) + Number(p.sells24h || 0)),
              String(p.dex || p.name || 'Pool').slice(0, 16),
            ]),
          },
        ],
      },
    });
  }

  const topHolders: Array<Record<string, any>> = Array.isArray(token.topHolders) ? token.topHolders : [];
  if (topHolders.length >= 2) {
    const holderSum = topHolders.reduce((acc, h) => acc + Number(h.percentage || 0), 0);
    const restPct = Math.max(0, Number((100 - holderSum).toFixed(2)));
    views.push({
      id: 'sol-dd:holders',
      label: 'HOLDERS',
      input: {
        chartType: 'pie',
        variant: 'donut',
        unit: '%',
        items: [
          ...topHolders.slice(0, 7).map((h) => ({
            name: h.label ? String(h.label).slice(0, 18) : `#${h.rank} ${shortAddr(h.address)}`,
            value: Number(Number(h.percentage || 0).toFixed(2)),
          })),
          ...(restPct > 0.5 ? [{ name: 'Other Holders', value: restPct, color: '#475569' }] : []),
        ],
      },
    });
  }

  const peers: Array<Record<string, any>> = Array.isArray(token.categoryComparables?.peers)
    ? token.categoryComparables.peers
    : [];
  if (peers.length >= 2) {
    views.push({
      id: 'sol-dd:peers',
      label: 'COMPARABLES',
      input: {
        chartType: 'bar',
        variant: 'horizontal',
        unit: '%',
        xAxisLabel: '24h Change (%)',
        items: [
          { name: `${sym} (Target)`, value: Number((Number(token.priceChange24hPct) || 0).toFixed(2)), color: '#38bdf8' },
          ...peers.slice(0, 7).map((p) => ({
            name: String(p.symbol || p.name || 'Peer').toUpperCase(),
            value: Number((Number(p.priceChange24hPct) || 0).toFixed(2)),
          })),
        ],
      },
    });
  }

  const verdict = String(parsed.verdict || 'CAUTION');
  return buildMultiPerspectiveCard({
    title: `${sym} ${chainLabel} Due-Diligence Intelligence`,
    subtitle: `Verdict: ${verdict} • Risk ${riskScore}/100 • Price ${formatBadgeValue(Number(token.priceUsd || 0), 'USD')}`,
    source: isSui ? 'CoinGecko API + Sui RPC' : 'CoinGecko API + Solana RPC',
    summaryStats: [
      {
        label: 'VERDICT',
        value: verdict,
        tone: verdict === 'ALLOW' ? 'positive' : verdict === 'BLOCK' ? 'negative' : 'accent',
      },
      { label: 'SAFETY', value: `${safetyScore}/100` },
      ...(token.totalReserveUsd
        ? [{ label: 'LIQ', value: formatBadgeValue(Number(token.totalReserveUsd), 'USD') }]
        : []),
      ...(token.volume24hUsd
        ? [{ label: '24H VOL', value: formatBadgeValue(Number(token.volume24hUsd), 'USD') }]
        : []),
    ],
    views,
  });
}

function synthesizeFromSolanaPriceGuard(parsed: Record<string, any>): EChartsVisualizationSpec | null {
  const guard = parsed.guard && typeof parsed.guard === 'object' ? parsed.guard : parsed;
  const devBps = typeof guard.deviationBps === 'number' && Number.isFinite(guard.deviationBps) ? guard.deviationBps : null;
  const maxBps =
    typeof guard.maxAllowedDeviationBps === 'number' && guard.maxAllowedDeviationBps > 0
      ? guard.maxAllowedDeviationBps
      : 150;
  if (devBps === null && !guard.expectedOutputAtCoingecko) return null;

  const absDevPct = devBps !== null ? Number((Math.abs(devBps) / 100).toFixed(2)) : 0;
  const maxPct = Number((maxBps / 100).toFixed(2));
  const verdict = String(guard.verdict || 'ALLOW');

  const views: Array<{ id: string; label: string; input: RenderDataVisualizationInput }> = [
    {
      id: 'guard:gauge',
      label: 'SPREAD GAUGE',
      input: {
        chartType: 'gauge',
        variant: 'speedometer',
        gaugeItems: [
          {
            name: `Spread Gap (Cap ${maxPct}%)`,
            value: absDevPct,
            min: 0,
            max: Math.max(maxPct * 2, absDevPct * 1.25, 2),
            unit: '%',
            color: verdict === 'BLOCK' ? '#fb7185' : verdict === 'CAUTION' ? '#facc15' : '#34d399',
          },
        ],
      },
    },
  ];

  const expected = Number(guard.expectedOutputAtCoingecko);
  const quoted = Number(guard.quotedOutputAmount);
  if (Number.isFinite(expected) && expected > 0 && Number.isFinite(quoted) && quoted > 0) {
    views.push({
      id: 'guard:compare',
      label: 'BENCHMARK vs QUOTE',
      input: {
        chartType: 'bar',
        variant: 'vertical',
        unit: String(guard.outputSymbol || ''),
        items: [
          { name: 'CoinGecko Fair Value', value: Number(expected.toFixed(4)), color: '#34d399' },
          {
            name: `Quoted (${guard.quoteSource || 'DEX'})`,
            value: Number(quoted.toFixed(4)),
            color: verdict === 'BLOCK' ? '#fb7185' : '#38bdf8',
          },
        ],
      },
    });
  }

  const isSuiGuard = parsed.chain === 'sui' || guard.chain === 'sui';
  return buildMultiPerspectiveCard({
    title: `${isSuiGuard ? 'Sui' : 'Solana'} Price-Sanity Guard (${guard.inputSymbol || (isSuiGuard ? 'SUI' : 'SOL')} → ${guard.outputSymbol || 'OUT'})`,
    subtitle: `Verdict: ${verdict} • Deviation ${devBps !== null ? `${devBps} bps` : 'N/A'} vs Max ${maxBps} bps`,
    source: isSuiGuard ? 'CoinGecko API + Sui Aggregator' : 'CoinGecko API + Jupiter',
    summaryStats: [
      {
        label: 'VERDICT',
        value: verdict,
        tone: verdict === 'ALLOW' ? 'positive' : verdict === 'BLOCK' ? 'negative' : 'accent',
      },
      { label: 'DEVIATION', value: `${absDevPct}%` },
      { label: 'CAP', value: `${maxPct}%` },
    ],
    views,
  });
}

function synthesizeFromSolanaWhyMoved(parsed: Record<string, any>): EChartsVisualizationSpec | null {
  const sym = String(parsed.symbol || 'SOL').toUpperCase();
  const catMoves: Array<Record<string, any>> = Array.isArray(parsed.categoryMoves)
    ? parsed.categoryMoves
    : [];
  const tokenChange = typeof parsed.priceChange24hPct === 'number' ? parsed.priceChange24hPct : null;
  const buyPressure = typeof parsed.buyPressurePct === 'number' ? Math.round(parsed.buyPressurePct) : null;

  const views: Array<{ id: string; label: string; input: RenderDataVisualizationInput }> = [];
  if (catMoves.length >= 1 || tokenChange !== null) {
    const items = [
      ...(tokenChange !== null
        ? [{ name: `${sym} (24h)`, value: Number(tokenChange.toFixed(2)), color: tokenChange >= 0 ? '#34d399' : '#fb7185' }]
        : []),
      ...catMoves.slice(0, 8).map((c) => ({
        name: String(c.name || c.category || 'Category').slice(0, 22),
        value: Number(Number(c.marketCapChange24hPct ?? c.change24hPct ?? 0).toFixed(2)),
      })),
    ];
    if (items.length >= 2) {
      views.push({
        id: 'why:bar',
        label: 'SECTOR MOVES',
        input: { chartType: 'bar', variant: 'horizontal', unit: '%', xAxisLabel: '24h %', items },
      });
    }
  }
  if (buyPressure !== null) {
    views.push({
      id: 'why:gauge',
      label: 'ORDER FLOW',
      input: {
        chartType: 'gauge',
        variant: 'grade',
        gaugeItems: [
          { name: '24h Buy Pressure', value: clamp(buyPressure, 0, 100), min: 0, max: 100, unit: '%' },
        ],
      },
    });
  }
  if (views.length === 0) return null;

  return buildMultiPerspectiveCard({
    title: `Why ${sym} Moved — Sector & Flow Breakdown`,
    subtitle: `Spot ${formatBadgeValue(Number(parsed.priceUsd || 0), 'USD')} • 24h Vol ${formatBadgeValue(Number(parsed.volume24hUsd || 0), 'USD')}`,
    source: 'CoinGecko API',
    views,
  });
}

function synthesizeFromSolanaPoolScout(parsed: Record<string, any>): EChartsVisualizationSpec | null {
  const passed: Array<Record<string, any>> = Array.isArray(parsed.passedPools) ? parsed.passedPools : [];
  if (passed.length < 2) return null;

  const scatterPts = passed.slice(0, 12).map((p) => [
    Number((Number(p.reserveUsd || 0) / 1e6).toFixed(3)),
    Number((Number(p.volume24hUsd || 0) / 1e6).toFixed(3)),
    Math.max(10, Number(p.gtScore ?? p.txCount24h ?? 30)),
    String(p.name || 'Pool').slice(0, 18),
  ] as [number, number, number, string]);

  const barItems = passed.slice(0, 10).map((p) => ({
    name: String(p.name || 'Pool').slice(0, 20),
    value: Number((Number(p.volume24hUsd || 0) / 1e6).toFixed(3)),
  }));

  const isSuiScout = parsed.chain === 'sui';
  return buildMultiPerspectiveCard({
    title: isSuiScout ? 'Sui DEX Screened Pools' : 'Solana Megafilter Screened Pools',
    subtitle: `${passed.length} Passed Safety Screen (out of ${parsed.totalScanned ?? passed.length} scanned)`,
    source: isSuiScout ? 'CoinGecko Sui DEX Screener' : 'CoinGecko Megafilter',
    unit: '$M',
    summaryStats: [
      { label: 'PASSED', value: String(passed.length), tone: 'positive' },
      { label: 'REJECTED', value: String(parsed.rejectedCount ?? 0), tone: 'negative' },
    ],
    views: [
      {
        id: 'scout:bubble',
        label: 'LIQ vs VOL',
        input: {
          chartType: 'scatter',
          variant: 'bubble',
          unit: '$M',
          xAxisLabel: 'Liquidity ($M)',
          yAxisLabel: '24h Volume ($M)',
          scatterSeries: [{ name: 'Passed Pools', data: scatterPts }],
        },
      },
      {
        id: 'scout:bar',
        label: 'VOLUME RANK',
        input: { chartType: 'bar', variant: 'horizontal', unit: '$M', items: barItems },
      },
    ],
  });
}

function synthesizeFromSolanaTreasuryAudit(parsed: Record<string, any>): EChartsVisualizationSpec | null {
  const holdings: Array<Record<string, any>> = Array.isArray(parsed.holdings) ? parsed.holdings : [];
  const positiveHoldings = holdings.filter((h) => Number(h.valueUsd || 0) > 0 || Number(h.amount || 0) > 0);
  if (positiveHoldings.length === 0) return null;

  const hasUsd = positiveHoldings.some((h) => Number(h.valueUsd || 0) > 0);
  const allocItems = positiveHoldings.map((h) => ({
    name: String(h.symbol || 'TOKEN').toUpperCase(),
    value: hasUsd ? Number(Number(h.valueUsd || 0).toFixed(2)) : Number(Number(h.amount || 0).toFixed(4)),
  }));

  const views: Array<{ id: string; label: string; input: RenderDataVisualizationInput }> = [];
  if (allocItems.length >= 2) {
    views.push({
      id: 'treasury:donut',
      label: 'ALLOCATION',
      input: { chartType: 'pie', variant: 'donut', unit: hasUsd ? 'USD' : '', items: allocItems },
    });
    views.push({
      id: 'treasury:treemap',
      label: 'TREEMAP',
      input: { chartType: 'treemap', unit: hasUsd ? 'USD' : '', items: allocItems },
    });
  }

  views.push({
    id: 'treasury:gauges',
    label: 'POLICY HEALTH',
    input: {
      chartType: 'gauge',
      variant: 'ring',
      gaugeItems: [
        {
          name: 'Top Asset Share',
          value: clamp(Math.round(Number(parsed.maxSingleAssetPct || 0)), 0, 100),
          min: 0,
          max: 100,
          unit: '%',
          color: Number(parsed.maxSingleAssetPct || 0) > 65 ? '#fb7185' : '#34d399',
        },
        {
          name: 'Stablecoin Buffer',
          value: clamp(Math.round(Number(parsed.stablecoinPct || 0)), 0, 100),
          min: 0,
          max: 100,
          unit: '%',
          color: Number(parsed.stablecoinPct || 0) < 20 ? '#facc15' : '#34d399',
        },
      ],
    },
  });

  const isSuiTreasury = parsed.chain === 'sui';
  return buildMultiPerspectiveCard({
    title: isSuiTreasury ? 'Sui Treasury Risk & Allocation Audit' : 'Solana Treasury Risk & Allocation Audit',
    subtitle: `${parsed.network || parsed.cluster || (isSuiTreasury ? 'mainnet' : 'devnet')} • Total Value ${formatBadgeValue(Number(parsed.totalValueUsd || 0), 'USD')}`,
    source: isSuiTreasury ? 'Sui RPC + CoinGecko API' : 'Solana RPC + CoinGecko API',
    summaryStats: [
      { label: 'TOTAL', value: formatBadgeValue(Number(parsed.totalValueUsd || 0), 'USD'), tone: 'accent' },
      { label: 'STABLES', value: `${Number(parsed.stablecoinPct || 0)}%` },
      { label: 'TOP ASSET', value: `${Number(parsed.maxSingleAssetPct || 0)}%` },
    ],
    views,
  });
}

function synthesizeFromSolanaAtomicPtb(
  parsed: Record<string, any>
): EChartsVisualizationSpec | null {
  const legs = Array.isArray(parsed.legs) ? parsed.legs : [];
  if (legs.length === 0) return null;

  const nodes: Array<{ name: string }> = [
    { name: 'Authority Signer' },
    { name: 'Pinocchio Policy Guard' },
  ];
  const links: Array<{ source: string; target: string; value: number }> = [
    { source: 'Authority Signer', target: 'Pinocchio Policy Guard', value: 100 },
  ];

  let prevNode = 'Pinocchio Policy Guard';
  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i] || {};
    const kind = String(leg.kind || 'step').toUpperCase();
    const detail =
      leg.kind === 'jupiter_swap'
        ? `${leg.amountIn ?? ''} ${leg.inputToken ?? ''}→${leg.outputToken ?? ''}`.trim()
        : leg.kind === 'sol_transfer'
          ? `${leg.amountSol ?? ''} SOL`
          : leg.kind === 'spl_transfer'
            ? leg.piped
              ? `Piped (${leg.pipeKind || 'BalanceDelta'})`
              : 'SPL Transfer'
            : leg.kind === 'memo'
              ? 'Memo'
              : 'CPI';
    const label = `Step ${i + 1}: ${kind}${detail ? ` (${detail})` : ''}`;
    nodes.push({ name: label });
    links.push({ source: prevNode, target: label, value: Math.max(20, Math.round(100 / legs.length)) });
    prevNode = label;
  }

  const finalLabel =
    parsed.status === 'simulation_reverted'
      ? 'Atomic Revert (0 SOL Spent)'
      : 'Atomic Settlement';
  nodes.push({ name: finalLabel });
  links.push({ source: prevNode, target: finalLabel, value: 100 });

  const sim = parsed.simulation || {};
  const unitsConsumed = Number(sim.unitsConsumed || 0);
  const cuLimit = Number(sim.computeUnitLimit || 0);
  const priorityFee = Number(sim.priorityFeeMicroLamports || 0);
  const txVer = String(parsed.transactionVersion || 'v0').toUpperCase();

  const summaryStats: Array<{ label: string; value: string; tone?: 'positive' | 'negative' | 'accent' }> = [
    { label: 'STEPS', value: `${parsed.stepCount ?? legs.length} (${parsed.pipedStepCount ?? 0} piped)`, tone: 'accent' },
    { label: 'WIRE', value: `${txVer} ${parsed.wireByteLength ?? 0}/${parsed.maxWireBytes ?? 1232}B` },
  ];
  if (cuLimit > 0) {
    summaryStats.push({
      label: 'CU LIMIT',
      value: `${cuLimit.toLocaleString('en-US')} (+10%)`,
      tone: 'positive',
    });
  }
  if (priorityFee > 0) {
    summaryStats.push({
      label: 'PRIORITY FEE',
      value: `${priorityFee.toLocaleString('en-US')} µL/CU`,
    });
  }

  const views: Array<{ id: string; label: string; input: any }> = [
    {
      id: 'solptb:flow',
      label: 'ATOMIC FLOW',
      input: {
        chartType: 'sankey',
        nodes,
        links,
      },
    },
  ];

  if (unitsConsumed > 0 && cuLimit > 0) {
    views.push({
      id: 'solptb:cu',
      label: 'COMPUTE BUDGET',
      input: {
        chartType: 'bar',
        variant: 'horizontal',
        unit: 'CU',
        items: [
          { name: 'Simulated CU', value: unitsConsumed },
          { name: 'Optimized Limit (+10%)', value: cuLimit },
        ],
      },
    });
  }

  return buildMultiPerspectiveCard({
    title: 'Solana Atomic PTB Execution Pipeline',
    subtitle: `Pinocchio Router • ${parsed.cluster || 'devnet'} • ${parsed.status || 'simulated'}`,
    source: 'iWallet Solana PTB Router (Pinocchio)',
    summaryStats,
    views,
  });
}

function synthesizeFromSolanaZkVault(parsed: Record<string, any>): EChartsVisualizationSpec | null {
  const vault = parsed.vault;
  if (!vault || typeof vault !== 'object') return null;

  const dailyCap = Number(vault.dailyCapSol || 0);
  const spent = Number(vault.spentTodaySol || 0);
  const usedPct = dailyCap > 0 ? clamp(Math.round((spent / dailyCap) * 100), 0, 100) : 0;

  return buildEChartsVisualizationSpec({
    chartType: 'gauge',
    variant: 'ring',
    title: 'Solana Groth16 ZK Vault Telemetry',
    subtitle: `Treasury ${vault.treasuryBalanceSol ?? 0} SOL • Per-Tx Cap ${vault.maxTxSol ?? 0} SOL • Daily Cap ${dailyCap} SOL`,
    source: 'Solana ZK Vault PDA',
    gaugeItems: [
      {
        name: 'Daily Cap Used',
        value: usedPct,
        min: 0,
        max: 100,
        unit: '%',
        color: usedPct >= 80 ? '#fb7185' : usedPct >= 50 ? '#facc15' : '#34d399',
      },
    ],
    summaryStats: [
      { label: 'TREASURY', value: `${vault.treasuryBalanceSol ?? 0} SOL`, tone: 'accent' },
      { label: 'REMAINING', value: `${vault.remainingDailySol ?? 0} SOL`, tone: 'positive' },
      { label: 'STATUS', value: vault.paused ? 'PAUSED' : 'ACTIVE' },
    ],
  });
}

function synthesizeFromCoinGeckoMcp(
  parsed: Record<string, any>,
  stepArgs?: Record<string, any>
): EChartsVisualizationSpec | null {
  if (parsed?.status === 'recoverable_syntax_error') return null;

  // CoinGecko MCP `execute` wraps return value inside `{ parsed: { result: ... } }`
  const outer = parsed?.parsed && typeof parsed.parsed === 'object' ? parsed.parsed : parsed;
  const payload =
    outer && typeof outer === 'object' && !Array.isArray(outer) && 'result' in outer
      ? (outer as Record<string, any>).result
      : outer;
  if (!payload || typeof payload !== 'object') return null;

  const queryType = String(parsed.queryType || stepArgs?.queryType || '').trim();
  const assetHint =
    typeof stepArgs?.ids === 'string'
      ? stepArgs.ids.split(',')[0]?.trim().toUpperCase()
      : Array.isArray(stepArgs?.ids) && stepArgs.ids[0]
        ? String(stepArgs.ids[0]).trim().toUpperCase()
        : '';

  const views: Array<{ id: string; label: string; input: RenderDataVisualizationInput }> = [];
  let title = 'CoinGecko Live Cross-Chain Market Intelligence';
  let subtitle = 'Powered by CoinGecko Official MCP Server';
  const summaryStats: EChartsStatBadge[] = [];

  // 1. CoinGecko OHLC array: [[timestampMs, open, high, low, close], ...]
  if (
    Array.isArray(payload) &&
    payload.length >= 4 &&
    Array.isArray(payload[0]) &&
    payload[0].length === 5 &&
    typeof payload[0][0] === 'number'
  ) {
    const rows = payload.slice(-60) as Array<[number, number, number, number, number]>;
    const lastClose = rows[rows.length - 1]![4];
    const firstOpen = rows[0]![1];
    const pct = firstOpen > 0 ? ((lastClose - firstOpen) / firstOpen) * 100 : 0;
    return buildEChartsVisualizationSpec({
      chartType: 'candlestick',
      title: assetHint ? `${assetHint} Live OHLC Candlesticks` : 'CoinGecko Live OHLC Chart',
      subtitle: `${rows.length} Candles • CoinGecko Official MCP`,
      unit: 'USD',
      source: 'CoinGecko Official MCP',
      summaryStats: [
        { label: 'CLOSE', value: formatBadgeValue(lastClose, 'USD'), tone: 'accent' },
        {
          label: 'PERIOD',
          value: `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`,
          tone: pct >= 0 ? 'positive' : 'negative',
        },
      ],
      ohlc: {
        categories: rows.map((r) => new Date(r[0]).toISOString().slice(5, 16).replace('T', ' ')),
        // CoinGecko tuple is [ts, open, high, low, close] -> ECharts tuple is [open, close, low, high]
        candles: rows.map((r) => [r[1], r[4], r[3], r[2]]),
      },
    });
  }

  // 2. CoinGecko market_chart time series: { prices: [[ts, price], ...], total_volumes?: [...] }
  const mcPrices = Array.isArray((payload as any).prices)
    ? (payload as any).prices
    : Array.isArray((payload as any).market_chart?.prices)
      ? (payload as any).market_chart.prices
      : null;
  if (
    mcPrices &&
    mcPrices.length >= 4 &&
    Array.isArray(mcPrices[0]) &&
    typeof mcPrices[0][0] === 'number' &&
    typeof mcPrices[0][1] === 'number'
  ) {
    const stride = Math.max(1, Math.floor(mcPrices.length / 48));
    const sampled = mcPrices.filter((_: any, i: number) => i % stride === 0 || i === mcPrices.length - 1);
    const firstP = Number(sampled[0]![1]);
    const lastP = Number(sampled[sampled.length - 1]![1]);
    const pct = firstP > 0 ? ((lastP - firstP) / firstP) * 100 : 0;
    return buildEChartsVisualizationSpec({
      chartType: 'area',
      variant: 'gradient',
      title: assetHint ? `${assetHint} Historical Price Trend` : 'CoinGecko Historical Price Trend',
      subtitle: `${sampled.length} Data Points • CoinGecko Official MCP`,
      unit: 'USD',
      source: 'CoinGecko Official MCP',
      summaryStats: [
        { label: 'LATEST', value: formatBadgeValue(lastP, 'USD'), tone: 'accent' },
        {
          label: 'CHANGE',
          value: `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`,
          tone: pct >= 0 ? 'positive' : 'negative',
        },
      ],
      categories: sampled.map((pt: [number, number]) =>
        new Date(pt[0]).toISOString().slice(5, 16).replace('T', ' ')
      ),
      series: [{ name: 'Price (USD)', data: sampled.map((pt: [number, number]) => Number(pt[1])) }],
    });
  }

  // 3. Global market dominance (`market_cap_percentage`)
  const globalData =
    (payload as any).data?.market_cap_percentage
      ? (payload as any).data
      : (payload as any).global?.data?.market_cap_percentage
        ? (payload as any).global.data
        : (payload as any).market_cap_percentage
          ? (payload as any)
          : null;
  const domObj = globalData?.market_cap_percentage;
  if (domObj && typeof domObj === 'object' && !Array.isArray(domObj)) {
    const domItems = Object.entries(domObj)
      .filter(([, v]) => typeof v === 'number' && Number.isFinite(v) && v > 0)
      .map(([k, v]) => ({ name: k.toUpperCase(), value: Number(Number(v).toFixed(2)) }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 10);
    if (domItems.length >= 2) {
      title = 'Global Crypto Market Dominance';
      const totalMcapUsd = Number(globalData?.total_market_cap?.usd || 0);
      const totalVolUsd = Number(globalData?.total_volume?.usd || 0);
      const mcapChg24h = Number(globalData?.market_cap_change_percentage_24h_usd);
      const activeCoins = Number(globalData?.active_cryptocurrencies || 0);
      if (totalMcapUsd > 0) {
        summaryStats.push({ label: 'GLOBAL MCAP', value: formatBadgeValue(totalMcapUsd, 'USD'), tone: 'accent' });
      }
      if (Number.isFinite(mcapChg24h)) {
        summaryStats.push({
          label: '24H MCAP',
          value: `${mcapChg24h >= 0 ? '+' : ''}${mcapChg24h.toFixed(2)}%`,
          tone: mcapChg24h >= 0 ? 'positive' : 'negative',
        });
      }
      if (totalVolUsd > 0) {
        summaryStats.push({ label: '24H VOL', value: formatBadgeValue(totalVolUsd, 'USD') });
      }
      if (activeCoins > 0) {
        summaryStats.push({ label: 'COINS', value: activeCoins.toLocaleString('en-US') });
      }
      subtitle = activeCoins > 0
        ? `Live Global Dominance Across ${activeCoins.toLocaleString('en-US')} Cryptocurrencies`
        : 'Live Global Crypto Market Cap Share (%)';
      views.push({
        id: 'cg:dominance',
        label: 'DOMINANCE',
        input: { chartType: 'pie', variant: 'donut', unit: '%', items: domItems },
      });
      views.push({
        id: 'cg:dom-treemap',
        label: 'TREEMAP',
        input: { chartType: 'treemap', unit: '%', items: domItems },
      });
    }
  }

  // 4. Exchanges list (`trade_volume_24h_btc` + `trust_score`)
  if (
    Array.isArray(payload) &&
    payload.length >= 2 &&
    typeof (payload[0] as any)?.trade_volume_24h_btc === 'number'
  ) {
    const topEx = (payload as Array<Record<string, any>>).slice(0, 12);
    title = 'Top Crypto Exchanges by 24h Volume';
    subtitle = `${topEx.length} Exchanges • 24h Spot Volume (BTC) & Trust Score`;
    views.push({
      id: 'cg:ex-vol',
      label: '24H VOL (BTC)',
      input: {
        chartType: 'bar',
        variant: 'horizontal',
        unit: 'BTC',
        items: topEx.map((ex) => ({
          name: String(ex.name || ex.id || 'Exchange').slice(0, 20),
          value: Number(Number(ex.trade_volume_24h_btc || 0).toFixed(1)),
        })),
      },
    });
    views.push({
      id: 'cg:ex-trust',
      label: 'TRUST SCORE',
      input: {
        chartType: 'bar',
        variant: 'vertical',
        unit: '/10',
        items: topEx.map((ex) => ({
          name: String(ex.name || ex.id || 'Exchange').slice(0, 14),
          value: Number(ex.trust_score || 0),
        })),
      },
    });
  }

  // 5. Markets / Top Coins / Trending / Categories array
  const isTrendingPayload = !Array.isArray(payload) && Array.isArray((payload as any).coins);
  const rawArr = Array.isArray(payload)
    ? payload
    : Array.isArray((payload as any).markets)
      ? (payload as any).markets
      : isTrendingPayload
        ? (payload as any).coins.map((c: any) => c.item || c)
        : Array.isArray((payload as any).categories)
          ? (payload as any).categories
          : null;
  if (
    views.length === 0 &&
    rawArr &&
    rawArr.length >= 2 &&
    typeof rawArr[0] === 'object'
  ) {
    const top = rawArr.slice(0, 12);
    const isCategories = top.every((r: any) => typeof r.market_cap_change_24h === 'number' && !('current_price' in r));
    if (isTrendingPayload) {
      title = 'Trending Coins on CoinGecko';
      subtitle = `Top ${top.length} Trending Searches • 24h Momentum & Market Cap`;
    } else if (isCategories) {
      title = 'Top Crypto Market Sectors';
      subtitle = `${top.length} Categories by Market Cap & 24h Change`;
    } else if (queryType === 'compare_prices' || top.length <= 6) {
      const syms = top.map((r: any) => String(r.symbol || r.name || r.id || '').toUpperCase()).filter(Boolean);
      title = syms.length >= 2 ? `${syms.slice(0, 5).join(' / ')} — Market Comparison` : 'Cross-Chain Crypto Comparison';
      subtitle = `${top.length} Assets • Live 24h Performance, Multi-Horizon Momentum & Market Cap`;
    } else {
      title = `Top ${top.length} Cryptocurrencies by Market Cap`;
      subtitle = 'Live CoinGecko Market Cap, 24h Momentum & Volume';
    }

    const changeItems = top
      .map((r: any) => ({
        name: String(r.symbol || r.name || r.id || 'Asset').toUpperCase().slice(0, 18),
        value: Number(
          Number(
            r.price_change_percentage_24h ??
              r.market_cap_change_24h ??
              r.data?.price_change_percentage_24h?.usd ??
              NaN
          ).toFixed(2)
        ),
      }))
      .filter((it: any) => Number.isFinite(it.value));
    if (changeItems.length >= 2) {
      views.push({
        id: 'cg:movers',
        label: '24H MOVERS',
        input: { chartType: 'bar', variant: 'horizontal', unit: '%', xAxisLabel: '24h %', items: changeItems },
      });
      const best = [...changeItems].sort((a, b) => b.value - a.value)[0];
      if (best) {
        summaryStats.push({
          label: 'TOP 24H',
          value: `${best.name} ${best.value >= 0 ? '+' : ''}${best.value}%`,
          tone: best.value >= 0 ? 'positive' : 'negative',
        });
      }
    }

    // Multi-horizon momentum comparison (1h vs 24h vs 7d) when available from coins.markets.get!
    const hasMultiHorizon = top.some(
      (r: any) =>
        typeof r.price_change_percentage_1h_in_currency === 'number' &&
        typeof r.price_change_percentage_7d_in_currency === 'number'
    );
    if (hasMultiHorizon && top.length >= 2) {
      const slice = top.slice(0, 8);
      views.push({
        id: 'cg:horizons',
        label: '1H / 24H / 7D',
        input: {
          chartType: 'bar',
          variant: 'vertical',
          unit: '%',
          categories: slice.map((r: any) => String(r.symbol || r.name || r.id).toUpperCase().slice(0, 12)),
          series: [
            {
              name: '1h %',
              color: '#38bdf8',
              data: slice.map((r: any) => Number(Number(r.price_change_percentage_1h_in_currency ?? 0).toFixed(2))),
            },
            {
              name: '24h %',
              color: '#34d399',
              data: slice.map((r: any) => Number(Number(r.price_change_percentage_24h ?? 0).toFixed(2))),
            },
            {
              name: '7d %',
              color: '#a78bfa',
              data: slice.map((r: any) => Number(Number(r.price_change_percentage_7d_in_currency ?? 0).toFixed(2))),
            },
          ],
        },
      });
    }

    const mcapItems = top
      .map((r: any) => {
        const rawMcap =
          typeof r.market_cap === 'number'
            ? r.market_cap
            : parseLeadingNum(r.data?.market_cap);
        return {
          name: String(r.symbol || r.name || r.id || 'Asset').toUpperCase().slice(0, 18),
          rawUsd: rawMcap,
        };
      })
      .filter((it: any) => Number.isFinite(it.rawUsd) && it.rawUsd > 0);
    if (mcapItems.length >= 2) {
      const maxMcap = Math.max(...mcapItems.map((m: any) => m.rawUsd));
      const useBillions = maxMcap >= 1e9;
      const div = useBillions ? 1e9 : 1e6;
      const unit = useBillions ? '$B' : '$M';
      views.push({
        id: 'cg:mcap',
        label: `MCAP (${unit})`,
        input: {
          chartType: 'treemap',
          unit,
          items: mcapItems.map((m: any) => ({
            name: m.name,
            value: Number((m.rawUsd / div).toFixed(2)),
          })),
        },
      });
      const totalMcap = mcapItems.reduce((acc: number, m: any) => acc + m.rawUsd, 0);
      if (totalMcap > 0) {
        summaryStats.push({ label: 'COMBINED MCAP', value: formatBadgeValue(totalMcap, 'USD'), tone: 'accent' });
      }
    }

    const volScatter = top
      .map((r: any) => {
        const mcap = typeof r.market_cap === 'number' ? r.market_cap : parseLeadingNum(r.data?.market_cap);
        const vol = typeof r.total_volume === 'number' ? r.total_volume : typeof r.volume_24h === 'number' ? r.volume_24h : parseLeadingNum(r.data?.total_volume);
        const chg = Math.abs(
          Number(r.price_change_percentage_24h ?? r.market_cap_change_24h ?? r.data?.price_change_percentage_24h?.usd ?? 1)
        );
        return {
          name: String(r.symbol || r.name || r.id || 'Asset').toUpperCase().slice(0, 14),
          mcap,
          vol,
          chg: Math.max(0.5, chg),
        };
      })
      .filter((pt: any) => pt.mcap > 0 && pt.vol > 0);
    if (volScatter.length >= 2) {
      const maxM = Math.max(...volScatter.map((p: any) => p.mcap));
      const div = maxM >= 1e9 ? 1e9 : 1e6;
      const unit = maxM >= 1e9 ? '$B' : '$M';
      views.push({
        id: 'cg:mcap-vol',
        label: 'MCAP vs VOL',
        input: {
          chartType: 'scatter',
          variant: 'bubble',
          unit,
          xAxisLabel: `Market Cap (${unit})`,
          yAxisLabel: `24h Volume (${unit})`,
          scatterSeries: [
            {
              name: isCategories ? 'Sectors' : 'Assets',
              data: volScatter.map((p: any) => [
                Number((p.mcap / div).toFixed(3)),
                Number((p.vol / div).toFixed(3)),
                Number(p.chg.toFixed(2)),
                p.name,
              ] as [number, number, number, string]),
            },
          ],
        },
      });
    }
  }

  // 6. Simple prices map: `{ bitcoin: { usd: ..., usd_24h_change: ... }, ... }` (top-level or under `.prices`)
  const priceMap =
    !Array.isArray(payload) && (payload as any).prices && typeof (payload as any).prices === 'object' && !Array.isArray((payload as any).prices)
      ? (payload as any).prices
      : !Array.isArray(payload)
        ? payload
        : null;
  if (priceMap && typeof priceMap === 'object') {
    const entries = Object.entries(priceMap).filter(
      ([, v]) => v && typeof v === 'object' && !Array.isArray(v) && typeof (v as any).usd === 'number'
    ) as Array<[string, Record<string, any>]>;
    if (entries.length >= 2) {
      const hasChanges = entries.some(([, v]) => typeof v.usd_24h_change === 'number');
      if (hasChanges) {
        views.push({
          id: 'cg:price-change',
          label: '24H CHANGE %',
          input: {
            chartType: 'bar',
            variant: 'horizontal',
            unit: '%',
            items: entries.slice(0, 12).map(([k, v]) => ({
              name: k.toUpperCase().slice(0, 16),
              value: Number(Number(v.usd_24h_change ?? 0).toFixed(2)),
            })),
          },
        });
      }
      views.push({
        id: 'cg:spot-usd',
        label: 'SPOT USD',
        input: {
          chartType: 'bar',
          variant: 'vertical',
          unit: 'USD',
          items: entries.slice(0, 12).map(([k, v]) => ({
            name: k.toUpperCase().slice(0, 16),
            value: Number(v.usd),
          })),
        },
      });
    }
  }

  if (views.length === 0) return null;

  return buildMultiPerspectiveCard({
    title,
    subtitle,
    source: 'CoinGecko Official MCP',
    ...(summaryStats.length > 0 ? { summaryStats } : {}),
    views,
  });
}

// ---------------------------------------------------------------------------
// Public Entrypoint: Autonomous Data-Driven Visualization Synthesizer
// ---------------------------------------------------------------------------

/**
 * Automatically inspects structured tool execution outputs from ANY conversation turn
 * and synthesizes the ideal, multi-perspective Apache ECharts 6 visualization(s)
 * WITHOUT requiring the user to explicitly name a chart type or ask for a diagram.
 *
 * Restraint guarantees:
 * - Never duplicates when the turn already produced an explicit chart (`existingCharts.length > 0`).
 * - Never attaches visuals for trivial / mutating / empty responses.
 * - Caps auto-synthesized visuals to at most 2 per turn and executes in <2ms in-process.
 */
export function autoSynthesizeVisualizationsFromSteps(
  steps: ReadonlyArray<ToolExecutionStep>,
  existingCharts: ReadonlyArray<ChatChartSpec>,
  userInput?: string
): EChartsVisualizationSpec[] {
  if (existingCharts.length > 0 || !Array.isArray(steps) || steps.length === 0) {
    return [];
  }

  const out: EChartsVisualizationSpec[] = [];
  const seenTools = new Set<string>();

  // Pre-collect multi-token `analyze_sui_market` calls and multi-chain `get_funding_rates` calls
  // so comparative or multi-chain turns synthesize ONE unified diagram instead of only the first call.
  const suiTaParsedList: Array<Record<string, any>> = [];
  const mergedPerpRates: Array<Record<string, any>> = [];
  const seenPerpRateKeys = new Set<string>();
  for (const step of steps) {
    if (!step?.result) continue;
    if (step.tool === 'analyze_sui_market') {
      try {
        const p = JSON.parse(step.result);
        if (p && typeof p === 'object' && p.ok !== false && !p.error) {
          suiTaParsedList.push(p);
        }
      } catch {
        // ignore non-JSON
      }
    } else if (step.tool === 'get_funding_rates') {
      try {
        const p = JSON.parse(step.result);
        const rates = Array.isArray(p?.rates)
          ? p.rates
          : Array.isArray(p?.data?.rates)
            ? p.data.rates
            : [];
        for (const r of rates) {
          const rk = `${r?.protocol}:${r?.chain}:${r?.symbol}`;
          if (seenPerpRateKeys.has(rk)) continue;
          seenPerpRateKeys.add(rk);
          mergedPerpRates.push(r);
        }
      } catch {
        // ignore non-JSON
      }
    }
  }

  for (const step of steps) {
    if (out.length >= 2) break;
    if (!step?.result || seenTools.has(step.tool)) continue;

    let parsed: any;
    try {
      parsed = JSON.parse(step.result);
    } catch {
      continue;
    }
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.ok === false ||
      parsed.error ||
      parsed.status === 'recoverable_syntax_error'
    ) {
      continue;
    }

    let synthesized: EChartsVisualizationSpec | null = null;
    try {
      switch (step.tool) {
        case 'get_agent_wallet_assets':
        case 'get_wallet_balance':
          synthesized = synthesizeFromWalletAssets(parsed, userInput);
          break;
        case 'monitor_sui_market':
          synthesized = synthesizeFromSuiMarketMonitor(parsed);
          break;
        case 'analyze_sui_market':
          synthesized =
            suiTaParsedList.length >= 2
              ? synthesizeFromMultiSuiMarketAnalysis(suiTaParsedList) ||
                synthesizeFromSuiMarketAnalysis(parsed)
              : synthesizeFromSuiMarketAnalysis(parsed);
          break;
        case 'inspect_sui_trades':
          synthesized = synthesizeFromSuiTrades(parsed);
          break;
        case 'get_deepbook_orderbook':
          synthesized = synthesizeFromDeepBookOrderbook(parsed);
          break;
        case 'list_yield_opportunities':
          synthesized = synthesizeFromYieldOpportunities(parsed);
          break;
        case 'monitor_sui_nfts':
          synthesized = synthesizeFromSuiNfts(parsed);
          break;
        case 'manage_bulk_payout_list':
          synthesized = synthesizeFromBulkPayoutList(parsed);
          break;
        case 'get_iwallet_onchain_history':
          synthesized = synthesizeFromOnChainHistory(parsed);
          break;
        case 'list_prediction_markets':
          synthesized = synthesizeFromPredictionMarkets(parsed);
          break;
        case 'get_funding_rates':
          synthesized = synthesizeFromFundingRates(
            mergedPerpRates.length > 0 ? { ...parsed, rates: mergedPerpRates } : parsed
          );
          break;
        case 'sui_token_due_diligence':
          synthesized = synthesizeFromSolanaDueDiligence(parsed);
          break;
        case 'sui_price_guard':
          synthesized = synthesizeFromSolanaPriceGuard(parsed);
          break;
        case 'sui_why_moved':
          synthesized = synthesizeFromSolanaWhyMoved(parsed);
          break;
        case 'sui_pool_scout':
          synthesized = synthesizeFromSolanaPoolScout(parsed);
          break;
        case 'sui_treasury_audit':
          synthesized = synthesizeFromSolanaTreasuryAudit(parsed);
          break;
        case 'coingecko_mcp_execute':
          synthesized = synthesizeFromCoinGeckoMcp(parsed, step.args);
          break;
        default:
          break;
      }
    } catch {
      synthesized = null;
    }

    if (synthesized) {
      seenTools.add(step.tool);
      out.push(synthesized);
    }
  }

  return out;
}
