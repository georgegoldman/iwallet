import crypto from 'node:crypto';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  createExecutionContext,
  getAuthPrincipalKey,
  getAuthSessionPrefix,
  requireUser,
  runWithExecutionContext,
  type AuthUser,
} from '../../auth/user-context.js';
import {
  deriveToolAnnotations,
  type McpServerDomain,
  type McpToolDefinition,
} from '../tools/types.js';
import { isServerConfirmedTransferActive } from '../tools/transfer-coin.tool.js';
import { runToolInIsolatedSessionSubprocess } from '../worker/session-runner.js';

export function resolveMcpSessionMeta(
  extra: any,
  boundUser?: AuthUser
): {
  user: AuthUser;
  sessionId: string;
  explicitSession: boolean;
} {
  const m = extra?._meta?.['iwallet/user'];
  const address = typeof m?.address === 'string' ? m.address.trim().toLowerCase() : '';
  const gmail = typeof m?.gmail === 'string' ? m.gmail.trim().toLowerCase() : '';
  const agentId = typeof m?.agentId === 'string' ? m.agentId.trim().toLowerCase() : '';
  let metaUser: AuthUser | undefined;
  const candidateMetaUser: AuthUser = {
    address: address.startsWith('0x') ? address : '',
    gmail,
    sub: String(m?.sub || gmail || agentId || ''),
    kind: m?.kind === 'agent' ? 'agent' : 'user',
    method: m?.method,
    agentId: agentId.startsWith('0x') ? agentId : undefined,
    agentName: m?.agentName,
  };
  if (getAuthPrincipalKey(candidateMetaUser)) {
    metaUser = candidateMetaUser;
  }

  if (
    boundUser &&
    metaUser &&
    getAuthPrincipalKey(metaUser) !== getAuthPrincipalKey(boundUser)
  ) {
    throw new Error(
      `Principal mismatch in MCP session: bound to ${getAuthPrincipalKey(boundUser)}, got ${getAuthPrincipalKey(metaUser)}`
    );
  }

  const effectiveUser = boundUser || metaUser || requireUser();
  const explicitSessionId = typeof m?.sessionId === 'string' ? m.sessionId.trim() : '';
  const sessionId =
    explicitSessionId ||
    `${getAuthSessionPrefix(effectiveUser)}-${crypto.randomUUID().slice(0, 8)}`;

  return {
    user: effectiveUser,
    sessionId,
    explicitSession: Boolean(explicitSessionId && m?.explicitSession),
  };
}

export interface DomainMcpServerConfig {
  domain: McpServerDomain | 'unified';
  name: string;
  version?: string;
  tools: ReadonlyArray<McpToolDefinition<any>>;
  boundUser?: AuthUser;
  registerExtras?: (server: McpServer, boundUser?: AuthUser) => void;
}

/**
 * Production-grade factory for all Layer 4 Domain-Grouped MCP Servers.
 *
 * Uses official `@modelcontextprotocol/sdk` `registerTool` with `ToolAnnotations`,
 * strict principal parity, read-only in-process fast-path execution, and isolated
 * per-user OS subprocess execution for all mutating / ZK / signing tools.
 */
export function createDomainMcpServer(config: DomainMcpServerConfig): McpServer {
  const server = new McpServer({
    name: config.name,
    version: config.version || '2.0.0',
  });

  for (const tool of config.tools) {
    const annotations = deriveToolAnnotations(tool);
    server.registerTool(
      tool.name,
      {
        title: tool.title || tool.name.replace(/_/g, ' '),
        description: tool.description,
        inputSchema: tool.schema,
        annotations,
      },
      async (args: any, extra: any) => {
        const { user, sessionId, explicitSession } = resolveMcpSessionMeta(
          extra,
          config.boundUser
        );
        if (tool.readOnly) {
          const parsedArgs = z.object(tool.schema).parse(args ?? {});
          const execCtx = createExecutionContext({ user, sessionId });
          const result = await runWithExecutionContext(execCtx, () =>
            tool.handler(parsedArgs, execCtx.user)
          );
          return {
            ...result,
            _meta: {
              mcpServer: config.name,
              domain: config.domain,
              sessionId,
              workerPid: null,
              inProcessRead: true,
            },
          };
        }
        const { result, pid } = await runToolInIsolatedSessionSubprocess({
          sessionId,
          user,
          toolName: tool.name,
          args: args ?? {},
          autoSpinDown: !explicitSession,
          serverAuthorizedExternal: isServerConfirmedTransferActive(),
          ...(tool.timeoutMs ? { timeoutMs: tool.timeoutMs } : {}),
        });
        return {
          ...result,
          _meta: {
            mcpServer: config.name,
            domain: config.domain,
            sessionId,
            workerPid: pid,
          },
        };
      }
    );
  }

  config.registerExtras?.(server, config.boundUser);
  return server;
}

export { ResourceTemplate };
