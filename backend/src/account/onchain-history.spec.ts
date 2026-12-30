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

  it('decodes DeepBook V3 market swaps with partial fills and vault refunds instead of generic self-sends', () => {
    const myVault = '0x65922a0e04c696cf7e180ab6845420ea1ce45c137f20d32ce1c0da29a138c12e';
    const swapNode = {
      digest: '2R9MTus3wv5inFFvr8aXb1yF5FCzhj6TXZ9WpqEEHfzN',
      sender: { address: '0xa35de887586ac1a9e644bc8f1b24a0d54c6eea66b8feef8bfd94297adde8d479' },
      kind: {
        __typename: 'ProgrammableTransaction',
        commands: {
          nodes: [
            {
              __typename: 'MoveCallCommand',
              function: {
                module: { package: { address: '0xfb28c4' }, name: 'pool' },
                name: 'place_market_order',
              },
            },
          ],
        },
      },
      effects: {
        status: 'SUCCESS',
        timestamp: '2026-11-28T12:59:26.889Z',
        checkpoint: { sequenceNumber: 500 },
        balanceChanges: { nodes: [] },
        events: {
          nodes: [
            {
              contents: {
                type: { repr: '0x534f::prototype::AgentExecutionEvent' },
                json: {
                  identity_id: myVault,
                  amount: '5000000000',
                  recipient: myVault,
                  coin_type: '0x2::sui::SUI',
                },
              },
            },
            {
              contents: {
                type: { repr: '0xfb28::balance_manager::BalanceEvent' },
                json: {
                  asset: '0000000000000000000000000000000000000000000000000000000000000002::sui::SUI',
                  amount: '5000000000',
                  deposit: true,
                },
              },
            },
            {
              contents: {
                type: { repr: '0xfb28::order_info::OrderInfo' },
                json: {
                  pool_id: '0x1c19362ca52b8ffd7a33cee805a67d40f31e6ba303753fd3a4cfdfacea7163a5',
                  is_bid: false,
                  market_order: true,
                  executed_quantity: '2600000000',
                  cumulative_quote_quantity: '4473872',
                },
              },
            },
            {
              contents: {
                type: { repr: '0xfb28::balance_manager::BalanceEvent' },
                json: {
                  asset: '0000000000000000000000000000000000000000000000000000000000000002::sui::SUI',
                  amount: '2396750000',
                  deposit: false,
                },
              },
            },
            {
              contents: {
                type: { repr: '0xfb28::balance_manager::BalanceEvent' },
                json: {
                  asset: 'f7152c05930480cd740d7311b5b8b45c6f488e3a53a11c3f74a6fac36a52e0d7::DBUSDC::DBUSDC',
                  amount: '4473872',
                  deposit: false,
                },
              },
            },
          ],
        },
      },
    };

    const rows = normalizeHistoryNodes({ identityId: myVault, nodes: [swapNode] });
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.protocol, 'deepbook');
    assert.equal(rows[0]!.action, 'deepbook_swap');
    assert.equal(rows[0]!.title, 'Swapped 2.6 SUI → 4.4738 DBUSDC');
    assert.match(rows[0]!.subtitle, /Returned 2\.3967 SUI unfilled/i);
    assert.equal(rows[0]!.amountFormatted, '+4.4738 DBUSDC');
  });

  it('hides internal auto-staging housekeeping txs (vault::receive_coin / receive_funds) so deposits are never duplicated or confused with withdrawals', () => {
    const myVault = '0x1111111111111111111111111111111111111111111111111111111111111111';
    const sponsor = '0x551bedcbc17a5b243273e142156b0656c8750e1a3e216f1329c010793c9efdd7';
    const externalSender = '0x8eb7766ec1b9dd1deef1eb32dbef72bf4fb92920c837f3f3a89d12238b664bb5';

    const internalStageNode = {
      digest: 'TxInternalStageHousekeeping11111111111111111',
      sender: { address: sponsor },
      kind: {
        __typename: 'ProgrammableTransaction',
        commands: {
          nodes: [
            {
              __typename: 'MoveCallCommand',
              function: {
                module: { package: { address: '0x6b85' }, name: 'vault' },
                name: 'receive_coin',
              },
            },
          ],
        },
      },
      effects: {
        status: 'SUCCESS',
        timestamp: '2026-12-30T18:05:16.864Z',
        checkpoint: { sequenceNumber: 201 },
        balanceChanges: {
          nodes: [
            { owner: { address: myVault }, coinType: { repr: '0xdba3::usdc::USDC' }, amount: '-814266' },
          ],
        },
        events: {
          nodes: [
            {
              contents: {
                type: { repr: '0x6b85::vault::VaultDepositEvent' },
                json: { coin_type: '0xdba3::usdc::USDC', amount: '814266', vault_id: myVault },
              },
            },
          ],
        },
      },
    };

    const realIncomingNode = {
      digest: 'TxRealExternalDeposit22222222222222222222222',
      sender: { address: externalSender },
      kind: { __typename: 'ProgrammableTransaction', commands: { nodes: [] } },
      effects: {
        status: 'SUCCESS',
        timestamp: '2026-12-30T17:30:33.000Z',
        checkpoint: { sequenceNumber: 200 },
        balanceChanges: {
          nodes: [
            { owner: { address: externalSender }, coinType: { repr: '0xdba3::usdc::USDC' }, amount: '-520000' },
            { owner: { address: myVault }, coinType: { repr: '0xdba3::usdc::USDC' }, amount: '520000' },
          ],
        },
        events: { nodes: [] },
      },
    };

    const rows = normalizeHistoryNodes({
      identityId: myVault,
      nodes: [internalStageNode, realIncomingNode],
    });
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.digest, 'TxRealExternalDeposit22222222222222222222222');
    assert.equal(rows[0]!.direction, 'IN');
  });
});
