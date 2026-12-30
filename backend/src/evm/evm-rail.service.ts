import { Inject, Injectable, Optional } from '@nestjs/common';
import type { AuthUser } from '../auth/user-context.js';
import {
  bindEvmAccountForAuthenticatedUser,
  lookupCrossChainBindingForUser,
  resolveCrossChainRecipient,
} from '../cross-chain/cross-chain-directory.js';
import {
  buildPlatformFeeReceipt,
  computePlatformFeeBigInt,
  recordPlatformFeeEvent,
  resolveAssetNotionalUsd,
  type PlatformFeeReceipt,
} from '../fees/platform-fee.js';
import { getEvmFeeTreasuryAddress } from '../utils/constants.js';
import {
  CANONICAL_ZERO_DEPLOY_EVM_CONTRACTS,
  EVM_CHAIN_IDS,
  decimalToEvmRawUnits,
  encodeErc20BalanceOfCalldata,
  encodeErc20TransferCalldata,
  formatEvmRawUnits,
  getEvmChainConfig,
  isValidEvmAddress,
  normalizeEvmChainId,
  resolveEvmToken,
  toChecksumEvmAddress,
  type EvmChainConfig,
  type EvmChainId,
} from './evm-chains.js';

export interface EvmTokenBalanceItem {
  symbol: string;
  name: string;
  decimals: number;
  isNative: boolean;
  contractAddress: string | null;
  rawBalance: string;
  balance: number;
}

export interface EvmChainPortfolioSnapshot {
  chain: EvmChainId;
  chainId: number;
  name: string;
  nativeSymbol: string;
  explorerBaseUrl: string;
  address: string;
  rpcHealthy: boolean;
  balances: EvmTokenBalanceItem[];
  error?: string;
}

export interface PreparedZeroDeployEvmTransfer {
  chain: EvmChainId;
  chainId: number;
  deploymentMode: 'zero_deploy_mainnet';
  deploymentCostUsd: 0;
  fromAddress: string;
  recipientAddress: string;
  recipientDisplay: string;
  recipientHandle: string | null;
  asset: string;
  decimals: number;
  isNative: boolean;
  tokenContractAddress: string | null;
  grossAmount: number;
  netAmount: number;
  grossRaw: string;
  netRaw: string;
  platformFee: PlatformFeeReceipt;
  unsignedTx: {
    type: 'eip1559' | 'legacy';
    chainId: number;
    from: string;
    to: string;
    valueHex: string;
    data: string;
    nonce: number;
    gasLimitHex: string;
    gasPriceHex?: string;
    maxFeePerGasHex?: string;
    maxPriorityFeePerGasHex?: string;
  };
  optionalFeeTx: {
    to: string;
    valueHex: string;
    data: string;
    feeRaw: string;
    treasuryAddress: string;
  } | null;
  explorerBaseUrl: string;
}

export interface EvmRailServiceDeps {
  fetchFn?: typeof fetch;
  resolveRecipientFn?: typeof resolveCrossChainRecipient;
}

const ERC20_TRANSFER_TOPIC0 =
  '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

function toRpcHex(val: bigint): string {
  return `0x${(val < 0n ? 0n : val).toString(16)}`;
}

function parseRpcHexBigInt(raw: unknown): bigint {
  const s = String(raw || '').trim();
  if (!/^0x[0-9a-fA-F]+$/.test(s)) return 0n;
  return BigInt(s);
}

@Injectable()
export class EvmRailService {
  private readonly fetchImpl: typeof fetch;
  private readonly resolveRecipientImpl: typeof resolveCrossChainRecipient;

  constructor(@Optional() @Inject('EVM_RAIL_DEPS') deps?: EvmRailServiceDeps) {
    this.fetchImpl = deps?.fetchFn ?? fetch;
    this.resolveRecipientImpl = deps?.resolveRecipientFn ?? resolveCrossChainRecipient;
  }

  private async rpcCall<T = any>(
    chain: EvmChainId,
    method: string,
    params: unknown[],
    timeoutMs = 7_500
  ): Promise<T> {
    const cfg = getEvmChainConfig(chain);
    let lastError: Error | null = null;

    for (const url of cfg.rpcUrls) {
      try {
        const res = await this.fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method,
            params,
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) {
          lastError = new Error(`RPC HTTP ${res.status} on ${url}`);
          continue;
        }
        const json = (await res.json()) as { result?: T; error?: { message?: string } };
        if (json?.error) {
          lastError = new Error(json.error.message || `RPC error on ${method}`);
          continue;
        }
        return json.result as T;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
      }
    }

    throw lastError || new Error(`All RPC endpoints failed for ${chain} (${method}).`);
  }

  getRailStatus() {
    const chains = EVM_CHAIN_IDS.map((id) => {
      const cfg: EvmChainConfig = getEvmChainConfig(id);
      return {
        id: cfg.id,
        name: cfg.name,
        chainId: cfg.chainId,
        nativeSymbol: cfg.nativeSymbol,
        nearIntentsBlockchain: cfg.nearIntentsBlockchain,
        supportsEip1559: cfg.supportsEip1559,
        explorerBaseUrl: cfg.explorerBaseUrl,
        rpcUrl: cfg.rpcUrls[0] || null,
        deploymentMode: 'zero_deploy_mainnet' as const,
        deploymentCostUsd: 0,
        tokens: cfg.tokens.map((t) => ({
          symbol: t.symbol,
          decimals: t.decimals,
          isNative: t.isNative,
          contractAddress: t.contractAddress,
        })),
      };
    });

    return {
      ok: true,
      deploymentMode: 'zero_deploy_mainnet' as const,
      deploymentCostUsd: 0,
      unifiedAddressAcrossAllEvmChains: true,
      canonicalPreDeployedContracts: CANONICAL_ZERO_DEPLOY_EVM_CONTRACTS,
      feeTreasuryAddress: getEvmFeeTreasuryAddress(),
      chains,
    };
  }

  async bindEvmAddressForUser(params: {
    user: AuthUser;
    evmAddress: string;
    smartAccountAddress?: string | null;
  }) {
    if (!isValidEvmAddress(params.evmAddress)) {
      throw new Error('evmAddress must be a valid 20-byte 0x EVM address (40 hex characters).');
    }
    const checksummed = toChecksumEvmAddress(params.evmAddress);
    const binding = await bindEvmAccountForAuthenticatedUser({
      evmAddress: checksummed,
      smartAccountAddress: params.smartAccountAddress ?? null,
      user: {
        gmail: params.user.gmail,
        address: params.user.address,
        agentId: params.user.agentId,
        sub: params.user.sub,
      },
    });
    return {
      ok: true,
      deploymentMode: 'zero_deploy_mainnet' as const,
      deploymentCostUsd: 0,
      evmAddress: checksummed,
      activeChains: [...EVM_CHAIN_IDS],
      binding,
    };
  }

  async getBoundEvmAddressForUser(user: AuthUser): Promise<string | null> {
    const binding = await lookupCrossChainBindingForUser({
      chain: 'evm',
      network: 'mainnet',
      keys: [user.gmail, user.agentId, user.address, user.sub],
    });
    const addr = binding?.vault_address || binding?.owner_address || null;
    return addr && isValidEvmAddress(addr) ? toChecksumEvmAddress(addr) : null;
  }

  async getChainPortfolio(
    chain: EvmChainId,
    rawAddress: string
  ): Promise<EvmChainPortfolioSnapshot> {
    if (!isValidEvmAddress(rawAddress)) {
      throw new Error(`Invalid 20-byte EVM address: "${rawAddress}"`);
    }
    const address = toChecksumEvmAddress(rawAddress);
    const cfg = getEvmChainConfig(chain);

    try {
      const results = await Promise.all(
        cfg.tokens.map(async (tok): Promise<EvmTokenBalanceItem> => {
          if (tok.isNative) {
            const hex = await this.rpcCall<string>(chain, 'eth_getBalance', [address, 'latest']);
            const raw = parseRpcHexBigInt(hex);
            return {
              symbol: tok.symbol,
              name: tok.name,
              decimals: tok.decimals,
              isNative: true,
              contractAddress: null,
              rawBalance: raw.toString(),
              balance: formatEvmRawUnits(raw, tok.decimals),
            };
          }
          const callHex = await this.rpcCall<string>(chain, 'eth_call', [
            {
              to: tok.contractAddress,
              data: encodeErc20BalanceOfCalldata(address),
            },
            'latest',
          ]);
          const raw = parseRpcHexBigInt(callHex);
          return {
            symbol: tok.symbol,
            name: tok.name,
            decimals: tok.decimals,
            isNative: false,
            contractAddress: tok.contractAddress,
            rawBalance: raw.toString(),
            balance: formatEvmRawUnits(raw, tok.decimals),
          };
        })
      );

      return {
        chain: cfg.id,
        chainId: cfg.chainId,
        name: cfg.name,
        nativeSymbol: cfg.nativeSymbol,
        explorerBaseUrl: cfg.explorerBaseUrl,
        address,
        rpcHealthy: true,
        balances: results,
      };
    } catch (err) {
      return {
        chain: cfg.id,
        chainId: cfg.chainId,
        name: cfg.name,
        nativeSymbol: cfg.nativeSymbol,
        explorerBaseUrl: cfg.explorerBaseUrl,
        address,
        rpcHealthy: false,
        balances: cfg.tokens.map((tok) => ({
          symbol: tok.symbol,
          name: tok.name,
          decimals: tok.decimals,
          isNative: tok.isNative,
          contractAddress: tok.contractAddress,
          rawBalance: '0',
          balance: 0,
        })),
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async getMultiChainPortfolio(
    rawAddress: string,
    chains: readonly EvmChainId[] = EVM_CHAIN_IDS
  ): Promise<{
    ok: true;
    deploymentMode: 'zero_deploy_mainnet';
    deploymentCostUsd: 0;
    address: string;
    chains: EvmChainPortfolioSnapshot[];
  }> {
    if (!isValidEvmAddress(rawAddress)) {
      throw new Error(`Invalid 20-byte EVM address: "${rawAddress}"`);
    }
    const address = toChecksumEvmAddress(rawAddress);
    const snapshots = await Promise.all(chains.map((c) => this.getChainPortfolio(c, address)));
    return {
      ok: true,
      deploymentMode: 'zero_deploy_mainnet',
      deploymentCostUsd: 0,
      address,
      chains: snapshots,
    };
  }

  async fetchTokenBalanceRaw(
    chain: EvmChainId,
    rawAddress: string,
    assetSymbol: string
  ): Promise<bigint | null> {
    if (!isValidEvmAddress(rawAddress)) return null;
    const address = toChecksumEvmAddress(rawAddress);
    const tok = resolveEvmToken(chain, assetSymbol);
    if (!tok) return null;
    try {
      if (tok.isNative) {
        const hex = await this.rpcCall<string>(chain, 'eth_getBalance', [address, 'latest']);
        return parseRpcHexBigInt(hex);
      }
      const hex = await this.rpcCall<string>(chain, 'eth_call', [
        { to: tok.contractAddress, data: encodeErc20BalanceOfCalldata(address) },
        'latest',
      ]);
      return parseRpcHexBigInt(hex);
    } catch {
      return null;
    }
  }

  /**
   * Detects incoming direct native or ERC-20 deposits on Polygon, Base, BNB Chain, or Arbitrum
   * for auto-closing `/pay/@username` invoices (uses ERC-20 Transfer logs for exact txHash +
   * balance-delta fallback for native transfers).
   */
  async detectIncomingTransfer(params: {
    chain: EvmChainId;
    recipientAddress: string;
    asset: string;
    expectedAmount: number;
    baselineBalanceRaw: string | null;
  }): Promise<{ txHash: string | null; paidAmount: number } | null> {
    const tok = resolveEvmToken(params.chain, params.asset);
    if (!tok || !isValidEvmAddress(params.recipientAddress)) return null;
    const recipient = toChecksumEvmAddress(params.recipientAddress);
    const expectedRaw = decimalToEvmRawUnits(params.expectedAmount, tok.decimals);
    const minAcceptableRaw = (expectedRaw * 995n) / 1000n;

    // 1. For ERC-20 transfers, query recent Transfer(from, to, value) logs to capture exact txHash
    if (!tok.isNative && tok.contractAddress) {
      try {
        const latestBlockHex = await this.rpcCall<string>(params.chain, 'eth_blockNumber', []);
        const latestBlock = parseRpcHexBigInt(latestBlockHex);
        const fromBlock = latestBlock > 600n ? latestBlock - 600n : 0n;
        const toTopic = `0x${recipient.slice(2).toLowerCase().padStart(64, '0')}`;
        const logs = await this.rpcCall<
          Array<{ transactionHash?: string; data?: string }>
        >(params.chain, 'eth_getLogs', [
          {
            fromBlock: toRpcHex(fromBlock),
            toBlock: 'latest',
            address: tok.contractAddress,
            topics: [ERC20_TRANSFER_TOPIC0, null, toTopic],
          },
        ]);
        if (Array.isArray(logs)) {
          for (let i = logs.length - 1; i >= 0; i -= 1) {
            const log = logs[i]!;
            const valRaw = parseRpcHexBigInt(log.data);
            if (valRaw >= minAcceptableRaw && valRaw > 0n) {
              return {
                txHash: log.transactionHash || null,
                paidAmount: formatEvmRawUnits(valRaw, tok.decimals),
              };
            }
          }
        }
      } catch {
        // Fall through to balance-delta check below
      }
    }

    // 2. Balance-delta fallback against invoice creation baseline (works for both native & ERC-20)
    if (params.baselineBalanceRaw !== null) {
      const currentRaw = await this.fetchTokenBalanceRaw(params.chain, recipient, tok.symbol);
      if (currentRaw !== null) {
        const delta = currentRaw - BigInt(params.baselineBalanceRaw);
        if (delta >= minAcceptableRaw && delta > 0n) {
          return {
            txHash: null,
            paidAmount: formatEvmRawUnits(delta, tok.decimals),
          };
        }
      }
    }

    return null;
  }

  /**
   * Prepares an unsigned $0-deployment Mainnet EVM transfer (native or ERC-20) on
   * Polygon, Base, BNB Chain, or Arbitrum with live nonce, gas estimate, and progressive tiered fee.
   */
  async prepareZeroDeployTransfer(params: {
    chain: string;
    fromAddress: string;
    recipient: string;
    asset: string;
    amount: number;
    user?: AuthUser | null;
  }): Promise<PreparedZeroDeployEvmTransfer> {
    const chain = normalizeEvmChainId(params.chain);
    if (!chain) {
      throw new Error(
        `Unsupported EVM chain "${params.chain}". Supported: polygon, base, bnb, arbitrum.`
      );
    }
    if (!isValidEvmAddress(params.fromAddress)) {
      throw new Error('fromAddress must be a valid 20-byte 0x EVM address.');
    }
    const from = toChecksumEvmAddress(params.fromAddress);

    const tok = resolveEvmToken(chain, params.asset);
    if (!tok) {
      throw new Error(`Unsupported asset "${params.asset}" on ${chain}.`);
    }

    const amount = Number(params.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error('Transfer amount must be a positive number.');
    }

    const resolved = await this.resolveRecipientImpl({
      rawRecipient: params.recipient,
      chain,
      network: 'mainnet',
      user: params.user ?? null,
    });
    if (resolved.status !== 'resolved' && resolved.status !== 'raw_address') {
      throw new Error(resolved.message);
    }
    const recipientAddress = toChecksumEvmAddress(resolved.targetAddress);
    const recipientHandle = resolved.status === 'resolved' ? resolved.handle : null;

    const cfg = getEvmChainConfig(chain);
    const grossRaw = decimalToEvmRawUnits(amount, tok.decimals);
    const notionalUsd = await resolveAssetNotionalUsd({ symbol: tok.symbol, amount });
    const feeCalc = computePlatformFeeBigInt(grossRaw, {
      notionalUsd,
      service: 'transfer',
    });

    const treasury = getEvmFeeTreasuryAddress();
    const isSelfFee = Boolean(
      treasury &&
        (treasury.toLowerCase() === from.toLowerCase() ||
          treasury.toLowerCase() === recipientAddress.toLowerCase())
    );
    const collectFee = Boolean(feeCalc.enabled && feeCalc.feeRaw > 0n && treasury && !isSelfFee);
    const netRaw = collectFee ? feeCalc.netRaw : grossRaw;

    const toField = tok.isNative ? recipientAddress : tok.contractAddress!;
    const valueBig = tok.isNative ? netRaw : 0n;
    const dataField = tok.isNative ? '0x' : encodeErc20TransferCalldata(recipientAddress, netRaw);

    const [nonceHex, gasPriceHex] = await Promise.all([
      this.rpcCall<string>(chain, 'eth_getTransactionCount', [from, 'pending']),
      this.rpcCall<string>(chain, 'eth_gasPrice', []),
    ]);

    let gasLimit = tok.isNative ? 21_000n : 65_000n;
    try {
      const estHex = await this.rpcCall<string>(chain, 'eth_estimateGas', [
        { from, to: toField, value: toRpcHex(valueBig), data: dataField },
      ]);
      const est = parseRpcHexBigInt(estHex);
      if (est > 0n) {
        gasLimit = (est * 120n) / 100n; // +20% safety buffer
      }
    } catch {
      // Keep conservative standard gasLimit when sender balance is still 0 (pre-funding preview)
    }

    const gasPrice = parseRpcHexBigInt(gasPriceHex) || 1_000_000_000n;
    let priorityFee = gasPrice / 10n;
    if (cfg.supportsEip1559) {
      try {
        const prioHex = await this.rpcCall<string>(chain, 'eth_maxPriorityFeePerGas', []);
        const parsedPrio = parseRpcHexBigInt(prioHex);
        if (parsedPrio > 0n) priorityFee = parsedPrio;
      } catch {
        // Fallback to 10% of gasPrice
      }
    }
    const maxFeePerGas = gasPrice * 2n + priorityFee;

    const platformFee = buildPlatformFeeReceipt({
      chain: 'polygon',
      environment: `${chain}:mainnet`,
      service: 'transfer',
      asset: tok.symbol,
      decimals: tok.decimals,
      grossAmount: amount,
      notionalUsd,
      treasuryAddress: treasury,
      collectedOnChain: false,
      reference: recipientHandle || recipientAddress,
    });

    const optionalFeeTx =
      collectFee && treasury
        ? {
            to: tok.isNative ? toChecksumEvmAddress(treasury) : tok.contractAddress!,
            valueHex: tok.isNative ? toRpcHex(feeCalc.feeRaw) : '0x0',
            data: tok.isNative
              ? '0x'
              : encodeErc20TransferCalldata(toChecksumEvmAddress(treasury), feeCalc.feeRaw),
            feeRaw: feeCalc.feeRaw.toString(),
            treasuryAddress: toChecksumEvmAddress(treasury),
          }
        : null;

    return {
      chain: cfg.id,
      chainId: cfg.chainId,
      deploymentMode: 'zero_deploy_mainnet',
      deploymentCostUsd: 0,
      fromAddress: from,
      recipientAddress,
      recipientDisplay: resolved.displayLabel,
      recipientHandle,
      asset: tok.symbol,
      decimals: tok.decimals,
      isNative: tok.isNative,
      tokenContractAddress: tok.contractAddress,
      grossAmount: amount,
      netAmount: formatEvmRawUnits(netRaw, tok.decimals),
      grossRaw: grossRaw.toString(),
      netRaw: netRaw.toString(),
      platformFee,
      unsignedTx: cfg.supportsEip1559
        ? {
            type: 'eip1559',
            chainId: cfg.chainId,
            from,
            to: toField,
            valueHex: toRpcHex(valueBig),
            data: dataField,
            nonce: Number(parseRpcHexBigInt(nonceHex)),
            gasLimitHex: toRpcHex(gasLimit),
            maxFeePerGasHex: toRpcHex(maxFeePerGas),
            maxPriorityFeePerGasHex: toRpcHex(priorityFee),
          }
        : {
            type: 'legacy',
            chainId: cfg.chainId,
            from,
            to: toField,
            valueHex: toRpcHex(valueBig),
            data: dataField,
            nonce: Number(parseRpcHexBigInt(nonceHex)),
            gasLimitHex: toRpcHex(gasLimit),
            gasPriceHex: toRpcHex(gasPrice),
          },
      optionalFeeTx,
      explorerBaseUrl: cfg.explorerBaseUrl,
    };
  }

  async broadcastSignedTransaction(params: {
    chain: string;
    signedTxHex: string;
    platformFee?: PlatformFeeReceipt | null;
  }) {
    const chain = normalizeEvmChainId(params.chain);
    if (!chain) {
      throw new Error(`Unsupported EVM chain "${params.chain}".`);
    }
    const rawHex = String(params.signedTxHex || '').trim();
    if (!/^0x[0-9a-fA-F]{32,}$/.test(rawHex)) {
      throw new Error('signedTxHex must be a valid 0x-prefixed signed RLP transaction hex string.');
    }

    const txHash = await this.rpcCall<string>(chain, 'eth_sendRawTransaction', [rawHex], 15_000);
    const cfg = getEvmChainConfig(chain);
    const explorerUrl = `${cfg.explorerBaseUrl}/tx/${txHash}`;

    const recordedFee = params.platformFee
      ? recordPlatformFeeEvent(params.platformFee, { txDigest: txHash })
      : null;

    return {
      ok: true,
      chain: cfg.id,
      chainId: cfg.chainId,
      txHash,
      explorerUrl,
      platformFee: recordedFee,
    };
  }
}
