import { AsyncLocalStorage } from 'node:async_hooks';
import { z } from 'zod';
import {
  isExplicitExternalSuiDomain,
  resolvePlatformRecipient,
  resolveTransferRecipient,
  shortSuiAddress,
  type PlatformRecipientResolution,
  type SuiNSResolveResultLike,
} from '../../suins_match.js';
import { getAuthPrincipalKey, type AuthUser } from '../../auth/user-context.js';
import {
  sendAgentAsset,
  stageIWalletReceivedCoins,
  allowlistIWalletRecipient,
  findIWalletAgentStrict,
} from '../../index.js';
import { resolveAssetNotionalUsd } from '../../fees/platform-fee.js';
import {
  computeSmartSuggestedPolicyCap,
  getIWalletPolicyBudgetOverview,
  prepareIWalletOwnerDirectSend,
  prepareIWalletPolicyBudgetUpdate,
  prepareIWalletTrustedRecipientUpdate,
} from '../../account/account-lifecycle.js';
import {
  getIWalletVaultPortfolio,
  getLiveVaultBalancesFast,
  listTrustedRecipientsOnChain,
  resolveIWalletCoinType,
} from '../../iwallet_zk.js';
import { prepareOrExecuteAtomicPtbBundle } from '../../orchestrator/ptb-assembler.js';
import {
  buildAtomicTopUpPtbLegs,
  decimalToBaseUnitsBigInt,
  extractVaultHoldingsFromLiveBalance,
  planSuiVaultShortfallTopUp,
} from '../../router/sui-ptb-auto-topup.service.js';
import { getLatestPolicyFromDb } from '../../db.js';
import { resolveAgentMemoryScope } from '../../memory/memory.scope.js';
import { listAgentFactsFromDb } from '../../memory/memory.store.js';
import { extractTargetFromFactValue } from '../../agent/entity-extract.js';
import {
  SUI_USDC_MAINNET_TYPE,
  getStellarEnvironmentConfig,
  getStellarNetwork,
  getSuiNetwork,
  isValidStellarAccountId,
  isValidStellarContractId,
} from '../../utils/constants.js';
import {
  lookupCrossChainBindingForUser,
  resolveCrossChainRecipient,
} from '../../cross-chain/cross-chain-directory.js';
import {
  STELLAR_STROOPS_PER_XLM,
  StellarVaultService,
  resolveBoundStellarDeviceOwnerForUser,
  resolveBoundStellarOwnerForUser,
} from '../../stellar/stellar-vault.service.js';
import { CoinGeckoAnalystService } from '../../coingecko/coingecko-analyst.service.js';
import { nearIntentsServiceSingleton } from '../../near-intents/near-intents.service.js';
import { spotProtocolRouterSingleton } from '../../router/spot-router.service.js';
import { executeStellarPrepareZkTransfer } from './stellar.tool.js';
import { defineTool, asText, asError, type McpToolDefinition } from './types.js';

let cachedTransferStellarSvc: StellarVaultService | null = null;
function getTransferStellarSvc(): StellarVaultService {
  if (!cachedTransferStellarSvc) {
    cachedTransferStellarSvc = new StellarVaultService(new CoinGeckoAnalystService());
  }
  return cachedTransferStellarSvc;
}

export const transferCoinSchema = {
  recipientAddress: z
    .string()
    .optional()
    .describe(
      'Recipient `@username` (e.g. "@david"), bare platform username (e.g. "david"), `.iwallet.sui` domain, explicit external `.sui` SuiNS domain (e.g. "alice.sui"), external or on-platform `0x...` Sui address, or saved contact alias (e.g. "my brother", "my slush wallet")'
    ),
  asset: z
    .string()
    .default('SUI')
    .describe(
      'Asset to send: "SUI", "USDC", "DBUSDC", "DEEP", a launched token symbol (e.g. "GOLDMAN", "PEPE"), or a full Move coinType string'
    ),
  amount: z
    .union([z.number(), z.string()])
    .optional()
    .describe(
      'Human-readable amount to send (e.g. 0.05 for SUI, 1 for USDC, 1000 for tokens, or "ALL" to send the entire balance)'
    ),
  amountRaw: z
    .string()
    .optional()
    .describe('Optional exact raw base units (MIST for SUI, 10^6 for USDC) to send'),
  confirmed: z
    .boolean()
    .default(false)
    .describe(
      'Set true after the user confirms a fuzzy platform username suggestion. Exact on-platform (`@username`, `.iwallet.sui`), saved contact alias, and explicit off-platform (`0x...`, `.sui`) transfers execute autonomously within iWallet spending limits without extra confirmation.'
    ),
  agentName: z
    .string()
    .optional()
    .describe('Optional iWallet agent name (defaults to the connected user unique IIdentityV2 iWallet)'),
  policyObjectId: z.string().optional().describe('Optional AgentPolicy Seal Object ID'),
  enforcePolicy: z
    .boolean()
    .default(true)
    .describe(
      'Whether to enforce the iWallet IIdentityV2 active_policy allowlist & max_per_tx_mist (default true)'
    ),
  fundingAsset: z
    .string()
    .optional()
    .describe(
      'Optional held Sui vault token (e.g. "LOFI" or "USDC") to swap atomically into `asset` inside ONE Sui PTB if the vault is short on `asset`.'
    ),
};

export const passkeyDirectSendSchema = {
  recipientAddress: z
    .string()
    .describe(
      'Destination `@username`, `.iwallet.sui`, explicit external `.sui` domain, external/on-platform `0x...` Sui address, or saved contact alias'
    ),
  asset: z
    .string()
    .default('SUI')
    .describe('Asset to send: "SUI", "USDC", "DBUSDC", "DEEP", launched token symbol, or Move coinType'),
  amount: z
    .union([z.number(), z.string()])
    .optional()
    .describe('Human-readable amount (e.g. 5 for 5 SUI, or "ALL" / "MAX")'),
  amountRaw: z.string().optional().describe('Optional exact raw base units'),
  sendAll: z.boolean().optional().describe('Set true to send 100% of the held balance of this asset'),
};

export const policyBudgetUpdateSchema = {
  action: z
    .enum(['update', 'status'])
    .optional()
    .default('update')
    .describe(
      '"update" (default) prepares a Gas-Station-sponsored Passkey Vault Spending Cap card on screen; "status" inspects current on-chain USDC vault cap and token caps.'
    ),
  asset: z
    .string()
    .optional()
    .default('USDC')
    .describe(
      'Asset whose spending cap to set/inspect. Default is "USDC" (Vault-Wide Spending Cap covering ALL tokens held in the vault — BTC, SUI, LOFI, DEEP, WAL, etc. — by live per-transaction USD value). Pass another ticker ONLY if the user explicitly asks for a single-token cap.'
    ),
  budgetCapAmount: z
    .union([z.number(), z.string()])
    .optional()
    .describe(
      'Desired new human-readable spending budget cap (e.g. 1000 for 1,000 USDC vault-wide cap covering all tokens). If omitted, automatically suggests a clean cap and lets the user adjust it directly on the Passkey card.'
    ),
  requestedAmount: z
    .union([z.number(), z.string()])
    .optional()
    .describe(
      'Optional blocked transaction USD value or amount so the prepared cap automatically covers it.'
    ),
  expirationDays: z
    .number()
    .int()
    .min(1)
    .max(365)
    .optional()
    .describe('Optional policy validity window in days (1-365, default 30).'),
};

export interface PolicyBudgetToolDeps {
  preparePolicyBudgetFn?: typeof prepareIWalletPolicyBudgetUpdate;
  getPolicyOverviewFn?: typeof getIWalletPolicyBudgetOverview;
}

export interface PendingPolicyBudgetPayload {
  mode: 'prepared' | 'offer';
  identityId?: string;
  passkeyAddress?: string;
  coinType?: string;
  symbol: string;
  decimals?: number;
  isSui?: boolean;
  isVaultWideUsdc?: boolean;
  syncedTokenSymbols?: string[];
  blockedAssetSymbol?: string | null;
  blockedAssetAmount?: number | null;
  budgetCapRaw?: string;
  budgetCapHuman: number;
  budgetCapMist?: string;
  budgetCapSui?: number;
  previousBudgetCapRaw?: string;
  previousAmountSpentRaw?: string;
  previousBudgetCapHuman?: number;
  previousAmountSpentHuman?: number;
  hasDedicatedPolicy?: boolean;
  vaultBalanceHuman?: number | null;
  requestedAmountHuman?: number | null;
  allowDecrease?: boolean;
  expirationMs?: number;
  policyTicket?: string;
  txBytesBase64?: string;
  resumeRequest?: string | null;
}

/**
 * Extracts `{ symbol, requestedAmount, usdValue, isExpired }` from an `EXCEEDS_POLICY_BUDGET` or
 * `POLICY_EXPIRED` error text and/or tool arguments so chat/voice can auto-open an inline
 * Passkey Vault USDC Spending Cap adjustment card.
 */
export function parseExceededPolicyBudgetDetails(
  rawText?: string | null,
  fallbackArgs?: Record<string, any> | null
): {
  symbol: string;
  requestedAmount: number | null;
  usdValue: number | null;
  isExpired: boolean;
  needsOnChainSync: boolean;
  existingUsdcCap: number | null;
} {
  const text = String(rawText || '');
  const isExpired = /POLICY_EXPIRED|spending policy has expired|spending cap has expired/i.test(text);
  const needsOnChainSync = /1-tap\s+Passkey\s+refresh|activate\s+all-token\s+coverage\s+on-chain/i.test(text);

  let symbol = '';
  let requestedAmount: number | null = null;
  let usdValue: number | null = null;
  let existingUsdcCap: number | null = null;

  const existingCapMatch = text.match(/within\s+your\s+([0-9][0-9,]*(?:\.[0-9]+)?)\s+USDC\s+vault\s+spending\s+cap/i);
  if (existingCapMatch) {
    const parsedCap = Number(existingCapMatch[1]!.replace(/,/g, ''));
    if (Number.isFinite(parsedCap) && parsedCap > 0) existingUsdcCap = parsedCap;
  }

  const usdMatch = text.match(/~?\$?\s*([0-9][0-9,]*(?:\.[0-9]+)?)\s*USD(?:C)?\b/i);
  if (usdMatch) {
    const parsedUsd = Number(usdMatch[1]!.replace(/,/g, ''));
    if (Number.isFinite(parsedUsd) && parsedUsd > 0) usdValue = parsedUsd;
  }

  const reqMatch = text.match(/Requested\s+([0-9][0-9,]*(?:\.[0-9]+)?)\s+\$?([A-Za-z0-9_]{2,16})\b/i);
  if (reqMatch) {
    const parsedNum = Number(reqMatch[1]!.replace(/,/g, ''));
    if (Number.isFinite(parsedNum) && parsedNum > 0) requestedAmount = parsedNum;
    symbol = reqMatch[2]!.trim().toUpperCase();
  }

  if (!symbol) {
    const expMatch = text.match(/The\s+\$?([A-Za-z0-9_]{2,16})\s+spending\s+policy\s+has\s+expired/i);
    if (expMatch) symbol = expMatch[1]!.trim().toUpperCase();
  }

  if (!symbol) {
    const dedMatch = text.match(/dedicated\s+\$?([A-Za-z0-9_]{2,16})\s+Spending\s+Budget/i);
    if (dedMatch) symbol = dedMatch[1]!.trim().toUpperCase();
  }

  if (!symbol && fallbackArgs) {
    const argSym =
      fallbackArgs.fromAsset ||
      fallbackArgs.asset ||
      fallbackArgs.baseAsset ||
      fallbackArgs.tokenSymbol ||
      fallbackArgs.symbol ||
      '';
    const cleanArg = String(argSym || '').trim();
    if (cleanArg) {
      symbol = cleanArg.includes('::')
        ? (cleanArg.split('::').pop() || 'USDC').toUpperCase()
        : cleanArg.replace(/^\$/, '').toUpperCase();
    }
  }

  if (requestedAmount === null && fallbackArgs) {
    const rawAmt = fallbackArgs.amount ?? fallbackArgs.quantity ?? fallbackArgs.suiAmount ?? null;
    if (rawAmt !== null && rawAmt !== undefined && String(rawAmt).trim() !== '') {
      const n = Number(String(rawAmt).replace(/,/g, ''));
      if (Number.isFinite(n) && n > 0) requestedAmount = n;
    }
  }

  return {
    symbol: symbol || 'USDC',
    requestedAmount,
    usdValue,
    isExpired,
    needsOnChainSync,
    existingUsdcCap,
  };
}

/**
 * Attempts to pre-prepare a Gas-Station-sponsored Passkey Vault-Wide USDC Spending Cap PTB
 * covering a blocked action (`mode: 'prepared'`), falling back cleanly to an interactive `'offer'`
 * card payload if preparation cannot run synchronously (e.g. unit test / transient RPC issue).
 */
export async function buildPendingPolicyBudgetOffer(
  params: {
    symbol: string;
    coinType?: string;
    requestedAmount?: number | null;
    usdValue?: number | null;
    existingUsdcCap?: number | null;
    needsOnChainSync?: boolean;
    resumeRequest?: string | null;
    preferVaultUsdc?: boolean;
  },
  deps?: PolicyBudgetToolDeps
): Promise<PendingPolicyBudgetPayload> {
  const blockedSym = String(params.symbol || 'USDC').trim().replace(/^\$/, '').toUpperCase() || 'USDC';
  const reqAmt =
    typeof params.requestedAmount === 'number' &&
    Number.isFinite(params.requestedAmount) &&
    params.requestedAmount > 0
      ? params.requestedAmount
      : null;

  // Unified Vault-Wide USDC Cap (default): setting ONE USDC cap covers every token in the vault!
  const useVaultUsdc = params.preferVaultUsdc !== false;
  let targetUsd =
    typeof params.usdValue === 'number' && Number.isFinite(params.usdValue) && params.usdValue > 0
      ? params.usdValue
      : null;
  if (useVaultUsdc && targetUsd === null && reqAmt !== null) {
    targetUsd = await resolveAssetNotionalUsd({
      symbol: blockedSym,
      coinType: params.coinType,
      amount: reqAmt,
    }).catch(() => null);
  }
  const preserveCap =
    useVaultUsdc &&
    params.needsOnChainSync &&
    typeof params.existingUsdcCap === 'number' &&
    Number.isFinite(params.existingUsdcCap) &&
    params.existingUsdcCap > 0
      ? params.existingUsdcCap
      : null;
  const effectiveRequestedForTarget = useVaultUsdc
    ? preserveCap ?? (targetUsd !== null ? Math.max(50, Math.ceil(targetUsd / 50) * 50) : 50)
    : reqAmt;

  const targetSym = useVaultUsdc ? 'USDC' : blockedSym;
  const prepareFn = deps?.preparePolicyBudgetFn ?? prepareIWalletPolicyBudgetUpdate;
  try {
    const prepared = await prepareFn({
      symbol: targetSym,
      coinType: useVaultUsdc ? undefined : params.coinType,
      ...(preserveCap !== null ? { budgetCapAmount: preserveCap } : {}),
      requestedAmount: effectiveRequestedForTarget ?? undefined,
      allowDecrease: true,
      vaultWide: useVaultUsdc,
    });
    return {
      mode: 'prepared',
      ...prepared,
      isVaultWideUsdc: useVaultUsdc || Boolean((prepared as any).isVaultWideUsdc),
      blockedAssetSymbol: blockedSym,
      blockedAssetAmount: reqAmt,
      resumeRequest: params.resumeRequest ? String(params.resumeRequest).trim() : null,
    };
  } catch {
    const suggested = computeSmartSuggestedPolicyCap({
      symbol: targetSym,
      requestedAmountHuman: effectiveRequestedForTarget,
      hasDedicatedPolicy: targetSym === 'SUI',
    });
    return {
      mode: 'offer',
      symbol: targetSym,
      coinType: useVaultUsdc ? undefined : params.coinType,
      isSui: targetSym === 'SUI',
      isVaultWideUsdc: useVaultUsdc,
      blockedAssetSymbol: blockedSym,
      blockedAssetAmount: reqAmt,
      budgetCapHuman: suggested,
      requestedAmountHuman: targetUsd ?? effectiveRequestedForTarget,
      hasDedicatedPolicy: targetSym === 'SUI',
      allowDecrease: true,
      resumeRequest: params.resumeRequest ? String(params.resumeRequest).trim() : null,
    };
  }
}

export async function executePreparePolicyBudgetUpdate(
  {
    action,
    asset,
    budgetCapAmount,
    requestedAmount,
    expirationDays,
  }: z.infer<z.ZodObject<typeof policyBudgetUpdateSchema>>,
  _user: AuthUser,
  deps?: PolicyBudgetToolDeps
) {
  try {
    const mode = action || 'update';
    const rawAsset = String(asset || 'USDC').trim();
    const normSym = rawAsset.replace(/^\$/, '').toUpperCase();
    const isUsdcVaultWide = !rawAsset || normSym === 'USDC' || normSym === 'USD';
    const assetClean = isUsdcVaultWide ? 'USDC' : rawAsset;

    if (mode === 'status') {
      const overviewFn = deps?.getPolicyOverviewFn ?? getIWalletPolicyBudgetOverview;
      const overview = await overviewFn(assetClean);
      return asText({
        status: 'ok',
        ...overview,
      });
    }

    const prepareFn = deps?.preparePolicyBudgetFn ?? prepareIWalletPolicyBudgetUpdate;
    const prepared = await prepareFn({
      ...(assetClean.includes('::') ? { coinType: assetClean } : { symbol: assetClean }),
      ...(budgetCapAmount !== undefined && String(budgetCapAmount).trim() !== ''
        ? { budgetCapAmount }
        : {}),
      ...(requestedAmount !== undefined && String(requestedAmount).trim() !== ''
        ? { requestedAmount }
        : {}),
      expirationDays,
      allowDecrease: true,
      vaultWide: isUsdcVaultWide,
    });

    const isVaultWide = Boolean((prepared as any).isVaultWideUsdc) || isUsdcVaultWide;
    const capLabel = `${prepared.budgetCapHuman} ${prepared.symbol}`;
    return asText({
      status: 'REQUIRES_PASSKEY_POLICY_BUDGET',
      completedOnChain: false,
      pendingPolicyBudget: {
        mode: 'prepared',
        ...prepared,
        isVaultWideUsdc: isVaultWide,
      },
      instruction: isVaultWide
        ? `Do NOT claim the spending budget is updated on-chain yet. Tell the user in 1 concise sentence that you prepared a ${capLabel} Vault-Wide Spending Cap covering ALL tokens held in their vault (BTC, SUI, LOFI, etc.) by live per-transaction USD value, and ask them to tap "Authorize with Passkey" on screen.`
        : `Do NOT claim the spending budget is updated on-chain yet. Tell the user in 1 concise sentence that you prepared a Passkey spending budget update to ${capLabel} right on screen (they can also adjust the amount directly on the card) and ask them to tap "Authorize with Passkey".`,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (/BUDGET_UNCHANGED/i.test(msg)) {
      return asText({
        status: 'ALREADY_SET',
        completedOnChain: false,
        message: msg.replace(/^BUDGET_UNCHANGED:\s*/i, ''),
      });
    }
    return asError('Error preparing Passkey spending budget update', error);
  }
}

const serverConfirmedTransferAls = new AsyncLocalStorage<boolean>();

/**
 * Marks the current async execution as having received an explicit server-verified user confirmation
 * (deterministic "yes" / Confirm card / Orchestrator `user_decision(confirm)`). Never exposed to any LLM tool schema.
 */
export function runWithServerConfirmedTransfer<T>(fn: () => T): T {
  return serverConfirmedTransferAls.run(true, fn);
}

export function isServerConfirmedTransferActive(): boolean {
  return serverConfirmedTransferAls.getStore() === true;
}

export interface TransferToolDeps {
  resolveRecipient?: (raw: string) => Promise<PlatformRecipientResolution>;
  resolveExternalSuiNS?: (domain: string) => Promise<SuiNSResolveResultLike | null>;
  inspectAddressFn?: (address: string) => Promise<{
    address: string;
    isIWalletVault: boolean;
    agentName: string | null;
  }>;
  lookupContactAlias?: (raw: string, user: AuthUser) => Promise<string | null>;
  sendAssetFn?: typeof sendAgentAsset;
  findAgentFn?: typeof findIWalletAgentStrict;
  getLatestPolicyFn?: typeof getLatestPolicyFromDb;
  /**
   * Internal server-only authorization flag for external off-platform transfers.
   * NEVER exposed in the MCP/Zod tool schema so an LLM cannot bypass external confirmation.
   */
  serverAuthorizedExternal?: boolean;
  /** Disable cross-chain Stellar -> Sui NEAR Intents fallback (used by direct low-level zk-send calls). */
  disableCrossChainAutoBridge?: boolean;
  platformFeeService?: import('../../fees/platform-fee.js').PlatformFeeServiceKind;
  platformFeePctOverride?: number;
  prepareOwnerDirectSendFn?: typeof prepareIWalletOwnerDirectSend;
}

const PERSONAL_WALLET_ALIAS_SLUGS = [
  'my_wallet',
  'slush_wallet',
  'slush',
  'personal_wallet',
  'external_wallet',
  'traditional_wallet',
  'my_slush',
  'my_slush_wallet',
  'my_personal_wallet',
  'my_external_wallet',
];

function isSelfWalletPlaceholder(raw: string): boolean {
  const clean = raw.trim().toLowerCase().replace(/^@+/, '');
  return (
    !clean ||
    clean === 'my_wallet' ||
    clean === 'my wallet' ||
    clean === 'user' ||
    clean === 'me' ||
    clean === 'myself' ||
    clean === 'my personal wallet' ||
    clean === 'my external wallet' ||
    clean === 'my traditional wallet' ||
    clean === 'my slush wallet'
  );
}

export async function resolveContactAliasFromMemoryDb(
  rawRecipient: string,
  user: AuthUser
): Promise<string | null> {
  const normalized = rawRecipient
    .trim()
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(/^(?:my|the|our)\s+/, '')
    .replace(/['’]s\s*(?:wallet|account|address)?$/, '')
    .replace(/[\s-]+/g, '_')
    .trim();
  if (!normalized || normalized.length < 2) return null;

  try {
    const scope = await resolveAgentMemoryScope(user);
    const [contacts, prefs] = await Promise.all([
      listAgentFactsFromDb(scope, { category: 'contact', limit: 40 }),
      listAgentFactsFromDb(scope, { category: 'preference', limit: 20 }),
    ]);
    const allFacts = [...contacts, ...prefs];
    for (const f of allFacts) {
      const keySlug = (f.factKey.includes(':') ? f.factKey.split(':').slice(1).join(':') : f.factKey)
        .toLowerCase()
        .replace(/^my_/, '')
        .trim();
      if (keySlug === normalized || keySlug === `${normalized}_wallet`) {
        const extracted = extractTargetFromFactValue(f.factValue);
        if (extracted) return extracted;
      }
    }
  } catch {
    // Ignore DB/schema lookup errors and fall back to standard on-chain resolution
  }
  return null;
}

async function resolveSavedPersonalWalletAlias(
  user: AuthUser,
  lookupAlias?: (raw: string, user: AuthUser) => Promise<string | null>
): Promise<string | null> {
  const fn = lookupAlias ?? resolveContactAliasFromMemoryDb;
  for (const slug of PERSONAL_WALLET_ALIAS_SLUGS) {
    const hit = await fn(slug, user).catch(() => null);
    if (hit) return hit;
  }
  return null;
}

export async function executeTransferCoin(
  {
    recipientAddress,
    asset,
    amount,
    amountRaw,
    enforcePolicy,
    fundingAsset,
  }: z.infer<z.ZodObject<typeof transferCoinSchema>>,
  user: AuthUser,
  deps?: TransferToolDeps
) {
  try {
    const findAgent = deps?.findAgentFn ?? findIWalletAgentStrict;
    const activeIWallet = await findAgent(user.address || user.agentId || user.gmail);
    const resolvedAgentName = activeIWallet?.name || undefined;
    const selfVaultId = activeIWallet?.identity_id || user.agentId || null;

    let rawInput = recipientAddress ? recipientAddress.trim() : '';
    const cleanAssetUpper = String(asset || 'SUI').trim().toUpperCase().replace(/^\$/, '');
    const isStellarAssetOrTarget =
      !deps?.sendAssetFn &&
      (cleanAssetUpper === 'XLM' ||
        cleanAssetUpper === 'LUMENS' ||
        cleanAssetUpper === 'STELLAR' ||
        isValidStellarContractId(String(asset || '').trim()) ||
        isValidStellarAccountId(rawInput) ||
        isValidStellarContractId(rawInput));
    if (isStellarAssetOrTarget) {
      const numericAmt =
        typeof amount === 'number'
          ? amount
          : typeof amount === 'string' && /^\d+(?:\.\d+)?$/.test(amount.trim())
            ? Number(amount.trim())
            : NaN;
      if (!rawInput) {
        throw new Error(
          'RECIPIENT_REQUIRED: Specify the destination @username (e.g. @david) or Stellar G.../C... address to send XLM.'
        );
      }
      if (!Number.isFinite(numericAmt) || numericAmt <= 0) {
        throw new Error('Specify a positive amount of XLM/USDC to send on Stellar.');
      }
      return executeStellarPrepareZkTransfer({
        recipientAddress: rawInput,
        amount: numericAmt,
        asset: String(asset || 'XLM').trim() || 'XLM',
      });
    }
    if (!rawInput) {
      throw new Error(
        'RECIPIENT_REQUIRED: Specify the destination @username, .iwallet.sui name, external .sui domain, or 0x... Sui address before sending.'
      );
    }
    const aliasLookup =
      deps?.lookupContactAlias ??
      (deps?.resolveRecipient ? undefined : resolveContactAliasFromMemoryDb);

    // Never silently send "MY_WALLET" to the domain-bound browser passkeyAddress;
    // look up a saved external/personal wallet alias in memory or ask for an address.
    if (isSelfWalletPlaceholder(rawInput)) {
      const savedPersonal = await resolveSavedPersonalWalletAlias(user, aliasLookup);
      if (!savedPersonal) {
        throw new Error(
          'RECIPIENT_REQUIRED: Specify the destination 0x... Sui address, external .sui domain, or @username you want to send to — or save your external wallet once (e.g. "Remember my Slush wallet is 0x...") or use Settings -> Vault -> Send Assets.'
        );
      }
      rawInput = savedPersonal;
    }

    const amountDisplay =
      amount !== undefined && String(amount).trim() !== ''
        ? String(amount).trim()
        : amountRaw
        ? `${amountRaw} base units`
        : '';
    const assetDisplay = String(asset || 'SUI').toUpperCase();
    const amountPhrase = amountDisplay ? `${amountDisplay} ${assetDisplay}` : assetDisplay;

    const resolveUnified = (candidate: string) =>
      resolveTransferRecipient(candidate, {
        selfVaultId,
        resolvePlatformFn: deps?.resolveRecipient,
        resolveExternalSuiNSFn: deps?.resolveExternalSuiNS,
        inspectAddressFn: deps?.inspectAddressFn,
      });

    let resolution = await resolveUnified(rawInput);

    // If not an exact match and not an explicit hex/external domain, try resolving a saved contact alias
    if (
      resolution.status !== 'platform_exact' &&
      resolution.status !== 'address' &&
      resolution.status !== 'external_suins' &&
      !rawInput.startsWith('0x') &&
      !isExplicitExternalSuiDomain(rawInput) &&
      aliasLookup
    ) {
      const aliasTarget = await aliasLookup(rawInput, user);
      if (aliasTarget) {
        resolution = await resolveUnified(aliasTarget);
      }
    }

    if (resolution.status === 'invalid_address') {
      throw new Error(`INVALID_RECIPIENT_ADDRESS: ${resolution.message}`);
    }

    if (resolution.status === 'not_found') {
      if (resolution.reason === 'external_suins_not_found') {
        throw new Error(
          `EXTERNAL_SUINS_NOT_FOUND: External SuiNS domain "${resolution.candidateDomain}" is not registered on Sui Testnet. Double-check the spelling or paste the recipient's 0x... Sui address.`
        );
      }
      throw new Error(
        `SUBDOMAIN_NOT_FOUND: Platform user "@${resolution.label || rawInput}" (${resolution.candidateDomain}) is not registered on-chain on iWallet yet. Nothing was sent and no transaction or ZK proof was prepared. Type @ in the chat composer to view available on-chain users, or paste an external 0x... Sui address or explicit .sui domain.`
      );
    }

    if (resolution.status === 'platform_fuzzy') {
      const best = resolution.suggestions[0];
      const spelled = best.spelled;
      return asText({
        status: 'NEEDS_CONFIRMATION',
        sent: false,
        exactMatch: false,
        isExternal: false,
        recipientType: 'platform_fuzzy',
        heard: rawInput,
        handle: `@${best.label}`,
        domain: best.name,
        targetAddress: best.address,
        shortAddress: best.address ? shortSuiAddress(best.address) : undefined,
        spelledLetters: spelled.spelledDash,
        spelledSpeech: spelled.spelledSpeech,
        asset: assetDisplay,
        amount: amountDisplay || undefined,
        suggestions: resolution.suggestions.map((m) => ({
          handle: `@${m.label}`,
          name: m.name,
          spelled: m.spelled.spelledDash,
          address: m.address,
          score: m.score,
        })),
        instruction: `Nothing was sent. "${resolution.candidateDomain}" is not registered on-chain, but the closest on-chain user is "@${best.label}" (${best.name}). Spell the username out letter-by-letter ("${spelled.spelledDash}") and ask: "I couldn't find ${resolution.candidateDomain} on-chain. Did you mean ${spelled.spelledDash} (@${best.label} — ${best.name}) to send ${amountPhrase}?" Wait for explicit confirmation, then call send_asset with recipientAddress="${best.name}" and confirmed=true.`,
      });
    }

    const resolvedRecipient = resolution.targetAddress;
    const resolvedSuinsName =
      resolution.status === 'platform_exact' || resolution.status === 'external_suins'
        ? resolution.domain
        : undefined;

    const getPolicy = deps?.getLatestPolicyFn ?? getLatestPolicyFromDb;
    const resolvedPolicyId =
      (await getPolicy(user.address || activeIWallet?.identity_id || '')) || undefined;

    const sendFn = deps?.sendAssetFn ?? sendAgentAsset;
    let result: any;
    try {
      result = await sendFn({
        recipientAddress: resolvedRecipient,
        recipientSuinsName: resolvedSuinsName,
        asset,
        amount,
        amountRaw,
        agentName: resolvedAgentName,
        policyObjectId: resolvedPolicyId,
        enforcePolicy,
        ...(deps?.platformFeeService ? { platformFeeService: deps.platformFeeService } : {}),
        ...(deps?.platformFeePctOverride !== undefined
          ? { platformFeePctOverride: deps.platformFeePctOverride }
          : {}),
      });
    } catch (sendErr) {
      const sendErrMsg = sendErr instanceof Error ? sendErr.message : String(sendErr);
      const numericAmount =
        typeof amount === 'number'
          ? amount
          : typeof amount === 'string' && /^\d+(?:\.\d+)?$/.test(amount.trim())
            ? Number(amount.trim())
            : NaN;

      // Same-Chain Atomic PTB Liquidity Auto-TopUp (0 extra user trips!):
      // When the user's Sui vault is short on the target asset (e.g. holds 0.197 SUI, needs 1.177 SUI)
      // while holding other liquid Sui tokens (e.g. LOFI or USDC), swap just enough funding token -> target
      // (+ merge existing vault target balance) and pay the recipient inside ONE single atomic Sui PTB!
      const isInsufficientSuiVaultErr =
        /INSUFFICIENT_IWALLET_BALANCE|insufficient\s+.*balance|does\s+not\s+hold\s+enough|no\s+.*balance/i.test(
          sendErrMsg
        );
      if (
        !deps?.sendAssetFn &&
        getSuiNetwork() === 'mainnet' &&
        isInsufficientSuiVaultErr &&
        (Number.isFinite(numericAmount) && numericAmount > 0 || (amountRaw && /^\d+$/.test(amountRaw)))
      ) {
        try {
          const [targetMeta, liveSui] = await Promise.all([
            resolveIWalletCoinType(asset || 'SUI'),
            getLiveVaultBalancesFast(user),
          ]);
          if (liveSui?.hasIWallet) {
            const holdings = extractVaultHoldingsFromLiveBalance(liveSui);
            const targetReqRaw =
              amountRaw && /^\d+$/.test(amountRaw)
                ? BigInt(amountRaw)
                : decimalToBaseUnitsBigInt(numericAmount, targetMeta.decimals);
            const existingTarget = holdings.find(
              (h) =>
                h.coinType.toLowerCase() === targetMeta.coinType.toLowerCase() ||
                h.symbol.toUpperCase() === targetMeta.symbol.toUpperCase()
            );
            const topUpPlan = await planSuiVaultShortfallTopUp({
              targetSymbol: targetMeta.symbol,
              targetCoinType: targetMeta.coinType,
              targetDecimals: targetMeta.decimals,
              requiredTargetRaw: targetReqRaw,
              existingTargetRaw: existingTarget?.balanceRaw ?? 0n,
              vaultHoldings: holdings,
              preferredFundingAsset: fundingAsset || null,
            });
            if (topUpPlan) {
              const ptbLegs = buildAtomicTopUpPtbLegs({
                plan: topUpPlan,
                recipientAddress: resolution.targetAddress,
                recipientSuinsName:
                  resolution.status === 'platform_exact' || resolution.status === 'external_suins'
                    ? resolution.domain
                    : undefined,
              });
              const bundleRes = await prepareOrExecuteAtomicPtbBundle({
                legs: ptbLegs,
                allowSingleLeg: true,
              });
              if (bundleRes.status === 'REQUIRES_CLIENT_ZK_PROOF_BUNDLE') {
                return asText({
                  status: 'REQUIRES_CLIENT_ZK_PROOF',
                  executed: false,
                  atomicTopUp: topUpPlan,
                  pendingZkIntent: bundleRes.pendingZkIntentCompat,
                  pendingZkBundle: bundleRes.pendingZkBundle,
                  guidedReply: `Using ~${topUpPlan.fundingAmountUi} ${topUpPlan.fundingSymbol} to get ${topUpPlan.targetSymbol} and pay ${resolution.displayLabel} in 1 atomic Sui PTB…`,
                });
              }
              return asText({
                status: 'CONFIRMED',
                digest: bundleRes.digest,
                suiscanUrl: bundleRes.suiscanUrl,
                atomicTopUp: topUpPlan,
                summary: `${topUpPlan.summary} → delivered to ${resolution.displayLabel}`,
                recipient: resolution.targetAddress,
                recipientDisplay: resolution.displayLabel,
              });
            }
          }
        } catch {
          // If same-chain atomic top-up is not feasible or hits policy, fall through cleanly to Stellar auto-bridge / Passkey error
        }
      }

      const canTryStellarAutoBridge =
        !deps?.sendAssetFn &&
        !deps?.disableCrossChainAutoBridge &&
        getSuiNetwork() === 'mainnet' &&
        getStellarNetwork() === 'mainnet' &&
        Boolean(selfVaultId && /^0x[0-9a-fA-F]{16,64}$/.test(selfVaultId)) &&
        Number.isFinite(numericAmount) &&
        numericAmount > 0 &&
        isInsufficientSuiVaultErr;

      if (canTryStellarAutoBridge && selfVaultId) {
        const shortfall = sendErrMsg.match(/currently holds ([\d.]+) ([\w$]+), which is not enough to pull ([\d.]+) /i);
        const balanceMessage = shortfall
          ? `Your Sui vault has ${shortfall[1]} ${shortfall[2]}. The transfer needs ${shortfall[3]} ${shortfall[2]}.`
          : 'Your Sui vault has insufficient funds for this transfer.';
        const bridgeUnavailable = (reason: string) =>
          asError('Error sending asset', `INSUFFICIENT_IWALLET_BALANCE: ${balanceMessage} ${reason} Nothing was sent.`);
        try {
          const keys = [user.gmail, user.address, user.agentId, user.sub, selfVaultId];
          let deviceG = resolveBoundStellarDeviceOwnerForUser(keys);
          let stellarOwner = resolveBoundStellarOwnerForUser(keys) || deviceG;
          if (!deviceG || !stellarOwner) {
            const d1 = await lookupCrossChainBindingForUser({
              chain: 'stellar',
              network: 'mainnet',
              keys,
            }).catch(() => null);
            if (d1?.owner_address) {
              if (!stellarOwner) stellarOwner = d1.owner_address;
              if (!deviceG && isValidStellarAccountId(d1.owner_address)) {
                deviceG = d1.owner_address;
              }
            }
          }
          // If the user's Stellar Vault is owned by a CAP-0051 Passkey Smart-Account (`C...`) and
          // deviceG isn't in worker memory yet, recover their on-chain RecoveryEd25519 G... signer directly!
          if (!deviceG && stellarOwner && isValidStellarContractId(stellarOwner)) {
            const { StellarPasskeyService } = await import('../../stellar/stellar-passkey.service.js');
            const pkStatus = await new StellarPasskeyService()
              .getPasskeyAccountStatus(stellarOwner, 'mainnet')
              .catch(() => null);
            if (pkStatus?.recoveryAccountId && isValidStellarAccountId(pkStatus.recoveryAccountId)) {
              deviceG = pkStatus.recoveryAccountId;
            }
          }

          const rawAssetClean = String(asset || 'SUI').trim();
          const upperAsset = rawAssetClean.toUpperCase();
          const finalHandle =
            resolution.status === 'platform_exact' ? `@${resolution.label}` : null;
          const isGenericMultiChainUsdc =
            upperAsset === 'USDC' &&
            !rawAssetClean.includes('::') &&
            resolution.status === 'platform_exact' &&
            Boolean(finalHandle);

          // Intelligent Multi-Vault Asset Check FIRST (Zero-Bridge Fast Path!):
          // For chain-agnostic USDC transfers to an on-platform @username, inspect the user's
          // Stellar AI Vault and Solana AI Vault BEFORE bridging. If either AI vault ALREADY holds
          // the full USDC amount (unpaused & within spending caps) and the recipient exists on that
          // chain, send directly from that AI vault with 0 bridging!
          let cachedStellarSnap: Awaited<ReturnType<StellarVaultService['getVaultByOwner']>> | null = null;
          if (
            stellarOwner &&
            (isValidStellarAccountId(stellarOwner) || isValidStellarContractId(stellarOwner))
          ) {
            cachedStellarSnap = await getTransferStellarSvc()
              .getVaultByOwner(stellarOwner, 'mainnet')
              .catch(() => null);
          }

          if (isGenericMultiChainUsdc && finalHandle) {
            // 1A. Check Stellar AI Vault for ready USDC balance
            const stellarCfg = getStellarEnvironmentConfig('mainnet');
            const stUsdcRow = cachedStellarSnap?.tokens?.find(
              (t) => t.symbol.toUpperCase() === 'USDC'
            );
            const stUsdcBal = Number(stUsdcRow?.vaultAmount ?? 0);
            const stUsdcPolicy = stUsdcRow?.tokenPolicy;
            const stPolicyOk = Boolean(
              stUsdcPolicy?.exists &&
                !stUsdcPolicy.paused &&
                numericAmount <= stUsdcPolicy.maxTx &&
                numericAmount <= stUsdcPolicy.remainingDaily
            );
            if (
              stellarOwner &&
              cachedStellarSnap?.exists &&
              cachedStellarSnap.vault &&
              !cachedStellarSnap.vault.paused &&
              cachedStellarSnap.vaultContractId &&
              stellarCfg.usdcSacId &&
              stUsdcBal + 1e-7 >= numericAmount &&
              stPolicyOk
            ) {
              const stRecipient = await resolveCrossChainRecipient({
                rawRecipient: finalHandle,
                chain: 'stellar',
                network: 'mainnet',
                user,
              }).catch(() => null);
              if (stRecipient && stRecipient.status === 'resolved') {
                const amountBaseUnits = BigInt(
                  Math.max(1, Math.round(numericAmount * STELLAR_STROOPS_PER_XLM))
                );
                return asText({
                  status: 'REQUIRES_CLIENT_STELLAR_ZK_PROOF',
                  executed: false,
                  pendingStellarZkIntent: {
                    intentId: `stellar-zk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                    ownerAddress: stellarOwner,
                    vaultContractId: cachedStellarSnap.vaultContractId,
                    tokenContractId: stellarCfg.usdcSacId,
                    symbol: 'USDC',
                    decimals: 7,
                    recipientAddress: stRecipient.targetAddress,
                    recipientHandle: stRecipient.handle,
                    ...(stRecipient.domain ? { recipientDomain: stRecipient.domain } : {}),
                    shortRecipient: stRecipient.displayLabel,
                    amountUi: numericAmount,
                    amountBaseUnits: amountBaseUnits.toString(),
                    network: 'mainnet',
                    vaultVersion: cachedStellarSnap.vaultVersion || 'v2',
                    explorerVaultUrl: cachedStellarSnap.explorerVaultUrl,
                    autoExecute: true,
                    isExternalRecipient: false,
                    createdAt: Date.now(),
                  },
                  guidedReply: `Sending ${numericAmount} USDC to ${finalHandle} from your Stellar AI Vault (0 gas, no bridge needed)…`,
                });
              }
            }
          }

          if (
            deviceG &&
            isValidStellarAccountId(deviceG) &&
            stellarOwner &&
            (isValidStellarAccountId(stellarOwner) || isValidStellarContractId(stellarOwner))
          ) {
            const stellarSnap =
              cachedStellarSnap || (await getTransferStellarSvc().getVaultByOwner(stellarOwner, 'mainnet'));
            if (!stellarSnap.programConfigured || stellarSnap.rpcWarning) {
              return bridgeUnavailable('I couldn’t verify the linked Stellar vault. Check Stellar settings and try again.');
            }
            const xlmRow = stellarSnap?.tokens?.find((t) => t.symbol.toUpperCase() === 'XLM');
            const usdcRow = stellarSnap?.tokens?.find((t) => t.symbol.toUpperCase() === 'USDC');

            const isDirectBridgeSuiAsset =
              upperAsset === 'SUI' ||
              /^0x0*2::sui::SUI$/i.test(rawAssetClean) ||
              upperAsset === 'USDC' ||
              rawAssetClean.toLowerCase() === SUI_USDC_MAINNET_TYPE.toLowerCase();

            // Read exact existing Sui AI Vault balance so NEAR Intents complements ONLY the shortfall!
            let existingSuiVaultBalance = shortfall ? Number(shortfall[1]) : NaN;
            if (!Number.isFinite(existingSuiVaultBalance)) {
              const suiPortfolio = await getIWalletVaultPortfolio().catch(() => null);
              if (suiPortfolio) {
                if (upperAsset === 'SUI' || /^0x0*2::sui::SUI$/i.test(rawAssetClean)) {
                  existingSuiVaultBalance = Number(suiPortfolio.sui?.totalAvailableSui ?? 0);
                } else if (
                  upperAsset === 'USDC' ||
                  rawAssetClean.toLowerCase() === SUI_USDC_MAINNET_TYPE.toLowerCase()
                ) {
                  existingSuiVaultBalance = Number(suiPortfolio.usdc?.balanceHuman ?? 0);
                } else {
                  const matchedCoin = [
                    ...(Array.isArray((suiPortfolio as any).tokens) ? (suiPortfolio as any).tokens : []),
                    ...(Array.isArray((suiPortfolio as any).otherCoins) ? (suiPortfolio as any).otherCoins : []),
                  ].find(
                    (c: any) =>
                      String(c?.symbol || '').toUpperCase() === upperAsset ||
                      String(c?.coinType || '').toLowerCase() === rawAssetClean.toLowerCase()
                  );
                  existingSuiVaultBalance = Number(
                    matchedCoin?.balanceHuman ?? matchedCoin?.balance ?? 0
                  );
                }
              }
            }
            if (!Number.isFinite(existingSuiVaultBalance) || existingSuiVaultBalance < 0) {
              existingSuiVaultBalance = 0;
            }
            const effectiveShortfallUi =
              existingSuiVaultBalance > 1e-6 && existingSuiVaultBalance + 1e-7 < numericAmount
                ? Math.max(0.0001, Number((numericAmount - existingSuiVaultBalance).toFixed(6)))
                : numericAmount;

            let desiredSymbol = upperAsset;
            let estimatedBridgeUsdcNeeded: number | null = null;
            if (!isDirectBridgeSuiAsset) {
              const spotQuote = await spotProtocolRouterSingleton
                .getBestSwapQuote({
                  fromAsset: rawAssetClean,
                  toAsset: 'USDC',
                  amount: effectiveShortfallUi,
                  slippageBps: 150,
                })
                .catch(() => null);
              if (spotQuote?.bestRoute?.estimatedOutput && spotQuote.bestRoute.estimatedOutput > 0) {
                desiredSymbol = spotQuote.fromToken.symbol || upperAsset;
                // Add 6% Sui DEX slippage + protocol fee cushion so post-bridge USDC->desiredAsset yields >= exact shortfall
                estimatedBridgeUsdcNeeded = Number(
                  (spotQuote.bestRoute.estimatedOutput * 1.06).toFixed(4)
                );
              }
            }

            const autoPlan = await nearIntentsServiceSingleton.planSuiAutoBridgeFromStellar({
              user,
              principalKey: getAuthPrincipalKey(user),
              suiVaultId: selfVaultId,
              existingSuiVaultBalance,
              stellarVaultOwnerAddress: stellarOwner,
              stellarDeviceG: deviceG,
              stellarVaultContractId: stellarSnap?.vaultContractId || null,
              stellarVaultExists: Boolean(stellarSnap?.exists && stellarSnap?.vault),
              stellarVaultXlmBalance: Number(xlmRow?.vaultAmount ?? xlmRow?.amount ?? 0),
              stellarVaultUsdcBalance: Number(usdcRow?.vaultAmount ?? usdcRow?.amount ?? 0),
              desiredAsset: rawAssetClean,
              desiredSymbol,
              transferAmountUi: numericAmount,
              transferAmountRaw: amountRaw || null,
              estimatedBridgeUsdcNeeded,
              finalRecipientAddress: resolvedRecipient,
              finalRecipientHandle: finalHandle,
              finalRecipientDomain: resolvedSuinsName || null,
              finalRecipientDisplay: resolution.displayLabel,
              isExternalRecipient: resolution.isExternal,
            });

            if (autoPlan.kind === 'near_intents_auto_bridge') {
              return asText({
                status: 'REQUIRES_CLIENT_NEAR_INTENTS_SWAP',
                executed: false,
                pendingNearIntentsSwap: autoPlan.pendingNearIntentsSwap,
                guidedReply: autoPlan.guidedReply,
              });
            }
            return bridgeUnavailable(autoPlan.reason);
          }
          return bridgeUnavailable('I couldn’t identify a linked Stellar signing account. Check Stellar settings.');
        } catch {
          return bridgeUnavailable('I couldn’t verify the Stellar balance or get a bridge quote. Try again in a moment.');
        }
      }
      throw sendErr;
    }
    return asText({
      ...(result && typeof result === 'object' ? result : { result }),
      isExternal: resolution.isExternal,
      recipientType: resolution.recipientType,
      recipientDisplay: resolution.displayLabel,
    });
  } catch (error) {
    return asError('Error sending asset with iWallet ZK proof', error);
  }
}

export async function executePreparePasskeyDirectSend(
  {
    recipientAddress,
    asset,
    amount,
    amountRaw,
    sendAll,
  }: z.infer<z.ZodObject<typeof passkeyDirectSendSchema>>,
  user: AuthUser,
  deps?: TransferToolDeps
) {
  try {
    let target = String(recipientAddress || '').trim();
    const aliasLookup = deps?.lookupContactAlias ?? resolveContactAliasFromMemoryDb;
    if (isSelfWalletPlaceholder(target)) {
      const savedPersonal = await resolveSavedPersonalWalletAlias(user, aliasLookup);
      if (!savedPersonal) {
        throw new Error(
          'RECIPIENT_REQUIRED: Specify the destination 0x... Sui address, external .sui domain, or @username for the Passkey direct transfer.'
        );
      }
      target = savedPersonal;
    } else if (
      !/^0x/i.test(target) &&
      !target.toLowerCase().endsWith('.sui') &&
      !target.startsWith('@')
    ) {
      const aliasHit = await aliasLookup(target, user).catch(() => null);
      if (aliasHit) target = aliasHit;
    }

    const prepareFn = deps?.prepareOwnerDirectSendFn ?? prepareIWalletOwnerDirectSend;
    const prepared = await prepareFn({
      recipientAddress: target,
      asset: asset || 'SUI',
      amount,
      amountRaw,
      sendAll,
    });

    const destText = prepared.recipientDomain
      ? `${prepared.recipientDomain} (${prepared.shortAddress})`
      : prepared.shortAddress;

    return asText({
      status: 'REQUIRES_PASSKEY_DIRECT_SEND',
      sent: false,
      pendingOwnerSend: prepared,
      instruction: `Do NOT claim the transfer is complete. Tell the user you prepared a Passkey-signed direct transfer of ${prepared.amountFormatted} to ${destText} (bypassing the agent spending cap) and ask them to tap "Authorize with Passkey" on screen.`,
    });
  } catch (error) {
    return asError('Error preparing Passkey direct send', error);
  }
}

export async function executeResolveTransferRecipientTool(
  { recipient }: { recipient: string },
  user: AuthUser,
  deps?: TransferToolDeps
) {
  try {
    const findAgent = deps?.findAgentFn ?? findIWalletAgentStrict;
    const activeIWallet = await findAgent(user.address || user.agentId || user.gmail).catch(
      () => null
    );
    const selfVaultId = activeIWallet?.identity_id || user.agentId || null;

    let query = String(recipient || '').trim();
    let matchedAlias: string | null = null;
    const aliasLookup = deps?.lookupContactAlias ?? resolveContactAliasFromMemoryDb;
    if (query && !/^0x/i.test(query) && !query.toLowerCase().endsWith('.sui') && !query.startsWith('@')) {
      const hit = await aliasLookup(query, user).catch(() => null);
      if (hit) {
        matchedAlias = query;
        query = hit;
      }
    }

    const res = await resolveTransferRecipient(query, {
      selfVaultId,
      resolvePlatformFn: deps?.resolveRecipient,
      resolveExternalSuiNSFn: deps?.resolveExternalSuiNS,
      inspectAddressFn: deps?.inspectAddressFn,
    });
    return asText({
      query: recipient,
      matchedAlias,
      ...res,
    });
  } catch (error) {
    return asError('Error resolving transfer recipient', error);
  }
}

export const TRANSFER_COIN_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'transfer_coin',
    agent: 'wallet',
    risk: 'F',
    legacy: true,
    description:
      'Transfers SUI, USDC, or any custom coin from the user Agent iWallet (`IIdentityV2`) vault using a BN254 Groth16 Zero-Knowledge Proof (`prototype::withdraw_with_proof_v2`) to any on-platform `@username` / `<name>.iwallet.sui` OR off-platform external `.sui` domain / `0x...` Sui address within Passkey spending limits.',
    schema: transferCoinSchema,
    handler: (args, user) => executeTransferCoin(args, user),
  }),

  defineTool({
    name: 'send_asset',
    agent: 'wallet',
    risk: 'F',
    description:
      'Sends SUI, USDC, DBUSDC, DEEP, or any held/launched token from the user iWallet `IIdentityV2` vault via BN254 Groth16 ZK Proof (`prototype::withdraw_with_proof_v2`) to any on-platform `@username` / `<name>.iwallet.sui`, saved contact alias, OR off-platform external `.sui` domain / `0x...` Sui address autonomously within Passkey spending limits (only fuzzy username typos pause to clarify).',
    schema: transferCoinSchema,
    handler: (args, user) => executeTransferCoin(args, user),
  }),

  defineTool({
    name: 'prepare_passkey_direct_send',
    agent: 'wallet',
    risk: 'F',
    description:
      'Prepares a Gas-Station-sponsored Passkey Owner Direct Send (`prototype::owner_withdraw_v2`) to transfer ANY amount (including amounts above the AI agent spending limit or "ALL"/"MAX") of SUI, USDC, or any custom token to any on-platform (`@username`, `.iwallet.sui`) or off-platform (external `.sui`, `0x...`) address. Keeps the user agent and `.iwallet.sui` active and presents a 1-tap "Authorize with Passkey" card on screen.',
    schema: passkeyDirectSendSchema,
    handler: (args, user) => executePreparePasskeyDirectSend(args, user),
  }),

  defineTool({
    name: 'resolve_transfer_recipient',
    agent: 'identity',
    risk: 'R',
    description:
      'Verifies an on-platform (`@username`, `.iwallet.sui`), off-platform (external `.sui`, `0x...` Sui address), or saved contact recipient on Sui Testnet before sending, reporting whether it is an iWallet vault or external Sui wallet.',
    schema: {
      recipient: z
        .string()
        .describe('Recipient @username, .iwallet.sui, external .sui domain, 0x... Sui address, or contact alias'),
    },
    handler: (args, user) => executeResolveTransferRecipientTool(args, user),
  }),

  defineTool({
    name: 'stage_received_assets',
    agent: 'wallet',
    risk: 'C',
    description:
      'Claims and absorbs both incoming Transfer-to-Object `Receiving<Coin<T>>` assets (`prototype::receive_coin_v2<T>`) AND Sui Address Balances / `send_funds` (`prototype::receive_funds_v2<T>`) sent to the iWallet `IIdentityV2` vault or its `.iwallet.sui` SuiNS domain into `staged_balances` on-chain. Supports SUI, USDC, and launched tokens.',
    schema: {
      asset: z
        .string()
        .optional()
        .describe(
          'Optional asset filter ("SUI", "USDC", or token symbol). Omit to stage all pending received coins.'
        ),
      agentName: z
        .string()
        .optional()
        .describe('Optional iWallet agent name (defaults to the connected user unique IIdentityV2 iWallet)'),
    },
    handler: async ({ asset }, user) => {
      try {
        const activeIWallet = await findIWalletAgentStrict(
          user.address || user.agentId || user.gmail
        );
        const result = await stageIWalletReceivedCoins({
          asset,
          agentName: activeIWallet?.name || undefined,
        });
        return asText(result);
      } catch (error) {
        return asError('Error staging received assets into IIdentityV2', error);
      }
    },
  }),

  defineTool({
    name: 'add_allowlisted_address',
    agent: 'policy',
    risk: 'C',
    description:
      'Manages the V8 cap-exempt Trusted Allowlist on the user iWallet `IIdentityV2` (`prototype::add_trusted_recipient_v8` / `remove_trusted_recipient_v8`). Addresses on the Trusted Allowlist bypass the agent spending cap and require ZERO Passkey validation on future sends (Groth16 ZK proof only). Supports action="add" (default), "remove", or "list" for any 0x... address, @username, .iwallet.sui, .sui domain, or "gas_station".',
    schema: {
      addressToAllow: z
        .string()
        .optional()
        .describe(
          'The 0x... Sui address, @username, .iwallet.sui, .sui domain, or "gas_station" to add/remove on the V8 Trusted Allowlist (omit when action="list")'
        ),
      action: z
        .enum(['add', 'remove', 'list'])
        .optional()
        .default('add')
        .describe('Action to perform: "add" (default), "remove", or "list" current on-chain trusted addresses'),
      expirationDays: z
        .number()
        .optional()
        .describe('Optional expiration in days for this trusted entry (0 or omitted = inherits master policy expiration)'),
      agentName: z.string().optional().describe('Optional iWallet agent name'),
    },
    handler: async ({ addressToAllow, action, expirationDays }, user) => {
      try {
        const mode = action || 'add';
        const activeIWallet = await findIWalletAgentStrict(
          user.address || user.agentId || user.gmail
        );

        if (mode === 'list') {
          const identityId = activeIWallet?.identity_id || user.agentId || '';
          if (!identityId) {
            throw new Error('No active iWallet vault found for your account.');
          }
          const trustedRecipients = await listTrustedRecipientsOnChain(identityId);
          return asText({
            status: 'ok',
            identityId,
            trustedRecipients,
            count: trustedRecipients.length,
          });
        }

        let target = String(addressToAllow || '').trim();
        if (!target) {
          throw new Error(
            'Specify the Sui address (0x...), @username, .iwallet.sui, .sui domain, or "gas_station" to update your Trusted Allowlist.'
          );
        }
        if (
          !/^0x/i.test(target) &&
          !target.toLowerCase().endsWith('.sui') &&
          !target.startsWith('@') &&
          !/^gas[\s_]?station$/i.test(target)
        ) {
          const aliasHit = await resolveContactAliasFromMemoryDb(target, user).catch(() => null);
          if (aliasHit) target = aliasHit;
        }

        try {
          const prepared = await prepareIWalletTrustedRecipientUpdate({
            action: mode === 'remove' ? 'remove' : 'add',
            recipient: target,
            expirationDays,
          });
          const destLabel = prepared.recipientDomain
            ? `${prepared.recipientDomain} (${prepared.shortAddress})`
            : prepared.recipientDisplay;
          return asText({
            status: 'REQUIRES_PASSKEY_TRUSTED_RECIPIENT',
            completedOnChain: false,
            pendingTrustedRecipient: prepared,
            instruction:
              mode === 'remove'
                ? `Do NOT claim it is removed yet. Tell the user you prepared a Passkey confirmation to remove ${destLabel} from their Trusted Allowlist and ask them to tap "Authorize with Passkey" on screen.`
                : `Do NOT claim it is added yet. Tell the user you prepared a 1-time Passkey confirmation to add ${destLabel} to their Trusted Allowlist so future sends to it won't need Passkey validation, and ask them to tap "Authorize with Passkey" on screen.`,
          });
        } catch (prepErr: any) {
          const prepMsg = String(prepErr?.message || prepErr || '');
          // Legacy non-Passkey gas-station-owned vaults fall back to direct relayer allowlist
          if (mode === 'add' && /legacy|Passkey-owned|PASSKEY_REQUIRED/i.test(prepMsg)) {
            const result = await allowlistIWalletRecipient({
              recipient: target,
              agentName: activeIWallet?.name || undefined,
            });
            return asText(result);
          }
          throw prepErr;
        }
      } catch (error) {
        return asError('Error updating Trusted Allowlist on IIdentityV2', error);
      }
    },
  }),

  defineTool({
    name: 'prepare_policy_budget_update',
    agent: 'policy',
    risk: 'C',
    description:
      'Adjusts, raises, lowers, sets, renews, or inspects the on-chain spending budget cap on the user iWallet `IIdentityV2` for SUI (`set_policy`) or ANY dedicated token like LOFI, USDC, DEEP, WAL, BLUE, or custom coins (`set_coin_policy<T>`). Gas-Station-sponsored and signed via a 1-tap "Authorize with Passkey" card right inside voice/text chat (supports action="update" default, or action="status").',
    schema: policyBudgetUpdateSchema,
    handler: (args, user) => executePreparePolicyBudgetUpdate(args, user),
  }),
];
