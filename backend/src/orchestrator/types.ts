import type { AgentId } from '../mcp/tools/types.js';
import type { AuthUser } from '../auth/user-context.js';
import type {
  ActiveHistoryContextPayload,
  AgentTurnResult,
  PendingConfirmationState,
  SelectedNftArtworkPayload,
} from '../agent/agent.service.js';
import type { ImmutableSharedMemoryState } from '../agent/shared-memory.js';
import type { AgentProgressEvent, MarketResearchReport } from '../market-research/market-research.service.js';
import type { ExecutionReceipt, ToolExecutionStep } from '../agent/receipts.js';
import type { ChatChartSpec } from '../visualization/echarts-diagram.types.js';
import type { NftArtStudioPayload } from '../nft/dicebear-catalog.js';
import type { A2UISurfaceEnvelope } from '../a2ui/a2ui.types.js';
import type { RouteDecision } from '../agents/wallet/route-planner.js';
import type {
  TransactionFlowBlueprint,
  TransactionFlowSummary,
} from './transaction-flow.js';

export type OrchestratorMode = 'off' | 'shadow' | 'on';

export type TaskKind = 'read' | 'prepare' | 'commit';

export type TaskStatus =
  | 'queued'
  | 'running'
  | 'awaiting_user'
  | 'awaiting_device'
  | 'done'
  | 'failed'
  | 'cancelled';

export type OrchestratorNarrationPhase =
  | 'accepted'
  | 'plan_ready'
  | 'specialist_started'
  | 'cancel_window'
  | 'stage_milestone'
  | 'auto_recovery'
  | 'ptb_fusion'
  | 'saga_advance'
  | 'awaiting_user'
  | 'awaiting_device'
  | 'settled'
  | 'done'
  | 'failed'
  | 'cancelled';

export type OrchestratorNarrationPriority = 'immediate' | 'paced' | 'none';

export type UserDecisionKind = 'cancel' | 'confirm' | 'modify' | 'choose';

export interface PlannedTaskSpec {
  id: string;
  specialist: AgentId;
  capability: string;
  goal: string;
  inputs: Record<string, unknown>;
  dependsOn: string[];
  kind: TaskKind;
}

export interface OrchestratorPlan {
  status: 'planned' | 'out_of_scope' | 'clarify';
  summary: string;
  tasks: PlannedTaskSpec[];
  clarifyQuestion?: string;
  outOfScopeReason?: string;
}

export interface ResolvedEntity {
  key: string;
  kind: 'recipient' | 'asset' | 'pool' | 'amount' | 'object';
  label: string;
  value: string;
  /** True only when produced by a deterministic resolver/tool or explicitly provided by the user. */
  verified: boolean;
  source: 'user_utterance' | 'tool_result' | 'memory_fact';
  isExternal?: boolean;
  domain?: string | null;
  meta?: Record<string, unknown>;
}

export interface BlackboardSlice {
  planId: string;
  taskId: string;
  agentId: AgentId;
  goal: string;
  inputs: Record<string, unknown>;
  /** Only the resolved entities relevant to this task. */
  entities: ResolvedEntity[];
  /** Outputs from direct `dependsOn` ancestor tasks only. */
  dependencyOutputs: Record<
    string,
    {
      specialist: AgentId;
      capability: string;
      status: TaskStatus;
      summary: string;
      data?: Record<string, unknown>;
    }
  >;
  sharedMemory: ImmutableSharedMemoryState;
  /** Compact Orchestrator task-complexity & transaction-flow slice for the controlled sub-agent. */
  transactionFlow?: TransactionFlowSummary | null;
  /** Server-side authorization flags (never exposed to LLM tool schemas). */
  serverAuthorizedExternal?: boolean;
}

export interface TaskResult {
  taskId: string;
  specialist: AgentId;
  capability: string;
  status: 'done' | 'awaiting_user' | 'awaiting_device' | 'failed' | 'cancelled';
  reply: string;
  spokenBrief?: string;
  steps?: ToolExecutionStep[];
  receipts?: ExecutionReceipt[];
  charts?: ChatChartSpec[];
  nftArtStudio?: NftArtStudioPayload | null;
  a2uiSurfaces?: A2UISurfaceEnvelope[];
  pendingConfirmation?: PendingConfirmationState | null;
  pendingZkIntents?: any[];
  pendingOwnerSend?: AgentTurnResult['pendingOwnerSend'];
  pendingTrustedRecipient?: AgentTurnResult['pendingTrustedRecipient'];
  pendingSolanaPtbPolicy?: AgentTurnResult['pendingSolanaPtbPolicy'];
  pendingStellarZkIntent?: AgentTurnResult['pendingStellarZkIntent'];
  pendingSolanaZkIntent?: AgentTurnResult['pendingSolanaZkIntent'];
  pendingNearIntentsSwap?: AgentTurnResult['pendingNearIntentsSwap'];
  pendingDeposit?: AgentTurnResult['pendingDeposit'];
  policyId?: string;
  updatedVoicePersona?: AgentTurnResult['updatedVoicePersona'];
  historyPanel?: AgentTurnResult['historyPanel'];
  selectedHistoryRow?: number | null;
  researchReport?: MarketResearchReport;
  routeDecision?: RouteDecision;
  discoveredEntities?: ResolvedEntity[];
  errorCode?: string;
  errorMessage?: string;
  data?: Record<string, unknown>;
  nextSharedMemory?: ImmutableSharedMemoryState;
}

export interface TaskRecord {
  taskId: string;
  parentTaskId?: string;
  principalKey: string;
  sessionId: string;
  request: string;
  specialist?: AgentId;
  capability?: string;
  kind: TaskKind;
  status: TaskStatus;
  progressLabel?: string;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  artifactId?: string;
  callId?: string;
  supersedes?: string;
  /** Child DAG task IDs when this is a top-level orchestrated run. */
  subtaskIds?: string[];
  /** Remaining tasks waiting on an `awaiting_device` settlement (sequential saga). */
  pendingChainTasks?: PlannedTaskSpec[];
  /** Pending external/cap/choice confirmation metadata. */
  awaitingUserReason?: string;
  pendingConfirmation?: PendingConfirmationState | null;
  pendingOwnerSend?: AgentTurnResult['pendingOwnerSend'];
  pendingTrustedRecipient?: AgentTurnResult['pendingTrustedRecipient'];
  pendingSolanaPtbPolicy?: AgentTurnResult['pendingSolanaPtbPolicy'];
  pendingStellarZkIntent?: AgentTurnResult['pendingStellarZkIntent'];
  pendingSolanaZkIntent?: AgentTurnResult['pendingSolanaZkIntent'];
  pendingNearIntentsSwap?: AgentTurnResult['pendingNearIntentsSwap'];
  /** Pending device ZK intent IDs or Passkey sendTicket for settlement matching. */
  pendingIntentIds?: string[];
  pendingSendTicket?: string;
  result?: TaskResult;
  spokenBrief?: string;
  error?: string;
  abortController?: AbortController;
}

export interface PublicTaskUpdate {
  taskId: string;
  parentTaskId?: string;
  request: string;
  specialist?: AgentId;
  capability?: string;
  kind: TaskKind;
  status: TaskStatus;
  phase?: OrchestratorNarrationPhase;
  progressLabel?: string;
  narrationText?: string;
  spokenBrief?: string;
  awaitingUserReason?: string;
  updatedAt: number;
  cancellable: boolean;
}

export interface OrchestratorSubmitInput {
  user: AuthUser;
  sessionId: string;
  request: string;
  sourceTool: 'execute_iwallet_action' | 'delegate_market_research' | 'user_decision';
  toolArgs?: Record<string, unknown>;
  artifactId?: string;
  callId?: string;
  supersedes?: string;
  serverAuthorizedExternal?: boolean;
  sharedMemory: ImmutableSharedMemoryState;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  pendingConfirmation?: PendingConfirmationState | null;
  activeHistoryContext?: ActiveHistoryContextPayload | null;
  selectedNftArtwork?: SelectedNftArtworkPayload | null;
  onProgress?: (event: AgentProgressEvent) => void;
  onMemoryAdvance?: (nextState: ImmutableSharedMemoryState) => void;
  onTaskUpdate?: (update: PublicTaskUpdate) => void;
  signal?: AbortSignal;
  cancelWindow?: { ms: number; releaseSignal?: AbortSignal };
}

export interface OrchestratorRunOutcome {
  taskId: string;
  status: TaskStatus;
  usedFallbackToLegacy: boolean;
  usedFastLane: boolean;
  plannerMs: number;
  iterations: number;
  reply: string;
  spokenBrief: string;
  instruction: string;
  responseStatus: 'ok' | 'pending_device_zk' | 'pending_passkey_direct_send' | 'awaiting_user' | 'cancelled' | 'error';
  steps: ToolExecutionStep[];
  receipts: ExecutionReceipt[];
  charts: ChatChartSpec[];
  nftArtStudio?: NftArtStudioPayload | null;
  a2uiSurfaces?: A2UISurfaceEnvelope[];
  pendingConfirmation: PendingConfirmationState | null;
  pendingZkIntents: any[];
  pendingOwnerSend: AgentTurnResult['pendingOwnerSend'];
  pendingTrustedRecipient?: AgentTurnResult['pendingTrustedRecipient'];
  pendingSolanaPtbPolicy?: AgentTurnResult['pendingSolanaPtbPolicy'];
  pendingStellarZkIntent?: AgentTurnResult['pendingStellarZkIntent'];
  pendingSolanaZkIntent?: AgentTurnResult['pendingSolanaZkIntent'];
  pendingNearIntentsSwap?: AgentTurnResult['pendingNearIntentsSwap'];
  pendingDeposit: AgentTurnResult['pendingDeposit'];
  policyId: string;
  updatedVoicePersona: AgentTurnResult['updatedVoicePersona'];
  historyPanel: AgentTurnResult['historyPanel'];
  selectedHistoryRow?: number | null;
  routeDecisions: RouteDecision[];
  /** Orchestrator task-complexity classification and ordered multi-rail transaction flow stages. */
  flowBlueprint?: TransactionFlowBlueprint | null;
  sharedMemory: ImmutableSharedMemoryState;
  subtasks: PublicTaskUpdate[];
  agentLabel?: string;
  asset?: string;
  horizon?: string;
}

export interface UserDecisionInput {
  user: AuthUser;
  sessionId: string;
  taskId?: string;
  callId?: string;
  decision: UserDecisionKind;
  detail?: string;
  sharedMemory: ImmutableSharedMemoryState;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  pendingConfirmation?: PendingConfirmationState | null;
  activeHistoryContext?: ActiveHistoryContextPayload | null;
  selectedNftArtwork?: SelectedNftArtworkPayload | null;
  onProgress?: (event: AgentProgressEvent) => void;
  onMemoryAdvance?: (nextState: ImmutableSharedMemoryState) => void;
  onTaskUpdate?: (update: PublicTaskUpdate) => void;
}

export interface SpecialistRunContext {
  user: AuthUser;
  sessionId: string;
  task: PlannedTaskSpec;
  slice: BlackboardSlice;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  pendingConfirmation?: PendingConfirmationState | null;
  activeHistoryContext?: ActiveHistoryContextPayload | null;
  selectedNftArtwork?: SelectedNftArtworkPayload | null;
  artifactId?: string;
  riskGuardApproved: boolean;
  onProgress?: (event: AgentProgressEvent) => void;
  onMemoryAdvance?: (nextState: ImmutableSharedMemoryState) => void;
  signal: AbortSignal;
  cancelWindow?: { ms: number; releaseSignal?: AbortSignal };
}

export interface SpecialistAgent {
  readonly id: AgentId;
  run(ctx: SpecialistRunContext): Promise<TaskResult>;
}
