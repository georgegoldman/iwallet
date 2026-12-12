'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import BudgetCalibrationFader from './BudgetCalibrationFader';
import {
  getOrCreateDeviceSolanaOwner,
  getOrCreateLocalSolanaZkIdentity,
  proveSolanaWithdrawOnDevice,
  signSolanaTxOnDevice,
  verifySolanaActionWithPasskey,
  type DeviceSolanaOwner,
  type LocalSolanaZkIdentity,
} from '../lib/solanaZkClient';

const BACKEND_URL = (
  process.env.NEXT_PUBLIC_BACKEND_URL || 'http://localhost:3001'
).replace(/\/+$/, '');

interface RailStatus {
  cluster: 'devnet' | 'mainnet-beta';
  programId: string | null;
  programDeployed: boolean;
  programExplorerUrl: string | null;
  relayerAddress: string | null;
  relayerBalanceSol: number | null;
  coingecko: {
    plan: 'analyst-pro' | 'demo-public';
    hasProKey: boolean;
    attribution: string;
    attributionUrl: string;
  };
}

interface VaultData {
  exists: boolean;
  vaultPda: string;
  treasuryPda: string;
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

export interface SolanaRailPanelProps {
  mode: 'vault' | 'terminal';
  isMobile?: boolean;
  isDark?: boolean;
  userKey?: string;
  passkeyPublicKey?: string | null;
  onAskCopilot?: (prompt: string) => void;
}

const CHAT_SHORTCUTS = [
  'Write a due-diligence memo on JUP on Solana with price history, liquidity, holders, security flags, and same-category comparables',
  'Check price sanity for swapping 1 SOL to JUP with 8% bad quote',
  'Why did BONK move in the last 24h?',
  'Scout Solana pools using CoinGecko Megafilter',
];

function renderLinkedMemoLine(line: string, lineKey: number) {
  const linkRe = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g;
  const nodes: React.ReactNode[] = [];
  let lastIdx = 0;
  let m: RegExpExecArray | null;
  let partIdx = 0;
  while ((m = linkRe.exec(line)) !== null) {
    if (m.index > lastIdx) {
      nodes.push(<React.Fragment key={`${lineKey}-t-${partIdx++}`}>{line.slice(lastIdx, m.index)}</React.Fragment>);
    }
    nodes.push(
      <a
        key={`${lineKey}-a-${partIdx++}`}
        href={m[2]}
        target="_blank"
        rel="noopener noreferrer"
        style={{
          color: '#ffa88c',
          textDecoration: 'underline',
          textDecorationColor: 'rgba(255, 168, 140, 0.5)',
          fontWeight: 600,
        }}
      >
        {m[1]}
      </a>
    );
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < line.length) {
    nodes.push(<React.Fragment key={`${lineKey}-e`}>{line.slice(lastIdx)}</React.Fragment>);
  }
  return <div key={lineKey} style={{ marginTop: lineKey === 0 ? 0 : 4, lineHeight: 1.45 }}>{nodes}</div>;
}

function verdictStyle(verdict?: string | null) {
  if (verdict === 'ALLOW') {
    return { bg: 'rgba(16, 185, 129, 0.16)', fg: '#34d399', border: 'rgba(16, 185, 129, 0.4)' };
  }
  if (verdict === 'CAUTION') {
    return { bg: 'rgba(245, 158, 11, 0.16)', fg: '#fbbf24', border: 'rgba(245, 158, 11, 0.4)' };
  }
  return { bg: 'rgba(239, 68, 68, 0.16)', fg: '#f87171', border: 'rgba(239, 68, 68, 0.4)' };
}

export default function SolanaRailPanel({
  mode,
  isMobile = false,
  isDark = true,
  userKey = 'default',
  passkeyPublicKey = null,
  onAskCopilot,
}: SolanaRailPanelProps) {
  const [status, setStatus] = useState<RailStatus | null>(null);
  const [deviceOwner, setDeviceOwner] = useState<DeviceSolanaOwner | null>(null);
  const [zkIdentity, setZkIdentity] = useState<LocalSolanaZkIdentity | null>(null);
  const [vaultData, setVaultData] = useState<VaultData | null>(null);
  const [copiedDeposit, setCopiedDeposit] = useState(false);
  const [balanceLoading, setBalanceLoading] = useState(false);
  const clusterRef = useRef<'devnet' | 'mainnet-beta'>('devnet');
  const [busyMsg, setBusyMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [txReceipt, setTxReceipt] = useState<{
    signature: string;
    explorerUrl: string;
    label: string;
  } | null>(null);

  // Vault limits & ZK send inputs
  const [initMaxTx, setInitMaxTx] = useState('0.02');
  const [initDailyCap, setInitDailyCap] = useState('0.10');
  const [solLimitMode, setSolLimitMode] = useState<'daily' | 'perTx'>('daily');
  const [editMaxTx, setEditMaxTx] = useState('0.02');
  const [editDailyCap, setEditDailyCap] = useState('0.10');
  const [zkRecipient, setZkRecipient] = useState('');
  const [zkAmountSol, setZkAmountSol] = useState('0.005');

  // Terminal sub-tabs
  const [subTab, setSubTab] = useState<'guard' | 'dd' | 'scout' | 'vault'>('guard');
  const [guardIn, setGuardIn] = useState('SOL');
  const [guardOut, setGuardOut] = useState('JUP');
  const [guardAmt, setGuardAmt] = useState('1');
  const [simulateBadQuote, setSimulateBadQuote] = useState(true);
  const [guardResult, setGuardResult] = useState<any>(null);
  const [guardLoading, setGuardLoading] = useState(false);

  const [ddToken, setDdToken] = useState('JUP');
  const [ddResult, setDdResult] = useState<any>(null);
  const [whyResult, setWhyResult] = useState<any>(null);
  const [ddLoading, setDdLoading] = useState(false);

  const [scoutResult, setScoutResult] = useState<any>(null);
  const [scoutLoading, setScoutLoading] = useState(false);

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch(`${BACKEND_URL}/api/solana/status`);
      if (res.ok) {
        const json = await res.json();
        if (json?.cluster === 'mainnet-beta' || json?.cluster === 'devnet') {
          clusterRef.current = json.cluster;
        }
        setStatus(json);
      }
    } catch {
      // ignore transient network errors
    }
  }, []);

  const loadVault = useCallback(async (owner: string) => {
    if (!owner) return;
    setBalanceLoading(true);
    try {
      const vaultRes = await fetch(`${BACKEND_URL}/api/solana/vault/${encodeURIComponent(owner)}`);
      if (vaultRes.ok) {
        const json = (await vaultRes.json()) as VaultData;
        setVaultData(json);
        if (json.vault) {
          setEditMaxTx(String(json.vault.maxTxSol));
          setEditDailyCap(String(json.vault.dailyCapSol));
        }
      }
    } catch (e: any) {
      setErrorMsg(e?.message || 'Failed to fetch Solana ZK Vault');
    } finally {
      setBalanceLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
    const owner = getOrCreateDeviceSolanaOwner(userKey);
    setDeviceOwner(owner);
    setZkRecipient((prev) => prev || owner.ownerAddress);
    void getOrCreateLocalSolanaZkIdentity(owner.ownerAddress).then(setZkIdentity).catch(() => {});
    void loadVault(owner.ownerAddress);
  }, [userKey, loadStatus, loadVault]);

  async function relaySignedOwnerTx(unsignedTxBase64: string): Promise<{ signature: string; explorerUrl: string }> {
    if (!deviceOwner) throw new Error('On-device Solana key not ready.');
    const signedTxBase64 = signSolanaTxOnDevice(deviceOwner.keypair, unsignedTxBase64);
    const relayRes = await fetch(`${BACKEND_URL}/api/solana/vault/relay-sponsored`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transactionBase64: signedTxBase64 }),
    });
    const relayJson = await relayRes.json();
    if (!relayRes.ok) {
      throw new Error(relayJson?.message || relayJson?.error || 'Sponsored Solana relay failed');
    }
    return { signature: relayJson.signature, explorerUrl: relayJson.explorerUrl };
  }

  async function handleInitVault() {
    if (!deviceOwner) return;
    setErrorMsg('');
    try {
      if (passkeyPublicKey) {
        setBusyMsg('Confirm with your Passkey (zero gas fees)...');
        await verifySolanaActionWithPasskey({
          passkeyPublicKey,
          challengeMessage: `iWallet Solana Vault Activation: daily=${initDailyCap} SOL, perTx=${initMaxTx} SOL, owner=${deviceOwner.ownerAddress}`,
        });
      }
      setBusyMsg('Creating your gas-free Solana ZK Vault on Devnet...');
      const localId = zkIdentity || (await getOrCreateLocalSolanaZkIdentity(deviceOwner.ownerAddress));
      setZkIdentity(localId);
      const res = await fetch(`${BACKEND_URL}/api/solana/vault/build-init`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ownerAddress: deviceOwner.ownerAddress,
          identityHashHex: localId.identityHashHex,
          maxTxSol: Number(initMaxTx || 0.02),
          dailyCapSol: Number(initDailyCap || 0.1),
          initialDepositSol: 0.05,
          sponsored: true,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.message || 'Vault activation failed');

      setBusyMsg('Relaying gas-sponsored vault activation on Solana Devnet...');
      const receipt = await relaySignedOwnerTx(json.transactionBase64);
      setTxReceipt({
        signature: receipt.signature,
        explorerUrl: receipt.explorerUrl,
        label: 'Solana ZK Vault Activated (0 Gas + 0.05 SOL Starter)',
      });
      await loadVault(deviceOwner.ownerAddress);
    } catch (e: any) {
      setErrorMsg(e?.message || 'Solana Vault activation failed');
    } finally {
      setBusyMsg('');
    }
  }

  async function handleUpdatePolicy(nextPaused: boolean, nextMaxTx?: number, nextDailyCap?: number) {
    if (!deviceOwner || !vaultData?.vault) return;
    setErrorMsg('');
    try {
      if (passkeyPublicKey) {
        setBusyMsg('Confirm with your Passkey (zero gas fees)...');
        await verifySolanaActionWithPasskey({
          passkeyPublicKey,
          challengeMessage: `iWallet Solana Vault Policy Update: daily=${nextDailyCap ?? vaultData.vault.dailyCapSol} SOL, perTx=${nextMaxTx ?? vaultData.vault.maxTxSol} SOL, paused=${nextPaused}, owner=${deviceOwner.ownerAddress}`,
        });
      }
      setBusyMsg(
        nextMaxTx !== undefined
          ? 'Updating Solana spending limits (gas-free)...'
          : nextPaused
            ? 'Activating emergency kill-switch (gas-free)...'
            : 'Resuming Solana ZK Vault (gas-free)...'
      );
      const res = await fetch(`${BACKEND_URL}/api/solana/vault/build-policy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ownerAddress: deviceOwner.ownerAddress,
          maxTxSol: nextMaxTx ?? vaultData.vault.maxTxSol,
          dailyCapSol: nextDailyCap ?? vaultData.vault.dailyCapSol,
          paused: nextPaused,
          sponsored: true,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.message || 'Policy update failed');
      const receipt = await relaySignedOwnerTx(json.transactionBase64);
      setTxReceipt({
        signature: receipt.signature,
        explorerUrl: receipt.explorerUrl,
        label:
          nextMaxTx !== undefined
            ? 'Solana Spending Limits Updated (0 Gas)'
            : nextPaused
              ? 'Solana Vault Paused (0 Gas)'
              : 'Solana Vault Resumed (0 Gas)',
      });
      await loadVault(deviceOwner.ownerAddress);
    } catch (e: any) {
      setErrorMsg(e?.message || 'Failed to update Solana policy');
    } finally {
      setBusyMsg('');
    }
  }

  async function handleExecuteZkWithdraw() {
    if (!deviceOwner || !vaultData?.vaultPda) {
      setErrorMsg('Activate your Solana ZK Vault first.');
      return;
    }
    const recipient = (zkRecipient || deviceOwner.ownerAddress).trim();
    const amountLamports = BigInt(Math.max(1, Math.round(Number(zkAmountSol) * 1_000_000_000)));
    setErrorMsg('');
    setBusyMsg('Proving BN254 Groth16 intent locally on your device...');
    try {
      const proof = await proveSolanaWithdrawOnDevice({
        ownerAddress: deviceOwner.ownerAddress,
        vaultPda: vaultData.vaultPda,
        recipient,
        amountLamports,
      });
      setBusyMsg('Relaying zero-fee Groth16 proof on Solana Devnet...');
      const res = await fetch(`${BACKEND_URL}/api/solana/vault/execute-zk-withdraw`, {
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
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.message || json?.error || 'ZK transfer rejected');
      setTxReceipt({
        signature: json.signature,
        explorerUrl: json.explorerUrl,
        label: `Zero-Fee Groth16 Send Settled (${json.amountSol} SOL)`,
      });
      await loadVault(deviceOwner.ownerAddress);
    } catch (e: any) {
      setErrorMsg(e?.message || 'Solana Groth16 transfer failed');
    } finally {
      setBusyMsg('');
    }
  }

  async function handleRunGuard() {
    setGuardLoading(true);
    setErrorMsg('');
    try {
      const res = await fetch(`${BACKEND_URL}/api/solana/coingecko/price-check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          inputToken: guardIn,
          outputToken: guardOut,
          amountIn: Number(guardAmt || 1),
          simulatedBadQuotePct: simulateBadQuote ? 8 : undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.message || 'Price check failed');
      setGuardResult(json);
    } catch (e: any) {
      setErrorMsg(e?.message || 'Price check failed');
    } finally {
      setGuardLoading(false);
    }
  }

  async function handleRunDueDiligence() {
    setDdLoading(true);
    setErrorMsg('');
    try {
      const [ddRes, whyRes] = await Promise.all([
        fetch(`${BACKEND_URL}/api/solana/coingecko/due-diligence`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: ddToken }),
        }),
        fetch(`${BACKEND_URL}/api/solana/coingecko/why-moved`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: ddToken }),
        }),
      ]);
      const ddJson = await ddRes.json();
      const whyJson = await whyRes.json();
      if (!ddRes.ok) throw new Error(ddJson?.message || 'Due diligence failed');
      setDdResult(ddJson);
      if (whyRes.ok) setWhyResult(whyJson);
    } catch (e: any) {
      setErrorMsg(e?.message || 'Due diligence failed');
    } finally {
      setDdLoading(false);
    }
  }

  async function handleRunPoolScout() {
    setScoutLoading(true);
    setErrorMsg('');
    try {
      const res = await fetch(`${BACKEND_URL}/api/solana/coingecko/pool-scout`);
      const json = await res.json();
      if (!res.ok) throw new Error(json?.message || 'Pool scout failed');
      setScoutResult(json);
    } catch (e: any) {
      setErrorMsg(e?.message || 'Pool scout failed');
    } finally {
      setScoutLoading(false);
    }
  }

  const pal = isDark
    ? {
        cardBg: 'rgba(14, 14, 14, 0.88)',
        subBg: 'rgba(255, 255, 255, 0.04)',
        rowBg: 'rgba(255, 255, 255, 0.04)',
        border: 'rgba(255, 186, 120, 0.22)',
        subtleBorder: 'rgba(255, 255, 255, 0.1)',
        text: '#fff7ed',
        muted: 'rgba(255, 247, 237, 0.65)',
        accent: '#ffa88c',
        accentBg: 'rgba(251, 52, 1, 0.14)',
        accentBorder: 'rgba(251, 52, 1, 0.35)',
        inputBg: 'rgba(255, 255, 255, 0.06)',
        inputBorder: 'rgba(255, 255, 255, 0.14)',
        green: '#34d399',
        greenBg: 'rgba(16, 185, 129, 0.12)',
        greenBorder: 'rgba(16, 185, 129, 0.32)',
        btnGhostBg: 'rgba(255, 255, 255, 0.08)',
        btnGhostText: '#fff7ed',
      }
    : {
        cardBg: '#ffffff',
        subBg: '#f9fafb',
        rowBg: '#f9fafb',
        border: '#e5e7eb',
        subtleBorder: '#e5e7eb',
        text: '#111827',
        muted: '#6b7280',
        accent: '#ea580c',
        accentBg: '#fff7ed',
        accentBorder: '#fed7aa',
        inputBg: '#ffffff',
        inputBorder: '#d1d5db',
        green: '#059669',
        greenBg: '#ecfdf5',
        greenBorder: '#a7f3d0',
        btnGhostBg: '#f3f4f6',
        btnGhostText: '#111827',
      };

  const inputStyle: React.CSSProperties = {
    width: '100%',
    background: pal.inputBg,
    border: `1px solid ${pal.inputBorder}`,
    color: pal.text,
    borderRadius: 8,
    padding: '7px 9px',
    fontSize: 12,
    outline: 'none',
  };

  const renderVaultBody = () => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {!vaultData?.exists ? (
        <div
          style={{
            padding: 14,
            borderRadius: 14,
            background: pal.subBg,
            border: `1px solid ${pal.subtleBorder}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontSize: 14, fontWeight: 700, color: pal.text }}>
                Your Solana Balance: 0.0000 SOL
              </div>
              <div style={{ fontSize: 12, color: pal.muted, marginTop: 2 }}>
                No wallet extension and zero gas fees. iWallet creates your non-custodial Solana ZK Vault on-device and sponsors rent + 0.05 SOL Devnet starter funds.
              </div>
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              gap: 8,
              flexWrap: 'wrap',
              padding: '6px 8px',
              borderRadius: 12,
              background: pal.cardBg,
              border: `1px solid ${pal.subtleBorder}`,
            }}
          >
            {(
              [
                { id: 'daily', label: `SOL Daily Cap (${Number(initDailyCap || 0.1).toFixed(2)} SOL)` },
                { id: 'perTx', label: `SOL Per-Tx Cap (${Number(initMaxTx || 0.02).toFixed(2)} SOL)` },
              ] as const
            ).map((m) => {
              const active = solLimitMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setSolLimitMode(m.id)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '5px 11px',
                    borderRadius: 999,
                    border: active ? '1px solid #fb3401' : `1px solid ${pal.subtleBorder}`,
                    background: active ? pal.subBg : 'transparent',
                    color: pal.text,
                    fontSize: 12,
                    fontWeight: active ? 700 : 600,
                    cursor: 'pointer',
                  }}
                >
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 999,
                      background: active ? '#fb3401' : pal.muted,
                    }}
                  />
                  <span>{m.label}</span>
                </button>
              );
            })}
          </div>

          <BudgetCalibrationFader
            value={solLimitMode === 'daily' ? Number(initDailyCap || 0.1) : Number(initMaxTx || 0.02)}
            unitLabel="SOL"
            hasDedicatedPolicy={false}
            allowDecrease={true}
            currentCapSui={0}
            amountSpentSui={0}
            remainingSui={solLimitMode === 'daily' ? Number(initDailyCap || 0.1) : Number(initMaxTx || 0.02)}
            vaultSuiBalance={0.05}
            disabled={Boolean(busyMsg)}
            onChange={(nextVal) => {
              const formatted = Number(nextVal.toFixed(4)).toString();
              if (solLimitMode === 'daily') {
                setInitDailyCap(formatted);
                if (Number(initMaxTx) > nextVal) setInitMaxTx(formatted);
              } else {
                setInitMaxTx(formatted);
                if (Number(initDailyCap) < nextVal) setInitDailyCap(formatted);
              }
            }}
          />

          <button
            type="button"
            disabled={Boolean(busyMsg) || !deviceOwner}
            onClick={handleInitVault}
            style={{
              background: '#d42b00',
              border: '1px solid #fb3401',
              color: '#fff',
              borderRadius: 11,
              padding: '10px 14px',
              fontSize: 12.5,
              fontWeight: 700,
              cursor: busyMsg ? 'wait' : 'pointer',
            }}
          >
            {busyMsg
              ? busyMsg
              : passkeyPublicKey
                ? 'Activate Solana Vault with Passkey (Zero Gas + 0.05 SOL Starter)'
                : 'Activate Solana Vault (Zero Gas + 0.05 SOL Starter)'}
          </button>

          <div style={{ fontSize: 11, color: pal.muted, display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <span>Keys stay 100% on your device (Ed25519 + BN254 Poseidon)</span>
            {status?.programExplorerUrl && (
              <a
                href={status.programExplorerUrl}
                target="_blank"
                rel="noreferrer"
                style={{ color: pal.accent, fontFamily: 'monospace', textDecoration: 'underline' }}
              >
                Program {status.programId?.slice(0, 6)}...{status.programId?.slice(-4)}
              </a>
            )}
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* Your Solana Balances (mirrors Sui "Your Balances" cleanly) */}
          <div
            style={{
              padding: 12,
              borderRadius: 14,
              background: pal.subBg,
              border: `1px solid ${pal.subtleBorder}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 14, fontWeight: 700, color: pal.text }}>
                Your Solana Balance
              </span>
              <button
                type="button"
                disabled={balanceLoading}
                onClick={() => {
                  if (deviceOwner) void loadVault(deviceOwner.ownerAddress);
                }}
                style={{
                  background: pal.btnGhostBg,
                  border: `1px solid ${pal.subtleBorder}`,
                  color: pal.btnGhostText,
                  borderRadius: 8,
                  padding: '4px 10px',
                  fontSize: 11.5,
                  fontWeight: 600,
                  cursor: balanceLoading ? 'wait' : 'pointer',
                }}
              >
                {balanceLoading ? 'Refreshing...' : '↻ Refresh'}
              </button>
            </div>

            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '11px 13px',
                borderRadius: 11,
                background: pal.cardBg,
                border: `1px solid ${pal.subtleBorder}`,
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 14, fontWeight: 700, color: pal.text }}>SOL</span>
                <span style={{ fontSize: 11.5, color: pal.muted }}>Solana Native</span>
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 600,
                    padding: '2px 8px',
                    borderRadius: 999,
                    background: pal.btnGhostBg,
                    color: pal.muted,
                  }}
                >
                  Limit: {vaultData.vault?.maxTxSol} SOL / tx
                </span>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: 14.5, fontWeight: 700, color: pal.green, fontFamily: 'monospace' }}>
                  {Number(vaultData.vault?.treasuryBalanceSol ?? 0).toFixed(4)} SOL
                </div>
                {vaultData.vault?.treasuryValueUsd !== null && vaultData.vault?.treasuryValueUsd !== undefined && (
                  <div style={{ fontSize: 10.5, color: pal.muted }}>
                    ~${vaultData.vault.treasuryValueUsd.toFixed(2)} USD (CoinGecko)
                  </div>
                )}
              </div>
            </div>

            {/* Zero-Wallet Deposit Address */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                padding: '8px 10px',
                borderRadius: 10,
                background: pal.cardBg,
                border: `1px solid ${pal.subtleBorder}`,
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 10.5, fontWeight: 700, color: pal.muted }}>DEPOSIT SOL TO VAULT</div>
                <div style={{ fontSize: 11.5, fontFamily: 'monospace', color: pal.text, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {vaultData.treasuryPda}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(vaultData.treasuryPda);
                  setCopiedDeposit(true);
                  setTimeout(() => setCopiedDeposit(false), 1800);
                }}
                style={{
                  background: pal.btnGhostBg,
                  border: `1px solid ${pal.subtleBorder}`,
                  color: pal.btnGhostText,
                  borderRadius: 8,
                  padding: '5px 10px',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                {copiedDeposit ? 'Copied' : 'Copy Address'}
              </button>
            </div>
          </div>

          {/* Spending Limit Fader (mirrors Sui BudgetCalibrationFader for SOL) */}
          <div
            style={{
              padding: isMobile ? 14 : 18,
              borderRadius: 16,
              background: pal.cardBg,
              border: `1px solid ${pal.subtleBorder}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontSize: 15, fontWeight: 700, color: pal.text }}>
                  Spending Limit
                </div>
                <div style={{ fontSize: 11.5, color: pal.muted, marginTop: 2 }}>
                  Enforced on-chain by Solana Groth16 Vault · {vaultData.vault?.txCount} ZK proofs verified
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span
                  style={{
                    fontSize: 11.5,
                    fontFamily: 'monospace',
                    fontWeight: 600,
                    padding: '4px 9px',
                    borderRadius: 8,
                    background: pal.subBg,
                    border: `1px solid ${pal.subtleBorder}`,
                    color: pal.text,
                  }}
                >
                  {Number(vaultData.vault?.remainingDailySol ?? 0).toFixed(2)} SOL left
                </span>
                <button
                  type="button"
                  disabled={Boolean(busyMsg)}
                  onClick={() => void handleUpdatePolicy(!vaultData.vault?.paused)}
                  style={{
                    background: vaultData.vault?.paused ? pal.greenBg : 'rgba(239,68,68,0.1)',
                    border: `1px solid ${vaultData.vault?.paused ? pal.green : '#ef4444'}`,
                    color: vaultData.vault?.paused ? pal.green : '#dc2626',
                    borderRadius: 8,
                    padding: '5px 10px',
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {vaultData.vault?.paused ? 'Resume Vault' : 'Kill-Switch: Pause'}
                </button>
              </div>
            </div>

            {/* Mode Pills (SOL Daily Limit vs SOL Per-Tx Limit) */}
            <div
              style={{
                display: 'flex',
                gap: 8,
                flexWrap: 'wrap',
                padding: '6px 8px',
                borderRadius: 12,
                background: pal.subBg,
                border: `1px solid ${pal.subtleBorder}`,
              }}
            >
              {(
                [
                  { id: 'daily', label: 'SOL Daily Cap' },
                  { id: 'perTx', label: 'SOL Per-Tx Cap' },
                ] as const
              ).map((m) => {
                const active = solLimitMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setSolLimitMode(m.id)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '5px 11px',
                      borderRadius: 999,
                      border: active ? '1px solid #fb3401' : `1px solid ${pal.subtleBorder}`,
                      background: active ? pal.cardBg : 'transparent',
                      color: pal.text,
                      fontSize: 12,
                      fontWeight: active ? 700 : 600,
                      cursor: 'pointer',
                    }}
                  >
                    <span
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: 999,
                        background: active ? '#fb3401' : pal.muted,
                      }}
                    />
                    <span>{m.label}</span>
                  </button>
                );
              })}
            </div>

            <BudgetCalibrationFader
              value={solLimitMode === 'daily' ? Number(editDailyCap || 0.1) : Number(editMaxTx || 0.02)}
              unitLabel="SOL"
              hasDedicatedPolicy={true}
              allowDecrease={true}
              currentCapSui={
                solLimitMode === 'daily'
                  ? Number(vaultData.vault?.dailyCapSol ?? 0.1)
                  : Number(vaultData.vault?.maxTxSol ?? 0.02)
              }
              amountSpentSui={
                solLimitMode === 'daily' ? Number(vaultData.vault?.spentTodaySol ?? 0) : 0
              }
              remainingSui={
                solLimitMode === 'daily'
                  ? Number(vaultData.vault?.remainingDailySol ?? 0)
                  : Number(vaultData.vault?.maxTxSol ?? 0.02)
              }
              vaultSuiBalance={Number(vaultData.vault?.treasuryBalanceSol ?? 0)}
              disabled={Boolean(busyMsg)}
              onChange={(nextVal) => {
                const formatted = Number(nextVal.toFixed(4)).toString();
                if (solLimitMode === 'daily') {
                  setEditDailyCap(formatted);
                  if (Number(editMaxTx) > nextVal) setEditMaxTx(formatted);
                } else {
                  setEditMaxTx(formatted);
                  if (Number(editDailyCap) < nextVal) setEditDailyCap(formatted);
                }
              }}
            />

            <button
              type="button"
              disabled={Boolean(busyMsg)}
              onClick={() => {
                const nextMax = Math.max(0.001, Number(editMaxTx || 0.02));
                const nextDaily = Math.max(nextMax, Number(editDailyCap || 0.1));
                void handleUpdatePolicy(Boolean(vaultData.vault?.paused), nextMax, nextDaily);
              }}
              style={{
                width: '100%',
                background: '#d42b00',
                border: '1px solid #fb3401',
                color: '#fff',
                borderRadius: 11,
                padding: '11px 16px',
                fontSize: 13,
                fontWeight: 700,
                cursor: busyMsg ? 'wait' : 'pointer',
              }}
            >
              {busyMsg
                ? busyMsg
                : `Update SOL ${solLimitMode === 'daily' ? 'Daily' : 'Per-Tx'} Limit to ${Number(
                    solLimitMode === 'daily' ? editDailyCap : editMaxTx
                  ).toFixed(2)} SOL (Zero Gas)`}
            </button>
          </div>

          {/* Gas-Free Autonomous Groth16 Send */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 4 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: pal.text }}>
                Zero-Fee Groth16 ZK Send (No Wallet Popup)
              </div>
              <div style={{ display: 'flex', gap: 10, fontSize: 11 }}>
                <a href={vaultData.vault?.explorerVaultUrl} target="_blank" rel="noreferrer" style={{ color: pal.accent, fontWeight: 600 }}>
                  Vault Explorer
                </a>
                <a href={vaultData.vault?.explorerTreasuryUrl} target="_blank" rel="noreferrer" style={{ color: pal.accent, fontWeight: 600 }}>
                  Treasury Explorer
                </a>
              </div>
            </div>
            <input
              placeholder="Recipient Solana address"
              value={zkRecipient}
              onChange={(e) => setZkRecipient(e.target.value)}
              style={{ ...inputStyle, fontFamily: 'monospace' }}
            />
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                value={zkAmountSol}
                onChange={(e) => setZkAmountSol(e.target.value)}
                style={{ ...inputStyle, width: 92 }}
              />
              <button
                type="button"
                disabled={Boolean(busyMsg)}
                onClick={handleExecuteZkWithdraw}
                style={{
                  flex: 1,
                  background: '#fb3401',
                  border: 'none',
                  color: '#fff',
                  borderRadius: 8,
                  padding: '8px 12px',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: busyMsg ? 'wait' : 'pointer',
                }}
              >
                Send SOL via ZK Proof (0 Gas Fee)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );

  // Settings -> Balances & Limits mode (embedded right beside Sui Vault)
  if (mode === 'vault') {
    return (
      <div
        style={{
          background: pal.cardBg,
          border: `1px solid ${pal.border}`,
          borderRadius: 20,
          padding: isMobile ? 16 : 22,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 700, color: pal.text }}>
              Solana ZK Vault (Devnet)
            </div>
            <div style={{ fontSize: 11.5, color: pal.muted, marginTop: 2 }}>
              Independent BN254 Groth16 vault PDA verified natively via Solana alt_bn128 syscalls.
            </div>
          </div>
          <a
            href="https://www.coingecko.com/en/api"
            target="_blank"
            rel="noreferrer"
            style={{
              fontSize: 10.5,
              fontWeight: 700,
              color: pal.green,
              background: pal.greenBg,
              border: `1px solid ${pal.greenBorder}`,
              padding: '4px 9px',
              borderRadius: 999,
              textDecoration: 'none',
            }}
          >
            {status?.coingecko.plan === 'analyst-pro' ? 'CoinGecko Analyst Pro' : 'Powered by CoinGecko API'}
          </a>
        </div>

        {busyMsg && <div style={{ fontSize: 11.5, color: '#d97706' }}>{busyMsg}</div>}
        {errorMsg && <div style={{ fontSize: 11.5, color: '#dc2626' }}>{errorMsg}</div>}
        {txReceipt && (
          <div style={{ fontSize: 11.5, color: pal.green, display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <span>{txReceipt.label}</span>
            <a href={txReceipt.explorerUrl} target="_blank" rel="noreferrer" style={{ color: pal.green, fontWeight: 700 }}>
              Solana Explorer
            </a>
          </div>
        )}

        {renderVaultBody()}
      </div>
    );
  }

  // Market / Studio Drawer mode (4th tab alongside Tokens & DEX, Sui NFTs, Curves)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, color: '#fff7ed' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12, fontWeight: 700, color: '#ffa88c' }}>
          Solana ZK Rail + CoinGecko Guard
        </span>
        <a
          href="https://www.coingecko.com/en/api"
          target="_blank"
          rel="noreferrer"
          style={{
            fontSize: 10.5,
            fontWeight: 700,
            color: '#34d399',
            background: 'rgba(16,185,129,0.12)',
            border: '1px solid rgba(16,185,129,0.3)',
            padding: '3px 8px',
            borderRadius: 999,
            textDecoration: 'none',
          }}
        >
          {status?.coingecko.plan === 'analyst-pro' ? 'CoinGecko Analyst Pro' : 'CoinGecko API'}
        </a>
      </div>

      {/* 1-Click Send to Existing iWallet Chat */}
      {onAskCopilot && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
          {CHAT_SHORTCUTS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() => onAskCopilot(prompt)}
              style={{
                fontSize: 10.5,
                padding: '4px 8px',
                borderRadius: 999,
                background: 'rgba(255,255,255,0.05)',
                border: '1px solid rgba(255,255,255,0.12)',
                color: '#e2e8f0',
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              Ask Chat: {prompt.length > 40 ? `${prompt.slice(0, 40)}...` : prompt}
            </button>
          ))}
        </div>
      )}

      {/* Sub-mode switcher */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 5 }}>
        {(
          [
            ['guard', 'Price Guard'],
            ['dd', 'Token Audit'],
            ['scout', 'Megafilter'],
            ['vault', 'ZK Vault'],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setSubTab(k)}
            style={{
              padding: '6px 6px',
              borderRadius: 8,
              border: subTab === k ? '1px solid #fb3401' : '1px solid rgba(255,255,255,0.1)',
              background: subTab === k ? 'rgba(251,52,1,0.22)' : 'rgba(255,255,255,0.03)',
              color: subTab === k ? '#fff1ec' : '#94a3b8',
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {busyMsg && <div style={{ fontSize: 11.5, color: '#fbbf24' }}>{busyMsg}</div>}
      {errorMsg && <div style={{ fontSize: 11.5, color: '#f87171' }}>{errorMsg}</div>}
      {txReceipt && (
        <div style={{ fontSize: 11.5, color: '#34d399', display: 'flex', justifyContent: 'space-between', gap: 6 }}>
          <span>{txReceipt.label}</span>
          <a href={txReceipt.explorerUrl} target="_blank" rel="noreferrer" style={{ color: '#6ee7b7', fontWeight: 700 }}>
            Explorer
          </a>
        </div>
      )}

      {subTab === 'guard' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 72px', gap: 6 }}>
            <input value={guardIn} onChange={(e) => setGuardIn(e.target.value)} placeholder="SOL" style={inputStyle} />
            <input value={guardOut} onChange={(e) => setGuardOut(e.target.value)} placeholder="JUP" style={inputStyle} />
            <input value={guardAmt} onChange={(e) => setGuardAmt(e.target.value)} placeholder="1" style={inputStyle} />
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: '#cbd5e1' }}>
            <input
              type="checkbox"
              checked={simulateBadQuote}
              onChange={(e) => setSimulateBadQuote(e.target.checked)}
            />
            Simulate -8% bad quote (deterministic BLOCK demo)
          </label>
          <button
            type="button"
            disabled={guardLoading}
            onClick={handleRunGuard}
            style={{
              background: '#fb3401',
              border: 'none',
              color: '#fff',
              borderRadius: 9,
              padding: '8px 12px',
              fontSize: 12,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {guardLoading ? 'Checking Jupiter vs CoinGecko...' : 'Run CoinGecko Price-Sanity Check'}
          </button>

          {guardResult && (
            <div style={{ padding: 10, borderRadius: 10, background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.1)', fontSize: 11.5 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <strong>
                  {guardResult.amountInHuman} {guardResult.inputSymbol} -&gt; {guardResult.outputSymbol}
                </strong>
                <span
                  style={{
                    padding: '2px 8px',
                    borderRadius: 999,
                    fontWeight: 700,
                    fontSize: 11,
                    background: verdictStyle(guardResult.verdict).bg,
                    color: verdictStyle(guardResult.verdict).fg,
                    border: `1px solid ${verdictStyle(guardResult.verdict).border}`,
                  }}
                >
                  {guardResult.verdict}
                </span>
              </div>
              <div>CoinGecko benchmark: {guardResult.expectedOutputAtCoingecko ?? 'N/A'} {guardResult.outputSymbol}</div>
              <div>Quote ({guardResult.quoteSource}): {guardResult.quotedOutputAmount ?? 'N/A'} {guardResult.outputSymbol}</div>
              <div>Deviation: {guardResult.deviationBps ?? 'N/A'} bps (limit {guardResult.maxAllowedDeviationBps} bps)</div>
              {guardResult.blockedReasons?.map((r: string, i: number) => (
                <div key={i} style={{ marginTop: 6, color: '#fca5a5' }}>
                  BLOCKED: {r}
                </div>
              ))}
              <div style={{ marginTop: 6, fontSize: 10.5, color: '#34d399' }}>
                {guardResult.attribution}
              </div>
            </div>
          )}
        </div>
      )}

      {subTab === 'dd' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              value={ddToken}
              onChange={(e) => setDdToken(e.target.value)}
              placeholder="SOL, JUP, BONK, WIF or SPL mint"
              style={inputStyle}
            />
            <button
              type="button"
              disabled={ddLoading}
              onClick={handleRunDueDiligence}
              style={{
                background: '#fb3401',
                border: 'none',
                color: '#fff',
                borderRadius: 8,
                padding: '7px 12px',
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              {ddLoading ? 'Auditing...' : 'Audit'}
            </button>
          </div>
          {ddResult && (
            <div style={{ padding: 10, borderRadius: 10, background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.1)', fontSize: 11.5 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                <strong>
                  {ddResult.token?.name} ({ddResult.token?.symbol})
                </strong>
                <span style={{ color: verdictStyle(ddResult.verdict).fg, fontWeight: 700 }}>
                  {ddResult.verdict} · Risk {ddResult.riskScore}/100
                </span>
              </div>
              {ddResult.memo ? (
                <div style={{ color: '#e2e8f0' }}>
                  {String(ddResult.memo)
                    .split('\n')
                    .filter(Boolean)
                    .map((line: string, idx: number) => renderLinkedMemoLine(line, idx))}
                </div>
              ) : (
                <>
                  <div>
                    Price: ${ddResult.token?.priceUsd?.toPrecision?.(5) ?? 'N/A'} · 24h:{' '}
                    {ddResult.token?.priceChange24hPct !== null
                      ? `${ddResult.token.priceChange24hPct.toFixed(2)}%`
                      : 'N/A'}
                  </div>
                  <div>
                    DEX Reserve: ${Math.round(ddResult.token?.totalReserveUsd || 0).toLocaleString()} · GT Score:{' '}
                    {ddResult.token?.gtScore?.toFixed?.(0) ?? 'N/A'}/100
                  </div>
                  <div>
                    Top-10 Holders: {ddResult.token?.top10HolderPct ?? 'N/A'}% · Mint Auth:{' '}
                    {ddResult.token?.mintAuthority ?? 'renounced'}
                  </div>
                </>
              )}
              {whyResult?.drivers?.length > 0 && (
                <div style={{ marginTop: 6, paddingTop: 6, borderTop: '1px solid rgba(255,255,255,0.08)', color: '#cbd5e1' }}>
                  <strong>Why Moved:</strong>
                  {whyResult.drivers.slice(0, 3).map((d: string, i: number) => (
                    <div key={i} style={{ marginTop: 2 }}>
                      • {d}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {subTab === 'scout' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <button
            type="button"
            disabled={scoutLoading}
            onClick={handleRunPoolScout}
            style={{
              background: '#fb3401',
              border: 'none',
              color: '#fff',
              borderRadius: 9,
              padding: '8px 12px',
              fontSize: 12,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {scoutLoading ? 'Scanning Solana Megafilter...' : 'Scan Solana Pools (CoinGecko Megafilter)'}
          </button>
          {scoutResult && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 11.5 }}>
              <div style={{ color: '#cbd5e1' }}>
                {scoutResult.usedMegafilter ? 'Analyst Pro Megafilter' : 'CoinGecko Onchain'}:{' '}
                <strong style={{ color: '#34d399' }}>{scoutResult.passedCount} passed</strong> /{' '}
                {scoutResult.totalScanned} scanned
              </div>
              {(scoutResult.passedPools || []).slice(0, 5).map((p: any) => (
                <div
                  key={p.poolAddress}
                  style={{
                    padding: 8,
                    borderRadius: 9,
                    background: 'rgba(255,255,255,0.04)',
                    border: '1px solid rgba(255,255,255,0.1)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700 }}>
                    <span>
                      {p.name} ({p.dex})
                    </span>
                    <span>${p.priceUsd?.toPrecision?.(4) ?? 'N/A'}</span>
                  </div>
                  <div style={{ color: '#94a3b8', marginTop: 2 }}>{p.scoutNote}</div>
                </div>
              ))}
              <div style={{ fontSize: 10.5, color: '#34d399' }}>{scoutResult.attribution}</div>
            </div>
          )}
        </div>
      )}

      {subTab === 'vault' && renderVaultBody()}
    </div>
  );
}
