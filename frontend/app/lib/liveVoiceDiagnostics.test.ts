import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatLiveVoiceUnavailableMessage,
  formatLiveWebSocketFailureMessage,
  isLocalBrowserHost,
  reduceLiveWorkerProgressRun,
  shouldClearWorkerProgressOnTurnComplete,
  shouldDeferThinkingUiState,
} from './liveVoiceDiagnostics';

test('isLocalBrowserHost detects localhost and 127.0.0.1 only', () => {
  assert.equal(isLocalBrowserHost('localhost'), true);
  assert.equal(isLocalBrowserHost('127.0.0.1'), true);
  assert.equal(isLocalBrowserHost('iwallet.vercel.app'), false);
});

test('formatLiveVoiceUnavailableMessage keeps backend/.env hint locally and shows active backend origin on live', () => {
  const localMsg = formatLiveVoiceUnavailableMessage(
    {
      backendUrl: 'http://localhost:3001',
      reachable: true,
      httpStatus: 200,
      reason: 'MISSING_GEMINI_API_KEY',
      environment: 'development',
      commitSha: null,
    },
    true
  );
  assert.match(localMsg, /backend\/\.env/);

  const liveMsg = formatLiveVoiceUnavailableMessage(
    {
      backendUrl: 'https://iwallet-api.up.railway.app',
      reachable: true,
      httpStatus: 200,
      reason: 'MISSING_GEMINI_API_KEY',
      environment: 'production',
      commitSha: '8fbbf16',
      matchedEnvKeys: [],
    },
    false
  );
  assert.equal(liveMsg.includes('backend/.env'), false);
  assert.match(liveMsg, /https:\/\/iwallet-api\.up\.railway\.app \[build 8fbbf16\]/);
  assert.match(liveMsg, /0 GEMINI\* variables found in active container/);

  const liveTypoMsg = formatLiveVoiceUnavailableMessage(
    {
      backendUrl: 'https://iwallet-api.up.railway.app',
      reachable: true,
      httpStatus: 200,
      reason: 'MISSING_GEMINI_API_KEY',
      environment: 'production',
      commitSha: '7b96196',
      matchedEnvKeys: ['GEMINI_API_KEY (empty)', 'NEXT_PUBLIC_GEMINI_API_KEY'],
    },
    false
  );
  assert.match(liveTypoMsg, /container keys found: GEMINI_API_KEY \(empty\), NEXT_PUBLIC_GEMINI_API_KEY/);
});

test('formatLiveVoiceUnavailableMessage surfaces 404 branch mismatch clearly in production', () => {
  const msg = formatLiveVoiceUnavailableMessage(
    {
      backendUrl: 'https://iwallet-api.up.railway.app',
      reachable: false,
      httpStatus: 404,
      reason: null,
      environment: null,
      commitSha: null,
    },
    false
  );
  assert.match(msg, /404/);
  assert.match(msg, /dev branch/i);
});

test('formatLiveWebSocketFailureMessage flags missing NEXT_PUBLIC_BACKEND_URL when wss hits Vercel host', () => {
  const vercelWsMsg = formatLiveWebSocketFailureMessage({
    wsBase: 'wss://iwallet-app.vercel.app',
    isLocalHost: false,
    windowOrigin: 'https://iwallet-app.vercel.app',
  });
  assert.match(vercelWsMsg, /NEXT_PUBLIC_BACKEND_URL/);

  const railwayWsMsg = formatLiveWebSocketFailureMessage({
    wsBase: 'wss://iwallet-api.up.railway.app',
    isLocalHost: false,
    windowOrigin: 'https://iwallet-app.vercel.app',
  });
  assert.equal(railwayWsMsg.includes('NEXT_PUBLIC_BACKEND_URL'), false);
  assert.match(railwayWsMsg, /wss:\/\/iwallet-api\.up\.railway\.app\/ws\/live-voice/);
});

test('reduceLiveWorkerProgressRun updates matching runId+stageId milestones cleanly in order', () => {
  const t0 = 1_760_000_000_000;
  let run = reduceLiveWorkerProgressRun(null, {
    runId: 'mr-1',
    worker: 'market-research-agent',
    workerLabel: 'Market Analyst & Prediction Agent',
    stageId: 'scan',
    label: 'Scanning live Sui DEX pools…',
    status: 'running',
    memoryVersion: 'v2',
    startedAtMs: t0,
    elapsedMs: 5,
  });
  assert.equal(run.steps.length, 1);
  assert.equal(run.steps[0]?.status, 'running');
  assert.equal(run.memoryVersion, 'v2');

  run = reduceLiveWorkerProgressRun(run, {
    runId: 'mr-1',
    worker: 'market-research-agent',
    workerLabel: 'Market Analyst & Prediction Agent',
    stageId: 'scan',
    label: 'Scanned 4 Sui setups → Lead: HAEDAL',
    detail: 'HAEDAL, HASUI, MAGMA, DEEP',
    status: 'done',
    memoryVersion: 'v2',
    startedAtMs: t0,
    elapsedMs: 850,
  });
  assert.equal(run.steps.length, 1);
  assert.equal(run.steps[0]?.status, 'done');
  assert.equal(run.steps[0]?.detail, 'HAEDAL, HASUI, MAGMA, DEEP');

  run = reduceLiveWorkerProgressRun(run, {
    runId: 'mr-1',
    worker: 'market-research-agent',
    workerLabel: 'Market Analyst & Prediction Agent',
    stageId: 'forecast',
    label: 'Computing EWMA forecast…',
    status: 'done',
    memoryVersion: 'v3',
    startedAtMs: t0,
    elapsedMs: 900,
  });
  assert.equal(run.steps.length, 2);
  assert.equal(run.steps[1]?.stageId, 'forecast');
  assert.equal(run.memoryVersion, 'v3');
});

test('shouldDeferThinkingUiState and shouldClearWorkerProgressOnTurnComplete keep audio & progress smooth', () => {
  assert.equal(shouldDeferThinkingUiState('thinking', true), true);
  assert.equal(shouldDeferThinkingUiState('thinking', false), false);
  assert.equal(shouldDeferThinkingUiState('listening', true), false);

  assert.equal(shouldClearWorkerProgressOnTurnComplete({ workerPending: true }), false);
  assert.equal(shouldClearWorkerProgressOnTurnComplete({ workerPending: false }), true);
  assert.equal(shouldClearWorkerProgressOnTurnComplete({}), true);
});
