'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { getBackendBaseUrl } from '../lib/googleAuth';
import { useStudioTheme } from '../providers';
import SolanaLogo from './SolanaLogo';

interface GuardPolicyView {
  maxPriceDeviationBps: number;
  minLiquidityUsd: number;
  maxTop10HolderPct: number;
  minGtScore: number;
  maxVolatility24hPct: number;
  blockActiveMintAuthority: boolean;
}

interface PriceCheckView {
  verdict: 'ALLOW' | 'CAUTION' | 'BLOCK';
  allowed: boolean;
  inputSymbol: string;
  outputSymbol: string;
  amountInHuman: number;
  coingeckoInputPriceUsd: number | null;
  coingeckoOutputPriceUsd: number | null;
  expectedOutputAtCoingecko: number | null;
  quotedOutputAmount: number | null;
  quoteSource: string;
  deviationBps: number | null;
  maxAllowedDeviationBps: number;
  blockedReasons: string[];
  warnings: string[];
  checkedAt?: string;
}

interface GuardedSwapView {
  verdict: 'ALLOW' | 'CAUTION' | 'BLOCK';
  allowed: boolean;
  executed: boolean;
  executionStatus: string;
  guard: PriceCheckView;
  swapTransactionBase64: string | null;
  jupiterInstructionCount: number | null;
  signature: string | null;
  explorerUrl: string | null;
  memo: string;
}

const SPREAD_PRESETS_PCT = [0.5, 1.0, 1.5, 2.0, 3.0];

function fmtAmount(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return 'N/A';
  if (n >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (n >= 1) return n.toLocaleString('en-US', { maximumFractionDigits: 4 });
  return n.toPrecision(4);
}

export default function SolanaPriceGuardCard({
  userPublicKey,
  onAskCopilot,
  isMobile = false,
  compact = false,
}: {
  userPublicKey?: string | null;
  onAskCopilot?: (prompt: string) => void;
  isMobile?: boolean;
  compact?: boolean;
}) {
  const { theme } = useStudioTheme();
  const [policy, setPolicy] = useState<GuardPolicyView>({
    maxPriceDeviationBps: 150,
    minLiquidityUsd: 25_000,
    maxTop10HolderPct: 55,
    minGtScore: 45,
    maxVolatility24hPct: 45,
    blockActiveMintAuthority: true,
  });
  const [pluginName, setPluginName] = useState<string>('iwallet-coingecko-price-guard');
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [latestCheck, setLatestCheck] = useState<PriceCheckView | null>(null);
  const [latestSwap, setLatestSwap] = useState<GuardedSwapView | null>(null);
  const [runningMode, setRunningMode] = useState<'safe' | 'bad' | null>(null);
  const [copiedTx, setCopiedTx] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const loadPolicy = useCallback(() => {
    void fetch(`${getBackendBaseUrl()}/api/solana/price-guard/policy`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (json?.policy) setPolicy(json.policy as GuardPolicyView);
        if (json?.plugin?.name) setPluginName(String(json.plugin.name));
        if (Array.isArray(json?.recentChecks) && json.recentChecks.length > 0) {
          setLatestCheck((prev) => prev || (json.recentChecks[0] as PriceCheckView));
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadPolicy();
  }, [loadPolicy]);

  const updatePolicyPatch = async (patch: Partial<GuardPolicyView> & { maxDeviationPct?: number }) => {
    setSavingPolicy(true);
    setErrorMsg('');
    try {
      const res = await fetch(`${getBackendBaseUrl()}/api/solana/price-guard/policy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message || 'Could not update spread tolerance');
      if (json?.policy) setPolicy(json.policy as GuardPolicyView);
    } catch (e: any) {
      setErrorMsg(e?.message || 'Failed to save Price Guard policy');
    } finally {
      setSavingPolicy(false);
    }
  };

  const runGuardedSwapDemo = async (simulateBad: boolean) => {
    setRunningMode(simulateBad ? 'bad' : 'safe');
    setErrorMsg('');
    try {
      const res = await fetch(`${getBackendBaseUrl()}/api/solana/swap/guarded`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          inputToken: 'SOL',
          outputToken: 'USDC',
          amountIn: 1,
          ...(userPublicKey ? { userPublicKey } : {}),
          ...(simulateBad ? { simulatedBadQuotePct: 6.8 } : {}),
          execute: true,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.message || 'Guarded swap check failed');
      const swapRes = json as GuardedSwapView;
      setLatestSwap(swapRes);
      if (swapRes.guard) setLatestCheck(swapRes.guard);
    } catch (e: any) {
      setErrorMsg(e?.message || 'Could not run guarded swap check');
    } finally {
      setRunningMode(null);
    }
  };

  const maxPct = Number((policy.maxPriceDeviationBps / 100).toFixed(2));
  const activeCheck = latestSwap?.guard || latestCheck;
  const isBlocked = Boolean(activeCheck && activeCheck.verdict === 'BLOCK');
  const isAllowed = Boolean(activeCheck && activeCheck.verdict !== 'BLOCK');
  const gapPct =
    activeCheck && activeCheck.deviationBps !== null
      ? Number((activeCheck.deviationBps / 100).toFixed(2))
      : null;

  // Ruler scale: 0% to max(8%, maxPct * 2.5) so threshold pin always sits cleanly in view
  const rulerMaxPct = Math.max(8, maxPct * 2.4);
  const thresholdPinLeftPct = Math.min(92, Math.max(8, (maxPct / rulerMaxPct) * 100));
  const measuredFillPct =
    gapPct !== null ? Math.min(100, Math.max(2, (Math.max(0, gapPct) / rulerMaxPct) * 100)) : 0;

  const cardBg = theme.isDark ? '#121318' : '#ffffff';
  const cardBorder = theme.isDark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(15, 17, 23, 0.10)';
  const ceramicBg = theme.isDark ? '#181a21' : '#f7f6f2';
  const ceramicBorder = theme.isDark ? 'rgba(255, 255, 255, 0.08)' : '#e6e4dc';
  const emeraldBg = theme.isDark ? 'var(--hig-green-soft)' : '#ecfdf5';
  const emeraldBorder = theme.isDark ? 'rgba(16, 185, 129, 0.36)' : 'rgba(16, 185, 129, 0.42)';
  const emeraldText = theme.isDark ? '#6ee7b7' : '#059669';
  const vermilionBg = theme.isDark ? 'var(--hig-tint-soft)' : '#ffefe9';
  const vermilionBorder = theme.isDark ? 'rgba(251, 52, 1, 0.40)' : 'rgba(251, 52, 1, 0.36)';
  const vermilionText = theme.isDark ? '#ff8d69' : '#fb3401';
  const linkColor = theme.isDark ? '#ff8d69' : '#c2410c';

  const handleCopySwapTx = () => {
    if (!latestSwap?.swapTransactionBase64) return;
    try {
      void navigator.clipboard.writeText(latestSwap.swapTransactionBase64);
      setCopiedTx(true);
      setTimeout(() => setCopiedTx(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div
      style={{
        background: cardBg,
        border: `1.5px solid ${isBlocked ? vermilionBorder : cardBorder}`,
        borderRadius: compact ? 18 : 22,
        padding: compact ? 14 : isMobile ? 16 : 20,
        boxShadow: theme.isDark
          ? '0 16px 42px var(--hig-surface-secondary)'
          : '0 16px 40px rgba(15, 17, 23, 0.06), 0 3px 10px rgba(15, 17, 23, 0.03)',
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
      }}
    >
      {/* Header Row (Matches Scene06PriceGauge) */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
          paddingBottom: 12,
          borderBottom: `1px solid ${cardBorder}`,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div
            style={{
              width: 36,
              height: 36,
              borderRadius: 11,
              background: '#0f1117',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <SolanaLogo width={19} variant="gradient" />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{ fontSize: 15.5, fontWeight: 800, letterSpacing: '-0.02em', color: theme.textPrimary }}>
              Pre-Execution Price Guard
            </span>
            <span
              style={{
                fontSize: 10,
                fontWeight: 650,
                letterSpacing: '0.07em',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                color: theme.textMuted,
              }}
            >
              SOLANA AGENT KIT PLUGIN · {pluginName.toUpperCase()}
            </span>
          </div>
        </div>

        <span
          style={{
            padding: '5px 11px',
            borderRadius: 999,
            background: isBlocked ? vermilionBg : isAllowed ? emeraldBg : ceramicBg,
            border: `1px solid ${isBlocked ? vermilionBorder : isAllowed ? emeraldBorder : ceramicBorder}`,
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            fontSize: 10.5,
            fontWeight: 700,
            letterSpacing: '0.06em',
            color: isBlocked ? vermilionText : isAllowed ? emeraldText : theme.textSecondary,
            whiteSpace: 'nowrap',
          }}
        >
          {isBlocked ? '● GAP TOO WIDE' : isAllowed ? '● QUOTE SAFE' : `● MAX ${maxPct}% SPREAD`}
        </span>
      </div>

      {/* Editable Max Spread Tolerance Control (Default 1.5%, editable via UI, Chat & Voice) */}
      <div
        style={{
          padding: '12px 14px',
          borderRadius: 15,
          background: ceramicBg,
          border: `1px solid ${ceramicBorder}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <span
            style={{
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              fontSize: 10.5,
              fontWeight: 700,
              letterSpacing: '0.07em',
              color: theme.textSecondary,
            }}
          >
            MAX SPREAD TOLERANCE VS COINGECKO
          </span>
          <span
            style={{
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              fontSize: 13.5,
              fontWeight: 800,
              color: theme.textPrimary,
            }}
          >
            {maxPct.toFixed(1)}% {savingPolicy ? '· Saving…' : ''}
          </span>
        </div>

        {/* Preset Pills + Fine Slider */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {SPREAD_PRESETS_PCT.map((preset) => {
            const active = Math.abs(maxPct - preset) < 0.05;
            return (
              <button
                key={preset}
                type="button"
                disabled={savingPolicy}
                onClick={() => void updatePolicyPatch({ maxDeviationPct: preset })}
                style={{
                  padding: '4px 10px',
                  borderRadius: 999,
                  fontSize: 11,
                  fontWeight: active ? 750 : 600,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  cursor: savingPolicy ? 'wait' : 'pointer',
                  background: active ? '#0f1117' : theme.isDark ? '#22242d' : '#ffffff',
                  border: `1px solid ${active ? '#0f1117' : ceramicBorder}`,
                  color: active ? '#ffffff' : theme.textPrimary,
                }}
              >
                {preset.toFixed(1)}%
              </button>
            );
          })}

          <input
            type="range"
            min={0.2}
            max={5.0}
            step={0.1}
            value={Math.min(5.0, Math.max(0.2, maxPct))}
            aria-label="Maximum swap price spread tolerance percent"
            onChange={(e) => {
              const nextPct = Number(e.target.value);
              if (Number.isFinite(nextPct)) {
                setPolicy((prev) => ({
                  ...prev,
                  maxPriceDeviationBps: Math.round(nextPct * 100),
                }));
              }
            }}
            onMouseUp={() => void updatePolicyPatch({ maxDeviationPct: maxPct })}
            onTouchEnd={() => void updatePolicyPatch({ maxDeviationPct: maxPct })}
            style={{ flex: 1, minWidth: 96, accentColor: '#fb3401', cursor: 'pointer' }}
          />
        </div>

        {/* Rug Guard Toggle + AI Voice/Chat Control */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            disabled={savingPolicy}
            onClick={() =>
              void updatePolicyPatch({
                blockActiveMintAuthority: !policy.blockActiveMintAuthority,
              })
            }
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 10px',
              borderRadius: 999,
              fontSize: 11,
              fontWeight: 650,
              cursor: 'pointer',
              background: policy.blockActiveMintAuthority ? emeraldBg : 'transparent',
              border: `1px solid ${policy.blockActiveMintAuthority ? emeraldBorder : ceramicBorder}`,
              color: policy.blockActiveMintAuthority ? emeraldText : theme.textSecondary,
            }}
          >
            <span>{policy.blockActiveMintAuthority ? '✓' : '○'}</span>
            <span>Auto-block active mint authority</span>
          </button>

          {onAskCopilot && (
            <button
              type="button"
              onClick={() =>
                onAskCopilot(
                  'Show my Solana Pre-Execution Price Guard settings so I can adjust spread tolerance or run a guarded swap'
                )
              }
              style={{
                padding: '4px 10px',
                borderRadius: 999,
                fontSize: 11,
                fontWeight: 650,
                cursor: 'pointer',
                background: 'transparent',
                border: `1px solid ${cardBorder}`,
                color: theme.textPrimary,
              }}
            >
              Adjust with AI →
            </button>
          )}
        </div>
      </div>

      {/* Live Side-by-Side Swap Quote vs CoinGecko Benchmark + Spread Ruler */}
      {activeCheck && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 10 }}>
            <div
              style={{
                padding: '13px 15px',
                borderRadius: 15,
                background: isBlocked ? vermilionBg : ceramicBg,
                border: `1.5px solid ${isBlocked ? vermilionBorder : ceramicBorder}`,
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <span
                style={{
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  fontSize: 10,
                  fontWeight: 700,
                  letterSpacing: '0.08em',
                  color: isBlocked ? vermilionText : theme.textMuted,
                }}
              >
                SWAP QUOTE · {activeCheck.amountInHuman} {activeCheck.inputSymbol} → {activeCheck.outputSymbol}
              </span>
              <span
                style={{
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  fontSize: 22,
                  fontWeight: 800,
                  letterSpacing: '-0.03em',
                  color: isBlocked ? vermilionText : theme.textPrimary,
                }}
              >
                {fmtAmount(activeCheck.quotedOutputAmount)} {activeCheck.outputSymbol}
              </span>
            </div>

            <div
              style={{
                padding: '13px 15px',
                borderRadius: 15,
                background: emeraldBg,
                border: `1.5px solid ${emeraldBorder}`,
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <span
                style={{
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  fontSize: 10,
                  fontWeight: 700,
                  letterSpacing: '0.08em',
                  color: emeraldText,
                }}
              >
                COINGECKO LIVE · BENCHMARK
              </span>
              <span
                style={{
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  fontSize: 22,
                  fontWeight: 800,
                  letterSpacing: '-0.03em',
                  color: theme.textPrimary,
                }}
              >
                {fmtAmount(activeCheck.expectedOutputAtCoingecko)} {activeCheck.outputSymbol}
              </span>
            </div>
          </div>

          {/* Precision Spread Tolerance Ruler (Matches Scene06PriceGauge lines 266-318) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                fontSize: 10.5,
                fontWeight: 700,
              }}
            >
              <span style={{ color: theme.textMuted }}>PRICE SPREAD TOLERANCE</span>
              <span style={{ color: isBlocked ? vermilionText : emeraldText }}>
                {gapPct !== null
                  ? `${gapPct > 0 ? `-${gapPct.toFixed(2)}%` : `+${Math.abs(gapPct).toFixed(2)}%`} GAP (MAX ${maxPct.toFixed(1)}%)`
                  : `MAX ${maxPct.toFixed(1)}%`}
              </span>
            </div>
            <div
              style={{
                position: 'relative',
                height: 14,
                borderRadius: 999,
                background: theme.isDark ? '#24262f' : '#eceae3',
              }}
            >
              <div
                style={{
                  width: `${measuredFillPct.toFixed(1)}%`,
                  height: '100%',
                  borderRadius: 999,
                  background: isBlocked ? '#fb3401' : '#10b981',
                  transition: 'width 0.3s ease',
                }}
              />
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: `${thresholdPinLeftPct.toFixed(1)}%`,
                  top: -5,
                  bottom: -5,
                  width: 3,
                  borderRadius: 2,
                  background: theme.isDark ? '#f4f4f5' : '#0f1117',
                }}
              />
            </div>
          </div>

          {/* Verdict Banner */}
          <div
            style={{
              padding: '12px 15px',
              borderRadius: 14,
              background: isBlocked ? '#fb3401' : '#0f1117',
              color: '#ffffff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontSize: 13.5, fontWeight: 800 }}>
                {isBlocked ? 'Trade Blocked Automatically' : 'Trade Allowed · Guard Passed'}
              </span>
              <span style={{ fontSize: 11, color: 'rgba(255,255,255,0.82)' }}>
                {isBlocked
                  ? 'Zero transactions built or signed. Spread exceeded your tolerance.'
                  : latestSwap?.executionStatus === 'JUPITER_TX_BUILT_AND_DEVNET_ATTESTED'
                    ? `Jupiter swap tx built (${latestSwap.jupiterInstructionCount ?? 0} ix) & guard attestation anchored on Devnet.`
                    : latestSwap?.swapTransactionBase64
                      ? `Jupiter swap transaction built (${latestSwap.jupiterInstructionCount ?? 0} instructions) & ready to sign.`
                      : 'Quote verified within your CoinGecko spread tolerance.'}
              </span>
            </div>

            {!isBlocked && (latestSwap?.explorerUrl || latestSwap?.swapTransactionBase64) && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                {latestSwap?.swapTransactionBase64 && (
                  <button
                    type="button"
                    onClick={handleCopySwapTx}
                    style={{
                      padding: '5px 10px',
                      borderRadius: 999,
                      background: 'var(--hig-fill-tertiary)',
                      border: '1px solid var(--hig-separator)',
                      color: 'var(--hig-label)',
                      fontSize: 11,
                      fontWeight: 650,
                      cursor: 'pointer',
                    }}
                  >
                    {copiedTx ? '✓ Copied Tx' : 'Copy Jupiter Tx'}
                  </button>
                )}
                {latestSwap?.explorerUrl && (
                  <a
                    href={latestSwap.explorerUrl}
                    target="_blank"
                    rel="noreferrer"
                    style={{
                      padding: '5px 10px',
                      borderRadius: 999,
                      background: '#10b981',
                      color: '#ffffff',
                      fontSize: 11,
                      fontWeight: 700,
                      textDecoration: 'none',
                    }}
                  >
                    Explorer ↗
                  </a>
                )}
              </div>
            )}
          </div>
        </>
      )}

      {/* Action Buttons: Run Real Guarded Swap / Test Bad-Quote Block */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <button
          type="button"
          disabled={runningMode !== null}
          onClick={() => void runGuardedSwapDemo(false)}
          style={{
            padding: '7px 13px',
            borderRadius: 999,
            background: '#0f1117',
            border: '1px solid #0f1117',
            color: '#ffffff',
            fontSize: 11.5,
            fontWeight: 700,
            cursor: runningMode ? 'wait' : 'pointer',
          }}
        >
          {runningMode === 'safe' ? 'Checking & Building…' : 'Run Guarded Swap (1 SOL → USDC)'}
        </button>

        <button
          type="button"
          disabled={runningMode !== null}
          onClick={() => void runGuardedSwapDemo(true)}
          style={{
            padding: '7px 13px',
            borderRadius: 999,
            background: vermilionBg,
            border: `1px solid ${vermilionBorder}`,
            color: vermilionText,
            fontSize: 11.5,
            fontWeight: 700,
            cursor: runningMode ? 'wait' : 'pointer',
          }}
        >
          {runningMode === 'bad' ? 'Testing Block…' : 'Test Bad Quote (-6.8%)'}
        </button>
      </div>

      {errorMsg && (
        <div style={{ fontSize: 11.5, color: vermilionText, fontWeight: 600 }}>{errorMsg}</div>
      )}

      {/* Attribution Footer */}
      <div style={{ fontSize: 10.5, color: theme.textMuted }}>
        Data by{' '}
        <a
          href="https://www.coingecko.com/en/api"
          target="_blank"
          rel="noreferrer"
          style={{ color: linkColor, textDecoration: 'underline' }}
        >
          CoinGecko API
        </a>{' '}
        · Pre-execution price benchmark.
      </div>
    </div>
  );
}
