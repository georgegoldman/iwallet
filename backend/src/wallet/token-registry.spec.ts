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
