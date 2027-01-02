import type OpenAI from 'openai';
import type {
  ActiveHistoryContextPayload,
  PendingConfirmationState,
  SelectedNftArtworkPayload,
} from './agent.service.js';
import type { ToolExecutionStep } from './receipts.js';
import {
  projectSharedMemoryContextSlice,
  type ImmutableSharedMemoryState,
} from './shared-memory.js';
import type { AgentUserFact } from '../memory/memory.types.js';
import { buildVoiceDictionPromptDirective, type UserVoicePersona } from '../live-voice/voice-persona.js';
import {
  deriveDomainCanonicalTools,
  getSpecialistVisibleTools,
} from '../agents/taxonomy.js';
import type { AgentId } from '../mcp/tools/types.js';
import { extractTargetFromFactValue } from './entity-extract.js';
import { normalizePublicProjectUrl } from '../nft/nft-template-compiler.js';
import {
  buildFriendlyErrorForTool,
  describePendingZkIntentConversational,
  isInternalOrInfraError,
  parseStructuredMcpError,
  unwrapUserActionableToolError,
} from './user-error-sanitizer.js';

import {
  detectCrossChainFundingClarification,
  groundCrossChainIntent,
  hasCrossChainEquivalentSendCue,
  isCrossChainClarificationFollowup,
  isPendingCrossChainClarificationHistory,
  normalizeCrossChainUtterance,
  resolveCrossChainFundingFromContext,
  selectNearIntentsSubIntentTools,
  type BoundChainRails,
  type CrossChainClarificationNeeded,
  type GroundedCrossChainIntent,
} from './cross-chain-intent.js';

export {
  detectCrossChainFundingClarification,
  extractTargetFromFactValue,
  groundCrossChainIntent,
  hasCrossChainEquivalentSendCue,
  isCrossChainClarificationFollowup,
  isPendingCrossChainClarificationHistory,
  normalizeCrossChainUtterance,
  resolveCrossChainFundingFromContext,
  selectNearIntentsSubIntentTools,
};
export type { BoundChainRails, CrossChainClarificationNeeded, GroundedCrossChainIntent };

export type TurnDomain =
  | 'wallet_balance'
  | 'market_price'
  | 'market_intel'
  | 'market_forecast'
  | 'chart_viz'
  | 'transfer'
  | 'bulk_transfer'
  | 'scheduled_payments'
  | 'history'
  | 'deepbook_trade'
  | 'yield_autopilot'
  | 'launchpad_curve'
  | 'nft'
  | 'memory_persona'
  | 'policy_budget'
  | 'sui_guard'
  | 'stellar_rail'
  | 'near_intents'
  | 'naira_onramp'
  | 'naira_offramp'
  | 'bill_payment';

export interface GroundedAlias {
  alias: string;
  category: string;
  target: string;
  rawValue: string;
}

const DIRECT_BALANCE_QUERY_RE =
  /(?:\b(?:what(?:'s|\s+is|\s+are)?\s+(?:my|the)\s+(?:(?:current|live|latest|actual|total|all|real[- ]?time|on[- ]?chain)\s+)*(?:(?:wallet|vault|iwallet|account|token|coin|sui|usdc|dbusdc|deep|wal|[a-z]{2,8})\s+){0,2}(?:balances?|holdings?|portfolio|funds?|assets?)|(?:check|get|fetch|show(?:\s+me)?|tell\s+me)\s+(?:my\s+|the\s+)?(?:(?:current|live|latest|actual|total|all|real[- ]?time|on[- ]?chain)\s+)*(?:(?:wallet|vault|iwallet|account|sui|usdc|dbusdc|deep|wal|[a-z]{2,8})\s+){0,2}(?:balances?|holdings?|portfolio|assets?)|how\s+much\s+(?:[\w$]+\s+)?(?:do\s+i\s+(?:have|hold)|is\s+in\s+my\s+(?:wallet|vault|iwallet|account)|balance)|(?:my|current|live|latest|on[- ]?chain)\s+(?:(?:current|live|latest|on[- ]?chain)\s+)*(?:wallet\s+|vault\s+|iwallet\s+|account\s+)*(?:balances?|holdings?)\b|what\s+(?:tokens?|coins?|assets?)\s+(?:do\s+i\s+(?:have|hold)|are\s+in\s+my\s+(?:wallet|vault|iwallet))|what(?:'s|\s+is)\s+in\s+my\s+(?:wallet|vault|iwallet)|what\s+do\s+i\s+(?:have|hold)\b))/i;

const NON_BALANCE_MUTATION_OR_COMPLEX_RE =
  /\b(?:send|transfer|pay|tip|wire|withdraw|swap|convert|exchange|trade|buy|sell|launch|deploy|mint|deposit|fund|top\s*up|stage|unstage|sweep|limit\s*order|cancel|allowlist|whitelist|history|transactions?|price\s+of|predict|forecast|chart|graph|plot|diagram|visuali[sz]e?|pie\b|donut|doughnut|rose\s*chart|bar\s*chart|treemap|sunburst|sankey|chord|radar|gauge|heatmap|calendar|boxplot|funnel|scatter|bubble|beeswarm|matrix|breakdown|allocation|worth\s+in\s+(?:usd|dollars?|ngn|naira|eur|gbp)|solana|sol|stellar|xlm|lumens|soroban)\b/i;

/**
 * Returns true when the user is directly asking for their live wallet/vault balances or holdings
 * (any token, including SUI, USDC, DBUSDC, DEEP, WAL, or launched coins), excluding mutations/trades.
 */
export function isDirectWalletBalanceQuery(userInput: string): boolean {
  const clean = String(userInput || '').trim();
  if (!clean) return false;
  if (NON_BALANCE_MUTATION_OR_COMPLEX_RE.test(clean)) return false;
  return DIRECT_BALANCE_QUERY_RE.test(clean);
}

// Strict Stellar StrKey G... (Ed25519 account) or C... (Soroban contract) matcher (56 uppercase base32 chars)
export const STELLAR_STRKEY_ADDRESS_RE = /(?<![A-Za-z0-9_:/.-])[GC][A-Z2-7]{55}(?![A-Za-z0-9_])/;

const DOMAIN_PATTERNS: Record<TurnDomain, RegExp> = {
  wallet_balance:
    /\b(?:balance|balances|portfolio|holdings?|vault|how much|funds?|deposit|receive|top\s*up|stage|staging|incoming|wallet|address|suins|handle)\b/i,
  market_price:
    /(?:\bsui\b.*?\b(?:price|worth|value|rate|quote|usd|dollars?|ngn|naira|eur|euros?|gbp|pounds?|cad|jpy|trading\s+at|market\s*cap)\b|\b(?:price|worth|rate|quote|realtime\s+price|real-time\s+price|live\s+price|current\s+price|crypto\s+price)\b.*?\bsui\b|\bhow\s+much\s+is\s+(?:\d+(?:\.\d+)?\s+)?sui\b|\bsui\s+to\s+[a-z]{3}\b|\bworth\s+in\s+(?:usd|dollars?|ngn|naira|eur|euros?|gbp|pounds?|fiat)\b|\$\s*\d+(?:\.\d+)?\s*(?:of|in|worth\s+of)?\s*sui\b)/i,
  market_intel:
    /\b(?:monitor|analy[sz]e|analysis|technical|indicators?|rsi|macd|bollinger|vwap|ema|sma|atr|support|resistance|pivots?|gainers?|losers?|trending|movers?|dex|pools?|tvl|defi|slippage|liquidity|whales?|order\s*flow|trade\s*tape|recent\s+(?:trades|swaps)|look\s+at\s+trades|sui\s+(?:market|ecosystem)|cetus|deepbook|deep|turbos|bluefin|suilend|navi|navx|scallop|walrus|wal|bitcoin|btc|ethereum|eth|bnb|xrp|ripple|cardano|ada|dogecoin|doge|avax|avalanche|chainlink|arbitrum|optimism|polygon|polkadot|litecoin|toncoin|hyperliquid|global\s+(?:crypto|market)|market\s+dominance|btc\s+dominance|crypto\s+(?:market|categories|sectors|exchanges)|trending\s+(?:coins?|cryptos?|tokens?|right\s+now|on\s+coingecko)|(?:coins?|cryptos?|tokens?)\s+(?:are\s+)?trending|top\s+\d*\s*(?:coins?|cryptos?|cryptocurrencies|exchanges?|categories|sectors)|coingecko\s+mcp)\b/i,
  market_forecast:
    /\b(?:predict|prediction|predictions|polymarket|bet|bets|betting|wager|wagers|odds|yes\s*\/\s*no|kelly|chances|forecast|forecasts|outlook|projection|projections|future\s+(?:market\s+)?movements?|market\s+movements?|price\s+targets?|scenarios?|bull\s+case|bear\s+case|where\s+is\s+.+?\s+(?:going|headed)|will\s+.+?\s+(?:go\s+up|go\s+down|rise|fall|drop|pump|dump|rally|crash|breakout)|next\s+move|conduct\s+(?:your\s+)?(?:own\s+)?research|market\s+research|deep\s+research|speculative|macro\s+outlook|fear\s*(?:&|and)\s*greed|strateg(?:y|ies)|best\s+(?:play|token|coin|move|trade|market|bet|bets)|what\s+should\s+i\s+(?:buy|sell|trade|hold|bet|do)|recommend(?:ation)?|financial\s+advice|tailored\s+to\s+(?:me|you)|trade\s+setup|trade\s+(?:a\s+)?market|which\s+market\s+to\s+trade|good\s+returns?|(?:make|earn|get|generate)\s+(?:in\s+|me\s+|about\s+|around\s+)?\$?\d+(?:\.\d+)?\s*(?:a\s*day|per\s*day|daily|\/\s*day|every\s*day)|daily\s+(?:profit|return|income|target|goal)|market\s+trends?|look\s+at\s+the\s+market|come\s+up\s+with|headline|breaking\s+news)\b|\$\s*\d+(?:\.\d+)?\s*(?:a\s*day|per\s*day|daily|\/\s*day)/i,
  chart_viz:
    /\b(?:candlesticks?(?:\s*chart)?|candles?(?:\s*chart)?|ohlcv?(?:\s*chart)?|k-?lines?|(?:5m|15m|1h|4h|1d)\s+candles?|line\s*chart|area\s*chart|step\s*chart|stacked\s*(?:line|area|bar)?\s*chart|smoothed?\s*(?:line\s*)?chart|bar\s*chart|column\s*chart|histogram|waterfall(?:\s*chart)?|polar\s*bar|radial\s*bar|pictorial(?:\s*bar)?|pie\s*chart|donut(?:\s*chart)?|doughnut(?:\s*chart)?|nightingale|rose\s*chart|scatter(?:\s*plot|\s*chart)?|bubble\s*(?:chart|plot)|beeswarm|effect\s*scatter|radar(?:\s*chart)?|spider\s*(?:chart|web)|box\s*plot|boxplot|whisker|heat\s*map|heatmap|calendar\s*(?:heat\s*map|heatmap|chart|activity)|network\s*(?:graph|diagram)|force\s*graph|node\s*graph|topology\s*(?:graph|diagram)|tree\s*(?:diagram|chart)|decision\s*tree|org\s*chart|tree\s*map|treemap|sunburst|parallel\s*coordinates?|sankey(?:\s*diagram)?|flow\s*diagram|cash\s*flow\s*(?:diagram|chart)|chord(?:\s*diagram|\s*chart)?|funnel(?:\s*chart)?|gauge(?:\s*chart)?|speedometer|risk\s*meter|theme\s*river|stream\s*graph|correlation\s*matrix|matrix\s*(?:chart|grid|diagram)|combo\s*chart|dual[- ]?axis|echarts?|data\s*visuali[sz]ation|visuali[sz]ations?|visuali[sz]e|visuali[sz]ing|diagram|plot|graph|charts?\b|allocation\s*(?:chart|breakdown)|portfolio\s*breakdown|break\s*down\s+(?:my\s+)?(?:portfolio|holdings|spending|cash\s*flow|assets)|scorecard|dashboard|compare\s+.+\s+(?:vs\.?|versus|and|against)\s+)\b/i,
  transfer:
    /(?:@[a-z0-9_-]{2,}|\b[a-z0-9-]{2,}\.(?:iwallet\.)?sui\b|\b0x[a-f0-9]{10,}\b|\b(?:send|transfer|pay|tip|wire|withdraw|give|allowlist|whitelist|slush|external\s+wallet|off-?platform|out\s+of\s+platform|passkey\s+send|direct\s+send)\b)/i,
  bulk_transfer:
    /\b(?:bulk\s*(?:pay|payment|payments|transfer|transfers|send|payout|payouts)|batch\s*(?:pay|payment|payments|transfer|transfers|send|payout|payouts)|mass\s*(?:pay|payment|transfer|payout)|payroll|payout\s*list|payment\s*list|pay\s+(?:these|all|everyone|them|my\s+team|a\s+list|multiple|several)|list\s+of\s+(?:accounts?|recipients?|people|wallets?|addresses?)|split\s+(?:\d+(?:\.\d+)?\s*[a-z$]*\s*)?(?:equally\s+)?(?:between|among|across)|divide\s+(?:\d+(?:\.\d+)?\s*[a-z$]*\s*)?(?:equally\s+)?(?:between|among|across))\b/i,
  scheduled_payments:
    /(?:\b(?:schedule|scheduled|scheduling|reschedule|schedules?|monthly\s+(?:bill|payment|rent|payroll|allowance|transfer|swap|buy)|weekly\s+(?:bill|payment|allowance|payroll|transfer|swap|buy)|daily\s+(?:bill|payment|allowance|swap|buy)|bi[- ]?weekly\s+(?:bill|payment|allowance|payroll|transfer)|recurring\s+(?:bill|bills|payment|payments|transfer|transfers|transaction|transactions|swap|swaps|buy|allowance|payroll|payout)|auto[- ]?draft|draft\s+funds|my\s+(?:bills?|promises?|debts?|allowances?|to[- ]?get(?:\s+list)?|reminders?|scheduled\s+(?:payments?|transfers?|transactions?|bills?|payouts?)|schedules?)|(?:paybill|pay\s*bill|electricity\s+bill|internet\s+bill|wifi\s+bill|wi-fi\s+bill|water\s+bill|rent\s+bill|utility\s+bill|school\s+fees?)|(?:allowance|allowances)|(?:promise|promises|debt|debts|owe|owed)\b|to[- ]?get(?:\s+list)?|when\s+money\s+(?:enters|drops|lands|comes\s+in)|(?:remind\s+me\s+to|don'?t\s+let\s+me\s+forget\s+to|so\s+i\s+don'?t\s+forget\s+to|help\s+me\s+remember\s+to|set\s+(?:a\s+|an\s+)?reminder|add\s+(?:a\s+|an\s+)?reminder|create\s+(?:a\s+|an\s+)?reminder|payment\s+reminder|transaction\s+reminder)|(?:pause|resume|cancel|delete|remove|settle|mark\s+(?:paid|done)|update|edit|draft)\s+(?:my\s+|the\s+)?(?:scheduled\s+)?(?:payment|transaction|reminder|bill|allowance|payroll\s+schedule|promise|debt|to[- ]?get|schedule))\b|\b(?:send|transfer|pay|tip|wire|swap|convert|bridge|buy|sell|stake|unstake|claim|withdraw|cash\s*out|off[- ]?ramp|on[- ]?ramp|deposit|fund|mint|close|repay)\b[^.?!]{0,90}\b(?:tomorrow|tonight|next\s+(?:week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)|every\s+(?:day|week|month|2\s+weeks|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)|on\s+the\s+\d{1,2}(?:st|nd|rd|th)|in\s+\d+(?:\.\d+)?\s*(?:minute|minutes|min|mins|hour|hours|hr|hrs|day|days|week|weeks|month|months))\b)/i,
  history:
    /\b(?:history|transactions?|txs?|activity|activities|past|previous|recent|receipts?|ledger|row\s*#?\d+|pull\s+up)\b/i,
  deepbook_trade:
    /\b(?:deepbook|deep\s*book|clob|order\s*book|level\s*2|l2\s*book|limit\s*order|market\s*order|cancel\s*(?:my\s+)?orders?|balance\s*manager|cetus|aftermath|7k|sevenk|bluefin|blended|aggregator|split\s+route|long[\s-]*tail|perps?|perpetuals?|funding\s*rates?|leverage|liquidation|margin|drift|long\s+(?:\d+x\s+)?[a-z]{2,8}|short\s+(?:\d+x\s+)?[a-z]{2,8}|swap(?:ping)?|convert|exchange|quote|(?:sui|deep|usdc|dbusdc|usdt|dbusdt|wal|btc|dbtc|blue|navx|sca|ns|buck|send|afsui|hasui|vsui|ssui|lofi|hippo|blub|turbos|flowx)\s*(?:to|for|into|\/|-|_)\s*(?:sui|deep|usdc|dbusdc|usdt|dbusdt|wal|btc|dbtc|blue|navx|sca|ns|buck|send|afsui|hasui|vsui|ssui|lofi|hippo|blub|turbos|flowx)|(?:buy|sell)\s+(?:\d+(?:\.\d+)?\s*)?(?:deep|usdc|dbusdc|usdt|dbusdt|wal|btc|dbtc|blue|navx|sca|ns|buck|send|afsui|hasui|vsui|ssui|lofi|hippo|blub|turbos|flowx))\b|0x[a-f0-9]{1,64}::[a-z0-9_]+::[a-z0-9_]+/i,
  yield_autopilot:
    /\b(?:auto\s*pilot|safe\s*harbor|yield\s*(?:vault|pool|farm|opportunit(?:y|ies)|apy|protocol)?|liquidity\s*(?:pool|protocol|vault|provid(?:e|ing))|provide\s+liquidity|stake(?:\s+(?:my|the|\$?\d+))?|staking|liquid\s+stak(?:e|ing)|afsui|hasui|steamm|kriya|turbos|suilend|passive\s+(?:yield|income|return)|micro[\s-]*margin|positive\s+margin|pause\s+(?:to\s+)?yield|recall\s+(?:auto\s*pilot|session|stake)|monitor\s+(?:for\s+me|my\s+funds?|the\s+market\s+for\s+me)|put\s+(?:my\s+)?funds?\s+(?:to\s+work|in\s+(?:a\s+)?liquidity)|(?:make|earn|get|generate)\s+(?:in\s+|me\s+|about\s+|around\s+)?\$?\d+(?:\.\d+)?\s*(?:a\s*day|per\s*day|daily|\/\s*day|every\s*day)|daily\s+(?:profit|return|income|target|goal|yield))\b|\$\s*\d+(?:\.\d+)?\s*(?:a\s*day|per\s*day|daily|\/\s*day)/i,
  launchpad_curve:
    /\b(?:launch|deploy|mint\s+(?:a\s+)?(?:coin|token)|create\s+(?:a\s+)?(?:coin|token)|meme\s*coin|bonding\s*curve|tunnel|buy|sell|swap|trade|market|spot\s*price|reserves?|graduate|graduation|cetus|close\s+tunnel)\b|\$[a-z]{2,10}\b/i,
  nft: /\b(?:nfts?|collectibles?|badges?|tickets?|event\s+ticket|membership\s+pass|access\s+pass|gaming\s+asset|soulbound|certificate|poap|check\s*in|redeem\s+ticket|renew\s+pass|level\s+up|mint\s+(?:an?\s+)?nft|launch\s+(?:an?\s+)?nft|(?:want|wanna|would\s+like|need|trying)\s+to\s+mint(?!\s+(?:a\s+|an\s+|new\s+|my\s+)?(?:coin|token|meme))|let'?s\s+mint(?!\s+(?:a\s+|an\s+|new\s+|my\s+)?(?:coin|token|meme))|help\s+me\s+mint(?!\s+(?:a\s+|an\s+|new\s+|my\s+)?(?:coin|token|meme))|mint\s+(?:me\s+)?(?:one|some|another|\d{1,2})\s+(?:from|in)\b|mint\s+(?:from|in)\s+(?:my\s+|the\s+)?[a-z0-9]|nft\s+(?:collection|template|contract|art|artwork|images?|styles?)|dicebear|art\s*styles?|avatar\s*styles?|upload\s*(?:my\s+)?(?:nft|collection|artwork)|kiosk|lock\s+(?:in|into)?\s*(?:my\s+)?kiosk|place\s+in\s+kiosk|delist|reprice|list\s+(?:my\s+)?nft|buy\s+(?:this|that|the)?\s*nft|purchase\s+nft|burn\s+(?:my\s+)?nft|freeze\s+metadata|mutate\s+nft|manipulate\s+nft|traits?|attributes?|accessor(?:y|ies)|royalt(?:y|ies)|kiosk\s+profits?|floor\s*price|sweeps?|collections?|market\s*place|launchpad|for\s+sale|tradeport|suifrens|prime\s*machin|rootlets|fuddies|delorean|blind\s+reveal|mystery\s+reveal|reveal\s+(?:my\s+|the\s+)?(?:nft|collection|drop)|mint\s+phas(?:e|es)|og\s+phase|eligib(?:le|ility)|allowlist|whitelist|drop\s+(?:card|spotlight|stats|details))\b/i,
  memory_persona:
    /\b(?:remember|forget|recall|memor(?:y|ies)|facts?|know\s+about\s+me|who\s+is\s+my|brother|sister|friend|wife|husband|partner|mom|mother|dad|father|boss|colleague|alias|prefer(?:ence)?|default|rule|voice|masculine|feminine|male|female|baritone|diction|accent|british|american|australian|nigerian|persona|call\s+you|pronounce|pronunciation|charon|orus|fenrir|puck|aoede|kore|leda|zephyr)\b/i,
  policy_budget:
    /(?:\b(?:spending\s+(?:budget|cap|limit|policy)|budget\s+(?:cap|limit)|policy\s+(?:cap|budget|limit)|fallback\s+budget(?:\s+cap)?|token\s+(?:budget|cap|spending\s+limit)|coin\s+(?:budget|cap|spending\s+limit)|dedicated\s+[a-z0-9$]{2,12}\s+(?:spending\s+)?(?:budget|cap|limit))\b|\b(?:adjust|update|raise|increase|bump|lower|decrease|reduce|change|set|reset|renew|edit|modify|lift|unlock|check|show|view|inspect|what(?:'s|\s+is|\s+are))\b[^.?!]{0,55}\b(?:(?:my|the)\s+)?(?:[a-z0-9$]{2,12}\s+)?(?:spending\s+)?(?:budget|cap|limit(?!\s+order\b)|policy)\b|\bexceed(?:ed|s)?\b[^.?!]{0,45}\b(?:budget|cap|limit(?!\s+order\b))\b)/i,
  sui_guard:
    /\b(?:due\s*diligence|rug\s*(?:shield|risk|check)?|price\s*(?:sanity|guard)|guarded\s+swap|bad\s*quote|spread\s+tolerance|pool\s*scout|scout\s+(?:new\s+)?(?:sui\s+)?(?:dex\s+)?pools?|screen\s+(?:new\s+)?(?:sui\s+)?(?:dex\s+)?pools?|why\s+(?:did|is|has)\s+.+\s+move|sui\s+(?:watch\s*list|watchers?|treasury|multisig|multi-sig|pool\s*scout|price\s*guard|due\s*diligence|alerts?)|(?:watch\s*list|watchers?|treasury|multisig|multi-sig).*\bsui\b|\bsui\b.*(?:watch\s*list|watchers?|treasury|multisig|multi-sig))\b/i,
  stellar_rail:
    /(?:(?<![a-z])xlm\b|\bx\s+l\s+m\b|\b(?:stellar|lumens?|soroban|friendbot|stellar\s*expert|fee[- ]?bump|stroops?|sac\s+token|aquarius|aqua|shx|yxlm|yusdc|blnd)\b|\b[GC][A-Z2-7]{55}\b)/i,
  near_intents:
    /(?:\b(?:near\s*intents?|1\s*click|one[- ]?click|cross[- ]?chain\s+(?:swap|bridge|transfer|exchange|convert|quote|deposit|fund(?:ing)?|pay(?:ment)?)|bridge\s+(?:\d+(?:\.\d+)?\s*)?[a-z]{2,10}|swap\s+.+\s+(?:from|across|between)\s+(?:sui|stellar|solana|base|eth|ethereum|arb|arbitrum|btc|bitcoin|bnb|bsc|cardano|ada|near|op|optimism|pol|polygon|avax|avalanche|ton|toncoin|tron|trx|xrp|doge|dogecoin|aptos|apt|ltc|litecoin|bch|zec|zcash|dash|starknet|strk|gnosis|scroll|bera|berachain|monad|mon|movement|move|aleo)|(?:send|pay|deposit|fund|top\s*up|load|transfer)\s+(?:.+\s+)?(?:from|on|in|using|via|with)\s+(?:(?:my|some)\s+)?(?:\d+(?:\.\d+)?\s+)?(?:base|eth|ethereum|arb|arbitrum|btc|bitcoin|bnb|bsc|cardano|ada|solana|sol|near|op|optimism|pol|polygon|avax|avalanche|ton|toncoin|tron|trx|xrp|doge|dogecoin|aptos|apt|ltc|litecoin|bch|zec|zcash|dash|starknet|strk|gnosis|scroll|bera|berachain|monad|mon|movement|move|aleo)|(?:send|pay|deposit|fund|top\s*up|load|transfer)\s+(?:(?:some|my)\s+)?(?:\d+(?:\.\d+)?\s+)?(?:btc|bitcoin|eth|ethereum|bnb|ada|cardano|sol|solana|xrp|doge|dogecoin|ltc|litecoin|bch|zec|zcash|ton|trx|apt|strk|bera|mon|aleo)\b)\b)/i,
  naira_onramp:
    /(?:\b(?:on[- ]?ramp(?:ing)?|nuban|virtual\s+(?:bank\s+)?account|linq\s+(?:on[- ]?ramp|deposit|bank|account|rate))|(?:deposit|fund|top\s*up|add|load|buy|purchase|pay|send|put|receive)\b[^.?!]{0,90}\b(?:with|via|from|in|using)\s+(?:my\s+)?(?:(?:₦\s*[\d,]+(?:\.\d+)?|[\d,]+(?:\.\d+)?\s*(?:k\s*)?)\s*)?(?:nigerian\s+bank|bank\s+(?:transfer|account)|ngn\b|naira(?:\s+(?:cash|bank|account))?\b|nair\s+(?:bank\s+)?account\b|₦)|(?:deposit|fund|top\s*up|add|load|put)\s+(?:(?:my\s+)?(?:wallet|vault|account|sui(?:\s+(?:wallet|vault))?|stellar(?:\s+(?:wallet|vault))?|xlm(?:\s+(?:wallet|vault))?)\s+(?:with\s+)?)?(?:₦\s*[\d,]+(?:\.\d+)?|[\d,]+(?:\.\d+)?\s*(?:k\s*)?(?:ngn|naira)\b)|(?:pay|send)\s+(?:@\w+\s+)?(?:₦\s*[\d,]+(?:\.\d+)?|[\d,]+(?:\.\d+)?\s*(?:k\s*)?(?:ngn|naira)(?:\s+cash)?\b)(?:\s+to\s+@\w+)?|\b(?:naira|ngn)\s+(?:on[- ]?ramp|deposit|bank\s+transfer|top\s*up|funding|virtual\s+account|deposit\s+status|rate|exchange\s+rate|to\s+(?:sui|stellar|usdc|xlm|crypto|wallet|vault))\b|\bcheck\s+(?:my\s+)?(?:naira|ngn|linq)\s+(?:deposit|on[- ]?ramp|payment)\b)/i,
  naira_offramp:
    /\b(?:off[- ]?ramp(?:ing)?|cash\s*out|nigerian\s+bank\s+(?:account|payout)|opay|o\s*pay|palmpay|kuda|moniepoint|gtbank|gt\s*bank|gtb|uba|zenith\s*bank|access\s*bank|first\s*bank|fcmb|wema\s*bank|stanbic|fidelity\s*bank|(?:withdraw|cash\s*out)\s+(?:₦\s*[\d,]+|\$\s*[\d.,]+|[\d.,]+\s*(?:ngn|naira|usd|dollars?|usdc|usdt|xlm|sui))|(?:withdraw|sell|convert|cash\s*out|send)\s+(?:[\d,₦$.\s]*(?:ngn|naira|usd|dollars?|usdc|usdt|xlm|sui|all(?:\s+my\s+\w+)?)\s+)?(?:to|into)\s+(?:my\s+)?(?:nigerian\s+bank|bank\s+account|bank|ngn|naira|₦|gtb|gtbank|uba|opay|palmpay|kuda|moniepoint|access\s*bank|zenith|first\s*bank|fcmb|wema|fidelity|stanbic)|(?:naira|ngn)\s+(?:off[- ]?ramp|cash\s*out|withdraw(?:al)?|payout)|check\s+(?:my\s+)?(?:naira|ngn|linq)\s+(?:off[- ]?ramp|cash\s*out|payout|withdrawal))\b/i,
  bill_payment:
    /\b(?:vtu(?:\.ng)?|airtime|recharge\s+(?:card|pin|my\s+phone|0[789][01]\d{8}|\+?234\d{10})|mobile\s+data|data\s+(?:plan|plans|bundle|bundles|sub(?:scription)?)|(?:mtn|airtel|glo|globacom|9mobile|etisalat)\b|(?:ikedc|ekedc|aedc|ibedc|eedc|phed|phedc|kedco|kaedco|jed|jedc|yedc|bedc|ikeja\s+electric|eko\s+electric|abuja\s+electric|ibadan\s+electric|enugu\s+electric|port\s+harcourt\s+electric|kano\s+electric|kaduna\s+electric|jos\s+electric|yola\s+electric|benin\s+electric|aba\s+power|nepa|phcn|prepaid\s+meter|postpaid\s+meter|meter\s+number|electricity\s+(?:token|unit|units|bill|meter))|(?:dstv|gotv|startimes|showmax|smartcard|iuc\s+number|cable\s+tv)|(?:bet9ja|sportybet|1xbet|betking|betway|msport|nairabet|bangbet|merrybet)|(?:waec|neco|jamb)\s*(?:pin|epin|e-pin|token|card)?|epins?|e-pins?|vtu-(?:air|dat|pwr|tv|bet|pin)-[a-z0-9-]+)\b/i,
};

const CROSS_CHAIN_SWAP_VERB_RE =
  /\b(?:swap(?:ping)?|bridge|bridging|convert(?:ing)?|exchange|cross[- ]?chain|quote)\b/i;

function detectMentionedChainsForCrossChainSwap(text: string): Set<string> {
  const cleaned = text.replace(/\b[a-z0-9-]+\.iwallet\.sui\b/gi, '');
  const chains = new Set<string>();
  if (
    /(?<![a-z])sui\b|\b(?:deep|deepbook|wal|walrus|cetus|blue|bluefin|navx|navi|sca|scallop|afsui|hasui|vsui|buck|lofi|dbusdc)\b/i.test(
      cleaned
    ) ||
    /0x[a-f0-9]{1,64}::[a-z0-9_]+::[a-z0-9_]+/i.test(cleaned)
  ) {
    chains.add('sui');
  }
  if (/(?<![a-z])xlm\b|\bx\s+l\s+m\b|\b(?:stellar|lumens?|aqua|aquarius|shx)\b/i.test(cleaned)) {
    chains.add('stellar');
  }
  if (/(?<![a-z@])sol\b|(?<!@)\b(?:solana|jup|jupiter|bonk|wif|dogwifhat|pengu|bome)\b/i.test(cleaned)) {
    chains.add('sol');
  }
  if (/\b(?:ethereum|eth)\b/i.test(cleaned)) chains.add('eth');
  if (/\b(?:bnb|bsc|binance\s+smart\s+chain|bnb\s+chain)\b/i.test(cleaned)) chains.add('bsc');
  if (/\b(?:cardano|ada)\b/i.test(cleaned)) chains.add('cardano');
  if (/\bbase\b/i.test(cleaned) && /\b(?:chain|network|usdc|eth|from\s+base|to\s+base|on\s+base)\b/i.test(cleaned)) {
    chains.add('base');
  }
  if (/\b(?:arbitrum|arb)\b/i.test(cleaned)) chains.add('arb');
  if (/\b(?:optimism)\b/i.test(cleaned)) chains.add('op');
  if (/\b(?:polygon|matic)\b/i.test(cleaned)) chains.add('pol');
  if (/\b(?:bitcoin|btc)\b/i.test(cleaned)) chains.add('btc');
  if (/\b(?:w?near)\b/i.test(cleaned) && !/\bnear\s+(?:me|by|term)\b/i.test(cleaned)) {
    chains.add('near');
  }
  if (/\b(?:avalanche|avax)\b/i.test(cleaned)) chains.add('avax');
  if (/\b(?:tron|trx)\b/i.test(cleaned)) chains.add('tron');
  if (/\b(?:toncoin|ton)\b/i.test(cleaned) && /\b(?:ton|toncoin)\s+(?:to|from|on|swap|bridge)\b|\b(?:to|from|on)\s+ton\b/i.test(cleaned)) {
    chains.add('ton');
  }
  if (/\b(?:aptos|apt)\b/i.test(cleaned)) chains.add('aptos');
  if (/\b(?:xrp|ripple)\b/i.test(cleaned)) chains.add('xrp');
  if (/\b(?:doge|dogecoin)\b/i.test(cleaned)) chains.add('doge');
  if (/\b(?:ltc|litecoin)\b/i.test(cleaned)) chains.add('ltc');
  if (/\b(?:bch)\b/i.test(cleaned)) chains.add('bch');
  if (/\b(?:zec|zcash)\b/i.test(cleaned)) chains.add('zec');
  if (/\b(?:starknet|strk)\b/i.test(cleaned)) chains.add('starknet');
  if (/\b(?:gnosis|xdai)\b/i.test(cleaned)) chains.add('gnosis');
  if (/\b(?:scroll)\b/i.test(cleaned)) chains.add('scroll');
  if (/\b(?:bera|berachain)\b/i.test(cleaned)) chains.add('bera');
  if (/\b(?:monad)\b/i.test(cleaned)) chains.add('monad');
  if (/\b(?:aleo)\b/i.test(cleaned)) chains.add('aleo');
  return chains;
}

const SUI_RAIL_EXPLICIT_RE =
  /(?<![a-z])sui\b|\b(?:suins|iwallet\.sui|cetus|deepbook|deep|aftermath|bluefin|blue|kiosk|walrus|wal|turbos|7k|sevenk|suilend|navi|navx|scallop|sca|afsui|hasui|dbusdc|buck|lofi)\b|\b0x[a-f0-9]{16,64}\b/i;

const GLOBAL_COINGECKO_MCP_RE =
  /\b(?:coingecko\s+mcp|coingecko|coin\s*gecko|bitcoin|btc|ethereum|eth|solana|(?<![a-z@])sol\b|bnb|xrp|ripple|cardano|ada|dogecoin|doge|avax|avalanche|chainlink|arbitrum|optimism|polygon|polkadot|litecoin|toncoin|hyperliquid|global\s+(?:crypto|market)|market\s+dominance|btc\s+dominance|crypto\s+(?:market\s+(?:cap|overview|dominance|today)|categories|sectors|exchanges)|trending\s+(?:coins?|cryptos?|tokens?|right\s+now|on\s+coingecko)|(?:coins?|cryptos?|tokens?)\s+(?:are\s+)?trending|top\s+\d*\s*(?:coins?|cryptos?|cryptocurrencies|exchanges?|categories|sectors))\b/i;

const EXPLICIT_SUI_DEX_TA_RE =
  /\b(?:rsi|macd|bollinger|vwap|ema|sma|atr|order\s*flow|trade\s*tape|slippage|cetus|deepbook|bluefin|turbos|dex\s+pool|suilend|navi|scallop|bonding\s*curve|sui\s+(?:dex|tvl|defi|ecosystem|pools?))\b/i;

const SUI_ONLY_DOMAINS: readonly TurnDomain[] = [
  'deepbook_trade',
  'launchpad_curve',
  'market_intel',
  'market_price',
  'market_forecast',
  'yield_autopilot',
  'nft',
  'wallet_balance',
  'transfer',
  'bulk_transfer',
  'history',
  'policy_budget',
  'sui_guard',
];

/**
 * Recognizes exploratory / shopping / platform-discovery queries — including casual or voice-clipped
 * phrasing like `"I can buy on the plat form"`, `"what can I buy on the platform"`, `"what's for sale"`,
 * `"what tokens or NFTs are available to buy/mint/trade"`, etc.
 */
const PLATFORM_BUY_DISCOVERY_RE =
  /\b(?:(?:what|which|anything|things?|stuff|items?|assets?|tokens?|coins?|nfts?|collections?)\s+(?:can\s+i|i\s+can|is\s+available\s+to|are\s+available\s+to|to)\s+(?:buy|purchase|mint|swap|trade|get)|(?:can\s+i|i\s+can)\s+(?:buy|purchase|mint|trade|swap)\s+(?:(?:anything|something|things?|items?|assets?|tokens?|coins?|nfts?)\s+)?(?:on|in|here|from)\b|(?:buy|purchase|mint|trade|for\s+sale|available)\s+(?:on|in)\s+(?:the\s+|this\s+)?plat\s*form\b|what(?:'s|\s+is|\s+are)\s+(?:for\s+sale|available\s+to\s+(?:buy|mint|trade|swap)|on\s+(?:the\s+)?(?:market\s*place|launchpad|plat\s*form))|show\s+(?:me\s+)?what\s+(?:i\s+can\s+|is\s+available\s+to\s+)?(?:buy|mint|trade|swap))\b/i;

export function isPlatformBuyDiscoveryQuery(userInput: string): boolean {
  const clean = String(userInput || '').trim();
  if (!clean) return false;
  return PLATFORM_BUY_DISCOVERY_RE.test(clean);
}

const DOMAIN_CANONICAL_TOOLS: Record<TurnDomain, readonly string[]> =
  deriveDomainCanonicalTools();

/**
 * Fallback canonical toolset when a turn is open-ended or conversational with no explicit keywords.
 * Eliminates all duplicate tool aliases (`transfer_coin`, `get_wallet_balance`, `swap_coin`, etc.)
 * and low-level internal plumbing tools.
 */
const DEFAULT_CORE_CANONICAL_TOOLS: readonly string[] = [
  'get_agent_wallet_assets',
  'get_sui_price',
  'predict_market_outlook',
  'get_autopilot_status',
  'monitor_sui_market',
  'coingecko_mcp_execute',
  'render_data_visualization',
  'send_asset',
  'create_scheduled_obligation',
  'list_scheduled_obligations',
  'manage_scheduled_obligation',
  'manage_bulk_payout_list',
  'execute_bulk_transfer',
  'execute_atomic_ptb',
  'prepare_passkey_direct_send',
  'prepare_policy_budget_update',
  'get_iwallet_onchain_history',
  'request_deposit_to_iwallet',
  'stage_received_assets',
  'launch_and_tunnel',
  'buy_from_curve',
  'sell_to_curve',
  'get_best_swap_quote',
  'execute_spot_swap',
  'resolve_token_metadata',
  'browse_nft_marketplace',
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
    '[Sui DEX pools ONLY] Run quantitative TA (RSI-14, MACD, EMA/SMA, Bollinger Bands, ATR, VWAP, Support/Resistance, order flow, slippage) on a Sui-native token/pool. NEVER use for BTC, ETH, SOL, or cross-chain comparisons — use coingecko_mcp_execute instead.',
  inspect_sui_trades:
    'Inspect live Sui DEX or bonding-curve executed swaps, buy/sell CVD net flow, whale prints, and top active trader wallets.',
  predict_market_outlook:
    'Run multi-horizon (24h/7d/30d) Sui or $TOKEN Bull/Base/Bear forecast with probabilities, levels, macro correlation, and chart.',
  monitor_sui_nfts:
    'Monitor Sui NFT collections, Kiosk/TradePort floors (SUI & USD), volume, and sweeps.',
  analyze_sui_nft:
    'Analyze a Sui NFT collection floor/spread, single 0x NFT Display & traits, or wallet NFTs.',
  inspect_sui_nft_trades:
    'Inspect live Sui NFT sales, listings, delistings, and Kiosk sweeps.',
  render_onchain_line_chart:
    'Render interactive on-chain chart (default stipple_terrain; variant="candlestick"|"area"|"step" if asked) for prices, TVL, CVD, curves, NFTs, or cashflow.',
  render_data_visualization:
    'Render ANY of all 24 Apache ECharts 6 diagrams (pie/donut/rose, bar/waterfall/polar, line/area/combo, scatter/bubble/beeswarm, candlestick, radar, boxplot, heatmap, calendar, graph, lines, tree, treemap, sunburst, parallel, sankey, chord, funnel, gauge, pictorial_bar, theme_river, matrix) from conversation data OR 12 live on-chain presets.',
  coingecko_mcp_execute:
    'Query CoinGecko Official MCP for ANY cross-chain/global crypto data (BTC, ETH, SOL, SUI, global market dominance, trending coins, top coins, exchanges, categories, history, OHLCV). Prefer structured queryType (global_market|compare_prices|top_coins|trending|coin_history|coin_ohlc|categories|exchanges) + ids, or custom JS code.',
  coingecko_mcp_search_docs:
    'Search CoinGecko Official MCP SDK documentation for exact client method names and parameters before calling coingecko_mcp_execute.',
  sui_token_due_diligence:
    'Run Sui token due-diligence & rug shield (Sui RPC Move CoinMetadata/TotalSupply/Package immutability + CoinGecko sui-network pools, 24h/7d/30d/ATH & Sui ecosystem comparables).',
  sui_price_guard:
    'Sui Pre-Execution Price-Sanity Guard (default 1.5% editable spread cap): compare Cetus/Aftermath/7K/Bluefin/DeepBook quotes against CoinGecko fair value, hard-BLOCK bad quotes, or execute guarded Sui swaps.',
  sui_why_moved:
    'Explain why any Sui token (SUI, DEEP, CETUS, WAL, NAVX, SCA, BLUE) moved in 24h via CoinGecko stats, Sui sector moves, DEX buy/sell flow, turnover, and new Sui pools.',
  sui_pool_scout:
    'Screen Sui DEX pools (Cetus, Turbos, Bluefin, Aftermath, FlowX) via CoinGecko sui-network + wash-trade / one-sided sell-lock / spoofed-reserve filters and push in-app brief.',
  sui_manage_alerts:
    'Inspect or edit Sui Always-Watching monitors: add/remove Sui watchlist tokens, set spike threshold or Pool Scout rules, pause/resume Sui watchers, or run immediate checks.',
  sui_treasury_audit:
    'Audit any Sui 0x wallet/vault/MultiSig treasury balances, USD valuation, stablecoin buffer %, and single-asset concentration via Sui RPC + CoinGecko.',
  sui_multisig_treasury:
    'Native Sui k-of-n MultiSig Treasury Agent: manage policy & watcher, compute Cetus/DeepBook liquidity TWAP tranches, and draft unsigned Sui MultiSig rebalance PTBs.',
  request_deposit_to_iwallet:
    'Stage incoming coins and return the user .iwallet.sui deposit handle / vault info.',
  stage_received_assets:
    'Absorb pending incoming coins into the IIdentityV2 staged_balances bag.',
  send_asset:
    'Send SUI, USDC, or custom tokens from IIdentityV2 to @user, .iwallet.sui, external .sui, 0x address, or contact within spending limits.',
  create_scheduled_obligation:
    'Schedule ANY payment or transaction reminder the user might forget (transfers, swaps, buys/sells, staking/claims, bridges, Naira cash-outs, NFT mints, bills with expiry, allowances, payroll, debts/promises, to-get reserves) with scheduledFor/delayMinutes/delayHours/delayDays/nextDueAt or incoming-funds trigger.',
  list_scheduled_obligations:
    'List all scheduled payments, transaction reminders, bills, allowances, payroll schedules, debts/promises, to-get reserves, expiry dates, and drafted funds.',
  manage_scheduled_obligation:
    'Pause, resume, update (amount/due time/action/recipient/cadence), draft now, settle/mark done, update expiry, or delete a scheduled payment, transaction reminder, bill, allowance, payroll, debt, or to-get item.',
  manage_bulk_payout_list:
    'Manage conversational multi-recipient payout list (add, set, update, remove, split, view, clear) with validation.',
  execute_bulk_transfer:
    'Pay multiple recipients (inline, split, or active list) in 1 atomic Sui PTB (ZK within cap/allowlist; auto-Passkey above cap).',
  prepare_passkey_bulk_transfer:
    'Prepare 1 uncapped Passkey batch PTB paying up to 150 recipients in a single tap.',
  execute_atomic_ptb:
    'Chain 2..100+ Sui Move actions (transfers, swaps, limit orders, predictions, NFTs) into 1 atomic PTB.',
  prepare_passkey_direct_send:
    'Prepare uncapped Passkey Owner Direct Send (owner_withdraw_v2) for any asset/amount.',
  resolve_transfer_recipient:
    'Verify @user, .iwallet.sui, external .sui, 0x address, or saved contact before sending.',
  find_platform_names:
    'List or fuzzy-search verified @username (<name>.iwallet.sui) handles.',
  add_allowlisted_address:
    'Add, remove, or list cap-exempt Trusted Allowlist addresses on IIdentityV2.',
  prepare_policy_budget_update:
    'Prepare a Passkey-signed on-chain spending budget cap update (SUI or ANY token like LOFI, USDC, DEEP, WAL) right in chat/voice, or inspect current spending limits (action="status").',
  get_iwallet_onchain_history:
    'Fetch numbered on-chain transaction history for self or any @user / .iwallet.sui.',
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
    '[DeepBook CLOB ONLY] Simulate a DeepBook V3 orderbook quote when user explicitly asks for DeepBook. For general/long-tail/blended quotes ALWAYS use get_best_swap_quote.',
  get_deepbook_orderbook:
    'Inspect DeepBook V3 Level-2 orderbook bids/asks, spread, tickSize, and lotSize for any Testnet pool.',
  get_deepbook_orders:
    'Check your DeepBook V3 BalanceManager balances and open limit orders on Sui Testnet.',
  swap_on_deepbook:
    '[DeepBook CLOB ONLY] Execute a swap exclusively on DeepBook V3 CLOB. For everyday swaps, long-tail tokens, or best blended execution ALWAYS use execute_spot_swap.',
  place_deepbook_limit_order:
    'Place a BUY/SELL limit order on DeepBook V3 Testnet via your vault BalanceManager funded from IIdentityV2 with Groth16 ZK proof.',
  cancel_deepbook_orders:
    'Cancel one or all open DeepBook V3 orders in a pool and sweep settled funds back to IIdentityV2.',
  withdraw_deepbook_manager:
    'Settle DeepBook V3 orders and sweep available BalanceManager funds back into IIdentityV2.',
  resolve_token_metadata:
    'Resolve any Sui token symbol or Move Coin<T> type tag via Sui gRPC + DexScreener.',
  get_best_swap_quote:
    'Race live quotes across Cetus, Aftermath, 7K, Bluefin, DeepBook V3 + blended split (default quote tool).',
  execute_spot_swap:
    'Default spot swap: races Cetus, Aftermath, 7K, Bluefin, DeepBook V3 + blended split and executes atomically.',
  quote_cetus_swap:
    'Live spot quote exclusively via Cetus Aggregator V3.',
  swap_on_cetus:
    'Execute spot swap exclusively via Cetus (only if user names Cetus).',
  quote_aftermath_swap:
    'Live spot quote exclusively via Aftermath Router.',
  swap_on_aftermath:
    'Execute spot swap exclusively via Aftermath (only if user names Aftermath).',
  quote_7k_swap:
    'Live spot quote exclusively via 7K Meta-Aggregator.',
  swap_on_7k:
    'Execute spot swap exclusively via 7K (only if user names 7K).',
  quote_bluefin_swap:
    'Live spot quote exclusively via Bluefin Spot CLMM.',
  swap_on_bluefin:
    'Execute spot swap exclusively via Bluefin (only if user names Bluefin).',
  place_limit_order:
    'Place BUY/SELL limit order on DeepBook V3 CLOB from IIdentityV2.',
  get_funding_rates:
    'Read live perp funding rates, mark prices, and leverage limits across Sui (Bluefin & Aftermath) and Stellar (Stellar USDC & XLM Perps).',
  get_perp_positions:
    'Inspect open perp positions and margin health across Sui and Stellar.',
  open_perp_position:
    'Open risk-guarded LONG/SHORT perp position on Sui (Bluefin / Aftermath) or Stellar (Stellar Perps).',
  close_perp_position:
    'Close or reduce an open perp position and settle PnL into IIdentityV2.',
  manage_margin:
    'Add or withdraw margin collateral for an active perp position.',
  list_yield_opportunities:
    'List ranked Sui yield vaults, CLMM/DLMM pools, and afSUI LST across STEAMM/Turbos/Kriya/FlowX.',
  provide_liquidity:
    'Deploy paired tokens from IIdentityV2 into a Sui CLMM/DLMM pool.',
  enter_yield_vault:
    'Deposit single-sided capital from IIdentityV2 into a Sui yield vault.',
  stake_lst:
    'Liquid stake SUI from IIdentityV2 for afSUI or haSUI.',
  claim_rewards:
    'Claim LP fees, gauge emissions, or vault rewards into IIdentityV2.',
  get_autopilot_status:
    'Inspect active Autopilot stake/APY/scan or render AutopilotCockpit proposal for capital/daily-target asks.',
  start_autopilot_session:
    'Stake USD into Autopilot: parks idle funds in Safe Harbor APY and monitors liquid Sui pairs.',
  run_autopilot_scan:
    'Run immediate Autopilot CIO regime, micro-margin watchlist scan, and yield/risk check.',
  pause_autopilot_to_yield:
    'Pause trading and park 100% of Autopilot funds in Safe Harbor yield (action="resume" to resume).',
  recall_autopilot_session:
    'Owner kill switch: close Autopilot positions and recall 100% of funds to IIdentityV2.',
  list_prediction_markets:
    'Scan & grade live bets across Sports, Stocks, Tech, Meme, Trending, Crypto & Politics (S/A/B/C/D grade, risk, chances, Half-Kelly).',
  analyze_prediction_market:
    '[Live Bets ONLY] Deep risk, implied chances, 6-factor grade, Kelly sizing & context-matched ECharts chart for an active bet. NEVER call for general breaking-news or exploit headlines — use monitor_sui_market, predict_market_outlook, and get_agent_wallet_assets instead.',
  place_polymarket_bet:
    'Place a live bet paid right away from the user balance, transparently calculating iWallet platform fee and opening 1-tap bet confirmation.',
  get_market_odds:
    'Inspect odds and estimated shares out for a Sui prediction market.',
  get_my_prediction_positions:
    'Inspect active and redeemable prediction OutcomePositions.',
  create_prediction_market:
    'Create a Sui prediction market with 2-8 outcomes.',
  buy_outcome_shares:
    'Buy prediction outcome shares with SUI from IIdentityV2 via ZK proof.',
  redeem_winnings:
    'Redeem winning prediction OutcomePosition into IIdentityV2.',
  list_nft_templates:
    'List 6 built-in Move 2024 NFT templates and compiler status.',
  browse_nft_art_styles:
    'Open interactive DiceBear v11.x NFT Art Studio (69 styles, animations, custom image upload) before launch/mint.',
  preview_nft_contract:
    'Dry-run compile a custom Move 2024 NFT contract from template + fields.',
  launch_nft_collection:
    'Publish Move 2024 NFT collection with Display V2, TransferPolicy royalties, Kiosk lock, mintPhases, and artwork.',
  execute_nft_action:
    'Run NFT lifecycle action (check_in, redeem, renew, upgrade_tier, award_points, custom_fields) in-place.',
  mint_nft:
    'Mint 1-10 NFTs from owned or open community collection into minter Sui Kiosk.',
  update_nft_collection:
    'Update owned collection price, supply, royalty, mintPhases, metadataMode, blindReveal, policy, or artwork.',
  check_mint_eligibility:
    'Check drop eligibility, active mint phases, cheapest price, countdown, stats, and render Drop Spotlight.',
  reveal_nft_collection:
    'Creator-only batch reveal for blind/mystery NFT collection.',
  manage_my_kiosk:
    'Inspect personal Sui Kiosk (profits, owned/synced NFTs, launched collections).',
  browse_nft_marketplace:
    'Browse open community NFT drops and active platform + external Sui Kiosk listings.',
  discover_external_sui_nfts:
    'Scan Sui network for verified external Kiosk/TradePort listings and TransferPolicy rules.',
  lock_or_place_nft_in_kiosk:
    'Lock, place, or take an owned NFT in personal Sui Kiosk.',
  manipulate_nft:
    'Mutate NFT metadata/traits, attach/detach DOF accessories, or freeze metadata.',
  list_nft_in_kiosk:
    'List/reprice owned NFT in Sui Kiosk or create exclusive PurchaseCap offer.',
  delist_nft_from_kiosk:
    'Delist an active NFT listing from Sui Kiosk.',
  purchase_kiosk_nft:
    'Buy listed Kiosk NFT from IIdentityV2 via ZK proof with automatic royalty/lock settlement.',
  withdraw_kiosk_profits:
    'Withdraw Kiosk sales profits and creator royalties into IIdentityV2.',
  transfer_nft:
    'Transfer unlocked owned NFT to @user, .iwallet.sui, external .sui, or 0x address.',
  burn_nft:
    'Permanently burn unlocked owned NFT and reclaim storage rebate.',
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
  stellar_get_zk_vault:
    'Inspect the user isolated Stellar Soroban BN254 Groth16 ZK Vault (XLM SAC & USDC SAC balances, CoinGecko USD valuation, per-tx/daily spend caps, pause status, verified ZK proof count, and Stellar Expert links).',
  stellar_get_history:
    'Fetch recent Stellar Horizon transactions and Soroban vault events with clickable Stellar Expert links.',
  stellar_prepare_zk_transfer:
    'Pre-validate & prepare a zero-gas non-custodial Stellar transfer (XLM, USDC, or SEP-41 SAC) to @username (e.g. @david), G..., or C...; on Mainnet, if Stellar ZK Vault is unactivated or underfunded, automatically bridges Sui USDC/SUI via NEAR Intents into the user Stellar ZK Vault and delivers to the destination vault.',
  stellar_coingecko_market:
    'Fetch live CoinGecko price, 24h/7d/30d performance, market cap, volume, and ATH for Stellar Lumens (XLM) or Stellar ecosystem tokens.',
  stellar_testnet_faucet:
    'Top up the user isolated Stellar Testnet ZK Vault (C...) with Testnet XLM from the Friendbot-funded relayer.',
  stellar_manage_alerts:
    'Inspect or configure Stellar Always Watching monitors: pool scout rules, watched Stellar tokens (XLM, USDC, AQUA, SHX, VELO), spike threshold, pause/resume watchers, Discord/Telegram alert channels, or run a live pool scout / spike check.',
  near_intents_list_tokens:
    'List supported NEAR Intents 1Click cross-chain tokens & chains (230+ assets across 39+ chains including Sui, Stellar, Solana, Base, ETH, ARB, BTC, NEAR).',
  near_intents_quote_swap:
    'Fetch a live dry cross-chain swap quote via NEAR Intents 1Click (supports EXACT_INPUT and EXACT_OUTPUT across Sui, Stellar, Solana, ETH, Base, BTC, NEAR) with USD amounts, ETA, and Stellar trustline checks.',
  near_intents_prepare_swap:
    'Lock & prepare a live NEAR Intents 1Click cross-chain swap or transfer (or same-chain Stellar SDEX swap) across Sui, Stellar, Solana, and 39+ chains. Automatically covers Sui SUI/USDC shortfalls in ONE atomic Sui PTB from held vault tokens (LOFI, USDC, DEEP, etc. — pass fundingAsset when user specifies a token like LOFI). Only call once the user has stated a specific amount and destination vault.',
  near_intents_swap_status:
    'Check real-time NEAR Intents cross-chain swap settlement status and origin/destination block explorer links.',
  naira_onramp_quote:
    'Fetch live Linq ₦ Naira rate and progressive iWallet fee (0.10% -> 0.01%) for depositing Naira into the user Sui Vault (USDC) or Stellar Vault (USDC/XLM).',
  naira_onramp_create:
    'Generate a live one-time Nigerian NUBAN virtual bank account via Linq to deposit ₦ Naira directly into the user Sui Vault (USDC) or Stellar Vault (USDC/XLM). Supports amountNgn or amountCrypto.',
  naira_onramp_status:
    'Check live settlement status of a Linq ₦ Naira bank transfer order or list the user recent Naira onramp deposits.',
  naira_offramp_quote:
    'Fetch live Linq ₦ Naira cash-out rate and progressive iWallet fee (0.10% -> 0.01%) for cashing out Sui USDC, Stellar USDC, or native Stellar XLM to any Nigerian bank.',
  naira_offramp_create:
    'Autonomously cash out crypto from the user Sui and/or Stellar vault (auto-aggregating across both vaults via NEAR Intents if split) straight into a Nigerian bank via Linq. NEVER ask the user for their name or ask them to make a manual transfer — only amount, bank name, and 10-digit NUBAN are needed.',
  naira_offramp_status:
    'Check live payout status (`GET /b2b/status`) for a Linq ₦ Naira bank cash-out order or list the user recent Naira offramp payouts.',
  vtu_list_catalog:
    'List cached data plans (MTN/Airtel/Glo/9mobile), Cable TV bouquets (DStv/GOtv/StarTimes), DisCos, or ePINs.',
  vtu_verify_customer:
    'Verify electricity meter number, Cable TV smartcard/IUC, or betting user ID before payment.',
  vtu_buy_airtime:
    'Buy instant Nigerian airtime (MTN/Airtel/Glo/9mobile; carrier auto-inferred from phone prefix).',
  vtu_buy_data:
    'Buy a Nigerian mobile data bundle using exact planCode or natural planQuery (e.g. "1gb sme").',
  vtu_pay_utility_bill:
    'Pay Electricity (returns prepaid token), Cable TV (DStv/GOtv/StarTimes), Betting wallet, or ePINs (WAEC/NECO/JAMB).',
  vtu_transaction_status:
    'Requery bill payment status/electricity token/ePINs by reference or list recent bill orders.',
  vtu_wallet_balance:
    'Check live NGN bill payment float balance.',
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
    hasActiveBulkPayoutDraft?: boolean;
  }
): Set<TurnDomain> {
  const domains = new Set<TurnDomain>();
  const text = normalizeCrossChainUtterance(String(userInput || '').trim());

  if (opts?.hasPendingConfirmation) {
    domains.add('transfer');
  }
  if (opts?.hasActiveHistoryPanel) {
    domains.add('history');
  }
  if (opts?.hasActiveBulkPayoutDraft) {
    domains.add('bulk_transfer');
  }

  const scanText = (sample: string) => {
    for (const [domain, regex] of Object.entries(DOMAIN_PATTERNS) as Array<[TurnDomain, RegExp]>) {
      if (regex.test(sample)) {
        domains.add(domain);
      }
    }
    if (STELLAR_STRKEY_ADDRESS_RE.test(sample)) {
      domains.add('stellar_rail');
    }
    // Auto-mount bulk_transfer whenever 2+ distinct transfer targets appear in one utterance
    const targetMatches = sample.match(
      /(?:@[a-z0-9_-]{2,}|\b[a-z0-9-]{2,}\.(?:iwallet\.)?sui\b|\b0x[a-f0-9]{16,64}\b)/gi
    );
    if (targetMatches && new Set(targetMatches.map((m) => m.toLowerCase())).size >= 2) {
      domains.add('bulk_transfer');
    }
  };

  scanText(text);

  // News headline impact prompts ("Analyze how this headline impacts the market and my trades: ...")
  // benefit from checking live wallet holdings alongside market pulse & forecast.
  if (/\b(?:headline|breaking\s+news)\b/i.test(text) && /\b(?:my\s+trades?|my\s+positions?|my\s+portfolio)\b/i.test(text)) {
    domains.add('wallet_balance');
    domains.add('market_intel');
    domains.add('market_forecast');
  }

  // Exploratory platform shopping/discovery queries ("I can buy on the plat form",
  // "what can I buy on the platform", "what's for sale") need NFT marketplace,
  // spot/DeepBook pools, and market pulse read tools simultaneously.
  if (isPlatformBuyDiscoveryQuery(text)) {
    domains.add('nft');
    domains.add('deepbook_trade');
    domains.add('market_intel');
    domains.add('launchpad_curve');
  }

  // For terse follow-ups ("what about USDC?", "do 2 SUI instead", "and @david?") OR
  // confirmation/approval follow-ups ("Yeah confirm", "share a widget to confirm the transaction"),
  // inherit domains from recent turns so multi-turn swap/transfer tools remain mounted.
  const isFollowupOrConfirm =
    text.length <= 64 ||
      /\b(?:confirm(?:ed|ation)?|approve[ds]?|proceed|go\s+ahead|execute|do\s+it|send\s+it|widget|click\s+to\s+confirm|that(?:'s|\s+is)\s+(?:right|correct|the\s+(?:right|correct|current)\s+(?:recipient|recipe))|(?:that|this|the|my)\s+(?:token|coin|asset)|same\s+(?:token|amount)|swap\s+it|convert\s+it)\b/i.test(
        text
      );
  if (isFollowupOrConfirm && Array.isArray(recentHistory) && recentHistory.length > 0) {
    const tail = recentHistory
      .slice(-6)
      .map((m) => m.content || '')
      .join(' ');
    scanText(tail);
  }

  // Context-engineering isolation:
  // Detect whether the CURRENT turn explicitly requests NEAR Intents / cross-chain swapping vs
  // a standalone Stellar or Sui transfer so stale "NEAR Intents" or chart mentions in earlier
  // conversation turns NEVER hijack a brand-new `send 1 xlm to @test2` command.
  const textWithoutPlatformHandles = text.replace(/\b[a-z0-9-]+\.iwallet\.sui\b/gi, '');
  const hasExplicitSuiCue = SUI_RAIL_EXPLICIT_RE.test(textWithoutPlatformHandles);
  const hasExplicitStellarCue =
    DOMAIN_PATTERNS.stellar_rail.test(text) || STELLAR_STRKEY_ADDRESS_RE.test(text);
  const currentTurnMentionedSwapChains = CROSS_CHAIN_SWAP_VERB_RE.test(text)
    ? detectMentionedChainsForCrossChainSwap(text)
    : new Set<string>();
  const currentTurnIsStellarSdexSwap =
    hasExplicitStellarCue &&
    !hasExplicitSuiCue &&
    CROSS_CHAIN_SWAP_VERB_RE.test(text) &&
    !/\b(?:send|transfer|pay|tip|wire|withdraw)\b/i.test(text);
  const isSendVerb = /\b(?:send|transfer|pay|tip|wire|withdraw)\b/i.test(text);
  const groundedCrossChain = groundCrossChainIntent(text);
  const isCrossChainMultiRailSend =
    Boolean(groundedCrossChain) || hasCrossChainEquivalentSendCue(text);
  const currentTurnIsExplicitStellarSend =
    hasExplicitStellarCue &&
    !isCrossChainMultiRailSend &&
    !DOMAIN_PATTERNS.near_intents.test(text) &&
    !CROSS_CHAIN_SWAP_VERB_RE.test(text) &&
    isSendVerb &&
    /(?:(?<![a-z])xlm\b|\bx\s+l\s+m\b|\blumens?\b|\b[GC][A-Z2-7]{55}\b)/i.test(text);
  const isCrossChainClarificationReply = isCrossChainClarificationFollowup(text, recentHistory);
  const isBareStellarAddressFollowupToSwap =
    /^\s*[GC][A-Z2-7]{55}\s*$/.test(text) &&
    Array.isArray(recentHistory) &&
    recentHistory
      .slice(-6)
      .some((m) =>
        /\b(?:swap|swapping|convert|converting|bridge|bridging|near\s*intents?|lofi|sui|usdc|deep|wal|cetus)\b/i.test(
          String(m?.content || '')
        )
      );
  const currentTurnExplicitNearIntents =
    DOMAIN_PATTERNS.near_intents.test(text) ||
    currentTurnMentionedSwapChains.size >= 2 ||
    currentTurnIsStellarSdexSwap ||
    isCrossChainMultiRailSend ||
    isCrossChainClarificationReply ||
    isBareStellarAddressFollowupToSwap;
  const currentTurnIsStandaloneStellar =
    (hasExplicitStellarCue && !hasExplicitSuiCue && !currentTurnExplicitNearIntents) ||
    currentTurnIsExplicitStellarSend;
  const currentTurnIsStandaloneSui =
    hasExplicitSuiCue && !hasExplicitStellarCue && !currentTurnExplicitNearIntents;

  // (a) Global / cross-chain CoinGecko MCP queries route cleanly to `market_intel` (coingecko_mcp_execute)
  const isGlobalCoinGeckoQuery = GLOBAL_COINGECKO_MCP_RE.test(text);
  if (isGlobalCoinGeckoQuery) {
    domains.add('market_intel');
  }

  // (c) When a turn explicitly targets Stellar / XLM / Soroban without naming Sui assets
  // (or explicitly sends XLM even while referencing Sui funding), isolate cleanly to `stellar_rail`.
  if (domains.has('stellar_rail') && (!hasExplicitSuiCue || currentTurnIsExplicitStellarSend)) {
    domains.delete('sui_guard');
    for (const suiDomain of SUI_ONLY_DOMAINS) {
      domains.delete(suiDomain);
    }
    if (currentTurnIsStandaloneStellar) {
      domains.delete('near_intents');
      if (!DOMAIN_PATTERNS.chart_viz.test(text)) {
        domains.delete('chart_viz');
      }
    }
  }

  // (c2) When a turn explicitly targets Sui without naming Stellar or cross-chain bridging on THIS turn,
  // prune stale `near_intents` and `stellar_rail` domains inherited from earlier turns.
  if (currentTurnIsStandaloneSui) {
    domains.delete('near_intents');
    domains.delete('stellar_rail');
  }

  // (d) Cross-chain NEAR Intents swaps
  const isCrossChainNearIntentsSwap =
    currentTurnExplicitNearIntents ||
    (domains.has('near_intents') &&
      !currentTurnIsStandaloneStellar &&
      !currentTurnIsStandaloneSui);
  if (isCrossChainNearIntentsSwap) {
    const hadExplicitMemoryWrite =
      domains.has('memory_persona') &&
      /\b(?:remember|forget|save\s+(?:this|that|my)|update\s+my\s+voice)\b/i.test(text);
    domains.clear();
    domains.add('near_intents');
    if (hadExplicitMemoryWrite) {
      domains.add('memory_persona');
    }
    if (DOMAIN_PATTERNS.chart_viz.test(text)) {
      domains.add('chart_viz');
    }
  }

  // (e) Dedicated Onramp Agent (`naira_onramp`) vs Offramp Agent (`naira_offramp`) isolation:
  // Keeps inbound NUBAN bank deposits cleanly separated from outbound crypto-to-bank cash-outs,
  // including terse follow-ups ("name of the bank opay", "opay", "10 USDC to Sui", "5,000 naira to Sui")
  // and live status checks ("what's the update?").
  const isTxStatusFollowup =
    /\b(?:update|status|sta\s*tus|confirmed|landed|arrived|still\s+in\s+progress|gone\s+through)\b/i.test(
      text
    );
  const recentTailText = Array.isArray(recentHistory)
    ? recentHistory
        .slice(-10)
        .map((m) => String(m?.content || ''))
        .join(' ')
    : '';
  const recentMentionsOfframp =
    isTxStatusFollowup &&
    /\b(?:off[- ]?ramp|cash\s*out|bank\s+payout|opay|palmpay|kuda|moniepoint|gtbank|uba|withdraw(?:al)?\s+to\s+bank)\b/i.test(
      recentTailText
    );
  const recentMentionsOnramp =
    isTxStatusFollowup &&
    !recentMentionsOfframp &&
    /\b(?:on[- ]?ramp|virtual\s+(?:bank\s+)?account|nuban|bank\s+deposit|fund\s+with\s+naira)\b/i.test(
      recentTailText
    );

  // Detect when the immediately preceding assistant turn asked an onramp clarification
  // (e.g. "How much Naira would you like to deposit, and should it go into your Sui or Stellar vault?")
  // so answers like "10 USDC to Sui" or "5000 naira into my Sui vault" stay cleanly on `naira_onramp`
  // instead of being misrouted to `deepbook_trade` or dropped when > 64 chars.
  const prevHistory = Array.isArray(recentHistory) ? recentHistory.slice(-10) : [];
  const lastHistTurn =
    prevHistory.length > 0 &&
    prevHistory[prevHistory.length - 1]?.role === 'user' &&
    String(prevHistory[prevHistory.length - 1]?.content || '').trim().toLowerCase() ===
      text.toLowerCase()
      ? prevHistory[prevHistory.length - 2]
      : prevHistory[prevHistory.length - 1];
  const lastAssistantText =
    lastHistTurn?.role === 'assistant' ? String(lastHistTurn.content || '').trim() : '';
  const isPendingOnrampClarification =
    Boolean(lastAssistantText) &&
    (lastAssistantText.includes('?') ||
      /\b(?:how\s+much|which\s+vault|would\s+you\s+like|prefer|please\s+specify)\b/i.test(
        lastAssistantText
      )) &&
    /\b(?:on[- ]?ramp|naira|ngn|₦|nuban|bank\s+(?:transfer|deposit)|virtual\s+(?:bank\s+)?account)\b/i.test(
      lastAssistantText
    ) &&
    !/\b(?:off[- ]?ramp|cash\s*out|bank\s+payout|withdraw(?:al)?\s+to\s+bank|transfer\s+exactly\s+₦)\b/i.test(
      lastAssistantText
    );
  const looksLikeOnrampAnswer =
    isPendingOnrampClarification &&
    !/^\s*(?:no|nope|nah|cancel|stop|never\s*mind|forget\s+it|scratch\s+that)\b/i.test(text) &&
    !/\b(?:swap(?:ping)?|limit\s+order|order\s*book|deepbook|cetus|perps?|polymarket|predict|forecast|chart|balance|balances|history)\b/i.test(
      text
    ) &&
    (/\d/.test(text) ||
      /\b(?:sui|stellar|xlm|lumens?|usdc|naira|ngn|dollars?|usd|vault|wallet|thousand|hundred)\b/i.test(
        text
      ) ||
      /@[a-z0-9_-]{2,}/i.test(text));

  const explicitOfframpNow = DOMAIN_PATTERNS.naira_offramp.test(text);
  const explicitOnrampNow = DOMAIN_PATTERNS.naira_onramp.test(text);

  const nonNairaPivot =
    DOMAIN_PATTERNS.nft.test(text) ||
    (!looksLikeOnrampAnswer && DOMAIN_PATTERNS.deepbook_trade.test(text)) ||
    DOMAIN_PATTERNS.launchpad_curve.test(text) ||
    DOMAIN_PATTERNS.yield_autopilot.test(text);

  if (explicitOfframpNow && !explicitOnrampNow) {
    domains.clear();
    domains.add('naira_offramp');
  } else if (explicitOnrampNow && !explicitOfframpNow) {
    domains.clear();
    domains.add('naira_onramp');
  } else if (explicitOfframpNow) {
    domains.clear();
    domains.add('naira_offramp');
  } else if (looksLikeOnrampAnswer || recentMentionsOnramp) {
    domains.clear();
    domains.add('naira_onramp');
  } else if (recentMentionsOfframp) {
    domains.clear();
    domains.add('naira_offramp');
  } else if (domains.has('naira_offramp') && isFollowupOrConfirm && !nonNairaPivot) {
    domains.clear();
    domains.add('naira_offramp');
  } else if (domains.has('naira_onramp') && isFollowupOrConfirm && !nonNairaPivot) {
    domains.clear();
    domains.add('naira_onramp');
  }

  // (f0) Dedicated Bill Payment Agent (`bill_payment` via VTU.ng) isolation:
  // Airtime, Nigerian mobile data, DisCo electricity meters/tokens, DStv/GOtv/StarTimes,
  // Nigerian sportsbook wallet top-ups (Bet9ja/SportyBet/1xBet), and WAEC/NECO/JAMB ePINs
  // stay strictly isolated on `bill_payment` (unless explicitly scheduled for a future/recurring date).
  const explicitBillPayNow =
    DOMAIN_PATTERNS.bill_payment.test(text) &&
    !/\bpolymarket\b/i.test(text) &&
    !/\b(?:every\s+(?:day|week|month)|tomorrow|next\s+(?:week|month)|remind\s+me|schedule[ds]?)\b/i.test(
      text
    );
  const recentMentionsBillPay =
    isFollowupOrConfirm &&
    /\b(?:vtu\.ng|airtime|mtn|airtel|glo|9mobile|ikedc|ekedc|aedc|ibedc|eedc|phed|kedco|dstv|gotv|startimes|smartcard|iuc|prepaid\s+meter|meter\s+number|bet9ja|sportybet|waec|neco|jamb)\b/i.test(
      recentTailText
    );
  const nonBillPayPivot =
    DOMAIN_PATTERNS.nft.test(text) ||
    DOMAIN_PATTERNS.deepbook_trade.test(text) ||
    DOMAIN_PATTERNS.launchpad_curve.test(text) ||
    DOMAIN_PATTERNS.yield_autopilot.test(text) ||
    DOMAIN_PATTERNS.naira_onramp.test(text) ||
    DOMAIN_PATTERNS.naira_offramp.test(text) ||
    /\bpolymarket\b/i.test(text);

  if (explicitBillPayNow || (recentMentionsBillPay && !nonBillPayPivot)) {
    domains.clear();
    domains.add('bill_payment');
  }

  // (f) Dedicated Scheduled Payments Agent (`scheduled_payments`) isolation:
  // Any scheduling, recurring bill/allowance/payroll, future-dated transfer ("send 10 USDC to @david tomorrow"),
  // incoming-funds promise/debt/to-get reserve, or follow-up answering a scheduler clarification
  // routes strictly to the dedicated Scheduled Payments Agent (`scheduler`) — NEVER immediate `transfer`.
  const explicitScheduledNow =
    DOMAIN_PATTERNS.scheduled_payments.test(text) && !explicitBillPayNow;
  const recentMentionsScheduler =
    isFollowupOrConfirm &&
    /\b(?:schedule[ds]?|recurring|monthly\s+bill|weekly\s+bill|allowance|auto[- ]?draft|to[- ]?get|when\s+money\s+(?:enters|lands|drops)|scheduled\s+(?:payment|transaction)|transaction\s+reminder|payment\s+reminder|remind\s+you|due\s+date|when\s+should\s+(?:it|this\s+(?:payment|reminder|transaction))\s+(?:run|remind))\b/i.test(
      recentTailText
    );
  const explicitNonSchedulePivot =
    DOMAIN_PATTERNS.nft.test(text) ||
    DOMAIN_PATTERNS.deepbook_trade.test(text) ||
    DOMAIN_PATTERNS.launchpad_curve.test(text) ||
    DOMAIN_PATTERNS.yield_autopilot.test(text) ||
    DOMAIN_PATTERNS.naira_onramp.test(text) ||
    DOMAIN_PATTERNS.naira_offramp.test(text);

  if (
    explicitScheduledNow ||
    (recentMentionsScheduler && !explicitNonSchedulePivot && !/\b(?:send|pay)\s+.*\bnow\b/i.test(text))
  ) {
    const keepMemory =
      domains.has('memory_persona') &&
      /\b(?:remember|forget|save\s+(?:this|that)\s+fact)\b/i.test(text);
    const keepChart = DOMAIN_PATTERNS.chart_viz.test(text);
    domains.clear();
    domains.add('scheduled_payments');
    if (keepMemory) domains.add('memory_persona');
    if (keepChart) domains.add('chart_viz');
  }

  // (g) Spending Budget Cap (`policy_budget`) follow-up & isolation:
  // Catches direct spending-cap adjustments AND messy voice ASR follow-ups immediately after an
  // EXCEEDS_POLICY_BUDGET / POLICY_EXPIRED turn (e.g., "why don't you just update the token for me
  // then and I approve it"), isolating to `policy_budget` unless the same turn also requests a swap/send.
  const explicitBudgetNow = DOMAIN_PATTERNS.policy_budget.test(text);
  const lastAssistantMentionedBudget =
    Boolean(lastAssistantText) &&
    /\b(?:exceeds\b[^.?!]{0,45}\bbudget\s+cap|spending\s+(?:budget|limit|cap|policy)|fallback\s+budget\s+cap|policy\s+has\s+expired|set\s+a\s+dedicated\s+[a-z0-9$]{2,12}\s+spending\s+budget|unable\s+to\s+access\s+(?:the\s+)?passkey)\b/i.test(
      lastAssistantText
    );
  const looksLikeBudgetFollowup =
    lastAssistantMentionedBudget &&
    !/^\s*(?:no|nope|nah|cancel|stop|never\s*mind|forget\s+it|scratch\s+that)\b/i.test(text) &&
    (/\b(?:update|adjust|raise|increase|bump|lower|decrease|reduce|change|set|reset|renew|edit|fix|do\s+it|for\s+me|approve|prove|passkey|higher|more|cap|limit|budget|token|allow)\b/i.test(
      text
    ) ||
      /^\s*(?:to\s+)?[0-9][0-9,]*(?:\.[0-9]+)?(?:\s+\$?[a-z0-9]{2,12})?\s*[.!?]*\s*$/i.test(text));

  if (explicitBudgetNow || looksLikeBudgetFollowup) {
    const alsoRequestsExecution =
      /\b(?:swap(?:ping)?|convert(?:ing)?|exchange|send|transfer|pay|buy|sell|bridge)\b/i.test(
        text
      );
    const keepMemory =
      domains.has('memory_persona') &&
      /\b(?:remember|forget|save\s+(?:this|that)\s+fact)\b/i.test(text);
    if (!alsoRequestsExecution) {
      domains.clear();
    }
    domains.add('policy_budget');
    if (keepMemory) domains.add('memory_persona');
  }

  return domains;
}

/**
 * Deterministic capability selector for the dedicated Scheduled Payments Agent (`scheduler`).
 */
export function selectSchedulerSubIntentCapability(
  userInput?: string
): 'list_scheduled_obligations' | 'manage_scheduled_obligation' | 'create_scheduled_obligation' {
  const clean = String(userInput || '').trim();
  if (!clean) return 'list_scheduled_obligations';

  if (
    /\b(?:pause|resume|unpause|cancel|delete|remove|stop|settle|mark\s+(?:as\s+)?(?:paid|settled|done|completed)|draft\s+now|update\s+(?:the\s+)?(?:expiry|expiration|schedule|reminder|bill|payment|amount|due\s+date)|change\s+(?:the\s+)?(?:expiry|expiration|schedule|reminder|bill|payment|amount|due\s+date)|edit\s+(?:my\s+|the\s+)?(?:schedule|reminder|bill|payment|allowance|promise|debt|to[- ]?get)|reschedule|extend\s+(?:my\s+|the\s+)?(?:schedule|reminder|bill|expiry))\b/i.test(
      clean
    )
  ) {
    return 'manage_scheduled_obligation';
  }

  const isCreateIntent =
    /\b(?:schedule|set\s+up|set\s+(?:a\s+|an\s+)?reminder|create|add|new|remind\s+me\s+to|don'?t\s+let\s+me\s+forget\s+to|so\s+i\s+don'?t\s+forget\s+to|help\s+me\s+remember\s+to|save|earmark|owe\s+@?[a-z0-9_-]+|put\s+.+\s+on\s+my\s+to[- ]?get)\b/i.test(
      clean
    ) ||
    /\b(?:send|transfer|pay|tip|wire|swap|convert|bridge|buy|sell|stake|unstake|claim|withdraw|cash\s*out|off[- ]?ramp|on[- ]?ramp|deposit|fund|mint|close|repay)\b[^.?!]{0,90}\b(?:tomorrow|tonight|next\s+(?:week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)|every\s+(?:day|week|month|2\s+weeks|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)|on\s+the\s+\d{1,2}(?:st|nd|rd|th)|in\s+\d+(?:\.\d+)?\s*(?:minute|minutes|min|mins|hour|hours|hr|hrs|day|days|week|weeks|month|months)|when\s+money\s+(?:enters|drops|lands|comes\s+in))\b/i.test(
      clean
    );

  const isListIntent =
    /\b(?:show|list|view|check|what(?:'s|\s+is|\s+are)|see|get|open|pull\s+up|inspect|display|summary|how\s+much\s+(?:is\s+)?(?:drafted|reserved|scheduled))\b/i.test(
      clean
    ) && !isCreateIntent;

  if (isListIntent) return 'list_scheduled_obligations';
  return 'create_scheduled_obligation';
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

export function selectSuiGuardSubIntentTools(userInput?: string): readonly string[] {
  const clean = String(userInput || '').trim();
  if (!clean) {
    return [
      'sui_token_due_diligence',
      'sui_price_guard',
      'sui_why_moved',
      'sui_pool_scout',
      'sui_manage_alerts',
      'sui_treasury_audit',
      'sui_multisig_treasury',
    ];
  }
  const picked = new Set<string>();
  if (/\b(?:multisig|multi-sig|rebalance|proposal|tranche|twap|treasury\s+(?:policy|watcher|burn|runway))\b/i.test(clean)) {
    picked.add('sui_multisig_treasury');
  }
  if (/\b(?:treasury|wallet\s+audit|audit\s+(?:this\s+|my\s+|sui\s+)?(?:wallet|treasury))\b/i.test(clean) || (/\b0x[a-f0-9]{16,64}\b/i.test(clean) && !/\b::\b/.test(clean) && /\b(?:audit|treasury|runway|buffer)\b/i.test(clean))) {
    picked.add('sui_treasury_audit');
  }
  if (/\b(?:watch\s*list|watchers?|alert\s+rules|spike\s+alert|stop\s+(?:all\s+)?(?:sui\s+)?watchers?|pause\s+(?:all\s+)?(?:sui\s+)?watchers?|resume\s+(?:all\s+)?(?:sui\s+)?watchers?|add\s+.+\s+to\s+.*watch|remove\s+.+\s+from\s+.*watch)\b/i.test(clean)) {
    picked.add('sui_manage_alerts');
  }
  if (/\b(?:price\s*(?:sanity|guard)|guarded\s+swap|bad\s*quote|spread\s+tolerance|max\s+(?:price\s+|swap\s+)?(?:deviation|spread))\b/i.test(clean)) {
    picked.add('sui_price_guard');
  }
  if (/\b(?:why\s+(?:did|is|has)\s+.+\s+move|moved?|pump(?:ed|ing)?|dump(?:ed|ing)?|spike[ds]?)\b/i.test(clean) && !picked.has('sui_manage_alerts')) {
    picked.add('sui_why_moved');
  }
  if (/\b(?:pool\s*scout|scout\b|screen\s+(?:new\s+)?(?:sui\s+)?pools?|new\s+sui\s+pools?|wash[- ]?trad)\b/i.test(clean)) {
    picked.add('sui_pool_scout');
  }
  if (/\b(?:due\s*diligence|rug\s*(?:shield|risk|check)?|audit\b|security\s*flags?|holder\s+concentration|gt\s*score|comparables?)\b/i.test(clean) && !picked.has('sui_treasury_audit')) {
    picked.add('sui_token_due_diligence');
  }
  if (picked.size === 0) {
    return [
      'sui_token_due_diligence',
      'sui_price_guard',
      'sui_why_moved',
      'sui_pool_scout',
      'sui_manage_alerts',
      'sui_treasury_audit',
      'sui_multisig_treasury',
    ];
  }
  return Array.from(picked);
}

export function selectBillPaymentSubIntentTools(userInput?: string): readonly string[] {
  const clean = String(userInput || '').trim();
  if (!clean) {
    return [
      'vtu_list_catalog',
      'vtu_verify_customer',
      'vtu_buy_airtime',
      'vtu_buy_data',
      'vtu_pay_utility_bill',
      'vtu_transaction_status',
      'vtu_wallet_balance',
    ];
  }
  const picked = new Set<string>();
  if (/\bvtu(?:\.ng)?\s+(?:wallet\s+)?balance\b/i.test(clean)) {
    picked.add('vtu_wallet_balance');
  }
  if (/\b(?:status|requery|track|receipt|history|vtu-(?:air|dat|pwr|tv|bet|pin)-)\b/i.test(clean)) {
    picked.add('vtu_transaction_status');
  }
  if (/\b(?:list|show|available|plans?|packages?|bouquets?|discos?|prices?)\b/i.test(clean)) {
    picked.add('vtu_list_catalog');
  }
  if (/\b(?:verify|validate|check|confirm|lookup|look\s+up)\b/i.test(clean) && /\b(?:meter|smartcard|iuc|ikedc|ekedc|aedc|ibedc|eedc|phed|kedco|kaedco|jed|yedc|bedc|dstv|gotv|startimes|bet9ja|sportybet|1xbet|betking|betway|msport)\b/i.test(clean)) {
    picked.add('vtu_verify_customer');
  }
  if (/\b(?:airtime|recharge|credit)\b/i.test(clean) && !/\b(?:data|pins?|waec|neco|jamb)\b/i.test(clean)) {
    picked.add('vtu_buy_airtime');
  }
  if (/\b(?:data|\d+(?:\.\d+)?\s*(?:gb|mb)|sme|corporate\s+gifting)\b/i.test(clean)) {
    picked.add('vtu_buy_data');
    picked.add('vtu_list_catalog');
  }
  if (/\b(?:ikedc|ekedc|aedc|ibedc|eedc|phed|kedco|kaedco|jed|yedc|bedc|electric|electricity|nepa|phcn|meter|dstv|gotv|startimes|showmax|smartcard|iuc|bet9ja|sportybet|1xbet|betking|betway|msport|nairabet|waec|neco|jamb|epin|e-pin)\b/i.test(clean)) {
    picked.add('vtu_pay_utility_bill');
    picked.add('vtu_verify_customer');
    if (/\b(?:dstv|gotv|startimes|showmax|epin|waec|neco|jamb)\b/i.test(clean)) {
      picked.add('vtu_list_catalog');
    }
  }
  if (picked.size === 0) {
    return [
      'vtu_list_catalog',
      'vtu_verify_customer',
      'vtu_buy_airtime',
      'vtu_buy_data',
      'vtu_pay_utility_bill',
      'vtu_transaction_status',
    ];
  }
  return Array.from(picked);
}

export function selectStellarSubIntentTools(userInput?: string): readonly string[] {
  const clean = String(userInput || '').trim();
  if (!clean) {
    return [
      'stellar_get_zk_vault',
      'stellar_get_history',
      'stellar_prepare_zk_transfer',
      'stellar_coingecko_market',
      'stellar_testnet_faucet',
      'stellar_manage_alerts',
    ];
  }
  const picked = new Set<string>();
  if (
    /\b(?:watch\s*list|watchers?|always\s+watching|pool\s*scout|scout\s+(?:stellar\s+)?pools?|alert\s+(?:rules|thresholds?|channels?)|spike\s+alert|telegram|discord|webhook|watch\s+[a-z0-9$]+|unwatch|stop\s+(?:all\s+)?(?:stellar\s+)?watchers?|pause\s+(?:all\s+)?(?:stellar\s+)?watchers?|resume\s+(?:all\s+)?(?:stellar\s+)?watchers?|add\s+.+\s+to\s+.*watch|remove\s+.+\s+from\s+.*watch)\b/i.test(
      clean
    )
  ) {
    picked.add('stellar_manage_alerts');
  }
  if (
    /\b(?:faucet|friendbot|fund\s+(?:my\s+)?stellar|top\s*up\s+(?:my\s+)?stellar|get\s+(?:some\s+)?testnet\s+xlm|airdrop\s+xlm)\b/i.test(
      clean
    )
  ) {
    picked.add('stellar_testnet_faucet');
  }
  if (
    /\b(?:send|transfer|pay|tip|wire|withdraw)\b/i.test(clean) &&
    !/\b(?:history|transactions?|receipts?)\b/i.test(clean)
  ) {
    picked.add('stellar_prepare_zk_transfer');
    picked.add('stellar_get_zk_vault');
  }
  if (/\b(?:history|transactions?|txs?|activity|recent|receipts?|ledger|events?)\b/i.test(clean)) {
    picked.add('stellar_get_history');
  }
  if (
    /\b(?:price|worth|market\s*cap|volume|24h|7d|30d|ath|coingecko|how\s+much\s+is\s+(?:\d+(?:\.\d+)?\s+)?xlm|xlm\s+(?:price|market|rate|chart)|stellar\s+(?:price|market)|why\s+(?:did|is|has)\s+.+\s+move)\b/i.test(
      clean
    )
  ) {
    picked.add('stellar_coingecko_market');
  }
  if (
    /\b(?:balance|balances|vault|holdings?|address|deposit|cap|limit|limits|paused|status|zk\s*proof|how\s+much\s+(?:xlm|usdc|stellar)\s+do\s+i\s+have)\b/i.test(
      clean
    ) &&
    !picked.has('stellar_manage_alerts')
  ) {
    picked.add('stellar_get_zk_vault');
  }
  if (DOMAIN_PATTERNS.chart_viz.test(clean)) {
    picked.add('render_data_visualization');
  }
  if (picked.size === 0) {
    return [
      'stellar_get_zk_vault',
      'stellar_coingecko_market',
      'stellar_get_history',
      'stellar_prepare_zk_transfer',
      'stellar_manage_alerts',
    ];
  }
  return Array.from(picked);
}

/**
 * 2. Intent-Scoped Canonical Tool Router.
 * Selects only the non-overlapping canonical tools needed for `domains` and projects
 * compact tool & parameter descriptions for OpenAI, eliminating ~75-85% of schema bloat.
 */
export function selectScopedToolsForTurn(
  allOpenAITools: OpenAI.Chat.ChatCompletionTool[],
  domains: ReadonlySet<TurnDomain>,
  userInput?: string,
  recentHistory?: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>
): OpenAI.Chat.ChatCompletionTool[] {
  if (!Array.isArray(allOpenAITools) || allOpenAITools.length === 0) {
    return [];
  }

  const isStellarOnlyTurn =
    domains.has('stellar_rail') &&
    [...domains].every((d) => d === 'stellar_rail' || d === 'chart_viz');
  const isNearIntentsOnlyTurn =
    domains.has('near_intents') &&
    [...domains].every((d) => d === 'near_intents' || d === 'chart_viz');
  const desiredNames = new Set<string>();
  if (domains.size === 0) {
    for (const name of DEFAULT_CORE_CANONICAL_TOOLS) desiredNames.add(name);
  } else {
    for (const d of domains) {
      if (d === 'stellar_rail' && userInput) {
        for (const name of selectStellarSubIntentTools(userInput)) {
          desiredNames.add(name);
        }
      } else if (d === 'near_intents' && userInput) {
        for (const name of selectNearIntentsSubIntentTools(userInput, recentHistory)) {
          desiredNames.add(name);
        }
      } else if (d === 'sui_guard' && userInput) {
        for (const name of selectSuiGuardSubIntentTools(userInput)) {
          desiredNames.add(name);
        }
      } else if (d === 'chart_viz' && (isStellarOnlyTurn || isNearIntentsOnlyTurn)) {
        // Non-Sui chart turns get universal Apache ECharts 6 renderer (never Sui-only line chart)
        desiredNames.add('render_data_visualization');
      } else {
        for (const name of DOMAIN_CANONICAL_TOOLS[d]) {
          desiredNames.add(name);
        }
      }
    }
    // For cross-chain / global CoinGecko MCP queries (BTC, ETH, global dominance, trending on CoinGecko,
    // cross-L1 comparisons), strip Sui-DEX-only TA tools unless the user explicitly asked for Sui DEX TA/TVL
    // so the LLM never misroutes BTC/ETH/SOL onto tiny wrapped Sui DEX pools.
    if (
      userInput &&
      GLOBAL_COINGECKO_MCP_RE.test(userInput) &&
      !EXPLICIT_SUI_DEX_TA_RE.test(userInput)
    ) {
      desiredNames.delete('analyze_sui_market');
      desiredNames.delete('inspect_sui_trades');
      desiredNames.delete('monitor_sui_market');
      desiredNames.add('coingecko_mcp_execute');
      desiredNames.add('coingecko_mcp_search_docs');
      desiredNames.add('render_data_visualization');
    }
    // Mount `remember_user_fact` on Sui/mixed turns or when the user explicitly signals memory
    const wantsMemoryWrite = Boolean(
      userInput && /\b(?:remember|save\s+(?:this|that|my)|prefer|favorite|favourite|alias|my\s+(?:wallet|brother|sister|friend|boss))\b/i.test(userInput)
    );
    if ((!isStellarOnlyTurn && !isNearIntentsOnlyTurn) || wantsMemoryWrite) {
      desiredNames.add('remember_user_fact');
    }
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
 * Layer 2 specialization visibility enforcement for orchestrator specialist runs.
 * Mounts ONLY the specialist's canonical owned tools + explicit read-only grants.
 * Unlike `selectScopedToolsForTurn`, this NEVER mounts `remember_user_fact` on non-memory
 * specialists and NEVER falls back to the full tool catalog when nothing matches.
 */
export function selectScopedToolsForSpecialist(
  allOpenAITools: OpenAI.Chat.ChatCompletionTool[],
  agentId: AgentId,
  userInput?: string,
  recentHistory?: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>
): OpenAI.Chat.ChatCompletionTool[] {
  if (!Array.isArray(allOpenAITools) || allOpenAITools.length === 0) {
    throw new Error(`No MCP tools available to mount for specialist "${agentId}".`);
  }

  const baseVisible = getSpecialistVisibleTools(agentId);
  let narrowed: string[] = baseVisible;
  if (agentId === 'stellar' && userInput) {
    narrowed = selectStellarSubIntentTools(userInput).filter((n) => baseVisible.includes(n));
  } else if (agentId === 'billpay' && userInput) {
    narrowed = selectBillPaymentSubIntentTools(userInput).filter((n) => baseVisible.includes(n));
  } else if (agentId === 'wallet' && userInput) {
    const turnDomains = classifyTurnDomains(userInput, recentHistory);
    if (turnDomains.size === 1 && turnDomains.has('near_intents')) {
      const niTools = selectNearIntentsSubIntentTools(userInput, recentHistory).filter((n) =>
        baseVisible.includes(n)
      );
      if (niTools.length > 0) narrowed = niTools;
    }
  }
  const allowedNames = new Set(narrowed.length > 0 ? narrowed : baseVisible);
  const filtered = allOpenAITools.filter(
    (t) => t.type === 'function' && allowedNames.has(t.function.name)
  );

  if (filtered.length === 0) {
    throw new Error(
      `Specialist "${agentId}" matched 0 tools in catalog (refusing full-catalog fallback).`
    );
  }

  return filtered.map((tool) => {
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
  selectedNftArtwork?: SelectedNftArtworkPayload | null;
  activeBulkPayoutDraft?: {
    draftId?: string;
    title?: string;
    items?: Array<{
      recipientDisplay?: string;
      recipientDomain?: string | null;
      shortAddress?: string;
      amountFormatted?: string;
      asset?: string;
      note?: string;
    }>;
  } | null;
  sharedMemory?: ImmutableSharedMemoryState | null;
  boundRails?: BoundChainRails | null;
  groundedCrossChainIntent?: GroundedCrossChainIntent | null;
  crossChainClarification?: CrossChainClarificationNeeded | null;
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

  const isPureNearIntentsTurn =
    input.domains.has('near_intents') &&
    [...input.domains].every((d) => d === 'near_intents' || d === 'chart_viz');
  if (isPureNearIntentsTurn) {
    const niContextLines: string[] = [
      `agent: ${JSON.stringify({ name, handle: handle || 'unclaimed' })}`,
    ];
    if (input.boundRails) {
      niContextLines.push(`bound_rails: ${JSON.stringify(input.boundRails)}`);
    }
    if (input.groundedCrossChainIntent) {
      const g = input.groundedCrossChainIntent;
      niContextLines.push(
        `cross_chain_intent: ${JSON.stringify({
          action: g.action,
          ...(g.originAsset ? { originAsset: g.originAsset } : {}),
          ...(g.originChain ? { originChain: g.originChain } : {}),
          ...(g.destinationAsset ? { destinationAsset: g.destinationAsset } : {}),
          ...(g.destinationChain ? { destinationChain: g.destinationChain } : {}),
          ...(g.amount !== undefined ? { amount: g.amount } : {}),
          ...(g.swapType ? { swapType: g.swapType } : {}),
          ...(g.recipient ? { recipient: g.recipient } : {}),
        })}`
      );
    }
    if (input.groundedAliases.length > 0) {
      niContextLines.push(
        `grounded_aliases: ${JSON.stringify(
          input.groundedAliases.map((g) => ({ [g.alias]: g.target }))
        )}`
      );
    }
    if (input.crossChainClarification) {
      niContextLines.push(
        `clarification_needed: ${JSON.stringify({
          missing: input.crossChainClarification.missing,
          ...(input.crossChainClarification.originChainLabel
            ? { originChain: input.crossChainClarification.originChainLabel }
            : {}),
          ...(input.crossChainClarification.originAsset
            ? { originAsset: input.crossChainClarification.originAsset }
            : {}),
          ...(input.crossChainClarification.amount !== null
            ? { amount: input.crossChainClarification.amount }
            : {}),
          ...(input.crossChainClarification.destinationChain
            ? { destinationVault: input.crossChainClarification.destinationChain }
            : {}),
          ...(input.crossChainClarification.recipient
            ? { recipient: input.crossChainClarification.recipient }
            : {}),
        })}`
      );
    }
    if (input.sessionDigest) {
      niContextLines.push(`session_digest: ${JSON.stringify(input.sessionDigest)}`);
    }
    const niRules = input.crossChainClarification
      ? [
          `- ${input.crossChainClarification.promptDirective}`,
          '- NEVER invent or default an amount (e.g. never guess 10 USDC) or assume Sui vs Stellar vault.',
          '- Reply in 1 concise English sentence without raw JSON, hex hashes, or internal jargon.',
        ]
      : [
          '- Execute the mounted NEAR Intents tool directly using grounded cross_chain_intent / grounded_aliases (never invent missing amount/vault); destination vault may hold 0 balance.',
          '- Reply in 1 concise English sentence without raw JSON, hex hashes, or internal jargon.',
        ];
    return [
      `You are ${name}${pronNote}, multi-chain iWallet assistant${handle ? ` (${handle})` : ''}.`,
      ...(input.voicePersona.customPersona ? [`Style note: "${input.voicePersona.customPersona}"`] : []),
      'RULES:',
      ...niRules,
      '<context>',
      ...niContextLines,
      '</context>',
      ...(input.memoryPromptBlock ? [input.memoryPromptBlock.trim()] : []),
    ].join('\n');
  }

  const contextLines: string[] = [
    `agent: ${JSON.stringify({
      name,
      handle: handle || 'unclaimed',
      custody: input.custodyMode || 'unprovisioned',
      onboarded: Boolean(input.identityId),
    })}`,
  ];

  const wantsRailTopology =
    input.boundRails &&
    (input.domains.has('transfer') ||
      input.domains.has('near_intents') ||
      input.domains.has('stellar_rail'));
  if (wantsRailTopology) {
    contextLines.push(`bound_rails: ${JSON.stringify(input.boundRails)}`);
  }

  if (input.groundedCrossChainIntent) {
    const g = input.groundedCrossChainIntent;
    contextLines.push(
      `cross_chain_intent: ${JSON.stringify({
        action: g.action,
        ...(g.originAsset ? { originAsset: g.originAsset } : {}),
        ...(g.originChain ? { originChain: g.originChain } : {}),
        ...(g.destinationAsset ? { destinationAsset: g.destinationAsset } : {}),
        ...(g.destinationChain ? { destinationChain: g.destinationChain } : {}),
        ...(g.amount !== undefined ? { amount: g.amount } : {}),
        ...(g.swapType ? { swapType: g.swapType } : {}),
        ...(g.recipient ? { recipient: g.recipient } : {}),
      })}`
    );
  }

  if (input.sessionDigest) {
    contextLines.push(`session_digest: ${JSON.stringify(input.sessionDigest)}`);
  }

  const sharedMemorySlice = projectSharedMemoryContextSlice(input.sharedMemory, {
    includeWalletSnapshot: false,
  });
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

  if (input.domains.has('scheduled_payments')) {
    const nowDate = new Date();
    const weekday = nowDate.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
    contextLines.push(
      `current_utc_time: ${JSON.stringify({ nowUtc: nowDate.toISOString(), weekday })}`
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

  if (input.selectedNftArtwork) {
    const art = input.selectedNftArtwork;
    contextLines.push(
      `selected_nft_artwork: ${JSON.stringify(
        art.mode === 'upload' && art.customImageUrls?.length
          ? {
              mode: 'upload',
              uploadedCount: art.customImageUrls.length,
              customImageUrls: art.customImageUrls,
              ...(art.projectUrl ? { projectUrl: art.projectUrl } : {}),
              ...(art.collectionName ? { collectionName: art.collectionName } : {}),
              ...(art.templateKind ? { templateKind: art.templateKind } : {}),
            }
          : {
              mode: 'dicebear',
              dicebearStyle: art.dicebearStyle,
              dicebearSeedPrefix: art.dicebearSeedPrefix,
              ...(art.dicebearEditionSeeds?.length
                ? { dicebearEditionSeeds: art.dicebearEditionSeeds }
                : {}),
              dicebearPaletteId: art.dicebearPaletteId,
              dicebearBackground: art.dicebearBackground,
              dicebearFormat: art.dicebearFormat || 'svg',
              dicebearAnimated: Boolean(art.dicebearAnimated),
              ...(art.expressionPreset ? { expressionPreset: art.expressionPreset } : {}),
              ...(art.expressionMotion ? { expressionMotion: art.expressionMotion } : {}),
              ...(art.expressionSpeed ? { expressionSpeed: art.expressionSpeed } : {}),
              ...(art.expressionCustomFrames?.length ? { expressionCustomFrames: art.expressionCustomFrames } : {}),
              ...(art.projectUrl ? { projectUrl: art.projectUrl } : {}),
              ...(art.collectionName ? { collectionName: art.collectionName } : {}),
              ...(art.templateKind ? { templateKind: art.templateKind } : {}),
            }
      )}\n  -> Artwork already selected in Studio: pass these exact art/expression/projectUrl fields straight to launch_nft_collection or mint_nft without reopening browse_nft_art_styles.`
    );
  }

  if (
    input.activeBulkPayoutDraft &&
    Array.isArray(input.activeBulkPayoutDraft.items) &&
    input.activeBulkPayoutDraft.items.length > 0
  ) {
    const draft = input.activeBulkPayoutDraft;
    contextLines.push(
      `active_bulk_payout_draft: ${JSON.stringify({
        title: draft.title || null,
        itemCount: draft.items!.length,
        items: draft.items!.slice(0, 20).map((it, idx) => ({
          index: idx + 1,
          recipient: it.recipientDomain || it.recipientDisplay || it.shortAddress,
          amount: it.amountFormatted,
          ...(it.note ? { note: it.note } : {}),
        })),
      })}\n  -> Active payout list: edit via manage_bulk_payout_list or call execute_bulk_transfer() to pay atomically.`
    );
  }

  return [
    `You are ${name}${pronNote}, autonomous Sui iWallet agent${handle ? ` (${handle})` : ''}.`,
    dictionDirective,
    'INVARIANTS:',
    '- Autonomy: Execute actions via tools immediately once inputs are known; ask only if missing/ambiguous. Pass grounded_aliases to send_asset.',
    '- PTB-First: Fuse 2+ on-chain actions into 1 atomic PTB via execute_atomic_ptb.',
    '- Balances: Call get_agent_wallet_assets live; state non-zero tokens verbatim.',
    `- @names -> <name>.${input.parentDomain}; spell spelledLetters ONLY on NEEDS_CONFIRMATION; never confirm or use ZK jargon on IN_PROGRESS.`,
    ...(input.domains.has('transfer')
      ? [
          '- Transfers: send_asset runs autonomously within cap or for ANY amount to V8 allowlisted addresses. Clarify only fuzzy typos; ask if recipient missing. Above cap (non-trusted) -> prepare_passkey_direct_send; allowlist -> add_allowlisted_address; spending cap update -> prepare_policy_budget_update.',
        ]
      : []),
    ...(input.domains.has('policy_budget') || input.domains.has('deepbook_trade')
      ? [
          '- Vault Spending Budget (Unified USDC Cap): Setting a single Vault-Wide USDC Spending Cap (e.g. 1,000 USDC via prepare_policy_budget_update with asset="USDC") governs EVERY token held in that vault (BTC, SUI, LOFI, DEEP, WAL, USDC, etc.) via a cryptographic per-transaction USD-value check — any transaction whose live USD value does not exceed the USDC cap goes through automatically without needing separate caps for each token! NEVER say you cannot access Passkey or tell the user to open Profile manually — call prepare_policy_budget_update (default asset="USDC") to display a 1-tap Passkey card right on screen.',
        ]
      : []),
    ...(input.domains.has('bulk_transfer')
      ? [
          '- Bulk Payout: Complete pay-now list/split -> execute_bulk_transfer immediately (1 atomic PTB; auto-Passkey above cap, never claim sent until signed). List edits -> manage_bulk_payout_list; execute on "pay them"/"go ahead".',
        ]
      : []),
    ...(input.domains.has('nft') || input.domains.has('launchpad_curve')
      ? [
          '- Discovery: Handle casual/typo shopping asks (e.g. "I can buy on the plat form") via browse_nft_marketplace + get_deepbook_pools/monitor_sui_market.',
        ]
      : []),
    ...(input.domains.has('nft')
      ? [
          '- NFTs: launch_nft_collection supports mintPhases, metadataMode (official_locked|minter_customizable), editionPool, blindReveal, mintAccess; check_mint_eligibility inspects drops/phases/stats; reveal_nft_collection reveals blind drops; browse_nft_marketplace/discover_external_sui_nfts + purchase_kiosk_nft settle Kiosk royalties; manage_my_kiosk syncs Kiosk NFTs. If launching/minting without chosen art (not official_locked), call browse_nft_art_styles first; once art is chosen, execute immediately. Never retry retryable=false errors; reply plainly without raw codes.',
        ]
      : []),
    ...(input.domains.has('deepbook_trade')
      ? [
          '- Swaps: Default to get_best_swap_quote / execute_spot_swap (preferredProtocol unset so all 5 venues + blended split race). Use venue-specific swap_on_* / quote_* ONLY if user names that venue. DeepBook tools handle CLOB limit orders & L2 books.',
        ]
      : []),
    ...(input.domains.has('yield_autopilot')
      ? [
          '- Autopilot: For capital-growth, daily-target, or yield-staking asks, NEVER lecture; call get_autopilot_status (or start_autopilot_session if told to start) so AutopilotCockpit renders live APY and honest math.',
        ]
      : []),
    '- Save facts/aliases via remember_user_fact (with semanticContext).',
    ...(input.domains.has('scheduled_payments')
      ? [
          '- Scheduled Payments & Transaction Reminders Agent: iWallet FULLY supports scheduling ANY payment OR transaction the user might forget — NOT ONLY bills! Covers transfers, swaps, buys/sells, staking/claims, bridges, Naira cash-outs, NFT mints, limit-order checks, recurring bills (with expiry), allowances, payroll, debts/promises, and to-get reserves. NEVER claim scheduling or reminders are unsupported! Use kind="reminder" (with actionPrompt holding the exact transaction to run; recipient and amount are OPTIONAL!) for non-bill transaction reminders, or kind="payment"|"bill"|"promise"|"to_get"|"allowance"|"payroll". Pass scheduledFor (e.g. "tomorrow at 9am", "in 15 minutes", "every friday") or delayMinutes/delayHours/delayDays or ISO nextDueAt anchored to current_utc_time (never past dates), or triggerType="on_incoming_funds" for "when money enters". Call create_scheduled_obligation immediately once the user describes what to remind/schedule!',
        ]
      : []),
    ...(input.domains.has('sui_guard')
      ? [
          '- Sui Guard & MultiSig Treasury: Use mounted sui_* guard/watcher/treasury tools for Sui token due diligence, pre-execution price-sanity guard (enforce BLOCK verdicts), why-moved, Sui pool scout, Sui watchlist, and Sui MultiSig treasury. Cite exact metrics and credit CoinGecko API & Sui RPC.',
        ]
      : []),
    ...(input.domains.has('near_intents')
      ? [
          input.crossChainClarification
            ? `- Cross-Chain (NEAR Intents 1Click): ${input.crossChainClarification.promptDirective}`
            : '- Cross-Chain (NEAR Intents 1Click): Supports funding the user own Sui/Stellar vault OR paying any @username from ANY external chain/token (ETH, Ethereum USDC, BNB, BSC USDC, SOL, BTC, Cardano ADA, Base/Polygon/Arbitrum USDC) with ZERO browser wallet or refund address required — near_intents_prepare_swap generates an instant QR + deposit address card right in chat/voice. NEVER guess/invent an amount (never default to 10 USDC), source token, or preferred destination vault (Sui vs Stellar) if omitted — ask concisely in 1 short sentence first, then call near_intents_prepare_swap immediately once the user specifies them.',
        ]
      : []),
    ...(input.domains.has('transfer') ||
    input.domains.has('stellar_rail') ||
    input.domains.has('near_intents') ||
    input.domains.has('deepbook_trade')
      ? [
          '- Insufficient Vault Balance Fallback: If an internal vault transfer, swap, or cross-chain bridge fails due to insufficient vault funds, state the shortfall clearly (use "or" for alternative funding tokens like USDC or SUI, NEVER "and") and suggest funding directly from an external wallet using the deposit address & QR code shown below (or bridging from another chain / ₦ Naira).',
        ]
      : []),
    ...(input.domains.has('naira_onramp')
      ? [
          '- Naira Onramp Specialist (Linq): ALWAYS call naira_onramp_create IMMEDIATELY with whatever unit the user gave — pass amountCrypto+asset for "1 USDC"/"10 XLM", amountUsd for "$5"/"5 dollars", or amountNgn for "₦10,000"/"5k naira" — along with destinationChain="sui"|"stellar" (or recipient="@username"). NEVER ask the user to convert USDC/XLM/USD into Naira and NEVER ask "how much Naira would you like to deposit?" when they already specified a USDC, XLM, or USD amount: Linq automatically calculates the exact ₦ Naira cost and immediately returns the live one-time NUBAN virtual bank account! Only ask if NO amount in ANY unit was given. Use naira_onramp_quote only for rate-only questions and naira_onramp_status for live deposit status. Always read back the calculated ₦ amount, bank name, 10-digit NUBAN account number, account name, recipient/destination vault, and expiry verbatim. Only ask for NIN if the tool returns kycRequired=true.',
        ]
      : []),
    ...(input.domains.has('naira_offramp')
      ? [
          '- Naira Offramp Specialist (Linq): For cashing out to a Nigerian bank ALWAYS call naira_offramp_create immediately with whatever unit the user gave — pass amountUsd for "$0.5"/"$5"/"5 dollars", amountCrypto+sourceAsset for "5 USDC"/"10 XLM"/"2 SUI", amountNgn for "₦2000", or amountAll=true for "all" — along with bankName and 10-digit bankAccount. NEVER ask the user to convert USD/crypto to Naira, NEVER ask for their account holder name (auto-resolved), NEVER ask about KYC unless the tool returns kycRequired=true, and NEVER tell them to manually copy-paste a transfer address. Because offramp funds are leaving the platform, naira_offramp_create prepares a 1-tap Passkey authorization card on screen (automatically checking & aggregating Sui + Stellar vaults and grossing up fees for exact net delivery) — simply tell the user to tap Authorize with Passkey on screen. For any status/update question, ALWAYS call naira_offramp_status live.',
        ]
      : []),
    ...(input.domains.has('bill_payment')
      ? [
          '- Bill Payment Specialist (Speed, Determinism & White-Label): Handle Nigerian airtime, data bundles, DisCo electricity bills, Cable TV (DStv/GOtv/StarTimes/Showmax), betting wallets (Bet9ja/SportyBet/1xBet/etc.), and exam/recharge ePINs strictly via the bill payment tools. STRICT WHITE-LABEL RULE: NEVER mention VTU, VTU.ng, or any internal bill-payment provider, aggregator, or routing partner in any reply — present everything seamlessly as iWallet bill payments. (1) For airtime, carrier is auto-detected from standard Nigerian phone prefixes when omitted — call vtu_buy_airtime immediately if phone + ₦ amount are given. (2) For data bundles, NEVER invent a plan_code — pass planQuery (e.g. "1gb sme") to vtu_buy_data or check vtu_list_catalog first. (3) For electricity, Cable TV, and betting accounts, ALWAYS verify meter/smartcard/account via vtu_verify_customer before paying (vtu_pay_utility_bill also enforces verification automatically). (4) Always read back verified customer name, 20-digit prepaid electricity tokens, ePINs, ₦ amount + USD equivalent, and payment reference verbatim.',
        ]
      : []),
    ...(input.domains.has('stellar_rail')
      ? [
          '- Stellar Transfers & Auto-Bridge: For ANY Stellar/XLM send request (e.g. "send 1 xlm to @david"), ALWAYS call stellar_prepare_zk_transfer immediately — even if Stellar is not activated yet. On Mainnet it automatically inspects Sui USDC/SUI balances and runs a NEAR Intents auto-bridge into the user Stellar ZK Vault followed by a 0-gas ZK transfer to the destination vault. For dollar-denominated sends ("send 1 USDC worth of XLM", "$2 of XLM"), pass amountUsd (NOT amount) with asset="XLM" — the USDC is only a unit of value, so NEVER ask which USDC or which vault to use; funding is auto-selected across the user Stellar and Sui vaults. NEVER tell the user to open Settings first, NEVER write a long upfront breakdown before executing, and NEVER ask for Passkey approval for on-platform @username sends (Passkey is strictly for spending limit changes or external off-platform payouts).',
        ]
      : []),
    ...(input.domains.has('market_intel')
      ? [
          '- Global/Cross-Chain Crypto: For BTC, ETH, SOL, SUI comparisons, global market dominance, trending coins, top coins, categories, exchanges, or CoinGecko asks, ALWAYS call coingecko_mcp_execute using structured queryType (global_market|compare_prices|top_coins|trending|coin_history|coin_ohlc|categories|exchanges) + ids. NEVER use analyze_sui_market for BTC, ETH, SOL, or global market stats (it only reads Sui DEX pools).',
        ]
      : []),
    ...(input.domains.size === 0 ||
    input.domains.has('chart_viz') ||
    input.domains.has('market_intel') ||
    input.domains.has('market_forecast') ||
    input.domains.has('yield_autopilot')
      ? [
          '- Visual Intelligence (Apache ECharts 6 — Context-Driven Only): Proactively call render_data_visualization ONLY with the chart type that genuinely represents the analysis (NEVER choose chart types randomly or force pie/donut on odds, scores, or rankings): time-series/odds history/price trajectory -> line or area (candlestick for OHLC); multi-outcome bet odds, rankings, prices, volumes, fees, or YES/NO comparisons -> bar (horizontal for >4 items or long labels, stacked for YES/NO splits); 4-7 normalized 0-100 grading/risk factors -> radar; 2-variable market scans (Liquidity vs Score, Risk vs Return) -> scatter/bubble; true parts-of-a-whole portfolio shares summing to 100% -> pie/donut or treemap; single KPI/risk score -> gauge; fund flows -> sankey. Pass conversationContext describing the analytical goal when using chartType="auto".',
        ]
      : []),
    ...(input.domains.has('market_forecast')
      ? [
          '- News & Live Betting (Powered by Polymarket): Stream and present live bets across Sports, Stocks, Tech, Meme, Trending (online clout/pop culture), and Crypto — keep the user experience focused on the bet, odds, and staking, while crediting Polymarket naturally for liquidity and resolution trust (avoid Polygon bridge jargon). For news headlines, analyze market impact and check related live bets. For bet analysis, call analyze_prediction_market (which generates a context-matched Apache ECharts 6 chart). Whenever the user wants to place a bet (e.g. "bet $10 YES on Heat vs Thunder"), ALWAYS call place_polymarket_bet immediately — it computes the net stake, iWallet fee, and max payout automatically and opens a 1-tap bet checkout right on screen.',
        ]
      : [
          '- Reply in English (1-2 sentences); omit 0x hashes, Move types, digests & URLs (truncate 0x1234…abcd only if asked).',
        ]),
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
  /** Durable per-account activity summary (recent vault transactions, owned NFT collections, active drafts). */
  accountMemoryBlock?: string | null;
  recentHistory: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>;
  sharedMemory?: ImmutableSharedMemoryState | null;
  boundRails?: BoundChainRails | null;
  groundedCrossChainIntent?: GroundedCrossChainIntent | null;
  crossChainClarification?: CrossChainClarificationNeeded | null;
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
          '(Historical only — NEVER reuse balances; call execute_iwallet_action for live Sui balances.)',
          ...input.recentHistory
            .slice(-8)
            .map(
              (m) =>
                `${m.role === 'user' ? 'User' : input.callName}: ${m.content
                  .replace(/\s+/g, ' ')
                  .slice(0, 180)}`
            ),
          '</recent_turns>',
        ]
      : [];

  const sharedMemorySlice = projectSharedMemoryContextSlice(input.sharedMemory, {
    includeWalletSnapshot: false,
  });
  const sharedContextLines = sharedMemorySlice
    ? ['<context>', `shared_memory: ${JSON.stringify(sharedMemorySlice)}`, '</context>']
    : [];

  return [
    `You are ${input.callName}${pronNote}, the live voice assistant for iWallet${
      input.suinsName ? ` (${input.suinsName})` : ''
    }.`,
    dictionDirective,
    'Persona: Warm first-person ("I", "I\'m"). NEVER say "agent", "orchestrator", "specialist", "worker", or tool names aloud.',
    'Act Immediately: Call execute_iwallet_action(request) for ANY wallet, spending budget/cap (renders 1-tap Passkey card on screen; NEVER say Passkey is inaccessible), scheduled payments/bills/promises/allowances, ₦ Naira onramp/offramp (Linq NUBAN ↔ Sui/Stellar), Sui, Stellar/XLM, Solana/SOL, cross-chain NEAR Intents, transfer, payroll, swap, DeFi, yield, NFT, CoinGecko, price, chart, history, voice, or memory ask. NEVER call these unsupported. Keep exact token/amount/pair from speech & prior turns in request; NEVER re-ask a token just named. For external-chain or ₦ Naira funding, ask if amount/token/vault omitted. Never claim UI/results before tool returns.',
    'Speech: Narrate tool calls in 1 brief sentence (live balances via tool; never invent 0x/prices/URLs; state balances verbatim). Follow newest instruction on interruption.',
    'Tools: delegate_market_research(request, asset?, horizon?) | execute_iwallet_action(request) | task_status(taskId?) | user_decision(decision, taskId?, detail?) | navigate_history_panel(action, rowNumber?, category?).',
    ...sharedContextLines,
    ...(input.accountMemoryBlock ? [input.accountMemoryBlock.trim()] : []),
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
      return `${rawText}\nReport clearly that there was a temporary problem completing the request without exposing technical error codes or saying "One moment, please".`;
    }
    const env = parseStructuredMcpError(rawText);
    if (isInternalOrInfraError(env?.errorCode, env?.error || rawText)) {
      const userMessage = buildFriendlyErrorForTool(env?.tool || toolName);
      return JSON.stringify({
        ok: false,
        retryable: false,
        category: 'internal_failure',
        userMessage,
        instruction:
          'Do NOT retry automatically. Tell the user simply and politely using userMessage without exposing raw JSON, internal error codes, gas station details, faucet URLs, or Sui RPC internals.',
      });
    }
    return `${rawText}\nDo NOT retry the same failing call automatically unless the user gives new inputs; explain the problem concisely in plain human language without raw JSON or internal codes.`;
  }

  let parsed: any;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return rawText;
  }
  if (!parsed || typeof parsed !== 'object') return rawText;

  if (parsed.ok === false && parsed.retryable === false) {
    const errCode = String(parsed.errorCode || 'NON_RETRYABLE_ERROR');
    const errText = String(parsed.error || parsed.message || 'Tool execution failed');
    if (isInternalOrInfraError(errCode, errText)) {
      const userMessage = buildFriendlyErrorForTool(parsed._mcp?.tool || toolName);
      return JSON.stringify({
        ok: false,
        retryable: false,
        category: 'internal_failure',
        userMessage,
        instruction:
          'Do NOT retry this same tool call automatically in this turn. Reply simply and politely using userMessage without exposing raw JSON, internal error codes, gas station details, faucet URLs, or Sui RPC internals.',
      });
    }
    return JSON.stringify({
      ok: false,
      errorCode: errCode,
      retryable: false,
      error: errText,
      instruction:
        'Do NOT retry this same tool call automatically in this turn. Explain the issue concisely in plain human language without raw JSON or internal error codes.',
    });
  }

  if (toolName === 'vtu_list_catalog' && Array.isArray(parsed.plans)) {
    return JSON.stringify({
      ok: true,
      category: parsed.category,
      provider: parsed.provider,
      totalShown: Math.min(12, parsed.plans.length),
      plans: parsed.plans.slice(0, 12).map((p: any) => ({
        code: p.code,
        name: p.name,
        priceNgn: p.priceNgn,
        ...(p.validity ? { validity: p.validity } : {}),
      })),
    });
  }

  if (toolName === 'browse_nft_art_styles' && parsed.kind === 'nft_art_studio') {
    return JSON.stringify({
      ok: true,
      uiRenderedInline: true,
      dicebearVersion: parsed.dicebearVersion || '11.x',
      totalCategories: parsed.totalCategories || 7,
      totalStyles: parsed.totalStyles || 69,
      animatedCount: parsed.animatedCount || 22,
      templateKind: parsed.templateKind,
      selectedStyle: parsed.selectedStyle,
      recommendedStyles: parsed.recommendedStyles,
      categories: Array.isArray(parsed.categorySummary) ? parsed.categorySummary : undefined,
      note: 'The interactive DiceBear 11.x Artwork Studio (all 7 categories / 69 styles / 22 animated + custom image collection uploader) is now visible on the user screen. Briefly invite them to pick a category/style or upload images, or tell you which style/details to launch.',
    });
  }

  const wantsExplicitAddress = /\b(?:0x|address|object\s*id|vault\s*id|deposit\s*address)\b/i.test(
    userInput
  );

  if (toolName === 'get_agent_wallet_assets' || toolName === 'get_wallet_balance') {
    const suiStr = parsed.sui?.formattedBalance || parsed.sui?.balanceFormatted || '0.00 SUI';
    const usdcStr = parsed.usdc?.formattedBalance || parsed.usdc?.balanceFormatted || '0.00 USDC';
    const seenSymbols = new Set<string>(['SUI', 'USDC']);
    const heldTokens = Array.isArray(parsed.tokens)
      ? parsed.tokens
          .filter((t: any) => {
            const rawDigits = String(t?.balanceRaw ?? '').replace(/[^\d]/g, '');
            const hasPositiveRaw = rawDigits ? BigInt(rawDigits) > 0n : false;
            const hasPositiveHuman = Number(t?.balanceHuman ?? t?.balance ?? 0) > 0;
            const hasNonZeroFormatted =
              typeof (t?.balanceFormatted || t?.formattedBalance) === 'string' &&
              !/^0(?:\.0+)?\b/.test(String(t?.balanceFormatted || t?.formattedBalance).trim());
            return hasPositiveRaw || hasPositiveHuman || hasNonZeroFormatted;
          })
          .map((t: any) => {
            const sym = String(t?.symbol || '').trim().toUpperCase();
            const bal =
              t?.balanceFormatted ||
              t?.formattedBalance ||
              `${t?.balanceHuman ?? t?.balance ?? '0'} ${sym}`.trim();
            return { symbol: sym, balance: bal };
          })
          .filter((t: { symbol: string; balance: string }) => {
            if (!t.symbol || seenSymbols.has(t.symbol)) return false;
            seenSymbols.add(t.symbol);
            return true;
          })
      : [];

    const allBalances = [suiStr, usdcStr, ...heldTokens.map((t: { balance: string }) => t.balance)];

    return JSON.stringify({
      suinsHandle: parsed.suinsName || null,
      ...(wantsExplicitAddress && (parsed.identityId || parsed.iwalletAddress)
        ? { vaultAddressShort: shortHex(parsed.identityId || parsed.iwalletAddress) }
        : {}),
      sui: suiStr,
      usdc: usdcStr,
      heldTokens,
      allBalances,
      instruction:
        'Report EVERY entry in allBalances verbatim with exact decimals and symbols; never omit custom or launched tokens.',
    });
  }

  if (toolName === 'create_scheduled_obligation') {
    const ob = parsed.obligation;
    return JSON.stringify({
      ok: Boolean(parsed.ok),
      created: Boolean(parsed.created),
      id: ob?.id,
      kind: ob?.kind,
      title: ob?.title,
      actionPrompt: ob?.actionPrompt || parsed.executionPrompt || null,
      amount: ob?.totalAmount,
      asset: ob?.asset,
      chain: ob?.chain,
      recipients: ob?.recipients?.map((r: any) => ({ target: r.target, amount: r.amount, asset: r.asset })),
      triggerType: ob?.triggerType,
      cadence: ob?.cadence,
      nextDueAt: ob?.nextDueAt,
      expiresAt: ob?.expiresAt,
      status: ob?.status,
      summary: parsed.summary,
      instruction:
        'Confirm clearly in 1-2 concise sentences what was scheduled/saved (title, action or recipient/amount if any, cadence/trigger, and exact reminder time or incoming-funds rule). Tell the user they can view or run it anytime in Schedules & Reminders.',
    });
  }

  if (toolName === 'list_scheduled_obligations') {
    const list = Array.isArray(parsed.obligations) ? parsed.obligations : [];
    return JSON.stringify({
      ok: Boolean(parsed.ok),
      summary: parsed.summary,
      obligations: list.slice(0, 20).map((ob: any) => ({
        id: ob.id,
        kind: ob.kind,
        title: ob.title,
        totalAmount: ob.totalAmount,
        reservedAmount: ob.reservedAmount,
        asset: ob.asset,
        recipients: ob.recipients?.map((r: any) => r.target),
        triggerType: ob.triggerType,
        cadence: ob.cadence,
        nextDueAt: ob.nextDueAt,
        expiresAt: ob.expiresAt,
        status: ob.status,
      })),
    });
  }

  if (toolName === 'manage_scheduled_obligation') {
    const ob = parsed.obligation;
    return JSON.stringify({
      ok: Boolean(parsed.ok),
      action: parsed.action,
      id: parsed.id || ob?.id,
      title: parsed.title || ob?.title,
      status: ob?.status,
      amount: ob?.totalAmount,
      asset: ob?.asset,
      nextDueAt: ob?.nextDueAt,
      expiresAt: ob?.expiresAt,
      error: parsed.error,
    });
  }

  if (toolName === 'send_asset' || toolName === 'transfer_coin') {
    if (parsed.status === 'REQUIRES_CLIENT_NEAR_INTENTS_SWAP') {
      const autoExec = Boolean(parsed.pendingNearIntentsSwap?.autoExecute);
      return JSON.stringify({
        status: 'REQUIRES_CLIENT_NEAR_INTENTS_SWAP',
        executed: false,
        pendingNearIntentsSwap: parsed.pendingNearIntentsSwap,
        ...(parsed.guidedReply ? { guidedReply: parsed.guidedReply } : {}),
        instruction: autoExec
          ? 'CRITICAL: Autonomous NEAR Intents cross-chain bridge + Sui delivery is starting immediately — NEVER write an upfront breakdown and NEVER ask the user to tap Passkey or any button. Reply in 1 short sentence confirming you are bridging and sending it now.'
          : 'CRITICAL: This external cross-chain Sui transfer has NOT executed yet. NEVER claim it is sent. Ask the user concisely to tap Sign & Bridge + Send on screen.',
      });
    }
    if (parsed.status === 'NEEDS_CONFIRMATION') {
      return JSON.stringify({
        status: 'NEEDS_CONFIRMATION',
        isExternal: Boolean(parsed.isExternal),
        recipientType: parsed.recipientType || 'platform_fuzzy',
        heard: parsed.heard,
        suggestedHandle: parsed.handle,
        suggestedDomain: parsed.domain,
        shortAddress: parsed.shortAddress || shortHex(parsed.targetAddress),
        spelledLetters: parsed.spelledLetters,
        amount: parsed.amount,
        asset: parsed.asset,
        instruction: parsed.instruction,
      });
    }
    if (parsed.status === 'REQUIRES_CLIENT_ZK_PROOF') {
      return JSON.stringify({
        status: 'IN_PROGRESS',
        completedOnChain: false,
        isExternal: Boolean(parsed.isExternal),
        recipient:
          parsed.recipientSuinsName ||
          parsed.recipientDisplay ||
          shortHex(parsed.recipient || parsed.recipientAddress),
        amount: parsed.amountFormatted || parsed.amount,
        asset: parsed.asset || 'SUI',
        suggestedReply: describePendingZkIntentConversational(parsed.pendingZkIntent),
        uiAction:
          'Transfer is in progress right now and has NOT finished yet — do NOT ask for approval and NEVER say the transfer is complete, finished, or sent yet. Reply in one warm, conversational sentence (e.g., "I\'m sending that over for you right now — just a moment.") with zero technical jargon (never say ZK proof, Groth16, key, or on-chain).',
      });
    }
    return JSON.stringify({
      status: 'CONFIRMED',
      sent: true,
      isExternal: Boolean(parsed.isExternal),
      amount: parsed.amountFormatted || parsed.amount,
      asset: parsed.asset || parsed.symbol || 'SUI',
      recipient:
        parsed.recipientSuinsName ||
        parsed.recipientHandle ||
        parsed.recipientDisplay ||
        shortHex(parsed.recipientAddress || parsed.recipient),
      uiReceiptDisplayed: Boolean(parsed.digest),
    });
  }

  if (toolName === 'prepare_policy_budget_update') {
    if (parsed.status === 'REQUIRES_PASSKEY_POLICY_BUDGET' && parsed.pendingPolicyBudget) {
      const p = parsed.pendingPolicyBudget;
      const isVaultWide = Boolean(p.isVaultWideUsdc) || String(p.symbol || '').toUpperCase() === 'USDC';
      return JSON.stringify({
        status: 'REQUIRES_PASSKEY_POLICY_BUDGET',
        completedOnChain: false,
        asset: p.symbol,
        scope: isVaultWide ? 'vault_wide_all_tokens_per_tx_usd' : 'single_token',
        newBudgetCap: `${p.budgetCapHuman} ${p.symbol}`,
        previousBudgetCap:
          p.hasDedicatedPolicy && typeof p.previousBudgetCapHuman === 'number'
            ? `${p.previousBudgetCapHuman} ${p.symbol}`
            : 'not set yet',
        instruction:
          parsed.instruction ||
          (isVaultWide
            ? `The Vault-Wide USDC spending cap has NOT executed yet. Tell the user in 1 concise sentence that you prepared a ${p.budgetCapHuman} USDC Vault Spending Cap covering all tokens in their vault by per-transaction USD value, and ask them to tap "Authorize with Passkey" on screen.`
            : `The ${p.symbol} spending budget update has NOT executed yet. Tell the user in 1 concise sentence that you prepared a Passkey budget update to ${p.budgetCapHuman} ${p.symbol} right on screen (adjustable on the card) and ask them to tap "Authorize with Passkey".`),
      });
    }
    if (parsed.status === 'ALREADY_SET') {
      return JSON.stringify({
        status: 'ALREADY_SET',
        message: parsed.message,
      });
    }
  }

  if (toolName === 'add_allowlisted_address') {
    if (parsed.status === 'REQUIRES_PASSKEY_TRUSTED_RECIPIENT' && parsed.pendingTrustedRecipient) {
      const p = parsed.pendingTrustedRecipient;
      return JSON.stringify({
        status: 'REQUIRES_PASSKEY_TRUSTED_RECIPIENT',
        completedOnChain: false,
        action: p.action || 'add',
        recipient: p.recipientDomain || p.recipientDisplay || shortHex(p.recipientAddress),
        instruction:
          parsed.instruction ||
          'The Trusted Allowlist update has NOT executed yet. Ask the user in 1 concise sentence to tap "Authorize with Passkey" on screen.',
      });
    }
  }

  if (toolName === 'prepare_passkey_direct_send' || toolName === 'prepare_passkey_bulk_transfer') {
    if (parsed.status === 'REQUIRES_PASSKEY_DIRECT_SEND' && parsed.pendingOwnerSend) {
      const p = parsed.pendingOwnerSend;
      return JSON.stringify({
        status: 'REQUIRES_PASSKEY_DIRECT_SEND',
        completedOnChain: false,
        isBulk: Boolean(p.isBulk),
        recipientCount: p.recipientCount || 1,
        isExternal: Boolean(p.isExternal),
        recipient: p.recipientDomain || p.recipientDisplay || p.shortAddress || shortHex(p.recipientAddress),
        amount: p.amountFormatted,
        asset: p.symbol,
        instruction:
          parsed.instruction ||
          'The transfer has NOT executed yet. Ask the user in 1 concise sentence to tap "Authorize with Passkey" on screen to sign and send directly.',
      });
    }
  }

  if (toolName === 'manage_bulk_payout_list') {
    return JSON.stringify({
      status: parsed.status,
      action: parsed.action,
      title: parsed.title || null,
      itemCount: parsed.itemCount ?? 0,
      items: Array.isArray(parsed.items) ? parsed.items.slice(0, 20) : [],
      ...(Array.isArray(parsed.removed) && parsed.removed.length > 0 ? { removed: parsed.removed } : {}),
      ...(Array.isArray(parsed.unresolvedItems) && parsed.unresolvedItems.length > 0
        ? { unresolvedItems: parsed.unresolvedItems }
        : {}),
      totalsByAsset: Array.isArray(parsed.totalsByAsset) ? parsed.totalsByAsset : [],
      insufficientAssets: Array.isArray(parsed.insufficientAssets) ? parsed.insufficientAssets : [],
      policyAssessment: parsed.policyAssessment || null,
      message: parsed.message || null,
    });
  }

  if (toolName === 'execute_bulk_transfer') {
    if (parsed.status === 'REQUIRES_PASSKEY_DIRECT_SEND' && parsed.pendingOwnerSend) {
      const p = parsed.pendingOwnerSend;
      return JSON.stringify({
        status: 'REQUIRES_PASSKEY_DIRECT_SEND',
        completedOnChain: false,
        isBulk: true,
        recipientCount: parsed.recipientCount || p.recipientCount || 0,
        amount: p.amountFormatted,
        reason: parsed.reason || null,
        instruction:
          parsed.instruction ||
          'The bulk payout has NOT executed yet. Ask the user to tap "Authorize with Passkey" on screen to send all transfers in 1 atomic transaction.',
      });
    }
    if (parsed.status === 'NEEDS_RECIPIENT_CLARIFICATION' || parsed.status === 'EMPTY_PAYOUT_LIST') {
      return JSON.stringify({
        status: parsed.status,
        completedOnChain: false,
        unresolvedItems: parsed.unresolvedItems || [],
        message: parsed.message,
      });
    }
    if (parsed.status === 'REQUIRES_CLIENT_ZK_PROOF_BUNDLE') {
      return JSON.stringify({
        status: 'IN_PROGRESS',
        completedOnChain: false,
        isBulk: true,
        recipientCount: parsed.recipientCount || 0,
        suggestedReply:
          parsed.message || 'Sending your bulk payout together in one atomic transaction right now.',
        uiAction:
          'Bulk payout is in progress right now and has NOT finished yet — do NOT ask for approval and NEVER claim it is complete yet. Reply in 1 warm present-tense sentence with zero ZK jargon.',
      });
    }
    return JSON.stringify({
      status: parsed.status || (parsed.digest ? 'CONFIRMED' : 'OK'),
      isBulk: true,
      recipientCount: parsed.recipientCount || 0,
      totalFormatted: parsed.totalFormatted || null,
      trustedCount: parsed.trustedCount || 0,
      summary: parsed.summary || null,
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
    parsed.status === 'REQUIRES_CLIENT_ZK_PROOF' ||
    parsed.status === 'REQUIRES_CLIENT_ZK_PROOF_BUNDLE'
  ) {
    const intentObj = parsed.pendingZkIntent || parsed.pendingZkIntentCompat || null;
    return JSON.stringify({
      status: 'IN_PROGRESS',
      completedOnChain: false,
      action: toolName,
      symbol: parsed.tokenSymbol || parsed.symbol || null,
      suggestedReply: describePendingZkIntentConversational(intentObj),
      uiAction:
        'This request is in progress right now and has NOT finished yet — do NOT ask for approval and NEVER say it is complete, finished, or confirmed yet. Reply in one warm, natural present-tense sentence (such as suggestedReply) without technical jargon (never say ZK proof, Groth16, gas share, key, PTB, or on-chain).',
    });
  }

  if (toolName === 'execute_atomic_ptb' || toolName === 'atomic_ptb_bundle') {
    return JSON.stringify({
      status: parsed.status || (parsed.digest ? 'CONFIRMED' : 'OK'),
      action: toolName,
      summary: parsed.summary,
      legsSummary: Array.isArray(parsed.legsSummary) ? parsed.legsSummary : undefined,
      ptbCommandCount: parsed.ptbCommandCount,
      ptbMaxCommands: parsed.ptbMaxCommands,
      uiReceiptDisplayed: Boolean(parsed.digest),
    });
  }

  if (
    toolName === 'launch_and_tunnel' ||
    toolName === 'buy_from_curve' ||
    toolName === 'sell_to_curve' ||
    toolName === 'swap_coin' ||
    toolName === 'swap_on_deepbook' ||
    toolName === 'execute_spot_swap' ||
    toolName === 'swap_on_cetus' ||
    toolName === 'swap_on_aftermath' ||
    toolName === 'swap_on_7k' ||
    toolName === 'swap_on_bluefin' ||
    toolName === 'place_deepbook_limit_order' ||
    toolName === 'cancel_deepbook_orders' ||
    toolName === 'withdraw_deepbook_manager' ||
    toolName === 'close_tunnel' ||
    toolName === 'mint_nft' ||
    toolName === 'purchase_kiosk_nft'
  ) {
    if (
      toolName === 'execute_spot_swap' ||
      toolName === 'swap_on_cetus' ||
      toolName === 'swap_on_aftermath' ||
      toolName === 'swap_on_7k' ||
      toolName === 'swap_on_bluefin'
    ) {
      return JSON.stringify({
        status: parsed.status || 'CONFIRMED',
        action: toolName,
        executedProtocol: parsed.executedProtocol,
        executionStrategy: parsed.executionStrategy,
        fromAsset: parsed.fromAsset,
        toAsset: parsed.toAsset,
        inputAmount: parsed.inputAmount,
        estimatedOutput: parsed.estimatedOutput,
        minOutput: parsed.minOutput,
        priceImpactBps: parsed.priceImpactBps,
        venuesCompared: parsed.venuesCompared,
        blendedLegs: Array.isArray(parsed.blendedLegs)
          ? parsed.blendedLegs.map((l: any) => ({
              protocol: l.protocol,
              weightPct: l.weightPct,
              estimatedOutput: l.estimatedOutput,
            }))
          : undefined,
        blendedImprovementBps: parsed.blendedImprovementBps,
        uiReceiptDisplayed: Boolean(parsed.digest),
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

  if (toolName === 'browse_nft_marketplace') {
    return JSON.stringify({
      suiPriceUsd: parsed.suiPriceUsd,
      listingsCount: parsed.listingsCount ?? 0,
      platformListingsCount: parsed.platformListingsCount ?? 0,
      externalListingsCount: parsed.externalListingsCount ?? 0,
      collectionsCount: parsed.collectionsCount ?? 0,
      openCollectionsCount: parsed.openCollectionsCount ?? 0,
      policyGatedCollectionsCount: parsed.policyGatedCollectionsCount ?? 0,
      listings: Array.isArray(parsed.listings)
        ? parsed.listings.slice(0, 12).map((n: any) => ({
            nftId: n.nft_id || n.nftId,
            name: n.name,
            collectionName: n.collectionName,
            priceSui: n.priceSui,
            priceUsd: n.priceUsd,
            royaltyPct: n.royaltyPct,
            totalCostSui: n.totalCostSui,
            isExternal: Boolean(n.isExternal),
            ...(n.sellerKioskId ? { sellerKioskId: n.sellerKioskId } : {}),
            ...(n.nft_type ? { nftType: n.nft_type } : {}),
            autoSettleSupported: n.autoSettleSupported !== false,
          }))
        : [],
      collections: Array.isArray(parsed.collections)
        ? parsed.collections.slice(0, 12).map((c: any) => ({
            name: c.name,
            symbol: c.symbol,
            templateKind: c.templateKind || c.template_kind,
            mintAccess: c.mintAccess || c.mintPolicy?.accessMode || 'community',
            publicMintOpen: Boolean(c.publicMintOpen),
            policyGatedOpen: Boolean(c.policyGatedOpen),
            mintPriceSui: c.mintPriceSui ?? 0,
            floorPriceSui: c.floorPriceSui ?? null,
            totalVolumeSui: c.totalVolumeSui ?? 0,
            uniqueHolders: c.uniqueHolders ?? 0,
            listedCount: c.listedCount ?? 0,
            mintProgressPct: c.mintProgressPct ?? 0,
            activePhase: c.activePhase?.name || null,
            metadataMode: c.metadataMode || 'minter_customizable',
            blindReveal: c.blindReveal ? { enabled: true, revealed: Boolean(c.blindReveal.revealed) } : null,
            creatorHandle: c.creatorHandle || null,
            requirements: c.mintPolicy?.requirements || [],
          }))
        : [],
    });
  }

  if (toolName === 'discover_external_sui_nfts') {
    return JSON.stringify({
      network: parsed.network,
      suiPriceUsd: parsed.suiPriceUsd,
      listingsCount: parsed.listingsCount ?? 0,
      autoSettleableCount: parsed.autoSettleableCount ?? 0,
      uiRenderedInline: true,
      listings: Array.isArray(parsed.listings)
        ? parsed.listings.slice(0, 12).map((l: any) => ({
            nftId: l.nftId,
            name: l.name,
            collectionTitle: l.collectionTitle,
            priceSui: l.priceSui,
            royaltyPct: l.royaltyPct,
            totalCostSui: l.totalCostSui,
            sellerKioskId: l.sellerKioskId,
            nftType: l.nftType,
            requiresKioskLock: Boolean(l.requiresKioskLock),
            autoSettleSupported: Boolean(l.autoSettleSupported),
            source: l.source,
          }))
        : [],
    });
  }

  if (toolName === 'check_mint_eligibility') {
    return JSON.stringify({
      status: parsed.status,
      uiRenderedInline: true,
      collectionName: parsed.collection?.name,
      mintAccess: parsed.collection?.mintAccess,
      metadataMode: parsed.collection?.metadataMode,
      mintedCount: parsed.collection?.mintedCount,
      maxSupply: parsed.collection?.maxSupply,
      blindReveal: parsed.collection?.blindReveal || null,
      analytics: {
        floorPriceSui: parsed.analytics?.floorPriceSui ?? null,
        totalVolumeSui: parsed.analytics?.totalVolumeSui ?? 0,
        uniqueHolders: parsed.analytics?.uniqueHolders ?? 0,
        listedCount: parsed.analytics?.listedCount ?? 0,
        salesCount: parsed.analytics?.salesCount ?? 0,
      },
      eligibility: {
        allowed: Boolean(parsed.eligibility?.allowed),
        needsInviteCode: Boolean(parsed.eligibility?.needsInviteCode),
        effectivePriceSui: parsed.eligibility?.effectivePriceSui ?? 0,
        activePhase: parsed.eligibility?.activePhase
          ? {
              name: parsed.eligibility.activePhase.name,
              priceSui: parsed.eligibility.activePhase.priceSui,
              scheduleState: parsed.eligibility.activePhase.scheduleState,
              eligible: parsed.eligibility.activePhase.eligible,
            }
          : null,
        nextPhaseName: parsed.eligibility?.nextPhaseName || null,
        nextPhaseStartsAtMs: parsed.eligibility?.nextPhaseStartsAtMs || null,
        reasons: parsed.eligibility?.reasons || [],
      },
    });
  }

  if (toolName === 'reveal_nft_collection') {
    return JSON.stringify({
      status: parsed.status,
      collectionName: parsed.collectionName,
      revealedCount: parsed.revealedCount ?? 0,
      onChainRevealedCount: parsed.onChainRevealedCount ?? 0,
      pendingHolderSyncCount: parsed.pendingHolderSyncCount ?? 0,
      uiReceiptDisplayed: Boolean(parsed.digest),
    });
  }

  if (
    toolName === 'get_best_swap_quote' ||
    toolName === 'quote_cetus_swap' ||
    toolName === 'quote_aftermath_swap' ||
    toolName === 'quote_7k_swap' ||
    toolName === 'quote_bluefin_swap'
  ) {
    const best = parsed.bestRoute || {};
    return JSON.stringify({
      network: parsed.network,
      quoteNetwork: parsed.quoteNetwork,
      fromAsset: parsed.fromToken?.symbol || best.fromAsset,
      toAsset: parsed.toToken?.symbol || best.toAsset,
      inputAmount: parsed.inputAmount,
      bestProtocol: best.protocol,
      executionStrategy: best.executionStrategy,
      estimatedOutput: best.estimatedOutput,
      minOutput: best.minOutput,
      effectivePrice: best.effectivePrice,
      priceImpactBps: best.priceImpactBps,
      executableOnActiveNetwork: best.executableOnActiveNetwork,
      blendedLegs: Array.isArray(best.blendedLegs)
        ? best.blendedLegs.map((l: any) => ({
            protocol: l.protocol,
            weightPct: l.weightPct,
            estimatedOutput: l.estimatedOutput,
          }))
        : undefined,
      blendedImprovementBps: best.blendedImprovementBps,
      venuesCompared: Array.isArray(parsed.allRoutes)
        ? parsed.allRoutes.map((r: any) => ({
            protocol: r.protocol,
            estimatedOutput: r.estimatedOutput,
            executableOnActiveNetwork: r.executableOnActiveNetwork,
          }))
        : [],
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
      ...(parsed.newsSentiment
        ? {
            newsSentiment: {
              score: parsed.newsSentiment.sentimentScore,
              label: parsed.newsSentiment.sentimentLabel,
              shockFlag: Boolean(parsed.newsSentiment.shockFlag),
              shockReason: parsed.newsSentiment.shockReason || null,
              eventType: parsed.newsSentiment.dominantEventType,
              scoringEngine: parsed.newsSentiment.scoringEngine,
            },
          }
        : {}),
      ...(parsed.mlSignal
        ? {
            mlPatternModel: {
              regime: parsed.mlSignal.regime,
              p15Pct: parsed.mlSignal.predictedPctP15,
              p50Pct: parsed.mlSignal.predictedPctP50,
              p85Pct: parsed.mlSignal.predictedPctP85,
              analogWinRatePct: parsed.mlSignal.analogs?.winRatePct ?? null,
              analogSamples: parsed.mlSignal.analogs?.sampleCount ?? 0,
              oosBandCoveragePct:
                parsed.mlSignal.backtestSummary?.horizon24h?.empiricalBandCoveragePct ?? null,
            },
          }
        : {}),
      ...(parsed.noviceTradePlan
        ? {
            noviceTradePlan: {
              verdict: parsed.noviceTradePlan.verdict,
              verdictTitle: parsed.noviceTradePlan.verdictTitle,
              verdictReason: parsed.noviceTradePlan.verdictReason,
              dailyTargetUsd: parsed.noviceTradePlan.dailyGoal?.targetUsd,
              realismStatus: parsed.noviceTradePlan.dailyGoal?.realismStatus,
              suggestedPositionUsd: parsed.noviceTradePlan.sizing?.suggestedPositionUsd,
              entryPriceUsd: parsed.noviceTradePlan.sizing?.entryPriceUsd,
              takeProfitUsd: parsed.noviceTradePlan.sizing?.takeProfitUsd,
              stopLossUsd: parsed.noviceTradePlan.sizing?.stopLossUsd,
              netRiskRewardRatio: parsed.noviceTradePlan.sizing?.netRiskRewardRatio,
              expectedNetProfitUsd: parsed.noviceTradePlan.sizing?.expectedNetProfitUsd,
              maxLossAtStopUsd: parsed.noviceTradePlan.sizing?.maxLossAtStopUsd,
              beginnerGuidance: parsed.noviceTradePlan.beginnerGuidance,
            },
            uiTradePlanCardRendered: true,
          }
        : {}),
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

  if (
    (toolName === 'get_autopilot_status' ||
      toolName === 'start_autopilot_session' ||
      toolName === 'run_autopilot_scan' ||
      toolName === 'pause_autopilot_to_yield' ||
      toolName === 'recall_autopilot_session') &&
    parsed.cockpit?.kind === 'autopilot_cockpit'
  ) {
    const c = parsed.cockpit;
    return JSON.stringify({
      ok: true,
      uiAutopilotCockpitRendered: true,
      mode: c.mode,
      paperTrade: c.paperTrade,
      riskTier: c.riskTier,
      initialDepositUsd: c.initialDepositUsd,
      currentEquityUsd: c.currentEquityUsd,
      totalPnlUsd: c.totalPnlUsd,
      accruedYieldUsd: c.accruedYieldUsd,
      realizedTradePnlUsd: c.realizedTradePnlUsd,
      dailyTargetUsd: c.dailyTargetUsd,
      dailyGoalRealismNote: c.dailyGoalRealismNote,
      safeHarbor: {
        protocolLabel: c.safeHarbor?.protocolLabel,
        apyPct: c.safeHarbor?.apyPct,
        allocationPct: c.safeHarbor?.allocationPct,
        projectedDailyYieldUsd: c.safeHarbor?.projectedDailyYieldUsd,
      },
      cioDecision: {
        regime: c.cioDecision?.regime,
        confidence: c.cioDecision?.confidence,
        safeHarborPct: c.cioDecision?.safeHarborPct,
        spotMomentumPct: c.cioDecision?.spotMomentumPct,
        rangeGridPct: c.cioDecision?.rangeGridPct,
        reasoningSummary: c.cioDecision?.reasoningSummary,
      },
      openPositionsCount: Array.isArray(c.openPositions) ? c.openPositions.length : 0,
      qualifyingWatchlist: Array.isArray(c.watchlist)
        ? c.watchlist
            .filter((w: any) => w.qualifiesForMicroMargin)
            .map((w: any) => `${w.symbol} (+${w.netEdgeAfterFeesPct}% net)`)
        : [],
      instruction:
        'The interactive AutopilotCockpit card is already visible on screen. Reply concisely in 2-3 sentences: be honest about daily-return realism without lecturing, highlight the Safe Harbor yield protocol & APY keeping idle liquidity earning, note whether any asset currently clears positive micro-margin after fees, and point the user to the 1-click Stake / Pause / Recall controls on the card.',
    });
  }

  if (toolName === 'stellar_get_zk_vault') {
    const v = parsed.vault;
    return JSON.stringify({
      exists: parsed.exists,
      network: parsed.network,
      vaultContractId: parsed.vaultContractId,
      explorerVaultUrl: parsed.explorerVaultUrl,
      tokens: Array.isArray(parsed.tokens)
        ? parsed.tokens.map((t: any) => ({
            symbol: t.symbol,
            formattedBalance: t.formattedBalance,
            valueUsd: t.valueUsd,
          }))
        : [],
      ...(v
        ? {
            nativeBalanceXlm: v.nativeBalanceXlm,
            nativeValueUsd: v.nativeValueUsd,
            maxTxXlm: v.maxTxXlm,
            remainingDailyXlm: v.remainingDailyXlm,
            dailyCapXlm: v.dailyCapXlm,
            txCount: v.txCount,
            paused: v.paused,
          }
        : {}),
      ...(parsed.guidedReply ? { guidedReply: parsed.guidedReply } : {}),
    });
  }

  if (toolName === 'stellar_prepare_zk_transfer') {
    if (parsed.status === 'REQUIRES_CLIENT_STELLAR_ZK_PROOF') {
      const autoExec = Boolean(parsed.pendingStellarZkIntent?.autoExecute);
      return JSON.stringify({
        status: 'REQUIRES_CLIENT_STELLAR_ZK_PROOF',
        executed: false,
        pendingStellarZkIntent: parsed.pendingStellarZkIntent,
        ...(parsed.guidedReply ? { guidedReply: parsed.guidedReply } : {}),
        instruction: autoExec
          ? 'CRITICAL: Autonomous on-device execution is starting immediately — do NOT write an upfront breakdown and do NOT ask the user to tap any button or Passkey. Reply in 1 short sentence confirming you are sending it now.'
          : 'CRITICAL: This external Stellar transfer has NOT been sent yet. NEVER claim it is sent or confirmed. Ask the user concisely to confirm on screen.',
      });
    }
    if (parsed.status === 'REQUIRES_CLIENT_NEAR_INTENTS_SWAP') {
      const autoExec = Boolean(parsed.pendingNearIntentsSwap?.autoExecute);
      return JSON.stringify({
        status: 'REQUIRES_CLIENT_NEAR_INTENTS_SWAP',
        executed: false,
        pendingNearIntentsSwap: parsed.pendingNearIntentsSwap,
        ...(parsed.guidedReply ? { guidedReply: parsed.guidedReply } : {}),
        instruction: autoExec
          ? 'CRITICAL: Autonomous NEAR Intents auto-bridge + Stellar ZK Vault transfer is starting immediately — NEVER write an upfront breakdown of reserves/amounts/steps, NEVER tell the user to go to Settings, and NEVER ask them to tap Passkey or any button. Reply in 1 short sentence saying you are bridging and sending it now.'
          : 'CRITICAL: This external off-platform transfer requires Passkey approval — NEVER claim it is sent yet. Ask concisely to tap Authorize on screen.',
      });
    }
  }

  if (toolName === 'near_intents_prepare_swap') {
    if (parsed.status === 'REQUIRES_CLIENT_NEAR_INTENTS_SWAP') {
      const autoExec = Boolean(parsed.pendingNearIntentsSwap?.autoExecute);
      return JSON.stringify({
        status: 'REQUIRES_CLIENT_NEAR_INTENTS_SWAP',
        executed: false,
        pendingNearIntentsSwap: parsed.pendingNearIntentsSwap,
        ...(parsed.guidedReply ? { guidedReply: parsed.guidedReply } : {}),
        instruction: autoExec
          ? 'CRITICAL: Autonomous NEAR Intents execution is starting immediately — do NOT write an upfront breakdown and do NOT ask the user to tap Passkey or any button. Reply in 1 short sentence confirming execution is underway.'
          : 'CRITICAL: This external cross-chain NEAR Intents swap has NOT been funded yet. NEVER claim it is settled or completed. Ask the user concisely to confirm on screen.',
      });
    }
    if (parsed.status === 'REQUIRES_CLIENT_STELLAR_ZK_PROOF') {
      const autoExec = Boolean(parsed.pendingStellarZkIntent?.autoExecute);
      return JSON.stringify({
        status: 'REQUIRES_CLIENT_STELLAR_ZK_PROOF',
        executed: false,
        pendingStellarZkIntent: parsed.pendingStellarZkIntent,
        ...(parsed.guidedReply ? { guidedReply: parsed.guidedReply } : {}),
        instruction: autoExec
          ? 'CRITICAL: Autonomous Stellar execution is starting immediately — reply in 1 short sentence confirming you are sending it now.'
          : 'CRITICAL: This external Stellar transfer has NOT been sent yet. Ask the user to confirm on screen.',
      });
    }
  }

  if (toolName === 'stellar_get_history') {
    return JSON.stringify({
      network: parsed.network,
      vaultContractId: parsed.vaultContractId,
      totalCount: parsed.totalCount,
      transactions: Array.isArray(parsed.transactions) ? parsed.transactions.slice(0, 6) : [],
      vaultEvents: Array.isArray(parsed.vaultEvents) ? parsed.vaultEvents.slice(0, 6) : [],
      explorerVaultUrl: parsed.explorerVaultUrl,
      ...(parsed.guidedReply ? { guidedReply: parsed.guidedReply } : {}),
    });
  }

  if (toolName === 'stellar_coingecko_market') {
    return JSON.stringify(parsed);
  }

  if (toolName === 'stellar_testnet_faucet') {
    return JSON.stringify({
      ok: parsed.ok,
      network: parsed.network,
      vaultContractId: parsed.vaultContractId,
      amountXlm: parsed.amountXlm,
      txHash: parsed.txHash,
      explorerUrl: parsed.explorerUrl,
    });
  }

  if (toolName === 'stellar_manage_alerts') {
    return JSON.stringify(parsed);
  }

  if (toolName === 'coingecko_mcp_execute' || toolName === 'coingecko_mcp_search_docs') {
    if (parsed.status === 'recoverable_syntax_error') {
      return JSON.stringify({
        status: 'recoverable_syntax_error',
        retryable: true,
        diagnostics: parsed.diagnostics,
        hint: parsed.hint,
        verifiedSdkMethods: parsed.verifiedSdkMethods,
      });
    }
    const rawResult =
      parsed.parsed !== undefined ? JSON.stringify(parsed.parsed) : String(parsed.rawText || '');
    const clipped = rawResult.length > 2600 ? `${rawResult.slice(0, 2600)}…[truncated]` : rawResult;
    return JSON.stringify({
      ok: parsed.ok !== false,
      toolName: parsed.toolName || toolName,
      queryType: parsed.queryType || undefined,
      endpoint: parsed.endpoint,
      mode: parsed.mode,
      data: clipped,
      attribution:
        parsed.attribution ||
        'Data powered by CoinGecko Official MCP Server (https://docs.coingecko.com/ai-integration/mcp-server)',
    });
  }

  if (toolName === 'render_data_visualization') {
    const spec =
      parsed.kind === 'echarts_visualization'
        ? parsed
        : parsed.chartSpec?.kind === 'echarts_visualization'
          ? parsed.chartSpec
          : null;
    if (spec) {
      return JSON.stringify({
        kind: 'echarts_visualization',
        uiChartRendered: true,
        chartId: spec.chartId,
        chartType: spec.chartType,
        variant: spec.variant,
        title: spec.title,
        subtitle: spec.subtitle,
        unit: spec.unit,
        source: spec.source,
        preset: spec.preset,
        summaryStats: Array.isArray(spec.summaryStats) ? spec.summaryStats.slice(0, 4) : undefined,
        alternateViewLabels: Array.isArray(spec.alternateViews)
          ? spec.alternateViews.map((v: any) => v.label)
          : undefined,
        instruction: `Interactive Apache ECharts 6 ${String(spec.chartType || '').replace(/_/g, ' ')} visualization is now rendered on screen. Summarize the key takeaway in 1-2 crisp sentences without repeating raw data arrays.`,
      });
    }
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

const EXTRA_WALLET_METADATA_RE =
  /\b(?:0x|address|object\s*id|vault\s*id|deposit|handle|suins|domain|usd|dollar|ngn|naira|eur|gbp|fiat|worth|value|price|policy|limit|budget|cap)\b/i;

/**
 * True when a user prompt is a pure live wallet/vault balance query eligible for
 * the zero-LLM direct on-chain balance fast path (no extra valuation, address,
 * SuiNS handle, policy metadata, or mutating action requested).
 */
export function isPureLiveBalanceFastPathEligible(userInput: string): boolean {
  const clean = String(userInput || '').trim();
  if (!clean) return false;
  if (EXTRA_WALLET_METADATA_RE.test(clean)) return false;
  return isDirectWalletBalanceQuery(clean);
}

export interface PureSuiPriceFastPathParams {
  currency: string;
  suiAmount?: number;
  fiatAmount?: number;
  includeWalletValuation: boolean;
}

const COMPOUND_FASTPATH_BLOCK_RE =
  /\b(?:and\s+then|then\b|after\s+that|also\b|remember\b|forget\b|if\b|when\b)\b|(?:\band\b.*\b(?:send|transfer|swap|buy|sell|launch|mint|deposit|withdraw|check|show|remember|forget|plot|chart|predict|forecast)\b)/i;

const PRICE_FASTPATH_DISQUALIFIER_RE =
  /\b(?:send|transfer|pay|tip|wire|withdraw|swap|exchange|trade|buy|sell|launch|deploy|mint|deposit|fund|top\s*up|stage|unstage|sweep|limit\s*order|cancel|allowlist|whitelist|history|transactions?|txs?|predict|prediction|forecast|outlook|projection|scenario|chart|graph|plot|diagram|visuali[sz]e?|pie\b|donut|treemap|sunburst|sankey|chord|radar|gauge|heatmap|boxplot|funnel|scatter|bubble|matrix|candle|candlestick|ohlc|analyze|analysis|technical|rsi|macd|ema|sma|bollinger|tvl|defi|pools?|order\s*book|deepbook|nft|kiosk|floor\s*price|deep|wal|walrus|usdc|dbusdc|usdt|dbusdt|btc|dbtc|eth|sol|pepe|goldman|cetus|navi|navx|turbos|suilend|bluefin|scallop)\b|\$[a-z]{2,10}\b/i;

const FIAT_CURRENCY_PATTERNS: Array<{ code: string; re: RegExp }> = [
  { code: 'NGN', re: /(?:₦|\b(?:ngn|naira)\b)/i },
  { code: 'EUR', re: /(?:€|\b(?:eur|euros?)\b)/i },
  { code: 'GBP', re: /(?:£|\b(?:gbp|pounds?|sterling)\b)/i },
  { code: 'CAD', re: /\b(?:cad|canadian\s+dollars?)\b/i },
  { code: 'AUD', re: /\b(?:aud|australian\s+dollars?)\b/i },
  { code: 'JPY', re: /(?:¥|\b(?:jpy|yen)\b)/i },
  { code: 'KES', re: /\b(?:kes|shillings?)\b/i },
  { code: 'INR', re: /(?:₹|\b(?:inr|rupees?)\b)/i },
  { code: 'ZAR', re: /\b(?:zar|rand)\b/i },
  { code: 'GHS', re: /\b(?:ghs|cedis?)\b/i },
  { code: 'USD', re: /(?:\$(?=\s*\d)|\b(?:usd|us\s+dollars?|dollars?|bucks)\b)/i },
];

function detectFiatCurrencyCode(text: string): string {
  for (const { code, re } of FIAT_CURRENCY_PATTERNS) {
    if (re.test(text)) return code;
  }
  return 'USD';
}

/**
 * Parses unambiguous pure SUI spot price, SUI <-> fiat conversion, and own-wallet SUI valuation
 * requests for the zero-LLM direct price fast path. Returns `null` on compound, mutating,
 * non-SUI, chart, TA, or forecast queries.
 */
export function parsePureSuiPriceFastPath(userInput: string): PureSuiPriceFastPathParams | null {
  const clean = String(userInput || '').trim();
  if (!clean || clean.length > 140) return null;
  if (!/\bsui\b/i.test(clean)) return null;
  if (COMPOUND_FASTPATH_BLOCK_RE.test(clean)) return null;
  if (PRICE_FASTPATH_DISQUALIFIER_RE.test(clean)) return null;
  if (/@[a-z0-9_-]{2,}|\.sui\b|0x[a-f0-9]{6,}/i.test(clean)) return null;

  const currency = detectFiatCurrencyCode(clean);

  // 1. Own wallet SUI valuation ("How much is my SUI worth in USD/NGN?", "What's my SUI balance worth?")
  if (
    /\bmy\s+(?:sui(?:\s+(?:balance|holdings?|bag))?|(?:wallet|vault|iwallet)\s+sui)\b/i.test(clean) &&
    /\b(?:worth|value|valued|in\s+(?:usd|dollars?|ngn|naira|eur|euros?|gbp|pounds?|cad|aud|jpy|kes|inr|zar|ghs|fiat))\b/i.test(
      clean
    )
  ) {
    return {
      currency,
      includeWalletValuation: true,
    };
  }

  // 2. Fiat -> SUI conversion ("How much is $25 in SUI?", "50 USD in SUI", "50000 naira in SUI", "How much SUI is $10?")
  const fiatSymbolToSui = clean.match(
    /(?:([$€£₦¥₹])\s*([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)|([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)\s*(usd|dollars?|bucks|ngn|naira|eur|euros?|gbp|pounds?|cad|aud|jpy|yen|kes|inr|rupees?|zar|ghs))\b/i
  );
  if (
    fiatSymbolToSui &&
    /\b(?:in|to|of|worth\s+of|into|for|gets?\s+(?:me\s+)?|buy)\s+sui\b|\bhow\s+much\s+sui\b/i.test(clean)
  ) {
    const rawNum = (fiatSymbolToSui[2] || fiatSymbolToSui[3] || '').replace(/,/g, '');
    const fiatAmount = Number(rawNum);
    if (Number.isFinite(fiatAmount) && fiatAmount > 0) {
      return {
        currency,
        fiatAmount,
        includeWalletValuation: false,
      };
    }
  }

  // 3. SUI -> Fiat conversion ("How much is 10 SUI in NGN?", "25.5 SUI in USD", "10 SUI to EUR", "What is 5 SUI worth?")
  const suiAmountMatch = clean.match(/\b([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)\s+sui\b/i);
  if (suiAmountMatch) {
    const suiAmount = Number(suiAmountMatch[1]!.replace(/,/g, ''));
    const asksValuation =
      /\b(?:worth|value|price|rate|cost|in\s+(?:usd|dollars?|ngn|naira|eur|euros?|gbp|pounds?|cad|aud|jpy|yen|kes|inr|rupees?|zar|ghs|fiat)|to\s+(?:usd|dollars?|ngn|naira|eur|euros?|gbp|pounds?|cad|aud|jpy|yen|kes|inr|rupees?|zar|ghs))\b/i.test(
        clean
      ) || /\bhow\s+much\s+is\s+[0-9]/i.test(clean);
    if (asksValuation && Number.isFinite(suiAmount) && suiAmount > 0) {
      return {
        currency,
        suiAmount,
        includeWalletValuation: false,
      };
    }
    return null;
  }

  // 4. Direct SUI spot price ("What's the price of SUI?", "SUI price in NGN", "What is SUI trading at?")
  const isSpotPrice =
    /\b(?:price|spot\s*price|live\s*price|current\s*price|market\s*price|rate|trading\s+at|market\s*cap|24h\s+(?:change|high|low|volume)|value\s+of\s+sui)\b/i.test(
      clean
    ) ||
    /^(?:what(?:'s|\s+is)\s+)?sui(?:\s+at|\s+worth)?(?:\s+in\s+[a-z]{3,10})?\s*\??$/i.test(clean) ||
    /\bhow\s+much\s+is\s+(?:1\s+|one\s+|a\s+)?sui\b/i.test(clean);

  if (isSpotPrice && !/\bdo\s+i\s+(?:have|hold)\b/i.test(clean)) {
    return {
      currency,
      includeWalletValuation: false,
    };
  }

  return null;
}

export interface PureHistoryFastPathParams {
  targetUser?: string;
}

const HISTORY_FASTPATH_DISQUALIFIER_RE =
  /\b(?:send|transfer|pay|tip|wire|withdraw|swap|convert|exchange|buy|sell|launch|mint|deposit|cancel|limit|order\s*book|deepbook|chart|graph|plot|diagram|visuali[sz]e?|sankey|chord|calendar|heatmap|treemap|pie\b|donut|bar\s*chart|predict|forecast|analyze|analysis|row\s*#?\d+|#\d+|number\s+\d+|first|second|third|fourth|fifth|last\s+(?:one|tx|transaction|transfer|swap|trade)|tell\s+me\s+about|explain|summarize|inspect|details?\s+(?:of|for|on|about)|how\s+much\s+did\s+i)\b/i;

const DIRECT_HISTORY_QUERY_RE =
  /\b(?:(?:show|pull\s+up|open|get|fetch|check|view|display|list|see)\s+(?:me\s+)?(?:(?:my|the|our|recent|latest|past|on[- ]?chain|transaction|iwallet|vault|account)\s+)*(?:history|transactions?|txs?|activity|activities|receipts?|ledger)|(?:my|recent|latest|on[- ]?chain)\s+(?:transaction\s+|on[- ]?chain\s+|iwallet\s+|vault\s+)?(?:history|transactions?|txs?|activity|activities)|(?:@[a-z0-9_-]{2,}|[a-z0-9-]{2,}\.iwallet\.sui)(?:'s|’s)?\s+(?:recent\s+|on[- ]?chain\s+|transaction\s+)?(?:history|transactions?|txs?|activity|activities)|(?:history|transactions?|txs?|activity)\s+(?:for|of)\s+(?:@[a-z0-9_-]{2,}|[a-z0-9-]{2,}\.iwallet\.sui))\b/i;

/**
 * Parses direct on-chain transaction history pulls ("Show my history", "Show @david's history")
 * for the zero-LLM direct history fast path. Excludes row follow-ups, analytics, and compound turns.
 */
export function parsePureHistoryFastPath(userInput: string): PureHistoryFastPathParams | null {
  const clean = String(userInput || '').trim();
  if (!clean || clean.length > 140) return null;
  if (COMPOUND_FASTPATH_BLOCK_RE.test(clean)) return null;
  if (HISTORY_FASTPATH_DISQUALIFIER_RE.test(clean)) return null;
  if (!DIRECT_HISTORY_QUERY_RE.test(clean)) return null;

  const domainMatch = clean.match(/\b([a-z0-9-]{2,}\.iwallet\.sui)\b/i);
  if (domainMatch) {
    return { targetUser: domainMatch[1]!.toLowerCase() };
  }
  const handleMatch = clean.match(/(@[a-z0-9_-]{2,})\b/i);
  if (handleMatch) {
    return { targetUser: handleMatch[1]!.toLowerCase() };
  }
  return {};
}

export type PureDeepBookReadFastPath =
  | { tool: 'get_deepbook_pools'; args: Record<string, never> }
  | {
      tool: 'get_deepbook_quote';
      args: { fromAsset: string; toAsset: string; amount: number };
    }
  | {
      tool: 'get_best_swap_quote';
      args: {
        fromAsset: string;
        toAsset: string;
        amount: number;
        preferredProtocol?:
          | 'cetus_aggregator'
          | 'aftermath_router'
          | 'sevenk_aggregator'
          | 'bluefin_spot'
          | 'deepbook_v3'
          | 'blended'
          | 'flowx';
      };
    }
  | {
      tool: 'get_deepbook_orderbook';
      args: { poolKey?: string; baseAsset?: string; quoteAsset?: string; ticks: number };
    }
  | { tool: 'get_deepbook_orders'; args: { poolKey?: string } };

const DEEPBOOK_READ_DISQUALIFIER_RE =
  /\b(?:place|submit|execute|buy|sell|cancel|withdraw|send|transfer|launch|mint|deposit|chart|graph|plot|diagram|visuali[sz]e?|funnel|heatmap|sankey|bar\s*chart|predict|forecast|analyze|analysis|rsi|macd|remember|forget)\b/i;

const DEEPBOOK_ASSET_TOKEN = '(?:SUI|DEEP|DBUSDC|USDC|DBUSDT|USDT|WAL|DBTC|BTC)';
const SPOT_QUOTE_ASSET_TOKEN =
  '(?:0x[0-9a-fA-F]{1,64}::[A-Za-z_][A-Za-z0-9_]*::[A-Za-z_][A-Za-z0-9_]*|[A-Za-z][A-Za-z0-9]{1,14})';
const NON_TOKEN_STOPWORDS = new Set([
  'FOR',
  'THE',
  'BEST',
  'QUOTE',
  'SWAP',
  'RATE',
  'PRICE',
  'GET',
  'WHAT',
  'HOW',
  'MUCH',
  'WILL',
  'WOULD',
  'INTO',
  'FROM',
  'WITH',
  'ONLY',
  'USING',
  'EXCLUSIVELY',
  'VIA',
  'ON',
  'AFTERMATH',
  'BLUEFIN',
  'DEEPBOOK',
  'BLENDED',
  'SPLIT',
  'ROUTE',
  'TODAY',
  'NOW',
]);

function detectExclusiveQuoteProtocol(
  clean: string
):
  | 'cetus_aggregator'
  | 'aftermath_router'
  | 'sevenk_aggregator'
  | 'bluefin_spot'
  | 'deepbook_v3'
  | 'blended'
  | undefined {
  const venuePrefix = '(?:on|via|using|through|exclusively\\s+(?:on|via|using)|only\\s+(?:on|via|using)|from)';
  const mentionsCetus = new RegExp(
    `(?:\\b${venuePrefix}\\s+cetus\\b|\\bcetus\\s+(?:aggregator|dex|pool|clmm|agent|route|quote)\\b)`,
    'i'
  ).test(clean);
  const mentionsAftermath = new RegExp(
    `(?:\\b${venuePrefix}\\s+aftermath\\b|\\baftermath\\s+(?:router|dex|pool|agent|route|quote)\\b)`,
    'i'
  ).test(clean);
  const mentions7k = new RegExp(
    `(?:\\b${venuePrefix}\\s+(?:7k|sevenk)\\b|\\b(?:7k|sevenk)\\s+(?:aggregator|dex|agent|route|quote)\\b)`,
    'i'
  ).test(clean);
  const mentionsBluefin = new RegExp(
    `(?:\\b${venuePrefix}\\s+bluefin\\b|\\bbluefin\\s+(?:spot|dex|pool|clmm|agent|route|quote)\\b)`,
    'i'
  ).test(clean);
  const mentionsDeepBook = new RegExp(
    `(?:\\b${venuePrefix}\\s+(?:deepbook|deep\\s*book|clob)\\b|\\b(?:deepbook|deep\\s*book|clob)\\s+(?:v3|pool|agent|route|quote)\\b)`,
    'i'
  ).test(clean);
  const mentionsBlended = /\b(?:blended|split\s+route|split\s+swap)\b/i.test(clean);
  const count =
    Number(mentionsCetus) +
    Number(mentionsAftermath) +
    Number(mentions7k) +
    Number(mentionsBluefin) +
    Number(mentionsDeepBook);
  if (mentionsBlended && count === 0) return 'blended';
  if (count !== 1) return undefined;
  if (mentionsCetus) return 'cetus_aggregator';
  if (mentionsAftermath) return 'aftermath_router';
  if (mentions7k) return 'sevenk_aggregator';
  if (mentionsBluefin) return 'bluefin_spot';
  if (mentionsDeepBook) return 'deepbook_v3';
  return undefined;
}

/**
 * Parses unambiguous read-only Spot Aggregator & DeepBook V3 queries (multi-venue quotes,
 * exclusive venue quotes, DeepBook pools, L2 orderbook, open orders) for direct zero-LLM
 * execution. Never matches mutating swap/order execution prompts.
 */
export function parsePureDeepBookReadFastPath(userInput: string): PureDeepBookReadFastPath | null {
  const clean = String(userInput || '').trim();
  if (!clean || clean.length > 200) return null;
  if (COMPOUND_FASTPATH_BLOCK_RE.test(clean)) return null;
  if (DEEPBOOK_READ_DISQUALIFIER_RE.test(clean)) return null;
  if (
    DOMAIN_PATTERNS.stellar_rail.test(clean) &&
    !SUI_RAIL_EXPLICIT_RE.test(clean)
  ) {
    return null;
  }

  // 1. Open orders / BalanceManager inspection
  if (
    /\b(?:open\s+orders?|my\s+(?:deepbook|deep\s*book|clob)\s+orders?|deepbook\s+(?:open\s+)?orders?|balance\s*manager)\b/i.test(
      clean
    ) &&
    !/\blimit\s+order\b/i.test(clean)
  ) {
    const pairMatch = clean.match(
      new RegExp(`\\b(${DEEPBOOK_ASSET_TOKEN})\\s*[_/\\-]\\s*(${DEEPBOOK_ASSET_TOKEN})\\b`, 'i')
    );
    return {
      tool: 'get_deepbook_orders',
      args: pairMatch
        ? { poolKey: `${pairMatch[1]!.toUpperCase()}_${pairMatch[2]!.toUpperCase()}` }
        : {},
    };
  }

  // 2. Pools list
  if (
    /\b(?:deepbook|deep\s*book|clob)\b/i.test(clean) &&
    /\bpools?\b/i.test(clean) &&
    !/\b(?:quote|order\s*book|l2|level\s*2|swap|convert|exchange)\b/i.test(clean)
  ) {
    return { tool: 'get_deepbook_pools', args: {} };
  }

  // 3. Level-2 orderbook
  if (/\b(?:order\s*book|l2\s*(?:book|order\s*book)?|level\s*2\s*(?:book|order\s*book)?|bids?\s+and\s+asks?)\b/i.test(clean)) {
    const pairMatch = clean.match(
      new RegExp(
        `\\b(${DEEPBOOK_ASSET_TOKEN})\\s*(?:[_/\\-]|\\s+to\\s+|\\s+for\\s+)\\s*(${DEEPBOOK_ASSET_TOKEN})\\b`,
        'i'
      )
    );
    if (pairMatch) {
      return {
        tool: 'get_deepbook_orderbook',
        args: {
          baseAsset: pairMatch[1]!.toUpperCase(),
          quoteAsset: pairMatch[2]!.toUpperCase(),
          ticks: 10,
        },
      };
    }
    return {
      tool: 'get_deepbook_orderbook',
      args: { poolKey: 'SUI_DBUSDC', ticks: 10 },
    };
  }

  // 4. Read-only swap quote across Cetus, Aftermath, 7K, Bluefin, Blended Split & DeepBook V3
  // (must explicitly ask for a quote/estimate/simulation — NEVER imperative "swap X to Y")
  const isQuoteAsk =
    /\b(?:quote|simulate|estimate|how\s+much\s+(?:would|will|do)\s+i\s+get|what(?:'s|\s+is)\s+the\s+(?:best\s+)?(?:quote|rate|output))\b/i.test(
      clean
    );
  if (isQuoteAsk) {
    const quoteMatch = clean.match(
      new RegExp(
        `\\b([0-9]+(?:\\.[0-9]+)?)\\s*(${SPOT_QUOTE_ASSET_TOKEN})\\s+(?:to|into|for|->)\\s*(${SPOT_QUOTE_ASSET_TOKEN})\\b`,
        'i'
      )
    );
    if (quoteMatch) {
      const amount = Number(quoteMatch[1]);
      const rawFrom = quoteMatch[2]!.trim();
      const rawTo = quoteMatch[3]!.trim();
      const fromUpper = rawFrom.toUpperCase();
      const toUpper = rawTo.toUpperCase();
      const validTokens =
        !NON_TOKEN_STOPWORDS.has(fromUpper) &&
        !NON_TOKEN_STOPWORDS.has(toUpper) &&
        !rawFrom.startsWith('$') &&
        !rawTo.startsWith('$');
      if (Number.isFinite(amount) && amount > 0 && validTokens && fromUpper !== toUpper) {
        const fromAsset = rawFrom.includes('::') ? rawFrom : fromUpper;
        const toAsset = rawTo.includes('::') ? rawTo : toUpper;
        const exclusive = detectExclusiveQuoteProtocol(clean);
        if (exclusive === 'deepbook_v3') {
          return {
            tool: 'get_deepbook_quote',
            args: { fromAsset, toAsset, amount },
          };
        }
        return {
          tool: 'get_best_swap_quote',
          args: {
            fromAsset,
            toAsset,
            amount,
            ...(exclusive ? { preferredProtocol: exclusive } : {}),
          },
        };
      }
    }
  }

  return null;
}

const PERSONAL_MEMORY_TRIGGER_RE =
  /\b(?:remember|forget|recall|memor(?:y|ies)|facts?|know\s+about\s+me|prefer(?:ence|s|red)?|rule|rules|strategy|strategies|tailored\s+to\s+me|based\s+on\s+what\s+i\s+hold|brother|sister|friend|wife|husband|partner|mom|mother|dad|father|boss|colleague|contact|alias|slush|personal\s+wallet|external\s+wallet|usual|default|favorite|favourite)\b/i;

const DEEPBOOK_MUTATING_OR_PERSONAL_RE =
  /\b(?:swap|convert|exchange|place|limit\s*order|market\s*order|buy|sell|cancel|withdraw)\b/i;

/**
 * Domain-gated memory recall check: skips the 300–900ms OpenAI embedding + pgvector RPC
 * on purely objective read turns (`market_price`, `market_intel`, `chart_viz`, `nft`,
 * read-only `deepbook_trade`, self `history`) when no personal/alias/rule cues appear.
 */
export function shouldRecallMemoryForTurn(
  userInput: string,
  domains: ReadonlySet<TurnDomain>
): boolean {
  const clean = String(userInput || '').trim();
  if (!clean) return false;
  if (PERSONAL_MEMORY_TRIGGER_RE.test(clean)) return true;
  if (domains.size === 0) return true;

  for (const domain of domains) {
    if (
      domain === 'transfer' ||
      domain === 'memory_persona' ||
      domain === 'market_forecast' ||
      domain === 'launchpad_curve' ||
      domain === 'wallet_balance'
    ) {
      return true;
    }
    if (domain === 'deepbook_trade' && DEEPBOOK_MUTATING_OR_PERSONAL_RE.test(clean)) {
      return true;
    }
  }

  return false;
}

function formatCompactNumber(val: number, maxDecimals = 4): string {
  if (!Number.isFinite(val)) return '0';
  const abs = Math.abs(val);
  const decimals = abs >= 1000 ? 2 : abs >= 1 ? Math.min(maxDecimals, 4) : Math.min(maxDecimals, 6);
  return Number(val.toFixed(decimals)).toLocaleString('en-US', {
    maximumFractionDigits: decimals,
  });
}

function formatFriendlyDestLabel(parsed: Record<string, any>, fallback?: string): string {
  const handle = typeof parsed.handle === 'string' && parsed.handle.trim() ? parsed.handle.trim() : '';
  const domain = typeof parsed.domain === 'string' && parsed.domain.trim() ? parsed.domain.trim() : '';
  const display =
    typeof parsed.recipientDisplay === 'string' && parsed.recipientDisplay.trim()
      ? parsed.recipientDisplay.trim()
      : '';
  const shortAddr =
    typeof parsed.shortAddress === 'string' && parsed.shortAddress.trim()
      ? parsed.shortAddress.trim()
      : '';
  const targetAddr =
    typeof parsed.targetAddress === 'string' && parsed.targetAddress.trim()
      ? shortHex(parsed.targetAddress.trim())
      : '';
  const recipientAddr =
    typeof parsed.recipientAddress === 'string' && parsed.recipientAddress.trim()
      ? shortHex(parsed.recipientAddress.trim())
      : '';

  if (parsed.recipientType === 'external_suins' && domain) {
    return shortAddr ? `${domain} (${shortAddr})` : domain;
  }
  if (parsed.recipientType === 'external_address') {
    return shortAddr || targetAddr || 'that external Sui wallet';
  }
  if (display && !/^0x[a-fA-F0-9]{20,}$/.test(display)) return display;
  if (handle && handle !== 'External Sui Wallet') return handle;
  if (domain && !/^0x[a-fA-F0-9]{20,}$/.test(domain)) return domain;
  return shortAddr || targetAddr || recipientAddr || (fallback ? shortHex(fallback) : 'your recipient');
}

/**
 * 5B. Deterministic Short-Circuit Synthesizer.
 * Skips redundant second OpenAI completion roundtrips across structured single-tool results
 * while preserving exact chain decimals, honest present tense on device-ZK / Passkey holds,
 * and clean single-persona copy.
 */
export function tryDeterministicToolReply(
  steps: ReadonlyArray<ToolExecutionStep>,
  userInput = ''
): string | null {
  if (steps.length === 0) return null;
  const cleanInput = String(userInput || '').trim();

  if (steps.length !== 1) return null;
  const step = steps[0]!;
  if (step.tool === 'send_asset' || step.tool === 'transfer_coin') {
    const error = unwrapUserActionableToolError(step);
    if (error.errorCode === 'INSUFFICIENT_IWALLET_BALANCE' && error.reply) return error.reply;
  }
  let parsed: any = null;
  try {
    parsed = JSON.parse(step.result);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || parsed.error) return null;

  if (
    (step.tool === 'vtu_list_catalog' ||
      step.tool === 'vtu_verify_customer' ||
      step.tool === 'vtu_buy_airtime' ||
      step.tool === 'vtu_buy_data' ||
      step.tool === 'vtu_pay_utility_bill' ||
      step.tool === 'vtu_transaction_status' ||
      step.tool === 'vtu_wallet_balance') &&
    typeof parsed.guidedReply === 'string' &&
    parsed.guidedReply.trim()
  ) {
    return parsed.guidedReply.trim();
  }
  if (
    step.tool === 'naira_onramp_create' ||
    step.tool === 'naira_onramp_quote' ||
    step.tool === 'naira_offramp_create'
  ) {
    if (typeof parsed.guidedReply === 'string' && parsed.guidedReply.trim()) {
      return parsed.guidedReply.trim();
    }
    if (parsed.ok === true && typeof parsed.instructions === 'string' && parsed.instructions.trim()) {
      return parsed.instructions.trim();
    }
    if (
      parsed.ok === false &&
      (parsed.kycRequired === true ||
        parsed.needsOnrampDetails === true ||
        parsed.needsBankDetails === true) &&
      typeof parsed.message === 'string' &&
      parsed.message.trim()
    ) {
      return parsed.message.trim();
    }
  }
  if (
    (step.tool === 'naira_offramp_status' || step.tool === 'naira_onramp_status') &&
    typeof parsed.summary === 'string' &&
    parsed.summary.trim()
  ) {
    return parsed.summary.trim();
  }
  if (step.tool === 'stellar_prepare_zk_transfer' && typeof parsed.guidedReply === 'string' && parsed.guidedReply.trim()) {
    return parsed.guidedReply.trim();
  }
  if (
    (step.tool === 'near_intents_quote_swap' ||
      step.tool === 'near_intents_prepare_swap' ||
      step.tool === 'near_intents_swap_status') &&
    typeof parsed.guidedReply === 'string' &&
    parsed.guidedReply.trim()
  ) {
    return parsed.guidedReply.trim();
  }
  if (step.tool === 'stellar_get_zk_vault' && typeof parsed.guidedReply === 'string' && parsed.guidedReply.trim()) {
    return parsed.guidedReply.trim();
  }
  if (step.tool === 'stellar_testnet_faucet' && parsed.ok && parsed.txHash) {
    const link = parsed.explorerUrl ? ` ([Stellar Expert](${parsed.explorerUrl}))` : '';
    return `Funded +${parsed.amountXlm ?? 25} Testnet XLM directly into your isolated Stellar ZK Vault${link}.`;
  }

  if (step.tool === 'send_asset' || step.tool === 'transfer_coin') {
    if (
      parsed.status === 'REQUIRES_CLIENT_NEAR_INTENTS_SWAP' &&
      typeof parsed.guidedReply === 'string' &&
      parsed.guidedReply.trim()
    ) {
      return parsed.guidedReply.trim();
    }
    if (
      parsed.status === 'NEEDS_CONFIRMATION' &&
      parsed.spelledLetters &&
      parsed.domain
    ) {
      const amtPhrase = parsed.amount
        ? `${parsed.amount} ${parsed.asset || 'SUI'}`
        : String(parsed.asset || 'SUI');
      return `I couldn't find "${parsed.heard}" on-chain. Did you mean ${parsed.spelledLetters} (${parsed.handle || `@${parsed.domain.split('.')[0]}`} — ${parsed.domain}) to send ${amtPhrase}?`;
    }
    if (parsed.status === 'NEEDS_CONFIRMATION' && parsed.isExternal) {
      const amtPhrase = parsed.amount
        ? `${parsed.amount} ${parsed.asset || 'SUI'}`
        : String(parsed.asset || 'SUI');
      const destLabel = formatFriendlyDestLabel(parsed, String(step.args?.recipientAddress || ''));
      return `Nothing was sent yet. Please confirm sending ${amtPhrase} to external wallet ${destLabel} by tapping Confirm on screen or saying yes.`;
    }
    if (parsed.status === 'REQUIRES_CLIENT_ZK_PROOF') {
      const intent = parsed.pendingZkIntent || {};
      const amt = String(parsed.amount ?? intent.amount ?? step.args?.amount ?? '').trim();
      const asset = String(parsed.asset || intent.asset || step.args?.asset || 'SUI')
        .trim()
        .toUpperCase();
      const amtPhrase = amt
        ? amt.toUpperCase().endsWith(asset)
          ? amt
          : `${amt} ${asset}`
        : asset;
      const destLabel = formatFriendlyDestLabel(
        parsed,
        String(intent.recipient || step.args?.recipientAddress || '')
      );
      return `I'm sending ${amtPhrase} to ${destLabel} right now — just a moment.`;
    }
    if (parsed.digest || parsed.status === 'CONFIRMED' || parsed.status === 'success') {
      const amtPhrase =
        parsed.amountFormatted ||
        (step.args?.amount
          ? `${step.args.amount} ${String(step.args?.asset || parsed.asset || 'SUI').toUpperCase()}`
          : String(parsed.asset || 'SUI').toUpperCase());
      const destLabel = formatFriendlyDestLabel(parsed, String(step.args?.recipientAddress || ''));
      return `Sent ${amtPhrase} to ${destLabel}.`;
    }
    return null;
  }

  if (step.tool === 'prepare_policy_budget_update') {
    if (parsed.status === 'REQUIRES_PASSKEY_POLICY_BUDGET' && parsed.pendingPolicyBudget) {
      const prep = parsed.pendingPolicyBudget;
      const sym = prep.symbol || 'USDC';
      const isVaultWide = Boolean(prep.isVaultWideUsdc) || sym.toUpperCase() === 'USDC';
      return isVaultWide
        ? `I prepared your ${prep.budgetCapHuman} USDC Vault Spending Cap on screen — it applies to every token you hold in this vault by per-transaction USD value. Adjust it if you'd like and tap Authorize with Passkey.`
        : `I prepared a ${prep.budgetCapHuman} ${sym} spending budget update right on screen — you can adjust the cap directly on the card if you'd like and tap Authorize with Passkey.`;
    }
    if (parsed.status === 'ALREADY_SET' && parsed.message) {
      return String(parsed.message);
    }
    if (parsed.status === 'ok') {
      const req = parsed.requestedAsset;
      if (req) {
        if (!req.hasDedicatedPolicy && !req.isSui) {
          return `${req.symbol} doesn't have a dedicated spending budget cap yet (it currently uses the default fallback cap). Tell me what ${req.symbol} limit you want and I'll prepare a Passkey card right here.`;
        }
        return `Your ${req.symbol} spending budget cap is ${req.budgetCapHuman} ${req.symbol} (${req.remainingHuman} ${req.symbol} remaining${req.isExpired ? ', expired' : ''}). Tell me a new limit anytime to adjust it with Passkey.`;
      }
      const suiCap = parsed.activePolicy?.budgetCapSui;
      const coinList = Array.isArray(parsed.coinPolicies) ? parsed.coinPolicies : [];
      const extra =
        coinList.length > 0
          ? ` Dedicated token caps: ${coinList.map((c: any) => `${c.symbol} ${c.budgetCapHuman}`).join(', ')}.`
          : '';
      return suiCap !== undefined
        ? `Your master SUI spending cap is ${suiCap} SUI.${extra} Tell me any token and limit to adjust it right here with Passkey.`
        : 'Tell me which token and spending cap you want and I will prepare a Passkey update right here.';
    }
    return null;
  }

  if (step.tool === 'add_allowlisted_address') {
    if (parsed.status === 'REQUIRES_PASSKEY_TRUSTED_RECIPIENT' && parsed.pendingTrustedRecipient) {
      const prep = parsed.pendingTrustedRecipient;
      const destLabel =
        prep.recipientDomain && prep.shortAddress
          ? `${prep.recipientDomain} (${prep.shortAddress})`
          : prep.recipientDisplay || prep.shortAddress || 'that address';
      return prep.action === 'remove'
        ? `Ready to remove ${destLabel} from your Trusted Allowlist — tap Authorize with Passkey on screen.`
        : `Ready to add ${destLabel} to your Trusted Allowlist so future transfers won't need Passkey validation — tap Authorize with Passkey on screen.`;
    }
    if (parsed.status === 'ok' && Array.isArray(parsed.trustedRecipients)) {
      if (parsed.trustedRecipients.length === 0) {
        return 'Your Trusted Allowlist is currently empty. You can add trusted addresses in Profile or ask me to add one.';
      }
      const labels = parsed.trustedRecipients
        .map((r: any) => (r.isGasStation ? `Gas Station (${shortHex(r.recipient)})` : shortHex(r.recipient)))
        .join(', ');
      return `Your on-chain Trusted Allowlist (${parsed.trustedRecipients.length}): ${labels}.`;
    }
    return null;
  }

  if (step.tool === 'prepare_passkey_direct_send' || step.tool === 'prepare_passkey_bulk_transfer') {
    if (parsed.status === 'REQUIRES_PASSKEY_DIRECT_SEND' && parsed.pendingOwnerSend) {
      const prep = parsed.pendingOwnerSend;
      if (prep.isBulk) {
        const count = Number(prep.recipientCount || prep.bulkRecipients?.length || 0);
        return `I've got your bulk payout of ${prep.amountFormatted || prep.symbol} to ${count} recipients ready — tap Authorize with Passkey on screen to send them all in one atomic transaction.`;
      }
      const destLabel =
        prep.recipientDomain && prep.shortAddress
          ? `${prep.recipientDomain} (${prep.shortAddress})`
          : prep.recipientDomain || prep.shortAddress || 'your recipient';
      const amt = prep.amountFormatted || `${prep.amount || ''} ${prep.symbol || 'SUI'}`.trim();
      return `I've got your transfer of ${amt} to ${destLabel} ready — tap Authorize with Passkey on screen to send it.`;
    }
    return null;
  }

  if (step.tool === 'manage_bulk_payout_list') {
    if (parsed.status === 'DRAFT_CLEARED') {
      return 'Cleared your bulk payout list.';
    }
    if (parsed.status === 'DRAFT_READY' || parsed.status === 'DRAFT_UPDATED_WITH_ISSUES') {
      const items: Array<Record<string, any>> = Array.isArray(parsed.items) ? parsed.items : [];
      const totals: Array<Record<string, any>> = Array.isArray(parsed.totalsByAsset)
        ? parsed.totalsByAsset
        : [];
      const totalStr = totals.map((t) => t.totalFormatted).filter(Boolean).join(' + ');
      const issues: Array<Record<string, any>> = Array.isArray(parsed.unresolvedItems)
        ? parsed.unresolvedItems
        : [];
      if (items.length === 0 && issues.length === 0) {
        return 'Your bulk payout list is currently empty. Tell me who you want to pay and how much whenever you are ready.';
      }
      const itemSummary = items
        .slice(0, 6)
        .map((it) => `${it.recipient}: ${it.amountFormatted}`)
        .join(', ');
      const more = items.length > 6 ? ` (+${items.length - 6} more)` : '';
      const issueClause =
        issues.length > 0
          ? ` Please clarify: ${issues.map((u) => u.message).join(' ')}`
          : parsed.policyAssessment?.requiresPasskey
            ? ' When you say pay them, I will prepare a single 1-tap Passkey batch transaction.'
            : ' Say "pay them now" whenever you want me to send everything in one atomic transaction.';
      return `Your bulk payout list has ${items.length} recipient${items.length === 1 ? '' : 's'}${totalStr ? ` (${totalStr} total)` : ''}: ${itemSummary}${more}.${issueClause}`;
    }
    return null;
  }

  if (step.tool === 'execute_bulk_transfer') {
    if (parsed.status === 'REQUIRES_PASSKEY_DIRECT_SEND' && parsed.pendingOwnerSend) {
      const prep = parsed.pendingOwnerSend;
      const count = Number(parsed.recipientCount || prep.recipientCount || 0);
      const reasonLead = parsed.reason ? `${parsed.reason} ` : '';
      return `${reasonLead}I've prepared a single atomic Passkey batch payout of ${prep.amountFormatted} to ${count} recipients — tap Authorize with Passkey on screen to send them all at once.`;
    }
    if (parsed.status === 'REQUIRES_CLIENT_ZK_PROOF_BUNDLE') {
      return (
        parsed.message ||
        `I'm sending your bulk payout to all ${parsed.recipientCount || ''} recipients together in one atomic transaction right now — just a moment.`
      );
    }
    if (parsed.digest || parsed.status === 'CONFIRMED') {
      const count = Number(parsed.recipientCount || 0);
      const total = parsed.totalFormatted || 'your payout';
      return `Paid ${total} across ${count} recipient${count === 1 ? '' : 's'} atomically in one transaction.`;
    }
    return null;
  }

  if (step.tool === 'get_agent_wallet_assets' || step.tool === 'get_wallet_balance') {
    if (cleanInput) {
      if (EXTRA_WALLET_METADATA_RE.test(cleanInput)) return null;
      if (!isDirectWalletBalanceQuery(cleanInput)) return null;
    }
    if (parsed.hasIWallet === false) {
      return typeof parsed.message === 'string' && parsed.message.trim()
        ? parsed.message.trim()
        : "You don't have an active iWallet vault yet.";
    }
    const suiStr = String(
      parsed.sui?.formattedBalance || parsed.sui?.balanceFormatted || '0.00 SUI'
    ).trim();
    const usdcStr = String(
      parsed.usdc?.formattedBalance || parsed.usdc?.balanceFormatted || '0.00 USDC'
    ).trim();

    const seenSymbols = new Set<string>(['SUI', 'USDC']);
    const extraBalances: string[] = [];
    if (Array.isArray(parsed.tokens)) {
      for (const t of parsed.tokens) {
        const sym = String(t?.symbol || '').trim().toUpperCase();
        if (!sym || seenSymbols.has(sym)) continue;
        const rawDigits = String(t?.balanceRaw ?? '').replace(/[^\d]/g, '');
        const hasPositiveRaw = rawDigits ? BigInt(rawDigits) > 0n : false;
        const hasPositiveHuman = Number(t?.balanceHuman ?? t?.balance ?? 0) > 0;
        const formatted = String(t?.balanceFormatted || t?.formattedBalance || '').trim();
        const hasNonZeroFormatted = Boolean(formatted && !/^0(?:\.0+)?\b/.test(formatted));
        if (!hasPositiveRaw && !hasPositiveHuman && !hasNonZeroFormatted) continue;
        seenSymbols.add(sym);
        extraBalances.push(
          formatted || `${t?.balanceHuman ?? t?.balance ?? '0'} ${sym}`.trim()
        );
      }
    }

    const items = [suiStr, usdcStr, ...extraBalances].filter(Boolean);
    if (items.length === 0) return null;
    if (items.length === 1) return `You currently have ${items[0]}.`;
    if (items.length === 2) return `You currently have ${items[0]} and ${items[1]}.`;
    return `You currently have ${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}.`;
  }

  if (step.tool === 'get_sui_price') {
    const formattedPrice = String(parsed.formattedPrice || parsed.formattedPriceUsd || '').trim();
    if (!formattedPrice) return null;
    const changePct =
      typeof parsed.change24hPct === 'number' && Number.isFinite(parsed.change24hPct)
        ? ` (${parsed.change24hPct >= 0 ? '+' : ''}${parsed.change24hPct.toFixed(2)}% over 24h)`
        : '';

    if (parsed.walletValuation) {
      const val = parsed.walletValuation;
      if (val.hasIWallet === false) {
        return `SUI is currently ${formattedPrice}${changePct}, and you don't have an active iWallet vault yet.`;
      }
      const totalSuffix = val.formattedEstimatedTotalFiatValue
        ? ` — about ${val.formattedEstimatedTotalFiatValue} total including your USDC`
        : '';
      return `SUI is currently ${formattedPrice}${changePct}. Your ${val.formattedSuiBalance} is worth ${val.formattedSuiValue}${totalSuffix}.`;
    }
    if (parsed.suiToFiatConversion) {
      const conv = parsed.suiToFiatConversion;
      return `${conv.formattedSuiAmount} is worth ${conv.formattedFiatAmount} at ${formattedPrice} per SUI${changePct}.`;
    }
    if (parsed.fiatToSuiConversion) {
      const conv = parsed.fiatToSuiConversion;
      return `${conv.formattedFiatAmount} is about ${conv.formattedSuiAmount} at ${formattedPrice} per SUI${changePct}.`;
    }
    return `SUI is currently trading at ${formattedPrice}${changePct}.`;
  }

  if (step.tool === 'get_iwallet_onchain_history') {
    if (cleanInput && HISTORY_FASTPATH_DISQUALIFIER_RE.test(cleanInput)) {
      return null;
    }
    if (!Array.isArray(parsed.transactions)) return null;
    const count = parsed.transactions.length;
    const isSelf = parsed.isSelf !== false;
    const label = parsed.handle || parsed.suinsName || 'that account';
    if (count === 0) {
      return isSelf
        ? 'I checked Sui on-chain and there are no recent transactions for your vault yet.'
        : `I checked Sui on-chain and there are no recent transactions for ${label} yet.`;
    }
    const txWord = count === 1 ? 'transaction' : 'transactions';
    return isSelf
      ? `I've pulled up your recent Sui history on screen — ${count} ${txWord} loaded.`
      : `I've pulled up ${label}'s recent Sui history on screen — ${count} ${txWord} loaded.`;
  }

  if (
    step.tool === 'get_best_swap_quote' ||
    step.tool === 'quote_cetus_swap' ||
    step.tool === 'quote_aftermath_swap' ||
    step.tool === 'quote_7k_swap' ||
    step.tool === 'quote_bluefin_swap' ||
    (step.tool === 'get_deepbook_quote' && parsed.bestRoute)
  ) {
    const best = parsed.bestRoute || {};
    const inputAmt = Number(parsed.inputAmount ?? best.inputAmount);
    const estOut = Number(best.estimatedOutput);
    const minOut = Number(best.minOutput);
    const fromAsset = String(parsed.fromToken?.symbol || best.fromAsset || '').toUpperCase();
    const toAsset = String(parsed.toToken?.symbol || best.toAsset || '').toUpperCase();
    if (!fromAsset || !toAsset || !Number.isFinite(inputAmt) || !(estOut > 0)) return null;
    const labelMap: Record<string, string> = {
      cetus_aggregator: 'Cetus Aggregator',
      aftermath_router: 'Aftermath Router',
      sevenk_aggregator: '7K Aggregator',
      bluefin_spot: 'Bluefin Spot',
      deepbook_v3: 'DeepBook V3',
      blended: 'Blended Split',
      flowx: 'FlowX',
    };
    const isBlended = best.protocol === 'blended' && Array.isArray(best.blendedLegs) && best.blendedLegs.length > 0;
    const gainNote =
      isBlended && typeof best.blendedImprovementBps === 'number' && best.blendedImprovementBps > 0
        ? `, +${best.blendedImprovementBps} bps vs single venue`
        : '';
    const venueSummary = isBlended
      ? `Blended Split (${best.blendedLegs
          .map((l: any) => `${l.weightPct}% ${labelMap[String(l.protocol)] || String(l.protocol)}`)
          .join(' + ')}${gainNote})`
      : labelMap[String(best.protocol)] || String(best.protocol || 'best venue');
    const allSingleRoutes = Array.isArray(parsed.allRoutes)
      ? parsed.allRoutes.filter((r: any) => r?.protocol && r.protocol !== 'blended')
      : [];
    const comparedCount = allSingleRoutes.length || (Array.isArray(parsed.allRoutes) ? parsed.allRoutes.length : 1);
    const comparisonTail =
      allSingleRoutes.length >= 2
        ? ` Compared: ${allSingleRoutes
            .slice(0, 4)
            .map(
              (r: any) =>
                `${labelMap[String(r.protocol)] || String(r.protocol)} (~${formatCompactNumber(Number(r.estimatedOutput))})`
            )
            .join(', ')}.`
        : '';
    const netNote =
      best.executableOnActiveNetwork === false && parsed.quoteNetwork === 'mainnet'
        ? ' (live Sui Mainnet quote)'
        : '';
    if (comparedCount === 1) {
      return `${venueSummary} quote${netNote}: ${formatCompactNumber(inputAmt)} ${fromAsset} → ~${formatCompactNumber(estOut)} ${toAsset} (min ${formatCompactNumber(minOut)} ${toAsset} after slippage).`;
    }
    return `Best quote across ${comparedCount} Sui venues${netNote}: ${formatCompactNumber(inputAmt)} ${fromAsset} → ~${formatCompactNumber(estOut)} ${toAsset} via ${venueSummary} (min ${formatCompactNumber(minOut)} ${toAsset}).${comparisonTail}`;
  }

  if (step.tool === 'get_deepbook_quote') {
    const inputAmt = Number(parsed.inputAmount);
    const estOut = Number(parsed.estimatedOutput);
    const minOut = Number(parsed.minOutput);
    const fromAsset = String(parsed.fromAsset || '').toUpperCase();
    const toAsset = String(parsed.toAsset || '').toUpperCase();
    const poolKey = String(parsed.poolKey || `${fromAsset}_${toAsset}`);
    if (!fromAsset || !toAsset || !Number.isFinite(inputAmt)) return null;
    if (!(estOut > 0)) {
      return `DeepBook's ${poolKey} orderbook currently doesn't have enough liquidity to fill ${formatCompactNumber(inputAmt)} ${fromAsset} to ${toAsset}.`;
    }
    return `On DeepBook (${poolKey}), ${formatCompactNumber(inputAmt)} ${fromAsset} quotes around ${formatCompactNumber(estOut)} ${toAsset} (minimum ${formatCompactNumber(minOut)} ${toAsset} after slippage).`;
  }

  if (step.tool === 'get_deepbook_pools') {
    if (!Array.isArray(parsed.pools) || parsed.pools.length === 0) return null;
    const highlights = parsed.pools
      .slice(0, 5)
      .map((p: any) => {
        const pair = `${p.baseCoin}/${p.quoteCoin}`;
        return typeof p.midPrice === 'number' && p.midPrice > 0
          ? `${pair} (~${formatCompactNumber(p.midPrice)})`
          : pair;
      })
      .join(', ');
    return `DeepBook has ${parsed.pools.length} Testnet pools available, including ${highlights}.`;
  }

  if (step.tool === 'get_deepbook_orderbook') {
    const pair = parsed.baseCoin && parsed.quoteCoin
      ? `${parsed.baseCoin}/${parsed.quoteCoin}`
      : String(parsed.poolKey || 'DeepBook');
    if (parsed.bestBid == null && parsed.bestAsk == null) {
      return `The DeepBook ${pair} orderbook currently has no resting bids or asks.`;
    }
    const bidStr = parsed.bestBid != null ? formatCompactNumber(Number(parsed.bestBid)) : 'none';
    const askStr = parsed.bestAsk != null ? formatCompactNumber(Number(parsed.bestAsk)) : 'none';
    const spreadSuffix =
      typeof parsed.spreadBps === 'number' && Number.isFinite(parsed.spreadBps)
        ? ` (spread ${parsed.spreadBps.toFixed(1)} bps)`
        : '';
    return `On DeepBook ${pair}, the best bid is ${bidStr} and the best ask is ${askStr}${spreadSuffix}.`;
  }

  if (step.tool === 'get_deepbook_orders') {
    if (parsed.hasBalanceManager === false) {
      return "You don't have a DeepBook Balance Manager or any open limit orders yet.";
    }
    const orders = Array.isArray(parsed.openOrders) ? parsed.openOrders : [];
    const nonZeroBalances = Object.entries(parsed.managerBalances || {})
      .filter(([, v]) => Number(v) > 0)
      .map(([sym, v]) => `${formatCompactNumber(Number(v))} ${sym}`);
    const balPhrase =
      nonZeroBalances.length > 0
        ? ` Your Balance Manager holds ${nonZeroBalances.join(', ')}.`
        : '';
    if (orders.length === 0) {
      return `You have no open DeepBook limit orders right now.${balPhrase}`;
    }
    const orderWord = orders.length === 1 ? 'open limit order' : 'open limit orders';
    return `You have ${orders.length} ${orderWord} on DeepBook right now.${balPhrase}`;
  }

  if (
    step.tool === 'execute_atomic_ptb' ||
    step.tool === 'atomic_ptb_bundle'
  ) {
    if (parsed.status === 'REQUIRES_CLIENT_ZK_PROOF_BUNDLE') {
      return describePendingZkIntentConversational(
        parsed.pendingZkIntentCompat || parsed.pendingZkBundle
      );
    }
    return null;
  }

  if (
    step.tool === 'execute_spot_swap' ||
    step.tool === 'swap_on_cetus' ||
    step.tool === 'swap_on_aftermath' ||
    step.tool === 'swap_on_7k' ||
    step.tool === 'swap_on_bluefin' ||
    step.tool === 'swap_on_deepbook' ||
    step.tool === 'place_deepbook_limit_order' ||
    step.tool === 'buy_from_curve' ||
    step.tool === 'sell_to_curve' ||
    step.tool === 'launch_and_tunnel' ||
    step.tool === 'launch_nft_collection' ||
    step.tool === 'mint_nft' ||
    step.tool === 'purchase_kiosk_nft'
  ) {
    if (parsed.status === 'REQUIRES_CLIENT_ZK_PROOF') {
      if (
        step.tool === 'execute_spot_swap' ||
        step.tool === 'swap_on_cetus' ||
        step.tool === 'swap_on_aftermath' ||
        step.tool === 'swap_on_7k' ||
        step.tool === 'swap_on_bluefin' ||
        step.tool === 'swap_on_deepbook'
      ) {
        const amt = step.args?.amount ? `${step.args.amount} ` : '';
        const fromA = step.args?.fromAsset ? String(step.args.fromAsset).toUpperCase() : '';
        const toA = step.args?.toAsset ? String(step.args.toAsset).toUpperCase() : '';
        return fromA && toA
          ? `I'm swapping ${amt}${fromA} for ${toA} right now — just a moment.`
          : "I'm handling your swap right now — just a moment.";
      }
      if (step.tool === 'place_deepbook_limit_order') {
        const side = step.args?.side ? `${String(step.args.side).toLowerCase()} ` : '';
        return `I'm placing your ${side}limit order right now — just a moment.`;
      }
      if (step.tool === 'launch_and_tunnel') {
        const sym = step.args?.tokenSymbol ? ` $${String(step.args.tokenSymbol).replace(/^\$/, '').toUpperCase()}` : ' your new token';
        return `I'm launching${sym} right now — hang tight!`;
      }
      if (step.tool === 'buy_from_curve' || step.tool === 'sell_to_curve') {
        const sym = step.args?.tokenSymbol
          ? `$${String(step.args.tokenSymbol).replace(/^\$/, '').toUpperCase()}`
          : '';
        if (step.tool === 'sell_to_curve') {
          return sym
            ? `I'm selling ${sym} for you right now — just a moment.`
            : "I'm completing your token sale right now — just a moment.";
        }
        return sym
          ? `I'm buying ${sym} for you right now — just a moment.`
          : "I'm completing your token purchase right now — just a moment.";
      }
      return describePendingZkIntentConversational(parsed.pendingZkIntent);
    }
    if (parsed.digest || parsed.status === 'CONFIRMED') {
      if (
        step.tool === 'execute_spot_swap' ||
        step.tool === 'swap_on_cetus' ||
        step.tool === 'swap_on_aftermath' ||
        step.tool === 'swap_on_7k' ||
        step.tool === 'swap_on_bluefin'
      ) {
        const fromA = String(parsed.fromAsset || step.args?.fromAsset || '').toUpperCase();
        const toA = String(parsed.toAsset || step.args?.toAsset || '').toUpperCase();
        const inAmt = parsed.inputAmount ?? step.args?.amount ?? '';
        const outAmt = parsed.estimatedOutput ?? '';
        const labelMap: Record<string, string> = {
          cetus_aggregator: 'Cetus Aggregator',
          aftermath_router: 'Aftermath Router',
          sevenk_aggregator: '7K Aggregator',
          bluefin_spot: 'Bluefin Spot',
          deepbook_v3: 'DeepBook V3',
          blended: 'Blended Multi-Venue Split',
          flowx: 'FlowX',
        };
        const venue =
          parsed.executedProtocol === 'blended' && Array.isArray(parsed.blendedLegs)
            ? parsed.blendedLegs
                .map((l: any) => `${l.weightPct}% ${labelMap[String(l.protocol)] || String(l.protocol)}`)
                .join(' + ')
            : labelMap[String(parsed.executedProtocol)] || 'the best Sui spot route';
        return outAmt
          ? `Swapped ${inAmt} ${fromA} for ~${outAmt} ${toA} via ${venue}.`
          : `Completed your ${inAmt} ${fromA} to ${toA} swap via ${venue}.`;
      }
      if (step.tool === 'swap_on_deepbook') {
        const fromA = String(parsed.fromAsset || step.args?.fromAsset || '').toUpperCase();
        const toA = String(parsed.toAsset || step.args?.toAsset || '').toUpperCase();
        const inAmt = parsed.inputAmount ?? step.args?.amount ?? '';
        const outAmt = parsed.estimatedOutput ?? '';
        return outAmt
          ? `Swapped ${inAmt} ${fromA} for ~${outAmt} ${toA} on DeepBook.`
          : `Completed your ${inAmt} ${fromA} to ${toA} swap on DeepBook.`;
      }
      if (step.tool === 'place_deepbook_limit_order') {
        const side = String(parsed.side || step.args?.side || 'limit').toLowerCase();
        const pool = String(parsed.poolKey || step.args?.poolKey || 'DeepBook');
        return `Placed your ${side} limit order on ${pool}.`;
      }
      if (step.tool === 'mint_nft') {
        const qty = Number(parsed.quantity || parsed.mintedNfts?.length || step.args?.quantity || 1);
        const collName = parsed.collection?.name || parsed.collectionName || step.args?.collectionRef || 'your collection';
        return `Minted ${qty} NFT${qty === 1 ? '' : 's'} from ${collName} into your Sui Kiosk.`;
      }
      if (step.tool === 'launch_nft_collection') {
        const collName = parsed.collection?.name || step.args?.name || 'your NFT collection';
        return `Launched "${collName}" on Sui Testnet.`;
      }
      if (step.tool === 'purchase_kiosk_nft') {
        const nftName = parsed.nft?.name || 'your NFT';
        return `Purchased ${nftName} from the Kiosk and placed it in your Sui Kiosk.`;
      }
    }
    return null;
  }

  if (step.tool === 'remember_user_fact' && parsed.saved === true) {
    const val = parsed.fact?.factValue || step.args?.factValue || '';
    const key = parsed.fact?.factKey || step.args?.factKey || '';
    if (val && String(val).length <= 80) {
      return `Got it — I've saved that (${key ? `${String(key).replace(/^[a-z_]+:/i, '').replace(/_/g, ' ')}: ` : ''}${val}).`;
    }
    return "Got it — I've saved that to your memory.";
  }

  if (step.tool === 'forget_user_memory' && parsed.ok === true) {
    const removed = Number(parsed.deletedFacts || 0) + Number(parsed.deletedSemantic || 0);
    return removed > 0
      ? "Done — I've removed that from your saved memory."
      : "I didn't find a saved memory matching that.";
  }

  if (step.tool === 'update_voice_persona' && parsed.status === 'VOICE_PERSONA_UPDATED') {
    const persona = parsed.voicePersona || {};
    const parts: string[] = [];
    if (persona.voiceName) parts.push(`${persona.voiceName} voice`);
    if (persona.accentLocale) parts.push(`${persona.accentLocale} accent`);
    if (persona.dictionStyle) parts.push(`${String(persona.dictionStyle).replace(/_/g, ' ')} style`);
    return parts.length > 0
      ? `Done — I've updated your voice settings to ${parts.join(', ')}.`
      : "Done — I've updated your voice settings.";
  }

  if (step.tool === 'request_deposit_to_iwallet' && parsed.status === 'ready_for_deposit') {
    const asset = String(parsed.asset || 'SUI').toUpperCase();
    const target = parsed.suinsName || shortHex(parsed.identityId);
    return `You can deposit ${asset} into your iWallet by sending it to ${target} — I've pulled up your deposit details on screen.`;
  }

  if (step.tool === 'stage_received_assets') {
    if (parsed.status === 'no_pending_coins') {
      return 'Your vault balances are already consolidated — there are no pending incoming coins to stage right now.';
    }
    if (parsed.status === 'success' || parsed.digest) {
      return 'I consolidated your incoming coins into your iWallet vault on Sui.';
    }
    return null;
  }

  if (step.tool === 'mint_nft' && parsed.status === 'minted') {
    const nftName = parsed.name ? `"${parsed.name}"` : 'your NFT';
    return `I minted ${nftName} on Sui and confirmed it on-chain.`;
  }

  return null;
}

export interface OpenNftArtStudioFastPathParams {
  explicitArtPickerRequest: boolean;
  explicitNewCollectionRequest?: boolean;
  shouldOfferCollectionChooser?: boolean;
  intent: 'launch' | 'mint';
  quantity?: number;
  collectionName?: string;
  collectionRef?: string;
  projectUrl?: string;
  recipientAddress?: string;
  templateKind: 'collectible_pfp' | 'event_ticket' | 'membership_pass' | 'gaming_asset' | 'soulbound_badge' | 'custom';
  mode: 'dicebear' | 'upload';
}

const EXPLICIT_NFT_ART_PICKER_RE =
  /\b(?:(?:select|choose|pick|browse|show|display|open|upload|change)\b[^.?!]{0,55}\b(?:nft\s*)?(?:art(?:work)?|pictures?|photos?|images?|styles?|media(?:\s+expression)?|collection\s+images?|studio|dicebear)|(?:nft\s+art(?:\s+studio)?|dicebear\s+(?:art|styles?|studio)|media\s+expression))\b/i;

const PROCEED_WITH_SELECTED_ART_RE =
  /\b(?:with\s+(?:the\s+)?selected\s+art|using\s+(?:the\s+)?selected\s+art|go\s+ahead\s+and\s+(?:launch|mint|create|deploy)|proceed\s+with\s+(?:the\s+)?(?:launch|mint)|launch\s+it\s+now|mint\s+it\s+now)\b/i;

const CREATE_OR_LAUNCH_NFT_COLLECTION_RE =
  /\b(?:(?:create|design|make|build|setup|set\s+up|start|launch|deploy)\b[\s\S]{0,80}\b(?:nfts?|collections?|drops?|pfps?|event\s+tickets?|membership\s+pass(?:es)?|gaming\s+assets?|soulbound\s+badges?)|(?:nft\s+collection|nft\s+drop)\b[\s\S]{0,80}\b(?:create|design|make|launch|deploy|called|named))\b/i;

const EXPLICIT_NEW_COLLECTION_RE =
  /\b(?:new\s+(?:nft\s+)?(?:collection|drop|series)|(?:create|launch|deploy|start|setup|set\s+up|build|make|design)\s+(?:a\s+|an\s+|my\s+)?(?:new\s+)?(?:nft\s+)?(?:collection|drop|series)\b|(?:nft\s+)?(?:collection|drop)\s+(?:called|named|titled)\b|\blaunch\s+(?:an?\s+)?(?:new\s+)?(?:nft|pfp|drop|collection|event\s+ticket|membership\s+pass|gaming\s+asset|soulbound\s+badge))/i;

const MINT_COIN_OR_TOKEN_RE =
  /\bmint\s+(?:a\s+|an\s+|new\s+|my\s+)?(?:coin|token|meme\s*coin|erc-?20|sui|usdc|dbusdc|deep|wal)\b/i;

const MINT_NFT_WITHOUT_ART_RE =
  /(?:\bmint\b[\s\S]{0,70}\b(?:nfts?|collectibles?|pfps?|avatars?|event\s+tickets?|tickets?|membership\s+pass(?:es)?|passes?|gaming\s+assets?|soulbound\s+badges?|badges?|editions?)\b|\b(?:want(?:\s+to)?(?:\s+(?:mint|get|add|have|create|make))?|need(?:\s+to)?(?:\s+(?:mint|get|add))?|give\s+me|get\s+me|add|issue|generate|produce)\s+(?:an?\s+|another\s+|\d{1,2}\s+(?:more\s+)?|more\s+)(?:nfts?|collectibles?|pfps?|avatars?|event\s+tickets?|tickets?|membership\s+pass(?:es)?|passes?|gaming\s+assets?|soulbound\s+badges?|badges?|editions?)\b|\b\d{1,2}\s+more\s+(?:nfts?|collectibles?|pfps?|avatars?|tickets?|passes?|badges?|editions?)\b|\b(?:(?:i\s+)?(?:want|wanna|would\s+like|need|am\s+trying|trying)\s+to\s+mint|let'?s\s+mint|help\s+me\s+mint|can\s+(?:i|you|we)\s+mint)\b(?:\s+(?:me\s+)?(?:one|some|another|\d{1,2})?)?(?=\s+(?:from|in|into|of|now|please|here|today|right\s+now)\b|\s*[.?!]*$)|\b(?:please\s+)?mint(?:\s+me)?(?:\s+(?:one|some|another|\d{1,2}))?(?:\s+(?:from|in|into|of)\s+(?:my\s+|the\s+)?[a-z0-9]|\s*[.?!]*$))/i;

export const EXPLICIT_IMAGE_URL_RE =
  /(?:https?:\/\/[^\s"'<>]+?\.(?:png|jpe?g|webp|gif|svg|avif)(?:\?[^\s"'<>]*)?|https?:\/\/api\.dicebear\.com\/[^\s"'<>]+|\/api\/nft-studio\/art\/[^\s"'<>]+|ipfs:\/\/[^\s"'<>]+|ar:\/\/[^\s"'<>]+|\b(?:imageUrl|customImageUrls|artworkUrl)\s*[:=]\s*["']?https?:\/\/)/i;

export const SKIP_NFT_ART_PICKER_RE =
  /\b(?:without\s+art|skip\s+art|default\s+art|use\s+collection\s+style|any\s+(?:picture|image|art)|random\s+(?:picture|image|art)|surprise\s+me)\b/i;

function extractInferredMintQuantity(raw: string): number | undefined {
  const m =
    raw.match(/\bmint\s+(\d{1,2})\b/i) ||
    raw.match(
      /\b(\d{1,2})\s+(?:more\s+|new\s+|extra\s+|additional\s+|vip\s+)?(?:nfts?|collectibles?|pfps?|avatars?|event\s+tickets?|tickets?|membership\s+pass(?:es)?|passes?|gaming\s+assets?|soulbound\s+badges?|badges?|editions?)\b/i
    );
  if (!m?.[1]) return undefined;
  const n = Number.parseInt(m[1], 10);
  return Number.isFinite(n) && n >= 1 && n <= 10 ? n : undefined;
}

function extractInferredCollectionRefFromMint(raw: string): string | undefined {
  const fromMatch = raw.match(
    /\b(?:from|in|into|of)\s+(?:my\s+|the\s+)?["“'‘]?([A-Za-z0-9][A-Za-z0-9 _-]{0,40}?)["”'’]?(?:\s+(?:collection|collect|coll|col|drop)\b)(?=\s|[.?!,]|$)/i
  );
  if (fromMatch?.[1]) {
    const clean = fromMatch[1].trim();
    if (clean && !/^(?:my|the|this|that|an?|nft|nfts)$/i.test(clean)) return clean;
  }
  const fromShort = raw.match(
    /\bfrom\s+(?:my\s+|the\s+)?(?:collection|collect|coll|col|drop)\s+["“'‘]?([A-Za-z0-9][A-Za-z0-9 _-]{0,40}?)["”'’]?(?=\s+(?:with\b|to\b|for\b|at\b|and\b)|[.?!,]|$)/i
  );
  if (fromShort?.[1]) {
    const clean = fromShort[1].trim();
    if (clean) return clean;
  }
  const fromBare = raw.match(
    /\bfrom\s+(?:my\s+|the\s+)?["“'‘]?([A-Za-z0-9][A-Za-z0-9 _-]{0,32}?)["”'’]?(?=\s+(?:with\b|to\b|for\b|at\b|and\b|using\b|on\b|into\b)|[.?!,]|$)/i
  );
  if (fromBare?.[1]) {
    const clean = fromBare[1].replace(/\s+(?:collection|collect|coll|col|drop)$/i, '').trim();
    if (
      clean &&
      !/^(?:my|the|this|that|an?|nft|nfts|dicebear|kiosk|wallet|sui|marketplace|studio)$/i.test(clean)
    ) {
      return clean;
    }
  }
  return undefined;
}

function extractInferredMintRecipient(raw: string): string | undefined {
  const m = raw.match(
    /\b(?:to|for)\s+(@[a-z0-9_-]{2,40}|[a-z0-9-]{2,40}\.(?:iwallet\.)?sui|0x[a-f0-9]{16,64})\b/i
  );
  return m?.[1]?.trim() || undefined;
}

function extractExplicitProjectUrlFromText(raw: string): string | undefined {
  const labeled = raw.match(/\b(?:projectUrl|website|site|link|url)\s*[:=]?\s*["']?(https?:\/\/[^\s"',<>]+|[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s"',<>]*)?)["']?/i);
  if (labeled?.[1] && !EXPLICIT_IMAGE_URL_RE.test(labeled[1])) {
    const normalized = normalizePublicProjectUrl(labeled[1]);
    if (normalized) return normalized;
  }
  const urls = raw.match(/https?:\/\/[^\s"',<>]+/gi) || [];
  for (const candidate of urls) {
    if (!EXPLICIT_IMAGE_URL_RE.test(candidate)) {
      const normalized = normalizePublicProjectUrl(candidate);
      if (normalized) return normalized;
    }
  }
  return undefined;
}

const EXPLICIT_HYPHENATED_OR_UNAMBIGUOUS_STYLE_RE =
  /\b(?:voxel-bot|voxel-art|gaze-3d|pixel-art(?:-neutral)?|bottts(?:-neutral)?|adventurer(?:-neutral)?|avataaars(?:-neutral)?|big-ears(?:-neutral)?|big-smile|croodles(?:-neutral)?|fun-emoji|lorelei(?:-neutral)?|micah|miniavs|notionists(?:-neutral)?|open-peeps|personas|identicon|jdenticon|bauhaus)\b|(?:dicebear|style)\s*[:=]?\s*["']?(glass|cats|dogs|planets|constellation|blobs|waves|rings|shapes|thumbs|icons|initials)["']?/i;

export const EXPLICIT_NFT_STYLE_RE = EXPLICIT_HYPHENATED_OR_UNAMBIGUOUS_STYLE_RE;

function extractInferredCollectionName(raw: string): string | undefined {
  const quoted = raw.match(/["“'‘]([^"”'’]{2,48})["”'’]/);
  if (quoted?.[1]) {
    const clean = quoted[1].trim();
    if (clean && !/^(?:nft|sui|art|dicebear|upload)$/i.test(clean)) {
      return clean;
    }
  }
  const named = raw.match(
    /\b(?:called|named|titled|for\s+the|collection\s+(?:called|named)?)\s+([A-Za-z0-9][A-Za-z0-9 _-]{1,42}?)(?=\s+(?:nft\b|collection\b|with\b|and\b|at\b|on\b|having\b|royalty\b|max\b|price\b)|[.?!,]|$)/i
  );
  if (named?.[1]) {
    const clean = named[1].trim();
    if (clean && !/^(?:an?\s+nft|my\s+nft|nft|collection|art|artwork)$/i.test(clean)) {
      return clean;
    }
  }
  return undefined;
}

function inferNftTemplateKindFromText(
  raw: string
): OpenNftArtStudioFastPathParams['templateKind'] {
  if (/\b(?:event\s*tickets?|concert|festival|admission|vip\s*tickets?)\b/i.test(raw)) {
    return 'event_ticket';
  }
  if (/\b(?:membership|member\s*pass|club\s*pass|subscription\s*pass)\b/i.test(raw)) {
    return 'membership_pass';
  }
  if (/\b(?:gaming|game\s*item|weapon|sword|racing|avatar\s*gear)\b/i.test(raw)) {
    return 'gaming_asset';
  }
  if (/\b(?:soulbound|non-transferable|credential|certificate|achievement\s*badge)\b/i.test(raw)) {
    return 'soulbound_badge';
  }
  return 'collectible_pfp';
}

/**
 * Deterministic detector ensuring the interactive `NftArtStudioCard` ("media expression")
 * ALWAYS renders immediately when:
 *  1. The user explicitly asks to select/choose/browse/upload NFT artwork or open the Art Studio, OR
 *  2. The user starts creating/launching a new NFT collection while `selectedNftArtwork` is empty
 *     (and did not provide an explicit image URL or explicit DiceBear style slug).
 */
export function parseOpenNftArtStudioFastPath(
  userInput: string,
  selectedNftArtwork?: SelectedNftArtworkPayload | null
): OpenNftArtStudioFastPathParams | null {
  const clean = String(userInput || '').trim();
  if (!clean) return null;

  // Never intercept Kiosk secondary actions (buy, list, delist, lock, burn, transfer, withdraw profits)
  // or fungible coin/token minting requests.
  if (
    MINT_COIN_OR_TOKEN_RE.test(clean) ||
    /\b(?:buy\s+nft|purchase\s+nft|list\s+.+?\s+kiosk|delist|withdraw\s+(?:kiosk\s+)?profits?|burn\s+.+?\s*nft|transfer\s+.+?\s*nft)\b/i.test(
      clean
    )
  ) {
    return null;
  }

  const explicitPicker =
    EXPLICIT_NFT_ART_PICKER_RE.test(clean) && !PROCEED_WITH_SELECTED_ART_RE.test(clean);
  const inferredProjectUrl = extractExplicitProjectUrlFromText(clean) || selectedNftArtwork?.projectUrl || undefined;
  const inferredMintQty = extractInferredMintQuantity(clean);
  const inferredRecipient = extractInferredMintRecipient(clean);
  const inferredCollRef = extractInferredCollectionRefFromMint(clean);
  const inferredCollName = inferredCollRef || extractInferredCollectionName(clean);
  const isMintVerb = MINT_NFT_WITHOUT_ART_RE.test(clean) && !CREATE_OR_LAUNCH_NFT_COLLECTION_RE.test(clean);

  if (explicitPicker) {
    return {
      explicitArtPickerRequest: true,
      intent: isMintVerb ? 'mint' : 'launch',
      ...(inferredMintQty ? { quantity: inferredMintQty } : {}),
      collectionName: inferredCollName || selectedNftArtwork?.collectionName || undefined,
      ...(inferredCollRef ? { collectionRef: inferredCollRef } : {}),
      ...(inferredProjectUrl ? { projectUrl: inferredProjectUrl } : {}),
      ...(inferredRecipient ? { recipientAddress: inferredRecipient } : {}),
      templateKind: inferNftTemplateKindFromText(clean),
      mode: /\b(?:upload|own\s+(?:picture|image|photo|logo))\b/i.test(clean) ? 'upload' : 'dicebear',
    };
  }

  // Check whether `selectedNftArtwork` represents a deliberate artwork choice for THIS request.
  // For minting, a passive DiceBear style without picked edition seeds or uploaded images must NEVER
  // skip the A2UI collection avatar picker unless the user explicitly asked to proceed/mint now.
  const isCreateOrLaunch = CREATE_OR_LAUNCH_NFT_COLLECTION_RE.test(clean);
  const isMintWithoutArt = MINT_NFT_WITHOUT_ART_RE.test(clean);
  const explicitNewCollection = EXPLICIT_NEW_COLLECTION_RE.test(clean);
  const userExplicitlyProceeding = PROCEED_WITH_SELECTED_ART_RE.test(clean);

  if (selectedNftArtwork) {
    const artCollectionMatches =
      !inferredCollRef ||
      !selectedNftArtwork.collectionName ||
      selectedNftArtwork.collectionName.trim().toLowerCase() === inferredCollRef.trim().toLowerCase();
    const hasExplicitPicturePicks =
      (selectedNftArtwork.mode === 'upload' &&
        Array.isArray(selectedNftArtwork.customImageUrls) &&
        selectedNftArtwork.customImageUrls.length > 0) ||
      (Array.isArray(selectedNftArtwork.dicebearEditionSeeds) &&
        selectedNftArtwork.dicebearEditionSeeds.length > 0);
    if (explicitNewCollection || userExplicitlyProceeding || (artCollectionMatches && hasExplicitPicturePicks)) {
      return null;
    }
  }

  // Otherwise, when starting/creating/launching an NFT collection OR minting an NFT without chosen artwork,
  // open the intelligent Collection Chooser (when existing collections are available and no target was specified)
  // or the interactive Picture Picker & Project Link Studio directly!
  if (isCreateOrLaunch || isMintWithoutArt) {
    const hasExplicitImageUrl = EXPLICIT_IMAGE_URL_RE.test(clean);
    const hasExplicitStyle = EXPLICIT_HYPHENATED_OR_UNAMBIGUOUS_STYLE_RE.test(clean);
    const hasStructuredArtParams = /\b(?:customImageUrls|dicebearStyle|dicebearEditionSeeds)\s*=/i.test(clean);
    const hasStudioCollectionId = /\(0x[a-f0-9]{16,}\)/i.test(clean);
    const skipArtExplicitly = SKIP_NFT_ART_PICKER_RE.test(clean);
    if (
      !hasExplicitImageUrl &&
      !hasExplicitStyle &&
      !hasStructuredArtParams &&
      !(isMintWithoutArt && hasStudioCollectionId) &&
      !skipArtExplicitly
    ) {
      const resolvedIntent: 'launch' | 'mint' =
        inferredCollRef && !explicitNewCollection
          ? 'mint'
          : isCreateOrLaunch
            ? 'launch'
            : 'mint';
      const shouldOfferCollectionChooser = !explicitNewCollection && !inferredCollRef;
      return {
        explicitArtPickerRequest: false,
        explicitNewCollectionRequest: explicitNewCollection,
        shouldOfferCollectionChooser,
        intent: resolvedIntent,
        ...(inferredMintQty ? { quantity: inferredMintQty } : {}),
        ...(inferredCollName ? { collectionName: inferredCollName } : {}),
        ...(inferredCollRef ? { collectionRef: inferredCollRef } : {}),
        ...(inferredProjectUrl ? { projectUrl: inferredProjectUrl } : {}),
        ...(inferredRecipient ? { recipientAddress: inferredRecipient } : {}),
        templateKind: inferNftTemplateKindFromText(clean),
        mode: /\b(?:upload|own\s+(?:picture|image|photo|logo))\b/i.test(clean) ? 'upload' : 'dicebear',
      };
    }
  }

  return null;
}

export interface BrowseNftMarketplaceFastPathParams {
  search?: string;
}

const EXPLICIT_NFT_MARKETPLACE_BROWSE_RE =
  /\b(?:browse|show(?:\s+me)?|view|list|explore|see|find|check|what(?:'s|\s+is|\s+are)?)\s+(?:all\s+|the\s+|existing\s+|open\s+|public\s+|available\s+|live\s+|platform\s+|community\s+)*(?:nft\s+)?(?:market\s*place|launchpad|kiosk\s+listings?|nft\s+listings?|collections?\s+(?:i\s+can\s+(?:buy|mint)|available|open|for\s+sale|on\s+the\s+plat\s*form)|nfts?\s+(?:for\s+sale|i\s+can\s+buy|available|listed))\b|\bwhat\s+(?:nfts?|collections?)\s+(?:can\s+i|are\s+(?:available|open)\s+to)\s+(?:buy|purchase|mint)\b/i;

const PURE_FUNGIBLE_TOKEN_SHOPPING_RE =
  /\b(?:tokens?|coins?|crypto|pools?|pairs?|dex|cetus|aftermath|7k|bluefin|deepbook|swap|swaps)\b/i;

const MARKETPLACE_EXCLUSION_RE =
  /\b(?:launch\s+(?:a|an|my|new)|create\s+(?:a|an|my|new)|deploy\s+(?:a|an|my|new)|list\s+my\s+nft|delist|burn\s+my|transfer\s+my|send\s+\d|swap\s+\d|buy\s+\d|purchase\s+["']|what\s+should\s+i\s+(?:buy|trade|hold))\b|\b(?:buy|purchase)\s+(?:this|that|the)\s+nft\s+["'0x]/i;

/**
 * Deterministic fast-path detector for browsing existing platform NFT collections (open to mint
 * or policy-gated) and secondary Kiosk NFT listings for sale — triggered on queries like:
 * - "I can buy on the plat form"
 * - "what can I buy on the platform"
 * - "what's for sale"
 * - "show me collections I can buy or mint"
 * - "browse NFT marketplace"
 */
export function parseBrowseNftMarketplaceFastPath(
  userInput: string
): BrowseNftMarketplaceFastPathParams | null {
  const clean = String(userInput || '').trim();
  if (!clean) return null;
  if (MARKETPLACE_EXCLUSION_RE.test(clean)) return null;

  const isExplicitNftBrowse = EXPLICIT_NFT_MARKETPLACE_BROWSE_RE.test(clean);
  const isPlatformDiscovery = isPlatformBuyDiscoveryQuery(clean);
  if (!isExplicitNftBrowse && !isPlatformDiscovery) return null;

  // Don't hijack pure fungible-token swap queries like "what tokens can I swap on Cetus?"
  // unless they also mention NFTs, collections, marketplace, or launchpad.
  const mentionsNftOrMarket =
    /\b(?:nfts?|collections?|kiosk|market\s*place|launchpad|for\s+sale)\b/i.test(clean);
  if (!isExplicitNftBrowse && PURE_FUNGIBLE_TOKEN_SHOPPING_RE.test(clean) && !mentionsNftOrMarket) {
    return null;
  }

  return {};
}
