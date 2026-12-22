import dns from 'node:dns';
import { pathToFileURL } from 'node:url';
dns.setDefaultResultOrder('ipv4first');
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { getAuthPrincipalKey, type AuthUser } from '../auth/user-context.js';
import { MCP_TOOLS } from './tools/index.js';
import { assertTaxonomyIntegrity } from '../agents/taxonomy.js';
import { createDomainMcpServer } from './servers/create-domain-mcp-server.js';
import { createSpotPerpsMcpServer } from './servers/spot-perps.mcp-server.js';
import { createYieldLpMcpServer } from './servers/yield-lp.mcp-server.js';
import { createPredictionMcpServer } from './servers/prediction.mcp-server.js';
import { createWalletKioskLaunchMcpServer } from './servers/wallet-kiosk-launch.mcp-server.js';
import { createFederatedSolanaCoinGeckoMcpServer } from './servers/solana-coingecko.mcp-server.js';
import { createFederatedStellarSorobanMcpServer } from './servers/stellar-soroban.mcp-server.js';
import type { McpServerDomain } from './tools/types.js';

export {
  createSpotPerpsMcpServer,
  createYieldLpMcpServer,
  createPredictionMcpServer,
  createWalletKioskLaunchMcpServer,
  createFederatedSolanaCoinGeckoMcpServer,
  createFederatedStellarSorobanMcpServer,
};

/**
 * Returns all 4 Layer 4 Domain-Grouped Modular MCP Servers for in-process federation:
 *   1. `spot-perps` (`iwallet-spot-perps-mcp`)
 *   2. `yield-lp` (`iwallet-yield-lp-mcp`)
 *   3. `prediction` (`iwallet-prediction-mcp`)
 *   4. `wallet-kiosk-launch` (`iwallet-wallet-kiosk-launch-mcp`)
 */
export function createFederatedDomainMcpServers(
  boundUser?: AuthUser
): Record<McpServerDomain, McpServer> {
  assertTaxonomyIntegrity(MCP_TOOLS);
  return {
    'spot-perps': createSpotPerpsMcpServer(boundUser),
    'yield-lp': createYieldLpMcpServer(boundUser),
    prediction: createPredictionMcpServer(boundUser),
    'wallet-kiosk-launch': createWalletKioskLaunchMcpServer(boundUser),
    'solana-coingecko': createFederatedSolanaCoinGeckoMcpServer(boundUser),
    'stellar-soroban': createFederatedStellarSorobanMcpServer(boundUser),
  };
}

/**
 * Unified backwards-compatible `McpServer` exposing all registered iWallet tools
 * (used by unified `pnpm run mcp` stdio entrypoint and legacy single-server tests).
 */
export function createIWalletMcpServer(boundUser?: AuthUser): McpServer {
  assertTaxonomyIntegrity(MCP_TOOLS);
  return createDomainMcpServer({
    domain: 'unified',
    name: 'iwallet-agentic-commerce-mcp',
    version: '2.0.0',
    tools: MCP_TOOLS,
    boundUser,
  });
}

export async function runStdioMcpServer() {
  let boundUser: AuthUser | undefined;
  const rawBound = process.env.IWALLET_BOUND_USER;
  if (rawBound) {
    try {
      const parsed = JSON.parse(rawBound);
      if (parsed && getAuthPrincipalKey(parsed)) {
        boundUser = parsed as AuthUser;
      }
    } catch {
      // ignore malformed env
    }
  }
  const server = createIWalletMcpServer(boundUser);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[MCP] iWallet Agentic Commerce MCP Server running on stdio');
}

const isDirectEntrypoint =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectEntrypoint) {
  await runStdioMcpServer().catch((err) => {
    console.error('[MCP] Fatal error:', err);
    process.exit(1);
  });
}
