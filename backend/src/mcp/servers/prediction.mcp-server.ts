import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { AuthUser } from '../../auth/user-context.js';
import { listPredictionMarketsFromDb } from '../../db.js';
import { MCP_TOOLS, resolveMcpServerDomain } from '../tools/index.js';
import { createDomainMcpServer } from './create-domain-mcp-server.js';

export const PREDICTION_MCP_SERVER_NAME = 'iwallet-prediction-mcp';

/**
 * Layer 4 Domain MCP Server #3: Dedicated Prediction Markets MCP.
 * Consumed by the specialized A2A Prediction Worker Agent.
 * Executes atomic IIdentityV2 Bag ZK collateral bets & winnings redemption
 * against the on-chain Sui Move 2024 `prediction-protocol`.
 */
export function createPredictionMcpServer(boundUser?: AuthUser): McpServer {
  const tools = MCP_TOOLS.filter((t) => resolveMcpServerDomain(t) === 'prediction');
  return createDomainMcpServer({
    domain: 'prediction',
    name: PREDICTION_MCP_SERVER_NAME,
    version: '2.0.0',
    tools,
    boundUser,
    registerExtras: (server) => {
      server.registerResource(
        'prediction-markets',
        'prediction://markets',
        {
          title: 'Active On-Chain Sui Prediction Markets',
          description: 'Live open prediction markets indexed on Sui with implied probabilities.',
          mimeType: 'application/json',
        },
        async () => {
          const markets = await listPredictionMarketsFromDb({ limit: 30 }).catch(() => []);
          return {
            contents: [
              {
                uri: 'prediction://markets',
                mimeType: 'application/json',
                text: JSON.stringify({ count: markets.length, markets }, null, 2),
              },
            ],
          };
        }
      );

      server.registerPrompt(
        'evaluate_prediction_bet',
        {
          title: 'Evaluate Prediction Market Position',
          description:
            'Guides the Prediction Worker to check vault collateral, inspect odds/liquidity depth, verify spending caps, and propose a bounded stake.',
          argsSchema: {
            marketQuery: z.string().describe('Market question, topic, or 0x market ID'),
            proposedStakeSui: z.string().optional().describe('Optional desired stake in SUI'),
          },
        },
        ({ marketQuery, proposedStakeSui }) => ({
          messages: [
            {
              role: 'user',
              content: {
                type: 'text',
                text: [
                  `Evaluate prediction market "${marketQuery}"${proposedStakeSui ? ` with proposed stake ${proposedStakeSui} SUI` : ''}.`,
                  '1. Call get_agent_wallet_assets (read-only grant) to check available vault balance.',
                  '2. Call list_prediction_markets / get_market_odds to inspect implied probabilities, pool liquidity depth, and slippage.',
                  '3. Confirm the stake fits within the user policy cap and risk tolerance before calling buy_outcome_shares.',
                ].join('\n'),
              },
            },
          ],
        })
      );
    },
  });
}
