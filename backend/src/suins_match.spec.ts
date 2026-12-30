import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractSpokenLabel,
  listOnChainPlatformUsers,
  mergePlatformCandidates,
  resolvePlatformRecipient,
  scorePlatformSubnames,
  spellOutUsername,
  verifyPlatformCandidatesOnChain,
  type PlatformName,
} from './suins_match.js';
import { executeTransferCoin } from './mcp/tools/transfer-coin.tool.js';
import {
  buildReceiptFromStep,
  sanitizeForSpeech,
  truncateHexAddressesInText,
} from './agent/receipts.js';
import {
  matchAgentWakeCall,
  mergePreferencesJson,
  phoneticSkeleton,
  verifyUserSuinsOnChain,
} from './user_data.js';
import { SUI_EXPLORER_BASE_URL } from './utils/constants.js';
import { containsSensitiveSecretMaterial } from './memory/memory.scope.js';
import { AgentService, extractConfirmationIntent } from './agent/agent.service.js';
import {
  getAuthPrincipalKey,
  getAuthSessionPrefix,
  runAsUser,
  type AuthUser,
} from './auth/user-context.js';
import { runToolInIsolatedSessionSubprocess } from './mcp/worker/session-runner.js';
import {
  parsePolicyBudgetAmountToRaw,
  parsePolicyBudgetSuiToMist,
} from './account/account-lifecycle.js';
import {
  formatExceedsPolicyBudgetMessage,
  getAgentCustodyMode,
  hydrateAgentFromDbRecord,
  isPasskeyManagedCustodyMode,
} from './iwallet_zk.js';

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

  it('truncates long 0x addresses in chat prose and skips ReceiptCard for balance lookups', () => {
    const raw =
      'Your handle is georgegoldman.iwallet.sui (0x65922a0e04c696cf7e180ab6845420ea1ce45c137f20d32ce1c0da29a138c12e) with 15.00 SUI.';
    const truncated = truncateHexAddressesInText(raw);
    assert.equal(
      truncated,
      'Your handle is georgegoldman.iwallet.sui (0x6592…c12e) with 15.00 SUI.'
    );
    const spoken = sanitizeForSpeech(truncated);
    assert.ok(!spoken.includes('0x6592'), `Expected truncated hex stripped from speech: ${spoken}`);

    const balanceReceipt = buildReceiptFromStep({
      tool: 'get_agent_wallet_assets',
      args: {},
      result: JSON.stringify({
        hasIWallet: true,
        identityId: '0x65922a0e04c696cf7e180ab6845420ea1ce45c137f20d32ce1c0da29a138c12e',
        suinsName: 'georgegoldman.iwallet.sui',
        sui: { formattedBalance: '15.00 SUI' },
        usdc: { formattedBalance: '0.00 USDC' },
      }),
    });
    assert.equal(balanceReceipt, null);

    // Non-transaction tools (memory, SuiNS lookup, no-op staging) also emit null receipts
    for (const nonTxStep of [
      { tool: 'resolve_suins_name', args: {}, result: JSON.stringify({ name: 'david.iwallet.sui', found: true }) },
      { tool: 'remember_user_fact', args: {}, result: JSON.stringify({ saved: true, fact: { factKey: 'k', factValue: 'v' } }) },
      { tool: 'recall_agent_memory', args: {}, result: JSON.stringify({ facts: [], semanticMemories: [] }) },
      { tool: 'stage_received_assets', args: {}, result: JSON.stringify({ status: 'no_pending_coins', stagedCoins: [] }) },
    ]) {
      assert.equal(buildReceiptFromStep(nonTxStep), null, `Expected null receipt for ${nonTxStep.tool}`);
    }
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

  it('executes exact @david on-chain match autonomously without extra confirmation prompt', async () => {
    let capturedArgs: any = null;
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
        sendAssetFn: async (params) => {
          capturedArgs = params;
          return {
            status: 'submitted',
            digest: 'AUTONOMOUS_EXACT_DIGEST',
            recipientAddress: params.recipientAddress,
            recipientSuinsName: params.recipientSuinsName,
          } as any;
        },
      }
    );

    assert.ok(capturedArgs);
    assert.equal(capturedArgs.recipientAddress, DAVID_VAULT);
    assert.equal(capturedArgs.recipientSuinsName, 'david.iwallet.sui');
    const parsed = JSON.parse(res.content[0].text);
    assert.equal(parsed.digest, 'AUTONOMOUS_EXACT_DIGEST');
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

  it('strictly checks <label>.iwallet.sui first and never falls back to external michael.sui or prompts ZK approval', async () => {
    const EXTERNAL_MICHAEL_SUI = '0xbef60000000000000000000000000000000000000000000000000000000011b5';
    const queriedDomains: string[] = [];
    const mockStrictOrLeakyResolver = async (domain: string) => {
      queriedDomains.push(domain);
      // Simulate external `michael.sui` existing publicly on SuiNS while `michael.iwallet.sui` does NOT exist
      if (domain === 'michael.sui') {
        return {
          found: true,
          name: 'michael.sui',
          targetAddress: EXTERNAL_MICHAEL_SUI,
          isIWalletVault: false,
        };
      }
      return {
        found: false,
        name: domain,
        targetAddress: null,
        isIWalletVault: false,
      };
    };

    for (const input of ['Michael', '@michael', 'michael.sui']) {
      const res = await resolvePlatformRecipient(input, {
        resolveFn: mockStrictOrLeakyResolver,
        entriesOverride: onChainEntries,
      });
      assert.equal(res.status, 'not_found', `Expected not_found for "${input}"`);
      assert.equal(res.candidateDomain, 'michael.iwallet.sui');
    }
    // Verify resolvePlatformRecipient ONLY queried michael.iwallet.sui and never michael.sui
    assert.deepEqual(queriedDomains, [
      'michael.iwallet.sui',
      'michael.iwallet.sui',
      'michael.iwallet.sui',
    ]);

    // Even if a buggy custom resolveFn returned `name: "michael.sui"`, resolvePlatformRecipient still blocks it
    const leakyRes = await resolvePlatformRecipient('Michael', {
      resolveFn: async () => ({
        found: true,
        name: 'michael.sui',
        targetAddress: EXTERNAL_MICHAEL_SUI,
        isIWalletVault: false,
      }),
      entriesOverride: onChainEntries,
    });
    assert.equal(leakyRes.status, 'not_found');

    // Verify executeTransferCoin stops BEFORE sendAgentAsset is ever called (zero ZK approval prompt)
    let sendCalled = false;
    const transferRes = await executeTransferCoin(
      {
        recipientAddress: 'Michael',
        asset: 'SUI',
        amount: 3,
        confirmed: false,
        enforcePolicy: true,
      },
      TEST_USER,
      {
        findAgentFn: async () => ({ name: 'georgegoldman_c85c90_2668' } as any),
        getLatestPolicyFn: async () => CALLER_VAULT,
        resolveRecipient: (raw) =>
          resolvePlatformRecipient(raw, {
            resolveFn: mockStrictOrLeakyResolver,
            entriesOverride: onChainEntries,
          }),
        sendAssetFn: async () => {
          sendCalled = true;
          return { status: 'REQUIRES_CLIENT_ZK_PROOF' } as any;
        },
      }
    );

    assert.equal(sendCalled, false, 'sendAgentAsset must NEVER be called for unregistered Michael');
    assert.equal(transferRes.isError, true);
    assert.match(transferRes.content[0].text, /SUBDOMAIN_NOT_FOUND/);
    assert.match(transferRes.content[0].text, /michael\.iwallet\.sui/i);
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

  it('surfaces a clean error on MCP subprocess failures instead of stalling', async () => {
    const fakeMcp = {
      getOpenAITools: () => [],
      getTools: () => [],
      withUserSession: async (_user: AuthUser, fn: (session: any) => Promise<any>) =>
        fn({
          callTool: async () => ({
            isError: true,
            rawText: 'MCP error -32603: MCP session subprocess exited prematurely with code 1',
          }),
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
          amount: '5',
          exactMatch: true,
        },
      })
    );

    assert.match(out.reply, /internal tool session error/i);
    assert.doesNotMatch(out.reply, /one moment, please/i);
  });
});

describe('Auth Principal & Unbound MCP Worker Isolation', () => {
  it('computes canonical principal keys and session prefixes for bound and unbound users', () => {
    assert.equal(getAuthPrincipalKey(TEST_USER), CALLER_OWNER);
    assert.equal(getAuthSessionPrefix(TEST_USER), '33333333');

    const unboundGoogleUser: AuthUser = {
      gmail: 'Alice.Test@Example.com',
      sub: 'google-sub-1',
      address: '',
      kind: 'user',
      method: 'google',
    };
    assert.equal(getAuthPrincipalKey(unboundGoogleUser), 'gmail:alice.test@example.com');
    assert.equal(getAuthSessionPrefix(unboundGoogleUser), 'alicetes');

    const agentOnlyUser: AuthUser = {
      gmail: '',
      sub: CALLER_VAULT,
      address: '',
      agentId: CALLER_VAULT,
      kind: 'agent',
      method: 'agent-zk',
    };
    assert.equal(getAuthPrincipalKey(agentOnlyUser), `agent:${CALLER_VAULT}`);
    assert.equal(getAuthSessionPrefix(agentOnlyUser), '44444444');

    const emptyUser: AuthUser = { gmail: '', sub: '', address: '' };
    assert.equal(getAuthPrincipalKey(emptyUser), '');
    assert.equal(getAuthSessionPrefix(emptyUser), 'user');
  });

  it('executeTransferCoin falls back to user.gmail when user.address is empty', async () => {
    let seenFindArg = '';
    let seenPolicyArg = '';
    const unboundUser: AuthUser = {
      gmail: 'caller@example.com',
      sub: 'sub-unbound',
      address: '',
      kind: 'user',
      method: 'google',
    };

    const res = await executeTransferCoin(
      {
        recipientAddress: '@david',
        asset: 'SUI',
        amount: 5,
        confirmed: true,
        enforcePolicy: true,
      },
      unboundUser,
      {
        findAgentFn: async (arg) => {
          seenFindArg = String(arg || '');
          return { name: 'caller_agent', identity_id: CALLER_VAULT } as any;
        },
        getLatestPolicyFn: async (arg) => {
          seenPolicyArg = String(arg || '');
          return CALLER_VAULT;
        },
        resolveRecipient: async () => ({
          status: 'exact_onchain',
          label: 'david',
          domain: 'david.iwallet.sui',
          targetAddress: DAVID_VAULT,
          isIWalletVault: true,
          spelled: spellOutUsername('david', 'david.iwallet.sui'),
        }),
        sendAssetFn: async (params) =>
          ({
            status: 'REQUIRES_CLIENT_ZK_PROOF',
            recipient: params.recipientAddress,
            recipientSuinsName: params.recipientSuinsName,
          }) as any,
      }
    );

    assert.equal(seenFindArg, 'caller@example.com');
    assert.equal(seenPolicyArg, CALLER_VAULT);
    const parsed = JSON.parse(res.content[0].text);
    assert.equal(parsed.status, 'REQUIRES_CLIENT_ZK_PROOF');
  });

  it('spawns tool-worker cleanly for unbound Google user (address="") and rejects anonymous principals', async () => {
    await assert.rejects(
      () =>
        runToolInIsolatedSessionSubprocess({
          sessionId: 'anon-reject-test',
          user: { gmail: '', sub: '', address: '' },
          toolName: 'save_object_id',
          args: { key: 'invalid_key', objectId: '0x123' },
          autoSpinDown: true,
        }),
      /without an authenticated user principal/i
    );

    const unboundUser: AuthUser = {
      gmail: 'unbound-worker-test@example.com',
      sub: 'sub-worker-1',
      address: '',
      kind: 'user',
      method: 'google',
    };
    const out = await runToolInIsolatedSessionSubprocess({
      sessionId: `unbound-${Date.now()}`,
      user: unboundUser,
      toolName: 'save_object_id',
      args: { key: 'invalid_key', objectId: '0x123' },
      autoSpinDown: true,
    });

    assert.equal(out.result.isError, true);
    assert.match(out.result.content[0].text, /Forbidden: protocol-level object IDs/i);
  });
});

describe('Spending Policy Budget Conversion & Error Surfacing', () => {
  it('parses valid SUI budget caps into exact MIST and rejects out-of-range inputs', () => {
    const p5 = parsePolicyBudgetSuiToMist(5);
    assert.equal(p5.budgetCapSui, 5);
    assert.equal(p5.budgetCapMist, 5_000_000_000n);

    const pFrac = parsePolicyBudgetSuiToMist('12.5');
    assert.equal(pFrac.budgetCapSui, 12.5);
    assert.equal(pFrac.budgetCapMist, 12_500_000_000n);

    assert.throws(() => parsePolicyBudgetSuiToMist(0), /INVALID_POLICY_BUDGET/i);
    assert.throws(() => parsePolicyBudgetSuiToMist(-3), /INVALID_POLICY_BUDGET/i);
    assert.throws(() => parsePolicyBudgetSuiToMist('abc'), /INVALID_POLICY_BUDGET/i);
    assert.throws(() => parsePolicyBudgetSuiToMist(250_000), /INVALID_POLICY_BUDGET/i);
  });

  it('surfaces EXCEEDS_POLICY_BUDGET cleanly from AgentService', async () => {
    const fakeMcp = {
      getOpenAITools: () => [],
      getTools: () => [],
      withUserSession: async (_user: AuthUser, fn: (session: any) => Promise<any>) =>
        fn({
          callTool: async () => ({
            isError: true,
            rawText:
              'Error sending asset with iWallet ZK proof: EXCEEDS_POLICY_BUDGET: Requested 5 SUI exceeds remaining policy budget cap (0.5 SUI remaining of 0.5 SUI cap). Open your Profile to raise your Spending Budget with Passkey.',
          }),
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
          amount: '5',
          exactMatch: true,
        },
      })
    );

    assert.match(out.reply, /Requested 5 SUI exceeds remaining policy budget cap/i);
    assert.match(out.reply, /Profile/i);
  });

  it('converts per-coin budget caps accurately for 6-decimal USDC and large custom tokens', () => {
    const usdc50 = parsePolicyBudgetAmountToRaw('50.25', 6, 'USDC');
    assert.equal(usdc50.budgetCapHuman, 50.25);
    assert.equal(usdc50.budgetCapRaw, 50_250_000n);

    const pepe2m = parsePolicyBudgetAmountToRaw('2,500,000', 9, 'PEPE');
    assert.equal(pepe2m.budgetCapHuman, 2_500_000);
    assert.equal(pepe2m.budgetCapRaw, 2_500_000_000_000_000n);

    assert.throws(() => parsePolicyBudgetAmountToRaw(2_000_000_000, 9, 'PEPE'), /INVALID_POLICY_BUDGET/i);
  });

  it('formats per-coin EXCEEDS_POLICY_BUDGET messages with coin-native units', () => {
    const dedicatedMsg = formatExceedsPolicyBudgetMessage({
      symbol: 'USDC',
      decimals: 6,
      amountBase: 25_000_000n,
      budgetCapRaw: 10_000_000n,
      amountSpentRaw: 2_500_000n,
      hasDedicatedPolicy: true,
    });
    assert.match(dedicatedMsg, /Requested 25 USDC exceeds remaining USDC policy budget cap/i);
    assert.match(dedicatedMsg, /7\.5 USDC remaining of 10 USDC cap/i);

    const fallbackMsg = formatExceedsPolicyBudgetMessage({
      symbol: 'GOLDMAN',
      decimals: 9,
      amountBase: 5_000_000_000_000n,
      budgetCapRaw: 500_000_000n,
      amountSpentRaw: 0n,
      hasDedicatedPolicy: false,
    });
    assert.match(fallbackMsg, /select GOLDMAN, and set a dedicated GOLDMAN Spending Budget/i);
  });
});

describe('Autonomous Mysten Seal Custody Classification (agent-seal)', () => {
  it('classifies Passkey-owned Seal vaults as agent-seal and gas-station vaults as legacy-server', () => {
    const sealedBlobJson = JSON.stringify({
      ciphertext: 'base64-sealed',
      id_hex: '57b5deadbeef',
      package_id: '0x5147fd42b5216c8cbfd27df9906cec1678600172846132d9ac86b27828b1cd91',
      policy_object_id: '0x57b51888f022114f4bf384d9323648a5b94d50f247044d988932971fc458f063',
    });

    const passkeySealAgent = hydrateAgentFromDbRecord({
      id: 1,
      user_address: CALLER_OWNER,
      agent_name: 'georgegoldman_3333',
      identity_id: CALLER_VAULT,
      identity_hash_hex: '0x' + 'aa'.repeat(32),
      budget_cap_mist: '500000000',
      suins_name: 'georgegoldman.iwallet.sui',
      authorized_gmail: 'caller@example.com',
      sealed_credentials_json: sealedBlobJson,
      tx_digest: null,
      created_at: new Date().toISOString(),
    });
    assert.equal(getAgentCustodyMode(passkeySealAgent), 'agent-seal');
    assert.equal(isPasskeyManagedCustodyMode('agent-seal'), true);
    assert.equal(isPasskeyManagedCustodyMode('user-machine'), true);
    assert.equal(isPasskeyManagedCustodyMode('legacy-server'), false);

    const userMachineAgent = hydrateAgentFromDbRecord({
      id: 2,
      user_address: CALLER_OWNER,
      agent_name: 'device_only',
      identity_id: CALLER_VAULT,
      identity_hash_hex: '0x' + 'bb'.repeat(32),
      budget_cap_mist: '500000000',
      suins_name: 'device.iwallet.sui',
      authorized_gmail: 'caller@example.com',
      sealed_credentials_json: null,
      tx_digest: null,
      created_at: new Date().toISOString(),
    });
    assert.equal(getAgentCustodyMode(userMachineAgent), 'user-machine');
  });
});

describe('Strict Client-Only ZK Key Custody (Zero Backend Backup Storage)', () => {
  it('strips legacy and incoming encryptedZkBackupsByIdentity in mergePreferencesJson while preserving Passkey and voicePersona', () => {
    const existing = JSON.stringify({
      passkeyAddress: CALLER_OWNER,
      voicePersona: { voiceName: 'Aoede', diction: 'conversational' },
      encryptedZkBackupsByIdentity: {
        '0xdeadbeef': { format: 'iwallet-zk-backup-v1', ciphertextHex: 'aa'.repeat(32) },
      },
    });
    const incoming = JSON.stringify({
      voicePersona: { accentLocale: 'en-US' },
      encryptedZkBackupsByIdentity: {
        '0xfeedface': { format: 'iwallet-zk-backup-v1', ciphertextHex: 'bb'.repeat(32) },
      },
    });

    const mergedRaw = mergePreferencesJson(existing, incoming);
    assert.ok(mergedRaw);
    const merged = JSON.parse(mergedRaw!);
    assert.equal(merged.passkeyAddress, CALLER_OWNER);
    assert.equal(merged.voicePersona.voiceName, 'Aoede');
    assert.equal(merged.voicePersona.accentLocale, 'en-US');
    assert.equal('encryptedZkBackupsByIdentity' in merged, false);
  });

  it('blocks direct passwordless ZK secret exports in memory secret redaction', () => {
    assert.equal(containsSensitiveSecretMaterial('iwallet-secret-v1:eyJmb3JtYXQiOiJpd2FsbGV0LXprLXNlY3JldC12MSJ9'), true);
    assert.equal(containsSensitiveSecretMaterial('{"format":"iwallet-zk-secret-v1","salt":"123"}'), true);
    assert.equal(containsSensitiveSecretMaterial('Prefer SUI limit orders on DeepBook'), false);
  });
});

describe('DeepBook ZK Intent Receipt Generation', () => {
  it('builds a confirmed SWAP receipt with clickable Suiscan link for both swap_on_deepbook and deepbook_swap', () => {
    for (const tool of ['swap_on_deepbook', 'deepbook_swap']) {
      const receipt = buildReceiptFromStep({
        tool,
        args: { fromAsset: 'SUI', toAsset: 'DBUSDC', amount: 5 },
        result: JSON.stringify({
          digest: '5SwapDigestMock1111111111111111111111111111',
          poolKey: 'SUI_DBUSDC',
          fromAsset: 'SUI',
          toAsset: 'DBUSDC',
          inputAmount: 5,
          estimatedOutput: 9.85,
          executionMode: 'DeepBook V3',
        }),
      });
      assert.ok(receipt, `Expected SWAP receipt for tool=${tool}`);
      assert.equal(receipt!.type, 'SWAP');
      assert.equal(receipt!.status, 'CONFIRMED');
      assert.equal(
        receipt!.transactions[0]?.suiscanUrl,
        `${SUI_EXPLORER_BASE_URL}/tx/5SwapDigestMock1111111111111111111111111111`
      );
    }
  });

  it('builds a confirmed LIMIT_ORDER receipt with clickable Suiscan link for deepbook_limit_order', () => {
    const receipt = buildReceiptFromStep({
      tool: 'deepbook_limit_order',
      args: { poolKey: 'SUI_DBUSDC', side: 'BUY', price: 1.9, quantity: 10 },
      result: JSON.stringify({
        digest: 'LimitOrderDigestMock22222222222222222222222',
        poolKey: 'SUI_DBUSDC',
        side: 'BUY',
        price: 1.9,
        quantity: 10,
        orderType: 'NO_RESTRICTION',
      }),
    });
    assert.ok(receipt);
    assert.equal(receipt!.type, 'LIMIT_ORDER');
    assert.equal(
      receipt!.transactions[0]?.suiscanUrl,
      `${SUI_EXPLORER_BASE_URL}/tx/LimitOrderDigestMock22222222222222222222222`
    );
  });
});

describe('Numbered Handles & Wake-Call Mention Protection', () => {
  it('keeps numeric suffixes distinct in phoneticSkeleton and scorePlatformSubnames', () => {
    assert.equal(phoneticSkeleton('test'), 'test');
    assert.equal(phoneticSkeleton('test2'), 'test2');
    assert.equal(phoneticSkeleton('test22'), 'test22');
    assert.notEqual(phoneticSkeleton('test'), phoneticSkeleton('test2'));

    const entries: PlatformName[] = [
      {
        name: 'test.iwallet.sui',
        label: 'test',
        address: DAVID_VAULT,
        aliases: ['test'],
        source: 'iwallet_user_agents',
        onChainVerified: true,
      },
      {
        name: 'test2.iwallet.sui',
        label: 'test2',
        address: CALLER_VAULT,
        aliases: ['test2'],
        source: 'iwallet_user_agents',
        onChainVerified: true,
      },
    ];
    const ranked = scorePlatformSubnames('@test', entries);
    assert.equal(ranked[0]?.label, 'test');
    assert.equal(ranked[0]?.reason, 'exact');
    assert.equal(ranked[0]?.score, 1);
    const second = ranked.find((r) => r.label === 'test2');
    assert.ok(!second || second.reason !== 'phonetic');
  });

  it('never rewrites @test recipient to caller agent name @test2 in matchAgentWakeCall', () => {
    const res = matchAgentWakeCall('send 0.02 sui to @test', 'test2', 'T-E-S-T-2');
    assert.equal(res.called, false);
    assert.equal(res.message, 'send 0.02 sui to @test');

    const resSamePron = matchAgentWakeCall('send 0.02 sui to @test', 'test2', 'test');
    assert.equal(resSamePron.called, false);
    assert.equal(resSamePron.message, 'send 0.02 sui to @test');

    const resWake = matchAgentWakeCall('Hey Aliksir, send 0.02 sui to @test', 'Alixir', 'Alixir');
    assert.equal(resWake.called, true);
    assert.equal(resWake.message, 'Hey Alixir, send 0.02 sui to @test');
  });
});
