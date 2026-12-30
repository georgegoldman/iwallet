import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { AuthService } from '../auth/auth.service.js';
import type { AuthUser } from '../auth/user-context.js';
import {
  readCanonicalStagedBalanceMist,
  resolveVaultBagKeysForCoin,
  stageVaultIncomingAssetsByIdentityId,
  withVaultMutationLock,
  type PublicVaultBalanceSnapshot,
} from '../iwallet_zk.js';
import {
  AGENT_EXECUTION_EVENT_BCS,
  COIN_POLICY_UPDATED_EVENT_BCS,
  OWNER_WITHDRAW_EVENT_BCS,
  VAULT_DEPOSIT_EVENT_BCS,
  VaultEventListenerService,
  decodeRawPrototypeEvent,
  type VaultSystemEvent,
} from './vault-event-listener.service.js';
import { VaultEventsGateway } from './vault-events.gateway.js';
import {
  registerVaultAutoStageTriggerHook,
  resetAutoStageTriggerStateForTest,
  triggerAutoStageVaultIncoming,
} from './auto-stage-bus.js';

const ALICE_VAULT = '0x' + 'a1'.repeat(32);
const BOB_VAULT = '0x' + 'b2'.repeat(32);
const ALICE_OWNER = '0x' + '11'.repeat(32);
const BOB_OWNER = '0x' + '22'.repeat(32);

function makeMockSnapshot(identityId: string, suiStagedMist: string): PublicVaultBalanceSnapshot {
  const suiNum = Number(BigInt(suiStagedMist)) / 1e9;
  return {
    hasIWallet: true,
    identityId,
    agentName: identityId === ALICE_VAULT ? 'alice_bot' : 'bob_bot',
    suinsName: identityId === ALICE_VAULT ? 'alice.iwallet.sui' : 'bob.iwallet.sui',
    owner: identityId === ALICE_VAULT ? ALICE_OWNER : BOB_OWNER,
    userOwnerAddress: identityId === ALICE_VAULT ? ALICE_OWNER : BOB_OWNER,
    identityHashHex: '0x' + 'cc'.repeat(32),
    objectType: '0x123::prototype::IIdentityV2',
    activePolicy: null,
    sui: {
      symbol: 'SUI',
      coinType: '0x2::sui::SUI',
      balanceMist: suiStagedMist,
      stagedMist: suiStagedMist,
      receivingMist: '0',
      totalAvailableSui: suiNum,
      balanceSui: suiNum,
      formattedBalance: `${suiNum.toFixed(2)} SUI`,
      coinObjectIds: [],
    },
    usdc: {
      symbol: 'USDC',
      name: 'USD Coin (Testnet)',
      coinType: '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC',
      decimals: 6,
      balanceRaw: '0',
      stagedRaw: '0',
      receivingRaw: '0',
      balanceHuman: 0,
      stagedHuman: 0,
      receivingHuman: 0,
      balanceFormatted: '0.00 USDC',
      formattedBalance: '0.00 USDC',
      coinObjectIds: [],
    },
    tokens: [],
    updatedAt: new Date().toISOString(),
  };
}

function waitForWsMessage(
  ws: WebSocket,
  predicate: (msg: Record<string, any>) => boolean,
  timeoutMs = 3_000
): Promise<Record<string, any>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error('Timed out waiting for matching WebSocket message'));
    }, timeoutMs);

    const onMsg = (raw: Buffer | string) => {
      try {
        const parsed = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8'));
        if (predicate(parsed)) {
          clearTimeout(timer);
          ws.off('message', onMsg);
          resolve(parsed);
        }
      } catch {
        // ignore
      }
    };
    ws.on('message', onMsg);
  });
}

describe('Vault Bag Event Listener, Staging Worker & /ws/vault-events Gateway', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it('decodes BCS and protobuf JSON Move events for VaultDepositEvent, AgentExecutionEvent, OwnerWithdrawEvent, and CoinPolicyUpdatedEvent', () => {
    const depositBcs = VAULT_DEPOSIT_EVENT_BCS.serialize({
      identity_id: ALICE_VAULT,
      coin_type: '0000000000000000000000000000000000000000000000000000000000000002::sui::SUI',
      amount: 2_500_000_000n,
    }).toBytes();

    const parsedDeposit = decodeRawPrototypeEvent({
      eventType: '0x999::prototype::VaultDepositEvent',
      contents: { value: depositBcs },
      transactionDigest: 'TxDeposit123',
      eventIndex: 0,
      checkpoint: 42n,
      sender: BOB_VAULT,
    });
    assert.ok(parsedDeposit);
    assert.equal(parsedDeposit.kind, 'BAG_DEPOSIT');
    assert.equal(parsedDeposit.identityId, ALICE_VAULT);
    assert.equal(
      parsedDeposit.coinType,
      '0x0000000000000000000000000000000000000000000000000000000000000002::sui::SUI'
    );
    assert.equal(parsedDeposit.amountRaw, '2500000000');

    const execBcs = AGENT_EXECUTION_EVENT_BCS.serialize({
      identity_id: ALICE_VAULT,
      nonce: Array.from(Buffer.alloc(32, 7)),
      amount: 5_000_000n,
      recipient: BOB_VAULT,
      coin_type:
        '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC',
    }).toBytes();
    const parsedExec = decodeRawPrototypeEvent({
      eventType: '0x999::prototype::AgentExecutionEvent',
      bcs: execBcs,
      transactionDigest: 'TxExec456',
      eventIndex: 1,
    });
    assert.ok(parsedExec);
    assert.equal(parsedExec.kind, 'BAG_WITHDRAW');
    assert.equal(parsedExec.counterparty, BOB_VAULT);
    assert.equal(parsedExec.amountRaw, '5000000');

    const ownerWdBcs = OWNER_WITHDRAW_EVENT_BCS.serialize({
      identity_id: ALICE_VAULT,
      coin_type: '0x2::sui::SUI',
      amount: 100_000_000n,
      owner: ALICE_OWNER,
    }).toBytes();
    const parsedOwnerWd = decodeRawPrototypeEvent({
      eventType: '0x999::prototype::OwnerWithdrawEvent',
      bcs: ownerWdBcs,
      transactionDigest: 'TxOwner789',
      eventIndex: 0,
    });
    assert.equal(parsedOwnerWd?.kind, 'BAG_WITHDRAW');
    assert.equal(parsedOwnerWd?.counterparty, ALICE_OWNER);

    // Also test google.protobuf.Value struct JSON decoding when BCS is omitted
    const parsedPolicyJson = decodeRawPrototypeEvent({
      eventType: '0x999::prototype::CoinPolicyUpdatedEvent',
      json: {
        kind: {
          oneofKind: 'structValue',
          structValue: {
            fields: {
              identity_id: { kind: { oneofKind: 'stringValue', stringValue: ALICE_VAULT } },
              coin_type: { kind: { oneofKind: 'stringValue', stringValue: '0x2::sui::SUI' } },
              budget_cap: { kind: { oneofKind: 'stringValue', stringValue: '9000000000' } },
              expiration_ms: { kind: { oneofKind: 'numberValue', numberValue: 1795000000000 } },
            },
          },
        },
      },
      transactionDigest: 'TxPol999',
      eventIndex: 2,
    });
    assert.ok(parsedPolicyJson);
    assert.equal(parsedPolicyJson.kind, 'POLICY_UPDATED');
    assert.equal(parsedPolicyJson.budgetCapRaw, '9000000000');

    // Verify BCS roundtrip for CoinPolicyUpdatedEvent as well
    const cpBcs = COIN_POLICY_UPDATED_EVENT_BCS.serialize({
      identity_id: ALICE_VAULT,
      coin_type: '0x2::sui::SUI',
      budget_cap: 1000n,
      expiration_ms: 2000n,
    }).toBytes();
    assert.equal(
      decodeRawPrototypeEvent({
        eventType: '0x999::prototype::CoinPolicyUpdatedEvent',
        bcs: cpBcs,
        transactionDigest: 'TxCp1',
      })?.budgetCapRaw,
      '1000'
    );
  });

  it('resolves canonical bagKeys across 0-padded, defining-id, and stripped coin keys', async () => {
    const paddedPepeKey =
      '0x0000000000000000000000000000000000000000000000000000000000abcdef::pepe::PEPE';
    const strippedPepeKey = '0xabcdef::pepe::PEPE';
    const definingSuiKey =
      '0000000000000000000000000000000000000000000000000000000000000002::sui::SUI';

    const entries = [
      { bagKey: paddedPepeKey, coinType: paddedPepeKey },
      { bagKey: strippedPepeKey, coinType: strippedPepeKey },
      { bagKey: definingSuiKey, coinType: '0x2::sui::SUI' },
    ];

    const pepeKeys = resolveVaultBagKeysForCoin(entries, '0xabcdef::pepe::PEPE');
    assert.deepEqual(pepeKeys, [paddedPepeKey, strippedPepeKey]);

    const suiKeys = resolveVaultBagKeysForCoin(entries, '0x2::sui::SUI');
    assert.deepEqual(suiKeys, [definingSuiKey]);

    const canonRead = await readCanonicalStagedBalanceMist(
      ALICE_VAULT,
      strippedPepeKey,
      '0x123',
      entries,
      async (_id, _ct, _pkg, key) => (key === paddedPepeKey ? 700n : 250n)
    );
    assert.equal(canonRead.totalStagedMist, 950n);
    assert.equal(canonRead.primaryBagKey, paddedPepeKey);
  });

  it('serializes concurrent operations on the same vault via withVaultMutationLock while allowing distinct vaults in parallel', async () => {
    const timeline: string[] = [];
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

    await Promise.all([
      withVaultMutationLock(ALICE_VAULT, async () => {
        timeline.push('alice-1-start');
        await sleep(35);
        timeline.push('alice-1-end');
      }),
      withVaultMutationLock(ALICE_VAULT, async () => {
        timeline.push('alice-2-start');
        await sleep(10);
        timeline.push('alice-2-end');
      }),
      withVaultMutationLock(BOB_VAULT, async () => {
        timeline.push('bob-1-start');
        await sleep(5);
        timeline.push('bob-1-end');
      }),
    ]);

    const a1End = timeline.indexOf('alice-1-end');
    const a2Start = timeline.indexOf('alice-2-start');
    assert.ok(a1End < a2Start, `Expected alice-1-end before alice-2-start, got ${timeline.join(',')}`);
    // Bob ran concurrently without waiting for Alice-1 to finish
    assert.ok(timeline.indexOf('bob-1-end') < a1End);
  });

  it('spends zero gas when idle and chunks >25 incoming coins + addressBalance into safe PTB batches reusing existing bagKey', async () => {
    let executedTxs = 0;

    // 1. Idle vault -> 0 transactions submitted
    const idleRes = await stageVaultIncomingAssetsByIdentityId(ALICE_VAULT, {
      deps: {
        listIncomingBalancesFn: async () => [],
        executeTxFn: async () => {
          executedTxs += 1;
          return { digest: 'ShouldNotRun' };
        },
      },
    });
    assert.equal(idleRes.status, 'no_pending_coins');
    assert.equal(executedTxs, 0);

    // 2. 30 Coin<PEPE> objects + 1 addressBalance (31 Move calls) -> 2 PTB batches (25 + 6)
    const paddedKey =
      '0x0000000000000000000000000000000000000000000000000000000000abcdef::pepe::PEPE';
    const coinObjects = Array.from({ length: 30 }, (_, i) => ({
      objectId: `0x${(i + 1).toString(16).padStart(64, '0')}`,
      version: '1',
      digest: '11111111111111111111111111111111',
      balance: '1000000000',
    }));
    const recordedRows: Array<Record<string, any>> = [];
    const txCommandCounts: number[] = [];

    const stageRes = await stageVaultIncomingAssetsByIdentityId(ALICE_VAULT, {
      maxCallsPerTx: 25,
      deps: {
        listIncomingBalancesFn: async () => [
          {
            coinType: '0xabcdef::pepe::PEPE',
            canonicalKey: '0xabcdef::pepe::pepe',
            totalBalance: 35_000_000_000n,
            coinBalance: 30_000_000_000n,
            addressBalance: 5_000_000_000n,
          },
        ],
        resolveCoinMetaFn: async () => ({
          symbol: 'PEPE',
          name: 'Pepe Token',
          coinType: '0xabcdef::pepe::PEPE',
          decimals: 9,
        }),
        fetchBagEntriesFn: async () => [{ bagKey: paddedKey, coinType: paddedKey }],
        collectSourcesFn: async () => ({
          coinObjects,
          coinObjectsMist: 30_000_000_000n,
          addressBalanceMist: 5_000_000_000n,
          totalIncomingMist: 35_000_000_000n,
        }),
        executeTxFn: async (tx) => {
          executedTxs += 1;
          txCommandCounts.push(tx.getData().commands.length);
          return { digest: `StageDigest_${executedTxs}` };
        },
        recordTransferFn: async (row) => {
          recordedRows.push(row);
          return true;
        },
      },
    });

    assert.equal(stageRes.status, 'success');
    assert.equal(stageRes.action, 'receive_funds_v2');
    assert.equal(executedTxs, 2);
    assert.deepEqual(txCommandCounts, [25, 6]);
    assert.equal(stageRes.stagedCoins.length, 31);
    assert.ok(stageRes.stagedCoins.every((c) => c.bagKey === paddedKey));
    assert.equal(recordedRows.length, 2);
  });

  it('deduplicates repeated bag events and triggers cross-vault staging on @user -> @user transfers', async () => {
    let bobStageTriggered = 0;
    const receivedEvents: VaultSystemEvent[] = [];

    const listener = VaultEventListenerService.createForTest({
      resolveCoinMetaFn: async () => ({
        symbol: 'SUI',
        name: 'Sui Network',
        coinType: '0x2::sui::SUI',
        decimals: 9,
      }),
      readSnapshotFn: async (id) => makeMockSnapshot(id, '4000000000'),
      recordTransferFn: async () => true,
      fetchSuiPriceUsdFn: async () => 3.5,
      listIncomingBalancesFn: async (ownerId) =>
        ownerId.toLowerCase() === BOB_VAULT.toLowerCase()
          ? [
              {
                coinType: '0x2::sui::SUI',
                canonicalKey: '0x2::sui::sui',
                totalBalance: 1_000_000_000n,
                coinBalance: 1_000_000_000n,
                addressBalance: 0n,
              },
            ]
          : [],
      stageIncomingFn: async (id) => {
        if (id.toLowerCase() === BOB_VAULT.toLowerCase()) {
          bobStageTriggered += 1;
        }
        return {
          status: 'success',
          action: 'receive_coin_v2',
          agentName: 'bob_bot',
          identityId: id,
          digest: 'BobStageDigest',
          digests: ['BobStageDigest'],
          explorerUrl: '',
          stagedCoins: [],
        };
      },
    });
    cleanups.push(() => listener.stop());

    listener.registerKnownVault({
      identityId: ALICE_VAULT,
      userAddress: ALICE_OWNER,
      agentName: 'alice_bot',
      suinsName: 'alice.iwallet.sui',
      authorizedGmail: 'alice@example.com',
    });
    listener.registerKnownVault({
      identityId: BOB_VAULT,
      userAddress: BOB_OWNER,
      agentName: 'bob_bot',
      suinsName: 'bob.iwallet.sui',
      authorizedGmail: 'bob@example.com',
    });

    listener.subscribe((evt) => {
      receivedEvents.push(evt);
    });

    const rawDeposit = {
      eventType: '0x999::prototype::VaultDepositEvent',
      bcs: VAULT_DEPOSIT_EVENT_BCS.serialize({
        identity_id: ALICE_VAULT,
        coin_type: '0x2::sui::SUI',
        amount: 4_000_000_000n,
      }).toBytes(),
      transactionDigest: 'DupDigest001',
      eventIndex: 0,
    };

    const first = await listener.processRawChainEvent(rawDeposit);
    const duplicate = await listener.processRawChainEvent(rawDeposit);
    assert.ok(first);
    assert.equal(duplicate, null);
    assert.equal(receivedEvents.length, 1);
    assert.equal(receivedEvents[0]!.suiPriceUsd, 3.5);

    // Emit AgentExecutionEvent from Alice -> Bob -> should automatically trigger Bob's vault staging!
    await listener.processRawChainEvent({
      eventType: '0x999::prototype::AgentExecutionEvent',
      bcs: AGENT_EXECUTION_EVENT_BCS.serialize({
        identity_id: ALICE_VAULT,
        nonce: Array.from(Buffer.alloc(32, 9)),
        amount: 1_000_000_000n,
        recipient: BOB_VAULT,
        coin_type: '0x2::sui::SUI',
      }).toBytes(),
      transactionDigest: 'CrossVaultTx002',
      eventIndex: 0,
    });

    // Wait a tick for async `nudgeVaultStaging` execution
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(bobStageTriggered, 1);
  });

  it('enforces strict per-user isolation on /ws/vault-events (Alice never receives Bob events and unauthorized watch_vault is denied)', async () => {
    const auth = AuthService.createForTest();
    const aliceUser: AuthUser = {
      sub: 'alice@example.com',
      kind: 'user',
      method: 'google',
      address: ALICE_OWNER,
      gmail: 'alice@example.com',
      agentId: ALICE_VAULT,
      agentName: 'alice_bot',
    };
    const bobUser: AuthUser = {
      sub: 'bob@example.com',
      kind: 'user',
      method: 'google',
      address: BOB_OWNER,
      gmail: 'bob@example.com',
      agentId: BOB_VAULT,
      agentName: 'bob_bot',
    };

    const aliceSession = await auth.issueSessionForUser(aliceUser);
    const bobSession = await auth.issueSessionForUser(bobUser);

    const listener = VaultEventListenerService.createForTest({
      resolveCoinMetaFn: async () => ({
        symbol: 'SUI',
        name: 'Sui Network',
        coinType: '0x2::sui::SUI',
        decimals: 9,
      }),
      readSnapshotFn: async (id) => makeMockSnapshot(id, '8500000000'),
      recordTransferFn: async () => true,
      fetchSuiPriceUsdFn: async () => 3.42,
      listIncomingBalancesFn: async () => [],
    });

    const gateway = VaultEventsGateway.createForTest(auth, listener, {
      resolveUserVaultIdsFn: async (u) => (u.gmail === 'alice@example.com' ? [ALICE_VAULT] : [BOB_VAULT]),
      verifyUserOwnsVaultFn: async (u, id) =>
        (u.gmail === 'alice@example.com' && id.toLowerCase() === ALICE_VAULT.toLowerCase()) ||
        (u.gmail === 'bob@example.com' && id.toLowerCase() === BOB_VAULT.toLowerCase()),
      readSnapshotFn: async (id) => makeMockSnapshot(id, '8500000000'),
    });

    const server = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    gateway.attachUpgradeHandler(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;

    cleanups.push(async () => {
      gateway.onModuleDestroy();
      listener.stop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    // 1. Unauthenticated connection must fail with 401
    await assert.rejects(
      () =>
        new Promise<void>((resolve, reject) => {
          const unauthWs = new WebSocket(`ws://127.0.0.1:${port}/ws/vault-events`);
          unauthWs.on('open', () => {
            unauthWs.close();
            resolve();
          });
          unauthWs.on('error', reject);
          unauthWs.on('unexpected-response', (_req, res) => {
            unauthWs.close();
            reject(new Error(`HTTP ${res.statusCode}`));
          });
        }),
      /HTTP 401/
    );

    // 2. Connect Alice & Bob
    const aliceWs = new WebSocket(
      `ws://127.0.0.1:${port}/ws/vault-events?token=${encodeURIComponent(aliceSession.token)}`
    );
    const bobWs = new WebSocket(
      `ws://127.0.0.1:${port}/ws/vault-events?token=${encodeURIComponent(bobSession.token)}`
    );
    cleanups.push(() => {
      aliceWs.close();
      bobWs.close();
    });

    const [aliceInit, bobInit] = await Promise.all([
      waitForWsMessage(aliceWs, (m) => m.type === 'vault_connected'),
      waitForWsMessage(bobWs, (m) => m.type === 'vault_connected'),
    ]);
    assert.equal(aliceInit.snapshot.identityId, ALICE_VAULT);
    assert.equal(bobInit.snapshot.identityId, BOB_VAULT);

    const bobReceivedVaultEvents: any[] = [];
    bobWs.on('message', (raw) => {
      const m = JSON.parse(raw.toString('utf8'));
      if (m.type === 'vault_event') bobReceivedVaultEvents.push(m);
    });

    // 3. Bob attempts to subscribe to Alice's vault -> must receive vault_watch_denied
    const deniedPromise = waitForWsMessage(bobWs, (m) => m.type === 'vault_watch_denied');
    bobWs.send(JSON.stringify({ type: 'watch_vault', identityId: ALICE_VAULT }));
    const deniedMsg = await deniedPromise;
    assert.equal(deniedMsg.reason, 'NOT_VAULT_OWNER');

    // 4. Emit BAG_DEPOSIT on Alice's vault -> Alice receives live update; Bob receives nothing
    const aliceEventPromise = waitForWsMessage(aliceWs, (m) => m.type === 'vault_event');
    await listener.processRawChainEvent({
      eventType: '0x999::prototype::VaultDepositEvent',
      bcs: VAULT_DEPOSIT_EVENT_BCS.serialize({
        identity_id: ALICE_VAULT,
        coin_type: '0x2::sui::SUI',
        amount: 8_500_000_000n,
      }).toBytes(),
      transactionDigest: 'AliceBagTx999',
      eventIndex: 0,
    });

    const alicePush = await aliceEventPromise;
    assert.equal(alicePush.event.kind, 'BAG_DEPOSIT');
    assert.equal(alicePush.event.identityId, ALICE_VAULT);
    assert.equal(alicePush.event.snapshot.sui.balanceSui, 8.5);

    await new Promise((r) => setTimeout(r, 40));
    assert.equal(bobReceivedVaultEvents.length, 0);

    // 5. Emit a real-time background `system_alert` WS frame -> delivered live to authenticated sockets
    const [aliceAlert, bobAlert] = await Promise.all([
      waitForWsMessage(aliceWs, (m) => m.type === 'system_alert'),
      waitForWsMessage(bobWs, (m) => m.type === 'system_alert'),
      (async () => {
        const count = gateway.broadcastSystemAlert({
          id: 'spike-JUP-test',
          source: 'solana_bg_cron',
          kind: 'spike_alert',
          severity: 'high',
          title: 'iWallet Solana Spike Alert: JUP +11.20% (24h)',
          summary: 'JUP moved +11.20% with DEX category +2.4%.',
          body: 'Why Did Jupiter (JUP) Move? Spot [$0.22](https://www.coingecko.com/en/coins/jupiter-exchange-solana).',
          createdAt: new Date().toISOString(),
          symbol: 'JUP',
          change24hPct: 11.2,
          primaryUrl: 'https://www.coingecko.com/en/coins/jupiter-exchange-solana',
        });
        assert.equal(count, 2);
      })(),
    ]);
    assert.equal(aliceAlert.alert.id, 'spike-JUP-test');
    assert.equal(aliceAlert.alert.source, 'solana_bg_cron');
    assert.equal(aliceAlert.alert.deliveries.wsClients, 2);
    assert.equal(bobAlert.alert.title, 'iWallet Solana Spike Alert: JUP +11.20% (24h)');
  });

  it('routes triggerAutoStageVaultIncoming to registered hook, ignores non-Sui addresses, and supports follow-up re-check', async () => {
    resetAutoStageTriggerStateForTest();
    const calls: Array<{ id: string; reason: string; agentName: string | null | undefined }> = [];
    const unregister = registerVaultAutoStageTriggerHook((id, reason, opts) => {
      calls.push({ id, reason, agentName: opts?.agentName });
    });
    cleanups.push(() => {
      unregister();
      resetAutoStageTriggerStateForTest();
    });

    // Non-Sui (Stellar G...) and empty addresses must be ignored cleanly
    assert.equal(
      triggerAutoStageVaultIncoming('GBUO4RL4RTGRFSUDUMRFMC75EWYCRTX5OE3PBIXJVDCZULOXQ2TKDR4Z', 'stellar_ignore'),
      false
    );
    assert.equal(triggerAutoStageVaultIncoming('', 'empty_ignore'), false);
    assert.equal(calls.length, 0);

    // Valid Sui vault triggers immediately + schedules follow-up re-check
    const ok = triggerAutoStageVaultIncoming(ALICE_VAULT, 'linq_naira_onramp_settled', {
      agentName: 'alice_bot',
      followUpDelayMs: 35,
    });
    assert.equal(ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.id, ALICE_VAULT);
    assert.equal(calls[0]!.reason, 'linq_naira_onramp_settled');
    assert.equal(calls[0]!.agentName, 'alice_bot');

    await new Promise((r) => setTimeout(r, 65));
    assert.equal(calls.length, 2);
    assert.equal(calls[1]!.reason, 'linq_naira_onramp_settled:followup');
  });

  it('coalesces concurrent fallback auto-stage triggers and respects cooldown', async () => {
    resetAutoStageTriggerStateForTest();
    cleanups.push(() => resetAutoStageTriggerStateForTest());

    let runCount = 0;
    const stageFn = async () => {
      runCount += 1;
      await new Promise((r) => setTimeout(r, 25));
    };

    // Fire 3 triggers back-to-back while the first is in flight:
    // #1 starts immediately, #2/#3 coalesce into a single pending retry
    assert.equal(triggerAutoStageVaultIncoming(BOB_VAULT, 'portfolio_read', { stageFn, cooldownMs: 5_000 }), true);
    assert.equal(triggerAutoStageVaultIncoming(BOB_VAULT, 'portfolio_read', { stageFn, cooldownMs: 5_000 }), true);
    assert.equal(triggerAutoStageVaultIncoming(BOB_VAULT, 'portfolio_read', { stageFn, cooldownMs: 5_000 }), true);
    assert.equal(runCount, 1);

    // Wait for first run + coalesced retry (400ms timer + 25ms run)
    await new Promise((r) => setTimeout(r, 520));
    assert.equal(runCount, 2);

    // Immediately after completion, cooldown prevents redundant RPC calls
    assert.equal(triggerAutoStageVaultIncoming(BOB_VAULT, 'portfolio_read', { stageFn, cooldownMs: 5_000 }), false);
    assert.equal(runCount, 2);
  });
});
