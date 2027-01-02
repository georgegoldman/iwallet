import crypto from 'node:crypto';
import {
  getMcpIdempotencyResult,
  saveMcpIdempotencyResult,
} from '../../db.js';
import { getAuthPrincipalKey, type AuthUser } from '../../auth/user-context.js';
import type { McpServerDomain, McpToolResult } from './types.js';

export type McpErrorCode =
  | 'GAS_STATION_UNAVAILABLE'
  | 'TEMPLATE_COMPILE_FAILED'
  | 'INVALID_MOVE_IDENTIFIER'
  | 'SOULBOUND_NON_TRANSFERABLE'
  | 'MINT_POLICY_DENIED'
  | 'NFT_PROTOCOL_NOT_DEPLOYED'
  | 'PREDICTION_PROTOCOL_NOT_DEPLOYED'
  | 'TESTNET_VENUE_UNAVAILABLE'
  | 'LOCKED_IN_KIOSK'
  | 'INSUFFICIENT_IWALLET_BALANCE'
  | 'EXCEEDS_POLICY_BUDGET'
  | 'LEVERAGE_CAP_EXCEEDED'
  | 'MARGIN_HEALTH_VIOLATION'
  | 'FORBIDDEN_OWNERSHIP'
  | 'TOKEN_NOT_FOUND'
  | 'NOT_FOUND'
  | 'VALIDATION_ERROR'
  | 'INTERNAL_ERROR';

export function classifyMcpError(error: unknown): {
  code: McpErrorCode;
  message: string;
  retryable: boolean;
} {
  const message = error instanceof Error ? error.message : String(error ?? 'Unknown error');
  if (/TEMPLATE_COMPILE_FAILED/i.test(message)) {
    return { code: 'TEMPLATE_COMPILE_FAILED', message, retryable: false };
  }
  if (/INVALID_MOVE_IDENTIFIER/i.test(message)) {
    return { code: 'INVALID_MOVE_IDENTIFIER', message, retryable: false };
  }
  if (/SOULBOUND_NON_TRANSFERABLE/i.test(message)) {
    return { code: 'SOULBOUND_NON_TRANSFERABLE', message, retryable: false };
  }
  if (/MINT_POLICY_DENIED/i.test(message)) {
    return { code: 'MINT_POLICY_DENIED', message, retryable: false };
  }
  if (/NFT_PROTOCOL_NOT_DEPLOYED/i.test(message)) {
    return { code: 'NFT_PROTOCOL_NOT_DEPLOYED', message, retryable: false };
  }
  if (/PREDICTION_PROTOCOL_NOT_DEPLOYED/i.test(message)) {
    return { code: 'PREDICTION_PROTOCOL_NOT_DEPLOYED', message, retryable: false };
  }
  if (/TESTNET_VENUE_UNAVAILABLE/i.test(message)) {
    return { code: 'TESTNET_VENUE_UNAVAILABLE', message, retryable: false };
  }
  if (/LEVERAGE_CAP_EXCEEDED/i.test(message)) {
    return { code: 'LEVERAGE_CAP_EXCEEDED', message, retryable: false };
  }
  if (/MARGIN_HEALTH_VIOLATION/i.test(message)) {
    return { code: 'MARGIN_HEALTH_VIOLATION', message, retryable: false };
  }
  if (
    /GAS_STATION_LOW_SUI|InsufficientGas|insufficient\s+MIST\s+for\s+gas|Transaction resolution failed:\s*InsufficientGas/i.test(
      message
    )
  ) {
    return { code: 'GAS_STATION_UNAVAILABLE', message, retryable: false };
  }
  if (
    /INSUFFICIENT_IWALLET_BALANCE|INSUFFICIENT_SUI_BALANCE|INSUFFICIENT_STELLAR_BALANCE|insufficient|currently\s+has\s+0\b|has\s+0\s+[A-Z]{2,10}\b|does\s+not\s+hold\s+enough|not\s+enough\s+to\s+pull|holds\s+[\d.]+\s+[A-Z]{2,10},\s+which\s+is\s+(?:below|less\s+than)|needs\s+~?[\d.]+\s+[A-Z]{2,10}\s*\(have\s+[\d.]+/i.test(
      message
    )
  ) {
    return { code: 'INSUFFICIENT_IWALLET_BALANCE', message, retryable: false };
  }
  if (/EXCEEDS_POLICY_BUDGET|spending cap/i.test(message)) {
    return { code: 'EXCEEDS_POLICY_BUDGET', message, retryable: false };
  }
  if (/locked in kiosk|cannot be taken out|cannot be transferred|cannot be burned/i.test(message)) {
    return { code: 'LOCKED_IN_KIOSK', message, retryable: false };
  }
  if (/Forbidden:|do not own/i.test(message)) {
    return { code: 'FORBIDDEN_OWNERSHIP', message, retryable: false };
  }
  if (/TOKEN_NOT_FOUND/i.test(message)) {
    return { code: 'TOKEN_NOT_FOUND', message, retryable: false };
  }
  if (/was not found|not[\s_]+found/i.test(message)) {
    return { code: 'NOT_FOUND', message, retryable: false };
  }
  // User-actionable cross-chain / swap / vault rules (minimum bridge amount, Stellar activation
  // reserve, missing trustline, unbound vault, no route) must surface clearly as VALIDATION_ERROR
  // instead of being masked as generic INTERNAL_ERROR.
  if (
    /required|must be|invalid|zod|too\s+low|at\s+least|minimum\s+(?:bridge|swap|amount|transfer)|below\s+(?:the\s+)?(?:minimum|[\d.]+\s+[A-Z]{2,10})|activation\s+reserve|trustline|not\s+activated|no\s+(?:quote|route|liquidity)|could\s+not\s+(?:auto-)?bridge|could\s+not\s+quote|not\s+bound|slippage/i.test(
      message
    ) &&
    !/ECONNREFUSED|ETIMEDOUT|D1_ERROR|SQLITE_|TypeError:|ReferenceError:|MCP error/i.test(message)
  ) {
    return { code: 'VALIDATION_ERROR', message, retryable: false };
  }
  return {
    code: 'INTERNAL_ERROR',
    message,
    retryable: /timeout|network|ECONN|503|429|ObjectVersionUnavailable/i.test(message),
  };
}

/**
 * Wraps a tool result in a production-grade structured MCP envelope while keeping
 * top-level fields (`status`, `digest`, `suiscanUrl`, `requiresClientProof`, etc.)
 * backwards-compatible with existing Agent receipts & ZK proof detectors.
 */
export function asStructuredOk(
  meta: {
    server: McpServerDomain;
    tool: string;
    startedAtMs?: number;
    requestId?: string;
    idempotentReplay?: boolean;
  },
  payload: Record<string, any>
): McpToolResult {
  const durationMs =
    typeof meta.startedAtMs === 'number' ? Math.max(0, Date.now() - meta.startedAtMs) : 0;
  const wrapped = {
    ok: true,
    ...payload,
    _mcp: {
      server: `iwallet-${meta.server}-mcp`,
      tool: meta.tool,
      requestId: meta.requestId || crypto.randomUUID().slice(0, 12),
      durationMs,
      ...(meta.idempotentReplay ? { idempotentReplay: true } : {}),
    },
  };
  return {
    content: [{ type: 'text', text: JSON.stringify(wrapped, null, 2) }],
  };
}

export function asStructuredError(
  meta: { server: McpServerDomain; tool: string; startedAtMs?: number },
  label: string,
  error: unknown
): McpToolResult {
  const classified = classifyMcpError(error);
  const durationMs =
    typeof meta.startedAtMs === 'number' ? Math.max(0, Date.now() - meta.startedAtMs) : 0;
  const body = {
    ok: false,
    errorCode: classified.code,
    retryable: classified.retryable,
    error: `${label}: ${classified.message}`,
    _mcp: {
      server: `iwallet-${meta.server}-mcp`,
      tool: meta.tool,
      durationMs,
    },
  };
  return {
    content: [{ type: 'text', text: JSON.stringify(body, null, 2) }],
    isError: true,
  };
}

// ── In-memory LRU + Supabase idempotency deduplication cache ──
const MEMORY_IDEMPOTENCY_TTL_MS = 10 * 60_000;
const memoryIdempotencyCache = new Map<
  string,
  { storedAt: number; payload: Record<string, any> }
>();

export async function withMcpIdempotency<T extends Record<string, any>>(params: {
  user: AuthUser;
  toolName: string;
  idempotencyKey?: string | null;
  execute: () => Promise<T>;
}): Promise<{ payload: T; replayed: boolean }> {
  const rawKey = String(params.idempotencyKey || '').trim();
  if (!rawKey) {
    return { payload: await params.execute(), replayed: false };
  }

  const principal = getAuthPrincipalKey(params.user) || 'anon';
  const scopedKey = `${principal}:${params.toolName}:${rawKey}`.slice(0, 180);

  // 1. Check in-memory TTL cache
  const memHit = memoryIdempotencyCache.get(scopedKey);
  if (memHit && Date.now() - memHit.storedAt < MEMORY_IDEMPOTENCY_TTL_MS) {
    return { payload: memHit.payload as T, replayed: true };
  }

  // 2. Check durable Supabase table (skipped in unit tests)
  if (!process.env.NODE_TEST_CONTEXT && process.env.IWALLET_DISABLE_TEST_DB_WRITES !== '1') {
    const dbHit = await getMcpIdempotencyResult(scopedKey);
    if (dbHit) {
      memoryIdempotencyCache.set(scopedKey, { storedAt: Date.now(), payload: dbHit });
      return { payload: dbHit as T, replayed: true };
    }
  }

  // 3. Execute once and cache
  const fresh = await params.execute();
  // Never cache transient client-ZK-proof pauses as final settlement
  const freshStatus = (fresh as any)?.status;
  if (
    freshStatus !== 'REQUIRES_CLIENT_ZK_PROOF' &&
    freshStatus !== 'REQUIRES_CLIENT_ZK_PROOF_BUNDLE'
  ) {
    memoryIdempotencyCache.set(scopedKey, { storedAt: Date.now(), payload: fresh });
    if (memoryIdempotencyCache.size > 500) {
      const oldestKey = memoryIdempotencyCache.keys().next().value;
      if (oldestKey) memoryIdempotencyCache.delete(oldestKey);
    }
    if (!process.env.NODE_TEST_CONTEXT && process.env.IWALLET_DISABLE_TEST_DB_WRITES !== '1') {
      await saveMcpIdempotencyResult({
        idempotencyKey: scopedKey,
        principalKey: principal,
        toolName: params.toolName,
        result: fresh,
      });
    }
  }
  return { payload: fresh, replayed: false };
}
