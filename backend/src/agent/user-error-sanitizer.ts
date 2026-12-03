import type { ToolExecutionStep } from './receipts.js';

export interface ParsedStructuredMcpError {
  isEnvelope: true;
  ok: boolean | undefined;
  errorCode: string;
  error: string;
  tool: string;
  server: string;
  retryable?: boolean;
}

const INTERNAL_ERROR_CODES = new Set([
  'GAS_STATION_UNAVAILABLE',
  'INTERNAL_ERROR',
  'TEMPLATE_COMPILE_FAILED',
  'NFT_PROTOCOL_NOT_DEPLOYED',
  'PREDICTION_PROTOCOL_NOT_DEPLOYED',
  'TESTNET_VENUE_UNAVAILABLE',
]);

const INTERNAL_TECHNICAL_LEAK_RE =
  /(?:GAS_STATION_LOW_SUI|GAS_STATION_UNAVAILABLE|InsufficientGas|insufficient\s+MIST\s+for\s+gas|Transaction resolution failed|PGRST205|Could not find the table\s+'[^']+'\s+in the schema cache|relation\s+"[^"]+"\s+does not exist|MCP error -\d+|MCP session subprocess exited|iwallet-[a-z0-9-]+-mcp|faucet\.sui\.io|deploymentMode\s*=|sui move build|ECONNREFUSED|ETIMEDOUT|Cannot read properties of|TypeError:|ReferenceError:|"_mcp"\s*:|"errorCode"\s*:|"ok"\s*:\s*false)/i;

const NFT_TOOL_NAMES = new Set([
  'launch_nft_collection',
  'mint_nft',
  'update_nft_collection',
  'manage_my_kiosk',
  'browse_nft_marketplace',
  'lock_or_place_nft_in_kiosk',
  'manipulate_nft',
  'execute_nft_action',
  'list_nft_in_kiosk',
  'delist_nft_from_kiosk',
  'purchase_kiosk_nft',
  'withdraw_kiosk_profits',
  'transfer_nft',
  'burn_nft',
  'list_nft_templates',
  'preview_nft_contract',
  'browse_nft_art_styles',
]);

const TRADE_TOOL_NAMES = new Set([
  'swap_on_deepbook',
  'place_deepbook_limit_order',
  'cancel_deepbook_orders',
  'buy_from_curve',
  'sell_to_curve',
  'swap_coin',
]);

const TRANSFER_TOOL_NAMES = new Set([
  'send_asset',
  'transfer_coin',
  'prepare_passkey_direct_send',
]);

const PREDICTION_TOOL_NAMES = new Set([
  'create_prediction_market',
  'place_prediction_bet',
  'redeem_prediction_winnings',
  'resolve_prediction_market',
]);

/**
 * Safely parses a structured MCP JSON error envelope (whether standalone JSON or prefixed
 * with `Error: {...}`), returning `null` for plain prose strings.
 */
export function parseStructuredMcpError(raw?: string | null): ParsedStructuredMcpError | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;

  let jsonCandidate = '';
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    jsonCandidate = trimmed;
  } else {
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace && firstBrace <= 48) {
      jsonCandidate = trimmed.slice(firstBrace, lastBrace + 1);
    }
  }
  if (!jsonCandidate) return null;

  try {
    const parsed = JSON.parse(jsonCandidate);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const hasErrorShape =
      parsed.ok === false ||
      typeof parsed.errorCode === 'string' ||
      (parsed._mcp && typeof parsed._mcp === 'object' && typeof parsed.error === 'string');
    if (!hasErrorShape) return null;

    return {
      isEnvelope: true,
      ok: typeof parsed.ok === 'boolean' ? parsed.ok : undefined,
      errorCode: typeof parsed.errorCode === 'string' ? parsed.errorCode.trim() : '',
      error:
        typeof parsed.error === 'string'
          ? parsed.error.trim()
          : typeof parsed.message === 'string'
            ? parsed.message.trim()
            : '',
      tool:
        parsed._mcp && typeof parsed._mcp.tool === 'string' ? parsed._mcp.tool.trim() : '',
      server:
        parsed._mcp && typeof parsed._mcp.server === 'string' ? parsed._mcp.server.trim() : '',
      retryable: typeof parsed.retryable === 'boolean' ? parsed.retryable : undefined,
    };
  } catch {
    return null;
  }
}

export function isInternalOrInfraError(errorCode?: string | null, message?: string | null): boolean {
  const code = String(errorCode || '').trim().toUpperCase();
  if (code && INTERNAL_ERROR_CODES.has(code)) {
    return true;
  }
  const msg = String(message || '').trim();
  if (!msg) return false;
  return INTERNAL_TECHNICAL_LEAK_RE.test(msg);
}

/**
 * Returns a calm, natural, action-specific error message suitable for end users in chat & voice.
 * Never exposes internal error codes, MCP server/tool names, Sui gas mechanics, or raw JSON.
 */
export function buildFriendlyErrorForTool(toolName?: string | null): string {
  const tool = String(toolName || '').trim().toLowerCase();
  if (tool === 'launch_nft_collection') {
    return 'There was a problem trying to create your NFT collection. Please try again in a moment.';
  }
  if (tool === 'mint_nft') {
    return 'There was a problem trying to mint your NFT. Please try again in a moment.';
  }
  if (NFT_TOOL_NAMES.has(tool)) {
    return 'There was a problem completing that NFT action. Please try again in a moment.';
  }
  if (tool === 'launch_and_tunnel') {
    return 'There was a problem launching your token. Please try again in a moment.';
  }
  if (TRADE_TOOL_NAMES.has(tool)) {
    return 'There was a problem executing your trade. Please try again in a moment.';
  }
  if (TRANSFER_TOOL_NAMES.has(tool)) {
    return 'There was a problem preparing your transfer. Please try again in a moment.';
  }
  if (PREDICTION_TOOL_NAMES.has(tool)) {
    return 'There was a problem completing your prediction market request. Please try again in a moment.';
  }
  return 'There was a problem completing your request. Please try again in a moment.';
}

function stripTechnicalErrorPrefixes(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^Error(?:\s+[^:]{1,48})?:\s*/i, '')
    .replace(
      /^(?:SUBDOMAIN_NOT_FOUND|EXTERNAL_SUINS_NOT_FOUND|INVALID_RECIPIENT_ADDRESS|RECIPIENT_REQUIRED|INSUFFICIENT_IWALLET_BALANCE|EXCEEDS_POLICY_BUDGET|LOCKED_IN_KIOSK|SOULBOUND_NON_TRANSFERABLE|FORBIDDEN_OWNERSHIP|VALIDATION_ERROR|NOT_FOUND|TOKEN_NOT_FOUND):\s*/i,
      ''
    )
    .trim();
}

export interface UnwrappedToolErrorResult {
  handled: boolean;
  reply?: string;
  isInternal?: boolean;
  errorCode?: string;
  blockedUnregisteredSubdomain?: boolean;
  isBudgetExceeded?: boolean;
  rawDiagnostic?: string;
}

/**
 * Detects a structured JSON tool result that succeeded (e.g. federated MCP responses carrying
 * `"ok": true` or `"status": "REQUIRES_CLIENT_ZK_PROOF"` alongside `"_mcp": { "server": "iwallet-...-mcp" }`)
 * so `_mcp` / server metadata inside successful tool observations is NEVER misclassified as a leaked error.
 */
export function isSuccessfulToolJsonResult(raw?: string | null): boolean {
  const trimmed = String(raw || '').trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return false;
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    if (parsed.ok === false || parsed.isError === true) return false;
    if (typeof parsed.errorCode === 'string' && parsed.errorCode.trim()) return false;
    if (typeof parsed.error === 'string' && parsed.error.trim()) return false;
    if (String(parsed.status || '').toLowerCase() === 'error') return false;
    return (
      parsed.ok === true ||
      Boolean(parsed._mcp && typeof parsed._mcp === 'object') ||
      typeof parsed.status === 'string' ||
      typeof parsed.kind === 'string'
    );
  } catch {
    return false;
  }
}

/**
 * Safely inspects a tool step's raw `result` (plain text OR structured MCP JSON envelope)
 * and produces a clean user-facing reply when a deterministic error override applies.
 */
export function unwrapUserActionableToolError(
  step: Pick<ToolExecutionStep, 'tool' | 'result'>
): UnwrappedToolErrorResult {
  const raw = String(step.result || '').trim();
  if (!raw) return { handled: false };

  // Never misclassify a successful JSON tool payload (including federated `_mcp` metadata) as an error!
  if (isSuccessfulToolJsonResult(raw)) {
    return { handled: false };
  }

  const env = parseStructuredMcpError(raw);
  const effectiveTool = env?.tool || step.tool;
  const effectiveCode = (env?.errorCode || '').toUpperCase();
  const effectiveMessage = env ? env.error : raw;

  if (
    effectiveMessage.includes('Unsupported state or unable to authenticate data') ||
    effectiveMessage.includes('does not have a unique iWallet')
  ) {
    return {
      handled: true,
      isInternal: false,
      reply:
        'I don\'t have an authorized iWallet ZK vault for your account yet. Please say "Create my iWallet" to provision your Agent iWallet.',
    };
  }

  if (
    /^MCP error -\d+:/i.test(effectiveMessage) ||
    /MCP session subprocess exited prematurely/i.test(effectiveMessage)
  ) {
    return {
      handled: true,
      isInternal: true,
      errorCode: 'INTERNAL_ERROR',
      reply:
        'I hit an internal tool session error while checking your iWallet. Please refresh the page or ensure your Passkey onboarding is active and try again.',
      rawDiagnostic: raw,
    };
  }

  // Always intercept internal / gas / RPC / schema / subprocess errors FIRST (even if an older
  // envelope misclassified InsufficientGas under INSUFFICIENT_IWALLET_BALANCE).
  if (isInternalOrInfraError(effectiveCode, effectiveMessage)) {
    return {
      handled: true,
      isInternal: true,
      errorCode: effectiveCode || 'INTERNAL_ERROR',
      reply: buildFriendlyErrorForTool(effectiveTool),
      rawDiagnostic: raw,
    };
  }

  const checkCode = (code: string) =>
    effectiveCode === code || effectiveMessage.includes(code);

  if (
    checkCode('SUBDOMAIN_NOT_FOUND') ||
    effectiveMessage.includes('is not registered on-chain on iWallet yet')
  ) {
    const clean = stripTechnicalErrorPrefixes(effectiveMessage);
    return {
      handled: true,
      blockedUnregisteredSubdomain: true,
      errorCode: 'SUBDOMAIN_NOT_FOUND',
      reply: clean || 'That username is not registered on iWallet yet.',
    };
  }

  if (checkCode('EXTERNAL_SUINS_NOT_FOUND')) {
    const clean = stripTechnicalErrorPrefixes(effectiveMessage);
    return {
      handled: true,
      blockedUnregisteredSubdomain: true,
      errorCode: 'EXTERNAL_SUINS_NOT_FOUND',
      reply: clean || 'That SuiNS name could not be found on-chain.',
    };
  }

  if (checkCode('INVALID_RECIPIENT_ADDRESS')) {
    const clean = stripTechnicalErrorPrefixes(effectiveMessage);
    return {
      handled: true,
      blockedUnregisteredSubdomain: true,
      errorCode: 'INVALID_RECIPIENT_ADDRESS',
      reply: clean || 'That recipient address is not valid on Sui.',
    };
  }

  if (checkCode('RECIPIENT_REQUIRED')) {
    const clean = stripTechnicalErrorPrefixes(effectiveMessage);
    return {
      handled: true,
      errorCode: 'RECIPIENT_REQUIRED',
      reply: clean || 'Please tell me who you want to send that to.',
    };
  }

  if (checkCode('EXCEEDS_POLICY_BUDGET')) {
    const clean = stripTechnicalErrorPrefixes(effectiveMessage);
    return {
      handled: true,
      isBudgetExceeded: true,
      errorCode: 'EXCEEDS_POLICY_BUDGET',
      reply: clean || 'That amount exceeds your current spending limit.',
    };
  }

  if (checkCode('INSUFFICIENT_IWALLET_BALANCE')) {
    const clean = stripTechnicalErrorPrefixes(effectiveMessage);
    return {
      handled: true,
      errorCode: 'INSUFFICIENT_IWALLET_BALANCE',
      reply: clean || 'Your iWallet does not have enough balance for that action.',
    };
  }

  // If the tool returned a structured error envelope with any other failure (e.g. validation or
  // unexpected NFT failure), ensure we never leave raw JSON exposed.
  if (env && env.ok === false) {
    const clean = stripTechnicalErrorPrefixes(effectiveMessage);
    const looksHumanSafe =
      Boolean(clean) &&
      !clean.startsWith('{') &&
      !INTERNAL_TECHNICAL_LEAK_RE.test(clean) &&
      clean.length <= 240;
    if (
      looksHumanSafe &&
      (effectiveCode === 'VALIDATION_ERROR' ||
        effectiveCode === 'LOCKED_IN_KIOSK' ||
        effectiveCode === 'SOULBOUND_NON_TRANSFERABLE' ||
        effectiveCode === 'FORBIDDEN_OWNERSHIP' ||
        effectiveCode === 'NOT_FOUND' ||
        effectiveCode === 'TOKEN_NOT_FOUND')
    ) {
      return {
        handled: true,
        isInternal: false,
        errorCode: effectiveCode,
        reply: clean,
      };
    }
    return {
      handled: true,
      isInternal: true,
      errorCode: effectiveCode || 'INTERNAL_ERROR',
      reply: buildFriendlyErrorForTool(effectiveTool),
      rawDiagnostic: raw,
    };
  }

  return { handled: false };
}

function inferToolNameFromContext(
  reply: string,
  steps?: ReadonlyArray<Pick<ToolExecutionStep, 'tool' | 'result'>>
): string {
  if (Array.isArray(steps) && steps.length > 0) {
    for (let i = steps.length - 1; i >= 0; i--) {
      const s = steps[i]!;
      if (isSuccessfulToolJsonResult(s.result)) continue;
      const parsed = parseStructuredMcpError(s.result);
      if (parsed?.ok === false || (s.result && INTERNAL_TECHNICAL_LEAK_RE.test(s.result))) {
        return parsed?.tool || s.tool;
      }
    }
    const lastTool = steps[steps.length - 1]?.tool;
    if (lastTool) return lastTool;
  }
  const lower = reply.toLowerCase();
  if (lower.includes('launch_nft_collection') || lower.includes('nft collection')) {
    return 'launch_nft_collection';
  }
  if (lower.includes('mint_nft') || lower.includes('minting')) {
    return 'mint_nft';
  }
  if (lower.includes('nft') || lower.includes('kiosk')) {
    return 'manipulate_nft';
  }
  if (lower.includes('launch_and_tunnel')) {
    return 'launch_and_tunnel';
  }
  return '';
}

/**
 * Final defense-in-depth sanitizer applied right before any assistant reply is returned to
 * HTTP `/api/chat`, Gemini Live `turn_artifacts` / `spokenReply`, or error handlers.
 * Guarantees raw MCP JSON envelopes and Sui/DB/RPC internals NEVER reach end users.
 */
export function sanitizeUserFacingReply(
  reply?: string | null,
  steps?: ReadonlyArray<Pick<ToolExecutionStep, 'tool' | 'result'>>
): string {
  const trimmed = String(reply || '').trim();
  if (!trimmed) return '';

  const env = parseStructuredMcpError(trimmed);
  if (env) {
    const inferredTool = env.tool || inferToolNameFromContext(trimmed, steps);
    if (isInternalOrInfraError(env.errorCode, env.error)) {
      return buildFriendlyErrorForTool(inferredTool);
    }
    const clean = stripTechnicalErrorPrefixes(env.error);
    if (clean && !clean.startsWith('{') && !INTERNAL_TECHNICAL_LEAK_RE.test(clean)) {
      return clean;
    }
    return buildFriendlyErrorForTool(inferredTool);
  }

  if (INTERNAL_TECHNICAL_LEAK_RE.test(trimmed)) {
    const inferredTool = inferToolNameFromContext(trimmed, steps);
    return buildFriendlyErrorForTool(inferredTool);
  }

  return trimmed;
}
