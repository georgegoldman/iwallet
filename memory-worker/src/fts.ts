/** Query builders for the chat-search FTS5 (trigram tokenizer) table. */

/** FTS5 string literal: wrap in double quotes and double any embedded quote. */
export function quoteFtsPhrase(q: string): string {
  return `"${q.replace(/"/g, '""')}"`;
}

/** Escapes LIKE wildcards (use with `ESCAPE '\'`). */
export function escapeLike(q: string): string {
  return q.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Trigram FTS5 needs >= 3 characters; shorter queries fall back to a scoped LIKE. */
export const MIN_FTS_QUERY_LENGTH = 3;

export function usesFts(query: string): boolean {
  return query.trim().length >= MIN_FTS_QUERY_LENGTH;
}

/**
 * MATCH expression restricted to one room and the weighted text columns:
 *   room_tag : "<tag>" AND {weight_a weight_b weight_c} : ("<whole query>" OR ("<term1>" AND "<term2>" ...))
 * The whole query is always matched as a quoted substring phrase; multi-word queries additionally match
 * when every >= 3-char word is present anywhere (mirrors websearch_to_tsquery's implicit AND).
 */
export function buildChatMatchExpression(roomTag: string, rawQuery: string): string | null {
  const q = rawQuery.trim();
  if (!usesFts(q)) return null;
  const phrase = quoteFtsPhrase(q);
  const terms = Array.from(
    new Set(
      q
        .toLowerCase()
        .split(/\s+/)
        .filter((t) => t.length >= MIN_FTS_QUERY_LENGTH)
    )
  ).slice(0, 8);
  const textExpr =
    terms.length > 1 ? `(${phrase} OR (${terms.map(quoteFtsPhrase).join(' AND ')}))` : phrase;
  return `room_tag : ${quoteFtsPhrase(roomTag)} AND {weight_a weight_b weight_c} : ${textExpr}`;
}
