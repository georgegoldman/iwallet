import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearPendingZkIntentsSession,
  extractMessagesForConversation,
  filterValidPendingZkIntents,
  loadComposerDraft,
  loadPendingZkIntentsSession,
  loadSettingsScrollTop,
  loadStudioWorkspace,
  saveComposerDraft,
  savePendingZkIntentsSession,
  saveSettingsScrollTop,
  saveStudioWorkspace,
  type PersistedPendingZkIntentItem,
} from './workspaceState';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

const NOW = 1_795_000_000_000;

const VALID_INTENT: PersistedPendingZkIntentItem = {
  intentId: 'intent-1',
  intentToken: 'jwt-token-1',
  action: 'deepbook_swap',
  agentName: 'georgegoldman_c85c90_2668',
  amountHuman: '5',
  asset: 'SUI',
  expiresAt: NOW + 120_000,
};

const EXPIRED_INTENT: PersistedPendingZkIntentItem = {
  intentId: 'intent-expired',
  intentToken: 'jwt-token-old',
  action: 'send_asset',
  expiresAt: NOW - 1_000,
};

test('filterValidPendingZkIntents drops expired, duplicate, and malformed intents', () => {
  const valid = filterValidPendingZkIntents(
    [VALID_INTENT, VALID_INTENT, EXPIRED_INTENT, { intentId: 'missing-token', expiresAt: NOW + 50_000 }],
    NOW
  );
  assert.equal(valid.length, 1);
  assert.equal(valid[0]?.intentId, 'intent-1');
});

test('pending ZK intents session persistence isolates by user and prunes expired items', () => {
  const storage = createMemoryStorage();
  savePendingZkIntentsSession('alice@gmail.com', [VALID_INTENT, EXPIRED_INTENT], NOW, storage);

  const aliceLoaded = loadPendingZkIntentsSession('alice@gmail.com', NOW, storage);
  assert.equal(aliceLoaded.length, 1);
  assert.equal(aliceLoaded[0]?.intentId, 'intent-1');

  const bobLoaded = loadPendingZkIntentsSession('bob@gmail.com', NOW, storage);
  assert.equal(bobLoaded.length, 0);

  // Once expired, load returns empty and removes the stale key
  const afterExpiry = loadPendingZkIntentsSession('alice@gmail.com', NOW + 200_000, storage);
  assert.equal(afterExpiry.length, 0);
  assert.equal(storage.getItem('iwallet:ui:alice@gmail.com:pending_intents'), null);
});

test('clearPendingZkIntentsSession clears persisted intents for the active user only', () => {
  const storage = createMemoryStorage();
  savePendingZkIntentsSession('alice@gmail.com', [VALID_INTENT], NOW, storage);
  savePendingZkIntentsSession('bob@gmail.com', [VALID_INTENT], NOW, storage);

  clearPendingZkIntentsSession('alice@gmail.com', storage);

  assert.equal(loadPendingZkIntentsSession('alice@gmail.com', NOW, storage).length, 0);
  assert.equal(loadPendingZkIntentsSession('bob@gmail.com', NOW, storage).length, 1);
});

test('lightweight composer draft and settings scrollTop helpers isolate by user and scrub secrets', () => {
  const storage = createMemoryStorage();
  saveComposerDraft('alice@gmail.com', 'send 5 SUI to @david', storage);
  assert.equal(loadComposerDraft('alice@gmail.com', storage), 'send 5 SUI to @david');
  assert.equal(loadComposerDraft('bob@gmail.com', storage), null);

  // Sensitive secrets must never persist
  saveComposerDraft('alice@gmail.com', 'suiprivkey1qpzry9x8gf2tvdw0s3jn54khce6mua7l123456', storage);
  assert.equal(loadComposerDraft('alice@gmail.com', storage), null);

  saveSettingsScrollTop('alice@gmail.com', 412.7, storage);
  assert.equal(loadSettingsScrollTop('alice@gmail.com', storage), 413);
  assert.equal(loadSettingsScrollTop('bob@gmail.com', storage), null);
});

test('saveStudioWorkspace never wipes non-empty cached messages on pre-hydration empty flushes', () => {
  const storage = createMemoryStorage();
  const existingMessages = [
    { id: 'm1', createdAtMs: NOW, role: 'user', text: 'check my balance' },
    { id: 'm2', createdAtMs: NOW + 1000, role: 'agent', text: 'You have 12.39 SUI.' },
  ];

  saveStudioWorkspace('alice@gmail.com', { messages: existingMessages }, { storageOverride: storage });
  assert.equal(loadStudioWorkspace('alice@gmail.com', storage)?.messages?.length, 2);

  // Pre-hydration empty flush must NOT erase saved messages
  saveStudioWorkspace('alice@gmail.com', { messages: [], activeDrawer: 'wallet' }, { storageOverride: storage });
  const preserved = loadStudioWorkspace('alice@gmail.com', storage);
  assert.equal(preserved?.messages?.length, 2);
  assert.equal(preserved?.activeDrawer, 'wallet');

  // Explicit allowClearMessages clears when requested
  saveStudioWorkspace(
    'alice@gmail.com',
    { messages: [] },
    { allowClearMessages: true, storageOverride: storage }
  );
  assert.equal(loadStudioWorkspace('alice@gmail.com', storage)?.messages?.length, 0);
});

test('saveStudioWorkspace & extractMessagesForConversation NEVER leak Thread A messages into Thread B', () => {
  const storage = createMemoryStorage();
  const mainMsgs = [
    { id: 'main-1', createdAtMs: NOW, role: 'user', text: 'Main thread question' },
    { id: 'main-2', createdAtMs: NOW + 1000, role: 'agent', text: 'Main thread reply' },
  ];

  saveStudioWorkspace(
    'alice@gmail.com',
    { activeConversationId: 'main', messagesConversationId: 'main', messages: mainMsgs },
    { storageOverride: storage }
  );
  assert.equal(extractMessagesForConversation(loadStudioWorkspace('alice@gmail.com', storage), 'main').length, 2);
  assert.equal(extractMessagesForConversation(loadStudioWorkspace('alice@gmail.com', storage), 'conv_new').length, 0);

  // Switching to a brand-new empty thread (without sending `messages` or sending empty `[]`)
  // MUST clear `main`'s cached messages so reload never copies them into `conv_new`!
  saveStudioWorkspace(
    'alice@gmail.com',
    { activeConversationId: 'conv_new' },
    { storageOverride: storage }
  );
  const afterSwitch = loadStudioWorkspace('alice@gmail.com', storage);
  assert.equal(afterSwitch?.activeConversationId, 'conv_new');
  assert.equal(afterSwitch?.messagesConversationId, 'conv_new');
  assert.equal(afterSwitch?.messages?.length, 0);
  assert.equal(extractMessagesForConversation(afterSwitch, 'conv_new').length, 0);

  // Mismatched messagesConversationId patch is rejected rather than contaminating conv_new
  saveStudioWorkspace(
    'alice@gmail.com',
    { activeConversationId: 'conv_new', messagesConversationId: 'main', messages: mainMsgs },
    { storageOverride: storage }
  );
  const afterMismatch = loadStudioWorkspace('alice@gmail.com', storage);
  assert.equal(extractMessagesForConversation(afterMismatch, 'conv_new').length, 0);

  // Legacy snapshot (no messagesConversationId) only hydrates into 'main', never into another thread
  storage.setItem(
    'iwallet:ui:alice@gmail.com:studio',
    JSON.stringify({ messages: mainMsgs })
  );
  const legacySnap = loadStudioWorkspace('alice@gmail.com', storage);
  assert.equal(extractMessagesForConversation(legacySnap, 'main').length, 2);
  assert.equal(extractMessagesForConversation(legacySnap, 'conv_new').length, 0);
});
