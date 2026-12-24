import { z } from 'zod';
import { currentExecutionContext, getAuthPrincipalKey } from '../../auth/user-context.js';
import {
  nearIntentsServiceSingleton,
  normalizeNearIntentsChain,
} from '../../near-intents/near-intents.service.js';
import { asError, asText, defineTool, type McpToolDefinition } from './types.js';

/**
 * NEAR Intents (1Click Cross-Chain Swap API) MCP Tools (`agent: 'wallet'`, `mcpServer: 'wallet-kiosk-launch'`).
 * Enables non-custodial cross-chain swaps across 39+ blockchains including Sui, Stellar, Solana,
 * Ethereum, Base, Arbitrum, Optimism, BSC, Polygon, Bitcoin, and NEAR.
 */
export const NEAR_INTENTS_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'near_intents_list_tokens',
    title: 'List Supported NEAR Intents Cross-Chain Tokens & Chains',
    agent: 'wallet',
    mcpServer: 'wallet-kiosk-launch',
    risk: 'R',
    readOnly: true,
    description:
      'Queries the live NEAR Intents 1Click token registry (230+ assets across 39+ blockchains including Sui, Stellar, Solana, Base, Ethereum, Arbitrum, Bitcoin, and NEAR) to inspect supported symbols, chains, decimals, and live USD prices.',
    schema: {
      chain: z
        .string()
        .optional()
        .describe('Optional chain filter (e.g. sui, stellar, sol, eth, base, arb, btc, near)'),
      query: z
        .string()
        .optional()
        .describe('Optional symbol or chain search string (e.g. USDC, XLM, SOL)'),
    },
    handler: async (args) => {
      try {
        const tokens = await nearIntentsServiceSingleton.getTokens({
          chain: args.chain,
          query: args.query,
        });
        const chains = Array.from(new Set(tokens.map((t) => t.blockchain))).sort();
        return asText({
          ok: true,
          provider: 'NEAR Intents 1Click',
          totalMatches: tokens.length,
          chains,
          tokens: tokens.slice(0, 35).map((t) => ({
            symbol: t.symbol,
            blockchain: t.blockchain,
            assetId: t.assetId,
            decimals: t.decimals,
            priceUsd: t.price,
          })),
        });
      } catch (err) {
        return asError('near_intents_list_tokens failed', err);
      }
    },
  }),

  defineTool({
    name: 'near_intents_quote_swap',
    title: 'Get Live Cross-Chain Swap Quote via NEAR Intents 1Click',
    agent: 'wallet',
    mcpServer: 'wallet-kiosk-launch',
    risk: 'R',
    readOnly: true,
    description:
      'Fetches a live non-binding cross-chain swap quote (dry run) via NEAR Intents 1Click between ANY two supported blockchains (e.g. Sui SUI/USDC <-> Stellar XLM/USDC <-> Solana SOL/USDC <-> ETH/Base/BTC/NEAR). Returns exact output amount, USD values, min output after slippage, estimated settlement time in seconds, and Stellar trustline pre-checks.',
    schema: {
      originAsset: z
        .string()
        .describe('Source token symbol or NEAR Intents assetId (e.g. SUI, XLM, USDC, SOL)'),
      originChain: z
        .string()
        .optional()
        .describe('Source blockchain (e.g. sui, stellar, sol, base, eth) — required for multi-chain tokens like USDC'),
      destinationAsset: z
        .string()
        .describe('Target token symbol or NEAR Intents assetId (e.g. XLM, SUI, SOL, USDC, ETH)'),
      destinationChain: z
        .string()
        .optional()
        .describe('Target blockchain (e.g. stellar, sui, sol, base, eth) — required for multi-chain tokens like USDC'),
      amount: z
        .number()
        .positive()
        .describe('Amount of originAsset to swap in human units (e.g. 10 for 10 SUI)'),
      slippageBps: z
        .number()
        .int()
        .min(10)
        .max(5000)
        .optional()
        .describe('Max slippage in basis points (default 100 = 1.0%)'),
      recipient: z
        .string()
        .optional()
        .describe('Optional recipient @username (e.g. @david) or destination wallet address; omit to deliver to your own vault'),
      refundTo: z
        .string()
        .optional()
        .describe('Optional origin-chain refund address; omit to use your own origin vault'),
    },
    handler: async (args, user) => {
      try {
        const ctx = currentExecutionContext();
        const principal = getAuthPrincipalKey(user);
        const quote = await nearIntentsServiceSingleton.requestQuote({
          originAsset: args.originAsset,
          originChain: args.originChain,
          destinationAsset: args.destinationAsset,
          destinationChain: args.destinationChain,
          amount: args.amount,
          slippageBps: args.slippageBps,
          dry: true,
          recipient: args.recipient || null,
          refundTo: args.refundTo || null,
          principalKey: principal,
          user,
          suiVaultId: ctx?.vaultId || user.agentId || null,
        });

        const originLabel = `${quote.amountInFormatted} ${quote.originToken.symbol} (${quote.originToken.blockchain.toUpperCase()})`;
        const destLabel = `${quote.amountOutFormatted} ${quote.destinationToken.symbol} (${quote.destinationToken.blockchain.toUpperCase()})`;
        const usdNote =
          quote.amountInUsd && quote.amountOutUsd
            ? ` (~$${Number(quote.amountInUsd).toFixed(2)} -> ~$${Number(quote.amountOutUsd).toFixed(2)})`
            : '';
        const etaNote = quote.timeEstimateSec ? ` in ~${quote.timeEstimateSec}s` : '';
        const warnText =
          quote.warnings.length > 0 ? `\n\nNote: ${quote.warnings.join(' ')}` : '';

        return asText({
          ...quote,
          guidedReply: `NEAR Intents 1Click Quote: ${originLabel} -> ~${destLabel}${usdNote}${etaNote} (min received: ${quote.minAmountOutFormatted} ${quote.destinationToken.symbol}, ${(quote.slippageBps / 100).toFixed(2)}% max slippage). Delivering to ${quote.recipientDisplay}.${warnText}\n\nSay "confirm swap" or ask me to execute it whenever you're ready.`,
        });
      } catch (err) {
        return asError('near_intents_quote_swap failed', err);
      }
    },
  }),

  defineTool({
    name: 'near_intents_prepare_swap',
    title: 'Prepare Executable Cross-Chain Swap via NEAR Intents 1Click',
    agent: 'wallet',
    mcpServer: 'wallet-kiosk-launch',
    risk: 'F',
    readOnly: false,
    description:
      'Creates a live executable NEAR Intents 1Click cross-chain swap quote (locks depositAddress + optional Stellar depositMemo + deadline, persists in D1) and returns REQUIRES_CLIENT_NEAR_INTENTS_SWAP so the user confirms & funds it non-custodially on-device (0-gas Passkey on Sui, 0-gas Fee-Bump on Stellar, or QR/deposit for external chains) with real-time settlement tracking.',
    schema: {
      originAsset: z
        .string()
        .describe('Source token symbol or NEAR Intents assetId (e.g. SUI, XLM, USDC, SOL)'),
      originChain: z
        .string()
        .optional()
        .describe('Source blockchain (e.g. sui, stellar, sol, base, eth)'),
      destinationAsset: z
        .string()
        .describe('Target token symbol or NEAR Intents assetId (e.g. XLM, SUI, SOL, USDC, ETH)'),
      destinationChain: z
        .string()
        .optional()
        .describe('Target blockchain (e.g. stellar, sui, sol, base, eth)'),
      amount: z
        .number()
        .positive()
        .describe('Amount of originAsset to swap in human units (e.g. 10 for 10 SUI)'),
      slippageBps: z
        .number()
        .int()
        .min(10)
        .max(5000)
        .optional()
        .describe('Max slippage in basis points (default 100 = 1.0%)'),
      recipient: z
        .string()
        .optional()
        .describe('Optional recipient @username (e.g. @david) or destination address; omit to deliver to your own vault'),
      refundTo: z
        .string()
        .optional()
        .describe('Optional origin-chain refund address; omit to use your own origin vault'),
    },
    handler: async (args, user) => {
      try {
        const ctx = currentExecutionContext();
        const principal = getAuthPrincipalKey(user);
        const quote = await nearIntentsServiceSingleton.requestQuote({
          originAsset: args.originAsset,
          originChain: args.originChain,
          destinationAsset: args.destinationAsset,
          destinationChain: args.destinationChain,
          amount: args.amount,
          slippageBps: args.slippageBps,
          dry: false,
          recipient: args.recipient || null,
          refundTo: args.refundTo || null,
          principalKey: principal,
          user,
          suiVaultId: ctx?.vaultId || user.agentId || null,
        });

        const pendingNearIntentsSwap = {
          swapId: quote.swapId,
          correlationId: quote.correlationId,
          originChain: normalizeNearIntentsChain(quote.originToken.blockchain),
          originSymbol: quote.originToken.symbol,
          originDecimals: quote.originToken.decimals,
          originAssetId: quote.originToken.assetId,
          amountIn: quote.amountIn,
          amountInFormatted: quote.amountInFormatted,
          amountInUsd: quote.amountInUsd,
          destinationChain: normalizeNearIntentsChain(quote.destinationToken.blockchain),
          destinationSymbol: quote.destinationToken.symbol,
          destinationDecimals: quote.destinationToken.decimals,
          destinationAssetId: quote.destinationToken.assetId,
          amountOut: quote.amountOut,
          amountOutFormatted: quote.amountOutFormatted,
          amountOutUsd: quote.amountOutUsd,
          minAmountOutFormatted: quote.minAmountOutFormatted,
          slippageBps: quote.slippageBps,
          timeEstimateSec: quote.timeEstimateSec,
          depositMode: quote.depositMode,
          depositAddress: quote.depositAddress,
          depositMemo: quote.depositMemo,
          deadline: quote.deadline,
          recipientAddress: quote.recipientAddress,
          recipientHandle: quote.recipientHandle,
          recipientDisplay: quote.recipientDisplay,
          refundTo: quote.refundTo,
          warnings: quote.warnings,
          fundingPlan: quote.fundingPlan,
          explorerIntentsUrl: quote.explorerIntentsUrl,
        };

        const actionCta =
          quote.fundingPlan?.rail === 'sui_vault'
            ? 'Tap "Authorize & Swap (0 Gas)" on screen to sign with Passkey and execute.'
            : quote.fundingPlan?.rail === 'stellar_memo_payment'
              ? 'Tap "Sign & Swap via Stellar (0 Gas)" on screen to submit your memo-tagged deposit.'
              : `Send ${quote.amountInFormatted} ${quote.originToken.symbol} on ${quote.originToken.blockchain.toUpperCase()} to the deposit address shown on screen to complete the swap.`;

        return asText({
          status: 'REQUIRES_CLIENT_NEAR_INTENTS_SWAP',
          executed: false,
          pendingNearIntentsSwap,
          guidedReply: `Cross-chain NEAR Intents swap ready: ${quote.amountInFormatted} ${quote.originToken.symbol} (${quote.originToken.blockchain.toUpperCase()}) -> ~${quote.amountOutFormatted} ${quote.destinationToken.symbol} (${quote.destinationToken.blockchain.toUpperCase()}) in ~${quote.timeEstimateSec ?? 35}s to ${quote.recipientDisplay}. ${actionCta}`,
        });
      } catch (err) {
        return asError('near_intents_prepare_swap failed', err);
      }
    },
  }),

  defineTool({
    name: 'near_intents_swap_status',
    title: 'Check Live NEAR Intents Cross-Chain Swap Status',
    agent: 'wallet',
    mcpServer: 'wallet-kiosk-launch',
    risk: 'R',
    readOnly: true,
    description:
      'Checks live settlement status (PENDING_DEPOSIT, KNOWN_DEPOSIT_TX, PROCESSING, SUCCESS, REFUNDED, FAILED) and origin/destination explorer links for a NEAR Intents 1Click swap by depositAddress, or lists your most recent cross-chain swaps when depositAddress is omitted.',
    schema: {
      depositAddress: z
        .string()
        .optional()
        .describe('Optional NEAR Intents depositAddress; omit to inspect your most recent cross-chain swap'),
    },
    handler: async (args, user) => {
      try {
        const principal = getAuthPrincipalKey(user);
        let depositAddress = String(args.depositAddress || '').trim();
        let depositMemo: string | null = null;

        if (!depositAddress) {
          const recent = await nearIntentsServiceSingleton.listUserSwaps(principal, 5);
          if (recent.length === 0) {
            return asText({
              ok: true,
              swaps: [],
              guidedReply: 'You have not started any NEAR Intents cross-chain swaps yet.',
            });
          }
          depositAddress = recent[0]!.deposit_address;
          depositMemo = recent[0]!.deposit_memo;
        }

        const status = await nearIntentsServiceSingleton.getSwapStatus({
          depositAddress,
          depositMemo,
        });
        const destLink = status.destinationExplorerUrls[0]
          ? ` ([Destination Tx](${status.destinationExplorerUrls[0]}))`
          : '';
        return asText({
          ...status,
          guidedReply: `NEAR Intents Swap Status: **${status.status}** (${status.amountInFormatted ?? ''} ${status.originSymbol ?? ''} -> ${status.amountOutFormatted ?? ''} ${status.destinationSymbol ?? ''})${destLink}. [Track on NEAR Intents Explorer](${status.intentsExplorerUrl})`,
        });
      } catch (err) {
        return asError('near_intents_swap_status failed', err);
      }
    },
  }),
];
