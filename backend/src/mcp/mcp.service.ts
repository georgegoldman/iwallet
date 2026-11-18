import crypto from 'node:crypto';
import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  getAuthPrincipalKey,
  getAuthSessionPrefix,
  requireUser,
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
  sessionId: string;
  callTool: <T = any>(
    toolName: string,
    args: Record<string, any>
  ) => Promise<McpToolExecutionOutput<T>>;
}

/**
 * NestJS MCP Service (`src/mcp/mcp.service.ts`).
 * Hosts the in-process `McpServer` (`src/mcp/mcp.server.ts`).
 * When a user session invokes tools (`withUserSession` / `callTool`), the MCP Server
 * spawns an isolated asynchronous OS subprocess (`src/mcp/worker/tool-worker.ts`) for
 * that user session and immediately spins it down in `finally` when the session finishes.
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
      version: '1.0.0',
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([
      this.server.connect(serverTransport),
      this.client.connect(clientTransport),
    ]);

    const { tools } = await this.client.listTools();
    this.tools = tools;
    console.log(
      `[MCP] ✅ MCP Server initialized with ${this.tools.length} tools (isolated async subprocess per user session)`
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
   * Runs a user turn against the MCP Server under a dedicated `sessionId`.
   * The MCP Server spawns an isolated asynchronous child process (`tool-worker.ts`) for `sessionId`,
   * executes all tool calls for this turn inside that subprocess, and immediately spins the
   * subprocess down in `finally` as soon as the user's process is done.
   */
  async withUserSession<T>(
    user: AuthUser,
    fn: (session: McpUserSession) => Promise<T>
  ): Promise<T> {
    const principalKey = getAuthPrincipalKey(user);
    const sessionId = `${getAuthSessionPrefix(user)}-${crypto.randomUUID().slice(0, 8)}`;
    try {
      const session: McpUserSession = {
        sessionId,
        callTool: async <R = any>(toolName: string, args: Record<string, any>) => {
          console.log(
            `\x1b[33m[Voice -> MCP Server -> Tool: ${toolName} (session:${sessionId} user:${(principalKey || 'anon').slice(0, 14)}...)]\x1b[0m`
          );
          const result = await this.client.callTool({
            name: toolName,
            arguments: args,
            _meta: {
              'iwallet/user': {
                address: user.address,
                gmail: user.gmail || '',
                sub: user.sub,
                kind: user.kind,
                method: user.method,
                agentId: user.agentId,
                agentName: user.agentName,
                sessionId,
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
            sessionId,
          };
        },
      };

      return await fn(session);
    } finally {
      await closeUserSessionSubprocess(sessionId, 'user-process-done');
    }
  }

  /**
   * Executes a single MCP tool call in an isolated user-session subprocess that spins up
   * for the call and immediately spins down when done.
   */
  async callTool<T = any>(
    toolName: string,
    args: Record<string, any>,
    explicitUser?: AuthUser
  ): Promise<McpToolExecutionOutput<T>> {
    const user = explicitUser || requireUser();
    return this.withUserSession(user, async (session) => {
      const out = await session.callTool<T>(toolName, args);
      if (out.isError) {
        throw new Error(out.rawText || `MCP tool ${toolName} failed`);
      }
      return out;
    });
  }
}
