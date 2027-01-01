import { TRANSFER_COIN_TOOLS } from './transfer-coin.tool.js';
import { BILLS_TOOLS } from './bills.tool.js';
import { BULK_TRANSFER_TOOLS } from './bulk-transfer.tool.js';
import { ATOMIC_PTB_TOOLS } from './atomic-ptb.tool.js';
import { SWAP_COIN_TOOLS } from './swap-coin.tool.js';
import { DEEPBOOK_TOOLS } from './deepbook.tool.js';
import { SPOT_AGGREGATOR_TOOLS } from './spot-aggregator.tool.js';
import { PERPS_TOOLS } from './perps.tool.js';
import { YIELD_LP_TOOLS } from './yield.tool.js';
import { AUTOPILOT_TOOLS } from './autopilot.tool.js';
import { PREDICTION_TOOLS } from './prediction.tool.js';
import { TOKEN_REGISTRY_TOOLS } from './token-registry.tool.js';
import { MINT_NFT_TOOLS, NFT_KIOSK_TOOLS } from './mint-nft.tool.js';
import { IWALLET_TOOLS } from './iwallet.tool.js';
import { LAUNCHPAD_TOOLS } from './launchpad.tool.js';
import { MEMORY_TOOLS } from './memory.tool.js';
import { PROFILE_TOOLS } from './profile.tool.js';
import { PRICE_TOOLS } from './price.tool.js';
import { MARKET_INTEL_TOOLS } from './market-intel.tool.js';
import { MARKET_RESEARCH_TOOLS } from './market-research.tool.js';
import { STELLAR_TOOLS } from './stellar.tool.js';
import { NEAR_INTENTS_TOOLS } from './near-intents.tool.js';
import { NAIRA_ONRAMP_TOOLS } from './naira.tool.js';
import { VTU_TOOLS } from './vtu.tool.js';
import { VISUALIZATION_TOOLS } from './visualization.tool.js';
import { COINGECKO_MCP_TOOLS } from './coingecko-mcp.tool.js';
import { SUI_GUARD_TOOLS } from './sui-guard.tool.js';
import type { McpToolDefinition } from './types.js';

export * from './types.js';
export {
  TRANSFER_COIN_TOOLS,
  BILLS_TOOLS,
  BULK_TRANSFER_TOOLS,
  ATOMIC_PTB_TOOLS,
  SWAP_COIN_TOOLS,
  DEEPBOOK_TOOLS,
  SPOT_AGGREGATOR_TOOLS,
  PERPS_TOOLS,
  YIELD_LP_TOOLS,
  AUTOPILOT_TOOLS,
  PREDICTION_TOOLS,
  TOKEN_REGISTRY_TOOLS,
  MINT_NFT_TOOLS,
  NFT_KIOSK_TOOLS,
  IWALLET_TOOLS,
  LAUNCHPAD_TOOLS,
  MEMORY_TOOLS,
  PROFILE_TOOLS,
  PRICE_TOOLS,
  MARKET_INTEL_TOOLS,
  MARKET_RESEARCH_TOOLS,
  STELLAR_TOOLS,
  NEAR_INTENTS_TOOLS,
  NAIRA_ONRAMP_TOOLS,
  VTU_TOOLS,
  VISUALIZATION_TOOLS,
  COINGECKO_MCP_TOOLS,
  SUI_GUARD_TOOLS,
};

/**
 * Complete canonical tool registry federated across Layer 4's 4 Domain-Grouped MCP Servers:
 *   1. `spot-perps` (`iwallet-spot-perps-mcp`): Spot Aggregator + DeepBook CLOB + Perps/Leverage
 *   2. `yield-lp` (`iwallet-yield-lp-mcp`): STEAMM, Turbos, Momentum, Kriya, FlowX, Magma/Ferra, afSUI
 *   3. `prediction` (`iwallet-prediction-mcp`): Sui Move prediction-protocol markets & ZK settlement
 *   4. `wallet-kiosk-launch` (`iwallet-wallet-kiosk-launch-mcp`): Wallet, Coin<T> Registry, SuiNS, Policy, Memory, Launchpad & Generic Move 2024 NFTs/Kiosk
 */
export const MCP_TOOLS: McpToolDefinition<any>[] = [
  ...TRANSFER_COIN_TOOLS,
  ...BILLS_TOOLS,
  ...BULK_TRANSFER_TOOLS,
  ...ATOMIC_PTB_TOOLS,
  ...SWAP_COIN_TOOLS,
  ...DEEPBOOK_TOOLS,
  ...SPOT_AGGREGATOR_TOOLS,
  ...PERPS_TOOLS,
  ...YIELD_LP_TOOLS,
  ...AUTOPILOT_TOOLS,
  ...PREDICTION_TOOLS,
  ...TOKEN_REGISTRY_TOOLS,
  ...MINT_NFT_TOOLS,
  ...IWALLET_TOOLS,
  ...LAUNCHPAD_TOOLS,
  ...MEMORY_TOOLS,
  ...PROFILE_TOOLS,
  ...PRICE_TOOLS,
  ...MARKET_INTEL_TOOLS,
  ...MARKET_RESEARCH_TOOLS,
  ...STELLAR_TOOLS,
  ...NEAR_INTENTS_TOOLS,
  ...NAIRA_ONRAMP_TOOLS,
  ...VTU_TOOLS,
  ...VISUALIZATION_TOOLS,
  ...COINGECKO_MCP_TOOLS,
  ...SUI_GUARD_TOOLS,
];

export const MCP_TOOLS_BY_NAME = new Map<string, McpToolDefinition<any>>(
  MCP_TOOLS.map((t) => [t.name, t])
);
