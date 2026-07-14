import { executeDefiFunction } from "./execution_registry_raw.ts";

type ToolEntry = {
  execute: (
    name: string,
    args: any,
    tx: any,
    iWalletId?: string,
  ) => Promise<any>;
  label: (result: any) => string;
};

// Helper for functions that just stage operations in the PTB
const getBuilderLabel = (defaultMsg: string) => (r: any) =>
  r?.status === "staged_in_ptb" ? r.note : defaultMsg;

export const ToolRegistry: Record<string, ToolEntry> = {
  // ── Wallet & Coin Operations ──
  getAvailableCoins: {
    execute: executeDefiFunction,
    label: (r) => `Found ${Array.isArray(r) ? r.length : 0} available coins.`,
  },
  getCoinDetails: {
    execute: executeDefiFunction,
    label: (r) => `Fetched details for ${r?.type?.split("::")[2] || "coin"}.`,
  },
  getWalletCoins: {
    execute: executeDefiFunction,
    label: () => `Wallet balances updated.`,
  },
  send: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Sent funds to recipient.`),
  },
  agentWithdraw: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`ZKP withdrawal staged.`),
  },

  // ── DeepBook Trading ──
  placeLimitOrder: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Limit order submitted.`),
  },
  placeMarketOrder: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Market order executed.`),
  },
  getOrder: {
    execute: executeDefiFunction,
    label: (r) => (r ? `Order status: ${r.status}` : "Order not found."),
  },
  getOrders: {
    execute: executeDefiFunction,
    label: (r) => `Retrieved ${Array.isArray(r) ? r.length : 0} orders.`,
  },
  cancelOrder: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Order cancelled.`),
  },
  cancelOrders: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Multiple orders cancelled.`),
  },
  cancelAllOrders: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`All orders cancelled.`),
  },
  modifyOrder: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Order modified.`),
  },
  accountOpenOrders: {
    execute: executeDefiFunction,
    label: (r) => `Found ${Array.isArray(r) ? r.length : 0} open orders.`,
  },
  withdrawSettledAmounts: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Settled amounts withdrawn.`),
  },
  withdrawSettledAmountsPermissionless: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Permissionless settled amounts withdrawn.`),
  },

  // ── Swaps ──
  swapExactBaseForQuote: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Swapped base for quote.`),
  },
  swapExactQuoteForBase: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Swapped quote for base.`),
  },
  swapExactQuantity: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Exact quantity swap staged.`),
  },
  swapExactQuantityWithManager: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Manager swap staged.`),
  },

  // ── Balance Manager & Caps ──
  createBalanceManager: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Balance manager created.`),
  },
  depositIntoManager: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Funds deposited into manager.`),
  },
  withdrawFund: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Funds withdrawn from manager.`),
  },
  withdrawAllDeep: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`All DEEP tokens withdrawn.`),
  },
  checkManagerBalance: {
    execute: executeDefiFunction,
    label: (r) => `Manager balance: ${r?.balance || 0} ${r?.coinType || ""}.`,
  },
  checkAllManagerBalances: {
    execute: executeDefiFunction,
    label: (r) => `Found balances for ${Array.isArray(r) ? r.length : 0} coins.`,
  },
  getAllWalletBalances: {
    execute: executeDefiFunction,
    label: (r) => `Found ${Array.isArray(r) ? r.length : 0} wallet coin balances.`,
  },
  getBalanceManagerIds: {
    execute: executeDefiFunction,
    label: (r) => `Found ${Array.isArray(r) ? r.length : 0} balance managers.`,
  },
  mintAndUseTradeCap: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Trade capability minted and applied.`),
  },
  mintDepositCap: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Deposit capability minted.`),
  },

  // ── Pool Operations & Config ──
  getAvailablePools: {
    execute: executeDefiFunction,
    label: (r) => `Found ${Array.isArray(r) ? r.length : 0} available pools.`,
  },
  getPoolDetails: {
    execute: executeDefiFunction,
    label: (r) =>
      `Pool details retrieved for ${r?.poolId?.slice(0, 8) || "pool"}...`,
  },
  getPoolIdByAssets: {
    execute: executeDefiFunction,
    label: (r) => `Pool ID resolved: ${r?.slice(0, 8) || "unknown"}...`,
  },
  getPoolDeepPrice: {
    execute: executeDefiFunction,
    label: () => `Pool DEEP price retrieved.`,
  },
  createPermissionlessPool: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Permissionless pool creation staged.`),
  },
  updatePoolAllowedVersions: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Pool allowed versions updated.`),
  },
  addDeepPricePoint: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`DEEP price point added.`),
  },
  poolTradeParams: {
    execute: executeDefiFunction,
    label: () => `Pool trade parameters retrieved.`,
  },
  poolBookParams: {
    execute: executeDefiFunction,
    label: () => `Pool book parameters retrieved.`,
  },

  // ── Price & Market Data ──
  midPrice: {
    execute: executeDefiFunction,
    label: (r) => `Mid price: ${r || "retrieved"}.`,
  },
  getLevel2Range: {
    execute: executeDefiFunction,
    label: () => `Level 2 range data retrieved.`,
  },
  getLevel2TicksFromMid: {
    execute: executeDefiFunction,
    label: () => `Level 2 ticks from mid retrieved.`,
  },
  getQuantityOut: {
    execute: executeDefiFunction,
    label: () => `Output quantity calculated.`,
  },

  // ── Flash Loans ──
  borrowBaseAsset: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Borrow base asset staged.`),
  },
  returnBaseAsset: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Return base asset staged.`),
  },
  borrowQuoteAsset: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Borrow quote asset staged.`),
  },
  returnQuoteAsset: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Return quote asset staged.`),
  },

  // ── Staking & Governance ──
  stake: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Stake action staged.`),
  },
  unstake: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Unstake action staged.`),
  },
  lockedBalance: {
    execute: executeDefiFunction,
    label: () => `Locked balance retrieved.`,
  },
  submitProposal: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Proposal submission staged.`),
  },
  vote: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Vote cast staged.`),
  },
  claimRebates: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Claim rebates staged.`),
  },

  // ── Referrals ──
  mintRefferal: {
    // Spelled matching the exact wrapper export
    execute: executeDefiFunction,
    label: getBuilderLabel(`Referral minted.`),
  },
  updateReferralMultiplier: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Referral multiplier updated.`),
  },
  claimReferralRewards: {
    execute: executeDefiFunction,
    label: getBuilderLabel(`Referral rewards claimed.`),
  },
  getReferralBalances: {
    execute: executeDefiFunction,
    label: () => `Referral balances retrieved.`,
  },

  // ── Utility ──
  account: {
    execute: executeDefiFunction,
    label: () => `Account details retrieved.`,
  },
  vaultBalances: {
    execute: executeDefiFunction,
    label: () => `Vault balances retrieved.`,
  },
  whitelisted: {
    execute: executeDefiFunction,
    label: (r) => `Whitelist status: ${r ? "Yes" : "No"}.`,
  },
};

export async function executeAndFormat(
  name: string,
  args: any,
  tx: any,
  iWalletId?: string,
) {
  const tool = ToolRegistry[name];

  if (!tool) {
    const result = await executeDefiFunction(name, args, tx, iWalletId);
    // Use getBuilderLabel safely as a fallback for unregistered tools
    const isPtbStaged = result?.status === "staged_in_ptb";
    return {
      raw: result,
      readable: isPtbStaged ? result.note : `Executed ${name}.`,
    };
  }

  const result = await tool.execute(name, args, tx, iWalletId);
  return { raw: result, readable: tool.label(result) };
}

export { isTxBuilder } from "./execution_registry_raw.ts";
