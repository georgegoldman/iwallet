import '../../bootstrap-env.js';
import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');
import { z } from 'zod';
import {
  createExecutionContext,
  getAuthPrincipalKey,
  runWithExecutionContext,
  type AuthUser,
} from '../../auth/user-context.js';
import { MCP_TOOLS_BY_NAME, asError } from '../tools/index.js';
import { runWithServerConfirmedTransfer } from '../tools/transfer-coin.tool.js';

export interface WorkerExecMessage {
  type: 'EXEC_TOOL';
  requestId: string;
  sessionId?: string;
  toolName: string;
  args: Record<string, any>;
  user: AuthUser;
  serverAuthorizedExternal?: boolean;
}

export interface WorkerShutdownMessage {
  type: 'SHUTDOWN';
}

type IncomingWorkerMessage = WorkerExecMessage | WorkerShutdownMessage;

const sessionId = process.env.IWALLET_SESSION_ID || `anon-${process.pid}`;
const rawUser = process.env.IWALLET_SESSION_USER;

if (!rawUser) {
  console.error('[MCP Worker] Missing IWALLET_SESSION_USER environment variable; exiting.');
  process.exit(1);
}

let boundUser: Readonly<AuthUser>;
let boundPrincipalKey = '';
try {
  const parsed = JSON.parse(rawUser) as AuthUser;
  boundPrincipalKey = getAuthPrincipalKey(parsed);
  if (!parsed || !boundPrincipalKey) {
    throw new Error('Invalid AuthUser principal');
  }
  boundUser = Object.freeze({ ...parsed });
} catch (err) {
  console.error('[MCP Worker] Failed to parse IWALLET_SESSION_USER:', err);
  process.exit(1);
}

process.title = `iwallet-mcp-session-${sessionId.slice(0, 16)}`;

process.stdin?.on('end', () => {
  process.exit(0);
});

process.on('message', async (msg: IncomingWorkerMessage) => {
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'SHUTDOWN') {
    process.exit(0);
  }

  if (msg.type === 'EXEC_TOOL') {
    const { requestId, toolName, args, user } = msg;
    try {
      const msgPrincipalKey = getAuthPrincipalKey(user);
      if (!user || !msgPrincipalKey || msgPrincipalKey !== boundPrincipalKey) {
        throw new Error(
          `Session isolation violation in subprocess pid=${process.pid}: bound to ${boundPrincipalKey}, got ${msgPrincipalKey || 'anonymous'}`
        );
      }
      if (msg.sessionId && msg.sessionId !== sessionId) {
        throw new Error(
          `Session ID mismatch in subprocess pid=${process.pid}: bound to ${sessionId}, got ${msg.sessionId}`
        );
      }

      const tool = MCP_TOOLS_BY_NAME.get(toolName);
      if (!tool) {
        throw new Error(`Unknown MCP tool: ${toolName}`);
      }

      const parsedArgs = z.object(tool.schema).parse(args ?? {});
      const execCtx = createExecutionContext({
        user: boundUser,
        sessionId,
        requestId,
      });

      const result = await runWithExecutionContext(execCtx, () =>
        msg.serverAuthorizedExternal === true
          ? runWithServerConfirmedTransfer(() => tool.handler(parsedArgs, execCtx.user))
          : tool.handler(parsedArgs, execCtx.user)
      );

      process.send?.({
        type: 'TOOL_RESULT',
        requestId,
        ok: true,
        pid: process.pid,
        sessionId,
        result,
      });
    } catch (err) {
      const errResult = asError(`Error in tool ${toolName}`, err);
      process.send?.({
        type: 'TOOL_RESULT',
        requestId,
        ok: true,
        pid: process.pid,
        sessionId,
        result: errResult,
      });
    }
  }
});

// Notify parent MCP Server that this isolated user-session subprocess is ready
process.send?.({
  type: 'READY',
  pid: process.pid,
  sessionId,
  userAddress: boundUser.address || boundUser.agentId || boundUser.gmail,
});
