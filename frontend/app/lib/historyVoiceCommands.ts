import { getSuiExplorerBaseUrlClient } from '../utils/constants';
import type { ProfessionalReceiptData } from './professionalReceipt';

/**
 * Shared data structures, filtering helpers, and zero-latency (<50ms) voice command
 * matcher for the interactive Scrollable User History Rows & Detail Panel.
 */

export type HistoryRowCategory =
  | 'send'
  | 'receive'
  | 'policy'
  | 'identity'
  | 'launchpad'
  | 'other';

export type HistoryRowDirection = 'OUT' | 'IN' | 'SELF' | 'INFO';

export type HistoryFilterTab = 'all' | 'send' | 'receive' | 'guardrails' | 'launchpad';

export interface HistoryMoveCall {
  packageAddress: string;
  module: string;
  function: string;
}

export interface HistoryEventItem {
  eventType: string;
  shortName: string;
  data: Record<string, unknown>;
}

export interface HistoryBalanceChangeItem {
  owner: string;
  coinType: string;
  amount: string;
  formattedAmount: string;
  ownerHandle: string | null;
  ownerDomain?: string | null;
}

export interface HistoryRowEntry {
  rowNumber: number;
  digest: string;
  suiscanUrl: string;
  timestamp: string | null;
  checkpoint: number | null;
  status: string;
  sender: string | null;
  senderHandle: string | null;
  protocol: string;
  action: string;
  category: HistoryRowCategory;
  direction: HistoryRowDirection;
  title: string;
  subtitle: string;
  amountFormatted: string | null;
  counterpartyAddress: string | null;
  counterpartyHandle: string | null;
  counterpartyDomain: string | null;
  spokenDetail: string;
  reference: string;
  summary: string;
  moveCalls: HistoryMoveCall[];
  events: HistoryEventItem[];
  balanceChanges: HistoryBalanceChangeItem[];
  receiptUrl?: string | null;
  receiptData?: ProfessionalReceiptData | null;
}

export interface HistoryCursor {
  objCursor: string | null;
  addrCursor: string | null;
}

export interface HistoryPanelData {
  identityId: string;
  isSelf: boolean;
  handle: string | null;
  suinsName: string | null;
  totalFetched: number;
  returnedCount: number;
  hasMoreOnChain: boolean;
  nextCursor: HistoryCursor | null;
  transactions: HistoryRowEntry[];
}

export interface ActiveHistoryContextPayload {
  identityId: string;
  handle: string | null;
  suinsName: string | null;
  isSelf: boolean;
  selectedRowNumber: number | null;
  rows: Array<{
    rowNumber: number;
    digest: string;
    category: string;
    title: string;
    subtitle: string;
    amountFormatted: string | null;
    timestamp: string | null;
    counterpartyHandle: string | null;
  }>;
}

export type HistoryVoiceAction =
  | {
      type: 'select_row';
      row: HistoryRowEntry;
      spokenReply: string;
    }
  | {
      type: 'back_to_list';
      spokenReply: string;
    }
  | {
      type: 'close_panel';
      spokenReply: string;
    }
  | {
      type: 'filter_category';
      category: HistoryFilterTab;
      spokenReply: string;
    }
  | {
      type: 'out_of_range';
      requestedRow: number;
      totalRows: number;
      spokenReply: string;
    };

export function normalizeHistoryPanelData(raw: unknown): HistoryPanelData | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, any>;
  if (!Array.isArray(obj.transactions)) return null;

  const transactions: HistoryRowEntry[] = obj.transactions.map((t: any, idx: number) => {
    const rowNumber =
      typeof t?.rowNumber === 'number' && Number.isFinite(t.rowNumber) ? t.rowNumber : idx + 1;
    const digest = String(t?.digest || '');
    const title = String(t?.title || t?.summary || `${t?.protocol || 'sui'}: ${t?.action || 'tx'}`);
    const subtitle = String(t?.subtitle || t?.protocol || 'Sui Testnet');
    const status = String(t?.status || 'CONFIRMED');
    return {
      rowNumber,
      digest,
      suiscanUrl: String(t?.suiscanUrl || `${getSuiExplorerBaseUrlClient()}/tx/${digest}`),
      timestamp: t?.timestamp ? String(t.timestamp) : null,
      checkpoint: typeof t?.checkpoint === 'number' ? t.checkpoint : null,
      status,
      sender: t?.sender ? String(t.sender) : null,
      senderHandle: t?.senderHandle ? String(t.senderHandle) : null,
      protocol: String(t?.protocol || 'iwallet'),
      action: String(t?.action || 'transaction'),
      category: (t?.category as HistoryRowCategory) || 'other',
      direction: (t?.direction as HistoryRowDirection) || 'INFO',
      title,
      subtitle,
      amountFormatted: t?.amountFormatted ? String(t.amountFormatted) : null,
      counterpartyAddress: t?.counterpartyAddress ? String(t.counterpartyAddress) : null,
      counterpartyHandle: t?.counterpartyHandle ? String(t.counterpartyHandle) : null,
      counterpartyDomain: t?.counterpartyDomain ? String(t.counterpartyDomain) : null,
      spokenDetail: String(t?.spokenDetail || `Row ${rowNumber}: ${title}.`),
      reference: String(t?.reference || ''),
      summary: String(t?.summary || title),
      moveCalls: Array.isArray(t?.moveCalls) ? t.moveCalls : [],
      events: Array.isArray(t?.events) ? t.events : [],
      balanceChanges: Array.isArray(t?.balanceChanges)
        ? t.balanceChanges.map((b: any) => ({
            owner: String(b?.owner || ''),
            coinType: String(b?.coinType || ''),
            amount: String(b?.amount || '0'),
            formattedAmount: String(b?.formattedAmount || b?.amount || '0'),
            ownerHandle: b?.ownerHandle ? String(b.ownerHandle) : null,
            ownerDomain: b?.ownerDomain ? String(b.ownerDomain) : null,
          }))
        : [],
      receiptUrl: t?.receiptUrl ? String(t.receiptUrl) : null,
      receiptData:
        t?.receiptData && typeof t.receiptData === 'object'
          ? (t.receiptData as ProfessionalReceiptData)
          : null,
    };
  });

  const suinsName = obj.suinsName
    ? String(obj.suinsName)
    : obj.subjectSuinsName
      ? String(obj.subjectSuinsName)
      : null;
  const handle = obj.handle
    ? String(obj.handle)
    : obj.subjectHandle
      ? String(obj.subjectHandle)
      : suinsName
        ? `@${suinsName.split('.')[0]}`
        : null;

  return {
    identityId: String(obj.identityId || ''),
    isSelf: obj.isSelf !== undefined ? Boolean(obj.isSelf) : true,
    handle,
    suinsName,
    totalFetched: Number(obj.totalFetched ?? transactions.length),
    returnedCount: Number(obj.returnedCount ?? transactions.length),
    hasMoreOnChain: Boolean(obj.hasMoreOnChain),
    nextCursor:
      obj.nextCursor && typeof obj.nextCursor === 'object'
        ? {
            objCursor: obj.nextCursor.objCursor ? String(obj.nextCursor.objCursor) : null,
            addrCursor: obj.nextCursor.addrCursor ? String(obj.nextCursor.addrCursor) : null,
          }
        : null,
    transactions,
  };
}

export function filterHistoryRows(
  rows: HistoryRowEntry[],
  categoryFilter: HistoryFilterTab,
  searchQuery: string
): HistoryRowEntry[] {
  const q = searchQuery.trim().toLowerCase();
  return rows.filter((row) => {
    if (categoryFilter === 'send' && row.category !== 'send') return false;
    if (categoryFilter === 'receive' && row.category !== 'receive') return false;
    if (
      categoryFilter === 'guardrails' &&
      row.category !== 'policy' &&
      row.category !== 'identity'
    ) {
      return false;
    }
    if (categoryFilter === 'launchpad' && row.category !== 'launchpad') return false;

    if (!q) return true;
    if (`#${row.rowNumber}` === q || String(row.rowNumber) === q) return true;

    const haystack = [
      row.title,
      row.subtitle,
      row.amountFormatted || '',
      row.counterpartyHandle || '',
      row.counterpartyDomain || '',
      row.counterpartyAddress || '',
      row.senderHandle || '',
      row.protocol,
      row.action,
      row.digest,
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

export function buildActiveHistoryContext(
  panel: HistoryPanelData,
  selectedDigest?: string | null
): ActiveHistoryContextPayload {
  const selected = selectedDigest
    ? panel.transactions.find((r) => r.digest === selectedDigest) || null
    : null;
  return {
    identityId: panel.identityId,
    handle: panel.handle,
    suinsName: panel.suinsName,
    isSelf: panel.isSelf,
    selectedRowNumber: selected ? selected.rowNumber : null,
    rows: panel.transactions.slice(0, 40).map((r) => ({
      rowNumber: r.rowNumber,
      digest: r.digest,
      category: r.category,
      title: r.title,
      subtitle: r.subtitle,
      amountFormatted: r.amountFormatted,
      timestamp: r.timestamp,
      counterpartyHandle: r.counterpartyHandle,
    })),
  };
}

const SPOKEN_NUMBER_WORDS: Record<string, number> = {
  one: 1,
  first: 1,
  '1st': 1,
  two: 2,
  second: 2,
  '2nd': 2,
  three: 3,
  third: 3,
  '3rd': 3,
  four: 4,
  fourth: 4,
  '4th': 4,
  five: 5,
  fifth: 5,
  '5th': 5,
  six: 6,
  sixth: 6,
  '6th': 6,
  seven: 7,
  seventh: 7,
  '7th': 7,
  eight: 8,
  eighth: 8,
  '8th': 8,
  nine: 9,
  ninth: 9,
  '9th': 9,
  ten: 10,
  tenth: 10,
  '10th': 10,
  eleven: 11,
  eleventh: 11,
  '11th': 11,
  twelve: 12,
  twelfth: 12,
  '12th': 12,
  thirteen: 13,
  thirteenth: 13,
  '13th': 13,
  fourteen: 14,
  fourteenth: 14,
  '14th': 14,
  fifteen: 15,
  fifteenth: 15,
  '15th': 15,
  sixteen: 16,
  sixteenth: 16,
  '16th': 16,
  seventeen: 17,
  seventeenth: 17,
  '17th': 17,
  十八: 18,
  eighteen: 18,
  eighteenth: 18,
  '18th': 18,
  nineteen: 19,
  nineteenth: 19,
  '19th': 19,
  twenty: 20,
  twentieth: 20,
  '20th': 20,
};

function parseSpokenRowIndex(tokenStr: string): number | null {
  const clean = tokenStr.trim().toLowerCase().replace(/^#/, '').replace(/[-]+/g, ' ');
  if (/^\d+$/.test(clean)) {
    const n = Number(clean);
    return Number.isFinite(n) && n >= 1 ? n : null;
  }
  const ordDigits = clean.match(/^(\d+)(?:st|nd|rd|th)$/);
  if (ordDigits) {
    const n = Number(ordDigits[1]);
    return Number.isFinite(n) && n >= 1 ? n : null;
  }
  if (SPOKEN_NUMBER_WORDS[clean] !== undefined) {
    return SPOKEN_NUMBER_WORDS[clean]!;
  }
  const parts = clean.split(/\s+/);
  if (parts.length === 2 && parts[0] === 'twenty' && SPOKEN_NUMBER_WORDS[parts[1]!] !== undefined) {
    const unit = SPOKEN_NUMBER_WORDS[parts[1]!]!;
    if (unit >= 1 && unit <= 9) return 20 + unit;
  }
  if (parts.length === 2 && parts[0] === 'thirty' && SPOKEN_NUMBER_WORDS[parts[1]!] !== undefined) {
    const unit = SPOKEN_NUMBER_WORDS[parts[1]!]!;
    if (unit >= 1 && unit <= 9) return 30 + unit;
  }
  return null;
}

/**
 * Deterministically resolves direct voice/text navigation commands when the History Panel
 * is open on screen. Returns `null` for wallet actions or open-ended semantic questions so
 * they flow naturally to `/api/chat` with `activeHistoryContext`.
 */
export function matchActiveHistoryVoiceCommand(
  rawInput: string,
  params: {
    rows: HistoryRowEntry[];
    visibleRows?: HistoryRowEntry[];
    selectedDigest?: string | null;
  }
): HistoryVoiceAction | null {
  const cleaned = (rawInput || '')
    .trim()
    .replace(/[.!?]+$/g, '')
    .replace(/\s+/g, ' ');
  if (!cleaned) return null;

  const lower = cleaned.toLowerCase();

  // Never intercept transactional or cross-account lookup commands
  if (
    /^(?:send|transfer|pay|launch|create|mint|buy|sell|swap|stage|deposit|fund|remember|forget|rename|delete)\b/i.test(
      lower
    ) ||
    /\b(?:balance|wallet address|suins name|deposit address)\b/i.test(lower)
  ) {
    return null;
  }

  // Never intercept requests to pull up a DIFFERENT user's history (e.g., "pull up @david's history")
  if (
    /\bhistory\b/i.test(lower) &&
    (/(?:@|[a-z0-9-]+\.sui\b|[a-z0-9-]+'s\s+history|\bhistory\s+(?:for|of)\s+[a-z0-9@]+)/i.test(
      lower
    ) &&
      !/\b(?:my|all)\s+history\b/i.test(lower))
  ) {
    return null;
  }

  // 1. Close history panel
  if (
    /^(?:please\s+)?(?:close|hide|exit|dismiss)\s+(?:the\s+)?(?:history|histories|history\s+panel|panel)$/i.test(
      lower
    ) ||
    /^(?:back\s+to\s+(?:orb|sphere|home|studio))$/i.test(lower)
  ) {
    return {
      type: 'close_panel',
      spokenReply: 'Closed history.',
    };
  }

  // 2. Back to scrollable rows list
  if (
    /^(?:please\s+)?(?:go\s+back|back|back\s+to\s+(?:all\s+)?(?:rows|list|history|histories)|show\s+all\s+rows|all\s+rows|close\s+details?|exit\s+details?)$/i.test(
      lower
    )
  ) {
    if (lower === 'show all rows' || lower === 'all rows') {
      if (params.selectedDigest) {
        return { type: 'back_to_list', spokenReply: 'Back to all history rows.' };
      }
      return {
        type: 'filter_category',
        category: 'all',
        spokenReply: `Showing all ${params.rows.length} history rows.`,
      };
    }
    return {
      type: 'back_to_list',
      spokenReply: 'Back to all history rows.',
    };
  }

  const list =
    params.visibleRows && params.visibleRows.length > 0 ? params.visibleRows : params.rows;

  // 3. Read current detail row aloud
  if (
    params.selectedDigest &&
    /^(?:please\s+)?(?:read(?:\s+(?:it|this|this\s+row|details?|aloud|out\s+loud))?|explain\s+this(?:\s+row|\s+transaction)?)$/i.test(
      lower
    )
  ) {
    const current = params.rows.find((r) => r.digest === params.selectedDigest);
    if (current) {
      return {
        type: 'select_row',
        row: current,
        spokenReply: current.spokenDetail,
      };
    }
  }

  // 4. Next / Previous row stepper
  if (/^(?:please\s+)?(?:open\s+|show\s+|view\s+|go\s+to\s+)?(?:the\s+)?next(?:\s+(?:row|one|item|transaction|entry))?$/i.test(lower)) {
    if (list.length === 0) return null;
    const curIdx = params.selectedDigest
      ? list.findIndex((r) => r.digest === params.selectedDigest)
      : -1;
    const nextRow = list[Math.min(list.length - 1, curIdx + 1)] || list[0]!;
    return {
      type: 'select_row',
      row: nextRow,
      spokenReply: nextRow.spokenDetail,
    };
  }

  if (
    /^(?:please\s+)?(?:open\s+|show\s+|view\s+|go\s+to\s+)?(?:the\s+)?(?:previous|prev|prior)(?:\s+(?:row|one|item|transaction|entry))?$/i.test(
      lower
    )
  ) {
    if (list.length === 0) return null;
    const curIdx = params.selectedDigest
      ? list.findIndex((r) => r.digest === params.selectedDigest)
      : 0;
    const prevRow = list[Math.max(0, curIdx - 1)] || list[0]!;
    return {
      type: 'select_row',
      row: prevRow,
      spokenReply: prevRow.spokenDetail,
    };
  }

  // 5. Category filter commands
  if (/^(?:please\s+)?(?:filter(?:\s+by)?|show(?:\s+only)?)\s+(?:sent|sends|outgoing|transfers?\s+out)$/i.test(lower)) {
    const count = params.rows.filter((r) => r.category === 'send').length;
    return {
      type: 'filter_category',
      category: 'send',
      spokenReply: `Showing ${count} sent history ${count === 1 ? 'row' : 'rows'}.`,
    };
  }
  if (
    /^(?:please\s+)?(?:filter(?:\s+by)?|show(?:\s+only)?)\s+(?:received|incoming|deposits?)$/i.test(
      lower
    )
  ) {
    const count = params.rows.filter((r) => r.category === 'receive').length;
    return {
      type: 'filter_category',
      category: 'receive',
      spokenReply: `Showing ${count} received history ${count === 1 ? 'row' : 'rows'}.`,
    };
  }
  if (
    /^(?:please\s+)?(?:filter(?:\s+by)?|show(?:\s+only)?)\s+(?:guardrails?|policies|policy|suins|identity)$/i.test(
      lower
    )
  ) {
    const count = params.rows.filter(
      (r) => r.category === 'policy' || r.category === 'identity'
    ).length;
    return {
      type: 'filter_category',
      category: 'guardrails',
      spokenReply: `Showing ${count} guardrail and identity ${count === 1 ? 'row' : 'rows'}.`,
    };
  }
  if (
    /^(?:please\s+)?(?:filter(?:\s+by)?|show(?:\s+only)?)\s+(?:launchpad|trades?|meme\s*coins?|curves?)$/i.test(
      lower
    )
  ) {
    const count = params.rows.filter((r) => r.category === 'launchpad').length;
    return {
      type: 'filter_category',
      category: 'launchpad',
      spokenReply: `Showing ${count} launchpad ${count === 1 ? 'row' : 'rows'}.`,
    };
  }
  if (/^(?:please\s+)?(?:clear\s+filters?|reset\s+filters?|show\s+all(?:\s+categories)?)$/i.test(lower)) {
    return {
      type: 'filter_category',
      category: 'all',
      spokenReply: `Showing all ${params.rows.length} history rows.`,
    };
  }

  // 6. Latest / First / Last shortcuts
  if (
    /^(?:please\s+)?(?:open|view|show|inspect|select|click|read|details?\s+(?:for|on|of)|tell\s+me\s+about)?\s*(?:the\s+)?(?:latest|most\s+recent|newest)\s+(?:row|one|item|transaction|transfer|entry|history)?$/i.test(
      lower
    ) &&
    /\b(?:latest|most\s+recent|newest)\b/i.test(lower)
  ) {
    const first = list[0];
    if (first) {
      return { type: 'select_row', row: first, spokenReply: first.spokenDetail };
    }
  }

  if (
    /^(?:please\s+)?(?:open|view|show|inspect|select|click|read|details?\s+(?:for|on|of)|tell\s+me\s+about)\s+(?:the\s+)?(?:last|oldest)\s+(?:row|one|item|transaction|transfer|entry)$/i.test(
      lower
    )
  ) {
    const last = list[list.length - 1];
    if (last) {
      return { type: 'select_row', row: last, spokenReply: last.spokenDetail };
    }
  }

  // 7. Explicit row number / ordinal selection:
  //    e.g. "open row 3", "view details for #2", "number three", "the second one", "read row 4", "row 1"
  let targetRowNum: number | null = null;

  const explicitNounMatch = lower.match(
    /^(?:please\s+)?(?:(?:open|view|show|inspect|select|click|read|check|see|explain|tell\s+me\s+about)(?:\s+(?:the\s+)?details?\s+(?:for|on|of|in))?\s+|(?:details?\s+(?:for|on|of|in)\s+)|(?:what\s+(?:is|was)\s+))?(?:the\s+)?(?:row|number|item|entry|transaction|history)\s*(?:number\s*)?#?\s*([a-z0-9-]+)$/i
  );
  if (explicitNounMatch?.[1]) {
    targetRowNum = parseSpokenRowIndex(explicitNounMatch[1]);
  }

  if (targetRowNum === null) {
    const ordinalBeforeNounMatch = lower.match(
      /^(?:please\s+)?(?:(?:open|view|show|inspect|select|click|read|check|see|explain|tell\s+me\s+about)(?:\s+(?:the\s+)?details?\s+(?:for|on|of))?\s+|(?:details?\s+(?:for|on|of)\s+))?(?:the\s+)?([a-z0-9-]+)\s+(?:row|one|item|entry|transaction|transfer)$/i
    );
    if (ordinalBeforeNounMatch?.[1]) {
      targetRowNum = parseSpokenRowIndex(ordinalBeforeNounMatch[1]);
    }
  }

  if (targetRowNum === null) {
    const verbBareNumberMatch = lower.match(
      /^(?:please\s+)?(?:open|view|inspect|select|click|read|details?\s+(?:for|on|of))\s+#?([a-z0-9-]+)$/i
    );
    if (verbBareNumberMatch?.[1]) {
      targetRowNum = parseSpokenRowIndex(verbBareNumberMatch[1]);
    }
  }

  if (targetRowNum === null && /^#?\d+$/.test(lower)) {
    targetRowNum = parseSpokenRowIndex(lower);
  }

  if (targetRowNum !== null) {
    const exactByRowNum =
      params.rows.find((r) => r.rowNumber === targetRowNum) || list[targetRowNum - 1];
    if (exactByRowNum) {
      return {
        type: 'select_row',
        row: exactByRowNum,
        spokenReply: exactByRowNum.spokenDetail,
      };
    }
    return {
      type: 'out_of_range',
      requestedRow: targetRowNum,
      totalRows: params.rows.length,
      spokenReply:
        params.rows.length === 0
          ? 'There are no history rows to open yet.'
          : `Row ${targetRowNum} isn't in this list. You have ${params.rows.length} history ${
              params.rows.length === 1 ? 'row' : 'rows'
            }.`,
    };
  }

  return null;
}
