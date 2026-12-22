import '../../bootstrap-env.js';
import dns from 'node:dns';
import { pathToFileURL } from 'node:url';
dns.setDefaultResultOrder('ipv4first');
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getAuthPrincipalKey, type AuthUser } from '../../auth/user-context.js';
import type { McpServerDomain } from '../tools/types.js';
import { createSpotPerpsMcpServer } from './spot-perps.mcp-server.js';
import { createYieldLpMcpServer } from './yield-lp.mcp-server.js';
import { createPredictionMcpServer } from './prediction.mcp-server.js';
import { createWalletKioskLaunchMcpServer } from './wallet-kiosk-launch.mcp-server.js';
import { createFederatedSolanaCoinGeckoMcpServer } from './solana-coingecko.mcp-server.js';
import { createFederatedStellarSorobanMcpServer } from './stellar-soroban.mcp-server.js';

export function parseBoundUserFromEnv(): AuthUser | undefined {
  const raw = process.env.IWALLET_BOUND_USER;
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && getAuthPrincipalKey(parsed)) {
      return parsed as AuthUser;
    }
  } catch {
    // ignore malformed env
  }
  return undefined;
}

export function createDomainServerByKey(
  domain: McpServerDomain,
  boundUser?: AuthUser
): McpServer {
  switch (domain) {
    case 'spot-perps':
      return createSpotPerpsMcpServer(boundUser);
    case 'yield-lp':
      return createYieldLpMcpServer(boundUser);
    case 'prediction':
      return createPredictionMcpServer(boundUser);
    case 'wallet-kiosk-launch':
      return createWalletKioskLaunchMcpServer(boundUser);
    case 'solana-coingecko':
      return createFederatedSolanaCoinGeckoMcpServer(boundUser);
    case 'stellar-soroban':
      return createFederatedStellarSorobanMcpServer(boundUser);
  }
}

export async function runDomainStdioMcpServer(domain: McpServerDomain): Promise<void> {
  const boundUser = parseBoundUserFromEnv();
  const server = createDomainServerByKey(domain, boundUser);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[MCP] iwallet-${domain}-mcp running on stdio`);
}

const isDirectEntrypoint =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectEntrypoint) {
  const arg = (process.argv[2] || 'wallet-kiosk-launch').trim() as McpServerDomain;
  const valid: McpServerDomain[] = [
    'spot-perps',
    'yield-lp',
    'prediction',
    'wallet-kiosk-launch',
    'solana-coingecko',
    'stellar-soroban',
  ];
  if (!valid.includes(arg)) {
    console.error(`[MCP] Invalid domain "${arg}". Choose one of: ${valid.join(', ')}`);
    process.exit(1);
  }
  await runDomainStdioMcpServer(arg).catch((err) => {
    console.error(`[MCP] Fatal error in iwallet-${arg}-mcp:`, err);
    process.exit(1);
  });
}
