import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');
import 'dotenv/config';
import { Injectable } from '@nestjs/common';
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { Transaction } from '@mysten/sui/transactions';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';

export const SUI_GAS_COIN_TYPE = '0x2::sui::SUI';
export const DEFAULT_GAS_BUDGET_MIST = 50_000_000n; // 50,000,000 MIST (0.05 SUI)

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
 * Computes how much gas (in MIST) the user's agent vault must reimburse the Gas Station:
 * - If measured gas `estimatedMist <= allowanceMist` (0.05 SUI): vault pays `0`.
 * - Otherwise: vault pays `estimatedMist + withdrawOverheadMist - allowanceMist`, rounded up
 *   to the nearest 0.001 SUI so the Gas Station never absorbs more than its 0.05 SUI allowance.
 */
export function computeVaultGasShareMist(params: {
  estimatedMist: bigint;
  withdrawOverheadMist?: bigint;
  allowanceMist?: bigint;
}): VaultGasShareCalculation {
  const allowanceMist = params.allowanceMist ?? GAS_SPONSOR_ALLOWANCE_MIST;
  const estimatedMist = params.estimatedMist > 0n ? params.estimatedMist : 0n;
  if (estimatedMist <= allowanceMist) {
    return {
      vaultShareMist: 0n,
      sponsoredMist: estimatedMist,
      effectiveTotalMist: estimatedMist,
    };
  }
  const overhead = params.withdrawOverheadMist ?? ZK_GAS_SHARE_WITHDRAW_OVERHEAD_MIST;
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

export const gasStationClient = new SuiGrpcClient({
  baseUrl: 'https://fullnode.testnet.sui.io:443',
  network: 'testnet',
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

  // Multi-coin gas payment pooling: combine up to 5 unlocked SUI coins when balance is split
  const unlocked = sorted.filter((c) => !inFlightGasCoinIds.has(c.objectId));
  const candidates = unlocked.length > 0 ? unlocked : sorted;
  const pooled: typeof sorted = [];
  let pooledMist = 0n;
  for (const c of candidates) {
    const val = BigInt(c.balance || '0');
    if (val <= 0n) continue;
    pooled.push(c);
    pooledMist += val;
    if (pooledMist >= requiredMist || pooled.length >= 5) break;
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

  // Fallback to Sui Address Balance accumulator (Sui protocol >= 142)
  const balRes = await gasStationClient.getBalance({
    owner: gasStationAddress,
    coinType: SUI_GAS_COIN_TYPE,
  });
  const totalAvailableMist = BigInt(balRes.balance?.balance || '0');
  if (totalAvailableMist >= requiredMist) {
    return {
      objectId: '',
      version: '0',
      digest: '',
      balanceMist: totalAvailableMist,
      useAddressBalance: true,
      release: () => {},
    };
  }

  throw new Error(
    `Gas Station (${gasStationAddress}) has insufficient MIST for gas: requires ${requiredMist.toString()} MIST, available ${totalAvailableMist.toString()} MIST.`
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
 * Measures the real gas cost of a sponsored transaction via a free `simulateTransaction` dry run
 * (nothing is signed or executed) and returns a safe gas budget. Throws `GAS_STATION_LOW_SUI`
 * when the sponsor cannot cover the measured cost, so callers can fail fast and cleanly.
 */
export async function estimateSponsoredGasBudgetMist(
  tx: Transaction,
  opts?: { headroomBps?: bigint; minBudgetMist?: bigint }
): Promise<SponsoredGasEstimate> {
  const balRes = await gasStationClient.getBalance({
    owner: gasStationAddress,
    coinType: SUI_GAS_COIN_TYPE,
  });
  const availableMist = BigInt(balRes.balance?.balance || '0');
  const probeBudget = availableMist < MAX_ESTIMATE_PROBE_MIST ? availableMist : MAX_ESTIMATE_PROBE_MIST;
  if (probeBudget <= 0n) {
    throw new Error(
      `GAS_STATION_LOW_SUI: Gas Station (${gasStationAddress}) has no SUI available for gas.`
    );
  }

  const probe = Transaction.from(await tx.toJSON());
  probe.setSender(gasStationAddress);
  probe.setGasOwner(gasStationAddress);
  probe.setGasBudget(probeBudget);

  let bytes: Uint8Array;
  try {
    bytes = await probe.build({ client: gasStationClient });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/InsufficientGas/i.test(msg)) {
      throw new Error(
        `GAS_STATION_LOW_SUI: Gas Station (${gasStationAddress}) holds ${availableMist.toString()} MIST, which is not enough to cover this transaction's gas cost.`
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
  const gasBudgetMist = BigInt(options?.gasBudgetMist ?? DEFAULT_GAS_BUDGET_MIST);
  const gasCoin = await selectGasCoinInMist(gasBudgetMist);

  try {
    tx.setSender(gasStationAddress);
    tx.setGasOwner(gasStationAddress);
    tx.setGasBudget(gasBudgetMist);
    if (!gasCoin.useAddressBalance) {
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
  gasBudgetMist: bigint | number | string = DEFAULT_GAS_BUDGET_MIST
): Promise<Uint8Array> {
  const budget = BigInt(gasBudgetMist);
  const gasCoin = await selectGasCoinInMist(budget);
  try {
    tx.setSender(senderAddress);
    tx.setGasOwner(gasStationAddress);
    tx.setGasBudget(budget);
    if (!gasCoin.useAddressBalance) {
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
