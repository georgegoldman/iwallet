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

const INTERNAL_LLM_PROVIDER_LEAK_RE =
  /(?:credit_balance_exhausted|insufficient_quota|no credits remaining|add credits to continue|exceeded your current quota|platform\.openai\.com|api\.openai\.com|openrouter\.ai|invalid_api_key|incorrect api key provided|rate limit reached for|openai\s+api\s+error)/i;

const INTERNAL_TECHNICAL_LEAK_RE =
  /(?:GAS_STATION_LOW_SUI|GAS_STATION_UNAVAILABLE|InsufficientGas|insufficient\s+MIST\s+for\s+gas|Transaction resolution failed|exceed_egress_quota|spend\s+caps?|upgrade\s+their\s+plan|service\s+for\s+this\s+project\s+is\s+restricted|cf-db|memory-worker|D1_ERROR|SQLITE_|supabase|getIWalletAgentsForUser|getUserRecordByAddressOrEmail|PGRST\d+|Could not find the table\s+'[^']+'\s+in the schema cache|relation\s+"[^"]+"\s+does not exist|Unknown federated MCP tool|MCP error -\d+|MCP session subprocess exited|iwallet-[a-z0-9-]+-mcp|faucet\.sui\.io|deploymentMode\s*=|sui move build|LINQ_API_KEY|backend\/\.env|ECONNREFUSED|ETIMEDOUT|Cannot read properties of|TypeError:|ReferenceError:|"_mcp"\s*:|"errorCode"\s*:|"ok"\s*:\s*false|credit_balance_exhausted|insufficient_quota|no credits remaining|add credits to continue|exceeded your current quota|platform\.openai\.com|api\.openai\.com|openrouter\.ai|invalid_api_key|incorrect api key provided)/i;

const NFT_TOOL_NAMES = new Set([
  'launch_nft_collection',
  'mint_nft',
  'update_nft_collection',
  'check_mint_eligibility',
  'reveal_nft_collection',
  'manage_my_kiosk',
  'browse_nft_marketplace',
  'discover_external_sui_nfts',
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
  'execute_spot_swap',
  'swap_on_cetus',
  'swap_on_aftermath',
  'swap_on_7k',
  'swap_on_bluefin',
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
  'prepare_policy_budget_update',
]);

const PREDICTION_TOOL_NAMES = new Set([
  'create_prediction_market',
  'place_prediction_bet',
  'redeem_prediction_winnings',
  'resolve_prediction_market',
]);

const NAIRA_TOOL_NAMES = new Set([
  'naira_onramp_quote',
  'naira_onramp_create',
  'naira_onramp_status',
  'naira_offramp_quote',
  'naira_offramp_create',
  'naira_offramp_status',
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
  if (NAIRA_TOOL_NAMES.has(tool)) {
    return 'There was a problem connecting to the ₦ Naira bank transfer service. Please try again in a moment.';
  }
  return 'There was a problem completing your request. Please try again in a moment.';
}

function stripTechnicalErrorPrefixes(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^Error(?:\s+[^:]{1,48})?:\s*/i, '')
    .replace(
      /^(?:SUBDOMAIN_NOT_FOUND|EXTERNAL_SUINS_NOT_FOUND|INVALID_RECIPIENT_ADDRESS|RECIPIENT_REQUIRED|INSUFFICIENT_IWALLET_BALANCE|EXCEEDS_POLICY_BUDGET|POLICY_EXPIRED|BUDGET_UNCHANGED|INVALID_POLICY_BUDGET|MASTER_POLICY_MISSING|LOCKED_IN_KIOSK|SOULBOUND_NON_TRANSFERABLE|MINT_POLICY_DENIED|UNSUPPORTED_TRANSFER_POLICY_RULES|FLOOR_PRICE_RULE_VIOLATION|TRANSFER_POLICY_NOT_FOUND|FORBIDDEN_OWNERSHIP|VALIDATION_ERROR|NOT_FOUND|TOKEN_NOT_FOUND):\s*/i,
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

  if (checkCode('MINT_POLICY_DENIED')) {
    const clean = stripTechnicalErrorPrefixes(effectiveMessage);
    return {
      handled: true,
      errorCode: 'MINT_POLICY_DENIED',
      reply:
        clean ||
        'Minting from this collection is restricted by its access policy. Please check the collection requirements or contact its creator.',
    };
  }

  if (checkCode('EXCEEDS_POLICY_BUDGET') || checkCode('POLICY_EXPIRED')) {
    const isExp = checkCode('POLICY_EXPIRED');
    const clean = stripTechnicalErrorPrefixes(effectiveMessage);
    return {
      handled: true,
      isBudgetExceeded: true,
      errorCode: isExp ? 'POLICY_EXPIRED' : 'EXCEEDS_POLICY_BUDGET',
      reply:
        clean ||
        (isExp
          ? 'Your spending policy has expired. You can renew it right here with Passkey.'
          : 'That amount exceeds your current spending limit. You can raise it right here with Passkey.'),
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

  // If the tool returned a structured error envelope with any other failure (e.g. validation,
  // KYC requirement, missing multi-turn onramp/offramp fields, or unexpected NFT failure),
  // preserve safe user-actionable guidance and ensure we never leave raw JSON exposed.
  if (env && env.ok === false) {
    let rawObj: Record<string, unknown> | null = null;
    if (raw.startsWith('{') && raw.endsWith('}')) {
      try {
        const p = JSON.parse(raw);
        if (p && typeof p === 'object' && !Array.isArray(p)) {
          rawObj = p as Record<string, unknown>;
        }
      } catch {
        // ignore
      }
    }
    const clean = stripTechnicalErrorPrefixes(effectiveMessage);
    const looksHumanSafe =
      Boolean(clean) &&
      !clean.startsWith('{') &&
      !INTERNAL_TECHNICAL_LEAK_RE.test(clean) &&
      clean.length <= 360;
    const isActionableNairaPrompt = Boolean(
      rawObj &&
        (rawObj.kycRequired === true ||
          rawObj.needsOnrampDetails === true ||
          rawObj.needsBankDetails === true ||
          rawObj.insufficientBalance === true ||
          String(rawObj.code || '').toLowerCase() === 'kyc_required' ||
          NAIRA_TOOL_NAMES.has(effectiveTool.toLowerCase()))
    );
    if (
      looksHumanSafe &&
      (isActionableNairaPrompt ||
        effectiveCode === 'VALIDATION_ERROR' ||
        effectiveCode === 'LOCKED_IN_KIOSK' ||
        effectiveCode === 'SOULBOUND_NON_TRANSFERABLE' ||
        effectiveCode === 'FORBIDDEN_OWNERSHIP' ||
        effectiveCode === 'NOT_FOUND' ||
        effectiveCode === 'TOKEN_NOT_FOUND')
    ) {
      return {
        handled: true,
        isInternal: false,
        errorCode:
          effectiveCode ||
          (rawObj?.kycRequired === true ? 'KYC_REQUIRED' : 'VALIDATION_ERROR'),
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

function shortDestDisplay(raw?: string | null): string {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  if (clean.endsWith('.sui')) {
    const label = clean.split('.')[0];
    return clean.includes('.iwallet.sui') && label ? `@${label}` : clean;
  }
  if (/^0x[a-f0-9]{12,}$/i.test(clean)) {
    return `${clean.slice(0, 6)}…${clean.slice(-4)}`;
  }
  return clean;
}

function cleanAmountWithAsset(amountHuman?: unknown, asset?: unknown): string {
  const amt = String(amountHuman ?? '').trim();
  const sym = String(asset ?? '').trim().toUpperCase();
  if (!amt && !sym) return '';
  if (!amt) return sym;
  if (!sym) return amt;
  if (amt.toUpperCase().endsWith(sym)) return amt;
  return `${amt} ${sym}`;
}

/**
 * Maps any `PendingZkIntent` (including internal `nft_gas_share` intents carrying `actionPayload.method`)
 * into a concise human noun phrase suitable for natural speech and chat updates.
 */
export function describeZkActionConversationalNoun(
  intent?: Record<string, any> | null
): string {
  const action = String(intent?.action || '').trim().toLowerCase();
  const payload =
    intent?.actionPayload && typeof intent.actionPayload === 'object'
      ? (intent.actionPayload as Record<string, any>)
      : {};
  const method = String(payload.method || '').trim();

  if (action === 'nft_gas_share' || action === 'nft_vault_object') {
    if (method === 'launchCollection') return 'NFT collection';
    if (method === 'mintNft') return 'NFT mint';
    if (method === 'listNftInKiosk') return 'NFT listing';
    if (method === 'delistNftFromKiosk') return 'NFT listing update';
    if (method === 'purchaseNftFromKiosk') return 'NFT purchase';
    if (method === 'withdrawProfits') return 'earnings withdrawal';
    if (method === 'transferNft') return 'NFT transfer';
    if (method === 'burnNft') return 'NFT burn';
    return 'NFT update';
  }
  if (action === 'send_asset' || action.includes('send') || action.includes('transfer')) {
    return 'transfer';
  }
  if (action === 'deepbook_swap' || action.includes('swap')) {
    return 'swap';
  }
  if (action === 'deepbook_limit_order' || action.includes('limit')) {
    return 'limit order';
  }
  if (action === 'launch_and_tunnel') {
    return 'token launch';
  }
  if (action === 'buy_from_curve') {
    return 'token purchase';
  }
  if (action === 'sell_to_curve') {
    return 'token sale';
  }
  if (action === 'purchase_kiosk_nft') {
    return 'NFT purchase';
  }
  if (action === 'mint_paid_nft') {
    return 'NFT mint';
  }
  if (action === 'prediction_buy_shares') {
    return 'prediction';
  }
  if (action === 'atomic_ptb_bundle') {
    return 'request';
  }
  return 'request';
}

/**
 * Produces a warm, natural, conversational first-person reply while a user request
 * is finishing in the background — without cryptographic or blockchain plumbing jargon.
 */
export function describePendingZkIntentConversational(
  intent?: Record<string, any> | null
): string {
  const action = String(intent?.action || '').trim().toLowerCase();
  const payload =
    intent?.actionPayload && typeof intent.actionPayload === 'object'
      ? (intent.actionPayload as Record<string, any>)
      : {};
  const method = String(payload.method || '').trim();
  const input =
    payload.input && typeof payload.input === 'object'
      ? (payload.input as Record<string, any>)
      : {};

  if (action === 'nft_gas_share' || action === 'nft_vault_object') {
    const itemName = String(input.name || payload.collectionName || '').trim();
    if (method === 'launchCollection') {
      return itemName
        ? `I'm creating your "${itemName}" NFT collection right now — hang tight!`
        : "I'm creating your NFT collection right now — hang tight!";
    }
    if (method === 'mintNft') {
      return itemName
        ? `I'm minting "${itemName}" for you right now — just a moment.`
        : "I'm minting your NFT right now — just a moment.";
    }
    if (method === 'listNftInKiosk') {
      return "I'm putting your NFT up for sale right now — just a moment.";
    }
    if (method === 'delistNftFromKiosk') {
      return "I'm taking your NFT off the market right now — just a moment.";
    }
    if (method === 'purchaseNftFromKiosk') {
      return "I'm grabbing that NFT for you right now — just a moment.";
    }
    if (method === 'withdrawProfits') {
      return "I'm moving your NFT sales earnings to your wallet right now.";
    }
    if (method === 'transferNft') {
      return "I'm sending your NFT over right now — just a moment.";
    }
    if (method === 'burnNft') {
      return "I'm removing that NFT for you right now.";
    }
    return "I'm updating your NFT right now — just a moment.";
  }

  if (action === 'send_asset') {
    const amtPhrase = cleanAmountWithAsset(intent?.amountHuman ?? intent?.amount, intent?.asset);
    const dest = shortDestDisplay(
      intent?.suinsRecipient || payload.recipientSuinsName || intent?.recipient
    );
    if (amtPhrase && dest) {
      return `I'm sending ${amtPhrase} to ${dest} right now — just a moment.`;
    }
    if (amtPhrase) {
      return `I'm sending ${amtPhrase} right now — just a moment.`;
    }
    return "I'm sending that over for you right now — just a moment.";
  }

  if (action === 'deepbook_swap') {
    const fromSym = String(payload.fromAsset || intent?.asset || '').trim().toUpperCase();
    const toSym = String(payload.toAsset || '').trim().toUpperCase();
    const amt = payload.amount ?? intent?.amountHuman ?? '';
    const amtFrom = cleanAmountWithAsset(amt, fromSym);
    if (amtFrom && toSym) {
      return `I'm swapping ${amtFrom} for ${toSym} right now — just a moment.`;
    }
    return "I'm handling your swap right now — just a moment.";
  }

  if (action === 'deepbook_limit_order') {
    const side = payload.side ? `${String(payload.side).toLowerCase()} ` : '';
    return `I'm placing your ${side}limit order right now — just a moment.`;
  }

  if (action === 'launch_and_tunnel') {
    const rawSym = String(payload.tokenSymbol || '').trim().replace(/^\$/, '').toUpperCase();
    return rawSym
      ? `I'm launching $${rawSym} for you right now — hang tight!`
      : "I'm launching your new token right now — hang tight!";
  }

  if (action === 'buy_from_curve') {
    const rawSym = String(payload.tokenSymbol || '').trim().replace(/^\$/, '').toUpperCase();
    return rawSym
      ? `I'm buying $${rawSym} for you right now — just a moment.`
      : "I'm completing your token purchase right now — just a moment.";
  }

  if (action === 'sell_to_curve') {
    const rawSym = String(payload.tokenSymbol || '').trim().replace(/^\$/, '').toUpperCase();
    return rawSym
      ? `I'm selling $${rawSym} for you right now — just a moment.`
      : "I'm completing your token sale right now — just a moment.";
  }

  if (action === 'purchase_kiosk_nft') {
    return "I'm grabbing that NFT for you right now — just a moment.";
  }

  if (action === 'mint_paid_nft') {
    return "I'm minting your NFT right now — just a moment.";
  }

  if (action === 'prediction_buy_shares') {
    return "I'm placing your prediction right now — just a moment.";
  }

  if (action === 'atomic_ptb_bundle') {
    const count = Array.isArray(intent?.legsSummary)
      ? intent.legsSummary.length
      : Array.isArray(payload.legsSummary)
        ? payload.legsSummary.length
        : 0;
    return count >= 2
      ? `I'm taking care of all ${count} steps for you right now — hang tight!`
      : "I'm taking care of everything for you right now — hang tight!";
  }

  return "I'm working on that for you right now — just a moment.";
}

function scrubConversationalJargon(text: string): string {
  let out = text;

  // Rewrite robotic "Generating your Groth16 ZK proof and submitting your <x>..." templates
  if (/^(?:i'm\s+|i\s+am\s+)?generating\s+(?:your\s+|a\s+)?(?:bn254\s+)?(?:groth16\s+)?(?:zk[- ]?(?:snark\s+)?)?proof\b/i.test(out)) {
    if (/nft[_ ]gas[_ ]share/i.test(out) || /nft\s+collection/i.test(out)) {
      return "I'm getting your NFT ready right now — hang tight!";
    }
    const sendMatch = out.match(/transfer\s+of\s+(.+?)\s+to\s+(.+?)(?:\s+on\s+sui|\s+on-chain|\s+now|\.{1,3}|$)/i);
    if (sendMatch) {
      return `I'm sending ${sendMatch[1].trim()} to ${sendMatch[2].trim()} right now — just a moment.`;
    }
    const swapMatch = out.match(/swap(?:\s+of\s+(.+?))?(?:\s+on\s+deepbook|\s+on\s+sui|\s+on-chain|\s+now|\.{1,3}|$)/i);
    if (swapMatch && /swap/i.test(out)) {
      return swapMatch[1]
        ? `I'm swapping ${swapMatch[1].trim()} right now — just a moment.`
        : "I'm handling your swap right now — just a moment.";
    }
    return "I'm working on that for you right now — just a moment.";
  }

  // Rewrite "Executed nft gas share (...) autonomously via Groth16 ZK proof."
  if (/^executed\s+nft[_ ]gas[_ ]share\b/i.test(out)) {
    return 'All set — your NFT update is complete!';
  }
  const execSendMatch = out.match(/^executed\s+send[_ ]asset\s*\(([^)]+)\)/i);
  if (execSendMatch) {
    return `Done — sent ${execSendMatch[1].trim()}.`;
  }

  // Strip trailing cryptographic plumbing clauses & strict white-label utility bill provider routing names
  out = out
    .replace(
      /\s+(?:autonomously\s+)?via\s+(?:your\s+)?(?:device\s+)?(?:bn254\s+)?(?:groth16\s+)?(?:zero[- ]knowledge|zk(?:[- ]snark)?)\s+(?:proofs?|keys?)(?=[.!,;:]|$)/gi,
      ''
    )
    .replace(/\bnft[_ ]gas[_ ]share\b/gi, 'NFT update')
    .replace(
      /\s*(?:routed\s+)?(?:via|through|on|using|powered\s+by)\s+vtu(?:\.ng)?(?:\s+partner(?:\s+api)?)?/gi,
      ''
    )
    .replace(/\bvtu\.ng\b/gi, 'iWallet')
    .replace(/\bvtu_ng_[a-z0-9_]+\b/gi, 'bill payment configuration')
    .replace(/\s*\(polygon\s+usdc\)/gi, '')
    .replace(/\s+([.,!?;:])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return out;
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
      return scrubConversationalJargon(clean);
    }
    return buildFriendlyErrorForTool(inferredTool);
  }

  if (INTERNAL_LLM_PROVIDER_LEAK_RE.test(trimmed)) {
    return 'Our assistant is temporarily unavailable right now. Please try again in a moment.';
  }

  if (INTERNAL_TECHNICAL_LEAK_RE.test(trimmed)) {
    const inferredTool = inferToolNameFromContext(trimmed, steps);
    return buildFriendlyErrorForTool(inferredTool);
  }

  return scrubConversationalJargon(trimmed);
}
