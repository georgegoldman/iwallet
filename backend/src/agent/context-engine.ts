import type OpenAI from 'openai';
import type { ActiveHistoryContextPayload, PendingConfirmationState } from './agent.service.js';
import type { ToolExecutionStep } from './receipts.js';
import {
  projectSharedMemoryContextSlice,
  type ImmutableSharedMemoryState,
} from './shared-memory.js';
import type { AgentUserFact } from '../memory/memory.types.js';
import { buildVoiceDictionPromptDirective, type UserVoicePersona } from '../live-voice/voice-persona.js';

export type TurnDomain =
  | 'wallet_balance'
  | 'market_price'
  | 'market_intel'
  | 'market_forecast'
  | 'chart_viz'
  | 'transfer'
  | 'history'
  | 'deepbook_trade'
  | 'launchpad_curve'
  | 'nft'
  | 'memory_persona';

export interface GroundedAlias {
  alias: string;
  category: string;
  target: string;
  rawValue: string;
}

const DOMAIN_PATTERNS: Record<TurnDomain, RegExp> = {
  wallet_balance:
    /\b(?:balance|balances|portfolio|holdings?|vault|how much|funds?|deposit|receive|top\s*up|stage|staging|incoming|wallet|address|suins|handle)\b/i,
  market_price:
    /(?:\bsui\b.*?\b(?:price|worth|value|rate|quote|usd|dollars?|ngn|naira|eur|euros?|gbp|pounds?|cad|jpy|trading\s+at|market\s*cap)\b|\b(?:price|worth|rate|quote|realtime\s+price|real-time\s+price|live\s+price|current\s+price|crypto\s+price)\b.*?\bsui\b|\bhow\s+much\s+is\s+(?:\d+(?:\.\d+)?\s+)?sui\b|\bsui\s+to\s+[a-z]{3}\b|\bworth\s+in\s+(?:usd|dollars?|ngn|naira|eur|euros?|gbp|pounds?|fiat)\b|\$\s*\d+(?:\.\d+)?\s*(?:of|in|worth\s+of)?\s*sui\b)/i,
  market_intel:
    /\b(?:monitor|analy[sz]e|analysis|technical|indicators?|rsi|macd|bollinger|vwap|ema|sma|atr|support|resistance|pivots?|gainers?|losers?|trending|movers?|dex|pools?|tvl|defi|slippage|liquidity|whales?|order\s*flow|trade\s*tape|recent\s+(?:trades|swaps)|look\s+at\s+trades|sui\s+(?:market|ecosystem)|cetus|deepbook|deep|turbos|bluefin|suilend|navi|navx|scallop|walrus|wal)\b/i,
  market_forecast:
    /\b(?:predict|prediction|predictions|forecast|forecasts|outlook|projection|projections|future\s+(?:market\s+)?movements?|market\s+movements?|price\s+targets?|scenarios?|bull\s+case|bear\s+case|where\s+is\s+.+?\s+(?:going|headed)|will\s+.+?\s+(?:go\s+up|go\s+down|rise|fall|drop|pump|dump|rally|crash|breakout)|next\s+move|conduct\s+(?:your\s+)?(?:own\s+)?research|market\s+research|deep\s+research|speculative|macro\s+outlook|fear\s*(?:&|and)\s*greed|strateg(?:y|ies)|best\s+(?:play|token|coin|move|trade)|what\s+should\s+i\s+(?:buy|sell|trade|hold|do)|recommend(?:ation)?|financial\s+advice|tailored\s+to\s+(?:me|you)|trade\s+setup|market\s+trends?|look\s+at\s+the\s+market|come\s+up\s+with)\b/i,
  chart_viz:
    /\b(?:candlesticks?(?:\s*chart)?|candles?(?:\s*chart)?|ohlcv?(?:\s*chart)?|k-?lines?|(?:5m|15m|1h|4h|1d)\s+candles?|line\s*chart|area\s*chart|step\s*chart|stacked\s*(?:line|area)?\s*chart|smoothed?\s*(?:line\s*)?chart|echarts?|plot|graph|chart\b|visuali[sz]e)\b/i,
  transfer:
    /(?:@[a-z0-9_-]{2,}|\b[a-z0-9-]{2,}\.(?:iwallet\.)?sui\b|\b0x[a-f0-9]{10,}\b|\b(?:send|transfer|pay|tip|wire|withdraw|give|allowlist|whitelist)\b)/i,
  history:
    /\b(?:history|transactions?|txs?|activity|activities|past|previous|recent|receipts?|ledger|row\s*#?\d+|pull\s+up)\b/i,
  deepbook_trade:
    /\b(?:deepbook|deep\s*book|clob|order\s*book|level\s*2|l2\s*book|limit\s*order|market\s*order|cancel\s*(?:my\s+)?orders?|balance\s*manager|swap(?:ping)?|convert|exchange|quote|(?:sui|deep|usdc|dbusdc|usdt|dbusdt|wal|btc|dbtc)\s*(?:to|for|into|\/|-|_)\s*(?:sui|deep|usdc|dbusdc|usdt|dbusdt|wal|btc|dbtc)|(?:buy|sell)\s+(?:\d+(?:\.\d+)?\s*)?(?:deep|usdc|dbusdc|usdt|dbusdt|wal|btc|dbtc))\b/i,
  launchpad_curve:
    /\b(?:launch|deploy|mint\s+(?:a\s+)?(?:coin|token)|create\s+(?:a\s+)?(?:coin|token)|meme\s*coin|bonding\s*curve|tunnel|buy|sell|swap|trade|market|spot\s*price|reserves?|graduate|graduation|cetus|close\s+tunnel)\b|\$[a-z]{2,10}\b/i,
  nft: /\b(?:nfts?|collectibles?|badges?|mint\s+(?:an?\s+)?nft|kiosk|floor\s*price|sweeps?|collections?|tradeport|suifrens|prime\s*machin|rootlets|fuddies|delorean)\b/i,
  memory_persona:
    /\b(?:remember|forget|recall|memor(?:y|ies)|facts?|know\s+about\s+me|who\s+is\s+my|brother|sister|friend|wife|husband|partner|mom|mother|dad|father|boss|colleague|alias|prefer(?:ence)?|default|rule|voice|masculine|feminine|male|female|baritone|diction|accent|british|american|australian|nigerian|persona|call\s+you|pronounce|pronunciation|charon|orus|fenrir|puck|aoede|kore|leda|zephyr)\b/i,
};

const DOMAIN_CANONICAL_TOOLS: Record<TurnDomain, readonly string[]> = {
  wallet_balance: [
    'get_agent_wallet_assets',
    'request_deposit_to_iwallet',
    'stage_received_assets',
  ],
  market_price: ['get_sui_price'],
  market_intel: [
    'monitor_sui_market',
    'analyze_sui_market',
    'inspect_sui_trades',
    'get_sui_price',
  ],
  market_forecast: [
    'predict_market_outlook',
    'analyze_sui_market',
    'monitor_sui_market',
    'get_sui_price',
  ],
  chart_viz: ['render_onchain_line_chart'],
  transfer: ['send_asset', 'find_platform_names', 'add_allowlisted_address'],
  history: ['get_iwallet_onchain_history'],
  deepbook_trade: [
    'get_deepbook_quote',
    'swap_on_deepbook',
    'get_deepbook_orderbook',
    'place_deepbook_limit_order',
    'cancel_deepbook_orders',
    'get_deepbook_orders',
    'withdraw_deepbook_manager',
    'get_deepbook_pools',
  ],
  launchpad_curve: [
    'launch_and_tunnel',
    'buy_from_curve',
    'sell_to_curve',
    'close_tunnel',
    'get_token_market_feed',
    'graduate_tunnel_to_vault',
    'execute_graduation',
  ],
  nft: [
    'mint_nft',
    'monitor_sui_nfts',
    'analyze_sui_nft',
    'inspect_sui_nft_trades',
  ],
  memory_persona: [
    'remember_user_fact',
    'recall_agent_memory',
    'list_user_facts',
    'forget_user_memory',
    'update_voice_persona',
    'set_agent_call_name',
  ],
};

/**
 * Fallback canonical toolset when a turn is open-ended or conversational with no explicit keywords.
 * Eliminates all duplicate tool aliases (`transfer_coin`, `get_wallet_balance`, `swap_coin`, etc.)
 * and low-level internal plumbing tools.
 */
const DEFAULT_CORE_CANONICAL_TOOLS: readonly string[] = [
  'get_agent_wallet_assets',
  'get_sui_price',
  'predict_market_outlook',
  'monitor_sui_market',
  'send_asset',
  'get_iwallet_onchain_history',
  'request_deposit_to_iwallet',
  'stage_received_assets',
  'launch_and_tunnel',
  'buy_from_curve',
  'sell_to_curve',
  'get_deepbook_quote',
  'swap_on_deepbook',
  'remember_user_fact',
  'recall_agent_memory',
  'update_voice_persona',
];

/**
 * Crisp 1-line Context-Engineered tool signatures that replace multi-paragraph MCP descriptions
 * inside the LLM tool window (cutting schema tokens by ~75% without changing MCP server metadata).
 */
const COMPACT_TOOL_SIGNATURES: Record<string, string> = {
  get_agent_wallet_assets:
    'Read live SUI, USDC, and custom token balances + .iwallet.sui handle for the user vault.',
  get_sui_price:
    'Fetch live real-time SUI market price (USD or fiat), 24h stats, SUI <-> fiat conversions, and optional wallet SUI valuation.',
  monitor_sui_market:
    'Monitor live Sui ecosystem pulse: SUI oracle, Sui TVL & DeFi protocols, trending DEX pools, gainers/losers/volume, and bonding curves.',
  analyze_sui_market:
    'Run quantitative TA (RSI-14, MACD, EMA/SMA, Bollinger Bands, ATR, VWAP, Support/Resistance, order flow, slippage) on any Sui token or pool.',
  inspect_sui_trades:
    'Inspect live Sui DEX or bonding-curve executed swaps, buy/sell CVD net flow, whale prints, and top active trader wallets.',
  predict_market_outlook:
    'Delegate to the specialist Market Research & Forecast Service Agent for multi-horizon (24h/7d/30d) Sui ecosystem or $TOKEN bonding-curve Bull/Base/Bear scenarios, probabilities, invalidation levels, background BTC macro correlation, and a Forecast Cone chart.',
  monitor_sui_nfts:
    'Monitor active Sui NFT collections, Kiosk/TradePort floor asks in SUI & USD, recent sales volume, and floor sweeps.',
  analyze_sui_nft:
    'Analyze a Sui NFT collection floor/spread/pressure, single NFT 0x object Display & traits, or wallet-owned NFTs.',
  inspect_sui_nft_trades:
    'Inspect live on-chain Sui NFT sales, listings, delistings, and multi-item Kiosk sweeps.',
  render_onchain_line_chart:
    'Render an interactive on-chain chart (defaults to obsidian stipple_terrain HUD; pass variant="candlestick"/"area"/"step" only when explicitly requested) of Sui token prices, TVL, DEX CVD, bonding curves, NFT sales, or vault cashflow.',
  request_deposit_to_iwallet:
    'Stage incoming coins and return the user .iwallet.sui deposit handle / vault info.',
  stage_received_assets:
    'Absorb pending incoming coins/funds into the user IIdentityV2 staged_balances bag.',
  send_asset:
    'Send SUI, USDC, or custom tokens from IIdentityV2 to @username, <name>.iwallet.sui, contact alias, or 0x address.',
  find_platform_names:
    'List or fuzzy-search verified on-chain @username (<name>.iwallet.sui) directory entries.',
  add_allowlisted_address:
    'Add a 0x recipient address to the IIdentityV2 policy allowlist.',
  get_iwallet_onchain_history:
    'Fetch numbered on-chain transaction history rows for self or any @username / .iwallet.sui user.',
  launch_and_tunnel:
    'Compile, publish, and open a BondingCurveTunnel for a new Sui token seeded from IIdentityV2.',
  buy_from_curve:
    'Buy tokens from a BondingCurveTunnel using SUI from IIdentityV2.',
  sell_to_curve:
    'Sell held tokens back to a BondingCurveTunnel for SUI into IIdentityV2.',
  close_tunnel:
    'Close an active BondingCurveTunnel and settle SUI + token reserves.',
  get_token_market_feed:
    'Read live BondingCurveTunnel reserves, spot price, and graduation % for launched tokens.',
  graduate_tunnel_to_vault:
    'Graduate a >=500 SUI BondingCurveTunnel into a Cetus CLMM Pool + GraduationVault.',
  execute_graduation:
    'Finalize Cetus CLMM liquidity injection from a GraduationVault.',
  get_deepbook_pools:
    'List supported DeepBook V3 Testnet pools (DEEP_SUI, SUI_DBUSDC, WAL_SUI, etc.), mid prices, and zero-fee whitelist status.',
  get_deepbook_quote:
    'Simulate a live DeepBook V3 Testnet swap quote (expected output, minOut, effective price, DEEP fee, BalanceManager/direct routing).',
  get_deepbook_orderbook:
    'Inspect DeepBook V3 Level-2 orderbook bids/asks, spread, tickSize, and lotSize for any Testnet pool.',
  get_deepbook_orders:
    'Check your DeepBook V3 BalanceManager balances and open limit orders on Sui Testnet.',
  swap_on_deepbook:
    'Execute an atomic ZK-verified token swap on DeepBook V3 Testnet (SUI, DEEP, DBUSDC/USDC, WAL, DBUSDT, DBTC) and settle proceeds back into IIdentityV2.',
  place_deepbook_limit_order:
    'Place a BUY/SELL limit order on DeepBook V3 Testnet via your vault BalanceManager funded from IIdentityV2 with Groth16 ZK proof.',
  cancel_deepbook_orders:
    'Cancel one or all open DeepBook V3 orders in a pool and sweep settled funds back to IIdentityV2.',
  withdraw_deepbook_manager:
    'Settle DeepBook V3 orders and sweep available BalanceManager funds back into IIdentityV2.',
  mint_nft:
    'Mint an on-chain Sui NFT / collectible to the user vault or @username / 0x recipient.',
  remember_user_fact:
    'Save a durable user fact (contact alias, preference, trading rule, goal, bookmark) to SQL + pgvector memory.',
  recall_agent_memory:
    'Search user SQL facts + pgvector semantic memory by topic or query.',
  list_user_facts:
    'List stored structured SQL facts for this user.',
  forget_user_memory:
    'Delete a specific stored SQL fact or semantic memory when requested by the user.',
  update_voice_persona:
    'Switch Gemini Live voice (masculine/feminine timbre), diction style, English accent, or custom persona.',
  set_agent_call_name:
    'Update spoken pronunciation for the user unified agent call name.',
};

function shortHex(val?: string | null): string {
  const s = String(val || '').trim();
  if (/^0x[a-fA-F0-9]{14,}$/.test(s)) {
    return `${s.slice(0, 6)}…${s.slice(-4)}`;
  }
  return s;
}

/**
 * 1. Multi-label deterministic turn classifier (<0.2ms, zero LLM cost).
 * Inspects `userInput` (and immediate prior context on short follow-up replies)
 * to determine which capability domains should be mounted in the Context Packet.
 */
export function classifyTurnDomains(
  userInput: string,
  recentHistory?: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>,
  opts?: {
    hasPendingConfirmation?: boolean;
    hasActiveHistoryPanel?: boolean;
  }
): Set<TurnDomain> {
  const domains = new Set<TurnDomain>();
  const text = String(userInput || '').trim();

  if (opts?.hasPendingConfirmation) {
    domains.add('transfer');
  }
  if (opts?.hasActiveHistoryPanel) {
    domains.add('history');
  }

  const scanText = (sample: string) => {
    for (const [domain, regex] of Object.entries(DOMAIN_PATTERNS) as Array<[TurnDomain, RegExp]>) {
      if (regex.test(sample)) {
        domains.add(domain);
      }
    }
  };

  scanText(text);

  // For terse follow-ups ("what about USDC?", "do 2 SUI instead", "and @david?"),
  // inherit domains from the immediately preceding turn so multi-turn flows stay seamless.
  if (text.length <= 48 && Array.isArray(recentHistory) && recentHistory.length > 0) {
    const tail = recentHistory
      .slice(-2)
      .map((m) => m.content || '')
      .join(' ');
    scanText(tail);
  }

  return domains;
}

function compactParameterSchema(schema: any): any {
  if (!schema || typeof schema !== 'object') return schema;
  if (!schema.properties || typeof schema.properties !== 'object') return schema;

  const slimProps: Record<string, any> = {};
  for (const [key, prop] of Object.entries<any>(schema.properties)) {
    if (!prop || typeof prop !== 'object') {
      slimProps[key] = prop;
      continue;
    }
    const { description, ...rest } = prop;
    if (typeof description === 'string' && description.length > 90) {
      slimProps[key] = {
        ...rest,
        description: `${description.slice(0, 87).trimEnd()}…`,
      };
    } else {
      slimProps[key] = prop;
    }
  }

  return {
    ...schema,
    properties: slimProps,
  };
}

/**
 * 2. Intent-Scoped Canonical Tool Router.
 * Selects only the non-overlapping canonical tools needed for `domains` and projects
 * compact tool & parameter descriptions for OpenAI, eliminating ~75-80% of schema bloat.
 */
export function selectScopedToolsForTurn(
  allOpenAITools: OpenAI.Chat.ChatCompletionTool[],
  domains: ReadonlySet<TurnDomain>
): OpenAI.Chat.ChatCompletionTool[] {
  if (!Array.isArray(allOpenAITools) || allOpenAITools.length === 0) {
    return [];
  }

  const desiredNames = new Set<string>();
  if (domains.size === 0) {
    for (const name of DEFAULT_CORE_CANONICAL_TOOLS) desiredNames.add(name);
  } else {
    for (const d of domains) {
      for (const name of DOMAIN_CANONICAL_TOOLS[d]) {
        desiredNames.add(name);
      }
    }
    // Always mount `remember_user_fact` so casual personal facts inside any turn save in 1 shot
    desiredNames.add('remember_user_fact');
  }

  const filtered = allOpenAITools.filter(
    (t) => t.type === 'function' && desiredNames.has(t.function.name)
  );

  // Graceful fallback for custom mocked tool suites in tests
  const selected = filtered.length > 0 ? filtered : allOpenAITools;

  return selected.map((tool) => {
    if (tool.type !== 'function') return tool;
    const compactDesc = COMPACT_TOOL_SIGNATURES[tool.function.name] || tool.function.description;
    return {
      type: 'function' as const,
      function: {
        name: tool.function.name,
        description: compactDesc,
        parameters: compactParameterSchema(tool.function.parameters),
      },
    };
  });
}

/**
 * Extracts a canonical `@handle`, `<name>.iwallet.sui`, or `0x...` address from a free-form
 * SQL fact value (e.g. `"@david (david.iwallet.sui)"` -> `"@david"`).
 */
export function extractTargetFromFactValue(rawValue: string): string | null {
  const val = String(rawValue || '').trim();
  if (!val) return null;

  const domainMatch = val.match(/\b([a-z0-9-]{2,}\.iwallet\.sui)\b/i);
  if (domainMatch) return domainMatch[1]!.toLowerCase();

  const handleMatch = val.match(/@([a-z0-9_-]{2,})/i);
  if (handleMatch) return `@${handleMatch[1]!.toLowerCase()}`;

  const hexMatch = val.match(/\b(0x[a-fA-F0-9]{40,64})\b/);
  if (hexMatch) return hexMatch[1]!.toLowerCase();

  if (/^[a-z0-9-]{3,32}$/i.test(val)) {
    return `@${val.toLowerCase()}`;
  }
  return null;
}

/**
 * 3. Pre-Turn Entity & Memory Alias Grounder.
 * Deterministically links aliases mentioned in `userInput` (e.g. "my brother", "boss")
 * to exact targets stored in `agent_user_facts` BEFORE the LLM runs.
 */
export function groundEntitiesFromMemory(
  userInput: string,
  facts?: ReadonlyArray<AgentUserFact>
): GroundedAlias[] {
  const cleanInput = String(userInput || '').trim().toLowerCase();
  if (!cleanInput || !Array.isArray(facts) || facts.length === 0) return [];

  const grounded: GroundedAlias[] = [];
  const seenAliases = new Set<string>();

  for (const fact of facts) {
    const rawKey = String(fact.factKey || '').toLowerCase();
    const slug = (rawKey.includes(':') ? rawKey.split(':').slice(1).join(':') : rawKey)
      .replace(/^my_/, '')
      .replace(/_/g, ' ')
      .trim();
    if (!slug || slug.length < 2 || seenAliases.has(slug)) continue;

    const escaped = slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const aliasRegex = new RegExp(`\\b${escaped}\\b`, 'i');
    if (!aliasRegex.test(cleanInput)) continue;

    const target = extractTargetFromFactValue(fact.factValue) || fact.factValue.trim();
    if (!target) continue;

    seenAliases.add(slug);
    grounded.push({
      alias: slug,
      category: fact.category,
      target,
      rawValue: fact.factValue,
    });
  }

  return grounded;
}

export interface AgentContextPacketInput {
  agentCallName: string;
  agentPronunciation: string;
  suinsName: string | null;
  identityId: string | null;
  custodyMode: string;
  parentDomain: string;
  voicePersona: UserVoicePersona;
  domains: ReadonlySet<TurnDomain>;
  groundedAliases: ReadonlyArray<GroundedAlias>;
  memoryPromptBlock: string;
  sessionDigest?: string | null;
  latestToken?: {
    token_symbol: string;
    tunnel_object_id?: string | null;
    coin_type?: string | null;
    status?: string | null;
  } | null;
  pendingConfirmation?: PendingConfirmationState | null;
  activeHistoryContext?: ActiveHistoryContextPayload | null;
  sharedMemory?: ImmutableSharedMemoryState | null;
}

/**
 * 4A. Minimal Structured Context Packet for OpenAI `AgentService` (~240-340 tokens vs ~1,450 tokens).
 * Mounts only situational state slices relevant to the active turn.
 */
export function assembleAgentContextPacket(input: AgentContextPacketInput): string {
  const name = input.agentCallName || 'iWallet Voice';
  const pronNote =
    input.agentPronunciation &&
    input.agentPronunciation.toLowerCase() !== name.toLowerCase()
      ? ` (pronounced "${input.agentPronunciation}")`
      : '';
  const handle =
    input.suinsName ||
    (input.agentCallName ? `${input.agentCallName.toLowerCase()}.${input.parentDomain}` : null);
  const dictionDirective = buildVoiceDictionPromptDirective(input.voicePersona);

  const contextLines: string[] = [
    `agent: ${JSON.stringify({
      name,
      handle: handle || 'unclaimed',
      custody: input.custodyMode || 'unprovisioned',
      onboarded: Boolean(input.identityId),
    })}`,
  ];

  if (input.sessionDigest) {
    contextLines.push(`session_digest: ${JSON.stringify(input.sessionDigest)}`);
  }

  const sharedMemorySlice = projectSharedMemoryContextSlice(input.sharedMemory);
  if (sharedMemorySlice) {
    contextLines.push(`shared_memory: ${JSON.stringify(sharedMemorySlice)}`);
  }

  if (input.groundedAliases.length > 0) {
    contextLines.push(
      `grounded_aliases: ${JSON.stringify(
        input.groundedAliases.map((g) => ({ [g.alias]: g.target, note: g.rawValue }))
      )}`
    );
  }

  if (input.domains.has('launchpad_curve') && input.latestToken) {
    contextLines.push(
      `active_token: ${JSON.stringify({
        symbol: input.latestToken.token_symbol,
        tunnelId: input.latestToken.tunnel_object_id || null,
        status: input.latestToken.status || 'ACTIVE',
      })}`
    );
  }

  if (input.pendingConfirmation?.domain) {
    const p = input.pendingConfirmation;
    contextLines.push(
      `pending_confirmation: ${JSON.stringify({
        recipientDomain: p.domain,
        handle: p.handle,
        spelledLetters: p.spelledLetters,
        amount: p.amount || null,
        asset: p.asset || 'SUI',
        onConfirmCall: {
          tool: 'send_asset',
          recipientAddress: p.domain,
          asset: p.asset || 'SUI',
          ...(p.amount ? { amount: p.amount } : {}),
          confirmed: true,
        },
      })}`
    );
  }

  if (
    input.activeHistoryContext &&
    Array.isArray(input.activeHistoryContext.rows) &&
    input.activeHistoryContext.rows.length > 0
  ) {
    const h = input.activeHistoryContext;
    const rowsCompact = h.rows
      .slice(0, 30)
      .map(
        (r) =>
          `#${r.rowNumber}: ${r.title}${r.amountFormatted ? ` (${r.amountFormatted})` : ''}${
            r.timestamp ? ` [${r.timestamp}]` : ''
          }`
      )
      .join(' | ');
    contextLines.push(
      `open_history_panel (${h.handle || h.suinsName || 'self'}${
        h.selectedRowNumber ? `, viewing #${h.selectedRowNumber}` : ''
      }): ${rowsCompact}\n  -> To inspect a specific row, prefix reply with [SELECT_HISTORY_ROW: <n>] and summarize only that row.`
    );
  }

  return [
    `You are ${name}${pronNote}, autonomous Sui iWallet agent${handle ? ` (${handle})` : ''}.`,
    dictionDirective,
    'INVARIANTS:',
    `- Act directly via mounted tools (Object IDs auto-resolve). Pass grounded_aliases targets straight to send_asset.`,
    `- @usernames resolve strictly to <name>.${input.parentDomain}: exact matches settle autonomously; ONLY spell out spelledLetters (D-A-V-I-D) on status="NEEDS_CONFIRMATION". On status="REQUIRES_CLIENT_ZK_PROOF", the device settles the ZK proof autonomously right away — NEVER ask the user to click confirm or approve.`,
    '- Save any personal fact, alias ("@david is my brother"), preference, or rule via remember_user_fact (include semanticContext).',
    ...(input.domains.has('market_forecast')
      ? [
          '- Market/strategy queries: ALWAYS call predict_market_outlook (asset="AUTO" if unnamed); present observedMarketSignals & uncertain probabilistic scenarios concisely in English.',
        ]
      : [
          '- Reply strictly in English (1-2 short sentences). Omit 0x hashes, Move types, digests, and URLs (truncate 0x1234…abcd only if user asks for their address).',
        ]),
    ...(input.domains.has('market_forecast')
      ? [
          '- Reply strictly in English. Omit 0x hashes, Move types, digests, and URLs.',
        ]
      : []),
    '<context>',
    ...contextLines,
    '</context>',
    ...(input.memoryPromptBlock ? [input.memoryPromptBlock.trim()] : []),
  ].join('\n');
}

export interface LiveVoiceContextPacketInput {
  callName: string;
  pronunciation: string;
  suinsName: string | null;
  voicePersona: UserVoicePersona;
  memoryPromptBlock: string;
  recentHistory: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>;
  sharedMemory?: ImmutableSharedMemoryState | null;
}

/**
 * 4B. Compact Structured Context Packet for Gemini Live real-time duplex sessions.
 */
export function assembleLiveVoiceContextPacket(input: LiveVoiceContextPacketInput): string {
  const pronNote =
    input.pronunciation && input.pronunciation.toLowerCase() !== input.callName.toLowerCase()
      ? ` (pronounced "${input.pronunciation}")`
      : '';
  const dictionDirective = buildVoiceDictionPromptDirective(input.voicePersona);

  const continuityLines =
    input.recentHistory.length > 0
      ? [
          '<recent_turns>',
          ...input.recentHistory
            .slice(-6)
            .map(
              (m) =>
                `${m.role === 'user' ? 'User' : input.callName}: ${m.content
                  .replace(/\s+/g, ' ')
                  .slice(0, 140)}`
            ),
          '</recent_turns>',
        ]
      : [];

  const sharedMemorySlice = projectSharedMemoryContextSlice(input.sharedMemory);
  const sharedContextLines = sharedMemorySlice
    ? ['<context>', `shared_memory: ${JSON.stringify(sharedMemorySlice)}`, '</context>']
    : [];

  return [
    `You are ${input.callName}${pronNote}, Voice Orchestrator for Sui iWallet${
      input.suinsName ? ` (${input.suinsName})` : ''
    }.`,
    dictionDirective,
    'Role: Warm conversational English Orchestrator ("assist buddy"). Workers run non-blocking: trigger tool calls immediately, speak ONLY one brief 4-8 word present-tense acknowledgement while the worker runs (e.g., "Sure, initiating that swap now."), then STOP and wait. NEVER claim a swap, transfer, order, or on-chain action is complete, confirmed, or successful before the tool response returns a confirmed outcome. Once the tool returns, deliver the outcome concisely without 0x hashes or URLs.',
    'Workers:',
    '- delegate_market_research(request, asset?, horizon?): market scans, TA, strategy setups, probabilistic predictions (asset="AUTO" if unnamed).',
    '- execute_iwallet_action(request): balances, DeepBook swaps/orders, spot price, ECharts, NFTs, transfers, confirmations ("yes"/"no"), history, bonding curves, voice persona, memory.',
    '- navigate_history_panel(action, rowNumber?, category?): control open History panel.',
    ...sharedContextLines,
    ...(input.memoryPromptBlock ? [input.memoryPromptBlock.trim()] : []),
    ...continuityLines,
  ].join('\n');
}

/**
 * 5A. Tool Observation Shaper.
 * Projects verbose MCP JSON payloads into clean, minimal LLM Views before appending `role: "tool"`
 * (keeping raw `steps[].result` untouched for UI receipts, confirmations, and history drawers).
 */
export function shapeToolObservationForLlm(
  toolName: string,
  rawText: string,
  isError = false,
  userInput = ''
): string {
  if (isError) {
    if (
      /^MCP error -\d+:/i.test(rawText) ||
      /MCP session subprocess exited prematurely/i.test(rawText)
    ) {
      return `${rawText}\nReport clearly that an internal tool session error occurred without saying "One moment, please".`;
    }
    return rawText;
  }

  let parsed: any;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return rawText;
  }
  if (!parsed || typeof parsed !== 'object') return rawText;

  const wantsExplicitAddress = /\b(?:0x|address|object\s*id|vault\s*id|deposit\s*address)\b/i.test(
    userInput
  );

  if (toolName === 'get_agent_wallet_assets' || toolName === 'get_wallet_balance') {
    const heldTokens = Array.isArray(parsed.tokens)
      ? parsed.tokens
          .filter((t: any) => Number(t?.balanceRaw || t?.balance || 0) > 0 || t?.balanceFormatted)
          .map((t: any) => ({
            symbol: t.symbol,
            balance: t.balanceFormatted || String(t.balance ?? '0'),
          }))
      : [];

    return JSON.stringify({
      suinsHandle: parsed.suinsName || null,
      ...(wantsExplicitAddress && (parsed.identityId || parsed.iwalletAddress)
        ? { vaultAddressShort: shortHex(parsed.identityId || parsed.iwalletAddress) }
        : {}),
      sui: parsed.sui?.formattedBalance || parsed.sui?.balanceFormatted || '0.00 SUI',
      usdc: parsed.usdc?.formattedBalance || parsed.usdc?.balanceFormatted || '0.00 USDC',
      heldTokens,
    });
  }

  if (toolName === 'send_asset' || toolName === 'transfer_coin') {
    if (parsed.status === 'NEEDS_CONFIRMATION') {
      return JSON.stringify({
        status: 'NEEDS_CONFIRMATION',
        heard: parsed.heard,
        suggestedHandle: parsed.handle,
        suggestedDomain: parsed.domain,
        spelledLetters: parsed.spelledLetters,
        amount: parsed.amount,
        asset: parsed.asset,
        instruction: parsed.instruction,
      });
    }
    if (parsed.status === 'REQUIRES_CLIENT_ZK_PROOF') {
      return JSON.stringify({
        status: 'PENDING_DEVICE_ZK_EXECUTION',
        completedOnChain: false,
        recipient: parsed.recipientSuinsName || shortHex(parsed.recipient || parsed.recipientAddress),
        amount: parsed.amountFormatted || parsed.amount,
        asset: parsed.asset || 'SUI',
        uiAction:
          'On-chain transfer has NOT executed yet. Device is generating the Groth16 ZK proof and submitting autonomously right now — do not ask for approval and NEVER say the transfer is complete, finished, or sent yet. Reply in one short present-tense sentence saying you are submitting it via their ZK key now.',
      });
    }
    return JSON.stringify({
      status: 'CONFIRMED',
      sent: true,
      amount: parsed.amountFormatted || parsed.amount,
      asset: parsed.asset || parsed.symbol || 'SUI',
      recipient:
        parsed.recipientSuinsName ||
        parsed.recipientHandle ||
        shortHex(parsed.recipientAddress || parsed.recipient),
      uiReceiptDisplayed: Boolean(parsed.digest),
    });
  }

  if (toolName === 'get_iwallet_onchain_history') {
    if (Array.isArray(parsed.transactions)) {
      return JSON.stringify({
        isSelf: parsed.isSelf,
        handle: parsed.handle,
        suinsName: parsed.suinsName,
        returnedCount: parsed.transactions.length,
        hasMoreOnChain: parsed.hasMoreOnChain,
        previewRows: parsed.transactions.slice(0, 15).map((t: any) => ({
          rowNumber: t.rowNumber,
          title: t.title,
          amountFormatted: t.amountFormatted,
          timestamp: t.timestamp,
          spokenDetail: t.spokenDetail,
        })),
        uiPanelOpen:
          'Interactive History Panel is now open on screen. Reply in 1 short sentence unless user asked about one specific row.',
      });
    }
  }

  if (
    toolName === 'launch_and_tunnel' ||
    toolName === 'buy_from_curve' ||
    toolName === 'sell_to_curve' ||
    toolName === 'swap_coin' ||
    toolName === 'swap_on_deepbook' ||
    toolName === 'place_deepbook_limit_order' ||
    toolName === 'cancel_deepbook_orders' ||
    toolName === 'withdraw_deepbook_manager' ||
    toolName === 'close_tunnel' ||
    toolName === 'mint_nft'
  ) {
    if (parsed.status === 'REQUIRES_CLIENT_ZK_PROOF') {
      return JSON.stringify({
        status: 'PENDING_DEVICE_ZK_EXECUTION',
        completedOnChain: false,
        action: toolName,
        symbol: parsed.tokenSymbol || parsed.symbol || null,
        uiAction:
          'On-chain transaction has NOT executed yet. Device is generating the Groth16 ZK proof and executing autonomously right now — do not ask for approval and NEVER say the swap, order, or action is complete, finished, or confirmed yet. Reply in one short present-tense sentence saying you are generating the ZK proof and submitting it now.',
      });
    }
    if (
      toolName === 'swap_on_deepbook' ||
      (toolName === 'swap_coin' && parsed.poolKey && parsed.fromAsset)
    ) {
      return JSON.stringify({
        status: 'CONFIRMED',
        action: toolName,
        poolKey: parsed.poolKey,
        fromAsset: parsed.fromAsset,
        toAsset: parsed.toAsset,
        inputAmount: parsed.inputAmount,
        estimatedOutput: parsed.estimatedOutput,
        executionMode: parsed.executionMode,
        uiReceiptDisplayed: Boolean(parsed.digest),
      });
    }
    if (toolName === 'place_deepbook_limit_order' || toolName === 'cancel_deepbook_orders') {
      return JSON.stringify({
        status: 'CONFIRMED',
        action: toolName,
        poolKey: parsed.poolKey,
        side: parsed.side ?? null,
        price: parsed.price ?? null,
        quantity: parsed.quantity ?? null,
        orderId: parsed.orderId ?? null,
        canceledOrderIds: parsed.canceledOrderIds ?? null,
        uiReceiptDisplayed: Boolean(parsed.digest),
      });
    }
    return JSON.stringify({
      status: parsed.status || 'CONFIRMED',
      action: toolName,
      symbol: parsed.tokenSymbol || parsed.symbol || parsed.name || null,
      amount: parsed.amountFormatted || parsed.tokensBoughtFormatted || parsed.suiOutFormatted || null,
      uiReceiptDisplayed: Boolean(parsed.digest || parsed.tunnelDigest || parsed.publishDigest),
    });
  }

  if (toolName === 'get_deepbook_quote') {
    return JSON.stringify({
      poolKey: parsed.poolKey,
      fromAsset: parsed.fromAsset,
      toAsset: parsed.toAsset,
      inputAmount: parsed.inputAmount,
      estimatedOutput: parsed.estimatedOutput,
      minOutput: parsed.minOutput,
      effectivePrice: parsed.effectivePrice,
      midPrice: parsed.midPrice,
      executionMode: parsed.executionMode,
      feeAsset: parsed.feeAsset,
      notes: parsed.notes,
    });
  }

  if (toolName === 'get_deepbook_orderbook') {
    return JSON.stringify({
      poolKey: parsed.poolKey,
      midPrice: parsed.midPrice,
      bestBid: parsed.bestBid,
      bestAsk: parsed.bestAsk,
      spreadBps: parsed.spreadBps,
      whitelisted: parsed.whitelisted,
      topBids: Array.isArray(parsed.bids) ? parsed.bids.slice(0, 5) : [],
      topAsks: Array.isArray(parsed.asks) ? parsed.asks.slice(0, 5) : [],
    });
  }

  if (toolName === 'remember_user_fact' && parsed.saved) {
    return JSON.stringify({
      saved: true,
      category: parsed.fact?.category,
      factKey: parsed.fact?.factKey,
      factValue: parsed.fact?.factValue,
      vectorEmbedded: Boolean(parsed.semanticMemory),
    });
  }

  if (toolName === 'get_sui_price') {
    return JSON.stringify({
      symbol: 'SUI',
      currency: parsed.currency || 'USD',
      price: parsed.price,
      formattedPrice: parsed.formattedPrice,
      ...(parsed.currency && parsed.currency !== 'USD'
        ? { priceUsd: parsed.priceUsd, formattedPriceUsd: parsed.formattedPriceUsd }
        : {}),
      change24hPct: parsed.change24hPct ?? null,
      high24hUsd: parsed.high24hUsd ?? null,
      low24hUsd: parsed.low24hUsd ?? null,
      marketCapUsd: parsed.marketCapUsd ?? null,
      source: parsed.source,
      asOf: parsed.asOf,
      ...(parsed.suiToFiatConversion ? { suiToFiatConversion: parsed.suiToFiatConversion } : {}),
      ...(parsed.fiatToSuiConversion ? { fiatToSuiConversion: parsed.fiatToSuiConversion } : {}),
      ...(parsed.walletValuation ? { walletValuation: parsed.walletValuation } : {}),
    });
  }

  if (toolName === 'monitor_sui_market') {
    return JSON.stringify({
      category: parsed.category,
      suiSpot: parsed.suiSpot,
      marketPulse: parsed.marketPulse,
      pools: (parsed.pools || []).slice(0, 8).map((p: any) => ({
        pair: p.pairName,
        dex: p.dex,
        priceUsd: p.priceUsd,
        change1hPct: p.change1hPct,
        change24hPct: p.change24hPct,
        volume24hUsd: p.volume24hUsd,
        liquidityUsd: p.liquidityUsd,
        buyPressure24hPct: p.buyPressure24hPct,
      })),
      topDefiProtocols: (parsed.topDefiProtocols || []).slice(0, 5).map((d: any) => ({
        name: d.name,
        category: d.category,
        tvlUsd: d.tvlUsd,
        change1dPct: d.change1dPct,
      })),
      bondingCurvesCount: (parsed.bondingCurves || []).length,
    });
  }

  if (toolName === 'analyze_sui_market') {
    return JSON.stringify({
      venueType: parsed.venueType,
      asset: parsed.asset,
      pairName: parsed.pairName || null,
      dex: parsed.dex || null,
      timeframe: parsed.timeframe,
      spotPriceUsd: parsed.spotPriceUsd,
      spotPriceSui: parsed.spotPriceSui,
      priceChanges: parsed.priceChanges,
      liquidityAndOrderFlow: parsed.liquidityAndOrderFlow,
      technicalAnalysis: parsed.technicalAnalysis,
      slippageEstimates: parsed.slippageEstimates,
    });
  }

  if (toolName === 'inspect_sui_trades') {
    return JSON.stringify({
      asset: parsed.asset,
      venue: parsed.venue,
      tapeSummary: parsed.tapeSummary
        ? {
            ...parsed.tapeSummary,
            largestTrade: parsed.tapeSummary.largestTrade
              ? {
                  side: parsed.tapeSummary.largestTrade.side,
                  volumeUsd: parsed.tapeSummary.largestTrade.volumeUsd,
                  tokenAmount: parsed.tapeSummary.largestTrade.tokenAmount,
                  priceUsd: parsed.tapeSummary.largestTrade.priceUsd,
                  trader: shortHex(parsed.tapeSummary.largestTrade.traderAddress),
                }
              : null,
          }
        : null,
      topTraders: (parsed.topTraders || []).slice(0, 4).map((w: any) => ({
        trader: shortHex(w.traderAddress),
        tradeCount: w.tradeCount,
        buyVolumeUsd: w.buyVolumeUsd,
        sellVolumeUsd: w.sellVolumeUsd,
        netUsd: w.netUsd,
      })),
      recentTrades: (parsed.trades || []).slice(0, 8).map((t: any) => ({
        side: t.side,
        tokenAmount: t.tokenAmount,
        baseSymbol: t.baseSymbol,
        priceUsd: t.priceUsd,
        volumeUsd: t.volumeUsd,
        isWhale: t.isWhale,
        trader: shortHex(t.traderAddress),
        timestamp: t.timestamp,
      })),
    });
  }

  if (
    toolName === 'monitor_sui_nfts' ||
    toolName === 'analyze_sui_nft' ||
    toolName === 'inspect_sui_nft_trades'
  ) {
    if (toolName === 'monitor_sui_nfts') {
      return JSON.stringify({
        suiPriceUsd: parsed.suiPriceUsd,
        summary: parsed.summary,
        collections: (parsed.collections || []).slice(0, 8).map((c: any) => ({
          slug: c.slug,
          title: c.title,
          lowestAskSui: c.lowestAskSui,
          lowestAskUsd: c.lowestAskUsd,
          lastSaleSui: c.lastSaleSui,
          observedVolumeSui: c.observedVolumeSui,
          salesCount: c.salesCount,
          listingsCount: c.listingsCount,
        })),
        recentSweeps: (parsed.recentSweeps || []).slice(0, 3).map((s: any) => ({
          collectionTitle: s.collectionTitle,
          itemsSwept: s.itemsSwept,
          totalSweepSui: s.totalSweepSui,
          buyer: shortHex(s.buyerAddress),
        })),
      });
    }
    if (toolName === 'inspect_sui_nft_trades') {
      return JSON.stringify({
        tapeSummary: parsed.tapeSummary,
        sweeps: (parsed.sweeps || []).slice(0, 3).map((s: any) => ({
          collectionTitle: s.collectionTitle,
          itemsSwept: s.itemsSwept,
          totalSweepSui: s.totalSweepSui,
          buyer: shortHex(s.buyerAddress),
        })),
        events: (parsed.events || []).slice(0, 8).map((e: any) => ({
          eventKind: e.eventKind,
          collectionTitle: e.collectionTitle,
          nftName: e.nftName,
          priceSui: e.priceSui,
          priceUsd: e.priceUsd,
          actor: shortHex(e.actorAddress),
        })),
      });
    }
    return JSON.stringify({
      analysisMode: parsed.analysisMode,
      collection: parsed.collection
        ? {
            title: parsed.collection.title,
            slug: parsed.collection.slug,
            category: parsed.collection.category,
          }
        : undefined,
      metrics: parsed.metrics,
      nft: parsed.nft
        ? {
            name: parsed.nft.name,
            creator: parsed.nft.creator,
            description: parsed.nft.description,
            traits: parsed.nft.traits,
          }
        : undefined,
      nftCount: parsed.nftCount,
      nfts: Array.isArray(parsed.nfts)
        ? parsed.nfts.slice(0, 10).map((n: any) => ({
            name: n.name,
            creator: n.creator,
            traits: n.traits,
          }))
        : undefined,
    });
  }

  if (toolName === 'predict_market_outlook') {
    const hasChart = parsed.forecastChart?.kind === 'echarts_line_chart';
    return JSON.stringify({
      agentId: parsed.agentId || 'market-research-service-agent',
      asset: parsed.asset,
      horizon: parsed.horizon,
      timeframe: parsed.timeframe,
      spotPriceUsd: parsed.spotPriceUsd,
      directionalBias: parsed.directionalBias,
      confidenceScore: parsed.confidenceScore,
      ewmaAnnualizedVolPct: parsed.ewmaAnnualizedVolPct,
      executiveSummary: parsed.executiveSummary,
      scenarios: parsed.scenarios,
      keyLevels: parsed.keyLevels,
      observedMarketSignals: Array.isArray(parsed.observedMarketSignals)
        ? parsed.observedMarketSignals.slice(0, 4)
        : undefined,
      strategyPlaybook: parsed.strategyPlaybook ?? null,
      marketLeaders: Array.isArray(parsed.marketScan?.candidates)
        ? parsed.marketScan.candidates.slice(0, 3).map((c: any) => ({
            symbol: c.symbol,
            priceUsd: c.priceUsd,
            change24hPct: c.change24hPct,
            buyPressure24hPct: c.buyPressure24hPct,
          }))
        : undefined,
      macroContext: parsed.macroContext
        ? {
            macroRegime: parsed.macroContext.macroRegime,
            btc24hPct: parsed.macroContext.btcQuote?.change24hPct ?? null,
            fearAndGreed: parsed.macroContext.fearAndGreed
              ? `${parsed.macroContext.fearAndGreed.value} (${parsed.macroContext.fearAndGreed.classification})`
              : null,
            btcCorrelation: parsed.macroContext.correlations?.btcCorrelation ?? null,
          }
        : null,
      catalysts: Array.isArray(parsed.catalysts) ? parsed.catalysts.slice(0, 3) : [],
      risks: Array.isArray(parsed.risks) ? parsed.risks.slice(0, 3) : [],
      contextTelemetry: parsed.contextTelemetry
        ? {
            focusDomains: parsed.contextTelemetry.focusDomains,
            memoryFactsUsed: parsed.contextTelemetry.memoryFactsUsed,
          }
        : undefined,
      disclaimer: parsed.disclaimer,
      uiChartRendered: hasChart,
    });
  }

  if (toolName === 'render_onchain_line_chart') {
    const spec =
      parsed.kind === 'echarts_line_chart'
        ? parsed
        : parsed.chartSpec?.kind === 'echarts_line_chart'
          ? parsed.chartSpec
          : null;
    if (spec) {
      return JSON.stringify({
        kind: 'echarts_line_chart',
        uiChartRendered: true,
        chartId: spec.chartId,
        title: spec.title,
        subtitle: spec.subtitle,
        metric: spec.metric,
        variant: spec.variant,
        unit: spec.unit,
        seriesNames: (spec.series || []).map((s: any) => s.name),
        stats: spec.stats,
        instruction:
          spec.variant === 'candlestick'
            ? 'Interactive Apache ECharts Candlestick + Volume chart is now rendered on screen. Summarize the candle trend, latest price, range, and % change in 1-2 crisp sentences.'
            : 'Interactive Apache ECharts chart is now rendered on screen. Summarize the trend, latest value, and % change in 1-2 crisp sentences.',
      });
    }
  }

  return rawText;
}

/**
 * 5B. Deterministic Short-Circuit Synthesizer.
 * Skips a redundant second OpenAI completion roundtrip when a tool returns a deterministic
 * `NEEDS_CONFIRMATION` spelled-out recipient check (`D-A-V-I-D`).
 */
export function tryDeterministicToolReply(steps: ReadonlyArray<ToolExecutionStep>): string | null {
  if (steps.length !== 1) return null;
  const step = steps[0]!;
  if (step.tool !== 'send_asset' && step.tool !== 'transfer_coin') return null;

  try {
    const parsed = JSON.parse(step.result);
    if (
      parsed?.status === 'NEEDS_CONFIRMATION' &&
      parsed?.spelledLetters &&
      parsed?.domain
    ) {
      const amtPhrase = parsed.amount
        ? `${parsed.amount} ${parsed.asset || 'SUI'}`
        : String(parsed.asset || 'SUI');
      return `I couldn't find "${parsed.heard}" on-chain. Did you mean ${parsed.spelledLetters} (${parsed.handle || `@${parsed.domain.split('.')[0]}`} — ${parsed.domain}) to send ${amtPhrase}?`;
    }
  } catch {
    // ignore non-JSON
  }
  return null;
}
