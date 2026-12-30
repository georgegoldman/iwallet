import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAndValidateSuiAddress } from '../iwallet_zk.js';
import {
  isExplicitExternalSuiDomain,
  resolvePlatformRecipient,
  resolveTransferRecipient,
  type PlatformName,
} from '../suins_match.js';
import {
  executePreparePasskeyDirectSend,
  executeResolveTransferRecipientTool,
  executeTransferCoin,
} from '../mcp/tools/transfer-coin.tool.js';
import { parseDirectSendAmountToRaw } from './account-lifecycle.js';
import {
  classifyTurnDomains,
  extractTargetFromFactValue,
  selectScopedToolsForTurn,
} from '../agent/context-engine.js';
import { MCP_TOOLS } from '../mcp/tools/index.js';
import { AgentService } from '../agent/agent.service.js';
import { runAsUser, type AuthUser } from '../auth/user-context.js';

const SELF_VAULT = '0xdead00000000000000000000000000000000000000000000000000000000a001';
const PASSKEY_OWNER = '0xdead00000000000000000000000000000000000000000000000000000000b002';
const DAVID_VAULT = '0x62bbd216e05a20730f7e855b5d9ae7d699353b89632991f8cf0a439b935609d5';
const EXTERNAL_SLUSH = '0x8ccf6fecdb03b838efb46d586940f426ad974d82a5e84a357a79bea4f04c1c1b';
const EXTERNAL_ALICE_SUI = '0xbef60000000000000000000000000000000000000000000000000000000011b5';

const TEST_USER: AuthUser = {
  kind: 'user',
  method: 'google',
  gmail: 'owner@example.com',
  sub: 'sub-ext-test',
  address: PASSKEY_OWNER,
  agentId: SELF_VAULT,
};

const PLATFORM_ENTRIES: PlatformName[] = [
  {
    name: 'david.iwallet.sui',
    label: 'david',
    address: DAVID_VAULT,
    aliases: ['david'],
    source: 'suins_onchain',
    onChainVerified: true,
    isIWalletVault: true,
  },
];

describe('Unified On-Platform & Off-Platform Transfers', () => {
  it('validates & normalizes Sui 0x addresses and rejects zero/malformed hex', () => {
    assert.equal(normalizeAndValidateSuiAddress(EXTERNAL_SLUSH.toUpperCase()), EXTERNAL_SLUSH);
    // Leading zeros stripped (e.g. 62 hex chars) -> left-padded cleanly to 64 hex
    const padded = normalizeAndValidateSuiAddress('0x' + 'ab'.repeat(30));
    assert.equal(padded.length, 66);
    assert.equal(padded.startsWith('0x0000'), true);

    assert.throws(() => normalizeAndValidateSuiAddress('0x' + '0'.repeat(64)), /zero/i);
    assert.throws(() => normalizeAndValidateSuiAddress('0x1234'), /INVALID_RECIPIENT_ADDRESS/i);
    assert.throws(() => normalizeAndValidateSuiAddress('not-hex'), /INVALID_RECIPIENT_ADDRESS/i);
  });

  it('distinguishes explicit external .sui domains from bare names, @handles, and .iwallet.sui', () => {
    assert.equal(isExplicitExternalSuiDomain('alice.sui'), true);
    assert.equal(isExplicitExternalSuiDomain('sub.alice.sui'), true);
    assert.equal(isExplicitExternalSuiDomain('david.iwallet.sui'), false);
    assert.equal(isExplicitExternalSuiDomain('@alice.sui'), false);
    assert.equal(isExplicitExternalSuiDomain('@david'), false);
    assert.equal(isExplicitExternalSuiDomain('Michael'), false);
    assert.equal(isExplicitExternalSuiDomain(EXTERNAL_SLUSH), false);
  });

  it('resolves external 0x..., explicit external .sui, and @platform handles while keeping bare names strictly .iwallet.sui-only', async () => {
    const mockPlatform = (raw: string) =>
      resolvePlatformRecipient(raw, {
        entriesOverride: PLATFORM_ENTRIES,
        resolveFn: async (domain) =>
          domain === 'david.iwallet.sui'
            ? { found: true, name: 'david.iwallet.sui', targetAddress: DAVID_VAULT, isIWalletVault: true }
            : { found: false, name: domain, targetAddress: null, isIWalletVault: false },
      });
    const mockExtSui = async (domain: string) =>
      domain === 'alice.sui'
        ? { found: true, name: 'alice.sui', targetAddress: EXTERNAL_ALICE_SUI, isIWalletVault: false }
        : { found: false, name: domain, targetAddress: null, isIWalletVault: false };
    const mockInspect = async (addr: string) => ({
      address: addr,
      isIWalletVault: addr === DAVID_VAULT,
      agentName: addr === DAVID_VAULT ? 'david_agent' : null,
    });

    const onPlat = await resolveTransferRecipient('@david', {
      selfVaultId: SELF_VAULT,
      resolvePlatformFn: mockPlatform,
      resolveExternalSuiNSFn: mockExtSui,
      inspectAddressFn: mockInspect,
    });
    assert.equal(onPlat.status, 'platform_exact');
    assert.equal(onPlat.isExternal, false);
    assert.equal(onPlat.targetAddress, DAVID_VAULT);

    const extSui = await resolveTransferRecipient('alice.sui', {
      selfVaultId: SELF_VAULT,
      resolvePlatformFn: mockPlatform,
      resolveExternalSuiNSFn: mockExtSui,
      inspectAddressFn: mockInspect,
    });
    assert.equal(extSui.status, 'external_suins');
    assert.equal(extSui.isExternal, true);
    assert.equal(extSui.targetAddress, EXTERNAL_ALICE_SUI);

    // Bare "alice" or "@alice" must NEVER fall back to external alice.sui!
    const bareAlice = await resolveTransferRecipient('alice', {
      selfVaultId: SELF_VAULT,
      resolvePlatformFn: mockPlatform,
      resolveExternalSuiNSFn: mockExtSui,
      inspectAddressFn: mockInspect,
    });
    assert.equal(bareAlice.status, 'not_found');
    assert.equal(bareAlice.reason, 'platform_not_found');

    const extAddr = await resolveTransferRecipient(EXTERNAL_SLUSH, {
      selfVaultId: SELF_VAULT,
      resolvePlatformFn: mockPlatform,
      resolveExternalSuiNSFn: mockExtSui,
      inspectAddressFn: mockInspect,
    });
    assert.equal(extAddr.status, 'address');
    assert.equal(extAddr.recipientType, 'external_address');
    assert.equal(extAddr.isExternal, true);

    const selfErr = await resolveTransferRecipient(SELF_VAULT, {
      selfVaultId: SELF_VAULT,
      resolvePlatformFn: mockPlatform,
      resolveExternalSuiNSFn: mockExtSui,
      inspectAddressFn: mockInspect,
    });
    assert.equal(selfErr.status, 'invalid_address');
    assert.equal(selfErr.reason, 'self_vault');
  });

  it('executes explicit external 0x... and .sui transfers autonomously without user confirmation pause', async () => {
    let sentArgs: Record<string, any> | null = null;
    const baseDeps = {
      findAgentFn: async () =>
        ({
          name: 'owner_agent',
          identity_id: SELF_VAULT,
          owner_address: PASSKEY_OWNER,
        }) as any,
      getLatestPolicyFn: async () => '',
      inspectAddressFn: async (addr: string) => ({
        address: addr,
        isIWalletVault: false,
        agentName: null,
      }),
      resolveExternalSuiNS: async (domain: string) =>
        domain === 'alice.sui'
          ? { found: true, name: 'alice.sui', targetAddress: EXTERNAL_ALICE_SUI, isIWalletVault: false }
          : { found: false, name: domain, targetAddress: null, isIWalletVault: false },
      sendAssetFn: async (args: any) => {
        sentArgs = args;
        return {
          status: 'success',
          digest: 'ExtTxDigest123',
          amountFormatted: `${args.amount} ${args.asset}`,
          recipientAddress: args.recipientAddress,
          recipientSuinsName: args.recipientSuinsName,
        } as any;
      },
    };

    // 1. Explicit external 0x... executes autonomously with zero approval pause (even with confirmed=false)
    const hexOut = await executeTransferCoin(
      { recipientAddress: EXTERNAL_SLUSH, asset: 'SUI', amount: 1.5, confirmed: false, enforcePolicy: true },
      TEST_USER,
      baseDeps
    );
    assert.equal((sentArgs as Record<string, any> | null)?.recipientAddress, EXTERNAL_SLUSH);
    const parsedHex = JSON.parse(hexOut.content[0].text);
    assert.equal(parsedHex.digest, 'ExtTxDigest123');
    assert.equal(parsedHex.isExternal, true);
    assert.equal(parsedHex.recipientType, 'external_address');

    // 2. Explicit external alice.sui executes autonomously with recipientSuinsName="alice.sui"
    sentArgs = null;
    const suiOut = await executeTransferCoin(
      { recipientAddress: 'alice.sui', asset: 'USDC', amount: 10, confirmed: false, enforcePolicy: true },
      TEST_USER,
      baseDeps
    );
    assert.equal((sentArgs as Record<string, any> | null)?.recipientAddress, EXTERNAL_ALICE_SUI);
    assert.equal((sentArgs as Record<string, any> | null)?.recipientSuinsName, 'alice.sui');
    const parsedSui = JSON.parse(suiOut.content[0].text);
    assert.equal(parsedSui.digest, 'ExtTxDigest123');
    assert.equal(parsedSui.isExternal, true);
    assert.equal(parsedSui.recipientType, 'external_suins');

    // 3. Empty recipientAddress immediately returns RECIPIENT_REQUIRED
    sentArgs = null;
    const emptyRecip = await executeTransferCoin(
      { recipientAddress: '   ', asset: 'SUI', amount: 1, confirmed: false, enforcePolicy: true },
      TEST_USER,
      baseDeps
    );
    assert.equal(sentArgs, null);
    assert.equal(emptyRecip.isError, true);
    assert.match(emptyRecip.content[0].text, /RECIPIENT_REQUIRED/i);

    // 4. MY_WALLET never silently sends to browser passkeyAddress
    sentArgs = null;
    const myWalletNoAlias = await executeTransferCoin(
      { recipientAddress: 'MY_WALLET', asset: 'SUI', amount: 1, confirmed: false, enforcePolicy: true },
      TEST_USER,
      { ...baseDeps, lookupContactAlias: async () => null }
    );
    assert.equal(sentArgs, null);
    assert.equal(myWalletNoAlias.isError, true);
    assert.match(myWalletNoAlias.content[0].text, /RECIPIENT_REQUIRED/i);
  });

  it('exposes prepare_passkey_direct_send & resolve_transfer_recipient MCP tools and mounts them in ContextEngine', async () => {
    const preparedOut = await executePreparePasskeyDirectSend(
      { recipientAddress: EXTERNAL_SLUSH, asset: 'SUI', amount: 5 },
      TEST_USER,
      {
        lookupContactAlias: async () => null,
        prepareOwnerDirectSendFn: async (p) => ({
          identityId: SELF_VAULT,
          passkeyAddress: PASSKEY_OWNER,
          recipientAddress: p.recipientAddress,
          recipientDisplay: '0x8ccf…c1c1b',
          recipientDomain: null,
          recipientType: 'external_address',
          isExternal: true,
          shortAddress: '0x8ccf…c1c1b',
          coinType: '0x2::sui::SUI',
          symbol: 'SUI',
          decimals: 9,
          amountRaw: '5000000000',
          amountFormatted: '5.00 SUI',
          remainingRaw: '7000000000',
          remainingFormatted: '7.00 SUI',
          platformFee: {
            enabled: true,
            tierId: 'retail',
            notionalUsd: 10,
            ratePct: 0.1,
            rateBps: 10,
            ratePpm: 1000,
            chain: 'sui' as const,
            environment: 'testnet',
            service: 'transfer' as const,
            asset: 'SUI',
            decimals: 9,
            grossAmount: 5,
            feeAmount: 0.005,
            netAmount: 4.995,
            grossRaw: '5000000000',
            feeRaw: '5000000',
            netRaw: '4995000000',
            treasuryAddress: '0x' + 'aa'.repeat(32),
            collectedOnChain: true,
            reference: p.recipientAddress,
            timestamp: new Date().toISOString(),
          },
          sendTicket: 'jwt-ticket',
          txBytesBase64: 'AQID',
        }),
      }
    );
    const parsedPrep = JSON.parse(preparedOut.content[0].text);
    assert.equal(parsedPrep.status, 'REQUIRES_PASSKEY_DIRECT_SEND');
    assert.equal(parsedPrep.pendingOwnerSend.sendTicket, 'jwt-ticket');
    assert.equal(parsedPrep.pendingOwnerSend.isExternal, true);

    const resolvedTool = await executeResolveTransferRecipientTool(
      { recipient: 'alice.sui' },
      TEST_USER,
      {
        findAgentFn: async () => ({ identity_id: SELF_VAULT }) as any,
        lookupContactAlias: async () => null,
        resolveExternalSuiNS: async () => ({
          found: true,
          name: 'alice.sui',
          targetAddress: EXTERNAL_ALICE_SUI,
          isIWalletVault: false,
        }),
      }
    );
    const parsedRes = JSON.parse(resolvedTool.content[0].text);
    assert.equal(parsedRes.status, 'external_suins');
    assert.equal(parsedRes.targetAddress, EXTERNAL_ALICE_SUI);

    // Exact BigInt amount scaling + ALL/MAX support
    assert.equal(
      parseDirectSendAmountToRaw({
        amount: '2.5',
        decimals: 9,
        symbol: 'SUI',
        totalAvailableRaw: 10_000_000_000n,
      }),
      2_500_000_000n
    );
    assert.equal(
      parseDirectSendAmountToRaw({
        amount: 'ALL',
        decimals: 6,
        symbol: 'USDC',
        totalAvailableRaw: 4_473_872n,
      }),
      4_473_872n
    );
    assert.throws(
      () =>
        parseDirectSendAmountToRaw({
          amount: '15',
          decimals: 9,
          symbol: 'SUI',
          totalAvailableRaw: 10_000_000_000n,
        }),
      /INSUFFICIENT_IWALLET_BALANCE/i
    );

    // ContextEngine extracts external .sui from saved contacts & mounts Passkey direct send on transfer turns
    assert.equal(extractTargetFromFactValue('My Slush wallet is george.sui'), 'george.sui');
    assert.equal(extractTargetFromFactValue(`My external address is ${EXTERNAL_SLUSH}`), EXTERNAL_SLUSH);

    const fullTools = MCP_TOOLS.map((t) => ({
      type: 'function' as const,
      function: { name: t.name, description: t.description, parameters: { type: 'object', properties: {} } },
    }));
    const transferDomains = classifyTurnDomains('Send 5 SUI to my external wallet with passkey');
    const scopedNames = selectScopedToolsForTurn(fullTools, transferDomains).map((t) =>
      t.type === 'function' ? t.function.name : ''
    );
    assert.equal(scopedNames.includes('send_asset'), true);
    assert.equal(scopedNames.includes('prepare_passkey_direct_send'), true);
    assert.equal(scopedNames.includes('resolve_transfer_recipient'), true);
  });

  it('executes deterministic "yes" confirmation for external 0x... pendingConfirmation in AgentService', async () => {
    let calledArgs: any = null;
    const fakeMcp = {
      getOpenAITools: () => [],
      getTools: () => [],
      withUserSession: async (_user: AuthUser, fn: (session: any) => Promise<any>) =>
        fn({
          callTool: async (_name: string, args: any) => {
            calledArgs = args;
            return {
              isError: false,
              rawText: JSON.stringify({
                status: 'success',
                digest: 'ConfirmedExtDigest',
                amountFormatted: '2 SUI',
                recipientAddress: EXTERNAL_SLUSH,
                isExternal: true,
              }),
            };
          },
        }),
    };
    const agent = new AgentService(fakeMcp as any);
    const out = await runAsUser(TEST_USER, () =>
      agent.runAgentTurn('yes', false, {
        pendingConfirmation: {
          handle: 'External Sui Wallet',
          domain: EXTERNAL_SLUSH,
          targetAddress: EXTERNAL_SLUSH,
          shortAddress: '0x8ccf…c1c1b',
          isExternal: true,
          recipientType: 'external_address',
          asset: 'SUI',
          amount: '2',
          exactMatch: true,
        },
      })
    );

    assert.equal(calledArgs?.recipientAddress, EXTERNAL_SLUSH);
    assert.equal(calledArgs?.confirmed, true);
    assert.equal(out.receipts.length, 1);
    assert.equal(out.receipts[0]?.type, 'TRANSFER');
  });

  it('ignores expired pendingConfirmation (> 3 minutes old) so saying "yes" later never sends funds', async () => {
    let mcpCalled = false;
    const fakeMcp = {
      getOpenAITools: () => [],
      getTools: () => [],
      withUserSession: async (_user: AuthUser, fn: (session: any) => Promise<any>) =>
        fn({
          callTool: async () => {
            mcpCalled = true;
            return { isError: false, rawText: JSON.stringify({ status: 'success' }) };
          },
        }),
    };
    const agent = new AgentService(fakeMcp as any);
    (agent as any).openai = {
      chat: {
        completions: {
          create: async () => ({
            choices: [{ message: { role: 'assistant', content: 'How can I help?' } }],
          }),
        },
      },
    };

    const expiredAt = Date.now() - 4 * 60_000; // 4 minutes ago (> 3-minute TTL)
    await runAsUser(TEST_USER, () =>
      agent.runAgentTurn('yes', false, {
        pendingConfirmation: {
          handle: 'External Sui Wallet',
          domain: EXTERNAL_SLUSH,
          targetAddress: EXTERNAL_SLUSH,
          shortAddress: '0x8ccf…c1c1b',
          isExternal: true,
          recipientType: 'external_address',
          asset: 'SUI',
          amount: '2',
          exactMatch: true,
          createdAtMs: expiredAt,
        },
      })
    );
    assert.equal(mcpCalled, false, 'Expired pendingConfirmation must NEVER trigger send_asset on "yes"');
  });
});
