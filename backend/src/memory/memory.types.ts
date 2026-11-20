export const FACT_CATEGORIES = [
  'contact',
  'preference',
  'trading_rule',
  'profile',
  'bookmark',
  'goal',
  'general',
] as const;

export type FactCategory = (typeof FACT_CATEGORIES)[number];

export const SEMANTIC_MEMORY_TYPES = [
  'episodic',
  'preference',
  'relationship',
  'strategy',
  'context',
] as const;

export type SemanticMemoryType = (typeof SEMANTIC_MEMORY_TYPES)[number];

/**
 * Immutable tenancy glue binding each Agent (`IIdentityV2` shared vault)
 * strictly to its owning User (`passkeyAddress` / `gmail`).
 */
export interface AgentMemoryScope {
  /** Canonical lowercase `0x...` IIdentityV2 ID (or `unassigned:<userKey>` prior to onboarding) */
  agentIdentityId: string;
  /** Canonical lowercase owner user key (`0x...` Passkey owner, or `gmail:<email>` pre-Passkey) */
  userKey: string;
  /** Verified Passkey owner address (`0x...`) when available */
  userAddress: string | null;
  /** Verified Google email (lowercase) when available */
  userGmail: string | null;
  /** Human-readable agent name or `.iwallet.sui` handle */
  agentLabel: string | null;
}

export interface AgentUserFact {
  id: number;
  agentIdentityId: string;
  userKey: string;
  category: FactCategory;
  factKey: string;
  factValue: string;
  confidence: number;
  importance: number;
  pinned: boolean;
  source: string;
  metadata: Record<string, any>;
  createdAt: string;
  updatedAt: string;
}

export interface AgentSemanticMemory {
  id: number;
  agentIdentityId: string;
  userKey: string;
  memoryType: SemanticMemoryType;
  content: string;
  summary: string | null;
  tags: string[];
  importance: number;
  accessCount: number;
  similarity?: number;
  hybridScore?: number;
  createdAt: string;
}

export interface UpsertAgentFactInput {
  category?: string;
  factKey: string;
  factValue: string;
  confidence?: number;
  importance?: number;
  pinned?: boolean;
  source?:
    | 'explicit_tool'
    | 'auto_extracted'
    | 'ui_manual'
    | 'history_distilled'
    | 'history_watermark';
  metadata?: Record<string, any>;
}

export interface InsertSemanticMemoryInput {
  memoryType?: string;
  content: string;
  summary?: string | null;
  tags?: string[];
  importance?: number;
  metadata?: Record<string, any>;
}

export interface RecalledMemoryContext {
  scope: AgentMemoryScope;
  schemaReady: boolean;
  facts: AgentUserFact[];
  semanticMemories: AgentSemanticMemory[];
  promptBlock: string;
}
