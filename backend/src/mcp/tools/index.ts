import { TRANSFER_COIN_TOOLS } from './transfer-coin.tool.js';
import { SWAP_COIN_TOOLS } from './swap-coin.tool.js';
import { DEEPBOOK_TOOLS } from './deepbook.tool.js';
import { MINT_NFT_TOOLS } from './mint-nft.tool.js';
import { IWALLET_TOOLS } from './iwallet.tool.js';
import { LAUNCHPAD_TOOLS } from './launchpad.tool.js';
import { MEMORY_TOOLS } from './memory.tool.js';
import { PROFILE_TOOLS } from './profile.tool.js';
import { PRICE_TOOLS } from './price.tool.js';
import { MARKET_INTEL_TOOLS } from './market-intel.tool.js';
import { MARKET_RESEARCH_TOOLS } from './market-research.tool.js';
import type { McpToolDefinition } from './types.js';

export * from './types.js';
export {
  TRANSFER_COIN_TOOLS,
  SWAP_COIN_TOOLS,
  DEEPBOOK_TOOLS,
  MINT_NFT_TOOLS,
  IWALLET_TOOLS,
  LAUNCHPAD_TOOLS,
  MEMORY_TOOLS,
  PROFILE_TOOLS,
  PRICE_TOOLS,
  MARKET_INTEL_TOOLS,
  MARKET_RESEARCH_TOOLS,
};

/**
 * Complete registry of tools exposed by the iWallet MCP Server.
 * Matches the architecture diagram:
 *   voice -> mcp -> tools [ transfer coin, swap coin, mint nft, iwallet, launchpad, memory, profile, price, market-intel, market-research ]
 */
export const MCP_TOOLS: McpToolDefinition<any>[] = [
  ...TRANSFER_COIN_TOOLS,
  ...SWAP_COIN_TOOLS,
  ...DEEPBOOK_TOOLS,
  ...MINT_NFT_TOOLS,
  ...IWALLET_TOOLS,
  ...LAUNCHPAD_TOOLS,
  ...MEMORY_TOOLS,
  ...PROFILE_TOOLS,
  ...PRICE_TOOLS,
  ...MARKET_INTEL_TOOLS,
  ...MARKET_RESEARCH_TOOLS,
];

export const MCP_TOOLS_BY_NAME = new Map<string, McpToolDefinition<any>>(
  MCP_TOOLS.map((t) => [t.name, t])
);
