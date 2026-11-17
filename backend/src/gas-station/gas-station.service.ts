import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');
import 'dotenv/config';
import { Injectable } from '@nestjs/common';
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { Transaction } from '@mysten/sui/transactions';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';

export const SUI_GAS_COIN_TYPE = '0x2::sui::SUI';
export const DEFAULT_GAS_BUDGET_MIST = 50_000_000n; // 50,000,000 MIST (0.05 SUI)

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
  useAddressBalance?: boolean;
  release: () => void;
}

/**
 * Selects an un-locked gas coin (or Sui address-balance accumulator) owned by `gasStationAddress`
 * whose balance in MIST is `>= requiredMist`.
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
    return {
      objectId: chosen.objectId,
      version: String(chosen.version),
      digest: String(chosen.digest),
      balanceMist: BigInt(chosen.balance || '0'),
      useAddressBalance: false,
      release: () => {
        inFlightGasCoinIds.delete(chosen.objectId);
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
    if (!gasCoin.useAddressBalance && gasCoin.objectId) {
      tx.setGasPayment([
        {
          objectId: gasCoin.objectId,
          version: gasCoin.version,
          digest: gasCoin.digest,
        },
      ]);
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
    if (!gasCoin.useAddressBalance && gasCoin.objectId) {
      tx.setGasPayment([
        {
          objectId: gasCoin.objectId,
          version: gasCoin.version,
          digest: gasCoin.digest,
        },
      ]);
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
