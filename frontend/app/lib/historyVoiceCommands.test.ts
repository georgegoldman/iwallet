import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  filterHistoryRows,
  matchActiveHistoryVoiceCommand,
  normalizeHistoryPanelData,
  type HistoryRowEntry,
} from './historyVoiceCommands.ts';

const SAMPLE_ROWS: HistoryRowEntry[] = [
  {
    rowNumber: 1,
    digest: 'digest_1',
    suiscanUrl: 'https://suiscan.xyz/testnet/tx/digest_1',
    timestamp: '2026-11-19T12:00:00.000Z',
    checkpoint: 500,
    status: 'SUCCESS',
    sender: '0x111',
    senderHandle: '@chinedu',
    protocol: 'iwallet',
    action: 'withdraw_with_proof',
    category: 'send',
    direction: 'OUT',
    title: 'Sent 5 USDC → @david',
    subtitle: 'Groth16 ZK Proof • david.iwallet.sui',
    amountFormatted: '-5 USDC',
    counterpartyAddress: '0x222',
    counterpartyHandle: '@david',
    counterpartyDomain: 'david.iwallet.sui',
    spokenDetail: 'Row 1, confirmed: Sent 5 USDC to @david (david.iwallet.sui) via Groth16 zero-knowledge proof.',
    reference: '0x222',
    summary: '[iwallet] Sent 5 USDC → @david — SUCCESS',
    moveCalls: [],
    events: [],
    balanceChanges: [],
  },
  {
    rowNumber: 2,
    digest: 'digest_2',
    suiscanUrl: 'https://suiscan.xyz/testnet/tx/digest_2',
    timestamp: '2026-11-19T11:30:00.000Z',
    checkpoint: 495,
    status: 'SUCCESS',
    sender: '0x333',
    senderHandle: '@alice',
    protocol: 'external_transfer',
    action: 'transfer_to_vault',
    category: 'receive',
    direction: 'IN',
    title: 'Received 0.5 SUI ← @alice',
    subtitle: 'Incoming Transfer • alice.iwallet.sui',
    amountFormatted: '+0.5 SUI',
    counterpartyAddress: '0x333',
    counterpartyHandle: '@alice',
    counterpartyDomain: 'alice.iwallet.sui',
    spokenDetail: 'Row 2, confirmed: Received 0.5 SUI into your iWallet from @alice (alice.iwallet.sui).',
    reference: '0x2::sui::SUI',
    summary: '[external_transfer] Received 0.5 SUI ← @alice — SUCCESS',
    moveCalls: [],
    events: [],
    balanceChanges: [],
  },
  {
    rowNumber: 3,
    digest: 'digest_3',
    suiscanUrl: 'https://suiscan.xyz/testnet/tx/digest_3',
    timestamp: '2026-11-19T11:00:00.000Z',
    checkpoint: 490,
    status: 'SUCCESS',
    sender: '0x999',
    senderHandle: null,
    protocol: 'iwallet',
    action: 'policy_updated',
    category: 'policy',
    direction: 'SELF',
    title: 'Updated SUI Spending Cap',
    subtitle: 'Passkey Guardrail • Max 2 SUI',
    amountFormatted: '2 SUI Cap',
    counterpartyAddress: null,
    counterpartyHandle: null,
    counterpartyDomain: null,
    spokenDetail: 'Row 3, confirmed: Updated your SUI Passkey spending guardrail cap to 2 SUI.',
    reference: '2000000000',
    summary: '[iwallet] Updated SUI Spending Cap (2 SUI) — SUCCESS',
    moveCalls: [],
    events: [],
    balanceChanges: [],
  },
];

describe('historyVoiceCommands', () => {
  it('resolves numeric, spoken word, ordinal, and latest/last row voice commands', () => {
    const r3 = matchActiveHistoryVoiceCommand('open row 3', { rows: SAMPLE_ROWS });
    assert.equal(r3?.type, 'select_row');
    if (r3?.type === 'select_row') {
      assert.equal(r3.row.rowNumber, 3);
      assert.ok(r3.spokenReply.includes('Row 3'));
    }

    const r2Word = matchActiveHistoryVoiceCommand('show details for number two', {
      rows: SAMPLE_ROWS,
    });
    assert.equal(r2Word?.type, 'select_row');
    if (r2Word?.type === 'select_row') {
      assert.equal(r2Word.row.rowNumber, 2);
    }

    const ordinal = matchActiveHistoryVoiceCommand('open the second transaction', {
      rows: SAMPLE_ROWS,
    });
    assert.equal(ordinal?.type, 'select_row');
    if (ordinal?.type === 'select_row') {
      assert.equal(ordinal.row.rowNumber, 2);
    }

    const latest = matchActiveHistoryVoiceCommand('view the latest transfer', {
      rows: SAMPLE_ROWS,
    });
    assert.equal(latest?.type, 'select_row');
    if (latest?.type === 'select_row') {
      assert.equal(latest.row.rowNumber, 1);
    }
  });

  it('handles next/previous, back to rows, filter, and close panel commands', () => {
    const next = matchActiveHistoryVoiceCommand('next row', {
      rows: SAMPLE_ROWS,
      selectedDigest: 'digest_1',
    });
    assert.equal(next?.type, 'select_row');
    if (next?.type === 'select_row') {
      assert.equal(next.row.rowNumber, 2);
    }

    const back = matchActiveHistoryVoiceCommand('back to all rows', {
      rows: SAMPLE_ROWS,
      selectedDigest: 'digest_2',
    });
    assert.equal(back?.type, 'back_to_list');

    const close = matchActiveHistoryVoiceCommand('close history', {
      rows: SAMPLE_ROWS,
    });
    assert.equal(close?.type, 'close_panel');

    const filterRecv = matchActiveHistoryVoiceCommand('show only received', {
      rows: SAMPLE_ROWS,
    });
    assert.equal(filterRecv?.type, 'filter_category');
    if (filterRecv?.type === 'filter_category') {
      assert.equal(filterRecv.category, 'receive');
    }
  });

  it('returns null for wallet transfers, cross-user history lookups, and semantic questions', () => {
    assert.equal(
      matchActiveHistoryVoiceCommand('send 5 USDC to @david', { rows: SAMPLE_ROWS }),
      null
    );
    assert.equal(
      matchActiveHistoryVoiceCommand("pull up @david's history", { rows: SAMPLE_ROWS }),
      null
    );
    assert.equal(
      matchActiveHistoryVoiceCommand('open the USDC transfer to @david', { rows: SAMPLE_ROWS }),
      null
    );
  });

  it('filters rows by category and search query and normalizes payloads cleanly', () => {
    const filtered = filterHistoryRows(SAMPLE_ROWS, 'all', '@alice');
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0]?.digest, 'digest_2');

    const normalized = normalizeHistoryPanelData({
      identityId: '0x111',
      isSelf: true,
      suinsName: 'chinedu.iwallet.sui',
      transactions: SAMPLE_ROWS,
    });
    assert.equal(normalized?.handle, '@chinedu');
    assert.equal(normalized?.transactions.length, 3);
  });
});
