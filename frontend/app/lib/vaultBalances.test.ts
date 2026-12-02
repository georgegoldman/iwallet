import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aggregateProfileBalances,
  formatTokenAmount,
  normalizeCoinTypeKey,
  sumVaultHoldingsByCoinType,
} from './vaultBalances';

const SUI_SHORT = '0x2::sui::SUI';
const SUI_PADDED =
  '0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI';
const DBUSDC_TYPE =
  '0xf7152c05930480cd740d7311b5b8b45c6f488e3a53a11c3f74a6fac36a52e0d7::DBUSDC::DBUSDC';
const PEPE_LAUNCHED_SHORT =
  '0x9abc1234567890abcdef1234567890abcdef1234567890abcdef1234567890ab::pepe::PEPE';
const PEPE_LAUNCHED_PADDED =
  '0x00009abc1234567890abcdef1234567890abcdef1234567890abcdef1234567890ab::pepe::PEPE';

test('normalizeCoinTypeKey canonicalizes short and zero-padded Move coin types identically', () => {
  assert.equal(normalizeCoinTypeKey(SUI_SHORT), normalizeCoinTypeKey(SUI_PADDED));
  assert.equal(normalizeCoinTypeKey(SUI_SHORT), '0x2::sui::sui');
  assert.equal(
    normalizeCoinTypeKey(PEPE_LAUNCHED_SHORT),
    normalizeCoinTypeKey(PEPE_LAUNCHED_PADDED)
  );
});

test('formatTokenAmount formats exact BigInt amounts with 2-6 decimals across SUI, DBUSDC, and launched coins', () => {
  assert.equal(formatTokenAmount(12_396_750_000n, 9, 'SUI'), '12.39675 SUI');
  assert.equal(formatTokenAmount(4_473_872n, 6, 'DBUSDC'), '4.473872 DBUSDC');
  assert.equal(formatTokenAmount(0n, 6, 'USDC'), '0.00 USDC');
  assert.equal(formatTokenAmount(250_000_000_000_000n, 9, 'PEPE'), '250,000.00 PEPE');
  assert.equal(formatTokenAmount(1_234_567_899n, 9, 'SUI'), '1.234568 SUI');
});

test('sumVaultHoldingsByCoinType sums split Bag slots across SUI, DBUSDC, and launched coins without overwriting', () => {
  const summed = sumVaultHoldingsByCoinType([
    {
      symbol: 'SUI',
      name: 'Sui Network',
      coinType: SUI_SHORT,
      bagKey: SUI_SHORT,
      decimals: 9,
      stagedRaw: '10000000000',
      receivingRaw: '0',
      totalRaw: '10000000000',
      formattedBalance: '10.00 SUI',
    },
    {
      symbol: 'SUI',
      name: 'Sui Network',
      coinType: SUI_SHORT,
      bagKey: SUI_PADDED,
      decimals: 9,
      stagedRaw: '2396750000',
      receivingRaw: '0',
      totalRaw: '2396750000',
      formattedBalance: '2.39675 SUI',
    },
    {
      symbol: 'DBUSDC',
      name: 'DeepBook USD Coin (Testnet)',
      coinType: DBUSDC_TYPE,
      bagKey: DBUSDC_TYPE,
      decimals: 6,
      stagedRaw: '4473872',
      receivingRaw: '0',
      totalRaw: '4473872',
      formattedBalance: '4.473872 DBUSDC',
    },
    {
      symbol: 'PEPE',
      name: 'Pepe Coin',
      coinType: PEPE_LAUNCHED_SHORT,
      bagKey: PEPE_LAUNCHED_SHORT,
      decimals: 9,
      stagedRaw: '150000000000000',
      receivingRaw: '0',
      totalRaw: '150000000000000',
      formattedBalance: '150,000.00 PEPE',
    },
    {
      symbol: 'PEPE',
      name: 'Pepe Coin',
      coinType: PEPE_LAUNCHED_PADDED,
      bagKey: PEPE_LAUNCHED_PADDED,
      decimals: 9,
      stagedRaw: '100000000000000',
      receivingRaw: '0',
      totalRaw: '100000000000000',
      formattedBalance: '100,000.00 PEPE',
    },
  ]);

  assert.equal(summed.length, 3);
  const sui = summed.find((s) => s.symbol === 'SUI');
  const dbusdc = summed.find((s) => s.symbol === 'DBUSDC');
  const pepe = summed.find((s) => s.symbol === 'PEPE');

  assert.equal(sui?.totalRaw, '12396750000');
  assert.equal(sui?.formattedBalance, '12.39675 SUI');
  assert.equal(sui?.bagKeyCount, 2);

  assert.equal(dbusdc?.totalRaw, '4473872');
  assert.equal(dbusdc?.formattedBalance, '4.473872 DBUSDC');
  assert.equal(dbusdc?.bagKeyCount, 1);

  assert.equal(pepe?.totalRaw, '250000000000000');
  assert.equal(pepe?.formattedBalance, '250,000.00 PEPE');
  assert.equal(pepe?.bagKeyCount, 2);
});

test('aggregateProfileBalances reconciles live portfolio + split holdings for any user without losing tokens', () => {
  const rows = aggregateProfileBalances({
    agentPortfolio: {
      sui: {
        coinType: SUI_SHORT,
        balanceMist: '12396750000',
        stagedMist: '12396750000',
        receivingMist: '0',
        balanceSui: 12.39675,
        formattedBalance: '12.39675 SUI',
      },
      usdc: {
        balanceRaw: '0',
        stagedRaw: '0',
        receivingRaw: '0',
        formattedBalance: '0.00 USDC',
      },
      tokens: [
        {
          symbol: 'DBUSDC',
          name: 'DeepBook USD Coin (Testnet)',
          coinType: DBUSDC_TYPE,
          decimals: 6,
          balanceRaw: '4473872',
          stagedRaw: '4473872',
          receivingRaw: '0',
          balanceFormatted: '4.473872 DBUSDC',
        },
      ],
    },
    profileHoldings: [
      {
        symbol: 'SUI',
        name: 'Sui Network',
        coinType: SUI_SHORT,
        bagKey: SUI_SHORT,
        decimals: 9,
        stagedRaw: '10000000000',
        receivingRaw: '0',
        totalRaw: '10000000000',
        formattedBalance: '10.00 SUI',
      },
      {
        symbol: 'SUI',
        name: 'Sui Network',
        coinType: SUI_SHORT,
        bagKey: SUI_PADDED,
        decimals: 9,
        stagedRaw: '2396750000',
        receivingRaw: '0',
        totalRaw: '2396750000',
        formattedBalance: '2.39675 SUI',
      },
      {
        symbol: 'DBUSDC',
        name: 'DeepBook USD Coin (Testnet)',
        coinType: DBUSDC_TYPE,
        bagKey: DBUSDC_TYPE,
        decimals: 6,
        stagedRaw: '4473872',
        receivingRaw: '0',
        totalRaw: '4473872',
        formattedBalance: '4.473872 DBUSDC',
      },
      {
        symbol: 'PEPE',
        name: 'Pepe Coin',
        coinType: PEPE_LAUNCHED_SHORT,
        bagKey: PEPE_LAUNCHED_SHORT,
        decimals: 9,
        stagedRaw: '250000000000000',
        receivingRaw: '0',
        totalRaw: '250000000000000',
        formattedBalance: '250,000.00 PEPE',
      },
    ],
  });

  assert.equal(rows.length, 4);
  assert.equal(rows.find((r) => r.symbol === 'SUI')?.formattedBalance, '12.39675 SUI');
  assert.equal(rows.find((r) => r.symbol === 'SUI')?.bagKeyCount, 2);
  assert.equal(rows.find((r) => r.symbol === 'USDC')?.formattedBalance, '0.00 USDC');
  assert.equal(rows.find((r) => r.symbol === 'DBUSDC')?.formattedBalance, '4.473872 DBUSDC');
  assert.equal(rows.find((r) => r.symbol === 'PEPE')?.formattedBalance, '250,000.00 PEPE');
});
