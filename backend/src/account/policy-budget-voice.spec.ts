import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runAsUser, type AuthUser } from '../auth/user-context.js';
import {
  computeSmartSuggestedPolicyCap,
  resolvePolicyCoinMetadata,
} from './account-lifecycle.js';
import { bcs } from '@mysten/sui/bcs';
import {
  decodeVaultCoinPolicyReturnValues,
  evaluateVaultUsdcPolicyGate,
  formatExceedsVaultUsdcCapMessage,
} from '../iwallet_zk.js';
import {
  buildPendingPolicyBudgetOffer,
  executePreparePolicyBudgetUpdate,
  parseExceededPolicyBudgetDetails,
} from '../mcp/tools/transfer-coin.tool.js';
import { evaluateRiskGuard } from '../orchestrator/risk-guard.js';
import { OrchestratorBlackboard } from '../orchestrator/blackboard.js';
import { OrchestratorService } from '../orchestrator/orchestrator.service.js';
import { MCP_TOOLS_BY_NAME } from '../mcp/tools/index.js';
import {
  assembleLiveVoiceContextPacket,
  classifyTurnDomains,
  shapeToolObservationForLlm,
} from '../agent/context-engine.js';
import { AgentService } from '../agent/agent.service.js';
import {
  isSkippedActionableLiveVoiceTurn,
  normalizeVoiceAsrTranscript,
} from '../live-voice/live-voice.service.js';
import { detectDirectSingleCommitFastLane } from '../orchestrator/scheduler.js';
import { OrchestratorTaskRegistry } from '../orchestrator/task-registry.js';
import { SettlementEventBus } from '../orchestrator/settlement-bus.js';

const TEST_USER: AuthUser = {
  gmail: 'goldman@example.com',
  sub: 'sub-goldman-budget',
  address: '0x1111111111111111111111111111111111111111111111111111111111111111',
  agentId: '0x2222222222222222222222222222222222222222222222222222222222222222',
  kind: 'user',
  method: 'google',
  sessionJti: 'jti-budget-test',
};

describe('Voice & Chat Token Spending Budget Cap Adjustment', () => {
  it('resolves LOFI to its canonical Sui Move Coin<T> type instead of bare symbol', async () => {
    const meta = await resolvePolicyCoinMetadata('LOFI');
    assert.equal(meta.symbol, 'LOFI');
    assert.match(meta.coinType, /^0x[0-9a-f]+::LOFI::LOFI$/i);
    assert.ok(meta.decimals > 0);
  });

  it('registers prepare_policy_budget_update as an isolated policy tool', () => {
    const tool = MCP_TOOLS_BY_NAME.get('prepare_policy_budget_update');
    assert.ok(tool, 'prepare_policy_budget_update must be registered in MCP_TOOLS');
    assert.equal(tool.agent, 'policy');
    assert.equal(tool.risk, 'C');
    assert.notEqual(tool.readOnly, true);
  });

  it('computes clean suggested caps covering blocked amounts and vault holdings', () => {
    const for200Lofi = computeSmartSuggestedPolicyCap({
      symbol: 'LOFI',
      currentCapHuman: 0,
      requestedAmountHuman: 200,
      hasDedicatedPolicy: false,
    });
    assert.ok(for200Lofi >= 200, `Expected >= 200 LOFI, got ${for200Lofi}`);

    const forVaultOnly = computeSmartSuggestedPolicyCap({
      symbol: 'LOFI',
      currentCapHuman: 0,
      vaultBalanceHuman: 1200,
      hasDedicatedPolicy: false,
    });
    assert.ok(forVaultOnly >= 1200, `Expected >= 1200 LOFI, got ${forVaultOnly}`);

    const bumpsWhenUnchanged = computeSmartSuggestedPolicyCap({
      symbol: 'SUI',
      currentCapHuman: 5,
      amountSpentHuman: 0,
      requestedAmountHuman: 5,
      hasDedicatedPolicy: true,
    });
    assert.ok(bumpsWhenUnchanged > 5, `Expected > 5 SUI to avoid unchanged cap, got ${bumpsWhenUnchanged}`);
  });

  it('parses EXCEEDS_POLICY_BUDGET and POLICY_EXPIRED error messages cleanly', () => {
    const lofiErr = parseExceededPolicyBudgetDetails(
      'EXCEEDS_POLICY_BUDGET: Requested 200 LOFI (200000000000 raw units) exceeds the default fallback budget cap (0.498 of 0.5 MIST units).'
    );
    assert.equal(lofiErr.symbol, 'LOFI');
    assert.equal(lofiErr.requestedAmount, 200);
    assert.equal(lofiErr.isExpired, false);

    const expiredErr = parseExceededPolicyBudgetDetails(
      'POLICY_EXPIRED: The USDC spending policy has expired.'
    );
    assert.equal(expiredErr.symbol, 'USDC');
    assert.equal(expiredErr.isExpired, true);
  });

  it('executePreparePolicyBudgetUpdate prepares a Passkey card payload with allowDecrease=true', async () => {
    let seenParams: any = null;
    const rawRes = await executePreparePolicyBudgetUpdate(
      {
        action: 'update',
        asset: 'LOFI',
        budgetCapAmount: 500,
      },
      TEST_USER,
      {
        preparePolicyBudgetFn: async (params) => {
          seenParams = params;
          return {
            identityId: TEST_USER.agentId!,
            passkeyAddress: TEST_USER.address,
            coinType: '0xf22da9a24ad027cccb5f2d496cbe91de953d363513db08a3a734d361c7c17503::LOFI::LOFI',
            symbol: 'LOFI',
            decimals: 9,
            isSui: false,
            isVaultWideUsdc: false,
            syncedTokenSymbols: ['LOFI'],
            selfVaultTrustedAdded: false,
            budgetCapRaw: '500000000000',
            budgetCapHuman: 500,
            budgetCapMist: '500000000000',
            budgetCapSui: 500,
            previousBudgetCapRaw: '0',
            previousAmountSpentRaw: '0',
            previousBudgetCapHuman: 0,
            previousAmountSpentHuman: 0,
            previousBudgetCapMist: '0',
            previousAmountSpentMist: '0',
            hasDedicatedPolicy: false,
            vaultBalanceHuman: 1000,
            requestedAmountHuman: null,
            allowDecrease: true,
            expirationMs: Date.now() + 86_400_000 * 30,
            policyTicket: 'policy-ticket-lofi-500',
            txBytesBase64: 'AQIDBA==',
          };
        },
      }
    );

    assert.equal(seenParams?.symbol, 'LOFI');
    assert.equal(seenParams?.budgetCapAmount, 500);
    assert.equal(seenParams?.allowDecrease, true);
    assert.equal(seenParams?.vaultWide, false);

    const parsed = JSON.parse(rawRes.content[0]!.text);
    assert.equal(parsed.status, 'REQUIRES_PASSKEY_POLICY_BUDGET');
    assert.equal(parsed.completedOnChain, false);
    assert.equal(parsed.pendingPolicyBudget.symbol, 'LOFI');
    assert.equal(parsed.pendingPolicyBudget.budgetCapHuman, 500);
    assert.equal(parsed.pendingPolicyBudget.policyTicket, 'policy-ticket-lofi-500');

    const shaped = JSON.parse(
      shapeToolObservationForLlm('prepare_policy_budget_update', rawRes.content[0]!.text)
    );
    assert.equal(shaped.status, 'REQUIRES_PASSKEY_POLICY_BUDGET');
    assert.equal(shaped.newBudgetCap, '500 LOFI');
  });

  it('classifies direct budget prompts and messy voice follow-ups into policy_budget without misclassifying limit orders', () => {
    assert.deepEqual(
      [...classifyTurnDomains('Raise my LOFI budget cap to 500')],
      ['policy_budget']
    );
    assert.deepEqual(
      [...classifyTurnDomains('Lower my SUI spending limit to 2 SUI')],
      ['policy_budget']
    );
    assert.equal(
      classifyTurnDomains('Place a DeepBook limit order for 5 SUI at $1.20').has('policy_budget'),
      false
    );

    // Exact voice ASR transcript follow-up after hitting the 200 LOFI budget cap error
    const normalized = normalizeVoiceAsrTranscript(
      "Okey so why don't you ju st up da te the to ken from me from me then now I prove it my"
    );
    assert.match(normalized, /update/i);
    assert.match(normalized, /token/i);

    const followupDomains = classifyTurnDomains(normalized, [
      { role: 'user', content: 'I want to swap 200 LOFI to USDC' },
      {
        role: 'assistant',
        content:
          'Requested 200 LOFI exceeds the default fallback budget cap. Set a dedicated LOFI Spending Budget with Passkey.',
      },
    ]);
    assert.equal(followupDomains.has('policy_budget'), true);

    // Fast-lane routes single-domain policy_budget straight to policy.prepare_policy_budget_update
    const fastTask = detectDirectSingleCommitFastLane('Raise my LOFI budget cap to 500');
    assert.ok(fastTask);
    assert.equal(fastTask.specialist, 'policy');
    assert.equal(fastTask.capability, 'prepare_policy_budget_update');
    assert.equal(fastTask.kind, 'prepare');
  });

  it('recovers when Gemini Live skips execute_iwallet_action or falsely claims Passkey must be updated manually in Profile', () => {
    const skippedExplicit = isSkippedActionableLiveVoiceTurn(
      'Can you update my LOFI budget cap to 500?',
      'Sure, you can do that in settings.'
    );
    assert.equal(skippedExplicit, true);

    const skippedFalseRefusal = isSkippedActionableLiveVoiceTurn(
      "Okey so why don't you ju st up da te the to ken from me from me then now I prove it my",
      'I am unable to access the Passkey directly; you will need to update the LOFI token spending budget through your Profile settings manually.',
      null,
      {
        recentHistory: [
          {
            role: 'assistant',
            content:
              'Requested 200 LOFI exceeds the default fallback budget cap of 0.498 MIST units.',
          },
        ],
      }
    );
    assert.equal(skippedFalseRefusal, true);

    const livePrompt = assembleLiveVoiceContextPacket({
      callName: 'GEORGEGOLDMAN',
      pronunciation: 'George Goldman',
      suinsName: 'georgegoldman.iwallet.sui',
      voicePersona: {
        voiceName: 'Aoede',
        gender: 'feminine',
        dictionStyle: 'warm_casual',
        accentLocale: 'en-US',
        speechLanguageCode: 'en-US',
        customPersona: '',
      },
      accountMemoryBlock: '',
      memoryPromptBlock: '',
      recentHistory: [],
    });
    assert.match(livePrompt, /spending budget/i);
    assert.match(livePrompt, /Passkey card on screen/i);
  });

  it('auto-attaches pendingPolicyBudget in AgentService when a swap hits EXCEEDS_POLICY_BUDGET', async () => {
    const fakeMcp = {
      getOpenAITools: () => [],
      getTools: () => [],
      withUserSession: async (_user: AuthUser, fn: (session: any) => Promise<any>) =>
        fn({
          callTool: async () => ({
            isError: true,
            rawText:
              'Error executing spot swap: EXCEEDS_POLICY_BUDGET: Requested 200 LOFI (200000000000 raw units) exceeds the default fallback budget cap (0.498 of 0.5 MIST units). You can set a dedicated LOFI Spending Budget right here with Passkey, or open your Profile, select LOFI, and set a dedicated LOFI Spending Budget with Passkey.',
          }),
        }),
    };
    const agent = new AgentService(fakeMcp as any);
    const out = await runAsUser(TEST_USER, () =>
      (agent as any).finalizeTurnResponse({
        ctx: {
          user: TEST_USER,
          userId: TEST_USER.address,
          suiAddress: TEST_USER.address,
          gmail: TEST_USER.gmail,
          sessionId: 'sess-lofi',
        },
        userInput: 'Swap 200 LOFI to USDC',
        initialReply: 'Your 200 LOFI swap exceeded your budget cap.',
        steps: [
          {
            tool: 'execute_spot_swap',
            args: { fromAsset: 'LOFI', toAsset: 'USDC', amount: 200 },
            result:
              'EXCEEDS_POLICY_BUDGET: Requested 200 LOFI (200000000000 raw units) exceeds the default fallback budget cap (0.498 of 0.5 MIST units).',
          },
        ],
        useSystemTts: false,
      })
    );

    assert.ok(out.pendingPolicyBudget, 'Expected pendingPolicyBudget card to be auto-attached');
    assert.equal(out.pendingPolicyBudget.symbol, 'USDC');
    assert.equal(out.pendingPolicyBudget.isVaultWideUsdc, true);
    assert.equal(out.pendingPolicyBudget.blockedAssetSymbol, 'LOFI');
    assert.equal(out.pendingPolicyBudget.blockedAssetAmount, 200);
    assert.ok(out.pendingPolicyBudget.budgetCapHuman >= 100);
    assert.equal(out.pendingPolicyBudget.resumeRequest, 'Swap 200 LOFI to USDC');
  });

  it('enforces Vault-Wide USDC spending cap across ALL tokens (BTC, LOFI, SUI) as a non-cumulative per-tx USD check', () => {
    const usdcCap1000 = { budgetCapHuman: 1000, isExpired: false };

    // 1. BTC tx worth $450 <= $1,000 USDC cap -> ALLOWED
    const btcUnder = evaluateVaultUsdcPolicyGate({
      symbol: 'BTC',
      decimals: 8,
      amountBase: 500_000n, // 0.005 BTC
      txUsdValue: 450,
      usdcPolicy: usdcCap1000,
      isTrustedOnChain: true,
      isSelfVaultSwap: true,
      isGasStationRecipient: false,
      isGasStationSuiTopUp: false,
    });
    assert.equal(btcUnder.decision, 'allow');

    // 2. Second BTC tx worth $750 <= $1,000 USDC cap -> STILL ALLOWED (non-cumulative per-tx check!)
    const btcSecondUnder = evaluateVaultUsdcPolicyGate({
      symbol: 'BTC',
      decimals: 8,
      amountBase: 800_000n, // 0.008 BTC
      txUsdValue: 750,
      usdcPolicy: usdcCap1000,
      isTrustedOnChain: true,
      isSelfVaultSwap: true,
      isGasStationRecipient: false,
      isGasStationSuiTopUp: false,
    });
    assert.equal(btcSecondUnder.decision, 'allow');

    // 3. 200 LOFI worth $1.20 <= $1,000 USDC cap -> ALLOWED (even though 200e9 raw >> 0.5 SUI mist)
    const lofiUnder = evaluateVaultUsdcPolicyGate({
      symbol: 'LOFI',
      decimals: 9,
      amountBase: 200_000_000_000n,
      txUsdValue: 1.2,
      usdcPolicy: usdcCap1000,
      isTrustedOnChain: true,
      isSelfVaultSwap: true,
      isGasStationRecipient: false,
      isGasStationSuiTopUp: false,
    });
    assert.equal(lofiUnder.decision, 'allow');

    // 4. 0.02 BTC worth $1,800 > $1,000 USDC cap -> DENIED even on trusted self-vault swap!
    const btcOver = evaluateVaultUsdcPolicyGate({
      symbol: 'BTC',
      decimals: 8,
      amountBase: 2_000_000n,
      txUsdValue: 1800,
      usdcPolicy: usdcCap1000,
      isTrustedOnChain: true,
      isSelfVaultSwap: true,
      isGasStationRecipient: false,
      isGasStationSuiTopUp: false,
    });
    assert.equal(btcOver.decision, 'deny');
    assert.match(btcOver.errorMessage || '', /EXCEEDS_POLICY_BUDGET/i);
    assert.match(btcOver.errorMessage || '', /1,800\.00 USD/i);
    assert.match(btcOver.errorMessage || '', /1,000 USDC vault spending cap/i);

    // 5. Fail-closed: unpriced obscure token (txUsdValue = null) never bypasses as $0
    const unpriced = evaluateVaultUsdcPolicyGate({
      symbol: 'MYSTERY',
      decimals: 9,
      amountBase: 100_000_000_000n,
      txUsdValue: null,
      usdcPolicy: usdcCap1000,
      isTrustedOnChain: false,
      isSelfVaultSwap: false,
      isGasStationRecipient: false,
      isGasStationSuiTopUp: false,
    });
    assert.equal(unpriced.decision, 'fallback_per_coin');

    // 6. Expired USDC cap -> POLICY_EXPIRED
    const expired = evaluateVaultUsdcPolicyGate({
      symbol: 'BTC',
      decimals: 8,
      amountBase: 100_000n,
      txUsdValue: 90,
      usdcPolicy: { budgetCapHuman: 1000, isExpired: true },
      isTrustedOnChain: true,
      isSelfVaultSwap: true,
      isGasStationRecipient: false,
      isGasStationSuiTopUp: false,
    });
    assert.equal(expired.decision, 'deny');
    assert.match(expired.errorMessage || '', /POLICY_EXPIRED/i);

    // 7. Personal trusted beneficiary (non-self, non-gas-station) stays cap-exempt
    const trustedFriend = evaluateVaultUsdcPolicyGate({
      symbol: 'BTC',
      decimals: 8,
      amountBase: 2_000_000n,
      txUsdValue: 1800,
      usdcPolicy: usdcCap1000,
      isTrustedOnChain: true,
      isSelfVaultSwap: false,
      isGasStationRecipient: false,
      isGasStationSuiTopUp: false,
    });
    assert.equal(trustedFriend.decision, 'allow');
  });

  it('defaults prepare_policy_budget_update to Vault-Wide USDC cap when asset is omitted', async () => {
    let seenParams: any = null;
    const rawRes = await executePreparePolicyBudgetUpdate(
      {
        action: 'update',
        asset: 'USDC',
        budgetCapAmount: 1000,
      },
      TEST_USER,
      {
        preparePolicyBudgetFn: async (params) => {
          seenParams = params;
          return {
            identityId: TEST_USER.agentId!,
            passkeyAddress: TEST_USER.address,
            coinType: '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC',
            symbol: 'USDC',
            decimals: 6,
            isSui: false,
            isVaultWideUsdc: true,
            syncedTokenSymbols: ['USDC', 'SUI', 'LOFI'],
            selfVaultTrustedAdded: true,
            budgetCapRaw: '1000000000',
            budgetCapHuman: 1000,
            budgetCapMist: '1000000000',
            budgetCapSui: 1000,
            previousBudgetCapRaw: '0',
            previousAmountSpentRaw: '0',
            previousBudgetCapHuman: 0,
            previousAmountSpentHuman: 0,
            previousBudgetCapMist: '0',
            previousAmountSpentMist: '0',
            hasDedicatedPolicy: false,
            vaultBalanceHuman: 500,
            requestedAmountHuman: null,
            allowDecrease: true,
            expirationMs: Date.now() + 86_400_000 * 30,
            policyTicket: 'policy-ticket-vault-usdc-1000',
            txBytesBase64: 'AQIDBA==',
          };
        },
      }
    );

    assert.equal(seenParams?.symbol, 'USDC');
    assert.equal(seenParams?.vaultWide, true);
    assert.equal(seenParams?.allowDecrease, true);
    const parsed = JSON.parse(rawRes.content[0]!.text);
    assert.equal(parsed.status, 'REQUIRES_PASSKEY_POLICY_BUDGET');
    assert.equal(parsed.pendingPolicyBudget.isVaultWideUsdc, true);
    assert.equal(parsed.pendingPolicyBudget.budgetCapHuman, 1000);
  });

  it('matches awaiting_device tasks by policyTicket on passkey_policy_budget settlement events', () => {
    const registry = new OrchestratorTaskRegistry();
    const task = registry.createTask({
      user: TEST_USER,
      sessionId: 'sess-policy',
      request: 'Raise my LOFI budget cap to 500',
      specialist: 'policy',
      capability: 'prepare_policy_budget_update',
      kind: 'prepare',
    });
    registry.updateTask(task.taskId, {
      status: 'awaiting_device',
      pendingPolicyTicket: 'ticket-lofi-500',
    });

    const bus = new SettlementEventBus();
    let seenKind = '';
    bus.subscribe((evt) => {
      seenKind = evt.kind;
    });
    bus.emit({
      kind: 'passkey_policy_budget',
      status: 'done',
      principalKey: registry.principalOf(TEST_USER),
      policyTicket: 'ticket-lofi-500',
      action: 'update_policy_budget',
      digest: '0xdigest123',
      summary: 'Updated LOFI spending budget cap to 500 LOFI on-chain.',
      timestamp: Date.now(),
    });

    assert.equal(seenKind, 'passkey_policy_budget');
    const matched = registry.findAwaitingDeviceTask({
      principalKey: registry.principalOf(TEST_USER),
      policyTicket: 'ticket-lofi-500',
    });
    assert.equal(matched?.taskId, task.taskId);
  });

  it('decodes 7-tuple vault::coin_policy expiration_ms from rets[6] (not last_reset_timestamp at rets[5]), prevents raw-LOFI RiskGuard false blocks, and preserves existing USDC cap on sync', async () => {
    // 1. vault::coin_policy 7-tuple:
    //    [0] exists, [1] budget_cap, [2] amount_spent, [3] daily_limit, [4] spent_today,
    //    [5] last_reset_timestamp (IN THE PAST!), [6] expiration_ms (30 DAYS IN FUTURE!)
    const pastLastReset = Date.now() - 120_000;
    const futureExpiry = Date.now() + 30 * 86_400_000;
    const rets7 = [
      { bcs: bcs.bool().serialize(true).toBytes() },
      { bcs: bcs.u64().serialize(1_000_000_000n).toBytes() }, // 1,000 USDC
      { bcs: bcs.u64().serialize(5_000_000n).toBytes() },     // 5 USDC spent
      { bcs: bcs.u64().serialize(1_000_000_000n).toBytes() }, // daily_limit
      { bcs: bcs.u64().serialize(5_000_000n).toBytes() },     // spent_today
      { bcs: bcs.u64().serialize(BigInt(pastLastReset)).toBytes() },
      { bcs: bcs.u64().serialize(BigInt(futureExpiry)).toBytes() },
    ];
    const decoded = decodeVaultCoinPolicyReturnValues(rets7, true);
    assert.ok(decoded, 'Expected clean ABI 7-tuple CoinPolicyCap to decode');
    assert.equal(decoded?.budgetCapRaw, 1_000_000_000n);
    assert.equal(decoded?.amountSpentRaw, 5_000_000n);
    assert.equal(
      decoded?.expirationMs,
      futureExpiry,
      'Must read expiration_ms from rets[6], NEVER last_reset_timestamp from rets[5]'
    );
    assert.equal(decoded!.expirationMs > Date.now(), true);

    // Confirm evaluateVaultUsdcPolicyGate allows a $2.70 LOFI swap under that unexpired 1000 USDC cap
    const gateRes = evaluateVaultUsdcPolicyGate({
      symbol: 'LOFI',
      decimals: 9,
      amountBase: 41_580_000_000_000n,
      txUsdValue: 2.7,
      usdcPolicy: {
        budgetCapHuman: Number(decoded!.budgetCapRaw) / 1e6,
        isExpired: decoded!.expirationMs > 0 && Date.now() > decoded!.expirationMs,
      },
      isTrustedOnChain: true,
      isSelfVaultSwap: true,
      isGasStationRecipient: false,
      isGasStationSuiTopUp: false,
    });
    assert.equal(gateRes.decision, 'allow');

    // 2. RiskGuard must NOT compare raw non-SUI token quantity (41,580 LOFI) against SUI policyMaxAmount (10)
    const bb = new OrchestratorBlackboard(
      'p-lofi-usdc-cap',
      OrchestratorService.createTestSharedMemory(TEST_USER, 'sess-lofi-usdc-cap')
    );
    const lofiSwapGuard = evaluateRiskGuard(
      {
        id: 't1',
        specialist: 'wallet',
        capability: 'swap',
        goal: 'Swap 41580 LOFI to USDC',
        inputs: { fromAsset: 'LOFI', toAsset: 'USDC', amount: 41580 },
        dependsOn: [],
        kind: 'commit',
      },
      { userUtterance: 'Swap 41580 LOFI to USDC', blackboard: bb, policyMaxAmount: 10 }
    );
    assert.equal(lofiSwapGuard.action, 'allow');

    // SUI-denominated transfers above SUI policyMaxAmount still trigger EXCEEDS_POLICY_BUDGET
    const suiOverGuard = evaluateRiskGuard(
      {
        id: 't2',
        specialist: 'wallet',
        capability: 'send_asset',
        goal: 'Send 15 SUI to @david',
        inputs: { recipientAddress: '@david', asset: 'SUI', amount: 15 },
        dependsOn: [],
        kind: 'commit',
      },
      { userUtterance: 'Send 15 SUI to @david', blackboard: bb, policyMaxAmount: 10 }
    );
    assert.equal(suiOverGuard.action, 'awaiting_user');
    assert.equal(suiOverGuard.code, 'EXCEEDS_POLICY_BUDGET');

    // 3. When a tx is already below an existing 1000 USDC cap and only needs on-chain sync,
    //    buildPendingPolicyBudgetOffer preserves the exact 1000 USDC cap instead of changing it!
    const syncMsg = formatExceedsVaultUsdcCapMessage({
      symbol: 'LOFI',
      decimals: 9,
      amountBase: 41_580_000_000_000n,
      txUsdValue: 2.7,
      usdcCapHuman: 1000,
      needsOnChainSync: true,
    });
    const details = parseExceededPolicyBudgetDetails(syncMsg, { fromAsset: 'LOFI', amount: 41580 });
    assert.equal(details.needsOnChainSync, true);
    assert.equal(details.existingUsdcCap, 1000);

    let capturedBudgetCapAmount: number | string | undefined;
    await buildPendingPolicyBudgetOffer(
      {
        symbol: details.symbol,
        requestedAmount: details.requestedAmount,
        usdValue: details.usdValue,
        existingUsdcCap: details.existingUsdcCap,
        needsOnChainSync: details.needsOnChainSync,
      },
      {
        preparePolicyBudgetFn: async (params) => {
          capturedBudgetCapAmount = params.budgetCapAmount;
          throw new Error('fallback to offer');
        },
      }
    );
    assert.equal(capturedBudgetCapAmount, 1000);
  });
});
