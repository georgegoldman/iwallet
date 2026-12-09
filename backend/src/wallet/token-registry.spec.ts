import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeMoveCoinType, TokenRegistryService } from './token-registry.service.js';

test('TokenRegistryService resolves canonical tickers, mainnet LSTs, external token lists, and arbitrary Sui RPC Coin<T>', async () => {
  const registry = new TokenRegistryService({
    getNetwork: () => 'mainnet',
    lookupLaunchedToken: async () => null,
    fetchExternalList: async () => ({
      data: {
        list: [
          {
            coin_type: '0x1111::turbos::TURBOS',
            symbol: 'TURBOS',
            name: 'Turbos Finance',
            decimals: 9,
            is_verified: true,
          },
        ],
      },
    }),
    fetchRpcCoinMetadata: async (coinType) => {
      if (coinType.endsWith('::custom_meme::MEME')) {
        return { symbol: 'MEME', name: 'Custom Meme', decimals: 6, iconUrl: 'https://x/m.png' };
      }
      return null;
    },
  });

  const sui = await registry.resolveTokenMetadata('SUI');
  assert.equal(sui.decimals, 9);
  assert.equal(sui.source, 'canonical');

  const afsui = await registry.resolveTokenMetadata('afSUI');
  assert.equal(afsui.symbol, 'afSUI');
  assert.equal(afsui.decimals, 9);

  const turbos = await registry.resolveTokenMetadata('TURBOS');
  assert.equal(turbos.symbol, 'TURBOS');
  assert.equal(turbos.source, 'cetus_list');

  const rpcToken = await registry.resolveTokenMetadata('0x9999::custom_meme::MEME');
  assert.equal(rpcToken.symbol, 'MEME');
  assert.equal(rpcToken.decimals, 6);
  assert.equal(rpcToken.source, 'sui_rpc');
  assert.equal(
    rpcToken.coinType,
    normalizeMoveCoinType('0x9999::custom_meme::MEME')
  );
});

test('TokenRegistryService resolves Bluefin/DeFi canonical tokens and discovers long-tail Sui tokens via highest-liquidity DexScreener + gRPC validation', async () => {
  const realLongTail =
    '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa::fud::FUD';
  const spoofLongTail =
    '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb::fud::FUD';

  const registry = new TokenRegistryService({
    getNetwork: () => 'mainnet',
    lookupLaunchedToken: async () => null,
    fetchExternalList: async () => null,
    searchDexScreener: async (q) => {
      if (q === 'FUD') {
        return {
          pairs: [
            {
              chainId: 'solana',
              dexId: 'raydium',
              liquidity: { usd: 9_000_000 },
              baseToken: { address: 'SolanaAddrNotMove', symbol: 'FUD', name: 'Wrong Chain' },
            },
            {
              chainId: 'sui',
              dexId: 'cetus',
              liquidity: { usd: 150 },
              baseToken: { address: spoofLongTail, symbol: 'FUD', name: 'Spoof FUD' },
            },
            {
              chainId: 'sui',
              dexId: 'bluefin',
              liquidity: { usd: 185_000 },
              baseToken: { address: realLongTail, symbol: 'FUD', name: 'Fud the Pug' },
            },
          ],
        };
      }
      return { pairs: [] };
    },
    fetchRpcCoinMetadata: async (coinType) => {
      if (coinType === realLongTail) {
        return { symbol: 'FUD', name: 'Fud the Pug', decimals: 5, iconUrl: 'https://fud.sui/icon.png' };
      }
      return null;
    },
  });

  const blue = await registry.resolveTokenMetadata('BLUE');
  assert.equal(blue.symbol, 'BLUE');
  assert.equal(blue.decimals, 9);
  assert.equal(blue.source, 'canonical');

  const ns = await registry.resolveTokenMetadata('NS');
  assert.equal(ns.symbol, 'NS');
  assert.equal(ns.decimals, 6);

  const blub = await registry.resolveTokenMetadata('BLUB');
  assert.equal(blub.symbol, 'BLUB');
  assert.equal(blub.decimals, 2);

  const sudengAlias = await registry.resolveTokenMetadata('SUDENG');
  assert.equal(sudengAlias.symbol, 'HIPPO');

  const fud = await registry.resolveTokenMetadata('FUD');
  assert.equal(fud.coinType, realLongTail);
  assert.equal(fud.decimals, 5);
  assert.equal(fud.source, 'dexscreener_rpc');
  assert.equal(fud.verified, true);
  assert.equal(fud.liquidityUsd, 185_000);
  assert.equal(fud.primaryDex, 'bluefin');
});
