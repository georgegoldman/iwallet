import {
  spotProtocolRouterSingleton,
  type BestSpotQuoteResult,
  type SpotProtocolId,
} from './spot-router.service.js';
import { getSuiNetwork, SUI_USDC_MAINNET_TYPE } from '../utils/constants.js';
import type { PtbLegSpec } from '../orchestrator/ptb-assembler.js';

export const SUI_NATIVE_COIN_TYPE = '0x2::sui::SUI';

export interface SuiVaultHoldingCandidate {
  symbol: string;
  coinType: string;
  decimals: number;
  balanceRaw: bigint;
  balanceHuman: number;
}

export interface SuiAtomicTopUpPlan {
  /** `full_swap`: single-leg PTB swaps funding token -> full target amount (leaves existing target untouched).
   *  `shortfall_merge`: 2-leg atomic PTB swaps funding token -> shortfall + merges existing target coin in 1 PTB. */
  mode: 'full_swap' | 'shortfall_merge';
  fundingSymbol: string;
  fundingCoinType: string;
  fundingDecimals: number;
  fundingAmountUi: number;
  fundingAmountBaseUnits: string;
  targetSymbol: string;
  targetCoinType: string;
  targetDecimals: number;
  requiredTargetUi: number;
  requiredTargetBaseUnits: string;
  existingTargetUsedUi: number;
  existingTargetUsedBaseUnits: string;
  swapTargetNeededUi: number;
  estimatedSwapOutputUi: number;
  minSwapOutputUi: number;
  dexProtocol: SpotProtocolId;
  slippageBps: number;
  summary: string;
}

export interface SuiSpotQuoteMinimalRoute {
  protocol: string;
  executableOnActiveNetwork?: boolean;
  inputAmountBase?: string;
  estimatedOutput: number;
  minOutput: number;
}

export interface SuiSpotQuoteMinimalResult {
  fromToken: { symbol: string; coinType: string; decimals: number };
  toToken: { symbol: string; coinType: string; decimals: number };
  inputAmount?: number;
  bestRoute: SuiSpotQuoteMinimalRoute;
  bestExecutableRoute?: SuiSpotQuoteMinimalRoute | null;
}

export type SuiSpotQuoteFn = (params: {
  fromAsset: string;
  toAsset: string;
  amount: string | number;
  slippageBps?: number;
  allowBlendedSplit?: boolean;
}) => Promise<SuiSpotQuoteMinimalResult>;

const DEFAULT_FUNDING_PRIORITY = [
  'USDC',
  'USDT',
  'DBUSDC',
  'SUI',
  'LOFI',
  'DEEP',
  'WAL',
  'CETUS',
  'BLUE',
  'NAVX',
  'NS',
  'BUCK',
  'AFSUI',
  'HASUI',
  'VSUI',
  'BLUB',
  'HIPPO',
  'WBTC',
  'BTC',
  'WETH',
  'ETH',
];

function canonicalCoinKey(coinType: string): string {
  const clean = String(coinType || '').trim();
  const m = clean.match(/^0x0*([0-9a-fA-F]+)(::.+)$/);
  if (!m) return clean.toLowerCase();
  return `0x${m[1]!.toLowerCase()}${m[2]!.toLowerCase()}`;
}

export function decimalToBaseUnitsBigInt(amountUi: number, decimals: number): bigint {
  const safeDec = Math.max(0, Math.min(18, Math.trunc(decimals)));
  if (!Number.isFinite(amountUi) || amountUi <= 0) return 0n;
  const fixed = amountUi.toFixed(safeDec);
  const [whole = '0', frac = ''] = fixed.split('.');
  const padded = (frac + '0'.repeat(safeDec)).slice(0, safeDec);
  return BigInt(whole || '0') * 10n ** BigInt(safeDec) + BigInt(padded || '0');
}

export function baseUnitsToHuman(raw: bigint, decimals: number): number {
  const safeDec = Math.max(0, Math.min(18, Math.trunc(decimals)));
  if (raw <= 0n) return 0;
  return Number(raw) / 10 ** safeDec;
}

function roundUpHuman(val: number, decimals: number): number {
  const precision = Math.min(6, Math.max(2, decimals));
  const factor = 10 ** precision;
  return Math.ceil(val * factor) / factor;
}

function rankFundingCandidates(
  holdings: ReadonlyArray<SuiVaultHoldingCandidate>,
  targetCoinType: string,
  targetSymbol: string,
  preferredFundingAsset?: string | null
): SuiVaultHoldingCandidate[] {
  const targetCanon = canonicalCoinKey(targetCoinType);
  const targetSymUpper = targetSymbol.trim().toUpperCase();
  const prefClean = String(preferredFundingAsset || '').trim();
  const prefUpper = prefClean.toUpperCase();
  const prefCanon = prefClean.includes('::') ? canonicalCoinKey(prefClean) : '';

  const eligible = holdings.filter((h) => {
    if (!h || h.balanceRaw <= 0n || !Number.isFinite(h.balanceHuman) || h.balanceHuman <= 0) {
      return false;
    }
    const hCanon = canonicalCoinKey(h.coinType);
    const hSym = h.symbol.trim().toUpperCase();
    if (hCanon === targetCanon || hSym === targetSymUpper) {
      return false;
    }
    return true;
  });

  const scoreCandidate = (h: SuiVaultHoldingCandidate): number => {
    const sym = h.symbol.trim().toUpperCase();
    const canon = canonicalCoinKey(h.coinType);
    if (prefClean && (sym === prefUpper || (prefCanon && canon === prefCanon))) {
      return 10_000;
    }
    const prioIdx = DEFAULT_FUNDING_PRIORITY.indexOf(sym);
    if (prioIdx >= 0) {
      return 1_000 - prioIdx * 20;
    }
    return 100;
  };

  return [...eligible].sort((a, b) => scoreCandidate(b) - scoreCandidate(a));
}

/**
 * Normalizes a `getLiveVaultBalancesFast` / `getIWalletVaultPortfolio` response into
 * structured `SuiVaultHoldingCandidate[]` ready for shortfall planning.
 */
export function extractVaultHoldingsFromLiveBalance(live: {
  sui?: { balanceMist?: string; totalAvailableSui?: number };
  usdc?: { coinType?: string; balanceRaw?: string; balanceHuman?: number };
  tokens?: Array<{
    symbol?: string;
    coinType?: string;
    decimals?: number;
    balanceRaw?: string;
    balanceHuman?: number;
  }>;
}): SuiVaultHoldingCandidate[] {
  const out: SuiVaultHoldingCandidate[] = [];
  const seen = new Set<string>();

  const pushUnique = (item: SuiVaultHoldingCandidate) => {
    const key = canonicalCoinKey(item.coinType);
    if (seen.has(key) || item.balanceRaw <= 0n || item.balanceHuman <= 0) return;
    seen.add(key);
    out.push(item);
  };

  const suiRaw = BigInt(live.sui?.balanceMist || '0');
  const suiHuman = Number(live.sui?.totalAvailableSui ?? baseUnitsToHuman(suiRaw, 9));
  if (suiRaw > 0n || suiHuman > 0) {
    pushUnique({
      symbol: 'SUI',
      coinType: SUI_NATIVE_COIN_TYPE,
      decimals: 9,
      balanceRaw: suiRaw > 0n ? suiRaw : decimalToBaseUnitsBigInt(suiHuman, 9),
      balanceHuman: suiHuman,
    });
  }

  const usdcType = live.usdc?.coinType || SUI_USDC_MAINNET_TYPE;
  const usdcRaw = BigInt(live.usdc?.balanceRaw || '0');
  const usdcHuman = Number(live.usdc?.balanceHuman ?? baseUnitsToHuman(usdcRaw, 6));
  if (usdcRaw > 0n || usdcHuman > 0) {
    pushUnique({
      symbol: 'USDC',
      coinType: usdcType,
      decimals: 6,
      balanceRaw: usdcRaw > 0n ? usdcRaw : decimalToBaseUnitsBigInt(usdcHuman, 6),
      balanceHuman: usdcHuman,
    });
  }

  for (const t of live.tokens || []) {
    const sym = String(t.symbol || '').trim().toUpperCase();
    const ct = String(t.coinType || '').trim();
    if (!sym || !ct) continue;
    const dec = Number.isFinite(Number(t.decimals)) ? Number(t.decimals) : 9;
    const raw = BigInt(t.balanceRaw || '0');
    const human = Number(t.balanceHuman ?? baseUnitsToHuman(raw, dec));
    if (raw > 0n || human > 0) {
      pushUnique({
        symbol: sym,
        coinType: ct,
        decimals: dec,
        balanceRaw: raw > 0n ? raw : decimalToBaseUnitsBigInt(human, dec),
        balanceHuman: human,
      });
    }
  }

  return out;
}

/**
 * Plans a single-PTB atomic Sui vault shortfall top-up when the user's vault holds less than
 * `requiredTargetRaw` of `targetCoinType` (e.g. holds 0.197 SUI, needs 1.177 SUI), while
 * holding other liquid Sui tokens (e.g. LOFI, USDC, DEEP, WAL, CETUS).
 *
 * Strategy (all executed in ONE atomic Sui PTB — zero extra user trips):
 * 1. If a single funding token (preferring `preferredFundingAsset` when specified, e.g. `LOFI`,
 *    otherwise `USDC` -> `LOFI` -> liquid ecosystem tokens) can cover the **full** `requiredTargetRaw`
 *    with a 3.5% slippage safety cushion, prefer `mode: 'full_swap'` (only 1 ZK withdrawal leg,
 *    leaving the user's existing SUI reserve untouched; surplus SUI dust returns automatically to vault!).
 * 2. Otherwise, if the funding token covers the **shortfall** (`requiredTargetRaw - existingTargetRaw`)
 *    when combined with the vault's existing `existingTargetRaw`, emit `mode: 'shortfall_merge'`
 *    (swaps funding token -> shortfall SUI + merges existing vault SUI + splits exact required amount +
 *    returns any leftover dust back to the vault in ONE single atomic PTB!).
 */
export async function planSuiVaultShortfallTopUp(params: {
  targetSymbol: string;
  targetCoinType: string;
  targetDecimals: number;
  requiredTargetRaw: bigint;
  existingTargetRaw: bigint;
  vaultHoldings: ReadonlyArray<SuiVaultHoldingCandidate>;
  preferredFundingAsset?: string | null;
  slippageBps?: number;
  /** Default true: prefer combining existing vault target balance so less of the funding token is sold when `preferShortfallOnly` is set, or try `full_swap` first for 1-proof simplicity. */
  preferShortfallMerge?: boolean;
  spotQuoteFn?: SuiSpotQuoteFn;
}): Promise<SuiAtomicTopUpPlan | null> {
  const {
    targetSymbol,
    targetCoinType,
    targetDecimals,
    requiredTargetRaw,
    existingTargetRaw,
    vaultHoldings,
    preferredFundingAsset,
  } = params;

  if (requiredTargetRaw <= 0n || existingTargetRaw >= requiredTargetRaw) {
    return null;
  }

  // Only attempt live aggregator swaps on mainnet unless a custom test `spotQuoteFn` is injected
  if (!params.spotQuoteFn && getSuiNetwork() !== 'mainnet') {
    return null;
  }

  const quoteFn: SuiSpotQuoteFn =
    params.spotQuoteFn ??
    ((q) =>
      spotProtocolRouterSingleton.getBestSwapQuote({
        fromAsset: q.fromAsset,
        toAsset: q.toAsset,
        amount: q.amount,
        slippageBps: q.slippageBps,
        allowBlendedSplit: q.allowBlendedSplit !== false,
      }));

  const slippageBps = Math.max(100, Math.min(500, Math.trunc(Number(params.slippageBps ?? 150) || 150)));
  const shortfallRaw = requiredTargetRaw - existingTargetRaw;
  const requiredUi = baseUnitsToHuman(requiredTargetRaw, targetDecimals);
  const existingUi = baseUnitsToHuman(existingTargetRaw, targetDecimals);
  const shortfallUi = baseUnitsToHuman(shortfallRaw, targetDecimals);

  const ranked = rankFundingCandidates(
    vaultHoldings,
    targetCoinType,
    targetSymbol,
    preferredFundingAsset
  );
  if (ranked.length === 0) return null;

  const tryQuoteForTargetOut = async (
    cand: SuiVaultHoldingCandidate,
    neededOutUi: number,
    mode: 'full_swap' | 'shortfall_merge'
  ): Promise<SuiAtomicTopUpPlan | null> => {
    if (neededOutUi <= 0 || cand.balanceHuman <= 0) return null;

    // Step 1: Probe rate with a safe slice of the candidate balance (up to 10% or 1 unit)
    const probeAmount = Math.min(
      cand.balanceHuman,
      Math.max(
        cand.balanceHuman * 0.15,
        cand.symbol === 'USDC' || cand.symbol === 'USDT' ? 1 : Math.min(cand.balanceHuman, 10)
      )
    );
    if (!Number.isFinite(probeAmount) || probeAmount <= 0) return null;

    let probeQuote: SuiSpotQuoteMinimalResult;
    try {
      probeQuote = await quoteFn({
        fromAsset: cand.coinType,
        toAsset: targetCoinType,
        amount: roundUpHuman(probeAmount, cand.decimals),
        slippageBps,
        allowBlendedSplit: true,
      });
    } catch {
      return null;
    }

    const probeRoute =
      probeQuote.bestRoute?.executableOnActiveNetwork !== false
        ? probeQuote.bestRoute
        : probeQuote.bestExecutableRoute;
    if (!probeRoute || !Number.isFinite(probeRoute.estimatedOutput) || probeRoute.estimatedOutput <= 0) {
      return null;
    }

    const probeUsedInput = Number(probeQuote.inputAmount ?? roundUpHuman(probeAmount, cand.decimals));
    const rateOutPerIn = probeRoute.estimatedOutput / probeUsedInput;
    if (!Number.isFinite(rateOutPerIn) || rateOutPerIn <= 0) return null;

    // Add 3.5% slippage + DEX fee safety buffer so on-chain realized output reliably >= neededOutUi
    // (every extra MIST of output is returned atomically to the user's vault in the same PTB!).
    const safetyMultiplier = 1 + Math.max(0.035, (slippageBps / 10_000) * 1.5);
    let estInputUi = roundUpHuman((neededOutUi / rateOutPerIn) * safetyMultiplier, cand.decimals);

    if (estInputUi > cand.balanceHuman) {
      // Check if using 99.5% of the candidate's entire balance still clears `neededOutUi`
      const maxUsableUi = Number((cand.balanceHuman * 0.995).toFixed(Math.min(6, cand.decimals)));
      if (maxUsableUi <= 0 || maxUsableUi * rateOutPerIn < neededOutUi * 1.005) {
        return null;
      }
      estInputUi = maxUsableUi;
    }

    // Step 2: Confirm with an exact live DEX quote at `estInputUi`
    let finalQuote: SuiSpotQuoteMinimalResult;
    let finalInputUi = estInputUi;
    try {
      finalQuote = await quoteFn({
        fromAsset: cand.coinType,
        toAsset: targetCoinType,
        amount: estInputUi,
        slippageBps,
        allowBlendedSplit: true,
      });
    } catch {
      return null;
    }

    const finalRoute =
      finalQuote.bestRoute?.executableOnActiveNetwork !== false
        ? finalQuote.bestRoute
        : finalQuote.bestExecutableRoute;
    if (!finalRoute || finalRoute.estimatedOutput <= 0) return null;

    // Require minOutput >= neededOutUi (or estimatedOutput >= neededOutUi * 1.015 when slippage buffer is tight)
    if (finalRoute.minOutput + 1e-7 < neededOutUi && finalRoute.estimatedOutput < neededOutUi * 1.015) {
      // Try one adjustment bump (+3%) if candidate balance allows
      const bumpedInput = roundUpHuman(
        estInputUi * (neededOutUi / Math.max(finalRoute.minOutput, finalRoute.estimatedOutput * 0.97)) * 1.02,
        cand.decimals
      );
      if (bumpedInput <= cand.balanceHuman && bumpedInput > estInputUi) {
        try {
          const retryQuote = await quoteFn({
            fromAsset: cand.coinType,
            toAsset: targetCoinType,
            amount: bumpedInput,
            slippageBps,
            allowBlendedSplit: true,
          });
          const retryRoute =
            retryQuote.bestRoute?.executableOnActiveNetwork !== false
              ? retryQuote.bestRoute
              : retryQuote.bestExecutableRoute;
          if (retryRoute && retryRoute.minOutput + 1e-7 >= neededOutUi) {
            finalQuote = retryQuote;
            finalInputUi = bumpedInput;
          } else {
            return null;
          }
        } catch {
          return null;
        }
      } else {
        return null;
      }
    }

    const winningRoute =
      finalQuote.bestRoute?.executableOnActiveNetwork !== false
        ? finalQuote.bestRoute
        : finalQuote.bestExecutableRoute!;
    const resolvedInputUi = Number(finalQuote.inputAmount ?? finalInputUi);
    const fundingAmountBase = BigInt(
      winningRoute.inputAmountBase ||
        decimalToBaseUnitsBigInt(resolvedInputUi, cand.decimals).toString()
    );
    if (fundingAmountBase <= 0n || fundingAmountBase > cand.balanceRaw) {
      return null;
    }

    const usedExistingRaw = mode === 'shortfall_merge' ? existingTargetRaw : 0n;
    const usedExistingUi = mode === 'shortfall_merge' ? existingUi : 0;
    const targetSym = targetSymbol.trim().toUpperCase();
    const fundSym = cand.symbol.trim().toUpperCase();

    const summary =
      mode === 'shortfall_merge'
        ? `Swap ${resolvedInputUi} ${fundSym} → ~${winningRoute.estimatedOutput.toFixed(4)} ${targetSym} + merge ${usedExistingUi.toFixed(4)} ${targetSym} to cover ${requiredUi.toFixed(6).replace(/\.?0+$/, '')} ${targetSym} in 1 atomic PTB`
        : `Swap ${resolvedInputUi} ${fundSym} → ~${winningRoute.estimatedOutput.toFixed(4)} ${targetSym} to cover ${requiredUi.toFixed(6).replace(/\.?0+$/, '')} ${targetSym} in 1 atomic PTB`;

    return {
      mode,
      fundingSymbol: fundSym,
      fundingCoinType: cand.coinType,
      fundingDecimals: cand.decimals,
      fundingAmountUi: resolvedInputUi,
      fundingAmountBaseUnits: fundingAmountBase.toString(),
      targetSymbol: targetSym,
      targetCoinType,
      targetDecimals,
      requiredTargetUi: requiredUi,
      requiredTargetBaseUnits: requiredTargetRaw.toString(),
      existingTargetUsedUi: usedExistingUi,
      existingTargetUsedBaseUnits: usedExistingRaw.toString(),
      swapTargetNeededUi: neededOutUi,
      estimatedSwapOutputUi: winningRoute.estimatedOutput,
      minSwapOutputUi: winningRoute.minOutput,
      dexProtocol: winningRoute.protocol as SpotProtocolId,
      slippageBps,
      summary,
    };
  };

  for (const cand of ranked.slice(0, 5)) {
    // When user has existing target balance (> 0) and `preferShortfallMerge` is requested
    // (or if full swap exceeds candidate balance), try shortfall_merge; otherwise try 1-leg full_swap first
    // so only 1 Groth16 ZK proof is needed and the user keeps their existing SUI balance intact!
    if (params.preferShortfallMerge && existingTargetRaw > 0n) {
      const mergePlan = await tryQuoteForTargetOut(cand, shortfallUi, 'shortfall_merge');
      if (mergePlan) return mergePlan;
      const fullPlan = await tryQuoteForTargetOut(cand, requiredUi, 'full_swap');
      if (fullPlan) return fullPlan;
    } else {
      const fullPlan = await tryQuoteForTargetOut(cand, requiredUi, 'full_swap');
      if (fullPlan) return fullPlan;
      if (existingTargetRaw > 0n) {
        const mergePlan = await tryQuoteForTargetOut(cand, shortfallUi, 'shortfall_merge');
        if (mergePlan) return mergePlan;
      }
    }
  }

  return null;
}

/**
 * Compiles a `SuiAtomicTopUpPlan` into `PtbLegSpec[]` for `prepareOrExecuteAtomicPtbBundle`:
 * - `full_swap`: 1 leg (`spot_aggregator_swap` with `transferOutputTo.exactOutputAmountBase`)
 * - `shortfall_merge`: 2 legs fused into ONE atomic PTB (`spot_aggregator_swap` with
 *   `returnProceedsToVault: false` -> `transfer` merging existing vault balance + exact split +
 *   surplus returned to vault!)
 */
export function buildAtomicTopUpPtbLegs(params: {
  plan: SuiAtomicTopUpPlan;
  recipientAddress: string;
  recipientSuinsName?: string;
}): PtbLegSpec[] {
  const { plan, recipientAddress, recipientSuinsName } = params;

  if (plan.mode === 'full_swap' || BigInt(plan.existingTargetUsedBaseUnits || '0') <= 0n) {
    return [
      {
        kind: 'spot_aggregator_swap',
        taskId: 'atomic_topup_swap_pay',
        fromAsset: plan.fundingCoinType,
        toAsset: plan.targetCoinType,
        amount: plan.fundingAmountUi,
        slippageBps: plan.slippageBps,
        allowBlendedSplit: true,
        returnProceedsToVault: false,
        transferOutputTo: {
          recipientAddress,
          ...(recipientSuinsName ? { recipientSuinsName } : {}),
          exactOutputAmount: plan.requiredTargetUi,
          exactOutputAmountBase: plan.requiredTargetBaseUnits,
        },
      },
    ];
  }

  return [
    {
      kind: 'spot_aggregator_swap',
      taskId: 'atomic_topup_swap',
      fromAsset: plan.fundingCoinType,
      toAsset: plan.targetCoinType,
      amount: plan.fundingAmountUi,
      slippageBps: plan.slippageBps,
      allowBlendedSplit: true,
      returnProceedsToVault: false,
    },
    {
      kind: 'transfer',
      taskId: 'atomic_topup_merge_pay',
      asset: plan.targetCoinType,
      amountInBaseUnits: plan.existingTargetUsedBaseUnits,
      recipientAddress,
      ...(recipientSuinsName ? { recipientSuinsName } : {}),
      autoAllowlist: true,
      mergeSwapOutputTaskId: 'atomic_topup_swap',
      exactTotalAmountBase: plan.requiredTargetBaseUnits,
    },
  ];
}
