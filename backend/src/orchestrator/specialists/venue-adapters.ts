import {
  getDeepBookQuote,
  prepareOrExecuteDeepBookSwap,
  resolveDeepBookSwapRoute,
  toBaseUnitsBigInt,
} from '../../deepbook/deepbook.service.js';
import {
  formatSpotProtocolLabel,
  spotProtocolRouterSingleton,
  type SpotProtocolId,
} from '../../router/spot-router.service.js';
import { getLatestLaunchedToken } from '../../db.js';
import { fetchActivePolicyFromChain } from '../../index.js';
import {
  prepareOrExecuteBuyFromCurve,
  prepareOrExecuteSellToCurve,
} from '../../zk/zk-executor.js';
import { VENUES_BY_ID } from '../../agents/taxonomy.js';
import type { AgentId } from '../../mcp/tools/types.js';
import type {
  BlendedRouteProposal,
  RouteCandidateScore,
} from '../../agents/wallet/route-planner.js';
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

const SPOT_AGENT_TO_PROTOCOL: Record<'cetus' | 'aftermath' | 'sevenk' | 'bluefin', SpotProtocolId> = {
  cetus: 'cetus_aggregator',
  aftermath: 'aftermath_router',
  sevenk: 'sevenk_aggregator',
  bluefin: 'bluefin_spot',
};

const PROTOCOL_TO_SPOT_AGENT: Partial<Record<SpotProtocolId, AgentId>> = {
  cetus_aggregator: 'cetus',
  aftermath_router: 'aftermath',
  sevenk_aggregator: 'sevenk',
  bluefin_spot: 'bluefin',
  deepbook_v3: 'deepbook',
};

/**
 * Factory creating a dedicated live `VenueDescriptor` for one of the 4 Sui spot aggregator
 * specialist agents (`cetus`, `aftermath`, `sevenk`, `bluefin`).
 * Each agent quotes ONLY its own protocol and executes ONLY its own protocol, enabling:
 * - Parallel best-route racing across all 4 agents + DeepBook V3 by `WalletRoutePlanner`
 * - Independent per-agent circuit breaker & realized-slippage tracking (`VenueHealthTracker`)
 * - Exclusive direct routing whenever the user explicitly names a specific venue
 */
function createDedicatedSpotVenueAdapter(
  agentId: 'cetus' | 'aftermath' | 'sevenk' | 'bluefin'
): VenueDescriptor {
  const protocol = SPOT_AGENT_TO_PROTOCOL[agentId];
  const staticDesc = VENUES_BY_ID.get(agentId)!;
  const label = staticDesc.label;

  return {
    id: agentId,
    kind: 'venue',
    label,
    supports: (pair) => staticDesc.supports(pair),

    async quote(req: SwapRequest): Promise<VenueQuote> {
      const quoted = await spotProtocolRouterSingleton.getBestSwapQuote({
        fromAsset: req.fromAsset,
        toAsset: req.toAsset,
        amount: req.amount,
        ...(req.amountInBaseUnits ? { amountInBaseUnits: req.amountInBaseUnits } : {}),
        slippageBps: req.slippageBps,
        preferredProtocol: protocol,
        allowBlendedSplit: false,
      });
      const r = quoted.bestRoute;
      if (r.protocol !== protocol || !(r.estimatedOutput > 0)) {
        throw new Error(`${label} returned no fillable route for ${req.fromAsset} -> ${req.toAsset}.`);
      }
      // During automatic best-route racing (no exclusive preferredVenue), skip mainnet-only
      // quotes when running on Testnet so WalletRoutePlanner selects an executable venue.
      if (!req.preferredVenue && !r.executableOnActiveNetwork) {
        throw new Error(`${label} is mainnet-only (not executable on active ${quoted.network}).`);
      }
      return {
        venueId: agentId,
        fromAsset: r.fromAsset,
        toAsset: r.toAsset,
        inputAmount: r.inputAmount,
        outAmount: r.estimatedOutput,
        minOut: r.minOutput,
        feeBps: r.feeBps,
        priceImpactBps: r.priceImpactBps,
        estimatedGasCostInOutAsset: 0,
        extraSteps: 0,
        expiresAt: Date.now() + 15_000,
        route: {
          protocol,
          backingAdapter: r.backingAdapter,
          routePath: r.routePath,
          subProtocols: r.subProtocols,
          executableOnActiveNetwork: r.executableOnActiveNetwork,
        },
      };
    },

    async swap(req: SwapRequest, quote?: VenueQuote): Promise<VenueSwapResult> {
      try {
        const res = await spotProtocolRouterSingleton.executeSpotSwap({
          fromAsset: req.fromAsset,
          toAsset: req.toAsset,
          amount: req.amount,
          ...(req.amountInBaseUnits ? { amountInBaseUnits: req.amountInBaseUnits } : {}),
          ...(req.swapAll ? { swapAll: true } : {}),
          slippageBps: req.slippageBps,
          preferredProtocol: protocol,
          allowBlendedSplit: false,
        });
        if (res?.status === 'REQUIRES_CLIENT_ZK_PROOF') {
          return {
            ok: true,
            venueId: agentId,
            status: 'REQUIRES_CLIENT_ZK_PROOF',
            summary: `I'm swapping ${req.amount} ${req.fromAsset} for ${req.toAsset} on ${formatSpotProtocolLabel(protocol)} right now.`,
            raw: res,
          };
        }
        const realisedOut =
          typeof res?.estimatedOutput === 'number' ? res.estimatedOutput : quote?.outAmount;
        return {
          ok: true,
          venueId: agentId,
          digest: res?.digest ? String(res.digest) : undefined,
          realisedOutAmount: realisedOut,
          status: 'CONFIRMED',
          summary: `Swapped ${req.amount} ${res.fromAsset} to ${realisedOut ? `${realisedOut} ` : ''}${res.toAsset} via ${formatSpotProtocolLabel(protocol)}.`,
          raw: res,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const retryable = !/policy|budget|insufficient|cap|TESTNET_VENUE_UNAVAILABLE/i.test(msg);
        return {
          ok: false,
          venueId: agentId,
          summary: msg,
          errorMessage: msg,
          retryable,
        };
      }
    },

    buildSwapFragment(req: SwapRequest) {
      return {
        kind: 'swap',
        agentId,
        description: `Swap ${req.amount} ${req.fromAsset} -> ${req.toAsset} via ${formatSpotProtocolLabel(protocol)}`,
        inputAsset: req.fromAsset,
        inputAmountBaseUnits: String(req.amount),
        outputAsset: req.toAsset,
        meta: {
          protocol,
          fromAsset: req.fromAsset,
          toAsset: req.toAsset,
          amount: req.amount,
          slippageBps: req.slippageBps,
        },
      };
    },
  };
}

export function createCetusVenueAdapter(): VenueDescriptor {
  return createDedicatedSpotVenueAdapter('cetus');
}

export function createAftermathVenueAdapter(): VenueDescriptor {
  return createDedicatedSpotVenueAdapter('aftermath');
}

export function createSevenKVenueAdapter(): VenueDescriptor {
  return createDedicatedSpotVenueAdapter('sevenk');
}

export function createBluefinVenueAdapter(): VenueDescriptor {
  return createDedicatedSpotVenueAdapter('bluefin');
}

/**
 * Live DeepBook V3 CLOB venue adapter implementing `VenueDescriptor` (quote + swap).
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
          protocol: 'deepbook_v3',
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
            summary: `I'm swapping ${req.amount} ${req.fromAsset} for ${req.toAsset} on DeepBook V3 right now.`,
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
            summary: `I'm ${buyingToken ? 'buying' : 'selling'} ${tokenSymbol} for you right now.`,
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

/**
 * Evaluates whether splitting the trade across multiple spot venue agents (Cetus, Aftermath, 7K,
 * Bluefin) inside ONE atomic Sui PTB beats every single venue agent.
 */
export function createBlendedSpotRouteEvaluator() {
  const spotAgentSet = new Set<AgentId>(['cetus', 'aftermath', 'sevenk', 'bluefin']);
  return async (
    req: SwapRequest,
    ranked: readonly RouteCandidateScore[]
  ): Promise<BlendedRouteProposal | null> => {
    const spotCandidates = ranked.filter((c) => spotAgentSet.has(c.venueId));
    if (spotCandidates.length < 2) return null;

    const quoted = await spotProtocolRouterSingleton.getBestSwapQuote({
      fromAsset: req.fromAsset,
      toAsset: req.toAsset,
      amount: req.amount,
      ...(req.amountInBaseUnits ? { amountInBaseUnits: req.amountInBaseUnits } : {}),
      slippageBps: req.slippageBps,
      allowBlendedSplit: true,
    });
    const best = quoted.bestRoute;
    if (
      best.protocol !== 'blended' ||
      !best.executableOnActiveNetwork ||
      !best.blendedLegs ||
      best.blendedLegs.length < 2
    ) {
      return null;
    }

    const participatingVenues = Array.from(
      new Set(
        best.blendedLegs
          .map((l) => PROTOCOL_TO_SPOT_AGENT[l.protocol])
          .filter((id): id is AgentId => Boolean(id))
      )
    );
    if (participatingVenues.length < 2) return null;

    return {
      participatingVenues,
      improvementBps: best.blendedImprovementBps ?? 0,
      quote: {
        venueId: participatingVenues[0]!,
        fromAsset: best.fromAsset,
        toAsset: best.toAsset,
        inputAmount: best.inputAmount,
        outAmount: best.estimatedOutput,
        minOut: best.minOutput,
        feeBps: best.feeBps,
        priceImpactBps: best.priceImpactBps,
        estimatedGasCostInOutAsset: 0,
        extraSteps: 1,
        expiresAt: Date.now() + 15_000,
        route: {
          protocol: 'blended',
          blendedLegs: best.blendedLegs.map(({ sdkPayload: _ignored, ...rest }) => rest),
          blendedImprovementBps: best.blendedImprovementBps,
        },
      },
      execute: async (): Promise<VenueSwapResult> => {
        try {
          const res = await spotProtocolRouterSingleton.executeSpotSwap({
            fromAsset: req.fromAsset,
            toAsset: req.toAsset,
            amount: req.amount,
            ...(req.amountInBaseUnits ? { amountInBaseUnits: req.amountInBaseUnits } : {}),
            ...(req.swapAll ? { swapAll: true } : {}),
            slippageBps: req.slippageBps,
            preferredProtocol: 'blended',
            allowBlendedSplit: true,
          });
          if (res.status === 'REQUIRES_CLIENT_ZK_PROOF') {
            return {
              ok: true,
              venueId: participatingVenues[0]!,
              status: 'REQUIRES_CLIENT_ZK_PROOF',
              summary: `I'm executing your blended split swap for ${req.amount} ${req.fromAsset} to ${req.toAsset} right now.`,
              raw: res,
            };
          }
          const splitDesc = (res.blendedLegs || [])
            .map((l) => `${l.weightPct}% ${formatSpotProtocolLabel(l.protocol)}`)
            .join(' + ');
          return {
            ok: true,
            venueId: participatingVenues[0]!,
            digest: res.digest,
            realisedOutAmount: res.estimatedOutput,
            status: 'CONFIRMED',
            summary: `Swapped ${req.amount} ${res.fromAsset} to ~${res.estimatedOutput} ${res.toAsset} via blended split (${splitDesc}).`,
            raw: res,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const retryable = !/policy|budget|insufficient|cap|TESTNET_VENUE_UNAVAILABLE/i.test(msg);
          return {
            ok: false,
            venueId: participatingVenues[0]!,
            summary: msg,
            errorMessage: msg,
            retryable,
          };
        }
      },
    };
  };
}

export function createLiveVenueAdapters(opts?: { userAddress?: string }): VenueDescriptor[] {
  return [
    createCetusVenueAdapter(),
    createAftermathVenueAdapter(),
    createSevenKVenueAdapter(),
    createBluefinVenueAdapter(),
    createDeepBookVenueAdapter(),
    createLaunchpadCurveVenueAdapter(opts),
  ];
}
