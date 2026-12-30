import '../bootstrap-env.js';
import { PublicKey } from '@solana/web3.js';

/**
 * Centralized Environment & Protocol Constants (`backend/src/utils/constants.ts`).
 *
 * All sensitive secrets, deployment-specific program/package IDs, RPC endpoints,
 * webhooks, and protocol addresses live in `.env` and are loaded, sanitized,
 * and exported from this single module so no service file hardcodes deployment
 * credentials or duplicates addresses across the codebase.
 */

// ---------------------------------------------------------------------------
// Generic Environment Readers (strip accidental quotes & whitespace safely)
// ---------------------------------------------------------------------------

export function stripSurroundingQuotes(raw: string | undefined | null): string {
  return String(raw ?? '')
    .trim()
    .replace(/^['"`]+|['"`]+$/g, '')
    .trim();
}

export function readEnv(key: string, fallback = ''): string {
  const value = stripSurroundingQuotes(process.env[key]);
  return value || fallback;
}

export function readEnvNumber(key: string, fallback: number): number {
  const raw = readEnv(key);
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function readEnvBool(key: string, fallback: boolean): boolean {
  const raw = readEnv(key).toLowerCase();
  if (!raw) return fallback;
  if (raw === 'true' || raw === '1' || raw === 'yes' || raw === 'on') return true;
  if (raw === 'false' || raw === '0' || raw === 'no' || raw === 'off') return false;
  return fallback;
}

export function readEnvList(key: string, fallback: readonly string[] = []): string[] {
  const raw = readEnv(key);
  if (!raw) return [...fallback];
  return raw
    .split(',')
    .map((entry) => stripSurroundingQuotes(entry))
    .filter(Boolean);
}

export type EnvironmentEnvSuffix = 'DEVNET' | 'TESTNET' | 'MAINNET';

/**
 * Reads an environment-scoped variable (`${baseKey}_${envSuffix}`), such as
 * `IWALLET_PACKAGE_ID_MAINNET` or `SOLANA_VAULT_PROGRAM_ID_TESTNET`.
 *
 * Crucially, an unscoped legacy env var (`baseKey`, e.g. `IWALLET_PACKAGE_ID` or
 * `SOLANA_VAULT_PROGRAM_ID`) is ONLY used as a fallback when `allowUnscopedFallback`
 * is true (i.e. when the requested environment matches the server's configured default).
 * This guarantees Devnet/Testnet package or program IDs NEVER cross-leak onto Mainnet.
 */
export function readEnvForEnvironment(
  baseKey: string,
  envSuffix: EnvironmentEnvSuffix,
  allowUnscopedFallback: boolean,
  fallback = ''
): string {
  const scoped = readEnv(`${baseKey}_${envSuffix}`);
  if (scoped) return scoped;
  if (allowUnscopedFallback) {
    const unscoped = readEnv(baseKey);
    if (unscoped) return unscoped;
  }
  return fallback;
}

export function readEnvListForEnvironment(
  baseKey: string,
  envSuffix: EnvironmentEnvSuffix,
  allowUnscopedFallback: boolean,
  fallback: readonly string[] = []
): string[] {
  const scoped = readEnvList(`${baseKey}_${envSuffix}`);
  if (scoped.length > 0) return scoped;
  if (allowUnscopedFallback) {
    const unscoped = readEnvList(baseKey);
    if (unscoped.length > 0) return unscoped;
  }
  return [...fallback];
}

export function readEnvNumberForEnvironment(
  baseKey: string,
  envSuffix: EnvironmentEnvSuffix,
  allowUnscopedFallback: boolean,
  fallback: number
): number {
  const raw = readEnvForEnvironment(baseKey, envSuffix, allowUnscopedFallback);
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Parses an optional Base58 Solana `PublicKey` from env/input without ever throwing
 * at module import time. Logs a warning when a non-empty value is malformed.
 */
export function parseOptionalSolanaPublicKey(
  raw: string | PublicKey | undefined | null,
  label = 'SOLANA_PUBLIC_KEY'
): PublicKey | null {
  if (raw instanceof PublicKey) return raw;
  const cleaned = stripSurroundingQuotes(raw);
  if (!cleaned) return null;
  try {
    return new PublicKey(cleaned);
  } catch {
    console.warn(
      `[Constants] Ignoring invalid ${label} "${cleaned.slice(0, 64)}" (non-base58).`
    );
    return null;
  }
}

/**
 * Parses a Solana `PublicKey` with an explicit fallback (used strictly for canonical
 * network-level Solana runtime program IDs like SPL Token / Token-2022 / Memo / ATA).
 */
export function parseSolanaPublicKeyWithFallback(
  raw: string | undefined | null,
  fallback: string,
  label = 'SOLANA_PROGRAM_ID'
): PublicKey {
  const parsed = parseOptionalSolanaPublicKey(raw, label);
  return parsed ?? new PublicKey(fallback);
}

// ---------------------------------------------------------------------------
// Server, HTTP & CORS Configuration
// ---------------------------------------------------------------------------

export const PORT = readEnvNumber('PORT', 3001);
export const NODE_ENV = readEnv('NODE_ENV', 'development');
const BUILTIN_PRODUCTION_CORS_ORIGINS = [
  'https://iwallet.finance',
  'https://www.iwallet.finance',
  'https://app.iwallet.finance',
  'https://iwalletfi.vercel.app',
];
export const CORS_ORIGINS = Array.from(
  new Set([
    ...readEnvList('CORS_ORIGINS', [
      'http://localhost:3000',
      'http://127.0.0.1:3000',
    ]).map((origin) => origin.replace(/\/$/, '')),
    ...BUILTIN_PRODUCTION_CORS_ORIGINS,
  ])
);
export const CORS_ORIGIN_SUFFIXES = readEnvList('CORS_ORIGIN_SUFFIXES').map((s) =>
  s.toLowerCase()
);

// ---------------------------------------------------------------------------
// Database, Auth & Secrets (strictly from .env — never hardcoded)
// ---------------------------------------------------------------------------

export const SUPABASE_URL = readEnv('SUPABASE_URL');
export const SUPABASE_SECRET_KEY = readEnv('SUPABASE_SECRET_KEY');
export const SUPABASE_PUBLISHABLE_KEY = readEnv('SUPABASE_PUBLISHABLE_KEY');
export const SUPABASE_JWKS_URL = readEnv('SUPABASE_JWKS_URL');

export const GOOGLE_CLIENT_ID = readEnv('GOOGLE_CLIENT_ID');
export const GOOGLE_CLIENT_SECRET = readEnv('GOOGLE_CLIENT_SECRET');
export const SESSION_SECRET = readEnv('SESSION_SECRET');

export const OPENROUTER_API_KEY = readEnv('OPENROUTER_API_KEY');
export const OPENAI_API_KEY = readEnv('OPENAI_API_KEY');
export const GEMINI_API_KEY = readEnv('GEMINI_API_KEY');
export const GEMINI_LIVE_MODEL = readEnv('GEMINI_LIVE_MODEL');
export const GEMINI_LIVE_VOICE = readEnv('GEMINI_LIVE_VOICE', 'Aoede');

export function getSessionSecret(): string {
  return readEnv('SESSION_SECRET');
}

// ---------------------------------------------------------------------------
// CoinGecko API & Official Remote/Local MCP Configuration
// ---------------------------------------------------------------------------

export const DEFAULT_COINGECKO_PUBLIC_API_URL = 'https://api.coingecko.com/api/v3';
export const DEFAULT_COINGECKO_PRO_API_URL = 'https://pro-api.coingecko.com/api/v3';
export const DEFAULT_COINGECKO_PUBLIC_MCP_URL = 'https://mcp.api.coingecko.com/mcp';
export const DEFAULT_COINGECKO_PRO_MCP_URL = 'https://mcp.pro-api.coingecko.com/mcp';
export const COINGECKO_MCP_DOCS_URL = 'https://docs.coingecko.com/ai-integration/mcp-server';

export function getCoinGeckoApiKey(): string {
  return readEnv('COINGECKO_API_KEY');
}

export function getCoinGeckoProApiKey(): string {
  return readEnv('COINGECKO_PRO_API_KEY');
}

export function getCoinGeckoApiBaseUrl(): string {
  const proKey = getCoinGeckoProApiKey();
  if (proKey) {
    return readEnv('COINGECKO_API_BASE_URL', DEFAULT_COINGECKO_PRO_API_URL).replace(/\/+$/, '');
  }
  return DEFAULT_COINGECKO_PUBLIC_API_URL;
}

export function getCoinGeckoMcpEnabled(): boolean {
  return readEnvBool('COINGECKO_MCP_ENABLED', true);
}

export function getCoinGeckoMcpMode(): 'remote' | 'local' {
  return readEnv('COINGECKO_MCP_MODE', 'remote').toLowerCase() === 'local' ? 'local' : 'remote';
}

export function getCoinGeckoMcpBearerToken(): string {
  return readEnv('COINGECKO_MCP_BEARER_TOKEN');
}

export function getCoinGeckoMcpUrl(bearerToken = getCoinGeckoMcpBearerToken()): string {
  const explicit = readEnv('COINGECKO_MCP_URL');
  if (explicit) return explicit;
  return bearerToken ? DEFAULT_COINGECKO_PRO_MCP_URL : DEFAULT_COINGECKO_PUBLIC_MCP_URL;
}

export function getCoinGeckoMcpHeadersRaw(): string {
  return readEnv('COINGECKO_MCP_HEADERS');
}

// ---------------------------------------------------------------------------
// Solana Rail — Standard Network Program IDs & Mint Constants (env-overridable)
// ---------------------------------------------------------------------------

export const SPL_TOKEN_PROGRAM_ID = parseSolanaPublicKeyWithFallback(
  process.env.SOLANA_SPL_TOKEN_PROGRAM_ID,
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'SOLANA_SPL_TOKEN_PROGRAM_ID'
);

export const SPL_TOKEN_2022_PROGRAM_ID = parseSolanaPublicKeyWithFallback(
  process.env.SOLANA_SPL_TOKEN_2022_PROGRAM_ID,
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  'SOLANA_SPL_TOKEN_2022_PROGRAM_ID'
);

export const SPL_MEMO_PROGRAM_ID = parseSolanaPublicKeyWithFallback(
  process.env.SOLANA_SPL_MEMO_PROGRAM_ID,
  'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
  'SOLANA_SPL_MEMO_PROGRAM_ID'
);

export const ASSOCIATED_TOKEN_PROGRAM_ID = parseSolanaPublicKeyWithFallback(
  process.env.SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID,
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  'SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID'
);

export const JUPITER_V6_PROGRAM_ID = parseSolanaPublicKeyWithFallback(
  process.env.SOLANA_JUPITER_V6_PROGRAM_ID,
  'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4',
  'SOLANA_JUPITER_V6_PROGRAM_ID'
);

export const SOLANA_MAINNET_USDC_MINT =
  readEnv('SOLANA_USDC_MINT_MAINNET') ||
  readEnv('SOLANA_MAINNET_USDC_MINT', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');

export const SOLANA_TESTNET_USDC_MINT =
  readEnv('SOLANA_USDC_MINT_TESTNET') ||
  readEnv('SOLANA_TESTNET_USDC_MINT', '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU');

export const SOLANA_DEVNET_USDC_MINT =
  readEnv('SOLANA_USDC_MINT_DEVNET') ||
  readEnv('SOLANA_DEVNET_USDC_MINT', '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU');

// ---------------------------------------------------------------------------
// Solana Rail — Per-Environment Program IDs, Keys, Secrets & RPCs (strictly .env)
// ---------------------------------------------------------------------------

export type SolanaClusterId = 'devnet' | 'testnet' | 'mainnet-beta';
export type SuiNetworkId = 'devnet' | 'testnet' | 'mainnet';
export type StellarNetworkId = 'testnet' | 'mainnet';

export function getSolanaClusterEnvSuffix(cluster: SolanaClusterId): EnvironmentEnvSuffix {
  if (cluster === 'mainnet-beta') return 'MAINNET';
  if (cluster === 'testnet') return 'TESTNET';
  return 'DEVNET';
}

export function getSuiNetworkEnvSuffix(network: SuiNetworkId): EnvironmentEnvSuffix {
  if (network === 'mainnet') return 'MAINNET';
  if (network === 'devnet') return 'DEVNET';
  return 'TESTNET';
}

export function getStellarNetworkEnvSuffix(network: StellarNetworkId): EnvironmentEnvSuffix {
  return network === 'mainnet' ? 'MAINNET' : 'TESTNET';
}

export function normalizeStellarNetwork(
  raw: string | undefined | null,
  fallback: StellarNetworkId = 'testnet'
): StellarNetworkId {
  const clean = stripSurroundingQuotes(raw).toLowerCase();
  if (clean === 'mainnet' || clean === 'public' || clean === 'pubnet') return 'mainnet';
  if (clean === 'testnet') return 'testnet';
  return fallback;
}

export function normalizeSolanaCluster(
  raw: string | undefined | null,
  fallback: SolanaClusterId = 'devnet'
): SolanaClusterId {
  const clean = stripSurroundingQuotes(raw).toLowerCase();
  if (clean === 'mainnet' || clean === 'mainnet-beta') return 'mainnet-beta';
  if (clean === 'testnet') return 'testnet';
  if (clean === 'devnet') return 'devnet';
  return fallback;
}

export function normalizeSuiNetwork(
  raw: string | undefined | null,
  fallback: SuiNetworkId = 'testnet'
): SuiNetworkId {
  const clean = stripSurroundingQuotes(raw).toLowerCase();
  if (clean === 'mainnet') return 'mainnet';
  if (clean === 'devnet') return 'devnet';
  if (clean === 'testnet') return 'testnet';
  return fallback;
}

export function getSolanaCluster(): SolanaClusterId {
  return normalizeSolanaCluster(readEnv('SOLANA_CLUSTER', 'devnet'), 'devnet');
}

export function getSolanaExplorerClusterQuery(cluster: SolanaClusterId): string {
  if (cluster === 'mainnet-beta') return '';
  return `?cluster=${cluster}`;
}

export function getSolanaUsdcMint(cluster: SolanaClusterId = getSolanaCluster()): string {
  if (cluster === 'mainnet-beta') {
    return (
      readEnv('SOLANA_USDC_MINT_MAINNET') ||
      readEnv('SOLANA_MAINNET_USDC_MINT') ||
      'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
    );
  }
  if (cluster === 'testnet') {
    return (
      readEnv('SOLANA_USDC_MINT_TESTNET') ||
      readEnv('SOLANA_TESTNET_USDC_MINT') ||
      '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'
    );
  }
  return (
    readEnv('SOLANA_USDC_MINT_DEVNET') ||
    readEnv('SOLANA_DEVNET_USDC_MINT') ||
    '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'
  );
}

/**
 * Resolves the Solana ZK Vault Program ID strictly for the requested cluster:
 * checks `SOLANA_VAULT_PROGRAM_ID_{DEVNET,TESTNET,MAINNET}` first, and ONLY falls back
 * to unscoped `SOLANA_VAULT_PROGRAM_ID` when `cluster` equals the server's default cluster.
 */
export function getSolanaVaultProgramId(
  cluster: SolanaClusterId = getSolanaCluster()
): PublicKey | null {
  const suffix = getSolanaClusterEnvSuffix(cluster);
  const allowUnscoped = cluster === getSolanaCluster();
  const raw = readEnvForEnvironment('SOLANA_VAULT_PROGRAM_ID', suffix, allowUnscoped);
  if (!raw) return null;
  const label = readEnv(`SOLANA_VAULT_PROGRAM_ID_${suffix}`)
    ? `SOLANA_VAULT_PROGRAM_ID_${suffix}`
    : 'SOLANA_VAULT_PROGRAM_ID';
  return parseOptionalSolanaPublicKey(raw, label);
}

/**
 * Resolves the Pinocchio Solana PTB Router Program ID strictly for the requested cluster:
 * checks explicit `override`, then `SOLANA_PTB_ROUTER_PROGRAM_ID_{DEVNET,TESTNET,MAINNET}`,
 * and ONLY falls back to unscoped `SOLANA_PTB_ROUTER_PROGRAM_ID` on the server's default cluster.
 */
export function getSolanaPtbRouterProgramId(
  override?: PublicKey | string | null,
  cluster: SolanaClusterId = getSolanaCluster()
): PublicKey | null {
  if (override instanceof PublicKey) return override;
  const overrideKey = parseOptionalSolanaPublicKey(override, 'routerProgramId');
  if (overrideKey) return overrideKey;
  const suffix = getSolanaClusterEnvSuffix(cluster);
  const allowUnscoped = cluster === getSolanaCluster();
  const raw = readEnvForEnvironment('SOLANA_PTB_ROUTER_PROGRAM_ID', suffix, allowUnscoped);
  if (!raw) return null;
  const label = readEnv(`SOLANA_PTB_ROUTER_PROGRAM_ID_${suffix}`)
    ? `SOLANA_PTB_ROUTER_PROGRAM_ID_${suffix}`
    : 'SOLANA_PTB_ROUTER_PROGRAM_ID';
  return parseOptionalSolanaPublicKey(raw, label);
}

export function requireSolanaPtbRouterProgramId(
  override?: PublicKey | string | null,
  cluster: SolanaClusterId = getSolanaCluster()
): PublicKey {
  const key = getSolanaPtbRouterProgramId(override, cluster);
  if (!key) {
    const suffix = getSolanaClusterEnvSuffix(cluster);
    throw new Error(
      `SOLANA_PTB_ROUTER_PROGRAM_ID_${suffix} is not configured (or invalid base58) for Solana ${cluster}. Set SOLANA_PTB_ROUTER_PROGRAM_ID_${suffix} in backend/.env.`
    );
  }
  return key;
}

export const SOLANA_VAULT_PROGRAM_ID: PublicKey | null = getSolanaVaultProgramId();
export const SOLANA_PTB_ROUTER_PROGRAM_ID: PublicKey | null = getSolanaPtbRouterProgramId();

export function getSolanaRpcUrl(cluster: SolanaClusterId = getSolanaCluster()): string {
  const defaultCluster = getSolanaCluster();
  if (cluster === 'mainnet-beta') {
    return (
      readEnv('SOLANA_MAINNET_RPC_URL') ||
      readEnv('HELIUS_SOLANA_MAINNET_RPC_URL') ||
      (defaultCluster === 'mainnet-beta' ? readEnv('SOLANA_RPC_URL') : '') ||
      'https://api.mainnet-beta.solana.com'
    );
  }
  if (cluster === 'testnet') {
    return (
      readEnv('SOLANA_TESTNET_RPC_URL') ||
      (defaultCluster === 'testnet' ? readEnv('SOLANA_RPC_URL') : '') ||
      'https://api.testnet.solana.com'
    );
  }
  return (
    readEnv('SOLANA_DEVNET_RPC_URL') ||
    (defaultCluster === 'devnet' ? readEnv('SOLANA_RPC_URL') : '') ||
    'https://api.devnet.solana.com'
  );
}

export function getSolanaFallbackRpcUrls(cluster: SolanaClusterId): string[] {
  const raw =
    cluster === 'mainnet-beta'
      ? readEnv('SOLANA_MAINNET_RPC_URLS') || readEnv('SOLANA_MAINNET_FALLBACK_RPC_URLS')
      : cluster === 'testnet'
        ? readEnv('SOLANA_TESTNET_RPC_URLS') || readEnv('SOLANA_TESTNET_FALLBACK_RPC_URLS')
        : readEnv('SOLANA_DEVNET_RPC_URLS') || readEnv('SOLANA_DEVNET_FALLBACK_RPC_URLS');
  if (!raw) return [];
  return raw
    .split(',')
    .map((u) => stripSurroundingQuotes(u))
    .filter(Boolean);
}

export function getSolanaRelayerPrivateKeyRaw(
  cluster: SolanaClusterId = getSolanaCluster()
): string {
  const suffix = getSolanaClusterEnvSuffix(cluster);
  return readEnvForEnvironment(
    'SOLANA_RELAYER_PRIVATE_KEY',
    suffix,
    cluster === getSolanaCluster()
  );
}

export function getSolanaPtbTicketSecret(ephemeralFallback: string): string {
  return (
    readEnv('SOLANA_PTB_TICKET_SECRET') ||
    readEnv('SESSION_SECRET') ||
    readEnv('GOOGLE_CLIENT_SECRET') ||
    readEnv('SOLANA_RELAYER_PRIVATE_KEY') ||
    ephemeralFallback
  );
}

export function getSolanaSquadsMultisigPda(
  cluster: SolanaClusterId = getSolanaCluster()
): string {
  const suffix = getSolanaClusterEnvSuffix(cluster);
  return readEnvForEnvironment(
    'SOLANA_SQUADS_MULTISIG_PDA',
    suffix,
    cluster === getSolanaCluster()
  );
}

export interface SolanaEnvironmentConfig {
  cluster: SolanaClusterId;
  envSuffix: EnvironmentEnvSuffix;
  rpcUrl: string;
  fallbackRpcUrls: string[];
  explorerBaseUrl: string;
  explorerClusterQuery: string;
  vaultProgramId: string | null;
  ptbRouterProgramId: string | null;
  usdcMint: string;
  squadsMultisigPda: string | null;
  vaultConfigured: boolean;
  ptbRouterConfigured: boolean;
  configured: boolean;
  missingEnvKeys: string[];
}

export function getSolanaEnvironmentConfig(
  cluster: SolanaClusterId = getSolanaCluster()
): SolanaEnvironmentConfig {
  const envSuffix = getSolanaClusterEnvSuffix(cluster);
  const vaultPk = getSolanaVaultProgramId(cluster);
  const ptbPk = getSolanaPtbRouterProgramId(null, cluster);
  const explorerClusterQuery = getSolanaExplorerClusterQuery(cluster);
  const squadsMultisigPda = getSolanaSquadsMultisigPda(cluster) || null;
  const missingEnvKeys: string[] = [];
  if (!vaultPk) missingEnvKeys.push(`SOLANA_VAULT_PROGRAM_ID_${envSuffix}`);
  if (!ptbPk) missingEnvKeys.push(`SOLANA_PTB_ROUTER_PROGRAM_ID_${envSuffix}`);

  return {
    cluster,
    envSuffix,
    rpcUrl: getSolanaRpcUrl(cluster),
    fallbackRpcUrls: getSolanaFallbackRpcUrls(cluster),
    explorerBaseUrl: `https://explorer.solana.com${explorerClusterQuery}`,
    explorerClusterQuery,
    vaultProgramId: vaultPk?.toBase58() || null,
    ptbRouterProgramId: ptbPk?.toBase58() || null,
    usdcMint: getSolanaUsdcMint(cluster),
    squadsMultisigPda,
    vaultConfigured: Boolean(vaultPk),
    ptbRouterConfigured: Boolean(ptbPk),
    configured: Boolean(vaultPk),
    missingEnvKeys,
  };
}

export function getAllSolanaEnvironmentConfigs(): Record<SolanaClusterId, SolanaEnvironmentConfig> {
  return {
    devnet: getSolanaEnvironmentConfig('devnet'),
    testnet: getSolanaEnvironmentConfig('testnet'),
    'mainnet-beta': getSolanaEnvironmentConfig('mainnet-beta'),
  };
}

export function getSolanaWatcherDefaults() {
  return {
    dailyBriefEnabled: readEnvBool('SOLANA_DAILY_BRIEF_ENABLED', true),
    dailyBriefIntervalMinutes: Math.max(
      15,
      readEnvNumber('SOLANA_DAILY_BRIEF_INTERVAL_MIN', 1440)
    ),
    spikeMonitorEnabled: readEnvBool('SOLANA_SPIKE_MONITOR_ENABLED', true),
    spikeCheckIntervalMinutes: Math.max(
      5,
      readEnvNumber('SOLANA_SPIKE_CHECK_INTERVAL_MIN', 30)
    ),
    discordWebhookUrl: readEnv('SOLANA_DISCORD_WEBHOOK_URL'),
    telegramBotToken: readEnv('SOLANA_TELEGRAM_BOT_TOKEN'),
    telegramChatId: readEnv('SOLANA_TELEGRAM_CHAT_ID'),
    treasuryWatcherEnabled: readEnvBool('SOLANA_TREASURY_WATCHER_ENABLED', true),
    treasuryWatcherIntervalMinutes: Math.max(
      5,
      readEnvNumber('SOLANA_TREASURY_WATCHER_INTERVAL_MIN', 30)
    ),
  };
}

// ---------------------------------------------------------------------------
// Sui Rail — Per-Environment Package IDs, Shared Objects, Seal & Watchers (.env)
// ---------------------------------------------------------------------------

export function getSuiNetwork(): SuiNetworkId {
  return normalizeSuiNetwork(readEnv('SUI_NETWORK', 'testnet'), 'testnet');
}

export const SUI_NETWORK: SuiNetworkId = getSuiNetwork();

export const SUI_USDC_TESTNET_TYPE = readEnv(
  'SUI_USDC_COIN_TYPE_TESTNET',
  '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC'
);
export const SUI_USDC_MAINNET_TYPE = readEnv(
  'SUI_USDC_COIN_TYPE_MAINNET',
  '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC'
);
export const SUI_USDC_DEVNET_TYPE = readEnv(
  'SUI_USDC_COIN_TYPE_DEVNET',
  SUI_USDC_TESTNET_TYPE
);

export function getSuiUsdcCoinType(network: SuiNetworkId = getSuiNetwork()): string {
  if (network === 'mainnet') {
    return (
      readEnv('SUI_USDC_COIN_TYPE_MAINNET') ||
      '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC'
    );
  }
  if (network === 'devnet') {
    return readEnv('SUI_USDC_COIN_TYPE_DEVNET') || SUI_USDC_TESTNET_TYPE;
  }
  return (
    readEnv('SUI_USDC_COIN_TYPE_TESTNET') ||
    '0xa1ec7fc00a6f40db9693ad1415d0c193ad3906494428cf252621037bd7117e29::usdc::USDC'
  );
}

export function getSuiRpcUrl(network: SuiNetworkId = getSuiNetwork()): string {
  const defaultNetwork = getSuiNetwork();
  if (network === 'mainnet') {
    return (
      readEnv('SUI_MAINNET_RPC_URL') ||
      (defaultNetwork === 'mainnet' ? readEnv('SUI_RPC_URL') : '') ||
      'https://fullnode.mainnet.sui.io:443'
    );
  }
  if (network === 'devnet') {
    return (
      readEnv('SUI_DEVNET_RPC_URL') ||
      (defaultNetwork === 'devnet' ? readEnv('SUI_RPC_URL') : '') ||
      'https://fullnode.devnet.sui.io:443'
    );
  }
  return (
    readEnv('SUI_TESTNET_RPC_URL') ||
    (defaultNetwork === 'testnet' ? readEnv('SUI_RPC_URL') : '') ||
    'https://fullnode.testnet.sui.io:443'
  );
}

export function getSuiExplorerBaseUrl(network: SuiNetworkId = getSuiNetwork()): string {
  return `https://suiscan.xyz/${network}`;
}

export function getSuiGraphqlUrl(network: SuiNetworkId = getSuiNetwork()): string {
  const defaultNetwork = getSuiNetwork();
  if (network === 'mainnet') {
    return (
      readEnv('SUI_MAINNET_GRAPHQL_URL') ||
      (defaultNetwork === 'mainnet' ? readEnv('SUI_GRAPHQL_URL') : '') ||
      'https://graphql.mainnet.sui.io/graphql'
    );
  }
  if (network === 'devnet') {
    return (
      readEnv('SUI_DEVNET_GRAPHQL_URL') ||
      (defaultNetwork === 'devnet' ? readEnv('SUI_GRAPHQL_URL') : '') ||
      'https://graphql.devnet.sui.io/graphql'
    );
  }
  return (
    readEnv('SUI_TESTNET_GRAPHQL_URL') ||
    (defaultNetwork === 'testnet' ? readEnv('SUI_GRAPHQL_URL') : '') ||
    'https://graphql.testnet.sui.io/graphql'
  );
}

export function getSuiSuinsExplorerBaseUrl(network: SuiNetworkId = getSuiNetwork()): string {
  return network === 'mainnet' ? 'https://suins.io' : 'https://testnet.suins.io';
}

export type IWalletVaultAbi = 'vault' | 'prototype';

/**
 * Selects which Move module/struct ABI the configured `IWALLET_PACKAGE_ID` uses:
 * - `'vault'`: Hardened production `iwallet::vault::Vault` (canonical Bag keys, coin-bound intent_hash,
 *   enforced 24h rolling daily_limit, and pause_policy/resume_policy circuit breaker). Default on Mainnet.
 * - `'prototype'`: Legacy Testnet `iwallet::prototype::IIdentityV2` (for backwards compatibility).
 */
export function getSuiIWalletVaultAbi(network: SuiNetworkId = getSuiNetwork()): IWalletVaultAbi {
  const suffix = getSuiNetworkEnvSuffix(network);
  const raw = readEnvForEnvironment(
    'IWALLET_VAULT_ABI',
    suffix,
    network === getSuiNetwork()
  ).toLowerCase();
  if (raw === 'vault' || raw === 'clean' || raw === 'v2') return 'vault';
  if (raw === 'prototype' || raw === 'legacy') return 'prototype';
  return network === 'mainnet' ? 'vault' : 'prototype';
}

export function isCleanIWalletVaultAbi(network: SuiNetworkId = getSuiNetwork()): boolean {
  return getSuiIWalletVaultAbi(network) === 'vault';
}

export function getSuiPrivateKey(network: SuiNetworkId = getSuiNetwork()): string {
  const suffix = getSuiNetworkEnvSuffix(network);
  return readEnvForEnvironment('SUI_PRIVATE_KEY', suffix, network === getSuiNetwork());
}

export function getSuiIWalletPackageId(network: SuiNetworkId = getSuiNetwork()): string {
  const suffix = getSuiNetworkEnvSuffix(network);
  return readEnvForEnvironment('IWALLET_PACKAGE_ID', suffix, network === getSuiNetwork());
}

export function getSuiIWalletStructPackageId(network: SuiNetworkId = getSuiNetwork()): string {
  const suffix = getSuiNetworkEnvSuffix(network);
  return (
    readEnvForEnvironment('IWALLET_STRUCT_PACKAGE_ID', suffix, network === getSuiNetwork()) ||
    getSuiIWalletPackageId(network)
  );
}

export function getSuiLaunchpadPackageId(network: SuiNetworkId = getSuiNetwork()): string {
  const suffix = getSuiNetworkEnvSuffix(network);
  return readEnvForEnvironment('LAUNCHPAD_PACKAGE_ID', suffix, network === getSuiNetwork());
}

export function getSuiCetusConfigIds(network: SuiNetworkId = getSuiNetwork()): {
  globalConfigId: string;
  poolsId: string;
} {
  const suffix = getSuiNetworkEnvSuffix(network);
  const isDefault = network === getSuiNetwork();
  return {
    globalConfigId: readEnvForEnvironment('CETUS_GLOBAL_CONFIG_ID', suffix, isDefault),
    poolsId: readEnvForEnvironment('CETUS_POOLS_ID', suffix, isDefault),
  };
}

export function getSuiNftProtocolConfig(network: SuiNetworkId = getSuiNetwork()): {
  packageId: string;
  transferPolicyId: string;
  transferPolicyCapId: string;
} {
  const suffix = getSuiNetworkEnvSuffix(network);
  const isDefault = network === getSuiNetwork();
  return {
    packageId: readEnvForEnvironment('NFT_PROTOCOL_PACKAGE_ID', suffix, isDefault),
    transferPolicyId: readEnvForEnvironment('NFT_TRANSFER_POLICY_ID', suffix, isDefault),
    transferPolicyCapId: readEnvForEnvironment('NFT_TRANSFER_POLICY_CAP_ID', suffix, isDefault),
  };
}

export function getSuiSuinsConfig(network: SuiNetworkId = getSuiNetwork()): {
  parentDomain: string;
  parentNftId: string;
} {
  const suffix = getSuiNetworkEnvSuffix(network);
  const isDefault = network === getSuiNetwork();
  return {
    parentDomain:
      readEnvForEnvironment('SUINS_PARENT_DOMAIN', suffix, isDefault) ||
      readEnv('SUINS_PARENT_DOMAIN', 'iwallet.sui'),
    parentNftId:
      readEnvForEnvironment('SUINS_PARENT_NFT_ID', suffix, isDefault) ||
      (isDefault ? readEnv('SUINS_ADDRESS') : ''),
  };
}

export function getSuiMemwalServerUrl(network: SuiNetworkId = getSuiNetwork()): string {
  const suffix = getSuiNetworkEnvSuffix(network);
  const fallback =
    network === 'mainnet'
      ? 'https://relayer.memory.walrus.xyz'
      : 'https://relayer-testnet.memory.walrus.xyz';
  return readEnvForEnvironment('MEMWAL_SERVER_URL', suffix, network === getSuiNetwork(), fallback);
}

export function getSuiPredictionPackageId(network: SuiNetworkId = getSuiNetwork()): string {
  const suffix = getSuiNetworkEnvSuffix(network);
  return readEnvForEnvironment('PREDICTION_PROTOCOL_PACKAGE_ID', suffix, network === getSuiNetwork());
}

export function getSuiAutopilotPackageId(network: SuiNetworkId = getSuiNetwork()): string {
  const suffix = getSuiNetworkEnvSuffix(network);
  const isDefault = network === getSuiNetwork();
  return (
    readEnvForEnvironment('AUTOPILOT_PROTOCOL_PACKAGE_ID', suffix, isDefault) ||
    readEnvForEnvironment('AUTOPILOT_PACKAGE_ID', suffix, isDefault)
  );
}

export function getSealEnvConfig(network: SuiNetworkId = getSuiNetwork()) {
  const suffix = getSuiNetworkEnvSuffix(network);
  const isDefault = network === getSuiNetwork();
  const packageId = readEnvForEnvironment('SEAL_POLICY_PACKAGE_ID', suffix, isDefault);
  const policyObjectId = readEnvForEnvironment('SEAL_POLICY_OBJECT_ID', suffix, isDefault);
  const keyServerIds = readEnvListForEnvironment('SEAL_KEY_SERVER_IDS', suffix, isDefault);
  const threshold = Math.max(
    1,
    readEnvNumberForEnvironment('SEAL_THRESHOLD', suffix, isDefault, 1)
  );
  // Sui Mainnet has no free public open-mode Seal key servers, so Mainnet Seal only activates
  // once commercial key server IDs are configured in SEAL_KEY_SERVER_IDS_MAINNET.
  const hasKeyServers = network === 'mainnet' ? keyServerIds.length > 0 : true;
  return {
    enabled: Boolean(packageId && policyObjectId && hasKeyServers),
    packageId,
    policyObjectId,
    keyServerIds,
    threshold,
  };
}

export function getSuiMultisigTreasuryAddress(network: SuiNetworkId = getSuiNetwork()): string {
  const suffix = getSuiNetworkEnvSuffix(network);
  return readEnvForEnvironment(
    'SUI_MULTISIG_TREASURY_ADDRESS',
    suffix,
    network === getSuiNetwork()
  );
}

export interface SuiEnvironmentConfig {
  network: SuiNetworkId;
  envSuffix: EnvironmentEnvSuffix;
  rpcUrl: string;
  graphqlUrl: string;
  explorerBaseUrl: string;
  suinsExplorerBaseUrl: string;
  iwalletVaultAbi: IWalletVaultAbi;
  iwalletPackageId: string | null;
  iwalletStructPackageId: string | null;
  launchpadPackageId: string | null;
  cetusGlobalConfigId: string | null;
  cetusPoolsId: string | null;
  nftProtocolPackageId: string | null;
  nftTransferPolicyId: string | null;
  suinsParentDomain: string;
  suinsParentNftId: string | null;
  sealPolicyPackageId: string | null;
  sealPolicyObjectId: string | null;
  sealConfigured: boolean;
  usdcCoinType: string;
  memwalServerUrl: string;
  multisigTreasuryAddress: string | null;
  configured: boolean;
  missingEnvKeys: string[];
}

export function getSuiEnvironmentConfig(
  network: SuiNetworkId = getSuiNetwork()
): SuiEnvironmentConfig {
  const envSuffix = getSuiNetworkEnvSuffix(network);
  const iwalletPackageId = getSuiIWalletPackageId(network) || null;
  const iwalletStructPackageId = getSuiIWalletStructPackageId(network) || null;
  const launchpadPackageId = getSuiLaunchpadPackageId(network) || null;
  const cetus = getSuiCetusConfigIds(network);
  const nft = getSuiNftProtocolConfig(network);
  const suins = getSuiSuinsConfig(network);
  const seal = getSealEnvConfig(network);
  const multisigTreasuryAddress = getSuiMultisigTreasuryAddress(network) || null;

  const missingEnvKeys: string[] = [];
  if (!iwalletPackageId) missingEnvKeys.push(`IWALLET_PACKAGE_ID_${envSuffix}`);

  return {
    network,
    envSuffix,
    rpcUrl: getSuiRpcUrl(network),
    graphqlUrl: getSuiGraphqlUrl(network),
    explorerBaseUrl: getSuiExplorerBaseUrl(network),
    suinsExplorerBaseUrl: getSuiSuinsExplorerBaseUrl(network),
    iwalletVaultAbi: getSuiIWalletVaultAbi(network),
    iwalletPackageId,
    iwalletStructPackageId,
    launchpadPackageId,
    cetusGlobalConfigId: cetus.globalConfigId || null,
    cetusPoolsId: cetus.poolsId || null,
    nftProtocolPackageId: nft.packageId || null,
    nftTransferPolicyId: nft.transferPolicyId || null,
    suinsParentDomain: suins.parentDomain,
    suinsParentNftId: suins.parentNftId || null,
    sealPolicyPackageId: seal.packageId || null,
    sealPolicyObjectId: seal.policyObjectId || null,
    sealConfigured: seal.enabled,
    usdcCoinType: getSuiUsdcCoinType(network),
    memwalServerUrl: getSuiMemwalServerUrl(network),
    multisigTreasuryAddress,
    configured: Boolean(iwalletPackageId),
    missingEnvKeys,
  };
}

export function getAllSuiEnvironmentConfigs(): Record<SuiNetworkId, SuiEnvironmentConfig> {
  return {
    devnet: getSuiEnvironmentConfig('devnet'),
    testnet: getSuiEnvironmentConfig('testnet'),
    mainnet: getSuiEnvironmentConfig('mainnet'),
  };
}

// Backward-compatible default-environment constants (resolved for the server's active SUI_NETWORK)
export const SUI_PRIVATE_KEY = getSuiPrivateKey(SUI_NETWORK);
export const SUI_EXPLORER_BASE_URL = getSuiExplorerBaseUrl(SUI_NETWORK);
export const SUI_GRAPHQL_URL = getSuiGraphqlUrl(SUI_NETWORK);
export const SUI_SUINS_EXPLORER_URL = getSuiSuinsExplorerBaseUrl(SUI_NETWORK);
export const SUI_ACTIVE_USDC_TYPE = getSuiUsdcCoinType(SUI_NETWORK);
export const IWALLET_VAULT_ABI: IWalletVaultAbi = getSuiIWalletVaultAbi(SUI_NETWORK);
export const IWALLET_PACKAGE_ID_ENV = getSuiIWalletPackageId(SUI_NETWORK);
export const IWALLET_STRUCT_PACKAGE_ID_ENV = getSuiIWalletStructPackageId(SUI_NETWORK);
export const LAUNCHPAD_PACKAGE_ID_ENV = getSuiLaunchpadPackageId(SUI_NETWORK);
export const CETUS_GLOBAL_CONFIG_ID_ENV = getSuiCetusConfigIds(SUI_NETWORK).globalConfigId;
export const CETUS_POOLS_ID_ENV = getSuiCetusConfigIds(SUI_NETWORK).poolsId;
export const NFT_PROTOCOL_PACKAGE_ID_ENV = getSuiNftProtocolConfig(SUI_NETWORK).packageId;
export const NFT_TRANSFER_POLICY_ID_ENV = getSuiNftProtocolConfig(SUI_NETWORK).transferPolicyId;
export const NFT_TRANSFER_POLICY_CAP_ID_ENV =
  getSuiNftProtocolConfig(SUI_NETWORK).transferPolicyCapId;
export const PREDICTION_PROTOCOL_PACKAGE_ID_ENV = getSuiPredictionPackageId(SUI_NETWORK);
export const AUTOPILOT_PACKAGE_ID_ENV = getSuiAutopilotPackageId(SUI_NETWORK);

export const SUINS_PARENT_DOMAIN = getSuiSuinsConfig(SUI_NETWORK).parentDomain;
export const SUINS_PARENT_NFT_ID = getSuiSuinsConfig(SUI_NETWORK).parentNftId;

export const MEMWAL_SERVER_URL = getSuiMemwalServerUrl(SUI_NETWORK);
export const MEMWAL_VAULT_SECRET = readEnv('MEMWAL_VAULT_SECRET');

export function getSuiAlertDeliveryDefaults() {
  return {
    discordWebhookUrl:
      readEnv('SUI_DISCORD_WEBHOOK_URL') || readEnv('SOLANA_DISCORD_WEBHOOK_URL'),
    telegramBotToken:
      readEnv('SUI_TELEGRAM_BOT_TOKEN') || readEnv('SOLANA_TELEGRAM_BOT_TOKEN'),
    telegramChatId: readEnv('SUI_TELEGRAM_CHAT_ID') || readEnv('SOLANA_TELEGRAM_CHAT_ID'),
  };
}

// ============================================================================
// Platform Service / Trading Fee Revenue Configuration (All Chains)
// ============================================================================

/** Default Tier-1 base platform service fee: 0.10% (10 bps / 1,000 parts per million). */
export const DEFAULT_PLATFORM_FEE_PCT = 0.1;

export interface PlatformFeeTier {
  id: string;
  minUsd: number;
  maxUsd: number | null;
  /** Marginal fee rate for this USD slice as a percentage (e.g. 0.1 = 0.10%). */
  ratePct: number;
  /** Marginal fee rate in basis points (e.g. 0.10% = 10 bps). */
  rateBps: number;
  /** Marginal fee rate in integer parts-per-million for BigInt math (e.g. 0.10% = 1,000 ppm). */
  ratePpm: bigint;
}

/**
 * Default Nigeria-tuned progressive USD-notional fee schedule (no cliff exploit).
 * Overridable via `IWALLET_PLATFORM_FEE_TIERS_JSON`.
 *
 * - retail: $0 – $250         @ 0.10% (10 bps / 1,000 ppm) -> $250 = $0.25 (0.100%)
 * - active: $250 – $2,500     @ 0.05% (5 bps  /   500 ppm) -> $2,500 = $1.375 (0.055%)
 * - pro:    $2,500 – $25,000  @ 0.02% (2 bps  /   200 ppm) -> $25,000 = $5.875 (0.0235%)
 * - whale:  $25,000+          @ 0.01% (1 bp   /   100 ppm) -> $100,000 = $13.375 (0.013375%)
 */
export const DEFAULT_PLATFORM_FEE_TIERS: readonly PlatformFeeTier[] = Object.freeze([
  { id: 'retail', minUsd: 0, maxUsd: 250, ratePct: 0.1, rateBps: 10, ratePpm: 1_000n },
  { id: 'active', minUsd: 250, maxUsd: 2_500, ratePct: 0.05, rateBps: 5, ratePpm: 500n },
  { id: 'pro', minUsd: 2_500, maxUsd: 25_000, ratePct: 0.02, rateBps: 2, ratePpm: 200n },
  { id: 'whale', minUsd: 25_000, maxUsd: null, ratePct: 0.01, rateBps: 1, ratePpm: 100n },
]);

export interface PlatformFeeEnvConfig {
  enabled: boolean;
  /** Base / Tier-1 fallback fee rate as a percentage (0.1 = 0.10% = 10 bps = 1,000 ppm). */
  ratePct: number;
  /** Base / Tier-1 fallback fee rate in basis points (0.10% = 10 bps). */
  rateBps: number;
  /** Base / Tier-1 fallback fee rate in integer parts-per-million for exact BigInt math (0.10% = 1,000 ppm). */
  ratePpm: bigint;
  /** Progressive USD-notional brackets sorted ascending by `minUsd`, contiguous from `0`. */
  tiers: PlatformFeeTier[];
  /** Optional hard USD cap per transaction (`IWALLET_PLATFORM_FEE_MAX_USD`). */
  maxFeeUsd: number | null;
  /** Optional per-service flat rate percentage overrides (`IWALLET_PLATFORM_FEE_SERVICE_OVERRIDES_JSON`). */
  serviceOverrides: Record<string, number>;
}

function buildPlatformFeeTier(
  id: string,
  minUsd: number,
  maxUsd: number | null,
  rawRatePct: number
): PlatformFeeTier {
  const ratePct = Number(Math.max(0, Math.min(5, rawRatePct)).toFixed(6));
  const ratePpm = BigInt(Math.round(ratePct * 10_000));
  const rateBps = Number((ratePct * 100).toFixed(4));
  return { id, minUsd, maxUsd, ratePct, rateBps, ratePpm };
}

function parsePlatformFeeTiersJson(rawJson: string): PlatformFeeTier[] | null {
  const trimmed = String(rawJson || '').trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed) || parsed.length === 0) return null;

    const normalized: PlatformFeeTier[] = [];
    for (let i = 0; i < parsed.length; i += 1) {
      const item = parsed[i];
      if (!item || typeof item !== 'object') return null;
      const id = String((item as any).id || `tier_${i + 1}`).trim();
      const minUsd = Number((item as any).minUsd);
      const rawMax = (item as any).maxUsd;
      const maxUsd = rawMax === null || rawMax === undefined || rawMax === '' ? null : Number(rawMax);
      const ratePct = Number((item as any).ratePct);
      if (!id || !Number.isFinite(minUsd) || minUsd < 0) return null;
      if (maxUsd !== null && (!Number.isFinite(maxUsd) || maxUsd <= minUsd)) return null;
      if (!Number.isFinite(ratePct)) return null;
      normalized.push(buildPlatformFeeTier(id, minUsd, maxUsd, ratePct));
    }

    normalized.sort((a, b) => a.minUsd - b.minUsd);
    // Must start at 0, be contiguous, and end with an open upper bound (maxUsd === null)
    if (normalized[0]!.minUsd !== 0) return null;
    for (let i = 0; i < normalized.length; i += 1) {
      const cur = normalized[i]!;
      const isLast = i === normalized.length - 1;
      if (isLast) {
        cur.maxUsd = null;
      } else {
        const next = normalized[i + 1]!;
        if (cur.maxUsd === null || Math.abs(cur.maxUsd - next.minUsd) > 1e-6) {
          return null;
        }
      }
    }
    return normalized;
  } catch {
    return null;
  }
}

function parsePlatformFeeServiceOverridesJson(rawJson: string): Record<string, number> {
  const trimmed = String(rawJson || '').trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const key = String(k || '').trim();
      const num = Number(v);
      if (!key || !Number.isFinite(num)) continue;
      out[key] = Number(Math.max(0, Math.min(5, num)).toFixed(6));
    }
    return out;
  } catch {
    return {};
  }
}

export function getPlatformFeeConfig(): PlatformFeeEnvConfig {
  const rawEnabled = readEnvBool('IWALLET_PLATFORM_FEE_ENABLED', true);
  const rawPctStr = readEnv('IWALLET_PLATFORM_FEE_PCT');
  const hasExplicitPct = rawPctStr.length > 0 && Number.isFinite(Number(rawPctStr));
  const parsedTiers = parsePlatformFeeTiersJson(readEnv('IWALLET_PLATFORM_FEE_TIERS_JSON'));

  let tiers: PlatformFeeTier[];
  if (parsedTiers) {
    tiers = parsedTiers;
  } else if (hasExplicitPct) {
    const clampedBase = Math.max(0, Math.min(5, Number(rawPctStr)));
    const scale = DEFAULT_PLATFORM_FEE_PCT > 0 ? clampedBase / DEFAULT_PLATFORM_FEE_PCT : 0;
    tiers = DEFAULT_PLATFORM_FEE_TIERS.map((t) =>
      buildPlatformFeeTier(t.id, t.minUsd, t.maxUsd, t.ratePct * scale)
    );
  } else {
    tiers = DEFAULT_PLATFORM_FEE_TIERS.map((t) => ({ ...t }));
  }

  const basePct = hasExplicitPct
    ? Number(Math.max(0, Math.min(5, Number(rawPctStr))).toFixed(6))
    : tiers[0]?.ratePct ?? DEFAULT_PLATFORM_FEE_PCT;
  const ratePpm = BigInt(Math.round(basePct * 10_000));
  const rateBps = Number((basePct * 100).toFixed(4));

  const rawMaxUsdStr = readEnv('IWALLET_PLATFORM_FEE_MAX_USD');
  const rawMaxUsd = rawMaxUsdStr ? Number(rawMaxUsdStr) : NaN;
  const maxFeeUsd = Number.isFinite(rawMaxUsd) && rawMaxUsd > 0 ? rawMaxUsd : null;

  const serviceOverrides = parsePlatformFeeServiceOverridesJson(
    readEnv('IWALLET_PLATFORM_FEE_SERVICE_OVERRIDES_JSON')
  );

  const hasAnyPositiveRate =
    ratePpm > 0n ||
    tiers.some((t) => t.ratePpm > 0n) ||
    Object.values(serviceOverrides).some((pct) => pct > 0);

  return {
    enabled: rawEnabled && hasAnyPositiveRate,
    ratePct: basePct,
    rateBps,
    ratePpm,
    tiers,
    maxFeeUsd,
    serviceOverrides,
  };
}

export function getSuiFeeTreasuryAddress(
  network: SuiNetworkId = getSuiNetwork(),
  fallbackAddress?: string | null
): string | null {
  const suffix = getSuiNetworkEnvSuffix(network);
  const configured = readEnvForEnvironment(
    'IWALLET_FEE_TREASURY_ADDRESS_SUI',
    suffix,
    network === getSuiNetwork()
  );
  const candidate = configured || String(fallbackAddress || '').trim();
  return /^0x[0-9a-fA-F]{16,}$/.test(candidate) ? candidate : null;
}

export function getSolanaFeeTreasuryPublicKey(
  cluster: SolanaClusterId = getSolanaCluster(),
  fallbackPubkey?: PublicKey | string | null
): PublicKey | null {
  const suffix = getSolanaClusterEnvSuffix(cluster);
  const configured = readEnvForEnvironment(
    'IWALLET_FEE_TREASURY_ADDRESS_SOLANA',
    suffix,
    cluster === getSolanaCluster()
  );
  const parsed = parseOptionalSolanaPublicKey(configured);
  if (parsed) return parsed;
  if (fallbackPubkey instanceof PublicKey) return fallbackPubkey;
  return parseOptionalSolanaPublicKey(fallbackPubkey ?? undefined);
}

export function getEvmFeeTreasuryAddress(): string | null {
  const candidate = readEnv('IWALLET_FEE_TREASURY_ADDRESS_EVM');
  return /^0x[0-9a-fA-F]{40}$/.test(candidate) ? candidate : null;
}

export function getCardanoFeeTreasuryAddress(): string | null {
  const candidate = readEnv('IWALLET_FEE_TREASURY_ADDRESS_CARDANO').trim().toLowerCase();
  return /^addr1[0-9a-z]{50,120}$/.test(candidate) ? candidate : null;
}

export function getCardanoKoiosBaseUrl(): string {
  return readEnv('CARDANO_KOIOS_URL', 'https://api.koios.rest/api/v1').replace(/\/+$/, '');
}

export function getCardanoBlockfrostProjectId(): string {
  return readEnv('CARDANO_BLOCKFROST_PROJECT_ID');
}

// ============================================================================
// Stellar Soroban Rail — Per-Environment RPCs, SAC IDs, Factory & Relayer
// Strictly driven by backend/.env — zero hardcoded network/contract constants.
// ============================================================================

export function getStellarNetwork(): StellarNetworkId {
  return normalizeStellarNetwork(readEnv('STELLAR_NETWORK'), 'testnet');
}

export function getStellarNetworkPassphrase(
  network: StellarNetworkId = getStellarNetwork()
): string {
  const suffix = getStellarNetworkEnvSuffix(network);
  return readEnvForEnvironment(
    'STELLAR_NETWORK_PASSPHRASE',
    suffix,
    network === getStellarNetwork()
  );
}

export function getStellarRpcUrl(network: StellarNetworkId = getStellarNetwork()): string {
  const suffix = getStellarNetworkEnvSuffix(network);
  return readEnvForEnvironment('STELLAR_RPC_URL', suffix, network === getStellarNetwork());
}

const DEFAULT_STELLAR_MAINNET_FALLBACK_RPC_URLS = [
  'https://soroban-rpc.mainnet.stellar.gateway.fm',
  'https://soroban-rpc.creit.tech',
  'https://rpc.lightsail.network',
] as const;

export function getStellarFallbackRpcUrls(network: StellarNetworkId = getStellarNetwork()): string[] {
  const suffix = getStellarNetworkEnvSuffix(network);
  const configured = readEnvListForEnvironment(
    'STELLAR_RPC_URLS',
    suffix,
    network === getStellarNetwork()
  );
  const primary = getStellarRpcUrl(network);
  const builtinFallbacks =
    network === 'mainnet' ? [...DEFAULT_STELLAR_MAINNET_FALLBACK_RPC_URLS] : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const url of [primary, ...configured, ...builtinFallbacks]) {
    if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

export function getStellarHorizonUrl(network: StellarNetworkId = getStellarNetwork()): string {
  const suffix = getStellarNetworkEnvSuffix(network);
  return readEnvForEnvironment('STELLAR_HORIZON_URL', suffix, network === getStellarNetwork());
}

export function getStellarExplorerBaseUrl(
  network: StellarNetworkId = getStellarNetwork()
): string {
  const suffix = getStellarNetworkEnvSuffix(network);
  return readEnvForEnvironment(
    'STELLAR_EXPLORER_URL',
    suffix,
    network === getStellarNetwork()
  ).replace(/\/+$/, '');
}

export function getStellarFriendbotUrl(network: StellarNetworkId = getStellarNetwork()): string {
  if (network !== 'testnet') return '';
  return readEnv('STELLAR_FRIENDBOT_URL_TESTNET') || readEnv('STELLAR_FRIENDBOT_URL');
}

export function getStellarNativeTokenSacId(
  network: StellarNetworkId = getStellarNetwork()
): string {
  const suffix = getStellarNetworkEnvSuffix(network);
  return readEnvForEnvironment('STELLAR_NATIVE_SAC_ID', suffix, network === getStellarNetwork());
}

export function getStellarUsdcSacId(network: StellarNetworkId = getStellarNetwork()): string {
  const suffix = getStellarNetworkEnvSuffix(network);
  return readEnvForEnvironment('STELLAR_USDC_SAC_ID', suffix, network === getStellarNetwork());
}

export function getStellarUsdcIssuer(network: StellarNetworkId = getStellarNetwork()): string {
  const suffix = getStellarNetworkEnvSuffix(network);
  return readEnvForEnvironment('STELLAR_USDC_ISSUER', suffix, network === getStellarNetwork());
}

export function getStellarChainDomain(): bigint {
  const raw = readEnv('STELLAR_CHAIN_DOMAIN');
  if (!raw) return 3n;
  try {
    return BigInt(raw);
  } catch {
    return 3n;
  }
}

export function getStellarVaultAbiVersion(
  network: StellarNetworkId = getStellarNetwork()
): 'v1' | 'v2' {
  const suffix = getStellarNetworkEnvSuffix(network);
  const raw = readEnvForEnvironment(
    'STELLAR_VAULT_VERSION',
    suffix,
    network === getStellarNetwork()
  ).toLowerCase();
  if (raw === 'v1' || raw === '1') return 'v1';
  if (raw === 'v2' || raw === '2') return 'v2';
  // Hardened V2 (immutable factory + deadline-bound proofs) is default on Mainnet;
  // existing Testnet deployment remains V1 unless STELLAR_VAULT_VERSION_TESTNET=v2.
  return network === 'mainnet' ? 'v2' : 'v1';
}

export function getStellarIntentDomainTag(
  network: StellarNetworkId = getStellarNetwork(),
  abiVersion?: 'v1' | 'v2'
): string {
  const ver = abiVersion ?? getStellarVaultAbiVersion(network);
  if (ver === 'v2') {
    const suffix = getStellarNetworkEnvSuffix(network);
    const explicit = readEnvForEnvironment('STELLAR_INTENT_DOMAIN_TAG_V2', suffix, false);
    return explicit || 'IWALLET_STELLAR_V2';
  }
  return readEnv('STELLAR_INTENT_DOMAIN_TAG') || 'IWALLET_STELLAR_V1';
}

/** Hard ceiling (stroops) the fee-bump relayer will ever sponsor in one transaction (default 0.5 XLM mainnet / 2 XLM testnet). */
export function getStellarMaxFeeBumpStroops(
  network: StellarNetworkId = getStellarNetwork()
): number {
  const suffix = getStellarNetworkEnvSuffix(network);
  const fallback = network === 'mainnet' ? 5_000_000 : 20_000_000;
  return Math.max(200_000, readEnvNumber(`STELLAR_MAX_FEE_BUMP_STROOPS_${suffix}`, fallback));
}

/** Hard ceiling (stroops) on non-refundable Soroban `resourceFee` inside a caller-signed inner transaction. */
export function getStellarMaxResourceFeeStroops(
  network: StellarNetworkId = getStellarNetwork()
): number {
  const suffix = getStellarNetworkEnvSuffix(network);
  const fallback = network === 'mainnet' ? 4_500_000 : 18_000_000;
  return Math.max(100_000, readEnvNumber(`STELLAR_MAX_RESOURCE_FEE_STROOPS_${suffix}`, fallback));
}

/** Mainnet `Operation.createAccount` sponsorship is disabled by default to prevent relayer drain. */
export function isStellarMainnetAccountActivationSponsored(): boolean {
  return readEnv('STELLAR_MAINNET_SPONSOR_CREATE_ACCOUNT').toLowerCase() === 'true';
}

export function isValidStellarContractId(raw: string | undefined | null): boolean {
  const clean = stripSurroundingQuotes(raw);
  return /^C[A-Z2-7]{55}$/.test(clean);
}

export function isValidStellarAccountId(raw: string | undefined | null): boolean {
  const clean = stripSurroundingQuotes(raw);
  return /^G[A-Z2-7]{55}$/.test(clean);
}

export function getStellarFactoryContractId(
  network: StellarNetworkId = getStellarNetwork()
): string | null {
  const suffix = getStellarNetworkEnvSuffix(network);
  const raw = readEnvForEnvironment(
    'STELLAR_VAULT_FACTORY_ID',
    suffix,
    network === getStellarNetwork()
  );
  if (!raw || !isValidStellarContractId(raw)) return null;
  return raw;
}

export function getStellarVaultWasmHash(
  network: StellarNetworkId = getStellarNetwork()
): string | null {
  const suffix = getStellarNetworkEnvSuffix(network);
  const raw = readEnvForEnvironment(
    'STELLAR_VAULT_WASM_HASH',
    suffix,
    network === getStellarNetwork()
  );
  if (!raw || !/^[0-9a-fA-F]{64}$/.test(raw)) return null;
  return raw.toLowerCase();
}

export function getStellarPasskeyWasmHash(
  network: StellarNetworkId = getStellarNetwork()
): string | null {
  const suffix = getStellarNetworkEnvSuffix(network);
  const raw = readEnvForEnvironment(
    'STELLAR_PASSKEY_WASM_HASH',
    suffix,
    network === getStellarNetwork()
  );
  if (!raw || !/^[0-9a-fA-F]{64}$/.test(raw)) return null;
  return raw.toLowerCase();
}

export function getStellarRelayerSecretKey(
  network: StellarNetworkId = getStellarNetwork()
): string {
  const suffix = getStellarNetworkEnvSuffix(network);
  return readEnvForEnvironment(
    'STELLAR_RELAYER_SECRET_KEY',
    suffix,
    network === getStellarNetwork()
  );
}

export function getStellarFeeTreasuryAddress(
  network: StellarNetworkId = getStellarNetwork(),
  fallbackAddress?: string | null
): string | null {
  const suffix = getStellarNetworkEnvSuffix(network);
  const configured = readEnvForEnvironment(
    'IWALLET_FEE_TREASURY_ADDRESS_STELLAR',
    suffix,
    network === getStellarNetwork()
  );
  const candidate = configured || String(fallbackAddress || '').trim();
  return isValidStellarAccountId(candidate) || isValidStellarContractId(candidate)
    ? candidate
    : null;
}

export interface StellarEnvironmentConfig {
  network: StellarNetworkId;
  envSuffix: EnvironmentEnvSuffix;
  vaultVersion: 'v1' | 'v2';
  rpcUrl: string;
  horizonUrl: string;
  explorerBaseUrl: string;
  networkPassphrase: string;
  factoryContractId: string | null;
  vaultWasmHash: string | null;
  passkeyWasmHash: string | null;
  nativeSacId: string;
  usdcSacId: string;
  usdcIssuer: string;
  configured: boolean;
  missingEnvKeys: string[];
}

export function getStellarEnvironmentConfig(
  network: StellarNetworkId = getStellarNetwork()
): StellarEnvironmentConfig {
  const envSuffix = getStellarNetworkEnvSuffix(network);
  const vaultVersion = getStellarVaultAbiVersion(network);
  const factoryContractId = getStellarFactoryContractId(network);
  const vaultWasmHash = getStellarVaultWasmHash(network);
  const passkeyWasmHash = getStellarPasskeyWasmHash(network);
  const rpcUrl = getStellarRpcUrl(network);
  const networkPassphrase = getStellarNetworkPassphrase(network);
  const nativeSacId = getStellarNativeTokenSacId(network);
  const missingEnvKeys: string[] = [];
  if (!factoryContractId) missingEnvKeys.push(`STELLAR_VAULT_FACTORY_ID_${envSuffix}`);
  if (!rpcUrl) missingEnvKeys.push(`STELLAR_RPC_URL_${envSuffix}`);
  if (!networkPassphrase) missingEnvKeys.push(`STELLAR_NETWORK_PASSPHRASE_${envSuffix}`);
  if (!nativeSacId) missingEnvKeys.push(`STELLAR_NATIVE_SAC_ID_${envSuffix}`);
  return {
    network,
    envSuffix,
    vaultVersion,
    rpcUrl,
    horizonUrl: getStellarHorizonUrl(network),
    explorerBaseUrl: getStellarExplorerBaseUrl(network),
    networkPassphrase,
    factoryContractId,
    vaultWasmHash,
    passkeyWasmHash,
    nativeSacId,
    usdcSacId: getStellarUsdcSacId(network),
    usdcIssuer: getStellarUsdcIssuer(network),
    configured: Boolean(factoryContractId && rpcUrl && networkPassphrase && nativeSacId),
    missingEnvKeys,
  };
}

export function getAllStellarEnvironmentConfigs(): Record<
  StellarNetworkId,
  StellarEnvironmentConfig
> {
  return {
    testnet: getStellarEnvironmentConfig('testnet'),
    mainnet: getStellarEnvironmentConfig('mainnet'),
  };
}

export function getStellarWatcherDefaults() {
  const defaultWatchlistRaw = readEnv('STELLAR_DEFAULT_WATCHLIST');
  const watchlistTokens = defaultWatchlistRaw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    dailyBriefEnabled: readEnvBool('STELLAR_DAILY_BRIEF_ENABLED', true),
    dailyBriefIntervalMinutes: Math.max(
      15,
      readEnvNumber('STELLAR_DAILY_BRIEF_INTERVAL_MIN', 1440)
    ),
    spikeMonitorEnabled: readEnvBool('STELLAR_SPIKE_MONITOR_ENABLED', true),
    spikeCheckIntervalMinutes: Math.max(
      5,
      readEnvNumber('STELLAR_SPIKE_CHECK_INTERVAL_MIN', 15)
    ),
    spikeAlertThresholdPct: Math.max(
      1,
      readEnvNumber('STELLAR_SPIKE_THRESHOLD_PCT', 8)
    ),
    treasuryWatcherEnabled: readEnvBool('STELLAR_TREASURY_WATCHER_ENABLED', true),
    minReserveUsd: Math.max(0, readEnvNumber('STELLAR_SCOUT_MIN_RESERVE_USD', 10_000)),
    minVolume24hUsd: Math.max(0, readEnvNumber('STELLAR_SCOUT_MIN_VOLUME_24H_USD', 2_500)),
    watchlistTokens,
    configFilePath: readEnv('STELLAR_SCOUT_CONFIG_PATH'),
    ownerBindingsFilePath: readEnv('STELLAR_OWNER_BINDINGS_PATH'),
    coingeckoWebBaseUrl: readEnv('STELLAR_COINGECKO_WEB_BASE_URL').replace(/\/+$/, ''),
    discordWebhookUrl: readEnv('STELLAR_DISCORD_WEBHOOK_URL'),
    telegramBotToken: readEnv('STELLAR_TELEGRAM_BOT_TOKEN'),
    telegramChatId: readEnv('STELLAR_TELEGRAM_CHAT_ID'),
  };
}

export function getStellarAlertDeliveryDefaults() {
  const defaults = getStellarWatcherDefaults();
  return {
    discordWebhookUrl: defaults.discordWebhookUrl,
    telegramBotToken: defaults.telegramBotToken,
    telegramChatId: defaults.telegramChatId,
  };
}

// ============================================================================
// NEAR Intents (1Click Cross-Chain Swap API) Configuration
// ============================================================================

export function getNearIntentsApiBaseUrl(): string {
  return (readEnv('NEAR_INTENTS_API_BASE_URL') || 'https://1click.chaindefuser.com').replace(
    /\/+$/,
    ''
  );
}

/** Optional Partner JWT from partners.near-intents.org (waives the 0.25% unauthenticated fee). */
export function getNearIntentsApiKey(): string {
  return readEnv('NEAR_INTENTS_API_KEY') || readEnv('NEAR_INTENTS_JWT');
}

export function getNearIntentsAppFees(): Array<{ recipient: string; fee: number }> {
  const recipient = readEnv('NEAR_INTENTS_APP_FEE_RECIPIENT');
  const bps = Math.trunc(readEnvNumber('NEAR_INTENTS_APP_FEE_BPS', 0));
  if (!recipient || !Number.isFinite(bps) || bps <= 0 || bps > 500) return [];
  return [{ recipient, fee: bps }];
}

// ============================================================================
// Linq B2B Onramp API (Nigeria NGN -> XLM / Stellar USDC / Sui USDC)
// ============================================================================

export const DEFAULT_LINQ_API_BASE_URL =
  'https://confidential-brianna-uselinq-52e2b233.koyeb.app';

export function getLinqApiBaseUrl(): string {
  return (readEnv('LINQ_API_BASE_URL') || DEFAULT_LINQ_API_BASE_URL).replace(/\/+$/, '');
}

export function getLinqApiKey(): string {
  return readEnv('LINQ_API_KEY');
}

export function getLinqWebhookSecret(): string {
  return readEnv('LINQ_WEBHOOK_SECRET');
}

export function getLinqDefaultCurrency(): string {
  return (readEnv('LINQ_DEFAULT_CURRENCY') || 'NGN').toUpperCase();
}

// ============================================================================
// Sign in with Apple & Personal Email OTP Auth Configuration
// ============================================================================

export function getAppleClientId(): string {
  return readEnv('APPLE_CLIENT_ID');
}

export function getResendApiKey(): string {
  return readEnv('RESEND_API_KEY');
}

export function getBrevoApiKey(): string {
  return readEnv('BREVO_API_KEY');
}

export function getAuthEmailFrom(): string {
  return readEnv('EMAIL_FROM') || 'iWallet <no-reply@iwallet.finance>';
}

export function getEmailDevReturnCode(): boolean {
  return readEnvBool('EMAIL_DEV_RETURN_CODE', true);
}
