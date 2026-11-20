import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  clearSuiPriceCacheForTests,
  fetchRealtimeSuiPrice,
  formatFiatValue,
  normalizeQuoteCurrency,
  type PriceFetchFn,
} from './sui-price.js';
import { executeGetSuiPrice } from '../mcp/tools/price.tool.js';
import type { AuthUser } from '../auth/user-context.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const TEST_USER: AuthUser = {
  sub: 'alice@example.com',
  kind: 'user',
  method: 'google',
  address: '0x' + '11'.repeat(32),
  gmail: 'alice@example.com',
  agentId: '0x' + 'aa'.repeat(32),
  agentName: 'alice_agent',
};

describe('Real-Time SUI Price Engine & MCP Tool (sui-price)', () => {
  beforeEach(() => {
    clearSuiPriceCacheForTests();
  });

  it('normalizes currency aliases and formats fiat values cleanly', () => {
    assert.equal(normalizeQuoteCurrency('$'), 'USD');
    assert.equal(normalizeQuoteCurrency('naira'), 'NGN');
    assert.equal(normalizeQuoteCurrency('₦'), 'NGN');
    assert.equal(normalizeQuoteCurrency('euros'), 'EUR');
    assert.equal(normalizeQuoteCurrency('£'), 'GBP');
    assert.equal(normalizeQuoteCurrency('usdc'), 'USD');
    assert.equal(normalizeQuoteCurrency('cad'), 'CAD');
    assert.match(formatFiatValue(3.45, 'USD'), /\$3\.45/);
  });

  it('aggregates Pyth Hermes v2 spot oracle + Coinbase 24h stats + CoinGecko market cap', async () => {
    const mockFetch: PriceFetchFn = async (url) => {
      if (url.includes('hermes.pyth.network')) {
        return jsonResponse({
          parsed: [
            {
              id: '23d7315113f5b1d3ba7a83604c44b94d79f4fd69af77f804fc7f920a6dc65744',
              price: {
                price: '348250000',
                conf: '180000',
                expo: -8,
                publish_time: 1_760_000_000,
              },
              ema_price: {
                price: '346100000',
                expo: -8,
              },
            },
          ],
        });
      }
      if (url.includes('exchange.coinbase.com')) {
        return jsonResponse({
          open: '3.2500',
          high: '3.5900',
          low: '3.1800',
          last: '3.4800',
          volume: '14250000.5',
        });
      }
      if (url.includes('api.coingecko.com')) {
        return jsonResponse({
          sui: {
            usd: 3.479,
            usd_24h_change: 7.15,
            usd_24h_vol: 895_000_000,
            usd_market_cap: 11_200_000_000,
            last_updated_at: 1_760_000_000,
          },
        });
      }
      return jsonResponse({}, 404);
    };

    const quote = await fetchRealtimeSuiPrice({
      currency: 'USD',
      suiAmount: 20,
      fiatAmount: 100,
      fetchFn: mockFetch,
    });

    assert.equal(quote.symbol, 'SUI');
    assert.equal(quote.currency, 'USD');
    assert.equal(quote.source, 'pyth-hermes');
    assert.equal(quote.priceUsd, 3.4825);
    assert.equal(quote.confidenceUsd, 0.0018);
    assert.equal(quote.emaPriceUsd, 3.461);
    assert.equal(quote.high24hUsd, 3.59);
    assert.equal(quote.low24hUsd, 3.18);
    assert.equal(quote.change24hPct, 7.15);
    assert.equal(quote.marketCapUsd, 11_200_000_000);
    assert.deepEqual(quote.sourcesUsed, ['pyth-hermes', 'coinbase', 'coingecko']);

    // Verify SUI -> Fiat conversion (20 SUI * $3.4825 = $69.65)
    assert.ok(quote.suiToFiatConversion);
    assert.equal(quote.suiToFiatConversion.fiatAmount, 69.65);
    assert.equal(quote.suiToFiatConversion.suiAmountMist, '20000000000');

    // Verify Fiat -> SUI conversion ($100 / $3.4825 = 28.714998... SUI)
    assert.ok(quote.fiatToSuiConversion);
    assert.ok(Math.abs(quote.fiatToSuiConversion.suiAmount - 100 / 3.4825) < 0.0001);
  });

  it('falls back seamlessly to Coinbase when Pyth fails and to Open ER-API for NGN when CoinGecko 429s', async () => {
    const mockFetch: PriceFetchFn = async (url) => {
      if (url.includes('hermes.pyth.network')) {
        return jsonResponse({ error: 'service unavailable' }, 503);
      }
      if (url.includes('exchange.coinbase.com')) {
        return jsonResponse({
          open: '2.00',
          high: '2.60',
          low: '1.95',
          last: '2.50',
          volume: '5000000',
        });
      }
      if (url.includes('api.coingecko.com')) {
        return jsonResponse({ error: 'rate limit' }, 429);
      }
      if (url.includes('open.er-api.com')) {
        return jsonResponse({
          rates: {
            USD: 1,
            NGN: 1600,
            EUR: 0.92,
          },
        });
      }
      return jsonResponse({}, 404);
    };

    const quote = await fetchRealtimeSuiPrice({
      currency: 'naira',
      suiAmount: 2,
      fetchFn: mockFetch,
    });

    assert.equal(quote.source, 'coinbase');
    assert.equal(quote.currency, 'NGN');
    assert.equal(quote.priceUsd, 2.5);
    assert.equal(quote.price, 4000); // 2.50 USD * 1600 NGN/USD
    assert.equal(quote.change24hPct, 25); // (2.50 - 2.00) / 2.00 * 100
    assert.ok(quote.sourcesUsed.includes('open-er-fx'));
    assert.equal(quote.suiToFiatConversion?.fiatAmount, 8000);
  });

  it('computes live iWallet valuation in executeGetSuiPrice when includeWalletValuation=true', async () => {
    const mockFetch: PriceFetchFn = async (url) => {
      if (url.includes('hermes.pyth.network')) {
        return jsonResponse({
          parsed: [{ price: { price: '300000000', conf: '100000', expo: -8, publish_time: 1_760_000_000 } }],
        });
      }
      return jsonResponse({}, 503);
    };

    const toolRes = await executeGetSuiPrice(
      {
        currency: 'USD',
        includeWalletValuation: true,
      },
      TEST_USER,
      {
        fetchFn: mockFetch,
        findAgentFn: async () => ({ identity_id: TEST_USER.agentId }),
        getPortfolioFn: async () => ({
          hasIWallet: true,
          suinsName: 'alice.iwallet.sui',
          sui: {
            balanceSui: 12.5,
            formattedBalance: '12.50 SUI',
          },
          usdc: {
            balanceHuman: 15,
          },
        }),
      }
    );

    assert.equal(toolRes.isError, undefined);
    const payload = JSON.parse(toolRes.content[0]!.text);
    assert.equal(payload.priceUsd, 3);
    assert.ok(payload.walletValuation);
    assert.equal(payload.walletValuation.suinsName, 'alice.iwallet.sui');
    assert.equal(payload.walletValuation.suiBalance, 12.5);
    assert.equal(payload.walletValuation.suiValueInCurrency, 37.5); // 12.5 * $3
    assert.equal(payload.walletValuation.usdcBalance, 15);
    assert.equal(payload.walletValuation.estimatedTotalFiatValue, 52.5); // $37.50 + $15.00
  });
});
