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
  BLUB: { symbol: 'BLUB', chain: 'sui' },
  HIPPO: { symbol: 'HIPPO', chain: 'sui' },
  FUD: { symbol: 'FUD', chain: 'sui' },
  NS: { symbol: 'NS', chain: 'sui' },
  TURBOS: { symbol: 'TURBOS', chain: 'sui' },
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
  XRP: { symbol: 'XRP', chain: 'xrp' },
  RIPPLE: { symbol: 'XRP', chain: 'xrp' },
  DOGE: { symbol: 'DOGE', chain: 'doge' },
  DOGECOIN: { symbol: 'DOGE', chain: 'doge' },
  LTC: { symbol: 'LTC', chain: 'ltc' },
  LITECOIN: { symbol: 'LTC', chain: 'ltc' },
  BCH: { symbol: 'BCH', chain: 'bch' },
  ZEC: { symbol: 'ZEC', chain: 'zec' },
  ZCASH: { symbol: 'ZEC', chain: 'zec' },
  DASH: { symbol: 'DASH', chain: 'dash' },
  STRK: { symbol: 'STRK', chain: 'starknet' },
  XDAI: { symbol: 'XDAI', chain: 'gnosis' },
  BERA: { symbol: 'BERA', chain: 'bera' },
  MON: { symbol: 'MON', chain: 'monad' },
  MOVE: { symbol: 'MOVE', chain: 'movement' },
  ALEO: { symbol: 'ALEO', chain: 'aleo' },
  HYPE: { symbol: 'HYPE', chain: 'hypercore' },
  XPL: { symbol: 'XPL', chain: 'plasma' },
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
  xrp: 'xrp',
  ripple: 'xrp',
  doge: 'doge',
  dogecoin: 'doge',
  ltc: 'ltc',
  litecoin: 'ltc',
  bch: 'bch',
  zec: 'zec',
  zcash: 'zec',
  dash: 'dash',
  starknet: 'starknet',
  strk: 'starknet',
  gnosis: 'gnosis',
  scroll: 'scroll',
  bera: 'bera',
  berachain: 'bera',
  monad: 'monad',
  mon: 'monad',
  xlayer: 'xlayer',
  abstract: 'abs',
  abs: 'abs',
  hypercore: 'hypercore',
  movement: 'movement',
  aleo: 'aleo',
  plasma: 'plasma',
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
  'SUI|DEEP|WAL|CETUS|BLUE|NAVX|SCA|AFSUI|HASUI|BUCK|LOFI|BLUB|HIPPO|FUD|NS|TURBOS|XLM|LUMENS?|STELLAR|AQUA|SHX|SOL|SOLANA|JUP|BONK|WIF|JITOSOL|USDC|USDT|ETH|ETHEREUM|BNB|ADA|CARDANO|BTC|BITCOIN|NEAR|AVAX|POL|MATIC|ARB|OP|TRX|TON|APT|XRP|RIPPLE|DOGE|DOGECOIN|LTC|LITECOIN|BCH|ZEC|ZCASH|DASH|STRK|XDAI|BERA|MON|MOVE|ALEO|HYPE|XPL';

const KNOWN_CHAIN_PATTERN =
  'sui|stellar|sol|solana|eth|ethereum|bnb|bsc|cardano|ada|base|arb|arbitrum|op|optimism|pol|polygon|btc|bitcoin|near|avax|avalanche|tron|ton|toncoin|aptos|xrp|ripple|doge|dogecoin|ltc|litecoin|bch|zec|zcash|dash|starknet|gnosis|scroll|bera|berachain|monad|xlayer|abstract|hypercore|movement|aleo|plasma';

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
    .replace(/\bwal\s+let\b/gi, 'wallet')
    .replace(
      /\b(?:form|from)\s+(my|the)\s+wallet\b(?=\s+(?:with|from|using|via|on|in)\b)/gi,
      'fund $1 wallet'
    )
    .replace(/\b(?:et\s*here\s*um|ether\s+eum|ether\s+ium)\b/gi, 'Ethereum')
    .replace(/\bb\s+n\s+b\b/gi, 'BNB')
    .replace(/\bc\s*ard\s*ano\b/gi, 'Cardano')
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
      /\b(\d+(?:\.\d+)?)(xlm|sui|sol|usdc|usdt|btc|eth|bnb|ada|jup|bonk|wif|deep|wal)\b/gi,
      (_m, amt: string, sym: string) => `${amt} ${sym.toUpperCase()}`
    )
    .replace(
      /\b(one|two|three|four|five|six|seven|eight|nine|ten)\s+(?=xlm\b|lumens?\b|sui\b|sol\b|usdc\b|usdt\b|deep\b|wal\b|btc\b|eth\b|bnb\b|ada\b)/gi,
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

  // Dollar-denominated native-asset sends ("send 1 USDC worth of XLM to G...") are NOT cross-chain
  // bridges; they route to the Stellar send tool which auto-picks/bridges the funding vault.
  if (parseUsdDenominatedAssetSend(clean)) return null;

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
export interface UsdDenominatedAssetSend {
  amountUsd: number;
  asset: 'XLM';
  chain: 'stellar';
  recipient: string | null;
}

/**
 * Detects dollar-denominated sends of a native asset where the stablecoin is only a unit of
 * value, NOT a chosen funding source: "send 1 USDC worth of XLM to G...", "send $2 of XLM to @david",
 * "transfer 5 dollars in XLM to ...". The user's Sui + Stellar vaults are auto-selected/aggregated
 * downstream, so we must never ask "which USDC" for these.
 * Returns null when the user explicitly pinned a source chain ("from my Sui USDC", "Stellar USDC").
 */
export function parseUsdDenominatedAssetSend(userInput: string): UsdDenominatedAssetSend | null {
  const clean = normalizeCrossChainUtterance(userInput);
  if (!clean) return null;
  const text = clean.replace(/\b[a-z0-9-]+\.iwallet\.sui\b/gi, ' __HANDLE__ ');
  if (!/\b(?:send|transfer|pay|tip|wire)\b/i.test(text)) return null;
  if (
    /\b(?:sui|stellar)\s+(?:usdc|usdt)\b|\b(?:usdc|usdt)\s+(?:on|from)\s+(?:sui|stellar)\b|\b(?:from|using|with)\s+(?:my\s+)?(?:sui|stellar)\b/i.test(
      text
    )
  ) {
    return null;
  }
  const m = text.match(
    /\b(?:send|transfer|pay|tip|wire)\s+(?:(?:about|around|roughly)\s+)?(?:\$\s*([0-9]+(?:\.[0-9]+)?)|([0-9]+(?:\.[0-9]+)?)\s*(?:usdc|usdt|usd|dollars?|bucks?))\s+(?:worth\s+of|worth\s+in|in|of)\s+(?:xlm|lumens?|stellar)\b/i
  );
  if (!m) return null;
  const amountUsd = Number(m[1] ?? m[2]);
  if (!Number.isFinite(amountUsd) || amountUsd <= 0) return null;
  const tail = text.slice((m.index ?? 0) + m[0].length);
  const recipientHit = extractRecipientCandidate(tail);
  return {
    amountUsd,
    asset: 'XLM',
    chain: 'stellar',
    recipient: recipientHit?.recipient ?? null,
  };
}

export function hasCrossChainEquivalentSendCue(userInput: string): boolean {
  // Dollar-denominated XLM sends are plain Stellar sends (funding vault auto-selected), not bridges.
  if (parseUsdDenominatedAssetSend(userInput)) return false;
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

// =============================================================================
// External-Chain Funding Clarification & Multi-Turn Follow-Up Resolution
// =============================================================================

export interface CrossChainClarificationNeeded {
  originChain: string | null;
  originChainLabel: string | null;
  originAsset: string | null;
  amount: number | null;
  destinationChain: 'sui' | 'stellar' | null;
  destinationAsset: string | null;
  recipient: string | null;
  missing: Array<'originToken' | 'amount' | 'destinationVault'>;
  promptDirective: string;
}

const EXTERNAL_CHAIN_DISPLAY: Record<string, string> = {
  eth: 'Ethereum',
  bsc: 'BNB Chain',
  btc: 'Bitcoin',
  cardano: 'Cardano',
  base: 'Base',
  arb: 'Arbitrum',
  op: 'Optimism',
  pol: 'Polygon',
  avax: 'Avalanche',
  near: 'NEAR',
  ton: 'TON',
  tron: 'Tron',
  sol: 'Solana',
};

const EXTERNAL_CHAIN_TOKEN_EXAMPLES: Record<string, string> = {
  eth: 'ETH or USDC',
  bsc: 'BNB or USDC',
  base: 'USDC or ETH',
  arb: 'USDC or ETH',
  op: 'USDC or ETH',
  pol: 'USDC or POL',
  sol: 'SOL or USDC',
  avax: 'AVAX or USDC',
  near: 'NEAR or USDC',
  ton: 'TON or USDT',
  tron: 'USDT or TRX',
};

const MULTI_ASSET_EXTERNAL_CHAINS = new Set([
  'eth',
  'bsc',
  'base',
  'arb',
  'op',
  'pol',
  'sol',
  'avax',
  'near',
  'ton',
  'tron',
]);

const CLARIFICATION_SPOKEN_AMOUNTS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  fifteen: 15,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  hundred: 100,
  thousand: 1000,
};

function stripTrailingDuplicateUserTurn(
  recentHistory?: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>,
  currentUserInput?: string
): Array<{ role: 'user' | 'assistant'; content: string }> {
  if (!Array.isArray(recentHistory) || recentHistory.length === 0) return [];
  const trimmed = recentHistory.slice(-10);
  if (currentUserInput && trimmed.length > 0) {
    const last = trimmed[trimmed.length - 1]!;
    if (
      last.role === 'user' &&
      normalizeCrossChainUtterance(last.content).toLowerCase() ===
        normalizeCrossChainUtterance(currentUserInput).toLowerCase()
    ) {
      return trimmed.slice(0, -1);
    }
  }
  return trimmed;
}

function isAssistantCrossChainClarificationMessage(content: string): boolean {
  const clean = String(content || '').trim();
  if (!clean) return false;
  // Already prepared a live swap card -> not a pending clarification question
  if (
    /\b(?:external\s+cross[- ]?chain\s+swap\s+ready|deposit\s+address\s+shown\s+on\s+screen|near\s*intents\s+1click\s+quote:)\b/i.test(
      clean
    )
  ) {
    return false;
  }
  const looksLikeQuestion =
    clean.includes('?') ||
    /\b(?:which|how\s+much|what\s+(?:amount|token|asset|vault)|would\s+you\s+(?:like|prefer)|do\s+you\s+prefer|let\s+me\s+know|please\s+(?:provide|enter|share|specify|give))\b/i.test(
      clean
    );
  if (!looksLikeQuestion) return false;

  const asksAboutVaultChoice =
    /\b(?:destination\s+vault|which\s+vault|preferred\s+vault|sui\s+vault|stellar\s+vault|sui\s*(?:\([^)]*\))?\s+or\s+(?:your\s+)?stellar|stellar\s*(?:\([^)]*\))?\s+or\s+(?:your\s+)?sui)\b/i.test(
      clean
    );
  const asksAboutAmountOrToken =
    /\b(?:how\s+much|what\s+amount|which\s+(?:token|asset|coin|chain)|what\s+(?:token|asset|coin))\b/i.test(
      clean
    );
  const asksAboutSwapAddress =
    /\b(?:stellar\s+address|destination\s+address|recipient\s+address|wallet\s+address|xlm\s+address|solana\s+address|evm\s+address)\b/i.test(
      clean
    ) && /\b(?:swap|bridge|cross[- ]?chain|near\s*intents?|convert|exchange)\b/i.test(clean);
  const mentionsExternalOrCrossChain =
    /\b(?:ethereum|eth\b|bnb|bsc|bitcoin|btc\b|cardano|ada\b|base\b|arbitrum|polygon|optimism|avalanche|solana|near\s*intents?|cross[- ]?chain|external\s+chain)\b/i.test(
      clean
    );

  // Exclude Naira/Linq clarifications so Naira onramp replies stay on `naira_onramp`
  if (
    /\b(?:naira|ngn|₦|nuban|linq|bank\s+transfer|nigerian\s+bank)\b/i.test(clean) &&
    !mentionsExternalOrCrossChain
  ) {
    return false;
  }

  return (
    asksAboutSwapAddress ||
    (asksAboutVaultChoice && (mentionsExternalOrCrossChain || asksAboutAmountOrToken)) ||
    (asksAboutAmountOrToken && mentionsExternalOrCrossChain)
  );
}

/**
 * Returns true when the immediately preceding assistant turn asked the user to clarify
 * missing external-chain funding parameters (amount, source token, or Sui vs Stellar vault).
 */
export function isPendingCrossChainClarificationHistory(
  recentHistory?: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>,
  currentUserInput?: string
): boolean {
  const hist = stripTrailingDuplicateUserTurn(recentHistory, currentUserInput);
  if (hist.length === 0) return false;
  const last = hist[hist.length - 1]!;
  if (last.role !== 'assistant') return false;
  return isAssistantCrossChainClarificationMessage(last.content);
}

/**
 * Detects whether `userInput` is answering a pending cross-chain funding clarification
 * (e.g. "50 USDC to my Stellar vault", "0.05 ETH to Sui", "Stellar", "my Sui vault")
 * rather than pivoting to a brand-new unrelated command.
 */
export function isCrossChainClarificationFollowup(
  userInput: string,
  recentHistory?: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>
): boolean {
  if (!isPendingCrossChainClarificationHistory(recentHistory, userInput)) {
    return false;
  }
  const clean = normalizeCrossChainUtterance(userInput);
  if (!clean) return false;

  // Explicit cancellation or pivot away
  if (
    /^\s*(?:no|nope|nah|cancel|stop|never\s*mind|forget\s+it|scratch\s+that|actually\s+(?:cancel|never\s*mind|stop))\b/i.test(
      clean
    )
  ) {
    return false;
  }

  // Unrelated domain pivot (balances, prices, charts, NFTs, Naira bank, forecasts, etc.)
  if (
    /\b(?:balance|balances|price|prices|history|transactions?|txs?|chart|graph|plot|nft|nfts|mint|kiosk|forecast|predict|headline|breaking\s+news|voice|accent|persona|naira|ngn|₦|opay|palmpay|kuda|moniepoint|gtbank|uba|nuban|bank\s+account|off[- ]?ramp|cash\s*out|watch\s*list|rug\s*risk|coingecko)\b/i.test(
      clean
    )
  ) {
    return false;
  }

  // Standalone native transfer to another person (e.g. "actually send 1 XLM to @test2") without external chain
  const mentionsExternalChain =
    /\b(?:ethereum|eth|bnb|bsc|bitcoin|btc|cardano|ada|arbitrum|arb|polygon|matic|pol|optimism|avalanche|avax|tron|trx|ton)\b/i.test(
      clean
    ) || /\b(?:on|from)\s+base\b/i.test(clean);
  if (
    !mentionsExternalChain &&
    /\b(?:send|transfer|pay|tip|wire)\b/i.test(clean) &&
    /(?:@[a-z0-9_-]{2,}|\b[a-z0-9-]{2,}\.(?:iwallet\.)?sui\b|\b[GC][A-Z2-7]{55}\b)/i.test(clean) &&
    /\b(?:xlm|lumens?|sui|sol)\b/i.test(clean)
  ) {
    return false;
  }

  // Must supply at least one relevant answer piece (amount, token, vault, chain, @recipient, or pasted address)
  return (
    /\d/.test(clean) ||
    /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|forty|fifty|hundred|thousand)\b/i.test(
      clean
    ) ||
    /\b(?:sui|stellar|xlm|lumens?|usdc|usdt|eth|ethereum|bnb|bsc|btc|bitcoin|ada|cardano|sol|solana|base|arbitrum|polygon|optimism|vault|wallet)\b/i.test(
      clean
    ) ||
    /@[a-z0-9_-]{2,}/i.test(clean) ||
    /\b[GC][A-Z2-7]{55}\b/.test(clean) ||
    /\b0x[a-f0-9]{16,64}\b/i.test(clean)
  );
}

interface ParsedCrossChainFundingState {
  originChain: string | null;
  originAsset: string | null;
  amount: number | null;
  destinationChain: 'sui' | 'stellar' | null;
  destinationAsset: string | null;
  recipient: string | null;
  isFollowup: boolean;
  isQuoteOnly: boolean;
}

function collectCrossChainClarificationExchangeUsers(
  userInput: string,
  recentHistory?: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>
): string[] {
  const hist = stripTrailingDuplicateUserTurn(recentHistory, userInput);
  const collected: string[] = [];
  // Walk backwards through contiguous clarification assistant turns + their preceding user turns (up to 2 prior user turns)
  let idx = hist.length - 1;
  while (idx >= 0 && collected.length < 2) {
    const entry = hist[idx]!;
    if (entry.role === 'assistant') {
      if (!isAssistantCrossChainClarificationMessage(entry.content)) break;
      idx--;
      continue;
    }
    if (entry.role === 'user') {
      const normalized = normalizeCrossChainUtterance(entry.content);
      if (normalized) collected.unshift(normalized);
      idx--;
    }
  }
  collected.push(normalizeCrossChainUtterance(userInput));
  return collected;
}

function parseCrossChainFundingState(
  userInput: string,
  recentHistory?: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>,
  opts?: { groundedAliases?: ReadonlyArray<GroundedAlias> }
): ParsedCrossChainFundingState | null {
  const cleanCurrent = normalizeCrossChainUtterance(userInput);
  if (!cleanCurrent) return null;

  const isFollowup = isCrossChainClarificationFollowup(cleanCurrent, recentHistory);
  const parts = isFollowup
    ? collectCrossChainClarificationExchangeUsers(cleanCurrent, recentHistory)
    : [cleanCurrent];
  const combined = parts.join(' . ');

  // Require an actionable funding/deposit/send/swap/bridge/quote cue (unless answering our clarification)
  const hasActionCue =
    /\b(?:fund|deposit|top\s*up|load|add|send|pay|transfer|bridge|swap|convert|exchange|quote|put|move|bring)\b/i.test(
      combined
    );
  if (!isFollowup && !hasActionCue) {
    return null;
  }

  const isQuoteOnly =
    /\b(?:quote|rate|estimate|preview|dry\s*run|how\s+much\s+(?:would|will|do\s+i\s+get))\b/i.test(
      combined
    ) && !/\b(?:fund|deposit|top\s*up|load|send|transfer|pay|tip|wire|execute|confirm|proceed|do\s+it)\b/i.test(combined);

  // Strip handles, addresses, and "1Click" before parsing amounts & tokens
  const noHandles = combined
    .replace(/@[a-z0-9_-]{2,40}/gi, ' __HANDLE__ ')
    .replace(/\b[a-z0-9-]{2,40}\.(?:iwallet\.)?sui\b/gi, ' __HANDLE__ ')
    .replace(/\b0x[a-f0-9]{10,64}\b/gi, ' __ADDR__ ')
    .replace(/\b[GC][A-Z2-7]{55}\b/gi, ' __ADDR__ ')
    .replace(/\b(?:1\s*click|one[- ]?click)\b/gi, ' __1CLICK__ ')
    .replace(/\bnear\s*intents?\b/gi, ' __NEAR_INTENTS__ ');

  // 1. Detect external origin chain
  let originChain: string | null = null;
  if (/\b(?:ethereum|eth|weth|ether)\b/i.test(noHandles)) originChain = 'eth';
  else if (/\b(?:bnb\s+chain|bsc|binance\s+smart\s+chain|bnb)\b/i.test(noHandles)) originChain = 'bsc';
  else if (/\b(?:bitcoin|btc)\b/i.test(noHandles)) originChain = 'btc';
  else if (/\b(?:cardano|ada)\b/i.test(noHandles)) originChain = 'cardano';
  else if (
    /\bbase\b/i.test(noHandles) &&
    /\b(?:from|on|in|using|via|chain|network|usdc|eth)\b/i.test(noHandles)
  ) {
    originChain = 'base';
  } else if (/\b(?:arbitrum|arb)\b/i.test(noHandles)) originChain = 'arb';
  else if (/\b(?:optimism|\bop\b)\b/i.test(noHandles)) originChain = 'op';
  else if (/\b(?:polygon|matic|pol)\b/i.test(noHandles)) originChain = 'pol';
  else if (/\b(?:avalanche|avax)\b/i.test(noHandles)) originChain = 'avax';
  else if (/\b(?:tron|trx)\b/i.test(noHandles)) originChain = 'tron';
  else if (/\b(?:toncoin|ton)\b/i.test(noHandles)) originChain = 'ton';
  else if (/\bnear\b/i.test(noHandles)) originChain = 'near';
  else if (
    /\b(?:solana|sol)\b/i.test(noHandles) &&
    /\b(?:from|on|in|using|via|with)\s+(?:my\s+|some\s+)?(?:[\d.,]+\s+)?(?:solana|sol)\b/i.test(
      noHandles
    )
  ) {
    originChain = 'sol';
  }

  // 2. Detect explicit numeric amount (digits or spoken amount word)
  let amount: number | null = null;
  const digitMatch = noHandles.match(/(?:^|[\s$,(])(\d+(?:,\d{3})*(?:\.\d+)?)(?=$|[\s.,!?%a-z])/i);
  if (digitMatch?.[1]) {
    const parsed = Number(digitMatch[1].replace(/,/g, ''));
    if (Number.isFinite(parsed) && parsed > 0) {
      amount = parsed;
    }
  }
  if (amount === null) {
    const spokenMatch = noHandles.match(
      /\b(one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|forty|fifty|hundred|thousand)\s+(?:dollars?|usd|usdc|usdt|eth|bnb|btc|ada|sol|pol|avax|near|ton|trx|sui|xlm)\b/i
    );
    if (spokenMatch?.[1]) {
      amount = CLARIFICATION_SPOKEN_AMOUNTS[spokenMatch[1].toLowerCase()] ?? null;
    }
  }

  // 3. Detect explicit origin token (distinguishing chain name "Ethereum"/"BNB Chain"/"Base" from specific token!)
  let originAsset: string | null = null;
  // 3a. Highest priority: explicit `<amount> <TOKEN>` pair (e.g. "0.05 ETH", "50 USDC", "0.1 BNB")
  const amountTokenMatch = noHandles.match(
    /(?:^|[\s$,(])\d+(?:,\d{3})*(?:\.\d+)?\s+(usdc|usdt|eth|weth|ether|bnb|btc|bitcoin|ada|cardano|sol|avax|avalanche|pol|matic|trx|ton|toncoin)\b/i
  );
  if (amountTokenMatch?.[1]) {
    const tok = amountTokenMatch[1].toUpperCase();
    if (tok === 'WETH' || tok === 'ETHER') originAsset = 'ETH';
    else if (tok === 'BITCOIN') originAsset = 'BTC';
    else if (tok === 'CARDANO') originAsset = 'ADA';
    else if (tok === 'AVALANCHE') originAsset = 'AVAX';
    else if (tok === 'MATIC') originAsset = 'POL';
    else if (tok === 'TONCOIN') originAsset = 'TON';
    else originAsset = tok;
  }

  // 3b. Fallback: explicit token name outside destination-vault phrases (e.g. "fund my wallet with USDC from Ethereum")
  if (!originAsset) {
    const originAssetText = noHandles
      .replace(
        /\b(?:to|into|in|as|for)\s+(?:my\s+)?(?:sui|stellar)\s+(?:vault\s+)?(?:(?:in|as|for)\s+)?(?:usdc|usdt)\b/gi,
        ' '
      )
      .replace(/\b(?:receive|get|want)\s+(?:in\s+)?(?:usdc|usdt)\b/gi, ' ')
      .replace(/\b(?:as|for)\s+(?:usdc|usdt)\b/gi, ' ');

    if (/\b(?:eth|weth|ether)\b/i.test(originAssetText)) originAsset = 'ETH';
    else if (/\bbnb\b(?!\s+chain\b)/i.test(originAssetText)) originAsset = 'BNB';
    else if (/\b(?:btc|bitcoin)\b/i.test(originAssetText)) originAsset = 'BTC';
    else if (/\b(?:ada|cardano)\b/i.test(originAssetText)) originAsset = 'ADA';
    else if (/\bsol\b/i.test(originAssetText)) originAsset = 'SOL';
    else if (/\b(?:avax|avalanche)\b/i.test(originAssetText)) originAsset = 'AVAX';
    else if (/\b(?:pol|matic)\b/i.test(originAssetText)) originAsset = 'POL';
    else if (/\b(?:trx)\b/i.test(originAssetText)) originAsset = 'TRX';
    else if (/\b(?:ton|toncoin)\b/i.test(originAssetText)) originAsset = 'TON';
    else if (originChain === 'near' && /\b(?:near|wnear)\b/i.test(originAssetText)) originAsset = 'NEAR';
    else if (/\b(?:usdc)\b/i.test(originAssetText)) originAsset = 'USDC';
    else if (/\b(?:usdt)\b/i.test(originAssetText)) originAsset = 'USDT';
  }

  // 4. Detect destination vault (Sui vs Stellar), ignoring source clauses like "from my Sui balance"
  const destText = noHandles.replace(
    /\b(?:from|using)\s+(?:my\s+)?(?:sui|stellar)(?:\s+(?:vault|balance|wallet))?\b/gi,
    ' '
  );
  let destinationChain: 'sui' | 'stellar' | null = null;
  let destinationAsset: string | null = null;
  if (/\b(?:stellar|xlm|lumens?)\b/i.test(destText)) {
    destinationChain = 'stellar';
    if (/\b(?:xlm|lumens?)\b/i.test(destText)) {
      destinationAsset = 'XLM';
    } else if (/\busdc\b/i.test(destText)) {
      destinationAsset = 'USDC';
    }
  } else if (/\b(?:sui|deep|wal)\b/i.test(destText)) {
    destinationChain = 'sui';
    if (
      /\b(?:(?:in|as|for)\s+sui\b|into\s+sui\s+tokens?|sui\s+tokens?|receive\s+sui|sui\s+sui\b)/i.test(
        destText
      )
    ) {
      destinationAsset = 'SUI';
    } else if (/\b(?:sui\s+(?:vault\s+)?(?:(?:in|as|for)\s+)?usdc|(?:usdc)\s+(?:on|in)\s+sui|(?:as|for)\s+usdc)\b/i.test(destText)) {
      destinationAsset = 'USDC';
    } else if (/\b(?:sui\s+(?:vault\s+)?(?:(?:in|as|for)\s+)?usdt|(?:usdt)\s+(?:on|in)\s+sui|(?:as|for)\s+usdt)\b/i.test(destText)) {
      destinationAsset = 'USDT';
    } else if (/\b(?:deep)\b/i.test(destText)) {
      destinationAsset = 'DEEP';
    } else if (/\b(?:wal)\b/i.test(destText)) {
      destinationAsset = 'WAL';
    }
  }

  // 5. Detect external recipient (if paying another user rather than self-funding)
  const recipientHit = extractRecipientCandidate(combined, opts?.groundedAliases);
  const recipient = recipientHit?.recipient ?? null;

  return {
    originChain,
    originAsset,
    amount,
    destinationChain,
    destinationAsset,
    recipient,
    isFollowup,
    isQuoteOnly,
  };
}

/**
 * Deterministically checks whether a cross-chain external funding / deposit / send turn
 * is missing required user inputs (token, amount, or preferred destination vault: Sui vs Stellar).
 *
 * Returns `null` when all required parameters are present (or when the turn is read-only,
 * a confirmation, or an already-grounded internal cross-chain swap/send).
 * Otherwise returns a structured clarification packet so the agent asks concisely instead
 * of inventing a placeholder amount (like 10 USDC) or assuming Sui vs Stellar.
 */
export function detectCrossChainFundingClarification(
  userInput: string,
  recentHistory?: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>,
  opts?: { groundedAliases?: ReadonlyArray<GroundedAlias> }
): CrossChainClarificationNeeded | null {
  const cleanCurrent = normalizeCrossChainUtterance(userInput);
  if (!cleanCurrent) return null;

  // Read-only NEAR Intents tools (status / token list) never require amount or vault
  const selectedTools = selectNearIntentsSubIntentTools(cleanCurrent, recentHistory);
  if (
    selectedTools.includes('near_intents_swap_status') ||
    selectedTools.includes('near_intents_list_tokens')
  ) {
    return null;
  }

  // Never block bare confirmation replies
  if (/^\s*(?:yes|yeah|yep|yup|sure|ok(?:ay)?|confirm|go\s+ahead|proceed|do\s+it)\s*[.!?]*\s*$/i.test(cleanCurrent)) {
    return null;
  }

  // Already-complete grounded swaps/bridges/equivalent sends (e.g. "swap 5 XLM to SUI",
  // "send SUI equivalent to 1 XLM to @test", "bridge 2 SUI to XLM") never need clarification
  const exactGrounded = groundCrossChainIntent(cleanCurrent, {
    groundedAliases: opts?.groundedAliases,
  });
  if (
    exactGrounded &&
    (exactGrounded.action === 'prepare_swap' || exactGrounded.action === 'quote_swap') &&
    typeof exactGrounded.amount === 'number' &&
    exactGrounded.amount > 0 &&
    Boolean(exactGrounded.originAsset) &&
    Boolean(exactGrounded.destinationAsset) &&
    Boolean(exactGrounded.destinationChain)
  ) {
    return null;
  }

  const parsed = parseCrossChainFundingState(cleanCurrent, recentHistory, opts);
  if (!parsed) return null;

  // Only enforce external-chain clarification when the request involves an external chain
  // (or unspecified cross-chain funding/deposit without internal Sui/Stellar origin pair).
  const isExternalOrGenericFunding =
    Boolean(parsed.originChain && EXTERNAL_CHAIN_DISPLAY[parsed.originChain]) ||
    (!parsed.originChain &&
      /\b(?:cross[- ]?chain|external|another\s+chain|near\s*intents?)\b/i.test(cleanCurrent));
  if (!isExternalOrGenericFunding) {
    return null;
  }

  const missing: Array<'originToken' | 'amount' | 'destinationVault'> = [];
  const needsOriginToken =
    !parsed.originAsset &&
    (!parsed.originChain || MULTI_ASSET_EXTERNAL_CHAINS.has(parsed.originChain));
  if (needsOriginToken) {
    missing.push('originToken');
  }
  if (parsed.amount === null) {
    missing.push('amount');
  }
  // For self-funding (no external @recipient), always confirm preferred destination vault (Sui vs Stellar)
  if (!parsed.recipient && !parsed.destinationChain) {
    missing.push('destinationVault');
  }

  if (missing.length === 0) {
    return null;
  }

  const chainLabel = parsed.originChain ? EXTERNAL_CHAIN_DISPLAY[parsed.originChain] || parsed.originChain.toUpperCase() : null;
  const tokenHint = parsed.originChain ? EXTERNAL_CHAIN_TOKEN_EXAMPLES[parsed.originChain] || 'USDC or native token' : 'token and chain';

  const knownPieces: string[] = [];
  if (parsed.amount !== null && parsed.originAsset) {
    knownPieces.push(`${parsed.amount} ${parsed.originAsset}`);
  } else if (parsed.originAsset) {
    knownPieces.push(parsed.originAsset);
  } else if (parsed.amount !== null) {
    knownPieces.push(`amount ${parsed.amount}`);
  }
  if (chainLabel) {
    knownPieces.push(`from ${chainLabel}`);
  }
  if (parsed.recipient) {
    knownPieces.push(`to ${parsed.recipient}`);
  } else if (parsed.destinationChain) {
    knownPieces.push(
      `into their ${parsed.destinationChain === 'stellar' ? 'Stellar' : 'Sui'} vault`
    );
  }

  const missingDescriptions: string[] = [];
  if (missing.includes('originToken') && missing.includes('amount')) {
    missingDescriptions.push(
      chainLabel
        ? `which token on ${chainLabel} (e.g. ${tokenHint}) and how much they want to send`
        : 'which external chain/token and how much they want to send'
    );
  } else if (missing.includes('originToken')) {
    missingDescriptions.push(
      chainLabel
        ? `which token on ${chainLabel} (e.g. ${tokenHint})`
        : 'which token and chain they are sending from'
    );
  } else if (missing.includes('amount')) {
    missingDescriptions.push('how much they want to send');
  }
  if (missing.includes('destinationVault')) {
    missingDescriptions.push(
      'which destination vault they prefer: their Sui vault (USDC/SUI) or their Stellar vault (USDC/XLM)'
    );
  }

  const promptDirective =
    `CLARIFICATION REQUIRED (do NOT invent/default any amount, token, or destination vault, and do NOT claim a quote or deposit address is ready yet). ` +
    `Known so far: ${knownPieces.length > 0 ? knownPieces.join(' ') : 'external-chain deposit request'}. ` +
    `Ask the user concisely in 1 short, natural sentence for ONLY what is missing: ${missingDescriptions.join(' and ')}.` +
    (parsed.recipient && !parsed.destinationChain
      ? ' You may optionally mention it can settle to their Sui or Stellar vault.'
      : '');

  return {
    originChain: parsed.originChain,
    originChainLabel: chainLabel,
    originAsset: parsed.originAsset,
    amount: parsed.amount,
    destinationChain: parsed.destinationChain,
    destinationAsset: parsed.destinationAsset,
    recipient: parsed.recipient,
    missing,
    promptDirective,
  };
}

/**
 * Resolves a complete external-chain funding/payment intent across single-turn OR multi-turn
 * clarification replies (e.g. Turn 1: "fund my wallet from Ethereum", Turn 2: "50 USDC to my Stellar vault")
 * once all required parameters have been supplied by the user.
 */
export function resolveCrossChainFundingFromContext(
  userInput: string,
  recentHistory?: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>,
  opts?: { groundedAliases?: ReadonlyArray<GroundedAlias> }
): GroundedCrossChainIntent | null {
  if (detectCrossChainFundingClarification(userInput, recentHistory, opts) !== null) {
    return null;
  }
  const parsed = parseCrossChainFundingState(userInput, recentHistory, opts);
  if (!parsed) return null;
  if (!parsed.originChain || !EXTERNAL_CHAIN_DISPLAY[parsed.originChain]) return null;
  if (!parsed.originAsset || parsed.amount === null || parsed.amount <= 0) return null;
  if (!parsed.recipient && !parsed.destinationChain) return null;

  const destinationChain: 'sui' | 'stellar' = parsed.destinationChain || 'sui';
  const destinationAsset = parsed.destinationAsset || 'USDC';

  return {
    action: parsed.isQuoteOnly ? 'quote_swap' : 'prepare_swap',
    kind: parsed.recipient ? 'bridge_send' : 'cross_chain_swap',
    originAsset: parsed.originAsset,
    originChain: parsed.originChain,
    destinationAsset,
    destinationChain,
    amount: parsed.amount,
    swapType: 'EXACT_INPUT',
    ...(parsed.recipient ? { recipient: parsed.recipient } : {}),
    confidence: 'inferred',
  };
}

