import { Injectable, Optional } from '@nestjs/common';
import OpenAI from 'openai';
import { findIWalletAgentStrict } from '../index.js';
import { PLATFORM_SUINS_PARENT_DOMAIN, getAgentCustodyMode } from '../iwallet_zk.js';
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
import { VaultEventsGateway } from '../vault-worker/vault-events.gateway.js';
import { ChatEventStreamService } from '../chat-dag/chat-event-stream.service.js';
import { resolveCanonicalRoomKey } from '../chat-dag/chat-dag.extractor.js';
import {
  assembleAgentContextPacket,
  assembleLiveVoiceContextPacket,
  classifyTurnDomains,
  groundEntitiesFromMemory,
  selectScopedToolsForTurn,
  shapeToolObservationForLlm,
  tryDeterministicToolReply,
  type TurnDomain,
} from './context-engine.js';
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

export interface PendingConfirmationState {
  handle: string;
  domain: string;
  spelledLetters: string;
  spelledSpeech: string;
  targetAddress: string;
  asset: string;
  amount: string;
  exactMatch: boolean;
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

export interface AgentTurnOptions {
  useSystemTts?: boolean;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  pendingConfirmation?: {
    handle?: string;
    domain?: string;
    spelledLetters?: string;
    spelledSpeech?: string;
    targetAddress?: string;
    asset?: string;
    amount?: string;
    exactMatch?: boolean;
  } | null;
  activeHistoryContext?: ActiveHistoryContextPayload | null;
  sharedMemory?: ImmutableSharedMemoryState | null;
  onMemoryAdvance?: (nextState: ImmutableSharedMemoryState) => void;
  onProgress?: (event: AgentProgressEvent) => void;
}

export interface AgentTurnResult {
  reply: string;
  steps: ToolExecutionStep[];
  receipts: ExecutionReceipt[];
  charts?: EChartsLineChartSpec[];
  policyId: string;
  pendingDeposit?: {
    asset: string;
    amount: string;
    agentName?: string;
    identityId?: string;
  } | null;
  pendingConfirmation?: PendingConfirmationState | null;
  pendingZkIntents?: Array<Record<string, any>>;
  updatedVoicePersona?: Record<string, any> | null;
  historyPanel?: Record<string, any> | null;
  selectedHistoryRow?: number | null;
  sharedMemoryMeta?: SharedMemoryLineageSummary;
}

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
      const heldTokens = Array.isArray(source.tokens)
        ? source.tokens
            .slice(0, 8)
            .map((t: any) => ({
              symbol: String(t?.symbol || t?.coinSymbol || '').toUpperCase(),
              balance: String(t?.balanceHuman ?? t?.balance ?? '0'),
            }))
            .filter((t: any) => Boolean(t.symbol))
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
    pendingZkIntentId?: string;
    source: 'chat' | 'voice';
  }): Promise<void> {
    const { ctx, userText, agentText, steps, receipts, charts, pendingZkIntentId, source } = params;
    try {
      await appendChatTurnToUserRecordInDb({
        userAddress: ctx.suiAddress,
        gmail: ctx.user.gmail,
        userId: ctx.userId,
        sessionId: ctx.sessionId,
        userText,
        agentText,
        steps: (steps || []) as Array<Record<string, any>>,
        receipts: (receipts || []) as Array<Record<string, any>>,
        ...(charts && charts.length > 0 ? { charts: charts as Array<Record<string, any>> } : {}),
      });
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
      this.vaultGateway?.notifyUserChatUpdated({
        gmail: ctx.user.gmail,
        address: ctx.suiAddress,
        identityId: ctx.vaultId,
        source,
      });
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
    return getScopedPendingConfirmationFromDb<PendingConfirmationState>({
      userId: ctx.userId,
      sessionId: ctx.sessionId,
      userAddress: ctx.suiAddress,
      gmail: ctx.user.gmail,
    }).catch(() => null);
  }

  private async writeScopedPendingConfirmation(
    ctx: AgentExecutionContext,
    pending: PendingConfirmationState | null
  ): Promise<void> {
    await saveScopedPendingConfirmationToDb({
      userId: ctx.userId,
      sessionId: ctx.sessionId,
      userAddress: ctx.suiAddress,
      gmail: ctx.user.gmail,
      pending,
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
    for (const s of steps) {
      if (
        s.result.includes('SUBDOMAIN_NOT_FOUND') ||
        s.result.includes('is not registered on-chain on iWallet yet')
      ) {
        blockedUnregisteredSubdomain = true;
        reply = s.result
          .replace(/^Error[^:]*:\s*/i, '')
          .replace(/^SUBDOMAIN_NOT_FOUND:\s*/i, '');
      } else if (s.result.includes('INSUFFICIENT_IWALLET_BALANCE')) {
        reply = s.result
          .replace(/^Error[^:]*:\s*/i, '')
          .replace(/^INSUFFICIENT_IWALLET_BALANCE:\s*/i, '');
      } else if (s.result.includes('EXCEEDS_POLICY_BUDGET')) {
        reply = s.result
          .replace(/^Error[^:]*:\s*/i, '')
          .replace(/^EXCEEDS_POLICY_BUDGET:\s*/i, '');
      } else if (
        s.result.includes('Unsupported state or unable to authenticate data') ||
        s.result.includes('does not have a unique iWallet')
      ) {
        reply = `I don't have an authorized iWallet ZK vault for your account yet. Please say "Create my iWallet" to provision your Agent iWallet.`;
      } else if (
        /^MCP error -\d+:/i.test(s.result) ||
        /MCP session subprocess exited prematurely/i.test(s.result)
      ) {
        reply =
          'I hit an internal tool session error while checking your iWallet. Please refresh the page or ensure your Passkey onboarding is active and try again.';
      }
    }

    const receipts = steps
      .map((s) => buildReceiptFromStep(s))
      .filter((r): r is ExecutionReceipt => r !== null);

    let pendingDeposit: AgentTurnResult['pendingDeposit'] = null;
    let pendingConfirmation: PendingConfirmationState | null = null;
    let updatedVoicePersona: UserVoicePersona | null = null;
    let historyPanel: Record<string, any> | null = null;
    const pendingZkIntents: Array<Record<string, any>> = [];
    const charts: EChartsLineChartSpec[] = [];

    for (const s of steps) {
      try {
        const parsed = JSON.parse(s.result);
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
        if (parsed?.status === 'NEEDS_CONFIRMATION' && parsed?.domain) {
          pendingConfirmation = {
            handle: String(parsed.handle || ''),
            domain: String(parsed.domain || ''),
            spelledLetters: String(parsed.spelledLetters || ''),
            spelledSpeech: String(parsed.spelledSpeech || ''),
            targetAddress: String(parsed.targetAddress || ''),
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
      /\b(?:complete|completed|finished|all\s+set|all\s+done|done\s+now|has\s+gone\s+through|went\s+through|successfully\s+(?:swapped|sent|placed|bought|sold|executed|launched|transferred)|swap\s+is\s+(?:fully\s+)?(?:complete|done|confirmed))\b/i.test(
        reply
      )
    ) {
      const firstIntent = pendingZkIntents[0] || {};
      const actionRaw = String(firstIntent.action || 'transaction').replace(/_/g, ' ');
      const actionNoun = actionRaw.includes('swap')
        ? 'swap'
        : actionRaw.includes('limit')
          ? 'limit order'
          : actionRaw.includes('send')
            ? 'transfer'
            : actionRaw;
      reply = `Generating your Groth16 ZK proof and submitting your ${actionNoun} on-chain now...`;
    }

    reply = truncateHexAddressesInText(reply);

    if (useSystemTts) {
      speakSystemTts(reply);
    }

    let sharedMemoryMeta: SharedMemoryLineageSummary | undefined;
    if (params.sharedMemory || steps.length > 0) {
      const baseMemory =
        params.sharedMemory ?? createInitialSharedMemory(ctx, 'wallet-execution-agent');
      const walletSnapshot = extractWalletSnapshotFromSteps(steps);
      const { marketScan, latestForecast } = extractMarketUpdatesFromSteps(steps);
      const observations: Array<{
        kind: SharedMemoryObservation['kind'];
        summary: string;
      }> = [];
      if (walletSnapshot) {
        observations.push({
          kind: 'wallet',
          summary: `Loaded wallet balances: ${walletSnapshot.suiBalance} SUI, ${walletSnapshot.usdcBalance} USDC`,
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
        ...(walletSnapshot ? { walletSnapshot } : {}),
        ...(marketScan ? { marketScan } : {}),
        ...(latestForecast ? { latestForecast } : {}),
        observations,
      });
      sharedMemoryMeta = summarizeSharedMemoryLineage(nextState);
      params.onMemoryAdvance?.(nextState);
    }

    return {
      reply,
      steps,
      receipts,
      ...(charts.length > 0 ? { charts } : {}),
      policyId: (await getLatestPolicyFromDb(ctx.suiAddress).catch(() => '')) || '',
      pendingDeposit,
      pendingConfirmation,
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
  async runTurn(
    ctx: AgentExecutionContext,
    userInput: string,
    options?: AgentTurnOptions
  ): Promise<AgentTurnResult> {
    assertExecutionContextParity(ctx);
    const useSystemTts = Boolean(options?.useSystemTts);

    return runWithExecutionContext(ctx, async () => {
      const serverPending = await this.readScopedPendingConfirmation(ctx);
      const reqPending =
        options?.pendingConfirmation && options.pendingConfirmation.domain
          ? {
              handle: String(options.pendingConfirmation.handle || ''),
              domain: String(options.pendingConfirmation.domain),
              spelledLetters: String(options.pendingConfirmation.spelledLetters || ''),
              spelledSpeech: String(options.pendingConfirmation.spelledSpeech || ''),
              targetAddress: String(options.pendingConfirmation.targetAddress || ''),
              asset: String(options.pendingConfirmation.asset || 'SUI'),
              amount: String(options.pendingConfirmation.amount || ''),
              exactMatch: Boolean(options.pendingConfirmation.exactMatch),
            }
          : null;
      const activePending = reqPending || serverPending;
      const confirmIntent = activePending
        ? extractConfirmationIntent(userInput, activePending.domain)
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
        const sendArgs: Record<string, any> = {
          recipientAddress: activePending.domain,
          asset: activePending.asset || 'SUI',
          ...(activePending.amount ? { amount: activePending.amount } : {}),
          confirmed: true,
        };
        const steps: ToolExecutionStep[] = [];
        let rawText = '';
        await this.runWithScopedMcp(ctx, async (mcpClient) => {
          const res = await mcpClient.callTool('send_asset', sendArgs);
          rawText = res.rawText;
          steps.push({
            tool: 'send_asset',
            args: sendArgs,
            result: rawText,
          });
        });

        let initialReply = `Confirmed ${activePending.handle || activePending.domain} (${activePending.domain}).`;
        try {
          const parsed = JSON.parse(rawText);
          if (parsed?.status === 'REQUIRES_CLIENT_ZK_PROOF') {
            initialReply = `Confirmed ${activePending.spelledLetters ? `${activePending.spelledLetters} — ` : ''}${activePending.domain}. Generating your Groth16 ZK proof and submitting ${activePending.amount ? `${activePending.amount} ` : ''}${activePending.asset || 'SUI'} autonomously now...`;
          } else if (parsed?.digest) {
            initialReply = `Sent ${parsed.amountFormatted || `${activePending.amount} ${activePending.asset}`} to ${activePending.domain}.`;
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
        });
        return confirmedRes;
      }

      if (serverPending && confirmIntent === 'other') {
        await this.writeScopedPendingConfirmation(ctx, null);
      }

      const rawHistory =
        Array.isArray(options?.history) && options.history.length > 0
          ? options.history
          : this.memory
            ? await getRecentChatHistoryFromDb(ctx.suiAddress, ctx.user.gmail, 36).catch(() => [])
            : [];

      const smartWindow = buildSmartContextWindow({
        userInput,
        history: rawHistory,
      });

      const activeHistoryCtx = options?.activeHistoryContext;
      const domains = classifyTurnDomains(userInput, rawHistory, {
        hasPendingConfirmation: Boolean(activePending?.domain),
        hasActiveHistoryPanel: Boolean(activeHistoryCtx?.rows?.length),
      });

      const recalledMemory = this.memory
        ? await this.memory
            .recallForTurn(ctx.user, userInput)
            .catch(() => ({
              facts: [] as AgentUserFact[],
              semanticMemories: [] as AgentSemanticMemory[],
              promptBlock: '',
            }))
        : {
            facts: [] as AgentUserFact[],
            semanticMemories: [] as AgentSemanticMemory[],
            promptBlock: '',
          };

      const budgetedMemory = pruneMemoryForTurnBudget({
        userInput,
        domains,
        facts: recalledMemory.facts || [],
        semanticMemories: recalledMemory.semanticMemories || [],
      });

      const emit = createAgentProgressReporter(
        options?.onProgress,
        'wallet-execution-agent',
        'iWallet Execution & MCP Agent',
        options?.sharedMemory?.versionTag
      );
      emit('routing', 'running', 'Classifying intent & loading vault context…');

      const contextPacket = await this.buildTurnContextPrompt({
        ctx,
        userInput,
        domains,
        recalledFacts: recalledMemory.facts || [],
        memoryPromptBlock: budgetedMemory.promptBlock,
        sessionDigest: smartWindow.sessionDigest,
        pendingConfirmation: activePending,
        activeHistoryContext: activeHistoryCtx,
        sharedMemory: options?.sharedMemory,
      });

      const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
        {
          role: 'system',
          content: contextPacket,
        },
        ...smartWindow.messages,
        { role: 'user', content: userInput },
      ];

      const steps: ToolExecutionStep[] = [];
      const scopedTools = selectScopedToolsForTurn(this.mcp.getOpenAITools(), domains);
      emit('routing', 'done', 'Routed intent to specialist tools');

      let response = await this.openai.chat.completions.create({
        model: MODEL_ID,
        messages,
        ...(scopedTools.length > 0 ? { tools: scopedTools, tool_choice: 'auto' as const } : {}),
      });

      let msg = response.choices[0]?.message;
      if (
        domains.has('market_forecast') &&
        (!msg?.tool_calls || msg.tool_calls.length === 0) &&
        scopedTools.some(
          (t) => t.type === 'function' && t.function.name === 'predict_market_outlook'
        )
      ) {
        response = await this.openai.chat.completions.create({
          model: MODEL_ID,
          messages,
          tools: scopedTools,
          tool_choice: {
            type: 'function',
            function: { name: 'predict_market_outlook' },
          },
        });
        msg = response.choices[0]?.message;
      }
      if (msg) messages.push(msg);

      let deterministicShortCircuitReply: string | null = null;
      const MAX_TOOL_ROUNDS = 4;

      if (msg && msg.tool_calls && msg.tool_calls.length > 0) {
        await this.runWithScopedMcp(ctx, async (mcpClient) => {
          let round = 0;
          while (msg && msg.tool_calls && msg.tool_calls.length > 0 && round < MAX_TOOL_ROUNDS) {
            round += 1;
            let roundToolCount = 0;
            for (const toolCall of msg.tool_calls) {
              if (toolCall.type !== 'function') continue;
              const toolArgs = JSON.parse(toolCall.function.arguments || '{}');
              const stageId = `tool:${toolCall.function.name}:${round}:${roundToolCount}`;
              emit('tool', 'running', `Executing ${toolCall.function.name.replace(/_/g, ' ')}…`);
              const { rawText, isError } = await mcpClient.callTool(
                toolCall.function.name,
                toolArgs
              );
              emit(
                stageId,
                isError ? 'error' : 'done',
                `${isError ? 'Failed' : 'Completed'} ${toolCall.function.name.replace(/_/g, ' ')}`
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

            deterministicShortCircuitReply = tryDeterministicToolReply(steps);
            if (deterministicShortCircuitReply) {
              break;
            }

            if (round >= 2) {
              compactIntraTurnToolMessages(messages, roundToolCount);
            }

            emit('synthesis', 'running', 'Synthesizing final response…');
            response = await this.openai.chat.completions.create({
              model: MODEL_ID,
              messages,
              ...(scopedTools.length > 0 ? { tools: scopedTools } : {}),
            });

            msg = response.choices[0]?.message;
            if (msg) messages.push(msg);
          }
        });
      }

      let initialReply = deterministicShortCircuitReply || msg?.content || 'Done.';
      if (isFinancialAdviceRefusal(initialReply)) {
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
        pendingZkIntentId:
          Array.isArray(finalized.pendingZkIntents) && finalized.pendingZkIntents[0]?.intentId
            ? String(finalized.pendingZkIntents[0].intentId)
            : undefined,
        source: 'chat',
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
