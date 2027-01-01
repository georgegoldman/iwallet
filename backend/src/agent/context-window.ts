import type OpenAI from 'openai';
import type { TurnDomain } from './context-engine.js';
import type {
  AgentMemoryScope,
  AgentSemanticMemory,
  AgentUserFact,
} from '../memory/memory.types.js';

export interface ConversationTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface SmartContextWindowResult {
  messages: OpenAI.Chat.ChatCompletionMessageParam[];
  sessionDigest: string | null;
  stats: {
    rawTurnCount: number;
    scrubbedTurnCount: number;
    l1Count: number;
    l2Count: number;
    elidedCount: number;
    estimatedTokens: number;
    budgetTokens: number;
    isReferential: boolean;
  };
}

const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'what',
  'your',
  'have',
  'you',
  'are',
  'was',
  'were',
  'can',
  'will',
  'just',
  'please',
  'now',
  'right',
  'about',
  'into',
  'onto',
  'how',
  'much',
  'many',
  'check',
  'show',
  'tell',
]);

const SELF_CONTAINED_COMMAND_RE =
  /^(?:what(?:'s|\s+is)?\s+my\s+(?:balance|sui\s+balance|usdc\s+balance|address|handle)|check\s+(?:my\s+)?balance|my\s+balance|stage(?:\s+my)?(?:\s+incoming)?\s+(?:coins?|assets?|funds?)|show\s+(?:my\s+)?history|pull\s+up\s+(?:my\s+)?history)[.!?\s]*$/i;

const REFERENTIAL_CUE_RE =
  /\b(?:it|its|that|this|those|these|him|her|them|same|again|instead|also|too|previous|previously|earlier|before|last|other|another|more|why|explain|repeat|retry|undo|back|first\s+one|second\s+one)\b/i;

const TRANSIENT_ERROR_BUBBLE_RE =
  /^Error:\s*(?:Network|Failed\s+to\s+fetch|MCP\s+error|MCP\s+session|Internal|Timeout|50\d\b)/i;

const TRIVIAL_FILLER_RE = /^(?:ok|okay|k|cool|nice|great|thanks|thank\s+you|got\s+it)[.!?\s]*$/i;

const ACTION_SALIENCE_RE =
  /\b(?:sent|transfer(?:red)?|launched|tunnel|bought|sold|swapped|minted|graduated|policy|budget|remember(?:ed)?|saved|confirmed|allowlist)\b/i;

const KNOWN_ASSETS_RE =
  /\b(?:SUI|USDC|DBUSDC|USDT|DEEP|CETUS|WAL|NS|LOFI|BTC|WBTC|LBTC|SBTC|ETH|WETH|BLUE|NAVX|BUCK|SCA|BLUB|HIPPO|SEND|TURBOS|FLOWX|AFSUI|HASUI|VSUI|SOL|JUP|BONK|WIF|RAY|JTO|ORCA|XLM|NEAR|ADA|BNB|AVAX|DOGE|XRP)\b|\$[A-Za-z]{2,10}\b/g;

const ELLIPTICAL_ACTION_FOLLOWUP_RE =
  /\b(?:swap|swapping|convert|converting|exchange)\s+(?:[0-9]+(?:\.[0-9]+)?\s*(?:(?:of\s+)?(?:that|this|the|my)\s+(?:token|coin|asset)\s+)?(?:to|into|for)\b|(?:that|this|the|my)\s+(?:token|coin|asset)\b)|^\s*(?:to|into|for)\s+\$?[a-z0-9]{2,12}\b/i;

/**
 * Fast, deterministic token estimator (~3.8 chars/token + 4 framing tokens per message).
 */
export function estimateTokens(text: string): number {
  const clean = String(text || '');
  if (!clean) return 0;
  return Math.ceil(clean.length / 3.8);
}

function estimateMessageTokens(msg: { content: string }): number {
  return estimateTokens(msg.content) + 4;
}

/**
 * Detects whether `userInput` refers back to prior turns (anaphora, ellipsis, comparisons,
 * "same amount", "again", or terse conversational follow-ups) vs. a self-contained command.
 */
export function detectReferentialIntent(userInput: string): boolean {
  const clean = String(userInput || '').trim();
  if (!clean) return false;
  if (SELF_CONTAINED_COMMAND_RE.test(clean)) return false;
  if (REFERENTIAL_CUE_RE.test(clean)) return true;
  if (ELLIPTICAL_ACTION_FOLLOWUP_RE.test(clean)) return true;
  // Terse follow-up phrases ("what about USDC?", "and @david?", "do 5 instead", "200 to USDC")
  if (clean.length <= 36 && !/\b(?:balance|history|launch|mint)\b/i.test(clean)) {
    return true;
  }
  return false;
}

/**
 * Scrubs transient network/MCP error bubbles, empty turns, and consecutive identical duplicates,
 * and bounds oversized individual turns so a single pasted wall never hogs the window.
 */
export function scrubHistoryNoise(
  rawHistory?: ReadonlyArray<{ role: string; content: string }>
): ConversationTurn[] {
  if (!Array.isArray(rawHistory) || rawHistory.length === 0) return [];

  const total = rawHistory.length;
  const cleaned: ConversationTurn[] = [];

  for (let i = 0; i < total; i++) {
    const item = rawHistory[i];
    if (!item || (item.role !== 'user' && item.role !== 'assistant')) continue;
    const rawContent = typeof item.content === 'string' ? item.content.trim() : '';
    if (!rawContent) continue;

    // Strip transient transport/subprocess error bubbles from polluting future LLM turns
    if (item.role === 'assistant' && TRANSIENT_ERROR_BUBBLE_RE.test(rawContent)) {
      continue;
    }

    const isRecentTail = i >= total - 6;
    const maxChars = isRecentTail ? 950 : 480;
    const boundedContent =
      rawContent.length > maxChars
        ? `${rawContent.slice(0, maxChars - 1).trimEnd()}…`
        : rawContent;

    const prev = cleaned[cleaned.length - 1];
    if (prev && prev.role === item.role && prev.content.toLowerCase() === boundedContent.toLowerCase()) {
      continue;
    }

    cleaned.push({
      role: item.role,
      content: boundedContent,
    });
  }

  return cleaned;
}

function extractQueryTermsAndEntities(text: string): {
  terms: Set<string>;
  entities: Set<string>;
} {
  const raw = String(text || '');
  const entities = new Set<string>();

  for (const m of raw.matchAll(/@([a-z0-9_-]{2,})/gi)) {
    entities.add(m[1]!.toLowerCase());
  }
  for (const m of raw.matchAll(/\b([a-z0-9-]{2,})\.(?:iwallet\.)?sui\b/gi)) {
    entities.add(m[1]!.toLowerCase());
  }
  for (const m of raw.matchAll(/\$([a-zA-Z]{2,10})\b/g)) {
    entities.add(m[1]!.toLowerCase());
  }
  for (const m of raw.matchAll(/\b([A-Z]{3,10})\b/g)) {
    const sym = m[1]!;
    if (sym !== 'THE' && sym !== 'AND' && sym !== 'FOR' && sym !== 'YES') {
      entities.add(sym.toLowerCase());
    }
  }

  const terms = new Set<string>();
  for (const tok of raw.toLowerCase().split(/[^a-z0-9]+/)) {
    if (tok.length >= 3 && !STOPWORDS.has(tok)) {
      terms.add(tok);
    }
  }
  // Map common synonyms so "transfer"/"send" or "bought"/"buy" match across turns
  if (terms.has('send') || terms.has('transfer') || terms.has('pay')) {
    terms.add('sent');
    terms.add('transfer');
    terms.add('send');
  }
  if (terms.has('buy') || terms.has('bought')) {
    terms.add('buy');
    terms.add('bought');
  }
  if (terms.has('sell') || terms.has('sold')) {
    terms.add('sell');
    terms.add('sold');
  }
  if (
    terms.has('swap') ||
    terms.has('swapping') ||
    terms.has('swapped') ||
    terms.has('convert') ||
    terms.has('converting') ||
    terms.has('converted') ||
    terms.has('exchange')
  ) {
    terms.add('swap');
    terms.add('swapped');
    terms.add('convert');
    terms.add('exchange');
  }

  return { terms, entities };
}

function scoreTurnSalience(
  turn: ConversationTurn,
  idx: number,
  totalOlder: number,
  queryTerms: ReadonlySet<string>,
  queryEntities: ReadonlySet<string>
): number {
  if (TRIVIAL_FILLER_RE.test(turn.content)) return 0;

  const lower = turn.content.toLowerCase();
  let score = 0;

  for (const ent of queryEntities) {
    if (lower.includes(ent)) {
      score += 5.0;
    }
  }

  for (const term of queryTerms) {
    if (lower.includes(term)) {
      score += 1.8;
    }
  }

  if (ACTION_SALIENCE_RE.test(turn.content)) {
    score += 1.25;
  }
  if (/\b\d+(?:\.\d+)?\s*(?:sui|usdc|[a-z]{3,8})\b/i.test(turn.content)) {
    score += 0.9;
  }

  const recencyRatio = totalOlder > 1 ? idx / (totalOlder - 1) : 1;
  score += 0.55 * recencyRatio;

  return score;
}

/**
 * Compiles elided older turns into a single ~40-75 token `<session_digest>` summary line
 * so the agent preserves session-wide awareness even 50+ turns into a conversation.
 */
export function buildSessionDigest(elidedTurns: ReadonlyArray<ConversationTurn>): string | null {
  if (elidedTurns.length === 0) return null;

  const contacts = new Set<string>();
  const assets = new Set<string>();
  let transfers = 0;
  let curveOps = 0;
  let memoryOps = 0;

  for (const t of elidedTurns) {
    for (const m of t.content.matchAll(/@([a-z0-9_-]{2,})/gi)) {
      contacts.add(`@${m[1]!.toLowerCase()}`);
    }
    for (const m of t.content.matchAll(/\b([a-z0-9-]{2,})\.iwallet\.sui\b/gi)) {
      contacts.add(`@${m[1]!.toLowerCase()}`);
    }
    for (const m of t.content.matchAll(KNOWN_ASSETS_RE)) {
      assets.add(m[0]!.replace(/^\$/, '').toUpperCase());
    }
    if (t.role === 'assistant') {
      if (/\b(?:sent|transferred)\s+\d/i.test(t.content)) transfers += 1;
      if (/\b(?:launched|bought|sold|bonding\s*curve|tunnel)\b/i.test(t.content)) curveOps += 1;
      if (/\b(?:remember|saved\s+fact|noted)\b/i.test(t.content)) memoryOps += 1;
    }
  }

  const parts: string[] = [];
  if (contacts.size > 0) {
    parts.push(`people=[${[...contacts].slice(0, 6).join(', ')}]`);
  }
  if (assets.size > 0) {
    parts.push(`assets=[${[...assets].slice(0, 6).join(', ')}]`);
  }
  const actionSummary: string[] = [];
  if (transfers > 0) actionSummary.push(`${transfers} transfer(s)`);
  if (curveOps > 0) actionSummary.push(`${curveOps} curve op(s)`);
  if (memoryOps > 0) actionSummary.push(`${memoryOps} memory update(s)`);
  if (actionSummary.length > 0) {
    parts.push(`completed=[${actionSummary.join(', ')}]`);
  }

  if (parts.length === 0) {
    return `Earlier session: ${elidedTurns.length} general conversational turns.`;
  }
  return `Earlier session (${elidedTurns.length} turns): ${parts.join('; ')}.`;
}

/**
 * Builds a 3-Tier, Token-Budgeted Smart Context Window:
 * - L1: Adaptive Verbatim Hot Tail (compact on standalone commands, wider on referential turns)
 * - L2: Salience-scored mid-term exchanges retrieved from up to 50 turns back + `<session_digest>`
 * - Strict token ceiling so history never bloats latency or drowns out tool instructions.
 */
export function buildSmartContextWindow(params: {
  userInput: string;
  history?: ReadonlyArray<{ role: string; content: string }>;
  maxHistoryTokens?: number;
}): SmartContextWindowResult {
  const rawCount = Array.isArray(params.history) ? params.history.length : 0;
  const scrubbed = scrubHistoryNoise(params.history).slice(-50);
  const isReferential = detectReferentialIntent(params.userInput);

  const budgetTokens =
    params.maxHistoryTokens ?? (isReferential ? 720 : 280);

  if (scrubbed.length === 0) {
    return {
      messages: [],
      sessionDigest: null,
      stats: {
        rawTurnCount: rawCount,
        scrubbedTurnCount: 0,
        l1Count: 0,
        l2Count: 0,
        elidedCount: 0,
        estimatedTokens: 0,
        budgetTokens,
        isReferential,
      },
    };
  }

  const desiredHotTail = isReferential ? 6 : 3;
  const splitIdx = Math.max(0, scrubbed.length - desiredHotTail);
  const olderPool = scrubbed.slice(0, splitIdx);
  const hotTail = scrubbed.slice(splitIdx);

  // 1. Fit L1 Hot Verbatim Tail from newest backwards within budget
  const selectedL1: ConversationTurn[] = [];
  let usedTokens = 0;
  const l1TokenCap = isReferential ? Math.floor(budgetTokens * 0.68) : budgetTokens;

  for (let i = hotTail.length - 1; i >= 0; i--) {
    const candidate = hotTail[i]!;
    const cost = estimateMessageTokens(candidate);
    if (selectedL1.length >= 2 && usedTokens + cost > l1TokenCap) {
      break;
    }
    if (usedTokens + cost > budgetTokens) {
      break;
    }
    selectedL1.unshift(candidate);
    usedTokens += cost;
  }

  // Any hot-tail items that didn't fit join olderPool for L2 / digest consideration
  const droppedFromL1 = hotTail.slice(0, hotTail.length - selectedL1.length);
  const fullOlderPool = [...olderPool, ...droppedFromL1];

  // 2. Select high-salience L2 turns from `fullOlderPool` when budget allows
  const { terms, entities } = extractQueryTermsAndEntities(params.userInput);
  const selectedOlderIndices = new Set<number>();

  if (fullOlderPool.length > 0 && (isReferential || entities.size > 0)) {
    const scored = fullOlderPool.map((turn, idx) => ({
      idx,
      turn,
      score: scoreTurnSalience(turn, idx, fullOlderPool.length, terms, entities),
    }));

    const minScore = entities.size > 0 ? 3.5 : 2.1;
    const topHits = scored
      .filter((s) => s.score >= minScore)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);

    for (const hit of topHits) {
      // If a user turn matched strongly and the next turn is its assistant outcome, pair them if budget permits
      const candidateIndices = [hit.idx];
      if (
        hit.turn.role === 'user' &&
        hit.idx + 1 < fullOlderPool.length &&
        fullOlderPool[hit.idx + 1]?.role === 'assistant'
      ) {
        candidateIndices.push(hit.idx + 1);
      }

      for (const cIdx of candidateIndices) {
        if (selectedOlderIndices.has(cIdx)) continue;
        const cost = estimateMessageTokens(fullOlderPool[cIdx]!);
        if (usedTokens + cost <= budgetTokens) {
          selectedOlderIndices.add(cIdx);
          usedTokens += cost;
        }
      }
    }
  }

  const selectedL2: ConversationTurn[] = [];
  const elidedTurns: ConversationTurn[] = [];
  for (let i = 0; i < fullOlderPool.length; i++) {
    if (selectedOlderIndices.has(i)) {
      selectedL2.push(fullOlderPool[i]!);
    } else {
      elidedTurns.push(fullOlderPool[i]!);
    }
  }

  const sessionDigest = buildSessionDigest(elidedTurns);
  const finalMessages: OpenAI.Chat.ChatCompletionMessageParam[] = [
    ...selectedL2,
    ...selectedL1,
  ].map((m) => ({
    role: m.role,
    content: m.content,
  }));

  return {
    messages: finalMessages,
    sessionDigest,
    stats: {
      rawTurnCount: rawCount,
      scrubbedTurnCount: scrubbed.length,
      l1Count: selectedL1.length,
      l2Count: selectedL2.length,
      elidedCount: elidedTurns.length,
      estimatedTokens: usedTokens,
      budgetTokens,
      isReferential,
    },
  };
}

/**
 * Tier 3 (L3): Domain-Aware Long-Term Memory Budgeter.
 * Selects and formats only the SQL facts & pgvector semantic memories relevant to the active
 * turn's domains and token budget—without ever modifying or deleting stored DB rows.
 */
export function pruneMemoryForTurnBudget(params: {
  userInput: string;
  domains: ReadonlySet<TurnDomain>;
  scope?: AgentMemoryScope;
  facts?: ReadonlyArray<AgentUserFact>;
  semanticMemories?: ReadonlyArray<AgentSemanticMemory>;
}): {
  keptFacts: AgentUserFact[];
  keptSemantic: AgentSemanticMemory[];
  promptBlock: string;
} {
  const allFacts = Array.isArray(params.facts) ? [...params.facts] : [];
  const allSemantic = Array.isArray(params.semanticMemories) ? [...params.semanticMemories] : [];
  if (allFacts.length === 0 && allSemantic.length === 0) {
    return { keptFacts: [], keptSemantic: [], promptBlock: '' };
  }

  const { terms, entities } = extractQueryTermsAndEntities(params.userInput);
  const isMemoryDomain = params.domains.has('memory_persona');
  const isActionDomain =
    params.domains.has('transfer') || params.domains.has('launchpad_curve');

  const maxFacts = isMemoryDomain ? 14 : isActionDomain ? 8 : 4;
  const maxSemantic = isMemoryDomain ? 6 : isActionDomain ? 3 : 1;
  const maxChars = isMemoryDomain ? 1350 : isActionDomain ? 720 : 360;

  const scoredFacts = allFacts.map((f) => {
    const text = `${f.factKey} ${f.factValue}`.toLowerCase();
    let relevance = f.importance * 0.6;
    for (const ent of entities) {
      if (text.includes(ent)) relevance += 6.0;
    }
    for (const term of terms) {
      if (text.includes(term)) relevance += 2.5;
    }
    if (params.domains.has('transfer') && (f.category === 'contact' || f.category === 'preference')) {
      relevance += 2.2;
    }
    if (
      params.domains.has('launchpad_curve') &&
      (f.category === 'trading_rule' || f.category === 'bookmark' || f.category === 'preference')
    ) {
      relevance += 2.2;
    }
    if (f.category === 'profile') {
      relevance += 1.0;
    }
    return { f, relevance };
  });

  // On narrow standalone queries (e.g. "check my balance"), drop low-relevance unrelated facts
  const minFactScore = isMemoryDomain || isActionDomain ? 0 : 2.6;
  const keptFacts = scoredFacts
    .filter((x) => x.relevance >= minFactScore)
    .sort((a, b) => b.relevance - a.relevance)
    .slice(0, maxFacts)
    .map((x) => x.f);

  const keptSemantic = allSemantic
    .filter((m) => isMemoryDomain || (m.similarity ?? 0.5) >= 0.28)
    .slice(0, maxSemantic);

  if (keptFacts.length === 0 && keptSemantic.length === 0) {
    return { keptFacts: [], keptSemantic: [], promptBlock: '' };
  }

  const lines: string[] = ['<memory>'];
  if (keptFacts.length > 0) {
    lines.push(
      `facts: ${keptFacts.map((f) => `${f.factKey}=${f.factValue}`).join(' | ')}`
    );
  }
  if (keptSemantic.length > 0) {
    lines.push(
      `context: ${keptSemantic
        .map((m) => (m.summary || m.content).replace(/\s+/g, ' ').slice(0, 120))
        .join(' | ')}`
    );
  }
  lines.push('</memory>');

  const joined = lines.join('\n');
  const promptBlock =
    joined.length <= maxChars ? joined : `${joined.slice(0, maxChars - 12)}…</memory>`;

  return { keptFacts, keptSemantic, promptBlock };
}

/**
 * Compacts older `role: "tool"` messages inside multi-step intra-turn tool loops so round 3+
 * doesn't re-send verbose JSON from round 1.
 */
export function compactIntraTurnToolMessages(
  messages: OpenAI.Chat.ChatCompletionMessageParam[],
  latestRoundToolCount: number
): void {
  const toolIndices: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    if (messages[i]?.role === 'tool') {
      toolIndices.push(i);
    }
  }
  const olderToolIndices = toolIndices.slice(
    0,
    Math.max(0, toolIndices.length - latestRoundToolCount)
  );
  for (const idx of olderToolIndices) {
    const msg = messages[idx];
    if (msg && msg.role === 'tool' && typeof msg.content === 'string' && msg.content.length > 240) {
      messages[idx] = {
        ...msg,
        content: `${msg.content.slice(0, 220)}… [earlier step compacted]`,
      };
    }
  }
}
