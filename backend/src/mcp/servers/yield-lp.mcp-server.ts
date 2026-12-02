import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AuthUser } from '../../auth/user-context.js';
import { getActiveSuiNetwork } from '../../wallet/token-registry.service.js';
import { MCP_TOOLS, resolveMcpServerDomain } from '../tools/index.js';
import { createDomainMcpServer } from './create-domain-mcp-server.js';

export const YIELD_LP_MCP_SERVER_NAME = 'iwallet-yield-lp-mcp';

/**
 * Layer 4 Domain MCP Server #2: Yield, Liquidity Pools & LST Staking MCP.
 * Routes across STEAMM (Suilend), Turbos, Momentum, Kriya, FlowX LP,
 * Magma/Ferra, and Aftermath afSUI LST staking.
 */
export function createYieldLpMcpServer(boundUser?: AuthUser): McpServer {
  const tools = MCP_TOOLS.filter((t) => resolveMcpServerDomain(t) === 'yield-lp');
  return createDomainMcpServer({
    domain: 'yield-lp',
    name: YIELD_LP_MCP_SERVER_NAME,
    version: '2.0.0',
    tools,
    boundUser,
    registerExtras: (server) => {
      server.registerResource(
        'yield-protocols',
        'yield://protocols',
        {
          title: 'Supported Sui Yield, LP & LST Protocols',
          description: 'Catalog of capital deployment venues routed under the Yield/LP MCP.',
          mimeType: 'application/json',
        },
        async () => ({
          contents: [
            {
              uri: 'yield://protocols',
              mimeType: 'application/json',
              text: JSON.stringify(
                {
                  network: getActiveSuiNetwork(),
                  protocols: [
                    { id: 'steamm', label: 'STEAMM (Suilend Dual-Yield AMM)', category: 'yield_vault' },
                    { id: 'turbos', label: 'Turbos CLMM', category: 'concentrated_lp' },
                    { id: 'momentum', label: 'Momentum CLMM', category: 'concentrated_lp' },
                    { id: 'kriya', label: 'Kriya DEX & Vaults', category: 'yield_vault' },
                    { id: 'flowx', label: 'FlowX Liquidity Pools', category: 'lp' },
                    { id: 'magma_ferra', label: 'Magma / Ferra ve(3,3) DLMM', category: 'dlmm_lp' },
                    { id: 'aftermath_lst', label: 'Aftermath Liquid Staking (afSUI)', category: 'lst' },
                  ],
                },
                null,
                2
              ),
            },
          ],
        })
      );
    },
  });
}
