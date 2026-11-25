import dns from 'node:dns';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
dns.setDefaultResultOrder('ipv4first');
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  createExecutionContext,
  getAuthPrincipalKey,
  getAuthSessionPrefix,
  requireUser,
  runWithExecutionContext,
  type AuthUser,
} from '../auth/user-context.js';
import { MCP_TOOLS } from './tools/index.js';
import { runToolInIsolatedSessionSubprocess } from './worker/session-runner.js';

function resolveSessionMeta(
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

/**
 * Creates the iWallet `McpServer` (`src/mcp/mcp.server.ts`).
 * Whenever a tool is invoked on this MCP Server, the MCP Server executes the tool
 * asynchronously inside an isolated child OS subprocess (`src/mcp/worker/tool-worker.ts`)
 * dedicated to that user session (`sessionId` + `user`).
 */
export function createIWalletMcpServer(boundUser?: AuthUser): McpServer {
  const server = new McpServer({
    name: 'iwallet-agentic-commerce-mcp',
    version: '1.0.0',
  });

  for (const tool of MCP_TOOLS) {
    server.tool(tool.name, tool.description, tool.schema, async (args: any, extra: any) => {
      const { user, sessionId, explicitSession } = resolveSessionMeta(extra, boundUser);
      if (tool.readOnly) {
        const parsedArgs = z.object(tool.schema).parse(args ?? {});
        const execCtx = createExecutionContext({ user, sessionId });
        const result = await runWithExecutionContext(execCtx, () =>
          tool.handler(parsedArgs, execCtx.user)
        );
        return {
          ...result,
          _meta: {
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
      });
      return {
        ...result,
        _meta: {
          sessionId,
          workerPid: pid,
        },
      };
    });
  }

  return server;
}

export async function runStdioMcpServer() {
  let boundUser: AuthUser | undefined;
  const rawBound = process.env.IWALLET_BOUND_USER;
  if (rawBound) {
    try {
      const parsed = JSON.parse(rawBound);
      if (parsed && getAuthPrincipalKey(parsed)) {
        boundUser = parsed as AuthUser;
      }
    } catch {
      // ignore malformed env
    }
  }
  const server = createIWalletMcpServer(boundUser);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[MCP] iWallet Agentic Commerce MCP Server running on stdio');
}

const isDirectEntrypoint =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectEntrypoint) {
  await runStdioMcpServer().catch((err) => {
    console.error('[MCP] Fatal error:', err);
    process.exit(1);
  });
}
