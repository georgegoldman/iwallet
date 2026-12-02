import {
  getDeepBookQuote,
  prepareOrExecuteDeepBookSwap,
  resolveDeepBookSwapRoute,
  toBaseUnitsBigInt,
} from '../../deepbook/deepbook.service.js';
import { getLatestLaunchedToken } from '../../db.js';
import { fetchActivePolicyFromChain } from '../../index.js';
import {
  prepareOrExecuteBuyFromCurve,
  prepareOrExecuteSellToCurve,
} from '../../zk/zk-executor.js';
import { VENUES_BY_ID } from '../../agents/taxonomy.js';
import type {
  SwapRequest,
  VenueDescriptor,
  VenueQuote,
  VenueSwapResult,
} from '../../agents/venues/types.js';

function isSuiSymbol(raw: string): boolean {
  const s = String(raw || '').trim().replace(/^\$/, '').toUpperCase();
  return s === 'SUI' || /^0x0*2::sui::sui$/i.test(raw);
}

/**
 * Live DeepBook V3 venue adapter implementing `VenueDescriptor` (quote + swap).
 */
export function createDeepBookVenueAdapter(): VenueDescriptor {
  const staticDesc = VENUES_BY_ID.get('deepbook')!;
  return {
    id: 'deepbook',
    kind: 'venue',
    label: staticDesc.label,
    supports: (pair) => staticDesc.supports(pair),

    async quote(req: SwapRequest): Promise<VenueQuote> {
      const q = await getDeepBookQuote({
        fromAsset: req.fromAsset,
        toAsset: req.toAsset,
        amount: req.amount,
        poolKey: req.poolKey,
        slippageBps: req.slippageBps,
      });
      const feeBps = Math.round((q.takerFeeRate || 0) * 10_000);
      const minOut =
        typeof q.minOutput === 'number' && q.minOutput > 0
          ? q.minOutput
          : q.estimatedOutput * (1 - (req.slippageBps ?? 100) / 10_000);
      return {
        venueId: 'deepbook',
        fromAsset: q.fromAsset,
        toAsset: q.toAsset,
        inputAmount: q.inputAmount,
        outAmount: q.estimatedOutput,
        minOut,
        feeBps,
        priceImpactBps: 0,
        estimatedGasCostInOutAsset: 0,
        extraSteps: q.executionMode === 'BALANCE_MANAGER_MARKET' ? 1 : 0,
        expiresAt: Date.now() + 15_000,
        route: {
          poolKey: q.poolKey,
          executionMode: q.executionMode,
          direction: q.direction,
        },
      };
    },

    async swap(req: SwapRequest, quote?: VenueQuote): Promise<VenueSwapResult> {
      try {
        const res: any = await prepareOrExecuteDeepBookSwap({
          fromAsset: req.fromAsset,
          toAsset: req.toAsset,
          amount: req.amount,
          poolKey: (quote?.route?.poolKey as string | undefined) || req.poolKey,
          slippageBps: req.slippageBps,
        });
        if (res?.status === 'REQUIRES_CLIENT_ZK_PROOF') {
          return {
            ok: true,
            venueId: 'deepbook',
            status: 'REQUIRES_CLIENT_ZK_PROOF',
            summary: `Generating your Groth16 ZK proof to swap ${req.amount} ${req.fromAsset} to ${req.toAsset} on DeepBook V3.`,
            raw: res,
          };
        }
        const realisedOut =
          typeof res?.estimatedOutput === 'number'
            ? res.estimatedOutput
            : typeof res?.outputAmount === 'number'
              ? res.outputAmount
              : quote?.outAmount;
        return {
          ok: true,
          venueId: 'deepbook',
          digest: res?.digest ? String(res.digest) : undefined,
          realisedOutAmount: realisedOut,
          status: 'CONFIRMED',
          summary: `Swapped ${req.amount} ${req.fromAsset} to ${realisedOut ? `${realisedOut} ` : ''}${req.toAsset} on DeepBook V3.`,
          raw: res,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const retryable = !/policy|budget|insufficient|cap/i.test(msg);
        return {
          ok: false,
          venueId: 'deepbook',
          summary: msg,
          errorMessage: msg,
          retryable,
        };
      }
    },

    buildSwapFragment(req: SwapRequest, quote?: VenueQuote) {
      const route = resolveDeepBookSwapRoute({
        fromAsset: req.fromAsset,
        toAsset: req.toAsset,
        poolKey: (quote?.route?.poolKey as string | undefined) || req.poolKey,
      });
      const inputBase = toBaseUnitsBigInt(req.amount, route.fromMeta.decimals);
      const minOutBase =
        quote && typeof quote.minOut === 'number' && quote.minOut > 0
          ? toBaseUnitsBigInt(quote.minOut, route.toMeta.decimals)
          : undefined;
      return {
        kind: 'swap',
        agentId: 'deepbook',
        description: `Swap ${req.amount} ${route.fromCoin} -> ${route.toCoin} on DeepBook (${route.poolKey})`,
        inputAsset: route.fromMeta.type,
        inputAmountBaseUnits: inputBase.toString(),
        outputAsset: route.toMeta.type,
        ...(minOutBase !== undefined ? { minOutputBaseUnits: minOutBase.toString() } : {}),
        meta: {
          poolKey: route.poolKey,
          fromAsset: route.fromCoin,
          toAsset: route.toCoin,
          amount: req.amount,
          slippageBps: req.slippageBps,
          executionMode: quote?.route?.executionMode,
        },
      };
    },
  };
}

/**
 * Live Launchpad Bonding-Curve venue adapter implementing `VenueDescriptor` for `$TOKEN <-> SUI`.
 */
export function createLaunchpadCurveVenueAdapter(opts?: {
  userAddress?: string;
}): VenueDescriptor {
  const staticDesc = VENUES_BY_ID.get('launchpad')!;
  return {
    id: 'launchpad',
    kind: 'venue',
    label: staticDesc.label,
    supports: (pair) => staticDesc.supports(pair),

    async quote(req: SwapRequest): Promise<VenueQuote> {
      const buyingToken = isSuiSymbol(req.fromAsset);
      const tokenSymbol = (buyingToken ? req.toAsset : req.fromAsset).replace(/^\$/, '').trim();
      const savedToken = await getLatestLaunchedToken(tokenSymbol);
      if (!savedToken?.tunnel_object_id || !savedToken?.coin_type) {
        throw new Error(`No active bonding curve tunnel found for ${tokenSymbol}.`);
      }
      // Advisory estimate (actual constant-product execution happens on-chain in BondingCurveTunnel)
      return {
        venueId: 'launchpad',
        fromAsset: req.fromAsset,
        toAsset: req.toAsset,
        inputAmount: req.amount,
        outAmount: req.amount,
        minOut: 0,
        feeBps: 0,
        priceImpactBps: 0,
        estimatedGasCostInOutAsset: 0,
        extraSteps: 0,
        expiresAt: Date.now() + 15_000,
        route: {
          tunnelObjectId: savedToken.tunnel_object_id,
          coinType: savedToken.coin_type,
          side: buyingToken ? 'BUY' : 'SELL',
        },
      };
    },

    async swap(req: SwapRequest): Promise<VenueSwapResult> {
      try {
        const buyingToken = isSuiSymbol(req.fromAsset);
        const tokenSymbol = (buyingToken ? req.toAsset : req.fromAsset).replace(/^\$/, '').trim();
        const savedToken = await getLatestLaunchedToken(tokenSymbol);
        if (!savedToken?.tunnel_object_id || !savedToken?.coin_type) {
          return {
            ok: false,
            venueId: 'launchpad',
            summary: `No active bonding curve tunnel found for ${tokenSymbol}.`,
            errorMessage: `No active bonding curve tunnel found for ${tokenSymbol}.`,
            retryable: false,
          };
        }

        let res: any;
        if (buyingToken) {
          const onChainPolicy = await fetchActivePolicyFromChain(opts?.userAddress || undefined);
          const policyId = onChainPolicy?.policyObjectId || '';
          const mist = String(Math.floor(Number(req.amount) * 1_000_000_000));
          res = await prepareOrExecuteBuyFromCurve(
            policyId,
            savedToken.tunnel_object_id,
            savedToken.coin_type,
            mist
          );
        } else {
          res = await prepareOrExecuteSellToCurve(
            savedToken.tunnel_object_id,
            savedToken.coin_type,
            String(req.amount)
          );
        }

        if (res?.status === 'REQUIRES_CLIENT_ZK_PROOF') {
          return {
            ok: true,
            venueId: 'launchpad',
            status: 'REQUIRES_CLIENT_ZK_PROOF',
            summary: `Generating your Groth16 ZK proof to ${buyingToken ? 'buy' : 'sell'} ${tokenSymbol} on the Launchpad bonding curve.`,
            raw: res,
          };
        }
        return {
          ok: true,
          venueId: 'launchpad',
          digest: res?.digest ? String(res.digest) : undefined,
          status: 'CONFIRMED',
          summary: `${buyingToken ? 'Bought' : 'Sold'} ${tokenSymbol} on the Launchpad bonding curve.`,
          raw: res,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          venueId: 'launchpad',
          summary: msg,
          errorMessage: msg,
          retryable: false,
        };
      }
    },
  };
}

export function createLiveVenueAdapters(opts?: { userAddress?: string }): VenueDescriptor[] {
  return [
    createDeepBookVenueAdapter(),
    createLaunchpadCurveVenueAdapter(opts),
  ];
}
