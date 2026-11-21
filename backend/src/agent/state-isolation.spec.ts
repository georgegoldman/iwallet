import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ExecutionContextIsolationError,
  NotAuthenticatedError,
  assertExecutionContextParity,
  createExecutionContext,
  currentExecutionContext,
  requireExecutionContext,
  runWithExecutionContext,
  type AgentExecutionContext,
  type AuthUser,
} from '../auth/user-context.js';
import {
  getLatestLaunchedToken,
  getLatestPolicyFromDb,
  getRecentAssetTransfers,
} from '../db.js';
import { McpService, type McpUserSession } from '../mcp/mcp.service.js';
import { AgentService } from './agent.service.js';

function makeUser(index: number): AuthUser {
  const hex = index.toString(16).padStart(64, '0');
  const vaultHex = (index + 1000).toString(16).padStart(64, '0');
  return {
    gmail: `user${index}@example.com`,
    sub: `google-sub-${index}`,
    address: `0x${hex}`,
    agentId: `0x${vaultHex}`,
    agentName: `agent-${index}`,
    kind: 'user',
    method: 'google',
    sessionJti: `jti-${index}`,
  };
}

test('createExecutionContext returns deeply frozen immutable context and rejects anonymous callers', () => {
  assert.throws(
    () =>
      createExecutionContext({
        user: { gmail: '', sub: '', address: '' },
      }),
    NotAuthenticatedError
  );

  const ctx = createExecutionContext({
    user: makeUser(1),
    sessionId: 'jti-1:tab-alpha',
    requestId: 'req-001',
  });

  assert.equal(Object.isFrozen(ctx), true);
  assert.equal(Object.isFrozen(ctx.user), true);
  assert.equal(ctx.sessionId, 'jti-1:tab-alpha');
  assert.equal(ctx.requestId, 'req-001');
  assert.ok(ctx.userId.startsWith('0x'));
  assert.ok(ctx.vaultId?.startsWith('0x'));

  assert.throws(() => {
    (ctx as any).userId = 'tampered';
  }, TypeError);
  assert.throws(() => {
    (ctx.user as any).gmail = 'tampered@example.com';
  }, TypeError);
});

test('assertExecutionContextParity blocks cross-tenant AsyncLocalStorage vs explicit ExecutionContext mixups', () => {
  const ctxA = createExecutionContext({ user: makeUser(10), sessionId: 'sess-a' });
  const ctxB = createExecutionContext({ user: makeUser(20), sessionId: 'sess-b' });

  runWithExecutionContext(ctxA, () => {
    assert.doesNotThrow(() => assertExecutionContextParity(ctxA));
    assert.throws(
      () => assertExecutionContextParity(ctxB),
      ExecutionContextIsolationError
    );
  });
});

test('db.ts query helpers never fall back to unscoped rows when address is empty', async () => {
  const emptyPolicy = await getLatestPolicyFromDb('');
  assert.equal(emptyPolicy, '');

  const emptyTransfers = await getRecentAssetTransfers(10, '');
  assert.deepEqual(emptyTransfers, []);

  const emptyToken = await getLatestLaunchedToken(undefined, '');
  assert.equal(emptyToken, undefined);
});

test('AgentService is 100% stateless and isolates 20 concurrent users without cross-talk', async () => {
  const observedAsyncUsers = new Map<string, string[]>();

  const mockMcp = {
    getTools: () => [
      {
        name: 'get_sui_price',
        description: 'Fetches real-time SUI USD price',
        inputSchema: { type: 'object', properties: {} },
      },
    ],
    getOpenAITools: () => [
      {
        type: 'function' as const,
        function: {
          name: 'get_sui_price',
          description: 'Fetches real-time SUI USD price',
          parameters: { type: 'object', properties: {} },
        },
      },
    ],
    async withExecutionContext<T>(
      ctx: AgentExecutionContext,
      fn: (scoped: Readonly<AgentExecutionContext<McpUserSession>>) => Promise<T>
    ): Promise<T> {
      assertExecutionContextParity(ctx);
      const mcpClient: McpUserSession = Object.freeze({
        sessionId: `mcp-${ctx.sessionId}`,
        userId: ctx.userId,
        callTool: async <R = any>(toolName: string) => {
          // Introduce random async scheduling jitter to interleave all 20 concurrent users
          await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 20) + 2));
          const active = requireExecutionContext();
          assert.equal(
            active.userId,
            ctx.userId,
            `Cross-talk detected in MCP tool ${toolName}: expected ${ctx.userId}, got ${active.userId}`
          );
          const log = observedAsyncUsers.get(ctx.userId) || [];
          log.push(`${active.sessionId}:${toolName}`);
          observedAsyncUsers.set(ctx.userId, log);

          const unitPrice = 2.5 + Number(ctx.user.sub.replace(/\D/g, '') || 0) * 0.01;
          const payload = {
            price: unitPrice,
            priceUsd: unitPrice,
            change24hPct: 4.2,
            high24hUsd: 2.7,
            low24hUsd: 2.3,
            volume24hUsd: 520_000_000,
            marketCapUsd: 8_100_000_000,
            source: 'CoinGecko',
            fetchedAt: new Date().toISOString(),
          };
          return {
            parsed: payload as unknown as R,
            rawText: JSON.stringify(payload),
            isError: false,
            workerPid: 9999,
            sessionId: `mcp-${ctx.sessionId}`,
          };
        },
      });
      const scoped = createExecutionContext({
        user: ctx.user,
        sessionId: ctx.sessionId,
        requestId: ctx.requestId,
        mcpClient,
      });
      return runWithExecutionContext(scoped, () => fn(scoped));
    },
  } as unknown as McpService;

  const agentService = new AgentService(mockMcp, undefined);
  (agentService as any).openai = {
    chat: {
      completions: {
        create: async (req: { messages: Array<{ role: string; content?: any }> }) => {
          const active = requireExecutionContext();
          const lastMsg = req.messages[req.messages.length - 1];
          if (lastMsg?.role === 'tool') {
            const toolPayload = JSON.parse(String(lastMsg.content || '{}'));
            const p = Number(toolPayload.priceUsd ?? toolPayload.price ?? 0).toFixed(4);
            return {
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: `SUI is trading at $${p} USD for ${active.userId.slice(0, 10)}.`,
                  },
                },
              ],
            };
          }
          return {
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: `call-${active.requestId}`,
                      type: 'function',
                      function: {
                        name: 'get_sui_price',
                        arguments: '{}',
                      },
                    },
                  ],
                },
              },
            ],
          };
        },
      },
    },
  };

  // Verify AgentService stores ONLY injected stateless dependencies (`mcp`, `memory`, `openai`) — zero Maps/user fields
  const ownKeysBefore = Object.keys(agentService);
  for (const key of ownKeysBefore) {
    const val = (agentService as any)[key];
    assert.equal(
      val instanceof Map || val instanceof Set,
      false,
      `AgentService must not hold mutable Map/Set property "${key}"`
    );
  }

  // Launch 20 concurrent user turns with distinct ExecutionContexts
  const turns = Array.from({ length: 20 }, (_, i) => {
    const idx = i + 1;
    const user = makeUser(idx);
    const ctx = createExecutionContext({
      user,
      sessionId: `tab-session-${idx}`,
      requestId: `req-${idx}`,
    });
    return (async () => {
      await new Promise((r) => setTimeout(r, (20 - idx) % 7));
      // Use direct SUI price fast-path which exercises runTurn + mcp.withExecutionContext + scopedCtx.mcpClient
      const res = await agentService.runTurn(ctx, 'what is the sui price right now?');
      return { idx, ctx, res };
    })();
  });

  const settled = await Promise.all(turns);
  assert.equal(settled.length, 20);

  for (const { idx, ctx, res } of settled) {
    const expectedPrice = (2.5 + idx * 0.01).toFixed(4);
    assert.ok(
      res.reply.includes(expectedPrice),
      `User ${idx} reply "${res.reply}" did not match isolated price ${expectedPrice}`
    );
    assert.deepEqual(observedAsyncUsers.get(ctx.userId), [`tab-session-${idx}:get_sui_price`]);
  }

  // Verify zero ambient context remains outside runTurn and AgentService own keys remain unchanged
  assert.equal(currentExecutionContext(), undefined);
  assert.deepEqual(Object.keys(agentService), ownKeysBefore);
});

test('McpService.withExecutionContext tears down ephemeral worker subprocess in try/finally on both success and throw', async () => {
  const mcp = new McpService();
  await mcp.onModuleInit();

  try {
    const ctx = createExecutionContext({
      user: makeUser(77),
      sessionId: 'ephemeral-check-77',
    });

    // 1. Normal tool call inside withExecutionContext -> subprocess torn down in finally
    const res = await mcp.withExecutionContext(ctx, async (scopedCtx) => {
      assert.ok(scopedCtx.mcpClient, 'Expected scopedCtx.mcpClient to be attached');
      assert.equal(requireExecutionContext().userId, ctx.userId);
      const chartOut = await scopedCtx.mcpClient.callTool('render_onchain_line_chart', {
        metric: 'sui_tvl',
        variant: 'area',
        limit: 10,
      });
      assert.equal(chartOut.isError, false);
      assert.equal(chartOut.parsed?.kind, 'echarts_line_chart');
      assert.equal(mcp.getActiveSessionSubprocesses().length, 1);
      return chartOut.parsed;
    });

    assert.equal(res.metric, 'sui_tvl');
    assert.equal(
      mcp.getActiveSessionSubprocesses().length,
      0,
      'Expected ephemeral MCP worker subprocess to be killed in finally after success'
    );

    // 2. Simulated exception mid-turn -> subprocess STILL torn down in finally
    await assert.rejects(
      () =>
        mcp.withExecutionContext(ctx, async (scopedCtx) => {
          await scopedCtx.mcpClient!.callTool('render_onchain_line_chart', {
            metric: 'sui_tvl',
            limit: 10,
          });
          assert.equal(mcp.getActiveSessionSubprocesses().length, 1);
          throw new Error('Simulated mid-turn failure');
        }),
      /Simulated mid-turn failure/
    );

    assert.equal(
      mcp.getActiveSessionSubprocesses().length,
      0,
      'Expected ephemeral MCP worker subprocess to be killed in finally even when turn throws'
    );
  } finally {
    await mcp.onModuleDestroy();
  }
});
