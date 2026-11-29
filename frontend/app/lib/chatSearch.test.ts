import assert from 'node:assert/strict';
import test from 'node:test';
import {
  countChatSearchCategories,
  formatSearchDateLabel,
  mergeLocalAndServerSearchHits,
  searchChatMessages,
  splitTextWithHighlights,
  tokenizeSearchQuery,
  type SearchableChatMessage,
  type ServerChatSearchHit,
} from './chatSearch';

const NOW_MS = Date.UTC(2026, 10, 29, 14, 30, 0);

const SAMPLE_MESSAGES: SearchableChatMessage[] = [
  {
    id: 'msg-1',
    createdAtMs: NOW_MS - 3 * 86_400_000,
    role: 'user',
    text: 'Send 15 USDC to @david for team dinner',
    timestamp: '02:10 PM',
  },
  {
    id: 'msg-2',
    createdAtMs: NOW_MS - 3 * 86_400_000 + 2000,
    role: 'agent',
    text: 'Sent 15 USDC to david.iwallet.sui via Groth16 ZK proof.',
    timestamp: '02:10 PM',
    receipts: [
      {
        type: 'TRANSFER',
        title: 'iWallet ZK-SNARK Transfer Receipt — 15 USDC',
        subtitle: 'Sent to david.iwallet.sui',
        status: 'CONFIRMED',
        timestamp: '02:10 PM',
        metrics: [
          { label: 'Amount', value: '15 USDC' },
          { label: 'Recipient', value: 'david.iwallet.sui' },
        ],
        transactions: [
          {
            label: 'ZK Transfer Tx',
            digest: '7xK9pQmR2vN8cW4zB1hT6yL5jF3dS9aE2kU8wX4mPq1A',
            suiscanUrl: 'https://suiscan.xyz/testnet/tx/7xK9pQmR2vN8cW4zB1hT6yL5jF3dS9aE2kU8wX4mPq1A',
          },
        ],
        objects: [{ label: 'Vault', id: '0x8ccf6fecdb03b838efb46d586940f426ad974d82a5e84a357a79bea4f04c1c1b' }],
      },
    ],
  },
  {
    id: 'msg-3',
    createdAtMs: NOW_MS - 86_400_000,
    role: 'user',
    text: 'Swap 5 SUI to USDC on DeepBook',
    timestamp: '09:45 AM',
  },
  {
    id: 'msg-4',
    createdAtMs: NOW_MS - 86_400_000 + 3000,
    role: 'agent',
    text: 'Swapped 5 SUI for ~18.42 USDC on DeepBook.',
    timestamp: '09:45 AM',
    receipts: [
      {
        type: 'SWAP',
        title: 'DeepBook V3 Swap Receipt — SUI → USDC',
        subtitle: 'Atomic ZK-verified CLOB execution',
        status: 'CONFIRMED',
        metrics: [{ label: 'Pool', value: 'SUI_USDC' }],
        transactions: [
          {
            label: 'DeepBook Swap Tx',
            digest: '9bZ2mKpQ4rT7vW1xY8nC3jL6hF5dG0sA2eU9wQ4kRt2B',
            suiscanUrl: 'https://suiscan.xyz/testnet/tx/9bZ2mKpQ4rT7vW1xY8nC3jL6hF5dG0sA2eU9wQ4kRt2B',
          },
        ],
      },
    ],
  },
  {
    id: 'msg-5',
    createdAtMs: NOW_MS - 600_000,
    role: 'agent',
    text: 'Here is the 7D SUI price chart.',
    timestamp: '02:20 PM',
    charts: [{ title: 'SUI / USD (7D)', symbol: 'SUI' }],
  },
];

test('countChatSearchCategories computes exact facet counts across messages', () => {
  const counts = countChatSearchCategories(SAMPLE_MESSAGES);
  assert.equal(counts.all, 5);
  assert.equal(counts.transactions, 2);
  assert.equal(counts.transfers, 1);
  assert.equal(counts.swaps, 1);
  assert.equal(counts.launches, 0);
  assert.equal(counts.charts, 1);
});

test('searchChatMessages finds hidden tx digest not present in prose', () => {
  const hits = searchChatMessages(SAMPLE_MESSAGES, '7xK9pQmR', 'all', NOW_MS);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]?.turnKey, 'msg-2');
  assert.equal(hits[0]?.matchKind, 'tx_digest');
  assert.ok(hits[0]?.matchedDetailLabel?.includes('Digest 7xK9pQ…Pq1A'));
});

test('searchChatMessages supports filter-only newest-first transaction browsing', () => {
  const hits = searchChatMessages(SAMPLE_MESSAGES, '', 'transactions', NOW_MS);
  assert.equal(hits.length, 2);
  assert.equal(hits[0]?.turnKey, 'msg-4');
  assert.equal(hits[0]?.receiptSummary?.badge, 'SWAP');
  assert.equal(hits[1]?.turnKey, 'msg-2');
  assert.equal(hits[1]?.receiptSummary?.badge, 'TRANSFER');
});

test('searchChatMessages matches causal preceding user prompt inside Transactions filter', () => {
  const hits = searchChatMessages(SAMPLE_MESSAGES, 'dinner usdc', 'transactions', NOW_MS);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]?.turnKey, 'msg-2');
  assert.ok(hits[0]?.matchedDetailLabel?.toLowerCase().includes('dinner'));
});

test('searchChatMessages matches @handle, domain, and multi-token quoted queries', () => {
  assert.deepEqual(tokenizeSearchQuery('"15 usdc" @david'), ['15 usdc', '@david']);
  const hits = searchChatMessages(SAMPLE_MESSAGES, '"15 usdc" @david', 'all', NOW_MS);
  assert.equal(hits.length, 2);
  assert.ok(hits.some((h) => h.turnKey === 'msg-1'));
  assert.ok(hits.some((h) => h.turnKey === 'msg-2'));
});

test('mergeLocalAndServerSearchHits preserves local matches and surfaces archive server hits', () => {
  const local = searchChatMessages(SAMPLE_MESSAGES, '7xK9pQmR', 'all', NOW_MS);
  const serverHits: ServerChatSearchHit[] = [
    {
      nodeId: 'msg-2',
      role: 'agent',
      nodeKind: 'tx_receipt',
      lamportClock: 120,
      createdAtMs: NOW_MS - 3 * 86_400_000 + 2000,
      displayTimestamp: '02:10 PM',
      contentText: 'Sent 15 USDC to david.iwallet.sui via Groth16 ZK proof.',
      causalContextText: 'Send 15 USDC to @david for team dinner',
      snippet: 'Sent 15 USDC to david.iwallet.sui',
      matchedDetailLabel: 'Digest 7xK9pQ…Pq1A',
      hasTransaction: true,
      hasChart: false,
      txTypes: ['TRANSFER'],
      txDigests: ['7xK9pQmR2vN8cW4zB1hT6yL5jF3dS9aE2kU8wX4mPq1A'],
      assets: ['USDC'],
      counterparties: ['@david'],
      receiptSummary: {
        type: 'TRANSFER',
        badge: 'TRANSFER',
        tone: 'send',
        title: 'iWallet ZK-SNARK Transfer Receipt — 15 USDC',
        digest: '7xK9pQmR2vN8cW4zB1hT6yL5jF3dS9aE2kU8wX4mPq1A',
      },
      parentIds: ['msg-1'],
      rankScore: 4.5,
      matchKind: 'tx_digest',
    },
    {
      nodeId: 'archive-tx-99',
      role: 'agent',
      nodeKind: 'tx_receipt',
      lamportClock: 12,
      createdAtMs: NOW_MS - 30 * 86_400_000,
      displayTimestamp: '11:00 AM',
      contentText: 'Historical transfer from last month.',
      causalContextText: 'Older dinner transfer',
      snippet: 'Historical transfer from last month.',
      hasTransaction: true,
      hasChart: false,
      txTypes: ['TRANSFER'],
      txDigests: ['7xK9ARCHIVE99999999999999999999999999999999'],
      assets: ['USDC'],
      counterparties: ['@david'],
      receiptSummary: {
        type: 'TRANSFER',
        badge: 'TRANSFER',
        tone: 'send',
        title: 'Archive Transfer Receipt — 25 USDC',
        digest: '7xK9ARCHIVE99999999999999999999999999999999',
      },
      parentIds: [],
      rankScore: 3.1,
      matchKind: 'trigram',
    },
  ];

  const merged = mergeLocalAndServerSearchHits(local, serverHits, SAMPLE_MESSAGES, NOW_MS);
  assert.equal(merged.length, 2);
  const inViewport = merged.find((m) => m.turnKey === 'msg-2');
  assert.equal(inViewport?.source, 'hybrid');
  assert.equal(inViewport?.isHistoricalArchive, false);

  const archiveHit = merged.find((m) => m.nodeId === 'archive-tx-99');
  assert.equal(archiveHit?.source, 'server');
  assert.equal(archiveHit?.isHistoricalArchive, true);
  assert.equal(archiveHit?.messageIndex, -1);
});

test('splitTextWithHighlights safely handles regex metacharacters and overlapping tokens', () => {
  const segs = splitTextWithHighlights('Bought $SUI (+12.5%) via @david!', '$SUI @david (+12.5%)');
  const highlighted = segs.filter((s) => s.highlight).map((s) => s.text);
  assert.deepEqual(highlighted, ['$SUI', '(+12.5%)', '@david']);
  assert.equal(segs.map((s) => s.text).join(''), 'Bought $SUI (+12.5%) via @david!');
});

test('formatSearchDateLabel renders Today, Yesterday, and fallback cleanly', () => {
  assert.ok(formatSearchDateLabel(NOW_MS - 120_000, null, NOW_MS).startsWith('Today ·'));
  assert.ok(formatSearchDateLabel(NOW_MS - 86_400_000, null, NOW_MS).startsWith('Yesterday ·'));
  assert.equal(formatSearchDateLabel(undefined, '03:15 PM', NOW_MS), '03:15 PM');
});
