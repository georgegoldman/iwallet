import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');
import { z } from 'zod';
import { runAsUser, type AuthUser } from '../../auth/user-context.js';
import { MCP_TOOLS_BY_NAME, asError } from '../tools/index.js';

export interface WorkerExecMessage {
  type: 'EXEC_TOOL';
  requestId: string;
  toolName: string;
  args: Record<string, any>;
  user: AuthUser;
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

let boundUser: AuthUser;
try {
  boundUser = JSON.parse(rawUser) as AuthUser;
  if (!boundUser || typeof boundUser.address !== 'string' || !boundUser.address.startsWith('0x')) {
    throw new Error('Invalid AuthUser address');
  }
} catch (err) {
  console.error('[MCP Worker] Failed to parse IWALLET_SESSION_USER:', err);
  process.exit(1);
}

process.title = `iwallet-mcp-session-${sessionId.slice(0, 16)}`;

process.on('message', async (msg: IncomingWorkerMessage) => {
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'SHUTDOWN') {
    process.exit(0);
  }

  if (msg.type === 'EXEC_TOOL') {
    const { requestId, toolName, args, user } = msg;
    try {
      if (
        !user ||
        user.address.trim().toLowerCase() !== boundUser.address.trim().toLowerCase()
      ) {
        throw new Error(
          `Session isolation violation in subprocess pid=${process.pid}: bound to ${boundUser.address}, got ${user?.address}`
        );
      }

      const tool = MCP_TOOLS_BY_NAME.get(toolName);
      if (!tool) {
        throw new Error(`Unknown MCP tool: ${toolName}`);
      }

      const parsedArgs = z.object(tool.schema).parse(args ?? {});
      const result = await runAsUser(boundUser, () => tool.handler(parsedArgs, boundUser));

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
  userAddress: boundUser.address,
});
