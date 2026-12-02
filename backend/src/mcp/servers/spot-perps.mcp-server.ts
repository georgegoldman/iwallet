import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AuthUser } from '../../auth/user-context.js';
import { getActiveSuiNetwork } from '../../wallet/token-registry.service.js';
import { MCP_TOOLS, resolveMcpServerDomain } from '../tools/index.js';
import { createDomainMcpServer } from './create-domain-mcp-server.js';

export const SPOT_PERPS_MCP_SERVER_NAME = 'iwallet-spot-perps-mcp';

/**
 * Layer 4 Domain MCP Server #1: Spot/Aggregator, CLOB & Perps DEX MCP.
 * Routes across Cetus Aggregator, Aftermath, FlowX, DeepBook V3, Bluefin Perps,
 * Aftermath Perps, and Magma/Ferra under unified intent-level tools.
 */
export function createSpotPerpsMcpServer(boundUser?: AuthUser): McpServer {
  const tools = MCP_TOOLS.filter((t) => resolveMcpServerDomain(t) === 'spot-perps');
  return createDomainMcpServer({
    domain: 'spot-perps',
    name: SPOT_PERPS_MCP_SERVER_NAME,
    version: '2.0.0',
    tools,
    boundUser,
    registerExtras: (server) => {
      server.registerResource(
        'spot-venues',
        'spot://venues',
        {
          title: 'Supported Sui Spot & Aggregator Venues',
          description: 'Active Sui spot/CLOB venues routed under the Spot & Aggregator layer.',
          mimeType: 'application/json',
        },
        async () => ({
          contents: [
            {
              uri: 'spot://venues',
              mimeType: 'application/json',
              text: JSON.stringify(
                {
                  network: getActiveSuiNetwork(),
                  venues: [
                    { id: 'deepbook_v3', type: 'clob', liveOnTestnet: true, liveOnMainnet: true },
                    { id: 'cetus_aggregator', type: 'aggregator', liveOnTestnet: false, liveOnMainnet: true, aggregates: ['Cetus', 'Turbos', 'DeepBook', 'Magma', 'Ferra', 'FlowX'] },
                    { id: 'aftermath_router', type: 'aggregator', liveOnTestnet: false, liveOnMainnet: true },
                    { id: 'flowx', type: 'aggregator', liveOnTestnet: false, liveOnMainnet: true },
                  ],
                },
                null,
                2
              ),
            },
          ],
        })
      );

      server.registerResource(
        'perps-risk-limits',
        'perps://risk-limits',
        {
          title: 'Perps Margin & Leverage Risk Guardrails',
          description: 'Deterministic margin health & leverage caps enforced before opening perp positions.',
          mimeType: 'application/json',
        },
        async () => ({
          contents: [
            {
              uri: 'perps://risk-limits',
              mimeType: 'application/json',
              text: JSON.stringify(
                {
                  network: getActiveSuiNetwork(),
                  protocols: ['bluefin_perps', 'aftermath_perps'],
                  defaultMaxLeverage: 5,
                  hardMaxLeverage: 10,
                  minMaintenanceMarginRatio: 0.05,
                  minLiquidationBufferPct: 8,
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
