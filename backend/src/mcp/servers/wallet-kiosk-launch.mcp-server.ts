import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  createExecutionContext,
  runWithExecutionContext,
  type AuthUser,
} from '../../auth/user-context.js';
import {
  checkSuiCliAvailability,
  renderNftContractFromTemplate,
} from '../../nft/nft-template-compiler.js';
import {
  getNftTemplateDescriptor,
  listNftTemplateDescriptors,
} from '../../nft/nft-template-registry.js';
import { buildNftArtStudioPayload } from '../../nft/dicebear-catalog.js';
import { nftKioskServiceSingleton } from '../../nft/nft-kiosk.service.js';
import { tokenRegistryServiceSingleton } from '../../wallet/token-registry.service.js';
import {
  ECHARTS_DIAGRAM_TYPES,
  ONCHAIN_VISUALIZATION_PRESETS,
} from '../../visualization/echarts-diagram.types.js';
import { coinGeckoMcpClientSingleton } from '../../coingecko-mcp/coingecko-mcp.client.js';
import { MCP_TOOLS, resolveMcpServerDomain } from '../tools/index.js';
import {
  createDomainMcpServer,
  ResourceTemplate,
  resolveMcpSessionMeta,
} from './create-domain-mcp-server.js';

export const WALLET_KIOSK_LAUNCH_MCP_SERVER_NAME = 'iwallet-wallet-kiosk-launch-mcp';

/**
 * Layer 4 Domain MCP Server #4: Wallet, Identity (SuiNS), Policy, Memory,
 * Dynamic Coin<T> Registry, Meme Coin Launchpad, and Generic Move 2024 NFT & Native Sui Kiosk MCP.
 *
 * Exposes tools + 5 MCP Resources + 2 MCP Prompts directly in-memory or over stdio (zero HTTP layer).
 */
export function createWalletKioskLaunchMcpServer(boundUser?: AuthUser): McpServer {
  const tools = MCP_TOOLS.filter((t) => resolveMcpServerDomain(t) === 'wallet-kiosk-launch');
  return createDomainMcpServer({
    domain: 'wallet-kiosk-launch',
    name: WALLET_KIOSK_LAUNCH_MCP_SERVER_NAME,
    version: '2.0.0',
    tools,
    boundUser,
    registerExtras: (server, bound) => {
      // Resource 1: Generic NFT Contract Templates Catalog
      server.registerResource(
        'nft-templates',
        'nft://templates',
        {
          title: 'Generic Move 2024 NFT Contract Templates',
          description: 'Catalog of all 6 built-in Move 2024 NFT contract archetypes, custom field types, and Sui CLI status.',
          mimeType: 'application/json',
        },
        async () => {
          const cli = await checkSuiCliAvailability();
          return {
            contents: [
              {
                uri: 'nft://templates',
                mimeType: 'application/json',
                text: JSON.stringify(
                  {
                    suiCliAvailable: cli.available,
                    suiCliVersion: cli.version,
                    defaultDeploymentMode: cli.available ? 'dedicated_contract' : 'shared_fast',
                    templates: listNftTemplateDescriptors(),
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }
      );

      // Resource 2: Specific NFT Template Spec + Sample Move 2024 Skeleton
      server.registerResource(
        'nft-template-detail',
        new ResourceTemplate('nft://templates/{templateKind}', {
          list: async () => ({
            resources: listNftTemplateDescriptors().map((t) => ({
              uri: `nft://templates/${t.kind}`,
              name: t.title,
              description: t.tagline,
              mimeType: 'application/json',
            })),
          }),
        }),
        {
          title: 'NFT Template Detail & Move 2024 Source Skeleton',
          description: 'Full field schema, lifecycle actions, events, and rendered Move 2024 skeleton for a templateKind.',
          mimeType: 'application/json',
        },
        async (uri, vars) => {
          const kind = String(vars?.templateKind || 'collectible_pfp');
          const descriptor = getNftTemplateDescriptor(kind);
          const sample = renderNftContractFromTemplate({
            name: `Sample ${descriptor.defaultStructSuffix}`,
            symbol: descriptor.kind.slice(0, 4).toUpperCase(),
            templateKind: descriptor.kind,
          });
          return {
            contents: [
              {
                uri: uri.href,
                mimeType: 'application/json',
                text: JSON.stringify(
                  {
                    descriptor,
                    sampleManifest: sample.manifest,
                    sampleMoveSource: sample.mainMoveSource,
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }
      );

      // Resource 3: Authenticated User Personal Kiosk & NFT Portfolio
      server.registerResource(
        'nft-kiosk-portfolio',
        'nft://kiosk/portfolio',
        {
          title: 'Personal Sui Kiosk & NFT Portfolio',
          description: 'Authenticated user personal Kiosk, withdrawable SUI profits, owned NFTs, and launched collections.',
          mimeType: 'application/json',
        },
        async (_uri, extra) => {
          const { user, sessionId } = resolveMcpSessionMeta(extra, bound);
          const execCtx = createExecutionContext({ user, sessionId });
          const portfolio = await runWithExecutionContext(execCtx, () =>
            nftKioskServiceSingleton.getPortfolio(execCtx.user)
          );
          return {
            contents: [
              {
                uri: 'nft://kiosk/portfolio',
                mimeType: 'application/json',
                text: JSON.stringify(portfolio, null, 2),
              },
            ],
          };
        }
      );

      // Resource 4: Active Platform Kiosk Marketplace Listings
      server.registerResource(
        'nft-marketplace-listings',
        'nft://marketplace/listings',
        {
          title: 'Platform Sui Kiosk Marketplace Listings',
          description: 'Live active platform Sui Kiosk listings, royalties, and recent activity.',
          mimeType: 'application/json',
        },
        async () => {
          const market = await nftKioskServiceSingleton.browseMarketplace({ limit: 30 });
          return {
            contents: [
              {
                uri: 'nft://marketplace/listings',
                mimeType: 'application/json',
                text: JSON.stringify(market, null, 2),
              },
            ],
          };
        }
      );

      // Resource 5: Canonical Dynamic Coin<T> Registry
      server.registerResource(
        'wallet-token-registry',
        'wallet://tokens/registry',
        {
          title: 'Canonical Sui Coin<T> Token Registry',
          description: 'Verified Coin<T> types & decimals on the active Sui network.',
          mimeType: 'application/json',
        },
        async () => ({
          contents: [
            {
              uri: 'wallet://tokens/registry',
              mimeType: 'application/json',
              text: JSON.stringify(
                {
                  network: tokenRegistryServiceSingleton.getNetwork(),
                  tokens: tokenRegistryServiceSingleton.listCanonicalTokens(),
                },
                null,
                2
              ),
            },
          ],
        })
      );

      // Prompt 1: Guided Generic Move 2024 NFT Contract Design
      server.registerPrompt(
        'design_nft_contract',
        {
          title: 'Design Generic Move 2024 NFT Contract',
          description:
            'Guides the agent to pick the right NFT archetype, custom typed fields, royalty & Kiosk lock policy, and preview bytecode before deploying.',
          argsSchema: {
            useCase: z.string().describe('Event or asset description (e.g., "VIP concert ticket for Lagos Tech Fest")'),
          },
        },
        ({ useCase }) => ({
          messages: [
            {
              role: 'user',
              content: {
                type: 'text',
                text: [
                  `Design a bespoke Sui Move 2024 NFT contract for: "${useCase}".`,
                  '1. Call list_nft_templates to inspect the 6 built-in archetypes (collectible_pfp, event_ticket, membership_pass, gaming_asset, soulbound_badge, custom).',
                  '2. Call browse_nft_art_styles so the user can choose from all 7 DiceBear v11.x categories (69 styles, including 22 animated SVG styles) or upload their own custom NFT collection images.',
                  '3. Pick the best matching templateKind and define any extra customFields / templateConfig needed.',
                  '4. Call preview_nft_contract with compile=true to verify valid Move 2024 bytecode + Sui Display V2 before deploying with launch_nft_collection.',
                ].join('\n'),
              },
            },
          ],
        })
      );

      // Resource 6: DiceBear v11.x Curated NFT Art Styles Catalog
      server.registerResource(
        'nft-dicebear-styles',
        'nft://art/dicebear-styles',
        {
          title: 'DiceBear v11.x NFT Artwork Categories & 69 Styles Catalog',
          description:
            'All 7 curated DiceBear v11.x artwork categories covering all 69 official styles (including 22 live-animated SVG styles), gradient backdrop palettes, and template recommendations.',
          mimeType: 'application/json',
        },
        async () => ({
          contents: [
            {
              uri: 'nft://art/dicebear-styles',
              mimeType: 'application/json',
              text: JSON.stringify(buildNftArtStudioPayload(), null, 2),
            },
          ],
        })
      );

      // Resource 7: Apache ECharts 6 Data Visualization Gallery & Conversation Mapping
      server.registerResource(
        'echarts-visualization-gallery',
        'charts://gallery',
        {
          title: 'Apache ECharts 6 Data Visualization Gallery & Conversation Playbook',
          description:
            'All 24 Apache ECharts 6 diagram types and 12 live on-chain presets supported by render_data_visualization.',
          mimeType: 'application/json',
        },
        async () => ({
          contents: [
            {
              uri: 'charts://gallery',
              mimeType: 'application/json',
              text: JSON.stringify(
                {
                  library: 'Apache ECharts 6',
                  referenceUrl: 'https://echarts.apache.org/en/index.html',
                  tool: 'render_data_visualization',
                  diagramTypes: ECHARTS_DIAGRAM_TYPES,
                  onChainPresets: ONCHAIN_VISUALIZATION_PRESETS,
                  conversationMapping: {
                    portfolio_allocation: ['pie (donut/rose)', 'treemap', 'sunburst'],
                    rankings_and_comparisons: ['bar (vertical/horizontal/grouped/stacked/waterfall/polar)', 'pictorial_bar'],
                    trends_and_prices: ['line', 'area', 'candlestick', 'combo'],
                    cashflow_and_routing: ['sankey', 'chord', 'lines'],
                    multi_factor_scoring: ['radar', 'parallel'],
                    correlations_and_outliers: ['scatter (scatter/bubble/effect/beeswarm)', 'boxplot'],
                    activity_and_matrices: ['heatmap', 'calendar', 'matrix'],
                    hierarchies_and_networks: ['tree (orthogonal/radial)', 'treemap', 'sunburst', 'graph (force/circular)'],
                    funnels_and_depth: ['funnel'],
                    kpis_and_risk_meters: ['gauge (speedometer/ring/grade)'],
                    shifting_composition: ['theme_river'],
                  },
                },
                null,
                2
              ),
            },
          ],
        })
      );

      // Resource 8: CoinGecko Official MCP Server Bridge Status & Usage
      server.registerResource(
        'coingecko-official-mcp',
        'coingecko://mcp-server',
        {
          title: 'CoinGecko Official Remote MCP Server Bridge',
          description:
            'Live connection metadata and tools for CoinGecko Official MCP Server (https://docs.coingecko.com/ai-integration/mcp-server).',
          mimeType: 'application/json',
        },
        async () => ({
          contents: [
            {
              uri: 'coingecko://mcp-server',
              mimeType: 'application/json',
              text: JSON.stringify(
                {
                  ...coinGeckoMcpClientSingleton.getStatus(),
                  bridgeTools: ['coingecko_mcp_search_docs', 'coingecko_mcp_execute'],
                },
                null,
                2
              ),
            },
          ],
        })
      );

      // Prompt 2: Kiosk Listing & Royalty Strategy
      server.registerPrompt(
        'kiosk_listing_strategy',
        {
          title: 'Sui Kiosk Listing & Exclusive Offer Strategy',
          description:
            'Guides checking Kiosk custody, royalty BPS, and choosing public Kiosk listing vs exclusive PurchaseCap offer.',
          argsSchema: {
            nftRef: z.string().describe('NFT name or 0x object ID'),
            targetBuyer: z.string().optional().describe('Optional @username or .iwallet.sui for exclusive PurchaseCap'),
          },
        },
        ({ nftRef, targetBuyer }) => ({
          messages: [
            {
              role: 'user',
              content: {
                type: 'text',
                text: [
                  `Prepare a Sui Kiosk listing strategy for "${nftRef}"${targetBuyer ? ` reserved for ${targetBuyer}` : ''}.`,
                  '1. Call manage_my_kiosk to confirm custody state (wallet / placed / locked) and transferability.',
                  '2. If non-transferable (soulbound_badge), explain that listing is blocked on-chain.',
                  '3. Otherwise check browse_nft_marketplace floor prices and call list_nft_in_kiosk (with exclusiveBuyer if reserving a PurchaseCap).',
                ].join('\n'),
              },
            },
          ],
        })
      );
    },
  });
}
