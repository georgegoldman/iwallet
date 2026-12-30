import { keccak_256 } from '@noble/hashes/sha3.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { Secp256k1Keypair } from '@mysten/sui/keypairs/secp256k1';
import { backendFetch } from './backendFetch';
import { getBackendBaseUrl } from './googleAuth';

export type ZeroDeployEvmChainId = 'polygon' | 'base' | 'bnb' | 'arbitrum';

export interface ZeroDeployEvmChainMeta {
  id: ZeroDeployEvmChainId;
  chainId: number;
  chainIdHex: string;
  name: string;
  nativeSymbol: string;
  rpcUrl: string;
  explorerBaseUrl: string;
}

export const ZERO_DEPLOY_EVM_CHAINS: Record<ZeroDeployEvmChainId, ZeroDeployEvmChainMeta> = {
  polygon: {
    id: 'polygon',
    chainId: 137,
    chainIdHex: '0x89',
    name: 'Polygon PoS',
    nativeSymbol: 'POL',
    rpcUrl: 'https://polygon-bor-rpc.publicnode.com',
    explorerBaseUrl: 'https://polygonscan.com',
  },
  base: {
    id: 'base',
    chainId: 8453,
    chainIdHex: '0x2105',
    name: 'Base',
    nativeSymbol: 'ETH',
    rpcUrl: 'https://mainnet.base.org',
    explorerBaseUrl: 'https://basescan.org',
  },
  bnb: {
    id: 'bnb',
    chainId: 56,
    chainIdHex: '0x38',
    name: 'BNB Smart Chain',
    nativeSymbol: 'BNB',
    rpcUrl: 'https://bsc-dataseed.binance.org',
    explorerBaseUrl: 'https://bscscan.com',
  },
  arbitrum: {
    id: 'arbitrum',
    chainId: 42161,
    chainIdHex: '0xa4b1',
    name: 'Arbitrum One',
    nativeSymbol: 'ETH',
    rpcUrl: 'https://arb1.arbitrum.io/rpc',
    explorerBaseUrl: 'https://arbiscan.io',
  },
};

// secp256k1 prime field modulus P = 2^256 - 2^32 - 977 (P ≡ 3 mod 4)
const SECP256K1_P = BigInt(
  '0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2F'
);
const SECP256K1_SQRT_EXP = (SECP256K1_P + 1n) >> 2n;

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n;
  let b = ((base % mod) + mod) % mod;
  let e = exp;
  while (e > 0n) {
    if ((e & 1n) === 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

function bigIntToBytes32(val: bigint): Uint8Array {
  const hex = val.toString(16).padStart(64, '0');
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/**
 * Decompresses a 33-byte SEC1 compressed secp256k1 public key into its 64-byte
 * uncompressed `(x || y)` coordinates using pure BigInt modular arithmetic.
 */
export function decompressSecp256k1PublicKey(compressed33: Uint8Array): Uint8Array {
  if (compressed33.length !== 33 || (compressed33[0] !== 0x02 && compressed33[0] !== 0x03)) {
    throw new Error('Expected a 33-byte compressed secp256k1 public key');
  }
  const x = BigInt(`0x${bytesToHex(compressed33.subarray(1, 33))}`);
  const rhs = (modPow(x, 3n, SECP256K1_P) + 7n) % SECP256K1_P;
  let y = modPow(rhs, SECP256K1_SQRT_EXP, SECP256K1_P);
  const wantOdd = compressed33[0] === 0x03;
  const isOdd = (y & 1n) === 1n;
  if (isOdd !== wantOdd) {
    y = SECP256K1_P - y;
  }
  const out = new Uint8Array(64);
  out.set(bigIntToBytes32(x), 0);
  out.set(bigIntToBytes32(y), 32);
  return out;
}

/** Returns an EIP-55 checksummed 20-byte `0x...` address (strictly rejecting 32-byte Sui addresses). */
export function toChecksumEvmAddress(raw: string): string {
  const clean = String(raw || '').trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(clean)) {
    throw new Error('Expected a 20-byte 0x EVM address');
  }
  const lower = clean.slice(2).toLowerCase();
  const hashHex = bytesToHex(keccak_256(new TextEncoder().encode(lower)));
  let out = '0x';
  for (let i = 0; i < 40; i += 1) {
    const ch = lower[i]!;
    out += parseInt(hashHex[i]!, 16) >= 8 ? ch.toUpperCase() : ch;
  }
  return out;
}

export function isValidEvmAddress(raw: string | null | undefined): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(String(raw || '').trim());
}

/**
 * Derives a non-custodial client-side secp256k1 EVM address from on-device entropy/secret.
 * The exact same checksummed `0x...` address is immediately live across Polygon, Base,
 * BNB Chain, and Arbitrum Mainnets at $0.00 deployment cost (private key never leaves device).
 */
export function deriveZeroDeployEvmIdentityFromSecret(secret: Uint8Array | string): {
  address: string;
  compressedPublicKeyHex: string;
  supportedChains: ZeroDeployEvmChainId[];
} {
  const domainPrefix = new TextEncoder().encode('IWALLET_EVM_ZERO_DEPLOY_V1:');
  const secretBytes =
    typeof secret === 'string' ? new TextEncoder().encode(secret) : secret;
  const combined = new Uint8Array(domainPrefix.length + secretBytes.length);
  combined.set(domainPrefix, 0);
  combined.set(secretBytes, domainPrefix.length);

  const privateKey32 = sha256(combined);
  const keypair = Secp256k1Keypair.fromSecretKey(privateKey32);
  const compressed33 = keypair.getPublicKey().toRawBytes();
  const uncompressed64 = decompressSecp256k1PublicKey(compressed33);
  const addrBytes = keccak_256(uncompressed64).subarray(12, 32);
  const address = toChecksumEvmAddress(`0x${bytesToHex(addrBytes)}`);

  return {
    address,
    compressedPublicKeyHex: `0x${bytesToHex(compressed33)}`,
    supportedChains: ['polygon', 'base', 'bnb', 'arbitrum'],
  };
}

export async function fetchZeroDeployEvmStatus() {
  const res = await fetch(`${getBackendBaseUrl()}/api/evm/status`, { cache: 'no-store' });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.message || json?.error || 'Failed to fetch EVM rail status');
  return json;
}

export async function fetchMyZeroDeployEvmAccount() {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/evm/my-account`, {
    cache: 'no-store',
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.message || json?.error || 'Failed to load EVM account');
  return json as {
    ok: boolean;
    bound: boolean;
    deploymentMode: 'zero_deploy_mainnet';
    deploymentCostUsd: 0;
    address: string | null;
    chains: ZeroDeployEvmChainId[];
    portfolio: any;
  };
}

export async function bindZeroDeployEvmAccount(evmAddress: string) {
  const checksummed = toChecksumEvmAddress(evmAddress);
  const res = await backendFetch(`${getBackendBaseUrl()}/api/evm/bind`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ evmAddress: checksummed }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.message || json?.error || 'Failed to bind EVM address');
  return json;
}

export async function fetchZeroDeployEvmPortfolio(
  evmAddress: string,
  chain?: ZeroDeployEvmChainId
) {
  const checksummed = toChecksumEvmAddress(evmAddress);
  const qs = chain ? `?chain=${encodeURIComponent(chain)}` : '';
  const res = await fetch(
    `${getBackendBaseUrl()}/api/evm/portfolio/${encodeURIComponent(checksummed)}${qs}`,
    { cache: 'no-store' }
  );
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.message || json?.error || 'Failed to load EVM portfolio');
  return json;
}

export interface PreparedZeroDeployEvmTransferResponse {
  ok: true;
  chain: ZeroDeployEvmChainId;
  chainId: number;
  deploymentMode: 'zero_deploy_mainnet';
  deploymentCostUsd: 0;
  fromAddress: string;
  recipientAddress: string;
  recipientDisplay: string;
  recipientHandle: string | null;
  asset: string;
  decimals: number;
  grossAmount: number;
  netAmount: number;
  platformFee: any;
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
  explorerBaseUrl: string;
}

export async function prepareZeroDeployEvmTransfer(params: {
  chain: ZeroDeployEvmChainId;
  fromAddress: string;
  recipient: string;
  asset: string;
  amount: number;
}): Promise<PreparedZeroDeployEvmTransferResponse> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/evm/prepare-transfer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.message || json?.error || 'Failed to prepare EVM transfer');
  return json as PreparedZeroDeployEvmTransferResponse;
}

/**
 * Executes a prepared $0-deploy Mainnet EVM transfer non-custodially through an injected
 * browser wallet (MetaMask, Rabby, Coinbase Wallet, Brave Wallet) with automatic chain switch.
 */
export async function sendPreparedEvmTransferViaInjectedWallet(
  prepared: PreparedZeroDeployEvmTransferResponse
): Promise<{ txHash: string; explorerUrl: string }> {
  const ethereum =
    typeof window !== 'undefined' ? (window as unknown as { ethereum?: any }).ethereum : null;
  if (!ethereum || typeof ethereum.request !== 'function') {
    throw new Error('No injected EVM wallet detected (install MetaMask, Rabby, or Coinbase Wallet).');
  }

  const meta = ZERO_DEPLOY_EVM_CHAINS[prepared.chain];
  try {
    await ethereum.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: meta.chainIdHex }],
    });
  } catch (err: any) {
    if (err?.code === 4902) {
      await ethereum.request({
        method: 'wallet_addEthereumChain',
        params: [
          {
            chainId: meta.chainIdHex,
            chainName: meta.name,
            nativeCurrency: {
              name: meta.nativeSymbol,
              symbol: meta.nativeSymbol,
              decimals: 18,
            },
            rpcUrls: [meta.rpcUrl],
            blockExplorerUrls: [meta.explorerBaseUrl],
          },
        ],
      });
    } else {
      throw err;
    }
  }

  const txParams: Record<string, string> = {
    from: prepared.unsignedTx.from,
    to: prepared.unsignedTx.to,
    value: prepared.unsignedTx.valueHex,
    data: prepared.unsignedTx.data,
    gas: prepared.unsignedTx.gasLimitHex,
  };
  if (prepared.unsignedTx.type === 'eip1559' && prepared.unsignedTx.maxFeePerGasHex) {
    txParams.maxFeePerGas = prepared.unsignedTx.maxFeePerGasHex;
    if (prepared.unsignedTx.maxPriorityFeePerGasHex) {
      txParams.maxPriorityFeePerGas = prepared.unsignedTx.maxPriorityFeePerGasHex;
    }
  } else if (prepared.unsignedTx.gasPriceHex) {
    txParams.gasPrice = prepared.unsignedTx.gasPriceHex;
  }

  const txHash = (await ethereum.request({
    method: 'eth_sendTransaction',
    params: [txParams],
  })) as string;

  return {
    txHash,
    explorerUrl: `${meta.explorerBaseUrl}/tx/${txHash}`,
  };
}

// ============================================================================
// $0-Deployment Solana Mainnet Helpers
// ============================================================================

export async function fetchZeroDeploySolanaStatus(ownerAddress?: string, cluster = 'mainnet-beta') {
  const qs = new URLSearchParams({ cluster });
  if (ownerAddress) qs.set('owner', ownerAddress);
  const res = await fetch(`${getBackendBaseUrl()}/api/solana/zero-deploy/status?${qs.toString()}`, {
    cache: 'no-store',
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.message || json?.error || 'Failed to load Solana Mainnet status');
  return json;
}

export async function fetchMyZeroDeploySolanaAccount(cluster = 'mainnet-beta') {
  const qs = new URLSearchParams({ cluster });
  const res = await backendFetch(
    `${getBackendBaseUrl()}/api/solana/zero-deploy/my-account?${qs.toString()}`,
    { cache: 'no-store' }
  );
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.message || json?.error || 'Failed to load Solana Mainnet account');
  return json as {
    ok: boolean;
    bound: boolean;
    deploymentMode: 'zero_deploy_mainnet';
    deploymentCostUsd: 0;
    cluster: string;
    address: string | null;
    handle?: string | null;
    domain?: string | null;
    preDeployedInfrastructure?: { squadsV4ProgramId?: string } | null;
    portfolio?: {
      ownerAddress: string;
      rpcHealthy: boolean;
      balances: Array<{
        symbol: string;
        decimals: number;
        isNative: boolean;
        mint: string | null;
        rawBalance: string;
        balance: number;
      }>;
    } | null;
  };
}

export async function bindZeroDeploySolanaAccount(ownerAddress: string, cluster = 'mainnet-beta') {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/solana/zero-deploy/bind`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ownerAddress, cluster }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.message || json?.error || 'Failed to bind Solana address');
  return json;
}

export async function prepareZeroDeploySolanaTransfer(params: {
  fromAddress: string;
  recipient: string;
  amount: number;
  asset?: 'SOL' | 'USDC' | 'USDT';
  cluster?: string;
}) {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/solana/zero-deploy/prepare-transfer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cluster: 'mainnet-beta', ...params }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.message || json?.error || 'Failed to prepare Solana transfer');
  return json;
}

export async function broadcastZeroDeploySolanaTx(params: {
  signedTxBase64: string;
  cluster?: string;
  platformFee?: any;
}) {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/solana/zero-deploy/broadcast`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cluster: 'mainnet-beta', ...params }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.message || json?.error || 'Failed to broadcast Solana tx');
  return json;
}
