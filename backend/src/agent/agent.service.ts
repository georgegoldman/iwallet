import { Injectable, Optional } from '@nestjs/common';
import OpenAI from 'openai';
import { findIWalletAgentStrict } from '../index.js';
import { PLATFORM_SUINS_PARENT_DOMAIN, getAgentCustodyMode } from '../iwallet_zk.js';
import { requireUser, type AuthUser } from '../auth/user-context.js';
import { getLatestLaunchedToken, getLatestPolicyFromDb } from '../db.js';
import {
  appendChatTurnToUserRecordInDb,
  getRecentChatHistoryFromDb,
  getUserAgentVoiceIdentity,
  getUserVoicePersonaFromDb,
} from '../user_data.js';
import { type UserVoicePersona } from '../live-voice/voice-persona.js';
import { McpService } from '../mcp/mcp.service.js';
import { MemoryService } from '../memory/memory.service.js';
import type { AgentSemanticMemory, AgentUserFact } from '../memory/memory.types.js';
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
import { speakSystemTts } from './speech.js';

const MODEL_ID = (process.env.OPENAI_MODEL || 'gpt-4o-mini').trim();
const CONFIRMATION_TTL_MS = 5 * 60 * 1000;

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
 * AgentService (`src/agent/agent.service.ts`).
 * Owns the OpenRouter/OpenAI LLM loop and delegates all tool discovery and tool execution
 * to `McpService` (`src/mcp/`), where the set of tools is registered in `src/mcp/tools.ts`.
 */
@Injectable()
export class AgentService {
  private readonly openai = createOpenAIClient();
  private readonly pendingConfirmationsByUser = new Map<
    string,
    PendingConfirmationState & { expiresAt: number }
  >();

  constructor(
    private readonly mcp: McpService,
    @Optional() private readonly memory?: MemoryService
  ) {}

  async buildLiveVoicePersonaContext(user: AuthUser): Promise<{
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

  ingestLiveVoiceTurn(user: AuthUser, userText: string, assistantText: string): void {
    if (!this.memory) return;
    const u = (userText || '').trim();
    const a = (assistantText || '').trim();
    if (!u || !a) return;
    void appendChatTurnToUserRecordInDb({
      userAddress: user.address,
      gmail: user.gmail,
      userText: u,
      agentText: a,
    })
      .then(async () => {
        if (this.memory?.syncAndDistillChatHistory) {
          const hist = await getRecentChatHistoryFromDb(user.address, user.gmail, 24).catch(
            () => []
          );
          if (hist.length >= 4) {
            this.memory.syncAndDistillChatHistory(user, hist);
          }
        }
      })
      .catch(() => {});
    this.memory.ingestCompletedTurn({
      user,
      userInput: u,
      assistantReply: a,
      steps: [],
    });
  }

  private getUserConfirmationKey(user: AuthUser): string {
    return (user.address || user.sub || user.gmail || '').trim().toLowerCase();
  }

  private getServerPendingConfirmation(user: AuthUser): PendingConfirmationState | null {
    const key = this.getUserConfirmationKey(user);
    if (!key) return null;
    const entry = this.pendingConfirmationsByUser.get(key);
    if (!entry) return null;
    if (entry.expiresAt < Date.now()) {
      this.pendingConfirmationsByUser.delete(key);
      return null;
    }
    return entry;
  }

  private setServerPendingConfirmation(
    user: AuthUser,
    pending: PendingConfirmationState | null
  ): void {
    const key = this.getUserConfirmationKey(user);
    if (!key) return;
    if (!pending) {
      this.pendingConfirmationsByUser.delete(key);
      return;
    }
    this.pendingConfirmationsByUser.set(key, {
      ...pending,
      expiresAt: Date.now() + CONFIRMATION_TTL_MS,
    });
  }

  get tools() {
    return this.mcp.getTools();
  }

  private async buildTurnContextPrompt(params: {
    user: AuthUser;
    userInput: string;
    domains: ReadonlySet<TurnDomain>;
    recalledFacts: ReadonlyArray<AgentUserFact>;
    memoryPromptBlock: string;
    sessionDigest?: string | null;
    pendingConfirmation: PendingConfirmationState | null;
    activeHistoryContext: ActiveHistoryContextPayload | null | undefined;
  }): Promise<string> {
    const { user, userInput, domains, recalledFacts, memoryPromptBlock } = params;
    const connectedUserAddr = user.address;
    const connectedGmail = user.gmail;

    const [userIWallet, latestToken] = await Promise.all([
      findIWalletAgentStrict(connectedUserAddr || user.agentId || connectedGmail).catch(() => null),
      domains.has('launchpad_curve')
        ? getLatestLaunchedToken(undefined, connectedUserAddr).catch(() => null)
        : Promise.resolve(null),
    ]);

    const custodyMode = getAgentCustodyMode(userIWallet);
    const lookupAddr =
      connectedUserAddr || userIWallet?.owner_address || userIWallet?.identity_id || undefined;
    const lookupGmail = connectedGmail || userIWallet?.authorized_gmail || undefined;

    const [voiceIdentity, userVoicePersona] = await Promise.all([
      getUserAgentVoiceIdentity(
        userIWallet?.identity_id || connectedUserAddr || undefined,
        lookupGmail
      ).catch(() => ({ callName: '', pronunciation: '' })),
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
      identityId: userIWallet?.identity_id || user.agentId || null,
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
    });
  }

  private async finalizeTurnResponse(params: {
    user: AuthUser;
    userInput?: string;
    steps: ToolExecutionStep[];
    initialReply: string;
    useSystemTts: boolean;
  }) {
    const { user, steps, useSystemTts } = params;
    let reply = params.initialReply || 'Done.';

    // Extract optional [SELECT_HISTORY_ROW: <n>] marker emitted when inspecting a row from activeHistoryContext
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

    let pendingDeposit: {
      asset: string;
      amount: string;
      agentName?: string;
      identityId?: string;
    } | null = null;
    let pendingConfirmation: PendingConfirmationState | null = null;
    let updatedVoicePersona: UserVoicePersona | null = null;
    const pendingZkIntents: Array<Record<string, any>> = [];

    for (const s of steps) {
      try {
        const parsed = JSON.parse(s.result);
        if (s.tool === 'update_voice_persona' && parsed?.status === 'VOICE_PERSONA_UPDATED' && parsed?.voicePersona) {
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
        // ignore
      }
    }

    if (blockedUnregisteredSubdomain) {
      pendingZkIntents.length = 0;
      pendingConfirmation = null;
    } else if (pendingZkIntents.length > 0 || receipts.some((r) => r.type === 'TRANSFER')) {
      pendingConfirmation = null;
    }
    this.setServerPendingConfirmation(user, pendingConfirmation);

    reply = truncateHexAddressesInText(reply);

    if (useSystemTts) {
      speakSystemTts(reply);
    }
    return {
      reply,
      steps,
      receipts,
      policyId: (await getLatestPolicyFromDb(user.address).catch(() => '')) || '',
      pendingDeposit,
      pendingConfirmation,
      pendingZkIntents,
      updatedVoicePersona,
      selectedHistoryRow,
    };
  }

  /**
   * Core agent loop used by the Web Voice/Chat UI (`/api/chat`).
   * Handles deterministic pending transfer confirmations ("yes" / "no") and otherwise
   * runs the OpenRouter/OpenAI LLM loop through `McpService`.
   */
  async runAgentTurn(
    userInput: string,
    useSystemTts: boolean = false,
    options?: {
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
    }
  ): Promise<{
    reply: string;
    steps: ToolExecutionStep[];
    receipts: ExecutionReceipt[];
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
  }> {
    const user = requireUser();

    const serverPending = this.getServerPendingConfirmation(user);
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
      this.setServerPendingConfirmation(user, null);
      const cancelReply = 'Transfer cancelled. Who would you like to send to instead?';
      if (useSystemTts) speakSystemTts(cancelReply);
      return {
        reply: cancelReply,
        steps: [],
        receipts: [],
        policyId: (await getLatestPolicyFromDb(user.address).catch(() => '')) || '',
        pendingDeposit: null,
        pendingConfirmation: null,
        pendingZkIntents: [],
      };
    }

    if (activePending && confirmIntent === 'confirm') {
      this.setServerPendingConfirmation(user, null);
      const sendArgs: Record<string, any> = {
        recipientAddress: activePending.domain,
        asset: activePending.asset || 'SUI',
        ...(activePending.amount ? { amount: activePending.amount } : {}),
        confirmed: true,
      };
      const steps: ToolExecutionStep[] = [];
      let rawText = '';
      await this.mcp.withUserSession(user, async (mcpSession) => {
        const res = await mcpSession.callTool('send_asset', sendArgs);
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
          initialReply = `Confirmed ${activePending.spelledLetters ? `${activePending.spelledLetters} — ` : ''}${activePending.domain}. Prepared ${activePending.amount ? `${activePending.amount} ` : ''}${activePending.asset || 'SUI'} for on-device Groth16 proving. Click Approve & Generate ZK Proof on your device.`;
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

      return this.finalizeTurnResponse({
        user,
        steps,
        initialReply,
        useSystemTts,
      });
    }

    // Any new non-confirmation message clears stale pending state before starting the turn
    if (serverPending && confirmIntent === 'other') {
      this.setServerPendingConfirmation(user, null);
    }

    // Hydrate from SQL chat_messages_json when caller omitted history (e.g. fresh voice/API session)
    const rawHistory =
      Array.isArray(options?.history) && options.history.length > 0
        ? options.history
        : this.memory
          ? await getRecentChatHistoryFromDb(user.address, user.gmail, 36).catch(() => [])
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
          .recallForTurn(user, userInput)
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

    const contextPacket = await this.buildTurnContextPrompt({
      user,
      userInput,
      domains,
      recalledFacts: recalledMemory.facts || [],
      memoryPromptBlock: budgetedMemory.promptBlock,
      sessionDigest: smartWindow.sessionDigest,
      pendingConfirmation: activePending,
      activeHistoryContext: activeHistoryCtx,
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

    let response = await this.openai.chat.completions.create({
      model: MODEL_ID,
      messages,
      ...(scopedTools.length > 0 ? { tools: scopedTools, tool_choice: 'auto' as const } : {}),
    });

    let msg = response.choices[0]?.message;
    if (msg) messages.push(msg);

    let deterministicShortCircuitReply: string | null = null;
    const MAX_TOOL_ROUNDS = 4;

    if (msg && msg.tool_calls && msg.tool_calls.length > 0) {
      await this.mcp.withUserSession(user, async (mcpSession) => {
        let round = 0;
        while (msg && msg.tool_calls && msg.tool_calls.length > 0 && round < MAX_TOOL_ROUNDS) {
          round += 1;
          let roundToolCount = 0;
          for (const toolCall of msg.tool_calls) {
            if (toolCall.type !== 'function') continue;
            const toolArgs = JSON.parse(toolCall.function.arguments || '{}');
            const { rawText, isError } = await mcpSession.callTool(
              toolCall.function.name,
              toolArgs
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

    const finalized = await this.finalizeTurnResponse({
      user,
      userInput,
      steps,
      initialReply: deterministicShortCircuitReply || msg?.content || 'Done.',
      useSystemTts,
    });

    // Non-blocking background persistence into user_records SQL + Agent -> User SQL fact & pgvector store
    if (this.memory) {
      void appendChatTurnToUserRecordInDb({
        userAddress: user.address,
        gmail: user.gmail,
        userText: userInput,
        agentText: finalized.reply,
        steps: finalized.steps as Array<Record<string, any>>,
        receipts: finalized.receipts as Array<Record<string, any>>,
      }).catch(() => {});
      this.memory.ingestCompletedTurn({
        user,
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
          this.memory.syncAndDistillChatHistory(user, rollingTurns);
        }
      }
    }

    return finalized;
  }
}
