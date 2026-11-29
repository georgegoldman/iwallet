import crypto from 'node:crypto';
import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  assertExecutionContextParity,
  createExecutionContext,
  getAuthPrincipalKey,
  getAuthSessionPrefix,
  requireExecutionContext,
  runWithExecutionContext,
  sanitizeSessionSegment,
  type AgentExecutionContext,
  type AuthUser,
} from '../auth/user-context.js';
import { createIWalletMcpServer } from './mcp.server.js';
import {
  closeUserSessionSubprocess,
  listActiveSessionSubprocesses,
  shutdownAllSessionSubprocesses,
} from './worker/session-runner.js';

export interface McpToolExecutionOutput<T = any> {
  parsed: T;
  rawText: string;
  isError: boolean;
  workerPid: number | null;
  sessionId: string;
}

export interface McpUserSession {
  readonly sessionId: string;
  readonly userId: string;
  callTool: <T = any>(
    toolName: string,
    args: Record<string, any>
  ) => Promise<McpToolExecutionOutput<T>>;
}

/**
 * Stateless NestJS MCP Orchestrator (`src/mcp/mcp.service.ts`).
 * Never stores per-user state on `this`. Every turn executes inside `withExecutionContext`,
 * which spawns an isolated OS child process (`src/mcp/worker/tool-worker.ts`), attaches a frozen
 * `mcpClient` handle strictly to that turn's `AgentExecutionContext`, and tears down the child
 * process unconditionally in `finally`.
 */
@Injectable()
export class McpService implements OnModuleInit, OnModuleDestroy {
  private server!: McpServer;
  private client!: Client;
  tools: Awaited<ReturnType<Client['listTools']>>['tools'] = [];

  async onModuleInit() {
    this.server = createIWalletMcpServer();
    this.client = new Client({
      name: 'iwallet-voice-mcp-client',
      version: '1.5.0',
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([
      this.server.connect(serverTransport),
      this.client.connect(clientTransport),
    ]);

    const { tools } = await this.client.listTools();
    this.tools = tools;
    console.log(
      `[MCP] ✅ MCP Server initialized with ${this.tools.length} tools (isolated try/finally async subprocess per ExecutionContext)`
    );
  }

  async onModuleDestroy() {
    await shutdownAllSessionSubprocesses();
    await Promise.allSettled([this.client?.close(), this.server?.close()]);
  }

  getTools() {
    return this.tools;
  }

  getOpenAITools(toolsList = this.tools) {
    return toolsList.map((tool) => ({
      type: 'function' as const,
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.inputSchema,
      },
    }));
  }

  getActiveSessionSubprocesses() {
    return listActiveSessionSubprocesses();
  }

  /**
   * Primary execution boundary: attaches an isolated per-turn `McpUserSession` (`mcpClient`)
   * to a frozen `AgentExecutionContext`, runs `fn(scopedCtx)` inside `AsyncLocalStorage`, and
   * tears down the ephemeral child process in `finally`.
   */
  async withExecutionContext<T>(
    ctx: AgentExecutionContext,
    fn: (scopedCtx: Readonly<AgentExecutionContext<McpUserSession>>) => Promise<T>
  ): Promise<T> {
    assertExecutionContextParity(ctx);
    const shortParentSession = sanitizeSessionSegment(ctx.sessionId).slice(0, 14) || 'turn';
    const mcpSessionId = `${getAuthSessionPrefix(ctx.user)}-${shortParentSession}-${crypto.randomUUID().slice(0, 8)}`;

    try {
      const mcpClient: McpUserSession = Object.freeze({
        sessionId: mcpSessionId,
        userId: ctx.userId,
        callTool: async <R = any>(toolName: string, args: Record<string, any>) => {
          assertExecutionContextParity(ctx);
          console.log(
            `\x1b[33m[Voice -> MCP Server -> Tool: ${toolName} (session:${mcpSessionId} user:${ctx.userId.slice(0, 14)}...)]\x1b[0m`
          );
          const result = await this.client.callTool({
            name: toolName,
            arguments: args,
            _meta: {
              'iwallet/user': {
                address: ctx.user.address,
                gmail: ctx.user.gmail || '',
                sub: ctx.user.sub,
                kind: ctx.user.kind,
                method: ctx.user.method,
                agentId: ctx.user.agentId,
                agentName: ctx.user.agentName,
                sessionJti: ctx.user.sessionJti,
                sessionId: mcpSessionId,
                explicitSession: true,
              },
            },
          });

          const rawText = (result.content as Array<{ type: string; text?: string }>)
            .filter((b) => b.type === 'text')
            .map((b) => b.text || '')
            .join('\n');

          let parsed: any = rawText;
          try {
            parsed = JSON.parse(rawText);
          } catch {
            // plain text output
          }

          const workerPid =
            typeof (result as any)?._meta?.workerPid === 'number'
              ? (result as any)._meta.workerPid
              : null;

          return {
            parsed: parsed as R,
            rawText,
            isError: Boolean(result.isError),
            workerPid,
            sessionId: mcpSessionId,
          };
        },
      });

      const scopedCtx = createExecutionContext<McpUserSession>({
        user: ctx.user,
        sessionId: ctx.sessionId,
        requestId: ctx.requestId,
        mcpClient,
      });

      return await runWithExecutionContext(scopedCtx, () => fn(scopedCtx));
    } finally {
      await closeUserSessionSubprocess(mcpSessionId, 'turn-finally-teardown');
    }
  }

  /**
   * Convenience wrapper over `withExecutionContext` for callers holding an `AuthUser`.
   */
  async withUserSession<T>(
    user: AuthUser,
    fn: (session: McpUserSession) => Promise<T>,
    sessionId?: string
  ): Promise<T> {
    if (!getAuthPrincipalKey(user)) {
      throw new Error('Cannot open MCP user session for unauthenticated principal.');
    }
    const ctx = createExecutionContext({ user, sessionId });
    return this.withExecutionContext(ctx, (scopedCtx) => fn(scopedCtx.mcpClient!));
  }

  async callTool<T = any>(
    toolName: string,
    args: Record<string, any>,
    explicitUser?: AuthUser
  ): Promise<McpToolExecutionOutput<T>> {
    const ctx = explicitUser
      ? createExecutionContext({ user: explicitUser })
      : requireExecutionContext();
    return this.withExecutionContext(ctx, async (scopedCtx) => {
      const out = await scopedCtx.mcpClient!.callTool<T>(toolName, args);
      if (out.isError) {
        throw new Error(out.rawText || `MCP tool ${toolName} failed`);
      }
      return out;
    });
  }
}
