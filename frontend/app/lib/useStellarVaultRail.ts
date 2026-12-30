'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { backendFetch } from './backendFetch';
import {
  findDeviceStellarOwnerByAddress,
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
  vaultAmount?: number;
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
  userGmail?: string | null;
  userDisplayName?: string | null;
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
  userGmail = null,
  userDisplayName = null,
  passkeyPublicKey = null,
  network = 'testnet',
  enabled = true,
}: UseStellarVaultRailParams) {
  const [deviceOwner, setDeviceOwner] = useState<DeviceStellarOwner | null>(null);
  const [canonicalOwnerAddress, setCanonicalOwnerAddress] = useState<string | null>(null);
  const [needsKeyImport, setNeedsKeyImport] = useState(false);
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
  const [reloadSeq, setReloadSeq] = useState(0);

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
    setCanonicalOwnerAddress(null);
    setDeviceOwner(null);
    setNeedsKeyImport(false);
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

    void getOrCreateDeviceStellarOwnerAsync(userKey).then(async (owner) => {
      if (cancelled) return;
      let resolvedDeviceOwner = owner;
      setDeviceOwner(resolvedDeviceOwner);

      const localOwner = activePasskeyId || resolvedDeviceOwner.ownerAddress;
      let effectiveOwner = localOwner;
      let preservedExisting = false;
      try {
        const bindRes = await backendFetch(`${BACKEND_URL}/api/stellar/vault/bind-session`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ownerAddress: localOwner,
            deviceOwnerAddress: resolvedDeviceOwner.ownerAddress,
            network,
          }),
        });
        if (bindRes.ok) {
          const bindJson = await bindRes.json().catch(() => null);
          if (bindJson?.preservedExistingBinding && typeof bindJson?.ownerAddress === 'string') {
            effectiveOwner = bindJson.ownerAddress;
            // If canonical bound owner is a CAP-0051 Passkey Smart-Account (`C...`), hydrate it natively
            // (WebAuthn Passkeys sync across devices/origins — no Classic G... backup import needed).
            if (/^C[A-Z2-7]{55}$/.test(effectiveOwner)) {
              if (!cancelled) {
                setPasskeyAccountId(effectiveOwner);
                preservedExisting = false;
              }
            } else {
              preservedExisting = effectiveOwner !== resolvedDeviceOwner.ownerAddress;
              // Before marking key-import required, scan all local IndexedDB slots in case this browser
              // already holds the bound keypair under an earlier userKey namespace.
              if (preservedExisting && /^G[A-Z2-7]{55}$/.test(effectiveOwner)) {
                const recovered = await findDeviceStellarOwnerByAddress(effectiveOwner, userKey).catch(
                  () => null
                );
                if (recovered && !cancelled) {
                  resolvedDeviceOwner = recovered;
                  setDeviceOwner(recovered);
                  preservedExisting = false;
                }
              }
            }
          }
        }
      } catch {
        // Non-fatal; continue inspecting local owner
      }

      if (cancelled) return;
      setCanonicalOwnerAddress(effectiveOwner);
      if (effectiveOwner.startsWith('G')) {
        setPasskeyAccountId(null);
        setPasskeyCredentialIdHex(null);
        setPasskeyRpId(null);
      }
      setNeedsKeyImport(preservedExisting);

      void fetchVault(effectiveOwner).then((data) => {
        if (cancelled) return;
        const provKey = `${network}:${effectiveOwner}`;
        if (
          !preservedExisting &&
          !activePasskeyId &&
          network === 'testnet' &&
          data &&
          data.programConfigured !== false &&
          !data.exists &&
          autoProvisionedRef.current !== provKey
        ) {
          autoProvisionedRef.current = provKey;
          void silentAutoProvision(resolvedDeviceOwner);
        }
      });
    });

    return () => {
      cancelled = true;
    };
  }, [enabled, userKey, userKeysKey, network, reloadSeq, fetchVault, silentAutoProvision]);

  const activeOwnerAddress =
    canonicalOwnerAddress || passkeyAccountId || deviceOwner?.ownerAddress || null;

  const rebindToLocalDeviceKey = useCallback(async () => {
    if (!deviceOwner) return;
    setError(null);
    setSuccess(null);
    setLoading(true);
    try {
      const res = await backendFetch(`${BACKEND_URL}/api/stellar/vault/bind-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ownerAddress: deviceOwner.ownerAddress,
          deviceOwnerAddress: deviceOwner.ownerAddress,
          network,
          forceReplace: true,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok) {
        throw new Error(json?.message || json?.error || 'Could not rebind Stellar wallet.');
      }
      setCanonicalOwnerAddress(deviceOwner.ownerAddress);
      setPasskeyAccountId(null);
      setPasskeyCredentialIdHex(null);
      setPasskeyRpId(null);
      setVaultData(null);
      setNeedsKeyImport(false);
      await fetchVault(deviceOwner.ownerAddress);
      setSuccess(
        `Switched your Stellar binding to this browser's key (${deviceOwner.ownerAddress.slice(0, 6)}…${deviceOwner.ownerAddress.slice(-6)}).`
      );
    } catch (err: any) {
      setError(err?.message || 'Could not switch Stellar binding to this browser.');
    } finally {
      setLoading(false);
    }
  }, [deviceOwner, network, fetchVault]);

  const refreshStellarVault = useCallback(async () => {
    const targetOwner = canonicalOwnerAddress || passkeyAccountId || deviceOwner?.ownerAddress;
    if (!targetOwner) return;
    setError(null);
    const data = await fetchVault(targetOwner);
    if (
      !needsKeyImport &&
      !passkeyAccountId &&
      deviceOwner &&
      network === 'testnet' &&
      data &&
      data.programConfigured !== false &&
      !data.exists
    ) {
      await silentAutoProvision(deviceOwner);
    }
  }, [canonicalOwnerAddress, needsKeyImport, passkeyAccountId, deviceOwner, network, fetchVault, silentAutoProvision]);

  /**
   * Deploys an on-chain Soroban CAP-0051 WebAuthn P-256 Passkey Smart-Account (`C...`)
   * with the user's device Ed25519 key as a scoped domain-recovery signer, then creates
   * their Passkey-guarded Stellar Vault (0 gas).
   */
  const enableOnChainPasskeyGuardrail = useCallback(
    async (
      gmail: string,
      displayName?: string | null,
      opts?: { maxTxXlm?: number; dailyCapXlm?: number; forceBind?: boolean }
    ): Promise<{ passkeyAccountId: string; credentialIdHex: string } | null> => {
      if (!deviceOwner) {
        setError('Stellar device recovery key not initialized yet.');
        return null;
      }
      setError(null);
      setSuccess(null);
      setLastTxUrl(null);
      setEnablingPasskey(true);
      try {
        const initDaily = Math.max(0.1, opts?.dailyCapXlm ?? 20, opts?.maxTxXlm ?? 0);
        const initMaxTx = Math.min(initDaily, Math.max(0.1, opts?.maxTxXlm ?? 5));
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
        setCanonicalOwnerAddress(newPasskeyId);
        setNeedsKeyImport(false);

        // Check if Passkey-owned Stellar Vault already exists; if not, deploy it authorized by the P-256 Passkey on-chain (0 XLM, 0 gas)!
        const existingVault = await fetchVault(newPasskeyId);
        if (!existingVault?.exists) {
          const localId = await getOrCreateLocalStellarZkIdentity(newPasskeyId);
          const createdVault = await executeStellarPasskeyGuardedActionApi({
            passkeyAccountId: newPasskeyId,
            credentialIdHex: cred.credentialIdHex,
            action: 'create_vault',
            payload: {
              identityHashHex: localId.identityHashHex,
              maxTxXlm: initMaxTx,
              dailyCapXlm: initDaily,
            },
            network,
          });
          if (createdVault?.explorerUrl) setLastTxUrl(createdVault.explorerUrl);
        } else if (opts?.maxTxXlm !== undefined || opts?.dailyCapXlm !== undefined) {
          const updated = await executeStellarPasskeyGuardedActionApi({
            passkeyAccountId: newPasskeyId,
            credentialIdHex: cred.credentialIdHex,
            action: 'update_vault_policy',
            vaultContractId: existingVault.vaultContractId,
            payload: {
              maxTxXlm: initMaxTx,
              dailyCapXlm: initDaily,
              paused: Boolean(existingVault.vault?.paused),
            },
            network,
          });
          if (updated?.explorerUrl) setLastTxUrl(updated.explorerUrl);
        } else if (deployed?.txExplorerUrl) {
          setLastTxUrl(deployed.txExplorerUrl);
        }

        await backendFetch(`${BACKEND_URL}/api/stellar/vault/bind-session`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ownerAddress: newPasskeyId,
            deviceOwnerAddress: deviceOwner.ownerAddress,
            network,
            forceReplace: Boolean(opts?.forceBind ?? true),
          }),
        }).catch(() => {});

        await fetchVault(newPasskeyId);
        const netLabel = network === 'mainnet' ? 'Mainnet' : 'Testnet';
        setSuccess(
          opts?.maxTxXlm !== undefined || opts?.dailyCapXlm !== undefined
            ? `✓ Activated Passkey-owned Stellar ${netLabel} ZK Vault (daily ${initDaily.toFixed(2)} XLM, per-tx ${initMaxTx.toFixed(2)} XLM · 0 XLM reserve · 0 gas).`
            : `✓ On-chain Soroban Passkey Guardrail active (${newPasskeyId.slice(0, 6)}…${newPasskeyId.slice(-4)}). All Stellar limit, pause & override actions are verified natively by CAP-0051 secp256r1 on-chain (0 XLM reserve · 0 gas).`
        );
        return { passkeyAccountId: newPasskeyId, credentialIdHex: cred.credentialIdHex };
      } catch (err: any) {
        setError(err?.message || 'Could not enable on-chain Stellar Passkey Guardrail.');
        return null;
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

  const assertLocalStellarKeyMatchesCanonical = useCallback(() => {
    if (
      !passkeyAccountId &&
      deviceOwner &&
      canonicalOwnerAddress &&
      canonicalOwnerAddress !== deviceOwner.ownerAddress
    ) {
      const shortBound = `${canonicalOwnerAddress.slice(0, 6)}…${canonicalOwnerAddress.slice(-6)}`;
      const shortLocal = `${deviceOwner.ownerAddress.slice(0, 6)}…${deviceOwner.ownerAddress.slice(-6)}`;
      throw new Error(
        `Your funded Stellar account (${shortBound}) was created on another browser or domain (this browser holds ${shortLocal}). Export your encrypted Stellar backup on that browser/domain and import it in the "Stellar Signing Key Backup & Sync" card below first.`
      );
    }
  }, [passkeyAccountId, deviceOwner, canonicalOwnerAddress]);

  const initVaultWithLimits = useCallback(
    async (
      owner: DeviceStellarOwner,
      opts: { maxTxXlm: number; dailyCapXlm: number; fundStarterDeposit?: boolean }
    ): Promise<{ explorerUrl: string | null }> => {
      const localId = await getOrCreateLocalStellarZkIdentity(owner.ownerAddress);
      const buildRes = await backendFetch(`${BACKEND_URL}/api/stellar/vault/build-init`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ownerAddress: owner.ownerAddress,
          identityHashHex: localId.identityHashHex,
          maxTxXlm: opts.maxTxXlm,
          dailyCapXlm: opts.dailyCapXlm,
          network,
        }),
      });
      const built = await buildRes.json().catch(() => ({}));
      if (!buildRes.ok || !built?.transactionXdr) {
        throw new Error(
          built?.message ||
            built?.error ||
            `Could not initialize Stellar ${network === 'mainnet' ? 'Mainnet' : 'Testnet'} ZK Vault.`
        );
      }
      const passphrase =
        built.networkPassphrase || getStellarNetworkPassphraseClient(network);
      const signedXdr = signStellarTxOnDevice(owner.keypair, built.transactionXdr, passphrase);
      const relayRes = await backendFetch(`${BACKEND_URL}/api/stellar/vault/relay-fee-bump`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          signedTransactionXdr: signedXdr,
          fundStarterDeposit: Boolean(opts.fundStarterDeposit),
          network,
        }),
      });
      const relayJson = await relayRes.json().catch(() => ({}));
      if (!relayRes.ok || !relayJson?.ok) {
        throw new Error(
          relayJson?.message ||
            relayJson?.error ||
            'Stellar ZK Vault activation failed via 0-gas fee-bump.'
        );
      }

      // If relayer advanced 1.05 XLM to bootstrap G... against a pre-funded Mainnet vault, reimburse from C_vault
      const adv = built?.activationAdvance;
      const deployedVaultId = String(built?.vaultContractId || '').trim();
      const nativeSac = getStellarNativeSacClient(network);
      if (adv?.relayerAddress && adv?.amountBaseUnits && deployedVaultId && nativeSac) {
        await new Promise((r) => setTimeout(r, 1_500));
        const advProof = await proveStellarWithdrawOnDevice({
          ownerAddress: owner.ownerAddress,
          vaultContractId: deployedVaultId,
          tokenContractId: nativeSac,
          recipientAddress: String(adv.relayerAddress),
          amountBaseUnits: BigInt(String(adv.amountBaseUnits)),
          vaultVersion: 'v2',
        });
        const advRes = await backendFetch(`${BACKEND_URL}/api/stellar/vault/execute-zk-withdraw`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ownerAddress: owner.ownerAddress,
            tokenContractId: nativeSac,
            recipientAddress: String(adv.relayerAddress),
            amountBaseUnits: String(adv.amountBaseUnits),
            decimals: 7,
            symbol: 'XLM',
            nonceHex: advProof.nonceHex,
            ...(advProof.validUntil !== null ? { validUntil: advProof.validUntil } : {}),
            proofAHex: advProof.proofAHex,
            proofBHex: advProof.proofBHex,
            proofCHex: advProof.proofCHex,
            network,
          }),
        });
        const advJson = await advRes.json().catch(() => ({}));
        if (!advRes.ok || !advJson?.ok) {
          throw new Error(
            advJson?.message ||
              advJson?.error ||
              'Vault deployed, but automatic 1.05 XLM Stellar base reserve settlement failed.'
          );
        }
      }

      return { explorerUrl: relayJson?.explorerUrl || null };
    },
    [network]
  );

  const updateXlmPolicy = useCallback(
    async (params: { dailyCapXlm?: number; maxTxXlm?: number; paused?: boolean }) => {
      if (!deviceOwner) return;
      setError(null);
      setSuccess(null);
      setLastTxUrl(null);
      setUpdatingPolicy(true);
      try {
        assertLocalStellarKeyMatchesCanonical();

        const rawDaily = params.dailyCapXlm ?? vaultData?.vault?.dailyCapXlm ?? 20;
        const rawMaxTx = params.maxTxXlm ?? vaultData?.vault?.maxTxXlm ?? Math.min(rawDaily, 5);
        const nextDaily = Math.max(0.1, rawDaily, params.maxTxXlm ?? 0);
        const nextMaxTx = Math.min(nextDaily, Math.max(0.1, rawMaxTx));
        const nextPaused = params.paused ?? Boolean(vaultData?.vault?.paused);

        let current = vaultData;
        const currentNativeBal = Number(
          current?.tokens?.find((t) => t.isNative)?.amount ?? current?.vault?.nativeBalanceXlm ?? 0
        );
        if (!current?.exists && !passkeyAccountId) {
          // On Stellar Mainnet, when the Classic G... account has no pre-funded balance, activate
          // directly via CAP-0051 Passkey Smart-Account (`C...`) — 0 XLM base reserve, 0 gas,
          // matching Sui's Passkey Owner -> AI ZK Vault model!
          if (network === 'mainnet' && currentNativeBal < 1.5 && (userGmail || userKey)) {
            await enableOnChainPasskeyGuardrail(userGmail || userKey, userDisplayName, {
              maxTxXlm: nextMaxTx,
              dailyCapXlm: nextDaily,
              forceBind: true,
            });
            return;
          }
          if (passkeyPublicKey) {
            await verifyStellarActionWithPasskey({
              passkeyPublicKey,
              challengeMessage: `iWallet Stellar Vault Activation & Policy: daily=${nextDaily} XLM, perTx=${nextMaxTx} XLM, owner=${deviceOwner.ownerAddress}`,
            });
          }
          const initRes = await initVaultWithLimits(deviceOwner, {
            maxTxXlm: nextMaxTx,
            dailyCapXlm: nextDaily,
            fundStarterDeposit: network === 'testnet',
          });
          await fetchVault(deviceOwner.ownerAddress);
          setLastTxUrl(initRes.explorerUrl);
          const netLabel = network === 'mainnet' ? 'Mainnet' : 'Testnet';
          setSuccess(
            `Activated your Stellar ${netLabel} ZK Vault with limits (daily ${nextDaily.toFixed(2)} XLM, per-tx ${nextMaxTx.toFixed(2)} XLM · 0 gas).`
          );
          return;
        }

        if (passkeyAccountId) {
          if (!current?.exists) {
            const localId = await getOrCreateLocalStellarZkIdentity(passkeyAccountId);
            const created = await executeStellarPasskeyGuardedActionApi({
              passkeyAccountId,
              credentialIdHex: passkeyCredentialIdHex,
              action: 'create_vault',
              payload: {
                identityHashHex: localId.identityHashHex,
                maxTxXlm: nextMaxTx,
                dailyCapXlm: nextDaily,
              },
              network,
            });
            await fetchVault(passkeyAccountId);
            setLastTxUrl(created?.explorerUrl || null);
            const netLabel = network === 'mainnet' ? 'Mainnet' : 'Testnet';
            setSuccess(
              `Activated your Passkey-owned Stellar ${netLabel} ZK Vault (daily ${nextDaily.toFixed(2)} XLM, per-tx ${nextMaxTx.toFixed(2)} XLM · 0 gas).`
            );
            return;
          }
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
    [
      network,
      deviceOwner,
      userKey,
      userGmail,
      userDisplayName,
      passkeyAccountId,
      passkeyCredentialIdHex,
      passkeyPublicKey,
      vaultData,
      assertLocalStellarKeyMatchesCanonical,
      enableOnChainPasskeyGuardrail,
      initVaultWithLimits,
      fetchVault,
    ]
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
        assertLocalStellarKeyMatchesCanonical();
        let current = vaultData;
        let activePkId = passkeyAccountId;
        let activePkCredId = passkeyCredentialIdHex;
        const currentNativeBal = Number(
          current?.tokens?.find((t) => t.isNative)?.amount ?? current?.vault?.nativeBalanceXlm ?? 0
        );
        if (!current?.exists && !activePkId) {
          if (network === 'mainnet' && currentNativeBal < 1.5 && (userGmail || userKey)) {
            const pk = await enableOnChainPasskeyGuardrail(userGmail || userKey, userDisplayName, {
              maxTxXlm: 10,
              dailyCapXlm: 50,
              forceBind: true,
            });
            if (!pk) return;
            activePkId = pk.passkeyAccountId;
            activePkCredId = pk.credentialIdHex;
            current = await fetchVault(activePkId);
          } else {
            await initVaultWithLimits(deviceOwner, {
              maxTxXlm: 10,
              dailyCapXlm: 50,
              fundStarterDeposit: network === 'testnet',
            });
            current = await fetchVault(deviceOwner.ownerAddress);
          }
        }
        const nextDaily = Math.max(0.01, params.dailyCapUi, params.maxTxUi);
        const nextMaxTx = Math.min(nextDaily, Math.max(0.01, params.maxTxUi));
        const nextPaused = Boolean(params.paused);

        if (activePkId) {
          if (!current?.exists) {
            const localId = await getOrCreateLocalStellarZkIdentity(activePkId);
            await executeStellarPasskeyGuardedActionApi({
              passkeyAccountId: activePkId,
              credentialIdHex: activePkCredId,
              action: 'create_vault',
              payload: {
                identityHashHex: localId.identityHashHex,
                maxTxXlm: 10,
                dailyCapXlm: 50,
              },
              network,
            });
            current = await fetchVault(activePkId);
          }
          const res = await executeStellarPasskeyGuardedActionApi({
            passkeyAccountId: activePkId,
            credentialIdHex: activePkCredId,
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
          await fetchVault(activePkId);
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
    [
      network,
      deviceOwner,
      userKey,
      userGmail,
      userDisplayName,
      passkeyAccountId,
      passkeyCredentialIdHex,
      passkeyPublicKey,
      vaultData,
      assertLocalStellarKeyMatchesCanonical,
      enableOnChainPasskeyGuardrail,
      initVaultWithLimits,
      fetchVault,
    ]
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
        assertLocalStellarKeyMatchesCanonical();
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

        const effectiveOwner = passkeyAccountId || deviceOwner.ownerAddress;
        // Always perform a fresh on-chain lookup of the asset balance before proving & submitting.
        let current = await fetchVault(effectiveOwner);
        if (!current?.exists || !current.vaultContractId) {
          await silentAutoProvision(deviceOwner);
          current = await fetchVault(effectiveOwner);
        }
        if (!current?.vaultContractId) {
          throw new Error('Stellar vault is still activating. Try again in a moment.');
        }

        const tokenRow = (current.tokens || []).find(
          (t) => t.contractId === params.tokenContractId
        );
        const liveVaultBal = Number(
          (tokenRow as { vaultAmount?: number; amount?: number } | undefined)?.vaultAmount ??
            tokenRow?.amount ??
            0
        );
        if (liveVaultBal + 1e-7 < params.amountUi) {
          throw new Error(
            `Insufficient on-chain Stellar ZK Vault ${params.symbol} balance: vault holds ${liveVaultBal.toFixed(4)} ${params.symbol}, which is less than ${params.amountUi} ${params.symbol}.`
          );
        }
        if (tokenRow && !tokenRow.isNative && tokenRow.tokenPolicy && !tokenRow.tokenPolicy.exists) {
          throw new Error(
            `Set a ${params.symbol} spending limit above first before sending ${params.symbol} via zero-fee ZK proof.`
          );
        }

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
    [
      network,
      passkeyAccountId,
      deviceOwner,
      assertLocalStellarKeyMatchesCanonical,
      silentAutoProvision,
      fetchVault,
    ]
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

  const nativeSacFallback = getStellarNativeSacClient(network);
  const usdcSacFallback = getStellarUsdcSacClient(network);
  const rawNativeToken = Array.isArray(vaultData?.tokens)
    ? vaultData.tokens.find((t) => t.isNative || String(t.symbol || '').toUpperCase() === 'XLM')
    : undefined;
  const fallbackBalanceXlm = Number(
    rawNativeToken?.amount ?? vaultData?.vault?.nativeBalanceXlm ?? 0
  );
  const fallbackValueUsd =
    (rawNativeToken && rawNativeToken.valueUsd !== undefined ? rawNativeToken.valueUsd : null) ??
    vaultData?.vault?.nativeValueUsd ??
    null;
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
            valueUsd: fallbackValueUsd,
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
    canonicalOwnerAddress,
    needsKeyImport,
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
    valueUsd: fallbackValueUsd,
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
    reloadDeviceOwner: () => setReloadSeq((n) => n + 1),
    rebindToLocalDeviceKey,
    enableOnChainPasskeyGuardrail,
    rebindStellarPasskeyForCurrentDomain,
    updateXlmPolicy,
    updateTokenPolicy,
    executeZkWithdraw,
    requestTestnetFaucet,
  };
}
