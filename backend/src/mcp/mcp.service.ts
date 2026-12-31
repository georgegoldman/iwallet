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
import { createFederatedDomainMcpServers } from './mcp.server.js';
import { MCP_TOOLS_BY_NAME } from './tools/index.js';
import { MCP_SERVER_DOMAINS, type McpServerDomain } from './tools/types.js';
import {
  closeUserSessionSubprocess,
  getWarmUserSessionId,
  isWarmWorkerPoolEnabled,
  listActiveSessionSubprocesses,
  prewarmUserSessionSubprocess,
  shutdownAllSessionSubprocesses,
  touchWarmSessionIdleTimer,
} from './worker/session-runner.js';
import { coinGeckoMcpClientSingleton } from '../coingecko-mcp/coingecko-mcp.client.js';

export interface McpToolExecutionOutput<T = any> {
  parsed: T;
  rawText: string;
  isError: boolean;
  workerPid: number | null;
  sessionId: string;
  mcpServer?: McpServerDomain;
}

export interface McpUserSession {
  readonly sessionId: string;
  readonly userId: string;
  callTool: <T = any>(
    toolName: string,
    args: Record<string, any>
  ) => Promise<McpToolExecutionOutput<T>>;
}

interface MountedDomainMcp {
  domain: McpServerDomain;
  serverName: string;
  server: McpServer;
  client: Client;
  toolNames: string[];
}

/**
 * Stateless NestJS Federated MCP Orchestrator (`src/mcp/mcp.service.ts`).
 *
 * Mounts all 4 Layer 4 Domain-Grouped Modular MCP Servers over zero-hop `InMemoryTransport`:
 *   1. `spot-perps` (`iwallet-spot-perps-mcp`)
 *   2. `yield-lp` (`iwallet-yield-lp-mcp`)
 *   3. `prediction` (`iwallet-prediction-mcp`)
 *   4. `wallet-kiosk-launch` (`iwallet-wallet-kiosk-launch-mcp`)
 *
 * Never stores per-user state on `this`. Every turn executes inside `withExecutionContext`,
 * routes each tool call over the MCP protocol to its owning domain MCP server, runs
 * mutating/ZK tools inside an isolated per-user subprocess (`tool-worker.ts`), and tears
 * down the child process unconditionally in `finally`.
 */
@Injectable()
export class McpService implements OnModuleInit, OnModuleDestroy {
  private readonly mounted = new Map<McpServerDomain, MountedDomainMcp>();
  private readonly toolToDomain = new Map<string, McpServerDomain>();
  private initPromise: Promise<void> | null = null;
  private shuttingDown = false;
  tools: Awaited<ReturnType<Client['listTools']>>['tools'] = [];

  async onModuleInit() {
    await this.ensureInitialized();
  }

  private async ensureInitialized(): Promise<void> {
    if (this.mounted.size === MCP_SERVER_DOMAINS.length && this.toolToDomain.size > 0) {
      return;
    }
    if (this.initPromise) {
      await this.initPromise;
      return;
    }
    this.shuttingDown = false;
    this.initPromise = (async () => {
      this.mounted.clear();
      this.toolToDomain.clear();
      const servers = createFederatedDomainMcpServers();
      const aggregatedTools: Awaited<ReturnType<Client['listTools']>>['tools'] = [];

      for (const domain of MCP_SERVER_DOMAINS) {
        const server = servers[domain];
        const serverName = `iwallet-${domain}-mcp`;
        const client = new Client({
          name: `iwallet-federated-client-${domain}`,
          version: '2.0.0',
        });
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        await Promise.all([
          server.connect(serverTransport),
          client.connect(clientTransport),
        ]);

        const { tools } = await client.listTools();
        const toolNames: string[] = [];
        for (const tool of tools) {
          if (this.toolToDomain.has(tool.name)) {
            throw new Error(
              `Duplicate MCP tool "${tool.name}" mounted in both "${this.toolToDomain.get(tool.name)}" and "${domain}"`
            );
          }
          this.toolToDomain.set(tool.name, domain);
          toolNames.push(tool.name);
          aggregatedTools.push(tool);
        }

        this.mounted.set(domain, {
          domain,
          serverName,
          server,
          client,
          toolNames,
        });
      }

      this.tools = aggregatedTools;
      const summary = MCP_SERVER_DOMAINS.map(
        (d) => `${d}=${this.mounted.get(d)?.toolNames.length ?? 0}`
      ).join(', ');
      console.log(
        `[MCP] ✅ Federated 4-server MCP bus initialized with ${this.tools.length} tools (${summary}) — direct InMemoryTransport + isolated subprocess per turn`
      );
    })();
    try {
      await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  async onModuleDestroy() {
    this.shuttingDown = true;
    await shutdownAllSessionSubprocesses();
    await coinGeckoMcpClientSingleton.close().catch(() => {});
    await Promise.allSettled(
      Array.from(this.mounted.values()).flatMap((m) => [
        m.client.close(),
        m.server.close(),
      ])
    );
    this.mounted.clear();
    this.toolToDomain.clear();
  }

  getTools() {
    return this.tools;
  }

  getDomainForTool(toolName: string): McpServerDomain | undefined {
    return this.toolToDomain.get(toolName);
  }

  getServersSummary() {
    return Array.from(this.mounted.values()).map((m) => ({
      domain: m.domain,
      serverName: m.serverName,
      toolCount: m.toolNames.length,
      tools: [...m.toolNames],
    }));
  }

  async listResources(domain?: McpServerDomain) {
    const targets = domain
      ? [this.mounted.get(domain)].filter((x): x is MountedDomainMcp => Boolean(x))
      : Array.from(this.mounted.values());
    const out: Array<{ domain: McpServerDomain; resources: any[] }> = [];
    for (const m of targets) {
      try {
        const res = await m.client.listResources();
        out.push({ domain: m.domain, resources: res.resources || [] });
      } catch {
        out.push({ domain: m.domain, resources: [] });
      }
    }
    return out;
  }

  async readResource(domain: McpServerDomain, uri: string) {
    const target = this.mounted.get(domain);
    if (!target) {
      throw new Error(`Unknown MCP server domain "${domain}"`);
    }
    return target.client.readResource({ uri });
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
   * Non-blocking per-user worker pre-warm so the first mutating tool call executes in ~1ms
   * instead of paying a ~3s cold Node subprocess fork.
   */
  prewarmForUser(user: AuthUser): void {
    prewarmUserSessionSubprocess(user);
  }

  /**
   * Primary execution boundary: attaches an isolated per-user `McpUserSession` (`mcpClient`)
   * to a frozen `AgentExecutionContext`, routes each tool call to its owning Layer 4 Domain
   * MCP Server, and runs `fn(scopedCtx)` inside `AsyncLocalStorage`.
   */
  async withExecutionContext<T>(
    ctx: AgentExecutionContext,
    fn: (scopedCtx: Readonly<AgentExecutionContext<McpUserSession>>) => Promise<T>
  ): Promise<T> {
    assertExecutionContextParity(ctx);
    const useWarmPool = isWarmWorkerPoolEnabled();
    const shortParentSession = sanitizeSessionSegment(ctx.sessionId).slice(0, 14) || 'turn';
    const mcpSessionId = useWarmPool
      ? getWarmUserSessionId(ctx.user)
      : `${getAuthSessionPrefix(ctx.user)}-${shortParentSession}-${crypto.randomUUID().slice(0, 8)}`;

    try {
      const mcpClient: McpUserSession = Object.freeze({
        sessionId: mcpSessionId,
        userId: ctx.userId,
        callTool: async <R = any>(toolName: string, args: Record<string, any>) => {
          assertExecutionContextParity(ctx);
          if (this.shuttingDown) {
            throw new Error(
              'iWallet is finishing a quick update — please retry your request in a moment.'
            );
          }
          if (this.toolToDomain.size === 0 || this.mounted.size === 0) {
            await this.ensureInitialized();
          }
          const domain = this.toolToDomain.get(toolName);
          const target = domain ? this.mounted.get(domain) : undefined;
          if (!domain || !target) {
            throw new Error(`Unknown federated MCP tool: "${toolName}"`);
          }

          const toolDef = MCP_TOOLS_BY_NAME.get(toolName);
          const workerTimeoutMs = Math.max(60_000, Number(toolDef?.timeoutMs || 60_000));
          const clientRequestTimeoutMs = workerTimeoutMs + 15_000;

          console.log(
            `\x1b[33m[Worker -> MCP:${domain} -> Tool: ${toolName} (session:${mcpSessionId} user:${ctx.userId.slice(0, 14)}...)]\x1b[0m`
          );
          const result = await target.client.callTool(
            {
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
            },
            undefined,
            { timeout: clientRequestTimeoutMs }
          );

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
            mcpServer: domain,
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
      if (useWarmPool) {
        touchWarmSessionIdleTimer(mcpSessionId);
      } else {
        await closeUserSessionSubprocess(mcpSessionId, 'turn-finally-teardown');
      }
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
