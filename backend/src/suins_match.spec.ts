import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractSpokenLabel,
  listOnChainPlatformUsers,
  mergePlatformCandidates,
  resolvePlatformRecipient,
  spellOutUsername,
  verifyPlatformCandidatesOnChain,
  type PlatformName,
} from './suins_match.js';
import { executeTransferCoin } from './mcp/tools/transfer-coin.tool.js';
import { sanitizeForSpeech } from './agent/receipts.js';
import { verifyUserSuinsOnChain } from './user_data.js';
import { AgentService, extractConfirmationIntent } from './agent/agent.service.js';
import { runAsUser, type AuthUser } from './auth/user-context.js';

const DAVID_VAULT = '0x1111111111111111111111111111111111111111111111111111111111111111';
const CHINOSO_VAULT = '0x2222222222222222222222222222222222222222222222222222222222222222';
const CALLER_OWNER = '0x3333333333333333333333333333333333333333333333333333333333333333';
const CALLER_VAULT = '0x4444444444444444444444444444444444444444444444444444444444444444';

const TEST_USER: AuthUser = {
  gmail: 'caller@example.com',
  sub: 'sub-123',
  address: CALLER_OWNER,
  agentId: CALLER_VAULT,
  agentName: 'caller_agent',
  kind: 'user',
  method: 'google',
};

describe('Platform Username Spelling & Speech Formatting', () => {
  it('extracts canonical labels from @handle, .sui, and .iwallet.sui inputs', () => {
    assert.equal(extractSpokenLabel('david'), 'david');
    assert.equal(extractSpokenLabel('@David'), 'david');
    assert.equal(extractSpokenLabel('david.sui'), 'david');
    assert.equal(extractSpokenLabel('david.iwallet.sui'), 'david');
  });

  it('spells out usernames cleanly for display and TTS voice', () => {
    const spelled = spellOutUsername('@david', 'david.iwallet.sui');
    assert.equal(spelled.label, 'david');
    assert.equal(spelled.domain, 'david.iwallet.sui');
    assert.equal(spelled.spelledDash, 'D-A-V-I-D');
    assert.equal(spelled.spelledSpeech, 'D, A, V, I, D');
  });

  it('converts hyphenated letter runs into comma-separated spoken letters in sanitizeForSpeech', () => {
    const out = sanitizeForSpeech(
      'Did you mean D-A-V-I-D (@david — david.iwallet.sui, vault 0x1111111111111111)?'
    );
    assert.ok(out.includes('D, A, V, I, D'), `Expected spoken letters in: ${out}`);
    assert.ok(!out.includes('0x11111111'), `Expected hex address stripped in: ${out}`);
  });
});

describe('Strict On-Chain Username Directory & Verification', () => {
  it('merges GraphQL-discovered subdomains and keeps all valid non-zero on-chain targets', async () => {
    const dbCandidates: PlatformName[] = [
      {
        name: 'david.iwallet.sui',
        label: 'david',
        address: '0xdeadbeef00000000000000000000000000000000000000000000000000000000',
        aliases: ['David'],
        source: 'user_records',
      },
      {
        name: 'offchainonly.iwallet.sui',
        label: 'offchainonly',
        address: '0x9999999999999999999999999999999999999999999999999999999999999999',
        aliases: ['Offchain'],
        source: 'user_records',
      },
    ];
    const merged = mergePlatformCandidates(dbCandidates, [
      'david.iwallet.sui',
      'georgegoldman.iwallet.sui',
      'deleted.iwallet.sui',
    ]);

    const verified = await verifyPlatformCandidatesOnChain(merged, async (domain) => {
      if (domain === 'david.iwallet.sui') {
        return { found: true, name: domain, targetAddress: DAVID_VAULT, isIWalletVault: true };
      }
      if (domain === 'georgegoldman.iwallet.sui') {
        return { found: true, name: domain, targetAddress: CHINOSO_VAULT, isIWalletVault: false };
      }
      return { found: false, name: domain, targetAddress: null, isIWalletVault: false };
    });

    assert.equal(verified.length, 2);
    assert.equal(verified[0].name, 'david.iwallet.sui');
    assert.equal(verified[0].address, DAVID_VAULT);
    assert.equal(verified[0].isIWalletVault, true);
    assert.equal(verified[1].name, 'georgegoldman.iwallet.sui');
    assert.equal(verified[1].address, CHINOSO_VAULT);
    assert.equal(verified[1].isIWalletVault, false);
  });

  it('lists @username directory entries with .iwallet.sui domain and filters by query', async () => {
    const verifiedEntries: PlatformName[] = [
      {
        name: 'caller.iwallet.sui',
        label: 'caller',
        address: CALLER_VAULT,
        aliases: ['Caller'],
        source: 'iwallet_user_agents',
        onChainVerified: true,
      },
      {
        name: 'david.iwallet.sui',
        label: 'david',
        address: DAVID_VAULT,
        aliases: ['David'],
        source: 'iwallet_user_agents',
        onChainVerified: true,
      },
      {
        name: 'chinoso.iwallet.sui',
        label: 'chinoso',
        address: CHINOSO_VAULT,
        aliases: ['Chinoso'],
        source: 'iwallet_user_agents',
        onChainVerified: true,
      },
    ];

    const allUsers = await listOnChainPlatformUsers({
      callerAddress: CALLER_OWNER,
      callerAgentId: CALLER_VAULT,
      entriesOverride: verifiedEntries,
    });
    assert.equal(allUsers.length, 3);
    assert.equal(allUsers[0].handle, '@chinoso');
    assert.equal(allUsers[1].handle, '@david');
    assert.equal(allUsers[2].handle, '@caller');
    assert.equal(allUsers[2].isSelf, true);

    const filtered = await listOnChainPlatformUsers({
      query: '@dav',
      entriesOverride: verifiedEntries,
    });
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].domain, 'david.iwallet.sui');
    assert.equal(filtered[0].spelled, 'D-A-V-I-D');
  });

  it('refuses off-chain username persistence in verifyUserSuinsOnChain when not on-chain', async () => {
    const missing = await verifyUserSuinsOnChain('david', CALLER_OWNER, undefined, async () => ({
      status: 'not_found',
      targetAddress: null,
      isIWalletVault: false,
      ownerAddress: null,
    }));
    assert.equal(missing.verified, false);
    assert.match(missing.reason, /SUINS_NOT_ONCHAIN/);

    const ok = await verifyUserSuinsOnChain('david', CALLER_OWNER, undefined, async () => ({
      status: 'found',
      targetAddress: DAVID_VAULT,
      isIWalletVault: true,
      ownerAddress: CALLER_OWNER,
    }));
    assert.equal(ok.verified, true);
    assert.equal(ok.subDomain, 'david.iwallet.sui');
  });
});

describe('Preview-First Transfer Confirmation & Execution', () => {
  const onChainEntries: PlatformName[] = [
    {
      name: 'david.iwallet.sui',
      label: 'david',
      address: DAVID_VAULT,
      aliases: ['David'],
      source: 'iwallet_user_agents',
      onChainVerified: true,
    },
  ];

  const mockResolveOnChain = async (raw: string) => {
    const clean = extractSpokenLabel(raw);
    if (clean === 'david') {
      return {
        found: true,
        name: 'david.iwallet.sui',
        targetAddress: DAVID_VAULT,
        isIWalletVault: true,
      };
    }
    return {
      found: false,
      name: `${clean}.iwallet.sui`,
      targetAddress: null,
      isIWalletVault: false,
    };
  };

  it('asks spelled-out "Did you mean D-A-V-I-D?" preview first before sending when confirmed=false', async () => {
    let sendCalled = false;
    const res = await executeTransferCoin(
      {
        recipientAddress: '@david',
        asset: 'SUI',
        amount: 30,
        confirmed: false,
        enforcePolicy: true,
      },
      TEST_USER,
      {
        findAgentFn: async () => ({ name: 'caller_agent' } as any),
        getLatestPolicyFn: async () => CALLER_VAULT,
        resolveRecipient: (raw) =>
          resolvePlatformRecipient(raw, {
            resolveFn: mockResolveOnChain,
            entriesOverride: onChainEntries,
          }),
        sendAssetFn: async () => {
          sendCalled = true;
          return {} as any;
        },
      }
    );

    assert.equal(sendCalled, false);
    const parsed = JSON.parse(res.content[0].text);
    assert.equal(parsed.status, 'NEEDS_CONFIRMATION');
    assert.equal(parsed.exactMatch, true);
    assert.equal(parsed.handle, '@david');
    assert.equal(parsed.domain, 'david.iwallet.sui');
    assert.equal(parsed.spelledLetters, 'D-A-V-I-D');
    assert.equal(parsed.spelledSpeech, 'D, A, V, I, D');
    assert.equal(parsed.targetAddress, DAVID_VAULT);
  });

  it('executes transfer with recipientSuinsName="david.iwallet.sui" once confirmed=true', async () => {
    let capturedArgs: any = null;
    const res = await executeTransferCoin(
      {
        recipientAddress: 'david.iwallet.sui',
        asset: 'SUI',
        amount: 30,
        confirmed: true,
        enforcePolicy: true,
      },
      TEST_USER,
      {
        findAgentFn: async () => ({ name: 'caller_agent' } as any),
        getLatestPolicyFn: async () => CALLER_VAULT,
        resolveRecipient: (raw) =>
          resolvePlatformRecipient(raw, {
            resolveFn: mockResolveOnChain,
            entriesOverride: onChainEntries,
          }),
        sendAssetFn: async (params) => {
          capturedArgs = params;
          return {
            status: 'REQUIRES_CLIENT_ZK_PROOF',
            recipient: params.recipientAddress,
            recipientSuinsName: params.recipientSuinsName,
          } as any;
        },
      }
    );

    assert.ok(capturedArgs);
    assert.equal(capturedArgs.recipientAddress, DAVID_VAULT);
    assert.equal(capturedArgs.recipientSuinsName, 'david.iwallet.sui');
    const parsed = JSON.parse(res.content[0].text);
    assert.equal(parsed.status, 'REQUIRES_CLIENT_ZK_PROOF');
  });

  it('never bypasses confirmation on fuzzy mismatch even if confirmed=true', async () => {
    let sendCalled = false;
    const res = await executeTransferCoin(
      {
        recipientAddress: 'davd',
        asset: 'SUI',
        amount: 30,
        confirmed: true,
        enforcePolicy: true,
      },
      TEST_USER,
      {
        findAgentFn: async () => ({ name: 'caller_agent' } as any),
        getLatestPolicyFn: async () => CALLER_VAULT,
        resolveRecipient: (raw) =>
          resolvePlatformRecipient(raw, {
            resolveFn: mockResolveOnChain,
            entriesOverride: onChainEntries,
          }),
        sendAssetFn: async () => {
          sendCalled = true;
          return {} as any;
        },
      }
    );

    assert.equal(sendCalled, false);
    const parsed = JSON.parse(res.content[0].text);
    assert.equal(parsed.status, 'NEEDS_CONFIRMATION');
    assert.equal(parsed.exactMatch, false);
    assert.equal(parsed.domain, 'david.iwallet.sui');
    assert.equal(parsed.spelledLetters, 'D-A-V-I-D');
  });

  it('errors clearly when recipient is not registered on-chain anywhere', async () => {
    const res = await executeTransferCoin(
      {
        recipientAddress: 'nonexistentuser999',
        asset: 'SUI',
        amount: 30,
        confirmed: false,
        enforcePolicy: true,
      },
      TEST_USER,
      {
        findAgentFn: async () => ({ name: 'caller_agent' } as any),
        getLatestPolicyFn: async () => CALLER_VAULT,
        resolveRecipient: (raw) =>
          resolvePlatformRecipient(raw, {
            resolveFn: mockResolveOnChain,
            entriesOverride: onChainEntries,
          }),
      }
    );

    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /not registered on-chain/i);
  });
});

describe('Deterministic Server-Side Confirmation ("yes" / "no")', () => {
  it('classifies confirmation and cancellation replies accurately', () => {
    assert.equal(extractConfirmationIntent('yes', 'david.iwallet.sui'), 'confirm');
    assert.equal(extractConfirmationIntent('  Confirm! ', 'david.iwallet.sui'), 'confirm');
    assert.equal(
      extractConfirmationIntent('Yes, send 30 SUI to david.iwallet.sui', 'david.iwallet.sui'),
      'confirm'
    );
    assert.equal(extractConfirmationIntent('cancel', 'david.iwallet.sui'), 'cancel');
    assert.equal(extractConfirmationIntent('no', 'david.iwallet.sui'), 'cancel');
    assert.equal(
      extractConfirmationIntent('send 10 usdc to georgegoldman', 'david.iwallet.sui'),
      'other'
    );
  });

  it('executes send_asset(confirmed=true) directly on "yes" without calling OpenAI', async () => {
    const toolCalls: Array<{ name: string; args: Record<string, any> }> = [];
    const fakeMcp = {
      getOpenAITools: () => [],
      getTools: () => [],
      withUserSession: async (_user: AuthUser, fn: (session: any) => Promise<any>) =>
        fn({
          callTool: async (name: string, args: Record<string, any>) => {
            toolCalls.push({ name, args });
            return {
              rawText: JSON.stringify({
                status: 'REQUIRES_CLIENT_ZK_PROOF',
                pendingZkIntent: {
                  intentId: 'intent-1',
                  action: 'send_asset',
                  asset: args.asset,
                  amountHuman: String(args.amount),
                  recipient: DAVID_VAULT,
                  suinsRecipient: args.recipientAddress,
                },
              }),
            };
          },
        }),
    };

    const agent = new AgentService(fakeMcp as any);
    const out = await runAsUser(TEST_USER, () =>
      agent.runAgentTurn('yes', false, {
        pendingConfirmation: {
          handle: '@david',
          domain: 'david.iwallet.sui',
          spelledLetters: 'D-A-V-I-D',
          asset: 'SUI',
          amount: '30',
          exactMatch: true,
        },
      })
    );

    assert.equal(toolCalls.length, 1);
    assert.equal(toolCalls[0].name, 'send_asset');
    assert.equal(toolCalls[0].args.recipientAddress, 'david.iwallet.sui');
    assert.equal(toolCalls[0].args.amount, '30');
    assert.equal(toolCalls[0].args.asset, 'SUI');
    assert.equal(toolCalls[0].args.confirmed, true);
    assert.equal(out.pendingZkIntents?.length, 1);
    assert.equal(out.pendingConfirmation, null);
    assert.match(out.reply, /david\.iwallet\.sui/i);
  });

  it('cancels pending confirmation cleanly when user types "no"', async () => {
    const fakeMcp = {
      getOpenAITools: () => [],
      getTools: () => [],
      withUserSession: async () => {
        throw new Error('Should not execute MCP tool on cancel');
      },
    };
    const agent = new AgentService(fakeMcp as any);
    const out = await runAsUser(TEST_USER, () =>
      agent.runAgentTurn('no', false, {
        pendingConfirmation: {
          handle: '@david',
          domain: 'david.iwallet.sui',
          spelledLetters: 'D-A-V-I-D',
          asset: 'SUI',
          amount: '30',
          exactMatch: true,
        },
      })
    );

    assert.match(out.reply, /cancelled/i);
    assert.equal(out.pendingConfirmation, null);
    assert.equal(out.pendingZkIntents?.length, 0);
  });
});
