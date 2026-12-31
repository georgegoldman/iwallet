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
  fallback: SuiNetworkId = 'mainnet'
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
  fallback: StellarNetworkId = 'mainnet'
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
  'mainnet'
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
  'mainnet'
);

// Public Stellar protocol constants (overridable via frontend/.env.local)
const STELLAR_NATIVE_SAC_BY_NETWORK: Record<StellarNetworkId, string> = {
  testnet:
    stripQuotes(process.env.NEXT_PUBLIC_STELLAR_NATIVE_SAC_ID_TESTNET) ||
    'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
  mainnet:
    stripQuotes(process.env.NEXT_PUBLIC_STELLAR_NATIVE_SAC_ID_MAINNET) ||
    'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA',
};

const STELLAR_USDC_SAC_BY_NETWORK: Record<StellarNetworkId, string> = {
  testnet:
    stripQuotes(process.env.NEXT_PUBLIC_STELLAR_USDC_SAC_ID_TESTNET) ||
    'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
  mainnet:
    stripQuotes(process.env.NEXT_PUBLIC_STELLAR_USDC_SAC_ID_MAINNET) ||
    'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
};

const STELLAR_PASSPHRASE_BY_NETWORK: Record<StellarNetworkId, string> = {
  testnet:
    stripQuotes(process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE_TESTNET) ||
    'Test SDF Network ; September 2015',
  mainnet:
    stripQuotes(process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE_MAINNET) ||
    'Public Global Stellar Network ; September 2015',
};

const STELLAR_EXPLORER_BY_NETWORK: Record<StellarNetworkId, string> = {
  testnet: (
    stripQuotes(process.env.NEXT_PUBLIC_STELLAR_EXPLORER_URL_TESTNET) ||
    'https://stellar.expert/explorer/testnet'
  ).replace(/\/+$/, ''),
  mainnet: (
    stripQuotes(process.env.NEXT_PUBLIC_STELLAR_EXPLORER_URL_MAINNET) ||
    'https://stellar.expert/explorer/public'
  ).replace(/\/+$/, ''),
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

/** Tier-1 base iWallet platform service/trading fee across all chains (0.10% = 10 bps). */
export const IWALLET_PLATFORM_FEE_PCT = (() => {
  const raw = Number(stripQuotes(process.env.NEXT_PUBLIC_IWALLET_PLATFORM_FEE_PCT));
  return Number.isFinite(raw) && raw >= 0 && raw <= 5 ? raw : 0.1;
})();

export interface PlatformFeeTierClient {
  id: string;
  label: string;
  minUsd: number;
  maxUsd: number | null;
  ratePct: number;
  rateBps: number;
  ratePpm: number;
  rangeLabel: string;
  exampleSummary: string;
}

/**
 * Default progressive USD-notional fee schedule (matches backend `DEFAULT_PLATFORM_FEE_TIERS`).
 * Marginal slices — larger transactions never hit a cliff; effective rate decreases monotonically.
 */
export const IWALLET_PLATFORM_FEE_TIERS: readonly PlatformFeeTierClient[] = Object.freeze([
  {
    id: 'retail',
    label: 'Retail',
    minUsd: 0,
    maxUsd: 250,
    ratePct: 0.1,
    rateBps: 10,
    ratePpm: 1_000,
    rangeLabel: '$0 – $250',
    exampleSummary: '$250 → $0.25 (0.100%)',
  },
  {
    id: 'active',
    label: 'Active',
    minUsd: 250,
    maxUsd: 2_500,
    ratePct: 0.05,
    rateBps: 5,
    ratePpm: 500,
    rangeLabel: '$250 – $2,500',
    exampleSummary: '$2,500 → $1.38 (0.055%)',
  },
  {
    id: 'pro',
    label: 'Pro',
    minUsd: 2_500,
    maxUsd: 25_000,
    ratePct: 0.02,
    rateBps: 2,
    ratePpm: 200,
    rangeLabel: '$2,500 – $25,000',
    exampleSummary: '$25,000 → $5.88 (0.0235%)',
  },
  {
    id: 'whale',
    label: 'Whale',
    minUsd: 25_000,
    maxUsd: null,
    ratePct: 0.01,
    rateBps: 1,
    ratePpm: 100,
    rangeLabel: '$25,000+',
    exampleSummary: '$100,000 → $13.38 (0.0134%)',
  },
]);

export interface TieredPlatformFeeEstimate {
  tierId: string;
  tierLabel: string;
  notionalUsd: number | null;
  feeUsd: number;
  effectiveRatePct: number;
  effectiveRateBps: number;
  formattedRatePct: string;
}

export function formatPlatformFeeRatePct(ratePct: number): string {
  if (!Number.isFinite(ratePct) || ratePct <= 0) return '0%';
  if (ratePct >= 0.1) return `${Number(ratePct.toFixed(3))}%`;
  return `${Number(ratePct.toFixed(4))}%`;
}

/**
 * Mirrors backend `resolveTieredPlatformFee()` progressive marginal math for instant UI previews.
 */
export function estimateTieredPlatformFee(
  notionalUsd: number | null | undefined,
  _service?: string,
  tiersOverride?: readonly PlatformFeeTierClient[]
): TieredPlatformFeeEstimate {
  const tiers = tiersOverride && tiersOverride.length > 0 ? tiersOverride : IWALLET_PLATFORM_FEE_TIERS;
  const fallback = tiers[0]!;

  if (notionalUsd === undefined || notionalUsd === null || !Number.isFinite(notionalUsd) || notionalUsd <= 0) {
    const ratePct = fallback.ratePct;
    return {
      tierId: fallback.id,
      tierLabel: fallback.label,
      notionalUsd: null,
      feeUsd: 0,
      effectiveRatePct: ratePct,
      effectiveRateBps: fallback.rateBps,
      formattedRatePct: formatPlatformFeeRatePct(ratePct),
    };
  }

  let feeUsd = 0;
  let activeTier = fallback;
  for (const tier of tiers) {
    if (notionalUsd <= tier.minUsd) break;
    activeTier = tier;
    const upper = tier.maxUsd === null ? notionalUsd : Math.min(notionalUsd, tier.maxUsd);
    const slice = Math.max(0, upper - tier.minUsd);
    feeUsd += (slice * tier.ratePct) / 100;
  }

  const effectiveRatePct = Number(((feeUsd / notionalUsd) * 100).toFixed(6));
  const effectiveRateBps = Number((effectiveRatePct * 100).toFixed(4));
  return {
    tierId: activeTier.id,
    tierLabel: activeTier.label,
    notionalUsd,
    feeUsd: Number(feeUsd.toFixed(6)),
    effectiveRatePct,
    effectiveRateBps,
    formattedRatePct: formatPlatformFeeRatePct(effectiveRatePct),
  };
}
