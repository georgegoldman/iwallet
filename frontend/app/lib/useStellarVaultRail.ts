'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { backendFetch } from './backendFetch';
import {
  getOrCreateDeviceStellarOwnerAsync,
  getOrCreateLocalStellarZkIdentity,
  proveStellarWithdrawOnDevice,
  signStellarTxOnDevice,
  verifyStellarActionWithPasskey,
  type DeviceStellarOwner,
} from './stellarZkClient';
import {
  createSorobanPasskeyCredential,
  deployStellarPasskeyAccountApi,
  executeStellarPasskeyGuardedActionApi,
} from './stellarPasskeyClient';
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
  vaultVersion?: 'v1' | 'v2';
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
  const [passkeyAccountId, setPasskeyAccountId] = useState<string | null>(null);
  const [passkeyCredentialIdHex, setPasskeyCredentialIdHex] = useState<string | null>(null);
  const [passkeyRpId, setPasskeyRpId] = useState<string | null>(null);
  const [enablingPasskey, setEnablingPasskey] = useState(false);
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
        const res = await backendFetch(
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
        const buildRes = await backendFetch(`${BACKEND_URL}/api/stellar/vault/build-init`, {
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
        const relayRes = await backendFetch(`${BACKEND_URL}/api/stellar/vault/relay-fee-bump`, {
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
    let cancelled = false;
    setVaultData(null);
    setError(null);
    setSuccess(null);

    const passkeyStorageKey = `iwallet:stellar:passkey_account:v1:${network}:${userKey.trim().toLowerCase()}`;
    let storedPasskey: {
      passkeyAccountId?: string;
      credentialIdHex?: string;
      rpId?: string;
    } | null = null;
    if (typeof window !== 'undefined') {
      try {
        const raw = window.localStorage.getItem(passkeyStorageKey);
        if (raw) storedPasskey = JSON.parse(raw);
      } catch {
        storedPasskey = null;
      }
    }
    const activePasskeyId =
      storedPasskey?.passkeyAccountId && /^C[A-Z2-7]{55}$/.test(storedPasskey.passkeyAccountId)
        ? storedPasskey.passkeyAccountId
        : null;
    setPasskeyAccountId(activePasskeyId);
    setPasskeyCredentialIdHex(storedPasskey?.credentialIdHex || null);
    setPasskeyRpId(storedPasskey?.rpId || null);

    void getOrCreateDeviceStellarOwnerAsync(userKey).then((owner) => {
      if (cancelled) return;
      setDeviceOwner(owner);

      const effectiveOwner = activePasskeyId || owner.ownerAddress;
      void backendFetch(`${BACKEND_URL}/api/stellar/vault/bind-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ownerAddress: effectiveOwner,
          network,
        }),
      }).catch(() => {});

      void fetchVault(effectiveOwner).then((data) => {
        if (cancelled) return;
        const provKey = `${network}:${effectiveOwner}`;
        if (
          !activePasskeyId &&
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
    });

    return () => {
      cancelled = true;
    };
  }, [enabled, userKey, userKeysKey, network, fetchVault, silentAutoProvision]);

  const activeOwnerAddress = passkeyAccountId || deviceOwner?.ownerAddress || null;

  const refreshStellarVault = useCallback(async () => {
    const targetOwner = passkeyAccountId || deviceOwner?.ownerAddress;
    if (!targetOwner) return;
    setError(null);
    const data = await fetchVault(targetOwner);
    if (
      !passkeyAccountId &&
      deviceOwner &&
      network === 'testnet' &&
      data &&
      data.programConfigured !== false &&
      !data.exists
    ) {
      await silentAutoProvision(deviceOwner);
    }
  }, [passkeyAccountId, deviceOwner, network, fetchVault, silentAutoProvision]);

  /**
   * Deploys an on-chain Soroban CAP-0051 WebAuthn P-256 Passkey Smart-Account (`C...`)
   * with the user's device Ed25519 key as a scoped domain-recovery signer, then creates
   * their Passkey-guarded Stellar Vault (0 gas).
   */
  const enableOnChainPasskeyGuardrail = useCallback(
    async (gmail: string, displayName?: string | null) => {
      if (!deviceOwner) {
        setError('Stellar device recovery key not initialized yet.');
        return;
      }
      setError(null);
      setSuccess(null);
      setLastTxUrl(null);
      setEnablingPasskey(true);
      try {
        const cred = await createSorobanPasskeyCredential(gmail, displayName);
        const deployed = await deployStellarPasskeyAccountApi({
          credentialIdHex: cred.credentialIdHex,
          publicKeySec1Hex: cred.publicKeySec1Hex,
          recoveryEd25519: deviceOwner.ownerAddress,
          network,
        });
        const newPasskeyId = String(deployed.passkeyAccountId);
        const passkeyStorageKey = `iwallet:stellar:passkey_account:v1:${network}:${userKey.trim().toLowerCase()}`;
        if (typeof window !== 'undefined') {
          window.localStorage.setItem(
            passkeyStorageKey,
            JSON.stringify({
              passkeyAccountId: newPasskeyId,
              credentialIdHex: cred.credentialIdHex,
              rpId: cred.rpId,
            })
          );
        }
        setPasskeyAccountId(newPasskeyId);
        setPasskeyCredentialIdHex(cred.credentialIdHex);
        setPasskeyRpId(cred.rpId);

        // Check if Passkey-owned Stellar Vault already exists; if not, deploy it authorized by the P-256 Passkey on-chain!
        const existingVault = await fetchVault(newPasskeyId);
        if (!existingVault?.exists) {
          const localId = await getOrCreateLocalStellarZkIdentity(newPasskeyId);
          const createdVault = await executeStellarPasskeyGuardedActionApi({
            passkeyAccountId: newPasskeyId,
            credentialIdHex: cred.credentialIdHex,
            action: 'create_vault',
            payload: {
              identityHashHex: localId.identityHashHex,
              maxTxXlm: 5,
              dailyCapXlm: 20,
            },
            network,
          });
          if (createdVault?.explorerUrl) setLastTxUrl(createdVault.explorerUrl);
        } else if (deployed?.txExplorerUrl) {
          setLastTxUrl(deployed.txExplorerUrl);
        }

        await backendFetch(`${BACKEND_URL}/api/stellar/vault/bind-session`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ownerAddress: newPasskeyId, network }),
        }).catch(() => {});

        await fetchVault(newPasskeyId);
        setSuccess(
          `✓ On-chain Soroban Passkey Guardrail active (${newPasskeyId.slice(0, 6)}…${newPasskeyId.slice(-4)}). All Stellar limit & pause updates are now verified natively by CAP-0051 secp256r1 on-chain (0 gas).`
        );
      } catch (err: any) {
        setError(err?.message || 'Could not enable on-chain Stellar Passkey Guardrail.');
      } finally {
        setEnablingPasskey(false);
      }
    },
    [deviceOwner, network, userKey, fetchVault]
  );

  /**
   * Registers a fresh WebAuthn P-256 Passkey for the current domain onto the EXISTING
   * Soroban Passkey Smart-Account (`add_passkey`) authorized by the scoped Recovery Ed25519 key —
   * preserving the exact same Stellar Vault & 100% of every XLM/USDC balance across domain changes!
   */
  const rebindStellarPasskeyForCurrentDomain = useCallback(
    async (gmail: string, displayName?: string | null) => {
      if (!passkeyAccountId || !deviceOwner) {
        setError('Activate an on-chain Stellar Passkey Smart-Account first.');
        return;
      }
      setError(null);
      setSuccess(null);
      setLastTxUrl(null);
      setEnablingPasskey(true);
      try {
        const cred = await createSorobanPasskeyCredential(gmail, displayName);
        const added = await executeStellarPasskeyGuardedActionApi({
          passkeyAccountId,
          action: 'add_passkey',
          payload: {
            credentialIdHex: cred.credentialIdHex,
            publicKeySec1Hex: cred.publicKeySec1Hex,
          },
          network,
          recoveryKeypair: deviceOwner.keypair,
        });
        const passkeyStorageKey = `iwallet:stellar:passkey_account:v1:${network}:${userKey.trim().toLowerCase()}`;
        if (typeof window !== 'undefined') {
          window.localStorage.setItem(
            passkeyStorageKey,
            JSON.stringify({
              passkeyAccountId,
              credentialIdHex: cred.credentialIdHex,
              rpId: cred.rpId,
            })
          );
        }
        setPasskeyCredentialIdHex(cred.credentialIdHex);
        setPasskeyRpId(cred.rpId);
        if (added?.explorerUrl) setLastTxUrl(added.explorerUrl);
        setSuccess(
          `✓ Added new-domain Passkey (${cred.rpId}) to your existing Stellar Passkey Account — your Vault & 100% of balances stayed untouched (0 gas).`
        );
      } catch (err: any) {
        setError(err?.message || 'Could not re-bind Stellar Passkey for this domain.');
      } finally {
        setEnablingPasskey(false);
      }
    },
    [passkeyAccountId, deviceOwner, network, userKey]
  );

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

        if (passkeyAccountId) {
          const res = await executeStellarPasskeyGuardedActionApi({
            passkeyAccountId,
            credentialIdHex: passkeyCredentialIdHex,
            action: 'update_vault_policy',
            vaultContractId: current?.vaultContractId,
            payload: {
              maxTxXlm: nextMaxTx,
              dailyCapXlm: nextDaily,
              paused: nextPaused,
            },
            network,
          });
          await fetchVault(passkeyAccountId);
          setLastTxUrl(res?.explorerUrl || null);
          const netLabel = network === 'mainnet' ? 'Mainnet' : 'Testnet';
          setSuccess(
            params.paused !== undefined &&
              params.dailyCapXlm === undefined &&
              params.maxTxXlm === undefined
              ? nextPaused
                ? 'Stellar vault paused on-chain via hardware Passkey (CAP-0051, 0 gas).'
                : 'Stellar vault resumed on-chain via hardware Passkey (CAP-0051, 0 gas).'
              : `Updated XLM limits (daily ${nextDaily.toFixed(2)} XLM, per-tx ${nextMaxTx.toFixed(2)} XLM) on Stellar ${netLabel} via on-chain Passkey (CAP-0051, 0 gas).`
          );
          return;
        }

        if (passkeyPublicKey) {
          await verifyStellarActionWithPasskey({
            passkeyPublicKey,
            challengeMessage: `iWallet Stellar Vault Policy Update: daily=${nextDaily} XLM, perTx=${nextMaxTx} XLM, paused=${nextPaused}, owner=${deviceOwner.ownerAddress}`,
          });
        }

        const buildRes = await backendFetch(`${BACKEND_URL}/api/stellar/vault/build-policy`, {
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
        const relayRes = await backendFetch(`${BACKEND_URL}/api/stellar/vault/relay-fee-bump`, {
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

        if (passkeyAccountId) {
          const res = await executeStellarPasskeyGuardedActionApi({
            passkeyAccountId,
            credentialIdHex: passkeyCredentialIdHex,
            action: 'set_token_policy',
            vaultContractId: current?.vaultContractId,
            payload: {
              tokenContractId: params.tokenContractId,
              decimals: params.decimals,
              maxTxUi: nextMaxTx,
              dailyCapUi: nextDaily,
              paused: nextPaused,
            },
            network,
          });
          await fetchVault(passkeyAccountId);
          setLastTxUrl(res?.explorerUrl || null);
          const netLabel = network === 'mainnet' ? 'Mainnet' : 'Testnet';
          setSuccess(
            `Updated ${params.symbol} SAC limits (daily ${nextDaily.toFixed(2)} ${params.symbol}, per-tx ${nextMaxTx.toFixed(2)} ${params.symbol}) on Stellar ${netLabel} via on-chain Passkey (CAP-0051, 0 gas).`
          );
          return;
        }

        if (passkeyPublicKey) {
          await verifyStellarActionWithPasskey({
            passkeyPublicKey,
            challengeMessage: `iWallet Stellar SAC Policy Update (${params.symbol}): daily=${nextDaily}, perTx=${nextMaxTx}, paused=${nextPaused}, owner=${deviceOwner.ownerAddress}`,
          });
        }

        const buildRes = await backendFetch(`${BACKEND_URL}/api/stellar/vault/build-token-policy`, {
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
        const relayRes = await backendFetch(`${BACKEND_URL}/api/stellar/vault/relay-fee-bump`, {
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
        let recipient = rawRecipient;
        let recipientDisplay =
          rawRecipient.length > 14
            ? `${rawRecipient.slice(0, 6)}…${rawRecipient.slice(-6)}`
            : rawRecipient;
        if (!/^[GC][A-Z2-7]{55}$/.test(rawRecipient)) {
          const resolveRes = await backendFetch(
            `${BACKEND_URL}/api/account/resolve-recipient?q=${encodeURIComponent(rawRecipient)}&chain=stellar&network=${encodeURIComponent(network)}`
          );
          const resolved = await resolveRes.json().catch(() => ({}));
          if (
            !resolveRes.ok ||
            (resolved?.status !== 'resolved' && resolved?.status !== 'raw_address') ||
            !resolved?.targetAddress
          ) {
            throw new Error(
              resolved?.message ||
                resolved?.error ||
                `Could not resolve Stellar recipient "${rawRecipient}".`
            );
          }
          recipient = String(resolved.targetAddress).trim();
          recipientDisplay = String(resolved.displayLabel || recipientDisplay);
        }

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

        const effectiveOwner = passkeyAccountId || deviceOwner.ownerAddress;
        const scale = 10 ** Math.max(0, Math.min(12, params.decimals));
        const amountBaseUnits = BigInt(Math.max(1, Math.round(params.amountUi * scale)));
        const resolvedVaultVersion: 'v1' | 'v2' =
          current.vaultVersion ||
          (current.vault?.version && current.vault.version >= 2 ? 'v2' : network === 'mainnet' ? 'v2' : 'v1');
        const proof = await proveStellarWithdrawOnDevice({
          ownerAddress: effectiveOwner,
          vaultContractId: current.vaultContractId,
          tokenContractId: params.tokenContractId,
          recipientAddress: recipient,
          amountBaseUnits,
          vaultVersion: resolvedVaultVersion,
        });

        const res = await backendFetch(`${BACKEND_URL}/api/stellar/vault/execute-zk-withdraw`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ownerAddress: effectiveOwner,
            tokenContractId: params.tokenContractId,
            recipientAddress: recipient,
            amountBaseUnits: amountBaseUnits.toString(),
            decimals: params.decimals,
            symbol: params.symbol,
            nonceHex: proof.nonceHex,
            ...(proof.validUntil !== null ? { validUntil: proof.validUntil } : {}),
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
        await fetchVault(effectiveOwner);
        setLastTxUrl(json?.explorerUrl || null);
        setSuccess(
          `Sent ${json.amountUi ?? params.amountUi} ${params.symbol} to ${recipientDisplay} via Soroban native BN254 Groth16 proof (0 gas fee).`
        );
      } catch (err: any) {
        setError(err?.message || `Stellar ${params.symbol} ZK transfer failed.`);
      } finally {
        setSendingZk(false);
      }
    },
    [network, passkeyAccountId, deviceOwner, vaultData, silentAutoProvision, fetchVault]
  );

  const requestTestnetFaucet = useCallback(async () => {
    if (!deviceOwner || network !== 'testnet') return;
    setError(null);
    setSuccess(null);
    setLastTxUrl(null);
    setFundingFaucet(true);
    try {
      const res = await backendFetch(`${BACKEND_URL}/api/stellar/vault/faucet`, {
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
    ownerAddress: activeOwnerAddress,
    passkeyAccountId,
    passkeyCredentialIdHex,
    passkeyRpId,
    onChainPasskeyEnabled: Boolean(passkeyAccountId),
    enablingPasskey,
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
    enableOnChainPasskeyGuardrail,
    rebindStellarPasskeyForCurrentDomain,
    updateXlmPolicy,
    updateTokenPolicy,
    executeZkWithdraw,
    requestTestnetFaucet,
  };
}
