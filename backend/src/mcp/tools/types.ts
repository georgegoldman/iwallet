import { z } from 'zod';
import { type AuthUser } from '../../auth/user-context.js';
import { userLaunchedToken } from '../../db.js';

export interface McpToolResult {
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

export const REGISTERED_AGENT_IDS = [
  'wallet',
  'payroll',
  'deepbook',
  'cetus',
  'aftermath',
  'sevenk',
  'bluefin',
  'perps',
  'yield',
  'prediction',
  'identity',
  'market',
  'launchpad',
  'nft',
  'memory',
  'policy',
  'solana',
  'stellar',
  'onramp',
  'offramp',
] as const;

export type AgentId = (typeof REGISTERED_AGENT_IDS)[number];

/**
 * Layer 4 Domain-Grouped MCP Server IDs (modular servers — zero internal REST).
 */
export const MCP_SERVER_DOMAINS = [
  'spot-perps',
  'yield-lp',
  'prediction',
  'wallet-kiosk-launch',
  'solana-coingecko',
  'stellar-soroban',
] as const;

export type McpServerDomain = (typeof MCP_SERVER_DOMAINS)[number];

export interface McpToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

/**
 * Tool risk class:
 * - 'R': read-only (no state or on-chain mutation)
 * - 'S': platform state write (DB / memory / preferences)
 * - 'C': on-chain write where no funds leave the user's vault (staging, cancel, allowlist, mint, etc.)
 * - 'F': funds out / trade / spend (transfers, swaps, limit orders, perps, yield, bets, curve buys/sells, launches)
 */
export type ToolRiskClass = 'R' | 'S' | 'C' | 'F';

export interface McpToolDefinition<TSchema extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  /** Optional human-readable MCP tool title. */
  title?: string;
  /** Single specialist agent that owns this tool. */
  agent: AgentId;
  /** Layer 4 domain MCP server hosting this tool (derived from `agent` if omitted). */
  mcpServer?: McpServerDomain;
  /** Security and execution risk classification. */
  risk: ToolRiskClass;
  /** Duplicate/back-compat alias hidden from canonical LLM specialist prompts. */
  legacy?: boolean;
  /** Legacy compound router alias superseded by orchestrator compound capability expansion. */
  legacyCompound?: boolean;
  description: string;
  schema: TSchema;
  /** Pure read-only tool: executes in-process inside the verified ExecutionContext without spawning a ZK/signing subprocess. */
  readOnly?: boolean;
  /** Official MCP ToolAnnotations exposed via `registerTool`. */
  annotations?: McpToolAnnotations;
  /** Optional isolated subprocess timeout override in ms (e.g. 90_000 for Move compile + publish). */
  timeoutMs?: number;
  handler: (
    args: z.infer<z.ZodObject<TSchema>>,
    user: AuthUser
  ) => Promise<McpToolResult>;
}

export function resolveMcpServerDomain(
  tool: Pick<McpToolDefinition<any>, 'agent' | 'mcpServer'>
): McpServerDomain {
  if (tool.mcpServer) return tool.mcpServer;
  if (
    tool.agent === 'deepbook' ||
    tool.agent === 'cetus' ||
    tool.agent === 'aftermath' ||
    tool.agent === 'sevenk' ||
    tool.agent === 'bluefin' ||
    tool.agent === 'perps'
  ) {
    return 'spot-perps';
  }
  if (tool.agent === 'yield') return 'yield-lp';
  if (tool.agent === 'prediction') return 'prediction';
  if (tool.agent === 'solana') return 'solana-coingecko';
  if (tool.agent === 'stellar') return 'stellar-soroban';
  return 'wallet-kiosk-launch';
}

export function deriveToolAnnotations(
  tool: Pick<McpToolDefinition<any>, 'readOnly' | 'risk' | 'annotations'>
): McpToolAnnotations {
  if (tool.annotations) {
    return {
      readOnlyHint: tool.annotations.readOnlyHint ?? Boolean(tool.readOnly),
      destructiveHint: tool.annotations.destructiveHint ?? false,
      idempotentHint: tool.annotations.idempotentHint ?? Boolean(tool.readOnly),
      openWorldHint: tool.annotations.openWorldHint ?? (tool.risk === 'F' || tool.risk === 'C'),
    };
  }
  return {
    readOnlyHint: Boolean(tool.readOnly || tool.risk === 'R'),
    destructiveHint: false,
    idempotentHint: Boolean(tool.readOnly || tool.risk === 'R'),
    openWorldHint: tool.risk === 'F' || tool.risk === 'C',
  };
}

export function defineTool<TSchema extends z.ZodRawShape>(
  def: McpToolDefinition<TSchema>
): McpToolDefinition<any> {
  return def;
}

export const asText = (payload: unknown): McpToolResult => ({
  content: [
    {
      type: 'text',
      text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2),
    },
  ],
});

export const asError = (label: string, error: unknown): McpToolResult => ({
  content: [
    {
      type: 'text',
      text: `${label}: ${error instanceof Error ? error.message : String(error)}`,
    },
  ],
  isError: true,
});

export async function assertOwnsToken(
  user: AuthUser,
  ref: { tunnelObjectId?: string | null; coinType?: string | null }
) {
  if (!(await userLaunchedToken(user.address, ref))) {
    throw new Error(
      'Forbidden: you can only manage tunnels and graduation for tokens you launched.'
    );
  }
}
