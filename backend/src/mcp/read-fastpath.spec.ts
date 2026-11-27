import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { currentUser, type AuthUser } from '../auth/user-context.js';
import { createIWalletMcpServer } from './mcp.server.js';
import { MCP_TOOLS, MCP_TOOLS_BY_NAME } from './tools/index.js';

const EXPECTED_READ_ONLY_TOOLS = [
  'get_agent_wallet_assets',
  'resolve_suins_name',
  'find_platform_names',
  'get_iwallet_onchain_history',
  'get_saved_objects',
  'get_token_market_feed',
  'get_wallet_balance',
  'get_my_profile',
  'get_recent_transfers',
  'check_agent_call_name_available',
  'get_sui_price',
  'recall_agent_memory',
  'list_user_facts',
  'monitor_sui_market',
  'analyze_sui_market',
  'inspect_sui_trades',
  'monitor_sui_nfts',
  'analyze_sui_nft',
  'inspect_sui_nft_trades',
  'render_onchain_line_chart',
  'predict_market_outlook',
  'get_deepbook_pools',
  'get_deepbook_quote',
  'get_deepbook_orderbook',
  'get_deepbook_orders',
];

const EXPECTED_ISOLATED_WRITE_TOOLS = [
  'transfer_coin',
  'send_asset',
  'stage_received_assets',
  'add_allowlisted_address',
  'swap_coin',
  'swap_on_deepbook',
  'place_deepbook_limit_order',
  'cancel_deepbook_orders',
  'withdraw_deepbook_manager',
  'buy_from_curve',
  'sell_to_curve',
  'launch_and_tunnel',
  'mint_nft',
  'create_agent_iwallet',
  'register_iwallet_suins',
  'remember_user_fact',
  'forget_user_memory',
  'save_object_id',
  'set_agent_call_name',
];

test('MCP read-only tools are explicitly flagged readOnly: true while write/ZK tools stay isolated', () => {
  for (const name of EXPECTED_READ_ONLY_TOOLS) {
    const tool = MCP_TOOLS_BY_NAME.get(name);
    assert.ok(tool, `Expected read tool ${name} to be registered`);
    assert.equal(tool.readOnly, true, `Expected ${name} to have readOnly: true`);
  }

  for (const name of EXPECTED_ISOLATED_WRITE_TOOLS) {
    const tool = MCP_TOOLS_BY_NAME.get(name);
    assert.ok(tool, `Expected write/ZK tool ${name} to be registered`);
    assert.notEqual(tool.readOnly, true, `Write/ZK tool ${name} must NEVER bypass subprocess isolation`);
  }

  assert.ok(MCP_TOOLS.length >= EXPECTED_READ_ONLY_TOOLS.length + EXPECTED_ISOLATED_WRITE_TOOLS.length);
});

test('createIWalletMcpServer executes readOnly tools in-process for Google-auth users without ZK vault', async () => {
  const googleOnlyUser: AuthUser = {
    gmail: 'reader@example.com',
    sub: 'google-sub-reader',
    address: '',
    agentId: 'gmail:reader@example.com',
    kind: 'user',
    method: 'google',
    sessionJti: 'jti-reader',
  };

  const targetTool = MCP_TOOLS_BY_NAME.get('list_user_facts');
  assert.ok(targetTool);
  const origHandler = targetTool.handler;

  let observedContextUser: AuthUser | undefined;
  targetTool.handler = async (_args: any, userArg?: AuthUser) => {
    observedContextUser = currentUser() || userArg;
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            ok: true,
            principal: observedContextUser?.agentId,
            zkFree: true,
          }),
        },
      ],
    };
  };

  const server = createIWalletMcpServer(googleOnlyUser);
  const client = new Client({ name: 'read-fastpath-spec', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  try {
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const callRes = (await client.callTool({
      name: 'list_user_facts',
      arguments: {},
    })) as any;

    assert.equal(callRes?._meta?.inProcessRead, true);
    assert.equal(callRes?._meta?.workerPid, null);
    assert.equal(observedContextUser?.gmail, 'reader@example.com');
    assert.equal(observedContextUser?.agentId, 'gmail:reader@example.com');
    assert.equal(observedContextUser?.address, '');

    const textContent = callRes?.content?.[0]?.text || '';
    const parsed = JSON.parse(textContent);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.principal, 'gmail:reader@example.com');
    assert.equal(parsed.zkFree, true);
  } finally {
    targetTool.handler = origHandler;
    await client.close().catch(() => {});
    await server.close().catch(() => {});
  }
});
