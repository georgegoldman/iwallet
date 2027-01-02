import { parseOpenNftArtStudioFastPath } from '../agent/context-engine.js';
import { sanitizeForSpeech } from '../agent/receipts.js';
import type { AgentId } from '../mcp/tools/types.js';
import type { OrchestratorNarrationPhase, TaskStatus } from './types.js';

const PREMATURE_COMPLETION_SENTENCE_RE =
  /\b(?:(?:that|the|your)\s+[^.!?]{0,48}?\b(?:swap|transfer|order|transaction|trade|launch|mint|buy|sell)\b[^.!?]{0,48}?\b(?:is\s+(?:now\s+|fully\s+)?(?:complete|completed|done|finished|confirmed)|has\s+(?:gone\s+through|been\s+(?:completed|confirmed|executed|placed|sent|swapped))|went\s+through)|(?:you(?:'ve|\s+have)|i(?:'ve|\s+have))\s+(?:successfully\s+)?(?:swapped|sent|transferred|placed|executed|completed|bought|sold|minted|launched)\b|successfully\s+(?:swapped|sent|transferred|placed|executed|completed|bought|sold|minted|launched)|all\s+(?:done|set)\s*(?:!|\.|,|$)|(?:is|are)\s+(?:now\s+|fully\s+)?(?:complete|completed|finished)\s*(?:now)?\s*(?:!|\.|,|$))/i;

const INTERNAL_ARCHITECTURE_WORD_RE =
  /\b(?:(?:specialist|wallet|payroll|bulk\s+payout|market(?:\s+analyst)?|deepbook|identity|launchpad|nft|memory|policy|execution|prediction|voice)\s+)?(?:agents?|orchestrators?|specialists?|workers?)\b/gi;

const INTERNAL_TOOL_CALL_PHRASE_RE =
  /\b(?:(?:executing|calling|running|invoking|using|via)\s+(?:the\s+)?)?(?:execute[_ ]?iwallet[_ ]?action|delegate[_ ]?market[_ ]?research|user[_ ]?decision|check[_ ]?task[_ ]?status|task[_ ]?status|navigate[_ ]?history[_ ]?panel|launch[_ ]?nft[_ ]?collection|browse[_ ]?nft[_ ]?art[_ ]?styles|mint[_ ]?nft)(?:\s+(?:function|tool))?\b/gi;

const LEAKED_EMOTION_TAG_RE =
  /(?:^|(?<=[\s\[])|(?<=[a-z]))emotion_(?:user|model)\s*[:=]?\s*[a-z_-]+?(?=emotion_(?:user|model)|[\s\].,!?;:]|$)/gi;

/**
 * Strips leaked internal tool/function identifiers and Gemini Live affective emotion tags
 * from live voice transcripts without distorting natural conversational phrasing.
 */
export function stripInternalToolNames(raw?: string | null): string {
  return String(raw || '')
    .trim()
    .replace(LEAKED_EMOTION_TAG_RE, ' ')
    .replace(/(?:^|(?<=[\s\[])|(?<=[a-z]))emotion_(?:user|model)\b\s*[:=]?/gi, ' ')
    .replace(INTERNAL_TOOL_CALL_PHRASE_RE, '')
    .replace(/\bI'm\s+to\b/gi, "I'm about to")
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,!?;:])/g, '$1')
    .trim();
}

/**
 * Strips premature completion claims spoken/transcribed while an on-chain worker or
 * device-side Groth16 ZK proof is still in flight, preserving honest present-tense phrases.
 */
export function stripPrematureCompletionClaims(text: string): string {
  const trimmed = String(text || '').trim();
  if (!trimmed) return '';
  const sentences = trimmed
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const kept: string[] = [];
  for (const sentence of sentences) {
    if (PREMATURE_COMPLETION_SENTENCE_RE.test(sentence)) {
      break;
    }
    kept.push(sentence);
  }
  return kept.join(' ').trim();
}

/**
 * Strips internal multi-agent / orchestration terminology AND leaked internal tool identifiers
 * so every spoken update and live UI status reads naturally from a single seamless assistant.
 */
export function sanitizeSinglePersonaText(raw?: string | null): string {
  const preScrubbed = stripInternalToolNames(raw);
  const clean = sanitizeForSpeech(preScrubbed)
    .replace(INTERNAL_TOOL_CALL_PHRASE_RE, '')
    .replace(INTERNAL_ARCHITECTURE_WORD_RE, '')
    .replace(/\bI'm\s+to\b/gi, "I'm about to")
    .replace(/\bdelegat(?:e|ing|ed)\s+to\b/gi, 'handling')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,!?;:])/g, '$1')
    .trim();
  return clean;
}

export interface OrchestrationNarrationInput {
  phase: OrchestratorNarrationPhase;
  specialist?: AgentId;
  capability?: string;
  detail?: string;
  taskCount?: number;
}

function formatCapabilityNarration(specialist?: AgentId, capability?: string): string {
  const cap = String(capability || '').trim().toLowerCase();
  if (cap === 'check_balance' || cap === 'get_agent_wallet_assets' || cap === 'get_wallet_balance') {
    return "I'm checking your live Sui vault balances now.";
  }
  if (cap === 'send_asset' || cap === 'transfer_coin') {
    return "I'm verifying the recipient and preparing your transfer.";
  }
  if (cap === 'passkey_direct_send' || cap === 'prepare_passkey_direct_send') {
    return "I'm preparing your Passkey direct transfer now.";
  }
  if (cap === 'prepare_policy_budget_update') {
    return "I'm preparing your Passkey spending budget update now.";
  }
  if (cap === 'manage_bulk_payout_list') {
    return "I'm updating and verifying your bulk payout list right now.";
  }
  if (cap === 'create_scheduled_obligation') {
    return "I'm scheduling your payment and setting up your auto-draft reminder now.";
  }
  if (cap === 'list_scheduled_obligations') {
    return "I'm checking your scheduled payments, bills, and promises right now.";
  }
  if (cap === 'manage_scheduled_obligation') {
    return "I'm updating your scheduled payment right now.";
  }
  if (cap === 'execute_bulk_transfer') {
    return "I'm verifying all recipients and preparing your atomic bulk payout now.";
  }
  if (cap === 'prepare_passkey_bulk_transfer') {
    return "I'm preparing your Passkey atomic bulk payout right now.";
  }
  if (
    cap === 'swap' ||
    cap === 'deepbook_swap' ||
    cap === 'swap_on_deepbook' ||
    cap === 'spot_swap' ||
    cap === 'execute_spot_swap' ||
    cap === 'cetus_swap' ||
    cap === 'aftermath_swap' ||
    cap === 'sevenk_swap' ||
    cap === 'bluefin_swap' ||
    cap === 'swap_coin'
  ) {
    return "I'm finding the best swap route across Cetus, Aftermath, 7K, Bluefin, and DeepBook.";
  }
  if (
    cap === 'deepbook_quote' ||
    cap === 'get_deepbook_quote' ||
    cap === 'spot_quote' ||
    cap === 'get_best_swap_quote' ||
    cap === 'cetus_quote' ||
    cap === 'aftermath_quote' ||
    cap === 'sevenk_quote' ||
    cap === 'bluefin_quote'
  ) {
    return "I'm racing live swap quotes across Cetus, Aftermath, 7K, Bluefin, and DeepBook.";
  }
  if (cap === 'deepbook_pools' || cap === 'get_deepbook_pools') {
    return "I'm checking available DeepBook liquidity pools on Sui.";
  }
  if (cap === 'deepbook_orderbook' || cap === 'get_deepbook_orderbook') {
    return "I'm reading the live DeepBook orderbook on Sui.";
  }
  if (cap === 'deepbook_orders' || cap === 'get_deepbook_orders') {
    return "I'm checking your open DeepBook orders and balances.";
  }
  if (cap === 'deepbook_limit_order' || cap === 'place_deepbook_limit_order') {
    return "I'm preparing your DeepBook limit order on Sui.";
  }
  if (cap === 'deepbook_cancel_orders' || cap === 'cancel_deepbook_orders') {
    return "I'm cancelling your open DeepBook order on Sui.";
  }
  if (cap === 'deepbook_withdraw_manager' || cap === 'withdraw_deepbook_manager') {
    return "I'm sweeping your DeepBook funds back to your vault.";
  }
  if (cap === 'view_history' || cap === 'get_iwallet_onchain_history') {
    return "I'm scanning your recent Sui transactions on-chain now.";
  }
  if (cap === 'stage_received_assets') {
    return "I'm consolidating your incoming coins into your vault first.";
  }
  if (cap === 'request_deposit' || cap === 'request_deposit_to_iwallet') {
    return "I'm pulling up your deposit details now.";
  }
  if (cap === 'predict_market_outlook') {
    return "I'm scanning live Sui DEX liquidity and putting your outlook together.";
  }
  if (cap === 'get_sui_price') {
    return "I'm checking the live SUI price right now.";
  }
  if (cap === 'render_chart' || cap === 'render_onchain_line_chart') {
    return "I'm building your interactive Sui chart now.";
  }
  if (cap === 'render_data_visualization') {
    return "I'm building your interactive Apache ECharts visualization now.";
  }
  if (cap === 'stellar_prepare_zk_transfer') {
    return "I'm verifying the Stellar recipient and preparing your XLM transfer now.";
  }
  if (cap === 'stellar_get_zk_vault') {
    return "I'm checking your live Stellar ZK Vault balances now.";
  }
  if (cap === 'near_intents_prepare_swap' || cap === 'near_intents_quote_swap') {
    return "I'm finding the best cross-chain NEAR Intents route right now.";
  }
  if (cap === 'coingecko_mcp_execute' || cap === 'coingecko_mcp_search_docs') {
    return "I'm querying live cross-chain crypto market data via CoinGecko MCP now.";
  }
  if (cap === 'analyze_market' || cap === 'analyze_sui_market' || cap === 'monitor_market' || cap === 'monitor_sui_market' || cap === 'inspect_trades' || cap === 'inspect_sui_trades') {
    return "I'm analyzing live on-chain Sui market data.";
  }
  if (cap === 'launch_token' || cap === 'launch_and_tunnel') {
    return "I'm compiling and preparing your new token launch on Sui.";
  }
  if (cap === 'buy_from_curve' || cap === 'sell_to_curve') {
    return "I'm preparing your bonding curve trade on Sui.";
  }
  if (cap === 'token_market_feed' || cap === 'get_token_market_feed') {
    return "I'm checking live bonding curve prices and reserves on Sui.";
  }
  if (cap === 'launch_nft_collection') {
    return "I'm covering the network fee from your iWallet and launching your NFT collection in one transaction.";
  }
  if (cap === 'mint_nft') {
    return "I'm minting your NFT on Sui right now.";
  }
  if (cap === 'update_nft_collection') {
    return "I'm updating your NFT collection settings on Sui.";
  }
  if (cap === 'check_mint_eligibility') {
    return "I'm checking live mint phases, your eligibility, and collection stats right now.";
  }
  if (cap === 'reveal_nft_collection') {
    return "I'm revealing your mystery NFT editions on Sui right now.";
  }
  if (cap === 'manage_my_kiosk') {
    return "I'm checking your Sui Kiosk inventory and profits right now.";
  }
  if (cap === 'browse_nft_marketplace') {
    return "I'm scanning active Kiosk listings on the NFT marketplace.";
  }
  if (cap === 'discover_external_sui_nfts') {
    return "I'm scanning live external Sui Kiosk NFT listings and TransferPolicy rules.";
  }
  if (cap === 'lock_or_place_nft_in_kiosk') {
    return "I'm updating your NFT custody inside your Sui Kiosk now.";
  }
  if (cap === 'manipulate_nft') {
    return "I'm updating your NFT traits and metadata on Sui right now.";
  }
  if (cap === 'list_nft_in_kiosk') {
    return "I'm listing your NFT in your Sui Kiosk right now.";
  }
  if (cap === 'delist_nft_from_kiosk') {
    return "I'm delisting your NFT from your Sui Kiosk now.";
  }
  if (cap === 'purchase_kiosk_nft') {
    return "I'm preparing your Kiosk NFT purchase with royalty and lock settlement on Sui.";
  }
  if (cap === 'withdraw_kiosk_profits') {
    return "I'm withdrawing your Kiosk sales profits and royalties into your vault.";
  }
  if (cap === 'transfer_nft') {
    return "I'm transferring your NFT on Sui right now.";
  }
  if (cap === 'burn_nft') {
    return "I'm burning that NFT on Sui right now.";
  }
  if (cap === 'monitor_nfts' || cap === 'monitor_sui_nfts' || cap === 'analyze_nft' || cap === 'analyze_sui_nft' || cap === 'inspect_nft_trades' || cap === 'inspect_sui_nft_trades') {
    return "I'm scanning live Sui NFT collections and Kiosk listings.";
  }
  if (cap === 'update_voice_persona') {
    return "I'm updating your voice and accent preferences now.";
  }
  if (cap === 'remember_fact' || cap === 'remember_user_fact' || cap === 'forget_memory' || cap === 'forget_user_memory') {
    return "I'm updating your saved preferences.";
  }
  if (cap.startsWith('deepbook') || specialist === 'deepbook') {
    return "I'm checking the live DeepBook orderbook on Sui.";
  }
  if (specialist === 'identity') {
    return "I'm verifying that SuiNS handle on-chain.";
  }
  if (specialist === 'launchpad') {
    return "I'm checking the bonding curve on Sui right now.";
  }
  if (specialist === 'nft') {
    return "I'm scanning live Sui NFT collections and Kiosk listings.";
  }
  if (specialist === 'memory') {
    return "I'm updating your saved preferences.";
  }
  if (specialist === 'policy') {
    return "I'm checking your vault policy settings now.";
  }
  if (cap === 'naira_onramp_quote') {
    return "I'm fetching the live Nigerian Naira exchange rate and progressive fee now.";
  }
  if (cap === 'naira_onramp_create') {
    return "I'm generating your one-time Nigerian bank account for this Naira deposit now.";
  }
  if (cap === 'naira_onramp_status') {
    return "I'm checking your Naira bank deposit settlement status now.";
  }
  if (cap === 'naira_offramp_quote') {
    return "I'm checking the live Naira cash-out rate and progressive fee now.";
  }
  if (cap === 'naira_offramp_create') {
    return "I'm locking your live Naira bank cash-out order via Linq now.";
  }
  if (cap === 'naira_offramp_status') {
    return "I'm checking your Nigerian bank payout status now.";
  }
  if (specialist === 'onramp') {
    return "I'm generating your one-time Nigerian bank account for this Naira deposit now.";
  }
  if (specialist === 'offramp') {
    return "I'm locking your live Naira bank cash-out order via Linq now.";
  }
  if (specialist === 'scheduler') {
    return "I'm setting up your scheduled payment right now.";
  }
  return "I'm working on your request right now.";
}

/**
 * Produces natural first-person ("I'm ...") progress narration for any MCP tool call,
 * replacing raw snake_case identifiers and never mentioning internal agents/specialists.
 */
export function formatToolProgressLabel(
  toolName: string,
  args?: Record<string, unknown>
): string {
  const name = String(toolName || '').trim().toLowerCase();
  const sym = (raw?: unknown) =>
    typeof raw === 'string' && raw.trim() ? raw.trim().replace(/^\$/, '').toUpperCase() : '';

  switch (name) {
    case 'get_agent_wallet_assets':
    case 'get_wallet_balance':
      return "I'm checking your live Sui vault balances now.";
    case 'get_sui_price':
      return "I'm checking the live SUI price right now.";
    case 'get_iwallet_onchain_history':
      return "I'm scanning your recent Sui transactions on-chain now.";
    case 'send_asset':
    case 'transfer_coin': {
      const asset = sym(args?.asset);
      const amt = args?.amount !== undefined && String(args.amount).trim() ? `${args.amount} ` : '';
      return asset
        ? `I'm verifying the recipient and preparing your ${amt}${asset} transfer.`
        : "I'm verifying the recipient and preparing your transfer.";
    }
    case 'prepare_passkey_direct_send':
      return "I'm preparing your Passkey direct transfer now.";
    case 'manage_bulk_payout_list':
      return "I'm verifying the recipients and updating your bulk payout list.";
    case 'execute_bulk_transfer': {
      const count = Array.isArray(args?.items)
        ? args.items.length
        : Array.isArray(args?.splitRecipients)
          ? args.splitRecipients.length
          : 0;
      return count > 0
        ? `I'm verifying all ${count} recipients and preparing your atomic bulk payout.`
        : "I'm verifying every recipient on your payout list and preparing one atomic transaction.";
    }
    case 'prepare_passkey_bulk_transfer':
      return "I'm preparing your single atomic Passkey bulk payout transaction.";
    case 'create_scheduled_obligation':
      return "I'm scheduling your payment and configuring your reminders now.";
    case 'list_scheduled_obligations':
      return "I'm loading your scheduled payments, bills, promises, and reserves.";
    case 'manage_scheduled_obligation':
      return "I'm updating your scheduled payment now.";
    case 'resolve_transfer_recipient':
    case 'resolve_suins_name':
    case 'find_platform_names':
      return "I'm verifying that recipient on Sui right now.";
    case 'request_deposit_to_iwallet':
      return "I'm pulling up your iWallet deposit details now.";
    case 'stage_received_assets':
      return "I'm consolidating your incoming coins into your vault.";
    case 'prepare_policy_budget_update': {
      const asset = sym(args?.asset);
      return asset
        ? `I'm preparing your Passkey ${asset} spending budget update now.`
        : "I'm preparing your Passkey spending budget update now.";
    }
    case 'add_allowlisted_address':
    case 'create_risk_policy':
    case 'validate_agent_trade':
      return "I'm checking your vault policy settings on Sui.";
    case 'get_deepbook_pools':
      return "I'm checking available DeepBook liquidity pools on Sui.";
    case 'get_autopilot_status':
      return "I'm scanning Safe Harbor liquidity APYs and live Sui micro-margin opportunities for you.";
    case 'start_autopilot_session':
      return "I'm staking your capital into Safe Harbor liquidity and activating 24/7 micro-margin monitoring.";
    case 'run_autopilot_scan':
      return "I'm running a live Autopilot regime, yield accrual, and micro-margin scan now.";
    case 'pause_autopilot_to_yield':
      return args?.action === 'resume'
        ? "I'm resuming your Autopilot 24/7 positive-margin monitor now."
        : "I'm pausing directional trades and moving 100% of your stake into Safe Harbor yield.";
    case 'recall_autopilot_session':
      return "I'm unwinding all positions and recalling 100% of your Autopilot capital back to your vault.";
    case 'get_deepbook_quote': {
      const fromA = sym(args?.fromAsset);
      const toA = sym(args?.toAsset);
      return fromA && toA
        ? `I'm checking the live DeepBook quote for ${fromA} to ${toA}.`
        : "I'm pulling a live DeepBook swap quote on Sui.";
    }
    case 'get_best_swap_quote': {
      const fromA = sym(args?.fromAsset);
      const toA = sym(args?.toAsset);
      return fromA && toA
        ? `I'm racing live quotes for ${fromA} to ${toA} across Cetus, Aftermath, 7K, Bluefin, and DeepBook.`
        : "I'm racing live Sui swap quotes across Cetus, Aftermath, 7K, Bluefin, and DeepBook.";
    }
    case 'quote_cetus_swap':
      return "I'm pulling a live Cetus Aggregator swap quote on Sui.";
    case 'swap_on_cetus':
      return "I'm executing your swap exclusively via Cetus Aggregator on Sui.";
    case 'quote_aftermath_swap':
      return "I'm pulling a live Aftermath Router swap quote on Sui.";
    case 'swap_on_aftermath':
      return "I'm executing your swap exclusively via Aftermath Router on Sui.";
    case 'quote_7k_swap':
      return "I'm pulling a live 7K Aggregator swap quote on Sui.";
    case 'swap_on_7k':
      return "I'm executing your swap exclusively via 7K Aggregator on Sui.";
    case 'quote_bluefin_swap':
      return "I'm pulling a live Bluefin Spot CLMM swap quote on Sui.";
    case 'swap_on_bluefin':
      return "I'm executing your swap exclusively via Bluefin Spot on Sui.";
    case 'execute_spot_swap': {
      const fromA = sym(args?.fromAsset);
      const toA = sym(args?.toAsset);
      const venue = args?.preferredProtocol
        ? ` via ${String(args.preferredProtocol).replace(/_/g, ' ')}`
        : '';
      return fromA && toA
        ? `I'm executing your best-route ${fromA} to ${toA} swap${venue} on Sui.`
        : "I'm executing your best-route spot swap on Sui right now.";
    }
    case 'get_deepbook_orderbook':
      return "I'm reading the live DeepBook orderbook on Sui.";
    case 'get_deepbook_orders':
      return "I'm checking your open DeepBook orders and balances.";
    case 'swap_on_deepbook':
    case 'swap_coin': {
      const fromA = sym(args?.fromAsset);
      const toA = sym(args?.toAsset);
      return fromA && toA
        ? `I'm preparing your ${fromA} to ${toA} swap on DeepBook.`
        : "I'm preparing your swap on Sui right now.";
    }
    case 'place_deepbook_limit_order':
      return "I'm preparing your DeepBook limit order on Sui.";
    case 'cancel_deepbook_orders':
      return "I'm cancelling your open DeepBook order on Sui.";
    case 'withdraw_deepbook_manager':
      return "I'm sweeping your DeepBook funds back to your vault.";
    case 'monitor_sui_market':
      return "I'm scanning live Sui DEX pools, TVL, and market movers.";
    case 'analyze_sui_market': {
      const asset = sym(args?.asset || args?.symbol);
      return asset
        ? `I'm analyzing live ${asset} technicals and order flow on Sui.`
        : "I'm analyzing live Sui token technicals and liquidity.";
    }
    case 'inspect_sui_trades':
      return "I'm inspecting live Sui DEX trade flow and whale prints.";
    case 'predict_market_outlook':
      return "I'm scanning live Sui liquidity and building your outlook.";
    case 'render_onchain_line_chart':
      return "I'm building your interactive on-chain Sui chart now.";
    case 'render_data_visualization': {
      const ct =
        typeof args?.chartType === 'string' && args.chartType !== 'auto'
          ? args.chartType.replace(/_/g, ' ')
          : '';
      return ct
        ? `I'm building your interactive ${ct} visualization now.`
        : "I'm building your interactive data visualization now.";
    }
    case 'coingecko_mcp_execute':
      return "I'm querying live cross-chain crypto market data via CoinGecko MCP now.";
    case 'coingecko_mcp_search_docs':
      return "I'm checking CoinGecko MCP documentation now.";
    case 'sui_token_due_diligence':
      return "I'm running a Sui Move contract & CoinGecko due-diligence audit now.";
    case 'sui_price_guard':
      return "I'm verifying your Sui swap quote against CoinGecko fair value now.";
    case 'sui_why_moved':
      return "I'm checking why that Sui token moved over the last 24 hours.";
    case 'sui_pool_scout':
      return "I'm screening live Sui DEX pools against liquidity and wash-trade rules.";
    case 'sui_manage_alerts':
      return "I'm updating your Sui background watchers and watchlist now.";
    case 'stellar_manage_alerts':
      return "I'm checking and updating your Stellar Always Watching monitors and watchlist now.";
    case 'stellar_get_zk_vault':
      return "I'm inspecting your isolated Stellar Soroban ZK Vault balances and spend limits now.";
    case 'stellar_get_history':
      return "I'm fetching recent Stellar Horizon and Soroban vault activity now.";
    case 'stellar_prepare_zk_transfer':
      return "I'm validating your zero-gas Stellar BN254 Groth16 transfer now.";
    case 'near_intents_list_tokens':
      return "I'm checking supported cross-chain tokens on NEAR Intents now.";
    case 'near_intents_quote_swap':
      return "I'm fetching a live cross-chain swap quote via NEAR Intents 1Click now.";
    case 'near_intents_prepare_swap':
      return "I'm locking your live NEAR Intents cross-chain swap route now.";
    case 'near_intents_swap_status':
      return "I'm checking your live NEAR Intents cross-chain swap settlement status now.";
    case 'naira_onramp_quote':
      return "I'm fetching the live Nigerian Naira exchange rate and progressive fee now.";
    case 'naira_onramp_create':
      return "I'm generating your one-time Nigerian bank account for this Naira deposit now.";
    case 'naira_onramp_status':
      return "I'm checking your Naira bank deposit settlement status now.";
    case 'naira_offramp_quote':
      return "I'm checking the live Naira cash-out rate and progressive fee now.";
    case 'naira_offramp_create':
      return "I'm locking your live Naira bank cash-out order via Linq now.";
    case 'naira_offramp_status':
      return "I'm checking your Nigerian bank payout status now.";
    case 'stellar_coingecko_market':
      return "I'm fetching live Stellar market metrics from CoinGecko now.";
    case 'stellar_testnet_faucet':
      return "I'm funding your Stellar Testnet ZK Vault via the relayer now.";
    case 'sui_treasury_audit':
      return "I'm auditing that Sui treasury's balances, buffer, and concentration now.";
    case 'sui_multisig_treasury':
      return "I'm reviewing your Sui MultiSig treasury policy and TWAP rebalance plan.";
    case 'monitor_sui_nfts':
    case 'analyze_sui_nft':
    case 'inspect_sui_nft_trades':
      return "I'm scanning live Sui NFT collections and Kiosk activity.";
    case 'launch_nft_collection':
      return "I'm launching your NFT collection on Sui right now.";
    case 'mint_nft':
      return "I'm minting your NFT on Sui right now.";
    case 'update_nft_collection':
      return "I'm updating your NFT collection settings on Sui.";
    case 'check_mint_eligibility':
      return "I'm checking your mint eligibility and live drop stats right now.";
    case 'reveal_nft_collection':
      return "I'm executing the on-chain blind reveal for your NFT collection now.";
    case 'manage_my_kiosk':
      return "I'm checking your personal Sui Kiosk and NFTs right now.";
    case 'browse_nft_marketplace':
      return "I'm scanning live platform Kiosk NFT listings right now.";
    case 'discover_external_sui_nfts':
      return "I'm scanning verified external Sui Kiosk NFT listings on-chain right now.";
    case 'lock_or_place_nft_in_kiosk':
      return "I'm updating your NFT custody in your Sui Kiosk now.";
    case 'manipulate_nft':
      return "I'm updating your NFT traits and metadata on-chain right now.";
    case 'list_nft_in_kiosk':
      return "I'm listing your NFT in your Sui Kiosk right now.";
    case 'delist_nft_from_kiosk':
      return "I'm delisting your NFT from your Sui Kiosk right now.";
    case 'purchase_kiosk_nft':
      return "I'm preparing your Sui Kiosk NFT purchase now.";
    case 'withdraw_kiosk_profits':
      return "I'm withdrawing your Kiosk profits and royalties into your vault.";
    case 'transfer_nft':
      return "I'm transferring your NFT on Sui right now.";
    case 'burn_nft':
      return "I'm burning that NFT on Sui right now.";
    case 'compile_dynamic_token':
    case 'launch_and_tunnel': {
      const tokenSym = sym(args?.tokenSymbol);
      return tokenSym
        ? `I'm compiling and preparing the $${tokenSym} token launch on Sui.`
        : "I'm compiling and preparing your token launch on Sui.";
    }
    case 'buy_from_curve':
    case 'sell_to_curve': {
      const tokenSym = sym(args?.tokenSymbol);
      const verb = name === 'sell_to_curve' ? 'sale' : 'purchase';
      return tokenSym
        ? `I'm preparing your $${tokenSym} bonding curve ${verb} on Sui.`
        : `I'm preparing your bonding curve ${verb} on Sui.`;
    }
    case 'get_token_market_feed':
    case 'get_saved_objects':
      return "I'm checking live bonding curve prices and reserves on Sui.";
    case 'close_tunnel':
    case 'graduate_tunnel_to_vault':
    case 'initiate_graduation':
    case 'execute_graduation':
      return "I'm updating your bonding curve tunnel on Sui.";
    case 'remember_user_fact':
    case 'forget_user_memory':
    case 'recall_agent_memory':
    case 'list_user_facts':
      return "I'm checking your saved preferences right now.";
    case 'update_voice_persona':
    case 'set_agent_call_name':
      return "I'm updating your voice settings right now.";
    case 'register_iwallet_suins':
    case 'create_agent_iwallet':
      return "I'm updating your iWallet identity on Sui.";
    default:
      return formatCapabilityNarration(undefined, name);
  }
}

/**
 * Intent-aware opening narration when a request is first accepted, so single-step
 * fast-lanes immediately announce the specific user intent rather than "checking the plan".
 */
export function inferInitialRequestNarration(
  request: string,
  sourceTool?: 'execute_iwallet_action' | 'delegate_market_research' | 'user_decision'
): string {
  const clean = String(request || '').trim();
  if (sourceTool === 'delegate_market_research') {
    return "I'm scanning live Sui DEX liquidity and putting your outlook together.";
  }
  if (!clean) {
    return "I'm working on your request right now.";
  }
  const hasCompound = /\b(?:and\s+then|then\b|after\s+that)\b/i.test(clean);
  if (hasCompound) {
    return "I'm putting the steps together for that now.";
  }
  if (/\b(?:balances?|holdings?|portfolio|how\s+much\s+(?:[\w$]+\s+)?do\s+i\s+(?:have|hold)|what(?:'s|\s+is)\s+in\s+my\s+(?:wallet|vault))\b/i.test(clean) && !/\b(?:send|transfer|swap|price|worth)\b/i.test(clean)) {
    return "I'm checking your live Sui vault balances now.";
  }
  if (/\b(?:price|worth|trading\s+at|market\s*cap)\b/i.test(clean) && /\bsui\b/i.test(clean) && !/\b(?:chart|plot|predict|forecast|swap|send)\b/i.test(clean)) {
    return "I'm checking the live SUI price right now.";
  }
  if (/\b(?:history|transactions?|txs?|activity|receipts?)\b/i.test(clean)) {
    return "I'm scanning your recent Sui transactions on-chain now.";
  }
  if (/\b(?:off[- ]?ramp|cash\s*out|nigerian\s+bank|opay|palmpay|kuda|moniepoint|gtbank|gtb|uba)\b/i.test(clean)) {
    return "I'm locking your live Naira bank cash-out order via Linq now.";
  }
  if (
    /\b(?:on[- ]?ramp|nuban|virtual\s+(?:bank\s+)?account|bank\s+transfer|linq)\b|\b(?:naira|ngn|₦)\b/i.test(clean) &&
    !/\b(?:worth\s+in\s+naira|price\s+in\s+naira)\b/i.test(clean)
  ) {
    return "I'm generating your one-time Nigerian bank account for this Naira deposit now.";
  }
  if (/\b(?:passkey\s+(?:direct\s+)?send|direct\s+send)\b/i.test(clean)) {
    return "I'm preparing your Passkey direct transfer now.";
  }
  if (/\b(?:send|transfer|pay|tip|wire|withdraw)\b/i.test(clean)) {
    return "I'm verifying your transfer details on Sui.";
  }
  if (/\b(?:limit\s+order|cancel\s+(?:my\s+)?orders?)\b/i.test(clean)) {
    return "I'm checking your DeepBook order on Sui.";
  }
  if (/\b(?:order\s*book|l2|open\s+orders?|deepbook\s+pools?)\b/i.test(clean)) {
    return "I'm checking the live DeepBook orderbook on Sui.";
  }
  if (/\b(?:swap|convert|exchange|quote)\b/i.test(clean)) {
    return "I'm checking live Sui swap routes and pricing.";
  }
  if (/\b(?:chart|graph|plot|candlestick|candles?)\b/i.test(clean)) {
    return "I'm building your interactive Sui chart now.";
  }
  if (/\b(?:predict|forecast|outlook|analyze|analysis|rsi|macd|tvl|movers?|gainers?)\b/i.test(clean)) {
    return "I'm analyzing live on-chain Sui market data.";
  }
  if (parseOpenNftArtStudioFastPath(clean)) {
    return "I'm opening your NFT Studio now.";
  }
  if (/\b(?:mint\s+(?:an?\s+)?nft)\b/i.test(clean)) {
    return "I'm minting your NFT on Sui right now.";
  }
  if (/\b(?:nfts?|kiosk|floor\s+price|collections?|sweeps?)\b/i.test(clean)) {
    return "I'm scanning live Sui NFT collections and Kiosk listings.";
  }
  if (/\b(?:launch|deploy|bonding\s*curve|meme\s*coin|token\s+feed)\b|\$[a-z]{2,10}\b/i.test(clean)) {
    return "I'm checking the bonding curve on Sui right now.";
  }
  if (/\b(?:deposit|receive|top\s*up|fund\s+my)\b/i.test(clean)) {
    return "I'm pulling up your deposit details now.";
  }
  if (/\b(?:voice|accent|british|american|australian|nigerian|masculine|feminine|diction|persona)\b/i.test(clean)) {
    return "I'm updating your voice settings right now.";
  }
  if (/\b(?:remember|forget|recall|memor(?:y|ies)|facts?)\b/i.test(clean)) {
    return "I'm updating your saved preferences.";
  }
  return "I'm putting the steps together for your request now.";
}

/**
 * Formats live Orchestrator execution events into natural first-person ("I'm ...")
 * speech & UI updates with zero mention of internal agents, specialists, or orchestration.
 */
export function formatOrchestrationNarration(input: OrchestrationNarrationInput): string {
  const cleanDetail = stripPrematureCompletionClaims(sanitizeSinglePersonaText(input.detail));

  switch (input.phase) {
    case 'accepted':
      return cleanDetail || "I'm working on your request right now.";

    case 'plan_ready': {
      const steps = typeof input.taskCount === 'number' && input.taskCount >= 2 ? input.taskCount : 0;
      if (steps >= 2 && cleanDetail) {
        return `I'm handling that in ${steps} steps: ${cleanDetail.replace(/\.+$/, '')}.`;
      }
      if (steps >= 2) {
        return `I'm coordinating ${steps} steps for your request now.`;
      }
      return cleanDetail || "I'm starting on that right now.";
    }

    case 'specialist_started':
      return formatCapabilityNarration(input.specialist, input.capability);

    case 'cancel_window': {
      if (!cleanDetail) {
        return "I'm about to submit that in 3 seconds — say stop if you want to cancel.";
      }
      if (/^i(?:'m|\s+am)\b/i.test(cleanDetail)) {
        return cleanDetail.endsWith('.') ? cleanDetail : `${cleanDetail}.`;
      }
      const lowerFirst = cleanDetail.charAt(0).toLowerCase() + cleanDetail.slice(1);
      const sentence = `I'm ${lowerFirst}`;
      return sentence.endsWith('.') ? sentence : `${sentence}.`;
    }

    case 'ptb_fusion':
      return "I'm bundling those steps into one atomic Sui transaction now.";

    case 'auto_recovery':
      return "I'm consolidating your split vault balances first, then retrying.";

    case 'saga_advance':
      return "The first step is confirmed on-chain — I'm moving on to the next step now.";

    case 'stage_milestone': {
      if (!cleanDetail) {
        return formatCapabilityNarration(input.specialist, input.capability);
      }
      if (/^i(?:'m|\s+am)\b/i.test(cleanDetail)) {
        return cleanDetail.endsWith('.') ? cleanDetail : `${cleanDetail}.`;
      }
      const lowerFirst = cleanDetail.charAt(0).toLowerCase() + cleanDetail.slice(1);
      const sentence = `I'm ${lowerFirst.replace(/\.{2,}$/, '')}`;
      return sentence.endsWith('.') ? sentence : `${sentence}.`;
    }

    case 'awaiting_device':
      return cleanDetail || "I'm finishing that up for you right now.";

    case 'awaiting_user':
      return cleanDetail || 'Please let me know how you would like to proceed.';

    case 'settled':
    case 'done':
      return cleanDetail || 'All set.';

    case 'cancelled':
      return cleanDetail || "I've cancelled that for you.";

    case 'failed':
      return cleanDetail || 'I ran into an issue with that request.';

    default:
      return formatCapabilityNarration(input.specialist, input.capability);
  }
}

export interface BriefInput {
  status: TaskStatus | 'out_of_scope';
  actionNoun?: string;
  rawReply?: string;
  awaitingUserReason?: string;
  isPasskeyPending?: boolean;
  hasInteractiveUi?: boolean;
  errorMessage?: string;
}

export interface BriefOutput {
  spokenBrief: string;
  instruction: string;
}

/**
 * State-gated spoken brief builder.
 * Guarantees grammatical tense matches task state so Gemini Live NEVER claims
 * an action succeeded while it is `queued`, `running`, `awaiting_user`, or `awaiting_device`.
 */
export function buildStateGatedBrief(input: BriefInput): BriefOutput {
  const noun = (input.actionNoun || 'request').trim();
  const cleanRaw = input.rawReply ? sanitizeForSpeech(input.rawReply) : '';

  switch (input.status) {
    case 'queued':
    case 'running': {
      const safe = stripPrematureCompletionClaims(cleanRaw);
      return {
        spokenBrief: safe || `Working on your ${noun} right now.`,
        instruction:
          'This task is still in progress. Keep your reply in present tense in one brief sentence and NEVER claim it is done.',
      };
    }

    case 'awaiting_user': {
      const prompt = sanitizeForSpeech(input.awaitingUserReason || cleanRaw);
      return {
        spokenBrief: prompt || `Please confirm how you would like to proceed with your ${noun}.`,
        instruction:
          'Ask the user concisely for their decision (confirm, cancel, or modify). Do NOT claim the action has executed.',
      };
    }

    case 'awaiting_device': {
      const safe = stripPrematureCompletionClaims(cleanRaw);
      if (input.isPasskeyPending) {
        return {
          spokenBrief:
            safe ||
            `I prepared your Passkey ${noun}. Tap Authorize with Passkey on screen to complete it.`,
          instruction:
            'The Passkey transaction has NOT executed on-chain yet — it is waiting for the user to tap "Authorize with Passkey" on screen. Ask them concisely to authorize and NEVER claim it is sent or complete.',
        };
      }
      return {
        spokenBrief: safe || `I'm submitting your ${noun} right now — just a moment.`,
        instruction:
          'This request is still in progress and has NOT finished yet. Let the user know warmly in 1 short present-tense sentence without technical jargon (never say ZK proof or Groth16), and NEVER claim the swap, transfer, or order is complete, finished, or confirmed yet.',
      };
    }

    case 'done': {
      const hasBankTransferDetails =
        /\b(?:nuban|account\s+\d{10}|bank|₦)\b/i.test(cleanRaw) && /\b\d{10}\b/.test(cleanRaw);
      return {
        spokenBrief: cleanRaw || 'Done. Check your screen for details.',
        instruction: input.hasInteractiveUi
          ? 'An interactive display is now visible directly on the user screen. Deliver spokenReply in 1 short warm first-person sentence guiding them to the screen card — never ask verbally for fields already shown on screen or read long lists.'
          : hasBankTransferDetails
            ? 'Deliver spokenReply warmly and clearly, reading back the exact ₦ amount, bank name, 10-digit account number, account name, and destination vault verbatim, and let the user know the copyable bank transfer card is on screen.'
            : 'Deliver spokenReply warmly and concisely in 1-2 short sentences, preserving every token symbol and numeric balance verbatim without 0x hex hashes.',
      };
    }

    case 'cancelled': {
      return {
        spokenBrief: cleanRaw || `Cancelled your ${noun}.`,
        instruction: 'Confirm concisely in one short sentence that the task was cancelled.',
      };
    }

    case 'out_of_scope': {
      return {
        spokenBrief:
          cleanRaw ||
          "I can't handle that kind of request just yet.",
        instruction:
          'Politely let the user know in one short first-person sentence that you cannot handle that request yet, without mentioning internal agents or specialists.',
      };
    }

    case 'failed':
    default: {
      const msg = sanitizeForSpeech(input.errorMessage || cleanRaw || 'Something went wrong.');
      return {
        spokenBrief: msg.startsWith('I ran into') ? msg : `I ran into an issue: ${msg}`,
        instruction: input.hasInteractiveUi
          ? 'Explain the shortfall briefly in one sentence and let the user know they can fund their vault directly from an external wallet using the address, QR code, or cross-chain card shown on screen.'
          : 'Explain the issue briefly and clearly in one sentence without hex hashes.',
      };
    }
  }
}
