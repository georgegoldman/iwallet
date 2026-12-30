import { keccak_256 } from '@noble/hashes/sha3.js';
import { readEnv } from '../utils/constants.js';

export type EvmChainId = 'polygon' | 'base' | 'bnb' | 'arbitrum';

export interface EvmTokenSpec {
  symbol: string;
  name: string;
  decimals: number;
  isNative: boolean;
  contractAddress: string | null;
}

export interface EvmChainConfig {
  id: EvmChainId;
  name: string;
  shortName: string;
  chainId: number;
  chainIdHex: string;
  nearIntentsBlockchain: 'pol' | 'base' | 'bsc' | 'arb';
  nativeSymbol: 'POL' | 'ETH' | 'BNB';
  nativeDecimals: 18;
  supportsEip1559: boolean;
  explorerBaseUrl: string;
  rpcUrls: string[];
  tokens: readonly EvmTokenSpec[];
}

/**
 * Industry-standard pre-deployed Smart Account singletons already live at identical addresses
 * on Polygon (137), Base (8453), BNB Chain (56), and Arbitrum One (42161) — $0 deployment cost
 * for iWallet and $0 upfront deployment cost for users (counterfactual CREATE2 receiving).
 */
export const CANONICAL_ZERO_DEPLOY_EVM_CONTRACTS = Object.freeze({
  safeV141ProxyFactory: '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67',
  safeV141L2Singleton: '0x29fcB43b46531BcA003ddC8FCB67FFE91900C762',
  safeV141FallbackHandler: '0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99',
  erc4337EntryPointV07: '0x0000000071727De22E5E9d8BAf0edAc6f37da032',
});

export const EVM_CHAIN_IDS: readonly EvmChainId[] = Object.freeze([
  'polygon',
  'base',
  'bnb',
  'arbitrum',
]);

const DEFAULT_EVM_RPCS: Record<EvmChainId, readonly string[]> = {
  polygon: [
    'https://polygon-bor-rpc.publicnode.com',
    'https://polygon-rpc.com',
    'https://1rpc.io/matic',
  ],
  base: [
    'https://mainnet.base.org',
    'https://base-rpc.publicnode.com',
    'https://1rpc.io/base',
  ],
  bnb: [
    'https://bsc-dataseed.binance.org',
    'https://bsc-rpc.publicnode.com',
    'https://1rpc.io/bnb',
  ],
  arbitrum: [
    'https://arb1.arbitrum.io/rpc',
    'https://arbitrum-one-rpc.publicnode.com',
    'https://1rpc.io/arb',
  ],
};

const ENV_RPC_KEY: Record<EvmChainId, string> = {
  polygon: 'EVM_RPC_URL_POLYGON',
  base: 'EVM_RPC_URL_BASE',
  bnb: 'EVM_RPC_URL_BNB',
  arbitrum: 'EVM_RPC_URL_ARBITRUM',
};

const EVM_TOKENS: Record<EvmChainId, readonly EvmTokenSpec[]> = {
  polygon: Object.freeze([
    { symbol: 'POL', name: 'Polygon', decimals: 18, isNative: true, contractAddress: null },
    {
      symbol: 'USDC',
      name: 'USD Coin (Polygon)',
      decimals: 6,
      isNative: false,
      contractAddress: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',
    },
    {
      symbol: 'USDT',
      name: 'Tether USD (Polygon)',
      decimals: 6,
      isNative: false,
      contractAddress: '0xc2132D05D31c914a87C6611C10748AEb04B58e8F',
    },
  ]),
  base: Object.freeze([
    { symbol: 'ETH', name: 'Ether (Base)', decimals: 18, isNative: true, contractAddress: null },
    {
      symbol: 'USDC',
      name: 'USD Coin (Base)',
      decimals: 6,
      isNative: false,
      contractAddress: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    },
    {
      symbol: 'cbBTC',
      name: 'Coinbase Wrapped BTC',
      decimals: 8,
      isNative: false,
      contractAddress: '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf',
    },
  ]),
  bnb: Object.freeze([
    { symbol: 'BNB', name: 'BNB', decimals: 18, isNative: true, contractAddress: null },
    {
      symbol: 'USDC',
      name: 'Binance-Peg USD Coin',
      decimals: 18,
      isNative: false,
      contractAddress: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d',
    },
    {
      symbol: 'USDT',
      name: 'Binance-Peg Tether USD',
      decimals: 18,
      isNative: false,
      contractAddress: '0x55d398326f99059fF775485246999027B3197955',
    },
  ]),
  arbitrum: Object.freeze([
    { symbol: 'ETH', name: 'Ether (Arbitrum)', decimals: 18, isNative: true, contractAddress: null },
    {
      symbol: 'USDC',
      name: 'USD Coin (Arbitrum)',
      decimals: 6,
      isNative: false,
      contractAddress: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
    },
    {
      symbol: 'USDT',
      name: 'Tether USD (Arbitrum)',
      decimals: 6,
      isNative: false,
      contractAddress: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9',
    },
    {
      symbol: 'ARB',
      name: 'Arbitrum',
      decimals: 18,
      isNative: false,
      contractAddress: '0x912CE59144191C1204E64559FE8253a0e49E6548',
    },
  ]),
};

export function normalizeEvmChainId(raw?: string | null): EvmChainId | null {
  const clean = String(raw || '')
    .trim()
    .toLowerCase();
  if (clean === 'polygon' || clean === 'pol' || clean === 'matic' || clean === '137') {
    return 'polygon';
  }
  if (clean === 'base' || clean === '8453') return 'base';
  if (clean === 'bnb' || clean === 'bsc' || clean === 'bnb_chain' || clean === '56') return 'bnb';
  if (clean === 'arbitrum' || clean === 'arb' || clean === 'arbitrum-one' || clean === '42161') {
    return 'arbitrum';
  }
  return null;
}

export function getEvmChainConfig(chain: EvmChainId): EvmChainConfig {
  const configuredPrimary = readEnv(ENV_RPC_KEY[chain]);
  const rpcUrls = [
    ...(configuredPrimary && /^https?:\/\//i.test(configuredPrimary) ? [configuredPrimary] : []),
    ...DEFAULT_EVM_RPCS[chain],
  ];

  switch (chain) {
    case 'polygon':
      return {
        id: 'polygon',
        name: 'Polygon PoS',
        shortName: 'Polygon',
        chainId: 137,
        chainIdHex: '0x89',
        nearIntentsBlockchain: 'pol',
        nativeSymbol: 'POL',
        nativeDecimals: 18,
        supportsEip1559: true,
        explorerBaseUrl: 'https://polygonscan.com',
        rpcUrls,
        tokens: EVM_TOKENS.polygon,
      };
    case 'base':
      return {
        id: 'base',
        name: 'Base',
        shortName: 'Base',
        chainId: 8453,
        chainIdHex: '0x2105',
        nearIntentsBlockchain: 'base',
        nativeSymbol: 'ETH',
        nativeDecimals: 18,
        supportsEip1559: true,
        explorerBaseUrl: 'https://basescan.org',
        rpcUrls,
        tokens: EVM_TOKENS.base,
      };
    case 'bnb':
      return {
        id: 'bnb',
        name: 'BNB Smart Chain',
        shortName: 'BNB',
        chainId: 56,
        chainIdHex: '0x38',
        nearIntentsBlockchain: 'bsc',
        nativeSymbol: 'BNB',
        nativeDecimals: 18,
        supportsEip1559: false,
        explorerBaseUrl: 'https://bscscan.com',
        rpcUrls,
        tokens: EVM_TOKENS.bnb,
      };
    case 'arbitrum':
      return {
        id: 'arbitrum',
        name: 'Arbitrum One',
        shortName: 'Arbitrum',
        chainId: 42161,
        chainIdHex: '0xa4b1',
        nearIntentsBlockchain: 'arb',
        nativeSymbol: 'ETH',
        nativeDecimals: 18,
        supportsEip1559: true,
        explorerBaseUrl: 'https://arbiscan.io',
        rpcUrls,
        tokens: EVM_TOKENS.arbitrum,
      };
  }
}

export const EVM_CHAINS: Record<EvmChainId, EvmChainConfig> = {
  polygon: getEvmChainConfig('polygon'),
  base: getEvmChainConfig('base'),
  bnb: getEvmChainConfig('bnb'),
  arbitrum: getEvmChainConfig('arbitrum'),
};

export function resolveEvmToken(chain: EvmChainId, rawAsset: string): EvmTokenSpec | null {
  const cfg = getEvmChainConfig(chain);
  const clean = String(rawAsset || '').trim().toUpperCase();
  const alias = clean === 'MATIC' && chain === 'polygon' ? 'POL' : clean;
  return (
    cfg.tokens.find((t) => t.symbol.toUpperCase() === alias) ??
    cfg.tokens.find(
      (t) => t.contractAddress && t.contractAddress.toLowerCase() === clean.toLowerCase()
    ) ??
    null
  );
}

/** Strict 20-byte EVM address format check (rejects 32-byte Sui 0x addresses!). */
export function isValidEvmAddress(raw?: string | null): boolean {
  const clean = String(raw || '').trim();
  return /^0x[0-9a-fA-F]{40}$/.test(clean) && !/^0x0{40}$/.test(clean);
}

/** EIP-55 mixed-case checksummed 20-byte EVM address using Keccak-256. */
export function toChecksumEvmAddress(raw: string): string {
  const clean = String(raw || '').trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(clean)) {
    throw new Error(`Invalid 20-byte EVM address: "${raw}"`);
  }
  const lowerHex = clean.slice(2).toLowerCase();
  const hashBytes = keccak_256(new TextEncoder().encode(lowerHex));
  const hashHex = Buffer.from(hashBytes).toString('hex');
  let out = '0x';
  for (let i = 0; i < 40; i += 1) {
    const ch = lowerHex[i]!;
    const nibble = parseInt(hashHex[i]!, 16);
    out += nibble >= 8 ? ch.toUpperCase() : ch;
  }
  return out;
}

/** Standard CREATE2 deterministic counterfactual address (`keccak256(0xff || factory || salt || initCodeHash)[12..]`). */
export function computeCreate2Address(params: {
  factoryAddress: string;
  saltHex32: string;
  initCodeHashHex32: string;
}): string {
  const factoryBytes = Buffer.from(params.factoryAddress.replace(/^0x/i, ''), 'hex');
  const saltBytes = Buffer.from(params.saltHex32.replace(/^0x/i, ''), 'hex');
  const initBytes = Buffer.from(params.initCodeHashHex32.replace(/^0x/i, ''), 'hex');
  if (factoryBytes.length !== 20 || saltBytes.length !== 32 || initBytes.length !== 32) {
    throw new Error('CREATE2 requires 20-byte factory, 32-byte salt, and 32-byte initCodeHash.');
  }
  const preimage = Buffer.concat([Buffer.from([0xff]), factoryBytes, saltBytes, initBytes]);
  const digest = Buffer.from(keccak_256(preimage));
  return toChecksumEvmAddress(`0x${digest.subarray(12).toString('hex')}`);
}

/** Encodes `balanceOf(address)` (`0x70a08231`) ABI calldata cleanly without external ABI deps. */
export function encodeErc20BalanceOfCalldata(ownerAddress: string): string {
  if (!/^0x[0-9a-fA-F]{40}$/.test(ownerAddress.trim())) {
    throw new Error('Invalid EVM address for balanceOf');
  }
  return `0x70a08231${ownerAddress.trim().slice(2).toLowerCase().padStart(64, '0')}`;
}

/** Encodes `transfer(address,uint256)` (`0xa9059cbb`) ABI calldata cleanly. */
export function encodeErc20TransferCalldata(toAddress: string, amountRaw: bigint): string {
  if (!/^0x[0-9a-fA-F]{40}$/.test(toAddress.trim())) {
    throw new Error('Invalid EVM recipient address for ERC-20 transfer');
  }
  if (amountRaw < 0n) throw new Error('ERC-20 transfer amount cannot be negative');
  const addrWord = toAddress.trim().slice(2).toLowerCase().padStart(64, '0');
  const amtWord = amountRaw.toString(16).padStart(64, '0');
  return `0xa9059cbb${addrWord}${amtWord}`;
}

export function formatEvmRawUnits(raw: bigint, decimals: number): number {
  if (raw <= 0n) return 0;
  const scale = 10n ** BigInt(decimals);
  const whole = raw / scale;
  const frac = raw % scale;
  const fracStr = frac.toString().padStart(decimals, '0').slice(0, Math.min(8, decimals));
  return Number(`${whole.toString()}.${fracStr}`);
}

export function decimalToEvmRawUnits(amount: number, decimals: number): bigint {
  if (!Number.isFinite(amount) || amount <= 0) return 0n;
  const fixed = amount.toFixed(Math.min(18, decimals));
  const [intPart = '0', fracPart = ''] = fixed.split('.');
  const padded = fracPart.padEnd(decimals, '0').slice(0, decimals);
  return BigInt(`${intPart}${padded}`);
}
