import { Transaction } from "@mysten/sui/transactions";

// ⚠️ Ensure this path correctly points to your schema functions file
import * as defiActions from "../tools/deepbook/schema_function.ts";

// ── Functions that build or add to a transaction block ──
const TX_BUILDERS = new Set([
  "createBalanceManager",
  "depositIntoManager",
  "withdrawFund",
  "withdrawAllDeep",
  "mintAndUseTradeCap",
  "mintDepositCap",
  "addDeepPricePoint",
  "updatePoolAllowedVersions",
  "createPermissionlessPool",
  "mintRefferal", // Note: Spelled to match your explicit export
  "updateReferralMultiplier",
  "claimReferralRewards",
  "placeLimitOrder",
  "placeMarketOrder",
  "cancelOrder",
  "cancelOrders",
  "cancelAllOrders",
  "modifyOrder",
  "withdrawSettledAmounts",
  "withdrawSettledAmountsPermissionless",
  "borrowBaseAsset",
  "returnBaseAsset",
  "borrowQuoteAsset",
  "returnQuoteAsset",
  "swapExactBaseForQuote",
  "swapExactQuoteForBase",
  "swapExactQuantity",
  "swapExactQuantityWithManager",
  "stake",
  "unstake",
  "submitProposal",
  "vote",
  "claimRebates",
  "send",
  "agentWithdraw",
]);

// ── Exact argument mapping based on schema_function.ts ──
// Use "__TX__" to inject the Transaction object and "__IWALLET_ID__" to inject iWalletId
// in the exact positional index required by the target function.
const parameterOrderMap: Record<string, string[]> = {
  // Balance Manager (tx injected at the end)
  createBalanceManager: ["address", "__TX__"],
  depositIntoManager: ["managerKey", "coinKey", "amount", "__TX__"],
  withdrawFund: ["managerKey", "coinKey", "amount", "__TX__"],
  withdrawAllDeep: ["managerKey", "coinKey", "__TX__"],
  mintAndUseTradeCap: ["managerKey", "traderAddress", "__TX__"],
  mintDepositCap: ["managerKey", "recipient", "__TX__"],

  // Account & Queries
  account: ["poolKey", "balanceManagerKey"],
  accountOpenOrders: ["poolKey", "managerKey"],
  checkManagerBalance: ["managerKey", "coinKey"],
  getOrder: ["poolKey", "orderId"],
  getQuantityOut: ["poolKey", "baseQuantity", "quoteQuantity"],
  getLevel2Range: ["poolKey", "priceLow", "priceHigh", "isBid"],
  getLevel2TicksFromMid: ["poolKey", "ticks"],
  lockedBalance: ["poolKey", "balanceManagerKey"],
  poolTradeParams: ["poolKey"],
  vaultBalances: ["poolKey"],
  getPoolIdByAssets: ["baseType", "quoteType"],
  midPrice: ["poolKey"],
  whitelisted: ["poolKey"],
  poolBookParams: ["poolKey"],
  getOrders: ["poolKey", "orderIds"],
  getPoolDeepPrice: ["poolKey"],
  getBalanceManagerIds: ["owner"],
  getAvailableCoins: ["network"],
  getCoinDetails: ["coinSymbol", "network"],
  getAvailablePools: ["network"],
  getPoolDetails: ["poolKey", "network"],
  getWalletCoins: ["coinSymbol", "walletAddress"],

  // Config & Referrals
  addDeepPricePoint: ["targetPoolKey", "referencePoolKey"],
  updatePoolAllowedVersions: ["poolKey"],
  createPermissionlessPool: [
    "baseCoinKey",
    "quoteCoinKey",
    "tickSize",
    "lotSize",
    "minSize",
    "deepCoin",
  ],
  mintRefferal: ["poolKey", "multiplier"],
  updateReferralMultiplier: ["poolKey", "referral", "multiplier"],
  claimReferralRewards: ["poolKey", "referral"],
  getReferralBalances: ["poolKey", "referral"],

  // DeepBook Trading
  placeLimitOrder: [
    "poolKey",
    "balanceManagerKey",
    "clientOrderId",
    "price",
    "quantity",
    "isBid",
    "expiration",
    "orderType",
    "selfMatchingOption",
    "payWithDeep",
  ],
  placeMarketOrder: [
    "poolKey",
    "balanceManagerKey",
    "clientOrderId",
    "quantity",
    "isBid",
    "selfMatchingOption",
    "payWithDeep",
  ],
  cancelOrder: ["poolKey", "balanceManagerKey", "orderId"],
  cancelOrders: ["poolKey", "balanceManagerKey", "orderIds"],
  cancelAllOrders: ["poolKey", "balanceManagerKey"],
  modifyOrder: ["poolKey", "balanceManagerKey", "orderId", "newQuantity"],
  withdrawSettledAmounts: ["poolKey", "balanceManagerKey"],
  withdrawSettledAmountsPermissionless: ["poolKey", "balanceManagerKey"],

  // Flash Loans
  borrowBaseAsset: ["poolKey", "borrowAmount"],
  returnBaseAsset: ["poolKey", "borrowAmount", "baseCoinInput", "flashLoanId"],
  borrowQuoteAsset: ["poolKey", "borrowAmount"],
  returnQuoteAsset: [
    "poolKey",
    "borrowAmount",
    "quoteCoinInput",
    "flashLoanId",
  ],

  // Swaps
  swapExactBaseForQuote: [
    "poolKey",
    "amount",
    "deepAmount",
    "minOut",
    "deepCoin",
    "baseCoin",
    "quoteCoin",
  ],
  swapExactQuoteForBase: [
    "poolKey",
    "amount",
    "deepAmount",
    "minOut",
    "deepCoin",
    "baseCoin",
    "quoteCoin",
  ],
  swapExactQuantity: [
    "poolKey",
    "amount",
    "deepAmount",
    "minOut",
    "isBaseToCoin",
    "baseCoin",
    "quoteCoin",
    "deepCoin",
  ],
  swapExactQuantityWithManager: [
    "poolKey",
    "balanceManagerKey",
    "amount",
    "minOut",
    "isBaseToCoin",
    "tradeCap",
    "depositCap",
    "withdrawCap",
    "baseCoin",
    "quoteCoin",
  ],

  // Governance
  stake: ["poolKey", "balanceManager", "stakeAmount"],
  unstake: ["poolKey", "balanceManager", "stakeAmount"],
  submitProposal: [
    "poolKey",
    "balanceManagerKey",
    "takerFee",
    "makerFee",
    "stakeRequired",
  ],
  vote: ["poolKey", "balanceManagerKey", "proposal_id"],
  claimRebates: ["poolKey", "balanceManagerKey"],

  // Core Sui (tx injected at the start)
  send: ["__TX__", "assetObjectId", "amount", "address"],
  agentWithdraw: ["__TX__", "__IWALLET_ID__", "amount", "address"],
};

export function isTxBuilder(name: string): boolean {
  return TX_BUILDERS.has(name);
}

export async function executeDefiFunction(
  functionName: string,
  args: Record<string, unknown>,
  tx?: Transaction,
  iWalletId?: string,
): Promise<any> {
  const targetFunction = defiActions[functionName as keyof typeof defiActions];

  if (typeof targetFunction !== "function") {
    throw new Error(
      `❌ "${functionName}" does not exist in the registry module`,
    );
  }

  const exactParamSequence = parameterOrderMap[functionName];

  if (!exactParamSequence) {
    throw new Error(`❌ "${functionName}" has no defined parameter order`);
  }

  // 1. Build positional args, substituting __TX__ and __IWALLET_ID__ where declared
  const positionalArgs = exactParamSequence.map((paramKey) => {
    if (paramKey === "__TX__") {
      if (!tx)
        throw new Error(
          `❌ "${functionName}" requires a transaction block but none was provided.`,
        );
      return tx;
    }
    if (paramKey === "__IWALLET_ID__") {
      if (!iWalletId)
        throw new Error(
          `❌ "${functionName}" requires iWalletId but none was provided.`,
        );
      return iWalletId;
    }
    return args[paramKey];
  });

  // 2. Logging for debug visibility
  console.log(
    `🚀 Invoking actions.${functionName}(${exactParamSequence
      .map((key, idx) => {
        if (key === "__TX__") return "tx";
        if (key === "__IWALLET_ID__") return "iWalletId";
        const val = positionalArgs[idx];
        return typeof val === "object" ? JSON.stringify(val) : String(val);
      })
      .join(", ")})`,
  );

  // 3. Invoke the target wrapper function
  const out = await Reflect.apply(targetFunction as any, null, positionalArgs);

  // 4. Return a lightweight stub for PTB builders so we don't flood the LLM context
  return TX_BUILDERS.has(functionName)
    ? {
        status: "staged_in_ptb",
        note: `${functionName} successfully added to the transaction block.`,
      }
    : out;
}
