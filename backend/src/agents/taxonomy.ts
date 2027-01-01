import { MCP_TOOLS, MCP_TOOLS_BY_NAME } from '../mcp/tools/index.js';
import {
  REGISTERED_AGENT_IDS,
  type AgentId,
  type McpToolDefinition,
  type ToolRiskClass,
} from '../mcp/tools/types.js';
import { resolveDeepBookSwapRoute, DEEPBOOK_TESTNET_COINS } from '../deepbook/deepbook.service.js';
import type { SwapPair, VenueDescriptor } from './venues/types.js';

export type AgentKind = 'core' | 'venue' | 'hybrid';

export interface AgentCapabilityCard {
  id: AgentId;
  kind: AgentKind;
  name: string;
  summary: string;
  specialization: string;
  capabilities: readonly string[];
  compoundCapabilities?: readonly string[];
  movesFunds: boolean;
  ownedTools: readonly string[];
  canonicalTools: readonly string[];
  readGrants: readonly string[];
  allowedTools: readonly string[];
}

export interface ReadGrantSpec {
  tool: string;
  owner: AgentId;
  grantedTo: readonly AgentId[];
  reason: string;
}

/**
 * Explicit, auditable read-only grants that avoid cross-agent hops on latency-sensitive hot paths.
 * Security invariant: ONLY risk === 'R' tools may ever appear here. F / C / S tools are strictly owner-only.
 */
export const READ_GRANTS: readonly ReadGrantSpec[] = [
  {
    tool: 'resolve_transfer_recipient',
    owner: 'identity',
    grantedTo: ['wallet', 'payroll', 'scheduler', 'nft'],
    reason: 'resolves @username / .iwallet.sui / external recipients in one run for transfers, bulk payouts, scheduled payments, NFT gifts, and exclusive Kiosk offers',
  },
  {
    tool: 'get_agent_wallet_assets',
    owner: 'wallet',
    grantedTo: ['payroll', 'scheduler', 'deepbook', 'cetus', 'aftermath', 'sevenk', 'bluefin', 'perps', 'yield', 'prediction', 'nft', 'onramp', 'offramp'],
    reason: 'read-only vault balance check before bulk payouts, scheduled payments, DeFi trades, perps margin, LP/yield deposits, prediction bets, Kiosk purchases, or fiat onramp/offramp routing',
  },
  {
    tool: 'resolve_token_metadata',
    owner: 'wallet',
    grantedTo: ['payroll', 'scheduler', 'deepbook', 'cetus', 'aftermath', 'sevenk', 'bluefin', 'yield', 'prediction'],
    reason: 'resolves arbitrary Sui Coin<T> tickers and Move type tags before composing bulk payouts, scheduled payments, spot, yield, or prediction PTBs',
  },
  {
    tool: 'get_sui_price',
    owner: 'market',
    grantedTo: ['deepbook', 'cetus', 'aftermath', 'sevenk', 'bluefin', 'perps', 'prediction', 'offramp'],
    reason: 'USD quote context while evaluating spot prices, perp notional/margin, prediction stakes, or crypto-to-fiat offramp conversions',
  },
  {
    tool: 'render_data_visualization',
    owner: 'market',
    grantedTo: ['wallet', 'payroll', 'deepbook', 'perps', 'yield', 'prediction', 'launchpad', 'nft', 'policy', 'stellar'],
    reason: 'read-only Apache ECharts 6 diagram rendering so any specialist can visualize its domain data directly in the conversation',
  },
  {
    tool: 'coingecko_mcp_execute',
    owner: 'market',
    grantedTo: ['stellar'],
    reason: 'read-only cross-chain CoinGecko Official MCP queries for global market comparisons alongside Stellar analytics',
  },
];

export interface AgentDescriptorMeta {
  id: AgentId;
  kind: AgentKind;
  name: string;
  summary: string;
  specialization: string;
  capabilities: readonly string[];
  compoundCapabilities?: readonly string[];
}

export const AGENT_DESCRIPTORS: Record<AgentId, AgentDescriptorMeta> = {
  wallet: {
    id: 'wallet',
    kind: 'core',
    name: 'Wallet Agent',
    summary:
      'Owns balances, on-chain activity, receiving/staging deposits, sending/transferring funds, and compound swaps (autonomous best-route execution across registered DEX venues).',
    specialization: 'Holdings, activity, receive (staging), transfer, compound swap',
    capabilities: [
      'check_balance',
      'resolve_token_metadata',
      'view_history',
      'request_deposit',
      'stage_received_assets',
      'send_asset',
      'passkey_direct_send',
      'swap',
      'atomic_ptb',
      'near_intents_list_tokens',
      'near_intents_quote_swap',
      'near_intents_prepare_swap',
      'near_intents_swap_status',
    ],
    compoundCapabilities: ['swap', 'atomic_ptb'],
  },
  payroll: {
    id: 'payroll',
    kind: 'core',
    name: 'Bulk Payout Agent',
    summary:
      'Conversational multi-recipient bulk payment & payroll specialist: builds, edits, removes, equally splits, previews, validates, and atomically executes batch SUI/USDC/token payouts in ONE Sui PTB (respecting V8 Trusted Allowlist cap exemptions with automatic 1-tap Passkey batch fallback when over cap).',
    specialization:
      'Conversational bulk payments, payroll lists, equal splits, and atomic multi-recipient transfers',
    capabilities: [
      'manage_bulk_payout_list',
      'execute_bulk_transfer',
      'prepare_passkey_bulk_transfer',
    ],
  },
  scheduler: {
    id: 'scheduler',
    kind: 'core',
    name: 'Scheduled Payments & Reminders Agent',
    summary:
      'Dedicated scheduled payments & transaction reminders specialist: schedules ANY payment or transaction the user might forget (one-time or recurring transfers, swaps, buys/sells, staking/claims, bridges, Naira cash-outs, NFT mints, bills with expiry, allowances, payroll schedules, incoming-funds debts/promises & to-get reserves), lists active & drafted schedules/reminders, manages/pauses/resumes/updates/cancels/settles them, and reminds/auto-drafts when due or when money lands in the vault.',
    specialization:
      'Scheduled payments, transaction reminders (swaps, trades, claims, bridges, cash-outs, transfers), recurring bills, allowances, payroll, debts/promises & incoming-funds auto-draft reserves',
    capabilities: [
      'create_scheduled_obligation',
      'list_scheduled_obligations',
      'manage_scheduled_obligation',
    ],
  },
  deepbook: {
    id: 'deepbook',
    kind: 'venue',
    name: 'Spot & CLOB DEX Worker',
    summary:
      'Unified Spot Aggregator & DeepBook V3 CLOB worker: races quotes across Cetus Aggregator, Aftermath Router, 7K Meta-Aggregator, Bluefin Spot CLMM, and DeepBook V3 — with automatic blended split routing and long-tail Coin<T> discovery — executes atomic ZK swaps, and manages CLOB limit orders & BalanceManager.',
    specialization:
      'Everyday market swaps, long-tail tokens, and best blended spot execution (Cetus / Aftermath / 7K / Bluefin / DeepBook V3)',
    capabilities: [
      'spot_quote',
      'spot_swap',
      'place_limit_order',
      'deepbook_pools',
      'deepbook_quote',
      'deepbook_orderbook',
      'deepbook_orders',
      'deepbook_swap',
      'deepbook_limit_order',
      'deepbook_cancel_orders',
      'deepbook_withdraw_manager',
    ],
  },
  cetus: {
    id: 'cetus',
    kind: 'venue',
    name: 'Cetus Swap Agent',
    summary:
      'Dedicated Sui DEX venue specialist for Cetus Aggregator V3 (Cetus CLMM/DLMM + Cetus-aggregated pools). Handles quotes and atomic ZK-verified swaps for everyday market pairs and long-tail Sui tokens; raced automatically by Wallet Agent unless explicitly requested.',
    specialization: 'Cetus Aggregator V3 spot quotes, long-tail tokens, and atomic swaps',
    capabilities: ['cetus_quote', 'cetus_swap'],
  },
  aftermath: {
    id: 'aftermath',
    kind: 'venue',
    name: 'Aftermath Swap Agent',
    summary:
      'Dedicated Sui DEX venue specialist for Aftermath Smart Router (Aftermath AMM + multi-hop Sui DEX routing). Handles quotes and atomic ZK-verified swaps for everyday market pairs and long-tail Sui tokens; raced automatically by Wallet Agent unless explicitly requested.',
    specialization: 'Aftermath Smart Router spot quotes, long-tail tokens, and atomic swaps',
    capabilities: ['aftermath_quote', 'aftermath_swap'],
  },
  sevenk: {
    id: 'sevenk',
    kind: 'venue',
    name: '7K Aggregator Agent',
    summary:
      'Dedicated Sui DEX venue specialist for 7K Meta-Aggregator across Sui liquidity venues. Handles quotes and atomic ZK-verified swaps for everyday market pairs and long-tail Sui tokens; raced automatically by Wallet Agent unless explicitly requested.',
    specialization: '7K Meta-Aggregator spot quotes, long-tail tokens, and atomic swaps',
    capabilities: ['sevenk_quote', 'sevenk_swap'],
  },
  bluefin: {
    id: 'bluefin',
    kind: 'venue',
    name: 'Bluefin Spot Agent',
    summary:
      'Dedicated Sui DEX venue specialist for Bluefin Spot CLMM liquidity pools. Handles tight-spread quotes and atomic ZK-verified swaps on Bluefin Spot; raced automatically by Wallet Agent unless explicitly requested.',
    specialization: 'Bluefin Spot CLMM quotes, tight-spread swaps, and atomic execution',
    capabilities: ['bluefin_quote', 'bluefin_swap'],
  },
  perps: {
    id: 'perps',
    kind: 'venue',
    name: 'Perps & Leverage Worker',
    summary:
      'Dedicated multi-chain perpetual futures worker routing Sui (Bluefin & Aftermath Perps) and Solana (Drift & Jupiter Perps) with live funding/mark telemetry, deterministic leverage caps (max 5x default / 10x hard), and liquidation margin-health checks.',
    specialization: 'Multi-chain perpetual futures (Sui & Solana), live funding rates, leverage & margin management',
    capabilities: [
      'get_funding_rates',
      'get_perp_positions',
      'open_perp_position',
      'close_perp_position',
      'manage_margin',
    ],
  },
  yield: {
    id: 'yield',
    kind: 'venue',
    name: 'Yield, LP & Autopilot Worker',
    summary:
      'Capital deployment & autonomous trading worker routing Safe Harbor liquidity protocols (STEAMM/Suilend, Kriya, Turbos CLMM, Momentum, FlowX, Aftermath afSUI) and closed-loop Autopilot staking, 24/7 positive micro-margin monitoring, pause-to-yield, and owner recall.',
    specialization:
      'Autopilot stake-monitor-yield sessions, Safe Harbor liquidity pools, yield vaults, LST staking (afSUI), and reward claims',
    capabilities: [
      'list_yield_opportunities',
      'provide_liquidity',
      'enter_yield_vault',
      'stake_lst',
      'claim_rewards',
      'get_autopilot_status',
      'start_autopilot_session',
      'run_autopilot_scan',
      'pause_autopilot_to_yield',
      'recall_autopilot_session',
    ],
  },
  prediction: {
    id: 'prediction',
    kind: 'core',
    name: 'Live Betting Specialist',
    summary:
      'Specialized live betting agent scanning active markets across Sports, Stocks, Tech, Meme, Trending (online clout), Crypto & Politics, quantitatively grading opportunities (S/A/B/C/D) on liquidity, momentum, payout asymmetry, urgency, spread, risk & Half-Kelly sizing, and preparing 1-tap vault bets.',
    specialization: 'Live betting across Sports, Stocks, Tech, Meme, Trending & Crypto, 6-factor bet grading, odds analysis, direct stake execution',
    capabilities: [
      'list_prediction_markets',
      'analyze_prediction_market',
      'place_polymarket_bet',
      'get_market_odds',
      'get_my_prediction_positions',
      'create_prediction_market',
      'buy_outcome_shares',
      'redeem_winnings',
    ],
  },
  identity: {
    id: 'identity',
    kind: 'core',
    name: 'Identity Agent',
    summary:
      'Manages user profile, iWallet provisioning, SuiNS .iwallet.sui registration, agent call names, and recipient resolution.',
    specialization: 'Account, names, recipient resolution',
    capabilities: [
      'get_profile',
      'resolve_suins',
      'find_platform_names',
      'resolve_recipient',
      'check_call_name',
      'set_call_name',
      'register_suins',
      'create_iwallet',
    ],
  },
  market: {
    id: 'market',
    kind: 'core',
    name: 'Market Analyst Agent',
    summary:
      'Quantitative Sui market intelligence, live SUI pricing, DEX pool monitoring, trade inspection, full Apache ECharts 6 data visualizations (all 24 diagram types), and probabilistic market forecasts.',
    specialization: 'Prices, intel, forecasts, charts & ECharts 6 visualizations',
    capabilities: [
      'get_sui_price',
      'monitor_market',
      'analyze_market',
      'inspect_trades',
      'render_chart',
      'render_data_visualization',
      'coingecko_mcp_execute',
      'coingecko_mcp_search_docs',
      'predict_market_outlook',
      'sui_token_due_diligence',
      'sui_why_moved',
      'sui_pool_scout',
    ],
  },
  launchpad: {
    id: 'launchpad',
    kind: 'hybrid',
    name: 'Launchpad Agent',
    summary:
      'Token compilation, launch-and-tunnel deployment, bonding-curve venue trading ($TOKEN <-> SUI), Cetus graduation lifecycle, and saved Sui object registry.',
    specialization: 'Token launch, bonding curve venue, Cetus graduation, object registry',
    capabilities: [
      'compile_token',
      'launch_token',
      'close_tunnel',
      'buy_from_curve',
      'sell_to_curve',
      'token_market_feed',
      'graduate_to_cetus',
      'manage_saved_objects',
    ],
  },
  nft: {
    id: 'nft',
    kind: 'core',
    name: 'NFT Studio & Kiosk Agent',
    summary:
      'Launches Sui NFT collections, mints and manipulates on-chain NFTs (metadata, traits, accessories, freeze), locks/places/lists/delists/buys NFTs in Sui Kiosks with enforced royalties, withdraws Kiosk & royalty profits, transfers/burns unlocked NFTs, and provides Sui NFT market analytics.',
    specialization: 'NFT launchpad, Sui Kiosk locking, NFT manipulation, Kiosk listings/trading, and NFT market intel',
    capabilities: [
      'list_nft_templates',
      'browse_nft_art_styles',
      'preview_nft_contract',
      'launch_nft_collection',
      'mint_nft',
      'update_nft_collection',
      'check_mint_eligibility',
      'reveal_nft_collection',
      'manage_my_kiosk',
      'browse_nft_marketplace',
      'discover_external_sui_nfts',
      'lock_or_place_nft_in_kiosk',
      'manipulate_nft',
      'execute_nft_action',
      'list_nft_in_kiosk',
      'delist_nft_from_kiosk',
      'purchase_kiosk_nft',
      'withdraw_kiosk_profits',
      'transfer_nft',
      'burn_nft',
      'monitor_nfts',
      'analyze_nft',
      'inspect_nft_trades',
    ],
  },
  memory: {
    id: 'memory',
    kind: 'core',
    name: 'Memory & Persona Agent',
    summary:
      'Stores, recalls, lists, and deletes personal user facts/aliases/preferences and updates the user voice persona.',
    specialization: 'Facts, aliases, preferences, and voice persona',
    capabilities: [
      'remember_fact',
      'recall_memory',
      'list_facts',
      'forget_memory',
      'update_voice_persona',
    ],
  },
  policy: {
    id: 'policy',
    kind: 'core',
    name: 'Policy Guardrail Agent',
    summary:
      'Manages on-chain AgentPolicy spending caps, recipient allowlist entries, and pre-trade policy validation.',
    specialization: 'On-chain spending guardrails and allowlist',
    capabilities: [
      'create_risk_policy',
      'add_allowlisted_address',
      'prepare_policy_budget_update',
      'validate_agent_trade',
      'sui_manage_alerts',
      'sui_multisig_treasury',
    ],
  },
  stellar: {
    id: 'stellar',
    kind: 'core',
    name: 'Stellar Soroban BN254 ZK Vault Agent',
    summary:
      'Isolated Stellar Soroban BN254 Groth16 ZK Vault specialist: reads live XLM SAC & USDC SAC balances and on-chain spend caps, inspects Horizon & Soroban activity, prepares non-custodial 0-gas browser-proved ZK transfers, funds Testnet vaults, and fetches live CoinGecko Stellar (XLM) market intelligence.',
    specialization:
      'Stellar Soroban BN254 Groth16 ZK Vaults, 0-gas Fee-Bump transfers, Horizon history, and CoinGecko XLM market intel',
    capabilities: [
      'stellar_get_zk_vault',
      'stellar_get_history',
      'stellar_prepare_zk_transfer',
      'stellar_coingecko_market',
      'stellar_testnet_faucet',
      'stellar_manage_alerts',
    ],
  },
  onramp: {
    id: 'onramp',
    kind: 'core',
    name: 'Naira Onramp Agent',
    summary:
      'Dedicated Nigerian Naira (₦) fiat-to-crypto deposit specialist: fetches live Linq NGN/USD & NGN/XLM rates with progressive fees (0.10% -> 0.01%), generates one-time Nigerian NUBAN virtual bank accounts delivering directly into the user Sui Vault (USDC) or Stellar Vault (USDC/XLM), handles one-time NIN verification when needed, and tracks live deposit settlement.',
    specialization:
      '₦ Naira bank transfers (Linq NUBAN) directly into Sui Vault (USDC) or Stellar Vault (USDC/XLM)',
    capabilities: [
      'naira_onramp_quote',
      'naira_onramp_create',
      'naira_onramp_status',
    ],
  },
  offramp: {
    id: 'offramp',
    kind: 'core',
    name: 'Naira Offramp Agent',
    summary:
      'Dedicated crypto-to-Nigerian-bank cash-out specialist: converts any USD, crypto (USDC/XLM/SUI), NGN, or all-balance amount at live Linq rates, inspects & smartly aggregates BOTH Sui and Stellar vaults via NEAR Intents when split, auto-resolves the bank account holder name from verified profile, locks Linq payouts, grosses up Sui on-chain fees so Linq receives exact net USDC, pulls crypto straight from the user vault via ZK/Passkey, and tracks live bank payout settlement.',
    specialization:
      'Autonomous Sui/Stellar crypto-to-₦ Nigerian bank payouts (OPay, GTBank, UBA, Access, Zenith, Kuda & 28 CBN banks via Linq)',
    capabilities: [
      'naira_offramp_quote',
      'naira_offramp_create',
      'naira_offramp_status',
    ],
  },
  billpay: {
    id: 'billpay',
    kind: 'core',
    name: 'Bill Payment Agent',
    summary:
      'Dedicated high-speed, deterministic Nigerian utility bill payment specialist: handles instant airtime (MTN/Airtel/Glo/9mobile with automatic phone prefix detection), catalog-grounded mobile data bundles (SME/CG/Direct), mandatory pre-verified electricity tokens across all 12 Nigerian DisCos, Cable TV renewals (DStv/GOtv/StarTimes/Showmax), betting wallet top-ups, exam/recharge ePINs, idempotent execution, and live transaction requery.',
    specialization:
      'Nigerian utility bill payments (Airtime, Data, Electricity DisCos, Cable TV, Betting Wallets & ePINs)',
    capabilities: [
      'vtu_list_catalog',
      'vtu_verify_customer',
      'vtu_buy_airtime',
      'vtu_buy_data',
      'vtu_pay_utility_bill',
      'vtu_transaction_status',
      'vtu_wallet_balance',
    ],
  },
};

function isSuiAssetToken(raw: string): boolean {
  const s = String(raw || '').trim();
  if (!s) return false;
  const upper = s.replace(/^\$/, '').toUpperCase();
  if (upper === 'SUI') return true;
  return /^0x0*2::sui::sui$/i.test(s);
}

function isDeepBookKnownCoin(raw: string): boolean {
  const s = String(raw || '').trim();
  if (!s || s.startsWith('$')) return false;
  if (s.includes('::')) {
    const parts = s.split('::');
    if (parts.length === 3) {
      const normalized = `0x${parts[0].replace(/^0x/i, '').replace(/^0+/, '') || '0'}::${parts[1].toLowerCase()}::${parts[2].toLowerCase()}`;
      for (const coin of Object.values(DEEPBOOK_TESTNET_COINS)) {
        const cp = coin.type.split('::');
        const cn = `0x${cp[0].replace(/^0x/i, '').replace(/^0+/, '') || '0'}::${cp[1].toLowerCase()}::${cp[2].toLowerCase()}`;
        if (cn === normalized) return true;
      }
    }
    return false;
  }
  const upper = s.toUpperCase();
  return (
    Boolean(DEEPBOOK_TESTNET_COINS[upper]) ||
    upper === 'USDC' ||
    upper === 'USDC.E' ||
    upper === 'USDT' ||
    upper === 'BTC' ||
    upper === 'WBTC' ||
    upper === 'XBTC'
  );
}

function isLaunchpadCurveToken(raw: string, knownCurveSymbols?: ReadonlySet<string>): boolean {
  const s = String(raw || '').trim();
  if (!s) return false;
  if (isSuiAssetToken(s)) return false;
  if (isDeepBookKnownCoin(s)) return false;
  // Explicit $TOKEN notation (e.g. $PEPE, $GOLDMAN)
  if (/^\$[A-Za-z][A-Za-z0-9_]{1,15}$/.test(s)) return true;
  // Known launched curve symbol from DB/context
  const upper = s.replace(/^\$/, '').toUpperCase();
  if (knownCurveSymbols && knownCurveSymbols.has(upper)) return true;
  // Custom Move coinType (not in DeepBook coins and not SUI)
  if (/^0x[0-9a-fA-F]+::[A-Za-z0-9_]+::[A-Za-z0-9_]+$/.test(s)) return true;
  return false;
}

const KNOWN_SUI_SPOT_AGGREGATOR_SYMBOLS = new Set([
  'SUI',
  'USDC',
  'USDC.E',
  'USDT',
  'DEEP',
  'WAL',
  'BTC',
  'WBTC',
  'XBTC',
  'CETUS',
  'BLUE',
  'NAVX',
  'NAVI',
  'SCA',
  'NS',
  'SUINS',
  'BUCK',
  'SEND',
  'AFSUI',
  'HASUI',
  'VSUI',
  'SSUI',
  'TURBOS',
  'FLOWX',
  'LOFI',
  'HIPPO',
  'SUDENG',
  'BLUB',
]);

function isDeepBookOnlyTestnetAlias(raw: string): boolean {
  const upper = String(raw || '').trim().toUpperCase();
  return upper === 'DBUSDC' || upper === 'DBUSDT' || upper === 'DBTC';
}

function supportsSpotAggregatorPair(pair: SwapPair): boolean {
  const from = String(pair.from || '').trim();
  const to = String(pair.to || '').trim();
  if (!from || !to) return false;
  if (from.startsWith('$') || to.startsWith('$')) return false;
  const fromUpper = from.toUpperCase();
  const toUpper = to.toUpperCase();
  if (fromUpper === toUpper) return false;
  if (isDeepBookOnlyTestnetAlias(fromUpper) || isDeepBookOnlyTestnetAlias(toUpper)) {
    return false;
  }
  if (
    pair.knownCurveSymbols &&
    (pair.knownCurveSymbols.has(fromUpper) || pair.knownCurveSymbols.has(toUpper))
  ) {
    return false;
  }
  const isKnown = (s: string) =>
    /^0x[0-9a-fA-F]{1,64}::[A-Za-z_][A-Za-z0-9_]*::[A-Za-z_][A-Za-z0-9_]*$/.test(s) ||
    KNOWN_SUI_SPOT_AGGREGATOR_SYMBOLS.has(s.toUpperCase());
  return isKnown(from) && isKnown(to);
}

/**
 * Static venue descriptors registered in Phase 0.
 * Each DEX venue (DeepBook, Cetus, Aftermath, 7K, Bluefin, Launchpad) is a first-class registered
 * specialist agent raced in parallel by `WalletRoutePlanner` unless the user exclusively requests one.
 */
export const VENUES: readonly VenueDescriptor[] = [
  {
    id: 'deepbook',
    kind: 'venue',
    label: 'DeepBook V3',
    supports(pair: SwapPair): boolean {
      const from = String(pair.from || '').trim();
      const to = String(pair.to || '').trim();
      if (!from || !to) return false;
      if (from.startsWith('$') || to.startsWith('$')) return false;
      try {
        resolveDeepBookSwapRoute({ fromAsset: from, toAsset: to });
        return true;
      } catch {
        return false;
      }
    },
  },
  {
    id: 'cetus',
    kind: 'venue',
    label: 'Cetus Swap Agent',
    supports: supportsSpotAggregatorPair,
  },
  {
    id: 'aftermath',
    kind: 'venue',
    label: 'Aftermath Swap Agent',
    supports: supportsSpotAggregatorPair,
  },
  {
    id: 'sevenk',
    kind: 'venue',
    label: '7K Aggregator Agent',
    supports: supportsSpotAggregatorPair,
  },
  {
    id: 'bluefin',
    kind: 'venue',
    label: 'Bluefin Spot Agent',
    supports: supportsSpotAggregatorPair,
  },
  {
    id: 'launchpad',
    kind: 'venue',
    label: 'Launchpad Bonding Curve',
    supports(pair: SwapPair): boolean {
      const from = String(pair.from || '').trim();
      const to = String(pair.to || '').trim();
      if (!from || !to) return false;
      const fromIsSui = isSuiAssetToken(from);
      const toIsSui = isSuiAssetToken(to);
      if (fromIsSui === toIsSui) return false;
      const other = fromIsSui ? to : from;
      return isLaunchpadCurveToken(other, pair.knownCurveSymbols);
    },
  },
];

export const VENUES_BY_ID: ReadonlyMap<AgentId, VenueDescriptor> = new Map(
  VENUES.map((v) => [v.id, v])
);

export function findSupportingVenues(pair: SwapPair): VenueDescriptor[] {
  return VENUES.filter((v) => v.supports(pair));
}

// ---------------------------------------------------------------------------
// Derived Single-Source-of-Truth Maps (computed directly from MCP_TOOLS)
// ---------------------------------------------------------------------------

function buildTaxonomyMaps(tools: ReadonlyArray<McpToolDefinition<any>>) {
  const ownerByTool = new Map<string, AgentId>();
  const riskByTool = new Map<string, ToolRiskClass>();
  const toolsByAgent = {} as Record<AgentId, string[]>;
  const canonicalToolsByAgent = {} as Record<AgentId, string[]>;
  const readGrantsByAgent = {} as Record<AgentId, string[]>;
  const allowedToolsByAgent = {} as Record<AgentId, string[]>;

  for (const agentId of REGISTERED_AGENT_IDS) {
    toolsByAgent[agentId] = [];
    canonicalToolsByAgent[agentId] = [];
    readGrantsByAgent[agentId] = [];
    allowedToolsByAgent[agentId] = [];
  }

  for (const tool of tools) {
    if (ownerByTool.has(tool.name)) {
      throw new Error(`Duplicate tool registration detected in taxonomy: "${tool.name}"`);
    }
    if (!toolsByAgent[tool.agent]) {
      throw new Error(`Tool "${tool.name}" references unknown agent "${String(tool.agent)}"`);
    }
    ownerByTool.set(tool.name, tool.agent);
    riskByTool.set(tool.name, tool.risk);
    toolsByAgent[tool.agent].push(tool.name);
    if (!tool.legacy && !tool.legacyCompound) {
      canonicalToolsByAgent[tool.agent].push(tool.name);
    }
    allowedToolsByAgent[tool.agent].push(tool.name);
  }

  for (const grant of READ_GRANTS) {
    const def = MCP_TOOLS_BY_NAME.get(grant.tool);
    if (!def) {
      throw new Error(`READ_GRANTS references unregistered tool "${grant.tool}"`);
    }
    if (def.agent !== grant.owner) {
      throw new Error(
        `READ_GRANTS owner mismatch for "${grant.tool}": declared "${grant.owner}", actual "${def.agent}"`
      );
    }
    if (def.risk !== 'R') {
      throw new Error(
        `Security violation: non-read tool "${grant.tool}" (risk=${def.risk}) cannot appear in READ_GRANTS`
      );
    }
    for (const target of grant.grantedTo) {
      if (!readGrantsByAgent[target]) {
        throw new Error(`READ_GRANTS references unknown target agent "${String(target)}"`);
      }
      if (!readGrantsByAgent[target].includes(grant.tool)) {
        readGrantsByAgent[target].push(grant.tool);
      }
      if (!allowedToolsByAgent[target].includes(grant.tool)) {
        allowedToolsByAgent[target].push(grant.tool);
      }
    }
  }

  return {
    ownerByTool,
    riskByTool,
    toolsByAgent: toolsByAgent as Readonly<Record<AgentId, readonly string[]>>,
    canonicalToolsByAgent: canonicalToolsByAgent as Readonly<Record<AgentId, readonly string[]>>,
    readGrantsByAgent: readGrantsByAgent as Readonly<Record<AgentId, readonly string[]>>,
    allowedToolsByAgent: allowedToolsByAgent as Readonly<Record<AgentId, readonly string[]>>,
  };
}

const TAXONOMY_MAPS = buildTaxonomyMaps(MCP_TOOLS);

export const OWNER_BY_TOOL: ReadonlyMap<string, AgentId> = TAXONOMY_MAPS.ownerByTool;
export const RISK_BY_TOOL: ReadonlyMap<string, ToolRiskClass> = TAXONOMY_MAPS.riskByTool;
export const TOOLS_BY_AGENT: Readonly<Record<AgentId, readonly string[]>> =
  TAXONOMY_MAPS.toolsByAgent;
export const CANONICAL_TOOLS_BY_AGENT: Readonly<Record<AgentId, readonly string[]>> =
  TAXONOMY_MAPS.canonicalToolsByAgent;
export const READ_GRANTS_BY_AGENT: Readonly<Record<AgentId, readonly string[]>> =
  TAXONOMY_MAPS.readGrantsByAgent;
export const ALLOWED_TOOLS_BY_AGENT: Readonly<Record<AgentId, readonly string[]>> =
  TAXONOMY_MAPS.allowedToolsByAgent;

/**
 * Returns the canonical tools (excluding legacy aliases) + read grants visible to a specialist LLM.
 */
export function getSpecialistVisibleTools(agentId: AgentId): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of CANONICAL_TOOLS_BY_AGENT[agentId] || []) {
    if (!seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  for (const name of READ_GRANTS_BY_AGENT[agentId] || []) {
    if (!seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

export function capabilityCard(agentId: AgentId): AgentCapabilityCard {
  const meta = AGENT_DESCRIPTORS[agentId];
  const owned = TOOLS_BY_AGENT[agentId] || [];
  const movesFunds = owned.some((t) => RISK_BY_TOOL.get(t) === 'F');
  return {
    ...meta,
    movesFunds,
    ownedTools: owned,
    canonicalTools: CANONICAL_TOOLS_BY_AGENT[agentId] || [],
    readGrants: READ_GRANTS_BY_AGENT[agentId] || [],
    allowedTools: ALLOWED_TOOLS_BY_AGENT[agentId] || [],
  };
}

export function allCapabilityCards(): AgentCapabilityCard[] {
  return REGISTERED_AGENT_IDS.map((id) => capabilityCard(id));
}

export class OutOfScopeToolError extends Error {
  readonly code = 'OUT_OF_SCOPE' as const;
  readonly agentId: AgentId;
  readonly toolName: string;
  readonly reason: string;

  constructor(agentId: AgentId, toolName: string, reason: string) {
    super(`OUT_OF_SCOPE: Agent "${agentId}" is not permitted to invoke tool "${toolName}" (${reason}).`);
    this.name = 'OutOfScopeToolError';
    this.agentId = agentId;
    this.toolName = toolName;
    this.reason = reason;
  }
}

export interface AssertToolAllowedOptions {
  /** Task execution kind; 'F'-risk tools require kind === 'commit' AND riskGuardApproved === true. */
  taskKind?: 'read' | 'prepare' | 'commit';
  /** Must be true when executing an 'F'-risk tool under an orchestrator task. */
  riskGuardApproved?: boolean;
  /** Whether legacy/duplicate aliases are allowed (default false in specialist runs). */
  allowLegacyAliases?: boolean;
}

/**
 * Layer 3 call-time specialization enforcement.
 * Runs right before `mcpClient.callTool` so an LLM hallucinating or smuggling an out-of-scope tool name
 * can never reach MCP.
 */
export function assertToolAllowed(
  agentId: AgentId,
  toolName: string,
  opts: AssertToolAllowedOptions = {}
): void {
  const def = MCP_TOOLS_BY_NAME.get(toolName);
  if (!def) {
    throw new OutOfScopeToolError(agentId, toolName, 'unregistered tool');
  }

  const allowed = ALLOWED_TOOLS_BY_AGENT[agentId];
  if (!allowed || !allowed.includes(toolName)) {
    throw new OutOfScopeToolError(
      agentId,
      toolName,
      `owned by "${def.agent}", not in "${agentId}" allowlist`
    );
  }

  if (!opts.allowLegacyAliases && (def.legacy || def.legacyCompound)) {
    throw new OutOfScopeToolError(
      agentId,
      toolName,
      'legacy alias is disabled in specialist runs'
    );
  }

  if (def.risk === 'F') {
    if (def.agent !== agentId) {
      throw new OutOfScopeToolError(
        agentId,
        toolName,
        'funds-moving tool can only be called by its owner'
      );
    }
    if (opts.taskKind && opts.taskKind !== 'commit') {
      throw new OutOfScopeToolError(
        agentId,
        toolName,
        `funds-moving tool requires task kind "commit", got "${opts.taskKind}"`
      );
    }
    if (opts.riskGuardApproved === false) {
      throw new OutOfScopeToolError(
        agentId,
        toolName,
        'funds-moving tool blocked: Risk Guard approval required'
      );
    }
  }
}

/**
 * Boot-time integrity check invoked by the MCP server and tests.
 * Fails fast if any tool lacks a valid owner/risk, violates readOnly consistency,
 * grants a non-read tool, or if any venue adapter is malformed.
 */
export function assertTaxonomyIntegrity(
  tools: ReadonlyArray<McpToolDefinition<any>> = MCP_TOOLS
): void {
  const seen = new Set<string>();
  const validRisks = new Set<ToolRiskClass>(['R', 'S', 'C', 'F']);
  const validAgents = new Set<string>(REGISTERED_AGENT_IDS);

  for (const tool of tools) {
    if (!tool.name || seen.has(tool.name)) {
      throw new Error(`Taxonomy integrity error: duplicate or empty tool name "${tool.name}"`);
    }
    seen.add(tool.name);

    if (!validAgents.has(tool.agent)) {
      throw new Error(`Taxonomy integrity error: tool "${tool.name}" has invalid agent "${String(tool.agent)}"`);
    }
    if (!validRisks.has(tool.risk)) {
      throw new Error(`Taxonomy integrity error: tool "${tool.name}" has invalid risk "${String(tool.risk)}"`);
    }
    // Consistency with readOnly flag:
    // Any tool with readOnly: true MUST be risk 'R'; any non-'R' tool MUST NOT set readOnly: true.
    if (tool.readOnly === true && tool.risk !== 'R') {
      throw new Error(
        `Taxonomy integrity error: tool "${tool.name}" has readOnly=true but risk="${tool.risk}"`
      );
    }
    if (tool.risk !== 'R' && tool.readOnly === true) {
      throw new Error(
        `Taxonomy integrity error: mutating tool "${tool.name}" (risk=${tool.risk}) must not set readOnly=true`
      );
    }
  }

  for (const grant of READ_GRANTS) {
    const def = tools.find((t) => t.name === grant.tool);
    if (!def) {
      throw new Error(`Taxonomy integrity error: grant tool "${grant.tool}" is not registered`);
    }
    if (def.agent !== grant.owner) {
      throw new Error(
        `Taxonomy integrity error: grant tool "${grant.tool}" owner mismatch (${grant.owner} vs ${def.agent})`
      );
    }
    if (def.risk !== 'R') {
      throw new Error(
        `Taxonomy integrity error: non-read tool "${grant.tool}" (risk=${def.risk}) is in READ_GRANTS`
      );
    }
    for (const target of grant.grantedTo) {
      if (!validAgents.has(target)) {
        throw new Error(`Taxonomy integrity error: grant target "${target}" is not a valid agent`);
      }
      if (target === grant.owner) {
        throw new Error(`Taxonomy integrity error: tool "${grant.tool}" redundantly granted to its own owner`);
      }
    }
  }

  for (const venue of VENUES) {
    if (!validAgents.has(venue.id)) {
      throw new Error(`Taxonomy integrity error: venue "${venue.id}" is not a registered agent`);
    }
    if (venue.kind !== 'venue' || typeof venue.supports !== 'function') {
      throw new Error(`Taxonomy integrity error: venue "${venue.id}" does not implement VenueDescriptor`);
    }
  }

  // Every registered agent has a descriptor card
  for (const agentId of REGISTERED_AGENT_IDS) {
    if (!AGENT_DESCRIPTORS[agentId]) {
      throw new Error(`Taxonomy integrity error: missing AGENT_DESCRIPTORS entry for "${agentId}"`);
    }
  }
}

export type LegacyTurnDomain =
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

/**
 * Derives `DOMAIN_CANONICAL_TOOLS` from the single-source-of-truth taxonomy so `context-engine.ts`
 * no longer maintains a separate hand-written tool table.
 * Filters by owning agent + capability slice while keeping legacy aliases out of canonical sets.
 */
export function deriveDomainCanonicalTools(): Record<LegacyTurnDomain, readonly string[]> {
  const pick = (agentId: AgentId, names: readonly string[]): string[] => {
    const allowed = new Set(ALLOWED_TOOLS_BY_AGENT[agentId]);
    const out: string[] = [];
    for (const n of names) {
      if (!allowed.has(n)) {
        throw new Error(
          `Domain derivation error: tool "${n}" is not allowed on agent "${agentId}"`
        );
      }
      const def = MCP_TOOLS_BY_NAME.get(n);
      if (def?.legacy) continue;
      out.push(n);
    }
    return out;
  };

  const canonical = (agentId: AgentId): readonly string[] => CANONICAL_TOOLS_BY_AGENT[agentId];

  return {
    wallet_balance: pick('wallet', [
      'get_agent_wallet_assets',
      'resolve_token_metadata',
      'request_deposit_to_iwallet',
      'stage_received_assets',
    ]),
    market_price: pick('market', ['get_sui_price']),
    market_intel: pick('market', [
      'monitor_sui_market',
      'analyze_sui_market',
      'inspect_sui_trades',
      'get_sui_price',
      'render_data_visualization',
      'coingecko_mcp_execute',
      'coingecko_mcp_search_docs',
    ]),
    market_forecast: [
      ...pick('market', [
        'predict_market_outlook',
        'analyze_sui_market',
        'monitor_sui_market',
        'get_sui_price',
      ]),
      ...canonical('prediction'),
    ],
    chart_viz: pick('market', ['render_data_visualization', 'render_onchain_line_chart']),
    transfer: [
      ...pick('wallet', [
        'send_asset',
        'prepare_passkey_direct_send',
        'resolve_transfer_recipient',
      ]),
      ...pick('identity', ['find_platform_names', 'resolve_suins_name']),
      ...pick('policy', ['add_allowlisted_address', 'prepare_policy_budget_update']),
    ],
    bulk_transfer: [
      ...canonical('payroll'),
      ...pick('payroll', ['resolve_transfer_recipient', 'get_agent_wallet_assets', 'resolve_token_metadata']),
      ...pick('identity', ['find_platform_names']),
    ],
    scheduled_payments: [
      ...canonical('scheduler'),
      ...pick('scheduler', ['resolve_transfer_recipient', 'get_agent_wallet_assets', 'resolve_token_metadata']),
      ...pick('identity', ['find_platform_names']),
    ],
    history: pick('wallet', ['get_iwallet_onchain_history']),
    deepbook_trade: [
      ...canonical('deepbook'),
      ...canonical('cetus'),
      ...canonical('aftermath'),
      ...canonical('sevenk'),
      ...canonical('bluefin'),
      ...canonical('perps'),
      ...pick('policy', ['prepare_policy_budget_update']),
    ],
    yield_autopilot: [
      ...canonical('yield'),
      ...pick('yield', ['get_agent_wallet_assets', 'resolve_token_metadata', 'render_data_visualization']),
    ],
    launchpad_curve: [...canonical('launchpad')],
    nft: [...canonical('nft')],
    memory_persona: [
      ...canonical('memory'),
      ...pick('identity', ['set_agent_call_name', 'check_agent_call_name_available']),
    ],
    policy_budget: [
      ...pick('policy', ['prepare_policy_budget_update', 'add_allowlisted_address']),
      ...pick('wallet', ['get_agent_wallet_assets', 'resolve_token_metadata']),
    ],
    sui_guard: [
      ...pick('market', [
        'sui_token_due_diligence',
        'sui_why_moved',
        'sui_pool_scout',
        'render_data_visualization',
      ]),
      ...pick('deepbook', ['sui_price_guard']),
      ...pick('policy', ['sui_manage_alerts', 'sui_multisig_treasury']),
      ...pick('wallet', ['sui_treasury_audit']),
    ],
    stellar_rail: [...canonical('stellar')],
    near_intents: pick('wallet', [
      'near_intents_list_tokens',
      'near_intents_quote_swap',
      'near_intents_prepare_swap',
      'near_intents_swap_status',
    ]),
    naira_onramp: [...canonical('onramp')],
    naira_offramp: [
      ...canonical('offramp'),
      ...pick('offramp', ['get_agent_wallet_assets', 'get_sui_price']),
    ],
    bill_payment: [...canonical('billpay')],
  };
}
