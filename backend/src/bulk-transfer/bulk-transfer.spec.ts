import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BulkTransferService,
  splitBaseUnitsEqually,
  type BulkPayoutDraft,
  type BulkTransferDeps,
} from './bulk-transfer.service.js';
import {
  runExecuteBulkTransfer,
  runManageBulkPayoutList,
} from '../mcp/tools/bulk-transfer.tool.js';
import { buildReceiptFromStep } from '../agent/receipts.js';
import { classifyTurnDomains } from '../agent/context-engine.js';
import { OrchestratorBlackboard } from '../orchestrator/blackboard.js';
import { createInitialSharedMemory } from '../agent/shared-memory.js';
import { createExecutionContext } from '../auth/user-context.js';
import { evaluateRiskGuard } from '../orchestrator/risk-guard.js';
import type { AuthUser } from '../auth/user-context.js';
import type { PlatformRecipientResolution } from '../suins_match.js';

const SUI_TYPE = '0x2::sui::SUI';
const USDC_TYPE = '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC';

const SELF_VAULT = '0x1111111111111111111111111111111111111111111111111111111111111111';
const DAVID_ADDR = '0x2222222222222222222222222222222222222222222222222222222222222222';
const JOHNSON_ADDR = '0x3333333333333333333333333333333333333333333333333333333333333333';
const PROGRESS_ADDR = '0x4444444444444444444444444444444444444444444444444444444444444444';
const TRUSTED_EXT_ADDR = '0x5555555555555555555555555555555555555555555555555555555555555555';

const TEST_USER: AuthUser = {
  address: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  gmail: 'boss@iwallet.sui',
  sub: 'sub-boss',
  kind: 'user',
  method: 'google',
  agentId: SELF_VAULT,
  agentName: 'boss',
};

function buildMockDeps(opts?: {
  suiBalanceMist?: bigint;
  usdcBalanceRaw?: bigint;
  capMist?: bigint;
  spentMist?: bigint;
  trustedRecipients?: string[];
  onExecutePtb?: (params: any) => any;
  onPreparePasskey?: (params: any) => any;
}) {
  let storedDraft: BulkPayoutDraft | null = null;
  const ptbCalls: any[] = [];
  const passkeyCalls: any[] = [];
  const recordedTransfers: any[] = [];

  const directory: Record<string, { label: string; name: string; address: string }> = {
    david: { label: 'david', name: 'david.iwallet.sui', address: DAVID_ADDR },
    johnson: { label: 'johnson', name: 'johnson.iwallet.sui', address: JOHNSON_ADDR },
    progress: { label: 'progress', name: 'progress.iwallet.sui', address: PROGRESS_ADDR },
  };

  const suiBal = opts?.suiBalanceMist ?? 20_000_000_000n; // 20 SUI
  const usdcBal = opts?.usdcBalanceRaw ?? 50_000_000n; // 50 USDC
  const capMist = opts?.capMist ?? 1_000_000_000n; // 1 SUI default cap
  const spentMist = opts?.spentMist ?? 0n;
  const remainingMist = capMist > spentMist ? capMist - spentMist : 0n;

  const deps: BulkTransferDeps = {
    findAgentFn: async () =>
      ({
        name: 'boss',
        identity_id: SELF_VAULT,
        owner_address: TEST_USER.address,
        authorized_gmail: TEST_USER.gmail,
      }) as any,
    fetchOnChainIWalletFn: async () =>
      ({
        identityId: SELF_VAULT,
        stagedBagId: '0xbag',
        stagedBagSize: 1,
        activePolicy: {
          budgetCapMist: capMist.toString(),
          budgetCapSui: Number(capMist) / 1e9,
          amountSpentMist: spentMist.toString(),
          amountSpentSui: Number(spentMist) / 1e9,
          remainingMist: remainingMist.toString(),
          allowRecipients: [],
          expirationMs: Date.now() + 86_400_000,
          isExpired: false,
        },
      }) as any,
    getLiveHoldingsFn: async () =>
      [
        {
          coinType: SUI_TYPE,
          bagKey: SUI_TYPE,
          symbol: 'SUI',
          decimals: 9,
          totalRaw: suiBal.toString(),
          addressBalanceRaw: '0',
          receivingCoins: [],
        },
        {
          coinType: USDC_TYPE,
          bagKey: USDC_TYPE,
          symbol: 'USDC',
          decimals: 6,
          totalRaw: usdcBal.toString(),
          addressBalanceRaw: '0',
          receivingCoins: [],
        },
      ] as any,
    listTrustedRecipientsFn: async () =>
      (opts?.trustedRecipients || []).map((addr) => ({
        recipient: addr.toLowerCase(),
        expirationMs: 0,
        isExpired: false,
        isGasStation: false,
      })),
    listCoinPoliciesFn: async () => [],
    resolveCoinTypeFn: async (asset?: string) => {
      const clean = String(asset || 'SUI').trim().toUpperCase();
      if (clean === 'USDC' || clean === USDC_TYPE.toUpperCase()) {
        return { coinType: USDC_TYPE, symbol: 'USDC', decimals: 6, bagKey: USDC_TYPE } as any;
      }
      return { coinType: SUI_TYPE, symbol: 'SUI', decimals: 9, bagKey: SUI_TYPE } as any;
    },
    resolveRecipientFn: async (raw: string): Promise<PlatformRecipientResolution> => {
      const slug = raw
        .trim()
        .toLowerCase()
        .replace(/^@+/, '')
        .replace(/\.iwallet\.sui$/, '');
      if (directory[slug]) {
        const hit = directory[slug]!;
        const letters = hit.label.toUpperCase().split('');
        return {
          status: 'exact_onchain',
          label: hit.label,
          domain: hit.name,
          targetAddress: hit.address,
          isIWalletVault: true,
          spelled: {
            label: hit.label,
            domain: hit.name,
            spelledDash: letters.join('-'),
            spelledSpeech: letters.join(', '),
          },
        };
      }
      if (slug === 'davd') {
        const letters = 'DAVID'.split('');
        return {
          status: 'fuzzy_onchain',
          label: slug,
          candidateDomain: `${slug}.iwallet.sui`,
          suggestions: [
            {
              label: 'david',
              name: 'david.iwallet.sui',
              address: DAVID_ADDR,
              aliases: [],
              score: 0.9,
              reason: 'similar',
              source: 'suins_registry',
              onChainVerified: true,
              isIWalletVault: true,
              spelled: {
                label: 'david',
                domain: 'david.iwallet.sui',
                spelledDash: letters.join('-'),
                spelledSpeech: letters.join(', '),
              },
            },
          ],
        };
      }
      return {
        status: 'not_found',
        label: slug,
        candidateDomain: `${slug}.iwallet.sui`,
      };
    },
    inspectAddressFn: async (address: string) => ({
      address,
      isIWalletVault: false,
      agentName: null,
    }),
    getDraftFn: async () => storedDraft,
    saveDraftFn: async (_u, draft) => {
      storedDraft = draft;
    },
    executeAtomicPtbFn: async (params: any) => {
      ptbCalls.push(params);
      if (opts?.onExecutePtb) return opts.onExecutePtb(params);
      return {
        status: 'CONFIRMED',
        digest: 'BulkDigestAtomic1111111111111111111111111111',
        suiscanUrl: 'https://suiscan.xyz/testnet/tx/BulkDigestAtomic1111111111111111111111111111',
        identityId: SELF_VAULT,
        agentName: 'boss',
        legs: params.legs,
        legsSummary: params.legs.map((l: any) => `Send ${l.amountInBaseUnits} to ${l.recipientAddress}`),
        summary: `Executed ${params.legs.length} transfers atomically`,
        dryRunChecked: true,
        ptbCommandCount: params.legs.length * 3 + 2,
        ptbMaxCommands: 1024,
      } as any;
    },
    prepareOwnerBulkSendFn: async (params: any) => {
      passkeyCalls.push(params);
      if (opts?.onPreparePasskey) return opts.onPreparePasskey(params);
      return {
        identityId: SELF_VAULT,
        passkeyAddress: TEST_USER.address,
        isBulk: true,
        recipientCount: params.items.length,
        bulkRecipients: params.items,
        totalsByAsset: [{ symbol: 'SUI', totalFormatted: '1.5 SUI', recipientCount: params.items.length }],
        recipientAddress: params.items[0].recipientAddress,
        recipientDisplay: `${params.items.length} recipients`,
        recipientDomain: null,
        recipientType: 'bulk_platform',
        isExternal: false,
        shortAddress: `${params.items.length} recipients`,
        coinType: SUI_TYPE,
        symbol: 'SUI',
        decimals: 9,
        amountRaw: '1500000000',
        amountFormatted: '1.5 SUI',
        remainingRaw: '0',
        remainingFormatted: '',
        sendTicket: 'mock-bulk-passkey-ticket',
        txBytesBase64: 'bW9jay10eA==',
      } as any;
    },
    recordAssetTransferFn: async (rec: any) => {
      recordedTransfers.push(rec);
    },
    recordVaultTxFn: async () => true,
  };

  return {
    deps,
    getStoredDraft: () => storedDraft,
    ptbCalls,
    passkeyCalls,
    recordedTransfers,
  };
}

describe('Bulk Payout Agent (payroll) — Conversational Multi-Recipient Transfers', () => {
  it('supports multi-turn conversational add, merge, update, remove, and executes the draft atomically in 1 Sui PTB', async () => {
    const svc = new BulkTransferService();
    const { deps, getStoredDraft, ptbCalls, recordedTransfers } = buildMockDeps({
      capMist: 5_000_000_000n, // 5 SUI cap
    });

    // Turn 1: Add two recipients
    const t1 = await svc.managePayoutList(
      {
        action: 'add',
        title: 'Team Payout',
        items: [
          { recipient: '@david', amount: 0.5, asset: 'SUI', note: 'design' },
          { recipient: '@johnson', amount: 0.2, asset: 'SUI' },
        ],
      },
      TEST_USER,
      deps
    );
    assert.equal(t1.status, 'DRAFT_READY');
    assert.equal(t1.itemCount, 2);
    assert.equal(t1.totalsByAsset?.[0]?.totalFormatted, '0.7 SUI');

    // Turn 2: Add @progress AND add +0.25 SUI to @david (merges to 0.75 SUI)
    const t2 = await svc.managePayoutList(
      {
        action: 'add',
        items: [
          { recipient: '@progress', amount: 0.3, asset: 'SUI' },
          { recipient: '@david', amount: 0.25, asset: 'SUI' },
        ],
      },
      TEST_USER,
      deps
    );
    assert.equal(t2.itemCount, 3);
    const davidEntry = t2.items?.find((i: any) => i.recipientAddress === DAVID_ADDR);
    assert.equal(davidEntry?.amount, '0.75');

    // Turn 3: Update @johnson to 0.4 SUI
    const t3 = await svc.managePayoutList(
      { action: 'update', target: '@johnson', newAmount: 0.4 },
      TEST_USER,
      deps
    );
    const johnsonEntry = t3.items?.find((i: any) => i.recipientAddress === JOHNSON_ADDR);
    assert.equal(johnsonEntry?.amount, '0.4');

    // Turn 4: Remove @progress
    const t4 = await svc.managePayoutList(
      { action: 'remove', target: '@progress' },
      TEST_USER,
      deps
    );
    assert.equal(t4.itemCount, 2);
    assert.equal(t4.totalsByAsset?.[0]?.totalFormatted, '1.15 SUI');

    // Turn 5: "Pay them now" (execute saved draft with no inline items)
    const execToolOut = await runExecuteBulkTransfer({ clearDraftAfter: true }, TEST_USER, deps);
    assert.equal(execToolOut.isError, undefined);
    const parsedExec = JSON.parse(execToolOut.content[0]!.text);
    assert.equal(parsedExec.status, 'CONFIRMED');
    assert.equal(parsedExec.recipientCount, 2);
    assert.equal(parsedExec.totalFormatted, '1.15 SUI');

    // Executed as ONE atomic Sui PTB with 2 transfer legs
    assert.equal(ptbCalls.length, 1);
    assert.equal(ptbCalls[0].legs.length, 2);
    assert.equal(ptbCalls[0].legs[0].amountInBaseUnits, '750000000');
    assert.equal(ptbCalls[0].legs[1].amountInBaseUnits, '400000000');

    // Recorded per-recipient transfer rows & cleared draft after confirmation
    assert.equal(recordedTransfers.length, 2);
    assert.equal(getStoredDraft(), null);

    // Produces rich itemized TRANSFER ExecutionReceipt
    const receipt = buildReceiptFromStep({
      tool: 'execute_bulk_transfer',
      args: {},
      result: execToolOut.content[0]!.text,
    });
    assert.ok(receipt);
    assert.equal(receipt.type, 'TRANSFER');
    assert.match(receipt.title, /1\.15 SUI/);
    assert.match(receipt.title, /2 Recipients/);
    assert.equal(receipt.objects.length, 2);
  });

  it('splits total amount equally in exact integer base units with zero rounding dust', async () => {
    const shares = splitBaseUnitsEqually(1_000_000_000n, 3);
    assert.deepEqual(shares, [333_333_334n, 333_333_333n, 333_333_333n]);
    assert.equal(
      shares.reduce((a, b) => a + b, 0n),
      1_000_000_000n
    );

    const { deps, ptbCalls } = buildMockDeps({ capMist: 5_000_000_000n });
    const res = await runExecuteBulkTransfer(
      {
        splitTotalAmount: 1,
        splitAsset: 'SUI',
        splitRecipients: ['@david', '@johnson', '@progress'],
        clearDraftAfter: true,
      },
      TEST_USER,
      deps
    );
    const parsed = JSON.parse(res.content[0]!.text);
    assert.equal(parsed.status, 'CONFIRMED');
    assert.equal(parsed.recipientCount, 3);
    assert.equal(parsed.totalFormatted, '1 SUI');
    assert.equal(ptbCalls.length, 1);
    assert.equal(ptbCalls[0].legs.length, 3);
    const legSum = ptbCalls[0].legs.reduce(
      (sum: bigint, l: any) => sum + BigInt(l.amountInBaseUnits),
      0n
    );
    assert.equal(legSum, 1_000_000_000n);
  });

  it('enforces strict all-or-nothing validation: zero partial sends on fuzzy recipient or insufficient cumulative balance', async () => {
    // Case A: 1 fuzzy typo out of 2 recipients -> stops before touching chain
    const mockA = buildMockDeps();
    const resA = await runExecuteBulkTransfer(
      {
        items: [
          { recipient: '@johnson', amount: 0.2, asset: 'SUI' },
          { recipient: '@davd', amount: 0.3, asset: 'SUI' },
        ],
        clearDraftAfter: true,
      },
      TEST_USER,
      mockA.deps
    );
    const parsedA = JSON.parse(resA.content[0]!.text);
    assert.equal(parsedA.status, 'NEEDS_RECIPIENT_CLARIFICATION');
    assert.equal(parsedA.unresolvedItems.length, 1);
    assert.equal(parsedA.unresolvedItems[0].suggestions[0].label, 'david');
    assert.equal(mockA.ptbCalls.length, 0);

    // Case B: Each leg (0.7 SUI) fits individually under 1.0 SUI balance, but cumulative 1.4 SUI exceeds balance
    const mockB = buildMockDeps({ suiBalanceMist: 1_000_000_000n, capMist: 5_000_000_000n });
    const resB = await runExecuteBulkTransfer(
      {
        items: [
          { recipient: '@david', amount: 0.7, asset: 'SUI' },
          { recipient: '@johnson', amount: 0.7, asset: 'SUI' },
        ],
        clearDraftAfter: true,
      },
      TEST_USER,
      mockB.deps
    );
    assert.equal(resB.isError, true);
    assert.match(resB.content[0]!.text, /INSUFFICIENT_IWALLET_BALANCE/);
    assert.equal(mockB.ptbCalls.length, 0);
  });

  it('respects V8 Trusted Allowlist cap exemptions and auto-falls back to 1-tap Passkey Direct Batch Send when non-trusted total exceeds cap', async () => {
    // Case A: 10 SUI to V8 Trusted Allowlist address + 0.4 SUI to non-trusted under 1.0 SUI cap -> AUTONOMOUS ZK PTB!
    const mockTrusted = buildMockDeps({
      suiBalanceMist: 20_000_000_000n,
      capMist: 1_000_000_000n,
      trustedRecipients: [TRUSTED_EXT_ADDR],
    });
    const resTrusted = await runExecuteBulkTransfer(
      {
        items: [
          { recipient: TRUSTED_EXT_ADDR, amount: 10, asset: 'SUI' },
          { recipient: '@david', amount: 0.4, asset: 'SUI' },
        ],
        clearDraftAfter: true,
      },
      TEST_USER,
      mockTrusted.deps
    );
    const parsedTrusted = JSON.parse(resTrusted.content[0]!.text);
    assert.equal(parsedTrusted.status, 'CONFIRMED');
    assert.equal(parsedTrusted.trustedCount, 1);
    assert.equal(mockTrusted.ptbCalls.length, 1);
    assert.equal(mockTrusted.passkeyCalls.length, 0);

    // Case B: Cumulative non-trusted 0.8 + 0.7 = 1.5 SUI > 1.0 SUI cap -> automatic 1-tap Passkey Direct Batch Send!
    const mockOverCap = buildMockDeps({
      suiBalanceMist: 20_000_000_000n,
      capMist: 1_000_000_000n,
      trustedRecipients: [],
    });
    const resOverCap = await runExecuteBulkTransfer(
      {
        items: [
          { recipient: '@david', amount: 0.8, asset: 'SUI' },
          { recipient: '@johnson', amount: 0.7, asset: 'SUI' },
        ],
        clearDraftAfter: true,
      },
      TEST_USER,
      mockOverCap.deps
    );
    const parsedOverCap = JSON.parse(resOverCap.content[0]!.text);
    assert.equal(parsedOverCap.status, 'REQUIRES_PASSKEY_DIRECT_SEND');
    assert.equal(parsedOverCap.isBulk, true);
    assert.equal(parsedOverCap.pendingOwnerSend.sendTicket, 'mock-bulk-passkey-ticket');
    assert.equal(mockOverCap.ptbCalls.length, 0);
    assert.equal(mockOverCap.passkeyCalls.length, 1);
  });

  it('classifies bulk payment turns accurately and enforces RiskGuard anti-hallucination for payroll tasks', async () => {
    assert.equal(
      classifyTurnDomains('Pay @david 0.5 SUI and @johnson 0.2 SUI').has('bulk_transfer'),
      true
    );
    assert.equal(
      classifyTurnDomains('Split 3 SUI equally between @david, @johnson, and @progress').has(
        'bulk_transfer'
      ),
      true
    );
    assert.equal(
      classifyTurnDomains('Go ahead and send it now', undefined, {
        hasActiveBulkPayoutDraft: true,
      }).has('bulk_transfer'),
      true
    );

    const bb = new OrchestratorBlackboard(
      'plan-bulk-rg',
      createInitialSharedMemory(createExecutionContext({ user: TEST_USER, sessionId: 'bulk-rg' }), 'payroll')
    );

    // Grounded external recipient in utterance -> allowed
    const okEval = evaluateRiskGuard(
      {
        id: 't1',
        specialist: 'payroll',
        capability: 'execute_bulk_transfer',
        goal: 'Pay @david and external address',
        inputs: {
          items: [
            { recipient: '@david', amount: 0.5, asset: 'SUI' },
            { recipient: TRUSTED_EXT_ADDR, amount: 2, asset: 'SUI' },
          ],
        },
        dependsOn: [],
        kind: 'commit',
      },
      {
        userUtterance: `Pay @david 0.5 SUI and ${TRUSTED_EXT_ADDR} 2 SUI`,
        blackboard: bb,
        policyMaxAmount: 1,
      }
    );
    assert.equal(okEval.action, 'allow');

    // Hallucinated external 0x address NOT in utterance or blackboard -> rejected
    const badEval = evaluateRiskGuard(
      {
        id: 't2',
        specialist: 'payroll',
        capability: 'execute_bulk_transfer',
        goal: 'Pay hallucinated address',
        inputs: {
          items: [{ recipient: TRUSTED_EXT_ADDR, amount: 2, asset: 'SUI' }],
        },
        dependsOn: [],
        kind: 'commit',
      },
      {
        userUtterance: 'Pay @david 0.5 SUI and @johnson 0.2 SUI',
        blackboard: bb,
      }
    );
    assert.equal(badEval.action, 'reject');
    assert.equal(badEval.code, 'UNVERIFIED_RECIPIENT');

    // Managing draft via MCP wrapper works cleanly
    const mockDraft = buildMockDeps();
    const viewRes = await runManageBulkPayoutList(
      { action: 'view', mergeDuplicates: true },
      TEST_USER,
      mockDraft.deps
    );
    assert.equal(viewRes.isError, undefined);
    assert.equal(JSON.parse(viewRes.content[0]!.text).itemCount, 0);
  });
});
