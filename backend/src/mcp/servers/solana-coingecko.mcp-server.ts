import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AuthUser } from '../../auth/user-context.js';
import { CoinGeckoAnalystService } from '../../solana/coingecko-analyst.service.js';
import { SolanaVaultService } from '../../solana/solana-vault.service.js';
import { MCP_TOOLS, resolveMcpServerDomain } from '../tools/index.js';
import { createDomainMcpServer } from './create-domain-mcp-server.js';

export const SOLANA_COINGECKO_FEDERATED_MCP_NAME = 'iwallet-solana-coingecko-mcp';

/**
 * Layer 4 Domain MCP Server #5: Isolated Solana Rail + CoinGecko Analyst MCP.
 * Zero Sui entanglement: exposes Solana ZK Vault inspection and CoinGecko grounded risk/market tools.
 */
export function createFederatedSolanaCoinGeckoMcpServer(boundUser?: AuthUser): McpServer {
  const tools = MCP_TOOLS.filter((t) => resolveMcpServerDomain(t) === 'solana-coingecko');
  return createDomainMcpServer({
    domain: 'solana-coingecko',
    name: SOLANA_COINGECKO_FEDERATED_MCP_NAME,
    version: '1.0.0',
    tools,
    boundUser,
    registerExtras: (server) => {
      server.registerResource(
        'solana-rail-status',
        'solana://iwallet/status',
        {
          title: 'iWallet Solana ZK Vault Rail & CoinGecko API Status',
          description: 'Live Solana Devnet Groth16 program ID, ZK circuit spec, and CoinGecko Analyst API attribution.',
          mimeType: 'application/json',
        },
        async () => {
          const vault = new SolanaVaultService(new CoinGeckoAnalystService());
          return {
            contents: [
              {
                uri: 'solana://iwallet/status',
                mimeType: 'application/json',
                text: JSON.stringify(await vault.getRailStatus(), null, 2),
              },
            ],
          };
        }
      );
    },
  });
}
