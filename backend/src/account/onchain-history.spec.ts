import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatRawCoinAmount,
  normalizeHistoryNodes,
  type HistoryDirectoryProfile,
} from './onchain-history.js';

describe('onchain-history formatting & row enrichment', () => {
  it('formats 9-decimal SUI and 6-decimal USDC raw base units into clean human amounts', () => {
    const sui = formatRawCoinAmount('500000000', '0x2::sui::SUI');
    assert.equal(sui.formatted, '0.5 SUI');
    assert.equal(sui.symbol, 'SUI');

    const usdc = formatRawCoinAmount(
      '5000000',
      '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC'
    );
    assert.equal(usdc.formatted, '5 USDC');

    const signedOut = formatRawCoinAmount('-1250000000', '0x2::sui::SUI', { signed: true });
    assert.equal(signedOut.formatted, '-1.25 SUI');

    const signedIn = formatRawCoinAmount('2500000', '0xabc::usdc::USDC', { signed: true });
    assert.equal(signedIn.formatted, '+2.5 USDC');
  });

  it('enriches ZK transfers, incoming deposits, and policy updates with @username handles, sequential row numbers, and hash-free spokenDetail', () => {
    const myVault = '0x1111111111111111111111111111111111111111111111111111111111111111';
    const davidVault = '0x2222222222222222222222222222222222222222222222222222222222222222';
    const aliceVault = '0x3333333333333333333333333333333333333333333333333333333333333333';

    const directory = new Map<string, HistoryDirectoryProfile>([
      [
        myVault,
        { address: myVault, handle: '@chinedu', domain: 'chinedu.iwallet.sui', callName: 'Chinedu' },
      ],
      [
        davidVault,
        { address: davidVault, handle: '@david', domain: 'david.iwallet.sui', callName: 'David' },
      ],
      [
        aliceVault,
        { address: aliceVault, handle: '@alice', domain: 'alice.iwallet.sui', callName: 'Alice' },
      ],
    ]);

    const nodes = [
      // Older checkpoint 100: Incoming SUI from @alice
      {
        digest: 'TxDigestReceiveFromAlice1111111111111111111111',
        sender: { address: aliceVault },
        kind: { __typename: 'ProgrammableTransaction', commands: { nodes: [] } },
        effects: {
          status: 'SUCCESS',
          timestamp: '2026-11-19T11:00:00.000Z',
          checkpoint: { sequenceNumber: 100 },
          balanceChanges: {
            nodes: [
              { owner: { address: aliceVault }, coinType: { repr: '0x2::sui::SUI' }, amount: '-502000000' },
              { owner: { address: myVault }, coinType: { repr: '0x2::sui::SUI' }, amount: '500000000' },
            ],
          },
          events: { nodes: [] },
        },
      },
      // Middle checkpoint 105: Coin policy update for USDC
      {
        digest: 'TxDigestPolicyUpdate2222222222222222222222222',
        sender: { address: '0x9999999999999999999999999999999999999999999999999999999999999999' },
        kind: { __typename: 'ProgrammableTransaction', commands: { nodes: [] } },
        effects: {
          status: 'SUCCESS',
          timestamp: '2026-11-19T11:30:00.000Z',
          checkpoint: { sequenceNumber: 105 },
          balanceChanges: { nodes: [] },
          events: {
            nodes: [
              {
                contents: {
                  type: { repr: '0xpkg::prototype::CoinPolicyUpdatedEvent' },
                  json: { coin_type: '0xusdc::usdc::USDC', budget_cap: '25000000' },
                },
              },
            ],
          },
        },
      },
      // Newest checkpoint 110: Groth16 ZK send 5 USDC to @david
      {
        digest: 'TxDigestSendToDavid33333333333333333333333333',
        sender: { address: '0x8888888888888888888888888888888888888888888888888888888888888888' },
        kind: { __typename: 'ProgrammableTransaction', commands: { nodes: [] } },
        effects: {
          status: 'SUCCESS',
          timestamp: '2026-11-19T12:00:00.000Z',
          checkpoint: { sequenceNumber: 110 },
          balanceChanges: {
            nodes: [
              { owner: { address: davidVault }, coinType: { repr: '0xusdc::usdc::USDC' }, amount: '5000000' },
            ],
          },
          events: {
            nodes: [
              {
                contents: {
                  type: { repr: '0xpkg::prototype::AgentExecutionEvent' },
                  json: {
                    coin_type: '0xusdc::usdc::USDC',
                    amount: '5000000',
                    recipient: davidVault,
                  },
                },
              },
            ],
          },
        },
      },
    ];

    const rows = normalizeHistoryNodes({
      identityId: myVault,
      nodes,
      directoryByAddress: directory,
    });

    assert.equal(rows.length, 3);

    // Row #1: Newest (checkpoint 110) — Sent 5 USDC -> @david
    assert.equal(rows[0]!.rowNumber, 1);
    assert.equal(rows[0]!.category, 'send');
    assert.equal(rows[0]!.direction, 'OUT');
    assert.equal(rows[0]!.title, 'Sent 5 USDC → @david');
    assert.equal(rows[0]!.amountFormatted, '-5 USDC');
    assert.equal(rows[0]!.counterpartyHandle, '@david');
    assert.equal(rows[0]!.counterpartyDomain, 'david.iwallet.sui');
    assert.ok(rows[0]!.spokenDetail.startsWith('Row 1'));
    assert.ok(rows[0]!.spokenDetail.includes('Sent 5 USDC to @david (david.iwallet.sui)'));
    assert.equal(/0x[0-9a-f]{16,}/i.test(rows[0]!.spokenDetail), false);

    // Row #2: Checkpoint 105 — Updated USDC Spending Cap (25 USDC)
    assert.equal(rows[1]!.rowNumber, 2);
    assert.equal(rows[1]!.category, 'policy');
    assert.equal(rows[1]!.title, 'Updated USDC Spending Cap');
    assert.equal(rows[1]!.amountFormatted, '25 USDC Cap');

    // Row #3: Checkpoint 100 — Received 0.5 SUI <- @alice
    assert.equal(rows[2]!.rowNumber, 3);
    assert.equal(rows[2]!.category, 'receive');
    assert.equal(rows[2]!.direction, 'IN');
    assert.equal(rows[2]!.title, 'Received 0.5 SUI ← @alice');
    assert.equal(rows[2]!.amountFormatted, '+0.5 SUI');
    assert.equal(rows[2]!.counterpartyHandle, '@alice');
  });
});
