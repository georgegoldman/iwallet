import { Injectable, Optional } from '@nestjs/common';
import OpenAI from 'openai';
import { findIWalletAgentStrict, resolveSuiNSName } from '../index.js';
import {
  PLATFORM_SUINS_PARENT_DOMAIN,
  getAgentCustodyMode,
  getLiveVaultBalancesFast,
} from '../iwallet_zk.js';
import { fetchIWalletOnChainHistory } from '../account/onchain-history.js';
import { executeGetSuiPrice, type ExecuteGetSuiPriceDeps } from '../mcp/tools/price.tool.js';
import {
  getDeepBookOrderBook,
  getDeepBookOrdersAndBalances,
  getDeepBookQuote,
  listDeepBookPools,
} from '../deepbook/deepbook.service.js';
import {
  sanitizeSpotRouteForJson,
  spotProtocolRouterSingleton,
} from '../router/spot-router.service.js';
import { formatToolProgressLabel } from '../orchestrator/briefing.js';
import {
  describePendingZkIntentConversational,
  isInternalOrInfraError,
  isSuccessfulToolJsonResult,
  sanitizeUserFacingReply,
  unwrapUserActionableToolError,
} from './user-error-sanitizer.js';
import { MCP_TOOLS_BY_NAME } from '../mcp/tools/index.js';
import {
  buildPendingPolicyBudgetOffer,
  parseExceededPolicyBudgetDetails,
  type PendingPolicyBudgetPayload,
} from '../mcp/tools/transfer-coin.tool.js';
import {
  assertExecutionContextParity,
  createExecutionContext,
  currentUser,
  requireExecutionContext,
  runWithExecutionContext,
  type AgentExecutionContext,
  type AuthUser,
} from '../auth/user-context.js';
import { recordSystemError } from '../common/error-telemetry.js';
import {
  getLatestLaunchedToken,
  getLatestPolicyFromDb,
  getNftCollectionByIdOrName,
  listNftCollectionsFromDb,
  listVaultTransactionsFromDb,
  type NftCollectionRecord,
} from '../db.js';
import {
  appendChatTurnToUserRecordInDb,
  getBulkPayoutDraftFromDb,
  getRecentChatHistoryFromDb,
  getScopedPendingConfirmationFromDb,
  getUserAgentVoiceIdentity,
  getUserVoicePersonaFromDb,
  recordRecentChatTurnsInRam,
  saveScopedPendingConfirmationToDb,
} from '../user_data.js';
import { type UserVoicePersona } from '../live-voice/voice-persona.js';
import {
  createAgentProgressReporter,
  isFinancialAdviceRefusal,
  type AgentProgressEvent,
} from '../market-research/market-research.service.js';
import type {
  MarketScanSummary,
  UserVaultPortfolioSummary,
} from '../market-research/market-data.js';
import { McpService, type McpUserSession } from '../mcp/mcp.service.js';
import { MemoryService } from '../memory/memory.service.js';
import type { AgentSemanticMemory, AgentUserFact } from '../memory/memory.types.js';
import type { EChartsLineChartSpec } from '../market/sui-echarts-line.js';
import type {
  ChatChartSpec,
  EChartsVisualizationSpec,
} from '../visualization/echarts-diagram.types.js';
import { autoSynthesizeVisualizationsFromSteps } from '../visualization/auto-visualizer.service.js';
import {
  buildNftArtStudioPayload,
  getDiceBearStyle,
  type NftArtStudioPayload,
} from '../nft/dicebear-catalog.js';
import { resolveCollectionMintPolicy } from '../nft/nft-mint-policy.js';
import { normalizePublicProjectUrl } from '../nft/nft-template-compiler.js';
import type { A2UIActionEnvelope, A2UISurfaceEnvelope } from '../a2ui/a2ui.types.js';
import {
  buildAutopilotCockpitA2UISurface,
  buildPredictionMarketBoardA2UISurface,
  buildPerpsTradeBoardA2UISurface,
  buildNftCollectionChooserA2UISurface,
  buildNftDropCardA2UISurface,
  buildNftMarketplaceBrowserA2UISurface,
  buildNftStudioA2UISurface,
  buildTradePlanA2UISurface,
  buildVaultFundingA2UISurface,
  detectVaultFundingOfferFromSteps,
  type A2UINftCollectionChoiceItem,
  type A2UINftMarketplaceCollectionItem,
  type A2UINftMarketplaceListingItem,
} from '../a2ui/a2ui-surfaces.builder.js';
import { mapA2UIActionToMcpTool } from '../a2ui/a2ui-action.executor.js';
import { VaultEventsGateway } from '../vault-worker/vault-events.gateway.js';
import { ChatEventStreamService } from '../chat-dag/chat-event-stream.service.js';
import { resolveCanonicalRoomKey } from '../chat-dag/chat-dag.extractor.js';
import {
  assembleAgentContextPacket,
  assembleLiveVoiceContextPacket,
  classifyTurnDomains,
  detectCrossChainFundingClarification,
  EXPLICIT_IMAGE_URL_RE,
  EXPLICIT_NFT_STYLE_RE,
  groundCrossChainIntent,
  groundEntitiesFromMemory,
  isDirectWalletBalanceQuery,
  isPureLiveBalanceFastPathEligible,
  parseBrowseNftMarketplaceFastPath,
  parseOpenNftArtStudioFastPath,
  parsePureDeepBookReadFastPath,
  parsePureHistoryFastPath,
  parsePureSuiPriceFastPath,
  resolveCrossChainFundingFromContext,
  selectScopedToolsForSpecialist,
  selectScopedToolsForTurn,
  shapeToolObservationForLlm,
  shouldRecallMemoryForTurn,
  SKIP_NFT_ART_PICKER_RE,
  tryDeterministicToolReply,
  type BoundChainRails,
  type CrossChainClarificationNeeded,
  type GroundedCrossChainIntent,
  type OpenNftArtStudioFastPathParams,
  type PureDeepBookReadFastPath,
  type PureSuiPriceFastPathParams,
  type TurnDomain,
} from './context-engine.js';
import { lookupCrossChainBindingForUser } from '../cross-chain/cross-chain-directory.js';
import {
  deriveStellarVaultContractId,
  resolveBoundStellarDeviceOwnerForUser,
  resolveBoundStellarOwnerForUser,
} from '../stellar/stellar-vault.service.js';
import {
  getStellarEnvironmentConfig,
  getStellarNetwork,
  getSuiNetwork,
  isValidStellarAccountId,
  isValidStellarContractId,
} from '../utils/constants.js';
import {
  OutOfScopeToolError,
  assertToolAllowed,
  capabilityCard,
} from '../agents/taxonomy.js';
import type { AgentId } from '../mcp/tools/types.js';
import {
  isServerConfirmedTransferActive,
  runWithServerConfirmedTransfer,
} from '../mcp/tools/transfer-coin.tool.js';
import { extractSpokenLabel } from '../suins_match.js';
import {
  buildSmartContextWindow,
  compactIntraTurnToolMessages,
  pruneMemoryForTurnBudget,
} from './context-window.js';
import {
  buildReceiptFromStep,
  sanitizeForSpeech,
  truncateHexAddressesInText,
  type ExecutionReceipt,
  type ToolExecutionStep,
} from './receipts.js';
import {
  advanceSharedMemory,
  createInitialSharedMemory,
  summarizeSharedMemoryLineage,
  type ImmutableSharedMemoryState,
  type SharedMemoryForecastSummary,
  type SharedMemoryLineageSummary,
  type SharedMemoryObservation,
} from './shared-memory.js';
import { speakSystemTts } from './speech.js';

const MODEL_ID = (process.env.OPENAI_MODEL || 'gpt-4o-mini').trim();

function createOpenAIClient(): OpenAI {
  const apiKey = (process.env.OPENAI_API_KEY || process.env.OPENROUTER_API_KEY || '').trim();
  const explicitBase = (process.env.OPENAI_BASE_URL || '').trim();
  const baseURL = explicitBase
    ? explicitBase
    : !process.env.OPENAI_API_KEY && apiKey.startsWith('sk-or-')
      ? 'https://openrouter.ai/api/v1'
      : undefined;
  return new OpenAI({
    apiKey: apiKey || 'missing-openai-key',
    maxRetries: 3,
    timeout: 90_000,
    ...(baseURL ? { baseURL } : {}),
  });
}

/** True inside `node --test` workers (or when explicitly forced) so tests never touch the live DB. */
export function isTestRunnerProcess(): boolean {
  return Boolean(process.env.NODE_TEST_CONTEXT) || process.env.IWALLET_DISABLE_TEST_DB_WRITES === '1';
}

export const PENDING_CONFIRMATION_TTL_MS = 3 * 60_000;

export class TurnCancelledError extends Error {
  readonly code = 'TURN_CANCELLED' as const;
  constructor(message = 'Turn cancelled by user') {
    super(message);
    this.name = 'TurnCancelledError';
  }
}

const AUTONOMOUS_CANCEL_WINDOW_TOOLS = new Set([
  'send_asset',
  'transfer_coin',
  'execute_bulk_transfer',
  'swap_on_deepbook',
  'execute_spot_swap',
  'swap_on_cetus',
  'swap_on_aftermath',
  'swap_on_7k',
  'swap_on_bluefin',
  'swap_coin',
  'place_deepbook_limit_order',
  'place_limit_order',
  'open_perp_position',
  'provide_liquidity',
  'enter_yield_vault',
  'stake_lst',
  'buy_outcome_shares',
  'buy_from_curve',
  'sell_to_curve',
  'launch_and_tunnel',
  'purchase_kiosk_nft',
  'burn_nft',
]);

/**
 * True when a voice-initiated mutating tool would execute immediately without first pausing at
 * a confirmation preview card. Both on-platform and explicit external `0x...` / `.sui` sends
 * execute autonomously without a preview card.
 */
export function willExecuteWithoutPreview(
  toolName: string,
  toolArgs: Record<string, any> | undefined
): boolean {
  if (!AUTONOMOUS_CANCEL_WINDOW_TOOLS.has(toolName)) return false;
  if (toolName === 'send_asset' || toolName === 'transfer_coin') {
    const recipient = String(toolArgs?.recipientAddress || toolArgs?.recipient || '').trim();
    if (!recipient) return false;
  }
  return true;
}

function formatCancelWindowLabel(
  toolName: string,
  toolArgs: Record<string, any> | undefined,
  ms: number
): string {
  const secs = Math.max(1, Math.round(ms / 1000));
  if (toolName === 'send_asset' || toolName === 'transfer_coin') {
    const amt = toolArgs?.amount ? `${toolArgs.amount} ` : '';
    const asset = String(toolArgs?.asset || 'SUI').toUpperCase();
    const to = String(toolArgs?.recipientAddress || 'recipient');
    return `Sending ${amt}${asset} to ${to} in ${secs}s — say "stop" to cancel`;
  }
  if (toolName === 'execute_bulk_transfer') {
    const count = Array.isArray(toolArgs?.items)
      ? toolArgs.items.length
      : Array.isArray(toolArgs?.splitRecipients)
        ? toolArgs.splitRecipients.length
        : 0;
    return count > 0
      ? `Sending bulk payout to ${count} recipients in ${secs}s — say "stop" to cancel`
      : `Executing your bulk payout list in ${secs}s — say "stop" to cancel`;
  }
  if (
    toolName === 'execute_spot_swap' ||
    toolName === 'swap_on_cetus' ||
    toolName === 'swap_on_aftermath' ||
    toolName === 'swap_on_7k' ||
    toolName === 'swap_on_bluefin' ||
    toolName === 'swap_on_deepbook' ||
    toolName === 'swap_coin'
  ) {
    const amt = toolArgs?.amount ? `${toolArgs.amount} ` : '';
    const from = String(toolArgs?.fromAsset || '').toUpperCase();
    const to = String(toolArgs?.toAsset || '').toUpperCase();
    return `Swapping ${amt}${from}${to ? ` to ${to}` : ''} in ${secs}s — say "stop" to cancel`;
  }
  return `Running ${toolName.replace(/_/g, ' ')} in ${secs}s — say "stop" to cancel`;
}

function waitForCancelWindow(
  ms: number,
  abortSignal?: AbortSignal,
  releaseSignal?: AbortSignal
): Promise<'expired' | 'released'> {
  if (abortSignal?.aborted) {
    return Promise.reject(new TurnCancelledError('Turn cancelled before submit'));
  }
  if (releaseSignal?.aborted) {
    return Promise.resolve('released');
  }
  return new Promise<'expired' | 'released'>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      abortSignal?.removeEventListener('abort', onAbort);
      releaseSignal?.removeEventListener('abort', onRelease);
    };
    const onAbort = () => {
      cleanup();
      reject(new TurnCancelledError('Turn cancelled during cancel window'));
    };
    const onRelease = () => {
      cleanup();
      resolve('released');
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve('expired');
    }, ms);
    abortSignal?.addEventListener('abort', onAbort, { once: true });
    releaseSignal?.addEventListener('abort', onRelease, { once: true });
  });
}

function isPendingConfirmationExpired(
  pending: PendingConfirmationState | null | undefined,
  nowMs = Date.now()
): boolean {
  if (!pending) return true;
  if (typeof pending.createdAtMs === 'number' && Number.isFinite(pending.createdAtMs)) {
    return nowMs - pending.createdAtMs > PENDING_CONFIRMATION_TTL_MS;
  }
  return false;
}

export interface PendingConfirmationState {
  handle: string;
  domain: string;
  spelledLetters: string;
  spelledSpeech: string;
  targetAddress: string;
  shortAddress?: string;
  isExternal?: boolean;
  recipientType?: 'platform_fuzzy' | 'external_address' | 'external_suins';
  asset: string;
  amount: string;
  exactMatch: boolean;
  createdAtMs?: number;
}

export interface PendingOwnerSendPayload {
  mode: 'prepared' | 'budget_exceeded_offer';
  sendTicket?: string;
  txBytesBase64?: string;
  identityId?: string;
  passkeyAddress?: string;
  recipientAddress: string;
  recipientDisplay?: string;
  recipientDomain?: string | null;
  recipientType?: string;
  isExternal?: boolean;
  shortAddress?: string;
  symbol: string;
  coinType?: string;
  amountRaw?: string;
  amountFormatted?: string;
  amount?: string;
  remainingFormatted?: string;
}

export interface ActiveHistoryRowContextItem {
  rowNumber: number;
  digest: string;
  category?: string;
  title: string;
  subtitle?: string;
  amountFormatted?: string | null;
  timestamp?: string | null;
  counterpartyHandle?: string | null;
  spokenDetail?: string;
}

export interface ActiveHistoryContextPayload {
  identityId?: string;
  handle?: string | null;
  suinsName?: string | null;
  isSelf?: boolean;
  selectedRowNumber?: number | null;
  rows: ActiveHistoryRowContextItem[];
}

export interface SelectedNftArtworkPayload {
  mode: 'dicebear' | 'upload';
  collectionName?: string | null;
  templateKind?: string | null;
  projectUrl?: string | null;
  dicebearStyle?: string | null;
  dicebearCategory?: string | null;
  dicebearSeedPrefix?: string | null;
  dicebearEditionSeeds?: string[];
  dicebearPaletteId?: string | null;
  dicebearBackground?: string | null;
  dicebearFormat?: 'svg' | 'png' | null;
  dicebearAnimated?: boolean;
  expressionPreset?: string | null;
  expressionMotion?: string | null;
  expressionSpeed?: number | null;
  expressionCustomFrames?: Array<Record<string, string>>;
  customImageUrls?: string[];
}

function extractDiceBearSpecFromUrl(rawUrl?: string | null): {
  style?: string;
  backgroundColor?: string;
  seedPrefix?: string;
  format?: 'svg' | 'png';
} {
  const clean = String(rawUrl || '').trim();
  if (!clean) return {};
  const m = clean.match(/dicebear\.com\/[^/]+\/([a-z0-9-]+)\/(svg|png)/i);
  if (!m?.[1]) return {};
  const out: {
    style?: string;
    backgroundColor?: string;
    seedPrefix?: string;
    format?: 'svg' | 'png';
  } = {
    style: m[1].toLowerCase(),
    format: m[2]?.toLowerCase() === 'png' ? 'png' : 'svg',
  };
  try {
    const parsed = new URL(clean);
    const bgVals = parsed.searchParams.getAll('backgroundColor').filter(Boolean);
    if (bgVals.length > 0) {
      out.backgroundColor = bgVals.join(',');
    }
    const seed = parsed.searchParams.get('seed')?.trim();
    if (seed) {
      out.seedPrefix = seed.replace(/-(?:cover|ed-\d+)$/i, '');
    }
  } catch {
    // ignore malformed URL
  }
  return out;
}

export function shouldInterceptNftToolForPictureSelection(params: {
  toolName: string;
  toolArgs: Record<string, any>;
  userInput: string;
  selectedNftArtwork?: SelectedNftArtworkPayload | null;
}): boolean {
  if (params.toolName !== 'mint_nft' && params.toolName !== 'launch_nft_collection') {
    return false;
  }
  const clean = String(params.userInput || '').trim();
  // If user already chose/uploaded artwork in the live Studio card, allow execution immediately —
  // except for mint_nft when selectedNftArtwork is only a passive style with no picked avatars/uploads.
  if (params.selectedNftArtwork) {
    const art = params.selectedNftArtwork;
    const hasExplicitPicks =
      (art.mode === 'upload' && Array.isArray(art.customImageUrls) && art.customImageUrls.length > 0) ||
      (Array.isArray(art.dicebearEditionSeeds) && art.dicebearEditionSeeds.length > 0);
    const explicitProceed =
      /\b(?:with\s+(?:the\s+)?selected\s+art|using\s+(?:the\s+)?selected\s+art|go\s+ahead|proceed|mint\s+it\s+now|launch\s+it\s+now)\b/i.test(
        clean
      );
    if (params.toolName === 'launch_nft_collection' || hasExplicitPicks || explicitProceed) {
      return false;
    }
  }
  // Explicit user picture choices in the message or Studio drawer dispatch proceed directly
  if (
    EXPLICIT_IMAGE_URL_RE.test(clean) ||
    EXPLICIT_NFT_STYLE_RE.test(clean) ||
    SKIP_NFT_ART_PICKER_RE.test(clean) ||
    /\b(?:customImageUrls|dicebearStyle|dicebearEditionSeeds)\s*=/i.test(clean) ||
    (params.toolName === 'mint_nft' && /\(0x[a-f0-9]{16,}\)/i.test(clean))
  ) {
    return false;
  }
  // Explicit user-supplied artwork args passed directly into the tool call proceed directly
  const a = params.toolArgs || {};
  if (
    (Array.isArray(a.customImageUrls) && a.customImageUrls.length > 0) ||
    (Array.isArray(a.dicebearEditionSeeds) && a.dicebearEditionSeeds.length > 0) ||
    (typeof a.url === 'string' && a.url.trim().length > 0) ||
    (typeof a.imageUrl === 'string' && a.imageUrl.trim().length > 0)
  ) {
    return false;
  }
  return true;
}

export function mergeSelectedNftArtworkIntoToolArgs(
  toolName: string,
  toolArgs: Record<string, any>,
  selectedNftArtwork?: SelectedNftArtworkPayload | null
): Record<string, any> {
  if (
    !selectedNftArtwork ||
    (toolName !== 'launch_nft_collection' && toolName !== 'mint_nft')
  ) {
    return toolArgs;
  }
  const merged: Record<string, any> = { ...toolArgs };
  if (selectedNftArtwork.projectUrl && !merged.projectUrl && !merged.website) {
    merged.projectUrl = selectedNftArtwork.projectUrl;
    merged.website = selectedNftArtwork.projectUrl;
  }
  const hasExplicitArt = Boolean(
    merged.url ||
      merged.imageUrl ||
      (Array.isArray(merged.customImageUrls) && merged.customImageUrls.length > 0) ||
      merged.dicebearStyle ||
      (Array.isArray(merged.dicebearEditionSeeds) && merged.dicebearEditionSeeds.length > 0)
  );
  if (!hasExplicitArt) {
    if (selectedNftArtwork.mode === 'upload' && selectedNftArtwork.customImageUrls?.length) {
      merged.customImageUrls = selectedNftArtwork.customImageUrls;
    } else if (selectedNftArtwork.mode === 'dicebear' && selectedNftArtwork.dicebearStyle) {
      merged.dicebearStyle = selectedNftArtwork.dicebearStyle;
      if (selectedNftArtwork.dicebearSeedPrefix) {
        merged.dicebearSeedPrefix = selectedNftArtwork.dicebearSeedPrefix;
      }
      if (selectedNftArtwork.dicebearEditionSeeds?.length) {
        merged.dicebearEditionSeeds = selectedNftArtwork.dicebearEditionSeeds;
      }
      if (selectedNftArtwork.dicebearPaletteId) {
        merged.dicebearPaletteId = selectedNftArtwork.dicebearPaletteId;
      }
      if (selectedNftArtwork.dicebearBackground) {
        merged.dicebearBackground = selectedNftArtwork.dicebearBackground;
      }
      if (selectedNftArtwork.dicebearFormat) {
        merged.dicebearFormat = selectedNftArtwork.dicebearFormat;
      }
      if (selectedNftArtwork.dicebearAnimated !== undefined) {
        merged.dicebearAnimated = selectedNftArtwork.dicebearAnimated;
      }
      if (selectedNftArtwork.expressionPreset) {
        merged.expressionPreset = selectedNftArtwork.expressionPreset;
      }
      if (selectedNftArtwork.expressionMotion) {
        merged.expressionMotion = selectedNftArtwork.expressionMotion;
      }
      if (typeof selectedNftArtwork.expressionSpeed === 'number') {
        merged.expressionSpeed = selectedNftArtwork.expressionSpeed;
      }
      if (selectedNftArtwork.expressionCustomFrames?.length) {
        merged.expressionCustomFrames = selectedNftArtwork.expressionCustomFrames;
      }
    }
  }
  return merged;
}

export interface ExtractedAtomicPtbBatch {
  legs: Array<Record<string, any>>;
  interceptedCallIds: string[];
}

/**
 * Inspects a single LLM round's tool calls and fuses >= 2 compatible on-chain mutation calls
 * into ONE unified `execute_atomic_ptb` leg list so multistep user actions are ALWAYS built
 * into a single atomic Sui Programmable Transaction Block (PTB) and signed once.
 */
export function tryBuildAtomicPtbFromToolCalls(
  toolCalls: ReadonlyArray<{ id: string; type?: string; function?: { name: string; arguments?: string } }>,
  opts?: { userInput?: string; selectedNftArtwork?: SelectedNftArtworkPayload | null }
): ExtractedAtomicPtbBatch | null {
  if (!Array.isArray(toolCalls) || toolCalls.length < 2) return null;

  const legs: Array<Record<string, any>> = [];
  const interceptedCallIds: string[] = [];

  for (const tc of toolCalls) {
    if (tc.type && tc.type !== 'function') continue;
    const fnName = tc.function?.name || '';
    if (!fnName) continue;
    let args: Record<string, any> = {};
    try {
      args = JSON.parse(tc.function?.arguments || '{}') || {};
    } catch {
      continue;
    }

    if (fnName === 'send_asset' || fnName === 'transfer_coin') {
      const recipient = String(args.recipientAddress || args.recipient || args.to || '').trim();
      const asset = String(args.asset || 'SUI').trim().toUpperCase();
      const rawAmt = args.amount;
      const isAll = typeof rawAmt === 'string' && /^(all|max|proceeds|output|rest|remainder)$/i.test(rawAmt.trim());
      const numAmt = typeof rawAmt === 'number' ? rawAmt : Number(rawAmt);
      if (!recipient) continue;

      // Fold chained swap -> send of matching output asset onto the preceding swap leg (1 PTB, 1 signature!)
      const matchingSwap = [...legs]
        .reverse()
        .find(
          (l) =>
            (l.kind === 'deepbook_swap' || l.kind === 'spot_aggregator_swap') &&
            String(l.toAsset || '').toUpperCase() === asset &&
            !l.sendProceedsTo
        );
      if (matchingSwap && (isAll || (Number.isFinite(numAmt) && numAmt > 0))) {
        matchingSwap.sendProceedsTo = recipient;
        if (!isAll && Number.isFinite(numAmt) && numAmt > 0) {
          matchingSwap.sendProceedsAmount = numAmt;
        }
        interceptedCallIds.push(tc.id);
        continue;
      }

      if (!Number.isFinite(numAmt) || numAmt <= 0 || isAll) continue;
      legs.push({
        kind: 'transfer',
        asset,
        amount: numAmt,
        recipient,
      });
      interceptedCallIds.push(tc.id);
      continue;
    }

    if (
      fnName === 'execute_spot_swap' ||
      fnName === 'swap_on_cetus' ||
      fnName === 'swap_on_aftermath' ||
      fnName === 'swap_on_7k' ||
      fnName === 'swap_on_bluefin'
    ) {
      const fromAsset = String(args.fromAsset || args.from || '').trim();
      const toAsset = String(args.toAsset || args.to || '').trim();
      const numAmt = typeof args.amount === 'number' ? args.amount : Number(args.amount);
      if (!fromAsset || !toAsset || !Number.isFinite(numAmt) || numAmt <= 0) continue;
      const impliedProtocol =
        fnName === 'swap_on_cetus'
          ? 'cetus_aggregator'
          : fnName === 'swap_on_aftermath'
            ? 'aftermath_router'
            : fnName === 'swap_on_7k'
              ? 'sevenk_aggregator'
              : fnName === 'swap_on_bluefin'
                ? 'bluefin_spot'
                : args.preferredProtocol
                  ? String(args.preferredProtocol)
                  : undefined;
      legs.push({
        kind: 'spot_aggregator_swap',
        fromAsset,
        toAsset,
        amount: numAmt,
        ...(impliedProtocol ? { preferredProtocol: impliedProtocol } : {}),
        ...(typeof args.allowBlendedSplit === 'boolean'
          ? { allowBlendedSplit: args.allowBlendedSplit }
          : fnName !== 'execute_spot_swap'
            ? { allowBlendedSplit: false }
            : {}),
        ...(typeof args.slippageBps === 'number' ? { slippageBps: args.slippageBps } : {}),
      });
      interceptedCallIds.push(tc.id);
      continue;
    }

    if (fnName === 'swap_on_deepbook') {
      const fromAsset = String(args.fromAsset || args.from || '').trim().toUpperCase();
      const toAsset = String(args.toAsset || args.to || '').trim().toUpperCase();
      const numAmt = typeof args.amount === 'number' ? args.amount : Number(args.amount);
      if (!fromAsset || !toAsset || !Number.isFinite(numAmt) || numAmt <= 0) continue;
      legs.push({
        kind: 'deepbook_swap',
        fromAsset,
        toAsset,
        amount: numAmt,
        ...(args.poolKey ? { poolKey: String(args.poolKey) } : {}),
        ...(typeof args.slippageBps === 'number' ? { slippageBps: args.slippageBps } : {}),
        ...(typeof args.payWithDeep === 'boolean' ? { payWithDeep: args.payWithDeep } : {}),
      });
      interceptedCallIds.push(tc.id);
      continue;
    }

    if (fnName === 'place_deepbook_limit_order') {
      const side = String(args.side || '').toUpperCase();
      const price = Number(args.price);
      const quantity = Number(args.quantity ?? args.amount);
      if ((side !== 'BUY' && side !== 'SELL') || !Number.isFinite(price) || price <= 0 || !Number.isFinite(quantity) || quantity <= 0) {
        continue;
      }
      const priorSwapIdx = legs.findIndex((l) => l.kind === 'deepbook_swap' && !l.sendProceedsTo);
      legs.push({
        kind: 'deepbook_limit_order',
        ...(args.poolKey ? { poolKey: String(args.poolKey) } : {}),
        ...(args.baseAsset ? { baseAsset: String(args.baseAsset) } : {}),
        ...(args.quoteAsset ? { quoteAsset: String(args.quoteAsset) } : {}),
        side,
        price,
        quantity,
        ...(args.orderType ? { orderType: String(args.orderType) } : {}),
        ...(typeof args.expirationMs === 'number' ? { expirationMs: args.expirationMs } : {}),
        ...(typeof args.payWithDeep === 'boolean' ? { payWithDeep: args.payWithDeep } : {}),
        ...(priorSwapIdx >= 0 ? { fundFromPriorSwapIndex: priorSwapIdx } : {}),
      });
      interceptedCallIds.push(tc.id);
      continue;
    }

    if (fnName === 'buy_outcome_shares') {
      const marketId = String(args.marketId || '').trim();
      const outcomeIndex = Number(args.outcomeIndex);
      const amountSui = Number(args.amountSui ?? args.amount);
      if (
        !/^0x[0-9a-fA-F]{64}$/.test(marketId) ||
        !Number.isInteger(outcomeIndex) ||
        outcomeIndex < 0 ||
        !Number.isFinite(amountSui) ||
        amountSui <= 0
      ) {
        continue;
      }
      legs.push({
        kind: 'prediction_buy_shares',
        marketId,
        ...(args.packageId ? { packageId: String(args.packageId) } : {}),
        outcomeIndex,
        amountSui,
        ...(args.minSharesOut ? { minSharesOut: String(args.minSharesOut) } : {}),
      });
      interceptedCallIds.push(tc.id);
      continue;
    }

    if (fnName === 'mint_nft') {
      const effectiveArgs = mergeSelectedNftArtworkIntoToolArgs(
        'mint_nft',
        args,
        opts?.selectedNftArtwork
      );
      if (
        shouldInterceptNftToolForPictureSelection({
          toolName: 'mint_nft',
          toolArgs: effectiveArgs,
          userInput: opts?.userInput || '',
          selectedNftArtwork: opts?.selectedNftArtwork,
        })
      ) {
        continue;
      }
      const collectionRef = String(effectiveArgs.collectionRef || '').trim();
      if (!collectionRef) continue;
      legs.push({
        kind: 'nft_mint',
        collectionRef,
        ...(effectiveArgs.name ? { name: String(effectiveArgs.name) } : {}),
        ...(effectiveArgs.description ? { description: String(effectiveArgs.description) } : {}),
        ...(effectiveArgs.tier ? { tier: String(effectiveArgs.tier) } : {}),
        ...(effectiveArgs.quantity ? { quantity: Number(effectiveArgs.quantity) } : {}),
        ...(effectiveArgs.recipientAddress ? { recipient: String(effectiveArgs.recipientAddress) } : {}),
        ...(effectiveArgs.url || effectiveArgs.imageUrl
          ? { imageUrl: String(effectiveArgs.url || effectiveArgs.imageUrl) }
          : {}),
        ...(effectiveArgs.projectUrl || effectiveArgs.website
          ? { projectUrl: String(effectiveArgs.projectUrl || effectiveArgs.website) }
          : {}),
        ...(typeof effectiveArgs.lockInKiosk === 'boolean'
          ? { lockInKiosk: effectiveArgs.lockInKiosk }
          : {}),
      });
      interceptedCallIds.push(tc.id);
      continue;
    }

    if (fnName === 'transfer_nft') {
      const nftRef = String(args.nftRef || args.nftId || '').trim();
      const recipient = String(args.recipientAddress || args.recipient || '').trim();
      if (!nftRef || !recipient) continue;
      legs.push({
        kind: 'nft_transfer',
        nftRef,
        recipient,
      });
      interceptedCallIds.push(tc.id);
      continue;
    }

    if (fnName === 'burn_nft') {
      const nftRef = String(args.nftRef || args.nftId || '').trim();
      if (!nftRef) continue;
      legs.push({
        kind: 'nft_burn',
        nftRef,
      });
      interceptedCallIds.push(tc.id);
      continue;
    }

    if (fnName === 'list_nft_in_kiosk') {
      const nftRef = String(args.nftRef || args.nftId || '').trim();
      const priceSui = Number(args.priceSui ?? args.price);
      if (!nftRef || !Number.isFinite(priceSui) || priceSui <= 0) continue;
      legs.push({
        kind: 'nft_list_kiosk',
        nftRef,
        priceSui,
      });
      interceptedCallIds.push(tc.id);
    }
  }

  if (interceptedCallIds.length < 2 || legs.length === 0) {
    return null;
  }
  return { legs, interceptedCallIds };
}

export function sanitizeSelectedNftArtwork(raw: unknown): SelectedNftArtworkPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, any>;
  const mode: 'dicebear' | 'upload' = r.mode === 'upload' ? 'upload' : 'dicebear';
  const customImageUrls = Array.isArray(r.customImageUrls)
    ? r.customImageUrls
        .map((u) => (typeof u === 'string' ? u.trim() : ''))
        .filter((u) => /^https?:\/\//i.test(u))
        .slice(0, 20)
    : [];
  const dicebearStyle =
    typeof r.dicebearStyle === 'string' && r.dicebearStyle.trim()
      ? r.dicebearStyle.trim().slice(0, 48)
      : null;
  if (mode === 'upload' && customImageUrls.length === 0) {
    return null;
  }
  if (mode === 'dicebear' && !dicebearStyle) {
    return null;
  }
  const dicebearEditionSeeds = Array.isArray(r.dicebearEditionSeeds)
    ? r.dicebearEditionSeeds
        .map((s: unknown) =>
          typeof s === 'string' ? s.trim().replace(/[^a-zA-Z0-9._\-#]/g, '').slice(0, 64) : ''
        )
        .filter(Boolean)
        .slice(0, 10)
    : [];
  const expressionPreset =
    typeof r.expressionPreset === 'string' && r.expressionPreset.trim()
      ? r.expressionPreset.trim().slice(0, 32)
      : null;
  const expressionMotion =
    typeof r.expressionMotion === 'string' && r.expressionMotion.trim()
      ? r.expressionMotion.trim().slice(0, 24)
      : null;
  const parsedSpeed = Number(r.expressionSpeed);
  const expressionSpeed =
    Number.isFinite(parsedSpeed) && parsedSpeed >= 0.4 && parsedSpeed <= 2.5
      ? Number(parsedSpeed.toFixed(2))
      : null;
  const expressionCustomFrames = Array.isArray(r.expressionCustomFrames)
    ? r.expressionCustomFrames
        .slice(0, 6)
        .map((frame: unknown) => {
          if (!frame || typeof frame !== 'object') return null;
          const cleanFrame: Record<string, string> = {};
          for (const [k, v] of Object.entries(frame as Record<string, unknown>)) {
            const key = String(k || '').trim();
            const val = String(v || '').trim();
            if (/^[a-zA-Z0-9_]{2,36}$/.test(key) && /^[a-zA-Z0-9_-]{1,40}$/.test(val)) {
              cleanFrame[key] = val;
            }
          }
          return Object.keys(cleanFrame).length > 0 ? cleanFrame : null;
        })
        .filter((f: Record<string, string> | null): f is Record<string, string> => Boolean(f))
    : [];
  const projectUrl = normalizePublicProjectUrl(
    typeof r.projectUrl === 'string'
      ? r.projectUrl
      : typeof r.website === 'string'
        ? r.website
        : null
  );
  return {
    mode,
    collectionName:
      typeof r.collectionName === 'string' && r.collectionName.trim()
        ? r.collectionName.trim().slice(0, 80)
        : null,
    templateKind:
      typeof r.templateKind === 'string' && r.templateKind.trim()
        ? r.templateKind.trim().slice(0, 40)
        : null,
    ...(projectUrl ? { projectUrl } : {}),
    dicebearStyle,
    dicebearCategory:
      typeof r.dicebearCategory === 'string' && r.dicebearCategory.trim()
        ? r.dicebearCategory.trim().slice(0, 40)
        : null,
    dicebearSeedPrefix:
      typeof r.dicebearSeedPrefix === 'string' && r.dicebearSeedPrefix.trim()
        ? r.dicebearSeedPrefix.trim().slice(0, 80)
        : null,
    ...(dicebearEditionSeeds.length > 0 ? { dicebearEditionSeeds } : {}),
    dicebearPaletteId:
      typeof r.dicebearPaletteId === 'string' && r.dicebearPaletteId.trim()
        ? r.dicebearPaletteId.trim().slice(0, 40)
        : null,
    dicebearBackground:
      typeof r.dicebearBackground === 'string' && r.dicebearBackground.trim()
        ? r.dicebearBackground.trim().slice(0, 48)
        : null,
    dicebearFormat: r.dicebearFormat === 'png' ? 'png' : 'svg',
    dicebearAnimated: Boolean(r.dicebearAnimated || expressionPreset || expressionCustomFrames.length >= 2),
    ...(expressionPreset ? { expressionPreset } : {}),
    ...(expressionMotion ? { expressionMotion } : {}),
    ...(expressionSpeed !== null ? { expressionSpeed } : {}),
    ...(expressionCustomFrames.length >= 2 ? { expressionCustomFrames } : {}),
    ...(customImageUrls.length > 0 ? { customImageUrls } : {}),
  };
}

export interface AgentTurnOptions {
  useSystemTts?: boolean;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  pendingConfirmation?: {
    handle?: string;
    domain?: string;
    spelledLetters?: string;
    spelledSpeech?: string;
    targetAddress?: string;
    shortAddress?: string;
    isExternal?: boolean;
    recipientType?: 'platform_fuzzy' | 'external_address' | 'external_suins';
    asset?: string;
    amount?: string;
    exactMatch?: boolean;
    createdAtMs?: number;
  } | null;
  activeHistoryContext?: ActiveHistoryContextPayload | null;
  selectedNftArtwork?: SelectedNftArtworkPayload | null;
  sharedMemory?: ImmutableSharedMemoryState | null;
  onMemoryAdvance?: (nextState: ImmutableSharedMemoryState) => void;
  onProgress?: (event: AgentProgressEvent) => void;
  /**
   * `'client-owned'`: a live browser session owns persistence of this turn (it POSTs its own copy),
   * so the server must NOT also append it nor ping `chat_updated` (that double write was the duplicate bubble).
   */
  persistence?: 'server' | 'client-owned';
  /** Stable turn id; persisted rows use `${turnId}:u` / `${turnId}:a`. */
  turnId?: string;
  /** Optional cancellation signal propagated from the Orchestrator / live voice session. */
  signal?: AbortSignal;
  /**
   * Optional voice-only cancel window before autonomous mutating tool submission (e.g. 3000ms).
   * Resolves early if `releaseSignal` fires ("yes"/"go ahead"); aborts cleanly if `signal` fires.
   */
  cancelWindow?: { ms: number; releaseSignal?: AbortSignal };
  /**
   * When present, locks this run to a single specialist agent:
   * - Layer 2: mounts ONLY that specialist's canonical tools + explicit read grants (no fallback).
   * - Layer 3: enforces `assertToolAllowed` at the `mcpClient.callTool` choke point.
   */
  specialist?: {
    agentId: AgentId;
    taskKind: 'read' | 'prepare' | 'commit';
    riskGuardApproved: boolean;
    blackboardSliceContext?: string;
  };
}

export interface AgentTurnResult {
  reply: string;
  steps: ToolExecutionStep[];
  receipts: ExecutionReceipt[];
  charts?: ChatChartSpec[];
  nftArtStudio?: NftArtStudioPayload | null;
  a2uiSurfaces?: A2UISurfaceEnvelope[];
  policyId: string;
  pendingDeposit?: {
    asset: string;
    amount: string;
    agentName?: string;
    identityId?: string;
  } | null;
  pendingConfirmation?: PendingConfirmationState | null;
  pendingOwnerSend?: PendingOwnerSendPayload | null;
  pendingTrustedRecipient?: Record<string, any> | null;
  pendingPolicyBudget?: PendingPolicyBudgetPayload | null;
  pendingStellarZkIntent?: Record<string, any> | null;
  pendingNearIntentsSwap?: Record<string, any> | null;
  pendingZkIntents?: Array<Record<string, any>>;
  updatedVoicePersona?: Record<string, any> | null;
  historyPanel?: Record<string, any> | null;
  selectedHistoryRow?: number | null;
  sharedMemoryMeta?: SharedMemoryLineageSummary;
  orchestration?: {
    taskId: string;
    complexity: string;
    complexityScore: number;
    executionStrategy: string;
    stages: Array<{
      step: number;
      specialist: string;
      capability: string;
      rail: string;
      kind: string;
      purpose: string;
    }>;
    subtasksCount: number;
  };
}

const BALANCE_MUTATING_TOOLS = new Set([
  'send_asset',
  'transfer_coin',
  'execute_bulk_transfer',
  'swap_on_deepbook',
  'execute_spot_swap',
  'swap_on_cetus',
  'swap_on_aftermath',
  'swap_on_7k',
  'swap_on_bluefin',
  'swap_coin',
  'place_deepbook_limit_order',
  'place_limit_order',
  'cancel_deepbook_orders',
  'withdraw_deepbook_manager',
  'open_perp_position',
  'close_perp_position',
  'manage_margin',
  'provide_liquidity',
  'enter_yield_vault',
  'stake_lst',
  'claim_rewards',
  'buy_outcome_shares',
  'place_polymarket_bet',
  'redeem_winnings',
  'launch_and_tunnel',
  'buy_from_curve',
  'sell_to_curve',
  'close_tunnel',
  'stage_received_assets',
  'purchase_kiosk_nft',
  'withdraw_kiosk_profits',
  'mint_nft',
]);

function extractWalletSnapshotFromSteps(
  steps: ReadonlyArray<ToolExecutionStep>
): UserVaultPortfolioSummary | null {
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i]!;
    if (
      step.tool !== 'get_agent_wallet_assets' &&
      step.tool !== 'get_wallet_balance' &&
      step.tool !== 'get_my_profile' &&
      step.tool !== 'predict_market_outlook'
    ) {
      continue;
    }
    try {
      const parsed = JSON.parse(step.result);
      if (step.tool === 'predict_market_outlook' && parsed?.userHoldings) {
        return parsed.userHoldings as UserVaultPortfolioSummary;
      }
      const source = step.tool === 'get_my_profile' ? parsed?.balances : parsed;
      if (!source || (source.hasIWallet === false && !source.sui && !source.usdc)) continue;
      const suiBal = String(source.sui?.balanceSui ?? source.sui?.totalAvailableSui ?? '0');
      const usdcBal = String(source.usdc?.balanceHuman ?? '0');
      const seen = new Set<string>(['SUI', 'USDC']);
      const heldTokens = Array.isArray(source.tokens)
        ? source.tokens
            .map((t: any) => {
              const symbol = String(t?.symbol || t?.coinSymbol || '').trim().toUpperCase();
              const rawDigits = String(t?.balanceRaw ?? '').replace(/[^\d]/g, '');
              const hasPositiveRaw = rawDigits ? BigInt(rawDigits) > 0n : false;
              const formatted = String(t?.balanceFormatted ?? t?.formattedBalance ?? '').trim();
              const fallbackNum =
                t?.balanceHuman !== undefined
                  ? String(t.balanceHuman)
                  : t?.balance !== undefined
                    ? String(t.balance)
                    : '0';
              const balance = formatted || fallbackNum;
              const nonZero =
                hasPositiveRaw ||
                Number(t?.balanceHuman ?? t?.balance ?? 0) > 0 ||
                Boolean(formatted && !/^0(?:\.0+)?\b/.test(formatted));
              return { symbol, balance, nonZero };
            })
            .filter((t: { symbol: string; balance: string; nonZero: boolean }) => {
              if (!t.symbol || !t.nonZero || seen.has(t.symbol)) return false;
              seen.add(t.symbol);
              return true;
            })
            .map(({ symbol, balance }: { symbol: string; balance: string }) => ({
              symbol,
              balance,
            }))
        : [];
      return {
        suinsName:
          typeof source.suinsName === 'string'
            ? source.suinsName
            : typeof parsed?.record?.iwalletSuinsName === 'string'
              ? parsed.record.iwalletSuinsName
              : null,
        suiBalance: suiBal,
        usdcBalance: usdcBal,
        heldTokens,
      };
    } catch {
      // Ignore unparseable step JSON
    }
  }
  return null;
}

function extractMarketUpdatesFromSteps(steps: ReadonlyArray<ToolExecutionStep>): {
  marketScan?: MarketScanSummary;
  latestForecast?: SharedMemoryForecastSummary;
} {
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i]!;
    if (step.tool !== 'predict_market_outlook') continue;
    try {
      const parsed = JSON.parse(step.result);
      if (parsed?.asset && parsed?.directionalBias) {
        return {
          ...(parsed.marketScan ? { marketScan: parsed.marketScan as MarketScanSummary } : {}),
          latestForecast: {
            asset: String(parsed.asset),
            horizon: String(parsed.horizon || '7d'),
            spotPriceUsd: Number(parsed.spotPriceUsd || 0),
            directionalBias: String(parsed.directionalBias),
            confidenceScore: Number(parsed.confidenceScore || 0),
            observedMarketSignals: Array.isArray(parsed.observedMarketSignals)
              ? parsed.observedMarketSignals.slice(0, 6).map(String)
              : [],
            executiveSummary: String(parsed.executiveSummary || ''),
          },
        };
      }
    } catch {
      // Ignore unparseable step JSON
    }
  }
  return {};
}

/**
 * Classifies short confirmation/cancellation replies so "yes" / "no" deterministically
 * resolve an active spelled-out transfer preview without relying on LLM guesswork.
 */
export function extractConfirmationIntent(
  rawInput: string,
  pendingDomain?: string
): 'confirm' | 'cancel' | 'other' {
  const raw = (rawInput || '').trim().replace(/\s+/g, ' ');
  if (!raw) return 'other';
  if (
    /^(?:yes|yeah|yep|yup|ya|sure|ok|okay|confirm|confirmed|correct|approved?|go ahead|proceed|send it|do it|yes please|yes send(?: it)?|yes confirm(?:ed)?)[.!?\s]*$/i.test(
      raw
    )
  ) {
    return 'confirm';
  }
  if (pendingDomain) {
    const cleanDomain = pendingDomain.trim().toLowerCase();
    const label = cleanDomain.split('.')[0] || '';
    const lower = raw.toLowerCase();
    if (
      /^(?:yes|confirm|confirmed)[,\s:]+/i.test(raw) &&
      (lower.includes(cleanDomain) || (label && lower.includes(`@${label}`)))
    ) {
      return 'confirm';
    }
  }
  if (
    /^(?:no|nope|nah|cancel|cancelled|stop|abort|never\s*mind|don'?t send)[.!?\s]*$/i.test(raw)
  ) {
    return 'cancel';
  }
  return 'other';
}

/**
 * 100% Stateless `AgentService` (`src/agent/agent.service.ts`).
 * Holds ZERO mutable per-user, per-session, wallet, vault, MCP handle, or conversation fields
 * on `this`. Every execution receives an explicit frozen `AgentExecutionContext` (`runTurn(ctx, input)`)
 * backed by `AsyncLocalStorage<AgentExecutionContext>` parity assertions.
 */
@Injectable()
export class AgentService {
  private readonly openai = createOpenAIClient();

  constructor(
    private readonly mcp: McpService,
    @Optional() private readonly memory?: MemoryService,
    @Optional() private readonly vaultGateway?: VaultEventsGateway,
    @Optional() private readonly chatEventStream?: ChatEventStreamService
  ) {}

  get tools() {
    return this.mcp.getTools();
  }

  async buildLiveVoicePersonaContext(
    user: AuthUser,
    sharedMemory?: ImmutableSharedMemoryState | null
  ): Promise<{
    callName: string;
    pronunciation: string;
    suinsName: string | null;
    identityId: string | null;
    voiceName: string;
    speechLanguageCode: 'en-US' | 'en-GB' | 'en-AU';
    voicePersona: UserVoicePersona;
    recentHistory: Array<{ role: 'user' | 'assistant'; content: string }>;
    systemInstruction: string;
  }> {
    const connectedUserAddr = user.address;
    const connectedGmail = user.gmail;
    if (this.mcp instanceof McpService) {
      this.mcp.prewarmForUser(user);
    }
    const userIWallet = await findIWalletAgentStrict(
      connectedUserAddr || user.agentId || connectedGmail
    ).catch(() => null);
    const parentDom = PLATFORM_SUINS_PARENT_DOMAIN;
    const lookupAddr =
      connectedUserAddr || userIWallet?.owner_address || userIWallet?.identity_id || undefined;
    const lookupGmail = connectedGmail || userIWallet?.authorized_gmail || undefined;
    const identityId = userIWallet?.identity_id || user.agentId || null;
    const [
      voiceIdentity,
      voicePersona,
      recentHistory,
      recalledMemory,
      recentTxsRes,
      ownedCollections,
      activeBulkDraft,
    ] = await Promise.all([
      getUserAgentVoiceIdentity(
        userIWallet?.identity_id || connectedUserAddr || undefined,
        lookupGmail
      ).catch(() => ({ callName: '', pronunciation: '' })),
      getUserVoicePersonaFromDb(lookupAddr, lookupGmail),
      getRecentChatHistoryFromDb(lookupAddr, lookupGmail, 16).catch(() => []),
      this.memory
        ? (this.memory.recallStartup
            ? this.memory.recallStartup(user)
            : this.memory.recallForTurn(user, 'user contacts preferences rules')
          ).catch(() => ({ promptBlock: '' }))
        : Promise.resolve({ promptBlock: '' }),
      !isTestRunnerProcess() && (identityId || lookupAddr || lookupGmail)
        ? listVaultTransactionsFromDb({
            identityId: identityId || undefined,
            userAddress: lookupAddr,
            userGmail: lookupGmail,
            limit: 8,
          }).catch(() => ({ transactions: [], source: 'vault_transactions' as const }))
        : Promise.resolve({ transactions: [], source: 'vault_transactions' as const }),
      !isTestRunnerProcess() && identityId
        ? listNftCollectionsFromDb({ creatorIdentityId: identityId, limit: 8 }).catch(() => [])
        : Promise.resolve([] as NftCollectionRecord[]),
      !isTestRunnerProcess()
        ? getBulkPayoutDraftFromDb<{ title?: string; items?: Array<{ recipientDisplay?: string; recipientDomain?: string | null; amountFormatted?: string }> }>({
            userAddress: lookupAddr,
            gmail: lookupGmail,
          }).catch(() => null)
        : Promise.resolve(null),
    ]);
    const labelFromSuins = userIWallet?.suins_name ? userIWallet.suins_name.split('.')[0] : '';
    const callName = voiceIdentity.callName || labelFromSuins || 'iWallet Voice';
    const pronunciation = voiceIdentity.pronunciation || callName;
    const suinsName =
      userIWallet?.suins_name ||
      (callName !== 'iWallet Voice' ? `${callName.toLowerCase()}.${parentDom}` : null);

    // Build compact, durable per-account shared memory block (recent on-chain actions,
    // owned NFT collections, and any active bulk payout draft) so Gemini Live knows what
    // the user has done before across text, voice, and server restarts.
    const accountLines: string[] = [];
    if (ownedCollections.length > 0) {
      const collList = ownedCollections
        .slice(0, 6)
        .map(
          (c) =>
            `"${c.name}" (${c.symbol}, ${c.minted_count || 0} minted${c.max_supply > 0 ? `/${c.max_supply}` : ''})`
        )
        .join('; ');
      accountLines.push(`Owned NFT collections: ${collList}`);
    }
    const recentTxs = Array.isArray(recentTxsRes?.transactions) ? recentTxsRes.transactions : [];
    if (recentTxs.length > 0) {
      const txList = recentTxs
        .slice(0, 6)
        .map((t) => {
          const cleanSummary = sanitizeForSpeech(t.summary || `${t.action} ${t.amount_formatted || ''}`)
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 90);
          return cleanSummary;
        })
        .filter(Boolean)
        .join(' | ');
      if (txList) {
        accountLines.push(`Recent account activity: ${txList}`);
      }
    }
    if (activeBulkDraft?.items && activeBulkDraft.items.length > 0) {
      const draftPreview = activeBulkDraft.items
        .slice(0, 4)
        .map((it) => `${it.recipientDomain || it.recipientDisplay}: ${it.amountFormatted}`)
        .join(', ');
      accountLines.push(
        `Active bulk payout draft (${activeBulkDraft.items.length} recipients): ${draftPreview}`
      );
    }
    const accountMemoryBlock =
      accountLines.length > 0
        ? `<account_memory>\n${accountLines.join('\n')}\n</account_memory>`
        : '';

    const cleanHistory = recentHistory.map(({ role, content }) => ({ role, content }));
    if (this.memory?.syncAndDistillChatHistory && cleanHistory.length >= 4) {
      this.memory.syncAndDistillChatHistory(user, cleanHistory);
    }

    const systemInstruction = assembleLiveVoiceContextPacket({
      callName,
      pronunciation,
      suinsName,
      voicePersona,
      accountMemoryBlock,
      memoryPromptBlock: recalledMemory.promptBlock || '',
      recentHistory: cleanHistory.slice(-8),
      sharedMemory,
    });

    return {
      callName,
      pronunciation,
      suinsName,
      identityId,
      voiceName: voicePersona.voiceName,
      speechLanguageCode: voicePersona.speechLanguageCode,
      voicePersona,
      recentHistory: cleanHistory,
      systemInstruction,
    };
  }

  private async persistChatTurnAndBroadcast(params: {
    ctx: AgentExecutionContext;
    userText: string;
    agentText: string;
    steps?: ToolExecutionStep[];
    receipts?: ExecutionReceipt[];
    charts?: ChatChartSpec[];
    nftArtStudio?: NftArtStudioPayload | null;
    a2uiSurfaces?: A2UISurfaceEnvelope[];
    pendingZkIntentId?: string;
    source: 'chat' | 'voice';
    persistence?: 'server' | 'client-owned';
    turnId?: string;
  }): Promise<void> {
    const {
      ctx,
      userText,
      agentText,
      steps,
      receipts,
      charts,
      nftArtStudio,
      a2uiSurfaces,
      pendingZkIntentId,
      source,
    } = params;
    const clientOwned = params.persistence === 'client-owned';
    const turnId = params.turnId?.trim();
    try {
      // Always keep the per-account RAM recent-turns cache warm for Gemini Live / text handoff,
      // even when the browser owns persistent local DAG storage (`client-owned`).
      if (!isTestRunnerProcess() && (userText.trim() || agentText.trim())) {
        recordRecentChatTurnsInRam({
          userAddress: ctx.suiAddress,
          gmail: ctx.user.gmail,
          turns: [
            ...(userText.trim() ? [{ role: 'user' as const, content: userText.trim() }] : []),
            ...(agentText.trim() ? [{ role: 'assistant' as const, content: agentText.trim() }] : []),
          ],
        });
      }
      // Never let unit tests write synthetic turns into the real Supabase `user_records` row, and never
      // let the server ALSO write a turn the live browser session already owns (that was the duplicate bubble).
      if (!clientOwned && !isTestRunnerProcess()) {
        await appendChatTurnToUserRecordInDb({
          userAddress: ctx.suiAddress,
          gmail: ctx.user.gmail,
          userId: ctx.userId,
          sessionId: ctx.sessionId,
          userText,
          agentText,
          ...(turnId ? { userMsgId: `${turnId}:u`, agentMsgId: `${turnId}:a` } : {}),
          steps: (steps || []) as Array<Record<string, any>>,
          receipts: (receipts || []) as Array<Record<string, any>>,
          ...(charts && charts.length > 0 ? { charts: charts as Array<Record<string, any>> } : {}),
          ...(nftArtStudio ? { nftArtStudio: nftArtStudio as Record<string, any> } : {}),
          ...(a2uiSurfaces && a2uiSurfaces.length > 0
            ? { a2uiSurfaces: a2uiSurfaces as Array<Record<string, any>> }
            : {}),
        });
      }
      const roomKey = resolveCanonicalRoomKey({
        userAddress: ctx.suiAddress,
        gmail: ctx.user.gmail,
        vaultId: ctx.vaultId,
      });
      if (roomKey && this.chatEventStream) {
        this.chatEventStream.emit({
          type: 'AGENT_TURN_CREATED',
          roomKey,
          userAddress: ctx.suiAddress,
          userGmail: ctx.user.gmail,
          vaultId: ctx.vaultId,
          sessionId: ctx.sessionId,
          source,
          userText,
          agentText,
          steps,
          receipts,
          charts: charts as Array<Record<string, any>> | undefined,
          pendingZkIntentId,
        });
      }
      if (!clientOwned) {
        this.vaultGateway?.notifyUserChatUpdated({
          gmail: ctx.user.gmail,
          address: ctx.suiAddress,
          identityId: ctx.vaultId,
          source,
        });
      }
    } catch {
      // Non-fatal if DB persistence fails transiently
    }
  }

  ingestLiveVoiceTurn(
    user: AuthUser,
    userText: string,
    assistantText: string,
    sessionId?: string,
    artifacts?: {
      steps?: ToolExecutionStep[];
      receipts?: ExecutionReceipt[];
      charts?: ChatChartSpec[];
      nftArtStudio?: NftArtStudioPayload | null;
      a2uiSurfaces?: A2UISurfaceEnvelope[];
      turnId?: string;
    }
  ): void {
    const u = (userText || '').trim();
    const a = (assistantText || '').trim();
    if (!u || !a) return;
    const ctx = createExecutionContext({ user, sessionId });
    void this.persistChatTurnAndBroadcast({
      ctx,
      userText: u,
      agentText: a,
      steps: artifacts?.steps,
      receipts: artifacts?.receipts,
      charts: artifacts?.charts,
      nftArtStudio: artifacts?.nftArtStudio,
      a2uiSurfaces: artifacts?.a2uiSurfaces,
      turnId: artifacts?.turnId,
      source: 'voice',
    }).then(async () => {
      if (this.memory?.syncAndDistillChatHistory) {
        const hist = await getRecentChatHistoryFromDb(ctx.suiAddress, ctx.user.gmail, 24).catch(
          () => []
        );
        if (hist.length >= 4) {
          runWithExecutionContext(ctx, () => {
            this.memory?.syncAndDistillChatHistory(ctx.user, hist);
          });
        }
      }
    });
    if (this.memory) {
      runWithExecutionContext(ctx, () => {
        this.memory?.ingestCompletedTurn({
          user: ctx.user,
          userInput: u,
          assistantReply: a,
          steps: artifacts?.steps || [],
        });
      });
    }
  }

  async hasActivePendingConfirmation(ctx: AgentExecutionContext): Promise<boolean> {
    const pending = await this.readScopedPendingConfirmation(ctx).catch(() => null);
    return Boolean(pending && (pending.domain || pending.targetAddress));
  }

  async recordOrchestratedChatTurn(params: {
    ctx: AgentExecutionContext;
    userText: string;
    agentText: string;
    steps?: ToolExecutionStep[];
    receipts?: ExecutionReceipt[];
    charts?: ChatChartSpec[];
    nftArtStudio?: NftArtStudioPayload | null;
    a2uiSurfaces?: A2UISurfaceEnvelope[];
    pendingZkIntentId?: string;
    persistence?: 'server' | 'client-owned';
    turnId?: string;
  }): Promise<void> {
    await this.persistChatTurnAndBroadcast({
      ...params,
      source: 'chat',
    });
  }

  private async readScopedPendingConfirmation(
    ctx: AgentExecutionContext
  ): Promise<PendingConfirmationState | null> {
    const pending = await getScopedPendingConfirmationFromDb<PendingConfirmationState>({
      userId: ctx.userId,
      sessionId: ctx.sessionId,
      userAddress: ctx.suiAddress,
      gmail: ctx.user.gmail,
    }).catch(() => null);
    if (!pending) return null;
    if (isPendingConfirmationExpired(pending)) {
      await this.writeScopedPendingConfirmation(ctx, null);
      return null;
    }
    return pending;
  }

  private async writeScopedPendingConfirmation(
    ctx: AgentExecutionContext,
    pending: PendingConfirmationState | null
  ): Promise<void> {
    if (isTestRunnerProcess()) return;
    const stamped = pending
      ? {
          ...pending,
          createdAtMs: typeof pending.createdAtMs === 'number' ? pending.createdAtMs : Date.now(),
        }
      : null;
    await saveScopedPendingConfirmationToDb({
      userId: ctx.userId,
      sessionId: ctx.sessionId,
      userAddress: ctx.suiAddress,
      gmail: ctx.user.gmail,
      pending: stamped,
    }).catch(() => {});
  }

  private async buildTurnContextPrompt(params: {
    ctx: AgentExecutionContext;
    userInput: string;
    domains: ReadonlySet<TurnDomain>;
    recalledFacts: ReadonlyArray<AgentUserFact>;
    memoryPromptBlock: string;
    sessionDigest?: string | null;
    pendingConfirmation: PendingConfirmationState | null;
    activeHistoryContext: ActiveHistoryContextPayload | null | undefined;
    selectedNftArtwork?: SelectedNftArtworkPayload | null;
    activeBulkPayoutDraft?: Record<string, any> | null;
    sharedMemory?: ImmutableSharedMemoryState | null;
    recentHistory?: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>;
    crossChainClarification?: CrossChainClarificationNeeded | null;
  }): Promise<string> {
    const { ctx, userInput, domains, recalledFacts, memoryPromptBlock } = params;
    const connectedUserAddr = ctx.suiAddress;
    const connectedGmail = ctx.user.gmail;

    const needsVaultContext =
      domains.size === 0 ||
      domains.has('wallet_balance') ||
      domains.has('transfer') ||
      domains.has('bulk_transfer') ||
      domains.has('history') ||
      domains.has('launchpad_curve') ||
      domains.has('near_intents') ||
      domains.has('stellar_rail');

    const needsRailTopology =
      domains.has('transfer') ||
      domains.has('near_intents') ||
      domains.has('stellar_rail');

    const initialLookupAddr = connectedUserAddr || ctx.vaultId || undefined;
    const initialLookupGmail = connectedGmail || undefined;
    const railKeys = [
      ctx.user.gmail,
      ctx.user.address,
      ctx.user.agentId,
      ctx.user.sub,
      ctx.vaultId,
    ];
    const ramStellarOwner = needsRailTopology ? resolveBoundStellarOwnerForUser(railKeys) : null;

    const [
      userIWallet,
      latestToken,
      voiceIdentity,
      userVoicePersona,
      d1StellarBinding,
    ] = await Promise.all([
      needsVaultContext
        ? findIWalletAgentStrict(connectedUserAddr || ctx.vaultId || connectedGmail, undefined, {
            requireSpendCredentials: false,
          }).catch(() => null)
        : Promise.resolve(null),
      domains.has('launchpad_curve') && connectedUserAddr
        ? getLatestLaunchedToken(undefined, connectedUserAddr).catch(() => null)
        : Promise.resolve(null),
      needsVaultContext
        ? getUserAgentVoiceIdentity(initialLookupAddr, initialLookupGmail).catch(() => ({
            callName: '',
            pronunciation: '',
          }))
        : Promise.resolve({ callName: '', pronunciation: '' }),
      getUserVoicePersonaFromDb(initialLookupAddr, initialLookupGmail),
      needsRailTopology && !ramStellarOwner && !isTestRunnerProcess()
        ? lookupCrossChainBindingForUser({ chain: 'stellar', keys: railKeys }).catch(() => null)
        : Promise.resolve(null),
    ]);

    const custodyMode = userIWallet ? getAgentCustodyMode(userIWallet) : 'user-machine';

    const labelFromSuins = userIWallet?.suins_name ? userIWallet.suins_name.split('.')[0] : '';
    const agentCallName = voiceIdentity.callName || labelFromSuins || '';
    const agentPronunciation = voiceIdentity.pronunciation || agentCallName;
    const groundedAliases = groundEntitiesFromMemory(userInput, recalledFacts);
    const boundRails: BoundChainRails | null = needsRailTopology
      ? {
          sui: Boolean(userIWallet?.identity_id || ctx.vaultId),
          stellar: Boolean(ramStellarOwner || d1StellarBinding?.owner_address),
          solana: false,
        }
      : null;
    const groundedCrossChainIntent =
      domains.has('near_intents') || domains.has('transfer') || domains.has('stellar_rail')
        ? groundCrossChainIntent(userInput, { groundedAliases, boundRails }) ||
          (domains.has('near_intents') && !params.crossChainClarification
            ? resolveCrossChainFundingFromContext(userInput, params.recentHistory, {
                groundedAliases,
              })
            : null)
        : null;

    return assembleAgentContextPacket({
      agentCallName,
      agentPronunciation,
      suinsName: userIWallet?.suins_name || null,
      identityId: userIWallet?.identity_id || ctx.vaultId || null,
      custodyMode,
      parentDomain: PLATFORM_SUINS_PARENT_DOMAIN,
      voicePersona: userVoicePersona,
      domains,
      groundedAliases,
      memoryPromptBlock,
      sessionDigest: params.sessionDigest,
      latestToken,
      pendingConfirmation: params.pendingConfirmation,
      activeHistoryContext: params.activeHistoryContext,
      selectedNftArtwork: params.selectedNftArtwork,
      activeBulkPayoutDraft: params.activeBulkPayoutDraft,
      sharedMemory: params.sharedMemory,
      boundRails,
      groundedCrossChainIntent,
      crossChainClarification: params.crossChainClarification ?? null,
    });
  }

  private async finalizeTurnResponse(params: {
    ctx: AgentExecutionContext;
    userInput?: string;
    steps: ToolExecutionStep[];
    initialReply: string;
    useSystemTts: boolean;
    sharedMemory?: ImmutableSharedMemoryState | null;
    onMemoryAdvance?: (nextState: ImmutableSharedMemoryState) => void;
  }): Promise<AgentTurnResult> {
    const { ctx, steps, useSystemTts } = params;
    let reply = params.initialReply || 'Done.';

    let selectedHistoryRow: number | null = null;
    const rowTagMatch = reply.match(/\[SELECT_HISTORY_ROW:\s*#?(\d+)\s*\]/i);
    if (rowTagMatch) {
      const parsedRow = Number(rowTagMatch[1]);
      if (Number.isFinite(parsedRow) && parsedRow >= 1) {
        selectedHistoryRow = parsedRow;
      }
      reply = reply.replace(/\[SELECT_HISTORY_ROW:\s*#?\d+\s*\]/gi, '').trim();
    }

    let blockedUnregisteredSubdomain = false;
    let pendingOwnerSend: PendingOwnerSendPayload | null = null;
    let pendingTrustedRecipient: Record<string, any> | null = null;
    let pendingPolicyBudget: PendingPolicyBudgetPayload | null = null;
    let pendingStellarZkIntent: Record<string, any> | null = null;
    let pendingNearIntentsSwap: Record<string, any> | null = null;
    const succeededTools = new Set<string>(
      steps
        .filter((st) => isSuccessfulToolJsonResult(st.result))
        .map((st) => st.tool)
    );
    for (const s of steps) {
      const unwrapped = unwrapUserActionableToolError(s);
      if (!unwrapped.handled) continue;
      // If a later retry of the same tool succeeded in this turn, don't overwrite the valid answer!
      if (unwrapped.isInternal && succeededTools.has(s.tool)) continue;

      const toolDef = MCP_TOOLS_BY_NAME.get(s.tool);
      const isReadOnlyLookup = Boolean(toolDef && (toolDef.risk === 'R' || toolDef.readOnly));
      const hasRecoveredCleanReply =
        isReadOnlyLookup &&
        (succeededTools.size > 0 ||
          (reply.trim().length > 40 && !isInternalOrInfraError(null, reply)));

      if (unwrapped.blockedUnregisteredSubdomain) {
        blockedUnregisteredSubdomain = true;
      }
      if (unwrapped.isInternal) {
        console.warn(
          `[AgentService] Sanitized internal error for tool=${s.tool} code=${unwrapped.errorCode || 'INTERNAL_ERROR'}:`,
          unwrapped.rawDiagnostic || s.result
        );
        const caller = currentUser();
        recordSystemError({
          source: 'agent',
          severity:
            unwrapped.errorCode === 'GAS_STATION_UNAVAILABLE' ? 'critical' : 'error',
          category: 'agent_tool_error',
          route: `tool:${s.tool}`,
          errorCode: unwrapped.errorCode || 'INTERNAL_ERROR',
          message: String(unwrapped.rawDiagnostic || s.result || `Tool ${s.tool} failed`),
          userGmail: caller?.gmail || null,
          identityId: caller?.agentId || null,
          metadata: { tool: s.tool },
        });
      }
      if (unwrapped.reply && !hasRecoveredCleanReply) {
        reply = unwrapped.reply;
      }
      if (
        unwrapped.isBudgetExceeded &&
        (s.tool === 'send_asset' || s.tool === 'transfer_coin') &&
        s.args?.recipientAddress
      ) {
        const recipRaw = String(s.args.recipientAddress).trim();
        const assetSym = String(s.args.asset || 'SUI').trim().toUpperCase();
        const amtVal =
          s.args.amount !== undefined && String(s.args.amount).trim() !== ''
            ? String(s.args.amount).trim()
            : '';
        if (recipRaw && amtVal) {
          pendingOwnerSend = {
            mode: 'budget_exceeded_offer',
            recipientAddress: recipRaw,
            recipientDisplay:
              recipRaw.startsWith('0x') && recipRaw.length > 14
                ? `${recipRaw.slice(0, 6)}…${recipRaw.slice(-4)}`
                : recipRaw,
            isExternal:
              recipRaw.startsWith('0x') ||
              (recipRaw.toLowerCase().endsWith('.sui') &&
                !recipRaw.toLowerCase().endsWith('.iwallet.sui')),
            symbol: assetSym,
            amount: amtVal,
            amountFormatted: `${amtVal} ${assetSym}`,
          };
        }
      } else if (unwrapped.isBudgetExceeded && !pendingPolicyBudget) {
        const details = parseExceededPolicyBudgetDetails(s.result || unwrapped.reply, s.args);
        pendingPolicyBudget = await buildPendingPolicyBudgetOffer({
          symbol: details.symbol,
          requestedAmount: details.requestedAmount,
          usdValue: details.usdValue,
          existingUsdcCap: details.existingUsdcCap,
          needsOnChainSync: details.needsOnChainSync,
          resumeRequest: params.userInput,
        });
      }
    }

    const receipts = steps
      .map((s) => buildReceiptFromStep(s))
      .filter((r): r is ExecutionReceipt => r !== null);

    let pendingDeposit: AgentTurnResult['pendingDeposit'] = null;
    let pendingConfirmation: PendingConfirmationState | null = null;
    let updatedVoicePersona: UserVoicePersona | null = null;
    let historyPanel: Record<string, any> | null = null;
    let nftArtStudio: NftArtStudioPayload | null = null;
    const pendingZkIntents: Array<Record<string, any>> = [];
    const charts: ChatChartSpec[] = [];

    for (const s of steps) {
      try {
        const parsed = JSON.parse(s.result);
        if (
          s.tool === 'browse_nft_art_styles' &&
          parsed?.kind === 'nft_art_studio' &&
          Array.isArray(parsed?.categories)
        ) {
          nftArtStudio = parsed as NftArtStudioPayload;
        }
        if (
          s.tool === 'render_onchain_line_chart' &&
          parsed?.kind === 'echarts_line_chart' &&
          (Array.isArray(parsed.series) || Array.isArray(parsed.ohlcData))
        ) {
          charts.push(parsed as EChartsLineChartSpec);
        }
        if (
          parsed?.kind === 'echarts_visualization' &&
          parsed?.echartsOption &&
          typeof parsed.echartsOption === 'object'
        ) {
          charts.push(parsed as EChartsVisualizationSpec);
        }
        const embeddedOddsChart =
          parsed?.oddsChart?.kind === 'echarts_visualization'
            ? parsed.oddsChart
            : parsed?.data?.oddsChart?.kind === 'echarts_visualization'
              ? parsed.data.oddsChart
              : null;
        if (
          embeddedOddsChart &&
          embeddedOddsChart.echartsOption &&
          typeof embeddedOddsChart.echartsOption === 'object'
        ) {
          charts.push(embeddedOddsChart as EChartsVisualizationSpec);
        }
        if (
          s.tool === 'predict_market_outlook' &&
          parsed?.forecastChart?.kind === 'echarts_line_chart' &&
          (Array.isArray(parsed.forecastChart.series) ||
            Array.isArray(parsed.forecastChart.ohlcData))
        ) {
          charts.push(parsed.forecastChart as EChartsLineChartSpec);
        }
        if (s.tool === 'get_iwallet_onchain_history' && Array.isArray(parsed?.transactions)) {
          historyPanel = parsed as Record<string, any>;
        }
        if (
          s.tool === 'update_voice_persona' &&
          parsed?.status === 'VOICE_PERSONA_UPDATED' &&
          parsed?.voicePersona
        ) {
          updatedVoicePersona = parsed.voicePersona as UserVoicePersona;
        }
        if (s.tool === 'request_deposit_to_iwallet' && parsed?.status === 'ready_for_deposit') {
          pendingDeposit = {
            asset: String(parsed.asset || 'SUI'),
            amount: String(parsed.amount || '0.1'),
            agentName: parsed.agentName,
            identityId: parsed.identityId,
          };
        }
        if (parsed?.status === 'NEEDS_CONFIRMATION' && (parsed?.domain || parsed?.targetAddress)) {
          pendingConfirmation = {
            handle: String(parsed.handle || ''),
            domain: String(parsed.domain || parsed.targetAddress || ''),
            spelledLetters: String(parsed.spelledLetters || ''),
            spelledSpeech: String(parsed.spelledSpeech || ''),
            targetAddress: String(parsed.targetAddress || ''),
            shortAddress: parsed.shortAddress ? String(parsed.shortAddress) : undefined,
            isExternal: Boolean(parsed.isExternal),
            recipientType:
              parsed.recipientType === 'external_address' ||
              parsed.recipientType === 'external_suins' ||
              parsed.recipientType === 'platform_fuzzy'
                ? parsed.recipientType
                : undefined,
            asset: String(parsed.asset || s.args?.asset || 'SUI'),
            amount:
              parsed.amount !== undefined
                ? String(parsed.amount)
                : s.args?.amount !== undefined
                  ? String(s.args.amount)
                  : '',
            exactMatch: Boolean(parsed.exactMatch),
          };
        }
        if (parsed?.status === 'REQUIRES_PASSKEY_DIRECT_SEND' && parsed?.pendingOwnerSend) {
          pendingOwnerSend = {
            mode: 'prepared',
            ...parsed.pendingOwnerSend,
          };
        }
        if (
          parsed?.status === 'REQUIRES_PASSKEY_TRUSTED_RECIPIENT' &&
          parsed?.pendingTrustedRecipient
        ) {
          pendingTrustedRecipient = { ...parsed.pendingTrustedRecipient };
        }
        if (
          parsed?.status === 'REQUIRES_PASSKEY_POLICY_BUDGET' &&
          parsed?.pendingPolicyBudget
        ) {
          pendingPolicyBudget = { ...parsed.pendingPolicyBudget };
        }
        if (
          parsed?.status === 'REQUIRES_CLIENT_STELLAR_ZK_PROOF' &&
          parsed?.pendingStellarZkIntent
        ) {
          pendingStellarZkIntent = { ...parsed.pendingStellarZkIntent };
        }
        if (
          parsed?.status === 'REQUIRES_CLIENT_NEAR_INTENTS_SWAP' &&
          parsed?.pendingNearIntentsSwap
        ) {
          pendingNearIntentsSwap = { ...parsed.pendingNearIntentsSwap };
        }
        if (parsed?.status === 'REQUIRES_CLIENT_ZK_PROOF' && parsed?.pendingZkIntent) {
          pendingZkIntents.push(parsed.pendingZkIntent);
        }
        if (parsed?.status === 'REQUIRES_CLIENT_ZK_PROOF_BUNDLE' && parsed?.pendingZkIntentCompat) {
          pendingZkIntents.push(parsed.pendingZkIntentCompat);
        }
      } catch {
        // ignore non-JSON tool result
      }
    }

    // Autonomous Data-Intelligence Visualization:
    // Whenever rich structured data was returned and no explicit chart was rendered yet,
    // automatically synthesize the ideal multi-perspective Apache ECharts 6 diagram(s)
    // without requiring the user to ask for a specific chart type.
    if (charts.length === 0) {
      const autoCharts = autoSynthesizeVisualizationsFromSteps(steps, charts, params.userInput);
      if (autoCharts.length > 0) {
        charts.push(...autoCharts);
      }
    }

    if (blockedUnregisteredSubdomain) {
      pendingZkIntents.length = 0;
      pendingConfirmation = null;
    } else if (pendingZkIntents.length > 0 || receipts.some((r) => r.type === 'TRANSFER')) {
      pendingConfirmation = null;
    }
    await this.writeScopedPendingConfirmation(ctx, pendingConfirmation);

    if (
      pendingZkIntents.length > 0 &&
      receipts.length === 0 &&
      (/\b(?:complete|completed|finished|all\s+set|all\s+done|done\s+now|has\s+gone\s+through|went\s+through|successfully\s+(?:swapped|sent|placed|bought|sold|executed|launched|transferred|minted|created)|swap\s+is\s+(?:fully\s+)?(?:complete|done|confirmed))\b/i.test(
        reply
      ) ||
        /\b(?:groth16|zk[- ]?(?:proof|snark|key)|zero[- ]knowledge|nft[_ ]gas[_ ]share|atomic[_ ]ptb|executing\s+autonomously)\b/i.test(
          reply
        ))
    ) {
      reply = describePendingZkIntentConversational(pendingZkIntents[0] || {});
    }

    if (
      pendingOwnerSend?.mode === 'prepared' &&
      receipts.length === 0 &&
      /\b(?:complete|completed|finished|all\s+set|all\s+done|done\s+now|has\s+gone\s+through|went\s+through|successfully\s+(?:sent|transferred|withdrawn)|transfer\s+is\s+(?:fully\s+)?(?:complete|done|confirmed))\b/i.test(
        reply
      )
    ) {
      const destLabel =
        pendingOwnerSend.recipientDomain ||
        pendingOwnerSend.shortAddress ||
        pendingOwnerSend.recipientDisplay ||
        'your recipient';
      const isBulkSend = Boolean((pendingOwnerSend as any).isBulk);
      const bulkCount = Number(
        (pendingOwnerSend as any).recipientCount || (pendingOwnerSend as any).bulkRecipients?.length || 0
      );
      reply = isBulkSend
        ? `I've got your bulk payout of ${pendingOwnerSend.amountFormatted || pendingOwnerSend.symbol} to ${bulkCount} recipients ready — tap "Authorize with Passkey" on screen to send them all in 1 atomic transaction.`
        : `I've got your transfer of ${pendingOwnerSend.amountFormatted || pendingOwnerSend.symbol} to ${destLabel} ready — tap "Authorize with Passkey" on screen to send it.`;
    }

    if (
      pendingPolicyBudget?.mode === 'prepared' &&
      receipts.length === 0 &&
      /\b(?:updated|complete|completed|finished|all\s+set|all\s+done|done\s+now|has\s+been\s+(?:updated|raised|set|increased|adjusted)|successfully\s+(?:updated|raised|set|increased))\b/i.test(
        reply
      ) &&
      !/authorize\s+with\s+passkey|on\s+screen|tap\s+"?authorize/i.test(reply)
    ) {
      reply = `I prepared your ${pendingPolicyBudget.symbol} spending budget update to ${pendingPolicyBudget.budgetCapHuman} ${pendingPolicyBudget.symbol} right on screen — adjust the limit if you'd like and tap "Authorize with Passkey".`;
    }

    if (
      pendingStellarZkIntent &&
      receipts.length === 0 &&
      /\b(?:sent|transferred|completed|confirmed|done|went\s+through|settled)\b/i.test(reply) &&
      !/prove\s*&\s*send|on\s+screen|ready\s+to\s+send|sending\s+/i.test(reply)
    ) {
      reply = pendingStellarZkIntent.autoExecute
        ? `Sending ${pendingStellarZkIntent.amountUi} ${pendingStellarZkIntent.symbol} to ${pendingStellarZkIntent.recipientHandle || pendingStellarZkIntent.shortRecipient} now…`
        : `External Stellar transfer of ${pendingStellarZkIntent.amountUi} ${pendingStellarZkIntent.symbol} to ${pendingStellarZkIntent.shortRecipient} requires confirmation — tap "Prove & Send (0 Gas)" on screen.`;
    }

    if (
      pendingNearIntentsSwap &&
      receipts.length === 0 &&
      /\b(?:swapped|settled|completed|confirmed|done|went\s+through|sent)\b/i.test(reply) &&
      !/authorize|confirm|on\s+screen|ready|sending\s+|swapping\s+|bridging\s+/i.test(reply)
    ) {
      const postStellar = pendingNearIntentsSwap.postBridgeStellarSend;
      const postSui = pendingNearIntentsSwap.postBridgeSuiSend;
      const pmBet = pendingNearIntentsSwap.polymarketBet;
      reply = pmBet
        ? `Prepared your $${Number(pmBet.grossStakeUsd || 0).toFixed(2)} ${pmBet.outcome} bet on "${pmBet.question}" ($${Number(pmBet.netStakeUsd || 0).toFixed(2)} net stake + $${Number(pmBet.platformFeeUsd || 0).toFixed(2)} iWallet fee) — tap Pay & Place Bet on screen.`
        : pendingNearIntentsSwap.autoExecute
          ? postStellar
            ? `Sending ${postStellar.transferAmountUi} ${postStellar.symbol} to ${postStellar.finalRecipientHandle || postStellar.finalRecipientDisplay} now — bridging from your Sui ${pendingNearIntentsSwap.originSymbol} via NEAR Intents…`
            : postSui
              ? `Sending ${postSui.transferAmountUi} ${postSui.desiredSymbol} to ${postSui.finalRecipientHandle || postSui.finalRecipientDisplay} now — bridging from your Stellar ${pendingNearIntentsSwap.originSymbol} via NEAR Intents…`
              : `Swapping ${pendingNearIntentsSwap.amountInFormatted} ${pendingNearIntentsSwap.originSymbol} to ${pendingNearIntentsSwap.destinationSymbol} via NEAR Intents now…`
          : postStellar
            ? `External Stellar transfer of ${postStellar.transferAmountUi} ${postStellar.symbol} to ${postStellar.finalRecipientDisplay} requires Passkey approval — tap Authorize on screen.`
            : postSui
              ? `External Sui transfer of ${postSui.transferAmountUi} ${postSui.desiredSymbol} to ${postSui.finalRecipientDisplay} requires confirmation — tap Sign & Bridge + Send on screen.`
              : `External cross-chain swap (${pendingNearIntentsSwap.amountInFormatted} ${pendingNearIntentsSwap.originSymbol} -> ~${pendingNearIntentsSwap.amountOutFormatted} ${pendingNearIntentsSwap.destinationSymbol}) requires approval — tap Authorize on screen.`;
    }

    reply = sanitizeUserFacingReply(reply, steps);
    reply = truncateHexAddressesInText(reply);

    if (useSystemTts) {
      speakSystemTts(reply);
    }

    let sharedMemoryMeta: SharedMemoryLineageSummary | undefined;
    if (params.sharedMemory || steps.length > 0) {
      const baseMemory =
        params.sharedMemory ?? createInitialSharedMemory(ctx, 'wallet-execution-agent');
      const mutatedBalance =
        pendingZkIntents.length > 0 || steps.some((s) => BALANCE_MUTATING_TOOLS.has(s.tool));
      const walletSnapshot = mutatedBalance ? null : extractWalletSnapshotFromSteps(steps);
      const { marketScan, latestForecast } = extractMarketUpdatesFromSteps(steps);
      const observations: Array<{
        kind: SharedMemoryObservation['kind'];
        summary: string;
      }> = [];
      if (walletSnapshot) {
        const extraHeld = (walletSnapshot.heldTokens || [])
          .map((t) => (t.balance.toUpperCase().includes(t.symbol) ? t.balance : `${t.balance} ${t.symbol}`))
          .join(', ');
        observations.push({
          kind: 'wallet',
          summary: `Loaded wallet balances: ${walletSnapshot.suiBalance} SUI, ${walletSnapshot.usdcBalance} USDC${extraHeld ? `, ${extraHeld}` : ''}`,
        });
      }
      if (steps.length > 0) {
        observations.push({
          kind: 'execution',
          summary: `Executed ${steps.map((s) => s.tool).join(', ')}`,
        });
      } else {
        observations.push({
          kind: 'continuity',
          summary: reply,
        });
      }
      const nextState = advanceSharedMemory(baseMemory, {
        authorAgent: 'wallet-execution-agent',
        summary:
          steps.length > 0
            ? `Executed ${steps.map((s) => s.tool).join(', ')}`
            : `Responded: ${reply.slice(0, 100)}`,
        ...(mutatedBalance ? { walletSnapshot: null } : walletSnapshot ? { walletSnapshot } : {}),
        ...(marketScan ? { marketScan } : {}),
        ...(latestForecast ? { latestForecast } : {}),
        observations,
      });
      sharedMemoryMeta = summarizeSharedMemoryLineage(nextState);
      params.onMemoryAdvance?.(nextState);
    }

    const needsPolicyLookup =
      pendingZkIntents.length > 0 ||
      Boolean(pendingOwnerSend) ||
      Boolean(pendingTrustedRecipient) ||
      Boolean(pendingPolicyBudget) ||
      steps.some(
        (s) =>
          BALANCE_MUTATING_TOOLS.has(s.tool) ||
          s.tool === 'add_allowlisted_address' ||
          s.tool === 'prepare_policy_budget_update' ||
          s.tool === 'create_risk_policy' ||
          s.tool === 'validate_agent_trade'
      );

    const a2uiSurfaces: A2UISurfaceEnvelope[] = [];
    if (nftArtStudio) {
      a2uiSurfaces.push(buildNftStudioA2UISurface(nftArtStudio));
    }

    // Automatically attach interactive A2UI surfaces for Marketplace Browser, Drop Spotlight Card,
    // and Guarded Novice Trade Plan Card whenever their corresponding MCP tools succeeded.
    let attachedMarket = false;
    let attachedDropCard = false;
    let attachedTradePlan = false;
    let attachedAutopilot = false;
    let attachedPredictionBoard = false;
    let attachedPerpsBoard = false;
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      const s = steps[i]!;
      if (
        !attachedPredictionBoard &&
        (s.tool === 'list_prediction_markets' || s.tool === 'analyze_prediction_market')
      ) {
        try {
          const parsed = JSON.parse(s.result);
          const payload = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
          const board = payload?.predictionBoard;
          if (board && Array.isArray(board.markets) && board.markets.length > 0) {
            a2uiSurfaces.push(buildPredictionMarketBoardA2UISurface(board));
            attachedPredictionBoard = true;
          }
        } catch {
          // ignore non-JSON
        }
      } else if (!attachedPerpsBoard && s.tool === 'get_funding_rates') {
        try {
          const allBoards: Array<Record<string, any>> = [];
          for (const step of steps) {
            if (step.tool !== 'get_funding_rates' || !step.result) continue;
            try {
              const p = JSON.parse(step.result);
              const payload = p?.data && typeof p.data === 'object' ? p.data : p;
              const b = payload?.perpsBoard;
              if (b && (Array.isArray(b.markets) || Array.isArray(b.rates))) {
                allBoards.push(b);
              }
            } catch {
              // ignore non-JSON
            }
          }
          if (allBoards.length > 0) {
            const seenMarketIds = new Set<string>();
            const mergedMarkets: Array<Record<string, any>> = [];
            const seenRateKeys = new Set<string>();
            const mergedRates: Array<Record<string, any>> = [];
            for (const b of allBoards) {
              for (const m of Array.isArray(b.markets) ? b.markets : []) {
                const mk = String(m?.id || `${m?.protocol}:${m?.symbol}`);
                if (!mk || seenMarketIds.has(mk)) continue;
                seenMarketIds.add(mk);
                mergedMarkets.push(m);
              }
              for (const r of Array.isArray(b.rates) ? b.rates : []) {
                const rk = `${r?.protocol}:${r?.chain}:${r?.symbol}`;
                if (seenRateKeys.has(rk)) continue;
                seenRateKeys.add(rk);
                mergedRates.push(r);
              }
            }
            const chainsPresent = new Set(
              [...mergedMarkets, ...mergedRates]
                .map((x) => String(x?.chain || '').toLowerCase())
                .filter(Boolean)
            );
            const firstBoard = allBoards[allBoards.length - 1]!;
            const mergedBoard =
              allBoards.length > 1 || chainsPresent.size > 1
                ? {
                    ...firstBoard,
                    title: 'Live Sui & Stellar Perps',
                    subtitle: 'Sui (Bluefin · Aftermath) & Stellar (XLM · USDC) · RiskGuard 5x protected',
                    chain: 'all',
                    markets: mergedMarkets,
                    rates: mergedRates,
                  }
                : firstBoard;
            a2uiSurfaces.push(buildPerpsTradeBoardA2UISurface(mergedBoard));
            attachedPerpsBoard = true;
          }
        } catch {
          // ignore non-JSON
        }
      } else if (
        !attachedAutopilot &&
        (s.tool === 'get_autopilot_status' ||
          s.tool === 'start_autopilot_session' ||
          s.tool === 'run_autopilot_scan' ||
          s.tool === 'pause_autopilot_to_yield' ||
          s.tool === 'recall_autopilot_session')
      ) {
        try {
          const parsed = JSON.parse(s.result);
          if (
            parsed &&
            typeof parsed === 'object' &&
            parsed.ok !== false &&
            parsed.cockpit?.kind === 'autopilot_cockpit'
          ) {
            a2uiSurfaces.push(buildAutopilotCockpitA2UISurface(parsed.cockpit));
            attachedAutopilot = true;
          }
        } catch {
          // ignore non-JSON
        }
      } else if (
        !attachedMarket &&
        (s.tool === 'browse_nft_marketplace' || s.tool === 'discover_external_sui_nfts')
      ) {
        try {
          const parsed = JSON.parse(s.result);
          if (
            parsed &&
            typeof parsed === 'object' &&
            parsed.ok !== false &&
            (Array.isArray(parsed.collections) || Array.isArray(parsed.listings))
          ) {
            a2uiSurfaces.push(this.buildMarketplaceBrowserSurfaceFromPayload(parsed));
            attachedMarket = true;
          }
        } catch {
          // ignore non-JSON
        }
      } else if (!attachedDropCard && s.tool === 'check_mint_eligibility') {
        try {
          const parsed = JSON.parse(s.result);
          if (parsed && typeof parsed === 'object' && parsed.ok !== false && (parsed.dropDetail || parsed.collection)) {
            a2uiSurfaces.push(buildNftDropCardA2UISurface(parsed.dropDetail || parsed));
            attachedDropCard = true;
          }
        } catch {
          // ignore non-JSON
        }
      } else if (!attachedTradePlan && s.tool === 'predict_market_outlook') {
        try {
          const parsed = JSON.parse(s.result);
          if (parsed && typeof parsed === 'object' && parsed.ok !== false && parsed.noviceTradePlan) {
            a2uiSurfaces.push(
              buildTradePlanA2UISurface({
                asset: String(parsed.asset || parsed.noviceTradePlan.asset || 'SUI'),
                horizon: String(parsed.horizon || '24h'),
                spotPriceUsd: Number(parsed.spotPriceUsd || parsed.noviceTradePlan.sizing?.entryPriceUsd || 0),
                directionalBias: String(parsed.directionalBias || 'NEUTRAL'),
                confidenceScore: Number(parsed.confidenceScore || 50),
                newsSentiment: parsed.newsSentiment || null,
                mlSignal: parsed.mlSignal || null,
                noviceTradePlan: parsed.noviceTradePlan,
              })
            );
            attachedTradePlan = true;
          }
        } catch {
          // ignore non-JSON
        }
      }
      if (
        attachedMarket &&
        attachedDropCard &&
        attachedTradePlan &&
        attachedAutopilot &&
        attachedPredictionBoard &&
        attachedPerpsBoard
      ) {
        break;
      }
    }

    // Smart External Wallet Funding Fallback:
    // Whenever an internal transfer, swap, or cross-chain bridge cannot execute due to insufficient
    // vault funds (or when the user asks how to deposit), attach an inline A2UI VaultFundingCard
    // with copyable Sui & Stellar addresses, scannable QR codes, live NEAR Intents external-chain
    // deposit generation, and 1-tap ₦ Naira bank transfer.
    const hasPendingOrCompletedExecution =
      receipts.length > 0 ||
      pendingZkIntents.length > 0 ||
      Boolean(pendingStellarZkIntent) ||
      Boolean(pendingNearIntentsSwap) ||
      Boolean(pendingOwnerSend) ||
      Boolean(pendingPolicyBudget) ||
      Boolean(pendingTrustedRecipient) ||
      Boolean(pendingConfirmation);

    const cleanUserInput = String(params.userInput || '');
    const fundingOffer = detectVaultFundingOfferFromSteps({
      steps,
      userInput: cleanUserInput,
      reply,
      hasPendingOrCompletedExecution,
      isDirectBalanceQuery: isDirectWalletBalanceQuery(cleanUserInput),
    });

    if (fundingOffer) {
      try {
        const suiNet = getSuiNetwork();
        const stellarNet = getStellarNetwork();
        const suiNetworkLabel =
          suiNet === 'mainnet' ? 'Sui Mainnet' : suiNet === 'devnet' ? 'Sui Devnet' : 'Sui Testnet';
        const stellarNetworkLabel =
          stellarNet === 'mainnet' ? 'Stellar Mainnet' : 'Stellar Testnet';

        let suiAddress =
          fundingOffer.suiAddressHint ||
          (ctx.vaultId && /^0x[0-9a-fA-F]{16,64}$/.test(ctx.vaultId) ? ctx.vaultId : '') ||
          (ctx.user.agentId && /^0x[0-9a-fA-F]{16,64}$/.test(ctx.user.agentId)
            ? ctx.user.agentId
            : '');
        let suiSuinsName = fundingOffer.suiSuinsHint || null;

        if (!suiAddress || !suiSuinsName) {
          const agentRec = await findIWalletAgentStrict(
            ctx.suiAddress || ctx.user.gmail || ''
          ).catch(() => null);
          if (!suiAddress && agentRec?.identity_id && /^0x[0-9a-fA-F]{16,64}$/.test(agentRec.identity_id)) {
            suiAddress = agentRec.identity_id;
          }
          if (!suiSuinsName && agentRec?.suins_name) {
            suiSuinsName = agentRec.suins_name;
          }
        }

        const stellarKeys = [
          ctx.user.gmail,
          ctx.user.address,
          ctx.user.agentId,
          ctx.user.sub,
          ctx.vaultId,
          suiAddress,
        ];
        let stellarOwner = resolveBoundStellarOwnerForUser(stellarKeys);
        let stellarClassicG = resolveBoundStellarDeviceOwnerForUser(stellarKeys);
        let stellarVaultC: string | null = null;

        if (!stellarOwner || !stellarClassicG) {
          const d1Binding = await lookupCrossChainBindingForUser({
            chain: 'stellar',
            network: stellarNet,
            keys: stellarKeys,
          }).catch(() => null);
          if (d1Binding?.owner_address) {
            if (!stellarOwner) stellarOwner = d1Binding.owner_address;
            if (!stellarClassicG && isValidStellarAccountId(d1Binding.owner_address)) {
              stellarClassicG = d1Binding.owner_address;
            }
          }
          if (d1Binding?.vault_address && isValidStellarContractId(d1Binding.vault_address)) {
            stellarVaultC = d1Binding.vault_address;
          }
        }

        if (!stellarClassicG && stellarOwner && isValidStellarContractId(stellarOwner)) {
          try {
            const { StellarPasskeyService } = await import(
              '../stellar/stellar-passkey.service.js'
            );
            const pkStatus = await new StellarPasskeyService()
              .getPasskeyAccountStatus(stellarOwner, stellarNet)
              .catch(() => null);
            if (
              pkStatus?.recoveryAccountId &&
              isValidStellarAccountId(pkStatus.recoveryAccountId)
            ) {
              stellarClassicG = pkStatus.recoveryAccountId;
            }
          } catch {
            // non-fatal
          }
        }

        if (!stellarVaultC && stellarOwner) {
          const envCfg = getStellarEnvironmentConfig(stellarNet);
          if (envCfg.configured && envCfg.factoryContractId && envCfg.networkPassphrase) {
            try {
              const derived = deriveStellarVaultContractId(
                envCfg.factoryContractId,
                stellarOwner,
                envCfg.networkPassphrase
              );
              if (isValidStellarContractId(derived)) {
                stellarVaultC = derived;
              }
            } catch {
              // ignore derivation failure on malformed owner
            }
          }
        }

        if (suiAddress || stellarVaultC || stellarClassicG) {
          const fundingSurface = buildVaultFundingA2UISurface({
            reason: fundingOffer.reason,
            primaryChain: fundingOffer.primaryChain,
            requestedAsset: fundingOffer.requestedAsset,
            requestedAmount: fundingOffer.requestedAmount,
            shortfallNote: fundingOffer.shortfallNote,
            ...(suiAddress
              ? {
                  sui: {
                    address: suiAddress,
                    suinsName: suiSuinsName,
                    network: suiNet,
                    networkLabel: suiNetworkLabel,
                  },
                }
              : {}),
            ...(stellarVaultC || stellarClassicG
              ? {
                  stellar: {
                    vaultAddress: stellarVaultC,
                    classicAddress: stellarClassicG,
                    network: stellarNet,
                    networkLabel: stellarNetworkLabel,
                  },
                }
              : {}),
          });
          a2uiSurfaces.push(fundingSurface);

          if (
            fundingOffer.reason === 'insufficient_balance' &&
            !/\b(?:external\s+wallet|qr\s*code|copy\s+(?:your\s+)?(?:vault\s+)?address|deposit\s+address\s+below|card\s+below|shown\s+below|below\s+to\s+fund)\b/i.test(
              reply
            )
          ) {
            const targetVaultLabel =
              fundingOffer.primaryChain === 'stellar' && (stellarVaultC || stellarClassicG)
                ? 'Stellar vault'
                : 'Sui vault';
            reply = `${reply.trim().replace(/\s*Please add more funds\.?$/i, '')} You can fund your ${targetVaultLabel} directly from an external wallet using the address and QR code below, or bridge in from another chain.`.trim();
          }
        }
      } catch (fundErr) {
        console.warn(
          '[AgentService] Non-fatal error attaching VaultFundingCard:',
          fundErr instanceof Error ? fundErr.message : String(fundErr)
        );
      }
    }

    return {
      reply,
      steps,
      receipts,
      ...(charts.length > 0 ? { charts } : {}),
      ...(nftArtStudio ? { nftArtStudio } : {}),
      ...(a2uiSurfaces.length > 0 ? { a2uiSurfaces } : {}),
      policyId: needsPolicyLookup
        ? (await getLatestPolicyFromDb(ctx.suiAddress).catch(() => '')) || ''
        : '',
      pendingDeposit,
      pendingConfirmation,
      ...(pendingOwnerSend ? { pendingOwnerSend } : {}),
      ...(pendingTrustedRecipient ? { pendingTrustedRecipient } : {}),
      ...(pendingPolicyBudget ? { pendingPolicyBudget } : {}),
      ...(pendingStellarZkIntent ? { pendingStellarZkIntent } : {}),
      ...(pendingNearIntentsSwap ? { pendingNearIntentsSwap } : {}),
      pendingZkIntents,
      updatedVoicePersona,
      ...(historyPanel ? { historyPanel } : {}),
      selectedHistoryRow,
      ...(sharedMemoryMeta ? { sharedMemoryMeta } : {}),
    };
  }

  private async runWithScopedMcp<T>(
    ctx: AgentExecutionContext,
    fn: (mcpClient: McpUserSession) => Promise<T>
  ): Promise<T> {
    if (typeof this.mcp.withExecutionContext === 'function') {
      return this.mcp.withExecutionContext(ctx, (scopedCtx) => fn(scopedCtx.mcpClient!));
    }
    return this.mcp.withUserSession(ctx.user, fn, ctx.sessionId);
  }

  /**
   * Primary 100% stateless turn runner accepting an explicit frozen `AgentExecutionContext`.
   * Enforces `AsyncLocalStorage` parity and tears down the user's ephemeral MCP child process
   * inside `withExecutionContext`'s `try / finally` block.
   */
  async runSpecialistTurn(
    ctx: AgentExecutionContext,
    agentId: AgentId,
    userInput: string,
    options: Omit<AgentTurnOptions, 'specialist'> & {
      taskKind: 'read' | 'prepare' | 'commit';
      riskGuardApproved: boolean;
      blackboardSliceContext?: string;
    }
  ): Promise<AgentTurnResult> {
    const { taskKind, riskGuardApproved, blackboardSliceContext, ...rest } = options;
    return this.runTurn(ctx, userInput, {
      ...rest,
      specialist: {
        agentId,
        taskKind,
        riskGuardApproved,
        blackboardSliceContext,
      },
    });
  }

  private async resolveCreatorIdentityIdForNft(
    ctx: AgentExecutionContext
  ): Promise<string | undefined> {
    if (ctx.vaultId?.trim()) return ctx.vaultId.trim();
    const lookup = ctx.user.address || ctx.user.agentId || ctx.user.gmail;
    if (!lookup) return undefined;
    try {
      const agent = await findIWalletAgentStrict(lookup, undefined, {
        requireSpendCredentials: false,
      });
      return agent?.identity_id?.trim() || undefined;
    } catch {
      return undefined;
    }
  }

  private async listAvailableCollectionsForChooser(
    creatorIdentityId?: string
  ): Promise<NftCollectionRecord[]> {
    if (!creatorIdentityId) return [];
    const owned = await listNftCollectionsFromDb({
      creatorIdentityId,
      limit: 20,
    }).catch(() => [] as NftCollectionRecord[]);
    // Match Launchpad UI convention: exclude short mock/test hex IDs (<40 hex chars)
    const validOwned = owned.filter((c) => /^0x[0-9a-fA-F]{40,}$/.test(String(c.collection_id || '')));
    // Prefer healthy v2.1+/v2.2+ collections over legacy v2.0 iw_launch contracts
    const modernOwned = validOwned.filter(
      (c) => String(c.contract_manifest_json?.schemaVersion || '2.0') !== '2.0'
    );
    return modernOwned.length > 0 ? modernOwned : validOwned;
  }

  private toCollectionChoiceItem(coll: NftCollectionRecord): A2UINftCollectionChoiceItem {
    const artSpec = (coll.contract_manifest_json?.artworkSpec || {}) as Record<string, any>;
    const fallbackSpec = extractDiceBearSpecFromUrl(coll.image_url);
    const styleSlug = artSpec.dicebearStyle
      ? String(artSpec.dicebearStyle)
      : fallbackSpec.style;
    const isCustomArt =
      artSpec.source === 'uploaded' ||
      artSpec.source === 'external' ||
      (Array.isArray(artSpec.customImageUrls) && artSpec.customImageUrls.length > 0);
    const styleLabel = isCustomArt
      ? 'Custom art'
      : styleSlug
        ? getDiceBearStyle(styleSlug)?.name || styleSlug
        : undefined;
    const imageUrl =
      (typeof coll.image_url === 'string' && coll.image_url.trim()) ||
      (Array.isArray(artSpec.customImageUrls) && typeof artSpec.customImageUrls[0] === 'string'
        ? artSpec.customImageUrls[0].trim()
        : undefined);

    const resolvedPolicy = resolveCollectionMintPolicy(coll);
    return {
      collectionId: coll.collection_id,
      name: coll.name,
      ...(coll.symbol ? { symbol: coll.symbol } : {}),
      ...(imageUrl ? { imageUrl } : {}),
      ...(styleLabel ? { styleLabel } : {}),
      mintedCount: Math.max(0, Number(coll.minted_count || 0)),
      maxSupply: Math.max(0, Number(coll.max_supply || 0)),
      mintAccess: resolvedPolicy.accessMode,
      ...(resolvedPolicy.accessMode === 'community' && coll.mint_paused ? { mintPaused: true } : {}),
      ...(coll.template_kind ? { templateKind: coll.template_kind } : {}),
    };
  }

  private buildNftStudioTurnArtifacts(
    params: OpenNftArtStudioFastPathParams,
    matchedColl: NftCollectionRecord | null,
    opts?: { autoOpenModal?: boolean; viewerIdentityId?: string }
  ): {
    studioPayload: NftArtStudioPayload;
    studioSurface: A2UISurfaceEnvelope;
    persistedSurface: A2UISurfaceEnvelope;
    step: ToolExecutionStep;
    reply: string;
  } {
    const collArtSpec = (matchedColl?.contract_manifest_json?.artworkSpec || {}) as Record<string, any>;
    const fallbackUrlSpec = extractDiceBearSpecFromUrl(matchedColl?.image_url);
    const resolvedCollStyle = collArtSpec.dicebearStyle
      ? String(collArtSpec.dicebearStyle)
      : fallbackUrlSpec.style;
    const resolvedCollSeedPrefix = collArtSpec.dicebearSeedPrefix
      ? String(collArtSpec.dicebearSeedPrefix)
      : fallbackUrlSpec.seedPrefix;
    const resolvedCollBg = collArtSpec.dicebearBackground
      ? String(collArtSpec.dicebearBackground)
      : fallbackUrlSpec.backgroundColor;
    const resolvedCollFormat =
      collArtSpec.dicebearFormat === 'png' || collArtSpec.dicebearFormat === 'svg'
        ? (collArtSpec.dicebearFormat as 'svg' | 'png')
        : fallbackUrlSpec.format;
    const collProjectUrl = normalizePublicProjectUrl(matchedColl?.contract_manifest_json?.projectUrl);
    const resolvedCollectionName = matchedColl?.name || params.collectionName;
    const resolvedTemplateKind =
      (matchedColl?.template_kind as OpenNftArtStudioFastPathParams['templateKind'] | undefined) ||
      params.templateKind;
    const collCustomUrls = Array.isArray(collArtSpec.customImageUrls)
      ? collArtSpec.customImageUrls.filter((u: unknown) => typeof u === 'string' && /^https?:\/\//i.test(u))
      : [];
    if (
      collCustomUrls.length === 0 &&
      collArtSpec.source === 'external' &&
      typeof matchedColl?.image_url === 'string' &&
      /^https?:\/\//i.test(matchedColl.image_url.trim())
    ) {
      collCustomUrls.push(matchedColl.image_url.trim());
    }
    const isExistingCollectionMint = Boolean(
      params.intent === 'mint' && matchedColl && !params.explicitArtPickerRequest
    );
    const isUploadedCollection = Boolean(
      isExistingCollectionMint &&
        (collArtSpec.source === 'uploaded' ||
          collArtSpec.source === 'external' ||
          collCustomUrls.length > 0)
    );

    const args = {
      templateKind: resolvedTemplateKind,
      mode: isUploadedCollection ? ('upload' as const) : params.mode,
      ...(params.intent ? { intent: params.intent } : {}),
      ...(isExistingCollectionMint && matchedColl
        ? {
            lockedCollectionStyle: true,
            lockedCollectionName: matchedColl.name,
            startEdition: Math.max(1, Number(matchedColl.minted_count || 0) + 1),
          }
        : {}),
      ...(params.quantity ? { quantity: params.quantity } : {}),
      ...(resolvedCollectionName ? { collectionName: resolvedCollectionName } : {}),
      ...(resolvedCollStyle ? { style: resolvedCollStyle } : {}),
      ...(resolvedCollSeedPrefix ? { seedPrefix: resolvedCollSeedPrefix } : {}),
      ...(resolvedCollBg ? { backgroundColor: resolvedCollBg } : {}),
      ...(collArtSpec.expressionPreset
        ? { expressionPreset: String(collArtSpec.expressionPreset) }
        : {}),
      ...(collArtSpec.expressionMotion
        ? { expressionMotion: String(collArtSpec.expressionMotion) }
        : {}),
      ...(typeof collArtSpec.expressionSpeed === 'number'
        ? { expressionSpeed: collArtSpec.expressionSpeed }
        : {}),
      ...(Array.isArray(collArtSpec.expressionCustomFrames) &&
      collArtSpec.expressionCustomFrames.length >= 2
        ? { expressionCustomFrames: collArtSpec.expressionCustomFrames }
        : {}),
      ...(collCustomUrls.length > 0 ? { customImageUrls: collCustomUrls } : {}),
      ...(resolvedCollFormat ? { format: resolvedCollFormat } : {}),
      ...(collArtSpec.dicebearAnimated !== undefined
        ? { animated: Boolean(collArtSpec.dicebearAnimated) }
        : {}),
      ...(params.projectUrl || collProjectUrl
        ? { projectUrl: params.projectUrl || collProjectUrl || undefined }
        : {}),
    };
    const studioPayload = buildNftArtStudioPayload(args);
    const matchedPolicy = matchedColl ? resolveCollectionMintPolicy(matchedColl) : null;
    const isViewerCreator = Boolean(
      matchedColl &&
        opts?.viewerIdentityId &&
        matchedColl.creator_identity_id.toLowerCase() === opts.viewerIdentityId.toLowerCase()
    );
    const collMintPriceSui =
      matchedColl && !isViewerCreator && matchedColl.mint_price_mist
        ? Number((Number(matchedColl.mint_price_mist) / 1e9).toFixed(4))
        : 0;
    const surfaceOpts = {
      ...(params.recipientAddress ? { recipientAddress: params.recipientAddress } : {}),
      ...(matchedColl?.collection_id
        ? { collectionRef: matchedColl.collection_id, collectionLabel: matchedColl.name }
        : params.collectionRef
          ? { collectionRef: params.collectionRef, collectionLabel: params.collectionRef }
          : {}),
      ...(matchedPolicy
        ? {
            mintAccess: matchedPolicy.accessMode,
            ...(collMintPriceSui > 0 ? { mintPriceSui: collMintPriceSui } : {}),
            requiresInviteCode: Boolean(
              !isViewerCreator &&
                matchedPolicy.accessMode === 'policy_gated' &&
                (matchedPolicy.inviteCodeHash || matchedPolicy.requiresInviteCode)
            ),
          }
        : {}),
    };
    const persistedSurface = buildNftStudioA2UISurface(studioPayload, surfaceOpts);
    const studioSurface = opts?.autoOpenModal
      ? { ...persistedSurface, autoOpenModal: true }
      : persistedSurface;
    const step: ToolExecutionStep = {
      tool: 'browse_nft_art_styles',
      args,
      result: JSON.stringify({
        ok: true,
        status: 'art_studio_ready',
        ...studioPayload,
      }),
    };

    const label = resolvedCollectionName ? ` for "${resolvedCollectionName}"` : '';
    const qtyHint = params.quantity && params.quantity > 1 ? ` (${params.quantity} NFTs)` : '';
    const actionVerb = params.intent === 'mint' ? 'mint' : 'launch';
    const reply = isExistingCollectionMint
      ? `Select ${
          params.quantity && params.quantity > 1 ? `up to ${params.quantity} avatars` : 'an avatar'
        } from "${resolvedCollectionName}" below to mint.`
      : params.mode === 'upload'
        ? `Open the studio below to upload artwork${label}${qtyHint} and ${actionVerb}.`
        : params.intent === 'mint'
          ? `Open the studio below to select artwork${label}${qtyHint} and mint.`
          : `Open the studio below to configure artwork and launch${label}.`;

    return { studioPayload, studioSurface, persistedSurface, step, reply };
  }

  private buildMarketplaceBrowserSurfaceFromPayload(
    market: any,
    viewerIdentityId?: string
  ): A2UISurfaceEnvelope {
    const rawListings = Array.isArray(market?.listings) ? market.listings : [];
    const rawCollections = Array.isArray(market?.collections) ? market.collections : [];

    const listings: A2UINftMarketplaceListingItem[] = rawListings
      .slice(0, 12)
      .map((item: any) => ({
        nftId: String(item.nft_id || item.nftId || ''),
        name: String(item.name || 'Listed NFT'),
        collectionName: String(item.collectionName || item.collectionTitle || 'Sui NFT'),
        ...(item.collectionSymbol
          ? { collectionSymbol: String(item.collectionSymbol) }
          : item.collectionSlug
            ? { collectionSymbol: String(item.collectionSlug).toUpperCase().slice(0, 8) }
            : {}),
        ...(typeof (item.image_url || item.imageUrl) === 'string' &&
        String(item.image_url || item.imageUrl).trim()
          ? { imageUrl: String(item.image_url || item.imageUrl).trim() }
          : {}),
        priceSui: Number(item.priceSui || 0),
        ...(typeof item.priceUsd === 'number' && item.priceUsd > 0 ? { priceUsd: item.priceUsd } : {}),
        ...(typeof item.royaltyPct === 'number' ? { royaltyPct: item.royaltyPct } : {}),
        ...(typeof item.totalCostSui === 'number' && item.totalCostSui > 0
          ? { totalCostSui: item.totalCostSui }
          : {}),
        ...(item.template_kind || item.templateKind
          ? { templateKind: String(item.template_kind || item.templateKind) }
          : {}),
        ...(item.isExternal ? { isExternal: true } : {}),
        ...(item.sellerKioskId || item.kiosk_id
          ? { sellerKioskId: String(item.sellerKioskId || item.kiosk_id) }
          : {}),
        ...(item.nft_type || item.nftType
          ? { nftType: String(item.nft_type || item.nftType) }
          : {}),
        ...(item.requiresKioskLock || item.lockEnforced ? { requiresKioskLock: true } : {}),
        ...(typeof item.autoSettleSupported === 'boolean'
          ? { autoSettleSupported: item.autoSettleSupported }
          : {}),
        ...(item.source ? { source: String(item.source) } : {}),
        ...(item.suiscanObjectUrl ? { suiscanObjectUrl: String(item.suiscanObjectUrl) } : {}),
      }))
      .filter((l: A2UINftMarketplaceListingItem) => Boolean(l.nftId));

    const collections: A2UINftMarketplaceCollectionItem[] = rawCollections
      .slice(0, 16)
      .map((c: any) => {
        const isMine = Boolean(
          c.viewerEligibility?.isCreator ||
            (viewerIdentityId &&
              String(c.creator_identity_id || '').toLowerCase() === viewerIdentityId.toLowerCase())
        );
        const mintAccess = (c.mintAccess || c.mintPolicy?.accessMode || 'community') as
          | 'community'
          | 'private'
          | 'policy_gated';
        const reqs = Array.isArray(c.mintPolicy?.requirements)
          ? c.mintPolicy.requirements.map((r: unknown) => String(r)).filter(Boolean)
          : [];
        const elig = c.viewerEligibility;
        const blockedReason =
          elig && !elig.isCreator && !elig.canMintNow && !elig.canMintWithCode && Array.isArray(elig.reasons)
            ? String(elig.reasons[0] || '')
            : undefined;
        return {
          collectionId: String(c.collection_id || c.collectionId || ''),
          name: String(c.name || 'Collection'),
          ...(c.symbol ? { symbol: String(c.symbol) } : {}),
          ...(typeof c.image_url === 'string' && c.image_url.trim()
            ? { imageUrl: c.image_url.trim() }
            : {}),
          ...(c.creatorHandle ? { creatorHandle: String(c.creatorHandle) } : {}),
          ...(isMine ? { isMine: true } : {}),
          ...(c.templateKind || c.template_kind
            ? { templateKind: String(c.templateKind || c.template_kind) }
            : {}),
          mintAccess,
          publicMintOpen: Boolean(c.publicMintOpen),
          policyGatedOpen: Boolean(c.policyGatedOpen),
          ...(c.soldOut ? { soldOut: true } : {}),
          ...(c.mint_paused && mintAccess === 'community' ? { mintPaused: true } : {}),
          mintPriceSui: Number(c.mintPriceSui || 0),
          mintedCount: Math.max(0, Number(c.minted_count ?? c.mintedCount ?? 0)),
          maxSupply: Math.max(0, Number(c.max_supply ?? c.maxSupply ?? 0)),
          ...(typeof c.mintProgressPct === 'number' ? { mintProgressPct: c.mintProgressPct } : {}),
          ...(typeof c.royaltyPct === 'number' ? { royaltyPct: c.royaltyPct } : {}),
          ...(c.floorPriceSui !== undefined ? { floorPriceSui: c.floorPriceSui } : {}),
          ...(c.floorPriceUsd !== undefined ? { floorPriceUsd: c.floorPriceUsd } : {}),
          ...(typeof c.listedCount === 'number' ? { listedCount: c.listedCount } : {}),
          ...(typeof c.listedPct === 'number' ? { listedPct: c.listedPct } : {}),
          ...(typeof c.uniqueHolders === 'number' ? { uniqueHolders: c.uniqueHolders } : {}),
          ...(typeof c.totalVolumeSui === 'number' ? { totalVolumeSui: c.totalVolumeSui } : {}),
          ...(typeof c.salesCount === 'number' ? { salesCount: c.salesCount } : {}),
          ...(c.metadataMode ? { metadataMode: c.metadataMode } : {}),
          ...(c.activePhase?.name ? { activePhaseName: String(c.activePhase.name) } : {}),
          ...(typeof c.activePhase?.priceSui === 'number'
            ? { activePhasePriceSui: c.activePhase.priceSui }
            : {}),
          ...(Array.isArray(c.phases) && c.phases.length > 0 ? { phasesCount: c.phases.length } : {}),
          ...(typeof c.nextPhaseStartsAtMs === 'number'
            ? { nextPhaseStartsAtMs: c.nextPhaseStartsAtMs }
            : {}),
          ...(c.nextPhaseName ? { nextPhaseName: String(c.nextPhaseName) } : {}),
          ...(c.blindReveal?.enabled ? { blindRevealEnabled: true } : {}),
          ...(c.blindReveal?.revealed ? { blindRevealRevealed: true } : {}),
          ...(c.mintPolicy?.requiresInviteCode ? { requiresInviteCode: true } : {}),
          ...(reqs.length > 0 ? { requirements: reqs } : {}),
          ...(c.mintPolicy?.policySummary ? { policySummary: String(c.mintPolicy.policySummary) } : {}),
          ...(elig ? { viewerCanMintNow: Boolean(elig.canMintNow) } : {}),
          ...(elig ? { viewerCanMintWithCode: Boolean(elig.canMintWithCode) } : {}),
          ...(blockedReason ? { viewerBlockedReason: blockedReason } : {}),
        };
      })
      .filter((c: A2UINftMarketplaceCollectionItem) => Boolean(c.collectionId));

    return buildNftMarketplaceBrowserA2UISurface({
      listings,
      collections,
      suiPriceUsd: typeof market?.suiPriceUsd === 'number' ? market.suiPriceUsd : undefined,
    });
  }

  /**
   * Zero-LLM instant platform NFT Marketplace & Collection Browser (`browse_nft_marketplace`).
   * Lets users immediately see existing listed NFTs they can buy AND open Community / Policy-Gated
   * collections they can mint from in one click (identical in text chat & Gemini Live voice).
   */
  async browseNftMarketplaceFast(
    ctx: AgentExecutionContext,
    userInput: string,
    options?: Pick<
      AgentTurnOptions,
      'useSystemTts' | 'sharedMemory' | 'onMemoryAdvance' | 'onProgress' | 'persistence' | 'turnId' | 'signal'
    >
  ): Promise<AgentTurnResult> {
    assertExecutionContextParity(ctx);
    if (options?.signal?.aborted) {
      throw new TurnCancelledError('Marketplace browse cancelled by user');
    }
    return runWithExecutionContext(ctx, async () => {
      const emit = createAgentProgressReporter(
        options?.onProgress,
        'wallet-execution-agent',
        'NFT Marketplace',
        options?.sharedMemory?.versionTag
      );
      emit('tool_exec', 'running', 'Scanning live platform collections & Kiosk listings…');

      let marketRaw = '';
      const [, viewerIdentityId] = await Promise.all([
        this.runWithScopedMcp(ctx, async (mcpClient) => {
          const res = await mcpClient.callTool('browse_nft_marketplace', { limit: 24 });
          marketRaw = res.rawText;
        }),
        this.resolveCreatorIdentityIdForNft(ctx),
      ]);
      let market: any = {};
      try {
        market = JSON.parse(marketRaw);
      } catch {
        market = { listings: [], collections: [], listingsCount: 0, openCollectionsCount: 0, policyGatedCollectionsCount: 0 };
      }

      const step: ToolExecutionStep = {
        tool: 'browse_nft_marketplace',
        args: { limit: 24 },
        result: marketRaw || JSON.stringify({ ok: true, ...market }),
      };

      const listingCount = Number(market.listingsCount || market.listings?.length || 0);
      const openCount = Number(market.openCollectionsCount || 0);
      const gatedCount = Number(market.policyGatedCollectionsCount || 0);
      const totalMintable = openCount + gatedCount;

      let reply = '';
      if (listingCount > 0 && totalMintable > 0) {
        reply = `I found ${listingCount} NFT${listingCount === 1 ? '' : 's'} listed for sale and ${totalMintable} collection${totalMintable === 1 ? '' : 's'} you can mint from (${openCount} open community${gatedCount > 0 ? `, ${gatedCount} policy-gated` : ''}). Select any item below to buy or mint directly.`;
      } else if (listingCount > 0) {
        reply = `I found ${listingCount} NFT${listingCount === 1 ? '' : 's'} listed for sale on the Kiosk marketplace. Select one below to buy directly.`;
      } else if (totalMintable > 0) {
        reply = `There ${totalMintable === 1 ? 'is' : 'are'} ${totalMintable} collection${totalMintable === 1 ? '' : 's'} open to mint on the platform right now (${openCount} open community${gatedCount > 0 ? `, ${gatedCount} policy-gated` : ''}), with no secondary Kiosk listings yet. Select any collection below to preview and mint directly.`;
      } else {
        reply =
          'There are no open collections or Kiosk NFT listings on the platform yet. You can launch a new collection below, or ask to swap Sui tokens anytime.';
      }

      emit('tool_exec', 'done', 'Marketplace ready');

      const finalized = await this.finalizeTurnResponse({
        ctx,
        userInput,
        steps: [step],
        initialReply: reply,
        useSystemTts: Boolean(options?.useSystemTts),
        sharedMemory: options?.sharedMemory,
        onMemoryAdvance: options?.onMemoryAdvance,
      });

      const surface =
        finalized.a2uiSurfaces && finalized.a2uiSurfaces.length > 0
          ? finalized.a2uiSurfaces
          : [this.buildMarketplaceBrowserSurfaceFromPayload(market, viewerIdentityId)];

      if (options?.persistence !== 'client-owned') {
        await this.persistChatTurnAndBroadcast({
          ctx,
          userText: userInput,
          agentText: finalized.reply,
          steps: finalized.steps,
          receipts: finalized.receipts,
          charts: finalized.charts,
          a2uiSurfaces: surface,
          source: 'chat',
          persistence: options?.persistence,
          turnId: options?.turnId,
        });
      }

      return {
        ...finalized,
        a2uiSurfaces: surface,
      };
    });
  }

  /**
   * Zero-LLM instant NFT Artwork Studio renderer (`browse_nft_art_styles`).
   * Intelligently presents a minimalist Collection Chooser when the user asks to create/mint an NFT
   * without specifying a collection and already owns collections; otherwise opens the focused
   * Mint or Launch Studio modal immediately.
   */
  async openNftArtStudioFast(
    ctx: AgentExecutionContext,
    userInput: string,
    params: OpenNftArtStudioFastPathParams,
    options?: Pick<
      AgentTurnOptions,
      'useSystemTts' | 'sharedMemory' | 'onMemoryAdvance' | 'onProgress' | 'persistence' | 'turnId' | 'signal'
    >
  ): Promise<AgentTurnResult> {
    assertExecutionContextParity(ctx);
    if (options?.signal?.aborted) {
      throw new TurnCancelledError('NFT Artwork Studio cancelled by user');
    }
    return runWithExecutionContext(ctx, async () => {
      const emit = createAgentProgressReporter(
        options?.onProgress,
        'wallet-execution-agent',
        'NFT Studio',
        options?.sharedMemory?.versionTag
      );
      emit('tool_exec', 'running', 'Checking your NFT collections…');

      const creatorIdentityId = await this.resolveCreatorIdentityIdForNft(ctx);
      const lookupRef = (params.collectionRef || params.collectionName || '').trim();
      const matchedColl =
        lookupRef && !isTestRunnerProcess()
          ? await getNftCollectionByIdOrName(lookupRef, creatorIdentityId).catch(() => null)
          : null;

      // Intelligent collection chooser: when the user asks to create/mint an NFT without specifying
      // an existing collection or explicitly asking to launch a new collection, check their available
      // collections and let them choose an existing collection to mint from or create a new one.
      if (
        !params.explicitArtPickerRequest &&
        !params.explicitNewCollectionRequest &&
        !matchedColl &&
        !params.collectionRef &&
        params.shouldOfferCollectionChooser !== false &&
        !isTestRunnerProcess()
      ) {
        const availableCollections = await this.listAvailableCollectionsForChooser(creatorIdentityId);
        if (availableCollections.length > 0) {
          const choiceItems = availableCollections.map((c) => this.toCollectionChoiceItem(c));
          const chooserSurface = buildNftCollectionChooserA2UISurface(choiceItems, {
            ...(params.quantity ? { quantity: params.quantity } : {}),
            ...(params.recipientAddress ? { recipientAddress: params.recipientAddress } : {}),
            ...(params.projectUrl ? { projectUrl: params.projectUrl } : {}),
            templateKind: params.templateKind,
            mode: params.mode,
            ...(params.collectionName ? { draftName: params.collectionName } : {}),
          });
          const step: ToolExecutionStep = {
            tool: 'list_nft_collections',
            args: { scope: 'owned' },
            result: JSON.stringify({
              ok: true,
              status: 'collection_chooser_ready',
              count: choiceItems.length,
              collections: choiceItems.map((c) => ({
                collectionId: c.collectionId,
                name: c.name,
                symbol: c.symbol,
                mintedCount: c.mintedCount,
                maxSupply: c.maxSupply,
              })),
            }),
          };
          const reply =
            choiceItems.length === 1
              ? `Select "${choiceItems[0]!.name}" below to mint from it, or create a new collection.`
              : 'Select a collection below to mint from, or create a new collection.';

          emit('tool_exec', 'done', 'Collections ready');

          const finalized = await this.finalizeTurnResponse({
            ctx,
            userInput,
            steps: [step],
            initialReply: reply,
            useSystemTts: Boolean(options?.useSystemTts),
            sharedMemory: options?.sharedMemory,
            onMemoryAdvance: options?.onMemoryAdvance,
          });
          const surfaces = [chooserSurface];

          if (options?.persistence !== 'client-owned') {
            await this.persistChatTurnAndBroadcast({
              ctx,
              userText: userInput,
              agentText: finalized.reply,
              steps: finalized.steps,
              receipts: finalized.receipts,
              charts: finalized.charts,
              a2uiSurfaces: surfaces,
              source: 'chat',
              persistence: options?.persistence,
              turnId: options?.turnId,
            });
          }

          return {
            ...finalized,
            a2uiSurfaces: surfaces,
          };
        }
      }

      const { studioPayload, studioSurface, persistedSurface, step, reply } =
        this.buildNftStudioTurnArtifacts(params, matchedColl, {
          viewerIdentityId: creatorIdentityId,
        });

      emit('tool_exec', 'done', 'NFT Artwork Studio ready');

      const finalized = await this.finalizeTurnResponse({
        ctx,
        userInput,
        steps: [step],
        initialReply: reply,
        useSystemTts: Boolean(options?.useSystemTts),
        sharedMemory: options?.sharedMemory,
        onMemoryAdvance: options?.onMemoryAdvance,
      });

      if (options?.persistence !== 'client-owned') {
        await this.persistChatTurnAndBroadcast({
          ctx,
          userText: userInput,
          agentText: finalized.reply,
          steps: finalized.steps,
          receipts: finalized.receipts,
          charts: finalized.charts,
          nftArtStudio: finalized.nftArtStudio ?? studioPayload,
          a2uiSurfaces: [persistedSurface],
          source: 'chat',
          persistence: options?.persistence,
          turnId: options?.turnId,
        });
      }

      return {
        ...finalized,
        nftArtStudio: finalized.nftArtStudio ?? studioPayload,
        a2uiSurfaces: [studioSurface],
      };
    });
  }

  /**
   * Deterministic A2UI v1.0 `renderer_to_agent` action executor.
   * Executes allowlisted typed actions directly through the user's scoped MCP tool session
   * inside their frozen `AgentExecutionContext` — zero LLM prompt re-parsing, full receipt & ZK support.
   */
  async executeA2UIAction(
    ctx: AgentExecutionContext,
    envelope: A2UIActionEnvelope,
    options?: Pick<AgentTurnOptions, 'useSystemTts' | 'onProgress' | 'persistence' | 'turnId' | 'signal'>
  ): Promise<AgentTurnResult> {
    assertExecutionContextParity(ctx);
    return runWithExecutionContext(ctx, async () => {
      // Handle inline Drop Spotlight Card inspection (`nft.inspect_drop`) directly (zero LLM overhead)
      if (envelope.actionName === 'nft.inspect_drop') {
        const rawCtx = envelope.context || {};
        const collectionRef = String(
          rawCtx.collectionRef || rawCtx.collectionId || rawCtx.collectionName || ''
        ).trim();
        if (!collectionRef) {
          throw new Error('Missing collectionRef to inspect drop.');
        }
        let rawDropText = '';
        await this.runWithScopedMcp(ctx, async (mcpClient) => {
          const res = await mcpClient.callTool('check_mint_eligibility', { collectionRef });
          rawDropText = res.rawText;
        });
        let parsedDrop: any = null;
        try {
          parsedDrop = JSON.parse(rawDropText);
        } catch {
          parsedDrop = null;
        }
        if (!parsedDrop || parsedDrop.ok === false || (!parsedDrop.dropDetail && !parsedDrop.collection)) {
          throw new Error(String(parsedDrop?.error || `Could not inspect drop "${collectionRef}".`));
        }
        const detail = parsedDrop.dropDetail || parsedDrop;
        const dropSurface = buildNftDropCardA2UISurface(detail);
        const phaseLabel = detail.eligibility?.activePhase
          ? ` (${detail.eligibility.activePhase.name} · ${detail.eligibility.effectivePriceSui > 0 ? `${detail.eligibility.effectivePriceSui} SUI` : 'Free'})`
          : '';
        const reply = detail.collection?.soldOut
          ? `"${detail.collection.name}" is sold out (${detail.collection.minted_count ?? detail.collection.mintedCount}/${detail.collection.max_supply ?? detail.collection.maxSupply}). Inspect live floor stats below.`
          : detail.eligibility?.isCreator
            ? `Opened "${detail.collection.name}" Drop Spotlight — you are the creator. Mint or reveal directly below.`
            : detail.eligibility?.allowed
              ? `Opened "${detail.collection.name}"${phaseLabel} — you're eligible to mint right now in 1 click below.`
              : detail.eligibility?.canMintWithCode
                ? `Opened "${detail.collection.name}" — enter the invite code below to unlock minting.`
                : `Opened "${detail.collection.name}" Drop Spotlight — check phase timing and eligibility requirements below.`;
        const userSummary = `Inspect "${detail.collection.name}" drop`;
        const step: ToolExecutionStep = {
          tool: 'check_mint_eligibility',
          args: { collectionRef },
          result: rawDropText,
        };
        const finalized = await this.finalizeTurnResponse({
          ctx,
          userInput: userSummary,
          steps: [step],
          initialReply: reply,
          useSystemTts: Boolean(options?.useSystemTts),
        });
        const surfaces =
          finalized.a2uiSurfaces && finalized.a2uiSurfaces.length > 0
            ? finalized.a2uiSurfaces
            : [dropSurface];
        if (options?.persistence !== 'client-owned') {
          await this.persistChatTurnAndBroadcast({
            ctx,
            userText: userSummary,
            agentText: finalized.reply,
            steps: finalized.steps,
            receipts: finalized.receipts,
            charts: finalized.charts,
            a2uiSurfaces: surfaces,
            source: 'chat',
            persistence: options?.persistence,
            turnId: options?.turnId,
          });
        }
        return {
          ...finalized,
          a2uiSurfaces: surfaces,
        };
      }

      // Handle minimalist Collection Chooser navigation actions directly (zero LLM overhead)
      if (
        envelope.actionName === 'nft.select_collection' ||
        envelope.actionName === 'nft.open_launch_studio'
      ) {
        const rawCtx = envelope.context || {};
        const creatorIdentityId = await this.resolveCreatorIdentityIdForNft(ctx);
        const qtyRaw = Number(rawCtx.quantity);
        const quantity =
          Number.isFinite(qtyRaw) && qtyRaw >= 1 ? Math.min(10, Math.floor(qtyRaw)) : undefined;
        const recipientAddress =
          typeof rawCtx.recipientAddress === 'string' && rawCtx.recipientAddress.trim()
            ? rawCtx.recipientAddress.trim().slice(0, 120)
            : undefined;
        const projectUrl =
          typeof rawCtx.projectUrl === 'string' && rawCtx.projectUrl.trim()
            ? normalizePublicProjectUrl(rawCtx.projectUrl) || undefined
            : undefined;
        const rawTemplateKind = String(rawCtx.templateKind || 'collectible_pfp').trim();
        const allowedTemplates = new Set([
          'collectible_pfp',
          'event_ticket',
          'membership_pass',
          'gaming_asset',
          'soulbound_badge',
          'custom',
        ]);
        const templateKind = (
          allowedTemplates.has(rawTemplateKind) ? rawTemplateKind : 'collectible_pfp'
        ) as OpenNftArtStudioFastPathParams['templateKind'];
        const mode: 'dicebear' | 'upload' = rawCtx.mode === 'upload' ? 'upload' : 'dicebear';

        let matchedColl: NftCollectionRecord | null = null;
        let studioParams: OpenNftArtStudioFastPathParams;
        let userSummary: string;

        if (envelope.actionName === 'nft.select_collection') {
          const collectionRef = String(rawCtx.collectionRef || rawCtx.collectionName || '').trim();
          if (!collectionRef) {
            throw new Error('Missing collectionRef for collection selection.');
          }
          matchedColl = !isTestRunnerProcess()
            ? await getNftCollectionByIdOrName(collectionRef, creatorIdentityId).catch(() => null)
            : null;
          if (!matchedColl && !isTestRunnerProcess()) {
            throw new Error(`Collection "${collectionRef}" was not found.`);
          }
          const colName =
            matchedColl?.name ||
            (typeof rawCtx.collectionName === 'string' && rawCtx.collectionName.trim()) ||
            collectionRef;
          studioParams = {
            explicitArtPickerRequest: false,
            explicitNewCollectionRequest: false,
            shouldOfferCollectionChooser: false,
            intent: 'mint',
            ...(quantity ? { quantity } : {}),
            collectionRef: matchedColl?.collection_id || collectionRef,
            collectionName: colName,
            ...(recipientAddress ? { recipientAddress } : {}),
            ...(projectUrl ? { projectUrl } : {}),
            templateKind,
            mode,
          };
          userSummary = `Mint${quantity && quantity > 1 ? ` ${quantity} NFTs` : ' an NFT'} from "${colName}"`;
        } else {
          const draftName =
            typeof rawCtx.collectionName === 'string' && rawCtx.collectionName.trim()
              ? rawCtx.collectionName.trim().slice(0, 96)
              : typeof rawCtx.draftName === 'string' && rawCtx.draftName.trim()
                ? rawCtx.draftName.trim().slice(0, 96)
                : undefined;
          studioParams = {
            explicitArtPickerRequest: false,
            explicitNewCollectionRequest: true,
            shouldOfferCollectionChooser: false,
            intent: 'launch',
            ...(draftName ? { collectionName: draftName } : {}),
            ...(projectUrl ? { projectUrl } : {}),
            templateKind,
            mode,
          };
          userSummary = draftName
            ? `Create new NFT collection "${draftName}"`
            : 'Create a new NFT collection';
        }

        const { studioPayload, studioSurface, persistedSurface, step, reply } =
          this.buildNftStudioTurnArtifacts(studioParams, matchedColl, {
            autoOpenModal: true,
            viewerIdentityId: creatorIdentityId,
          });

        const finalized = await this.finalizeTurnResponse({
          ctx,
          userInput: userSummary,
          steps: [step],
          initialReply: reply,
          useSystemTts: Boolean(options?.useSystemTts),
        });

        if (options?.persistence !== 'client-owned') {
          await this.persistChatTurnAndBroadcast({
            ctx,
            userText: userSummary,
            agentText: finalized.reply,
            steps: finalized.steps,
            receipts: finalized.receipts,
            charts: finalized.charts,
            nftArtStudio: finalized.nftArtStudio ?? studioPayload,
            a2uiSurfaces: [persistedSurface],
            source: 'chat',
            persistence: options?.persistence,
            turnId: options?.turnId,
          });
        }

        return {
          ...finalized,
          nftArtStudio: finalized.nftArtStudio ?? studioPayload,
          a2uiSurfaces: [studioSurface],
        };
      }

      const mapped = mapA2UIActionToMcpTool(envelope);
      if (!mapped) {
        return {
          reply: 'Closed.',
          steps: [],
          receipts: [],
          policyId: '',
        };
      }

      const emit = createAgentProgressReporter(
        options?.onProgress,
        'wallet-execution-agent',
        'A2UI Action',
        undefined
      );
      emit('tool_exec', 'running', formatToolProgressLabel(mapped.toolName, mapped.toolArgs));

      const steps: ToolExecutionStep[] = [];
      let rawText = '';
      let isError = false;
      await this.runWithScopedMcp(ctx, async (mcpClient) => {
        const res = await mcpClient.callTool(mapped.toolName, mapped.toolArgs);
        rawText = res.rawText;
        isError = res.isError;
        steps.push({
          tool: mapped.toolName,
          args: mapped.toolArgs,
          result: rawText,
        });
      });

      emit('tool_exec', isError ? 'error' : 'done', isError ? 'Action error' : 'Action confirmed');

      let parsed: any = null;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = null;
      }

      let initialReply = '';
      if (isError || parsed?.ok === false) {
        const unwrapped = unwrapUserActionableToolError({
          tool: mapped.toolName,
          result: rawText,
        });
        initialReply =
          (unwrapped.handled ? unwrapped.reply : '') ||
          sanitizeUserFacingReply(
            String(parsed?.error || rawText || 'There was a problem completing your request.')
          );
      } else if (parsed?.status === 'REQUIRES_CLIENT_NEAR_INTENTS_SWAP' || parsed?.pendingNearIntentsSwap) {
        initialReply =
          String(parsed?.guidedReply || '').trim() ||
          'Prepared your bet ticket — tap Pay & Place Bet on screen to confirm.';
      } else if (parsed?.status === 'REQUIRES_CLIENT_ZK_PROOF' || parsed?.pendingZkIntent) {
        initialReply = describePendingZkIntentConversational(
          parsed?.pendingZkIntent || parsed
        );
      } else if (mapped.toolName === 'mint_nft' && parsed?.status === 'minted') {
        const count = Number(parsed?.mintedCount || parsed?.nfts?.length || 1);
        const firstName = parsed?.nfts?.[0]?.name || parsed?.name || 'your NFT';
        const phaseNote = parsed?.mintedPhase?.name ? ` (${parsed.mintedPhase.name} phase)` : '';
        const mysteryNote = parsed?.blindUnrevealed ? ' — mystery artwork awaits creator reveal' : '';
        const siteNote =
          parsed?.website && !String(parsed.website).includes('iwalletfi.vercel.app')
            ? ` linked to ${parsed.website}`
            : '';
        initialReply =
          count > 1
            ? `Done — I minted ${count} NFTs starting with "${firstName}"${phaseNote}${siteNote}${mysteryNote} on Sui. Check your receipt below.`
            : `Done — I minted "${firstName}"${phaseNote}${siteNote}${mysteryNote} on Sui. Check your receipt below.`;
      } else if (mapped.toolName === 'reveal_nft_collection' && parsed?.status === 'revealed') {
        const colName = parsed?.collectionName || mapped.toolArgs.collectionRef || 'your collection';
        const revCount = Number(parsed?.revealedCount ?? 0);
        initialReply = `Done — I revealed ${revCount} mystery edition${revCount === 1 ? '' : 's'} in "${colName}" on Sui! Check the unveiled artwork below.`;
      } else if (mapped.toolName === 'launch_nft_collection' && parsed?.status === 'launched') {
        const colName = parsed?.collection?.name || mapped.toolArgs.name || 'your collection';
        const siteNote =
          parsed?.website && !String(parsed.website).includes('iwalletfi.vercel.app')
            ? ` with official link ${parsed.website}`
            : '';
        initialReply = `Done — I launched "${colName}"${siteNote} on Sui with Display V2 & TransferPolicy. Check your receipt below.`;
      } else if (mapped.toolName === 'update_nft_collection' && parsed?.status === 'updated') {
        const colName = parsed?.collection?.name || mapped.toolArgs.collectionRef || 'your collection';
        initialReply = `Done — I updated "${colName}" on Sui${parsed?.website ? ` (${parsed.website})` : ''}.`;
      } else if (mapped.toolName === 'purchase_kiosk_nft' && parsed?.status === 'purchased') {
        const nftName = parsed?.nft?.name || mapped.toolArgs.nftRef || 'your NFT';
        const priceNote = parsed?.totalPaidSui ? ` for ${parsed.totalPaidSui} SUI` : '';
        initialReply = `Done — I purchased "${nftName}"${priceNote} on the Sui Kiosk marketplace. Check your receipt below.`;
      } else if (mapped.toolName === 'execute_spot_swap' && (parsed?.digest || parsed?.status === 'executed')) {
        initialReply = `Done — executed your guarded best-route swap (${mapped.toolArgs.amount} ${mapped.toolArgs.fromAsset} → ${mapped.toolArgs.toAsset}) on Sui. Check your receipt below.`;
      } else if (mapped.toolName === 'place_deepbook_limit_order' && (parsed?.digest || parsed?.orderId)) {
        initialReply = `Done — placed your guarded DeepBook BUY limit order (${mapped.toolArgs.quantity} ${mapped.toolArgs.baseAsset} @ $${mapped.toolArgs.price}). Check your receipt below.`;
      } else if (mapped.toolName === 'start_autopilot_session' && parsed?.cockpit) {
        const c = parsed.cockpit;
        initialReply = `Autopilot activated in Shadow Mode with $${c.initialDepositUsd} staked! Idle funds are earning ${c.safeHarbor.apyPct}% APY in ${c.safeHarbor.protocolLabel} (${c.safeHarbor.allocationPct}% Safe Harbor / ${c.activeTrading.allocationPct}% active micro-margin), with live 24/7 monitoring below.`;
      } else if (mapped.toolName === 'run_autopilot_scan' && parsed?.cockpit) {
        const c = parsed.cockpit;
        initialReply = `Completed live Autopilot scan (${c.cioDecision.regime.replace(/_/g, ' ')}, ${Math.round(c.cioDecision.confidence * 100)}% confidence). Equity is $${c.currentEquityUsd.toFixed(2)} with $${c.accruedYieldUsd.toFixed(4)} Safe Harbor yield accrued.`;
      } else if (mapped.toolName === 'pause_autopilot_to_yield' && parsed?.cockpit) {
        const c = parsed.cockpit;
        initialReply =
          mapped.toolArgs.action === 'resume'
            ? `Resumed Autopilot 24/7 micro-margin monitoring (${c.cioDecision.regime.replace(/_/g, ' ')}). Your live cockpit is updated below.`
            : `Paused directional trading — 100% of your $${c.currentEquityUsd.toFixed(2)} is now parked safely in ${c.safeHarbor.protocolLabel} (${c.safeHarbor.apyPct}% APY) continuing to earn passive yield.`;
      } else if (mapped.toolName === 'recall_autopilot_session' && parsed?.cockpit) {
        const c = parsed.cockpit;
        initialReply = `Recalled 100% of your Autopilot session ($${c.currentEquityUsd.toFixed(2)}, total P&L ${c.totalPnlUsd >= 0 ? '+' : ''}$${c.totalPnlUsd.toFixed(4)}) back to your IIdentityV2 vault.`;
      } else {
        initialReply =
          tryDeterministicToolReply(steps, mapped.userSummary) ||
          'Done — confirmed on Sui. Check your receipt below.';
      }

      const finalized = await this.finalizeTurnResponse({
        ctx,
        userInput: mapped.userSummary,
        steps,
        initialReply,
        useSystemTts: Boolean(options?.useSystemTts),
      });

      if (options?.persistence !== 'client-owned') {
        await this.persistChatTurnAndBroadcast({
          ctx,
          userText: mapped.userSummary,
          agentText: finalized.reply,
          steps: finalized.steps,
          receipts: finalized.receipts,
          charts: finalized.charts,
          nftArtStudio: finalized.nftArtStudio,
          a2uiSurfaces: finalized.a2uiSurfaces,
          pendingZkIntentId: finalized.pendingZkIntents?.[0]?.intentId,
          source: 'chat',
          persistence: options?.persistence,
          turnId: options?.turnId,
        });
      }

      return finalized;
    });
  }

  /**
   * Zero-LLM direct on-chain balance fast path for pure live wallet balance queries.
   * Skips OpenAI completions, pgvector memory recall, and unrelated DB lookups while
   * remaining 100% live on-chain and producing canonical `get_agent_wallet_assets` artifacts.
   */
  async readLiveBalanceFast(
    ctx: AgentExecutionContext,
    userInput: string,
    options?: Pick<
      AgentTurnOptions,
      'useSystemTts' | 'sharedMemory' | 'onMemoryAdvance' | 'onProgress' | 'persistence' | 'turnId' | 'signal'
    >
  ): Promise<AgentTurnResult> {
    assertExecutionContextParity(ctx);
    const signal = options?.signal;
    if (signal?.aborted) {
      throw new TurnCancelledError('Balance check cancelled by user');
    }

    return runWithExecutionContext(ctx, async () => {
      const emit = createAgentProgressReporter(
        options?.onProgress,
        'wallet-execution-agent',
        'iWallet',
        options?.sharedMemory?.versionTag
      );
      emit('live_balance', 'running', "I'm checking your live Sui vault balances now.");

      const snapshot = await getLiveVaultBalancesFast(ctx.user);
      if (signal?.aborted) {
        throw new TurnCancelledError('Balance check cancelled by user');
      }

      const steps: ToolExecutionStep[] = [
        {
          tool: 'get_agent_wallet_assets',
          args: {},
          result: JSON.stringify(snapshot),
        },
      ];

      const reply = truncateHexAddressesInText(
        tryDeterministicToolReply(steps, userInput) ||
          snapshot.message ||
          "You don't have an active iWallet vault yet."
      );

      if (options?.useSystemTts) {
        speakSystemTts(reply);
      }

      let sharedMemoryMeta: SharedMemoryLineageSummary | undefined;
      const baseMemory =
        options?.sharedMemory ?? createInitialSharedMemory(ctx, 'wallet-execution-agent');
      const walletSnapshot = extractWalletSnapshotFromSteps(steps);
      const observations: Array<{
        kind: SharedMemoryObservation['kind'];
        summary: string;
      }> = [];
      if (walletSnapshot) {
        const extraHeld = (walletSnapshot.heldTokens || [])
          .map((t) =>
            t.balance.toUpperCase().includes(t.symbol) ? t.balance : `${t.balance} ${t.symbol}`
          )
          .join(', ');
        observations.push({
          kind: 'wallet',
          summary: `Loaded wallet balances: ${walletSnapshot.suiBalance} SUI, ${walletSnapshot.usdcBalance} USDC${extraHeld ? `, ${extraHeld}` : ''}`,
        });
      }
      observations.push({
        kind: 'execution',
        summary: 'Executed get_agent_wallet_assets',
      });
      const nextState = advanceSharedMemory(baseMemory, {
        authorAgent: 'wallet-execution-agent',
        summary: 'Checked live wallet balances',
        ...(walletSnapshot ? { walletSnapshot } : {}),
        observations,
      });
      sharedMemoryMeta = summarizeSharedMemoryLineage(nextState);
      options?.onMemoryAdvance?.(nextState);

      emit('live_balance', 'done', 'Live balances ready', undefined, sharedMemoryMeta?.versionTag);

      const result: AgentTurnResult = {
        reply,
        steps,
        receipts: [],
        policyId: '',
        pendingDeposit: null,
        pendingConfirmation: null,
        pendingZkIntents: [],
        updatedVoicePersona: null,
        ...(sharedMemoryMeta ? { sharedMemoryMeta } : {}),
      };

      // Persist asynchronously when server-owned so live balance speech isn't blocked by DB writes
      if (options?.persistence !== 'client-owned') {
        void this.persistChatTurnAndBroadcast({
          ctx,
          userText: userInput,
          agentText: result.reply,
          steps: result.steps,
          receipts: result.receipts,
          source: 'chat',
          persistence: options?.persistence,
          turnId: options?.turnId,
        });
      }

      if (this.memory) {
        this.memory.ingestCompletedTurn({
          user: ctx.user,
          userInput,
          assistantReply: result.reply,
          steps,
        });
      }

      return result;
    });
  }

  /**
   * Zero-LLM direct SUI spot price, fiat conversion, and own-wallet valuation fast path.
   * Skips OpenAI completions, pgvector memory recall, and unrelated DB lookups while
   * returning canonical `get_sui_price` artifacts and deterministic formatting.
   */
  async readSuiPriceFast(
    ctx: AgentExecutionContext,
    userInput: string,
    options?: Pick<
      AgentTurnOptions,
      'useSystemTts' | 'sharedMemory' | 'onMemoryAdvance' | 'onProgress' | 'persistence' | 'turnId' | 'signal'
    > & {
      params?: PureSuiPriceFastPathParams;
      deps?: ExecuteGetSuiPriceDeps;
    }
  ): Promise<AgentTurnResult> {
    assertExecutionContextParity(ctx);
    const signal = options?.signal;
    if (signal?.aborted) {
      throw new TurnCancelledError('Price check cancelled by user');
    }

    const parsed = options?.params || parsePureSuiPriceFastPath(userInput) || {
      currency: 'USD',
      includeWalletValuation: false,
    };

    return runWithExecutionContext(ctx, async () => {
      const emit = createAgentProgressReporter(
        options?.onProgress,
        'wallet-execution-agent',
        'iWallet',
        options?.sharedMemory?.versionTag
      );
      emit('live_price', 'running', "I'm checking the live SUI price right now.");

      const priceDeps: ExecuteGetSuiPriceDeps | undefined = parsed.includeWalletValuation
        ? {
            getPortfolioFn: () => getLiveVaultBalancesFast(ctx.user),
            findAgentFn: async () =>
              ctx.vaultId ? { identity_id: ctx.vaultId } : findIWalletAgentStrict(ctx.user.address || ctx.user.agentId || ctx.user.gmail, undefined, { requireSpendCredentials: false }),
            ...options?.deps,
          }
        : options?.deps;

      const toolOut = await executeGetSuiPrice(
        {
          currency: parsed.currency,
          suiAmount: parsed.suiAmount,
          fiatAmount: parsed.fiatAmount,
          includeWalletValuation: parsed.includeWalletValuation,
        },
        ctx.user,
        priceDeps
      );
      if (signal?.aborted) {
        throw new TurnCancelledError('Price check cancelled by user');
      }

      const rawText =
        Array.isArray(toolOut?.content) && typeof toolOut.content[0]?.text === 'string'
          ? toolOut.content[0].text
          : JSON.stringify(toolOut);
      if (toolOut?.isError) {
        throw new Error(rawText.replace(/^Error[^:]*:\s*/i, '') || 'Unable to fetch live SUI price.');
      }

      const steps: ToolExecutionStep[] = [
        {
          tool: 'get_sui_price',
          args: {
            currency: parsed.currency,
            ...(parsed.suiAmount !== undefined ? { suiAmount: parsed.suiAmount } : {}),
            ...(parsed.fiatAmount !== undefined ? { fiatAmount: parsed.fiatAmount } : {}),
            includeWalletValuation: parsed.includeWalletValuation,
          },
          result: rawText,
        },
      ];

      const reply = truncateHexAddressesInText(
        tryDeterministicToolReply(steps, userInput) || 'Live SUI price updated.'
      );
      if (options?.useSystemTts) {
        speakSystemTts(reply);
      }

      const baseMemory =
        options?.sharedMemory ?? createInitialSharedMemory(ctx, 'wallet-execution-agent');
      const nextState = advanceSharedMemory(baseMemory, {
        authorAgent: 'wallet-execution-agent',
        summary: 'Checked live SUI price',
        observations: [{ kind: 'execution', summary: 'Executed get_sui_price' }],
      });
      const sharedMemoryMeta = summarizeSharedMemoryLineage(nextState);
      options?.onMemoryAdvance?.(nextState);
      emit('live_price', 'done', 'Live SUI price ready', undefined, sharedMemoryMeta?.versionTag);

      const result: AgentTurnResult = {
        reply,
        steps,
        receipts: [],
        policyId: '',
        pendingDeposit: null,
        pendingConfirmation: null,
        pendingZkIntents: [],
        updatedVoicePersona: null,
        sharedMemoryMeta,
      };

      if (options?.persistence !== 'client-owned') {
        void this.persistChatTurnAndBroadcast({
          ctx,
          userText: userInput,
          agentText: result.reply,
          steps: result.steps,
          receipts: result.receipts,
          source: 'chat',
          persistence: options?.persistence,
          turnId: options?.turnId,
        });
      }

      return result;
    });
  }

  /**
   * Zero-LLM direct on-chain Sui transaction history fast path for pulling up the
   * interactive History Panel (self or explicit @username / .iwallet.sui handle).
   */
  async readOnChainHistoryFast(
    ctx: AgentExecutionContext,
    userInput: string,
    options?: Pick<
      AgentTurnOptions,
      'useSystemTts' | 'sharedMemory' | 'onMemoryAdvance' | 'onProgress' | 'persistence' | 'turnId' | 'signal'
    > & {
      targetUser?: string;
    }
  ): Promise<AgentTurnResult> {
    assertExecutionContextParity(ctx);
    const signal = options?.signal;
    if (signal?.aborted) {
      throw new TurnCancelledError('History check cancelled by user');
    }

    const parsed = parsePureHistoryFastPath(userInput);
    const rawTarget = (options?.targetUser || parsed?.targetUser || '').trim();

    return runWithExecutionContext(ctx, async () => {
      const emit = createAgentProgressReporter(
        options?.onProgress,
        'wallet-execution-agent',
        'iWallet',
        options?.sharedMemory?.versionTag
      );
      emit('live_history', 'running', "I'm scanning your recent Sui transactions on-chain now.");

      const activeIWallet = await findIWalletAgentStrict(
        ctx.user.address || ctx.user.agentId || ctx.user.gmail,
        undefined,
        { requireSpendCredentials: false }
      ).catch(() => null);
      const ownIdentityId = (activeIWallet?.identity_id || ctx.user.agentId || '').trim();
      const ownSuins = (activeIWallet?.suins_name || '').trim() || null;

      let resolvedId = '';
      let resolvedSuins: string | null = null;
      let resolvedHandle: string | null = null;

      if (!rawTarget || rawTarget.toLowerCase() === 'me' || rawTarget.toLowerCase() === 'self') {
        resolvedId = ownIdentityId;
        resolvedSuins = ownSuins;
        if (resolvedSuins) {
          resolvedHandle = `@${extractSpokenLabel(resolvedSuins)}`;
        }
      } else if (/^0x[0-9a-fA-F]{16,}$/.test(rawTarget)) {
        resolvedId = rawTarget;
      } else {
        const cleanNoAt = rawTarget.replace(/^@+/, '').trim().toLowerCase();
        const candidateDomain = cleanNoAt.endsWith('.sui')
          ? cleanNoAt
          : `${extractSpokenLabel(cleanNoAt)}.${PLATFORM_SUINS_PARENT_DOMAIN}`;
        const resolvedSuinsRes = await resolveSuiNSName(candidateDomain).catch(() => null);
        if (!resolvedSuinsRes?.found || !resolvedSuinsRes.targetAddress) {
          throw new Error(
            `No verified on-chain iWallet user found for "${rawTarget}" (${candidateDomain}).`
          );
        }
        resolvedId = resolvedSuinsRes.targetAddress;
        resolvedSuins = (resolvedSuinsRes.name || candidateDomain).toLowerCase();
        resolvedHandle = `@${extractSpokenLabel(resolvedSuins)}`;
      }

      if (!resolvedId) {
        throw new Error(
          'No active iWallet vault found for your account yet. Complete Passkey onboarding first or provide a @username.'
        );
      }

      const history = await fetchIWalletOnChainHistory({
        identityId: resolvedId,
        limit: 100,
        fetchAll: true,
      });
      if (signal?.aborted) {
        throw new TurnCancelledError('History check cancelled by user');
      }

      const isSelf = Boolean(
        ownIdentityId && ownIdentityId.toLowerCase() === resolvedId.toLowerCase()
      );
      const finalSuins = resolvedSuins || history.subjectSuinsName || (isSelf ? ownSuins : null);
      const finalHandle =
        resolvedHandle ||
        history.subjectHandle ||
        (finalSuins ? `@${extractSpokenLabel(finalSuins)}` : null);

      const historyPayload = {
        ...history,
        isSelf,
        handle: finalHandle,
        agentName: isSelf ? activeIWallet?.name || null : null,
        suinsName: finalSuins,
      };

      const steps: ToolExecutionStep[] = [
        {
          tool: 'get_iwallet_onchain_history',
          args: {
            limit: 100,
            fetchAll: true,
            ...(rawTarget ? { targetUser: rawTarget } : {}),
          },
          result: JSON.stringify(historyPayload),
        },
      ];

      const reply = truncateHexAddressesInText(
        tryDeterministicToolReply(steps, userInput) ||
          "I've pulled up your recent on-chain Sui history on screen."
      );
      if (options?.useSystemTts) {
        speakSystemTts(reply);
      }

      const baseMemory =
        options?.sharedMemory ?? createInitialSharedMemory(ctx, 'wallet-execution-agent');
      const nextState = advanceSharedMemory(baseMemory, {
        authorAgent: 'wallet-execution-agent',
        summary: 'Loaded on-chain transaction history',
        observations: [{ kind: 'execution', summary: 'Executed get_iwallet_onchain_history' }],
      });
      const sharedMemoryMeta = summarizeSharedMemoryLineage(nextState);
      options?.onMemoryAdvance?.(nextState);
      emit('live_history', 'done', 'On-chain history ready', undefined, sharedMemoryMeta?.versionTag);

      const result: AgentTurnResult = {
        reply,
        steps,
        receipts: [],
        policyId: '',
        pendingDeposit: null,
        pendingConfirmation: null,
        pendingZkIntents: [],
        updatedVoicePersona: null,
        historyPanel: historyPayload,
        sharedMemoryMeta,
      };

      if (options?.persistence !== 'client-owned') {
        void this.persistChatTurnAndBroadcast({
          ctx,
          userText: userInput,
          agentText: result.reply,
          steps: result.steps,
          receipts: result.receipts,
          source: 'chat',
          persistence: options?.persistence,
          turnId: options?.turnId,
        });
      }

      return result;
    });
  }

  /**
   * Zero-LLM direct read-only DeepBook V3 fast path for pools, quotes, L2 orderbooks, and open orders.
   */
  async readDeepBookFast(
    ctx: AgentExecutionContext,
    userInput: string,
    options?: Pick<
      AgentTurnOptions,
      'useSystemTts' | 'sharedMemory' | 'onMemoryAdvance' | 'onProgress' | 'persistence' | 'turnId' | 'signal'
    > & {
      parsed?: PureDeepBookReadFastPath;
    }
  ): Promise<AgentTurnResult> {
    assertExecutionContextParity(ctx);
    const signal = options?.signal;
    if (signal?.aborted) {
      throw new TurnCancelledError('DeepBook check cancelled by user');
    }
    const parsed = options?.parsed || parsePureDeepBookReadFastPath(userInput);
    if (!parsed) {
      throw new Error('Request is not eligible for DeepBook read fast path.');
    }

    return runWithExecutionContext(ctx, async () => {
      const emit = createAgentProgressReporter(
        options?.onProgress,
        'wallet-execution-agent',
        'iWallet',
        options?.sharedMemory?.versionTag
      );
      emit('deepbook_read', 'running', formatToolProgressLabel(parsed.tool, parsed.args));

      let rawResult: unknown;
      let fastReadError: string | null = null;
      try {
        if (parsed.tool === 'get_best_swap_quote') {
          const quoted = await spotProtocolRouterSingleton.getBestSwapQuote(parsed.args);
          rawResult = {
            ...quoted,
            bestRoute: sanitizeSpotRouteForJson(quoted.bestRoute),
            bestExecutableRoute: quoted.bestExecutableRoute
              ? sanitizeSpotRouteForJson(quoted.bestExecutableRoute)
              : null,
            allRoutes: quoted.allRoutes.map(sanitizeSpotRouteForJson),
          };
        } else if (parsed.tool === 'get_deepbook_pools') {
          rawResult = await listDeepBookPools();
        } else if (parsed.tool === 'get_deepbook_quote') {
          rawResult = await getDeepBookQuote(parsed.args);
        } else if (parsed.tool === 'get_deepbook_orderbook') {
          rawResult = await getDeepBookOrderBook(parsed.args);
        } else {
          rawResult = await getDeepBookOrdersAndBalances(parsed.args);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/TOKEN_NOT_FOUND/i.test(msg)) {
          const symMatch = msg.match(/token\s+"([^"]+)"/i);
          const badSym = symMatch?.[1] || 'that token';
          fastReadError = `I couldn't find a Sui token matching "${badSym}". Try a Sui ticker like SUI, USDC, BLUE, LOFI, DEEP, WAL, NAVX, or afSUI.`;
        } else if (/NO_SPOT_ROUTE/i.test(msg)) {
          fastReadError = `I couldn't find active liquidity for that swap pair across Cetus, Aftermath, 7K, Bluefin, or DeepBook right now.`;
        } else {
          throw err;
        }
        rawResult = { ok: false, error: fastReadError };
      }
      if (signal?.aborted) {
        throw new TurnCancelledError('DeepBook check cancelled by user');
      }

      const steps: ToolExecutionStep[] = [
        {
          tool: parsed.tool,
          args: parsed.args,
          result: JSON.stringify(rawResult),
        },
      ];

      const reply = truncateHexAddressesInText(
        fastReadError || tryDeterministicToolReply(steps, userInput) || 'Live Sui quote data loaded.'
      );
      if (options?.useSystemTts) {
        speakSystemTts(reply);
      }

      const baseMemory =
        options?.sharedMemory ?? createInitialSharedMemory(ctx, 'wallet-execution-agent');
      const nextState = advanceSharedMemory(baseMemory, {
        authorAgent: 'wallet-execution-agent',
        summary: `Checked DeepBook (${parsed.tool})`,
        observations: [{ kind: 'execution', summary: `Executed ${parsed.tool}` }],
      });
      const sharedMemoryMeta = summarizeSharedMemoryLineage(nextState);
      options?.onMemoryAdvance?.(nextState);
      emit('deepbook_read', 'done', 'DeepBook data ready', undefined, sharedMemoryMeta?.versionTag);

      const result: AgentTurnResult = {
        reply,
        steps,
        receipts: [],
        policyId: '',
        pendingDeposit: null,
        pendingConfirmation: null,
        pendingZkIntents: [],
        updatedVoicePersona: null,
        sharedMemoryMeta,
      };

      if (options?.persistence !== 'client-owned') {
        void this.persistChatTurnAndBroadcast({
          ctx,
          userText: userInput,
          agentText: result.reply,
          steps: result.steps,
          receipts: result.receipts,
          source: 'chat',
          persistence: options?.persistence,
          turnId: options?.turnId,
        });
      }

      return result;
    });
  }

  /**
   * Zero-LLM direct single-step transfer executor for pre-validated explicit sends
   * (already evaluated by Risk Guard). Preserves the 3s voice cancel window, full isolated
   * MCP session subprocess security, and deterministic confirmation / ZK proof replies.
   */
  async executeDirectSendFast(
    ctx: AgentExecutionContext,
    userInput: string,
    args: {
      recipientAddress: string;
      asset: string;
      amount: number | string;
      confirmed?: boolean;
    },
    options?: Pick<
      AgentTurnOptions,
      'useSystemTts' | 'sharedMemory' | 'onMemoryAdvance' | 'onProgress' | 'persistence' | 'turnId' | 'signal' | 'cancelWindow'
    >
  ): Promise<AgentTurnResult> {
    assertExecutionContextParity(ctx);
    const signal = options?.signal;
    const assertNotAborted = () => {
      if (signal?.aborted) {
        throw new TurnCancelledError('Transfer cancelled by user');
      }
    };
    assertNotAborted();

    const serverConfirmed = Boolean(args.confirmed || isServerConfirmedTransferActive());
    const sendArgs: Record<string, any> = {
      recipientAddress: String(args.recipientAddress || '').trim(),
      asset: String(args.asset || 'SUI').trim().toUpperCase(),
      amount: args.amount,
      confirmed: serverConfirmed,
    };

    return runWithExecutionContext(ctx, async () => {
      const emit = createAgentProgressReporter(
        options?.onProgress,
        'wallet-execution-agent',
        'iWallet',
        options?.sharedMemory?.versionTag
      );

      if (
        options?.cancelWindow &&
        options.cancelWindow.ms > 0 &&
        willExecuteWithoutPreview('send_asset', sendArgs)
      ) {
        emit(
          'cancel_window:send_asset:1',
          'running',
          formatCancelWindowLabel('send_asset', sendArgs, options.cancelWindow.ms),
          undefined,
          undefined,
          true
        );
        await waitForCancelWindow(
          options.cancelWindow.ms,
          signal,
          options.cancelWindow.releaseSignal
        );
        emit('cancel_window:send_asset:1', 'done', 'Proceeding with your transfer');
      }

      assertNotAborted();
      emit('tool', 'running', formatToolProgressLabel('send_asset', sendArgs));

      const steps: ToolExecutionStep[] = [];
      let rawText = '';
      let isError = false;
      await this.runWithScopedMcp(ctx, async (mcpClient) => {
        const res = serverConfirmed
          ? await runWithServerConfirmedTransfer(() => mcpClient.callTool('send_asset', sendArgs))
          : await mcpClient.callTool('send_asset', sendArgs);
        rawText = res.rawText;
        isError = res.isError;
        steps.push({
          tool: 'send_asset',
          args: sendArgs,
          result: rawText,
        });
      });

      emit(
        'tool:send_asset:1:0',
        isError ? 'error' : 'done',
        isError ? 'Issue preparing your transfer' : 'Transfer prepared'
      );

      let initialReply =
        tryDeterministicToolReply(steps, userInput) ||
        (isError
          ? rawText.replace(/^(?:Error[^:]*|[a-z][a-z0-9_]*\s+failed):\s*/i, '').trim() ||
            'I ran into an issue with that transfer.'
          : 'Transfer request processed.');
      if (!initialReply) {
        initialReply = 'Transfer request processed.';
      }

      const finalized = await this.finalizeTurnResponse({
        ctx,
        userInput,
        steps,
        initialReply,
        useSystemTts: Boolean(options?.useSystemTts),
        sharedMemory: options?.sharedMemory,
        onMemoryAdvance: options?.onMemoryAdvance,
      });

      if (options?.persistence !== 'client-owned') {
        await this.persistChatTurnAndBroadcast({
          ctx,
          userText: userInput,
          agentText: finalized.reply,
          steps: finalized.steps,
          receipts: finalized.receipts,
          charts: finalized.charts,
          nftArtStudio: finalized.nftArtStudio,
          pendingZkIntentId:
            Array.isArray(finalized.pendingZkIntents) && finalized.pendingZkIntents[0]?.intentId
              ? String(finalized.pendingZkIntents[0].intentId)
              : undefined,
          source: 'chat',
          persistence: options?.persistence,
          turnId: options?.turnId,
        });
      }

      return finalized;
    });
  }

  /**
   * Zero-LLM deterministic cross-chain NEAR Intents executor for exact grounded intents
   * (e.g. "send SUI equivalent to 1 XLM to @test", "send 0.5 SUI from my XLM to @test",
   * "swap 5 XLM to SUI", "quote 2 XLM to SUI").
   * Eliminates LLM direction inversion and Sui-zero-balance refusals structurally.
   */
  async executeNearIntentsFast(
    ctx: AgentExecutionContext,
    userInput: string,
    intent: GroundedCrossChainIntent,
    options?: Pick<
      AgentTurnOptions,
      'useSystemTts' | 'sharedMemory' | 'onMemoryAdvance' | 'onProgress' | 'persistence' | 'turnId' | 'signal' | 'cancelWindow'
    >
  ): Promise<AgentTurnResult> {
    assertExecutionContextParity(ctx);
    const signal = options?.signal;
    const assertNotAborted = () => {
      if (signal?.aborted) {
        throw new TurnCancelledError('Cross-chain operation cancelled by user');
      }
    };
    assertNotAborted();

    const toolName =
      intent.action === 'quote_swap' ? 'near_intents_quote_swap' : 'near_intents_prepare_swap';
    const toolArgs: Record<string, any> = {
      originAsset: intent.originAsset,
      ...(intent.originChain ? { originChain: intent.originChain } : {}),
      destinationAsset: intent.destinationAsset,
      ...(intent.destinationChain ? { destinationChain: intent.destinationChain } : {}),
      amount: intent.amount,
      ...(intent.swapType ? { swapType: intent.swapType } : {}),
      ...(intent.recipient ? { recipient: intent.recipient } : {}),
    };

    return runWithExecutionContext(ctx, async () => {
      const emit = createAgentProgressReporter(
        options?.onProgress,
        'wallet-execution-agent',
        'iWallet',
        options?.sharedMemory?.versionTag
      );

      assertNotAborted();
      emit('tool', 'running', formatToolProgressLabel(toolName, toolArgs));

      const steps: ToolExecutionStep[] = [];
      let rawText = '';
      let isError = false;
      await this.runWithScopedMcp(ctx, async (mcpClient) => {
        const res = await mcpClient.callTool(toolName, toolArgs);
        rawText = res.rawText;
        isError = res.isError;
        steps.push({
          tool: toolName,
          args: toolArgs,
          result: rawText,
        });
      });

      emit(
        `tool:${toolName}:1:0`,
        isError ? 'error' : 'done',
        isError ? 'Issue preparing cross-chain route' : 'Cross-chain route ready'
      );

      let initialReply =
        tryDeterministicToolReply(steps, userInput) ||
        (isError
          ? rawText.replace(/^(?:Error[^:]*|[a-z][a-z0-9_]*\s+failed):\s*/i, '').trim() ||
            'I ran into an issue preparing that cross-chain route.'
          : 'Cross-chain route prepared.');
      if (!initialReply) {
        initialReply = 'Cross-chain route prepared.';
      }

      const finalized = await this.finalizeTurnResponse({
        ctx,
        userInput,
        steps,
        initialReply,
        useSystemTts: Boolean(options?.useSystemTts),
        sharedMemory: options?.sharedMemory,
        onMemoryAdvance: options?.onMemoryAdvance,
      });

      if (options?.persistence !== 'client-owned') {
        await this.persistChatTurnAndBroadcast({
          ctx,
          userText: userInput,
          agentText: finalized.reply,
          steps: finalized.steps,
          receipts: finalized.receipts,
          charts: finalized.charts,
          nftArtStudio: finalized.nftArtStudio,
          source: 'chat',
          persistence: options?.persistence,
          turnId: options?.turnId,
        });
      }

      return finalized;
    });
  }

  async runTurn(
    ctx: AgentExecutionContext,
    userInput: string,
    options?: AgentTurnOptions
  ): Promise<AgentTurnResult> {
    assertExecutionContextParity(ctx);
    const useSystemTts = Boolean(options?.useSystemTts);
    const signal = options?.signal;
    const assertNotAborted = () => {
      if (signal?.aborted) {
        throw new TurnCancelledError('Agent turn cancelled by user');
      }
    };
    assertNotAborted();

    // Fast path for pure live wallet balance queries (skips pending confirmation DB lookup,
    // pgvector recall, context DB queries, and OpenAI completions entirely — 0 LLM latency).
    const canUseFastBalance =
      !options?.pendingConfirmation &&
      isPureLiveBalanceFastPathEligible(userInput) &&
      (!options?.specialist || options.specialist.agentId === 'wallet');
    if (canUseFastBalance) {
      return this.readLiveBalanceFast(ctx, userInput, {
        useSystemTts,
        sharedMemory: options?.sharedMemory,
        onMemoryAdvance: options?.onMemoryAdvance,
        onProgress: options?.onProgress,
        persistence: options?.persistence,
        turnId: options?.turnId,
        signal,
      });
    }

    // Zero-LLM direct read fast paths on live MCP instances (skips OpenAI + pgvector on pure reads)
    if (!options?.pendingConfirmation && this.mcp instanceof McpService && !isTestRunnerProcess()) {
      const browseMarketplace =
        !options?.specialist || options.specialist.agentId === 'nft'
          ? parseBrowseNftMarketplaceFastPath(userInput)
          : null;
      if (browseMarketplace) {
        return this.browseNftMarketplaceFast(ctx, userInput, {
          useSystemTts,
          sharedMemory: options?.sharedMemory,
          onMemoryAdvance: options?.onMemoryAdvance,
          onProgress: options?.onProgress,
          persistence: options?.persistence,
          turnId: options?.turnId,
          signal,
        });
      }

      const openArtStudio =
        !options?.specialist || options.specialist.agentId === 'nft'
          ? parseOpenNftArtStudioFastPath(userInput, options?.selectedNftArtwork)
          : null;
      if (openArtStudio) {
        return this.openNftArtStudioFast(ctx, userInput, openArtStudio, {
          useSystemTts,
          sharedMemory: options?.sharedMemory,
          onMemoryAdvance: options?.onMemoryAdvance,
          onProgress: options?.onProgress,
          persistence: options?.persistence,
          turnId: options?.turnId,
          signal,
        });
      }

      const purePrice =
        !options?.specialist || options.specialist.agentId === 'market'
          ? parsePureSuiPriceFastPath(userInput)
          : null;
      if (purePrice) {
        return this.readSuiPriceFast(ctx, userInput, {
          useSystemTts,
          sharedMemory: options?.sharedMemory,
          onMemoryAdvance: options?.onMemoryAdvance,
          onProgress: options?.onProgress,
          persistence: options?.persistence,
          turnId: options?.turnId,
          signal,
          params: purePrice,
        });
      }

      const pureHistory =
        !options?.specialist || options.specialist.agentId === 'wallet'
          ? parsePureHistoryFastPath(userInput)
          : null;
      if (pureHistory) {
        return this.readOnChainHistoryFast(ctx, userInput, {
          useSystemTts,
          sharedMemory: options?.sharedMemory,
          onMemoryAdvance: options?.onMemoryAdvance,
          onProgress: options?.onProgress,
          persistence: options?.persistence,
          turnId: options?.turnId,
          signal,
          targetUser: pureHistory.targetUser,
        });
      }

      const pureDeepBook =
        !options?.specialist || options.specialist.agentId === 'deepbook'
          ? parsePureDeepBookReadFastPath(userInput)
          : null;
      if (pureDeepBook) {
        return this.readDeepBookFast(ctx, userInput, {
          useSystemTts,
          sharedMemory: options?.sharedMemory,
          onMemoryAdvance: options?.onMemoryAdvance,
          onProgress: options?.onProgress,
          persistence: options?.persistence,
          turnId: options?.turnId,
          signal,
          parsed: pureDeepBook,
        });
      }

      // Deterministic zero-LLM cross-chain NEAR Intents fast-path for exact grounded intents
      // (e.g. "send SUI equivalent to 1 XLM to @test", "send 0.5 SUI from my XLM to @test",
      // "swap 5 XLM to SUI") — eliminates direction inversion & zero-balance refusals.
      const exactCrossChain =
        !options?.specialist || options.specialist.agentId === 'wallet'
          ? groundCrossChainIntent(userInput)
          : null;
      if (
        exactCrossChain &&
        exactCrossChain.confidence === 'exact' &&
        (exactCrossChain.action === 'prepare_swap' || exactCrossChain.action === 'quote_swap') &&
        exactCrossChain.originAsset &&
        exactCrossChain.destinationAsset &&
        typeof exactCrossChain.amount === 'number' &&
        exactCrossChain.amount > 0
      ) {
        return this.executeNearIntentsFast(ctx, userInput, exactCrossChain, {
          useSystemTts,
          sharedMemory: options?.sharedMemory,
          onMemoryAdvance: options?.onMemoryAdvance,
          onProgress: options?.onProgress,
          persistence: options?.persistence,
          turnId: options?.turnId,
          signal,
          cancelWindow: options?.cancelWindow,
        });
      }
    }

    return runWithExecutionContext(ctx, async () => {
      if (this.mcp instanceof McpService && !isTestRunnerProcess()) {
        this.mcp.prewarmForUser(ctx.user);
      }
      const hasClientHistory = Array.isArray(options?.history) && options.history.length > 0;
      const activeHistoryCtx = options?.activeHistoryContext;
      const preliminaryDomains = classifyTurnDomains(userInput, hasClientHistory ? options!.history : undefined, {
        hasPendingConfirmation: Boolean(options?.pendingConfirmation?.domain),
        hasActiveHistoryPanel: Boolean(activeHistoryCtx?.rows?.length),
      });
      const shouldPreloadMemory =
        Boolean(this.memory) && shouldRecallMemoryForTurn(userInput, preliminaryDomains);

      const emptyMemory = {
        facts: [] as AgentUserFact[],
        semanticMemories: [] as AgentSemanticMemory[],
        promptBlock: '',
      };

      const [serverPending, fetchedHistory, preloadedMemory, activeBulkPayoutDraft] = await Promise.all([
        this.readScopedPendingConfirmation(ctx),
        !hasClientHistory && this.memory
          ? getRecentChatHistoryFromDb(ctx.suiAddress, ctx.user.gmail, 36).catch(() => [])
          : Promise.resolve(hasClientHistory ? options!.history! : []),
        shouldPreloadMemory
          ? this.memory!.recallForTurn(ctx.user, userInput).catch(() => emptyMemory)
          : Promise.resolve(null),
        !isTestRunnerProcess()
          ? getBulkPayoutDraftFromDb({
              userAddress: ctx.suiAddress,
              gmail: ctx.user.gmail,
            }).catch(() => null)
          : Promise.resolve(null),
      ]);

      const rawReqPending =
        options?.pendingConfirmation &&
        (options.pendingConfirmation.domain || options.pendingConfirmation.targetAddress)
          ? {
              handle: String(options.pendingConfirmation.handle || ''),
              domain: String(
                options.pendingConfirmation.domain || options.pendingConfirmation.targetAddress || ''
              ),
              spelledLetters: String(options.pendingConfirmation.spelledLetters || ''),
              spelledSpeech: String(options.pendingConfirmation.spelledSpeech || ''),
              targetAddress: String(options.pendingConfirmation.targetAddress || ''),
              shortAddress: options.pendingConfirmation.shortAddress
                ? String(options.pendingConfirmation.shortAddress)
                : undefined,
              isExternal: Boolean(options.pendingConfirmation.isExternal),
              recipientType: options.pendingConfirmation.recipientType,
              asset: String(options.pendingConfirmation.asset || 'SUI'),
              amount: String(options.pendingConfirmation.amount || ''),
              exactMatch: Boolean(options.pendingConfirmation.exactMatch),
              createdAtMs: options.pendingConfirmation.createdAtMs,
            }
          : null;
      const reqPending =
        rawReqPending && !isPendingConfirmationExpired(rawReqPending) ? rawReqPending : null;
      const activePending = reqPending || serverPending;
      const confirmIntent = activePending
        ? extractConfirmationIntent(userInput, activePending.domain || activePending.targetAddress)
        : 'other';

      if (activePending && confirmIntent === 'cancel') {
        await this.writeScopedPendingConfirmation(ctx, null);
        const cancelReply = 'Transfer cancelled. Who would you like to send to instead?';
        if (useSystemTts) speakSystemTts(cancelReply);
        return {
          reply: cancelReply,
          steps: [],
          receipts: [],
          policyId: (await getLatestPolicyFromDb(ctx.suiAddress).catch(() => '')) || '',
          pendingDeposit: null,
          pendingConfirmation: null,
          pendingZkIntents: [],
        };
      }

      if (activePending && confirmIntent === 'confirm') {
        await this.writeScopedPendingConfirmation(ctx, null);
        const sendRecipient =
          activePending.recipientType === 'external_address' && activePending.targetAddress
            ? activePending.targetAddress
            : activePending.domain || activePending.targetAddress;
        const confirmLabel =
          activePending.recipientType === 'external_address'
            ? activePending.shortAddress ||
              (activePending.targetAddress.length > 14
                ? `${activePending.targetAddress.slice(0, 6)}…${activePending.targetAddress.slice(-4)}`
                : activePending.targetAddress)
            : activePending.domain;
        const sendArgs: Record<string, any> = {
          recipientAddress: sendRecipient,
          asset: activePending.asset || 'SUI',
          ...(activePending.amount ? { amount: activePending.amount } : {}),
          confirmed: true,
        };
        const steps: ToolExecutionStep[] = [];
        let rawText = '';
        await this.runWithScopedMcp(ctx, async (mcpClient) => {
          const res = await runWithServerConfirmedTransfer(() =>
            mcpClient.callTool('send_asset', sendArgs)
          );
          rawText = res.rawText;
          steps.push({
            tool: 'send_asset',
            args: sendArgs,
            result: rawText,
          });
        });

        let initialReply = activePending.isExternal
          ? `Confirmed external transfer to ${confirmLabel}.`
          : `Confirmed ${activePending.handle || confirmLabel} (${confirmLabel}).`;
        try {
          const parsed = JSON.parse(rawText);
          if (parsed?.status === 'REQUIRES_CLIENT_ZK_PROOF') {
            const amtPart = activePending.amount
              ? `${activePending.amount} ${activePending.asset || 'SUI'}`
              : activePending.asset || 'SUI';
            initialReply = `Got it — I'm sending ${amtPart} to ${confirmLabel} right now.`;
          } else if (parsed?.digest) {
            initialReply = `Sent ${parsed.amountFormatted || `${activePending.amount} ${activePending.asset}`} to ${confirmLabel}.`;
          } else if (parsed?.status === 'NEEDS_CONFIRMATION' && parsed?.instruction) {
            initialReply = String(parsed.instruction);
          } else if (rawText.startsWith('Error')) {
            initialReply = rawText.replace(/^Error[^:]*:\s*/i, '');
          }
        } catch {
          if (rawText) initialReply = rawText;
        }

        const confirmedRes = await this.finalizeTurnResponse({
          ctx,
          steps,
          initialReply,
          useSystemTts,
          sharedMemory: options?.sharedMemory,
          onMemoryAdvance: options?.onMemoryAdvance,
        });
        await this.persistChatTurnAndBroadcast({
          ctx,
          userText: userInput,
          agentText: confirmedRes.reply,
          steps: confirmedRes.steps,
          receipts: confirmedRes.receipts,
          charts: confirmedRes.charts,
          pendingZkIntentId:
            Array.isArray(confirmedRes.pendingZkIntents) && confirmedRes.pendingZkIntents[0]?.intentId
              ? String(confirmedRes.pendingZkIntents[0].intentId)
              : undefined,
          source: 'chat',
          persistence: options?.persistence,
          turnId: options?.turnId,
        });
        return confirmedRes;
      }

      if (serverPending && confirmIntent === 'other') {
        await this.writeScopedPendingConfirmation(ctx, null);
      }

      const rawHistory = fetchedHistory;

      const smartWindow = buildSmartContextWindow({
        userInput,
        history: rawHistory,
      });

      const domains = classifyTurnDomains(userInput, rawHistory, {
        hasPendingConfirmation: Boolean(activePending?.domain),
        hasActiveHistoryPanel: Boolean(activeHistoryCtx?.rows?.length),
        hasActiveBulkPayoutDraft: Boolean(
          activeBulkPayoutDraft &&
            Array.isArray((activeBulkPayoutDraft as any).items) &&
            (activeBulkPayoutDraft as any).items.length > 0
        ),
      });

      const needsMemoryRecall = Boolean(this.memory) && shouldRecallMemoryForTurn(userInput, domains);
      const recalledMemory = preloadedMemory
        ? preloadedMemory
        : needsMemoryRecall
          ? await this.memory!.recallForTurn(ctx.user, userInput).catch(() => emptyMemory)
          : emptyMemory;

      const budgetedMemory = pruneMemoryForTurnBudget({
        userInput,
        domains,
        facts: recalledMemory.facts || [],
        semanticMemories: recalledMemory.semanticMemories || [],
      });

      const emit = createAgentProgressReporter(
        options?.onProgress,
        'wallet-execution-agent',
        'iWallet',
        options?.sharedMemory?.versionTag
      );
      emit('routing', 'running', "I'm checking your vault details…");

      const crossChainClarification = domains.has('near_intents')
        ? detectCrossChainFundingClarification(userInput, rawHistory, {
            groundedAliases: groundEntitiesFromMemory(userInput, recalledMemory.facts || []),
          })
        : null;

      const specialist = options?.specialist;
      if (specialist?.agentId === 'scheduler') {
        domains.add('scheduled_payments');
      } else if (specialist?.agentId === 'onramp') {
        domains.clear();
        domains.add('naira_onramp');
      } else if (specialist?.agentId === 'offramp') {
        domains.clear();
        domains.add('naira_offramp');
      }
      const baseContextPacket = await this.buildTurnContextPrompt({
        ctx,
        userInput,
        domains,
        recalledFacts: recalledMemory.facts || [],
        memoryPromptBlock: budgetedMemory.promptBlock,
        sessionDigest: smartWindow.sessionDigest,
        pendingConfirmation: activePending,
        activeHistoryContext: activeHistoryCtx,
        selectedNftArtwork: options?.selectedNftArtwork ?? null,
        activeBulkPayoutDraft,
        sharedMemory: options?.sharedMemory,
        recentHistory: rawHistory,
        crossChainClarification,
      });

      const contextPacket = specialist
        ? `${baseContextPacket}\n<scope>${specialist.agentId}: ${capabilityCard(specialist.agentId).specialization}. Use mounted tools only.${specialist.blackboardSliceContext ? ` ${specialist.blackboardSliceContext}` : ''}</scope>`
        : baseContextPacket;

      const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
        {
          role: 'system',
          content: contextPacket,
        },
        ...smartWindow.messages,
        { role: 'user', content: userInput },
      ];

      const steps: ToolExecutionStep[] = [];
      const rawScopedTools = specialist
        ? selectScopedToolsForSpecialist(
            this.mcp.getOpenAITools(),
            specialist.agentId,
            userInput,
            rawHistory
          )
        : selectScopedToolsForTurn(this.mcp.getOpenAITools(), domains, userInput, rawHistory);
      // Structural anti-hallucination gate: when external-chain funding is missing required
      // parameters (amount, source token, or preferred Sui/Stellar destination vault), withhold
      // `near_intents_prepare_swap` / `near_intents_quote_swap` for this turn so the LLM asks
      // the user cleanly instead of fabricating a placeholder quote (e.g. 10 USDC -> SUI).
      const scopedTools = crossChainClarification
        ? rawScopedTools.filter(
            (t) =>
              t.type !== 'function' ||
              (t.function.name !== 'near_intents_prepare_swap' &&
                t.function.name !== 'near_intents_quote_swap')
          )
        : rawScopedTools;
      emit('routing', 'done', 'Loaded vault context');

      assertNotAborted();
      const openAiReqOpts = signal ? { signal } : undefined;
      let response = await this.openai.chat.completions.create(
        {
          model: MODEL_ID,
          messages,
          ...(scopedTools.length > 0
            ? {
                tools: scopedTools,
                tool_choice: 'auto' as const,
              }
            : {}),
        },
        openAiReqOpts
      );

      let msg = response.choices[0]?.message;
      if (
        domains.has('yield_autopilot') &&
        (!msg?.tool_calls || msg.tool_calls.length === 0) &&
        scopedTools.some(
          (t) => t.type === 'function' && t.function.name === 'get_autopilot_status'
        )
      ) {
        assertNotAborted();
        response = await this.openai.chat.completions.create(
          {
            model: MODEL_ID,
            messages,
            tools: scopedTools,
            tool_choice: {
              type: 'function',
              function: { name: 'get_autopilot_status' },
            },
          },
          openAiReqOpts
        );
        msg = response.choices[0]?.message;
      } else if (
        domains.has('market_forecast') &&
        (!msg?.tool_calls || msg.tool_calls.length === 0) &&
        /\b(?:prediction\s+markets?|polymarket|kelly(?:\s+sizing)?|on-chain\s+prediction|place\s+a\s+bet|\bbets?\b|\bwagers?\b|yes\s*\/\s*no|\bodds\b)\b/i.test(
          userInput
        ) &&
        scopedTools.some(
          (t) => t.type === 'function' && t.function.name === 'list_prediction_markets'
        )
      ) {
        assertNotAborted();
        response = await this.openai.chat.completions.create(
          {
            model: MODEL_ID,
            messages,
            tools: scopedTools,
            tool_choice: {
              type: 'function',
              function: { name: 'list_prediction_markets' },
            },
          },
          openAiReqOpts
        );
        msg = response.choices[0]?.message;
      } else if (
        domains.has('market_forecast') &&
        (!msg?.tool_calls || msg.tool_calls.length === 0) &&
        !/\b(?:prediction\s+markets?|polymarket|kelly(?:\s+sizing)?|on-chain\s+prediction|place\s+a\s+bet|\bbets?\b|\bwagers?\b|yes\s*\/\s*no|\bodds\b)\b/i.test(
          userInput
        ) &&
        scopedTools.some(
          (t) => t.type === 'function' && t.function.name === 'predict_market_outlook'
        )
      ) {
        assertNotAborted();
        response = await this.openai.chat.completions.create(
          {
            model: MODEL_ID,
            messages,
            tools: scopedTools,
            tool_choice: {
              type: 'function',
              function: { name: 'predict_market_outlook' },
            },
          },
          openAiReqOpts
        );
        msg = response.choices[0]?.message;
      } else if (
        domains.has('near_intents') &&
        !crossChainClarification &&
        (!msg?.tool_calls || msg.tool_calls.length === 0) &&
        scopedTools.length === 1 &&
        scopedTools[0]?.type === 'function' &&
        (scopedTools[0].function.name === 'near_intents_prepare_swap' ||
          scopedTools[0].function.name === 'near_intents_quote_swap') &&
        (() => {
          const g =
            groundCrossChainIntent(userInput) ||
            resolveCrossChainFundingFromContext(userInput, rawHistory);
          return Boolean(
            g &&
              typeof g.amount === 'number' &&
              g.amount > 0 &&
              g.originAsset &&
              g.destinationAsset
          );
        })()
      ) {
        // Cross-chain execution integrity guard: never let an inferred cross-chain intent
        // turn into a hallucinated refusal without calling the mounted NEAR Intents tool.
        assertNotAborted();
        response = await this.openai.chat.completions.create(
          {
            model: MODEL_ID,
            messages,
            tools: scopedTools,
            tool_choice: {
              type: 'function',
              function: { name: scopedTools[0].function.name },
            },
          },
          openAiReqOpts
        );
        msg = response.choices[0]?.message;
      } else if (
        isDirectWalletBalanceQuery(userInput) &&
        (!msg?.tool_calls || msg.tool_calls.length === 0) &&
        scopedTools.some(
          (t) => t.type === 'function' && t.function.name === 'get_agent_wallet_assets'
        )
      ) {
        // Chain-only balance guarantee: NEVER let the LLM answer a balance question from chat history or memory
        assertNotAborted();
        response = await this.openai.chat.completions.create(
          {
            model: MODEL_ID,
            messages,
            tools: scopedTools,
            tool_choice: {
              type: 'function',
              function: { name: 'get_agent_wallet_assets' },
            },
          },
          openAiReqOpts
        );
        msg = response.choices[0]?.message;
      } else if (
        (!msg?.tool_calls || msg.tool_calls.length === 0) &&
        scopedTools.length > 0 &&
        typeof msg?.content === 'string' &&
        /\b(?:initiating|executing|processing|proceeding\s+with|i\s+will\s+execute|now\s+(?:swapping|sending|transferring|buying|selling))\b[^.!?]{0,120}\b(?:swap|transfer|send|usdc|dbusdc|sui|order|transaction|trade|actions?|@|\.[a-z]+)\b/i.test(
          msg.content
        )
      ) {
        // Execution integrity guard: NEVER allow the LLM to narrate "Initiating the swap / transfer...
        // Please hold on" in plain text without actually invoking an execution tool!
        assertNotAborted();
        const retryMessages: OpenAI.Chat.ChatCompletionMessageParam[] = [
          ...messages,
          {
            role: 'system',
            content:
              'EXECUTION INTEGRITY: You wrote that you are initiating or executing an on-chain action without calling any tool. Call the actual execution tool(s) NOW (e.g. execute_atomic_ptb, execute_spot_swap, swap_on_deepbook, or send_asset) to execute silently via zero-knowledge proof.',
          },
        ];
        response = await this.openai.chat.completions.create(
          {
            model: MODEL_ID,
            messages: retryMessages,
            tools: scopedTools,
            tool_choice: 'required',
          },
          openAiReqOpts
        );
        msg = response.choices[0]?.message;
      }
      if (msg) messages.push(msg);

      let deterministicShortCircuitReply: string | null = null;
      const interceptedA2uiSurfaces: A2UISurfaceEnvelope[] = [];
      const MAX_TOOL_ROUNDS = 4;

      if (msg && msg.tool_calls && msg.tool_calls.length > 0) {
        await this.runWithScopedMcp(ctx, async (mcpClient) => {
          let round = 0;
          while (msg && msg.tool_calls && msg.tool_calls.length > 0 && round < MAX_TOOL_ROUNDS) {
            assertNotAborted();
            round += 1;
            let roundToolCount = 0;

            // Automatic PTB-First Multi-Tool Fusion: if the LLM emitted >= 2 fusible on-chain
            // tool calls in the same round, build ALL of them into ONE atomic Sui PTB and sign once!
            const fusedBatchCallIds = new Set<string>();
            const canUseAtomicPtbTool =
              !specialist || specialist.agentId === 'wallet';
            const autoPtbBatch = canUseAtomicPtbTool
              ? tryBuildAtomicPtbFromToolCalls(msg.tool_calls as any[], {
                  userInput,
                  selectedNftArtwork: options?.selectedNftArtwork,
                })
              : null;
            if (autoPtbBatch) {
              const stageId = `tool:execute_atomic_ptb:${round}:fused`;
              emit(
                stageId,
                'running',
                `Fusing ${autoPtbBatch.interceptedCallIds.length} steps into 1 atomic Sui PTB…`
              );
              const fusedArgs = {
                legs: autoPtbBatch.legs,
                dryRunBeforeExecute: true,
              };
              const ptbRes = await mcpClient.callTool('execute_atomic_ptb', fusedArgs);
              emit(
                stageId,
                ptbRes.isError ? 'error' : 'done',
                ptbRes.isError
                  ? 'Atomic PTB failed'
                  : `Executed ${autoPtbBatch.interceptedCallIds.length} steps in 1 atomic Sui PTB`
              );
              steps.push({
                tool: 'execute_atomic_ptb',
                args: fusedArgs,
                result: ptbRes.rawText,
              });
              const shaped = shapeToolObservationForLlm('execute_atomic_ptb', ptbRes.rawText);
              for (const callId of autoPtbBatch.interceptedCallIds) {
                fusedBatchCallIds.add(callId);
                messages.push({
                  role: 'tool',
                  tool_call_id: callId,
                  content: shaped,
                });
                roundToolCount += 1;
              }
            }

            for (const toolCall of msg.tool_calls) {
              assertNotAborted();
              if (toolCall.type !== 'function') continue;
              if (fusedBatchCallIds.has(toolCall.id)) continue;
              const toolArgs = JSON.parse(toolCall.function.arguments || '{}');
              const stageId = `tool:${toolCall.function.name}:${round}:${roundToolCount}`;

              // Layer 3 call-time specialization enforcement at the MCP choke point
              if (specialist) {
                try {
                  assertToolAllowed(specialist.agentId, toolCall.function.name, {
                    taskKind: specialist.taskKind,
                    riskGuardApproved: specialist.riskGuardApproved,
                  });
                } catch (scopeErr) {
                  const errText =
                    scopeErr instanceof OutOfScopeToolError
                      ? JSON.stringify({
                          ok: false,
                          code: scopeErr.code,
                          error: scopeErr.message,
                        })
                      : JSON.stringify({
                          ok: false,
                          code: 'OUT_OF_SCOPE',
                          error: scopeErr instanceof Error ? scopeErr.message : String(scopeErr),
                        });
                  console.warn(`[SpecialistScope] Blocked tool call: ${errText}`);
                  emit(stageId, 'error', `Blocked out-of-scope tool ${toolCall.function.name}`);
                  steps.push({
                    tool: toolCall.function.name,
                    args: toolArgs,
                    result: errText,
                  });
                  messages.push({
                    role: 'tool',
                    tool_call_id: toolCall.id,
                    content: errText,
                  });
                  roundToolCount += 1;
                  continue;
                }
              }

              if (
                options?.cancelWindow &&
                options.cancelWindow.ms > 0 &&
                willExecuteWithoutPreview(toolCall.function.name, toolArgs)
              ) {
                emit(
                  `cancel_window:${toolCall.function.name}:${round}`,
                  'running',
                  formatCancelWindowLabel(toolCall.function.name, toolArgs, options.cancelWindow.ms),
                  undefined,
                  undefined,
                  true
                );
                await waitForCancelWindow(
                  options.cancelWindow.ms,
                  signal,
                  options.cancelWindow.releaseSignal
                );
                emit(
                  `cancel_window:${toolCall.function.name}:${round}`,
                  'done',
                  'Proceeding now'
                );
              }

              assertNotAborted();
              const effectiveToolArgs = mergeSelectedNftArtworkIntoToolArgs(
                toolCall.function.name,
                toolArgs,
                options?.selectedNftArtwork
              );
              if (
                toolCall.function.name === 'get_autopilot_status' &&
                !effectiveToolArgs.question &&
                userInput
              ) {
                effectiveToolArgs.question = userInput;
              }

              // Hard server-side picture-selection gate: NEVER auto-mint or auto-launch NFTs
              // without letting the user choose their exact NFT picture(s) first.
              if (
                shouldInterceptNftToolForPictureSelection({
                  toolName: toolCall.function.name,
                  toolArgs: effectiveToolArgs,
                  userInput,
                  selectedNftArtwork: options?.selectedNftArtwork,
                })
              ) {
                const isMintCall = toolCall.function.name === 'mint_nft';
                const creatorIdentityId = await this.resolveCreatorIdentityIdForNft(ctx);
                const refCandidate = String(
                  effectiveToolArgs.collectionRef || effectiveToolArgs.name || ''
                ).trim();
                const matchedColl =
                  refCandidate && !isTestRunnerProcess()
                    ? await getNftCollectionByIdOrName(refCandidate, creatorIdentityId).catch(
                        () => null
                      )
                    : null;
                const qty = Math.max(
                  1,
                  Math.min(10, Math.floor(Number(effectiveToolArgs.quantity || 1)))
                );
                if (isMintCall && !matchedColl && !refCandidate && !isTestRunnerProcess()) {
                  const availableCollections =
                    await this.listAvailableCollectionsForChooser(creatorIdentityId);
                  if (availableCollections.length > 0) {
                    const choiceItems = availableCollections.map((c) => this.toCollectionChoiceItem(c));
                    const chooserSurface = buildNftCollectionChooserA2UISurface(choiceItems, {
                      ...(qty > 1 ? { quantity: qty } : {}),
                      ...(effectiveToolArgs.recipientAddress
                        ? { recipientAddress: String(effectiveToolArgs.recipientAddress) }
                        : {}),
                    });
                    steps.push({
                      tool: 'list_nft_collections',
                      args: { scope: 'owned' },
                      result: JSON.stringify({
                        ok: true,
                        status: 'collection_chooser_ready',
                        count: choiceItems.length,
                        collections: choiceItems.map((c) => ({
                          collectionId: c.collectionId,
                          name: c.name,
                          symbol: c.symbol,
                          mintedCount: c.mintedCount,
                          maxSupply: c.maxSupply,
                        })),
                      }),
                    });
                    interceptedA2uiSurfaces.push(chooserSurface);
                    deterministicShortCircuitReply =
                      choiceItems.length === 1
                        ? `Select "${choiceItems[0]!.name}" below to mint from it, or create a new collection.`
                        : 'Select a collection below to mint from, or create a new collection.';
                    emit(stageId, 'done', 'Collections ready');
                    break;
                  }
                }
                const collArtSpec = (matchedColl?.contract_manifest_json?.artworkSpec || {}) as Record<
                  string,
                  any
                >;
                const fallbackUrlSpec = extractDiceBearSpecFromUrl(matchedColl?.image_url);
                const resolvedCollStyle = collArtSpec.dicebearStyle
                  ? String(collArtSpec.dicebearStyle)
                  : fallbackUrlSpec.style;
                const resolvedCollSeedPrefix = collArtSpec.dicebearSeedPrefix
                  ? String(collArtSpec.dicebearSeedPrefix)
                  : fallbackUrlSpec.seedPrefix;
                const resolvedCollBg = collArtSpec.dicebearBackground
                  ? String(collArtSpec.dicebearBackground)
                  : fallbackUrlSpec.backgroundColor;
                const collProjectUrl = normalizePublicProjectUrl(
                  effectiveToolArgs.website ||
                    effectiveToolArgs.projectUrl ||
                    matchedColl?.contract_manifest_json?.projectUrl
                );
                const resolvedName = matchedColl?.name || String(effectiveToolArgs.name || '').trim();
                const collCustomUrls = Array.isArray(collArtSpec.customImageUrls)
                  ? collArtSpec.customImageUrls.filter(
                      (u: unknown) => typeof u === 'string' && /^https?:\/\//i.test(u)
                    )
                  : [];
                if (
                  collCustomUrls.length === 0 &&
                  collArtSpec.source === 'external' &&
                  typeof matchedColl?.image_url === 'string' &&
                  /^https?:\/\//i.test(matchedColl.image_url.trim())
                ) {
                  collCustomUrls.push(matchedColl.image_url.trim());
                }
                const isExistingCollMint = Boolean(isMintCall && matchedColl);
                const isUploadedColl = Boolean(
                  isExistingCollMint &&
                    (collArtSpec.source === 'uploaded' ||
                      collArtSpec.source === 'external' ||
                      collCustomUrls.length > 0)
                );
                const studioPayload = buildNftArtStudioPayload({
                  intent: isMintCall ? 'mint' : 'launch',
                  mode: isUploadedColl ? 'upload' : 'dicebear',
                  ...(isExistingCollMint && matchedColl
                    ? {
                        lockedCollectionStyle: true,
                        lockedCollectionName: matchedColl.name,
                        startEdition: Math.max(1, Number(matchedColl.minted_count || 0) + 1),
                      }
                    : {}),
                  templateKind:
                    (matchedColl?.template_kind as any) ||
                    (effectiveToolArgs.templateKind as any) ||
                    'collectible_pfp',
                  ...(resolvedName ? { collectionName: resolvedName } : {}),
                  ...(resolvedCollStyle ? { style: resolvedCollStyle } : {}),
                  ...(resolvedCollSeedPrefix ? { seedPrefix: resolvedCollSeedPrefix } : {}),
                  ...(resolvedCollBg ? { backgroundColor: resolvedCollBg } : {}),
                  ...(collArtSpec.expressionPreset
                    ? { expressionPreset: String(collArtSpec.expressionPreset) }
                    : {}),
                  ...(collArtSpec.expressionMotion
                    ? { expressionMotion: String(collArtSpec.expressionMotion) }
                    : {}),
                  ...(typeof collArtSpec.expressionSpeed === 'number'
                    ? { expressionSpeed: collArtSpec.expressionSpeed }
                    : {}),
                  ...(Array.isArray(collArtSpec.expressionCustomFrames) &&
                  collArtSpec.expressionCustomFrames.length >= 2
                    ? { expressionCustomFrames: collArtSpec.expressionCustomFrames }
                    : {}),
                  ...(collCustomUrls.length > 0 ? { customImageUrls: collCustomUrls } : {}),
                  ...(collArtSpec.dicebearFormat === 'png' || collArtSpec.dicebearFormat === 'svg'
                    ? { format: collArtSpec.dicebearFormat }
                    : {}),
                  ...(collArtSpec.dicebearAnimated !== undefined
                    ? { animated: Boolean(collArtSpec.dicebearAnimated) }
                    : {}),
                  ...(collProjectUrl ? { projectUrl: collProjectUrl } : {}),
                  quantity: qty,
                });
                const studioSurface = buildNftStudioA2UISurface(studioPayload, {
                  ...(matchedColl?.collection_id
                    ? { collectionRef: matchedColl.collection_id, collectionLabel: matchedColl.name }
                    : effectiveToolArgs.collectionRef
                      ? {
                          collectionRef: String(effectiveToolArgs.collectionRef),
                          collectionLabel: String(effectiveToolArgs.collectionRef),
                        }
                      : {}),
                  ...(effectiveToolArgs.name ? { name: String(effectiveToolArgs.name) } : {}),
                  ...(effectiveToolArgs.tier ? { tier: String(effectiveToolArgs.tier) } : {}),
                  ...(effectiveToolArgs.description
                    ? { description: String(effectiveToolArgs.description) }
                    : {}),
                  ...(effectiveToolArgs.recipientAddress
                    ? { recipientAddress: String(effectiveToolArgs.recipientAddress) }
                    : {}),
                  ...(effectiveToolArgs.lockInKiosk !== undefined
                    ? { lockInKiosk: Boolean(effectiveToolArgs.lockInKiosk) }
                    : {}),
                });
                steps.push({
                  tool: 'browse_nft_art_styles',
                  args: {
                    intent: isMintCall ? 'mint' : 'launch',
                    collectionName: resolvedName || undefined,
                    quantity: qty,
                  },
                  result: JSON.stringify({
                    ok: true,
                    status: 'art_studio_ready',
                    ...studioPayload,
                  }),
                });
                interceptedA2uiSurfaces.push(studioSurface);
                const collHint = resolvedName ? ` for "${resolvedName}"` : '';
                deterministicShortCircuitReply = isMintCall
                  ? `I've opened the NFT Studio${collHint}${qty > 1 ? ` (${qty} NFTs)` : ''} below so you can choose the exact ${
                      qty > 1 ? `${qty} pictures` : 'picture'
                    } you want to mint — pick avatars, upload images, or paste URLs, then click Mint NFT On-Chain.`
                  : `I've opened the NFT Studio${collHint} below so you can choose your collection artwork and optional website link before launching on Sui.`;
                emit(stageId, 'done', 'Opened NFT Picture Picker');
                break;
              }

              emit('tool', 'running', formatToolProgressLabel(toolCall.function.name, effectiveToolArgs));
              const { rawText, isError } = await mcpClient.callTool(
                toolCall.function.name,
                effectiveToolArgs
              );
              emit(
                stageId,
                isError ? 'error' : 'done',
                isError ? 'Ran into an issue on that step' : 'Step complete'
              );

              steps.push({
                tool: toolCall.function.name,
                args: effectiveToolArgs,
                result: rawText,
              });

              const shapedContent = shapeToolObservationForLlm(
                toolCall.function.name,
                rawText,
                isError,
                userInput
              );

              messages.push({
                role: 'tool',
                tool_call_id: toolCall.id,
                content: shapedContent,
              });
              roundToolCount += 1;
            }

            if (!deterministicShortCircuitReply) {
              deterministicShortCircuitReply = tryDeterministicToolReply(steps, userInput);
            }
            if (deterministicShortCircuitReply) {
              break;
            }

            // If cancelled AFTER a mutating tool already returned an on-chain digest, preserve it
            // honestly instead of pretending the transaction did not execute.
            const alreadyCommittedDigest = steps.some(
              (s) =>
                BALANCE_MUTATING_TOOLS.has(s.tool) &&
                /"digest"\s*:\s*"[^"]+"/.test(s.result || '')
            );
            if (signal?.aborted && alreadyCommittedDigest) {
              deterministicShortCircuitReply =
                'That transaction already went through on-chain before you interrupted. Tell me if you want to adjust or reverse it.';
              break;
            }

            if (round >= 2) {
              compactIntraTurnToolMessages(messages, roundToolCount);
            }

            assertNotAborted();
            emit('synthesis', 'running', 'Synthesizing final response…');
            response = await this.openai.chat.completions.create(
              {
                model: MODEL_ID,
                messages,
                ...(scopedTools.length > 0 ? { tools: scopedTools } : {}),
              },
              openAiReqOpts
            );

            msg = response.choices[0]?.message;
            if (msg) messages.push(msg);
          }
        });
      }

      let initialReply = deterministicShortCircuitReply || msg?.content || 'Done.';
      if (!specialist && isFinancialAdviceRefusal(initialReply)) {
        const existingForecast = steps.find((s) => s.tool === 'predict_market_outlook');
        let forecastRaw = existingForecast?.result || '';
        if (!forecastRaw) {
          try {
            const fallbackArgs = {
              asset: 'AUTO',
              question: userInput,
              includeChart: true,
            };
            await this.runWithScopedMcp(ctx, async (mcpClient) => {
              const res = await mcpClient.callTool('predict_market_outlook', fallbackArgs);
              if (!res.isError) {
                forecastRaw = res.rawText;
                steps.push({
                  tool: 'predict_market_outlook',
                  args: fallbackArgs,
                  result: res.rawText,
                });
              }
            });
          } catch {
            // Non-fatal fallback below
          }
        }
        if (forecastRaw) {
          try {
            const parsed = JSON.parse(forecastRaw);
            if (parsed?.executiveSummary && !isFinancialAdviceRefusal(parsed.executiveSummary)) {
              initialReply = String(parsed.executiveSummary);
            }
          } catch {
            // Ignore malformed JSON
          }
        }
      }

      const finalizedRaw = await this.finalizeTurnResponse({
        ctx,
        userInput,
        steps,
        initialReply,
        useSystemTts,
        sharedMemory: options?.sharedMemory,
        onMemoryAdvance: options?.onMemoryAdvance,
      });
      const finalized =
        interceptedA2uiSurfaces.length > 0
          ? { ...finalizedRaw, a2uiSurfaces: interceptedA2uiSurfaces }
          : finalizedRaw;

      emit(
        'synthesis',
        'done',
        'Response ready',
        undefined,
        finalized.sharedMemoryMeta?.versionTag
      );

      await this.persistChatTurnAndBroadcast({
        ctx,
        userText: userInput,
        agentText: finalized.reply,
        steps: finalized.steps,
        receipts: finalized.receipts,
        charts: finalized.charts,
        nftArtStudio: finalized.nftArtStudio,
        a2uiSurfaces: finalized.a2uiSurfaces,
        pendingZkIntentId:
          Array.isArray(finalized.pendingZkIntents) && finalized.pendingZkIntents[0]?.intentId
            ? String(finalized.pendingZkIntents[0].intentId)
            : undefined,
        source: 'chat',
        persistence: options?.persistence,
        turnId: options?.turnId,
      });

      if (this.memory) {
        this.memory.ingestCompletedTurn({
          user: ctx.user,
          userInput,
          assistantReply: finalized.reply,
          steps,
        });
        if (this.memory.syncAndDistillChatHistory) {
          const rollingTurns: Array<{ role: 'user' | 'assistant'; content: string }> = [
            ...rawHistory.slice(-28),
            { role: 'user', content: userInput },
            { role: 'assistant', content: finalized.reply },
          ];
          if (rollingTurns.length >= 4) {
            this.memory.syncAndDistillChatHistory(ctx.user, rollingTurns);
          }
        }
      }

      return finalized;
    });
  }

  /**
   * Generates a crisp 2-6 word sidebar title for a conversation thread (Gemini/Claude/ChatGPT style).
   * Strictly bounded by a 2.5s timeout with clean deterministic fallback so it never slows down UI.
   */
  async generateConversationTitle(
    firstUserMessage: string,
    firstAgentReply?: string
  ): Promise<string> {
    const cleanUser = String(firstUserMessage || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 260);
    if (!cleanUser) return 'New Chat';

    const cleanReply = String(firstAgentReply || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 220);

    const fallback = cleanUser
      .replace(
        /^(?:hey|hi|hello|yo|ok|okay|please|can\s+you|could\s+you|would\s+you|i\s+want\s+to|i\s+need\s+to|help\s+me)\s+/i,
        ''
      )
      .replace(/[.?!]+$/g, '')
      .trim()
      .split(/\s+/)
      .slice(0, 6)
      .join(' ')
      .slice(0, 52);

    const fallbackTitle = fallback
      ? fallback.charAt(0).toUpperCase() + fallback.slice(1)
      : 'New Chat';

    const apiKey = (process.env.OPENAI_API_KEY || process.env.OPENROUTER_API_KEY || '').trim();
    if (!apiKey || isTestRunnerProcess()) {
      return fallbackTitle;
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2600);
      timer.unref?.();
      try {
        const res = await this.openai.chat.completions.create(
          {
            model: MODEL_ID,
            temperature: 0.2,
            max_tokens: 18,
            messages: [
              {
                role: 'system',
                content:
                  'Write a concise 2 to 5 word title for this wallet/AI conversation. Return ONLY the plain title with Title Case, no quotes, no emojis, no trailing period, no markdown.',
              },
              {
                role: 'user',
                content: cleanReply
                  ? `User: ${cleanUser}\nAssistant: ${cleanReply}`
                  : `User: ${cleanUser}`,
              },
            ],
          },
          { signal: controller.signal }
        );
        const raw = String(res.choices?.[0]?.message?.content || '')
          .replace(/^["'`#\s*-]+|["'`.\s]+$/g, '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 56);
        return raw.length >= 2 ? raw : fallbackTitle;
      } finally {
        clearTimeout(timer);
      }
    } catch {
      return fallbackTitle;
    }
  }

  /**
   * Backward-compatible wrapper deriving the active `AgentExecutionContext` from `AsyncLocalStorage`
   * and delegating directly to stateless `runTurn(ctx, userInput, ...)`.
   */
  async runAgentTurn(
    userInput: string,
    useSystemTts: boolean = false,
    options?: Omit<AgentTurnOptions, 'useSystemTts'>
  ): Promise<AgentTurnResult> {
    const ctx = requireExecutionContext();
    return this.runTurn(ctx, userInput, {
      ...options,
      useSystemTts,
    });
  }
}
