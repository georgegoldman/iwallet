import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');
import 'dotenv/config';
import { Injectable } from '@nestjs/common';
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { Transaction } from '@mysten/sui/transactions';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';

export const SUI_GAS_COIN_TYPE = '0x2::sui::SUI';
export const DEFAULT_GAS_BUDGET_MIST = 50_000_000n; // 50,000,000 MIST (0.05 SUI)
/** Minimum selectable Gas Station SUI needed to sponsor a tiny ZK prefund PTB (`withdraw_with_proof_v2` + `coin::send_funds`). */
export const MIN_PREFUND_SPONSOR_GAS_MIST = 12_000_000n; // 0.012 SUI
/** Default gas budget for the tiny vault-to-Gas-Station prefund PTB (capped to available pool when between 0.012 and 0.018 SUI). */
export const PREFUND_TX_GAS_BUDGET_MIST = 18_000_000n; // 0.018 SUI
const PREFUND_TX_SPONSOR_OVERHEAD_MIST = 15_000_000n; // 0.015 SUI conservative sponsor deduction during prefund PTB
const ADAPTIVE_MIN_TX_GAS_BUDGET_MIST = 8_000_000n; // 0.008 SUI floor for adaptive low-balance sponsorship

function parseSponsorAllowanceMist(): bigint {
  const raw = (process.env.GAS_SPONSOR_ALLOWANCE_SUI || '').trim();
  if (!raw) return DEFAULT_GAS_BUDGET_MIST;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_GAS_BUDGET_MIST;
  return BigInt(Math.round(n * 1_000_000_000));
}

/**
 * Maximum gas per action sponsored free by the Gas Station (default 0.05 SUI).
 * Any measured gas cost above this allowance is paid by the user's iWallet vault in the same PTB.
 */
export const GAS_SPONSOR_ALLOWANCE_MIST = parseSponsorAllowanceMist();

/**
 * Conservative gas overhead added by appending `withdraw_with_proof_v2` + coin transfer
 * to reimburse the Gas Station inside the same PTB (~0.008–0.012 SUI on Sui Testnet).
 */
export const ZK_GAS_SHARE_WITHDRAW_OVERHEAD_MIST = 12_000_000n;

const SHARE_ROUND_STEP_MIST = 1_000_000n; // round vault share up to nearest 0.001 SUI

export interface VaultGasShareCalculation {
  vaultShareMist: bigint;
  sponsoredMist: bigint;
  effectiveTotalMist: bigint;
}

/**
 * Computes how much gas (in MIST) the user's agent vault must reimburse the Gas Station inside the same PTB:
 * - **Funded iWallet (`vaultSuiBalanceMist` covers `estimatedMist + withdrawOverheadMist`)**:
 *   Vault pays 100% of the network fee (`sponsoredMist = 0n`), moved atomically to the Gas Station's
 *   Address Balance in the same PTB so the Gas Station never runs down on active funded wallets.
 * - **New / empty / low-SUI iWallet (`vaultSuiBalanceMist` missing or below full gas cost)**:
 *   Gas Station sponsors up to `allowanceMist` (0.05 SUI) so newly created iWallets can onboard and
 *   transact smoothly; any gas above `allowanceMist` is still covered by the vault.
 */
export function computeVaultGasShareMist(params: {
  estimatedMist: bigint;
  withdrawOverheadMist?: bigint;
  allowanceMist?: bigint;
  /** Available vault SUI (in MIST) after reserving any SUI spent by the main action itself. */
  vaultSuiBalanceMist?: bigint;
}): VaultGasShareCalculation {
  const allowanceMist = params.allowanceMist ?? GAS_SPONSOR_ALLOWANCE_MIST;
  const estimatedMist = params.estimatedMist > 0n ? params.estimatedMist : 0n;
  const overhead = params.withdrawOverheadMist ?? ZK_GAS_SHARE_WITHDRAW_OVERHEAD_MIST;

  if (params.vaultSuiBalanceMist !== undefined && estimatedMist > 0n) {
    const fullTotalMist = estimatedMist + overhead;
    const roundedFull =
      ((fullTotalMist + SHARE_ROUND_STEP_MIST - 1n) / SHARE_ROUND_STEP_MIST) *
      SHARE_ROUND_STEP_MIST;
    if (params.vaultSuiBalanceMist >= roundedFull) {
      return {
        vaultShareMist: roundedFull,
        sponsoredMist: 0n,
        effectiveTotalMist: fullTotalMist,
      };
    }
  }

  if (estimatedMist <= allowanceMist) {
    return {
      vaultShareMist: 0n,
      sponsoredMist: estimatedMist,
      effectiveTotalMist: estimatedMist,
    };
  }
  const effectiveTotalMist = estimatedMist + overhead;
  const rawShare = effectiveTotalMist > allowanceMist ? effectiveTotalMist - allowanceMist : 0n;
  const roundedShare =
    rawShare === 0n
      ? 0n
      : ((rawShare + SHARE_ROUND_STEP_MIST - 1n) / SHARE_ROUND_STEP_MIST) * SHARE_ROUND_STEP_MIST;
  return {
    vaultShareMist: roundedShare,
    sponsoredMist: allowanceMist,
    effectiveTotalMist,
  };
}

export interface VaultGasPrefundCalculation {
  /** Exact SUI (MIST) to withdraw from the user's vault into Gas Station Address Balance in PTB 1. */
  prefundMist: bigint;
  /** Upfront shortfall needed to cover `budgetMist + followUpReserveMist` after PTB 1 gas deduction. */
  shortfallMist: bigint;
  /** Standard user vault gas share above the 0.05 SUI allowance. */
  vaultShareMist: bigint;
  /** Portion sponsored by the Gas Station allowance. */
  sponsoredMist: bigint;
  /** True when the Gas Station holds enough SUI (>= 0.012 SUI) to sponsor the tiny prefund PTB itself. */
  canSponsorPrefundTx: boolean;
}

/**
 * Computes the vault pre-fund amount required when the Gas Station holds less than a heavy PTB's
 * upfront `gasBudget` (e.g. Move 2024 package publish), while still holding enough (`>= 0.012 SUI`)
 * to sponsor a tiny `withdraw_with_proof_v2` + `0x2::coin::send_funds` pre-fund PTB first.
 */
export function computeVaultGasPrefundMist(params: {
  estimatedMist: bigint;
  budgetMist: bigint;
  availableMist: bigint;
  followUpReserveMist?: bigint;
  prefundTxOverheadMist?: bigint;
  allowanceMist?: bigint;
  vaultSuiBalanceMist?: bigint;
}): VaultGasPrefundCalculation {
  const share = computeVaultGasShareMist({
    estimatedMist: params.estimatedMist,
    allowanceMist: params.allowanceMist,
    vaultSuiBalanceMist: params.vaultSuiBalanceMist,
  });
  const canSponsorPrefundTx = params.availableMist >= MIN_PREFUND_SPONSOR_GAS_MIST;
  const prefundOverhead = params.prefundTxOverheadMist ?? PREFUND_TX_SPONSOR_OVERHEAD_MIST;
  const remainingSponsorMist =
    params.availableMist > prefundOverhead ? params.availableMist - prefundOverhead : 0n;
  const targetSponsorMist = params.budgetMist + (params.followUpReserveMist ?? 0n);
  const shortfallMist =
    targetSponsorMist > remainingSponsorMist ? targetSponsorMist - remainingSponsorMist : 0n;
  const rawPrefund = shortfallMist > share.vaultShareMist ? shortfallMist : share.vaultShareMist;
  const prefundMist =
    rawPrefund === 0n
      ? 0n
      : ((rawPrefund + SHARE_ROUND_STEP_MIST - 1n) / SHARE_ROUND_STEP_MIST) * SHARE_ROUND_STEP_MIST;

  return {
    prefundMist,
    shortfallMist,
    vaultShareMist: share.vaultShareMist,
    sponsoredMist: share.sponsoredMist,
    canSponsorPrefundTx,
  };
}

/**
 * Deposits a `Coin<0x2::sui::SUI>` directly into the Gas Station's unified Sui Address Balance
 * (`0x2::coin::send_funds`) so top-ups and vault gas reimbursements never fragment across
 * `coinBalance` vs `addressBalance`.
 */
export function appendGasStationSuiFunding(
  tx: Transaction,
  suiCoin: ReturnType<Transaction['moveCall']>[number]
): void {
  tx.moveCall({
    target: '0x2::coin::send_funds',
    typeArguments: [SUI_GAS_COIN_TYPE],
    arguments: [suiCoin, tx.pure.address(gasStationAddress)],
  });
}

const activeGasStationNetwork: 'mainnet' | 'testnet' =
  String(process.env.SUI_NETWORK || 'testnet').trim().toLowerCase() === 'mainnet'
    ? 'mainnet'
    : 'testnet';

export const gasStationClient = new SuiGrpcClient({
  baseUrl:
    process.env.SUI_RPC_URL ||
    (activeGasStationNetwork === 'mainnet'
      ? 'https://fullnode.mainnet.sui.io:443'
      : 'https://fullnode.testnet.sui.io:443'),
  network: activeGasStationNetwork,
});

/**
 * Parses a Sui Ed25519 private key from Bech32 (`suiprivkey1...`), 32-byte hex (`0x...`), or base64.
 */
export function parseGasStationPrivateKey(rawKey: string): Ed25519Keypair {
  const clean = rawKey.trim();
  if (clean.startsWith('suiprivkey')) {
    return Ed25519Keypair.fromSecretKey(clean);
  }
  const hexCandidate = clean.replace(/^0x/i, '');
  if (/^[0-9a-fA-F]{64}$/.test(hexCandidate)) {
    return Ed25519Keypair.fromSecretKey(Uint8Array.from(Buffer.from(hexCandidate, 'hex')));
  }
  const decoded = Buffer.from(clean, 'base64');
  if (decoded.length === 32) {
    return Ed25519Keypair.fromSecretKey(new Uint8Array(decoded));
  }
  if (decoded.length === 33 && decoded[0] === 0x00) {
    return Ed25519Keypair.fromSecretKey(new Uint8Array(decoded.subarray(1)));
  }
  return Ed25519Keypair.fromSecretKey(clean);
}

const configuredSecret = (
  process.env.SUI_PRIVATE_KEY ||
  process.env.GAS_STATION_PRIVATE_KEY ||
  ''
).trim();

if (!configuredSecret) {
  throw new Error(
    'SUI_PRIVATE_KEY is missing from backend/.env. Configure your Gas Station / SuiNS parent key in SUI_PRIVATE_KEY.'
  );
}

export const gasStationKeypair: Ed25519Keypair = parseGasStationPrivateKey(configuredSecret);
export const gasStationAddress: string = gasStationKeypair.toSuiAddress();
console.error(`[GasStation] Sponsor & SuiNS Parent Address: ${gasStationAddress}`);

let inflightConsolidation: Promise<boolean> | null = null;

/**
 * Automatically unifies split Gas Station SUI (`coinBalance` + `addressBalance`) into the
 * Sui Address Balance accumulator when neither pool alone covers a large PTB (such as a Move
 * package publish), while `coinBalance + addressBalance` together DOES cover it.
 */
export async function consolidateSplitGasStationSui(): Promise<boolean> {
  if (inflightConsolidation) return inflightConsolidation;
  inflightConsolidation = (async () => {
    try {
      const [balRes, coinsRes] = await Promise.all([
        gasStationClient.getBalance({ owner: gasStationAddress, coinType: SUI_GAS_COIN_TYPE }),
        gasStationClient.listCoins({ owner: gasStationAddress, coinType: SUI_GAS_COIN_TYPE }),
      ]);
      const balObj = (balRes.balance || {}) as {
        balance?: string;
        coinBalance?: string;
        addressBalance?: string;
      };
      const addrMist = BigInt(balObj.addressBalance || '0');
      const unlocked = (coinsRes.objects || []).filter(
        (c) => !inFlightGasCoinIds.has(c.objectId) && BigInt(c.balance || '0') > 0n
      );
      if (unlocked.length === 0) return false;

      const sweepBudget = 12_000_000n;
      const sweepTx = new Transaction();
      if (addrMist >= sweepBudget) {
        for (const c of unlocked.slice(0, 32)) {
          sweepTx.moveCall({
            target: '0x2::coin::send_funds',
            typeArguments: [SUI_GAS_COIN_TYPE],
            arguments: [sweepTx.object(c.objectId), sweepTx.pure.address(gasStationAddress)],
          });
        }
        sweepTx.setSender(gasStationAddress);
        sweepTx.setGasOwner(gasStationAddress);
        sweepTx.setGasBudget(sweepBudget);
        sweepTx.setGasPayment([]);
      } else if (unlocked.length >= 2) {
        const sorted = [...unlocked].sort((a, b) =>
          BigInt(b.balance || '0') > BigInt(a.balance || '0') ? 1 : -1
        );
        const primary = sorted[0]!;
        const rest = sorted.slice(1, 32);
        sweepTx.mergeCoins(
          sweepTx.gas,
          rest.map((c) => sweepTx.object(c.objectId))
        );
        sweepTx.setSender(gasStationAddress);
        sweepTx.setGasOwner(gasStationAddress);
        sweepTx.setGasBudget(sweepBudget);
        sweepTx.setGasPayment([
          {
            objectId: String(primary.objectId),
            version: String(primary.version),
            digest: String(primary.digest),
          },
        ]);
      } else {
        return false;
      }

      const txBytes = await sweepTx.build({ client: gasStationClient });
      const { signature } = await gasStationKeypair.signTransaction(txBytes);
      const res = await gasStationClient.executeTransaction({
        transaction: txBytes,
        signatures: [signature],
        include: { effects: true },
      });
      if (res.$kind === 'Transaction') {
        await gasStationClient.waitForTransaction({ result: res });
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      inflightConsolidation = null;
    }
  })();
  return inflightConsolidation;
}

// Tracks in-flight gas coin object IDs to prevent object version equivocation across concurrent iWallet transactions
const inFlightGasCoinIds = new Set<string>();

export interface SelectedMistGasCoin {
  objectId: string;
  version: string;
  digest: string;
  balanceMist: bigint;
  /** Supports multi-coin Sui gas payment smashing when sponsor SUI is split across multiple coins. */
  gasPaymentCoins?: Array<{ objectId: string; version: string; digest: string }>;
  useAddressBalance?: boolean;
  release: () => void;
}

/**
 * Selects an un-locked gas coin (or up to 5 pooled gas coins, or Sui address-balance accumulator)
 * owned by `gasStationAddress` whose combined balance in MIST is `>= requiredMist`.
 */
export async function selectGasCoinInMist(
  requiredMist: bigint = DEFAULT_GAS_BUDGET_MIST
): Promise<SelectedMistGasCoin> {
  const coinsRes = await gasStationClient.listCoins({
    owner: gasStationAddress,
    coinType: SUI_GAS_COIN_TYPE,
  });
  const coins = coinsRes.objects || [];

  // Sort descending by MIST balance and pick the first unlocked coin with >= requiredMist
  const sorted = [...coins].sort((a, b) => {
    const balA = BigInt(a.balance || '0');
    const balB = BigInt(b.balance || '0');
    return balB > balA ? 1 : balB < balA ? -1 : 0;
  });

  const chosen =
    sorted.find(
      (c) => !inFlightGasCoinIds.has(c.objectId) && BigInt(c.balance || '0') >= requiredMist
    ) || sorted.find((c) => BigInt(c.balance || '0') >= requiredMist);

  if (chosen && BigInt(chosen.balance || '0') >= requiredMist) {
    inFlightGasCoinIds.add(chosen.objectId);
    const paymentRef = {
      objectId: chosen.objectId,
      version: String(chosen.version),
      digest: String(chosen.digest),
    };
    return {
      ...paymentRef,
      balanceMist: BigInt(chosen.balance || '0'),
      gasPaymentCoins: [paymentRef],
      useAddressBalance: false,
      release: () => {
        inFlightGasCoinIds.delete(chosen.objectId);
      },
    };
  }

  // Multi-coin gas payment pooling: combine up to 32 unlocked SUI coins when balance is split
  const unlocked = sorted.filter((c) => !inFlightGasCoinIds.has(c.objectId));
  const candidates = unlocked.length > 0 ? unlocked : sorted;
  const pooled: typeof sorted = [];
  let pooledMist = 0n;
  for (const c of candidates) {
    const val = BigInt(c.balance || '0');
    if (val <= 0n) continue;
    pooled.push(c);
    pooledMist += val;
    if (pooledMist >= requiredMist || pooled.length >= 32) break;
  }
  if (pooled.length > 0 && pooledMist >= requiredMist) {
    for (const c of pooled) inFlightGasCoinIds.add(c.objectId);
    const refs = pooled.map((c) => ({
      objectId: c.objectId,
      version: String(c.version),
      digest: String(c.digest),
    }));
    const primary = refs[0]!;
    return {
      ...primary,
      balanceMist: pooledMist,
      gasPaymentCoins: refs,
      useAddressBalance: false,
      release: () => {
        for (const c of pooled) inFlightGasCoinIds.delete(c.objectId);
      },
    };
  }

  // Fallback to Sui Address Balance accumulator (Sui protocol >= 142).
  // IMPORTANT: `balance.balance` sums `coinBalance + addressBalance`, whereas a single Sui
  // transaction without explicit coin smashing can only draw from `addressBalance` alone.
  const balRes = await gasStationClient.getBalance({
    owner: gasStationAddress,
    coinType: SUI_GAS_COIN_TYPE,
  });
  const balObj = (balRes.balance || {}) as {
    balance?: string;
    coinBalance?: string;
    addressBalance?: string;
  };
  const hasExplicitAddressBalance = balObj.addressBalance !== undefined;
  const addressBalanceMist = hasExplicitAddressBalance
    ? BigInt(balObj.addressBalance || '0')
    : BigInt(balObj.balance || '0');
  if (addressBalanceMist >= requiredMist) {
    return {
      objectId: '',
      version: '0',
      digest: '',
      balanceMist: addressBalanceMist,
      useAddressBalance: true,
      release: () => {},
    };
  }

  const bestSelectableMist = pooledMist > addressBalanceMist ? pooledMist : addressBalanceMist;
  if (pooledMist + addressBalanceMist >= requiredMist + 15_000_000n) {
    const consolidated = await consolidateSplitGasStationSui();
    if (consolidated) {
      const retryBal = await gasStationClient.getBalance({
        owner: gasStationAddress,
        coinType: SUI_GAS_COIN_TYPE,
      });
      const retryAddr = BigInt((retryBal.balance as any)?.addressBalance || '0');
      if (retryAddr >= requiredMist) {
        return {
          objectId: '',
          version: '0',
          digest: '',
          balanceMist: retryAddr,
          useAddressBalance: true,
          release: () => {},
        };
      }
    }
  }
  throw new Error(
    `GAS_STATION_LOW_SUI: Gas Station (${gasStationAddress}) has insufficient MIST for gas: requires ${requiredMist.toString()} MIST, largest single gas pool holds ${bestSelectableMist.toString()} MIST (coins=${pooledMist.toString()}, addressBalance=${addressBalanceMist.toString()}).`
  );
}

/**
 * Because `IIdentityV2` is a shared object and cannot sign transactions, the Gas Station:
 * 1. Selects a gas coin or address-balance accumulator in MIST (`balanceMist >= gasBudgetMist`)
 * 2. Sets `sender = gasStationAddress`, `gasOwner = gasStationAddress`, `gasBudget = gasBudgetMist`
 * 3. Builds the transaction bytes, signs with `gasStationKeypair`, and executes on Sui Testnet.
 */
export interface SponsoredGasEstimate {
  /** Gross gas (computation + storage) measured by a free on-chain simulation. */
  estimatedMist: bigint;
  /** Recommended gas budget (estimate + headroom), never above the sponsor's balance. */
  budgetMist: bigint;
  /** Total SUI the Gas Station can spend (coin objects + address balance). */
  availableMist: bigint;
}

const DEFAULT_ESTIMATE_HEADROOM_BPS = 2_000n; // +20%
const MAX_ESTIMATE_PROBE_MIST = 5_000_000_000n; // 5 SUI simulation ceiling

/**
 * Resolves the true single-transaction selectable gas ceiling on Sui when the Gas Station's SUI
 * is split across `Coin<SUI>` objects (`coinBalance`) and the Sui Address Balance accumulator
 * (`addressBalance`). Because Sui's `tx.build()` cannot mix both pools in one gas selection, using
 * `balance = coinBalance + addressBalance` directly causes `Unable to perform gas selection`
 * whenever `max(coinBalance, addressBalance) < probeBudget <= coinBalance + addressBalance`.
 */
export function computeSelectableGasProbeCeilingMist(params: {
  totalBalanceMist: bigint;
  coinBalanceMist?: bigint;
  addressBalanceMist?: bigint;
  unlockedCoinsMist?: bigint;
  maxProbeMist?: bigint;
}): {
  selectableMist: bigint;
  probeBudgetMist: bigint;
  preferCoins: boolean;
} {
  const maxProbe = params.maxProbeMist ?? MAX_ESTIMATE_PROBE_MIST;
  const hasSplitFields =
    params.addressBalanceMist !== undefined || params.coinBalanceMist !== undefined;

  if (!hasSplitFields) {
    const selectableMist = params.totalBalanceMist > 0n ? params.totalBalanceMist : 0n;
    const probeBudgetMist = selectableMist < maxProbe ? selectableMist : maxProbe;
    return { selectableMist, probeBudgetMist, preferCoins: false };
  }

  const addrMist = params.addressBalanceMist && params.addressBalanceMist > 0n
    ? params.addressBalanceMist
    : 0n;
  const coinMist =
    params.unlockedCoinsMist !== undefined
      ? params.unlockedCoinsMist
      : params.coinBalanceMist && params.coinBalanceMist > 0n
        ? params.coinBalanceMist
        : 0n;

  const preferCoins = coinMist > addrMist && coinMist > 0n;
  const selectableMist = preferCoins ? coinMist : addrMist;
  const safetyMarginMist = 2_000_000n; // 0.002 SUI cushion for concurrent reads
  const cushioned =
    selectableMist > safetyMarginMist * 2n ? selectableMist - safetyMarginMist : selectableMist;
  const probeBudgetMist = cushioned < maxProbe ? cushioned : maxProbe;
  return { selectableMist, probeBudgetMist, preferCoins };
}

export interface UnconstrainedGasMeasurement {
  /** Gross gas (computation + storage) measured via `checksEnabled: false` simulation. */
  estimatedMist: bigint;
  /** Recommended upfront gas budget (estimate + headroom), unconstrained by sponsor balance. */
  budgetMist: bigint;
  /** Largest single selectable gas pool currently held by the Gas Station. */
  availableMist: bigint;
  /** Combined Gas Station SUI balance (`coinBalance + addressBalance`). */
  totalBalanceMist: bigint;
}

export async function readGasStationSelectablePool() {
  const [balRes, coinsRes] = await Promise.all([
    gasStationClient.getBalance({
      owner: gasStationAddress,
      coinType: SUI_GAS_COIN_TYPE,
    }),
    gasStationClient
      .listCoins({
        owner: gasStationAddress,
        coinType: SUI_GAS_COIN_TYPE,
      })
      .catch(() => ({ objects: [] as any[] })),
  ]);

  const balObj = (balRes.balance || {}) as {
    balance?: string;
    coinBalance?: string;
    addressBalance?: string;
  };
  const totalBalanceMist = BigInt(balObj.balance || '0');
  const coinObjects = Array.isArray(coinsRes.objects) ? coinsRes.objects : [];
  const sortedCoins = [...coinObjects].sort((a, b) => {
    const balA = BigInt(a.balance || '0');
    const balB = BigInt(b.balance || '0');
    return balB > balA ? 1 : balB < balA ? -1 : 0;
  });
  const unlockedCoins = sortedCoins.filter((c) => !inFlightGasCoinIds.has(c.objectId));
  const candidateCoins = (unlockedCoins.length > 0 ? unlockedCoins : sortedCoins).slice(0, 32);
  let unlockedCoinsMist = 0n;
  for (const c of candidateCoins) {
    const val = BigInt(c.balance || '0');
    if (val > 0n) unlockedCoinsMist += val;
  }

  const hasSplitFields = balObj.addressBalance !== undefined || balObj.coinBalance !== undefined;
  const ceiling = computeSelectableGasProbeCeilingMist({
    totalBalanceMist,
    ...(hasSplitFields
      ? {
          coinBalanceMist: BigInt(balObj.coinBalance || '0'),
          addressBalanceMist: BigInt(balObj.addressBalance || '0'),
          unlockedCoinsMist,
        }
      : {}),
  });

  return {
    totalBalanceMist,
    hasSplitFields,
    candidateCoins,
    availableMist: ceiling.selectableMist,
    probeBudget: ceiling.probeBudgetMist,
    preferCoins: ceiling.preferCoins,
  };
}

/**
 * Measures the true gas cost (`computationCost + storageCost`) of any PTB using Sui gRPC
 * `simulateTransaction({ checksEnabled: false, doGasSelection: false })` — works even when the
 * Gas Station currently holds less SUI than the transaction's gas budget (e.g. so we can calculate
 * the exact vault pre-fund amount for a Move package publish).
 */
export async function measureTxGasUnconstrainedMist(
  tx: Transaction,
  opts?: { headroomBps?: bigint; minBudgetMist?: bigint }
): Promise<UnconstrainedGasMeasurement> {
  const pool = await readGasStationSelectablePool();
  const probe = Transaction.from(await tx.toJSON());
  probe.setSender(gasStationAddress);
  probe.setGasOwner(gasStationAddress);
  probe.setGasBudget(MAX_ESTIMATE_PROBE_MIST);
  probe.setGasPayment([]);

  const sim: any = await gasStationClient.simulateTransaction({
    transaction: probe,
    checksEnabled: false,
    doGasSelection: false,
    include: { effects: true },
  });
  if (!sim?.Transaction) {
    const reason =
      sim?.FailedTransaction?.status?.error?.message ||
      JSON.stringify(sim?.FailedTransaction?.status ?? 'unknown unconstrained simulation failure');
    throw new Error(`Unconstrained gas simulation failed: ${reason}`);
  }
  const gasUsed = sim.Transaction.effects?.gasUsed;
  const estimatedMist =
    BigInt(gasUsed?.computationCost ?? 0) + BigInt(gasUsed?.storageCost ?? 0);
  const headroomBps = opts?.headroomBps ?? DEFAULT_ESTIMATE_HEADROOM_BPS;
  let budgetMist = estimatedMist + (estimatedMist * headroomBps) / 10_000n;
  const minBudget = opts?.minBudgetMist ?? DEFAULT_GAS_BUDGET_MIST;
  if (budgetMist < minBudget) budgetMist = minBudget;

  return {
    estimatedMist,
    budgetMist,
    availableMist: pool.availableMist,
    totalBalanceMist: pool.totalBalanceMist,
  };
}

/**
 * Measures the real gas cost of a sponsored transaction via a free `simulateTransaction` dry run
 * (nothing is signed or executed) and returns a safe gas budget. Throws `GAS_STATION_LOW_SUI`
 * when the sponsor cannot cover the measured cost, so callers can fail fast and cleanly.
 */
export async function estimateSponsoredGasBudgetMist(
  tx: Transaction,
  opts?: { headroomBps?: bigint; minBudgetMist?: bigint }
): Promise<SponsoredGasEstimate> {
  const {
    totalBalanceMist,
    hasSplitFields,
    candidateCoins,
    availableMist,
    probeBudget,
    preferCoins,
  } = await readGasStationSelectablePool();

  if (probeBudget <= 0n) {
    throw new Error(
      `GAS_STATION_LOW_SUI: Gas Station (${gasStationAddress}) has no SUI available for gas.`
    );
  }

  const probe = Transaction.from(await tx.toJSON());
  probe.setSender(gasStationAddress);
  probe.setGasOwner(gasStationAddress);
  probe.setGasBudget(probeBudget);
  if (preferCoins && candidateCoins.length > 0) {
    probe.setGasPayment(
      candidateCoins.map((c) => ({
        objectId: String(c.objectId),
        version: String(c.version),
        digest: String(c.digest),
      }))
    );
  } else if (hasSplitFields) {
    probe.setGasPayment([]);
  }

  let bytes: Uint8Array;
  try {
    bytes = await probe.build({ client: gasStationClient });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/InsufficientGas|insufficient SUI balance|Unable to perform gas selection/i.test(msg)) {
      if (totalBalanceMist > availableMist + 20_000_000n) {
        const consolidated = await consolidateSplitGasStationSui();
        if (consolidated) {
          return estimateSponsoredGasBudgetMist(tx, opts);
        }
      }
      throw new Error(
        `GAS_STATION_LOW_SUI: Gas Station (${gasStationAddress}) holds ${availableMist.toString()} selectable MIST, which is not enough to cover this transaction's gas cost.`
      );
    }
    throw err;
  }

  const sim: any = await gasStationClient.simulateTransaction({
    transaction: bytes,
    include: { effects: true },
  });
  if (!sim?.Transaction) {
    const reason =
      sim?.FailedTransaction?.status?.error?.message ||
      JSON.stringify(sim?.FailedTransaction?.status ?? 'unknown simulation failure');
    if (/InsufficientGas|insufficient.*gas/i.test(reason)) {
      throw new Error(
        `GAS_STATION_LOW_SUI: Gas Station (${gasStationAddress}) holds ${availableMist.toString()} selectable MIST, which is below the gas required for this transaction (${reason}).`
      );
    }
    throw new Error(`Gas estimation simulation failed: ${reason}`);
  }
  const gasUsed = sim.Transaction.effects?.gasUsed;
  const estimatedMist =
    BigInt(gasUsed?.computationCost ?? 0) + BigInt(gasUsed?.storageCost ?? 0);
  const headroomBps = opts?.headroomBps ?? DEFAULT_ESTIMATE_HEADROOM_BPS;
  let budgetMist = estimatedMist + (estimatedMist * headroomBps) / 10_000n;
  const minBudget = opts?.minBudgetMist ?? DEFAULT_GAS_BUDGET_MIST;
  if (budgetMist < minBudget) budgetMist = minBudget;

  if (estimatedMist > availableMist) {
    throw new Error(
      `GAS_STATION_LOW_SUI: Gas Station (${gasStationAddress}) holds ${availableMist.toString()} MIST but this transaction needs about ${estimatedMist.toString()} MIST of gas.`
    );
  }
  if (budgetMist > availableMist) {
    budgetMist = availableMist;
  }
  return { estimatedMist, budgetMist, availableMist };
}

function applySelectedGasPayment(tx: Transaction, gasCoin: SelectedMistGasCoin): void {
  if (gasCoin.useAddressBalance) {
    // Explicit empty gasPayment instructs Sui (protocol >= 142) to pay from Gas Station Address Balance
    // rather than failing coin selection when coinBalance < gasBudget <= addressBalance.
    tx.setGasPayment([]);
    return;
  }
  const payment =
    gasCoin.gasPaymentCoins && gasCoin.gasPaymentCoins.length > 0
      ? gasCoin.gasPaymentCoins
      : gasCoin.objectId
        ? [
            {
              objectId: gasCoin.objectId,
              version: gasCoin.version,
              digest: gasCoin.digest,
            },
          ]
        : [];
  if (payment.length > 0) {
    tx.setGasPayment(payment);
  }
}

export async function sponsorAndSignTransaction(
  tx: Transaction,
  options?: {
    gasBudgetMist?: bigint | number | string;
    include?: {
      effects?: boolean;
      events?: boolean;
      objectTypes?: boolean;
    };
  }
) {
  let gasBudgetMist = BigInt(options?.gasBudgetMist ?? DEFAULT_GAS_BUDGET_MIST);
  let gasCoin: SelectedMistGasCoin;
  try {
    gasCoin = await selectGasCoinInMist(gasBudgetMist);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // When no explicit gas budget was pinned (default 0.05 SUI) and the Gas Station currently holds
    // less than 0.05 SUI (e.g. 0.02–0.044 SUI), simulate the real gas cost (~0.006–0.015 SUI) so
    // lightweight transactions (including topping up the Gas Station!) succeed cleanly.
    if (options?.gasBudgetMist === undefined && /GAS_STATION_LOW_SUI/i.test(msg)) {
      const adaptive = await estimateSponsoredGasBudgetMist(tx, {
        minBudgetMist: ADAPTIVE_MIN_TX_GAS_BUDGET_MIST,
      });
      gasBudgetMist = adaptive.budgetMist;
      gasCoin = await selectGasCoinInMist(gasBudgetMist);
    } else {
      throw err;
    }
  }

  try {
    tx.setSender(gasStationAddress);
    tx.setGasOwner(gasStationAddress);
    tx.setGasBudget(gasBudgetMist);
    applySelectedGasPayment(tx, gasCoin);

    const builtBytes = await tx.build({ client: gasStationClient });
    const signed = await gasStationKeypair.signTransaction(builtBytes);

    return await gasStationClient.executeTransaction({
      transaction: builtBytes,
      signatures: [signed.signature],
      include: {
        effects: true,
        events: true,
        objectTypes: true,
      },
    });
  } finally {
    gasCoin.release();
  }
}

/**
 * Builds sponsored Sui transaction bytes where `senderAddress` (e.g. user Passkey owner)
 * must sign as transaction sender while the Gas Station pays gas (`gasOwner = gasStationAddress`).
 */
export async function buildUserSponsoredTransaction(
  tx: Transaction,
  senderAddress: string,
  gasBudgetMist?: bigint | number | string
): Promise<Uint8Array> {
  let budget = BigInt(gasBudgetMist ?? DEFAULT_GAS_BUDGET_MIST);
  let gasCoin: SelectedMistGasCoin;
  try {
    gasCoin = await selectGasCoinInMist(budget);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (gasBudgetMist === undefined && /GAS_STATION_LOW_SUI/i.test(msg)) {
      const pool = await readGasStationSelectablePool();
      if (pool.availableMist >= ADAPTIVE_MIN_TX_GAS_BUDGET_MIST) {
        budget = pool.availableMist < DEFAULT_GAS_BUDGET_MIST ? pool.availableMist : DEFAULT_GAS_BUDGET_MIST;
        gasCoin = await selectGasCoinInMist(budget);
      } else {
        throw err;
      }
    } else {
      throw err;
    }
  }
  try {
    tx.setSender(senderAddress);
    tx.setGasOwner(gasStationAddress);
    tx.setGasBudget(budget);
    applySelectedGasPayment(tx, gasCoin);
    return await tx.build({ client: gasStationClient });
  } finally {
    gasCoin.release();
  }
}

/**
 * Co-signs pre-built sponsored transaction bytes with `gasStationKeypair` and submits
 * both `[userSignature, sponsorSignature]` to Sui Testnet.
 */
export async function submitUserSponsoredTransaction(
  txBytes: Uint8Array,
  userSignature: string
) {
  const sponsorSigned = await gasStationKeypair.signTransaction(txBytes);
  return await gasStationClient.executeTransaction({
    transaction: txBytes,
    signatures: [userSignature, sponsorSigned.signature],
    include: {
      effects: true,
      events: true,
      objectTypes: true,
    },
  });
}

@Injectable()
export class GasStationService {
  readonly keypair: Ed25519Keypair = gasStationKeypair;
  readonly address: string = gasStationAddress;

  async selectGasCoinInMist(requiredMist: bigint = DEFAULT_GAS_BUDGET_MIST) {
    return selectGasCoinInMist(requiredMist);
  }

  async sponsorAndSignTransaction(
    tx: Transaction,
    options?: {
      gasBudgetMist?: bigint | number | string;
      include?: {
        effects?: boolean;
        events?: boolean;
        objectTypes?: boolean;
      };
    }
  ) {
    return sponsorAndSignTransaction(tx, options);
  }
}
