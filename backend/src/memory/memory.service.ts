import { Injectable } from '@nestjs/common';
import OpenAI from 'openai';
import type { AuthUser } from '../auth/user-context.js';
import type { ToolExecutionStep } from '../agent/receipts.js';
import { embedMemoryText } from './embedding.service.js';
import {
  containsSensitiveSecretMaterial,
  normalizeFactCategory,
  normalizeSemanticMemoryType,
  resolveAgentMemoryScope,
} from './memory.scope.js';
import {
  checkMemorySchemaReady,
  deleteAgentFactFromDb,
  deleteSemanticMemoryFromDb,
  insertSemanticMemoryInDb,
  isMissingMemorySchemaError,
  listAgentFactsFromDb,
  listSemanticMemoriesFromDb,
  purgeAgentMemoriesInDb,
  searchAgentFactsKeywordFromDb,
  searchSemanticMemoriesInDb,
  upsertAgentFactInDb,
} from './memory.store.js';
import type {
  AgentMemoryScope,
  AgentSemanticMemory,
  AgentUserFact,
  FactCategory,
  InsertSemanticMemoryInput,
  RecalledMemoryContext,
  SemanticMemoryType,
  UpsertAgentFactInput,
} from './memory.types.js';

const EXTRACTION_MODEL_ID = 'gpt-4o-mini';
const RECALL_SQL_TIMEOUT_MS = 2200;
const RECALL_VECTOR_TIMEOUT_MS = 4500;
const MAX_PROMPT_MEMORY_CHARS = 1350;

const TRIVIAL_TURN_RE =
  /^(?:yes|yeah|yep|no|nope|ok|okay|thanks|thank you|hi|hello|hey|balance|my balance|check balance|stage(?: my)?(?: incoming)? coins)[.!?\s]*$/i;

const EPISODIC_ACTION_TOOLS = new Set([
  'send_asset',
  'launch_and_tunnel',
  'buy_from_curve',
  'sell_to_curve',
  'mint_nft',
]);

async function withSoftTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

let extractorOpenAI: OpenAI | null = null;
function getExtractorClient(): OpenAI | null {
  if (extractorOpenAI) return extractorOpenAI;
  const apiKey = (process.env.OPENAI_API_KEY || process.env.OPENROUTER_API_KEY || '').trim();
  if (!apiKey) return null;
  const isOpenRouter = apiKey.startsWith('sk-or-');
  const explicitBaseUrl = (process.env.OPENAI_BASE_URL || '').trim();
  const baseURL = explicitBaseUrl || (isOpenRouter ? 'https://openrouter.ai/api/v1' : undefined);
  extractorOpenAI = new OpenAI({
    apiKey,
    ...(baseURL ? { baseURL } : {}),
  });
  return extractorOpenAI;
}

/**
 * Formats retrieved SQL facts + pgvector semantic memories into a compact, deterministic
 * system-prompt section strictly capped at `MAX_PROMPT_MEMORY_CHARS`.
 */
export function formatMemoryPromptBlock(params: {
  scope: AgentMemoryScope;
  facts: AgentUserFact[];
  semanticMemories: AgentSemanticMemory[];
}): string {
  const { scope, facts, semanticMemories } = params;
  if (facts.length === 0 && semanticMemories.length === 0) {
    return '';
  }

  const lines: string[] = [
    `\nAGENT PERSONAL MEMORY (STRICTLY BOUND TO AGENT ${scope.agentIdentityId} => USER ${scope.userKey}):`,
  ];

  if (facts.length > 0) {
    lines.push('1) KNOWN EXACT USER FACTS (SQL):');
    for (const f of facts.slice(0, 14)) {
      lines.push(`   - [${f.category}] ${f.factKey} = ${f.factValue}`);
    }
  }

  if (semanticMemories.length > 0) {
    lines.push('2) RELEVANT CONTEXTUAL UNDERSTANDING (VECTOR):');
    for (const m of semanticMemories.slice(0, 6)) {
      const pct =
        m.similarity !== undefined ? ` (${Math.round(m.similarity * 100)}% match)` : '';
      lines.push(`   - [${m.memoryType}${pct}] ${m.content}`);
    }
  }

  const joined = lines.join('\n');
  return joined.length <= MAX_PROMPT_MEMORY_CHARS
    ? joined
    : `${joined.slice(0, MAX_PROMPT_MEMORY_CHARS - 3)}...`;
}

/**
 * Standalone hybrid pre-turn recall (SQL facts + pgvector HNSW semantic search)
 * bounded by a soft latency budget so `/api/chat` and Voice stay snappy.
 */
export async function recallAgentMemoryForTurn(
  user: AuthUser,
  userInput: string
): Promise<RecalledMemoryContext> {
  const t0 = performance.now();
  const scope = await resolveAgentMemoryScope(user);
  const cleanQuery = String(userInput || '').trim();

  // Decouple fast SQL fact recall from OpenAI + pgvector roundtrip so SQL facts NEVER get dropped
  const sqlPromise = withSoftTimeout(
    Promise.all([
      listAgentFactsFromDb(scope, { limit: 15 }).catch(() => [] as AgentUserFact[]),
      cleanQuery
        ? searchAgentFactsKeywordFromDb(scope, cleanQuery, 8).catch(() => [] as AgentUserFact[])
        : Promise.resolve([] as AgentUserFact[]),
    ]),
    RECALL_SQL_TIMEOUT_MS,
    [[], []] as [AgentUserFact[], AgentUserFact[]]
  );

  const vectorPromise =
    cleanQuery.length >= 4
      ? withSoftTimeout(
          embedMemoryText(cleanQuery)
            .then((vec) => searchSemanticMemoriesInDb(scope, vec, { topK: 5, threshold: 0.25 }))
            .catch(() => [] as AgentSemanticMemory[]),
          RECALL_VECTOR_TIMEOUT_MS,
          [] as AgentSemanticMemory[]
        )
      : Promise.resolve([] as AgentSemanticMemory[]);

  const [[pinnedFacts, keywordFacts], semanticMemories] = await Promise.all([
    sqlPromise,
    vectorPromise,
  ]);

  const mergedFactsMap = new Map<string, AgentUserFact>();
  for (const f of [...keywordFacts, ...pinnedFacts]) {
    if (!mergedFactsMap.has(f.factKey)) {
      mergedFactsMap.set(f.factKey, f);
    }
  }
  const facts = [...mergedFactsMap.values()].slice(0, 16);
  const promptBlock = formatMemoryPromptBlock({
    scope,
    facts,
    semanticMemories,
  });

  const elapsedMs = Math.round(performance.now() - t0);
  console.log(
    `🧠 [Memory Recall] scope=${scope.agentLabel || scope.agentIdentityId.slice(0, 10)}(${scope.agentIdentityId.slice(0, 10)} => ${scope.userKey.slice(0, 12)}) | sql_facts=${facts.length} | vector_hits=${semanticMemories.length} (${elapsedMs}ms)`
  );

  return {
    scope,
    schemaReady: true,
    facts,
    semanticMemories,
    promptBlock,
  };
}

/**
 * Fast, deterministic startup/reconnect memory recall that loads ALL pinned/top SQL facts
 * plus recent pgvector semantic memories directly from Supabase without needing a dummy
 * embedding query—ensuring Live Voice connects, voice-switches, and Standby wakes retain 100% memory.
 */
export async function recallStartupMemoryContext(user: AuthUser): Promise<RecalledMemoryContext> {
  const scope = await resolveAgentMemoryScope(user);
  const [facts, semanticMemories] = await withSoftTimeout(
    Promise.all([
      listAgentFactsFromDb(scope, { limit: 20 }).catch(() => [] as AgentUserFact[]),
      listSemanticMemoriesFromDb(scope, 8).catch(() => [] as AgentSemanticMemory[]),
    ]),
    RECALL_SQL_TIMEOUT_MS,
    [[], []] as [AgentUserFact[], AgentSemanticMemory[]]
  );

  const promptBlock = formatMemoryPromptBlock({
    scope,
    facts,
    semanticMemories,
  });

  return {
    scope,
    schemaReady: true,
    facts,
    semanticMemories,
    promptBlock,
  };
}

/**
 * Standalone explicit hybrid search callable from both MCP tools (worker subprocess)
 * and REST controllers (`POST /api/memory/search`).
 */
export async function searchHybridAgentMemory(
  user: AuthUser,
  params: {
    query: string;
    category?: FactCategory;
    memoryType?: SemanticMemoryType;
    limit?: number;
  }
): Promise<{
  scope: AgentMemoryScope;
  facts: AgentUserFact[];
  semanticMemories: AgentSemanticMemory[];
}> {
  const scope = await resolveAgentMemoryScope(user);
  const q = String(params.query || '').trim();
  const limit = Math.min(20, Math.max(1, params.limit ?? 8));

  const [facts, semanticMemories] = await Promise.all([
    q
      ? searchAgentFactsKeywordFromDb(scope, q, limit)
      : listAgentFactsFromDb(scope, { category: params.category, limit }),
    q
      ? embedMemoryText(q).then((vec) =>
          searchSemanticMemoriesInDb(scope, vec, {
            topK: limit,
            threshold: 0.2,
            memoryType: params.memoryType,
          })
        )
      : listSemanticMemoriesFromDb(scope, limit),
  ]);

  const filteredFacts = params.category
    ? facts.filter((f) => f.category === normalizeFactCategory(params.category))
    : facts;

  return {
    scope,
    facts: filteredFacts,
    semanticMemories,
  };
}

/**
 * Standalone helper to remember a structured SQL fact + optional companion semantic embedding.
 */
export async function rememberFactAndUnderstanding(
  user: AuthUser,
  params: UpsertAgentFactInput & { semanticContext?: string | null; memoryType?: string }
): Promise<{
  scope: AgentMemoryScope;
  fact: AgentUserFact;
  semanticMemory: AgentSemanticMemory | null;
}> {
  const scope = await resolveAgentMemoryScope(user);
  const fact = await upsertAgentFactInDb(scope, params);

  let semanticMemory: AgentSemanticMemory | null = null;
  const ctxText = params.semanticContext ? String(params.semanticContext).trim() : '';
  if (ctxText && !containsSensitiveSecretMaterial(ctxText)) {
    const vec = await embedMemoryText(ctxText);
    semanticMemory = await insertSemanticMemoryInDb(
      scope,
      {
        memoryType: params.memoryType || (fact.category === 'contact' ? 'relationship' : 'preference'),
        content: ctxText,
        summary: `${fact.factKey}: ${fact.factValue}`.slice(0, 140),
        tags: [fact.category, fact.factKey],
        importance: fact.importance,
      },
      vec
    );
  }

  return { scope, fact, semanticMemory };
}

/**
 * Standalone helper to store a pure semantic vector memory (`agent_semantic_memories`).
 */
export async function storeSemanticUnderstanding(
  user: AuthUser,
  input: InsertSemanticMemoryInput
): Promise<{ scope: AgentMemoryScope; semanticMemory: AgentSemanticMemory }> {
  const scope = await resolveAgentMemoryScope(user);
  const vec = await embedMemoryText(input.content);
  const semanticMemory = await insertSemanticMemoryInDb(scope, input, vec);
  return { scope, semanticMemory };
}

/**
 * Async fire-and-forget post-turn memory extractor:
 * Analyzes `{ userInput, assistantReply, steps }` after the response is already returned,
 * updating durable SQL facts (`agent_user_facts`) and semantic embeddings (`agent_semantic_memories`)
 * strictly inside `(agentIdentityId, userKey)`.
 */
export async function ingestCompletedTurnMemory(params: {
  user: AuthUser;
  userInput: string;
  assistantReply: string;
  steps: ToolExecutionStep[];
}): Promise<void> {
  const cleanUser = String(params.userInput || '').trim();
  const hasEpisodicAction = params.steps.some((s) => EPISODIC_ACTION_TOOLS.has(s.tool));

  if (!hasEpisodicAction && (!cleanUser || cleanUser.length < 4 || TRIVIAL_TURN_RE.test(cleanUser))) {
    return;
  }
  if (containsSensitiveSecretMaterial(cleanUser)) {
    return;
  }

  // Skip if an explicit memory write/forget tool already ran in this exact turn to avoid double-writing
  const explicitMemoryToolRan = params.steps.some(
    (s) => s.tool === 'remember_user_fact' || s.tool === 'forget_user_memory'
  );
  if (explicitMemoryToolRan) {
    return;
  }

  const llm = getExtractorClient();
  if (!llm) return;

  try {
    const scope = await resolveAgentMemoryScope(params.user);
    const schemaCheck = await checkMemorySchemaReady();
    if (!schemaCheck.schemaReady) return;

    const existingFacts = await listAgentFactsFromDb(scope, { limit: 20 }).catch(() => []);
    const existingFactsSummary =
      existingFacts.length > 0
        ? existingFacts.map((f) => `${f.factKey}=${f.factValue}`).join('; ')
        : 'none';

    const toolSummary = params.steps
      .map((s) => `${s.tool}(${JSON.stringify(s.args || {}).slice(0, 180)})`)
      .join(', ');

    const isOpenRouter = (process.env.OPENROUTER_API_KEY || '').trim().startsWith('sk-or-');
    const model = isOpenRouter ? `openai/${EXTRACTION_MODEL_ID}` : EXTRACTION_MODEL_ID;

    const completion = await llm.chat.completions.create({
      model,
      temperature: 0.1,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content:
            'You extract durable personal memories for a user and their Sui iWallet AI agent. ' +
            'Return strict JSON with keys: ' +
            '"factsToUpsert": Array<{ category: "contact"|"preference"|"trading_rule"|"profile"|"bookmark"|"goal"|"general", factKey: string, factValue: string, importance: 1|2|3|4|5 }>, ' +
            '"semanticMemories": Array<{ memoryType: "episodic"|"preference"|"relationship"|"strategy"|"context", content: string, summary: string, tags: string[], importance: 1|2|3|4|5 }>. ' +
            'Rules: ' +
            '1) Extract SQL facts whenever the user states durable facts (contact aliases like "@david is my brother", default currency/token preferences, trading/risk rules, recurring schedules, personal profile details, or saved token/pool preferences). Updating an existing factKey updates it in place—never delete existing facts. ' +
            '2) Extract 1-2 concise third-person semanticMemories whenever the user expresses preferences, goals, trading thesis, OR completes an on-chain action (e.g. transferring funds to a named recipient, launching/trading a token, or minting an NFT). ' +
            '3) Only return empty arrays when a message is a pure generic question (e.g. "what can you do?") or simple balance/history check with zero new personal context. ' +
            '4) NEVER extract private keys, passphrases, JWTs, or transient balances.',
        },
        {
          role: 'user',
          content: JSON.stringify({
            existingFacts: existingFactsSummary,
            userMessage: cleanUser.slice(0, 1200),
            executedTools: toolSummary.slice(0, 600),
            assistantReply: String(params.assistantReply || '').slice(0, 800),
          }),
        },
      ],
    });

    const rawJson = completion.choices[0]?.message?.content || '{}';
    const parsed = JSON.parse(rawJson) as {
      factsToUpsert?: Array<{
        category?: string;
        factKey?: string;
        factValue?: string;
        importance?: number;
      }>;
      semanticMemories?: Array<{
        memoryType?: string;
        content?: string;
        summary?: string;
        tags?: string[];
        importance?: number;
      }>;
    };

    let savedFacts = 0;
    let savedSemantic = 0;

    for (const f of (parsed.factsToUpsert || []).slice(0, 5)) {
      if (!f?.factKey || !f?.factValue) continue;
      if (
        containsSensitiveSecretMaterial(f.factKey) ||
        containsSensitiveSecretMaterial(f.factValue)
      ) {
        continue;
      }
      await upsertAgentFactInDb(scope, {
        category: normalizeFactCategory(f.category),
        factKey: f.factKey,
        factValue: f.factValue,
        importance: f.importance ?? 3,
        confidence: 0.9,
        source: 'auto_extracted',
      }).then(() => {
        savedFacts += 1;
      }).catch(() => {});
    }

    for (const m of (parsed.semanticMemories || []).slice(0, 2)) {
      const content = String(m?.content || '').trim();
      if (content.length < 12 || containsSensitiveSecretMaterial(content)) continue;
      const vec = await embedMemoryText(content);
      await insertSemanticMemoryInDb(
        scope,
        {
          memoryType: normalizeSemanticMemoryType(m.memoryType),
          content,
          summary: m.summary || content.slice(0, 120),
          tags: Array.isArray(m.tags) ? m.tags : [],
          importance: m.importance ?? 3,
          metadata: { source: 'auto_extracted' },
        },
        vec
      ).then(() => {
        savedSemantic += 1;
      }).catch(() => {});
    }

    console.log(
      `📝 [Memory Extract] scope=${scope.agentLabel || scope.agentIdentityId.slice(0, 10)} | auto_saved_facts=${savedFacts} | auto_saved_vectors=${savedSemantic}`
    );
  } catch (err) {
    if (!isMissingMemorySchemaError(err)) {
      console.warn(
        '[MemoryService] Async post-turn extraction skipped:',
        err instanceof Error ? err.message : String(err)
      );
    }
  }
}

@Injectable()
export class MemoryService {
  async getSnapshot(user: AuthUser) {
    const scope = await resolveAgentMemoryScope(user);
    const readiness = await checkMemorySchemaReady();
    if (!readiness.schemaReady) {
      return {
        scope,
        schemaReady: false,
        pgvectorRpcReady: false,
        missingReason: readiness.missingReason || null,
        facts: [] as AgentUserFact[],
        semanticMemories: [] as AgentSemanticMemory[],
      };
    }

    const [facts, semanticMemories] = await Promise.all([
      listAgentFactsFromDb(scope, { limit: 60 }),
      listSemanticMemoriesFromDb(scope, 40),
    ]);

    return {
      scope,
      schemaReady: true,
      pgvectorRpcReady: Boolean(readiness.pgvectorRpcReady),
      missingReason: null,
      facts,
      semanticMemories,
    };
  }

  async addManualFact(
    user: AuthUser,
    input: UpsertAgentFactInput & { semanticContext?: string | null }
  ) {
    return rememberFactAndUnderstanding(user, {
      ...input,
      source: 'ui_manual',
    });
  }

  async search(
    user: AuthUser,
    params: { query: string; category?: FactCategory; memoryType?: SemanticMemoryType; limit?: number }
  ) {
    return searchHybridAgentMemory(user, params);
  }

  async deleteFact(user: AuthUser, idOrKey: { id?: number; factKey?: string }) {
    const scope = await resolveAgentMemoryScope(user);
    const deleted = await deleteAgentFactFromDb(scope, idOrKey);
    return { scope, deleted };
  }

  async deleteSemanticMemory(user: AuthUser, id: number) {
    const scope = await resolveAgentMemoryScope(user);
    const deleted = await deleteSemanticMemoryFromDb(scope, id);
    return { scope, deleted };
  }

  async clearAllForActiveAgent(user: AuthUser) {
    const scope = await resolveAgentMemoryScope(user);
    const purged = await purgeAgentMemoriesInDb({
      agentIdentityId: scope.agentIdentityId,
      userKey: scope.userKey,
    });
    return { scope, ...purged };
  }

  async recallForTurn(user: AuthUser, userInput: string) {
    return recallAgentMemoryForTurn(user, userInput);
  }

  async recallStartup(user: AuthUser) {
    return recallStartupMemoryContext(user);
  }

  ingestCompletedTurn(params: {
    user: AuthUser;
    userInput: string;
    assistantReply: string;
    steps: ToolExecutionStep[];
  }): void {
    void ingestCompletedTurnMemory(params);
  }
}
