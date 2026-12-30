/**
 * Pure progressive USD-notional service fee calculator mirroring `backend/src/fees/platform-fee.ts`.
 *
 * Default Nigeria-tuned progressive volume brackets (no rate cliffs):
 * - retail: $0 – $250         @ 0.10% (10 bps)
 * - active: $250 – $2,500     @ 0.05% (5 bps)
 * - pro:    $2,500 – $25,000  @ 0.02% (2 bps)
 * - whale:  $25,000+          @ 0.01% (1 bp)
 */

export interface ProgressiveFeeTier {
  id: string;
  minUsd: number;
  maxUsd: number | null;
  ratePct: number;
  rateBps: number;
}

export interface ProgressiveFeeSchedule {
  enabled: boolean;
  mode?: 'progressive';
  maxFeeUsd?: number | null;
  serviceOverridePct?: number | null;
  tiers: ProgressiveFeeTier[];
}

export interface ProgressiveFeeEstimate {
  enabled: boolean;
  tierId: string;
  notionalUsd: number;
  ratePct: number;
  rateBps: number;
  feeUsd: number;
  feeNgn: number;
  cappedAtUsd: number | null;
}

export const DEFAULT_PROGRESSIVE_FEE_TIERS: readonly ProgressiveFeeTier[] = Object.freeze([
  { id: 'retail', minUsd: 0, maxUsd: 250, ratePct: 0.1, rateBps: 10 },
  { id: 'active', minUsd: 250, maxUsd: 2_500, ratePct: 0.05, rateBps: 5 },
  { id: 'pro', minUsd: 2_500, maxUsd: 25_000, ratePct: 0.02, rateBps: 2 },
  { id: 'whale', minUsd: 25_000, maxUsd: null, ratePct: 0.01, rateBps: 1 },
]);

export const DEFAULT_PROGRESSIVE_FEE_SCHEDULE: ProgressiveFeeSchedule = {
  enabled: true,
  mode: 'progressive',
  maxFeeUsd: null,
  serviceOverridePct: null,
  tiers: [...DEFAULT_PROGRESSIVE_FEE_TIERS],
};

export function computeProgressivePlatformFee(params: {
  notionalUsd: number;
  ngnPerUsd?: number;
  schedule?: ProgressiveFeeSchedule | null;
}): ProgressiveFeeEstimate {
  const schedule = params.schedule ?? DEFAULT_PROGRESSIVE_FEE_SCHEDULE;
  const safeUsd =
    Number.isFinite(params.notionalUsd) && params.notionalUsd > 0 ? params.notionalUsd : 0;
  const safeNgnPerUsd =
    Number.isFinite(params.ngnPerUsd) && Number(params.ngnPerUsd) > 0
      ? Number(params.ngnPerUsd)
      : 0;

  if (!schedule.enabled || safeUsd <= 0) {
    return {
      enabled: Boolean(schedule.enabled),
      tierId: schedule.enabled ? schedule.tiers[0]?.id || 'retail' : 'disabled',
      notionalUsd: safeUsd,
      ratePct: 0,
      rateBps: 0,
      feeUsd: 0,
      feeNgn: 0,
      cappedAtUsd: null,
    };
  }

  if (
    schedule.serviceOverridePct !== undefined &&
    schedule.serviceOverridePct !== null &&
    Number.isFinite(schedule.serviceOverridePct)
  ) {
    const pct = Math.max(0, Math.min(5, schedule.serviceOverridePct));
    if (pct <= 0) {
      return {
        enabled: false,
        tierId: 'service_override',
        notionalUsd: safeUsd,
        ratePct: 0,
        rateBps: 0,
        feeUsd: 0,
        feeNgn: 0,
        cappedAtUsd: null,
      };
    }
    let feeUsd = (safeUsd * pct) / 100;
    let cappedAtUsd: number | null = null;
    let effPct = pct;
    if (schedule.maxFeeUsd && schedule.maxFeeUsd > 0 && feeUsd > schedule.maxFeeUsd) {
      feeUsd = schedule.maxFeeUsd;
      cappedAtUsd = schedule.maxFeeUsd;
      effPct = (feeUsd / safeUsd) * 100;
    }
    return {
      enabled: true,
      tierId: 'service_override',
      notionalUsd: safeUsd,
      ratePct: Number(effPct.toFixed(4)),
      rateBps: Number((effPct * 100).toFixed(2)),
      feeUsd: Number(feeUsd.toFixed(6)),
      feeNgn: safeNgnPerUsd > 0 ? Number((feeUsd * safeNgnPerUsd).toFixed(2)) : 0,
      cappedAtUsd,
    };
  }

  const tiers = schedule.tiers?.length ? schedule.tiers : [...DEFAULT_PROGRESSIVE_FEE_TIERS];
  let rawFeeUsd = 0;
  let activeTierId = tiers[0]!.id;
  for (const tier of tiers) {
    if (safeUsd <= tier.minUsd) break;
    activeTierId = tier.id;
    const upper = tier.maxUsd === null ? safeUsd : Math.min(safeUsd, tier.maxUsd);
    const sliceUsd = Math.max(0, upper - tier.minUsd);
    rawFeeUsd += (sliceUsd * tier.ratePct) / 100;
  }

  let cappedAtUsd: number | null = null;
  if (schedule.maxFeeUsd && schedule.maxFeeUsd > 0 && rawFeeUsd > schedule.maxFeeUsd) {
    rawFeeUsd = schedule.maxFeeUsd;
    cappedAtUsd = schedule.maxFeeUsd;
  }

  const effPct = (rawFeeUsd / safeUsd) * 100;
  return {
    enabled: rawFeeUsd > 0,
    tierId: activeTierId,
    notionalUsd: safeUsd,
    ratePct: Number(effPct.toFixed(4)),
    rateBps: Number((effPct * 100).toFixed(2)),
    feeUsd: Number(rawFeeUsd.toFixed(6)),
    feeNgn: safeNgnPerUsd > 0 ? Number((rawFeeUsd * safeNgnPerUsd).toFixed(2)) : 0,
    cappedAtUsd,
  };
}

export function formatFeeRatePct(ratePct: number): string {
  if (!Number.isFinite(ratePct) || ratePct <= 0) return '0%';
  if (ratePct >= 0.1) return `${Number(ratePct.toFixed(2))}%`;
  return `${Number(ratePct.toFixed(4))}%`;
}
