import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAIN_CONVERSATION_ID,
  DEFAULT_CONVERSATION_TITLE,
  conversationPath,
  createConversationMeta,
  deriveInstantConversationTitle,
  groupConversationsByRecency,
  isEmptyDraftConversation,
  loadConversationState,
  mergeConversationStates,
  parseConversationPath,
  pruneAbandonedEmptyDrafts,
  resolveRouteConversation,
  resolveThreadRoomKey,
  saveConversationState,
  type ChatConversationStoreState,
} from './chatConversations';

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

test('resolveThreadRoomKey preserves legacy base room for main and isolates new threads', () => {
  const base = '0xa35de887586ac1a9e644bc8f1b24a0d54c6eea66b8feef8bfd94297adde8d479';
  assert.equal(resolveThreadRoomKey(base, MAIN_CONVERSATION_ID), base);
  assert.equal(resolveThreadRoomKey(base, undefined), base);
  assert.equal(
    resolveThreadRoomKey(base, 'conv_abc123'),
    `${base}::thread::conv_abc123`
  );
  // Strips unsafe characters from conversation IDs
  assert.equal(
    resolveThreadRoomKey(base, 'conv/../../evil'),
    `${base}::thread::convevil`
  );
});

test('deriveInstantConversationTitle generates crisp titles for wallet, bulk payout, NFT, and chat prompts', () => {
  assert.equal(
    deriveInstantConversationTitle('hey can you please send 10 sui to @david'),
    'Send 10 SUI to @david'
  );
  assert.equal(
    deriveInstantConversationTitle('pay @david 0.5 sui and @johnson 0.5 sui'),
    'Bulk Payout to @david & @johnson'
  );
  assert.equal(
    deriveInstantConversationTitle('split 3 sui equally between @david, @johnson, and @progress'),
    'Bulk Payout (3 Recipients)'
  );
  assert.equal(
    deriveInstantConversationTitle('could you swap 5 sui for usdc'),
    'Swap 5 SUI to USDC'
  );
  assert.equal(
    deriveInstantConversationTitle('what is my wallet balance?'),
    'Wallet Balance Check'
  );
  assert.equal(
    deriveInstantConversationTitle('mint an nft from my cyber dragons collection'),
    'Mint Cyber Dragons NFT'
  );
  assert.equal(
    deriveInstantConversationTitle('add @david to my trusted allowlist'),
    'Trust @david Allowlist'
  );
  assert.equal(
    deriveInstantConversationTitle('help me plan a weekly DCA strategy for SUI'),
    'Plan a Weekly DCA Strategy'
  );
  assert.equal(deriveInstantConversationTitle('   '), DEFAULT_CONVERSATION_TITLE);
});

test('groupConversationsByRecency groups Pinned, Today, Yesterday, 7d, 30d, and Older', () => {
  const now = new Date('2026-12-08T16:00:00Z').getTime();
  const day = 86_400_000;
  const list = [
    createConversationMeta({ id: 'c_old', title: 'Old Chat', nowMs: now - 45 * day }),
    createConversationMeta({ id: 'c_30d', title: 'Two Weeks Ago', nowMs: now - 14 * day }),
    createConversationMeta({ id: 'c_7d', title: 'Three Days Ago', nowMs: now - 3 * day }),
    createConversationMeta({ id: 'c_yest', title: 'Yesterday Chat', nowMs: now - day }),
    createConversationMeta({ id: 'c_today', title: 'Today Chat', nowMs: now - 60_000 }),
    createConversationMeta({ id: 'c_pin', title: 'Pinned Chat', nowMs: now - 20 * day, pinned: true }),
  ];
  const groups = groupConversationsByRecency(list, now);
  assert.deepEqual(
    groups.map((g) => g.label),
    ['Pinned', 'Today', 'Yesterday', 'Previous 7 Days', 'Previous 30 Days', 'Older']
  );
  assert.equal(groups[0]!.items[0]!.id, 'c_pin');
  assert.equal(groups[1]!.items[0]!.id, 'c_today');
});

test('mergeConversationStates preserves user renames, upgrades auto titles, and honors deletion tombstones', () => {
  const local: ChatConversationStoreState = {
    conversations: [
      createConversationMeta({
        id: MAIN_CONVERSATION_ID,
        title: 'My Treasury Desk',
        titleSource: 'user',
        nowMs: 1000,
        messageCount: 12,
      }),
      createConversationMeta({
        id: 'conv_a',
        title: 'Send 5 SUI',
        titleSource: 'heuristic',
        nowMs: 2000,
        messageCount: 2,
      }),
      createConversationMeta({
        id: 'conv_deleted_remote',
        title: 'Old Temp Thread',
        titleSource: 'heuristic',
        nowMs: 1500,
        messageCount: 1,
      }),
    ],
    activeConversationId: 'conv_a',
    deletedIds: ['conv_deleted_local'],
  };

  const remote = {
    conversations: [
      createConversationMeta({
        id: MAIN_CONVERSATION_ID,
        title: 'AI Attempted Overwrite',
        titleSource: 'ai',
        nowMs: 5000,
        messageCount: 14,
      }),
      createConversationMeta({
        id: 'conv_a',
        title: 'Transfer 5 SUI to David',
        titleSource: 'ai',
        nowMs: 3000,
        messageCount: 4,
      }),
      createConversationMeta({
        id: 'conv_deleted_local',
        title: 'Should Stay Deleted',
        titleSource: 'heuristic',
        nowMs: 4000,
        messageCount: 2,
      }),
      createConversationMeta({
        id: 'conv_mobile',
        title: 'Mobile NFT Mint',
        titleSource: 'ai',
        nowMs: 6000,
        messageCount: 3,
      }),
    ],
    deletedIds: ['conv_deleted_remote'],
  };

  const merged = mergeConversationStates(local, remote);
  const byId = new Map(merged.conversations.map((c) => [c.id, c]));

  // User manual title wins over newer remote AI title
  assert.equal(byId.get(MAIN_CONVERSATION_ID)?.title, 'My Treasury Desk');
  assert.equal(byId.get(MAIN_CONVERSATION_ID)?.messageCount, 14);

  // AI title upgrades heuristic title
  assert.equal(byId.get('conv_a')?.title, 'Transfer 5 SUI to David');
  assert.equal(byId.get('conv_a')?.titleSource, 'ai');

  // Remote thread merged in
  assert.equal(byId.get('conv_mobile')?.title, 'Mobile NFT Mint');

  // Both local and remote tombstones respected
  assert.equal(byId.has('conv_deleted_local'), false);
  assert.equal(byId.has('conv_deleted_remote'), false);
});

test('loadConversationState and saveConversationState isolate per-user storage cleanly', () => {
  const storage = makeMemoryStorage();
  const stateA: ChatConversationStoreState = {
    conversations: [
      createConversationMeta({ id: MAIN_CONVERSATION_ID, title: 'Alice Main', messageCount: 2, nowMs: 1000 }),
    ],
    activeConversationId: MAIN_CONVERSATION_ID,
    deletedIds: [],
  };
  const stateB: ChatConversationStoreState = {
    conversations: [
      createConversationMeta({ id: MAIN_CONVERSATION_ID, title: 'Bob Main', messageCount: 1, nowMs: 2000 }),
    ],
    activeConversationId: MAIN_CONVERSATION_ID,
    deletedIds: [],
  };

  saveConversationState('0xalice', stateA, storage);
  saveConversationState('0xbob', stateB, storage);

  assert.equal(loadConversationState('0xalice', storage)?.conversations[0]?.title, 'Alice Main');
  assert.equal(loadConversationState('0xbob', storage)?.conversations[0]?.title, 'Bob Main');
  assert.equal(loadConversationState('default', storage), null);
});

test('abandoned empty New Chat drafts vanish cleanly when switching away or persisting', () => {
  const realChat = createConversationMeta({
    id: 'conv_real',
    title: 'Send 5 SUI to @david',
    titleSource: 'heuristic',
    messageCount: 2,
    lastMessagePreview: 'Sent 5 SUI to @david',
    nowMs: 2000,
  });
  const emptyDraft = createConversationMeta({
    id: 'conv_blank',
    title: DEFAULT_CONVERSATION_TITLE,
    titleSource: 'default',
    messageCount: 0,
    nowMs: 3000,
  });
  const renamedEmpty = createConversationMeta({
    id: 'conv_named',
    title: 'Planned Payroll',
    titleSource: 'user',
    messageCount: 0,
    nowMs: 2500,
  });

  assert.equal(isEmptyDraftConversation(emptyDraft), true);
  assert.equal(isEmptyDraftConversation(realChat), false);
  assert.equal(isEmptyDraftConversation(renamedEmpty), false);

  // Switching to conv_real prunes abandoned emptyDraft while keeping realChat & renamedEmpty
  const pruned = pruneAbandonedEmptyDrafts([emptyDraft, renamedEmpty, realChat], 'conv_real');
  assert.deepEqual(
    pruned.map((c) => c.id),
    ['conv_named', 'conv_real']
  );

  // Saving drops unused empty drafts from localStorage so they never reappear on reload
  const storage = makeMemoryStorage();
  saveConversationState(
    '0xuser',
    {
      conversations: [emptyDraft, realChat],
      activeConversationId: 'conv_blank',
      deletedIds: [],
    },
    storage
  );
  const reloaded = loadConversationState('0xuser', storage);
  assert.deepEqual(
    reloaded?.conversations.map((c) => c.id),
    ['conv_real']
  );
  assert.equal(reloaded?.activeConversationId, 'conv_real');
});

test('conversationPath / parseConversationPath round-trip', () => {
  assert.equal(conversationPath('conv_abc_123'), '/chat/conv_abc_123');
  assert.equal(parseConversationPath('/chat/conv_abc_123'), 'conv_abc_123');
  assert.equal(parseConversationPath('/chat/conv_abc_123/'), 'conv_abc_123');
  assert.equal(parseConversationPath('/chat/main'), 'main');
  assert.equal(parseConversationPath('/chat'), null);
  assert.equal(parseConversationPath('/'), null);
  assert.equal(parseConversationPath('/settings'), null);
  assert.equal(parseConversationPath('/chat/%%%'), null);
});

function storeOf(
  convs: ReturnType<typeof createConversationMeta>[],
  extra?: Partial<ChatConversationStoreState>
): ChatConversationStoreState {
  return { conversations: convs, activeConversationId: convs[0]!.id, deletedIds: [], ...extra };
}

test('resolveRouteConversation opens a known conversation from its route id', () => {
  const a = createConversationMeta({ id: 'conv_a', title: 'Alpha', messageCount: 2 });
  const b = createConversationMeta({ id: 'conv_b', title: 'Beta', messageCount: 1 });
  const res = resolveRouteConversation(storeOf([a, b]), { routeConversationId: 'conv_b', startNewChat: false });
  assert.equal(res.activeConversationId, 'conv_b');
  assert.equal(res.conversations.length, 2);
  assert.equal(res.redirectHome, false);
});

test('resolveRouteConversation starts a fresh chat on the home route', () => {
  const a = createConversationMeta({ id: 'conv_a', title: 'Alpha', messageCount: 2 });
  const res = resolveRouteConversation(storeOf([a]), { startNewChat: true });
  assert.notEqual(res.activeConversationId, 'conv_a');
  assert.equal(res.conversations.length, 2);
  assert.equal(isEmptyDraftConversation(res.conversations[0]), true);
});

test('resolveRouteConversation reuses an existing blank draft instead of duplicating', () => {
  const a = createConversationMeta({ id: 'conv_a', title: 'Alpha', messageCount: 2 });
  const blank = createConversationMeta({ id: 'conv_blank' });
  const res = resolveRouteConversation(storeOf([a, blank]), { startNewChat: true });
  assert.equal(res.activeConversationId, 'conv_blank');
  assert.equal(res.conversations.length, 2);
});

test('resolveRouteConversation creates a placeholder for unknown ids and a new chat for deleted ids', () => {
  const a = createConversationMeta({ id: 'conv_a', title: 'Alpha', messageCount: 2 });
  const unknown = resolveRouteConversation(storeOf([a]), { routeConversationId: 'conv_zzz', startNewChat: false });
  assert.equal(unknown.activeConversationId, 'conv_zzz');
  assert.equal(unknown.redirectHome, false);
  const deleted = resolveRouteConversation(storeOf([a], { deletedIds: ['conv_gone'] }), {
    routeConversationId: 'conv_gone',
    startNewChat: false,
  });
  assert.notEqual(deleted.activeConversationId, 'conv_gone');
  assert.equal(deleted.redirectHome, true);
});

test('resolveRouteConversation keeps the stored active conversation for non-chat views', () => {
  const a = createConversationMeta({ id: 'conv_a', title: 'Alpha', messageCount: 2 });
  const b = createConversationMeta({ id: 'conv_b', title: 'Beta', messageCount: 1 });
  const res = resolveRouteConversation(storeOf([a, b], { activeConversationId: 'conv_b' }), { startNewChat: false });
  assert.equal(res.activeConversationId, 'conv_b');
  assert.equal(res.conversations.length, 2);
});
