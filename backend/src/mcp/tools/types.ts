import { z } from 'zod';
import { type AuthUser } from '../../auth/user-context.js';
import { userLaunchedToken } from '../../db.js';

export interface McpToolResult {
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

export interface McpToolDefinition<TSchema extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  description: string;
  schema: TSchema;
  /** Pure read-only tool: executes in-process inside the verified ExecutionContext without spawning a ZK/signing subprocess. */
  readOnly?: boolean;
  handler: (
    args: z.infer<z.ZodObject<TSchema>>,
    user: AuthUser
  ) => Promise<McpToolResult>;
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
