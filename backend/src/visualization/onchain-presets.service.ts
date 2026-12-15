import type { AuthUser } from '../auth/user-context.js';
import { getRecentAssetTransfers } from '../db.js';
import { getDeepBookOrderBook } from '../deepbook/deepbook.service.js';
import { findIWalletAgentStrict, getAgentPortfolio } from '../index.js';
import {
  analyzeSuiMarket,
  inspectSuiTrades,
  monitorSuiMarket,
  type AnalysisTimeframe,
  type MarketFetchFn,
} from '../market/sui-market-intel.js';
import { monitorSuiNfts, type SuiNftIntelDeps } from '../market/sui-nft-intel.js';
import { fetchRealtimeSuiPrice } from '../price/sui-price.js';
import { yieldProtocolRouterSingleton } from '../router/yield-router.service.js';
import {
  buildEChartsVisualizationSpec,
  formatBadgeValue,
} from './echarts-diagram.engine.js';
import type {
  EChartsDiagramType,
  EChartsDiagramVariant,
  EChartsVisualizationSpec,
  OnChainVisualizationPreset,
  RenderDataVisualizationInput,
} from './echarts-diagram.types.js';

export interface OnChainPresetDeps {
  fetchFn?: MarketFetchFn;
  nftDeps?: SuiNftIntelDeps;
  getPortfolioFn?: (owner: string) => Promise<Record<string, any>>;
  findAgentFn?: typeof findIWalletAgentStrict;
  getSuiPriceFn?: typeof fetchRealtimeSuiPrice;
  getTransfersFn?: typeof getRecentAssetTransfers;
  getOrderBookFn?: typeof getDeepBookOrderBook;
  listYieldFn?: (args: { asset?: string }) => Promise<Record<string, any>>;
}

function parseLeadingNumber(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const m = String(raw ?? '').replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : 0;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function shortAddr(addr: string): string {
  const s = String(addr || '').trim();
  if (s.length <= 14) return s || 'Unknown';
  return `${s.slice(0, 6)}…${s.slice(-4)}`;
}

/**
 * Hydrates any live on-chain iWallet/Sui preset into a complete Apache ECharts 6 visualization spec.
 * If the user requested an explicit `chartType` or `variant` override alongside `preset`, the engine
 * honors that override while feeding it the live on-chain dataset.
 */
export async function buildOnChainPresetVisualization(
  preset: OnChainVisualizationPreset,
  input: RenderDataVisualizationInput,
  user: AuthUser,
  deps?: OnChainPresetDeps
): Promise<EChartsVisualizationSpec> {
  const explicitType: EChartsDiagramType | undefined =
    input.chartType && input.chartType !== 'auto' ? input.chartType : undefined;
  const explicitVariant: EChartsDiagramVariant | undefined = input.variant;
  const asset = (input.asset || 'SUI').trim().replace(/^\$/, '').toUpperCase() || 'SUI';
  const timeframe: AnalysisTimeframe = input.timeframe || '1h';
  const limit = Math.max(4, Math.min(20, Number(input.limit || 10)));

  switch (preset) {
    case 'portfolio_allocation': {
      const findAgent = deps?.findAgentFn ?? findIWalletAgentStrict;
      const getPortfolio = deps?.getPortfolioFn ?? getAgentPortfolio;
      const getSuiPrice = deps?.getSuiPriceFn ?? fetchRealtimeSuiPrice;

      const activeAgent = await findAgent(user.agentId || user.address || user.gmail, undefined, {
        requireSpendCredentials: false,
      }).catch(() => null);
      const ownerKey = activeAgent?.identity_id || user.agentId || user.address || user.gmail;
      const [portfolio, suiQuote] = await Promise.all([
        getPortfolio(ownerKey),
        getSuiPrice({ currency: 'USD' }).catch(() => null),
      ]);

      const suiUsd = Number((suiQuote as any)?.priceUsd || (suiQuote as any)?.usd || 0);
      const suiQty = parseLeadingNumber(portfolio?.sui?.formattedBalance ?? portfolio?.sui?.balance);
      const usdcQty = parseLeadingNumber(portfolio?.usdc?.formattedBalance ?? portfolio?.usdc?.balance);
      const items: Array<{ name: string; value: number; category: string }> = [];

      if (suiQty > 0) {
        items.push({
          name: 'SUI',
          value: suiUsd > 0 ? Number((suiQty * suiUsd).toFixed(2)) : Number(suiQty.toFixed(4)),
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
      const tokens: Array<Record<string, any>> = Array.isArray(portfolio?.tokens)
        ? portfolio.tokens
        : [];
      for (const t of tokens) {
        const sym = String(t.symbol || t.name || 'TOKEN').toUpperCase();
        if (sym === 'SUI' || sym === 'USDC') continue;
        const qty = parseLeadingNumber(t.formattedBalance ?? t.balanceHuman ?? t.balance);
        const usd = parseLeadingNumber(t.usdValue ?? t.valueUsd);
        const val = usd > 0 ? usd : qty;
        if (val > 0) {
          items.push({ name: sym, value: Number(val.toFixed(4)), category: 'Tokens' });
        }
      }

      if (items.length === 0) {
        items.push({ name: 'SUI (Empty Vault)', value: 0.0001, category: 'Native Gas' });
      }

      const unit = suiUsd > 0 ? 'USD' : 'UNITS';
      return buildEChartsVisualizationSpec({
        ...input,
        chartType: explicitType || 'pie',
        variant: explicitVariant || (explicitType ? undefined : 'donut'),
        title: input.title || 'iWallet Portfolio Allocation',
        subtitle:
          input.subtitle ||
          `${portfolio?.suinsName || shortAddr(ownerKey)} • Live IIdentityV2 Staged Balances`,
        unit,
        source: 'iWallet IIdentityV2 On-Chain',
        preset,
        items,
      });
    }

    case 'defi_tvl_treemap': {
      const market = await monitorSuiMarket({
        category: 'defi_tvl',
        limit,
        fetchFn: deps?.fetchFn,
      });
      const protocols = (market.topDefiProtocols || []).slice(0, limit);
      const byCategory = new Map<string, Array<{ name: string; value: number }>>();
      for (const p of protocols) {
        const cat = p.category || 'DeFi';
        const list = byCategory.get(cat) || [];
        list.push({
          name: p.name,
          value: Number((p.tvlUsd / 1_000_000).toFixed(2)),
        });
        byCategory.set(cat, list);
      }

      return buildEChartsVisualizationSpec({
        ...input,
        chartType: explicitType || 'treemap',
        variant: explicitVariant,
        title: input.title || 'Sui DeFi Ecosystem TVL Map',
        subtitle:
          input.subtitle ||
          `Top ${protocols.length} Sui Protocols • Total Chain TVL ${formatBadgeValue(market.marketPulse?.suiChainTvlUsd || 0, 'USD')}`,
        unit: '$M',
        source: 'DeFiLlama Live',
        preset,
        tree: {
          name: 'Sui DeFi TVL ($M)',
          children: [...byCategory.entries()].map(([cat, children]) => ({
            name: cat,
            children,
          })),
        },
        items: protocols.map((p) => ({
          name: p.name,
          value: Number((p.tvlUsd / 1_000_000).toFixed(2)),
          category: p.category || 'DeFi',
        })),
      });
    }

    case 'market_movers_bar': {
      const market = await monitorSuiMarket({
        category: 'trending',
        limit,
        fetchFn: deps?.fetchFn,
      });
      const pools = (market.pools || []).slice(0, limit);
      return buildEChartsVisualizationSpec({
        ...input,
        chartType: explicitType || 'bar',
        variant: explicitVariant || (explicitType ? undefined : 'horizontal'),
        title: input.title || 'Sui DEX Market Movers (24h %)',
        subtitle: input.subtitle || `Top ${pools.length} Live Sui DEX Pairs • 24h Price Change`,
        unit: '%',
        xAxisLabel: '24h Change (%)',
        source: 'GeckoTerminal Sui DEX',
        preset,
        items: pools.map((p) => ({
          name: p.pairName.slice(0, 22),
          value: Number((p.change24hPct ?? 0).toFixed(2)),
          category: p.dex,
        })),
      });
    }

    case 'pool_liquidity_scatter': {
      const market = await monitorSuiMarket({
        category: 'top_volume',
        limit,
        fetchFn: deps?.fetchFn,
      });
      const pools = (market.pools || []).slice(0, limit);
      const byDex = new Map<string, Array<[number, number, number, string]>>();
      for (const p of pools) {
        const dex = (p.dex || 'DEX').toUpperCase();
        const arr = byDex.get(dex) || [];
        arr.push([
          Number((p.liquidityUsd / 1_000_000).toFixed(3)),
          Number((p.volume24hUsd / 1_000_000).toFixed(3)),
          Math.max(0.1, Math.abs(p.change24hPct ?? 1)),
          p.baseSymbol || p.pairName.slice(0, 14),
        ]);
        byDex.set(dex, arr);
      }

      return buildEChartsVisualizationSpec({
        ...input,
        chartType: explicitType || 'scatter',
        variant: explicitVariant || (explicitType ? undefined : 'bubble'),
        title: input.title || 'Sui DEX Liquidity vs 24h Volume',
        subtitle: input.subtitle || 'X = Pool Liquidity ($M) • Y = 24h Volume ($M) • Bubble = |24h Δ%|',
        unit: '$M',
        xAxisLabel: 'Liquidity ($M)',
        yAxisLabel: '24h Volume ($M)',
        source: 'GeckoTerminal Sui DEX',
        preset,
        scatterSeries: [...byDex.entries()].map(([name, data]) => ({ name, data })),
      });
    }

    case 'token_ta_radar': {
      const analysis = await analyzeSuiMarket({
        asset,
        timeframe,
        fetchFn: deps?.fetchFn,
      });
      const ta = analysis.technicalAnalysis;
      const liq = (analysis as any).liquidityAndOrderFlow || {};
      const trendScore =
        ta?.trendAlignment === 'BULLISH_STACK'
          ? 86
          : ta?.trendAlignment === 'CONSOLIDATING'
            ? 55
            : 28;
      const rsiScore = ta?.rsi14 !== null && ta?.rsi14 !== undefined ? clamp(ta.rsi14, 0, 100) : 50;
      const orderFlowScore =
        typeof liq.buyPressure24hPct === 'number' ? clamp(liq.buyPressure24hPct, 0, 100) : 50;
      const liqUsd = Number(liq.liquidityUsd || 0);
      const liquidityScore = clamp(Math.round(Math.log10(Math.max(10, liqUsd)) * 13), 10, 100);
      const vtl = Number(liq.volumeToLiquidityRatio || 0);
      const velocityScore = clamp(Math.round(vtl * 45), 10, 100);
      const confluenceScore = clamp(
        Math.round((((ta as any)?.confluenceScore ?? 0) + 100) / 2),
        0,
        100
      );

      return buildEChartsVisualizationSpec({
        ...input,
        chartType: explicitType || 'radar',
        variant: explicitVariant,
        title: input.title || `${analysis.asset || asset} Quantitative Factor Radar`,
        subtitle:
          input.subtitle ||
          `${analysis.dex || 'Sui DEX'} (${timeframe}) • Spot ${formatBadgeValue(analysis.spotPriceUsd || 0, 'USD')}`,
        unit: '/100',
        source: `Sui TA Engine (${analysis.dex || 'DEX'})`,
        preset,
        radarIndicators: [
          { name: 'Trend', max: 100 },
          { name: 'RSI Momentum', max: 100 },
          { name: 'Buy Pressure', max: 100 },
          { name: 'Liquidity', max: 100 },
          { name: 'Vol Velocity', max: 100 },
          { name: 'Confluence', max: 100 },
        ],
        radarSeries: [
          {
            name: analysis.asset || asset,
            values: [
              trendScore,
              Math.round(rsiScore),
              Math.round(orderFlowScore),
              liquidityScore,
              velocityScore,
              confluenceScore,
            ],
          },
        ],
      });
    }

    case 'token_risk_gauge': {
      const analysis = await analyzeSuiMarket({
        asset,
        timeframe,
        fetchFn: deps?.fetchFn,
      });
      const ta = analysis.technicalAnalysis as any;
      const liq = (analysis as any).liquidityAndOrderFlow || {};
      const confluence = clamp(Math.round(((ta?.confluenceScore ?? 0) + 100) / 2), 0, 100);
      const rsi = ta?.rsi14 !== null && ta?.rsi14 !== undefined ? Math.round(ta.rsi14) : 50;
      const buyPressure =
        typeof liq.buyPressure24hPct === 'number' ? Math.round(liq.buyPressure24hPct) : 50;

      return buildEChartsVisualizationSpec({
        ...input,
        chartType: explicitType || 'gauge',
        variant: explicitVariant || (explicitType ? undefined : 'grade'),
        title: input.title || `${analysis.asset || asset} Signal & Risk Gauges`,
        subtitle:
          input.subtitle ||
          `${analysis.dex || 'Sui DEX'} (${timeframe}) • Spot ${formatBadgeValue(analysis.spotPriceUsd || 0, 'USD')}`,
        unit: '',
        source: 'Sui TA Engine',
        preset,
        gaugeItems: [
          { name: 'Confluence', value: confluence, min: 0, max: 100, unit: '' },
          { name: 'RSI (14)', value: rsi, min: 0, max: 100, unit: '' },
          { name: 'Buy Flow', value: buyPressure, min: 0, max: 100, unit: '%' },
        ],
      });
    }

    case 'order_flow_sankey': {
      const tape = await inspectSuiTrades({
        asset,
        limit: 30,
        fetchFn: deps?.fetchFn,
      });
      const trades: Array<Record<string, any>> = Array.isArray((tape as any).trades)
        ? (tape as any).trades
        : [];
      let whaleBuy = 0;
      let retailBuy = 0;
      let whaleSell = 0;
      let retailSell = 0;
      for (const tr of trades) {
        const usd = Math.max(0, Number(tr.usdValue ?? tr.volumeUsd ?? 0));
        const isBuy = String(tr.side || '').toUpperCase() === 'BUY';
        const isWhale = usd >= 1_000;
        if (isBuy) {
          if (isWhale) whaleBuy += usd;
          else retailBuy += usd;
        } else {
          if (isWhale) whaleSell += usd;
          else retailSell += usd;
        }
      }
      const poolLabel = `${asset} Pool`;
      const links = [
        ...(whaleBuy > 0 ? [{ source: 'Whale Buyers', target: 'Buy Pressure', value: Number(whaleBuy.toFixed(2)) }] : []),
        ...(retailBuy > 0 ? [{ source: 'Retail Buyers', target: 'Buy Pressure', value: Number(retailBuy.toFixed(2)) }] : []),
        ...(whaleBuy + retailBuy > 0
          ? [{ source: 'Buy Pressure', target: poolLabel, value: Number((whaleBuy + retailBuy).toFixed(2)) }]
          : []),
        ...(whaleSell > 0 ? [{ source: poolLabel, target: 'Whale Sellers', value: Number(whaleSell.toFixed(2)) }] : []),
        ...(retailSell > 0 ? [{ source: poolLabel, target: 'Retail Sellers', value: Number(retailSell.toFixed(2)) }] : []),
      ];

      return buildEChartsVisualizationSpec({
        ...input,
        chartType: explicitType || 'sankey',
        variant: explicitVariant,
        title: input.title || `${asset} On-Chain DEX Order Flow`,
        subtitle:
          input.subtitle ||
          `Executed Swap Flow (${trades.length} recent trades) • Whale vs Retail Buy/Sell`,
        unit: 'USD',
        source: 'Sui DEX Trade Tape',
        preset,
        links:
          links.length > 0
            ? links
            : [
                { source: 'Buy Orders', target: poolLabel, value: 1 },
                { source: poolLabel, target: 'Sell Orders', value: 1 },
              ],
      });
    }

    case 'orderbook_funnel': {
      const getOrderBook = deps?.getOrderBookFn ?? getDeepBookOrderBook;
      const book = await getOrderBook({
        baseAsset: asset === 'USDC' ? 'SUI' : asset,
        quoteAsset: 'DBUSDC',
        ticks: 6,
      });
      const bidItems = (book.bids || []).slice(0, 5).map((b, i) => ({
        name: `Bid L${i + 1} @ ${b.price}`,
        value: Number(b.quantity.toFixed(2)),
        color: '#34d399',
      }));
      const askItems = (book.asks || []).slice(0, 5).map((a, i) => ({
        name: `Ask L${i + 1} @ ${a.price}`,
        value: Number(a.quantity.toFixed(2)),
        color: '#fb7185',
      }));
      const combined = [...bidItems, ...askItems];

      return buildEChartsVisualizationSpec({
        ...input,
        chartType: explicitType || 'funnel',
        variant: explicitVariant || (explicitType ? undefined : 'descending'),
        title: input.title || `${book.poolKey} DeepBook L2 Liquidity Depth`,
        subtitle:
          input.subtitle ||
          `Mid ${book.midPrice ?? '—'} • Spread ${book.spreadBps !== null ? `${book.spreadBps} bps` : '—'}`,
        unit: book.baseCoin,
        source: 'DeepBook V3 CLOB',
        preset,
        items: combined.length > 0 ? combined : [{ name: 'No Resting Orders', value: 1 }],
      });
    }

    case 'vault_cashflow_sankey': {
      const getTransfers = deps?.getTransfersFn ?? getRecentAssetTransfers;
      const rows = await getTransfers(40, user.agentId || user.address);
      const linksMap = new Map<string, { source: string; target: string; value: number }>();
      const vaultLabel = user.agentName ? `@${user.agentName}` : 'My iWallet';

      for (const r of rows || []) {
        const amt = Math.abs(parseLeadingNumber((r as any).amount_human ?? (r as any).amount ?? 0));
        if (amt <= 0) continue;
        const sym = String((r as any).asset_symbol || (r as any).asset || 'SUI').toUpperCase();
        const dir = String((r as any).direction || '').toLowerCase();
        const peer = shortAddr(
          String((r as any).recipient_suins || (r as any).recipient || (r as any).sender || 'Counterparty')
        );
        const source = dir === 'in' || dir === 'receive' ? `${peer} (${sym})` : vaultLabel;
        const target = dir === 'in' || dir === 'receive' ? vaultLabel : `${peer} (${sym})`;
        const key = `${source}→${target}`;
        const prev = linksMap.get(key);
        if (prev) prev.value = Number((prev.value + amt).toFixed(4));
        else linksMap.set(key, { source, target, value: Number(amt.toFixed(4)) });
      }

      const links = [...linksMap.values()].slice(0, 16);
      return buildEChartsVisualizationSpec({
        ...input,
        chartType: explicitType || 'sankey',
        variant: explicitVariant,
        title: input.title || 'iWallet Vault Cashflow Diagram',
        subtitle: input.subtitle || `${links.length} Recent Inflow & Outflow Corridors`,
        source: 'iWallet Transfer Ledger',
        preset,
        links:
          links.length > 0
            ? links
            : [{ source: 'External Deposits', target: vaultLabel, value: 1 }],
      });
    }

    case 'vault_activity_calendar': {
      const getTransfers = deps?.getTransfersFn ?? getRecentAssetTransfers;
      const rows = await getTransfers(120, user.agentId || user.address);
      const byDay = new Map<string, number>();
      for (const r of rows || []) {
        const rawTs = (r as any).created_at ?? (r as any).timestamp;
        const d = rawTs ? new Date(rawTs) : new Date();
        if (Number.isNaN(d.getTime())) continue;
        const key = d.toISOString().slice(0, 10);
        byDay.set(key, (byDay.get(key) || 0) + 1);
      }
      const todayIso = new Date().toISOString().slice(0, 10);
      const startIso = new Date(Date.now() - 120 * 86_400_000).toISOString().slice(0, 10);
      const entries: Array<[string, number]> =
        byDay.size > 0
          ? [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0]))
          : [[todayIso, 0]];

      return buildEChartsVisualizationSpec({
        ...input,
        chartType: explicitType || 'calendar',
        variant: explicitVariant,
        title: input.title || 'iWallet On-Chain Activity Calendar',
        subtitle: input.subtitle || 'Daily Transaction Count Heatmap (Last 120 Days)',
        unit: 'txs',
        source: 'iWallet Transfer Ledger',
        preset,
        calendar: {
          range: [startIso, todayIso],
          entries,
        },
      });
    }

    case 'nft_collections_treemap': {
      const nftRes = await monitorSuiNfts({
        sortBy: 'volume',
        limit,
        deps: deps?.nftDeps,
      });
      const cols: Array<Record<string, any>> = Array.isArray((nftRes as any).collections)
        ? (nftRes as any).collections
        : [];
      const items = cols.slice(0, limit).map((c) => ({
        name: String(c.name || c.slug || 'Collection').slice(0, 26),
        value: Math.max(
          0.01,
          Number(c.observedVolumeSui || c.salesCount || c.listingsCount || 0.01)
        ),
      }));

      return buildEChartsVisualizationSpec({
        ...input,
        chartType: explicitType || 'treemap',
        variant: explicitVariant,
        title: input.title || 'Sui NFT Collections Volume Map',
        subtitle: input.subtitle || `Top ${items.length} Active Sui Kiosk Collections (SUI Volume)`,
        unit: 'SUI',
        source: (nftRes as any).dataSource || 'Sui Kiosk On-Chain',
        preset,
        items: items.length > 0 ? items : [{ name: 'No Active Sales', value: 1 }],
      });
    }

    case 'yield_apy_comparison': {
      const listYield =
        deps?.listYieldFn ?? ((a: { asset?: string }) => yieldProtocolRouterSingleton.listOpportunities(a));
      const yieldRes = await listYield({ asset: input.asset });
      const opps: Array<Record<string, any>> = Array.isArray((yieldRes as any).opportunities)
        ? (yieldRes as any).opportunities
        : [];
      const top = opps.slice(0, limit);
      return buildEChartsVisualizationSpec({
        ...input,
        chartType: explicitType || 'combo',
        variant: explicitVariant,
        title: input.title || `Sui Yield & LP APY vs TVL${input.asset ? ` (${asset})` : ''}`,
        subtitle: input.subtitle || `Live Protocol Yields Across ${top.length} Sui Venues`,
        unit: '% APY',
        secondaryUnit: 'TVL ($M)',
        source: 'iWallet Yield Protocol Router',
        preset,
        categories: top.map((o) => String(o.label || o.poolName || o.protocol || 'Vault').slice(0, 22)),
        series: [
          {
            name: 'Est. APY (%)',
            type: 'bar',
            yAxisIndex: 0,
            color: '#34d399',
            data: top.map((o) => Number(o.apyPct ?? o.aprPct ?? o.estimatedApyPct ?? 0)),
          },
          {
            name: 'TVL ($M)',
            type: 'line',
            yAxisIndex: 1,
            color: '#38bdf8',
            data: top.map((o) =>
              Number(((Number(o.tvlUsd ?? 0)) / 1_000_000).toFixed(2))
            ),
          },
        ],
      });
    }
  }
}
