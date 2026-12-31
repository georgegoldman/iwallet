import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AuthUser } from '../../auth/user-context.js';
import { CoinGeckoAnalystService } from '../../coingecko/coingecko-analyst.service.js';
import { StellarVaultService } from '../../stellar/stellar-vault.service.js';
import { MCP_TOOLS, resolveMcpServerDomain } from '../tools/index.js';
import { createDomainMcpServer } from './create-domain-mcp-server.js';

export const STELLAR_SOROBAN_FEDERATED_MCP_NAME = 'iwallet-stellar-soroban-mcp';

/**
 * Layer 4 Domain MCP Server #6: Isolated Stellar Soroban BN254 Groth16 ZK Vault & CoinGecko MCP.
 * Zero Sui/Solana entanglement: exposes Stellar ZK Vault inspection, history, non-custodial
 * ZK transfers, Testnet faucet, and live CoinGecko XLM market tools.
 */
export function createFederatedStellarSorobanMcpServer(boundUser?: AuthUser): McpServer {
  const tools = MCP_TOOLS.filter((t) => resolveMcpServerDomain(t) === 'stellar-soroban');
  return createDomainMcpServer({
    domain: 'stellar-soroban',
    name: STELLAR_SOROBAN_FEDERATED_MCP_NAME,
    version: '1.0.0',
    tools,
    boundUser,
    registerExtras: (server) => {
      server.registerResource(
        'stellar-rail-status',
        'stellar://iwallet/status',
        {
          title: 'iWallet Stellar Soroban BN254 Groth16 ZK Vault Rail Status',
          description:
            'Live Stellar Soroban Factory ID, Vault WASM hash, Protocol 25+ BN254 Groth16 spec, and Fee-Bump relayer status.',
          mimeType: 'application/json',
        },
        async () => {
          const vault = new StellarVaultService(new CoinGeckoAnalystService());
          return {
            contents: [
              {
                uri: 'stellar://iwallet/status',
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
