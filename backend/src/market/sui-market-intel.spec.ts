import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeSuiMarket,
  clearSuiMarketCacheForTests,
  computeAtr,
  computeBollingerBands,
  computeEmaSeries,
  computeMacd,
  computePivotLevels,
  computeSma,
  computeTechnicalIndicators,
  computeVwap,
  computeWilderRsi,
  estimatePoolPriceImpactPct,
  inspectSuiTrades,
  monitorSuiMarket,
  type MarketFetchFn,
  type OhlcvCandle,
} from './sui-market-intel.js';
import { clearSuiPriceCacheForTests } from '../price/sui-price.js';
import {
  executeAnalyzeSuiMarket,
  executeInspectSuiTrades,
  executeMonitorSuiMarket,
} from '../mcp/tools/market-intel.tool.js';

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeTrendingCandles(count = 60, start = 1.0, step = 0.02): OhlcvCandle[] {
  const out: OhlcvCandle[] = [];
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i / 3) * 0.015;
    const close = Number((start + i * step + wave).toFixed(4));
    const open = Number((close - step * 0.6).toFixed(4));
    const high = Number((Math.max(open, close) + 0.02).toFixed(4));
    const low = Number((Math.min(open, close) - 0.015).toFixed(4));
    out.push({
      timestampSec: 1_760_000_000 + i * 3600,
      open,
      high,
      low,
      close,
      volume: 15_000 + i * 500,
    });
  }
  return out;
}

describe('Sui Ecosystem Market Monitor, Quantitative TA & Trade Tape (sui-market-intel)', () => {
  beforeEach(() => {
    clearSuiMarketCacheForTests();
    clearSuiPriceCacheForTests();
  });

  it('computes accurate SMA, EMA, Wilder RSI-14, MACD, Bollinger Bands, ATR, VWAP, Pivots, and slippage', () => {
    const candles = makeTrendingCandles(60, 1.0, 0.025);
    const closes = candles.map((c) => c.close);

    const sma10 = computeSma(closes, 10);
    assert.ok(sma10 !== null && sma10 > 2.0);

    const ema9 = computeEmaSeries(closes, 9);
    const ema21 = computeEmaSeries(closes, 21);
    assert.ok(ema9[ema9.length - 1]! > ema21[ema21.length - 1]!);

    const rsi = computeWilderRsi(closes, 14);
    assert.ok(rsi !== null && rsi > 65 && rsi <= 100);

    const macd = computeMacd(closes, 12, 26, 9);
    assert.ok(macd !== null && macd.macd > 0);

    const bb = computeBollingerBands(closes, 20, 2);
    assert.ok(bb !== null && bb.upper > bb.middle && bb.middle > bb.lower);

    // Squeeze detection on flat series
    const flatCloses = Array.from({ length: 25 }, (_, i) => 2.0 + (i % 2 === 0 ? 0.002 : -0.002));
    const flatBb = computeBollingerBands(flatCloses, 20, 2);
    assert.equal(flatBb?.isSqueeze, true);

    const atr = computeAtr(candles, 14);
    assert.ok(atr !== null && atr.atr > 0 && atr.suggestedLongStop < closes[closes.length - 1]!);

    const vwap = computeVwap(candles);
    assert.ok(vwap !== null && vwap > 1.0);

    const pivots = computePivotLevels(candles);
    assert.ok(pivots !== null && pivots.resistance1 > pivots.pivot && pivots.pivot > pivots.support1);

    const impactSmall = estimatePoolPriceImpactPct(100, 500_000, 0.25);
    const impactLarge = estimatePoolPriceImpactPct(50_000, 500_000, 0.25);
    assert.ok(impactLarge > impactSmall);

    const fullTa = computeTechnicalIndicators(candles);
    assert.equal(fullTa.trendAlignment, 'BULLISH_STACK');
    assert.ok(fullTa.confluenceScore > 0);
  });

  it('monitors Sui DEX pools, DeFiLlama Sui TVL, and falls back to DexScreener when GeckoTerminal fails', async () => {
    const mockFetch: MarketFetchFn = async (url) => {
      if (url.includes('hermes.pyth.network')) {
        return jsonRes({
          parsed: [{ price: { price: '350000000', conf: '100000', expo: -8, publish_time: 1_760_000_000 } }],
        });
      }
      if (url.includes('geckoterminal.com')) {
        return jsonRes({ error: 'rate limited' }, 429);
      }
      if (url.includes('dexscreener.com')) {
        return jsonRes({
          pairs: [
            {
              chainId: 'sui',
              dexId: 'cetus',
              pairAddress: '0xpool_cetus_1',
              baseToken: { symbol: 'CETUS', address: '0x6864::cetus::CETUS' },
              quoteToken: { symbol: 'SUI', address: '0x2::sui::SUI' },
              priceUsd: '0.24',
              priceNative: '0.068',
              priceChange: { h1: 2.4, h24: 14.5 },
              volume: { h1: 12_000, h24: 480_000 },
              liquidity: { usd: 920_000 },
              txns: { h1: { buys: 40, sells: 18 }, h24: { buys: 900, sells: 500 } },
            },
            {
              chainId: 'sui',
              dexId: 'deepbook',
              pairAddress: '0xpool_deep_2',
              baseToken: { symbol: 'DEEP', address: '0xdeeb::deep::DEEP' },
              quoteToken: { symbol: 'USDC', address: '0xdba3::usdc::USDC' },
              priceUsd: '0.18',
              priceNative: '0.051',
              priceChange: { h1: -1.1, h24: -4.2 },
              volume: { h1: 9_000, h24: 310_000 },
              liquidity: { usd: 1_100_000 },
              txns: { h1: { buys: 20, sells: 30 }, h24: { buys: 420, sells: 510 } },
            },
            {
              chainId: 'solana',
              dexId: 'raydium',
              pairAddress: 'IgnoreNonSuiPair',
              priceUsd: '1.0',
            },
          ],
        });
      }
      if (url.includes('api.llama.fi/v2/chains')) {
        return jsonRes([{ name: 'Sui', tvl: 1_850_000_000 }]);
      }
      if (url.includes('api.llama.fi/protocols')) {
        return jsonRes([
          {
            name: 'Suilend',
            slug: 'suilend',
            category: 'Lending',
            chains: ['Sui'],
            chainTvls: { Sui: 620_000_000 },
            change_1d: 3.4,
            change_7d: 11.2,
          },
          {
            name: 'Cetus AMM',
            slug: 'cetus-amm',
            category: 'Dexs',
            chains: ['Sui'],
            chainTvls: { Sui: 240_000_000 },
            change_1d: 1.8,
            change_7d: 6.5,
          },
        ]);
      }
      return jsonRes({}, 404);
    };

    const gainersView = await monitorSuiMarket({
      category: 'gainers',
      fetchFn: mockFetch,
      getLaunchedTokensFn: async () => [],
    });

    assert.equal(gainersView.suiSpot?.priceUsd, 3.5);
    assert.equal(gainersView.marketPulse.suiChainTvlUsd, 1_850_000_000);
    assert.equal(gainersView.pools.length, 2);
    assert.equal(gainersView.pools[0]!.baseSymbol, 'CETUS');
    assert.equal(gainersView.topDefiProtocols[0]!.name, 'Suilend');

    const mcpRes = await executeMonitorSuiMarket({ category: 'overview' }, { fetchFn: mockFetch });
    assert.equal(mcpRes.isError, undefined);
  });

  it('analyzes both Sui DEX pools (OHLCV + Liquidity) and local iWallet BondingCurveTunnels', async () => {
    const candles = makeTrendingCandles(55, 0.15, 0.003);
    const ohlcvList = candles.map((c) => [c.timestampSec, c.open, c.high, c.low, c.close, c.volume]);

    const mockFetch: MarketFetchFn = async (url) => {
      if (url.includes('hermes.pyth.network')) {
        return jsonRes({
          parsed: [{ price: { price: '320000000', conf: '100000', expo: -8, publish_time: 1_760_000_000 } }],
        });
      }
      if (url.includes('/search/pools') && url.includes('CETUS')) {
        return jsonRes({
          data: [
            {
              attributes: {
                address: '0x2e041f3fd93646dcc877f783c1f2b7fa62d30271bdef1f21ef002cebf857bded',
                pool_name: 'CETUS / SUI',
                pool_fee_percentage: '0.25',
                base_token_price_usd: '0.315',
                base_token_price_native_currency: '0.098',
                reserve_in_usd: '650000',
                price_change_percentage: { m5: '0.4', h1: '2.1', h6: '5.5', h24: '12.4' },
                volume_usd: { h1: '18500', h24: '390000' },
                transactions: { h1: { buys: 80, sells: 40 }, h24: { buys: 1200, sells: 700, unique_traders: 210 } },
              },
              relationships: {
                base_token: { data: { id: 'sui-network_0x6864::cetus::CETUS' } },
                quote_token: { data: { id: 'sui-network_0x2::sui::SUI' } },
                dex: { data: { id: 'cetus' } },
              },
            },
          ],
        });
      }
      if (url.includes('/ohlcv/hour')) {
        return jsonRes({ data: { attributes: { ohlcv_list: ohlcvList } } });
      }
      return jsonRes({ data: [] }, 200);
    };

    const dexAnalysis = await analyzeSuiMarket({
      asset: 'CETUS',
      timeframe: '1h',
      tradeSizeUsd: 2_500,
      fetchFn: mockFetch,
    });
    assert.equal(dexAnalysis.venueType, 'SUI_DEX_POOL');
    assert.equal(dexAnalysis.asset, 'CETUS');
    assert.equal(dexAnalysis.liquidityAndOrderFlow.liquidityHealth, 'DEEP_INSTITUTIONAL');
    assert.ok(dexAnalysis.technicalAnalysis.rsi14 !== null);
    assert.ok(dexAnalysis.slippageEstimates.some((s) => s.tradeSizeUsd === 2_500));

    // Local BondingCurveTunnel fallback when symbol is a newly launched curve token
    const curveAnalysis = await analyzeSuiMarket({
      asset: '$GOLDMAN',
      fetchFn: mockFetch,
      getLatestTokenFn: async () => ({
        id: 1,
        creator_address: '0x11',
        token_symbol: 'GOLDMAN',
        token_name: 'Goldman Agent Coin',
        coin_type: '0xabc::goldman::GOLDMAN',
        treasury_cap_id: '0x22',
        tunnel_object_id: '0x33',
        policy_object_id: '0x44',
        graduation_vault_id: null,
        cetus_pool_id: null,
        position_nft_id: null,
        last_token_coin_id: null,
        status: 'ACTIVE_TUNNEL',
        publish_digest: 'Pub1',
        tunnel_digest: 'Tun1',
        created_at: new Date().toISOString(),
      }),
      getTunnelTradesFn: async () => [
        {
          id: 1,
          tunnel_object_id: '0x33',
          token_symbol: 'GOLDMAN',
          side: 'BUY',
          sui_amount_mist: '50000000000',
          token_amount_raw: '333333333333333',
          reserve_sui_mist: '150000000000', // 150 SUI = 30% to 500 SUI graduation
          reserve_token_raw: '666666666666667',
          price_sui: 0.000225,
          tx_digest: 'Trade1',
          trader: '0x99',
          created_at: new Date().toISOString(),
        },
      ],
    });
    assert.equal(curveAnalysis.venueType, 'IWALLET_BONDING_CURVE');
    assert.equal(curveAnalysis.graduationProgressPct, 30);

    const toolRes = await executeAnalyzeSuiMarket({ asset: 'CETUS', timeframe: '1h' }, { fetchFn: mockFetch });
    assert.equal(toolRes.isError, undefined);
  });

  it('inspects executed Sui DEX trades, filters whales, and computes CVD net order flow + top makers', async () => {
    const whaleAddr = '0x' + 'aa'.repeat(32);
    const retailAddr = '0x' + 'bb'.repeat(32);

    const mockFetch: MarketFetchFn = async (url) => {
      if (url.includes('/search/pools')) {
        return jsonRes({
          data: [
            {
              attributes: {
                address: '0xpool_sui_usdc',
                pool_name: 'SUI / USDC',
                base_token_price_usd: '3.40',
                reserve_in_usd: '5000000',
              },
              relationships: { dex: { data: { id: 'cetus' } } },
            },
          ],
        });
      }
      if (url.includes('/trades')) {
        return jsonRes({
          data: [
            {
              attributes: {
                block_number: 347310001,
                block_timestamp: '2026-11-20T15:00:00Z',
                tx_hash: 'WhaleBuyTx1',
                tx_from_address: whaleAddr,
                kind: 'buy',
                from_token_amount: '6800',
                to_token_amount: '2000',
                price_to_in_usd: '3.40',
                volume_in_usd: '6800',
              },
            },
            {
              attributes: {
                block_number: 347310002,
                block_timestamp: '2026-11-20T15:01:00Z',
                tx_hash: 'WhaleBuyTx2',
                tx_from_address: whaleAddr,
                kind: 'buy',
                from_token_amount: '3400',
                to_token_amount: '1000',
                price_to_in_usd: '3.40',
                volume_in_usd: '3400',
              },
            },
            {
              attributes: {
                block_number: 347310003,
                block_timestamp: '2026-11-20T15:02:00Z',
                tx_hash: 'RetailSellTx',
                tx_from_address: retailAddr,
                kind: 'sell',
                from_token_amount: '100',
                to_token_amount: '340',
                price_from_in_usd: '3.40',
                volume_in_usd: '340',
              },
            },
          ],
        });
      }
      return jsonRes({}, 404);
    };

    const fullTape = await inspectSuiTrades({
      asset: 'SUI',
      whaleThresholdUsd: 1_000,
      fetchFn: mockFetch,
    });
    assert.equal(fullTape.tapeSummary.buyCount, 2);
    assert.equal(fullTape.tapeSummary.sellCount, 1);
    assert.equal(fullTape.tapeSummary.buyVolumeUsd, 10_200);
    assert.equal(fullTape.tapeSummary.sellVolumeUsd, 340);
    assert.equal(fullTape.tapeSummary.netFlowUsd, 9_860);
    assert.equal(fullTape.tapeSummary.flowBias, 'NET_ACCUMULATION');
    assert.equal(fullTape.tapeSummary.whaleTradesCount, 2);
    assert.equal(fullTape.topTraders[0]!.traderAddress, whaleAddr);
    assert.equal(fullTape.topTraders[0]!.tradeCount, 2);

    // Whale-only filter (`minUsdValue: 5000`)
    const whalesOnly = await executeInspectSuiTrades(
      { asset: 'SUI', minUsdValue: 5_000 },
      { fetchFn: mockFetch }
    );
    const parsedWhales = JSON.parse(whalesOnly.content[0]!.text);
    assert.equal(parsedWhales.trades.length, 1);
    assert.equal(parsedWhales.trades[0].txDigest, 'WhaleBuyTx1');
  });
});
