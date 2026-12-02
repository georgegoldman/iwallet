import { z } from 'zod';
import { findIWalletAgentStrict, getAgentPortfolio } from '../../index.js';
import { fetchRealtimeSuiPrice, formatFiatValue, type PriceFetchFn } from '../../price/sui-price.js';
import { type AuthUser } from '../../auth/user-context.js';
import { defineTool, asText, asError, type McpToolDefinition } from './types.js';

export interface ExecuteGetSuiPriceDeps {
  fetchFn?: PriceFetchFn;
  nowFn?: () => number;
  getPortfolioFn?: (ownerOrAgent?: string) => Promise<any>;
  findAgentFn?: (ownerOrEmail?: string) => Promise<any>;
}

export async function executeGetSuiPrice(
  args: {
    currency?: string;
    suiAmount?: number;
    fiatAmount?: number;
    includeWalletValuation?: boolean;
    fresh?: boolean;
  },
  user: AuthUser,
  deps?: ExecuteGetSuiPriceDeps
) {
  try {
    const quote = await fetchRealtimeSuiPrice({
      currency: args.currency,
      suiAmount: args.suiAmount,
      fiatAmount: args.fiatAmount,
      fresh: args.fresh,
      fetchFn: deps?.fetchFn,
      nowFn: deps?.nowFn,
    });

    let walletValuation: {
      hasIWallet: boolean;
      suinsName: string | null;
      suiBalance: number;
      formattedSuiBalance: string;
      suiValueInCurrency: number;
      formattedSuiValue: string;
      usdcBalance: number;
      estimatedTotalFiatValue?: number;
      formattedEstimatedTotalFiatValue?: string;
    } | null = null;

    if (args.includeWalletValuation) {
      const findFn = deps?.findAgentFn || findIWalletAgentStrict;
      const portfolioFn = deps?.getPortfolioFn || getAgentPortfolio;
      const activeIWallet = await findFn(user.address || user.agentId || user.gmail).catch(
        () => null
      );
      const target = activeIWallet?.identity_id || user.agentId || user.address || user.gmail;
      if (target) {
        const portfolio = await portfolioFn(target).catch(() => null);
        if (portfolio?.hasIWallet) {
          const suiBalance = Number(
            portfolio.sui?.balanceSui ?? portfolio.sui?.totalAvailableSui ?? 0
          );
          const usdcBalance = Number(portfolio.usdc?.balanceHuman ?? 0);
          const suiValueInCurrency = suiBalance * quote.price;
          const usdcInCurrency = usdcBalance * quote.fxRateFromUsd;
          const totalFiat = suiValueInCurrency + usdcInCurrency;

          walletValuation = {
            hasIWallet: true,
            suinsName: portfolio.suinsName || null,
            suiBalance: Number(suiBalance.toFixed(6)),
            formattedSuiBalance:
              portfolio.sui?.formattedBalance ||
              `${suiBalance.toLocaleString('en-US', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 4,
              })} SUI`,
            suiValueInCurrency: Number(suiValueInCurrency.toFixed(4)),
            formattedSuiValue: formatFiatValue(suiValueInCurrency, quote.currency),
            usdcBalance: Number(usdcBalance.toFixed(2)),
            ...(usdcBalance > 0
              ? {
                  estimatedTotalFiatValue: Number(totalFiat.toFixed(4)),
                  formattedEstimatedTotalFiatValue: formatFiatValue(totalFiat, quote.currency),
                }
              : {}),
          };
        } else {
          walletValuation = {
            hasIWallet: false,
            suinsName: null,
            suiBalance: 0,
            formattedSuiBalance: '0.00 SUI',
            suiValueInCurrency: 0,
            formattedSuiValue: formatFiatValue(0, quote.currency),
            usdcBalance: 0,
          };
        }
      }
    }

    return asText({
      ...quote,
      ...(walletValuation ? { walletValuation } : {}),
    });
  } catch (error) {
    return asError('Error fetching real-time SUI price', error);
  }
}

export const PRICE_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'get_sui_price',
    agent: 'market',
    risk: 'R',
    readOnly: true,
    description:
      'Fetches the live real-time SUI market price (USD and local fiat currencies such as NGN, EUR, GBP, CAD, JPY), 24-hour % change, 24h high/low/volume, market cap, and exact SUI <-> fiat conversions via Pyth Network Oracle, Coinbase Exchange, and CoinGecko. Set includeWalletValuation=true when the user asks how much their iWallet SUI balance is worth.',
    schema: {
      currency: z
        .string()
        .default('USD')
        .describe(
          'Target fiat quote currency code (e.g. "USD", "NGN", "EUR", "GBP", "CAD", "JPY", "KES", "INR")'
        ),
      suiAmount: z
        .number()
        .positive()
        .optional()
        .describe('Optional SUI quantity to value in the target fiat currency (e.g. 25 for 25 SUI)'),
      fiatAmount: z
        .number()
        .positive()
        .optional()
        .describe(
          'Optional fiat amount to convert into exact SUI & MIST (e.g. 10 when user says "send $10 worth of SUI")'
        ),
      includeWalletValuation: z
        .boolean()
        .default(false)
        .describe(
          'Set true when the user asks how much their own iWallet SUI balance or portfolio is worth in USD/fiat'
        ),
      fresh: z
        .boolean()
        .default(false)
        .describe('Set true to bypass the 10-second spot cache and force a fresh oracle fetch'),
    },
    handler: async (args, user) => executeGetSuiPrice(args, user),
  }),
];
