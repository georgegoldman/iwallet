import { Account, Keypair, rpc as sorobanRpc, xdr } from '@stellar/stellar-sdk';
import {
  getStellarFallbackRpcUrls,
  getStellarNetwork,
  getStellarNetworkEnvSuffix,
  type StellarNetworkId,
} from '../utils/constants.js';

const DEFAULT_RPC_TIMEOUT_MS = 10_000;
const WRITE_RPC_TIMEOUT_MS = 15_000;
const DEGRADED_COOLDOWN_MS = 120_000;

const FAILOVER_RPC_METHODS = new Set<string>([
  'getAccount',
  'getLatestLedger',
  'getHealth',
  'getNetwork',
  'getFeeStats',
  'getVersionInfo',
  'getLedgerEntries',
  'getEvents',
  'getTransaction',
  'getTransactions',
  'simulateTransaction',
  'prepareTransaction',
  'sendTransaction',
]);

const WRITE_RPC_METHODS = new Set<string>(['prepareTransaction', 'sendTransaction']);

const serversByUrl = new Map<string, sorobanRpc.Server>();
const failoverProxyByNetwork = new Map<StellarNetworkId, sorobanRpc.Server>();
const degradedUntilByUrl = new Map<string, number>();

export function resetSorobanRpcPoolForTest(): void {
  serversByUrl.clear();
  failoverProxyByNetwork.clear();
  degradedUntilByUrl.clear();
}

export function isSorobanRpcTransportError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const code = String((err as any)?.code ?? (err as any)?.cause?.code ?? '');
  const status = Number((err as any)?.response?.status ?? (err as any)?.status ?? 0);
  if (status >= 500 || status === 429 || status === 408) return true;
  if (
    /^(?:ETIMEDOUT|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|UND_ERR_)/i.test(
      code
    )
  ) {
    return true;
  }
  return /fetch\s+failed|network\s+error|timed?\s*out|timeout|socket\s+hang\s+up|econnrefused|econnreset|etimedout|502|503|504|bad\s+gateway|service\s+unavailable|gateway\s+timeout|soroban_rpc_timeout/i.test(
    msg
  );
}

function getCandidateUrls(network: StellarNetworkId): string[] {
  const urls = getStellarFallbackRpcUrls(network);
  if (urls.length === 0) {
    const suffix = getStellarNetworkEnvSuffix(network);
    throw new Error(`STELLAR_RPC_URL_${suffix} is not configured in backend/.env`);
  }
  const now = Date.now();
  const healthy: string[] = [];
  const degraded: string[] = [];
  for (const url of urls) {
    const until = degradedUntilByUrl.get(url) ?? 0;
    if (until > now) {
      degraded.push(url);
    } else {
      if (until > 0) degradedUntilByUrl.delete(url);
      healthy.push(url);
    }
  }
  return [...healthy, ...degraded];
}

export function markSorobanRpcDegraded(url: string, cooldownMs = DEGRADED_COOLDOWN_MS): void {
  if (!url) return;
  degradedUntilByUrl.set(url, Date.now() + cooldownMs);
}

export function markSorobanRpcHealthy(url: string): void {
  if (!url) return;
  degradedUntilByUrl.delete(url);
}

export function getSorobanServerForUrl(url: string): sorobanRpc.Server {
  const existing = serversByUrl.get(url);
  if (existing) return existing;
  const server = new sorobanRpc.Server(url, {
    allowHttp: url.startsWith('http://'),
  });
  serversByUrl.set(url, server);
  return server;
}

export function getHealthySorobanRpcUrl(
  network: StellarNetworkId = getStellarNetwork()
): string {
  return getCandidateUrls(network)[0]!;
}

async function loadAccountWithoutSwallowingTransport(
  rpcServer: sorobanRpc.Server,
  address: string
): Promise<Account> {
  // `@stellar/stellar-sdk`'s `Server.getAccountEntry()` wraps `getLedgerEntry()` in a bare
  // `catch {}` that rewrites transport/fetch/timeout errors into `Account not found: ...`,
  // which would block RPC failover. Calling `getLedgerEntry` directly preserves real transport
  // errors for failover while still throwing `Account not found` when an entry is truly absent.
  const anyServer = rpcServer as any;
  if (typeof anyServer.getLedgerEntry !== 'function') {
    return await rpcServer.getAccount(address);
  }
  const ledgerKey = xdr.LedgerKey.account(
    new xdr.LedgerKeyAccount({
      accountId: Keypair.fromPublicKey(address).xdrPublicKey(),
    })
  );
  try {
    const resp = await anyServer.getLedgerEntry(ledgerKey);
    const val = resp?.val;
    const accEntry =
      typeof val?.account === 'function'
        ? val.account()
        : val?.type === 'account'
          ? val.value
          : typeof val?.value === 'function'
            ? val.value()
            : null;
    const seqNum =
      typeof accEntry?.seqNum === 'function' ? accEntry.seqNum() : accEntry?.seqNum;
    if (seqNum === undefined || seqNum === null) {
      throw new Error(`Account not found: ${address}`);
    }
    return new Account(address, seqNum.toString());
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/failed\s+to\s+find\s+an\s+entry\s+for\s+key/i.test(msg)) {
      throw new Error(`Account not found: ${address}`);
    }
    throw err;
  }
}

export function createFailoverSorobanServer(
  network: StellarNetworkId = getStellarNetwork(),
  opts?: {
    timeoutMs?: number;
    candidateUrls?: readonly string[];
    serverFactory?: (url: string) => sorobanRpc.Server;
  }
): sorobanRpc.Server {
  const resolveTarget = (): sorobanRpc.Server => {
    const firstUrl =
      opts?.candidateUrls && opts.candidateUrls.length > 0
        ? opts.candidateUrls[0]!
        : getHealthySorobanRpcUrl(network);
    return (opts?.serverFactory ?? getSorobanServerForUrl)(firstUrl);
  };

  return new Proxy({} as sorobanRpc.Server, {
    get(_target, prop) {
      if (prop === 'getAccount') {
        return (address: string) =>
          withSorobanRpcFailover(
            network,
            (rpcServer) => loadAccountWithoutSwallowingTransport(rpcServer, address),
            {
              timeoutMs: opts?.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS,
              candidateUrls: opts?.candidateUrls,
              serverFactory: opts?.serverFactory,
            }
          );
      }
      if (typeof prop === 'string' && FAILOVER_RPC_METHODS.has(prop)) {
        return (...args: unknown[]) =>
          withSorobanRpcFailover(
            network,
            (rpcServer) => {
              const fn = (rpcServer as any)[prop];
              if (typeof fn !== 'function') {
                throw new Error(`Soroban RPC server does not implement ${prop}`);
              }
              return Promise.resolve(fn.apply(rpcServer, args));
            },
            {
              timeoutMs:
                opts?.timeoutMs ??
                (WRITE_RPC_METHODS.has(prop) ? WRITE_RPC_TIMEOUT_MS : DEFAULT_RPC_TIMEOUT_MS),
              candidateUrls: opts?.candidateUrls,
              serverFactory: opts?.serverFactory,
            }
          );
      }
      const live = resolveTarget() as any;
      const value = live[prop];
      return typeof value === 'function' ? value.bind(live) : value;
    },
  });
}

export function getHealthySorobanServer(
  network: StellarNetworkId = getStellarNetwork()
): sorobanRpc.Server {
  const cached = failoverProxyByNetwork.get(network);
  if (cached) return cached;
  const proxy = createFailoverSorobanServer(network);
  failoverProxyByNetwork.set(network, proxy);
  return proxy;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, url: string): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`SOROBAN_RPC_TIMEOUT: ${url} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * Executes a Soroban RPC operation with automatic failover across all configured +
 * built-in fallback endpoints. Healthy endpoints are tried first; endpoints that time out
 * or fail at the transport layer are placed on a 2-minute cooldown so subsequent calls
 * stay fast without repeatedly waiting on a dead primary RPC.
 */
export async function withSorobanRpcFailover<T>(
  network: StellarNetworkId,
  operation: (server: sorobanRpc.Server, rpcUrl: string) => Promise<T>,
  opts?: {
    timeoutMs?: number;
    candidateUrls?: readonly string[];
    serverFactory?: (url: string) => sorobanRpc.Server;
  }
): Promise<T> {
  const urls =
    opts?.candidateUrls && opts.candidateUrls.length > 0
      ? (() => {
          const now = Date.now();
          const healthy: string[] = [];
          const degraded: string[] = [];
          for (const url of opts.candidateUrls) {
            if ((degradedUntilByUrl.get(url) ?? 0) > now) degraded.push(url);
            else healthy.push(url);
          }
          return [...healthy, ...degraded];
        })()
      : getCandidateUrls(network);
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
  const makeServer = opts?.serverFactory ?? getSorobanServerForUrl;

  let lastErr: unknown;
  for (let i = 0; i < urls.length; i += 1) {
    const url = urls[i]!;
    const server = makeServer(url);
    try {
      const result = await withTimeout(operation(server, url), timeoutMs, url);
      markSorobanRpcHealthy(url);
      return result;
    } catch (err) {
      lastErr = err;
      const transport = isSorobanRpcTransportError(err);
      if (transport) {
        markSorobanRpcDegraded(url);
        if (i + 1 < urls.length) {
          console.warn(
            `[SorobanRpcPool] ${url} failed (${err instanceof Error ? err.message : String(err)}); failing over to ${urls[i + 1]}`
          );
          continue;
        }
      }
      throw err;
    }
  }
  throw lastErr ?? new Error(`All Stellar ${network} Soroban RPC endpoints failed.`);
}
