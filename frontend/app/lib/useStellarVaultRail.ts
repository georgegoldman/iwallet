'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getOrCreateDeviceStellarOwner,
  getOrCreateLocalStellarZkIdentity,
  proveStellarWithdrawOnDevice,
  signStellarTxOnDevice,
  verifyStellarActionWithPasskey,
  type DeviceStellarOwner,
} from './stellarZkClient';
import {
  BACKEND_URL,
  getStellarNativeSacClient,
  getStellarNetworkPassphraseClient,
  getStellarUsdcSacClient,
  type StellarNetworkId,
} from '../utils/constants';

export interface StellarTokenPolicyClient {
  exists: boolean;
  tokenContractId: string;
  maxTxBaseUnits: string;
  maxTx: number;
  dailyCapBaseUnits: string;
  dailyCap: number;
  spentTodayBaseUnits: string;
  spentToday: number;
  remainingDaily: number;
  dayWindowStartTs: number;
  paused: boolean;
}

export interface StellarVaultTokenClient {
  contractId: string;
  symbol: string;
  name: string;
  decimals: number;
  amount: number;
  formattedBalance: string;
  valueUsd: number | null;
  isNative?: boolean;
  tokenPolicy?: StellarTokenPolicyClient | null;
}

export interface StellarVaultStateClient {
  exists: boolean;
  network: StellarNetworkId;
  programConfigured: boolean;
  factoryContractId: string | null;
  vaultWasmHash: string | null;
  missingEnvKeys: string[];
  ownerAddress: string;
  vaultContractId: string;
  explorerVaultUrl: string | null;
  rpcWarning?: string;
  tokens?: StellarVaultTokenClient[];
  vault: {
    vaultContractId: string;
    factoryContractId: string;
    version: number;
    owner: string;
    identityHashHex: string;
    nativeTokenSacId: string;
    maxTxStroops: string;
    maxTxXlm: number;
    dailyCapStroops: string;
    dailyCapXlm: number;
    spentTodayStroops: string;
    spentTodayXlm: number;
    remainingDailyXlm: number;
    dayWindowStartTs: number;
    txCount: number;
    paused: boolean;
    lastIntentHashHex: string;
    nativeBalanceStroops: string;
    nativeBalanceXlm: number;
    nativeValueUsd: number | null;
    explorerVaultUrl: string;
    explorerOwnerUrl: string;
  } | null;
}

export interface UseStellarVaultRailParams {
  userKey: string;
  userKeys: ReadonlyArray<string | null | undefined>;
  passkeyPublicKey?: string | null;
  network?: StellarNetworkId;
  enabled?: boolean;
}

/**
 * Isolated Stellar Soroban BN254 Groth16 ZK Vault hook matching iWallet's zero-wallet,
 * zero-gas Fee-Bump, Passkey-native UX across Sui and Solana.
 */
export function useStellarVaultRail({
  userKey,
  userKeys,
  passkeyPublicKey = null,
  network = 'testnet',
  enabled = true,
}: UseStellarVaultRailParams) {
  const [deviceOwner, setDeviceOwner] = useState<DeviceStellarOwner | null>(null);
  const [vaultData, setVaultData] = useState<StellarVaultStateClient | null>(null);
  const [loading, setLoading] = useState(false);
  const [provisioning, setProvisioning] = useState(false);
  const [updatingPolicy, setUpdatingPolicy] = useState(false);
  const [sendingZk, setSendingZk] = useState(false);
  const [fundingFaucet, setFundingFaucet] = useState(false);
  const [lastTxUrl, setLastTxUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const autoProvisionedRef = useRef<string>('');
  const userKeysKey = userKeys
    .map((k) => String(k || '').trim().toLowerCase())
    .filter(Boolean)
    .join('|');

  const fetchVault = useCallback(
    async (ownerAddress: string): Promise<StellarVaultStateClient | null> => {
      if (!ownerAddress) return null;
      setLoading(true);
      try {
        const res = await fetch(
          `${BACKEND_URL}/api/stellar/vault/${encodeURIComponent(ownerAddress)}?network=${encodeURIComponent(network)}`,
          { cache: 'no-store' }
        );
        if (!res.ok) return null;
        const json = (await res.json()) as StellarVaultStateClient;
        setVaultData(json);
        return json;
      } catch {
        return null;
      } finally {
        setLoading(false);
      }
    },
    [network]
  );

  const silentAutoProvision = useCallback(
    async (owner: DeviceStellarOwner) => {
      if (network !== 'testnet') return;
      setProvisioning(true);
      try {
        const localId = await getOrCreateLocalStellarZkIdentity(owner.ownerAddress);
        const buildRes = await fetch(`${BACKEND_URL}/api/stellar/vault/build-init`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ownerAddress: owner.ownerAddress,
            identityHashHex: localId.identityHashHex,
            maxTxXlm: 5,
            dailyCapXlm: 20,
            network,
          }),
        });
        if (!buildRes.ok) return;
        const built = await buildRes.json();
        if (!built?.transactionXdr) return;
        const passphrase =
          built.networkPassphrase || getStellarNetworkPassphraseClient(network);
        const signedXdr = signStellarTxOnDevice(
          owner.keypair,
          built.transactionXdr,
          passphrase
        );
        const relayRes = await fetch(`${BACKEND_URL}/api/stellar/vault/relay-fee-bump`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            signedTransactionXdr: signedXdr,
            fundStarterDeposit: true,
            network,
          }),
        });
        if (relayRes.ok) {
          const relayJson = await relayRes.json().catch(() => null);
          if (relayJson?.explorerUrl) setLastTxUrl(relayJson.explorerUrl);
          await fetchVault(owner.ownerAddress);
        }
      } catch {
        // Non-fatal; user can retry via refresh or policy save
      } finally {
        setProvisioning(false);
      }
    },
    [network, fetchVault]
  );

  useEffect(() => {
    if (!enabled || !userKey) return;
    const owner = getOrCreateDeviceStellarOwner(userKey);
    setDeviceOwner(owner);
    setVaultData(null);
    setError(null);
    setSuccess(null);

    const cleanKeys = userKeysKey ? userKeysKey.split('|') : [userKey];
    void fetch(`${BACKEND_URL}/api/stellar/vault/bind-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ownerAddress: owner.ownerAddress,
        userKeys: cleanKeys,
      }),
    }).catch(() => {});

    void fetchVault(owner.ownerAddress).then((data) => {
      const provKey = `${network}:${owner.ownerAddress}`;
      if (
        network === 'testnet' &&
        data &&
        data.programConfigured !== false &&
        !data.exists &&
        autoProvisionedRef.current !== provKey
      ) {
        autoProvisionedRef.current = provKey;
        void silentAutoProvision(owner);
      }
    });
  }, [enabled, userKey, userKeysKey, network, fetchVault, silentAutoProvision]);

  const refreshStellarVault = useCallback(async () => {
    if (!deviceOwner) return;
    setError(null);
    const data = await fetchVault(deviceOwner.ownerAddress);
    if (network === 'testnet' && data && data.programConfigured !== false && !data.exists) {
      await silentAutoProvision(deviceOwner);
    }
  }, [deviceOwner, network, fetchVault, silentAutoProvision]);

  const updateXlmPolicy = useCallback(
    async (params: { dailyCapXlm?: number; maxTxXlm?: number; paused?: boolean }) => {
      if (!deviceOwner) return;
      setError(null);
      setSuccess(null);
      setLastTxUrl(null);
      setUpdatingPolicy(true);
      try {
        let current = vaultData;
        if (!current?.exists) {
          await silentAutoProvision(deviceOwner);
          current = await fetchVault(deviceOwner.ownerAddress);
        }
        const nextDaily = Math.max(0.1, params.dailyCapXlm ?? current?.vault?.dailyCapXlm ?? 20);
        const nextMaxTx = Math.min(
          nextDaily,
          Math.max(0.1, params.maxTxXlm ?? current?.vault?.maxTxXlm ?? Math.min(nextDaily, 5))
        );
        const nextPaused = params.paused ?? Boolean(current?.vault?.paused);

        if (passkeyPublicKey) {
          await verifyStellarActionWithPasskey({
            passkeyPublicKey,
            challengeMessage: `iWallet Stellar Vault Policy Update: daily=${nextDaily} XLM, perTx=${nextMaxTx} XLM, paused=${nextPaused}, owner=${deviceOwner.ownerAddress}`,
          });
        }

        const buildRes = await fetch(`${BACKEND_URL}/api/stellar/vault/build-policy`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ownerAddress: deviceOwner.ownerAddress,
            maxTxXlm: nextMaxTx,
            dailyCapXlm: nextDaily,
            paused: nextPaused,
            network,
          }),
        });
        const built = await buildRes.json();
        if (!buildRes.ok) {
          throw new Error(built?.message || 'Failed to prepare XLM spending limit update');
        }
        const passphrase =
          built.networkPassphrase || getStellarNetworkPassphraseClient(network);
        const signedXdr = signStellarTxOnDevice(
          deviceOwner.keypair,
          built.transactionXdr,
          passphrase
        );
        const relayRes = await fetch(`${BACKEND_URL}/api/stellar/vault/relay-fee-bump`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ signedTransactionXdr: signedXdr, network }),
        });
        const relayJson = await relayRes.json();
        if (!relayRes.ok) {
          throw new Error(relayJson?.message || 'Failed to confirm XLM spending limit on Stellar');
        }

        await fetchVault(deviceOwner.ownerAddress);
        setLastTxUrl(relayJson?.explorerUrl || null);
        const netLabel = network === 'mainnet' ? 'Mainnet' : 'Testnet';
        setSuccess(
          params.paused !== undefined &&
            params.dailyCapXlm === undefined &&
            params.maxTxXlm === undefined
            ? nextPaused
              ? 'Stellar vault paused on-chain (0 gas fee-bump).'
              : 'Stellar vault resumed on-chain (0 gas fee-bump).'
            : `Updated XLM limits (daily ${nextDaily.toFixed(2)} XLM, per-tx ${nextMaxTx.toFixed(2)} XLM) on Stellar ${netLabel} (0 gas fee-bump).`
        );
      } catch (err: any) {
        setError(err?.message || 'Could not update XLM spending limit.');
      } finally {
        setUpdatingPolicy(false);
      }
    },
    [network, deviceOwner, passkeyPublicKey, vaultData, silentAutoProvision, fetchVault]
  );

  const updateTokenPolicy = useCallback(
    async (params: {
      tokenContractId: string;
      symbol: string;
      decimals: number;
      dailyCapUi: number;
      maxTxUi: number;
      paused?: boolean;
    }) => {
      if (!deviceOwner) return;
      setError(null);
      setSuccess(null);
      setLastTxUrl(null);
      setUpdatingPolicy(true);
      try {
        let current = vaultData;
        if (!current?.exists) {
          await silentAutoProvision(deviceOwner);
          current = await fetchVault(deviceOwner.ownerAddress);
        }
        const nextDaily = Math.max(0.01, params.dailyCapUi);
        const nextMaxTx = Math.min(nextDaily, Math.max(0.01, params.maxTxUi));
        const nextPaused = Boolean(params.paused);

        if (passkeyPublicKey) {
          await verifyStellarActionWithPasskey({
            passkeyPublicKey,
            challengeMessage: `iWallet Stellar SAC Policy Update (${params.symbol}): daily=${nextDaily}, perTx=${nextMaxTx}, paused=${nextPaused}, owner=${deviceOwner.ownerAddress}`,
          });
        }

        const buildRes = await fetch(`${BACKEND_URL}/api/stellar/vault/build-token-policy`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ownerAddress: deviceOwner.ownerAddress,
            tokenContractId: params.tokenContractId,
            decimals: params.decimals,
            maxTxUi: nextMaxTx,
            dailyCapUi: nextDaily,
            paused: nextPaused,
            network,
          }),
        });
        const built = await buildRes.json();
        if (!buildRes.ok) {
          throw new Error(built?.message || `Failed to prepare ${params.symbol} policy update`);
        }
        const passphrase =
          built.networkPassphrase || getStellarNetworkPassphraseClient(network);
        const signedXdr = signStellarTxOnDevice(
          deviceOwner.keypair,
          built.transactionXdr,
          passphrase
        );
        const relayRes = await fetch(`${BACKEND_URL}/api/stellar/vault/relay-fee-bump`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ signedTransactionXdr: signedXdr, network }),
        });
        const relayJson = await relayRes.json();
        if (!relayRes.ok) {
          throw new Error(relayJson?.message || `Failed to confirm ${params.symbol} policy`);
        }

        await fetchVault(deviceOwner.ownerAddress);
        setLastTxUrl(relayJson?.explorerUrl || null);
        const netLabel = network === 'mainnet' ? 'Mainnet' : 'Testnet';
        setSuccess(
          `Updated ${params.symbol} SAC limits (daily ${nextDaily.toFixed(2)} ${params.symbol}, per-tx ${nextMaxTx.toFixed(2)} ${params.symbol}) on Stellar ${netLabel} (0 gas fee-bump).`
        );
      } catch (err: any) {
        setError(err?.message || `Could not update ${params.symbol} spending limit.`);
      } finally {
        setUpdatingPolicy(false);
      }
    },
    [network, deviceOwner, passkeyPublicKey, vaultData, silentAutoProvision, fetchVault]
  );

  const executeZkWithdraw = useCallback(
    async (params: {
      tokenContractId: string;
      symbol: string;
      decimals: number;
      recipientAddress: string;
      amountUi: number;
    }) => {
      if (!deviceOwner) return;
      const recipient = params.recipientAddress.trim() || deviceOwner.ownerAddress;
      if (!Number.isFinite(params.amountUi) || params.amountUi <= 0) {
        setError(`Enter a valid ${params.symbol} amount greater than 0.`);
        return;
      }
      setError(null);
      setSuccess(null);
      setLastTxUrl(null);
      setSendingZk(true);
      try {
        let current = vaultData;
        if (!current?.exists || !current.vaultContractId) {
          await silentAutoProvision(deviceOwner);
          current = await fetchVault(deviceOwner.ownerAddress);
        }
        if (!current?.vaultContractId) {
          throw new Error('Stellar vault is still activating. Try again in a moment.');
        }

        const tokenRow = (current.tokens || []).find(
          (t) => t.contractId === params.tokenContractId
        );
        if (tokenRow && !tokenRow.isNative && tokenRow.tokenPolicy && !tokenRow.tokenPolicy.exists) {
          throw new Error(
            `Set a ${params.symbol} spending limit above first before sending ${params.symbol} via zero-fee ZK proof.`
          );
        }

        const scale = 10 ** Math.max(0, Math.min(12, params.decimals));
        const amountBaseUnits = BigInt(Math.max(1, Math.round(params.amountUi * scale)));
        const proof = await proveStellarWithdrawOnDevice({
          ownerAddress: deviceOwner.ownerAddress,
          vaultContractId: current.vaultContractId,
          tokenContractId: params.tokenContractId,
          recipientAddress: recipient,
          amountBaseUnits,
        });

        const res = await fetch(`${BACKEND_URL}/api/stellar/vault/execute-zk-withdraw`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ownerAddress: deviceOwner.ownerAddress,
            tokenContractId: params.tokenContractId,
            recipientAddress: recipient,
            amountBaseUnits: amountBaseUnits.toString(),
            decimals: params.decimals,
            symbol: params.symbol,
            nonceHex: proof.nonceHex,
            proofAHex: proof.proofAHex,
            proofBHex: proof.proofBHex,
            proofCHex: proof.proofCHex,
            network,
          }),
        });
        const json = await res.json();
        if (!res.ok) {
          throw new Error(json?.message || json?.error || `Zero-fee ${params.symbol} ZK transfer rejected`);
        }
        await fetchVault(deviceOwner.ownerAddress);
        setLastTxUrl(json?.explorerUrl || null);
        setSuccess(
          `Sent ${json.amountUi ?? params.amountUi} ${params.symbol} via Soroban native BN254 Groth16 proof (0 gas fee).`
        );
      } catch (err: any) {
        setError(err?.message || `Stellar ${params.symbol} ZK transfer failed.`);
      } finally {
        setSendingZk(false);
      }
    },
    [network, deviceOwner, vaultData, silentAutoProvision, fetchVault]
  );

  const requestTestnetFaucet = useCallback(async () => {
    if (!deviceOwner || network !== 'testnet') return;
    setError(null);
    setSuccess(null);
    setLastTxUrl(null);
    setFundingFaucet(true);
    try {
      const res = await fetch(`${BACKEND_URL}/api/stellar/vault/faucet`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ownerAddress: deviceOwner.ownerAddress, network }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.message || 'Testnet XLM faucet failed.');
      }
      await fetchVault(deviceOwner.ownerAddress);
      setLastTxUrl(json?.explorerUrl || null);
      setSuccess(`Funded +${json.amountXlm ?? 25} Testnet XLM directly into your Stellar ZK Vault.`);
    } catch (err: any) {
      setError(err?.message || 'Testnet XLM faucet failed.');
    } finally {
      setFundingFaucet(false);
    }
  }, [deviceOwner, network, fetchVault]);

  const fallbackBalanceXlm = Number(vaultData?.vault?.nativeBalanceXlm ?? 0);
  const nativeSacFallback = getStellarNativeSacClient(network);
  const usdcSacFallback = getStellarUsdcSacClient(network);
  const tokens: StellarVaultTokenClient[] =
    Array.isArray(vaultData?.tokens) && vaultData.tokens.length > 0
      ? vaultData.tokens
      : [
          {
            contractId: nativeSacFallback,
            symbol: 'XLM',
            name: 'Stellar Lumens (SAC)',
            decimals: 7,
            amount: fallbackBalanceXlm,
            formattedBalance: `${fallbackBalanceXlm.toFixed(4)} XLM`,
            valueUsd: vaultData?.vault?.nativeValueUsd ?? null,
            isNative: true,
          },
          ...(usdcSacFallback
            ? [
                {
                  contractId: usdcSacFallback,
                  symbol: 'USDC',
                  name: 'USD Coin (Stellar SAC)',
                  decimals: 7,
                  amount: 0,
                  formattedBalance: '0.00 USDC',
                  valueUsd: 0,
                },
              ]
            : []),
        ];

  return {
    deviceOwner,
    ownerAddress: deviceOwner?.ownerAddress || null,
    vaultData,
    exists: Boolean(vaultData?.exists),
    programConfigured: vaultData?.programConfigured !== false,
    factoryContractId: vaultData?.factoryContractId || null,
    vaultContractId: vaultData?.vaultContractId || null,
    rpcWarning: vaultData?.rpcWarning || null,
    tokens,
    balanceXlm: fallbackBalanceXlm,
    valueUsd: vaultData?.vault?.nativeValueUsd ?? null,
    dailyCapXlm: Number(vaultData?.vault?.dailyCapXlm ?? 20),
    maxTxXlm: Number(vaultData?.vault?.maxTxXlm ?? 5),
    spentTodayXlm: Number(vaultData?.vault?.spentTodayXlm ?? 0),
    remainingDailyXlm: Number(vaultData?.vault?.remainingDailyXlm ?? 20),
    txCount: Number(vaultData?.vault?.txCount ?? 0),
    paused: Boolean(vaultData?.vault?.paused),
    explorerVaultUrl: vaultData?.explorerVaultUrl || vaultData?.vault?.explorerVaultUrl || null,
    explorerOwnerUrl: vaultData?.vault?.explorerOwnerUrl || null,
    loading: loading || provisioning,
    provisioning,
    updatingPolicy,
    sendingZk,
    fundingFaucet,
    lastTxUrl,
    error,
    success,
    clearMessages: () => {
      setError(null);
      setSuccess(null);
      setLastTxUrl(null);
    },
    refreshStellarVault,
    updateXlmPolicy,
    updateTokenPolicy,
    executeZkWithdraw,
    requestTestnetFaucet,
  };
}
