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
                    {
                      id: 'cetus_aggregator',
                      label: 'Cetus Aggregator V3',
                      type: 'aggregator',
                      liveOnTestnet: true,
                      liveOnMainnet: true,
                      composableAtomicPtb: true,
                      bestFor: ['everyday_market_swaps', 'long_tail_tokens', 'blended_spot'],
                      aggregates: ['Cetus CLMM', 'Cetus DLMM', 'Bluefin', 'DeepBook V3', 'Turbos', 'Aftermath', 'FlowX', 'Momentum', 'Magma', 'Ferra', 'STEAMM'],
                    },
                    {
                      id: 'aftermath_router',
                      label: 'Aftermath Smart Router',
                      type: 'aggregator',
                      liveOnTestnet: false,
                      liveOnMainnet: true,
                      composableAtomicPtb: true,
                      bestFor: ['everyday_market_swaps', 'long_tail_tokens', 'blended_spot'],
                      aggregates: ['Aftermath AMM', 'Cetus', 'Bluefin', 'DeepBook V3', 'Turbos', 'FlowX', 'Kriya', 'Momentum', 'Magma', 'STEAMM'],
                    },
                    {
                      id: 'sevenk_aggregator',
                      label: '7K Meta-Aggregator',
                      type: 'aggregator',
                      liveOnTestnet: false,
                      liveOnMainnet: true,
                      composableAtomicPtb: true,
                      bestFor: ['everyday_market_swaps', 'long_tail_tokens', 'blended_spot'],
                      aggregates: ['7K Multi-DEX', 'Cetus', 'Bluefin', 'Aftermath', 'DeepBook V3', 'Turbos', 'FlowX', 'Kriya', 'Momentum', 'Magma', 'Ferra', 'Obric'],
                    },
                    {
                      id: 'bluefin_spot',
                      label: 'Bluefin Spot CLMM',
                      type: 'clmm_spot',
                      liveOnTestnet: false,
                      liveOnMainnet: true,
                      composableAtomicPtb: true,
                      bestFor: ['everyday_market_swaps', 'tight_spread_majors', 'blended_spot'],
                      aggregates: ['Bluefin Spot CLMM'],
                    },
                    {
                      id: 'blended',
                      label: 'Blended Multi-Venue Split (Single Atomic PTB)',
                      type: 'blended_split',
                      liveOnTestnet: false,
                      liveOnMainnet: true,
                      composableAtomicPtb: true,
                      bestFor: ['best_blended_spot_execution', 'low_price_impact_size'],
                      aggregates: ['Cetus Aggregator', 'Aftermath Router', '7K Aggregator', 'Bluefin Spot'],
                    },
                    {
                      id: 'deepbook_v3',
                      label: 'DeepBook V3 CLOB',
                      type: 'clob',
                      liveOnTestnet: true,
                      liveOnMainnet: true,
                      composableAtomicPtb: true,
                      bestFor: ['limit_orders', 'orderbook_execution', 'testnet_swaps'],
                    },
                    {
                      id: 'flowx',
                      label: 'FlowX Pools (explicit override)',
                      type: 'amm_clmm',
                      liveOnTestnet: false,
                      liveOnMainnet: true,
                      composableAtomicPtb: true,
                    },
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
