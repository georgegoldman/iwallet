import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getCrossChainRefundFamily,
  isValidCrossChainRefundAddress,
} from './crossChainRefund';
import {
  normalizeStellarNetworkClient,
  normalizeSuiNetworkClient,
} from '../utils/constants';

test('network normalizers default safely to mainnet when NEXT_PUBLIC_* is unset', () => {
  assert.equal(normalizeSuiNetworkClient(undefined), 'mainnet');
  assert.equal(normalizeSuiNetworkClient(''), 'mainnet');
  assert.equal(normalizeSuiNetworkClient('testnet'), 'testnet');
  assert.equal(normalizeStellarNetworkClient(undefined), 'mainnet');
  assert.equal(normalizeStellarNetworkClient(''), 'mainnet');
  assert.equal(normalizeStellarNetworkClient('testnet'), 'testnet');
});

test('cross-chain refund address validation accepts real addresses and rejects wrong-chain or burn addresses', () => {
  // EVM chains share the evm family and reject 64-hex Sui addresses & burn addresses
  assert.equal(getCrossChainRefundFamily('bsc'), 'evm');
  assert.equal(getCrossChainRefundFamily('base'), 'evm');
  assert.equal(
    isValidCrossChainRefundAddress('bsc', '0x2527D02599Ba641c19FEa793cD0F167589a0f10D'),
    true
  );
  assert.equal(
    isValidCrossChainRefundAddress(
      'bsc',
      '0x37736d4cd4c074c1a3bd3165eef352e5e8e873d6a0e55d243507deb37657ed05'
    ),
    false
  );
  assert.equal(
    isValidCrossChainRefundAddress('bsc', '0x000000000000000000000000000000000000dEaD'),
    false
  );

  // Solana, Bitcoin, Cardano, Stellar, Sui
  assert.equal(
    isValidCrossChainRefundAddress('sol', '13QkxhNMrTPxoCkRdYdJ65tFuwXPhL5gLS2Z5Nr6gjRK'),
    true
  );
  assert.equal(
    isValidCrossChainRefundAddress('btc', 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'),
    true
  );
  assert.equal(
    isValidCrossChainRefundAddress(
      'cardano',
      'addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgse35a3x'
    ),
    true
  );
  assert.equal(
    isValidCrossChainRefundAddress(
      'stellar',
      'GC2PGF5EH7Q3QVBDJ2VLIWGX2BYN5PX64AG65UMUPM3EENH327PBVX2Z'
    ),
    true
  );
  // Soroban C... contract is not valid for NEAR Intents Classic Stellar refundTo
  assert.equal(
    isValidCrossChainRefundAddress(
      'stellar',
      'CAL2FLEEOBW3TZKKPFU7DAHIOWRJOD6KRBPKATV4AKDIVFAVN7TUF4NE'
    ),
    false
  );
  assert.equal(
    isValidCrossChainRefundAddress(
      'sui',
      '0x37736d4cd4c074c1a3bd3165eef352e5e8e873d6a0e55d243507deb37657ed05'
    ),
    true
  );
});
