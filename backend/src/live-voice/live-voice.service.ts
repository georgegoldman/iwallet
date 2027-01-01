import crypto from 'node:crypto';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import {
  ActivityHandling,
  Behavior,
  EndSensitivity,
  FunctionResponseScheduling,
  GoogleGenAI,
  Modality,
  StartSensitivity,
  Type,
  type FunctionCall,
  type FunctionDeclaration,
  type LiveServerMessage,
  type Session as GeminiLiveSession,
} from '@google/genai';
import { WebSocketServer, WebSocket } from 'ws';
import { AuthService, extractRequestSessionToken } from '../auth/auth.service.js';
import {
  createExecutionContext,
  getAuthPrincipalKey,
  runAsUser,
  runWithExecutionContext,
  sanitizeSessionSegment,
  type AgentExecutionContext,
  type AuthUser,
} from '../auth/user-context.js';
import {
  AgentService,
  sanitizeSelectedNftArtwork,
  TurnCancelledError,
  type ActiveHistoryContextPayload,
  type AgentTurnResult,
  type PendingConfirmationState,
  type SelectedNftArtworkPayload,
} from '../agent/agent.service.js';
import {
  classifyTurnDomains,
  isDirectWalletBalanceQuery,
  isPlatformBuyDiscoveryQuery,
  isPureLiveBalanceFastPathEligible,
  parseBrowseNftMarketplaceFastPath,
  parseOpenNftArtStudioFastPath,
  parsePureDeepBookReadFastPath,
  parsePureHistoryFastPath,
  parsePureSuiPriceFastPath,
  detectCrossChainFundingClarification,
  isCrossChainClarificationFollowup,
} from '../agent/context-engine.js';
import { sanitizeForSpeech, type ToolExecutionStep } from '../agent/receipts.js';
import { buildTradePlanA2UISurface } from '../a2ui/a2ui-surfaces.builder.js';
import type { A2UISurfaceEnvelope } from '../a2ui/a2ui.types.js';
import {
  describeZkActionConversationalNoun,
  sanitizeUserFacingReply,
} from '../agent/user-error-sanitizer.js';
import {
  advanceSharedMemory,
  createInitialSharedMemory,
  summarizeSharedMemoryLineage,
  type ImmutableSharedMemoryState,
} from '../agent/shared-memory.js';
import type { ChatChartSpec } from '../visualization/echarts-diagram.types.js';
import type { NftArtStudioPayload } from '../nft/dicebear-catalog.js';
import {
  isFinancialAdviceRefusal,
  MarketResearchAgentService,
  type AgentProgressEvent,
  type MarketResearchReport,
} from '../market-research/market-research.service.js';
import {
  getUserVoicePersonaFromDb,
  getUserVoiceProfileFromDb,
  recordRecentChatTurnsInRam,
  saveUserVoicePersonaToDb,
  saveUserVoiceProfileToDb,
} from '../user_data.js';
import {
  getConfiguredGeminiApiKey,
  inspectGeminiEnvVars,
  normalizeEnvKeyValue,
} from './gemini-env.js';
import { getVoicePersonaCatalog } from './voice-persona.js';
import {
  sanitizeSinglePersonaText,
  stripInternalToolNames,
  stripPrematureCompletionClaims,
} from '../orchestrator/briefing.js';
import {
  OrchestratorService,
  type OrchestratorPushNotification,
} from '../orchestrator/orchestrator.service.js';
import { runWithServerConfirmedTransfer } from '../mcp/tools/transfer-coin.tool.js';
import {
  bindStellarDeviceOwnerForUser,
  bindStellarOwnerForUser,
} from '../stellar/stellar-vault.service.js';
import {
  bindStellarVaultForAuthenticatedUser,
  lookupCrossChainBindingForUser,
} from '../cross-chain/cross-chain-directory.js';
import { isValidStellarAccountId, isValidStellarContractId } from '../utils/constants.js';
import type { UserDecisionKind } from '../orchestrator/types.js';

export { getConfiguredGeminiApiKey, inspectGeminiEnvVars, stripPrematureCompletionClaims };

const DEFAULT_FALLBACK_LIVE_MODELS = [
  'gemini-2.5-flash-native-audio-preview-12-2025',
  'gemini-3.1-flash-live-preview',
  'gemini-2.5-flash-native-audio-preview-09-2025',
];

const MODEL_CACHE_TTL_MS = 10 * 60 * 1000;

export interface GeminiLiveTurnContent {
  role: 'user' | 'model';
  parts: Array<{ text: string }>;
}

export interface GeminiLiveSessionLike {
  sendRealtimeInput(params: {
    audio?: { data: string; mimeType: string };
    audioStreamEnd?: boolean;
    text?: string;
  }): void;
  sendClientContent?(params: {
    turns?: GeminiLiveTurnContent[];
    turnComplete?: boolean;
  }): void;
  sendToolResponse(params: {
    functionResponses: Array<{
      id?: string;
      name?: string;
      scheduling?: FunctionResponseScheduling;
      willContinue?: boolean;
      response: Record<string, unknown>;
    }>;
  }): void;
  close(): void;
}

const HISTORICAL_BALANCE_QUOTE_RE =
  /(?:\b(?:you\s+(?:currently\s+)?(?:have|hold)|your\s+(?:current\s+)?(?:wallet|vault|iwallet)?\s*balances?\s+(?:is|are)|balances?\s*[:\-])\b[^.!?]*\d+(?:,\d{3})*(?:\.\d+)?\s*(?:SUI|USDC|DBUSDC|DEEP|WAL|DBTC|[A-Z]{2,10})\b)/i;

const TX_CONFIRMATION_VERB_RE =
  /\b(?:sent|transferred|swapped|bought|sold|received|minted|launched|deposited|withdrew|swept|placed|canceled)\b/i;

function isHistoricalBalanceQuoteTurn(text: string): boolean {
  const clean = String(text || '').trim();
  if (!clean) return false;
  if (TX_CONFIRMATION_VERB_RE.test(clean)) return false;
  return HISTORICAL_BALANCE_QUOTE_RE.test(clean);
}

function extractBalanceSnapshotSymbols(text: string): string[] {
  const found = new Set<string>();
  const re =
    /\b\d+(?:,\d{3})*(?:\.\d+)?\s*(SUI|USDC|DBUSDC|USDT|DEEP|WAL|CETUS|LOFI|BTC|WBTC|LBTC|SBTC|ETH|WETH|BLUE|NAVX|NS|BUCK|SCA|BLUB|HIPPO|SEND|AFSUI|HASUI|VSUI|SOL|JUP|BONK|WIF|XLM|NEAR|[A-Z]{2,10})\b/g;
  for (const m of String(text || '').matchAll(re)) {
    const sym = String(m[1] || '').trim().toUpperCase();
    if (sym && !/^(?:AND|THE|FOR|USD|NGN|MIST|RAW|UNITS|TX|TXS)$/.test(sym)) {
      found.add(sym);
    }
  }
  return [...found].slice(0, 8);
}

/**
 * Formats recent SQL/Studio conversation history into clean alternating Gemini `user` / `model`
 * turns suitable for `session.sendClientContent({ turns, turnComplete: false })` upon connect,
 * giving Gemini Live native multi-turn recall of prior text and voice sessions while neutralizing
 * historical balance numbers so Gemini Live always calls `execute_iwallet_action` for live balances.
 */
export function buildGeminiLiveSeedTurns(
  history: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>,
  maxTurns = 16
): GeminiLiveTurnContent[] {
  if (!Array.isArray(history) || history.length === 0) return [];
  const merged: GeminiLiveTurnContent[] = [];

  for (const item of history.slice(-Math.max(2, maxTurns * 2))) {
    const raw = String(item?.content || '').trim();
    if (!raw) continue;
    const role: 'user' | 'model' = item.role === 'user' ? 'user' : 'model';
    const userSafeRaw = role === 'model' ? sanitizeUserFacingReply(raw) : raw;
    const rawSanitized = sanitizeForSpeech(userSafeRaw).slice(0, 420).trim();
    if (!rawSanitized) continue;
    let sanitized = rawSanitized;
    if (role === 'model' && isHistoricalBalanceQuoteTurn(rawSanitized)) {
      const syms = extractBalanceSnapshotSymbols(userSafeRaw);
      sanitized =
        syms.length > 0
          ? `[historical balance snapshot (tokens: ${syms.join(', ')}) — call execute_iwallet_action for live Sui balances]`
          : '[historical balance snapshot — call execute_iwallet_action for live Sui balances]';
    }
    const prev = merged[merged.length - 1];
    if (prev && prev.role === role) {
      prev.parts[0] = {
        text: `${prev.parts[0]?.text || ''} ${sanitized}`.trim().slice(0, 480),
      };
    } else {
      merged.push({
        role,
        parts: [{ text: sanitized }],
      });
    }
  }

  // Ensure seeded multi-turn history starts on a `user` turn for strict Gemini turn ordering
  while (merged.length > 0 && merged[0]?.role !== 'user') {
    merged.shift();
  }

  return merged.slice(-maxTurns);
}

export interface ClientSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

const WS_OPEN = 1;

export function getConfiguredGeminiVoiceName(): string {
  return (process.env.GEMINI_LIVE_VOICE || 'Aoede').trim() || 'Aoede';
}

export interface LiveVoiceStatusPayload {
  ok: true;
  available: boolean;
  reason: 'MISSING_GEMINI_API_KEY' | null;
  environment: string;
  commitSha: string | null;
  matchedEnvKeys: string[];
  voiceName: string;
  modelHint: string;
  catalog: ReturnType<typeof getVoicePersonaCatalog>;
}

/**
 * Builds the non-secret Gemini Live availability & runtime diagnostic payload
 * returned by `GET /api/live-voice/status`.
 */
export function buildLiveVoiceStatusPayload(params: {
  apiKey: string;
  explicitModel?: string;
  voiceName?: string;
  environment?: string;
  commitSha?: string | null;
  matchedEnvKeys?: string[];
}): LiveVoiceStatusPayload {
  const cleanKey = normalizeEnvKeyValue(params.apiKey);
  const explicitModel = (params.explicitModel || '').trim();
  const cleanSha = (params.commitSha || '').trim().slice(0, 7) || null;
  return {
    ok: true,
    available: Boolean(cleanKey),
    reason: cleanKey ? null : 'MISSING_GEMINI_API_KEY',
    environment: (params.environment || 'development').trim() || 'development',
    commitSha: cleanSha,
    matchedEnvKeys: Array.isArray(params.matchedEnvKeys) ? params.matchedEnvKeys : [],
    voiceName: (params.voiceName || '').trim() || 'Aoede',
    modelHint: explicitModel || DEFAULT_FALLBACK_LIVE_MODELS[0]!,
    catalog: getVoicePersonaCatalog(),
  };
}

/**
 * Strips Gemini Live native-audio leaked affective/emotion metadata tags
 * (e.g. `emotion_user calm`, `emotion_model disappointment`, or concatenated
 * `emotion_user calmemotion_model disappointment`) from transcript text.
 */
export function stripAffectiveEmotionMetadata(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(
      /(?:^|(?<=[\s\[])|(?<=[a-z]))emotion_(?:user|model)\s*[:=]?\s*[a-z_-]+?(?=emotion_(?:user|model)|[\s\].,!?;:]|$)/gi,
      ' '
    )
    .replace(/(?:^|(?<=[\s\[])|(?<=[a-z]))emotion_(?:user|model)\b\s*[:=]?/gi, ' ')
    .replace(/[ \t]{2,}/g, ' ');
}

/**
 * Strips non-Latin script ASR hallucinations (Arabic, Cyrillic, Devanagari, CJK, Hangul, etc.),
 * Gemini Live affective emotion metadata tags, and ASR non-speech markers (`<noise>`, `<silence>`,
 * `[inaudible]`, etc.) while preserving natural inter-word spacing on English transcript chunks.
 */
export function sanitizeEnglishTranscript(raw: string): string {
  if (!raw) return '';
  const hadLeadingSpace = /^\s/.test(raw);
  const hadTrailingSpace = /\s$/.test(raw);
  const withoutEmotionTags = stripAffectiveEmotionMetadata(raw);
  const withoutNoiseMarkers = withoutEmotionTags.replace(
    /[<\[]\s*(?:noise|silence|laughter|laugh|music|cough|applause|inaudible|unintelligible|sigh|snort|breath|breathing|background[_\s-]*noise|crosstalk)\s*[>\]]/gi,
    ' '
  );
  const cleaned = withoutNoiseMarkers.replace(
    /[^\u0009\u000A\u000D\u0020-\u007E\u00A0-\u024F\u2013-\u2026€£¥₦✓↗↙•]/g,
    ''
  );
  if (!/[A-Za-z0-9]/.test(cleaned)) {
    return '';
  }
  let out = cleaned.replace(/[ \t]{2,}/g, ' ').trim();
  if (hadLeadingSpace) out = ` ${out}`;
  if (hadTrailingSpace) out = `${out} `;
  return out;
}

function normalizeEchoCompareText(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function echoTokensMatch(candTok: string, outTok: string): boolean {
  if (candTok === outTok) return true;
  if (candTok.length >= 5 && outTok.length >= 5) {
    return outTok.includes(candTok) || candTok.includes(outTok);
  }
  return false;
}

function longestOrderedTokenMatch(candTokens: string[], outTokens: string[]): number {
  const m = candTokens.length;
  const n = outTokens.length;
  if (m === 0 || n === 0) return 0;
  // Cap comparison window for tiny O(m*n) cost even on long replies
  const cappedCand = m > 48 ? candTokens.slice(-48) : candTokens;
  const cappedOut = n > 120 ? outTokens.slice(-120) : outTokens;
  const prev = new Uint16Array(cappedOut.length + 1);
  const curr = new Uint16Array(cappedOut.length + 1);
  for (let i = 1; i <= cappedCand.length; i++) {
    const cTok = cappedCand[i - 1]!;
    for (let j = 1; j <= cappedOut.length; j++) {
      if (echoTokensMatch(cTok, cappedOut[j - 1]!)) {
        curr[j] = prev[j - 1]! + 1;
      } else {
        curr[j] = prev[j]! >= curr[j - 1]! ? prev[j]! : curr[j - 1]!;
      }
    }
    prev.set(curr);
    curr.fill(0);
  }
  return prev[cappedOut.length]!;
}

/**
 * Detects when an incoming Gemini Live `inputTranscription` / `interimInputTranscription`
 * is an acoustic echo of the AI's own current or recently spoken `outputTranscription`.
 * Uses exact phrase containment plus order-preserving LCS matching (since acoustic echo
 * strictly preserves spoken word order) while preserving short confirmations ("yes", "no")
 * and paraphrased user/AI replies.
 */
export function isLikelySelfEchoTranscript(
  candidate: string,
  recentAiOutputs: ReadonlyArray<string>
): boolean {
  const normCand = normalizeEchoCompareText(candidate);
  if (!normCand || normCand.length < 14) return false;
  const candTokens = normCand.split(' ').filter(Boolean);
  if (candTokens.length < 3) return false;

  for (const rawOut of recentAiOutputs) {
    const normOut = normalizeEchoCompareText(rawOut);
    if (!normOut) continue;
    const outTokens = normOut.split(' ').filter(Boolean);
    if (outTokens.length < 3) continue;

    // 1. Exact contiguous phrase containment (>= 3 words and >= 14 chars)
    if (normOut.includes(normCand)) {
      return true;
    }

    // 2. Order-preserving LCS token overlap (>= 4 words, >= 78% tokens in matching order)
    if (candTokens.length >= 4) {
      const lcsLen = longestOrderedTokenMatch(candTokens, outTokens);
      if (lcsLen / Math.min(candTokens.length, 48) >= 0.78) {
        return true;
      }
    }
  }

  return false;
}

const STALLED_PROCESSING_PROMISE_RE =
  /\b(?:please\s+be\s+patient(?:\s+as\s+i\s+process(?:\s+the\s+data)?)?|processing\s+(?:the|your)\s+(?:data|request)|one\s+moment(?:\s+please)?|hold\s+on(?:\s+a\s+moment)?|give\s+me\s+a\s+(?:second|moment)|let\s+me\s+(?:try\s+)?(?:look\s+into|check|analyze|process|pull\s+up|bring\s+up|open(?:ing)?|reopen(?:ing)?|launch(?:ing)?|show(?:ing)?|display(?:ing)?|call(?:ing)?)|i(?:'ll|\s+will)\s+(?:try\s+(?:to\s+)?)?(?:check|analyze|look|process|gather|open|reopen|show|display|launch|pull\s+up|bring\s+up|call)|working\s+on\s+(?:that|it|your\s+request))\b/i;

const STALLED_UI_OPEN_PROMISE_RE =
  /\b(?:i(?:'m|\s+am)\s+(?:now\s+)?(?:opening|reopening|calling|launching|showing|displaying|pulling\s+up|bringing\s+up|loading)\b[^.?!]{0,110}\b(?:nft|collection|chooser|studio|marketplace|launchpad|picker|screen|card|display|panel|interface|browser|chart|history|it)\b|(?:opening|reopening|calling|launching|pulling\s+up)\s+(?:the\s+|your\s+)?(?:interactive\s+)?(?:nft|collection\s+chooser|mint(?:ing)?\s+studio|art\s+studio|marketplace|launchpad|picture\s+picker|browser)\b|i(?:'m|\s+am)\s+(?:now\s+)?(?:checking|performing|setting\s+up|auditing|scanning|scouting|running|executing|preparing)\b[^.?!]{0,110}\b(?:price|swap|quote|trade|token|sol|solana|jup|bonk|wif|sui|pool|vault|treasury|audit|guard)\b|(?:have\s+been|has\s+been|are\s+now|is\s+now)\s+(?:presented|shown|displayed|ready)\s+on\s+(?:your\s+)?(?:screen|ui)\b|please\s+confirm\s+on\s+the\s+(?:ui|screen)\b)/i;

const SPOKEN_DIGIT_WORDS: Record<string, string> = {
  zero: '0',
  one: '1',
  two: '2',
  three: '3',
  four: '4',
  five: '5',
  six: '6',
  seven: '7',
  eight: '8',
  nine: '9',
  ten: '10',
};

/**
 * Repairs Gemini Live ASR sub-word space fragmentation and spoken tickers/handles in
 * multi-chain finance utterances (e.g. "I want to send one X L M to test two." ->
 * "I want to send 1 XLM to test2.", "send 1xlm to @test2" -> "send 1 XLM to @test2",
 * "Che ck pri ce for swa pping one sou l to J P with 8 bad quote." ->
 * "check price for swapping 1 SOL to JUP with 8% bad quote.") so voice and text
 * route identically through `classifyTurnDomains` and multi-chain specialists.
 */
export function normalizeVoiceAsrTranscript(raw?: string | null): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  let out = s
    .replace(/\bwal\s+let\b/gi, 'wallet')
    .replace(
      /\b(?:form|from)\s+(my|the)\s+wallet\b(?=\s+(?:with|from|using|via|on|in)\b)/gi,
      'fund $1 wallet'
    )
    .replace(/\b(?:et\s*here\s*um|ether\s+eum|ether\s+ium)\b/gi, 'Ethereum')
    .replace(/\bb\s+n\s+b\b/gi, 'BNB')
    .replace(/\bc\s*ard\s*ano\b/gi, 'Cardano')
    .replace(/\bse\s+nd\b/gi, 'send')
    .replace(/\bup\s+da\s+te\b/gi, 'update')
    .replace(/\bup\s+date\b/gi, 'update')
    .replace(/\b(?:to\s+ken|too\s+k\s*in|too\s+ken)\b/gi, 'token')
    .replace(/\b(?:to\s+kens|too\s+k\s*ins|too\s+kens)\b/gi, 'tokens')
    .replace(/\bbud\s+get\b/gi, 'budget')
    .replace(/\bli\s+mit\b/gi, 'limit')
    .replace(/\bpass\s+key\b/gi, 'passkey')
    .replace(/\bap\s+prove\b/gi, 'approve')
    .replace(/\bple\s+ase\b/gi, 'please')
    .replace(/\bto\s+ge\s+ther\b/gi, 'together')
    .replace(/\bevery\s+thing\b/gi, 'everything')
    .replace(/\b(?:lo\s+fi|low\s+fi|lo\s+fee|low\s+fight|lo\s+fight|low\s+fy|lo\s+fy|lo\s+af(?:\s+fl\s*es)?|lit\s*tle\s+fi\s*ve|low\s+five)\b/gi, 'LOFI')
    .replace(/\bLOFI\s+loo\s*king\b/gi, 'LOFI token')
    .replace(/\bad\s+dress\b/gi, 'address')
    .replace(/\b(?:bit\s+coin|bi\s+t\s*coin)\b/gi, 'BTC')
    .replace(/\bequi\s*vale\s*nt\b/gi, 'equivalent')
    .replace(/\bwha\s+tever\b/gi, 'whatever')
    .replace(/\bche\s+ck\b/gi, 'check')
    .replace(/\bpri\s+ce\b/gi, 'price')
    .replace(/\bsani\s+ty\b/gi, 'sanity')
    .replace(/\bde\s+vi\s*ation\b/gi, 'deviation')
    .replace(/\bdu\s+e\b/gi, 'due')
    .replace(/\bdi\s*lige\s*nce\b/gi, 'diligence')
    .replace(/\bme\s+mo\b/gi, 'memo')
    .replace(/\bli\s+quid\s*ity\b/gi, 'liquidity')
    .replace(/\bho\s+lder\b/gi, 'holder')
    .replace(/\bse\s+curity\b/gi, 'security')
    .replace(/\bcompa\s*rab\s*les\b/gi, 'comparables')
    .replace(/\bswa\s+pp?ing\b/gi, 'swapping')
    .replace(/\bswa\s+p\b/gi, 'swap')
    .replace(/\bcon\s+ver\s*t\b/gi, 'convert')
    .replace(/\bqu\s+ote\b/gi, 'quote')
    .replace(/\bbad\s+(?:co\s*at|quo\s*te|code)\b/gi, 'bad quote')
    .replace(/\bau\s+dit\b/gi, 'audit')
    .replace(/\bcoin\s+gecko\b/gi, 'CoinGecko')
    .replace(/\bmega\s+filter\b/gi, 'megafilter')
    .replace(/\bsol\s+ana\b/gi, 'Solana')
    .replace(/\bste\s+llar\b/gi, 'Stellar')
    .replace(/\b(?:on\s+ramp|un\s*ramp|arm\s+ramp|on\s+r\s*amp)\b/gi, 'onramp')
    .replace(/\b(?:on\s+ramping|un\s*ramping)\b/gi, 'onramping')
    .replace(/\b(?:off\s+ramp|of\s+ramp)\b/gi, 'offramp')
    .replace(/\b(?:nai\s+ra|ny\s*ra|nira|nair\s+a)\b/gi, 'naira')
    .replace(/\bnair(?=\s+(?:bank\s+)?(?:account|transfer|deposit|onramp|cash)\b)/gi, 'naira')
    .replace(/\bn\s+g\s+n\b/gi, 'NGN')
    .replace(/\b(?:nu\s+ban|new\s+ban)\b/gi, 'NUBAN')
    .replace(/\b(\d+(?:\.\d+)?)\s*k\s+(?=naira\b|ngn\b)/gi, (_m, n: string) => `${Math.round(Number(n) * 1000)} `)
    .replace(
      /\b(one|two|three|four|five|six|seven|eight|nine|ten)\s+thousand\s+(?=naira\b|ngn\b)/gi,
      (_m, w: string) => `${Number(SPOKEN_DIGIT_WORDS[w.toLowerCase()] ?? w) * 1000} `
    )
    .replace(
      /\b(one|two|three|four|five|six|seven|eight|nine|ten)\s+hundred\s+(?=naira\b|ngn\b)/gi,
      (_m, w: string) => `${Number(SPOKEN_DIGIT_WORDS[w.toLowerCase()] ?? w) * 100} `
    )
    .replace(/\b(?:x\s+l\s+m|ex\s+el\s+em|x\s+lm|xl\s+m)\b/gi, 'XLM')
    .replace(/\bac\s+count\b/gi, 'account')
    .replace(/\bpro\s+vide\b/gi, 'provide')
    .replace(/\bju\s+st\b/gi, 'just')
    .replace(
      /(?<=\b(?:my|the|stellar|xlm|sui|ex\s+cellen\s*t|ex\s*cellent)\s+)(?:vo\s+tes?|vo\s+lt|va\s+ult)\b/gi,
      'vault'
    )
    .replace(/\b(?:ex\s+cellen\s*t|ex\s*cellent)\s+(?=account\b|wallet\b|vault\b|address\b)/gi, 'XLM ')
    .replace(/\b(?:u\s+s\s+d\s+c|u\s*s\s*d\s+see|usd\s+c|you\s+s\s+d\s+c)\b/gi, 'USDC')
    .replace(/\bu\s+s\s+d\s+t\b/gi, 'USDT')
    .replace(/\bs\s+u\s+i\b/gi, 'SUI')
    .replace(/\bs\s+o\s+l\b/gi, 'SOL')
    .replace(/\bb\s+t\s+c\b/gi, 'BTC')
    .replace(/\be\s+t\s+h\b/gi, 'ETH')
    .replace(/\b(?:sle\s*eve|su\s+i|soo\s*ee|swee?t)\s+(?=balances?|wallet|vault|price|swap|tokens?)\b/gi, 'SUI ')
    // Repair split-digit ASR fragments ("2 00" -> "200", "5 00" -> "500", "1 000" -> "1000") even at start of a split voice bubble
    .replace(
      /\b([1-9]\d{0,2})\s+(00|000)\b(?!\s*bad\s+quote\b)/gi,
      (_m, head: string, zeros: string) => `${head}${zeros}`
    )
    .replace(
      /\b(?:two|to|in\s+to|into)\s+(?:years?\s+you\s+see|you\s+s\s+d\s+c|usd\s+see|u\s+s\s+d\s+see)\b/gi,
      'to USDC'
    )
    // Split compact `<amount><ticker>` tokens like "1xlm" -> "1 XLM", "2.5sui" -> "2.5 SUI", "200lofi" -> "200 LOFI"
    .replace(
      /\b(\d+(?:\.\d+)?)(xlm|sui|sol|usdc|usdt|btc|eth|jup|bonk|wif|deep|wal|lofi|blue|cetus|navx|blub)\b/gi,
      (_m, amt: string, sym: string) => `${amt} ${sym.toUpperCase()}`
    )
    // Spoken decimals before crypto symbols ("one point five XLM" -> "1.5 XLM")
    .replace(
      /\b(zero|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:point|dot)\s+(zero|one|two|three|four|five|six|seven|eight|nine)\s+(?=sou\s*ls?\b|sols?\b|sui\b|xlm\b|lumens?\b|usdc\b|usdt\b|jup\b|btc\b|eth\b|deep\b|wal\b)/gi,
      (_m, whole: string, frac: string) =>
        `${SPOKEN_DIGIT_WORDS[whole.toLowerCase()] ?? whole}.${SPOKEN_DIGIT_WORDS[frac.toLowerCase()] ?? frac} `
    )
    // Spoken integer words before crypto/fiat symbols ("one XLM" -> "1 XLM", "one USDC" -> "1 USDC", "five dollars" -> "5 dollars")
    .replace(
      /\b(one|two|three|four|five|six|seven|eight|nine|ten)\s+(?=sou\s*ls?\b|sols?\b|sui\b|xlm\b|lumens?\b|usdc\b|usdt\b|usd\b|dollars?\b|jup\b|btc\b|eth\b|deep\b|wal\b)/gi,
      (_m, word: string) => `${SPOKEN_DIGIT_WORDS[word.toLowerCase()] ?? word} `
    )
    .replace(/\bsou\s+ls?\b/gi, 'SOL')
    .replace(/\bso\s+ls?\b/gi, 'SOL')
    .replace(/\bju\s+p\b/gi, 'JUP')
    .replace(/\bjito\s+sol\b/gi, 'JitoSOL')
    .replace(/\bbo\s+nk\b/gi, 'BONK')
    .replace(/\bbun\s+k\b/gi, 'BONK')
    .replace(/\bwi\s+f\b/gi, 'WIF');

  // Normalize spoken numbered platform handles in transfer utterances ("to test two" -> "to test2")
  if (/\b(?:send|transfer|pay|tip|wire)\b/i.test(out)) {
    out = out.replace(
      /\b(to|for)\s+(@?[a-z][a-z0-9_-]{1,24})\s+(zero|one|two|three|four|five|six|seven|eight|nine)\b(?=\s*(?:[.,!?]|$|on\s+|via\s+|using\s+|from\s+|with\s+))/gi,
      (_m, prep: string, handle: string, digitWord: string) => {
        const lowerHandle = handle.toLowerCase();
        // Never collapse English prepositions/articles/amounts ("to my one", "to the two")
        if (
          /^(?:my|the|our|your|his|her|their|this|that|a|an|wallet|vault|account|address|stellar|sui|solana)$/.test(
            lowerHandle
          )
        ) {
          return _m;
        }
        return `${prep} ${handle}${SPOKEN_DIGIT_WORDS[digitWord.toLowerCase()] ?? digitWord}`;
      }
    );
  }

  // Normalize "J P" / "juice" -> "JUP", "soul(s)" -> "SOL", "bunk" -> "BONK", and ASR % splits in Solana/swap context
  if (/\b(?:sol|solana|swap|swapping|price|sanity|quote|audit|coingecko|rug|pool|jup|bonk|wif|jitosol|devnet|vault|due\s*diligence|memo)\b/i.test(out)) {
    out = out.replace(/\bsouls?\b/gi, 'SOL');
    out = out.replace(/\bbunk\b/gi, 'BONK');
    out = out.replace(/\bj\s+p\b/gi, 'JUP');
    out = out.replace(/\bju\s*ice\b/gi, 'JUP');
    // Speech ASR sometimes splits "6%" into "6 0" before "bad quote"
    out = out.replace(/\b([1-9])\s+0\s+(?=bad\s+quote\b)/gi, '$1% ');
    out = out.replace(/\b(\d+(?:\.\d+)?)\s+(?=bad\s+quote\b)/gi, '$1% ');
    out = out.replace(/\b(?:mar\s*ks?|max)\s+(\d+(?:\.\d+)?)\s*%?\s*(?=deviation\b|slippage\b)/gi, 'max $1% ');
  }
  return out.replace(/\s+/g, ' ').trim();
}

/**
 * Detects spoken filler/processing-promise OR hallucinated UI-opening replies where Gemini Live
 * stalled and closed `turnComplete` without actually emitting a worker `toolCall`.
 */
export function isStalledProcessingPromise(text?: string | null): boolean {
  const clean = String(text || '').trim();
  if (!clean) return false;
  if (clean.length <= 380 && STALLED_UI_OPEN_PROMISE_RE.test(clean)) return true;
  if (clean.length > 260) return false;
  return STALLED_PROCESSING_PROMISE_RE.test(clean);
}

/**
 * When Gemini Live claims it is opening an interactive UI (e.g. "Let me try opening it again.
 * I'm calling the interactive NFT collection chooser and minting studio now.") in response to a
 * user complaint like "I don't see it" or "nothing opened", resolves an actionable recovery prompt
 * so the backend worker actually opens the intended A2UI surface instead of forwarding "I don't see it".
 */
export function resolveStalledRecoveryPrompt(
  userText: string,
  agentText: string,
  recentHistory: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>,
  selectedNftArtwork?: SelectedNftArtworkPayload | null
): string {
  const cleanUser = normalizeVoiceAsrTranscript(userText);
  const cleanAgent = String(agentText || '').trim();
  if (
    cleanUser &&
    (matchesDeterministicFastPath(cleanUser, selectedNftArtwork) ||
      isPlatformBuyDiscoveryQuery(cleanUser) ||
      EXPLICIT_LIVE_ACTION_REQUEST_RE.test(cleanUser))
  ) {
    return cleanUser;
  }

  // Look back across the last few user turns for the most recent actionable NFT / marketplace / Solana prompt
  for (let i = recentHistory.length - 1; i >= Math.max(0, recentHistory.length - 10); i -= 1) {
    const entry = recentHistory[i];
    if (!entry || entry.role !== 'user') continue;
    const candidate = normalizeVoiceAsrTranscript(entry.content);
    if (!candidate) continue;
    if (
      parseBrowseNftMarketplaceFastPath(candidate) ||
      parseOpenNftArtStudioFastPath(candidate, selectedNftArtwork) ||
      isPlatformBuyDiscoveryQuery(candidate) ||
      EXPLICIT_LIVE_ACTION_REQUEST_RE.test(candidate)
    ) {
      return candidate;
    }
  }

  const agentSwapMatch = cleanAgent.match(
    /\b(?:swap(?:ping)?|quote|price(?:\s+sanity)?)\b[^.?!]{0,45}\b(\d+(?:\.\d+)?)\s+(sol|jup|bonk|wif|usdc|ray|orca|jto)\s+(?:to|for|into)\s+(sol|jup|bonk|wif|usdc|ray|orca|jto)\b/i
  );
  if (agentSwapMatch) {
    const pctMatch = cleanAgent.match(/\b(\d+(?:\.\d+)?)\s*%\s*(?:bad\s+quote|slippage|deviation)?/i);
    const badQuoteSuffix = pctMatch ? ` with ${pctMatch[1]}% bad quote` : '';
    return `Check price sanity for swapping ${agentSwapMatch[1]} ${agentSwapMatch[2]!.toUpperCase()} to ${agentSwapMatch[3]!.toUpperCase()}${badQuoteSuffix}`;
  }
  if (/\b(?:marketplace|for\s+sale|buy|listings?|available\s+collections?)\b/i.test(cleanAgent)) {
    return 'browse NFT marketplace';
  }
  if (/\b(?:collection\s+chooser|mint(?:ing)?\s+studio|art\s+studio|picture\s+picker|nft)\b/i.test(cleanAgent)) {
    return 'mint an NFT';
  }
  return cleanUser;
}

/**
 * Detects when Gemini Live closed a direct wallet balance voice turn WITHOUT invoking
 * `execute_iwallet_action` (e.g. answering from stale history or hallucinated numbers).
 * Forces live on-chain balance recovery and blocks persisting the unverified reply.
 */
export function isUnverifiedBalanceVoiceTurn(
  userText?: string | null,
  agentText?: string | null
): boolean {
  const cleanUser = normalizeVoiceAsrTranscript(userText);
  if (!cleanUser) return false;
  if (isDirectWalletBalanceQuery(cleanUser)) return true;
  const cleanAgent = String(agentText || '').trim();
  if (
    cleanAgent &&
    /\bbalances?\b/i.test(cleanUser) &&
    /\b(?:can'?t|cannot|unable\s+to|couldn'?t)\s+(?:get|fetch|check|retrieve)\b[^.?!]{0,60}\b(?:sui|wallet|vault|live)\s+balance\b/i.test(
      cleanAgent
    )
  ) {
    return true;
  }
  return false;
}

const EXPLICIT_LIVE_ACTION_REQUEST_RE =
  /(?:\b(?:on[- ]?ramp(?:ing)?|off[- ]?ramp(?:ing)?|cash\s*out|nuban|linq|nigerian\s+bank|bank\s+transfer|opay|o\s*pay|palmpay|kuda|moniepoint|gtbank|gt\s*bank|gtb|uba|zenith\s*bank|access\s*bank|first\s*bank|fcmb|wema\s*bank|stanbic|fidelity\s*bank)\b|\b(?:deposit|fund|top\s*up|add|load|withdraw|cash\s*out|send|pay|buy)\b[^.?!]{0,55}\b(?:naira|ngn|₦|bank\s+account|bank\s+transfer|my\s+bank|nuban)\b|\b(?:mint|launch|deploy)\b[^.?!]{0,45}\b(?:nfts?|collections?|drops?|tickets?|pass(?:es)?|badges?|pfps?|coins?|tokens?|meme\s*coins?)\b|\b(?:adjust|update|raise|increase|bump|lower|decrease|reduce|change|set|reset|renew|edit|modify|lift|unlock)\b[^.?!]{0,55}\b(?:(?:my|the)\s+)?(?:[a-z0-9$]{2,12}\s+)?(?:spending\s+)?(?:budget|cap|limit(?!\s+order\b)|policy)\b|\b(?:open|reopen|show|display|pull\s+up|bring\s+up|check|browse|view|list|inspect|manage)\b[^.?!]{0,45}\b(?:my\s+)?(?:kiosk|nfts?|nft\s+(?:marketplace|collections?|studio)|collection\s+chooser|mint(?:ing)?\s+studio|art\s*studio|marketplace|launchpad|deepbook|open\s+orders?|order\s*book|yield|perps?|perp\s+positions?|perpetuals?|prediction\s+markets?|polymarket|bets?|betting|wagers?|odds|funding\s+rates?|breaking\s+news|headlines?|allowlist|whitelist|spending\s+(?:cap|limit|budget)|budget\s+(?:cap|limit)|policy|bulk\s+payout|payout\s+list|deposit\s+address|wallet\s+address|price\s*(?:sanity|guard|check)?|spread\s+tolerance|max\s+(?:price\s+)?deviation|solana\s+(?:vault|treasury|pools?|balance)|stellar\s+(?:vault|balance|history|alerts?|pools?)|xlm\s+(?:vault|balance|price|market)|near\s*intents?|watch\s*list|watchers?|monitoring\s+list|alerts?)\b|\b(?:polymarket|prediction\s+markets?|on[- ]?chain\s+bets?|best\s+bets?|top\s+bets?|place\s+(?:a\s+)?bet|bet\s+\$?\d+|open\s+(?:a\s+)?(?:\d+x\s+)?(?:long|short)\s+(?:perp|position)|funding\s*rates?|kelly\s+(?:stake|sizing)|breaking\s+(?:crypto\s+)?(?:news|headlines?))\b|\b(?:show|render|draw|plot|graph|display|build|make|create|generate|open|visuali[sz]e)\b[^.?!]{0,55}\b(?:charts?|diagrams?|visuali[sz]ations?|candlesticks?|candles?|ohlcv?|graphs?|plots?|pie\s*chart|donut|doughnut|rose\s*chart|bar\s*chart|histogram|waterfall|scatter|bubble|beeswarm|radar|spider|boxplot|box\s*plot|heatmap|heat\s*map|calendar\s*(?:heatmap|activity)|treemap|tree\s*map|sunburst|tree\s*diagram|sankey|chord|funnel|gauge|meter|pictorial|theme\s*river|streamgraph|matrix|breakdown|allocation)\b|\b(?:predict|forecast|analy[sz]e|scan|audit|scout)\b[^.?!]{0,45}\b(?:sui|solana|sol|stellar|xlm|lumens?|soroban|jup|bonk|wif|popcat|jitosol|orca|raydium|coingecko|megafilter|pools?|market|deep|wal|usdc|btc|bitcoin|eth|ethereum|xrp|bnb|doge|global\s+crypto|dominance|tokens?|polymarket|bets?|odds|perps?|\$[a-z]{2,10}|[1-9A-HJ-NP-Za-km-z]{32,44}|[GC][A-Z2-7]{55})\b|\b(?:coingecko\s+mcp|btc\s+dominance|global\s+(?:crypto|market)\s*(?:cap|dominance)?|trending\s+coins?|near\s*intents?|1\s*click|cross[- ]?chain\s+(?:swap|bridge|transfer))\b|\b(?:coingecko|megafilter|rug\s*(?:risk|shield)|price\s*sanity|price\s*guard|guarded\s+swap|spread\s+tolerance|max\s+(?:price\s+|swap\s+)?(?:deviation|spread)|bad\s*quote|pool\s*scout|due\s*diligence|same[- ]?category\s+comparables?|holder\s+concentration|token[- ]?2022|my\s+(?:solana|sol|stellar|xlm)\s+(?:balance|vault|limit)|watch\s*list|watchers?|squads|rebalance\s+proposal)\b|\b(?:stop|pause|resume|disable|enable|turn\s+off|turn\s+on)\s+(?:all\s+)?(?:background\s+)?(?:watchers?|watching|monitoring)\b|\b(?:remove|delete|drop|take|unwatch|add|put)\s+[a-z0-9$,\s]{1,40}\s+(?:from|off|to|on|in)\s+(?:my\s+|the\s+)?(?:watch\s*list|watcher|monitoring|alerts?)\b|\bwhy\s+did\s+[a-z0-9]{2,12}\s+move\b|\b(?:send|transfer|pay|tip|wire|withdraw|swap|swapping|convert|exchange|bridge|bridging|buy|sell|purchase|list|delist|reprice|burn|lock|stake|deposit|stage|consolidate|sweep|cancel|redeem|claim)\b[^.?!]{0,55}\b(?:\d+(?:\.\d+)?\s*(?:sui|sol|xlm|lumens?|stellar|jup|bonk|wif|jitosol|usdc|dbusdc|deep|wal|eth|btc|near|\$[a-z]{2,10})|xlm|lumens?|@[a-z0-9_-]{2,}|[a-z0-9-]{2,}\.(?:iwallet\.)?sui|0x[a-f0-9]{10,}|[GC][A-Z2-7]{55}|my\s+(?:received\s+coins?|coins?|orders?|kiosk|nft|nfts?|profits?|winnings?|rewards?)|limit\s+order|market\s+order|in\s+(?:my\s+)?kiosk|from\s+(?:my\s+)?kiosk|all\s+(?:my\s+)?(?:received|sui|usdc|xlm|orders))\b|\b(?:bulk\s*(?:pay|payout|transfer|send)|payroll|split\s+\d+(?:\.\d+)?\s*[a-z$]*\s+(?:between|among|across)|pay\s+(?:my\s+)?(?:payout\s+list|team|everyone\s+on\s+my\s+list))\b|\b(?:schedule|scheduled|scheduling|reschedule|monthly\s+(?:bill|payment|rent|allowance|payroll|swap|buy)|weekly\s+(?:bill|payment|allowance|payroll|swap|buy)|daily\s+(?:bill|payment|allowance|swap|buy)|recurring\s+(?:bill|payment|transfer|transaction|swap|allowance|payroll)|auto[- ]?draft|draft\s+funds|my\s+(?:bills?|promises?|debts?|allowances?|to[- ]?get(?:\s+list)?|reminders?|scheduled\s+(?:payments?|transfers?|transactions?|bills?)|schedules?)|when\s+money\s+(?:enters|drops|lands|comes\s+in)|remind\s+me\s+to|don'?t\s+let\s+me\s+forget\s+to|so\s+i\s+don'?t\s+forget\s+to|set\s+(?:a\s+|an\s+)?reminder|add\s+(?:a\s+|an\s+)?reminder|owe\s+@?[a-z0-9_-]+|to[- ]?get\s+list|(?:pause|resume|cancel|delete|settle|edit|update)\s+(?:my\s+|the\s+)?(?:scheduled\s+)?(?:payment|transaction|reminder|bill|allowance|promise|debt|schedule))\b|\b(?:send|transfer|pay|tip|wire|swap|convert|bridge|buy|sell|stake|unstake|claim|withdraw|cash\s*out|off[- ]?ramp|on[- ]?ramp|deposit|fund|mint|close|repay)\b[^.?!]{0,90}\b(?:tomorrow|tonight|next\s+(?:week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|every\s+(?:day|week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|on\s+the\s+\d{1,2}(?:st|nd|rd|th)|in\s+\d+\s*(?:minute|minutes|min|mins|hour|hours|hr|hrs|day|days|week|weeks))\b|\b(?:switch|change|set|use|tighten|loosen)\b[^.?!]{0,35}\b(?:your\s+)?(?:voice|accent|diction|persona|spread\s+tolerance|price\s*guard|max\s+(?:price\s+|swap\s+)?(?:deviation|spread))\b)/i;

/**
 * Returns true when `text` matches any zero-LLM deterministic screen/read fast path shared
 * with text `/api/chat` (balances, NFT Marketplace Browser, NFT Studio / Collection Chooser,
 * live SUI price, history, DeepBook).
 */
export function matchesDeterministicFastPath(
  text?: string | null,
  selectedNftArtwork?: SelectedNftArtworkPayload | null
): boolean {
  const clean = String(text || '').trim();
  if (!clean) return false;
  return Boolean(
    isDirectWalletBalanceQuery(clean) ||
      parseBrowseNftMarketplaceFastPath(clean) ||
      parseOpenNftArtStudioFastPath(clean, selectedNftArtwork) ||
      parsePureSuiPriceFastPath(clean) ||
      parsePureHistoryFastPath(clean) ||
      parsePureDeepBookReadFastPath(clean)
  );
}

/**
 * Detects when Gemini Live replied conversationally with text/audio ONLY instead of calling
 * `execute_iwallet_action` on an actionable iWallet / NFT / mint / chart / DeFi / transfer turn.
 * Guarantees Gemini Live renders the exact same interactive screen UI and executes the exact
 * same flow as text `/api/chat` without degrading into plain-text Q&A.
 */
export function isSkippedActionableLiveVoiceTurn(
  userText?: string | null,
  agentText?: string | null,
  selectedNftArtwork?: SelectedNftArtworkPayload | null,
  opts?: {
    hasPendingConfirmation?: boolean;
    recentHistory?: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>;
  }
): boolean {
  const cleanUser = normalizeVoiceAsrTranscript(userText);
  if (!cleanUser) return false;
  const cleanAgent = String(agentText || '').trim();
  const turnDomains = classifyTurnDomains(cleanUser, opts?.recentHistory);
  if (turnDomains.has('naira_onramp')) {
    const hasOnrampAmount =
      /(?:₦|\$|ngn|naira|usdc|xlm|usd|dollars?)\s*\d|\d[\d,.]*(?:\s*k)?\s*(?:ngn|naira|usdc|xlm|usd|dollars?)|(?:one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|fifty|hundred|thousand)\s+(?:thousand\s+)?(?:ngn|naira|usdc|xlm|usd|dollars?)/i.test(
        cleanUser
      );
    const isQuoteOrStatus =
      /\b(?:rate|quote|status|sta\s*tus|check|track|pending|history|orders?|update)\b/i.test(
        cleanUser
      );
    const agentAskedCleanClarification =
      Boolean(cleanAgent) &&
      (cleanAgent.includes('?') ||
        /\b(?:how\s+much|which\s+vault|sui\s+or\s+stellar|would\s+you\s+like)\b/i.test(cleanAgent)) &&
      /\b(?:how\s+much|amount|sui|stellar|vault|naira)\b/i.test(cleanAgent) &&
      !/\b(?:restricted|cannot|can'?t|unable|don'?t\s+(?:have\s+access|support)|not\s+supported|unsupported|generating|creating|created|account\s+number|nuban\s+\d)\b/i.test(
        cleanAgent
      );
    if (!hasOnrampAmount && !isQuoteOrStatus && agentAskedCleanClarification) {
      return false;
    }
    return true;
  }
  if (turnDomains.has('naira_offramp')) {
    return true;
  }
  if (turnDomains.has('policy_budget')) {
    return true;
  }
  if (
    cleanAgent &&
    /\b(?:unable\s+to\s+access\s+(?:the\s+|your\s+)?passkey|cannot\s+access\s+(?:the\s+|your\s+)?passkey|can'?t\s+access\s+(?:the\s+|your\s+)?passkey|(?:update|adjust|change|set)\s+the\s+[^.?!]{0,55}(?:spending\s+budget|budget\s+cap|spending\s+limit)[^.?!]{0,55}(?:profile|settings)\s+manually)\b/i.test(
      cleanAgent
    )
  ) {
    return true;
  }
  if (
    turnDomains.has('near_intents') &&
    isCrossChainClarificationFollowup(cleanUser, opts?.recentHistory) &&
    !detectCrossChainFundingClarification(cleanUser, opts?.recentHistory)
  ) {
    return true;
  }
  if (
    cleanAgent &&
    /\b(?:proceeding\s+with|initiating|initiated|processing|executing|creating|generating)\s+(?:the\s+|your\s+)?(?:off[- ]?ramp|on[- ]?ramp|cash[- ]?out|bank\s+(?:payout|transfer)|virtual\s+account|withdrawal)\b/i.test(
      cleanAgent
    )
  ) {
    return true;
  }
  if (
    cleanAgent &&
    /\b(?:checking\s+the\s+(?:latest\s+)?status|transaction\s+is\s+still\s+in\s+progress|should\s+be\s+confirmed\s+shortly|still\s+processing)\b/i.test(
      cleanAgent
    )
  ) {
    return true;
  }
  if (
    /\b(?:update|status|sta\s*tus|confirmed|landed|arrived|gone\s+through)\b[^.?!]{0,35}\b(?:transaction|payout|cash[- ]?out|off[- ]?ramp|on[- ]?ramp|transfer|order)\b|\b(?:what(?:'s|\s+is|\s+was)|check)\s+(?:the\s+)?(?:update|status|sta\s*tus)\b/i.test(
      cleanUser
    )
  ) {
    return true;
  }
  if (
    cleanAgent &&
    (turnDomains.has('stellar_rail') ||
      turnDomains.has('near_intents') ||
      turnDomains.has('naira_onramp') ||
      turnDomains.has('naira_offramp')) &&
    /\b(?:restricted|cannot\s+(?:check|perform|access|analyze|send|transfer|swap|bridge|support)|can'?t\s+(?:check|perform|access|analyze|send|transfer|swap|bridge|support)|unable\s+to\s+(?:send|transfer|swap|bridge)|don'?t\s+(?:have\s+access|support)|not\s+supported|unsupported)\b/i.test(
      cleanAgent
    )
  ) {
    return true;
  }
  if (matchesDeterministicFastPath(cleanUser, selectedNftArtwork) || isPlatformBuyDiscoveryQuery(cleanUser)) {
    return true;
  }
  if (
    opts?.hasPendingConfirmation &&
    /^\s*(?:yes|yeah|yep|yup|confirm|go\s+ahead|do\s+it|send\s+it|proceed|no|nope|cancel|stop)\b/i.test(
      cleanUser
    )
  ) {
    return true;
  }
  // Catch elliptical swap/convert follow-ups right after a recent swap/token mention (e.g.
  // "swap 200 of that token to USDC", "convert 200 to USDC", "200 to USDC") when Gemini Live
  // answers verbally instead of calling `execute_iwallet_action`.
  if (
    /\b(?:swap|swapping|convert|converting|exchange)\b[^.?!]{0,45}\b(?:\d+(?:\.\d+)?|that\s+token|this\s+token|the\s+token|it|all\s+of\s+it|usdc|sui|lofi|btc|wbtc|eth|deep|wal|cetus|blue|navx|blub|hippo|usdt|dbusdc)\b/i.test(
      cleanUser
    )
  ) {
    return true;
  }
  return EXPLICIT_LIVE_ACTION_REQUEST_RE.test(cleanUser);
}

const LIVE_KNOWN_TOKEN_CUE_RE =
  /\b(?:SUI|USDC|DBUSDC|USDT|DEEP|WAL|CETUS|LOFI|BTC|WBTC|LBTC|SBTC|ETH|WETH|BLUE|NAVX|NS|BUCK|SCA|BLUB|HIPPO|SEND|TURBOS|FLOWX|AFSUI|HASUI|VSUI|SOL|JUP|BONK|WIF|RAY|JTO|ORCA|JITOSOL|XLM|NEAR|ADA|BNB|AVAX|DOGE|XRP)\b|\$([A-Za-z][A-Za-z0-9]{1,10})\b/gi;

const LIVE_RECIPIENT_CUE_RE =
  /(?:@[a-z0-9_-]{2,}|\b[a-z0-9-]{2,}\.(?:iwallet\.)?sui\b|\b0x[a-f0-9]{16,64}\b|\b[GC][A-Z2-7]{55}\b)/gi;

const LIVE_NUMERIC_CUE_RE = /\b\d+(?:\.\d+)?\b/g;

function extractFinancialCues(text: string): {
  tokens: Set<string>;
  numbers: Set<string>;
  recipients: Set<string>;
} {
  const clean = String(text || '');
  const tokens = new Set<string>();
  for (const m of clean.matchAll(LIVE_KNOWN_TOKEN_CUE_RE)) {
    const sym = String(m[1] || m[0] || '')
      .replace(/^\$/, '')
      .trim()
      .toUpperCase();
    if (sym) tokens.add(sym);
  }
  // Also recognize explicit `<amount> <ticker>` tokens in swap/transfer/budget context
  // (e.g. "swap 200 PEPE to USDC" where PEPE isn't in the static list)
  const genericAmtTokenRe =
    /\b\d+(?:\.\d+)?\s+\$?([A-Za-z][A-Za-z0-9]{1,10})\b/g;
  const nonTokenWords = new Set([
    'TO', 'INTO', 'FOR', 'OF', 'IN', 'ON', 'AT', 'BY', 'FROM', 'WITH', 'AND', 'OR',
    'THE', 'THAT', 'THIS', 'MY', 'YOUR', 'TOKEN', 'TOKENS', 'COIN', 'COINS',
    'PERCENT', 'DOLLARS', 'NAIRA', 'DAYS', 'HOURS', 'MINUTES', 'WEEKS', 'MONTHS', 'YEARS',
    'TIMES', 'BAD', 'QUOTE', 'SLIPPAGE', 'DEVIATION', 'NFTS', 'NFT', 'MORE', 'LESS',
  ]);
  for (const m of clean.matchAll(genericAmtTokenRe)) {
    const sym = String(m[1] || '').trim().toUpperCase();
    if (sym && !nonTokenWords.has(sym)) {
      tokens.add(sym);
    }
  }
  const numbers = new Set<string>();
  for (const m of clean.matchAll(LIVE_NUMERIC_CUE_RE)) {
    numbers.add(String(Number(m[0])));
  }
  const recipients = new Set<string>();
  for (const m of clean.matchAll(LIVE_RECIPIENT_CUE_RE)) {
    recipients.add(m[0]!.toLowerCase());
  }
  return { tokens, numbers, recipients };
}

/**
 * Reconciles the user's spoken ASR transcript (`spokenPrefix`) against Gemini Live's
 * `execute_iwallet_action({ request })` paraphrase (`rawArgsRequest`) so:
 * 1. If Gemini Live dropped a token symbol, amount, or recipient the user explicitly said
 *    (e.g. user said "swap 200 LOFI to USDC" -> Gemini sent "swap 200 to USDC"), we NEVER lose `LOFI`.
 * 2. If ASR garbled a token/pair that Gemini Live's native audio model understood cleanly
 *    (e.g. ASR "swap 200 of that token" -> Gemini sent "swap 200 LOFI to USDC"), we keep Gemini's richer request.
 * 3. If BOTH sides have complementary financial cues (e.g. speech kept `LOFI` while Gemini heard `USDC`),
 *    we merge them cleanly into a single executable instruction.
 */
export function resolveBestLiveActionRequest(
  spokenPrefix: string,
  rawArgsRequest: string
): string {
  const spoken = String(spokenPrefix || '').trim();
  const argsReq = String(rawArgsRequest || '').trim();
  if (!spoken) return argsReq;
  if (!argsReq) return spoken;

  const spokenCues = extractFinancialCues(spoken);
  const argsCues = extractFinancialCues(argsReq);

  const droppedTokens = [...spokenCues.tokens].filter((t) => !argsCues.tokens.has(t));
  const droppedNumbers = [...spokenCues.numbers].filter((n) => !argsCues.numbers.has(n));
  const droppedRecipients = [...spokenCues.recipients].filter((r) => !argsCues.recipients.has(r));

  const addedTokens = [...argsCues.tokens].filter((t) => !spokenCues.tokens.has(t));
  const addedNumbers = [...argsCues.numbers].filter((n) => !spokenCues.numbers.has(n));
  const addedRecipients = [...argsCues.recipients].filter((r) => !spokenCues.recipients.has(r));

  const spokenHasUnique =
    droppedTokens.length > 0 || droppedNumbers.length > 0 || droppedRecipients.length > 0;
  const argsHasUnique =
    addedTokens.length > 0 || addedNumbers.length > 0 || addedRecipients.length > 0;

  // Gemini dropped concrete financial cues from speech without adding any new ones -> keep verbatim speech!
  if (spokenHasUnique && !argsHasUnique) {
    return spoken;
  }

  // Complementary cues on both sides: e.g. spoken kept `LOFI`, Gemini heard `to USDC`
  if (spokenHasUnique && argsHasUnique) {
    if (droppedTokens.length === 1) {
      const missingTok = droppedTokens[0]!;
      const rewrittenSwap = argsReq.replace(
        /\b(swap|convert|exchange)\s+([0-9]+(?:\.[0-9]+)?)\s+(?:(?:of\s+)?(?:that|this|the|my)\s+(?:token|coin|asset)\s+)?(to|into|for)\s+(\$?[A-Za-z][A-Za-z0-9]{1,10})\b/i,
        (_m, verb: string, amt: string, prep: string, toSym: string) =>
          `${verb} ${amt} ${missingTok} ${prep} ${toSym}`
      );
      if (rewrittenSwap !== argsReq) {
        return rewrittenSwap;
      }
    }
    return `${argsReq} (${spoken})`;
  }

  return argsReq;
}

const MUTATING_WORKER_INTENT_RE =
  /\b(?:send|transfer|swap|buy|purchase|sell|launch|mint|burn|lock|place|list|delist|reprice|mutate|manipulate|freeze|attach|detach|deposit|withdraw|sweep|stage|cancel|place|order|limit|confirm|approve|reject|yes|no|(?:set|update|adjust|raise|increase|bump|lower|decrease|reduce|renew|change|tighten|loosen)\b[^.?!]{0,35}\b(?:voice|accent|persona|budget|cap|limit|policy|max|spread|deviation|price\s*guard|rules?)|delete|remove|unwatch|add|pause|resume|stop|enable|disable|disconnect|clear|reset|remember|forget|save\s+(?:fact|memory)|watch\s*list|watchers?|guarded\s+swap)\b/i;

/**
 * Computes a canonical single-flight key for delegated specialist worker runs so
 * concurrent or re-entrant `recoverStalledVoiceTurn()` and `handleFunctionCalls()`
 * invocations for the same user intent coalesce into one execution and one UI bubble.
 */
export function buildWorkerIntentKey(
  kind: 'wallet' | 'market',
  requestText?: string | null
): { key: string; isReadOnlyCacheable: boolean } {
  const clean = String(requestText || '').trim();
  const isMutating = MUTATING_WORKER_INTENT_RE.test(clean);
  // Never serve stale cache for interactive A2UI UI-opening turns — the user may explicitly
  // ask to reopen a Marketplace Browser, Collection Chooser, or Art Studio card on screen.
  const isInteractiveUiOpen = Boolean(
    parseBrowseNftMarketplaceFastPath(clean) ||
      parseOpenNftArtStudioFastPath(clean) ||
      /\b(?:open|reopen|show|browse|display)\b[^.?!]{0,40}\b(?:studio|chooser|marketplace|launchpad|collections?|picker|chart)\b/i.test(
        clean
      )
  );
  const isBalanceOrPortfolioQuery =
    isDirectWalletBalanceQuery(clean) ||
    /\b(?:balance|balances|portfolio|holdings?|how\s+much\s+(?:do\s+i\s+have|is\s+in\s+my)|vault)\b/i.test(
      clean
    );
  if (kind === 'wallet' && !isMutating && !isInteractiveUiOpen && isDirectWalletBalanceQuery(clean)) {
    // Chain is the sole source of truth for balances — never serve cached balance replies.
    return { key: 'wallet:live_balance', isReadOnlyCacheable: false };
  }
  const normalized = clean
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .slice(0, 120);
  return {
    key: `${kind}:${normalized || 'empty'}`,
    isReadOnlyCacheable:
      isInteractiveUiOpen || isBalanceOrPortfolioQuery
        ? false
        : kind === 'market'
          ? true
          : !isMutating,
  };
}

const INTERJECTION_CANCEL_RE =
  /^\s*(?:no|nope|nah|stop|wait|hold\s+on|hold\s+up|cancel|abort|never\s*mind|scratch\s+that|actually|don'?t(?:\s+(?:do|send|swap|place|run)\s+(?:that|it))?)\b/i;

const INTERJECTION_CONFIRM_RE =
  /^\s*(?:(?:yes|yeah|yep|yup|sure|ok(?:ay)?)(?:[\s,]+(?:go\s+ahead|do\s+it|send\s+it|confirm|proceed|please))?|(?:go\s+ahead|do\s+it|send\s+it|confirm|proceed)(?:\s+please)?)\s*[.!?]*\s*$/i;

/**
 * Classifies a spoken user utterance arriving while a mutating voice worker is in flight
 * (or inside its 3-second cancel window).
 */
export function classifyInterjection(text: string): 'cancel' | 'confirm' | 'other' {
  const clean = String(text || '').trim();
  if (!clean) return 'other';
  if (INTERJECTION_CANCEL_RE.test(clean)) return 'cancel';
  if (INTERJECTION_CONFIRM_RE.test(clean)) return 'confirm';
  return 'other';
}

interface CoalescedWorkerOutcome {
  artifactId: string;
  replyText: string;
  spokenReply: string;
  status: 'ok' | 'pending_device_zk' | 'error' | 'cancelled';
  safePresentReply?: string;
  agentLabel?: string;
  asset?: string;
  horizon?: string;
}

/**
 * Formats a concise, speech-safe 2-4 sentence spoken brief from a specialist
 * `MarketResearchReport` without hex hashes or financial-advice refusal disclaimers.
 */
export function buildSpokenResearchBrief(report: MarketResearchReport): string {
  const rawSummary = String(report.executiveSummary || '').trim();
  if (rawSummary && !isFinancialAdviceRefusal(rawSummary)) {
    return sanitizeForSpeech(rawSummary);
  }
  const { bull, base, bear } = report.scenarios;
  const observationLead =
    Array.isArray(report.observedMarketSignals) && report.observedMarketSignals.length > 0
      ? `From live market observations, ${report.observedMarketSignals[0]} `
      : `Based on live market observations, ${report.asset} trades near $${report.spotPriceUsd}. `;
  const playbook = report.strategyPlaybook?.summary ? ` ${report.strategyPlaybook.summary}` : '';
  const fallback =
    `${observationLead}` +
    `Without claiming certainty on future market behavior, the ${report.horizon} model leans ${report.directionalBias.replace(/_/g, ' ')} (${report.confidenceScore}% confidence): ` +
    `Base scenario (${base.probabilityPct}%) estimates $${base.targetLowUsd} to $${base.targetHighUsd}, Bull (${bull.probabilityPct}%) $${bull.targetLowUsd} to $${bull.targetHighUsd}, and Bear (${bear.probabilityPct}%) $${bear.targetLowUsd} to $${bear.targetHighUsd}.${playbook} ` +
    `These are observation-based probabilistic estimates, not guarantees or financial advice.`;
  return sanitizeForSpeech(fallback);
}

/**
 * Resolves the configured Gemini Live thinking budget (`0` by default for ultra-low-latency voice).
 */
export function resolveGeminiLiveThinkingBudget(
  raw = process.env.GEMINI_LIVE_THINKING_BUDGET
): number {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return 0;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.min(8192, Math.floor(parsed));
}

/**
 * Resolves the configured Gemini Live VAD silence duration (`450ms` by default for crisp turn-taking).
 */
export function resolveGeminiLiveSilenceMs(raw = process.env.GEMINI_LIVE_SILENCE_MS): number {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return 450;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return 450;
  return Math.max(300, Math.min(1000, Math.round(parsed)));
}

/**
 * Produces warm, first-person status copy ("I'm ...") with zero internal jargon
 * or mentions of agents/orchestrators/specialists.
 */
export function buildFriendlyWorkerStatus(calls: ReadonlyArray<FunctionCall>): string {
  const hasMarket = calls.some((c) => c.name === 'delegate_market_research');
  const decisionCall = calls.find((c) => c.name === 'user_decision');
  if (decisionCall && calls.length === 1) {
    const dec = String((decisionCall.args as Record<string, any> | undefined)?.decision || '')
      .trim()
      .toLowerCase();
    if (dec === 'confirm') return "I'm confirming that and moving forward now…";
    if (dec === 'modify') return "I'm updating that request for you now…";
    if (dec === 'cancel') return "I'm cancelling that right now…";
    if (dec === 'choose') return "I'm applying your choice now…";
    return "I'm updating your request now…";
  }

  const firstAction = calls.find(
    (c) =>
      c.name !== 'navigate_history_panel' &&
      c.name !== 'delegate_market_research' &&
      c.name !== 'task_status'
  );
  const rawReq = String(
    (firstAction?.args as Record<string, any> | undefined)?.request ||
      (firstAction?.args as Record<string, any> | undefined)?.command ||
      (firstAction?.args as Record<string, any> | undefined)?.query ||
      ''
  ).trim();

  if (hasMarket && !firstAction) {
    return "I'm scanning live Sui market liquidity and building your outlook…";
  }
  if (rawReq) {
    if (isDirectWalletBalanceQuery(rawReq)) {
      return "I'm checking your live Sui vault balances now…";
    }
    if (parsePureSuiPriceFastPath(rawReq)) {
      return "I'm checking the live SUI price right now…";
    }
    if (/\b(?:history|transactions?|txs?|activity|receipts?)\b/i.test(rawReq)) {
      return "I'm scanning your recent Sui transactions on-chain…";
    }
    if (/\b(?:passkey\s+(?:direct\s+)?send|direct\s+send)\b/i.test(rawReq)) {
      return "I'm preparing your Passkey direct transfer on Sui…";
    }
    if (/\b(?:off[- ]?ramp|cash\s*out|nigerian\s+bank|opay|palmpay|kuda|gtbank|uba)\b/i.test(rawReq)) {
      return "I'm locking your live ₦ Naira bank cash-out via Linq now…";
    }
    if (
      /\b(?:on[- ]?ramp|nuban|virtual\s+(?:bank\s+)?account|bank\s+transfer|linq)\b|\b(?:naira|ngn|₦)\b/i.test(
        rawReq
      ) &&
      !/\b(?:worth\s+in\s+naira|price\s+in\s+naira)\b/i.test(rawReq)
    ) {
      return "I'm generating your one-time ₦ Naira bank account via Linq now…";
    }
    if (
      /\b(?:near\s*intents?|cross[- ]?chain|ethereum|bnb\s+chain|bsc|bitcoin|cardano|arbitrum|polygon|optimism)\b/i.test(
        rawReq
      ) &&
      /\b(?:fund|deposit|top\s*up|load|send|pay|transfer|swap|bridge)\b/i.test(rawReq)
    ) {
      return detectCrossChainFundingClarification(rawReq)
        ? "I'm checking your cross-chain deposit options…"
        : "I'm preparing your cross-chain route via NEAR Intents now…";
    }
    if (/\b(?:send|transfer|pay|tip|wire|withdraw)\b/i.test(rawReq)) {
      return "I'm verifying your transfer details on Sui…";
    }
    if (/\b(?:limit\s+order|cancel\s+(?:my\s+)?orders?)\b/i.test(rawReq)) {
      return "I'm preparing your DeepBook order on Sui…";
    }
    if (/\b(?:order\s*book|l2|open\s+orders?|deepbook\s+pools?)\b/i.test(rawReq)) {
      return "I'm checking the live DeepBook orderbook on Sui…";
    }
    if (/\b(?:swap|convert|exchange|deepbook|quote)\b/i.test(rawReq)) {
      return "I'm checking live Sui swap routes and pricing…";
    }
    if (/\b(?:chart|graph|plot|candlestick|candles?)\b/i.test(rawReq)) {
      return "I'm building your interactive Sui chart now…";
    }
    if (/\b(?:predict|forecast|outlook|analyze|analysis|rsi|macd|tvl|movers?|gainers?)\b/i.test(rawReq)) {
      return "I'm scanning live Sui DEX liquidity and market data…";
    }
    if (parseOpenNftArtStudioFastPath(rawReq)) {
      return "I'm opening the NFT Studio for you now…";
    }
    if (/\b(?:launch\s+(?:an?\s+)?nft|nft\s+collection)\b/i.test(rawReq)) {
      return "I'm launching your NFT collection on Sui right now…";
    }
    if (/\b(?:mint\s+(?:an?\s+)?nft)\b/i.test(rawReq)) {
      return "I'm minting your NFT on Sui right now…";
    }
    if (/\b(?:lock\s+.+?\s+kiosk|place\s+.+?\s+kiosk|list\s+.+?\s+kiosk|delist|reprice|mutate|manipulate|freeze\s+metadata|attach\s+accessor|burn\s+.+?\s*nft|kiosk\s+profits?|royalt(?:y|ies))\b/i.test(rawReq)) {
      return "I'm updating your Sui Kiosk and NFT state on-chain…";
    }
    if (/\b(?:nfts?|kiosk|floor\s*price|collections?|sweeps?)\b/i.test(rawReq)) {
      return "I'm scanning live Sui NFT collections and Kiosk listings…";
    }
    if (/\b(?:launch|deploy|bonding\s*curve|meme\s*coin|token\s+feed)\b|\$[a-z]{2,10}\b/i.test(rawReq)) {
      return "I'm checking the bonding curve on Sui right now…";
    }
    if (/\b(?:deposit|receive|top\s*up|fund\s+my|stage|consolidat)\b/i.test(rawReq)) {
      return "I'm pulling up your vault deposit details now…";
    }
    if (/\b(?:voice|accent|british|american|australian|nigerian|masculine|feminine|diction|persona)\b/i.test(rawReq)) {
      return "I'm updating your voice settings right now…";
    }
    if (/\b(?:policy|allowlist|whitelist|spending\s+(?:cap|limit|budget)|budget\s+(?:cap|limit)|budget)\b/i.test(rawReq)) {
      return "I'm preparing your Passkey spending budget update on Sui…";
    }
    if (/\b(?:remember|forget|recall|memor(?:y|ies)|facts?|prefer)\b/i.test(rawReq)) {
      return "I'm updating your saved preferences…";
    }
    if (/\b(?:price|worth|market)\b/i.test(rawReq)) {
      return "I'm checking live Sui market data right now…";
    }
  }
  return "I'm working on your request right now…";
}

/**
 * Declares the live tools available to Gemini Live (clean, single-persona descriptions
 * without internal "agent" / "orchestrator" / "specialist" terminology).
 */
export function buildLiveVoiceFunctionDeclarations(options?: {
  nonBlocking?: boolean;
  includeOrchestratorTools?: boolean;
}): FunctionDeclaration[] {
  const useNonBlocking = options?.nonBlocking !== false;
  const includeOrchestratorTools = Boolean(options?.includeOrchestratorTools);
  const asyncBehavior = useNonBlocking ? { behavior: Behavior.NON_BLOCKING } : {};

  const orchestratorDeclarations: FunctionDeclaration[] = includeOrchestratorTools
    ? [
        {
          name: 'task_status',
          description:
            'Instant status check for active or recent tasks. Answered immediately with zero wait.',
          parameters: {
            type: Type.OBJECT,
            properties: {
              taskId: {
                type: Type.STRING,
                description: 'Optional task ID; omit to check the latest active task.',
              },
            },
          },
        },
        {
          name: 'user_decision',
          ...asyncBehavior,
          description:
            'Applies the user choice to an active task: cancel, confirm a fuzzy username clarification, modify with new parameters, or choose an option.',
          parameters: {
            type: Type.OBJECT,
            properties: {
              decision: {
                type: Type.STRING,
                description: 'One of: "cancel", "confirm", "modify", "choose".',
              },
              taskId: {
                type: Type.STRING,
                description: 'Optional target task ID; omit to apply to the latest active task.',
              },
              detail: {
                type: Type.STRING,
                description:
                  'Revised instruction when decision is "modify", or the chosen option when decision is "choose".',
              },
            },
            required: ['decision'],
          },
        },
      ]
    : [];

  return [
    {
      name: 'delegate_market_research',
      ...asyncBehavior,
      description:
        'Sui token market scans, technical analysis, strategy setups, and probabilistic Sui price forecasts (asset="AUTO" if unnamed). For Solana or CoinGecko queries, call execute_iwallet_action instead.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          request: {
            type: Type.STRING,
            description: 'Sui market analysis, strategy, or prediction query.',
          },
          asset: {
            type: Type.STRING,
            description: 'Sui token ticker or "AUTO".',
          },
          horizon: {
            type: Type.STRING,
            description: 'Forecast horizon: "24h", "7d", or "30d".',
          },
          includePortfolioContext: {
            type: Type.BOOLEAN,
            description: 'True when user asks relative to their holdings.',
          },
        },
        required: ['request'],
      },
    },
    {
      name: 'execute_iwallet_action',
      ...asyncBehavior,
      description:
        'ALWAYS call immediately using the user exact words for ANY live Sui, Stellar/XLM, Solana/CoinGecko, spending budget / token cap adjustment (SUI, LOFI, USDC, DEEP, WAL, or any token — prepares a 1-tap Passkey approval card on screen), scheduled payments/bills/promises/allowances, ₦ Naira onramp/offramp (accepts ANY unit — 1 USDC, $5, 10 XLM, or ₦ Naira — and automatically calculates the exact ₦ cost + one-time NUBAN bank account immediately; NEVER ask "how much Naira" when the user gave a USDC/XLM/USD amount!), OR cross-chain NEAR Intents action or display: scheduled one-time & recurring payments (daily/weekly/monthly with optional expiry, incoming-funds debts/promises & to-get reserves), Stellar Soroban ZK Vault sends (XLM/USDC to @handle or G.../C..., including automatic Sui USDC/SUI -> Stellar NEAR Intents auto-bridging & activation), Stellar balances/history/SDEX swaps, cross-chain NEAR Intents 1Click swaps & bridges (Sui <-> Stellar <-> Solana <-> ETH/Base/BTC), Solana CoinGecko due-diligence memos, rug risk audits, Jupiter vs CoinGecko price-sanity checks, why-moved analysis, Megafilter pool scouting, Solana ZK Vault transfers/balances/limits/treasury audits, Sui balances/address, NFT minting & Kiosk Studio, Spot Aggregator & DeepBook V3 swaps/quotes/limit orders, charts, live price, Perps, Yield/LP & afSUI staking, Prediction Markets, transfers, bulk payouts/payroll, Passkey Direct Send, Passkey Spending Budget updates, confirmations, history, bonding curves, voice persona, and memory.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          request: {
            type: Type.STRING,
            description: 'The user exact natural-language wallet action, mint/NFT request, or query.',
          },
        },
        required: ['request'],
      },
    },
    ...orchestratorDeclarations,
    {
      name: 'navigate_history_panel',
      description:
        'Navigates an open History panel (select_row, next_row, prev_row, back_to_list, filter_category, close_panel).',
      parameters: {
        type: Type.OBJECT,
        properties: {
          action: {
            type: Type.STRING,
            description:
              'One of: "select_row", "next_row", "prev_row", "back_to_list", "filter_category", "close_panel".',
          },
          rowNumber: {
            type: Type.NUMBER,
            description: '1-based row number to inspect when action is "select_row".',
          },
          category: {
            type: Type.STRING,
            description: 'Category filter tab when action is "filter_category".',
          },
        },
        required: ['action'],
      },
    },
  ];
}

/**
 * Pure builder for Gemini Live `connect({ config })` options so latency tuning
 * (`thinkingConfig`, `silenceDurationMs`) and fallback attempts are deterministic and testable.
 */
export function buildGeminiLiveConnectConfig(params: {
  speechLang: string;
  voiceName: string;
  systemInstruction: string;
  customVocabulary: string[];
  affective: boolean;
  withTranscriptionHints: boolean;
  nonBlocking: boolean;
  tunedVad: boolean;
  lowLatencyThinking: boolean;
  includeOrchestratorTools: boolean;
  thinkingBudget?: number;
  silenceDurationMs?: number;
  enableSessionResumption?: boolean;
  sessionResumptionHandle?: string | null;
}) {
  const thinkingBudget = params.thinkingBudget ?? resolveGeminiLiveThinkingBudget();
  const silenceDurationMs = params.tunedVad
    ? (params.silenceDurationMs ?? resolveGeminiLiveSilenceMs())
    : 600;

  return {
    responseModalities: [Modality.AUDIO],
    ...(params.affective ? { enableAffectiveDialog: true } : {}),
    ...(params.lowLatencyThinking ? { thinkingConfig: { thinkingBudget } } : {}),
    ...(params.enableSessionResumption !== false
      ? {
          sessionResumption: params.sessionResumptionHandle
            ? { handle: params.sessionResumptionHandle }
            : {},
        }
      : {}),
    speechConfig: {
      languageCode: params.speechLang,
      voiceConfig: {
        prebuiltVoiceConfig: {
          voiceName: params.voiceName,
        },
      },
    },
    systemInstruction: params.systemInstruction,
    inputAudioTranscription: params.withTranscriptionHints
      ? {
          languageCodes: [params.speechLang],
          ...(params.customVocabulary.length > 0
            ? { customVocabulary: params.customVocabulary }
            : {}),
        }
      : {},
    outputAudioTranscription: {},
    realtimeInputConfig: {
      activityHandling: ActivityHandling.START_OF_ACTIVITY_INTERRUPTS,
      automaticActivityDetection: {
        disabled: false,
        ...(params.tunedVad
          ? {
              startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_HIGH,
              endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH,
              prefixPaddingMs: 200,
            }
          : {}),
        silenceDurationMs,
      },
    },
    contextWindowCompression: {
      triggerTokens: '28000',
      slidingWindow: {
        targetTokens: '14000',
      },
    },
    tools: [
      {
        functionDeclarations: buildLiveVoiceFunctionDeclarations({
          nonBlocking: params.nonBlocking,
          includeOrchestratorTools: params.includeOrchestratorTools,
        }),
      },
    ],
  };
}

export const LIVE_VOICE_RECOVERY_TTL_MS = 5 * 60 * 1000;
const MAX_RECOVERY_SNAPSHOTS = 64;
const MAX_BUFFERED_ARTIFACTS_PER_SESSION = 6;

export interface LiveVoiceRecoverySnapshot {
  conversationHistory: Array<{ role: 'user' | 'assistant'; content: string }>;
  sharedMemory: ImmutableSharedMemoryState;
  pendingConfirmation: PendingConfirmationState | null;
  activeHistoryContext: ActiveHistoryContextPayload | null;
  selectedNftArtwork?: SelectedNftArtworkPayload | null;
  sessionResumptionHandle?: string | null;
  missedArtifacts: Array<Record<string, unknown>>;
  updatedAtMs: number;
}

/**
 * Short-lived, strictly principal-scoped session recovery store so in-flight specialist
 * worker turns (`MarketResearchAgentService` / `AgentService`) survive brief mobile
 * screen locks and replay seamlessly when the client WebSocket reconnects.
 */
export class LiveVoiceRecoveryStore {
  private readonly entries = new Map<string, LiveVoiceRecoverySnapshot>();

  constructor(private readonly ttlMs: number = LIVE_VOICE_RECOVERY_TTL_MS) {}

  private buildKey(user: AuthUser, sessionId?: string | null): string | null {
    const principal = getAuthPrincipalKey(user);
    const cleanSession = sanitizeSessionSegment(sessionId);
    if (!principal || !cleanSession) return null;
    return `${principal}::${cleanSession}`;
  }

  prune(nowMs: number = Date.now()): void {
    const cutoff = nowMs - this.ttlMs;
    for (const [k, snap] of this.entries.entries()) {
      if (snap.updatedAtMs < cutoff) {
        this.entries.delete(k);
      }
    }
    while (this.entries.size > MAX_RECOVERY_SNAPSHOTS) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey) break;
      this.entries.delete(oldestKey);
    }
  }

  saveSnapshot(
    user: AuthUser,
    sessionId: string | null | undefined,
    patch: Omit<LiveVoiceRecoverySnapshot, 'missedArtifacts' | 'updatedAtMs'>,
    extraMissedArtifact?: Record<string, unknown>,
    nowMs: number = Date.now()
  ): void {
    const key = this.buildKey(user, sessionId);
    if (!key) return;
    this.prune(nowMs);
    const existing = this.entries.get(key);
    const missedArtifacts = [...(existing?.missedArtifacts || [])];
    if (extraMissedArtifact) {
      missedArtifacts.push(extraMissedArtifact);
    }
    const next: LiveVoiceRecoverySnapshot = {
      conversationHistory: patch.conversationHistory.slice(-36),
      sharedMemory: patch.sharedMemory,
      pendingConfirmation: patch.pendingConfirmation,
      activeHistoryContext: patch.activeHistoryContext,
      selectedNftArtwork: patch.selectedNftArtwork ?? existing?.selectedNftArtwork ?? null,
      sessionResumptionHandle: patch.sessionResumptionHandle ?? existing?.sessionResumptionHandle ?? null,
      missedArtifacts: missedArtifacts.slice(-MAX_BUFFERED_ARTIFACTS_PER_SESSION),
      updatedAtMs: nowMs,
    };
    this.entries.delete(key);
    this.entries.set(key, next);
  }

  consumeSnapshot(
    user: AuthUser,
    sessionId: string | null | undefined,
    nowMs: number = Date.now()
  ): LiveVoiceRecoverySnapshot | null {
    const key = this.buildKey(user, sessionId);
    if (!key) return null;
    this.prune(nowMs);
    const found = this.entries.get(key) || null;
    if (found) {
      this.entries.delete(key);
    }
    return found;
  }

  clear(): void {
    this.entries.clear();
  }
}

interface ActiveStreamingCallState {
  callId: string;
  callName: string;
  startedAtMs: number;
  streamedInterimCount: number;
  pacedCheckinCount: number;
  lastNarrationAtMs: number;
  lastNarrationText: string;
  latestOrchestrationText: string;
  silentWatchdogTimer: ReturnType<typeof setTimeout> | null;
  pacedCheckinTimer: ReturnType<typeof setTimeout> | null;
  finished: boolean;
}

/**
 * Stateful per-connection live voice bridge linking an authenticated browser WebSocket
 * to an upstream Gemini Live audio session (`@google/genai`) and routing tool calls across
 * execution services (`MarketResearchAgentService`, `AgentService` + MCP, and History UI nav).
 */
export class LiveVoiceSessionBridge {
  private geminiSession: GeminiLiveSessionLike | null = null;
  private activeWorkerCount = 0;
  private awaitingClientZkProof = false;
  private turnHandledToolCall = false;
  private closed = false;
  private useNonBlockingTools = true;
  private streamingToolUpdatesEnabled =
    String(process.env.GEMINI_LIVE_STREAMING_TOOL_UPDATES || '')
      .trim()
      .toLowerCase() !== 'false';
  private silentToolWatchdogMs = 1500;
  private pacedCheckinIntervalMs = 12000;
  private turnAudioChunksSent = 0;
  private conversationHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  private activeHistoryContext: ActiveHistoryContextPayload | null = null;
  private selectedNftArtwork: SelectedNftArtworkPayload | null = null;
  private lastSyncedArtworkSig = '';
  private pendingConfirmation: PendingConfirmationState | null = null;
  private pendingInputTranscript = '';
  private lastInterimInputTranscript = '';
  private pendingTypedUserText = '';
  private lastEmittedUserSpeech: {
    text: string;
    atMs: number;
    hadAssistantTurnSince?: boolean;
  } | null = null;
  private hasRecordedLiveTurnInSession = false;
  private pendingOutputTranscript = '';
  private clientPlaybackSpeaking = false;
  private clientPlaybackEndedAtMs = 0;
  private bargeInUntilMs = 0;
  private lastModelAudioSentAtMs = 0;
  private recentModelOutputs: Array<{ text: string; atMs: number }> = [];
  private pendingReplayArtifacts: Array<Record<string, unknown>> = [];
  private readonly handledFunctionCallIds = new Set<string>();
  private readonly cancelledCallIds = new Set<string>();
  private readonly workerRuns = new Map<
    string,
    {
      controller: AbortController;
      releaseController: AbortController;
      intent: { key: string; isReadOnlyCacheable: boolean };
      artifactId: string;
      inCancelWindow: boolean;
    }
  >();
  private readonly activeStreamingCalls = new Map<string, ActiveStreamingCallState>();
  private speculativeBalance: {
    startedAtMs: number;
    promise: Promise<AgentTurnResult | null>;
  } | null = null;
  private speculativePrice: {
    key: string;
    startedAtMs: number;
    promise: Promise<AgentTurnResult | null>;
  } | null = null;
  private readonly speculativeBalanceTtlMs = 4_000;
  private cancelWindowMs = Math.max(0, Number(process.env.GEMINI_LIVE_CANCEL_WINDOW_MS || 0));
  private readonly inFlightWorkers = new Map<string, Promise<CoalescedWorkerOutcome>>();
  private readonly recentReadOnlyWorkers = new Map<
    string,
    { outcome: CoalescedWorkerOutcome; completedAtMs: number }
  >();
  private readonly readOnlyCooldownMs = 8_000;
  private readonly sessionCtx: Readonly<AgentExecutionContext>;
  private sharedMemory: ImmutableSharedMemoryState;
  private unsubscribeOrchestratorUpdates: (() => void) | null = null;
  private pendingOrchestratorPushes: OrchestratorPushNotification[] = [];
  private readonly lastSpokenPushByTaskId = new Map<string, number>();
  private sessionResumptionHandle: string | null = null;

  constructor(
    private readonly user: AuthUser,
    private readonly clientWs: ClientSocketLike,
    private readonly agentService: Pick<AgentService, 'runAgentTurn'> &
      Partial<
        Pick<
          AgentService,
          'runTurn' | 'ingestLiveVoiceTurn' | 'readLiveBalanceFast' | 'readSuiPriceFast'
        >
      >,
    sessionId?: string | null,
    private readonly marketResearch?: Pick<MarketResearchAgentService, 'predictMarketOutlook'>,
    private readonly recoveryStore?: LiveVoiceRecoveryStore,
    private readonly orchestrator?: OrchestratorService
  ) {
    this.sessionCtx = createExecutionContext({
      user,
      sessionId: sanitizeSessionSegment(sessionId) || `live-${crypto.randomUUID().slice(0, 12)}`,
    });
    this.sharedMemory = createInitialSharedMemory(this.sessionCtx, 'gemini-orchestrator');
    if (this.orchestrator) {
      this.unsubscribeOrchestratorUpdates = this.orchestrator.subscribeUpdates(
        this.user,
        (notification) => this.onOrchestratorPush(notification)
      );
    }
  }

  private resolveStreamingCallForPush(callId?: string): ActiveStreamingCallState | null {
    if (callId && this.activeStreamingCalls.has(callId)) {
      return this.activeStreamingCalls.get(callId) || null;
    }
    if (this.activeStreamingCalls.size === 1) {
      return this.activeStreamingCalls.values().next().value || null;
    }
    return null;
  }

  private sendInterimToolNarration(
    state: ActiveStreamingCallState,
    rawText: string,
    phase: string
  ): boolean {
    if (
      this.closed ||
      !this.geminiSession ||
      !this.useNonBlockingTools ||
      !this.streamingToolUpdatesEnabled ||
      state.finished ||
      this.cancelledCallIds.has(state.callId) ||
      Boolean(this.pendingInputTranscript.trim()) ||
      state.streamedInterimCount >= 3
    ) {
      return false;
    }

    const cleanText = stripPrematureCompletionClaims(sanitizeSinglePersonaText(rawText));
    if (!cleanText) return false;
    const normNew = cleanText.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const normPrev = state.lastNarrationText.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (normNew && normNew === normPrev) return false;

    try {
      this.geminiSession.sendToolResponse({
        functionResponses: [
          {
            id: state.callId,
            name: state.callName,
            willContinue: true,
            scheduling: FunctionResponseScheduling.WHEN_IDLE,
            response: {
              status: 'in_progress',
              phase,
              statusUpdate: cleanText,
              instruction:
                'Relay statusUpdate briefly in 1 warm, natural first-person present-tense sentence ("I am ..."). NEVER say "agent", "orchestrator", "specialist", "worker", or "delegating". Do NOT guess results, claim completion, or call any tool again.',
            },
          },
        ],
      });
      state.streamedInterimCount += 1;
      state.lastNarrationAtMs = Date.now();
      state.lastNarrationText = cleanText;
      return true;
    } catch {
      return false;
    }
  }

  private startStreamingCallTracking(
    callId: string,
    callName: string,
    initialStatusText: string
  ): ActiveStreamingCallState {
    const cleanInitial = sanitizeSinglePersonaText(initialStatusText) || "I'm working on your request right now.";
    const state: ActiveStreamingCallState = {
      callId,
      callName,
      startedAtMs: Date.now(),
      streamedInterimCount: 0,
      pacedCheckinCount: 0,
      lastNarrationAtMs: 0,
      lastNarrationText: '',
      latestOrchestrationText: cleanInitial,
      silentWatchdogTimer: null,
      pacedCheckinTimer: null,
      finished: false,
    };

    if (this.useNonBlockingTools && this.streamingToolUpdatesEnabled) {
      if (this.silentToolWatchdogMs > 0) {
        state.silentWatchdogTimer = setTimeout(() => {
          state.silentWatchdogTimer = null;
          if (state.finished || this.closed) return;
          if (this.turnAudioChunksSent === 0 && state.streamedInterimCount === 0) {
            this.sendInterimToolNarration(
              state,
              state.latestOrchestrationText || cleanInitial,
              'silent_tool_ack'
            );
          }
        }, this.silentToolWatchdogMs);
        state.silentWatchdogTimer.unref?.();
      }

      if (this.pacedCheckinIntervalMs > 0) {
        const scheduleCheckin = () => {
          state.pacedCheckinTimer = setTimeout(() => {
            state.pacedCheckinTimer = null;
            if (state.finished || this.closed || state.pacedCheckinCount >= 1) return;
            const nowMs = Date.now();
            const enoughGap =
              state.lastNarrationAtMs === 0 ||
              nowMs - state.lastNarrationAtMs >= Math.floor(this.pacedCheckinIntervalMs * 0.8);
            if (!this.clientPlaybackSpeaking && !this.pendingInputTranscript.trim() && enoughGap) {
              const candidate =
                state.latestOrchestrationText &&
                state.latestOrchestrationText !== state.lastNarrationText
                  ? state.latestOrchestrationText
                  : state.streamedInterimCount === 0
                    ? cleanInitial
                    : '';
              if (candidate && this.sendInterimToolNarration(state, candidate, 'progress_checkin')) {
                state.pacedCheckinCount += 1;
              }
            }
            if (!state.finished && state.pacedCheckinCount < 2) {
              scheduleCheckin();
            }
          }, this.pacedCheckinIntervalMs);
          state.pacedCheckinTimer.unref?.();
        };
        scheduleCheckin();
      }
    }

    this.activeStreamingCalls.set(callId, state);
    return state;
  }

  private stopStreamingCallTracking(callId: string): boolean {
    const state = this.activeStreamingCalls.get(callId);
    if (!state) return false;
    state.finished = true;
    if (state.silentWatchdogTimer) {
      clearTimeout(state.silentWatchdogTimer);
      state.silentWatchdogTimer = null;
    }
    if (state.pacedCheckinTimer) {
      clearTimeout(state.pacedCheckinTimer);
      state.pacedCheckinTimer = null;
    }
    this.activeStreamingCalls.delete(callId);
    return state.streamedInterimCount > 0;
  }

  private clearAllStreamingCalls(): void {
    for (const callId of [...this.activeStreamingCalls.keys()]) {
      this.stopStreamingCallTracking(callId);
    }
  }

  private buildSpeculativePriceKey(params: {
    currency: string;
    suiAmount?: number;
    fiatAmount?: number;
    includeWalletValuation: boolean;
  }): string {
    return `${params.currency}|${params.suiAmount ?? ''}|${params.fiatAmount ?? ''}|${params.includeWalletValuation ? '1' : '0'}`;
  }

  private maybeStartSpeculativeBalanceFetch(transcriptText: string): void {
    if (this.closed || this.activeWorkerCount > 0) {
      return;
    }

    const nowMs = Date.now();

    if (
      isPureLiveBalanceFastPathEligible(transcriptText) &&
      typeof this.agentService.readLiveBalanceFast === 'function'
    ) {
      if (this.inFlightWorkers.has('wallet:live_balance')) return;
      if (this.getFreshCachedWorkerOutcome('wallet:live_balance')) return;
      if (
        this.speculativeBalance &&
        nowMs - this.speculativeBalance.startedAtMs < this.speculativeBalanceTtlMs
      ) {
        return;
      }

      const readFn = this.agentService.readLiveBalanceFast.bind(this.agentService);
      const promise = runWithExecutionContext(this.sessionCtx, () =>
        readFn(this.sessionCtx, transcriptText, {
          sharedMemory: this.sharedMemory,
          persistence: 'client-owned',
        })
      ).catch(() => null);

      this.speculativeBalance = { startedAtMs: nowMs, promise };
      return;
    }

    // Strictly read-only speculative SUI spot price pre-fetch (zero side effects)
    if (typeof this.agentService.readSuiPriceFast === 'function') {
      const purePrice = parsePureSuiPriceFastPath(transcriptText);
      if (!purePrice) return;
      const key = this.buildSpeculativePriceKey(purePrice);
      if (
        this.speculativePrice &&
        this.speculativePrice.key === key &&
        nowMs - this.speculativePrice.startedAtMs < this.speculativeBalanceTtlMs
      ) {
        return;
      }
      const priceFn = this.agentService.readSuiPriceFast.bind(this.agentService);
      const promise = runWithExecutionContext(this.sessionCtx, () =>
        priceFn(this.sessionCtx, transcriptText, {
          sharedMemory: this.sharedMemory,
          persistence: 'client-owned',
          params: purePrice,
        })
      ).catch(() => null);

      this.speculativePrice = { key, startedAtMs: nowMs, promise };
    }
  }

  private async consumeSpeculativeBalanceIfFresh(
    requestText: string
  ): Promise<AgentTurnResult | null> {
    if (!isPureLiveBalanceFastPathEligible(requestText)) return null;
    const entry = this.speculativeBalance;
    if (!entry) return null;
    this.speculativeBalance = null;
    if (Date.now() - entry.startedAtMs > this.speculativeBalanceTtlMs) {
      return null;
    }
    const res = await entry.promise;
    if (!res || !res.reply) return null;
    return res;
  }

  private async consumeSpeculativePriceIfFresh(
    requestText: string
  ): Promise<AgentTurnResult | null> {
    const purePrice = parsePureSuiPriceFastPath(requestText);
    if (!purePrice) return null;
    const entry = this.speculativePrice;
    if (!entry) return null;
    const key = this.buildSpeculativePriceKey(purePrice);
    if (entry.key !== key) return null;
    this.speculativePrice = null;
    if (Date.now() - entry.startedAtMs > this.speculativeBalanceTtlMs) {
      return null;
    }
    const res = await entry.promise;
    if (!res || !res.reply) return null;
    return res;
  }

  private onOrchestratorPush(notification: OrchestratorPushNotification): void {
    if (this.closed) return;
    this.sendToClient({
      type: 'task_update',
      task: notification.taskUpdate,
    });

    // Forward Step-2 / async saga artifacts (pendingZkIntents, receipts, charts, pendingOwnerSend)
    // directly to the browser WS so device Groth16 proving or receipts render immediately.
    if (notification.artifacts) {
      const art = notification.artifacts;
      const pendingZkIntents = Array.isArray(art.pendingZkIntents) ? art.pendingZkIntents : [];
      if (pendingZkIntents.length > 0) {
        this.awaitingClientZkProof = true;
      }
      if (art.pendingConfirmation !== undefined) {
        this.pendingConfirmation = art.pendingConfirmation ?? null;
      }
      this.sendToClient({
        type: 'turn_artifacts',
        artifactId: art.artifactId || `saga_${notification.taskId}`,
        userText: '',
        reply: art.reply,
        steps: art.steps || [],
        receipts: art.receipts || [],
        ...(art.charts && art.charts.length > 0 ? { charts: art.charts } : {}),
        ...(art.nftArtStudio ? { nftArtStudio: art.nftArtStudio } : {}),
        ...(art.a2uiSurfaces && art.a2uiSurfaces.length > 0
          ? { a2uiSurfaces: art.a2uiSurfaces }
          : {}),
        policyId: '',
        pendingDeposit: null,
        pendingConfirmation: art.pendingConfirmation ?? null,
        ...(art.pendingOwnerSend ? { pendingOwnerSend: art.pendingOwnerSend } : {}),
        ...(art.pendingTrustedRecipient
          ? { pendingTrustedRecipient: art.pendingTrustedRecipient }
          : {}),
        ...(art.pendingPolicyBudget
          ? { pendingPolicyBudget: art.pendingPolicyBudget }
          : {}),
        pendingZkIntents,
        updatedVoicePersona: null,
      });
    }

    const activeCall = this.resolveStreamingCallForPush(notification.callId);
    if (activeCall && !activeCall.finished && notification.text) {
      activeCall.latestOrchestrationText = notification.text;
      if (notification.narrationPriority === 'immediate') {
        this.sendInterimToolNarration(activeCall, notification.text, notification.phase);
        return;
      }
    }

    // Queue post-worker spoken updates (final settlement, awaiting_user, saga step advance).
    // Never push silent `sendClientContent({ turnComplete: false })` mid-session into Gemini Live:
    // interleaving unclosed `clientContent` turns with `realtimeInput` audio stalls server VAD.
    if (notification.spoken) {
      this.pendingOrchestratorPushes.push(notification);
      this.flushPendingOrchestratorPushes();
    }
  }

  private flushPendingOrchestratorPushes(): void {
    if (
      this.closed ||
      !this.geminiSession ||
      typeof this.geminiSession.sendClientContent !== 'function' ||
      this.clientPlaybackSpeaking ||
      Boolean(this.pendingInputTranscript.trim()) ||
      this.activeWorkerCount > 0 ||
      this.pendingOrchestratorPushes.length === 0
    ) {
      return;
    }

    const nowMs = Date.now();
    const next = this.pendingOrchestratorPushes.shift();
    if (!next) return;

    const lastAt = this.lastSpokenPushByTaskId.get(next.taskId) || 0;
    const isSagaAdvance = next.phase === 'saga_advance';
    if (!isSagaAdvance && nowMs - lastAt < 15_000) {
      // Rate limit: <= 1 spoken push per task per 15s (skip silent clientContent injection so VAD stays clean)
      return;
    }

    this.lastSpokenPushByTaskId.set(next.taskId, nowMs);
    try {
      this.geminiSession.sendClientContent({
        turns: [
          {
            role: 'user',
            parts: [
              {
                text: `[Live update — inform the user naturally in 1 short first-person sentence ("I ...") without ever saying "agent", "orchestrator", or "specialist"]: ${next.text}`,
              },
            ],
          },
        ],
        turnComplete: true,
      });
    } catch {
      // Ignore
    }
  }

  get currentSharedMemory(): ImmutableSharedMemoryState {
    return this.sharedMemory;
  }

  setNonBlockingToolsEnabled(enabled: boolean): void {
    this.useNonBlockingTools = enabled;
  }

  setCancelWindowMs(ms: number): void {
    this.cancelWindowMs = Math.max(0, ms);
  }

  setNarrationTimings(opts: {
    silentWatchdogMs?: number;
    pacedCheckinMs?: number;
    streamingEnabled?: boolean;
  }): void {
    if (typeof opts.silentWatchdogMs === 'number') {
      this.silentToolWatchdogMs = Math.max(0, opts.silentWatchdogMs);
    }
    if (typeof opts.pacedCheckinMs === 'number') {
      this.pacedCheckinIntervalMs = Math.max(0, opts.pacedCheckinMs);
    }
    if (typeof opts.streamingEnabled === 'boolean') {
      this.streamingToolUpdatesEnabled = opts.streamingEnabled;
    }
  }

  private abortWorkers(opts: {
    onlyMutating?: boolean;
    callIds?: ReadonlyArray<string>;
    reason: string;
  }): number {
    let count = 0;
    const targetIds = opts.callIds ? new Set(opts.callIds) : null;
    for (const [id, run] of this.workerRuns.entries()) {
      if (targetIds && !targetIds.has(id)) continue;
      if (opts.onlyMutating && run.intent.isReadOnlyCacheable) continue;
      this.cancelledCallIds.add(id);
      if (!run.controller.signal.aborted) {
        try {
          run.controller.abort(new TurnCancelledError(opts.reason));
        } catch {
          // Ignore abort listener errors
        }
        count += 1;
        this.sendToClient({
          type: 'turn_cancelled',
          artifactId: run.artifactId,
          reason: opts.reason,
        });
      }
    }
    return count;
  }

  private releaseActiveCancelWindows(): number {
    let released = 0;
    for (const run of this.workerRuns.values()) {
      if (run.inCancelWindow && !run.releaseController.signal.aborted) {
        run.releaseController.abort();
        released += 1;
      }
    }
    return released;
  }

  private hasActiveCancelWindow(): boolean {
    for (const run of this.workerRuns.values()) {
      if (run.inCancelWindow && !run.controller.signal.aborted) return true;
    }
    return false;
  }

  hydrateFromRecoverySnapshot(snapshot: LiveVoiceRecoverySnapshot): void {
    this.sharedMemory = snapshot.sharedMemory;
    this.pendingConfirmation = snapshot.pendingConfirmation;
    this.activeHistoryContext = snapshot.activeHistoryContext;
    if (snapshot.selectedNftArtwork) {
      this.selectedNftArtwork = snapshot.selectedNftArtwork;
    }
    if (snapshot.sessionResumptionHandle) {
      this.sessionResumptionHandle = snapshot.sessionResumptionHandle;
    }
    if (Array.isArray(snapshot.missedArtifacts) && snapshot.missedArtifacts.length > 0) {
      this.pendingReplayArtifacts = [...snapshot.missedArtifacts];
    }
    if (Array.isArray(snapshot.conversationHistory) && snapshot.conversationHistory.length > 0) {
      this.seedConversationHistory(snapshot.conversationHistory, { source: 'recovery' });
    }
  }

  private persistRecoverySnapshot(extraMissedArtifact?: Record<string, unknown>): void {
    if (!this.recoveryStore) return;
    this.recoveryStore.saveSnapshot(
      this.user,
      this.sessionCtx.sessionId,
      {
        conversationHistory: [...this.conversationHistory],
        sharedMemory: this.sharedMemory,
        pendingConfirmation: this.pendingConfirmation,
        activeHistoryContext: this.activeHistoryContext,
        selectedNftArtwork: this.selectedNftArtwork,
        sessionResumptionHandle: this.sessionResumptionHandle,
      },
      extraMissedArtifact
    );
  }

  get currentSessionResumptionHandle(): string | null {
    return this.sessionResumptionHandle;
  }

  private static normalizeTurnForMerge(content: string): string {
    return String(content || '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  }

  private static turnsMatchForMerge(
    existing: { role: 'user' | 'assistant'; content: string },
    incoming: { role: 'user' | 'assistant'; content: string }
  ): boolean {
    if (existing.role !== incoming.role) return false;
    const a = LiveVoiceSessionBridge.normalizeTurnForMerge(existing.content);
    const b = LiveVoiceSessionBridge.normalizeTurnForMerge(incoming.content);
    if (!a || !b) return false;
    if (a === b) return true;
    // Match frontend-truncated turns (e.g. 400-600 chars) against 1200-char server entries,
    // and match spoken transcripts ("I want to swap 200 LOFI to USDC") against tool args ("swap 200 LOFI to USDC")
    const minLen = Math.min(a.length, b.length);
    if (minLen >= 12) {
      const prefixLen = Math.min(minLen, 260);
      if (a.slice(0, prefixLen) === b.slice(0, prefixLen)) {
        return true;
      }
      if (a.includes(b) || b.includes(a)) {
        return true;
      }
    }
    return false;
  }

  seedConversationHistory(
    turns: Array<{ role: 'user' | 'assistant'; content: string }>,
    opts?: { source?: 'db' | 'recovery' | 'client_context' }
  ): void {
    if (!Array.isArray(turns) || turns.length === 0) return;
    const cleaned: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    for (const t of turns.slice(-30)) {
      const content = String(t?.content || '').trim();
      if (!content) continue;
      const role: 'user' | 'assistant' = t.role === 'user' ? 'user' : 'assistant';
      const prev = cleaned[cleaned.length - 1];
      if (prev && LiveVoiceSessionBridge.turnsMatchForMerge(prev, { role, content })) continue;
      cleaned.push({ role, content });
    }
    if (cleaned.length === 0) return;

    if (this.conversationHistory.length === 0) {
      for (const item of cleaned) {
        this.pushHistory(item.role, item.content, { markLiveTurn: false });
      }
      return;
    }

    // Suffix-aligned idempotent merge: locate the latest incoming turn already present
    // in `this.conversationHistory` so repeated `client_context` / recovery hydrations
    // NEVER re-append stale turns behind newer live voice turns.
    let matchedIncomingIdx = -1;
    let matchedExistingIdx = -1;
    for (let i = cleaned.length - 1; i >= 0; i -= 1) {
      const candidate = cleaned[i]!;
      for (let j = this.conversationHistory.length - 1; j >= 0; j -= 1) {
        if (LiveVoiceSessionBridge.turnsMatchForMerge(this.conversationHistory[j]!, candidate)) {
          matchedIncomingIdx = i;
          matchedExistingIdx = j;
          break;
        }
      }
      if (matchedIncomingIdx >= 0) break;
    }

    if (matchedIncomingIdx >= 0) {
      // All incoming turns are already in `conversationHistory` (or older than newer live turns) -> no-op!
      if (matchedIncomingIdx === cleaned.length - 1) {
        return;
      }
      const trailingNew = cleaned.slice(matchedIncomingIdx + 1);
      const existingAfterMatch = this.conversationHistory.slice(matchedExistingIdx + 1);
      // If the server already advanced past `matchedExistingIdx` during this live session,
      // never append a lagging client_context partial snapshot behind the server's newer assistant turn.
      if (
        opts?.source === 'client_context' &&
        this.hasRecordedLiveTurnInSession &&
        existingAfterMatch.length > 0
      ) {
        const hasNewAssistantAfterServer = trailingNew.some(
          (item) =>
            item.role === 'assistant' &&
            !existingAfterMatch.some((ex) => LiveVoiceSessionBridge.turnsMatchForMerge(ex, item))
        );
        if (!hasNewAssistantAfterServer) {
          return;
        }
      }
      for (const item of trailingNew) {
        const alreadyPresent = existingAfterMatch.some((ex) =>
          LiveVoiceSessionBridge.turnsMatchForMerge(ex, item)
        );
        if (alreadyPresent) continue;
        this.pushHistory(item.role, item.content, { markLiveTurn: false });
      }
      return;
    }

    // Zero overlap: during an active live session, ignore stale client_context snapshots
    // that have zero overlap with the active voice turns so they cannot bury live context.
    if (opts?.source === 'client_context' && this.hasRecordedLiveTurnInSession) {
      return;
    }

    for (const item of cleaned) {
      const last = this.conversationHistory[this.conversationHistory.length - 1];
      if (last && LiveVoiceSessionBridge.turnsMatchForMerge(last, item)) continue;
      this.pushHistory(item.role, item.content, { markLiveTurn: false });
    }
  }

  attachGeminiSession(session: GeminiLiveSessionLike, modelUsed: string, voiceName: string): void {
    this.geminiSession = session;
    if (this.conversationHistory.length > 0 && typeof session.sendClientContent === 'function') {
      const geminiTurns = buildGeminiLiveSeedTurns(this.conversationHistory, 16);
      if (geminiTurns.length > 0) {
        try {
          session.sendClientContent({
            turns: geminiTurns,
            turnComplete: false,
          });
        } catch {
          // Non-fatal if preview model ignores initial clientContent seeding
        }
      }
    }
    this.sendToClient({
      type: 'session_ready',
      model: modelUsed,
      voiceName,
    });
    if (this.pendingReplayArtifacts.length > 0) {
      const replay = [...this.pendingReplayArtifacts];
      this.pendingReplayArtifacts = [];
      this.sendToClient({
        type: 'session_resumed',
        missedArtifacts: replay,
      });
    }
  }

  get toolCallInFlight(): boolean {
    return this.activeWorkerCount > 0;
  }

  private sendToClient(payload: Record<string, unknown>): void {
    if (this.closed || this.clientWs.readyState !== WS_OPEN) return;
    try {
      this.clientWs.send(JSON.stringify(payload));
    } catch {
      // Ignore transient socket write error on teardown
    }
  }

  /**
   * Handles incoming JSON messages from the browser WebSocket:
   * - `audio_chunk`: 16kHz mono Int16 base64 PCM (gated automatically while a tool call is pending)
   * - `audio_stream_end`: Signals end of mic burst (e.g. user muted)
   * - `client_context`: Syncs visible History panel rows & pending transfer confirmation
   * - `ping`: Heartbeat keepalive
   */
  handleClientMessage(raw: string): void {
    if (this.closed) return;
    let msg: Record<string, any>;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'ping') {
      this.sendToClient({ type: 'pong' });
      return;
    }

    if (msg.type === 'client_backgrounded') {
      this.clientPlaybackSpeaking = false;
      this.persistRecoverySnapshot();
      return;
    }

    if (msg.type === 'client_context') {
      if ('activeHistoryContext' in msg) {
        this.activeHistoryContext = msg.activeHistoryContext || null;
      }
      if ('pendingConfirmation' in msg) {
        this.pendingConfirmation = msg.pendingConfirmation || null;
      }
      if ('selectedNftArtwork' in msg) {
        const cleanArt = sanitizeSelectedNftArtwork(msg.selectedNftArtwork);
        this.selectedNftArtwork = cleanArt;
        this.lastSyncedArtworkSig = cleanArt ? JSON.stringify(cleanArt) : '';
      }
      const userKeys = [
        this.user.gmail,
        this.user.address,
        this.user.agentId,
        this.user.sub,
        this.sessionCtx.vaultId,
      ];
      const cleanStellarDeviceG =
        typeof msg.stellarDeviceOwnerAddress === 'string' &&
        isValidStellarAccountId(msg.stellarDeviceOwnerAddress.trim())
          ? msg.stellarDeviceOwnerAddress.trim()
          : null;
      const cleanStellarOwner =
        typeof msg.stellarOwnerAddress === 'string' &&
        (isValidStellarAccountId(msg.stellarOwnerAddress.trim()) ||
          isValidStellarContractId(msg.stellarOwnerAddress.trim()))
          ? msg.stellarOwnerAddress.trim()
          : cleanStellarDeviceG;
      if (cleanStellarOwner) {
        const stellarNet = typeof msg.stellarNetwork === 'string' ? msg.stellarNetwork : undefined;
        void lookupCrossChainBindingForUser({
          chain: 'stellar',
          network: stellarNet,
          keys: userKeys,
        })
          .then((existing) => {
            if (existing?.owner_address && existing.owner_address !== cleanStellarOwner) {
              bindStellarOwnerForUser(userKeys, existing.owner_address);
              if (cleanStellarDeviceG) {
                bindStellarDeviceOwnerForUser(userKeys, cleanStellarDeviceG);
              } else if (isValidStellarAccountId(existing.owner_address)) {
                bindStellarDeviceOwnerForUser(userKeys, existing.owner_address);
              }
              return;
            }
            bindStellarOwnerForUser(userKeys, cleanStellarOwner);
            if (cleanStellarDeviceG) {
              bindStellarDeviceOwnerForUser(userKeys, cleanStellarDeviceG);
            }
            return bindStellarVaultForAuthenticatedUser({
              ownerAddress: cleanStellarOwner,
              network: stellarNet,
              user: { ...this.user, vaultId: this.sessionCtx.vaultId },
            });
          })
          .catch(() => {});
      }
      if (Array.isArray(msg.recentChatTurns) && msg.recentChatTurns.length > 0) {
        const cleanTurns = msg.recentChatTurns
          .slice(-20)
          .map((t: any) => ({
            role: t?.role === 'user' ? ('user' as const) : ('assistant' as const),
            content: String(t?.content || '').trim().slice(0, 600),
          }))
          .filter((t: { content: string }) => t.content.length > 0);
        if (cleanTurns.length > 0) {
          this.seedConversationHistory(cleanTurns, { source: 'client_context' });
          recordRecentChatTurnsInRam({
            userAddress: this.user.address,
            gmail: this.user.gmail,
            turns: cleanTurns,
          });
        }
      }
      return;
    }

    if (msg.type === 'barge_in') {
      const nowMs = Date.now();
      if (this.pendingOutputTranscript.trim()) {
        this.recordModelOutputForEchoFilter(this.pendingOutputTranscript, nowMs);
        this.flushInterruptedTurnToHistory();
        this.pendingOutputTranscript = '';
      }
      this.clientPlaybackSpeaking = false;
      this.clientPlaybackEndedAtMs = nowMs;
      this.bargeInUntilMs = nowMs + 4000;
      return;
    }

    if (msg.type === 'cancel_turn') {
      const aborted = this.abortWorkers({ onlyMutating: false, reason: 'user_cancel' });
      const orchCancelled = this.orchestrator ? this.orchestrator.cancel(this.user).cancelled : [];
      if (aborted === 0 && orchCancelled.length > 0) {
        this.sendToClient({
          type: 'turn_cancelled',
          reason: 'user_cancel',
        });
      }
      this.sendToClient({ type: 'agent_progress_clear' });
      return;
    }

    if (msg.type === 'cancel_task') {
      const taskId = typeof msg.taskId === 'string' ? msg.taskId.trim() : undefined;
      if (this.orchestrator) {
        const res = this.orchestrator.cancel(this.user, taskId);
        this.sendToClient({
          type: 'task_cancelled',
          cancelled: res.cancelled,
          spokenReply: res.spokenReply,
        });
      }
      return;
    }

    if (msg.type === 'playback_state') {
      const speaking = Boolean(msg.speaking);
      const nowMs = Date.now();
      if (speaking && nowMs < this.bargeInUntilMs) {
        // Ignore stale playback_state=true arriving immediately after local barge-in
        return;
      }
      if (this.clientPlaybackSpeaking && !speaking) {
        this.clientPlaybackEndedAtMs = nowMs;
      }
      this.clientPlaybackSpeaking = speaking;
      if (!speaking) {
        this.flushPendingOrchestratorPushes();
      }
      return;
    }

    if (msg.type === 'audio_chunk') {
      // Gate mic PCM during worker execution ONLY under blocking-tool fallback (1008 prevention);
      // under NON_BLOCKING tools (default), audio flows so the user can interrupt or correct.
      const blockingWorkerGate = !this.useNonBlockingTools && this.activeWorkerCount > 0;
      const playbackGate = this.clientPlaybackSpeaking && Date.now() >= this.bargeInUntilMs;
      if (!this.geminiSession || blockingWorkerGate || playbackGate) return;
      const base64 = typeof msg.data === 'string' ? msg.data : '';
      if (!base64) return;
      try {
        this.geminiSession.sendRealtimeInput({
          audio: {
            data: base64,
            mimeType: 'audio/pcm;rate=16000',
          },
        });
      } catch {
        // Ignore if upstream socket is closing
      }
      return;
    }

    if (msg.type === 'wake_prompt' && typeof msg.text === 'string') {
      const wakeText = msg.text.trim();
      if (!wakeText || !this.geminiSession || (!this.useNonBlockingTools && this.activeWorkerCount > 0)) {
        return;
      }
      try {
        this.geminiSession.sendRealtimeInput({ text: wakeText });
      } catch {
        // Ignore if upstream socket is closing
      }
      return;
    }

    // Unified Text-in-Live Turn: when the user types while Gemini Live is active, run actionable
    // iWallet / NFT / mint / chart / DeFi turns directly through the exact same execution pipeline
    // as `/api/chat` (so interactive displays render immediately with zero tool-skip risk) and let
    // Gemini Live speak the concise voice response; route pure chatty turns straight to Gemini Live.
    if (msg.type === 'user_text_turn' && typeof msg.text === 'string') {
      const text = msg.text.trim();
      if (!text) return;
      if (!this.geminiSession || typeof this.geminiSession.sendClientContent !== 'function') {
        this.sendToClient({ type: 'text_turn_fallback', text });
        return;
      }
      this.turnHandledToolCall = false;
      this.pendingInputTranscript = '';
      this.lastInterimInputTranscript = '';
      this.pendingOutputTranscript = '';

      if (
        isSkippedActionableLiveVoiceTurn(text, '', this.selectedNftArtwork, {
          hasPendingConfirmation: Boolean(this.pendingConfirmation),
          recentHistory: this.conversationHistory,
        })
      ) {
        this.pendingTypedUserText = '';
        this.turnHandledToolCall = true;
        void this.recoverStalledVoiceTurn(text, { skipEmitUserTranscript: true });
        return;
      }

      this.pushHistory('user', text);
      this.pendingTypedUserText = text;
      this.sendToClient({
        type: 'ai_state',
        state: 'thinking',
        status: 'Thinking…',
      });
      try {
        this.geminiSession.sendClientContent({
          turns: [{ role: 'user', parts: [{ text }] }],
          turnComplete: true,
        });
      } catch {
        this.pendingTypedUserText = '';
        this.sendToClient({ type: 'text_turn_fallback', text });
      }
      return;
    }

    // Silent Cross-Modal Sync: when the user uses HTTP /api/chat (e.g. Studio buttons or typing
    // while mic is muted/standby), record the completed turn in server-side conversationHistory &
    // recovery snapshot so tool workers stay 100% synced.
    // IMPORTANT: Do NOT call `geminiSession.sendClientContent({ ..., turnComplete: false })` here!
    // On `gemini-2.5-flash-native-audio-preview-*`, repeated mid-session `sendClientContent` calls
    // with `turnComplete: false` leave the upstream turn state unclosed and cause subsequent
    // `sendRealtimeInput` mic audio bursts to be silently ignored.
    if (
      msg.type === 'sync_text_turn' &&
      typeof msg.userText === 'string' &&
      typeof msg.agentReply === 'string'
    ) {
      const uText = msg.userText.trim();
      const aText = msg.agentReply.trim();
      if (uText) this.pushHistory('user', uText);
      if (aText) this.pushHistory('assistant', aText);
      recordRecentChatTurnsInRam({
        userAddress: this.user.address,
        gmail: this.user.gmail,
        turns: [
          ...(uText ? [{ role: 'user' as const, content: uText }] : []),
          ...(aText ? [{ role: 'assistant' as const, content: aText }] : []),
        ],
      });
      this.persistRecoverySnapshot();
      return;
    }

    if (msg.type === 'audio_stream_end') {
      // Forward audio_stream_end during non-blocking workers (so muting flushes VAD cleanly);
      // keep blocking-tool fallback gate intact.
      if (!this.geminiSession || (!this.useNonBlockingTools && this.activeWorkerCount > 0)) return;
      try {
        this.geminiSession.sendRealtimeInput({ audioStreamEnd: true });
      } catch {
        // Ignore
      }
    }
  }

  private recordModelOutputForEchoFilter(text: string, nowMs = Date.now()): void {
    const clean = String(text || '').trim();
    if (!clean) return;
    this.recentModelOutputs.push({ text: clean, atMs: nowMs });
    const cutoff = nowMs - 12_000;
    this.recentModelOutputs = this.recentModelOutputs
      .filter((entry) => entry.atMs >= cutoff)
      .slice(-4);
  }

  private getActiveRecentAiOutputs(nowMs = Date.now()): string[] {
    const cutoff = nowMs - 12_000;
    const out: string[] = [];
    if (this.pendingOutputTranscript.trim()) {
      out.push(this.pendingOutputTranscript.trim());
    }
    for (const entry of this.recentModelOutputs) {
      if (entry.atMs >= cutoff && entry.text) {
        out.push(entry.text);
      }
    }
    return out;
  }

  private isWithinEchoFilterWindow(nowMs = Date.now()): boolean {
    return (
      this.clientPlaybackSpeaking ||
      Boolean(this.pendingOutputTranscript.trim()) ||
      (this.clientPlaybackEndedAtMs > 0 && nowMs - this.clientPlaybackEndedAtMs <= 4500) ||
      (this.lastModelAudioSentAtMs > 0 && nowMs - this.lastModelAudioSentAtMs <= 6000)
    );
  }

  /**
   * Processes upstream `LiveServerMessage` frames from Gemini Live:
   * - Streams 24kHz PCM audio chunks & input/output transcriptions down to the browser
   * - Propagates `interrupted` immediately for <10ms barge-in audio cutoff
   * - Executes `execute_iwallet_action` (via OpenAI `AgentService`) & `navigate_history_panel`
   */
  async handleGeminiServerMessage(message: LiveServerMessage): Promise<void> {
    if (this.closed) return;

    const resumptionUpdate = (message as any)?.sessionResumptionUpdate;
    if (resumptionUpdate?.resumable && typeof resumptionUpdate.newHandle === 'string') {
      this.sessionResumptionHandle = resumptionUpdate.newHandle;
      this.persistRecoverySnapshot();
    }

    const goAway = (message as any)?.goAway;
    if (goAway) {
      this.persistRecoverySnapshot();
      this.sendToClient({
        type: 'status',
        text: 'Refreshing live voice session…',
      });
    }

    const sc = message.serverContent;
    if (sc) {
      const nowMs = Date.now();
      if (sc.interrupted) {
        if (this.pendingOutputTranscript.trim()) {
          this.recordModelOutputForEchoFilter(this.pendingOutputTranscript, nowMs);
          this.flushInterruptedTurnToHistory();
        }
        this.pendingOutputTranscript = '';
        this.sendToClient({ type: 'interrupted' });
      }

      const interimIn = sanitizeEnglishTranscript(sc.interimInputTranscription?.text || '');
      if (interimIn.trim()) {
        const echoOutputs = this.isWithinEchoFilterWindow(nowMs)
          ? this.getActiveRecentAiOutputs(nowMs)
          : [];
        if (!isLikelySelfEchoTranscript(interimIn, echoOutputs)) {
          if (!this.pendingInputTranscript && !this.lastInterimInputTranscript) {
            this.turnAudioChunksSent = 0;
          }
          this.lastInterimInputTranscript = interimIn.trim();
          this.sendToClient({
            type: 'input_transcript',
            text: this.lastInterimInputTranscript,
            final: false,
          });
          this.maybeStartSpeculativeBalanceFetch(this.lastInterimInputTranscript);
        }
      }

      const finalIn = sanitizeEnglishTranscript(sc.inputTranscription?.text || '');
      if (finalIn) {
        const hadPendingBefore = Boolean(this.pendingInputTranscript.trim());
        const nextPending =
          this.pendingInputTranscript &&
          !/\s$/.test(this.pendingInputTranscript) &&
          !/^\s/.test(finalIn)
            ? `${this.pendingInputTranscript} ${finalIn}`
            : `${this.pendingInputTranscript}${finalIn}`;
        const echoOutputs = this.isWithinEchoFilterWindow(nowMs)
          ? this.getActiveRecentAiOutputs(nowMs)
          : [];
        const isEcho =
          echoOutputs.length > 0 &&
          (isLikelySelfEchoTranscript(finalIn, echoOutputs) ||
            isLikelySelfEchoTranscript(nextPending, echoOutputs));

        if (isEcho) {
          if (this.pendingInputTranscript) {
            this.pendingInputTranscript = '';
            this.lastInterimInputTranscript = '';
            this.sendToClient({
              type: 'input_transcript',
              text: '',
              final: false,
            });
          }
        } else {
          if (!hadPendingBefore) {
            this.turnAudioChunksSent = 0;
          }
          this.awaitingClientZkProof = false;
          this.pendingInputTranscript = nextPending;
          this.lastInterimInputTranscript = nextPending.trim();
          this.sendToClient({
            type: 'input_transcript',
            text: this.pendingInputTranscript.trim(),
            final: false,
          });
          this.maybeStartSpeculativeBalanceFetch(this.pendingInputTranscript.trim());
          // React immediately to spoken cancel/confirm interjections while a mutating worker is active
          if (this.activeWorkerCount > 0) {
            const kind = classifyInterjection(nextPending);
            if (kind === 'cancel') {
              this.abortWorkers({ onlyMutating: true, reason: 'user_interjection_cancel' });
              this.orchestrator?.cancel(this.user);
            } else if (kind === 'confirm') {
              this.releaseActiveCancelWindows();
            } else if (this.hasActiveCancelWindow()) {
              this.abortWorkers({ onlyMutating: true, reason: 'user_interjection_correction' });
            }
          }
        }
      }

      const outText = sanitizeEnglishTranscript(sc.outputTranscription?.text || '');
      if (outText) {
        if (
          this.pendingOutputTranscript &&
          !/\s$/.test(this.pendingOutputTranscript) &&
          !/^\s/.test(outText)
        ) {
          this.pendingOutputTranscript += ` ${outText}`;
        } else {
          this.pendingOutputTranscript += outText;
        }
        const scrubbedOut = stripInternalToolNames(this.pendingOutputTranscript.trim());
        const safeLiveOut =
          this.activeWorkerCount > 0 || this.awaitingClientZkProof
            ? stripPrematureCompletionClaims(scrubbedOut)
            : scrubbedOut;
        if (safeLiveOut) {
          this.sendToClient({
            type: 'output_transcript',
            text: safeLiveOut,
            final: false,
            ...(this.activeWorkerCount > 0 ? { workerPending: true } : {}),
          });
        }
      }

      if (sc.modelTurn?.parts) {
        for (const part of sc.modelTurn.parts) {
          if (part.inlineData?.data && part.inlineData.mimeType?.startsWith('audio/pcm')) {
            this.lastModelAudioSentAtMs = nowMs;
            this.turnAudioChunksSent += 1;
            this.sendToClient({
              type: 'audio_chunk',
              data: part.inlineData.data,
              mimeType: part.inlineData.mimeType,
            });
          }
        }
      }

      if (sc.turnComplete) {
        // Only check against PRIOR completed/interrupted model outputs here (never retroactively
        // against `pendingOutputTranscript`, which is the AI's reply to this very user turn).
        const typedUserFallback = this.pendingTypedUserText.trim();
        const rawUser =
          this.pendingInputTranscript.trim() ||
          this.lastInterimInputTranscript.trim() ||
          typedUserFallback;
        const cameFromTypedTurn =
          Boolean(typedUserFallback) &&
          !this.pendingInputTranscript.trim() &&
          !this.lastInterimInputTranscript.trim();
        const priorOutputsAtComplete = this.recentModelOutputs
          .filter((entry) => entry.atMs >= nowMs - 12_000 && entry.text)
          .map((entry) => entry.text);
        const cleanUser =
          rawUser &&
          !cameFromTypedTurn &&
          this.isWithinEchoFilterWindow(nowMs) &&
          isLikelySelfEchoTranscript(rawUser, priorOutputsAtComplete)
            ? ''
            : rawUser;
        const workerPending = this.activeWorkerCount > 0;
        const rawCleanAgent = stripInternalToolNames(this.pendingOutputTranscript.trim());
        const cleanAgent =
          workerPending || this.awaitingClientZkProof
            ? stripPrematureCompletionClaims(rawCleanAgent)
            : rawCleanAgent;
        if (rawCleanAgent) {
          this.recordModelOutputForEchoFilter(rawCleanAgent, nowMs);
        }
        const recentUserSpeechPrompt =
          this.lastEmittedUserSpeech && nowMs - this.lastEmittedUserSpeech.atMs <= 15_000
            ? this.lastEmittedUserSpeech.text
            : '';
        const stalledUserPrompt =
          !this.turnHandledToolCall &&
          !workerPending &&
          isStalledProcessingPromise(cleanAgent)
            ? resolveStalledRecoveryPrompt(
                cleanUser || recentUserSpeechPrompt,
                cleanAgent,
                this.conversationHistory,
                this.selectedNftArtwork
              )
            : '';
        const normalizedCleanUser = normalizeVoiceAsrTranscript(cleanUser);
        const unverifiedBalancePrompt =
          !this.turnHandledToolCall &&
          !workerPending &&
          isUnverifiedBalanceVoiceTurn(normalizedCleanUser, cleanAgent)
            ? normalizedCleanUser
            : '';
        const skippedActionablePrompt =
          !this.turnHandledToolCall &&
          !workerPending &&
          isSkippedActionableLiveVoiceTurn(normalizedCleanUser, cleanAgent, this.selectedNftArtwork, {
            hasPendingConfirmation: Boolean(this.pendingConfirmation),
            recentHistory: this.conversationHistory,
          })
            ? normalizedCleanUser
            : '';
        const recoveryPrompt =
          stalledUserPrompt || unverifiedBalancePrompt || skippedActionablePrompt;

        if (recoveryPrompt) {
          const displayUserPrompt =
            normalizedCleanUser || cleanUser || recentUserSpeechPrompt || recoveryPrompt;
          if (cleanUser && !cameFromTypedTurn) {
            this.emitFinalUserTranscript(displayUserPrompt);
          }
          // Clear any interim conversational output transcript before displaying the authoritative UI result
          this.sendToClient({
            type: 'output_transcript',
            text: '',
            final: false,
          });
          this.pendingInputTranscript = '';
          this.lastInterimInputTranscript = '';
          this.pendingTypedUserText = '';
          this.pendingOutputTranscript = '';
          this.turnHandledToolCall = true;
          await this.recoverStalledVoiceTurn(recoveryPrompt, {
            skipEmitUserTranscript: cameFromTypedTurn || Boolean(cleanUser),
            displayUserText: displayUserPrompt,
          });
          return;
        }

        if (cleanUser && !cameFromTypedTurn) {
          if (workerPending) {
            const interj = classifyInterjection(cleanUser);
            if (interj === 'cancel') {
              this.abortWorkers({ onlyMutating: true, reason: 'user_interjection_cancel' });
              this.orchestrator?.cancel(this.user);
            } else if (interj === 'confirm') {
              this.releaseActiveCancelWindows();
            } else if (this.hasActiveCancelWindow()) {
              this.abortWorkers({ onlyMutating: true, reason: 'user_interjection_correction' });
            }
          }
          this.emitFinalUserTranscript(cleanUser);
        }
        if (cleanAgent) {
          if (!workerPending && !this.turnHandledToolCall) {
            this.pushHistory('assistant', cleanAgent);
          }
          this.sendToClient({
            type: 'output_transcript',
            text: cleanAgent,
            final: true,
            ...(workerPending ? { workerPending: true } : {}),
          });
        }
        if (!this.turnHandledToolCall && !workerPending && cleanUser && cleanAgent) {
          this.agentService.ingestLiveVoiceTurn?.(this.user, cleanUser, cleanAgent);
        }
        this.turnHandledToolCall = workerPending;
        if (!workerPending) {
          this.turnAudioChunksSent = 0;
          if (this.lastEmittedUserSpeech && (cleanAgent || this.conversationHistory.length > 0)) {
            this.lastEmittedUserSpeech.hadAssistantTurnSince = true;
          }
        }
        this.pendingInputTranscript = '';
        this.lastInterimInputTranscript = '';
        this.pendingTypedUserText = '';
        this.pendingOutputTranscript = '';
        this.sendToClient({
          type: 'turn_complete',
          ...(workerPending ? { workerPending: true } : {}),
        });
        this.flushPendingOrchestratorPushes();
      }
    }

    const cancelledIds = (message as any)?.toolCallCancellation?.ids;
    if (Array.isArray(cancelledIds) && cancelledIds.length > 0) {
      const cleanIds = cancelledIds.map((id: unknown) => String(id || '').trim()).filter(Boolean);
      if (cleanIds.length > 0) {
        this.abortWorkers({ callIds: cleanIds, reason: 'user_interrupt' });
        this.sendToClient({ type: 'agent_progress_clear' });
      }
    }

    if (message.toolCall?.functionCalls && message.toolCall.functionCalls.length > 0) {
      await this.handleFunctionCalls(message.toolCall.functionCalls);
    }
  }

  /**
   * Preserves a non-tool conversational turn when the user interrupts (barges in on) Gemini Live
   * mid-sentence before `turnComplete` arrives (e.g. user says "swap LOFI", AI starts asking
   * "How much LOFI would you like to swap...", user interrupts with "200 to USDC").
   */
  private flushInterruptedTurnToHistory(): void {
    if (this.turnHandledToolCall || this.activeWorkerCount > 0) return;
    const partialOut = stripInternalToolNames(this.pendingOutputTranscript.trim());
    if (partialOut.length < 8) return;
    const rawUser =
      this.pendingInputTranscript.trim() ||
      this.lastInterimInputTranscript.trim() ||
      this.pendingTypedUserText.trim();
    if (rawUser) {
      const cleanUser = normalizeVoiceAsrTranscript(rawUser) || rawUser;
      this.emitFinalUserTranscript(cleanUser);
      this.pendingTypedUserText = '';
    }
    this.pushHistory('assistant', partialOut);
    if (this.lastEmittedUserSpeech) {
      this.lastEmittedUserSpeech.hadAssistantTurnSince = true;
    }
  }

  private pushHistory(
    role: 'user' | 'assistant',
    content: string,
    opts?: { markLiveTurn?: boolean }
  ): void {
    const clean = String(content || '').trim();
    if (!clean) return;
    if (opts?.markLiveTurn !== false) {
      this.hasRecordedLiveTurnInSession = true;
    }
    const bounded = clean.slice(0, 1200);
    const last = this.conversationHistory[this.conversationHistory.length - 1];
    if (last && LiveVoiceSessionBridge.turnsMatchForMerge(last, { role, content: bounded })) {
      if (bounded.length > last.content.length) {
        this.conversationHistory[this.conversationHistory.length - 1] = { role, content: bounded };
      }
      return;
    }
    this.conversationHistory.push({ role, content: bounded });
    if (this.conversationHistory.length > 36) {
      this.conversationHistory = this.conversationHistory.slice(-36);
    }
  }

  private emitFinalUserTranscript(
    rawText: string,
    opts?: { pushToHistory?: boolean }
  ): string {
    const clean = String(rawText || '').trim();
    this.pendingInputTranscript = '';
    this.lastInterimInputTranscript = '';
    if (!clean) return '';

    const nowMs = Date.now();
    const norm = clean.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const prev = this.lastEmittedUserSpeech;
    if (prev && !prev.hadAssistantTurnSince && nowMs - prev.atMs <= 3_500) {
      const prevNorm = prev.text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      if (
        prevNorm === norm ||
        (norm.length >= 6 && prevNorm.includes(norm)) ||
        (prevNorm.length >= 6 && norm.includes(prevNorm))
      ) {
        return clean;
      }
    }

    this.lastEmittedUserSpeech = { text: clean, atMs: nowMs, hadAssistantTurnSince: false };
    if (opts?.pushToHistory !== false) {
      this.pushHistory('user', clean);
    }
    this.sendToClient({
      type: 'input_transcript',
      text: clean,
      final: true,
    });
    return clean;
  }

  private flushPendingUserSpeech(fallbackRequestText?: string): string {
    const candidate = (
      this.pendingInputTranscript.trim() ||
      this.lastInterimInputTranscript.trim() ||
      String(fallbackRequestText || '').trim()
    ).trim();
    if (!candidate) return '';
    // Do not pre-push to conversationHistory here: handleFunctionCalls appends the completed
    // (user, assistant) turn after the worker finishes so history passed into AgentService stays clean.
    return this.emitFinalUserTranscript(candidate, { pushToHistory: false });
  }

  private createProgressForwarder(
    traceCollector?: AgentProgressEvent[]
  ): (event: AgentProgressEvent) => void {
    return (event: AgentProgressEvent) => {
      const enriched: AgentProgressEvent = {
        ...event,
        memoryVersion: event.memoryVersion || this.sharedMemory.versionTag,
      };
      if (traceCollector) {
        const idx = traceCollector.findIndex(
          (s) => s.runId === enriched.runId && s.stageId === enriched.stageId
        );
        if (idx >= 0) {
          traceCollector[idx] = enriched;
        } else {
          traceCollector.push(enriched);
        }
      }
      this.sendToClient({ type: 'agent_progress', event: enriched });
      this.sendToClient({
        type: 'ai_state',
        state: 'thinking',
        status: enriched.label,
      });
    };
  }

  private buildWorkerTraceSummary(traceSteps: ReadonlyArray<AgentProgressEvent>) {
    if (traceSteps.length === 0) return undefined;
    const latest = traceSteps[traceSteps.length - 1]!;
    const lineageSummary = summarizeSharedMemoryLineage(this.sharedMemory);
    const rawLabel = String(latest.workerLabel || '').trim();
    const safeWorkerLabel =
      !rawLabel || /\b(?:agents?|specialists?|workers?|orchestrators?)\b/i.test(rawLabel)
        ? 'iWallet'
        : sanitizeSinglePersonaText(rawLabel) || 'iWallet';
    return {
      workerLabel: safeWorkerLabel,
      elapsedMs: Math.max(...traceSteps.map((s) => s.elapsedMs)),
      stepsCount: traceSteps.length,
      memoryVersion: lineageSummary.versionTag,
      memoryLineage: [...lineageSummary.lineage],
      memoryHash: lineageSummary.stateHash,
      stages: traceSteps.map((s) => ({
        label: s.label,
        ...(s.detail ? { detail: s.detail } : {}),
        status: s.status,
      })),
    };
  }

  private createArtifactId(): string {
    return `art_${crypto.randomUUID().slice(0, 12)}`;
  }

  private claimFunctionCallId(callId?: string): boolean {
    const clean = typeof callId === 'string' ? callId.trim() : '';
    if (!clean) return true;
    if (this.handledFunctionCallIds.has(clean)) {
      return false;
    }
    this.handledFunctionCallIds.add(clean);
    if (this.handledFunctionCallIds.size > 64) {
      const oldest = this.handledFunctionCallIds.values().next().value;
      if (oldest) this.handledFunctionCallIds.delete(oldest);
    }
    return true;
  }

  private getFreshCachedWorkerOutcome(
    intentKey: string,
    nowMs = Date.now()
  ): CoalescedWorkerOutcome | null {
    const entry = this.recentReadOnlyWorkers.get(intentKey);
    if (!entry) return null;
    if (nowMs - entry.completedAtMs <= this.readOnlyCooldownMs) {
      return entry.outcome;
    }
    this.recentReadOnlyWorkers.delete(intentKey);
    return null;
  }

  private rememberReadOnlyWorkerOutcome(
    intentKey: string,
    outcome: CoalescedWorkerOutcome,
    nowMs = Date.now()
  ): void {
    if (outcome.status !== 'ok') return;
    this.recentReadOnlyWorkers.set(intentKey, { outcome, completedAtMs: nowMs });
    if (this.recentReadOnlyWorkers.size > 24) {
      const oldest = this.recentReadOnlyWorkers.keys().next().value;
      if (oldest) this.recentReadOnlyWorkers.delete(oldest);
    }
  }

  private async runDelegatedWalletTurn(
    requestText: string,
    onProgress?: (event: AgentProgressEvent) => void,
    /**
     * When provided, this turn is owned by the live browser session (it persists its own copy under the
     * same stable ids) so the server must not write it a second time. Closed-socket branches persist
     * explicitly via `ingestLiveVoiceTurn({ turnId })`.
     */
    turnId?: string,
    execOpts?: {
      signal?: AbortSignal;
      cancelWindow?: { ms: number; releaseSignal?: AbortSignal };
    }
  ) {
    let advancedByWorker: ImmutableSharedMemoryState | null = null;
    const turnOpts = {
      history: this.conversationHistory,
      pendingConfirmation: this.pendingConfirmation,
      activeHistoryContext: this.activeHistoryContext,
      selectedNftArtwork: this.selectedNftArtwork,
      sharedMemory: this.sharedMemory,
      onMemoryAdvance: (nextState: ImmutableSharedMemoryState) => {
        advancedByWorker = nextState;
        this.sharedMemory = nextState;
      },
      onProgress,
      ...(turnId ? { persistence: 'client-owned' as const, turnId } : {}),
      ...(execOpts?.signal ? { signal: execOpts.signal } : {}),
      ...(execOpts?.cancelWindow ? { cancelWindow: execOpts.cancelWindow } : {}),
    };
    const turnRes = await runWithExecutionContext(this.sessionCtx, () =>
      typeof this.agentService.runTurn === 'function'
        ? this.agentService.runTurn(this.sessionCtx, requestText, turnOpts)
        : this.agentService.runAgentTurn(requestText, false, turnOpts)
    );
    if (execOpts?.signal?.aborted) {
      throw new TurnCancelledError('Wallet worker cancelled');
    }
    if (!advancedByWorker) {
      this.sharedMemory = advanceSharedMemory(this.sharedMemory, {
        authorAgent: 'wallet-execution-agent',
        summary: turnRes.reply.slice(0, 140),
        observations: [
          {
            kind: 'execution',
            summary: turnRes.reply,
          },
        ],
      });
    }
    return turnRes;
  }

  private async recoverStalledVoiceTurn(
    userPrompt: string,
    opts?: { skipEmitUserTranscript?: boolean; displayUserText?: string }
  ): Promise<void> {
    if (this.closed) return;
    const shownUserText = (opts?.displayUserText || userPrompt).trim() || userPrompt;
    if (opts?.skipEmitUserTranscript) {
      const lastHist = this.conversationHistory[this.conversationHistory.length - 1];
      if (!(lastHist?.role === 'user' && lastHist.content === shownUserText.slice(0, 1200))) {
        this.pushHistory('user', shownUserText);
      }
    } else {
      this.emitFinalUserTranscript(shownUserText);
    }

    const isBalanceQuery = isDirectWalletBalanceQuery(userPrompt);
    const isNftMarketplacePrompt = Boolean(parseBrowseNftMarketplaceFastPath(userPrompt));
    const isNftStudioPrompt = Boolean(
      parseOpenNftArtStudioFastPath(userPrompt, this.selectedNftArtwork)
    );
    const domains = classifyTurnDomains(userPrompt, this.conversationHistory);
    const isExplicitCurveAction =
      /\b(?:launch|deploy|bonding\s*curve|tunnel|buy\s+from|sell\s+to|graduate)\b|\$[a-z]{2,10}\b/i.test(
        userPrompt
      );
    const useMarketWorker =
      !isBalanceQuery &&
      !isNftMarketplacePrompt &&
      !isNftStudioPrompt &&
      !isExplicitCurveAction &&
      Boolean(this.marketResearch) &&
      (domains.has('market_forecast') || domains.has('market_intel')) &&
      !domains.has('stellar_rail') &&
      !domains.has('near_intents') &&
      !domains.has('nft') &&
      !domains.has('transfer') &&
      !domains.has('bulk_transfer') &&
      !domains.has('deepbook_trade') &&
      !domains.has('history') &&
      !domains.has('chart_viz');

    const intent = buildWorkerIntentKey(useMarketWorker ? 'market' : 'wallet', userPrompt);
    const existingInFlight = this.inFlightWorkers.get(intent.key);
    if (existingInFlight) {
      // Another worker run is already executing this exact intent (e.g. concurrent toolCall) —
      // join without starting a second OpenAI+MCP call or emitting a duplicate turn_artifacts bubble.
      await existingInFlight.catch(() => undefined);
      return;
    }
    if (intent.isReadOnlyCacheable && this.getFreshCachedWorkerOutcome(intent.key)) {
      return;
    }

    // Supersede any in-flight mutating worker before launching a new stalled-turn recovery
    this.abortWorkers({ onlyMutating: true, reason: 'superseded' });

    let resolveShared!: (outcome: CoalescedWorkerOutcome) => void;
    const sharedPromise = new Promise<CoalescedWorkerOutcome>((resolve) => {
      resolveShared = resolve;
    });
    this.inFlightWorkers.set(intent.key, sharedPromise);

    const artifactId = this.createArtifactId();
    const runKey = `stalled:${artifactId}`;
    const controller = new AbortController();
    const releaseController = new AbortController();
    const workerRun = {
      controller,
      releaseController,
      intent,
      artifactId,
      inCancelWindow: false,
    };
    this.workerRuns.set(runKey, workerRun);

    let settledOutcome: CoalescedWorkerOutcome = {
      artifactId,
      replyText: '',
      spokenReply: 'Done. Check your screen for details.',
      status: 'error',
    };

    this.activeWorkerCount += 1;
    const traceCollector: AgentProgressEvent[] = [];
    const baseOnProgress = this.createProgressForwarder(traceCollector);
    const onProgress = (event: AgentProgressEvent) => {
      if (event.cancellable && event.status === 'running') {
        workerRun.inCancelWindow = true;
      } else if (event.stageId.startsWith('cancel_window') && event.status !== 'running') {
        workerRun.inCancelWindow = false;
      }
      baseOnProgress(event);
    };

    try {
      this.sendToClient({
        type: 'ai_state',
        state: 'thinking',
        status: useMarketWorker
          ? "I'm scanning live Sui market liquidity and building your outlook…"
          : buildFriendlyWorkerStatus([
              { name: 'execute_iwallet_action', args: { request: userPrompt } } as FunctionCall,
            ]),
      });

      let replyText = '';
      let spokenReply = '';
      let steps: any[] = [];
      let receipts: any[] = [];
      let charts: ChatChartSpec[] = [];
      let nftArtStudio: NftArtStudioPayload | null = null;
      let a2uiSurfaces: any[] = [];
      let policyId = '';
      let pendingDeposit: any = null;
      let pendingOwnerSend: any = null;
      let pendingTrustedRecipient: any = null;
      let pendingPolicyBudget: any = null;
      let pendingStellarZkIntent: any = null;
      let pendingNearIntentsSwap: any = null;
      let pendingZkIntents: any[] = [];
      let updatedVoicePersona: any = null;
      let historyPanel: Record<string, any> | null = null;
      let selectedHistoryRow: number | null | undefined = undefined;
      let asset: string | undefined;
      let horizon: string | undefined;

      if (useMarketWorker) {
        const res = await this.runDelegatedMarketResearch(userPrompt, { asset: 'AUTO' }, onProgress);
        if (controller.signal.aborted) {
          throw new TurnCancelledError('Stalled market turn cancelled');
        }
        replyText = res.reply;
        spokenReply = res.spokenReply;
        steps = res.steps;
        charts = res.charts;
        a2uiSurfaces = res.a2uiSurfaces || [];
        asset = res.asset;
        horizon = res.horizon;
      } else {
        const speculativeHit = isBalanceQuery
          ? await this.consumeSpeculativeBalanceIfFresh(userPrompt)
          : parsePureSuiPriceFastPath(userPrompt)
            ? await this.consumeSpeculativePriceIfFresh(userPrompt)
            : null;
        const turnRes =
          speculativeHit ||
          (await this.runDelegatedWalletTurn(userPrompt, onProgress, artifactId, {
            signal: controller.signal,
            cancelWindow:
              this.cancelWindowMs > 0
                ? { ms: this.cancelWindowMs, releaseSignal: releaseController.signal }
                : undefined,
          }));
        this.pendingConfirmation = turnRes.pendingConfirmation || null;
        policyId = turnRes.policyId || '';
        pendingDeposit = turnRes.pendingDeposit || null;
        pendingOwnerSend = turnRes.pendingOwnerSend || null;
        pendingTrustedRecipient = turnRes.pendingTrustedRecipient || null;
        pendingPolicyBudget = turnRes.pendingPolicyBudget || null;
        pendingStellarZkIntent = turnRes.pendingStellarZkIntent || null;
        pendingNearIntentsSwap = turnRes.pendingNearIntentsSwap || null;
        pendingZkIntents = Array.isArray(turnRes.pendingZkIntents) ? turnRes.pendingZkIntents : [];
        updatedVoicePersona = turnRes.updatedVoicePersona || null;
        historyPanel = turnRes.historyPanel || null;
        selectedHistoryRow = turnRes.selectedHistoryRow;
        if (historyPanel && Array.isArray(historyPanel.transactions)) {
          this.activeHistoryContext = {
            identityId: String(historyPanel.identityId || ''),
            handle: historyPanel.handle ? String(historyPanel.handle) : null,
            suinsName: historyPanel.suinsName ? String(historyPanel.suinsName) : null,
            isSelf: Boolean(historyPanel.isSelf),
            selectedRowNumber: selectedHistoryRow ?? null,
            rows: historyPanel.transactions.slice(0, 40).map((r: any) => ({
              rowNumber: Number(r.rowNumber),
              digest: String(r.digest || ''),
              category: String(r.category || 'other'),
              title: String(r.title || ''),
              subtitle: String(r.subtitle || ''),
              amountFormatted: r.amountFormatted ? String(r.amountFormatted) : null,
              timestamp: r.timestamp ? String(r.timestamp) : null,
              counterpartyHandle: r.counterpartyHandle ? String(r.counterpartyHandle) : null,
              spokenDetail: r.spokenDetail ? String(r.spokenDetail) : undefined,
            })),
          };
        }
        replyText = turnRes.reply;
        spokenReply = sanitizeForSpeech(turnRes.reply) || 'Done. Check your screen for details.';
        steps = turnRes.steps || [];
        receipts = turnRes.receipts || [];
        charts = Array.isArray(turnRes.charts) ? turnRes.charts : [];
        nftArtStudio = turnRes.nftArtStudio ?? null;
        a2uiSurfaces = Array.isArray(turnRes.a2uiSurfaces) ? turnRes.a2uiSurfaces : [];
        this.awaitingClientZkProof = pendingZkIntents.length > 0 && receipts.length === 0;
      }

      const hasPendingZkOnly = pendingZkIntents.length > 0 && receipts.length === 0;
      const hasInteractiveDisplay = Boolean(
        nftArtStudio || a2uiSurfaces.length > 0 || charts.length > 0
      );

      settledOutcome = {
        artifactId,
        replyText,
        spokenReply,
        status: hasPendingZkOnly ? 'pending_device_zk' : 'ok',
        ...(useMarketWorker ? { asset, horizon } : {}),
      };
      if (intent.isReadOnlyCacheable && !hasInteractiveDisplay) {
        this.rememberReadOnlyWorkerOutcome(intent.key, settledOutcome);
      }

      this.pushHistory('assistant', replyText);
      if (this.lastEmittedUserSpeech) {
        this.lastEmittedUserSpeech.hadAssistantTurnSince = true;
      }
      const workerTrace = this.buildWorkerTraceSummary(traceCollector);
      const safeReplyText = sanitizeUserFacingReply(replyText, steps);
      const stalledArtifactPayload: Record<string, unknown> = {
        type: 'turn_artifacts',
        artifactId,
        userText: shownUserText,
        reply: safeReplyText,
        steps,
        receipts,
        ...(charts.length > 0 ? { charts } : {}),
        ...(nftArtStudio ? { nftArtStudio } : {}),
        ...(a2uiSurfaces.length > 0 ? { a2uiSurfaces } : {}),
        ...(workerTrace ? { workerTrace } : {}),
        policyId,
        pendingDeposit,
        pendingConfirmation: this.pendingConfirmation,
        ...(pendingOwnerSend ? { pendingOwnerSend } : {}),
        ...(pendingTrustedRecipient ? { pendingTrustedRecipient } : {}),
        ...(pendingPolicyBudget ? { pendingPolicyBudget } : {}),
        ...(pendingStellarZkIntent ? { pendingStellarZkIntent } : {}),
        ...(pendingNearIntentsSwap ? { pendingNearIntentsSwap } : {}),
        pendingZkIntents,
        updatedVoicePersona,
        ...(historyPanel ? { historyPanel } : {}),
        ...(selectedHistoryRow !== undefined ? { selectedHistoryRow } : {}),
      };
      if (!this.closed && this.clientWs.readyState === WS_OPEN) {
        this.sendToClient(stalledArtifactPayload);
      } else {
        this.persistRecoverySnapshot(stalledArtifactPayload);
        if (!useMarketWorker) {
          this.agentService.ingestLiveVoiceTurn?.(
            this.user,
            userPrompt,
            safeReplyText,
            this.sessionCtx.sessionId,
            { steps, receipts, charts, nftArtStudio, a2uiSurfaces, turnId: artifactId }
          );
        }
      }
      this.sendToClient({ type: 'agent_progress_clear' });

      if (this.geminiSession && typeof this.geminiSession.sendClientContent === 'function') {
        this.geminiSession.sendClientContent({
          turns: [
            {
              role: 'user',
              parts: [
                {
                  text: isBalanceQuery
                    ? `[Authoritative live Sui chain balances for "${userPrompt}"]: ${spokenReply} State EVERY token symbol and numeric balance above verbatim in 1 concise first-person sentence. NEVER say "agent", "orchestrator", or "specialist", and do NOT call execute_iwallet_action or any tool again — the live balance above is already final.`
                    : hasInteractiveDisplay
                      ? `[Interactive UI is now visible on screen for "${userPrompt}"]: ${spokenReply}. Guide the user in 1 brief, warm first-person sentence pointing them to the interactive card on screen — do NOT ask verbally for details already shown on screen, do NOT say "agent", and do NOT call any tool again for this request.`
                      : hasPendingZkOnly
                        ? `[In progress for "${userPrompt}"]: ${stripPrematureCompletionClaims(spokenReply) || "I'm submitting that on Sui right now — just a moment."}. Relay this warmly in 1 short present-tense sentence without saying "ZK proof", "Groth16", or claiming completion yet, and do NOT call any tool again.`
                        : `[Live result ready for "${userPrompt}"]: ${spokenReply}. Deliver this naturally in 2-3 concise first-person sentences without saying "please be patient", "agent", or adding disclaimers, and do NOT call any tool again for this request.`,
                },
              ],
            },
          ],
          turnComplete: true,
        });
      } else if (this.geminiSession) {
        this.geminiSession.sendRealtimeInput({
          text: `[Live result — do not call any tool again]: ${spokenReply}`,
        });
      } else {
        this.sendToClient({ type: 'turn_complete' });
      }
    } catch (err) {
      const isCancelled =
        controller.signal.aborted ||
        err instanceof TurnCancelledError ||
        (err instanceof Error && err.name === 'AbortError');
      if (isCancelled) {
        settledOutcome = {
          artifactId,
          replyText: '',
          spokenReply: '',
          status: 'cancelled',
        };
        this.sendToClient({ type: 'agent_progress_clear' });
      } else {
        const errMsg = err instanceof Error ? err.message : String(err);
        settledOutcome = {
          artifactId,
          replyText: errMsg,
          spokenReply: `I ran into an error: ${sanitizeForSpeech(errMsg)}`,
          status: 'error',
        };
        this.sendToClient({ type: 'agent_progress_clear' });
        this.sendToClient({
          type: 'error',
          message: errMsg,
        });
        this.sendToClient({ type: 'turn_complete' });
      }
    } finally {
      this.workerRuns.delete(runKey);
      resolveShared(settledOutcome);
      if (this.inFlightWorkers.get(intent.key) === sharedPromise) {
        this.inFlightWorkers.delete(intent.key);
      }
      this.activeWorkerCount = Math.max(0, this.activeWorkerCount - 1);
      if (this.activeWorkerCount === 0) {
        this.flushPendingOrchestratorPushes();
      }
    }
  }

  private async runDelegatedMarketResearch(
    requestText: string,
    args: Record<string, any>,
    onProgress?: (event: AgentProgressEvent) => void
  ): Promise<{
    reply: string;
    spokenReply: string;
    steps: ToolExecutionStep[];
    charts: ChatChartSpec[];
    a2uiSurfaces: A2UISurfaceEnvelope[];
    asset: string;
    horizon: string;
  }> {
    if (this.marketResearch) {
      let advancedByWorker: ImmutableSharedMemoryState | null = null;
      const report = await runWithExecutionContext(this.sessionCtx, () =>
        this.marketResearch!.predictMarketOutlook({
          asset: args.asset ? String(args.asset).trim() : 'AUTO',
          horizon: args.horizon ? String(args.horizon).trim() : undefined,
          question: requestText,
          user: this.user,
          history: this.conversationHistory,
          includeChart: true,
          includePortfolioContext: Boolean(args.includePortfolioContext),
          sharedMemory: this.sharedMemory,
          onMemoryAdvance: (nextState) => {
            advancedByWorker = nextState;
            this.sharedMemory = nextState;
          },
          onProgress,
        })
      );
      if (!advancedByWorker) {
        this.sharedMemory = advanceSharedMemory(this.sharedMemory, {
          authorAgent: 'market-research-agent',
          summary: `${report.asset} ${report.horizon} ${report.directionalBias} (${report.confidenceScore}% conf)`,
          ...(report.userHoldings ? { walletSnapshot: report.userHoldings } : {}),
          ...(report.marketScan ? { marketScan: report.marketScan } : {}),
          latestForecast: {
            asset: report.asset,
            horizon: report.horizon,
            spotPriceUsd: report.spotPriceUsd,
            directionalBias: report.directionalBias,
            confidenceScore: report.confidenceScore,
            observedMarketSignals: report.observedMarketSignals || [],
            executiveSummary: report.executiveSummary,
          },
          observations: [
            {
              kind: 'forecast',
              summary: `${report.asset} at $${report.spotPriceUsd}: ${report.directionalBias} (${report.confidenceScore}% conf, ${report.horizon})`,
            },
          ],
        });
      }
      const spokenReply = buildSpokenResearchBrief(report);
      const step: ToolExecutionStep = {
        tool: 'predict_market_outlook',
        args: {
          asset: report.asset,
          horizon: report.horizon,
          question: requestText,
        },
        result: JSON.stringify(report),
      };
      const charts = report.forecastChart ? [report.forecastChart] : [];
      const a2uiSurfaces: A2UISurfaceEnvelope[] = report.noviceTradePlan
        ? [
            buildTradePlanA2UISurface({
              asset: report.asset,
              horizon: report.horizon,
              spotPriceUsd: report.spotPriceUsd,
              directionalBias: report.directionalBias,
              confidenceScore: report.confidenceScore,
              newsSentiment: report.newsSentiment || null,
              mlSignal: report.mlSignal || null,
              noviceTradePlan: report.noviceTradePlan,
            }),
          ]
        : [];
      this.agentService.ingestLiveVoiceTurn?.(
        this.user,
        requestText,
        spokenReply,
        this.sessionCtx.sessionId,
        { steps: [step], charts, a2uiSurfaces }
      );
      return {
        reply: spokenReply,
        spokenReply,
        steps: [step],
        charts,
        a2uiSurfaces,
        asset: report.asset,
        horizon: report.horizon,
      };
    }

    // Backward-compatible fallback when bridge is instantiated without MarketResearchAgentService
    const turnRes = await this.runDelegatedWalletTurn(requestText, onProgress);
    const cleanSpoken = sanitizeForSpeech(turnRes.reply);
    return {
      reply: turnRes.reply,
      spokenReply: cleanSpoken || 'Completed market research. Check your screen for details.',
      steps: (turnRes.steps || []) as ToolExecutionStep[],
      charts: Array.isArray(turnRes.charts) ? turnRes.charts : [],
      a2uiSurfaces: Array.isArray(turnRes.a2uiSurfaces) ? turnRes.a2uiSurfaces : [],
      asset: String(args.asset || 'SUI'),
      horizon: String(args.horizon || '7d'),
    };
  }

  private async handleFunctionCalls(calls: FunctionCall[]): Promise<void> {
    if (!this.geminiSession || this.closed) return;

    // Filter out duplicate function call IDs delivered on retried/overlapping frames
    const uniqueCalls = calls.filter((fc) => this.claimFunctionCallId(fc.id));
    if (uniqueCalls.length === 0) return;

    const hasMarketDelegate = uniqueCalls.some((c) => c.name === 'delegate_market_research');
    const hasActionCall = uniqueCalls.some(
      (c) =>
        c.name !== 'navigate_history_panel' &&
        c.name !== 'delegate_market_research' &&
        c.name !== 'task_status'
    );
    const schedulingField = this.useNonBlockingTools
      ? { scheduling: FunctionResponseScheduling.WHEN_IDLE }
      : {};

    // Check if ALL delegated calls in this batch are already covered by an active or freshly
    // completed worker (or instant `task_status`) so we avoid flashing redundant thinking spinners.
    const allCallsAlreadyCovered = uniqueCalls.every((fc) => {
      const name = fc.name || '';
      if (name === 'task_status') return true;
      if (name === 'navigate_history_panel' || name === 'user_decision') return false;
      const args = (fc.args && typeof fc.args === 'object' ? fc.args : {}) as Record<string, any>;
      const req = String(args.request || args.command || args.query || '').trim();
      if (!req) return false;
      const intent = buildWorkerIntentKey(
        name === 'delegate_market_research' ? 'market' : 'wallet',
        req
      );
      return (
        this.inFlightWorkers.has(intent.key) ||
        (intent.isReadOnlyCacheable && Boolean(this.getFreshCachedWorkerOutcome(intent.key)))
      );
    });

    this.activeWorkerCount += 1;
    const traceCollector: AgentProgressEvent[] = [];
    const onProgress = this.createProgressForwarder(traceCollector);
    const friendlyStatus = buildFriendlyWorkerStatus(uniqueCalls);
    if (!allCallsAlreadyCovered) {
      this.sendToClient({
        type: 'ai_state',
        state: 'thinking',
        status: friendlyStatus,
      });
    }

    const functionResponses: Array<{
      id?: string;
      name?: string;
      scheduling?: FunctionResponseScheduling;
      willContinue?: boolean;
      response: Record<string, unknown>;
    }> = [];

    const batchArtifactId = this.createArtifactId();
    const batchSteps: any[] = [];
    const batchReceipts: any[] = [];
    const batchCharts: ChatChartSpec[] = [];
    const batchZkIntents: any[] = [];
    const batchUserTexts: string[] = [];
    const batchReplies: string[] = [];
    let batchPolicyId = '';
    let batchPendingDeposit: any = null;
    let batchPendingConfirmation: PendingConfirmationState | null = this.pendingConfirmation;
    let batchPendingOwnerSend: any = null;
    let batchPendingTrustedRecipient: any = null;
    let batchPendingPolicyBudget: any = null;
    let batchPendingStellarZkIntent: any = null;
    let batchPendingNearIntentsSwap: any = null;
    let batchUpdatedVoicePersona: any = null;
    let batchHistoryPanel: Record<string, any> | null = null;
    let batchNftArtStudio: NftArtStudioPayload | null = null;
    const batchA2uiSurfaces: any[] = [];
    let batchSelectedHistoryRow: number | null | undefined = undefined;
    let emitArtifacts = false;

    const pushCoalescedToolResponse = (
      fc: FunctionCall,
      name: string,
      outcome: CoalescedWorkerOutcome
    ) => {
      if (outcome.status === 'cancelled') {
        return;
      }
      if (outcome.status === 'pending_device_zk') {
        functionResponses.push({
          id: fc.id,
          name,
          ...schedulingField,
          response: {
            status: 'pending_device_zk',
            deduplicated: true,
            completedOnChain: false,
            memoryVersion: this.sharedMemory.versionTag,
            spokenReply:
              outcome.safePresentReply ||
              outcome.spokenReply ||
              "I'm working on that for you right now.",
            instruction:
              'This request is already being processed and displayed to the user. Do NOT repeat the full answer or claim it is complete yet.',
          },
        });
        return;
      }
      if (outcome.status === 'error') {
        functionResponses.push({
          id: fc.id,
          name,
          ...schedulingField,
          response: {
            status: 'error',
            deduplicated: true,
            spokenReply: outcome.spokenReply,
          },
        });
        return;
      }
      functionResponses.push({
        id: fc.id,
        name,
        ...schedulingField,
        response: {
          status: 'ok',
          deduplicated: true,
          ...(outcome.asset ? { asset: outcome.asset } : {}),
          ...(outcome.horizon ? { horizon: outcome.horizon } : {}),
          memoryVersion: this.sharedMemory.versionTag,
          spokenReply: outcome.spokenReply || 'Done. Check your screen for details.',
          instruction:
            'This request was already executed and displayed on screen. Do NOT repeat the full response unless the user asks a follow-up.',
        },
      });
    };

    // Keep client WebSocket alive with periodic heartbeat frames while long-running Move/NFT/DeFi
    // worker actions execute (prevents proxy/browser idle timeouts during 10-30s on-chain publish).
    const workerKeepaliveTimer = setInterval(() => {
      if (!this.closed && this.clientWs.readyState === WS_OPEN) {
        this.sendToClient({ type: 'pong' });
      }
    }, 10_000);
    workerKeepaliveTimer.unref?.();

    try {
      for (const fc of uniqueCalls) {
        const name = fc.name || '';
        const args = (fc.args && typeof fc.args === 'object' ? fc.args : {}) as Record<string, any>;

        if (name === 'navigate_history_panel') {
          const navResult = this.executeHistoryNavigation(args);
          functionResponses.push({
            id: fc.id,
            name,
            response: navResult,
          });
          continue;
        }

        if (name === 'task_status') {
          const statusRes = this.orchestrator
            ? this.orchestrator.status(
                this.user,
                typeof args.taskId === 'string' ? args.taskId.trim() : undefined
              )
            : {
                found: false,
                activeTasks: [],
                spokenReply:
                  this.activeWorkerCount > 0
                    ? 'A task is currently running.'
                    : 'You have no active tasks right now.',
              };
          functionResponses.push({
            id: fc.id,
            name,
            response: {
              status: 'ok',
              found: statusRes.found,
              ...(statusRes.task ? { task: statusRes.task } : {}),
              activeCount: statusRes.activeTasks.length,
              spokenReply: statusRes.spokenReply,
              instruction: 'Relay spokenReply briefly in 1 short sentence.',
            },
          });
          continue;
        }

        if (name === 'user_decision') {
          const rawDec = String(args.decision || '').trim().toLowerCase();
          const decision: UserDecisionKind =
            rawDec === 'cancel' || rawDec === 'confirm' || rawDec === 'modify' || rawDec === 'choose'
              ? rawDec
              : 'cancel';
          const taskId = typeof args.taskId === 'string' ? args.taskId.trim() : undefined;
          const detail = typeof args.detail === 'string' ? args.detail.trim() : undefined;
          const decisionSpoken = normalizeVoiceAsrTranscript(
            this.flushPendingUserSpeech(detail || decision)
          );
          this.speculativeBalance = null;
          this.speculativePrice = null;

          if (this.orchestrator) {
            const decisionCallId = (fc.id && String(fc.id).trim()) || undefined;
            const decisionFriendly = buildFriendlyWorkerStatus([fc]);
            const decisionStream =
              decisionCallId && decision !== 'cancel'
                ? this.startStreamingCallTracking(decisionCallId, name, decisionFriendly)
                : null;
            const decisionRespIdxBefore = functionResponses.length;
            const decisionOnProgress = (event: AgentProgressEvent) => {
              if (
                decisionStream &&
                event.status === 'running' &&
                event.stageId !== 'routing' &&
                event.stageId !== 'synthesis' &&
                event.label
              ) {
                const cleanStep = sanitizeSinglePersonaText(event.label);
                if (cleanStep) {
                  decisionStream.latestOrchestrationText = cleanStep;
                }
              }
              onProgress(event);
            };
            try {
              this.turnHandledToolCall = true;
              const decRes = await this.orchestrator.decide({
                user: this.user,
                sessionId: this.sessionCtx.sessionId,
                taskId,
                callId: decisionCallId,
                decision,
                detail,
                sharedMemory: this.sharedMemory,
                history: this.conversationHistory,
                pendingConfirmation: this.pendingConfirmation,
                activeHistoryContext: this.activeHistoryContext,
                selectedNftArtwork: this.selectedNftArtwork,
                onProgress: decisionOnProgress,
                onMemoryAdvance: (next) => {
                  this.sharedMemory = next;
                },
              });
              if (decRes.outcome && !decRes.outcome.usedFallbackToLegacy) {
                const out = decRes.outcome;
                this.sharedMemory = out.sharedMemory;
                this.pendingConfirmation = out.pendingConfirmation;
                batchPendingConfirmation = out.pendingConfirmation;
                emitArtifacts = true;
                batchUserTexts.push(detail || decision);
                batchReplies.push(out.reply);
                if (out.steps.length) batchSteps.push(...out.steps);
                if (out.receipts.length) batchReceipts.push(...out.receipts);
                if (out.charts.length) batchCharts.push(...out.charts);
                if (out.nftArtStudio) batchNftArtStudio = out.nftArtStudio;
                if (out.a2uiSurfaces?.length) batchA2uiSurfaces.push(...out.a2uiSurfaces);
                if (out.pendingZkIntents.length) batchZkIntents.push(...out.pendingZkIntents);
                if (out.policyId) batchPolicyId = out.policyId;
                if (out.pendingDeposit) batchPendingDeposit = out.pendingDeposit;
                if (out.pendingOwnerSend) batchPendingOwnerSend = out.pendingOwnerSend;
                if (out.pendingTrustedRecipient) {
                  batchPendingTrustedRecipient = out.pendingTrustedRecipient;
                }
                if (out.pendingPolicyBudget) {
                  batchPendingPolicyBudget = out.pendingPolicyBudget;
                }
                if (out.updatedVoicePersona) batchUpdatedVoicePersona = out.updatedVoicePersona;
                if (out.historyPanel) batchHistoryPanel = out.historyPanel;
                if (out.selectedHistoryRow !== undefined) {
                  batchSelectedHistoryRow = out.selectedHistoryRow;
                }
                this.pushHistory('user', detail || decision);
                this.pushHistory('assistant', out.reply);
                this.awaitingClientZkProof = out.responseStatus === 'pending_device_zk';
                functionResponses.push({
                  id: fc.id,
                  name,
                  ...schedulingField,
                  response: {
                    status: decRes.outcome.responseStatus || 'ok',
                    decision: decRes.decision,
                    ...(decRes.taskId ? { taskId: decRes.taskId } : {}),
                    memoryVersion: this.sharedMemory.versionTag,
                    spokenReply: decRes.spokenReply,
                    instruction: decRes.instruction,
                  },
                });
              } else if (decRes.outcome?.usedFallbackToLegacy) {
                const taskRecord = decRes.taskId
                  ? this.orchestrator.registry.getTask(this.user, decRes.taskId)
                  : null;
                const fallbackReq = this.pendingConfirmation
                  ? 'yes'
                  : (detail || taskRecord?.request || 'yes confirm').trim();
                const runFallback = () =>
                  this.runDelegatedWalletTurn(fallbackReq, decisionOnProgress, batchArtifactId);
                const turnRes =
                  decision === 'confirm'
                    ? await runWithServerConfirmedTransfer(runFallback)
                    : await runFallback();
                this.pendingConfirmation = turnRes.pendingConfirmation || null;
                batchPendingConfirmation = this.pendingConfirmation;
                emitArtifacts = true;
                batchUserTexts.push(detail || decision);
                batchReplies.push(turnRes.reply);
                if (Array.isArray(turnRes.steps) && turnRes.steps.length) {
                  batchSteps.push(...turnRes.steps);
                }
                if (Array.isArray(turnRes.receipts) && turnRes.receipts.length) {
                  batchReceipts.push(...turnRes.receipts);
                }
                if (Array.isArray(turnRes.charts) && turnRes.charts.length) {
                  batchCharts.push(...turnRes.charts);
                }
                if (turnRes.nftArtStudio) batchNftArtStudio = turnRes.nftArtStudio;
                if (Array.isArray(turnRes.a2uiSurfaces) && turnRes.a2uiSurfaces.length) {
                  batchA2uiSurfaces.push(...turnRes.a2uiSurfaces);
                }
                if (Array.isArray(turnRes.pendingZkIntents) && turnRes.pendingZkIntents.length) {
                  batchZkIntents.push(...turnRes.pendingZkIntents);
                }
                if (turnRes.policyId) batchPolicyId = turnRes.policyId;
                if (turnRes.pendingDeposit) batchPendingDeposit = turnRes.pendingDeposit;
                if (turnRes.pendingOwnerSend) batchPendingOwnerSend = turnRes.pendingOwnerSend;
                if (turnRes.pendingTrustedRecipient) {
                  batchPendingTrustedRecipient = turnRes.pendingTrustedRecipient;
                }
                if (turnRes.pendingPolicyBudget) {
                  batchPendingPolicyBudget = turnRes.pendingPolicyBudget;
                }
                if (turnRes.pendingStellarZkIntent) {
                  batchPendingStellarZkIntent = turnRes.pendingStellarZkIntent;
                }
                if (turnRes.pendingNearIntentsSwap) {
                  batchPendingNearIntentsSwap = turnRes.pendingNearIntentsSwap;
                }
                if (turnRes.updatedVoicePersona) {
                  batchUpdatedVoicePersona = turnRes.updatedVoicePersona;
                }
                this.pushHistory('user', fallbackReq);
                this.pushHistory('assistant', turnRes.reply);
                const hasPendingZkOnly =
                  Array.isArray(turnRes.pendingZkIntents) &&
                  turnRes.pendingZkIntents.length > 0 &&
                  (!Array.isArray(turnRes.receipts) || turnRes.receipts.length === 0);
                const hasPendingPasskeyOnly =
                  (turnRes.pendingOwnerSend?.mode === 'prepared' ||
                    Boolean(turnRes.pendingTrustedRecipient) ||
                    turnRes.pendingPolicyBudget?.mode === 'prepared') &&
                  (!Array.isArray(turnRes.receipts) || turnRes.receipts.length === 0);
                this.awaitingClientZkProof = hasPendingZkOnly;
                const fallbackSpoken =
                  sanitizeForSpeech(turnRes.reply) || 'Done. Check your screen for details.';
                functionResponses.push({
                  id: fc.id,
                  name,
                  ...schedulingField,
                  response: {
                    status: hasPendingPasskeyOnly
                      ? 'pending_passkey_direct_send'
                      : hasPendingZkOnly
                        ? 'pending_device_zk'
                        : 'ok',
                    decision: decRes.decision,
                    ...(decRes.taskId ? { taskId: decRes.taskId } : {}),
                    memoryVersion: this.sharedMemory.versionTag,
                    spokenReply: fallbackSpoken,
                    instruction: hasPendingZkOnly
                      ? 'This request is still in progress and has NOT finished yet. Let the user know warmly in 1 short present-tense sentence without technical jargon, and NEVER claim it is complete yet.'
                      : 'Deliver spokenReply warmly and concisely in 1-2 short first-person sentences without mentioning any internal agents.',
                  },
                });
              } else {
                const userDecisionSpoken = decisionSpoken || detail || decision;
                if (userDecisionSpoken) this.pushHistory('user', userDecisionSpoken);
                if (decRes.spokenReply) this.pushHistory('assistant', decRes.spokenReply);
                functionResponses.push({
                  id: fc.id,
                  name,
                  ...schedulingField,
                  response: {
                    status: 'ok',
                    decision: decRes.decision,
                    ...(decRes.taskId ? { taskId: decRes.taskId } : {}),
                    memoryVersion: this.sharedMemory.versionTag,
                    spokenReply: decRes.spokenReply,
                    instruction: decRes.instruction,
                  },
                });
              }
            } catch (err) {
              const errMsg = err instanceof Error ? err.message : String(err);
              functionResponses.push({
                id: fc.id,
                name,
                ...schedulingField,
                response: {
                  status: 'error',
                  spokenReply: `I ran into an error: ${sanitizeForSpeech(errMsg)}`,
                },
              });
            } finally {
              const hadDecisionInterim =
                decisionCallId && decisionStream
                  ? this.stopStreamingCallTracking(decisionCallId)
                  : false;
              if (hadDecisionInterim) {
                for (let idx = decisionRespIdxBefore; idx < functionResponses.length; idx++) {
                  const fr = functionResponses[idx];
                  if (fr && fr.id === fc.id) {
                    (fr as any).willContinue = false;
                  }
                }
              }
            }
          } else {
            functionResponses.push({
              id: fc.id,
              name,
              ...schedulingField,
              response: {
                status: 'ok',
                decision,
                spokenReply:
                  decision === 'cancel'
                    ? 'Cancelled that task.'
                    : 'Got it, relaying your choice now.',
              },
            });
          }
          continue;
        }

        const rawArgsRequest = normalizeVoiceAsrTranscript(
          String(args.request || args.command || args.query || '').trim()
        );
        const typedPrefix = this.pendingTypedUserText.trim();
        this.pendingTypedUserText = '';
        const spokenPrefix =
          typedPrefix || normalizeVoiceAsrTranscript(this.flushPendingUserSpeech(rawArgsRequest));
        // Always keep exact typed user text verbatim so Gemini Live can NEVER mangle typed
        // base58 Solana mints, 0x Sui addresses, or stress-test flags. Also preserve spoken
        // Solana/CoinGecko sub-intents whenever Gemini's paraphrase drops ANY mounted Solana tool
        // (e.g. dropping why-moved or due-diligence memo from a compound 3-part prompt).
        const droppedStellarCue =
          Boolean(spokenPrefix) &&
          (/(?:(?<![a-z])xlm\b|\bx\s+l\s+m\b|\b(?:stellar|lumens?|soroban|friendbot|stellar\s*expert|near\s*intents?)\b|\b[GC][A-Z2-7]{55}\b)/i.test(
            spokenPrefix
          ) &&
            !/(?:(?<![a-z])xlm\b|\bx\s+l\s+m\b|\b(?:stellar|lumens?|soroban|friendbot|near\s*intents?)\b|\b[GC][A-Z2-7]{55}\b)/i.test(
              rawArgsRequest
            ));
        const droppedNairaCue =
          Boolean(spokenPrefix) &&
          /\b(?:on[- ]?ramp(?:ing)?|off[- ]?ramp(?:ing)?|cash\s*out|naira|nair\s+(?:bank\s+)?account|ngn|nuban|linq|bank\s+transfer|nigerian\s+bank|opay|palmpay|kuda|moniepoint|gtbank|gtb|uba)\b|₦/i.test(
            spokenPrefix
          ) &&
          !/\b(?:on[- ]?ramp(?:ing)?|off[- ]?ramp(?:ing)?|cash\s*out|naira|nair\s+(?:bank\s+)?account|ngn|nuban|linq|bank\s+transfer|nigerian\s+bank|opay|palmpay|kuda|moniepoint|gtbank|gtb|uba)\b|₦/i.test(
            rawArgsRequest
          );
        const fabricatedCrossChainParams =
          Boolean(spokenPrefix) &&
          detectCrossChainFundingClarification(spokenPrefix, this.conversationHistory) !== null &&
          detectCrossChainFundingClarification(rawArgsRequest, this.conversationHistory) === null;
        const argsHasUniqueAudioCues = (() => {
          if (!spokenPrefix || !rawArgsRequest) return false;
          const sCues = extractFinancialCues(spokenPrefix);
          const aCues = extractFinancialCues(rawArgsRequest);
          const addedTok = [...aCues.tokens].some((t) => !sCues.tokens.has(t));
          const addedNum = [...aCues.numbers].some((n) => !sCues.numbers.has(n));
          const addedNaira =
            /\b(?:on[- ]?ramp|off[- ]?ramp|naira|ngn|nuban|linq|bank\s+transfer)\b|₦/i.test(
              rawArgsRequest
            ) &&
            !/\b(?:on[- ]?ramp|off[- ]?ramp|naira|ngn|nuban|linq|bank\s+transfer)\b|₦/i.test(
              spokenPrefix
            );
          return addedTok || addedNum || addedNaira;
        })();
        const preserveExactUtterance =
          Boolean(typedPrefix) ||
          ((droppedStellarCue || droppedNairaCue) && !argsHasUniqueAudioCues) ||
          fabricatedCrossChainParams ||
          (Boolean(spokenPrefix) &&
            matchesDeterministicFastPath(spokenPrefix, this.selectedNftArtwork) &&
            !matchesDeterministicFastPath(rawArgsRequest, this.selectedNftArtwork));
        const requestText = preserveExactUtterance
          ? spokenPrefix
          : (droppedStellarCue || droppedNairaCue) && argsHasUniqueAudioCues
            ? `${rawArgsRequest} (${spokenPrefix})`
            : resolveBestLiveActionRequest(spokenPrefix, rawArgsRequest);

        if (!requestText) {
          functionResponses.push({
            id: fc.id,
            name,
            response: {
              status: 'noop',
              spokenReply:
                name === 'delegate_market_research'
                  ? 'Which market trend, strategy, or prediction would you like me to analyze?'
                  : 'What action would you like me to run on your iWallet?',
            },
          });
          continue;
        }

        const requestDomains = classifyTurnDomains(requestText, this.conversationHistory);
        const isPureStellarRail = requestDomains.size === 1 && requestDomains.has('stellar_rail');
        const isPureNearIntents = requestDomains.size === 1 && requestDomains.has('near_intents');
        // Never allow Gemini Live's Sui-only `delegate_market_research` call to hijack a pure
        // Stellar or NEAR Intents cross-chain turn.
        const isMarketCall =
          name === 'delegate_market_research' &&
          !isPureStellarRail &&
          !isPureNearIntents;
        const effectiveToolArgs =
          isPureStellarRail || isPureNearIntents ? { request: requestText } : args;
        const intent = buildWorkerIntentKey(isMarketCall ? 'market' : 'wallet', requestText);

        // Invalidate any speculative read snapshot as soon as a non-matching or mutating action runs
        if (!intent.isReadOnlyCacheable || intent.key !== 'wallet:live_balance') {
          this.speculativeBalance = null;
        }
        if (!intent.isReadOnlyCacheable || !parsePureSuiPriceFastPath(requestText)) {
          this.speculativePrice = null;
        }

        // Single-flight coalescing: join an in-flight worker (or freshly completed read-only run)
        // for the same intent without spawning a duplicate OpenAI+MCP call or duplicate UI bubble.
        const existingInFlight = this.inFlightWorkers.get(intent.key);
        if (existingInFlight) {
          this.turnHandledToolCall = true;
          const outcome = await existingInFlight;
          pushCoalescedToolResponse(fc, name, outcome);
          continue;
        }
        const freshCached = intent.isReadOnlyCacheable
          ? this.getFreshCachedWorkerOutcome(intent.key)
          : null;
        if (freshCached) {
          this.turnHandledToolCall = true;
          pushCoalescedToolResponse(fc, name, freshCached);
          continue;
        }

        // Supersede any in-flight mutating workers so a corrected command wins cleanly
        // (read-only workers like balance or price checks are never aborted).
        this.abortWorkers({ onlyMutating: true, reason: 'superseded' });

        let resolveShared!: (outcome: CoalescedWorkerOutcome) => void;
        const sharedPromise = new Promise<CoalescedWorkerOutcome>((resolve) => {
          resolveShared = resolve;
        });
        this.inFlightWorkers.set(intent.key, sharedPromise);

        const callKey = (fc.id && String(fc.id).trim()) || `${batchArtifactId}:${name}`;
        const controller = new AbortController();
        const releaseController = new AbortController();
        const workerRun = {
          controller,
          releaseController,
          intent,
          artifactId: batchArtifactId,
          inCancelWindow: false,
        };
        this.workerRuns.set(callKey, workerRun);
        const callFriendlyStatus = buildFriendlyWorkerStatus([fc]);
        const streamingCallState = fc.id
          ? this.startStreamingCallTracking(callKey, name, callFriendlyStatus)
          : null;
        const responseIdxBefore = functionResponses.length;
        const workerOnProgress = (event: AgentProgressEvent) => {
          if (event.cancellable && event.status === 'running') {
            workerRun.inCancelWindow = true;
          } else if (event.stageId.startsWith('cancel_window') && event.status !== 'running') {
            workerRun.inCancelWindow = false;
          }
          if (
            streamingCallState &&
            event.status === 'running' &&
            event.stageId !== 'routing' &&
            event.stageId !== 'synthesis' &&
            event.label
          ) {
            const cleanStep = sanitizeSinglePersonaText(event.label);
            if (cleanStep) {
              streamingCallState.latestOrchestrationText = cleanStep;
            }
          }
          onProgress(event);
        };
        const voiceCancelWindow =
          this.cancelWindowMs > 0
            ? { ms: this.cancelWindowMs, releaseSignal: releaseController.signal }
            : undefined;

        let settledOutcome: CoalescedWorkerOutcome = {
          artifactId: batchArtifactId,
          replyText: '',
          spokenReply: 'Done. Check your screen for details.',
          status: 'error',
        };

        try {
          // Consume a fresh speculative read-only live balance or SUI price fetch (started while user spoke)
          // for ~0ms tool wait while staying 100% live from this exact utterance.
          if (
            !isMarketCall &&
            intent.key === 'wallet:live_balance' &&
            isPureLiveBalanceFastPathEligible(requestText)
          ) {
            const speculativeRes = await this.consumeSpeculativeBalanceIfFresh(requestText);
            if (speculativeRes && !controller.signal.aborted && !this.cancelledCallIds.has(callKey)) {
              this.turnHandledToolCall = true;
              emitArtifacts = true;
              batchUserTexts.push(requestText);
              batchReplies.push(speculativeRes.reply);
              if (Array.isArray(speculativeRes.steps)) batchSteps.push(...speculativeRes.steps);
              if (Array.isArray(speculativeRes.receipts)) batchReceipts.push(...speculativeRes.receipts);
              this.pushHistory('user', requestText);
              this.pushHistory('assistant', speculativeRes.reply);
              const finalSpoken =
                sanitizeForSpeech(speculativeRes.reply) || 'Done. Check your screen for details.';
              settledOutcome = {
                artifactId: batchArtifactId,
                replyText: speculativeRes.reply,
                spokenReply: finalSpoken,
                status: 'ok',
              };
              this.rememberReadOnlyWorkerOutcome(intent.key, settledOutcome);
              functionResponses.push({
                id: fc.id,
                name,
                ...schedulingField,
                response: {
                  status: 'ok',
                  memoryVersion: this.sharedMemory.versionTag,
                  spokenReply: finalSpoken,
                  instruction:
                    'Deliver spokenReply warmly and concisely in 1-2 short first-person sentences, preserving every token symbol and numeric balance verbatim without 0x hex hashes or mentioning any internal agents.',
                },
              });
              continue;
            }
          }

          if (!isMarketCall && parsePureSuiPriceFastPath(requestText)) {
            const speculativePriceRes = await this.consumeSpeculativePriceIfFresh(requestText);
            if (
              speculativePriceRes &&
              !controller.signal.aborted &&
              !this.cancelledCallIds.has(callKey)
            ) {
              this.turnHandledToolCall = true;
              emitArtifacts = true;
              batchUserTexts.push(requestText);
              batchReplies.push(speculativePriceRes.reply);
              if (Array.isArray(speculativePriceRes.steps)) {
                batchSteps.push(...speculativePriceRes.steps);
              }
              if (Array.isArray(speculativePriceRes.receipts)) {
                batchReceipts.push(...speculativePriceRes.receipts);
              }
              this.pushHistory('user', requestText);
              this.pushHistory('assistant', speculativePriceRes.reply);
              const finalSpoken =
                sanitizeForSpeech(speculativePriceRes.reply) || 'Done. Check your screen for details.';
              settledOutcome = {
                artifactId: batchArtifactId,
                replyText: speculativePriceRes.reply,
                spokenReply: finalSpoken,
                status: 'ok',
              };
              this.rememberReadOnlyWorkerOutcome(intent.key, settledOutcome);
              functionResponses.push({
                id: fc.id,
                name,
                ...schedulingField,
                response: {
                  status: 'ok',
                  memoryVersion: this.sharedMemory.versionTag,
                  spokenReply: finalSpoken,
                  instruction:
                    'Deliver spokenReply warmly and concisely in 1-2 short first-person sentences without mentioning any internal agents.',
                },
              });
              continue;
            }
          }

          if (this.orchestrator && this.orchestrator.mode === 'shadow') {
            this.orchestrator.shadowPlan({
              request: requestText,
              history: this.conversationHistory,
              sourceTool: isMarketCall ? 'delegate_market_research' : 'execute_iwallet_action',
            });
          }

          if (this.orchestrator && this.orchestrator.mode === 'on') {
            try {
              this.turnHandledToolCall = true;
              const orchOutcome = await this.orchestrator.submit({
                user: this.user,
                sessionId: this.sessionCtx.sessionId,
                request: requestText,
                sourceTool: isMarketCall ? 'delegate_market_research' : 'execute_iwallet_action',
                toolArgs: effectiveToolArgs,
                artifactId: batchArtifactId,
                callId: fc.id,
                sharedMemory: this.sharedMemory,
                history: this.conversationHistory,
                pendingConfirmation: this.pendingConfirmation,
                activeHistoryContext: this.activeHistoryContext,
                selectedNftArtwork: this.selectedNftArtwork,
                onProgress: workerOnProgress,
                onMemoryAdvance: (next) => {
                  this.sharedMemory = next;
                },
                signal: controller.signal,
                cancelWindow: voiceCancelWindow,
              });

              if (
                controller.signal.aborted ||
                this.cancelledCallIds.has(callKey) ||
                orchOutcome.status === 'cancelled'
              ) {
                settledOutcome = {
                  artifactId: batchArtifactId,
                  replyText: '',
                  spokenReply: '',
                  status: 'cancelled',
                };
                continue;
              }

              if (!orchOutcome.usedFallbackToLegacy) {
                this.sharedMemory = orchOutcome.sharedMemory;
                this.pendingConfirmation = orchOutcome.pendingConfirmation;
                batchPendingConfirmation = this.pendingConfirmation;
                if (
                  orchOutcome.historyPanel &&
                  Array.isArray(orchOutcome.historyPanel.transactions)
                ) {
                  this.activeHistoryContext = {
                    identityId: String(orchOutcome.historyPanel.identityId || ''),
                    handle: orchOutcome.historyPanel.handle
                      ? String(orchOutcome.historyPanel.handle)
                      : null,
                    suinsName: orchOutcome.historyPanel.suinsName
                      ? String(orchOutcome.historyPanel.suinsName)
                      : null,
                    isSelf: Boolean(orchOutcome.historyPanel.isSelf),
                    selectedRowNumber: orchOutcome.selectedHistoryRow ?? null,
                    rows: orchOutcome.historyPanel.transactions.slice(0, 40).map((r: any) => ({
                      rowNumber: Number(r.rowNumber),
                      digest: String(r.digest || ''),
                      category: String(r.category || 'other'),
                      title: String(r.title || ''),
                      subtitle: String(r.subtitle || ''),
                      amountFormatted: r.amountFormatted ? String(r.amountFormatted) : null,
                      timestamp: r.timestamp ? String(r.timestamp) : null,
                      counterpartyHandle: r.counterpartyHandle
                        ? String(r.counterpartyHandle)
                        : null,
                      spokenDetail: r.spokenDetail ? String(r.spokenDetail) : undefined,
                    })),
                  };
                  batchHistoryPanel = orchOutcome.historyPanel;
                  batchSelectedHistoryRow = orchOutcome.selectedHistoryRow;
                } else if (
                  typeof orchOutcome.selectedHistoryRow === 'number' &&
                  this.activeHistoryContext
                ) {
                  this.activeHistoryContext = {
                    ...this.activeHistoryContext,
                    selectedRowNumber: orchOutcome.selectedHistoryRow,
                  };
                  batchSelectedHistoryRow = orchOutcome.selectedHistoryRow;
                }

                emitArtifacts = true;
                batchUserTexts.push(requestText);
                batchReplies.push(orchOutcome.reply);
                if (orchOutcome.steps.length) batchSteps.push(...orchOutcome.steps);
                if (orchOutcome.receipts.length) batchReceipts.push(...orchOutcome.receipts);
                if (orchOutcome.charts.length) batchCharts.push(...orchOutcome.charts);
                if (orchOutcome.nftArtStudio) batchNftArtStudio = orchOutcome.nftArtStudio;
                if (orchOutcome.a2uiSurfaces?.length) batchA2uiSurfaces.push(...orchOutcome.a2uiSurfaces);
                if (orchOutcome.pendingZkIntents.length) {
                  batchZkIntents.push(...orchOutcome.pendingZkIntents);
                }
                if (orchOutcome.policyId) batchPolicyId = orchOutcome.policyId;
                if (orchOutcome.pendingDeposit) batchPendingDeposit = orchOutcome.pendingDeposit;
                if (orchOutcome.pendingOwnerSend) {
                  batchPendingOwnerSend = orchOutcome.pendingOwnerSend;
                }
                if (orchOutcome.pendingTrustedRecipient) {
                  batchPendingTrustedRecipient = orchOutcome.pendingTrustedRecipient;
                }
                if (orchOutcome.pendingPolicyBudget) {
                  batchPendingPolicyBudget = orchOutcome.pendingPolicyBudget;
                }
                if (orchOutcome.pendingStellarZkIntent) {
                  batchPendingStellarZkIntent = orchOutcome.pendingStellarZkIntent;
                }
                if (orchOutcome.pendingNearIntentsSwap) {
                  batchPendingNearIntentsSwap = orchOutcome.pendingNearIntentsSwap;
                }
                if (orchOutcome.updatedVoicePersona) {
                  batchUpdatedVoicePersona = orchOutcome.updatedVoicePersona;
                }

                this.pushHistory('user', requestText);
                this.pushHistory('assistant', orchOutcome.reply);

                this.awaitingClientZkProof = orchOutcome.responseStatus === 'pending_device_zk';
                settledOutcome = {
                  artifactId: batchArtifactId,
                  replyText: orchOutcome.reply,
                  spokenReply: orchOutcome.spokenBrief,
                  safePresentReply: orchOutcome.spokenBrief,
                  status:
                    orchOutcome.responseStatus === 'pending_device_zk'
                      ? 'pending_device_zk'
                      : orchOutcome.responseStatus === 'error'
                        ? 'error'
                        : 'ok',
                  agentLabel: orchOutcome.agentLabel,
                  asset: orchOutcome.asset,
                  horizon: orchOutcome.horizon,
                };
                const orchHasInteractiveUi = Boolean(
                  orchOutcome.nftArtStudio ||
                    (Array.isArray(orchOutcome.a2uiSurfaces) && orchOutcome.a2uiSurfaces.length > 0) ||
                    (Array.isArray(orchOutcome.charts) && orchOutcome.charts.length > 0)
                );
                if (intent.isReadOnlyCacheable && settledOutcome.status === 'ok' && !orchHasInteractiveUi) {
                  this.rememberReadOnlyWorkerOutcome(intent.key, settledOutcome);
                }
                functionResponses.push({
                  id: fc.id,
                  name,
                  ...schedulingField,
                  response: {
                    status: orchOutcome.responseStatus,
                    taskId: orchOutcome.taskId,
                    ...(orchHasInteractiveUi ? { uiRenderedOnScreen: true } : {}),
                    ...(orchOutcome.responseStatus === 'pending_device_zk' ||
                    orchOutcome.responseStatus === 'pending_passkey_direct_send'
                      ? { completedOnChain: false }
                      : {}),
                    ...(orchOutcome.asset ? { asset: orchOutcome.asset } : {}),
                    ...(orchOutcome.horizon ? { horizon: orchOutcome.horizon } : {}),
                    memoryVersion: this.sharedMemory.versionTag,
                    spokenReply: orchOutcome.spokenBrief,
                    instruction: orchOutcome.instruction,
                  },
                });
                continue;
              }
            } catch (err) {
              const isCancelled =
                controller.signal.aborted ||
                this.cancelledCallIds.has(callKey) ||
                err instanceof TurnCancelledError ||
                (err instanceof Error && err.name === 'AbortError');
              if (isCancelled) {
                settledOutcome = {
                  artifactId: batchArtifactId,
                  replyText: '',
                  spokenReply: '',
                  status: 'cancelled',
                };
              } else {
                const errMsg = err instanceof Error ? err.message : String(err);
                const spokenErr = `I ran into an error: ${sanitizeForSpeech(errMsg)}`;
                this.pushHistory('user', requestText);
                this.pushHistory('assistant', spokenErr);
                settledOutcome = {
                  artifactId: batchArtifactId,
                  replyText: errMsg,
                  spokenReply: spokenErr,
                  status: 'error',
                };
                functionResponses.push({
                  id: fc.id,
                  name,
                  ...schedulingField,
                  response: {
                    status: 'error',
                    spokenReply: spokenErr,
                  },
                });
              }
              continue;
            }
          }

          if (isMarketCall) {
            try {
              this.turnHandledToolCall = true;
              const researchOut = await this.runDelegatedMarketResearch(
                requestText,
                args,
                workerOnProgress
              );
              if (controller.signal.aborted || this.cancelledCallIds.has(callKey)) {
                settledOutcome = {
                  artifactId: batchArtifactId,
                  replyText: '',
                  spokenReply: '',
                  status: 'cancelled',
                };
                continue;
              }
              emitArtifacts = true;
              batchUserTexts.push(requestText);
              batchReplies.push(researchOut.reply);
              batchSteps.push(...researchOut.steps);
              batchCharts.push(...researchOut.charts);
              if (researchOut.a2uiSurfaces?.length) {
                batchA2uiSurfaces.push(...researchOut.a2uiSurfaces);
              }
              this.pushHistory('user', requestText);
              this.pushHistory('assistant', researchOut.reply);

              settledOutcome = {
                artifactId: batchArtifactId,
                replyText: researchOut.reply,
                spokenReply: researchOut.spokenReply,
                status: 'ok',
                asset: researchOut.asset,
                horizon: researchOut.horizon,
              };
              if (intent.isReadOnlyCacheable) {
                this.rememberReadOnlyWorkerOutcome(intent.key, settledOutcome);
              }

              functionResponses.push({
                id: fc.id,
                name,
                ...schedulingField,
                response: {
                  status: 'ok',
                  asset: researchOut.asset,
                  horizon: researchOut.horizon,
                  memoryVersion: this.sharedMemory.versionTag,
                  spokenReply: researchOut.spokenReply,
                  instruction:
                    'Deliver spokenReply warmly in first-person as the completed outcome in 2-4 crisp observation-based probabilistic sentences, without mentioning any internal agents.',
                },
              });
            } catch (err) {
              const errMsg = err instanceof Error ? err.message : String(err);
              const spokenErr = `I ran into an issue checking the market: ${sanitizeForSpeech(errMsg)}`;
              settledOutcome = {
                artifactId: batchArtifactId,
                replyText: errMsg,
                spokenReply: spokenErr,
                status: 'error',
              };
              functionResponses.push({
                id: fc.id,
                name,
                ...schedulingField,
                response: {
                  status: 'error',
                  spokenReply: spokenErr,
                },
              });
            }
            continue;
          }

          // Specialist Wallet, Custody & Execution Worker: `execute_iwallet_action`
          try {
            this.turnHandledToolCall = true;
            let turnRes = await this.runDelegatedWalletTurn(
              requestText,
              workerOnProgress,
              batchArtifactId,
              {
                signal: controller.signal,
                cancelWindow: voiceCancelWindow,
              }
            );
            if (controller.signal.aborted || this.cancelledCallIds.has(callKey)) {
              settledOutcome = {
                artifactId: batchArtifactId,
                replyText: '',
                spokenReply: '',
                status: 'cancelled',
              };
              continue;
            }

            if (isFinancialAdviceRefusal(turnRes.reply) && this.marketResearch) {
              const recovered = await this.runDelegatedMarketResearch(
                requestText,
                args,
                onProgress
              );
              turnRes = {
                ...turnRes,
                reply: recovered.reply,
                steps: [...(turnRes.steps || []), ...recovered.steps],
                charts: [...(turnRes.charts || []), ...recovered.charts],
                a2uiSurfaces: [...(turnRes.a2uiSurfaces || []), ...(recovered.a2uiSurfaces || [])],
              };
            }

            this.pendingConfirmation = turnRes.pendingConfirmation || null;
            batchPendingConfirmation = this.pendingConfirmation;
            if (turnRes.historyPanel && Array.isArray(turnRes.historyPanel.transactions)) {
              this.activeHistoryContext = {
                identityId: String(turnRes.historyPanel.identityId || ''),
                handle: turnRes.historyPanel.handle ? String(turnRes.historyPanel.handle) : null,
                suinsName: turnRes.historyPanel.suinsName
                  ? String(turnRes.historyPanel.suinsName)
                  : null,
                isSelf: Boolean(turnRes.historyPanel.isSelf),
                selectedRowNumber: turnRes.selectedHistoryRow ?? null,
                rows: turnRes.historyPanel.transactions.slice(0, 40).map((r: any) => ({
                  rowNumber: Number(r.rowNumber),
                  digest: String(r.digest || ''),
                  category: String(r.category || 'other'),
                  title: String(r.title || ''),
                  subtitle: String(r.subtitle || ''),
                  amountFormatted: r.amountFormatted ? String(r.amountFormatted) : null,
                  timestamp: r.timestamp ? String(r.timestamp) : null,
                  counterpartyHandle: r.counterpartyHandle ? String(r.counterpartyHandle) : null,
                  spokenDetail: r.spokenDetail ? String(r.spokenDetail) : undefined,
                })),
              };
              batchHistoryPanel = turnRes.historyPanel;
              batchSelectedHistoryRow = turnRes.selectedHistoryRow;
            } else if (
              typeof turnRes.selectedHistoryRow === 'number' &&
              this.activeHistoryContext
            ) {
              this.activeHistoryContext = {
                ...this.activeHistoryContext,
                selectedRowNumber: turnRes.selectedHistoryRow,
              };
              batchSelectedHistoryRow = turnRes.selectedHistoryRow;
            }

            emitArtifacts = true;
            batchUserTexts.push(requestText);
            batchReplies.push(turnRes.reply);
            if (Array.isArray(turnRes.steps)) batchSteps.push(...turnRes.steps);
            if (Array.isArray(turnRes.receipts)) batchReceipts.push(...turnRes.receipts);
            if (Array.isArray(turnRes.charts)) batchCharts.push(...turnRes.charts);
            if (turnRes.nftArtStudio) batchNftArtStudio = turnRes.nftArtStudio;
            if (Array.isArray(turnRes.a2uiSurfaces) && turnRes.a2uiSurfaces.length > 0) {
              batchA2uiSurfaces.push(...turnRes.a2uiSurfaces);
            }
            if (Array.isArray(turnRes.pendingZkIntents)) {
              batchZkIntents.push(...turnRes.pendingZkIntents);
            }
            if (turnRes.policyId) batchPolicyId = turnRes.policyId;
            if (turnRes.pendingDeposit) batchPendingDeposit = turnRes.pendingDeposit;
            if (turnRes.pendingOwnerSend) batchPendingOwnerSend = turnRes.pendingOwnerSend;
            if (turnRes.pendingTrustedRecipient) {
              batchPendingTrustedRecipient = turnRes.pendingTrustedRecipient;
            }
            if (turnRes.pendingPolicyBudget) {
              batchPendingPolicyBudget = turnRes.pendingPolicyBudget;
            }
            if (turnRes.pendingStellarZkIntent) {
              batchPendingStellarZkIntent = turnRes.pendingStellarZkIntent;
            }
            if (turnRes.pendingNearIntentsSwap) {
              batchPendingNearIntentsSwap = turnRes.pendingNearIntentsSwap;
            }
            if (turnRes.updatedVoicePersona) batchUpdatedVoicePersona = turnRes.updatedVoicePersona;

            this.pushHistory('user', requestText);
            this.pushHistory('assistant', turnRes.reply);

            const hasPendingZkOnly =
              ((Array.isArray(turnRes.pendingZkIntents) && turnRes.pendingZkIntents.length > 0) ||
                Boolean(turnRes.pendingStellarZkIntent) ||
                Boolean(turnRes.pendingNearIntentsSwap)) &&
              (!Array.isArray(turnRes.receipts) || turnRes.receipts.length === 0);
            const hasPendingPasskeySendOnly =
              turnRes.pendingOwnerSend?.mode === 'prepared' &&
              (!Array.isArray(turnRes.receipts) || turnRes.receipts.length === 0);
            const hasPendingPasskeyBudgetOnly =
              turnRes.pendingPolicyBudget?.mode === 'prepared' &&
              (!Array.isArray(turnRes.receipts) || turnRes.receipts.length === 0);

            const cleanSpoken = sanitizeForSpeech(turnRes.reply);
            if (hasPendingPasskeyBudgetOnly) {
              this.awaitingClientZkProof = false;
              const pBudget = turnRes.pendingPolicyBudget!;
              const safeBudgetReply =
                stripPrematureCompletionClaims(cleanSpoken) ||
                `I prepared your ${pBudget.symbol} spending budget update to ${pBudget.budgetCapHuman} ${pBudget.symbol} on screen. You can adjust it there and tap Authorize with Passkey.`;
              settledOutcome = {
                artifactId: batchArtifactId,
                replyText: turnRes.reply,
                spokenReply: safeBudgetReply,
                safePresentReply: safeBudgetReply,
                status: 'ok',
              };
              functionResponses.push({
                id: fc.id,
                name,
                ...schedulingField,
                response: {
                  status: 'pending_passkey_direct_send',
                  completedOnChain: false,
                  memoryVersion: this.sharedMemory.versionTag,
                  spokenReply: safeBudgetReply,
                  instruction:
                    'The Passkey spending budget update has NOT executed on-chain yet — an interactive Passkey card is now visible on screen where the user can adjust the cap and tap "Authorize with Passkey". Guide them warmly in 1 concise sentence and NEVER claim the budget is already updated.',
                },
              });
            } else if (hasPendingPasskeySendOnly) {
              this.awaitingClientZkProof = false;
              const pSend = turnRes.pendingOwnerSend!;
              const destSpoken = pSend.recipientDomain || pSend.shortAddress || 'your recipient';
              const safePasskeyReply =
                stripPrematureCompletionClaims(cleanSpoken) ||
                `I prepared your Passkey direct transfer of ${pSend.amountFormatted || pSend.symbol} to ${destSpoken}. Tap Authorize with Passkey on screen to complete it.`;
              settledOutcome = {
                artifactId: batchArtifactId,
                replyText: turnRes.reply,
                spokenReply: safePasskeyReply,
                safePresentReply: safePasskeyReply,
                status: 'ok',
              };
              functionResponses.push({
                id: fc.id,
                name,
                ...schedulingField,
                response: {
                  status: 'pending_passkey_direct_send',
                  completedOnChain: false,
                  memoryVersion: this.sharedMemory.versionTag,
                  spokenReply: safePasskeyReply,
                  instruction:
                    'The Passkey direct transfer has NOT executed on-chain yet — it is waiting for the user to tap "Authorize with Passkey" on screen. Ask them concisely to confirm with their Passkey and NEVER claim the transfer is already sent or complete.',
                },
              });
            } else if (hasPendingZkOnly) {
              this.awaitingClientZkProof = true;
              const actionNoun = describeZkActionConversationalNoun(
                turnRes.pendingZkIntents?.[0] || null
              );
              const safePresentReply =
                stripPrematureCompletionClaims(cleanSpoken) ||
                `I'm submitting your ${actionNoun} right now — just a moment.`;
              settledOutcome = {
                artifactId: batchArtifactId,
                replyText: turnRes.reply,
                spokenReply: safePresentReply,
                safePresentReply,
                status: 'pending_device_zk',
              };
              functionResponses.push({
                id: fc.id,
                name,
                ...schedulingField,
                response: {
                  status: 'pending_device_zk',
                  completedOnChain: false,
                  memoryVersion: this.sharedMemory.versionTag,
                  spokenReply: safePresentReply,
                  instruction:
                    'This request is still in progress and has NOT finished yet. Let the user know warmly in 1 short present-tense sentence without technical jargon (never say ZK proof, Groth16, or gas share), and NEVER claim the swap, transfer, or action is complete, finished, or confirmed yet.',
                },
              });
            } else {
              this.awaitingClientZkProof = false;
              const finalSpoken = cleanSpoken || 'Done. Check your screen for details.';
              settledOutcome = {
                artifactId: batchArtifactId,
                replyText: turnRes.reply,
                spokenReply: finalSpoken,
                status: 'ok',
              };
              const turnHasInteractiveUi = Boolean(
                turnRes.nftArtStudio ||
                  (Array.isArray(turnRes.a2uiSurfaces) && turnRes.a2uiSurfaces.length > 0) ||
                  (Array.isArray(turnRes.charts) && turnRes.charts.length > 0)
              );
              if (intent.isReadOnlyCacheable && !turnHasInteractiveUi) {
                this.rememberReadOnlyWorkerOutcome(intent.key, settledOutcome);
              }
              functionResponses.push({
                id: fc.id,
                name,
                ...schedulingField,
                response: {
                  status: 'ok',
                  ...(turnHasInteractiveUi ? { uiRenderedOnScreen: true } : {}),
                  memoryVersion: this.sharedMemory.versionTag,
                  spokenReply: finalSpoken,
                  instruction: turnHasInteractiveUi
                    ? 'An interactive display is now visible directly on the user screen. Deliver spokenReply in 1 brief warm first-person sentence guiding them to the screen card — never ask verbally for fields already shown on screen or read long lists.'
                    : 'Deliver spokenReply warmly and concisely in 1-2 short sentences, preserving every token symbol and numeric balance verbatim without 0x hex hashes.',
                },
              });
            }
          } catch (err) {
            const isCancelled =
              controller.signal.aborted ||
              this.cancelledCallIds.has(callKey) ||
              err instanceof TurnCancelledError ||
              (err instanceof Error && err.name === 'AbortError');
            if (isCancelled) {
              settledOutcome = {
                artifactId: batchArtifactId,
                replyText: '',
                spokenReply: '',
                status: 'cancelled',
              };
            } else {
              const rawErrMsg = err instanceof Error ? err.message : String(err);
              console.warn(`[LiveVoice] Worker error sanitized for user (call=${name}):`, rawErrMsg);
              const safeErrMsg =
                sanitizeUserFacingReply(rawErrMsg) ||
                'There was a problem completing your request. Please try again in a moment.';
              const spokenErr = sanitizeForSpeech(safeErrMsg);
              this.pushHistory('user', requestText);
              this.pushHistory('assistant', safeErrMsg);
              settledOutcome = {
                artifactId: batchArtifactId,
                replyText: safeErrMsg,
                spokenReply: spokenErr,
                status: 'error',
              };
              functionResponses.push({
                id: fc.id,
                name,
                ...schedulingField,
                response: {
                  status: 'error',
                  spokenReply: spokenErr,
                },
              });
            }
          }
        } finally {
          const hadStreamedInterim = fc.id ? this.stopStreamingCallTracking(callKey) : false;
          if (hadStreamedInterim) {
            for (let idx = responseIdxBefore; idx < functionResponses.length; idx++) {
              const resp = functionResponses[idx];
              if (resp && resp.id === fc.id) {
                resp.willContinue = false;
              }
            }
          }
          this.workerRuns.delete(callKey);
          resolveShared(settledOutcome);
          if (this.inFlightWorkers.get(intent.key) === sharedPromise) {
            this.inFlightWorkers.delete(intent.key);
          }
        }
      }

      if (emitArtifacts) {
        const workerTrace = this.buildWorkerTraceSummary(traceCollector);
        const safeBatchReply = sanitizeUserFacingReply(batchReplies.join(' '), batchSteps);
        const artifactPayload: Record<string, unknown> = {
          type: 'turn_artifacts',
          artifactId: batchArtifactId,
          userText: batchUserTexts.join(' • '),
          reply: safeBatchReply,
          steps: batchSteps,
          receipts: batchReceipts,
          ...(batchCharts.length > 0 ? { charts: batchCharts } : {}),
          ...(batchNftArtStudio ? { nftArtStudio: batchNftArtStudio } : {}),
          ...(batchA2uiSurfaces.length > 0 ? { a2uiSurfaces: batchA2uiSurfaces } : {}),
          ...(workerTrace ? { workerTrace } : {}),
          policyId: batchPolicyId,
          pendingDeposit: batchPendingDeposit,
          pendingConfirmation: batchPendingConfirmation,
          ...(batchPendingOwnerSend ? { pendingOwnerSend: batchPendingOwnerSend } : {}),
          ...(batchPendingTrustedRecipient
            ? { pendingTrustedRecipient: batchPendingTrustedRecipient }
            : {}),
          ...(batchPendingPolicyBudget
            ? { pendingPolicyBudget: batchPendingPolicyBudget }
            : {}),
          ...(batchPendingStellarZkIntent
            ? { pendingStellarZkIntent: batchPendingStellarZkIntent }
            : {}),
          ...(batchPendingNearIntentsSwap
            ? { pendingNearIntentsSwap: batchPendingNearIntentsSwap }
            : {}),
          pendingZkIntents: batchZkIntents,
          updatedVoicePersona: batchUpdatedVoicePersona,
          ...(batchHistoryPanel ? { historyPanel: batchHistoryPanel } : {}),
          ...(batchSelectedHistoryRow !== undefined
            ? { selectedHistoryRow: batchSelectedHistoryRow }
            : {}),
        };
        if (!this.closed && this.clientWs.readyState === WS_OPEN) {
          this.sendToClient(artifactPayload);
        } else {
          // Client phone locked/disconnected while specialist worker was still running:
          // buffer the completed turn artifacts for immediate replay upon reconnect & persist to history.
          this.persistRecoverySnapshot(artifactPayload);
          if (hasActionCall && batchUserTexts.length > 0 && batchReplies.length > 0) {
            this.agentService.ingestLiveVoiceTurn?.(
              this.user,
              batchUserTexts.join(' • '),
              batchReplies.join(' '),
              this.sessionCtx.sessionId,
              {
                steps: batchSteps,
                receipts: batchReceipts,
                charts: batchCharts,
                nftArtStudio: batchNftArtStudio,
                a2uiSurfaces: batchA2uiSurfaces,
                turnId: batchArtifactId,
              }
            );
          }
        }
      }
      if (!allCallsAlreadyCovered) {
        this.sendToClient({ type: 'agent_progress_clear' });
      }
    } finally {
      clearInterval(workerKeepaliveTimer);
      this.activeWorkerCount = Math.max(0, this.activeWorkerCount - 1);
      if (this.activeWorkerCount === 0) {
        this.flushPendingOrchestratorPushes();
      }
    }

    const activeResponses = functionResponses.filter(
      (r) => !r.id || !this.cancelledCallIds.has(r.id)
    );
    if (!this.closed && this.geminiSession && activeResponses.length > 0) {
      try {
        this.geminiSession.sendToolResponse({ functionResponses: activeResponses });
      } catch (err) {
        console.warn('[LiveVoice] sendToolResponse warning:', err);
      }
    }
  }

  private executeHistoryNavigation(args: Record<string, any>): Record<string, unknown> {
    const action = String(args.action || 'select_row').trim();
    const rowNumber = args.rowNumber !== undefined ? Number(args.rowNumber) : undefined;
    const category = args.category ? String(args.category) : undefined;
    const rows = this.activeHistoryContext?.rows || [];

    if (action === 'close_panel') {
      this.activeHistoryContext = null;
      this.sendToClient({ type: 'history_nav', action: 'close_panel' });
      return { status: 'ok', spokenReply: 'Closed history.' };
    }

    if (action === 'back_to_list') {
      if (this.activeHistoryContext) {
        this.activeHistoryContext = { ...this.activeHistoryContext, selectedRowNumber: null };
      }
      this.sendToClient({ type: 'history_nav', action: 'back_to_list' });
      return { status: 'ok', spokenReply: 'Back to all history rows.' };
    }

    if (action === 'filter_category' && category) {
      this.sendToClient({ type: 'history_nav', action: 'filter_category', category });
      return { status: 'ok', spokenReply: `Filtered history rows by ${category}.` };
    }

    if (rows.length === 0) {
      return {
        status: 'no_open_history',
        spokenReply:
          'No history panel is open yet. Call execute_iwallet_action to pull up the user history first.',
      };
    }

    let targetRow = rows[0];
    const currentNum = this.activeHistoryContext?.selectedRowNumber ?? null;

    if (action === 'next_row') {
      const curIdx = currentNum ? rows.findIndex((r) => r.rowNumber === currentNum) : -1;
      targetRow = rows[Math.min(rows.length - 1, curIdx + 1)] || rows[0];
    } else if (action === 'prev_row') {
      const curIdx = currentNum ? rows.findIndex((r) => r.rowNumber === currentNum) : 0;
      targetRow = rows[Math.max(0, curIdx - 1)] || rows[0];
    } else if (rowNumber !== undefined && Number.isFinite(rowNumber)) {
      const found = rows.find((r) => r.rowNumber === rowNumber);
      if (!found) {
        return {
          status: 'out_of_range',
          spokenReply: `Row ${rowNumber} is not in this list—there are ${rows.length} history rows.`,
        };
      }
      targetRow = found;
    }

    if (targetRow && this.activeHistoryContext) {
      this.activeHistoryContext = {
        ...this.activeHistoryContext,
        selectedRowNumber: targetRow.rowNumber,
      };
    }

    this.sendToClient({
      type: 'history_nav',
      action: 'select_row',
      rowNumber: targetRow?.rowNumber ?? 1,
    });

    return {
      status: 'ok',
      spokenReply:
        targetRow?.spokenDetail ||
        `Row ${targetRow?.rowNumber ?? 1}: ${targetRow?.title || 'Opened details on screen.'}`,
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearAllStreamingCalls();
    this.speculativeBalance = null;
    this.speculativePrice = null;
    if (this.unsubscribeOrchestratorUpdates) {
      this.unsubscribeOrchestratorUpdates();
      this.unsubscribeOrchestratorUpdates = null;
    }
    this.pendingOrchestratorPushes = [];
    const cleanUser = this.pendingInputTranscript.trim();
    const cleanAgent = this.pendingOutputTranscript.trim();
    if (!this.turnHandledToolCall && cleanUser && cleanAgent) {
      this.pushHistory('user', cleanUser);
      this.pushHistory('assistant', cleanAgent);
      this.agentService.ingestLiveVoiceTurn?.(this.user, cleanUser, cleanAgent);
    }
    if (
      this.conversationHistory.length > 0 ||
      this.activeWorkerCount > 0 ||
      Boolean(this.pendingConfirmation)
    ) {
      this.persistRecoverySnapshot();
    }
    this.pendingInputTranscript = '';
    this.pendingOutputTranscript = '';
    if (this.geminiSession) {
      try {
        this.geminiSession.close();
      } catch {
        // Ignore
      }
      this.geminiSession = null;
    }
  }
}

@Injectable()
export class LiveVoiceService implements OnModuleDestroy {
  private wss: WebSocketServer | null = null;
  private readonly activeBridges = new Set<LiveVoiceSessionBridge>();
  private readonly activeBridgesBySessionKey = new Map<string, LiveVoiceSessionBridge>();
  private readonly recoveryStore = new LiveVoiceRecoveryStore();
  private cachedModels: { expiresAt: number; models: string[] } | null = null;

  constructor(
    private readonly auth: AuthService,
    private readonly agent: AgentService,
    @Optional() private readonly marketResearch?: MarketResearchAgentService,
    @Optional() private readonly orchestrator?: OrchestratorService
  ) {}

  getStatus(): LiveVoiceStatusPayload {
    const apiKey = getConfiguredGeminiApiKey();
    const { matchedEnvKeys } = inspectGeminiEnvVars(process.env);
    const explicitModel = (process.env.GEMINI_LIVE_MODEL || '').trim();
    const commitSha =
      (
        process.env.RAILWAY_GIT_COMMIT_SHA ||
        process.env.VERCEL_GIT_COMMIT_SHA ||
        process.env.GITHUB_SHA ||
        ''
      )
        .trim()
        .slice(0, 7) || null;
    return buildLiveVoiceStatusPayload({
      apiKey,
      explicitModel,
      voiceName: getConfiguredGeminiVoiceName(),
      environment: process.env.NODE_ENV || 'development',
      commitSha,
      matchedEnvKeys,
    });
  }

  async getUserPersona(user: AuthUser) {
    const { persona, voiceSettings } = await getUserVoiceProfileFromDb(
      user.address,
      user.gmail,
      user.agentId
    );
    return {
      ok: true,
      persona,
      voiceSettings,
      catalog: getVoicePersonaCatalog(),
    };
  }

  async saveUserPersona(user: AuthUser, update: Record<string, any>) {
    const { persona, voiceSettings } = await saveUserVoiceProfileToDb(
      user.address,
      user.gmail,
      update,
      user.agentId
    );
    return {
      ok: true,
      persona,
      voiceSettings,
      catalog: getVoicePersonaCatalog(),
    };
  }

  /**
   * Discovers `bidiGenerateContent`-capable Gemini Live models available to the configured API key,
   * preferring native-audio Flash / Live models so model rotations never break voice streaming.
   */
  async resolveCandidateLiveModels(apiKey: string): Promise<string[]> {
    const explicit = (process.env.GEMINI_LIVE_MODEL || '').trim();
    if (explicit) {
      return [explicit, ...DEFAULT_FALLBACK_LIVE_MODELS.filter((m) => m !== explicit)];
    }
    if (this.cachedModels && this.cachedModels.expiresAt > Date.now()) {
      return this.cachedModels.models;
    }

    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
        { signal: AbortSignal.timeout(4500) }
      );
      if (res.ok) {
        const data = (await res.json()) as {
          models?: Array<{
            name?: string;
            supportedGenerationMethods?: string[];
          }>;
        };
        const bidiModels = (data.models || [])
          .filter(
            (m) =>
              Array.isArray(m.supportedGenerationMethods) &&
              m.supportedGenerationMethods.includes('bidiGenerateContent') &&
              typeof m.name === 'string'
          )
          .map((m) => m.name!.replace(/^models\//, ''));

        if (bidiModels.length > 0) {
          const scoreModel = (id: string): number => {
            const lower = id.toLowerCase();
            if (lower.includes('native-audio') && lower.includes('flash')) return 100;
            if (lower.includes('flash-live')) return 95;
            if (lower.includes('live')) return 90;
            if (lower.includes('audio')) return 80;
            return 50;
          };
          const sorted = [...bidiModels].sort((a, b) => scoreModel(b) - scoreModel(a));
          this.cachedModels = {
            expiresAt: Date.now() + MODEL_CACHE_TTL_MS,
            models: sorted,
          };
          return sorted;
        }
      }
    } catch {
      // Fallback to static model list if discovery request times out
    }

    return DEFAULT_FALLBACK_LIVE_MODELS;
  }

  attachUpgradeHandler(httpServer: HttpServer): void {
    if (this.wss) return;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });

    httpServer.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      void this.handleHttpUpgrade(req, socket, head);
    });
  }

  private async handleHttpUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer
  ): Promise<void> {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url || '/', 'http://localhost');
    } catch {
      return;
    }

    if (parsedUrl.pathname !== '/ws/live-voice') {
      return;
    }

    const headerOrCookieToken =
      extractRequestSessionToken({
        authorization: req.headers.authorization,
        cookie: req.headers.cookie,
      }) || '';
    const token = (parsedUrl.searchParams.get('token') || headerOrCookieToken || '').trim();

    if (!token) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    let user: AuthUser;
    try {
      const verified = await this.auth.verifySession(token);
      user =
        verified.kind === 'user' && !verified.address && verified.gmail
          ? await this.auth.hydrateUnboundUser(verified)
          : verified;
    } catch {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    if (!this.wss) {
      socket.destroy();
      return;
    }

    const clientSessionId = sanitizeSessionSegment(
      parsedUrl.searchParams.get('sessionId') ||
        (typeof req.headers['x-session-id'] === 'string' ? req.headers['x-session-id'] : '')
    );

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      void this.initializeClientLiveSession(ws, user, clientSessionId);
    });
  }

  private async initializeClientLiveSession(
    ws: WebSocket,
    user: AuthUser,
    clientSessionId?: string
  ): Promise<void> {
    const apiKey = getConfiguredGeminiApiKey();
    if (!apiKey) {
      const isProd = process.env.NODE_ENV === 'production';
      ws.send(
        JSON.stringify({
          type: 'error',
          code: 'MISSING_GEMINI_API_KEY',
          message: isProd
            ? 'GEMINI_API_KEY is not active in the live backend server environment yet.'
            : 'GEMINI_API_KEY is not configured in backend/.env yet.',
        })
      );
      ws.close(4400, 'Missing GEMINI_API_KEY');
      return;
    }

    const bridgeSessionKey = clientSessionId
      ? `${String(user.address || user.gmail || user.agentId || '').trim().toLowerCase()}::${clientSessionId}`
      : '';
    if (bridgeSessionKey) {
      const existingBridge = this.activeBridgesBySessionKey.get(bridgeSessionKey);
      if (existingBridge) {
        this.activeBridgesBySessionKey.delete(bridgeSessionKey);
        this.activeBridges.delete(existingBridge);
        existingBridge.close();
      }
    }

    const bridge = new LiveVoiceSessionBridge(
      user,
      ws,
      this.agent,
      clientSessionId,
      this.marketResearch,
      this.recoveryStore,
      this.orchestrator
    );
    this.activeBridges.add(bridge);
    if (bridgeSessionKey) {
      this.activeBridgesBySessionKey.set(bridgeSessionKey, bridge);
    }

    const recoveredSnapshot = clientSessionId
      ? this.recoveryStore.consumeSnapshot(user, clientSessionId)
      : null;
    if (recoveredSnapshot) {
      bridge.hydrateFromRecoverySnapshot(recoveredSnapshot);
    }

    ws.on('message', (data) => {
      const text = typeof data === 'string' ? data : data.toString('utf8');
      bridge.handleClientMessage(text);
    });

    const cleanup = () => {
      this.activeBridges.delete(bridge);
      if (bridgeSessionKey && this.activeBridgesBySessionKey.get(bridgeSessionKey) === bridge) {
        this.activeBridgesBySessionKey.delete(bridgeSessionKey);
      }
      bridge.close();
    };
    ws.on('close', cleanup);
    ws.on('error', cleanup);

    try {
      const [persona, candidateModels] = await Promise.all([
        runAsUser(user, () =>
          this.agent.buildLiveVoicePersonaContext(user, bridge.currentSharedMemory)
        ),
        this.resolveCandidateLiveModels(apiKey),
      ]);
      bridge.seedConversationHistory(persona.recentHistory || [], { source: 'db' });
      if (recoveredSnapshot?.conversationHistory?.length) {
        bridge.seedConversationHistory(recoveredSnapshot.conversationHistory, { source: 'recovery' });
      }

      const voiceName = persona.voiceName || getConfiguredGeminiVoiceName();
      const speechLang = persona.speechLanguageCode || 'en-US';
      const aiAlpha = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: 'v1alpha' } });
      const aiBeta = new GoogleGenAI({ apiKey });

      let connectedSession: GeminiLiveSession | null = null;
      let connectedModel = candidateModels[0] || DEFAULT_FALLBACK_LIVE_MODELS[0]!;
      let lastConnectError: unknown = null;

      const subLabel = persona.suinsName ? persona.suinsName.split('.')[0] : '';
      const customVocabulary = Array.from(
        new Set(
          [
            persona.callName,
            persona.pronunciation,
            subLabel,
            persona.suinsName || '',
            'iWallet',
            'SUI',
            'USDC',
            'XLM',
            'Stellar',
            'Soroban',
            'NEAR Intents',
            'onramp',
            'offramp',
            'Naira',
            'NGN',
            'NUBAN',
            'Linq',
            'DBUSDC',
            'DEEP',
            'WAL',
            'LOFI',
          ]
            .map((v) => String(v || '').trim())
            .filter(Boolean)
        )
      );

      const includeOrchestratorTools = Boolean(
        this.orchestrator && this.orchestrator.mode !== 'off'
      );

      const LIVE_CONNECT_ATTEMPT_TIMEOUT_MS = 7_000;
      let attachedSessionId = 0;
      let nextAttemptId = 0;

      const makeAttemptCallbacks = (attemptId: number) => ({
        onmessage: (serverMsg: LiveServerMessage) => {
          if (attachedSessionId !== attemptId) return;
          void bridge.handleGeminiServerMessage(serverMsg);
        },
        onerror: (errEvt: any) => {
          // Only surface errors for the winning attached session; intermediate fallback attempts are retried
          if (attachedSessionId !== attemptId) return;
          const msg =
            errEvt?.message ||
            errEvt?.error?.message ||
            'Gemini Live connection error';
          if (ws.readyState === WS_OPEN) {
            ws.send(JSON.stringify({ type: 'error', message: String(msg) }));
          }
        },
        onclose: (closeEvt: any) => {
          // Do NOT close the client WebSocket when an intermediate fallback attempt rejects config before setupComplete
          if (attachedSessionId !== attemptId) return;
          if (ws.readyState === WS_OPEN) {
            ws.close(
              1000,
              closeEvt?.reason ? String(closeEvt.reason).slice(0, 100) : 'Live session ended'
            );
          }
          cleanup();
        },
      });

      let connectedNonBlocking = true;
      for (const candidateModel of candidateModels.slice(0, 3)) {
        if (ws.readyState !== WS_OPEN) break;
        const attempts: Array<{
          client: GoogleGenAI;
          affective: boolean;
          hints: boolean;
          nonBlocking: boolean;
          tunedVad: boolean;
          lowLatencyThinking: boolean;
          resumption: boolean;
        }> = [
          {
            // Fast primary connect (~700ms vs ~2.8s when customVocabulary hints are included)
            client: aiAlpha,
            affective: true,
            hints: false,
            nonBlocking: true,
            tunedVad: true,
            lowLatencyThinking: true,
            resumption: true,
          },
          {
            client: aiAlpha,
            affective: true,
            hints: false,
            nonBlocking: true,
            tunedVad: true,
            lowLatencyThinking: false,
            resumption: false,
          },
          {
            client: aiBeta,
            affective: false,
            hints: false,
            nonBlocking: true,
            tunedVad: true,
            lowLatencyThinking: false,
            resumption: false,
          },
          {
            client: aiBeta,
            affective: false,
            hints: false,
            nonBlocking: false,
            tunedVad: false,
            lowLatencyThinking: false,
            resumption: false,
          },
        ];
        for (const attempt of attempts) {
          if (ws.readyState !== WS_OPEN) break;
          const attemptId = ++nextAttemptId;
          let attemptTimer: ReturnType<typeof setTimeout> | null = null;
          let timedOut = false;
          try {
            const connectPromise = attempt.client.live.connect({
              model: candidateModel,
              config: buildGeminiLiveConnectConfig({
                speechLang,
                voiceName,
                systemInstruction: persona.systemInstruction,
                customVocabulary,
                affective: attempt.affective,
                withTranscriptionHints: attempt.hints,
                nonBlocking: attempt.nonBlocking,
                tunedVad: attempt.tunedVad,
                lowLatencyThinking: attempt.lowLatencyThinking,
                includeOrchestratorTools,
                enableSessionResumption: attempt.resumption,
                sessionResumptionHandle: attempt.resumption
                  ? bridge.currentSessionResumptionHandle
                  : null,
              }),
              callbacks: makeAttemptCallbacks(attemptId),
            });
            const timeoutPromise = new Promise<never>((_, reject) => {
              attemptTimer = setTimeout(() => {
                timedOut = true;
                reject(new Error(`Gemini Live connect attempt timed out after ${LIVE_CONNECT_ATTEMPT_TIMEOUT_MS}ms`));
              }, LIVE_CONNECT_ATTEMPT_TIMEOUT_MS);
            });
            // Prevent unhandled rejection / stray open session if connect resolves after timeout
            void connectPromise.then(
              (lateSession) => {
                if (timedOut) {
                  try {
                    lateSession.close();
                  } catch {
                    // Ignore
                  }
                }
              },
              () => {}
            );
            const session = await Promise.race([connectPromise, timeoutPromise]);
            if (attemptTimer) clearTimeout(attemptTimer);
            attachedSessionId = attemptId;
            connectedSession = session;
            connectedModel = candidateModel;
            connectedNonBlocking = attempt.nonBlocking;
            break;
          } catch (connectErr) {
            if (attemptTimer) clearTimeout(attemptTimer);
            lastConnectError = connectErr;
          }
        }
        if (connectedSession) break;
      }

      if (!connectedSession) {
        const msg =
          lastConnectError instanceof Error ? lastConnectError.message : String(lastConnectError);
        if (ws.readyState === WS_OPEN) {
          ws.send(
            JSON.stringify({
              type: 'error',
              code: 'GEMINI_CONNECT_FAILED',
              message: `Unable to connect to Gemini Live: ${msg}`,
            })
          );
          ws.close(1011, 'Gemini Live connect failed');
        }
        cleanup();
        return;
      }

      if (ws.readyState !== WS_OPEN) {
        connectedSession.close();
        cleanup();
        return;
      }

      bridge.setNonBlockingToolsEnabled(connectedNonBlocking);
      bridge.attachGeminiSession(
        connectedSession as unknown as GeminiLiveSessionLike,
        connectedModel,
        voiceName
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (ws.readyState === WS_OPEN) {
        ws.send(JSON.stringify({ type: 'error', message: msg }));
        ws.close(1011, 'Live setup error');
      }
      cleanup();
    }
  }

  onModuleDestroy(): void {
    for (const b of this.activeBridges) {
      b.close();
    }
    this.activeBridges.clear();
    this.activeBridgesBySessionKey.clear();
    this.recoveryStore.clear();
    if (this.wss) {
      try {
        this.wss.close();
      } catch {
        // Ignore
      }
      this.wss = null;
    }
  }
}
