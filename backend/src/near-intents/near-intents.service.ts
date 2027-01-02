import crypto from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  Memo,
  Operation,
  StrKey,
  Transaction,
  TransactionBuilder,
  rpc as sorobanRpc,
  scValToNative,
} from '@stellar/stellar-sdk';
import { sb } from '../supabase.js';
import { triggerAutoStageVaultIncoming } from '../vault-worker/auto-stage-bus.js';
import { getAuthPrincipalKey, type AuthUser } from '../auth/user-context.js';
import {
  SUI_USDC_MAINNET_TYPE,
  getNearIntentsApiBaseUrl,
  getNearIntentsApiKey,
  getNearIntentsAppFees,
  getStellarEnvironmentConfig,
  getStellarHorizonUrl,
  getStellarMaxFeeBumpStroops,
  getStellarNetworkPassphrase,
  getStellarRelayerSecretKey,
  getStellarUsdcIssuer,
  isStellarMainnetAccountActivationSponsored,
  isValidStellarAccountId,
  isValidStellarContractId,
  readEnv,
} from '../utils/constants.js';
import {
  isValidSolanaBase58Address,
  lookupCrossChainBindingForUser,
  resolveCrossChainRecipient,
  shortCrossChainAddress,
  type CrossChainId,
} from '../cross-chain/cross-chain-directory.js';
import { isValidEvmAddress, toChecksumEvmAddress } from '../evm/evm-chains.js';
import {
  extractVaultHoldingsFromLiveBalance,
  planSuiVaultShortfallTopUp,
  SUI_NATIVE_COIN_TYPE,
  type SuiAtomicTopUpPlan,
  type SuiVaultHoldingCandidate,
} from '../router/sui-ptb-auto-topup.service.js';
import {
  deriveStellarVaultContractId,
  resolveBoundStellarDeviceOwnerForUser,
  resolveBoundStellarOwnerForUser,
} from '../stellar/stellar-vault.service.js';
import { withSorobanRpcFailover } from '../stellar/soroban-rpc-pool.js';
import { spotProtocolRouterSingleton } from '../router/spot-router.service.js';

export interface NearIntentsToken {
  assetId: string;
  decimals: number;
  blockchain: string;
  symbol: string;
  price: number | null;
  priceUpdatedAt?: string | null;
  contractAddress?: string | null;
  coingeckoId?: string | null;
  /** Official standard token icon URL (e.g. CoinGecko CDN) when available. */
  iconUrl?: string | null;
  /** True when token is routed via native chain DEX (same-chain or composed with NEAR Intents). */
  viaDexFallback?: boolean;
}

export interface NearIntentsSwapRecord {
  id: string;
  principal_key: string;
  user_gmail: string | null;
  sui_vault_id: string | null;
  correlation_id: string | null;
  status: string;
  origin_chain: string;
  origin_asset_id: string;
  origin_symbol: string;
  origin_decimals: number;
  amount_in: string;
  amount_in_formatted: string;
  amount_in_usd: string | null;
  destination_chain: string;
  destination_asset_id: string;
  destination_symbol: string;
  destination_decimals: number;
  amount_out: string;
  amount_out_formatted: string;
  amount_out_usd: string | null;
  min_amount_out: string | null;
  deposit_mode: 'SIMPLE' | 'MEMO';
  deposit_address: string;
  deposit_memo: string | null;
  recipient_address: string;
  recipient_handle: string | null;
  refund_to: string;
  slippage_bps: number;
  time_estimate_sec: number | null;
  deadline: string | null;
  origin_tx_hash: string | null;
  destination_tx_hashes: string[];
  quote_signature: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export type NearIntentsFundingPlan =
  | {
      rail: 'sui_vault';
      network: 'mainnet';
      coinType: string;
      symbol: string;
      decimals: number;
      depositAddress: string;
      amountBaseUnits: string;
      amountFormatted: string;
      /** Populated when the user's Sui vault is short on `symbol` (e.g. holds 0.197 SUI, needs 1.177 SUI)
       *  or funding from a non-bridged Sui DEX token (e.g. LOFI -> USDC/SUI -> NEAR Intents deposit)
       *  so ONE single atomic Sui PTB swaps + merges + funds the deposit address. */
      atomicTopUp?: SuiAtomicTopUpPlan | null;
    }
  | {
      rail: 'stellar_memo_payment';
      network: 'mainnet';
      ownerAddress: string;
      vaultOwnerAddress?: string | null;
      vaultContractId: string | null;
      tokenContractId: string;
      /** Native XLM SAC contract ID (used for activation reimbursement or trustline reserve top-up when symbol !== 'XLM'). */
      nativeTokenContractId?: string | null;
      symbol: string;
      decimals: number;
      depositAddress: string;
      depositMemo: string;
      memoType: 'id' | 'text';
      amountBaseUnits: string;
      amountFormatted: string;
      ownerSpendableBalance: number;
      needsVaultWithdrawFirst: boolean;
      /** Exact shortfall to withdraw from C_vault -> G_owner when G_owner already holds part of amountBaseUnits. */
      vaultWithdrawAmountBaseUnits?: string;
      /** True when withdrawing USDC from C_vault -> G_owner and G_owner needs a 0-gas Classic USDC trustline first. */
      needsUsdcTrustlineFirst?: boolean;
      /** Optional tiny native XLM withdraw from C_vault -> G_owner to cover the +0.5 XLM Classic USDC trustline reserve. */
      usdcTrustlineXlmTopUpBaseUnits?: string;
      /** True when withdrawing a non-native token (e.g. USDC) from a device-owned vault whose token policy isn't set yet. */
      needsTokenPolicyInit?: boolean;
      needsVaultInit?: boolean;
      needsBridgeHopperActivation?: boolean;
      initMaxTxXlm?: number;
      initDailyCapXlm?: number;
    }
  | {
      rail: 'external_deposit';
      blockchain: string;
      symbol: string;
      decimals: number;
      depositAddress: string;
      depositMemo: string | null;
      amountBaseUnits: string;
      amountFormatted: string;
    };

export interface StellarSdexXlmToUsdcPlan {
  destSymbol: 'USDC';
  destAmountUi: number;
  needsTrustline: boolean;
  estimatedSendXlm: number;
  maxSendXlm: number;
}

export interface NearIntentsPostBridgeStellarSend {
  network: 'mainnet';
  vaultOwnerAddress: string;
  bridgeLandingAddressG: string;
  vaultContractId: string;
  vaultVersion: 'v2';
  needsAccountActivation: boolean;
  activationReserveXlm: number;
  needsVaultInit: boolean;
  needsTokenPolicyInit: boolean;
  initMaxTxXlm: number;
  initDailyCapXlm: number;
  tokenContractId: string;
  symbol: 'XLM' | 'USDC';
  decimals: number;
  depositToVaultAmountUi: number;
  depositToVaultAmountBaseUnits: string;
  transferAmountUi: number;
  transferAmountBaseUnits: string;
  finalRecipientAddress: string;
  finalRecipientHandle?: string | null;
  finalRecipientDomain?: string | null;
  finalRecipientDisplay: string;
  explorerVaultUrl?: string | null;
  convertFromXlmOnSdex?: StellarSdexXlmToUsdcPlan | null;
}

export interface NearIntentsPreBridgeSuiSwap {
  network: 'mainnet';
  fromAsset: string;
  fromSymbol: string;
  fromAmountUi: number;
  toBridgeSymbol: 'USDC' | 'SUI';
  toBridgeCoinType: string;
  estimatedBridgeInUi: number;
  minBridgeInUi: number;
  dexProtocol: string;
}

export interface NearIntentsPostBridgeSuiSend {
  network: 'mainnet';
  suiVaultId: string;
  bridgedSymbol: 'USDC' | 'SUI';
  bridgedCoinType: string;
  bridgedAmountUi: number;
  desiredAsset: string;
  desiredSymbol: string;
  needsSuiDexSwap: boolean;
  /** When true (swapping into user's own Sui vault), stops cleanly after Sui DEX swap without an outbound transfer. */
  skipFinalTransfer?: boolean;
  estimatedFinalOutputUi?: number | null;
  transferAmountUi: number;
  transferAmountRaw?: string | null;
  finalRecipientAddress: string;
  finalRecipientHandle?: string | null;
  finalRecipientDomain?: string | null;
  finalRecipientDisplay: string;
}

export type UnifiedSwapRouteKind =
  | 'same_chain_sui_dex'
  | 'same_chain_stellar_sdex'
  | 'near_intents_direct'
  | 'composed_dex_near_intents';

export type NearIntentsSwapType = 'EXACT_INPUT' | 'EXACT_OUTPUT' | 'FLEX_INPUT';

export interface UnifiedSwapQuoteResult {
  ok: true;
  routeKind: UnifiedSwapRouteKind;
  routeSummary: string;
  dry: boolean;
  swapType: NearIntentsSwapType;
  originChain: string;
  originSymbol: string;
  originAsset: string;
  destinationChain: string;
  destinationSymbol: string;
  destinationAsset: string;
  amountInFormatted: string;
  amountOutFormatted: string;
  minAmountOutFormatted: string;
  amountInUsd: string | null;
  amountOutUsd: string | null;
  slippageBps: number;
  timeEstimateSec: number | null;
  recipientDisplay: string;
  warnings: string[];
  /** Populated for `same_chain_sui_dex` (0 NEAR Intents hops). */
  suiDexPlan?: {
    fromAsset: string;
    toAsset: string;
    fromSymbol: string;
    toSymbol: string;
    fromCoinType: string;
    toCoinType: string;
    amount: number;
    slippageBps: number;
    dexProtocol: string;
    priceImpactBps?: number;
  } | null;
  /** Populated for `same_chain_stellar_sdex` (0 NEAR Intents hops). */
  stellarSdexPlan?: {
    ownerAddress: string;
    fromSymbol: 'XLM' | 'USDC';
    toSymbol: 'XLM' | 'USDC';
    amountUi: number;
    estimatedOutUi: number;
    minOutUi: number;
    slippageBps: number;
  } | null;
  /** Populated for `near_intents_direct` and `composed_dex_near_intents`. */
  nearIntentsQuote?: NearIntentsQuoteResult | null;
  /** Populated when origin asset is not natively supported on NEAR Intents and swaps on Sui DEX first. */
  preBridgeSuiSwap?: NearIntentsPreBridgeSuiSwap | null;
  /** Populated when destination is a Sui DEX token not natively supported on NEAR Intents. */
  postBridgeSuiSend?: NearIntentsPostBridgeSuiSend | null;
  /** Populated when destination is Stellar USDC without an active trustline (bridges XLM -> converts via Stellar SDEX). */
  postBridgeStellarSdexConvert?: StellarSdexXlmToUsdcPlan | null;
}

export interface SuiAutoBridgeFromStellarInput {
  user?: AuthUser | null;
  principalKey: string;
  suiVaultId: string;
  /** Existing spendable balance of `desiredAsset` already inside the user's Sui AI Vault (used to complement ONLY the shortfall!). */
  existingSuiVaultBalance?: number;
  stellarVaultOwnerAddress: string;
  stellarDeviceG: string;
  stellarVaultContractId: string | null;
  stellarVaultExists: boolean;
  stellarVaultXlmBalance: number;
  stellarVaultUsdcBalance: number;
  desiredAsset: string;
  desiredSymbol: string;
  transferAmountUi: number;
  transferAmountRaw?: string | null;
  estimatedBridgeUsdcNeeded?: number | null;
  finalRecipientAddress: string;
  finalRecipientHandle?: string | null;
  finalRecipientDomain?: string | null;
  finalRecipientDisplay: string;
  isExternalRecipient: boolean;
  slippageBps?: number;
}

export type SuiAutoBridgeFromStellarResult =
  | {
      kind: 'near_intents_auto_bridge';
      quote: NearIntentsQuoteResult;
      postBridgeSuiSend?: NearIntentsPostBridgeSuiSend | null;
      pendingNearIntentsSwap: Record<string, any>;
      guidedReply: string;
    }
  | {
      kind: 'unavailable';
      reason: string;
    };

export interface StellarAutoSetupPlan {
  sourceAccountG: string;
  vaultOwnerAddress: string;
  needsVaultInit: boolean;
  needsTokenPolicyInit: boolean;
  depositAmountUi: number;
  depositAmountBaseUnits: string;
  initMaxTxXlm: number;
  initDailyCapXlm: number;
  convertFromXlmOnSdex?: StellarSdexXlmToUsdcPlan | null;
}

export interface StellarAutoBridgePlanInput {
  user?: AuthUser | null;
  principalKey: string;
  suiVaultId: string;
  suiUsdcBalance: number;
  suiNativeBalance: number;
  /** Optional additional non-zero Sui vault tokens (e.g. LOFI, DEEP, WAL, CETUS) usable via 1-PTB atomic swap -> USDC/SUI -> NEAR Intents. */
  suiOtherTokens?: ReadonlyArray<SuiVaultHoldingCandidate>;
  /** Optional explicit user-requested Sui funding token (e.g. "LOFI" or "USDC") for atomic PTB top-up. */
  preferredFundingAsset?: string | null;
  vaultOwnerAddress?: string | null;
  bridgeLandingAddressG?: string | null;
  vaultContractId?: string | null;
  vaultExists: boolean;
  existingVaultBalance: number;
  /** Exact Soroban C_vault balance of the OTHER Stellar asset (USDC when sending XLM, XLM when sending USDC). */
  existingVaultOtherAssetBalance?: number;
  /** Optional on-chain token policy for the OTHER Stellar asset inside C_vault. */
  otherAssetTokenPolicy?: {
    exists: boolean;
    paused: boolean;
    maxTx: number;
    remainingDaily: number;
  } | null;
  tokenContractId: string;
  symbol: 'XLM' | 'USDC';
  decimals: number;
  tokenPolicyExists: boolean;
  transferAmountUi: number;
  /** Optional dollar-denominated target (e.g. "1 USDC worth of XLM"): enables EXACT_INPUT fallback when Stellar USDC covers amountUsd closely. */
  amountUsd?: number | null;
  finalRecipientAddress: string;
  /** Recipient's Classic Stellar G... address (for @username owners or raw G... recipients) enabling direct 1-hop NEAR Intents delivery. */
  finalRecipientClassicG?: string | null;
  finalRecipientHandle?: string | null;
  finalRecipientDomain?: string | null;
  finalRecipientDisplay: string;
  explorerVaultUrl?: string | null;
  preferredOriginAsset?: 'USDC' | 'SUI' | null;
  /** When true (e.g. caller explicitly asked to send from Sui USDC/SUI), skip spending sender's Stellar G... balance and bridge directly from Sui -> recipient. */
  preferDirectBridgeFromOrigin?: boolean;
  slippageBps?: number;
}

export type StellarAutoBridgePlanResult =
  | {
      kind: 'direct_from_owner_g';
      autoSetupPlan: StellarAutoSetupPlan;
      guidedReply: string;
    }
  | {
      kind: 'near_intents_auto_bridge';
      quote: NearIntentsQuoteResult;
      postBridgeStellarSend?: NearIntentsPostBridgeStellarSend | null;
      pendingNearIntentsSwap: Record<string, any>;
      guidedReply: string;
    }
  | {
      kind: 'unavailable';
      reason: string;
    };

export interface NearIntentsQuoteResult {
  ok: true;
  dry: boolean;
  swapType: NearIntentsSwapType;
  swapId: string | null;
  correlationId: string | null;
  originToken: NearIntentsToken;
  destinationToken: NearIntentsToken;
  amountIn: string;
  amountInFormatted: string;
  amountInUsd: string | null;
  amountOut: string;
  amountOutFormatted: string;
  amountOutUsd: string | null;
  minAmountOut: string;
  minAmountOutFormatted: string;
  slippageBps: number;
  timeEstimateSec: number | null;
  depositMode: 'SIMPLE' | 'MEMO';
  depositAddress: string | null;
  depositMemo: string | null;
  deadline: string | null;
  recipientAddress: string;
  recipientHandle: string | null;
  recipientDisplay: string;
  refundTo: string;
  signature: string | null;
  warnings: string[];
  fundingPlan: NearIntentsFundingPlan | null;
  explorerIntentsUrl: string | null;
  authenticatedApi: boolean;
}

export type NearIntentsBridgePhase =
  | 'awaiting_deposit'
  | 'confirming_deposit'
  | 'swapping_on_near'
  | 'relaying_to_destination'
  | 'settled'
  | 'failed';

export interface NearIntentsStatusResult {
  ok: true;
  depositAddress: string;
  depositMemo: string | null;
  status: string;
  isTerminal: boolean;
  isSuccess: boolean;
  originChain: string | null;
  destinationChain: string | null;
  originSymbol: string | null;
  destinationSymbol: string | null;
  amountInFormatted: string | null;
  amountOutFormatted: string | null;
  depositedAmountFormatted?: string | null;
  minAmountInFormatted?: string | null;
  refundedAmountFormatted?: string | null;
  refundReason?: string | null;
  originTxHashes: string[];
  destinationTxHashes: string[];
  nearTxHashes?: string[];
  intentHashes?: string[];
  bridgePhase?: NearIntentsBridgePhase;
  phaseLabel?: string;
  settledViaDestinationChain?: boolean;
  originExplorerUrls: string[];
  destinationExplorerUrls: string[];
  intentsExplorerUrl: string;
  updatedAt: string;
  rawStatus?: Record<string, any>;
}

const CHAIN_ALIASES: Record<string, string> = {
  sui: 'sui',
  stellar: 'stellar',
  xlm: 'stellar',
  lumens: 'stellar',
  soroban: 'stellar',
  sol: 'sol',
  solana: 'sol',
  eth: 'eth',
  ethereum: 'eth',
  mainnet: 'eth',
  base: 'base',
  arb: 'arb',
  arbitrum: 'arb',
  op: 'op',
  optimism: 'op',
  bsc: 'bsc',
  bnb: 'bsc',
  pol: 'pol',
  matic: 'pol',
  polygon: 'pol',
  avax: 'avax',
  avalanche: 'avax',
  btc: 'btc',
  bitcoin: 'btc',
  near: 'near',
  ton: 'ton',
  tron: 'tron',
  trx: 'tron',
  aptos: 'aptos',
  apt: 'aptos',
  xrp: 'xrp',
  ripple: 'xrp',
  doge: 'doge',
  dogecoin: 'doge',
  cardano: 'cardano',
  ada: 'cardano',
  zec: 'zec',
  zcash: 'zec',
  ltc: 'ltc',
  litecoin: 'ltc',
  bch: 'bch',
  gnosis: 'gnosis',
  starknet: 'starknet',
  bera: 'bera',
  berachain: 'bera',
  monad: 'monad',
  scroll: 'scroll',
};

const DEFAULT_CHAIN_BY_SYMBOL: Record<string, string> = {
  SUI: 'sui',
  DEEP: 'sui',
  WAL: 'sui',
  CETUS: 'sui',
  BLUE: 'sui',
  NAVX: 'sui',
  SCA: 'sui',
  AFSUI: 'sui',
  HASUI: 'sui',
  VSUI: 'sui',
  BUCK: 'sui',
  LOFI: 'sui',
  NS: 'sui',
  SEND: 'sui',
  XLM: 'stellar',
  AQUA: 'stellar',
  SHX: 'stellar',
  SOL: 'sol',
  JUP: 'sol',
  BONK: 'sol',
  WIF: 'sol',
  '$WIF': 'sol',
  TRUMP: 'sol',
  BOME: 'sol',
  PENGU: 'sol',
  BTC: 'btc',
  ETH: 'eth',
  NEAR: 'near',
  WNEAR: 'near',
  TON: 'ton',
  TRX: 'tron',
  APT: 'aptos',
  XRP: 'xrp',
  DOGE: 'doge',
  ADA: 'cardano',
  ZEC: 'zec',
  LTC: 'ltc',
  BCH: 'bch',
  AVAX: 'avax',
  POL: 'pol',
  BNB: 'bsc',
};

/** Popular Sui Mainnet DEX & meme assets seamlessly exposed alongside NEAR Intents tokens (composed via Sui DEX only when needed). */
export const SUI_DEX_NATIVE_TOKENS: ReadonlyArray<NearIntentsToken> = [
  {
    assetId: 'sui-dex:LOFI',
    decimals: 9,
    blockchain: 'sui',
    symbol: 'LOFI',
    price: null,
    coingeckoId: 'lofi-2',
    contractAddress: '0xf22da9a24ad027cccb5f2d496cbe91de953d363513db08a3a734d361c7c17503::LOFI::LOFI',
    viaDexFallback: true,
  },
  {
    assetId: 'sui-dex:DEEP',
    decimals: 6,
    blockchain: 'sui',
    symbol: 'DEEP',
    price: null,
    coingeckoId: 'deep',
    contractAddress: '0xdeeb7a4662eec9f2f3def03fb937a663dddaa2e215b8078a284d026b7946c270::deep::DEEP',
    viaDexFallback: true,
  },
  {
    assetId: 'sui-dex:WAL',
    decimals: 9,
    blockchain: 'sui',
    symbol: 'WAL',
    price: null,
    coingeckoId: 'walrus-2',
    contractAddress: '0x356a26eb9e012a68958082340d4c4116e7f55615cf27affcff209cf0ae544f59::wal::WAL',
    viaDexFallback: true,
  },
  {
    assetId: 'sui-dex:CETUS',
    decimals: 9,
    blockchain: 'sui',
    symbol: 'CETUS',
    price: null,
    coingeckoId: 'cetus-protocol',
    contractAddress: '0x06864a6f921804860930db6ddbe2e16acdf8504495ea7481637a1c8b9a8fe54b::cetus::CETUS',
    viaDexFallback: true,
  },
  {
    assetId: 'sui-dex:BLUE',
    decimals: 9,
    blockchain: 'sui',
    symbol: 'BLUE',
    price: null,
    coingeckoId: 'bluefin',
    contractAddress: '0xe1b45a0e641b9955a20aa0ad1c1f4ad86aad8afb07296d4085e349a50e90bdca::blue::BLUE',
    viaDexFallback: true,
  },
  {
    assetId: 'sui-dex:BLUB',
    decimals: 2,
    blockchain: 'sui',
    symbol: 'BLUB',
    price: null,
    coingeckoId: 'blub',
    contractAddress: '0xfa7ac3951fdca92c5200d468d31a365eb03b2be9936fde615e69f0c1274ad3a0::BLUB::BLUB',
    viaDexFallback: true,
  },
  {
    assetId: 'sui-dex:HIPPO',
    decimals: 9,
    blockchain: 'sui',
    symbol: 'HIPPO',
    price: null,
    coingeckoId: 'sudeng',
    contractAddress: '0x8993129d72e733985f7f1a00396cbd055bad6f817fee36576ce483c8bbb8b87b::sudeng::SUDENG',
    viaDexFallback: true,
  },
  {
    assetId: 'sui-dex:FUD',
    decimals: 5,
    blockchain: 'sui',
    symbol: 'FUD',
    price: null,
    coingeckoId: 'fud-the-pug',
    contractAddress: '0x76cb819b01abed502bee8a702b4c2d547532c12f25001c9dea795a5e631c26f1::fud::FUD',
    viaDexFallback: true,
  },
  {
    assetId: 'sui-dex:NS',
    decimals: 6,
    blockchain: 'sui',
    symbol: 'NS',
    price: null,
    coingeckoId: 'sui-name-service',
    contractAddress: '0x5145494a5f5100e645e4b0aa950fa6b68f614e8c59e17bc5ded3495123a79178::ns::NS',
    viaDexFallback: true,
  },
  {
    assetId: 'sui-dex:NAVX',
    decimals: 9,
    blockchain: 'sui',
    symbol: 'NAVX',
    price: null,
    coingeckoId: 'navi-protocol',
    contractAddress: '0xa99b8952d4f7d947ea77fe0ecdcc9e5fc0bcab2841d6e2a5aa00c3044e5544b5::navx::NAVX',
    viaDexFallback: true,
  },
  {
    assetId: 'sui-dex:SCA',
    decimals: 9,
    blockchain: 'sui',
    symbol: 'SCA',
    price: null,
    coingeckoId: 'scallop-2',
    contractAddress: '0x7016aae72cfc67f2fadf55769c0a7dd54291a583b63051a5ed71081cce836ac6::sca::SCA',
    viaDexFallback: true,
  },
  {
    assetId: 'sui-dex:BUCK',
    decimals: 9,
    blockchain: 'sui',
    symbol: 'BUCK',
    price: null,
    coingeckoId: 'bucket-protocol-buck-stablecoin',
    contractAddress: '0xce7ff77a83ea0cb6fd39bd8748e2ec89a3f41e8efdc3f4eb123e0ca37b184db2::buck::BUCK',
    viaDexFallback: true,
  },
  {
    assetId: 'sui-dex:TURBOS',
    decimals: 9,
    blockchain: 'sui',
    symbol: 'TURBOS',
    price: null,
    coingeckoId: 'turbos-finance',
    contractAddress: '0x5d1f47ea69bb0de31c313d7acf89b8903899912f::turbos::TURBOS',
    viaDexFallback: true,
  },
  {
    assetId: 'sui-dex:AFSUI',
    decimals: 9,
    blockchain: 'sui',
    symbol: 'afSUI',
    price: null,
    coingeckoId: 'aftermath-staked-sui',
    contractAddress: '0xf325ce1300e8dac124071d3152c5c5ee6174914f8bc2161e88329cf579246efc::afsui::AFSUI',
    viaDexFallback: true,
  },
  {
    assetId: 'sui-dex:HASUI',
    decimals: 9,
    blockchain: 'sui',
    symbol: 'haSUI',
    price: null,
    coingeckoId: 'haedal-staked-sui',
    contractAddress: '0xbde4ba4c2e274a60ce15c1cfff9e5c42e41654ac8b6d906a57efa4bd3c29f47d::hasui::HASUI',
    viaDexFallback: true,
  },
];

/** Top trending Stellar Mainnet SDEX ecosystem assets (on-chain Horizon verified issuers). */
export const STELLAR_SDEX_NATIVE_TOKENS: ReadonlyArray<NearIntentsToken> = [
  {
    assetId: 'stellar-sdex:AQUA',
    decimals: 7,
    blockchain: 'stellar',
    symbol: 'AQUA',
    price: null,
    coingeckoId: 'aquarius',
    contractAddress: 'AQUA:GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA',
    viaDexFallback: true,
  },
  {
    assetId: 'stellar-sdex:SHX',
    decimals: 7,
    blockchain: 'stellar',
    symbol: 'SHX',
    price: null,
    coingeckoId: 'stronghold-token',
    contractAddress: 'SHX:GDSTRSHXHGJ7ZIVRBXEYE5Q74XUVCUSEKEBR7UCHEUUEK72N7I7KJ6JH',
    viaDexFallback: true,
  },
];

export type SuiSpotQuoteFn = (params: {
  fromAsset: string;
  toAsset: string;
  amount: number | string;
  slippageBps?: number;
}) => Promise<{
  fromToken: { symbol: string; coinType: string; decimals: number };
  toToken: { symbol: string; coinType: string; decimals: number };
  bestRoute: {
    protocol: string;
    estimatedOutput: number;
    minOutput: number;
    priceImpactBps?: number;
  };
}>;

const MEMO_REQUIRED_CHAINS = new Set(['stellar', 'xrp', 'ton']);

const TERMINAL_STATUSES = new Set(['SUCCESS', 'REFUNDED', 'FAILED']);

const TOKENS_CACHE_TTL_MS = 60_000;

export function normalizeNearIntentsChain(raw?: string | null): string {
  const clean = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '');
  if (!clean) return '';
  return CHAIN_ALIASES[clean] || clean;
}

export function decimalToBaseUnits(amountHuman: string | number, decimals: number): string {
  const safeDecimals = Math.max(0, Math.min(24, Math.trunc(decimals)));
  const rawStr =
    typeof amountHuman === 'number'
      ? amountHuman.toFixed(Math.min(safeDecimals, 12))
      : String(amountHuman || '').trim();
  if (!/^\d+(?:\.\d+)?$/.test(rawStr)) {
    throw new Error(`Invalid numeric amount "${amountHuman}"`);
  }
  const [intPart, fracRaw = ''] = rawStr.split('.');
  const paddedFrac = fracRaw.slice(0, safeDecimals).padEnd(safeDecimals, '0');
  const combined = `${intPart}${paddedFrac}`.replace(/^0+/, '') || '0';
  if (BigInt(combined) <= 0n) {
    throw new Error('Amount must be greater than zero.');
  }
  return combined;
}

export function baseUnitsToFormatted(rawBase: string | bigint, decimals: number): string {
  try {
    const val = typeof rawBase === 'bigint' ? rawBase : BigInt(String(rawBase || '0'));
    const safeDec = Math.max(0, Math.min(24, Math.trunc(decimals)));
    if (safeDec === 0) return val.toString();
    const s = val.toString().padStart(safeDec + 1, '0');
    const head = s.slice(0, -safeDec);
    const tail = s.slice(-safeDec).replace(/0+$/, '').slice(0, 6);
    return tail ? `${head}.${tail}` : head;
  } catch {
    return '0';
  }
}

/**
 * Rounds a cross-chain deposit amount UP to at most 3 decimal places for normal
 * token amounts (`>= 0.01`, e.g. USDC, USDT, SUI, XLM, SOL, BNB, ADA) so payers
 * never have to enter 6-decimal dust and the slight upward buffer cleanly covers
 * bridge & platform charges. For tiny high-price fractions (`< 0.01`, e.g. BTC/ETH),
 * preserves 3 significant digits rounded UP so small payments aren't inflated.
 */
export function ceilCleanDepositAmount(rawAmount: number | string, maxDecimals = 6): string {
  const num = typeof rawAmount === 'number' ? rawAmount : Number(String(rawAmount || '').trim());
  if (!Number.isFinite(num) || num <= 0) return '0';
  const decCap = Math.max(0, Math.min(8, Math.trunc(maxDecimals)));
  let decimals = Math.min(3, decCap);
  if (num < 0.01) {
    const exp = Math.floor(Math.log10(num));
    decimals = Math.min(decCap, Math.max(3, 2 - exp));
  }
  const factor = 10 ** decimals;
  const ceiled = Math.ceil(num * factor - 1e-9) / factor;
  return ceiled.toFixed(decimals).replace(/\.?0+$/, '');
}

export function buildChainExplorerTxUrl(chain: string, txHash: string): string {
  const c = normalizeNearIntentsChain(chain);
  const h = String(txHash || '').trim();
  if (!h) return '';
  switch (c) {
    case 'sui':
      return `https://suiscan.xyz/mainnet/tx/${h}`;
    case 'stellar':
      return `https://stellar.expert/explorer/public/tx/${h}`;
    case 'sol':
      return `https://solscan.io/tx/${h}`;
    case 'eth':
      return `https://etherscan.io/tx/${h}`;
    case 'base':
      return `https://basescan.org/tx/${h}`;
    case 'arb':
      return `https://arbiscan.io/tx/${h}`;
    case 'op':
      return `https://optimistic.etherscan.io/tx/${h}`;
    case 'bsc':
      return `https://bscscan.com/tx/${h}`;
    case 'pol':
      return `https://polygonscan.com/tx/${h}`;
    case 'avax':
      return `https://snowtrace.io/tx/${h}`;
    case 'near':
      return `https://nearblocks.io/txns/${h}`;
    case 'btc':
      return `https://mempool.space/tx/${h}`;
    case 'ton':
      return `https://tonviewer.com/transaction/${h}`;
    case 'tron':
      return `https://tronscan.org/#/transaction/${h}`;
    case 'aptos':
      return `https://explorer.aptoslabs.com/txn/${h}?network=mainnet`;
    default:
      return `https://explorer.near-intents.org/transactions/${h}`;
  }
}

export function formatNearIntentsChainRefundHint(chain: string): string {
  const c = normalizeNearIntentsChain(chain);
  switch (c) {
    case 'bsc':
      return 'BNB Chain (0x… 42-char EVM address)';
    case 'base':
      return 'Base (0x… 42-char EVM address)';
    case 'pol':
      return 'Polygon (0x… 42-char EVM address)';
    case 'arb':
      return 'Arbitrum (0x… 42-char EVM address)';
    case 'eth':
      return 'Ethereum (0x… 42-char EVM address)';
    case 'op':
      return 'Optimism (0x… 42-char EVM address)';
    case 'avax':
      return 'Avalanche (0x… 42-char EVM address)';
    case 'sol':
      return 'Solana (base58 address)';
    case 'cardano':
      return 'Cardano (addr1… address)';
    case 'btc':
      return 'Bitcoin (bc1… or 1…/3… address)';
    case 'stellar':
      return 'Stellar (Classic G… address)';
    case 'sui':
      return 'Sui (0x… address)';
    case 'near':
      return 'NEAR account ID';
    default:
      return `${c ? c.toUpperCase() : 'origin chain'} address`;
  }
}

export function deriveNearImplicitAccountFromStellarAddress(stellarG?: string | null): string | null {
  const clean = String(stellarG || '').trim();
  if (!isValidStellarAccountId(clean)) return null;
  try {
    const raw = StrKey.decodeEd25519PublicKey(clean);
    if (raw.length === 32) {
      return Buffer.from(raw).toString('hex').toLowerCase();
    }
  } catch {
    // ignore malformed StrKey
  }
  return null;
}

/**
 * Resolves a real, cryptographically controlled NEAR Intents (`intents.near`) account ID
 * for `refundType: 'INTENTS'` when a payer/depositor leaves the origin-chain refund address
 * blank (e.g. 1-click BNB/SOL/ADA/ETH/BTC deposits on `/pay/@username` or Receive -> Other Chains).
 */
export function resolveFallbackNearIntentsRefundAccount(opts?: {
  stellarOwnerAddress?: string | null;
}): string | null {
  const configured = readEnv('NEAR_INTENTS_REFUND_ACCOUNT');
  if (configured && isAddressValidForNearIntentsChain('near', configured)) {
    return configured.toLowerCase();
  }
  if (opts?.stellarOwnerAddress) {
    const fromUser = deriveNearImplicitAccountFromStellarAddress(opts.stellarOwnerAddress);
    if (fromUser) return fromUser;
  }
  const relayerSecret =
    getStellarRelayerSecretKey('mainnet') || getStellarRelayerSecretKey('testnet');
  if (relayerSecret) {
    try {
      const kp = Keypair.fromSecret(relayerSecret);
      const hex = Buffer.from(kp.rawPublicKey()).toString('hex').toLowerCase();
      if (/^[0-9a-f]{64}$/.test(hex)) return hex;
    } catch {
      // ignore invalid relayer secret
    }
  }
  return null;
}

export function isAddressValidForNearIntentsChain(chain: string, address: string): boolean {
  const c = normalizeNearIntentsChain(chain);
  const a = String(address || '').trim();
  if (!a) return false;
  switch (c) {
    case 'sui':
      return /^0x[0-9a-fA-F]{16,64}$/.test(a);
    case 'stellar':
      // 1Click requires Classic Stellar G... account addresses (not C... Soroban contracts)
      return isValidStellarAccountId(a);
    case 'sol':
      return isValidSolanaBase58Address(a);
    case 'eth':
    case 'base':
    case 'arb':
    case 'op':
    case 'bsc':
    case 'pol':
    case 'avax':
    case 'gnosis':
    case 'bera':
    case 'monad':
    case 'scroll':
      if (!/^0x[0-9a-fA-F]{40}$/.test(a)) return false;
      if (/^0x0{40}$/i.test(a) || /^0x0{36}dead$/i.test(a)) return false;
      return true;
    case 'cardano':
      return /^(?:addr1[0-9a-z]{50,120}|Ae2[1-9A-HJ-NP-Za-km-z]{50,100}|DdzFF[1-9A-HJ-NP-Za-km-z]{50,120})$/.test(
        a
      );
    case 'near':
      return /^[a-z0-9._-]{2,64}$/.test(a);
    case 'btc':
      return /^(?:bc1[a-z0-9]{25,62}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$/.test(a);
    default:
      return a.length >= 16 && !/\s/.test(a);
  }
}

export type OriginBalanceLookupFn = (params: {
  chain: string;
  symbol: string;
  coinType?: string | null;
  user?: AuthUser | null;
  suiVaultId?: string | null;
  stellarOwnerAddress?: string | null;
  stellarVaultContractId?: string | null;
}) => Promise<{ available: number; vaultBalance?: number; ownerSpendable?: number } | null>;

@Injectable()
export class NearIntentsService {
  private readonly fetchImpl: typeof fetch;
  private readonly hasCustomFetchOverride: boolean;
  private readonly suiSpotQuoteFn: SuiSpotQuoteFn;
  private readonly checkOriginBalanceOnChainFn?: OriginBalanceLookupFn;
  private readonly lookupSuiVaultHoldingsFn?: (
    user: AuthUser
  ) => Promise<SuiVaultHoldingCandidate[]>;
  private cachedTokens: { expiresAt: number; items: NearIntentsToken[] } | null = null;
  private cachedCoinGeckoMeta: {
    expiresAt: number;
    byId: Map<string, { iconUrl: string | null; priceUsd: number | null }>;
  } | null = null;
  private inflightCoinGeckoMeta: Promise<
    Map<string, { iconUrl: string | null; priceUsd: number | null }>
  > | null = null;
  private readonly activeSwapsByDeposit = new Map<string, NearIntentsSwapRecord>();

  constructor(
    fetchOverride?: typeof fetch,
    deps?: {
      suiSpotQuoteFn?: SuiSpotQuoteFn;
      checkOriginBalanceOnChainFn?: OriginBalanceLookupFn;
      lookupSuiVaultHoldingsFn?: (user: AuthUser) => Promise<SuiVaultHoldingCandidate[]>;
    }
  ) {
    this.hasCustomFetchOverride = Boolean(fetchOverride);
    this.fetchImpl = fetchOverride ?? globalThis.fetch.bind(globalThis);
    this.suiSpotQuoteFn =
      deps?.suiSpotQuoteFn ??
      ((params) => spotProtocolRouterSingleton.getBestSwapQuote(params));
    this.checkOriginBalanceOnChainFn = deps?.checkOriginBalanceOnChainFn;
    this.lookupSuiVaultHoldingsFn = deps?.lookupSuiVaultHoldingsFn;
  }

  private async loadLiveSuiVaultHoldings(
    user?: AuthUser | null
  ): Promise<SuiVaultHoldingCandidate[]> {
    if (!user) return [];
    if (this.lookupSuiVaultHoldingsFn) {
      return this.lookupSuiVaultHoldingsFn(user);
    }
    if (this.hasCustomFetchOverride) {
      return [];
    }
    const { getLiveVaultBalancesFast } = await import('../iwallet_zk.js');
    const live = await getLiveVaultBalancesFast(user).catch(() => null);
    if (!live?.hasIWallet) return [];
    return extractVaultHoldingsFromLiveBalance(live);
  }

  /**
   * Live chain-only balance lookup for the exact asset being spent, executed immediately
   * before locking any executable swap/bridge quote (`dry === false`). Never reads stored DB balances.
   */
  private async lookupLiveOriginBalanceOnChain(params: {
    chain: string;
    symbol: string;
    coinType?: string | null;
    user?: AuthUser | null;
    suiVaultId?: string | null;
    stellarOwnerAddress?: string | null;
    stellarVaultContractId?: string | null;
  }): Promise<{ available: number; vaultBalance?: number; ownerSpendable?: number } | null> {
    if (this.checkOriginBalanceOnChainFn) {
      return this.checkOriginBalanceOnChainFn(params);
    }
    if (this.hasCustomFetchOverride) {
      return null;
    }
    const chain = normalizeNearIntentsChain(params.chain);
    const symUpper = String(params.symbol || '').trim().toUpperCase();

    if (chain === 'sui') {
      if (!params.user) return null;
      const { getLiveVaultBalancesFast } = await import('../iwallet_zk.js');
      const live = await getLiveVaultBalancesFast(params.user);
      if (!live?.hasIWallet) {
        return { available: 0 };
      }
      const cleanCoin = String(params.coinType || '').trim().toLowerCase();
      if (symUpper === 'SUI' || /^0x0*2::sui::sui$/i.test(cleanCoin)) {
        return { available: Number(live.sui?.totalAvailableSui ?? 0) };
      }
      if (
        symUpper === 'USDC' ||
        (cleanCoin && cleanCoin === SUI_USDC_MAINNET_TYPE.toLowerCase())
      ) {
        return { available: Number(live.usdc?.balanceHuman ?? 0) };
      }
      const matched = (live.tokens || []).find(
        (t) =>
          (cleanCoin && String(t.coinType || '').trim().toLowerCase() === cleanCoin) ||
          String(t.symbol || '').trim().toUpperCase() === symUpper
      );
      return { available: Number(matched?.balanceHuman ?? 0) };
    }

    if (chain === 'stellar') {
      const ownerG = String(params.stellarOwnerAddress || '').trim();
      const envCfg = getStellarEnvironmentConfig('mainnet');
      const isXlm = symUpper === 'XLM' || symUpper === 'LUMENS';
      const tokenSac = isXlm ? envCfg.nativeSacId : envCfg.usdcSacId;
      let ownerSpendable = 0;
      if (isValidStellarAccountId(ownerG)) {
        const hInfo = await this.inspectStellarAccountOnHorizon(ownerG);
        ownerSpendable = isXlm
          ? Math.max(0, Number(hInfo.spendableXlm ?? 0))
          : hInfo.exists && hInfo.hasUsdcTrustline
            ? Math.max(0, Number(hInfo.usdcBalance ?? 0))
            : 0;
      }
      let vaultBalance = 0;
      const vaultId =
        params.stellarVaultContractId && isValidStellarContractId(params.stellarVaultContractId)
          ? params.stellarVaultContractId
          : envCfg.factoryContractId && isValidStellarAccountId(ownerG)
            ? deriveStellarVaultContractId(envCfg.factoryContractId, ownerG, envCfg.networkPassphrase)
            : null;
      if (vaultId && tokenSac && envCfg.rpcUrl) {
        try {
          const dummySource = new Account(
            Keypair.fromRawEd25519Seed(Buffer.alloc(32, 1)).publicKey(),
            '0'
          );
          const tx = new TransactionBuilder(dummySource, {
            fee: BASE_FEE,
            networkPassphrase: envCfg.networkPassphrase,
          })
            .addOperation(
              new Contract(tokenSac).call('balance', Address.fromString(vaultId).toScVal())
            )
            .setTimeout(30)
            .build();
          const sim = await withSorobanRpcFailover('mainnet', (server) =>
            server.simulateTransaction(tx)
          );
          if (!sorobanRpc.Api.isSimulationError(sim) && sim.result?.retval) {
            vaultBalance = Number(BigInt(scValToNative(sim.result.retval))) / 1e7;
          }
        } catch {
          // If vault contract balance read fails, fall back cleanly to 0 for vault leg
        }
      }
      return {
        available: Number((ownerSpendable + vaultBalance).toFixed(7)),
        vaultBalance: Number(vaultBalance.toFixed(7)),
        ownerSpendable: Number(ownerSpendable.toFixed(7)),
      };
    }

    return null;
  }

  private async assertSufficientOriginBalanceOnChain(params: {
    chain: string;
    symbol: string;
    coinType?: string | null;
    requiredAmount: number;
    user?: AuthUser | null;
    suiVaultId?: string | null;
    stellarOwnerAddress?: string | null;
    stellarVaultContractId?: string | null;
  }): Promise<{ available: number; vaultBalance?: number; ownerSpendable?: number } | null> {
    if (!Number.isFinite(params.requiredAmount) || params.requiredAmount <= 0) return null;
    const live = await this.lookupLiveOriginBalanceOnChain(params);
    if (!live) return null;
    if (live.available + 1e-7 < params.requiredAmount) {
      const sym = String(params.symbol || '').toUpperCase();
      const chainUpper = normalizeNearIntentsChain(params.chain).toUpperCase();
      throw new Error(
        `INSUFFICIENT_${chainUpper}_BALANCE: Live on-chain ${chainUpper} balance is ${live.available.toFixed(6).replace(/\.?0+$/, '')} ${sym}, which is less than the ${params.requiredAmount} ${sym} required for this transaction.`
      );
    }
    return live;
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    const apiKey = getNearIntentsApiKey();
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
      headers['X-API-Key'] = apiKey;
    }
    return headers;
  }

  private async getCoinGeckoMarketMetaMap(
    ids: string[]
  ): Promise<Map<string, { iconUrl: string | null; priceUsd: number | null }>> {
    if (this.hasCustomFetchOverride) return new Map();
    const now = Date.now();
    const allIds = Array.from(
      new Set(
        [
          ...ids,
          ...SUI_DEX_NATIVE_TOKENS.map((t) => t.coingeckoId || ''),
          ...STELLAR_SDEX_NATIVE_TOKENS.map((t) => t.coingeckoId || ''),
        ]
          .map((id) => String(id || '').trim().toLowerCase())
          .filter((id) => id.length > 0 && /^[a-z0-9-]+$/.test(id))
      )
    ).slice(0, 250);

    if (this.cachedCoinGeckoMeta && this.cachedCoinGeckoMeta.expiresAt > now) {
      return this.cachedCoinGeckoMeta.byId;
    }
    if (this.inflightCoinGeckoMeta) {
      return this.inflightCoinGeckoMeta;
    }
    if (allIds.length === 0) return new Map();

    this.inflightCoinGeckoMeta = (async () => {
      const byId = new Map<string, { iconUrl: string | null; priceUsd: number | null }>(
        this.cachedCoinGeckoMeta?.byId ?? []
      );
      try {
        const url = `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${encodeURIComponent(
          allIds.join(',')
        )}&per_page=250&page=1&sparkline=false`;
        const res = await this.fetchImpl(url, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(4_500),
        });
        if (res.ok) {
          const rows = (await res.json()) as Array<{
            id?: string;
            image?: string;
            current_price?: number;
          }>;
          if (Array.isArray(rows)) {
            for (const row of rows) {
              const id = String(row?.id || '').trim().toLowerCase();
              const img = String(row?.image || '').trim();
              const px =
                typeof row?.current_price === 'number' &&
                Number.isFinite(row.current_price) &&
                row.current_price > 0
                  ? row.current_price
                  : null;
              if (id) {
                byId.set(id, {
                  iconUrl: /^https:\/\//i.test(img) ? img : null,
                  priceUsd: px,
                });
              }
            }
          }
          this.cachedCoinGeckoMeta = {
            expiresAt: Date.now() + 30 * 60 * 1000,
            byId,
          };
        } else {
          this.cachedCoinGeckoMeta = {
            expiresAt: Date.now() + 10 * 60 * 1000,
            byId,
          };
        }
      } catch {
        this.cachedCoinGeckoMeta = {
          expiresAt: Date.now() + 10 * 60 * 1000,
          byId,
        };
      } finally {
        this.inflightCoinGeckoMeta = null;
      }
      return byId;
    })();

    return this.inflightCoinGeckoMeta;
  }

  async getTokens(opts?: {
    chain?: string;
    query?: string;
    forceRefresh?: boolean;
  }): Promise<NearIntentsToken[]> {
    const now = Date.now();
    let list: NearIntentsToken[];
    if (!opts?.forceRefresh && this.cachedTokens && this.cachedTokens.expiresAt > now) {
      list = this.cachedTokens.items;
    } else {
      const url = `${getNearIntentsApiBaseUrl()}/v0/tokens`;
      try {
        const res = await this.fetchImpl(url, {
          method: 'GET',
          headers: this.buildHeaders(),
          signal: AbortSignal.timeout(12_000),
        });
        if (!res.ok) {
          throw new Error(`NEAR Intents /v0/tokens failed (${res.status})`);
        }
        const raw = (await res.json()) as any[];
        const parsed: NearIntentsToken[] = (Array.isArray(raw) ? raw : [])
          .filter((t) => t && typeof t.assetId === 'string' && typeof t.symbol === 'string')
          .map((t) => ({
            assetId: String(t.assetId),
            decimals: Number(t.decimals ?? 6),
            blockchain: normalizeNearIntentsChain(t.blockchain),
            symbol: String(t.symbol),
            price: typeof t.price === 'number' && Number.isFinite(t.price) ? t.price : null,
            priceUpdatedAt: t.priceUpdatedAt ? String(t.priceUpdatedAt) : null,
            contractAddress: t.contractAddress ? String(t.contractAddress) : null,
            coingeckoId: t.coingeckoId ? String(t.coingeckoId) : null,
          }));
        const metaMap = await this.getCoinGeckoMarketMetaMap(
          parsed.map((t) => t.coingeckoId || '').filter(Boolean)
        );
        list = parsed.map((t) => {
          const meta = t.coingeckoId ? metaMap.get(t.coingeckoId.toLowerCase()) : undefined;
          return {
            ...t,
            ...(meta?.iconUrl ? { iconUrl: meta.iconUrl } : {}),
            ...(t.price === null && meta?.priceUsd ? { price: meta.priceUsd } : {}),
          };
        });
        this.cachedTokens = { expiresAt: now + TOKENS_CACHE_TTL_MS, items: list };
      } catch (err) {
        if (this.cachedTokens) {
          list = this.cachedTokens.items;
        } else {
          throw err;
        }
      }
    }

    let out = list;
    const chainFilter = normalizeNearIntentsChain(opts?.chain);
    if (chainFilter) {
      out = out.filter((t) => t.blockchain === chainFilter);
    }
    const q = String(opts?.query || '').trim().toLowerCase();
    if (q) {
      out = out.filter(
        (t) =>
          t.symbol.toLowerCase().includes(q) ||
          t.blockchain.toLowerCase().includes(q) ||
          t.assetId.toLowerCase().includes(q) ||
          (t.contractAddress || '').toLowerCase().includes(q)
      );
    }
    return out;
  }

  async resolveToken(symbolOrAssetId: string, chainHint?: string): Promise<NearIntentsToken> {
    const raw = String(symbolOrAssetId || '').trim();
    if (!raw) throw new Error('Token symbol or NEAR Intents assetId is required.');
    const tokens = await this.getTokens();

    // 1. Exact assetId match
    const byId = tokens.find((t) => t.assetId.toLowerCase() === raw.toLowerCase());
    if (byId) return byId;

    // 2. Normalize symbol & chain hint
    const symUpper = raw.toUpperCase().replace(/^\$/, '');
    const normalizedChain =
      normalizeNearIntentsChain(chainHint) || DEFAULT_CHAIN_BY_SYMBOL[symUpper] || '';

    const symMatches = tokens.filter(
      (t) =>
        t.symbol.toUpperCase() === symUpper ||
        t.symbol.toUpperCase().replace(/^\$/, '') === symUpper ||
        (symUpper === 'NEAR' && t.symbol.toUpperCase() === 'WNEAR')
    );

    if (normalizedChain) {
      const exact = symMatches.find((t) => t.blockchain === normalizedChain);
      if (exact) return exact;
      const availableOnChain = tokens
        .filter((t) => t.blockchain === normalizedChain)
        .map((t) => t.symbol)
        .slice(0, 12);
      throw new Error(
        `Token "${raw}" is not supported on ${normalizedChain} via NEAR Intents. Available on ${normalizedChain}: ${availableOnChain.join(', ') || 'none'}.`
      );
    }

    if (symMatches.length === 1) {
      return symMatches[0]!;
    }

    if (symMatches.length > 1) {
      const chains = Array.from(new Set(symMatches.map((t) => t.blockchain))).slice(0, 10);
      throw new Error(
        `Token "${raw}" exists on multiple chains (${chains.join(', ')}). Specify which chain (e.g. "USDC on Sui" or "USDC on Stellar").`
      );
    }

    throw new Error(
      `Token "${raw}" was not found in the NEAR Intents 1Click registry. Call tokens lookup to inspect supported cross-chain assets.`
    );
  }

  async inspectStellarAccountOnHorizon(accountId: string): Promise<{
    lookupFailed?: boolean;
    exists: boolean;
    nativeBalanceXlm: number;
    spendableXlm: number;
    hasUsdcTrustline: boolean;
    usdcBalance: number;
    subentryCount: number;
  }> {
    if (!isValidStellarAccountId(accountId)) {
      return {
        exists: false,
        nativeBalanceXlm: 0,
        spendableXlm: 0,
        hasUsdcTrustline: false,
        usdcBalance: 0,
        subentryCount: 0,
      };
    }
    const horizonUrl = (getStellarHorizonUrl('mainnet') || 'https://horizon.stellar.org').replace(
      /\/+$/,
      ''
    );
    const usdcIssuer =
      getStellarUsdcIssuer('mainnet') ||
      'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
    try {
      const res = await this.fetchImpl(`${horizonUrl}/accounts/${accountId}`, {
        signal: AbortSignal.timeout(8_000),
      });
      if (res.status === 404) {
        return {
          exists: false,
          nativeBalanceXlm: 0,
          spendableXlm: 0,
          hasUsdcTrustline: false,
          usdcBalance: 0,
          subentryCount: 0,
        };
      }
      if (!res.ok) {
        throw new Error(`Horizon status ${res.status}`);
      }
      const data = (await res.json()) as any;
      const subentryCount = Number(data?.subentry_count ?? 0);
      const balances: any[] = Array.isArray(data?.balances) ? data.balances : [];
      const nativeRow = balances.find((b) => b.asset_type === 'native');
      const usdcRow = balances.find(
        (b) =>
          b.asset_code === 'USDC' &&
          String(b.asset_issuer || '').toUpperCase() === usdcIssuer.toUpperCase()
      );
      const nativeBalanceXlm = Number(nativeRow?.balance || 0);
      const baseReserve = 1 + subentryCount * 0.5 + 0.05;
      const spendableXlm = Math.max(0, Number((nativeBalanceXlm - baseReserve).toFixed(7)));
      return {
        exists: true,
        nativeBalanceXlm,
        spendableXlm,
        hasUsdcTrustline: Boolean(usdcRow),
        usdcBalance: Number(usdcRow?.balance || 0),
        subentryCount,
      };
    } catch {
      return {
        lookupFailed: true,
        exists: false,
        nativeBalanceXlm: 0,
        spendableXlm: 0,
        hasUsdcTrustline: false,
        usdcBalance: 0,
        subentryCount: 0,
      };
    }
  }

  async estimateStellarSdexXlmForUsdc(destAmountUsdc: number): Promise<number | null> {
    if (!Number.isFinite(destAmountUsdc) || destAmountUsdc <= 0) return null;
    const horizonUrl = (getStellarHorizonUrl('mainnet') || 'https://horizon.stellar.org').replace(
      /\/+$/,
      ''
    );
    const usdcIssuer =
      getStellarUsdcIssuer('mainnet') ||
      'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
    try {
      const res = await this.fetchImpl(
        `${horizonUrl}/paths/strict-receive?source_assets=native&destination_asset_type=credit_alphanum4&destination_asset_code=USDC&destination_asset_issuer=${encodeURIComponent(usdcIssuer)}&destination_amount=${encodeURIComponent(destAmountUsdc.toFixed(7))}`,
        { signal: AbortSignal.timeout(8_000) }
      );
      if (res.ok) {
        const data = (await res.json()) as any;
        const records: any[] = Array.isArray(data?._embedded?.records)
          ? data._embedded.records
          : [];
        const best = records
          .map((r) => Number(r?.source_amount))
          .filter((n) => Number.isFinite(n) && n > 0)
          .sort((a, b) => a - b)[0];
        if (best && best > 0) return Number(best.toFixed(4));
      }
    } catch {
      // fall through to NEAR Intents token price estimate
    }
    try {
      const xlmToken = await this.resolveToken('XLM', 'stellar');
      if (xlmToken?.price && xlmToken.price > 0) {
        return Number((destAmountUsdc / xlmToken.price).toFixed(4));
      }
    } catch {
      // ignore
    }
    return null;
  }

  private async resolveUserOwnAddressForChain(params: {
    chain: string;
    user?: AuthUser | null;
    suiVaultId?: string | null;
    stellarOwnerAddress?: string | null;
    evmAddress?: string | null;
  }): Promise<{ address: string | null; vaultAddress?: string | null; vaultOwnerAddress?: string | null }> {
    const chain = normalizeNearIntentsChain(params.chain);
    const keys = [
      params.user?.gmail,
      params.user?.address,
      params.user?.agentId,
      params.user?.sub,
      params.suiVaultId,
    ].filter(Boolean) as string[];

    if (chain === 'sui') {
      const candidate = params.suiVaultId || params.user?.agentId || null;
      if (candidate && /^0x[0-9a-fA-F]{16,64}$/.test(candidate)) {
        return { address: candidate, vaultAddress: candidate };
      }
      if (params.user?.gmail) {
        try {
          const { data } = await sb
            .from('iwallet_user_agents')
            .select('identity_id')
            .ilike('authorized_gmail', params.user.gmail)
            .order('id', { ascending: false })
            .limit(1);
          const id = data?.[0]?.identity_id;
          if (id && /^0x[0-9a-fA-F]{16,64}$/.test(id)) {
            return { address: id, vaultAddress: id };
          }
        } catch {
          // non-fatal
        }
      }
      return { address: params.user?.address || null };
    }

    if (chain === 'stellar') {
      const boundDeviceG = resolveBoundStellarDeviceOwnerForUser(keys);
      const boundOwner = resolveBoundStellarOwnerForUser(keys);
      let owner: string | null =
        params.stellarOwnerAddress && isValidStellarAccountId(params.stellarOwnerAddress)
          ? params.stellarOwnerAddress.trim()
          : boundDeviceG && isValidStellarAccountId(boundDeviceG)
            ? boundDeviceG
            : boundOwner && isValidStellarAccountId(boundOwner)
              ? boundOwner
              : null;
      if (!owner && keys.length > 0) {
        const d1 = await lookupCrossChainBindingForUser({
          chain: 'stellar',
          network: 'mainnet',
          keys,
        }).catch(() => null);
        if (d1?.owner_address && isValidStellarAccountId(d1.owner_address)) {
          owner = d1.owner_address;
        }
      }
      if (!owner) return { address: null };
      const envCfg = getStellarEnvironmentConfig('mainnet');
      const vaultOwnerForDerive =
        boundOwner && (isValidStellarAccountId(boundOwner) || isValidStellarContractId(boundOwner))
          ? boundOwner
          : owner;
      const vaultAddress =
        envCfg.factoryContractId && envCfg.networkPassphrase
          ? deriveStellarVaultContractId(
              envCfg.factoryContractId,
              vaultOwnerForDerive,
              envCfg.networkPassphrase
            )
          : null;
      // 1Click requires Classic G... address for Stellar recipient & refundTo
      return { address: owner, vaultAddress, vaultOwnerAddress: vaultOwnerForDerive };
    }

    if (
      chain === 'pol' ||
      chain === 'base' ||
      chain === 'bsc' ||
      chain === 'arb' ||
      chain === 'eth' ||
      chain === 'op' ||
      chain === 'avax'
    ) {
      let evmAddr =
        params.evmAddress && isValidEvmAddress(params.evmAddress)
          ? toChecksumEvmAddress(params.evmAddress)
          : null;
      if (!evmAddr && keys.length > 0) {
        const d1 = await lookupCrossChainBindingForUser({
          chain: 'evm',
          network: 'mainnet',
          keys,
        }).catch(() => null);
        const candidate = d1?.vault_address || d1?.owner_address || null;
        if (candidate && isValidEvmAddress(candidate)) {
          evmAddr = toChecksumEvmAddress(candidate);
        }
      }
      return { address: evmAddr, vaultAddress: evmAddr };
    }

    return { address: null };
  }

  async requestQuote(params: {
    originAsset: string;
    originChain?: string;
    destinationAsset: string;
    destinationChain?: string;
    amount: string | number;
    swapType?: NearIntentsSwapType;
    slippageBps?: number;
    dry?: boolean;
    recipient?: string | null;
    refundTo?: string | null;
    principalKey: string;
    user?: AuthUser | null;
    suiVaultId?: string | null;
    stellarOwnerAddress?: string | null;
    /** Optional explicit Soroban C_vault contract ID (e.g. from caller's live vault snapshot). */
    stellarVaultContractId?: string | null;
    /** Allow INTENTS refund fallback when origin is Stellar USDC and sender G_owner will add its USDC trustline right before funding. */
    allowIntentsRefundOnMissingStellarTrustline?: boolean;
    /** Optional preferred Sui vault token (e.g. "LOFI" or "USDC") for atomic 1-PTB shortfall top-up. */
    preferredFundingAsset?: string | null;
    /** Optional pre-built atomic Sui top-up plan (e.g. composed LOFI -> USDC -> NEAR Intents in 1 PTB). */
    prePlannedSuiAtomicTopUp?: SuiAtomicTopUpPlan | null;
    /** Internal: skip origin balance check when an upstream composed DEX swap supplies the origin asset. */
    skipSuiOriginBalanceCheck?: boolean;
  }): Promise<NearIntentsQuoteResult> {
    const dry = params.dry !== false;
    const swapType: NearIntentsSwapType =
      params.swapType === 'EXACT_OUTPUT'
        ? 'EXACT_OUTPUT'
        : params.swapType === 'FLEX_INPUT'
          ? 'FLEX_INPUT'
          : 'EXACT_INPUT';
    const slippageBps = Math.max(
      10,
      Math.min(5000, Math.trunc(Number(params.slippageBps ?? 100) || 100))
    );

    const [originToken, destinationToken] = await Promise.all([
      this.resolveToken(params.originAsset, params.originChain),
      this.resolveToken(params.destinationAsset, params.destinationChain),
    ]);

    if (originToken.assetId === destinationToken.assetId) {
      throw new Error('Origin and destination assets must be different for a cross-chain swap.');
    }

    const amountBaseUnits = decimalToBaseUnits(
      params.amount,
      swapType === 'EXACT_OUTPUT' ? destinationToken.decimals : originToken.decimals
    );
    const depositMode: 'SIMPLE' | 'MEMO' = MEMO_REQUIRED_CHAINS.has(originToken.blockchain)
      ? 'MEMO'
      : 'SIMPLE';

    // 1. Resolve recipient address (supports @username / <name>.iwallet.sui across all 7 chains:
    // Sui, Stellar, Solana, Polygon, Base, BNB Chain, and Arbitrum!)
    let recipientAddress = String(params.recipient || '').trim();
    let recipientHandle: string | null = null;
    let recipientDisplay = '';

    const nearIntentsToCrossChain: Record<string, { chain: CrossChainId; network: string }> = {
      sui: { chain: 'sui', network: 'mainnet' },
      stellar: { chain: 'stellar', network: 'mainnet' },
      pol: { chain: 'polygon', network: 'mainnet' },
      base: { chain: 'base', network: 'mainnet' },
      bsc: { chain: 'bnb', network: 'mainnet' },
      arb: { chain: 'arbitrum', network: 'mainnet' },
    };

    if (recipientAddress) {
      const looksLikeHandle =
        recipientAddress.startsWith('@') ||
        recipientAddress.toLowerCase().endsWith('.sui') ||
        !isAddressValidForNearIntentsChain(destinationToken.blockchain, recipientAddress);

      const mappedDest = nearIntentsToCrossChain[destinationToken.blockchain];
      if (looksLikeHandle && mappedDest) {
        const resolved = await resolveCrossChainRecipient({
          rawRecipient: recipientAddress,
          chain: mappedDest.chain,
          network: mappedDest.network,
          user: params.user || null,
        });
        if (resolved.status === 'resolved') {
          // On Stellar, NEAR Intents 1Click requires the recipient's Classic G... account (ownerAddress)
          if (destinationToken.blockchain === 'stellar') {
            if (!resolved.ownerAddress || !isValidStellarAccountId(resolved.ownerAddress)) {
              throw new Error(
                `${resolved.handle} (${resolved.domain}) does not have a bound Stellar Classic (G...) account for NEAR Intents delivery yet.`
              );
            }
            recipientAddress = resolved.ownerAddress;
          } else {
            recipientAddress = resolved.targetAddress;
          }
          recipientHandle = resolved.handle;
          recipientDisplay = `${resolved.handle} (${shortCrossChainAddress(recipientAddress)})`;
        } else if (resolved.status === 'raw_address') {
          recipientAddress = resolved.targetAddress;
          recipientDisplay = resolved.displayLabel;
        } else {
          throw new Error(resolved.message);
        }
      } else {
        recipientDisplay = shortCrossChainAddress(recipientAddress);
      }
    } else {
      const own = await this.resolveUserOwnAddressForChain({
        chain: destinationToken.blockchain,
        user: params.user,
        suiVaultId: params.suiVaultId,
        stellarOwnerAddress: params.stellarOwnerAddress,
      });
      if (!own.address) {
        throw new Error(
          `Provide a destination ${destinationToken.blockchain.toUpperCase()} wallet address (your iWallet does not have a bound ${destinationToken.blockchain.toUpperCase()} Mainnet address yet).`
        );
      }
      recipientAddress = own.address;
      recipientDisplay = `Your ${destinationToken.blockchain.toUpperCase()} Vault (${shortCrossChainAddress(recipientAddress)})`;
    }

    if (!isAddressValidForNearIntentsChain(destinationToken.blockchain, recipientAddress)) {
      if (destinationToken.blockchain === 'stellar' && isValidStellarContractId(recipientAddress)) {
        throw new Error(
          'NEAR Intents 1Click delivers Stellar swaps to Classic G... accounts (not C... contracts). Use your Stellar G... account or @username.'
        );
      }
      throw new Error(
        `Invalid destination address "${recipientAddress}" for ${destinationToken.blockchain.toUpperCase()}.`
      );
    }

    // 2. Resolve refundTo address & refundType (`ORIGIN_CHAIN` when valid origin-chain address
    // exists, or `INTENTS` with a real Ed25519 NEAR implicit account for zero-friction external deposits)
    const explicitRefundTo = String(params.refundTo || '').trim();
    let refundTo = explicitRefundTo;
    let refundType: 'ORIGIN_CHAIN' | 'INTENTS' = 'ORIGIN_CHAIN';
    let originStellarVaultId: string | null =
      params.stellarVaultContractId && isValidStellarContractId(params.stellarVaultContractId)
        ? params.stellarVaultContractId.trim()
        : null;
    let originStellarVaultOwner: string | null = null;
    if (!refundTo) {
      const ownOrigin = await this.resolveUserOwnAddressForChain({
        chain: originToken.blockchain,
        user: params.user,
        suiVaultId: params.suiVaultId,
        stellarOwnerAddress: params.stellarOwnerAddress,
      });
      refundTo = ownOrigin.address || '';
      if (!originStellarVaultId) originStellarVaultId = ownOrigin.vaultAddress || null;
      originStellarVaultOwner = ownOrigin.vaultOwnerAddress || ownOrigin.address || null;
    } else if (originToken.blockchain === 'stellar' && isValidStellarAccountId(refundTo)) {
      const envCfg = getStellarEnvironmentConfig('mainnet');
      const vaultOwnerForDerive =
        params.stellarOwnerAddress &&
        (isValidStellarAccountId(params.stellarOwnerAddress) ||
          isValidStellarContractId(params.stellarOwnerAddress))
          ? params.stellarOwnerAddress.trim()
          : refundTo;
      originStellarVaultOwner = vaultOwnerForDerive;
      if (!originStellarVaultId && envCfg.factoryContractId && envCfg.networkPassphrase) {
        originStellarVaultId = deriveStellarVaultContractId(
          envCfg.factoryContractId,
          vaultOwnerForDerive,
          envCfg.networkPassphrase
        );
      }
    }

    const originStellarAccountG: string | null =
      originToken.blockchain === 'stellar' && isValidStellarAccountId(refundTo)
        ? refundTo
        : originToken.blockchain === 'stellar' &&
            params.stellarOwnerAddress &&
            isValidStellarAccountId(params.stellarOwnerAddress)
          ? params.stellarOwnerAddress.trim()
          : null;

    if (explicitRefundTo && !isAddressValidForNearIntentsChain(originToken.blockchain, explicitRefundTo)) {
      const hint = formatNearIntentsChainRefundHint(originToken.blockchain);
      throw new Error(
        `Enter a valid ${hint} refund address, or leave the refund address blank so NEAR Intents handles it automatically.`
      );
    }

    let preflightOriginStellarInfo: Awaited<
      ReturnType<NearIntentsService['inspectStellarAccountOnHorizon']>
    > | null = null;
    if (
      originToken.blockchain === 'stellar' &&
      originToken.symbol.toUpperCase() === 'USDC' &&
      refundType === 'ORIGIN_CHAIN' &&
      isValidStellarAccountId(refundTo) &&
      params.allowIntentsRefundOnMissingStellarTrustline
    ) {
      preflightOriginStellarInfo = await this.inspectStellarAccountOnHorizon(refundTo);
      if (!preflightOriginStellarInfo.hasUsdcTrustline) {
        const fallbackIntents = resolveFallbackNearIntentsRefundAccount({
          stellarOwnerAddress: refundTo,
        });
        if (fallbackIntents) {
          refundTo = fallbackIntents;
          refundType = 'INTENTS';
        }
      }
    }

    if (!refundTo || !isAddressValidForNearIntentsChain(originToken.blockchain, refundTo)) {
      let userStellarForIntents = params.stellarOwnerAddress || null;
      if (!userStellarForIntents && params.user) {
        const ownStellar = await this.resolveUserOwnAddressForChain({
          chain: 'stellar',
          user: params.user,
          stellarOwnerAddress: params.stellarOwnerAddress,
        }).catch(() => ({ address: null }));
        userStellarForIntents = ownStellar.address || null;
      }
      const fallbackIntents = resolveFallbackNearIntentsRefundAccount({
        stellarOwnerAddress: userStellarForIntents,
      });
      if (fallbackIntents) {
        refundTo = fallbackIntents;
        refundType = 'INTENTS';
      } else {
        const hint = formatNearIntentsChainRefundHint(originToken.blockchain);
        throw new Error(
          `Enter a valid ${hint} refund address (your sending wallet) so NEAR Intents can safely return funds if a deposit expires or underpays.`
        );
      }
    }

    // 3. Pre-flight Stellar destination safety check (USDC trustline / XLM base reserve)
    const warnings: string[] = [];
    if (destinationToken.blockchain === 'stellar') {
      const destInfo = await this.inspectStellarAccountOnHorizon(recipientAddress);
      if (destinationToken.symbol.toUpperCase() === 'USDC' && !destInfo.hasUsdcTrustline) {
        throw new Error(
          `Destination Stellar account ${shortCrossChainAddress(recipientAddress)} does not have a Mainnet USDC trustline yet. Swap to XLM first or add a Classic USDC trustline on Stellar before bridging USDC.`
        );
      }
      if (!destInfo.exists && destinationToken.symbol.toUpperCase() === 'XLM') {
        warnings.push(
          `Destination Stellar account ${shortCrossChainAddress(recipientAddress)} is not activated yet — sending ≥1.5 XLM will automatically activate it on Stellar Mainnet.`
        );
      }
    }

    // 4. Call live NEAR Intents 1Click /v0/quote
    const deadlineIso = new Date(Date.now() + 30 * 60_000).toISOString();
    const appFees = getNearIntentsAppFees();
    const quotePayload: Record<string, any> = {
      dry,
      depositMode,
      swapType,
      slippageTolerance: slippageBps,
      originAsset: originToken.assetId,
      depositType: 'ORIGIN_CHAIN',
      destinationAsset: destinationToken.assetId,
      amount: amountBaseUnits,
      refundTo,
      refundType,
      recipient: recipientAddress,
      recipientType: 'DESTINATION_CHAIN',
      deadline: deadlineIso,
      ...(appFees.length > 0 ? { appFees } : {}),
    };

    const res = await this.fetchImpl(`${getNearIntentsApiBaseUrl()}/v0/quote`, {
      method: 'POST',
      headers: this.buildHeaders(),
      body: JSON.stringify(quotePayload),
      signal: AbortSignal.timeout(15_000),
    });

    const rawText = await res.text();
    let parsed: any = null;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = { message: rawText };
    }
    if (!res.ok || !parsed?.quote) {
      const detail = parsed?.message || parsed?.error || `HTTP ${res.status}`;
      throw new Error(`NEAR Intents quote failed: ${detail}`);
    }

    const q = parsed.quote;
    const depositAddress = q.depositAddress ? String(q.depositAddress).trim() : null;
    const depositMemo = q.depositMemo ? String(q.depositMemo).trim() : null;
    const correlationId = parsed.correlationId ? String(parsed.correlationId) : null;
    const signature = parsed.signature ? String(parsed.signature) : null;
    const resolvedAmountIn = String(
      q.amountIn || (swapType !== 'EXACT_OUTPUT' ? amountBaseUnits : '0')
    );
    const resolvedAmountOut = String(
      q.amountOut || (swapType === 'EXACT_OUTPUT' ? amountBaseUnits : '0')
    );
    const minAmountOut = String(q.minAmountOut || resolvedAmountOut || '0');
    const minAmountOutFormatted = baseUnitsToFormatted(minAmountOut, destinationToken.decimals);
    const amountInFormatted =
      String(q.amountInFormatted || '').trim() ||
      baseUnitsToFormatted(resolvedAmountIn, originToken.decimals);
    const amountOutFormatted =
      String(q.amountOutFormatted || '').trim() ||
      baseUnitsToFormatted(resolvedAmountOut, destinationToken.decimals);

    if (
      destinationToken.blockchain === 'stellar' &&
      destinationToken.symbol.toUpperCase() === 'XLM' &&
      Number(amountOutFormatted) < 1.5 &&
      warnings.length > 0
    ) {
      warnings.push(
        `Estimated output (${amountOutFormatted} XLM) is below 1.5 XLM; unactivated Stellar accounts require at least 1 XLM base reserve to activate.`
      );
    }

    // 5. Build non-custodial fundingPlan & persist live swap in D1 when dry === false
    let swapId: string | null = null;
    let fundingPlan: NearIntentsFundingPlan | null = null;

    if (!dry && depositAddress) {
      swapId = `ni-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
      const nowIso = new Date().toISOString();

      if (originToken.blockchain === 'sui') {
        const coinType =
          originToken.symbol.toUpperCase() === 'USDC'
            ? originToken.contractAddress || SUI_USDC_MAINNET_TYPE
            : SUI_NATIVE_COIN_TYPE;
        let atomicTopUp: SuiAtomicTopUpPlan | null = params.prePlannedSuiAtomicTopUp ?? null;

        if (!params.skipSuiOriginBalanceCheck && !atomicTopUp) {
          try {
            await this.assertSufficientOriginBalanceOnChain({
              chain: 'sui',
              symbol: originToken.symbol.toUpperCase(),
              coinType,
              requiredAmount: Number(amountInFormatted),
              user: params.user,
              suiVaultId: params.suiVaultId || params.user?.agentId || null,
            });
          } catch (balErr) {
            const balMsg = balErr instanceof Error ? balErr.message : String(balErr);
            if (!/INSUFFICIENT_SUI_BALANCE/i.test(balMsg) || !params.user) {
              throw balErr;
            }
            // Auto-cover Sui SUI/USDC shortfall in 1 atomic Sui PTB using held vault tokens (LOFI, USDC, DEEP, etc.)!
            const holdings = await this.loadLiveSuiVaultHoldings(params.user);
            const targetSymUpper = originToken.symbol.toUpperCase();
            const existingTarget = holdings.find(
              (h) =>
                h.coinType.toLowerCase() === coinType.toLowerCase() ||
                h.symbol.toUpperCase() === targetSymUpper
            );
            const plannedTopUp = await planSuiVaultShortfallTopUp({
              targetSymbol: targetSymUpper,
              targetCoinType: coinType,
              targetDecimals: originToken.decimals,
              requiredTargetRaw: BigInt(resolvedAmountIn),
              existingTargetRaw: existingTarget?.balanceRaw ?? 0n,
              vaultHoldings: holdings,
              preferredFundingAsset: params.preferredFundingAsset || null,
              slippageBps: Math.max(slippageBps, 150),
              spotQuoteFn: this.suiSpotQuoteFn,
            }).catch(() => null);
            if (!plannedTopUp) {
              throw balErr;
            }
            atomicTopUp = plannedTopUp;
            warnings.push(
              `Atomic PTB top-up: ${plannedTopUp.summary} (excess ${targetSymUpper} returns to your vault).`
            );
          }
        }

        fundingPlan = {
          rail: 'sui_vault',
          network: 'mainnet',
          coinType,
          symbol: originToken.symbol.toUpperCase(),
          decimals: originToken.decimals,
          depositAddress,
          amountBaseUnits: resolvedAmountIn,
          amountFormatted: amountInFormatted,
          ...(atomicTopUp ? { atomicTopUp } : {}),
        };
      } else if (
        originToken.blockchain === 'stellar' &&
        depositMemo &&
        ((refundType === 'ORIGIN_CHAIN' && isValidStellarAccountId(refundTo)) ||
          (originStellarAccountG && isValidStellarAccountId(originStellarAccountG)))
      ) {
        const stellarDepositAccountG =
          refundType === 'ORIGIN_CHAIN' && isValidStellarAccountId(refundTo)
            ? refundTo
            : originStellarAccountG!;
        const envCfg = getStellarEnvironmentConfig('mainnet');
        const ownerInfo =
          preflightOriginStellarInfo ??
          (await this.inspectStellarAccountOnHorizon(stellarDepositAccountG));
        const amountUiNum = Number(amountInFormatted);
        const isXlm = originToken.symbol.toUpperCase() === 'XLM';
        const ownerSpendableBalance = isXlm
          ? ownerInfo.spendableXlm
          : ownerInfo.exists && ownerInfo.hasUsdcTrustline
            ? ownerInfo.usdcBalance
            : 0;
        const tokenContractId = isXlm ? envCfg.nativeSacId : envCfg.usdcSacId;
        await this.assertSufficientOriginBalanceOnChain({
          chain: 'stellar',
          symbol: originToken.symbol.toUpperCase(),
          requiredAmount: amountUiNum,
          user: params.user,
          stellarOwnerAddress: stellarDepositAccountG,
          stellarVaultContractId: originStellarVaultId,
        });
        const needsVaultWithdrawFirst = ownerSpendableBalance + 1e-7 < amountUiNum;
        const totalBase = BigInt(resolvedAmountIn || '0');
        const ownerSpendableBase = BigInt(Math.max(0, Math.floor(ownerSpendableBalance * 1e7)));
        const vaultWithdrawBase =
          needsVaultWithdrawFirst && totalBase > 0n
            ? totalBase > ownerSpendableBase
              ? totalBase - ownerSpendableBase
              : 1n
            : 0n;
        fundingPlan = {
          rail: 'stellar_memo_payment',
          network: 'mainnet',
          ownerAddress: stellarDepositAccountG,
          vaultOwnerAddress: originStellarVaultOwner || stellarDepositAccountG,
          vaultContractId: originStellarVaultId,
          tokenContractId,
          nativeTokenContractId: envCfg.nativeSacId,
          symbol: originToken.symbol.toUpperCase(),
          decimals: originToken.decimals,
          depositAddress,
          depositMemo,
          memoType: /^\d+$/.test(depositMemo) ? 'id' : 'text',
          amountBaseUnits: resolvedAmountIn,
          amountFormatted: amountInFormatted,
          ownerSpendableBalance,
          needsVaultWithdrawFirst,
          ...(vaultWithdrawBase > 0n
            ? { vaultWithdrawAmountBaseUnits: vaultWithdrawBase.toString() }
            : {}),
          ...(!isXlm && needsVaultWithdrawFirst && !ownerInfo.hasUsdcTrustline
            ? { needsUsdcTrustlineFirst: true }
            : {}),
        };
      } else {
        fundingPlan = {
          rail: 'external_deposit',
          blockchain: originToken.blockchain,
          symbol: originToken.symbol,
          decimals: originToken.decimals,
          depositAddress,
          depositMemo,
          amountBaseUnits: resolvedAmountIn,
          amountFormatted: amountInFormatted,
        };
      }

      const record: NearIntentsSwapRecord = {
        id: swapId,
        principal_key: params.principalKey,
        user_gmail: params.user?.gmail || null,
        sui_vault_id: params.suiVaultId || params.user?.agentId || null,
        correlation_id: correlationId,
        status: 'PENDING_DEPOSIT',
        origin_chain: originToken.blockchain,
        origin_asset_id: originToken.assetId,
        origin_symbol: originToken.symbol,
        origin_decimals: originToken.decimals,
        amount_in: resolvedAmountIn,
        amount_in_formatted: amountInFormatted,
        amount_in_usd: q.amountInUsd ? String(q.amountInUsd) : null,
        destination_chain: destinationToken.blockchain,
        destination_asset_id: destinationToken.assetId,
        destination_symbol: destinationToken.symbol,
        destination_decimals: destinationToken.decimals,
        amount_out: resolvedAmountOut,
        amount_out_formatted: amountOutFormatted,
        amount_out_usd: q.amountOutUsd ? String(q.amountOutUsd) : null,
        min_amount_out: minAmountOut,
        deposit_mode: depositMode,
        deposit_address: depositAddress,
        deposit_memo: depositMemo,
        recipient_address: recipientAddress,
        recipient_handle: recipientHandle,
        refund_to: refundTo,
        slippage_bps: slippageBps,
        time_estimate_sec:
          typeof q.timeEstimate === 'number' && Number.isFinite(q.timeEstimate)
            ? q.timeEstimate
            : null,
        deadline: q.deadline ? String(q.deadline) : deadlineIso,
        origin_tx_hash: null,
        destination_tx_hashes: [],
        quote_signature: signature,
        error_message: null,
        created_at: nowIso,
        updated_at: nowIso,
      };

      this.activeSwapsByDeposit.set(depositAddress, record);
      try {
        const upsertRes = await sb.from('near_intents_swaps').upsert(record, { onConflict: 'id' });
        if (upsertRes?.error) {
          console.warn('[NearIntentsService] Non-fatal D1 insert warning:', upsertRes.error.message);
        }
      } catch (err) {
        console.warn(
          '[NearIntentsService] Non-fatal D1 insert warning:',
          err instanceof Error ? err.message : String(err)
        );
      }
    }

    return {
      ok: true,
      dry,
      swapType,
      swapId,
      correlationId,
      originToken,
      destinationToken,
      amountIn: resolvedAmountIn,
      amountInFormatted,
      amountInUsd: q.amountInUsd ? String(q.amountInUsd) : null,
      amountOut: resolvedAmountOut,
      amountOutFormatted,
      amountOutUsd: q.amountOutUsd ? String(q.amountOutUsd) : null,
      minAmountOut,
      minAmountOutFormatted,
      slippageBps,
      timeEstimateSec:
        typeof q.timeEstimate === 'number' && Number.isFinite(q.timeEstimate)
          ? q.timeEstimate
          : null,
      depositMode,
      depositAddress,
      depositMemo,
      deadline: q.deadline ? String(q.deadline) : deadlineIso,
      recipientAddress,
      recipientHandle,
      recipientDisplay,
      refundTo,
      signature,
      warnings,
      fundingPlan,
      explorerIntentsUrl: depositAddress
        ? `https://explorer.near-intents.org/transactions/${encodeURIComponent(depositAddress)}`
        : null,
      authenticatedApi: Boolean(getNearIntentsApiKey()),
    };
  }

  async findSwapByDepositAddress(depositAddress: string): Promise<NearIntentsSwapRecord | null> {
    const clean = String(depositAddress || '').trim();
    if (!clean) return null;
    const mem = this.activeSwapsByDeposit.get(clean);
    if (mem) return mem;
    try {
      const { data } = await sb
        .from('near_intents_swaps')
        .select('*')
        .eq('deposit_address', clean)
        .limit(1);
      const row = Array.isArray(data) ? (data[0] as NearIntentsSwapRecord | undefined) : undefined;
      if (row) {
        this.activeSwapsByDeposit.set(clean, row);
        return row;
      }
    } catch {
      // non-fatal
    }
    return null;
  }

  async listUserSwaps(principalKey: string, limit = 20): Promise<NearIntentsSwapRecord[]> {
    const safeLimit = Math.max(1, Math.min(50, Math.trunc(limit)));
    let rows: NearIntentsSwapRecord[] = [];
    try {
      const { data } = await sb
        .from('near_intents_swaps')
        .select('*')
        .eq('principal_key', principalKey)
        .order('created_at', { ascending: false })
        .limit(safeLimit);
      rows = Array.isArray(data) ? (data as NearIntentsSwapRecord[]) : [];
    } catch {
      rows = Array.from(this.activeSwapsByDeposit.values())
        .filter((s) => s.principal_key === principalKey)
        .slice(0, safeLimit);
    }
    // Live-reconcile up to 3 recent funded non-terminal swaps so stale PROCESSING rows reflect settled chain reality
    const staleFunded = rows
      .filter(
        (r) =>
          Boolean(r.origin_tx_hash) &&
          Boolean(r.deposit_address) &&
          !TERMINAL_STATUSES.has(String(r.status || '').toUpperCase())
      )
      .slice(0, 3);
    if (staleFunded.length > 0) {
      await Promise.all(
        staleFunded.map(async (row) => {
          try {
            const fresh = await this.getSwapStatus({
              depositAddress: row.deposit_address,
              depositMemo: row.deposit_memo,
            });
            row.status = fresh.status;
            if (fresh.destinationTxHashes.length > 0) {
              row.destination_tx_hashes = fresh.destinationTxHashes;
            }
            if (fresh.updatedAt) {
              row.updated_at = fresh.updatedAt;
            }
          } catch {
            // non-fatal
          }
        })
      );
    }
    return rows;
  }

  async submitDepositTx(params: {
    depositAddress: string;
    txHash: string;
    memo?: string | null;
    nearSenderAccount?: string | null;
  }): Promise<{ ok: true; submitted: boolean; status: NearIntentsStatusResult }> {
    const depositAddress = String(params.depositAddress || '').trim();
    const txHash = String(params.txHash || '').trim();
    if (!depositAddress || !txHash) {
      throw new Error('depositAddress and txHash are required.');
    }

    const existing = await this.findSwapByDepositAddress(depositAddress);
    const memo = params.memo ?? existing?.deposit_memo ?? undefined;

    let submitted = false;
    try {
      const res = await this.fetchImpl(`${getNearIntentsApiBaseUrl()}/v0/deposit/submit`, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify({
          txHash,
          depositAddress,
          ...(memo ? { memo } : {}),
          ...(params.nearSenderAccount ? { nearSenderAccount: params.nearSenderAccount } : {}),
        }),
        signal: AbortSignal.timeout(10_000),
      });
      submitted = res.ok;
    } catch {
      // /v0/deposit/submit is optional acceleration; continue to update DB & poll status
    }

    const nowIso = new Date().toISOString();
    if (existing) {
      existing.origin_tx_hash = txHash;
      if (existing.status === 'PENDING_DEPOSIT') existing.status = 'KNOWN_DEPOSIT_TX';
      existing.updated_at = nowIso;
      this.activeSwapsByDeposit.set(depositAddress, existing);
      try {
        await sb
          .from('near_intents_swaps')
          .update({
            origin_tx_hash: txHash,
            status: existing.status,
            updated_at: nowIso,
          })
          .eq('id', existing.id);
      } catch {
        // non-fatal
      }
    }

    const status = await this.getSwapStatus({ depositAddress, depositMemo: memo || null });
    return { ok: true, submitted, status };
  }

  private computeBridgePhase(params: {
    status: string;
    originChain: string | null;
    destinationChain: string | null;
    originSymbol: string | null;
    destinationSymbol: string | null;
    nearTxHashes: string[];
    intentHashes: string[];
    refundReason?: string | null;
  }): { bridgePhase: NearIntentsBridgePhase; phaseLabel: string } {
    const st = String(params.status || '').toUpperCase();
    const originUpper = params.originChain ? params.originChain.toUpperCase() : null;
    const destUpper = params.destinationChain ? params.destinationChain.toUpperCase() : null;

    if (st === 'SUCCESS') {
      return {
        bridgePhase: 'settled',
        phaseLabel: destUpper ? `Settled on ${destUpper}` : 'Settled on destination chain',
      };
    }
    if (st === 'FAILED' || st === 'REFUNDED' || st === 'EXPIRED' || st === 'INCOMPLETE_DEPOSIT') {
      const reason = params.refundReason ? ` (${params.refundReason})` : '';
      return {
        bridgePhase: 'failed',
        phaseLabel: `Bridge ${st.toLowerCase()}${reason}`,
      };
    }
    if (st === 'PENDING_DEPOSIT') {
      return {
        bridgePhase: 'awaiting_deposit',
        phaseLabel: originUpper
          ? `Waiting for ${originUpper} deposit confirmation`
          : 'Waiting for origin deposit confirmation',
      };
    }
    if (st === 'KNOWN_DEPOSIT_TX' || (st === 'PROCESSING' && params.nearTxHashes.length === 0)) {
      return {
        bridgePhase: 'confirming_deposit',
        phaseLabel: originUpper
          ? `Confirming ${originUpper} deposit on NEAR Intents`
          : 'Confirming deposit on NEAR Intents',
      };
    }
    if (
      st === 'PROCESSING' &&
      (params.intentHashes.length >= 2 || params.nearTxHashes.length >= 4)
    ) {
      return {
        bridgePhase: 'relaying_to_destination',
        phaseLabel:
          params.destinationChain === 'stellar'
            ? 'Swapped on NEAR — awaiting Stellar bridge relayer'
            : destUpper
              ? `Swapped on NEAR — relaying to ${destUpper}`
              : 'Swapped on NEAR — relaying to destination chain',
      };
    }
    return {
      bridgePhase: 'swapping_on_near',
      phaseLabel:
        params.originSymbol && params.destinationSymbol
          ? `Swapping ${params.originSymbol} → ${params.destinationSymbol} via NEAR Intents solvers`
          : 'Swapping via NEAR Intents solvers',
    };
  }

  /**
   * Direct Stellar Horizon settlement check used while 1Click `/v0/status` still reports
   * `PROCESSING` after NEAR has already burned the withdrawal on `v2_1.omni.hot.tg`.
   * Eliminates the 30-45s 1Click indexer lag so post-bridge Phase 2 executes seconds after
   * Stellar ledger close instead of stalling.
   */
  private async detectStellarHorizonBridgeArrival(params: {
    recipientAddress: string;
    symbol: string;
    expectedAmountOut: number;
    createdAtIso: string;
  }): Promise<{ txHash: string; settledAt: string } | null> {
    const recipient = String(params.recipientAddress || '').trim();
    const sym = String(params.symbol || '').trim().toUpperCase();
    const expected = Number(params.expectedAmountOut);
    const createdMs = Date.parse(params.createdAtIso);

    if (
      !isValidStellarAccountId(recipient) ||
      (sym !== 'XLM' && sym !== 'USDC') ||
      !Number.isFinite(expected) ||
      expected <= 0 ||
      !Number.isFinite(createdMs)
    ) {
      return null;
    }

    const horizonUrl = (getStellarHorizonUrl('mainnet') || 'https://horizon.stellar.org').replace(
      /\/+$/,
      ''
    );
    const usdcIssuer = getStellarUsdcIssuer('mainnet');

    try {
      const effRes = await this.fetchImpl(
        `${horizonUrl}/accounts/${encodeURIComponent(recipient)}/effects?order=desc&limit=10`,
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(6_000),
        }
      );
      if (!effRes.ok) return null;
      const effJson = (await effRes.json().catch(() => null)) as any;
      const records: any[] = Array.isArray(effJson?._embedded?.records)
        ? effJson._embedded.records
        : [];

      const tolerance = Math.max(0.0001, expected * 0.01);
      for (const rec of records) {
        if (String(rec?.type || '') !== 'account_credited') continue;
        if (String(rec?.account || '') !== recipient) continue;

        const effectMs = Date.parse(String(rec?.created_at || ''));
        if (!Number.isFinite(effectMs) || effectMs < createdMs - 5_000) continue;

        if (sym === 'XLM') {
          if (String(rec?.asset_type || '') !== 'native') continue;
        } else {
          if (
            String(rec?.asset_code || '').toUpperCase() !== 'USDC' ||
            String(rec?.asset_issuer || '') !== usdcIssuer
          ) {
            continue;
          }
        }

        const credited = Number(rec?.amount);
        if (!Number.isFinite(credited) || Math.abs(credited - expected) > tolerance) continue;

        const opHref = String(rec?._links?.operation?.href || '').trim();
        if (!opHref) continue;

        const opRes = await this.fetchImpl(opHref, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(6_000),
        });
        if (!opRes.ok) continue;
        const opJson = (await opRes.json().catch(() => null)) as any;
        const txHash = String(opJson?.transaction_hash || '').trim();
        const opType = String(opJson?.type || '').trim();
        if (
          opJson?.transaction_successful === true &&
          txHash.length >= 16 &&
          (opType === 'invoke_host_function' ||
            opType === 'payment' ||
            opType === 'create_account')
        ) {
          return {
            txHash,
            settledAt: String(rec.created_at || new Date().toISOString()),
          };
        }
      }
    } catch {
      // Non-fatal fast-path optimization; fall back cleanly to 1Click status
    }

    return null;
  }

  async getSwapStatus(params: {
    depositAddress: string;
    depositMemo?: string | null;
  }): Promise<NearIntentsStatusResult> {
    const depositAddress = String(params.depositAddress || '').trim();
    if (!depositAddress) throw new Error('depositAddress is required.');

    const existing = await this.findSwapByDepositAddress(depositAddress);
    const memo = params.depositMemo ?? existing?.deposit_memo ?? null;

    const qs = new URLSearchParams({ depositAddress });
    if (memo) qs.set('depositMemo', memo);

    const res = await this.fetchImpl(`${getNearIntentsApiBaseUrl()}/v0/status?${qs.toString()}`, {
      method: 'GET',
      headers: this.buildHeaders(),
      signal: AbortSignal.timeout(12_000),
    });

    const rawText = await res.text();
    let data: any = null;
    try {
      data = JSON.parse(rawText);
    } catch {
      data = { status: 'UNKNOWN', raw: rawText };
    }
    if (!res.ok) {
      throw new Error(data?.message || `NEAR Intents status lookup failed (HTTP ${res.status})`);
    }

    let status = String(data?.status || existing?.status || 'PENDING_DEPOSIT').toUpperCase();
    const details = data?.swapDetails || {};
    const quoteReq = data?.quoteResponse?.quoteRequest || {};
    const quoteObj = data?.quoteResponse?.quote || {};

    const originTxHashes: string[] = Array.isArray(details.originChainTxHashes)
      ? details.originChainTxHashes.map((t: any) => String(t?.hash || t || '')).filter(Boolean)
      : existing?.origin_tx_hash
        ? [existing.origin_tx_hash]
        : [];
    let destinationTxHashes: string[] = Array.isArray(details.destinationChainTxHashes)
      ? details.destinationChainTxHashes.map((t: any) => String(t?.hash || t || '')).filter(Boolean)
      : [];
    const nearTxHashes: string[] = Array.isArray(details.nearTxHashes)
      ? details.nearTxHashes.map((h: any) => String(h || '').trim()).filter(Boolean)
      : [];
    const intentHashes: string[] = Array.isArray(details.intentHashes)
      ? details.intentHashes.map((h: any) => String(h || '').trim()).filter(Boolean)
      : [];

    const inferChainFromAssetId = (assetId?: unknown): string | null => {
      const s = String(assetId || '').trim().toLowerCase();
      if (!s) return null;
      if (s.includes('1100_') || s.includes('stellar')) return 'stellar';
      if (s.startsWith('nep141:sui') || s.includes(':sui-')) return 'sui';
      if (s.startsWith('nep141:eth') || s.includes(':eth-')) return 'eth';
      if (s.startsWith('nep141:sol') || s.includes(':sol-')) return 'sol';
      if (s.startsWith('nep141:base') || s.includes(':base-')) return 'base';
      if (s.startsWith('nep141:arb') || s.includes(':arb-')) return 'arb';
      if (s.startsWith('nep141:pol') || s.includes(':pol-')) return 'pol';
      if (s.startsWith('nep141:bsc') || s.includes(':bsc-')) return 'bsc';
      if (s.startsWith('nep141:btc') || s.includes(':btc-')) return 'btc';
      if (s.startsWith('nep141:ton') || s.includes(':ton-')) return 'ton';
      if (s.startsWith('nep141:avax') || s.includes(':avax-')) return 'avax';
      if (s.startsWith('nep141:tron') || s.includes(':tron-')) return 'tron';
      if (s.startsWith('nep141:op') || s.includes(':op-')) return 'op';
      if (s.startsWith('nep141:near') || s.includes('wrap.near')) return 'near';
      return null;
    };

    const originChain = existing?.origin_chain || inferChainFromAssetId(quoteReq?.originAsset);
    const inferredDestChain =
      existing?.destination_chain || inferChainFromAssetId(quoteReq?.destinationAsset);
    const destinationChain = inferredDestChain;
    const originSymbol = existing?.origin_symbol || null;
    const destinationSymbol =
      existing?.destination_symbol ||
      (String(quoteReq?.destinationAsset || '').includes(
        '111bzQBB5v7AhLyPMDwS8uJgQV24KaAPXtwyVWu2KXbbfQU6NXRCz'
      )
        ? 'XLM'
        : String(quoteReq?.destinationAsset || '').includes(
              '111bzQBB65GxAPAVoxqmMcgYo5oS3txhqs1Uh1cgahKQUeTUq1TJu'
            )
          ? 'USDC'
          : null);
    const amountInFormatted =
      details.amountInFormatted ||
      existing?.amount_in_formatted ||
      (quoteObj?.amountInFormatted ? String(quoteObj.amountInFormatted) : null);
    const amountOutFormatted =
      details.amountOutFormatted ||
      existing?.amount_out_formatted ||
      (quoteObj?.amountOutFormatted ? String(quoteObj.amountOutFormatted) : null);
    const depositedAmountFormatted =
      details.depositedAmountFormatted && String(details.depositedAmountFormatted).trim() !== ''
        ? String(details.depositedAmountFormatted).trim()
        : null;
    const refundedAmountFormatted =
      details.refundedAmountFormatted &&
      String(details.refundedAmountFormatted).trim() !== '' &&
      Number(details.refundedAmountFormatted) > 0
        ? String(details.refundedAmountFormatted).trim()
        : null;
    const refundReason = details.refundReason ? String(details.refundReason).trim() : null;
    let minAmountInFormatted: string | null = null;
    if (quoteObj?.minAmountIn && quoteObj?.amountIn && quoteObj?.amountInFormatted) {
      const qIn = Number(quoteObj.amountIn);
      const qMin = Number(quoteObj.minAmountIn);
      const qFmt = Number(quoteObj.amountInFormatted);
      if (Number.isFinite(qIn) && qIn > 0 && Number.isFinite(qMin) && qMin > 0 && Number.isFinite(qFmt) && qFmt > 0) {
        minAmountInFormatted = Number(((qMin / qIn) * qFmt).toFixed(6)).toString();
      }
    }

    let updatedAt = String(data?.updatedAt || new Date().toISOString());
    let settledViaDestinationChain = false;

    // Fast-path: when NEAR has already executed the Stellar withdrawal burn (2+ intents / 4+ NEAR txs)
    // but 1Click's indexer is still lagging on PROCESSING (often 30-45s behind Stellar finality),
    // verify exact on-chain arrival directly on Stellar Horizon so Phase 2 completes immediately.
    if (
      status === 'PROCESSING' &&
      destinationChain === 'stellar' &&
      destinationTxHashes.length === 0 &&
      (intentHashes.length >= 2 || nearTxHashes.length >= 4)
    ) {
      const recipientG = String(existing?.recipient_address || quoteReq?.recipient || '').trim();
      const createdAtIso = String(
        existing?.created_at || data?.quoteResponse?.timestamp || ''
      ).trim();
      const expectedOut = Number(amountOutFormatted || 0);
      if (recipientG && createdAtIso && expectedOut > 0 && destinationSymbol) {
        const directHit = await this.detectStellarHorizonBridgeArrival({
          recipientAddress: recipientG,
          symbol: destinationSymbol,
          expectedAmountOut: expectedOut,
          createdAtIso,
        });
        if (directHit) {
          status = 'SUCCESS';
          destinationTxHashes = [directHit.txHash];
          updatedAt = directHit.settledAt;
          settledViaDestinationChain = true;
        }
      }
    }

    if (status === 'SUCCESS' && destinationChain === 'sui') {
      const suiRecipient = String(
        existing?.recipient_address || quoteReq?.recipient || ''
      ).trim();
      if (suiRecipient.startsWith('0x')) {
        triggerAutoStageVaultIncoming(suiRecipient, 'near_intents_sui_settled', {
          followUpDelayMs: 2_500,
        });
      }
    }

    const { bridgePhase, phaseLabel } = this.computeBridgePhase({
      status,
      originChain,
      destinationChain,
      originSymbol,
      destinationSymbol,
      nearTxHashes,
      intentHashes,
      refundReason: details?.refundReason ? String(details.refundReason) : null,
    });

    if (existing) {
      existing.status = status;
      if (originTxHashes[0] && !existing.origin_tx_hash) {
        existing.origin_tx_hash = originTxHashes[0];
      }
      if (destinationTxHashes.length > 0) {
        existing.destination_tx_hashes = destinationTxHashes;
      }
      existing.updated_at = updatedAt;
      this.activeSwapsByDeposit.set(depositAddress, existing);
      try {
        await sb
          .from('near_intents_swaps')
          .update({
            status,
            origin_tx_hash: existing.origin_tx_hash,
            destination_tx_hashes: existing.destination_tx_hashes,
            updated_at: updatedAt,
          })
          .eq('id', existing.id);
      } catch {
        // non-fatal
      }
    }

    return {
      ok: true,
      depositAddress,
      depositMemo: memo,
      status,
      isTerminal: TERMINAL_STATUSES.has(status),
      isSuccess: status === 'SUCCESS',
      originChain,
      destinationChain,
      originSymbol,
      destinationSymbol,
      amountInFormatted,
      amountOutFormatted,
      ...(depositedAmountFormatted ? { depositedAmountFormatted } : {}),
      ...(minAmountInFormatted ? { minAmountInFormatted } : {}),
      ...(refundedAmountFormatted ? { refundedAmountFormatted } : {}),
      ...(refundReason ? { refundReason } : {}),
      originTxHashes,
      destinationTxHashes,
      nearTxHashes,
      intentHashes,
      bridgePhase,
      phaseLabel,
      ...(settledViaDestinationChain ? { settledViaDestinationChain: true } : {}),
      originExplorerUrls: originChain
        ? originTxHashes.map((h) => buildChainExplorerTxUrl(originChain, h)).filter(Boolean)
        : [],
      destinationExplorerUrls: destinationChain
        ? destinationTxHashes
            .map((h) => buildChainExplorerTxUrl(destinationChain, h))
            .filter(Boolean)
        : [],
      intentsExplorerUrl: `https://explorer.near-intents.org/transactions/${encodeURIComponent(depositAddress)}`,
      updatedAt,
      rawStatus: data,
    };
  }

  /**
   * Builds an unsigned Classic Stellar `Operation.payment` + `Memo` transaction from the caller's
   * non-custodial `G...` Stellar owner account to a server-verified active NEAR Intents `depositAddress`.
   * The client signs on-device and submits to `relayStellarDepositTx` for 0-gas Fee-Bump execution.
   */
  async buildStellarDepositTx(params: {
    depositAddress: string;
    ownerAddress: string;
    principalKey: string;
  }): Promise<{
    transactionXdr: string;
    networkPassphrase: string;
    depositAddress: string;
    depositMemo: string;
    amountFormatted: string;
    symbol: string;
  }> {
    const swap = await this.findSwapByDepositAddress(params.depositAddress);
    if (!swap || swap.principal_key !== params.principalKey) {
      throw new Error('Active NEAR Intents swap not found for your account.');
    }
    if (swap.origin_chain !== 'stellar') {
      throw new Error('This NEAR Intents swap does not originate on Stellar.');
    }
    if (!swap.deposit_memo) {
      throw new Error('Missing required Stellar depositMemo on swap quote.');
    }
    const ownerAddress = String(params.ownerAddress || '').trim();
    if (!isValidStellarAccountId(ownerAddress)) {
      throw new Error('Valid Stellar G... ownerAddress is required.');
    }

    const horizonUrl = (getStellarHorizonUrl('mainnet') || 'https://horizon.stellar.org').replace(
      /\/+$/,
      ''
    );
    const accRes = await this.fetchImpl(`${horizonUrl}/accounts/${ownerAddress}`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!accRes.ok) {
      throw new Error(
        `Stellar account ${shortCrossChainAddress(ownerAddress)} is not activated on Mainnet yet.`
      );
    }
    const accData = (await accRes.json()) as any;
    const seq = String(accData?.sequence || '0');
    const sourceAcc = new Account(ownerAddress, seq);

    const passphrase =
      getStellarNetworkPassphrase('mainnet') ||
      'Public Global Stellar Network ; September 2015';
    const isUsdc = swap.origin_symbol.toUpperCase() === 'USDC';
    const usdcIssuer =
      getStellarUsdcIssuer('mainnet') ||
      'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
    const asset = isUsdc ? new Asset('USDC', usdcIssuer) : Asset.native();

    // Format exact 7-decimal Stellar classic amount string
    const stroops = BigInt(swap.amount_in);
    const whole = stroops / 10_000_000n;
    const frac = (stroops % 10_000_000n).toString().padStart(7, '0');
    const stellarAmountStr = `${whole}.${frac}`;

    const memo = /^\d+$/.test(swap.deposit_memo)
      ? Memo.id(swap.deposit_memo)
      : Memo.text(swap.deposit_memo.slice(0, 28));

    const tx = new TransactionBuilder(sourceAcc, {
      fee: BASE_FEE,
      networkPassphrase: passphrase,
    })
      .addOperation(
        Operation.payment({
          destination: swap.deposit_address,
          asset,
          amount: stellarAmountStr,
        })
      )
      .addMemo(memo)
      .setTimeout(180)
      .build();

    return {
      transactionXdr: tx.toXDR(),
      networkPassphrase: passphrase,
      depositAddress: swap.deposit_address,
      depositMemo: swap.deposit_memo,
      amountFormatted: swap.amount_in_formatted,
      symbol: swap.origin_symbol,
    };
  }

  /**
   * Validates that a device-signed Classic Stellar transaction strictly targets a server-verified
   * active NEAR Intents `depositAddress` + `depositMemo` owned by the authenticated caller,
   * wraps it in a 0-gas Mainnet Fee-Bump transaction, submits to Horizon, and notifies 1Click.
   */
  async relayStellarDepositTx(params: {
    depositAddress: string;
    signedTransactionXdr: string;
    principalKey: string;
  }): Promise<{
    ok: true;
    txHash: string;
    explorerUrl: string;
    swapStatus: NearIntentsStatusResult;
  }> {
    const swap = await this.findSwapByDepositAddress(params.depositAddress);
    if (!swap || swap.principal_key !== params.principalKey) {
      throw new Error('Active NEAR Intents swap not found for your account.');
    }
    if (swap.origin_chain !== 'stellar' || !swap.deposit_memo) {
      throw new Error('Swap is not an active Stellar MEMO deposit.');
    }

    const passphrase =
      getStellarNetworkPassphrase('mainnet') ||
      'Public Global Stellar Network ; September 2015';
    const parsed = new Transaction(params.signedTransactionXdr, passphrase);

    // Strict anti-drain verification: exactly 1 Classic payment to the verified NEAR Intents depositAddress & memo
    if (!parsed.operations || parsed.operations.length !== 1) {
      throw new Error('NEAR Intents Stellar deposit must contain exactly 1 payment operation.');
    }
    const op = parsed.operations[0] as any;
    if (op?.type !== 'payment') {
      throw new Error(`Rejected non-payment Stellar operation "${op?.type}".`);
    }
    if (String(op.destination || '') !== swap.deposit_address) {
      throw new Error('Payment destination does not match verified NEAR Intents depositAddress.');
    }
    const txMemoVal =
      typeof parsed.memo?.value === 'string'
        ? parsed.memo.value
        : Buffer.isBuffer(parsed.memo?.value)
          ? parsed.memo.value.toString('utf8')
          : String(parsed.memo?.value ?? '');
    if (txMemoVal !== swap.deposit_memo) {
      throw new Error('Transaction memo does not match required NEAR Intents depositMemo.');
    }
    const innerFee = Number(parsed.fee || 0);
    const maxFeeBump = getStellarMaxFeeBumpStroops('mainnet');
    if (!Number.isFinite(innerFee) || innerFee <= 0 || innerFee > maxFeeBump) {
      throw new Error('Inner transaction fee exceeds Mainnet fee-bump ceiling.');
    }

    const relayerSecret = getStellarRelayerSecretKey('mainnet');
    if (!relayerSecret || !/^S[A-Z2-7]{55}$/.test(relayerSecret)) {
      throw new Error('Stellar Mainnet relayer is not configured.');
    }
    const relayer = Keypair.fromSecret(relayerSecret);
    const feeBumpTx = TransactionBuilder.buildFeeBumpTransaction(
      relayer.publicKey(),
      String(Math.min(Math.max(innerFee + 50_000, 100_000), maxFeeBump)),
      parsed,
      passphrase
    );
    feeBumpTx.sign(relayer);

    const horizonUrl = (getStellarHorizonUrl('mainnet') || 'https://horizon.stellar.org').replace(
      /\/+$/,
      ''
    );
    const form = new URLSearchParams({ tx: feeBumpTx.toXDR() });
    const submitRes = await this.fetchImpl(`${horizonUrl}/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      signal: AbortSignal.timeout(30_000),
    });
    const submitJson = (await submitRes.json().catch(() => ({}))) as any;
    if (!submitRes.ok || !submitJson?.hash) {
      const extras = submitJson?.extras?.result_codes
        ? JSON.stringify(submitJson.extras.result_codes)
        : submitJson?.detail || `HTTP ${submitRes.status}`;
      throw new Error(`Stellar Horizon rejected NEAR Intents deposit: ${extras}`);
    }

    const txHash = String(submitJson.hash);
    const explorerUrl = buildChainExplorerTxUrl('stellar', txHash);
    const submitted = await this.submitDepositTx({
      depositAddress: swap.deposit_address,
      txHash,
      memo: swap.deposit_memo,
    });

    return {
      ok: true,
      txHash,
      explorerUrl,
      swapStatus: submitted.status,
    };
  }

  /**
   * Plans an automatic Sui -> Stellar transfer via NEAR Intents 1Click:
   * 1. If the sender's Classic G... Stellar account ALREADY holds enough spendable XLM/USDC on Stellar,
   *    returns `direct_from_owner_g` with 0 Sui USDC spent and 0 bridging.
   * 2. Otherwise, when bridging from Sui USDC/SUI is needed and the recipient has a Classic Stellar `G...`
   *    address (any `@username` owner or raw `G...`), bridges DIRECTLY to the recipient's Stellar address
   *    in 1 single atomic NEAR Intents hop (never landing on the sender's address, zero sender activation
   *    reserve, zero browser-open Phase 2 wait!).
   * 3. Falls back to sender-vault Bridge -> Stellar SDEX Convert -> Deliver ONLY when the recipient cannot
   *    receive directly via 1Click (e.g. Stellar USDC to a recipient without a USDC trustline, or a C...-only contract).
   */
  async planStellarAutoBridgeFromSui(
    input: StellarAutoBridgePlanInput
  ): Promise<StellarAutoBridgePlanResult> {
    const senderLandingG =
      input.bridgeLandingAddressG && isValidStellarAccountId(input.bridgeLandingAddressG)
        ? input.bridgeLandingAddressG.trim()
        : null;
    const directRecipientG =
      input.finalRecipientClassicG && isValidStellarAccountId(input.finalRecipientClassicG)
        ? input.finalRecipientClassicG.trim()
        : isValidStellarAccountId(input.finalRecipientAddress)
          ? input.finalRecipientAddress.trim()
          : null;

    if (!senderLandingG && !directRecipientG) {
      return {
        kind: 'unavailable',
        reason: 'A valid Classic Stellar (G...) recipient or sender account is required for NEAR Intents bridge liquidity.',
      };
    }

    const horizonInfo = senderLandingG
      ? await this.inspectStellarAccountOnHorizon(senderLandingG)
      : {
          exists: false,
          nativeBalanceXlm: 0,
          spendableXlm: 0,
          hasUsdcTrustline: false,
          usdcBalance: 0,
          subentryCount: 0,
        };
    const depositNeededUi = Math.max(
      0,
      Number((input.transferAmountUi - Math.max(0, input.existingVaultBalance)).toFixed(7))
    );
    const initMaxTxXlm = Math.max(5, Math.ceil(input.transferAmountUi * 2));
    const initDailyCapXlm = Math.max(20, Math.ceil(input.transferAmountUi * 4));
    const needsVaultInit = !input.vaultExists;
    const needsTokenPolicyInit = input.symbol !== 'XLM' && !input.tokenPolicyExists;
    const depositNeededBaseUnits =
      depositNeededUi > 0 ? decimalToBaseUnits(depositNeededUi, input.decimals) : '0';

    // 1. Check whether user's Classic G... Stellar account ALREADY holds enough spendable funds
    //    (prevents double-bridging on retry or if user already funded their Stellar G... key).
    const requiredReserveXlm = 1 + (horizonInfo.subentryCount || 0) * 0.5 + 0.15;
    const spendableXlmOnG = horizonInfo.exists
      ? Math.max(0, Number((horizonInfo.nativeBalanceXlm - requiredReserveXlm).toFixed(7)))
      : 0;
    const spendableAssetOnG =
      input.symbol === 'XLM'
        ? spendableXlmOnG
        : horizonInfo.exists && horizonInfo.hasUsdcTrustline
          ? horizonInfo.usdcBalance
          : 0;

    const isOnPlatformRecipient = Boolean(input.finalRecipientHandle);
    const shortTarget = input.finalRecipientHandle || input.finalRecipientDisplay;

    if (
      !input.preferDirectBridgeFromOrigin &&
      senderLandingG &&
      input.vaultOwnerAddress &&
      input.vaultContractId &&
      ((depositNeededUi <= 1e-7 && input.vaultExists) ||
        (horizonInfo.exists && spendableAssetOnG + 1e-6 >= depositNeededUi))
    ) {
      return {
        kind: 'direct_from_owner_g',
        autoSetupPlan: {
          sourceAccountG: senderLandingG,
          vaultOwnerAddress: input.vaultOwnerAddress,
          needsVaultInit,
          needsTokenPolicyInit,
          depositAmountUi: depositNeededUi,
          depositAmountBaseUnits: depositNeededBaseUnits,
          initMaxTxXlm,
          initDailyCapXlm,
        },
        guidedReply: isOnPlatformRecipient
          ? `Sending ${input.transferAmountUi} ${input.symbol} to ${shortTarget} now…`
          : `External Stellar transfer of ${input.transferAmountUi} ${input.symbol} to ${shortTarget} requires approval — tap confirm on screen.`,
      };
    }

    // 1A. INTELLIGENT SHORTFALL COMPLEMENT CHECK:
    // If the user's Stellar AI Vault (or Classic G...) ALREADY holds part of this asset,
    // skip the full-amount direct-to-recipient bridge (1B) so Step 2 complements ONLY the shortfall
    // via NEAR Intents into the sender's Stellar AI Vault and sends the full amount via 0-gas ZK proof!
    const existingStellarTotal = Number(
      (Math.max(0, input.existingVaultBalance) + spendableAssetOnG).toFixed(7)
    );
    const shouldComplementExistingStellarBalance = Boolean(
      !input.preferDirectBridgeFromOrigin &&
        existingStellarTotal > 1e-6 &&
        existingStellarTotal + 1e-6 < input.transferAmountUi &&
        senderLandingG &&
        input.vaultOwnerAddress &&
        input.vaultContractId
    );

    // 1B. Check direct-to-recipient Stellar eligibility once (shared by Stellar alternate-asset
    //     swap via NEAR Intents AND Sui cross-chain bridge via NEAR Intents).
    let canDirectBridgeToRecipient = false;
    let recipientAccountExists = true;
    if (directRecipientG && !shouldComplementExistingStellarBalance) {
      const recipientHorizon = await this.inspectStellarAccountOnHorizon(directRecipientG);
      recipientAccountExists = recipientHorizon.exists;
      if (input.symbol === 'XLM') {
        if (!recipientHorizon.exists && input.transferAmountUi < 1) {
          return {
            kind: 'unavailable',
            reason: `Destination Stellar account ${shortTarget} is not activated on Stellar Mainnet yet — Stellar requires at least 1 XLM for the first transfer to activate a new account.`,
          };
        }
        canDirectBridgeToRecipient = true;
      } else if (input.symbol === 'USDC') {
        canDirectBridgeToRecipient = Boolean(
          recipientHorizon.exists && recipientHorizon.hasUsdcTrustline
        );
      }
    }

    // 1S. SMART STELLAR VAULT ALTERNATE-ASSET SWAP VIA NEAR INTENTS 1CLICK:
    // Before touching the user's Sui vault, check if their Stellar ZK Vault (C_vault) or Classic
    // G_owner account already holds the OTHER Stellar asset (USDC when sending XLM, or XLM when
    // sending USDC). If so, swap Stellar USDC -> XLM (or XLM -> USDC) via NEAR Intents 1Click
    // and deliver directly to the recipient (or into C_vault to complement partial Stellar balance)
    // with 0 Sui spent and 0 contract upgrade!
    const stellarAltNotes: string[] = [];
    if (!input.preferDirectBridgeFromOrigin && senderLandingG) {
      const otherSymbol: 'USDC' | 'XLM' = input.symbol === 'XLM' ? 'USDC' : 'XLM';
      const ownerOtherSpendable =
        otherSymbol === 'USDC'
          ? horizonInfo.exists && horizonInfo.hasUsdcTrustline
            ? horizonInfo.usdcBalance
            : 0
          : spendableXlmOnG;
      const rawVaultOther = Math.max(0, Number(input.existingVaultOtherAssetBalance || 0));
      const rawVaultXlm =
        input.symbol === 'XLM' ? Math.max(0, input.existingVaultBalance) : rawVaultOther;
      const otherPolicy = input.otherAssetTokenPolicy || null;

      let usableVaultOther = rawVaultOther;
      let altNeedsUsdcTrustlineFirst = false;
      let altUsdcTrustlineXlmTopUpBaseUnits: string | undefined;
      let altNeedsTokenPolicyInit = false;
      let altNeedsBridgeHopperActivation = false;
      let altNeedsVaultInit = false;

      if (usableVaultOther > 1e-6) {
        if (!input.vaultContractId || !input.vaultOwnerAddress) {
          usableVaultOther = 0;
        } else if (otherPolicy?.paused) {
          usableVaultOther = 0;
          stellarAltNotes.push(`Stellar vault ${otherSymbol} policy is paused`);
        } else {
          if (!input.vaultExists) {
            altNeedsVaultInit = true;
          }
          if (otherSymbol === 'USDC') {
            // Check USDC spending policy on C_vault
            if (input.vaultExists && otherPolicy && !otherPolicy.exists) {
              if (input.vaultOwnerAddress === senderLandingG) {
                altNeedsTokenPolicyInit = true;
              } else {
                usableVaultOther = 0;
                stellarAltNotes.push(
                  'Stellar Passkey vault holds USDC but needs a USDC spending policy enabled once in Settings'
                );
              }
            }
            if (usableVaultOther > 1e-6 && otherPolicy?.exists) {
              usableVaultOther = Math.max(
                0,
                Math.min(usableVaultOther, otherPolicy.maxTx, otherPolicy.remainingDaily)
              );
            }
            // Check Classic G_owner USDC trustline capability (required for SAC transfer C_vault -> G_owner)
            if (usableVaultOther > 1e-6) {
              if (horizonInfo.exists && horizonInfo.hasUsdcTrustline) {
                altNeedsUsdcTrustlineFirst = false;
              } else if (horizonInfo.exists) {
                const reserveAfterTrustline = 1 + (horizonInfo.subentryCount + 1) * 0.5 + 0.05;
                if (horizonInfo.nativeBalanceXlm + 1e-6 >= reserveAfterTrustline) {
                  altNeedsUsdcTrustlineFirst = true;
                } else {
                  const xlmTopUpNeeded = Number(
                    (reserveAfterTrustline - horizonInfo.nativeBalanceXlm + 0.05).toFixed(4)
                  );
                  if (input.vaultExists && rawVaultXlm + 1e-6 >= xlmTopUpNeeded) {
                    altNeedsUsdcTrustlineFirst = true;
                    altUsdcTrustlineXlmTopUpBaseUnits = decimalToBaseUnits(xlmTopUpNeeded, 7);
                  } else {
                    usableVaultOther = 0;
                    stellarAltNotes.push(
                      `Stellar vault holds ${rawVaultOther.toFixed(2)} USDC, but Classic Stellar account needs ~${xlmTopUpNeeded.toFixed(2)} XLM reserve to add the USDC trustline`
                    );
                  }
                }
              } else if (
                input.vaultExists &&
                rawVaultXlm >= 1.7 &&
                !isStellarMainnetAccountActivationSponsored()
              ) {
                altNeedsBridgeHopperActivation = true;
                altNeedsUsdcTrustlineFirst = true;
                altUsdcTrustlineXlmTopUpBaseUnits = decimalToBaseUnits(0.6, 7);
              } else if (isStellarMainnetAccountActivationSponsored() && input.vaultExists && rawVaultXlm >= 0.6) {
                altNeedsBridgeHopperActivation = true;
                altNeedsUsdcTrustlineFirst = true;
                altUsdcTrustlineXlmTopUpBaseUnits = decimalToBaseUnits(0.6, 7);
              } else {
                usableVaultOther = 0;
                stellarAltNotes.push(
                  `Stellar vault holds ${rawVaultOther.toFixed(2)} USDC, but Classic Stellar hopper account is not activated yet`
                );
              }
            }
          } else {
            // otherSymbol === 'XLM'
            if (otherPolicy?.exists) {
              usableVaultOther = Math.max(
                0,
                Math.min(usableVaultOther, otherPolicy.maxTx, otherPolicy.remainingDaily)
              );
            }
            if (!horizonInfo.exists) {
              if (!isStellarMainnetAccountActivationSponsored()) {
                if (rawVaultOther >= 1.5) {
                  altNeedsBridgeHopperActivation = true;
                  usableVaultOther = Math.max(0, Number((usableVaultOther - 1.05).toFixed(7)));
                } else {
                  usableVaultOther = 0;
                  stellarAltNotes.push(
                    `Stellar vault holds ${rawVaultOther.toFixed(4)} XLM (< 1.5 XLM needed for hopper activation)`
                  );
                }
              } else {
                altNeedsBridgeHopperActivation = true;
              }
            }
          }
        }
      }

      const totalUsableOtherOnStellar = Number((ownerOtherSpendable + usableVaultOther).toFixed(7));

      const applyStellarFundingDirectives = (liveQuote: NearIntentsQuoteResult) => {
        if (liveQuote.fundingPlan && liveQuote.fundingPlan.rail === 'stellar_memo_payment') {
          if (input.vaultOwnerAddress) {
            liveQuote.fundingPlan.vaultOwnerAddress = input.vaultOwnerAddress;
          }
          if (input.vaultContractId) {
            liveQuote.fundingPlan.vaultContractId = input.vaultContractId;
          }
          if (liveQuote.fundingPlan.needsVaultWithdrawFirst) {
            if (altNeedsUsdcTrustlineFirst) {
              liveQuote.fundingPlan.needsUsdcTrustlineFirst = true;
            }
            if (altUsdcTrustlineXlmTopUpBaseUnits) {
              liveQuote.fundingPlan.usdcTrustlineXlmTopUpBaseUnits =
                altUsdcTrustlineXlmTopUpBaseUnits;
            }
            if (altNeedsTokenPolicyInit) {
              liveQuote.fundingPlan.needsTokenPolicyInit = true;
            }
            if (altNeedsBridgeHopperActivation) {
              liveQuote.fundingPlan.needsBridgeHopperActivation = true;
            }
            if (altNeedsVaultInit) {
              const neededInUi = Math.max(1, Number(liveQuote.amountInFormatted || 0));
              liveQuote.fundingPlan.needsVaultInit = true;
              liveQuote.fundingPlan.initMaxTxXlm = Math.max(10, Math.ceil(neededInUi * 3));
              liveQuote.fundingPlan.initDailyCapXlm = Math.max(50, Math.ceil(neededInUi * 6));
            }
          }
        }
      };

      if (totalUsableOtherOnStellar > 1e-6) {
        // 1S-A: Direct 1-Hop Stellar USDC <-> XLM Swap & Deliver straight to recipient via NEAR Intents 1Click!
        if (canDirectBridgeToRecipient && directRecipientG) {
          let chosenAltSwap: {
            swapType: 'EXACT_OUTPUT' | 'EXACT_INPUT';
            amount: number;
          } | null = null;

          try {
            const dryQuote = await this.requestQuote({
              originAsset: otherSymbol,
              originChain: 'stellar',
              destinationAsset: input.symbol,
              destinationChain: 'stellar',
              amount: input.transferAmountUi,
              swapType: 'EXACT_OUTPUT',
              slippageBps: input.slippageBps ?? 100,
              dry: true,
              recipient: directRecipientG,
              refundTo: senderLandingG,
              principalKey: input.principalKey,
              user: input.user || null,
              suiVaultId: input.suiVaultId,
              stellarOwnerAddress: input.vaultOwnerAddress || senderLandingG,
              stellarVaultContractId: input.vaultContractId || null,
              allowIntentsRefundOnMissingStellarTrustline: altNeedsUsdcTrustlineFirst,
            });
            const neededIn = Number(dryQuote.amountInFormatted);
            if (
              Number.isFinite(neededIn) &&
              neededIn > 0 &&
              totalUsableOtherOnStellar + 1e-7 >= neededIn
            ) {
              chosenAltSwap = { swapType: 'EXACT_OUTPUT', amount: input.transferAmountUi };
            } else {
              stellarAltNotes.push(
                `Stellar ${otherSymbol}: needs ~${dryQuote.amountInFormatted} ${otherSymbol} (have ${totalUsableOtherOnStellar.toFixed(4)})`
              );
            }
          } catch (err) {
            stellarAltNotes.push(
              `Stellar ${otherSymbol}: ${err instanceof Error ? err.message : String(err)}`
            );
          }

          // Dollar-denominated convenience fallback: if user asked for "$1 USDC worth of XLM" and
          // holds literally 1.00 USDC on Stellar (just shy of EXACT_OUTPUT's ~1.025 USDC solver fee),
          // quote EXACT_INPUT 1.00 USDC -> XLM so the send succeeds cleanly from their Stellar vault!
          if (
            !chosenAltSwap &&
            otherSymbol === 'USDC' &&
            typeof input.amountUsd === 'number' &&
            Number.isFinite(input.amountUsd) &&
            input.amountUsd > 0 &&
            totalUsableOtherOnStellar + 1e-6 >= input.amountUsd
          ) {
            try {
              const exactInAmount = Number(
                Math.min(input.amountUsd, totalUsableOtherOnStellar).toFixed(7)
              );
              const dryIn = await this.requestQuote({
                originAsset: 'USDC',
                originChain: 'stellar',
                destinationAsset: input.symbol,
                destinationChain: 'stellar',
                amount: exactInAmount,
                swapType: 'EXACT_INPUT',
                slippageBps: input.slippageBps ?? 100,
                dry: true,
                recipient: directRecipientG,
                refundTo: senderLandingG,
                principalKey: input.principalKey,
                user: input.user || null,
                suiVaultId: input.suiVaultId,
                stellarOwnerAddress: input.vaultOwnerAddress || senderLandingG,
                stellarVaultContractId: input.vaultContractId || null,
                allowIntentsRefundOnMissingStellarTrustline: altNeedsUsdcTrustlineFirst,
              });
              const outUi = Number(dryIn.minAmountOutFormatted || dryIn.amountOutFormatted);
              if (
                Number.isFinite(outUi) &&
                outUi > 0 &&
                (input.symbol !== 'XLM' || recipientAccountExists || outUi >= 1)
              ) {
                chosenAltSwap = { swapType: 'EXACT_INPUT', amount: exactInAmount };
              }
            } catch {
              // Fall through cleanly to Sui vault check
            }
          }

          if (chosenAltSwap) {
            const liveQuote = await this.requestQuote({
              originAsset: otherSymbol,
              originChain: 'stellar',
              destinationAsset: input.symbol,
              destinationChain: 'stellar',
              amount: chosenAltSwap.amount,
              swapType: chosenAltSwap.swapType,
              slippageBps: input.slippageBps ?? 100,
              dry: false,
              recipient: directRecipientG,
              refundTo: senderLandingG,
              principalKey: input.principalKey,
              user: input.user || null,
              suiVaultId: input.suiVaultId,
              stellarOwnerAddress: input.vaultOwnerAddress || senderLandingG,
              stellarVaultContractId: input.vaultContractId || null,
              allowIntentsRefundOnMissingStellarTrustline: altNeedsUsdcTrustlineFirst,
            });
            applyStellarFundingDirectives(liveQuote);

            const directRecipientDisplay = input.finalRecipientHandle
              ? `${input.finalRecipientHandle} (${shortCrossChainAddress(directRecipientG)})`
              : input.finalRecipientDisplay;

            const pendingNearIntentsSwap = {
              swapId: liveQuote.swapId,
              correlationId: liveQuote.correlationId,
              swapType: chosenAltSwap.swapType,
              autoExecute: isOnPlatformRecipient,
              isExternalRecipient: !isOnPlatformRecipient,
              originChain: normalizeNearIntentsChain(liveQuote.originToken.blockchain),
              originSymbol: liveQuote.originToken.symbol,
              originDecimals: liveQuote.originToken.decimals,
              originAssetId: liveQuote.originToken.assetId,
              amountIn: liveQuote.amountIn,
              amountInFormatted: liveQuote.amountInFormatted,
              amountInUsd: liveQuote.amountInUsd,
              destinationChain: normalizeNearIntentsChain(liveQuote.destinationToken.blockchain),
              destinationSymbol: liveQuote.destinationToken.symbol,
              destinationDecimals: liveQuote.destinationToken.decimals,
              destinationAssetId: liveQuote.destinationToken.assetId,
              amountOut: liveQuote.amountOut,
              amountOutFormatted: liveQuote.amountOutFormatted,
              amountOutUsd: liveQuote.amountOutUsd,
              minAmountOutFormatted: liveQuote.minAmountOutFormatted,
              slippageBps: liveQuote.slippageBps,
              timeEstimateSec: liveQuote.timeEstimateSec,
              depositMode: liveQuote.depositMode,
              depositAddress: liveQuote.depositAddress,
              depositMemo: liveQuote.depositMemo,
              deadline: liveQuote.deadline,
              recipientAddress: directRecipientG,
              recipientHandle: input.finalRecipientHandle || null,
              recipientDisplay: directRecipientDisplay,
              refundTo: liveQuote.refundTo,
              warnings: liveQuote.warnings,
              fundingPlan: liveQuote.fundingPlan,
              explorerIntentsUrl: liveQuote.explorerIntentsUrl,
            };

            const deliveredDisplay =
              chosenAltSwap.swapType === 'EXACT_INPUT'
                ? `~${liveQuote.amountOutFormatted}`
                : String(input.transferAmountUi);
            const guidedReply = isOnPlatformRecipient
              ? `Swapping ${liveQuote.amountInFormatted} ${otherSymbol} from your Stellar vault → ${deliveredDisplay} ${input.symbol} directly to ${shortTarget} via NEAR Intents…`
              : `External Stellar transfer of ${deliveredDisplay} ${input.symbol} to ${directRecipientDisplay} (swapping ${liveQuote.amountInFormatted} ${otherSymbol} from your Stellar vault via NEAR Intents · 0 gas) requires confirmation — tap Sign & Swap + Send on screen.`;

            return {
              kind: 'near_intents_auto_bridge',
              quote: liveQuote,
              postBridgeStellarSend: null,
              pendingNearIntentsSwap,
              guidedReply,
            };
          }
        }

        // 1S-B: Shortfall Complement OR Vault-Routed Send (e.g. partial XLM already in Stellar vault
        //       + Stellar USDC covering the shortfall, or C... contract destination) via NEAR Intents!
        const canLandAltIntoOwnStellarG =
          Boolean(input.vaultOwnerAddress && input.vaultContractId) &&
          (input.symbol === 'XLM' || (horizonInfo.exists && horizonInfo.hasUsdcTrustline));
        if (!canDirectBridgeToRecipient && canLandAltIntoOwnStellarG && input.vaultOwnerAddress && input.vaultContractId) {
          const shortfallOutUi =
            input.symbol === 'XLM'
              ? Number((Math.max(0.1, depositNeededUi - spendableXlmOnG) + 0.05).toFixed(4))
              : Number((Math.max(0.05, depositNeededUi - horizonInfo.usdcBalance) + 0.01).toFixed(4));
          try {
            const dryComp = await this.requestQuote({
              originAsset: otherSymbol,
              originChain: 'stellar',
              destinationAsset: input.symbol,
              destinationChain: 'stellar',
              amount: shortfallOutUi,
              swapType: 'EXACT_OUTPUT',
              slippageBps: input.slippageBps ?? 100,
              dry: true,
              recipient: senderLandingG,
              refundTo: senderLandingG,
              principalKey: input.principalKey,
              user: input.user || null,
              suiVaultId: input.suiVaultId,
              stellarOwnerAddress: input.vaultOwnerAddress,
              stellarVaultContractId: input.vaultContractId,
              allowIntentsRefundOnMissingStellarTrustline: altNeedsUsdcTrustlineFirst,
            });
            const neededIn = Number(dryComp.amountInFormatted);
            if (
              Number.isFinite(neededIn) &&
              neededIn > 0 &&
              totalUsableOtherOnStellar + 1e-7 >= neededIn
            ) {
              const liveQuote = await this.requestQuote({
                originAsset: otherSymbol,
                originChain: 'stellar',
                destinationAsset: input.symbol,
                destinationChain: 'stellar',
                amount: shortfallOutUi,
                swapType: 'EXACT_OUTPUT',
                slippageBps: input.slippageBps ?? 100,
                dry: false,
                recipient: senderLandingG,
                refundTo: senderLandingG,
                principalKey: input.principalKey,
                user: input.user || null,
                suiVaultId: input.suiVaultId,
                stellarOwnerAddress: input.vaultOwnerAddress,
                stellarVaultContractId: input.vaultContractId,
                allowIntentsRefundOnMissingStellarTrustline: altNeedsUsdcTrustlineFirst,
              });
              applyStellarFundingDirectives(liveQuote);

              const transferAmountBaseUnits = decimalToBaseUnits(
                input.transferAmountUi,
                input.decimals
              );
              const postBridgeStellarSend: NearIntentsPostBridgeStellarSend = {
                network: 'mainnet',
                vaultOwnerAddress: input.vaultOwnerAddress,
                bridgeLandingAddressG: senderLandingG,
                vaultContractId: input.vaultContractId,
                vaultVersion: 'v2',
                needsAccountActivation: false,
                activationReserveXlm: 0,
                needsVaultInit,
                needsTokenPolicyInit,
                initMaxTxXlm,
                initDailyCapXlm,
                tokenContractId: input.tokenContractId,
                symbol: input.symbol,
                decimals: input.decimals,
                depositToVaultAmountUi: depositNeededUi,
                depositToVaultAmountBaseUnits: depositNeededBaseUnits,
                transferAmountUi: input.transferAmountUi,
                transferAmountBaseUnits,
                finalRecipientAddress: input.finalRecipientAddress,
                ...(input.finalRecipientHandle
                  ? { finalRecipientHandle: input.finalRecipientHandle }
                  : {}),
                ...(input.finalRecipientDomain
                  ? { finalRecipientDomain: input.finalRecipientDomain }
                  : {}),
                finalRecipientDisplay: input.finalRecipientDisplay,
                explorerVaultUrl: input.explorerVaultUrl || null,
              };

              const pendingNearIntentsSwap = {
                swapId: liveQuote.swapId,
                correlationId: liveQuote.correlationId,
                swapType: 'EXACT_OUTPUT' as const,
                autoExecute: isOnPlatformRecipient,
                isExternalRecipient: !isOnPlatformRecipient,
                originChain: normalizeNearIntentsChain(liveQuote.originToken.blockchain),
                originSymbol: liveQuote.originToken.symbol,
                originDecimals: liveQuote.originToken.decimals,
                originAssetId: liveQuote.originToken.assetId,
                amountIn: liveQuote.amountIn,
                amountInFormatted: liveQuote.amountInFormatted,
                amountInUsd: liveQuote.amountInUsd,
                destinationChain: normalizeNearIntentsChain(liveQuote.destinationToken.blockchain),
                destinationSymbol: liveQuote.destinationToken.symbol,
                destinationDecimals: liveQuote.destinationToken.decimals,
                destinationAssetId: liveQuote.destinationToken.assetId,
                amountOut: liveQuote.amountOut,
                amountOutFormatted: liveQuote.amountOutFormatted,
                amountOutUsd: liveQuote.amountOutUsd,
                minAmountOutFormatted: liveQuote.minAmountOutFormatted,
                slippageBps: liveQuote.slippageBps,
                timeEstimateSec: liveQuote.timeEstimateSec,
                depositMode: liveQuote.depositMode,
                depositAddress: liveQuote.depositAddress,
                depositMemo: liveQuote.depositMemo,
                deadline: liveQuote.deadline,
                recipientAddress: liveQuote.recipientAddress,
                recipientHandle: input.finalRecipientHandle || null,
                recipientDisplay: `${input.finalRecipientDisplay} (via your Stellar ZK Vault)`,
                refundTo: liveQuote.refundTo,
                warnings: liveQuote.warnings,
                fundingPlan: liveQuote.fundingPlan,
                explorerIntentsUrl: liveQuote.explorerIntentsUrl,
                postBridgeStellarSend,
              };

              const guidedReply = isOnPlatformRecipient
                ? existingStellarTotal > 1e-6
                  ? `Sending ${input.transferAmountUi} ${input.symbol} to ${shortTarget} now — complementing your ${Number(existingStellarTotal.toFixed(4))} ${input.symbol} by swapping ${liveQuote.amountInFormatted} ${otherSymbol} → ${liveQuote.amountOutFormatted} ${input.symbol} from your Stellar vault via NEAR Intents…`
                  : `Sending ${input.transferAmountUi} ${input.symbol} to ${shortTarget} now — swapping ${liveQuote.amountInFormatted} ${otherSymbol} from your Stellar vault via NEAR Intents…`
                : `External Stellar transfer of ${input.transferAmountUi} ${input.symbol} to ${input.finalRecipientDisplay} (swapping ${liveQuote.amountInFormatted} ${otherSymbol} from your Stellar vault via NEAR Intents · 0 gas) requires confirmation — tap Sign & Swap + Send on screen.`;

              return {
                kind: 'near_intents_auto_bridge',
                quote: liveQuote,
                postBridgeStellarSend,
                pendingNearIntentsSwap,
                guidedReply,
              };
            }
            stellarAltNotes.push(
              `Stellar ${otherSymbol}: needs ~${dryComp.amountInFormatted} ${otherSymbol} for shortfall (have ${totalUsableOtherOnStellar.toFixed(4)})`
            );
          } catch (err) {
            stellarAltNotes.push(
              `Stellar ${otherSymbol}: ${err instanceof Error ? err.message : String(err)}`
            );
          }
        }
      }
    }

    const hasValidSuiVault = /^0x[0-9a-fA-F]{16,64}$/.test(String(input.suiVaultId || '').trim());
    if (!hasValidSuiVault) {
      return {
        kind: 'unavailable',
        reason:
          stellarAltNotes.length > 0
            ? `Could not fund ${input.transferAmountUi} ${input.symbol} from your Stellar vault (${stellarAltNotes.join('; ')}) and no Sui Mainnet vault is linked for fallback bridging.`
            : `Your Stellar ZK Vault does not hold enough ${input.symbol} (or USDC to swap), and no Sui Mainnet vault is linked for cross-chain bridging.`,
      };
    }

    const rawCandidates: Array<{ symbol: 'USDC' | 'SUI'; balance: number }> =
      input.preferredOriginAsset === 'SUI'
        ? [
            { symbol: 'SUI', balance: input.suiNativeBalance },
            { symbol: 'USDC', balance: input.suiUsdcBalance },
          ]
        : [
            { symbol: 'USDC', balance: input.suiUsdcBalance },
            { symbol: 'SUI', balance: input.suiNativeBalance },
          ];
    const fundedCandidates = rawCandidates.filter((c) => Number.isFinite(c.balance) && c.balance > 0);
    const hasSuiOtherTokens = Boolean(input.suiOtherTokens && input.suiOtherTokens.length > 0);

    if (canDirectBridgeToRecipient && directRecipientG) {
      if (fundedCandidates.length === 0 && !hasSuiOtherTokens) {
        const altSuffix = stellarAltNotes.length > 0 ? ` (${stellarAltNotes.join('; ')})` : '';
        return {
          kind: 'unavailable',
          reason: `You need ${input.transferAmountUi} ${input.symbol} on Stellar${altSuffix} and your Sui Mainnet vault currently has 0 USDC and 0 SUI available to bridge via NEAR Intents.`,
        };
      }

      let directChosen: {
        symbol: 'USDC' | 'SUI';
        dryQuote: NearIntentsQuoteResult;
        atomicTopUp?: SuiAtomicTopUpPlan | null;
      } | null = null;
      const directShortfalls: string[] = [];
      const allSuiVaultHoldings: SuiVaultHoldingCandidate[] = [
        ...(input.suiUsdcBalance > 0
          ? [
              {
                symbol: 'USDC',
                coinType: SUI_USDC_MAINNET_TYPE,
                decimals: 6,
                balanceRaw: BigInt(decimalToBaseUnits(input.suiUsdcBalance, 6)),
                balanceHuman: input.suiUsdcBalance,
              },
            ]
          : []),
        ...(input.suiNativeBalance > 0
          ? [
              {
                symbol: 'SUI',
                coinType: SUI_NATIVE_COIN_TYPE,
                decimals: 9,
                balanceRaw: BigInt(decimalToBaseUnits(input.suiNativeBalance, 9)),
                balanceHuman: input.suiNativeBalance,
              },
            ]
          : []),
        ...(input.suiOtherTokens || []),
      ];

      for (const cand of fundedCandidates) {
        try {
          const dryQuote = await this.requestQuote({
            originAsset: cand.symbol,
            originChain: 'sui',
            destinationAsset: input.symbol,
            destinationChain: 'stellar',
            amount: input.transferAmountUi,
            swapType: 'EXACT_OUTPUT',
            slippageBps: input.slippageBps ?? 100,
            dry: true,
            recipient: directRecipientG,
            refundTo: input.suiVaultId,
            principalKey: input.principalKey,
            user: input.user || null,
            suiVaultId: input.suiVaultId,
          });
          const neededIn = Number(dryQuote.amountInFormatted);
          if (Number.isFinite(neededIn) && neededIn > 0 && cand.balance + 1e-7 >= neededIn) {
            directChosen = { symbol: cand.symbol, dryQuote };
            break;
          }
          directShortfalls.push(
            `${cand.symbol}: needs ~${dryQuote.amountInFormatted} ${cand.symbol} (have ${cand.balance.toFixed(4)})`
          );
        } catch (err) {
          directShortfalls.push(
            `${cand.symbol}: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }

      // Single-PTB atomic Sui liquidity fallback: if neither USDC nor SUI alone covered the
      // direct Stellar bridge, check whether LOFI / USDC / SUI / other held Sui vault tokens
      // can top up SUI or USDC inside ONE atomic Sui PTB and fund NEAR Intents directly!
      if (!directChosen && allSuiVaultHoldings.length > 0) {
        const bridgeOriginsToTry: Array<{ symbol: 'USDC' | 'SUI'; coinType: string; decimals: number; existing: number }> =
          input.preferredOriginAsset === 'SUI'
            ? [
                { symbol: 'SUI', coinType: SUI_NATIVE_COIN_TYPE, decimals: 9, existing: input.suiNativeBalance },
                { symbol: 'USDC', coinType: SUI_USDC_MAINNET_TYPE, decimals: 6, existing: input.suiUsdcBalance },
              ]
            : [
                { symbol: 'USDC', coinType: SUI_USDC_MAINNET_TYPE, decimals: 6, existing: input.suiUsdcBalance },
                { symbol: 'SUI', coinType: SUI_NATIVE_COIN_TYPE, decimals: 9, existing: input.suiNativeBalance },
              ];
        for (const orig of bridgeOriginsToTry) {
          try {
            const dryQuote = await this.requestQuote({
              originAsset: orig.symbol,
              originChain: 'sui',
              destinationAsset: input.symbol,
              destinationChain: 'stellar',
              amount: input.transferAmountUi,
              swapType: 'EXACT_OUTPUT',
              slippageBps: input.slippageBps ?? 100,
              dry: true,
              recipient: directRecipientG,
              refundTo: input.suiVaultId,
              principalKey: input.principalKey,
              user: input.user || null,
              suiVaultId: input.suiVaultId,
            });
            const reqRaw = BigInt(dryQuote.amountIn || decimalToBaseUnits(dryQuote.amountInFormatted, orig.decimals));
            const existingRaw = BigInt(decimalToBaseUnits(Math.max(0, orig.existing), orig.decimals));
            const topUpPlan = await planSuiVaultShortfallTopUp({
              targetSymbol: orig.symbol,
              targetCoinType: orig.coinType,
              targetDecimals: orig.decimals,
              requiredTargetRaw: reqRaw,
              existingTargetRaw: existingRaw,
              vaultHoldings: allSuiVaultHoldings,
              preferredFundingAsset: input.preferredFundingAsset || null,
              slippageBps: Math.max(input.slippageBps ?? 150, 150),
              spotQuoteFn: this.suiSpotQuoteFn,
            });
            if (topUpPlan) {
              directChosen = { symbol: orig.symbol, dryQuote, atomicTopUp: topUpPlan };
              break;
            }
          } catch {
            // Try next bridge origin candidate
          }
        }
      }

      if (directChosen) {
        const liveQuote = await this.requestQuote({
          originAsset: directChosen.symbol,
          originChain: 'sui',
          destinationAsset: input.symbol,
          destinationChain: 'stellar',
          amount: input.transferAmountUi,
          swapType: 'EXACT_OUTPUT',
          slippageBps: input.slippageBps ?? 100,
          dry: false,
          recipient: directRecipientG,
          refundTo: input.suiVaultId,
          principalKey: input.principalKey,
          user: input.user || null,
          suiVaultId: input.suiVaultId,
          preferredFundingAsset: input.preferredFundingAsset || null,
          ...(directChosen.atomicTopUp
            ? { prePlannedSuiAtomicTopUp: directChosen.atomicTopUp }
            : {}),
        });

        const directRecipientDisplay = input.finalRecipientHandle
          ? `${input.finalRecipientHandle} (${shortCrossChainAddress(directRecipientG)})`
          : input.finalRecipientDisplay;

        const pendingNearIntentsSwap = {
          swapId: liveQuote.swapId,
          correlationId: liveQuote.correlationId,
          swapType: 'EXACT_OUTPUT' as const,
          autoExecute: isOnPlatformRecipient,
          isExternalRecipient: !isOnPlatformRecipient,
          originChain: normalizeNearIntentsChain(liveQuote.originToken.blockchain),
          originSymbol: liveQuote.originToken.symbol,
          originDecimals: liveQuote.originToken.decimals,
          originAssetId: liveQuote.originToken.assetId,
          amountIn: liveQuote.amountIn,
          amountInFormatted: liveQuote.amountInFormatted,
          amountInUsd: liveQuote.amountInUsd,
          destinationChain: normalizeNearIntentsChain(liveQuote.destinationToken.blockchain),
          destinationSymbol: liveQuote.destinationToken.symbol,
          destinationDecimals: liveQuote.destinationToken.decimals,
          destinationAssetId: liveQuote.destinationToken.assetId,
          amountOut: liveQuote.amountOut,
          amountOutFormatted: liveQuote.amountOutFormatted,
          amountOutUsd: liveQuote.amountOutUsd,
          minAmountOutFormatted: liveQuote.minAmountOutFormatted,
          slippageBps: liveQuote.slippageBps,
          timeEstimateSec: liveQuote.timeEstimateSec,
          depositMode: liveQuote.depositMode,
          depositAddress: liveQuote.depositAddress,
          depositMemo: liveQuote.depositMemo,
          deadline: liveQuote.deadline,
          recipientAddress: directRecipientG,
          recipientHandle: input.finalRecipientHandle || null,
          recipientDisplay: directRecipientDisplay,
          refundTo: liveQuote.refundTo,
          warnings: liveQuote.warnings,
          fundingPlan: liveQuote.fundingPlan,
          explorerIntentsUrl: liveQuote.explorerIntentsUrl,
        };

        const topUpNote = directChosen.atomicTopUp
          ? ` (swapping ~${directChosen.atomicTopUp.fundingAmountUi} ${directChosen.atomicTopUp.fundingSymbol} → ${directChosen.symbol} in 1 atomic Sui PTB)`
          : '';
        const guidedReply = isOnPlatformRecipient
          ? `Sending ${input.transferAmountUi} ${input.symbol} directly to ${shortTarget} from your Sui ${directChosen.symbol}${topUpNote} via NEAR Intents…`
          : `External Stellar transfer of ${input.transferAmountUi} ${input.symbol} directly to ${directRecipientDisplay}${topUpNote} requires Passkey approval — tap Authorize on screen.`;

        return {
          kind: 'near_intents_auto_bridge',
          quote: liveQuote,
          postBridgeStellarSend: null,
          pendingNearIntentsSwap,
          guidedReply,
        };
      }

      if (input.symbol === 'XLM' || !senderLandingG) {
        const altPart = stellarAltNotes.length > 0 ? stellarAltNotes.join('; ') : '';
        const suiPart =
          directShortfalls.length > 1
            ? `Sui vault needs either ${directShortfalls.join(' or ')}`
            : directShortfalls[0] || '';
        const notes = [altPart, suiPart].filter(Boolean);
        return {
          kind: 'unavailable',
          reason: `Could not fund ${input.transferAmountUi} ${input.symbol} from your Stellar or Sui Mainnet vaults via NEAR Intents (${notes.join('; ')}).`,
        };
      }
    }

    if (!senderLandingG || !input.vaultOwnerAddress || !input.vaultContractId) {
      return {
        kind: 'unavailable',
        reason: `Could not bridge ${input.transferAmountUi} ${input.symbol} to ${shortTarget} directly on Stellar Mainnet.`,
      };
    }

    // 2. Fallback ONLY when direct-to-recipient isn't possible (e.g. Stellar USDC to a recipient
    //    without a USDC trustline or a C...-only contract): bridge XLM to sender G..., SDEX convert -> vault deliver.
    let activationReserveXlm = 0;
    let bridgeDestSymbol: 'XLM' | 'USDC' = input.symbol;
    let bridgeAmountOutUi = 0;
    let convertFromXlmOnSdex: StellarSdexXlmToUsdcPlan | null = null;

    if (input.symbol === 'XLM') {
      if (!horizonInfo.exists) {
        activationReserveXlm = 1.15;
        bridgeAmountOutUi = Number(
          Math.max(1.5, activationReserveXlm + depositNeededUi).toFixed(4)
        );
      } else {
        const shortfallXlm = Math.max(0, depositNeededUi - spendableXlmOnG);
        bridgeAmountOutUi = Number((shortfallXlm + 0.05).toFixed(4));
      }
    } else if (horizonInfo.exists && horizonInfo.hasUsdcTrustline) {
      const shortfallUsdc = Math.max(0, depositNeededUi - horizonInfo.usdcBalance);
      bridgeAmountOutUi = Number((shortfallUsdc + 0.01).toFixed(4));
    } else {
      bridgeDestSymbol = 'XLM';
      const estimatedSendXlm = await this.estimateStellarSdexXlmForUsdc(depositNeededUi);
      if (!estimatedSendXlm || estimatedSendXlm <= 0) {
        return {
          kind: 'unavailable',
          reason: `Could not estimate live Stellar SDEX conversion rate for ${depositNeededUi} USDC right now.`,
        };
      }
      const maxSendXlm = Number((estimatedSendXlm * 1.08).toFixed(4));
      const subentriesAfter = (horizonInfo.exists ? horizonInfo.subentryCount : 0) + 1;
      const reserveAfterTrustline = 1 + subentriesAfter * 0.5 + 0.15;
      const spendableXlmAfterTrustline = horizonInfo.exists
        ? Math.max(0, Number((horizonInfo.nativeBalanceXlm - reserveAfterTrustline).toFixed(7)))
        : 0;

      convertFromXlmOnSdex = {
        destSymbol: 'USDC',
        destAmountUi: depositNeededUi,
        needsTrustline: !horizonInfo.hasUsdcTrustline,
        estimatedSendXlm,
        maxSendXlm,
      };

      if (horizonInfo.exists && spendableXlmAfterTrustline + 1e-6 >= maxSendXlm) {
        return {
          kind: 'direct_from_owner_g',
          autoSetupPlan: {
            sourceAccountG: senderLandingG,
            vaultOwnerAddress: input.vaultOwnerAddress,
            needsVaultInit,
            needsTokenPolicyInit,
            depositAmountUi: depositNeededUi,
            depositAmountBaseUnits: depositNeededBaseUnits,
            initMaxTxXlm,
            initDailyCapXlm,
            convertFromXlmOnSdex,
          },
          guidedReply: isOnPlatformRecipient
            ? `Sending ${input.transferAmountUi} ${input.symbol} to ${shortTarget} now…`
            : `External Stellar transfer of ${input.transferAmountUi} ${input.symbol} to ${shortTarget} requires approval — tap confirm on screen.`,
        };
      }

      if (!horizonInfo.exists) {
        activationReserveXlm = 1.65;
        bridgeAmountOutUi = Number(Math.max(2.0, activationReserveXlm + maxSendXlm).toFixed(4));
      } else {
        const xlmShortfall = Math.max(0, maxSendXlm - spendableXlmAfterTrustline);
        bridgeAmountOutUi = Number(Math.max(0.1, xlmShortfall + 0.05).toFixed(4));
      }
    }

    if (fundedCandidates.length === 0 && (!input.suiOtherTokens || input.suiOtherTokens.length === 0)) {
      return {
        kind: 'unavailable',
        reason: `Your Stellar ZK Vault needs ${bridgeAmountOutUi} ${bridgeDestSymbol} and your Sui Mainnet vault currently has 0 USDC and 0 SUI available to auto-bridge via NEAR Intents.`,
      };
    }

    let chosenOrigin: {
      symbol: 'USDC' | 'SUI';
      dryQuote: NearIntentsQuoteResult;
      atomicTopUp?: SuiAtomicTopUpPlan | null;
    } | null = null;
    const shortfallNotes: string[] = [];

    for (const cand of fundedCandidates) {
      try {
        const dryQuote = await this.requestQuote({
          originAsset: cand.symbol,
          originChain: 'sui',
          destinationAsset: bridgeDestSymbol,
          destinationChain: 'stellar',
          amount: bridgeAmountOutUi,
          swapType: 'EXACT_OUTPUT',
          slippageBps: input.slippageBps ?? 100,
          dry: true,
          recipient: senderLandingG,
          refundTo: input.suiVaultId,
          principalKey: input.principalKey,
          user: input.user || null,
          suiVaultId: input.suiVaultId,
          stellarOwnerAddress: senderLandingG,
        });
        const neededIn = Number(dryQuote.amountInFormatted);
        if (Number.isFinite(neededIn) && neededIn > 0 && cand.balance + 1e-7 >= neededIn) {
          chosenOrigin = { symbol: cand.symbol, dryQuote };
          break;
        }
        shortfallNotes.push(
          `${cand.symbol}: needs ~${dryQuote.amountInFormatted} ${cand.symbol} (have ${cand.balance.toFixed(4)})`
        );
      } catch (err) {
        shortfallNotes.push(
          `${cand.symbol}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    if (!chosenOrigin && input.symbol === 'USDC' && bridgeDestSymbol === 'USDC') {
      // Fallback: if direct Stellar USDC quote is unavailable on 1Click, bridge universal XLM
      // and atomically convert XLM -> exact USDC on Stellar Mainnet SDEX (0 gas)!
      const estXlm = await this.estimateStellarSdexXlmForUsdc(depositNeededUi);
      if (estXlm && estXlm > 0) {
        const fallbackMaxXlm = Number((estXlm * 1.08).toFixed(4));
        const xlmShortfall = Math.max(0, fallbackMaxXlm - spendableXlmOnG);
        const fallbackBridgeXlm = Number(Math.max(0.1, xlmShortfall + 0.05).toFixed(4));
        for (const cand of fundedCandidates) {
          try {
            const dryQuote = await this.requestQuote({
              originAsset: cand.symbol,
              originChain: 'sui',
              destinationAsset: 'XLM',
              destinationChain: 'stellar',
              amount: fallbackBridgeXlm,
              swapType: 'EXACT_OUTPUT',
              slippageBps: input.slippageBps ?? 100,
              dry: true,
              recipient: senderLandingG,
              refundTo: input.suiVaultId,
              principalKey: input.principalKey,
              user: input.user || null,
              suiVaultId: input.suiVaultId,
              stellarOwnerAddress: senderLandingG,
            });
            const neededIn = Number(dryQuote.amountInFormatted);
            if (Number.isFinite(neededIn) && neededIn > 0 && cand.balance + 1e-7 >= neededIn) {
              bridgeDestSymbol = 'XLM';
              bridgeAmountOutUi = fallbackBridgeXlm;
              convertFromXlmOnSdex = {
                destSymbol: 'USDC',
                destAmountUi: depositNeededUi,
                needsTrustline: !horizonInfo.hasUsdcTrustline,
                estimatedSendXlm: estXlm,
                maxSendXlm: fallbackMaxXlm,
              };
              chosenOrigin = { symbol: cand.symbol, dryQuote };
              break;
            }
          } catch {
            // keep original shortfallNotes
          }
        }
      }
    }

    if (!chosenOrigin) {
      // Single-PTB atomic Sui liquidity fallback for landing-G bridge (e.g. LOFI or combined USDC+SUI -> USDC/SUI -> Stellar)
      const vaultHoldingsFallback: SuiVaultHoldingCandidate[] = [
        ...(input.suiUsdcBalance > 0
          ? [
              {
                symbol: 'USDC',
                coinType: SUI_USDC_MAINNET_TYPE,
                decimals: 6,
                balanceRaw: BigInt(decimalToBaseUnits(input.suiUsdcBalance, 6)),
                balanceHuman: input.suiUsdcBalance,
              },
            ]
          : []),
        ...(input.suiNativeBalance > 0
          ? [
              {
                symbol: 'SUI',
                coinType: SUI_NATIVE_COIN_TYPE,
                decimals: 9,
                balanceRaw: BigInt(decimalToBaseUnits(input.suiNativeBalance, 9)),
                balanceHuman: input.suiNativeBalance,
              },
            ]
          : []),
        ...(input.suiOtherTokens || []),
      ];
      if (vaultHoldingsFallback.length > 0) {
        const origins: Array<{ symbol: 'USDC' | 'SUI'; coinType: string; decimals: number; existing: number }> = [
          { symbol: 'USDC', coinType: SUI_USDC_MAINNET_TYPE, decimals: 6, existing: input.suiUsdcBalance },
          { symbol: 'SUI', coinType: SUI_NATIVE_COIN_TYPE, decimals: 9, existing: input.suiNativeBalance },
        ];
        for (const orig of origins) {
          try {
            const dryQuote = await this.requestQuote({
              originAsset: orig.symbol,
              originChain: 'sui',
              destinationAsset: bridgeDestSymbol,
              destinationChain: 'stellar',
              amount: bridgeAmountOutUi,
              swapType: 'EXACT_OUTPUT',
              slippageBps: input.slippageBps ?? 100,
              dry: true,
              recipient: senderLandingG,
              refundTo: input.suiVaultId,
              principalKey: input.principalKey,
              user: input.user || null,
              suiVaultId: input.suiVaultId,
              stellarOwnerAddress: senderLandingG,
            });
            const reqRaw = BigInt(dryQuote.amountIn || decimalToBaseUnits(dryQuote.amountInFormatted, orig.decimals));
            const existingRaw = BigInt(decimalToBaseUnits(Math.max(0, orig.existing), orig.decimals));
            const topUpPlan = await planSuiVaultShortfallTopUp({
              targetSymbol: orig.symbol,
              targetCoinType: orig.coinType,
              targetDecimals: orig.decimals,
              requiredTargetRaw: reqRaw,
              existingTargetRaw: existingRaw,
              vaultHoldings: vaultHoldingsFallback,
              preferredFundingAsset: input.preferredFundingAsset || null,
              slippageBps: Math.max(input.slippageBps ?? 150, 150),
              spotQuoteFn: this.suiSpotQuoteFn,
            });
            if (topUpPlan) {
              chosenOrigin = { symbol: orig.symbol, dryQuote, atomicTopUp: topUpPlan };
              break;
            }
          } catch {
            // Try next origin
          }
        }
      }
    }

    if (!chosenOrigin) {
      const formattedNotes =
        shortfallNotes.length > 1
          ? `needs either ${shortfallNotes.join(' or ')}`
          : shortfallNotes.join('; ');
      return {
        kind: 'unavailable',
        reason: `Could not auto-bridge ${bridgeAmountOutUi} ${bridgeDestSymbol} from your Sui Mainnet vault via NEAR Intents (${formattedNotes}).`,
      };
    }

    // 4. Lock live EXACT_OUTPUT quote delivering to user's Classic G... Stellar landing account
    const liveQuote = await this.requestQuote({
      originAsset: chosenOrigin.symbol,
      originChain: 'sui',
      destinationAsset: bridgeDestSymbol,
      destinationChain: 'stellar',
      amount: bridgeAmountOutUi,
      swapType: 'EXACT_OUTPUT',
      slippageBps: input.slippageBps ?? 100,
      dry: false,
      recipient: senderLandingG,
      refundTo: input.suiVaultId,
      principalKey: input.principalKey,
      user: input.user || null,
      suiVaultId: input.suiVaultId,
      stellarOwnerAddress: senderLandingG,
      preferredFundingAsset: input.preferredFundingAsset || null,
      ...(chosenOrigin.atomicTopUp
        ? { prePlannedSuiAtomicTopUp: chosenOrigin.atomicTopUp }
        : {}),
    });

    const transferAmountBaseUnits = decimalToBaseUnits(input.transferAmountUi, input.decimals);
    const postBridgeStellarSend: NearIntentsPostBridgeStellarSend = {
      network: 'mainnet',
      vaultOwnerAddress: input.vaultOwnerAddress,
      bridgeLandingAddressG: senderLandingG,
      vaultContractId: input.vaultContractId,
      vaultVersion: 'v2',
      needsAccountActivation: !horizonInfo.exists,
      activationReserveXlm,
      needsVaultInit,
      needsTokenPolicyInit,
      initMaxTxXlm,
      initDailyCapXlm,
      tokenContractId: input.tokenContractId,
      symbol: input.symbol,
      decimals: input.decimals,
      depositToVaultAmountUi: depositNeededUi,
      depositToVaultAmountBaseUnits: depositNeededBaseUnits,
      transferAmountUi: input.transferAmountUi,
      transferAmountBaseUnits,
      finalRecipientAddress: input.finalRecipientAddress,
      ...(input.finalRecipientHandle ? { finalRecipientHandle: input.finalRecipientHandle } : {}),
      ...(input.finalRecipientDomain ? { finalRecipientDomain: input.finalRecipientDomain } : {}),
      finalRecipientDisplay: input.finalRecipientDisplay,
      explorerVaultUrl: input.explorerVaultUrl || null,
      ...(convertFromXlmOnSdex ? { convertFromXlmOnSdex } : {}),
    };

    const pendingNearIntentsSwap = {
      swapId: liveQuote.swapId,
      correlationId: liveQuote.correlationId,
      swapType: 'EXACT_OUTPUT' as const,
      autoExecute: isOnPlatformRecipient,
      isExternalRecipient: !isOnPlatformRecipient,
      originChain: normalizeNearIntentsChain(liveQuote.originToken.blockchain),
      originSymbol: liveQuote.originToken.symbol,
      originDecimals: liveQuote.originToken.decimals,
      originAssetId: liveQuote.originToken.assetId,
      amountIn: liveQuote.amountIn,
      amountInFormatted: liveQuote.amountInFormatted,
      amountInUsd: liveQuote.amountInUsd,
      destinationChain: normalizeNearIntentsChain(liveQuote.destinationToken.blockchain),
      destinationSymbol: liveQuote.destinationToken.symbol,
      destinationDecimals: liveQuote.destinationToken.decimals,
      destinationAssetId: liveQuote.destinationToken.assetId,
      amountOut: liveQuote.amountOut,
      amountOutFormatted: liveQuote.amountOutFormatted,
      amountOutUsd: liveQuote.amountOutUsd,
      minAmountOutFormatted: liveQuote.minAmountOutFormatted,
      slippageBps: liveQuote.slippageBps,
      timeEstimateSec: liveQuote.timeEstimateSec,
      depositMode: liveQuote.depositMode,
      depositAddress: liveQuote.depositAddress,
      depositMemo: liveQuote.depositMemo,
      deadline: liveQuote.deadline,
      recipientAddress: liveQuote.recipientAddress,
      recipientHandle: input.finalRecipientHandle || null,
      recipientDisplay: `${input.finalRecipientDisplay} (via your Stellar ZK Vault)`,
      refundTo: liveQuote.refundTo,
      warnings: liveQuote.warnings,
      fundingPlan: liveQuote.fundingPlan,
      explorerIntentsUrl: liveQuote.explorerIntentsUrl,
      postBridgeStellarSend,
    };

    const guidedReply = isOnPlatformRecipient
      ? existingStellarTotal > 1e-6
        ? `Sending ${input.transferAmountUi} ${input.symbol} to ${shortTarget} now — complementing your ${Number(existingStellarTotal.toFixed(4))} ${input.symbol} Stellar balance by bridging ${liveQuote.amountOutFormatted} ${bridgeDestSymbol} from your Sui ${chosenOrigin.symbol} via NEAR Intents…`
        : `Sending ${input.transferAmountUi} ${input.symbol} to ${shortTarget} now — bridging from your Sui ${chosenOrigin.symbol} via NEAR Intents…`
      : `External Stellar transfer of ${input.transferAmountUi} ${input.symbol} to ${input.finalRecipientDisplay} requires Passkey approval — tap Authorize on screen.`;

    return {
      kind: 'near_intents_auto_bridge',
      quote: liveQuote,
      postBridgeStellarSend,
      pendingNearIntentsSwap,
      guidedReply,
    };
  }

  // A refund address is only a clue for the user. Never treat it as a
  // signing identity, bind it, or include its balance in a funding plan.
  private async earlierStellarVaultHint(input: SuiAutoBridgeFromStellarInput): Promise<string> {
    if (!input.user || !input.principalKey || getAuthPrincipalKey(input.user) !== input.principalKey) {
      return '';
    }
    const cfg = getStellarEnvironmentConfig('mainnet');
    const factory = cfg.factoryContractId;
    if (!factory) return '';
    const { data } = await sb
      .from('near_intents_swaps')
      .select('refund_to')
      .eq('principal_key', input.principalKey)
      .eq('sui_vault_id', input.suiVaultId)
      .eq('origin_chain', 'stellar')
      .order('created_at', { ascending: false })
      .limit(20);
    const accounts = new Set<string>([input.stellarDeviceG]);
    for (const row of data || []) {
      if (isValidStellarAccountId(row.refund_to)) accounts.add(row.refund_to);
    }
    const candidates = [...accounts]
      .filter((g) => g !== input.stellarVaultOwnerAddress)
      .slice(0, 4);
    const checks = await Promise.allSettled(candidates.map(async (g) => {
      const vault = deriveStellarVaultContractId(factory, g, cfg.networkPassphrase);
      if (vault === input.stellarVaultContractId) return '';
      const balance = await this.lookupLiveOriginBalanceOnChain({
        chain: 'stellar', symbol: 'XLM', stellarVaultContractId: vault,
      });
      if (!balance?.vaultBalance || balance.vaultBalance <= 0) return '';
      return `Vault ${shortCrossChainAddress(vault)} holds ${balance.vaultBalance} XLM. If you control ${shortCrossChainAddress(g)}, check the device vault in Stellar settings or restore its encrypted backup.`;
    }));
    for (const check of checks) {
      if (check.status === 'fulfilled' && check.value) return check.value;
    }
    return '';
  }

  /**
   * Plans an automatic Stellar (XLM / USDC) -> Sui (SUI / USDC / any Sui DEX token) NEAR Intents
   * bridge into the user's Sui `IIdentityV2` vault, followed by an optional Sui DEX swap (when the
   * desired asset is not a direct Sui bridging token, e.g. DEEP/WAL/CETUS) and 0-gas BN254 Groth16
   * ZK delivery of the exact desired asset to the destination address.
   */
  async planSuiAutoBridgeFromStellar(
    input: SuiAutoBridgeFromStellarInput
  ): Promise<SuiAutoBridgeFromStellarResult> {
    if (!isValidStellarAccountId(input.stellarDeviceG)) {
      return {
        kind: 'unavailable',
        reason: 'A valid Classic Stellar (G...) account is required to bridge funds from Stellar.',
      };
    }
    if (!/^0x[0-9a-fA-F]{16,64}$/.test(String(input.suiVaultId || '').trim())) {
      return {
        kind: 'unavailable',
        reason: 'A valid Sui IIdentityV2 vault address is required to receive bridged funds.',
      };
    }

    const horizonInfo = await this.inspectStellarAccountOnHorizon(input.stellarDeviceG);
    if (horizonInfo.lookupFailed) {
      return { kind: 'unavailable', reason: 'I couldn’t verify the Stellar account balance. Try again in a moment.' };
    }
    const canAutoDeployPasskeyVault = Boolean(
      !input.stellarVaultExists &&
        input.stellarVaultContractId &&
        isValidStellarContractId(input.stellarVaultContractId) &&
        isValidStellarContractId(input.stellarVaultOwnerAddress) &&
        (Number(input.stellarVaultXlmBalance || 0) > 0 ||
          Number(input.stellarVaultUsdcBalance || 0) > 0)
    );
    const canAutoDeployVault = Boolean(
      (!input.stellarVaultExists &&
        input.stellarVaultContractId &&
        isValidStellarContractId(input.stellarVaultContractId) &&
        input.stellarVaultOwnerAddress === input.stellarDeviceG) ||
        canAutoDeployPasskeyVault
    );
    const rawVaultXlm =
      input.stellarVaultExists || canAutoDeployVault
        ? Math.max(0, Number(input.stellarVaultXlmBalance || 0))
        : 0;
    const rawVaultUsdc =
      input.stellarVaultExists || canAutoDeployVault
        ? Math.max(0, Number(input.stellarVaultUsdcBalance || 0))
        : 0;

    // When Classic G... is not activated on Stellar Mainnet yet, bridging from a Stellar ZK Vault
    // (`C_vault` — whether live under a CAP-0051 Passkey Smart-Account `C...` or pre-funded under `G...`)
    // requires a one-time 1.05 XLM Stellar base reserve advance for the Classic G... memo-hopper,
    // immediately reimbursed from the user's vault XLM (unless relayer activation sponsorship is enabled).
    const canBootstrapHopperFromVault = Boolean(
      !horizonInfo.exists &&
        (input.stellarVaultExists || canAutoDeployVault) &&
        !isStellarMainnetAccountActivationSponsored()
    );
    const needsSelfReimbursedActivation = canBootstrapHopperFromVault;
    const activationAdvanceReserveXlm = needsSelfReimbursedActivation ? 1.05 : 0;

    if (needsSelfReimbursedActivation && rawVaultXlm > 0 && rawVaultXlm < 1.5) {
      return {
        kind: 'unavailable',
        reason: `Your Stellar vault holds ${rawVaultXlm.toFixed(4)} XLM, which is below the 1.5 XLM needed for one-time Stellar Mainnet bridge-hopper activation before bridging via NEAR Intents.`,
      };
    }

    const vaultXlm =
      needsSelfReimbursedActivation && rawVaultXlm >= 1.5
        ? Math.max(0, Number((rawVaultXlm - activationAdvanceReserveXlm).toFixed(7)))
        : !horizonInfo.exists && !isStellarMainnetAccountActivationSponsored() && !canBootstrapHopperFromVault
          ? 0
          : rawVaultXlm;
    const vaultUsdc =
      !horizonInfo.exists && !isStellarMainnetAccountActivationSponsored() && rawVaultXlm < 1.5
        ? 0
        : rawVaultUsdc;

    const totalXlm = Number((horizonInfo.spendableXlm + vaultXlm).toFixed(7));
    const totalUsdc = Number(
      ((horizonInfo.exists && horizonInfo.hasUsdcTrustline ? horizonInfo.usdcBalance : 0) + vaultUsdc).toFixed(7)
    );

    if (totalXlm <= 0 && totalUsdc <= 0) {
      const active = input.stellarVaultContractId
        ? `vault ${shortCrossChainAddress(input.stellarVaultContractId)}`
        : 'account';
      const hint = await this.earlierStellarVaultHint(input).catch(() => '');
      return {
        kind: 'unavailable',
        reason: `The linked Stellar ${active} has no spendable XLM or USDC for this bridge. ${hint || 'Check the selected vault in Stellar settings.'}`,
      };
    }

    const desiredUpper = String(input.desiredSymbol || input.desiredAsset || '').trim().toUpperCase();
    const isDirectSui =
      desiredUpper === 'SUI' || /^0x0*2::sui::SUI$/i.test(String(input.desiredAsset || '').trim());
    const isDirectUsdc =
      desiredUpper === 'USDC' ||
      String(input.desiredAsset || '').trim().toLowerCase() === SUI_USDC_MAINNET_TYPE.toLowerCase();

    const existingSuiBal = Math.max(0, Number(input.existingSuiVaultBalance || 0));
    const isShortfallComplement =
      existingSuiBal > 1e-6 && existingSuiBal + 1e-7 < input.transferAmountUi;
    const suiShortfallUi = isShortfallComplement
      ? Math.max(0.0001, Number((input.transferAmountUi - existingSuiBal).toFixed(6)))
      : Number(input.transferAmountUi.toFixed(6));

    let bridgedSuiSymbol: 'USDC' | 'SUI' = 'USDC';
    let bridgedCoinType = SUI_USDC_MAINNET_TYPE;
    let bridgedDecimals = 6;
    let needsSuiDexSwap = false;
    let bridgeAmountOutUi = 0;

    if (isDirectSui) {
      bridgedSuiSymbol = 'SUI';
      bridgedCoinType = '0x2::sui::SUI';
      bridgedDecimals = 9;
      needsSuiDexSwap = false;
      // Complement ONLY the shortfall when user already holds SUI in their Sui AI Vault;
      // otherwise bridge the exact requested SUI amount directly to the recipient!
      bridgeAmountOutUi = suiShortfallUi;
    } else if (isDirectUsdc) {
      bridgedSuiSymbol = 'USDC';
      bridgedCoinType = SUI_USDC_MAINNET_TYPE;
      bridgedDecimals = 6;
      needsSuiDexSwap = false;
      bridgeAmountOutUi = suiShortfallUi;
    } else {
      // Any other Sui token (DEEP, WAL, CETUS, Move coinType, etc.):
      // Bridge to Sui using the universal bridging token (USDC), then swap USDC -> desiredAsset on Sui DEX!
      bridgedSuiSymbol = 'USDC';
      bridgedCoinType = SUI_USDC_MAINNET_TYPE;
      bridgedDecimals = 6;
      needsSuiDexSwap = true;
      const estUsdc = Number(input.estimatedBridgeUsdcNeeded || 0);
      if (!Number.isFinite(estUsdc) || estUsdc <= 0) {
        return {
          kind: 'unavailable',
          reason: `Could not estimate required Sui USDC bridge liquidity to convert into ${input.transferAmountUi} ${desiredUpper}.`,
        };
      }
      bridgeAmountOutUi = Number(Math.max(0.1, estUsdc).toFixed(4));
    }

    // Direct 1-hop delivery straight to the recipient's Sui address ONLY when the sender has 0
    // existing balance of this asset in their Sui AI Vault and no Sui DEX swap is needed.
    // When complementing an existing Sui AI Vault balance (or swapping on Sui DEX / flooring dust),
    // bridge the shortfall into the sender's Sui AI Vault and ZK-send the full transferAmountUi!
    const directBridgeRecipientSui =
      needsSuiDexSwap || isShortfallComplement ? input.suiVaultId : input.finalRecipientAddress;

    const candidates: Array<{
      symbol: 'XLM' | 'USDC';
      totalAvail: number;
      ownerSpendable: number;
      vaultBal: number;
    }> =
      bridgedSuiSymbol === 'USDC'
        ? [
            {
              symbol: 'USDC',
              totalAvail: totalUsdc,
              ownerSpendable: horizonInfo.hasUsdcTrustline ? horizonInfo.usdcBalance : 0,
              vaultBal: vaultUsdc,
            },
            {
              symbol: 'XLM',
              totalAvail: totalXlm,
              ownerSpendable: horizonInfo.spendableXlm,
              vaultBal: vaultXlm,
            },
          ]
        : [
            {
              symbol: 'XLM',
              totalAvail: totalXlm,
              ownerSpendable: horizonInfo.spendableXlm,
              vaultBal: vaultXlm,
            },
            {
              symbol: 'USDC',
              totalAvail: totalUsdc,
              ownerSpendable: horizonInfo.hasUsdcTrustline ? horizonInfo.usdcBalance : 0,
              vaultBal: vaultUsdc,
            },
          ];

    const fundedCandidates = candidates.filter((c) => c.totalAvail > 0);
    let chosenOrigin: {
      symbol: 'XLM' | 'USDC';
      dryQuote: NearIntentsQuoteResult;
      effectiveBridgeOutUi: number;
      flooredForBridgeMin: boolean;
    } | null = null;
    const shortfallNotes: string[] = [];

    const parseMinBridgeOutUi = (errMessage: string): number | null => {
      const m = errMessage.match(
        /amount\s+is\s+too\s+low.*?(?:try\s+at\s+least|at\s+least|min(?:imum)?)\s+(\d+)/i
      );
      if (!m || !m[1]) return null;
      const minBase = Number(m[1]);
      if (!Number.isFinite(minBase) || minBase <= 0) return null;
      const minUi = minBase / 10 ** bridgedDecimals;
      const sanityCap = bridgedSuiSymbol === 'USDC' ? 25 : 50;
      if (!Number.isFinite(minUi) || minUi <= bridgeAmountOutUi || minUi > sanityCap) return null;
      // Add 8% cushion so minor price ticks between dry & live quotes never dip below the bridge floor
      return Number((minUi * 1.08).toFixed(4));
    };

    for (const cand of fundedCandidates) {
      try {
        const dryQuote = await this.requestQuote({
          originAsset: cand.symbol,
          originChain: 'stellar',
          destinationAsset: bridgedSuiSymbol,
          destinationChain: 'sui',
          amount: bridgeAmountOutUi,
          swapType: 'EXACT_OUTPUT',
          slippageBps: input.slippageBps ?? 100,
          dry: true,
          recipient: directBridgeRecipientSui,
          refundTo: input.stellarDeviceG,
          principalKey: input.principalKey,
          user: input.user || null,
          suiVaultId: input.suiVaultId,
          stellarOwnerAddress: input.stellarVaultOwnerAddress,
        });
        const neededIn = Number(dryQuote.amountInFormatted);
        if (Number.isFinite(neededIn) && neededIn > 0 && cand.totalAvail + 1e-7 >= neededIn) {
          chosenOrigin = {
            symbol: cand.symbol,
            dryQuote,
            effectiveBridgeOutUi: bridgeAmountOutUi,
            flooredForBridgeMin: false,
          };
          break;
        }
        shortfallNotes.push(
          `Stellar ${cand.symbol}: needs ~${dryQuote.amountInFormatted} ${cand.symbol} (have ${cand.totalAvail.toFixed(4)})`
        );
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const flooredOutUi = parseMinBridgeOutUi(errMsg);
        if (flooredOutUi && flooredOutUi > bridgeAmountOutUi) {
          // Intelligent sub-minimum bridge handling: bridge NEAR Intents' minimum into the sender's
          // own Sui vault and deliver the exact requested transferAmountUi via 0-gas ZK proof!
          try {
            const flooredDryQuote = await this.requestQuote({
              originAsset: cand.symbol,
              originChain: 'stellar',
              destinationAsset: bridgedSuiSymbol,
              destinationChain: 'sui',
              amount: flooredOutUi,
              swapType: 'EXACT_OUTPUT',
              slippageBps: input.slippageBps ?? 100,
              dry: true,
              recipient: input.suiVaultId,
              refundTo: input.stellarDeviceG,
              principalKey: input.principalKey,
              user: input.user || null,
              suiVaultId: input.suiVaultId,
              stellarOwnerAddress: input.stellarVaultOwnerAddress,
            });
            const neededIn = Number(flooredDryQuote.amountInFormatted);
            if (Number.isFinite(neededIn) && neededIn > 0 && cand.totalAvail + 1e-7 >= neededIn) {
              chosenOrigin = {
                symbol: cand.symbol,
                dryQuote: flooredDryQuote,
                effectiveBridgeOutUi: flooredOutUi,
                flooredForBridgeMin: true,
              };
              break;
            }
            shortfallNotes.push(
              `Stellar ${cand.symbol}: NEAR Intents minimum bridge (~${flooredOutUi} ${bridgedSuiSymbol}) needs ~${flooredDryQuote.amountInFormatted} ${cand.symbol} (have ${cand.totalAvail.toFixed(4)} usable${needsSelfReimbursedActivation ? ' after 1.05 XLM Stellar activation reserve' : ''})`
            );
            continue;
          } catch {
            shortfallNotes.push(`No quote available for the minimum bridge amount in ${cand.symbol}`);
            continue;
          }
        }
        shortfallNotes.push(`No bridge quote available for ${cand.symbol}`);
      }
    }

    if (!chosenOrigin) {
      const formattedNotes =
        shortfallNotes.length > 1
          ? `needs either ${shortfallNotes.join(' or ')}`
          : shortfallNotes.join('; ');
      return {
        kind: 'unavailable',
        reason: `Could not auto-bridge ${bridgeAmountOutUi} ${bridgedSuiSymbol} from your Stellar Mainnet funds via NEAR Intents (${formattedNotes}).`,
      };
    }

    const effectiveBridgeOutUi = chosenOrigin.effectiveBridgeOutUi;
    const flooredForBridgeMin = chosenOrigin.flooredForBridgeMin;
    const needsPostBridgeSuiSend = needsSuiDexSwap || flooredForBridgeMin || isShortfallComplement;
    const effectiveBridgeRecipientSui = needsPostBridgeSuiSend
      ? input.suiVaultId
      : input.finalRecipientAddress;

    const liveQuote = await this.requestQuote({
      originAsset: chosenOrigin.symbol,
      originChain: 'stellar',
      destinationAsset: bridgedSuiSymbol,
      destinationChain: 'sui',
      amount: effectiveBridgeOutUi,
      swapType: 'EXACT_OUTPUT',
      slippageBps: input.slippageBps ?? 100,
      dry: false,
      recipient: effectiveBridgeRecipientSui,
      refundTo: input.stellarDeviceG,
      principalKey: input.principalKey,
      user: input.user || null,
      suiVaultId: input.suiVaultId,
      stellarOwnerAddress: input.stellarVaultOwnerAddress,
    });

    // Ensure fundingPlan carries vault metadata & auto-init directives for pre-funded Soroban vaults
    if (liveQuote.fundingPlan && liveQuote.fundingPlan.rail === 'stellar_memo_payment') {
      liveQuote.fundingPlan.vaultOwnerAddress = input.stellarVaultOwnerAddress;
      if (input.stellarVaultContractId) {
        liveQuote.fundingPlan.vaultContractId = input.stellarVaultContractId;
      }
      if (liveQuote.fundingPlan.needsVaultWithdrawFirst && !input.stellarVaultExists) {
        const neededInUi = Math.max(1, Number(liveQuote.amountInFormatted || 0));
        liveQuote.fundingPlan.needsVaultInit = true;
        liveQuote.fundingPlan.initMaxTxXlm = Math.max(
          10,
          Math.ceil((neededInUi + activationAdvanceReserveXlm) * 3)
        );
        liveQuote.fundingPlan.initDailyCapXlm = Math.max(
          50,
          Math.ceil((neededInUi + activationAdvanceReserveXlm) * 6)
        );
        if (isValidStellarContractId(input.stellarVaultOwnerAddress) && !horizonInfo.exists) {
          liveQuote.fundingPlan.needsBridgeHopperActivation = true;
        }
      } else if (
        liveQuote.fundingPlan.needsVaultWithdrawFirst &&
        input.stellarVaultExists &&
        !horizonInfo.exists
      ) {
        liveQuote.fundingPlan.needsBridgeHopperActivation = true;
      }
    }

    const postBridgeSuiSend: NearIntentsPostBridgeSuiSend | null = needsPostBridgeSuiSend
      ? {
          network: 'mainnet',
          suiVaultId: input.suiVaultId,
          bridgedSymbol: bridgedSuiSymbol,
          bridgedCoinType,
          bridgedAmountUi: effectiveBridgeOutUi,
          desiredAsset: input.desiredAsset,
          desiredSymbol: desiredUpper || bridgedSuiSymbol,
          needsSuiDexSwap,
          transferAmountUi: input.transferAmountUi,
          ...(input.transferAmountRaw ? { transferAmountRaw: input.transferAmountRaw } : {}),
          finalRecipientAddress: input.finalRecipientAddress,
          ...(input.finalRecipientHandle ? { finalRecipientHandle: input.finalRecipientHandle } : {}),
          ...(input.finalRecipientDomain ? { finalRecipientDomain: input.finalRecipientDomain } : {}),
          finalRecipientDisplay: input.finalRecipientDisplay,
        }
      : null;

    const isOnPlatform = !input.isExternalRecipient;
    const shortTarget = input.finalRecipientHandle || input.finalRecipientDisplay;

    const pendingNearIntentsSwap = {
      swapId: liveQuote.swapId,
      correlationId: liveQuote.correlationId,
      swapType: 'EXACT_OUTPUT' as const,
      autoExecute: isOnPlatform,
      isExternalRecipient: input.isExternalRecipient,
      originChain: normalizeNearIntentsChain(liveQuote.originToken.blockchain),
      originSymbol: liveQuote.originToken.symbol,
      originDecimals: liveQuote.originToken.decimals,
      originAssetId: liveQuote.originToken.assetId,
      amountIn: liveQuote.amountIn,
      amountInFormatted: liveQuote.amountInFormatted,
      amountInUsd: liveQuote.amountInUsd,
      destinationChain: normalizeNearIntentsChain(liveQuote.destinationToken.blockchain),
      destinationSymbol: liveQuote.destinationToken.symbol,
      destinationDecimals: liveQuote.destinationToken.decimals,
      destinationAssetId: liveQuote.destinationToken.assetId,
      amountOut: liveQuote.amountOut,
      amountOutFormatted: liveQuote.amountOutFormatted,
      amountOutUsd: liveQuote.amountOutUsd,
      minAmountOutFormatted: liveQuote.minAmountOutFormatted,
      slippageBps: liveQuote.slippageBps,
      timeEstimateSec: liveQuote.timeEstimateSec,
      depositMode: liveQuote.depositMode,
      depositAddress: liveQuote.depositAddress,
      depositMemo: liveQuote.depositMemo,
      deadline: liveQuote.deadline,
      recipientAddress: liveQuote.recipientAddress,
      recipientHandle: input.finalRecipientHandle || null,
      recipientDisplay: needsPostBridgeSuiSend
        ? `${input.finalRecipientDisplay} (via your Sui Vault)`
        : input.finalRecipientDisplay,
      refundTo: liveQuote.refundTo,
      warnings: liveQuote.warnings,
      fundingPlan: liveQuote.fundingPlan,
      explorerIntentsUrl: liveQuote.explorerIntentsUrl,
      ...(postBridgeSuiSend ? { postBridgeSuiSend } : {}),
    };

    const displayDesiredSymbol = desiredUpper || bridgedSuiSymbol;
    const remainderUi = Math.max(
      0,
      Number((existingSuiBal + effectiveBridgeOutUi - input.transferAmountUi).toFixed(4))
    );
    const guidedReply = isOnPlatform
      ? needsSuiDexSwap
        ? isShortfallComplement
          ? `Sending ${input.transferAmountUi} ${displayDesiredSymbol} to ${shortTarget} now — complementing your ${Number(existingSuiBal.toFixed(4))} ${displayDesiredSymbol} Sui vault balance by bridging ~${effectiveBridgeOutUi} ${bridgedSuiSymbol} from your Stellar ${chosenOrigin.symbol} via NEAR Intents…`
          : `Sending ${input.transferAmountUi} ${displayDesiredSymbol} to ${shortTarget} now — bridging from your Stellar ${chosenOrigin.symbol} via NEAR Intents…`
        : isShortfallComplement
          ? `Sending ${input.transferAmountUi} ${displayDesiredSymbol} to ${shortTarget} now — complementing your ${Number(existingSuiBal.toFixed(4))} ${displayDesiredSymbol} Sui vault balance by bridging ${effectiveBridgeOutUi} ${bridgedSuiSymbol} from your Stellar ${chosenOrigin.symbol} via NEAR Intents…`
          : flooredForBridgeMin
            ? `Sending ${input.transferAmountUi} ${displayDesiredSymbol} to ${shortTarget} now — bridging ~${effectiveBridgeOutUi} ${bridgedSuiSymbol} (NEAR Intents minimum) from your Stellar ${chosenOrigin.symbol} into your Sui vault, then sending ${input.transferAmountUi} ${displayDesiredSymbol} to ${shortTarget} (~${remainderUi} ${bridgedSuiSymbol} stays in your Sui vault)…`
            : `Sending ${input.transferAmountUi} ${displayDesiredSymbol} directly to ${shortTarget} from your Stellar ${chosenOrigin.symbol} via NEAR Intents…`
      : `External Sui transfer of ${input.transferAmountUi} ${displayDesiredSymbol} to ${input.finalRecipientDisplay} requires confirmation — tap Sign & Send on screen.`;

    return {
      kind: 'near_intents_auto_bridge',
      quote: liveQuote,
      postBridgeSuiSend,
      pendingNearIntentsSwap,
      guidedReply,
    };
  }

  /**
   * Returns all NEAR Intents 1Click tokens PLUS Sui's top native DEX assets (`LOFI`, `DEEP`, `WAL`, etc.)
   * and trending Stellar SDEX ecosystem assets (`AQUA`, `SHX`) so unified pickers cover every chain seamlessly.
   */
  async getUnifiedTokens(opts?: {
    chain?: string;
    query?: string;
    forceRefresh?: boolean;
  }): Promise<NearIntentsToken[]> {
    const base = await this.getTokens(opts);
    const chainFilter = normalizeNearIntentsChain(opts?.chain);
    const q = String(opts?.query || '').trim().toLowerCase();
    const existingByChainSym = new Set(
      base.map((t) => `${t.blockchain}:${t.symbol.toUpperCase()}`)
    );
    const nativeDexCatalog: ReadonlyArray<NearIntentsToken> = [
      ...SUI_DEX_NATIVE_TOKENS,
      ...STELLAR_SDEX_NATIVE_TOKENS,
    ];
    const metaMap = await this.getCoinGeckoMarketMetaMap(
      nativeDexCatalog.map((t) => t.coingeckoId || '').filter(Boolean)
    );
    const extras = nativeDexCatalog
      .filter((t) => {
        if (existingByChainSym.has(`${t.blockchain}:${t.symbol.toUpperCase()}`)) return false;
        if (chainFilter && chainFilter !== t.blockchain) return false;
        if (
          q &&
          !t.symbol.toLowerCase().includes(q) &&
          !t.blockchain.includes(q) &&
          !t.assetId.toLowerCase().includes(q) &&
          !(t.contractAddress || '').toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      })
      .map((t) => {
        const meta = t.coingeckoId ? metaMap.get(t.coingeckoId.toLowerCase()) : undefined;
        return {
          ...t,
          ...(meta?.iconUrl ? { iconUrl: meta.iconUrl } : {}),
          ...(meta?.priceUsd ? { price: meta.priceUsd } : {}),
        };
      });
    return [...base, ...extras];
  }

  /**
   * Non-throwing lookup for a token in the NEAR Intents 1Click registry.
   */
  async tryResolveNearIntentsToken(
    symbolOrAssetId: string,
    chainHint?: string
  ): Promise<NearIntentsToken | null> {
    try {
      return await this.resolveToken(symbolOrAssetId, chainHint);
    } catch {
      return null;
    }
  }

  private inferTokenChainAndCleanRef(
    rawAsset: string,
    chainHint?: string,
    allTokens?: NearIntentsToken[]
  ): { chain: string; cleanRef: string; symbolGuess: string } {
    const raw = String(rawAsset || '').trim();
    if (raw.toLowerCase().startsWith('sui-dex:')) {
      const sym = raw.slice('sui-dex:'.length).trim();
      const found = SUI_DEX_NATIVE_TOKENS.find(
        (t) => t.symbol.toUpperCase() === sym.toUpperCase()
      );
      return {
        chain: 'sui',
        cleanRef: found?.contractAddress || sym,
        symbolGuess: found?.symbol || sym.toUpperCase(),
      };
    }
    if (raw.toLowerCase().startsWith('stellar-sdex:')) {
      const sym = raw.slice('stellar-sdex:'.length).trim();
      const found = STELLAR_SDEX_NATIVE_TOKENS.find(
        (t) => t.symbol.toUpperCase() === sym.toUpperCase()
      );
      return {
        chain: 'stellar',
        cleanRef: found?.contractAddress || sym,
        symbolGuess: found?.symbol || sym.toUpperCase(),
      };
    }
    if (/^0x[a-f0-9]{1,64}::[a-z0-9_]+::[a-z0-9_]+$/i.test(raw)) {
      const symPart = raw.split('::')[2] || raw;
      return { chain: 'sui', cleanRef: raw, symbolGuess: symPart.toUpperCase() };
    }
    if (allTokens) {
      const exactId = allTokens.find((t) => t.assetId.toLowerCase() === raw.toLowerCase());
      if (exactId) {
        return {
          chain: exactId.blockchain,
          cleanRef: exactId.assetId,
          symbolGuess: exactId.symbol,
        };
      }
    }
    const symUpper = raw.toUpperCase().replace(/^\$/, '');
    const inferredChain =
      normalizeNearIntentsChain(chainHint) || DEFAULT_CHAIN_BY_SYMBOL[symUpper] || '';
    return { chain: inferredChain, cleanRef: raw, symbolGuess: symUpper };
  }

  private async quoteStellarSdexStrictSend(
    fromSymbol: 'XLM' | 'USDC',
    toSymbol: 'XLM' | 'USDC',
    amountUi: number
  ): Promise<number> {
    const horizonUrl = (getStellarHorizonUrl('mainnet') || 'https://horizon.stellar.org').replace(
      /\/+$/,
      ''
    );
    const usdcIssuer =
      getStellarUsdcIssuer('mainnet') ||
      'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
    const qs = new URLSearchParams({ source_amount: amountUi.toFixed(7) });
    if (fromSymbol === 'XLM') {
      qs.set('source_asset_type', 'native');
      qs.set('destination_assets', `USDC:${usdcIssuer}`);
    } else {
      qs.set('source_asset_type', 'credit_alphanum4');
      qs.set('source_asset_code', 'USDC');
      qs.set('source_asset_issuer', usdcIssuer);
      qs.set('destination_assets', 'native');
    }
    const res = await this.fetchImpl(`${horizonUrl}/paths/strict-send?${qs.toString()}`, {
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) {
      throw new Error(`Stellar SDEX quote failed (HTTP ${res.status}).`);
    }
    const data = (await res.json()) as any;
    const records: any[] = Array.isArray(data?._embedded?.records) ? data._embedded.records : [];
    const best = records
      .map((r) => Number(r?.destination_amount))
      .filter((n) => Number.isFinite(n) && n > 0)
      .sort((a, b) => b - a)[0];
    if (!best || best <= 0) {
      throw new Error(`No live Stellar SDEX path for ${amountUi} ${fromSymbol} -> ${toSymbol}.`);
    }
    return Number(best.toFixed(7));
  }

  /**
   * Unified Minimal-Hop Any-Asset-to-Any-Asset Swap Planner:
   * 1. Same chain (`originChain === destChain`): uses that chain's native DEX ONLY (0 NEAR Intents hops).
   * 2. Cross-chain, both assets supported by NEAR Intents 1Click: uses 1-hop NEAR Intents ONLY (0 DEX hops).
   * 3. Cross-chain where origin and/or destination asset is NOT supported by NEAR Intents (e.g. Sui DEEP/WAL/CETUS
   *    or Stellar USDC without a trustline): composes minimal DEX leg(s) ONLY on the unsupported side + NEAR Intents
   *    in ONE unified flow!
   */
  async quoteOrPrepareUnifiedSwap(params: {
    originAsset: string;
    originChain?: string;
    destinationAsset: string;
    destinationChain?: string;
    amount: string | number;
    swapType?: NearIntentsSwapType;
    slippageBps?: number;
    dry?: boolean;
    recipient?: string | null;
    refundTo?: string | null;
    principalKey: string;
    user?: AuthUser | null;
    suiVaultId?: string | null;
    stellarOwnerAddress?: string | null;
    preferredFundingAsset?: string | null;
  }): Promise<UnifiedSwapQuoteResult> {
    const dry = params.dry !== false;
    const swapType: NearIntentsSwapType =
      params.swapType === 'EXACT_OUTPUT'
        ? 'EXACT_OUTPUT'
        : params.swapType === 'FLEX_INPUT'
          ? 'FLEX_INPUT'
          : 'EXACT_INPUT';
    const slippageBps = Math.max(
      10,
      Math.min(5000, Math.trunc(Number(params.slippageBps ?? 100) || 100))
    );
    const amountNum = Number(params.amount);
    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      throw new Error('Amount must be greater than zero.');
    }

    const allTokens = await this.getTokens();
    const originMeta = this.inferTokenChainAndCleanRef(
      params.originAsset,
      params.originChain,
      allTokens
    );
    const destMeta = this.inferTokenChainAndCleanRef(
      params.destinationAsset,
      params.destinationChain,
      allTokens
    );

    const originChain = originMeta.chain;
    const destChain = destMeta.chain;

    // -------------------------------------------------------------------------
    // MODE 1: SAME-CHAIN SWAP -> Native Chain DEX ONLY (ZERO NEAR Intents!)
    // -------------------------------------------------------------------------
    if (originChain && destChain && originChain === destChain) {
      if (originChain === 'sui') {
        const quoted = await this.suiSpotQuoteFn({
          fromAsset: originMeta.cleanRef,
          toAsset: destMeta.cleanRef,
          amount: amountNum,
          slippageBps,
        });
        if (!dry) {
          await this.assertSufficientOriginBalanceOnChain({
            chain: 'sui',
            symbol: quoted.fromToken.symbol,
            coinType: quoted.fromToken.coinType,
            requiredAmount: amountNum,
            user: params.user,
            suiVaultId: params.suiVaultId || params.user?.agentId || null,
          });
        }
        return {
          ok: true,
          routeKind: 'same_chain_sui_dex',
          routeSummary: `${quoted.fromToken.symbol} (Sui) → ${quoted.toToken.symbol} (Sui) via ${quoted.bestRoute.protocol}`,
          dry,
          swapType: 'EXACT_INPUT',
          originChain: 'sui',
          originSymbol: quoted.fromToken.symbol,
          originAsset: quoted.fromToken.coinType,
          destinationChain: 'sui',
          destinationSymbol: quoted.toToken.symbol,
          destinationAsset: quoted.toToken.coinType,
          amountInFormatted: String(amountNum),
          amountOutFormatted: quoted.bestRoute.estimatedOutput.toFixed(6).replace(/\.?0+$/, ''),
          minAmountOutFormatted: quoted.bestRoute.minOutput.toFixed(6).replace(/\.?0+$/, ''),
          amountInUsd: null,
          amountOutUsd: null,
          slippageBps,
          timeEstimateSec: 2,
          recipientDisplay: 'Your Sui Vault',
          warnings: [],
          suiDexPlan: {
            fromAsset: originMeta.cleanRef,
            toAsset: destMeta.cleanRef,
            fromSymbol: quoted.fromToken.symbol,
            toSymbol: quoted.toToken.symbol,
            fromCoinType: quoted.fromToken.coinType,
            toCoinType: quoted.toToken.coinType,
            amount: amountNum,
            slippageBps,
            dexProtocol: quoted.bestRoute.protocol,
            priceImpactBps: quoted.bestRoute.priceImpactBps,
          },
        };
      }

      if (originChain === 'stellar') {
        const fromSym = originMeta.symbolGuess.toUpperCase() === 'USDC' ? 'USDC' : 'XLM';
        const toSym = destMeta.symbolGuess.toUpperCase() === 'USDC' ? 'USDC' : 'XLM';
        if (fromSym === toSym) {
          throw new Error('Origin and destination assets must be different.');
        }
        const ownStellar = await this.resolveUserOwnAddressForChain({
          chain: 'stellar',
          user: params.user,
          suiVaultId: params.suiVaultId,
          stellarOwnerAddress: params.stellarOwnerAddress,
        });
        if (!dry) {
          await this.assertSufficientOriginBalanceOnChain({
            chain: 'stellar',
            symbol: fromSym,
            requiredAmount: amountNum,
            user: params.user,
            stellarOwnerAddress: ownStellar.address || params.stellarOwnerAddress || null,
            stellarVaultContractId: ownStellar.vaultAddress || null,
          });
        }
        const estOut = await this.quoteStellarSdexStrictSend(fromSym, toSym, amountNum);
        const minOut = Number((estOut * (1 - slippageBps / 10_000)).toFixed(7));
        return {
          ok: true,
          routeKind: 'same_chain_stellar_sdex',
          routeSummary: `${fromSym} (Stellar) → ${toSym} (Stellar) via Stellar SDEX (0 Gas)`,
          dry,
          swapType: 'EXACT_INPUT',
          originChain: 'stellar',
          originSymbol: fromSym,
          originAsset: fromSym,
          destinationChain: 'stellar',
          destinationSymbol: toSym,
          destinationAsset: toSym,
          amountInFormatted: String(amountNum),
          amountOutFormatted: estOut.toFixed(6).replace(/\.?0+$/, ''),
          minAmountOutFormatted: minOut.toFixed(6).replace(/\.?0+$/, ''),
          amountInUsd: null,
          amountOutUsd: null,
          slippageBps,
          timeEstimateSec: 5,
          recipientDisplay: ownStellar.address
            ? `Your Stellar Account (${shortCrossChainAddress(ownStellar.address)})`
            : 'Your Stellar Account',
          warnings: [],
          stellarSdexPlan: {
            ownerAddress: ownStellar.address || params.stellarOwnerAddress || '',
            fromSymbol: fromSym,
            toSymbol: toSym,
            amountUi: amountNum,
            estimatedOutUi: estOut,
            minOutUi: minOut,
            slippageBps,
          },
        };
      }

      throw new Error(
        `Same-chain ${originChain.toUpperCase()} swaps should use the ${originChain.toUpperCase()} native DEX directly (no cross-chain bridge needed).`
      );
    }

    // -------------------------------------------------------------------------
    // MODE 2 vs MODE 3: CROSS-CHAIN — check native NEAR Intents support per side
    // -------------------------------------------------------------------------
    const originNative = await this.tryResolveNearIntentsToken(
      originMeta.cleanRef,
      originChain || undefined
    );
    const destNative = await this.tryResolveNearIntentsToken(
      destMeta.cleanRef,
      destChain || undefined
    );

    const needsOriginSuiDex = !originNative && originChain === 'sui';
    const needsDestSuiDex = !destNative && destChain === 'sui';

    if (!originNative && !needsOriginSuiDex) {
      // Throw clear standard resolution error
      await this.resolveToken(params.originAsset, params.originChain);
    }
    if (!destNative && !needsDestSuiDex) {
      await this.resolveToken(params.destinationAsset, params.destinationChain);
    }

    // MODE 2: Both assets natively supported by NEAR Intents -> 1-Hop Direct NEAR Intents ONLY!
    if (!needsOriginSuiDex && !needsDestSuiDex && originNative && destNative) {
      try {
        const directQuote = await this.requestQuote({
          originAsset: originNative.assetId,
          originChain: originNative.blockchain,
          destinationAsset: destNative.assetId,
          destinationChain: destNative.blockchain,
          amount: amountNum,
          swapType,
          slippageBps,
          dry,
          recipient: params.recipient,
          refundTo: params.refundTo,
          principalKey: params.principalKey,
          user: params.user,
          suiVaultId: params.suiVaultId,
          stellarOwnerAddress: params.stellarOwnerAddress,
          preferredFundingAsset: params.preferredFundingAsset || null,
        });
        return {
          ok: true,
          routeKind: 'near_intents_direct',
          routeSummary: `${directQuote.originToken.symbol} (${directQuote.originToken.blockchain.toUpperCase()}) → ${directQuote.destinationToken.symbol} (${directQuote.destinationToken.blockchain.toUpperCase()}) via NEAR Intents 1Click`,
          dry,
          swapType: directQuote.swapType,
          originChain: directQuote.originToken.blockchain,
          originSymbol: directQuote.originToken.symbol,
          originAsset: directQuote.originToken.assetId,
          destinationChain: directQuote.destinationToken.blockchain,
          destinationSymbol: directQuote.destinationToken.symbol,
          destinationAsset: directQuote.destinationToken.assetId,
          amountInFormatted: directQuote.amountInFormatted,
          amountOutFormatted: directQuote.amountOutFormatted,
          minAmountOutFormatted: directQuote.minAmountOutFormatted,
          amountInUsd: directQuote.amountInUsd,
          amountOutUsd: directQuote.amountOutUsd,
          slippageBps: directQuote.slippageBps,
          timeEstimateSec: directQuote.timeEstimateSec,
          recipientDisplay: directQuote.recipientDisplay,
          warnings: directQuote.warnings,
          nearIntentsQuote: directQuote,
        };
      } catch (directErr) {
        // Smart upgrade: if swapping to own Stellar USDC without a USDC trustline, bridge XLM + Stellar SDEX convert!
        const errMsg = directErr instanceof Error ? directErr.message : String(directErr);
        const isMissingStellarUsdcTrustline =
          destNative.blockchain === 'stellar' &&
          destNative.symbol.toUpperCase() === 'USDC' &&
          !params.recipient &&
          /USDC trustline/i.test(errMsg);
        if (!isMissingStellarUsdcTrustline) throw directErr;

        const ownStellar = await this.resolveUserOwnAddressForChain({
          chain: 'stellar',
          user: params.user,
          suiVaultId: params.suiVaultId,
          stellarOwnerAddress: params.stellarOwnerAddress,
        });
        const xlmQuote = await this.requestQuote({
          originAsset: originNative.assetId,
          originChain: originNative.blockchain,
          destinationAsset: 'XLM',
          destinationChain: 'stellar',
          amount: amountNum,
          swapType,
          slippageBps,
          dry,
          recipient: ownStellar.address || params.stellarOwnerAddress || null,
          refundTo: params.refundTo,
          principalKey: params.principalKey,
          user: params.user,
          suiVaultId: params.suiVaultId,
          stellarOwnerAddress: params.stellarOwnerAddress,
        });
        const hInfo = ownStellar.address
          ? await this.inspectStellarAccountOnHorizon(ownStellar.address)
          : null;
        const reserveAfter = hInfo?.exists
          ? Math.max(0, 1 + (hInfo.subentryCount + 1) * 0.5 + 0.15 - hInfo.nativeBalanceXlm)
          : 1.65;
        const landedXlm = Number(xlmQuote.minAmountOutFormatted || xlmQuote.amountOutFormatted);
        const convertableXlm = Math.max(0, Number((landedXlm - reserveAfter).toFixed(4)));
        if (convertableXlm <= 0.1) {
          throw new Error(
            `Output (~${landedXlm} XLM) is too small to cover the one-time Stellar account/USDC trustline reserve (${reserveAfter.toFixed(2)} XLM) and convert to USDC. Increase the swap amount.`
          );
        }
        const estUsdcOut = await this.quoteStellarSdexStrictSend('XLM', 'USDC', convertableXlm);
        const minUsdcOut = Number((estUsdcOut * 0.985).toFixed(4));
        const sdexPlan: StellarSdexXlmToUsdcPlan = {
          destSymbol: 'USDC',
          destAmountUi: minUsdcOut,
          needsTrustline: !hInfo?.hasUsdcTrustline,
          estimatedSendXlm: Number((convertableXlm * 0.97).toFixed(4)),
          maxSendXlm: convertableXlm,
        };
        return {
          ok: true,
          routeKind: 'composed_dex_near_intents',
          routeSummary: `${xlmQuote.originToken.symbol} (${xlmQuote.originToken.blockchain.toUpperCase()}) → XLM (NEAR Intents) → USDC (Stellar SDEX · 0 Gas)`,
          dry,
          swapType: xlmQuote.swapType,
          originChain: xlmQuote.originToken.blockchain,
          originSymbol: xlmQuote.originToken.symbol,
          originAsset: xlmQuote.originToken.assetId,
          destinationChain: 'stellar',
          destinationSymbol: 'USDC',
          destinationAsset: destNative.assetId,
          amountInFormatted: xlmQuote.amountInFormatted,
          amountOutFormatted: estUsdcOut.toFixed(4),
          minAmountOutFormatted: minUsdcOut.toFixed(4),
          amountInUsd: xlmQuote.amountInUsd,
          amountOutUsd: estUsdcOut.toFixed(2),
          slippageBps: xlmQuote.slippageBps,
          timeEstimateSec: (xlmQuote.timeEstimateSec ?? 40) + 6,
          recipientDisplay: xlmQuote.recipientDisplay,
          warnings: [
            ...xlmQuote.warnings,
            `Bridges via XLM then auto-adds your Stellar USDC trustline & converts to USDC on Stellar SDEX (0 gas).`,
          ],
          nearIntentsQuote: xlmQuote,
          postBridgeStellarSdexConvert: sdexPlan,
        };
      }
    }

    // -------------------------------------------------------------------------
    // MODE 3: COMPOSED DEX (unsupported side only) + NEAR INTENTS (cross-chain)
    // -------------------------------------------------------------------------
    let effectiveOriginAsset = originNative ? originNative.assetId : 'USDC';
    let effectiveOriginChain = originNative ? originNative.blockchain : 'sui';
    let effectiveAmount = amountNum;
    let preBridgeSuiSwap: NearIntentsPreBridgeSuiSwap | null = null;
    let preBridgeFromDecimals = 9;
    let displayOriginSymbol = originNative ? originNative.symbol : originMeta.symbolGuess;

    // 3A. Origin is a Sui DEX token not listed on NEAR Intents (e.g. DEEP, WAL, CETUS, LOFI)
    if (needsOriginSuiDex) {
      const preQuote = await this.suiSpotQuoteFn({
        fromAsset: originMeta.cleanRef,
        toAsset: SUI_USDC_MAINNET_TYPE,
        amount: amountNum,
        slippageBps: Math.max(slippageBps, 120),
      });
      if (!dry) {
        await this.assertSufficientOriginBalanceOnChain({
          chain: 'sui',
          symbol: preQuote.fromToken.symbol || originMeta.symbolGuess,
          coinType: preQuote.fromToken.coinType || originMeta.cleanRef,
          requiredAmount: amountNum,
          user: params.user,
          suiVaultId: params.suiVaultId || params.user?.agentId || null,
        });
      }
      // Use conservative minOutput so the subsequent NEAR Intents USDC deposit never underflows
      const safeBridgeUsdcIn = Number(preQuote.bestRoute.minOutput.toFixed(6));
      if (!Number.isFinite(safeBridgeUsdcIn) || safeBridgeUsdcIn <= 0) {
        throw new Error(
          `Could not quote ${amountNum} ${originMeta.symbolGuess} -> USDC on Sui DEX for cross-chain routing.`
        );
      }
      displayOriginSymbol = preQuote.fromToken.symbol || originMeta.symbolGuess;
      preBridgeFromDecimals = Number.isFinite(Number(preQuote.fromToken.decimals))
        ? Number(preQuote.fromToken.decimals)
        : 9;
      effectiveOriginAsset = 'USDC';
      effectiveOriginChain = 'sui';
      effectiveAmount = safeBridgeUsdcIn;
      preBridgeSuiSwap = {
        network: 'mainnet',
        fromAsset: preQuote.fromToken.coinType || originMeta.cleanRef,
        fromSymbol: displayOriginSymbol,
        fromAmountUi: amountNum,
        toBridgeSymbol: 'USDC',
        toBridgeCoinType: SUI_USDC_MAINNET_TYPE,
        estimatedBridgeInUi: Number(preQuote.bestRoute.estimatedOutput.toFixed(6)),
        minBridgeInUi: safeBridgeUsdcIn,
        dexProtocol: preQuote.bestRoute.protocol,
      };
    }

    // 3B. Destination is a Sui DEX token not listed on NEAR Intents (e.g. DEEP, WAL, CETUS)
    const effectiveDestAsset = destNative ? destNative.assetId : 'USDC';
    const effectiveDestChain = destNative ? destNative.blockchain : 'sui';

    const suiVaultId =
      params.suiVaultId ||
      params.user?.agentId ||
      (await this.resolveUserOwnAddressForChain({ chain: 'sui', user: params.user })).address ||
      null;

    if (needsDestSuiDex && !suiVaultId) {
      throw new Error(
        'Your Sui Vault address is required to receive bridged USDC before converting on Sui DEX.'
      );
    }

    // When origin is a Sui DEX token (e.g. LOFI -> USDC -> XLM), fuse the pre-bridge Sui DEX swap
    // + NEAR Intents USDC deposit into ONE single atomic Sui PTB (`prePlannedSuiAtomicTopUp`) so
    // the user doesn't wait for 2 sequential transactions OR hit a false 0 USDC balance check!
    const preBridgeAtomicTopUp: SuiAtomicTopUpPlan | null = preBridgeSuiSwap
      ? {
          mode: 'full_swap',
          fundingSymbol: preBridgeSuiSwap.fromSymbol,
          fundingCoinType: preBridgeSuiSwap.fromAsset,
          fundingDecimals: preBridgeFromDecimals,
          fundingAmountUi: preBridgeSuiSwap.fromAmountUi,
          fundingAmountBaseUnits: decimalToBaseUnits(
            preBridgeSuiSwap.fromAmountUi,
            preBridgeFromDecimals
          ),
          targetSymbol: 'USDC',
          targetCoinType: SUI_USDC_MAINNET_TYPE,
          targetDecimals: 6,
          requiredTargetUi: preBridgeSuiSwap.minBridgeInUi,
          requiredTargetBaseUnits: decimalToBaseUnits(preBridgeSuiSwap.minBridgeInUi, 6),
          existingTargetUsedUi: 0,
          existingTargetUsedBaseUnits: '0',
          swapTargetNeededUi: preBridgeSuiSwap.minBridgeInUi,
          estimatedSwapOutputUi: preBridgeSuiSwap.estimatedBridgeInUi,
          minSwapOutputUi: preBridgeSuiSwap.minBridgeInUi,
          dexProtocol: preBridgeSuiSwap.dexProtocol as any,
          slippageBps: Math.max(slippageBps, 120),
          summary: `Swap ${preBridgeSuiSwap.fromAmountUi} ${preBridgeSuiSwap.fromSymbol} → ~${preBridgeSuiSwap.estimatedBridgeInUi} USDC & fund NEAR Intents deposit in 1 atomic PTB`,
        }
      : null;

    const niQuote = await this.requestQuote({
      originAsset: effectiveOriginAsset,
      originChain: effectiveOriginChain,
      destinationAsset: effectiveDestAsset,
      destinationChain: effectiveDestChain,
      amount: effectiveAmount,
      swapType: needsOriginSuiDex ? 'EXACT_INPUT' : swapType,
      slippageBps,
      dry,
      recipient: needsDestSuiDex ? suiVaultId : params.recipient,
      refundTo: needsOriginSuiDex ? suiVaultId : params.refundTo,
      principalKey: params.principalKey,
      user: params.user,
      suiVaultId,
      stellarOwnerAddress: params.stellarOwnerAddress,
      preferredFundingAsset: params.preferredFundingAsset || null,
      ...(preBridgeAtomicTopUp
        ? {
            prePlannedSuiAtomicTopUp: preBridgeAtomicTopUp,
            skipSuiOriginBalanceCheck: true,
          }
        : {}),
    });

    let postBridgeSuiSend: NearIntentsPostBridgeSuiSend | null = null;
    let displayDestSymbol = destNative ? destNative.symbol : destMeta.symbolGuess;
    let finalOutFormatted = niQuote.amountOutFormatted;
    let finalMinOutFormatted = niQuote.minAmountOutFormatted;
    let finalRecipientDisplay = niQuote.recipientDisplay;

    if (needsDestSuiDex && suiVaultId) {
      const landedUsdc = Number(niQuote.minAmountOutFormatted || niQuote.amountOutFormatted);
      const postQuote = await this.suiSpotQuoteFn({
        fromAsset: SUI_USDC_MAINNET_TYPE,
        toAsset: destMeta.cleanRef,
        amount: Math.max(0.01, landedUsdc),
        slippageBps: Math.max(slippageBps, 150),
      });
      displayDestSymbol = postQuote.toToken.symbol || destMeta.symbolGuess;
      finalOutFormatted = postQuote.bestRoute.estimatedOutput.toFixed(6).replace(/\.?0+$/, '');
      finalMinOutFormatted = postQuote.bestRoute.minOutput.toFixed(6).replace(/\.?0+$/, '');

      const hasExplicitExternalDest = Boolean(
        params.recipient && params.recipient.trim() && params.recipient.trim() !== suiVaultId
      );
      let finalRecipientAddr = suiVaultId;
      let finalRecipientHandle: string | null = null;
      let finalRecipientDomain: string | null = null;
      if (hasExplicitExternalDest) {
        const resolved = await resolveCrossChainRecipient({
          rawRecipient: String(params.recipient).trim(),
          chain: 'sui',
          network: 'mainnet',
          user: params.user || null,
        }).catch(() => null);
        if (resolved && (resolved.status === 'resolved' || resolved.status === 'raw_address')) {
          finalRecipientAddr = resolved.targetAddress;
          finalRecipientHandle = resolved.status === 'resolved' ? resolved.handle : null;
          finalRecipientDomain = resolved.status === 'resolved' ? resolved.domain : null;
          finalRecipientDisplay = resolved.displayLabel;
        }
      } else {
        finalRecipientDisplay = `Your Sui Vault (${shortCrossChainAddress(suiVaultId)})`;
      }

      postBridgeSuiSend = {
        network: 'mainnet',
        suiVaultId,
        bridgedSymbol: 'USDC',
        bridgedCoinType: SUI_USDC_MAINNET_TYPE,
        bridgedAmountUi: Number(landedUsdc.toFixed(6)),
        desiredAsset: postQuote.toToken.coinType || destMeta.cleanRef,
        desiredSymbol: displayDestSymbol,
        needsSuiDexSwap: true,
        skipFinalTransfer: !hasExplicitExternalDest,
        estimatedFinalOutputUi: Number(postQuote.bestRoute.estimatedOutput.toFixed(6)),
        transferAmountUi: Number(postQuote.bestRoute.minOutput.toFixed(6)),
        finalRecipientAddress: finalRecipientAddr,
        finalRecipientHandle,
        finalRecipientDomain,
        finalRecipientDisplay,
      };
    }

    const hops: string[] = [`${displayOriginSymbol} (${(originChain || effectiveOriginChain).toUpperCase()})`];
    if (preBridgeSuiSwap) {
      hops.push(`USDC (Sui DEX · ${preBridgeSuiSwap.dexProtocol})`);
    }
    hops.push(
      `${niQuote.destinationToken.symbol} (${niQuote.destinationToken.blockchain.toUpperCase()} · NEAR Intents)`
    );
    if (postBridgeSuiSend) {
      hops.push(`${displayDestSymbol} (Sui DEX)`);
    }

    return {
      ok: true,
      routeKind: 'composed_dex_near_intents',
      routeSummary: hops.join(' → '),
      dry,
      swapType: niQuote.swapType,
      originChain: originChain || effectiveOriginChain,
      originSymbol: displayOriginSymbol,
      originAsset: originMeta.cleanRef,
      destinationChain: destChain || effectiveDestChain,
      destinationSymbol: displayDestSymbol,
      destinationAsset: destMeta.cleanRef,
      amountInFormatted: needsOriginSuiDex ? String(amountNum) : niQuote.amountInFormatted,
      amountOutFormatted: finalOutFormatted,
      minAmountOutFormatted: finalMinOutFormatted,
      amountInUsd: niQuote.amountInUsd,
      amountOutUsd: niQuote.amountOutUsd,
      slippageBps: niQuote.slippageBps,
      timeEstimateSec:
        (niQuote.timeEstimateSec ?? 40) + (preBridgeSuiSwap ? 4 : 0) + (postBridgeSuiSend ? 4 : 0),
      recipientDisplay: finalRecipientDisplay,
      warnings: niQuote.warnings,
      nearIntentsQuote: niQuote,
      preBridgeSuiSwap,
      postBridgeSuiSend,
    };
  }
}

export const nearIntentsServiceSingleton = new NearIntentsService();
