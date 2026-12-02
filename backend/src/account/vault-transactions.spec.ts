import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isMissingVaultTransactionsTableError,
  listVaultTransactionsFromDb,
  mapAssetTransferToVaultTransaction,
  normalizeVaultTransactionRow,
  recordVaultTransaction,
} from '../db.js';

test('normalizeVaultTransactionRow normalizes multi-protocol swap and launched coin metadata cleanly', () => {
  const row = normalizeVaultTransactionRow({
    txDigest: '  8xAbCdEf1234567890  ',
    identityId: '0x65922A0E04C696CF7E180AB6845420EA1CE45C137F20D32CE1C0DA29A138C12E',
    userAddress: '0xC85C90080EA3ECCC713304952BA152BD802F70BA5E4CD95201205A91BF4A2668',
    userGmail: 'User@Example.COM',
    protocol: 'deepbook',
    action: 'swap',
    category: 'trade',
    direction: 'SWAP',
    assetSymbol: 'sui',
    coinType: '0x2::sui::SUI',
    amountRaw: 1_000_000_000n,
    amountFormatted: '1.00 SUI',
    secondaryAssetSymbol: 'dbusdc',
    secondaryCoinType:
      '0xf7152c05930480cd740d7311b5b8b45c6f488e3a53a11c3f74a6fac36a52e0d7::DBUSDC::DBUSDC',
    secondaryAmountFormatted: '4.473872 DBUSDC',
    summary: 'Swapped 1.00 SUI -> 4.473872 DBUSDC',
  });

  assert.ok(row);
  assert.equal(row.tx_digest, '8xAbCdEf1234567890');
  assert.equal(
    row.identity_id,
    '0x65922a0e04c696cf7e180ab6845420ea1ce45c137f20d32ce1c0da29a138c12e'
  );
  assert.equal(row.user_gmail, 'user@example.com');
  assert.equal(row.asset_symbol, 'SUI');
  assert.equal(row.secondary_asset_symbol, 'DBUSDC');
  assert.equal(row.amount_raw, '1000000000');
  assert.equal(row.suiscan_url, 'https://suiscan.xyz/testnet/tx/8xAbCdEf1234567890');

  // Missing digest or identityId returns null safely
  assert.equal(
    normalizeVaultTransactionRow({
      txDigest: '',
      identityId: '0x1234',
      protocol: 'iwallet',
      action: 'send',
    }),
    null
  );
});

test('recordVaultTransaction deduplicates via upsert key and fails open when vault_transactions schema is absent', async () => {
  const captured: Array<Record<string, any>> = [];
  const ok = await recordVaultTransaction(
    {
      txDigest: 'DigestMemcoin123',
      identityId: '0xaaaa111122223333444455556666777788889999000011112222333344445555',
      protocol: 'memcoin',
      action: 'buy_curve',
      category: 'launchpad',
      direction: 'SWAP',
      assetSymbol: 'SUI',
      secondaryAssetSymbol: 'PEPE',
      amountRaw: '500000000',
      amountFormatted: '0.50 SUI',
    },
    {
      upsertFn: async (row) => {
        captured.push(row);
        return { error: null };
      },
    }
  );
  assert.equal(ok, true);
  assert.equal(captured.length, 1);
  assert.equal(captured[0]?.protocol, 'memcoin');
  assert.equal(captured[0]?.action, 'buy_curve');
  assert.equal(captured[0]?.secondary_asset_symbol, 'PEPE');

  // Missing table error (`42P01` / PGRST205) fails open and returns false without throwing
  const missingTableOk = await recordVaultTransaction(
    {
      txDigest: 'DigestMissingTable1',
      identityId: '0xaaaa111122223333444455556666777788889999000011112222333344445555',
      protocol: 'iwallet',
      action: 'send',
    },
    {
      upsertFn: async () => ({
        error: { code: 'PGRST205', message: "Could not find the table 'public.vault_transactions'" },
      }),
    }
  );
  assert.equal(missingTableOk, false);
  assert.equal(
    isMissingVaultTransactionsTableError({
      code: '42P01',
      message: 'relation "public.vault_transactions" does not exist',
    }),
    true
  );
});

test('listVaultTransactionsFromDb strictly refuses unscoped queries for multi-tenant isolation', async () => {
  const res = await listVaultTransactionsFromDb({ limit: 50 });
  assert.deepEqual(res.transactions, []);
  assert.equal(res.source, 'vault_transactions');
});

test('mapAssetTransferToVaultTransaction cleanly maps legacy asset_transfers rows during fallback', () => {
  const mapped = mapAssetTransferToVaultTransaction({
    id: 42,
    direction: 'RECEIVE',
    asset_symbol: 'DBUSDC',
    coin_type:
      '0xf7152c05930480cd740d7311b5b8b45c6f488e3a53a11c3f74a6fac36a52e0d7::DBUSDC::DBUSDC',
    amount_formatted: '4.473872 DBUSDC',
    amount_raw: '4473872',
    sender_address: '0x1111',
    recipient_address: '0x2222',
    tx_digest: 'TxDigestFallback99',
    policy_object_id: '0x2222',
    created_at: '2026-11-30T17:00:00.000Z',
  });

  assert.equal(mapped.id, 42);
  assert.equal(mapped.protocol, 'iwallet');
  assert.equal(mapped.action, 'receive');
  assert.equal(mapped.direction, 'IN');
  assert.equal(mapped.asset_symbol, 'DBUSDC');
  assert.equal(mapped.amount_formatted, '4.473872 DBUSDC');
  assert.equal(mapped.tx_digest, 'TxDigestFallback99');
  assert.equal(mapped.suiscan_url, 'https://suiscan.xyz/testnet/tx/TxDigestFallback99');
});
