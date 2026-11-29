import type { ExecutionReceipt, ToolExecutionStep } from '../agent/receipts.js';

export type ChatDagNodeKind =
  | 'user_prompt'
  | 'agent_reply'
  | 'zk_intent'
  | 'tx_receipt'
  | 'chart'
  | 'vault_event'
  | 'system';

export type ChatDagEdgeKind =
  | 'follows'
  | 'replies_to'
  | 'executes'
  | 'confirms'
  | 'correlates_tx'
  | 'merges';

export type ChatDagRole = 'user' | 'agent' | 'system';

export type ChatSearchFilter =
  | 'all'
  | 'transactions'
  | 'transfers'
  | 'swaps'
  | 'launches'
  | 'charts';

export interface ChatDagNodePayload {
  receipts?: ExecutionReceipt[];
  steps?: ToolExecutionStep[];
  charts?: Array<Record<string, any>>;
  workerTrace?: Record<string, any>;
  pendingZkIntentId?: string;
  vaultEvent?: {
    kind: string;
    moveEventName: string;
    txDigest: string;
    symbol?: string | null;
    amountFormatted?: string | null;
    counterparty?: string | null;
    identityId: string;
  };
  [key: string]: any;
}

export interface ChatDagNode {
  nodeId: string;
  roomKey: string;
  userAddress: string | null;
  userGmail: string | null;
  vaultId: string | null;
  nodeKind: ChatDagNodeKind;
  role: ChatDagRole;
  parentIds: string[];
  lamportClock: number;
  createdAtMs: number;
  displayTimestamp: string | null;
  contentText: string;
  payload: ChatDagNodePayload;
  contentHash: string;
  source: string;
  sessionId: string | null;
}

export interface ChatDagEdge {
  roomKey: string;
  parentId: string;
  childId: string;
  edgeKind: ChatDagEdgeKind;
}

export interface IngestDagNodeInput {
  nodeId: string;
  roomKey: string;
  userAddress?: string | null;
  userGmail?: string | null;
  vaultId?: string | null;
  nodeKind: ChatDagNodeKind;
  role: ChatDagRole;
  parentIds?: string[];
  edgeKind?: ChatDagEdgeKind;
  createdAtMs: number;
  displayTimestamp?: string | null;
  contentText: string;
  payload?: ChatDagNodePayload;
  contentHash: string;
  source: string;
  sessionId?: string | null;
  eventId?: string;
  eventType?: string;
}

export interface IngestDagNodeResult {
  nodeId: string;
  lamportClock: number;
  inserted: boolean;
  queued: boolean;
}

export type ChatIngestionEvent =
  | {
      type: 'AGENT_TURN_CREATED';
      roomKey: string;
      userAddress?: string | null;
      userGmail?: string | null;
      vaultId?: string | null;
      sessionId?: string | null;
      source: 'chat' | 'voice';
      userNodeId?: string;
      agentNodeId?: string;
      userText: string;
      agentText: string;
      displayTimestamp?: string;
      createdAtMs?: number;
      steps?: ToolExecutionStep[];
      receipts?: ExecutionReceipt[];
      charts?: Array<Record<string, any>>;
      pendingZkIntentId?: string;
    }
  | {
      type: 'ZK_RECEIPT_CONFIRMED';
      roomKey: string;
      userAddress?: string | null;
      userGmail?: string | null;
      vaultId?: string | null;
      sessionId?: string | null;
      intentId?: string;
      action: string;
      summaryText: string;
      receipt: ExecutionReceipt;
      createdAtMs?: number;
      displayTimestamp?: string;
    }
  | {
      type: 'VAULT_CHAIN_EVENT_OBSERVED';
      roomKey: string;
      userAddress?: string | null;
      userGmail?: string | null;
      vaultId: string;
      txDigest: string;
      kind: string;
      moveEventName: string;
      symbol?: string | null;
      amountFormatted?: string | null;
      counterparty?: string | null;
      createdAtMs?: number;
    }
  | {
      type: 'CLIENT_MESSAGES_SYNCED';
      roomKey: string;
      userAddress?: string | null;
      userGmail?: string | null;
      vaultId?: string | null;
      source: 'client_sync' | 'backfill';
      messages: Array<Record<string, any>>;
    };

export interface ChatIngestQueueJob {
  id: number;
  eventId: string;
  roomKey: string;
  nodeId: string;
  eventType: string;
  payload: Record<string, any>;
  attempts: number;
  maxAttempts: number;
}

export interface ChatIngestQueueStats {
  pending: number;
  processing: number;
  done: number;
  deadLetter: number;
}

/**
 * Pluggable queue abstraction (default implementation: Postgres `FOR UPDATE SKIP LOCKED`
 * transactional outbox; swappable to Redis Streams / BullMQ / SQS without changing callers).
 */
export interface ChatIngestQueuePort {
  claimBatch(
    workerId: string,
    batchSize?: number,
    leaseSeconds?: number
  ): Promise<ChatIngestQueueJob[]>;
  ack(jobIds: number[]): Promise<void>;
  nack(jobId: number, errorMessage: string, attempts: number, maxAttempts: number): Promise<'retry' | 'dead_letter'>;
  getStats(roomKey?: string): Promise<ChatIngestQueueStats>;
}

export interface ChatSearchReceiptSummary {
  type: string;
  badge: string;
  tone: 'send' | 'receive' | 'swap' | 'launch' | 'policy' | 'neutral';
  title: string;
  subtitle?: string;
  digest?: string;
  suiscanUrl?: string;
}

export interface ChatSearchDocument {
  nodeId: string;
  roomKey: string;
  role: ChatDagRole;
  nodeKind: ChatDagNodeKind;
  lamportClock: number;
  createdAtMs: number;
  displayTimestamp: string | null;
  contentText: string;
  causalContextText: string;
  hasTransaction: boolean;
  hasChart: boolean;
  txTypes: string[];
  txDigests: string[];
  objectIds: string[];
  assets: string[];
  counterparties: string[];
  receiptSummary: ChatSearchReceiptSummary | null;
  parentIds: string[];
  weightA: string;
  weightB: string;
  weightC: string;
  trigramText: string;
}

export interface ChatSearchCategoryCounts {
  all: number;
  transactions: number;
  transfers: number;
  swaps: number;
  launches: number;
  charts: number;
}

export interface ChatSearchHit {
  nodeId: string;
  role: ChatDagRole;
  nodeKind: ChatDagNodeKind;
  lamportClock: number;
  createdAtMs: number;
  displayTimestamp: string | null;
  contentText: string;
  causalContextText: string;
  snippet: string;
  matchedDetailLabel?: string;
  hasTransaction: boolean;
  hasChart: boolean;
  txTypes: string[];
  txDigests: string[];
  assets: string[];
  counterparties: string[];
  receiptSummary: ChatSearchReceiptSummary | null;
  parentIds: string[];
  rankScore: number;
  matchKind: 'filter' | 'tx_digest' | 'fts' | 'trigram' | 'semantic';
}

export interface ChatDagNodeNeighbors {
  node: ChatDagNode;
  parents: ChatDagNode[];
  children: ChatDagNode[];
}

export interface ChatDagStorePort {
  checkSchemaReady(): Promise<{ schemaReady: boolean; missingReason?: string }>;
  ingestNodeAtomic(input: IngestDagNodeInput): Promise<IngestDagNodeResult>;
  getNodeWithNeighbors(roomKey: string, nodeId: string): Promise<ChatDagNodeNeighbors | null>;
  getNodesWithNeighborsBatch(
    roomKey: string,
    nodeIds: string[]
  ): Promise<Map<string, ChatDagNodeNeighbors>>;
  findNodesByTxDigest(roomKey: string, txDigest: string): Promise<ChatDagNode[]>;
  findNodeByPendingZkIntentId(roomKey: string, intentId: string): Promise<ChatDagNode | null>;
  addEdge(edge: ChatDagEdge): Promise<void>;
  upsertSearchIndexDocument(doc: ChatSearchDocument, embedding?: number[] | null): Promise<void>;
  updateSearchIndexEmbedding(nodeId: string, embedding: number[]): Promise<void>;
  searchIndex(params: {
    roomKey: string;
    query: string;
    filter: ChatSearchFilter;
    queryEmbedding?: number[] | null;
    limit?: number;
    beforeClock?: number | null;
  }): Promise<ChatSearchHit[]>;
  getCategoryCounts(roomKey: string): Promise<ChatSearchCategoryCounts>;
  getDagWindow(params: {
    roomKey: string;
    aroundNodeId?: string | null;
    beforeClock?: number | null;
    before?: number;
    after?: number;
    limit?: number;
  }): Promise<{
    nodes: ChatDagNode[];
    focusNodeId: string | null;
    hasOlder: boolean;
    hasNewer: boolean;
    oldestClock: number | null;
    newestClock: number | null;
  }>;
  getRoomCounts(roomKey: string): Promise<{ nodeCount: number; indexedCount: number }>;
}
