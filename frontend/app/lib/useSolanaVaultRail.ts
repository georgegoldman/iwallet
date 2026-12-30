'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { backendFetch } from './backendFetch';
import {
  getOrCreateDeviceSolanaOwner,
  getOrCreateLocalSolanaZkIdentity,
  proveSolanaSplWithdrawOnDevice,
  proveSolanaWithdrawOnDevice,
  signSolanaTxOnDevice,
  verifySolanaActionWithPasskey,
  type DeviceSolanaOwner,
} from './solanaZkClient';

import {
  BACKEND_URL,
  getSolanaUsdcMintClient,
  type SolanaClusterId,
} from '../utils/constants';

export interface SolanaSplPolicyClient {
  exists: boolean;
  policyPda: string;
  mint: string;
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

export interface SolanaVaultTokenClient {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  amount: number;
  formattedBalance: string;
  valueUsd: number | null;
  isNative?: boolean;
  tokenProgramId?: string;
  splPolicy?: SolanaSplPolicyClient | null;
}

export interface SolanaVaultStateClient {
  exists: boolean;
  cluster?: SolanaClusterId;
  programConfigured?: boolean;
  programId?: string | null;
  missingEnvKey?: string | null;
  rpcWarning?: string;
  vaultPda: string;
  treasuryPda: string;
  tokens?: SolanaVaultTokenClient[];
  vault: {
    vaultPda: string;
    treasuryPda: string;
    owner: string;
    identityHashHex: string;
    maxTxSol: number;
    dailyCapSol: number;
    spentTodaySol: number;
    remainingDailySol: number;
    txCount: number;
    paused: boolean;
    treasuryBalanceSol: number;
    treasuryValueUsd: number | null;
    explorerVaultUrl: string;
    explorerTreasuryUrl: string;
  } | null;
}

export interface UseSolanaVaultRailParams {
  userKey: string;
  userKeys: ReadonlyArray<string | null | undefined>;
  passkeyPublicKey?: string | null;
  cluster?: 'devnet' | 'testnet' | 'mainnet-beta';
  enabled?: boolean;
}

/**
 * Isolated Solana ZK Vault hook matching Sui iWallet's zero-wallet, zero-gas, Passkey-native UX.
 * Automatically provisions the user's non-custodial Solana Groth16 Vault PDA silently on Devnet
 * (0 wallet popups, 0 gas fees, keys strictly on-device) and exposes balance + Passkey limit controls.
 */
export function useSolanaVaultRail({
  userKey,
  userKeys,
  passkeyPublicKey = null,
  cluster = 'devnet',
  enabled = true,
}: UseSolanaVaultRailParams) {
  const [deviceOwner, setDeviceOwner] = useState<DeviceSolanaOwner | null>(null);
  const [vaultData, setVaultData] = useState<SolanaVaultStateClient | null>(null);
  const [loading, setLoading] = useState(false);
  const [provisioning, setProvisioning] = useState(false);
  const [updatingPolicy, setUpdatingPolicy] = useState(false);
  const [sendingZk, setSendingZk] = useState(false);
  const [lastTxUrl, setLastTxUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const autoProvisionedRef = useRef<string>('');
  const userKeysKey = userKeys
    .map((k) => String(k || '').trim().toLowerCase())
    .filter(Boolean)
    .join('|');

  const fetchVault = useCallback(
    async (ownerAddress: string): Promise<SolanaVaultStateClient | null> => {
      if (!ownerAddress) return null;
      setLoading(true);
      try {
        const res = await fetch(
          `${BACKEND_URL}/api/solana/vault/${encodeURIComponent(ownerAddress)}?cluster=${encodeURIComponent(cluster)}`,
          { cache: 'no-store' }
        );
        if (!res.ok) return null;
        const json = (await res.json()) as SolanaVaultStateClient;
        setVaultData(json);
        return json;
      } catch {
        return null;
      } finally {
        setLoading(false);
      }
    },
    [cluster]
  );

  const silentAutoProvision = useCallback(
    async (owner: DeviceSolanaOwner) => {
      if (cluster !== 'devnet') return;
      setProvisioning(true);
      try {
        const localId = await getOrCreateLocalSolanaZkIdentity(owner.ownerAddress);
        const buildRes = await fetch(`${BACKEND_URL}/api/solana/vault/build-init`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ownerAddress: owner.ownerAddress,
            identityHashHex: localId.identityHashHex,
            maxTxSol: 0.02,
            dailyCapSol: 0.1,
            initialDepositSol: 0.05,
            sponsored: true,
            cluster,
          }),
        });
        if (!buildRes.ok) return;
        const built = await buildRes.json();
        if (!built?.transactionBase64) return;
        const signedTxBase64 = signSolanaTxOnDevice(owner.keypair, built.transactionBase64);
        const relayRes = await fetch(`${BACKEND_URL}/api/solana/vault/relay-sponsored`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ transactionBase64: signedTxBase64, cluster }),
        });
        if (relayRes.ok) {
          await fetchVault(owner.ownerAddress);
        }
      } catch {
        // Non-fatal: user can still trigger refresh or update limit later
      } finally {
        setProvisioning(false);
      }
    },
    [cluster, fetchVault]
  );

  useEffect(() => {
    if (!enabled || !userKey) return;
    const owner = getOrCreateDeviceSolanaOwner(userKey);
    setDeviceOwner(owner);
    // Clear previous cluster's snapshot immediately so switching Devnet/Testnet/Mainnet never shows stale balances
    setVaultData(null);
    setError(null);
    setSuccess(null);

    // Bind owner address so Chat, Voice & cross-chain @username transfers resolve automatically
    const cleanKeys = userKeysKey ? userKeysKey.split('|') : [userKey];
    void backendFetch(`${BACKEND_URL}/api/solana/vault/bind-session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ownerAddress: owner.ownerAddress,
        userKeys: cleanKeys,
        cluster,
      }),
    }).catch(() => {});

    void fetchVault(owner.ownerAddress).then((data) => {
      const provKey = `${cluster}:${owner.ownerAddress}`;
      if (
        cluster === 'devnet' &&
        data &&
        data.programConfigured !== false &&
        !data.exists &&
        autoProvisionedRef.current !== provKey
      ) {
        autoProvisionedRef.current = provKey;
        void silentAutoProvision(owner);
      }
    });
  }, [enabled, userKey, userKeysKey, cluster, fetchVault, silentAutoProvision]);

  const refreshSolVault = useCallback(async () => {
    if (!deviceOwner) return;
    setError(null);
    const data = await fetchVault(deviceOwner.ownerAddress);
    if (data && data.programConfigured !== false && !data.exists) {
      await silentAutoProvision(deviceOwner);
    }
  }, [deviceOwner, fetchVault, silentAutoProvision]);

  const updateSolPolicy = useCallback(
    async (params: { dailyCapSol?: number; maxTxSol?: number; paused?: boolean }) => {
      if (!deviceOwner) return;
      setError(null);
      setSuccess(null);
      setUpdatingPolicy(true);
      try {
        // Ensure vault exists before updating policy
        let current = vaultData;
        if (!current?.exists) {
          await silentAutoProvision(deviceOwner);
          current = await fetchVault(deviceOwner.ownerAddress);
        }
        const nextDaily = Math.max(
          0.01,
          params.dailyCapSol ?? current?.vault?.dailyCapSol ?? 0.1
        );
        const nextMaxTx = Math.min(
          nextDaily,
          Math.max(0.01, params.maxTxSol ?? current?.vault?.maxTxSol ?? Math.min(nextDaily, 0.25))
        );
        const nextPaused = params.paused ?? Boolean(current?.vault?.paused);

        if (passkeyPublicKey) {
          await verifySolanaActionWithPasskey({
            passkeyPublicKey,
            challengeMessage: `iWallet Solana Vault Policy Update: daily=${nextDaily} SOL, perTx=${nextMaxTx} SOL, paused=${nextPaused}, owner=${deviceOwner.ownerAddress}`,
          });
        }

        const buildRes = await fetch(`${BACKEND_URL}/api/solana/vault/build-policy`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ownerAddress: deviceOwner.ownerAddress,
            maxTxSol: nextMaxTx,
            dailyCapSol: nextDaily,
            paused: nextPaused,
            sponsored: true,
            cluster,
          }),
        });
        const built = await buildRes.json();
        if (!buildRes.ok) {
          throw new Error(built?.message || 'Failed to prepare SOL spending limit update');
        }

        const signedTxBase64 = signSolanaTxOnDevice(deviceOwner.keypair, built.transactionBase64);
        const relayRes = await fetch(`${BACKEND_URL}/api/solana/vault/relay-sponsored`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ transactionBase64: signedTxBase64, cluster }),
        });
        const relayJson = await relayRes.json();
        if (!relayRes.ok) {
          throw new Error(relayJson?.message || 'Failed to confirm SOL spending limit on Solana');
        }

        await fetchVault(deviceOwner.ownerAddress);
        setLastTxUrl(relayJson?.explorerUrl || null);
        const clusterLabel =
          cluster === 'mainnet-beta' ? 'Mainnet' : cluster === 'testnet' ? 'Testnet' : 'Devnet';
        setSuccess(
          params.paused !== undefined && params.dailyCapSol === undefined && params.maxTxSol === undefined
            ? nextPaused
              ? 'Solana vault paused on-chain (0 gas).'
              : 'Solana vault resumed on-chain (0 gas).'
            : `Updated SOL limits (daily ${nextDaily.toFixed(2)} SOL, per-tx ${nextMaxTx.toFixed(2)} SOL) on Solana ${clusterLabel} (0 gas).`
        );
      } catch (err: any) {
        setError(err?.message || 'Could not update SOL spending limit.');
      } finally {
        setUpdatingPolicy(false);
      }
    },
    [cluster, deviceOwner, passkeyPublicKey, vaultData, silentAutoProvision, fetchVault]
  );

  const resolveSolanaRecipientInput = useCallback(
    async (rawInput: string): Promise<{ address: string; displayLabel: string }> => {
      const clean = rawInput.trim();
      const short = clean.length > 14 ? `${clean.slice(0, 6)}…${clean.slice(-6)}` : clean;
      // Valid Solana base58 pubkeys are 32-44 base58 chars with no @ / . / 0x prefix
      if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(clean) && !clean.startsWith('0x')) {
        return { address: clean, displayLabel: short };
      }
      const res = await backendFetch(
        `${BACKEND_URL}/api/account/resolve-recipient?q=${encodeURIComponent(clean)}&chain=solana&network=${encodeURIComponent(cluster)}`
      );
      const json = await res.json().catch(() => ({}));
      if (
        !res.ok ||
        (json?.status !== 'resolved' && json?.status !== 'raw_address') ||
        !json?.targetAddress
      ) {
        throw new Error(
          json?.message || json?.error || `Could not resolve Solana recipient "${clean}".`
        );
      }
      return {
        address: String(json.targetAddress).trim(),
        displayLabel: String(json.displayLabel || short),
      };
    },
    [cluster]
  );

  const executeZkWithdraw = useCallback(
    async (recipientAddress: string, amountSol: number) => {
      if (!deviceOwner) return;
      const rawRecipient = recipientAddress.trim() || deviceOwner.ownerAddress;
      if (!Number.isFinite(amountSol) || amountSol <= 0) {
        setError('Enter a valid SOL amount greater than 0.');
        return;
      }
      setError(null);
      setSuccess(null);
      setLastTxUrl(null);
      setSendingZk(true);
      try {
        const resolved = await resolveSolanaRecipientInput(rawRecipient);
        const recipient = resolved.address;
        // Always look up live on-chain SOL balance immediately before proving & submitting.
        let current = await fetchVault(deviceOwner.ownerAddress);
        if (!current?.exists || !current.vaultPda) {
          await silentAutoProvision(deviceOwner);
          current = await fetchVault(deviceOwner.ownerAddress);
        }
        if (!current?.vaultPda || !current.vault) {
          throw new Error('Solana vault is still activating. Try again in a moment.');
        }
        const liveSol = Number(current.vault.treasuryBalanceSol ?? 0);
        if (liveSol + 1e-9 < amountSol) {
          throw new Error(
            `Insufficient live on-chain SOL balance: Solana ZK Vault holds ${liveSol.toFixed(4)} SOL, which is less than ${amountSol} SOL.`
          );
        }
        const amountLamports = BigInt(Math.max(1, Math.round(amountSol * 1_000_000_000)));
        const proof = await proveSolanaWithdrawOnDevice({
          ownerAddress: deviceOwner.ownerAddress,
          vaultPda: current.vaultPda,
          recipient,
          amountLamports,
        });
        const res = await backendFetch(`${BACKEND_URL}/api/solana/vault/execute-zk-withdraw`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ownerAddress: deviceOwner.ownerAddress,
            recipientAddress: recipient,
            amountLamports: amountLamports.toString(),
            nonceHex: proof.nonceHex,
            proofAHex: proof.proofAHex,
            proofBHex: proof.proofBHex,
            proofCHex: proof.proofCHex,
            cluster,
          }),
        });
        const json = await res.json();
        if (!res.ok) {
          throw new Error(json?.message || json?.error || 'Zero-fee Solana ZK transfer rejected');
        }
        await fetchVault(deviceOwner.ownerAddress);
        setLastTxUrl(json?.explorerUrl || null);
        setSuccess(
          `Sent ${json.amountSol ?? amountSol} SOL to ${resolved.displayLabel} via on-chain Groth16 proof (0 gas fee).`
        );
      } catch (err: any) {
        setError(err?.message || 'Solana ZK transfer failed.');
      } finally {
        setSendingZk(false);
      }
    },
    [cluster, deviceOwner, vaultData, silentAutoProvision, fetchVault, resolveSolanaRecipientInput]
  );

  const updateSplPolicy = useCallback(
    async (params: {
      mintAddress: string;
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
          await verifySolanaActionWithPasskey({
            passkeyPublicKey,
            challengeMessage: `iWallet Solana SPL Policy Update (${params.symbol}): daily=${nextDaily}, perTx=${nextMaxTx}, paused=${nextPaused}, owner=${deviceOwner.ownerAddress}`,
          });
        }

        const buildRes = await fetch(`${BACKEND_URL}/api/solana/vault/build-spl-policy`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ownerAddress: deviceOwner.ownerAddress,
            mintAddress: params.mintAddress,
            decimals: params.decimals,
            maxTxUi: nextMaxTx,
            dailyCapUi: nextDaily,
            paused: nextPaused,
            sponsored: true,
            cluster,
          }),
        });
        const built = await buildRes.json();
        if (!buildRes.ok) {
          throw new Error(built?.message || `Failed to prepare ${params.symbol} spending limit update`);
        }

        const signedTxBase64 = signSolanaTxOnDevice(deviceOwner.keypair, built.transactionBase64);
        const relayRes = await fetch(`${BACKEND_URL}/api/solana/vault/relay-sponsored`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ transactionBase64: signedTxBase64, cluster }),
        });
        const relayJson = await relayRes.json();
        if (!relayRes.ok) {
          throw new Error(relayJson?.message || `Failed to confirm ${params.symbol} limit on Solana`);
        }

        await fetchVault(deviceOwner.ownerAddress);
        setLastTxUrl(relayJson?.explorerUrl || null);
        const clusterLabel =
          cluster === 'mainnet-beta' ? 'Mainnet' : cluster === 'testnet' ? 'Testnet' : 'Devnet';
        setSuccess(
          `Updated ${params.symbol} SPL limits (daily ${nextDaily.toFixed(2)} ${params.symbol}, per-tx ${nextMaxTx.toFixed(2)} ${params.symbol}) on Solana ${clusterLabel} (0 gas).`
        );
      } catch (err: any) {
        setError(err?.message || `Could not update ${params.symbol} spending limit.`);
      } finally {
        setUpdatingPolicy(false);
      }
    },
    [cluster, deviceOwner, passkeyPublicKey, vaultData, silentAutoProvision, fetchVault]
  );

  const executeZkWithdrawSpl = useCallback(
    async (params: {
      mintAddress: string;
      symbol: string;
      decimals: number;
      tokenProgramId?: string;
      recipientAddress: string;
      amountUi: number;
    }) => {
      if (!deviceOwner) return;
      const rawRecipient = params.recipientAddress.trim() || deviceOwner.ownerAddress;
      if (!Number.isFinite(params.amountUi) || params.amountUi <= 0) {
        setError(`Enter a valid ${params.symbol} amount greater than 0.`);
        return;
      }
      setError(null);
      setSuccess(null);
      setLastTxUrl(null);
      setSendingZk(true);
      try {
        const resolved = await resolveSolanaRecipientInput(rawRecipient);
        const recipient = resolved.address;
        // Always look up live on-chain SPL token balance immediately before proving & submitting.
        let current = await fetchVault(deviceOwner.ownerAddress);
        if (!current?.exists || !current.vaultPda) {
          await silentAutoProvision(deviceOwner);
          current = await fetchVault(deviceOwner.ownerAddress);
        }
        if (!current?.vaultPda) {
          throw new Error('Solana vault is still activating. Try again in a moment.');
        }

        const tokenRow = (current.tokens || []).find((t) => t.mint === params.mintAddress);
        const liveSpl = Number(tokenRow?.amount ?? 0);
        if (liveSpl + 1e-7 < params.amountUi) {
          throw new Error(
            `Insufficient live on-chain ${params.symbol} balance: Solana ZK Vault holds ${liveSpl.toFixed(4)} ${params.symbol}, which is less than ${params.amountUi} ${params.symbol}.`
          );
        }
        if (tokenRow && tokenRow.splPolicy && !tokenRow.splPolicy.exists) {
          throw new Error(
            `Set a ${params.symbol} spending limit above first before sending ${params.symbol} via zero-fee ZK proof.`
          );
        }

        const scale = 10 ** Math.max(0, Math.min(12, params.decimals));
        const amountBaseUnits = BigInt(Math.max(1, Math.round(params.amountUi * scale)));
        const proof = await proveSolanaSplWithdrawOnDevice({
          ownerAddress: deviceOwner.ownerAddress,
          vaultPda: current.vaultPda,
          mintAddress: params.mintAddress,
          recipientAddress: recipient,
          amountBaseUnits,
          tokenProgramId: params.tokenProgramId,
        });

        const res = await backendFetch(`${BACKEND_URL}/api/solana/vault/execute-zk-withdraw-spl`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ownerAddress: deviceOwner.ownerAddress,
            mintAddress: params.mintAddress,
            recipientAddress: recipient,
            amountBaseUnits: amountBaseUnits.toString(),
            decimals: params.decimals,
            nonceHex: proof.nonceHex,
            proofAHex: proof.proofAHex,
            proofBHex: proof.proofBHex,
            proofCHex: proof.proofCHex,
            cluster,
          }),
        });
        const json = await res.json();
        if (!res.ok) {
          throw new Error(json?.message || json?.error || `Zero-fee ${params.symbol} ZK transfer rejected`);
        }
        await fetchVault(deviceOwner.ownerAddress);
        setLastTxUrl(json?.explorerUrl || null);
        setSuccess(
          `Sent ${json.amountUi ?? params.amountUi} ${params.symbol} to ${resolved.displayLabel} via on-chain SPL Groth16 proof (0 gas fee).`
        );
      } catch (err: any) {
        setError(err?.message || `Solana ${params.symbol} ZK transfer failed.`);
      } finally {
        setSendingZk(false);
      }
    },
    [cluster, deviceOwner, vaultData, silentAutoProvision, fetchVault, resolveSolanaRecipientInput]
  );

  const fallbackBalanceSol = Number(vaultData?.vault?.treasuryBalanceSol ?? 0);
  const tokens: SolanaVaultTokenClient[] =
    Array.isArray(vaultData?.tokens) && vaultData.tokens.length > 0
      ? vaultData.tokens
      : [
          {
            mint: 'So11111111111111111111111111111111111111112',
            symbol: 'SOL',
            name: 'Solana Native',
            decimals: 9,
            amount: fallbackBalanceSol,
            formattedBalance: `${fallbackBalanceSol.toFixed(4)} SOL`,
            valueUsd: vaultData?.vault?.treasuryValueUsd ?? null,
            isNative: true,
          },
          {
            mint: getSolanaUsdcMintClient(cluster),
            symbol: 'USDC',
            name: 'USD Coin (SPL)',
            decimals: 6,
            amount: 0,
            formattedBalance: '0.00 USDC',
            valueUsd: 0,
          },
        ];

  return {
    deviceOwner,
    ownerAddress: deviceOwner?.ownerAddress || null,
    vaultData,
    exists: Boolean(vaultData?.exists),
    programConfigured: vaultData?.programConfigured !== false,
    programId: vaultData?.programId || null,
    missingEnvKey: vaultData?.missingEnvKey || null,
    rpcWarning: vaultData?.rpcWarning || null,
    treasuryPda: vaultData?.treasuryPda || null,
    tokens,
    balanceSol: fallbackBalanceSol,
    valueUsd: vaultData?.vault?.treasuryValueUsd ?? null,
    dailyCapSol: Number(vaultData?.vault?.dailyCapSol ?? 0.1),
    maxTxSol: Number(vaultData?.vault?.maxTxSol ?? 0.02),
    spentTodaySol: Number(vaultData?.vault?.spentTodaySol ?? 0),
    remainingDailySol: Number(vaultData?.vault?.remainingDailySol ?? 0.1),
    txCount: Number(vaultData?.vault?.txCount ?? 0),
    paused: Boolean(vaultData?.vault?.paused),
    explorerVaultUrl: vaultData?.vault?.explorerVaultUrl || null,
    explorerTreasuryUrl: vaultData?.vault?.explorerTreasuryUrl || null,
    loading: loading || provisioning,
    provisioning,
    updatingPolicy,
    sendingZk,
    lastTxUrl,
    error,
    success,
    clearMessages: () => {
      setError(null);
      setSuccess(null);
      setLastTxUrl(null);
    },
    refreshSolVault,
    updateSolPolicy,
    updateSplPolicy,
    executeZkWithdraw,
    executeZkWithdrawSpl,
  };
}
