import {
  advanceSharedMemory,
  rollbackSharedMemory,
  type ImmutableSharedMemoryState,
} from '../agent/shared-memory.js';
import { groundCrossChainIntent } from '../agent/cross-chain-intent.js';
import {
  summarizeTransactionFlow,
  type TransactionFlowBlueprint,
} from './transaction-flow.js';
import type { AgentId } from '../mcp/tools/types.js';
import type { RouteDecision } from '../agents/wallet/route-planner.js';
import type { AgentDelta } from './agent-delta.js';
import type {
  BlackboardSlice,
  PlannedTaskSpec,
  ResolvedEntity,
  TaskResult,
  UserDecisionKind,
} from './types.js';

export interface BlackboardCheckpoint {
  memoryVersion: number;
  entities: ResolvedEntity[];
  taskResults: Array<[string, TaskResult]>;
  routeDecisions: RouteDecision[];
  userDecisions: Array<{ decision: UserDecisionKind; detail?: string; at: number }>;
}

/**
 * Orchestrator Blackboard built on top of `ImmutableSharedMemoryState`.
 * Owns cross-agent entities, task results, route audit logs, user decisions,
 * checkpoint/rollback, and narrow per-specialist projection slices so agents
 * never see raw outputs from unrelated agents.
 */
export class OrchestratorBlackboard {
  readonly planId: string;
  private sharedMemory: ImmutableSharedMemoryState;
  private readonly entities = new Map<string, ResolvedEntity>();
  private readonly taskResults = new Map<string, TaskResult>();
  private readonly routeDecisions: RouteDecision[] = [];
  private readonly userDecisions: Array<{ decision: UserDecisionKind; detail?: string; at: number }> = [];
  private serverAuthorizedExternal = false;
  private transactionFlow: TransactionFlowBlueprint | null = null;

  constructor(
    planId: string,
    initialMemory: ImmutableSharedMemoryState,
    opts?: { serverAuthorizedExternal?: boolean }
  ) {
    this.planId = planId;
    this.sharedMemory = initialMemory;
    this.serverAuthorizedExternal = Boolean(opts?.serverAuthorizedExternal);
  }

  get currentMemory(): ImmutableSharedMemoryState {
    return this.sharedMemory;
  }

  get isExternalAuthorized(): boolean {
    return this.serverAuthorizedExternal;
  }

  setServerAuthorizedExternal(authorized: boolean): void {
    this.serverAuthorizedExternal = authorized;
  }

  setTransactionFlow(flow: TransactionFlowBlueprint | null): void {
    this.transactionFlow = flow;
  }

  getTransactionFlow(): TransactionFlowBlueprint | null {
    return this.transactionFlow;
  }

  /**
   * Seeds entities explicitly extracted from the user's own utterance (e.g. a 0x address or .sui domain
   * they explicitly spoke/typed) so Risk Guard can distinguish user-provided targets from LLM-invented ones.
   */
  seedEntitiesFromUtterance(utterance: string): void {
    const text = String(utterance || '');
    // 0x... Sui addresses explicitly written/spoken by user
    const hexMatches = text.match(/\b0x[a-fA-F0-9]{16,64}\b/g) || [];
    for (const hex of hexMatches) {
      const lower = hex.toLowerCase();
      this.recordEntity({
        key: `recipient:${lower}`,
        kind: 'recipient',
        label: lower,
        value: lower,
        verified: true,
        source: 'user_utterance',
        isExternal: true,
      });
    }
    // .iwallet.sui or external .sui domains explicitly written/spoken
    const suiMatches = text.match(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.sui\b/gi) || [];
    for (const dom of suiMatches) {
      const lower = dom.toLowerCase();
      const isPlatform = lower.endsWith('.iwallet.sui');
      this.recordEntity({
        key: `recipient:${lower}`,
        kind: 'recipient',
        label: lower,
        value: lower,
        verified: true,
        source: 'user_utterance',
        isExternal: !isPlatform,
        domain: lower,
      });
    }
    // @handle explicitly mentioned
    const handleMatches = text.match(/@[a-z0-9_-]{2,}/gi) || [];
    for (const handle of handleMatches) {
      const lower = handle.toLowerCase();
      this.recordEntity({
        key: `recipient:${lower}`,
        kind: 'recipient',
        label: lower,
        value: lower,
        verified: true,
        source: 'user_utterance',
        isExternal: false,
      });
    }
    // Stellar G... / C... StrKey addresses explicitly mentioned
    const stellarMatches = text.match(/(?<![A-Za-z0-9_:/.-])[GC][A-Z2-7]{55}(?![A-Za-z0-9_])/g) || [];
    for (const addr of stellarMatches) {
      this.recordEntity({
        key: `recipient:${addr.toLowerCase()}`,
        kind: 'recipient',
        label: addr,
        value: addr,
        verified: true,
        source: 'user_utterance',
        isExternal: true,
      });
    }
    // Grounded cross-chain transfer/swap entities (origin/destination assets, amount, recipient)
    const crossChain = groundCrossChainIntent(text);
    if (crossChain) {
      if (crossChain.originAsset) {
        this.recordEntity({
          key: `asset:origin:${crossChain.originAsset.toLowerCase()}`,
          kind: 'asset',
          label: `${crossChain.originAsset} (${crossChain.originChain || 'origin'})`,
          value: crossChain.originAsset,
          verified: true,
          source: 'user_utterance',
        });
      }
      if (crossChain.destinationAsset) {
        this.recordEntity({
          key: `asset:dest:${crossChain.destinationAsset.toLowerCase()}`,
          kind: 'asset',
          label: `${crossChain.destinationAsset} (${crossChain.destinationChain || 'dest'})`,
          value: crossChain.destinationAsset,
          verified: true,
          source: 'user_utterance',
        });
      }
      if (typeof crossChain.amount === 'number' && crossChain.amount > 0) {
        this.recordEntity({
          key: 'amount:cross_chain',
          kind: 'amount',
          label: String(crossChain.amount),
          value: String(crossChain.amount),
          verified: true,
          source: 'user_utterance',
        });
      }
      if (crossChain.recipient) {
        const lowerRecip = crossChain.recipient.toLowerCase();
        this.recordEntity({
          key: `recipient:${lowerRecip}`,
          kind: 'recipient',
          label: crossChain.recipient,
          value: crossChain.recipient,
          verified: true,
          source: 'user_utterance',
          isExternal: !crossChain.recipient.startsWith('@') && !lowerRecip.endsWith('.iwallet.sui'),
        });
      }
    }
  }

  /**
   * Seeds recently discussed token symbols from the last few conversation turns as unverified
   * `memory_fact` context hints so specialists and swap resolvers retain multi-turn continuity
   * on elliptical follow-ups ("swap 200 of that token to USDC", "convert it") without ever
   * granting external-recipient verification.
   */
  seedEntitiesFromHistory(
    history?: ReadonlyArray<{ role: string; content: string }>
  ): void {
    if (!Array.isArray(history) || history.length === 0) return;
    const knownTokRe =
      /\b(?:SUI|USDC|DBUSDC|USDT|DEEP|WAL|CETUS|LOFI|BTC|WBTC|LBTC|SBTC|ETH|WETH|BLUE|NAVX|NS|BUCK|SCA|BLUB|HIPPO|SEND|TURBOS|FLOWX|AFSUI|HASUI|VSUI|SOL|JUP|BONK|WIF|XLM|NEAR)\b|\$([A-Za-z][A-Za-z0-9]{1,10})\b/gi;
    const seen: string[] = [];
    const recent = history.slice(-8);
    for (let i = recent.length - 1; i >= 0 && seen.length < 3; i -= 1) {
      const content = String(recent[i]?.content || '');
      if (!content) continue;
      for (const m of content.matchAll(knownTokRe)) {
        const sym = String(m[1] || m[0] || '')
          .replace(/^\$/, '')
          .trim()
          .toUpperCase();
        if (!sym || seen.includes(sym)) continue;
        seen.push(sym);
        const key = `asset:recent:${sym.toLowerCase()}`;
        if (!this.entities.has(key)) {
          this.recordEntity({
            key,
            kind: 'asset',
            label: `recent_token:${sym}`,
            value: sym,
            verified: false,
            source: 'memory_fact',
          });
        }
        if (seen.length >= 3) break;
      }
    }
  }

  recordEntity(entity: ResolvedEntity): void {
    this.entities.set(entity.key, { ...entity });
  }

  getEntities(kind?: ResolvedEntity['kind']): ResolvedEntity[] {
    const all = Array.from(this.entities.values());
    return kind ? all.filter((e) => e.kind === kind) : all;
  }

  hasVerifiedRecipient(candidate: string): ResolvedEntity | undefined {
    const norm = String(candidate || '').trim().toLowerCase();
    if (!norm) return undefined;
    for (const entity of this.entities.values()) {
      if (entity.kind !== 'recipient' || !entity.verified) continue;
      if (
        entity.value.toLowerCase() === norm ||
        entity.label.toLowerCase() === norm ||
        (entity.domain && entity.domain.toLowerCase() === norm)
      ) {
        return entity;
      }
    }
    return undefined;
  }

  recordTaskResult(result: TaskResult): void {
    this.taskResults.set(result.taskId, result);
    if (Array.isArray(result.discoveredEntities)) {
      for (const entity of result.discoveredEntities) {
        this.recordEntity(entity);
      }
    }
    if (result.routeDecision) {
      this.routeDecisions.push(result.routeDecision);
    }
    if (result.nextSharedMemory && result.nextSharedMemory.version >= this.sharedMemory.version) {
      this.sharedMemory = result.nextSharedMemory;
    } else {
      this.sharedMemory = advanceSharedMemory(this.sharedMemory, {
        authorAgent: `specialist:${result.specialist}`,
        summary: `${result.specialist}.${result.capability}: ${result.status}`,
        observations: [
          {
            kind: result.specialist === 'market' ? 'market_scan' : 'execution',
            summary: `[${result.specialist}.${result.capability}] ${result.reply.slice(0, 180)}`,
          },
        ],
      });
    }
  }

  /**
   * Single-writer Orchestrator commit from a pure Layer 3 worker `AgentDelta`.
   * Advances `State_vN -> State_v(N+1)` with Sui `IIdentityV2` object version & digest tracking.
   */
  applyAgentDelta(delta: AgentDelta): ImmutableSharedMemoryState {
    if (Array.isArray(delta.discoveredEntities)) {
      for (const entity of delta.discoveredEntities) {
        this.recordEntity(entity);
      }
    }
    this.sharedMemory = advanceSharedMemory(this.sharedMemory, {
      authorAgent: `orchestrator<-${delta.worker}:${delta.specialist}`,
      summary: delta.summary,
      ...(delta.walletSnapshotPatch !== undefined
        ? { walletSnapshot: delta.walletSnapshotPatch }
        : {}),
      observations: delta.observations,
      suiIdentityVersion:
        delta.settlement?.newSuiIdentityVersion ??
        delta.baseSuiIdentityVersion ??
        this.sharedMemory.suiIdentityVersion ??
        null,
      lastTxDigest: delta.settlement?.digest ?? this.sharedMemory.lastTxDigest ?? null,
    });
    return this.sharedMemory;
  }

  getTaskResult(taskId: string): TaskResult | undefined {
    return this.taskResults.get(taskId);
  }

  getAllRouteDecisions(): RouteDecision[] {
    return [...this.routeDecisions];
  }

  recordUserDecision(decision: UserDecisionKind, detail?: string): void {
    this.userDecisions.push({ decision, detail, at: Date.now() });
    if (decision === 'confirm') {
      this.serverAuthorizedExternal = true;
    }
    this.sharedMemory = advanceSharedMemory(this.sharedMemory, {
      authorAgent: 'orchestrator',
      summary: `User decision: ${decision}${detail ? ` (${detail.slice(0, 80)})` : ''}`,
    });
  }

  checkpoint(): BlackboardCheckpoint {
    return {
      memoryVersion: this.sharedMemory.version,
      entities: Array.from(this.entities.values()).map((e) => ({ ...e })),
      taskResults: Array.from(this.taskResults.entries()),
      routeDecisions: [...this.routeDecisions],
      userDecisions: [...this.userDecisions],
    };
  }

  rollbackTo(cp: BlackboardCheckpoint): void {
    const rolled = rollbackSharedMemory(this.sharedMemory, cp.memoryVersion);
    if (rolled) {
      this.sharedMemory = rolled;
    }
    this.entities.clear();
    for (const e of cp.entities) {
      this.entities.set(e.key, { ...e });
    }
    this.taskResults.clear();
    for (const [k, v] of cp.taskResults) {
      this.taskResults.set(k, v);
    }
    this.routeDecisions.length = 0;
    this.routeDecisions.push(...cp.routeDecisions);
    this.userDecisions.length = 0;
    this.userDecisions.push(...cp.userDecisions);
  }

  /**
   * Projects a minimal, narrow slice of the blackboard for a specific specialist task.
   * Boundary rule: a specialist sees ONLY relevant resolved entities and outputs of its direct
   * `dependsOn` tasks — never unrelated tasks' raw outputs.
   */
  projectSlice(task: PlannedTaskSpec): BlackboardSlice {
    const depOutputs: BlackboardSlice['dependencyOutputs'] = {};
    for (const depId of task.dependsOn || []) {
      const res = this.taskResults.get(depId);
      if (!res) continue;
      depOutputs[depId] = {
        specialist: res.specialist,
        capability: res.capability,
        status: res.status,
        summary: res.reply.slice(0, 400),
        data: res.data,
      };
    }

    // Filter entities relevant to the specialist's domain
    const relevantKinds = new Set<ResolvedEntity['kind']>(
      task.specialist === 'wallet' ||
        task.specialist === 'payroll' ||
        task.specialist === 'scheduler' ||
        task.specialist === 'identity' ||
        task.specialist === 'policy'
        ? ['recipient', 'asset', 'amount']
        : task.specialist === 'nft'
          ? ['recipient', 'asset', 'amount', 'object']
          : task.specialist === 'deepbook' ||
              task.specialist === 'launchpad' ||
              task.specialist === 'perps' ||
              task.specialist === 'yield' ||
              task.specialist === 'prediction'
            ? ['asset', 'pool', 'amount', 'object']
            : ['asset']
    );
    const entities = Array.from(this.entities.values()).filter((e) => relevantKinds.has(e.kind));

    return {
      planId: this.planId,
      taskId: task.id,
      agentId: task.specialist as AgentId,
      goal: task.goal,
      inputs: { ...(task.inputs || {}) },
      entities,
      dependencyOutputs: depOutputs,
      sharedMemory: this.sharedMemory,
      ...(this.transactionFlow
        ? { transactionFlow: summarizeTransactionFlow(this.transactionFlow) }
        : {}),
      serverAuthorizedExternal: this.serverAuthorizedExternal,
    };
  }
}
