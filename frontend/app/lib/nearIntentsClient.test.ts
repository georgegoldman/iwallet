import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildNearIntentsBridgeProgressLine,
  formatBridgeElapsed,
  formatNearIntentsEtaLabel,
  needsPasskeyGestureForStellarVaultInit,
  pollNearIntentsSettlement,
  type NearIntentsFundingPlanClient,
  type NearIntentsStatusClient,
} from './nearIntentsClient';

function makeStatus(overrides: Partial<NearIntentsStatusClient> = {}): NearIntentsStatusClient {
  return {
    ok: true,
    depositAddress: '0xd0c2b59eccd17ee695f67e7d19de593bf979ea500ef9badb7682e8ddb0ed9a50',
    depositMemo: null,
    status: 'PROCESSING',
    isTerminal: false,
    isSuccess: false,
    originChain: 'sui',
    destinationChain: 'stellar',
    originSymbol: 'USDC',
    destinationSymbol: 'XLM',
    amountInFormatted: '0.121776',
    amountOutFormatted: '1.0',
    originTxHashes: ['6tmWqTtQNnfhD1CzVkeeXi76JkLSoDqgTRjB38i1Gpwr'],
    destinationTxHashes: [],
    originExplorerUrls: [],
    destinationExplorerUrls: [],
    intentsExplorerUrl:
      'https://explorer.near-intents.org/transactions/0xd0c2b59eccd17ee695f67e7d19de593bf979ea500ef9badb7682e8ddb0ed9a50',
    updatedAt: '2026-12-29T13:53:36.000Z',
    ...overrides,
  };
}

test('formatNearIntentsEtaLabel uses honest 1-4 min range for Stellar legs and seconds for non-Stellar legs', () => {
  assert.equal(formatNearIntentsEtaLabel('sui', 'stellar', 42), '~1–4 min');
  assert.equal(formatNearIntentsEtaLabel('stellar', 'sui', 36), '~1–4 min');
  assert.equal(formatNearIntentsEtaLabel('sui', 'sol', 28), '~28s');
  assert.equal(formatNearIntentsEtaLabel('sui', 'base', null), '~35s');
});

test('formatBridgeElapsed formats seconds and minutes cleanly', () => {
  assert.equal(formatBridgeElapsed(0), '0s');
  assert.equal(formatBridgeElapsed(42), '42s');
  assert.equal(formatBridgeElapsed(95), '1m 35s');
  assert.equal(formatBridgeElapsed(334), '5m 34s');
});

test('buildNearIntentsBridgeProgressLine renders live phaseLabel, elapsed time, and explorer link', () => {
  const line = buildNearIntentsBridgeProgressLine({
    baseLabel: 'Bridging 1.0 XLM top-up to Stellar via NEAR Intents',
    status: makeStatus({
      bridgePhase: 'relaying_to_destination',
      phaseLabel: 'Swapped on NEAR — awaiting Stellar bridge relayer',
    }),
    elapsedSec: 125,
    originChain: 'sui',
    destinationChain: 'stellar',
    timeEstimateSec: 42,
    explorerIntentsUrl: 'https://explorer.near-intents.org/transactions/0xabc',
  });
  assert.match(line, /Swapped on NEAR — awaiting Stellar bridge relayer/);
  assert.match(line, /2m 05s elapsed/);
  assert.match(line, /typically 1–4 min/);
  assert.match(line, /\[Track live\]\(https:\/\/explorer\.near-intents\.org\/transactions\/0xabc\)/);
});

test('pollNearIntentsSettlement uses adaptive backoff and completes a 5m34s Stellar bridge without timing out at 3 min', async () => {
  let fakeNowMs = 1_700_000_000_000;
  const startMs = fakeNowMs;
  const recordedDelays: number[] = [];
  const tickElapsedList: number[] = [];
  let fetchCalls = 0;

  const result = await pollNearIntentsSettlement({
    depositAddress: '0xdep',
    maxWaitMs: 600_000,
    startedAtMs: startMs,
    nowFn: () => fakeNowMs,
    sleepFn: async (ms) => {
      recordedDelays.push(ms);
      fakeNowMs += ms;
    },
    fetchStatusFn: async () => {
      fetchCalls++;
      const elapsedSec = Math.floor((fakeNowMs - startMs) / 1000);
      // Simulate transient network hiccup once at ~60s
      if (fetchCalls === 20) {
        throw new Error('temporary network hiccup');
      }
      if (elapsedSec >= 334) {
        return makeStatus({
          status: 'SUCCESS',
          isTerminal: true,
          isSuccess: true,
          bridgePhase: 'settled',
          destinationTxHashes: ['27bb9ba961696ca6b86912de25bff5808d32aac75c89a643362e6e99674cfb6f'],
        });
      }
      return makeStatus({
        bridgePhase: elapsedSec >= 66 ? 'relaying_to_destination' : 'swapping_on_near',
        phaseLabel:
          elapsedSec >= 66
            ? 'Swapped on NEAR — awaiting Stellar bridge relayer'
            : 'Swapping USDC → XLM via NEAR Intents solvers',
      });
    },
    onTick: (elapsedSec) => {
      tickElapsedList.push(elapsedSec);
    },
  });

  assert.equal(result?.isSuccess, true);
  assert.equal(result?.status, 'SUCCESS');
  assert.ok(recordedDelays.includes(3_000), 'Should poll every 3s during the first 2 minutes');
  assert.ok(recordedDelays.includes(5_000), 'Should back off to 5s between 2 and 5 minutes');
  assert.ok(recordedDelays.includes(8_000), 'Should back off to 8s after 5 minutes');
  assert.ok((tickElapsedList.at(-1) ?? 0) >= 334);
});

test('pollNearIntentsSettlement with pollImmediately checks tick 0 without sleeping for resumed swaps', async () => {
  let sleeps = 0;
  const result = await pollNearIntentsSettlement({
    depositAddress: '0xdep',
    pollImmediately: true,
    sleepFn: async () => {
      sleeps++;
    },
    fetchStatusFn: async () =>
      makeStatus({
        status: 'SUCCESS',
        isTerminal: true,
        isSuccess: true,
        bridgePhase: 'settled',
      }),
  });

  assert.equal(result?.isSuccess, true);
  assert.equal(sleeps, 0);
});

test('needsPasskeyGestureForStellarVaultInit gates uninitialized Passkey Smart-Account vaults on a user gesture', () => {
  const passkeyAccountId = 'CBCIM3PSJ7D7IPX3YWU7JWQEECMJPCM6D6FNKDEKRVPI7ZGGRWZDMJ5C';
  const deviceG = 'GBDNANYPZVVNG2OA4HVNWVCJ7E6LYSBVXMCSYCIVZ2KVSUR5T2EYRY3N';
  const basePlan: NearIntentsFundingPlanClient = {
    rail: 'stellar_memo_payment',
    network: 'mainnet',
    ownerAddress: deviceG,
    vaultOwnerAddress: passkeyAccountId,
    vaultContractId: 'CAEURG6RMSEEYMSPPNPWXX4A25Z7LMMHYQQNEZO6ST3VSNQZO3CHRIVU',
    tokenContractId: 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA',
    symbol: 'XLM',
    decimals: 7,
    depositAddress: 'GDEPOSIT123456789012345678901234567890123456789012345678',
    depositMemo: '123456',
    memoType: 'id',
    amountBaseUnits: '13000000',
    amountFormatted: '1.3',
    ownerSpendableBalance: 0,
    needsVaultWithdrawFirst: true,
    needsVaultInit: true,
  };

  // Automatic background run (forcePasskey=false) must request a one-time Passkey gesture
  assert.equal(needsPasskeyGestureForStellarVaultInit(basePlan, deviceG, false), true);
  // Explicit user click (forcePasskey=true) proceeds directly to WebAuthn create_vault
  assert.equal(needsPasskeyGestureForStellarVaultInit(basePlan, deviceG, true), false);
  // Once the Passkey vault is initialized on-chain (needsVaultInit=false), future bridges run autonomously
  assert.equal(
    needsPasskeyGestureForStellarVaultInit({ ...basePlan, needsVaultInit: false }, deviceG, false),
    false
  );
  // Classic G... vault owners never need a Passkey gesture
  assert.equal(
    needsPasskeyGestureForStellarVaultInit({ ...basePlan, vaultOwnerAddress: deviceG }, deviceG, false),
    false
  );
});
