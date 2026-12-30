import { Body, Controller, Get, HttpCode, HttpException, Inject, Optional, Post, forwardRef } from '@nestjs/common';
import { fetchActivePolicyFromChain } from '../index.js';
import { requireExecutionContext } from '../auth/user-context.js';
import {
  AgentService,
  sanitizeSelectedNftArtwork,
  type ActiveHistoryContextPayload,
  type AgentTurnResult,
} from '../agent/agent.service.js';
import {
  createInitialSharedMemory,
  summarizeSharedMemoryLineage,
} from '../agent/shared-memory.js';
import { OrchestratorService } from '../orchestrator/orchestrator.service.js';
import { sanitizeUserFacingReply } from '../agent/user-error-sanitizer.js';
import { sanitizeA2UIActionEnvelope } from '../a2ui/a2ui.types.js';
import { bindSolanaOwnerForUser } from '../solana/solana-vault.service.js';
import {
  bindStellarDeviceOwnerForUser,
  bindStellarOwnerForUser,
} from '../stellar/stellar-vault.service.js';
import {
  bindSolanaVaultForAuthenticatedUser,
  lookupCrossChainBindingForUser,
} from '../cross-chain/cross-chain-directory.js';
import { isValidStellarAccountId, isValidStellarContractId } from '../utils/constants.js';

function resolveTurnPersistence(body: Record<string, any> | null | undefined): 'client-owned' | undefined {
  if (!body || typeof body !== 'object') return undefined;
  if (body.persistence === 'client-owned') return 'client-owned';
  const convId = typeof body.conversationId === 'string' ? body.conversationId.trim() : '';
  if (convId && convId !== 'main') return 'client-owned';
  return undefined;
}

@Controller('api')
export class AgentController {
  constructor(
    private readonly agent: AgentService,
    @Optional()
    @Inject(forwardRef(() => OrchestratorService))
    private readonly orchestrator?: OrchestratorService
  ) {}

  // 4. Direct Launch Form Submission Endpoint (`/api/launch`) -> OpenRouter Agent / MCP Server
  @Post('launch')
  @HttpCode(200)
  async launch(@Body() body: Record<string, any>) {
    try {
      const {
        tokenSymbol,
        tokenName,
        tokenDesc,
        logoUrl,
        fundingAmountSui = 0.1,
        policyObjectId: _ignoredPolicyId,
      } = body ?? {};

      // Identity is the frozen AgentExecutionContext of this request; body identity fields are ignored
      const ctx = requireExecutionContext();

      const onChainPolicy = await fetchActivePolicyFromChain(ctx.suiAddress);
      const activePolicy = onChainPolicy?.policyObjectId;
      if (!activePolicy) {
        throw new HttpException(
          {
            error:
              'No active AgentPolicy found on-chain for your connected wallet. Connect Slush Wallet and sign the Risk Policy first.',
          },
          400
        );
      }

      const launchPrompt = `Launch a new coin with symbol "${tokenSymbol || 'PEPE'}", name "${tokenName || 'Pepe Coin'}", description "${tokenDesc || 'Launched via iWallet Agentic Commerce'}", logo URL "${logoUrl || 'https://example.com/logo.png'}", and fundingAmountSui ${Number(fundingAmountSui) || 0.1} using launch_and_tunnel against my synced policyObjectId ${activePolicy}.`;
      console.log(`\n🚀 [Launch Form Submitted]: ${launchPrompt}`);
      const persistence = resolveTurnPersistence(body);
      const result = await this.agent.runTurn(ctx, launchPrompt, {
        ...(persistence ? { persistence } : {}),
      });

      return result;
    } catch (err) {
      if (err instanceof HttpException) throw err;
      const message = err instanceof Error ? err.message : String(err);
      console.error('Error handling /api/launch:', err);
      throw new HttpException(
        { error: sanitizeUserFacingReply(message) || 'There was a problem launching your token. Please try again in a moment.' },
        500
      );
    }
  }

  // Voice / Chat command endpoint
  @Post('chat')
  @HttpCode(200)
  async chat(@Body() body: Record<string, any>) {
    try {
      const {
        message,
        history,
        pendingConfirmation,
        activeHistoryContext,
        selectedNftArtwork,
        solanaOwnerAddress,
        stellarOwnerAddress,
        stellarDeviceOwnerAddress,
        stellarNetwork,
      } = body ?? {};
      if (!message || !String(message).trim()) {
        throw new HttpException({ error: 'Message is required' }, 400);
      }
      const cleanHistory = Array.isArray(history)
        ? history
            .filter(
              (m: any) =>
                m &&
                (m.role === 'user' || m.role === 'assistant') &&
                typeof m.content === 'string' &&
                m.content.trim().length > 0
            )
            .slice(-40)
            .map((m: any) => ({ role: m.role as 'user' | 'assistant', content: String(m.content) }))
        : undefined;
      const cleanPendingConfirmation =
        pendingConfirmation &&
        typeof pendingConfirmation === 'object' &&
        (pendingConfirmation.domain || pendingConfirmation.targetAddress)
          ? {
              handle: pendingConfirmation.handle ? String(pendingConfirmation.handle) : undefined,
              domain: String(pendingConfirmation.domain || pendingConfirmation.targetAddress || ''),
              targetAddress: pendingConfirmation.targetAddress
                ? String(pendingConfirmation.targetAddress)
                : undefined,
              shortAddress: pendingConfirmation.shortAddress
                ? String(pendingConfirmation.shortAddress)
                : undefined,
              isExternal: Boolean(pendingConfirmation.isExternal),
              recipientType:
                pendingConfirmation.recipientType === 'external_address' ||
                pendingConfirmation.recipientType === 'external_suins' ||
                pendingConfirmation.recipientType === 'platform_fuzzy'
                  ? (pendingConfirmation.recipientType as
                      | 'external_address'
                      | 'external_suins'
                      | 'platform_fuzzy')
                  : undefined,
              spelledLetters: pendingConfirmation.spelledLetters
                ? String(pendingConfirmation.spelledLetters)
                : undefined,
              asset: pendingConfirmation.asset ? String(pendingConfirmation.asset) : undefined,
              amount: pendingConfirmation.amount ? String(pendingConfirmation.amount) : undefined,
              exactMatch:
                typeof pendingConfirmation.exactMatch === 'boolean'
                  ? pendingConfirmation.exactMatch
                  : undefined,
            }
          : null;
      const cleanActiveHistoryContext: ActiveHistoryContextPayload | null =
        activeHistoryContext &&
        typeof activeHistoryContext === 'object' &&
        Array.isArray(activeHistoryContext.rows) &&
        activeHistoryContext.rows.length > 0
          ? {
              identityId: activeHistoryContext.identityId
                ? String(activeHistoryContext.identityId)
                : undefined,
              handle: activeHistoryContext.handle ? String(activeHistoryContext.handle) : null,
              suinsName: activeHistoryContext.suinsName
                ? String(activeHistoryContext.suinsName)
                : null,
              isSelf: Boolean(activeHistoryContext.isSelf),
              selectedRowNumber:
                typeof activeHistoryContext.selectedRowNumber === 'number'
                  ? activeHistoryContext.selectedRowNumber
                  : null,
              rows: activeHistoryContext.rows
                .slice(0, 50)
                .filter((r: any) => r && Number.isFinite(Number(r.rowNumber)) && r.title)
                .map((r: any) => ({
                  rowNumber: Number(r.rowNumber),
                  digest: String(r.digest || ''),
                  category: r.category ? String(r.category) : undefined,
                  title: String(r.title).slice(0, 140),
                  subtitle: r.subtitle ? String(r.subtitle).slice(0, 140) : undefined,
                  amountFormatted: r.amountFormatted ? String(r.amountFormatted) : null,
                  timestamp: r.timestamp ? String(r.timestamp) : null,
                  counterpartyHandle: r.counterpartyHandle ? String(r.counterpartyHandle) : null,
                })),
            }
          : null;
      const cleanSelectedNftArtwork = sanitizeSelectedNftArtwork(selectedNftArtwork);
      const persistence = resolveTurnPersistence(body);
      const ctx = requireExecutionContext();
      if (
        typeof solanaOwnerAddress === 'string' &&
        /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(solanaOwnerAddress.trim())
      ) {
        const cleanSolOwner = solanaOwnerAddress.trim();
        bindSolanaOwnerForUser(
          [ctx.user.gmail, ctx.user.address, ctx.user.agentId, ctx.user.sub, ctx.vaultId],
          cleanSolOwner
        );
        void bindSolanaVaultForAuthenticatedUser({
          ownerAddress: cleanSolOwner,
          user: { ...ctx.user, vaultId: ctx.vaultId },
        }).catch(() => {});
      }
      const stellarKeys = [
        ctx.user.gmail,
        ctx.user.address,
        ctx.user.agentId,
        ctx.user.sub,
        ctx.vaultId,
      ];
      const cleanStellarDeviceG =
        typeof stellarDeviceOwnerAddress === 'string' &&
        isValidStellarAccountId(stellarDeviceOwnerAddress.trim())
          ? stellarDeviceOwnerAddress.trim()
          : null;
      const cleanStellarOwner =
        typeof stellarOwnerAddress === 'string' &&
        (isValidStellarAccountId(stellarOwnerAddress.trim()) ||
          isValidStellarContractId(stellarOwnerAddress.trim()))
          ? stellarOwnerAddress.trim()
          : cleanStellarDeviceG;
      if (cleanStellarOwner) {
        // A chat request can arrive before browser hydration finishes. Only the
        // dedicated Stellar binding flow should change the saved receiving vault.
        const existing = await lookupCrossChainBindingForUser({
          chain: 'stellar',
          network: typeof stellarNetwork === 'string' ? stellarNetwork : undefined,
          keys: stellarKeys,
        });
        const owner = existing?.owner_address || cleanStellarOwner;
        bindStellarOwnerForUser(stellarKeys, owner);
        if (cleanStellarDeviceG) {
          bindStellarDeviceOwnerForUser(stellarKeys, cleanStellarDeviceG);
        } else if (isValidStellarAccountId(owner)) {
          bindStellarDeviceOwnerForUser(stellarKeys, owner);
        }
      }
      console.log(`\n🎙️ [Voice/Web User (${ctx.userId.slice(0, 12)}/${ctx.sessionId.slice(0, 10)})]: ${message}`);
      const hasServerPending = !cleanPendingConfirmation
        ? await this.agent.hasActivePendingConfirmation(ctx).catch(() => false)
        : true;
      const canOrchestrateChat =
        Boolean(this.orchestrator && this.orchestrator.mode === 'on') &&
        !hasServerPending &&
        !cleanActiveHistoryContext;

      if (canOrchestrateChat && this.orchestrator) {
        const initialMemory = createInitialSharedMemory(ctx, 'chat-orchestrator');
        const orchOutcome = await this.orchestrator.submit({
          user: ctx.user,
          sessionId: ctx.sessionId,
          request: String(message),
          sourceTool: 'execute_iwallet_action',
          sharedMemory: initialMemory,
          history: cleanHistory || [],
          pendingConfirmation: null,
          activeHistoryContext: null,
          selectedNftArtwork: cleanSelectedNftArtwork,
        });

        if (!orchOutcome.usedFallbackToLegacy) {
          const flow = orchOutcome.flowBlueprint;
          const orchestratedResult: AgentTurnResult = {
            reply: orchOutcome.reply,
            steps: orchOutcome.steps,
            receipts: orchOutcome.receipts,
            charts: orchOutcome.charts,
            ...(orchOutcome.nftArtStudio ? { nftArtStudio: orchOutcome.nftArtStudio } : {}),
            ...(orchOutcome.a2uiSurfaces?.length ? { a2uiSurfaces: orchOutcome.a2uiSurfaces } : {}),
            policyId: orchOutcome.policyId,
            pendingDeposit: orchOutcome.pendingDeposit,
            pendingConfirmation: orchOutcome.pendingConfirmation,
            pendingOwnerSend: orchOutcome.pendingOwnerSend,
            ...(orchOutcome.pendingTrustedRecipient
              ? { pendingTrustedRecipient: orchOutcome.pendingTrustedRecipient }
              : {}),
            ...(orchOutcome.pendingSolanaPtbPolicy
              ? { pendingSolanaPtbPolicy: orchOutcome.pendingSolanaPtbPolicy }
              : {}),
            ...(orchOutcome.pendingStellarZkIntent
              ? { pendingStellarZkIntent: orchOutcome.pendingStellarZkIntent }
              : {}),
            ...(orchOutcome.pendingSolanaZkIntent
              ? { pendingSolanaZkIntent: orchOutcome.pendingSolanaZkIntent }
              : {}),
            ...(orchOutcome.pendingNearIntentsSwap
              ? { pendingNearIntentsSwap: orchOutcome.pendingNearIntentsSwap }
              : {}),
            pendingZkIntents: orchOutcome.pendingZkIntents,
            updatedVoicePersona: orchOutcome.updatedVoicePersona,
            historyPanel: orchOutcome.historyPanel,
            selectedHistoryRow: orchOutcome.selectedHistoryRow,
            sharedMemoryMeta: summarizeSharedMemoryLineage(orchOutcome.sharedMemory),
            ...(flow
              ? {
                  orchestration: {
                    taskId: orchOutcome.taskId,
                    complexity: flow.complexity,
                    complexityScore: flow.complexityScore,
                    executionStrategy: flow.executionStrategy,
                    stages: flow.stages,
                    subtasksCount: orchOutcome.subtasks.length,
                  },
                }
              : {}),
          };

          if (persistence !== 'client-owned') {
            await this.agent.recordOrchestratedChatTurn({
              ctx,
              userText: String(message),
              agentText: orchestratedResult.reply,
              steps: orchestratedResult.steps,
              receipts: orchestratedResult.receipts,
              charts: orchestratedResult.charts,
              nftArtStudio: orchestratedResult.nftArtStudio,
              a2uiSurfaces: orchestratedResult.a2uiSurfaces,
              pendingZkIntentId:
                Array.isArray(orchestratedResult.pendingZkIntents) &&
                orchestratedResult.pendingZkIntents[0]?.intentId
                  ? String(orchestratedResult.pendingZkIntents[0].intentId)
                  : undefined,
              persistence,
            });
          }

          console.log(
            `🤖 [Orchestrated Agent (${flow?.complexity || 'planned'}/score=${flow?.complexityScore ?? '?'})]: ${orchestratedResult.reply}\n`
          );
          return orchestratedResult;
        }
      }

      const result = await this.agent.runTurn(ctx, String(message), {
        useSystemTts: false,
        history: cleanHistory,
        pendingConfirmation: cleanPendingConfirmation,
        activeHistoryContext: cleanActiveHistoryContext,
        selectedNftArtwork: cleanSelectedNftArtwork,
        ...(persistence ? { persistence } : {}),
      });
      console.log(`🤖 [Agent]: ${result.reply}\n`);

      return result;
    } catch (err) {
      if (err instanceof HttpException) throw err;
      const message = err instanceof Error ? err.message : String(err);
      console.error('Error handling /api/chat:', err);
      throw new HttpException(
        {
          error:
            sanitizeUserFacingReply(message) ||
            'There was a problem completing your request. Please try again in a moment.',
        },
        500
      );
    }
  }

  // Lightweight async conversation title generator for sidebar threads
  @Post('chat/title')
  @HttpCode(200)
  async chatTitle(@Body() body: Record<string, any>) {
    requireExecutionContext();
    const firstUserMessage = String(body?.firstUserMessage || body?.message || '').trim();
    const firstAgentReply = String(body?.firstAgentReply || body?.reply || '').trim();
    if (!firstUserMessage) {
      return { ok: true, title: 'New Chat' };
    }
    const title = await this.agent.generateConversationTitle(firstUserMessage, firstAgentReply);
    return { ok: true, title };
  }

  // A2UI v1.0 `renderer_to_agent` deterministic typed action endpoint
  @Post('a2ui/action')
  @HttpCode(200)
  async a2uiAction(@Body() body: Record<string, any>) {
    try {
      const envelope = sanitizeA2UIActionEnvelope(body);
      if (!envelope) {
        throw new HttpException({ error: 'Invalid or unsupported A2UI action envelope.' }, 400);
      }
      const ctx = requireExecutionContext();
      console.log(
        `\n🧩 [A2UI Action (${ctx.userId.slice(0, 12)}/${ctx.sessionId.slice(0, 10)})]: ${envelope.actionName} (${envelope.surfaceId})`
      );
      const persistence = resolveTurnPersistence(body);
      const result = await this.agent.executeA2UIAction(ctx, envelope, {
        useSystemTts: false,
        ...(persistence ? { persistence } : {}),
      });
      console.log(`🤖 [A2UI Result]: ${result.reply}\n`);
      return result;
    } catch (err) {
      if (err instanceof HttpException) throw err;
      const message = err instanceof Error ? err.message : String(err);
      console.error('Error handling /api/a2ui/action:', err);
      const isValidationErr =
        /please enter|please upload|missing collectionref|was not found/i.test(message);
      throw new HttpException(
        {
          error:
            isValidationErr
              ? message
              : sanitizeUserFacingReply(message) ||
                'There was a problem completing that action. Please try again in a moment.',
        },
        isValidationErr ? 400 : 500
      );
    }
  }
}
