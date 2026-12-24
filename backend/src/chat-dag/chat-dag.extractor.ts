import crypto from 'node:crypto';
import { SUI_EXPLORER_BASE_URL } from '../utils/constants.js';
import type { ExecutionReceipt } from '../agent/receipts.js';
import type {
  ChatDagNode,
  ChatDagNodeKind,
  ChatDagNodeNeighbors,
  ChatSearchDocument,
  ChatSearchFilter,
  ChatSearchReceiptSummary,
} from './chat-dag.types.js';

const VALID_FILTERS = new Set<ChatSearchFilter>([
  'all',
  'transactions',
  'transfers',
  'swaps',
  'launches',
  'charts',
]);

const KNOWN_TICKER_RE = /\b(SUI|USDC|DBUSDC|DEEP|CETUS|WAL|USDT|ETH|BTC|SOL)\b/gi;
const DOLLAR_TICKER_RE = /\$([A-Za-z][A-Za-z0-9]{1,11})\b/g;
const HANDLE_RE = /@([a-zA-Z0-9][a-zA-Z0-9_-]{1,31})\b/g;
const SUINS_RE = /\b([a-zA-Z0-9][a-zA-Z0-9_-]{1,31})\.(?:iwallet\.)?sui\b/gi;
const HEX_ID_RE = /\b0x[a-fA-F0-9]{6,66}\b/g;
const SUISCAN_TX_RE = /suiscan\.xyz\/[^/\s]+\/tx\/([1-9A-HJ-NP-Za-km-z]{32,64})/gi;
const BASE58_DIGEST_RE = /\b[1-9A-HJ-NP-Za-km-z]{42,46}\b/g;

export function normalizeChatSearchFilter(raw?: string | null): ChatSearchFilter {
  const clean = String(raw || '').trim().toLowerCase() as ChatSearchFilter;
  return VALID_FILTERS.has(clean) ? clean : 'all';
}

export function cleanPlainChatText(raw?: string | null): string {
  if (!raw) return '';
  return String(raw)
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^[ \t]*[-*]\s+/gm, '• ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function resolveCanonicalRoomKey(params: {
  userAddress?: string | null;
  gmail?: string | null;
  vaultId?: string | null;
  agentId?: string | null;
}): string {
  const addr = String(params.userAddress || '').trim().toLowerCase();
  if (addr.startsWith('0x')) return addr;
  const vault = String(params.vaultId || params.agentId || '').trim().toLowerCase();
  if (vault.startsWith('0x')) return vault;
  const gmail = String(params.gmail || '').trim().toLowerCase();
  if (gmail) return gmail.startsWith('gmail:') ? gmail : `gmail:${gmail}`;
  return addr;
}

export function computeDagContentHash(params: {
  role: string;
  nodeKind: string;
  contentText: string;
  txDigests?: string[];
  ordinalKey?: string;
}): string {
  const normalizedText = String(params.contentText || '').trim().replace(/\s+/g, ' ');
  const digests = (params.txDigests || [])
    .map((d) => d.trim())
    .filter(Boolean)
    .sort()
    .join(',');
  const raw = [
    String(params.role || '').trim().toLowerCase(),
    String(params.nodeKind || '').trim().toLowerCase(),
    normalizedText,
    digests,
    params.ordinalKey ? String(params.ordinalKey).trim() : '',
  ].join('|');
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

export function isHashLikeQuery(query: string): boolean {
  const q = String(query || '').trim();
  if (!q || q.includes(' ')) return false;
  if (/^0x[a-fA-F0-9]{4,}$/.test(q)) return true;
  if (/^[1-9A-HJ-NP-Za-km-z]{8,50}$/.test(q) && /[0-9]/.test(q) && /[A-Za-z]/.test(q)) {
    return true;
  }
  return false;
}

export function shortDigestLabel(val?: string | null): string {
  const s = String(val || '').trim();
  if (s.length <= 14) return s;
  return `${s.slice(0, 6)}…${s.slice(-4)}`;
}

export function inferNodeKindFromMessage(params: {
  role: string;
  receipts?: ExecutionReceipt[];
  charts?: Array<Record<string, any>>;
  pendingZkIntentId?: string;
}): ChatDagNodeKind {
  const role = String(params.role || '').toLowerCase();
  if (role === 'user') return 'user_prompt';
  if (role === 'system') return 'system';
  if (Array.isArray(params.receipts) && params.receipts.length > 0) return 'tx_receipt';
  if (params.pendingZkIntentId) return 'zk_intent';
  if (Array.isArray(params.charts) && params.charts.length > 0) return 'chart';
  return 'agent_reply';
}

export function buildReceiptSummary(
  receipts?: ExecutionReceipt[] | null
): ChatSearchReceiptSummary | null {
  if (!Array.isArray(receipts) || receipts.length === 0) return null;
  const primary = receipts[0];
  if (!primary) return null;

  const type = String(primary.type || 'OTHER').toUpperCase();
  let badge = 'TX';
  let tone: ChatSearchReceiptSummary['tone'] = 'neutral';

  switch (type) {
    case 'TRANSFER':
      badge = 'TRANSFER';
      tone = 'send';
      break;
    case 'RECEIVE':
      badge = 'RECEIVE';
      tone = 'receive';
      break;
    case 'SWAP':
      badge = 'SWAP';
      tone = 'swap';
      break;
    case 'BUY':
      badge = 'BUY';
      tone = 'swap';
      break;
    case 'SELL':
      badge = 'SELL';
      tone = 'swap';
      break;
    case 'LIMIT_ORDER':
      badge = 'LIMIT ORDER';
      tone = 'swap';
      break;
    case 'CANCEL_ORDER':
      badge = 'CANCEL ORDER';
      tone = 'swap';
      break;
    case 'LAUNCH':
      badge = 'LAUNCH';
      tone = 'launch';
      break;
    case 'GRADUATE':
      badge = 'GRADUATE';
      tone = 'launch';
      break;
    case 'CLOSE':
      badge = 'CLOSE';
      tone = 'launch';
      break;
    case 'POLICY':
    case 'VALIDATION':
      badge = 'POLICY';
      tone = 'policy';
      break;
    default:
      badge = type;
      tone = 'neutral';
      break;
  }

  const firstTx = Array.isArray(primary.transactions)
    ? primary.transactions.find((t) => Boolean(t?.digest || t?.suiscanUrl))
    : undefined;

  return {
    type,
    badge,
    tone,
    title: String(primary.title || `${badge} Receipt`).slice(0, 180),
    subtitle: primary.subtitle ? String(primary.subtitle).slice(0, 180) : undefined,
    digest: firstTx?.digest ? String(firstTx.digest) : undefined,
    suiscanUrl: firstTx?.suiscanUrl ? String(firstTx.suiscanUrl) : undefined,
  };
}

function addRegexMatches(target: Set<string>, text: string, regex: RegExp, transform?: (m: RegExpMatchArray) => string): void {
  if (!text) return;
  const copy = new RegExp(regex.source, regex.flags);
  for (const m of text.matchAll(copy)) {
    const val = (transform ? transform(m) : m[0]).trim();
    if (val) target.add(val);
  }
}

/**
 * Pure deterministic extractor that projects a causal DAG node + its 1-hop DAG neighborhood
 * into a weighted hybrid search document (`tsvector` weights + `pg_trgm` haystack + structured facets).
 */
export function extractSearchDocumentFromDagNode(
  node: ChatDagNode,
  neighbors?: Pick<ChatDagNodeNeighbors, 'parents' | 'children'>
): ChatSearchDocument {
  const receipts: ExecutionReceipt[] = Array.isArray(node.payload?.receipts)
    ? node.payload.receipts
    : [];
  const charts: Array<Record<string, any>> = Array.isArray(node.payload?.charts)
    ? node.payload.charts
    : [];
  const vaultEvt = node.payload?.vaultEvent;

  const txTypesSet = new Set<string>();
  const txDigestsSet = new Set<string>();
  const objectIdsSet = new Set<string>();
  const assetsSet = new Set<string>();
  const counterpartiesSet = new Set<string>();

  const receiptTitles: string[] = [];
  const receiptBodyParts: string[] = [];
  const receiptStepParts: string[] = [];

  for (const rec of receipts) {
    if (!rec || typeof rec !== 'object') continue;
    const rType = String(rec.type || 'OTHER').trim().toUpperCase();
    if (rType) txTypesSet.add(rType);
    if (rec.title) receiptTitles.push(String(rec.title));
    if (rec.subtitle) receiptBodyParts.push(String(rec.subtitle));
    if (rec.status) receiptBodyParts.push(String(rec.status));
    if (rec.timestamp) receiptBodyParts.push(String(rec.timestamp));

    if (Array.isArray(rec.metrics)) {
      for (const m of rec.metrics) {
        if (!m) continue;
        receiptBodyParts.push(`${m.label || ''} ${m.value || ''}`.trim());
      }
    }
    if (Array.isArray(rec.summarySteps)) {
      for (const s of rec.summarySteps) {
        if (s) receiptStepParts.push(String(s));
      }
    }
    if (Array.isArray(rec.transactions)) {
      for (const tx of rec.transactions) {
        if (!tx) continue;
        if (tx.label) receiptBodyParts.push(String(tx.label));
        if (tx.digest) txDigestsSet.add(String(tx.digest).trim());
        if (tx.suiscanUrl) {
          addRegexMatches(txDigestsSet, String(tx.suiscanUrl), SUISCAN_TX_RE, (m) => m[1] || '');
        }
      }
    }
    if (Array.isArray(rec.objects)) {
      for (const obj of rec.objects) {
        if (!obj) continue;
        if (obj.label) receiptStepParts.push(String(obj.label));
        if (obj.id) {
          const cleanId = String(obj.id).trim();
          objectIdsSet.add(cleanId);
          if (cleanId.includes('::')) {
            const sym = cleanId.split('::').pop();
            if (sym && sym.length <= 16) assetsSet.add(sym.toUpperCase());
          }
        }
      }
    }
  }

  if (vaultEvt) {
    if (vaultEvt.txDigest) txDigestsSet.add(String(vaultEvt.txDigest).trim());
    if (vaultEvt.symbol) assetsSet.add(String(vaultEvt.symbol).trim().toUpperCase());
    if (vaultEvt.counterparty) counterpartiesSet.add(String(vaultEvt.counterparty).trim().toLowerCase());
    if (vaultEvt.kind === 'BAG_DEPOSIT') txTypesSet.add('RECEIVE');
    else if (vaultEvt.kind === 'BAG_WITHDRAW') txTypesSet.add('TRANSFER');
    else if (vaultEvt.kind === 'POLICY_UPDATED') txTypesSet.add('POLICY');
  }

  const chartParts: string[] = [];
  for (const ch of charts) {
    if (!ch || typeof ch !== 'object') continue;
    if (ch.title) chartParts.push(String(ch.title));
    if (ch.subtitle) chartParts.push(String(ch.subtitle));
    if (ch.symbol) {
      const sym = String(ch.symbol).trim().toUpperCase();
      if (sym) {
        assetsSet.add(sym);
        chartParts.push(sym);
      }
    }
    if (ch.metricLabel) chartParts.push(String(ch.metricLabel));
  }

  // Extract inline tx links/hashes/entities from prose & receipts
  const contentClean = cleanPlainChatText(node.contentText);
  const allOwnText = [contentClean, ...receiptTitles, ...receiptBodyParts, ...chartParts].join(' ');

  addRegexMatches(txDigestsSet, node.contentText, SUISCAN_TX_RE, (m) => m[1] || '');
  addRegexMatches(txDigestsSet, allOwnText, BASE58_DIGEST_RE);
  addRegexMatches(objectIdsSet, allOwnText, HEX_ID_RE, (m) => m[0].toLowerCase());
  addRegexMatches(assetsSet, allOwnText, KNOWN_TICKER_RE, (m) => (m[1] || '').toUpperCase());
  addRegexMatches(assetsSet, allOwnText, DOLLAR_TICKER_RE, (m) => (m[1] || '').toUpperCase());
  addRegexMatches(counterpartiesSet, allOwnText, HANDLE_RE, (m) => `@${(m[1] || '').toLowerCase()}`);
  addRegexMatches(counterpartiesSet, allOwnText, SUINS_RE, (m) => {
    const handle = (m[1] || '').toLowerCase();
    counterpartiesSet.add(`@${handle}`);
    return m[0].toLowerCase();
  });

  // Walk 1-hop DAG neighborhood for causal context enrichment:
  // e.g. agent tx_receipt pulls its parent user_prompt ("send 10 USDC to @david for dinner")
  // and user_prompt pulls its child tx_receipt title/digest!
  const causalParts: string[] = [];
  const parentNodes = neighbors?.parents || [];
  const childNodes = neighbors?.children || [];

  for (const p of parentNodes) {
    const pText = cleanPlainChatText(p.contentText);
    if (pText) causalParts.push(pText);
    if (p.role === 'user') {
      addRegexMatches(counterpartiesSet, pText, HANDLE_RE, (m) => `@${(m[1] || '').toLowerCase()}`);
      addRegexMatches(counterpartiesSet, pText, SUINS_RE, (m) => m[0].toLowerCase());
      addRegexMatches(assetsSet, pText, KNOWN_TICKER_RE, (m) => (m[1] || '').toUpperCase());
    }
  }
  for (const c of childNodes) {
    const cReceipts: ExecutionReceipt[] = Array.isArray(c.payload?.receipts) ? c.payload.receipts : [];
    for (const r of cReceipts) {
      if (r?.title) causalParts.push(String(r.title));
      for (const tx of r?.transactions || []) {
        if (tx?.digest) causalParts.push(String(tx.digest));
      }
    }
    if (c.payload?.vaultEvent?.txDigest) {
      causalParts.push(String(c.payload.vaultEvent.txDigest));
    }
  }

  const causalContextText = Array.from(new Set(causalParts.filter(Boolean)))
    .join(' • ')
    .slice(0, 1200);

  const txDigests = Array.from(txDigestsSet).slice(0, 16);
  const objectIds = Array.from(objectIdsSet).slice(0, 24);
  const assets = Array.from(assetsSet).slice(0, 16);
  const counterparties = Array.from(counterpartiesSet).slice(0, 24);
  const txTypes = Array.from(txTypesSet).slice(0, 8);

  const hasTransaction =
    receipts.length > 0 ||
    node.nodeKind === 'tx_receipt' ||
    Boolean(vaultEvt) ||
    SUISCAN_TX_RE.test(node.contentText);
  SUISCAN_TX_RE.lastIndex = 0;

  const hasChart = charts.length > 0 || node.nodeKind === 'chart';
  const receiptSummary =
    buildReceiptSummary(receipts) ||
    (vaultEvt
      ? {
          type: txTypes[0] || 'OTHER',
          badge: vaultEvt.kind === 'BAG_DEPOSIT' ? 'RECEIVE' : vaultEvt.kind === 'BAG_WITHDRAW' ? 'TRANSFER' : 'VAULT',
          tone: (vaultEvt.kind === 'BAG_DEPOSIT' ? 'receive' : 'send') as ChatSearchReceiptSummary['tone'],
          title: `${vaultEvt.moveEventName}${vaultEvt.amountFormatted ? ` — ${vaultEvt.amountFormatted}` : ''}`,
          subtitle: vaultEvt.counterparty ? `Counterparty ${shortDigestLabel(vaultEvt.counterparty)}` : undefined,
          digest: vaultEvt.txDigest,
          suiscanUrl: `${SUI_EXPLORER_BASE_URL}/tx/${vaultEvt.txDigest}`,
        }
      : null);

  // Strip leading @ for plain handle matching alongside @handle
  const handleVariants = counterparties.flatMap((c) =>
    c.startsWith('@') ? [c, c.slice(1)] : [c]
  );

  const weightA = [
    ...txDigests,
    ...txTypes,
    ...assets,
    ...handleVariants,
    ...receiptTitles,
  ]
    .filter(Boolean)
    .join(' ')
    .slice(0, 2400);

  const weightB = [contentClean, ...receiptBodyParts, ...objectIds]
    .filter(Boolean)
    .join(' ')
    .slice(0, 4000);

  const weightC = [causalContextText, ...chartParts, ...receiptStepParts]
    .filter(Boolean)
    .join(' ')
    .slice(0, 2400);

  const trigramText = [
    ...txDigests,
    ...handleVariants,
    ...assets,
    ...receiptTitles,
    contentClean,
    ...receiptBodyParts,
    ...objectIds,
    causalContextText,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
    .slice(0, 4000);

  return {
    nodeId: node.nodeId,
    roomKey: node.roomKey,
    role: node.role,
    nodeKind: node.nodeKind,
    lamportClock: node.lamportClock,
    createdAtMs: node.createdAtMs,
    displayTimestamp: node.displayTimestamp,
    contentText: contentClean,
    causalContextText,
    hasTransaction,
    hasChart,
    txTypes,
    txDigests,
    objectIds,
    assets,
    counterparties,
    receiptSummary,
    parentIds: node.parentIds,
    weightA,
    weightB,
    weightC,
    trigramText,
  };
}

export function buildSearchSnippet(
  contentText: string,
  query: string,
  maxLen = 170
): string {
  const clean = cleanPlainChatText(contentText);
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;

  const q = String(query || '').trim().toLowerCase();
  if (!q) return `${clean.slice(0, maxLen - 1).trimEnd()}…`;

  const tokens = q
    .split(/\s+/)
    .map((t) => t.replace(/^["'@]+|["']+$/g, ''))
    .filter((t) => t.length >= 2);

  const lower = clean.toLowerCase();
  let firstIdx = lower.indexOf(q);
  if (firstIdx < 0) {
    for (const tok of tokens) {
      const idx = lower.indexOf(tok);
      if (idx >= 0 && (firstIdx < 0 || idx < firstIdx)) {
        firstIdx = idx;
      }
    }
  }

  if (firstIdx < 0 || firstIdx < maxLen * 0.45) {
    return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
  }

  const start = Math.max(0, firstIdx - Math.floor(maxLen * 0.35));
  const end = Math.min(clean.length, start + maxLen - 2);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < clean.length ? '…' : '';
  return `${prefix}${clean.slice(start, end).trim()}${suffix}`;
}

export function resolveMatchedDetailLabel(params: {
  query: string;
  contentText: string;
  causalContextText: string;
  txDigests: string[];
  counterparties: string[];
  receiptSummary: ChatSearchReceiptSummary | null;
  matchKind: string;
}): string | undefined {
  const q = String(params.query || '').trim().toLowerCase();
  if (!q) {
    if (params.receiptSummary?.digest) {
      return `Digest ${shortDigestLabel(params.receiptSummary.digest)}`;
    }
    return undefined;
  }

  const cleanToken = q.replace(/^@/, '');
  const matchedDigest = params.txDigests.find((d) => d.toLowerCase().includes(cleanToken));
  if (matchedDigest) {
    return `Digest ${shortDigestLabel(matchedDigest)}`;
  }

  if (
    params.receiptSummary?.title &&
    params.receiptSummary.title.toLowerCase().includes(cleanToken) &&
    !params.contentText.toLowerCase().includes(cleanToken)
  ) {
    return params.receiptSummary.title;
  }

  const matchedParty = params.counterparties.find((c) => c.toLowerCase().includes(cleanToken));
  if (matchedParty && !params.contentText.toLowerCase().includes(cleanToken)) {
    return `Counterparty ${matchedParty}`;
  }

  if (
    params.causalContextText &&
    params.causalContextText.toLowerCase().includes(cleanToken) &&
    !params.contentText.toLowerCase().includes(cleanToken)
  ) {
    return `Linked prompt: "${buildSearchSnippet(params.causalContextText, q, 72)}"`;
  }

  if (params.matchKind === 'semantic' && !params.contentText.toLowerCase().includes(cleanToken)) {
    return 'Semantic match';
  }

  return undefined;
}
