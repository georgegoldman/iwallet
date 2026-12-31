import type { GroundedAlias } from './context-engine.js';

export interface BoundChainRails {
  sui: boolean;
  stellar: boolean;
  solana: boolean;
}

export type NearIntentsSubAction =
  | 'prepare_swap'
  | 'quote_swap'
  | 'swap_status'
  | 'list_tokens';

export type CrossChainIntentKind =
  | 'equivalent_send'
  | 'funded_cross_chain_send'
  | 'bridge_send'
  | 'cross_chain_swap'
  | 'same_chain_stellar_sdex'
  | 'quote'
  | 'status'
  | 'list_tokens';

export interface GroundedCrossChainIntent {
  action: NearIntentsSubAction;
  kind: CrossChainIntentKind;
  originAsset?: string;
  originChain?: string;
  destinationAsset?: string;
  destinationChain?: string;
  amount?: number;
  swapType?: 'EXACT_INPUT' | 'EXACT_OUTPUT';
  recipient?: string | null;
  /**
   * 'exact': unambiguous, all required parameters resolved -> eligible for 0-LLM deterministic execution.
   * 'inferred': partial, inferred, or compound turn -> mounted as compact `<context>` JSON slice for LLM.
   */
  confidence: 'exact' | 'inferred';
}

const ASSET_TO_DEFAULT_CHAIN: Record<string, { symbol: string; chain: string }> = {
  SUI: { symbol: 'SUI', chain: 'sui' },
  DEEP: { symbol: 'DEEP', chain: 'sui' },
  WAL: { symbol: 'WAL', chain: 'sui' },
  CETUS: { symbol: 'CETUS', chain: 'sui' },
  BLUE: { symbol: 'BLUE', chain: 'sui' },
  NAVX: { symbol: 'NAVX', chain: 'sui' },
  SCA: { symbol: 'SCA', chain: 'sui' },
  AFSUI: { symbol: 'AFSUI', chain: 'sui' },
  HASUI: { symbol: 'HASUI', chain: 'sui' },
  BUCK: { symbol: 'BUCK', chain: 'sui' },
  LOFI: { symbol: 'LOFI', chain: 'sui' },
  DBUSDC: { symbol: 'DBUSDC', chain: 'sui' },
  XLM: { symbol: 'XLM', chain: 'stellar' },
  LUMEN: { symbol: 'XLM', chain: 'stellar' },
  LUMENS: { symbol: 'XLM', chain: 'stellar' },
  STELLAR: { symbol: 'XLM', chain: 'stellar' },
  AQUA: { symbol: 'AQUA', chain: 'stellar' },
  SHX: { symbol: 'SHX', chain: 'stellar' },
  SOL: { symbol: 'SOL', chain: 'sol' },
  SOLANA: { symbol: 'SOL', chain: 'sol' },
  JUP: { symbol: 'JUP', chain: 'sol' },
  BONK: { symbol: 'BONK', chain: 'sol' },
  WIF: { symbol: 'WIF', chain: 'sol' },
  JITOSOL: { symbol: 'JITOSOL', chain: 'sol' },
  ETH: { symbol: 'ETH', chain: 'eth' },
  ETHEREUM: { symbol: 'ETH', chain: 'eth' },
  WETH: { symbol: 'ETH', chain: 'eth' },
  BNB: { symbol: 'BNB', chain: 'bsc' },
  ADA: { symbol: 'ADA', chain: 'cardano' },
  CARDANO: { symbol: 'ADA', chain: 'cardano' },
  BTC: { symbol: 'BTC', chain: 'btc' },
  BITCOIN: { symbol: 'BTC', chain: 'btc' },
  NEAR: { symbol: 'NEAR', chain: 'near' },
  WNEAR: { symbol: 'NEAR', chain: 'near' },
  AVAX: { symbol: 'AVAX', chain: 'avax' },
  MATIC: { symbol: 'POL', chain: 'pol' },
  POL: { symbol: 'POL', chain: 'pol' },
  ARB: { symbol: 'ARB', chain: 'arb' },
  OP: { symbol: 'OP', chain: 'op' },
  TRX: { symbol: 'TRX', chain: 'tron' },
  TON: { symbol: 'TON', chain: 'ton' },
  APT: { symbol: 'APT', chain: 'aptos' },
  USDC: { symbol: 'USDC', chain: '' },
  USDT: { symbol: 'USDT', chain: '' },
};

const CHAIN_WORD_MAP: Record<string, string> = {
  sui: 'sui',
  stellar: 'stellar',
  xlm: 'stellar',
  lumen: 'stellar',
  lumens: 'stellar',
  sol: 'sol',
  solana: 'sol',
  eth: 'eth',
  ethereum: 'eth',
  bnb: 'bsc',
  bsc: 'bsc',
  cardano: 'cardano',
  ada: 'cardano',
  base: 'base',
  arb: 'arb',
  arbitrum: 'arb',
  op: 'op',
  optimism: 'op',
  pol: 'pol',
  polygon: 'pol',
  matic: 'pol',
  btc: 'btc',
  bitcoin: 'btc',
  near: 'near',
  avax: 'avax',
  avalanche: 'avax',
  tron: 'tron',
  trx: 'tron',
  ton: 'ton',
  toncoin: 'ton',
  aptos: 'aptos',
  apt: 'aptos',
};

const SPOKEN_NUMBER_WORDS: Record<string, string> = {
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

const KNOWN_ASSET_TOKEN_PATTERN =
  'SUI|DEEP|WAL|CETUS|BLUE|NAVX|SCA|AFSUI|HASUI|BUCK|LOFI|XLM|LUMENS?|STELLAR|AQUA|SHX|SOL|SOLANA|JUP|BONK|WIF|JITOSOL|USDC|USDT|ETH|ETHEREUM|BNB|ADA|CARDANO|BTC|BITCOIN|NEAR|AVAX|POL|MATIC|ARB|OP|TRX|TON|APT';

const KNOWN_CHAIN_PATTERN =
  'sui|stellar|sol|solana|eth|ethereum|bnb|bsc|cardano|ada|base|arb|arbitrum|op|optimism|pol|polygon|btc|bitcoin|near|avax|avalanche|tron|ton|aptos';

const COMPOUND_MULTI_ACTION_RE =
  /\b(?:and\s+then|then\b|after\s+that|also\b|remember\b|forget\b|if\b|when\b|plus\b|before\b|while\b|split\b|payroll|bulk)\b|(?:\band\b.*\b(?:send|transfer|swap|buy|sell|launch|mint|deposit|withdraw|check|show|remember|forget|plot|chart|predict|forecast)\b)/i;

const RECIPIENT_STOPWORDS = new Set([
  'me',
  'my',
  'myself',
  'the',
  'a',
  'an',
  'this',
  'that',
  'it',
  'wallet',
  'vault',
  'account',
  'address',
  'balance',
  'chain',
  'network',
  'bridge',
  'intents',
  'equivalent',
  'worth',
  'whatever',
  ...Object.keys(ASSET_TO_DEFAULT_CHAIN).map((k) => k.toLowerCase()),
  ...Object.keys(CHAIN_WORD_MAP).map((k) => k.toLowerCase()),
]);

/**
 * Normalizes common voice ASR spacing and token-gluing artifacts without altering
 * semantic intent so typed and spoken requests ground identically.
 */
export function normalizeCrossChainUtterance(raw: string): string {
  let out = String(raw || '').trim();
  if (!out) return '';
  out = out
    .replace(/\bequi\s*vale\s*nt\b/gi, 'equivalent')
    .replace(/\bwha\s+tever\b/gi, 'whatever')
    .replace(/\bse\s+nd\b/gi, 'send')
    .replace(/\bste\s+llar\b/gi, 'Stellar')
    .replace(/\bsol\s+ana\b/gi, 'Solana')
    .replace(/\b(?:x\s+l\s+m|ex\s+el\s+em|x\s+lm|xl\s+m)\b/gi, 'XLM')
    .replace(/\bs\s+u\s+i\b/gi, 'SUI')
    .replace(/\bu\s+s\s+d\s+c\b/gi, 'USDC')
    .replace(/\bs\s+o\s+l\b/gi, 'SOL')
    .replace(
      /\b(\d+(?:\.\d+)?)(xlm|sui|sol|usdc|usdt|btc|eth|jup|bonk|wif|deep|wal)\b/gi,
      (_m, amt: string, sym: string) => `${amt} ${sym.toUpperCase()}`
    )
    .replace(
      /\b(one|two|three|four|five|six|seven|eight|nine|ten)\s+(?=xlm\b|lumens?\b|sui\b|sol\b|usdc\b|usdt\b|deep\b|wal\b|btc\b|eth\b)/gi,
      (_m, word: string) => `${SPOKEN_NUMBER_WORDS[word.toLowerCase()] ?? word} `
    );
  return out;
}

function resolveAssetAndChain(
  rawAsset?: string | null,
  explicitChainHint?: string | null
): { symbol: string; chain: string } | null {
  const cleanAsset = String(rawAsset || '')
    .trim()
    .replace(/^\$/, '')
    .toUpperCase();
  if (!cleanAsset) return null;
  const entry = ASSET_TO_DEFAULT_CHAIN[cleanAsset];
  if (!entry) return null;
  const normHint = explicitChainHint
    ? CHAIN_WORD_MAP[explicitChainHint.trim().toLowerCase()] || ''
    : '';
  // Native L1 tokens (SUI, XLM, SOL, BTC, ETH) stay anchored to their native chain even if
  // another chain word appears nearby; multi-chain tokens (USDC/USDT) adopt the explicit chain hint.
  const chain = entry.chain || normHint;
  return { symbol: entry.symbol, chain };
}

function extractRecipientCandidate(
  text: string,
  groundedAliases?: ReadonlyArray<GroundedAlias>
): { recipient: string; isExplicitAddressOrHandle: boolean } | null {
  // 1. Pre-grounded memory alias ("my brother" -> david.iwallet.sui)
  if (Array.isArray(groundedAliases) && groundedAliases.length > 0) {
    for (const alias of groundedAliases) {
      if (alias.target && alias.target.trim()) {
        return { recipient: alias.target.trim(), isExplicitAddressOrHandle: true };
      }
    }
  }

  // 2. Explicit @handle, .iwallet.sui, external .sui, Sui 0x..., Stellar G.../C..., Solana base58
  const explicitMatch = text.match(
    /(?:^|[\s,(])(@[a-z0-9_-]{2,40}|[a-z0-9-]{2,40}\.(?:iwallet\.)?sui|0x[a-f0-9]{16,64}|[GC][A-Z2-7]{55}|(?=[1-9A-HJ-NP-Za-km-z]{32,44}\b)(?=[1-9A-HJ-NP-Za-km-z]*[A-Z])(?=[1-9A-HJ-NP-Za-km-z]*[a-z])(?=[1-9A-HJ-NP-Za-km-z]*[1-9])[1-9A-HJ-NP-Za-km-z]{32,44})(?=$|[\s.,!?)])/i
  );
  if (explicitMatch?.[1]) {
    return { recipient: explicitMatch[1].trim(), isExplicitAddressOrHandle: true };
  }

  // 3. Bare platform username after "to" or "for" at clause tail (e.g. "to test", "to test2", "for david")
  const bareMatches = Array.from(
    text.matchAll(
      /\b(?:to|for)\s+([a-z][a-z0-9_-]{1,24})(?:\s+(one|two|three|four|five|six|seven|eight|nine))?(?=\s*(?:[.,!?]|$|using\b|from\b|with\b|on\b|via\b|in\b))/gi
    )
  );
  for (let i = bareMatches.length - 1; i >= 0; i--) {
    const m = bareMatches[i]!;
    const word = m[1]!.toLowerCase();
    if (RECIPIENT_STOPWORDS.has(word)) continue;
    const digitSuffix = m[2] ? SPOKEN_NUMBER_WORDS[m[2].toLowerCase()] || '' : '';
    return { recipient: `@${word}${digitSuffix}`, isExplicitAddressOrHandle: false };
  }

  return null;
}

function countDistinctRecipients(text: string): number {
  const matches = text.match(
    /(?:@[a-z0-9_-]{2,}|\b[a-z0-9-]{2,}\.(?:iwallet\.)?sui\b|\b0x[a-f0-9]{16,64}\b|\b[GC][A-Z2-7]{55}\b)/gi
  );
  return matches ? new Set(matches.map((m) => m.toLowerCase())).size : 0;
}

function isSimpleCleanUtterance(text: string): boolean {
  if (text.length > 180) return false;
  if (COMPOUND_MULTI_ACTION_RE.test(text)) return false;
  if (countDistinctRecipients(text) >= 2) return false;
  return true;
}

function inferOppositeDestination(
  originChain: string,
  boundRails?: BoundChainRails | null
): { symbol: string; chain: string } {
  if (originChain === 'stellar') {
    return { symbol: 'SUI', chain: 'sui' };
  }
  if (originChain === 'sol') {
    return { symbol: 'SUI', chain: 'sui' };
  }
  if (originChain === 'sui') {
    if (boundRails?.stellar) return { symbol: 'XLM', chain: 'stellar' };
    if (boundRails?.solana) return { symbol: 'SOL', chain: 'sol' };
    return { symbol: 'XLM', chain: 'stellar' };
  }
  return { symbol: 'SUI', chain: 'sui' };
}

/**
 * Deterministic sub-intent tool selector for the NEAR Intents cross-chain domain.
 * Mirrors `selectSolanaSubIntentTools` and `selectStellarSubIntentTools` so cross-chain
 * turns mount ONLY the 1-2 exact tools needed instead of all 4 NEAR Intents schemas.
 */
export function selectNearIntentsSubIntentTools(
  userInput?: string,
  _recentHistory?: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>
): readonly string[] {
  const clean = normalizeCrossChainUtterance(String(userInput || ''));
  if (!clean) {
    return ['near_intents_prepare_swap', 'near_intents_quote_swap'];
  }

  if (
    /\b(?:status|track|progress|settled|settlement|did\s+(?:my|the)\s+(?:bridge|swap)|check\s+(?:my\s+)?(?:bridge|swap|cross[- ]?chain))\b/i.test(
      clean
    ) &&
    !/\b(?:send|transfer|pay|swap\s+\d|bridge\s+\d|convert\s+\d)\b/i.test(clean)
  ) {
    return ['near_intents_swap_status'];
  }

  if (
    /\b(?:list|supported|available|which|what)\s+(?:cross[- ]?chain\s+)?(?:tokens?|coins?|assets?|chains?)\b/i.test(
      clean
    ) &&
    !/\b(?:send|transfer|pay|swap\s+\d|bridge\s+\d|quote\s+\d)\b/i.test(clean)
  ) {
    return ['near_intents_list_tokens'];
  }

  if (
    /\b(?:quote|rate|estimate|preview|dry\s*run|how\s+much\s+(?:would|will|is|do\s+i\s+get))\b/i.test(
      clean
    ) &&
    !/\b(?:send|transfer|pay|tip|wire|execute|confirm|proceed|do\s+it|bridge\s+\d|swap\s+\d)\b/i.test(
      clean
    )
  ) {
    return ['near_intents_quote_swap'];
  }

  return ['near_intents_prepare_swap'];
}

/**
 * Pure, deterministic Cross-Chain Transfer & Swap Intent Grounder (<0.2ms, zero LLM cost).
 *
 * Extracts structured `{ action, originAsset, originChain, destinationAsset, destinationChain,
 * amount, swapType, recipient, confidence }` from typed or voice-transcribed requests so:
 * 1. `classifyTurnDomains` routes accurately without brittle ad-hoc regexes.
 * 2. Unambiguous requests (`confidence === 'exact'`) execute via 0-LLM deterministic fast-paths.
 * 3. Complex/ambiguous/compound requests mount a tiny structured `cross_chain_intent` JSON slice
 *    inside `<context>` instead of bloating system prompts with prose rules and examples.
 */
export function groundCrossChainIntent(
  userInput: string,
  opts?: {
    groundedAliases?: ReadonlyArray<GroundedAlias>;
    boundRails?: BoundChainRails | null;
  }
): GroundedCrossChainIntent | null {
  const clean = normalizeCrossChainUtterance(userInput);
  if (!clean) return null;

  // Strip `.iwallet.sui` handles before chain/asset matching so `@alice.iwallet.sui` never reads as asset "SUI"
  const textNoHandles = clean.replace(/\b[a-z0-9-]+\.iwallet\.sui\b/gi, ' __HANDLE__ ');
  const isSendVerb = /\b(?:send|transfer|pay|tip|wire|withdraw)\b/i.test(textNoHandles);
  const isSwapOrBridgeVerb = /\b(?:swap(?:ping)?|bridge|bridging|convert(?:ing)?|exchange|quote)\b/i.test(
    textNoHandles
  );
  const isQuoteOnly =
    /\b(?:quote|rate|estimate|preview|dry\s*run|how\s+much\s+(?:would|will|do\s+i\s+get))\b/i.test(
      textNoHandles
    ) && !/\b(?:send|transfer|pay|tip|wire|execute|confirm|proceed|do\s+it)\b/i.test(textNoHandles);

  // ---------------------------------------------------------------------------
  // 0. Non-transactional NEAR Intents read intents (status / token list)
  // ---------------------------------------------------------------------------
  if (
    /\b(?:near\s*intents?|1\s*click|cross[- ]?chain|bridge)\b/i.test(textNoHandles) &&
    /\b(?:status|track|progress|settled|settlement)\b/i.test(textNoHandles) &&
    !isSendVerb
  ) {
    return {
      action: 'swap_status',
      kind: 'status',
      confidence: 'inferred',
    };
  }
  if (
    /\b(?:near\s*intents?|1\s*click|cross[- ]?chain|bridge)\b/i.test(textNoHandles) &&
    /\b(?:list|supported|available|which|what)\s+(?:tokens?|coins?|assets?|chains?)\b/i.test(
      textNoHandles
    ) &&
    !isSendVerb
  ) {
    return {
      action: 'list_tokens',
      kind: 'list_tokens',
      confidence: 'inferred',
    };
  }

  const recipientHit = extractRecipientCandidate(clean, opts?.groundedAliases);
  const simpleUtterance = isSimpleCleanUtterance(clean);

  // ---------------------------------------------------------------------------
  // 1. Equivalent-Value Cross-Chain Sends (`EXACT_INPUT` in source asset)
  //    e.g. "send SUI equivalent to 1 XLM to @test"
  //         "send the SUI equivalent of 1 XLM to @test"
  //         "send 1 XLM worth of SUI to @test"
  //         "send SOL equivalent to 2 XLM to @test"
  //         "send whatever ... is equivalent to 1 XLM to test" (voice ASR!)
  // ---------------------------------------------------------------------------
  if (isSendVerb) {
    // 1A. "<destAsset> equivalent (to|of) <amount> <originAsset>"
    const equivReA = new RegExp(
      `\\b(?:send|transfer|pay|tip|wire)\\s+(?:the\\s+)?(?:(${KNOWN_ASSET_TOKEN_PATTERN})\\s+)?(?:on\\s+(${KNOWN_CHAIN_PATTERN})\\s+)?(?:equivalent|worth)\\s+(?:to|of)\\s+(?:my\\s+)?([0-9]+(?:\\.[0-9]+)?)\\s+(?:(${KNOWN_CHAIN_PATTERN})\\s+)?(${KNOWN_ASSET_TOKEN_PATTERN})\\b`,
      'i'
    );
    const eqA = textNoHandles.match(equivReA);
    if (eqA) {
      const amount = Number(eqA[3]);
      const origin = resolveAssetAndChain(eqA[5], eqA[4]);
      const explicitDest = eqA[1] ? resolveAssetAndChain(eqA[1], eqA[2]) : null;
      if (origin && origin.chain && Number.isFinite(amount) && amount > 0) {
        const dest =
          explicitDest && explicitDest.chain
            ? explicitDest
            : explicitDest && !explicitDest.chain
              ? { symbol: explicitDest.symbol, chain: inferOppositeDestination(origin.chain, opts?.boundRails).chain }
              : inferOppositeDestination(origin.chain, opts?.boundRails);

        if (origin.chain !== dest.chain) {
          const isExact =
            simpleUtterance &&
            Boolean(explicitDest) &&
            Boolean(recipientHit?.recipient) &&
            !isQuoteOnly;
          return {
            action: isQuoteOnly ? 'quote_swap' : 'prepare_swap',
            kind: 'equivalent_send',
            originAsset: origin.symbol,
            originChain: origin.chain,
            destinationAsset: dest.symbol,
            destinationChain: dest.chain,
            amount,
            swapType: 'EXACT_INPUT',
            recipient: recipientHit?.recipient ?? null,
            confidence: isExact ? 'exact' : 'inferred',
          };
        }
      }
    }

    // 1B. "send <amount> <originAsset> worth of <destAsset>" / "send <amount> <originAsset> in <destAsset>"
    const worthRe = new RegExp(
      `\\b(?:send|transfer|pay|tip|wire)\\s+(?:my\\s+)?([0-9]+(?:\\.[0-9]+)?)\\s+(?:(${KNOWN_CHAIN_PATTERN})\\s+)?(${KNOWN_ASSET_TOKEN_PATTERN})\\s+(?:worth\\s+of|equivalent\\s+(?:in|of)|in|as)\\s+(?:(${KNOWN_CHAIN_PATTERN})\\s+)?(${KNOWN_ASSET_TOKEN_PATTERN})\\b`,
      'i'
    );
    const eqB = textNoHandles.match(worthRe);
    if (eqB) {
      const amount = Number(eqB[1]);
      const origin = resolveAssetAndChain(eqB[3], eqB[2]);
      const destRaw = resolveAssetAndChain(eqB[5], eqB[4]);
      if (origin && origin.chain && destRaw && Number.isFinite(amount) && amount > 0) {
        const dest = destRaw.chain
          ? destRaw
          : { symbol: destRaw.symbol, chain: inferOppositeDestination(origin.chain, opts?.boundRails).chain };
        if (origin.chain !== dest.chain) {
          const isExact = simpleUtterance && Boolean(recipientHit?.recipient) && !isQuoteOnly;
          return {
            action: isQuoteOnly ? 'quote_swap' : 'prepare_swap',
            kind: 'equivalent_send',
            originAsset: origin.symbol,
            originChain: origin.chain,
            destinationAsset: dest.symbol,
            destinationChain: dest.chain,
            amount,
            swapType: 'EXACT_INPUT',
            recipient: recipientHit?.recipient ?? null,
            confidence: isExact ? 'exact' : 'inferred',
          };
        }
      }
    }

    // 1C. Loose ASR equivalent phrasing: "send whatever ... [is] equivalent to <amount> <originAsset> [to <recipient>]"
    const looseEquivRe = new RegExp(
      `\\b(?:equivalent|worth)\\s+(?:to|of)\\s+([0-9]+(?:\\.[0-9]+)?)\\s+(?:(${KNOWN_CHAIN_PATTERN})\\s+)?(${KNOWN_ASSET_TOKEN_PATTERN})\\b`,
      'i'
    );
    const eqLoose = textNoHandles.match(looseEquivRe);
    if (eqLoose) {
      const amount = Number(eqLoose[1]);
      const origin = resolveAssetAndChain(eqLoose[3], eqLoose[2]);
      if (origin && origin.chain && Number.isFinite(amount) && amount > 0) {
        // Check if a different target asset was mentioned anywhere before "equivalent"
        const beforeEquiv = textNoHandles.slice(0, eqLoose.index ?? 0);
        const destMentionRe = new RegExp(`\\b(${KNOWN_ASSET_TOKEN_PATTERN})\\b`, 'gi');
        let explicitDest: { symbol: string; chain: string } | null = null;
        for (const m of beforeEquiv.matchAll(destMentionRe)) {
          const cand = resolveAssetAndChain(m[1]);
          if (cand && cand.chain && cand.chain !== origin.chain) {
            explicitDest = cand;
          }
        }
        const dest = explicitDest || inferOppositeDestination(origin.chain, opts?.boundRails);
        return {
          action: isQuoteOnly ? 'quote_swap' : 'prepare_swap',
          kind: 'equivalent_send',
          originAsset: origin.symbol,
          originChain: origin.chain,
          destinationAsset: dest.symbol,
          destinationChain: dest.chain,
          amount,
          swapType: 'EXACT_INPUT',
          recipient: recipientHit?.recipient ?? null,
          // Exact if explicit dest + clean + recipient, inferred if messy voice ASR omitted dest
          confidence:
            simpleUtterance && Boolean(explicitDest) && Boolean(recipientHit?.recipient) && !isQuoteOnly
              ? 'exact'
              : 'inferred',
        };
      }
    }

    // -------------------------------------------------------------------------
    // 2. Funded-By-Source-Chain Cross-Chain Sends (`EXACT_OUTPUT` in dest asset)
    //    e.g. "send 0.5 SUI from my XLM to @test"
    //         "send 2 USDC on Sui using my Stellar XLM to @test"
    //         "send 0.1 SOL to @test using my XLM"
    //    NOTE: Standalone XLM sends referencing generic Sui balance ("send 1 XLM from my Sui
    //    balance to @test2") stay on `stellar_prepare_zk_transfer` (returns null here) unless
    //    an explicit origin token OR bridge keyword is specified for non-Stellar destination.
    // -------------------------------------------------------------------------
    const destSendRe = new RegExp(
      `\\b(?:send|transfer|pay|tip|wire)\\s+([0-9]+(?:\\.[0-9]+)?)\\s+(?:(${KNOWN_CHAIN_PATTERN})\\s+)?(${KNOWN_ASSET_TOKEN_PATTERN})(?:\\s+on\\s+(${KNOWN_CHAIN_PATTERN}))?\\b`,
      'i'
    );
    const sourceClauseRe = new RegExp(
      `\\b(?:from|using|with|via)\\s+(?:my\\s+)?(?:(${KNOWN_CHAIN_PATTERN})\\s+)?(${KNOWN_ASSET_TOKEN_PATTERN}|balance|vault|funds?)\\b`,
      'i'
    );
    const destM = textNoHandles.match(destSendRe);
    const srcM = textNoHandles.match(sourceClauseRe);
    if (destM && srcM) {
      const amount = Number(destM[1]);
      const dest = resolveAssetAndChain(destM[3], destM[2] || destM[4]);
      const srcChainHint = srcM[1] || '';
      const srcAssetToken = srcM[2] || '';
      let origin: { symbol: string; chain: string } | null = null;
      if (/^(?:balance|vault|funds?)$/i.test(srcAssetToken)) {
        const mappedChain = srcChainHint ? CHAIN_WORD_MAP[srcChainHint.toLowerCase()] || '' : '';
        if (mappedChain === 'stellar') origin = { symbol: 'XLM', chain: 'stellar' };
        else if (mappedChain === 'sol') origin = { symbol: 'SOL', chain: 'sol' };
        else if (mappedChain === 'sui') origin = { symbol: 'USDC', chain: 'sui' };
      } else {
        origin = resolveAssetAndChain(srcAssetToken, srcChainHint);
      }

      // Preserve dedicated `stellar_prepare_zk_transfer` auto-bridge path for `send <N> XLM from my Sui ...`
      const isSuiFundedXlmSend =
        dest?.chain === 'stellar' &&
        dest.symbol === 'XLM' &&
        origin?.chain === 'sui' &&
        !/\b(?:near\s*intents?|1\s*click|bridge)\b/i.test(textNoHandles);

      if (
        !isSuiFundedXlmSend &&
        dest &&
        dest.chain &&
        origin &&
        origin.chain &&
        origin.chain !== dest.chain &&
        Number.isFinite(amount) &&
        amount > 0
      ) {
        const isExact = simpleUtterance && Boolean(recipientHit?.recipient) && !isQuoteOnly;
        return {
          action: isQuoteOnly ? 'quote_swap' : 'prepare_swap',
          kind: 'funded_cross_chain_send',
          originAsset: origin.symbol,
          originChain: origin.chain,
          destinationAsset: dest.symbol,
          destinationChain: dest.chain,
          amount,
          swapType: 'EXACT_OUTPUT',
          recipient: recipientHit?.recipient ?? null,
          confidence: isExact ? 'exact' : 'inferred',
        };
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 3. Cross-Chain Bridge / Swap & Same-Chain Stellar SDEX Swaps (`EXACT_INPUT`)
  //    e.g. "bridge 2 XLM to SUI for @test"
  //         "swap 5 XLM to SUI"
  //         "swap 5 XLM to USDC" (Stellar SDEX via unified tool)
  //         "quote 2 XLM to SUI"
  // ---------------------------------------------------------------------------
  if (isSwapOrBridgeVerb) {
    const swapPairRe = new RegExp(
      `\\b(?:swap(?:ping)?|bridge|bridging|convert(?:ing)?|exchange|quote)\\s+([0-9]+(?:\\.[0-9]+)?)\\s+(?:(${KNOWN_CHAIN_PATTERN})\\s+)?(${KNOWN_ASSET_TOKEN_PATTERN})(?:\\s+(?:on|from)\\s+(${KNOWN_CHAIN_PATTERN}))?\\s+(?:to|into|for|as)\\s+(?:(${KNOWN_CHAIN_PATTERN})\\s+)?(${KNOWN_ASSET_TOKEN_PATTERN})(?:\\s+on\\s+(${KNOWN_CHAIN_PATTERN}))?\\b`,
      'i'
    );
    const sm = textNoHandles.match(swapPairRe);
    if (sm) {
      const amount = Number(sm[1]);
      const originRaw = resolveAssetAndChain(sm[3], sm[2] || sm[4]);
      const destRaw = resolveAssetAndChain(sm[6], sm[5] || sm[7]);
      if (originRaw && destRaw && Number.isFinite(amount) && amount > 0) {
        let originChain = originRaw.chain;
        let destChain = destRaw.chain;
        // "swap 5 XLM to USDC" / "swap 5 USDC to XLM" -> Stellar SDEX same-chain swap
        const isStellarSdex =
          (originChain === 'stellar' && !destChain && destRaw.symbol === 'USDC') ||
          (!originChain && originRaw.symbol === 'USDC' && destChain === 'stellar');
        if (isStellarSdex) {
          originChain = 'stellar';
          destChain = 'stellar';
        }

        const isCrossChain = Boolean(originChain && destChain && originChain !== destChain);
        if (isCrossChain || isStellarSdex) {
          const textOutsidePair = clean.replace(sm[0], ' ');
          const swapRecipient = extractRecipientCandidate(textOutsidePair, opts?.groundedAliases);
          const hasRecip = Boolean(swapRecipient?.recipient);
          const action: NearIntentsSubAction = isQuoteOnly ? 'quote_swap' : 'prepare_swap';
          const kind: CrossChainIntentKind = isQuoteOnly
            ? 'quote'
            : isStellarSdex
              ? 'same_chain_stellar_sdex'
              : hasRecip
                ? 'bridge_send'
                : 'cross_chain_swap';
          return {
            action,
            kind,
            originAsset: originRaw.symbol,
            originChain,
            destinationAsset: destRaw.symbol,
            destinationChain: destChain,
            amount,
            swapType: 'EXACT_INPUT',
            ...(hasRecip ? { recipient: swapRecipient!.recipient } : {}),
            confidence: simpleUtterance ? 'exact' : 'inferred',
          };
        }
      }
    }
  }

  return null;
}

/**
 * Detects cross-chain equivalent/funded send cues even when the user hasn't stated an explicit
 * number yet (e.g. "send the SUI equivalent of my XLM to @test"), ensuring domain classification
 * routes to `near_intents` rather than single-chain `stellar_rail`.
 */
export function hasCrossChainEquivalentSendCue(userInput: string): boolean {
  const clean = normalizeCrossChainUtterance(userInput).replace(/\b[a-z0-9-]+\.iwallet\.sui\b/gi, '');
  if (!/\b(?:send|transfer|pay|tip|wire|withdraw)\b/i.test(clean)) return false;
  if (
    /\b(?:equivalent|worth)\s+(?:to|of)\s+(?:my\s+)?(?:[\d.,]+\s+)?(?:xlm|lumens?|stellar|sol|solana|sui|usdc|eth|btc)\b/i.test(
      clean
    )
  ) {
    return true;
  }
  if (
    /\b(?:sui|deep|wal|cetus|sol|solana)\s+(?:equivalent|worth)\b/i.test(clean) &&
    /\b(?:xlm|lumens?|stellar|sol|solana|sui)\b/i.test(clean)
  ) {
    return true;
  }
  if (
    /\b(?:send|transfer|pay|tip|wire|withdraw)\s+(?:the\s+)?(?:[\d.,]+\s+)?(?:sui|deep|wal|cetus)\b/i.test(
      clean
    ) &&
    /\b(?:from|using|with)\s+(?:my\s+)?(?:stellar|xlm|lumens?|sol|solana)\b/i.test(clean)
  ) {
    return true;
  }
  return false;
}

