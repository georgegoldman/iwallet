import { z } from 'zod';
import {
  getActiveSuiNetwork,
  tokenRegistryServiceSingleton,
} from '../../wallet/token-registry.service.js';
import { asStructuredError, asStructuredOk } from './envelope.js';
import { defineTool, type McpToolDefinition } from './types.js';

export const TOKEN_REGISTRY_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'resolve_token_metadata',
    title: 'Resolve Dynamic Sui Coin<T> Metadata',
    agent: 'wallet',
    mcpServer: 'wallet-kiosk-launch',
    risk: 'R',
    readOnly: true,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description:
      'Resolves ANY Sui token ticker (e.g. SUI, USDC, DEEP, WAL, CETUS, afSUI, haSUI, $TOKEN) or full Move Coin<T> type tag (0x...::module::COIN) to verified decimals, canonical coinType, symbol, name, and iconUrl via Sui RPC + Cetus/Aftermath lists before building any PTB.',
    schema: {
      query: z
        .string()
        .min(1)
        .describe('Token ticker (e.g. "SUI", "USDC", "afSUI", "$GOLDMAN") or full Move coinType "0x...::module::COIN"'),
      network: z
        .enum(['testnet', 'mainnet'])
        .optional()
        .describe('Optional Sui network override (defaults to active SUI_NETWORK)'),
    },
    handler: async ({ query, network }) => {
      const startedAtMs = Date.now();
      try {
        const meta = await tokenRegistryServiceSingleton.resolveTokenMetadata(query, {
          network: network || getActiveSuiNetwork(),
        });
        return asStructuredOk(
          { server: 'wallet-kiosk-launch', tool: 'resolve_token_metadata', startedAtMs },
          { token: meta }
        );
      } catch (err) {
        return asStructuredError(
          { server: 'wallet-kiosk-launch', tool: 'resolve_token_metadata', startedAtMs },
          'Error resolving Sui Coin<T> metadata',
          err
        );
      }
    },
  }),
];
