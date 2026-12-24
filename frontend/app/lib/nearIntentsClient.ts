'use client';

import { backendFetch } from './backendFetch';
import {
  executeOwnerDirectSend,
  getBackendBaseUrl,
  prepareOwnerDirectSend,
  signSponsoredPasskeyTransaction,
} from './googleAuth';
import {
  proveStellarWithdrawOnDevice,
  signStellarTxOnDevice,
  type DeviceStellarOwner,
} from './stellarZkClient';

export interface NearIntentsTokenClient {
  assetId: string;
  decimals: number;
  blockchain: string;
  symbol: string;
  price: number | null;
  priceUpdatedAt?: string | null;
  contractAddress?: string | null;
  coingeckoId?: string | null;
}

export type NearIntentsFundingPlanClient =
  | {
      rail: 'sui_vault';
      network: 'mainnet';
      coinType: string;
      symbol: string;
      decimals: number;
      depositAddress: string;
      amountBaseUnits: string;
      amountFormatted: string;
    }
  | {
      rail: 'stellar_memo_payment';
      network: 'mainnet';
      ownerAddress: string;
      vaultContractId: string | null;
      tokenContractId: string;
      symbol: string;
      decimals: number;
      depositAddress: string;
      depositMemo: string;
      memoType: 'id' | 'text';
      amountBaseUnits: string;
      amountFormatted: string;
      ownerSpendableBalance: number;
      needsVaultWithdrawFirst: boolean;
    }
  | {
      rail: 'external_deposit';
      blockchain: string;
      symbol: string;
      decimals: number;
      depositAddress: string;
      depositMemo: string | null;
      amountBaseUnits: string;
      amountFormatted: string;
    };

export interface NearIntentsQuoteClient {
  ok: true;
  dry: boolean;
  swapId: string | null;
  correlationId: string | null;
  originToken: NearIntentsTokenClient;
  destinationToken: NearIntentsTokenClient;
  amountIn: string;
  amountInFormatted: string;
  amountInUsd: string | null;
  amountOut: string;
  amountOutFormatted: string;
  amountOutUsd: string | null;
  minAmountOut: string;
  minAmountOutFormatted: string;
  slippageBps: number;
  timeEstimateSec: number | null;
  depositMode: 'SIMPLE' | 'MEMO';
  depositAddress: string | null;
  depositMemo: string | null;
  deadline: string | null;
  recipientAddress: string;
  recipientHandle: string | null;
  recipientDisplay: string;
  refundTo: string;
  warnings: string[];
  fundingPlan: NearIntentsFundingPlanClient | null;
  explorerIntentsUrl: string | null;
  authenticatedApi: boolean;
}

export interface NearIntentsStatusClient {
  ok: true;
  depositAddress: string;
  depositMemo: string | null;
  status: string;
  isTerminal: boolean;
  isSuccess: boolean;
  originChain: string | null;
  destinationChain: string | null;
  originSymbol: string | null;
  destinationSymbol: string | null;
  amountInFormatted: string | null;
  amountOutFormatted: string | null;
  originTxHashes: string[];
  destinationTxHashes: string[];
  originExplorerUrls: string[];
  destinationExplorerUrls: string[];
  intentsExplorerUrl: string;
  updatedAt: string;
}

export interface NearIntentsHistoryItemClient {
  id: string;
  status: string;
  origin_chain: string;
  origin_symbol: string;
  amount_in_formatted: string;
  destination_chain: string;
  destination_symbol: string;
  amount_out_formatted: string;
  deposit_address: string;
  deposit_memo: string | null;
  recipient_address: string;
  recipient_handle: string | null;
  origin_tx_hash: string | null;
  destination_tx_hashes: string[];
  created_at: string;
  updated_at: string;
}

export async function fetchNearIntentsTokens(opts?: {
  chain?: string;
  q?: string;
}): Promise<NearIntentsTokenClient[]> {
  const qs = new URLSearchParams();
  if (opts?.chain) qs.set('chain', opts.chain);
  if (opts?.q) qs.set('q', opts.q);
  const res = await fetch(
    `${getBackendBaseUrl()}/api/near-intents/tokens${qs.toString() ? `?${qs.toString()}` : ''}`,
    { cache: 'no-store' }
  );
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !Array.isArray(json.tokens)) {
    throw new Error(json?.message || json?.error || 'Failed to load NEAR Intents tokens.');
  }
  return json.tokens;
}

export async function requestNearIntentsQuote(params: {
  originAsset: string;
  originChain?: string;
  destinationAsset: string;
  destinationChain?: string;
  amount: string | number;
  slippageBps?: number;
  dry: boolean;
  recipient?: string;
  refundTo?: string;
  stellarOwnerAddress?: string | null;
  solanaOwnerAddress?: string | null;
}): Promise<NearIntentsQuoteClient> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/near-intents/quote`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.ok) {
    throw new Error(json?.message || json?.error || 'Could not fetch NEAR Intents quote.');
  }
  return json as NearIntentsQuoteClient;
}

export async function fetchNearIntentsStatus(
  depositAddress: string,
  depositMemo?: string | null
): Promise<NearIntentsStatusClient> {
  const qs = new URLSearchParams({ depositAddress });
  if (depositMemo) qs.set('depositMemo', depositMemo);
  const res = await backendFetch(
    `${getBackendBaseUrl()}/api/near-intents/status?${qs.toString()}`,
    { cache: 'no-store' }
  );
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.ok) {
    throw new Error(json?.message || json?.error || 'Failed to check swap status.');
  }
  return json as NearIntentsStatusClient;
}

export async function fetchNearIntentsHistory(
  limit = 15
): Promise<NearIntentsHistoryItemClient[]> {
  const res = await backendFetch(
    `${getBackendBaseUrl()}/api/near-intents/history?limit=${encodeURIComponent(String(limit))}`,
    { cache: 'no-store' }
  );
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !Array.isArray(json.swaps)) return [];
  return json.swaps;
}

export async function submitNearIntentsDepositHash(params: {
  depositAddress: string;
  txHash: string;
  memo?: string | null;
}): Promise<NearIntentsStatusClient> {
  const res = await backendFetch(`${getBackendBaseUrl()}/api/near-intents/deposit/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.status) {
    throw new Error(json?.message || json?.error || 'Failed to submit deposit hash.');
  }
  return json.status as NearIntentsStatusClient;
}

/**
 * Executes the non-custodial origin-chain deposit for a live NEAR Intents swap:
 * - `sui_vault`: 0-gas Passkey Owner Direct Send from Sui Mainnet Vault -> 1Click depositAddress
 * - `stellar_memo_payment`: optional 0-gas ZK Vault -> G... withdrawal + 0-gas Fee-Bump Classic Payment(+Memo)
 * - `external_deposit`: returns `awaitingExternalDeposit: true` so the user sends from an external wallet
 */
export async function executeNearIntentsFundingPlan(params: {
  fundingPlan: NearIntentsFundingPlanClient;
  passkeyPublicKey?: string | null;
  stellarDeviceOwner?: DeviceStellarOwner | null;
  onStage?: (stage: string) => void;
}): Promise<{
  awaitingExternalDeposit?: boolean;
  originTxHash?: string;
  originExplorerUrl?: string;
  swapStatus?: NearIntentsStatusClient;
}> {
  const { fundingPlan, passkeyPublicKey, stellarDeviceOwner, onStage } = params;

  if (fundingPlan.rail === 'external_deposit') {
    return { awaitingExternalDeposit: true };
  }

  if (fundingPlan.rail === 'sui_vault') {
    if (!passkeyPublicKey) {
      throw new Error(
        'Passkey authentication is required to sign your 0-gas Sui Mainnet swap deposit.'
      );
    }
    onStage?.('Preparing 0-gas Sui Mainnet deposit…');
    const prepared = await prepareOwnerDirectSend({
      recipientAddress: fundingPlan.depositAddress,
      asset: fundingPlan.coinType,
      amountRaw: fundingPlan.amountBaseUnits,
    });
    onStage?.('Confirm with your Passkey on device…');
    const passkeySignature = await signSponsoredPasskeyTransaction(
      prepared.txBytesBase64,
      passkeyPublicKey
    );
    onStage?.('Broadcasting sponsored Sui transaction…');
    const executed = await executeOwnerDirectSend({
      sendTicket: prepared.sendTicket,
      txBytesBase64: prepared.txBytesBase64,
      passkeySignature,
    });
    onStage?.('Notifying NEAR Intents solvers…');
    const swapStatus = await submitNearIntentsDepositHash({
      depositAddress: fundingPlan.depositAddress,
      txHash: executed.digest,
    }).catch(() => undefined);

    return {
      originTxHash: executed.digest,
      originExplorerUrl: executed.suiscanUrl,
      swapStatus,
    };
  }

  if (fundingPlan.rail === 'stellar_memo_payment') {
    if (!stellarDeviceOwner || stellarDeviceOwner.ownerAddress !== fundingPlan.ownerAddress) {
      throw new Error(
        'Your device Stellar signing key is required to sign this 0-gas Stellar swap deposit. Open Settings -> Balances & Limits -> Stellar once.'
      );
    }

    if (fundingPlan.needsVaultWithdrawFirst) {
      if (!fundingPlan.vaultContractId) {
        throw new Error(
          `Insufficient ${fundingPlan.symbol} on your Stellar G... account and no Soroban ZK Vault contract is active.`
        );
      }
      onStage?.(`Withdrawing ${fundingPlan.amountFormatted} ${fundingPlan.symbol} from Stellar ZK Vault (0 Gas)…`);
      const proof = await proveStellarWithdrawOnDevice({
        ownerAddress: stellarDeviceOwner.ownerAddress,
        vaultContractId: fundingPlan.vaultContractId,
        tokenContractId: fundingPlan.tokenContractId,
        recipientAddress: stellarDeviceOwner.ownerAddress,
        amountBaseUnits: BigInt(fundingPlan.amountBaseUnits),
        vaultVersion: 'v2',
      });
      const wdRes = await backendFetch(`${getBackendBaseUrl()}/api/stellar/vault/execute-zk-withdraw`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ownerAddress: stellarDeviceOwner.ownerAddress,
          tokenContractId: fundingPlan.tokenContractId,
          recipientAddress: stellarDeviceOwner.ownerAddress,
          amountBaseUnits: fundingPlan.amountBaseUnits,
          decimals: fundingPlan.decimals,
          symbol: fundingPlan.symbol,
          nonceHex: proof.nonceHex,
          ...(proof.validUntil !== null ? { validUntil: proof.validUntil } : {}),
          proofAHex: proof.proofAHex,
          proofBHex: proof.proofBHex,
          proofCHex: proof.proofCHex,
          network: 'mainnet',
        }),
      });
      const wdJson = await wdRes.json().catch(() => ({}));
      if (!wdRes.ok || !wdJson?.ok) {
        throw new Error(
          wdJson?.message || wdJson?.error || 'Could not withdraw swap funds from Stellar ZK Vault.'
        );
      }
    }

    onStage?.(`Building Stellar memo deposit (Memo: ${fundingPlan.depositMemo})…`);
    const buildRes = await backendFetch(
      `${getBackendBaseUrl()}/api/near-intents/stellar/build-deposit`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          depositAddress: fundingPlan.depositAddress,
          ownerAddress: stellarDeviceOwner.ownerAddress,
        }),
      }
    );
    const built = await buildRes.json().catch(() => ({}));
    if (!buildRes.ok || !built?.transactionXdr) {
      throw new Error(built?.message || built?.error || 'Failed to build Stellar deposit tx.');
    }

    onStage?.('Signing Stellar deposit locally & relaying with 0 gas…');
    const signedXdr = signStellarTxOnDevice(
      stellarDeviceOwner.keypair,
      built.transactionXdr,
      built.networkPassphrase
    );
    const relayRes = await backendFetch(
      `${getBackendBaseUrl()}/api/near-intents/stellar/relay-deposit`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          depositAddress: fundingPlan.depositAddress,
          signedTransactionXdr: signedXdr,
        }),
      }
    );
    const relayed = await relayRes.json().catch(() => ({}));
    if (!relayRes.ok || !relayed?.ok) {
      throw new Error(relayed?.message || relayed?.error || 'Failed to relay Stellar deposit tx.');
    }

    return {
      originTxHash: relayed.txHash,
      originExplorerUrl: relayed.explorerUrl,
      swapStatus: relayed.swapStatus,
    };
  }

  return { awaitingExternalDeposit: true };
}
