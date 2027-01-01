import { Injectable, Inject, OnModuleDestroy, Optional, forwardRef } from '@nestjs/common';
import { EventEmitter } from 'node:events';
import { AgentService } from '../agent/agent.service.js';
import type { BoundChainRails } from '../agent/context-engine.js';
import { getAuthPrincipalKey, type AuthUser } from '../auth/user-context.js';
import { MarketResearchAgentService } from '../market-research/market-research.service.js';
import { createInitialSharedMemory } from '../agent/shared-memory.js';
import { resolveBoundStellarOwnerForUser } from '../stellar/stellar-vault.service.js';
import { OrchestratorBlackboard } from './blackboard.js';
import {
  assessTransactionFlowAndComplexity,
  type TransactionFlowBlueprint,
} from './transaction-flow.js';
import {
  buildStateGatedBrief,
  formatOrchestrationNarration,
  inferInitialRequestNarration,
} from './briefing.js';
import { OrchestratorPlanner } from './planner.js';
import { OrchestratorScheduler, type PtbBundleExecutor } from './scheduler.js';
import {
  settlementBus,
  type SettlementEvent,
  type SettlementEventBus,
} from './settlement-bus.js';
import {
  SpecialistRegistry,
  type AgentServiceLike,
  type MarketResearchServiceLike,
} from './specialists/registry.js';
import {
  OrchestratorTaskRegistry,
  toPublicTaskUpdate,
} from './task-registry.js';
import type {
  OrchestratorMode,
  OrchestratorNarrationPhase,
  OrchestratorNarrationPriority,
  OrchestratorRunOutcome,
  OrchestratorSubmitInput,
  PlannedTaskSpec,
  PublicTaskUpdate,
  TaskRecord,
  TaskResult,
  UserDecisionInput,
} from './types.js';

export interface OrchestratorPushArtifacts {
  artifactId?: string;
  reply: string;
  steps?: any[];
  receipts?: any[];
  charts?: any[];
  nftArtStudio?: any;
  a2uiSurfaces?: any[];
  pendingZkIntents?: any[];
  pendingOwnerSend?: any;
  pendingTrustedRecipient?: any;
  pendingPolicyBudget?: any;
  pendingConfirmation?: any;
}

export interface OrchestratorPushNotification {
  principalKey: string;
  taskId: string;
  /** Active Gemini Live function call ID associated with this orchestrated run, if any. */
  callId?: string;
  /** Structured lifecycle phase for voice narration & UI sync. */
  phase: OrchestratorNarrationPhase;
  /** Controls live streaming cadence while a NON_BLOCKING tool call is in flight. */
  narrationPriority: OrchestratorNarrationPriority;
  /** True for awaiting_user / saga_advance / final settlement pushes (spoken post-tool); false for in-flight updates. */
  spoken: boolean;
  text: string;
  taskUpdate: PublicTaskUpdate;
  /** Optional Step-2 / async saga artifacts (pendingZkIntents, receipts, charts, pendingOwnerSend) forwarded over WS. */
  artifacts?: OrchestratorPushArtifacts;
}

interface PendingSagaContinuation {
  user: AuthUser;
  sessionId: string;
  request: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  blackboard: OrchestratorBlackboard;
  pendingChainTasks: PlannedTaskSpec[];
  artifactId?: string;
}

export function resolveOrchestratorMode(raw = process.env.ORCHESTRATOR_MODE): OrchestratorMode {
  const norm = String(raw || '').trim().toLowerCase();
  if (norm === 'off' || norm === 'false' || norm === '0') return 'off';
  if (norm === 'shadow') return 'shadow';
  return 'on';
}

function inferActionNoun(request: string, results: TaskResult[]): string {
  const cap = results[results.length - 1]?.capability || '';
  if (cap.includes('swap') || /\bswap\b/i.test(request)) return 'swap';
  if (cap.includes('limit') || /\blimit\s+order\b/i.test(request)) return 'limit order';
  if (cap.includes('send') || /\bsend|transfer\b/i.test(request)) return 'transfer';
  if (cap.includes('balance') || /\bbalance\b/i.test(request)) return 'balance check';
  if (cap.includes('predict') || cap.includes('market')) return 'market analysis';
  return 'request';
}

@Injectable()
export class OrchestratorService implements OnModuleDestroy {
  readonly registry: OrchestratorTaskRegistry;
  readonly planner: OrchestratorPlanner;
  readonly specialists: SpecialistRegistry;
  readonly scheduler: OrchestratorScheduler;
  private readonly modeOverride?: OrchestratorMode;
  private readonly bus: SettlementEventBus;
  private readonly unsubscribeSettlement: () => void;
  private readonly updateEmitter = new EventEmitter();
  private readonly pendingSagas = new Map<string, PendingSagaContinuation>();

  constructor(
    @Optional() @Inject(forwardRef(() => AgentService)) agentService?: AgentService,
    @Optional() marketResearch?: MarketResearchAgentService,
    @Optional()
    deps?: {
      mode?: OrchestratorMode;
      planner?: OrchestratorPlanner;
      specialists?: SpecialistRegistry;
      registry?: OrchestratorTaskRegistry;
      bus?: SettlementEventBus;
      agentServiceLike?: AgentServiceLike;
      marketResearchLike?: MarketResearchServiceLike;
      ptbBundleExecutor?: PtbBundleExecutor;
    }
  ) {
    this.updateEmitter.setMaxListeners(100);
    this.modeOverride = deps?.mode;
    this.registry = deps?.registry ?? new OrchestratorTaskRegistry();
    this.planner = deps?.planner ?? new OrchestratorPlanner();
    const effectiveAgent = deps?.agentServiceLike ?? agentService;
    const effectiveMarket = deps?.marketResearchLike ?? marketResearch;
    this.specialists =
      deps?.specialists ??
      new SpecialistRegistry(
        effectiveAgent as AgentServiceLike,
        effectiveMarket
      );
    this.scheduler = new OrchestratorScheduler(
      this.planner,
      this.specialists,
      deps?.ptbBundleExecutor ? { ptbBundleExecutor: deps.ptbBundleExecutor } : undefined
    );
    this.bus = deps?.bus ?? settlementBus;
    this.unsubscribeSettlement = this.bus.subscribe((event) => {
      void this.handleSettlementEvent(event);
    });
  }

  onModuleDestroy(): void {
    this.unsubscribeSettlement();
    this.updateEmitter.removeAllListeners();
  }

  get mode(): OrchestratorMode {
    return this.modeOverride ?? resolveOrchestratorMode();
  }

  subscribeUpdates(
    user: AuthUser,
    listener: (notification: OrchestratorPushNotification) => void
  ): () => void {
    const principalKey = this.registry.principalOf(user);
    const handler = (notification: OrchestratorPushNotification) => {
      if (notification.principalKey === principalKey) {
        listener(notification);
      }
    };
    this.updateEmitter.on('push', handler);
    return () => {
      this.updateEmitter.off('push', handler);
    };
  }

  private emitUpdate(
    record: TaskRecord,
    opts?: {
      callId?: string;
      phase?: OrchestratorNarrationPhase;
      narrationPriority?: OrchestratorNarrationPriority;
      spoken?: boolean;
      text?: string;
      directCallback?: (u: PublicTaskUpdate) => void;
      artifacts?: OrchestratorPushArtifacts;
    }
  ): void {
    const phase: OrchestratorNarrationPhase =
      opts?.phase ||
      (record.status === 'awaiting_user'
        ? 'awaiting_user'
        : record.status === 'awaiting_device'
          ? 'awaiting_device'
          : record.status === 'done'
            ? 'done'
            : record.status === 'failed'
              ? 'failed'
              : record.status === 'cancelled'
                ? 'cancelled'
                : 'stage_milestone');
    const narrationText =
      opts?.text ||
      record.spokenBrief ||
      record.progressLabel ||
      formatOrchestrationNarration({
        phase,
        specialist: record.specialist,
        capability: record.capability,
      });
    const taskUpdate: PublicTaskUpdate = {
      ...toPublicTaskUpdate(record),
      phase,
      narrationText,
    };
    opts?.directCallback?.(taskUpdate);
    this.updateEmitter.emit('push', {
      principalKey: record.principalKey,
      taskId: record.taskId,
      ...(opts?.callId || record.callId ? { callId: opts?.callId || record.callId } : {}),
      phase,
      narrationPriority: opts?.narrationPriority ?? 'none',
      spoken: Boolean(opts?.spoken),
      text: narrationText,
      taskUpdate,
      ...(opts?.artifacts ? { artifacts: opts.artifacts } : {}),
    } satisfies OrchestratorPushNotification);
  }

  /**
   * Shadow mode helper: plans in the background and logs diagnostics without altering legacy execution.
   */
  shadowPlan(params: {
    request: string;
    history?: Array<{ role: 'user' | 'assistant'; content: string }>;
    sourceTool?: string;
  }): void {
    if (!this.planner.isConfigured) return;
    void this.planner
      .plan({
        request: params.request,
        recentHistory: params.history,
        sourceHint: params.sourceTool,
      })
      .then((res) => {
        if (res.plan) {
          console.log(
            `[OrchestratorShadow] planned ${res.plan.tasks.length} task(s) in ${res.elapsedMs}ms: ${res.plan.tasks
              .map((t) => `${t.specialist}.${t.capability}`)
              .join(' -> ')}`
          );
        } else {
          console.log(
            `[OrchestratorShadow] fallback (${res.fallbackReason}) in ${res.elapsedMs}ms`
          );
        }
      })
      .catch(() => {});
  }

  /**
   * Primary entrypoint for Gemini Live (`execute_iwallet_action` / `delegate_market_research`)
   * and internal resubmissions (`user_decision`).
   */
  async submit(input: OrchestratorSubmitInput): Promise<OrchestratorRunOutcome> {
    const abortController = new AbortController();
    const onExternalAbort = () => abortController.abort(input.signal?.reason);
    input.signal?.addEventListener('abort', onExternalAbort, { once: true });

    const parentTask = this.registry.createTask({
      user: input.user,
      sessionId: input.sessionId,
      request: input.request,
      kind: input.sourceTool === 'delegate_market_research' ? 'read' : 'prepare',
      artifactId: input.artifactId,
      callId: input.callId,
      supersedes: input.supersedes,
      abortController,
    });

    const acceptedNarration = formatOrchestrationNarration({
      phase: 'accepted',
      detail: inferInitialRequestNarration(input.request, input.sourceTool),
    });
    this.registry.updateTask(parentTask.taskId, {
      status: 'running',
      progressLabel: acceptedNarration,
    });
    this.emitUpdate(parentTask, {
      callId: parentTask.callId,
      phase: 'accepted',
      narrationPriority: 'paced',
      text: acceptedNarration,
      directCallback: input.onTaskUpdate,
    });

    const blackboard = new OrchestratorBlackboard(parentTask.taskId, input.sharedMemory, {
      serverAuthorizedExternal: input.serverAuthorizedExternal,
    });
    blackboard.seedEntitiesFromUtterance(input.request);
    blackboard.seedEntitiesFromHistory(input.history);

    // Synchronous O(1) bound-rail topology projection (zero RPC/D1 delay so read fast-lanes stay <5ms same-tick)
    const railKeys = [
      input.user.gmail,
      input.user.address,
      input.user.agentId,
      input.user.sub,
    ];
    const boundRails: BoundChainRails = {
      sui: Boolean(input.user.agentId || input.user.address),
      stellar: Boolean(resolveBoundStellarOwnerForUser(railKeys)),
      solana: false,
    };
    const flowBlueprint: TransactionFlowBlueprint = assessTransactionFlowAndComplexity({
      request: input.request,
      history: input.history,
      boundRails,
      sourceTool: input.sourceTool,
      pendingConfirmation: input.pendingConfirmation,
      selectedNftArtwork: input.selectedNftArtwork,
    });
    blackboard.setTransactionFlow(flowBlueprint);

    const subtaskRecords: TaskRecord[] = [];
    const childTaskMap = new Map<string, TaskRecord>();

    const wrappedOnProgress: OrchestratorSubmitInput['onProgress'] = (event) => {
      input.onProgress?.(event);
      if (!event || event.status !== 'running') return;
      if (event.cancellable || event.stageId.startsWith('cancel_window')) {
        const cancelNarration = formatOrchestrationNarration({
          phase: 'cancel_window',
          detail: event.label,
        });
        this.registry.updateTask(parentTask.taskId, {
          progressLabel: cancelNarration,
        });
        this.emitUpdate(parentTask, {
          callId: parentTask.callId,
          phase: 'cancel_window',
          narrationPriority: 'immediate',
          text: cancelNarration,
          directCallback: input.onTaskUpdate,
        });
        return;
      }
      if (event.stageId === 'routing' || event.stageId === 'synthesis') return;
      const stageNarration = formatOrchestrationNarration({
        phase: 'stage_milestone',
        detail: event.label,
      });
      this.registry.updateTask(parentTask.taskId, {
        progressLabel: stageNarration,
      });
      this.emitUpdate(parentTask, {
        callId: parentTask.callId,
        phase: 'stage_milestone',
        narrationPriority: 'paced',
        text: stageNarration,
        directCallback: input.onTaskUpdate,
      });
    };

    try {
      const schedOut = await this.scheduler.run({
        user: input.user,
        sessionId: input.sessionId,
        request: input.request,
        sourceTool: input.sourceTool,
        toolArgs: input.toolArgs,
        artifactId: input.artifactId,
        history: input.history,
        pendingConfirmation: input.pendingConfirmation,
        activeHistoryContext: input.activeHistoryContext,
        selectedNftArtwork: input.selectedNftArtwork,
        blackboard,
        flowBlueprint,
        onProgress: wrappedOnProgress,
        onMemoryAdvance: input.onMemoryAdvance,
        signal: abortController.signal,
        cancelWindow: input.cancelWindow,
        onOrchestrationEvent: (evt) => {
          const narration = formatOrchestrationNarration({
            phase: evt.phase,
            specialist: evt.specialist,
            capability: evt.capability,
            detail: evt.detail,
            taskCount: evt.taskCount,
          });
          this.registry.updateTask(parentTask.taskId, {
            progressLabel: narration,
          });
          this.emitUpdate(parentTask, {
            callId: parentTask.callId,
            phase: evt.phase,
            narrationPriority: evt.priority,
            text: narration,
            directCallback: input.onTaskUpdate,
          });
        },
        onTaskStatus: (spec, status, result) => {
          let child = childTaskMap.get(spec.id);
          if (!child) {
            child = this.registry.createTask({
              user: input.user,
              sessionId: input.sessionId,
              parentTaskId: parentTask.taskId,
              callId: parentTask.callId,
              request: spec.goal,
              specialist: spec.specialist,
              capability: spec.capability,
              kind: spec.kind,
              artifactId: input.artifactId,
              abortController,
            });
            childTaskMap.set(spec.id, child);
            subtaskRecords.push(child);
            parentTask.subtaskIds = [...(parentTask.subtaskIds || []), child.taskId];
          }
          const childNarration =
            status === 'running'
              ? formatOrchestrationNarration({
                  phase: 'specialist_started',
                  specialist: spec.specialist,
                  capability: spec.capability,
                })
              : result?.spokenBrief ||
                result?.reply?.slice(0, 220) ||
                formatOrchestrationNarration({
                  phase:
                    status === 'done'
                      ? 'done'
                      : status === 'failed'
                        ? 'failed'
                        : status === 'cancelled'
                          ? 'cancelled'
                          : 'stage_milestone',
                  specialist: spec.specialist,
                  capability: spec.capability,
                });
          this.registry.updateTask(child.taskId, {
            status: status as TaskRecord['status'],
            progressLabel: childNarration,
            result,
            spokenBrief: result?.spokenBrief || result?.reply?.slice(0, 220),
            error: result?.errorMessage,
          });
          if (status === 'running') {
            this.registry.updateTask(parentTask.taskId, {
              progressLabel: childNarration,
            });
          }
          this.emitUpdate(child, {
            callId: parentTask.callId,
            phase:
              status === 'running'
                ? 'specialist_started'
                : status === 'done'
                  ? 'done'
                  : status === 'failed'
                    ? 'failed'
                    : status === 'cancelled'
                      ? 'cancelled'
                      : 'stage_milestone',
            narrationPriority: status === 'running' ? 'paced' : 'none',
            text: childNarration,
            directCallback: input.onTaskUpdate,
          });
        },
      });

      if (schedOut.status === 'fallback_legacy') {
        this.registry.updateTask(parentTask.taskId, {
          status: 'done',
          progressLabel: 'Handed off to legacy worker',
        });
        // Notify connected Live Voice clients so the task pill clears immediately on handoff
        this.emitUpdate(parentTask, {
          callId: parentTask.callId,
          phase: 'done',
          narrationPriority: 'none',
          spoken: false,
          text: '',
          directCallback: input.onTaskUpdate,
        });
        for (const sub of subtaskRecords) {
          if (sub.status === 'queued' || sub.status === 'running') {
            this.registry.updateTask(sub.taskId, { status: 'done', progressLabel: 'done' });
            this.emitUpdate(sub, {
              callId: parentTask.callId,
              phase: 'done',
              narrationPriority: 'none',
              spoken: false,
              text: '',
              directCallback: input.onTaskUpdate,
            });
          }
        }
        return {
          taskId: parentTask.taskId,
          status: 'done',
          usedFallbackToLegacy: true,
          usedFastLane: false,
          plannerMs: schedOut.plannerMs,
          iterations: schedOut.iterations,
          reply: '',
          spokenBrief: '',
          instruction: '',
          responseStatus: 'ok',
          steps: [],
          receipts: [],
          charts: [],
          nftArtStudio: null,
          pendingConfirmation: input.pendingConfirmation ?? null,
          pendingZkIntents: [],
          pendingOwnerSend: null,
          pendingDeposit: null,
          policyId: '',
          updatedVoicePersona: null,
          historyPanel: null,
          routeDecisions: [],
          flowBlueprint,
          sharedMemory: blackboard.currentMemory,
          subtasks: subtaskRecords.map(toPublicTaskUpdate),
        };
      }

      return this.finalizeRunOutcome({
        parentTask,
        blackboard,
        input,
        schedOut,
        subtaskRecords,
      });
    } catch (err) {
      const wasAborted = abortController.signal.aborted || Boolean(input.signal?.aborted);
      const termStatus: TaskRecord['status'] = wasAborted ? 'cancelled' : 'failed';
      this.registry.updateTask(parentTask.taskId, {
        status: termStatus,
        progressLabel: termStatus,
        error: err instanceof Error ? err.message : String(err),
      });
      this.emitUpdate(parentTask, {
        callId: parentTask.callId,
        phase: termStatus,
        narrationPriority: 'none',
        spoken: false,
        text: '',
        directCallback: input.onTaskUpdate,
      });
      for (const sub of subtaskRecords) {
        if (sub.status === 'queued' || sub.status === 'running') {
          this.registry.updateTask(sub.taskId, { status: termStatus, progressLabel: termStatus });
          this.emitUpdate(sub, {
            callId: parentTask.callId,
            phase: termStatus,
            narrationPriority: 'none',
            spoken: false,
            text: '',
            directCallback: input.onTaskUpdate,
          });
        }
      }
      throw err;
    } finally {
      input.signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  private finalizeRunOutcome(params: {
    parentTask: TaskRecord;
    blackboard: OrchestratorBlackboard;
    input: OrchestratorSubmitInput;
    schedOut: Awaited<ReturnType<OrchestratorScheduler['run']>>;
    subtaskRecords: TaskRecord[];
  }): OrchestratorRunOutcome {
    const { parentTask, blackboard, input, schedOut, subtaskRecords } = params;
    const results = schedOut.results;
    const steps = results.flatMap((r) => r.steps || []);
    const receipts = results.flatMap((r) => r.receipts || []);
    const charts = results.flatMap((r) => r.charts || []);
    const a2uiSurfaces = results.flatMap((r) => r.a2uiSurfaces || []);
    const pendingZkIntents = results.flatMap((r) => r.pendingZkIntents || []);
    const routeDecisions = blackboard.getAllRouteDecisions();

    let pendingConfirmation = input.pendingConfirmation ?? null;
    let pendingOwnerSend: OrchestratorRunOutcome['pendingOwnerSend'] = null;
    let pendingTrustedRecipient: OrchestratorRunOutcome['pendingTrustedRecipient'] = null;
    let pendingPolicyBudget: OrchestratorRunOutcome['pendingPolicyBudget'] = null;
    let pendingStellarZkIntent: OrchestratorRunOutcome['pendingStellarZkIntent'] = null;
    let pendingNearIntentsSwap: OrchestratorRunOutcome['pendingNearIntentsSwap'] = null;
    let pendingDeposit: OrchestratorRunOutcome['pendingDeposit'] = null;
    let policyId = '';
    let updatedVoicePersona: OrchestratorRunOutcome['updatedVoicePersona'] = null;
    let historyPanel: OrchestratorRunOutcome['historyPanel'] = null;
    let nftArtStudio: OrchestratorRunOutcome['nftArtStudio'] = null;
    let selectedHistoryRow: number | null | undefined = undefined;
    let agentLabel: string | undefined;
    let asset: string | undefined;
    let horizon: string | undefined;

    for (const r of results) {
      if (r.pendingConfirmation !== undefined) pendingConfirmation = r.pendingConfirmation;
      if (r.pendingOwnerSend) pendingOwnerSend = r.pendingOwnerSend;
      if (r.pendingTrustedRecipient) pendingTrustedRecipient = r.pendingTrustedRecipient;
      if (r.pendingPolicyBudget) pendingPolicyBudget = r.pendingPolicyBudget;
      if (r.pendingStellarZkIntent) pendingStellarZkIntent = r.pendingStellarZkIntent;
      if (r.pendingNearIntentsSwap) pendingNearIntentsSwap = r.pendingNearIntentsSwap;
      if (r.pendingDeposit) pendingDeposit = r.pendingDeposit;
      if (r.policyId) policyId = r.policyId;
      if (r.updatedVoicePersona) updatedVoicePersona = r.updatedVoicePersona;
      if (r.historyPanel) historyPanel = r.historyPanel;
      if (r.nftArtStudio) nftArtStudio = r.nftArtStudio;
      if (r.selectedHistoryRow !== undefined) selectedHistoryRow = r.selectedHistoryRow;
      if (r.researchReport) {
        asset = r.researchReport.asset;
        horizon = r.researchReport.horizon;
      }
    }

    const actionNoun = inferActionNoun(input.request, results);
    const combinedReply =
      schedOut.status === 'out_of_scope'
        ? schedOut.outOfScopeReason || "I can't handle that kind of request just yet."
        : schedOut.clarifyQuestion
          ? schedOut.clarifyQuestion
          : results
              .map((r) => r.reply)
              .filter(Boolean)
              .join(' ')
              .trim() || 'Done.';

    const isPasskeyPending =
      (pendingOwnerSend?.mode === 'prepared' ||
        Boolean(pendingTrustedRecipient) ||
        pendingPolicyBudget?.mode === 'prepared') &&
      receipts.length === 0;
    const isDeviceZkPending =
      (pendingZkIntents.length > 0 ||
        Boolean(pendingStellarZkIntent) ||
        Boolean(pendingNearIntentsSwap)) &&
      receipts.length === 0;

    let finalStatus: TaskRecord['status'] =
      schedOut.status === 'out_of_scope'
        ? 'done'
        : schedOut.status === 'fallback_legacy'
          ? 'done'
          : schedOut.status;

    if (isPasskeyPending || isDeviceZkPending) {
      finalStatus = 'awaiting_device';
    }

    const hasInteractiveUi = Boolean(
      nftArtStudio || a2uiSurfaces.length > 0 || charts.length > 0
    );
    const brief = buildStateGatedBrief({
      status: schedOut.status === 'out_of_scope' ? 'out_of_scope' : finalStatus,
      actionNoun,
      rawReply: results[results.length - 1]?.spokenBrief || combinedReply,
      awaitingUserReason: schedOut.clarifyQuestion || combinedReply,
      isPasskeyPending,
      hasInteractiveUi,
      errorMessage: results.find((r) => r.errorMessage)?.errorMessage,
    });

    const pendingIntentIds = pendingZkIntents
      .map((i: any) => String(i?.intentId || i?.id || '').trim())
      .filter(Boolean);
    const pendingSendTicket = pendingOwnerSend?.sendTicket
      ? String(pendingOwnerSend.sendTicket).trim()
      : undefined;
    const pendingPolicyTicket = pendingPolicyBudget?.policyTicket
      ? String(pendingPolicyBudget.policyTicket).trim()
      : undefined;

    this.registry.updateTask(parentTask.taskId, {
      status: finalStatus,
      spokenBrief: brief.spokenBrief,
      awaitingUserReason: finalStatus === 'awaiting_user' ? brief.spokenBrief : undefined,
      pendingConfirmation,
      pendingOwnerSend,
      pendingTrustedRecipient,
      pendingPolicyBudget,
      pendingStellarZkIntent,
      pendingNearIntentsSwap,
      pendingIntentIds: pendingIntentIds.length > 0 ? pendingIntentIds : undefined,
      pendingSendTicket,
      pendingPolicyTicket,
      pendingChainTasks:
        schedOut.pendingChainTasks.length > 0 ? schedOut.pendingChainTasks : undefined,
      result: results[results.length - 1],
      error: finalStatus === 'failed' ? combinedReply : undefined,
      progressLabel:
        finalStatus === 'awaiting_device'
          ? isPasskeyPending
            ? 'Waiting for Passkey authorization'
            : 'Finishing up your request'
          : finalStatus === 'awaiting_user'
            ? 'Waiting for your confirmation'
            : finalStatus,
    });

    if (finalStatus === 'awaiting_device' && schedOut.pendingChainTasks.length > 0) {
      this.pendingSagas.set(parentTask.taskId, {
        user: input.user,
        sessionId: input.sessionId,
        request: input.request,
        history: input.history,
        blackboard,
        pendingChainTasks: schedOut.pendingChainTasks,
        artifactId: input.artifactId,
      });
    }

    this.emitUpdate(parentTask, {
      callId: parentTask.callId,
      phase:
        finalStatus === 'awaiting_user'
          ? 'awaiting_user'
          : finalStatus === 'awaiting_device'
            ? 'awaiting_device'
            : finalStatus === 'failed'
              ? 'failed'
              : finalStatus === 'cancelled'
                ? 'cancelled'
                : 'done',
      narrationPriority: 'none',
      spoken: finalStatus === 'awaiting_user',
      text: brief.spokenBrief,
      directCallback: input.onTaskUpdate,
    });

    const responseStatus: OrchestratorRunOutcome['responseStatus'] = isPasskeyPending
      ? 'pending_passkey_direct_send'
      : isDeviceZkPending
        ? 'pending_device_zk'
        : finalStatus === 'awaiting_user'
          ? 'awaiting_user'
          : finalStatus === 'cancelled'
            ? 'cancelled'
            : finalStatus === 'failed'
              ? 'error'
              : 'ok';

    return {
      taskId: parentTask.taskId,
      status: finalStatus,
      usedFallbackToLegacy: false,
      usedFastLane: schedOut.usedFastLane,
      plannerMs: schedOut.plannerMs,
      iterations: schedOut.iterations,
      reply: combinedReply,
      spokenBrief: brief.spokenBrief,
      instruction: brief.instruction,
      responseStatus,
      steps,
      receipts,
      charts,
      ...(nftArtStudio ? { nftArtStudio } : {}),
      ...(a2uiSurfaces.length > 0 ? { a2uiSurfaces } : {}),
      pendingConfirmation,
      pendingZkIntents,
      pendingOwnerSend,
      ...(pendingTrustedRecipient ? { pendingTrustedRecipient } : {}),
      ...(pendingPolicyBudget ? { pendingPolicyBudget } : {}),
      ...(pendingStellarZkIntent ? { pendingStellarZkIntent } : {}),
      ...(pendingNearIntentsSwap ? { pendingNearIntentsSwap } : {}),
      pendingDeposit,
      policyId,
      updatedVoicePersona,
      historyPanel,
      selectedHistoryRow,
      routeDecisions,
      flowBlueprint: blackboard.getTransactionFlow(),
      sharedMemory: blackboard.currentMemory,
      subtasks: subtaskRecords.map(toPublicTaskUpdate),
      agentLabel,
      asset,
      horizon,
    };
  }

  /**
   * Instant O(1) task status query answered directly from the registry.
   * NEVER spawns a worker or makes an LLM call.
   */
  status(user: AuthUser, taskId?: string): {
    found: boolean;
    task?: PublicTaskUpdate;
    activeTasks: PublicTaskUpdate[];
    spokenReply: string;
  } {
    const active = this.registry
      .listTasksForUser(user, { activeOnly: true, limit: 8 })
      .filter((t) => !t.parentTaskId)
      .map(toPublicTaskUpdate);

    const target = taskId
      ? this.registry.getTask(user, taskId)
      : this.registry.getLatestActiveTask(user) || this.registry.getLatestTask(user);

    if (!target) {
      return {
        found: false,
        activeTasks: active,
        spokenReply: 'You have no active tasks right now.',
      };
    }

    const pub = toPublicTaskUpdate(target);
    const brief = buildStateGatedBrief({
      status: target.status,
      actionNoun: target.capability || 'task',
      rawReply: target.spokenBrief || target.progressLabel || target.request,
      awaitingUserReason: target.awaitingUserReason,
      isPasskeyPending: Boolean(target.pendingSendTicket),
      errorMessage: target.error,
    });

    return {
      found: true,
      task: pub,
      activeTasks: active,
      spokenReply: brief.spokenBrief,
    };
  }

  /**
   * Cancels an active task (and its child subtasks) immediately via AbortController.
   */
  cancel(
    user: AuthUser,
    taskId?: string,
    directCallback?: (update: PublicTaskUpdate) => void
  ): { cancelled: PublicTaskUpdate[]; spokenReply: string } {
    const { cancelled, notFound } = this.registry.cancelTask(user, taskId);
    for (const rec of cancelled) {
      this.pendingSagas.delete(rec.taskId);
      this.emitUpdate(rec, { directCallback });
    }
    if (notFound || cancelled.length === 0) {
      return {
        cancelled: [],
        spokenReply: 'There is no active task to cancel.',
      };
    }
    return {
      cancelled: cancelled.map(toPublicTaskUpdate),
      spokenReply: 'Cancelled that task.',
    };
  }

  /**
   * Relays user choices (`cancel | confirm | modify | choose`) from Gemini Live to the orchestrator.
   */
  async decide(input: UserDecisionInput): Promise<{
    decision: UserDecisionInput['decision'];
    taskId?: string;
    spokenReply: string;
    instruction: string;
    outcome?: OrchestratorRunOutcome;
  }> {
    const target = input.taskId
      ? this.registry.getTask(input.user, input.taskId)
      : this.registry.getLatestActiveTask(input.user);

    if (input.decision === 'cancel') {
      const res = this.cancel(input.user, input.taskId, input.onTaskUpdate);
      return {
        decision: 'cancel',
        taskId: res.cancelled[0]?.taskId,
        spokenReply: res.spokenReply,
        instruction: 'Confirm concisely that the task has been cancelled.',
      };
    }

    if (input.decision === 'modify') {
      const prevTaskId = target?.taskId;
      if (prevTaskId) {
        this.cancel(input.user, prevTaskId, input.onTaskUpdate);
      }
      const revisedRequest = String(input.detail || '').trim();
      if (!revisedRequest) {
        return {
          decision: 'modify',
          taskId: prevTaskId,
          spokenReply: 'Got it, cancelled the previous step. What would you like me to do instead?',
          instruction: 'Ask the user concisely what change they want.',
        };
      }
      const outcome = await this.submit({
        user: input.user,
        sessionId: input.sessionId,
        request: revisedRequest,
        sourceTool: 'user_decision',
        callId: input.callId,
        supersedes: prevTaskId,
        sharedMemory: input.sharedMemory,
        history: input.history,
        pendingConfirmation: input.pendingConfirmation,
        activeHistoryContext: input.activeHistoryContext,
        selectedNftArtwork: input.selectedNftArtwork,
        onProgress: input.onProgress,
        onMemoryAdvance: input.onMemoryAdvance,
        onTaskUpdate: input.onTaskUpdate,
      });
      return {
        decision: 'modify',
        taskId: outcome.taskId,
        spokenReply: outcome.spokenBrief,
        instruction: outcome.instruction,
        outcome,
      };
    }

    if (input.decision === 'confirm') {
      const bareConfirmRe =
        /^\s*(?:yes|yeah|yep|yup|sure|ok(?:ay)?|confirm(?:ed)?|approve[ds]?|proceed|go\s+ahead|do\s+it|send\s+it|yes\s+confirm)\s*[.!?]*\s*$/i;
      let effectiveTarget = target;
      if (!effectiveTarget || bareConfirmRe.test(effectiveTarget.request || '')) {
        const recentTasks = this.registry.listTasksForUser(input.user, { limit: 8 });
        const recentSubstantive = recentTasks.find(
          (t) =>
            !t.parentTaskId &&
            Date.now() - t.updatedAt <= 10 * 60_000 &&
            t.request &&
            !bareConfirmRe.test(t.request)
        );
        if (recentSubstantive) {
          effectiveTarget = recentSubstantive;
        }
      }
      const baseRequest = effectiveTarget?.request || input.detail || 'yes confirm';
      const outcome = await this.submit({
        user: input.user,
        sessionId: input.sessionId,
        request: effectiveTarget?.pendingConfirmation ? 'yes' : baseRequest,
        sourceTool: 'user_decision',
        callId: input.callId,
        supersedes: effectiveTarget?.taskId,
        serverAuthorizedExternal: true,
        sharedMemory: input.sharedMemory,
        history: input.history,
        pendingConfirmation: effectiveTarget?.pendingConfirmation ?? input.pendingConfirmation,
        activeHistoryContext: input.activeHistoryContext,
        selectedNftArtwork: input.selectedNftArtwork,
        onProgress: input.onProgress,
        onMemoryAdvance: input.onMemoryAdvance,
        onTaskUpdate: input.onTaskUpdate,
      });
      return {
        decision: 'confirm',
        taskId: outcome.taskId,
        spokenReply: outcome.spokenBrief,
        instruction: outcome.instruction,
        outcome,
      };
    }

    // decision === 'choose'
    const choicePrompt = input.detail
      ? target
        ? `${target.request} (user chose: ${input.detail})`
        : input.detail
      : target?.request || '';

    const outcome = await this.submit({
      user: input.user,
      sessionId: input.sessionId,
      request: choicePrompt,
      sourceTool: 'user_decision',
      callId: input.callId,
      supersedes: target?.taskId,
      sharedMemory: input.sharedMemory,
      history: input.history,
      pendingConfirmation: input.pendingConfirmation,
      activeHistoryContext: input.activeHistoryContext,
      selectedNftArtwork: input.selectedNftArtwork,
      onProgress: input.onProgress,
      onMemoryAdvance: input.onMemoryAdvance,
      onTaskUpdate: input.onTaskUpdate,
    });
    return {
      decision: 'choose',
      taskId: outcome.taskId,
      spokenReply: outcome.spokenBrief,
      instruction: outcome.instruction,
      outcome,
    };
  }

  /**
   * Handles final on-chain settlement events from `POST /api/zk/execute-intent` and
   * `POST /api/account/owner-send/execute`, moving `awaiting_device` tasks to `done` / `failed`
   * and advancing any dependent sequential saga steps (e.g. step 2 of "swap then send").
   */
  async handleSettlementEvent(event: SettlementEvent): Promise<void> {
    const task = this.registry.findAwaitingDeviceTask({
      principalKey: event.principalKey,
      intentId: event.intentId,
      sendTicket: event.sendTicket,
      policyTicket: event.policyTicket,
    });
    if (!task) return;

    // A cross-chain NEAR Intents bridge/auto-send executes its Sui ZK funding deposit as Phase 1,
    // followed by NEAR Intents solver settlement (~40-90s) and Phase 2 Stellar/Sui final delivery.
    // Never prematurely close the task or tell Live Voice "ZK-SNARK transfer receipt" after Phase 1!
    if (
      event.status !== 'failed' &&
      event.kind === 'zk_intent' &&
      (task.pendingNearIntentsSwap || task.pendingStellarZkIntent)
    ) {
      this.registry.updateTask(task.taskId, {
        progressLabel: 'Origin funding confirmed — bridging via NEAR Intents…',
      });
      return;
    }

    if (event.status === 'failed') {
      this.pendingSagas.delete(task.taskId);
      const brief = buildStateGatedBrief({
        status: 'failed',
        actionNoun: event.action.replace(/_/g, ' '),
        errorMessage: event.errorMessage || event.summary,
      });
      this.registry.updateTask(task.taskId, {
        status: 'failed',
        spokenBrief: brief.spokenBrief,
        error: event.errorMessage || event.summary,
        pendingChainTasks: undefined,
      });
      this.emitUpdate(task, { spoken: true, text: brief.spokenBrief });
      return;
    }

    // Settlement succeeded! Check if a sequential saga chain has remaining steps
    const saga = this.pendingSagas.get(task.taskId);
    if (saga && saga.pendingChainTasks.length > 0) {
      this.pendingSagas.delete(task.taskId);
      const sagaAdvanceText = formatOrchestrationNarration({ phase: 'saga_advance' });
      this.registry.updateTask(task.taskId, {
        status: 'running',
        progressLabel: sagaAdvanceText,
        pendingChainTasks: undefined,
      });
      this.emitUpdate(task, {
        phase: 'saga_advance',
        narrationPriority: 'immediate',
        spoken: true,
        text: sagaAdvanceText,
      });

      const remaining = saga.pendingChainTasks.map((t) => ({
        ...t,
        dependsOn: [],
      }));

      const abortController = task.abortController ?? new AbortController();
      const step2ChildMap = new Map<string, TaskRecord>();
      const chainOut = await this.scheduler.executeDag(remaining, {
        user: saga.user,
        sessionId: saga.sessionId,
        request: saga.request,
        sourceTool: 'execute_iwallet_action',
        artifactId: saga.artifactId,
        history: saga.history,
        blackboard: saga.blackboard,
        signal: abortController.signal,
        onProgress: (progEvent) => {
          if (!progEvent || progEvent.status !== 'running') return;
          if (progEvent.stageId === 'routing' || progEvent.stageId === 'synthesis') return;
          const phase: OrchestratorNarrationPhase =
            progEvent.cancellable || progEvent.stageId.startsWith('cancel_window')
              ? 'cancel_window'
              : 'stage_milestone';
          const text = formatOrchestrationNarration({
            phase,
            detail: progEvent.label,
          });
          this.registry.updateTask(task.taskId, { progressLabel: text });
          this.emitUpdate(task, {
            phase,
            narrationPriority: phase === 'cancel_window' ? 'immediate' : 'paced',
            spoken: false,
            text,
          });
        },
        onOrchestrationEvent: (evt) => {
          const narration = formatOrchestrationNarration({
            phase: evt.phase,
            specialist: evt.specialist,
            capability: evt.capability,
            detail: evt.detail,
            taskCount: evt.taskCount,
          });
          this.registry.updateTask(task.taskId, { progressLabel: narration });
          this.emitUpdate(task, {
            phase: evt.phase,
            narrationPriority: evt.priority,
            spoken: false,
            text: narration,
          });
        },
        onTaskStatus: (spec, status, result) => {
          let child = step2ChildMap.get(spec.id);
          if (!child) {
            child = this.registry.createTask({
              user: saga.user,
              sessionId: saga.sessionId,
              parentTaskId: task.taskId,
              request: spec.goal,
              specialist: spec.specialist,
              capability: spec.capability,
              kind: spec.kind,
              artifactId: saga.artifactId,
              abortController,
            });
            step2ChildMap.set(spec.id, child);
            task.subtaskIds = [...(task.subtaskIds || []), child.taskId];
          }
          const childNarration =
            status === 'running'
              ? formatOrchestrationNarration({
                  phase: 'specialist_started',
                  specialist: spec.specialist,
                  capability: spec.capability,
                })
              : result?.spokenBrief ||
                result?.reply?.slice(0, 220) ||
                formatOrchestrationNarration({
                  phase:
                    status === 'done'
                      ? 'done'
                      : status === 'failed'
                        ? 'failed'
                        : status === 'cancelled'
                          ? 'cancelled'
                          : 'stage_milestone',
                  specialist: spec.specialist,
                  capability: spec.capability,
                });
          this.registry.updateTask(child.taskId, {
            status: status as TaskRecord['status'],
            progressLabel: childNarration,
            result,
            spokenBrief: result?.spokenBrief || result?.reply?.slice(0, 220),
            error: result?.errorMessage,
          });
          if (status === 'running') {
            this.registry.updateTask(task.taskId, { progressLabel: childNarration });
            this.emitUpdate(child, {
              phase: 'specialist_started',
              narrationPriority: 'paced',
              spoken: false,
              text: childNarration,
            });
          }
        },
      });

      const step2Steps = chainOut.results.flatMap((r) => r.steps || []);
      const step2Receipts = chainOut.results.flatMap((r) => r.receipts || []);
      const step2Charts = chainOut.results.flatMap((r) => r.charts || []);
      const step2A2uiSurfaces = chainOut.results.flatMap((r) => r.a2uiSurfaces || []);
      const step2ZkIntents = chainOut.results.flatMap((r) => r.pendingZkIntents || []);
      let step2NftArtStudio: any = null;
      let step2OwnerSend: any = null;
      let step2TrustedRecipient: any = null;
      let step2PolicyBudget: any = null;
      let step2PendingConfirmation: any = null;
      for (const r of chainOut.results) {
        if (r.nftArtStudio) step2NftArtStudio = r.nftArtStudio;
        if (r.pendingOwnerSend) step2OwnerSend = r.pendingOwnerSend;
        if (r.pendingTrustedRecipient) step2TrustedRecipient = r.pendingTrustedRecipient;
        if (r.pendingPolicyBudget) step2PolicyBudget = r.pendingPolicyBudget;
        if (r.pendingConfirmation !== undefined) step2PendingConfirmation = r.pendingConfirmation;
      }

      const step2HasPendingPasskey =
        (step2OwnerSend?.mode === 'prepared' ||
          Boolean(step2TrustedRecipient) ||
          step2PolicyBudget?.mode === 'prepared') &&
        step2Receipts.length === 0;
      const step2HasPendingZk = step2ZkIntents.length > 0 && step2Receipts.length === 0;

      const finalStatus: TaskRecord['status'] =
        step2HasPendingPasskey || step2HasPendingZk
          ? 'awaiting_device'
          : chainOut.status === 'done'
            ? 'done'
            : chainOut.status === 'awaiting_device'
              ? 'awaiting_device'
              : chainOut.status === 'awaiting_user'
                ? 'awaiting_user'
                : chainOut.status === 'cancelled'
                  ? 'cancelled'
                  : 'failed';
      const step2Reply = chainOut.results.map((r) => r.reply).filter(Boolean).join(' ');
      const brief = buildStateGatedBrief({
        status: finalStatus,
        actionNoun: inferActionNoun(saga.request, chainOut.results),
        rawReply: step2Reply || event.summary,
        awaitingUserReason: step2Reply,
        isPasskeyPending: step2HasPendingPasskey,
      });

      const step2IntentIds = step2ZkIntents
        .map((i: any) => String(i?.intentId || i?.id || '').trim())
        .filter(Boolean);
      const step2SendTicket = step2OwnerSend?.sendTicket
        ? String(step2OwnerSend.sendTicket).trim()
        : undefined;
      const step2PolicyTicket = step2PolicyBudget?.policyTicket
        ? String(step2PolicyBudget.policyTicket).trim()
        : undefined;

      this.registry.updateTask(task.taskId, {
        status: finalStatus,
        spokenBrief: brief.spokenBrief,
        progressLabel:
          finalStatus === 'awaiting_device'
            ? step2HasPendingPasskey
              ? 'Waiting for Passkey authorization'
              : 'Finishing up your request'
            : finalStatus,
        pendingIntentIds: step2IntentIds.length > 0 ? step2IntentIds : undefined,
        pendingSendTicket: step2SendTicket,
        pendingPolicyTicket: step2PolicyTicket,
        pendingConfirmation: step2PendingConfirmation ?? undefined,
        pendingOwnerSend: step2OwnerSend ?? undefined,
        pendingPolicyBudget: step2PolicyBudget ?? undefined,
        pendingChainTasks:
          chainOut.pendingChainTasks.length > 0 ? chainOut.pendingChainTasks : undefined,
      });

      if (finalStatus === 'awaiting_device' && chainOut.pendingChainTasks.length > 0) {
        this.pendingSagas.set(task.taskId, {
          ...saga,
          pendingChainTasks: chainOut.pendingChainTasks,
        });
      }

      const hasStep2Artifacts =
        step2ZkIntents.length > 0 ||
        Boolean(step2OwnerSend) ||
        Boolean(step2TrustedRecipient) ||
        Boolean(step2PolicyBudget) ||
        Boolean(step2PendingConfirmation) ||
        Boolean(step2NftArtStudio) ||
        step2A2uiSurfaces.length > 0 ||
        step2Receipts.length > 0 ||
        step2Charts.length > 0 ||
        step2Steps.length > 0;

      const step2Artifacts: OrchestratorPushArtifacts | undefined = hasStep2Artifacts
        ? {
            artifactId: saga.artifactId ? `${saga.artifactId}:step2` : `saga:${task.taskId}:step2`,
            reply: step2Reply || brief.spokenBrief,
            ...(step2Steps.length > 0 ? { steps: step2Steps } : {}),
            ...(step2Receipts.length > 0 ? { receipts: step2Receipts } : {}),
            ...(step2Charts.length > 0 ? { charts: step2Charts } : {}),
            ...(step2NftArtStudio ? { nftArtStudio: step2NftArtStudio } : {}),
            ...(step2A2uiSurfaces.length > 0 ? { a2uiSurfaces: step2A2uiSurfaces } : {}),
            ...(step2ZkIntents.length > 0 ? { pendingZkIntents: step2ZkIntents } : {}),
            ...(step2OwnerSend ? { pendingOwnerSend: step2OwnerSend } : {}),
            ...(step2TrustedRecipient ? { pendingTrustedRecipient: step2TrustedRecipient } : {}),
            ...(step2PolicyBudget ? { pendingPolicyBudget: step2PolicyBudget } : {}),
            ...(step2PendingConfirmation ? { pendingConfirmation: step2PendingConfirmation } : {}),
          }
        : undefined;

      this.emitUpdate(task, {
        phase:
          finalStatus === 'awaiting_device'
            ? 'awaiting_device'
            : finalStatus === 'awaiting_user'
              ? 'awaiting_user'
              : finalStatus === 'done'
                ? 'settled'
                : finalStatus === 'cancelled'
                  ? 'cancelled'
                  : 'failed',
        narrationPriority: 'immediate',
        spoken: true,
        text: brief.spokenBrief,
        artifacts: step2Artifacts,
      });
      return;
    }

    // Single-step device settlement complete
    const brief = buildStateGatedBrief({
      status: 'done',
      rawReply: event.summary,
    });
    this.registry.updateTask(task.taskId, {
      status: 'done',
      spokenBrief: brief.spokenBrief,
      progressLabel: 'Confirmed on-chain',
    });
    this.emitUpdate(task, {
      phase: 'settled',
      narrationPriority: 'immediate',
      spoken: true,
      text: brief.spokenBrief,
    });
  }

  /** Helper for tests and callers needing a fresh initial shared memory. */
  static createTestSharedMemory(user: AuthUser, sessionId: string) {
    return createInitialSharedMemory(
      { userId: getAuthPrincipalKey(user) || user.address || user.gmail, sessionId },
      'orchestrator'
    );
  }
}
