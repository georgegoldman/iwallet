/**
 * Centralized Frontend Environment & Protocol Constants (`frontend/app/utils/constants.ts`).
 *
 * All configurable deployment IDs and endpoints come from `NEXT_PUBLIC_*` env vars
 * keyed per network (`_DEVNET` / `_TESTNET` / `_MAINNET`) rather than being hardcoded
 * across UI components or client libraries.
 */

export type SuiNetworkId = 'devnet' | 'testnet' | 'mainnet';
export type SolanaClusterId = 'devnet' | 'testnet' | 'mainnet-beta';
export type StellarNetworkId = 'testnet' | 'mainnet';

function stripQuotes(raw: string | undefined): string {
  return String(raw ?? '')
    .trim()
    .replace(/^['"`]+|['"`]+$/g, '')
    .trim();
}

export function normalizeSuiNetworkClient(
  raw: string | undefined | null,
  fallback: SuiNetworkId = 'testnet'
): SuiNetworkId {
  const clean = stripQuotes(raw ?? undefined).toLowerCase();
  if (clean === 'mainnet') return 'mainnet';
  if (clean === 'devnet') return 'devnet';
  if (clean === 'testnet') return 'testnet';
  return fallback;
}

export function normalizeSolanaClusterClient(
  raw: string | undefined | null,
  fallback: SolanaClusterId = 'devnet'
): SolanaClusterId {
  const clean = stripQuotes(raw ?? undefined).toLowerCase();
  if (clean === 'mainnet' || clean === 'mainnet-beta') return 'mainnet-beta';
  if (clean === 'testnet') return 'testnet';
  if (clean === 'devnet') return 'devnet';
  return fallback;
}

export function normalizeStellarNetworkClient(
  raw: string | undefined | null,
  fallback: StellarNetworkId = 'testnet'
): StellarNetworkId {
  const clean = stripQuotes(raw ?? undefined).toLowerCase();
  if (clean === 'mainnet' || clean === 'public' || clean === 'pubnet') return 'mainnet';
  if (clean === 'testnet') return 'testnet';
  return fallback;
}

export const BACKEND_URL = (
  stripQuotes(process.env.NEXT_PUBLIC_BACKEND_URL) || 'http://localhost:3001'
).replace(/\/+$/, '');

export const GOOGLE_CLIENT_ID = stripQuotes(process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID);

export const GOOGLE_REDIRECT_URI =
  stripQuotes(process.env.NEXT_PUBLIC_GOOGLE_REDIRECT_URI) ||
  'http://localhost:3000/auth/callback';

export const NEXT_PUBLIC_SUI_NETWORK: SuiNetworkId = normalizeSuiNetworkClient(
  process.env.NEXT_PUBLIC_SUI_NETWORK,
  'testnet'
);

export const NEXT_PUBLIC_SOLANA_CLUSTER: SolanaClusterId = normalizeSolanaClusterClient(
  process.env.NEXT_PUBLIC_SOLANA_CLUSTER,
  'devnet'
);

// Per-network Sui package IDs (Next.js requires static property access on `process.env.NEXT_PUBLIC_*`)
const SUI_PACKAGE_ID_BY_NETWORK: Record<SuiNetworkId, string> = {
  devnet:
    stripQuotes(process.env.NEXT_PUBLIC_IWALLET_PACKAGE_ID_DEVNET) ||
    (NEXT_PUBLIC_SUI_NETWORK === 'devnet'
      ? stripQuotes(process.env.NEXT_PUBLIC_IWALLET_PACKAGE_ID)
      : ''),
  testnet:
    stripQuotes(process.env.NEXT_PUBLIC_IWALLET_PACKAGE_ID_TESTNET) ||
    (NEXT_PUBLIC_SUI_NETWORK === 'testnet'
      ? stripQuotes(process.env.NEXT_PUBLIC_IWALLET_PACKAGE_ID)
      : ''),
  mainnet:
    stripQuotes(process.env.NEXT_PUBLIC_IWALLET_PACKAGE_ID_MAINNET) ||
    (NEXT_PUBLIC_SUI_NETWORK === 'mainnet'
      ? stripQuotes(process.env.NEXT_PUBLIC_IWALLET_PACKAGE_ID)
      : ''),
};

const SUI_STRUCT_PACKAGE_ID_BY_NETWORK: Record<SuiNetworkId, string> = {
  devnet:
    stripQuotes(process.env.NEXT_PUBLIC_IWALLET_STRUCT_PACKAGE_ID_DEVNET) ||
    (NEXT_PUBLIC_SUI_NETWORK === 'devnet'
      ? stripQuotes(process.env.NEXT_PUBLIC_IWALLET_STRUCT_PACKAGE_ID)
      : '') ||
    SUI_PACKAGE_ID_BY_NETWORK.devnet,
  testnet:
    stripQuotes(process.env.NEXT_PUBLIC_IWALLET_STRUCT_PACKAGE_ID_TESTNET) ||
    (NEXT_PUBLIC_SUI_NETWORK === 'testnet'
      ? stripQuotes(process.env.NEXT_PUBLIC_IWALLET_STRUCT_PACKAGE_ID)
      : '') ||
    SUI_PACKAGE_ID_BY_NETWORK.testnet,
  mainnet:
    stripQuotes(process.env.NEXT_PUBLIC_IWALLET_STRUCT_PACKAGE_ID_MAINNET) ||
    (NEXT_PUBLIC_SUI_NETWORK === 'mainnet'
      ? stripQuotes(process.env.NEXT_PUBLIC_IWALLET_STRUCT_PACKAGE_ID)
      : '') ||
    SUI_PACKAGE_ID_BY_NETWORK.mainnet,
};

const SUI_GRAPHQL_URL_BY_NETWORK: Record<SuiNetworkId, string> = {
  devnet:
    stripQuotes(process.env.NEXT_PUBLIC_SUI_DEVNET_GRAPHQL_URL) ||
    'https://graphql.devnet.sui.io/graphql',
  testnet:
    stripQuotes(process.env.NEXT_PUBLIC_SUI_TESTNET_GRAPHQL_URL) ||
    'https://graphql.testnet.sui.io/graphql',
  mainnet:
    stripQuotes(process.env.NEXT_PUBLIC_SUI_MAINNET_GRAPHQL_URL) ||
    'https://graphql.mainnet.sui.io/graphql',
};

export const SUI_USDC_TYPE_BY_NETWORK: Record<SuiNetworkId, string> = {
  devnet:
    stripQuotes(process.env.NEXT_PUBLIC_SUI_USDC_COIN_TYPE_DEVNET) ||
    '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC',
  testnet:
    stripQuotes(process.env.NEXT_PUBLIC_SUI_USDC_COIN_TYPE_TESTNET) ||
    '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC',
  mainnet:
    stripQuotes(process.env.NEXT_PUBLIC_SUI_USDC_COIN_TYPE_MAINNET) ||
    '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC',
};

export function getSuiUsdcCoinTypeClient(network: SuiNetworkId = NEXT_PUBLIC_SUI_NETWORK): string {
  return SUI_USDC_TYPE_BY_NETWORK[network];
}

export function getSuiExplorerBaseUrlClient(network: SuiNetworkId = NEXT_PUBLIC_SUI_NETWORK): string {
  return `https://suiscan.xyz/${network}`;
}

export function getSuiFrontendEnvironmentConfig(network: SuiNetworkId = NEXT_PUBLIC_SUI_NETWORK) {
  const pkg = SUI_PACKAGE_ID_BY_NETWORK[network] || '';
  const structPkg = SUI_STRUCT_PACKAGE_ID_BY_NETWORK[network] || pkg;
  return {
    network,
    graphqlUrl: SUI_GRAPHQL_URL_BY_NETWORK[network],
    explorerBaseUrl: `https://suiscan.xyz/${network}`,
    usdcCoinType: SUI_USDC_TYPE_BY_NETWORK[network],
    iwalletPackageId: pkg,
    iwalletStructPackageId: structPkg,
    configured: Boolean(pkg),
  };
}

// Default active Sui deployment constants (backward-compatible exports)
export const NEXT_PUBLIC_IWALLET_PACKAGE_ID = SUI_PACKAGE_ID_BY_NETWORK[NEXT_PUBLIC_SUI_NETWORK];

export const NEXT_PUBLIC_IWALLET_STRUCT_PACKAGE_ID =
  SUI_STRUCT_PACKAGE_ID_BY_NETWORK[NEXT_PUBLIC_SUI_NETWORK] || NEXT_PUBLIC_IWALLET_PACKAGE_ID;

export const NEXT_PUBLIC_SUINS_PARENT_DOMAIN =
  stripQuotes(process.env.NEXT_PUBLIC_SUINS_PARENT_DOMAIN) || 'iwallet.sui';

// Solana standard runtime program IDs (overridable via NEXT_PUBLIC_* env vars)
export const SOLANA_SPL_TOKEN_PROGRAM_ID =
  stripQuotes(process.env.NEXT_PUBLIC_SOLANA_SPL_TOKEN_PROGRAM_ID) ||
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';

export const SOLANA_TOKEN_2022_PROGRAM_ID =
  stripQuotes(process.env.NEXT_PUBLIC_SOLANA_TOKEN_2022_PROGRAM_ID) ||
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

export const SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID =
  stripQuotes(process.env.NEXT_PUBLIC_SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID) ||
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';

const SOLANA_USDC_MINT_BY_CLUSTER: Record<SolanaClusterId, string> = {
  devnet:
    stripQuotes(process.env.NEXT_PUBLIC_SOLANA_USDC_MINT_DEVNET) ||
    '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
  testnet:
    stripQuotes(process.env.NEXT_PUBLIC_SOLANA_USDC_MINT_TESTNET) ||
    '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
  'mainnet-beta':
    stripQuotes(process.env.NEXT_PUBLIC_SOLANA_USDC_MINT_MAINNET) ||
    'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
};

export function getSolanaUsdcMintClient(cluster: SolanaClusterId = NEXT_PUBLIC_SOLANA_CLUSTER): string {
  return SOLANA_USDC_MINT_BY_CLUSTER[cluster];
}

export const NEXT_PUBLIC_STELLAR_NETWORK: StellarNetworkId = normalizeStellarNetworkClient(
  process.env.NEXT_PUBLIC_STELLAR_NETWORK,
  'testnet'
);

// All Stellar deployment / network parameters come strictly from frontend/.env.local (zero hardcoded constants)
const STELLAR_NATIVE_SAC_BY_NETWORK: Record<StellarNetworkId, string> = {
  testnet: stripQuotes(process.env.NEXT_PUBLIC_STELLAR_NATIVE_SAC_ID_TESTNET),
  mainnet: stripQuotes(process.env.NEXT_PUBLIC_STELLAR_NATIVE_SAC_ID_MAINNET),
};

const STELLAR_USDC_SAC_BY_NETWORK: Record<StellarNetworkId, string> = {
  testnet: stripQuotes(process.env.NEXT_PUBLIC_STELLAR_USDC_SAC_ID_TESTNET),
  mainnet: stripQuotes(process.env.NEXT_PUBLIC_STELLAR_USDC_SAC_ID_MAINNET),
};

const STELLAR_PASSPHRASE_BY_NETWORK: Record<StellarNetworkId, string> = {
  testnet: stripQuotes(process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE_TESTNET),
  mainnet: stripQuotes(process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE_MAINNET),
};

const STELLAR_EXPLORER_BY_NETWORK: Record<StellarNetworkId, string> = {
  testnet: stripQuotes(process.env.NEXT_PUBLIC_STELLAR_EXPLORER_URL_TESTNET).replace(/\/+$/, ''),
  mainnet: stripQuotes(process.env.NEXT_PUBLIC_STELLAR_EXPLORER_URL_MAINNET).replace(/\/+$/, ''),
};

export const NEXT_PUBLIC_STELLAR_CHAIN_DOMAIN: bigint = (() => {
  const raw = stripQuotes(process.env.NEXT_PUBLIC_STELLAR_CHAIN_DOMAIN);
  if (!raw) return 3n;
  try {
    return BigInt(raw);
  } catch {
    return 3n;
  }
})();

export const NEXT_PUBLIC_STELLAR_INTENT_DOMAIN_TAG = stripQuotes(
  process.env.NEXT_PUBLIC_STELLAR_INTENT_DOMAIN_TAG
);

export function getStellarNativeSacClient(
  network: StellarNetworkId = NEXT_PUBLIC_STELLAR_NETWORK
): string {
  return STELLAR_NATIVE_SAC_BY_NETWORK[network];
}

export function getStellarUsdcSacClient(
  network: StellarNetworkId = NEXT_PUBLIC_STELLAR_NETWORK
): string {
  return STELLAR_USDC_SAC_BY_NETWORK[network];
}

export function getStellarNetworkPassphraseClient(
  network: StellarNetworkId = NEXT_PUBLIC_STELLAR_NETWORK
): string {
  return STELLAR_PASSPHRASE_BY_NETWORK[network];
}

export function getStellarExplorerBaseUrlClient(
  network: StellarNetworkId = NEXT_PUBLIC_STELLAR_NETWORK
): string {
  return STELLAR_EXPLORER_BY_NETWORK[network];
}

/** Interim universal iWallet platform service/trading fee across all chains (0.001% = 0.1 bps). */
export const IWALLET_PLATFORM_FEE_PCT = (() => {
  const raw = Number(stripQuotes(process.env.NEXT_PUBLIC_IWALLET_PLATFORM_FEE_PCT));
  return Number.isFinite(raw) && raw >= 0 && raw <= 5 ? raw : 0.001;
})();
