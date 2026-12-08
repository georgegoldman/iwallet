import { Injectable } from '@nestjs/common';
import OpenAI from 'openai';
import { currentExecutionContext, type AuthUser } from '../auth/user-context.js';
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
const RECALL_SQL_TIMEOUT_MS = 1200;
const RECALL_VECTOR_TIMEOUT_MS = 950;
const MAX_PROMPT_MEMORY_CHARS = 1350;
export const MAX_INGEST_FILE_CHARS = 64 * 1024;
export const LEARNED_USER_BRIEF_FACT_KEY = 'profile:learned_user_brief';
export const HISTORY_WATERMARK_FACT_KEY = 'general:meta_history_digest';

export function isInternalMetaFactKey(factKey: string): boolean {
  const k = String(factKey || '').trim().toLowerCase();
  return (
    k === HISTORY_WATERMARK_FACT_KEY ||
    k.startsWith('meta:') ||
    k.includes(':meta_')
  );
}

const TRANSIENT_BALANCE_KEY_RE =
  /(?:^|[:_-])(?:current_)?(?:wallet_|vault_|account_|sui_|usdc_|dbusdc_|token_)?(?:balance|balances|holdings|portfolio_value|sui_amount|usdc_amount)(?:$|[:_-])/i;
const TRANSIENT_BALANCE_VALUE_RE =
  /\b(?:currently\s+(?:has|have|holds?)|wallet\s+(?:has|holds?|balance)|vault\s+(?:has|holds?|balance)|balance\s+(?:is|was|of|:)|holds?\s+(?:about\s+)?)\s*[\d,.]+\s*(?:sui|usdc|dbusdc|deep|wal|dbtc)\b/i;

/**
 * Returns true when a memory fact attempts to store transient on-chain wallet balances.
 * Balances must ALWAYS come live from the Sui blockchain, never from long-term memory.
 */
export function isTransientBalanceFact(factKey: string, factValue: string): boolean {
  const k = String(factKey || '').trim().toLowerCase();
  const v = String(factValue || '').trim();
  if (k.startsWith('trading_rule:') || k.startsWith('goal:') || k.startsWith('preference:')) {
    return TRANSIENT_BALANCE_KEY_RE.test(k);
  }
  return TRANSIENT_BALANCE_KEY_RE.test(k) || TRANSIENT_BALANCE_VALUE_RE.test(v);
}
const BLOCKED_SECRET_FILE_RE =
  /(?:^|[\/\\])(?:\.env(?:\..+)?|.*\.iwallet-key\.json|.*\.(?:pem|key|p12|pfx|keystore|seed|mnemonic))$/i;
const ALLOWED_INGEST_EXT_RE = /\.(?:txt|md|markdown|csv|json|tsv)$/i;
const RELATIONSHIP_TAG_RE =
  /\b(brother|sister|sibling|wife|husband|spouse|partner|friend|mom|mother|dad|father|family|boss|manager|colleague|teammate|client|vendor|treasury|savings)\b/gi;
const KNOWN_TICKER_SET = new Set(['sui', 'usdc', 'dbusdc', 'deep', 'cetus', 'wal']);

/**
 * Extracts normalized entity & relationship tags (`@handle`, `ticker:<sym>`, `rel:<role>`)
 * so related SQL facts and pgvector semantic memories cross-link deterministically.
 */
export function extractRelatedEntityTags(text: string): string[] {
  const src = String(text || '');
  if (!src.trim()) return [];
  const tags = new Set<string>();

  for (const m of src.matchAll(/@([a-z0-9][a-z0-9_-]{1,31})\b/gi)) {
    tags.add(`@${m[1]!.toLowerCase()}`);
  }
  for (const m of src.matchAll(/\b([a-z0-9][a-z0-9_-]{1,31})\.(?:iwallet\.)?sui\b/gi)) {
    tags.add(`@${m[1]!.toLowerCase()}`);
  }
  for (const m of src.matchAll(/\$([a-z][a-z0-9]{1,11})\b/gi)) {
    tags.add(`ticker:${m[1]!.toLowerCase()}`);
  }
  for (const m of src.matchAll(/\b([A-Za-z]{3,8})\b/g)) {
    const lower = m[1]!.toLowerCase();
    if (KNOWN_TICKER_SET.has(lower)) {
      tags.add(`ticker:${lower}`);
    }
  }
  for (const m of src.matchAll(RELATIONSHIP_TAG_RE)) {
    tags.add(`rel:${m[1]!.toLowerCase()}`);
  }

  return [...tags].slice(0, 10);
}

/**
 * Synthesizes a natural-language semantic descriptor for any structured SQL fact so
 * every SQL fact also gets indexed into `pgvector` (`agent_semantic_memories`) for
 * meaning-based retrieval (e.g. "sibling" -> `contact:brother = @david`).
 */
export function synthesizeFactSemanticDescriptor(params: {
  category: string;
  factKey: string;
  factValue: string;
  semanticContext?: string | null;
}): {
  content: string;
  summary: string;
  tags: string[];
  memoryType: SemanticMemoryType;
} {
  const category = normalizeFactCategory(params.category);
  const rawKey = String(params.factKey || '').trim();
  const shortKey = rawKey.includes(':') ? rawKey.split(':').slice(1).join(':') : rawKey;
  const humanKey = shortKey.replace(/[_-]+/g, ' ').trim() || rawKey;
  const value = String(params.factValue || '').trim();
  const extra = params.semanticContext ? String(params.semanticContext).trim() : '';

  const categoryLead =
    category === 'contact'
      ? `User contact relationship (${humanKey})`
      : category === 'trading_rule'
        ? `User trading & spending rule (${humanKey})`
        : category === 'preference'
          ? `User wallet preference (${humanKey})`
          : category === 'goal'
            ? `User financial goal (${humanKey})`
            : category === 'bookmark'
              ? `User saved bookmark (${humanKey})`
              : `User profile fact (${humanKey})`;

  const baseSentence = `${categoryLead}: ${value}.`;
  const content = extra && extra.toLowerCase() !== value.toLowerCase()
    ? `${baseSentence} ${extra}`.slice(0, 1800)
    : baseSentence.slice(0, 1800);

  const entityTags = extractRelatedEntityTags(`${humanKey} ${value} ${extra}`);
  const tags = Array.from(
    new Set([category, rawKey.toLowerCase(), ...entityTags].filter(Boolean))
  ).slice(0, 10);

  const memoryType: SemanticMemoryType =
    category === 'contact'
      ? 'relationship'
      : category === 'trading_rule' || category === 'goal'
        ? 'strategy'
        : category === 'preference'
          ? 'preference'
          : 'context';

  return {
    content,
    summary: `${rawKey}: ${value}`.slice(0, 140),
    tags,
    memoryType,
  };
}

/**
 * Splits a safe text/markdown/CSV/JSON document into overlapping semantic chunks
 * ready for `text-embedding-3-small` -> `pgvector` storage.
 */
export function chunkDocumentForEmbedding(params: {
  fileName: string;
  content: string;
  maxChunkChars?: number;
  overlapChars?: number;
  maxChunks?: number;
}): Array<{
  chunkIndex: number;
  totalChunks: number;
  content: string;
  summary: string;
  tags: string[];
}> {
  const cleanName = String(params.fileName || 'note.txt')
    .trim()
    .replace(/[^a-zA-Z0-9._ -]/g, '_')
    .slice(0, 80);
  if (!cleanName || BLOCKED_SECRET_FILE_RE.test(cleanName)) {
    throw new Error(
      'MEMORY_SECRET_BLOCKED: Key backup files, .env files, and private credentials cannot be ingested into memory.'
    );
  }
  if (!ALLOWED_INGEST_EXT_RE.test(cleanName)) {
    throw new Error(
      'Unsupported file format. Attach a .txt, .md, .csv, or .json document (up to 64 KB).'
    );
  }

  const raw = String(params.content || '').replace(/\r\n/g, '\n').trim();
  if (!raw) {
    throw new Error('Attached file is empty.');
  }
  if (raw.length > MAX_INGEST_FILE_CHARS) {
    throw new Error('Attached file exceeds the 64 KB limit. Please attach a concise note or CSV.');
  }
  if (containsSensitiveSecretMaterial(raw)) {
    throw new Error(
      'MEMORY_SECRET_BLOCKED: File contains private keys, passphrases, or secret credentials and was rejected.'
    );
  }

  const maxChunk = Math.max(240, params.maxChunkChars ?? 800);
  const overlap = Math.min(180, Math.max(0, params.overlapChars ?? 90));
  const maxChunks = Math.min(12, Math.max(1, params.maxChunks ?? 8));

  const paragraphs = raw
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const rawChunks: string[] = [];
  let buffer = '';

  const pushSlice = (textBlock: string) => {
    let cursor = 0;
    while (cursor < textBlock.length && rawChunks.length < maxChunks) {
      const end = Math.min(textBlock.length, cursor + maxChunk);
      let sliceEnd = end;
      if (end < textBlock.length) {
        const lastBreak = Math.max(
          textBlock.lastIndexOf('\n', end),
          textBlock.lastIndexOf('. ', end),
          textBlock.lastIndexOf(', ', end)
        );
        if (lastBreak > cursor + Math.floor(maxChunk * 0.5)) {
          sliceEnd = lastBreak + 1;
        }
      }
      const piece = textBlock.slice(cursor, sliceEnd).trim();
      if (piece) rawChunks.push(piece);
      if (sliceEnd >= textBlock.length) break;
      cursor = Math.max(cursor + 1, sliceEnd - overlap);
    }
  };

  for (const para of paragraphs) {
    if (rawChunks.length >= maxChunks) break;
    if (!buffer) {
      if (para.length <= maxChunk) {
        buffer = para;
      } else {
        pushSlice(para);
      }
    } else if (buffer.length + 2 + para.length <= maxChunk) {
      buffer = `${buffer}\n\n${para}`;
    } else {
      rawChunks.push(buffer);
      buffer = '';
      if (rawChunks.length >= maxChunks) break;
      if (para.length <= maxChunk) {
        buffer = para;
      } else {
        pushSlice(para);
      }
    }
  }
  if (buffer && rawChunks.length < maxChunks) {
    rawChunks.push(buffer);
  }

  const totalChunks = rawChunks.length;
  const fileSlug = cleanName.toLowerCase().replace(/[^a-z0-9._-]+/g, '_').slice(0, 36);

  return rawChunks.map((body, idx) => {
    const header =
      totalChunks > 1
        ? `[File: ${cleanName} (${idx + 1}/${totalChunks})]`
        : `[File: ${cleanName}]`;
    const fullContent = `${header} ${body}`.slice(0, 1950);
    const entityTags = extractRelatedEntityTags(body);
    const tags = Array.from(new Set(['file', `file:${fileSlug}`, ...entityTags])).slice(0, 10);
    return {
      chunkIndex: idx,
      totalChunks,
      content: fullContent,
      summary: `${cleanName} (${idx + 1}/${totalChunks}): ${body.replace(/\s+/g, ' ').slice(0, 100)}`,
      tags,
    };
  });
}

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
  const { scope, semanticMemories } = params;
  const visibleFacts = params.facts
    .filter((f) => !isInternalMetaFactKey(f.factKey) && !isTransientBalanceFact(f.factKey, f.factValue))
    .sort((a, b) => {
      const aBrief = a.factKey === LEARNED_USER_BRIEF_FACT_KEY ? 1 : 0;
      const bBrief = b.factKey === LEARNED_USER_BRIEF_FACT_KEY ? 1 : 0;
      if (aBrief !== bBrief) return bBrief - aBrief;
      return 0;
    });

  if (visibleFacts.length === 0 && semanticMemories.length === 0) {
    return '';
  }

  const lines: string[] = [
    `\nAGENT PERSONAL MEMORY (STRICTLY BOUND TO AGENT ${scope.agentIdentityId} => USER ${scope.userKey}):`,
    'NOTE: Memory holds durable preferences, contacts & rules only — NEVER use memory for wallet balances; always query live Sui chain state.',
  ];

  if (visibleFacts.length > 0) {
    lines.push('1) KNOWN EXACT USER FACTS (SQL):');
    for (const f of visibleFacts.slice(0, 14)) {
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

  // Only invoke the slow external OpenRouter/OpenAI embedding round-trip (~1.5s) when the query
  // actually benefits from semantic vector recall (memory/recall/advisory/relationship queries).
  // Explicit direct commands ("send 1 SUI to @david", "pay @a 0.5 SUI and @b 0.2 SUI", "mint NFT")
  // get instant 0ms SQL facts (contacts/aliases/preferences) without waiting on vector embeddings.
  const DIRECT_ACTION_NO_VECTOR_RE =
    /^(?:please\s+)?(?:send|transfer|pay|tip|bulk|batch|split|swap|convert|mint|launch|list|delist|buy|sell|burn|stage|allowlist|whitelist|add|remove|update|change|clear|show\s+my\s+(?:balance|history|kiosk|payout|list))\b/i;
  const EXPLICIT_MEMORY_OR_ALIAS_RE =
    /\b(?:remember|recall|forget|memor(?:y|ies)|know\s+about\s+me|what\s+did\s+i|earlier|before|last\s+time|brother|sister|friend|wife|husband|partner|mom|dad|boss|colleague|slush|my\s+wallet|prefer(?:ence)?|rule|strategy|recommend|advice)\b/i;
  const shouldRunVectorSearch =
    cleanQuery.length >= 4 &&
    (EXPLICIT_MEMORY_OR_ALIAS_RE.test(cleanQuery) || !DIRECT_ACTION_NO_VECTOR_RE.test(cleanQuery));

  const vectorPromise = shouldRunVectorSearch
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

  // Associative cross-linking: if pgvector semantic hits reference @handles or factKeys
  // (e.g. "sibling" -> vector hit mentioning @david), promote matching SQL facts first
  // and fetch any missing @handle facts linked by those semantic hits.
  const vectorEntityTags = new Set<string>();
  for (const m of semanticMemories) {
    for (const t of m.tags || []) vectorEntityTags.add(t.toLowerCase());
    for (const t of extractRelatedEntityTags(m.content)) vectorEntityTags.add(t.toLowerCase());
  }

  let linkedFacts: AgentUserFact[] = [];
  const unresolvedHandles = [...vectorEntityTags]
    .filter((t) => t.startsWith('@') && t.length > 2)
    .map((t) => t.slice(1))
    .filter(
      (handle) =>
        !pinnedFacts.some(
          (f) =>
            f.factKey.toLowerCase().includes(handle) ||
            f.factValue.toLowerCase().includes(handle)
        ) &&
        !keywordFacts.some(
          (f) =>
            f.factKey.toLowerCase().includes(handle) ||
            f.factValue.toLowerCase().includes(handle)
        )
    )
    .slice(0, 3);

  if (unresolvedHandles.length > 0) {
    linkedFacts = await withSoftTimeout(
      searchAgentFactsKeywordFromDb(scope, unresolvedHandles.join(' '), 6).catch(
        () => [] as AgentUserFact[]
      ),
      650,
      [] as AgentUserFact[]
    );
  }

  // Boost pinned facts that share entity tags with retrieved semantic vector hits
  const vectorAlignedPinned = pinnedFacts.filter((f) => {
    if (vectorEntityTags.has(f.factKey.toLowerCase())) return true;
    const fTags = extractRelatedEntityTags(`${f.factKey} ${f.factValue}`);
    return fTags.some((t) => vectorEntityTags.has(t));
  });

  const mergedFactsMap = new Map<string, AgentUserFact>();
  for (const f of [...keywordFacts, ...linkedFacts, ...vectorAlignedPinned, ...pinnedFacts]) {
    if (isInternalMetaFactKey(f.factKey)) continue;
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
  const [rawFacts, semanticMemories] = await withSoftTimeout(
    Promise.all([
      listAgentFactsFromDb(scope, { limit: 24 }).catch(() => [] as AgentUserFact[]),
      listSemanticMemoriesFromDb(scope, 8).catch(() => [] as AgentSemanticMemory[]),
    ]),
    RECALL_SQL_TIMEOUT_MS,
    [[], []] as [AgentUserFact[], AgentSemanticMemory[]]
  );
  const facts = rawFacts.filter((f) => !isInternalMetaFactKey(f.factKey)).slice(0, 20);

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

  const visibleFacts = facts.filter((f) => !isInternalMetaFactKey(f.factKey));
  const filteredFacts = params.category
    ? visibleFacts.filter((f) => f.category === normalizeFactCategory(params.category))
    : visibleFacts;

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
  const synthesized = synthesizeFactSemanticDescriptor({
    category: fact.category,
    factKey: fact.factKey,
    factValue: fact.factValue,
    semanticContext: params.semanticContext,
  });

  if (synthesized.content && !containsSensitiveSecretMaterial(synthesized.content)) {
    try {
      const vec = await embedMemoryText(synthesized.content);
      semanticMemory = await insertSemanticMemoryInDb(
        scope,
        {
          memoryType: params.memoryType || synthesized.memoryType,
          content: synthesized.content,
          summary: synthesized.summary,
          tags: synthesized.tags,
          importance: fact.importance,
          metadata: { source: params.source || 'fact_companion', linkedFactKey: fact.factKey },
        },
        vec
      );
    } catch {
      // Keep SQL fact durable even if embedding API is temporarily unreachable
    }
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
        containsSensitiveSecretMaterial(f.factValue) ||
        isTransientBalanceFact(f.factKey, f.factValue)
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
      })
        .then(async (savedFact) => {
          savedFacts += 1;
          const desc = synthesizeFactSemanticDescriptor({
            category: savedFact.category,
            factKey: savedFact.factKey,
            factValue: savedFact.factValue,
          });
          if (!containsSensitiveSecretMaterial(desc.content)) {
            const vec = await embedMemoryText(desc.content);
            await insertSemanticMemoryInDb(
              scope,
              {
                memoryType: desc.memoryType,
                content: desc.content,
                summary: desc.summary,
                tags: desc.tags,
                importance: savedFact.importance,
                metadata: { source: 'auto_fact_companion', linkedFactKey: savedFact.factKey },
              },
              vec
            );
            savedSemantic += 1;
          }
        })
        .catch(() => {});
    }

    for (const m of (parsed.semanticMemories || []).slice(0, 2)) {
      const content = String(m?.content || '').trim();
      if (
        content.length < 12 ||
        containsSensitiveSecretMaterial(content) ||
        TRANSIENT_BALANCE_VALUE_RE.test(content)
      ) {
        continue;
      }
      const vec = await embedMemoryText(content);
      const mergedTags = Array.from(
        new Set([...(Array.isArray(m.tags) ? m.tags : []), ...extractRelatedEntityTags(content)])
      ).slice(0, 10);
      await insertSemanticMemoryInDb(
        scope,
        {
          memoryType: normalizeSemanticMemoryType(m.memoryType),
          content,
          summary: m.summary || content.slice(0, 120),
          tags: mergedTags,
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

export interface DistilledHistoryOutput {
  learnedUserBrief: string;
  factsToUpsert: Array<{
    category: FactCategory;
    factKey: string;
    factValue: string;
    importance?: number;
  }>;
  semanticMemories: Array<{
    memoryType: SemanticMemoryType;
    content: string;
    summary?: string;
    tags?: string[];
    importance?: number;
  }>;
}

const distillInFlightByScope = new Set<string>();

export function computeChatHistoryDigest(
  turns: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>
): { cleanTurns: Array<{ role: 'user' | 'assistant'; content: string }>; digest: string } {
  const cleanTurns: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  for (const t of turns || []) {
    const content = String(t?.content || '').trim();
    if (!content || containsSensitiveSecretMaterial(content)) continue;
    cleanTurns.push({
      role: t.role === 'user' ? 'user' : 'assistant',
      content: content.slice(0, 600),
    });
  }
  let h = 0x811c9dc5;
  const tailSig = `${cleanTurns.length}::${cleanTurns
    .slice(-8)
    .map((t) => `${t.role[0]}:${t.content.slice(0, 120)}`)
    .join('|')}`;
  for (let i = 0; i < tailSig.length; i++) {
    h ^= tailSig.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return {
    cleanTurns,
    digest: `v1:${cleanTurns.length}:${h.toString(16).padStart(8, '0')}`,
  };
}

/**
 * Deterministic multi-turn pattern miner that extracts recurring @handles, watched Sui
 * tickers/collections, and preferred fiat currencies directly from user chat turns even
 * before or without an external LLM call.
 */
export function extractDeterministicHistoryInsights(
  turns: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>
): DistilledHistoryOutput {
  const userMessages = turns.filter((t) => t.role === 'user').map((t) => t.content);
  const handleCounts = new Map<string, number>();
  const tickerCounts = new Map<string, number>();
  let detectedCurrency: string | null = null;

  const extraTickerSet = new Set([
    ...KNOWN_TICKER_SET,
    'ns',
    'sca',
    'navx',
    'turbos',
    'blue',
    'send',
    'blub',
    'fud',
    'hippo',
  ]);
  const currencyRe = /\b(NGN|EUR|GBP|CAD|AUD|JPY|KES|GHS|ZAR|INR|BRL)\b/;

  for (const msg of userMessages) {
    for (const m of msg.matchAll(/@([a-z0-9][a-z0-9_-]{1,31})\b/gi)) {
      const h = `@${m[1]!.toLowerCase()}`;
      handleCounts.set(h, (handleCounts.get(h) || 0) + 1);
    }
    for (const m of msg.matchAll(/\$([a-z][a-z0-9]{1,11})\b/gi)) {
      const sym = m[1]!.toUpperCase();
      tickerCounts.set(sym, (tickerCounts.get(sym) || 0) + 1);
    }
    for (const m of msg.matchAll(/\b([A-Za-z]{2,8})\b/g)) {
      const lower = m[1]!.toLowerCase();
      if (extraTickerSet.has(lower)) {
        const sym = lower.toUpperCase();
        tickerCounts.set(sym, (tickerCounts.get(sym) || 0) + 1);
      }
    }
    const currMatch = msg.match(currencyRe);
    if (currMatch?.[1]) {
      detectedCurrency = currMatch[1].toUpperCase();
    }
  }

  const topHandles = [...handleCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([h]) => h);
  const topTickers = [...tickerCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([sym]) => sym);

  const summaryParts: string[] = [];
  if (topTickers.length > 0) {
    summaryParts.push(`Frequently tracks/uses ${topTickers.join(', ')}`);
  }
  if (topHandles.length > 0) {
    summaryParts.push(`interacts with ${topHandles.join(', ')}`);
  }
  if (detectedCurrency) {
    summaryParts.push(`checks fiat values in ${detectedCurrency}`);
  }

  const learnedUserBrief =
    summaryParts.length > 0
      ? `${summaryParts.join('; ')}. (${userMessages.length} recent user turns analyzed)`
      : '';

  const factsToUpsert: DistilledHistoryOutput['factsToUpsert'] = [];
  if (topTickers.length >= 2) {
    factsToUpsert.push({
      category: 'bookmark',
      factKey: 'bookmark:watched_sui_assets',
      factValue: topTickers.join(', '),
      importance: 3,
    });
  }
  if (detectedCurrency) {
    factsToUpsert.push({
      category: 'preference',
      factKey: 'preference:fiat_display_currency',
      factValue: detectedCurrency,
      importance: 4,
    });
  }

  return {
    learnedUserBrief,
    factsToUpsert,
    semanticMemories: [],
  };
}

/**
 * Compacts multi-turn chat history (`user_records.chat_messages_json`) into a concise
 * `profile:learned_user_brief` plus durable SQL facts & pgvector embeddings, guarded
 * by a per-scope watermark so LLM distillation only runs when `>= 4` new turns arrive
 * (or on initial backfill of pre-existing chat history).
 */
export async function distillConversationHistoryBatch(params: {
  scope: AgentMemoryScope;
  history: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>;
  force?: boolean;
  customDistiller?: (
    cleanTurns: Array<{ role: 'user' | 'assistant'; content: string }>,
    existingFactsSummary: string
  ) => Promise<DistilledHistoryOutput | null>;
  storeAdapter?: {
    listFacts: (scope: AgentMemoryScope) => Promise<AgentUserFact[]>;
    upsertFact: (scope: AgentMemoryScope, input: UpsertAgentFactInput) => Promise<AgentUserFact>;
    embedAndInsertSemantic?: (
      scope: AgentMemoryScope,
      input: InsertSemanticMemoryInput
    ) => Promise<void>;
  };
}): Promise<{
  skipped: boolean;
  reason?: string;
  digest: string;
  savedFacts: number;
  savedVectors: number;
  learnedUserBrief?: string;
}> {
  const { scope, force = false } = params;
  const scopeKey = `${scope.agentIdentityId}::${scope.userKey}`;
  const { cleanTurns, digest } = computeChatHistoryDigest(params.history);

  if (cleanTurns.length < 4) {
    return { skipped: true, reason: 'too_few_turns', digest, savedFacts: 0, savedVectors: 0 };
  }
  if (distillInFlightByScope.has(scopeKey)) {
    return { skipped: true, reason: 'in_flight', digest, savedFacts: 0, savedVectors: 0 };
  }

  distillInFlightByScope.add(scopeKey);
  try {
    const activeExecCtx = currentExecutionContext();
    const sessionPartitionMeta = activeExecCtx
      ? { userId: activeExecCtx.userId, sessionId: activeExecCtx.sessionId }
      : { userId: scope.userKey, sessionId: 'default' };

    const listFactsFn =
      params.storeAdapter?.listFacts ||
      ((s: AgentMemoryScope) => listAgentFactsFromDb(s, { limit: 35 }).catch(() => []));
    const upsertFactFn = params.storeAdapter?.upsertFact || upsertAgentFactInDb;
    const embedAndInsertFn =
      params.storeAdapter?.embedAndInsertSemantic ||
      (async (s: AgentMemoryScope, input: InsertSemanticMemoryInput) => {
        if (containsSensitiveSecretMaterial(input.content)) return;
        const vec = await embedMemoryText(input.content);
        await insertSemanticMemoryInDb(s, input, vec);
      });

    if (!params.storeAdapter) {
      const schemaCheck = await checkMemorySchemaReady();
      if (!schemaCheck.schemaReady) {
        return { skipped: true, reason: 'schema_not_ready', digest, savedFacts: 0, savedVectors: 0 };
      }
    }

    const existingAllFacts = await listFactsFn(scope);
    const dbWatermarkFact = existingAllFacts.find(
      (f) => f.factKey === HISTORY_WATERMARK_FACT_KEY
    );
    if (!force && dbWatermarkFact?.factValue) {
      try {
        const parsedWm = JSON.parse(dbWatermarkFact.factValue) as {
          digest?: string;
          turnCount?: number;
        };
        if (parsedWm.digest === digest) {
          return {
            skipped: true,
            reason: 'unchanged_db_digest',
            digest,
            savedFacts: 0,
            savedVectors: 0,
          };
        }
        if (
          typeof parsedWm.turnCount === 'number' &&
          cleanTurns.length >= parsedWm.turnCount &&
          cleanTurns.length - parsedWm.turnCount < 4
        ) {
          return {
            skipped: true,
            reason: 'below_step_delta',
            digest,
            savedFacts: 0,
            savedVectors: 0,
          };
        }
      } catch {
        // Ignore malformed watermark JSON
      }
    }

    const visibleExisting = existingAllFacts.filter((f) => !isInternalMetaFactKey(f.factKey));
    const existingSummary =
      visibleExisting.length > 0
        ? visibleExisting
            .slice(0, 20)
            .map((f) => `${f.factKey}=${f.factValue}`)
            .join('; ')
        : 'none';

    const windowTurns = cleanTurns.slice(-30);
    const deterministic = extractDeterministicHistoryInsights(windowTurns);
    let distilled: DistilledHistoryOutput | null = null;

    if (params.customDistiller) {
      distilled = await params.customDistiller(windowTurns, existingSummary);
    } else {
      const llm = getExtractorClient();
      if (llm) {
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
                'You progressively synthesize multi-turn chat history so the user\'s Gemini Live & OpenAI Sui iWallet copilot becomes smarter over time. ' +
                'Return strict JSON with keys: ' +
                '"learnedUserBrief": string (concise 1-2 sentence synthesis <= 240 chars of who the user is, watched Sui tokens/NFTs, frequent @handles, preferred currencies/trade style, and communication preferences), ' +
                '"factsToUpsert": Array<{ category: "contact"|"preference"|"trading_rule"|"profile"|"bookmark"|"goal", factKey: string, factValue: string, importance: 1|2|3|4|5 }>, ' +
                '"semanticMemories": Array<{ memoryType: "preference"|"relationship"|"strategy"|"context", content: string, summary: string, tags: string[], importance: 1|2|3|4|5 }>. ' +
                'Rules: ' +
                '1) Refine and enrich existing facts without losing prior valid details. ' +
                '2) Capture recurring habits implied across turns (e.g. watched tokens/NFT collections, frequent recipients, preferred trade size or currency, risk appetite). ' +
                '3) NEVER include private keys, passphrases, JWTs, or ephemeral balances.',
            },
            {
              role: 'user',
              content: JSON.stringify({
                existingFacts: existingSummary,
                recentConversation: windowTurns,
              }),
            },
          ],
        });
        const rawJson = completion.choices[0]?.message?.content || '{}';
        const parsed = JSON.parse(rawJson) as Partial<DistilledHistoryOutput>;
        distilled = {
          learnedUserBrief: String(parsed.learnedUserBrief || '').trim(),
          factsToUpsert: Array.isArray(parsed.factsToUpsert) ? parsed.factsToUpsert : [],
          semanticMemories: Array.isArray(parsed.semanticMemories) ? parsed.semanticMemories : [],
        };
      }
    }

    const finalBrief = (
      distilled?.learnedUserBrief ||
      deterministic.learnedUserBrief ||
      ''
    )
      .trim()
      .slice(0, 280);

    const combinedFacts = [
      ...(distilled?.factsToUpsert || []),
      ...deterministic.factsToUpsert,
    ];

    let savedFacts = 0;
    let savedVectors = 0;

    if (finalBrief && !containsSensitiveSecretMaterial(finalBrief)) {
      await upsertFactFn(scope, {
        category: 'profile',
        factKey: LEARNED_USER_BRIEF_FACT_KEY,
        factValue: finalBrief,
        importance: 5,
        confidence: 0.92,
        pinned: true,
        source: 'history_distilled',
      })
        .then(async () => {
          savedFacts += 1;
          await embedAndInsertFn(scope, {
            memoryType: 'context',
            content: `Learned user profile & habits: ${finalBrief}`,
            summary: finalBrief.slice(0, 140),
            tags: ['learned_brief', ...extractRelatedEntityTags(finalBrief)],
            importance: 5,
            metadata: { source: 'history_distilled', linkedFactKey: LEARNED_USER_BRIEF_FACT_KEY },
          })
            .then(() => {
              savedVectors += 1;
            })
            .catch(() => {});
        })
        .catch(() => {});
    }

    const seenKeys = new Set<string>([LEARNED_USER_BRIEF_FACT_KEY, HISTORY_WATERMARK_FACT_KEY]);
    for (const f of combinedFacts.slice(0, 6)) {
      if (!f?.factKey || !f?.factValue) continue;
      if (
        isInternalMetaFactKey(f.factKey) ||
        containsSensitiveSecretMaterial(f.factKey) ||
        containsSensitiveSecretMaterial(f.factValue) ||
        isTransientBalanceFact(f.factKey, f.factValue)
      ) {
        continue;
      }
      const normCat = normalizeFactCategory(f.category);
      const dedupKey = `${normCat}:${String(f.factKey).toLowerCase()}`;
      if (seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);

      await upsertFactFn(scope, {
        category: normCat,
        factKey: f.factKey,
        factValue: f.factValue,
        importance: f.importance ?? 3,
        confidence: 0.88,
        source: 'history_distilled',
      })
        .then(async (savedFact) => {
          savedFacts += 1;
          const desc = synthesizeFactSemanticDescriptor({
            category: savedFact.category,
            factKey: savedFact.factKey,
            factValue: savedFact.factValue,
          });
          if (!containsSensitiveSecretMaterial(desc.content)) {
            await embedAndInsertFn(scope, {
              memoryType: desc.memoryType,
              content: desc.content,
              summary: desc.summary,
              tags: desc.tags,
              importance: savedFact.importance,
              metadata: { source: 'history_distilled_companion', linkedFactKey: savedFact.factKey },
            })
              .then(() => {
                savedVectors += 1;
              })
              .catch(() => {});
          }
        })
        .catch(() => {});
    }

    for (const m of (distilled?.semanticMemories || []).slice(0, 2)) {
      const content = String(m?.content || '').trim();
      if (
        content.length < 12 ||
        containsSensitiveSecretMaterial(content) ||
        TRANSIENT_BALANCE_VALUE_RE.test(content)
      ) {
        continue;
      }
      const mergedTags = Array.from(
        new Set([...(Array.isArray(m.tags) ? m.tags : []), ...extractRelatedEntityTags(content)])
      ).slice(0, 10);
      await embedAndInsertFn(scope, {
        memoryType: normalizeSemanticMemoryType(m.memoryType),
        content,
        summary: m.summary || content.slice(0, 120),
        tags: mergedTags,
        importance: m.importance ?? 4,
        metadata: { source: 'history_distilled' },
      })
        .then(() => {
          savedVectors += 1;
        })
        .catch(() => {});
    }

    const watermarkPayload = JSON.stringify({
      digest,
      turnCount: cleanTurns.length,
      sessionId: sessionPartitionMeta.sessionId,
      updatedAt: new Date().toISOString(),
    });
    await upsertFactFn(scope, {
      category: 'general',
      factKey: HISTORY_WATERMARK_FACT_KEY,
      factValue: watermarkPayload,
      importance: 1,
      confidence: 1,
      pinned: false,
      source: 'history_watermark',
      metadata: sessionPartitionMeta,
    }).catch(() => {});

    return {
      skipped: false,
      digest,
      savedFacts,
      savedVectors,
      learnedUserBrief: finalBrief || undefined,
    };
  } finally {
    distillInFlightByScope.delete(scopeKey);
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

    const [rawFacts, semanticMemories] = await Promise.all([
      listAgentFactsFromDb(scope, { limit: 65 }),
      listSemanticMemoriesFromDb(scope, 40),
    ]);
    const facts = rawFacts.filter((f) => !isInternalMetaFactKey(f.factKey)).slice(0, 60);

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

  syncAndDistillChatHistory(
    user: AuthUser,
    history: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>
  ): void {
    if (!Array.isArray(history) || history.length < 4) return;
    void resolveAgentMemoryScope(user)
      .then((scope) => distillConversationHistoryBatch({ scope, history }))
      .catch(() => {});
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

  /**
   * Chunks and embeds a safe user-attached document (.txt, .md, .csv, .json) into
   * `agent_semantic_memories` (`pgvector`) and triggers structured SQL fact extraction.
   */
  async ingestUploadedDocument(
    user: AuthUser,
    params: { fileName: string; content: string }
  ): Promise<{
    scope: AgentMemoryScope;
    fileName: string;
    chunksStored: number;
    previewExcerpt: string;
  }> {
    const scope = await resolveAgentMemoryScope(user);
    const chunks = chunkDocumentForEmbedding({
      fileName: params.fileName,
      content: params.content,
    });

    let chunksStored = 0;
    for (const chunk of chunks) {
      const vec = await embedMemoryText(chunk.content);
      await insertSemanticMemoryInDb(
        scope,
        {
          memoryType: 'context',
          content: chunk.content,
          summary: chunk.summary,
          tags: chunk.tags,
          importance: 4,
          metadata: {
            source: 'uploaded_file',
            fileName: params.fileName,
            chunkIndex: chunk.chunkIndex,
            totalChunks: chunk.totalChunks,
          },
        },
        vec
      );
      chunksStored += 1;
    }

    // Also run non-blocking structured SQL fact extraction on the file summary
    void ingestCompletedTurnMemory({
      user,
      userInput: `User attached reference file "${params.fileName}":\n${String(params.content || '').slice(0, 1500)}`,
      assistantReply: `Embedded ${chunksStored} semantic chunks from ${params.fileName}.`,
      steps: [],
    });

    return {
      scope,
      fileName: params.fileName,
      chunksStored,
      previewExcerpt: String(params.content || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 600),
    };
  }
}
