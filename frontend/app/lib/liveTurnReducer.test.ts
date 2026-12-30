import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyFinalInputTranscript,
  applyFinalOutputTranscript,
  applyTurnArtifacts,
  liveTurnAgentId,
  liveTurnUserId,
  type LiveChatMessage,
} from './liveTurnReducer';
import {
  describePendingZkIntentUi,
  sanitizeAgentDisplayText,
} from './sanitizeDisplayText';

const ART = 'art_abc123def456';
const T0 = 1_796_140_000_000;

const payload = (over: Record<string, any> = {}) => ({
  artifactId: ART,
  userText: 'check wallet balance',
  reply: 'Your live balances are as follows: 12.39675 SUI, 0.00 USDC.',
  steps: [{ tool: 'get_agent_wallet_assets', args: {}, result: '{}' }],
  receipts: [],
  ...over,
});

const counts = (msgs: LiveChatMessage[]) => ({
  user: msgs.filter((m) => m.role === 'user').length,
  agent: msgs.filter((m) => m.role === 'agent').length,
});

test('input_final -> artifacts -> output_final yields exactly 1 user + 1 agent', () => {
  let m: LiveChatMessage[] = [];
  m = applyFinalInputTranscript(m, 'what is my balance?', T0);
  m = applyTurnArtifacts(m, payload(), T0 + 1000);
  m = applyFinalOutputTranscript(m, 'You currently have 12.39675 SUI.', T0 + 2000);
  assert.deepEqual(counts(m), { user: 1, agent: 1 });
  assert.equal(m.find((x) => x.role === 'agent')!.id, `${ART}:a`);
  assert.equal(m.find((x) => x.role === 'user')!.id, `${ART}:u`);
});

test('artifacts -> output_final -> input_final still yields 1 user + 1 agent', () => {
  let m: LiveChatMessage[] = [];
  m = applyTurnArtifacts(m, payload(), T0);
  m = applyFinalOutputTranscript(m, 'You currently have 12.39675 SUI.', T0 + 500);
  m = applyFinalInputTranscript(m, 'what is my balance?', T0 + 800);
  assert.deepEqual(counts(m), { user: 1, agent: 1 });
});

test('output_final before artifacts does not create a second agent bubble', () => {
  let m: LiveChatMessage[] = [];
  m = applyFinalInputTranscript(m, 'what is my balance?', T0);
  m = applyFinalOutputTranscript(m, 'You currently have 12.39675 SUI.', T0 + 300);
  m = applyTurnArtifacts(m, payload(), T0 + 900);
  assert.deepEqual(counts(m), { user: 1, agent: 1 });
  assert.equal(m.find((x) => x.role === 'agent')!.steps?.length, 1, 'artifact steps must land on the single bubble');
});

test('artifacts replayed twice (session resume) never add a second bubble', () => {
  let m: LiveChatMessage[] = [];
  m = applyFinalInputTranscript(m, 'what is my balance?', T0);
  m = applyTurnArtifacts(m, payload(), T0 + 1000);
  m = applyTurnArtifacts(m, payload(), T0 + 5000);
  assert.deepEqual(counts(m), { user: 1, agent: 1 });
});

test('artifacts replayed after a page refresh (id already in state) update in place', () => {
  const hydrated: LiveChatMessage[] = [
    { id: `${ART}:u`, role: 'user', text: 'what is my balance?', createdAtMs: T0 },
    { id: `${ART}:a`, role: 'agent', text: 'Your live balances are as follows: 12.39675 SUI.', createdAtMs: T0 + 1 },
  ];
  const m = applyTurnArtifacts(hydrated, payload(), T0 + 60_000);
  assert.deepEqual(counts(m), { user: 1, agent: 1 });
});

test('server row that arrived first via chat_updated is reused instead of duplicated', () => {
  const serverFirst: LiveChatMessage[] = [
    { id: `${ART}:u`, role: 'user', text: 'check wallet balance', createdAtMs: T0 },
    { id: `${ART}:a`, role: 'agent', text: 'Your live balances are as follows: 12.39675 SUI.', createdAtMs: T0 + 1 },
  ];
  let m = applyFinalInputTranscript(serverFirst, 'what is my balance?', T0 + 100);
  m = applyTurnArtifacts(m, payload(), T0 + 900);
  assert.deepEqual(counts(m), { user: 1, agent: 1 });
});

test('two different voice commands still produce two turns', () => {
  let m: LiveChatMessage[] = [];
  m = applyFinalInputTranscript(m, 'what is my balance?', T0);
  m = applyTurnArtifacts(m, payload(), T0 + 1000);
  m = applyFinalInputTranscript(m, 'send one sui to alice', T0 + 120_000);
  m = applyTurnArtifacts(
    m,
    payload({
      artifactId: 'art_zzz999',
      userText: 'send one sui to alice',
      reply: 'Who is alice?',
      steps: [{ tool: 'send_asset', args: {}, result: '{}' }],
    }),
    T0 + 121_000
  );
  assert.deepEqual(counts(m), { user: 2, agent: 2 });
});

test('multiple workerPending spoken confirmations & orchestration updates coalesce into ONE bubble before turn_artifacts upgrades it', () => {
  let m: LiveChatMessage[] = [];
  m = applyFinalInputTranscript(m, 'Analyze the Sui market for 7 days', T0, { ts: '2:49 PM' });
  // Beat 1: Immediate spoken confirmation while worker is still running
  m = applyFinalOutputTranscript(m, "Got it — I'm scanning live Sui DEX liquidity now.", T0 + 400, {
    ts: '2:49 PM',
    workerPending: true,
  });
  // Beat 2: Mid-flight orchestration update a few seconds later (even if clock minute rolled over)
  m = applyFinalOutputTranscript(m, "I'm putting your 7-day scenario outlook together now.", T0 + 4000, {
    ts: '2:50 PM',
    workerPending: true,
  });
  assert.deepEqual(counts(m), { user: 1, agent: 1 });
  assert.equal(m[1]?.text, "I'm putting your 7-day scenario outlook together now.");

  // Beat 3: Worker finishes and upgrades the single bubble to `${artifactId}:a`
  m = applyTurnArtifacts(
    m,
    {
      artifactId: 'art_mkt_1',
      userText: 'Analyze the Sui market for 7 days',
      reply: 'Based on live market observations, SUI trades near $3.42 with balanced accumulation.',
      steps: [{ tool: 'predict_market_outlook', args: {}, result: '{}' }],
    },
    T0 + 6000,
    { ts: '2:50 PM' }
  );
  assert.deepEqual(counts(m), { user: 1, agent: 1 });
  assert.equal(m[0]?.id, liveTurnUserId('art_mkt_1'));
  assert.equal(m[1]?.id, liveTurnAgentId('art_mkt_1'));
});

test('sanitizeAgentDisplayText converts leaked raw MCP JSON & Sui gas errors into clean user messages', () => {
  const leakedJson = JSON.stringify(
    {
      ok: false,
      errorCode: 'INSUFFICIENT_IWALLET_BALANCE',
      retryable: false,
      error: 'Error launching NFT collection: Transaction resolution failed: InsufficientGas',
      _mcp: {
        server: 'iwallet-wallet-kiosk-launch-mcp',
        tool: 'launch_nft_collection',
        durationMs: 24441,
      },
    },
    null,
    2
  );
  const cleaned = sanitizeAgentDisplayText(leakedJson);
  assert.equal(
    cleaned,
    'There was a problem trying to create your NFT collection. Please try again in a moment.'
  );
  assert.doesNotMatch(cleaned, /_mcp|InsufficientGas|errorCode|\{/);

  // Normal natural prose passes through untouched
  const normal = 'Your NFT collection "Car Racing Lagos" is live on Sui.';
  assert.equal(sanitizeAgentDisplayText(normal), normal);

  // Robotic ZK/internal-slug prose is rewritten into warm conversational copy
  const robotic = 'Generating your Groth16 ZK proof and submitting your nft gas share on-chain now...';
  const cleanedRobotic = sanitizeAgentDisplayText(robotic);
  assert.doesNotMatch(cleanedRobotic, /groth16|zk|proof|gas share|on-chain/i);

  const cleanedTrailing = sanitizeAgentDisplayText(
    'Swapped 5 SUI for ~18.42 USDC on DeepBook via Groth16 ZK proof.'
  );
  assert.equal(cleanedTrailing, 'Swapped 5 SUI for ~18.42 USDC on DeepBook.');

  // Pending intent UI helper avoids duplicate "1.129 SUI SUI", "nft gas share", and ZK jargon
  const launchUi = describePendingZkIntentUi({
    action: 'nft_gas_share',
    amountHuman: '1.129 SUI',
    asset: 'SUI',
    actionPayload: { method: 'launchCollection', input: { name: 'Car Racing Lagos' } },
  });
  assert.doesNotMatch(launchUi.preparingLabel, /proof|groth16|zk|gas share|SUI SUI/i);
  assert.doesNotMatch(launchUi.preparedDoneLabel, /proof|groth16|zk/i);
  assert.doesNotMatch(launchUi.submittingLabel, /proof|groth16|zk|gas share/i);
  assert.doesNotMatch(launchUi.bannerLabel, /proof|groth16|zk|gas share|SUI SUI/i);
  assert.match(launchUi.completedReply({}), /Car Racing Lagos/);

  const sendUi = describePendingZkIntentUi({
    action: 'send_asset',
    amountHuman: '1.129 SUI',
    asset: 'SUI',
    suinsRecipient: 'david.iwallet.sui',
  });
  assert.doesNotMatch(sendUi.bannerLabel, /SUI SUI|groth16|zk|proof/i);
  assert.match(sendUi.bannerLabel, /1\.129 SUI to @david/);
});

test('interactive A2UI / NFT Studio turn_artifacts preserves exact text-mode caption & surfaces when final spoken transcript arrives', () => {
  const chooserSurface = {
    version: '1.0',
    kind: 'a2ui_surface',
    surfaceId: 'nft_chooser_1',
    catalogId: 'iwallet.v1',
    presentation: 'inline',
    deterministic: true,
    rootId: 'root',
    components: [{ id: 'root', component: 'iwallet:NftCollectionChooser', props: { collections: [] } }],
    dataModel: {},
  };

  let m: LiveChatMessage[] = [];
  m = applyFinalInputTranscript(m, 'I want to mint an NFT', T0, { ts: '9:10 PM' });
  m = applyTurnArtifacts(
    m,
    {
      artifactId: 'art_mint_ui_1',
      userText: 'I want to mint an NFT',
      reply: 'Select a collection below to mint from, or create a new collection.',
      steps: [{ tool: 'list_nft_collections', args: {}, result: '{}' }],
      receipts: [],
      a2uiSurfaces: [chooserSurface],
    },
    T0 + 400,
    { ts: '9:10 PM' }
  );
  // Gemini Live speaks a conversational summary after the card is already displayed
  m = applyFinalOutputTranscript(
    m,
    'Sure thing! I pulled up your collections right here on screen so you can tap whichever one you like.',
    T0 + 1200,
    { ts: '9:10 PM' }
  );

  assert.deepEqual(counts(m), { user: 1, agent: 1 });
  const agentMsg = m.find((x) => x.role === 'agent')!;
  assert.equal(agentMsg.id, liveTurnAgentId('art_mint_ui_1'));
  assert.equal(agentMsg.text, 'Select a collection below to mint from, or create a new collection.');
  assert.equal(agentMsg.a2uiSurfaces?.length, 1);
  assert.equal(agentMsg.a2uiSurfaces?.[0]?.surfaceId, 'nft_chooser_1');
});

test('applyTurnArtifacts renders worker replies and pending confirmation artifacts even when steps is empty', () => {
  let m: LiveChatMessage[] = [];
  m = applyFinalInputTranscript(m, 'Send 5 SUI to external wallet', T0, { ts: '9:15 PM' });
  m = applyTurnArtifacts(
    m,
    {
      artifactId: 'art_confirm_1',
      userText: 'Send 5 SUI to external wallet',
      reply: 'Please confirm sending 5 SUI to external.sui.',
      steps: [],
      receipts: [],
      hasPendingAction: true,
    },
    T0 + 500,
    { ts: '9:15 PM' }
  );
  assert.deepEqual(counts(m), { user: 1, agent: 1 });
  assert.equal(m[1]?.text, 'Please confirm sending 5 SUI to external.sui.');
});

test('applyFinalOutputTranscript NEVER overwrites live cross-chain progress, Passkey prompts, errors, or explorer links', () => {
  let m: LiveChatMessage[] = [];
  m = applyFinalInputTranscript(m, 'send SUI equivalent to 1 XLM to @test', T0, { ts: '17:19' });
  m = applyTurnArtifacts(
    m,
    {
      artifactId: 'art_ni_bridge_1',
      userText: 'send SUI equivalent to 1 XLM to @test',
      reply: 'Sending 0.197779 SUI to @test now — bridging ~0.2344 SUI from your Stellar XLM…',
      steps: [{ tool: 'near_intents_prepare_swap', args: {}, result: '{}' }],
      receipts: [],
      hasPendingAction: true,
    },
    T0 + 800,
    { ts: '17:19' }
  );

  // Client-side execution updates the bubble with live progress + clickable explorer link
  const progressText =
    'Sending 0.197779 SUI to @test…\n• Confirm with your Passkey to activate your Stellar ZK Vault…\n• [Track on NEAR Intents](https://explorer.near-intents.org/transactions/GABC123)';
  m = m.map((msg) =>
    msg.id === liveTurnAgentId('art_ni_bridge_1')
      ? { ...msg, text: progressText, liveExecutionOwned: true }
      : msg
  );

  // Gemini Live finishes speaking its short summary 2 seconds later — must NOT clobber progress or links!
  m = applyFinalOutputTranscript(m, "I'm sending 0.197779 SUI to @test now.", T0 + 2500, {
    ts: '17:19',
  });

  assert.deepEqual(counts(m), { user: 1, agent: 1 });
  const agentMsg = m.find((x) => x.role === 'agent')!;
  assert.equal(agentMsg.text, progressText);
  assert.match(agentMsg.text, /explorer\.near-intents\.org\/transactions\/GABC123/);
});
