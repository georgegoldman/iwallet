import crypto from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  Account,
  Asset,
  BASE_FEE,
  Keypair,
  Memo,
  Operation,
  Transaction,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { sb } from '../supabase.js';
import type { AuthUser } from '../auth/user-context.js';
import {
  SUI_USDC_MAINNET_TYPE,
  getNearIntentsApiBaseUrl,
  getNearIntentsApiKey,
  getNearIntentsAppFees,
  getSolanaCluster,
  getStellarEnvironmentConfig,
  getStellarHorizonUrl,
  getStellarMaxFeeBumpStroops,
  getStellarNetworkPassphrase,
  getStellarRelayerSecretKey,
  getStellarUsdcIssuer,
  isValidStellarAccountId,
  isValidStellarContractId,
} from '../utils/constants.js';
import {
  isValidSolanaBase58Address,
  lookupCrossChainBindingForUser,
  resolveCrossChainRecipient,
  shortCrossChainAddress,
} from '../cross-chain/cross-chain-directory.js';
import {
  deriveStellarVaultContractId,
  resolveBoundStellarOwnerForUser,
} from '../stellar/stellar-vault.service.js';
import { resolveBoundSolanaOwnerForUser } from '../solana/solana-vault.service.js';

export interface NearIntentsToken {
  assetId: string;
  decimals: number;
  blockchain: string;
  symbol: string;
  price: number | null;
  priceUpdatedAt?: string | null;
  contractAddress?: string | null;
  coingeckoId?: string | null;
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
    }
  | {
      rail: 'stellar_memo_payment';
      network: 'mainnet';
      ownerAddress: string;
      vaultContractId: string | null;
      tokenContractId: string;
      symbol: string;
      decimals: number;
      depositAddress: string;
      depositMemo: string;
      memoType: 'id' | 'text';
      amountBaseUnits: string;
      amountFormatted: string;
      ownerSpendableBalance: number;
      needsVaultWithdrawFirst: boolean;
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

export interface NearIntentsQuoteResult {
  ok: true;
  dry: boolean;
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
  originTxHashes: string[];
  destinationTxHashes: string[];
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
  XLM: 'stellar',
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
      return /^0x[0-9a-fA-F]{40}$/.test(a);
    case 'near':
      return /^[a-z0-9._-]{2,64}$/.test(a);
    case 'btc':
      return /^(?:bc1[a-z0-9]{25,62}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$/.test(a);
    default:
      return a.length >= 16 && !/\s/.test(a);
  }
}

@Injectable()
export class NearIntentsService {
  private readonly fetchImpl: typeof fetch;
  private cachedTokens: { expiresAt: number; items: NearIntentsToken[] } | null = null;
  private readonly activeSwapsByDeposit = new Map<string, NearIntentsSwapRecord>();

  constructor(fetchOverride?: typeof fetch) {
    this.fetchImpl = fetchOverride ?? globalThis.fetch.bind(globalThis);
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
        list = (Array.isArray(raw) ? raw : [])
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
        exists: false,
        nativeBalanceXlm: 0,
        spendableXlm: 0,
        hasUsdcTrustline: false,
        usdcBalance: 0,
        subentryCount: 0,
      };
    }
  }

  private async resolveUserOwnAddressForChain(params: {
    chain: string;
    user?: AuthUser | null;
    suiVaultId?: string | null;
    stellarOwnerAddress?: string | null;
    solanaOwnerAddress?: string | null;
  }): Promise<{ address: string | null; vaultAddress?: string | null }> {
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
      let owner =
        params.stellarOwnerAddress && isValidStellarAccountId(params.stellarOwnerAddress)
          ? params.stellarOwnerAddress.trim()
          : resolveBoundStellarOwnerForUser(keys);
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
      const vaultAddress =
        envCfg.factoryContractId && envCfg.networkPassphrase
          ? deriveStellarVaultContractId(envCfg.factoryContractId, owner, envCfg.networkPassphrase)
          : null;
      // 1Click requires Classic G... address for Stellar recipient & refundTo
      return { address: owner, vaultAddress };
    }

    if (chain === 'sol') {
      let owner =
        params.solanaOwnerAddress && isValidSolanaBase58Address(params.solanaOwnerAddress)
          ? params.solanaOwnerAddress.trim()
          : resolveBoundSolanaOwnerForUser(keys);
      if (!owner && keys.length > 0) {
        const d1 = await lookupCrossChainBindingForUser({
          chain: 'solana',
          network: getSolanaCluster(),
          keys,
        }).catch(() => null);
        if (d1?.owner_address && isValidSolanaBase58Address(d1.owner_address)) {
          owner = d1.owner_address;
        }
      }
      return { address: owner || null };
    }

    return { address: null };
  }

  async requestQuote(params: {
    originAsset: string;
    originChain?: string;
    destinationAsset: string;
    destinationChain?: string;
    amount: string | number;
    slippageBps?: number;
    dry?: boolean;
    recipient?: string | null;
    refundTo?: string | null;
    principalKey: string;
    user?: AuthUser | null;
    suiVaultId?: string | null;
    stellarOwnerAddress?: string | null;
    solanaOwnerAddress?: string | null;
  }): Promise<NearIntentsQuoteResult> {
    const dry = params.dry !== false;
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

    const amountBaseUnits = decimalToBaseUnits(params.amount, originToken.decimals);
    const depositMode: 'SIMPLE' | 'MEMO' = MEMO_REQUIRED_CHAINS.has(originToken.blockchain)
      ? 'MEMO'
      : 'SIMPLE';

    // 1. Resolve recipient address (supports @username / <name>.iwallet.sui across Sui, Stellar, Solana!)
    let recipientAddress = String(params.recipient || '').trim();
    let recipientHandle: string | null = null;
    let recipientDisplay = '';

    if (recipientAddress) {
      const looksLikeHandle =
        recipientAddress.startsWith('@') ||
        recipientAddress.toLowerCase().endsWith('.sui') ||
        !isAddressValidForNearIntentsChain(destinationToken.blockchain, recipientAddress);

      if (
        looksLikeHandle &&
        (destinationToken.blockchain === 'sui' ||
          destinationToken.blockchain === 'stellar' ||
          destinationToken.blockchain === 'sol')
      ) {
        const xcChain =
          destinationToken.blockchain === 'sol'
            ? 'solana'
            : (destinationToken.blockchain as 'sui' | 'stellar');
        const xcNetwork =
          xcChain === 'stellar'
            ? 'mainnet'
            : xcChain === 'solana'
              ? 'mainnet-beta'
              : 'mainnet';
        const resolved = await resolveCrossChainRecipient({
          rawRecipient: recipientAddress,
          chain: xcChain,
          network: xcNetwork,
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
        solanaOwnerAddress: params.solanaOwnerAddress,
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

    // 2. Resolve refundTo address on origin chain
    let refundTo = String(params.refundTo || '').trim();
    let originStellarVaultId: string | null = null;
    if (!refundTo) {
      const ownOrigin = await this.resolveUserOwnAddressForChain({
        chain: originToken.blockchain,
        user: params.user,
        suiVaultId: params.suiVaultId,
        stellarOwnerAddress: params.stellarOwnerAddress,
        solanaOwnerAddress: params.solanaOwnerAddress,
      });
      refundTo = ownOrigin.address || '';
      originStellarVaultId = ownOrigin.vaultAddress || null;
    } else if (originToken.blockchain === 'stellar' && isValidStellarAccountId(refundTo)) {
      const envCfg = getStellarEnvironmentConfig('mainnet');
      if (envCfg.factoryContractId && envCfg.networkPassphrase) {
        originStellarVaultId = deriveStellarVaultContractId(
          envCfg.factoryContractId,
          refundTo,
          envCfg.networkPassphrase
        );
      }
    }

    if (!refundTo || !isAddressValidForNearIntentsChain(originToken.blockchain, refundTo)) {
      if (dry && originToken.blockchain !== 'sui' && originToken.blockchain !== 'stellar') {
        // For dry price previews on external origin chains (e.g. Base/ETH/SOL -> Sui), allow caller to supply refundTo on live swap
        throw new Error(
          `Provide a ${originToken.blockchain.toUpperCase()} refund address (your sending wallet on ${originToken.blockchain.toUpperCase()}) so refunds return safely if a swap expires.`
        );
      }
      throw new Error(
        `No valid ${originToken.blockchain.toUpperCase()} refund/sender address found. Make sure your ${originToken.blockchain.toUpperCase()} wallet is active or provide refundTo.`
      );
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
      swapType: 'EXACT_INPUT',
      slippageTolerance: slippageBps,
      originAsset: originToken.assetId,
      depositType: 'ORIGIN_CHAIN',
      destinationAsset: destinationToken.assetId,
      amount: amountBaseUnits,
      refundTo,
      refundType: 'ORIGIN_CHAIN',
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
    const minAmountOut = String(q.minAmountOut || q.amountOut || '0');
    const minAmountOutFormatted = baseUnitsToFormatted(minAmountOut, destinationToken.decimals);
    const amountInFormatted =
      String(q.amountInFormatted || '').trim() ||
      baseUnitsToFormatted(String(q.amountIn || amountBaseUnits), originToken.decimals);
    const amountOutFormatted =
      String(q.amountOutFormatted || '').trim() ||
      baseUnitsToFormatted(String(q.amountOut || '0'), destinationToken.decimals);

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
            : '0x2::sui::SUI';
        fundingPlan = {
          rail: 'sui_vault',
          network: 'mainnet',
          coinType,
          symbol: originToken.symbol.toUpperCase(),
          decimals: originToken.decimals,
          depositAddress,
          amountBaseUnits: String(q.amountIn || amountBaseUnits),
          amountFormatted: amountInFormatted,
        };
      } else if (originToken.blockchain === 'stellar' && depositMemo) {
        const envCfg = getStellarEnvironmentConfig('mainnet');
        const ownerInfo = await this.inspectStellarAccountOnHorizon(refundTo);
        const amountUiNum = Number(amountInFormatted);
        const isXlm = originToken.symbol.toUpperCase() === 'XLM';
        const ownerSpendableBalance = isXlm ? ownerInfo.spendableXlm : ownerInfo.usdcBalance;
        const tokenContractId = isXlm ? envCfg.nativeSacId : envCfg.usdcSacId;
        fundingPlan = {
          rail: 'stellar_memo_payment',
          network: 'mainnet',
          ownerAddress: refundTo,
          vaultContractId: originStellarVaultId,
          tokenContractId,
          symbol: originToken.symbol.toUpperCase(),
          decimals: originToken.decimals,
          depositAddress,
          depositMemo,
          memoType: /^\d+$/.test(depositMemo) ? 'id' : 'text',
          amountBaseUnits: String(q.amountIn || amountBaseUnits),
          amountFormatted: amountInFormatted,
          ownerSpendableBalance,
          needsVaultWithdrawFirst: ownerSpendableBalance + 1e-7 < amountUiNum,
        };
      } else {
        fundingPlan = {
          rail: 'external_deposit',
          blockchain: originToken.blockchain,
          symbol: originToken.symbol,
          decimals: originToken.decimals,
          depositAddress,
          depositMemo,
          amountBaseUnits: String(q.amountIn || amountBaseUnits),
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
        amount_in: String(q.amountIn || amountBaseUnits),
        amount_in_formatted: amountInFormatted,
        amount_in_usd: q.amountInUsd ? String(q.amountInUsd) : null,
        destination_chain: destinationToken.blockchain,
        destination_asset_id: destinationToken.assetId,
        destination_symbol: destinationToken.symbol,
        destination_decimals: destinationToken.decimals,
        amount_out: String(q.amountOut || '0'),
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
        await sb.from('near_intents_swaps').upsert(record, { onConflict: 'id' });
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
      swapId,
      correlationId,
      originToken,
      destinationToken,
      amountIn: String(q.amountIn || amountBaseUnits),
      amountInFormatted,
      amountInUsd: q.amountInUsd ? String(q.amountInUsd) : null,
      amountOut: String(q.amountOut || '0'),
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
    try {
      const { data } = await sb
        .from('near_intents_swaps')
        .select('*')
        .eq('principal_key', principalKey)
        .order('created_at', { ascending: false })
        .limit(safeLimit);
      return Array.isArray(data) ? (data as NearIntentsSwapRecord[]) : [];
    } catch {
      return Array.from(this.activeSwapsByDeposit.values())
        .filter((s) => s.principal_key === principalKey)
        .slice(0, safeLimit);
    }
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

    const status = String(data?.status || existing?.status || 'PENDING_DEPOSIT').toUpperCase();
    const details = data?.swapDetails || {};
    const originTxHashes: string[] = Array.isArray(details.originChainTxHashes)
      ? details.originChainTxHashes.map((t: any) => String(t?.hash || t || '')).filter(Boolean)
      : existing?.origin_tx_hash
        ? [existing.origin_tx_hash]
        : [];
    const destinationTxHashes: string[] = Array.isArray(details.destinationChainTxHashes)
      ? details.destinationChainTxHashes.map((t: any) => String(t?.hash || t || '')).filter(Boolean)
      : [];

    const originChain = existing?.origin_chain || null;
    const destinationChain = existing?.destination_chain || null;
    const updatedAt = String(data?.updatedAt || new Date().toISOString());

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
      originSymbol: existing?.origin_symbol || null,
      destinationSymbol: existing?.destination_symbol || null,
      amountInFormatted:
        details.amountInFormatted || existing?.amount_in_formatted || null,
      amountOutFormatted:
        details.amountOutFormatted || existing?.amount_out_formatted || null,
      originTxHashes,
      destinationTxHashes,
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
}

export const nearIntentsServiceSingleton = new NearIntentsService();
