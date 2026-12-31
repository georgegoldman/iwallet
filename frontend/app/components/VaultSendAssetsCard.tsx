'use client';

import React, { useEffect, useMemo, useState } from 'react';
import AppleOptionPicker from './AppleOptionPicker';
import { CryptoAssetEmblem } from './CryptoAssetPickerSheet';
import {
  blockNonDecimalKeyDown,
  DECIMAL_AMOUNT_INPUT_PROPS,
  sanitizeDecimalAmountInput,
} from '../lib/numericInput';
import { backendFetch } from '../lib/backendFetch';
import {
  executeOwnerDirectSend,
  getBackendBaseUrl,
  prepareOwnerDirectSend,
  resolveTransferRecipientApi,
  signSponsoredPasskeyTransaction,
  submitVaultZkSend,
  type PreparedOwnerDirectSend,
  type ResolvedTransferRecipientApiResponse,
  type TrustedRecipientSummary,
} from '../lib/googleAuth';

export interface VaultSendBalanceItem {
  coinType: string;
  symbol: string;
  name: string;
  decimals: number;
  totalRaw: string;
  formattedBalance: string;
}

export interface VaultSendActivePolicy {
  budgetCapSui?: number;
  amountSpentSui?: number;
  remainingMist?: string;
  isExpired?: boolean;
}

export interface VaultSendCoinPolicy {
  coinType: string;
  symbol: string;
  decimals: number;
  budgetCapHuman: number;
  amountSpentHuman: number;
  remainingRaw: string;
  isExpired: boolean;
}

interface PlatformUserQuickPick {
  username: string;
  handle: string;
  domain: string;
  isSelf?: boolean;
}

interface VaultSendAssetsCardProps {
  balances: VaultSendBalanceItem[];
  activePolicy?: VaultSendActivePolicy | null;
  coinPolicies?: VaultSendCoinPolicy[];
  trustedRecipients?: TrustedRecipientSummary[];
  passkeyPublicKey?: string | null;
  isMobile?: boolean;
  onRefreshBalances?: () => void | Promise<void>;
  onPendingZkIntent?: (intent: any) => void;
  onSendConfirmed?: (info: { summary: string; receipt?: any }) => void;
}

const SUI_CANONICAL_SUFFIX = '::sui::sui';

function normalizeCoinKey(coinType?: string | null): string {
  const s = String(coinType || '').trim().toLowerCase();
  if (!s) return '';
  if (s.endsWith(SUI_CANONICAL_SUFFIX) && /^0x0*2::sui::sui$/.test(s)) {
    return '0x2::sui::sui';
  }
  return s;
}

function rawToHumanNumber(raw: string, decimals: number): number {
  try {
    const val = BigInt(raw || '0');
    const safeDec = Math.max(0, Math.min(18, Math.trunc(decimals || 0)));
    return Number(val) / Math.pow(10, safeDec);
  } catch {
    return 0;
  }
}

function formatTrimmedAmount(num: number, decimals: number): string {
  if (!Number.isFinite(num) || num <= 0) return '';
  const maxFrac = Math.min(6, Math.max(2, decimals));
  return num.toFixed(maxFrac).replace(/\.?0+$/, '');
}

export function VaultSendAssetsCard({
  balances,
  activePolicy,
  coinPolicies = [],
  trustedRecipients = [],
  passkeyPublicKey,
  isMobile = false,
  onRefreshBalances,
  onPendingZkIntent,
  onSendConfirmed,
}: VaultSendAssetsCardProps) {
  const nonZeroBalances = useMemo(
    () =>
      balances.filter((b) => {
        try {
          return BigInt(b.totalRaw || '0') > 0n;
        } catch {
          return false;
        }
      }),
    [balances]
  );

  const [selectedCoinType, setSelectedCoinType] = useState<string>(
    nonZeroBalances[0]?.coinType || balances[0]?.coinType || '0x2::sui::SUI'
  );
  const [recipientInput, setRecipientInput] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [sendAll, setSendAll] = useState(false);
  const [forcePasskeyMode, setForcePasskeyMode] = useState(false);

  const [platformUsers, setPlatformUsers] = useState<PlatformUserQuickPick[]>([]);
  const [resolvingRecipient, setResolvingRecipient] = useState(false);
  const [resolvedRecipient, setResolvedRecipient] =
    useState<ResolvedTransferRecipientApiResponse | null>(null);

  const [preparedPasskeySend, setPreparedPasskeySend] = useState<PreparedOwnerDirectSend | null>(
    null
  );
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successInfo, setSuccessInfo] = useState<{ text: string; txUrl?: string } | null>(null);

  useEffect(() => {
    if (
      nonZeroBalances.length > 0 &&
      !nonZeroBalances.some(
        (b) => normalizeCoinKey(b.coinType) === normalizeCoinKey(selectedCoinType)
      )
    ) {
      setSelectedCoinType(nonZeroBalances[0].coinType);
    }
  }, [nonZeroBalances, selectedCoinType]);

  // Fetch verified on-platform @users once for quick-pick chips
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await backendFetch(`${getBackendBaseUrl()}/api/platform-users`, {
          method: 'GET',
        });
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled && Array.isArray(data?.users)) {
          setPlatformUsers(
            data.users
              .filter((u: any) => !u.isSelf && u.handle && u.domain)
              .slice(0, 8)
              .map((u: any) => ({
                username: String(u.username || ''),
                handle: String(u.handle || ''),
                domain: String(u.domain || ''),
                isSelf: Boolean(u.isSelf),
              }))
          );
        }
      } catch {
        // non-fatal
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Debounced live recipient resolution
  useEffect(() => {
    const clean = recipientInput.trim();
    setPreparedPasskeySend(null);
    setErrorMsg(null);
    if (!clean || clean.length < 2) {
      setResolvedRecipient(null);
      setResolvingRecipient(false);
      return;
    }

    let cancelled = false;
    setResolvingRecipient(true);
    const timer = setTimeout(() => {
      void resolveTransferRecipientApi(clean)
        .then((res) => {
          if (!cancelled) setResolvedRecipient(res);
        })
        .catch(() => {
          if (!cancelled) setResolvedRecipient(null);
        })
        .finally(() => {
          if (!cancelled) setResolvingRecipient(false);
        });
    }, 320);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [recipientInput]);

  // Clear prepared Passkey tx when asset/amount changes
  useEffect(() => {
    setPreparedPasskeySend(null);
  }, [selectedCoinType, amountInput, sendAll, forcePasskeyMode]);

  const selectedBalance = useMemo(() => {
    const targetKey = normalizeCoinKey(selectedCoinType);
    return (
      balances.find((b) => normalizeCoinKey(b.coinType) === targetKey) ||
      nonZeroBalances[0] ||
      balances[0] ||
      null
    );
  }, [balances, nonZeroBalances, selectedCoinType]);

  const availableHuman = selectedBalance
    ? rawToHumanNumber(selectedBalance.totalRaw, selectedBalance.decimals)
    : 0;

  const isSelectedSui =
    normalizeCoinKey(selectedBalance?.coinType) === '0x2::sui::sui';

  const remainingPolicyInfo = useMemo(() => {
    if (!selectedBalance) return { remainingHuman: 0, expired: false, hasDedicated: false };
    if (isSelectedSui) {
      const rem = rawToHumanNumber(activePolicy?.remainingMist || '0', 9);
      return {
        remainingHuman: rem,
        expired: Boolean(activePolicy?.isExpired),
        hasDedicated: true,
      };
    }
    const targetKey = normalizeCoinKey(selectedBalance.coinType);
    const cp = coinPolicies.find((p) => normalizeCoinKey(p.coinType) === targetKey);
    if (cp) {
      return {
        remainingHuman: rawToHumanNumber(cp.remainingRaw || '0', cp.decimals),
        expired: Boolean(cp.isExpired),
        hasDedicated: true,
      };
    }
    // Fallback to master SUI policy cap raw units if no per-coin policy exists
    const masterRem = rawToHumanNumber(
      activePolicy?.remainingMist || '0',
      selectedBalance.decimals
    );
    return {
      remainingHuman: masterRem,
      expired: Boolean(activePolicy?.isExpired),
      hasDedicated: false,
    };
  }, [selectedBalance, isSelectedSui, activePolicy, coinPolicies]);

  const parsedAmountNum = useMemo(() => {
    if (sendAll || /^(?:all|max)$/i.test(amountInput.trim())) return availableHuman;
    const n = Number(amountInput.trim().replace(/,/g, ''));
    return Number.isFinite(n) && n > 0 ? n : 0;
  }, [amountInput, sendAll, availableHuman]);

  const isRecipientTrusted = useMemo(() => {
    const targetAddr = (resolvedRecipient?.targetAddress || '').trim().toLowerCase();
    if (!targetAddr || !Array.isArray(trustedRecipients) || trustedRecipients.length === 0) {
      return false;
    }
    return trustedRecipients.some(
      (t) => !t.isExpired && t.recipient.trim().toLowerCase() === targetAddr
    );
  }, [resolvedRecipient, trustedRecipients]);

  const exceedsAgentCap =
    !isRecipientTrusted &&
    parsedAmountNum > 0 &&
    (remainingPolicyInfo.expired || parsedAmountNum > remainingPolicyInfo.remainingHuman + 1e-12);

  const effectiveUsePasskey = forcePasskeyMode || exceedsAgentCap;

  const isRecipientValid =
    resolvedRecipient !== null &&
    (resolvedRecipient.status === 'platform_exact' ||
      resolvedRecipient.status === 'external_suins' ||
      resolvedRecipient.status === 'address');

  const resolvedSendTarget = useMemo(() => {
    if (!resolvedRecipient) return recipientInput.trim();
    if (resolvedRecipient.status === 'platform_exact' && resolvedRecipient.domain) {
      return resolvedRecipient.domain;
    }
    if (resolvedRecipient.status === 'external_suins' && resolvedRecipient.domain) {
      return resolvedRecipient.domain;
    }
    if (resolvedRecipient.status === 'address' && resolvedRecipient.targetAddress) {
      return resolvedRecipient.targetAddress;
    }
    return recipientInput.trim();
  }, [resolvedRecipient, recipientInput]);

  const canAct =
    !busy &&
    !resolvingRecipient &&
    Boolean(selectedBalance) &&
    availableHuman > 0 &&
    parsedAmountNum > 0 &&
    parsedAmountNum <= availableHuman + 1e-12 &&
    isRecipientValid;

  async function handleZkSend() {
    if (!selectedBalance || !canAct) return;
    setBusy(true);
    setErrorMsg(null);
    setSuccessInfo(null);
    try {
      const res = await submitVaultZkSend({
        recipientAddress: resolvedSendTarget,
        asset: selectedBalance.coinType,
        amount: sendAll ? 'ALL' : amountInput.trim(),
      });
      if (res.status === 'REQUIRES_CLIENT_ZK_PROOF' && res.pendingZkIntent) {
        onPendingZkIntent?.(res.pendingZkIntent);
        setSuccessInfo({
          text: "Sending that over right now — just a moment…",
        });
        setAmountInput('');
        setSendAll(false);
        return;
      }
      const txUrl = res.result?.explorerUrl || res.receipt?.transactions?.[0]?.suiscanUrl;
      const amtFmt =
        res.result?.amountFormatted || `${amountInput.trim()} ${selectedBalance.symbol}`;
      const destLabel =
        resolvedRecipient?.displayLabel || resolvedRecipient?.shortAddress || resolvedSendTarget;
      const summary = `Sent ${amtFmt} to ${destLabel}.`;
      setSuccessInfo({ text: `✓ ${summary}`, txUrl });
      setAmountInput('');
      setSendAll(false);
      onSendConfirmed?.({ summary, receipt: res.receipt });
      await onRefreshBalances?.();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/EXCEEDS_POLICY_BUDGET|POLICY_EXPIRED|exceeds remaining/i.test(msg)) {
        setForcePasskeyMode(true);
        setErrorMsg(
          `${msg} — Switched to Passkey Direct Send below so you can authorize without raising your agent limit.`
        );
      } else {
        setErrorMsg(msg);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handlePreparePasskeySend() {
    if (!selectedBalance || !canAct) return;
    setBusy(true);
    setErrorMsg(null);
    setSuccessInfo(null);
    try {
      const prepared = await prepareOwnerDirectSend({
        recipientAddress: resolvedSendTarget,
        asset: selectedBalance.coinType,
        amount: sendAll ? undefined : amountInput.trim(),
        sendAll: sendAll || /^(?:all|max)$/i.test(amountInput.trim()),
      });
      setPreparedPasskeySend(prepared);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleExecutePasskeySend() {
    if (!preparedPasskeySend) return;
    if (!passkeyPublicKey) {
      setErrorMsg(
        'Passkey public key missing on this session. Recover your Passkey first to authorize direct sends.'
      );
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const passkeySignature = await signSponsoredPasskeyTransaction(
        preparedPasskeySend.txBytesBase64,
        passkeyPublicKey
      );
      const res = await executeOwnerDirectSend({
        sendTicket: preparedPasskeySend.sendTicket,
        txBytesBase64: preparedPasskeySend.txBytesBase64,
        passkeySignature,
      });
      const summary = `Sent ${res.amountFormatted} to ${res.recipientDisplay} via Passkey Direct Send.`;
      setPreparedPasskeySend(null);
      setAmountInput('');
      setSendAll(false);
      setSuccessInfo({ text: `✓ ${summary}`, txUrl: res.suiscanUrl });
      onSendConfirmed?.({ summary, receipt: res.receipt });
      await onRefreshBalances?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function applyPercent(pct: number) {
    if (!selectedBalance || availableHuman <= 0) return;
    if (pct >= 1) {
      setSendAll(true);
      setAmountInput(formatTrimmedAmount(availableHuman, selectedBalance.decimals));
      return;
    }
    setSendAll(false);
    setAmountInput(formatTrimmedAmount(availableHuman * pct, selectedBalance.decimals));
  }

  return (
    <div
      style={{
        background: 'var(--hig-surface)',
        border: '1px solid var(--hig-separator)',
        borderRadius: 20,
        padding: isMobile ? 18 : 22,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <div>
          <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--hig-label)' }}>
            Send Assets (On &amp; Off Platform)
          </div>
          <div style={{ fontSize: 12, color: 'var(--hig-label-secondary)', marginTop: 2 }}>
            Send to any <code>@username</code>, <code>.iwallet.sui</code>, external{' '}
            <code>.sui</code> domain, saved contact, or external <code>0x…</code> Sui address.
          </div>
        </div>
        <span
          style={{
            fontSize: 11,
            fontWeight: 600,
            padding: '3px 10px',
            borderRadius: 999,
            background: effectiveUsePasskey
              ? 'var(--hig-fill-secondary)'
              : 'var(--hig-green-soft)',
            border: effectiveUsePasskey
              ? '1px solid var(--hig-separator)'
              : '1px solid var(--hig-green-border)',
            color: effectiveUsePasskey ? 'var(--hig-label-secondary)' : 'var(--hig-green)',
          }}
        >
          {effectiveUsePasskey ? 'Passkey Direct (No Cap)' : 'ZK Proof (Within Cap)'}
        </span>
      </div>

      {/* Recipient input */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <label style={{ fontSize: 12, fontWeight: 560, color: 'var(--hig-label-secondary)' }}>
          Recipient (@username, external .sui, or 0x… Sui address)
        </label>
        <input
          type="text"
          disabled={busy || Boolean(preparedPasskeySend)}
          value={recipientInput}
          onChange={(e) => setRecipientInput(e.target.value)}
          placeholder="0x… or alice.sui or @david"
          style={{
            width: '100%',
            minHeight: 42,
            boxSizing: 'border-box',
            background: 'var(--hig-surface-secondary)',
            border: '1px solid var(--hig-separator)',
            borderRadius: 12,
            padding: '10px 13px',
            color: 'var(--hig-label)',
            fontSize: 13,
            fontFamily: 'var(--iw-font-mono)',
            outline: 'none',
          }}
        />

        {/* Quick-pick platform users */}
        {platformUsers.length > 0 && !preparedPasskeySend && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {platformUsers.map((u) => {
              const active = recipientInput.trim().toLowerCase() === u.handle.toLowerCase();
              return (
                <button
                  key={u.domain}
                  type="button"
                  className="iw-hig-chip"
                  data-active={active ? 'true' : 'false'}
                  disabled={busy}
                  onClick={() => setRecipientInput(u.handle)}
                  style={{ minHeight: 28, padding: '0 10px', fontSize: 11.5 }}
                >
                  {u.handle}
                </button>
              );
            })}
          </div>
        )}

        {/* Live on-chain verification badge */}
        {resolvingRecipient && (
          <div style={{ fontSize: 11.5, color: 'var(--hig-label-tertiary)' }}>
            Verifying recipient on Sui…
          </div>
        )}
        {!resolvingRecipient && resolvedRecipient && resolvedRecipient.status !== 'empty' && (
          <div
            style={{
              borderRadius: 11,
              padding: '8px 11px',
              fontSize: 12,
              lineHeight: 1.45,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
              background: isRecipientValid
                ? resolvedRecipient.isExternal
                  ? 'var(--hig-fill-tertiary)'
                  : 'var(--hig-green-soft)'
                : 'rgba(215, 0, 21, 0.08)',
              border: isRecipientValid
                ? resolvedRecipient.isExternal
                  ? '1px solid var(--hig-separator)'
                  : '1px solid var(--hig-green-border)'
                : '1px solid rgba(215, 0, 21, 0.28)',
              color: isRecipientValid
                ? resolvedRecipient.isExternal
                  ? 'var(--hig-label)'
                  : 'var(--hig-green)'
                : 'var(--hig-red)',
            }}
          >
            <span>
              {resolvedRecipient.status === 'platform_exact' && (
                <>
                  <strong>✓ On-Platform iWallet:</strong> {resolvedRecipient.displayLabel}
                </>
              )}
              {resolvedRecipient.status === 'external_suins' && (
                <>
                  <strong>↗ External SuiNS Wallet:</strong> {resolvedRecipient.domain} →{' '}
                  <code>{resolvedRecipient.shortAddress}</code>
                </>
              )}
              {resolvedRecipient.status === 'address' && (
                <>
                  <strong>
                    {resolvedRecipient.isExternal
                      ? '↗ External Sui Address:'
                      : '✓ On-Platform iWallet Vault:'}
                  </strong>{' '}
                  <code>{resolvedRecipient.displayLabel}</code>
                </>
              )}
              {resolvedRecipient.status === 'platform_fuzzy' &&
                resolvedRecipient.suggestions?.[0] && (
                  <>
                    Not found exactly. Did you mean{' '}
                    <strong>@{resolvedRecipient.suggestions[0].label}</strong> (
                    {resolvedRecipient.suggestions[0].name})?
                  </>
                )}
              {resolvedRecipient.status === 'invalid_address' && (
                <>⚠ {resolvedRecipient.message || 'Invalid Sui address.'}</>
              )}
              {resolvedRecipient.status === 'not_found' && (
                <>
                  ⚠{' '}
                  {resolvedRecipient.reason === 'external_suins_not_found'
                    ? `External SuiNS "${resolvedRecipient.candidateDomain}" is not registered on Sui Testnet.`
                    : `No on-chain iWallet user found for "${resolvedRecipient.candidateDomain}".`}
                </>
              )}
              {resolvedRecipient.matchedAlias && isRecipientValid && (
                <span style={{ opacity: 0.8 }}>
                  {' '}
                  (from saved contact &ldquo;{resolvedRecipient.matchedAlias}&rdquo;)
                </span>
              )}
            </span>
            {resolvedRecipient.status === 'platform_fuzzy' &&
              resolvedRecipient.suggestions?.[0] && (
                <button
                  type="button"
                  className="iw-hig-btn-secondary"
                  onClick={() => setRecipientInput(resolvedRecipient.suggestions![0].name)}
                  style={{ minHeight: 28, padding: '0 10px', fontSize: 11.5 }}
                >
                  Use @{resolvedRecipient.suggestions[0].label}
                </button>
              )}
          </div>
        )}
      </div>

      {/* Asset + Amount row */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: isMobile ? '1fr' : '0.95fr 1.25fr',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <label style={{ fontSize: 12, fontWeight: 560, color: 'var(--hig-label-secondary)' }}>Asset</label>
          <AppleOptionPicker
            title="Select Asset"
            ariaLabel="Select asset to send"
            disabled={busy || Boolean(preparedPasskeySend)}
            value={selectedBalance?.coinType || ''}
            onChange={(val) => {
              setSelectedCoinType(val);
              setSendAll(false);
            }}
            options={(nonZeroBalances.length > 0 ? nonZeroBalances : balances).map((b) => ({
              value: b.coinType,
              label: b.symbol,
              subtitle: `Balance: ${b.formattedBalance}`,
              icon: <CryptoAssetEmblem symbol={b.symbol} chain="sui" size={22} showChainBadge={false} />,
              trailing: (
                <span style={{ fontSize: 12, fontFamily: 'var(--iw-font-mono)', color: 'var(--hig-label-secondary)' }}>
                  {b.formattedBalance}
                </span>
              ),
            }))}
          />
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <label style={{ fontSize: 12, fontWeight: 560, color: 'var(--hig-label-secondary)' }}>
              Amount ({selectedBalance?.symbol || 'SUI'})
            </label>
            <div style={{ display: 'flex', gap: 4 }}>
              {[
                { label: '25%', pct: 0.25 },
                { label: '50%', pct: 0.5 },
                { label: 'MAX', pct: 1 },
              ].map((q) => (
                <button
                  key={q.label}
                  type="button"
                  className="iw-hig-chip"
                  data-active={q.pct === 1 && sendAll ? 'true' : 'false'}
                  disabled={busy || Boolean(preparedPasskeySend) || availableHuman <= 0}
                  onClick={() => applyPercent(q.pct)}
                  style={{ minHeight: 24, padding: '0 9px', fontSize: 10.5 }}
                >
                  {q.label}
                </button>
              ))}
            </div>
          </div>
          <input
            {...DECIMAL_AMOUNT_INPUT_PROPS}
            disabled={busy || Boolean(preparedPasskeySend)}
            value={amountInput}
            onKeyDown={blockNonDecimalKeyDown}
            onChange={(e) => {
              setSendAll(false);
              setAmountInput(sanitizeDecimalAmountInput(e.target.value));
            }}
            placeholder={
              selectedBalance ? `Available: ${selectedBalance.formattedBalance}` : '0.00'
            }
            style={{
              width: '100%',
              boxSizing: 'border-box',
              background: 'var(--hig-surface-secondary)',
              border: '1px solid var(--hig-separator)',
              borderRadius: 11,
              padding: '10px 12px',
              color: 'var(--hig-label)',
              fontSize: 13,
              fontFamily: 'monospace',
              outline: 'none',
            }}
          />
        </div>
      </div>

      {/* Mode toggle / budget notice */}
      {selectedBalance && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            fontSize: 11.2,
            color: 'var(--hig-label-secondary)',
          }}
        >
          <span>
            {isRecipientTrusted ? (
              <span style={{ color: 'var(--hig-green)' }}>
                <strong>Trusted Allowlist (No Agent Cap)</strong> — sends to this address run
                autonomously via ZK proof with zero Passkey validation.
              </span>
            ) : exceedsAgentCap ? (
              <span style={{ color: 'var(--hig-orange)' }}>
                Exceeds remaining agent limit (
                {formatTrimmedAmount(remainingPolicyInfo.remainingHuman, selectedBalance.decimals) ||
                  '0'}{' '}
                {selectedBalance.symbol}) — using <strong>Passkey Direct Send</strong> (uncapped,
                gas sponsored, agent stays active).
              </span>
            ) : (
              <>
                Remaining agent limit:{' '}
                <strong style={{ color: 'var(--hig-green)' }}>
                  {formatTrimmedAmount(
                    remainingPolicyInfo.remainingHuman,
                    selectedBalance.decimals
                  ) || '0'}{' '}
                  {selectedBalance.symbol}
                </strong>{' '}
                • Gas sponsored by iWallet.
              </>
            )}
          </span>
          {!exceedsAgentCap && !preparedPasskeySend && (
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                cursor: 'pointer',
                color: 'var(--hig-label)',
                fontWeight: 560,
              }}
            >
              <input
                type="checkbox"
                checked={forcePasskeyMode}
                disabled={busy}
                onChange={(e) => setForcePasskeyMode(e.target.checked)}
                style={{ accentColor: 'var(--hig-tint)' }}
              />
              <span>Sign directly with Passkey</span>
            </label>
          )}
        </div>
      )}

      {parsedAmountNum > availableHuman + 1e-12 && selectedBalance && (
        <div style={{ fontSize: 11.5, color: 'var(--hig-red)' }}>
          Requested amount exceeds your available {selectedBalance.formattedBalance}.
        </div>
      )}

      {errorMsg && (
        <div
          style={{
            fontSize: 11.8,
            color: 'var(--hig-red)',
            background: 'rgba(244, 63, 94, 0.12)',
            border: '1px solid rgba(244, 63, 94, 0.35)',
            borderRadius: 10,
            padding: '8px 11px',
            lineHeight: 1.45,
          }}
        >
          {errorMsg}
        </div>
      )}

      {successInfo && (
        <div
          style={{
            fontSize: 11.8,
            color: 'var(--hig-green)',
            background: 'var(--hig-green-soft)',
            border: '1px solid var(--hig-green-border)',
            borderRadius: 10,
            padding: '8px 11px',
            lineHeight: 1.45,
          }}
        >
          {successInfo.text}{' '}
          {successInfo.txUrl && (
            <a
              href={successInfo.txUrl}
              target="_blank"
              rel="noreferrer"
              style={{ color: 'var(--hig-tint)', textDecoration: 'underline', fontWeight: 700 }}
            >
              View on Suiscan ↗
            </a>
          )}
        </div>
      )}

      {/* Action Buttons */}
      {!effectiveUsePasskey ? (
        <button
          type="button"
          className="iw-hig-btn-primary"
          disabled={!canAct}
          onClick={() => void handleZkSend()}
          style={{ width: '100%', cursor: busy ? 'wait' : undefined }}
        >
          {busy
            ? 'Proving & Sending…'
            : selectedBalance && parsedAmountNum > 0
              ? `Send ${sendAll ? 'ALL ' : `${amountInput.trim()} `}${selectedBalance.symbol} via ZK Proof ↗`
              : 'Enter recipient & amount to send'}
        </button>
      ) : !preparedPasskeySend ? (
        <button
          type="button"
          className="iw-hig-btn-primary"
          disabled={!canAct || !passkeyPublicKey}
          onClick={() => void handlePreparePasskeySend()}
          style={{ width: '100%', cursor: busy ? 'wait' : undefined }}
        >
          {busy
            ? 'Building Sponsored Transaction…'
            : !passkeyPublicKey
              ? 'Recover Passkey first to authorize direct sends'
              : `1. Prepare Passkey Send (${amountInput.trim() || '0'} ${selectedBalance?.symbol || 'SUI'})`}
        </button>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div
            style={{
              background: 'var(--hig-tint-soft)',
              border: '1px solid var(--hig-tint-border)',
              borderRadius: 12,
              padding: '9px 12px',
              fontSize: 12,
              color: 'var(--hig-label)',
              lineHeight: 1.45,
            }}
          >
            Ready to send <strong>{preparedPasskeySend.amountFormatted}</strong> directly to{' '}
            <code>{preparedPasskeySend.recipientDisplay}</code> (
            {preparedPasskeySend.isExternal ? 'External Sui Wallet' : 'On-Platform iWallet'}).
            Remaining balance: <strong>{preparedPasskeySend.remainingFormatted}</strong>.
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="iw-hig-btn-primary"
              disabled={busy}
              onClick={() => void handleExecutePasskeySend()}
              style={{ flex: 1, cursor: busy ? 'wait' : undefined }}
            >
              {busy ? 'Signing with Passkey & Sending…' : '2. Authenticate Passkey & Send ↗'}
            </button>
            <button
              type="button"
              className="iw-hig-btn-secondary"
              disabled={busy}
              onClick={() => setPreparedPasskeySend(null)}
              style={{ minHeight: 44, padding: '0 18px' }}
            >
              Edit
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
