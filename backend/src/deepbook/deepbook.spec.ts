import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEEPBOOK_TESTNET_COINS,
  DEEPBOOK_TESTNET_POOLS,
  chooseSwapExecutionStrategy,
  computeSafeBaseOrderQtyForSell,
  floorToStep,
  getDeepBookQuote,
  normalizeDeepBookCoinSymbol,
  resolveDeepBookPoolKey,
  resolveDeepBookSwapRoute,
  roundToTick,
  toBaseUnitsBigInt,
} from './deepbook.service.js';

describe('DeepBook V3 Service & Testnet Routing', () => {
  it('normalizes Testnet coin aliases cleanly (USDC->DBUSDC, USDT->DBUSDT, BTC->DBTC)', () => {
    const usdc = normalizeDeepBookCoinSymbol('USDC');
    assert.equal(usdc.coinKey, 'DBUSDC');
    assert.equal(usdc.aliasedFromUSDC, true);

    const sui = normalizeDeepBookCoinSymbol('0x2::sui::SUI');
    assert.equal(sui.coinKey, 'SUI');
    assert.equal(sui.aliasedFromUSDC, false);

    const deep = normalizeDeepBookCoinSymbol('$deep');
    assert.equal(deep.coinKey, 'DEEP');

    const btc = normalizeDeepBookCoinSymbol('WBTC');
    assert.equal(btc.coinKey, 'DBTC');
    assert.equal(btc.aliasedFromBTC, true);

    const usdt = normalizeDeepBookCoinSymbol('USDT');
    assert.equal(usdt.coinKey, 'DBUSDT');
    assert.equal(usdt.aliasedFromUSDT, true);

    assert.throws(
      () => normalizeDeepBookCoinSymbol('PEPE_MEME'),
      /Unsupported DeepBook Testnet asset/i
    );
  });

  it('resolves DeepBook Testnet swap routes in both BASE_TO_QUOTE and QUOTE_TO_BASE directions', () => {
    const suiToUsdc = resolveDeepBookSwapRoute({ fromAsset: 'SUI', toAsset: 'USDC' });
    assert.equal(suiToUsdc.poolKey, 'SUI_DBUSDC');
    assert.equal(suiToUsdc.direction, 'BASE_TO_QUOTE');
    assert.equal(suiToUsdc.isBid, false);
    assert.equal(suiToUsdc.fromCoin, 'SUI');
    assert.equal(suiToUsdc.toCoin, 'DBUSDC');
    assert.equal(suiToUsdc.usedUsdcAliasOnInput, false);
    assert.equal(suiToUsdc.pool.address, DEEPBOOK_TESTNET_POOLS.SUI_DBUSDC.address);

    const usdcToSui = resolveDeepBookSwapRoute({ fromAsset: 'USDC', toAsset: 'SUI' });
    assert.equal(usdcToSui.poolKey, 'SUI_DBUSDC');
    assert.equal(usdcToSui.direction, 'QUOTE_TO_BASE');
    assert.equal(usdcToSui.isBid, true);
    assert.equal(usdcToSui.usedUsdcAliasOnInput, true);

    const suiToDeep = resolveDeepBookSwapRoute({ fromAsset: 'SUI', toAsset: 'DEEP' });
    assert.equal(suiToDeep.poolKey, 'DEEP_SUI');
    assert.equal(suiToDeep.direction, 'QUOTE_TO_BASE');
    assert.equal(suiToDeep.isBid, true);

    const walToUsdc = resolveDeepBookSwapRoute({ fromAsset: 'WAL', toAsset: 'DBUSDC' });
    assert.equal(walToUsdc.poolKey, 'WAL_DBUSDC');
    assert.equal(walToUsdc.direction, 'BASE_TO_QUOTE');
  });

  it('resolves pool keys from slash/dash pair notation in either direction', () => {
    assert.equal(resolveDeepBookPoolKey({ poolKey: 'SUI/USDC' }).poolKey, 'SUI_DBUSDC');
    assert.equal(resolveDeepBookPoolKey({ poolKey: 'usdc-sui' }).poolKey, 'SUI_DBUSDC');
    assert.equal(
      resolveDeepBookPoolKey({ baseAsset: 'DEEP', quoteAsset: 'SUI' }).poolKey,
      'DEEP_SUI'
    );
  });

  it('selects DIRECT_SWAP for whitelisted/zero-fee pools and BalanceManager fallback without DEEP', () => {
    assert.equal(
      chooseSwapExecutionStrategy({ whitelisted: true, deepRequired: 0.5 }),
      'DIRECT_SWAP'
    );
    assert.equal(
      chooseSwapExecutionStrategy({ whitelisted: false, deepRequired: 0 }),
      'DIRECT_SWAP'
    );
    assert.equal(
      chooseSwapExecutionStrategy({
        whitelisted: false,
        deepRequired: 1.2,
        hasDeepFeeCoin: false,
      }),
      'BALANCE_MANAGER_MARKET'
    );
    assert.equal(
      chooseSwapExecutionStrategy({
        whitelisted: false,
        deepRequired: 1.2,
        hasDeepFeeCoin: true,
        payWithDeep: true,
      }),
      'DIRECT_SWAP'
    );
  });

  it('computes tick/lot aligned quantities, safe market-sell fee headroom, and exact BigInt units', () => {
    assert.equal(floorToStep(1.29, 0.1), 1.2);
    assert.equal(roundToTick(1.84327, 0.0001), 1.8433);

    const safeSellQty = computeSafeBaseOrderQtyForSell({
      inputBaseAmount: 1,
      takerFeeRate: 0.001,
      lotSize: 0.1,
      minSize: 0.1,
    });
    assert.equal(safeSellQty, 0.9);

    const tooSmall = computeSafeBaseOrderQtyForSell({
      inputBaseAmount: 0.05,
      takerFeeRate: 0.001,
      lotSize: 0.1,
      minSize: 0.1,
    });
    assert.equal(tooSmall, 0);

    assert.equal(toBaseUnitsBigInt(1.5, DEEPBOOK_TESTNET_COINS.SUI.decimals), 1_500_000_000n);
    assert.equal(toBaseUnitsBigInt(2.25, DEEPBOOK_TESTNET_COINS.DBUSDC.decimals), 2_250_000n);
  });

  it('validates positive swap amount before querying DeepBook RPC', async () => {
    await assert.rejects(
      () => getDeepBookQuote({ fromAsset: 'SUI', toAsset: 'USDC', amount: -2 }),
      /Invalid swap amount/i
    );
  });
});
