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
import { formatToolProgressLabel } from '../orchestrator/briefing.js';
import {
  describePendingZkIntentConversational,
  sanitizeUserFacingReply,
  unwrapUserActionableToolError,
} from './user-error-sanitizer.js';
import {
  assertExecutionContextParity,
  createExecutionContext,
  requireExecutionContext,
  runWithExecutionContext,
  type AgentExecutionContext,
  type AuthUser,
} from '../auth/user-context.js';
import { getLatestLaunchedToken, getLatestPolicyFromDb } from '../db.js';
import {
  appendChatTurnToUserRecordInDb,
  getRecentChatHistoryFromDb,
  getScopedPendingConfirmationFromDb,
  getUserAgentVoiceIdentity,
  getUserVoicePersonaFromDb,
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
import {
  buildNftArtStudioPayload,
  type NftArtStudioPayload,
} from '../nft/dicebear-catalog.js';
import { VaultEventsGateway } from '../vault-worker/vault-events.gateway.js';
import { ChatEventStreamService } from '../chat-dag/chat-event-stream.service.js';
import { resolveCanonicalRoomKey } from '../chat-dag/chat-dag.extractor.js';
import {
  assembleAgentContextPacket,
  assembleLiveVoiceContextPacket,
  classifyTurnDomains,
  groundEntitiesFromMemory,
  isDirectWalletBalanceQuery,
  isPureLiveBalanceFastPathEligible,
  parseOpenNftArtStudioFastPath,
  parsePureDeepBookReadFastPath,
  parsePureHistoryFastPath,
  parsePureSuiPriceFastPath,
  selectScopedToolsForSpecialist,
  selectScopedToolsForTurn,
  shapeToolObservationForLlm,
  shouldRecallMemoryForTurn,
  tryDeterministicToolReply,
  type OpenNftArtStudioFastPathParams,
  type PureDeepBookReadFastPath,
  type PureSuiPriceFastPathParams,
  type TurnDomain,
} from './context-engine.js';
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
import { extractSpokenLabel, isExplicitExternalSuiDomain } from '../suins_match.js';
import {
  buildSmartContextWindow,
  compactIntraTurnToolMessages,
  pruneMemoryForTurnBudget,
} from './context-window.js';
import {
  buildReceiptFromStep,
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
  'swap_on_deepbook',
  'execute_spot_swap',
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
 * a confirmation preview card. External `0x...` addresses and external `.sui` domains already
 * stop at the confirmation preview card, so they skip the 3-second cancel window.
 */
export function willExecuteWithoutPreview(
  toolName: string,
  toolArgs: Record<string, any> | undefined
): boolean {
  if (!AUTONOMOUS_CANCEL_WINDOW_TOOLS.has(toolName)) return false;
  if (toolName === 'send_asset' || toolName === 'transfer_coin') {
    const recipient = String(toolArgs?.recipientAddress || toolArgs?.recipient || '').trim();
    if (!recipient) return false;
    if (/^0x[0-9a-fA-F]{16,64}$/i.test(recipient)) return false;
    if (isExplicitExternalSuiDomain(recipient)) return false;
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
  if (toolName === 'swap_on_deepbook' || toolName === 'swap_coin') {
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
  charts?: EChartsLineChartSpec[];
  nftArtStudio?: NftArtStudioPayload | null;
  policyId: string;
  pendingDeposit?: {
    asset: string;
    amount: string;
    agentName?: string;
    identityId?: string;
  } | null;
  pendingConfirmation?: PendingConfirmationState | null;
  pendingOwnerSend?: PendingOwnerSendPayload | null;
  pendingZkIntents?: Array<Record<string, any>>;
  updatedVoicePersona?: Record<string, any> | null;
  historyPanel?: Record<string, any> | null;
  selectedHistoryRow?: number | null;
  sharedMemoryMeta?: SharedMemoryLineageSummary;
}

const BALANCE_MUTATING_TOOLS = new Set([
  'send_asset',
  'transfer_coin',
  'swap_on_deepbook',
  'execute_spot_swap',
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
    const userIWallet = await findIWalletAgentStrict(
      connectedUserAddr || user.agentId || connectedGmail
    ).catch(() => null);
    const parentDom = PLATFORM_SUINS_PARENT_DOMAIN;
    const lookupAddr =
      connectedUserAddr || userIWallet?.owner_address || userIWallet?.identity_id || undefined;
    const lookupGmail = connectedGmail || userIWallet?.authorized_gmail || undefined;
    const [voiceIdentity, voicePersona, recentHistory] = await Promise.all([
      getUserAgentVoiceIdentity(
        userIWallet?.identity_id || connectedUserAddr || undefined,
        lookupGmail
      ).catch(() => ({ callName: '', pronunciation: '' })),
      getUserVoicePersonaFromDb(lookupAddr, lookupGmail),
      getRecentChatHistoryFromDb(lookupAddr, lookupGmail, 16).catch(() => []),
    ]);
    const labelFromSuins = userIWallet?.suins_name ? userIWallet.suins_name.split('.')[0] : '';
    const callName = voiceIdentity.callName || labelFromSuins || 'iWallet Voice';
    const pronunciation = voiceIdentity.pronunciation || callName;
    const suinsName =
      userIWallet?.suins_name ||
      (callName !== 'iWallet Voice' ? `${callName.toLowerCase()}.${parentDom}` : null);
    const identityId = userIWallet?.identity_id || user.agentId || null;
    const recalledMemory = this.memory
      ? await (this.memory.recallStartup
          ? this.memory.recallStartup(user)
          : this.memory.recallForTurn(user, 'user contacts preferences rules')
        ).catch(() => ({ promptBlock: '' }))
      : { promptBlock: '' };

    const cleanHistory = recentHistory.map(({ role, content }) => ({ role, content }));
    if (this.memory?.syncAndDistillChatHistory && cleanHistory.length >= 4) {
      this.memory.syncAndDistillChatHistory(user, cleanHistory);
    }

    const systemInstruction = assembleLiveVoiceContextPacket({
      callName,
      pronunciation,
      suinsName,
      voicePersona,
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
    charts?: EChartsLineChartSpec[];
    nftArtStudio?: NftArtStudioPayload | null;
    pendingZkIntentId?: string;
    source: 'chat' | 'voice';
    persistence?: 'server' | 'client-owned';
    turnId?: string;
  }): Promise<void> {
    const { ctx, userText, agentText, steps, receipts, charts, nftArtStudio, pendingZkIntentId, source } = params;
    const clientOwned = params.persistence === 'client-owned';
    const turnId = params.turnId?.trim();
    try {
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
      charts?: EChartsLineChartSpec[];
      nftArtStudio?: NftArtStudioPayload | null;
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
    sharedMemory?: ImmutableSharedMemoryState | null;
  }): Promise<string> {
    const { ctx, userInput, domains, recalledFacts, memoryPromptBlock } = params;
    const connectedUserAddr = ctx.suiAddress;
    const connectedGmail = ctx.user.gmail;

    const needsVaultContext =
      domains.size === 0 ||
      domains.has('wallet_balance') ||
      domains.has('transfer') ||
      domains.has('history') ||
      domains.has('launchpad_curve');

    const [userIWallet, latestToken] = await Promise.all([
      needsVaultContext
        ? findIWalletAgentStrict(connectedUserAddr || ctx.vaultId || connectedGmail, undefined, {
            requireSpendCredentials: false,
          }).catch(() => null)
        : Promise.resolve(null),
      domains.has('launchpad_curve') && connectedUserAddr
        ? getLatestLaunchedToken(undefined, connectedUserAddr).catch(() => null)
        : Promise.resolve(null),
    ]);

    const custodyMode = userIWallet ? getAgentCustodyMode(userIWallet) : 'user-machine';
    const lookupAddr =
      connectedUserAddr || userIWallet?.owner_address || userIWallet?.identity_id || undefined;
    const lookupGmail = connectedGmail || userIWallet?.authorized_gmail || undefined;

    const [voiceIdentity, userVoicePersona] = await Promise.all([
      needsVaultContext
        ? getUserAgentVoiceIdentity(
            userIWallet?.identity_id || connectedUserAddr || undefined,
            lookupGmail
          ).catch(() => ({ callName: '', pronunciation: '' }))
        : Promise.resolve({ callName: '', pronunciation: '' }),
      getUserVoicePersonaFromDb(lookupAddr, lookupGmail),
    ]);

    const labelFromSuins = userIWallet?.suins_name ? userIWallet.suins_name.split('.')[0] : '';
    const agentCallName = voiceIdentity.callName || labelFromSuins || '';
    const agentPronunciation = voiceIdentity.pronunciation || agentCallName;
    const groundedAliases = groundEntitiesFromMemory(userInput, recalledFacts);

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
      sharedMemory: params.sharedMemory,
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
    for (const s of steps) {
      const unwrapped = unwrapUserActionableToolError(s);
      if (!unwrapped.handled) continue;

      if (unwrapped.blockedUnregisteredSubdomain) {
        blockedUnregisteredSubdomain = true;
      }
      if (unwrapped.isInternal) {
        console.warn(
          `[AgentService] Sanitized internal error for tool=${s.tool} code=${unwrapped.errorCode || 'INTERNAL_ERROR'}:`,
          unwrapped.rawDiagnostic || s.result
        );
      }
      if (unwrapped.reply) {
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
    const charts: EChartsLineChartSpec[] = [];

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
        if (parsed?.status === 'REQUIRES_CLIENT_ZK_PROOF' && parsed?.pendingZkIntent) {
          pendingZkIntents.push(parsed.pendingZkIntent);
        }
      } catch {
        // ignore non-JSON tool result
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
      reply = `I've got your transfer of ${pendingOwnerSend.amountFormatted || pendingOwnerSend.symbol} to ${destLabel} ready — tap "Authorize with Passkey" on screen to send it.`;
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
      steps.some(
        (s) =>
          BALANCE_MUTATING_TOOLS.has(s.tool) ||
          s.tool === 'add_allowlisted_address' ||
          s.tool === 'create_risk_policy' ||
          s.tool === 'validate_agent_trade'
      );

    return {
      reply,
      steps,
      receipts,
      ...(charts.length > 0 ? { charts } : {}),
      ...(nftArtStudio ? { nftArtStudio } : {}),
      policyId: needsPolicyLookup
        ? (await getLatestPolicyFromDb(ctx.suiAddress).catch(() => '')) || ''
        : '',
      pendingDeposit,
      pendingConfirmation,
      ...(pendingOwnerSend ? { pendingOwnerSend } : {}),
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

  /**
   * Zero-LLM instant NFT Artwork Studio renderer (`browse_nft_art_styles`).
   * Guarantees the interactive 69-style DiceBear v11.x & Custom Image Upload card displays
   * immediately whenever the user starts creating an NFT collection without selected artwork
   * or explicitly asks to select/upload NFT art.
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
      emit('tool_exec', 'running', "I'm opening the NFT Artwork Studio…");

      const args = {
        templateKind: params.templateKind,
        mode: params.mode,
        ...(params.collectionName ? { collectionName: params.collectionName } : {}),
      };
      const studioPayload = buildNftArtStudioPayload(args);
      const step: ToolExecutionStep = {
        tool: 'browse_nft_art_styles',
        args,
        result: JSON.stringify({
          ok: true,
          status: 'art_studio_ready',
          ...studioPayload,
        }),
      };

      const label = params.collectionName ? ` for "${params.collectionName}"` : '';
      const reply =
        params.mode === 'upload'
          ? `I've opened the NFT Artwork Studio${label} in upload mode — drop your collection images below (or switch to any of the 69 DiceBear styles), then tell me when you're ready to launch.`
          : `I've opened the NFT Artwork Studio${label} below — pick any of the 69 DiceBear styles (including 22 animated styles) or upload your own images, then tell me when you're ready to launch.`;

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
          source: 'chat',
          persistence: options?.persistence,
          turnId: options?.turnId,
        });
      }

      return {
        ...finalized,
        nftArtStudio: finalized.nftArtStudio ?? studioPayload,
      };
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
      if (parsed.tool === 'get_deepbook_pools') {
        rawResult = await listDeepBookPools();
      } else if (parsed.tool === 'get_deepbook_quote') {
        rawResult = await getDeepBookQuote(parsed.args);
      } else if (parsed.tool === 'get_deepbook_orderbook') {
        rawResult = await getDeepBookOrderBook(parsed.args);
      } else {
        rawResult = await getDeepBookOrdersAndBalances(parsed.args);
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
        tryDeterministicToolReply(steps, userInput) || 'Live DeepBook data loaded.'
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
          ? rawText.replace(/^Error[^:]*:\s*/i, '').trim() || 'I ran into an issue with that transfer.'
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
    }

    return runWithExecutionContext(ctx, async () => {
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

      const [serverPending, fetchedHistory, preloadedMemory] = await Promise.all([
        this.readScopedPendingConfirmation(ctx),
        !hasClientHistory && this.memory
          ? getRecentChatHistoryFromDb(ctx.suiAddress, ctx.user.gmail, 36).catch(() => [])
          : Promise.resolve(hasClientHistory ? options!.history! : []),
        shouldPreloadMemory
          ? this.memory!.recallForTurn(ctx.user, userInput).catch(() => emptyMemory)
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

      const specialist = options?.specialist;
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
        sharedMemory: options?.sharedMemory,
      });

      const contextPacket = specialist
        ? `${baseContextPacket}\n\n<specialist_scope>\nYou are operating strictly as the "${specialist.agentId}" specialist (${capabilityCard(specialist.agentId).specialization}). Use ONLY your scoped tools for this task.${specialist.blackboardSliceContext ? `\n${specialist.blackboardSliceContext}` : ''}\n</specialist_scope>`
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
      const scopedTools = specialist
        ? selectScopedToolsForSpecialist(this.mcp.getOpenAITools(), specialist.agentId)
        : selectScopedToolsForTurn(this.mcp.getOpenAITools(), domains);
      emit('routing', 'done', 'Loaded vault context');

      assertNotAborted();
      const openAiReqOpts = signal ? { signal } : undefined;
      let response = await this.openai.chat.completions.create(
        {
          model: MODEL_ID,
          messages,
          ...(scopedTools.length > 0 ? { tools: scopedTools, tool_choice: 'auto' as const } : {}),
        },
        openAiReqOpts
      );

      let msg = response.choices[0]?.message;
      if (
        domains.has('market_forecast') &&
        (!msg?.tool_calls || msg.tool_calls.length === 0) &&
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
      }
      if (msg) messages.push(msg);

      let deterministicShortCircuitReply: string | null = null;
      const MAX_TOOL_ROUNDS = 4;

      if (msg && msg.tool_calls && msg.tool_calls.length > 0) {
        await this.runWithScopedMcp(ctx, async (mcpClient) => {
          let round = 0;
          while (msg && msg.tool_calls && msg.tool_calls.length > 0 && round < MAX_TOOL_ROUNDS) {
            assertNotAborted();
            round += 1;
            let roundToolCount = 0;
            for (const toolCall of msg.tool_calls) {
              assertNotAborted();
              if (toolCall.type !== 'function') continue;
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
              emit('tool', 'running', formatToolProgressLabel(toolCall.function.name, toolArgs));
              const { rawText, isError } = await mcpClient.callTool(
                toolCall.function.name,
                toolArgs
              );
              emit(
                stageId,
                isError ? 'error' : 'done',
                isError ? 'Ran into an issue on that step' : 'Step complete'
              );

              steps.push({
                tool: toolCall.function.name,
                args: toolArgs,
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

            deterministicShortCircuitReply = tryDeterministicToolReply(steps, userInput);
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

      const finalized = await this.finalizeTurnResponse({
        ctx,
        userInput,
        steps,
        initialReply,
        useSystemTts,
        sharedMemory: options?.sharedMemory,
        onMemoryAdvance: options?.onMemoryAdvance,
      });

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
